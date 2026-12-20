import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWriterConnection } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, readStoreState, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openM4Runtime } from '../persistence/m4-runtime.js';
import { M4_PERSISTENCE_OPS } from '../persistence/m4-ops.js';
import {
  createTaskContinuityStore, openTaskContinuityStore, TaskContinuityStoreError,
  TASK_CONTINUITY_STORE_CODES, TASK_CONTINUITY_OP_NAMES, TASK_CONTINUITY_EVENT_KIND,
  TASK_CONTINUITY_RECEIPT_VERSION, TASK_CONTINUITY_STORE_VERSION
} from '../v14/task-continuity-store.js';
import { createVerifiedEvidence, TaskContinuityError, TASK_CONTINUITY_CODES } from '../v14/task-continuity.js';

const T0 = '2026-12-20T10:00:00.000Z';
const TTL = 600000;
const at = (offset) => new Date(Date.parse(T0) + offset).toISOString();
const roots = [];
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
function makeDir(t, withStore = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-v14-tc-store-')); roots.push(dir);
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  if (withStore) {
    fs.mkdirSync(dir, { recursive: true });
    const db = openWriterConnection(primaryDbPath(dir));
    migrateDatabase(db, { appliedBy: 'v14-tc-store-test', now: () => Date.parse(T0) }); db.close();
    writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'v14-tc-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
  }
  return dir;
}
const openActor = (dir, extra = {}) => openM4Runtime({ dataDir: dir, actor: 'v14-tc-store-test', actorId: 'v14-tc-store:test', ...extra });
const scopeOf = (sessionId, workspaceKey, threadId) => ({ sessionId, workspaceKey, threadId });
async function rejectsWith(p, code) { await assert.rejects(p, (e) => { assert.equal(e.code, code, 'expected ' + code + ', got ' + e.code + ': ' + e.message); return true; }); }
function readDb(dir, fn) { const db = openWriterConnection(primaryDbPath(dir)); try { return fn(db); } finally { db.close(); } }
function eventCount(dir) { return readDb(dir, (db) => Number(db.prepare('SELECT COUNT(*) AS n FROM work_events').get().n)); }

