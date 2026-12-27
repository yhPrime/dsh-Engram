// M7.2c4 system rehearsal plan schema/forbidden fields tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPERIENCE_DISPOSITION_VERSION, EXPERIENCE_REHEARSAL_ACTOR, EXPERIENCE_STOCK_POLICY_VERSION,
  EXPERIENCE_E7_ISOLATED_DISCLAIMER, EXPERIENCE_STOCK_DISPOSITIONS, EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS,
  buildStockSnapshot, buildDispositionPlan, validateDispositionLedger, experienceDataDigest, canonicalDispositionJson,
} from '../src/experience-stock-disposition.js';
import { clusterExperienceStock } from '../src/index.js';

function nodes() {
  return [1, 2, 3].map((i) => ({ id: 'node-' + i, state: 'candidate', revision: 1, data: { title: '验收 测试 条目' + i, text: 'When testing, always verify evidence ' + i, scope: 'tests', conditions: ['tests'] } }));
}
function fixture() {
  const source = nodes();
  const cluster = clusterExperienceStock(source);
  const snapshot = buildStockSnapshot(source, cluster, { generatedAt: '2026-12-27T00:00:00.000Z' });
  const plan = buildDispositionPlan(snapshot, cluster);
  return { source, cluster, snapshot, plan };
}

test('system plan is valid, frozen and exposes no fillable user template', () => {
  const { snapshot, plan, cluster } = fixture();
  assert.equal(plan.version, EXPERIENCE_DISPOSITION_VERSION);
  assert.equal(plan.actor, EXPERIENCE_REHEARSAL_ACTOR);
  assert.equal(plan.policyVersion, EXPERIENCE_STOCK_POLICY_VERSION);
  assert.equal(plan.formalSignoff, false);
  assert.equal(plan.mutations, 0);
  assert.equal(plan.disclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.rows), true);
  assert.deepEqual(validateDispositionLedger(plan, snapshot, cluster), { valid: true, errors: [], counts: { total: 3, keep: 3 } });
  assert.deepEqual([...EXPERIENCE_STOCK_DISPOSITIONS], ['keep']);
});

test('unknown row fields including human-decision-shaped keys are rejected', () => {
  const { snapshot, plan, cluster } = fixture();
  const forgedKey = 'decision' + 'Source';
  const altered = { ...plan, rows: plan.rows.map((row, index) => index === 0 ? { ...row, [forgedKey]: 'user' } : row) };
  const result = validateDispositionLedger(altered, snapshot, cluster);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('unexpected plan row field')));
});

test('duplicate plan node rows are rejected', () => {
  const { snapshot, plan, cluster } = fixture();
  const altered = { ...plan, rows: [...plan.rows, plan.rows[0]] };
  const result = validateDispositionLedger(altered, snapshot, cluster);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('duplicate plan row')));
});

test('missing and unknown plan rows are rejected', () => {
  const { snapshot, plan, cluster } = fixture();
  const missing = { ...plan, rows: plan.rows.slice(0, -1) };
  const missingResult = validateDispositionLedger(missing, snapshot, cluster);
  assert.equal(missingResult.valid, false);
  assert.ok(missingResult.errors.some((error) => error.includes('missing plan row')));
  const extra = { ...plan, rows: [...plan.rows, { ...plan.rows[0], nodeId: 'node-unknown' }] };
  const extraResult = validateDispositionLedger(extra, snapshot, cluster);
  assert.equal(extraResult.valid, false);
  assert.ok(extraResult.errors.some((error) => error.includes('unknown plan node')));
});

test('plan actor, policy, mutation count, formalSignoff and disclaimer must match system rehearsal', () => {
  const { snapshot, plan, cluster } = fixture();
  for (const [field, value] of [['actor', 'human:approver'], ['policyVersion', 'other-policy'], ['mutations', 1], ['formalSignoff', true], ['disclaimer', 'signed by user']]) {
    const altered = { ...plan, [field]: value };
    const result = validateDispositionLedger(altered, snapshot, cluster);
    assert.equal(result.valid, false, field);
    assert.ok(result.errors.length > 0, field);
  }
});

test('snapshot binding rejects revision/dataHash mismatch and cluster digest drift', () => {
  const { snapshot, plan, cluster } = fixture();
  for (const field of ['expectedRevision', 'dataHash', 'state']) {
    const altered = { ...plan, rows: plan.rows.map((row, i) => i === 0 ? { ...row, [field]: field === 'expectedRevision' ? 9 : (field === 'state' ? 'active' : 'f'.repeat(64)) } : row) };
    const result = validateDispositionLedger(altered, snapshot, cluster);
    assert.equal(result.valid, false, field);
    assert.ok(result.errors.some((error) => error.includes('snapshot binding mismatch') || error.includes('planDigest mismatch')), field);
  }
  const badCluster = validateDispositionLedger(plan, snapshot, { ...cluster, total: 99 });
  assert.equal(badCluster.valid, false);
  assert.ok(badCluster.errors.some((error) => error.includes('clusterDigest mismatch')));
});

test('non-candidate snapshot stock is rejected and no body text is stored in plan rows', () => {
  const { snapshot, plan, cluster } = fixture();
  const activeSource = [{ ...nodes()[0], state: 'active' }, ...nodes().slice(1)];
  const activeSnapshot = buildStockSnapshot(activeSource, clusterExperienceStock(activeSource));
  assert.equal(Object.keys(activeSnapshot.stateCounts).includes('active'), true);
  const result = validateDispositionLedger(plan, activeSnapshot, clusterExperienceStock(activeSource));
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('planDigest mismatch') || error.includes('snapshotDigest mismatch') || error.includes('candidate stock only')));
  for (const row of plan.rows) {
    assert.equal(Object.prototype.hasOwnProperty.call(row, 'text'), false);
    assert.equal(JSON.stringify(row).includes('When testing'), false);
    assert.equal(row.dataHash, experienceDataDigest(nodes().find((node) => node.id === row.nodeId).data));
  }
  assert.equal(canonicalDispositionJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.ok(EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS.includes('retire'));
});
