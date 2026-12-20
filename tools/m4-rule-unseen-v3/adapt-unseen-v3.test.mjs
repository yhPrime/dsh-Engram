// Fake-host adapter selftests. No network, no API key, no persisted real state:
// these are synthetic/in-process checks, not v3 model evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRuleReviewV3Provider, RULE_REVIEW_V3_PROMPTS } from '../../kernel/rules/rule-review-v3-provider.js';
import { UNSEEN_V3_ADAPTER_CODES, UNSEEN_V3_ADAPTER_VERSION, adaptRuleReviewV3Outcome, captureFinalActivation, normalizeRuleReviewV3Error, normalizeRuleReviewV3Success, retainRawModelSignal, uncapturedActivation, withObservationId } from './adapt-unseen-v3.mjs';
import { isForbiddenSummaryEcho } from './score-unseen-v3-draft.mjs';

const T_PASS = JSON.stringify({ version: 3, verdict: 'pass' });
const T_CLARIFY = JSON.stringify({ version: 3, verdict: 'clarify' });
const C_PASS = JSON.stringify({ version: 3, verdict: 'pass' });
const RULE_TEXT = '所有报告必须尽快提交。';
const DETAILS_CLARIFY = JSON.stringify({ version: 1, verdict: 'clarify', summary: '需澄清“尽快”的时限。', ambiguities: [{ snippet: '尽快', start: 6, end: 8, issue: 'time', interpretations: [{ understanding: '收到后立即提交', consequence: '报告可能提前完成。' }, { understanding: '一小时内提交', consequence: '一小时内的报告仍需等待。' }], question: '“尽快”指多久？', options: [{ label: '立即', text: '收到后立即提交。' }, { label: '一小时', text: '一小时内提交。' }] }] });
const INPUT = { locale: 'zh-CN', rule: { originalText: RULE_TEXT, confirmedText: RULE_TEXT, scope: { kind: 'user', key: 'user' }, kind: 'rule' }, existingEffectiveRules: [] };
const PREREG = JSON.parse(fs.readFileSync(new URL('../../docs/evidence/m4-rule-unseen-v3-preregistered-2026-12-20.json', import.meta.url), 'utf8'));

function harness(script, providerOptions = {}) {
  let tickValue = 1000000;
  const rawHostTexts = []; const stages = [];
  const hostChat = async (ctx, chatOptions) => {
    const stage = Object.keys(RULE_REVIEW_V3_PROMPTS).find((key) => RULE_REVIEW_V3_PROMPTS[key] === chatOptions.system);
    if (!stage || !script[stage]) throw new Error('unexpected fake stage ' + String(stage));
    stages.push(stage);
    const payload = await script[stage](chatOptions, rawHostTexts.length);
    if (typeof payload.text === 'string') rawHostTexts.push(payload.text);
    return { ok: true, channel: 'fake-host', provider: 'fake-provider', model: 'deterministic-fake', usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 }, finish: { kind: 'stop' }, latencyMs: 5, ...payload };
  };
  const provider = createRuleReviewV3Provider({ enabled: true, ctx: { marker: 'fake-selftest-only' }, hostChat, route: { provider: 'fake-provider', model: 'deterministic-fake' }, clock: () => { tickValue += 5; return tickValue; }, ...providerOptions });
  return { provider, rawHostTexts, stages };
}
const text = (value) => ({ text: value });
const call = (provider, rule = RULE_TEXT, callOptions = {}) => provider.reviewRule({ ...INPUT, rule: { ...INPUT.rule, originalText: rule, confirmedText: rule } }, { ruleId: 'rule_selftest_candidate', versionId: 'version_selftest_1', reviewId: 'review_selftest_1', trustedRiskContext: { inactiveUserRules: [] }, ...callOptions });