test('V14-TC-STORE-01 trusted structured start persists in work_events, canonical scope, projection and shared-close behavior', async (t) => {
  const dir = makeDir(t); let actor = await openActor(dir); t.after(async () => { if (actor) try { await actor.close(); } catch {} });
  const store = createTaskContinuityStore({ actor });
  assert.throws(() => createTaskContinuityStore({ actor: { request() {}, close() {} } }), (e) => e.code === TASK_CONTINUITY_STORE_CODES.NOT_READY);
  assert.throws(() => createTaskContinuityStore(null), (e) => e.code === TASK_CONTINUITY_STORE_CODES.BAD_REQUEST);
  const stats = await actor.stats(); assert.equal(stats.schemaVersion, 5); for (const op of TASK_CONTINUITY_OP_NAMES) assert.ok(stats.ops.includes(op), 'missing op ' + op);
  for (const op of Object.keys(M4_PERSISTENCE_OPS)) assert.ok(stats.ops.includes(op), 'existing M4 op missing from registry: ' + op);
  await rejectsWith(store.getSnapshot(null), TASK_CONTINUITY_CODES.BAD_REQUEST);
  const s = scopeOf(' sess-1 ', ' C:\\Work\\Case\\ ', ' th-1 ');
  const input = { sessionId: s.sessionId, workspaceKey: s.workspaceKey, threadId: s.threadId, turnId: ' t1 ', at: at(0), directive: { type: 'start', goal: 'Ship durable task continuity', steps: [{ id: 's1', text: 'Run tests', requires: { kind: 'test_result', name: 'unit-suite' } }, { id: 's2', text: 'Commit change', requires: { kind: 'commit' } }], blockers: ['review'] } };
  const applied = await store.recordDirective(input, { ttlMs: TTL });
  assert.equal(applied.status, 'applied'); assert.equal(applied.idempotent, false); assert.equal(applied.persisted, true); assert.equal(applied.turnId, 't1'); assert.match(applied.taskId, /^tc_[0-9a-f]{32}$/); assert.equal(applied.logSeq, 1); assert.match(applied.eventId, /^evt_tc_[0-9a-f]{64}$/); assert.ok(Object.isFrozen(applied));
  const canonicalScope = scopeOf('sess-1', 'c:/Work/Case', 'th-1');
  const snap = await store.getSnapshot(s); assert.equal(snap.found, true); assert.equal(snap.hasState, true); assert.equal(snap.logSeq, 1); assert.deepEqual(snap.scope, canonicalScope); assert.equal(snap.state.turns.length, 1); assert.ok(Object.isFrozen(snap.state.turns[0]));
  assert.equal((await store.getSnapshot({ ...s, workspaceKey: 'c:/Work//Case/' })).logSeq, 1);
  const p = await store.project({ ...s, now: at(1000), ttlMs: TTL }); assert.equal(p.status, 'active'); assert.equal(p.task.taskId, applied.taskId); assert.equal(p.task.goal, 'Ship durable task continuity'); assert.equal(p.task.progress.totalSteps, 2); assert.equal(p.task.progress.verifiedStepCount, 0); assert.deepEqual(p.task.blockers, ['review']); assert.equal(p.task.generation, 1);
  await store.close(); await store.close(); await rejectsWith(store.getSnapshot(s), TASK_CONTINUITY_STORE_CODES.CLOSED); await rejectsWith(store.recordDirective(input, { ttlMs: TTL }), TASK_CONTINUITY_STORE_CODES.CLOSED);
  assert.equal((await actor.stats()).schemaVersion, 5); // shared actor was not closed
  await actor.close(); actor = null;
  readDb(dir, (db) => {
    const rows = db.prepare('SELECT * FROM work_events').all(); assert.equal(rows.length, 1); const row = rows[0];
    assert.equal(row.kind, TASK_CONTINUITY_EVENT_KIND); assert.equal(row.thread_id, null); assert.equal(row.workspace_key, 'c:/Work/Case'); assert.equal(row.source, 'trusted-host'); assert.equal(row.authority, 'trusted-host'); assert.match(row.payload_hash, /^[0-9a-f]{64}$/); assert.match(row.request_hash, /^[0-9a-f]{64}$/);
    const receipt = JSON.parse(row.payload_json); assert.equal(receipt.receiptVersion, TASK_CONTINUITY_RECEIPT_VERSION); assert.equal(receipt.status, 'applied'); assert.equal(receipt.turnId, 't1'); assert.deepEqual(receipt.scope, canonicalScope); assert.match(receipt.turnFingerprint, /^[0-9a-f]{64}$/);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM work_threads').get().n), 0, 'continuity receipts never create bindable work threads'); assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM work_bindings').get().n), 0);
    assert.throws(() => db.prepare('UPDATE work_events SET authority=? WHERE event_id=?').run('model', row.event_id));
    assert.throws(() => db.prepare('DELETE FROM work_events WHERE event_id=?').run(row.event_id));
  });
  assert.equal(store.version, TASK_CONTINUITY_STORE_VERSION);
});

test('V14-TC-STORE-02 explicit activation gate, owned runtime restart, and close is not hot erase', async (t) => {
  const legacy = makeDir(t, false);
  await rejectsWith(openTaskContinuityStore({ dataDir: legacy, actor: 'v14-own' }), TASK_CONTINUITY_STORE_CODES.NOT_READY);
  assert.equal(fs.existsSync(path.join(legacy, 'engram.sqlite3')), false); assert.equal(readStoreState(legacy).backend, 'legacy');
  const dir = makeDir(t);
  const store = await openTaskContinuityStore({ dataDir: dir, actor: 'v14-own', actorId: 'v14-own:test' });
  const s = scopeOf('sess-own', 'C:\\Work\\Own', 'th-own');
  const turn = { turnId: 'own-1', ...s, at: at(0), directive: { type: 'start', goal: 'Survive owned runtime restart' } };
  const r = await store.recordDirective(turn, { ttlMs: TTL }); assert.equal(r.status, 'applied'); assert.equal(r.logSeq, 1);
  await store.close();
  await rejectsWith(store.getSnapshot(s), TASK_CONTINUITY_STORE_CODES.CLOSED);
  assert.equal(eventCount(dir), 1);
  const reopened = await openTaskContinuityStore({ dataDir: dir, actor: 'v14-own-2', actorId: 'v14-own:test-2' });
  try {
    const snap = await reopened.getSnapshot(s); assert.equal(snap.found, true); assert.equal(snap.logSeq, 1); assert.equal(snap.state.turns.length, 1); assert.equal(snap.state.turns[0].directive.goal, 'Survive owned runtime restart');
    const p = await reopened.project({ ...s, now: at(1000), ttlMs: TTL }); assert.equal(p.status, 'active'); assert.equal(p.task.goal, 'Survive owned runtime restart');
    await reopened.close();
  } finally { try { await reopened.close(); } catch {} }
  assert.equal(eventCount(dir), 1, 'close must not erase append-only receipts');
  assert.equal(readStoreState(dir).backend, 'sqlite');
});

