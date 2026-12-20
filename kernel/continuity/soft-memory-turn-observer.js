/**
 * Opt-in, read-only turn observer for v1.4 automatic soft memory.
 *
 * It watches official committed Host session events, replays the authoritative
 * sessionQuery log, and hands a frozen, bounded snapshot of one genuinely
 * completed turn to a trusted callback. It never calls a model, stores memory,
 * touches rules/pins, or reads attachments / tool results / hidden reasoning.
 */
import { createHash } from 'node:crypto'

export const SOFT_MEMORY_TURN_OBSERVER_VERSION = 'soft-memory-turn-observer-v1'
export const SOFT_MEMORY_TURN_DEFAULTS = Object.freeze({ maxMessages: 8, maxMessageChars: 4000, maxInputChars: 24000, maxSeen: 4096, maxRecent: 32 })

const CTRL = /[\u0000-\u001F\u007F]/u
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

/** Deterministic JSON used only for fingerprints and evidence; never log a snapshot automatically. */
export function canonicalJson(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalJson(item === undefined ? null : item)).join(',') + ']'
  if (typeof value === 'object') {
    if (typeof value.toJSON === 'function') return canonicalJson(value.toJSON())
    return '{' + Object.keys(value).filter((key) => value[key] !== undefined && typeof value[key] !== 'function' && typeof value[key] !== 'symbol').sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
  }
  if (typeof value === 'function' || typeof value === 'symbol') return undefined
  return JSON.stringify(value)
}

export function turnSnapshotDigest(snapshot) {
  return sha256(canonicalJson(snapshot))
}

function validId(value) {
  return typeof value === 'string' && value.trim() !== '' && value.length <= 200 && !CTRL.test(value)
}

function visibleText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!isPlain(block) || block.type !== 'text' || typeof block.text !== 'string') continue
    const text = block.text.trim()
    if (text !== '') parts.push(text)
  }
  return parts.join('\n').trim()
}

function safeReason(data) {
  return isPlain(data) && isPlain(data.reason) && typeof data.reason.kind === 'string' ? data.reason.kind : null
}

/** Pure projection over one official ordered event log. Only committed completed turns are produced. */
export function extractCompletedTurns(sessionId, events, limits = SOFT_MEMORY_TURN_DEFAULTS) {
  const stats = { events: 0, completed: 0, eligible: 0, notCompleted: 0, suppressedEmpty: 0, suppressedInvalid: 0, ignoredNonHumanUsers: 0, ignoredInterruptedAssistants: 0 }
  const turns = []
  if (!validId(sessionId) || !Array.isArray(events)) return { turns, stats }
  const unique = new Map()
  for (const event of events) {
    if (!isPlain(event) || typeof event.type !== 'string' || !Number.isSafeInteger(event.seq) || event.seq < 0) continue
    if (!unique.has(event.seq)) unique.set(event.seq, event)
  }
  const ordered = [...unique.values()].sort((a, b) => a.seq - b.seq)
  stats.events = ordered.length
  let current = null
  const finalize = (turn) => {
    stats.completed += 1
    const last = turn.lastAssistant
    if (!isPlain(last) || typeof last.text !== 'string' || last.text.trim() === '') { stats.suppressedEmpty += 1; return }
    const invalid = (reason) => { stats.suppressedInvalid += 1; turn.suppressed = reason }
    if (turn.invalidUser) return invalid('invalid-user-message')
    if (turn.users.length === 0) return invalid('no-real-user-message')
    if (turn.users.length + 1 > limits.maxMessages) return invalid('too-many-messages')
    if (typeof last.messageId !== 'string' || !validId(last.messageId)) return invalid('invalid-assistant-message-id')
    const assistantText = last.text.trim()
    if (Array.from(assistantText).length > limits.maxMessageChars) return invalid('assistant-text-too-long')
    const messages = [...turn.users.map((item) => ({ messageId: item.messageId, role: 'user', text: item.text })), { messageId: last.messageId, role: 'assistant', text: assistantText }]
    const snapshot = { sessionId: turn.sessionId, turnId: turn.turnId, messages }
    // softMemoryService.schedule wraps the source in this metadata before checking maxInputChars.
    const wrapped = { schemaVersion: 1, untrusted: true, source: snapshot }
    if (JSON.stringify(wrapped).length > limits.maxInputChars) return invalid('snapshot-too-large')
    for (const message of messages) { Object.freeze(message) }
    Object.freeze(messages)
    Object.freeze(snapshot)
    stats.eligible += 1
    turns.push(Object.freeze({ turnId: turn.turnId, turn: turn.turn, endSeq: turn.endSeq, snapshot, digest: turnSnapshotDigest(snapshot) }))
  }
  for (const event of ordered) {
    const data = event.data
    if (event.type === 'turn/start') {
      if (!isPlain(data) || !Number.isSafeInteger(data.turn) || data.turn < 0) continue
      current = { turn: data.turn, turnId: 'turn:' + String(data.turn), sessionId, users: [], lastAssistant: null, invalidUser: false, endSeq: null }
      continue
    }
    if (event.type === 'user/message') {
      if (current === null) continue
      if (!isPlain(data) || !isPlain(data.source) || data.source.kind !== 'user') { stats.ignoredNonHumanUsers += 1; continue }
      const text = visibleText(data.content)
      if (!validId(data.id) || data.role !== 'user' || text === '' || Array.from(text).length > limits.maxMessageChars) { current.invalidUser = true; continue }
      current.users.push({ messageId: data.id, text })
      continue
    }
    if (event.type === 'assistant/message') {
      if (current === null || !isPlain(data) || data.turn !== current.turn) continue
      if (data.interrupted === true) { stats.ignoredInterruptedAssistants += 1; current.lastAssistant = null; continue }
      const message = data.message
      if (!isPlain(message) || message.role !== 'assistant') { current.lastAssistant = null; continue }
      current.lastAssistant = { messageId: typeof message.id === 'string' ? message.id : null, text: visibleText(message.content) }
      continue
    }
    if (event.type === 'turn/end') {
      if (current === null || !isPlain(data) || data.turn !== current.turn) continue
      const closed = current
      current = null
      closed.endSeq = event.seq
      if (safeReason(data) !== 'completed') { stats.notCompleted += 1; continue }
      finalize(closed)
    }
  }
  return { turns, stats }
}

