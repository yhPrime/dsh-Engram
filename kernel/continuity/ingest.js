/** M2 continuity ingest: the only write boundary that turns session observations into M2 events, claimed evidence and explicitly flushed semantic candidates. It never opens a write connection; all durable writes go through actor.m2. */
import crypto from 'node:crypto'
import { normalizeWorkspaceKey } from './bind.js'
import { openM2ReadIndex } from '../persistence/m2-read-index.js'
import { M2_CODES } from '../persistence/m2-common.js'
import { latestUserIntentOf, latestTurnOf } from '../passive-recall.js'

export const INGEST_VERSION = 'm2-ingest-v1'
export const DETERMINISTIC_FACT_KINDS = Object.freeze(['file_write','file_created','file_written','artifact_verified','file_hash','test_result','command_result','commit','lifecycle','verification','execution_result'])
const DETERMINISTIC = new Set(DETERMINISTIC_FACT_KINDS)
const SEMANTIC_FIELDS = Object.freeze(['goal','constraints','plan','done','decisions','deliverables','blockers','next_steps'])
const ARRAY_FIELDS = new Set(SEMANTIC_FIELDS.filter((x) => x !== 'goal'))
export const INGEST_CODES = Object.freeze({
  BAD_REQUEST: 'INGEST_BAD_REQUEST', NOT_READY: 'INGEST_NOT_READY', CLOSED: 'INGEST_JOURNAL_CLOSED', BUSY: 'INGEST_FLUSH_IN_PROGRESS', IDEMPOTENCY_CONFLICT: 'INGEST_IDEMPOTENCY_CONFLICT', NO_ACTIVE_BINDING: 'INGEST_NO_ACTIVE_BINDING', FACT_KIND: 'INGEST_FACT_NOT_DETERMINISTIC', SOURCE_DENIED: 'INGEST_SOURCE_NOT_TRUSTED', CLAIM_VERIFIED: 'INGEST_CLAIM_CANNOT_BE_VERIFIED', PROPOSAL_INVALID: 'INGEST_PROPOSAL_INVALID', AUTHORITY: 'INGEST_PROVIDER_AUTHORITY', PROVIDER: 'INGEST_PROVIDER_ERROR', EXHAUSTED: 'INGEST_RETRY_EXHAUSTED'
})
export const INGEST_FAILURE_EVENT_KIND = 'continuity_ingest_failure'
export const CONSERVATIVE_CONTINUATION_PHRASES = Object.freeze(['继续','接着','继续吧','接着吧','继续做','接着做','继续做吧','接着做吧','继续干','接着干','继续干吧','接着干吧','继续完成','接着完成','继续完成吧','接着完成吧','继续做完','把它做完','做完它','把它改完','改完它','继续写完','把它写完','写完它'])
export const CONSERVATIVE_NEGATION_PHRASES = Object.freeze(['不要继续','别继续','不用继续','停止','停下','不要再继续','先别继续','不要再做了','不用做了','别做了','先停下'])
/** Remove whitespace and Unicode punctuation/symbols only; never substring-match a broad natural-language phrase. */
export function normalizeContinuationPhrase(text) { return typeof text === 'string' ? text.replace(/[\s\p{P}\p{S}]+/gu, '').toLowerCase() : '' }
export function isExplicitContinuationPhrase(text) { const n = normalizeContinuationPhrase(text); return n !== '' && CONSERVATIVE_CONTINUATION_PHRASES.includes(n) }
export function isExplicitNegationPhrase(text) { const n = normalizeContinuationPhrase(text); return n !== '' && CONSERVATIVE_NEGATION_PHRASES.includes(n) }
/** Conservative deterministic adapter for unclassified real turns. Only finite exact phrases set generic continuation; new task/negation/correction facts always win. */
export function applyConservativeContinuation(text, facts = {}) {
  if (!plain(facts)) return facts
  const out = clone(facts)
  const blocked = out.newGoal === true || out.newTask === true || out.correction === true || out.negatesContinuation === true
  if (blocked || out.explicitThreadId != null || out.resumeToken != null || out.resumeFact != null) return out
  if (isExplicitNegationPhrase(text)) { if (out.negatesContinuation === undefined) out.negatesContinuation = true; return out }
  if (out.genericContinuation !== undefined) return out
  if (isExplicitContinuationPhrase(text)) out.genericContinuation = true
  return out
}
const TRUSTED_FACT_SOURCES = new Set(['tool','tool-result','adapter-verifier','verifier'])
function error(code, message, details) { const e = new Error(message); e.name = 'ContinuityIngestError'; e.code = code; if (details !== undefined) e.details = details; return e }
function sha(value) { return crypto.createHash('sha256').update(value).digest('hex') }
function plain(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null) }
/** Trusted host records (ReactLoopAgent/Session/message/event instances) are record-like, not plain objects. Only host observation extraction may use this permissive shape check; public inputs, facts and model proposals stay strict via plain(). */
function recordLike(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }
function nonempty(v, name) { if (typeof v !== 'string' || v.trim() === '') throw error(INGEST_CODES.BAD_REQUEST, name + ' must be a non-empty string'); return v.trim() }
function clone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)) }
function stable(v) { if (v === null || typeof v !== 'object') return JSON.stringify(v); if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']'; return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}' }
function same(a, b) { return stable(a) === stable(b) }
function itemRefs(item) { if (!plain(item)) return []; const raw = item.evidenceRefs ?? item.evidence_refs ?? item.evidenceRefIds ?? item.evidence_ref_ids ?? item.evidenceRef ?? item.evidence_ref; if (raw === undefined || raw === null) return []; const arr = Array.isArray(raw) ? raw : [raw]; return arr.map((v) => typeof v === 'string' ? v : plain(v) ? (v.evidenceId ?? v.id ?? null) : null).filter((v) => typeof v === 'string' && v.trim() !== '') }
function viewOf(raw) { const out = { goal: raw.goal ?? null }; for (const f of SEMANTIC_FIELDS) if (f !== 'goal') out[f] = Array.isArray(raw[f]) ? clone(raw[f]) : []; out.continuity = plain(raw.continuity) ? clone(raw.continuity) : {}; return out }
function appendUnique(base, incoming) { const out = Array.isArray(base) ? clone(base) : []; const seen = new Set(out.map(stable)); for (const item of incoming) { const k = stable(item); if (!seen.has(k)) { seen.add(k); out.push(clone(item)) } } return out }
function mergeProposal(baseRaw, proposal) {
  if (!plain(proposal)) throw error(INGEST_CODES.PROPOSAL_INVALID, 'candidateProvider must return a plain proposal object or null')
  const base = viewOf(baseRaw)
  const hasFull = ['view','content','fullView'].some((k) => Object.prototype.hasOwnProperty.call(proposal, k))
  let next = clone(base)
  let changedShape = false
  if (hasFull) {
    const full = proposal.view ?? proposal.content ?? proposal.fullView
    if (!plain(full)) throw error(INGEST_CODES.PROPOSAL_INVALID, 'provider full view must be a plain object')
    for (const f of SEMANTIC_FIELDS) if (full[f] !== undefined) { if (f === 'goal') { if (full.goal !== null && typeof full.goal !== 'string') throw error(INGEST_CODES.PROPOSAL_INVALID, 'view.goal must be a string or null'); next.goal = full.goal } else { if (!Array.isArray(full[f])) throw error(INGEST_CODES.PROPOSAL_INVALID, 'view.' + f + ' must be an array'); next[f] = clone(full[f]) } }
    if (full.continuity !== undefined) { if (!plain(full.continuity)) throw error(INGEST_CODES.PROPOSAL_INVALID, 'view.continuity must be a plain object'); next.continuity = clone(full.continuity) }
    changedShape = true
  } else {
    const delta = proposal.delta ?? proposal.patch ?? proposal
    if (!plain(delta)) throw error(INGEST_CODES.PROPOSAL_INVALID, 'provider delta must be a plain object')
    for (const f of SEMANTIC_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(delta, f)) continue
      changedShape = true
      const val = delta[f]
      if (f === 'goal') { if (val !== null && typeof val !== 'string') throw error(INGEST_CODES.PROPOSAL_INVALID, 'delta.goal must be a string or null'); next.goal = val }
      else if (Array.isArray(val)) next[f] = appendUnique(next[f], val)
      else if (plain(val)) {
        if (val.replace !== undefined) { if (!Array.isArray(val.replace)) throw error(INGEST_CODES.PROPOSAL_INVALID, 'delta.' + f + '.replace must be an array'); next[f] = clone(val.replace) }
        let out = next[f]
        if (val.remove !== undefined) { if (!Array.isArray(val.remove)) throw error(INGEST_CODES.PROPOSAL_INVALID, 'delta.' + f + '.remove must be an array'); out = out.filter((x) => !val.remove.some((y) => same(x, y))) }
        if (val.add !== undefined) { if (!Array.isArray(val.add)) throw error(INGEST_CODES.PROPOSAL_INVALID, 'delta.' + f + '.add must be an array'); out = appendUnique(out, val.add) }
        next[f] = out
      } else throw error(INGEST_CODES.PROPOSAL_INVALID, 'delta.' + f + ' must be an array or {add,remove,replace} object')
    }
    if (Object.prototype.hasOwnProperty.call(delta, 'continuity')) { if (!plain(delta.continuity)) throw error(INGEST_CODES.PROPOSAL_INVALID, 'delta.continuity must be a plain object'); next.continuity = { ...next.continuity, ...clone(delta.continuity) }; changedShape = true }
  }
  if (!changedShape) throw error(INGEST_CODES.PROPOSAL_INVALID, 'provider proposal has no semantic view/delta fields')
  return next
}
function candidateEvidenceRefs(proposal, view) {
  const raw = proposal.evidenceRefIds ?? proposal.evidenceRefs ?? proposal.evidence_refs ?? []
  if (!Array.isArray(raw)) throw error(INGEST_CODES.PROPOSAL_INVALID, 'proposal evidenceRefIds must be an array')
  const out = []; const seen = new Set()
  const add = (id) => { const v = typeof id === 'string' ? id.trim() : plain(id) ? String(id.evidenceId ?? id.id ?? '').trim() : ''; if (!v) throw error(INGEST_CODES.PROPOSAL_INVALID, 'proposal evidenceRefIds entries must be evidence ids'); if (!seen.has(v)) { seen.add(v); out.push(v) } }
  for (const id of raw) add(id)
  for (const field of ['done','deliverables']) for (const item of view[field]) for (const id of itemRefs(item)) add(id)
  return out
}

