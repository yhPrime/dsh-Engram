// rule-gate-v2: explicit user-attributed constraint claims are advisory draft suggestions; weak attribution stays dormant;
// malformed candidates fail closed; explicit correct/forget semantics mirror memory-pack.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RULE_GATE_POLICY_VERSION } from '../src/index.js';
import { bootRule } from './helpers.js';
import { S1_REVIEW_ORACLE_FIXTURES } from './s1-review-oracle-fixtures.js';
import { S1_REVIEW_FIX3_FIXTURES, S1_REVIEW_FIX3_COUNTS } from './s1-review-fix3-fixtures.js';

const BASE = {
  kind: 'rule', operation: 'remember',
  data: { title: '回答格式', text: '用户明确要求：所有回答先给结论。' },
};
const candidate = (overrides = {}) => ({ ...BASE, ...overrides });

test('rule-gate-v2 explicit Chinese claim yields the exact frozen draft verdict without writing or mutating', async (t) => {
  const b = await bootRule(t);
  const tables = ['gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_outbox', 'write_commands', 'governance_reviews'];
  const snapshot = () => Object.fromEntries(tables.map((table) => [table, b.store.get(`SELECT COUNT(*) AS n FROM ${table}`).n]));
  const before = snapshot();
  const input = candidate();
  const beforeJson = JSON.stringify(input);
  const verdict = b.pack.assessGate(input);
  assert.deepEqual(verdict, { decision: 'draft', reasons: ['explicit-claim-rule'], policyVersion: 'rule-gate-v2' });
  assert.equal(RULE_GATE_POLICY_VERSION, 'rule-gate-v2');
  assert.deepEqual(Object.keys(verdict), ['decision', 'reasons', 'policyVersion']);
  assert.ok(Object.isFrozen(verdict));
  assert.ok(Object.isFrozen(verdict.reasons));
  assert.equal(JSON.stringify(input), beforeJson, 'assessment must not mutate the candidate');
  assert.throws(() => { verdict.reasons.push('forged'); }, TypeError);
  const wrapped = { candidate: input, existing: [], conflicts: [] };
  assert.deepEqual(b.pack.assessGate(wrapped), verdict, 'graph-organize threshold context wrapper is accepted');
  assert.deepEqual(snapshot(), before, 'assessment is read-only across GAM/write/governance tables');
  assert.equal(b.pack.list().length, 0);
});

test('explicit user attribution is required: unowned, preference, hedged and negated sentences remain dormant', async (t) => {
  const b = await bootRule(t);
  const active = [
    { title: '格式', text: '用户要求：所有回答先给结论。' },
    { title: '格式', text: '用户多次强调，输出不得包含寒暄。' },
    { title: '格式', text: '用户不断强调：不得省略风险说明。' },
    { title: 'Format', text: 'The user explicitly requires that every answer start with a summary.' },
    { title: 'Format', text: 'The user has specified that output must use UTF-8.' },
    { title: '格式', text: '用户明确要求：不要太长。' },
    { title: '格式', text: '用户明确要求：尽量不要使用被动语态。' },
    { title: '格式', text: '用户强调，以后每次回答先给结论。' },
    { title: 'Format', text: 'The user requires that answers should never omit sources.' },
    { title: '禁令', text: '用户禁止使用表情符号。' },
    { title: '禁令', text: '用户不许省略风险说明。' },
    { title: 'Ban', text: 'The user forbids emoji-only answers.' },
    { title: 'Ban', text: 'The user prohibits omitting sources.' },
  ];
  for (const data of active) {
    const verdict = b.pack.assessGate(candidate({ data }));
    assert.equal(verdict.decision, 'draft', JSON.stringify(data));
  }
  const dormant = [
    { title: '猜测', text: '所有回答都应该先给结论。' },
    { title: '偏好', text: '用户喜欢简洁、直接的回答。' },
    { title: '偏好', text: '用户明确偏好：每次先列结论。' },
    { title: '猜测', text: '用户可能要求：每次先给结论。' },
    { title: '猜测', text: '用户好像要求每次先给结论。' },
    { title: '否定', text: '用户没有要求每次先给结论。' },
    { title: '否定', text: '用户不要求使用固定格式。' },
    { title: 'Guess', text: 'The user might require concise answers.' },
    { title: 'Preference', text: 'The user likes concise answers.' },
    { title: 'Negation', text: 'The user did not require a fixed format.' },
    // M7 S1 review P1-2: attribution alone is not enough; weak/negated attribution, questions
    // and neutral reports stay dormant even when the sentence carries a constraint-looking word.
    { title: '弱化', text: '用户不太要求每次先给结论。' },
    { title: '弱化', text: '用户不是很要求每次先给结论。' },
    { title: '弱化', text: '用户尽量不要求每次先给结论。' },
    { title: '猜测', text: '用户或许要求每次先给结论。' },
    { title: 'Question', text: 'The user asked if the weather was nice.' },
    { title: 'Fact', text: 'The user stated that the sky is blue.' },
    { title: 'Question', text: 'The user asked whether every answer must be short.' },
    { title: 'Fact', text: 'The user stated that every answer must be blue.' },
    { title: 'Fact', text: 'The user said that every answer must be short.' },
    { title: 'Conditional', text: 'If the user requires a summary, give one.' },
    { title: '用户明确要求：必须先给结论。', text: '天气很好。' },
  ];
  for (const data of dormant) {
    const verdict = b.pack.assessGate(candidate({ data }));
    assert.equal(verdict.decision, 'dormant', JSON.stringify(data));
    assert.ok(verdict.reasons.includes('weak-user-attribution'));
  }
});

