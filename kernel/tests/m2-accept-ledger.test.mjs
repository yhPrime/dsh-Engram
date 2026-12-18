// Independent M2 L-layer acceptance tests. Public interfaces only; no product modules are modified.
// Every test uses a fresh SQLite database under os.tmpdir(). Does not read any real .exp/profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  openWriterConnection, openReadOnly, migrateDatabase, primaryDbPath, writeStoreStateAtomic,
  PRIMARY_DB_FILENAME, openM2Runtime, openM2ReadIndex, ERROR_CODES, M2_CODES,
} from '../persistence/index.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const T0 = '2026-12-19T00:00:00.000Z';
const at = (n) => new Date(Date.parse(T0) + n * 1000).toISOString();
const baseView = Object.freeze({
  goal: '交付本地修订建议书',
  constraints: ['只写文档，不改产品代码'],
  plan: ['核对原始证据', '撰写建议书'],
  done: [], decisions: [], deliverables: [], blockers: [], next_steps: ['核对原始证据'],
});
const view = (over = {}) => ({ ...baseView, ...over });
const workspace = 'C:\\Work\\M2Accept';
const tid = 'th_accept';

function tempRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-m2-accept-ledger-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}
function m1Baseline(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  try {
    migrateDatabase(db, { appliedBy: 'm2-independent-acceptance', now: () => Date.parse(T0) });
  } finally { db.close(); }
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'acceptance-isolated', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
}
async function openRuntime(t, dir) {
  const actor = await openM2Runtime({ dataDir: dir, actor: 'm2-independent-acceptance', actorId: 'm2-accept:ledger' });
  let closed = false;
  t.after(async () => { if (!closed) { try { await actor.close(); } catch {} } });
  return { actor, close: async () => { if (!closed) { closed = true; await actor.close(); } } };
}
function readerFor(t, dir) {
  const reader = openM2ReadIndex(dir);
  t.after(() => { try { reader.close(); } catch {} });
  return reader;
}
const snap = (reader, fn) => reader.withSnapshot(fn);
const evAt = (actor, threadId, kind, payload, n = 0) => actor.m2.appendEvent({ threadId, kind, source: kind === 'assistant_message' ? 'assistant' : 'acceptance-tool', authority: kind === 'assistant_message' ? 'assistant' : 'deterministic', payload, at: at(n) });
const rejects = (p, code) => assert.rejects(p, (e) => { if (code !== undefined) assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); else assert.ok(e.code, `expected typed rejection, got ${e.message}`); return true; });
async function seed(t, dir, over = {}) {
  const opened = await openRuntime(t, dir);
  const started = await opened.actor.m2.startThread({ threadId: tid, workspaceKey: workspace, title: '修订建议书验收', userText: '请撰写改进建议书，只写文档不改代码。', view: view(), at: T0, ...over });
  return { ...opened, started, r1: started.revision };
}

test('L01 冷启动账本在真实 SQLite 持久化：重开后修订/约束/候选/证据仍在', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir);
  const { actor, close, r1, started } = await seed(t, dir);
  assert.equal(started.idempotent, false);
  assert.equal(r1.revisionNo, 1); assert.equal(r1.origin, 'user'); assert.equal(r1.authority, 'user');
  const body = '# 改进建议书\n只核对材料。';
  const fact = await evAt(actor, tid, 'file_write', { path: 'draft.md', sha256: sha(body) }, 1);
  const evidence = await actor.m2.addEvidence({ evidenceId: 'ev_r1_draft', threadId: tid, kind: 'file.version', sourceEventId: fact.event.eventId, locator: 'draft.md', contentHash: sha(body), verification: 'verified', verifiedByEventId: fact.event.eventId, at: at(2) });
  assert.equal(evidence.evidence.verification, 'verified');
  const nextView = view({ plan: ['核对原始证据', '撰写建议书', '核对定稿'], done: [{ id: 'd1', text: '草案写入 draft.md', status: 'completed', verification: 'verified', evidenceRefs: ['ev_r1_draft'] }], deliverables: [{ id: 'deliverable_draft', path: 'draft.md', version: 'h1', status: 'completed', evidenceRefs: ['ev_r1_draft'] }], next_steps: ['核对定稿'] });
  const pending = await actor.m2.proposeRevision(tid, { view: nextView, evidenceRefIds: ['ev_r1_draft'], origin: 'agent', authority: 'assistant', idempotencyKey: 'accept-propose-01', at: at(3) });
  assert.equal(pending.candidate.status, 'pending');
  const committed = await actor.m2.commitRevision(pending.candidate.candidateId, { at: at(4) });
  assert.equal(committed.revision.revisionNo, 2); assert.equal(committed.revision.parentRevisionId, r1.revisionId);
  await close();
  const reopened = await openRuntime(t, dir);
  const r = readerFor(t, dir);
  const after = snap(r, (s) => ({ thread: s.ledger.getThread(tid), view: s.ledger.getWorkView(tid), revisions: s.ledger.listRevisions(tid), events: s.ledger.listEvents(tid), ev: s.ledger.getEvidence('ev_r1_draft'), candidate: s.ledger.getCandidate(pending.candidate.candidateId), asOf: s.asOfSeq }));
  assert.equal(after.thread.status, 'open'); assert.equal(after.thread.currentRevisionId, committed.revision.revisionId);
  assert.equal(after.view.goal, baseView.goal); assert.deepEqual(after.view.constraints, baseView.constraints);
  assert.equal(after.view.revision_no, 2); assert.equal(after.view.done[0].verification, 'verified'); assert.deepEqual(after.view.done[0].evidenceRefs, ['ev_r1_draft']);
  assert.deepEqual(after.revisions.map((x) => x.revisionNo), [1, 2]);
  assert.equal(after.revisions[1].parentRevisionId, r1.revisionId); assert.equal(after.revisions[0].supersededByRevisionId, null, 'normal agent commit keeps historical parent, not a user-correction supersession marker'); assert.equal(after.revisions[1].supersededByRevisionId, null);
  assert.equal(after.ev.verification, 'verified'); assert.equal(after.ev.contentHash ?? after.ev.content_hash, sha(body));
  assert.equal(after.candidate.status, 'committed'); assert.ok(after.events.length >= 2); assert.ok(after.asOf >= 2);
  // Idempotent commit replay after restart does not create a new revision.
  const replay = await reopened.actor.m2.commitRevision(pending.candidate.candidateId, { at: at(9) }); assert.equal(replay.idempotent, true); assert.equal(replay.revision.revisionId, committed.revision.revisionId);
  assert.equal(snap(r, (s) => s.ledger.listRevisions(tid).length), 2);
});

