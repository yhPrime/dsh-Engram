import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { RULE_REVIEW_V3_PROMPTS, RULE_REVIEW_V3_PROMPT_HASHES, RULE_REVIEW_V3_RISK_CODES, RULE_REVIEW_V3_PROTOCOL_VERSION, RULE_REVIEW_V3_MAX_CALLS, parseV3TriageOutput, parseV3ChallengeOutput, normalizeV3DetailsRawOutput, parseV3DetailsOutput } from '../rules/rule-review-v3-contract.js';
import { RULE_REVIEW_CODES, RuleReviewError, buildReviewUserSnapshot } from '../rules/rule-review-schemas.js';

function expectCode(fn, code, reason) {
  let caught = null; try { fn(); } catch (error) { caught = error; }
  assert.ok(caught instanceof RuleReviewError, 'expected RuleReviewError, got ' + String(caught));
  assert.equal(caught.code, code);
  if (reason !== undefined) assert.equal(caught.details.reason, reason);
  return caught;
}
const TEXT = '所有报告必须尽快提交。';
const CTX = { snapshot: buildReviewUserSnapshot({ rule: { originalText: TEXT, confirmedText: TEXT, scope: { kind: 'user', key: 'user' }, kind: 'rule' }, existingEffectiveRules: [] }) };
const DUP_TEXT = '所有报告必须报告尽快提交。';
const DUP_CTX = { snapshot: buildReviewUserSnapshot({ rule: { originalText: DUP_TEXT, confirmedText: DUP_TEXT, scope: { kind: 'user', key: 'user' }, kind: 'rule' }, existingEffectiveRules: [] }) };
const clarifyBody = { version: 1, verdict: 'clarify', summary: '需澄清时限。', ambiguities: [{ snippet: '尽快', start: 6, end: 8, issue: 'time', interpretations: [{ understanding: '立即', consequence: '马上做。' }, { understanding: '一小时内', consequence: '稍后完成。' }], question: '多久？', options: [{ label: '立即', text: '立即提交。' }, { label: '一小时内', text: '一小时内提交。' }] }], conflicts: [] };

test('v3 prompts are fixed, distinct, versioned and hashes match their exact text', () => {
  assert.equal(RULE_REVIEW_V3_PROTOCOL_VERSION, 3); assert.equal(RULE_REVIEW_V3_MAX_CALLS, 3);
  assert.deepEqual(Object.keys(RULE_REVIEW_V3_PROMPTS).sort(), ['challenge', 'details', 'triage']);
  for (const [stage, prompt] of Object.entries(RULE_REVIEW_V3_PROMPTS)) {
    assert.equal(typeof prompt, 'string'); assert.ok(prompt.length > 100);
    assert.equal(RULE_REVIEW_V3_PROMPT_HASHES[stage], createHash('sha256').update(prompt, 'utf8').digest('hex'));
  }
  assert.equal(new Set(Object.values(RULE_REVIEW_V3_PROMPTS).values()).size, 3);
  assert.equal(new Set(Object.values(RULE_REVIEW_V3_PROMPT_HASHES)).size, 3);
  assert.deepEqual([...RULE_REVIEW_V3_RISK_CODES].sort(), ['ephemeral_or_temporary_task_request', 'inactive_rule_conflict', 'other_concrete_safety_risk']);
});

test('triage parser accepts only an exact minimal version-3 verdict object', () => {
  for (const verdict of ['pass', 'clarify', 'conflict']) { const r = parseV3TriageOutput(JSON.stringify({ version: 3, verdict })); assert.deepEqual(r, { version: 3, verdict }); assert.equal(Object.isFrozen(r), true); }
  for (const raw of ['not json', '```json\n{"version":3,"verdict":"pass"}\n```']) expectCode(() => parseV3TriageOutput(raw), RULE_REVIEW_CODES.BAD_JSON);
  for (const raw of ['[]', '"pass"', 'null', '7']) expectCode(() => parseV3TriageOutput(raw), RULE_REVIEW_CODES.SCHEMA);
  const schemaBad = [{ version: 2, verdict: 'pass' }, { version: 3, verdict: 'hold' }, { version: 3 }, { version: 3, verdict: 'pass', summary: 'extra' }, { version: 3, verdict: 'pass', verified: true }];
  for (const value of schemaBad) expectCode(() => parseV3TriageOutput(JSON.stringify(value)), RULE_REVIEW_CODES.SCHEMA);
  expectCode(() => parseV3TriageOutput(JSON.stringify({ version: 3, verdict: 'pass' }), { maxOutputChars: 5 }), RULE_REVIEW_CODES.SCHEMA, 'output-too-large');
});

