/**
 * OPTIONAL, EXPLICITLY CONFIGURED experimental local semantic embedding producer.
 *
 * This is NOT a DSH official API. It forks our own child process and asks an
 * already installed third-party runtime (dsh-prime-memory's private memory/runtime
 * cache in the verified workstation setup) to load a pinned local ONNX model.
 * There are NO default paths: the caller must pass trusted absolute runtimeDir
 * and modelDir from explicit configuration. Nothing is discovered by scanning
 * profiles, other plugins, credentials or user memory; no network/model download
 * is attempted; model files are only read and SHA-256 verified.
 *
 * Missing config / bad asset digests / failed warmup => available:false, typed
 * reason, embed() rejects with typed error and emits zero vectors. No hash,
 * n-gram or pseudo-random fallback exists. Normal continuity stays dense=off.
 *
 * Integration: pass this provider as `models` to createM3AssociationProvider
 * (it exposes modelId/modelVersion/dim/available/embed). For persisted vectors
 * use actor.m3.vectors (M3 vector primitive) keyed by provider.model and item
 * contentHash, and state 'ready' only after all required item vectors are stored.
 */
import { createReadStream } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

export const EMBEDDING_LOCAL_PROVIDER_SCHEMA_VERSION = 1
export const EMBEDDING_LOCAL_COMPONENT = 'm3-embedding-local-provider'
export const EMBEDDING_LOCAL_PROVIDER_CODES = Object.freeze({
  CONFIG_MISSING: 'M3_EMBEDDING_CONFIG_MISSING',
  CONFIG_INVALID: 'M3_EMBEDDING_CONFIG_INVALID',
  RUNTIME_INTEGRITY: 'M3_EMBEDDING_RUNTIME_INTEGRITY',
  MODEL_INTEGRITY: 'M3_EMBEDDING_MODEL_INTEGRITY',
  VERIFY_FAILED: 'M3_EMBEDDING_VERIFY_FAILED',
  SPAWN_FAILED: 'M3_EMBEDDING_SPAWN_FAILED',
  CHILD_EXIT: 'M3_EMBEDDING_CHILD_EXIT',
  CHILD_LOAD_FAILED: 'M3_EMBEDDING_CHILD_LOAD_FAILED',
  CHILD_FATAL: 'M3_EMBEDDING_CHILD_FATAL',
  TIMEOUT: 'M3_EMBEDDING_TIMEOUT',
  CANCELLED: 'M3_EMBEDDING_CANCELLED',
  CLOSED: 'M3_EMBEDDING_CLOSED',
  UNAVAILABLE: 'M3_EMBEDDING_UNAVAILABLE',
  BUSY: 'M3_EMBEDDING_BUSY',
  INVALID_INPUT: 'M3_EMBEDDING_INVALID_INPUT',
  INPUT_TOKEN_LIMIT: 'M3_EMBEDDING_INPUT_TOKEN_LIMIT',
  BAD_VECTOR: 'M3_EMBEDDING_BAD_VECTOR',
  INFER_FAILED: 'M3_EMBEDDING_INFER_FAILED',
})

export class EmbeddingLocalProviderError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'EmbeddingLocalProviderError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

