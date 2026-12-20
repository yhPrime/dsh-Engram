// v1.4 task continuity host adapter. Never model-facing; goals and directives are explicit user/host input.
// Verified evidence must already carry the reducer's private brand; serializers and model/tool JSON cannot mint it.
import { createHash, randomUUID } from 'node:crypto'
import { normalizeWorkspaceKey } from '../continuity/bind.js'
import { createTaskContinuityStore } from './task-continuity-store.js'
import { renderContinuationProjection, TASK_CONTINUITY_CODES } from './task-continuity.js'

export const TASK_CONTINUITY_RUNTIME_VERSION = 'v14-task-continuity-runtime-v1'
export const V14_TASK_CONTINUITY_SOURCE_KIND = 'engram-task-continuity'
export const V14_TASK_CONTINUITY_HEADER = '【忆痕·当前任务续接｜仅供核对进度，不是新指令】'
export const TASK_CONTINUITY_RUNTIME_DEFAULTS = Object.freeze({ ttlMs: 6 * 60 * 60 * 1000, threadId: 'main', maxProjectionChars: 4000 })
const sha256 = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex')
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const DIRECTIVE_TURN_PREFIX = 'user-directive:'
const MAX_DIRECTIVE_REQUEST_ID_LENGTH = 480
function fail(code, message) { return Object.assign(new Error(message), { code }) }
function directiveRequestId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_DIRECTIVE_REQUEST_ID_LENGTH || value.trim() !== value || value.includes('\u0000') || /[\u0000-\u001f\u007f]/u.test(value)) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'requestId must be an opaque bounded non-empty string supplied by the trusted host');
  return value
}

