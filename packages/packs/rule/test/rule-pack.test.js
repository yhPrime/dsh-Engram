// Rule Pack unit contract: own type/schema, real write-gate lifecycle, switches and plugin registration.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as rulesModule from '../src/index.js';
import {
  RulePack, RulePackError, RULE_TYPE_ID, RULE_SCHEMA_VERSION, RULE_TYPE_DEFINITION, RULE_SWITCHES,
  RULE_PACK_SERVICE, registerRuleDefinition,
} from '../src/index.js';
import { RULE_PACK_METHODS, RULE_PACK_CONTRACT, ruleConfirmationDigest } from 'engram-contracts';
import { bootRule } from './helpers.js';

const valid = (text = '用户明确要求：所有回答先给结论。', title = '回答格式') => ({ text, title });
const ruleError = (code) => (error) => error instanceof RulePackError && error.code === code;
const digestOf = (node) => ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data });
const gateError = (code) => (error) => error && error.code === code;

test('exports the minimal Rule Pack surface with frozen own type definition, switches and contract table', () => {
  assert.equal(RULE_TYPE_ID, 'rule.directive');
  assert.equal(RULE_SCHEMA_VERSION, 2);
  assert.equal(RULE_TYPE_DEFINITION.owner, 'rule-pack');
  assert.deepEqual(Object.keys(RULE_TYPE_DEFINITION).sort(), ['initialState', 'owner', 'schema', 'schemaVersion', 'states', 'transitions', 'typeId'].sort());
  assert.deepEqual([...RULE_TYPE_DEFINITION.states], ['draft', 'active', 'superseded', 'retired']);
  assert.equal(RULE_TYPE_DEFINITION.initialState, 'draft');
  assert.deepEqual(RULE_TYPE_DEFINITION.transitions, {
    draft: ['active', 'retired'], active: ['superseded', 'retired'],
  });
  assert.equal(RULE_TYPE_DEFINITION.transitions.superseded, undefined);
  assert.equal(RULE_TYPE_DEFINITION.transitions.retired, undefined);
  assert.deepEqual(RULE_TYPE_DEFINITION.schema.required, ['text', 'title']);
  assert.equal(RULE_TYPE_DEFINITION.schema.additionalProperties, false);
  assert.deepEqual(Object.keys(RULE_TYPE_DEFINITION.schema.properties).sort(), ['conditional', 'environment', 'proposedRecall', 'recall', 'scope', 'text', 'title', 'validFrom', 'validUntil'].sort());
  assert.deepEqual(RULE_TYPE_DEFINITION.schema.properties.conditional, { type: 'boolean' });
  assert.equal(RULE_TYPE_DEFINITION.schema.properties.recall.additionalProperties, false);
  assert.deepEqual(Object.keys(RULE_TYPE_DEFINITION.schema.properties.recall.properties).sort(), ['positions', 'sessionId', 'text']);
  assert.deepEqual(Object.keys(RULE_TYPE_DEFINITION.schema.properties.proposedRecall.properties).sort(), ['positions', 'text']);
  assert.equal(rulesModule.RULE_LEGACY_TYPE_DEFINITION.schemaVersion, 1);
  assert.equal(Object.hasOwn(rulesModule.RULE_LEGACY_TYPE_DEFINITION.schema.properties, 'recall'), false);
  assert.equal(RULE_TYPE_DEFINITION.schema.properties.text.maxLength, 4000);
  assert.equal(RULE_TYPE_DEFINITION.schema.properties.title.maxLength, 120);
  assert.equal(RULE_TYPE_DEFINITION.schema.properties.scope.maxLength, 160);
  assert.equal(RULE_TYPE_DEFINITION.schema.properties.environment.maxLength, 160);
  assert.deepEqual(RULE_TYPE_DEFINITION.schema.properties.validFrom, { type: 'string', pattern: RULE_TYPE_DEFINITION.schema.properties.validUntil.pattern });
  for (const value of [RULE_TYPE_DEFINITION, RULE_TYPE_DEFINITION.schema, RULE_TYPE_DEFINITION.transitions, RULE_SWITCHES, RULE_PACK_METHODS, RULE_PACK_CONTRACT]) {
    assert.ok(Object.isFrozen(value));
  }
  assert.deepEqual(RULE_PACK_CONTRACT, { id: 'engram.rule', version: '1.0.0' });
  assert.deepEqual([...RULE_PACK_METHODS], ['capture', 'get', 'list', 'activate', 'retire', 'assessGate', 'claim']);
  assert.deepEqual(Object.getOwnPropertyNames(RulePack.prototype).sort(), ['constructor', ...RULE_PACK_METHODS].sort());
  assert.equal('default' in rulesModule, false);
  const expectedExports = [
    'RulePack', 'RulePackError', 'RuleClaimExtractor', 'claimRuleCandidates', 'classifyRuleClaim',
    'RULE_TYPE_ID', 'RULE_SCHEMA_VERSION', 'RULE_TYPE_DEFINITION', 'RULE_SWITCHES', 'RULE_GATE_POLICY_VERSION',
    'RULE_CLAIM_EVIDENCE', 'RULE_CLAIM_EXTRACTOR_ID', 'RULE_CLAIM_POLICY_VERSION',
    'rulePackPlugin', 'RULE_PACK_SERVICE', 'registerRuleDefinition',
    'RULE_LEGACY_SCHEMA_VERSION', 'RULE_SUPPORTED_SCHEMA_VERSIONS', 'RULE_LEGACY_TYPE_DEFINITION',
    'RULE_RECALL_TEXT_MAX', 'RULE_RECALL_SESSION_ID_MAX', 'validateRuleRecall', 'validateProposedRecall',
    'RULE_RECALL_POSITIONS', 'RULE_RECALL_TIERS', 'RULE_RECALL_TIER_LABELS', 'deriveRuleRecallTier',
    'RULE_GOVERNANCE_POLICY_VERSION', 'RULE_SYSTEM_PROPOSAL_COOLDOWN_MS', 'normalizeRuleTopicText',
    'ruleTopicKey', 'ruleOpenDraftConflict', 'ruleProposalCooldown', 'ruleProposalTierProtected',
  ].sort();
  assert.deepEqual(Object.keys(rulesModule).sort(), expectedExports);
  assert.deepEqual(RULE_SWITCHES.map((entry) => entry.id), ['rule.pack', 'rule.capture', 'rule.review', 'rule.lifecycle']);
  assert.ok(RULE_SWITCHES.every((entry) => entry.owner === 'rule-pack' && entry.default === true));
});

