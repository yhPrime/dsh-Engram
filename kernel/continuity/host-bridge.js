/**
 * M2 official-host evidence bridge (opt-in observation only).
 *
 * This module never wraps, changes or consumes the host's request/messages or
 * stream.  It records delivery/adoption only from facts that the installed host
 * actually exposes: committed session events confirmed by an official flush and
 * raw-log read-back, and marked agent-loop requests seen at the llm/stream
 * boundary. The acknowledgement evidence strength is exactly
 * HOST_BRIDGE_ACK_EVIDENCE_STRENGTH: host commit plus flush-callback
 * settlement plus live-preferred read-back. It is NOT proof of fsync, a cold
 * disk read, or survival of a process restart. A missing service, failed
 * read-back or unmarked/sidecar request never produces positive evidence.
 */
import { createHash } from 'node:crypto'
import { CONTINUATION_SOURCE_KIND } from './card.js'
import { openM2ReadIndex } from '../persistence/m2-read-index.js'

export const HOST_BRIDGE_VERSION = 1
export const HOST_BRIDGE_COMPONENT = 'm2-host-bridge'
export const HOST_BRIDGE_AUTHORITY = 'official-host'
export const HOST_BRIDGE_INITIAL_EPOCH = 'ctx-initial'
export const HOST_BRIDGE_INITIAL_EPOCH_REASON = 'initial-no-checkpoint'
export const HOST_BRIDGE_COMPACTION_EPOCH_PREFIX = 'cmp:'
export const HOST_BRIDGE_COMPACTION_EPOCH_REASON = 'compaction-checkpoint'
export const HOST_BRIDGE_CHECKPOINT_KIND = 'compact-checkpoint'
/** What a host.ack receipt proves through the installed public APIs. */
export const HOST_BRIDGE_ACK_EVIDENCE_STRENGTH = 'host-flush-and-live-readback'

const EPOCH_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const SHA256_RE = /^[0-9a-f]{64}$/
const ACK_REASON = 'HOST_PERSISTENCE_CONFIRMED'
const OBSERVED_REASON = 'REQUEST_OBSERVED_IN_LLM_STREAM'
const UNCONFIRMED_REASON = 'HOST_PERSISTENCE_UNCONFIRMED'

export class HostBridgeError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'HostBridgeError'
    this.code = code
    if (options.details !== undefined) this.details = options.details
  }
}
function bridgeError(code, message, extra = {}) { return new HostBridgeError(code, message, extra) }
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
// Cordis guards undeclared ctx.service properties. Official services are resolved
// at call time through ctx.get(name); plain test doubles may expose them directly.
function hostService(ctx, name) {
  if (isObject(ctx) && typeof ctx.get === 'function') {
    try { return ctx.get(name) } catch { return undefined }
  }
  try { return isObject(ctx) ? ctx[name] : undefined } catch { return undefined }
}
function sha256Hex(text) { return createHash('sha256').update(text, 'utf8').digest('hex') }
function isNonEmptyId(value) { return typeof value === 'string' && value.trim() !== '' }
function errorCode(error) { return (error && (error.code || error.name)) ? String(error.code || error.name) : 'ERROR' }

