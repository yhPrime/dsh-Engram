import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openWriterConnection, openReadOnly } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openM2Runtime } from '../persistence/m2-runtime.js';
import { openM2ReadIndex } from '../persistence/m2-read-index.js';
import { createM2Repository } from '../persistence/m2-repository.js';
import { ERROR_CODES } from '../persistence/errors.js';
import { M2_CODES } from '../persistence/m2-common.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const T0 = '2026-12-19T02:00:00.000Z';
const T1 = '2026-12-19T02:01:00.000Z';
const T2 = '2026-12-19T02:02:00.000Z';
const T3 = '2026-12-19T02:03:00.000Z';
const T4 = '2026-12-19T02:04:00.000Z';
const TEXT = sha('same continuation material');
const baseView = { goal: 'Ship ledger', constraints: ['local only'], plan: ['verify'], done: [], decisions: [], deliverables: [], blockers: [], next_steps: ['tests'] };
const retainedTempDirs = []; process.once('exit', () => { for (const d of retainedTempDirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } });
function tempDir(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m2-flows-')); retainedTempDirs.push(dir); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }); return dir }
function makeM1Dir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm2-flows-test', now: () => Date.parse(T0) }); db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'flows-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
}
const runtimeOpts = (dir, extra = {}) => ({ dataDir: dir, actor: 'm2-flows-test', actorId: 'm2-flows:pid', ...extra });
async function rejectsCode(p, code, reason) { await assert.rejects(p, (e) => { assert.equal(e.code, code, 'expected ' + code + ', got ' + e.code + ': ' + e.message); if (reason !== undefined) assert.equal(e.reason ?? e.details?.reason, reason, 'reason: ' + JSON.stringify(e.details)); return true }) }
function seeded(dir, extra = {}) { return openM2Runtime(runtimeOpts(dir, extra)) }
async function closeAfter(t, actor) { t.after(async () => { try { await actor.close() } catch {} }) }

test('M2-STORE-03 delivery scopes: material reuse, numeric/string epoch, concurrent K dedupe', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir); const actor = await seeded(dir); await closeAfter(t, actor);
  const started = await actor.m2.startThread({ threadId: 'th_d', workspaceKey: 'C:\\Work\\Delivery', title: 'D', userText: 'goal', view: baseView, at: T0 });
  const rid = started.revision.revisionId;
  const input = { sessionId: 'sess-1', contextEpoch: 7, revisionId: rid, kind: 'full', materialId: 'mat-shared-content', textSha256: TEXT, at: T0 };
  const pair = await Promise.all([actor.m2.reserveDelivery(input), actor.m2.reserveDelivery(input)]);
  assert.deepEqual(pair.map((x) => x.created).sort(), [false, true]);
  assert.equal(pair[0].delivery.deliveryId, pair[1].delivery.deliveryId);
  const d1 = pair.find((x) => x.created).delivery; assert.equal(d1.state, 'prepared'); assert.equal(d1.attempts.length, 1);
  const replay = await actor.m2.reserveDelivery({ ...input, at: T2 }); assert.equal(replay.created, false); assert.equal(replay.idempotent, true); assert.equal(replay.delivery.attempts.length, 1); assert.equal(replay.delivery.preparedAt, T0);
  await rejectsCode(actor.m2.reserveDelivery({ ...input, materialId: 'mat-other' }), M2_CODES.DELIVERY_SCOPE_CONFLICT);
  await rejectsCode(actor.m2.reserveDelivery({ ...input, kind: 'incremental' }), M2_CODES.DELIVERY_KIND_MISMATCH);
  // F1: same material content identity in another session, same-session other epoch, and string '7' vs numeric 7 are distinct K.
  for (const [label, over] of [['other-session', { sessionId: 'sess-2', contextEpoch: 7 }], ['other-epoch', { sessionId: 'sess-1', contextEpoch: 8 }], ['string-epoch', { sessionId: 'sess-1', contextEpoch: '7' }]]) {
    const r = await actor.m2.reserveDelivery({ ...input, ...over, at: T1 });
    assert.equal(r.created, true, label); assert.equal(r.delivery.state, 'prepared', label); assert.notEqual(r.delivery.deliveryId, d1.deliveryId, label); assert.equal(r.delivery.materialId, 'mat-shared-content', label); assert.equal(r.delivery.attempts.length, 1, label);
    if (label === 'string-epoch') assert.equal(r.delivery.contextEpoch, '7'); else assert.equal(typeof r.delivery.contextEpoch, 'number');
  }
  await rejectsCode(actor.m2.reserveDelivery({ ...input, sessionId: 'sess-1', contextEpoch: '7', kind: 'incremental' }), M2_CODES.DELIVERY_KIND_MISMATCH);
  // Original scope row is untouched by new scopes.
  const check = openM2ReadIndex(dir).withSnapshot((s) => s.ledger.getDelivery(d1.deliveryId)); assert.equal(check.state, 'prepared'); assert.equal(check.materialId, 'mat-shared-content'); assert.equal(check.attempts.length, 1);
});