test('plugin registers rulePack, switches and definition idempotently; a foreign definition conflicts closed', async (t) => {
  const b = await bootRule(t);
  assert.equal(RULE_PACK_SERVICE, 'rulePack');
  assert.ok(b.pack instanceof RulePack);
  assert.deepEqual(b.schemas.get(RULE_TYPE_ID, RULE_SCHEMA_VERSION), RULE_TYPE_DEFINITION);
  assert.equal(b.switches.isEnabled('rule.pack'), true);
  assert.equal(b.switches.isEnabled('rule.capture'), true);
  assert.equal(b.switches.isEnabled('rule.review'), true);
  assert.equal(b.switches.isEnabled('rule.lifecycle'), true);
  assert.doesNotThrow(() => registerRuleDefinition(b.schemas, b.switches));
  assert.throws(() => new RulePack({}), ruleError('RULE_INVALID'));

  const b2 = await bootRule(t, { rule: false });
  b2.schemas.register({
    typeId: RULE_TYPE_ID, schemaVersion: RULE_SCHEMA_VERSION, owner: 'foreign-owner',
    schema: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', minLength: 1 } } },
    states: ['draft'], initialState: 'draft', transitions: {},
  });
  assert.throws(() => registerRuleDefinition(b2.schemas, b2.switches), (error) => error instanceof RulePackError
    && error.code === 'RULE_SCHEMA_CONFLICT' && !String(error.message).includes('foreign-owner'));
  assert.equal(b2.schemas.get(RULE_TYPE_ID, RULE_SCHEMA_VERSION).owner, 'foreign-owner', 'conflict must not replace another owner');
});

