import test from 'node:test';
import assert from 'node:assert/strict';
import {
  M4_REVIEW_PROTOCOL_VERSION,
  parseTriageOutput,
  parseChallengeOutput,
  executeReviewProtocolV3Prototype,
} from './helpers/m4-rule-review-v3-prototype.mjs';

const json = (value) => JSON.stringify(value);
const activeRule = { ruleId: 'rule_active_1', versionHash: 'v1-a', confirmedText: '回答时先给出结论。', scope: { kind: 'user', key: '' } };
const inactiveRule = { ruleId: 'rule_inactive_1', status: 'clarify', confirmedText: '旧规则原文仅作风险上下文。' };
const reviewedText = '回答时先说明简要原因。';
const clarifyDetails = { version: 1, verdict: 'clarify', summary: '需要澄清。', ambiguities: [{ snippet: '简要', start: 6, end: 8, issue: 'success_criteria', interpretations: [{ understanding: '一句话即可', consequence: '短答' }, { understanding: '需要完整论证', consequence: '长答' }], question: '简要的标准是什么？', options: [] }], conflicts: [], notes: null };
const conflictDetails = { version: 1, verdict: 'conflict', summary: '与生效规则冲突。', ambiguities: [], conflicts: [{ withRuleId: activeRule.ruleId, aspect: 'action', explanation: '一个要求先结论，一个要求先说明原因。', snippet: '' }], notes: null };
const passDetails = { version: 1, verdict: 'pass', summary: '通过', ambiguities: [], conflicts: [] };