test('M2-STORE-04 delivery evidence, five states, unknown boundary and explicit retry history', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir); const actor = await seeded(dir); await closeAfter(t, actor);
  const reader = openM2ReadIndex(dir); t.after(() => reader.close());
  const started = await actor.m2.startThread({ threadId: 'th_f', workspaceKey: 'C:\\Work\\Flow', title: 'F', userText: 'goal', view: baseView, at: T0 }); const rid = started.revision.revisionId;
  const reserve = (sessionId, contextEpoch, materialId, at) => actor.m2.reserveDelivery({ sessionId, contextEpoch, revisionId: rid, kind: 'full', materialId, textSha256: TEXT, at });
  const idOf = (d) => ({ materialId: d.materialId, textSha256: d.textSha256 });
  // prepared -> delivered -> adopted using official positive persistence/request observation only.
  const d1 = (await reserve('flow-1', 7, 'mat-flow-1', T0)).delivery;
  assert.equal(d1.state, 'prepared');
  const ack = (d, over = {}) => ({ type: 'host.ack', authority: 'official-host', persisted: true, ...idOf(d), sessionId: d.sessionId, contextEpoch: d.contextEpoch, ...over });
  const observed = (d) => ({ type: 'host.request.observed', authority: 'official-host', observedInRequest: true, ...idOf(d), sessionId: d.sessionId, contextEpoch: d.contextEpoch });
  const delivered = await actor.m2.transitionDelivery(d1.deliveryId, ack(d1), { at: T1 }); assert.equal(delivered.delivery.state, 'delivered'); assert.equal(delivered.delivery.deliveredAt, T1); assert.equal(delivered.delivery.adoptedAt, null); assert.equal(delivered.delivery.attempts.length, 2);
  const adopted = await actor.m2.transitionDelivery(d1.deliveryId, observed(d1), { at: T2 }); assert.equal(adopted.delivery.state, 'adopted'); assert.equal(adopted.delivery.adoptedAt, T2); assert.equal(adopted.delivery.attempts.length, 3); assert.deepEqual(adopted.delivery.attempts.map((x) => [x.attemptNo, x.eventType, x.fromState, x.toState]), [[1, 'operator.reserve', null, 'prepared'], [2, 'host.ack', 'prepared', 'delivered'], [3, 'host.request.observed', 'delivered', 'adopted']]);
  assert.equal(typeof adopted.delivery.attempts[1].digest, 'string'); assert.equal(adopted.delivery.attempts[1].evidence.digest, adopted.delivery.attempts[1].digest); assert.equal(adopted.delivery.attempts[1].evidenceHash, adopted.delivery.attempts[1].evidence.digest);
  await rejectsCode(actor.m2.transitionDelivery(d1.deliveryId, ack(d1), { at: T3 }), M2_CODES.DELIVERY_INVALID_TRANSITION); assert.equal((await actor.m2.getDelivery ? null : null), null);
  assert.equal((await actor.m2.reserveDelivery({ sessionId: 'flow-1', contextEpoch: 7, revisionId: rid, kind: 'full', materialId: 'mat-flow-1', textSha256: TEXT })).delivery.attempts.length, 3);
  // prepared -> unknown via transport uncertainty, repeated uncertainty is rejected with no extra attempt; positive evidence can still reconcile.
  const d2 = (await reserve('flow-2', 7, 'mat-flow-2', T0)).delivery;
  const timeout = (d) => ({ type: 'attempt.timeout', authority: 'adapter-transport', verified: false, ...idOf(d) });
  const unknown = await actor.m2.transitionDelivery(d2.deliveryId, timeout(d2), { at: T1 }); assert.equal(unknown.delivery.state, 'unknown'); assert.equal(unknown.delivery.unknownAt, T1); assert.equal(unknown.delivery.attempts.length, 2); assert.equal(unknown.delivery.deliveredAt, null);
  await rejectsCode(actor.m2.transitionDelivery(d2.deliveryId, timeout(d2), { at: T2 }), M2_CODES.DELIVERY_INVALID_TRANSITION);
  const ack2 = await actor.m2.reconcileDelivery(d2.deliveryId, ack(d2), { at: T2 }); assert.equal(ack2.delivery.state, 'delivered'); assert.equal(ack2.delivery.attempts.length, 3); assert.equal(ack2.delivery.unknownAt, T1, 'unknown_at history remains after positive reconciliation'); assert.equal(ack2.delivery.deliveredAt, T2);
  assert.equal((await actor.m2.transitionDelivery(d2.deliveryId, observed(d2), { at: T3 })).delivery.state, 'adopted');
  // failed definite rejection -> same delivery explicit retry with preserved attempts; prepared retry rejected; unknown + definite non-append -> failed.
  const d3 = (await reserve('flow-3', 0, 'mat-flow-3', T0)).delivery;
  const rejectRaw = (d) => ({ type: 'host.rejected', authority: 'official-host', notAppended: true, ...idOf(d), sessionId: d.sessionId, contextEpoch: d.contextEpoch });
  const notAppended = (d) => ({ type: 'host.not_appended', authority: 'official-host', ...idOf(d), sessionId: d.sessionId, contextEpoch: d.contextEpoch });
  const failed = await actor.m2.transitionDelivery(d3.deliveryId, rejectRaw(d3), { at: T1 }); assert.equal(failed.delivery.state, 'failed'); assert.equal(failed.delivery.failedAt, T1); assert.equal(failed.delivery.attempts.length, 2);
  structuredClone(failed.delivery.attempts);
  const retry1 = await actor.m2.retryDelivery(d3.deliveryId, { at: T2 }); assert.equal(retry1.delivery.deliveryId, d3.deliveryId); assert.equal(retry1.delivery.state, 'prepared'); assert.equal(retry1.delivery.failedAt, null); assert.equal(retry1.delivery.preparedAt, T2); assert.equal(retry1.delivery.attempts.length, 3); assert.equal(retry1.delivery.attempts[2].eventType, 'operator.explicit_retry'); assert.equal(retry1.delivery.attempts[2].authority, 'operator-control'); assert.equal(retry1.delivery.attempts[1].toState, 'failed');
  await rejectsCode(actor.m2.retryDelivery(d3.deliveryId, { at: T3 }), M2_CODES.DELIVERY_INVALID_TRANSITION);
  const againUnknown = await actor.m2.transitionDelivery(d3.deliveryId, timeout(d3), { at: T3 }); assert.equal(againUnknown.delivery.state, 'unknown'); assert.equal(againUnknown.delivery.attempts.length, 4);
  const definiteFail = await actor.m2.transitionDelivery(d3.deliveryId, notAppended(d3), { at: T4 }); assert.equal(definiteFail.delivery.state, 'failed'); assert.equal(definiteFail.delivery.failedAt, T4); assert.equal(definiteFail.delivery.attempts.length, 5);
  // Untrusted / unverified local claims never advance delivery.
  const d4 = (await reserve('flow-4', '0', 'mat-flow-4', T0)).delivery;
  for (const raw of [{ type: 'local.sent', authority: 'adapter', verified: false, ...idOf(d4) }, { type: 'hook.returned', ...idOf(d4) }, { type: 'assistant.claimed', ...idOf(d4) }]) await rejectsCode(actor.m2.transitionDelivery(d4.deliveryId, raw, { at: T1 }), M2_CODES.DELIVERY_EVIDENCE_INVALID);
  await rejectsCode(actor.m2.reconcileDelivery(d4.deliveryId, { ...timeout(d4), materialId: 'wrong-material' }, { at: T1 }), M2_CODES.DELIVERY_INVALID_TRANSITION);
  const afterBadEvidence = reader.withSnapshot((s) => s.ledger.getDelivery(d4.deliveryId)); assert.equal(afterBadEvidence.state, 'prepared'); assert.equal(afterBadEvidence.attempts.length, 1); assert.equal(afterBadEvidence.unknownAt, null);
});

