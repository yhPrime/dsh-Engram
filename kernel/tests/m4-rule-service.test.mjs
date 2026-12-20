import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, openM4Runtime, openM4ReadIndex } from '../persistence/index.js';
import { createRuleService, ruleTextHash, ruleVersionHash } from '../rules/rule-service.js';
import { createProtectedRulesProvider } from '../continuity/rules-provider.js';
import { computeBaseRulesHash, computeRuleReviewInputHash, buildReviewUserSnapshot, RULE_REVIEW_PROMPT_VERSION } from '../rules/rule-review-schemas.js';
import { renderProtectedRules } from '../continuity/card.js';

const roots = [];
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
async function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m4svc-'));
  roots.push(base);
  const data = path.join(base, 'data'); fs.mkdirSync(data, { recursive: true });
  const db = openWriterConnection(path.join(data, 'engram.sqlite3'));
  migrateDatabase(db, { appliedBy: 'm4svc-test', targetVersion: 2 }); db.close();
  writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4svc', schemaVersion: 2 });
  const runtime = await openM4Runtime({ dataDir: data, actor: 'm4svc-test', actorId: 'test' });
  return { base, data, runtime, async close() { try { await runtime.close(); } catch {} try { fs.rmSync(base, { recursive: true, force: true }); } catch {} } };
}
function pass(result, input, info) {
  const snapshot = buildReviewUserSnapshot(input);
  return { ok: true, version: 1, verdict: result.verdict || 'pass', summary: result.summary || 'clear and unambiguous', ambiguities: result.ambiguities || [], conflicts: result.conflicts || [], notes: null,
    reviewedTextHash: ruleTextHash(snapshot.rule.reviewedText), baseRulesHash: computeBaseRulesHash(snapshot.existingEffectiveRules), inputHash: computeRuleReviewInputHash(input),
    ruleId: info.ruleId, versionId: info.versionId, promptVersion: RULE_REVIEW_PROMPT_VERSION, provider: 'fake', model: 'fake-reviewer', usage: { inputTokens: 10, outputTokens: 5, reasoningTokens: 0, totalTokens: 15 }, finish: 'stop', status: 'ok', errorCode: null, invocationId: 'inv-' + Math.random() };
}
// A rule that passed independent review is only staged. A separate trusted
// activation confirmation is required; it reuses the pass and never calls a model.
function activateRule(service, view, requestId, userId = 'user-1') {
  const rv = view.effectiveReview || view.latestReview;
  return service.confirmActivation({ ruleId: view.ruleId, versionId: view.versionId, textHash: view.textHash, reviewId: rv && rv.reviewId, userId, confirm: true, requestId });
}
function scripted(script) {
  const calls = [];
  const fn = async (input, info) => {
    const next = script[Math.min(calls.length, script.length - 1)];
    calls.push({ input: structuredClone(input), info });
    const out = typeof next === 'function' ? next(input, info) : next;
    if (out instanceof Error) throw out;
    if (out && out.throw) throw out.throw;
    return out.result ? out : pass(out || {}, input, info);
  };
  fn.calls = calls; return fn;
}

test('M4SVC-A: user explicit submission -> independent pass -> active always + rule_activation pin; provider scope/pre-item filters', async () => {
  const f = await fixture();
  try {
    const reviewer = scripted([{}]);
    const service = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.now() });
    const created = await service.createUserRule({ text: '  始终用中文回复；代码标识符保持原样。  ', scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'req-a' });
    assert.equal(reviewer.calls.length, 1);
    const firstSnapshot = buildReviewUserSnapshot(reviewer.calls[0].input);
    assert.equal(firstSnapshot.rule.reviewedText, '  始终用中文回复；代码标识符保持原样。  ');
    assert.equal(firstSnapshot.rule.confirmedText, '  始终用中文回复；代码标识符保持原样。  ');
    assert.equal(reviewer.calls[0].input.rule.confirmedText, '  始终用中文回复；代码标识符保持原样。  ');
    assert.equal(created.activationState, 'passed_staged');
    assert.equal(created.presence, 'retrieve');
    assert.equal(created.activated, false);
    assert.equal(created.activePin, null);
    assert.equal(created.latestReview.status, 'pass');
    assert.equal(created.latestReview.verdict, 'pass');
    assert.equal(created.latestReview.summary, 'clear and unambiguous');
    assert.equal(created.confirmations.length, 1);
    assert.equal(created.confirmations[0].action, 'submit_initial');
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 0);
    const active = await activateRule(service, created, 'req-a-activate');
    assert.equal(active.activationState, 'active');
    assert.equal(active.presence, 'always');
    assert.equal(active.activated, true);
    assert.equal(active.activePin.pinSource, 'rule_activation');
    assert.equal(active.activePin.pinClass, 'user');
    assert.equal(active.activePin.active, true);
    assert.equal(active.latestReview.status, 'pass');
    assert.equal(active.latestReview.summary, 'clear and unambiguous');
    assert.equal(reviewer.calls.length, 1, 'explicit activation confirmation does not call the reviewer again');
    const ruleId = active.ruleId, versionId = active.versionId;
    const activeRules = await f.runtime.m4.read.listActiveRules({});
    assert.equal(activeRules.length, 1);
    assert.equal(activeRules[0].ruleId, ruleId);
    assert.equal(activeRules[0].versionHash, ruleVersionHash(created.revision, ruleTextHash(created.confirmedText)));
    // No pin/review may be forged by a malformed reviewer claim.
    assert.equal(ruleTextHash(created.text), ruleTextHash('  始终用中文回复；代码标识符保持原样。  '));

    // Workspace-scoped rule for another workspace; provider must not deliver it here or when ctx has no workspace.
    const secondStaged = await service.createUserRule({ text: '工作区 A：所有答复先给结论。', scope: { kind: 'workspace', key: 'C:/Work/Alpha' }, userId: 'user-1', requestId: 'req-a2' });
    assert.equal(secondStaged.activationState, 'passed_staged');
    const second = await activateRule(service, secondStaged, 'req-a2-activate');
    assert.equal(second.activationState, 'active');
    assert.equal(reviewer.calls[1].input.existingEffectiveRules.length, 1);
    assert.equal(reviewer.calls[1].input.existingEffectiveRules[0].ruleId, ruleId);
    const provider = createProtectedRulesProvider({ dataDir: f.data });
    const otherWorkspace = provider({ workspaceKey: 'C:/Work/Beta', sessionId: 's1' });
    assert.deepEqual(otherWorkspace.rules.map((r) => r.id), [ruleId]);
    assert.equal(otherWorkspace.rules[0].presence, 'always');
    assert.equal(otherWorkspace.rules[0].text, '  始终用中文回复；代码标识符保持原样。  ');
    const alpha = provider({ workspaceKey: 'C:/Work/Alpha', sessionId: 's2' });
    // Alpha rule matches only when normalization agrees; the user rule is always applicable.
    assert.ok(alpha.rules.some((r) => r.id === second.ruleId));
    assert.ok(alpha.rules.some((r) => r.id === ruleId));
    const none = provider({ sessionId: 's3' });
    assert.deepEqual(none.rules.map((r) => r.id), [ruleId]);
    assert.equal(provider.getLastSelection().state, 'ok');
    const rendered = renderProtectedRules({ rules: provider({ workspaceKey: 'C:/Work/Beta' }).rules });
    assert.match(rendered.text, /presence=always/);
    assert.match(rendered.text, /始终用中文回复/);
    assert.equal(rendered.tokens > 600, rendered.warnings.includes('protected-rules-over-budget'));
    provider.close();
  } finally { await f.close(); }
});

