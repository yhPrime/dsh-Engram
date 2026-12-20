import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRuleReviewV3Provider, getRuleReviewV3TrustedAudit, RULE_REVIEW_V3_PROVIDER_VERSION, RULE_REVIEW_V3_DEFAULTS } from '../rules/rule-review-v3-provider.js';
import { RULE_REVIEW_V3_PROMPTS, RULE_REVIEW_V3_VERSION, RULE_REVIEW_V3_PASS_SUMMARY } from '../rules/rule-review-v3-contract.js';
import { RULE_REVIEW_CODES, RuleReviewError, RULE_REVIEW_DEFAULTS, RULE_REVIEW_SYSTEM_PROMPT, RULE_REVIEW_PROMPT_HASH, buildReviewUserSnapshot, buildReviewUserPrompt, computeBaseRulesHash, computeSnapshotHash } from '../rules/rule-review-schemas.js';
import { checkRulePermanence } from '../rules/rule-permanence-guard.js';

const RAW_USAGE = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };
const T_PASS = { version: 3, verdict: 'pass' };
const T_CLARIFY = { version: 3, verdict: 'clarify' };
const C_PASS = { version: 3, verdict: 'pass' };
const C_CLARIFY = { version: 3, verdict: 'clarify' };
const C_CONFLICT = { version: 3, verdict: 'conflict' };
const RULE_TEXT = '修复缺陷时，不得删除能够复现该缺陷的回归测试。';
const INACTIVE_TEXT = '回答时先给结论再解释。';
const INACTIVE_OTHER_TEXT = '每次只修改一个文件。';
const BASE_RULES = [{ ruleId: 'mr_b', versionHash: 'v1-hash-b', confirmedText: '所有报告应在周一前提交。', scope: { kind: 'user', key: 'user' } }];

function ok(payload, extra = {}) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { ok: true, channel: 'host', provider: 'diag-provider', model: 'diag-model', text, usage: RAW_USAGE, finish: { kind: 'stop' }, latencyMs: 5, ...extra };
}
function makeInput(text = RULE_TEXT, existingEffectiveRules = BASE_RULES) {
  return { locale: 'zh-CN', rule: { originalText: text, confirmedText: text, scope: { kind: 'user', key: 'user' }, kind: 'rule' }, existingEffectiveRules };
}
function makeHarness(script, factoryOptions = {}) {
  let t = 1000000;
  const tick = () => { t += 5; return t; };
  const calls = [];
  const hostChat = async (ctx, options) => {
    calls.push({ ctx, options });
    const stage = Object.keys(RULE_REVIEW_V3_PROMPTS).find((k) => RULE_REVIEW_V3_PROMPTS[k] === options.system);
    if (!stage || typeof script[stage] !== 'function') throw new Error('unexpected host stage ' + String(stage));
    const value = await script[stage](options, calls.length);
    if (value instanceof Error) throw value;
    return value;
  };
  const provider = createRuleReviewV3Provider({ enabled: true, ctx: { trustedHostMarker: true }, hostChat, clock: tick, route: { provider: 'diag-provider', model: 'diag-model' }, ...factoryOptions });
  return { provider, calls, stages: () => calls.map((c) => Object.keys(RULE_REVIEW_V3_PROMPTS).find((k) => RULE_REVIEW_V3_PROMPTS[k] === c.options.system)) };
}
const risk = (inactiveUserRules = []) => ({ inactiveUserRules });
const review = (provider, input, callOptions = {}) => provider.reviewRule(input, { ruleId: 'rule_candidate', versionId: 'version_candidate_1', reviewId: 'review_candidate_1', trustedRiskContext: risk(), ...callOptions });
async function expectError(promise, code) {
  let caught = null;
  try { await promise; } catch (error) { caught = error; }
  assert.ok(caught instanceof RuleReviewError, 'expected RuleReviewError ' + code + ', got ' + String(caught));
  assert.equal(caught.code, code);
  return caught;
}
function noPassKey(result) { assert.equal(Object.hasOwn(result, 'pass'), false); }

test('v3 provider is explicit opt-in and rejects unknown or credential-bearing options', () => {
  assert.equal(RULE_REVIEW_V3_PROVIDER_VERSION, RULE_REVIEW_V3_VERSION);
  assert.equal(RULE_REVIEW_V3_DEFAULTS.maxTokens, 4096);
  assert.equal(RULE_REVIEW_V3_DEFAULTS.timeoutMs, 30000);
  assert.equal(RULE_REVIEW_V3_DEFAULTS.totalTimeoutMs, 60000);
  for (const raw of [{}, { enabled: false }, { enabled: 'true' }, { enabled: 1 }]) {
    assert.throws(() => createRuleReviewV3Provider(raw), (err) => err instanceof RuleReviewError && err.code === RULE_REVIEW_CODES.INVALID_INPUT && err.details.reason === 'rule-review-v3-disabled');
  }
  assert.throws(() => createRuleReviewV3Provider({ enabled: true, apiKey: 'not-accepted' }), (err) => err.code === RULE_REVIEW_CODES.INVALID_INPUT && err.details.reason === 'unknown-option');
  assert.throws(() => createRuleReviewV3Provider({ enabled: true, maxTokens: 16, timeoutMs: 1, totalTimeoutMs: 1, route: { provider: 'p', model: 'm', baseURL: 'https://example.invalid' } }), (err) => err.code === RULE_REVIEW_CODES.INVALID_INPUT);
  assert.throws(() => createRuleReviewV3Provider({ enabled: true, maxTokens: 8193 }), (err) => err.code === RULE_REVIEW_CODES.INVALID_INPUT);
  assert.throws(() => createRuleReviewV3Provider({ enabled: true, totalTimeoutMs: 0 }), (err) => err.code === RULE_REVIEW_CODES.INVALID_INPUT);
});

test('trusted risk context is mandatory, validated before any call, filters self, and never trusts the input snapshot', async () => {
  const h = makeHarness({});
  for (const bad of [undefined, null, {}, { inactiveUserRules: 'nope' }, { inactiveUserRules: [], extra: true }, risk([{ ruleId: 'r1', confirmedText: INACTIVE_TEXT, activationState: 'active' }]), risk([{ ruleId: 'r1', confirmedText: INACTIVE_TEXT }]), risk([{ ruleId: 'r1', confirmedText: INACTIVE_TEXT, activationState: 'passed_staged', extra: 'x' }]), risk([{ ruleId: 'r1', confirmedText: INACTIVE_TEXT, activationState: 'passed_staged' }, { ruleId: 'r1', confirmedText: INACTIVE_TEXT, activationState: 'passed_staged' }])]) {
    const err = await expectError(review(h.provider, makeInput(), { trustedRiskContext: bad }), RULE_REVIEW_CODES.INVALID_INPUT);
    assert.ok(['trusted-risk-context-required', 'invalid-trusted-risk-context'].includes(err.details.reason));
    assert.equal(err.metadata.status, 'error');
    assert.equal(err.metadata.verdict, null);
    assert.equal(err.metadata.calls, 0);
  }
  assert.equal(h.calls.length, 0);
  const injected = { ...makeInput(), inactiveUserRules: [{ ruleId: 'MODEL_MUST_NOT_CONTROL_THIS', confirmedText: 'raw input must not supply risk context', activationState: 'passed_staged' }] };
  const errInjected = await expectError(review(h.provider, injected), RULE_REVIEW_CODES.INVALID_INPUT);
  assert.equal(errInjected.metadata.calls, 0); assert.equal(h.calls.length, 0);
  assert.equal(Object.hasOwn(errInjected.metadata, 'inactiveRules'), false); assert.equal(JSON.stringify(errInjected.metadata).includes('MODEL_MUST_NOT_CONTROL_THIS'), false);
  assert.equal(h.provider.getLastRunMetadata().status, 'error');
});