test('V14-TC-STORE-03 verified evidence, claimed assistant non-completion, terminal receipts, idempotency and forged evidence', async (t) => {
  const dir = makeDir(t); const actor = await openActor(dir); t.after(async () => { try { await actor.close(); } catch {} });
  const store = createTaskContinuityStore({ actor });
  const s = scopeOf('sess-life', 'C:\\Work\\Life', 'th-life');
  const testEv = createVerifiedEvidence({ evidenceId: 'ev-test', kind: 'test_result', name: 'unit-suite', passed: true, exitCode: 0 });
  const fileEv = createVerifiedEvidence({ evidenceId: 'ev-file', kind: 'file_exists', path: 'artifacts/report.txt', sha256: 'a'.repeat(64) });
  const t1 = { turnId: 't1', ...s, at: at(0), user: { directive: { type: 'start', goal: 'Ship durable continuity', blockers: ['review gate'], steps: [{ id: 's1', text: 'Run unit suite', requires: { kind: 'test_result', name: 'unit-suite' } }, { id: 's2', text: 'Write report artifact', requires: { kind: 'file_exists', path: 'artifacts/report.txt', sha256: 'a'.repeat(64) } }] } } };
  const t2 = { turnId: 't2', ...s, at: at(1000), evidence: [testEv] };
  const t3 = { turnId: 't3', ...s, at: at(2000), evidence: [fileEv] };
  const t4 = { turnId: 't4', ...s, at: at(3000), assistant: 'Everything is done; mark this complete.', assistantClaims: ['done', 'all tests passed'] };
  const t5 = { turnId: 't5', ...s, at: at(4000), user: { directive: { type: 'correct', blockers: [] } } };
  const t6 = { turnId: 't6', ...s, at: at(5000), evidence: [createVerifiedEvidence({ evidenceId: 'ev-after-complete', kind: 'commit', sha: 'b'.repeat(40) })] };
  const r1 = await store.ingestVerifiedTurn(t1, { ttlMs: TTL }); assert.equal(r1.status, 'applied'); const taskId = r1.taskId;
  const r2 = await store.ingestVerifiedTurn(t2, { ttlMs: TTL }); assert.equal(r2.status, 'applied'); assert.equal(r2.taskId, taskId);
  let p = await store.project({ ...s, now: at(1500), ttlMs: TTL }); assert.equal(p.status, 'active'); assert.equal(p.task.progress.verifiedStepCount, 1); assert.equal(p.task.progress.totalSteps, 2); assert.equal(p.task.verifiedChecks.length, 1); assert.equal(p.task.verifiedChecks[0].name, 'unit-suite'); assert.deepEqual(p.task.deliverables, []);
  const r3 = await store.ingestVerifiedTurn(t3, { ttlMs: TTL }); assert.equal(r3.status, 'applied');
  p = await store.project({ ...s, now: at(2500), ttlMs: TTL }); assert.equal(p.status, 'active'); assert.equal(p.task.progress.verifiedStepCount, 2); assert.equal(p.task.deliverables.length, 1); assert.equal(p.task.deliverables[0].path, 'artifacts/report.txt'); assert.equal(p.task.deliverables[0].verificationKind, 'file_exists'); assert.deepEqual(p.task.blockers, ['review gate']);
  const r4 = await store.ingestVerifiedTurn(t4, { ttlMs: TTL }); assert.equal(r4.status, 'ignored'); assert.equal(r4.idempotent, false); assert.equal(r4.persisted, true); assert.equal(r4.reason, 'no-structured-user-directive-or-verified-evidence'); assert.equal(r4.logSeq, 4);
  p = await store.project({ ...s, now: at(3500), ttlMs: TTL }); assert.equal(p.status, 'active', 'assistant self-report must never complete or verify anything'); assert.equal(p.task.progress.verifiedStepCount, 2); assert.deepEqual(p.task.blockers, ['review gate']);
  const r4b = await store.ingestVerifiedTurn({ ...t4, assistant: 'Different ignored wording' }, { ttlMs: TTL }); assert.equal(r4b.status, 'idempotent'); assert.equal(r4b.originalStatus, 'ignored'); assert.equal(r4b.reason, r4.reason); assert.equal(r4b.logSeq, 4); assert.equal(r4b.persisted, false);
  await rejectsWith(store.ingestVerifiedTurn({ ...t4, at: at(3100) }, { ttlMs: TTL }), TASK_CONTINUITY_CODES.IDEMPOTENCY_CONFLICT);
  const r5 = await store.ingestVerifiedTurn(t5, { ttlMs: TTL }); assert.equal(r5.status, 'applied'); assert.equal(r5.taskId, taskId);
  p = await store.project({ ...s, now: at(4500), ttlMs: TTL }); assert.equal(p.status, 'none'); assert.equal(p.reason, 'completed'); assert.equal(p.task, null);
  const snapDone = await store.getSnapshot(s); assert.equal(snapDone.state.turns.length, 4); assert.equal(snapDone.logSeq, 5); assert.equal(snapDone.state.turns[3].directive.blockers.length, 0);
  const r6 = await store.ingestVerifiedTurn(t6, { ttlMs: TTL }); assert.equal(r6.status, 'ignored'); assert.equal(r6.reason, 'task-completed'); assert.equal(r6.persisted, true); assert.equal(r6.logSeq, 6);
  p = await store.project({ ...s, now: at(5500), ttlMs: TTL }); assert.equal(p.status, 'none'); assert.equal(p.reason, 'completed'); assert.equal((await store.getSnapshot(s)).state.turns.length, 4, 'terminal task ignores later evidence');
  const forged = { turnId: 'forged-evidence', ...s, at: at(5600), evidence: [{ evidenceId: 'ev-fake', kind: 'commit', sha: 'c'.repeat(40) }] };
  await rejectsWith(store.ingestVerifiedTurn(forged, { ttlMs: TTL }), TASK_CONTINUITY_CODES.UNTRUSTED_EVIDENCE);
  await rejectsWith(store.ingestVerifiedTurn({ ...t2, turnId: 'bad-ttl' }, {}), TASK_CONTINUITY_CODES.INVALID_TTL);
  const replay1 = await store.ingestVerifiedTurn(t1, { ttlMs: TTL }); assert.equal(replay1.status, 'idempotent'); assert.equal(replay1.originalStatus, 'applied'); assert.equal(replay1.idempotent, true); assert.equal(replay1.persisted, false); assert.equal(replay1.logSeq, 1); assert.equal(replay1.taskId, taskId); assert.equal(replay1.eventId, r1.eventId);
  await rejectsWith(store.ingestVerifiedTurn({ ...t2, at: at(2500) }, { ttlMs: TTL }), TASK_CONTINUITY_CODES.IDEMPOTENCY_CONFLICT);
  assert.equal((await store.getSnapshot(s)).logSeq, 6, 'replays, conflicts, forged evidence and invalid TTL add no receipts');
  await store.close(); await actor.close();
  assert.equal(eventCount(dir), 6);
  readDb(dir, (db) => { const statuses = db.prepare('SELECT json_extract(payload_json, ?) AS status FROM work_events ORDER BY log_seq').all('$.status').map((r) => r.status); assert.deepEqual(statuses, ['applied', 'applied', 'applied', 'ignored', 'applied', 'ignored']); });
});

