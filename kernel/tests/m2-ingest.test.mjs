import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { openM2Runtime } from '../persistence/m2-runtime.js'
import { openM2ReadIndex } from '../persistence/m2-read-index.js'
import { createContinuityJournal, createContinuityObserveHook, extractPreStepObservation, isExplicitContinuationPhrase, isExplicitNegationPhrase, applyConservativeContinuation, INGEST_CODES, INGEST_FAILURE_EVENT_KIND, DETERMINISTIC_FACT_KINDS } from '../continuity/ingest.js'
import { createContinuityAssembler, getContinuityAssemblyTrace } from '../continuity/assembler.js'
import { normalizeWorkspaceKey } from '../continuity/bind.js'

const T0 = '2026-12-19T02:00:00.000Z'
const WS = 'C:/Work/Ingest'
const SID = 'sess-ingest'
function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m2-ingest-')) }
function makeM1Dir(dir) {
  const db = openWriterConnection(primaryDbPath(dir))
  migrateDatabase(db, { appliedBy: 'm2-ingest-test', now: () => Date.parse(T0) }); db.close()
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'ingest-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 })
}
async function openEnv(t, journalOptions = {}) {
  const dir = tempDir(); makeM1Dir(dir)
  let actor = await openM2Runtime({ dataDir: dir, actor: 'm2-ingest-test', actorId: 'm2-ingest:pid' })
  let journal = createContinuityJournal({ actor, dataDir: dir, ...journalOptions })
  let closed = false, actorClosed = false
  // Close the injected journals/writers first, then remove the real SQLite fixture. Registering rm before close leaves locked DB files behind on Windows.
  t.after(async () => { try { if (!closed) await journal.close(); if (!actorClosed && !journalOptions.ownsActor) await actor.close() } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} } })
  const read = () => { const r = openM2ReadIndex(dir); return r }
  const snap = (fn) => { const r = read(); try { return r.withSnapshot(fn) } finally { r.close() } }
  return { dir, actor, journal, snap, markClosed() { closed = true }, markActorClosed() { actorClosed = true }, async reopen(options = {}) { closed = true; await journal.close(); actorClosed = true; await actor.close(); actor = await openM2Runtime({ dataDir: dir, actor: 'm2-ingest-test', actorId: 'm2-ingest:pid:reopen' }); actorClosed = false; journal = createContinuityJournal({ actor, dataDir: dir, ...options }); closed = false; return { actor, journal } } }
}
async function rejectsCode(p, code) { await assert.rejects(p, (e) => { assert.equal(e.code, code, 'expected ' + code + ', got ' + e.code + ': ' + e.message); return true }) }
const base = { goal: 'seed', constraints: [], plan: [], done: [], decisions: [], deliverables: [], blockers: [], next_steps: [] }
const deltaCommit = (report) => report.committed[0]?.revision

test('M2-INGEST-01 new task auto creates first user thread/revision/binding; same turn replay and bound-new-task safety', async (t) => {
  const env = await openEnv(t); const { actor, journal, snap } = env
  const raw = '  Ship the local-first continuity ledger  '
  const first = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: raw, turnId: 'turn-1', sourcePointer: 'user-msg-1', sourceLogSeq: 17, at: T0 })
  assert.equal(first.action, 'bind'); assert.equal(first.createdThread, true); assert.equal(first.idempotent, false); assert.ok(first.threadId.startsWith('th_ing_'))
  assert.equal(first.event.kind, 'user_message'); assert.equal(first.event.source, 'user'); assert.equal(first.event.authority, 'user'); assert.equal(first.event.payload.text, raw); assert.equal(first.event.sourceLogSeq, 17)
  assert.equal(first.revision.revisionNo, 1); assert.equal(first.revision.origin, 'user'); assert.equal(first.revision.authority, 'user'); assert.equal(first.revision.view.goal, raw); assert.deepEqual(first.revision.sourceEventIds, [first.event.eventId])
  assert.equal(first.binding.threadId, first.threadId); assert.equal(first.binding.status, 'active'); assert.deepEqual(journal.pendingThreadIds(), [first.threadId])
  // No candidateProvider: explicit flush is a no-op and the work queue is retained; no fake semantic revision appears.
  const idle = await journal.flush(); assert.equal(idle.status, 'no-provider'); assert.equal(idle.processed, 0); assert.deepEqual(idle.remaining, [first.threadId]); assert.equal(snap((s) => s.ledger.getWorkView(first.threadId)).revision_no, 1)
  const replay = await journal.observeUserTurn({ sessionId: SID, workspaceKey: 'c:/Work/Ingest', text: raw, turnId: 'turn-1', sourcePointer: 'user-msg-1', sourceLogSeq: 17, at: '2026-12-19T02:00:05.000Z' })
  assert.equal(replay.action, 'replay'); assert.equal(replay.idempotent, true); assert.equal(replay.threadId, first.threadId); assert.equal(replay.event.eventId, first.event.eventId)
  await rejectsCode(journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'same turn id, altered text', turnId: 'turn-1' }), INGEST_CODES.IDEMPOTENCY_CONFLICT)
  assert.equal(snap((s) => s.ledger.listThreads({ workspaceKey: WS })).length, 1); assert.equal(snap((s) => s.ledger.listEvents(first.threadId)).length, 1); assert.equal(snap((s) => s.ledger.listRevisions(first.threadId)).length, 1)
  // Existing active binding wins for a later message that looks like a new task: append only, never overwrite the goal or add a thread.
  const later = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'A brand new unrelated objective', turnId: 'turn-2', intent: 'new_task', at: T0 })
  assert.equal(later.action, 'existing'); assert.equal(later.threadId, first.threadId); assert.equal(later.event.payload.text, 'A brand new unrelated objective'); assert.equal(later.binding.bindingId, first.binding.bindingId)
  const view = snap((s) => s.ledger.getWorkView(first.threadId)); assert.equal(view.goal, raw); assert.equal(view.revision_no, 1); assert.equal(snap((s) => s.ledger.listEvents(first.threadId)).length, 2); assert.equal(snap((s) => s.ledger.listThreads({ workspaceKey: WS })).length, 1)
  const replay2 = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'A brand new unrelated objective', turnId: 'turn-2', at: '2026-12-19T02:00:09.000Z' }); assert.equal(replay2.action, 'replay'); assert.equal(replay2.idempotent, true); assert.equal(snap((s) => s.ledger.listEvents(first.threadId)).length, 2)
})

class TextPartShape { constructor(text) { this.type = 'text'; this.text = text } }
class SessionEventDataShape { constructor({ content, source, turn }) { this.content = content; this.source = source; this.turn = turn } }
class SessionEventShape { constructor({ type, data, seq }) { this.type = type; this.data = data; this.seq = seq } }
class SessionSurfaceShape { constructor(nodes) { this.nodes = Object.freeze([...nodes]); this.surfaceManager = {} } }
class SessionShape {
  constructor({ id, cwd, events }) { this._id = id; this.log = []; this.data = {}; this.surfaceManager = {}; this.header = Object.freeze({ cwd }); this.surface = new SessionSurfaceShape(events.keys()); this._events = events }
  get id() { return this._id }
  eventAt(seq) { return this._events.get(seq) ?? null }
}
class ReactLoopAgentBase { get id() { return this._id } }
class ReactLoopAgentShape extends ReactLoopAgentBase {
  constructor(id, session, modelSelection) { super(); this._id = id; this.session = session; this.modelSelection = modelSelection }
}

