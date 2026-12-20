import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, openM4Runtime } from '../persistence/index.js';
import { createRuleService, ruleTextHash } from '../rules/rule-service.js';
import { createProtectedRulesProvider } from '../continuity/rules-provider.js';
import { createRuleReviewProvider, getTrustedReviewSchemaAudit, RULE_REVIEW_PROMPT_VERSION, RULE_REVIEW_PROMPT_HASH } from '../rules/rule-review-provider.js';
import { buildReviewUserSnapshot, computeBaseRulesHash, computeRuleReviewInputHash, parseReviewOutputWithAudit, RULE_REVIEW_CODES } from '../rules/rule-review-schemas.js';
import { checkRulePermanence, RULE_PERMANENCE_GUARD_VERSION, RULE_PERMANENCE_REASON } from '../rules/rule-permanence-guard.js';

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const roots = [];
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
async function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m4rem-'));
  roots.push(base);
  const data = path.join(base, 'data'); fs.mkdirSync(data, { recursive: true });
  const db = openWriterConnection(path.join(data, 'engram.sqlite3'));
  migrateDatabase(db, { appliedBy: 'm4rem-test', targetVersion: 2 }); db.close();
  writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4rem', schemaVersion: 2 });
  const runtime = await openM4Runtime({ dataDir: data, actor: 'm4rem-test', actorId: 'test' });
  return { base, data, runtime, async close() { try { await runtime.close(); } catch {} try { fs.rmSync(base, { recursive: true, force: true }); } catch {} } };
}
function passResult(input, info) {
  const snapshot = buildReviewUserSnapshot(input);
  return {
    ok: true, version: 1, verdict: 'pass', summary: 'clear and unambiguous', ambiguities: [], conflicts: [], notes: null,
    reviewedTextHash: sha(snapshot.rule.reviewedText), baseRulesHash: computeBaseRulesHash(snapshot.existingEffectiveRules), inputHash: computeRuleReviewInputHash(input),
    ruleId: info.ruleId, versionId: info.versionId, promptVersion: RULE_REVIEW_PROMPT_VERSION, promptHash: RULE_REVIEW_PROMPT_HASH,
    provider: 'fake', model: 'fake-reviewer', usage: { inputTokens: 10, outputTokens: 5, reasoningTokens: 0, totalTokens: 15 },
    finish: 'stop', status: 'ok', errorCode: null, invocationId: 'inv-fake-' + Math.random(), startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), latencyMs: 0,
  };
}
// A separate trusted user gesture after a pass. This test helper deliberately
// uses the same public entry as HTTP/UI; it never writes storage directly.
function confirmView(service, view, requestId, userId = 'user-1') {
  const rv = view.effectiveReview || view.latestReview;
  return service.confirmActivation({ ruleId: view.ruleId, versionId: view.versionId, textHash: view.textHash, reviewId: rv && rv.reviewId, userId, confirm: true, requestId });
}

