// M7.2c4 disposition ledger schema and forbidden-value tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clusterExperienceStock, buildStockSnapshot, buildDispositionTemplate, validateDispositionLedger, EXPERIENCE_STOCK_DISPOSITIONS, EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS } from '../src/index.js';

function nodes() {
  const out = []; let i = 0;
  const add = (title) => { const id = 'n-' + String(i).padStart(3, '0'); i += 1; out.push({ id, state: 'candidate', revision: 1, data: { title, text: title + ' body ' + id, scope: 'tests' } }); };
  add('验收 测试 复核 证据 精确 同题 甲乙'); add('验收 测试 复核 证据 精确 同题 甲乙');
  add('回归 抽检 测试 复核 证据 alpha'); add('回归 抽检 测试 复核 证据 beta'); add('回归 抽检 测试 复核 证据 gamma');
  for (let k = 0; k < 209; k += 1) add('验收 唯一' + k + ' 条目' + k);
  for (let k = 0; k < 31; k += 1) add('契约 实现 类型 边界 条目' + k);
  for (let k = 0; k < 26; k += 1) add('规则 记忆 经验 技能 召回 条目' + k);
  for (let k = 0; k < 19; k += 1) add('发布 安装 打包 环境 条目' + k);
  for (let k = 0; k < 10; k += 1) add('文档 课件 界面 条目' + k);
  for (let k = 0; k < 8; k += 1) add('协作 流程 交接 成本 条目' + k);
  for (let k = 0; k < 29; k += 1) add('杂项 甲乙丙 条目' + k);
  return out;
}
function fixture() {
  const raw = nodes(); const cluster = clusterExperienceStock(raw);
  const snapshot = buildStockSnapshot(raw, cluster, { generatedAt: '2026-12-27T00:00:00.000Z' });
  const template = buildDispositionTemplate(snapshot, cluster);
  const rows = template.rows.map((row, index) => ({ ...row, decision: index === 2 ? 'retire' : (index === 3 ? 'needs-rewrite' : 'defer'), reasonCode: index === 2 ? 'legacy-retire' : (index === 3 ? 'needs-rewrite-review' : 'deferred'), decidedBy: 'user:alice', decidedAt: '2026-12-27T00:00:00.000Z', decisionSource: 'user' }));
  const ledger = { ...template, template: false, signedByUser: true, signedBy: 'user:alice', signedAt: '2026-12-27T00:00:00.000Z', rows };
  return { snapshot, cluster, ledger };
}
const invalid = (f, ledger) => validateDispositionLedger(ledger, f.snapshot, f.cluster);

test('allowed dispositions are only retire, needs-rewrite and defer; forbidden list is explicit', () => {
  assert.deepEqual([...EXPERIENCE_STOCK_DISPOSITIONS], ['retire', 'needs-rewrite', 'defer']);
  assert.deepEqual([...EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS], ['verify', 'activate', 'merge', 'delete', 'rewrite', 'promote', 'auto-promote', 'bulk-promote']);
  for (const forbidden of EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS) {
    const f = fixture(); const ledger = structuredClone(f.ledger); ledger.rows[10].decision = forbidden;
    const result = invalid(f, ledger);
    assert.equal(result.valid, false, forbidden);
    assert.ok(result.errors.some((issue) => issue.startsWith('forbidden-disposition:')), forbidden);
  }
});

test('unknown, duplicate and missing node ids are rejected with explicit errors', () => {
  const f = fixture();
  const unknown = structuredClone(f.ledger); unknown.rows[10].nodeId = 'unknown-node';
  let result = invalid(f, unknown);
  assert.equal(result.valid, false); assert.ok(result.errors.includes('unknown-node:unknown-node')); assert.ok(result.errors.includes('missing-node:n-010'));
  const duplicate = structuredClone(f.ledger); duplicate.rows[11].nodeId = duplicate.rows[10].nodeId;
  result = invalid(f, duplicate); assert.equal(result.valid, false); assert.ok(result.errors.some((issue) => issue.startsWith('duplicate-node:')));
  const missing = structuredClone(f.ledger); missing.rows.pop();
  result = invalid(f, missing); assert.equal(result.valid, false); assert.ok(result.errors.some((issue) => issue.includes('exactly one row per snapshot node'))); assert.ok(result.errors.some((issue) => issue.startsWith('missing-node:')));
});

