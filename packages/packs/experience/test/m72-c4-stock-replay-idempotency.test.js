// M7.2c4 digest determinism, idempotent replay and stale/tampered fail-closed tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { experiencePackPlugin } from '../src/index.js';
import { applyReceiptDigest, dispositionLedgerDigest, experienceDataDigest, canonicalDispositionJson } from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '../../../../scripts/m72c4-stock-disposition.mjs');
function runCli(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  let body = null; try { body = result.stdout.trim().length > 0 ? JSON.parse(result.stdout.trim().split('\n').pop()) : null; } catch { body = null; }
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, body };
}
async function makeDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-replay-'));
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
  const titles = ['验收 测试 复核 证据 精确 同题 甲乙', '验收 测试 复核 证据 精确 同题 甲乙', '回归 抽检 测试 复核 证据 alpha', '回归 抽检 测试 复核 证据 beta', '回归 抽检 测试 复核 证据 gamma'];
  for (let i = 0; i < titles.length; i += 1) {
    const id = 'n-' + String(i).padStart(3, '0'); const data = { title: titles[i], text: titles[i] + ' body ' + id, scope: 'tests' };
    store.run('INSERT INTO gam_nodes(id,type_id,schema_version,revision,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', id, 'experience.lesson', 1, 1, 'candidate', '2026-12-27T00:00:00.000Z', '2026-12-27T00:00:00.000Z');
    store.run('INSERT INTO gam_node_revisions(node_id,revision,type_id,schema_version,state,data_json,actor,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?)', id, 1, 'experience.lesson', 1, 'candidate', JSON.stringify(data), 'fixture', null, '2026-12-27T00:00:00.000Z');
  }
  await kernel.dispose();
  return { dir, dbPath: path.join(dir, 'engram.db') };
}
function readRows(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { db.exec('PRAGMA query_only = ON'); return db.prepare("SELECT n.id, n.state, n.revision, r.data_json FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision WHERE n.type_id='experience.lesson' ORDER BY n.id").all(); }
  finally { db.close(); }
}
function writeCommandCount(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { db.exec('PRAGMA query_only = ON'); return db.prepare('SELECT COUNT(*) AS n FROM write_commands').get().n; }
  finally { db.close(); }
}
function makeLedger(t, b) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-replay-out-'));
  t.after(() => { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} });
  const exported = runCli(['export', '--snapshot', b.dbPath, '--out', outDir]); assert.equal(exported.code, 0, exported.stderr);
  const template = JSON.parse(fs.readFileSync(path.join(outDir, 'disposition-template.json'), 'utf8'));
  const rows = template.rows.map((row) => ({ ...row, decision: row.nodeId === 'n-002' ? 'retire' : 'defer', reasonCode: row.nodeId === 'n-002' ? 'legacy-retire' : 'deferred', decidedBy: 'user:alice', decidedAt: '2026-12-27T00:00:00.000Z', decisionSource: 'user' }));
  const ledger = { ...template, template: false, signedByUser: true, signedBy: 'user:alice', signedAt: '2026-12-27T00:00:00.000Z', rows };
  const ledgerPath = path.join(outDir, 'decisions.json'); fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
  const snapshotPath = path.join(outDir, 'snapshot.json');
  return { ledger, ledgerPath, snapshotPath };
}
function applyArgs(dbPath, ledgerPath, receiptPath) { return ['apply', '--snapshot-copy', dbPath, '--decisions', ledgerPath, '--ledger-out', receiptPath, '--confirm-user-signoff', '--isolated-copy']; }

