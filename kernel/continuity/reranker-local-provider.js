/**
 * OPTIONAL, EXPLICITLY CONFIGURED local cross-encoder reranker adapter (stage 3).
 *
 * Default: OFF. There are no default paths and no model weights are bundled,
 * downloaded or discovered. A caller must pass trusted explicit absolute
 * runtimeDir, modelDir and tokenizerDir (plus optional pinned expectedAssets override).
 * The already installed @huggingface/transformers / onnxruntime runtime is used
 * ONLY inside a forked isolated child (reranker-local-child.js); the host never
 * imports onnxruntime. Loading is lazy and offline (local_files_only).
 *
 * Output contract: scorePairs({query,candidates,timeoutMs?,signal?}) returns the
 * RAW single logit per (query,candidate) pair, with the query always first.
 * Raw logits are unbounded and are NOT calibrated probabilities. This adapter
 * deliberately does not expose a models.rerank probability hook; calibration and
 * relevance policy belong to the independent M3 stage-3 policy module. Failures
 * reject with typed errors and never fabricate scores or claim a rerank ran.
 *
 * Lifecycle: warmup() should be run off the pre-step path before advertising the
 * provider as ready. A timeout or AbortSignal terminates the child to guarantee
 * release; the provider then becomes unavailable until a new instance is made.
 */
import path from 'node:path'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

export const RERANK_LOCAL_PROVIDER_SCHEMA_VERSION = 1
export const RERANK_LOCAL_COMPONENT = 'm3-rerank-local-provider'
export const RERANK_LOCAL_PROVIDER_CODES = Object.freeze({
  OFF: 'M3_RERANK_OFF',
  CONFIG_INVALID: 'M3_RERANK_CONFIG_INVALID',
  MODEL_INTEGRITY: 'M3_RERANK_MODEL_INTEGRITY',
  STARTING: 'M3_RERANK_STARTING',
  NOT_WARMED: 'M3_RERANK_NOT_WARMED',
  TIMEOUT: 'M3_RERANK_TIMEOUT',
  CANCELLED: 'M3_RERANK_CANCELLED',
  CLOSED: 'M3_RERANK_CLOSED',
  UNAVAILABLE: 'M3_RERANK_UNAVAILABLE',
  BUSY: 'M3_RERANK_BUSY',
  INVALID_INPUT: 'M3_RERANK_INVALID_INPUT',
  BAD_OUTPUT: 'M3_RERANK_BAD_OUTPUT',
  SPAWN_FAILED: 'M3_RERANK_SPAWN_FAILED',
  CHILD_EXIT: 'M3_RERANK_CHILD_EXIT',
  CHILD_FATAL: 'M3_RERANK_CHILD_FATAL',
  LOAD_FAILED: 'M3_RERANK_LOAD_FAILED',
  INFER_FAILED: 'M3_RERANK_INFER_FAILED',
})

export class RerankLocalProviderError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'RerankLocalProviderError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

/** Pinned pilot model identity. raw logits are not calibrated probabilities. */
export const RERANK_LOCAL_MODEL = Object.freeze({
  modelId: 'hindsight-ai/hs-rerank-1',
  modelVersion: '6bc7caf42bfcd5873ed76309cd0785cb1f550f51',
  revision: '6bc7caf42bfcd5873ed76309cd0785cb1f550f51',
  repo: 'hindsight-ai/hs-rerank-1',
  format: 'onnx-fp32-export',
  rawOutput: 'logit',
  orientation: 'query-first',
})

/** SHA-256 pins for the exact artifacts loaded by the stage-1/2 pilot. */
export const RERANK_LOCAL_DEFAULT_ASSETS = Object.freeze({
  onnxModel: Object.freeze({ bytes: 160582339, sha256: 'c866580692c6bf274b11ca622db4329f4cbfd6f08f96af964badc31d748ef243' }),
  tokenizer: Object.freeze({ bytes: 34363188, sha256: '609d8f4c067cd3950f88594c5a802616cea245823836ef5848ee4fc40aab5b6f' }),
})

export const RERANK_LOCAL_LIMITS = Object.freeze({
  maxPairs: 16,
  maxLength: 512,
  maxQueryChars: 2000,
  maxCandidateChars: 4000,
  requestTimeoutMs: 5000,
  startupTimeoutMs: 30000,
  maxPending: 2,
})

