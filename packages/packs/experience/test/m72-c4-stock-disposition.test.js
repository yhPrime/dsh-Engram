// M7.2c4 pure stock disposition ledger/plan tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clusterExperienceStock, buildStockSnapshot, buildDispositionTemplate, validateDispositionLedger,
  buildDispositionPlan, buildSignoffReport, dispositionLedgerDigest, EXPERIENCE_DISPOSITION_VERSION,
} from '../src/index.js';

function nodes337() {
  const nodes = []; let index = 0;
  const add = (title, extra = {}) => { const id = 'n-' + String(index).padStart(3, '0'); index += 1; nodes.push({ id, state: 'candidate', revision: 1, data: { title, text: title + ' body ' + id, scope: 'tests', ...extra } }); return id; };
  const pairA = add('验收 测试 复核 证据 精确 同题 甲乙');
  const pairB = add('验收 测试 复核 证据 精确 同题 甲乙', { conditions: ['tests'] });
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
function fixture() {
  const base = nodes337();
  const cluster = clusterExperienceStock(base.nodes);
  const snapshot = buildStockSnapshot(base.nodes, cluster, { generatedAt: '2026-12-27T00:00:00.000Z' });
  return { ...base, cluster, snapshot };
}
function userLedger(f, changes = {}) {
  const template = buildDispositionTemplate(f.snapshot, f.cluster);
  const retireId = changes.retireId ?? f.near[0];
  const rewriteId = changes.rewriteId ?? f.near[1];
  const rows = template.rows.map((row) => ({
    ...row,
    decision: row.nodeId === retireId ? 'retire' : (row.nodeId === rewriteId ? 'needs-rewrite' : 'defer'),
    reasonCode: row.nodeId === retireId ? 'legacy-retire' : (row.nodeId === rewriteId ? 'needs-rewrite-review' : 'deferred'),
    decidedBy: 'user:alice', decidedAt: '2026-12-27T00:00:00.000Z', decisionSource: 'user',
  }));
  return { ...template, template: false, signedByUser: true, signedBy: 'user:alice', signedAt: '2026-12-27T00:00:00.000Z', rows };
}
function readbackFor(plan, f) {
  return {
    generatedAt: '2026-12-27T00:00:00.000Z', totalNodes: 337,
    counts: { retire: plan.counts.retire, 'needs-rewrite': plan.counts['needs-rewrite'], defer: plan.counts.defer },
    snapshotDigest: plan.snapshotDigest, decisionDigest: plan.decisionDigest,
    nodeSetUnchanged: true, allDataHashesUnchanged: true, onlyRetireTransitions: true,
    promotedNodes: 0, verifyActivateReviewsCreated: 0, evidenceCreated: 0, feedbackCreated: 0, telemetryCreated: 0, governanceReviewsCreated: 0,
    auditActor: plan.signedBy, auditRows: plan.expectedAuditRows,
    clusters: { exactTitleClusters: f.cluster.exactTitleClusters, nearDuplicateClusters: f.cluster.nearDuplicateClusters, familyCounts: f.cluster.familyCounts },
    backupPath: '/tmp/backup.db', postSnapshotDigest: 'f'.repeat(64),
  };
}

test('337 snapshot is deterministic with candidate states, digests and cluster metadata', () => {
  const f = fixture();
  assert.equal(f.snapshot.total, 337);
  assert.deepEqual(f.snapshot.stateCounts, { candidate: 337 });
  assert.equal(f.snapshot.snapshotDigest.length, 64);
  assert.equal(f.snapshot.clusterDigest.length, 64);
  assert.deepEqual(f.snapshot.cluster.familyCounts, { acceptance: 214, contract: 31, recall: 26, release: 19, docs: 10, collab: 8, other: 29 });
  assert.equal(f.cluster.exactTitleClusters.length, 1); assert.equal(f.cluster.exactTitleClusters[0].count, 2);
  assert.ok(f.cluster.nearDuplicateClusters.some((cluster) => cluster.count >= 3));
  const again = buildStockSnapshot(nodes337().nodes, clusterExperienceStock(nodes337().nodes), { generatedAt: '2026-12-27T00:00:00.000Z' });
  assert.equal(again.snapshotDigest, f.snapshot.snapshotDigest);
  assert.equal(f.snapshot.nodes.find((row) => row.nodeId === f.pairB).canonicalNodeId, f.pairB);
});

test('template defaults all 337 rows to defer/template and is rejected by validation', () => {
  const f = fixture();
  const template = buildDispositionTemplate(f.snapshot, f.cluster);
  assert.equal(template.template, true); assert.equal(template.signedByUser, false);
  assert.equal(template.rows.length, 337);
  assert.ok(template.rows.every((row) => row.decision === 'defer' && row.decisionSource === 'template' && row.decidedBy === null));
  const result = validateDispositionLedger(template, f.snapshot, f.cluster);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((issue) => issue.includes('template ledger cannot be applied')));
  assert.ok(result.errors.some((issue) => issue.includes('signedByUser must be true')));
  assert.ok(result.errors.some((issue) => issue.includes('decision-source-not-user')));
});

test('user ledger with one retire, one needs-rewrite and 335 defer is valid with stable decisionDigest', () => {
  const f = fixture();
  const ledger = userLedger(f);
  const result = validateDispositionLedger(ledger, f.snapshot, f.cluster);
  assert.equal(result.valid, true, result.errors.join('; '));
  assert.deepEqual({ retire: result.counts.retire, 'needs-rewrite': result.counts['needs-rewrite'], defer: result.counts.defer }, { retire: 1, 'needs-rewrite': 1, defer: 335 });
  assert.match(result.decisionDigest, /^[0-9a-f]{64}$/);
  assert.equal(result.decisionDigest, dispositionLedgerDigest(ledger));
});

