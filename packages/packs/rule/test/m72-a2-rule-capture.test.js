import test from 'node:test';
import assert from 'node:assert/strict';
import { bootRule } from './helpers.js';
import { RulePackError, RULE_TYPE_DEFINITION, RULE_TYPE_ID, RULE_SCHEMA_VERSION, ruleProposalCooldown, ruleProposalTierProtected, ruleTopicKey } from '../src/index.js';
import { ruleConfirmationDigest } from 'engram-contracts';

const role = { actor: 'ui:inbox', reason: 'ui:rule.capture' };
const base = { title: '回答格式一', text: '用户明确要求：所有回答先给结论。', recall: { positions: ['task-before'], text: '回答前检查结论顺序' } };
const digest = (n) => ruleConfirmationDigest({ typeId: n.typeId, schemaVersion: n.schemaVersion, data: n.data });
const isErr = (code) => (e) => e instanceof RulePackError && e.code === code;

test('a2-01 manual capture with trusted context lands @2 draft and preserves user fields', async (t) => {
  const b = await bootRule(t); const n = b.pack.capture(base, role);
  assert.equal(n.typeId, RULE_TYPE_ID); assert.equal(n.schemaVersion, RULE_SCHEMA_VERSION); assert.equal(n.state, 'draft');
  assert.deepEqual(n.data.recall, base.recall); assert.equal(Object.hasOwn(n.data, 'tier'), false); assert.equal(Object.hasOwn(n.data, 'confirmationDigest'), false);
  assert.equal(b.graph.listRevisions(n.id)[0].actor, 'ui:inbox'); assert.equal(b.graph.listRevisions(n.id)[0].reason, 'ui:rule.capture');
});
test('a2-02 trusted context actor and reason override browser supplied values', async (t) => {
  const b = await bootRule(t); const n = b.pack.capture({ ...base, actor: 'evil', reason: 'spoof' }, role);
  assert.equal(b.graph.listRevisions(n.id)[0].actor, 'ui:inbox'); assert.equal(b.graph.listRevisions(n.id)[0].reason, 'ui:rule.capture');
});
test('a2-03 draft without recall is storable but cannot activate', async (t) => {
  const b = await bootRule(t); const n = b.pack.capture({ title: '无召回草稿', text: '用户明确要求：回答前要说明依据。' });
  assert.equal(n.state, 'draft'); assert.equal(Object.hasOwn(n.data, 'recall'), false);
  assert.throws(() => b.pack.activate({ nodeId: n.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digest(n) }), isErr('RULE_RECALL_REQUIRED'));
});
test('a2-04 this-session binds only trusted context.sessionId and rejects caller supplied sessionId', async (t) => {
  const b = await bootRule(t); const data = { ...base, title: '单会话绑定', recall: { positions: ['this-session'], text: '仅此会话内提醒' } };
  const n = b.pack.capture(data, { ...role, sessionId: 'trusted-session-1' }); assert.equal(n.data.recall.sessionId, 'trusted-session-1');
  assert.throws(() => b.pack.capture(data, role), isErr('RULE_RECALL_INVALID'));
  assert.throws(() => b.pack.capture({ ...data, title: '伪造会话', recall: { ...data.recall, sessionId: 'fake' } }, role), isErr('RULE_RECALL_INVALID'));
  assert.equal(b.pack.list().length, 1);
});
test('a2-05 edit draft requires exact revision, revises only draft and leaves revision on stale', async (t) => {
  const b = await bootRule(t); const n = b.pack.capture(base, role);
  const e = b.pack.capture({ ...n.data, nodeId: n.id, expectedRevision: n.revision, recall: { positions: ['topic-hit'], text: '主题命中时提醒结论格式' } }, role);
  assert.equal(e.state, 'draft'); assert.equal(e.revision, 2); assert.deepEqual(e.data.recall.positions, ['topic-hit']);
  assert.throws(() => b.pack.capture({ ...e.data, nodeId: n.id, expectedRevision: 1, recall: e.data.recall }, role), isErr('RULE_CONFIRMATION_STALE'));
  assert.equal(b.pack.get(n.id).revision, 2);
});
test('a2-06 edit rejects active and legacy drafts and requires complete recall', async (t) => {
  const b = await bootRule(t); const n = b.pack.capture(base, role);
  assert.throws(() => b.pack.capture({ title: '缺条件', text: '正文', nodeId: n.id, expectedRevision: n.revision }, role), isErr('RULE_INVALID'));
  const active = b.pack.activate({ nodeId: n.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digest(n) });
  assert.throws(() => b.pack.capture({ ...active.data, nodeId: active.id, expectedRevision: active.revision }, role), isErr('RULE_STATE_INVALID'));
  const old = b.gate.submit({ kind: 'node.create', typeId: RULE_TYPE_ID, schemaVersion: 1, data: { title: '旧草稿', text: '用户明确要求：旧格式。' } });
  assert.throws(() => b.pack.capture({ ...base, nodeId: old.id, expectedRevision: 1 }, role), isErr('RULE_STATE_INVALID'));
});
test('a2-07 same-topic open draft is rejected by default and explicit allow creates a duplicate-of edge', async (t) => {
  const b = await bootRule(t); const first = b.pack.capture(base, role);
  assert.throws(() => b.pack.capture({ ...base, title: ' 回答格式一 ' }, role), (e) => isErr('RULE_DUPLICATE_TOPIC')(e) && e.details.existingId === first.id && e.details.title === first.data.title);
  const second = b.pack.capture({ ...base, allowDuplicateDraft: true }, role); assert.notEqual(second.id, first.id);
  const edges = b.graph.listEdges({ fromId: second.id, relation: 'duplicate-of' }); assert.equal(edges.length, 1); assert.equal(edges[0].toId, first.id);
  assert.equal(b.pack.get(first.id).state, 'draft'); assert.equal(b.pack.get(second.id).state, 'draft');
});
test('a2-08 unresolved conflicts-with blocks activation without review, retiring peer allows it', async (t) => {
  const b = await bootRule(t); const a = b.pack.capture(base, role); const other = b.pack.capture({ ...base, title: '冲突规则乙', text: '用户明确要求：所有回答先给证据。' }, role);
  b.gate.submit({ kind: 'edge.create', fromId: a.id, toId: other.id, relation: 'conflicts-with', actor: 'test' });
  const before = b.governance.listReviews({ nodeId: a.id }).length;
  assert.throws(() => b.pack.activate({ nodeId: a.id, expectedRevision: a.revision, reviewer: 'alice', confirmationDigest: digest(a) }), (e) => isErr('RULE_CONFLICT_UNRESOLVED')(e) && e.details.conflictNodeIds.includes(other.id));
  assert.equal(b.governance.listReviews({ nodeId: a.id }).length, before); assert.equal(b.pack.get(a.id).state, 'draft');
  b.pack.retire({ nodeId: other.id, expectedRevision: other.revision });
  assert.equal(b.pack.activate({ nodeId: a.id, expectedRevision: a.revision, reviewer: 'alice', confirmationDigest: digest(a) }).state, 'active');
});
test('a2-09 pure governance policy: deterministic topic, 30d cooldown independent of tier and constitution protection', () => {
  const now = Date.parse('2027-01-15T00:00:00.000Z'); const data = { ...base, title: ' 回答格式一 ' };
  assert.equal(ruleTopicKey(data), ruleTopicKey(base));
  const recent = { id: 'n', typeId: RULE_TYPE_ID, state: 'active', updatedAt: new Date(now - 1000).toISOString(), data: { ...base, recall: { positions: ['session-assembly'], text: '开会话时提醒' } } };
  assert.equal(ruleProposalCooldown([recent], data, now).allow, false); assert.equal(ruleProposalCooldown([recent], { ...data, scope: 'other' }, now).allow, true);
  assert.equal(ruleProposalTierProtected(recent), true); assert.equal(ruleProposalTierProtected({ data: { recall: { positions: ['task-before'], text: 'x' } } }), false);
});
test('a2-10 four-state schema unchanged and successful activation is still draft to active only', async (t) => {
  assert.deepEqual(RULE_TYPE_DEFINITION.states, ['draft', 'active', 'superseded', 'retired']);
  const b = await bootRule(t); const n = b.pack.capture(base, role); const a = b.pack.activate({ nodeId: n.id, expectedRevision: 1, reviewer: 'alice', confirmationDigest: digest(n) });
  assert.equal(a.state, 'active'); assert.equal(a.revision, 2); assert.throws(() => b.pack.activate({ nodeId: a.id, expectedRevision: a.revision, reviewer: 'alice', confirmationDigest: digest(a) }), isErr('RULE_STATE_INVALID'));
});