test('M4SVC-B: clarify never activates; user confirmFinal creates a new immutable version; fresh review required; stale pass cannot activate', async () => {
  const f = await fixture();
  try {
    let mode = 'clarify';
    let reviewCalls = 0;
    const reviewer = async (input, info) => {
      reviewCalls += 1;
      if (mode === 'clarify') { const rt = buildReviewUserSnapshot(input).rule.reviewedText; return pass({ verdict: 'clarify', summary: 'scope of the word immediately is unclear', ambiguities: [{ snippet: '立即', start: rt.indexOf('立即'), end: rt.indexOf('立即') + 2, issue: 'time', interpretations: [{ understanding: 'now', consequence: 'stop current work' }, { understanding: 'soon', consequence: 'finish current step' }], question: '“立即”是指马上中断当前步骤，还是完成当前步骤后？', options: [{ label: 'stop', text: '马上停止当前步骤' }, { label: 'soon', text: '完成当前步骤后' }] }], conflicts: [] }, input, info); }
      return pass({}, input, info);
    };
    const service = createRuleService({ runtime: f.runtime, reviewer });
    const created = await service.createUserRule({ text: '收到新需求时立即汇报。', scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'req-b' });
    assert.equal(created.activationState, 'clarify');
    assert.equal(created.presence, 'retrieve');
    assert.equal(created.activated, false);
    assert.equal(created.activePin, null);
    assert.equal(created.conflicts.length, 0);
    assert.equal(created.ambiguities.length, 1);
    assert.equal(created.ambiguities[0].start, '收到新需求时立即汇报。'.indexOf('立即'));
    assert.equal(created.ambiguities[0].end, '收到新需求时立即汇报。'.indexOf('立即') + 2);
    assert.equal(created.ambiguities[0].issue, 'time');
    assert.equal(created.ambiguities[0].interpretations.length, 2);
    assert.equal(created.latestReview.summary, 'scope of the word immediately is unclear');
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 0);
    let provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({ workspaceKey: 'C:/Work/Beta' }).rules, []);
    // Retry alone must not clear the finding or bypass the review.
    await assert.rejects(() => service.retryReview({ ruleId: created.ruleId, userId: 'user-1', requestId: 'retry-bad' }), (e) => e.code === 'M4_REVIEW_NOT_RETRYABLE');
    // Confirm final needs explicit gesture and current baseVersionId; stale base rejected.
    await assert.rejects(() => service.confirmFinal({ ruleId: created.ruleId, baseVersionId: created.versionId, confirmedText: '收到新需求后先汇报再继续当前步骤。', userId: 'user-1', requestId: 'cf-bad' }), (e) => e.code === 'M4_CONFIRMATION_REQUIRED');
    await assert.rejects(() => service.confirmFinal({ ruleId: created.ruleId, baseVersionId: created.versionId, confirmedText: '收到新需求后先汇报再继续当前步骤。', userId: 'user-1', requestId: 'cf-bad2', confirm: true, actorKind: 'model' }), (e) => e.code === 'M4_ACTOR_FORBIDDEN');
    // Even a reviewer claiming pass cannot certify user final wording without a confirmation row.
    const manual = await service.registerPending({ text: '规则：任何回答都加一句免责声明。', scope: { kind: 'user', key: 'user' }, origin: 'model_inferred', createdBy: 'assistant', requestId: 'req-model-pending' });
    mode = 'pass';
    const fakePass = await reviewer({ rule: { originalText: '规则：任何回答都加一句免责声明。', confirmedText: null, scope: { kind: 'user', key: 'user' }, kind: 'rule' }, existingEffectiveRules: [] }, { ruleId: manual.ruleId, versionId: manual.versionId });
    await service.applyReviewResult({ ruleId: manual.ruleId, versionId: manual.versionId, reviewId: 'rv_manual_fake', result: fakePass });
    const staged = await service.getRuleView({ ruleId: manual.ruleId });
    assert.equal(staged.activationState, 'passed_staged');
    assert.equal(staged.presence, 'retrieve');
    assert.equal(typeof service.activateIfEligible, 'undefined');
    await assert.rejects(() => activateRule(service, staged, 'act-manual'), (e) => e.code === 'M4_HASH_MISMATCH' || e.code === 'M4_CONFIRMATION_REQUIRED');
    const after = await service.getRuleView({ ruleId: manual.ruleId });
    assert.equal(after.activationState, 'passed_staged');
    assert.equal(after.activePin, null);
    // Model-nominated pending text can only become active after the user's own
    // explicit submit; the fresh-model review alone never wrote a confirmation.
    const callsBeforeSubmit = reviewCalls;
    const manualActivated = await service.submitInitial({ ruleId: manual.ruleId, userId: 'user-1', requestId: 'sub-manual', confirm: true });
    assert.equal(manualActivated.activationState, 'passed_staged');
    assert.equal(manualActivated.presence, 'retrieve');
    assert.equal(manualActivated.activated, false);
    assert.equal(manualActivated.activePin, null);
    assert.equal(manualActivated.confirmedText, '规则：任何回答都加一句免责声明。');
    assert.equal(manualActivated.latestReview.status, 'pass');
    assert.equal(reviewCalls, callsBeforeSubmit);
    const manualActive = await activateRule(service, manualActivated, 'act-manual-confirm');
    assert.equal(manualActive.activationState, 'active');
    assert.equal(manualActive.presence, 'always');
    assert.equal(manualActive.activePin.pinSource, 'rule_activation');
    assert.equal(reviewCalls, callsBeforeSubmit, 'activation reuses the pass without another model call');
    // A second clarify-style activation gate check: user withdraw requires gesture.
    await assert.rejects(() => service.withdraw({ ruleId: manual.ruleId, userId: 'user-1', requestId: 'wd-manual-bad' }), (e) => e.code === 'M4_CONFIRMATION_REQUIRED');
    const withdrawn = await service.withdraw({ ruleId: manual.ruleId, userId: 'user-1', requestId: 'wd-manual', confirm: true });
    assert.equal(withdrawn.activationState, 'withdrawn');
    assert.equal(withdrawn.presence, 'retrieve');
    assert.equal(withdrawn.activePin, null);
    assert.equal(withdrawn.pins.some((p) => p.releaseVia === 'user_withdraw_confirm'), true);
    const afterWithdrawProvider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(afterWithdrawProvider({ workspaceKey: 'C:/Work/Alpha' }).rules, []);
    afterWithdrawProvider.close();
    // Now user edits the wording of the first rule.
    const revisedStaged = await service.confirmFinal({ ruleId: created.ruleId, baseVersionId: created.versionId, confirmedText: '收到新需求后先汇报，再继续当前步骤。', userId: 'user-1', requestId: 'req-b-cf1', confirm: true });
    assert.equal(revisedStaged.activationState, 'passed_staged');
    assert.equal(revisedStaged.presence, 'retrieve');
    assert.equal(revisedStaged.activated, false);
    assert.equal(revisedStaged.activePin, null);
    assert.equal(revisedStaged.versionId !== created.versionId, true);
    assert.equal(revisedStaged.revision, 2);
    assert.equal(revisedStaged.originalText, '收到新需求后先汇报，再继续当前步骤。');
    assert.equal(revisedStaged.confirmedText, '收到新需求后先汇报，再继续当前步骤。');
    assert.equal(revisedStaged.versions.length, 2);
    assert.equal(revisedStaged.versions[0].originalText, '收到新需求时立即汇报。');
    assert.equal(revisedStaged.versions[0].confirmedText, '收到新需求时立即汇报。');
    assert.equal(revisedStaged.versions[0].versionId, created.versionId);
    assert.equal(revisedStaged.versions[1].originalText, '收到新需求后先汇报，再继续当前步骤。');
    assert.equal(revisedStaged.text, '收到新需求后先汇报，再继续当前步骤。');
    const revised = await activateRule(service, revisedStaged, 'req-b-cf1-activate');
    assert.equal(revised.activationState, 'active');
    assert.equal(revised.activated, true);
    assert.equal(revised.presence, 'always');
    assert.equal(revised.activePin.pinSource, 'rule_activation');
    const versions = await f.runtime.m4.read.listRuleVersions({ ruleId: created.ruleId });
    assert.equal(versions.length, 2);
    assert.equal(versions[0].originalText, '收到新需求时立即汇报。');
    assert.equal(versions[0].confirmedText, '收到新需求时立即汇报。');
    assert.equal(versions[1].originalText, '收到新需求后先汇报，再继续当前步骤。');
    const reviews = await f.runtime.m4.read.listReviews({ ruleId: created.ruleId });
    assert.equal(reviews.length, 2);
    assert.equal(reviews[0].versionId, revised.versionId);
    assert.equal(reviews[0].status, 'pass');
    assert.equal(reviews[1].status, 'clarify');
    assert.equal(reviews[1].findings.length, 1);
    assert.equal(revised.reviews.length, 1);
    assert.equal(revised.reviews[0].versionId, revised.versionId);
    assert.equal(revised.reviews[0].status, 'pass');
    assert.equal(revised.latestReview.reviewId, reviews[0].reviewId);
    assert.equal(revised.pins.filter((p) => p.active).length, 1);
    provider = createProtectedRulesProvider({ dataDir: f.data });
    const delivered = provider({ workspaceKey: 'C:/Work/Beta' });
    assert.equal(delivered.rules.length, 1);
    assert.equal(delivered.rules[0].text, '收到新需求后先汇报，再继续当前步骤。');
    assert.equal(delivered.rules[0].versionHash, 'v2-' + ruleTextHash('收到新需求后先汇报，再继续当前步骤。'));
    // A rule already active cannot be submitted or confirmed again without withdrawing.
    await assert.rejects(() => service.submitInitial({ ruleId: created.ruleId, userId: 'user-1', confirm: true, requestId: 'sub-active' }), (e) => e.code === 'M4_RULE_NOT_PENDING');
    await assert.rejects(() => service.confirmFinal({ ruleId: created.ruleId, baseVersionId: revised.versionId, confirmedText: 'x', userId: 'user-1', confirm: true, requestId: 'cf-active' }), (e) => e.code === 'M4_RULE_NOT_PENDING');
    provider.close();
  } finally { await f.close(); }
});

