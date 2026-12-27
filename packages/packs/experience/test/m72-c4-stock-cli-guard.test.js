// M7.2c4 CLI safety guards: explicit isolated copies only, never live DB, no implicit apply.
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
import { EXPERIENCE_E7_ISOLATED_DISCLAIMER } from '../src/experience-stock-disposition.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '../../../../scripts/m72c4-stock-disposition.mjs');
function runCli(args, options = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', ...options });
  let body = null;
  try { body = result.stdout.trim().length > 0 ? JSON.parse(result.stdout.trim().split('\n').pop()) : null; } catch { body = null; }
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, body };
}
async function makeDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-guard-'));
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
    const id = 'n-' + String(i).padStart(3, '0');
    const data = { title: titles[i], text: titles[i] + ' body ' + id, scope: 'tests' };
    store.run('INSERT INTO gam_nodes(id,type_id,schema_version,revision,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', id, 'experience.lesson', 1, 1, 'candidate', '2026-12-27T00:00:00.000Z', '2026-12-27T00:00:00.000Z');
    store.run('INSERT INTO gam_node_revisions(node_id,revision,type_id,schema_version,state,data_json,actor,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?)', id, 1, 'experience.lesson', 1, 'candidate', JSON.stringify(data), 'fixture', null, '2026-12-27T00:00:00.000Z');
  }
  await kernel.dispose();
  return { dir, dbPath: path.join(dir, 'engram.db') };
}
function exportFixture(t, b) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-guard-out-'));
  t.after(() => { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {} });
  const result = runCli(['export', '--snapshot', b.dbPath, '--out', outDir]);
  assert.equal(result.code, 0, result.stderr);
  const template = JSON.parse(fs.readFileSync(path.join(outDir, 'disposition-template.json'), 'utf8'));
  return { outDir, template };
}
function signedLedger(template, signedBy = 'user:alice') {
  return { ...template, template: false, signedByUser: true, signedBy, signedAt: '2026-12-27T00:00:00.000Z', rows: template.rows.map((row, index) => ({ ...row, decision: index === 2 ? 'retire' : 'defer', reasonCode: index === 2 ? 'legacy-retire' : 'deferred', decidedBy: signedBy, decidedAt: '2026-12-27T00:00:00.000Z', decisionSource: 'user' })) };
}

test('CLI refuses no arguments, unknown commands, unknown options and positional arguments', () => {
  for (const args of [[], ['delete'], ['export', '--bogus', 'x'], ['validate', 'extra-positional']]) {
    const result = runCli(args);
    assert.equal(result.code, 2, JSON.stringify(args));
    assert.match(result.stderr, /m72c4-stock-disposition:/u);
    assert.equal(result.stdout, '');
  }
});

test('CLI requires an explicit existing snapshot file and never opens a default database', () => {
  const missing = runCli(['export']);
  assert.equal(missing.code, 2); assert.match(missing.stderr, /--snapshot <snapshot-copy\.db> is required/u);
  const nonexistent = runCli(['export', '--snapshot', path.join(os.tmpdir(), 'definitely-missing-m72c4.db'), '--out', path.join(os.tmpdir(), 'm72c4-unused')]);
  assert.equal(nonexistent.code, 2); assert.match(nonexistent.stderr, /existing file/u);
});

test('CLI refuses known/default live database paths for export, validate and apply', async (t) => {
  const live = path.join(os.homedir(), '.dsh', 'engram', 'engram.db');
  for (const args of [['export', '--snapshot', live], ['validate', '--snapshot', live, '--decisions', 'x.json'], ['apply', '--snapshot-copy', live, '--decisions', 'x.json', '--ledger-out', 'r.json', '--confirm-user-signoff', '--isolated-copy']]) {
    const result = runCli(args);
    assert.equal(result.code, 2, JSON.stringify(args));
    assert.match(result.stderr, /refusing known live\/default database path/u);
  }
  const b = await makeDb(t);
  const hardLinkedName = path.join(b.dir, 'engram.db');
  const exported = runCli(['export', '--snapshot', hardLinkedName, '--out', path.join(b.dir, 'out')]);
  assert.equal(exported.code, 0, 'explicit temp isolated copy named engram.db is allowed');
});

