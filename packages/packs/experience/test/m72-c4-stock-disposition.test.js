// M7.2c4 minimal system rehearsal preview/plan tests (no human decision fields).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  EXPERIENCE_DISPOSITION_VERSION, EXPERIENCE_REHEARSAL_ACTOR, EXPERIENCE_STOCK_POLICY_VERSION,
  EXPERIENCE_E7_ISOLATED_DISCLAIMER, buildStockSnapshot, buildDispositionPlan, buildDispositionTemplate,
  validateDispositionLedger,
} from '../src/experience-stock-disposition.js';
import { clusterExperienceStock } from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '../../../../scripts/m72c4-stock-disposition.mjs');
function makeDb(dir, count = 3) {
  const file = path.join(dir, 'copy.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE gam_nodes(id TEXT PRIMARY KEY, type_id TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL); CREATE TABLE gam_node_revisions(node_id TEXT NOT NULL, revision INTEGER NOT NULL, data_json TEXT NOT NULL);');
  for (let i = 0; i < count; i += 1) {
    const id = 'stock-' + String(i).padStart(3, '0');
    const data = { title: '验收 测试 复核 证据 条目' + i, text: 'When checking stock, always verify rehearsal evidence ' + i, scope: 'tests', conditions: ['tests'] };
    db.prepare('INSERT INTO gam_nodes(id,type_id,state,revision) VALUES (?,?,?,?)').run(id, 'experience.lesson', 'candidate', 1);
    db.prepare('INSERT INTO gam_node_revisions(node_id,revision,data_json) VALUES (?,?,?)').run(id, 1, JSON.stringify(data));
  }
  db.close();
  return file;
}
function fixture(t, count = 3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-preview-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return { dir, file: makeDb(dir, count) };
}
function run(args) { return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' }); }
function nodesFrom(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare("SELECT n.id,n.state,n.revision,r.data_json FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision ORDER BY n.id").all().map((row) => ({ id: row.id, state: row.state, revision: row.revision, data: JSON.parse(row.data_json) })); } finally { db.close(); }
}

test('preview emits a read-only system rehearsal plan for all candidate stock with zero mutations', (t) => {
  const { file } = fixture(t, 12);
  const result = run(['preview', '--snapshot', file]);
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.version, EXPERIENCE_DISPOSITION_VERSION);
  assert.equal(plan.actor, EXPERIENCE_REHEARSAL_ACTOR);
  assert.equal(plan.policyVersion, EXPERIENCE_STOCK_POLICY_VERSION);
  assert.equal(plan.readOnly, true);
  assert.equal(plan.mutations, 0);
  assert.equal(plan.rows.length, 12);
  assert.equal(plan.counts.total, 12);
  assert.equal(plan.counts.keep, 12);
  assert.ok(plan.rows.every((row) => row.decision === 'keep' && row.reason === 'c4-rehearsal-preserves-candidate' && row.state === 'candidate'));
});

test('plan rows contain only system fields and no human-decision fields anywhere', (t) => {
  const { file } = fixture(t, 4);
  const plan = JSON.parse(run(['preview', '--snapshot', file]).stdout);
  const humanKeys = ['decision' + 'Source', 'signed' + 'ByUser', 'decided' + 'By', 'signed' + 'By'];
  const serialized = JSON.stringify(plan);
  for (const key of humanKeys) assert.equal(serialized.includes('"' + key + '"'), false, key);
  assert.equal('rows' in plan, true);
  for (const row of plan.rows) {
    assert.deepEqual(Object.keys(row).sort(), ['canonicalNodeId', 'clusterId', 'clusterReason', 'dataHash', 'decision', 'expectedRevision', 'family', 'nodeId', 'reason', 'state', 'title'].sort());
  }
});