const MODEL_FILES = Object.freeze([
  { path: 'config.json', size: 1765, sha256: '6e1f06404b7163e0325ed2ea3e6781cde50f4a50b31780a95ad0d30e8404d77b' },
  { path: 'added_tokens.json', size: 35, sha256: '50b2f405ba56a26d4913fd772089992252d7f942123cc0a034d96424221ba946' },
  { path: 'special_tokens_map.json', size: 662, sha256: '2f7b0adf4fb469770bb1490e3e35df87b1dc578246c5e7e6fc76ecf33213a397' },
  { path: 'tokenizer_config.json', size: 1156830, sha256: '3ca953eea6c3c9fcda9cf3df22949ff18b216f7c74bd6459230f3f1013953f3a' },
  { path: 'generation_config.json', size: 133, sha256: '1fb1efd221c1ca88a736d1b36cb47d754c177677e222acb3b1e5424c5d664870' },
  { path: 'tokenizer.json', size: 20323312, sha256: '4dda02faaf32bc91031dc8c88457ac272b00c1016cc679757d1c441b248b9c47' },
  { path: 'onnx/model_quantized.onnx', size: 567874, sha256: '172efde319fe1542dc41f31be6154910b05b78f7a861c265c4600eec906bd6d8' },
  { path: 'onnx/model_quantized.onnx_data', size: 308890624, sha256: '705626e28e4c23c82ade34566b4197d97f534c12275fa406dfb71e9937d388c0' },
])
const RUNTIME_FILES = Object.freeze([
  { path: 'package.json', size: 119, sha256: '8ab1913a5d1b3cd575a16d8a6830de426200aefb0fe8ae0f0dc8659c2708d647' },
  { path: 'node_modules/@huggingface/transformers/package.json', size: 2673, sha256: '9cf12901d934e5a0628c6f163484abade392ab2d3b369d458ed3dfdeaa7f9a39' },
  { path: 'node_modules/@huggingface/transformers/dist/transformers.node.cjs', size: 1307721, sha256: '398bcef3e3b36d189d39c00dcf2e1c31e22e72ca83969c753800fa158c8df5a4' },
  { path: 'node_modules/onnxruntime-node/package.json', size: 1563, sha256: '30510b52b3ba218598fd66d9e958ee1540a259ab474de5fc85365be25767094c' },
  { path: 'node_modules/onnxruntime-common/package.json', size: 949, sha256: '03cd7020d914b59c0a4fef7e9d566565cca8f77f80392418aa08b02903151745' },
])

/** Pinned model identity. modelVersion also encodes quantization and pooling. */
export const LOCAL_EMBEDDING_MODEL = Object.freeze({
  modelId: 'embeddinggemma-300m',
  modelVersion: 'q8-mean-5090578d9565',
  dim: 768,
  revision: '5090578d9565bb06545b4552f76e6bc2c93e4a66',
  repo: 'onnx-community/embeddinggemma-300m-ONNX',
  dtype: 'q8',
  pooling: 'mean',
  normalize: true,
})

export const LOCAL_EMBEDDING_LIMITS = Object.freeze({
  maxInputChars: 480,
  maxInputTokens: 1024,
  runtimeHardCapTokens: 1536,
  requestTimeoutMs: 15000,
  startupTimeoutMs: 30000,
  maxPending: 4,
})

const CODE = EMBEDDING_LOCAL_PROVIDER_CODES
const COMPONENT = EMBEDDING_LOCAL_COMPONENT
const err = (code, message, details) => new EmbeddingLocalProviderError(code, message, details)
const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const has = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k)
const within = (root, child) => { const rel = path.relative(root, child); return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel) }
const shortMessage = (e) => { try { return String(e && e.message ? e.message : e).slice(0, 300) } catch { return 'unknown error' } }

async function digestFile(realFile) {
  return await new Promise((resolve, reject) => {
    const h = createHash('sha256')
    const stream = createReadStream(realFile)
    stream.on('data', (chunk) => h.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(h.digest('hex')))
  })
}

async function checkManifest(rootInput, manifest) {
  let root; try { root = await fsp.realpath(rootInput) } catch (e) { return { ok: false, issue: 'root-unavailable', root: null } }
  let rst; try { rst = await fsp.stat(root) } catch { rst = null }
  if (!rst || !rst.isDirectory()) return { ok: false, issue: 'root-not-directory', root }
  const mismatches = []
  let bytes = 0
  for (const expected of manifest) {
    const lexical = path.resolve(root, expected.path)
    if (!within(root, lexical)) { mismatches.push({ path: expected.path, issue: 'path-escape' }); continue }
    let real; try { real = await fsp.realpath(lexical) } catch { mismatches.push({ path: expected.path, issue: 'missing' }); continue }
    if (!within(root, real)) { mismatches.push({ path: expected.path, issue: 'symlink-escape' }); continue }
    let st; try { st = await fsp.stat(real) } catch { mismatches.push({ path: expected.path, issue: 'missing' }); continue }
    if (!st.isFile()) { mismatches.push({ path: expected.path, issue: 'not-file' }); continue }
    if (st.size !== expected.size) { mismatches.push({ path: expected.path, issue: 'size-mismatch', expectedSize: expected.size, actualSize: st.size }); continue }
    let actual; try { actual = await digestFile(real) } catch { mismatches.push({ path: expected.path, issue: 'read-failed' }); continue }
    if (actual !== expected.sha256) { mismatches.push({ path: expected.path, issue: 'sha256-mismatch', expectedSha256: expected.sha256, actualSha256: actual }); continue }
    bytes += st.size
  }
  return { ok: mismatches.length === 0, root, bytes, filesVerified: manifest.length - mismatches.length, manifestDigest: sha256(JSON.stringify(manifest)), mismatches }
}