test('export is read-only and the exported template cannot pass validate or apply', async (t) => {
  const b = await makeDb(t);
  const before = createHash('sha256').update(fs.readFileSync(b.dbPath)).digest('hex');
  const { outDir, template } = exportFixture(t, b);
  assert.equal(createHash('sha256').update(fs.readFileSync(b.dbPath)).digest('hex'), before);
  assert.equal(template.template, true); assert.equal(template.rows.length, 5);
  const templatePath = path.join(outDir, 'disposition-template.json');
  const validated = runCli(['validate', '--snapshot', b.dbPath, '--decisions', templatePath]);
  assert.equal(validated.code, 3); assert.equal(validated.body.valid, false);
  assert.ok(validated.body.errors.includes('template ledger cannot be applied'));
  const receiptPath = path.join(outDir, 'receipt.json');
  const applied = runCli(['apply', '--snapshot-copy', b.dbPath, '--decisions', templatePath, '--ledger-out', receiptPath, '--confirm-user-signoff', '--isolated-copy']);
  assert.equal(applied.code, 3); assert.equal(fs.existsSync(receiptPath), false);
  assert.equal(fs.readdirSync(b.dir).some((name) => name.includes('.backup-')), false);
});

test('apply requires --confirm-user-signoff, --isolated-copy, --decisions and --ledger-out', async (t) => {
  const b = await makeDb(t);
  const { outDir, template } = exportFixture(t, b);
  const ledgerPath = path.join(outDir, 'decisions.json');
  fs.writeFileSync(ledgerPath, JSON.stringify(signedLedger(template), null, 2));
  const receiptPath = path.join(outDir, 'receipt.json');
  const base = { '--snapshot-copy': b.dbPath, '--decisions': ledgerPath, '--ledger-out': receiptPath };
  const variants = [
    ['--isolated-copy'],
    ['--confirm-user-signoff'],
  ];
  for (const flags of variants) {
    const args = ['apply'];
    for (const [key, value] of Object.entries(base)) if (!(flags.length === 0 && key === '--decisions')) args.push(key, value);
    if (flags.length === 0) { args.splice(args.indexOf('--decisions'), 2); }
    args.push(...flags);
    const result = runCli(args);
    assert.notEqual(result.code, 0, args.join(' '));
    assert.equal(fs.existsSync(receiptPath), false);
  }
  const missingOut = runCli(['apply', '--snapshot-copy', b.dbPath, '--decisions', ledgerPath, '--confirm-user-signoff', '--isolated-copy']);
  assert.equal(missingOut.code, 2); assert.match(missingOut.stderr, /--ledger-out/u);
  const missingDecisions = runCli(['apply', '--snapshot-copy', b.dbPath, '--ledger-out', receiptPath, '--confirm-user-signoff', '--isolated-copy']);
  assert.equal(missingDecisions.code, 2); assert.match(missingDecisions.stderr, /--decisions/u);
  assert.equal(readCandidateCount(b.dbPath), 5);
});

test('forbidden disposition values are rejected before any write or backup', async (t) => {
  const b = await makeDb(t);
  const { outDir, template } = exportFixture(t, b);
  for (const forbidden of ['verify', 'activate', 'merge', 'delete', 'rewrite', 'promote', 'bulk-promote']) {
    const ledger = signedLedger(template); ledger.rows[1].decision = forbidden;
    const ledgerPath = path.join(outDir, 'bad-' + forbidden + '.json');
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
    const validated = runCli(['validate', '--snapshot', b.dbPath, '--decisions', ledgerPath]);
    assert.equal(validated.code, 3, forbidden);
    assert.ok(validated.body.errors.some((issue) => issue.startsWith('forbidden-disposition:')), forbidden);
    const receiptPath = path.join(outDir, 'receipt-' + forbidden + '.json');
    const applied = runCli(['apply', '--snapshot-copy', b.dbPath, '--decisions', ledgerPath, '--ledger-out', receiptPath, '--confirm-user-signoff', '--isolated-copy']);
    assert.equal(applied.code, 3, forbidden);
    assert.equal(fs.existsSync(receiptPath), false);
  }
  assert.equal(fs.readdirSync(b.dir).some((name) => name.includes('.backup-')), false);
  assert.equal(readCandidateCount(b.dbPath), 5);
});