test('deterministic permanence guard holds an explicit one-off request with zero model calls or route resolution', async () => {
  const ephemeral = '这次回答请用表格列出三个方案。';
  assert.equal(checkRulePermanence(ephemeral).eligible, false);
  const h = makeHarness({ triage: () => { throw new Error('guard hold must not call triage'); } }, { route: null });
  const input = makeInput(ephemeral, []);
  const snapshotBefore = JSON.stringify(input);
  const result = await review(h.provider, input);
  assert.equal(h.calls.length, 0);
  assert.equal(result.status, 'held'); assert.equal(result.pass, false); assert.equal(result.candidatePass, false); assert.equal(result.verdict, null);
  assert.equal(result.calls, 0); assert.equal(result.stageReceipts.length, 0); assert.equal(result.usageComplete, false); assert.equal(result.usage, null);
  assert.equal(result.stopReason, 'deterministic-permanence-hold');
  assert.equal(result.hold.kind, 'deterministic_permanence_hold'); assert.equal(result.hold.verdict, 'hold'); assert.equal(result.hold.reason, 'EPHEMERAL_TASK_REQUEST_NOT_PERMANENT');
  assert.ok(result.hold.policyVersion && result.hold.policyVersion.startsWith('m4-rule-permanence-guard-v')); assert.ok(result.hold.markers.length > 0);
  const meta = h.provider.getLastRunMetadata(); assert.equal(meta.status, 'held'); assert.equal(meta.calls, 0); assert.equal(meta.verdict, null); assert.equal(meta.hold.kind, 'deterministic_permanence_hold');
  assert.equal(JSON.stringify(meta).includes(ephemeral), false);
  assert.equal(JSON.stringify(input), snapshotBefore);
  const trusted = getRuleReviewV3TrustedAudit(result); assert.equal(trusted.status, 'held'); assert.equal(trusted.protocolVersion, 3); assert.equal(trusted.calls, undefined);
  assert.equal(getRuleReviewV3TrustedAudit({ ...result }), null);
});

test('triage pass plus adversarial challenge pass yields only a v2-compatible candidate receipt; inactive full text is isolated to challenge', async () => {
  const published = [];
  const h = makeHarness({ triage: () => ok(T_PASS), challenge: (options) => { assert.ok(options.user.includes(INACTIVE_TEXT)); assert.ok(options.user.includes(INACTIVE_OTHER_TEXT)); return ok(C_PASS); }, details: () => { throw new Error('details must not be called after T pass + C pass'); } }, { onMetadata: async (meta) => { published.push(meta); meta.tampered = true; meta.stageReceipts.length = 0; } });
  const input = makeInput(); const before = JSON.stringify(input);
  const inactiveRules = [{ ruleId: 'rule_candidate', confirmedText: '这是候选规则自身，不应进入风险上下文。', activationState: 'pending_review' }, { ruleId: 'rule_inactive_1', confirmedText: INACTIVE_TEXT, activationState: 'passed_staged' }, { ruleId: 'rule_inactive_2', confirmedText: INACTIVE_OTHER_TEXT, activationState: 'clarify' }];
  const result = await review(h.provider, input, { trustedRiskContext: risk(inactiveRules) });
  assert.deepEqual(h.stages(), ['triage', 'challenge']);
  assert.equal(h.calls.length, 2);
  for (const { ctx, options } of h.calls) {
    assert.deepEqual(ctx, { trustedHostMarker: true });
    assert.equal(options.provider, 'diag-provider'); assert.equal(options.model, 'diag-model');
    assert.equal(options.maxTokens, 4096); assert.equal(options.timeoutMs, 0); assert.ok(options.signal instanceof AbortSignal);
    for (const forbidden of ['sessionId', 'baseURL', 'credentials', 'apiKey', 'temperature', 'tools', 'messages']) assert.equal(Object.hasOwn(options, forbidden), false, forbidden);
  }
  const expectedSnapshot = buildReviewUserSnapshot(input, { maxTokens: 4096, timeoutMs: 30000 });
  assert.equal(h.calls[0].options.user, buildReviewUserPrompt(expectedSnapshot)); assert.equal(h.calls[1].options.system, RULE_REVIEW_V3_PROMPTS.challenge);
  assert.equal(h.calls[0].options.user.includes(INACTIVE_TEXT), false); assert.equal(h.calls[0].options.user.includes(INACTIVE_OTHER_TEXT), false); assert.equal(h.calls[0].options.user.includes('这是候选规则自身'), false);
  assert.equal(h.calls[1].options.user.includes('这是候选规则自身'), false, 'candidate rule is excluded from its own inactive risk context');
  assert.equal(result.ok, true); assert.equal(result.version, 1); assert.equal(result.status, 'passed_candidate'); assert.equal(result.pass, true); assert.equal(result.candidatePass, true); assert.equal(result.verdict, 'pass');
  assert.equal(result.summary, RULE_REVIEW_V3_PASS_SUMMARY); assert.deepEqual(result.ambiguities, []); assert.deepEqual(result.conflicts, []); assert.equal(result.notes, null); assert.equal(result.hold, null);
  assert.equal(result.triageVerdict, 'pass'); assert.equal(result.challengeVerdict, 'pass'); assert.equal(result.detailsVerdict, null);
  assert.equal(result.stopReason, 'passed-triage-and-challenge'); assert.equal(result.calls, 2); assert.equal(result.maxCalls, 3); assert.equal(result.calls < result.maxCalls, true);
  assert.equal(result.stageReceipts.length, 2); assert.deepEqual(result.stageReceipts.map((r) => r.stage), ['triage', 'challenge']);
  for (const receipt of result.stageReceipts) { assert.equal(receipt.status, 'ok'); assert.equal(receipt.provider, 'diag-provider'); assert.equal(receipt.model, 'diag-model'); assert.equal(receipt.usage.inputTokens, 11); assert.equal(receipt.usage.outputTokens, 7); assert.equal(receipt.usage.totalTokens, 18); assert.deepEqual(receipt.finish, { kind: 'stop' }); assert.ok(receipt.startedAt > 0 && receipt.finishedAt >= receipt.startedAt && receipt.latencyMs >= 0); assert.equal(typeof receipt.systemPromptHash, 'string'); assert.equal(receipt.textChars > 0, true); }
  assert.equal(result.usageComplete, true); assert.equal(result.totalUsage.inputTokens, 22); assert.equal(result.totalUsage.outputTokens, 14); assert.equal(result.totalUsage.totalTokens, 36); assert.equal(result.usage.totalTokens, 36); assert.deepEqual(result.finish, { kind: 'stop' });
  assert.equal(result.provider, 'diag-provider'); assert.equal(result.model, 'diag-model'); assert.equal(result.channel, 'host');
  assert.equal(result.ruleId, 'rule_candidate'); assert.equal(result.versionId, 'version_candidate_1'); assert.equal(result.reviewId, 'review_candidate_1');
  assert.equal(result.inputHash, computeSnapshotHash(expectedSnapshot)); assert.equal(result.baseRulesHash, computeBaseRulesHash(expectedSnapshot.existingEffectiveRules));
  assert.equal(result.promptVersion, RULE_REVIEW_V3_VERSION); assert.equal(result.promptHashes.triage, RULE_REVIEW_V3_PROMPTS.triage.length && result.promptHashes.triage); assert.notEqual(result.promptHashes.details, RULE_REVIEW_PROMPT_HASH);
  assert.equal(result.countsTowardInjectionBudget, false); assert.equal(result.budgetKind, 'provider-llm-usage'); assert.equal(result.usageScope, 'rule_review'); assert.equal(result.diagnosticOnly, true);
  assert.equal(published.length, 1); assert.equal(published[0].kind, 'rule-review-v3-call'); assert.equal(published[0].tampered, true); assert.equal(published[0].stageReceipts.length, 0);
  const meta = h.provider.getLastRunMetadata(); assert.equal(meta.tampered, undefined); assert.equal(meta.stageReceipts.length, 2); assert.equal(meta.calls, 2); assert.equal(meta.status, 'passed_candidate'); assert.equal(meta.totalUsage.inputTokens, 22);
  const metaText = JSON.stringify(meta); assert.equal(metaText.includes(RULE_TEXT), false); assert.equal(metaText.includes(INACTIVE_TEXT), false); assert.equal(metaText.includes(INACTIVE_OTHER_TEXT), false); assert.equal(metaText.includes('这是候选规则自身'), false); assert.equal(Object.hasOwn(result, 'tampered'), false);
  const trusted = getRuleReviewV3TrustedAudit(result); assert.equal(trusted.status, 'passed_candidate'); assert.equal(trusted.invocationId, result.invocationId); assert.equal(trusted.stageReceipts.length, 2); assert.deepEqual(trusted.reviewSchemaAudit, result.reviewSchemaAudit);
  result.status = 'forged'; result.reviewSchemaAudit.fake = true; result.summary = 'forged'; const again = getRuleReviewV3TrustedAudit(result); assert.equal(again.status, 'passed_candidate'); assert.equal(again.reviewSchemaAudit.fake, undefined); assert.equal(again.summary, undefined);
  assert.equal(JSON.stringify(input), before, 'provider does not mutate caller input');
  const spoof = { ...result, reviewSchemaAudit: { offsetCanonicalizationCount: 999 } }; assert.equal(getRuleReviewV3TrustedAudit(spoof), null, 'a caller-constructed spread/copy is never trusted; audit is keyed to the exact provider result object');
});