function freezeReport(value) {
  return Object.freeze(value)
}

function inert(reason) {
  const report = () => freezeReport({ version: SOFT_MEMORY_TURN_OBSERVER_VERSION, enabled: false, running: false, stopped: false, reason, delivered: 0, deferred: 0, duplicate: 0, suppressedEmpty: 0, suppressedInvalid: 0, callbackErrors: 0, readErrors: 0, errors: 0, scannedSessions: 0, scannedEvents: 0, seen: 0, recentTurns: Object.freeze([]) })
  return Object.freeze({ version: SOFT_MEMORY_TURN_OBSERVER_VERSION, enabled: false, reason, start: () => false, stop: () => false, catchUp: async () => report(), scan: async () => report(), poll: async () => report(), whenIdle: async () => report(), stats: report, getStats: report, getLastSnapshot: () => null })
}

function normalizeLimits(input) {
  if (input === undefined) return { ...SOFT_MEMORY_TURN_DEFAULTS }
  if (!isPlain(input)) return null
  const bounds = { maxMessages: [1, 32], maxMessageChars: [1, 8000], maxInputChars: [512, 100000] }
  const out = { ...SOFT_MEMORY_TURN_DEFAULTS }
  for (const key of Object.keys(input)) {
    if (!hasOwn(bounds, key)) return null
    const value = input[key]
    if (!Number.isInteger(value) || value < bounds[key][0] || value > bounds[key][1]) return null
    out[key] = value
  }
  return out
}

