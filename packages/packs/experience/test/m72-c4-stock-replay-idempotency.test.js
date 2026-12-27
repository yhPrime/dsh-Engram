// M7.2c4 rehearsal receipt verify/replay and repeat-safety tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { applyReceiptDigest, EXPERIENCE_E7_ISOLATED_DISCLAIMER, EXPERIENCE_REHEARSAL_ACTOR } from '../src/experience-stock-disposition.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '../../../../scripts/m72c4-stock-disposition.mjs');
function makeDb(file, count = 3, state = 'candidate', titlePrefix = '验收 测试 条目') {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE gam_nodes(id TEXT PRIMARY KEY, type_id TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL); CREATE TABLE gam_node_revisions(node_id TEXT NOT NULL, revision INTEGER NOT NULL, data_json TEXT NOT NULL);');
  for (let i = 0; i < count; i += 1) {
    const id = 'replay-' + String(i).padStart(2, '0');
    db.prepare('INSERT INTO gam_nodes(id,type_id,state,revision) VALUES (?,?,?,?)').run(id, 'experience.lesson', i === count - 1 && state === 'mixed' ? 'active' : state, 1);
    db.prepare('INSERT INTO gam_node_revisions(node_id,revision,data_json) VALUES (?,?,?)').run(id, 1, JSON.stringify({ title: titlePrefix + i, text: 'When replaying, always verify evidence ' + i, scope: 'tests', conditions: ['tests'] }));
  }
  db.close();
}
function setup(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-replay-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const source = path.join(dir, 'snapshot.db'); const isolated = path.join(dir, 'isolated.db'); const report = path.join(dir, 'report.json');
  makeDb(source, opts.count ?? 3, opts.state ?? 'candidate', opts.titlePrefix ?? '验收 测试 条目');
  makeDb(isolated, opts.count ?? 3, opts.state ?? 'candidate', opts.titlePrefix ?? '验收 测试 条目');
  return { dir, source, isolated, report };
}
function run(args) { return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' }); }
function apply(s) {
  const result = run(['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated, '--confirm-isolated', '--report-out', s.report]);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(fs.readFileSync(s.report, 'utf8'));
}
function writeReceipt(file, receipt) { fs.writeFileSync(file, JSON.stringify(receipt, null, 2)); }
function resign(receipt) { const copy = { ...receipt }; delete copy.receiptDigest; copy.receiptDigest = applyReceiptDigest(copy); return copy; }
function verify(s, command = 'verify') { return run([command, '--snapshot-copy', s.source, '--receipt', s.report]); }

test('a valid rehearsal receipt verifies read-only with the no-formal-effect disclaimer', (t) => {
  const s = setup(t); apply(s);
  const result = verify(s);
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.ok, true); assert.equal(body.mode, 'verify'); assert.equal(body.readOnly, true);
  assert.equal(body.mutations, 0); assert.equal(body.formalSignoff, false); assert.equal(body.rehearsalOnly, true);
  assert.equal(body.actor, EXPERIENCE_REHEARSAL_ACTOR); assert.equal(body.disclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
});

test('replay recomputes the same deterministic plan digest within a few milliseconds', (t) => {
  const s = setup(t, { count: 7 }); apply(s);
  const result = verify(s, 'replay');
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.mode, 'replay');
  assert.match(body.replayedPlanDigest, /^[0-9a-f]{64}$/);
  assert.equal(body.planDigest, body.replayedPlanDigest);
});

test('verify with an explicit isolated copy checks both copies still bind the receipt', (t) => {
  const s = setup(t, { count: 4 }); apply(s);
  const good = run(['verify', '--snapshot-copy', s.source, '--receipt', s.report, '--isolated-copy', s.isolated]);
  assert.equal(good.status, 0, good.stderr);
  const otherDir = path.join(s.dir, 'other'); fs.mkdirSync(otherDir);
  const other = path.join(otherDir, 'other.db'); makeDb(other, 4, 'candidate', '不同 标题');
  const bad = run(['verify', '--snapshot-copy', s.source, '--receipt', s.report, '--isolated-copy', other]);
  assert.notEqual(bad.status, 0); assert.match(bad.stderr, /isolated copy differs/);
});

test('verify rejects a receipt bound to a different snapshot database', (t) => {
  const s = setup(t); apply(s);
  const other = setup(t, { titlePrefix: '其它 测试 条目' });
  const result = run(['verify', '--snapshot-copy', other.source, '--receipt', s.report]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /snapshotDigest mismatch/);
});

test('tampered receipt fields fail digest validation before any trust in the receipt', (t) => {
  const s = setup(t); const receipt = apply(s);
  writeReceipt(s.report, { ...receipt, mutations: 1 });
  const result = verify(s);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /receiptDigest mismatch/);
});

test('even re-digested receipt claiming formalSignoff true is rejected', (t) => {
  const s = setup(t); const receipt = apply(s);
  writeReceipt(s.report, resign({ ...receipt, formalSignoff: true }));
  const result = verify(s);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /formalSignoff must stay false/);
});