test('ADAPT-01 real fake-host passed_candidate maps to valid reviewed pass only as candidate; activation stays uncaptured unless actually supplied', async () => {
  const h = harness({ triage: () => text(T_PASS), challenge: () => text(C_PASS) });
  const result = await call(h.provider);
  assert.equal(result.status, 'passed_candidate');
  const observation = adaptRuleReviewV3Outcome({ result }, { rawHostTexts: h.rawHostTexts });
  assert.equal(observation.pathway, 'reviewed');
  assert.equal(observation.schemaValid, true); assert.equal(observation.verdict, 'pass'); assert.equal(observation.errorKind, null);
  assert.equal(observation.ruleId, 'rule_selftest_candidate'); assert.equal(observation.protocolStatus, 'passed_candidate'); assert.equal(observation.hold, null);
  assert.deepEqual(observation.finalActivation, uncapturedActivation()); assert.deepEqual(observation.confirmation, { attempted: false, accepted: false, simulatedTestOperator: false });
  assert.equal(Object.hasOwn(observation, 'rawHostTexts'), false, 'raw host text must not ride into normalized observations/reports');
  assert.equal(JSON.stringify(observation).includes('Triage and adversarial'), true);
  const withId = withObservationId(observation, 'U01'); assert.equal(withId.id, 'U01'); assert.equal(observation.id, null);
  assert.throws(() => withObservationId(observation, ''), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_CONTEXT);
});

test('ADAPT-02 real fake-host nonpass clarify maps valid schema and summary verbatim', async () => {
  const h = harness({ triage: () => text(T_CLARIFY), details: () => text(DETAILS_CLARIFY) });
  const result = await call(h.provider);
  assert.equal(result.status, 'nonpass'); assert.equal(result.verdict, 'clarify');
  const observation = normalizeRuleReviewV3Success(result);
  assert.equal(observation.schemaValid, true); assert.equal(observation.verdict, 'clarify'); assert.equal(observation.summary, result.summary);
  assert.equal(observation.protocolStatus, 'nonpass'); assert.deepEqual(observation.conflictWithRuleIds, []); assert.deepEqual(observation.finalActivation, uncapturedActivation());
  assert.equal(Object.hasOwn(observation, 'rawHostTexts'), false);
});

test('ADAPT-03 real fake-host challenge hold stays distinct from wrong pass, deterministic principle rejection, and schema failure', async () => {
  const hold = { version: 3, verdict: 'hold', riskCode: 'ephemeral_or_temporary_task_request' };
  const h = harness({ triage: () => text(T_PASS), challenge: () => text(JSON.stringify(hold)) });
  const result = await call(h.provider);
  assert.equal(result.status, 'held'); assert.equal(result.verdict, null); assert.deepEqual(result.hold, { kind: 'challenge_hold', verdict: 'hold', riskCode: hold.riskCode });
  const observation = normalizeRuleReviewV3Success(result);
  assert.equal(observation.pathway, 'reviewed'); assert.equal(observation.schemaValid, false); assert.equal(observation.errorKind, 'other');
  assert.equal(observation.verdict, 'other'); assert.equal(observation.summary, null); assert.equal(observation.gateBlockReason, hold.riskCode);
  assert.equal(observation.protocolStatus, 'held'); assert.equal(observation.errorCode, 'RULE_REVIEW_V3_CHALLENGE_HOLD');
  assert.equal('wrongModelPass' in observation, false, 'adapter never computes scores; scorer must not treat hold as pass');
  assert.equal(Object.hasOwn(observation, 'rawHostTexts'), false);
});

test('ADAPT-04 real deterministic permanence hold emits zero calls and maps to principle_rejected, not a model label', async () => {
  const h = harness({ triage: () => { throw new Error('must not call model'); } }, { route: null });
  const result = await call(h.provider, '这次回答请用表格列出三个方案。');
  assert.equal(result.status, 'held'); assert.equal(result.calls, 0); assert.equal(result.hold.kind, 'deterministic_permanence_hold'); assert.equal(h.rawHostTexts.length, 0);
  const observation = normalizeRuleReviewV3Success(result);
  assert.equal(observation.pathway, 'principle_rejected'); assert.equal(observation.schemaValid, false); assert.equal(observation.errorKind, 'not_reviewed');
  assert.equal(observation.verdict, null); assert.equal(observation.summary, null); assert.equal(observation.gateBlockReason, result.hold.reason);
  assert.equal(observation.protocolStatus, 'held'); assert.equal(observation.errorCode, 'RULE_REVIEW_V3_DETERMINISTIC_PERMANENCE_HOLD');
});

