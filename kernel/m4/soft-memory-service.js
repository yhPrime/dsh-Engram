/** Automatic ordinary soft-memory service. Default OFF. Trusted host injects runtime + extractor; model output is untrusted data only. */
/** Never imported by model-facing tools. Never pins, never creates rule rows, never touches rules/reviews. */
import crypto from 'node:crypto'
import { normalizeWorkspaceKey } from '../continuity/bind.js'
import { sha256Hex } from '../event/event-log.js'
import { SoftMemoryError, SOFT_MEMORY_CODES, SOFT_MEMORY_DEFAULTS, SOFT_MEMORY_EXTRACTOR_VERSION, SOFT_MEMORY_POLICY_VERSION, SOFT_MEMORY_KINDS, createSoftMemoryExtractor, validateSoftMemoryProposal } from './soft-memory-extractor.js'

export const SOFT_MEMORY_SERVICE_VERSION = 'soft-memory-service-v1'
export const SOFT_MEMORY_SERVICE_CODES = Object.freeze({ ...SOFT_MEMORY_CODES, NOT_READY: 'SOFT_MEMORY_RUNTIME_UNAVAILABLE', BUSY: 'SOFT_MEMORY_BUSY', CLOSED: 'SOFT_MEMORY_CLOSED', SCOPE_UNAVAILABLE: 'SOFT_MEMORY_SCOPE_UNAVAILABLE', RECORD_FAILED: 'SOFT_MEMORY_RECORD_FAILED' })
const CODES = SOFT_MEMORY_SERVICE_CODES
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const CTRL = /[\u0000-\u001F\u007F]/u
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const copy = (v) => v === null || v === undefined ? v : JSON.parse(JSON.stringify(v))
const freezeReport = (r) => Object.freeze(r)

function normalizePolicy(input) {
  if (input === undefined) input = {}
  if (!plain(input)) throw new SoftMemoryError(CODES.INVALID_POLICY, 'soft-memory policy must be a plain object')
  const bounds = { minConfidence: [0, 1], maxItems: [1, 32], maxTextChars: [1, 500], maxMessages: [1, 32], maxMessageChars: [1, 8000], maxInputChars: [512, 100000] }
  for (const key of Object.keys(input)) if (!hasOwn(bounds, key)) throw new SoftMemoryError(CODES.INVALID_POLICY, 'unsupported soft-memory policy field: ' + key)
  const out = {}
  for (const key of Object.keys(bounds)) {
    const value = input[key] === undefined ? SOFT_MEMORY_DEFAULTS[key] : input[key]; const [lo, hi] = bounds[key]
    const valid = key === 'minConfidence' ? (typeof value === 'number' && Number.isFinite(value) && value >= lo && value <= hi) : (Number.isInteger(value) && value >= lo && value <= hi)
    if (!valid) throw new SoftMemoryError(CODES.INVALID_POLICY, key + ' is outside its trusted bounds')
    out[key] = value
  }
  return Object.freeze(out)
}

function normalizeSource(input, policy) {
  const invalid = (m) => { throw new SoftMemoryError(CODES.INVALID_INPUT, m) }
  if (!plain(input)) invalid('soft-memory schedule input must be a plain object')
  const keys = Object.keys(input)
  for (const key of keys) if (!['sessionId', 'turnId', 'messages'].includes(key)) invalid('soft-memory schedule accepts only sessionId, turnId, messages; scope and authority come from trusted host context')
  for (const key of ['sessionId', 'turnId', 'messages']) if (!hasOwn(input, key)) invalid('soft-memory schedule input is missing ' + key)
  const boundedId = (v, name) => { if (typeof v !== 'string' || v.trim() === '' || v.length > 200 || CTRL.test(v)) invalid(name + ' must be a bounded non-empty string without control characters'); return v }
  const sessionId = boundedId(input.sessionId, 'sessionId')
  const turnId = boundedId(input.turnId, 'turnId')
  if (!Array.isArray(input.messages) || input.messages.length < 1 || input.messages.length > policy.maxMessages) invalid('messages must contain between 1 and ' + policy.maxMessages + ' messages')
  const messages = input.messages.map((m, i) => {
    const label = 'messages[' + i + ']'
    if (!plain(m)) invalid(label + ' must be a plain object')
    for (const key of Object.keys(m)) if (!['messageId', 'role', 'text'].includes(key)) invalid(label + ' contains an unsupported field')
    for (const key of ['messageId', 'role', 'text']) if (!hasOwn(m, key)) invalid(label + ' is missing ' + key)
    const messageId = boundedId(m.messageId, label + '.messageId')
    if (m.role !== 'user' && m.role !== 'assistant') invalid(label + '.role must be user or assistant')
    if (typeof m.text !== 'string' || m.text.trim() === '') invalid(label + '.text must be a non-empty string')
    const text = m.text.trim()
    if (Array.from(text).length > policy.maxMessageChars) throw new SoftMemoryError(CODES.INPUT_TOO_LONG, label + '.text exceeds maxMessageChars')
    return { messageId, role: m.role, text }
  })
  const snapshot = { schemaVersion: 1, untrusted: true, source: { sessionId, turnId, messages } }
  if (JSON.stringify(snapshot).length > policy.maxInputChars) throw new SoftMemoryError(CODES.INPUT_TOO_LONG, 'conversation snapshot exceeds maxInputChars')
  return snapshot.source
}

