// M7.2a1: rule.directive@2 recall schema, @1 read-only compatibility and rule-gate recall semantics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ruleConfirmationDigest, deriveRuleRecallTier } from 'engram-contracts';
import {
  RulePackError, RULE_TYPE_ID, RULE_SCHEMA_VERSION, RULE_LEGACY_SCHEMA_VERSION, RULE_SUPPORTED_SCHEMA_VERSIONS,
  RULE_TYPE_DEFINITION, RULE_LEGACY_TYPE_DEFINITION, RULE_RECALL_POSITIONS, RULE_RECALL_TEXT_MAX,
  RULE_RECALL_SESSION_ID_MAX, validateRuleRecall, validateProposedRecall, registerRuleDefinition,
} from '../src/index.js';
import { bootRule } from './helpers.js';

const ruleError = (code) => (error) => error instanceof RulePackError && error.code === code;
const digestOf = (node) => ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data });
const BASE = { title: '回答格式', text: '用户明确要求：所有回答先给结论。' };
const RECALL = { positions: ['topic-hit'], text: '讨论回答格式或要求先给结论时召回' };

test('plugin registers rule.directive@1 and @2 idempotently, latest is @2, and each version conflicts closed', async (t) => {
  const b = await bootRule(t);
  assert.deepEqual(b.schemas.list(RULE_TYPE_ID).map((d) => d.schemaVersion), [1, 2]);
  assert.deepEqual([...RULE_SUPPORTED_SCHEMA_VERSIONS], [1, 2]);
  assert.ok(Object.isFrozen(RULE_SUPPORTED_SCHEMA_VERSIONS));
  assert.equal(RULE_SCHEMA_VERSION, 2);
  assert.equal(RULE_LEGACY_SCHEMA_VERSION, 1);
  assert.equal(b.schemas.latest(RULE_TYPE_ID).schemaVersion, 2);
  assert.deepEqual(b.schemas.get(RULE_TYPE_ID, 1), RULE_LEGACY_TYPE_DEFINITION);
  assert.deepEqual(b.schemas.get(RULE_TYPE_ID, 2), RULE_TYPE_DEFINITION);
  assert.doesNotThrow(() => registerRuleDefinition(b.schemas, b.switches));
  assert.deepEqual(b.schemas.list(RULE_TYPE_ID).map((d) => d.schemaVersion), [1, 2], 'idempotent re-registration');
  for (const definition of [RULE_LEGACY_TYPE_DEFINITION, RULE_TYPE_DEFINITION]) {
    assert.deepEqual(definition.states, ['draft', 'active', 'superseded', 'retired']);
    assert.equal(definition.initialState, 'draft');
    assert.deepEqual(definition.transitions, { draft: ['active', 'retired'], active: ['superseded', 'retired'] });
    assert.equal(definition.transitions.superseded, undefined);
    assert.equal(definition.transitions.retired, undefined);
  }
  for (const version of [1, 2]) {
    const c = await bootRule(t, { rule: false });
    const foreign = structuredClone(version === 1 ? RULE_LEGACY_TYPE_DEFINITION : RULE_TYPE_DEFINITION);
    foreign.owner = 'foreign-owner';
    c.schemas.register(foreign);
    assert.throws(() => registerRuleDefinition(c.schemas, c.switches), (error) => error instanceof RulePackError
      && error.code === 'RULE_SCHEMA_CONFLICT' && error.message.includes('@' + version));
    assert.equal(c.schemas.get(RULE_TYPE_ID, version).owner, 'foreign-owner', 'conflict is never replaced');
    assert.equal(c.schemas.has(RULE_TYPE_ID, version === 1 ? 2 : 1), false, 'no partial registration after conflict');
  }
});