class SoftMemoryTurnObserver {
  constructor(options, limits) {
    this.version = SOFT_MEMORY_TURN_OBSERVER_VERSION
    this.enabled = true
    this._ctx = options.ctx
    this._explicitQuery = options.query
    this._callback = typeof options.onCompletedTurn === 'function' ? options.onCompletedTurn : options.onCompleted
    this._onError = typeof options.onError === 'function' ? options.onError : null
    this._limits = limits
    this._maxSeen = Number.isInteger(options.maxSeen) && options.maxSeen >= 64 && options.maxSeen <= 65536 ? options.maxSeen : SOFT_MEMORY_TURN_DEFAULTS.maxSeen
    this._maxRecent = Number.isInteger(options.maxRecent) && options.maxRecent >= 1 && options.maxRecent <= 256 ? options.maxRecent : SOFT_MEMORY_TURN_DEFAULTS.maxRecent
    this._running = false
    this._stopped = false
    this._unsubscribe = null
    this._tail = Promise.resolve()
    this._pending = new Set()
    this._queuedHot = new Map()
    this._hotCutoffs = new Map()
    this._seen = new Map()
    this._recent = []
    this._lastSnapshot = null
    this._lastError = null
    this._counts = { delivered: 0, deferred: 0, duplicate: 0, suppressedEmpty: 0, suppressedInvalid: 0, callbackErrors: 0, readErrors: 0, errors: 0, scannedSessions: 0, scannedEvents: 0 }
    this._lastScan = null
    this._onEvent = (session, event) => {
      try { this._handleEvent(session, event) } catch (error) { this._counts.errors += 1; this._report('session-event', error, 'EVENT_HANDLER_FAILED') }
    }
  }

  _query() {
    if (this._explicitQuery !== undefined) return this._explicitQuery
    return this._ctx.get('sessionQuery')
  }