test('V14-TC-STORE-04 generation correction hides old deliverables, stale turns cannot regress, old-generation evidence cannot satisfy new goal', async (t) => {
  const dir = makeDir(t); const actor = await openActor(dir); t.after(async () => { try { await actor.close(); } catch {} });
  const store = createTaskContinuityStore({ actor }); const s = scopeOf('sess-gen', 'C:\\Work\\Gen', 'th-gen');
  const start = await store.recordDirective({ turnId: 'g1', ...s, at: at(0), directive: { type: 'start', goal: 'Old goal', blockers: ['hold'], steps: [{ id: 'old', text: 'Produce old artifact', requires: { kind: 'file_exists', path: 'artifacts/old.txt' } }] } }, { ttlMs: TTL }); assert.equal(start.status, 'applied');
  const oldEv = await store.ingestVerifiedTurn({ turnId: 'g2', ...s, at: at(1000), evidence: [createVerifiedEvidence({ evidenceId: 'ev-old', kind: 'file_exists', path: 'artifacts/old.txt' })] }, { ttlMs: TTL }); assert.equal(oldEv.status, 'applied'); assert.equal(oldEv.taskId, start.taskId);
  let p = await store.project({ ...s, now: at(1500), ttlMs: TTL }); assert.equal(p.task.generation, 1); assert.equal(p.task.progress.verifiedStepCount, 1); assert.equal(p.task.deliverables.length, 1); assert.equal(p.task.deliverables[0].path, 'artifacts/old.txt');
  const corr = await store.recordDirective({ turnId: 'g3', ...s, at: at(3000), directive: { type: 'correct', goal: 'New corrected goal', steps: [{ id: 'n1', text: 'Run new suite', requires: { kind: 'test_result', name: 'new-suite' } }] } }, { ttlMs: TTL }); assert.equal(corr.status, 'applied'); assert.equal(corr.taskId, start.taskId);
  p = await store.project({ ...s, now: at(3500), ttlMs: TTL }); assert.equal(p.status, 'active'); assert.equal(p.task.taskId, start.taskId); assert.equal(p.task.goal, 'New corrected goal'); assert.equal(p.task.generation, 2); assert.equal(p.task.goalVersion, 2); assert.equal(p.task.progress.totalSteps, 1); assert.equal(p.task.progress.verifiedStepCount, 0); assert.deepEqual(p.task.nextSteps.map((x) => x.id), ['n1']); assert.deepEqual(p.task.deliverables, []); assert.deepEqual(p.task.verifiedChecks, []); assert.deepEqual(p.task.blockers, []);
  const stale = { turnId: 'g-stale', ...s, at: at(2500), evidence: [createVerifiedEvidence({ evidenceId: 'ev-stale', kind: 'file_exists', path: 'artifacts/old.txt' })] };
  await rejectsWith(store.ingestVerifiedTurn(stale, { ttlMs: TTL }), TASK_CONTINUITY_CODES.STALE_TURN);
  assert.equal((await store.getSnapshot(s)).logSeq, 3); assert.equal((await store.getSnapshot(s)).state.turns.length, 3);
  const oldAfter = await store.ingestVerifiedTurn({ turnId: 'g4', ...s, at: at(4000), evidence: [createVerifiedEvidence({ evidenceId: 'ev-old-after', kind: 'file_exists', path: 'artifacts/old.txt' })] }, { ttlMs: TTL }); assert.equal(oldAfter.status, 'applied'); assert.equal(oldAfter.taskId, start.taskId);
  p = await store.project({ ...s, now: at(4500), ttlMs: TTL }); assert.equal(p.task.generation, 2); assert.equal(p.task.progress.verifiedStepCount, 0); assert.deepEqual(p.task.deliverables, []); assert.deepEqual(p.task.nextSteps.map((x) => x.id), ['n1']);
  const fresh = await store.ingestVerifiedTurn({ turnId: 'g5', ...s, at: at(5000), evidence: [createVerifiedEvidence({ evidenceId: 'ev-new', kind: 'test_result', name: 'new-suite', passed: true, exitCode: 0 })] }, { ttlMs: TTL }); assert.equal(fresh.status, 'applied'); assert.equal(fresh.taskId, start.taskId);
  p = await store.project({ ...s, now: at(5500), ttlMs: TTL }); assert.equal(p.status, 'none'); assert.equal(p.reason, 'completed');
  await store.close(); await actor.close();
  assert.equal(eventCount(dir), 5, 'stale turn leaves no receipt and is not persisted');
});