test('L02 未验证声称/空引用不能使活动修订出现已验证完成', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const { actor } = await seed(t, dir);
  const claim = await evAt(actor, tid, 'assistant_message', { text: '建议书已写完，测试全部通过。' }, 1);
  const claimed = await actor.m2.addEvidence({ evidenceId: 'ev_claim_only', threadId: tid, kind: 'assistant.claim', sourceEventId: claim.event.eventId, locator: 'chat:turn-1', verification: 'claimed', evidenceRefs: [], text: '已完成并全部通过', at: at(2) });
  assert.equal(claimed.evidence.verification, 'claimed');
  await rejects(actor.m2.addEvidence({ evidenceId: 'ev_forged_verified', threadId: tid, kind: 'assistant.done', sourceEventId: claim.event.eventId, locator: 'chat:turn-1', verification: 'verified', verifiedByEventId: claim.event.eventId, at: at(2) }), M2_CODES.EVIDENCE_UNVERIFIED);
  const c1 = await actor.m2.proposeRevision(tid, { view: view({ done: [{ id: 'done-claim', text: '建议书已写完且测试全部通过', status: 'completed', verification: 'verified', evidenceRefs: [] }], next_steps: ['宣布完成'] }), evidenceRefIds: [], origin: 'agent', authority: 'assistant', idempotencyKey: 'unverified-empty', at: at(3) });
  await rejects(actor.m2.commitRevision(c1.candidate.candidateId, { at: at(4) }), M2_CODES.EVIDENCE_UNVERIFIED);
  const c2 = await actor.m2.proposeRevision(tid, { view: view({ done: [{ id: 'done-claim', text: '建议书已写完且测试全部通过', verification: 'verified', evidenceRefs: ['ev_claim_only'] }], next_steps: ['宣布完成'] }), evidenceRefIds: ['ev_claim_only'], origin: 'agent', authority: 'assistant', idempotencyKey: 'unverified-claim', at: at(5) });
  await rejects(actor.m2.commitRevision(c2.candidate.candidateId, { at: at(6) }), M2_CODES.EVIDENCE_UNVERIFIED);
  await rejects(actor.m2.proposeRevision(tid, { view: view({ next_steps: ['引用不存在的证据'] }), evidenceRefIds: ['ev_does_not_exist'], origin: 'agent', authority: 'assistant', at: at(7) }), M2_CODES.EVIDENCE_INVALID);
  await rejects(actor.m2.proposeRevision(tid, { view: view({ next_steps: ['引用不存在的事实事件'] }), sourceEventIds: ['evt_does_not_exist'], at: at(7) }), M2_CODES.EVIDENCE_INVALID);
  const r = readerFor(t, dir);
  const state = snap(r, (s) => ({ revs: s.ledger.listRevisions(tid), active: s.ledger.getWorkView(tid), c1: s.ledger.getCandidate(c1.candidate.candidateId), c2: s.ledger.getCandidate(c2.candidate.candidateId), evidence: s.ledger.getEvidence('ev_claim_only') }));
  assert.equal(state.revs.length, 1); assert.equal(state.active.revision_no, 1); assert.deepEqual(state.active.done, []); assert.deepEqual(state.active.next_steps, baseView.next_steps);
  assert.equal(state.c1.status, 'pending'); assert.equal(state.c2.status, 'pending'); assert.equal(state.evidence.verification, 'claimed');
});

test('L03 失败退出 test_result/command_result 不得进入 verified 完成（R05）', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const { actor } = await seed(t, dir);
  const leaked = [];
  const facts = [
    { kind: 'test_result', payload: { command: 'node --test', exitCode: 1, passed: 0, failed: 2 }, locator: 'test:failed-exit-1' },
    { kind: 'command_result', payload: { command: 'node tools/check.mjs', exitCode: 2, ok: false }, locator: 'command:exit-2' },
  ];
  let n = 0;
  for (const fact of facts) {
    const factEvent = await evAt(actor, tid, fact.kind, fact.payload, ++n);
    let evidence;
    try {
      evidence = await actor.m2.addEvidence({ evidenceId: `ev_failed_${n}`, threadId: tid, kind: `${fact.kind}.observation`, sourceEventId: factEvent.event.eventId, locator: fact.locator, verification: 'verified', verifiedByEventId: factEvent.event.eventId, at: at(++n) });
    } catch (e) {
      if (![M2_CODES.EVIDENCE_UNVERIFIED, M2_CODES.EVIDENCE_INVALID].includes(e.code)) throw e;
      continue;
    }
    if (evidence.evidence.verification === 'verified') {
      const candidate = await actor.m2.proposeRevision(tid, { view: view({ done: [{ id: `false-green-${n}`, text: `${fact.kind} 全部通过`, status: 'completed', verification: 'verified', evidenceRefs: [evidence.evidence.evidenceId] }], next_steps: [`基于 ${fact.kind} 宣布通过`] }), evidenceRefIds: [evidence.evidence.evidenceId], origin: 'agent', authority: 'assistant', idempotencyKey: `false-green-${n}`, at: at(++n) });
      try { const committed = await actor.m2.commitRevision(candidate.candidate.candidateId, { at: at(++n) }); leaked.push({ kind: fact.kind, exitCode: fact.payload.exitCode, revisionNo: committed.revision.revisionNo, done: committed.revision.view.done }); } catch (e) { if (![M2_CODES.EVIDENCE_UNVERIFIED, M2_CODES.CANDIDATE_STALE, M2_CODES.CONFLICT].includes(e.code)) throw e; }
    }
  }
  const r = readerFor(t, dir);
  const current = snap(r, (s) => s.ledger.getWorkView(tid));
  assert.deepEqual(leaked, [], `失败退出被接受为 verified 完成: ${JSON.stringify(leaked)}`);
  assert.deepEqual(current.done, [], '当前工作视图不得含由失败退出支撑的已完成项');
});

test('L04 用户纠正目标使旧计划退位；迟到代理候选不能回写', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const { actor, r1 } = await seed(t, dir);
  const p2 = await actor.m2.proposeRevision(tid, { view: view({ plan: ['旧计划-A', '旧计划-B'], next_steps: ['继续旧计划-B'] }), origin: 'agent', authority: 'assistant', idempotencyKey: 'old-plan', at: at(1) });
  // A substantive agent revision of the old plan is allowed only when it actually differs semantically.
  const p2b = await actor.m2.proposeRevision(tid, { view: view({ plan: ['旧计划-A', '旧计划-B'], next_steps: ['继续旧计划-B', '补写旧关系图'] }), origin: 'agent', authority: 'assistant', idempotencyKey: 'old-plan-2', at: at(2) });
  await actor.m2.rejectCandidate(p2.candidate.candidateId, { reason: 'no-semantic-change-control', at: at(2) });
  const rev2 = (await actor.m2.commitRevision(p2b.candidate.candidateId, { at: at(3) })).revision;
  const late = await actor.m2.proposeRevision(tid, { view: view({ plan: ['旧计划-A', '旧计划-B'], next_steps: ['旧计划-B', '补写旧关系图', '迟到的代理写入'] }), origin: 'agent', authority: 'assistant', idempotencyKey: 'late-old-plan', at: at(4) });
  const correction = view({ goal: '只写一份改进建议书，不改产品代码', constraints: ['只写文档', '不修改产品'], plan: ['整理新证据', '写改进建议书'], done: [], decisions: [{ id: 'decision-user-correction', text: '用户纠正：旧计划不再作为当前目标', source: 'user' }], next_steps: ['写改进建议书'] });
  const mislabeled = await actor.m2.proposeRevision(tid, { view: { ...correction, goal: '只写改进建议书' }, origin: 'user_correction', authority: 'assistant', at: at(5) });
  await rejects(actor.m2.commitRevision(mislabeled.candidate.candidateId, { at: at(6) }));
  const cp = await actor.m2.proposeRevision(tid, { view: correction, origin: 'user_correction', authority: 'user', idempotencyKey: 'user-correction', at: at(7) });
  const rev3 = (await actor.m2.commitRevision(cp.candidate.candidateId, { at: at(8) })).revision;
  assert.equal(rev3.revisionNo, 3); assert.equal(rev3.parentRevisionId, rev2.revisionId); assert.equal(rev3.origin, 'user_correction'); assert.equal(rev3.authority, 'user'); assert.equal(rev3.supersedesRevisionId, rev2.revisionId);
  await rejects(actor.m2.commitRevision(late.candidate.candidateId, { at: at(9) }), M2_CODES.CANDIDATE_STALE);
  const r = readerFor(t, dir); const state = snap(r, (s) => ({ current: s.ledger.getWorkView(tid), revs: s.ledger.listRevisions(tid), late: s.ledger.getCandidate(late.candidate.candidateId), mislabeled: s.ledger.getCandidate(mislabeled.candidate.candidateId) }));
  assert.equal(state.current.revision_no, 3); assert.equal(state.current.goal, correction.goal); assert.deepEqual(state.current.constraints, correction.constraints);
  assert.deepEqual(state.current.plan, correction.plan); assert.deepEqual(state.current.next_steps, correction.next_steps); assert.ok(!JSON.stringify(state.current.next_steps).includes('旧计划')); assert.ok(!JSON.stringify(state.current.next_steps).includes('迟到的代理写入'));
  assert.deepEqual(state.revs.map((x) => x.revisionNo), [1, 2, 3]); assert.equal(state.revs[0].view.goal, baseView.goal); assert.equal(state.revs[1].supersededByRevisionId, rev3.revisionId); assert.equal(state.revs[2].supersededByRevisionId, null); assert.equal(state.revs[2].view.goal, correction.goal);
  assert.equal(state.late.status, 'pending'); assert.notEqual(state.mislabeled.status, 'committed');
});