/** Read-only projection for existing ordinary memory views (memory-service returns metadata). Never includes raw model output beyond the stored note text already on the view. */
export function describeSoftMemory(memoryView) {
  if (!plain(memoryView) || !plain(memoryView.metadata) || !plain(memoryView.metadata.softMemory)) return null
  const m = memoryView.metadata.softMemory
  if (m.schemaVersion !== 1 || m.automatic !== true || m.soft !== true) return null
  const correctedByUser = memoryView.authority === 'user' || memoryView.origin === 'user_manual' || memoryView.origin === 'user_dialogue'
  return {
    automatic: true, soft: true, isRule: false, verified: false, pinned: Boolean(memoryView.pinned),
    authority: memoryView.authority ?? m.authority, origin: memoryView.origin ?? m.origin, correctedByUser,
    source: copy(m.source), why: m.why, when: { observedAt: m.observedAt, recordedAt: memoryView.createdAt ?? null, updatedAt: memoryView.updatedAt ?? null },
    confidence: m.confidence, confidenceMeaning: 'model-reported score, not verification', extractorVersion: m.extractorVersion, policyVersion: m.policyVersion,
    mayBeOutdated: true, isInstruction: false, fromUntrustedModelOutput: true,
    canCorrect: memoryView.state === 'live', canForget: memoryView.state === 'live',
    guidance: {
      correct: '用户改写后成为用户署名的普通记忆，旧版本保留在历史中；原自动说法不会再被自动重建。',
      forget: '通过现有彻底遗忘流程硬擦该普通记忆；原自动说法的不可逆声明保留，不能由自动抽取复活。',
      revocation: '自动软记忆不会被自动固定或晋升；如需固定为规则须走用户规则流程。'
    }
  }
}