test('@2 top-level fields and recall sub-objects are closed; tier/weight/stability fail schema validation', async (t) => {
  const b = await bootRule(t);
  assert.deepEqual(Object.keys(RULE_TYPE_DEFINITION.schema.properties).sort(),
    ['conditional', 'environment', 'proposedRecall', 'recall', 'scope', 'text', 'title', 'validFrom', 'validUntil'].sort());
  const recallSchema = RULE_TYPE_DEFINITION.schema.properties.recall;
  assert.equal(recallSchema.additionalProperties, false);
  assert.deepEqual([...recallSchema.required], ['positions', 'text']);
  assert.deepEqual(Object.keys(recallSchema.properties).sort(), ['positions', 'sessionId', 'text']);
  assert.deepEqual(recallSchema.properties.positions.items.enum, [...RULE_RECALL_POSITIONS]);
  assert.deepEqual([recallSchema.properties.positions.minItems, recallSchema.properties.positions.maxItems], [1, 4]);
  assert.deepEqual([recallSchema.properties.text.minLength, recallSchema.properties.text.maxLength], [1, RULE_RECALL_TEXT_MAX]);
  assert.deepEqual([recallSchema.properties.sessionId.minLength, recallSchema.properties.sessionId.maxLength], [1, RULE_RECALL_SESSION_ID_MAX]);
  const proposedSchema = RULE_TYPE_DEFINITION.schema.properties.proposedRecall;
  assert.equal(proposedSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(proposedSchema.properties).sort(), ['positions', 'text'], 'proposedRecall never carries sessionId');
  for (const extra of [{ tier: 'constitution' }, { weight: 9 }, { stability: 'stable' }]) {
    assert.throws(() => b.pack.capture({ ...BASE, ...extra }), (error) => error && error.code === 'WRITE_VALIDATION_FAILED', Object.keys(extra)[0]);
  }
  assert.ok(b.schemas.validate({ ...BASE, recall: { ...RECALL, extra: true } }, RULE_TYPE_ID, 2).some((issue) => issue.includes('not allowed')));
  assert.throws(() => b.pack.capture({ ...BASE, recall: { ...RECALL, extra: true } }), ruleError('RULE_RECALL_INVALID'));
  assert.equal(b.pack.list().length, 0, 'no rejected write creates a node');
});

test('capture without recall creates an @2 draft with data verbatim and no derived tier field', async (t) => {
  const b = await bootRule(t);
  const node = b.pack.capture(BASE);
  assert.equal(node.typeId, RULE_TYPE_ID);
  assert.equal(node.schemaVersion, RULE_SCHEMA_VERSION);
  assert.equal(node.state, 'draft');
  assert.equal(node.revision, 1);
  assert.deepEqual(node.data, BASE);
  for (const field of ['recall', 'proposedRecall', 'tier', 'weight', 'stability', 'recallTier']) assert.equal(Object.hasOwn(node.data, field), false, field);
  assert.deepEqual(b.pack.get(node.id).data, BASE);
});

test('recall positions/text boundaries, duplicate rejection, unknown keys and proposedRecall restrictions fail closed', async (t) => {
  const b = await bootRule(t);
  const good800 = b.pack.capture({ title: '800 码点', text: BASE.text, recall: { positions: ['task-before'], text: '😀'.repeat(800) } });
  assert.equal([...good800.data.recall.text].length, 800);
  const allFour = b.pack.capture({ title: '四个位置', text: BASE.text, recall: { positions: [...RULE_RECALL_POSITIONS], text: '任务开始前以及主题命中时召回，含本会话专属。' } }, { sessionId: 'sess-four' });
  assert.deepEqual(allFour.data.recall.positions, [...RULE_RECALL_POSITIONS]);
  assert.equal(validateRuleRecall(allFour.data.recall), true);
  assert.equal(validateProposedRecall({ positions: ['topic-hit'], text: 'x' }), true);
  const before = b.pack.list().length;
  assert.equal(before, 2);
  const badRecalls = [
    { positions: [], text: '空位置' },
    { positions: ['topic-hit', 'topic-hit'], text: '重复位置' },
    { positions: ['unknown'], text: '未知位置' },
    { positions: ['topic-hit', 'session-assembly', 'task-before', 'topic-hit'], text: '超过四个' },
    { positions: ['topic-hit'], text: '' },
    { positions: ['topic-hit'], text: '   \n\t' },
    { positions: ['topic-hit'], text: 'x'.repeat(801) },
    { positions: ['topic-hit'], text: 'x', extra: true },
  ];
  for (const recall of badRecalls) {
    assert.throws(() => b.pack.capture({ ...BASE, recall }), ruleError('RULE_RECALL_INVALID'), JSON.stringify(recall).slice(0, 80));
    assert.equal(validateRuleRecall(recall), false);
  }
  assert.throws(() => b.pack.capture({ ...BASE, recall: { ...RECALL, text: 7 } }), ruleError('RULE_RECALL_INVALID'));
  const badProposed = [
    { positions: ['topic-hit'], text: 'x', sessionId: 'forged' },
    { positions: ['topic-hit'], text: '   ' },
    { positions: ['topic-hit'], text: 'x'.repeat(801) },
    { positions: ['topic-hit'], text: 'x', extra: 1 },
  ];
  for (const proposedRecall of badProposed) {
    assert.throws(() => b.pack.capture({ ...BASE, proposedRecall }), ruleError('RULE_RECALL_INVALID'), JSON.stringify(proposedRecall).slice(0, 80));
  }
  assert.equal(b.pack.list().length, before, 'all rejected recalls leave no new node');
});