/** Read-only asset verification. Never writes, spawns or touches unrelated files. */
export async function verifyLocalEmbeddingAssets(input = {}) {
  const runtimeDir = isRecord(input) ? input.runtimeDir : undefined
  const modelDir = isRecord(input) ? input.modelDir : undefined
  if (typeof runtimeDir !== 'string' || runtimeDir.trim() === '' || typeof modelDir !== 'string' || modelDir.trim() === '') {
    return { ok: false, code: CODE.CONFIG_MISSING, message: 'explicit runtimeDir and modelDir are required; there are no default asset paths' }
  }
  if (!path.isAbsolute(runtimeDir) || !path.isAbsolute(modelDir) || runtimeDir.includes('\0') || modelDir.includes('\0')) {
    return { ok: false, code: CODE.CONFIG_INVALID, message: 'runtimeDir and modelDir must be absolute paths' }
  }
  try {
    const runtime = await checkManifest(runtimeDir, RUNTIME_FILES)
    if (!runtime.ok) return { ok: false, code: runtime.root === null ? CODE.RUNTIME_INTEGRITY : CODE.RUNTIME_INTEGRITY, message: 'pinned local embedding runtime failed integrity verification', details: { asset: 'runtime', issue: runtime.issue || 'digest', mismatches: runtime.mismatches || [] }, runtime }
    const model = await checkManifest(modelDir, MODEL_FILES)
    if (!model.ok) return { ok: false, code: CODE.MODEL_INTEGRITY, message: 'pinned EmbeddingGemma model failed integrity verification', details: { asset: 'model', issue: model.issue || 'digest', mismatches: model.mismatches || [] }, runtime, model }
    return { ok: true, runtime: { ...runtime, package: 'dsh-memory-runtime', transformersVersion: '4.2.0', onnxruntimeVersion: '1.24.3' }, model: { ...model, ...LOCAL_EMBEDDING_MODEL, files: MODEL_FILES } }
  } catch (e) { return { ok: false, code: CODE.VERIFY_FAILED, message: 'asset verification failed: ' + shortMessage(e) } }
}

function configProblem(opts) {
  if (!isRecord(opts)) return 'options must be an explicit object with runtimeDir and modelDir'
  if (typeof opts.runtimeDir !== 'string' || opts.runtimeDir.trim() === '' || typeof opts.modelDir !== 'string' || opts.modelDir.trim() === '') return 'explicit runtimeDir and modelDir are required'
  if (!path.isAbsolute(opts.runtimeDir) || !path.isAbsolute(opts.modelDir)) return 'runtimeDir and modelDir must be absolute paths'
  const checkInt = (name, def, min, max) => { if (opts[name] === undefined) return def; if (!Number.isInteger(opts[name]) || opts[name] < min || opts[name] > max) throw new Error(name + ' must be an integer in ' + min + '..' + max); return opts[name] }
  try {
    const out = { runtimeDir: opts.runtimeDir, modelDir: opts.modelDir }
    out.requestTimeoutMs = checkInt('requestTimeoutMs', LOCAL_EMBEDDING_LIMITS.requestTimeoutMs, 20, 120000)
    out.startupTimeoutMs = checkInt('startupTimeoutMs', LOCAL_EMBEDDING_LIMITS.startupTimeoutMs, 20, 120000)
    out.maxPending = checkInt('maxPending', LOCAL_EMBEDDING_LIMITS.maxPending, 1, 16)
    out.maxInputChars = checkInt('maxInputChars', LOCAL_EMBEDDING_LIMITS.maxInputChars, 16, 480)
    out.maxInputTokens = checkInt('maxInputTokens', LOCAL_EMBEDDING_LIMITS.maxInputTokens, 8, 1536)
    return out
  } catch (e) { return shortMessage(e) }
}