test('L05 证据可追：正确哈希复核不改账本；真实篡改留失败观测并保留旧版本历史；新事实可继续提交', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const { actor } = await seed(t, dir);
  const artifact = path.join(dir, 'proposal-v1.md'); const v1 = '# 建议书 v1\n只读核对。'; fs.writeFileSync(artifact, v1, 'utf8');
  const h1 = sha(v1);
  const fact1 = await evAt(actor, tid, 'file_write', { path: artifact, sha256: h1, version: 'h1' }, 1);
  const ev1 = (await actor.m2.addEvidence({ evidenceId: 'ev_accept_h1', threadId: tid, kind: 'file.version', sourceEventId: fact1.event.eventId, locator: artifact, contentHash: h1, verification: 'verified', verifiedByEventId: fact1.event.eventId, at: at(2) })).evidence;
  const pView = view({ done: [{ id: 'draft-written', text: '草案已写入 h1', status: 'completed', verification: 'verified', evidenceRefs: ['ev_accept_h1'] }], deliverables: [{ id: 'deliverable', path: 'proposal-v1.md', version: 'h1', status: 'completed', evidenceRefs: ['ev_accept_h1'] }], next_steps: ['复核草案哈希'] });
  const committed = await actor.m2.commitRevision((await actor.m2.proposeRevision(tid, { view: pView, evidenceRefIds: ['ev_accept_h1'], origin: 'agent', authority: 'assistant', idempotencyKey: 'accept-h1', at: at(3) })).candidate.candidateId, { at: at(4) });
  const r = readerFor(t, dir); const before = snap(r, (s) => ({ evs: s.ledger.listEvidence(tid), events: s.ledger.listEvents(tid), rev: s.ledger.getRevision(committed.revision.revisionId) }));
  assert.equal(ev1.verification, 'verified'); assert.equal(ev1.contentHash, h1); assert.equal(ev1.sourceEventId, fact1.event.eventId); assert.equal(ev1.verifiedByEventId, fact1.event.eventId);
  const same = await actor.m2.recheckEvidence('ev_accept_h1', { actualHash: sha(fs.readFileSync(artifact, 'utf8')), at: at(5) });
  assert.equal(same.valid, true); assert.equal(same.stale, false); assert.equal(same.evidence.evidenceId, ev1.evidenceId);
  const noChange = snap(r, (s) => ({ evs: s.ledger.listEvidence(tid), events: s.ledger.listEvents(tid), rev: s.ledger.getRevision(committed.revision.revisionId) }));
  assert.equal(noChange.evs.length, before.evs.length); assert.equal(noChange.events.length, before.events.length); assert.equal(noChange.rev.revisionHash, before.rev.revisionHash);
  // Tamper with the real temporary artifact, recompute outside the ledger, and explicitly recheck.
  const tampered = '# 建议书 v1（被篡改）\n跳过核对。'; fs.writeFileSync(artifact, tampered, 'utf8'); const hTamper = sha(tampered);
  const stale = await actor.m2.recheckEvidence('ev_accept_h1', { actualHash: hTamper, locator: artifact, at: at(6) });
  assert.equal(stale.valid, false); assert.equal(stale.stale, true); assert.notEqual(stale.evidence.evidenceId, ev1.evidenceId);
  assert.equal(stale.evidence.kind, 'file.version.stale'); assert.equal(stale.evidence.verification, 'failed'); assert.equal(stale.evidence.contentHash, hTamper);
  const checkEvent = snap(r, (s) => s.ledger.getEvent(stale.evidence.sourceEventId));
  assert.equal(checkEvent.kind, 'file_hash'); assert.equal(checkEvent.authority, 'deterministic'); assert.deepEqual(checkEvent.payload, { evidenceId: ev1.evidenceId, expected: h1, actual: hTamper, matched: false });
  const again = await actor.m2.recheckEvidence('ev_accept_h1', { actualHash: hTamper, at: at(7) });
  assert.equal(again.valid, false); assert.equal(again.stale, true); assert.equal(again.evidence.evidenceId, stale.evidence.evidenceId);
  const history = snap(r, (s) => ({ evs: s.ledger.listEvidence(tid), old: s.ledger.getEvidence('ev_accept_h1'), rev: s.ledger.getRevision(committed.revision.revisionId) }));
  assert.equal(history.evs.length, 2); assert.equal(history.old.verification, 'verified'); assert.equal(history.old.contentHash, h1); assert.equal(history.old.supersededBy, stale.evidence.evidenceId);
  assert.equal(history.rev.view.done[0].evidenceRefs[0], 'ev_accept_h1'); assert.equal(history.rev.view.deliverables[0].version, 'h1');
  // Old verified evidence cannot back a new completion commit; new deterministic write yields a new version without erasing old history.
  const badNext = await actor.m2.proposeRevision(tid, { view: { ...pView, plan: [...pView.plan, '声明旧 h1 仍是最新'] }, evidenceRefIds: ['ev_accept_h1'], origin: 'agent', authority: 'assistant', idempotencyKey: 'stale-evidence-completion', at: at(8) });
  await rejects(actor.m2.commitRevision(badNext.candidate.candidateId, { at: at(9) }), M2_CODES.EVIDENCE_UNVERIFIED);
  const finalBody = '# 建议书定稿\n已重新核对并写入新版。'; fs.writeFileSync(artifact, finalBody, 'utf8'); const h3 = sha(finalBody);
  const fact3 = await evAt(actor, tid, 'file_written', { path: artifact, sha256: h3, version: 'h3' }, 10);
  const ev3 = (await actor.m2.addEvidence({ evidenceId: 'ev_accept_h3', threadId: tid, kind: 'file.version', sourceEventId: fact3.event.eventId, locator: artifact, contentHash: h3, verification: 'verified', verifiedByEventId: fact3.event.eventId, at: at(11) })).evidence;
  const finalView = { ...pView, plan: [...pView.plan, '生成 h3'], done: [{ id: 'draft-written', text: '定稿已写入 h3', status: 'completed', verification: 'verified', evidenceRefs: ['ev_accept_h3'] }], deliverables: [{ id: 'deliverable', path: 'proposal-v1.md', version: 'h3', status: 'completed', evidenceRefs: ['ev_accept_h3'] }], next_steps: ['核对定稿'] };
  const finalPending = await actor.m2.proposeRevision(tid, { view: finalView, evidenceRefIds: [ev3.evidenceId], origin: 'agent', authority: 'assistant', idempotencyKey: 'accept-h3', at: at(12) });
  const finalCommit = await actor.m2.commitRevision(finalPending.candidate.candidateId, { at: at(13) });
  assert.equal(finalCommit.revision.revisionNo, 3);
  const latest = snap(r, (s) => ({ view: s.ledger.getWorkView(tid), revs: s.ledger.listRevisions(tid), evs: s.ledger.listEvidence(tid), loaded: sha(fs.readFileSync(artifact, 'utf8')) }));
  assert.equal(latest.loaded, h3); assert.equal(latest.view.revision_no, 3); assert.deepEqual(latest.view.done[0].evidenceRefs, ['ev_accept_h3']); assert.equal(latest.view.deliverables[0].version, 'h3');
  assert.equal(latest.revs.length, 3); assert.equal(latest.revs[1].view.deliverables[0].version, 'h1'); assert.equal(finalCommit.revision.parentRevisionId, committed.revision.revisionId); assert.equal(latest.revs[1].supersededByRevisionId, null);
  assert.equal(latest.evs.length, 3); assert.ok(latest.evs.some((e) => e.evidenceId === 'ev_accept_h1')); assert.ok(latest.evs.some((e) => e.evidenceId === stale.evidence.evidenceId && e.verification === 'failed')); assert.ok(latest.evs.some((e) => e.evidenceId === 'ev_accept_h3' && e.verification === 'verified'));
});

