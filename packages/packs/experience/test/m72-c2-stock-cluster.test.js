// M7.2c2 experience stock read-only clustering tests (synthetic 337 fixture).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clusterExperienceStock, canonicalStockText, stockTitleTokens, stockFamilyOf,
  EXPERIENCE_STOCK_CLUSTER_VERSION, EXPERIENCE_STOCK_FAMILIES,
} from '../src/index.js';

function buildFixture() {
  const nodes = [];
  let index = 0;
  const add = (title, extra = {}) => {
    const id = 'n-' + String(index).padStart(3, '0');
    index += 1;
    nodes.push({ id, state: 'candidate', revision: 1, data: { title, text: title + ' body ' + id, ...extra } });
    return id;
  };
  const pairA = add('验收 测试 复核 证据 精确 同题 甲乙');
  const pairB = add('验收 测试 复核 证据 精确 同题 甲乙', { scope: 'tests', conditions: ['tests'], environment: 'win', sourceRef: 'user:1' });
  const near = [add('回归 抽检 测试 复核 证据 alpha'), add('回归 抽检 测试 复核 证据 beta'), add('回归 抽检 测试 复核 证据 gamma')];
  for (let i = 0; i < 209; i += 1) add('验收 唯一' + i + ' 条目' + i);
  for (let i = 0; i < 31; i += 1) add('契约 实现 类型 边界 条目' + i);
  for (let i = 0; i < 26; i += 1) add('规则 记忆 经验 技能 召回 条目' + i);
  for (let i = 0; i < 19; i += 1) add('发布 安装 打包 环境 条目' + i);
  for (let i = 0; i < 10; i += 1) add('文档 课件 界面 条目' + i);
  for (let i = 0; i < 8; i += 1) add('协作 流程 交接 成本 条目' + i);
  for (let i = 0; i < 29; i += 1) add('杂项 甲乙丙 条目' + i);
  return { nodes, pairA, pairB, near };
}

test('337 candidate fixture totals and coarse family counts sum exactly to 337', () => {
  const fixture = buildFixture();
  assert.equal(fixture.nodes.length, 337);
  const report = clusterExperienceStock(fixture.nodes);
  assert.equal(report.version, EXPERIENCE_STOCK_CLUSTER_VERSION);
  assert.equal(report.total, 337);
  assert.deepEqual(report.stateCounts, { candidate: 337 });
  assert.deepEqual(report.familyCounts, { acceptance: 214, contract: 31, recall: 26, release: 19, docs: 10, collab: 8, other: 29 });
  assert.equal(report.familyTotal, 337);
  assert.equal(Object.values(report.familyCounts).reduce((sum, value) => sum + value, 0), 337);
  assert.deepEqual([...EXPERIENCE_STOCK_FAMILIES], ['acceptance', 'contract', 'recall', 'release', 'docs', 'collab', 'other']);
});

test('exact same-title pairs form a deterministic cluster and prefer the richer canonical candidate', () => {
  const fixture = buildFixture();
  const report = clusterExperienceStock(fixture.nodes);
  const exact = report.exactTitleClusters.find((cluster) => cluster.nodeIds.includes(fixture.pairA));
  assert.ok(exact);
  assert.equal(exact.count, 2);
  assert.deepEqual([...exact.nodeIds].sort(), [fixture.pairA, fixture.pairB].sort());
  assert.equal(exact.canonicalNodeId, fixture.pairB, 'conditions/scope/environment/sourceRef preference beats lower id');
  assert.match(exact.clusterId, /^stock-cluster:[0-9a-f]{16}$/);
});

test('near-duplicate clusters detect the three-title cluster without merging families', () => {
  const fixture = buildFixture();
  const report = clusterExperienceStock(fixture.nodes);
  const cluster = report.nearDuplicateClusters.find((entry) => fixture.near.every((id) => entry.nodeIds.includes(id)));
  assert.ok(cluster, 'near titles form a cluster of size >= 3');
  assert.ok(cluster.count >= 3);
  assert.equal(cluster.reason, 'near');
  assert.equal(cluster.family, 'acceptance');
  assert.equal(cluster.canonicalNodeId, fixture.near[0], 'tie on data richness resolves by node id');
  assert.ok(report.nearDuplicateClusters.length >= 2);
  assert.ok(report.exactTitleClusters.length >= 1);
});

test('canonicalStockText, stockTitleTokens and stockFamilyOf are pure deterministic helpers', () => {
  assert.equal(canonicalStockText('  Ｈｅｌｌｏ，　World!!  '), 'hello world');
  assert.equal(canonicalStockText('Hello   WORLD'), canonicalStockText('hello world!'), 'punctuation and whitespace normalize stably');
  assert.deepEqual([...stockTitleTokens('The Hello, world and HELLO')], ['hello', 'world']);
  assert.deepEqual([...stockTitleTokens('验收 测试 复核')], ['验收', '测试', '复核']);
  assert.equal(stockFamilyOf({ data: { title: '验收 测试 契约', text: '' } }), 'acceptance', 'fixed priority order');
  assert.equal(stockFamilyOf({ data: { title: '发布 安装 打包', text: '' } }), 'release');
  assert.equal(stockFamilyOf({ data: { title: '普通记录', text: 'plain note' } }), 'other');
});

test('clustering is read-only: input nodes, states and bodies stay byte-identical', () => {
  const fixture = buildFixture();
  const before = JSON.stringify(fixture.nodes);
  const report = clusterExperienceStock(fixture.nodes);
  assert.equal(JSON.stringify(fixture.nodes), before, 'pure clustering never mutates inputs');
  assert.equal(report.readOnly, true);
  assert.equal(report.advice.length, 337);
  for (const entry of report.advice) {
    assert.equal(entry.disposition, 'keep-candidate-readonly');
    assert.equal(entry.state, 'candidate');
  }
  assert.equal(report.suggestions.keepCandidateReadonly, 337);
  assert.equal(report.suggestions.mergeEvidenceReview >= 3, true);
  const serialized = JSON.stringify(report);
  for (const forbidden of ['verified', 'activated', 'promoted', 'batchActivate']) assert.equal(serialized.includes(forbidden), false, forbidden);
});

test('clustering output is deterministic, sorted by node id and never turns coarse families into dispositions', () => {
  const fixture = buildFixture();
  const first = clusterExperienceStock(fixture.nodes);
  const second = clusterExperienceStock(fixture.nodes);
  assert.deepEqual(first, second);
  assert.deepEqual(first.advice.map((entry) => entry.nodeId), [...first.advice.map((entry) => entry.nodeId)].sort());
  assert.deepEqual(first.familyCounts, first.families);
  const clusterCount = first.suggestions.exactTitleClusters + first.suggestions.nearDuplicateClusters;
  assert.equal(clusterCount >= 4, true, 'exact + near clusters are reported');
  assert.equal(first.advice.some((entry) => entry.clusterId !== null && entry.suggestion === 'merge-evidence-into-canonical-candidate'), true);
  assert.equal(first.advice.some((entry) => entry.suggestion.startsWith('family:')), true);
  assert.equal(first.advice.every((entry) => entry.reasons.length > 0), true);
});