test('this-session recall binds a trusted context sessionId and never accepts a caller-supplied one', async (t) => {
  const b = await bootRule(t);
  const input = { ...BASE, recall: { positions: ['this-session'], text: '仅在本会话中召回' } };
  const inputJson = JSON.stringify(input);
  assert.throws(() => b.pack.capture(input), ruleError('RULE_RECALL_INVALID'));
  for (const context of [undefined, null, {}, { sessionId: '' }, { sessionId: '   ' }, { sessionId: 's\n1' }, { sessionId: 's'.repeat(257) }, 'sess']) {
    assert.throws(() => b.pack.capture(input, context), ruleError('RULE_RECALL_INVALID'), JSON.stringify(context));
  }
  const withContext = b.pack.capture(input, { sessionId: 'sess-123' });
  assert.deepEqual(withContext.data.recall, { positions: ['this-session'], text: '仅在本会话中召回', sessionId: 'sess-123' });
  assert.equal(JSON.stringify(input), inputJson, 'capture never mutates input or injects into it');
  const maxId = 's'.repeat(RULE_RECALL_SESSION_ID_MAX);
  assert.equal(b.pack.capture({ ...BASE, title: '最长会话', recall: { positions: ['this-session'], text: '最长编号' } }, { sessionId: maxId }).data.recall.sessionId, maxId);
  assert.throws(() => b.pack.capture({ ...input, recall: { ...input.recall, sessionId: 'forged' } }, { sessionId: 'trusted' }), ruleError('RULE_RECALL_INVALID'));
  assert.throws(() => b.pack.capture({ ...BASE, recall: { ...RECALL, sessionId: 'trusted' } }, { sessionId: 'trusted' }), ruleError('RULE_RECALL_INVALID'));
  const suggested = b.pack.capture({ ...BASE, title: '建议会话', proposedRecall: { positions: ['this-session'], text: '建议占位' } }, { sessionId: 'trusted' });
  assert.deepEqual(suggested.data.proposedRecall, { positions: ['this-session'], text: '建议占位' }, 'proposedRecall never receives the trusted sessionId and never becomes recall');
  assert.equal(Object.hasOwn(suggested.data, 'recall'), false);
});

test('activation rejects missing recall, proposedRecall-only and malformed stored recall before any review write', async (t) => {
  const b = await bootRule(t);
  const missing = b.pack.capture({ ...BASE, title: '缺召回草稿' });
  assert.throws(() => b.pack.activate({ nodeId: missing.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(missing) }), ruleError('RULE_RECALL_REQUIRED'));
  assert.equal(b.pack.get(missing.id).state, 'draft'); assert.equal(b.pack.get(missing.id).revision, 1);
  assert.equal(b.governance.listReviews({ nodeId: missing.id }).length, 0);
  const proposedOnly = b.pack.capture({ ...BASE, title: '只有建议', proposedRecall: { positions: ['task-before'], text: '建议，不是用户确认的召回' } });
  assert.throws(() => b.pack.activate({ nodeId: proposedOnly.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(proposedOnly) }), ruleError('RULE_RECALL_REQUIRED'));
  const malformed = [
    { positions: ['topic-hit', 'topic-hit'], text: '重复位置由语义层拒绝' },
    { positions: ['this-session'], text: '缺 sessionId 的会话规则' },
    { positions: ['topic-hit'], text: '不得携带 sessionId', sessionId: 'sess-x' },
    { positions: ['this-session'], text: '控制字符会话', sessionId: 'bad\nid' },
  ];
  let index = 0;
  for (const recall of malformed) {
    const node = b.gate.submit({ kind: 'node.create', typeId: RULE_TYPE_ID, schemaVersion: 2, data: { title: '语义坏草稿 ' + index++, text: BASE.text, recall } });
    assert.equal(node.state, 'draft');
    assert.throws(() => b.pack.activate({ nodeId: node.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(node) }), ruleError('RULE_RECALL_INVALID'), JSON.stringify(recall));
    assert.equal(b.pack.get(node.id).state, 'draft'); assert.equal(b.pack.get(node.id).revision, 1);
    assert.equal(b.governance.listReviews({ nodeId: node.id }).length, 0, 'bad recall writes no approval');
  }
  assert.equal(b.governance.listReviews({ nodeId: missing.id }).length, 0);
});