/** Resolve the shared M2 actor from an actor, assembler handle or openM2Runtime-like handle. Never opens a second write actor. */
export function resolveContinuityActor(handle) {
  if (!handle || typeof handle !== 'object') return null
  if (handle.m2 && typeof handle.request === 'function') return handle
  try { if (typeof handle.getRuntime === 'function') { const r = handle.getRuntime(); if (r && r.m2 && typeof r.request === 'function') return r } } catch { /* handle may not be opened yet */ }
  try { if (handle.runtime) { const r = typeof handle.runtime === 'function' ? handle.runtime() : handle.runtime; if (r && r.m2 && typeof r.request === 'function') return r } } catch { /* handle may not be opened yet */ }
  return null
}
function batchUserText(messages) {
  if (!Array.isArray(messages)) return ''
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index]; if (!recordLike(item) || item.role !== 'user') continue
    const source = recordLike(item.source) ? item.source : {}; if (typeof source.kind === 'string' && source.kind !== '' && source.kind !== 'user') continue
    let text = ''
    if (Array.isArray(item.content)) text = item.content.map((p) => typeof p === 'string' ? p : recordLike(p) && p.type === 'text' && typeof p.text === 'string' ? p.text : '').filter((p) => p !== '').join('\n')
    else if (typeof item.content === 'string') text = item.content
    else if (recordLike(item.message) && Array.isArray(item.message.content)) text = item.message.content.map((p) => recordLike(p) && p.type === 'text' && typeof p.text === 'string' ? p.text : '').filter((p) => p !== '').join('\n')
    // Preserve the exact user characters (leading/trailing whitespace is source evidence, not decoration). Only an empty reminder ignores surrounding whitespace.
    if (text.trim() !== '') return text
  }
  return ''
}
function lastUserEventSeq(session) {
  const nodes = session && session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : null
  if (!nodes || typeof session.eventAt !== 'function') return null
  for (let i = nodes.length - 1; i >= Math.max(0, nodes.length - 400); i -= 1) {
    let ev = null; try { ev = session.eventAt(nodes[i]) } catch { ev = null }
    if (!ev || typeof ev !== 'object') continue
    if (ev.type === 'user/message') { const data = recordLike(ev.data) ? ev.data : {}; const source = recordLike(data.source) ? data.source : {}; if (typeof source.kind === 'string' && source.kind !== '' && source.kind !== 'user') continue; return nodes[i] }
    if (ev.type === 'agent/inbox/spliced') return nodes[i]
  }
  return null
}
/** Collect raw cwd/key candidates in the same host shapes as assembler.rawWorkspaceOf, without legacy passive hashing. */
function rawWorkspaceCandidates(payload, ctx) {
  const out = []
  const push = (value) => { if (typeof value === 'string' && value.trim() !== '') out.push(value) }
  const obj = (value) => recordLike(value) ? value : {}
  const p = recordLike(payload) ? payload : {}
  const c = recordLike(ctx) ? ctx : {}
  // Explicit M2 workspaceKey inputs are already semantic keys or raw paths; canonicalize, never hash.
  push(p.workspaceKey); push(p.workspace_key); push(c.workspaceKey); push(c.workspace_key)
  const collect = (root) => {
    if (!recordLike(root)) return
    const agent = recordLike(root.agent) ? root.agent : null
    const agentSession = agent && recordLike(agent.session) ? agent.session : null
    const payloadSession = recordLike(root.session) ? root.session : null
    const s = agentSession || payloadSession || {}
    push(s.cwd); push(obj(s.header).cwd); push(obj(s.meta).cwd); push(obj(s.config).cwd); push(obj(s.workspace).cwd); push(s.workspaceCwd)
    push(root.cwd); push(root.workspaceCwd); push(typeof root.workspace === 'string' ? root.workspace : obj(root.workspace).cwd); push(obj(root.header).cwd)
    // Keep this precedence identical to assembler.rawWorkspaceOf: a payload.session meta/config/workspace
    // shape is not a host workspace source, and must not outrank agent.cwd when both are present.
    if (payloadSession) { push(payloadSession.cwd); push(obj(payloadSession.header).cwd) }
    if (agent) { push(agent.cwd); push(obj(agent.header).cwd); push(obj(agent.workspace).cwd); push(obj(agent.config).cwd); if (agent.session) { push(obj(agentSession.header).cwd); push(obj(agentSession.meta).cwd) } }
  }
  collect(p)
  collect(c)
  if (recordLike(ctx) && recordLike(ctx.payload)) collect(ctx.payload)
  return out
}
/** Pure extraction from a real agent/pre-step payload or a flat {sessionId,workspaceKey,text,...} observation. */
export function extractPreStepObservation(payload = {}, context = {}) {
  if (!recordLike(payload)) throw error(INGEST_CODES.BAD_REQUEST, 'pre-step payload must be a record-like object')
  const ctx = recordLike(context) ? context : {}
  const agent = recordLike(payload.agent) ? payload.agent : recordLike(ctx.agent) ? ctx.agent : null
  const session = (agent && recordLike(agent.session) ? agent.session : null) ?? (recordLike(payload.session) ? payload.session : null) ?? (recordLike(ctx.session) ? ctx.session : null)
  const sessionId = payload.sessionId ?? ctx.sessionId ?? (agent && typeof agent.id === 'string' ? agent.id : null) ?? (session && typeof session.id === 'string' ? session.id : null)
  if (typeof sessionId !== 'string' || sessionId.trim() === '') throw error(INGEST_CODES.BAD_REQUEST, 'pre-step payload has no agent.id/session.id')
  // M2 stores the semantic canonical workspace path (bind.normalizeWorkspaceKey), not the legacy passive ws_ hash.
  const rawWorkspace = rawWorkspaceCandidates(payload, ctx).map((value) => normalizeWorkspaceKey(value)).find((value) => value !== '') || ''
  const workspaceKey = rawWorkspace
  if (!workspaceKey) throw error(INGEST_CODES.BAD_REQUEST, 'pre-step payload has no workspace/cwd for continuity scope')
  const text = (typeof payload.text === 'string' && payload.text.trim() ? payload.text : '') || batchUserText(payload.messages) || batchUserText(ctx.messages) || latestUserIntentOf(session, { limit: 1 })
  if (typeof text !== 'string' || text.trim() === '') throw error(INGEST_CODES.BAD_REQUEST, 'pre-step payload has no real user message text')
  let explicitKey = payload.turnId ?? payload.turnKey ?? ctx.turnId ?? ctx.turnKey ?? payload.idempotencyKey ?? ctx.idempotencyKey ?? null
  const turn = payload.turn ?? ctx.turn ?? null
  const seq = lastUserEventSeq(session)
  let turnKey
  if (explicitKey !== null && explicitKey !== undefined && String(explicitKey).trim() !== '') turnKey = String(explicitKey)
  else if ((typeof turn === 'number' && Number.isFinite(turn)) || (typeof turn === 'string' && turn.trim() !== '')) turnKey = 'pre-step:' + String(turn)
  else if (seq !== null) turnKey = 'session-user-event:' + String(seq)
  else turnKey = 'raw-text:' + sha(text)
  let sourcePointer = payload.sourcePointer ?? ctx.sourcePointer ?? null
  if (sourcePointer === null) sourcePointer = { surface: 'agent/pre-step', turn: (typeof turn === 'number' || typeof turn === 'string') ? turn : latestTurnOf(session), sessionEventSeq: seq }
  const out = { sessionId: sessionId.trim(), workspaceKey, text, sourcePointer }
  if (payload.at !== undefined) out.at = payload.at; else if (ctx.at !== undefined) out.at = ctx.at
  if (seq !== null) out.sourceLogSeq = seq
  out.turnKey = turnKey
  for (const k of ['intent','classification','userIntent','currentUserFact','facts','userFact','resumeFact','title']) { if (payload[k] !== undefined) out[k] = payload[k]; else if (ctx[k] !== undefined) out[k] = ctx[k] }
  return out
}