test('template, unsigned or non-user decision sources cannot be applied', () => {
  const f = fixture();
  let ledger = structuredClone(f.ledger); ledger.template = true;
  let result = invalid(f, ledger); assert.equal(result.valid, false); assert.ok(result.errors.includes('template ledger cannot be applied'));
  ledger = structuredClone(f.ledger); ledger.signedByUser = false;
  result = invalid(f, ledger); assert.ok(result.errors.includes('signedByUser must be true'));
  ledger = structuredClone(f.ledger); ledger.rows[10].decisionSource = 'template';
  result = invalid(f, ledger); assert.ok(result.errors.includes('decision-source-not-user:n-010'));
  ledger = structuredClone(f.ledger); ledger.rows[10].decisionSource = 'cluster-advisor';
  result = invalid(f, ledger); assert.ok(result.errors.includes('decision-source-not-user:n-010'));
});

test('signedBy, signedAt, decidedBy and decidedAt are required for user-signed ledgers', () => {
  const f = fixture();
  for (const field of ['signedBy', 'signedAt']) {
    const ledger = structuredClone(f.ledger); ledger[field] = null;
    const result = invalid(f, ledger); assert.equal(result.valid, false, field);
    assert.ok(result.errors.some((issue) => issue.startsWith(field + ' must')));
  }
  for (const field of ['decidedBy', 'decidedAt']) {
    const ledger = structuredClone(f.ledger); ledger.rows[15][field] = null;
    const result = invalid(f, ledger); assert.equal(result.valid, false, field);
    assert.ok(result.errors.some((issue) => issue.startsWith(field + '-missing:n-015')));
  }
  const badAt = structuredClone(f.ledger); badAt.rows[15].decidedAt = 'not-a-date';
  assert.ok(invalid(f, badAt).errors.includes('decidedAt-missing:n-015'));
});

test('stale expectedRevision/dataHash and mismatched family/cluster/canonical fields fail closed', () => {
  const f = fixture();
  const staleRevision = structuredClone(f.ledger); staleRevision.rows[20].expectedRevision = 9;
  assert.ok(invalid(f, staleRevision).errors.includes('stale-revision:n-020'));
  const staleHash = structuredClone(f.ledger); staleHash.rows[20].dataHash = '0'.repeat(64);
  assert.ok(invalid(f, staleHash).errors.includes('stale-data-hash:n-020'));
  const family = structuredClone(f.ledger); family.rows[20].family = 'other';
  assert.ok(invalid(f, family).errors.includes('club-family-mismatch:n-020'));
  const cluster = structuredClone(f.ledger); cluster.rows[2].clusterId = 'stock-cluster:fake';
  assert.ok(invalid(f, cluster).errors.includes('cluster-mismatch:n-002'));
  const canonical = structuredClone(f.ledger); canonical.rows[2].canonicalNodeId = 'n-003';
  assert.ok(invalid(f, canonical).errors.includes('cluster-canonical-mismatch:n-002'));
});

test('reasonCode and note are short metadata; body-like or forbidden action text is rejected', () => {
  const f = fixture();
  let ledger = structuredClone(f.ledger); ledger.rows[10].note = 'x'.repeat(201);
  assert.ok(invalid(f, ledger).errors.includes('invalid-note:n-010'));
  ledger = structuredClone(f.ledger); ledger.rows[10].note = 'line\nbreak';
  assert.ok(invalid(f, ledger).errors.includes('invalid-note:n-010'));
  ledger = structuredClone(f.ledger); ledger.rows[10].reasonCode = 'has space';
  assert.ok(invalid(f, ledger).errors.includes('invalid-reasonCode:n-010'));
  for (const note of ['please verify all', 'then activate them', 'merge candidates', 'delete row', 'promote all', 'bulk-promote']) {
    ledger = structuredClone(f.ledger); ledger.rows[10].note = note;
    assert.ok(invalid(f, ledger).errors.includes('forbidden-disposition-text:n-010'), note);
  }
  ledger = structuredClone(f.ledger); ledger.rows[10].note = 'short observation note'; ledger.rows[10].reasonCode = 'keep-for-review';
  const result = invalid(f, ledger); assert.equal(result.valid, true, result.errors.join('; '));
});

test('validation, template and plan outputs are frozen and never mutate user input', () => {
  const f = fixture();
  const before = JSON.stringify(f.ledger);
  const result = invalid(f, f.ledger);
  assert.equal(result.valid, true, result.errors.join('; '));
  assert.equal(JSON.stringify(f.ledger), before, 'validator does not fill or mutate rows');
  assert.equal(Object.isFrozen(result), true); assert.equal(Object.isFrozen(result.counts), true);
  const template = buildDispositionTemplate(f.snapshot, f.cluster);
  assert.equal(Object.isFrozen(template), true); assert.equal(Object.isFrozen(template.rows), true);
  assert.equal(Object.isFrozen(f.snapshot), true);
  assert.equal(template.rows.every((row) => row.decisionSource === 'template' && row.decision === 'defer'), true);
});
