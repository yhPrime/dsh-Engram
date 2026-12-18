import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openWriterConnection } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openM2Runtime } from '../persistence/m2-runtime.js';
import { openM2ReadIndex } from '../persistence/m2-read-index.js';
import { M2_CODES } from '../persistence/m2-common.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const T0 = '2026-12-19T03:00:00.000Z';
const baseView = { goal: 'old goal', constraints: ['local only'], plan: ['verify'], done: [], decisions: [], deliverables: [], blockers: [], next_steps: ['tests'] };
const retainedTempDirs = []; process.once('exit', () => { for (const d of retainedTempDirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } });
function tempDir(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m2-evidence-')); retainedTempDirs.push(dir); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }); return dir }
function makeM1Dir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm2-evidence-test', now: () => Date.parse(T0) }); db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'evidence-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
}
const opts = (dir) => ({ dataDir: dir, actor: 'm2-evidence-test', actorId: 'm2-evidence:pid' });
async function rejectsCode(p, code, reason) { await assert.rejects(p, (e) => { assert.equal(e.code, code, 'expected ' + code + ', got ' + e.code + ': ' + e.message); if (reason !== undefined) assert.equal(e.reason ?? e.details?.reason, reason, 'reason: ' + JSON.stringify(e.details)); return true }) }
async function setup(t, extra = baseView) {
  const dir = tempDir(t); makeM1Dir(dir); const actor = await openM2Runtime(opts(dir)); t.after(async () => { try { await actor.close() } catch {} });
  const started = await actor.m2.startThread({ threadId: 'th_ev', workspaceKey: 'C:\\Work\\Evidence', title: 'Evidence', userText: 'goal', view: extra, at: T0 });
  const reader = openM2ReadIndex(dir); t.after(() => { try { reader.close() } catch {} });
  const view = () => reader.withSnapshot((s) => s.ledger.getWorkView('th_ev'));
  return { dir, actor, started, reader, view };
}
function doneView(done, deliverables = []) { return { ...baseView, done, deliverables }; }

