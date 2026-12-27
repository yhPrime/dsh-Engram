// M7.2c4 isolated-copy apply tests (explicit temp copy only; no live DB).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { experiencePackPlugin } from '../src/index.js';
import { experienceDataDigest, applyReceiptDigest } from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '../../../../scripts/m72c4-stock-disposition.mjs');
function runCli(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  let body = null;
  try { body = result.stdout.trim().length > 0 ? JSON.parse(result.stdout.trim().split('\n').pop()) : null; } catch { body = null; }
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, body };
}
function fiveNodes() {
  const titles = ['验收 测试 复核 证据 精确 同题 甲乙', '验收 测试 复核 证据 精确 同题 甲乙', '回归 抽检 测试 复核 证据 alpha', '回归 抽检 测试 复核 证据 beta', '回归 抽检 测试 复核 证据 gamma'];
  return titles.map((title, index) => ({ id: 'n-' + String(index).padStart(3, '0'), data: { title, text: title + ' body n-' + index, scope: 'tests' } }));
}
async function makeDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-apply-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: dir }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  const store = kernel.ctx.get('sqliteStore');
  const now = '2026-12-27T00:00:00.000Z';
  for (const spec of fiveNodes()) {
    store.run('INSERT INTO gam_nodes(id,type_id,schema_version,revision,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', spec.id, 'experience.lesson', 1, 1, 'candidate', now, now);
    store.run('INSERT INTO gam_node_revisions(node_id,revision,type_id,schema_version,state,data_json,actor,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?)', spec.id, 1, 'experience.lesson', 1, 'candidate', JSON.stringify(spec.data), 'fixture', null, now);
  }
  await kernel.dispose();
  return { dir, dbPath: path.join(dir, 'engram.db') };
}
function readNodes(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { db.exec('PRAGMA query_only = ON'); return db.prepare("SELECT n.id, n.state, n.revision, r.data_json FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision WHERE n.type_id='experience.lesson' ORDER BY n.id").all().map((row) => ({ ...row, data: JSON.parse(row.data_json) })); }
  finally { db.close(); }
}
function tableCounts(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { db.exec('PRAGMA query_only = ON'); const n = (table) => { const found = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table); return found ? db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n : 0; }; return { evidence: n('governance_evidence'), reviews: n('governance_reviews'), feedback: n('governance_feedback'), telemetry: n('experience_usage_events') }; }
  finally { db.close(); }
}
function makeUserLedger(t, dbPath, { retireIds = ['n-002'], rewriteIds = ['n-003'], signedBy = 'user:alice' } = {}) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-out-'));
  t.after(() => { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} });
  const exported = runCli(['export', '--snapshot', dbPath, '--out', outDir]);
  assert.equal(exported.code, 0, exported.stderr);
  const template = JSON.parse(fs.readFileSync(path.join(outDir, 'disposition-template.json'), 'utf8'));
  const rows = template.rows.map((row) => ({
    ...row,
    decision: retireIds.includes(row.nodeId) ? 'retire' : (rewriteIds.includes(row.nodeId) ? 'needs-rewrite' : 'defer'),
    reasonCode: retireIds.includes(row.nodeId) ? 'legacy-retire' : (rewriteIds.includes(row.nodeId) ? 'needs-rewrite-review' : 'deferred'),
    decidedBy: signedBy, decidedAt: '2026-12-27T00:00:00.000Z', decisionSource: 'user',
  }));
  const ledger = { ...template, template: false, signedByUser: true, signedBy, signedAt: '2026-12-27T00:00:00.000Z', rows };
  const ledgerPath = path.join(outDir, 'decisions.json');
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
  return { ledger, ledgerPath, snapshotPath: path.join(outDir, 'snapshot.json'), outDir, exported };
}
function applyArgs(dbPath, ledgerPath, receiptPath, extra = []) {
  return ['apply', '--snapshot-copy', dbPath, '--decisions', ledgerPath, '--ledger-out', receiptPath, '--confirm-user-signoff', '--isolated-copy', ...extra];
}

