import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openWriterConnection, openReadOnly, readSchemaVersion } from '../persistence/driver.js';
import { migrateDatabase, schemaSummary } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, readStoreState, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openM2Runtime } from '../persistence/m2-runtime.js';
import { openM2ReadIndex } from '../persistence/m2-read-index.js';
import { M2_CHECKSUM } from '../persistence/m2-migrations.js';
import { M2_OP_NAMES } from '../persistence/m2-ops.js';
import { ERROR_CODES } from '../persistence/errors.js';
import { M2_CODES } from '../persistence/m2-common.js';
import { openWriteActor } from '../persistence/write-actor.js';
import { openReadIndex } from '../persistence/read-index.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const T0 = '2026-12-19T02:00:00.000Z';
const retainedTempDirs = []; process.once('exit', () => { for (const d of retainedTempDirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } });
function tempDir(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m2-store-')); retainedTempDirs.push(dir); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }); return dir }
function makeM1Dir(dir, generation = 'm2-store-gen') {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm2-store-test', now: () => Date.parse(T0) });
  db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation, schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
}
const runtimeOpts = (dir) => ({ dataDir: dir, actor: 'm2-store-test', actorId: 'm2-store:pid' });
const baseView = { goal: 'Ship local ledger', constraints: ['local only'], plan: ['verify'], done: [], decisions: [], deliverables: [], blockers: [], next_steps: ['run tests'] };
async function rejectsCode(p, code) { await assert.rejects(p, (e) => { assert.equal(e.code, code, 'expected ' + code + ', got ' + e.code + ': ' + e.message); return true }) }

test('M2-STORE-01 explicit v1 -> v2 activation, marker upgrade, reopen and M1 refusal', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir);
  // Before upgrade an M1 backend stays usable; after upgrade M1 actors refuse v2.
  const actor = await openM2Runtime(runtimeOpts(dir));
  let closed = false; t.after(async () => { if (!closed) await actor.close() });
  assert.equal(actor.markerUpgradedTo, 2);
  const st = await actor.stats(); assert.equal(st.schemaVersion, 2); for (const name of M2_OP_NAMES) assert.ok(st.ops.includes(name), 'missing op ' + name);
  assert.equal(readStoreState(dir).schemaVersion, 2); assert.equal(readStoreState(dir).generation, 'm2-store-gen');
  const read = openM2ReadIndex(dir); t.after(() => read.close());
  assert.deepEqual(read.status(), { backend: 'sqlite', dbPath: primaryDbPath(dir), generation: 'm2-store-gen', schemaVersion: 2, asOfSeq: 0, asOfEventSeq: 0, asOfChangeSeq: 0 });
  await actor.close(); closed = true;
  const raw = openReadOnly(primaryDbPath(dir)); const summary = schemaSummary(raw);
  assert.equal(summary.schemaVersion, 2); assert.equal(summary.latestVersion, 2); assert.equal(summary.applied[1].checksum, M2_CHECKSUM); assert.match(M2_CHECKSUM, /^[0-9a-f]{64}$/);
  const objs = raw.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all().map((x) => x.type + ':' + x.name);
  for (const required of ['table:work_threads','table:work_events','table:work_evidence_refs','table:work_revision_candidates','table:work_revisions','table:work_deliveries','table:work_delivery_attempts','table:work_bindings','table:work_binding_decisions','table:protections','table:l0_objects']) assert.ok(objs.includes(required), required);
  for (const forbidden of ['table:rules','table:deliverables','table:work_sessions','table:continuation_cards']) assert.ok(!objs.includes(forbidden), forbidden);
  const auditBefore = Number(raw.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n); raw.close();
  await rejectsCode(openWriteActor({ ...runtimeOpts(dir), actor: 'm1-only-after-upgrade' }), ERROR_CODES.SCHEMA_TOO_NEW);
  assert.throws(() => openReadIndex(dir), (e) => [ERROR_CODES.NOT_SQLITE, ERROR_CODES.SCHEMA_TOO_NEW, ERROR_CODES.SCHEMA_MISMATCH].includes(e.code));
  const again = await openM2Runtime(runtimeOpts(dir)); const st2 = await again.stats(); assert.equal(st2.schemaVersion, 2); assert.equal(again.markerUpgradedTo, undefined); await again.close();
  const raw2 = openReadOnly(primaryDbPath(dir)); const auditAfter = Number(raw2.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n); raw2.close(); assert.equal(auditAfter, auditBefore, 'reopen must not append migration audit');
});