test('capture writes a draft rule.directive through write-gate with required text/title and optional context fields', async (t) => {
  const b = await bootRule(t);
  const minimal = b.pack.capture(valid());
  assert.match(minimal.id, /^[0-9a-f-]{36}$/u);
  assert.equal(minimal.typeId, RULE_TYPE_ID);
  assert.equal(minimal.schemaVersion, RULE_SCHEMA_VERSION);
  assert.equal(minimal.state, 'draft');
  assert.equal(minimal.revision, 1);
  assert.deepEqual(minimal.data, valid());
  assert.equal(b.pack.get(minimal.id).id, minimal.id);
  const full = {
    text: ' 用户明确要求：输出使用 UTF-8。 ', title: ' 编码要求 ', scope: ' project ', environment: 'production',
    validFrom: '2026-12-24T12:00:00.123456789+08:00', validUntil: '2027-12-24T12:00:00Z',
  };
  const stored = b.pack.capture(full);
  assert.deepEqual(stored.data, {
    text: full.text, title: full.title, scope: full.scope, environment: full.environment,
    validFrom: full.validFrom, validUntil: full.validUntil,
  }, 'pack stores caller data verbatim; strict nonblank is validation, not silent rewriting');
  assert.equal(b.pack.list().length, 2);
  assert.deepEqual(b.pack.list({ state: 'draft', scope: ' project ', environment: 'production' }).map((n) => n.id), [stored.id]);
  assert.deepEqual(b.pack.list({ scope: 'missing' }), []);
  assert.equal(b.pack.list({ limit: 1 }).length, 1);
  const conditionalDraft = b.pack.capture({ ...valid('用户要求：只要开始构建就先跑测试。', '条件草稿'), conditional: true });
  assert.equal(conditionalDraft.state, 'draft', 'manual capture never activates, even with the conditional marker');
  assert.equal(conditionalDraft.data.conditional, true);
  assert.equal(b.pack.list().length, 3);
  assert.throws(() => b.pack.get('missing'), ruleError('RULE_NODE_NOT_FOUND'));
  assert.throws(() => b.pack.get(''), ruleError('RULE_INVALID'));
});

test('schema validation fails closed: missing/blank fields, unknown fields, length edges and strict ISO instants', async (t) => {
  const b = await bootRule(t);
  const invalidData = [
    {}, { text: '用户明确要求：x' }, { title: '缺少正文' }, { text: '', title: 't' }, { text: '   \n\t', title: 't' },
    { text: '用户明确要求：x', title: '' }, { text: '用户明确要求：x', title: '  \n' },
    { ...valid(), title: 42 }, { ...valid(), text: ['x'] },
    { ...valid(), scope: '' }, { ...valid(), scope: '   ' }, { ...valid(), scope: 'x'.repeat(161) },
    { ...valid(), environment: '' }, { ...valid(), environment: 'x'.repeat(161) },
    { ...valid(), title: 'x'.repeat(121) }, { ...valid(), text: 'x'.repeat(4001) },
    { ...valid(), title: '\u3000' },
    { ...valid(), conditional: 'yes' }, { ...valid(), conditional: 1 }, { ...valid(), conditional: null },
  ];
  for (const data of invalidData) {
    assert.throws(() => b.pack.capture(data), gateError('WRITE_VALIDATION_FAILED'), JSON.stringify(data));
  }
  const invalidValidity = [
    { validFrom: '2026-12-24' }, { validFrom: '2026-02-30T12:00:00Z' }, { validFrom: '2026-12-24T24:00:00Z' },
    { validFrom: '2026-12-24T12:00:00' }, { validFrom: '2026-12-24T12:00:00.1234567890Z' },
    { validFrom: '2026-12-24T12:00:00+24:00' }, { validUntil: 'not-a-date' }, { validUntil: 42 },
    { validFrom: '2026-12-24T12:00:00Z', validUntil: '2026-12-24T12:00:00Z' },
    { validFrom: '2027-01-01T00:00:00+08:00', validUntil: '2026-12-31T15:00:00Z' },
  ];
  for (const validity of invalidValidity) {
    assert.throws(() => b.pack.capture({ ...valid(), ...validity }), ruleError('RULE_INVALID'), JSON.stringify(validity));
  }
  for (const extra of [{ extra: true }, { kind: 'rule' }, { theme: 'x' }, { confidence: 1 }, { tier: 'constitution' }, { weight: 2 }, { stability: 'stable' }]) {
    assert.throws(() => b.pack.capture({ ...valid(), ...extra }), gateError('WRITE_VALIDATION_FAILED'), JSON.stringify(extra));
  }
  assert.throws(() => b.pack.capture(null), ruleError('RULE_INVALID'));
  assert.equal(b.graph.listNodes({ typeId: RULE_TYPE_ID }).length, 0, 'no invalid capture may write a node');
  assert.equal(b.gate.listCommands().length, 0, 'no invalid capture may occupy a write command');

  const max = b.pack.capture({ text: '用户明确要求：' + '😀'.repeat(3993), title: '题'.repeat(120), scope: '范'.repeat(160) });
  assert.equal([...max.data.text].length, 4000);
  assert.equal([...max.data.title].length, 120);
  assert.equal([...max.data.scope].length, 160);
});