export function createSoftMemoryService(options = {}) {
  if (!plain(options)) throw new TypeError('createSoftMemoryService options must be a plain object')
  for (const key of Object.keys(options)) if (!['enabled', 'm4', 'actor', 'runtime', 'getM4', 'extractor', 'extract', 'context', 'resolveContext', 'resolveContextFor', 'scopeKind', 'clock', 'policy', 'idPrefix'].includes(key)) throw new TypeError('unsupported soft-memory service option: ' + key)
  const enabled = options.enabled === true
  const policy = normalizePolicy(options.policy)
  const scopeKind = options.scopeKind === undefined ? null : options.scopeKind
  if (scopeKind !== null && scopeKind !== 'workspace' && scopeKind !== 'project') throw new TypeError('options.scopeKind must be workspace or project')
  if (options.context !== undefined && !plain(options.context)) throw new TypeError('options.context must be a plain trusted object')
  if (options.resolveContext !== undefined && typeof options.resolveContext !== 'function') throw new TypeError('options.resolveContext must be a trusted function')
  // Per-turn trusted mapping: the host maps the observed session to its own persisted workspace/project scope. Never read scope from model output or HTTP input.
  if (options.resolveContextFor !== undefined && typeof options.resolveContextFor !== 'function') throw new TypeError('options.resolveContextFor must be a trusted function')
  if (options.clock !== undefined && typeof options.clock !== 'function') throw new TypeError('options.clock must be a function')
  if (options.extractor !== undefined && typeof options.extractor !== 'function' && !(plain(options.extractor) && typeof options.extractor.extract === 'function')) throw new TypeError('options.extractor must be a function or expose extract()')
  if (options.extract !== undefined && typeof options.extract !== 'function') throw new TypeError('options.extract must be a function')
  const extractor = options.extractor !== undefined ? options.extractor : (options.extract !== undefined ? { extract: options.extract } : createSoftMemoryExtractor({ enabled }))
  const extractFn = typeof extractor === 'function' ? extractor : extractor.extract.bind(extractor)
  const clock = options.clock || (() => new Date())
  const nowIso = () => { const d = clock(); const date = d instanceof Date ? d : new Date(d); if (Number.isNaN(date.getTime())) throw new TypeError('clock returned an invalid date'); return date.toISOString() }
  const idPrefix = typeof options.idPrefix === 'string' && options.idPrefix ? options.idPrefix : 'sfmj'
  let m4Pinned = null
  function resolveM4() {
    let m4 = null
    try {
      if (typeof options.getM4 === 'function') m4 = options.getM4()
      else if (options.m4) m4 = options.m4
      else if (options.actor && options.actor.m4) m4 = options.actor.m4
      else if (options.runtime && options.runtime.m4) m4 = options.runtime.m4
    } catch { m4 = null }
    if (m4 && m4.m4 && typeof m4.m4 === 'object') m4 = m4.m4
    if (!m4 || !plain(m4.softMemory) || typeof m4.softMemory.record !== 'function') throw new SoftMemoryError(CODES.NOT_READY, 'trusted M4 runtime with softMemory.record is not available')
    return m4
  }
  function trustedScope(source) {
    let base = null
    try {
      if (typeof options.resolveContextFor === 'function') {
        // Only host-observed identifiers are forwarded. The resolver is synchronous and must return the host's own trusted scope record.
        base = options.resolveContextFor(Object.freeze({ sessionId: source.sessionId, turnId: source.turnId }))
      } else base = typeof options.resolveContext === 'function' ? options.resolveContext({}) : options.context
    } catch { base = null }
    if (!plain(base)) throw new SoftMemoryError(CODES.SCOPE_UNAVAILABLE, 'trusted scope context is not available for automatic soft memory')
    const kind = scopeKind || base.scopeKind || 'workspace'
    if (kind === 'workspace') {
      const key = normalizeWorkspaceKey(base.workspaceKey ?? base.workspace ?? '')
      if (!key || key.length > 1024) throw new SoftMemoryError(CODES.SCOPE_UNAVAILABLE, 'trusted workspaceKey is required for workspace-scoped automatic soft memory')
      return Object.freeze({ kind: 'workspace', key })
    }
    if (kind === 'project') {
      const raw = base.projectKey ?? base.project
      if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 1024 || CTRL.test(raw)) throw new SoftMemoryError(CODES.SCOPE_UNAVAILABLE, 'trusted projectKey is required for project-scoped automatic soft memory')
      return Object.freeze({ kind: 'project', key: raw.trim() })
    }
    throw new SoftMemoryError(CODES.SCOPE_UNAVAILABLE, 'automatic soft memory only supports trusted workspace or project scopes')
  }
  const counters = { jobsStarted: 0, jobsCompleted: 0, jobsErrored: 0, jobsCancelled: 0, jobsBusyRejected: 0, recorded: 0, duplicates: 0, suppressed: 0, belowThreshold: 0 }
  let active = null
  let closed = false
  let lastReport = null

  async function runJob(jobId, source, scope, controller) {
    const startedAt = nowIso(); const mono = Date.now(); const signal = controller.signal
    const report = { schemaVersion: 1, serviceVersion: SOFT_MEMORY_SERVICE_VERSION, jobId, status: 'error', startedAt, finishedAt: null, durationMs: null, scope: { kind: scope.kind, key: scope.key }, extractorVersion: SOFT_MEMORY_EXTRACTOR_VERSION, policyVersion: SOFT_MEMORY_POLICY_VERSION, policy: { ...policy }, counts: { proposed: 0, belowThreshold: 0, recorded: 0, duplicates: 0, suppressed: 0 }, items: [], recorded: [], error: null, provider: null, model: null, usage: null }
    try {
      const m4 = resolveM4()
      if (signal.aborted) throw new SoftMemoryError(CODES.ABORTED, 'soft-memory extraction was cancelled')
      const extraction = await extractFn({ sessionId: source.sessionId, turnId: source.turnId, messages: source.messages.map((m) => ({ ...m })) }, { signal })
      if (signal.aborted) throw new SoftMemoryError(CODES.ABORTED, 'soft-memory extraction was cancelled')
      if (!plain(extraction)) throw new SoftMemoryError(CODES.SCHEMA, 'soft-memory extractor returned no proposal object')
      const allowedEnvelope = ['ok', 'version', 'items', 'provider', 'model', 'usage', 'finish', 'startedAt', 'finishedAt', 'latencyMs', 'invocationId', 'extractorVersion', 'promptVersion']
      for (const key of Object.keys(extraction)) if (!allowedEnvelope.includes(key)) throw new SoftMemoryError(CODES.SCHEMA, 'soft-memory extractor returned an unsupported field: ' + String(key).slice(0, 40))
      // Re-validate trusted-boundary output even when a real extractor already validated it; never repair/truncate.
      const validated = validateSoftMemoryProposal({ version: extraction.version, items: extraction.items }, { maxItems: policy.maxItems, maxTextChars: policy.maxTextChars })
      report.counts.proposed = validated.items.length
      report.provider = typeof extraction.provider === 'string' ? extraction.provider.slice(0, 120) : null
      report.model = typeof extraction.model === 'string' ? extraction.model.slice(0, 200) : null
      report.usage = plain(extraction.usage) ? copy(extraction.usage) : null
      const observedAt = nowIso()
      const messageIds = source.messages.map((m) => m.messageId); const roles = source.messages.map((m) => m.role)
      for (let i = 0; i < validated.items.length; i += 1) {
        if (signal.aborted) throw new SoftMemoryError(CODES.ABORTED, 'soft-memory extraction was cancelled')
        const item = validated.items[i]
        const textSha256 = sha256Hex(item.text); const textLength = Array.from(item.text).length
        if (item.confidence < policy.minConfidence) {
          report.counts.belowThreshold += 1
          report.items.push({ index: i, kind: item.kind, confidence: item.confidence, textSha256, textLength, outcome: 'below_threshold' })
          continue
        }
        const payload = { version: 1, kind: item.kind, text: item.text, scope: { kind: scope.kind, key: scope.key }, confidence: item.confidence, extractorVersion: SOFT_MEMORY_EXTRACTOR_VERSION, policyVersion: SOFT_MEMORY_POLICY_VERSION, requestId: (jobId + ':item:' + i).slice(0, 200), provenance: { sessionId: source.sessionId, turnId: source.turnId, messageIds: messageIds.slice(), roles: roles.slice(), observedAt, via: 'automatic_model_extraction' } }
        let recorded
        try { recorded = await m4.softMemory.record(payload) }
        catch (error) { report.items.push({ index: i, kind: item.kind, confidence: item.confidence, textSha256, textLength, outcome: 'not_recorded' }); const code = error && typeof error.code === 'string' ? error.code : CODES.RECORD_FAILED; report.error = { code, message: 'recording a validated automatic soft memory failed' }; break }
        if (recorded && recorded.outcome === 'recorded') {
          report.counts.recorded += 1
          const entry = { index: i, memoryId: recorded.memoryId, versionId: recorded.versionId, kind: item.kind, confidence: item.confidence, textSha256, textLength }
          report.recorded.push(entry)
          report.items.push({ index: i, kind: item.kind, confidence: item.confidence, textSha256, textLength, outcome: 'recorded', memoryId: recorded.memoryId, versionId: recorded.versionId })
        } else if (recorded && recorded.outcome === 'duplicate_noop') {
          report.counts.duplicates += 1
          report.items.push({ index: i, kind: item.kind, confidence: item.confidence, textSha256, textLength, outcome: 'duplicate_noop', memoryId: recorded.memoryId })
        } else if (recorded && recorded.outcome === 'suppressed_noop') {
          report.counts.suppressed += 1
          report.items.push({ index: i, kind: item.kind, confidence: item.confidence, textSha256, textLength, outcome: 'suppressed_noop', reason: 'previously_corrected_or_forgotten' })
        } else {
          report.items.push({ index: i, kind: item.kind, confidence: item.confidence, textSha256, textLength, outcome: 'not_recorded' })
          report.error = { code: CODES.RECORD_FAILED, message: 'recording returned an unexpected persistence outcome' }; break
        }
      }
      report.status = report.error ? 'error' : 'completed'
    } catch (error) {
      const aborted = Boolean(signal.aborted) || (error instanceof SoftMemoryError && error.code === CODES.ABORTED)
      const code = error && typeof error.code === 'string' ? error.code : CODES.PROVIDER_ERROR
      report.status = aborted ? 'cancelled' : 'error'
      report.error = { code: aborted ? CODES.ABORTED : code, message: error instanceof SoftMemoryError ? error.message.slice(0, 300) : 'soft-memory extraction failed' }
    } finally {
      report.finishedAt = nowIso(); report.durationMs = Math.max(0, Date.now() - mono)
      counters.jobsCompleted += 1; if (report.status === 'error') counters.jobsErrored += 1; if (report.status === 'cancelled') counters.jobsCancelled += 1
      counters.recorded += report.counts.recorded; counters.duplicates += report.counts.duplicates; counters.suppressed += report.counts.suppressed; counters.belowThreshold += report.counts.belowThreshold
      lastReport = copy(report)
    }
    return freezeReport(copy(report))
  }

  function schedule(input) {
    if (!enabled) return Object.freeze({ accepted: false, reason: 'disabled', code: CODES.DISABLED })
    if (closed) return Object.freeze({ accepted: false, reason: 'closed', code: CODES.CLOSED })
    if (active) { counters.jobsBusyRejected += 1; return Object.freeze({ accepted: false, reason: 'busy', code: CODES.BUSY }) }
    let source; let scope
    try { source = normalizeSource(input, policy); scope = trustedScope(source) } catch (error) { const code = error && typeof error.code === 'string' ? error.code : CODES.INVALID_INPUT; return Object.freeze({ accepted: false, reason: code === CODES.SCOPE_UNAVAILABLE ? 'scope-unavailable' : 'invalid-input', code, message: error instanceof SoftMemoryError ? error.message : 'invalid soft-memory input' }) }
    const jobId = idPrefix + '_' + crypto.randomUUID(); const controller = new AbortController()
    counters.jobsStarted += 1
    const job = { jobId, controller, startedAt: nowIso(), promise: null }
    const promise = runJob(jobId, source, scope, controller).catch((error) => freezeReport({ schemaVersion: 1, serviceVersion: SOFT_MEMORY_SERVICE_VERSION, jobId, status: 'error', error: { code: CODES.RECORD_FAILED, message: 'soft-memory job failed' }, counts: { proposed: 0, belowThreshold: 0, recorded: 0, duplicates: 0, suppressed: 0 }, items: [], recorded: [] })).finally(() => { if (active && active.jobId === jobId) active = null })
    job.promise = promise; active = job
    return Object.freeze({ accepted: true, reason: null, jobId, running: true, done: promise })
  }

  async function extractNow(input) {
    if (!enabled) throw new SoftMemoryError(CODES.DISABLED, 'automatic soft-memory service is disabled')
    if (closed) throw new SoftMemoryError(CODES.CLOSED, 'automatic soft-memory service is closed')
    if (active) throw new SoftMemoryError(CODES.BUSY, 'automatic soft-memory service is busy (single-flight)')
    const source = normalizeSource(input, policy); const scope = trustedScope(source)
    const jobId = idPrefix + '_' + crypto.randomUUID(); const controller = new AbortController(); counters.jobsStarted += 1
    const promise = runJob(jobId, source, scope, controller)
    active = { jobId, controller, startedAt: nowIso(), promise }
    try { return await promise } finally { if (active && active.jobId === jobId) active = null }
  }

  function cancelActive() { if (!active) return false; active.controller.abort(); return true }
  async function close({ cancel = true } = {}) { closed = true; const job = active; if (job && cancel) job.controller.abort(); if (job) { try { await job.promise } catch {} } return { closed: true, cancelled: Boolean(job && cancel) } }
  function getLastReport() { return copy(lastReport) }
  function getStats() { return { enabled, closed, running: Boolean(active), activeJobId: active ? active.jobId : null, policyVersion: SOFT_MEMORY_POLICY_VERSION, extractorVersion: SOFT_MEMORY_EXTRACTOR_VERSION, policy: { ...policy }, ...counters } }
  function describe(memoryView) { return describeSoftMemory(memoryView) }

  return Object.freeze({ enabled, version: SOFT_MEMORY_SERVICE_VERSION, policy, schedule, extractNow, cancelActive, close, getLastReport, getStats, describe, projection: describe })
}

export default { createSoftMemoryService, describeSoftMemory, SOFT_MEMORY_SERVICE_VERSION, SOFT_MEMORY_SERVICE_CODES, SOFT_MEMORY_EXTRACTOR_VERSION, SOFT_MEMORY_POLICY_VERSION, SOFT_MEMORY_KINDS }
