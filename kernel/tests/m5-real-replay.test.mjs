import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CARD_BUDGETS, renderContinuationCard } from '../continuity/card.js';
import { runM5RealReplay, summarizeM5Replay, SESSION, WORKSPACE, TARGET_TEXT } from '../../tools/continuity/m5/m5-real-replay.mjs';

const FIXED_HASH = 'a'.repeat(64);
const CORRECTED_GOAL = '先提交两页风险清单（合成回放用户纠正）；不写完整建议书。';
const CORRECTED_PLANS = ['列出前三项最高风险及触发条件', '把两页风险清单保存到 synthetic/m5/risk-register.md'];
const OLD_PLAN_MARKERS = ['起草验收标准、失败边界和后续行动三节', '执行本地文档校验脚本', '运行本地文档校验并交付建议书'];
const VERIFIED_CHECK = '已运行本地文档校验脚本，宿主记录 exit 0（仅证明命令成功，不证明正文质量）';
const COMPACT_EPOCH = 'cmp:11111111-2222-4333-8444-000000000001';

function cardFor(done) {
  const view = {
    thread_id: 'th-m5-regression', workspace_key: 'c:/Work/M5Regression', title: 'M5 verification-status regression',
    status: 'open', revision_no: 1, revision_id: 'rev-m5-regression-1', revision_hash: FIXED_HASH, as_of_seq: 1,
    goal: '核对完成项的证据语义。', constraints: [], plan: [], done, decisions: [], deliverables: [], blockers: [], next_steps: [], continuity: {}, source_event_ids: [],
  };
  const rendered = renderContinuationCard({ view, kind: 'full' });
  const section = (slot) => rendered.sections.find((entry) => entry.slot === slot).text;
  return { done: section('done'), unverified: section('unverified') };
}

test('M5-CARD-01 completed lifecycle status plus affirmative verification is rendered as verified progress', () => {
  const evidence = { id: 'ev-card-ok', verification: 'verified' };
  const positive = [
    { id: 'done-m2-shape', text: 'CHECK_STANDARD_M2_ITEM', status: 'completed', verification: 'verified', evidenceRefs: ['ev-card-ok'] },
    { id: 'done-nested-evidence', text: 'CHECK_NESTED_EVIDENCE', status: 'completed', verification: 'verified', evidence: [evidence] },
    { id: 'done-verified-true', text: 'CHECK_BOOLEAN_VERIFIED', status: 'completed', verified: true, evidenceRefs: [{ evidenceId: 'ev-card-ok', verification: 'verified' }] },
    { id: 'done-status-verified-legacy', text: 'CHECK_LEGACY_STATUS_VERIFIED', status: 'verified', evidenceRefs: ['ev-card-ok'] },
  ];
  for (const item of positive) {
    const rendered = cardFor([item]);
    assert.match(rendered.done, new RegExp(item.text), item.id + ' must count as verified done');
    assert.equal(rendered.unverified, '（无）', item.id + ' must not also appear as unverified');
    assert.doesNotMatch(rendered.done, /未知\/未验证|verified 但无可用证据/);
  }
  const actual = cardFor([positive[0]]);
  assert.match(actual.done, /status：completed；verification：verified/);
  assert.match(actual.done, /evidenceRefs：ev-card-ok/);
});