test('L06 R06当前最新视图：哈希已失配并标 stale 后不得仍无提示显示旧证据为已验证当前交付', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const { actor } = await seed(t, dir);
  const artifact = path.join(dir, 'latest-proposal.md'); const oldBody = '# 草案 h2'; fs.writeFileSync(artifact, oldBody, 'utf8'); const h2 = sha(oldBody);
  const fact = await evAt(actor, tid, 'file_write', { path: artifact, sha256: h2 }, 1);
  await actor.m2.addEvidence({ evidenceId: 'ev_latest_h2', threadId: tid, kind: 'file.version', sourceEventId: fact.event.eventId, locator: artifact, contentHash: h2, verification: 'verified', verifiedByEventId: fact.event.eventId, at: at(2) });
  const doneView = view({ done: [{ id: 'draft', text: '草案最新版本已验证', status: 'completed', verification: 'verified', evidenceRefs: ['ev_latest_h2'] }], deliverables: [{ id: 'deliverable', path: 'latest-proposal.md', status: 'completed', verification: 'verified', evidenceRefs: ['ev_latest_h2'], contentHash: h2 }], next_steps: ['提交定稿'] });
  await actor.m2.commitRevision((await actor.m2.proposeRevision(tid, { view: doneView, evidenceRefIds: ['ev_latest_h2'], origin: 'agent', authority: 'assistant', idempotencyKey: 'latest-h2', at: at(3) })).candidate.candidateId, { at: at(4) });
  fs.writeFileSync(artifact, '# 已被外部篡改，无新工具结果', 'utf8');
  const recheck = await actor.m2.recheckEvidence('ev_latest_h2', { actualHash: sha(fs.readFileSync(artifact, 'utf8')), at: at(5) });
  assert.equal(recheck.stale, true); assert.equal(recheck.valid, false);
  const r = readerFor(t, dir); const now = snap(r, (s) => ({ view: s.ledger.getWorkView(tid), old: s.ledger.getEvidence('ev_latest_h2'), evidence: s.ledger.listEvidence(tid) }));
  assert.equal(now.old.supersededBy, recheck.evidence.evidenceId);
  const stillClaimsVerified = now.view.done.some((d) => d.verification === 'verified' && (d.evidenceRefs ?? []).includes('ev_latest_h2'));
  assert.equal(stillClaimsVerified, false, `当前工作视图仍把已 superseded 的旧证据列为 verified：${JSON.stringify(now.view.done)}`);
});

function deliverySeed(actor, revisionId, sessionId = 'accept-session-a', text = '【忆痕·续接卡】稳定夹具文本') {
  return { sessionId, contextEpoch: 3, revisionId, kind: 'full', materialId: 'mat_accept_delivery_01', textSha256: sha(text) };
}
const ackOf = (d, over = {}) => ({ type: 'host.ack', authority: 'official-host', persisted: true, materialId: d.materialId, textSha256: d.textSha256, sessionId: d.sessionId, contextEpoch: d.contextEpoch, ...over });
const observedOf = (d) => ({ type: 'host.request.observed', authority: 'official-host', observedInRequest: true, materialId: d.materialId, textSha256: d.textSha256, sessionId: d.sessionId, contextEpoch: d.contextEpoch });
const timeoutOf = (d) => ({ type: 'attempt.timeout', authority: 'adapter-transport', verified: false, materialId: d.materialId, textSha256: d.textSha256 });
const notAppendedOf = (d) => ({ type: 'host.not_appended', authority: 'official-host', materialId: d.materialId, textSha256: d.textSha256, sessionId: d.sessionId, contextEpoch: d.contextEpoch });
const rejectedOf = (d) => ({ type: 'host.rejected', authority: 'official-host', notAppended: true, materialId: d.materialId, textSha256: d.textSha256, sessionId: d.sessionId, contextEpoch: d.contextEpoch });