test('export reads a copy read-only, writes snapshot/cluster/template and leaves the database untouched', async (t) => {
  const b = await makeDb(t);
  const beforeBytes = createHash('sha256').update(fs.readFileSync(b.dbPath)).digest('hex');
  const beforeNodes = readNodes(b.dbPath);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-export-'));
  t.after(() => { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} });
  const result = runCli(['export', '--snapshot', b.dbPath, '--out', outDir]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.body.ok, true); assert.equal(result.body.readOnly, true); assert.equal(result.body.total, 5);
  const snapshot = JSON.parse(fs.readFileSync(path.join(outDir, 'snapshot.json'), 'utf8'));
  const template = JSON.parse(fs.readFileSync(path.join(outDir, 'disposition-template.json'), 'utf8'));
  assert.equal(snapshot.total, 5);
  assert.equal(template.template, true); assert.equal(template.signedByUser, false);
  assert.ok(template.rows.every((row) => row.decision === 'defer' && row.decisionSource === 'template'));
  assert.ok(fs.existsSync(path.join(outDir, 'cluster.json'))); assert.ok(fs.existsSync(path.join(outDir, 'disposition-template.md')));
  assert.equal(createHash('sha256').update(fs.readFileSync(b.dbPath)).digest('hex'), beforeBytes);
  assert.deepEqual(readNodes(b.dbPath).map((row) => [row.id, row.state, row.revision]), beforeNodes.map((row) => [row.id, row.state, row.revision]));
});

test('apply retires only retire rows and leaves needs-rewrite/defer rows completely unchanged', async (t) => {
  const b = await makeDb(t);
  const { ledgerPath } = makeUserLedger(t, b.dbPath);
  const receiptPath = path.join(b.dir, 'receipt.json');
  const before = readNodes(b.dbPath);
  const result = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.body.ok, true);
  const after = readNodes(b.dbPath); const byId = new Map(after.map((row) => [row.id, row]));
  assert.equal(byId.get('n-002').state, 'retired'); assert.equal(byId.get('n-002').revision, 2);
  for (const id of ['n-000', 'n-001', 'n-003', 'n-004']) { const old = before.find((row) => row.id === id); const cur = byId.get(id); assert.equal(cur.state, 'candidate', id); assert.equal(cur.revision, 1, id); assert.equal(cur.data_json, old.data_json, id); }
  assert.equal(after.length, 5);
  assert.ok(fs.existsSync(receiptPath));
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.receiptDigest, applyReceiptDigest(receipt));
  assert.equal(receipt.counts.retire, 1); assert.equal(receipt.counts['needs-rewrite'], 1); assert.equal(receipt.counts.defer, 3);
});

test('apply preserves every body data hash and the node id set', async (t) => {
  const b = await makeDb(t);
  const { ledgerPath } = makeUserLedger(t, b.dbPath);
  const before = readNodes(b.dbPath); const receiptPath = path.join(b.dir, 'receipt.json');
  const result = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.equal(result.code, 0, result.stderr);
  const after = readNodes(b.dbPath);
  assert.deepEqual(after.map((row) => row.id), before.map((row) => row.id));
  for (const old of before) {
    const cur = after.find((row) => row.id === old.id);
    assert.equal(experienceDataDigest(cur.data), experienceDataDigest(old.data), 'body unchanged: ' + old.id);
    assert.equal(cur.data_json, old.data_json, 'data_json byte-identical: ' + old.id);
  }
  assert.equal(after.filter((row) => row.state === 'retired').length, 1);
  assert.equal(after.filter((row) => row.state === 'candidate').length, 4);
});

test('apply writes exactly one supervisor audit row with the c4-disposition reason and zero governance/telemetry writes', async (t) => {
  const b = await makeDb(t);
  const { ledger, ledgerPath } = makeUserLedger(t, b.dbPath);
  const beforeCounts = tableCounts(b.dbPath);
  const receiptPath = path.join(b.dir, 'receipt.json');
  const result = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.equal(result.code, 0, result.stderr);
  const afterCounts = tableCounts(b.dbPath);
  assert.deepEqual(afterCounts, beforeCounts, 'no evidence/reviews/feedback/telemetry rows are created');
  const db = new DatabaseSync(b.dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');
    const rows = db.prepare("SELECT actor, reason FROM gam_node_revisions WHERE node_id = 'n-002' AND revision = 2").all();
    assert.equal(rows.length, 1, 'the retired node revision carries the supervisor audit actor/reason');
    assert.equal(rows[0].actor, 'user:alice');
    assert.match(rows[0].reason, /^c4-disposition:[0-9a-f]{16}:legacy-retire$/u);
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    assert.equal(rows[0].reason.slice('c4-disposition:'.length, 'c4-disposition:'.length + 16), receipt.decisionDigest.slice(0, 16));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM write_commands').get().n, 0, 'public ExperiencePack.retire records the audit on the node revision, not as a user-approved write_command');
  } finally { db.close(); }
  assert.equal(ledger.rows.length, 5);
});