export function createContinuityJournal(options = {}) {
  if (!plain(options)) throw error(INGEST_CODES.BAD_REQUEST, 'createContinuityJournal requires an options object')
  const supplied = options.actor ?? options.runtime
  const actor = resolveContinuityActor(supplied)
  if (!actor) throw error(INGEST_CODES.NOT_READY, 'createContinuityJournal requires an already-open shared M2 actor/runtime handle; it never opens a second write actor')
  const dataDir = nonempty(options.dataDir, 'dataDir')
  let provider = options.candidateProvider ?? null
  if (provider !== null && typeof provider !== 'function') throw error(INGEST_CODES.BAD_REQUEST, 'candidateProvider must be an async function or null')
  const defaultAttempts = options.maxAttempts ?? 3
  if (!Number.isInteger(defaultAttempts) || defaultAttempts < 1) throw error(INGEST_CODES.BAD_REQUEST, 'maxAttempts must be a positive integer')
  const ownsActor = options.ownsActor === true || options.closeActor === true
  const observeHooks = { intentOf: options.intentOf, factsOf: options.factsOf, resumeFactOf: options.resumeFactOf }
  const read = openM2ReadIndex(dataDir)
  let closed = false
  let closingPromise = null
  let activeFlush = null
  const queue = new Map()
  let queueToken = 0

  function assertOpen() { if (closed) throw error(INGEST_CODES.CLOSED, 'continuity journal is closed') }
  function snap(fn) { assertOpen(); return read.withSnapshot(fn) }
  function enqueue(threadId) { if (typeof threadId === 'string' && threadId.trim()) { const id = threadId.trim(); queue.delete(id); queue.set(id, ++queueToken) } }
  function pendingThreadIds() { return [...queue.keys()] }
  function setCandidateProvider(fn) { assertOpen(); if (fn !== null && typeof fn !== 'function') throw error(INGEST_CODES.BAD_REQUEST, 'candidateProvider must be a function or null'); provider = fn; return api }

  function normalizeEnvelope(input) {
    if (!plain(input)) throw error(INGEST_CODES.BAD_REQUEST, 'input must be a plain object')
    const sessionId = nonempty(input.sessionId ?? input.session_id, 'sessionId')
    const workspaceKey = normalizeWorkspaceKey(nonempty(input.workspaceKey ?? input.workspace_key, 'workspaceKey'))
    const text = input.text
    if (typeof text !== 'string' || text.trim() === '') throw error(INGEST_CODES.BAD_REQUEST, 'text must be a non-empty raw user string')
    // sourcePointer is optional audit attachment only; it is never part of turn identity.
    const idPart = input.turnId ?? input.turnKey ?? input.idempotencyKey ?? input.idempotency_key ?? null
    const turnKey = idPart === null ? 'generated:' + crypto.randomUUID() : typeof idPart === 'string' ? idPart : stable(idPart)
    if (!turnKey || turnKey === 'generated:' + '') throw error(INGEST_CODES.BAD_REQUEST, 'turnId/turnKey or an explicit idempotency key must be non-empty')
    const eventKey = 'ingest:user:' + sha(stable([sessionId, workspaceKey, turnKey]))
    const h = sha(eventKey)
    return { sessionId, workspaceKey, text, turnKey, eventKey, eventId: 'evt_ing_user_' + h.slice(0, 32), threadId: 'th_ing_' + h.slice(0, 28), idempotencyKey: eventKey, sourcePointer: input.sourcePointer, sourceLogSeq: input.sourceLogSeq ?? input.source_log_seq ?? (Number.isInteger(input.sourcePointer) && input.sourcePointer >= 0 ? input.sourcePointer : undefined), at: input.at, occurredAt: input.occurredAt, recordedAt: input.recordedAt, title: input.title }
  }
  function userPayload(env) { const p = { text: env.text, sessionId: env.sessionId, turnKey: env.turnKey }; if (env.sourcePointer !== undefined) p.sourcePointer = env.sourcePointer; return p }
  // Replay identity is the trusted turn tuple plus the original raw text. sourcePointer is optional audit attachment that host observation may discover later in the same turn; it must never turn that replay into a conflict.
  function sameUserTurnPayload(stored, env) {
    if (!plain(stored)) return false
    if (Object.keys(stored).some((k) => k !== 'text' && k !== 'sessionId' && k !== 'turnKey' && k !== 'sourcePointer')) return false
    return stored.text === env.text && stored.sessionId === env.sessionId && stored.turnKey === env.turnKey
  }
  function normalizeFacts(input, rawText) {
    let facts = input.currentUserFact ?? input.facts ?? input.userFact ?? {}
    if (!plain(facts)) throw error(INGEST_CODES.BAD_REQUEST, 'currentUserFact/facts must be a plain object')
    facts = clone(facts)
    const rawClass = input.intent ?? input.classification ?? input.userIntent ?? null
    if (rawClass !== null) {
      if (typeof rawClass !== 'string') throw error(INGEST_CODES.BAD_REQUEST, 'intent/classification must be a string')
      switch (rawClass.trim().toLowerCase()) {
        case 'new_task': case 'new-task': case 'new': facts.newTask = true; break
        case 'continue': case 'continuation': if (facts.explicitThreadId == null && facts.resumeToken == null) facts.genericContinuation = true; break
        case 'correction': case 'correct': facts.correction = true; break
        case 'ambiguous': case 'unknown': break
        default: throw error(INGEST_CODES.BAD_REQUEST, 'unknown intent/classification: ' + rawClass)
      }
    }
    if (rawClass === null) facts = applyConservativeContinuation(rawText, facts)
    const signal = facts.genericContinuation === true || facts.explicitThreadId != null || facts.resumeToken != null || facts.correction === true || facts.negatesContinuation === true || input.resumeFact != null || facts.resumeFact != null
    const explicitNew = facts.newGoal === true || facts.newTask === true
    const defaultNew = explicitNew || (rawClass === null && !signal)
    // A plain new user objective starts its own thread even when other sessions
    // have multiple open threads. Marking it as a new task for the pure binding
    // decision prevents unrelated open threads from turning it into candidates.
    if (defaultNew) facts.newTask = true
    return { facts, defaultNew, resumeFact: input.resumeFact ?? facts.resumeFact ?? null, classification: rawClass }
  }
  function nowFields(input) { const out = {}; for (const k of ['at']) if (input[k] !== undefined) out[k] = input[k]; return out }

  async function observeUserTurn(input = {}) {
    assertOpen(); const env = normalizeEnvelope(input); const normalized = normalizeFacts(input, env.text)
    const prior = snap((s) => s.ledger.getEvent(env.eventId))
    if (prior) {
      if (prior.kind !== 'user_message' || prior.source !== 'user' || prior.authority !== 'user' || prior.workspaceKey !== env.workspaceKey || !sameUserTurnPayload(prior.payload, env)) throw error(INGEST_CODES.IDEMPOTENCY_CONFLICT, 'turn identity was already used for a different or non-ingest event', { eventId: env.eventId })
      // A bound session's subsequent user turns live on its existing thread, not the deterministic new-thread id. Replay is keyed by the durable event identity; the stored event's actual thread is authoritative.
      // The durable event can exist before its initial revision was committed (separate actor transactions). Resume the idempotent creation sequence so a crash there cannot leave an empty, forever-unbound thread.
      const initialThread = prior.threadId === env.threadId ? snap((s) => s.ledger.getThread(prior.threadId)) : null
      if (prior.threadId === env.threadId && (!initialThread || !(initialThread.revisionNo > 0) || !initialThread.currentRevisionId)) {
        const completed = await createNewThread(env, input)
        return { action: 'replay', idempotent: true, healedPartialInitialThread: true, threadId: env.threadId, event: completed.event, revision: completed.revision, binding: completed.binding, bindingDecision: completed.decision, decisionId: completed.decisionId, boundElsewhere: completed.action === 'unbound-new-thread', ruleVersion: INGEST_VERSION }
      }
      const active = snap((s) => s.ledger.getActiveBinding({ sessionId: env.sessionId, workspaceKey: env.workspaceKey }))
      if (active && active.threadId === prior.threadId) return { action: 'replay', idempotent: true, threadId: prior.threadId, event: prior, binding: active, ruleVersion: INGEST_VERSION }
      const anyDecision = snap((s) => s.ledger.listBindingDecisions({ sessionId: env.sessionId, workspaceKey: env.workspaceKey }).some((d) => d.threadId === prior.threadId))
      if (!active && !anyDecision) {
        // Crash healing: thread/event/revision committed, but initial explicit bind never ran.
        const healed = await actor.m2.applyBinding({ sessionId: env.sessionId, workspaceKey: env.workspaceKey, currentUserFact: { explicitThreadId: prior.threadId }, at: input.at, basis: { via: INGEST_VERSION, turnKey: env.turnKey, healedInitialBind: true } })
        return { action: 'replay', idempotent: true, threadId: prior.threadId, event: prior, binding: healed.binding, bindingDecision: healed.decision, healedInitialBind: true, ruleVersion: INGEST_VERSION }
      }
      return { action: 'replay', idempotent: true, threadId: prior.threadId, event: prior, binding: active, boundElsewhere: !!active && active.threadId !== prior.threadId, ruleVersion: INGEST_VERSION }
    }
    const bindingInput = { sessionId: env.sessionId, workspaceKey: env.workspaceKey, currentUserFact: normalized.facts, resumeFact: normalized.resumeFact, ...(input.at !== undefined ? { at: input.at } : {}), basis: { via: INGEST_VERSION, turnKey: env.turnKey, sourcePointer: env.sourcePointer } }
    const applied = await actor.m2.applyBinding(bindingInput)
    const action = applied.decision.action
    if (action === 'candidates' || action === 'none') {
      if (action === 'none' && normalized.defaultNew) return createNewThread(env, input)
      return { action, idempotent: false, candidates: applied.decision.candidates ?? [], threadId: null, decision: applied.decision, decisionId: applied.decisionId, binding: null, ruleVersion: INGEST_VERSION }
    }
    const threadId = applied.binding?.threadId ?? applied.decision.threadId
    if (!threadId) throw error(INGEST_CODES.BAD_REQUEST, 'binding result has no target thread')
    const appended = await appendUserEvent(env, threadId, input)
    if (!appended.idempotent) enqueue(threadId)
    return { action, idempotent: !!appended.idempotent, threadId, candidates: [], event: appended.event, binding: applied.binding, decision: applied.decision, decisionId: applied.decisionId, ruleId: applied.decision.ruleId, ruleVersion: INGEST_VERSION }
  }

  async function appendUserEvent(env, threadId, input, eventKind = 'user_message') {
    // Crash recovery may replay after the host surface became available. Reuse the durable event's first payload (and its first audit pointer/log seq) so the idempotent backend request stays byte-for-byte the same and history is never rewritten.
    const existing = snap((s) => s.ledger.getEvent(env.eventId))
    if (existing && (existing.kind !== eventKind || existing.source !== 'user' || existing.authority !== 'user' || existing.threadId !== threadId || existing.workspaceKey !== env.workspaceKey || !sameUserTurnPayload(existing.payload, env))) throw error(INGEST_CODES.IDEMPOTENCY_CONFLICT, 'turn identity was already used for a different or non-ingest event', { eventId: env.eventId })
    const record = { eventId: env.eventId, threadId, kind: eventKind, source: 'user', authority: 'user', payload: existing ? existing.payload : userPayload(env), idempotencyKey: env.idempotencyKey }
    if (existing) { if (existing.sourceLogSeq !== undefined && existing.sourceLogSeq !== null) record.sourceLogSeq = existing.sourceLogSeq } else if (env.sourceLogSeq !== undefined) record.sourceLogSeq = env.sourceLogSeq
    if (!existing) for (const k of ['at','occurredAt','recordedAt']) if (env[k] !== undefined) record[k] = env[k]
    const res = await actor.m2.appendEvent(record)
    if (res.event.kind !== eventKind || res.event.threadId !== threadId || res.event.workspaceKey !== env.workspaceKey || res.event.source !== 'user' || res.event.authority !== 'user' || !same(res.event.payload, record.payload)) throw error(INGEST_CODES.IDEMPOTENCY_CONFLICT, 'existing event does not match this raw user turn')
    if (existing && (res.event.eventId !== existing.eventId || res.event.payloadHash !== existing.payloadHash || res.event.sourceLogSeq !== existing.sourceLogSeq || res.event.recordedAt !== existing.recordedAt)) throw error(INGEST_CODES.IDEMPOTENCY_CONFLICT, 'existing user turn audit history was changed during replay', { eventId: env.eventId })
    return res
  }
  async function createNewThread(env, input) {
    const initial = viewOf({ goal: env.text, constraints: [], plan: [], done: [], decisions: [], deliverables: [], blockers: [], next_steps: [], continuity: plain(input.initialContinuity) ? clone(input.initialContinuity) : {} })
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 160) : env.text.trim().slice(0, 120)
    if (input.title !== undefined && typeof input.title !== 'string') throw error(INGEST_CODES.BAD_REQUEST, 'title must be a string')
    const base = { threadId: env.threadId, workspaceKey: env.workspaceKey, title, at: input.at }
    const created = await actor.m2.createThread({ threadId: env.threadId, workspaceKey: env.workspaceKey, title, origin: 'user', authority: 'user', ...(input.at !== undefined ? { at: input.at } : {}) })
    const appended = await appendUserEvent(env, env.threadId, input)
    const revisionKey = 'ingest:rev:' + sha(env.eventKey + '|initial')
    const proposed = await actor.m2.proposeRevision(env.threadId, { view: initial, origin: 'user', authority: 'user', idempotencyKey: revisionKey, sourceEventIds: [env.eventId], baseRevisionId: null, ...(input.at !== undefined ? { at: input.at } : {}) })
    const committed = await actor.m2.commitRevision(proposed.candidate.candidateId, input.at !== undefined ? { at: input.at } : {})
    const activeBefore = snap((s) => s.ledger.getActiveBinding({ sessionId: env.sessionId, workspaceKey: env.workspaceKey }))
    let bound = null
    if (!activeBefore) {
      bound = await actor.m2.applyBinding({ sessionId: env.sessionId, workspaceKey: env.workspaceKey, currentUserFact: { explicitThreadId: env.threadId }, ...(input.at !== undefined ? { at: input.at } : {}), basis: { via: INGEST_VERSION, turnKey: env.turnKey, newTaskThread: env.threadId, explicitThreadIdFromIngest: true } })
    }
    if (!appended.idempotent || !committed.idempotent || !created.idempotent) enqueue(env.threadId)
    return { action: activeBefore && activeBefore.threadId !== env.threadId ? 'unbound-new-thread' : 'bind', idempotent: !!appended.idempotent && !!committed.idempotent && !!created.idempotent, threadId: env.threadId, candidates: [], event: appended.event, revision: committed.revision, createdThread: !created.idempotent, binding: bound ? bound.binding : activeBefore, decision: bound?.decision, decisionId: bound?.decisionId, ruleId: bound?.decision?.ruleId, ruleVersion: INGEST_VERSION }
  }

  async function openNewThread(input = {}) {
    assertOpen(); const env = normalizeEnvelope(input)
    const prior = snap((s) => s.ledger.getEvent(env.eventId))
    if (prior) {
      if (prior.kind !== 'user_message' || prior.source !== 'user' || prior.authority !== 'user' || prior.workspaceKey !== env.workspaceKey || prior.threadId !== env.threadId || !sameUserTurnPayload(prior.payload, env)) throw error(INGEST_CODES.IDEMPOTENCY_CONFLICT, 'turn identity was already used for a different or non-ingest event', { eventId: env.eventId })
      // Same restartable creation boundary as observeUserTurn: an empty thread (crash after createThread or appendEvent) must be completed before explicit selection can make it resumable.
      const initialThread = snap((s) => s.ledger.getThread(prior.threadId))
      const completed = initialThread && initialThread.revisionNo > 0 && initialThread.currentRevisionId ? null : await createNewThreadWithoutBind(env, input)
      const active = snap((s) => s.ledger.getActiveBinding({ sessionId: env.sessionId, workspaceKey: env.workspaceKey }))
      const anyBinding = snap((s) => s.ledger.listBindings({ threadId: prior.threadId }).length > 0)
      if (active?.threadId === prior.threadId || anyBinding) return { action: 'replay', idempotent: true, explicitOpen: true, threadId: prior.threadId, event: completed?.event ?? prior, revision: completed?.revision, binding: active, boundElsewhere: !!active && active.threadId !== prior.threadId, ruleVersion: INGEST_VERSION }
      const healed = await actor.m2.selectBinding({ sessionId: env.sessionId, workspaceKey: env.workspaceKey, selectedThreadId: prior.threadId, currentUserFact: { explicitThreadId: prior.threadId }, ...(input.at !== undefined ? { at: input.at } : {}), basis: { via: INGEST_VERSION, turnKey: env.turnKey, healedInitialExplicitOpen: true } })
      if (completed) enqueue(prior.threadId)
      return { action: 'replay', idempotent: true, explicitOpen: true, healedPartialInitialThread: !!completed, threadId: prior.threadId, event: completed?.event ?? prior, revision: completed?.revision, binding: healed.binding, decision: healed.decision, healedInitialBind: true, ruleVersion: INGEST_VERSION }
    }
    const wasThread = snap((s) => s.ledger.getThread(env.threadId))
    const wasSince = wasThread && wasThread.revisionNo > 0 && wasThread.currentRevisionId ? snap((s) => s.ledger.getWorkView(env.threadId)) : null
    const view = wasSince ?? await createNewThreadWithoutBind(env, input)
    const selected = await actor.m2.selectBinding({ sessionId: env.sessionId, workspaceKey: env.workspaceKey, selectedThreadId: env.threadId, currentUserFact: { explicitThreadId: env.threadId }, ...(input.at !== undefined ? { at: input.at } : {}), basis: { via: INGEST_VERSION, turnKey: env.turnKey, explicitNewThread: env.threadId, sourcePointer: env.sourcePointer } })
    if (!wasSince) enqueue(env.threadId)
    return { action: 'bind', explicitOpen: true, idempotent: !!view.idempotent, threadId: env.threadId, event: view.event, revision: view.revision, createdThread: !view.idempotent, binding: selected.binding, releasedBinding: selected.releasedBinding, decision: selected.decision, decisionId: selected.decisionId, ruleId: selected.decision.ruleId, ruleVersion: INGEST_VERSION }
  }
  async function createNewThreadWithoutBind(env, input) {
    const initial = viewOf({ goal: env.text, constraints: [], plan: [], done: [], decisions: [], deliverables: [], blockers: [], next_steps: [], continuity: plain(input.initialContinuity) ? clone(input.initialContinuity) : {} })
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 160) : env.text.trim().slice(0, 120)
    if (input.title !== undefined && typeof input.title !== 'string') throw error(INGEST_CODES.BAD_REQUEST, 'title must be a string')
    const created = await actor.m2.createThread({ threadId: env.threadId, workspaceKey: env.workspaceKey, title, origin: 'user', authority: 'user', ...(input.at !== undefined ? { at: input.at } : {}) })
    const appended = await appendUserEvent(env, env.threadId, input)
    const proposed = await actor.m2.proposeRevision(env.threadId, { view: initial, origin: 'user', authority: 'user', idempotencyKey: 'ingest:rev:' + sha(env.eventKey + '|initial'), sourceEventIds: [env.eventId], baseRevisionId: null, ...(input.at !== undefined ? { at: input.at } : {}) })
    const committed = await actor.m2.commitRevision(proposed.candidate.candidateId, input.at !== undefined ? { at: input.at } : {})
    return { event: appended.event, revision: committed.revision, idempotent: !!appended.idempotent && !!committed.idempotent && !!created.idempotent }
  }

  function targetThread(input, requireForWrite = true) {
    if (!plain(input)) throw error(INGEST_CODES.BAD_REQUEST, 'input must be a plain object')
    if (input.threadId != null || input.thread_id != null) return nonempty(input.threadId ?? input.thread_id, 'threadId')
    const sessionId = nonempty(input.sessionId ?? input.session_id, 'sessionId (or threadId)')
    const workspaceKey = normalizeWorkspaceKey(nonempty(input.workspaceKey ?? input.workspace_key, 'workspaceKey'))
    const active = snap((s) => s.ledger.getActiveBinding({ sessionId, workspaceKey }))
    if (!active) { if (requireForWrite) throw error(INGEST_CODES.NO_ACTIVE_BINDING, 'no active binding for session/workspace; provide threadId or observeUserTurn first'); return null }
    return active.threadId
  }

  async function recordEvidence(input = {}) {
    assertOpen(); const threadId = targetThread(input); const kind = nonempty(input.kind ?? 'observation', 'kind'); const locator = nonempty(input.locator, 'locator'); const sourceEventId = nonempty(input.sourceEventId ?? input.source_event_id, 'sourceEventId')
    let verification = input.verification ?? 'claimed'; if (!['verified','claimed','failed','unknown'].includes(verification)) throw error(INGEST_CODES.BAD_REQUEST, 'verification must be verified, claimed, failed or unknown')
    const evidenceId = input.evidenceId ? nonempty(input.evidenceId, 'evidenceId') : input.idempotencyKey ? 'ev_ing_' + sha(stable([threadId, input.idempotencyKey])).slice(0, 32) : undefined
    const record = { threadId, kind, sourceEventId, locator, verification }
    for (const [to, from] of [['contentHash','contentHash'],['verifiedByEventId','verifiedByEventId'],['supersedesEvidenceId','supersedesEvidenceId'],['at','at']]) if (input[from] !== undefined) record[to] = input[from]
    if (evidenceId) record.evidenceId = evidenceId
    const added = await actor.m2.addEvidence(record)
    if (!added.idempotent) enqueue(threadId)
    return { action: 'evidence', idempotent: !!added.idempotent, threadId, evidence: added.evidence, ruleVersion: INGEST_VERSION }
  }

  async function observeVerifiedFact(input = {}) {
    assertOpen(); if (!plain(input)) throw error(INGEST_CODES.BAD_REQUEST, 'input must be a plain object')
    const threadId = targetThread(input); const kind = nonempty(input.kind, 'kind')
    if (!DETERMINISTIC.has(kind)) throw error(INGEST_CODES.FACT_KIND, 'only deterministic tool/fact kinds can be verified; assistant claims, hook success and user text are not verifiable facts', { kind })
    const source = input.source ?? 'tool-result'
    if (!TRUSTED_FACT_SOURCES.has(source)) throw error(INGEST_CODES.SOURCE_DENIED, 'only a tool/verifier adapter result may enter observeVerifiedFact', { source })
    if (input.authority !== undefined && input.authority !== 'deterministic') throw error(INGEST_CODES.SOURCE_DENIED, 'verified facts require deterministic authority')
    const payload = input.payload ?? input.result
    if (!plain(payload)) throw error(INGEST_CODES.BAD_REQUEST, 'verified fact payload/result must be a plain object produced by the tool adapter')
    try { JSON.stringify(payload) } catch { throw error(INGEST_CODES.BAD_REQUEST, 'verified fact payload must be JSON-serializable') }
    const locator = nonempty(input.locator, 'locator')
    const evidenceKind = input.evidenceKind ?? input.evidence_kind ?? kind
    const key = input.idempotencyKey ?? input.idempotency_key ?? input.factId ?? null
    const h = key === null ? crypto.randomUUID().replaceAll('-', '') : sha(stable([threadId, String(key)])).slice(0, 32)
    const eventId = 'evt_ing_fact_' + h
    const evidenceId = input.evidenceId ? nonempty(input.evidenceId, 'evidenceId') : 'ev_ing_fact_' + h
    const eventInput = { eventId, idempotencyKey: 'ingest:fact:' + h, threadId, kind, source, authority: 'deterministic', payload: clone(payload), ...(input.at !== undefined ? { at: input.at } : {}) }
    if (input.sourceLogSeq !== undefined) eventInput.sourceLogSeq = input.sourceLogSeq
    const appended = await actor.m2.appendEvent(eventInput)
    const evInput = { evidenceId, threadId, kind: evidenceKind, sourceEventId: eventId, locator, verification: 'verified', verifiedByEventId: eventId, ...(input.at !== undefined ? { at: input.at } : {}) }
    if (input.contentHash !== undefined) evInput.contentHash = input.contentHash
    const added = await actor.m2.addEvidence(evInput)
    const changed = !appended.idempotent || !added.idempotent
    if (changed) enqueue(threadId)
    return { action: 'verified-fact', idempotent: !!appended.idempotent && !!added.idempotent, threadId, event: appended.event, evidence: added.evidence, ruleVersion: INGEST_VERSION }
  }

  async function recordAssistantClaim(input = {}) {
    assertOpen(); if (!plain(input)) throw error(INGEST_CODES.BAD_REQUEST, 'input must be a plain object')
    if (input.verification === 'verified' || input.verified === true || input.authority === 'deterministic' || input.verified === 'true') throw error(INGEST_CODES.CLAIM_VERIFIED, 'an assistant message or hook output is claimed trace only and can never enter as verified')
    const threadId = targetThread(input); const text = input.text
    if (typeof text !== 'string' || text.trim() === '') throw error(INGEST_CODES.BAD_REQUEST, 'assistant claim text must be a non-empty string')
    const key = input.idempotencyKey ?? input.idempotency_key ?? input.claimId ?? null
    const h = key === null ? crypto.randomUUID().replaceAll('-', '') : sha(stable([threadId, String(key)])).slice(0, 32)
    const eventId = 'evt_ing_claim_' + h
    const locator = input.locator ? nonempty(input.locator, 'locator') : 'assistant:' + eventId
    const eventInput = { eventId, ...(key === null ? {} : { idempotencyKey: 'ingest:claim:' + h }), threadId, kind: 'assistant_message', source: 'assistant', authority: 'assistant', payload: { text, role: 'assistant' }, ...(input.at !== undefined ? { at: input.at } : {}) }
    const appended = await actor.m2.appendEvent(eventInput)
    const added = await actor.m2.addEvidence({ evidenceId: 'ev_ing_claim_' + h, threadId, kind: input.evidenceKind ?? 'assistant.claim', sourceEventId: eventId, locator, verification: 'claimed', ...(input.at !== undefined ? { at: input.at } : {}) })
    const changed = !appended.idempotent || !added.idempotent
    if (changed) enqueue(threadId)
    return { action: 'assistant-claim', idempotent: !!appended.idempotent && !!added.idempotent, threadId, event: appended.event, evidence: added.evidence, verification: 'claimed', ruleVersion: INGEST_VERSION }
  }

  async function auditFailure(threadId, info) { try { const r = await actor.m2.appendEvent({ threadId, kind: INGEST_FAILURE_EVENT_KIND, source: 'continuity-journal', authority: 'system', payload: { ...info, via: INGEST_VERSION } }); return r.event.eventId } catch (e) { return { errorCode: e.code ?? e.name, message: String(e.message ?? e).slice(0, 300) } } }
  function errInfo(stage, e) { return { stage, code: typeof e?.code === 'string' ? e.code : 'INGEST_ERROR', message: String(e?.message ?? e).slice(0, 1000), reason: e?.details?.reason ?? null } }
  async function rejectSafely(candidateId, reason) { try { await actor.m2.rejectCandidate(candidateId, { reason }) ; return null } catch (e) { return errInfo('reject-candidate', e) } }

  async function processThread(threadId, maxAttempts) {
    const attempts = []
    let last = null
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const ctx = snap((s) => { const raw = s.ledger.getWorkView(threadId); return { raw: clone(raw), evidence: clone(s.ledger.listEvidence(threadId)), events: clone(s.ledger.listEvents(threadId)) } })
      if (!ctx.raw) { last = { status: 'not-found', threadId, attempts }; break }
      if (ctx.raw.status !== 'open') { last = { status: 'archived', threadId, attempts }; break }
      const raw = ctx.raw; const semantic = viewOf(raw); const baseRevisionId = raw.revision_id ?? null; const baseAsOfSeq = raw.as_of_seq
      let proposal
      try { proposal = await provider({ threadId, workspaceKey: raw.workspace_key, view: clone(semantic), rawView: clone(raw), revisionId: baseRevisionId, revisionNo: raw.revision_no, asOfSeq: baseAsOfSeq, events: ctx.events, evidence: ctx.evidence, attempt, version: INGEST_VERSION }) }
      catch (e) { const info = { ...errInfo('provider', e), attempt, providerError: true }; const auditEventId = await auditFailure(threadId, info); attempts.push({ attempt, stage: 'provider', error: info, auditEventId }); last = { status: 'provider-error', threadId, attempts }; if (attempt < maxAttempts) continue; break }
      if (proposal === null || proposal === undefined) { last = { status: 'idle', threadId, attempts, revisionId: baseRevisionId, revisionNo: raw.revision_no }; break }
      let candidateId = null
      try {
        if (!plain(proposal)) throw error(INGEST_CODES.PROPOSAL_INVALID, 'candidateProvider must return a plain proposal object or null')
        if (proposal.baseRevisionId !== undefined && proposal.baseRevisionId !== baseRevisionId) throw error(INGEST_CODES.PROPOSAL_INVALID, 'proposal baseRevisionId must equal the revision supplied to the provider')
        if (proposal.baseAsOfSeq !== undefined && proposal.baseAsOfSeq !== baseAsOfSeq) throw error(INGEST_CODES.PROPOSAL_INVALID, 'proposal baseAsOfSeq must equal the watermark supplied to the provider')
        const origin = proposal.origin ?? 'agent'; const authority = proposal.authority ?? 'assistant'
        if (authority !== 'assistant') throw error(INGEST_CODES.AUTHORITY, 'semantic providers may only propose assistant-authority candidates; user text and user corrections are ingested only from authoritative observations', { origin, authority })
        if (origin !== 'agent' && origin !== 'user_correction') throw error(INGEST_CODES.AUTHORITY, 'semantic providers may only use agent origin (or the backend will reject a mislabelled correction)', { origin, authority })
        const content = mergeProposal(semantic, proposal); const evidenceRefIds = candidateEvidenceRefs(proposal, content)
        // Traceability comes from durable thread events/evidence, never model-asserted ids. Both sides of evidence and every real observed event are provenance for a revision based on this snapshot.
        const sourceEventIds = [...new Set([...ctx.events.map((e) => e.eventId), ...ctx.evidence.flatMap((e) => [e.sourceEventId, e.verifiedByEventId]), ...evidenceRefIds.flatMap((id) => { const e = ctx.evidence.find((x) => x.evidenceId === id); return e ? [e.sourceEventId, e.verifiedByEventId] : [] })] )].filter((id) => typeof id === 'string' && id !== '').sort()
        const proposed = await actor.m2.proposeRevision(threadId, { view: content, evidenceRefIds, sourceEventIds, origin, authority, baseRevisionId, baseAsOfSeq, ...(typeof proposal.idempotencyKey === 'string' ? { idempotencyKey: proposal.idempotencyKey } : {}), ...(proposal.at !== undefined ? { at: proposal.at } : {}) })
        candidateId = proposed.candidate.candidateId
        const committed = await actor.m2.commitRevision(candidateId, proposal.at !== undefined ? { at: proposal.at } : {})
        last = { status: committed.idempotent ? 'already-committed' : 'committed', threadId, revision: committed.revision, candidate: committed.candidate, change: committed.change, candidateRejected: false, proposalReason: typeof proposal.reason === 'string' ? proposal.reason : null, attempts }
        break
      } catch (e) {
        const info = errInfo(candidateId ? 'commit/propose' : 'validate/propose', e)
        if (candidateId) { const rejection = await rejectSafely(candidateId, info.code + (info.reason ? ':' + info.reason : '')); if (rejection) info.rejectError = rejection }
        const stale = e?.code === M2_CODES.CANDIDATE_STALE
        const noChange = e?.code === M2_CODES.CONFLICT && (e?.details?.reason === 'no-semantic-change' || /no semantic change/.test(String(e?.message)))
        const infoRecord = { ...info, attempt, candidateId, providerRetry: stale, noSemanticChange: noChange, proposalReason: typeof proposal.reason === 'string' ? proposal.reason : null }
        const auditEventId = await auditFailure(threadId, infoRecord)
        attempts.push({ attempt, stage: info.stage, error: info, candidateId, candidateRejected: !!candidateId, auditEventId, stale, noChange })
        last = { status: noChange ? 'no-change' : stale ? 'stale' : 'rejected', threadId, candidateId, candidateRejected: !!candidateId, error: info, noChange, attempts }
        if (stale && attempt < maxAttempts) continue
        break
      }
    }
    return last
  }

  async function processFlush(options, onlyIds) {
    if (!provider) return { ok: true, status: 'no-provider', processed: 0, committed: [], failures: [], results: [], remaining: [...queue.keys()], ruleVersion: INGEST_VERSION }
    const maxAttempts = options.maxAttempts ?? defaultAttempts
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw error(INGEST_CODES.BAD_REQUEST, 'maxAttempts must be a positive integer')
    const failures = []; const committed = []; const results = []; let processed = 0
    for (const threadId of onlyIds) {
      if (closed) break
      const token = queue.get(threadId)
      let result
      try { result = await processThread(threadId, maxAttempts) } catch (e) { result = { status: 'internal-error', threadId, error: errInfo('flush', e), attempts: [] } }
      results.push(result); processed++
      if (result.status === 'committed' || result.status === 'already-committed') committed.push(result)
      for (const a of result.attempts ?? []) if (a.error || a.stale || a.noChange) failures.push({ threadId, ...a })
      if (result.status === 'provider-error' || result.status === 'rejected' || result.status === 'internal-error') failures.push({ threadId, terminal: true, status: result.status, error: result.error ?? null })
      if (token !== undefined && queue.get(threadId) === token) queue.delete(threadId)
    }
    const failedTerminal = results.some((x) => ['provider-error', 'rejected', 'internal-error', 'not-found'].includes(x.status))
    return { ok: !failedTerminal, processed, committed, failures, results, remaining: [...queue.keys()], ruleVersion: INGEST_VERSION }
  }

  function flush(options = {}) {
    assertOpen(); if (!plain(options)) throw error(INGEST_CODES.BAD_REQUEST, 'flush options must be a plain object')
    if (activeFlush) throw error(INGEST_CODES.BUSY, 'a flush is already running; awaits are explicit and never started in the background')
    let ids
    if (options.threadId !== undefined) { const id = nonempty(options.threadId, 'threadId'); ids = [id] }
    else if (options.threadIds !== undefined) { if (!Array.isArray(options.threadIds)) throw error(INGEST_CODES.BAD_REQUEST, 'threadIds must be an array'); ids = [...new Set(options.threadIds.map((x) => nonempty(x, 'threadId')))] }
    else ids = [...queue.keys()]
    if (ids.length === 0) return Promise.resolve({ ok: true, status: 'idle', processed: 0, committed: [], failures: [], results: [], remaining: [...queue.keys()], ruleVersion: INGEST_VERSION })
    const run = processFlush(options, ids)
    activeFlush = run
    run.finally(() => { if (activeFlush === run) activeFlush = null }).catch(() => {})
    return run
  }

  async function observePreStep(payload = {}, context = {}, hookOverride = null) {
    assertOpen(); const extracted = extractPreStepObservation(payload, context); const merged = { ...extracted }; const hooks = hookOverride && plain(hookOverride) ? hookOverride : observeHooks
    if (typeof hooks.intentOf === 'function') { const value = await hooks.intentOf(payload, context, extracted); if (value !== undefined) merged.intent = value }
    if (typeof hooks.factsOf === 'function') { const value = await hooks.factsOf(payload, context, extracted); if (value !== undefined) merged.currentUserFact = value }
    if (typeof hooks.resumeFactOf === 'function') { const value = await hooks.resumeFactOf(payload, context, extracted); if (value !== undefined) merged.resumeFact = value }
    if (plain(context.overrides)) Object.assign(merged, context.overrides)
    return observeUserTurn(merged)
  }

  async function close(closeOptions = {}) {
    if (closed) return closingPromise
    closed = true
    queue.clear()
    closingPromise = (async () => {
      if (activeFlush) { try { await activeFlush } catch { /* flush errors are returned to its caller */ } }
      try { read.close() } catch { /* ignore */ }
      if (closeOptions.closeActor === true || ownsActor) { try { await actor.close() } catch { /* ignore */ } }
    })()
    return closingPromise
  }

  const api = { version: INGEST_VERSION, observeUserTurn, observePreStep, openNewThread, recordEvidence, observeVerifiedFact, recordAssistantClaim, flush, close, enqueue, pendingThreadIds, setCandidateProvider, get candidateProvider() { return provider }, get closed() { return closed } }
  api.observe = observePreStep
  return api
}

/** Directly usable as assembler options.observe(payload, context) for the shared journal. Never opens a writer or waits on a model. */
export function createContinuityObserveHook(journal, options = {}) {
  if (!journal || typeof journal.observePreStep !== 'function') throw error(INGEST_CODES.BAD_REQUEST, 'createContinuityObserveHook requires a continuity journal')
  const hooks = plain(options) ? options : {}
  const observe = (payload = {}, context = {}) => journal.observePreStep(payload, context, hooks)
  observe.observe = observe
  return observe
}

export default createContinuityJournal
