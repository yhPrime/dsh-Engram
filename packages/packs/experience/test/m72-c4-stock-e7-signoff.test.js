// M7.2c4 rehearsal report / disclaimer tests (never a formal signoff).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXPERIENCE_REHEARSAL_ACTOR, EXPERIENCE_STOCK_POLICY_VERSION, EXPERIENCE_E7_SIGNOFF_VERSION,
  EXPERIENCE_E7_ISOLATED_DISCLAIMER, buildStockSnapshot, buildDispositionPlan, buildSignoffReport, applyReceiptDigest,
} from '../src/experience-stock-disposition.js';
import { clusterExperienceStock } from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../../');
function fixture() {
  const source = [1, 2, 3].map((i) => ({ id: 'node-' + i, state: 'candidate', revision: 1, data: { title: '验收 测试 条目' + i, text: 'When verifying, always check ' + i, scope: 'tests', conditions: ['tests'] } }));
  const cluster = clusterExperienceStock(source);
  const snapshot = buildStockSnapshot(source, cluster);
  const plan = buildDispositionPlan(snapshot, cluster);
  return { cluster, snapshot, plan };
}
function readback(plan, extra = {}) {
  return { planValid: true, snapshotDigest: plan.snapshotDigest, isolatedDigest: plan.snapshotDigest, nodeSetUnchanged: true, bodiesUnchanged: true, candidatesPreserved: true, sourceUnchanged: true, isolatedUnchanged: true, mutations: 0, ...extra };
}

test('buildSignoffReport is always a rehearsal report with formalSignoff false', () => {
  const { plan } = fixture();
  const report = buildSignoffReport(plan, readback(plan));
  assert.equal(report.version, EXPERIENCE_E7_SIGNOFF_VERSION);
  assert.equal(report.formalSignoff, false);
  assert.equal(report.rehearsalOnly, true);
  assert.equal(report.signoffStatus, 'rehearsal-ready');
  assert.equal(report.actor, EXPERIENCE_REHEARSAL_ACTOR);
  assert.equal(report.policyVersion, EXPERIENCE_STOCK_POLICY_VERSION);
  assert.equal(report.mutations, 0);
  assert.equal(report.disclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  assert.ok(report.disclaimer.includes('不具备正式执行效力'));
  assert.ok(report.disclaimer.includes('lead/用户安排'));
});

test('failed readback checks produce not-ready rehearsal and never flip formalSignoff', () => {
  const { plan } = fixture();
  const report = buildSignoffReport(plan, readback(plan, { nodeSetUnchanged: false, bodiesUnchanged: false, mutations: 1, isolatedDigest: '0'.repeat(64) }));
  assert.equal(report.formalSignoff, false);
  assert.equal(report.signoffStatus, 'not-ready');
  for (const check of ['isolatedBound', 'nodeSetUnchanged', 'bodiesUnchanged', 'mutationsZero']) assert.ok(report.failedChecks.includes(check), check);
});

test('rehearsal report contains no human signoff/approval/delegated-status fields', () => {
  const { plan } = fixture();
  const report = buildSignoffReport(plan, readback(plan));
  const forbidden = ['decision' + 'Source', 'signed' + 'ByUser', 'decided' + 'By', 'signed' + 'By', 'approved' + 'By'];
  const serialized = JSON.stringify(report);
  for (const key of forbidden) assert.equal(serialized.includes('"' + key + '"'), false, key);
  assert.equal(report.signoffStatus === 'signed', false);
  assert.equal(report.formalSignoff, false);
});

test('receiptDigest binds the report and changes on tampering', () => {
  const { plan } = fixture();
  const report = buildSignoffReport(plan, readback(plan));
  assert.equal(report.receiptDigest, applyReceiptDigest(report));
  const tampered = { ...report, formalSignoff: true };
  assert.notEqual(applyReceiptDigest(tampered), report.receiptDigest);
  const tamperedPlan = { ...report, planDigest: '0'.repeat(64) };
  assert.notEqual(applyReceiptDigest(tamperedPlan), report.receiptDigest);
});

test('report checks are the fixed rehearsal readback set and all checks object is frozen', () => {
  const { plan } = fixture();
  const report = buildSignoffReport(plan, readback(plan));
  assert.deepEqual(Object.keys(report.checks).sort(), ['bodiesUnchanged', 'candidatesPreserved', 'isolatedBound', 'isolatedUnchanged', 'mutationsZero', 'nodeSetUnchanged', 'planValid', 'snapshotBound', 'sourceUnchanged'].sort());
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.checks), true);
  assert.equal(Object.isFrozen(report.failedChecks), true);
});

test('readback and counts remain candidate-only with zero mutations', () => {
  const { plan } = fixture();
  const report = buildSignoffReport(plan, readback(plan));
  assert.deepEqual(report.counts, { total: 3, keep: 3 });
  assert.equal(report.mutations, 0);
  assert.equal(report.children, undefined);
  assert.equal(report.readOnly, true);
  assert.equal(report.failedChecks.length, 0);
});

test('README and tool sources carry the no-formal-effect disclaimer and no removed human-decision requirements', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'packages/packs/experience/README.md'), 'utf8');
  const pure = fs.readFileSync(path.join(REPO_ROOT, 'packages/packs/experience/src/experience-stock-disposition.js'), 'utf8');
  const script = fs.readFileSync(path.join(REPO_ROOT, 'scripts/m72c4-stock-disposition.mjs'), 'utf8');
  assert.ok(readme.includes(EXPERIENCE_E7_ISOLATED_DISCLAIMER));
  assert.ok(readme.includes('本工具输出仅为隔离副本演练回执，不具备正式执行效力'));
  assert.equal(readme.includes('不具备用户签收效力'), false);
  const removed = ['decision' + 'Source', 'signed' + 'ByUser', 'decided' + 'By', 'signed' + 'By', '--' + 'decisions', '--confirm-' + 'user-signoff'];
  for (const token of removed) { assert.equal(pure.includes(token), false, 'pure:' + token); assert.equal(script.includes(token), false, 'script:' + token); }
  assert.ok(pure.includes(EXPERIENCE_E7_ISOLATED_DISCLAIMER));
  assert.ok(script.includes('--confirm-isolated'));
  assert.equal(script.includes('auto-retire'), false);
});