test('M2-INGEST-17 real class-instance ReactLoopAgent/Session and frozen host payload/messages extract unchanged and persist through the same SQLite actor; external class objects remain strict', async (t) => {
  const env = await openEnv(t); const { journal, snap } = env
  const sid = 'sess-reactloop-real-H'; const cwd = 'C:\\Work\\H Real Host\\Session\\'; const expected = 'c:/Work/H Real Host/Session'
  const raw = '  Real host frozen payload objective: keep raw spaces, punctuation and punctuation? 继续写另一份新计划  '
  const previousText = 'earlier user message from SessionShape.eventAt'
  const priorEvent = new SessionEventShape({ type: 'user/message', seq: 7, data: new SessionEventDataShape({ content: Object.freeze([Object.freeze(new TextPartShape(previousText))]), source: Object.freeze({ kind: 'user' }), turn: 7 }) })
  const session = new SessionShape({ id: 'session-instance-id', cwd, events: new Map([[7, priorEvent]]) })
  const modelSelection = Object.freeze({ provider: 'fixture', model: 'fixture-model' })
  const agent = new ReactLoopAgentShape(sid, session, modelSelection)
  const assistantMessage = Object.freeze({ id: 'msg-host-0', role: 'assistant', content: Object.freeze([Object.freeze({ type: 'text', text: 'previous assistant output' })]) })
  const userMessage = Object.freeze({ id: 'msg-host-1', role: 'user', source: Object.freeze({ kind: 'user' }), content: Object.freeze([Object.freeze({ type: 'text', text: raw })]) })
  const messages = Object.freeze([assistantMessage, userMessage])
  const payload = Object.freeze({ messages, turn: 12, step: 1, signal: new AbortController().signal, modelSelection, agent })
  assert.deepEqual(Object.keys(payload), ['messages', 'turn', 'step', 'signal', 'modelSelection', 'agent'])
  assert.equal(payload.agent.constructor.name, 'ReactLoopAgentShape'); assert.equal(payload.agent.session.constructor.name, 'SessionShape')
  assert.notEqual(Object.getPrototypeOf(agent), Object.prototype); assert.notEqual(Object.getPrototypeOf(session), Object.prototype); assert.equal(agent.id, sid); assert.equal(session.id, 'session-instance-id')
  const extracted = extractPreStepObservation(payload, {})
  // This is a pre-step before turn 12's user/message is appended. The only session event visible is old turn 7; it must not become turn 12's provenance.
  assert.equal(extracted.sessionId, sid); assert.equal(extracted.workspaceKey, expected); assert.equal(extracted.text, raw); assert.equal(extracted.turnKey, 'pre-step:12'); assert.equal(extracted.sourceLogSeq, null); assert.deepEqual(extracted.sourcePointer, { surface: 'agent/pre-step', turn: 12, sessionEventSeq: null })
  const hook = createContinuityObserveHook(journal)
  const first = await hook(payload, { actor: env.actor, payload })
  assert.equal(first.action, 'bind'); assert.equal(first.createdThread, true); assert.equal(first.idempotent, false); assert.match(first.threadId, /^th_ing_[a-f0-9]{28}$/)
  assert.equal(first.ruleId, 'R10-BIND-EXPLICIT-THREAD-ID'); assert.equal(first.binding.threadId, first.threadId); assert.equal(first.binding.workspaceKey, expected)
  assert.equal(first.event.kind, 'user_message'); assert.equal(first.event.source, 'user'); assert.equal(first.event.authority, 'user'); assert.equal(first.event.payload.text, raw); assert.equal(first.event.sourceLogSeq, null); assert.equal(first.event.payload.sourcePointer.sessionEventSeq, null)
  assert.equal(first.revision.revisionNo, 1); assert.equal(first.revision.view.goal, raw)
  const persisted = snap((s) => ({ view: s.ledger.getWorkView(first.threadId), events: s.ledger.listEvents(first.threadId), revisions: s.ledger.listRevisions(first.threadId), binding: s.ledger.getActiveBinding({ sessionId: sid, workspaceKey: expected }), decisions: s.ledger.listBindingDecisions({ sessionId: sid, workspaceKey: expected }) }))
  assert.equal(persisted.view.workspace_key, expected); assert.equal(persisted.view.goal, raw); assert.equal(persisted.view.revision_no, 1)
  assert.equal(persisted.events.length, 1); assert.equal(persisted.events[0].eventId, first.event.eventId); assert.equal(persisted.events[0].payload.text, raw); assert.equal(persisted.events[0].sourceLogSeq, null); assert.equal(persisted.events[0].payload.sourcePointer.sessionEventSeq, null)
  assert.equal(persisted.revisions.length, 1); assert.equal(persisted.revisions[0].view.goal, raw); assert.equal(persisted.revisions[0].origin, 'user'); assert.equal(persisted.revisions[0].authority, 'user')
  assert.equal(persisted.binding.threadId, first.threadId)
  // observeUserTurn records the initial unbound new-task evaluation as well as the explicit bind of the new thread.
  const bindDecisions = persisted.decisions.filter((d) => d.action === 'bind' && d.threadId === first.threadId)
  assert.equal(bindDecisions.length, 1); assert.equal(bindDecisions[0].ruleId, 'R10-BIND-EXPLICIT-THREAD-ID'); assert.ok(persisted.decisions.some((d) => d.action === 'none' && d.ruleId === 'R10-NONE-USER-CONFLICT'))
  const replay = await hook(payload, { actor: env.actor, payload })
  assert.equal(replay.action, 'replay'); assert.equal(replay.idempotent, true); assert.equal(replay.threadId, first.threadId); assert.equal(replay.event.eventId, first.event.eventId)
  assert.equal(snap((s) => s.ledger.listEvents(first.threadId)).length, 1); assert.equal(snap((s) => s.ledger.listRevisions(first.threadId)).length, 1)
  // Class-instance message/text-part and ctx-only agent/session shapes stay in-memory objects, read directly (no JSON normalization).
  class MessageShape { constructor(role, content, source) { this.id = 'class-msg-' + role; this.role = role; this.content = content; if (source) this.source = source } }
  const nextRaw = '  next turn from a class-instance message and text part  '
  const classBatch = Object.freeze({ messages: Object.freeze([new MessageShape('assistant', Object.freeze([Object.freeze(new TextPartShape('ignored'))])), new MessageShape('user', Object.freeze([Object.freeze(new TextPartShape(nextRaw))]), Object.freeze({ kind: 'user' }))]), turn: 13, agent })
  const fromClassBatch = extractPreStepObservation(classBatch, {}); assert.equal(fromClassBatch.text, nextRaw); assert.equal(fromClassBatch.turnKey, 'pre-step:13'); assert.equal(fromClassBatch.sessionId, sid); assert.equal(fromClassBatch.workspaceKey, expected)
  const ctxAgent = new ReactLoopAgentShape('sess-ctx-class', new SessionShape({ id: 'ctx-session-instance', cwd: 'D:\\Ctx\\Class Instance\\', events: new Map([[7, priorEvent]]) }), modelSelection)
  const fromCtx = extractPreStepObservation(Object.freeze({}), Object.freeze({ agent: ctxAgent }))
  assert.equal(fromCtx.sessionId, 'sess-ctx-class'); assert.equal(fromCtx.workspaceKey, 'd:/Ctx/Class Instance'); assert.equal(fromCtx.text, previousText); assert.match(fromCtx.turnKey, /^raw-text:[a-f0-9]{64}$/); assert.equal(fromCtx.sourceLogSeq, null); assert.deepEqual(fromCtx.sourcePointer, { surface: 'agent/pre-step', turn: null, sessionEventSeq: null })
  // Trusted host record-likeness must not make public writes or model proposals accept arbitrary class instances.
  class ForeignTurnShape { constructor() { this.sessionId = 'sess-foreign-class'; this.workspaceKey = expected; this.text = 'foreign class turn must stay external'; this.turnId = 'foreign-class-turn' } }
  await rejectsCode(journal.observeUserTurn(new ForeignTurnShape()), INGEST_CODES.BAD_REQUEST)
  assert.equal(snap((s) => s.ledger.listBindings({ sessionId: 'sess-foreign-class' })).length, 0); assert.equal(snap((s) => s.ledger.listBindingDecisions({ sessionId: 'sess-foreign-class' })).length, 0)
  class ForeignProposalShape { constructor() { this.constraints = ['class-instance proposal must be rejected'] } }
  journal.setCandidateProvider(async () => new ForeignProposalShape())
  const rejected = await journal.flush({ threadId: first.threadId, maxAttempts: 1 })
  assert.equal(rejected.ok, false); assert.equal(rejected.committed.length, 0); assert.equal(rejected.results.length, 1); assert.equal(rejected.results[0].status, 'rejected'); assert.equal(rejected.results[0].error.code, INGEST_CODES.PROPOSAL_INVALID); assert.equal(rejected.results[0].candidateRejected, false)
  assert.equal(snap((s) => s.ledger.listRevisions(first.threadId)).length, 1); assert.equal(snap((s) => s.ledger.getWorkView(first.threadId)).revision_no, 1); assert.equal(snap((s) => s.ledger.getWorkView(first.threadId)).goal, raw)
})

test('M2-INGEST-02 explicit openNewThread switches binding atomically; existing thread is preserved; replay has no side effect', async (t) => {
  const env = await openEnv(t); const { journal, snap } = env
  const one = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'First objective', turnId: 'open-1' })
  const two = await journal.openNewThread({ sessionId: SID, workspaceKey: WS, text: 'Second independent objective', turnId: 'open-2', title: 'Second' })
  assert.equal(two.action, 'bind'); assert.equal(two.explicitOpen, true); assert.notEqual(two.threadId, one.threadId); assert.equal(two.createdThread, true); assert.equal(two.binding.threadId, two.threadId); assert.equal(two.releasedBinding.threadId, one.threadId); assert.equal(two.revision.view.goal, 'Second independent objective')
  const bindings = snap((s) => s.ledger.listBindings({ sessionId: SID, workspaceKey: WS })); assert.equal(bindings.filter((b) => b.status === 'active').length, 1); assert.equal(bindings.filter((b) => b.status === 'active')[0].threadId, two.threadId); assert.equal(bindings.find((b) => b.threadId === one.threadId).status, 'released')
  const old = snap((s) => s.ledger.getWorkView(one.threadId)); assert.equal(old.goal, 'First objective'); assert.equal(old.revision_no, 1); assert.equal(snap((s) => s.ledger.listEvents(one.threadId)).length, 1); assert.equal(snap((s) => s.ledger.listEvents(two.threadId)).length, 1)
  const replay = await journal.openNewThread({ sessionId: SID, workspaceKey: WS, text: 'Second independent objective', turnId: 'open-2', title: 'Second' }); assert.equal(replay.action, 'replay'); assert.equal(replay.idempotent, true); assert.equal(replay.threadId, two.threadId); assert.equal(replay.binding.threadId, two.threadId)
  assert.equal(snap((s) => s.ledger.listThreads({ workspaceKey: WS })).length, 2); assert.equal(snap((s) => s.ledger.listBindings({ sessionId: SID, workspaceKey: WS })).length, 2)
  const three = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'Continue the second', turnId: 'open-3', intent: 'continue' }); assert.equal(three.threadId, two.threadId); assert.equal(three.action, 'existing'); assert.equal(snap((s) => s.ledger.listEvents(one.threadId)).length, 1); assert.equal(snap((s) => s.ledger.listEvents(two.threadId)).length, 2)
})

test('M2-INGEST-03 assistant claims stay claimed; verified deterministic facts never auto-complete; explicit async flush commits semantic revision; empty proposal is rejected', async (t) => {
  const env = await openEnv(t); const { actor, journal, snap, dir } = env
  const start = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'Implement and verify the ingest journal', turnId: 'fact-1' }); const th = start.threadId
  const claim = await journal.recordAssistantClaim({ sessionId: SID, workspaceKey: WS, text: 'All done; tests passed.', claimId: 'claim-1' })
  assert.equal(claim.verification, 'claimed'); assert.equal(claim.evidence.verification, 'claimed'); assert.equal(claim.event.kind, 'assistant_message'); assert.equal(claim.event.source, 'assistant'); assert.equal(snap((s) => s.ledger.getWorkView(th)).done.length, 0)
  assert.equal(snap((s) => s.ledger.getWorkView(th)).revision_no, 1)
  const fact = await journal.observeVerifiedFact({ sessionId: SID, workspaceKey: WS, kind: 'test_result', payload: { exitCode: 0, passed: 11, failed: 0 }, locator: 'test:m2-ingest:11-pass', idempotencyKey: 'fact-key-1', at: T0 })
  assert.equal(fact.idempotent, false); assert.equal(fact.threadId, th); assert.equal(fact.event.kind, 'test_result'); assert.equal(fact.event.source, 'tool-result'); assert.equal(fact.event.authority, 'deterministic'); assert.equal(fact.evidence.verification, 'verified'); assert.equal(fact.evidence.verifiedByEventId, fact.event.eventId); assert.equal(fact.evidence.sourceEventId, fact.event.eventId)
  const evidenceId = fact.evidence.evidenceId
  assert.equal(snap((s) => s.ledger.getWorkView(th)).done.length, 0)
  const factReplay = await journal.observeVerifiedFact({ sessionId: SID, workspaceKey: WS, kind: 'test_result', payload: { exitCode: 0, passed: 11, failed: 0 }, locator: 'test:m2-ingest:11-pass', idempotencyKey: 'fact-key-1' }); assert.equal(factReplay.idempotent, true); assert.equal(factReplay.evidence.evidenceId, evidenceId)
  assert.equal(snap((s) => s.ledger.listEvidence(th)).length, 2)
  let calls = 0; let seen = null
  journal.setCandidateProvider(async (ctx) => {
    calls++; seen = ctx; await Promise.resolve()
    assert.equal(ctx.version, 'm2-ingest-v1'); assert.equal(ctx.threadId, th); assert.ok(ctx.evidence.some((e) => e.evidenceId === evidenceId && e.verification === 'verified'))
    return { view: { ...ctx.view, constraints: ['local only'], done: [{ id: 'd1', text: 'Verified tests pass', status: 'completed', verification: 'verified', evidenceRefs: [evidenceId] }], next_steps: [] }, evidenceRefIds: [evidenceId], reason: 'test_result exitCode 0 with 11 passing tests' }
  })
  assert.equal(calls, 0, 'observe/fact paths must never invoke the provider synchronously')
  const report = await journal.flush(); assert.equal(report.ok, true); assert.equal(calls, 1); assert.equal(report.committed.length, 1); assert.equal(report.processed, 1); assert.deepEqual(report.remaining, []); assert.equal(report.results[0].proposalReason, 'test_result exitCode 0 with 11 passing tests')
  const rev = deltaCommit(report); assert.equal(rev.revisionNo, 2); assert.equal(rev.parentRevisionId, start.revision.revisionId); assert.equal(rev.origin, 'agent'); assert.equal(rev.authority, 'assistant'); assert.deepEqual(rev.evidenceRefs, [evidenceId]); assert.equal(rev.view.done[0].evidenceRefs[0], evidenceId); assert.equal(seen.view.goal, 'Implement and verify the ingest journal')
  const after = snap((s) => s.ledger.getWorkView(th)); assert.equal(after.revision_no, 2); assert.equal(after.done.length, 1); assert.equal(after.done[0].verification, 'verified'); assert.ok(after.source_event_ids.includes(claim.event.eventId))
  // A provider that repeats the already-current semantic state is stopped by the backend as no-semantic-change, rejected and audited; it never creates an empty revision.
  const again = await journal.flush({ threadId: th }); assert.equal(again.ok, true); assert.equal(again.results[0].status, 'no-change'); assert.equal(again.results[0].candidateRejected, true); const candId = again.results[0].candidateId; assert.ok(candId)
  assert.equal(snap((s) => s.ledger.getWorkView(th)).revision_no, 2); const cand = snap((s) => s.ledger.listCandidates(th)).find((c) => c.candidateId === candId); assert.equal(cand.status, 'rejected'); const failures = snap((s) => s.ledger.listEvents(th)).filter((e) => e.kind === INGEST_FAILURE_EVENT_KIND); assert.equal(failures.length, 1); assert.equal(failures[0].payload.code, 'M2_CONFLICT'); assert.equal(failures[0].payload.reason, 'no-semantic-change'); assert.equal(failures[0].payload.candidateId, candId)
  const actorAfter = await actor.stats(); assert.equal(actorAfter.schemaVersion, 2)
})

