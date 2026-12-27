// M7.2c4 E-7 signoff report invariants (machine readback only; never self-signs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { clusterExperienceStock, buildStockSnapshot, buildDispositionTemplate, buildDispositionPlan, buildSignoffReport } from '../src/index.js';

function setup({ signedBy = 'user:alice' } = {}) {
  const nodes = []; let i = 0;
  const add = (title, extra = {}) => { const id = 'n-' + String(i).padStart(3, '0'); i += 1; nodes.push({ id, state: 'candidate', revision: 1, data: { title, text: title + ' body ' + id, scope: 'tests', ...extra } }); return id; };
  add('验收 测试 复核 证据 精确 同题 甲乙'); add('验收 测试 复核 证据 精确 同题 甲乙', { conditions: ['tests'] });
  const near = [add('回归 抽检 测试 复核 证据 alpha'), add('回归 抽检 测试 复核 证据 beta'), add('回归 抽检 测试 复核 证据 gamma')];
  for (let k = 0; k < 209; k += 1) add('验收 唯一' + k + ' 条目' + k);
  for (let k = 0; k < 31; k += 1) add('契约 实现 类型 边界 条目' + k);
  for (let k = 0; k < 26; k += 1) add('规则 记忆 经验 技能 召回 条目' + k);
  for (let k = 0; k < 19; k += 1) add('发布 安装 打包 环境 条目' + k);
  for (let k = 0; k < 10; k += 1) add('文档 课件 界面 条目' + k);
  for (let k = 0; k < 8; k += 1) add('协作 流程 交接 成本 条目' + k);
  for (let k = 0; k < 29; k += 1) add('杂项 甲乙丙 条目' + k);
  const cluster = clusterExperienceStock(nodes);
  const snapshot = buildStockSnapshot(nodes, cluster, { generatedAt: '2026-12-27T00:00:00.000Z' });
  const template = buildDispositionTemplate(snapshot, cluster);
  const rows = template.rows.map((row) => ({
    ...row,
    decision: row.nodeId === near[0] ? 'retire' : (row.nodeId === near[1] ? 'needs-rewrite' : 'defer'),
    reasonCode: row.nodeId === near[0] ? 'legacy-retire' : (row.nodeId === near[1] ? 'needs-rewrite-review' : 'deferred'),
    decidedBy: signedBy, decidedAt: '2026-12-27T00:00:00.000Z', decisionSource: 'user',
  }));
  const ledger = { ...template, template: false, signedByUser: true, signedBy, signedAt: '2026-12-27T00:00:00.000Z', rows };
  const plan = buildDispositionPlan(ledger, snapshot, cluster);
  const readback = {
    generatedAt: '2026-12-27T00:00:00.000Z', totalNodes: 337,
    counts: { retire: plan.counts.retire, 'needs-rewrite': plan.counts['needs-rewrite'], defer: plan.counts.defer },
    snapshotDigest: plan.snapshotDigest, decisionDigest: plan.decisionDigest,
    nodeSetUnchanged: true, allDataHashesUnchanged: true, onlyRetireTransitions: true,
    promotedNodes: 0, verifyActivateReviewsCreated: 0, evidenceCreated: 0, feedbackCreated: 0, telemetryCreated: 0, governanceReviewsCreated: 0,
    auditActor: signedBy, auditRows: plan.expectedAuditRows,
    clusters: { exactTitleClusters: cluster.exactTitleClusters, nearDuplicateClusters: cluster.nearDuplicateClusters, familyCounts: cluster.familyCounts },
    backupPath: '/tmp/isolated-backup.db', postSnapshotDigest: 'f'.repeat(64),
  };
  return { snapshot, cluster, ledger, plan, readback };
}

test('E-7 report reconciles retired + needs-rewrite + defer = 337 with machine verification only', () => {
  const s = setup();
  const report = buildSignoffReport(s.plan, s.readback);
  assert.equal(report.ok, true); assert.equal(report.machineVerified, true);
  assert.equal(report.counts.retire, 1); assert.equal(report.counts['needs-rewrite'], 1); assert.equal(report.counts.defer, 335);
  assert.equal(report.counts.retire + report.counts['needs-rewrite'] + report.counts.defer, 337);
  assert.equal(report.totalNodes, 337);
  assert.equal(report.formalSignoff, false); assert.equal(report.requiresUserSignoff, true); assert.equal(report.requiresIndependentReview, true);
  assert.equal(report.signoffStatus, 'ready-for-e7-independent-user-signoff');
});

