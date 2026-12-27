// M7.2c4 isolated apply rehearsal tests (zero database mutations, explicit operator confirmation).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { EXPERIENCE_REHEARSAL_ACTOR, EXPERIENCE_STOCK_POLICY_VERSION, EXPERIENCE_E7_ISOLATED_DISCLAIMER } from '../src/experience-stock-disposition.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '../../../../scripts/m72c4-stock-disposition.mjs');
function createDb(file, count = 3, mutate = null) {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE gam_nodes(id TEXT PRIMARY KEY, type_id TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL); CREATE TABLE gam_node_revisions(node_id TEXT NOT NULL, revision INTEGER NOT NULL, data_json TEXT NOT NULL);');
  for (let i = 0; i < count; i += 1) {
    const id = 'stock-' + String(i).padStart(3, '0');
    const data = { title: '验收 测试 复核 条目' + i, text: 'When rehearsing, always verify evidence ' + i, scope: 'tests', conditions: ['tests'] };
    db.prepare('INSERT INTO gam_nodes(id,type_id,state,revision) VALUES (?,?,?,?)').run(id, 'experience.lesson', 'candidate', 1);
    db.prepare('INSERT INTO gam_node_revisions(node_id,revision,data_json) VALUES (?,?,?)').run(id, 1, JSON.stringify(data));
  }
  if (mutate) db.exec(mutate);
  db.close();
}
function setup(t, { count = 3, mutate = null, copyMutate = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-apply-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const source = path.join(dir, 'snapshot.db');
  const isolated = path.join(dir, 'isolated.db');
  const report = path.join(dir, 'report.json');
  createDb(source, count, mutate);
  const copyDir = copyMutate === null ? dir : fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-iso-'));
  if (copyMutate !== null) t.after(() => fs.rmSync(copyDir, { recursive: true, force: true }));
  const iso = copyMutate === null ? isolated : path.join(copyDir, 'isolated.db');
  createDb(iso, count, copyMutate);
  return { dir, source, isolated: iso, report };
}
function run(args, options = {}) { return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', ...options }); }
function applyArgs(s) { return ['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated, '--confirm-isolated', '--report-out', s.report]; }
function readAll(file) { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare('SELECT n.id,n.state,n.revision,r.data_json FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision ORDER BY n.id').all(); } finally { db.close(); } }

test('apply rehearsal without explicit operator confirmation refuses before writing anything', (t) => {
  const s = setup(t); const before = fs.readFileSync(s.isolated);
  const args = applyArgs(s).filter((item) => item !== '--confirm-isolated');
  const result = run(args);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /confirm-isolated/);
  assert.equal(fs.existsSync(s.report), false);
  assert.deepEqual(fs.readFileSync(s.isolated), before);
});

test('apply rehearsal succeeds with two explicit copies and emits a system-only receipt', (t) => {
  const s = setup(t, { count: 5 });
  const result = run(applyArgs(s));
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.mode, 'apply-rehearsal');
  assert.equal(summary.mutations, 0);
  assert.equal(summary.formalSignoff, false);
  assert.equal(summary.rehearsalOnly, true);
  assert.equal(summary.actor, EXPERIENCE_REHEARSAL_ACTOR);
  assert.equal(summary.policyVersion, EXPERIENCE_STOCK_POLICY_VERSION);
  assert.equal(summary.disclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  assert.equal(fs.existsSync(s.report), true);
  const report = JSON.parse(fs.readFileSync(s.report, 'utf8'));
  assert.equal(report.formalSignoff, false);
  assert.equal(report.signoffStatus, 'rehearsal-ready');
  assert.equal(report.mutations, 0);
  assert.equal(report.actor, EXPERIENCE_REHEARSAL_ACTOR);
  assert.equal(report.counts.total, 5); assert.equal(report.counts.keep, 5);
  assert.ok(report.disclaimer.includes('不具备正式执行效力'));
});

test('apply rehearsal leaves both database copies byte-identical and all nodes candidate', (t) => {
  const s = setup(t, { count: 4 });
  const sourceBefore = fs.readFileSync(s.source); const isoBefore = fs.readFileSync(s.isolated); const rowsBefore = readAll(s.isolated);
  assert.equal(run(applyArgs(s)).status, 0);
  assert.deepEqual(fs.readFileSync(s.source), sourceBefore);
  assert.deepEqual(fs.readFileSync(s.isolated), isoBefore);
  const rowsAfter = readAll(s.isolated);
  assert.deepEqual(rowsAfter, rowsBefore);
  assert.ok(rowsAfter.every((row) => row.state === 'candidate' && row.revision === 1));
});

test('receipt binds snapshot, plan and receipt digests plus full readback checks', (t) => {
  const s = setup(t);
  assert.equal(run(applyArgs(s)).status, 0);
  const report = JSON.parse(fs.readFileSync(s.report, 'utf8'));
  assert.match(report.snapshotDigest, /^[0-9a-f]{64}$/);
  assert.match(report.planDigest, /^[0-9a-f]{64}$/);
  assert.match(report.receiptDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(report.checks).sort(), ['bodiesUnchanged', 'candidatesPreserved', 'isolatedBound', 'isolatedUnchanged', 'mutationsZero', 'nodeSetUnchanged', 'planValid', 'snapshotBound', 'sourceUnchanged'].sort());
  assert.ok(Object.values(report.checks).every((value) => value === true));
  assert.equal(report.readback.sourceFileSha256.length, 64);
  assert.equal(report.readback.isolatedFileSha256.length, 64);
});

test('apply rehearsal rejects an isolated copy whose snapshot digest differs from the explicit snapshot', (t) => {
  const s = setup(t, { copyMutate: "UPDATE gam_node_revisions SET data_json='{\"title\":\"changed\",\"text\":\"changed\"}' WHERE node_id='stock-000'" });
  const result = run(applyArgs(s));
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(s.report), false);
  assert.match(result.stderr, /snapshot differs/);
});

test('apply rehearsal rejects identical source/isolated paths and report path colliding with a copy', (t) => {
  const s = setup(t);
  const same = run(['apply', '--snapshot-copy', s.source, '--isolated-copy', s.source, '--confirm-isolated', '--report-out', s.report]);
  assert.notEqual(same.status, 0);
  assert.match(same.stderr, /two explicit copies/);
  const collide = run(['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated, '--confirm-isolated', '--report-out', s.isolated]);
  assert.notEqual(collide.status, 0);
  assert.match(collide.stderr, /report output/);
  assert.equal(fs.existsSync(s.report), false);
});

test('apply rehearsal rejects known live/default database paths and non-candidate copies', (t) => {
  const s = setup(t, { mutate: "UPDATE gam_nodes SET state='candidate'" });
  const live = run(['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated, '--confirm-isolated', '--report-out', s.report], { env: { ...process.env, ENGRAM_DB_PATH: s.source } });
  assert.notEqual(live.status, 0);
  assert.match(live.stderr, /live\/default/);
  assert.equal(fs.existsSync(s.report), false);
  const bad = setup(t, { mutate: "UPDATE gam_nodes SET state='active' WHERE id='stock-000'" });
  const result = run(applyArgs(bad));
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(bad.report), false);
});

test('apply rehearsal never creates extra tables, triggers or audit rows in either copy', (t) => {
  const s = setup(t, { count: 6 });
  const tables = (file) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare("SELECT type,name FROM sqlite_master WHERE type IN ('table','trigger') ORDER BY type,name").all(); } finally { db.close(); } };
  const beforeSource = tables(s.source); const beforeIso = tables(s.isolated);
  assert.equal(run(applyArgs(s)).status, 0);
  assert.deepEqual(tables(s.source), beforeSource);
  assert.deepEqual(tables(s.isolated), beforeIso);
  assert.deepEqual(beforeSource.map((row) => row.name), ['gam_node_revisions', 'gam_nodes']);
});