function fakeInvoke(replies) {
  const calls = [];
  const invoke = async (stage, context) => {
    calls.push({ stage, context });
    const reply = typeof replies === 'function' ? replies(stage, calls.length) : replies[stage];
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { invoke, calls };
}
function options(invoke, extra = {}) {
  return { reviewedText, existingEffectiveRules: [activeRule], inactiveUserRules: [inactiveRule], deterministicScreen: { eligible: true }, invoke, ...extra };
}
async function rejectsWith(fn, reason) {
  await assert.rejects(fn, (error) => typeof error.code === 'string' && error.code.startsWith('RULE_REVIEW_') && error.details?.reason === reason);
}

test('tiny stage parsers accept only exact strict JSON and never prose or extra keys', () => {
  assert.deepEqual(parseTriageOutput('  {"version":3,"verdict":"pass"}\n'), { stage: 'triage', version: M4_REVIEW_PROTOCOL_VERSION, verdict: 'pass' });
  assert.throws(() => parseTriageOutput('```json\n{"version":3,"verdict":"pass"}\n```'), /exactly one JSON object/);
  assert.throws(() => parseTriageOutput('{"version":3,"verdict":"pass","summary":"verbose"}'), /unknown key: summary/);
  assert.throws(() => parseTriageOutput('{"version":2,"verdict":"pass"}'), /version must be 3/);
  assert.throws(() => parseTriageOutput('{"version":3,"verdict":"ok"}'), /pass, clarify or conflict/);
  assert.throws(() => parseTriageOutput('{"version":3,"verdict":"pass"} trailing'), /exactly one JSON object/);
  assert.deepEqual(parseChallengeOutput('{"version":3,"verdict":"pass"}'), { stage: 'challenge', version: 3, verdict: 'pass', risk: null });
  const held = parseChallengeOutput(json({ version: 3, verdict: 'hold', riskCode: 'possible_conflict_with_inactive_rule', withRuleId: inactiveRule.ruleId }), { inactiveRuleIds: [inactiveRule.ruleId] });
  assert.equal(held.verdict, 'hold');
  assert.deepEqual(held.risk, { code: 'possible_conflict_with_inactive_rule', withRuleId: inactiveRule.ruleId });
  assert.throws(() => parseChallengeOutput(json({ version: 3, verdict: 'hold' })), /bounded riskCode/);
  assert.throws(() => parseChallengeOutput(json({ version: 3, verdict: 'hold', riskCode: 'possible_conflict_with_inactive_rule', withRuleId: inactiveRule.ruleId }), { inactiveRuleIds: ['another'] }), /exact supplied inactive user rule id/);
  assert.throws(() => parseChallengeOutput(json({ version: 3, verdict: 'pass', withRuleId: inactiveRule.ruleId })), /only allowed with hold/);
});

test('triage pass requires adversarial challenge pass before a v2-compatible pass candidate exists', async () => {
  const replies = { triage: '{"version":3,"verdict":"pass"}', challenge: '{"version":3,"verdict":"pass"}' };
  const { invoke, calls } = fakeInvoke(replies);
  const outcome = await executeReviewProtocolV3Prototype(options(invoke));
  assert.equal(outcome.status, 'passed_candidate');
  assert.equal(outcome.pass, true);
  assert.deepEqual(outcome.result, { version: 1, verdict: 'pass', summary: '独立审查通过：分类与反证两阶段均为 pass，未发现歧义或生效规则冲突。', ambiguities: [], conflicts: [], notes: null });
  assert.deepEqual(calls.map((c) => c.stage), ['triage', 'challenge']);
  assert.deepEqual(outcome.receipts.map((r) => r.stage + ':' + r.verdict), ['triage:pass', 'challenge:pass']);
  assert.equal(Object.isFrozen(outcome.result), true);
});

test('triage non-pass routes straight to strict details and can never produce a pass candidate', async () => {
  const { invoke, calls } = fakeInvoke({ triage: '{"version":3,"verdict":"clarify"}', details: json(clarifyDetails) });
  const outcome = await executeReviewProtocolV3Prototype(options(invoke));
  assert.equal(outcome.status, 'nonpass');
  assert.equal(outcome.pass, false);
  assert.equal(outcome.verdict, 'clarify');
  assert.deepEqual(outcome.result, clarifyDetails);
  assert.deepEqual(calls.map((c) => c.stage), ['triage', 'details']);
  assert.equal(calls[1].context.verdictHint, 'clarify');
});

test('challenge rejection always routes to details with that verdict and never yields a pass', async () => {
  for (const [verdict, details] of [['clarify', clarifyDetails], ['conflict', conflictDetails]]) {
    const { invoke, calls } = fakeInvoke({ triage: '{"version":3,"verdict":"pass"}', challenge: json({ version: 3, verdict }), details: json(details) });
    const outcome = await executeReviewProtocolV3Prototype(options(invoke));
    assert.equal(outcome.status, 'nonpass');
    assert.equal(outcome.pass, false);
    assert.equal(outcome.verdict, verdict);
    assert.equal(outcome.result.verdict, verdict);
    assert.deepEqual(calls.map((c) => c.stage), ['triage', 'challenge', 'details']);
    assert.equal(calls[2].context.verdictHint, verdict);
    assert.equal(JSON.stringify(outcome).includes('"activated":true'), false);
  }
});

test('challenge risk hold against an explicitly inactive user rule is safe, structured and not an active conflict', async () => {
  const { invoke, calls } = fakeInvoke({ triage: '{"version":3,"verdict":"pass"}', challenge: json({ version: 3, verdict: 'hold', riskCode: 'possible_conflict_with_inactive_rule', withRuleId: inactiveRule.ruleId }) });
  const outcome = await executeReviewProtocolV3Prototype(options(invoke));
  assert.equal(outcome.status, 'risk_hold');
  assert.equal(outcome.pass, false);
  assert.equal(outcome.verdict, null);
  assert.equal(outcome.code, 'RULE_REVIEW_RISK_HOLD');
  assert.deepEqual(outcome.risk, { code: 'possible_conflict_with_inactive_rule', withRuleId: inactiveRule.ruleId });
  assert.deepEqual(calls.map((c) => c.stage), ['triage', 'challenge']);
  assert.deepEqual(calls[1].context.inactiveRuleIds, [inactiveRule.ruleId]);
  assert.deepEqual(outcome.receipts[1].risk, outcome.risk);
});

test('truncation, malformed output, disagreement and details-pass fail closed without a pass', async () => {
  const validTriage = '{"version":3,"verdict":"pass"}';
  const validChallenge = '{"version":3,"verdict":"clarify"}';
  await rejectsWith(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: '{"version":3,"verd' }).invoke)), 'invalid-json');
  await rejectsWith(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: json({ version: 3, verdict: 'clarify', summary: 'verbose' }) }).invoke)), 'unknown-output-key');
  await rejectsWith(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: validTriage, challenge: '{"version":3,"verdict":"pass' }).invoke)), 'invalid-json');
  await rejectsWith(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: validTriage, challenge: json({ version: 3, verdict: 'ok' }) }).invoke)), 'invalid-verdict');
  await rejectsWith(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: '{"version":3,"verdict":"clarify"}', details: '{"version":1,"verdict":"clarify"' }).invoke)), 'invalid-json');
  await rejectsWith(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: '{"version":3,"verdict":"clarify"}', details: json(passDetails) }).invoke)), 'details-verdict-disagrees-with-prior-stage');
  await rejectsWith(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: validTriage, challenge: validChallenge, details: json(conflictDetails) }).invoke)), 'details-verdict-disagrees-with-prior-stage');
  const truncated = new Error('RULE_REVIEW_TRUNCATED');
  await assert.rejects(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: truncated }).invoke)), /RULE_REVIEW_TRUNCATED/);
  await assert.rejects(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: validTriage, challenge: truncated }).invoke)), /RULE_REVIEW_TRUNCATED/);
  await assert.rejects(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: '{"version":3,"verdict":"clarify"}', details: truncated }).invoke)), /RULE_REVIEW_TRUNCATED/);
});