const CODE = RERANK_LOCAL_PROVIDER_CODES
const COMPONENT = RERANK_LOCAL_COMPONENT
const err = (code, message, details) => new RerankLocalProviderError(code, message, details)
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const shortMessage = (error) => { try { return String(error && error.message ? error.message : error).slice(0, 300) } catch { return 'unknown error' } }
const HEX64 = /^[0-9a-f]{64}$/
const OUTPUT_CONTRACT = Object.freeze({ type: 'raw-logit', calibrated: false, probability: null, note: 'raw cross-encoder logit; calibration is owned by the stage-3 policy' })

function pinProblem(value) {
  if (!isRecord(value)) return 'expectedAssets must contain onnxModel and tokenizer pins'
  for (const name of ['onnxModel', 'tokenizer']) {
    const a = value[name]
    if (!isRecord(a) || !Number.isInteger(a.bytes) || a.bytes < 1 || typeof a.sha256 !== 'string' || !HEX64.test(a.sha256)) return 'expectedAssets.' + name + ' must carry positive integer bytes and a lowercase sha256 hex digest'
  }
  return null
}

function parseOptions(raw) {
  if (raw === undefined || raw === null) return { mode: 'off' }
  if (!isRecord(raw)) return { mode: 'unavailable', message: 'reranker options must be an object; default is off' }
  if (raw.enabled === false) return { mode: 'off' }
  const hasAnyPath = raw.modelDir !== undefined || raw.tokenizerDir !== undefined || raw.runtimeDir !== undefined
  if (raw.enabled !== true && !hasAnyPath) return { mode: 'off' }
  const fail = (message) => ({ mode: 'unavailable', message })
  for (const key of ['runtimeDir', 'modelDir', 'tokenizerDir']) {
    if (typeof raw[key] !== 'string' || raw[key].trim() === '') return fail('explicit trusted ' + key + ' is required when the reranker is enabled')
    if (!path.isAbsolute(raw[key]) || raw[key].includes('\0')) return fail(key + ' must be an absolute path')
  }
  const nodePath = raw.nodePath === undefined ? process.execPath : raw.nodePath
  if (typeof nodePath !== 'string' || !path.isAbsolute(nodePath) || nodePath.includes('\0')) return fail('nodePath must be an absolute path')
  if (raw.cacheDir !== undefined && (typeof raw.cacheDir !== 'string' || !path.isAbsolute(raw.cacheDir) || raw.cacheDir.includes('\0'))) return fail('cacheDir must be an absolute path when provided')
  const assets = raw.expectedAssets === undefined ? RERANK_LOCAL_DEFAULT_ASSETS : raw.expectedAssets
  const pinError = pinProblem(assets)
  if (pinError) return fail(pinError)
  const checkInt = (key, fallback, min, max) => {
    const value = raw[key] === undefined ? fallback : raw[key]
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(key + ' must be an integer in ' + min + '..' + max)
    return value
  }
  try {
    const out = {
      runtimeDir: raw.runtimeDir, modelDir: raw.modelDir, tokenizerDir: raw.tokenizerDir, nodePath,
      cacheDir: raw.cacheDir === undefined ? null : raw.cacheDir,
      expectedAssets: { onnxModel: { bytes: assets.onnxModel.bytes, sha256: assets.onnxModel.sha256 }, tokenizer: { bytes: assets.tokenizer.bytes, sha256: assets.tokenizer.sha256 } },
      maxPairs: checkInt('maxPairs', RERANK_LOCAL_LIMITS.maxPairs, 1, 16),
      maxLength: checkInt('maxLength', RERANK_LOCAL_LIMITS.maxLength, 16, 512),
      maxQueryChars: checkInt('maxQueryChars', RERANK_LOCAL_LIMITS.maxQueryChars, 16, 4000),
      maxCandidateChars: checkInt('maxCandidateChars', RERANK_LOCAL_LIMITS.maxCandidateChars, 16, 8000),
      requestTimeoutMs: checkInt('requestTimeoutMs', RERANK_LOCAL_LIMITS.requestTimeoutMs, 20, 120000),
      startupTimeoutMs: checkInt('startupTimeoutMs', RERANK_LOCAL_LIMITS.startupTimeoutMs, 20, 120000),
      maxPending: checkInt('maxPending', RERANK_LOCAL_LIMITS.maxPending, 1, 8),
    }
    return { mode: 'configured', opts: out }
  } catch (error) { return fail(shortMessage(error)) }
}