test('M2-STORE-05 binding decisions, evidence audit, stale explicit selection, release and rebind', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir); const actor = await seeded(dir); await closeAfter(t, actor);
  const ws = 'C:\\Work\\Ledger'; await actor.m2.startThread({ threadId: 'th_a', workspaceKey: ws, title: 'A', userText: 'a', view: { ...baseView, goal: 'A' } }); await actor.m2.startThread({ threadId: 'th_b', workspaceKey: 'C:/Work/Ledger/', title: 'B', userText: 'b', view: { ...baseView, goal: 'B' } });
  const reader = openM2ReadIndex(dir); t.after(() => reader.close());
  const ev = reader.withSnapshot((s) => s.ledger.evaluateBinding({ sessionId: 'sess-a', workspaceKey: ws, currentUserFact: { genericContinuation: true } }));
  assert.equal(ev.decision.action, 'candidates'); assert.equal(ev.binding, null); assert.equal(ev.eligibleOpenThreads.length, 2); assert.equal(ev.eligibleOpenThreads.every((x) => x.status === 'open' && x.resumable && x.hasUnfinishedWork), true);
  const gen = await actor.m2.applyBinding({ sessionId: 'sess-a', workspaceKey: ws, currentUserFact: { genericContinuation: true } }); assert.equal(gen.decision.action, 'candidates'); assert.equal(gen.binding, null); assert.equal(gen.idempotent, true);
  const bound = await actor.m2.applyBinding({ sessionId: 'sess-a', workspaceKey: ws, currentUserFact: { explicitThreadId: 'th_a' } }); assert.equal(bound.decision.action, 'bind'); assert.equal(bound.binding.status, 'active'); assert.equal(bound.binding.threadId, 'th_a'); assert.equal(bound.idempotent, false); assert.deepEqual(bound.binding.basis.evidence, [{ source: 'explicitThreadId', threadId: 'th_a' }]);
  const b1 = bound.binding.bindingId;
  const again = await actor.m2.applyBinding({ sessionId: 'sess-a', workspaceKey: ws, currentUserFact: { explicitThreadId: 'th_a' } }); assert.equal(again.decision.action, 'existing'); assert.equal(again.binding.bindingId, b1); assert.equal(again.idempotent, true);
  const decisions = reader.withSnapshot((s) => s.ledger.listBindingDecisions({ sessionId: 'sess-a', workspaceKey: ws })); assert.ok(decisions.length >= 2); const bindDecision = decisions.find((d) => d.action === 'bind'); assert.deepEqual(bindDecision.basis.evidence, [{ source: 'explicitThreadId', threadId: 'th_a' }]);
  // Another session cannot explicitly select a thread exclusively bound elsewhere; stale candidate set is rejected without binding writes.
  const beforeDecisions = reader.withSnapshot((s) => s.ledger.listBindingDecisions({ sessionId: 'sess-b' }).length);
  await rejectsCode(actor.m2.selectBinding({ sessionId: 'sess-b', workspaceKey: ws, selectedThreadId: 'th_a', candidateThreadIds: ['th_a', 'th_b'], at: T1 }), M2_CODES.CONFLICT);
  assert.equal(reader.withSnapshot((s) => s.ledger.listBindingDecisions({ sessionId: 'sess-b' }).length), beforeDecisions); assert.equal(reader.withSnapshot((s) => s.ledger.getActiveBinding({ sessionId: 'sess-b', workspaceKey: ws })), null);
  // Existing same-session selection is idempotent and records explicit_select evidence.
  const same = await actor.m2.selectBinding({ sessionId: 'sess-a', workspaceKey: ws, selectedThreadId: 'th_a', candidateThreadIds: ['th_a', 'th_b'], at: T1 }); assert.equal(same.idempotent, true); assert.equal(same.binding.bindingId, b1);
  const selectDecision = reader.withSnapshot((s) => s.ledger.listBindingDecisions({ sessionId: 'sess-a', workspaceKey: ws }).find((d) => d.action === 'explicit_select')); assert.ok(selectDecision); assert.deepEqual(selectDecision.basis.evidence, [{ source: 'explicit-ledger-selection', threadId: 'th_a' }]);
  // Direct explicit switch while b1 is still active: insertBinding must accept the camelCase projection and release the old row in the same transaction (reviewer repro).
  const rebind = await actor.m2.selectBinding({ sessionId: 'sess-a', workspaceKey: ws, selectedThreadId: 'th_b', candidateThreadIds: ['th_a', 'th_b'], at: T3 });
  assert.equal(rebind.idempotent, false); assert.equal(rebind.binding.threadId, 'th_b'); assert.equal(rebind.binding.status, 'active'); assert.notEqual(rebind.binding.bindingId, b1);
  assert.equal(rebind.releasedBinding.bindingId, b1); assert.equal(rebind.releasedBinding.status, 'released'); assert.equal(rebind.releasedBinding.releaseReason, 'explicit-selection'); assert.equal(rebind.releasedBinding.releasedAt, T3);
  assert.equal((await actor.m2.releaseBinding(b1, { reason: 'late-release', at: T4 })).idempotent, true, 'releasing the already-released old binding is a no-op');
  assert.equal(reader.withSnapshot((s) => s.ledger.getActiveBinding({ sessionId: 'sess-a', workspaceKey: ws })).bindingId, rebind.binding.bindingId);
  assert.equal(reader.withSnapshot((s) => s.ledger.getBinding(b1)).status, 'released');
  assert.equal(reader.withSnapshot((s) => s.ledger.getBinding(rebind.binding.bindingId)).status, 'active');
  assert.equal(reader.withSnapshot((s) => s.ledger.listBindings({ sessionId: 'sess-a', workspaceKey: ws, status: 'active' })).length, 1);
  const allDecisions = reader.withSnapshot((s) => s.ledger.listBindingDecisions({ sessionId: 'sess-a', workspaceKey: ws }));
  assert.ok(allDecisions.length >= 4); assert.ok(allDecisions.every((d) => typeof d.ruleId === 'string' && d.ruleId.length > 0 && d.ruleId === d.basis.ruleId));
  const switchDecision = allDecisions.find((d) => d.action === 'explicit_select' && d.threadId === 'th_b'); assert.ok(switchDecision); assert.equal(switchDecision.ruleId, 'explicit-ledger-selection'); assert.deepEqual(switchDecision.basis.evidence, [{ source: 'explicit-ledger-selection', threadId: 'th_b' }]);
  // Reopen a fresh writer/reader over the same SQLite files: exactly old released + new active survive, decision ruleId still projected.
  await actor.close(); const reopened = await seeded(dir); await closeAfter(t, reopened);
  assert.equal((await reopened.m2.selectBinding({ sessionId: 'sess-a', workspaceKey: ws, selectedThreadId: 'th_b', candidateThreadIds: ['th_a', 'th_b'], at: T4 })).idempotent, true);
  const persisted = openM2ReadIndex(dir); t.after(() => persisted.close());
  persisted.withSnapshot((s) => { assert.equal(s.ledger.getBinding(b1).status, 'released'); assert.equal(s.ledger.getBinding(rebind.binding.bindingId).status, 'active'); assert.equal(s.ledger.getActiveBinding({ sessionId: 'sess-a', workspaceKey: ws }).bindingId, rebind.binding.bindingId); assert.ok(s.ledger.listBindingDecisions({ sessionId: 'sess-a', workspaceKey: ws }).every((d) => typeof d.ruleId === 'string' && d.ruleId === d.basis.ruleId)); });
  // Archive leaves binding/history intact and removes thread from candidates; no rules/protections are created.
  await reopened.m2.archiveThread('th_b', { reason: 'done', at: T4 }); assert.equal(reader.withSnapshot((s) => s.ledger.getBinding(rebind.binding.bindingId)).status, 'active');
  const ev2 = reader.withSnapshot((s) => s.ledger.evaluateBinding({ sessionId: 'sess-c', workspaceKey: ws, currentUserFact: { explicitThreadId: 'th_b' } })); assert.equal(ev2.decision.action === 'bind' && ev2.decision.threadId === 'th_b', false); assert.ok(ev2.eligibleOpenThreads.every((x) => x.threadId !== 'th_b'));
});