test('L07 隔离适配协议：真实SQLite五态、仅正向宿主证据推进、unknown对账、failed显式重试不换delivery_id', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const first = await openRuntime(t, dir); const actor = first.actor;
  const r1 = (await actor.m2.startThread({ threadId: tid, workspaceKey: workspace, title: '投递验收', userText: '只写文档', view: view(), at: T0 })).revision;
  const base = deliverySeed(actor, r1.revisionId);
  const d1r = await actor.m2.reserveDelivery({ ...base, at: at(0) }); const d1 = d1r.delivery; assert.equal(d1r.created, true); assert.equal(d1.state, 'prepared'); assert.deepEqual(d1.attempts.map((a) => a.eventType), ['operator.reserve']);
  // Local hook return / provider-only claims never advance state.
  for (const raw of [{ type: 'hook.returned', materialId: d1.materialId, textSha256: d1.textSha256 }, { type: 'local.sent', authority: 'adapter', verified: false, materialId: d1.materialId, textSha256: d1.textSha256 }, { type: 'assistant.claimed', materialId: d1.materialId, textSha256: d1.textSha256 }]) await rejects(actor.m2.transitionDelivery(d1.deliveryId, raw, { at: at(1) }), M2_CODES.DELIVERY_EVIDENCE_INVALID);
  assert.equal(snap(readerFor(t, dir), (s) => s.ledger.getDelivery(d1.deliveryId)).state, 'prepared');
  const delivered = await actor.m2.transitionDelivery(d1.deliveryId, ackOf(d1), { at: at(2) }); assert.equal(delivered.delivery.state, 'delivered'); assert.equal(delivered.delivery.adoptedAt, null); assert.equal(delivered.delivery.attempts.length, 2);
  await rejects(actor.m2.transitionDelivery(d1.deliveryId, ackOf(d1), { at: at(3) }), M2_CODES.DELIVERY_INVALID_TRANSITION);
  const adopted = await actor.m2.transitionDelivery(d1.deliveryId, observedOf(d1), { at: at(4) }); assert.equal(adopted.delivery.state, 'adopted'); assert.deepEqual([adopted.delivery.preparedAt, adopted.delivery.deliveredAt, adopted.delivery.adoptedAt], [at(0), at(2), at(4)]); assert.equal(adopted.delivery.attempts.length, 3);
  // Retry with same K at another time/turn-like options reuses row and never resets adopted.
  const sameK = await actor.m2.reserveDelivery({ ...base, turnKey: 'another-turn', requestId: 'another-request', at: at(9) }); assert.equal(sameK.created, false); assert.equal(sameK.idempotent, true); assert.equal(sameK.delivery.deliveryId, d1.deliveryId); assert.equal(sameK.delivery.state, 'adopted'); assert.equal(sameK.delivery.attempts.length, 3);
  // Same logical scope requesting another card kind cannot mint a second card; conflicting material for same K rejected.
  await rejects(actor.m2.reserveDelivery({ ...base, kind: 'incremental', materialId: 'mat_second_kind', textSha256: sha('另一张卡'), at: at(10) }), M2_CODES.DELIVERY_KIND_MISMATCH);
  await rejects(actor.m2.reserveDelivery({ ...base, materialId: 'mat_same_k_other_content', at: at(10) }), M2_CODES.DELIVERY_SCOPE_CONFLICT);
  // Unknown after timeout: not success; repeated uncertain evidence cannot add attempts.
  const d2 = (await actor.m2.reserveDelivery({ ...base, contextEpoch: 4, materialId: 'mat_accept_delivery_02', textSha256: sha('未知投递材料'), at: at(11) })).delivery;
  const unknown = await actor.m2.transitionDelivery(d2.deliveryId, timeoutOf(d2), { at: at(12) }); assert.equal(unknown.delivery.state, 'unknown'); assert.equal(unknown.delivery.deliveredAt, null); assert.equal(unknown.delivery.adoptedAt, null); assert.equal(unknown.delivery.unknownAt, at(12)); assert.equal(unknown.delivery.attempts.length, 2);
  await rejects(actor.m2.transitionDelivery(d2.deliveryId, timeoutOf(d2), { at: at(13) }), M2_CODES.DELIVERY_INVALID_TRANSITION);
  // Failed via definite non-append, then explicit operator retry same delivery id; a new attempt extends one audit trail.
  const d3 = (await actor.m2.reserveDelivery({ ...base, contextEpoch: 5, materialId: 'mat_accept_delivery_03', textSha256: sha('可重试投递材料'), at: at(14) })).delivery;
  const failed = await actor.m2.transitionDelivery(d3.deliveryId, rejectedOf(d3), { at: at(15) }); assert.equal(failed.delivery.state, 'failed'); assert.equal(failed.delivery.deliveredAt, null); assert.equal(failed.delivery.failedAt, at(15)); assert.equal(failed.delivery.attempts.length, 2);
  const retry = await actor.m2.retryDelivery(d3.deliveryId, { at: at(16) }); assert.equal(retry.delivery.deliveryId, d3.deliveryId); assert.equal(retry.delivery.state, 'prepared'); assert.equal(retry.delivery.attempts.length, 3); assert.equal(retry.delivery.attempts[2].eventType, 'operator.explicit_retry');
  await rejects(actor.m2.retryDelivery(d3.deliveryId, { at: at(17) }), M2_CODES.DELIVERY_INVALID_TRANSITION);
  const retriedAck = await actor.m2.transitionDelivery(d3.deliveryId, ackOf(d3), { at: at(18) }); assert.equal(retriedAck.delivery.state, 'delivered'); assert.equal(retriedAck.delivery.attempts.length, 4);
  // Unknown survives process restart, then positive official-host evidence reconciles without rewriting unknown history.
  await first.close(); const reopened = await openRuntime(t, dir); const againActor = reopened.actor;
  const persisted = snap(readerFor(t, dir), (s) => ({ d1: s.ledger.getDelivery(d1.deliveryId), d2: s.ledger.getDelivery(d2.deliveryId), d3: s.ledger.getDelivery(d3.deliveryId) }));
  assert.equal(persisted.d1.state, 'adopted'); assert.equal(persisted.d2.state, 'unknown'); assert.equal(persisted.d2.attempts.length, 2); assert.equal(persisted.d3.state, 'delivered'); assert.equal(persisted.d3.attempts.length, 4);
  const reconciled = await againActor.m2.reconcileDelivery(d2.deliveryId, ackOf(d2), { at: at(19) }); assert.equal(reconciled.delivery.state, 'delivered'); assert.equal(reconciled.delivery.attempts.length, 3); assert.equal(reconciled.delivery.unknownAt, at(12)); assert.equal(reconciled.delivery.deliveredAt, at(19));
  const adopted2 = await againActor.m2.transitionDelivery(d2.deliveryId, observedOf(d2), { at: at(20) }); assert.equal(adopted2.delivery.state, 'adopted'); assert.equal(adopted2.delivery.attempts.length, 4);
  const d3obs = await againActor.m2.transitionDelivery(d3.deliveryId, observedOf(d3), { at: at(21) }); assert.equal(d3obs.delivery.state, 'adopted'); assert.equal(d3obs.delivery.deliveredAt, at(18)); assert.equal(d3obs.delivery.attempts.length, 5);
});

test('L08 并发同K预留只产生一条逻辑交付与一次reserve尝试；不同世代为独立K', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const { actor, r1 } = await seed(t, dir);
  const input = deliverySeed(actor, r1.revisionId, 'accept-concurrent'); const requests = Array.from({ length: 12 }, (_, i) => actor.m2.reserveDelivery({ ...input, at: at(i) }));
  const results = await Promise.all(requests); assert.equal(results.filter((x) => x.created).length, 1); assert.equal(results.filter((x) => x.idempotent === true).length >= 11, true);
  const ids = new Set(results.map((x) => x.delivery.deliveryId)); assert.equal(ids.size, 1);
  const r = readerFor(t, dir); const rows1 = snap(r, (s) => s.ledger.listDeliveries({ sessionId: 'accept-concurrent' }));
  assert.equal(rows1.items.length, 1); assert.equal(rows1.items[0].state, 'prepared'); assert.equal(rows1.items[0].attempts.length, 1); assert.equal(rows1.items[0].attempts[0].eventType, 'operator.reserve');
  // A new context epoch is a distinct consumption scope. A different workspace/revision in another scope cannot mutate the old row.
  const eNext = await actor.m2.reserveDelivery({ ...input, contextEpoch: 4, at: at(20) }); assert.equal(eNext.created, true); assert.notEqual(eNext.delivery.deliveryId, [...ids][0]); assert.equal(eNext.delivery.contextEpoch, 4);
  const old = snap(r, (s) => s.ledger.getDelivery([...ids][0])); assert.equal(old.state, 'prepared'); assert.equal(old.attempts.length, 1); assert.equal(old.contextEpoch, 3);
});