test('M2-STORE-02 first user revision, deterministic evidence, incremental commit, idempotent/stale CAS, no-op rejection', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir); const actor = await openM2Runtime(runtimeOpts(dir)); let closed = false; t.after(async () => { if (!closed) await actor.close() });
  const started = await actor.m2.startThread({ threadId: 'th_alpha', workspaceKey: 'C:\\Work\\Alpha', title: 'A', userText: 'Ship it locally', view: baseView });
  assert.equal(started.idempotent, false); assert.equal(started.revision.revisionNo, 1); assert.equal(started.revision.origin, 'user'); assert.equal(started.revision.authority, 'user'); assert.equal(started.revision.view.goal, 'Ship local ledger'); assert.deepEqual(started.revision.view.done, []); assert.deepEqual(started.revision.sourceEventIds, [started.event.eventId]);
  const r1 = started.revision; const v1 = await actor.m2.startThread({ threadId: 'th_alpha', workspaceKey: 'C:/Work/Alpha', title: 'A', userText: 'Ship it locally', view: baseView }); assert.equal(v1.idempotent, true);
  // An assistant claim can be stored only as claimed evidence, never accepted as deterministic verification.
  const a1 = await actor.m2.appendEvent({ threadId: 'th_alpha', kind: 'assistant_message', source: 'assistant', authority: 'assistant', payload: { text: 'all done' } });
  const claimed = await actor.m2.addEvidence({ evidenceId: 'ev_claim', threadId: 'th_alpha', kind: 'assistant.claim', sourceEventId: a1.event.eventId, locator: 'chat:1', verification: 'claimed' });
  assert.equal(claimed.evidence.verification, 'claimed');
  await rejectsCode(actor.m2.addEvidence({ threadId: 'th_alpha', kind: 'assistant.done', sourceEventId: a1.event.eventId, verifiedByEventId: a1.event.eventId, locator: 'chat:1', contentHash: sha('done'), verification: 'verified' }), M2_CODES.EVIDENCE_UNVERIFIED);
  const noEvidence = await actor.m2.proposeRevision('th_alpha', { view: { ...baseView, done: [{ id: 'd1', text: 'Tests pass' }] }, origin: 'agent', authority: 'assistant' });
  await rejectsCode(actor.m2.commitRevision(noEvidence.candidate.candidateId, { at: T0 }), M2_CODES.EVIDENCE_UNVERIFIED);
  assert.equal((await actor.stats()).schemaVersion, 2);
  // Deterministic events: file_write and test_result are verifiers only for their own thread.
  const fw = await actor.m2.appendEvent({ threadId: 'th_alpha', kind: 'file_write', source: 'tool', authority: 'deterministic', payload: { path: 'out/ledger.json', sha256: sha('artifact') } });
  const tr = await actor.m2.appendEvent({ threadId: 'th_alpha', kind: 'test_result', source: 'tool', authority: 'deterministic', payload: { exitCode: 0, passed: 3, failed: 0 } });
  const evFile = await actor.m2.addEvidence({ evidenceId: 'ev_file', threadId: 'th_alpha', kind: 'artifact', sourceEventId: fw.event.eventId, locator: 'out/ledger.json', contentHash: sha('artifact'), verification: 'verified', verifiedByEventId: fw.event.eventId, at: T0 });
  const evTest = await actor.m2.addEvidence({ evidenceId: 'ev_test', threadId: 'th_alpha', kind: 'test', sourceEventId: tr.event.eventId, locator: 'test:ledger:3', verification: 'verified', verifiedByEventId: tr.event.eventId, at: T0 });
  assert.equal(evTest.evidence.verification, 'verified');
  const view2 = { ...baseView, plan: ['verify', 'ship'], done: [{ id: 'd1', text: 'Tests pass', status: 'completed', verification: 'verified', evidenceRefs: ['ev_test'] }], deliverables: [{ id: 'deliv1', path: 'out/ledger.json', status: 'completed', evidenceRefs: [{ evidenceId: 'ev_file' }] }] };
  const rejectedCandidate = await actor.m2.proposeRevision('th_alpha', { view: view2, evidenceRefIds: ['ev_test', 'ev_file'], origin: 'agent', authority: 'assistant', idempotencyKey: 'propose-2' });
  const replay = await actor.m2.proposeRevision('th_alpha', { view: view2, evidenceRefIds: ['ev_test', 'ev_file'], origin: 'agent', authority: 'assistant', idempotencyKey: 'propose-2' }); assert.equal(replay.idempotent, true); assert.equal(replay.candidate.candidateId, rejectedCandidate.candidate.candidateId);
  await rejectsCode(actor.m2.proposeRevision('th_alpha', { view: { ...view2, goal: 'Different' }, evidenceRefIds: ['ev_test', 'ev_file'], origin: 'agent', authority: 'assistant', idempotencyKey: 'propose-2' }), M2_CODES.IDEMPOTENCY_CONFLICT);
  const committed = await actor.m2.commitRevision(rejectedCandidate.candidate.candidateId, { at: T0 }); assert.equal(committed.idempotent, false); assert.equal(committed.revision.revisionNo, 2); assert.equal(committed.revision.parentRevisionId, r1.revisionId); assert.notEqual(committed.revision.revisionHash, r1.revisionHash);
  const commitAgain = await actor.m2.commitRevision(rejectedCandidate.candidate.candidateId, { at: T0 }); assert.equal(commitAgain.idempotent, true); assert.equal(commitAgain.revision.revisionId, committed.revision.revisionId);
  // A no-op candidate cannot produce an empty revision and leaves the prior revision current.
  const noop = await actor.m2.proposeRevision('th_alpha', { view: view2, evidenceRefIds: ['ev_test', 'ev_file'] }); await rejectsCode(actor.m2.commitRevision(noop.candidate.candidateId), M2_CODES.CONFLICT);
  await actor.m2.rejectCandidate(noop.candidate.candidateId, { reason: 'noop' }); await rejectsCode(actor.m2.commitRevision(noop.candidate.candidateId), M2_CODES.CONFLICT);
  // A candidate based on an older revision cannot overwrite the newer target.
  const late = await actor.m2.proposeRevision('th_alpha', { view: { ...view2, plan: ['verify', 'ship', 'late'] }, evidenceRefIds: ['ev_test', 'ev_file'] });
  const view3 = { ...view2, goal: 'Ship local ledger v2' }; const third = await actor.m2.proposeRevision('th_alpha', { view: view3, evidenceRefIds: ['ev_test', 'ev_file'] }); const c3 = await actor.m2.commitRevision(third.candidate.candidateId, { at: T0 }); assert.equal(c3.revision.revisionNo, 3);
  await rejectsCode(actor.m2.commitRevision(late.candidate.candidateId, { at: T0 }), M2_CODES.CANDIDATE_STALE);
  await rejectsCode(actor.m2.proposeRevision('th_alpha', { view: view3, expectedBase: r1.revisionId }), M2_CODES.CANDIDATE_STALE);
  // Another open thread in the same workspace is legal.
  const second = await actor.m2.startThread({ threadId: 'th_beta', workspaceKey: 'C:\\Work\\Alpha', title: 'B', userText: 'Another goal', view: { ...baseView, goal: 'Second thread' } }); assert.equal(second.thread.status, 'open');
  const read = openM2ReadIndex(dir); t.after(() => read.close());
  const snap = read.withSnapshot((s) => ({ st: { asOfSeq: s.asOfSeq, generation: s.generation }, view: s.ledger.getWorkView('th_alpha'), revisions: s.ledger.listRevisions('th_alpha'), threads: s.ledger.listThreads({ workspaceKey: 'C:/Work/Alpha' }) }));
  assert.equal(snap.view.revision_no, 3); assert.equal(snap.view.goal, 'Ship local ledger v2'); assert.equal(snap.view.done[0].evidenceRefs[0], 'ev_test'); assert.deepEqual(snap.revisions.map((x) => x.revisionNo), [1, 2, 3]); assert.equal(snap.threads.length, 2); assert.ok(snap.st.asOfSeq >= 5); assert.equal(snap.st.generation, 'm2-store-gen');
  assert.equal(snap.view.revision_id, c3.revision.revisionId);
  await actor.m2.archiveThread('th_beta', { reason: 'done' }); await rejectsCode(actor.m2.proposeRevision('th_beta', { view: baseView }), M2_CODES.THREAD_ARCHIVED);
  await actor.close(); closed = true;
});