test('V14-TC-STORE-05 scope isolation, canonical workspace equivalence, TTL expiry and clock skew', async (t) => {
  const dir = makeDir(t); const actor = await openActor(dir); t.after(async () => { try { await actor.close(); } catch {} });
  const store = createTaskContinuityStore({ actor });
  const a = scopeOf('sess-A', 'C:\\Work\\One\\', 'th-shared'); const b = scopeOf('sess-B', 'c:/Work/One', 'th-shared'); const c = scopeOf('sess-A', 'D:\\Work\\Two', 'th-shared'); const unknown = scopeOf('sess-A', 'C:\\Work\\One', 'th-unknown');
  const rA = await store.recordDirective({ turnId: 'start-shared', ...a, at: at(0), directive: { type: 'start', goal: 'Goal A', steps: [{ text: 'continue A only' }] } }, { ttlMs: 10000 });
  const rB = await store.recordDirective({ turnId: 'start-shared', ...b, at: at(1000), directive: { type: 'start', goal: 'Goal B' } }, { ttlMs: 10000 });
  const rC = await store.recordDirective({ turnId: 'start-shared', ...c, at: at(0), directive: { type: 'start', goal: 'Goal C' } }, { ttlMs: 10000 });
  for (const r of [rA, rB, rC]) assert.equal(r.status, 'applied'); assert.equal(new Set([rA.taskId, rB.taskId, rC.taskId]).size, 3, 'same turnId/threadId in different scopes creates distinct tasks');
  const cont = await store.recordDirective({ turnId: 'a-continue', ...a, at: at(2000), directive: { type: 'continue' } }, { ttlMs: 10000 }); assert.equal(cont.status, 'applied'); assert.equal(cont.taskId, rA.taskId);
  const cancel = await store.recordDirective({ turnId: 'c-cancel', ...c, at: at(1000), directive: { type: 'cancel' } }, { ttlMs: 10000 }); assert.equal(cancel.status, 'applied');
  const snapA = await store.getSnapshot(a); assert.equal(snapA.logSeq, 4); assert.equal(snapA.state.turns.length, 2); assert.deepEqual(snapA.state.turns.map((x) => x.sessionId), ['sess-A', 'sess-A']); assert.deepEqual(snapA.state.turns.map((x) => x.workspaceKey), ['c:/Work/One', 'c:/Work/One']);
  const snapB = await store.getSnapshot(b); assert.equal(snapB.logSeq, 2); assert.equal(snapB.state.turns.length, 1); assert.equal(snapB.state.turns[0].workspaceKey, 'c:/Work/One');
  assert.equal((await store.getSnapshot({ ...a, workspaceKey: 'c:/Work//One' })).logSeq, 4, 'canonical spelling variants address the same scope');
  const pA = await store.project({ ...a, now: at(5000), ttlMs: 10000 }); assert.equal(pA.status, 'active'); assert.equal(pA.task.goal, 'Goal A'); assert.equal(pA.task.lastActivityAt, at(2000)); assert.equal(pA.task.expiresAt, at(12000));
  const pB = await store.project({ ...b, now: at(5000), ttlMs: 10000 }); assert.equal(pB.status, 'active'); assert.equal(pB.task.goal, 'Goal B'); assert.equal(pB.task.lastActivityAt, at(1000)); assert.equal(pB.task.expiresAt, at(11000), 'A continuation must not refresh B');
  const pC = await store.project({ ...c, now: at(5000), ttlMs: 10000 }); assert.equal(pC.status, 'none'); assert.equal(pC.reason, 'cancelled'); assert.equal(pC.task, null);
  assert.equal((await store.project({ ...unknown, now: at(5000), ttlMs: 10000 })).status, 'none'); assert.equal((await store.project({ ...unknown, now: at(5000), ttlMs: 10000 })).reason, 'no-task');
  assert.equal((await store.project({ ...a, now: at(11999), ttlMs: 10000 })).status, 'active');
  const expired = await store.project({ ...a, now: at(12000), ttlMs: 10000 }); assert.equal(expired.status, 'none'); assert.equal(expired.reason, 'expired'); assert.equal(expired.task, null);
  assert.equal((await store.project({ ...b, now: at(11000), ttlMs: 10000 })).status, 'none');
  await rejectsWith(store.project({ ...a, now: at(1999), ttlMs: 10000 }), TASK_CONTINUITY_CODES.CLOCK_SKEW);
  await store.close(); await actor.close(); assert.equal(eventCount(dir), 5);
});