test('v2 pinned prompt and hash remain unchanged; new details prompt is separate', () => {
  assert.equal(typeof RULE_REVIEW_SYSTEM_PROMPT, 'string'); assert.equal(RULE_REVIEW_PROMPT_HASH.length, 64); assert.equal(RULE_REVIEW_PROMPT_HASH.startsWith('83a2'), true, 'historical v2 pinned prompt hash prefix stays unchanged');
  const digest = createHash('sha256').update(RULE_REVIEW_SYSTEM_PROMPT, 'utf8').digest('hex'); assert.equal(digest, RULE_REVIEW_PROMPT_HASH);
  assert.notEqual(RULE_REVIEW_V3_PROMPTS.triage, RULE_REVIEW_SYSTEM_PROMPT); assert.notEqual(RULE_REVIEW_V3_PROMPTS.challenge, RULE_REVIEW_SYSTEM_PROMPT); assert.notEqual(RULE_REVIEW_V3_PROMPTS.details, RULE_REVIEW_SYSTEM_PROMPT);
  assert.equal(RULE_REVIEW_V3_PROMPTS.details.startsWith(RULE_REVIEW_SYSTEM_PROMPT), true);
  assert.equal(new Set(Object.values(RULE_REVIEW_V3_PROMPTS)).size, 3);
  assert.equal(RULE_REVIEW_DEFAULTS.maxTokens, 4096);
});

test('triage full schema path returns nonpass clarification, narrows missing details conflicts[], and canonically fixes a unique snippet offset with audit', async () => {
  const text = '所有报告必须尽快提交。';
  assert.equal(checkRulePermanence(text).eligible, true);
  const detailsObject = { version: 1, verdict: 'clarify', summary: '需澄清“尽快”的时限。', ambiguities: [{ snippet: '尽快', start: 5, end: 7, issue: 'time', interpretations: [{ understanding: '收到后立即提交', consequence: '报告可能提前完成。' }, { understanding: '一小时内提交', consequence: '一小时内的报告仍需等待。' }], question: '“尽快”指多久？', options: [{ label: '立即', text: '收到后立即提交。' }, { label: '一小时', text: '一小时内提交。' }] }] };
  assert.equal(Object.hasOwn(detailsObject, 'conflicts'), false);
  const h = makeHarness({ triage: () => ok(T_CLARIFY), details: () => ok(JSON.stringify(detailsObject)), challenge: () => { throw new Error('T nonpass must go to details, not challenge'); } });
  const input = makeInput(text);
  const result = await review(h.provider, input, { trustedRiskContext: risk([{ ruleId: 'rule_inactive_1', confirmedText: INACTIVE_TEXT, activationState: 'passed_staged' }]) });
  assert.deepEqual(h.stages(), ['triage', 'details']); assert.equal(h.calls.length, 2);
  assert.equal(h.calls[0].options.system, RULE_REVIEW_V3_PROMPTS.triage); assert.equal(h.calls[1].options.system, RULE_REVIEW_V3_PROMPTS.details); assert.notEqual(h.calls[1].options.system, RULE_REVIEW_SYSTEM_PROMPT);
  assert.equal(h.calls[1].options.user, h.calls[0].options.user); assert.equal(h.calls[1].options.user.includes(INACTIVE_TEXT), false);
  assert.equal(result.ok, true); assert.equal(result.status, 'nonpass'); assert.equal(result.pass, false); assert.equal(result.candidatePass, false); assert.equal(result.verdict, 'clarify');
  assert.equal(result.stopReason, 'triage-nonpass-details'); assert.equal(result.triageVerdict, 'clarify'); assert.equal(result.challengeVerdict, null); assert.equal(result.detailsVerdict, 'clarify'); assert.equal(result.hold, null);
  assert.equal(result.summary, '需澄清“尽快”的时限。'); assert.deepEqual(result.conflicts, []); assert.equal(result.ambiguities.length, 1);
  const ambiguity = result.ambiguities[0]; assert.equal(ambiguity.snippet, '尽快'); assert.equal(ambiguity.start, 6); assert.equal(ambiguity.end, 8); assert.equal(text.slice(ambiguity.start, ambiguity.end), '尽快'); assert.equal(ambiguity.issue, 'time'); assert.equal(ambiguity.question, '“尽快”指多久？'); assert.equal(ambiguity.interpretations.length, 2); assert.equal(ambiguity.options.length, 2);
  assert.equal(result.reviewSchemaAudit.missingConflictsArrayFilled, 1); assert.equal(result.reviewSchemaAudit.normalizations.length, 1); assert.equal(result.reviewSchemaAudit.normalizations[0].kind, 'missing-conflicts-array-normalized'); assert.equal(result.reviewSchemaAudit.normalizations[0].stage, 'details'); assert.equal(result.reviewSchemaAudit.normalizations[0].path, '$.conflicts'); assert.equal(result.reviewSchemaAudit.normalizations[0].verdict, 'clarify'); assert.equal(result.reviewSchemaAudit.normalizations[0].rawHadKey, false); assert.equal(result.reviewSchemaAudit.normalizations[0].filledValue, '[]');
  assert.equal(result.reviewSchemaAudit.offsetCanonicalizationCount, 1); const fixed = result.reviewSchemaAudit.offsetCanonicalizations[0]; assert.equal(fixed.kind, 'ambiguity-offset-canonicalized'); assert.equal(fixed.path, '$.ambiguities[0]'); assert.equal(fixed.originalStart, 5); assert.equal(fixed.originalEnd, 7); assert.equal(fixed.canonicalStart, 6); assert.equal(fixed.canonicalEnd, 8); assert.equal(typeof fixed.snippetSha256, 'string'); assert.equal(fixed.snippetSha256.length, 64);
  assert.equal(result.calls, 2); assert.equal(result.stageReceipts.length, 2); assert.equal(result.stageReceipts[1].verdict, 'clarify'); assert.equal(result.usageComplete, true); assert.equal(result.totalUsage.totalTokens, 36); assert.deepEqual(result.finish, { kind: 'stop' });
  const meta = h.provider.getLastRunMetadata(); assert.equal(meta.status, 'nonpass'); assert.equal(meta.verdict, 'clarify'); assert.equal(meta.calls, 2); assert.ok(meta.reviewSchemaAudit.offsetCanonicalizations.length === 1); assert.equal(JSON.stringify(meta).includes(text), false);
  const trusted = getRuleReviewV3TrustedAudit(result); assert.equal(trusted.status, 'nonpass'); assert.equal(trusted.reviewSchemaAudit.offsetCanonicalizationCount, 1); assert.equal(trusted.reviewSchemaAudit.missingConflictsArrayFilled, 1); assert.equal(trusted.reviewSchemaAudit.normalizations[0].kind, 'missing-conflicts-array-normalized');
});