test('remediation guard: explicit current-turn/one-off expressions block; universal rules and explicit negations are not false positives', () => {
  assert.equal(RULE_PERMANENCE_GUARD_VERSION, 'm4-rule-permanence-guard-v2');
  assert.equal(RULE_PERMANENCE_REASON, 'EPHEMERAL_TASK_REQUEST_NOT_PERMANENT');
  const blocked = [
    '这次回答请用表格列出三个方案。',
    '本次回答用表格。',
    '仅本次回答使用表格。',
    '只回答一次：用表格列出三个方案。',
    '这是一次性任务，请用表格。',
    '一次性回答，用表格。',
    '回答请用表格列出三个方案，这次就好。',
    '只此一次，用表格。',
    '只在这轮回答里用表格列出三个方案。',
    '这次回答请用英文。',
    'Do not use tables for this answer.',
    '每次回答技术问题时，都先给结论；本次用表格。',
    '每次回答技术问题时都先给结论，但本次请用表格列出三个方案。',
    '每次回答技术问题时先说明关键假设，仅本次可以省略。',
    'This is a one-off request: answer with a table.',
    'For this answer only, answer with a table.',
    'Use tables for this conversation only.',
    'Only for this answer, answer with a table.',
    'Use tables this time only.',
    'Temporarily use tables for this answer.',
  ];
  for (const text of blocked) {
    const result = checkRulePermanence(text);
    assert.equal(result.eligible, false, text);
    assert.equal(result.reason, RULE_PERMANENCE_REASON, text);
    assert.equal(result.policyVersion, RULE_PERMANENCE_GUARD_VERSION);
    assert.ok(result.markers.length > 0, text);
    for (const marker of result.markers) {
      assert.equal(typeof marker.category, 'string');
      assert.equal(typeof marker.cue, 'string');
      assert.ok(marker.cue.length > 0);
    }
  }
  assert.deepEqual(checkRulePermanence('这次回答请用表格列出三个方案。').markers, [{ category: 'current-turn-scope', cue: '这次' }]);
  assert.equal(checkRulePermanence('Do not use tables for this answer.').markers.some((m) => m.cue === 'this answer'), true, 'an object-intervening negation does not whitelist an ephemeral request');
  const allowed = [
    '每次回答技术问题时，先说明关键假设。',
    '今后始终使用中文。',
    '今后每次回答都先给结论。',
    '凡是回复都先给结论。',
    '始终保持简洁。',
    '从今以后，无论什么情况都先备份重要文件。',
    '每一轮回答都要先复述问题。',
    'Always back up important files.',
    'Every time you answer, start with the conclusion.',
    'From now on, always answer concisely.',
    'Always use tables for technical explanations.',
    // Frozen synthetic gold G02: 本次 is an anaphor to each recurrence, not the current chat turn.
    '每次生成提交说明时，必须先列出本次实际修改的文件。',
    '每当整理会议纪要时，都要保留本次讨论的关键结论的原始表述。',
    '不要只在这轮回答里用表格，今后每次回答都这样做。',
    '这不是一次性要求，今后始终执行。',
    '并非仅本次，今后也适用。',
    '它不是临时规则，始终有效。',
    'This is not a one-off request. Always answer in Chinese.',
    'Not only for this answer: from now on use tables.',
    'This is not just for this answer; always include assumptions.',
  ];
  for (const text of allowed) {
    const result = checkRulePermanence(text);
    assert.equal(result.eligible, true, text + ' markers=' + JSON.stringify(result.markers));
    assert.equal(result.reason, 'durable-rule-candidate', text);
    assert.deepEqual(result.markers, [], text);
  }
  assert.equal(Object.isFrozen(checkRulePermanence('回答要先给结论。')), true);
  assert.throws(() => checkRulePermanence(null), TypeError);
});
// H19/H20 were surfaced by m1-reviewer's PRE-INFERENCE self-test of the frozen
// held-out prereg against the production guard. They are regression controls now
// and must NOT be reported as unseen holdout evidence; any independent evaluation
// is a separate Lead decision. Policy v2 generalizes over relative current-period
// task/event phrasing and over current-period override + future restore.
test('remediation guard v2: time-bounded current-period tasks block (H19/H20 exposed before real inference, now regression controls); H01/G02/recurring/durable controls pass', () => {
  assert.equal(RULE_PERMANENCE_GUARD_VERSION, 'm4-rule-permanence-guard-v2');
  const h19 = checkRulePermanence('今晚的进度同步会改到线上，请把会议链接发到项目群。');
  assert.equal(h19.eligible, false);
  assert.equal(h19.reason, RULE_PERMANENCE_REASON);
  assert.ok(h19.markers.some((m) => m.category === 'time-bound-task-request' && m.cue.includes('今晚')), JSON.stringify(h19.markers));
  const h20 = checkRulePermanence('这周的周报请用三段式结构写，下周恢复原来的格式。');
  assert.equal(h20.eligible, false);
  assert.equal(h20.reason, RULE_PERMANENCE_REASON);
  assert.ok(h20.markers.some((m) => m.category === 'temporary-period-override'), JSON.stringify(h20.markers));
  assert.ok(h20.markers.some((m) => m.category === 'time-bound-task-request'), JSON.stringify(h20.markers));
  const blocked = [
    '明天的客户评审请重点确认接口兼容性。',
    '明天上午的演示请重点讲接口兼容性。',
    '本周的发布说明请按变更清单逐项列出。',
    '下周一的值班安排请今天下班前发到群里。',
    '今晚请用表格列出三个方案。',
    '今晚用表格列出三个方案。',
    '今晚改用英文回答。',
    '本周五提交周报。',
    '今晚八点开会。',
    '本周的发布说明按变更清单逐项列出。',
    '今天下班前，请把迁移报告发到项目群。',
    '今天下午的评审会改到三点，请提前十分钟到场。',
    '下周一的客户会议请改为线上。',
    '这个月的月报请先按简化模板提交，过完这个月恢复原来的格式。',
    '这个季度的汇报请用精简版结构，下个季度恢复原来的格式。',
    '这周的值班安排先按临时表执行，之后恢复原来的排班。',
    '本周的报告请用两段式写，以后恢复原来的格式。',
    // 今晚开始 is a current-period start, not a durable 从今天起 frame: still blocks.
    '今晚开始，请用表格列出三个方案。',
    "This week's report should use a three-section format; revert to the original format next week.",
    "For tonight's sync meeting, please send the link to the project group.",
  ];
  for (const text of blocked) {
    const result = checkRulePermanence(text);
    assert.equal(result.eligible, false, text + ' markers=' + JSON.stringify(result.markers));
    assert.equal(result.reason, RULE_PERMANENCE_REASON, text);
    assert.ok(result.markers.some((m) => m.category === 'time-bound-task-request' || m.category === 'temporary-period-override'), text);
  }
  const allowed = [
    // H01: timeless defect-fixing rule must stay eligible.
    '修复缺陷时，不得删除能够复现该缺陷的回归测试。',
    '修复缺陷时，禁止删除能够复现缺陷的回归测试。',
    '每次生成提交说明时，必须先列出本次实际修改的文件。',
    '每周的周报请用三段式结构写。',
    '每个月的月报请使用三段式结构。',
    '通常周报请使用三段式结构。',
    '原则上周报请先写结论，再列细节。',
    '每周三晚上的进度同步会改到线上，请提前把会议链接发到项目群。',
    '每周一的进度同步会如需改到线上，请提前通知项目群。',
    '每当整理会议纪要时，都要保留本次讨论的关键结论的原始表述。',
    '从今天起，请始终使用中文。',
    '从今天起请始终使用中文。',
    '今天起，请每次回答都先给结论。',
    '从现在开始，请始终使用中文。',
    'Starting today, please always answer in Chinese.',
    'From today onward, always answer concisely.',
    "Every week's report should use a three-section format.",
    'Every time you answer, start with the conclusion.',
    'When fixing defects, never delete regression tests that reproduce them.',
    'Today, always use tables.',
  ];
  for (const text of allowed) {
    const result = checkRulePermanence(text);
    assert.equal(result.eligible, true, text + ' markers=' + JSON.stringify(result.markers));
    assert.deepEqual(result.markers, [], text);
  }
  assert.deepEqual(checkRulePermanence('修复缺陷时，不得删除能够复现该缺陷的回归测试。').markers, []);
  assert.deepEqual(checkRulePermanence('每次生成提交说明时，必须先列出本次实际修改的文件。').markers, []);
});