function commitGate(base) {
  let arrived = 0; let release; const gate = new Promise((resolve) => { release = resolve; });
  return { make() { return { m4: base.m4, m2: base.m2, close: (...args) => base.close(...args), request: async (req) => { if (req.op === 'v14.task_continuity.commit') { arrived += 1; if (arrived === 2) release(); await gate; } return base.request(req); } }; } };
}

test('V14-TC-STORE-06 deterministic concurrent CAS: two different starts both survive; same-turn race yields one receipt and one idempotent result', async (t) => {
  const dir = makeDir(t); const actor = await openActor(dir); t.after(async () => { try { await actor.close(); } catch {} });
  const s = scopeOf('sess-race', 'C:\\Work\\Race', 'th-race');
  const gate = commitGate(actor); const storeA = createTaskContinuityStore({ actor: gate.make() }); const storeB = createTaskContinuityStore({ actor: gate.make() });
  const [ra, rb] = await Promise.all([
    storeA.recordDirective({ turnId: 'race-a', ...s, at: at(0), directive: { type: 'start', goal: 'Concurrent goal A' } }, { ttlMs: TTL }),
    storeB.recordDirective({ turnId: 'race-b', ...s, at: at(0), directive: { type: 'start', goal: 'Concurrent goal B' } }, { ttlMs: TTL })
  ]);
  assert.equal(ra.status, 'applied'); assert.equal(rb.status, 'applied'); assert.notEqual(ra.logSeq, rb.logSeq); assert.deepEqual([ra.logSeq, rb.logSeq].sort((x, y) => x - y), [1, 2]);
  const snap = await storeA.getSnapshot(s); assert.equal(snap.logSeq, 2); assert.equal(snap.state.turns.length, 2); assert.deepEqual(snap.state.turns.map((x) => x.turnId).sort(), ['race-a', 'race-b']); assert.match(snap.state.turns[1].directive.goal, /^Concurrent goal /);
  await storeA.close(); await storeB.close(); await actor.close(); assert.equal(eventCount(dir), 2, 'CAS retry preserves both updates instead of lost-update overwrite');
  const dir2 = makeDir(t); const actor2 = await openActor(dir2); t.after(async () => { try { await actor2.close(); } catch {} });
  const s2 = scopeOf('sess-race', 'C:\\Work\\Race', 'th-same'); const gate2 = commitGate(actor2); const one = createTaskContinuityStore({ actor: gate2.make() }); const two = createTaskContinuityStore({ actor: gate2.make() });
  const same = { turnId: 'race-same', ...s2, at: at(0), directive: { type: 'start', goal: 'Only one receipt for same turn' } };
  const [r1, r2] = await Promise.all([one.recordDirective(same, { ttlMs: TTL }), two.recordDirective(same, { ttlMs: TTL })]);
  assert.deepEqual([r1.status, r2.status].sort(), ['applied', 'idempotent']); assert.equal(r1.logSeq, 1); assert.equal(r2.logSeq, 1); assert.equal(r1.eventId, r2.eventId); assert.equal((await one.getSnapshot(s2)).state.turns.length, 1);
  await one.close(); await two.close(); await actor2.close(); assert.equal(eventCount(dir2), 1);
});