test('M2-STORE-08 deterministic evidence requires explicit successful payloads, not event kind alone (R05)', async (t) => {
  const { actor, view } = await setup(t);
  const append = (kind, payload, extra = {}) => actor.m2.appendEvent({ threadId: 'th_ev', kind, source: extra.source ?? 'tool', authority: extra.authority ?? 'deterministic', payload, at: T0, ...extra });
  const verify = async (label, kind, payload, extra = {}) => {
    const ev = await append(kind, payload, extra);
    return actor.m2.addEvidence({ evidenceId: 'ev_' + label, threadId: 'th_ev', kind: 'fact.' + kind, sourceEventId: ev.event.eventId, locator: 'locator:' + label, verification: 'verified', verifiedByEventId: ev.event.eventId, at: T0 });
  };
  // Positive deterministic facts: exit 0 with no failures, or file/verification/commit identities with no negative payload fields.
  const okTest = await verify('test_ok', 'test_result', { command: 'node --test', exitCode: 0, passed: 3, failed: 0 });
  assert.equal(okTest.evidence.verification, 'verified');
  const okMinimal = await verify('test_min', 'test_result', { exitCode: 0 });
  assert.equal(okMinimal.evidence.verification, 'verified');
  const okCmd = await verify('cmd_ok', 'command_result', { command: 'node check.mjs', exitCode: 0, ok: true });
  assert.equal(okCmd.evidence.verification, 'verified');
  const okExec = await verify('exec_ok', 'execution_result', { exitCode: 0, stdout: 'ok' });
  assert.equal(okExec.evidence.verification, 'verified');
  const artifactHash = sha('artifact bytes');
  const okWrite = await actor.m2.addEvidence({ evidenceId: 'ev_write_ok', threadId: 'th_ev', kind: 'artifact', sourceEventId: (await append('file_write', { path: 'out/a.txt', sha256: artifactHash })).event.eventId, locator: 'out/a.txt', contentHash: artifactHash, verification: 'verified', verifiedByEventId: (await append('artifact_verified', { artifact: 'out/a.txt', artifactHash, ok: true })).event.eventId, at: T0 });
  assert.equal(okWrite.evidence.verification, 'verified');
  // Same stored hash mismatch is still rejected.
  const badHashEvent = await append('file_write', { path: 'out/b.txt', sha256: sha('other') });
  await rejectsCode(actor.m2.addEvidence({ threadId: 'th_ev', kind: 'artifact', sourceEventId: badHashEvent.event.eventId, locator: 'out/b.txt', contentHash: artifactHash, verification: 'verified', verifiedByEventId: badHashEvent.event.eventId }), M2_CODES.EVIDENCE_UNVERIFIED, 'content-hash-mismatch');
  // Negative/malformed/contradictory/unknown facts all fail closed.
  const negatives = [
    ['exit1', 'test_result', { exitCode: 1, passed: 0, failed: 2 }],
    ['counts_failed', 'test_result', { exitCode: 0, passed: 3, failed: 1 }],
    ['zero_tests', 'test_result', { exitCode: 0, passed: 0, failed: 0 }],
    ['exit2', 'command_result', { command: 'node check.mjs', exitCode: 2, ok: false }],
    ['ok_false', 'command_result', { exitCode: 0, ok: false }],
    ['denied', 'command_result', { exitCode: 0, denied: true }],
    ['timeout', 'test_result', { exitCode: 0, passed: 2, failed: 0, timedOut: true }],
    ['status_failed', 'test_result', { exitCode: 0, passed: 3, failed: 0, status: 'failed' }],
    ['string_exit', 'test_result', { exitCode: '0', passed: 3, failed: 0 }],
    ['bad_counter', 'test_result', { exitCode: 0, passed: '3', failed: 0 }],
    ['contradict_exit', 'test_result', { exitCode: 0, exit_code: 2, passed: 3, failed: 0 }],
    ['contradict_total', 'test_result', { exitCode: 0, passed: 3, failed: 0, total: 2 }],
    ['missing_exit', 'command_result', { ok: true }],
    ['missing_success', 'execution_result', { stdout: 'ok' }],
    ['signal', 'command_result', { exitCode: 0, signal: 'SIGKILL' }],
    ['write_error', 'file_write', { path: 'out/c.txt', sha256: artifactHash, error: 'EACCES' }],
    ['write_malformed', 'file_write', { sha256: artifactHash }],
    ['hash_not_matched', 'file_hash', { sha256: artifactHash, matched: false }],
  ];
  for (const [label, kind, payload] of negatives) await rejectsCode(verify('neg_' + label, kind, payload), M2_CODES.EVIDENCE_UNVERIFIED);
  // Both source and verifier are checked. A fabricated authority or assistant-authored tool-result kind is not deterministic.
  const failedSource = await append('test_result', { exitCode: 1, passed: 0, failed: 2 });
  const okVerifier = await append('command_result', { exitCode: 0, ok: true });
  await rejectsCode(actor.m2.addEvidence({ threadId: 'th_ev', kind: 'fact.failed-source', sourceEventId: failedSource.event.eventId, locator: 'x', verification: 'verified', verifiedByEventId: okVerifier.event.eventId }), M2_CODES.EVIDENCE_UNVERIFIED, 'source-negative:failed');
  const okSource = await append('test_result', { exitCode: 0, passed: 2, failed: 0 });
  await rejectsCode(actor.m2.addEvidence({ threadId: 'th_ev', kind: 'fact.failed-verifier', sourceEventId: okSource.event.eventId, locator: 'x', verification: 'verified', verifiedByEventId: failedSource.event.eventId }), M2_CODES.EVIDENCE_UNVERIFIED, 'verifier-negative:failed');
  const assistantFact = await append('test_result', { exitCode: 0, passed: 2, failed: 0 }, { source: 'assistant', authority: 'assistant' });
  await rejectsCode(actor.m2.addEvidence({ threadId: 'th_ev', kind: 'fact.assistant', sourceEventId: assistantFact.event.eventId, locator: 'x', verification: 'verified', verifiedByEventId: assistantFact.event.eventId }), M2_CODES.EVIDENCE_UNVERIFIED, 'source-non-deterministic-authority');
  // Failed observation may still be retained honestly as failed, but cannot become completion proof.
  const failed = await actor.m2.appendEvent({ threadId: 'th_ev', kind: 'test_result', source: 'tool', authority: 'deterministic', payload: { exitCode: 1, passed: 0, failed: 2 }, at: T0 });
  const storedFailed = await actor.m2.addEvidence({ evidenceId: 'ev_honest_failed', threadId: 'th_ev', kind: 'test.failed', sourceEventId: failed.event.eventId, locator: 'tests', verification: 'failed', verifiedByEventId: failed.event.eventId, at: T0 });
  assert.equal(storedFailed.evidence.verification, 'failed');
  const cand = await actor.m2.proposeRevision('th_ev', { view: doneView([{ id: 'd', text: 'all tests pass', status: 'completed', verification: 'verified', evidenceRefs: ['ev_honest_failed'] }]), evidenceRefIds: ['ev_honest_failed'], at: T0 });
  await rejectsCode(actor.m2.commitRevision(cand.candidate.candidateId, { at: T0 }), M2_CODES.EVIDENCE_UNVERIFIED);
  assert.equal((await view()).revision_no, 1);
});