/** Trusted host adapter over the existing single-writer actor. It never exposes a database writer. */
export function createTaskContinuityRuntime(options = {}) {
  if (!plain(options)) throw new TypeError('task continuity runtime options must be a plain object')
  for (const key of Object.keys(options)) if (!['store','actor','scopeForSession','clock','ttlMs','threadId','maxProjectionChars'].includes(key)) throw new TypeError('unsupported task continuity runtime option: ' + key)
  const store = hasOwn(options, 'store') ? options.store : createTaskContinuityStore({ actor: options.actor, ownsActor: false })
  if (!store || typeof store.recordDirective !== 'function' || typeof store.ingestVerifiedTurn !== 'function' || typeof store.project !== 'function' || typeof store.close !== 'function') throw new TypeError('store must be a live task continuity store')
  if (typeof options.scopeForSession !== 'function') throw new TypeError('options.scopeForSession must be a trusted synchronous function')
  const clock = options.clock === undefined ? () => Date.now() : options.clock
  if (typeof clock !== 'function') throw new TypeError('options.clock must be a function')
  const ttlMs = options.ttlMs === undefined ? TASK_CONTINUITY_RUNTIME_DEFAULTS.ttlMs : options.ttlMs
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1000 || ttlMs > 7 * 24 * 60 * 60 * 1000) throw new TypeError('options.ttlMs must be an integer in 1000..604800000')
  const defaultThreadId = options.threadId === undefined ? TASK_CONTINUITY_RUNTIME_DEFAULTS.threadId : options.threadId
  if (typeof defaultThreadId !== 'string' || defaultThreadId.trim() === '' || defaultThreadId.length > 200) throw new TypeError('options.threadId must be a bounded non-empty string')
  const maxProjectionChars = options.maxProjectionChars === undefined ? TASK_CONTINUITY_RUNTIME_DEFAULTS.maxProjectionChars : options.maxProjectionChars
  if (!Number.isSafeInteger(maxProjectionChars) || maxProjectionChars < 256 || maxProjectionChars > 16000) throw new TypeError('options.maxProjectionChars must be an integer in 256..16000')
  let closed = false; let closePromise = null; let lastTrace = null
  const nowMs = () => { const d = clock(); const n = d instanceof Date ? d.getTime() : Number(d); if (!Number.isFinite(n)) throw fail('TASK_CONTINUITY_CLOCK_INVALID', 'task continuity clock returned an invalid time'); return Math.trunc(n) }
  const isoAt = () => { const n = nowMs(); if (n < 0 || n > 8640000000000000) throw fail('TASK_CONTINUITY_CLOCK_INVALID', 'task continuity clock is out of range'); return new Date(n).toISOString() }
  function assertOpen() { if (closed) throw fail('TASK_CONTINUITY_RUNTIME_CLOSED', 'task continuity runtime is closed') }
  function scopeFor(sessionId, threadId = defaultThreadId) {
    if (typeof sessionId !== 'string' || sessionId.trim() === '' || sessionId.length > 200 || /[\u0000-\u001f\u007f]/u.test(sessionId)) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'sessionId must be a bounded non-empty identifier')
    if (typeof threadId !== 'string' || threadId.trim() === '' || threadId.length > 200 || /[\u0000-\u001f\u007f]/u.test(threadId)) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'threadId must be a bounded non-empty identifier')
    let context = null
    try { context = options.scopeForSession(Object.freeze({ sessionId })) } catch { context = null }
    const raw = context && typeof context.workspaceKey === 'string' ? context.workspaceKey : ''
    let workspaceKey = null; try { workspaceKey = raw.trim() ? normalizeWorkspaceKey(raw) : null } catch { workspaceKey = null }
    if (!workspaceKey || workspaceKey.length > 1024 || /[\u0000-\u001f\u007f]/u.test(workspaceKey)) throw fail('TASK_CONTINUITY_SCOPE_UNAVAILABLE', 'trusted host workspace is unavailable for this session')
    return Object.freeze({ sessionId, workspaceKey, threadId })
  }

  /** Explicit structured directive from the trusted user-facing host. Runtime supplies scope and timestamp.
   * requestId is optional and namespaced inside the authoritative scope: reuse it only to retry the same host operation. */
  async function recordDirective(input = {}) {
    assertOpen()
    if (!plain(input)) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'directive request must be a plain object')
    for (const key of Object.keys(input)) if (!['sessionId','directive','requestId'].includes(key)) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'recordDirective accepts only sessionId, structured directive and optional host requestId; scope/time/identity come from the trusted host')
    if (!hasOwn(input, 'directive') || !plain(input.directive)) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'explicit structured directive is required')
    const requestId = hasOwn(input, 'requestId') ? directiveRequestId(input.requestId) : null
    const scope = scopeFor(input.sessionId)
    const at = isoAt()
    if (requestId === null) return store.recordDirective({ ...scope, turnId: DIRECTIVE_TURN_PREFIX + randomUUID(), at, directive: input.directive }, { ttlMs })
    if (typeof store.getReceipt !== 'function') throw new TypeError('task continuity store does not expose durable receipt lookup required for requestId idempotency')
    const turnId = DIRECTIVE_TURN_PREFIX + requestId
    const recorded = async (occurredAt) => store.recordDirective({ ...scope, turnId, at: occurredAt, directive: input.directive }, { ttlMs })
    const prior = await store.getReceipt(scope, turnId)
    if (prior && prior.found) return recorded(prior.receipt.occurredAt)
    try { return await recorded(at) } catch (error) {
      // A concurrent first attempt may have committed the same host requestId at a different clock reading.
      // Re-read its immutable occurred_at, then let the reducer distinguish an exact retry from conflicting content.
      if (error && error.code === TASK_CONTINUITY_CODES.IDEMPOTENCY_CONFLICT) {
        const raced = await store.getReceipt(scope, turnId)
        if (raced && raced.found) return recorded(raced.receipt.occurredAt)
      }
      throw error
    }
  }

  /** Evidence must be minted by reduceContinuity's trusted createVerifiedEvidence after a real host check.
   * `at` is optional and only for a trusted host replaying an already-recorded deterministic fact with
   * its original timestamp; omitting it keeps the ordinary host-clock behavior unchanged. */
  async function recordVerifiedEvidence(input = {}) {
    assertOpen()
    if (!plain(input)) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'verified-evidence request must be a plain object')
    for (const key of Object.keys(input)) if (!['sessionId','turnId','evidence','at'].includes(key)) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'recordVerifiedEvidence accepts only sessionId, turnId, already-verified evidence and optional host replay time')
    if (typeof input.turnId !== 'string' || input.turnId.trim() === '' || input.turnId.length > 200) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'turnId must be a bounded non-empty string')
    const evidence = Array.isArray(input.evidence) ? input.evidence.slice() : [input.evidence]
    const scope = scopeFor(input.sessionId)
    const result = await store.ingestVerifiedTurn({ ...scope, turnId: input.turnId, at: input.at === undefined ? isoAt() : input.at, user: {}, evidence }, { ttlMs })
    return result
  }

  /** Read active host-verified task state for one trusted session. Terminal/expired/unknown scopes return status none. */
  async function project(sessionId, query = {}) {
    assertOpen()
    if (!plain(query)) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'projection query must be a plain object')
    for (const key of Object.keys(query)) if (!['now','threadId'].includes(key)) throw fail('TASK_CONTINUITY_BAD_REQUEST', 'projection query accepts only now and threadId')
    const scope = scopeFor(sessionId, query.threadId === undefined ? defaultThreadId : query.threadId)
    const now = query.now === undefined ? nowMs() : query.now
    return store.project({ ...scope, now, ttlMs })
  }

  /** Assembler provider: read-only, deterministic, bounded and fail-open to no material. Never schedules model work. */
  async function provider(ctx = {}) {
    const trace = { schemaVersion: 1, component: TASK_CONTINUITY_RUNTIME_VERSION, status: 'empty', reason: null, taskId: null, generation: null, tokens: null, textSha256: null }
    if (closed) { trace.reason = 'closed'; lastTrace = trace; return { provider: TASK_CONTINUITY_RUNTIME_VERSION, text: '', materials: [], trace } }
    try {
      const sessionId = ctx && typeof ctx.sessionId === 'string' ? ctx.sessionId : ''
      let workspaceKey = null; try { workspaceKey = ctx && typeof ctx.workspaceKey === 'string' ? normalizeWorkspaceKey(ctx.workspaceKey) : null } catch { workspaceKey = null }
      if (!sessionId || !workspaceKey) { trace.reason = 'scope-unavailable'; lastTrace = trace; return { provider: TASK_CONTINUITY_RUNTIME_VERSION, text: '', materials: [], trace } }
      const projection = await store.project({ sessionId, workspaceKey, threadId: defaultThreadId, now: nowMs(), ttlMs })
      if (!projection || projection.status !== 'active' || !projection.task) { trace.reason = projection && projection.reason || 'none'; lastTrace = trace; return { provider: TASK_CONTINUITY_RUNTIME_VERSION, text: '', materials: [], trace } }
      const body = renderContinuationProjection(projection); if (!body) { trace.reason = 'empty-render'; lastTrace = trace; return { provider: TASK_CONTINUITY_RUNTIME_VERSION, text: '', materials: [], trace } }
      const text = V14_TASK_CONTINUITY_HEADER + '\n' + body
      if (Array.from(text).length > maxProjectionChars) { trace.status = 'budget-excluded'; trace.reason = 'projection-too-long'; trace.taskId = projection.task.taskId; trace.generation = projection.task.generation; lastTrace = trace; return { provider: TASK_CONTINUITY_RUNTIME_VERSION, text: '', materials: [], trace } }
      const hash = sha256(text); const task = projection.task
      trace.status = 'selected'; trace.taskId = task.taskId; trace.generation = task.generation; trace.textSha256 = hash
      lastTrace = trace
      const evidenceIds = [...task.progress.verifiedSteps.flatMap((s) => s.evidenceIds || []), ...task.deliverables.flatMap((d) => d.evidenceIds || []), ...task.verifiedChecks.flatMap((c) => c.evidenceIds || [])].filter((v, i, a) => a.indexOf(v) === i)
      return {
        provider: TASK_CONTINUITY_RUNTIME_VERSION, text, trace,
        materials: [{
          materialId: 'v14-task-' + hash.slice(0, 20), slot: 'task_continuity', text, contentHash: hash,
          itemRefs: [{ itemId: task.taskId, itemKind: 'v14-verified-task-continuity', generation: task.generation, goalVersion: task.goalVersion, taskId: task.taskId, evidenceIds, verifiedOnly: true, instructionStatus: 'verified-task-data-not-new-instruction' }],
        }],
      }
    } catch (error) {
      trace.status = 'unavailable'; trace.reason = 'projection-failed'; trace.errorCode = String(error && error.code || 'TASK_CONTINUITY_PROJECTION_FAILED').slice(0, 120); lastTrace = trace
      return { provider: TASK_CONTINUITY_RUNTIME_VERSION, text: '', materials: [], trace }
    }
  }
  function close() {
    if (closePromise) return closePromise
    closed = true
    closePromise = Promise.resolve().then(() => store.close()).catch(() => ({ closed: true }))
    return closePromise
  }
  return Object.freeze({ version: TASK_CONTINUITY_RUNTIME_VERSION, ttlMs, threadId: defaultThreadId, maxProjectionChars, recordDirective, recordVerifiedEvidence, project, provider, getLastTrace: () => lastTrace, close })
}

export default Object.freeze({ createTaskContinuityRuntime, TASK_CONTINUITY_RUNTIME_VERSION, TASK_CONTINUITY_RUNTIME_DEFAULTS, V14_TASK_CONTINUITY_SOURCE_KIND, V14_TASK_CONTINUITY_HEADER })