test('ledger and receipt digests are byte-level deterministic and independent of object key order', () => {
  const ledgerA = { version: 'v', snapshotDigest: 'a', clusterDigest: 'b', rows: [{ nodeId: 'n2', decision: 'defer' }, { nodeId: 'n1', decision: 'retire' }] };
  const ledgerB = { clusterDigest: 'b', rows: [{ decision: 'retire', nodeId: 'n1' }, { decision: 'defer', nodeId: 'n2' }], snapshotDigest: 'a', version: 'v' };
  assert.equal(dispositionLedgerDigest(ledgerA), dispositionLedgerDigest(ledgerB));
  assert.equal(dispositionLedgerDigest(ledgerA), dispositionLedgerDigest(ledgerA));
  const digest = dispositionLedgerDigest(ledgerA);
  ledgerA.rows[0].decision = 'needs-rewrite';
  assert.notEqual(dispositionLedgerDigest(ledgerA), digest);
  const receipt = { version: 'v', decisionDigest: 'd', counts: { retire: 1 }, nested: { b: 2, a: 1 } };
  assert.equal(applyReceiptDigest(receipt), applyReceiptDigest({ nested: { a: 1, b: 2 }, counts: { retire: 1 }, decisionDigest: 'd', version: 'v' }));
  assert.equal(experienceDataDigest({ b: 2, a: 1 }), experienceDataDigest({ a: 1, b: 2 }));
});

test('replaying the same apply with the same receipt is an idempotent no-op', async (t) => {
  const b = await makeDb(t); const { ledgerPath } = makeLedger(t, b);
  const receiptPath = path.join(b.dir, 'receipt.json');
  const first = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath)); assert.equal(first.code, 0, first.stderr);
  const rowsAfterFirst = readRows(b.dbPath); const auditAfterFirst = writeCommandCount(b.dbPath);
  const backupsAfterFirst = fs.readdirSync(b.dir).filter((name) => name.includes('.backup-')).length;
  const second = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.equal(second.code, 0, second.stderr);
  assert.equal(second.body.ok, true); assert.equal(second.body.alreadyApplied, true); assert.equal(second.body.idempotent, true);
  assert.deepEqual(readRows(b.dbPath), rowsAfterFirst, 'no second transition or revision bump');
  assert.equal(writeCommandCount(b.dbPath), auditAfterFirst, 'no duplicate audit row');
  assert.equal(fs.readdirSync(b.dir).filter((name) => name.includes('.backup-')).length, backupsAfterFirst, 'no redundant backup');
});

test('verify is read-only and repeated verify returns the same readback and receipt', async (t) => {
  const b = await makeDb(t); const { ledgerPath, snapshotPath } = makeLedger(t, b);
  const receiptPath = path.join(b.dir, 'receipt.json'); assert.equal(runCli(applyArgs(b.dbPath, ledgerPath, receiptPath)).code, 0);
  const receiptBefore = fs.readFileSync(receiptPath, 'utf8');
  const args = ['verify', '--snapshot-copy', b.dbPath, '--snapshot', snapshotPath, '--decisions', ledgerPath, '--receipt', receiptPath];
  const first = runCli(args); const second = runCli(args);
  assert.equal(first.code, 0, first.stderr); assert.equal(second.code, 0, second.stderr);
  const { generatedAt: firstGeneratedAt, ...firstReadback } = first.body.report.readback;
  const { generatedAt: secondGeneratedAt, ...secondReadback } = second.body.report.readback;
  assert.equal(typeof firstGeneratedAt, 'string'); assert.equal(typeof secondGeneratedAt, 'string');
  assert.deepEqual(firstReadback, secondReadback);
  assert.equal(first.body.report.decisionDigest, second.body.report.decisionDigest);
  assert.equal(first.body.report.postSnapshotDigest, second.body.report.postSnapshotDigest);
  assert.equal(fs.readFileSync(receiptPath, 'utf8'), receiptBefore);
});

test('external revision change before apply makes the user ledger stale and blocks writes', async (t) => {
  const b = await makeDb(t); const { ledgerPath } = makeLedger(t, b);
  const db = new DatabaseSync(b.dbPath);
  try { db.prepare("UPDATE gam_nodes SET revision = 2 WHERE id = 'n-000'").run(); db.prepare("UPDATE gam_node_revisions SET revision = 2, data_json = ? WHERE node_id = 'n-000' AND revision = 1").run(JSON.stringify({ title: 'changed', text: 'changed body', scope: 'tests' })); }
  finally { db.close(); }
  const receiptPath = path.join(b.dir, 'receipt.json');
  const result = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.equal(result.code, 3);
  assert.equal(fs.existsSync(receiptPath), false);
  assert.equal(fs.readdirSync(b.dir).some((name) => name.includes('.backup-')), false, 'stale preflight happens before backup/apply');
  const rows = readRows(b.dbPath); assert.equal(rows.find((row) => row.id === 'n-002').state, 'candidate');
});