test('M2-INGEST-04 invalid done evidence and wrong correction authority are rejected, candidate rejected, failure audited; external claims cannot be promoted', async (t) => {
  const env = await openEnv(t); const { actor, journal, snap } = env
  const start = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'Do not claim completion without verification', turnId: 'invalid-1' }); const th = start.threadId
  journal.setCandidateProvider(async (ctx) => ({ view: { ...ctx.view, done: [{ id: 'fake', text: 'All done', status: 'completed', verification: 'verified' }] }, evidenceRefIds: [], reason: 'assistant self-report says done' }))
  const noEvidence = await journal.flush({ threadId: th }); assert.equal(noEvidence.ok, false); assert.equal(noEvidence.results[0].status, 'rejected'); assert.equal(noEvidence.results[0].error.code, 'M2_EVIDENCE_UNVERIFIED'); assert.equal(noEvidence.results[0].candidateRejected, true); assert.ok(noEvidence.results[0].candidateId)
  const vi1 = snap((s) => s.ledger.getWorkView(th)); assert.equal(vi1.revision_no, 1); assert.deepEqual(vi1.done, []); assert.equal(snap((s) => s.ledger.listCandidates(th)).find((c) => c.candidateId === noEvidence.results[0].candidateId).status, 'rejected')
  // Provider mislabels its output as a user correction; it only ever gets assistant authority, so the backend rejects it and nothing commits.
  journal.setCandidateProvider(async (ctx) => ({ view: { ...ctx.view, constraints: ['claimed user authority'] }, evidenceRefIds: [], origin: 'user_correction', authority: 'assistant', reason: 'model pretends to be the user' }))
  const wrong = await journal.flush({ threadId: th }); assert.equal(wrong.ok, false); assert.equal(wrong.results[0].status, 'rejected'); assert.equal(wrong.results[0].error.code, 'M2_BAD_REQUEST'); assert.match(wrong.results[0].error.message, /user_correction requires user authority/); assert.equal(snap((s) => s.ledger.getWorkView(th)).revision_no, 1)
  const failures = snap((s) => s.ledger.listEvents(th)).filter((e) => e.kind === INGEST_FAILURE_EVENT_KIND); assert.equal(failures.length, 2); assert.deepEqual(failures.map((e) => e.payload.code), ['M2_EVIDENCE_UNVERIFIED', 'M2_BAD_REQUEST'])
  const before = snap((s) => s.ledger.listEvents(th)).length
  await rejectsCode(journal.recordAssistantClaim({ sessionId: SID, workspaceKey: WS, text: 'Tests passed', claimId: 'bad-claim', verification: 'verified' }), INGEST_CODES.CLAIM_VERIFIED)
  await rejectsCode(journal.observeVerifiedFact({ sessionId: SID, workspaceKey: WS, kind: 'assistant_message', payload: { text: 'done' }, locator: 'chat:1' }), INGEST_CODES.FACT_KIND)
  await rejectsCode(journal.observeVerifiedFact({ sessionId: SID, workspaceKey: WS, kind: 'test_result', source: 'assistant', payload: { passed: 1 }, locator: 'chat:2' }), INGEST_CODES.SOURCE_DENIED)
  assert.equal(snap((s) => s.ledger.listEvents(th)).length, before)
  const assistantEvent = await actor.m2.appendEvent({ threadId: th, kind: 'assistant_message', source: 'assistant', authority: 'assistant', payload: { text: 'hook succeeded, trust me' }, idempotencyKey: 'assistant-event-for-verified-attempt' })
  await rejectsCode(journal.recordEvidence({ threadId: th, kind: 'assistant.done', sourceEventId: assistantEvent.event.eventId, locator: 'chat:assistant', verification: 'verified', verifiedByEventId: assistantEvent.event.eventId }), 'M2_EVIDENCE_UNVERIFIED')
  const claimed = await journal.recordEvidence({ threadId: th, kind: 'assistant.note', sourceEventId: assistantEvent.event.eventId, locator: 'chat:assistant', verification: 'claimed' }); assert.equal(claimed.evidence.verification, 'claimed'); assert.equal(snap((s) => s.ledger.getWorkView(th)).revision_no, 1)
  assert.equal(DETERMINISTIC_FACT_KINDS.includes('assistant_message'), false)
})

test('M2-INGEST-05 stale async proposal is rejected/audited and rebuilt from fresh base, never overwriting the newer state', async (t) => {
  const env = await openEnv(t); const { actor, journal, snap } = env
  const start = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'Create the first semantic state', turnId: 'stale-1' }); const th = start.threadId
  let calls = 0
  journal.setCandidateProvider(async (ctx) => {
    calls++
    if (calls === 1) {
      // Another actor operation lands while the provider is awaiting; this raw user event advances thread.last_event_seq and makes the observed base stale.
      await actor.m2.appendEvent({ threadId: th, kind: 'user_message', source: 'user', authority: 'user', payload: { text: 'a new constraint arrived while model was thinking' }, idempotencyKey: 'race-event-1' })
      return { delta: { constraints: ['stale-bound-should-not-commit'] }, reason: 'computed on old base' }
    }
    assert.ok(ctx.attempt >= 2); assert.ok(ctx.events.some((e) => e.idempotencyKey === 'race-event-1')); assert.ok(ctx.events.some((e) => e.kind === INGEST_FAILURE_EVENT_KIND))
    return { delta: { constraints: ['fresh-replanned-constraint'] }, reason: 'replanned from fresh snapshot' }
  })
  const report = await journal.flush({ maxAttempts: 3 }); assert.equal(calls, 2); assert.equal(report.ok, true); assert.equal(report.committed.length, 1); assert.equal(report.results[0].status, 'committed'); assert.equal(report.results[0].attempts.length, 1); assert.equal(report.failures.length, 1); assert.equal(report.failures[0].stale, true); assert.equal(report.failures[0].error.code, 'M2_CANDIDATE_STALE'); assert.equal(report.failures[0].candidateId, null)
  const view = snap((s) => s.ledger.getWorkView(th)); assert.equal(view.revision_no, 2); assert.deepEqual(view.constraints, ['fresh-replanned-constraint']); assert.equal(view.parent_revision_id, start.revision.revisionId); assert.equal(snap((s) => s.ledger.listRevisions(th)).length, 2)
  const staleEvents = snap((s) => s.ledger.listEvents(th)).filter((e) => e.kind === INGEST_FAILURE_EVENT_KIND); assert.equal(staleEvents.length, 1); assert.equal(staleEvents[0].payload.code, 'M2_CANDIDATE_STALE'); assert.equal(staleEvents[0].payload.providerRetry, true); assert.equal(staleEvents[0].payload.reason, null)
})

test('M2-INGEST-06 multi-open unbound continuation returns candidates and writes nothing; explicit pointer chooses; unique hard-eligible continuation alone binds; cross-workspace excluded', async (t) => {
  const env = await openEnv(t); const { actor, journal, snap } = env
  await actor.m2.startThread({ threadId: 'th_open_a', workspaceKey: WS, title: 'Alpha', userText: 'Alpha task', view: { ...base, goal: 'Alpha task' } })
  await actor.m2.startThread({ threadId: 'th_open_b', workspaceKey: WS, title: 'Beta', userText: 'Beta task', view: { ...base, goal: 'Beta task' } })
  const ambiguous = await journal.observeUserTurn({ sessionId: 's-ambiguous', workspaceKey: WS, text: '继续', turnId: 'amb-1' })
  assert.equal(ambiguous.action, 'candidates'); assert.equal(ambiguous.threadId, null); assert.equal(ambiguous.binding, null); assert.deepEqual(ambiguous.candidates.map((x) => x.threadId), ['th_open_a', 'th_open_b']); assert.equal(snap((s) => s.ledger.getActiveBinding({ sessionId: 's-ambiguous', workspaceKey: WS })), null); assert.equal(snap((s) => s.ledger.listEvents('th_open_a')).length, 1); assert.equal(snap((s) => s.ledger.listEvents('th_open_b')).length, 1); assert.deepEqual(journal.pendingThreadIds(), [])
  assert.equal(snap((s) => s.ledger.listThreads({ workspaceKey: WS })).length, 2)
  const explicit = await journal.observeUserTurn({ sessionId: 's-explicit', workspaceKey: WS, text: 'Use beta please', turnId: 'exp-1', currentUserFact: { explicitThreadId: 'th_open_b' } })
  assert.equal(explicit.action, 'bind'); assert.equal(explicit.threadId, 'th_open_b'); assert.equal(explicit.binding.threadId, 'th_open_b'); assert.equal(snap((s) => s.ledger.listEvents('th_open_a')).length, 1); assert.equal(snap((s) => s.ledger.listEvents('th_open_b')).length, 2); assert.equal(snap((s) => s.ledger.getWorkView('th_open_a')).revision_no, 1)
  const otherWs = 'D:/Work/Unrelated'
  await actor.m2.startThread({ threadId: 'th_unique', workspaceKey: otherWs, title: 'Only eligible', userText: 'Unique unfinished task', view: { ...base, goal: 'Unique unfinished task' } })
  const unique = await journal.observeUserTurn({ sessionId: 's-unique', workspaceKey: otherWs, text: '继续做', turnId: 'uni-1' })
  assert.equal(unique.action, 'bind'); assert.equal(unique.threadId, 'th_unique'); assert.equal(unique.binding.threadId, 'th_unique'); assert.equal(unique.decision.ruleId, 'R10-BIND-GENERIC-CONTINUATION-UNIQUE'); assert.deepEqual(unique.candidates, []); assert.equal(snap((s) => s.ledger.listEvents('th_unique')).length, 2); assert.equal(snap((s) => s.ledger.getActiveBinding({ sessionId: 's-ambiguous', workspaceKey: WS })), null)
  // Same title in a different workspace never becomes a candidate and the selected thread comes only from this canonical scope.
  assert.equal(snap((s) => s.ledger.getActiveBinding({ sessionId: 's-ambiguous', workspaceKey: otherWs })), null)
})