// Shared reviewer for conflict / clarify / supersede scenarios. Every result is
// derived from the exact snapshot the service submitted (never hard-coded hashes).
function reviewDriver() {
  const state = { mode: 'pass', calls: [] };
  async function fn(input, info) {
    state.calls.push({ input: structuredClone(input), info });
    const snapshot = buildReviewUserSnapshot(input);
    const text = snapshot.rule.reviewedText;
    if (state.mode === 'conflict') {
      const snippet = '先给结论';
      const start = text.indexOf(snippet);
      return pass({ verdict: 'conflict', summary: '与旧规则的优先级冲突', conflicts: [{ withRuleId: state.targetRuleId, aspect: 'priority', explanation: '旧规则要求先详细解释再给结论，新规则要求先给结论，二者不能同时作为首段顺序。', snippet }] }, input, info);
    }
    if (state.mode === 'clarify') {
      const snippet = '先给结论';
      const start = text.indexOf(snippet);
      return pass({ verdict: 'clarify', summary: '先给结论的时间范围有歧义', ambiguities: [{ snippet, start, end: start + snippet.length, issue: 'time', interpretations: [{ understanding: '每次回答首句都先给结论', consequence: '过程性说明也要先给结论' }, { understanding: '仅最终总结先给结论', consequence: '过程性说明不受约束' }], question: '“先给结论”是指每次回答的首句吗？', options: [{ label: 'A', text: '是，每次回答首句都先给结论' }, { label: 'B', text: '否，仅最终总结先给结论' }] }] }, input, info);
    }
    return pass({}, input, info);
  }
  fn.state = state; fn.calls = state.calls; return fn;
}