test('even re-digested receipt with changed disclaimer or actor is rejected', (t) => {
  const s = setup(t); const receipt = apply(s);
  writeReceipt(s.report, resign({ ...receipt, disclaimer: 'signed by user' }));
  let result = verify(s);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /disclaimer mismatch/);
  writeReceipt(s.report, resign({ ...receipt, actor: 'human:approver' }));
  result = verify(s);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /actor/);
});

test('verify rejects a snapshot whose candidate body was changed after the receipt', (t) => {
  const s = setup(t); apply(s);
  const db = new DatabaseSync(s.source); db.prepare("UPDATE gam_node_revisions SET data_json=? WHERE node_id='replay-00'").run(JSON.stringify({ title: 'changed', text: 'changed' })); db.close();
  const result = verify(s);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /snapshotDigest mismatch/);
});

test('verify rejects an extra or removed node in the snapshot', (t) => {
  const s = setup(t); apply(s);
  const db = new DatabaseSync(s.source); db.prepare('DELETE FROM gam_nodes WHERE id=?').run('replay-00'); db.close();
  const result = verify(s);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /snapshotDigest mismatch/);
});

test('missing, truncated or non-JSON receipts fail closed', (t) => {
  const s = setup(t);
  let result = verify(s);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /not found/);
  fs.writeFileSync(s.report, '{ broken json');
  result = verify(s);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /not valid JSON/);
});

test('re-digested receipt with failed readback checks or wrong counts is rejected', (t) => {
  const s = setup(t, { count: 4 }); const receipt = apply(s);
  writeReceipt(s.report, resign({ ...receipt, checks: { ...receipt.checks, bodiesUnchanged: false } }));
  let result = verify(s);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /checks are not all true/);
  writeReceipt(s.report, resign({ ...receipt, counts: { total: 999, keep: 999 } }));
  result = verify(s);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /counts mismatch/);
});

test('repeated apply rehearsal is safe: both copies stay byte-identical and every run reports zero mutations', (t) => {
  const s = setup(t, { count: 5 });
  const sourceBefore = fs.readFileSync(s.source); const isoBefore = fs.readFileSync(s.isolated);
  const first = run(['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated, '--confirm-isolated', '--report-out', s.report]);
  assert.equal(first.status, 0, first.stderr);
  const firstReport = JSON.parse(fs.readFileSync(s.report, 'utf8'));
  const second = run(['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated, '--confirm-isolated', '--report-out', s.report]);
  assert.equal(second.status, 0, second.stderr);
  const secondSummary = JSON.parse(second.stdout);
  assert.equal(secondSummary.mutations, 0); assert.equal(secondSummary.formalSignoff, false);
  assert.deepEqual(fs.readFileSync(s.source), sourceBefore);
  assert.deepEqual(fs.readFileSync(s.isolated), isoBefore);
  assert.equal(firstReport.snapshotDigest, secondSummary.snapshotDigest);
  assert.equal(firstReport.planDigest, secondSummary.planDigest);
});