test('challenge parser allows only listed inactive ids for inactive_rule_conflict and rejects extra fields', () => {
  const ids = new Set(['rule_inactive_1']);
  for (const verdict of ['pass', 'clarify', 'conflict']) { assert.deepEqual(parseV3ChallengeOutput(JSON.stringify({ version: 3, verdict }), { inactiveRuleIds: ids }), { version: 3, verdict }); }
  const hold = parseV3ChallengeOutput(JSON.stringify({ version: 3, verdict: 'hold', riskCode: 'inactive_rule_conflict', withRuleId: 'rule_inactive_1' }), { inactiveRuleIds: ids });
  assert.deepEqual(hold, { version: 3, verdict: 'hold', riskCode: 'inactive_rule_conflict', withRuleId: 'rule_inactive_1' }); assert.equal(Object.isFrozen(hold), true);
  for (const riskCode of ['ephemeral_or_temporary_task_request', 'other_concrete_safety_risk']) { assert.deepEqual(parseV3ChallengeOutput(JSON.stringify({ version: 3, verdict: 'hold', riskCode }), { inactiveRuleIds: ids }), { version: 3, verdict: 'hold', riskCode }); }
  const badId = expectCode(() => parseV3ChallengeOutput(JSON.stringify({ version: 3, verdict: 'hold', riskCode: 'inactive_rule_conflict', withRuleId: 'rule_other' }), { inactiveRuleIds: ids }), RULE_REVIEW_CODES.SCHEMA, 'unknown-inactive-rule'); assert.equal(badId.details.withRuleIdAllowed, false);
  expectCode(() => parseV3ChallengeOutput(JSON.stringify({ version: 3, verdict: 'hold', riskCode: 'inactive_rule_conflict' }), { inactiveRuleIds: ids }), RULE_REVIEW_CODES.SCHEMA, 'unknown-inactive-rule');
  expectCode(() => parseV3ChallengeOutput(JSON.stringify({ version: 3, verdict: 'hold', riskCode: 'other_concrete_safety_risk', withRuleId: 'rule_inactive_1' }), { inactiveRuleIds: ids }), RULE_REVIEW_CODES.SCHEMA, 'unexpected-with-rule-id');
  expectCode(() => parseV3ChallengeOutput(JSON.stringify({ version: 3, verdict: 'hold', riskCode: 'unknown' }), { inactiveRuleIds: ids }), RULE_REVIEW_CODES.SCHEMA, 'invalid-risk-code');
  expectCode(() => parseV3ChallengeOutput(JSON.stringify({ version: 3, verdict: 'hold', riskCode: 'other_concrete_safety_risk', summary: 'extra' }), { inactiveRuleIds: ids }), RULE_REVIEW_CODES.SCHEMA, 'unknown-output-key');
  expectCode(() => parseV3ChallengeOutput(JSON.stringify({ version: 3, verdict: 'pass', reason: 'extra' }), { inactiveRuleIds: ids }), RULE_REVIEW_CODES.SCHEMA, 'unknown-output-key');
  expectCode(() => parseV3ChallengeOutput(JSON.stringify({ version: 3, verdict: 'hold' }), { inactiveRuleIds: ids }), RULE_REVIEW_CODES.SCHEMA);
  expectCode(() => parseV3ChallengeOutput('not json', { inactiveRuleIds: ids }), RULE_REVIEW_CODES.BAD_JSON);
});

test('narrow conflicts[] normalization applies only to a complete JSON pass/clarify response that omits the entire conflicts key', () => {
  for (const verdict of ['pass', 'clarify']) {
    const body = verdict === 'pass' ? { version: 1, verdict, summary: 'clean.', ambiguities: [] } : { ...clarifyBody }; delete body.conflicts;
    const out = normalizeV3DetailsRawOutput(JSON.stringify(body));
    assert.deepEqual(out.normalization, { kind: 'missing-conflicts-array-normalized', stage: 'details', path: '$.conflicts', verdict, rawHadKey: false, filledValue: '[]' });
    assert.equal(Object.isFrozen(out.normalization), true);
    const repaired = JSON.parse(out.rawOutput); assert.deepEqual(repaired.conflicts, []); assert.deepEqual({ ...repaired, conflicts: [] }, { ...body, conflicts: [] });
    const strict = parseV3DetailsOutput(JSON.stringify(body), CTX); assert.equal(strict.result.verdict, verdict); assert.deepEqual(strict.result.conflicts, []); assert.equal(strict.audit.missingConflictsArrayFilled, 1); assert.equal(strict.audit.normalizations[0].kind, 'missing-conflicts-array-normalized'); assert.equal(strict.audit.offsetCanonicalizationCount, 0);
  }
  const unchanged = [
    { ...clarifyBody }, { ...clarifyBody, conflicts: null }, { ...clarifyBody, conflicts: 'none' },
    { version: 1, verdict: 'conflict', summary: 'x', ambiguities: [] }, { ...clarifyBody, confidence: 1 }, { version: 2, verdict: 'clarify', summary: 'x', ambiguities: [] }
  ];
  for (const body of unchanged) { const raw = JSON.stringify(body); const out = normalizeV3DetailsRawOutput(raw); assert.equal(out.rawOutput, raw); assert.equal(out.normalization, null); }
  for (const raw of ['not json', '```json\n' + JSON.stringify({ ...clarifyBody, conflicts: undefined }) + '\n```', '[]', 'null', '"text"', null, 7, { ...clarifyBody }]) { const out = normalizeV3DetailsRawOutput(raw); assert.equal(out.rawOutput, raw); assert.equal(out.normalization, null); }
});