test('M4SVC-C: conflict -> user supersede_old -> fresh independent review -> atomic activation supersedes old rule and releases its pin', async () => {
  const f = await fixture();
  try {
    const oldText = '回答要先详细解释，再给出结论。';
    const newText = '回答时先给结论，再补充理由。';
    const reviewer = reviewDriver();
    const service = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.now() });
    const oldStaged = await service.createUserRule({ text: oldText, scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'c-old' });
    assert.equal(oldStaged.activationState, 'passed_staged');
    const oldRule = await activateRule(service, oldStaged, 'c-old-activate');
    assert.equal(oldRule.activationState, 'active');
    reviewer.state.mode = 'conflict'; reviewer.state.targetRuleId = oldRule.ruleId;
    const n = await service.createUserRule({ text: newText, scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'c-new' });
    assert.equal(n.activationState, 'conflict');
    assert.equal(n.presence, 'retrieve');
    assert.equal(n.activated, false);
    assert.equal(n.activePin, null);
    assert.equal(n.latestReview.status, 'conflict');
    assert.equal(n.latestReview.summary, '与旧规则的优先级冲突');
    assert.equal(n.conflicts.length, 1);
    assert.equal(n.conflicts[0].kind, 'conflict');
    assert.equal(n.conflicts[0].withRuleId, oldRule.ruleId);
    assert.equal(n.conflicts[0].aspect, 'priority');
    assert.equal(n.conflicts[0].targetRule.ruleId, oldRule.ruleId);
    assert.equal(n.conflicts[0].targetRule.text, oldText);
    assert.equal(reviewer.calls.length, 2);
    assert.equal(reviewer.calls[1].input.existingEffectiveRules.length, 1);
    let provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({ workspaceKey: 'C:/Work/Beta' }).rules.map((r) => r.id), [oldRule.ruleId]);
    const findingId = n.conflicts[0].findingId;
    const base = { ruleId: n.ruleId, versionId: n.versionId, reviewId: n.latestReview.reviewId, findingId, choice: 'supersede_old', userId: 'user-1' };
    await assert.rejects(() => service.retryReview({ ruleId: n.ruleId, userId: 'user-1', requestId: 'c-retry-early' }), (e) => e.code === 'M4_REVIEW_NOT_RETRYABLE');
    await assert.rejects(() => service.arbitrate({ ...base, requestId: 'c-arb-noconfirm' }), (e) => e.code === 'M4_CONFIRMATION_REQUIRED');
    await assert.rejects(() => service.arbitrate({ ...base, requestId: 'c-arb-model', confirm: true, actorKind: 'model' }), (e) => e.code === 'M4_ACTOR_FORBIDDEN');
    await assert.rejects(() => service.arbitrate({ ...base, choice: 'exception_to_old', requestId: 'c-arb-exc', confirm: true }), (e) => e.code === 'M4_INVALID_CHOICE');
    await assert.rejects(() => service.arbitrate({ ...base, choice: 'narrow_new_scope', requestId: 'c-arb-narrow', confirm: true }), (e) => e.code === 'M4_INVALID_CHOICE');
    await assert.rejects(() => service.arbitrate({ ...base, targetRuleId: n.ruleId, requestId: 'c-arb-self', confirm: true }), (e) => e.code === 'M4_INVALID_INPUT');
    // No decision row was written by any of the rejected attempts.
    const before = await service.getRuleView({ ruleId: n.ruleId });
    assert.equal(before.decisions.length, 0);
    assert.equal(before.activationState, 'conflict');
    reviewer.state.mode = 'pass';
    const arbitratedStaged = await service.arbitrate({ ...base, requestId: 'c-arb', confirm: true, note: '用户确认新规则优先并取代旧规则' });
    assert.equal(reviewer.calls.length, 3);
    // Fresh review saw the effective-rule delta: the to-be-superseded old rule is excluded, not silently ignored.
    assert.equal(reviewer.calls[2].input.existingEffectiveRules.length, 0);
    assert.equal(arbitratedStaged.activationState, 'passed_staged');
    assert.equal(arbitratedStaged.activated, false);
    assert.equal(arbitratedStaged.presence, 'retrieve');
    assert.equal(arbitratedStaged.activePin, null);
    assert.equal(arbitratedStaged.decisions.length, 1);
    assert.equal(arbitratedStaged.decisions[0].choice, 'supersede_old');
    assert.equal(arbitratedStaged.decisions[0].targetRuleId, oldRule.ruleId);
    assert.equal(arbitratedStaged.decisions[0].resolved, true);
    assert.equal(arbitratedStaged.latestReview.status, 'pass');
    // The fresh pass alone must not displace the old rule; the explicit activation is the atomic switch.
    assert.equal((await service.getRuleView({ ruleId: oldRule.ruleId })).activationState, 'active');
    assert.deepEqual((await f.runtime.m4.read.listActiveRules({})).map((r) => r.ruleId), [oldRule.ruleId]);
    const arbitrated = await activateRule(service, arbitratedStaged, 'c-arb-activate');
    const arbitratedActive = arbitrated;
    assert.equal(arbitratedActive.activationState, 'active');
    assert.equal(arbitratedActive.activated, true);
    assert.equal(arbitratedActive.presence, 'always');
    assert.equal(arbitratedActive.activePin.pinSource, 'rule_activation');
    assert.equal(reviewer.calls.length, 3, 'activation confirmation does not call the model again');
    const oldAfter = await service.getRuleView({ ruleId: oldRule.ruleId });
    assert.equal(oldAfter.activationState, 'superseded');
    assert.equal(oldAfter.presence, 'retrieve');
    assert.equal(oldAfter.activePin, null);
    assert.equal(oldAfter.pins.some((p) => !p.active && p.releaseVia === 'user_supersede_confirm'), true);
    // The resolved decision under the NEW rule is passed back to storage as supersede evidence, and storage records that exact id on the old rule's immutable supersede audit/lifecycle.
    const oldAudit = await f.runtime.m4.read.listAudit({ targetId: oldRule.ruleId });
    const supersededAudit = oldAudit.filter((row) => row.action === 'rule.superseded');
    assert.equal(supersededAudit.length, 1);
    assert.equal(supersededAudit[0].detail.decisionId, arbitrated.decisions[0].decisionId);
    const oldLifecycle = await f.runtime.m4.read.listLifecycle({ memoryId: oldRule.ruleId });
    // listLifecycle returns raw storage rows: event_type is the action name and details_json the payload.
    const supersededLifecycle = oldLifecycle.filter((row) => row.event_type === 'rule.superseded');
    assert.equal(supersededLifecycle.length, 1);
    assert.equal(JSON.parse(supersededLifecycle[0].details_json).decisionId, arbitrated.decisions[0].decisionId);
    const activeList = await f.runtime.m4.read.listActiveRules({});
    assert.deepEqual(activeList.map((r) => r.ruleId), [n.ruleId]);
    provider.close(); provider = createProtectedRulesProvider({ dataDir: f.data });
    const delivered = provider({ workspaceKey: 'C:/Work/Beta' });
    assert.deepEqual(delivered.rules.map((r) => r.id), [n.ruleId]);
    assert.equal(delivered.rules[0].text, newText);
    assert.equal(delivered.rules[0].versionHash, 'v' + arbitrated.revision + '-' + ruleTextHash(newText));
    provider.close();
  } finally { await f.close(); }
});

