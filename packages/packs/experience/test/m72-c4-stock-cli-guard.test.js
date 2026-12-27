// M7.2c4 minimal rehearsal CLI guard tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { EXPERIENCE_E7_ISOLATED_DISCLAIMER } from '../src/experience-stock-disposition.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '../../../../scripts/m72c4-stock-disposition.mjs');
function makeDb(file, count = 2) {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE gam_nodes(id TEXT PRIMARY KEY, type_id TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL); CREATE TABLE gam_node_revisions(node_id TEXT NOT NULL, revision INTEGER NOT NULL, data_json TEXT NOT NULL);');
  for (let i = 0; i < count; i += 1) {
    const id = 'guard-' + i;
    db.prepare('INSERT INTO gam_nodes(id,type_id,state,revision) VALUES (?,?,?,?)').run(id, 'experience.lesson', 'candidate', 1);
    db.prepare('INSERT INTO gam_node_revisions(node_id,revision,data_json) VALUES (?,?,?)').run(id, 1, JSON.stringify({ title: '验收 测试 条目' + i, text: 'Always verify guard ' + i, scope: 'tests', conditions: ['tests'] }));
  }
  db.close();
}
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const source = path.join(dir, 'snapshot.db'); const isolated = path.join(dir, 'isolated.db'); const report = path.join(dir, 'report.json');
  makeDb(source); makeDb(isolated);
  return { dir, source, isolated, report };
}
function run(args, env = undefined) { return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: env ?? process.env }); }

test('no command or help prints usage and exits zero without touching any database', (t) => {
  const s = setup(t); const before = fs.readFileSync(s.source);
  for (const args of [[], ['--help'], ['preview', '--help']]) {
    const result = run(args);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /preview/);
    assert.match(result.stdout, /confirm-isolated/);
  }
  assert.deepEqual(fs.readFileSync(s.source), before);
});

test('preview requires an explicit snapshot option and values for every option', (t) => {
  const s = setup(t);
  for (const args of [['preview'], ['preview', '--snapshot'], ['preview', '--snapshot', '--flag']]) {
    const result = run(args);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
  }
  const missing = run(['preview', '--snapshot', path.join(s.dir, 'missing.db')]);
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /not found/);
});

test('preview refuses a known live database path supplied through environment', (t) => {
  const s = setup(t);
  const result = run(['preview', '--snapshot', s.source], { ...process.env, ENGRAM_DB_PATH: s.source });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /live\/default/);
  assert.equal(result.stdout, '');
});

test('unknown commands, unknown options, duplicate options and batch-style flags are rejected', (t) => {
  const s = setup(t);
  for (const args of [
    ['signoff', '--snapshot', s.source],
    ['preview', '--snapshot', s.source, '--decisions', 'x'],
    ['preview', '--snapshot', s.source, '--snapshot', s.source],
    ['preview', '--snapshot', s.source, '--confirm-user-signoff'],
    ['preview', '--snapshot', s.source, '--all'],
    ['preview', '--snapshot', s.source, 'extra-positional'],
  ]) {
    const result = run(args);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.match(result.stderr, /unknown|duplicate|missing value/, args.join(' '));
  }
});

test('apply requires snapshot-copy, isolated-copy and explicit --confirm-isolated', (t) => {
  const s = setup(t);
  const missingFlags = [
    ['apply'],
    ['apply', '--snapshot-copy', s.source, '--confirm-isolated'],
    ['apply', '--isolated-copy', s.isolated, '--confirm-isolated'],
    ['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated],
    ['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated, '--report-out', s.report],
    ['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated, '--confirm-isolated', '--decisions', 'x'],
  ];
  for (const args of missingFlags) {
    const result = run(args);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.equal(fs.existsSync(s.report), false);
  }
});

test('apply refuses known live paths for both snapshot and isolated copies', (t) => {
  const s = setup(t);
  for (const target of [s.source, s.isolated]) {
    const result = run(['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated, '--confirm-isolated', '--report-out', s.report], { ...process.env, ENGRAM_DB_PATH: target });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /live\/default/);
    assert.equal(fs.existsSync(s.report), false);
  }
});

test('verify and replay require a receipt and reject missing files or unknown flags', (t) => {
  const s = setup(t);
  for (const command of ['verify', 'replay']) {
    for (const args of [[command], [command, '--snapshot-copy', s.source], [command, '--snapshot-copy', s.source, '--receipt', path.join(s.dir, 'missing.json')], [command, '--snapshot-copy', s.source, '--receipt', 'x', '--signed', 'y']]) {
      const result = run(args);
      assert.notEqual(result.status, 0, args.join(' '));
      assert.equal(result.stdout, '');
    }
  }
});

test('preview, apply and verify stdout are valid JSON with disclaimer, formalSignoff false and zero mutations', (t) => {
  const s = setup(t, 3);
  const preview = run(['preview', '--snapshot', s.source]);
  assert.equal(preview.status, 0, preview.stderr);
  const plan = JSON.parse(preview.stdout);
  assert.equal(plan.readOnly, true); assert.equal(plan.formalSignoff, false); assert.equal(plan.mutations, 0);
  assert.equal(plan.disclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  const apply = run(['apply', '--snapshot-copy', s.source, '--isolated-copy', s.isolated, '--confirm-isolated', '--report-out', s.report]);
  assert.equal(apply.status, 0, apply.stderr);
  const applied = JSON.parse(apply.stdout);
  assert.equal(applied.mutations, 0); assert.equal(applied.formalSignoff, false);
  assert.equal(applied.rehearsalOnly, true); assert.equal(applied.disclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  for (const command of ['verify', 'replay']) {
    const checked = run([command, '--snapshot-copy', s.source, '--receipt', s.report, '--isolated-copy', s.isolated]);
    assert.equal(checked.status, 0, checked.stderr);
    const body = JSON.parse(checked.stdout);
    assert.equal(body.mode, command); assert.equal(body.readOnly, true); assert.equal(body.mutations, 0); assert.equal(body.formalSignoff, false);
    assert.equal(body.disclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  }
});