test('M2-STORE-09 commit gate revalidates source/verifier events even if a stored row claims verified', async (t) => {
  const { dir, actor, reader, view: readView } = await setup(t);
  const failed = await actor.m2.appendEvent({ threadId: 'th_ev', kind: 'test_result', source: 'tool', authority: 'deterministic', payload: { exitCode: 1, passed: 0, failed: 2 }, at: T0 });
  await actor.close();
  // Simulate a legacy/corrupted row bypassing addEvidence: verified flag says yes, durable payload says exit 1.
  const raw = openWriterConnection(primaryDbPath(dir));
  raw.prepare('INSERT INTO work_evidence_refs(evidence_id, thread_id, kind, source_event_id, source_log_seq, locator, content_hash, verification, verified_by_event_id, superseded_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?)').run('ev_forged_verified', 'th_ev', 'test.forged', failed.event.eventId, failed.event.logSeq, 'tests', 'verified', failed.event.eventId, T0, T0);
  raw.close();
  const reopened = await openM2Runtime(opts(dir)); t.after(async () => { try { await reopened.close() } catch {} });
  const claimedView = doneView([{ id: 'false-green', text: 'tests pass', status: 'completed', verification: 'verified', evidenceRefs: ['ev_forged_verified'] }]);
  const proposed = await reopened.m2.proposeRevision('th_ev', { view: claimedView, evidenceRefIds: ['ev_forged_verified'], at: T0 });
  await rejectsCode(reopened.m2.commitRevision(proposed.candidate.candidateId, { at: T0 }), M2_CODES.EVIDENCE_UNVERIFIED);
  const read = (fn) => reader.withSnapshot(fn);
  const after = read((s) => s.ledger.getWorkView('th_ev')); assert.equal(after.revision_no, 1); assert.equal(after.done.length, 0);
  assert.equal(read((s) => s.ledger.getCandidate(proposed.candidate.candidateId)).status, 'pending');
  // Also re-checked when verified evidence is attached but not used by a done/deliverable item.
  const attachedOnly = await reopened.m2.proposeRevision('th_ev', { view: { ...baseView, next_steps: ['changed attachment only'] }, evidenceRefIds: ['ev_forged_verified'], at: T0 });
  await rejectsCode(reopened.m2.commitRevision(attachedOnly.candidate.candidateId, { at: T0 }), M2_CODES.EVIDENCE_UNVERIFIED);
  assert.equal(read((s) => s.ledger.getWorkView('th_ev')).revision_no, 1);
});