test('a complete valid recall activates with the A3 confirmation and keeps the four-state lifecycle intact', async (t) => {
  const b = await bootRule(t);
  const data = { ...BASE, title: '有效召回', text: '用户明确要求：交付前必须核对。', recall: { positions: ['task-before', 'topic-hit'], text: '准备任务前或主题涉及交付核对时召回' } };
  const draft = b.pack.capture(data);
  const active = b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(draft), note: 'reviewed recall' });
  assert.equal(active.state, 'active'); assert.equal(active.revision, 2); assert.equal(active.schemaVersion, 2);
  assert.deepEqual(active.data, data);
  for (const field of ['tier', 'weight', 'stability', 'recallTier']) assert.equal(Object.hasOwn(active.data, field), false, field);
  assert.equal(deriveRuleRecallTier(active.data.recall.positions), 'large');
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 1);
  const superseded = b.gate.submit({ kind: 'node.transition', nodeId: draft.id, expectedRevision: 2, toState: 'superseded', actor: 'test' });
  assert.equal(superseded.state, 'superseded'); assert.equal(superseded.revision, 3);
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 3, reviewer: 'alice', confirmationDigest: digestOf(superseded) }), ruleError('RULE_STATE_INVALID'));
  const draft2 = b.pack.capture({ ...data, title: '可退役', recall: { positions: ['topic-hit'], text: '主题命中时候选' } });
  const active2 = b.pack.activate({ nodeId: draft2.id, expectedRevision: 1, reviewer: 'bob', confirmationDigest: digestOf(draft2) });
  const retired = b.pack.retire({ nodeId: draft2.id, expectedRevision: active2.revision });
  assert.equal(retired.state, 'retired'); assert.equal(retired.revision, 3);
  assert.deepEqual([...new Set(b.pack.list().map((n) => n.state))].sort(), ['retired', 'superseded']);
});