test('body rewrite with the same revision or after apply is detected by hash and fails closed', async (t) => {
  const b1 = await makeDb(t); const l1 = makeLedger(t, b1);
  const db1 = new DatabaseSync(b1.dbPath);
  try { db1.prepare("UPDATE gam_node_revisions SET data_json = ? WHERE node_id = 'n-002' AND revision = 1").run(JSON.stringify({ title: 'rewritten', text: 'rewritten body', scope: 'tests' })); } finally { db1.close(); }
  const receiptPath1 = path.join(b1.dir, 'receipt.json');
  const rejected = runCli(applyArgs(b1.dbPath, l1.ledgerPath, receiptPath1));
  assert.equal(rejected.code, 3); assert.equal(fs.existsSync(receiptPath1), false);
  const b2 = await makeDb(t); const l2 = makeLedger(t, b2); const receiptPath2 = path.join(b2.dir, 'receipt.json');
  assert.equal(runCli(applyArgs(b2.dbPath, l2.ledgerPath, receiptPath2)).code, 0);
  const db2 = new DatabaseSync(b2.dbPath);
  try { db2.prepare("UPDATE gam_node_revisions SET data_json = ? WHERE node_id = 'n-004' AND revision = 1").run(JSON.stringify({ title: 'rewritten after', text: 'rewritten after body', scope: 'tests' })); } finally { db2.close(); }
  const tampered = runCli(['verify', '--snapshot-copy', b2.dbPath, '--snapshot', l2.snapshotPath, '--decisions', l2.ledgerPath, '--receipt', receiptPath2]);
  assert.equal(tampered.code, 5, tampered.stderr);
  assert.equal(tampered.body.ok, false); assert.ok(tampered.body.failedChecks.includes('bodiesUnchanged'));
});

test('a partially invalid ledger never creates a receipt, backup or partial transition', async (t) => {
  const b = await makeDb(t); const { ledger, ledgerPath, snapshotPath } = makeLedger(t, b);
  const bad = structuredClone(ledger); bad.rows[3].dataHash = '0'.repeat(64);
  const badPath = path.join(path.dirname(ledgerPath), 'bad-decisions.json'); fs.writeFileSync(badPath, JSON.stringify(bad, null, 2));
  const beforeBytes = fs.readFileSync(b.dbPath);
  const receiptPath = path.join(b.dir, 'receipt.json');
  const result = runCli(applyArgs(b.dbPath, badPath, receiptPath));
  assert.equal(result.code, 3); assert.equal(fs.existsSync(receiptPath), false);
  assert.equal(fs.readdirSync(b.dir).some((name) => name.includes('.backup-')), false);
  assert.deepEqual(fs.readFileSync(b.dbPath), beforeBytes);
});

test('receipt and backup are digest-consistent with the decision ledger and verify readback', async (t) => {
  const b = await makeDb(t); const { ledger, ledgerPath, snapshotPath } = makeLedger(t, b);
  const receiptPath = path.join(b.dir, 'receipt.json');
  assert.equal(runCli(applyArgs(b.dbPath, ledgerPath, receiptPath)).code, 0);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.receiptDigest, applyReceiptDigest(receipt));
  assert.equal(receipt.decisionDigest, dispositionLedgerDigest(ledger));
  assert.equal(receipt.retireNodes.length, 1); assert.equal(receipt.retireNodes[0].after.state, 'retired'); assert.equal(receipt.retireNodes[0].after.revision, 2);
  assert.equal(receipt.counts.retire, 1); assert.equal(receipt.counts['needs-rewrite'], 0); assert.equal(receipt.counts.defer, 4);
  assert.ok(fs.existsSync(receipt.backupPath));
  const backupRows = readRows(receipt.backupPath); assert.equal(backupRows.every((row) => row.state === 'candidate'), true);
  const verified = runCli(['verify', '--snapshot-copy', b.dbPath, '--snapshot', snapshotPath, '--decisions', ledgerPath, '--receipt', receiptPath]);
  assert.equal(verified.code, 0, verified.stderr);
  assert.equal(verified.body.report.postSnapshotDigest, receipt.postSnapshotDigest);
  assert.equal(verified.body.report.readback.backupPath, receipt.backupPath);
});