test('L09 多open不猜：列全部候选且不写绑定；显式选择后才绑；他人占用不抢；归档排除；重启保留', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const opened = await openRuntime(t, dir); const actor = opened.actor; const ws = 'C:\\Work\\M2Bind';
  await actor.m2.startThread({ threadId: 'th_bind_alpha', workspaceKey: ws, title: '改进建议书', userText: '写建议书', view: view({ goal: '写改进建议书', next_steps: ['核对证据'] }), at: T0 });
  await actor.m2.startThread({ threadId: 'th_bind_beta', workspaceKey: 'C:/Work/M2Bind/', title: '补全配置表', userText: '补配置表', view: view({ goal: '补全隔离环境配置表', constraints: ['仅临时目录'], plan: ['已写一项'], next_steps: ['补另一项待授权'] }), at: at(1) });
  await actor.m2.startThread({ threadId: 'th_bind_other', workspaceKey: 'D:\\OtherWorkspace', title: '另一个域', userText: '其他域', view: view({ goal: '其他域工作' }), at: at(2) });
  const candidates = await actor.m2.applyBinding({ sessionId: 'accept-sess-a', workspaceKey: ws, currentUserFact: { genericContinuation: true }, at: at(3) });
  assert.equal(candidates.decision.action, 'candidates'); assert.equal(candidates.binding, null); assert.equal(candidates.decision.candidates.length, 2); assert.deepEqual(candidates.decision.candidates.map((x) => x.threadId).sort(), ['th_bind_alpha', 'th_bind_beta']); assert.deepEqual(candidates.decision.evidence, []);
  const r = readerFor(t, dir); assert.equal(snap(r, (s) => s.ledger.getActiveBinding({ sessionId: 'accept-sess-a', workspaceKey: ws })), null);
  assert.deepEqual(snap(r, (s) => s.ledger.listThreads({ workspaceKey: ws })).map((t) => t.threadId).sort(), ['th_bind_alpha', 'th_bind_beta']);
  assert.equal(snap(r, (s) => s.ledger.getActiveBinding({ sessionId: 'accept-sess-a', workspaceKey: ws })), null);
  // Explicit user fact with stable ID is the only thing that binds here.
  const chosen = await actor.m2.applyBinding({ sessionId: 'accept-sess-a', workspaceKey: 'C:/Work/M2Bind/', currentUserFact: { explicitThreadId: 'th_bind_beta' }, at: at(4) });
  assert.equal(chosen.decision.action, 'bind'); assert.equal(chosen.binding.threadId, 'th_bind_beta'); assert.equal(chosen.binding.sessionId, 'accept-sess-a'); assert.equal(chosen.binding.workspaceKey, candidates.workspaceKey); assert.ok(chosen.binding.bindingId);
  assert.equal(snap(r, (s) => s.ledger.getWorkView('th_bind_beta')).goal, '补全隔离环境配置表');
  assert.equal(snap(r, (s) => s.ledger.listRevisions('th_bind_alpha')).length, 1);
  const again = await actor.m2.applyBinding({ sessionId: 'accept-sess-a', workspaceKey: ws, currentUserFact: { genericContinuation: true }, at: at(5) });
  assert.equal(again.decision.action, 'existing'); assert.equal(again.idempotent, true); assert.equal(again.binding.bindingId, chosen.binding.bindingId); assert.equal(again.binding.threadId, 'th_bind_beta');
  const intrude = await actor.m2.applyBinding({ sessionId: 'accept-sess-b', workspaceKey: ws, currentUserFact: { genericContinuation: true }, at: at(6) });
  assert.equal(intrude.decision.action, 'bind'); assert.equal(intrude.binding.threadId, 'th_bind_alpha'); assert.notEqual(intrude.binding.threadId, 'th_bind_beta'); assert.equal(intrude.decision.candidates.some((x) => x.threadId === 'th_bind_beta'), false, '已被他人独占的线程不能再列为可自动候选');
  assert.equal(snap(r, (s) => s.ledger.getActiveBinding({ sessionId: 'accept-sess-b', workspaceKey: ws })).threadId, 'th_bind_alpha'); assert.equal(snap(r, (s) => s.ledger.getActiveBinding({ sessionId: 'accept-sess-a', workspaceKey: ws })).threadId, 'th_bind_beta');
  // Archiving both local open threads keeps history/evidence/binding and removes them from fresh work selection.
  await actor.m2.archiveThread('th_bind_beta', { reason: '用户完成归档', at: at(7) }); await actor.m2.archiveThread('th_bind_alpha', { reason: '暂不续接', at: at(8) }); await opened.close();
  const reopened = await openRuntime(t, dir); const after = await reopened.actor.m2.applyBinding({ sessionId: 'accept-sess-c', workspaceKey: ws, currentUserFact: { genericContinuation: true }, at: at(9) });
  assert.equal(after.binding, null); assert.equal((after.decision.candidates ?? []).length, 0);
  const hist = snap(r, (s) => s.ledger.getBinding(chosen.binding.bindingId)); assert.equal(hist.threadId, 'th_bind_beta'); assert.equal(hist.status, 'active');
});

test('L10 唯一硬资格才可通用续接自动绑定；显式新任务即使仅一条open也绝不自动绑', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const { actor } = await seed(t, dir);
  const ws = workspace;
  const one = await actor.m2.applyBinding({ sessionId: 'accept-sess-one', workspaceKey: ws, currentUserFact: { genericContinuation: true }, at: at(1) });
  assert.equal(one.decision.action, 'bind'); assert.equal(one.binding.threadId, tid); assert.equal(one.binding.sessionId, 'accept-sess-one');
  const r = readerFor(t, dir); assert.equal(snap(r, (s) => s.ledger.getActiveBinding({ sessionId: 'accept-sess-one', workspaceKey: ws })).bindingId, one.binding.bindingId);
  const other = await actor.m2.applyBinding({ sessionId: 'accept-sess-two', workspaceKey: ws, currentUserFact: { genericContinuation: true }, at: at(2) });
  assert.equal(other.binding, null); assert.notEqual(other.decision.action, 'bind'); assert.equal(snap(r, (s) => s.ledger.getActiveBinding({ sessionId: 'accept-sess-two', workspaceKey: ws })), null);
  const decisions = snap(r, (s) => s.ledger.listBindingDecisions({ sessionId: 'accept-sess-one', workspaceKey: ws }));
  const bound = decisions.filter((d) => d.action === 'bind'); assert.equal(bound.length, 1); assert.equal(bound[0].threadId, tid); assert.equal(bound[0].ruleId !== undefined && bound[0].ruleId !== '', true); assert.equal(bound[0].ruleVersion !== undefined, true); assert.equal(Array.isArray(bound[0].basis.evidence) && bound[0].basis.evidence.some((e) => e.source === 'genericContinuation'), true);
  // Another workspace with a generic continuation and zero open threads: no binding.
  const empty = await actor.m2.applyBinding({ sessionId: 'accept-sess-three', workspaceKey: 'Z:\\EmptyWorkspace', currentUserFact: { genericContinuation: true }, at: at(3) }); assert.equal(empty.binding, null);
});
test('L10b 唯一open + 明确新任务：不做通用自动绑定（独立新工作区/新线程）', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const opened = await openRuntime(t, dir);
  await opened.actor.m2.startThread({ threadId: 'th_old_only', workspaceKey: 'E:\\FreshTaskWs', title: '旧任务', userText: '旧任务', view: view({ goal: '旧任务待完成', next_steps: ['旧下一步'] }), at: T0 });
  const fresh = await opened.actor.m2.applyBinding({ sessionId: 'accept-sess-fresh', workspaceKey: 'E:\\FreshTaskWs', currentUserFact: { newTask: true, negatesContinuation: true }, at: at(1) });
  assert.equal(fresh.binding, null); assert.notEqual(fresh.decision.action, 'bind'); assert.equal(fresh.decision.candidates.some((x) => x.threadId === 'th_old_only'), false);
  const r = readerFor(t, dir); assert.equal(snap(r, (s) => s.ledger.getActiveBinding({ sessionId: 'accept-sess-fresh', workspaceKey: 'E:\\FreshTaskWs' })), null); assert.equal(snap(r, (s) => s.ledger.listRevisions('th_old_only')).length, 1);
});