function inertProvider({ state, code, message, opts, onAudit }) {
  const startedAt = performance.now()
  let closed = false
  const failure = err(code, message || code)
  const statusModel = { ...RERANK_LOCAL_MODEL }
  const limits = opts ? { maxPairs: opts.maxPairs, maxLength: opts.maxLength, maxQueryChars: opts.maxQueryChars, maxCandidateChars: opts.maxCandidateChars, requestTimeoutMs: opts.requestTimeoutMs, startupTimeoutMs: opts.startupTimeoutMs, maxPending: opts.maxPending } : { ...RERANK_LOCAL_LIMITS }
  const rejectCall = () => Promise.reject(closed ? err(CODE.CLOSED, 'local reranker provider is closed') : failure)
  const provider = {
    schemaVersion: RERANK_LOCAL_PROVIDER_SCHEMA_VERSION, component: COMPONENT, kind: 'cross-encoder-reranker',
    model: RERANK_LOCAL_MODEL, modelId: RERANK_LOCAL_MODEL.modelId, modelVersion: RERANK_LOCAL_MODEL.modelVersion,
    get available() { return false },
    get reason() { return closed ? CODE.CLOSED : failure.code },
    scorePairs() { return rejectCall() },
    warmup() { return rejectCall() },
    async close() { closed = true },
    status() {
      return Object.freeze({
        schemaVersion: RERANK_LOCAL_PROVIDER_SCHEMA_VERSION, component: COMPONENT, kind: 'cross-encoder-reranker',
        configured: state !== 'off', state: closed ? 'closed' : state, available: false, reason: closed ? CODE.CLOSED : failure.code, message: failure.message,
        model: statusModel, output: OUTPUT_CONTRACT, capabilities: { scorePairs: false, rawLogits: false, calibratedProbabilities: false },
        integrity: null, counters: Object.freeze({ requested: 0, completed: 0, failed: 0, timeouts: 0, cancelled: 0, rejected: 0, lateReplies: 0 }),
        pending: 0, maxPending: limits.maxPending, childPid: null, loadMs: null, readyAt: null,
        lastError: { code: failure.code, message: failure.message }, lastRequest: null, limits, startupMs: Math.max(0, performance.now() - startedAt), stderrTail: null,
      })
    },
  }
  try { if (typeof onAudit === 'function') onAudit({ schemaVersion: 1, component: COMPONENT, type: state === 'off' ? 'off' : 'unavailable', at: new Date().toISOString(), code: failure.code, message: failure.message }) } catch { /* audit is best effort */ }
  return Object.freeze(provider)
}