test('receipt replay rechecks the actual postDigest fail-closed when the receipt or current copy is tampered', async (t) => {
  const b = await makeDb(t); const { ledgerPath } = makeLedger(t, b);
  const receiptPath = path.join(b.dir, 'receipt.json'); assert.equal(runCli(applyArgs(b.dbPath, ledgerPath, receiptPath)).code, 0);
  const rowsBefore = readRows(b.dbPath);
  const tampered = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  tampered.postSnapshotDigest = '0'.repeat(64); tampered.receiptDigest = applyReceiptDigest(tampered);
  fs.writeFileSync(receiptPath, JSON.stringify(tampered, null, 2));
  const replay = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.equal(replay.code, 4); assert.match(replay.stderr, /postSnapshotDigest/u);
  assert.deepEqual(readRows(b.dbPath), rowsBefore, 'failed replay never mutates the isolated copy');
});

test('receipt replay rechecks the full node set and complete revision audit, failing closed on extra nodes or wrong reason', async (t) => {
  const b = await makeDb(t); const { ledgerPath, snapshotPath } = makeLedger(t, b);
  const receiptPath = path.join(b.dir, 'receipt.json'); assert.equal(runCli(applyArgs(b.dbPath, ledgerPath, receiptPath)).code, 0);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  // Add an extra candidate node and even update the receipt postDigest to match it: only the full node-set check can catch it.
  const db = new DatabaseSync(b.dbPath);
  try {
    const now = '2026-12-27T00:00:00.000Z';
    db.prepare('INSERT INTO gam_nodes(id,type_id,schema_version,revision,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').run('n-extra', 'experience.lesson', 1, 1, 'candidate', now, now);
    db.prepare('INSERT INTO gam_node_revisions(node_id,revision,type_id,schema_version,state,data_json,actor,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?)').run('n-extra', 1, 'experience.lesson', 1, 'candidate', JSON.stringify({ title: 'extra', text: 'extra body', scope: 'tests' }), 'fixture', null, now);
  } finally { db.close(); }
  const rowsAfterExtra = readRows(b.dbPath).map((row) => ({ id: row.id, state: row.state, revision: row.revision, dataHash: experienceDataDigest(JSON.parse(row.data_json)) }));
  const digestWithExtra = createHash('sha256').update(canonicalDispositionJson({ preDigest: receipt.snapshotDigest, nodes: rowsAfterExtra })).digest('hex');
  const withExtra = { ...receipt, postSnapshotDigest: digestWithExtra }; withExtra.receiptDigest = applyReceiptDigest(withExtra);
  fs.writeFileSync(receiptPath, JSON.stringify(withExtra, null, 2));
  const extraReplay = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.equal(extraReplay.code, 4); assert.match(extraReplay.stderr, /node set/u);
  // Fresh applied copy: corrupt only the retirement audit reason while keeping its digest prefix.
  const b2 = await makeDb(t); const l2 = makeLedger(t, b2); const receiptPath2 = path.join(b2.dir, 'receipt.json');
  assert.equal(runCli(applyArgs(b2.dbPath, l2.ledgerPath, receiptPath2)).code, 0);
  const appliedReceipt = JSON.parse(fs.readFileSync(receiptPath2, 'utf8'));
  const wrongReason = 'c4-disposition:' + appliedReceipt.decisionDigest.slice(0, 16) + ':legacy-retire-extra';
  const db2 = new DatabaseSync(b2.dbPath);
  try { db2.prepare("UPDATE gam_node_revisions SET reason = ? WHERE node_id = 'n-002' AND revision = 2").run(wrongReason); } finally { db2.close(); }
  const rowsBefore = readRows(b2.dbPath);
  const auditReplay = runCli(applyArgs(b2.dbPath, l2.ledgerPath, receiptPath2));
  assert.equal(auditReplay.code, 4); assert.match(auditReplay.stderr, /reason audit/u);
  assert.deepEqual(readRows(b2.dbPath), rowsBefore);
  assert.equal(fs.existsSync(l2.snapshotPath), true);
});