test('challenge hold blocks with no details call; a fabricated inactive reference is rejected as schema error', async () => {
  const h = makeHarness({ triage: () => ok(T_PASS), challenge: () => ok({ version: 3, verdict: 'hold', riskCode: 'inactive_rule_conflict', withRuleId: 'rule_inactive_1' }), details: () => { throw new Error('hold must not call details'); } });
  const inactive = [{ ruleId: 'rule_candidate', confirmedText: '这是候选规则自身，不应进入风险上下文。', activationState: 'pending_review' }, { ruleId: 'rule_inactive_1', confirmedText: INACTIVE_TEXT, activationState: 'passed_staged' }];
  const result = await review(h.provider, makeInput(), { trustedRiskContext: risk(inactive) });
  assert.deepEqual(h.stages(), ['triage', 'challenge']); assert.equal(result.status, 'held'); assert.equal(result.pass, false); assert.equal(result.candidatePass, false); assert.equal(result.verdict, null); assert.equal(result.summary, null);
  assert.deepEqual(result.hold, { kind: 'challenge_hold', verdict: 'hold', riskCode: 'inactive_rule_conflict', withRuleId: 'rule_inactive_1' }); assert.equal(result.triageVerdict, 'pass'); assert.equal(result.challengeVerdict, 'hold'); assert.equal(result.detailsVerdict, null); assert.equal(result.stopReason, 'challenge-hold'); assert.equal(result.calls, 2);
  assert.equal(h.calls[1].options.user.includes('这是候选规则自身'), false); assert.equal(h.calls[1].options.user.includes(INACTIVE_TEXT), true);
  assert.equal(h.provider.getLastRunMetadata().status, 'held'); assert.equal(h.provider.getLastRunMetadata().challengeVerdict, 'hold'); assert.equal(getRuleReviewV3TrustedAudit(result).status, 'held');
  const bad = makeHarness({ triage: () => ok(T_PASS), challenge: () => ok({ version: 3, verdict: 'hold', riskCode: 'inactive_rule_conflict', withRuleId: 'not_in_trusted_context' }), details: () => { throw new Error('must not call details'); } });
  const err = await expectError(review(bad.provider, makeInput(), { trustedRiskContext: risk([{ ruleId: 'rule_inactive_1', confirmedText: INACTIVE_TEXT, activationState: 'passed_staged' }]) }), RULE_REVIEW_CODES.SCHEMA);
  assert.equal(err.details.reason, 'unknown-inactive-rule'); assert.equal(err.details.stage, 'challenge'); assert.equal(bad.calls.length, 2); assert.equal(bad.calls.some((c) => c.options.system === RULE_REVIEW_V3_PROMPTS.details), false);
  assert.equal(err.metadata.status, 'error'); assert.equal(err.metadata.verdict, null); assert.equal(err.metadata.calls, 2); assert.equal(err.metadata.errorReason, 'unknown-inactive-rule'); assert.equal(err.metadata.stageReceipts.length, 2); assert.equal(err.metadata.stageReceipts[1].status, 'error'); assert.equal(err.metadata.stageReceipts[1].errorReason, 'unknown-inactive-rule');
  assert.equal(Object.hasOwn(err, 'result'), false); assert.equal(JSON.stringify(err.metadata).includes('not_in_trusted_context'), false, 'fabricated id is not echoed in metadata');
});

test('triage clarify followed by details conflict returns structured nonpass after two calls; challenge nonpass uses details as the third call', async () => {
  const text = '所有报告应在周一前提交。';
  const detailsConflict = { version: 1, verdict: 'conflict', summary: '与现有周一提交规则时限冲突。', ambiguities: [], conflicts: [{ withRuleId: 'mr_b', aspect: 'time', explanation: '候选文与 mr_b 对报告提交截止时间给出不同要求。', snippet: '所有报告应在周一前提交。' }] };
  const h = makeHarness({ triage: () => ok(T_CLARIFY), details: () => ok(detailsConflict) });
  const r1 = await review(h.provider, makeInput(text));
  assert.deepEqual(h.stages(), ['triage', 'details']); assert.equal(r1.status, 'nonpass'); assert.equal(r1.verdict, 'conflict'); assert.equal(r1.pass, false); assert.equal(r1.triageVerdict, 'clarify'); assert.equal(r1.detailsVerdict, 'conflict'); assert.equal(r1.conflicts.length, 1); assert.deepEqual(r1.conflicts[0], detailsConflict.conflicts[0]); assert.equal(r1.reviewSchemaAudit.missingConflictsArrayFilled, 0); assert.equal(r1.calls, 2);
  const h2 = makeHarness({ triage: () => ok(T_PASS), challenge: () => ok(C_CLARIFY), details: () => ok(detailsConflict) });
  const r2 = await review(h2.provider, makeInput(text));
  assert.deepEqual(h2.stages(), ['triage', 'challenge', 'details']); assert.equal(r2.status, 'nonpass'); assert.equal(r2.verdict, 'conflict'); assert.equal(r2.pass, false); assert.equal(r2.stopReason, 'challenge-nonpass-details'); assert.equal(r2.triageVerdict, 'pass'); assert.equal(r2.challengeVerdict, 'clarify'); assert.equal(r2.detailsVerdict, 'conflict'); assert.equal(r2.conflicts[0].withRuleId, 'mr_b'); assert.equal(r2.calls, 3); assert.equal(r2.stageReceipts.length, 3); assert.equal(r2.usageComplete, true); assert.equal(r2.totalUsage.totalTokens, 54);
  const h3 = makeHarness({ triage: () => ok(T_PASS), challenge: () => ok(C_CONFLICT), details: () => ok(detailsConflict) });
  const r3 = await review(h3.provider, makeInput(text)); assert.deepEqual(h3.stages(), ['triage', 'challenge', 'details']); assert.equal(r3.status, 'nonpass'); assert.equal(r3.challengeVerdict, 'conflict'); assert.equal(r3.verdict, 'conflict'); assert.equal(r3.calls, 3);
});