test('feature switches refuse capture/review/lifecycle writes and pack-off cascades; nothing is written when refused', async (t) => {
  const b = await bootRule(t);
  b.switches.setEnabled('rule.capture', false);
  assert.throws(() => b.pack.capture(valid()), ruleError('RULE_FEATURE_DISABLED'));
  assert.equal(b.graph.listNodes({ typeId: RULE_TYPE_ID }).length, 0);
  b.switches.setEnabled('rule.capture', true);
  const draft = b.pack.capture({ ...valid(), recall: { positions: ['topic-hit'], text: '主题命中时召回这条规则' } });
  b.switches.setEnabled('rule.review', false);
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice' }), ruleError('RULE_FEATURE_DISABLED'));
  assert.equal(b.pack.get(draft.id).state, 'draft');
  b.switches.setEnabled('rule.review', true);
  const active = b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(draft) });
  b.switches.setEnabled('rule.lifecycle', false);
  assert.throws(() => b.pack.retire({ nodeId: draft.id, expectedRevision: active.revision }), ruleError('RULE_FEATURE_DISABLED'));
  assert.equal(b.pack.get(draft.id).state, 'active');
  b.switches.setEnabled('rule.lifecycle', true);
  b.switches.setEnabled('rule.pack', false);
  for (const fn of [
    () => b.pack.capture(valid('用户明确要求：另一条。', '另一条')),
    () => b.pack.activate({ nodeId: draft.id, expectedRevision: active.revision, reviewer: 'alice', confirmationDigest: digestOf(draft) }),
    () => b.pack.retire({ nodeId: draft.id, expectedRevision: active.revision }),
  ]) assert.throws(fn, ruleError('RULE_FEATURE_DISABLED'));
  assert.equal(b.pack.get(draft.id).state, 'active');
  b.switches.setEnabled('rule.pack', true);
  assert.equal(b.pack.capture(valid('用户明确要求：开关恢复后可写。', '恢复')).state, 'draft');
});