test('malformed candidates and malformed rule data fail closed to reject with frozen canonical reasons', async (t) => {
  const b = await bootRule(t);
  const cases = [
    [null, 'invalid-candidate'], [[], 'invalid-candidate'], ['rule', 'invalid-candidate'], [42, 'invalid-candidate'],
    [candidate({ kind: 'memory' }), 'wrong-candidate-kind'], [candidate({ kind: 'rule.directive@9' }), 'wrong-candidate-kind'],
    [candidate({ typeId: 'memory.fact' }), 'wrong-candidate-kind'], [candidate({ operation: null }), 'invalid-operation'],
    [candidate({ operation: '   ' }), 'invalid-operation'], [candidate({ operation: 7 }), 'invalid-operation'],
    [candidate({ data: null }), 'invalid-data'], [candidate({ data: { text: '用户明确要求：先给结论。' } }), 'invalid-data'],
    [candidate({ data: { title: '格式', text: '   ' } }), 'invalid-data'], [candidate({ data: { title: ' ', text: '用户明确要求：先给结论。' } }), 'invalid-data'],
    [candidate({ data: { ...BASE.data, extra: true } }), 'invalid-data'], [candidate({ data: { ...BASE.data, kind: 'rule' } }), 'invalid-data'],
    [candidate({ data: { ...BASE.data, validFrom: '2026-02-30T12:00:00Z' } }), 'invalid-data'],
    [candidate({ data: { ...BASE.data, validUntil: '2026-12-24T12:00:00Z', validFrom: '2026-12-24T12:00:00Z' } }), 'invalid-data'],
    [candidate({ data: { ...BASE.data, title: 'x'.repeat(121) } }), 'invalid-data'],
    [candidate({ data: { ...BASE.data, text: '用户明确要求：' + 'x'.repeat(4000) } }), 'invalid-data'],
  ];
  for (const [input, reason] of cases) {
    const verdict = b.pack.assessGate(input);
    assert.deepEqual(verdict, { decision: 'reject', reasons: [reason], policyVersion: RULE_GATE_POLICY_VERSION }, JSON.stringify(input));
    assert.ok(Object.isFrozen(verdict) && Object.isFrozen(verdict.reasons));
  }
  assert.equal(b.pack.list().length, 0);
  assert.equal(b.pack.assessGate(candidate({ kind: 'rule.directive@2' })).decision, 'draft');
  assert.equal(b.pack.assessGate(candidate({ kind: 'rule.directive@1' })).decision, 'draft');
  assert.equal(b.pack.assessGate(candidate({ data: { ...BASE.data, proposedRecall: { positions: ['task-before'], text: '仅为建议' } } })).decision, 'draft');
  assert.deepEqual(b.pack.assessGate(candidate({ data: { ...BASE.data, recall: { positions: ['topic-hit', 'topic-hit'], text: '重复位置' } } })).reasons, ['invalid-data']);
});