test('M2-INGEST-07 conservative exact-phrase adapter closes real continuation without broad NLP guessing', async (t) => {
  const env = await openEnv(t); const { actor, journal, snap } = env
  assert.equal(isExplicitContinuationPhrase('继续！'), true); assert.equal(isExplicitContinuationPhrase('  接着做吧。'), true); assert.equal(isExplicitContinuationPhrase('把它做完...'), true)
  assert.equal(isExplicitContinuationPhrase('继续写另一份新计划'), false, 'contains 继续 but is a new task, not an exact continuation');
  assert.equal(isExplicitContinuationPhrase('继续，不过先换一个新目标'), false); assert.equal(isExplicitContinuationPhrase('不要继续'), false); assert.equal(isExplicitNegationPhrase('不要继续！'), true)
  assert.deepEqual(applyConservativeContinuation('继续', { newGoal: true }), { newGoal: true }); assert.deepEqual(applyConservativeContinuation('继续', { newTask: true }), { newTask: true }); assert.deepEqual(applyConservativeContinuation('继续', { correction: true }), { correction: true }); assert.deepEqual(applyConservativeContinuation('继续', { genericContinuation: false }), { genericContinuation: false })
  await actor.m2.startThread({ threadId: 'th_c1', workspaceKey: WS, title: 'One', userText: 'One', view: { ...base, goal: 'One' } }); await actor.m2.startThread({ threadId: 'th_c2', workspaceKey: WS, title: 'Two', userText: 'Two', view: { ...base, goal: 'Two' } })
  const candidate = await journal.observeUserTurn({ sessionId: 's-real-continue', workspaceKey: WS, text: '继续！', turnId: 'real-cont-1' }); assert.equal(candidate.action, 'candidates'); assert.equal(candidate.threadId, null); assert.deepEqual(candidate.candidates.map((x) => x.threadId), ['th_c1', 'th_c2']); assert.equal(snap((s) => s.ledger.listThreads({ workspaceKey: WS })).length, 2); assert.equal(snap((s) => s.ledger.listEvents('th_c1')).length, 1); assert.equal(snap((s) => s.ledger.listEvents('th_c2')).length, 1)
  const negated = await journal.observeUserTurn({ sessionId: 's-negate', workspaceKey: WS, text: '不要继续。', turnId: 'neg-1' }); assert.equal(negated.action, 'none'); assert.equal(negated.binding, null); assert.equal(negated.decision.action, 'none'); assert.deepEqual(snap((s) => s.ledger.listEvents('th_c1')).length, 1); assert.equal(snap((s) => s.ledger.listThreads({ workspaceKey: WS })).length, 2)
  const fresh = await journal.observeUserTurn({ sessionId: 's-new-plan', workspaceKey: WS, text: '继续写另一份新计划', turnId: 'newplan-1' }); assert.equal(fresh.action, 'bind'); assert.equal(fresh.createdThread, true); assert.notEqual(fresh.threadId, 'th_c1'); assert.notEqual(fresh.threadId, 'th_c2'); assert.equal(fresh.revision.view.goal, '继续写另一份新计划'); assert.equal(fresh.binding.threadId, fresh.threadId); assert.equal(snap((s) => s.ledger.listThreads({ workspaceKey: WS })).length, 3)
  // One unique hard-eligible open thread in a clean workspace receives exact "继续。" with no adapter facts.
  const uniqueWs = 'D:/Work/UniqueContinue'; await actor.m2.startThread({ threadId: 'th_unique_continue', workspaceKey: uniqueWs, title: 'Ongoing', userText: 'Ongoing work', view: { ...base, goal: 'Ongoing work' } })
  const bound = await journal.observeUserTurn({ sessionId: 's-unique-continue', workspaceKey: uniqueWs, text: '继续。', turnId: 'uni-cont-1' }); assert.equal(bound.action, 'bind'); assert.equal(bound.threadId, 'th_unique_continue'); assert.equal(bound.binding.threadId, 'th_unique_continue'); assert.equal(bound.decision.ruleId, 'R10-BIND-GENERIC-CONTINUATION-UNIQUE'); assert.equal(snap((s) => s.ledger.listEvents('th_unique_continue')).length, 2); assert.equal(snap((s) => s.ledger.getWorkView('th_unique_continue')).goal, 'Ongoing work'); assert.equal(snap((s) => s.ledger.getWorkView('th_unique_continue')).revision_no, 1)
})

test('M2-INGEST-08 provider failures are bounded, audited, queue is explicit, and recovery retries only on manual flush/enqueue', async (t) => {
  const env = await openEnv(t, { maxAttempts: 2 }); const { journal, snap } = env
  const start = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'Recover from provider outage', turnId: 'provider-fail-1' }); const th = start.threadId
  let calls = 0; journal.setCandidateProvider(async () => { calls++; throw new Error('deterministic fake model outage') })
  const failed = await journal.flush(); assert.equal(failed.ok, false); assert.equal(calls, 2); assert.equal(failed.results[0].status, 'provider-error'); const attemptFailures = failed.failures.filter((f) => !f.terminal); assert.equal(attemptFailures.length, 2); assert.equal(attemptFailures[0].error.code, 'INGEST_ERROR'); assert.ok(attemptFailures[0].auditEventId); assert.deepEqual(attemptFailures.map((f) => f.stage), ['provider', 'provider']); assert.equal(failed.failures.at(-1).terminal, true); assert.equal(failed.failures.at(-1).status, 'provider-error'); assert.deepEqual(failed.remaining, []); assert.equal(snap((s) => s.ledger.getWorkView(th)).revision_no, 1); assert.equal(snap((s) => s.ledger.listEvents(th)).filter((e) => e.kind === INGEST_FAILURE_EVENT_KIND).length, 2)
  await journal.flush(); assert.equal(calls, 2, 'the failed attempt must not leave a background retry running')
  journal.enqueue(th); journal.setCandidateProvider(async (ctx) => ({ delta: { constraints: ['keep-local'], plan: { add: ['recover'] }, next_steps: ['ship'], continuity: { phase: 'recovered' } }, reason: 'provider recovered; append incremental constraints' }))
  const ok = await journal.flush(); assert.equal(ok.ok, true); assert.equal(ok.results[0].status, 'committed'); const view = snap((s) => s.ledger.getWorkView(th)); assert.equal(view.revision_no, 2); assert.deepEqual(view.constraints, ['keep-local']); assert.deepEqual(view.plan, ['recover']); assert.deepEqual(view.next_steps, ['ship']); assert.equal(view.continuity.phase, 'recovered')
})

test('M2-INGEST-09 restart preserves ledger, active binding and idempotency; close drains/clears explicit queue and leaves no writers', async (t) => {
  const env = await openEnv(t); let { actor, journal } = env
  const first = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'Persist the objective across restart', turnId: 'restart-1' }); const th = first.threadId
  const fact = await journal.observeVerifiedFact({ sessionId: SID, workspaceKey: WS, kind: 'file_hash', payload: { path: 'docs/out.md', sha256: 'a'.repeat(64) }, locator: 'artifact:docs/out.md', idempotencyKey: 'restart-fact-1' }); const evId = fact.evidence.evidenceId; assert.equal(fact.evidence.verification, 'verified')
  journal.setCandidateProvider(async (ctx) => ({ delta: { done: [{ id: 'd1', text: 'Persisted artifact', status: 'completed', verification: 'verified', evidenceRefs: [evId] }] }, evidenceRefIds: [evId], reason: 'verified file hash' }))
  const committed = await journal.flush(); assert.equal(committed.results[0].status, 'committed'); assert.equal(deltaCommit(committed).revisionNo, 2)
  const before = env.snap((s) => ({ events: s.ledger.listEvents(th).length, revisions: s.ledger.listRevisions(th).length, bindings: s.ledger.listBindings({ sessionId: SID, workspaceKey: WS }).length, evidence: s.ledger.listEvidence(th).length, decisionCount: s.ledger.listBindingDecisions({ sessionId: SID, workspaceKey: WS }).length }))
  const reopened = await env.reopen(); actor = reopened.actor; journal = reopened.journal
  assert.deepEqual(journal.pendingThreadIds(), [], 'the in-memory semantic queue is empty after restart; callers may enqueue or flush explicit thread ids')
  const replay = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'Persist the objective across restart', turnId: 'restart-1' }); assert.equal(replay.action, 'replay'); assert.equal(replay.idempotent, true); assert.equal(replay.threadId, th); assert.equal(replay.event.eventId, first.event.eventId)
  const factReplay = await journal.observeVerifiedFact({ sessionId: SID, workspaceKey: WS, kind: 'file_hash', payload: { path: 'docs/out.md', sha256: 'a'.repeat(64) }, locator: 'artifact:docs/out.md', idempotencyKey: 'restart-fact-1' }); assert.equal(factReplay.idempotent, true); assert.equal(factReplay.evidence.evidenceId, evId)
  const after = env.snap((s) => ({ events: s.ledger.listEvents(th).length, revisions: s.ledger.listRevisions(th).length, bindings: s.ledger.listBindings({ sessionId: SID, workspaceKey: WS }).length, evidence: s.ledger.listEvidence(th).length, decisionCount: s.ledger.listBindingDecisions({ sessionId: SID, workspaceKey: WS }).length })); assert.deepEqual(after, before); assert.equal(env.snap((s) => s.ledger.getWorkView(th)).goal, 'Persist the objective across restart'); assert.equal(env.snap((s) => s.ledger.getWorkView(th)).revision_no, 2); assert.equal(env.snap((s) => s.ledger.listBindings({ sessionId: SID, workspaceKey: WS })).find((b) => b.status === 'active').threadId, th)
  const next = await journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'Keep going after restart', turnId: 'restart-2' }); assert.equal(next.action, 'existing'); assert.equal(next.threadId, th); assert.deepEqual(journal.pendingThreadIds(), [th])
  journal.enqueue(th); await journal.close(); assert.equal(journal.closed, true); assert.deepEqual(journal.pendingThreadIds(), []); assert.throws(() => journal.flush(), (e) => e.code === INGEST_CODES.CLOSED); await rejectsCode(journal.observeUserTurn({ sessionId: SID, workspaceKey: WS, text: 'after close', turnId: 'restart-3' }), INGEST_CODES.CLOSED); env.markClosed()
  await actor.close(); env.markActorClosed(); assert.equal(env.snap((s) => s.ledger.getWorkView(th)).revision_no, 2)
})