test('M4SVC-D: edit_text is a blocking decision that only a user-confirmed new version + fresh pass can clear; keep_old/abandon_new withdraw', async () => {
  const f = await fixture();
  try {
    const reviewer = reviewDriver();
    const service = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.now() });
    reviewer.state.mode = 'clarify';
    const ambiguous = '回答时先给结论，再补充理由。';
    const e = await service.createUserRule({ text: ambiguous, scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'd-e' });
    assert.equal(e.activationState, 'clarify');
    assert.equal(e.ambiguities.length, 1);
    assert.equal(e.ambiguities[0].issue, 'time');
    assert.equal(e.ambiguities[0].start, ambiguous.indexOf('先给结论'));
    assert.equal(e.ambiguities[0].interpretations.length, 2);
    assert.equal(e.ambiguities[0].options.length, 2);
    assert.equal(e.latestReview.summary, '先给结论的时间范围有歧义');
    let provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({ workspaceKey: 'C:/Work/Beta' }).rules, []);
    provider.close();
    const findingId = e.ambiguities[0].findingId;
    const base = { ruleId: e.ruleId, versionId: e.versionId, reviewId: e.latestReview.reviewId, findingId, userId: 'user-1' };
    // supersede_old is only valid for a conflict finding.
    await assert.rejects(() => service.arbitrate({ ...base, choice: 'supersede_old', requestId: 'd-sup-bad', confirm: true }), (e2) => e2.code === 'M4_INVALID_CHOICE');
    const edited = await service.arbitrate({ ...base, choice: 'edit_text', requestId: 'd-edit', confirm: true, note: '改为明确的时间范围' });
    assert.equal(edited.activationState, 'clarify');
    assert.equal(edited.activated, false);
    assert.equal(edited.requiresFinalConfirmation, true);
    assert.equal(edited.suggestedAction, 'confirm_final');
    assert.equal(edited.decisions[0].choice, 'edit_text');
    assert.equal(edited.decisions[0].resolved, false);
    assert.equal(edited.activePin, null);
    await assert.rejects(() => service.retryReview({ ruleId: e.ruleId, userId: 'user-1', requestId: 'd-retry-blocked' }), (err) => err.code === 'M4_REVIEW_NOT_RETRYABLE');
    assert.equal(typeof service.activateIfEligible, 'undefined', 'no legacy activation bypass remains exposed');
    await assert.rejects(() => activateRule(service, edited, 'd-act-blocked'), (err) => ['M4_REVIEW_NOT_PASS', 'M4_ACTIVATION_BLOCKED', 'M4_CONFLICT_UNRESOLVED', 'M4_REVIEW_STALE'].includes(err.code));
    // Retrying with an unchanged/earlier version or active state is refused; edit_text never activates as-is.
    await assert.rejects(() => service.arbitrate({ ...base, choice: 'keep_old', requestId: 'd-flip', confirm: true }), (err) => err.code === 'M4_VERSION_CONFLICT');
    reviewer.state.mode = 'pass';
    const finalText = '每次回答的第一句必须先给出结论；仅最终总结限制，过程性说明不受影响。';
    const callsBefore = reviewer.calls.length;
    const revised = await service.confirmFinal({ ruleId: e.ruleId, baseVersionId: e.versionId, confirmedText: finalText, userId: 'user-1', requestId: 'd-final', confirm: true });
    assert.equal(reviewer.calls.length, callsBefore + 1);
    assert.equal(revised.activationState, 'passed_staged');
    assert.equal(revised.presence, 'retrieve');
    assert.equal(revised.activated, false);
    assert.equal(revised.activePin, null);
    assert.equal(revised.revision, 2);
    assert.equal(revised.text, finalText);
    assert.equal(revised.latestReview.status, 'pass');
    assert.equal(reviewer.calls.length, callsBefore + 1, 'one fresh independent review; no second model call at activation');
    assert.deepEqual((await createProtectedRulesProvider({ dataDir: f.data }))({ workspaceKey: 'C:/Work/Beta' }).rules, [], 'a staged pass is not delivered to the assembler');
    const revisedActive = await activateRule(service, revised, 'd-final-activate');
    assert.equal(revisedActive.activationState, 'active');
    assert.equal(revisedActive.presence, 'always');
    assert.equal(revisedActive.activePin.pinSource, 'rule_activation');
    assert.equal(reviewer.calls.length, callsBefore + 1);
    const rawReviews = await f.runtime.m4.read.listReviews({ ruleId: e.ruleId });
    assert.equal(rawReviews.length, 2);
    assert.ok(rawReviews.some((r) => r.status === 'clarify' && r.versionId === e.versionId));
    provider = createProtectedRulesProvider({ dataDir: f.data });
    let rules = provider({ workspaceKey: 'C:/Work/Beta' }).rules;
    assert.equal(rules.length, 1);
    assert.equal(rules[0].text, finalText);
    // keep_old withdraws the new ambiguous rule and leaves the active final rule untouched.
    reviewer.state.mode = 'clarify';
    const k = await service.createUserRule({ text: '回答时先给结论，再补充理由；保持简洁。', scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'd-k' });
    assert.equal(k.activationState, 'clarify');
    const kept = await service.arbitrate({ ruleId: k.ruleId, versionId: k.versionId, reviewId: k.latestReview.reviewId, findingId: k.ambiguities[0].findingId, choice: 'keep_old', userId: 'user-1', requestId: 'd-keep', confirm: true });
    assert.equal(kept.activationState, 'withdrawn');
    assert.equal(kept.choice, 'keep_old');
    assert.equal(kept.presence, 'retrieve');
    assert.equal(kept.activePin, null);
    assert.equal(kept.decisions[0].resolved, true);
    rules = provider({ workspaceKey: 'C:/Work/Beta' }).rules;
    assert.deepEqual(rules.map((r) => r.id), [e.ruleId]);
    // abandon_new also withdraws only the new rule.
    const a = await service.createUserRule({ text: '回答时先给结论，再补充理由；避免重复。', scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'd-a' });
    assert.equal(a.activationState, 'clarify');
    const abandoned = await service.arbitrate({ ruleId: a.ruleId, versionId: a.versionId, reviewId: a.latestReview.reviewId, findingId: a.ambiguities[0].findingId, choice: 'abandon_new', userId: 'user-1', requestId: 'd-abandon', confirm: true });
    assert.equal(abandoned.activationState, 'withdrawn');
    assert.equal(abandoned.choice, 'abandon_new');
    assert.equal(abandoned.activePin, null);
    rules = provider({ workspaceKey: 'C:/Work/Beta' }).rules;
    assert.deepEqual(rules.map((r) => r.id), [e.ruleId]);
    provider.close();
  } finally { await f.close(); }
});