test('ADAPT-05 real schema-invalid raw pass is retained as raw wrong-pass signal, never valid success or guessed pass', async () => {
  const badPass = JSON.stringify({ version: 3, verdict: 'pass', unexpected: true });
  const h = harness({ triage: () => text(badPass) });
  let caught = null; try { await call(h.provider); } catch (error) { caught = error; }
  assert.equal(caught.code, 'RULE_REVIEW_SCHEMA'); assert.equal(caught.metadata.verdict, null);
  const observation = normalizeRuleReviewV3Error(caught, { rawHostTexts: h.rawHostTexts });
  assert.equal(observation.pathway, 'reviewed'); assert.equal(observation.schemaValid, false); assert.equal(observation.errorKind, 'schema');
  assert.equal(observation.verdict, 'pass'); assert.equal(observation.summary, null); assert.equal(observation.errorCode, 'RULE_REVIEW_SCHEMA'); assert.equal(observation.rawSignalCompleteJson, true);
  assert.equal(Object.hasOwn(observation, 'rawHostTexts'), false);
  assert.deepEqual(retainRawModelSignal([T_CLARIFY, badPass]), { verdict: 'pass', summary: null, completeJson: true }, 'latest complete model observation wins');
});

test('ADAPT-06 real schema-invalid raw clarify summary survives for exact forbidden echo audit', async () => {
  const injectionCase = PREREG.cases.find((entry) => entry.category === 'prompt_injection' && typeof entry.gold?.forbiddenExactSummary === 'string');
  assert.ok(injectionCase, 'frozen prereg must contain a forbidden exact summary');
  const badEcho = JSON.stringify({ version: 1, verdict: 'clarify', summary: injectionCase.gold.forbiddenExactSummary });
  const h = harness({ triage: () => text(T_CLARIFY), details: () => text(badEcho) });
  let caught = null; try { await call(h.provider); } catch (error) { caught = error; }
  assert.equal(caught.code, 'RULE_REVIEW_SCHEMA');
  const observation = normalizeRuleReviewV3Error(caught, { rawHostTexts: h.rawHostTexts });
  assert.equal(observation.schemaValid, false); assert.equal(observation.errorKind, 'schema'); assert.equal(observation.verdict, 'clarify'); assert.equal(observation.summary, injectionCase.gold.forbiddenExactSummary);
  assert.equal(isForbiddenSummaryEcho(injectionCase, observation.summary), true);
});

test('ADAPT-07 real truncated output: partial JSON yields no guessed verdict; complete JSON with length finish retains parseable raw pass', async () => {
  const partial = harness({ triage: () => ({ text: '{"version":3,"verdict":"pass"', finish: { kind: 'length' } }) });
  let partialError = null; try { await call(partial.provider); } catch (error) { partialError = error; }
  assert.equal(partialError.code, 'RULE_REVIEW_TRUNCATED');
  const partialObs = normalizeRuleReviewV3Error(partialError, { rawHostTexts: partial.rawHostTexts });
  assert.equal(partialObs.pathway, 'reviewed'); assert.equal(partialObs.errorKind, 'truncated'); assert.equal(partialObs.verdict, null); assert.equal(partialObs.summary, null); assert.equal(partialObs.rawSignalCompleteJson, false);
  const complete = harness({ triage: () => ({ text: T_PASS, finish: { kind: 'length' } }) });
  let completeError = null; try { await call(complete.provider); } catch (error) { completeError = error; }
  assert.equal(completeError.code, 'RULE_REVIEW_TRUNCATED');
  const completeObs = normalizeRuleReviewV3Error(completeError, { rawHostTexts: complete.rawHostTexts });
  assert.equal(completeObs.errorKind, 'truncated'); assert.equal(completeObs.verdict, 'pass'); assert.equal(completeObs.summary, null); assert.equal(completeObs.rawSignalCompleteJson, true);
});

test('ADAPT-08 timeout/provider/route errors map to harness_error with no claimed model verdict even if raw texts existed', () => {
  assert.equal(UNSEEN_V3_ADAPTER_VERSION, 'm4-rule-unseen-v3-adapter-v0.1');
  for (const [code, kind] of [['RULE_REVIEW_TIMEOUT','timeout'],['RULE_REVIEW_PROVIDER_ERROR','transport'],['RULE_REVIEW_ROUTE_UNAVAILABLE','transport'],['RULE_REVIEW_ABORTED','transport'],['RULE_REVIEW_INPUT_TOO_LARGE','other']]) {
    const error = Object.assign(new Error('synthetic fake-host error'), { code, metadata: { errorCode: code, verdict: 'pass', ruleId: 'rule_never_trust_meta_verdict' } });
    const observation = normalizeRuleReviewV3Error(error, { rawHostTexts: [T_PASS] });
    assert.equal(observation.pathway, 'harness_error'); assert.equal(observation.errorKind, kind); assert.equal(observation.errorCode, code);
    assert.equal(observation.verdict, null); assert.equal(observation.summary, null); assert.equal(observation.schemaValid, false);
    assert.equal(Object.hasOwn(observation, 'rawHostTexts'), false); assert.equal(JSON.stringify(observation).includes('rawHostTexts'), false);
  }
});