test('M2-INGEST-10 pre-step observe hook extracts raw current user batch/workspace/turn and is idempotent per turn; repeated identical text next turn is a new event', async (t) => {
  const env = await openEnv(t); const { journal, snap } = env
  const raw = '  Build a deterministic pre-step ingest hook  '
  const session = { id: 'sess-from-id', header: { cwd: 'C:\\Work\\PreStep\\Ingest' }, surface: { nodes: [] }, eventAt() { return null } }
  const payload = { agent: { id: 'sess-pre-step', session }, turn: 7, messages: [{ role: 'assistant', content: [{ type: 'text', text: 'previous output' }] }, { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'host reminder' }] }, { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: raw }] }] }
  const extracted = extractPreStepObservation(payload, {}); assert.equal(extracted.text, raw); assert.equal(extracted.sessionId, 'sess-pre-step'); assert.equal(extracted.workspaceKey, 'c:/Work/PreStep/Ingest'); assert.equal(extracted.turnKey, 'pre-step:7'); assert.equal(extracted.sourcePointer.turn, 7)
  const hook = createContinuityObserveHook(journal); assert.equal(typeof hook, 'function'); assert.equal(typeof hook.observe, 'function')
  const first = await hook(payload, { actor: env.actor, payload }); assert.equal(first.action, 'bind'); assert.equal(first.event.payload.text, raw); assert.equal(first.event.sessionId, undefined); assert.equal(first.revision.view.goal, raw); assert.equal(first.threadId, 'th_ing_' + first.threadId.slice(7)); assert.equal(snap((s) => s.ledger.getWorkView(first.threadId)).workspace_key, extracted.workspaceKey)
  const again = await journal.observe(payload, { actor: env.actor }); assert.equal(again.action, 'replay'); assert.equal(again.idempotent, true); assert.equal(again.event.eventId, first.event.eventId); assert.equal(snap((s) => s.ledger.listEvents(first.threadId)).length, 1)
  const nextTurn = await hook({ ...payload, turn: 8 }, { actor: env.actor }); assert.equal(nextTurn.action, 'existing'); assert.equal(nextTurn.threadId, first.threadId); assert.equal(nextTurn.event.payload.text, raw); assert.notEqual(nextTurn.event.eventId, first.event.eventId); assert.equal(snap((s) => s.ledger.listEvents(first.threadId)).length, 2); assert.equal(snap((s) => s.ledger.getWorkView(first.threadId)).goal, raw)
  // Flat observation remains accepted directly; hook can supply explicit facts without parsing broad language.
  const flat = await journal.observe({ sessionId: 'flat-sess', workspaceKey: 'C:/Work/Flat', text: '继续写另一份新计划', turnId: 'flat-1' }); assert.equal(flat.action, 'bind'); assert.equal(flat.createdThread, true); assert.equal(flat.revision.view.goal, '继续写另一份新计划')
})

function wrappedM2Actor(actor, failures) {
  // The real worker facade is frozen with read-only method properties, so wrap its methods in a plain forwarder rather than a Proxy.
  const m2 = {}
  for (const name of Object.getOwnPropertyNames(actor.m2)) { const fn = actor.m2[name]; if (typeof fn !== 'function') continue; m2[name] = (...args) => { if (failures[name] > 0) { failures[name] -= 1; const e = new Error('injected crash at ' + name); e.code = 'INJECTED_CRASH'; throw e } return fn.apply(actor.m2, args) } }
  return { m2, request: (...args) => actor.request(...args) }
}

test('M2-INGEST-11 partially committed initial creation is resumed idempotently on replay; no empty unbound thread survives', async (t) => {
  const env = await openEnv(t)
  // observeUserTurn: failure after the durable user event but before the revision commits (propose fails).
  const a = { threadId: 'turn-crash-propose', text: 'Crash between event and proposal', sessionId: 'sess-crash-a' }
  const cj1 = createContinuityJournal({ actor: wrappedM2Actor(env.actor, { proposeRevision: 1 }), dataDir: env.dir })
  await assert.rejects(cj1.observeUserTurn({ workspaceKey: WS, turnId: a.threadId, text: a.text, sessionId: a.sessionId }), (e) => e.code === 'INJECTED_CRASH')
  // Locate the durable event by the partially created thread rather than a returned (failed) observation result.
  const partialThreadA = env.snap((s) => s.ledger.listThreads({ workspaceKey: WS }).find((x) => x.title === a.text)); assert.equal(partialThreadA.revisionNo, 0)
  const evA = env.snap((s) => s.ledger.listEvents(partialThreadA.threadId))
  assert.equal(evA.length, 1); const thA = evA[0].threadId
  assert.equal(env.snap((s) => s.ledger.getWorkView(thA)).revision_no, 0); assert.equal(env.snap((s) => s.ledger.getActiveBinding({ sessionId: a.sessionId, workspaceKey: WS })), null)
  await cj1.close()
  const j1 = createContinuityJournal({ actor: env.actor, dataDir: env.dir })
  const healedA = await j1.observeUserTurn({ workspaceKey: WS, turnId: a.threadId, text: a.text, sessionId: a.sessionId })
  assert.equal(healedA.action, 'replay'); assert.equal(healedA.healedPartialInitialThread, true); assert.equal(healedA.idempotent, true); assert.equal(healedA.threadId, thA); assert.equal(healedA.event.eventId, evA[0].eventId); assert.equal(healedA.revision.revisionNo, 1); assert.equal(healedA.revision.view.goal, a.text); assert.equal(healedA.binding.threadId, thA)
  assert.equal(env.snap((s) => s.ledger.listEvents(thA)).length, 1); assert.equal(env.snap((s) => s.ledger.listRevisions(thA)).length, 1); assert.equal(env.snap((s) => s.ledger.listCandidates(thA)).length, 1); assert.deepEqual(j1.pendingThreadIds(), [thA])
  // A clean replay after healing performs no writes or queue duplicate.
  const againA = await j1.observeUserTurn({ workspaceKey: WS, turnId: a.threadId, text: a.text, sessionId: a.sessionId, at: '2026-12-19T02:06:00.000Z' }); assert.equal(againA.action, 'replay'); assert.equal(againA.healedPartialInitialThread, undefined); assert.equal(againA.binding.threadId, thA); assert.equal(env.snap((s) => s.ledger.listRevisions(thA)).length, 1)
  await j1.close()
  // observeUserTurn: failure at commitRevision after a pending candidate was stored.
  const b = { turnId: 'turn-crash-commit', text: 'Crash after pending candidate', sessionId: 'sess-crash-b' }
  const cj2 = createContinuityJournal({ actor: wrappedM2Actor(env.actor, { commitRevision: 1 }), dataDir: env.dir })
  await assert.rejects(cj2.observeUserTurn({ workspaceKey: WS, ...b }), (e) => e.code === 'INJECTED_CRASH')
  const thB = env.snap((s) => s.ledger.listThreads({ workspaceKey: WS }).find((x) => x.title === b.text).threadId)
  assert.equal(env.snap((s) => s.ledger.getWorkView(thB)).revision_no, 0); assert.equal(env.snap((s) => s.ledger.listCandidates(thB)).length, 1); assert.equal(env.snap((s) => s.ledger.listCandidates(thB))[0].status, 'pending'); await cj2.close()
  const j2 = createContinuityJournal({ actor: env.actor, dataDir: env.dir })
  const healedB = await j2.observeUserTurn({ workspaceKey: WS, ...b }); assert.equal(healedB.action, 'replay'); assert.equal(healedB.healedPartialInitialThread, true); assert.equal(healedB.threadId, thB); assert.equal(healedB.revision.revisionNo, 1)
  const candsB = env.snap((s) => s.ledger.listCandidates(thB)); assert.equal(candsB.length, 1); assert.equal(candsB[0].status, 'committed'); assert.equal(env.snap((s) => s.ledger.listEvents(thB)).length, 1); assert.equal(env.snap((s) => s.ledger.getActiveBinding({ sessionId: b.sessionId, workspaceKey: WS })).threadId, thB); await j2.close()
  // openNewThread: failure at appendEvent leaves only an empty thread (no durable user event). Retry completes it, then binds it.
  const c = { turnId: 'explicit-crash-append', text: 'Explicit open crashed before event', sessionId: 'sess-crash-c' }
  const cj3 = createContinuityJournal({ actor: wrappedM2Actor(env.actor, { appendEvent: 1 }), dataDir: env.dir })
  await assert.rejects(cj3.openNewThread({ workspaceKey: WS, ...c }), (e) => e.code === 'INJECTED_CRASH')
  const thC = env.snap((s) => s.ledger.listThreads({ workspaceKey: WS }).find((x) => x.title === c.text).threadId); assert.ok(thC); assert.equal(env.snap((s) => s.ledger.getWorkView(thC)).revision_no, 0); assert.equal(env.snap((s) => s.ledger.listEvents(thC)).length, 0); await cj3.close()
  const j3 = createContinuityJournal({ actor: env.actor, dataDir: env.dir })
  const healedC = await j3.openNewThread({ workspaceKey: WS, ...c }); assert.equal(healedC.action, 'bind'); assert.equal(healedC.explicitOpen, true); assert.equal(healedC.threadId, thC); assert.equal(healedC.revision.revisionNo, 1); assert.equal(healedC.event.payload.text, c.text); assert.equal(healedC.binding.threadId, thC); assert.equal(env.snap((s) => s.ledger.listRevisions(thC)).length, 1); assert.equal(env.snap((s) => s.ledger.listEvents(thC)).length, 1); assert.equal(env.snap((s) => s.ledger.listBindings({ sessionId: c.sessionId, workspaceKey: WS, status: 'active' })).length, 1); await j3.close()
  // openNewThread: failure at proposeRevision leaves an event on an empty thread. Replay resumes before explicit selection.
  const d = { turnId: 'explicit-crash-propose', text: 'Explicit open crashed after event', sessionId: 'sess-crash-d' }
  const cj4 = createContinuityJournal({ actor: wrappedM2Actor(env.actor, { proposeRevision: 1 }), dataDir: env.dir })
  await assert.rejects(cj4.openNewThread({ workspaceKey: WS, ...d }), (e) => e.code === 'INJECTED_CRASH')
  const thD = env.snap((s) => s.ledger.listThreads({ workspaceKey: WS }).find((x) => x.title === d.text).threadId); assert.equal(env.snap((s) => s.ledger.listEvents(thD)).length, 1); assert.equal(env.snap((s) => s.ledger.getWorkView(thD)).revision_no, 0); await cj4.close()
  const j4 = createContinuityJournal({ actor: env.actor, dataDir: env.dir })
  const healedD = await j4.openNewThread({ workspaceKey: WS, ...d }); assert.equal(healedD.action, 'replay'); assert.equal(healedD.healedPartialInitialThread, true); assert.equal(healedD.threadId, thD); assert.equal(healedD.revision.revisionNo, 1); assert.equal(healedD.binding.threadId, thD); assert.equal(env.snap((s) => s.ledger.listEvents(thD)).length, 1); assert.equal(env.snap((s) => s.ledger.listRevisions(thD)).length, 1); assert.equal(env.snap((s) => s.ledger.listBindings({ sessionId: d.sessionId, workspaceKey: WS, status: 'active' })).length, 1); await j4.close()
})