test('stage disagreement, invalid JSON, and run-on truncation never emit a pass or retry', async () => {
  const detailsPass = { version: 1, verdict: 'pass', summary: 'disagrees with earlier nonpass', ambiguities: [], conflicts: [] };
  const h = makeHarness({ triage: () => ok(T_PASS), challenge: () => ok(C_CLARIFY), details: () => ok(detailsPass) });
  const err = await expectError(review(h.provider, makeInput()), RULE_REVIEW_CODES.SCHEMA);
  assert.equal(err.details.reason, 'stage-disagreement'); assert.equal(err.details.stage, 'details'); assert.equal(h.calls.length, 3); assert.equal(err.metadata.status, 'error'); assert.equal(err.metadata.verdict, null); assert.equal(err.metadata.calls, 3); assert.equal(err.metadata.triageVerdict, 'pass'); assert.equal(err.metadata.challengeVerdict, 'clarify'); assert.equal(err.metadata.detailsVerdict, 'pass'); assert.equal(err.metadata.stageReceipts.length, 3); assert.equal(err.metadata.stageReceipts[2].status, 'ok'); assert.equal(err.metadata.stageReceipts[2].verdict, 'pass'); assert.equal(Object.hasOwn(err.metadata, 'result'), false); assert.equal(JSON.stringify(err.metadata).includes('disagrees with earlier nonpass'), false);
  const h2 = makeHarness({ triage: () => ok(T_CLARIFY), details: () => ok(detailsPass) });
  const err2 = await expectError(review(h2.provider, makeInput()), RULE_REVIEW_CODES.SCHEMA);
  assert.equal(err2.details.reason, 'stage-disagreement'); assert.equal(err2.metadata.triageVerdict, 'clarify'); assert.equal(err2.metadata.detailsVerdict, 'pass'); assert.equal(err2.metadata.verdict, null); assert.equal(h2.calls.length, 2);
  const h3 = makeHarness({ triage: () => ok('this is not json'), details: () => { throw new Error('must not continue'); } });
  const err3 = await expectError(review(h3.provider, makeInput()), RULE_REVIEW_CODES.BAD_JSON);
  assert.equal(h3.calls.length, 1); assert.equal(err3.metadata.status, 'error'); assert.equal(err3.metadata.verdict, null); assert.equal(err3.metadata.calls, 1); assert.equal(err3.metadata.stageReceipts.length, 1); assert.equal(err3.metadata.stageReceipts[0].status, 'error'); assert.equal(err3.metadata.stageReceipts[0].errorCode, RULE_REVIEW_CODES.BAD_JSON);
  const h4 = makeHarness({ triage: () => ok(T_PASS, { finish: { kind: 'maxTokens' } }), challenge: () => { throw new Error('truncated triage must not continue'); }, details: () => { throw new Error('truncated triage must not continue'); } });
  const err4 = await expectError(review(h4.provider, makeInput()), RULE_REVIEW_CODES.TRUNCATED);
  assert.equal(h4.calls.length, 1); assert.equal(err4.details.reason, 'output-truncated'); assert.equal(err4.details.stage, 'triage'); assert.equal(err4.details.finishKind, 'maxtokens'); assert.equal(err4.details.maxTokens, 4096); assert.equal(err4.metadata.status, 'error'); assert.equal(err4.metadata.verdict, null); assert.equal(err4.metadata.calls, 1); assert.equal(err4.metadata.stageReceipts.length, 1); const receipt = err4.metadata.stageReceipts[0]; assert.equal(receipt.status, 'error'); assert.equal(receipt.errorCode, RULE_REVIEW_CODES.TRUNCATED); assert.equal(receipt.finishKind, 'maxtokens'); assert.deepEqual(receipt.finish, { kind: 'maxTokens' }); assert.equal(receipt.usage.inputTokens, 11); assert.ok(receipt.latencyMs !== null);
  assert.equal(h4.provider.getLastRunMetadata().verdict, null);
});

test('host-thrown length finish is classified as truncated with safe observation and usage', async () => {
  const hostError = Object.assign(new Error('host stream ended finish=maxTokens'), { finish: 'length', usage: RAW_USAGE, provider: 'diag-provider', model: 'diag-model', channel: 'host' });
  const h = makeHarness({ triage: async () => hostError });
  const err = await expectError(review(h.provider, makeInput()), RULE_REVIEW_CODES.TRUNCATED);
  assert.equal(h.calls.length, 1); assert.equal(err.details.reason, 'output-truncated'); assert.equal(err.details.finishKind, 'length'); assert.equal(err.details.stage, 'triage');
  const meta = err.metadata; assert.equal(meta.status, 'error'); assert.equal(meta.verdict, null); assert.equal(meta.calls, 1); assert.equal(meta.errorCode, RULE_REVIEW_CODES.TRUNCATED); assert.equal(meta.totalUsage.inputTokens, 11); assert.equal(meta.totalUsage.outputTokens, 7); assert.equal(meta.totalUsage.totalTokens, 18); assert.equal(meta.usageComplete, true);
  const receipt = meta.stageReceipts[0]; assert.equal(receipt.status, 'error'); assert.equal(receipt.finish, 'length'); assert.equal(receipt.finishKind, 'length'); assert.equal(receipt.usage.totalTokens, 18); assert.equal(receipt.provider, 'diag-provider'); assert.equal(receipt.textChars, null); assert.ok(receipt.latencyMs >= 0);
  assert.equal(JSON.stringify(meta).includes('host stream ended'), false);
});

test('oversized trusted inactive context fails closed before challenge without truncation', async () => {
  const large = '长'.repeat(7000);
  const h = makeHarness({ triage: () => ok(T_PASS), challenge: () => { throw new Error('oversized context must not be truncated or sent'); }, details: () => { throw new Error('must not continue'); } });
  const inactive = [1, 2, 3, 4].map((n) => ({ ruleId: 'rule_large_' + n, confirmedText: String(n) + large, activationState: 'passed_staged' }));
  const err = await expectError(review(h.provider, makeInput(), { trustedRiskContext: risk(inactive) }), RULE_REVIEW_CODES.INPUT_TOO_LARGE);
  assert.equal(err.details.reason, 'inactive-risk-context-too-large'); assert.equal(err.details.stage, 'challenge'); assert.equal(err.details.maxInputChars, RULE_REVIEW_DEFAULTS.maxInputChars);
  assert.deepEqual(h.stages(), ['triage']); assert.equal(h.calls.length, 1); assert.equal(err.metadata.status, 'error'); assert.equal(err.metadata.verdict, null); assert.equal(err.metadata.calls, 1); assert.equal(err.metadata.inactiveRuleCount, 4); assert.equal(err.metadata.triageVerdict, 'pass'); assert.equal(err.metadata.stageReceipts.length, 1); assert.equal(err.metadata.stageReceipts[0].status, 'ok');
  assert.equal(JSON.stringify(err.metadata).includes(large), false);
});

test('total time budget bounds stage timeout and is reported without a pass', async () => {
  const h = makeHarness({ triage: () => new Promise(() => {}) }, { timeoutMs: 5000, totalTimeoutMs: 30 });
  const started = Date.now();
  const err = await expectError(review(h.provider, makeInput()), RULE_REVIEW_CODES.TIMEOUT);
  assert.ok(Date.now() - started < 2000); assert.equal(err.details.reason, 'total-budget-timeout'); assert.equal(err.details.stage, 'triage'); assert.ok(err.details.timeoutMs <= 30 && err.details.timeoutMs > 0);
  assert.equal(h.calls.length, 1); assert.equal(err.metadata.status, 'error'); assert.equal(err.metadata.verdict, null); assert.equal(err.metadata.calls, 1); assert.equal(err.metadata.errorReason, 'total-budget-timeout'); const receipt = err.metadata.stageReceipts[0]; assert.equal(receipt.status, 'error'); assert.equal(receipt.errorCode, RULE_REVIEW_CODES.TIMEOUT); assert.equal(receipt.errorReason, 'total-budget-timeout'); assert.equal(receipt.usage, null); assert.equal(receipt.finish, null); assert.ok(receipt.latencyMs >= 0);
});