test('verify requires the signed snapshot artifact and rejects a ledger with a mismatched signed snapshotDigest', async (t) => {
  const b = await makeDb(t); const { ledger, ledgerPath, snapshotPath } = makeLedger(t, b);
  const receiptPath = path.join(b.dir, 'receipt.json'); assert.equal(runCli(applyArgs(b.dbPath, ledgerPath, receiptPath)).code, 0);
  const missing = runCli(['verify', '--snapshot-copy', b.dbPath, '--decisions', ledgerPath, '--receipt', receiptPath]);
  assert.equal(missing.code, 4); assert.match(missing.stderr, /signed-snapshot/u);
  const badLedger = { ...ledger, snapshotDigest: '0'.repeat(64) };
  const badPath = path.join(path.dirname(ledgerPath), 'bad-snapshot-decisions.json'); fs.writeFileSync(badPath, JSON.stringify(badLedger, null, 2));
  const rejected = runCli(['verify', '--snapshot-copy', b.dbPath, '--snapshot', snapshotPath, '--decisions', badPath, '--receipt', receiptPath]);
  assert.equal(rejected.code, 4); assert.match(rejected.stderr, /snapshotDigest does not match the signed snapshot artifact/u);
  assert.equal(rejected.body, null);
});

test('verify compares the complete retire audit reason (digest16 + full reasonCode), not a prefix', async (t) => {
  const b = await makeDb(t); const { ledgerPath, snapshotPath } = makeLedger(t, b);
  const receiptPath = path.join(b.dir, 'receipt.json'); assert.equal(runCli(applyArgs(b.dbPath, ledgerPath, receiptPath)).code, 0);
  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  const wrongReason = 'c4-disposition:' + receipt.decisionDigest.slice(0, 16) + ':legacy-retire-extra';
  const db = new DatabaseSync(b.dbPath);
  try { db.prepare("UPDATE gam_node_revisions SET reason = ? WHERE node_id = 'n-002' AND revision = 2").run(wrongReason); } finally { db.close(); }
  const checked = runCli(['verify', '--snapshot-copy', b.dbPath, '--snapshot', snapshotPath, '--decisions', ledgerPath, '--receipt', receiptPath]);
  assert.equal(checked.code, 5); assert.equal(checked.body.ok, false);
  assert.ok(checked.body.failedChecks.includes('auditOnlySupervisorRows'));
  assert.equal(checked.body.report.readback.auditRows, 0, 'wrong suffix must not count as a matching audit row');
});

test('an already-applied copy without its receipt fails closed and never silently reapplies', async (t) => {
  const b = await makeDb(t); const { ledgerPath } = makeLedger(t, b);
  const receiptPath = path.join(b.dir, 'receipt.json'); assert.equal(runCli(applyArgs(b.dbPath, ledgerPath, receiptPath)).code, 0);
  fs.rmSync(receiptPath);
  const rowsBefore = readRows(b.dbPath); const auditBefore = writeCommandCount(b.dbPath);
  const replay = runCli(applyArgs(b.dbPath, ledgerPath, receiptPath));
  assert.equal(replay.code, 3, 'retired snapshot no longer matches candidate-only user ledger');
  assert.equal(fs.existsSync(receiptPath), false);
  assert.deepEqual(readRows(b.dbPath), rowsBefore); assert.equal(writeCommandCount(b.dbPath), auditBefore);
});