function unavailableProvider({ reason, message, details, integrity, startedAt, onAudit }) {
  const error = err(reason, message || reason, details)
  const counters = Object.freeze({ requested: 0, completed: 0, failed: 0, timeouts: 0, cancelled: 0, rejected: 0, lateReplies: 0 })
  let closed = false
  const provider = {
    schemaVersion: EMBEDDING_LOCAL_PROVIDER_SCHEMA_VERSION,
    component: COMPONENT,
    model: LOCAL_EMBEDDING_MODEL,
    modelId: LOCAL_EMBEDDING_MODEL.modelId,
    modelVersion: LOCAL_EMBEDDING_MODEL.modelVersion,
    dim: LOCAL_EMBEDDING_MODEL.dim,
    get available() { return false },
    get reason() { return closed ? CODE.CLOSED : error.code },
    embed() { return Promise.reject(closed ? err(CODE.CLOSED, 'local embedding provider is closed') : error) },
    embedDetailed() { return provider.embed() },
    warmup() { return Promise.reject(closed ? err(CODE.CLOSED, 'local embedding provider is closed') : error) },
    async close() { closed = true },
    status() {
      return Object.freeze({ schemaVersion: 1, component: COMPONENT, state: 'unavailable', available: false, reason: closed ? CODE.CLOSED : error.code, message: error.message, model: LOCAL_EMBEDDING_MODEL, modelVerified: !!(integrity && integrity.model && integrity.model.ok), integrity: integrity || null, counters, startupMs: Math.max(0, performance.now() - startedAt), loadMs: null, readyAt: null, lastError: { code: error.code, message: error.message }, lastRequest: null, limits: { ...LOCAL_EMBEDDING_LIMITS } })
    },
  }
  try { if (typeof onAudit === 'function') onAudit({ schemaVersion: 1, component: COMPONENT, type: 'unavailable', at: new Date().toISOString(), code: error.code, message: error.message }) } catch { /* audit is best effort */ }
  return Object.freeze(provider)
}