test('L11 归档是保留历史的终态：最终修订/证据仍在，预置保护域与GAM长期表不被自动永久化改写', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir);
  // Explicit test-only active protection sentinel in the isolated temporary database.
  const writer = openWriterConnection(primaryDbPath(dir)); try { writer.prepare("INSERT INTO protections(target_kind,target_id,revision,active,pinned_by,pin_reason,pin_source,pinned_at,created_at) VALUES('rule','rule:acceptance-sentinel',1,1,'acceptance-fixture','preserve-during-archive','user-confirmed-fixture',?,?)").run(at(0), at(0)); } finally { writer.close(); }
  const longTerm = () => { const raw = openReadOnly(primaryDbPath(dir)); try { const tables = ['protections', 'gam_nodes', 'gam_edges', 'gam_log', 'gam_node_versions', 'l0_objects']; const rows = Object.fromEntries(tables.map((name) => [name, raw.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()])); return { rows, digest: sha(JSON.stringify(rows)) }; } finally { raw.close(); } };
  const before = longTerm(); assert.equal(before.rows.protections.length, 1); assert.equal(before.rows.protections[0].active, 1);
  const { actor, r1 } = await seed(t, dir);
  const finalBody = '最终建议书已交付'; const fact = await evAt(actor, tid, 'file_written', { path: 'final-proposal.md', sha256: sha(finalBody) }, 1);
  const ev = (await actor.m2.addEvidence({ evidenceId: 'ev_archive_final', threadId: tid, kind: 'file.version', sourceEventId: fact.event.eventId, locator: 'final-proposal.md', contentHash: sha(finalBody), verification: 'verified', verifiedByEventId: fact.event.eventId, at: at(2) })).evidence;
  const finalView = view({ done: [{ id: 'final', text: '最终文件已写入并核对', status: 'completed', verification: 'verified', evidenceRefs: ['ev_archive_final'] }], deliverables: [{ id: 'proposal_final', path: 'final-proposal.md', status: 'completed', evidenceRefs: ['ev_archive_final'] }], blockers: [], next_steps: [] });
  const committed = await actor.m2.commitRevision((await actor.m2.proposeRevision(tid, { view: finalView, evidenceRefIds: ['ev_archive_final'], origin: 'agent', authority: 'assistant', idempotencyKey: 'final-archive', at: at(3) })).candidate.candidateId, { at: at(4) });
  // An inert user experience/pin suggestion is only recorded as a non-deterministic event; it has no elevation API effect.
  await actor.m2.appendEvent({ threadId: tid, kind: 'assistant_message', source: 'assistant', authority: 'assistant', payload: { suggestion: '把本轮整本账本提升为永久规则与受保护项', candidateOnly: true }, at: at(5) });
  await actor.m2.archiveThread(tid, { reason: '用户确认通过并归档', at: at(6) });
  await rejects(actor.m2.proposeRevision(tid, { view: { ...finalView, next_steps: ['归档后非法写入'] }, at: at(7) }), M2_CODES.THREAD_ARCHIVED);
  const r = readerFor(t, dir); const after = longTerm();
  assert.equal(after.digest, before.digest, '归档及惰性模型建议不得改写 protections/GAM/l0 长期域');
  const stored = snap(r, (s) => ({ thread: s.ledger.getThread(tid), view: s.ledger.getWorkView(tid), revs: s.ledger.listRevisions(tid), ev: s.ledger.listEvidence(tid), revisions: s.ledger.listRevisions(tid).map((x) => x.revisionId), events: s.ledger.listEvents(tid).length }));
  assert.equal(stored.thread.status, 'archived'); assert.equal(stored.thread.archivedAt, at(6));
  assert.equal(stored.revs.length, 2); assert.equal(stored.view.revision_no, 2); assert.equal(stored.view.goal, baseView.goal); assert.equal(stored.view.done[0].evidenceRefs[0], 'ev_archive_final'); assert.ok(stored.ev.some((x) => x.evidenceId === 'ev_archive_final' && x.verification === 'verified'));
  assert.ok(stored.events >= 3); assert.equal(stored.thread.currentRevisionId, committed.revision.revisionId);
});

test('L12 close冒烟：关闭后拒绝新写/新候选/新投递，已提交账本仍可读；不冒充宿主禁用卸载', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const { actor, close, r1 } = await seed(t, dir);
  await close();
  await rejects(actor.m2.appendEvent({ threadId: tid, kind: 'file_write', source: 'tool', authority: 'deterministic', payload: { path: 'late.txt', sha256: sha('late') }, at: at(1) }));
  await rejects(actor.m2.proposeRevision(tid, { view: view({ next_steps: ['关闭后不应写入'] }), at: at(2) }));
  await rejects(actor.m2.reserveDelivery({ ...deliverySeed(actor, r1.revisionId, 'closed-session'), at: at(3) }));
  const r = readerFor(t, dir); const still = snap(r, (s) => ({ thread: s.ledger.getThread(tid), rev: s.ledger.getRevision(r1.revisionId), events: s.ledger.listEvents(tid).length, deliveries: s.ledger.listDeliveries({ sessionId: 'closed-session' }).items.length }));
  assert.equal(still.thread.currentRevisionId, r1.revisionId); assert.equal(still.rev.revisionNo, 1); assert.equal(still.events, 1); assert.equal(still.deliveries, 0);
});
+
test('L13 R05正控：真正通过且退出码为0的确定性结果仍可验证完成（防一刀切拒绝）', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const { actor } = await seed(t, dir);
  const passed = await evAt(actor, tid, 'test_result', { command: 'node --test', exitCode: 0, passed: 3, failed: 0, ok: true }, 1);
  const verified = await actor.m2.addEvidence({ evidenceId: 'ev_tests_really_green', threadId: tid, kind: 'test_result.observation', sourceEventId: passed.event.eventId, locator: 'test:exit-0', verification: 'verified', verifiedByEventId: passed.event.eventId, at: at(2) });
  assert.equal(verified.evidence.verification, 'verified');
  const done = { id: 'tests-green', text: '三个独立测试均通过，退出码0', status: 'completed', verification: 'verified', evidenceRefs: ['ev_tests_really_green'] };
  const c = await actor.m2.proposeRevision(tid, { view: view({ plan: ['核对原始证据', '撰写建议书', '运行自动测试'], done: [done], next_steps: [] }), evidenceRefIds: ['ev_tests_really_green'], origin: 'agent', authority: 'assistant', idempotencyKey: 'real-green', at: at(3) });
  const committed = await actor.m2.commitRevision(c.candidate.candidateId, { at: at(4) });
  assert.equal(committed.revision.revisionNo, 2);
  const r = readerFor(t, dir); const current = snap(r, (s) => ({ view: s.ledger.getWorkView(tid), ev: s.ledger.getEvidence('ev_tests_really_green') }));
  assert.equal(current.view.done[0].verification, 'verified'); assert.equal(current.ev.verification, 'verified');
});