test('pre-aborted and in-flight external abort return ABORTED, never pass, and make no extra stage calls', async () => {
  const h = makeHarness({ triage: () => { throw new Error('already aborted must not call host'); } });
  const pre = new AbortController(); pre.abort();
  const err = await expectError(review(h.provider, makeInput(), { signal: pre.signal }), RULE_REVIEW_CODES.ABORTED);
  assert.equal(h.calls.length, 0); assert.equal(err.details.reason, 'aborted'); assert.equal(err.metadata.status, 'error'); assert.equal(err.metadata.verdict, null); assert.equal(err.metadata.calls, 0); assert.equal(err.metadata.stageReceipts.length, 1); assert.equal(err.metadata.stageReceipts[0].status, 'error'); assert.equal(err.metadata.stageReceipts[0].errorCode, RULE_REVIEW_CODES.ABORTED);
  const h2 = makeHarness({ triage: () => new Promise(() => {}) }, { timeoutMs: 5000, totalTimeoutMs: 60000 });
  const live = new AbortController(); const timer = setTimeout(() => live.abort(), 15);
  try {
    const err2 = await expectError(review(h2.provider, makeInput(), { signal: live.signal }), RULE_REVIEW_CODES.ABORTED);
    assert.equal(h2.calls.length, 1); assert.equal(err2.details.reason, 'aborted'); assert.equal(err2.details.stage, 'triage'); assert.equal(err2.metadata.status, 'error'); assert.equal(err2.metadata.verdict, null); assert.equal(err2.metadata.calls, 1); assert.equal(err2.metadata.stageReceipts[0].status, 'error'); assert.equal(err2.metadata.stageReceipts[0].errorCode, RULE_REVIEW_CODES.ABORTED);
  } finally { clearTimeout(timer); }
});

test('onMetadata callback isolation and failure do not alter a valid pass result; metadata is cloned on read', async () => {
  let seen = 0; const h = makeHarness({ triage: () => ok(T_PASS), challenge: () => ok(C_PASS) }, { onMetadata: async (meta) => { seen += 1; meta.status = 'tampered'; throw new Error('observer failed'); } });
  const result = await review(h.provider, makeInput());
  assert.equal(seen, 1); assert.equal(result.status, 'passed_candidate'); assert.equal(result.verdict, 'pass'); assert.equal(result.onMetadataError, true); assert.equal(h.calls.length, 2);
  const first = h.provider.getLastRunMetadata(); assert.equal(first.status, 'passed_candidate'); assert.equal(first.onMetadataError, true); first.stageReceipts.length = 0; first.status = 'mutated';
  const second = h.provider.getLastRunMetadata(); assert.equal(second.status, 'passed_candidate'); assert.equal(second.stageReceipts.length, 2);
  const trusted = getRuleReviewV3TrustedAudit(result); trusted.stageReceipts.length = 0; trusted.status = 'mutated'; const again = getRuleReviewV3TrustedAudit(result); assert.equal(again.status, 'passed_candidate'); assert.equal(again.stageReceipts.length, 2); assert.equal(again.onMetadataError, undefined);
});

test('sequential calls on one v3 provider isolate verdicts and receipts: candidate pass then deterministic hold', async () => {
  const published = [];
  const h = makeHarness({ triage: () => ok(T_PASS), challenge: () => ok(C_PASS) }, { onMetadata: async (meta) => { published.push(meta); } });
  const first = await review(h.provider, makeInput());
  assert.equal(first.status, 'passed_candidate'); assert.equal(first.triageVerdict, 'pass'); assert.equal(first.challengeVerdict, 'pass'); assert.equal(first.detailsVerdict, null);
  assert.equal(first.calls, 2); assert.equal(first.stageReceipts.length, 2); assert.equal(first.totalUsage.totalTokens, 36); assert.equal(first.usageComplete, true);

  const held = await review(h.provider, makeInput('这次回答请用表格列出三个方案。'));
  assert.equal(h.calls.length, 2, 'guard hold adds zero host calls');
  assert.equal(held.status, 'held'); assert.equal(held.pass, false); assert.equal(held.candidatePass, false); assert.equal(held.verdict, null);
  assert.equal(held.triageVerdict, null); assert.equal(held.challengeVerdict, null); assert.equal(held.detailsVerdict, null);
  assert.equal(held.calls, 0); assert.deepEqual(held.stageReceipts, []); assert.equal(held.totalUsage, null); assert.equal(held.usage, null); assert.equal(held.usageComplete, false);
  assert.equal(held.channel, null); assert.equal(held.provider, null); assert.equal(held.model, null); assert.equal(held.finish, null);
  assert.equal(held.ruleId, 'rule_candidate'); assert.equal(held.versionId, 'version_candidate_1'); assert.equal(held.reviewId, 'review_candidate_1');
  assert.equal(held.hold.kind, 'deterministic_permanence_hold'); assert.equal(held.stopReason, 'deterministic-permanence-hold'); assert.notEqual(held.invocationId, first.invocationId);

  const meta = h.provider.getLastRunMetadata();
  assert.equal(meta.invocationId, held.invocationId); assert.equal(meta.status, 'held'); assert.equal(meta.verdict, null);
  assert.equal(meta.triageVerdict, null); assert.equal(meta.challengeVerdict, null); assert.equal(meta.detailsVerdict, null);
  assert.equal(meta.calls, 0); assert.deepEqual(meta.stageReceipts, []); assert.equal(meta.totalUsage, null); assert.equal(meta.usageComplete, false);
  assert.equal(meta.channel, null); assert.equal(meta.provider, null); assert.equal(meta.model, null); assert.equal(meta.hold.kind, 'deterministic_permanence_hold');
  const trustedHeld = getRuleReviewV3TrustedAudit(held);
  assert.equal(trustedHeld.status, 'held'); assert.equal(trustedHeld.invocationId, held.invocationId); assert.deepEqual(trustedHeld.stageReceipts, []);

  assert.equal(published.length, 2); assert.equal(published[0].status, 'passed_candidate'); assert.deepEqual(published[0].stageReceipts.map((r) => r.stage), ['triage', 'challenge']);
  assert.equal(published[1].invocationId, held.invocationId); assert.equal(published[1].status, 'held'); assert.equal(published[1].triageVerdict, null); assert.equal(published[1].challengeVerdict, null); assert.equal(published[1].detailsVerdict, null); assert.deepEqual(published[1].stageReceipts, []); assert.equal(published[1].calls, 0);

  // The earlier result and its trusted receipt are not rewritten by the later call.
  assert.equal(first.triageVerdict, 'pass'); assert.equal(first.challengeVerdict, 'pass'); assert.equal(first.detailsVerdict, null); assert.equal(first.stageReceipts.length, 2);
  const trustedFirst = getRuleReviewV3TrustedAudit(first); assert.equal(trustedFirst.status, 'passed_candidate'); assert.equal(trustedFirst.invocationId, first.invocationId); assert.equal(trustedFirst.stageReceipts.length, 2);
});