test('M4SVC-E: failed or tampered reviews never activate; error attempt is preserved and retry requires a fresh pass', async () => {
  const f = await fixture();
  try {
    let mode = 'throw';
    const reviewer = async (input, info) => {
      if (mode === 'throw') { const err = new Error('independent reviewer timed out'); err.code = 'RULE_REVIEW_TIMEOUT'; err.metadata = { provider: 'fake', model: 'fake-reviewer', usage: { inputTokens: 7, outputTokens: 0, reasoningTokens: 0, totalTokens: 7 }, latencyMs: 12 }; throw err; }
      if (mode === 'tamper') { const good = pass({}, input, info); return { ...good, reviewedTextHash: '0'.repeat(64) }; }
      return pass({}, input, info);
    };
    const service = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.now() });
    const p = await service.createUserRule({ text: '回答必须引用证据链接。', scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'e-p' });
    assert.equal(p.activationState, 'pending_review');
    assert.equal(p.activated, false);
    assert.equal(p.presence, 'retrieve');
    assert.equal(p.activePin, null);
    assert.equal(p.latestReview.status, 'error');
    assert.equal(p.latestReview.error.code, 'RULE_REVIEW_TIMEOUT');
    assert.equal(p.latestReview.summary, 'Independent rule review failed; the previous effective verdict is unchanged.');
    assert.equal(p.effectiveReview, null);
    assert.equal(p.reviews.length, 1);
    assert.equal(p.reviews[0].usage.inputTokens, 7);
    assert.equal(p.attempts, undefined);
    assert.equal(typeof service.activateIfEligible, 'undefined');
    await assert.rejects(() => activateRule(service, p, 'e-act-error'), (err) => err.code === 'M4_ACTIVATION_BLOCKED' || err.code === 'M4_REVIEW_NOT_PASS');
    await assert.rejects(() => activateRule(service, p, 'e-act-error'), (err) => err.code === 'M4_ACTIVATION_BLOCKED' || err.code === 'M4_REVIEW_NOT_PASS');
    let provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({ workspaceKey: 'C:/Work/Beta' }).rules, []);
    mode = 'pass';
    const retried = await service.retryReview({ ruleId: p.ruleId, userId: 'user-1', requestId: 'e-retry' });
    assert.equal(retried.activationState, 'passed_staged');
    assert.equal(retried.activated, false);
    assert.equal(retried.presence, 'retrieve');
    assert.equal(retried.activePin, null);
    assert.equal(retried.latestReview.status, 'pass');
    assert.equal(retried.effectiveReview.status, 'pass');
    assert.equal(retried.reviews.length, 2);
    assert.equal(retried.reviews[0].status, 'error');
    assert.equal(retried.reviews[1].status, 'pass');
    const pActive = await activateRule(service, retried, 'e-retry-activate');
    assert.equal(pActive.activationState, 'active');
    assert.equal(pActive.activated, true);
    assert.equal(pActive.presence, 'always');
    assert.equal(pActive.activePin.pinSource, 'rule_activation');
    // A reviewer claiming pass with a mismatched reviewed-text hash is recorded as a failed attempt, never as pass.
    mode = 'tamper';
    const t = await service.createUserRule({ text: '代码块必须标注语言。', scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'e-t' });
    assert.equal(t.activated, false);
    assert.equal(t.activationState, 'pending_review');
    assert.equal(t.presence, 'retrieve');
    assert.equal(t.activePin, null);
    assert.equal(t.latestReview.status, 'error');
    assert.equal(t.latestReview.error.code, 'M4_REVIEW_STALE');
    assert.equal(t.effectiveReview, null);
    const activeBefore = await f.runtime.m4.read.listActiveRules({});
    assert.deepEqual(activeBefore.map((r) => r.ruleId), [p.ruleId]);
    mode = 'pass';
    const tRetried = await service.retryReview({ ruleId: t.ruleId, userId: 'user-1', requestId: 'e-t-retry' });
    assert.equal(tRetried.activationState, 'passed_staged');
    assert.equal(tRetried.activated, false);
    assert.equal(tRetried.presence, 'retrieve');
    assert.equal(tRetried.activePin, null);
    assert.equal(tRetried.reviews.length, 2);
    assert.equal(tRetried.reviews[0].status, 'error');
    assert.equal(tRetried.reviews[1].status, 'pass');
    const tActive = await activateRule(service, tRetried, 'e-t-retry-activate');
    assert.equal(tActive.activationState, 'active');
    assert.equal(tActive.presence, 'always');
    assert.equal(tActive.activePin.pinSource, 'rule_activation');
    provider.close(); provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({ workspaceKey: 'C:/Work/Beta' }).rules.map((r) => r.text).sort(), ['代码块必须标注语言。', '回答必须引用证据链接。'].sort());
    provider.close();
  } finally { await f.close(); }
});