export function createLocalRerankerProvider(options = {}) {
  const startedAt = performance.now()
  const onAudit = isRecord(options) && typeof options.onAudit === 'function' ? options.onAudit : null
  const parsed = parseOptions(options)
  if (parsed.mode === 'off') return inertProvider({ state: 'off', code: CODE.OFF, message: 'optional local reranker is disabled by default', opts: null, onAudit })
  if (parsed.mode === 'unavailable') return inertProvider({ state: 'unavailable', code: CODE.CONFIG_INVALID, message: parsed.message, opts: null, onAudit })
  const opts = parsed.opts
  const audit = (type, fields = {}) => { try { if (onAudit) onAudit({ schemaVersion: 1, component: COMPONENT, type, at: new Date().toISOString(), ...fields }) } catch { /* caller audit callback cannot break scoring */ } }

  const childModule = fileURLToPath(new URL('./reranker-local-child.js', import.meta.url))
  const env = { ELECTRON_RUN_AS_NODE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_OFFLINE: '1' }
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'PATH', 'Path', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) if (typeof process.env[k] === 'string') env[k] = process.env[k]
  env.M3_RERANK_LOCAL_CHILD_CFG = JSON.stringify({
    schemaVersion: 1, runtimeDir: opts.runtimeDir, modelDir: opts.modelDir, tokenizerDir: opts.tokenizerDir,
    modelId: RERANK_LOCAL_MODEL.modelId, modelVersion: RERANK_LOCAL_MODEL.modelVersion, maxLength: opts.maxLength,
    expectedAssets: opts.expectedAssets, ...(opts.cacheDir ? { cacheDir: opts.cacheDir } : {}),
  })

  let state = 'idle'; let reason = CODE.NOT_WARMED; let closed = false
  let child = null; let childExited = true; let exitListener = null
  let startupPromise = null
  let readyAt = null; let loadMs = null; let lastError = null; let lastRequest = null
  let integrity = null; let packages = null
  let sequence = 0; let stderrTail = ''
  let closePromise = null
  const pending = new Map()
  const counters = { requested: 0, completed: 0, failed: 0, timeouts: 0, cancelled: 0, rejected: 0, lateReplies: 0 }

  const settle = (id, ok, value) => {
    const p = pending.get(id); if (!p) { if (!closed && (state === 'ready' || state === 'unavailable')) counters.lateReplies += 1; return }
    pending.delete(id); if (p.timer) clearTimeout(p.timer)
    if (p.signal && p.onAbort) { try { p.signal.removeEventListener('abort', p.onAbort) } catch { /* ignore */ } }
    if (ok) p.resolve(value)
    else { p.reject(value); if (p.kind !== 'warmup') counters.failed += 1 }
  }
  const rejectAll = (error) => { for (const id of [...pending.keys()]) settle(id, false, error) }

  function auditUnavailable(code, message) {
    lastError = { code, message: String(message || code).slice(0, 400) }
    if (state !== 'unavailable') { state = 'unavailable'; reason = code; audit('unavailable', { code, message: lastError.message }) }
  }
  function markUnavailable(code, message, details) {
    if (closed) return
    auditUnavailable(code, message)
    rejectAll(err(code, message || code, details))
  }
  function failWorker(code, message, details) {
    if (closed) return
    markUnavailable(code, message, details)
    if (child && !childExited) { try { child.kill() } catch { /* already gone */ } }
  }

  function spawnChild() {
    if (child && !childExited) return
    childExited = false; stderrTail = ''
    try {
      child = fork(childModule, [], { execPath: opts.nodePath, cwd: opts.runtimeDir, env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'json' })
    } catch (error) {
      child = null; childExited = true
      markUnavailable(CODE.SPAWN_FAILED, 'cannot start isolated reranker child: ' + shortMessage(error), { stage: 'spawn' })
      throw err(CODE.SPAWN_FAILED, shortMessage(error), { stage: 'spawn' })
    }
    if (child.stderr) child.stderr.on('data', (chunk) => { stderrTail = (stderrTail + String(chunk)).slice(-2000) })
    child.on('message', (msg) => {
      if (!isRecord(msg)) return
      if (msg.type === 'fatal') { failWorker(typeof msg.code === 'string' && msg.code.startsWith('M3_RERANK_') ? msg.code : CODE.CHILD_FATAL, typeof msg.error === 'string' ? msg.error : 'reranker child fatal error', { stage: 'fatal' }); return }
      if (!Number.isInteger(msg.id)) return
      const p = pending.get(msg.id)
      if (!p) { if (!closed) counters.lateReplies += 1; return }
      if (msg.ok !== true) {
        const code = typeof msg.code === 'string' && msg.code.startsWith('M3_RERANK_') ? msg.code : CODE.INFER_FAILED
        const error = err(code, String(msg.error || 'reranker child reported failure').slice(0, 300), { stage: typeof msg.stage === 'string' ? msg.stage : 'unknown' })
        settle(msg.id, false, error)
        if ([CODE.CHILD_FATAL, CODE.LOAD_FAILED, CODE.MODEL_INTEGRITY, CODE.CONFIG_INVALID].includes(code)) failWorker(code, error.message, error.details)
        return
      }
      if (p.kind === 'warmup') {
        if (!isRecord(msg.integrity) || !Number.isFinite(msg.loadMs)) { settle(msg.id, false, err(CODE.BAD_OUTPUT, 'reranker child returned an invalid warmup reply')); return }
        settle(msg.id, true, { loadMs: msg.loadMs, integrity: msg.integrity, packages: isRecord(msg.packages) ? msg.packages : null })
        return
      }
      const rawLogits = msg.rawLogits
      if (!Array.isArray(rawLogits) || rawLogits.length !== p.expectedCount || rawLogits.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
        settle(msg.id, false, err(CODE.BAD_OUTPUT, 'reranker child returned invalid raw logits'))
        failWorker(CODE.BAD_OUTPUT, 'reranker child returned invalid raw logits', { stage: 'reply' })
        return
      }
      settle(msg.id, true, {
        rawLogits: rawLogits.slice(), tokenizeMs: Number.isFinite(msg.tokenizeMs) ? msg.tokenizeMs : null, inferMs: Number.isFinite(msg.inferMs) ? msg.inferMs : null,
        totalMs: Number.isFinite(msg.totalMs) ? msg.totalMs : null, sequenceLength: Number.isFinite(msg.sequenceLength) ? msg.sequenceLength : null, tokenCount: Number.isFinite(msg.tokenCount) ? msg.tokenCount : null,
      })
    })
    child.on('error', (error) => {
      if (closed || state === 'unavailable') return
      markUnavailable(CODE.SPAWN_FAILED, 'reranker child process error: ' + shortMessage(error), { stage: 'child' })
    })
    exitListener = (code, signal) => {
      childExited = true
      if (closed || state === 'unavailable') return
      markUnavailable(CODE.CHILD_EXIT, 'reranker child exited (code=' + String(code) + ', signal=' + String(signal) + ')', { stage: 'exit', exitCode: code, signal })
    }
    child.on('exit', exitListener)
    audit('spawned', { childPid: child.pid })
  }

  const send = (message) => {
    if (!child || childExited || !child.connected) throw err(closed ? CODE.CLOSED : CODE.CHILD_EXIT, 'reranker child IPC is not connected')
    child.send(message)
  }

  function request({ type, payload, kind, timeoutMs, signal, expectedCount }) {
    return new Promise((resolve, reject) => {
      if (closed) { counters.rejected += 1; reject(err(CODE.CLOSED, 'local reranker provider is closed')); return }
      if (state === 'unavailable') { counters.rejected += 1; reject(err(reason || CODE.UNAVAILABLE, 'local reranker provider is unavailable: ' + (reason || CODE.UNAVAILABLE))); return }
      if (signal && signal.aborted) { counters.cancelled += 1; reject(err(CODE.CANCELLED, 'rerank ' + type + ' cancelled before start', { stage: 'cancel' })); return }
      if (pending.size >= opts.maxPending) { counters.rejected += 1; reject(err(CODE.BUSY, 'reranker queue is at its configured bound', { maxPending: opts.maxPending })); return }
      const id = ++sequence
      const entry = { id, kind, resolve, reject, timer: null, signal: signal || null, onAbort: null, expectedCount }
      pending.set(id, entry)
      entry.timer = setTimeout(() => {
        if (!pending.has(id)) return
        counters.timeouts += 1
        failWorker(CODE.TIMEOUT, 'rerank ' + type + ' exceeded ' + timeoutMs + 'ms', { stage: type, timeoutMs })
      }, timeoutMs)
      if (signal) {
        entry.onAbort = () => {
          if (!pending.has(id)) return
          counters.cancelled += 1
          failWorker(CODE.CANCELLED, 'rerank ' + type + ' cancelled', { stage: 'cancel' })
        }
        try { signal.addEventListener('abort', entry.onAbort, { once: true }) } catch { /* validated below */ }
      }
      try {
        if (type === 'warmup') send({ id, type: 'warmup' })
        else send({ id, type: 'scorePairs', query: payload.query, candidates: payload.candidates })
      } catch (error) {
        if (!pending.has(id)) return
        failWorker(CODE.CHILD_EXIT, shortMessage(error), { stage: 'send' })
      }
    })
  }

  function ensureReady(timeoutMs, signal) {
    if (closed) return Promise.reject(err(CODE.CLOSED, 'local reranker provider is closed'))
    if (state === 'ready') return Promise.resolve({ ready: true })
    if (state === 'unavailable') return Promise.reject(err(reason || CODE.UNAVAILABLE, 'local reranker provider is unavailable: ' + (reason || CODE.UNAVAILABLE)))
    if (signal && signal.aborted) { counters.cancelled += 1; return Promise.reject(err(CODE.CANCELLED, 'reranker request cancelled before start', { stage: 'cancel' })) }
    if (!startupPromise) {
      state = 'starting'; reason = CODE.STARTING; audit('loading', { startupTimeoutMs: timeoutMs })
      const warmTimeout = Math.max(20, Math.min(timeoutMs, opts.startupTimeoutMs))
      startupPromise = (async () => {
        spawnChild()
        const ready = await request({ type: 'warmup', kind: 'warmup', payload: null, timeoutMs: warmTimeout, signal: signal || null })
        if (closed) throw err(CODE.CLOSED, 'local reranker provider was closed during startup')
        state = 'ready'; reason = null; readyAt = new Date().toISOString(); loadMs = ready.loadMs; integrity = Object.freeze(ready.integrity); packages = ready.packages ? Object.freeze(ready.packages) : null
        audit('ready', { loadMs, modelId: RERANK_LOCAL_MODEL.modelId, modelVersion: RERANK_LOCAL_MODEL.modelVersion })
        return { ready: true, loadMs, integrity, packages }
      })().catch((error) => {
        const typed = error instanceof RerankLocalProviderError ? error : err(CODE.LOAD_FAILED, shortMessage(error), { stage: 'startup' })
        if (!closed && state !== 'unavailable') markUnavailable(typed.code || CODE.LOAD_FAILED, typed.message, typed.details || { stage: 'startup' })
        throw typed
      }).finally(() => { startupPromise = null })
      return startupPromise
    }
    const shared = startupPromise
    return new Promise((resolve, reject) => {
      let done = false; let timer = null
      const cleanup = () => { if (timer) clearTimeout(timer); if (signal && onAbort) { try { signal.removeEventListener('abort', onAbort) } catch { /* ignore */ } } }
      const finish = (fn, value) => { if (done) return; done = true; cleanup(); fn(value) }
      timer = setTimeout(() => {
        if (done) return
        counters.timeouts += 1
        const error = err(CODE.TIMEOUT, 'rerank startup exceeded ' + timeoutMs + 'ms', { stage: 'startup', timeoutMs })
        finish(reject, error)
        if (!closed) failWorker(CODE.TIMEOUT, error.message, error.details)
      }, timeoutMs)
      const onAbort = () => {
        if (done) return
        counters.cancelled += 1
        const error = err(CODE.CANCELLED, 'reranker startup cancelled', { stage: 'cancel' })
        finish(reject, error)
        if (!closed) failWorker(CODE.CANCELLED, error.message, error.details)
      }
      if (signal) { try { signal.addEventListener('abort', onAbort, { once: true }) } catch { /* ignore */ } }
      shared.then((value) => finish(resolve, value), (error) => finish(reject, error))
    })
  }

  async function warmup(callOptions = {}) {
    if (closed) throw err(CODE.CLOSED, 'local reranker provider is closed')
    const call = isRecord(callOptions) ? callOptions : {}
    let timeoutMs = opts.startupTimeoutMs
    if (call.timeoutMs !== undefined) { if (!Number.isInteger(call.timeoutMs) || call.timeoutMs < 20 || call.timeoutMs > 120000) throw err(CODE.INVALID_INPUT, 'timeoutMs must be an integer in 20..120000'); timeoutMs = call.timeoutMs }
    if (call.signal !== undefined && (!call.signal || typeof call.signal.addEventListener !== 'function' || typeof call.signal.aborted !== 'boolean')) throw err(CODE.INVALID_INPUT, 'signal must be an AbortSignal')
    const ready = await ensureReady(timeoutMs, call.signal || null)
    return Object.freeze({ ready: true, model: RERANK_LOCAL_MODEL, output: OUTPUT_CONTRACT, loadMs, readyAt, integrity, packages })
  }

  async function scorePairs(input) {
    if (closed) { counters.rejected += 1; throw err(CODE.CLOSED, 'local reranker provider is closed') }
    if (!isRecord(input)) { counters.rejected += 1; throw err(CODE.INVALID_INPUT, 'scorePairs expects { query, candidates }') }
    if (state === 'unavailable') { counters.rejected += 1; throw err(reason || CODE.UNAVAILABLE, 'local reranker provider is unavailable: ' + (reason || CODE.UNAVAILABLE)) }
    if (state === 'off') { counters.rejected += 1; throw err(CODE.OFF, 'optional local reranker is disabled by default') }
    const call = input
    let timeoutMs = opts.requestTimeoutMs
    if (call.timeoutMs !== undefined) { if (!Number.isInteger(call.timeoutMs) || call.timeoutMs < 20 || call.timeoutMs > 120000) { counters.rejected += 1; throw err(CODE.INVALID_INPUT, 'timeoutMs must be an integer in 20..120000') } timeoutMs = call.timeoutMs }
    if (call.signal !== undefined && (!call.signal || typeof call.signal.addEventListener !== 'function' || typeof call.signal.aborted !== 'boolean')) { counters.rejected += 1; throw err(CODE.INVALID_INPUT, 'signal must be an AbortSignal') }
    if (call.signal && call.signal.aborted) { counters.cancelled += 1; throw err(CODE.CANCELLED, 'rerank request cancelled before start', { stage: 'cancel' }) }
    if (typeof call.query !== 'string' || call.query.trim() === '') { counters.rejected += 1; throw err(CODE.INVALID_INPUT, 'query must be a non-empty string') }
    const queryChars = Array.from(call.query).length
    if (queryChars > opts.maxQueryChars) { counters.rejected += 1; throw err(CODE.INVALID_INPUT, 'query exceeds maxQueryChars=' + opts.maxQueryChars, { maxQueryChars: opts.maxQueryChars, actualChars: queryChars }) }
    if (!Array.isArray(call.candidates) || call.candidates.length < 1 || call.candidates.length > opts.maxPairs) { counters.rejected += 1; throw err(CODE.INVALID_INPUT, 'candidates must be an array of 1..' + opts.maxPairs + ' items') }
    const candidates = call.candidates.map((candidate, index) => {
      let text; let id = null
      if (typeof candidate === 'string') text = candidate
      else if (isRecord(candidate) && typeof candidate.text === 'string') { text = candidate.text; if (candidate.id !== undefined && candidate.id !== null) { if (typeof candidate.id !== 'string' || candidate.id.length > 256) throw err(CODE.INVALID_INPUT, 'candidate id at index ' + index + ' must be a string of at most 256 chars'); id = candidate.id } } else throw err(CODE.INVALID_INPUT, 'candidate at index ' + index + ' must be a non-empty string or { id, text }')
      if (text.trim() === '') throw err(CODE.INVALID_INPUT, 'candidate at index ' + index + ' must be non-empty')
      const chars = Array.from(text).length
      if (chars > opts.maxCandidateChars) throw err(CODE.INVALID_INPUT, 'candidate at index ' + index + ' exceeds maxCandidateChars=' + opts.maxCandidateChars, { index, maxCandidateChars: opts.maxCandidateChars, actualChars: chars })
      return Object.freeze({ index, id, text })
    }).filter((candidate) => candidate !== undefined)
    const started = performance.now()
    counters.requested += 1
    try {
      await ensureReady(timeoutMs, call.signal || null)
      const elapsed = performance.now() - started
      const remaining = Math.floor(timeoutMs - elapsed)
      if (remaining <= 0) { counters.timeouts += 1; throw err(CODE.TIMEOUT, 'rerank request exceeded ' + timeoutMs + 'ms before scoring', { stage: 'startup', timeoutMs }) }
      const raw = await request({ type: 'scorePairs', kind: 'score', payload: { query: call.query, candidates: candidates.map((candidate) => candidate.text) }, timeoutMs: remaining, signal: call.signal || null, expectedCount: candidates.length })
      counters.completed += 1
      const totalMs = Math.round(performance.now() - started)
      lastRequest = { candidateCount: candidates.length, queryChars, totalMs, loadMs, sequenceLength: raw.sequenceLength, tokenCount: raw.tokenCount, rawLogits: raw.rawLogits.slice() }
      audit('scorePairs.completed', { candidateCount: candidates.length, totalMs, loadMs, sequenceLength: raw.sequenceLength })
      return Object.freeze({
        schemaVersion: RERANK_LOCAL_PROVIDER_SCHEMA_VERSION, component: COMPONENT, ok: true, model: RERANK_LOCAL_MODEL, orientation: 'query-first', output: OUTPUT_CONTRACT,
        scores: Object.freeze(candidates.map((candidate, index) => Object.freeze({ index: candidate.index, id: candidate.id, rawLogit: raw.rawLogits[index] }))),
        rawLogits: Object.freeze(raw.rawLogits.slice()),
        metrics: Object.freeze({ elapsedMs: totalMs, loadMs, childTotalMs: raw.totalMs, tokenizeMs: raw.tokenizeMs, inferMs: raw.inferMs, sequenceLength: raw.sequenceLength, tokenCount: raw.tokenCount }),
      })
    } catch (error) {
      const typed = error instanceof RerankLocalProviderError ? error : err(CODE.INFER_FAILED, shortMessage(error))
      audit('scorePairs.failed', { code: typed.code, candidateCount: candidates.length })
      throw typed
    }
  }

  const provider = {
    schemaVersion: RERANK_LOCAL_PROVIDER_SCHEMA_VERSION, component: COMPONENT, kind: 'cross-encoder-reranker',
    model: RERANK_LOCAL_MODEL, modelId: RERANK_LOCAL_MODEL.modelId, modelVersion: RERANK_LOCAL_MODEL.modelVersion,
    get available() { return state === 'ready' && !closed },
    get reason() { return closed ? CODE.CLOSED : reason },
    get state() { return state },
    scorePairs, warmup,
    close() {
      if (closePromise) return closePromise
      closePromise = (async () => {
        if (closed) return
        closed = true
        rejectAll(err(CODE.CLOSED, 'local reranker provider closed'))
        try { if (child && !childExited && child.connected) child.send({ id: ++sequence, type: 'shutdown' }) } catch { /* already disconnected */ }
        await new Promise((resolve) => {
          if (!child || childExited) return resolve()
          let done = false
          const finish = () => { if (done) return; done = true; clearTimeout(killTimer); clearTimeout(finishTimer); resolve() }
          child.once('exit', finish)
          const killTimer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } }, 400)
          const finishTimer = setTimeout(finish, 1000)
        })
        state = 'closed'; reason = CODE.CLOSED; audit('closed', { loadMs })
      })()
      return closePromise
    },
    status() {
      return Object.freeze({
        schemaVersion: RERANK_LOCAL_PROVIDER_SCHEMA_VERSION, component: COMPONENT, kind: 'cross-encoder-reranker', configured: true,
        state: closed ? 'closed' : state, available: state === 'ready' && !closed, reason: closed ? CODE.CLOSED : reason,
        model: RERANK_LOCAL_MODEL, output: OUTPUT_CONTRACT,
        capabilities: { scorePairs: state === 'ready' && !closed, rawLogits: state === 'ready' && !closed, calibratedProbabilities: false },
        integrity, packages, counters: { ...counters }, pending: pending.size, maxPending: opts.maxPending,
        childPid: child && !childExited && Number.isInteger(child.pid) ? child.pid : null, loadMs, readyAt, lastError, lastRequest,
        limits: { maxPairs: opts.maxPairs, maxLength: opts.maxLength, maxQueryChars: opts.maxQueryChars, maxCandidateChars: opts.maxCandidateChars, requestTimeoutMs: opts.requestTimeoutMs, startupTimeoutMs: opts.startupTimeoutMs, maxPending: opts.maxPending },
        startupMs: Math.max(0, performance.now() - startedAt), stderrTail: stderrTail || null,
      })
    },
  }
  return Object.freeze(provider)
}

export default { createLocalRerankerProvider, RERANK_LOCAL_MODEL, RERANK_LOCAL_DEFAULT_ASSETS, RERANK_LOCAL_LIMITS, RERANK_LOCAL_PROVIDER_CODES, RerankLocalProviderError }
