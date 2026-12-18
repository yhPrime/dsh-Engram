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
import { renderContinuationCard } from '../continuity/card.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const T0 = '2026-12-19T04:00:00.000Z';
const baseView = { goal: 'ship verified evidence', constraints: ['local only'], plan: ['verify'], done: [], decisions: [], deliverables: [], blockers: [], next_steps: ['review'] };
const retainedTempDirs = []; process.once('exit', () => { for (const d of retainedTempDirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } });
function tempDir(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m2-effective-')); retainedTempDirs.push(dir); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} }); return dir }
function makeM1Dir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm2-effective-test', now: () => Date.parse(T0) }); db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'effective-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
}

test('M2-STORE-11 effective view revalidates evidence on read; raw revisions stay immutable; projected follow-up and fresh evidence recover', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir); const actor = await openM2Runtime({ dataDir: dir, actor: 'm2-effective-test', actorId: 'm2-effective:pid' }); t.after(async () => { try { await actor.close() } catch {} });
  const reader = openM2ReadIndex(dir); t.after(() => { try { reader.close() } catch {} });
  const started = await actor.m2.startThread({ threadId: 'th_ev', workspaceKey: 'C:\\Work\\Effective', title: 'Effective', userText: 'goal', view: baseView, at: T0 });
  assert.equal(started.revision.revisionNo, 1);
  const artifact = path.join(dir, 'proposal.md');
  const h1 = sha('# proposal h1\n'); fs.writeFileSync(artifact, '# proposal h1\n', 'utf8');
  const fact1 = await actor.m2.appendEvent({ threadId: 'th_ev', kind: 'file_write', source: 'tool', authority: 'deterministic', payload: { path: artifact, sha256: h1, version: 'h1' }, at: T0 });
  const ev = await actor.m2.addEvidence({ evidenceId: 'ev_doc', threadId: 'th_ev', kind: 'file.version', sourceEventId: fact1.event.eventId, locator: artifact, contentHash: h1, verification: 'verified', verifiedByEventId: fact1.event.eventId, at: T0 });
  assert.equal(ev.evidence.verification, 'verified');
  const doneText = 'draft written in proposal.md';
  const documentedView = { ...baseView, next_steps: ['review artifact'], done: [{ id: 'd-verified', text: doneText, verification: 'verified', status: 'verified', evidenceRefs: ['ev_doc'] }], deliverables: [
    { id: 'deliv-verified', path: artifact, version: 'h1', verification: 'verified', status: 'completed', evidenceRefs: ['ev_doc'] },
    { id: 'deliv-status-only', path: artifact, version: 'h1', status: 'completed', evidenceRefs: ['ev_doc'] },
  ] };
  const pending = await actor.m2.proposeRevision('th_ev', { view: documentedView, evidenceRefIds: ['ev_doc'], origin: 'agent', authority: 'assistant', idempotencyKey: 'effective-r2', at: T0 });
  const r2 = await actor.m2.commitRevision(pending.candidate.candidateId, { at: T0 });
  assert.equal(r2.revision.revisionNo, 2);
  const before = reader.withSnapshot((s) => ({ view: s.ledger.getWorkView('th_ev'), raw: s.ledger.getRevision(r2.revision.revisionId), ev: s.ledger.getEvidence('ev_doc') }));
  assert.equal(before.view.done.length, 1); assert.equal(before.view.done[0].verification, 'verified'); assert.equal(before.view.done[0].status, 'verified'); assert.equal(before.view.done[0].invalidReason, undefined);
  assert.equal(before.view.deliverables.length, 2); assert.equal(before.view.deliverables[0].verification, 'verified'); assert.equal(before.view.deliverables[1].status, 'completed'); assert.equal(before.view.deliverables[1].verification, undefined, 'status-only completed deliverable is a claim and is validated without adding fields');
  const cardBefore = renderContinuationCard({ view: before.view, kind: 'full' });
  const section = (card, slot) => card.sections.find((x) => x.slot === slot);
  assert.ok(section(cardBefore, 'done').text.includes(doneText), 'valid evidence puts the item in the verified done section');
  assert.equal(section(cardBefore, 'unverified').text, '（无）');
  assert.equal(before.ev.supersededBy, null);

  // External tamper is reported by the deterministic protocol; old revision/evidence rows are not rewritten.
  const h2 = sha('# tampered h2\n'); fs.writeFileSync(artifact, '# tampered h2\n', 'utf8');
  const stale = await actor.m2.recheckEvidence('ev_doc', { actualHash: h2, at: T0 });
  assert.equal(stale.valid, false); assert.equal(stale.stale, true); assert.equal(stale.evidence.verification, 'failed'); assert.notEqual(stale.evidence.evidenceId, 'ev_doc');
  const staleId = stale.evidence.evidenceId;
  const afterStale = reader.withSnapshot((s) => ({ view: s.ledger.getWorkView('th_ev'), raw: s.ledger.getRevision(r2.revision.revisionId), oldEv: s.ledger.getEvidence('ev_doc'), staleEv: s.ledger.getEvidence(staleId), evidence: s.ledger.listEvidence('th_ev'), events: s.ledger.listEvents('th_ev') }));
  assert.deepEqual(afterStale.raw, before.raw, 'stored revision snapshot is immutable and byte-for-byte unchanged by evidence recheck');
  assert.deepEqual(afterStale.raw.view.done[0].evidenceRefs, ['ev_doc']); assert.equal(afterStale.raw.view.done[0].verification, 'verified'); assert.equal(afterStale.raw.view.deliverables[1].status, 'completed');
  assert.deepEqual({ ...afterStale.oldEv, supersededBy: null }, before.ev, 'historical verified observation keeps its original fields; only the supersededBy link is added'); assert.equal(afterStale.oldEv.verification, 'verified'); assert.equal(afterStale.oldEv.contentHash, h1); assert.equal(afterStale.oldEv.supersededBy, staleId); assert.equal(afterStale.staleEv.verification, 'failed');
  for (const item of [afterStale.view.done[0], ...afterStale.view.deliverables]) {
    assert.equal(item.verification, 'unknown'); assert.equal(item.status, 'pending_review'); assert.equal(item.invalidReason, 'superseded'); assert.deepEqual(item.invalidEvidenceRefs, [{ evidenceId: 'ev_doc', reason: 'superseded' }]); assert.equal(Object.prototype.hasOwnProperty.call(item, 'verified'), false);
  }
  assert.equal(afterStale.view.done[0].id, 'd-verified'); assert.equal(afterStale.view.done[0].text, doneText); assert.deepEqual(afterStale.view.done[0].evidenceRefs, ['ev_doc'], 'original evidence refs remain as provenance but are no longer accepted');
  assert.equal(afterStale.view.deliverables[1].id, 'deliv-status-only'); assert.equal(afterStale.view.deliverables[1].invalidReason, 'superseded');
  const cardAfter = renderContinuationCard({ view: afterStale.view, kind: 'full' });
  assert.equal(section(cardAfter, 'done').text, '尚无已验证完成。'); assert.ok(section(cardAfter, 'unverified').text.includes(doneText)); assert.ok(section(cardAfter, 'unverified').text.includes('invalidReason：superseded')); assert.equal(/verification：verified|status：verified/.test(section(cardAfter, 'unverified').text), false);

  // Once superseded, even a recheck with the old matching hash cannot resurrect the old row or append another observation.
  const evidenceCount = afterStale.evidence.length; const eventCount = afterStale.events.length;
  const resurrect = await actor.m2.recheckEvidence('ev_doc', { actualHash: h1, at: T0 });
  assert.equal(resurrect.valid, false); assert.equal(resurrect.stale, true); assert.equal(resurrect.evidence.evidenceId, staleId);
  const noRes = reader.withSnapshot((s) => ({ views: s.ledger.getWorkView('th_ev'), evidence: s.ledger.listEvidence('th_ev').length, events: s.ledger.listEvents('th_ev').length }));
  assert.equal(noRes.evidence, evidenceCount); assert.equal(noRes.events, eventCount); assert.equal(noRes.views.done[0].invalidReason, 'superseded');

  // A provider may continue from the effective view: it carries explicit unknown/pending_review plus the reason forward, and the new revision is accepted as an honest non-completion (no re-asserted success).
  const eff = noRes.views;
  const followView = { goal: eff.goal, constraints: eff.constraints, plan: eff.plan, done: eff.done, decisions: eff.decisions, deliverables: eff.deliverables, blockers: eff.blockers, next_steps: [...eff.next_steps, 're-verify the artifact before claiming completion'] };
  const followCand = await actor.m2.proposeRevision('th_ev', { view: followView, evidenceRefIds: [], origin: 'agent', authority: 'assistant', idempotencyKey: 'effective-followup', at: T0 });
  const r3 = await actor.m2.commitRevision(followCand.candidate.candidateId, { at: T0 });
  assert.equal(r3.revision.revisionNo, 3); assert.equal(r3.revision.view.done[0].verification, 'unknown'); assert.equal(r3.revision.view.done[0].status, 'pending_review'); assert.equal(r3.revision.view.done[0].invalidReason, 'superseded'); assert.deepEqual(r3.revision.view.done[0].invalidEvidenceRefs, [{ evidenceId: 'ev_doc', reason: 'superseded' }]);
  assert.equal(r3.revision.view.deliverables.length, 2); assert.equal(r3.revision.view.deliverables.every((x) => x.verification === 'unknown' && x.status === 'pending_review' && x.invalidReason === 'superseded'), true);
  const afterFollow = reader.withSnapshot((s) => s.ledger.getWorkView('th_ev'));
  assert.equal(afterFollow.revision_no, 3); assert.equal(afterFollow.done[0].verification, 'unknown'); assert.equal(afterFollow.next_steps.at(-1), 're-verify the artifact before claiming completion');
  const cardFollow = renderContinuationCard({ view: afterFollow, kind: 'full' });
  assert.equal(section(cardFollow, 'done').text, '尚无已验证完成。'); assert.ok(section(cardFollow, 'unverified').text.includes('invalidReason：superseded'));

  // Recovery uses a fresh deterministic fact/evidence row (h3) and a new revision citing it; append-only history keeps h1/stale/r3 intact.
  const h3 = sha('# proposal h3\n'); fs.writeFileSync(artifact, '# proposal h3\n', 'utf8');
  const fact3 = await actor.m2.appendEvent({ threadId: 'th_ev', kind: 'file_write', source: 'tool', authority: 'deterministic', payload: { path: artifact, sha256: h3, version: 'h3' }, at: T0 });
  const ev3 = await actor.m2.addEvidence({ evidenceId: 'ev_doc_h3', threadId: 'th_ev', kind: 'file.version', sourceEventId: fact3.event.eventId, locator: artifact, contentHash: h3, verification: 'verified', verifiedByEventId: fact3.event.eventId, at: T0 });
  assert.equal(ev3.evidence.verification, 'verified');
  const recoveredView = { ...baseView, next_steps: ['final review'], done: [{ id: 'd-verified', text: doneText, verification: 'verified', status: 'verified', evidenceRefs: ['ev_doc_h3'] }], deliverables: [
    { id: 'deliv-verified', path: artifact, version: 'h3', verification: 'verified', status: 'completed', evidenceRefs: ['ev_doc_h3'] },
    { id: 'deliv-status-only', path: artifact, version: 'h3', status: 'completed', evidenceRefs: ['ev_doc_h3'] },
  ] };
  const recCand = await actor.m2.proposeRevision('th_ev', { view: recoveredView, evidenceRefIds: ['ev_doc_h3'], origin: 'agent', authority: 'assistant', idempotencyKey: 'effective-recovered-h3', at: T0 });
  const r4 = await actor.m2.commitRevision(recCand.candidate.candidateId, { at: T0 });
  assert.equal(r4.revision.revisionNo, 4);
  const final = reader.withSnapshot((s) => ({ view: s.ledger.getWorkView('th_ev'), revisions: s.ledger.listRevisions('th_ev'), oldRaw: s.ledger.getRevision(r2.revision.revisionId), ev1: s.ledger.getEvidence('ev_doc'), ev3: s.ledger.getEvidence('ev_doc_h3') }));
  assert.deepEqual(final.revisions.map((x) => x.revisionNo), [1, 2, 3, 4]);
  assert.deepEqual(final.oldRaw, before.raw, 'old raw revision still carries its original snapshot after recovery'); assert.equal(final.ev1.supersededBy, staleId);
  assert.equal(final.view.done[0].verification, 'verified'); assert.equal(final.view.done[0].status, 'verified'); assert.deepEqual(final.view.done[0].evidenceRefs, ['ev_doc_h3']); assert.equal(final.view.done[0].invalidReason, undefined); assert.equal(final.view.done[0].invalidEvidenceRefs, undefined);
  assert.equal(final.view.deliverables.every((x) => x.status === 'completed' && x.version === 'h3' && x.evidenceRefs[0] === 'ev_doc_h3'), true); assert.equal(final.view.deliverables[1].verification, undefined); assert.equal(final.ev3.verification, 'verified');
  const cardFinal = renderContinuationCard({ view: final.view, kind: 'full' }); assert.ok(section(cardFinal, 'done').text.includes(doneText)); assert.equal(section(cardFinal, 'unverified').text, '（无）');
});