test('apply auto-creates a backup containing the pre-apply candidate state', async (t) => {
  const b = await makeDb(t);
  const { ledgerPath } = makeUserLedger(t, b.dbPath);
  const receiptPath = path.join(b.dir, 'receipt.json');
  const result = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.equal(result.code, 0, result.stderr);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  assert.ok(receipt.backupPath && fs.existsSync(receipt.backupPath), 'backup path exists');
  assert.ok(receipt.backupPath.startsWith(b.dbPath));
  const backup = readNodes(receipt.backupPath);
  assert.equal(backup.length, 5);
  assert.equal(backup.every((row) => row.state === 'candidate' && row.revision === 1), true);
  assert.equal(readNodes(b.dbPath).find((row) => row.id === 'n-002').state, 'retired');
});

test('a failure inside the isolated apply transaction rolls back all retire rows and writes no receipt', async (t) => {
  const b = await makeDb(t);
  const { ledgerPath } = makeUserLedger(t, b.dbPath, { retireIds: ['n-000', 'n-001'] });
  const db = new DatabaseSync(b.dbPath);
  try { db.exec("CREATE TRIGGER c4_abort_second BEFORE UPDATE ON gam_nodes WHEN NEW.id = 'n-001' AND NEW.state = 'retired' BEGIN SELECT RAISE(ABORT, 'injected failure'); END"); }
  finally { db.close(); }
  const receiptPath = path.join(b.dir, 'receipt.json');
  const before = readNodes(b.dbPath);
  const result = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.notEqual(result.code, 0);
  assert.equal(fs.existsSync(receiptPath), false, 'failed apply never writes a receipt');
  const after = readNodes(b.dbPath);
  assert.deepEqual(after.map((row) => [row.id, row.state, row.revision, row.data_json]), before.map((row) => [row.id, row.state, row.revision, row.data_json]));
  assert.ok(fs.readdirSync(b.dir).some((name) => name.includes('.backup-')), 'backup remains after rollback');
});

test('verify reads the applied isolated copy without writing and reports machine-verified E-7 readback', async (t) => {
  const b = await makeDb(t);
  const { ledgerPath, snapshotPath } = makeUserLedger(t, b.dbPath);
  const receiptPath = path.join(b.dir, 'receipt.json');
  const applied = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.equal(applied.code, 0, applied.stderr);
  const beforeBytes = createHash('sha256').update(fs.readFileSync(b.dbPath)).digest('hex');
  const verified = runCli(['verify', '--snapshot-copy', b.dbPath, '--snapshot', snapshotPath, '--decisions', ledgerPath, '--receipt', receiptPath]);
  assert.equal(verified.code, 0, verified.stderr);
  assert.equal(verified.body.ok, true); assert.equal(verified.body.machineVerified, true);
  assert.equal(verified.body.report.formalSignoff, false); assert.equal(verified.body.report.requiresUserSignoff, true);
  assert.deepEqual([...verified.body.report.failedChecks], []);
  const readback = verified.body.report.readback;
  assert.equal(readback.totalNodes, 5); assert.equal(readback.nodeSetUnchanged, true);
  assert.equal(readback.allDataHashesUnchanged, true); assert.equal(readback.onlyRetireTransitions, true);
  assert.equal(readback.auditActor, 'user:alice'); assert.equal(readback.auditRows, 1);
  assert.equal(readback.promotedNodes, 0); assert.equal(readback.evidenceCreated, 0); assert.equal(readback.telemetryCreated, 0);
  assert.equal(createHash('sha256').update(fs.readFileSync(b.dbPath)).digest('hex'), beforeBytes);
});

test('verify fails closed when a retired node is tampered back to candidate after apply', async (t) => {
  const b = await makeDb(t);
  const { ledgerPath, snapshotPath } = makeUserLedger(t, b.dbPath);
  const receiptPath = path.join(b.dir, 'receipt.json');
  assert.equal(runCli(applyArgs(b.dbPath, ledgerPath, receiptPath)).code, 0);
  const db = new DatabaseSync(b.dbPath);
  try { db.prepare("UPDATE gam_nodes SET state = 'candidate' WHERE id = 'n-002'").run(); } finally { db.close(); }
  const verified = runCli(['verify', '--snapshot-copy', b.dbPath, '--snapshot', snapshotPath, '--decisions', ledgerPath, '--receipt', receiptPath]);
  assert.equal(verified.code, 5);
  assert.equal(verified.body.ok, false); assert.equal(verified.body.machineVerified, false);
  assert.ok(verified.body.failedChecks.includes('onlyRetireTransitions'));
  assert.equal(verified.body.report.formalSignoff, false);
});