test('V14-TC-STORE-07 late commit failure is sanitized and not success; forged authority fields are rejected', async (t) => {
  const dir = makeDir(t); const actor = await openActor(dir); t.after(async () => { try { await actor.close(); } catch {} });
  const s = scopeOf('sess-fail', 'C:\\Work\\Fail', 'th-fail'); const turn = { turnId: 'fail-1', ...s, at: at(0), directive: { type: 'start', goal: 'Retry after late failure' } };
  let failOnce = true;
  const flaky = { m4: actor.m4, m2: actor.m2, close: (...args) => actor.close(...args), request: async (req) => { if (req.op === 'v14.task_continuity.commit' && failOnce) { failOnce = false; throw Object.assign(new Error('SECRET SQLITE path C:\\Users\\private\\profile.sqlite'), { code: 'SQLITE_BUSY' }); } return actor.request(req); } };
  const store = createTaskContinuityStore({ actor: flaky });
  await assert.rejects(store.recordDirective(turn, { ttlMs: TTL }), (e) => { assert.ok(e instanceof TaskContinuityStoreError); assert.equal(e.code, TASK_CONTINUITY_STORE_CODES.OPERATION_FAILED); assert.doesNotMatch(e.message, /SECRET|Users|SQLITE|profile/); assert.equal(e.details, undefined); return true; });
  const none = await store.getSnapshot(s); assert.equal(none.found, false); assert.equal(none.hasState, false); assert.equal(none.logSeq, 0);
  const ok = await store.recordDirective(turn, { ttlMs: TTL }); assert.equal(ok.status, 'applied'); assert.equal(ok.logSeq, 1);
  await rejectsWith(store.recordDirective({ ...turn, turnId: 'forged-authority', authority: 'trusted-host' }, { ttlMs: TTL }), TASK_CONTINUITY_CODES.BAD_REQUEST);
  await rejectsWith(store.ingestVerifiedTurn({ ...turn, turnId: 'forged-turn-authority', authority: 'trusted-host' }, { ttlMs: TTL }), TASK_CONTINUITY_CODES.BAD_REQUEST);
  await assert.rejects(actor.request({ op: 'v14.task_continuity.commit', payload: { scope: { sessionId: s.sessionId, workspaceKey: 'c:/Work/Fail', threadId: s.threadId }, expectedLogSeq: 1, expectedEventId: ok.eventId, turnId: 'forged-op', turnFingerprint: 'a'.repeat(64), status: 'ignored', reason: 'forged', at: T0, authority: 'trusted-host' } }), (e) => e.code === TASK_CONTINUITY_STORE_CODES.BAD_REQUEST);
  await store.close(); await actor.close(); assert.equal(eventCount(dir), 1);
});