test('M5-CARD-02 lifecycle completed alone never certifies success and denials or unusable evidence stay excluded', () => {
  const usable = ['ev-card-ok'];
  const notVerified = [
    ['completed without any verification alias', { id: 'neg-completed-only', text: 'NEG_COMPLETED_ONLY', status: 'completed', evidenceRefs: usable }, /unknown，未知\/未验证/],
    ['completed with claimed verification', { id: 'neg-claimed', text: 'NEG_CLAIMED', status: 'completed', verification: 'claimed', evidenceRefs: usable }, /claimed，未验证声称/],
    ['completed with failed verification', { id: 'neg-failed', text: 'NEG_FAILED', status: 'completed', verification: 'failed', evidenceRefs: usable }, /failed，失败/],
    ['completed with pending verification', { id: 'neg-pending', text: 'NEG_PENDING', status: 'completed', verification: 'pending', evidenceRefs: usable }, /unknown，未知\/未验证/],
    ['verified verification but failed lifecycle status', { id: 'neg-status-failed', text: 'NEG_STATUS_FAILED', status: 'failed', verification: 'verified', evidenceRefs: usable }, /failed，失败/],
    ['verified verification but pending lifecycle status', { id: 'neg-status-pending', text: 'NEG_STATUS_PENDING', status: 'pending', verification: 'verified', evidenceRefs: usable }, /unknown，未知\/未验证/],
    ['verified verification but no evidence', { id: 'neg-no-evidence', text: 'NEG_NO_EVIDENCE', status: 'completed', verification: 'verified', evidenceRefs: [] }, /verified 但无可用证据，不计完成/],
    ['verified item but evidence only lifecycle completed', { id: 'neg-evidence-completed', text: 'NEG_EVIDENCE_COMPLETED', status: 'completed', verification: 'verified', evidenceRefs: [{ id: 'ev-only-completed', status: 'completed' }] }, /verified 但无可用证据，不计完成/],
    ['verified item but failed evidence', { id: 'neg-evidence-failed', text: 'NEG_EVIDENCE_FAILED', status: 'completed', verification: 'verified', evidenceRefs: [{ id: 'ev-failed', verification: 'failed' }] }, /verified 但无可用证据，不计完成/],
    ['completed plus verified:false', { id: 'neg-explicit-false', text: 'NEG_EXPLICIT_FALSE', status: 'completed', verified: false, evidenceRefs: usable }, /unknown，未知\/未验证/],
  ];
  for (const [label, item, expectedLabel] of notVerified) {
    const rendered = cardFor([item]);
    assert.equal(rendered.done, '尚无已验证完成。', label + ' must not enter done');
    assert.match(rendered.unverified, new RegExp(item.text), label + ' must remain visible under unverified');
    assert.match(rendered.unverified, expectedLabel, label + ' must keep its non-affirmative classification');
  }
});