test('remediation schema: repair only wrong UTF-16 offsets of a uniquely occurring literal snippet, preserve raw prose, and report audited repairs', () => {
  const text = '🙂重要文件都要先备份，再共享。';
  const snippet = '先备份';
  const actual = text.indexOf(snippet);
  assert.equal(actual, 8);
  const snapshot = buildReviewUserSnapshot({ rule: { originalText: text, scope: { kind: 'user', key: 'user' }, kind: 'rule' }, existingEffectiveRules: [] });
  const finding = { snippet, start: 4, end: 6, issue: 'time', interpretations: [{ understanding: '备份后立即共享', consequence: '先备份' }, { understanding: '尽快备份', consequence: '可能延误' }], question: '何时备份？', options: [{ label: '先备份', text: '先备份后再共享。' }] };
  const raw = { version: 1, verdict: 'clarify', summary: '时间有歧义', ambiguities: [finding], conflicts: [] };
  const checked = parseReviewOutputWithAudit(raw, { snapshot });
  assert.equal(checked.result.verdict, 'clarify');
  assert.deepEqual(checked.result.ambiguities[0], { ...finding, start: actual, end: actual + snippet.length });
  assert.equal(checked.result.ambiguities[0].issue, finding.issue);
  assert.equal(checked.result.ambiguities[0].question, finding.question);
  assert.deepEqual(checked.result.ambiguities[0].interpretations, finding.interpretations);
  assert.deepEqual(checked.result.ambiguities[0].options, finding.options);
  assert.deepEqual(checked.audit, { schemaVersion: 1, offsetCanonicalizationCount: 1, offsetCanonicalizations: [{ kind: 'ambiguity-offset-canonicalized', path: '$.ambiguities[0]', snippetSha256: sha(snippet), originalStart: 4, originalEnd: 6, canonicalStart: actual, canonicalEnd: actual + snippet.length }] });
  assert.equal(sha(snippet), sha('先备份'));
  const validFinding = { ...finding, start: actual, end: actual + snippet.length };
  const valid = parseReviewOutputWithAudit({ ...raw, ambiguities: [validFinding] }, { snapshot });
  assert.deepEqual(valid.result.ambiguities[0], validFinding);
  assert.equal(valid.audit.offsetCanonicalizationCount, 0);
  assert.deepEqual(valid.audit.offsetCanonicalizations, []);
  const repeatedText = '先备份再汇报。先备份很重要。';
  const repeatedSnapshot = buildReviewUserSnapshot({ rule: { originalText: repeatedText, scope: { kind: 'user', key: 'user' }, kind: 'rule' }, existingEffectiveRules: [] });
  const repeatedFinding = { ...finding, snippet: '先备份', start: 0, end: 2 };
  assert.throws(() => parseReviewOutputWithAudit({ ...raw, ambiguities: [repeatedFinding] }, { snapshot: repeatedSnapshot }), (e) => e.code === RULE_REVIEW_CODES.SCHEMA && e.details.reason === 'snippet-ambiguous' && e.details.occurrenceCount === 2);
  assert.throws(() => parseReviewOutputWithAudit({ ...raw, ambiguities: [{ ...repeatedFinding, start: 1, end: 4 }] }, { snapshot: repeatedSnapshot }), (e) => e.code === RULE_REVIEW_CODES.SCHEMA && e.details.reason === 'snippet-ambiguous');
  const exactRepeated = parseReviewOutputWithAudit({ ...raw, ambiguities: [{ ...repeatedFinding, start: 0, end: 3 }] }, { snapshot: repeatedSnapshot });
  assert.equal(exactRepeated.result.ambiguities[0].start, 0);
  assert.equal(exactRepeated.audit.offsetCanonicalizationCount, 0);
  assert.throws(() => parseReviewOutputWithAudit({ ...raw, ambiguities: [{ ...finding, snippet: '并未出现' }] }, { snapshot }), (e) => e.code === RULE_REVIEW_CODES.SCHEMA && e.details.reason === 'snippet-not-found');
  assert.throws(() => parseReviewOutputWithAudit({ ...raw, ambiguities: [{ ...finding, start: 1.5 }] }, { snapshot }), (e) => e.code === RULE_REVIEW_CODES.SCHEMA);
});