  _report(scope, error, fallbackCode) {
    const name = error && typeof error.name === 'string' ? error.name.slice(0, 80) : 'Error'
    const code = error && typeof error.code === 'string' ? error.code.slice(0, 80) : fallbackCode
    const message = error && typeof error.message === 'string' ? error.message.slice(0, 240) : String(error).slice(0, 240)
    this._lastError = Object.freeze({ scope, code, name, message })
    if (this._onError === null) return
    try {
      const result = this._onError(Object.freeze({ scope, error: this._lastError }))
      if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {})
    } catch { /* diagnostics must never break the host or observer */ }
  }

  start() {
    if (this._stopped || !this.enabled) return false
    if (this._running) return true
    try {
      const subscription = this._ctx.on('session/event', this._onEvent)
      if (typeof subscription === 'function') this._unsubscribe = subscription
      else if (subscription && typeof subscription.dispose === 'function') this._unsubscribe = () => subscription.dispose()
      else if (typeof this._ctx.off === 'function') this._unsubscribe = () => this._ctx.off('session/event', this._onEvent)
      else if (typeof this._ctx.removeListener === 'function') this._unsubscribe = () => this._ctx.removeListener('session/event', this._onEvent)
      else this._unsubscribe = null
      this._running = true
      return true
    } catch (error) {
      this._counts.errors += 1
      this._report('subscribe', error, 'SUBSCRIBE_FAILED')
      this._running = false
      return false
    }
  }

  _handleEvent(session, event) {
    if (!this._running || !isPlain(session) || !validId(session.id) || !isPlain(event)) return
    if (!Number.isSafeInteger(event.seq) || event.seq < 0 || typeof event.type !== 'string') return
    const sid = session.id
    const previous = this._hotCutoffs.get(sid)
    if (previous === undefined || event.seq < previous) this._hotCutoffs.set(sid, event.seq)
    if (event.type !== 'turn/end') return
    this._scheduleHot(sid)
  }

  _scheduleHot(sid) {
    if (!this._running || this._queuedHot.has(sid)) return
    const work = this._enqueue(async () => {
      if (this._queuedHot.get(sid) === work) this._queuedHot.delete(sid)
      return this._scanNow([sid], this._hotCutoffs)
    })
    this._queuedHot.set(sid, work)
  }

  _enqueue(task) {
    if (!this._running || this._stopped) return Promise.resolve(null)
    const run = this._tail.then(async () => {
      if (!this._running || this._stopped) return null
      try { return await task() } catch (error) { this._counts.errors += 1; this._report('scan', error, 'SCAN_FAILED'); return null }
    })
    this._tail = run.then(() => undefined, () => undefined)
    this._pending.add(run)
    run.then(() => this._pending.delete(run), () => this._pending.delete(run))
    return run
  }

  async _listSessionIds() {
    const query = this._query()
    if (!query || typeof query.listSessions !== 'function') throw Object.assign(new Error('official sessionQuery.listSessions is unavailable'), { code: 'SESSION_QUERY_UNAVAILABLE' })
    const records = await query.listSessions()
    if (!Array.isArray(records)) throw Object.assign(new Error('official sessionQuery.listSessions returned no list'), { code: 'SESSION_QUERY_INVALID_LIST' })
    const ids = []
    const seen = new Set()
    for (const record of records) {
      const id = isPlain(record) && isPlain(record.header) ? record.header.id : null
      if (validId(id) && !seen.has(id)) { seen.add(id); ids.push(id) }
    }
    return ids
  }

  async _scanNow(sessionIds, cutoffs = null) {
    const local = { sessions: 0, events: 0, completed: 0, eligible: 0, duplicates: 0, delivered: 0, deferred: 0, callbackErrors: 0, empty: 0, invalid: 0, notCompleted: 0, readErrors: 0 }
    for (const sid of sessionIds) {
      if (!this._running || this._stopped) break
      local.sessions += 1
      this._counts.scannedSessions += 1
      let snapshot
      try {
        const query = this._query()
        if (!query || typeof query.readSession !== 'function') throw Object.assign(new Error('official sessionQuery.readSession is unavailable'), { code: 'SESSION_QUERY_UNAVAILABLE' })
        snapshot = await query.readSession(sid)
      } catch (error) {
        local.readErrors += 1
        this._counts.readErrors += 1
        this._counts.errors += 1
        this._report('read-session', error, 'READ_FAILED')
        continue
      }
      if (!this._running || this._stopped) break
      if (!isPlain(snapshot) || !Array.isArray(snapshot.events)) {
        local.readErrors += 1
        this._counts.readErrors += 1
        this._counts.errors += 1
        this._report('read-session', Object.assign(new Error('official sessionQuery.readSession returned no event list'), { code: 'SESSION_QUERY_INVALID_LOG' }), 'READ_FAILED')
        continue
      }
      const extracted = extractCompletedTurns(sid, snapshot.events, this._limits)
      local.events += extracted.stats.events
      this._counts.scannedEvents += extracted.stats.events
      local.completed += extracted.stats.completed
      local.empty += extracted.stats.suppressedEmpty
      local.invalid += extracted.stats.suppressedInvalid
      local.notCompleted += extracted.stats.notCompleted
      this._counts.suppressedEmpty += extracted.stats.suppressedEmpty
      this._counts.suppressedInvalid += extracted.stats.suppressedInvalid
      const cutoff = cutoffs && cutoffs.has(sid) && Number.isSafeInteger(cutoffs.get(sid)) ? cutoffs.get(sid) : null
      for (const turn of extracted.turns) {
        if (!this._running || this._stopped) break
        if (cutoff !== null && turn.endSeq < cutoff) continue
        const key = sid + '\u0000' + turn.turnId
        if (this._seen.has(key)) {
          local.duplicates += 1
          this._counts.duplicate += 1
          // Refresh LRU position without re-delivering.
          this._seen.delete(key); this._seen.set(key, turn.digest)
          continue
        }
        local.eligible += 1
        this._seen.set(key, turn.digest)
        while (this._seen.size > this._maxSeen) this._seen.delete(this._seen.keys().next().value)
        this._lastSnapshot = turn.snapshot
        const summary = { sessionId: sid, turnId: turn.turnId, turn: turn.turn, endSeq: turn.endSeq, digest: turn.digest, messageCount: turn.snapshot.messages.length, roles: turn.snapshot.messages.map((message) => message.role), outcome: 'pending' }
        try {
          const result = await Promise.resolve().then(() => this._callback(turn.snapshot))
          const accepted = result && typeof result.accepted === 'boolean' ? result.accepted : null
          if (accepted === false) {
            // The handoff explicitly refused (for example busy). It is NOT delivered: forget the seen marker so a later completed-scan/event may hand it off again.
            this._seen.delete(key)
            summary.outcome = 'deferred'
            summary.callbackAccepted = false
            this._counts.deferred += 1
            local.deferred += 1
          } else {
            summary.outcome = 'delivered'
            summary.callbackAccepted = accepted
            this._counts.delivered += 1
            local.delivered += 1
          }
        } catch (error) {
          summary.outcome = 'callback-error'
          summary.callbackAccepted = false
          this._counts.callbackErrors += 1
          local.callbackErrors += 1
          this._counts.errors += 1
          this._report('onCompletedTurn', error, 'CALLBACK_FAILED')
        }
        this._remember(summary)
      }
    }
    this._lastScan = local
    return this.stats()
  }

  _remember(summary) {
    const frozen = Object.freeze({ ...summary, roles: Object.freeze([...summary.roles]) })
    this._recent.push(frozen)
    while (this._recent.length > this._maxRecent) this._recent.shift()
  }

  _inactiveReport() {
    return this.stats()
  }

  async _publicScan(sessionIds = null) {
    if (!this.enabled || !this._running || this._stopped) return this._inactiveReport()
    let ids = sessionIds
    if (ids === null) {
      try { ids = await this._listSessionIds() } catch (error) { this._counts.errors += 1; this._counts.readErrors += 1; this._report('list-sessions', error, 'LIST_FAILED'); return this.stats() }
    }
    if (!Array.isArray(ids) || ids.some((id) => !validId(id))) { this._counts.errors += 1; this._report('scan', Object.assign(new Error('scan target must be valid session ids'), { code: 'INVALID_SCAN_TARGET' }), 'INVALID_SCAN_TARGET'); return this.stats() }
    ids = [...new Set(ids)]
    if (!this._running || this._stopped) return this._inactiveReport()
    const result = await this._enqueue(() => this._scanNow(ids, null))
    return result === null ? this._inactiveReport() : result
  }

  catchUp() { return this._publicScan(null) }
  scan(target) { return this._publicScan(target === undefined ? null : typeof target === 'string' ? [target] : target) }
  poll(target) { return this.scan(target) }

  stop() {
    if (!this._running && !this._stopped) return false
    this._running = false
    this._stopped = true
    this._queuedHot.clear()
    const unsubscribe = this._unsubscribe
    this._unsubscribe = null
    if (typeof unsubscribe === 'function') { try { unsubscribe() } catch (error) { this._counts.errors += 1; this._report('unsubscribe', error, 'UNSUBSCRIBE_FAILED') } }
    return true
  }

  async whenIdle() {
    while (this._pending.size > 0) await Promise.allSettled([...this._pending])
    return this.stats()
  }

  getLastSnapshot() { return this._lastSnapshot }

  stats() {
    return freezeReport({
      version: this.version, enabled: this.enabled, running: this._running, stopped: this._stopped,
      ...this._counts, seen: this._seen.size, pending: this._pending.size, queuedHot: this._queuedHot.size,
      lastScan: this._lastScan === null ? null : Object.freeze({ ...this._lastScan }),
      lastError: this._lastError,
      recentTurns: Object.freeze([...this._recent].reverse()),
    })
  }

  getStats() { return this.stats() }
}

