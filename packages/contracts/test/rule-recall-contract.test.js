// M7.2a1 contracts: recall position vocabulary and read-only tier derivation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RULE_RECALL_POSITIONS, RULE_RECALL_TIERS, RULE_RECALL_TIER_LABELS, deriveRuleRecallTier,
} from '../src/index.js';

test('recall positions and tier tables expose the exact frozen four-position vocabulary', () => {
  assert.deepEqual([...RULE_RECALL_POSITIONS], ['session-assembly', 'task-before', 'topic-hit', 'this-session']);
  assert.deepEqual(Object.keys(RULE_RECALL_TIERS), [...RULE_RECALL_POSITIONS]);
  assert.deepEqual([...new Set(Object.values(RULE_RECALL_TIERS))].sort(), ['constitution', 'large', 'session', 'small']);
  assert.deepEqual([...new Set(Object.values(RULE_RECALL_TIER_LABELS))].sort(), ['宪法级', '大规则', '单会话', '小规则'].sort());
  for (const value of [RULE_RECALL_POSITIONS, RULE_RECALL_TIERS, RULE_RECALL_TIER_LABELS]) {
    assert.ok(Object.isFrozen(value));
    assert.throws(() => { if (Array.isArray(value)) value.push('extra'); else value.extra = 'tier'; }, TypeError);
  }
  assert.equal(Object.keys(RULE_RECALL_TIERS).some((key) => ['tier', 'weight', 'stability'].includes(key)), false);
});

test('each single recall position maps to its one read-only tier', () => {
  const rows = [
    ['session-assembly', 'constitution', '宪法级'],
    ['task-before', 'large', '大规则'],
    ['topic-hit', 'small', '小规则'],
    ['this-session', 'session', '单会话'],
  ];
  for (const [position, tier, label] of rows) {
    assert.equal(RULE_RECALL_TIERS[position], tier);
    assert.equal(RULE_RECALL_TIER_LABELS[tier], label);
    assert.equal(deriveRuleRecallTier([position]), tier);
  }
});

test('multi-position derivation is order independent and this-session takes precedence', () => {
  assert.equal(deriveRuleRecallTier(['session-assembly', 'topic-hit']), 'constitution');
  assert.equal(deriveRuleRecallTier(['topic-hit', 'session-assembly']), 'constitution');
  assert.equal(deriveRuleRecallTier(['task-before', 'topic-hit']), 'large');
  assert.equal(deriveRuleRecallTier(['topic-hit', 'task-before']), 'large');
  assert.equal(deriveRuleRecallTier(['this-session', 'session-assembly', 'task-before', 'topic-hit']), 'session');
  assert.equal(deriveRuleRecallTier(['session-assembly', 'this-session']), 'session');
  assert.equal(deriveRuleRecallTier(['topic-hit', 'topic-hit']), 'small');
  const input = ['topic-hit', 'session-assembly'];
  const before = JSON.stringify(input);
  assert.equal(deriveRuleRecallTier(input), 'constitution');
  assert.equal(JSON.stringify(input), before, 'derivation never mutates its input');
});

test('empty, non-array, unknown or non-string positions derive null and the label table is frozen', () => {
  for (const input of [undefined, null, [], 'session-assembly', {}, ['unknown'], ['topic-hit', 'unknown'], [1], [null], ['topic-hit', 7]]) {
    assert.equal(deriveRuleRecallTier(input), null, JSON.stringify(input));
  }
  assert.ok(Object.isFrozen(RULE_RECALL_TIER_LABELS));
  assert.throws(() => { RULE_RECALL_TIER_LABELS.constitution = 'x'; }, TypeError);
  assert.equal(RULE_RECALL_TIER_LABELS.constitution, '宪法级');
});