test('M4SVC-F: pass goes stale when effective rules change; stale pass cannot activate, fresh pass is required, and model-nominated text still needs the user', async () => {
  const f = await fixture();
  try {
    const reviewer = reviewDriver();
    const service = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.now() });
    const baseStaged = await service.createUserRule({ text: '基础规则：所有回答用简体中文。', scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'f-base' });
    assert.equal(baseStaged.activationState, 'passed_staged');
    const baseRule = await activateRule(service, baseStaged, 'f-base-activate');
    assert.equal(baseRule.activationState, 'active');
    assert.equal(reviewer.calls.length, 1);
    const nomineeText = '补充规则：每次回答末尾附风险提示。';
    const nominee = await service.registerPending({ text: nomineeText, scope: { kind: 'user', key: 'user' }, origin: 'model_inferred', createdBy: 'assistant:model', requestId: 'f-nom' });
    assert.equal(nominee.activationState, 'pending_review');
    assert.equal(nominee.authority, 'model_recorded');
    assert.equal(reviewer.calls.length, 1);
    const staged = await service.retryReview({ ruleId: nominee.ruleId, userId: 'user-1', requestId: 'f-review-1' });
    assert.equal(reviewer.calls.length, 2);
    assert.equal(staged.activationState, 'passed_staged');
    assert.equal(staged.activated, false);
    assert.equal(staged.activePin, null);
    assert.equal(staged.latestReview.status, 'pass');
    assert.equal(staged.confirmedText, null);
    assert.equal(staged.confirmations.length, 0);
    assert.equal(staged.reviews.length, 1);
    assert.equal(reviewer.calls[1].input.existingEffectiveRules.length, 1);
    const firstReviewId = staged.latestReview.reviewId;
    const extraStaged = await service.createUserRule({ text: '新增规则：所有表格都要有标题。', scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'f-extra' });
    assert.equal(extraStaged.activationState, 'passed_staged');
    assert.equal(reviewer.calls[2].input.existingEffectiveRules.length, 1);
    const extraRule = await activateRule(service, extraStaged, 'f-extra-activate');
    assert.equal(extraRule.activationState, 'active');
    const staleView = await service.getRuleView({ ruleId: nominee.ruleId });
    assert.equal(staleView.activationState, 'passed_staged');
    assert.equal(staleView.activationBlockers.some((b) => b.code === 'M4_REVIEW_STALE'), true);
    assert.equal(staleView.canRetryReview, true);
    assert.equal(staleView.canSubmitInitial, true);
    await assert.rejects(() => activateRule(service, staleView, 'f-act-stale'), (err) => ['M4_HASH_MISMATCH', 'M4_CONFIRMATION_REQUIRED', 'M4_REVIEW_STALE', 'M4_ACTIVATION_BLOCKED'].includes(err.code) || (Array.isArray(err.details && err.details.blockers) && err.details.blockers.some((b) => b.code === 'M4_REVIEW_STALE')));
    assert.equal(typeof service.activateIfEligible, 'undefined');
    await assert.rejects(() => activateRule(service, staleView, 'f-act-stale'), (err) => ['M4_HASH_MISMATCH', 'M4_CONFIRMATION_REQUIRED', 'M4_REVIEW_STALE', 'M4_ACTIVATION_BLOCKED'].includes(err.code) || (Array.isArray(err.details && err.details.blockers) && err.details.blockers.some((b) => b.code === 'M4_REVIEW_STALE')));
    const refreshed = await service.retryReview({ ruleId: nominee.ruleId, userId: 'user-1', requestId: 'f-review-2' });
    assert.equal(reviewer.calls.length, 4);
    assert.notEqual(refreshed.latestReview.reviewId, firstReviewId);
    assert.equal(refreshed.latestReview.status, 'pass');
    assert.equal(refreshed.latestReview.reviewedTextHash, ruleTextHash(nomineeText));
    assert.equal(refreshed.activationState, 'passed_staged');
    assert.equal(refreshed.activated, false);
    assert.equal(refreshed.activePin, null);
    assert.equal(refreshed.reviews.length, 2);
    assert.deepEqual(reviewer.calls[3].input.existingEffectiveRules.map((r) => r.ruleId).sort(), [baseRule.ruleId, extraRule.ruleId].sort());
    // Model nomination never becomes authoritative text without the user's explicit submit.
    const submitted = await service.submitInitial({ ruleId: nominee.ruleId, userId: 'user-1', requestId: 'f-submit', confirm: true });
    assert.equal(reviewer.calls.length, 4);
    assert.equal(submitted.activationState, 'passed_staged');
    assert.equal(submitted.activated, false);
    assert.equal(submitted.presence, 'retrieve');
    assert.equal(submitted.activePin, null);
    assert.equal(submitted.confirmedText, nomineeText);
    assert.equal(submitted.latestReview.reviewId, refreshed.latestReview.reviewId);
    assert.equal(reviewer.calls.length, 4, 'submitting the text reuses the non-stale pass');
    assert.deepEqual((await service.getRuleView({ ruleId: nominee.ruleId })).activationBlockers, []);
    const nominatedActive = await activateRule(service, submitted, 'f-activate');
    assert.equal(nominatedActive.activationState, 'active');
    assert.equal(nominatedActive.activated, true);
    assert.equal(nominatedActive.presence, 'always');
    assert.equal(nominatedActive.confirmedText, nomineeText);
    assert.equal(nominatedActive.activePin.pinSource, 'rule_activation');
    assert.equal(nominatedActive.latestReview.reviewId, refreshed.latestReview.reviewId);
    assert.equal(reviewer.calls.length, 4, 'the separate activation confirmation never calls the model');
    const provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({ workspaceKey: 'C:/Work/Beta' }).rules.map((r) => r.id).sort(), [baseRule.ruleId, extraRule.ruleId, nominee.ruleId].sort());
    provider.close();
  } finally { await f.close(); }
});