export function createSoftMemoryTurnObserver(options) {
  try {
    if (!isPlain(options) || options.enabled !== true) return inert('disabled')
    const limits = normalizeLimits(options.limits)
    if (limits === null) return inert('invalid-options')
    if (!isPlain(options.ctx) || typeof options.ctx.on !== 'function') return inert('invalid-options')
    if (options.query !== undefined && (!isPlain(options.query) || typeof options.query.readSession !== 'function' || typeof options.query.listSessions !== 'function')) return inert('invalid-options')
    if (options.query === undefined && (typeof options.ctx.get !== 'function')) return inert('invalid-options')
    if (options.onCompletedTurn !== undefined && typeof options.onCompletedTurn !== 'function') return inert('invalid-options')
    if (options.onCompletedTurn === undefined && typeof options.onCompleted !== 'function') return inert('invalid-options')
    if (options.onError !== undefined && typeof options.onError !== 'function') return inert('invalid-options')
    if (options.maxSeen !== undefined && (!Number.isInteger(options.maxSeen) || options.maxSeen < 64 || options.maxSeen > 65536)) return inert('invalid-options')
    if (options.maxRecent !== undefined && (!Number.isInteger(options.maxRecent) || options.maxRecent < 1 || options.maxRecent > 256)) return inert('invalid-options')
    return new SoftMemoryTurnObserver(options, limits)
  } catch {
    return inert('invalid-options')
  }
}

export default createSoftMemoryTurnObserver