/** Extract the exact user-visible continuation card carried by a host message. */
function continuationMessage(message) {
  if (!isObject(message) || message.role !== 'user' || !isNonEmptyId(message.id)) return null
  const source = message.source
  if (!isObject(source) || source.kind !== CONTINUATION_SOURCE_KIND || !isNonEmptyId(source.materialId)) return null
  if (!Array.isArray(message.content) || message.content.length === 0) return null
  let text = ''
  for (const block of message.content) {
    if (!isObject(block) || block.type !== 'text' || typeof block.text !== 'string') return null
    text += block.text
  }
  const snapshot = {}
  if (Object.prototype.hasOwnProperty.call(source, 'textSha256')) snapshot.textSha256 = source.textSha256
  if (Object.prototype.hasOwnProperty.call(source, 'deliveryId')) snapshot.deliveryId = source.deliveryId
  return Object.freeze({ id: message.id, materialId: source.materialId, source: snapshot, text, textSha256: sha256Hex(text) })
}
function rowMatchesCandidate(row, candidate, sessionId) {
  if (!isObject(row) || row.sessionId !== sessionId) return false
  if (row.materialId !== candidate.materialId) return false
  if (typeof row.textSha256 !== 'string' || !SHA256_RE.test(row.textSha256)) return false
  if (candidate.textSha256 !== row.textSha256) return false
  if (Object.prototype.hasOwnProperty.call(candidate.source, 'textSha256') && candidate.source.textSha256 !== row.textSha256) return false
  if (Object.prototype.hasOwnProperty.call(candidate.source, 'deliveryId') && candidate.source.deliveryId !== row.deliveryId) return false
  return true
}
function subscribe(target, eventName, listener) {
  const returned = target.on(eventName, listener)
  return () => {
    try {
      if (typeof returned === 'function') returned()
      else if (returned && typeof returned.dispose === 'function') returned.dispose()
      else if (typeof target.off === 'function') target.off(eventName, listener)
      else if (typeof target.removeListener === 'function') target.removeListener(eventName, listener)
    } catch { /* host disposers are best-effort during teardown */ }
  }
}

/**
 * Create a bridge bound to an already-open M2 runtime and host context.
 * Attach explicitly with bridge.attach(ctx) or alias bridge.register(ctx).
 * Options: { ctx, runtime, dataDir?, reader?, isAgentLoopRequest?, now?, audit?, onTrace? }.
 * `isAgentLoopRequest` MUST be the installed host's exported predicate; when
 * absent/false a request is treated as unmarked and never adopted.
 */