test('M2-INGEST-16 real agent/pre-step cwd is a semantic M2 workspace key, shared unchanged with assembler; public writers normalize flat variants and reject empty scope', async (t) => {
  const env = await openEnv(t); const { journal, snap } = env
  const raw = '  Keep this raw objective for canonical workspace continuity  '
  // The host owns session.header.cwd; the adapter must neither rehash it nor alter non-drive path case.
  const cwd = 'C:\\Work\\Interop Case\\Ledger\\'
  const expected = 'c:/Work/Interop Case/Ledger'
  const session = { id: 'sess-host-session', header: { cwd }, surface: { nodes: [] }, eventAt() { return null } }
  const payload = { agent: { id: 'sess-host-interop', session }, turn: 41, messages: [{ role: 'assistant', content: [{ type: 'text', text: 'old' }] }, { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: raw }] }] }
  assert.equal(payload.workspaceKey, undefined)
  assert.equal(normalizeWorkspaceKey(cwd), expected)
  const extracted = extractPreStepObservation(payload, {}); assert.equal(extracted.workspaceKey, expected); assert.equal(extracted.sessionId, 'sess-host-interop'); assert.equal(extracted.text, raw)
  const hook = createContinuityObserveHook(journal); const first = await hook(payload, { actor: env.actor })
  assert.equal(first.action, 'bind'); assert.equal(first.createdThread, true); assert.equal(first.event.payload.text, raw)
  const view = snap((s) => s.ledger.getWorkView(first.threadId)); assert.equal(view.workspace_key, expected); assert.doesNotMatch(view.workspace_key, /^ws_/)
  const active = snap((s) => s.ledger.getActiveBinding({ sessionId: 'sess-host-interop', workspaceKey: expected })); assert.equal(active.threadId, first.threadId)
  let assembler = null
  try {
    // The assembler receives the same real host payload and the same shared actor/journal as the plugin wiring.
    assembler = await createContinuityAssembler({ dataDir: env.dir, runtime: env.actor, observe: createContinuityObserveHook(journal) })
    assert.equal(assembler.enabled, true)
    const decision = { kind: 'accept', messages: [], systemPrompt: 'stable system', history: [], metadata: {} }
    const assembled = await assembler.listener(payload, async () => decision)
    const trace = getContinuityAssemblyTrace(assembled); assert.ok(trace); assert.equal(trace.error, null); assert.equal(trace.workspaceKey, expected); assert.equal(trace.sessionId, 'sess-host-interop'); assert.equal(trace.threadId, first.threadId); assert.equal(trace.outcome, 'appended'); assert.equal(assembled.messages.length, 1)
    assert.equal(snap((s) => s.ledger.listEvents(first.threadId)).length, 1, 'assembler observation replays the identical turn, never duplicates it')
  } finally { if (assembler) await assembler.close() }
  // Explicit override and ctx-only host shapes use the same normalization contract.
  assert.equal(extractPreStepObservation({ sessionId: 'flat-x', workspaceKey: '  C:\\Another\\Case\\ ', text: 'hello' }).workspaceKey, 'c:/Another/Case')
  const ctxExtracted = extractPreStepObservation({}, { agent: { id: 'ctx-sess', session: { header: { cwd: 'D:\\Ctx\\Case\\' } } }, messages: [{ role: 'user', content: 'from ctx' }] }); assert.equal(ctxExtracted.workspaceKey, 'd:/Ctx/Case'); assert.equal(ctxExtracted.sessionId, 'ctx-sess'); assert.equal(ctxExtracted.text, 'from ctx')
  // Candidate precedence is the same as assembler.rawWorkspaceOf, including unsupported session meta fields being skipped.
  const precedencePayload = { agent: { id: 'sess-precedence', session: {}, cwd: 'C:\\Work\\Authoritative Agent\\' }, session: { meta: { cwd: 'C:\\Not\\ASessionCwd' }, config: { cwd: 'C:\\Not\\AConfigCwd' } }, messages: [{ role: 'user', content: 'precedence' }] }
  assert.equal(extractPreStepObservation(precedencePayload).workspaceKey, 'c:/Work/Authoritative Agent')
  // Flat public writers accept raw path spellings, normalize them to one key and resolve the same binding.
  const flat = await journal.observeUserTurn({ sessionId: 'sess-flat-normalize', workspaceKey: '  C:\\Work\\Flat Case\\Nested\\  ', text: 'Flat objective', turnId: 'flat-norm-1' }); assert.equal(flat.action, 'bind'); assert.equal(snap((s) => s.ledger.getWorkView(flat.threadId)).workspace_key, 'c:/Work/Flat Case/Nested')
  const replayFlat = await journal.observeUserTurn({ sessionId: 'sess-flat-normalize', workspaceKey: 'C:/Work//Flat Case/Nested/', text: 'Flat objective', turnId: 'flat-norm-1' }); assert.equal(replayFlat.action, 'replay'); assert.equal(replayFlat.threadId, flat.threadId); assert.equal(snap((s) => s.ledger.listEvents(flat.threadId)).length, 1)
  const claim = await journal.recordAssistantClaim({ sessionId: 'sess-flat-normalize', workspaceKey: '  C:\\Work\\Flat Case\\Nested  ', text: 'I claim this is done', claimId: 'flat-claim-1' }); assert.equal(claim.threadId, flat.threadId); assert.equal(claim.evidence.verification, 'claimed')
  const fact = await journal.observeVerifiedFact({ sessionId: 'sess-flat-normalize', workspaceKey: 'C:/Work//Flat Case/Nested/', kind: 'file_hash', payload: { path: 'docs/flat.md', sha256: 'b'.repeat(64) }, locator: 'artifact:docs/flat.md', idempotencyKey: 'flat-fact-1' }); assert.equal(fact.threadId, flat.threadId); assert.equal(fact.evidence.threadId, flat.threadId); assert.equal(fact.evidence.verification, 'verified')
  // Blank scopes never become a database key or implicitly create anything, whichever writer or extractor is used.
  await rejectsCode(journal.observeUserTurn({ sessionId: 'sess-empty-scope', workspaceKey: '   ', text: 'must reject', turnId: 'empty-1' }), INGEST_CODES.BAD_REQUEST)
  await rejectsCode(journal.openNewThread({ sessionId: 'sess-empty-scope', workspaceKey: '', text: 'must reject', turnId: 'empty-2' }), INGEST_CODES.BAD_REQUEST)
  await rejectsCode(journal.recordAssistantClaim({ sessionId: 'sess-empty-scope', workspaceKey: ' \t\n ', text: 'must reject', claimId: 'empty-3' }), INGEST_CODES.BAD_REQUEST)
  await rejectsCode(journal.observeVerifiedFact({ sessionId: 'sess-empty-scope', workspaceKey: '  ', kind: 'file_hash', payload: { path: 'docs/no.md', sha256: 'c'.repeat(64) }, locator: 'artifact:docs/no.md', idempotencyKey: 'empty-4' }), INGEST_CODES.BAD_REQUEST)
  assert.throws(() => extractPreStepObservation({ sessionId: 'sess-empty-scope', workspaceKey: '   ', text: 'must reject' }), (e) => e.code === INGEST_CODES.BAD_REQUEST)
  assert.throws(() => extractPreStepObservation({ agent: { id: 'sess-empty-scope', session: { header: { cwd: '   ' } } }, messages: [{ role: 'user', content: 'must reject' }] }), (e) => e.code === INGEST_CODES.BAD_REQUEST)
  assert.equal(snap((s) => s.ledger.listBindings({ sessionId: 'sess-empty-scope' })).length, 0); assert.equal(snap((s) => s.ledger.listBindingDecisions({ sessionId: 'sess-empty-scope' })).length, 0); assert.equal(snap((s) => s.ledger.listThreads()).filter((x) => typeof x.title === 'string' && x.title.includes('must reject')).length, 0)
})