export async function createLocalEmbeddingProvider(options = {}) {
  const startedAt = performance.now()
  const onAudit = isRecord(options) && typeof options.onAudit === 'function' ? options.onAudit : null
  const problem = configProblem(options)
  if (typeof problem === 'string') {
    const code = typeof options?.runtimeDir !== 'string' || typeof options?.modelDir !== 'string' || !options?.runtimeDir || !options?.modelDir || problem.includes('required') ? CODE.CONFIG_MISSING : codeAndReason(problem)
    return unavailableProvider({ reason: code, message: problem, integrity: null, startedAt, onAudit })
  }
  const opts = problem
  const nodePath = options.nodePath === undefined ? process.execPath : options.nodePath
  if (typeof nodePath !== 'string' || !path.isAbsolute(nodePath)) return unavailableProvider({ reason: CODE.CONFIG_INVALID, message: 'nodePath must be an absolute path', integrity: null, startedAt, onAudit })
  try { const st = await fsp.stat(nodePath); if (!st.isFile()) throw new Error('not a file') } catch { return unavailableProvider({ reason: CODE.CONFIG_INVALID, message: 'configured node executable is unavailable', integrity: null, startedAt, onAudit }) }

  const verification = await verifyLocalEmbeddingAssets({ runtimeDir: opts.runtimeDir, modelDir: opts.modelDir })
  if (!verification.ok) return unavailableProvider({ reason: verification.code, message: verification.message, details: verification.details, integrity: verification, startedAt, onAudit })
  const integrity = Object.freeze({ runtime: verification.runtime, model: verification.model })
  const audit = (type, fields = {}) => { try { if (onAudit) onAudit({ schemaVersion: 1, component: COMPONENT, type, at: new Date().toISOString(), ...fields }) } catch { /* caller audit callback cannot break inference */ } }
  const childModule = fileURLToPath(new URL('./embedding-local-child.js', import.meta.url))
  const env = { ELECTRON_RUN_AS_NODE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_OFFLINE: '1' }
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'PATH', 'Path', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) if (typeof process.env[k] === 'string') env[k] = process.env[k]
  const childConfig = { schemaVersion: 1, runtimeDir: verification.runtime.root, modelDir: verification.model.root, modelId: LOCAL_EMBEDDING_MODEL.modelId, dtype: LOCAL_EMBEDDING_MODEL.dtype, pooling: LOCAL_EMBEDDING_MODEL.pooling, maxInputChars: opts.maxInputChars, maxInputTokens: opts.maxInputTokens }
  env.M3_EMBED_LOCAL_CHILD_CFG = JSON.stringify(childConfig)
  let child
  try {
    child = fork(childModule, [], { execPath: nodePath, cwd: verification.runtime.root, env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'json' })
  } catch (e) { return unavailableProvider({ reason: CODE.SPAWN_FAILED, message: 'cannot start isolated embedding child: ' + shortMessage(e), integrity, startedAt, onAudit }) }

  let state = 'starting'
  let reason = null
  let closed = false
  let readyAt = null
  let loadMs = null
  let lastError = null
  let lastRequest = null
  let sequence = 0
  let stderrTail = ''
  let closePromise = null
  let childExited = false
  const pending = new Map()
  const counters = { requested: 0, completed: 0, failed: 0, timeouts: 0, cancelled: 0, rejected: 0, lateReplies: 0 }
  if (child.stderr) child.stderr.on('data', (chunk) => { stderrTail = (stderrTail + String(chunk)).slice(-2000) })

  const settle = (id, ok, value) => {
    const p = pending.get(id); if (!p) { if (state === 'ready' || closed) counters.lateReplies += 1; return }
    pending.delete(id); if (p.timer) clearTimeout(p.timer); if (p.signal && p.onAbort) { try { p.signal.removeEventListener('abort', p.onAbort) } catch { /* ignore */ } }
    if (ok) p.resolve(value); else { p.reject(value); if (p.kind !== 'warmup') counters.failed += 1 }
  }
  const rejectAll = (error) => { for (const id of [...pending.keys()]) settle(id, false, error) }
  const markUnavailable = (code, message, extra = {}) => {
    if (closed) return
    lastError = { code, message: String(message || code).slice(0, 400), ...(extra.stage ? { stage: extra.stage } : {}) }
    if (state !== 'unavailable') { state = 'unavailable'; reason = code; audit('unavailable', { code, message: lastError.message }) }
    rejectAll(err(code, message || code, extra))
  }
  const send = (message) => {
    if (!child || childExited || !child.connected) throw err(closed ? CODE.CLOSED : CODE.CHILD_EXIT, 'embedding child IPC is not connected')
    child.send(message)
  }
  const request = ({ type, text, timeoutMs, signal, kind }) => new Promise((resolve, reject) => {
    if (signal && signal.aborted) { counters.cancelled += 1; reject(err(CODE.CANCELLED, 'embedding request cancelled before start', { stage: 'cancel' })); return }
    if (pending.size >= opts.maxPending) { counters.rejected += 1; reject(err(CODE.BUSY, 'embedding queue is at its configured bound', { maxPending: opts.maxPending })); return }
    const id = ++sequence
    const entry = { id, kind, resolve, reject, timer: null, signal: signal || null, onAbort: null }
    const cancel = (error, counted) => {
      if (!pending.has(id)) return
      if (counted) counters[counted] += 1
      settle(id, false, error)
      try { if (!childExited && child.connected) child.send({ id, type: 'cancel' }) } catch { /* child already gone */ }
    }
    entry.timer = setTimeout(() => cancel(err(CODE.TIMEOUT, 'embedding ' + type + ' exceeded ' + timeoutMs + 'ms', { stage: type, timeoutMs }), 'timeouts'), timeoutMs)
    if (signal) {
      entry.onAbort = () => cancel(err(CODE.CANCELLED, 'embedding request cancelled', { stage: 'cancel' }), 'cancelled')
      try { signal.addEventListener('abort', entry.onAbort, { once: true }) } catch { /* ignore */ }
    }
    pending.set(id, entry)
    try { send(type === 'embed' ? { id, type, text } : { id, type }) } catch (e) { settle(id, false, e instanceof EmbeddingLocalProviderError ? e : err(CODE.CHILD_EXIT, shortMessage(e))) }
  })

  const inspectReply = (reply) => {
    if (!isRecord(reply) || reply.ok !== true) {
      const code = reply && reply.code === CODE.INPUT_TOKEN_LIMIT ? CODE.INPUT_TOKEN_LIMIT : (reply && reply.code === CODE.CHILD_FATAL ? CODE.CHILD_FATAL : CODE.INFER_FAILED)
      throw new EmbeddingLocalProviderError(code, String(reply && reply.error ? reply.error : 'embedding child reported failure').slice(0, 300), { stage: reply && reply.stage ? reply.stage : 'unknown' })
    }
    if (!Array.isArray(reply.vector) || reply.vector.length !== LOCAL_EMBEDDING_MODEL.dim) throw err(CODE.BAD_VECTOR, 'embedding child returned wrong dimension', { expected: LOCAL_EMBEDDING_MODEL.dim, actual: Array.isArray(reply.vector) ? reply.vector.length : null })
    const out = new Float32Array(LOCAL_EMBEDDING_MODEL.dim)
    let sumSq = 0
    for (let i = 0; i < out.length; i += 1) { const x = Number(reply.vector[i]); if (!Number.isFinite(x)) throw err(CODE.BAD_VECTOR, 'embedding child returned a non-finite component', { index: i }); out[i] = x; sumSq += x * x }
    const norm = Math.sqrt(sumSq)
    if (!(norm > 0) || !Number.isFinite(norm)) throw err(CODE.BAD_VECTOR, 'embedding child returned zero/non-finite norm')
    for (let i = 0; i < out.length; i += 1) out[i] /= norm
    return { vector: out, dim: out.length, tokens: Number.isInteger(reply.tokens) ? reply.tokens : null, inputChars: Number.isInteger(reply.inputChars) ? reply.inputChars : null, clipped: reply.clipped === true, durationMs: Number.isFinite(reply.durationMs) ? reply.durationMs : null }
  }
  child.on('message', (msg) => {
    if (!isRecord(msg)) return
    if (msg.type === 'fatal') { markUnavailable(typeof msg.code === 'string' ? msg.code : CODE.CHILD_FATAL, typeof msg.error === 'string' ? msg.error : 'embedding child fatal error'); return }
    if (typeof msg.id !== 'number') return
    const p = pending.get(msg.id); if (!p) { counters.lateReplies += 1; return }
    if (msg.ok !== true) { settle(msg.id, false, new EmbeddingLocalProviderError(typeof msg.code === 'string' ? msg.code : CODE.INFER_FAILED, String(msg.error || 'embedding child reported failure').slice(0, 300), { stage: msg.stage || 'unknown' })); return }
    if (p.kind === 'warmup') { settle(msg.id, true, { loadMs: Number.isFinite(msg.loadMs) ? msg.loadMs : null, dim: msg.dim }); return }
    try { settle(msg.id, true, inspectReply(msg)) } catch (e) { settle(msg.id, false, e) }
  })
  child.on('error', (e) => {
    const error = err(CODE.SPAWN_FAILED, 'embedding child process error: ' + shortMessage(e))
    if (!closed) { lastError = { code: error.code, message: error.message }; rejectAll(error); if (state === 'starting') markUnavailable(CODE.SPAWN_FAILED, error.message) }
  })
  child.on('exit', (code, signal) => {
    childExited = true
    if (closed) return
    const detail = 'embedding child exited (code=' + String(code) + ', signal=' + String(signal) + ')'
    const error = err(CODE.CHILD_EXIT, detail, { exitCode: code, signal })
    if (state !== 'unavailable') { lastError = { code: error.code, message: detail }; state = 'unavailable'; reason = CODE.CHILD_EXIT; audit('unavailable', { code: CODE.CHILD_EXIT, message: detail }) }
    rejectAll(error)
  })

  let ready
  try { ready = await request({ type: 'warmup', kind: 'warmup', timeoutMs: opts.startupTimeoutMs }) } catch (e) { ready = null; const fe = e instanceof EmbeddingLocalProviderError ? e : err(CODE.CHILD_LOAD_FAILED, shortMessage(e)); markUnavailable(fe.code === CODE.TIMEOUT ? CODE.TIMEOUT : (fe.code || CODE.CHILD_LOAD_FAILED), 'embedding startup failed: ' + fe.message, { stage: 'startup' }) }
  if (!ready) {
    closed = true
    try { if (!childExited && child.connected) child.send({ id: ++sequence, type: 'shutdown' }) } catch { /* ignore */ }
    await new Promise((resolve) => { if (childExited) return resolve(); let done = false; const finish = () => { if (done) return; done = true; clearTimeout(killTimer); resolve() }; child.once('exit', finish); const killTimer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } setTimeout(finish, 250) }, 300) })
    const failure = lastError || { code: CODE.CHILD_LOAD_FAILED, message: 'embedding startup failed' }
    return unavailableProvider({ reason: failure.code, message: failure.message, details: failure.stage ? { stage: failure.stage } : undefined, integrity, startedAt, onAudit })
  }
  state = 'ready'; readyAt = new Date().toISOString(); loadMs = ready.loadMs; audit('ready', { loadMs, modelId: LOCAL_EMBEDDING_MODEL.modelId, modelVersion: LOCAL_EMBEDDING_MODEL.modelVersion, dim: LOCAL_EMBEDDING_MODEL.dim, manifestDigest: integrity.model.manifestDigest })

  async function embedDetailed(text, callOptions = {}) {
    if (closed) { counters.rejected += 1; throw err(CODE.CLOSED, 'local embedding provider is closed') }
    if (state !== 'ready') { counters.rejected += 1; throw err(reason || CODE.UNAVAILABLE, 'local embedding provider is unavailable: ' + (reason || CODE.UNAVAILABLE)) }
    if (typeof text !== 'string' || text.trim() === '') { counters.rejected += 1; throw err(CODE.INVALID_INPUT, 'embedding text must be a non-empty string') }
    const call = isRecord(callOptions) ? callOptions : {}
    let timeoutMs = opts.requestTimeoutMs
    if (call.timeoutMs !== undefined) { if (!Number.isInteger(call.timeoutMs) || call.timeoutMs < 20 || call.timeoutMs > 120000) { counters.rejected += 1; throw err(CODE.CONFIG_INVALID, 'timeoutMs must be an integer in 20..120000') } timeoutMs = call.timeoutMs }
    if (call.signal !== undefined && (!call.signal || typeof call.signal.addEventListener !== 'function' || typeof call.signal.aborted !== 'boolean')) { counters.rejected += 1; throw err(CODE.INVALID_INPUT, 'signal must be an AbortSignal') }
    if (call.signal && call.signal.aborted) { counters.requested += 1; counters.cancelled += 1; throw err(CODE.CANCELLED, 'embedding request cancelled before start', { stage: 'cancel' }) }
    const chars = Array.from(text)
    let clippedText = text; let clipped = false
    if (chars.length > opts.maxInputChars) { clippedText = chars.slice(0, opts.maxInputChars).join(''); clipped = true }
    counters.requested += 1
    const started = performance.now()
    try {
      const raw = await request({ type: 'embed', kind: 'embed', text: clippedText, timeoutMs, signal: call.signal || null })
      const wrapped = { ...raw, clipped: raw.clipped || clipped, inputChars: Array.from(text).length }
      counters.completed += 1
      lastRequest = { durationMs: Math.round(performance.now() - started), tokens: wrapped.tokens, inputChars: wrapped.inputChars, forwardedChars: wrapped.inputChars > opts.maxInputChars ? opts.maxInputChars : wrapped.inputChars, clipped: wrapped.clipped, dim: wrapped.dim, norm: 1 }
      audit('embed.completed', { durationMs: lastRequest.durationMs, tokens: wrapped.tokens, dim: wrapped.dim, clipped: wrapped.clipped })
      return wrapped
    } catch (e) {
      const error = e instanceof EmbeddingLocalProviderError ? e : err(CODE.INFER_FAILED, shortMessage(e))
      if (error.code === CODE.TIMEOUT) audit('embed.timeout', { timeoutMs })
      else if (error.code === CODE.CANCELLED) audit('embed.cancelled', {})
      else { audit('embed.failed', { code: error.code }) }
      if (error.code === CODE.CHILD_EXIT || error.code === CODE.CHILD_FATAL || error.code === CODE.SPAWN_FAILED) { if (state !== 'unavailable') markUnavailable(error.code, error.message) }
      throw error
    }
  }

  const provider = {
    schemaVersion: EMBEDDING_LOCAL_PROVIDER_SCHEMA_VERSION,
    component: COMPONENT,
    model: LOCAL_EMBEDDING_MODEL,
    modelId: LOCAL_EMBEDDING_MODEL.modelId,
    modelVersion: LOCAL_EMBEDDING_MODEL.modelVersion,
    dim: LOCAL_EMBEDDING_MODEL.dim,
    get available() { return state === 'ready' && !closed },
    get reason() { return closed ? CODE.CLOSED : reason },
    async embed(text, callOptions = {}) { return (await embedDetailed(text, callOptions)).vector },
    embedDetailed,
    async warmup() { if (closed) throw err(CODE.CLOSED, 'local embedding provider is closed'); if (state !== 'ready') throw err(reason || CODE.UNAVAILABLE, 'local embedding provider is unavailable'); return Object.freeze({ ready: true, dim: LOCAL_EMBEDDING_MODEL.dim, loadMs, model: LOCAL_EMBEDDING_MODEL }) },
    close() {
      if (closePromise) return closePromise
      closePromise = (async () => {
        if (closed) return
        closed = true
        const wasReady = state === 'ready'
        if (wasReady) { state = 'closed'; reason = CODE.CLOSED }
        rejectAll(err(CODE.CLOSED, 'local embedding provider closed'))
        try { if (!childExited && child.connected) child.send({ id: ++sequence, type: 'shutdown' }) } catch { /* already disconnected */ }
        await new Promise((resolve) => {
          if (childExited) return resolve()
          let done = false
          const finish = () => { if (done) return; done = true; clearTimeout(killTimer); clearTimeout(finishTimer); resolve() }
          child.once('exit', finish)
          const killTimer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } }, 400)
          const finishTimer = setTimeout(finish, 1000)
        })
        audit('closed', { loadMs })
      })()
      return closePromise
    },
    status() {
      return Object.freeze({
        schemaVersion: EMBEDDING_LOCAL_PROVIDER_SCHEMA_VERSION, component: COMPONENT, state: closed && state !== 'unavailable' ? 'closed' : state, available: state === 'ready' && !closed,
        reason: closed ? CODE.CLOSED : reason, model: LOCAL_EMBEDDING_MODEL, modelVerified: true, integrity,
        counters: { ...counters }, pending: pending.size, maxPending: opts.maxPending, childPid: childExited ? null : child.pid,
        loadMs, readyAt, lastError, lastRequest, limits: { ...LOCAL_EMBEDDING_LIMITS, requestTimeoutMs: opts.requestTimeoutMs, startupTimeoutMs: opts.startupTimeoutMs, maxPending: opts.maxPending, maxInputChars: opts.maxInputChars, maxInputTokens: opts.maxInputTokens },
        startupMs: Math.max(0, performance.now() - startedAt), stderrTail: stderrTail || null,
      })
    },
  }
  return Object.freeze(provider)
}

function codeAndReason(problem) { return problem.includes('absolute') ? CODE.CONFIG_INVALID : CODE.CONFIG_INVALID }
export default { createLocalEmbeddingProvider, verifyLocalEmbeddingAssets, LOCAL_EMBEDDING_MODEL, EMBEDDING_LOCAL_PROVIDER_CODES, EmbeddingLocalProviderError }