test('@1 is read-only compatible: get/list work, its data and definition stay frozen, activate rejects and retire still works', async (t) => {
  const b = await bootRule(t);
  const oldSchema = {
    typeId: RULE_TYPE_ID, schemaVersion: 1, owner: 'rule-pack',
    schema: { type: 'object', required: ['text', 'title'], additionalProperties: false, properties: {
      text: { type: 'string', minLength: 1, maxLength: 4000, pattern: '\\S' },
      title: { type: 'string', minLength: 1, maxLength: 120, pattern: '\\S' },
      scope: { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' },
      environment: { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' },
      conditional: { type: 'boolean' },
      validFrom: { type: 'string', pattern: RULE_LEGACY_TYPE_DEFINITION.schema.properties.validFrom.pattern },
      validUntil: { type: 'string', pattern: RULE_LEGACY_TYPE_DEFINITION.schema.properties.validUntil.pattern },
    } },
    states: ['draft', 'active', 'superseded', 'retired'], initialState: 'draft',
    transitions: { draft: ['active', 'retired'], active: ['superseded', 'retired'] },
  };
  assert.deepEqual(RULE_LEGACY_TYPE_DEFINITION, oldSchema, 'the @1 definition is kept verbatim');
  const oldData = { title: '旧规则', text: '用户明确要求：旧规则仍可读。', scope: 'project', conditional: true };
  const legacy = b.gate.submit({ kind: 'node.create', typeId: RULE_TYPE_ID, schemaVersion: 1, data: oldData });
  assert.equal(legacy.schemaVersion, 1); assert.equal(legacy.state, 'draft');
  assert.deepEqual(b.pack.get(legacy.id).data, oldData);
  assert.ok(b.pack.list().some((node) => node.id === legacy.id && node.schemaVersion === 1));
  const fresh = b.pack.capture(BASE);
  assert.equal(fresh.schemaVersion, 2); assert.equal(b.pack.list().some((node) => node.id === fresh.id && node.schemaVersion === 1), false);
  assert.throws(() => b.pack.activate({ nodeId: legacy.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(legacy) }), ruleError('RULE_RECALL_REQUIRED'));
  assert.deepEqual(b.pack.get(legacy.id).data, oldData); assert.equal(b.pack.get(legacy.id).state, 'draft');
  assert.equal(b.governance.listReviews({ nodeId: legacy.id }).length, 0);
  const retired = b.pack.retire({ nodeId: legacy.id, expectedRevision: 1 });
  assert.equal(retired.state, 'retired'); assert.equal(retired.schemaVersion, 1);
  assert.deepEqual(retired.data, oldData);
});

test('proposedRecall stays suggestion-only and is never accepted as activation recall', async (t) => {
  const b = await bootRule(t);
  const only = b.pack.capture({ ...BASE, title: '建议草稿', proposedRecall: { positions: ['session-assembly'], text: '建议在会话组装时讨论' } });
  assert.equal(Object.hasOwn(only.data, 'recall'), false);
  assert.deepEqual(only.data.proposedRecall, { positions: ['session-assembly'], text: '建议在会话组装时讨论' });
  assert.throws(() => b.pack.activate({ nodeId: only.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(only) }), ruleError('RULE_RECALL_REQUIRED'));
  const bothData = { ...BASE, title: '建议与真召回', recall: { positions: ['topic-hit'], text: '用户选定的主题命中条件' }, proposedRecall: { positions: ['session-assembly'], text: '只是系统建议，不能当召回' } };
  const both = b.pack.capture(bothData);
  assert.deepEqual(both.data, bothData);
  assert.equal(deriveRuleRecallTier(both.data.recall.positions), 'small');
  const active = b.pack.activate({ nodeId: both.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digestOf(both) });
  assert.equal(active.state, 'active');
  assert.deepEqual(active.data.proposedRecall, bothData.proposedRecall);
  assert.equal(Object.hasOwn(active.data, 'tier'), false);
  assert.equal(Object.hasOwn(active.data, 'recallTier'), false);
  assert.equal(validateProposedRecall({ positions: ['this-session'], text: '建议不能带 sessionId' }), true);
  assert.equal(validateRuleRecall({ positions: ['this-session'], text: '建议不能当召回' }), false);
});

test('rule.review off refuses activation of a valid-recall draft without writes; turning it back on confirms the same draft', async (t) => {
  const b = await bootRule(t);
  const draft = b.pack.capture({ ...BASE, recall: { positions: ['task-before'], text: '任务开始前召回' } });
  const digest = digestOf(draft);
  b.switches.setEnabled('rule.review', false);
  assert.throws(() => b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digest }), ruleError('RULE_FEATURE_DISABLED'));
  assert.equal(b.pack.get(draft.id).state, 'draft'); assert.equal(b.pack.get(draft.id).revision, 1);
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 0);
  assert.equal(b.gate.listCommands().length, 0);
  b.switches.setEnabled('rule.review', true);
  const active = b.pack.activate({ nodeId: draft.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digest });
  assert.equal(active.state, 'active'); assert.equal(active.revision, 2);
  assert.equal(b.governance.listReviews({ nodeId: draft.id }).length, 1);
});

test('assessGate accepts @2-shaped recall/proposedRecall data and still never returns active', async (t) => {
  const b = await bootRule(t);
  const withRecall = { ...BASE, recall: { ...RECALL } };
  const verdict = b.pack.assessGate({ kind: 'rule', operation: 'remember', data: withRecall });
  assert.deepEqual(verdict, { decision: 'draft', reasons: ['explicit-claim-rule'], policyVersion: 'rule-gate-v2' });
  for (const kind of ['rule.directive@1', 'rule.directive@2']) {
    const result = b.pack.assessGate({ kind, operation: 'remember', data: { ...BASE, proposedRecall: { positions: ['task-before'], text: '仅建议' } } });
    assert.equal(result.decision, 'draft'); assert.equal(result.reasons.includes('wrong-candidate-kind'), false); assert.notEqual(result.decision, 'active');
  }
  assert.equal(b.pack.assessGate({ kind: 'rule', operation: 'remember', data: { ...BASE, recall: { positions: ['topic-hit', 'topic-hit'], text: '重复' } } }).decision, 'reject');
  assert.equal(b.pack.assessGate({ kind: 'rule.directive@2', operation: 'correct', canonicalKey: 'rule:explicit', data: withRecall }).decision, 'draft');
  assert.equal(b.pack.list().length, 0, 'gate stays read-only');
});