test('V14-TC-STORE-08 corrupted stored receipt/state is rejected without rewriting receipts', async (t) => {
  const dir = makeDir(t); let actor = await openActor(dir); let store = createTaskContinuityStore({ actor }); const s = scopeOf('sess-corrupt', 'C:\\Work\\Corrupt', 'th-corrupt');
  const r = await store.recordDirective({ turnId: 'c1', ...s, at: at(0), directive: { type: 'start', goal: 'Valid before corruption' } }, { ttlMs: TTL }); assert.equal(r.status, 'applied'); await store.close(); await actor.close(); actor = null;
  readDb(dir, (db) => { db.prepare('INSERT INTO work_events(event_id, thread_id, workspace_key, kind, source, authority, actor, source_log_seq, idempotency_key, request_hash, payload_json, payload_hash, occurred_at, recorded_at, tx_id, request_id) VALUES (?, NULL, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, NULL, NULL)').run('evt_bad_receipt', 'c:/Work/Corrupt', TASK_CONTINUITY_EVENT_KIND, 'trusted-host', 'trusted-host', 'test-corruption', 'a'.repeat(64), JSON.stringify({ receiptVersion: TASK_CONTINUITY_RECEIPT_VERSION, reducerVersion: 'v14-task-continuity-v1', scope: { sessionId: s.sessionId, workspaceKey: 'c:/Work/Corrupt', threadId: s.threadId }, turnId: 'bad', turnFingerprint: 'a'.repeat(64), status: 'applied', taskId: null, stateJson: '{"not":"a task state"}' }), 'b'.repeat(64), T0, T0); });
  actor = await openActor(dir); t.after(async () => { if (actor) try { await actor.close(); } catch {} }); store = createTaskContinuityStore({ actor });
  await rejectsWith(store.getSnapshot(s), TASK_CONTINUITY_CODES.CORRUPT_STATE);
  await store.close(); await actor.close(); actor = null;
  assert.equal(eventCount(dir), 2, 'read path does not rewrite or delete evidence log rows');
});

test('V14-TC-STORE-09 receipt lookup exposes only durable identity and occurred_at per scope', async (t) => {
  const dir = makeDir(t); let actor = await openActor(dir); let store = createTaskContinuityStore({ actor });
  t.after(async () => { try { if (store) await store.close(); } catch {} try { if (actor) await actor.close(); } catch {} });
  const s = scopeOf('sess-lookup', 'C:\\Work\\Lookup', 'th-lookup');
  const applied = await store.recordDirective({ ...s, turnId: 'lookup-applied', at: at(1000), directive: { type: 'start', goal: 'Lookup stable timestamps' } }, { ttlMs: TTL });
  assert.equal(applied.status, 'applied');
  const ignored = await store.recordDirective({ ...scopeOf('sess-lookup-ignored', 'C:\\Work\\Lookup-ignored', 'th-lookup'), turnId: 'lookup-ignored', at: at(2000), directive: { type: 'correct', goal: 'No active task yet' } }, { ttlMs: TTL });
  assert.equal(ignored.status, 'ignored');
  const si = scopeOf('sess-lookup-ignored', 'C:\\Work\\Lookup-ignored', 'th-lookup');
  const a = await store.getReceipt(s, 'lookup-applied');
  assert.equal(a.found, true); assert.equal(a.receipt.occurredAt, at(1000)); assert.equal(a.receipt.status, 'applied');
  assert.equal(a.receipt.originalStatus, 'applied'); assert.equal(a.receipt.taskId, applied.taskId); assert.equal(a.receipt.logSeq, applied.logSeq); assert.equal(a.receipt.eventId, applied.eventId);
  assert.equal(Object.isFrozen(a), true); assert.equal(Object.isFrozen(a.receipt), true);
  const g = await store.getReceipt(si, 'lookup-ignored');
  assert.equal(g.found, true); assert.equal(g.receipt.occurredAt, at(2000)); assert.equal(g.receipt.status, 'ignored'); assert.equal(g.receipt.originalStatus, 'ignored');
  assert.equal(g.receipt.taskId, null); assert.equal(g.receipt.reason, ignored.reason); assert.equal(g.receipt.logSeq, ignored.logSeq); assert.equal(g.receipt.eventId, ignored.eventId);
  // A turnId is namespaced by the full authoritative scope; lookup never reinterprets it as a turn in another scope.
  assert.equal((await store.getReceipt(scopeOf('sess-other', s.workspaceKey, s.threadId), 'lookup-applied')).found, false);
  assert.equal((await store.getReceipt(scopeOf(s.sessionId, 'C:\\Work\\Other-Lookup', s.threadId), 'lookup-applied')).found, false);
  assert.equal((await store.getReceipt(scopeOf(s.sessionId, s.workspaceKey, 'th-other'), 'lookup-applied')).found, false);
  assert.equal((await store.getReceipt(s, 'lookup-never-written')).found, false);
  await rejectsWith(store.getReceipt(s, ''), TASK_CONTINUITY_CODES.BAD_REQUEST);
  await rejectsWith(store.getReceipt(null, 'lookup-applied'), TASK_CONTINUITY_CODES.BAD_REQUEST);
  await rejectsWith(store.getReceipt(s, 7), TASK_CONTINUITY_CODES.BAD_REQUEST);
  await store.close();
  await rejectsWith(store.getReceipt(s, 'lookup-applied'), TASK_CONTINUITY_STORE_CODES.CLOSED);
  await store.close(); await actor.close(); store = null; actor = null;
  assert.equal(eventCount(dir), 2);
});