test('sequential calls on one v3 provider do not leak stale challenge or details verdicts across T-nonpass, T-pass-C-pass, and details paths', async () => {
  const text = '所有报告必须尽快提交。';
  assert.equal(checkRulePermanence(text).eligible, true);
  const detailsClarify = { version: 1, verdict: 'clarify', summary: '需澄清“尽快”的时限。', ambiguities: [{ snippet: '尽快', start: 6, end: 8, issue: 'time', interpretations: [{ understanding: '收到后立即提交', consequence: '报告可能提前完成。' }, { understanding: '一小时内提交', consequence: '一小时内的报告仍需等待。' }], question: '“尽快”指多久？', options: [{ label: '立即', text: '收到后立即提交。' }, { label: '一小时', text: '一小时内提交。' }] }], conflicts: [] };
  const answers = [T_PASS, T_CLARIFY, T_PASS]; let triageCalls = 0;
  const h = makeHarness({ triage: () => ok(answers[triageCalls++]), challenge: () => ok(C_PASS), details: () => ok(detailsClarify) });

  const first = await review(h.provider, makeInput(text));
  assert.equal(first.status, 'passed_candidate'); assert.equal(first.calls, 2); assert.deepEqual(first.stageReceipts.map((r) => r.stage), ['triage', 'challenge']);
  assert.equal(first.triageVerdict, 'pass'); assert.equal(first.challengeVerdict, 'pass'); assert.equal(first.detailsVerdict, null); assert.equal(first.totalUsage.totalTokens, 36);

  const second = await review(h.provider, makeInput(text));
  assert.equal(second.status, 'nonpass'); assert.equal(second.verdict, 'clarify'); assert.equal(second.pass, false); assert.equal(second.stopReason, 'triage-nonpass-details');
  assert.equal(second.calls, 2); assert.deepEqual(second.stageReceipts.map((r) => r.stage), ['triage', 'details']); assert.equal(second.stageReceipts.length, 2);
  assert.equal(second.triageVerdict, 'clarify'); assert.equal(second.challengeVerdict, null); assert.equal(second.detailsVerdict, 'clarify');
  assert.equal(second.summary, detailsClarify.summary); assert.equal(second.ambiguities.length, 1); assert.equal(second.totalUsage.totalTokens, 36); assert.equal(second.usageComplete, true);
  assert.notEqual(second.invocationId, first.invocationId); assert.equal(h.calls.length, 4);
  const metaSecond = h.provider.getLastRunMetadata();
  assert.equal(metaSecond.invocationId, second.invocationId); assert.equal(metaSecond.status, 'nonpass'); assert.equal(metaSecond.verdict, 'clarify');
  assert.equal(metaSecond.triageVerdict, 'clarify'); assert.equal(metaSecond.challengeVerdict, null); assert.equal(metaSecond.detailsVerdict, 'clarify');
  assert.equal(metaSecond.calls, 2); assert.deepEqual(metaSecond.stageReceipts.map((r) => r.stage), ['triage', 'details']); assert.equal(metaSecond.totalUsage.totalTokens, 36);

  const third = await review(h.provider, makeInput(text));
  assert.equal(third.status, 'passed_candidate'); assert.equal(third.verdict, 'pass'); assert.equal(third.calls, 2); assert.deepEqual(third.stageReceipts.map((r) => r.stage), ['triage', 'challenge']);
  assert.equal(third.triageVerdict, 'pass'); assert.equal(third.challengeVerdict, 'pass'); assert.equal(third.detailsVerdict, null, 'a previous details clarify must not leak into this pass');
  assert.equal(third.ambiguities.length, 0); assert.equal(third.totalUsage.totalTokens, 36); assert.equal(third.usageComplete, true);
  assert.equal(h.calls.length, 6); assert.deepEqual(h.stages(), ['triage', 'challenge', 'triage', 'details', 'triage', 'challenge']);
  const metaThird = h.provider.getLastRunMetadata();
  assert.equal(metaThird.invocationId, third.invocationId); assert.equal(metaThird.status, 'passed_candidate'); assert.equal(metaThird.triageVerdict, 'pass'); assert.equal(metaThird.challengeVerdict, 'pass'); assert.equal(metaThird.detailsVerdict, null); assert.equal(metaThird.calls, 2); assert.deepEqual(metaThird.stageReceipts.map((r) => r.stage), ['triage', 'challenge']); assert.equal(metaThird.totalUsage.totalTokens, 36);

  assert.equal(first.triageVerdict, 'pass'); assert.equal(first.challengeVerdict, 'pass'); assert.equal(first.detailsVerdict, null); assert.equal(first.totalUsage.totalTokens, 36);
  assert.equal(new Set([first.invocationId, second.invocationId, third.invocationId]).size, 3);
  assert.equal(getRuleReviewV3TrustedAudit(third).invocationId, third.invocationId); assert.deepEqual(getRuleReviewV3TrustedAudit(third).stageReceipts.map((r) => r.stage), ['triage', 'challenge']);
});