test('plan contains exactly one retire with supervisor actor and c4-disposition reason; all others unchanged', () => {
  const f = fixture();
  const plan = buildDispositionPlan(userLedger(f), f.snapshot, f.cluster);
  assert.equal(plan.valid, true); assert.equal(plan.expectedAuditRows, 1);
  assert.equal(plan.retireNodes.length, 1);
  assert.equal(plan.retireNodes[0].nodeId, f.near[0]);
  assert.equal(plan.retireNodes[0].actor, 'user:alice');
  assert.equal(plan.retireNodes[0].decidedBy, 'user:alice');
  assert.match(plan.retireNodes[0].reason, /^c4-disposition:[0-9a-f]{16}:legacy-retire$/u);
  assert.equal(plan.unchanged.length, 336);
  assert.equal(plan.unchanged.find((row) => row.nodeId === f.near[1]).decision, 'needs-rewrite');
  assert.equal(plan.unchanged.every((row) => row.decision !== 'retire'), true);
  assert.deepEqual([...plan.forbiddenActions], ['verify', 'activate', 'merge', 'delete', 'rewrite', 'promote', 'auto-promote', 'bulk-promote']);
});

test('needs-rewrite and defer carry no write command and retain original revisions/hashes', () => {
  const f = fixture();
  const ledger = userLedger(f);
  const plan = buildDispositionPlan(ledger, f.snapshot, f.cluster);
  for (const row of plan.unchanged) {
    const original = f.snapshot.nodes.find((node) => node.nodeId === row.nodeId);
    assert.equal(row.expectedRevision, original.revision);
    assert.equal(row.dataHash, original.dataHash);
    assert.ok(row.decision === 'needs-rewrite' || row.decision === 'defer');
  }
  assert.equal(plan.unchanged.filter((row) => row.decision === 'needs-rewrite').length, 1);
  assert.equal(plan.unchanged.filter((row) => row.decision === 'defer').length, 335);
});

test('decisionDigest changes when any decision, reason, decider or timestamp changes', () => {
  const f = fixture();
  const base = userLedger(f);
  const digest = dispositionLedgerDigest(base);
  const changedDecision = userLedger(f, { retireId: f.near[2] });
  assert.notEqual(dispositionLedgerDigest(changedDecision), digest);
  const changedReason = userLedger(f); changedReason.rows[10] = { ...changedReason.rows[10], reasonCode: 'another-code' };
  assert.notEqual(dispositionLedgerDigest(changedReason), digest);
  const changedUser = userLedger(f); changedUser.rows[10] = { ...changedUser.rows[10], decidedBy: 'user:bob' };
  assert.notEqual(dispositionLedgerDigest(changedUser), digest);
  const changedTime = userLedger(f); changedTime.rows[10] = { ...changedTime.rows[10], decidedAt: '2026-12-28T00:00:00.000Z' };
  assert.notEqual(dispositionLedgerDigest(changedTime), digest);
});

test('snapshot stale revision/dataHash or changed clusterDigest fails validation', () => {
  const f = fixture();
  const ledger = userLedger(f);
  const stale = structuredClone(ledger); stale.rows[5].expectedRevision = 2;
  let result = validateDispositionLedger(stale, f.snapshot, f.cluster);
  assert.equal(result.valid, false); assert.ok(result.errors.some((issue) => issue.startsWith('stale-revision:')));
  const hash = structuredClone(ledger); hash.rows[5].dataHash = '0'.repeat(64);
  result = validateDispositionLedger(hash, f.snapshot, f.cluster);
  assert.equal(result.valid, false); assert.ok(result.errors.some((issue) => issue.startsWith('stale-data-hash:')));
  const cluster = structuredClone(f.cluster); cluster.familyCounts.other = 28;
  result = validateDispositionLedger(ledger, f.snapshot, cluster);
  assert.equal(result.valid, false); assert.ok(result.errors.some((issue) => issue.includes('clusterDigest')));
});

test('E-7 signoff report requires all readback invariants and never claims user signoff itself', () => {
  const f = fixture();
  const plan = buildDispositionPlan(userLedger(f), f.snapshot, f.cluster);
  const readback = readbackFor(plan, f);
  const report = buildSignoffReport(plan, readback);
  assert.equal(report.ok, true); assert.equal(report.machineVerified, true);
  assert.equal(report.formalSignoff, false); assert.equal(report.requiresUserSignoff, true); assert.equal(report.requiresIndependentReview, true);
  assert.equal(report.signoffStatus, 'ready-for-e7-independent-user-signoff');
  assert.deepEqual([...report.failedChecks], []);
  assert.equal(report.counts.retire + report.counts['needs-rewrite'] + report.counts.defer, 337);
  const bad = { ...readback, promotedNodes: 1, evidenceCreated: 1 };
  const failed = buildSignoffReport(plan, bad);
  assert.equal(failed.ok, false); assert.equal(failed.machineVerified, false);
  assert.ok(failed.failedChecks.includes('noBatchPromotion'));
  assert.ok(failed.failedChecks.includes('noEvidenceFeedbackTelemetryWrites'));
  assert.equal(failed.formalSignoff, false); assert.equal(failed.signoffStatus, 'not-ready');
});