test('M2-STORE-10 user correction supersedes the current revision, preserves history, and rejects stale/double supersession (R04)', async (t) => {
  const { actor, reader, view: viewOf } = await setup(t);
  const read = (fn) => reader.withSnapshot(fn);
  const first = viewOf(); assert.equal(first.revision_no, 1);
  const inc = await actor.m2.proposeRevision('th_ev', { view: { ...baseView, plan: ['verify', 'ship'] }, origin: 'agent', authority: 'assistant', at: T0 });
  const r2 = (await actor.m2.commitRevision(inc.candidate.candidateId, { at: T0 })).revision;
  assert.equal(r2.revisionNo, 2); assert.equal(r2.supersedesRevisionId, null);
  const correctedView = { ...baseView, goal: 'corrected goal', constraints: ['local only', 'use the corrected scope'], plan: ['re-plan'] };
  const correction = await actor.m2.proposeRevision('th_ev', { view: correctedView, origin: 'user_correction', authority: 'user', at: T0 });
  const r3 = (await actor.m2.commitRevision(correction.candidate.candidateId, { at: T0 })).revision;
  assert.equal(r3.revisionNo, 3); assert.equal(r3.parentRevisionId, r2.revisionId); assert.equal(r3.supersedesRevisionId, r2.revisionId); assert.equal(r3.origin, 'user_correction'); assert.equal(r3.authority, 'user'); assert.equal(r3.supersededByRevisionId, null);
  let view = viewOf();
  assert.equal(view.goal, 'corrected goal'); assert.equal(view.revision_id, r3.revisionId); assert.equal(view.revision_no, 3); assert.equal(view.supersedes_revision_id, r2.revisionId);
  const history = read((s) => s.ledger.listRevisions('th_ev')); assert.deepEqual(history.map((r) => r.revisionNo), [1, 2, 3]);
  assert.equal(history[0].supersededByRevisionId, null); assert.equal(history[1].view.goal, 'old goal'); assert.deepEqual(history[1].view.plan, ['verify', 'ship']);
  assert.equal(history[1].supersededByRevisionId, r3.revisionId); assert.equal(history[2].supersededByRevisionId, null);
  // Propose a correction candidate against r3, then let a normal agent revision advance the thread first.
  const stale = await actor.m2.proposeRevision('th_ev', { view: { ...correctedView, goal: 'late stale correction' }, origin: 'user_correction', authority: 'user', at: T0 });
  assert.equal(stale.candidate.baseRevisionId, r3.revisionId);
  const normal = await actor.m2.proposeRevision('th_ev', { view: { ...correctedView, next_steps: ['run verification'] }, origin: 'agent', authority: 'assistant', at: T0 });
  const r4 = (await actor.m2.commitRevision(normal.candidate.candidateId, { at: T0 })).revision; assert.equal(r4.parentRevisionId, r3.revisionId); assert.equal(r4.supersedesRevisionId, null);
  // stale base: correction candidate was proposed against r3, but r4 already advanced the thread; it must not write back or mark anything.
  await rejectsCode(actor.m2.commitRevision(stale.candidate.candidateId, { at: T0 }), M2_CODES.CANDIDATE_STALE);
  view = viewOf(); assert.equal(view.revision_id, r4.revisionId); assert.equal(view.goal, 'corrected goal'); assert.equal(view.revision_no, 4);
  const afterStale = read((s) => s.ledger.listRevisions('th_ev')); assert.deepEqual(afterStale.map((r) => r.revisionNo), [1, 2, 3, 4]); assert.equal(afterStale[3].supersededByRevisionId, null);
  // Trying to mark an already superseded revision again is rejected without new writes.
  const double = await actor.m2.proposeRevision('th_ev', { view: { ...correctedView, goal: 'double supersede attempt' }, origin: 'user_correction', authority: 'user', at: T0 });
  await rejectsCode(actor.m2.commitRevision(double.candidate.candidateId, { at: T0, supersedesRevisionId: r2.revisionId }), M2_CODES.CONFLICT, 'supersedes-target-already-superseded');
  const final = viewOf(); assert.equal(final.revision_id, r4.revisionId); assert.equal(final.goal, 'corrected goal');
  assert.equal(read((s) => s.ledger.getRevision(r2.revisionId)).supersededByRevisionId, r3.revisionId);
});