test('M2-STORE-06 real concurrent read snapshot, append-only guards and worker-crash recovery', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir); const actor = await seeded(dir, { allowTestHooks: true }); let actorClosed = false; t.after(async () => { if (!actorClosed) try { await actor.close() } catch {} });
  const started = await actor.m2.startThread({ threadId: 'th_s', workspaceKey: 'C:\\Work\\Snap', title: 'S', userText: 'snapshot', view: baseView, at: T0 }); const rev = started.revision;
  const reader = openM2ReadIndex(dir); t.after(() => reader.close());
  // Open a second real writable connection, stage an uncommitted append, start a read snapshot, then commit the other connection and prove the open snapshot stays at its original watermark.
  const raw = openWriterConnection(primaryDbPath(dir));
  try {
    raw.exec('BEGIN IMMEDIATE'); const external = createM2Repository(raw, { actor: 'external-raw-connection', now: () => Date.parse(T1) }); const ext = external.appendEvent({ threadId: 'th_s', kind: 'external_fact', source: 'test', authority: 'deterministic', payload: { external: true }, at: T1 });
    assert.equal(ext.idempotent, false);
    const snap = reader.withSnapshot((s) => { const first = s.ledger.listEvents('th_s'); const asOf = s.asOfEventSeq; raw.exec('COMMIT'); const second = s.ledger.listEvents('th_s'); return { first: first.length, second: second.length, asOf, lastIds1: first.map((x) => x.eventId), lastIds2: second.map((x) => x.eventId), goal: s.ledger.getWorkView('th_s').goal }; });
    assert.equal(snap.first, 1); assert.equal(snap.second, 1); assert.equal(snap.asOf, 1); assert.deepEqual(snap.lastIds1, snap.lastIds2); assert.equal(snap.goal, 'Ship ledger');
    const fresh = reader.withSnapshot((s) => ({ asOf: s.asOfEventSeq, events: s.ledger.listEvents('th_s').length, ext: s.ledger.getEvent(ext.event.eventId)?.kind })); assert.equal(fresh.asOf, 2); assert.equal(fresh.events, 2); assert.equal(fresh.ext, 'external_fact');
  } finally { try { raw.close() } catch {} }
  // Append-only/immutability backstops on the real database.
  const guard = openWriterConnection(primaryDbPath(dir));
  try {
    assert.throws(() => guard.prepare("UPDATE work_revisions SET content_json='{}' WHERE revision_id=?").run(rev.revisionId), /immutable|append-only/i);
    assert.throws(() => guard.prepare('DELETE FROM work_revisions WHERE revision_id=?').run(rev.revisionId), /append-only/i);
    assert.throws(() => guard.prepare("UPDATE work_events SET kind='tampered' WHERE event_id=?").run(started.event.eventId), /append-only/i);
    assert.throws(() => guard.prepare('DELETE FROM work_events WHERE event_id=?').run(started.event.eventId), /append-only/i);
    assert.equal(guard.prepare('SELECT COUNT(*) AS n FROM work_revisions WHERE revision_id=?').get(rev.revisionId).n, 1);
  } finally { guard.close() }
  await actor.close(); actorClosed = true;
  // Crash the independent worker with a pending transaction; after restart there is either no thread or exactly one complete first revision, never half.
  const crashActor = await openM2Runtime(runtimeOpts(dir, { allowTestHooks: true }));
  const pending = crashActor.m2.startThread({ threadId: 'th_crashed', workspaceKey: 'C:\\Work\\Crash', title: 'C', userText: 'crash me', view: { ...baseView, goal: 'Crash-safe' }, at: T1 });
  const killed = await crashActor.crashWorker(); const outcome = await Promise.allSettled([pending]); await killed; assert.ok(outcome[0].status === 'fulfilled' || outcome[0].status === 'rejected');
  await rejectsCode(crashActor.m2.appendEvent({ kind: 'after_crash' }), ERROR_CODES.ACTOR_DEAD); try { await crashActor.close() } catch {}
  const checkDb = openReadOnly(primaryDbPath(dir)); const integrity = checkDb.prepare('PRAGMA integrity_check').get().integrity_check; assert.equal(integrity, 'ok'); checkDb.close();
  const recovered = await openM2Runtime(runtimeOpts(dir)); let recClosed = false; t.after(async () => { if (!recClosed) try { await recovered.close() } catch {} });
  const crashRead = openM2ReadIndex(dir); t.after(() => crashRead.close());
  const state = crashRead.withSnapshot((s) => ({ threads: s.ledger.listThreads(), events: s.ledger.listEvents('th_crashed'), revs: s.ledger.listRevisions('th_crashed') }));
  const exists = state.threads.some((x) => x.threadId === 'th_crashed');
  if (exists) { assert.equal(state.revs.length, 1); assert.equal(state.revs[0].revisionNo, 1); assert.equal(state.events.length, 1); const view = crashRead.withSnapshot((s) => s.ledger.getWorkView('th_crashed')); assert.equal(view.revision_id, state.revs[0].revisionId); assert.equal(view.as_of_seq, 1); assert.equal(view.goal, 'Crash-safe'); }
  else { assert.equal(state.events.length, 0); assert.equal(state.revs.length, 0); const after = await recovered.m2.startThread({ threadId: 'th_crashed', workspaceKey: 'C:\\Work\\Crash', title: 'C', userText: 'crash me', view: { ...baseView, goal: 'Crash-safe' }, at: T2 }); assert.equal(after.idempotent, false); }
  const later = crashRead.withSnapshot((s) => s.ledger.getWorkView('th_s')); assert.equal(later.revision_no, 1); assert.equal(later.revision_id, rev.revisionId); assert.equal(later.goal, 'Ship ledger');
  assert.equal(crashRead.withSnapshot((s) => s.ledger.getWorkView('th_s').revision_no) !== undefined, true);
  await recovered.close(); recClosed = true;
});