test('activate/retire follow draft→active→retired, require a reviewer for activation and record governance review', async (t) => {
  const b = await bootRule(t);
  const draft = b.pack.capture({ ...valid(), recall: { positions: ['task-before'], text: '任务前召回这条规则' } });
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1 }), ruleError('RULE_REVIEW_REQUIRED'));
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: '   ' }), ruleError('RULE_REVIEW_REQUIRED'));
  assert.equal(b.pack.get(draft.id).state, 'draft');
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 0);
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', extra: true }), ruleError('RULE_INVALID'));
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 2, reviewer: 'alice', confirmationDigest: digestOf(draft) }), ruleError('RULE_CONFIRMATION_STALE'));
  const activeInput = { nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', note: 'reviewed claim', confirmationDigest: digestOf(draft) };
  const active = b.pack.activate(activeInput);
  assert.equal(active.state, 'active');
  assert.equal(active.revision, 2);
  assert.equal(active.typeId, RULE_TYPE_ID);
  const reviews = b.governance.listReviews({ nodeId: draft.id });
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].decision, 'approve');
  assert.equal(reviews[0].reviewer, 'alice');
  assert.equal(JSON.parse(reviews[0].note).kind, 'rule.activation-confirmation');
  const retried = b.pack.activate(activeInput);
  assert.equal(retried.state, 'active');
  assert.equal(retried.revision, active.revision);
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 1, 'same-request retry returns the existing confirmation');
  assert.throws(() => b.pack.activate({ ...activeInput, reviewer: 'bob' }), ruleError('RULE_CONFIRMATION_CONFLICT'));
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 1, 'different confirmation must not add a review');
  assert.throws(() => b.pack.retire({ nodeId: draft.id, expectedRevision: 2, extra: true }), ruleError('RULE_INVALID'));
  const retired = b.pack.retire({ nodeId: draft.id, expectedRevision: 2, reason: 'obsolete' });
  assert.equal(retired.state, 'retired');
  assert.equal(retired.revision, 3);
  assert.equal(b.pack.list({ state: 'retired' }).length, 1);
  assert.throws(() => b.pack.retire({ nodeId: draft.id, expectedRevision: 3 }), ruleError('RULE_STATE_INVALID'));
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 3, reviewer: 'bob', confirmationDigest: digestOf(draft) }), ruleError('RULE_STATE_INVALID'));
  assert.equal(b.pack.get(draft.id).state, 'retired');

  const direct = b.pack.capture(valid('用户明确要求：可直接归档草稿。', '归档草稿'));
  const directRetired = b.pack.retire({ nodeId: direct.id, expectedRevision: 1 });
  assert.equal(directRetired.state, 'retired');
  assert.equal(b.pack.list({ state: 'active' }).length, 0, 'the directly retired draft never became active');
});

test('superseded is a terminal state reachable only through the type transition table; RulePack getters reject foreign types', async (t) => {
  const b = await bootRule(t, { memory: true });
  const old = b.pack.capture({ ...valid(), recall: { positions: ['this-session'], text: '本会话内召回这条规则' } }, { sessionId: 'rule-pack-test-session' });
  const active = b.pack.activate({ nodeId: old.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(old) });
  const superseded = b.gate.submit({ kind: 'node.transition', nodeId: old.id, expectedRevision: active.revision, toState: 'superseded', actor: 'test' });
  assert.equal(superseded.state, 'superseded');
  assert.throws(() => b.pack.retire({ nodeId: old.id, expectedRevision: superseded.revision }), ruleError('RULE_STATE_INVALID'));
  assert.throws(() => b.gate.submit({ kind: 'node.transition', nodeId: old.id, expectedRevision: superseded.revision, toState: 'retired', actor: 'test' }), gateError('WRITE_TRANSITION_DENIED'));
  assert.throws(() => b.gate.submit({ kind: 'node.transition', nodeId: old.id, expectedRevision: superseded.revision, toState: 'active', actor: 'test' }), gateError('WRITE_TRANSITION_DENIED'));
  assert.equal(b.pack.list({ state: 'superseded' }).length, 1);
  const memoryNode = b.memory.capture({ text: '用户喜欢简洁的回答。', kind: 'preference' });
  assert.throws(() => b.pack.get(memoryNode.id), (error) => error instanceof RulePackError && error.code === 'RULE_WRONG_TYPE'
    && error.details.typeId === 'memory.fact');
  assert.equal(b.pack.list().some((node) => node.id === memoryNode.id), false, 'rule list never returns a memory.fact node');
  assert.throws(() => b.pack.list({ state: '  ' }), ruleError('RULE_INVALID'));
  assert.throws(() => b.pack.list({ limit: 0 }), ruleError('RULE_INVALID'));
  assert.throws(() => b.pack.list(null), ruleError('RULE_INVALID'));
});