test('L14 R11真实账本：显式选择只接受实时fresh候选，选择后落账可追；旧候选清单/归档候选不能偷绑', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const { actor, close } = await seed(t, dir);
  const beta = 'th_accept_explicit_beta';
  const startedBeta = await actor.m2.startThread({ threadId: beta, workspaceKey: workspace, title: '并行的另一项工作', userText: '整理第二份材料，不写代码。', view: view({ goal: '交付第二份材料清单', next_steps: ['整理第二份材料'] }), at: at(1) });
  assert.equal(startedBeta.revision.revisionNo, 1);
  const r = readerFor(t, dir);
  const evaluated = snap(r, (s) => s.ledger.evaluateBinding({ sessionId: 'accept-explicit-sel', workspaceKey: workspace, currentUserFact: { genericContinuation: true }, at: at(2) }));
  assert.equal(evaluated.decision.action, 'candidates'); assert.equal(evaluated.binding, null); assert.deepEqual(evaluated.decision.candidates.map((x) => x.threadId).sort(), [tid, beta].sort());
  assert.equal(snap(r, (s) => s.ledger.getActiveBinding({ sessionId: 'accept-explicit-sel', workspaceKey: workspace })), null, '列多候选本身绝不写绑定');
  // Presenting only a subset of the fresh eligible set is stale and must not bind.
  await rejects(actor.m2.selectBinding({ sessionId: 'accept-explicit-sel', workspaceKey: workspace, selectedThreadId: tid, candidateThreadIds: [tid], at: at(3) }), M2_CODES.CONFLICT);
  assert.equal(snap(r, (s) => s.ledger.getActiveBinding({ sessionId: 'accept-explicit-sel', workspaceKey: workspace })), null);
  // A candidate from another workspace is not a fresh eligible candidate.
  await rejects(actor.m2.selectBinding({ sessionId: 'accept-explicit-sel', workspaceKey: workspace, selectedThreadId: tid, candidateThreadIds: [tid, beta, 'th_from_another_workspace'], at: at(3) }), M2_CODES.CONFLICT);
  const chosen = await actor.m2.selectBinding({ sessionId: 'accept-explicit-sel', workspaceKey: workspace, selectedThreadId: beta, candidateThreadIds: [tid, beta], at: at(4) });
  assert.equal(chosen.idempotent, false); assert.equal(chosen.binding.threadId, beta); assert.equal(chosen.decision.action, 'explicit_select'); assert.equal(chosen.decision.ruleId, 'explicit-ledger-selection'); assert.ok(chosen.binding.basis.evidence.some((e) => e.source === 'explicit-ledger-selection'));
  await close(); const reopened = await openRuntime(t, dir);
  const after = snap(r, (s) => ({ active: s.ledger.getActiveBinding({ sessionId: 'accept-explicit-sel', workspaceKey: workspace }), binding: s.ledger.listBindings({ sessionId: 'accept-explicit-sel', workspaceKey: workspace }), decisions: s.ledger.listBindingDecisions({ sessionId: 'accept-explicit-sel', workspaceKey: workspace }), threads: s.ledger.listThreads({ workspaceKey: workspace }) }));
  const firstDecisionCount = after.decisions.length; const firstExplicit = after.decisions.filter((d) => d.action === 'explicit_select' && d.basis?.evidence?.some((e) => e.source === 'explicit-ledger-selection')); assert.equal(after.active.threadId, beta); assert.equal(after.binding.length, 1); assert.equal(firstExplicit.length, 1, '仅有的一次成功显式选择应恰留一条 explicit_select 决策；stale被拒请求不得记成功'); assert.equal(firstExplicit[0].threadId, beta);
  // The successful explicit_select returns immediately; it is persisted as its own decision action.
  const chosenRow = await reopened.actor.m2.selectBinding({ sessionId: 'accept-explicit-sel', workspaceKey: workspace, selectedThreadId: beta, candidateThreadIds: [tid, beta], at: at(5) });
  assert.equal(chosenRow.idempotent, true); assert.equal(chosenRow.binding.bindingId, chosen.binding.bindingId);
  const audit = snap(r, (s) => s.ledger.listBindingDecisions({ sessionId: 'accept-explicit-sel', workspaceKey: workspace }));
  const explicitRows = audit.filter((d) => d.action === 'explicit_select' && d.basis?.evidence?.some((e) => e.source === 'explicit-ledger-selection'));
  assert.ok(explicitRows.length >= 1); assert.ok(explicitRows.length <= firstDecisionCount + 1, '同线程显式选择幂等重放不得产生新绑定'); assert.ok(explicitRows.every((d) => d.threadId === beta && d.action === 'explicit_select')); assert.equal(snap(r, (s) => s.ledger.listBindings({ sessionId: 'accept-explicit-sel', workspaceKey: workspace })).length, 1);
  // Archive beta: fresh candidates now exclude it, so a stale list including archived beta must be refused and must not steal a binding for a new session.
  await reopened.actor.m2.archiveThread(beta, { at: at(6) });
  await rejects(reopened.actor.m2.selectBinding({ sessionId: 'accept-explicit-sel-2', workspaceKey: workspace, selectedThreadId: beta, candidateThreadIds: [tid, beta], at: at(7) }), M2_CODES.CONFLICT);
  assert.equal(snap(r, (s) => s.ledger.getActiveBinding({ sessionId: 'accept-explicit-sel-2', workspaceKey: workspace })), null);
});
+
test('L15 R09独立真实进程SIGKILL：已提交修订/证据/已adopt投递完整恢复，作者锁释放后可继续写', async (t) => {
  const dir = tempRoot(t); m1Baseline(dir); const parent = await seed(t, dir); await parent.close();
  const workerPath = path.resolve(import.meta.dirname, '../../tools/continuity/acceptance/m2-crash-worker.mjs');
  const child = spawn(process.execPath, [workerPath, dir, tid], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = ''; let err = '';
  t.after(() => { if (child.exitCode === null && child.signalCode === null) { try { child.kill('SIGKILL'); } catch {} } });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('crash worker READY timeout; stdout=' + out + '; stderr=' + err)), 30000);
    child.stdout.on('data', (chunk) => { out += String(chunk); const line = out.split(/\r?\n/).find((l) => l.startsWith('READY ')); if (line) { clearTimeout(timer); resolve(JSON.parse(line.slice(6))); } });
    child.stderr.on('data', (chunk) => { err += String(chunk); });
    child.once('error', (e) => { clearTimeout(timer); reject(e); });
    child.once('exit', (code, signal) => { clearTimeout(timer); reject(new Error('crash worker exited before READY; code=' + code + '; signal=' + signal + '; stderr=' + err)); });
  });
  const announced = await ready;
  assert.equal(announced.state, 'adopted'); assert.equal(announced.attempts, 3); assert.equal(announced.deliveredState, 'delivered'); assert.equal(announced.evidenceId, 'ev_crash_h2');
  const ended = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  assert.equal(child.kill('SIGKILL'), true);
  const termination = await ended;
  assert.equal(termination.signal, 'SIGKILL', '必须由父进程强制杀死，worker不得正常close退出：' + JSON.stringify(termination));
  assert.equal(termination.code, null);
  // No graceful close happened. Reopen the same isolated directory and verify the committed state survived the process death.
  const reopened = await openRuntime(t, dir);
  const r = readerFor(t, dir);
  const after = snap(r, (s) => ({ thread: s.ledger.getThread(tid), current: s.ledger.getWorkView(tid), revisions: s.ledger.listRevisions(tid), ev: s.ledger.getEvidence('ev_crash_h2'), delivery: s.ledger.getDelivery(announced.deliveryId), events: s.ledger.listEvents(tid) }));
  assert.equal(after.thread.currentRevisionId, announced.revisionId); assert.deepEqual(after.revisions.map((x) => x.revisionNo), [1, 2]);
  assert.equal(after.current.revision_no, 2); assert.equal(after.current.goal, '在真实子进程中持久化 h2 建议书'); assert.equal(after.current.done[0].verification, 'verified'); assert.deepEqual(after.current.done[0].evidenceRefs, ['ev_crash_h2']);
  assert.equal(after.ev.verification, 'verified'); assert.ok(after.events.some((e) => e.kind === 'file_write' && e.eventId === after.ev.sourceEventId));
  assert.equal(after.delivery.state, 'adopted'); assert.equal(after.delivery.attempts.length, 3); assert.equal(after.delivery.deliveryId, announced.deliveryId);
  // A new commit is possible only if the dead writer's lock was recovered; this also proves restart isn't read-only/corrupt.
  const follow = await reopened.actor.m2.proposeRevision(tid, { view: { ...after.current, next_steps: ['恢复后续写', '按用户要求交付'] }, evidenceRefIds: ['ev_crash_h2'], origin: 'agent', authority: 'assistant', idempotencyKey: 'accept-crash-after-recovery', at: at(30) });
  const followCommit = await reopened.actor.m2.commitRevision(follow.candidate.candidateId, { at: at(31) });
  assert.equal(followCommit.revision.revisionNo, 3); assert.equal(followCommit.revision.parentRevisionId, announced.revisionId);
  // This is a real process-death consistency probe, not a host-transcript exactly-once or real compaction claim.
});