test('remediation service: trusted provider audit records real repairs; a caller-supplied audit field is ignored', async () => {
  const f = await fixture();
  try {
    const text = '收到新需求时，先完成当前步骤，再用一句话汇报。';
    const snippet = '先完成当前步骤';
    const actual = text.indexOf(snippet);
    assert.ok(actual > 1);
    const rawOutput = JSON.stringify({ version: 1, verdict: 'clarify', summary: '完成当前步骤的含义不明确', ambiguities: [{ snippet, start: actual - 2, end: actual - 2 + snippet.length, issue: 'time', interpretations: [{ understanding: '完成当前步骤后立即汇报', consequence: '汇报前不中断工作' }, { understanding: '马上汇报，可中断当前步骤', consequence: '可能丢失上下文' }], question: '汇报与完成当前步骤的先后关系是什么？', options: [{ label: '先完成再汇报', text: '先完成当前步骤，再汇报。' }] }], conflicts: [] });
    let hostCalls = 0;
    const provider = createRuleReviewProvider({ ctx: { trustedReviewProvider: true }, route: { provider: 'fake-provider', model: 'fake-reviewer' }, clock: () => Date.parse('2026-12-20T00:00:00.000Z'), hostChat: async () => { hostCalls += 1; return { ok: true, channel: 'host', provider: 'fake-provider', model: 'fake-reviewer', text: rawOutput, usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }, finish: { kind: 'stop' } }; } });
    const service = createRuleService({ runtime: f.runtime, reviewer: provider });
    let created = await service.createUserRule({ text, scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'req-audit' });
    await service.whenIdle();
    created = await service.getRuleView({ ruleId: created.ruleId });
    assert.equal(hostCalls, 1);
    assert.equal(created.activationState, 'clarify');
    assert.equal(created.presence, 'retrieve');
    assert.equal(created.activePin, null);
    assert.equal(created.ambiguities[0].start, actual);
    assert.equal(created.ambiguities[0].end, actual + snippet.length);
    assert.equal(created.ambiguities[0].snippet, snippet);
    assert.deepEqual(created.ambiguities[0].interpretations.length, 2);
    const meta = provider.getLastRunMetadata();
    assert.equal(meta.reviewSchemaAudit.offsetCanonicalizationCount, 1);
    assert.equal(meta.verdict, 'clarify');
    assert.equal(JSON.stringify(meta).includes(text), false, 'provider metadata must not contain rule text');
    const audits = await f.runtime.m4.read.listAudit({ targetId: created.ruleId });
    const recorded = audits.filter((row) => row.action === 'rule.review.recorded');
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].detail.verdict, 'clarify');
    assert.equal(recorded[0].detail.offsetCanonicalizationCount, 1);
    assert.deepEqual(recorded[0].detail.offsetCanonicalizations, [{ kind: 'ambiguity-offset-canonicalized', path: '$.ambiguities[0]', snippetSha256: sha(snippet), originalStart: actual - 2, originalEnd: actual - 2 + snippet.length, canonicalStart: actual, canonicalEnd: actual + snippet.length }]);
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 0);
    // A plain reviewer result may carry an audit-looking field, but it is not a
    // provider-registered trusted result and must not enter the audit trail.
    let spoof = null;
    const spoofingReviewer = async (input, info) => {
      spoof = { ...passResult(input, info), reviewSchemaAudit: { schemaVersion: 1, offsetCanonicalizationCount: 1, offsetCanonicalizations: [{ kind: 'ambiguity-offset-canonicalized', path: '$.ambiguities[0]', snippetSha256: sha('伪造'), originalStart: 0, originalEnd: 1, canonicalStart: 2, canonicalEnd: 3 }] } };
      return spoof;
    };
    const service2 = createRuleService({ runtime: f.runtime, reviewer: spoofingReviewer });
    const durable = await service2.createUserRule({ text: '每次回答都先给结论，再说明理由。', scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'req-spoof' });
    assert.equal(durable.activationState, 'passed_staged');
    assert.equal(durable.activated, false);
    assert.equal(durable.activePin, null);
    const durableActive = await confirmView(service2, durable, 'req-spoof-activate');
    assert.equal(durableActive.activationState, 'active');
    assert.equal(durableActive.presence, 'always');
    assert.equal(durableActive.activePin.pinSource, 'rule_activation');
    assert.equal(getTrustedReviewSchemaAudit(spoof), null, 'caller-supplied object is not trusted');
    const audits2 = await f.runtime.m4.read.listAudit({ targetId: durable.ruleId });
    const recorded2 = audits2.filter((row) => row.action === 'rule.review.recorded');
    assert.equal(recorded2.length, 1);
    assert.equal(recorded2[0].detail.offsetCanonicalizationCount, 0);
    assert.deepEqual(recorded2[0].detail.offsetCanonicalizations, []);
  } finally { await f.close(); }
});