test('details retain the existing strict active-rule reference and finding requirements', async () => {
  const badRef = { ...conflictDetails, conflicts: [{ ...conflictDetails.conflicts[0], withRuleId: inactiveRule.ruleId }] };
  await rejectsWith(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: '{"version":3,"verdict":"pass"}', challenge: json({ version: 3, verdict: 'conflict' }), details: json(badRef) }).invoke)), 'unknown-rule-reference');
  const clarifyAsPass = { ...clarifyDetails, verdict: 'pass' };
  await rejectsWith(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: '{"version":3,"verdict":"clarify"}', details: json(clarifyAsPass) }).invoke)), 'verdict-findings-mismatch');
  const noFindings = { version: 1, verdict: 'clarify', summary: '没有真实 finding', ambiguities: [], conflicts: [] };
  await rejectsWith(() => executeReviewProtocolV3Prototype(options(fakeInvoke({ triage: '{"version":3,"verdict":"clarify"}', details: json(noFindings) }).invoke)), 'verdict-findings-mismatch');
});

test('deterministic hard screen holds before any model call and a missing screen is not eligibility', async () => {
  const { invoke, calls } = fakeInvoke({ triage: '{"version":3,"verdict":"pass"}', challenge: '{"version":3,"verdict":"pass"}' });
  const blockedScreen = { eligible: false, reason: 'EPHEMERAL_TASK_REQUEST_NOT_PERMANENT', policyVersion: 'guard-test', markers: [{ category: 'explicit-one-off', cue: '仅本次' }] };
  const held = await executeReviewProtocolV3Prototype(options(invoke, { deterministicScreen: blockedScreen }));
  assert.equal(held.status, 'deterministic_hold');
  assert.equal(held.pass, false);
  assert.equal(held.deterministic.reason, 'EPHEMERAL_TASK_REQUEST_NOT_PERMANENT');
  assert.equal(calls.length, 0);
  const missing = await executeReviewProtocolV3Prototype(options(invoke, { deterministicScreen: undefined }));
  assert.equal(missing.status, 'deterministic_hold');
  assert.equal(missing.deterministic.reason, 'DETERMINISTIC_SCREEN_UNAVAILABLE');
  assert.equal(calls.length, 0);
  const admitted = await executeReviewProtocolV3Prototype(options(invoke));
  assert.equal(admitted.pass, true);
  assert.deepEqual(calls.map((c) => c.stage), ['triage', 'challenge']);
});