test('M2-INGEST-18 same real turn later host step: sourcePointer/sessionEventSeq are optional audit attachments, never identity; first history is preserved and changed turn content still conflicts', async (t) => {
  const env = await openEnv(t); const { journal, snap } = env
  const sid = 'session-087ac605-7423-4165-be64-fixture-drift'
  const cwd = 'C:\\Work\\H Drift\\'; const expected = 'c:/Work/H Drift'
  const raw = '  Same real user turn objective, preserved exactly even with tool steps  '
  const session = new SessionShape({ id: 'session-instance-drift', cwd, events: new Map() })
  assert.deepEqual(session.surface.nodes, [])
  const agent = new ReactLoopAgentShape(sid, session, Object.freeze({ provider: 'fixture', model: 'fixture-model' }))
  const userMessage = Object.freeze({ id: 'msg-drift-user', role: 'user', source: Object.freeze({ kind: 'user' }), content: Object.freeze([Object.freeze(new TextPartShape(raw))]) })
  const payload = Object.freeze({ messages: Object.freeze([userMessage]), turn: 1, step: 1, signal: new AbortController().signal, agent })
  const hook = createContinuityObserveHook(journal)
  const first = await hook(payload, { actor: env.actor, payload })
  assert.equal(first.action, 'bind'); assert.equal(first.createdThread, true)
  assert.deepEqual(first.event.payload.sourcePointer, { surface: 'agent/pre-step', turn: 1, sessionEventSeq: null })
  assert.equal(first.event.sourceLogSeq, null)
  const firstAudit = snap((s) => ({ event: s.ledger.getEvent(first.event.eventId), events: s.ledger.listEvents(first.threadId), revisions: s.ledger.listRevisions(first.threadId), binding: s.ledger.getActiveBinding({ sessionId: sid, workspaceKey: expected }) }))
  const before = snap((s) => s.ledger.listEvents(first.threadId))
  // A write/read tool ran after this pre-step was written. The host surface now exposes a user event for historical inspection, but that event belongs to already-logged history and cannot backfill the current turn's provenance.
  const surfacedUserEvent = new SessionEventShape({ type: 'user/message', seq: 3, data: new SessionEventDataShape({ content: Object.freeze([Object.freeze(new TextPartShape(raw))]), source: Object.freeze({ kind: 'user' }), turn: 1 }) })
  session._events.set(3, surfacedUserEvent); session.surface = new SessionSurfaceShape([3])
  const laterPayload = Object.freeze({ ...payload, step: 2 })
  const extractedLater = extractPreStepObservation(laterPayload, {})
  assert.equal(extractedLater.sessionId, sid); assert.equal(extractedLater.workspaceKey, expected); assert.equal(extractedLater.text, raw); assert.equal(extractedLater.turnKey, 'pre-step:1')
  assert.equal(extractedLater.sourceLogSeq, null); assert.deepEqual(extractedLater.sourcePointer, { surface: 'agent/pre-step', turn: 1, sessionEventSeq: null })
  const later = await hook(laterPayload, { actor: env.actor, payload: laterPayload })
  assert.equal(later.action, 'replay'); assert.equal(later.idempotent, true); assert.equal(later.threadId, first.threadId); assert.equal(later.event.eventId, first.event.eventId)
  const after = snap((s) => ({ event: s.ledger.getEvent(first.event.eventId), events: s.ledger.listEvents(first.threadId), revisions: s.ledger.listRevisions(first.threadId), binding: s.ledger.getActiveBinding({ sessionId: sid, workspaceKey: expected }) }))
  assert.deepEqual(after.event, firstAudit.event); assert.deepEqual(after.event.payload.sourcePointer, { surface: 'agent/pre-step', turn: 1, sessionEventSeq: null }); assert.equal(after.event.sourceLogSeq, null)
  assert.deepEqual(after.events, before); assert.equal(after.events.length, 1); assert.equal(after.revisions.length, 1); assert.equal(after.binding.bindingId, firstAudit.binding.bindingId)
  // Another surface advance still replays the same trusted turn, not a second event.
  const surfacedToolEvent = new SessionEventShape({ type: 'tool/result', seq: 9, data: new SessionEventDataShape({ content: 'opaque tool result', source: Object.freeze({ kind: 'tool-result' }), turn: 1 }) })
  session._events.set(9, surfacedToolEvent); session.surface = new SessionSurfaceShape([3, 9])
  const laterAgain = await journal.observe(laterPayload, { actor: env.actor })
  assert.equal(laterAgain.action, 'replay'); assert.equal(laterAgain.event.eventId, first.event.eventId); assert.equal(snap((s) => s.ledger.listEvents(first.threadId)).length, 1)
  await rejectsCode(journal.observeUserTurn({ sessionId: sid, workspaceKey: expected, text: raw + ' altered', turnId: 'pre-step:1' }), INGEST_CODES.IDEMPOTENCY_CONFLICT)
  // The identical canonical workspace spelling still targets the same turn; session is part of the key, so another session's same turn number is independent.
  const canonicalReplay = await journal.observeUserTurn({ sessionId: sid, workspaceKey: 'C:/Work//H Drift/', text: raw, turnId: 'pre-step:1' })
  assert.equal(canonicalReplay.action, 'replay'); assert.equal(canonicalReplay.event.eventId, first.event.eventId)
  const otherSession = await journal.observeUserTurn({ sessionId: 'sess-drift-other-session', workspaceKey: expected, text: raw, turnId: 'pre-step:1' })
  assert.equal(otherSession.action, 'bind'); assert.notEqual(otherSession.threadId, first.threadId); assert.notEqual(otherSession.event.eventId, first.event.eventId)
  // A later audit pointer arriving for a turn first observed without one is ignored for identity and does not backfill history.
  const noPointerRaw = '  Following turn first observed before any optional pointer  '
  const noPointer = await journal.observeUserTurn({ sessionId: sid, workspaceKey: expected, text: noPointerRaw, turnId: 'turn-late-audit' })
  assert.equal(noPointer.action, 'existing'); assert.equal(noPointer.event.payload.sourcePointer, undefined); assert.equal(Object.hasOwn(noPointer.event.payload, 'sourcePointer'), false); assert.equal(noPointer.event.sourceLogSeq, null)
  const withLatePointer = await journal.observeUserTurn({ sessionId: sid, workspaceKey: 'C:\\Work\\H Drift\\', text: noPointerRaw, turnId: 'turn-late-audit', sourcePointer: { surface: 'late-audit', turn: 2, sessionEventSeq: 17 }, sourceLogSeq: 17, at: T0 })
  assert.equal(withLatePointer.action, 'replay'); assert.equal(withLatePointer.idempotent, true); assert.equal(withLatePointer.event.eventId, noPointer.event.eventId)
  assert.deepEqual(withLatePointer.event.payload, noPointer.event.payload); assert.equal(withLatePointer.event.sourceLogSeq, null); assert.equal(snap((s) => s.ledger.listEvents(first.threadId)).length, 2)
  // Explicit openNewThread has the same drift boundary: first pointer/log seq stay immutable on replay.
  const openTurn = { sessionId: 'sess-open-drift', workspaceKey: 'C:\\Work\\Open Drift\\', text: '  Explicit open keeps first audit pointer  ', turnId: 'open-drift-1', sourcePointer: { surface: 'explicit-first', seq: null }, sourceLogSeq: 4 }
  const opened = await journal.openNewThread(openTurn)
  assert.equal(opened.action, 'bind'); assert.equal(opened.explicitOpen, true); assert.equal(opened.createdThread, true); assert.deepEqual(opened.event.payload.sourcePointer, openTurn.sourcePointer); assert.equal(opened.event.sourceLogSeq, 4)
  const openedBefore = snap((s) => s.ledger.listEvents(opened.threadId))
  const reopenTurn = { ...openTurn, workspaceKey: 'c:/Work/Open Drift', sourcePointer: { surface: 'explicit-later', seq: 88 }, sourceLogSeq: 88, at: T0 }
  const openReplay = await journal.openNewThread(reopenTurn)
  assert.equal(openReplay.action, 'replay'); assert.equal(openReplay.idempotent, true); assert.equal(openReplay.threadId, opened.threadId); assert.equal(openReplay.event.eventId, opened.event.eventId); assert.deepEqual(openReplay.event.payload.sourcePointer, openTurn.sourcePointer); assert.equal(openReplay.event.sourceLogSeq, 4)
  assert.deepEqual(snap((s) => s.ledger.listEvents(opened.threadId)), openedBefore); assert.equal(snap((s) => s.ledger.listEvents(opened.threadId)).length, 1); assert.equal(snap((s) => s.ledger.listRevisions(opened.threadId)).length, 1)
  await rejectsCode(journal.openNewThread({ ...openTurn, text: openTurn.text + ' altered' }), INGEST_CODES.IDEMPOTENCY_CONFLICT)
  assert.equal(snap((s) => s.ledger.listEvents(opened.threadId)).length, 1)
})

test('M2-INGEST-19 crash recovery after the user event was stored with the early pointer: the later pointer must not make the backend idempotent append conflict or rewrite the first payload', async (t) => {
  const env = await openEnv(t); const { snap } = env
  const wsCrash = 'C:/Work/Drift Crash'; const cwdCrash = 'C:\\Work\\Drift Crash\\'
  // Auto-created initial thread: propose fails after appendUserEvent stored pointer without a surface seq.
  const turn = { sessionId: 'sess-drift-crash-auto', workspaceKey: wsCrash, text: '  Drift recovery must reuse the first durable user payload  ', turnId: 'turn-drift-crash-auto', sourcePointer: { surface: 'agent/pre-step', turn: 1, sessionEventSeq: null } }
  const cj = createContinuityJournal({ actor: wrappedM2Actor(env.actor, { proposeRevision: 1 }), dataDir: env.dir })
  await assert.rejects(cj.observeUserTurn(turn), (e) => e.code === 'INJECTED_CRASH')
  const partial = snap((s) => s.ledger.listThreads({ workspaceKey: wsCrash }).find((x) => x.title === turn.text.trim())); assert.ok(partial); assert.equal(partial.revisionNo, 0)
  const stored = snap((s) => s.ledger.listEvents(partial.threadId)); assert.equal(stored.length, 1); assert.deepEqual(stored[0].payload.sourcePointer, turn.sourcePointer); assert.equal(stored[0].sourceLogSeq, null)
  assert.equal(snap((s) => s.ledger.getActiveBinding({ sessionId: turn.sessionId, workspaceKey: wsCrash })), null); await cj.close()
  const j = createContinuityJournal({ actor: env.actor, dataDir: env.dir })
  const later = { ...turn, workspaceKey: cwdCrash, sourcePointer: { surface: 'agent/pre-step', turn: 1, sessionEventSeq: 23 }, sourceLogSeq: 23, at: T0 }
  const healed = await j.observeUserTurn(later)
  assert.equal(healed.action, 'replay'); assert.equal(healed.idempotent, true); assert.equal(healed.healedPartialInitialThread, true); assert.equal(healed.threadId, partial.threadId); assert.equal(healed.event.eventId, stored[0].eventId)
  assert.deepEqual(healed.event.payload, stored[0].payload); assert.deepEqual(healed.event.payload.sourcePointer, turn.sourcePointer); assert.equal(healed.event.sourceLogSeq, null)
  assert.equal(healed.revision.revisionNo, 1); assert.equal(healed.binding.threadId, partial.threadId); assert.equal(snap((s) => s.ledger.listEvents(partial.threadId)).length, 1); assert.equal(snap((s) => s.ledger.listRevisions(partial.threadId)).length, 1); assert.deepEqual(j.pendingThreadIds(), [partial.threadId]); await j.close()
  // Explicit new thread: propose fails after its event was stored; replay after pointer drift finishes creation and selection without changing the first event.
  const wsOpen = 'C:/Work/Open Drift Crash'; const openTurn = { sessionId: 'sess-drift-crash-explicit', workspaceKey: wsOpen, text: '  Explicit drift recovery preserves first payload  ', turnId: 'turn-drift-crash-explicit', sourcePointer: { surface: 'explicit-first', seq: null } }
  const cj2 = createContinuityJournal({ actor: wrappedM2Actor(env.actor, { proposeRevision: 1 }), dataDir: env.dir })
  await assert.rejects(cj2.openNewThread(openTurn), (e) => e.code === 'INJECTED_CRASH')
  const partialOpen = snap((s) => s.ledger.listThreads({ workspaceKey: wsOpen }).find((x) => x.title === openTurn.text.trim())); assert.ok(partialOpen); assert.equal(partialOpen.revisionNo, 0)
  const storedOpen = snap((s) => s.ledger.listEvents(partialOpen.threadId)); assert.equal(storedOpen.length, 1); assert.deepEqual(storedOpen[0].payload.sourcePointer, openTurn.sourcePointer); assert.equal(snap((s) => s.ledger.listBindings({ sessionId: openTurn.sessionId, workspaceKey: wsOpen, status: 'active' })).length, 0); await cj2.close()
  const j2 = createContinuityJournal({ actor: env.actor, dataDir: env.dir })
  const healedOpen = await j2.openNewThread({ ...openTurn, workspaceKey: 'C:/Work//Open Drift Crash/', sourcePointer: { surface: 'explicit-later', seq: 77 }, sourceLogSeq: 77, at: T0 })
  assert.equal(healedOpen.action, 'replay'); assert.equal(healedOpen.explicitOpen, true); assert.equal(healedOpen.healedPartialInitialThread, true); assert.equal(healedOpen.idempotent, true); assert.equal(healedOpen.threadId, partialOpen.threadId); assert.equal(healedOpen.event.eventId, storedOpen[0].eventId)
  assert.deepEqual(healedOpen.event.payload, storedOpen[0].payload); assert.deepEqual(healedOpen.event.payload.sourcePointer, openTurn.sourcePointer); assert.equal(healedOpen.event.sourceLogSeq, null)
  assert.equal(healedOpen.revision.revisionNo, 1); assert.equal(healedOpen.binding.threadId, partialOpen.threadId); assert.equal(snap((s) => s.ledger.getActiveBinding({ sessionId: openTurn.sessionId, workspaceKey: wsOpen })).threadId, partialOpen.threadId); assert.equal(snap((s) => s.ledger.listEvents(partialOpen.threadId)).length, 1); assert.equal(snap((s) => s.ledger.listRevisions(partialOpen.threadId)).length, 1); assert.deepEqual(j2.pendingThreadIds(), [partialOpen.threadId]); await j2.close()
})

