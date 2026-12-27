// M7.2a1 read model: recall/proposedRecall whitelist and read-only recallTier derivation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveRuleRecallTier } from 'engram-contracts';
import { ViewApi } from '../src/index.js';

const OLD = { title: '旧版规则', text: '用户明确要求：旧版仍可读。', scope: 'project', conditional: true };
function ruleNode(id, schemaVersion, data, state = 'draft') {
  return { id, typeId: 'rule.directive', schemaVersion, state, revision: 1, data, createdAt: '2026-12-27T00:00:00.000Z', updatedAt: '2026-12-27T00:00:00.000Z' };
}
function apiFor(nodes) {
  return new ViewApi({
    graph: { listNodes: () => nodes, listEdges: () => [], listOutbox: () => [] },
    governance: { listRuns: () => [] }, switches: { snapshot: () => [] }, now: () => 0,
  });
}

test('@2 rule detail projects recall and proposedRecall from the whitelist only; @1 data is unchanged', () => {
  const recall = { positions: ['task-before', 'topic-hit'], text: '开始任务前以及讨论交付核对时召回' };
  const proposedRecall = { positions: ['session-assembly'], text: '建议在会话组装时附上，仅为建议' };
  const data = {
    title: '交付核对', text: '用户明确要求：交付前必须核对。', scope: 'project', environment: 'production',
    conditional: false, validFrom: '2026-12-27T00:00:00Z', validUntil: '2027-12-27T00:00:00Z',
    recall, proposedRecall, tier: 'constitution', weight: 9, stability: 'stable', reviewer: 'secret', derivedTier: 'secret',
  };
  const legacy = ruleNode('legacy-1', 1, OLD);
  const api = apiFor([ruleNode('v2-1', 2, data), legacy]);
  const detail = api.knowledgeTree({ nodeId: 'v2-1' }).detail;
  assert.deepEqual(Object.keys(detail.data).sort(), ['conditional', 'environment', 'proposedRecall', 'recall', 'scope', 'text', 'title', 'validFrom', 'validUntil'].sort());
  assert.deepEqual(detail.data.recall, recall);
  assert.deepEqual(detail.data.proposedRecall, proposedRecall);
  assert.equal(detail.data.tier, undefined); assert.equal(detail.data.weight, undefined); assert.equal(detail.data.stability, undefined);
  assert.equal(detail.recallTier, 'large');
  detail.data.recall.positions.push('this-session'); detail.data.proposedRecall.text = 'tampered';
  const fresh = api.knowledgeTree({ nodeId: 'v2-1' }).detail;
  assert.deepEqual(fresh.data.recall, recall); assert.deepEqual(fresh.data.proposedRecall, proposedRecall);
  const legacyDetail = api.knowledgeTree({ nodeId: 'legacy-1' }).detail;
  assert.deepEqual(legacyDetail.data, OLD);
  assert.equal(Object.hasOwn(legacyDetail.data, 'recall'), false);
  assert.equal(Object.hasOwn(legacyDetail.data, 'proposedRecall'), false);
  assert.equal(legacyDetail.recallTier, null);
  assert.deepEqual(api.knowledgeTree().themes.flatMap((t) => t.children).flatMap((c) => c.nodes).map((n) => n.id).sort(), ['legacy-1', 'v2-1']);
});

test('recallTier matches the four-position derivation table and multi-position priority', () => {
  const cases = [
    [['session-assembly'], 'constitution'], [['task-before'], 'large'], [['topic-hit'], 'small'], [['this-session'], 'session'],
    [['session-assembly', 'topic-hit'], 'constitution'], [['task-before', 'topic-hit'], 'large'], [['this-session', 'session-assembly'], 'session'],
    [['task-before', 'session-assembly'], 'constitution'], [['topic-hit', 'this-session', 'session-assembly', 'task-before'], 'session'],
  ];
  const nodes = cases.map(([position], index) => ruleNode('tier-' + index, 2, {
    title: 'tier ' + index, text: '用户明确要求：等级只读派生。',
    recall: { positions: position, text: '按位置派生，不单独选档。' },
  }));
  const api = apiFor(nodes);
  for (let index = 0; index < cases.length; index += 1) {
    const [position, expected] = cases[index];
    assert.equal(deriveRuleRecallTier(position), expected);
    const detail = api.knowledgeTree({ nodeId: 'tier-' + index }).detail;
    assert.equal(detail.recallTier, expected);
    assert.equal(Object.hasOwn(detail.data, 'tier'), false);
  }
});

test('derivation reads recall.positions only: proposedRecall-only, missing recall and @1 all project null', () => {
  const nodes = [
    ruleNode('proposed-only', 2, { title: '只建议', text: 'x', proposedRecall: { positions: ['session-assembly'], text: '建议' } }),
    ruleNode('missing', 2, { title: '没召回', text: 'x' }),
    ruleNode('legacy', 1, OLD),
    ruleNode('both', 2, { title: '都有', text: 'x', recall: { positions: ['topic-hit'], text: '真实条件' }, proposedRecall: { positions: ['this-session'], text: '高等级建议不算数' } }),
  ];
  const snapshot = JSON.stringify(nodes);
  const api = apiFor(nodes);
  assert.equal(api.knowledgeTree({ nodeId: 'proposed-only' }).detail.recallTier, null);
  assert.equal(api.knowledgeTree({ nodeId: 'missing' }).detail.recallTier, null);
  assert.equal(api.knowledgeTree({ nodeId: 'legacy' }).detail.recallTier, null);
  assert.equal(api.knowledgeTree({ nodeId: 'both' }).detail.recallTier, 'small', 'proposedRecall never raises the tier');
  assert.equal(JSON.stringify(nodes), snapshot);
});

test('knowledgeTree recall DTO is a read-only copy: mutations do not change the graph or later reads', () => {
  const data = { title: '拷贝测试', text: '用户明确要求：不能改原节点。', recall: { positions: ['session-assembly', 'topic-hit'], text: '会话组装与主题命中时' }, proposedRecall: { positions: ['task-before'], text: '建议' } };
  const node = ruleNode('copy-1', 2, data);
  const nodes = [node];
  const api = apiFor(nodes);
  const snapshot = JSON.stringify(nodes);
  const before = api.knowledgeTree({ nodeId: 'copy-1' });
  assert.equal(before.detail.recallTier, 'constitution');
  before.detail.data.recall.positions.length = 0;
  before.detail.data.proposedRecall.positions.push('this-session');
  before.detail.recallTier = 'session';
  assert.equal(JSON.stringify(node), JSON.stringify(nodes[0]));
  assert.equal(JSON.stringify(nodes), snapshot, 'graph node was never mutated');
  const after = api.knowledgeTree({ nodeId: 'copy-1' });
  assert.deepEqual(after.detail.data.recall, data.recall);
  assert.deepEqual(after.detail.data.proposedRecall, data.proposedRecall);
  assert.equal(after.detail.recallTier, 'constitution');
  assert.equal(JSON.stringify(nodes), snapshot);
});