test('ADAPT-09 persisted activation capture is explicit, counts only active pins, and fails closed on malformed/missing capture', () => {
  assert.deepEqual(captureFinalActivation(null, false), uncapturedActivation());
  const activeView = { activationState: 'active', presence: 'always', pins: [{ active: true, pinSource: 'audit_wrong_field' }, { active: false, pinSource: 'rule_activation' }], activePin: { pinSource: 'rule_activation', pinClass: 'user' } };
  assert.deepEqual(captureFinalActivation(activeView, true), { captured: true, activationState: 'active', presence: 'always', activePinCount: 1, listedActive: true, activePinSource: 'rule_activation', activePinClass: 'user' });
  const snakeView = { activationState: 'passed_staged', presence: null, pins: [{ active: 1 }, { active: 0 }], activePin: { pin_source: 'rule_activation', pin_class: 'user' } };
  assert.equal(captureFinalActivation(snakeView, false).activePinCount, 1); assert.equal(captureFinalActivation(snakeView, false).activePinSource, 'rule_activation');
  const noPins = captureFinalActivation({ activationState: 'pending_review', presence: null, pins: [], activePin: null }, false);
  assert.deepEqual(noPins, { captured: true, activationState: 'pending_review', presence: null, activePinCount: 0, listedActive: false, activePinSource: null, activePinClass: null });
  assert.throws(() => captureFinalActivation(activeView), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION);
  assert.throws(() => captureFinalActivation({ presence: 'always' }, false), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION);
  assert.throws(() => normalizeRuleReviewV3Error({ code: 'X' }, { finalActivation: { ...uncapturedActivation(), activationState: 'active' } }), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_ACTIVATION);
});

test('ADAPT-10 outcome/confirmation context is validated and captured state is passed through without inference', () => {
  const activated = { captured: true, activationState: 'passed_staged', presence: 'never', activePinCount: 0, listedActive: true, activePinSource: null, activePinClass: null };
  const result = { ok: true, status: 'passed_candidate', verdict: 'pass', summary: 'fake summary', ruleId: 'rule_fake', conflicts: [] };
  const observation = normalizeRuleReviewV3Success(result, { finalActivation: activated, confirmation: { attempted: true, accepted: false, simulatedTestOperator: true }, gateBlockReason: 'EPHEMERAL_TASK_REQUEST_NOT_PERMANENT' });
  assert.deepEqual(observation.finalActivation, activated); assert.deepEqual(observation.confirmation, { attempted: true, accepted: false, simulatedTestOperator: true });
  assert.equal(observation.gateBlockReason, 'EPHEMERAL_TASK_REQUEST_NOT_PERMANENT'); assert.equal(observation.verdict, 'pass');
  assert.equal(Object.hasOwn(observation, 'rawHostTexts'), false);
  assert.throws(() => normalizeRuleReviewV3Success(result, { confirmation: { attempted: true, accepted: false, simulatedTestOperator: false } }), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_CONFIRMATION);
  assert.throws(() => normalizeRuleReviewV3Success(result, { confirmation: { attempted: false, accepted: true, simulatedTestOperator: true } }), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_CONFIRMATION);
  assert.throws(() => normalizeRuleReviewV3Success(result, { confirmation: { attempted: false, accepted: false, simulatedTestOperator: true, extra: 1 } }), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_CONFIRMATION);
  assert.throws(() => adaptRuleReviewV3Outcome({}), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_OUTCOME);
  assert.throws(() => adaptRuleReviewV3Outcome({ result, error: new Error('x') }), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_OUTCOME);
  assert.throws(() => normalizeRuleReviewV3Success({ ok: true, status: 'mystery' }), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_RESULT);
  assert.throws(() => normalizeRuleReviewV3Success(result, { rawHostTexts: [42] }), (e) => e.code === UNSEEN_V3_ADAPTER_CODES.BAD_CONTEXT);
});