test('correct activates only with an explicit stable canonical key, not an auto-derived hash; weak text is not reclassified', async (t) => {
  const b = await bootRule(t);
  const data = { title: '格式', text: '所有回答先给结论。' };
  const corrected = { kind: 'rule', operation: 'correct', canonicalKey: 'rule:format:answer', data };
  assert.deepEqual(b.pack.assessGate(corrected), { decision: 'draft', reasons: ['explicit-correct-tool'], policyVersion: 'rule-gate-v2' });
  assert.deepEqual(b.pack.assessGate({ ...corrected, canonicalKey: '  rule:format:answer  ' }), { decision: 'draft', reasons: ['explicit-correct-tool'], policyVersion: 'rule-gate-v2' });
  const strong = { ...corrected, data: BASE.data };
  for (const key of [undefined, null, '', '   ', 'auto:' + 'a'.repeat(64), 'auto:' + 'A'.repeat(64), 'auto:' + 'a'.repeat(63), 'rule:' + 'a'.repeat(64) + 'x']) {
    const verdict = b.pack.assessGate({ ...strong, canonicalKey: key });
    const expectedExplicit = typeof key === 'string' && key.trim().length > 0 && !/^auto:[0-9a-f]{64}$/.test(key.trim());
    assert.equal(verdict.decision, expectedExplicit ? 'draft' : 'dormant', String(key));
    if (!expectedExplicit) assert.deepEqual(verdict, { decision: 'dormant', reasons: ['missing-explicit-canonical-key'], policyVersion: 'rule-gate-v2' });
  }
  assert.equal(b.pack.assessGate({ ...corrected, canonicalKey: 'auto:' + 'b'.repeat(64) }).decision, 'dormant');
  assert.equal(b.pack.assessGate({ ...corrected, data: { title: '格式', text: '用户明确要求：先给结论。' }, canonicalKey: 'auto:' + 'b'.repeat(64) }).decision, 'dormant', 'strong text cannot excuse an auto-derived key on correct');
  assert.equal('typeId' in corrected, false);
  assert.equal(b.pack.assessGate({ ...corrected, typeId: 'rule.directive', kind: 'rule.directive', canonicalKey: 'rule:handle' }).decision, 'draft');
  assert.equal(b.pack.assessGate({ ...corrected, canonicalKey: 'rule:handle', data: { title: '缺少正文' } }).decision, 'reject');
});

test('forget activates from handle/canonicalKey without sentence classification but still requires valid operation data', async (t) => {
  const b = await bootRule(t);
  const weak = { kind: 'rule', operation: 'forget', data: { title: '格式', text: '所有回答先给结论。' } };
  for (const key of [undefined, '', 'auto:' + 'c'.repeat(64), 'rule:format:answer']) {
    const verdict = b.pack.assessGate({ ...weak, canonicalKey: key });
    assert.deepEqual(verdict, { decision: 'draft', reasons: ['explicit-forget-tool'], policyVersion: 'rule-gate-v2' });
  }
  assert.equal(b.pack.assessGate({ ...weak, data: { title: '格式' } }).decision, 'reject');
  assert.equal(b.pack.assessGate({ ...weak, data: { title: '格式', text: 'x', kind: 'rule' } }).decision, 'reject');
  assert.equal(b.pack.assessGate({ ...weak, kind: 'rule.directive', typeId: 'rule.directive' }).decision, 'draft');
});

test('unsupported operations never become active; reasons are accumulated deterministically', async (t) => {
  const b = await bootRule(t);
  assert.deepEqual(b.pack.assessGate({ ...BASE, operation: 'update' }), { decision: 'dormant', reasons: ['operation-not-remember'], policyVersion: RULE_GATE_POLICY_VERSION });
  assert.deepEqual(b.pack.assessGate(candidate({ operation: 'update', data: { title: '猜测', text: '回答先给结论。' } })), {
    decision: 'dormant', reasons: ['operation-not-remember', 'weak-user-attribution'], policyVersion: RULE_GATE_POLICY_VERSION,
  });
  assert.equal(b.pack.assessGate(candidate({ operation: 'REMEMBER' })).decision, 'draft', 'operation normalization mirrors memory-pack');
  assert.equal(b.pack.assessGate(candidate({ operation: ' Forget ' })).reasons[0], 'explicit-forget-tool');
});