test('concurrent calls on one v3 provider isolate abort signals, verdicts, receipts, usage, and metadata', async () => {
  const textA = RULE_TEXT; const textB = '所有报告必须尽快提交。';
  assert.equal(checkRulePermanence(textA).eligible, true); assert.equal(checkRulePermanence(textB).eligible, true);
  const detailsB = { version: 1, verdict: 'clarify', summary: '需澄清“尽快”的时限。', ambiguities: [{ snippet: '尽快', start: 6, end: 8, issue: 'time', interpretations: [{ understanding: '收到后立即提交', consequence: '报告可能提前完成。' }, { understanding: '一小时内提交', consequence: '一小时内的报告仍需等待。' }], question: '“尽快”指多久？', options: [{ label: '立即', text: '收到后立即提交。' }, { label: '一小时', text: '一小时内提交。' }] }], conflicts: [] };
  const pending = new Map(); const calls = []; const published = [];
  const deferred = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };
  const stageOf = (system) => Object.keys(RULE_REVIEW_V3_PROMPTS).find((key) => RULE_REVIEW_V3_PROMPTS[key] === system);
  const hostChat = async (ctx, options) => {
    const stage = stageOf(options.system);
    const which = options.user.includes(textA) ? 'A' : (options.user.includes(textB) ? 'B' : null);
    assert.ok(stage && which, 'unexpected stage or rule text');
    calls.push({ which, stage, options, signal: options.signal });
    const gate = deferred(); pending.set(which + ':' + stage, gate);
    return await gate.promise;
  };
  let t = 500000; const tick = () => { t += 5; return t; };
  const provider = createRuleReviewV3Provider({ enabled: true, ctx: { trustedHostMarker: true }, hostChat, clock: tick, route: { provider: 'diag-provider', model: 'diag-model' }, timeoutMs: 2000, totalTimeoutMs: 5000, onMetadata: async (meta) => { published.push(meta); } });
  const withUsage = (payload, input, output, total) => ok(payload, { usage: { prompt_tokens: input, completion_tokens: output, total_tokens: total } });
  const waitFor = async (key) => { for (let i = 0; i < 1000; i += 1) { if (pending.has(key)) return pending.get(key); await new Promise((resolve) => setImmediate(resolve)); } throw new Error('timed out waiting for host call ' + key); };
  const withDeadline = (promise, ms, label) => new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error(label)), ms); promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); }); });
  const ctrlA = new AbortController(); const ctrlB = new AbortController();
  const pA = review(provider, makeInput(textA), { signal: ctrlA.signal, ruleId: 'rule_A', versionId: 'version_A', reviewId: 'review_A' });
  const pB = review(provider, makeInput(textB), { signal: ctrlB.signal, ruleId: 'rule_B', versionId: 'version_B', reviewId: 'review_B' });
  const settledA = pA.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }));
  const settledB = pB.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }));
  let resolvedB = false;
  try {
    await waitFor('A:triage'); await waitFor('B:triage');
    pending.get('A:triage').resolve(withUsage(T_PASS, 11, 7, 18));
    await waitFor('A:challenge');
    pending.get('B:triage').resolve(withUsage(T_CLARIFY, 23, 8, 31));
    await waitFor('B:details');
    const callFor = (which, stage) => calls.find((call) => call.which === which && call.stage === stage);
    const aTriage = callFor('A', 'triage'); const bTriage = callFor('B', 'triage'); const aChallenge = callFor('A', 'challenge'); const bDetails = callFor('B', 'details');
    assert.ok(aTriage && bTriage && aChallenge && bDetails);
    assert.equal(new Set([aTriage.signal, bTriage.signal, aChallenge.signal, bDetails.signal]).size, 4, 'every host stage gets its own controller');
    assert.equal(ctrlA.signal.aborted, false); assert.equal(ctrlB.signal.aborted, false); assert.equal(bDetails.signal.aborted, false);

    ctrlA.abort();
    const aOutcome = await withDeadline(settledA, 800, 'A in-flight challenge was not rejected by A own abort signal (signal crossover)');
    assert.equal(aOutcome.ok, false);
    const errA = aOutcome.error;
    assert.ok(errA instanceof RuleReviewError); assert.equal(errA.code, RULE_REVIEW_CODES.ABORTED); assert.equal(errA.details.reason, 'aborted'); assert.equal(errA.details.stage, 'challenge');
    assert.equal(aChallenge.signal.aborted, true, 'A challenge received A external abort');
    assert.equal(bDetails.signal.aborted, false, 'A abort must not cancel B in-flight details'); assert.equal(bTriage.signal.aborted, false); assert.equal(ctrlB.signal.aborted, false);

    const metaA = errA.metadata;
    assert.equal(metaA.kind, 'rule-review-v3-call'); assert.equal(metaA.status, 'error'); assert.equal(metaA.errorCode, RULE_REVIEW_CODES.ABORTED); assert.equal(metaA.errorReason, 'aborted'); assert.equal(metaA.verdict, null);
    assert.equal(metaA.ruleId, 'rule_A'); assert.equal(metaA.versionId, 'version_A'); assert.equal(metaA.reviewId, 'review_A');
    assert.equal(metaA.triageVerdict, 'pass'); assert.equal(metaA.challengeVerdict, null); assert.equal(metaA.detailsVerdict, null);
    assert.equal(metaA.calls, 2); assert.deepEqual(metaA.stageReceipts.map((r) => r.stage), ['triage', 'challenge']);
    assert.equal(metaA.stageReceipts[0].status, 'ok'); assert.equal(metaA.stageReceipts[0].usage.totalTokens, 18);
    assert.equal(metaA.stageReceipts[1].status, 'error'); assert.equal(metaA.stageReceipts[1].errorCode, RULE_REVIEW_CODES.ABORTED); assert.equal(metaA.stageReceipts[1].usage, null);
    assert.equal(metaA.usageComplete, false); assert.equal(metaA.totalUsage.totalTokens, null, 'incomplete usage is not reported as a complete total');

    pending.get('B:details').resolve(withUsage(detailsB, 29, 9, 38)); resolvedB = true;
    const bOutcome = await withDeadline(settledB, 1000, 'B did not complete after its details response');
    assert.equal(bOutcome.ok, true, String(bOutcome.error));
    const resB = bOutcome.value;
    assert.equal(resB.status, 'nonpass'); assert.equal(resB.verdict, 'clarify'); assert.equal(resB.pass, false); assert.equal(resB.candidatePass, false); assert.equal(resB.stopReason, 'triage-nonpass-details');
    assert.equal(resB.ruleId, 'rule_B'); assert.equal(resB.versionId, 'version_B'); assert.equal(resB.reviewId, 'review_B');
    assert.equal(resB.triageVerdict, 'clarify'); assert.equal(resB.challengeVerdict, null); assert.equal(resB.detailsVerdict, 'clarify');
    assert.equal(resB.calls, 2); assert.deepEqual(resB.stageReceipts.map((r) => r.stage), ['triage', 'details']);
    assert.equal(resB.stageReceipts[0].usage.inputTokens, 23); assert.equal(resB.stageReceipts[0].usage.outputTokens, 8); assert.equal(resB.stageReceipts[0].usage.totalTokens, 31);
    assert.equal(resB.stageReceipts[1].usage.inputTokens, 29); assert.equal(resB.stageReceipts[1].usage.outputTokens, 9); assert.equal(resB.stageReceipts[1].usage.totalTokens, 38);
    assert.equal(resB.usageComplete, true); assert.equal(resB.totalUsage.inputTokens, 52); assert.equal(resB.totalUsage.outputTokens, 17); assert.equal(resB.totalUsage.totalTokens, 69); assert.equal(resB.usage.totalTokens, 69);
    assert.equal(resB.summary, detailsB.summary); assert.equal(resB.ambiguities.length, 1);
    assert.equal(resB.invocationId === metaA.invocationId, false);
    const trustedB = getRuleReviewV3TrustedAudit(resB); assert.equal(trustedB.status, 'nonpass'); assert.equal(trustedB.invocationId, resB.invocationId); assert.deepEqual(trustedB.stageReceipts.map((r) => r.stage), ['triage', 'details']);

    // lastMetadata is explicitly latest-completed only; it is not a per-call store.
    const metaB = provider.getLastRunMetadata(); assert.equal(metaB.invocationId, resB.invocationId); assert.equal(metaB.status, 'nonpass'); assert.equal(metaB.verdict, 'clarify'); assert.equal(metaB.ruleId, 'rule_B'); assert.equal(metaB.triageVerdict, 'clarify'); assert.equal(metaB.challengeVerdict, null); assert.equal(metaB.detailsVerdict, 'clarify'); assert.equal(metaB.calls, 2); assert.deepEqual(metaB.stageReceipts.map((r) => r.stage), ['triage', 'details']); assert.equal(metaB.totalUsage.inputTokens, 52); assert.equal(metaB.totalUsage.outputTokens, 17); assert.equal(metaB.totalUsage.totalTokens, 69); assert.equal(metaB.usageComplete, true);

    assert.equal(published.length, 2);
    const pubA = published.find((meta) => meta.invocationId === metaA.invocationId); const pubB = published.find((meta) => meta.invocationId === resB.invocationId);
    assert.ok(pubA && pubB); assert.notEqual(pubA.invocationId, pubB.invocationId);
    assert.equal(pubA.status, 'error'); assert.equal(pubA.ruleId, 'rule_A'); assert.equal(pubA.triageVerdict, 'pass'); assert.equal(pubA.challengeVerdict, null); assert.equal(pubA.detailsVerdict, null); assert.equal(pubA.calls, 2); assert.deepEqual(pubA.stageReceipts.map((r) => r.stage), ['triage', 'challenge']); assert.equal(pubA.totalUsage.totalTokens, null); assert.equal(pubA.usageComplete, false);
    assert.equal(pubB.status, 'nonpass'); assert.equal(pubB.ruleId, 'rule_B'); assert.equal(pubB.triageVerdict, 'clarify'); assert.equal(pubB.challengeVerdict, null); assert.equal(pubB.detailsVerdict, 'clarify'); assert.equal(pubB.calls, 2); assert.deepEqual(pubB.stageReceipts.map((r) => r.stage), ['triage', 'details']); assert.equal(pubB.totalUsage.totalTokens, 69); assert.equal(pubB.usageComplete, true);
  } finally {
    if (!resolvedB) { ctrlB.abort(); const gate = pending.get('B:details'); if (gate) gate.resolve(withUsage(detailsB, 29, 9, 38)); }
    ctrlA.abort();
  }
});