test('E-7 report records family 214/31/26/19/10/8/29 and 2 exact-node + 3 near-cluster accounting as advice only', () => {
  const s = setup();
  const report = buildSignoffReport(s.plan, s.readback);
  assert.deepEqual(report.clusters.familyCounts, { acceptance: 214, contract: 31, recall: 26, release: 19, docs: 10, collab: 8, other: 29 });
  assert.equal(report.clusters.familyTotal, 337);
  assert.equal(report.clusters.exactTitleNodeCount, 2);
  assert.ok(report.clusters.nearDuplicateNodeCount >= 3);
  assert.ok(report.clusters.nearDuplicateClusters.some((cluster) => cluster.count >= 3));
  assert.equal(report.clusters.canonicalAdviceOnly, true);
  assert.equal(s.plan.retireNodes.length, 1, 'cluster canonical advice never expands into bulk retire');
  assert.equal(s.plan.unchanged.length, 336);
});

test('batch promotion or verify/activate review creation fails the signoff checks', () => {
  const s = setup();
  for (const patch of [{ promotedNodes: 1 }, { verifyActivateReviewsCreated: 1 }]) {
    const report = buildSignoffReport(s.plan, { ...s.readback, ...patch });
    assert.equal(report.ok, false); assert.equal(report.machineVerified, false);
    assert.ok(report.failedChecks.includes('noBatchPromotion'));
    assert.equal(report.signoffStatus, 'not-ready'); assert.equal(report.formalSignoff, false);
  }
});

test('governance evidence/feedback/telemetry writes fail signoff and never masquerade as user approval', () => {
  const s = setup();
  for (const patch of [{ evidenceCreated: 1 }, { feedbackCreated: 1 }, { telemetryCreated: 1 }, { governanceReviewsCreated: 1 }]) {
    const report = buildSignoffReport(s.plan, { ...s.readback, ...patch });
    assert.equal(report.ok, false);
    assert.ok(report.failedChecks.includes('noEvidenceFeedbackTelemetryWrites'));
    assert.equal(report.formalSignoff, false);
  }
  const clean = buildSignoffReport(s.plan, s.readback);
  assert.equal(JSON.stringify(clean).includes('humanApproved'), false);
  assert.equal(clean.requiresUserSignoff, true);
});

test('signoff is bound to the user-signed decisionDigest and signedBy/decidedBy', () => {
  const alice = setup({ signedBy: 'user:alice' });
  const bob = setup({ signedBy: 'user:bob' });
  assert.notEqual(alice.plan.decisionDigest, bob.plan.decisionDigest);
  assert.equal(alice.plan.retireNodes[0].actor, 'user:alice');
  assert.equal(bob.plan.retireNodes[0].actor, 'user:bob');
  const reportAlice = buildSignoffReport(alice.plan, alice.readback);
  assert.equal(reportAlice.signedBy, 'user:alice');
  const mismatch = buildSignoffReport(alice.plan, { ...alice.readback, decisionDigest: bob.plan.decisionDigest });
  assert.equal(mismatch.ok, false); assert.ok(mismatch.failedChecks.includes('decisionDigestBound'));
  const snapshotMismatch = buildSignoffReport(alice.plan, { ...alice.readback, snapshotDigest: '0'.repeat(64) });
  assert.equal(snapshotMismatch.ok, false); assert.ok(snapshotMismatch.failedChecks.includes('snapshotBound'));
});

test('audit rows must match the signed supervisor actor and exactly the retire count', () => {
  const s = setup();
  for (const patch of [{ auditActor: 'user:mallory' }, { auditRows: 0 }, { auditRows: 2 }]) {
    const report = buildSignoffReport(s.plan, { ...s.readback, ...patch });
    assert.equal(report.ok, false);
    assert.ok(report.failedChecks.includes('auditOnlySupervisorRows'));
  }
});

test('node-set/body/transition/accounting failures all fail closed and list every failed check', () => {
  const s = setup();
  const bad = { ...s.readback, nodeSetUnchanged: false, allDataHashesUnchanged: false, onlyRetireTransitions: false, clusters: { ...s.readback.clusters, familyCounts: { ...s.readback.clusters.familyCounts, other: 28 } } };
  const report = buildSignoffReport(s.plan, bad);
  assert.equal(report.ok, false); assert.equal(report.machineVerified, false);
  for (const check of ['nodeSetUnchanged', 'bodiesUnchanged', 'onlyRetireTransitions', 'clustersReviewed']) assert.ok(report.failedChecks.includes(check), check);
  assert.equal(report.formalSignoff, false); assert.equal(report.signoffStatus, 'not-ready');
});