test('M2-INGEST-20 sourcePointer alone is never turn identity: without an explicit trusted turn key each direct observation is a new turn, not a pointer-keyed replay', async (t) => {
  const env = await openEnv(t); const { journal, snap } = env
  const raw = '  Pointer only is audit attachment, not a turn identifier  '
  const a = await journal.observeUserTurn({ sessionId: 'sess-pointer-only', workspaceKey: WS, text: raw, sourcePointer: { surface: 'only', seq: 1 } })
  assert.equal(a.action, 'bind'); assert.equal(a.createdThread, true); assert.deepEqual(a.event.payload.sourcePointer, { surface: 'only', seq: 1 })
  const b = await journal.observeUserTurn({ sessionId: 'sess-pointer-only', workspaceKey: WS, text: raw, sourcePointer: { surface: 'only', seq: 2 } })
  assert.equal(b.action, 'existing'); assert.equal(b.threadId, a.threadId); assert.notEqual(b.event.eventId, a.event.eventId); assert.deepEqual(b.event.payload.sourcePointer, { surface: 'only', seq: 2 }); assert.equal(snap((s) => s.ledger.listEvents(a.threadId)).length, 2)
})

test('M2-INGEST-21 real agent/pre-step precedes the current user/message append: historical identical “继续” at seq 59 is never this turn', async (t) => {
  const env = await openEnv(t); const { snap } = env
  const sid = 'sess-h-real-prestep'; const cwd = 'C:\\Work\\H Real Host\\Resumed\\'; const expected = 'c:/Work/H Real Host/Resumed'
  const modelSelection = Object.freeze({ provider: 'fixture', model: 'fixture-model' })
  // Observed on the real resumed Session at agent/pre-step: 78 already-persisted events (0..77),
  // with a windowed surface ending in old history; seq 59 is the PREVIOUS turn's user/message.
  const events = new Map()
  for (let seq = 0; seq < 78; seq += 1) {
    const isUser = seq === 45 || seq === 59
    const type = isUser ? 'user/message' : seq === 75 || seq === 77 ? 'agent/inbox/spliced' : seq === 76 ? 'turn/start' : 'assistant/message'
    const content = isUser ? (seq === 59 ? '继续' : 'previous continue') : 'historical event ' + seq
    events.set(seq, new SessionEventShape({ type, seq, data: new SessionEventDataShape({ content: Object.freeze([Object.freeze(new TextPartShape(content))]), source: Object.freeze({ kind: isUser ? 'user' : 'system' }), turn: seq === 59 ? 3 : 1 }) }))
  }
  const history = Array.from({ length: 78 }, (_, seq) => events.get(seq))
  class LivePreStepSessionShape extends SessionShape {
    constructor(args) { super(args); this.seq = 78; this.log = history; this.data = { events: history } }
    snapshotEvents() { return history }
  }
  const session = new LivePreStepSessionShape({ id: 'live-session-id', cwd, events })
  session.surface = new SessionSurfaceShape([44, 45, 48, 59, 62, 64, 68])
  assert.equal(session.seq, 78); assert.equal(session.log.length, 78); assert.equal(session.data.events.length, 78); assert.equal(session.snapshotEvents().length, 78); assert.equal(session.log.at(-1).seq, 77)
  assert.deepEqual([...session.surface.nodes], [44, 45, 48, 59, 62, 64, 68]); assert.equal(session.eventAt(59).type, 'user/message'); assert.equal(session.eventAt(59).seq, 59); assert.equal(session.eventAt(59).data.content[0].text, '继续'); assert.equal(history.some((ev) => ev.seq >= 78), false)
  const agent = new ReactLoopAgentShape(sid, session, modelSelection)
  // The new turn's text exists only in the live pre-step batch. It has no session-log seq yet.
  const liveMessage = Object.freeze({ id: 'live-turn-4-not-logged', role: 'user', source: Object.freeze({ kind: 'user' }), content: Object.freeze([Object.freeze(new TextPartShape('继续'))]) })
  const payload = Object.freeze({ messages: Object.freeze([liveMessage]), turn: 4, step: 1, signal: new AbortController().signal, modelSelection, agent })
  assert.equal(Object.hasOwn(payload, 'text'), false); assert.equal(Object.hasOwn(payload, 'sourceLogSeq'), false)
  const extracted = extractPreStepObservation(payload, {})
  assert.equal(extracted.text, '继续'); assert.equal(extracted.turnKey, 'pre-step:4'); assert.equal(extracted.sourceLogSeq, null); assert.deepEqual(extracted.sourcePointer, { surface: 'agent/pre-step', turn: 4, sessionEventSeq: null })
  const { turn: omittedTurn, ...withoutTurn } = payload; assert.equal(omittedTurn, 4)
  const fallback = extractPreStepObservation(withoutTurn, {})
  assert.match(fallback.turnKey, /^raw-text:[a-f0-9]{64}$/); assert.equal(fallback.sourceLogSeq, null); assert.deepEqual(fallback.sourcePointer, { surface: 'agent/pre-step', turn: null, sessionEventSeq: null })
  // No fallback may promote an old identical user message, an inbox splice, a malformed node, or a throwing eventAt into this turn's provenance.
  class ThrowingEventSession extends LivePreStepSessionShape { eventAt() { throw new Error('historical lookup unavailable') } }
  const throwingSession = new ThrowingEventSession({ id: 'throwing-live', cwd, events }); throwingSession.surface = new SessionSurfaceShape([59, 'not-a-seq', -1])
  const throwingPayload = Object.freeze({ ...payload, agent: new ReactLoopAgentShape(sid, throwingSession, modelSelection) })
  const throwingObs = extractPreStepObservation(throwingPayload, {}); assert.equal(throwingObs.turnKey, 'pre-step:4'); assert.equal(throwingObs.sourceLogSeq, null); assert.deepEqual(throwingObs.sourcePointer, { surface: 'agent/pre-step', turn: 4, sessionEventSeq: null })
  // An ordinary already-persisted observation may still carry its real authoritative seq (old event 45). Seed the earlier bound thread only through that direct API, never through pre-step inference.
  const seeded = await env.journal.observeUserTurn({ sessionId: sid, workspaceKey: expected, text: 'previous continue', turnId: 'durable-old-45', sourcePointer: { surface: 'durable-user/message', sessionEventSeq: 45 }, sourceLogSeq: 45, at: T0 })
  assert.equal(seeded.action, 'bind'); assert.equal(seeded.createdThread, true); assert.equal(seeded.event.sourceLogSeq, 45); assert.deepEqual(seeded.event.payload.sourcePointer, { surface: 'durable-user/message', sessionEventSeq: 45 })
  const hook = createContinuityObserveHook(env.journal)
  const first = await hook(payload, { actor: env.actor, payload })
  assert.equal(first.action, 'existing'); assert.equal(first.threadId, seeded.threadId); assert.notEqual(first.event.eventId, seeded.event.eventId); assert.equal(first.event.sourceLogSeq, null); assert.deepEqual(first.event.payload.sourcePointer, { surface: 'agent/pre-step', turn: 4, sessionEventSeq: null }); assert.equal(first.revision, undefined)
  // A fresh journal/actor reopen models the next process turn: the durable thread is already bound, and the batch again contains just '继续'.
  const { journal: resumedJournal } = await env.reopen(); const resumedHook = createContinuityObserveHook(resumedJournal)
  const payloadTurn5 = Object.freeze({ ...payload, turn: 5 })
  const next = await resumedHook(payloadTurn5, { actor: env.actor, payload: payloadTurn5 })
  assert.equal(next.action, 'existing'); assert.equal(next.threadId, seeded.threadId); assert.notEqual(next.event.eventId, first.event.eventId); assert.equal(next.event.sourceLogSeq, null); assert.deepEqual(next.event.payload.sourcePointer, { surface: 'agent/pre-step', turn: 5, sessionEventSeq: null }); assert.equal(next.revision, undefined)
  let stored = snap((s) => s.ledger.listEvents(seeded.threadId))
  assert.equal(stored.length, 3); assert.deepEqual(stored.map((e) => e.sourceLogSeq), [45, null, null]); assert.deepEqual(stored.map((e) => e.payload.sourcePointer.sessionEventSeq), [45, null, null]); assert.deepEqual(stored.map((e) => e.payload.text), ['previous continue', '继续', '继续'])
  assert.deepEqual(stored.slice(1).map((e) => e.payload.sourcePointer.turn), [4, 5]); assert.equal(stored.slice(1).some((e) => e.sourceLogSeq === 59 || e.payload.sourcePointer.sessionEventSeq === 59), false)
  assert.equal(snap((s) => s.ledger.getWorkView(seeded.threadId)).goal, 'previous continue'); assert.equal(snap((s) => s.ledger.getWorkView(seeded.threadId)).revision_no, 1); assert.equal(snap((s) => s.ledger.listRevisions(seeded.threadId)).length, 1)
  const replay = await resumedHook(payloadTurn5, { actor: env.actor, payload: payloadTurn5 })
  assert.equal(replay.action, 'replay'); assert.equal(replay.idempotent, true); assert.equal(replay.event.eventId, next.event.eventId); assert.equal(replay.event.sourceLogSeq, null); assert.deepEqual(snap((s) => s.ledger.listEvents(seeded.threadId)), stored)
})