export function createHostBridge(options = {}) {
  if (!isObject(options)) throw bridgeError('HOST_BRIDGE_INVALID_OPTIONS', 'createHostBridge requires an options object')
  const ctx = options.ctx
  if (!isObject(ctx)) throw bridgeError('HOST_BRIDGE_INVALID_OPTIONS', 'ctx is required')
  const runtime = options.runtime || options.actor
  if (!isObject(runtime) || !isObject(runtime.m2) || typeof runtime.m2.transitionDelivery !== 'function' || typeof runtime.m2.reconcileDelivery !== 'function') {
    throw bridgeError('HOST_BRIDGE_INVALID_OPTIONS', 'runtime.m2.transitionDelivery and reconcileDelivery are required')
  }
  let reader = options.reader || null
  const ownsReader = !reader
  if (!reader) {
    if (typeof options.dataDir !== 'string' || options.dataDir.trim() === '') throw bridgeError('HOST_BRIDGE_INVALID_OPTIONS', 'dataDir or reader is required')
    try { reader = openM2ReadIndex(options.dataDir) } catch (error) { throw bridgeError('HOST_BRIDGE_READER_UNAVAILABLE', 'cannot open the M2 read ledger', { cause: error }) }
  }
  if (!isObject(reader) || typeof reader.withSnapshot !== 'function' || typeof reader.close !== 'function') throw bridgeError('HOST_BRIDGE_INVALID_OPTIONS', 'reader must provide withSnapshot and close')
  if (options.isAgentLoopRequest !== undefined && typeof options.isAgentLoopRequest !== 'function') throw bridgeError('HOST_BRIDGE_INVALID_OPTIONS', 'isAgentLoopRequest must be a function')
  const isAgentLoopRequest = options.isAgentLoopRequest || (() => false)
  const clock = typeof options.now === 'function' ? options.now : (typeof options.clock === 'function' ? options.clock : () => new Date().toISOString())
  const trace = []
  const pending = new Set()
  const attachments = new Set()
  let tail = Promise.resolve()
  let closed = false
  let closePromise = null
  function now() { const value = clock(); if (typeof value !== 'string' && typeof value !== 'number') throw bridgeError('HOST_BRIDGE_CLOCK_INVALID', 'clock must return an ISO string or epoch value'); return value }
  function emitTrace(fields) {
    const record = Object.freeze({ v: 1, component: HOST_BRIDGE_COMPONENT, at: fields.at ?? now(), ...fields })
    trace.push(record)
    try { if (typeof options.onTrace === 'function') options.onTrace(record) } catch { /* observer containment */ }
    try { if (options.audit !== options.onTrace && typeof options.audit === 'function') options.audit(record) } catch { /* observer containment */ }
    return record
  }
  function snapshot(fn) { return reader.withSnapshot(fn) }
  function getRow(deliveryId) {
    return snapshot((snap) => {
      const ledger = snap && (snap.ledger || snap.m2)
      if (!ledger || typeof ledger.getDelivery !== 'function') throw bridgeError('HOST_BRIDGE_READER_INVALID', 'M2 snapshot has no delivery ledger')
      return ledger.getDelivery(deliveryId)
    })
  }
  function findDelivery(sessionId, candidate) {
    return snapshot((snap) => {
      const ledger = snap && (snap.ledger || snap.m2)
      if (!ledger || typeof ledger.getDelivery !== 'function') throw bridgeError('HOST_BRIDGE_READER_INVALID', 'M2 snapshot has no delivery ledger')
      if (isNonEmptyId(candidate.source.deliveryId)) {
        const row = ledger.getDelivery(candidate.source.deliveryId)
        return rowMatchesCandidate(row, candidate, sessionId) ? row : null
      }
      if (typeof ledger.listDeliveries !== 'function') throw bridgeError('HOST_BRIDGE_READER_INVALID', 'M2 ledger cannot list deliveries')
      const listed = ledger.listDeliveries({ sessionId })
      const rows = listed && Array.isArray(listed.items) ? listed.items : []
      const matches = rows.filter((row) => rowMatchesCandidate(row, candidate, sessionId))
      return matches.length === 1 ? matches[0] : null
    })
  }
  function schedule(eventName, task) {
    const run = tail.then(async () => {
      try { await task() } catch (error) {
        try { emitTrace({ event: eventName, outcome: 'error', reason: errorCode(error) }) } catch { /* contained */ }
      }
    })
    pending.add(run)
    tail = run.catch(() => {})
    run.then(() => pending.delete(run), () => pending.delete(run))
    return run
  }
  async function whenIdle() {
    while (pending.size > 0) {
      const batch = [...pending]
      await Promise.allSettled(batch)
    }
  }
  async function transition(row, event, at) {
    try {
      const result = await runtime.m2.transitionDelivery(row.deliveryId, event, { at })
      return { ok: true, result, state: result && result.delivery ? result.delivery.state : undefined }
    } catch (error) {
      let state
      try { state = getRow(row.deliveryId)?.state } catch { /* retain unknown */ }
      return { ok: false, error, state }
    }
  }
  async function reconcileUncertain(row, reasonCode, hostRef, at) {
    const event = { type: 'host.uncertain', authority: HOST_BRIDGE_AUTHORITY, materialId: row.materialId, textSha256: row.textSha256, reasonCode, hostRef }
    try {
      const result = await runtime.m2.reconcileDelivery(row.deliveryId, event, { at })
      return { ok: true, result, state: result && result.delivery ? result.delivery.state : 'unknown' }
    } catch (error) {
      let state
      try { state = getRow(row.deliveryId)?.state } catch { /* retain unknown */ }
      return { ok: false, error, state }
    }
  }
  function readSessionRaw(sessionId) {
    const query = hostService(ctx, 'sessionQuery')
    if (!isObject(query) || typeof query.readSession !== 'function') return Promise.resolve({ ok: false, reason: 'READBACK_SERVICE_UNAVAILABLE' })
    return Promise.resolve().then(() => query.readSession(sessionId)).then((result) => {
      if (!isObject(result) || !Array.isArray(result.events)) return { ok: false, reason: 'READBACK_INVALID' }
      return { ok: true, events: result.events }
    }, () => ({ ok: false, reason: 'READBACK_FAILED' }))
  }
  /**
   * Confirm one observed host message through official services only:
   * sessions.flush(session) === true followed by sessionQuery.readSession
   * raw read-back. For a live session that read-back may be the in-memory
   * snapshot; this proves flush-callback settlement, not disk durability.
   */
  async function confirmPersisted(session, sessionId, candidate, requiredSeq) {
    const store = hostService(ctx, 'sessions')
    if (!isObject(store) || typeof store.flush !== 'function') return { ok: false, reason: 'FLUSH_SERVICE_UNAVAILABLE' }
    let live = session
    if (!isObject(live) && typeof store.get === 'function') { try { live = store.get(sessionId) } catch { live = undefined } }
    if (!isObject(live)) return { ok: false, reason: 'LIVE_SESSION_UNAVAILABLE' }
    let flushed = false
    try { flushed = (await store.flush(live)) === true } catch { return { ok: false, reason: 'FLUSH_FAILED' } }
    if (!flushed) return { ok: false, reason: 'FLUSH_NOT_PARTICIPATING' }
    const raw = await readSessionRaw(sessionId)
    if (!raw.ok) return { ok: false, reason: raw.reason }
    let found = null
    let seqWasPresent = false
    for (const entry of raw.events) {
      if (!isObject(entry)) continue
      if (requiredSeq !== undefined) { if (entry.seq !== requiredSeq) continue; seqWasPresent = true }
      else if (!Number.isSafeInteger(entry.seq) || entry.seq < 0) continue
      if (entry.type !== 'user/message') continue
      const readCandidate = continuationMessage(entry.data)
      if (!readCandidate || readCandidate.id !== candidate.id || readCandidate.textSha256 !== candidate.textSha256 || readCandidate.materialId !== candidate.materialId) continue
      if (Object.prototype.hasOwnProperty.call(readCandidate.source, 'textSha256') && readCandidate.source.textSha256 !== candidate.textSha256) continue
      if (Object.prototype.hasOwnProperty.call(candidate.source, 'deliveryId') && Object.prototype.hasOwnProperty.call(readCandidate.source, 'deliveryId') && readCandidate.source.deliveryId !== candidate.source.deliveryId) continue
      if (found !== null) return { ok: false, reason: 'READBACK_AMBIGUOUS' }
      found = { eventSeq: entry.seq, candidate: readCandidate }
    }
    if (!found) return { ok: false, reason: seqWasPresent ? 'READBACK_MISMATCH' : 'READBACK_MISSING' }
    return { ok: true, eventSeq: found.eventSeq, candidate: found.candidate }
  }
  function traceSession(eventName, outcome, meta, reason) {
    const fields = { event: eventName, outcome, ...meta }
    if (reason !== undefined) fields.reason = reason
    return emitTrace(fields)
  }
  async function handleCommittedEvent(observed) {
    const at = now()
    const row = findDelivery(observed.sessionId, observed.candidate)
    if (!row) return emitTrace({ at, event: 'host.ack', outcome: 'ignored', reason: 'NO_MATCHING_DELIVERY', sessionId: observed.sessionId, eventSeq: observed.eventSeq, messageId: observed.candidate.id })
    const meta = { at, deliveryId: row.deliveryId, sessionId: row.sessionId, materialId: row.materialId, eventSeq: observed.eventSeq, messageId: observed.candidate.id }
    if (row.state === 'delivered' || row.state === 'adopted') return emitTrace({ ...meta, event: 'host.ack', outcome: 'duplicate', state: row.state, reason: 'ALREADY_CONFIRMED' })
    if (row.state !== 'prepared' && row.state !== 'unknown') return emitTrace({ ...meta, event: 'host.ack', outcome: 'ignored', state: row.state, reason: 'STATE_NOT_CONFIRMABLE' })
    const confirmed = await confirmPersisted(observed.session, observed.sessionId, observed.candidate, observed.eventSeq)
    if (confirmed.ok) {
      const hostRef = { channel: 'session-event', sessionId: row.sessionId, eventSeq: confirmed.eventSeq, messageId: observed.candidate.id }
      const ack = { type: 'host.ack', authority: HOST_BRIDGE_AUTHORITY, persisted: true, materialId: row.materialId, textSha256: row.textSha256, reasonCode: ACK_REASON, hostRef }
      const done = await transition(row, ack, at)
      if (done.ok) return emitTrace({ ...meta, event: 'host.ack', outcome: 'delivered', state: done.state || 'delivered', evidenceStrength: HOST_BRIDGE_ACK_EVIDENCE_STRENGTH })
      if (done.state === 'delivered' || done.state === 'adopted') return emitTrace({ ...meta, event: 'host.ack', outcome: 'duplicate', state: done.state, reason: 'ALREADY_CONFIRMED' })
      return emitTrace({ ...meta, event: 'host.ack', outcome: 'error', ...(done.state ? { state: done.state } : {}), reason: errorCode(done.error) })
    }
    const hostRef = { channel: 'session-event', sessionId: row.sessionId, eventSeq: observed.eventSeq, messageId: observed.candidate.id }
    if (row.state === 'prepared') {
      const marked = await reconcileUncertain(row, UNCONFIRMED_REASON, hostRef, at)
      if (marked.ok) return emitTrace({ ...meta, event: 'host.uncertain', outcome: 'unknown', state: marked.state || 'unknown', reason: confirmed.reason })
      if (marked.state === 'unknown') return emitTrace({ ...meta, event: 'host.uncertain', outcome: 'duplicate', state: 'unknown', reason: 'ALREADY_UNKNOWN' })
      return emitTrace({ ...meta, event: 'host.uncertain', outcome: 'error', ...(marked.state ? { state: marked.state } : {}), reason: errorCode(marked.error) })
    }
    return emitTrace({ ...meta, event: 'host.ack', outcome: 'ignored', state: 'unknown', reason: confirmed.reason })
  }
  async function handleObservedInRequest(obs) {
    const at = now()
    let row = findDelivery(obs.sessionId, obs.candidate)
    if (!row) return emitTrace({ at, event: 'host.request.observed', outcome: 'ignored', reason: 'NO_MATCHING_DELIVERY', sessionId: obs.sessionId, messageId: obs.candidate.id })
    const meta = { at, deliveryId: row.deliveryId, sessionId: row.sessionId, materialId: row.materialId, messageId: obs.candidate.id }
    if (row.state === 'adopted') return emitTrace({ ...meta, event: 'host.request.observed', outcome: 'duplicate', state: 'adopted', reason: 'ALREADY_ADOPTED' })
    if (row.state === 'failed') return emitTrace({ ...meta, event: 'host.request.observed', outcome: 'ignored', state: 'failed', reason: 'FAILED_REQUIRES_EXPLICIT_RETRY' })
    if (row.state === 'prepared') {
      // Adoption must never be inferred from the pre-step hook or an unmarked call.
      // Try to complete official persistence evidence first; failure stays non-adopted.
      const confirmed = await confirmPersisted(undefined, obs.sessionId, obs.candidate, undefined)
      if (!confirmed.ok) {
        const hostRef = { channel: 'llm-stream', sessionId: row.sessionId, messageId: obs.candidate.id }
        const marked = await reconcileUncertain(row, UNCONFIRMED_REASON, hostRef, at)
        if (marked.ok) return emitTrace({ ...meta, event: 'host.uncertain', outcome: 'unknown', state: marked.state || 'unknown', reason: confirmed.reason })
        if (marked.state === 'unknown') return emitTrace({ ...meta, event: 'host.uncertain', outcome: 'duplicate', state: 'unknown', reason: 'ALREADY_UNKNOWN' })
        return emitTrace({ ...meta, event: 'host.uncertain', outcome: 'error', ...(marked.state ? { state: marked.state } : {}), reason: errorCode(marked.error) })
      }
      row = getRow(row.deliveryId)
      if (!row) return emitTrace({ ...meta, event: 'host.ack', outcome: 'ignored', reason: 'NO_MATCHING_DELIVERY' })
      if (row.state === 'prepared') {
        const hostRef = { channel: 'llm-stream', sessionId: row.sessionId, eventSeq: confirmed.eventSeq, messageId: obs.candidate.id }
        const ack = { type: 'host.ack', authority: HOST_BRIDGE_AUTHORITY, persisted: true, materialId: row.materialId, textSha256: row.textSha256, reasonCode: ACK_REASON, hostRef }
        const delivered = await transition(row, ack, at)
        if (delivered.ok) emitTrace({ ...meta, event: 'host.ack', outcome: 'delivered', state: delivered.state || 'delivered', evidenceStrength: HOST_BRIDGE_ACK_EVIDENCE_STRENGTH })
        else if (delivered.state === 'delivered' || delivered.state === 'adopted') emitTrace({ ...meta, event: 'host.ack', outcome: 'duplicate', state: delivered.state, reason: 'ALREADY_CONFIRMED' })
        else return emitTrace({ ...meta, event: 'host.ack', outcome: 'error', ...(delivered.state ? { state: delivered.state } : {}), reason: errorCode(delivered.error) })
        row = getRow(row.deliveryId)
      }
      if (!row) return emitTrace({ ...meta, event: 'host.request.observed', outcome: 'ignored', reason: 'NO_MATCHING_DELIVERY' })
    }
    if (row.state === 'adopted') return emitTrace({ ...meta, event: 'host.request.observed', outcome: 'duplicate', state: 'adopted', reason: 'ALREADY_ADOPTED' })
    if (row.state !== 'delivered' && row.state !== 'unknown') return emitTrace({ ...meta, event: 'host.request.observed', outcome: 'ignored', state: row.state, reason: 'NOT_ADOPTION_ELIGIBLE' })
    const hostRef = { channel: 'llm-stream', sessionId: row.sessionId, messageId: obs.candidate.id }
    const observed = { type: 'host.request.observed', authority: HOST_BRIDGE_AUTHORITY, observedInRequest: true, materialId: row.materialId, textSha256: row.textSha256, reasonCode: OBSERVED_REASON, hostRef }
    const adopted = await transition(row, observed, at)
    if (adopted.ok) return emitTrace({ ...meta, event: 'host.request.observed', outcome: 'adopted', state: adopted.state || 'adopted' })
    if (adopted.state === 'adopted') return emitTrace({ ...meta, event: 'host.request.observed', outcome: 'duplicate', state: 'adopted', reason: 'ALREADY_ADOPTED' })
    return emitTrace({ ...meta, event: 'host.request.observed', outcome: 'error', ...(adopted.state ? { state: adopted.state } : {}), reason: errorCode(adopted.error) })
  }
  function onSessionEvent(session, event) {
    if (closed) return
    try {
      if (!isObject(session) || !isNonEmptyId(session.id) || !isObject(event) || event.type !== 'user/message' || !Number.isSafeInteger(event.seq) || event.seq < 0) return
      const candidate = continuationMessage(event.data)
      if (!candidate) return
      const observed = Object.freeze({ session, sessionId: session.id, eventSeq: event.seq, candidate })
      schedule('host.ack', () => handleCommittedEvent(observed))
    } catch (error) { try { schedule('host.ack', async () => { emitTrace({ event: 'host.ack', outcome: 'error', reason: errorCode(error) }) }) } catch { /* contained */ } }
  }
  function onLlmStream(requestOptions, next) {
    try {
      if (!closed && isObject(requestOptions) && isNonEmptyId(requestOptions.sessionId) && Array.isArray(requestOptions.messages)) {
        let marked = false
        try { marked = isAgentLoopRequest(requestOptions) === true } catch { marked = false }
        if (marked) {
          const candidates = []
          for (const message of requestOptions.messages) {
            const candidate = continuationMessage(message)
            if (candidate) candidates.push(candidate)
          }
          if (candidates.length > 0) {
            const sessionId = requestOptions.sessionId
            for (const candidate of candidates) schedule('host.request.observed', () => handleObservedInRequest({ sessionId, candidate }))
          }
        }
      }
    } catch { /* observation never interferes with the request */ }
    return next()
  }
  function attach(target) {
    if (closed) throw bridgeError('HOST_BRIDGE_CLOSED', 'host bridge is closed')
    if (!isObject(target) || typeof target.on !== 'function') throw bridgeError('HOST_BRIDGE_TARGET_INVALID', 'attach target must provide on(event, listener)')
    const disposers = [subscribe(target, 'session/event', onSessionEvent), subscribe(target, 'llm/stream', onLlmStream)]
    let detached = false
    const entry = { detach() { off() } }
    function off() {
      if (detached) return
      detached = true
      attachments.delete(entry)
      for (const dispose of disposers) dispose()
    }
    off.off = off
    off.close = off
    off.dispose = off
    attachments.add(entry)
    return off
  }
  async function epochProvider(request) {
    if (closed) throw bridgeError('HOST_BRIDGE_CLOSED', 'host bridge is closed')
    const sessionId = typeof request === 'string' ? request : (isObject(request) ? request.sessionId : undefined)
    if (!isNonEmptyId(sessionId)) throw bridgeError('HOST_BRIDGE_EPOCH_INVALID', 'epochProvider requires a sessionId')
    const raw = await readSessionRaw(sessionId)
    if (!raw.ok) throw bridgeError('HOST_BRIDGE_EPOCH_UNAVAILABLE', 'cannot read the official raw session log for epoch resolution', { details: { reason: raw.reason } })
    let latest = null
    for (const entry of raw.events) {
      if (!isObject(entry) || entry.type !== 'user/message' || !isObject(entry.data)) continue
      const source = entry.data.source
      if (!isObject(source) || source.kind !== HOST_BRIDGE_CHECKPOINT_KIND) continue
      const compactionId = source.compactionId
      if (typeof compactionId !== 'string' || !EPOCH_ID_RE.test(compactionId) || !Number.isSafeInteger(entry.seq) || entry.seq < 0) throw bridgeError('HOST_BRIDGE_EPOCH_INVALID', 'malformed compact-checkpoint in raw session log')
      const contextEpoch = HOST_BRIDGE_COMPACTION_EPOCH_PREFIX + compactionId
      if (contextEpoch.length > 128) throw bridgeError('HOST_BRIDGE_EPOCH_INVALID', 'checkpoint epoch token is too long')
      if (latest === null || entry.seq > latest.eventSeq) latest = { eventSeq: entry.seq, compactionId, contextEpoch }
    }
    if (latest) return Object.freeze({ contextEpoch: latest.contextEpoch, epochReason: HOST_BRIDGE_COMPACTION_EPOCH_REASON, checkpoint: Object.freeze({ type: HOST_BRIDGE_CHECKPOINT_KIND, compactionId: latest.compactionId, eventSeq: latest.eventSeq }) })
    return Object.freeze({ contextEpoch: HOST_BRIDGE_INITIAL_EPOCH, epochReason: HOST_BRIDGE_INITIAL_EPOCH_REASON, checkpoint: null })
  }
  async function close() {
    if (closePromise) return closePromise
    closed = true
    closePromise = (async () => {
      for (const entry of [...attachments]) entry.detach()
      await whenIdle()
      if (ownsReader) { try { reader.close() } catch { /* idempotent teardown */ } }
    })()
    return closePromise
  }
  const bridge = {
    version: HOST_BRIDGE_VERSION,
    ctx,
    runtime,
    epochProvider,
    getContextEpoch: epochProvider,
    attach,
    register: attach,
    onSessionEvent,
    onLlmStream,
    whenIdle,
    idle: whenIdle,
    close,
    getTrace() { return trace.map((record) => ({ ...record })) },
    get closed() { return closed },
  }
  return bridge
}

export const openHostBridge = createHostBridge
export default { createHostBridge, openHostBridge, HostBridgeError, HOST_BRIDGE_VERSION, HOST_BRIDGE_COMPONENT, HOST_BRIDGE_AUTHORITY, HOST_BRIDGE_INITIAL_EPOCH, HOST_BRIDGE_COMPACTION_EPOCH_PREFIX, HOST_BRIDGE_COMPACTION_EPOCH_REASON, HOST_BRIDGE_CHECKPOINT_KIND }