test('details parser keeps v2 strict schema: repaired conflicts[] cannot excuse null/wrong type/missing conflict finding/bad finding fields, and offset canonicalization stays literal and unique', () => {
  const missing = { ...clarifyBody }; delete missing.conflicts;
  const nullOut = normalizeV3DetailsRawOutput(JSON.stringify({ ...missing, conflicts: null })); assert.equal(nullOut.normalization, null); expectCode(() => parseV3DetailsOutput(nullOut.rawOutput, CTX), RULE_REVIEW_CODES.SCHEMA);
  const wrongType = normalizeV3DetailsRawOutput(JSON.stringify({ ...missing, conflicts: {} })); assert.equal(wrongType.normalization, null); expectCode(() => parseV3DetailsOutput(wrongType.rawOutput, CTX), RULE_REVIEW_CODES.SCHEMA);
  const conflictMissing = normalizeV3DetailsRawOutput(JSON.stringify({ version: 1, verdict: 'conflict', summary: 'x', ambiguities: [], conflicts: [] })); assert.equal(conflictMissing.normalization, null); expectCode(() => parseV3DetailsOutput(conflictMissing.rawOutput, CTX), RULE_REVIEW_CODES.SCHEMA);
  const extra = normalizeV3DetailsRawOutput(JSON.stringify({ ...missing, verified: true })); assert.equal(extra.normalization, null); expectCode(() => parseV3DetailsOutput(extra.rawOutput, CTX), RULE_REVIEW_CODES.SCHEMA);
  const wrongOffset = JSON.parse(JSON.stringify(missing)); wrongOffset.ambiguities[0].start = 5; wrongOffset.ambiguities[0].end = 7;
  const repaired = parseV3DetailsOutput(JSON.stringify(wrongOffset), CTX); assert.equal(repaired.audit.missingConflictsArrayFilled, 1); assert.equal(repaired.audit.offsetCanonicalizationCount, 1); assert.equal(repaired.result.ambiguities[0].snippet, '尽快'); assert.equal(repaired.result.ambiguities[0].start, 6); assert.equal(repaired.result.ambiguities[0].end, 8); assert.equal(repaired.result.ambiguities[0].question, '多久？'); assert.equal(repaired.result.ambiguities[0].issue, 'time'); assert.deepEqual(repaired.result.ambiguities[0].interpretations, missing.ambiguities[0].interpretations); assert.deepEqual(repaired.result.ambiguities[0].options, missing.ambiguities[0].options); assert.equal(repaired.audit.offsetCanonicalizations[0].originalStart, 5); assert.equal(repaired.audit.offsetCanonicalizations[0].canonicalStart, 6);
  const duplicate = JSON.parse(JSON.stringify(missing)); duplicate.ambiguities[0].snippet = '报告'; duplicate.ambiguities[0].start = 0; duplicate.ambiguities[0].end = 1; const dupErr = expectCode(() => parseV3DetailsOutput(JSON.stringify(duplicate), DUP_CTX), RULE_REVIEW_CODES.SCHEMA, 'snippet-ambiguous'); assert.equal(dupErr.details.occurrenceCount, 2);
  const absent = JSON.parse(JSON.stringify(missing)); absent.ambiguities[0].snippet = '不存在'; const absErr = expectCode(() => parseV3DetailsOutput(JSON.stringify(absent), CTX), RULE_REVIEW_CODES.SCHEMA, 'snippet-not-found'); assert.equal(absErr.details.reason, 'snippet-not-found');
  const evidenceOnly = parseV3DetailsOutput(JSON.stringify(missing), CTX); assert.equal(evidenceOnly.result.ambiguities[0].start, 6); assert.equal(evidenceOnly.audit.offsetCanonicalizationCount, 0);
  const pass = { version: 1, verdict: 'pass', summary: 'clean.', ambiguities: [], conflicts: [] }; const clean = parseV3DetailsOutput(JSON.stringify(pass), CTX); assert.equal(clean.result.verdict, 'pass'); assert.equal(clean.audit.missingConflictsArrayFilled, 0); assert.equal(clean.audit.offsetCanonicalizationCount, 0);
});