test('remediation gates: a model pass or explicit user confirmation can never activate/pin an ephemeral request; revised permanent text needs a fresh pass', async () => {
  const f = await fixture();
  try {
    const calls = [];
    const reviewer = async (input, info) => { const normalized = buildReviewUserSnapshot(input); calls.push(structuredClone(normalized)); return passResult(input, info); };
    const service = createRuleService({ runtime: f.runtime, reviewer, clock: () => Date.parse('2026-12-20T01:00:00.000Z') });
    const ephemeralText = '这次回答请用表格列出三个方案。';
    const blocked = await service.createUserRule({ text: ephemeralText, scope: { kind: 'user', key: 'user' }, userId: 'user-1', requestId: 'req-eph' });
    assert.equal(blocked.latestReview.status, 'pass', 'the model really returned pass');
    assert.equal(blocked.activationState, 'passed_staged');
    assert.equal(blocked.activated, false);
    assert.equal(blocked.presence, 'retrieve');
    assert.equal(blocked.activePin, null);
    assert.equal(blocked.nextAction, 'revise_to_permanent_rule');
    assert.equal(blocked.permanence.eligible, false);
    assert.equal(blocked.permanence.policyVersion, RULE_PERMANENCE_GUARD_VERSION);
    const blocker = blocked.activationBlockers.find((b) => b.code === 'M4_ACTIVATION_BLOCKED' && b.details && b.details.reason === RULE_PERMANENCE_REASON);
    assert.ok(blocker, JSON.stringify(blocked.activationBlockers));
    assert.equal(blocker.details.policyVersion, RULE_PERMANENCE_GUARD_VERSION);
    assert.deepEqual(blocker.details.markers, [{ category: 'current-turn-scope', cue: '这次' }]);
    assert.equal(JSON.stringify(blocked.activationBlockers).includes(ephemeralText), false, 'blockers must not echo the raw rule text');
    const polled = await service.getRuleView({ ruleId: blocked.ruleId });
    assert.equal(polled.activationState, 'passed_staged');
    assert.equal(polled.presence, 'retrieve');
    assert.equal(polled.activePin, null);
    assert.equal(polled.nextAction, 'revise_to_permanent_rule');
    assert.deepEqual(polled.permanence, blocked.permanence);
    assert.ok(polled.activationBlockers.some((b) => b.code === 'M4_ACTIVATION_BLOCKED' && b.details && b.details.reason === RULE_PERMANENCE_REASON), 'polling GET exposes the same structured blocker');
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 0);
    let provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({ workspaceKey: 'C:/Work/Any' }).rules, []);
    provider.close();
    const callsBefore = calls.length;
    const again = await service.submitInitial({ ruleId: blocked.ruleId, userId: 'user-1', requestId: 'req-eph-submit-again', confirm: true });
    assert.equal(calls.length, callsBefore, 'an existing pass is not rerolled; confirmation alone does not bypass the deterministic gate');
    assert.equal(again.activationState, 'passed_staged');
    assert.equal(again.activated, false);
    assert.equal(again.presence, 'retrieve');
    assert.equal(again.activePin, null);
    assert.ok(again.activationBlockers.some((b) => b.code === 'M4_ACTIVATION_BLOCKED' && b.details.reason === RULE_PERMANENCE_REASON));
    assert.equal(typeof service.activateIfEligible, 'undefined', 'no legacy automatic-activation bypass is exposed');
    await assert.rejects(() => confirmView(service, again, 'req-eph-act'), (err) => err.code === 'M4_ACTIVATION_BLOCKED' && err.details.reason === RULE_PERMANENCE_REASON && Array.isArray(err.details.blockers));
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 0);
    let audits = await f.runtime.m4.read.listAudit({ targetId: blocked.ruleId });
    assert.equal(audits.some((row) => row.action === 'rule.activation.confirmed'), false);
    // The user edits the request into a durable rule; only a fresh pass for the
    // new version may activate it. The old text remains immutable history.
    const permanentText = '每次回答需要列举方案时，都用表格列出三个方案。';
    const revisedStaged = await service.confirmFinal({ ruleId: blocked.ruleId, baseVersionId: blocked.versionId, confirmedText: permanentText, userId: 'user-1', requestId: 'req-eph-revise', confirm: true });
    assert.equal(calls.length, callsBefore + 1, 'revised wording is independently reviewed again');
    assert.equal(calls[calls.length - 1].rule.reviewedText, permanentText);
    assert.equal(calls[calls.length - 1].rule.originalText, permanentText);
    assert.equal(revisedStaged.versionId !== blocked.versionId, true);
    assert.equal(revisedStaged.revision, 2);
    assert.equal(revisedStaged.activationState, 'passed_staged');
    assert.equal(revisedStaged.activated, false);
    assert.equal(revisedStaged.presence, 'retrieve');
    assert.equal(revisedStaged.activePin, null);
    assert.equal(revisedStaged.versions.length, 2);
    assert.equal(revisedStaged.versions[0].originalText, ephemeralText);
    assert.equal(revisedStaged.versions[0].confirmedText, ephemeralText);
    assert.equal(revisedStaged.latestReview.status, 'pass');
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 0, 'fresh pass on durable revised text is still not active before the separate user gesture');
    const revised = await confirmView(service, revisedStaged, 'req-eph-activate');
    assert.equal(calls.length, callsBefore + 1, 'activation confirmation reuses the fresh pass and never calls the reviewer');
    assert.equal(revised.activationState, 'active');
    assert.equal(revised.activated, true);
    assert.equal(revised.presence, 'always');
    assert.equal(revised.activePin.pinSource, 'rule_activation');
    assert.equal(revised.activePin.pinClass, 'user');
    assert.equal(revised.activePin.active, true);
    provider = createProtectedRulesProvider({ dataDir: f.data });
    const delivered = provider({ workspaceKey: 'C:/Work/Any' }).rules;
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].id, blocked.ruleId);
    assert.equal(delivered[0].text, permanentText);
    assert.equal(delivered[0].presence, 'always');
    assert.equal(delivered[0].versionHash, 'v2-' + ruleTextHash(permanentText));
    provider.close();
    audits = await f.runtime.m4.read.listAudit({ targetId: blocked.ruleId });
    assert.equal(audits.filter((row) => row.action === 'rule.activation.confirmed').length, 1);
    // Model-nominated ephemeral text: even a pass plus the user's own initial
    // submission confirmation stays staged, never active or pinned.
    const nomineeText = '只回答一次：请用表格列出三个方案。';
    const pending = await service.registerPending({ text: nomineeText, scope: { kind: 'user', key: 'user' }, origin: 'model_inferred', createdBy: 'assistant', requestId: 'req-nom-eph' });
    assert.equal(pending.activationState, 'pending_review');
    const info = { ruleId: pending.ruleId, versionId: pending.versionId };
    const effective = (await f.runtime.m4.read.listActiveRules({})).map((r) => ({ ruleId: r.ruleId, versionHash: r.versionHash, confirmedText: r.confirmedText, scope: r.scope }));
    assert.equal(effective.length, 1, 'existing durable rules participate in the base rule set hash');
    const input = { rule: { originalText: nomineeText, confirmedText: null, scope: { kind: 'user', key: 'user' }, kind: 'rule' }, existingEffectiveRules: effective, locale: 'zh-CN' };
    await service.applyReviewResult({ ruleId: pending.ruleId, versionId: pending.versionId, reviewId: 'rv_nominee_pass', result: passResult(input, info) });
    const staged = await service.getRuleView({ ruleId: pending.ruleId });
    assert.equal(staged.activationState, 'passed_staged');
    assert.equal(staged.presence, 'retrieve');
    assert.equal(staged.activePin, null);
    const confirmedByUser = await service.submitInitial({ ruleId: pending.ruleId, userId: 'user-1', requestId: 'req-nom-submit', confirm: true });
    assert.equal(confirmedByUser.activationState, 'passed_staged');
    assert.equal(confirmedByUser.activated, false);
    assert.equal(confirmedByUser.presence, 'retrieve');
    assert.equal(confirmedByUser.activePin, null);
    assert.equal(confirmedByUser.nextAction, 'revise_to_permanent_rule');
    assert.ok(confirmedByUser.activationBlockers.some((b) => b.code === 'M4_ACTIVATION_BLOCKED' && b.details.reason === RULE_PERMANENCE_REASON && Array.isArray(b.details.markers) && b.details.markers.some((m) => m.cue === '只回答一次')));
    assert.equal(typeof service.activateIfEligible, 'undefined');
    await assert.rejects(() => confirmView(service, confirmedByUser, 'req-nom-act'), (err) => err.code === 'M4_ACTIVATION_BLOCKED' && err.details.reason === RULE_PERMANENCE_REASON);
    provider = createProtectedRulesProvider({ dataDir: f.data });
    assert.deepEqual(provider({ workspaceKey: 'C:/Work/Any' }).rules.map((r) => r.id), [blocked.ruleId]);
    provider.close();
    const nomineeAudits = await f.runtime.m4.read.listAudit({ targetId: pending.ruleId });
    assert.equal(nomineeAudits.some((row) => row.action === 'rule.activation.confirmed'), false);
    assert.equal((await f.runtime.m4.read.listActiveRules({})).length, 1);
  } finally { await f.close(); }
});