test('M2-STORE-07 conflicting binding evidence is preserved without a top-level binding; agreeing authorities keep both sources', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir); const actor = await seeded(dir); await closeAfter(t, actor);
  const reader = openM2ReadIndex(dir); t.after(() => reader.close());
  const ws = 'C:/Work/Authorities';
  const at = '2026-12-19T03:00:00.000Z';
  await actor.m2.startThread({ threadId: 'th_a', workspaceKey: ws, title: 'A', userText: 'a', view: { ...baseView, goal: 'A' }, continuity: { resumeToken: 'token-a' }, at });
  await actor.m2.startThread({ threadId: 'th_b', workspaceKey: ws, title: 'B', userText: 'b', view: { ...baseView, goal: 'B' }, continuity: { resumeToken: 'token-b' }, at });
  const conflict = await actor.m2.applyBinding({ sessionId: 'sess-conflict', workspaceKey: ws, resumeFact: { verified: true, threadId: 'th_a' }, currentUserFact: { correction: true, explicitThreadId: 'th_b' }, at });
  assert.equal(conflict.decision.action, 'none'); assert.equal(conflict.decision.ruleId, 'R10-NONE-CONFLICTING-RESUME-AUTHORITIES'); assert.equal(conflict.binding, null); assert.equal(conflict.idempotent, true);
  assert.deepEqual(conflict.decision.evidence, [{ source: 'verifiedResume', threadId: 'th_a' }, { source: 'explicitThreadId', threadId: 'th_b' }]);
  const stored = reader.withSnapshot((s) => s.ledger.listBindingDecisions({ sessionId: 'sess-conflict', workspaceKey: ws })); assert.equal(stored.length, 1); assert.equal(stored[0].action, 'none'); assert.equal(stored[0].decisionId, conflict.decisionId); assert.deepEqual(stored[0].basis.evidence, [{ source: 'verifiedResume', threadId: 'th_a' }, { source: 'explicitThreadId', threadId: 'th_b' }]); assert.equal(reader.withSnapshot((s) => s.ledger.getActiveBinding({ sessionId: 'sess-conflict', workspaceKey: ws })), null);
  const readConflict = reader.withSnapshot((s) => s.ledger.evaluateBinding({ sessionId: 'sess-conflict', workspaceKey: ws, resumeFact: { verified: true, threadId: 'th_a' }, currentUserFact: { correction: true, explicitThreadId: 'th_b' } })); assert.equal(readConflict.binding, null); assert.equal(readConflict.decision.action, 'none'); assert.deepEqual(readConflict.decision.evidence, conflict.decision.evidence);
  const agreeing = await actor.m2.applyBinding({ sessionId: 'sess-agree', workspaceKey: ws, resumeFact: { verified: true, threadId: 'th_a' }, currentUserFact: { explicitThreadId: 'th_a', genericContinuation: true }, at });
  assert.equal(agreeing.decision.action, 'bind'); assert.equal(agreeing.binding.threadId, 'th_a'); assert.equal(agreeing.idempotent, false); assert.deepEqual(agreeing.binding.basis.evidence, [{ source: 'verifiedResume', threadId: 'th_a' }, { source: 'explicitThreadId', threadId: 'th_a' }]);
  const b = reader.withSnapshot((s) => s.ledger.getActiveBinding({ sessionId: 'sess-agree', workspaceKey: ws })); assert.deepEqual(b.basis.evidence, agreeing.binding.basis.evidence);
});