test('M5-CARD-03 incremental tight view keeps verified completion evidence without replaying a long legacy title', () => {
  assert.equal(CARD_BUDGETS.incrementalHard, 250, 'the incremental hard budget must stay 250 tokens');
  const evidenceId = 'ev_ing_fact_7bef51f323479322e526a3291fcf4749';
  const threadId = 'th_ing_0123456789abcdef0123456789abcdef';
  const priorView = {
    thread_id: threadId, workspace_key: 'c:/Work/M5IncrementalRegression', title: TARGET_TEXT,
    status: 'open', revision_no: 4, revision_id: 'rev-m5-regression-4', revision_hash: FIXED_HASH, as_of_seq: 7,
    goal: CORRECTED_GOAL, constraints: ['仅提交两页风险清单，不写完整建议书'], plan: CORRECTED_PLANS,
    done: [], decisions: [], deliverables: [{ id: 'm5-risk-register-draft', text: '两页风险清单草案', status: 'pending_review', verification: 'unverified' }],
    blockers: [], next_steps: ['保存两页风险清单并等待用户确认'], continuity: {}, source_event_ids: [],
  };
  const nextView = structuredClone(priorView);
  nextView.revision_no = 5; nextView.revision_id = 'rev-m5-regression-5'; nextView.as_of_seq = 8;
  nextView.done = [{
    id: 'm5-delivery-check', text: '最终交付校验命令成功；正文质量与用户验收未由脚本判定',
    status: 'completed', verification: 'verified', evidenceRefs: [evidenceId],
  }];
  nextView.deliverables = [{
    id: 'm5-risk-register-draft', text: '两页风险清单（最终交付） synthetic/m5/risk-register.md',
    status: 'completed', verification: 'verified', evidenceRefs: [evidenceId],
  }];

  const incremental = renderContinuationCard({ view: nextView, kind: 'incremental', baseRevision: priorView });
  assert.equal(incremental.kind, 'incremental');
  assert.deepEqual(incremental.sections.map((section) => section.slot), ['done', 'unverified', 'deliverables']);
  assert.ok(incremental.tokens <= CARD_BUDGETS.incrementalHard, 'verified progress must fit the unchanged incremental hard budget: ' + incremental.tokens);
  assert.deepEqual(incremental.warnings, []);
  assert.match(incremental.text, /^工作线程：…89abcdef｜修订 r5｜截至事件 #8$/m);
  assert.ok(!incremental.text.includes(TARGET_TEXT), 'the complete old raw title must not consume the incremental card');
  assert.equal(incremental.sourcePointers.threadId, threadId, 'the full stable thread id remains in source pointers');
  const bySlot = Object.fromEntries(incremental.sections.map((section) => [section.slot, section.text]));
  assert.ok(bySlot.done.includes('最终交付校验命令成功'));
  assert.ok(bySlot.done.includes('evidenceRefs：' + evidenceId));
  assert.match(bySlot.done, /status：completed；verification：verified/);
  assert.equal(bySlot.unverified, '（无）');
  assert.ok(bySlot.deliverables.includes('两页风险清单（最终交付） synthetic/m5/risk-register.md'));
  assert.ok(bySlot.deliverables.includes('evidenceRefs：' + evidenceId));
  assert.match(bySlot.deliverables, /status：completed；verification：verified/);
  assert.ok(!incremental.text.includes('m5-recommendation-draft'));
  assert.ok(!incremental.text.includes('请基于本轮提供的三份本地调研材料'));

  const full = renderContinuationCard({ view: nextView, kind: 'full' });
  assert.match(full.text, /工作线程：请基于本轮提供的三份本地调研材料/, 'full cards keep the existing title display contract');
});

test('M5-REPLAY-01 seven-turn isolated runtime replay: real ledger, scripted model, verified progress and authoritative correction', { timeout: 60000 }, async () => {
  const raw = await runM5RealReplay({ cleanup: true });
  assert.equal(raw.ok, true, raw.error ? raw.error.stack || raw.error.message : 'replay failed');
  const s = summarizeM5Replay(raw);
  assert.equal(s.synthetic, true);
  assert.equal(raw.realModel, false, 'the candidate is a deterministic scripted model, not a real-model behavioural result');
  assert.equal(raw.realHost, false, 'the host adapter is in-process fake, not DSH');
  assert.equal(fs.existsSync(raw.tempDataDir), false, 'temporary SQLite directory must be cleaned after the replay');
  assert.deepEqual(s.runtime, { enabled: true, semanticProviderAvailable: true, initError: null, closed: true });
  assert.deepEqual(s.host.listenerCountsAfterRun, { preStep: 0, sessionEvent: 0, llmStream: 0, toolsResult: 0, turnStopping: 0 });
  assert.deepEqual({ flushed: s.host.sessionsFlushed, queries: s.host.sessionQueryCalls, events: s.host.eventCount }, { flushed: 5, queries: 12, events: 6 });

  // Four full cards plus the now-deliverable completion increment reached the host transcript; every delivery was acknowledged then adopted, with an explicit attempt trail.
  assert.equal(s.deliveries.length, 5);
  for (const delivery of s.deliveries) {
    assert.equal(delivery.state, 'adopted');
    assert.deepEqual(delivery.attempts.map((a) => a.eventType), ['operator.reserve', 'host.ack', 'host.request.observed']);
    assert.deepEqual(delivery.attempts.map((a) => a.to), ['prepared', 'delivered', 'adopted']);
  }
  assert.deepEqual(s.deliveries.map((delivery) => delivery.kind), ['full', 'full', 'full', 'full', 'incremental']);
  assert.deepEqual(s.turns.map((t) => t.outcome), ['appended', 'appended', 'appended', 'duplicate-revision', 'appended', 'appended', 'duplicate-revision']);
  const [t1, t2, t3, t4, t5, t6, t7] = s.turns;

  // T1: cold pre-step card is assembled before the async semantic candidate commits; record that real limitation explicitly.
  assert.equal(t1.revisionNo, 1);
  assert.equal(t1.change.kind, 'full');
  assert.equal(t1.appendedCount, 1);
  assert.equal(t1.card.chars, 375);
  assert.equal(t1.card.sha256, 'aa1fc45a58c69f7d2cf2bc9da80367afd27df46ff94f0511939e020261442981');
  assert.equal(t1.budget.bySlot.continuation_full, 231);
  assert.match(t1.card.text, /^【忆痕·续接卡｜全量｜非用户新指令】/);
  assert.ok(t1.card.text.includes(TARGET_TEXT));
  assert.match(t1.card.text, /有效约束：\n（当前无）/);
  assert.match(t1.card.text, /已接受计划：\n（当前无）/);
  assert.doesNotMatch(t1.card.text, /完成中文改进建议书：写清自动续接的验收标准/);
  assert.equal(t1.delivery.state, 'prepared');
  assert.equal(t1.delivery.kind, 'full');

  // T2: generic '继续' after real tool evidence gets a full card with verified progress in the right section.
  assert.equal(t2.revisionNo, 3);
  assert.equal(t2.kind, 'full');
  assert.equal(t2.epoch, 'ctx-initial');
  assert.equal(t2.change.reason, 'goal-changed');
  assert.equal(t2.appendedCount, 1);
  assert.deepEqual(t2.sourceKinds, ['engram-continuation-card']);
  assert.equal(t2.card.chars, 738);
  assert.equal(t2.card.sha256, '5a1ba976544014bc8e5b22134829b449ca766c994057918e370f9c6884b41ecd');
  assert.equal(t2.budget.bySlot.continuation_full, 382);
  assert.equal(t2.budget.bySlot.association, 0);
  assert.deepEqual(t2.warnings, []);
  assert.ok(t2.card.text.includes('完成中文改进建议书：写清自动续接的验收标准、失败边界与后续行动。'));
  assert.ok(t2.card.text.includes('- 不得读写真实用户记忆库或桌面 profile\n- 交付前逐项核对证据，未验证项必须标 pending\n- 只做本地文档，不改生产代码、不安装、不联网'));
  assert.ok(t2.card.text.includes('已完成（仅 verified + 证据）：\n- ' + VERIFIED_CHECK + '（evidenceRefs：'));
  assert.match(t2.card.text, /id：m5-local-check；status：completed；verification：verified/);
  assert.ok(t2.card.text.includes('未验证声称 / 失败 / 未知（不计完成）：\n（无）'));
  assert.ok(t2.card.text.includes('id：m5-recommendation-draft；status：pending_review；verification：unverified'));
  assert.ok(!t2.card.text.includes('m5-risk-register-draft'));
  assert.equal(t2.delivery.state, 'prepared');
  assert.equal(t2.newDeliveries.length, 1);
  assert.equal(t2.newDeliveries[0].state, 'adopted');

  // T3: compaction checkpoint opens a new epoch. Even after prior chat is wiped, the durable view is reassembled as one full card.
  assert.equal(t3.revisionNo, 3);
  assert.equal(t3.kind, 'full');
  assert.equal(t3.epoch, COMPACT_EPOCH);
  assert.equal(t3.change.reason, 'new-scope-or-no-prior-delivery');
  assert.equal(t3.appendedCount, 1);
  assert.equal(t3.card.chars, 738);
  assert.equal(t3.card.sha256, '46a50aca3606e025d1a9740dda3b3edd93a2461cab4c8f819b36433f3c864b0a');
  assert.notEqual(t3.card.sha256, t2.card.sha256);
  assert.equal(t3.budget.bySlot.continuation_full, 382);
  assert.ok(t3.card.text.includes('截至事件 #4'));
  assert.ok(t3.card.text.includes(VERIFIED_CHECK));
  assert.ok(t3.card.text.includes('未验证声称 / 失败 / 未知（不计完成）：\n（无）'));
  assert.equal(t3.delivery.state, 'prepared');
  assert.equal(t3.newDeliveries.length, 1);
  assert.equal(t3.newDeliveries[0].state, 'adopted');
  assert.equal(t3.newDeliveries[0].contextEpoch, COMPACT_EPOCH);

  // T4: closing and reopening the real runtime in the same epoch does not append the same revision again.
  assert.equal(t4.revisionNo, 3);
  assert.equal(t4.kind, 'full');
  assert.equal(t4.epoch, COMPACT_EPOCH);
  assert.equal(t4.appendedCount, 0);
  assert.equal(t4.card, null);
  assert.equal(t4.newDeliveries.length, 0);
  assert.equal(t4.delivery.state, 'adopted');

  // T5: authoritative user correction changes goal/plan/deliverable before the next continuation; old plan and done claims disappear.
  assert.equal(t5.revisionNo, 4);
  assert.equal(t5.kind, 'full');
  assert.equal(t5.epoch, COMPACT_EPOCH);
  assert.equal(t5.appendedCount, 1);
  assert.equal(t5.card.chars, 590);
  assert.equal(t5.card.sha256, '8aec4de8921c5c8350bd1bf09136202b2abc4e5ded774ebde15aa87bcdf0fc9f');
  assert.equal(t5.budget.bySlot.continuation_full, 325);
  assert.equal(t5.delivery.state, 'prepared');
  assert.equal(t5.ledger.goal, CORRECTED_GOAL);
  assert.deepEqual(t5.ledger.plan, CORRECTED_PLANS);
  assert.deepEqual(t5.ledger.done, []);
  assert.equal(t5.ledger.deliverables.length, 1);
  assert.deepEqual({ id: t5.ledger.deliverables[0].id, status: t5.ledger.deliverables[0].status, verification: t5.ledger.deliverables[0].verification }, { id: 'm5-risk-register-draft', status: 'pending_review', verification: 'unverified' });
  assert.ok(t5.ledger.constraints.includes('仅提交两页风险清单，不写完整建议书'));
  assert.ok(t5.card.text.includes('当前目标：\n' + CORRECTED_GOAL));
  assert.ok(t5.card.text.includes('已完成（仅 verified + 证据）：\n尚无已验证完成。'));
  assert.ok(t5.card.text.includes('- 列出前三项最高风险及触发条件\n- 把两页风险清单保存到 synthetic/m5/risk-register.md'));
  assert.ok(t5.card.text.includes('用户纠正：改用两页风险清单，替代原三节建议书计划'));
  assert.ok(t5.card.text.includes('两页风险清单草案 synthetic/m5/risk-register.md'));
  for (const oldPlan of OLD_PLAN_MARKERS) {
    assert.ok(!t5.ledger.plan.includes(oldPlan));
    assert.ok(!t5.card.text.includes(oldPlan), 'old plan must not remain in corrected card body: ' + oldPlan);
  }
  assert.ok(!t5.card.text.includes('m5-recommendation-draft'));
  assert.ok(!t5.card.text.includes('m5-local-check'));

  // T6: the verified completion increment now fits the unchanged 250-token hard budget and reaches the host.
  // It contains only changed fields, with the full verified evidence refs and the unverified boundary intact.
  const evidenceId = 'ev_ing_fact_7bef51f323479322e526a3291fcf4749';
  assert.equal(t6.revisionNo, 5);
  assert.equal(t6.kind, 'incremental');
  assert.equal(t6.epoch, COMPACT_EPOCH);
  assert.deepEqual(t6.change.changedFields, ['done', 'deliverables']);
  assert.equal(t6.appendedCount, 1);
  assert.equal(t6.card.chars, 472);
  assert.equal(t6.delivery.kind, 'incremental');
  assert.equal(t6.delivery.state, 'prepared');
  assert.ok(Number.isInteger(t6.budget.bySlot.continuation_incremental));
  assert.ok(t6.budget.bySlot.continuation_incremental > 0);
  assert.ok(t6.budget.bySlot.continuation_incremental <= CARD_BUDGETS.incrementalHard, 'actual tokenizer count must stay within the unchanged incremental hard budget');
  assert.equal(t6.budget.bySlot.continuation_full, 0);
  assert.equal(t6.budget.bySlot.association, 0);
  assert.deepEqual(t6.warnings, []);
  assert.deepEqual(t6.budget.warnings, []);
  assert.deepEqual(t6.budget.excluded, []);
  assert.equal(t6.budget.cardExclusion, undefined);
  assert.equal(t6.newDeliveries.length, 1);
  const completionDelivery = t6.newDeliveries[0];
  assert.deepEqual({ revisionNo: completionDelivery.revisionNo, kind: completionDelivery.kind, state: completionDelivery.state, contextEpoch: completionDelivery.contextEpoch },
    { revisionNo: 5, kind: 'incremental', state: 'adopted', contextEpoch: COMPACT_EPOCH });
  assert.equal(completionDelivery.materialId, t6.delivery.materialId);
  assert.equal(completionDelivery.textSha256, t6.card.sha256);
  assert.match(completionDelivery.textSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(completionDelivery.attempts.map((a) => a.eventType), ['operator.reserve', 'host.ack', 'host.request.observed']);
  assert.deepEqual(completionDelivery.attempts.map((a) => a.to), ['prepared', 'delivered', 'adopted']);
  assert.match(t6.card.text, /^【忆痕·续接卡｜增量｜非用户新指令】/);
  assert.match(t6.card.text, /^工作线程：…[0-9a-f]{8}｜修订 r5｜截至事件 #8$/m);
  assert.ok(!t6.card.text.includes(TARGET_TEXT), 'the long old title is not replayed in the incremental completion card');
  assert.ok(!t6.card.text.includes('请基于本轮提供的三份本地调研材料'));
  assert.ok(t6.card.text.includes('已完成（仅 verified + 证据）：\n- 最终交付校验命令成功；正文质量与用户验收未由脚本判定（evidenceRefs：' + evidenceId + '；id：m5-delivery-check；status：completed；verification：verified）'));
  assert.ok(t6.card.text.includes('未验证声称 / 失败 / 未知（不计完成）：\n（无）'));
  assert.ok(t6.card.text.includes('关键产物：\n- 两页风险清单（最终交付） synthetic/m5/risk-register.md（evidenceRefs：' + evidenceId + '；id：m5-risk-register-draft；status：completed；verification：verified）'));
  assert.equal(t6.card.text.split('evidenceRefs：' + evidenceId).length - 1, 2, 'both changed verified items retain the full evidence reference');
  assert.ok(!t6.card.text.includes('m5-local-check'));
  assert.ok(!t6.card.text.includes('m5-recommendation-draft'));
  for (const oldPlan of OLD_PLAN_MARKERS) assert.ok(!t6.card.text.includes(oldPlan));
  const incrementalInHost = s.deliveries.at(-1);
  assert.deepEqual({ kind: incrementalInHost.kind, state: incrementalInHost.state, revisionNo: incrementalInHost.revisionNo, contextEpoch: incrementalInHost.contextEpoch },
    { kind: 'incremental', state: 'adopted', revisionNo: 5, contextEpoch: COMPACT_EPOCH });
  assert.equal(incrementalInHost.materialId, t6.delivery.materialId);
  assert.equal(incrementalInHost.textSha256, t6.card.sha256);
  assert.equal(incrementalInHost.attempts.length, 3);

  // T7: the same completion state is not injected twice. The already-adopted increment is the current delivery.
  assert.equal(t7.revisionNo, 5);
  assert.equal(t7.kind, 'incremental');
  assert.equal(t7.appendedCount, 0);
  assert.equal(t7.card, null);
  assert.deepEqual(t7.warnings, []);
  assert.equal(t7.newDeliveries.length, 0);
  assert.equal(t7.delivery.state, 'adopted');
  assert.equal(t7.delivery.idempotent, true);
  assert.equal(t7.delivery.materialId, t6.delivery.materialId);
  assert.equal(t7.delivery.textSha256, t6.card.sha256);
  assert.equal(s.deliveries.length, 5, 'only T6 appends one new incremental delivery; T7 is an idempotent repeat');

  // Final effective ledger after completion evidence: the corrected goal stays authoritative, the old plan stays gone,
  // and the one corrected deliverable is verified/completed without a duplicate pending twin.
  const finalView = t7.ledger;
  assert.equal(finalView.revisionNo, 5);
  assert.equal(finalView.goal, CORRECTED_GOAL);
  assert.deepEqual(finalView.plan, CORRECTED_PLANS);
  assert.equal(finalView.constraints.length, 4);
  assert.ok(finalView.constraints.includes('仅提交两页风险清单，不写完整建议书'));
  assert.equal(finalView.done.length, 1);
  assert.deepEqual({ id: finalView.done[0].id, status: finalView.done[0].status, verification: finalView.done[0].verification }, { id: 'm5-delivery-check', status: 'completed', verification: 'verified' });
  assert.match(finalView.done[0].text, /^最终交付校验命令成功；正文质量与用户验收未由脚本判定$/);
  assert.equal(finalView.deliverables.length, 1);
  assert.deepEqual({ id: finalView.deliverables[0].id, status: finalView.deliverables[0].status, verification: finalView.deliverables[0].verification }, { id: 'm5-risk-register-draft', status: 'completed', verification: 'verified' });
  assert.equal(finalView.deliverables[0].text, '两页风险清单（最终交付） synthetic/m5/risk-register.md');
  assert.deepEqual(finalView.deliverables[0].evidenceRefs, finalView.done[0].evidenceRefs);
  assert.equal(finalView.deliverables.filter((item) => item.id === 'm5-risk-register-draft').length, 1);
  assert.equal(finalView.deliverables.some((item) => item.id === 'm5-recommendation-draft'), false);
  assert.equal(finalView.deliverables.some((item) => item.status === 'pending_review'), false);
  assert.equal(finalView.done.some((item) => item.status === 'pending_review'), false);
  assert.deepEqual(finalView.nextSteps, ['保存两页风险清单并等待用户确认']);
  assert.deepEqual(finalView.continuity, { m5Replay: 'scripted-v1', phase: 'completed-reported' });
  for (const oldPlan of OLD_PLAN_MARKERS) assert.ok(!finalView.plan.includes(oldPlan));

  // The replay drives only the controlled host adapter and scripted candidate provider; there is no model tool loop.
  // The 12 sessionQuery reads belong to continuity observation/recovery, not an agent-initiated recall.
  assert.equal(s.calls.length, 9);
  assert.equal(s.calls.filter((call) => call.decision.startsWith('delta:')).length, 2);
  assert.equal(s.calls.filter((call) => call.decision.startsWith('null:')).length, 6);
  assert.equal(s.host.sessionQueryCalls, 12);
  assert.equal(raw.workspace, WORKSPACE);
  assert.equal(raw.session, SESSION);
});