test('S1 reviewer oracle fix-2: direct rule-gate verdicts match all 43 persisted texts (14 extended variants denied at the gate)', async (t) => {
  const b = await bootRule(t);
  const seen = { draft: 0, dormant: 0 };
  for (const fixture of S1_REVIEW_ORACLE_FIXTURES) {
    const data = { title: 'S1 oracle ' + fixture.id, text: fixture.text };
    const verdict = b.pack.assessGate(candidate({ data }));
    assert.equal(verdict.policyVersion, RULE_GATE_POLICY_VERSION, fixture.id);
    assert.ok(Object.isFrozen(verdict) && Object.isFrozen(verdict.reasons), fixture.id);
    if (fixture.expected === 'dormant') {
      assert.deepEqual(verdict, {
        decision: 'dormant', reasons: ['weak-user-attribution'], policyVersion: 'rule-gate-v2',
      }, fixture.id + ' must stay dormant');
      seen.dormant += 1;
    } else {
      // Exact draft reasons are pinned by the first gate test; here we assert only the
      // decision so a reason-only mutation still has exactly one red test.
      assert.equal(verdict.decision, 'draft', fixture.id + ' must be advisory draft');
      assert.ok(verdict.reasons.length > 0, fixture.id);
      seen.draft += 1;
    }
  }
  assert.deepEqual(seen, { draft: 14, dormant: 29 });
  assert.equal(b.pack.list().length, 0, 'gate matrix is read-only');
});

// M7 S1 fix-3: the reviewer's new 49-row ordinary-language matrix. Residual negatives are
// untrusted raw candidates at this layer and must stay weak-dormant; explicit conditional
// content is a rule candidate but has its own dormant reason; assigned positives are draft suggestions.
test('S1 reviewer fix-3: direct gate emits conditional-review for 11 conditional rules, weak-dormant for 29 residual negatives and draft for 9 assigned positives', async (t) => {
  const b = await bootRule(t);
  assert.deepEqual(S1_REVIEW_FIX3_COUNTS, { total: 49, residualNeg: 29, conditionalPos: 11, assignedPos: 9 });
  const seen = { draft: 0, conditional: 0, weak: 0 };
  for (const fixture of S1_REVIEW_FIX3_FIXTURES) {
    const input = candidate({ data: { title: 'S1 fix3 ' + fixture.id, text: fixture.text } });
    const before = JSON.stringify(input);
    const verdict = b.pack.assessGate(input);
    assert.equal(verdict.policyVersion, RULE_GATE_POLICY_VERSION, fixture.id);
    assert.ok(Object.isFrozen(verdict) && Object.isFrozen(verdict.reasons), fixture.id);
    assert.equal(JSON.stringify(input), before, fixture.id + ' gate is read-only');
    if (fixture.expected === 'active') {
      // The exact draft reasons are pinned by the first gate test; only the decision is
      // duplicated here so a reason-only mutation still has exactly one red test.
      assert.equal(verdict.decision, 'draft', fixture.id + ' assigned positive must be advisory draft');
      assert.ok(verdict.reasons.length > 0, fixture.id);
      seen.draft += 1;
    } else if (fixture.expected === 'conditional-dormant') {
      assert.deepEqual(verdict, {
        decision: 'dormant', reasons: ['conditional-review'], policyVersion: 'rule-gate-v2',
      }, fixture.id + ' must wait for human review');
      seen.conditional += 1;
    } else {
      assert.deepEqual(verdict, {
        decision: 'dormant', reasons: ['weak-user-attribution'], policyVersion: 'rule-gate-v2',
      }, fixture.id + ' must never be claimed');
      seen.weak += 1;
    }
  }
  assert.deepEqual(seen, { draft: 9, conditional: 11, weak: 29 });
  const strong = candidate({ data: { ...BASE.data, conditional: true } });
  assert.deepEqual(b.pack.assessGate(strong), {
    decision: 'dormant', reasons: ['conditional-review'], policyVersion: 'rule-gate-v2',
  }, 'a conditional flag can only downgrade, never auto-activate');
  const l2Data = { title: 'S1 fix3', text: S1_REVIEW_FIX3_FIXTURES.find((item) => item.id === 'zh-explicit-when').text };
  assert.deepEqual(b.pack.assessGate(candidate({ data: { ...l2Data, conditional: false } })), {
    decision: 'dormant', reasons: ['conditional-review'], policyVersion: 'rule-gate-v2',
  }, 'omitting or forging conditional:false cannot bypass L2');
  assert.deepEqual(b.pack.assessGate(candidate({ operation: 'update', data: l2Data })), {
    decision: 'dormant', reasons: ['operation-not-remember', 'conditional-review'], policyVersion: 'rule-gate-v2',
  }, 'unsupported operations never become active and keep the conditional reason');
  assert.equal(b.pack.list().length, 0, 'gate matrix writes no rule nodes');
});