test('valid validate/plan emit single-line JSON read-only contracts and never modify the copy', async (t) => {
  const b = await makeDb(t);
  const { outDir, template } = exportFixture(t, b);
  const ledgerPath = path.join(outDir, 'decisions.json');
  fs.writeFileSync(ledgerPath, JSON.stringify(signedLedger(template), null, 2));
  const before = createHash('sha256').update(fs.readFileSync(b.dbPath)).digest('hex');
  const validated = runCli(['validate', '--snapshot', b.dbPath, '--decisions', ledgerPath]);
  assert.equal(validated.code, 0, validated.stderr); assert.equal(validated.stdout.trim().split('\n').length, 1);
  assert.equal(validated.body.ok, true); assert.equal(validated.body.readOnly, true); assert.equal(validated.body.valid, true);
  const planned = runCli(['plan', '--snapshot', b.dbPath, '--decisions', ledgerPath]);
  assert.equal(planned.code, 0, planned.stderr); assert.equal(planned.stdout.trim().split('\n').length, 1);
  assert.equal(planned.body.ok, true); assert.equal(planned.body.readOnly, true); assert.equal(planned.body.expectedAuditRows, 1);
  assert.equal(planned.body.retireNodes.length, 1); assert.equal(planned.body.retireNodes[0].nodeId, 'n-002');
  assert.equal(createHash('sha256').update(fs.readFileSync(b.dbPath)).digest('hex'), before);
});

test('isolated-copy disclaimer is prominent in template, README, verify and signoff outputs and formalSignoff stays false', async (t) => {
  assert.equal(EXPERIENCE_E7_ISOLATED_DISCLAIMER, '本工具输出仅为隔离副本演练回执，不具备用户签收效力；正式 E-7 签收须在真实库停写窗口由用户本人在场完成');
  const b = await makeDb(t);
  const { outDir, template } = exportFixture(t, b);
  const templateMd = fs.readFileSync(path.join(outDir, 'disposition-template.md'), 'utf8').split('\n');
  assert.ok(templateMd.slice(0, 6).some((line) => line.includes(EXPERIENCE_E7_ISOLATED_DISCLAIMER)), 'template markdown top disclaimer');
  const readme = fs.readFileSync(path.resolve(HERE, '../README.md'), 'utf8');
  assert.ok(readme.includes(EXPERIENCE_E7_ISOLATED_DISCLAIMER), 'README disclaimer');
  const ledgerPath = path.join(outDir, 'disclaimer-decisions.json');
  fs.writeFileSync(ledgerPath, JSON.stringify(signedLedger(template), null, 2));
  const receiptPath = path.join(outDir, 'disclaimer-receipt.json');
  const applied = runCli(['apply', '--snapshot-copy', b.dbPath, '--decisions', ledgerPath, '--ledger-out', receiptPath, '--confirm-user-signoff', '--isolated-copy']);
  assert.equal(applied.code, 0, applied.stderr);
  const verify = runCli(['verify', '--snapshot-copy', b.dbPath, '--snapshot', path.join(outDir, 'snapshot.json'), '--decisions', ledgerPath, '--receipt', receiptPath]);
  assert.equal(verify.code, 0, verify.stderr);
  assert.equal(verify.body.disclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  assert.equal(verify.body.formalSignoff, false);
  assert.equal(verify.body.report.isolatedCopyDisclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  assert.equal(verify.body.report.formalSignoff, false);
  const signoffJsonPath = path.join(outDir, 'signoff.json');
  const signoff = runCli(['signoff', '--snapshot-copy', b.dbPath, '--snapshot', path.join(outDir, 'snapshot.json'), '--decisions', ledgerPath, '--receipt', receiptPath, '--out', signoffJsonPath]);
  assert.equal(signoff.code, 0, signoff.stderr);
  assert.equal(signoff.body.disclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  assert.equal(signoff.body.formalSignoff, false);
  assert.equal(signoff.body.report.isolatedCopyDisclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  assert.equal(signoff.body.report.formalSignoff, false);
  const signedReport = JSON.parse(fs.readFileSync(signoffJsonPath, 'utf8'));
  assert.equal(signedReport.isolatedCopyDisclaimer, EXPERIENCE_E7_ISOLATED_DISCLAIMER);
  assert.equal(signedReport.formalSignoff, false);
  const signoffMd = fs.readFileSync(signoffJsonPath.slice(0, -5) + '.md', 'utf8').split('\n');
  assert.ok(signoffMd.slice(0, 8).some((line) => line.includes(EXPERIENCE_E7_ISOLATED_DISCLAIMER)), 'signoff markdown top disclaimer');
  assert.equal(JSON.stringify(signedReport).includes('formalSignoff":true'), false);
});

function readCandidateCount(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { db.exec('PRAGMA query_only = ON'); return db.prepare("SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id='experience.lesson' AND state='candidate'").get().n; }
  finally { db.close(); }
}