test('M4SVC-G: off/legacy/v2 stores yield no protected rules; corrupt marker or broken v5 store is surfaced as provider failure', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m4prov-'));
  roots.push(base);
  const legacy = path.join(base, 'legacy'); fs.mkdirSync(legacy);
  const p1 = createProtectedRulesProvider({ dataDir: legacy });
  assert.deepEqual(p1({ workspaceKey: 'C:/Work/Beta' }).rules, []);
  assert.equal(p1.getLastSelection().state, 'migrations-not-applied');
  p1.close();
  const v2 = path.join(base, 'v2'); fs.mkdirSync(v2);
  writeStoreStateAtomic(v2, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-v2', schemaVersion: 2 });
  const p2 = createProtectedRulesProvider({ dataDir: v2 });
  assert.deepEqual(p2({ workspaceKey: 'C:/Work/Beta' }).rules, []);
  assert.equal(p2.getLastSelection().state, 'migrations-not-applied');
  p2.close();
  const bad = path.join(base, 'bad'); fs.mkdirSync(bad);
  fs.writeFileSync(path.join(bad, 'engram-store.json'), '{not-json', 'utf8');
  const seen1 = [];
  const p3 = createProtectedRulesProvider({ dataDir: bad, onError: (e) => seen1.push(e) });
  assert.throws(() => p3({ workspaceKey: 'C:/Work/Beta' }));
  assert.equal(seen1.length, 1);
  assert.equal(p3.getLastSelection().state, 'unavailable');
  p3.close();
  const broken = path.join(base, 'broken'); fs.mkdirSync(broken);
  writeStoreStateAtomic(broken, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-v5', schemaVersion: 5 });
  const seen2 = [];
  const p4 = createProtectedRulesProvider({ dataDir: broken, onError: (e) => seen2.push(e) });
  assert.throws(() => p4({ workspaceKey: 'C:/Work/Beta' }));
  assert.equal(seen2.length, 1);
  assert.equal(p4.getLastSelection().state, 'unavailable');
  p4.close();
  // A legacy marker never causes readStoreState to create a database or a marker.
  assert.deepEqual(fs.readdirSync(legacy), []);
});