test('preview never modifies the explicit snapshot copy or creates journal/ledger tables', (t) => {
  const { file } = fixture(t);
  const before = fs.readFileSync(file);
  assert.equal(run(['preview', '--snapshot', file]).status, 0);
  assert.deepEqual(fs.readFileSync(file), before);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((row) => row.name);
    assert.deepEqual(tables, ['gam_node_revisions', 'gam_nodes']);
  } finally { db.close(); }
});

test('cluster family and cluster ids are carried as read-only advice, never as dispositions', (t) => {
  const { file } = fixture(t, 4);
  const plan = JSON.parse(run(['preview', '--snapshot', file]).stdout);
  assert.ok(plan.rows.every((row) => typeof row.family === 'string'));
  const cluster = clusterExperienceStock(nodesFrom(file));
  assert.equal(cluster.total, 4);
  assert.equal(plan.snapshotDigest.length, 64);
  assert.equal(plan.clusterDigest.length, 64);
});

test('preview planDigest is deterministic across repeated calls', (t) => {
  const { file } = fixture(t, 5);
  const first = JSON.parse(run(['preview', '--snapshot', file]).stdout);
  const second = JSON.parse(run(['preview', '--snapshot', file]).stdout);
  assert.equal(first.planDigest, second.planDigest);
  assert.equal(first.snapshotDigest, second.snapshotDigest);
  assert.equal(first.sourceFileSha256, second.sourceFileSha256);
});

test('plan validation binds snapshot revision and dataHash', (t) => {
  const { file } = fixture(t);
  const nodes = nodesFrom(file);
  const cluster = clusterExperienceStock(nodes);
  const snapshot = buildStockSnapshot(nodes, cluster);
  const plan = buildDispositionPlan(snapshot, cluster);
  assert.equal(validateDispositionLedger(plan, snapshot, cluster).valid, true);
  const tampered = { ...plan, rows: plan.rows.map((row, index) => index === 0 ? { ...row, dataHash: '0'.repeat(64) } : row) };
  const result = validateDispositionLedger(tampered, snapshot, cluster);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((error) => error.includes('snapshot binding mismatch') || error.includes('planDigest mismatch')));
  const forgedSnapshot = { ...snapshot, snapshotDigest: '1'.repeat(64) };
  assert.equal(validateDispositionLedger(plan, forgedSnapshot, cluster).valid, false);
});

test('plan validation rejects every forbidden disposition including retire/verify/activate/auto-retire', (t) => {
  const { file } = fixture(t);
  const nodes = nodesFrom(file);
  const cluster = clusterExperienceStock(nodes);
  const snapshot = buildStockSnapshot(nodes, cluster);
  const plan = buildDispositionPlan(snapshot, cluster);
  for (const forbidden of ['retire', 'needs-rewrite', 'verify', 'activate', 'merge', 'delete', 'rewrite', 'promote', 'auto-promote', 'bulk-promote', 'auto-stale', 'auto-retire']) {
    const altered = { ...plan, rows: plan.rows.map((row, index) => index === 0 ? { ...row, decision: forbidden } : row) };
    const result = validateDispositionLedger(altered, snapshot, cluster);
    assert.equal(result.valid, false, forbidden);
    assert.ok(result.errors.some((error) => error.includes('forbidden rehearsal decision') || error.includes('planDigest mismatch')), forbidden);
  }
});

test('non-candidate stock is refused and legacy template helper returns only the system keep plan', (t) => {
  const { dir, file } = fixture(t);
  const nodes = nodesFrom(file);
  const snapshot = buildStockSnapshot(nodes, clusterExperienceStock(nodes));
  const plan = buildDispositionTemplate(snapshot, clusterExperienceStock(nodes));
  assert.equal(plan.formalSignoff, false);
  assert.ok(plan.rows.every((row) => row.decision === 'keep'));
  assert.ok(plan.disclaimer.includes('不具备正式执行效力'));
  const db = new DatabaseSync(file); db.prepare("UPDATE gam_nodes SET state='retired' WHERE id=?").run(nodes[0].id); db.close();
  const result = run(['preview', '--snapshot', file]);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.ok(fs.existsSync(dir));
});
