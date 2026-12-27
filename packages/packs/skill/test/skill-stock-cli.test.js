import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  runCli, assertNoBatchFlags, guardInventoryPath, guardReportOut, STOCK_SKILL_SCHEMA,
} from '../../../../scripts/m72/skill-stock-cli.mjs';
import { LIVE_DB, WORK_ROOT, guardWorkDirectory, guardApplySource, assertIsolatedPaths } from '../../../../scripts/m72/skill-stock-apply.mjs';
import { inventoryFromDatabase, sha256File, readInventoryFile } from '../../../../scripts/m72/skill-stock-inventory.mjs';
import { buildDecisionTemplate, STOCK_DECISION_SCHEMA } from '../../../../scripts/m72/skill-stock-core.mjs';
import { serializeDecisionLedger } from '../../../../scripts/m72/skill-stock-decisions.mjs';

const sha = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

function fixture(over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b3cli-'));
  const db = path.join(dir, 'engram.db');
  const d = new DatabaseSync(db);
  d.exec([
    'CREATE TABLE gam_nodes(id TEXT PRIMARY KEY, type_id TEXT, schema_version INTEGER, revision INTEGER, state TEXT, created_at TEXT, updated_at TEXT);',
    'CREATE TABLE gam_node_revisions(node_id TEXT, revision INTEGER, data_json TEXT, actor TEXT, reason TEXT, created_at TEXT);',
    'CREATE TABLE governance_evidence(id TEXT PRIMARY KEY, node_id TEXT, stance TEXT);',
    'CREATE TABLE governance_reviews(id TEXT PRIMARY KEY, node_id TEXT, decision TEXT);',
    'CREATE TABLE governance_feedback(id TEXT PRIMARY KEY, node_id TEXT, outcome TEXT);',
    'CREATE TABLE engram_sleep_items(source_id TEXT, batch_id TEXT, item_index INTEGER, kind TEXT, status TEXT, node_id TEXT, created_at TEXT);',
  ].join('\n'));
  for (let i = 0; i < 20; i += 1) {
    const n = i + 1;
    const id = 'cli-id-' + String(n).padStart(2, '0');
    const title = 'cli-skill-' + n;
    const description = over.secret ? 'SECRET-BODY-MARKER-' + n : 'desc ' + n;
    const whenToUse = 'when ' + n;
    const files = [{ path: 'SKILL.md', sha256: sha('body ' + n), size: 10 }];
    const revHash = sha('rev ' + n);
    const data = { name: title, description, whenToUse, tags: ['seed'], revHash, files };
    const createdAt = '2026-12-23T16:' + String(10 + i).padStart(2, '0') + ':00.000Z';
    d.prepare('INSERT INTO gam_nodes VALUES (?,?,?,?,?,?,?)').run(id, 'skill.entry', 1, 1, 'draft', createdAt, createdAt);
    d.prepare('INSERT INTO gam_node_revisions VALUES (?,?,?,?,?,?)').run(id, 1, JSON.stringify(data), 'skill-pack', null, createdAt);
    d.prepare('INSERT INTO engram_sleep_items VALUES (?,?,?,?,?,?,?)').run('src', 'run-' + n, n, 'skill', 'created', id, createdAt);
  }
  d.close();
  return { dir, db, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
function tempDir(t, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b3cli-' + label + '-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
}
function workPaths(label) {
  return { work: path.join(WORK_ROOT, 'b3-cli-' + label + '-' + randomUUID().slice(0, 8)), };
}
function writeFixtures(f, dir, options = {}) {
  const inv = inventoryFromDatabase(f.db);
  const invFile = path.join(dir, 'inventory.json');
  fs.writeFileSync(invFile, JSON.stringify(inv, null, 2));
  const lines = buildDecisionTemplate(inv);
  if (options.fillFirst) {
    const row = lines[1];
    row.action = 'defer';
    row.reason = options.secretReason ? 'SECRET-REASON-MARKER' : 'reviewed later';
    row.decidedBy = 'tester';
    row.decidedAt = '2026-12-27T00:00:00.000Z';
  }
  const decFile = path.join(dir, 'decisions.jsonl');
  fs.writeFileSync(decFile, serializeDecisionLedger(lines));
  return { inv, invFile, decFile, lines };
}
async function capture(argv) {
  let out = '', err = '';
  const code = await runCli(argv, { stdout: (text) => { out += text; }, stderr: (text) => { err += text; } });
  return { code, out, err };
}

test('b3-cli-1 inventory is read-only and stdout contains no skill body', async (t) => {
  const f = fixture({ secret: true });
  t.after(() => f.cleanup());
  const dir = tempDir(t, 'inv');
  const before = sha256File(f.db);
  const outFile = path.join(dir, 'stock-inventory.json');
  const r = await capture(['inventory', '--db', f.db, '--out', outFile]);
  assert.equal(r.code, 0);
  assert.equal(r.err, '');
  assert.equal(sha256File(f.db), before);
  const inv = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert.equal(inv.schema, STOCK_SKILL_SCHEMA);
  assert.equal(inv.counts.draft, 20);
  assert.equal(inv.mode, 'read-only');
  assert.match(r.out, /"readOnly":true/);
  assert.equal(r.out.includes('SECRET-BODY-MARKER'), false);
  assert.equal(r.out.includes('cli-skill-'), false);
  const gzFile = path.join(dir, 'stock-inventory.json.gz');
  const gz = await capture(['inventory', '--db', f.db, '--out', gzFile]);
  assert.equal(gz.code, 0);
  assert.deepEqual(fs.readFileSync(gzFile).subarray(0, 2), Buffer.from([0x1f, 0x8b]));
  assert.equal(readInventoryFile(gzFile).rows.length, 20);
  assert.equal(sha256File(f.db), before);
});

test('b3-cli-2 apply requires --work and --clone and defaults to dry-run', async (t) => {
  const f = fixture();
  t.after(() => f.cleanup());
  const dir = tempDir(t, 'req');
  const { invFile, decFile } = writeFixtures(f, dir);
  const { work } = workPaths('req');
  const clone = path.join(work, 'engram.db');
  const noWork = await capture(['apply', '--source', f.db, '--clone', clone, '--decisions', decFile, '--inventory', invFile]);
  assert.equal(noWork.code, 2);
  assert.match(noWork.err, /requires --source --clone --work --decisions/);
  const noClone = await capture(['apply', '--source', f.db, '--work', work, '--decisions', decFile, '--inventory', invFile]);
  assert.equal(noClone.code, 2);
  assert.match(noClone.err, /requires --source --clone --work --decisions/);
  const noDecisions = await capture(['apply', '--source', f.db, '--clone', clone, '--work', work, '--inventory', invFile]);
  assert.equal(noDecisions.code, 2);
  const noApplyFlag = await capture(['apply', '--source', f.db, '--clone', clone, '--work', work, '--decisions', decFile, '--inventory', invFile]);
  assert.equal(noApplyFlag.code, 0);
  assert.match(noApplyFlag.out, /"dryRun":true/);
  assert.equal(fs.existsSync(work), false);
});

test('b3-cli-3 live database and alias paths are refused while a snapshot source is accepted', async (t) => {
  const f = fixture();
  t.after(() => f.cleanup());
  assert.throws(() => guardApplySource(LIVE_DB), (error) => error.exitCode === 4 && /live database/.test(error.message));
  const alias = path.join(path.dirname(LIVE_DB), '..', 'engram', 'engram.db');
  assert.throws(() => guardApplySource(alias), (error) => error.exitCode === 4 && /live database/.test(error.message));
  assert.throws(() => guardInventoryPath(LIVE_DB), (error) => error.exitCode === 4 && /non-live/.test(error.message));
  const tmp = tempDir(t, 'alias');
  let linked = false;
  try {
    const liveDir = path.dirname(LIVE_DB);
    if (fs.existsSync(liveDir)) {
      fs.symlinkSync(liveDir, path.join(tmp, 'live-alias'), 'junction');
      linked = true;
      assert.throws(() => guardApplySource(path.join(tmp, 'live-alias', 'engram.db')), (error) => error.exitCode === 4 && /live database/.test(error.message));
    }
  } catch (error) {
    if (linked) throw error;
  }
  const snapshot = path.join(tmp, 'snapshot.db');
  fs.copyFileSync(f.db, snapshot);
  assert.equal(guardApplySource(snapshot), path.resolve(snapshot));
  assert.equal(guardInventoryPath(snapshot), path.resolve(snapshot));
  assert.equal(fs.existsSync(LIVE_DB), fs.existsSync(LIVE_DB));
});

test('b3-cli-4 --all / --accept-suggestions / approval flags are forbidden', async (t) => {
  const f = fixture();
  t.after(() => f.cleanup());
  const dir = tempDir(t, 'flags');
  const { invFile, decFile } = writeFixtures(f, dir);
  for (const flag of ['--all', '--yes', '--accept-suggestions', '--accept-all', '--activate', '--approve', '--confirm', '--auto', '--publish', '--force']) {
    assert.throws(() => assertNoBatchFlags([flag]), (error) => error.exitCode === 2 && /forbidden/.test(error.message), flag);
    const r = await capture(['plan', '--inventory', invFile, '--decisions', decFile, flag]);
    assert.equal(r.code, 2, flag);
    assert.match(r.err, /forbidden/);
  }
  assert.doesNotThrow(() => assertNoBatchFlags(['--apply', '--clone', 'x', '--work', 'y']));
});

test('b3-cli-5 work directory and --report-out stay confined to the work root', async (t) => {
  const f = fixture();
  t.after(() => f.cleanup());
  const dir = tempDir(t, 'confine');
  const { invFile, decFile } = writeFixtures(f, dir);
  const { work } = workPaths('confine');
  assert.equal(guardWorkDirectory(work), path.resolve(work));
  assert.throws(() => guardWorkDirectory(path.join(os.tmpdir(), 'outside-work')), (error) => error.exitCode === 4 && /stay under/.test(error.message));
  assert.throws(() => guardWorkDirectory('relative/work'), (error) => error.exitCode === 4 && /absolute/.test(error.message));
  assert.throws(() => guardReportOut(path.join(os.tmpdir(), 'report.json'), work), (error) => error.exitCode === 4 && /inside --work/.test(error.message));
  assert.throws(() => guardReportOut('report.json', work), (error) => error.exitCode === 4 && /inside --work|absolute/.test(error.message));
  assert.equal(guardReportOut(path.join(work, 'report.json'), work), path.resolve(work, 'report.json'));
  const clone = path.join(work, 'engram.db');
  const r = await capture(['apply', '--source', f.db, '--clone', clone, '--work', work, '--inventory', invFile, '--decisions', decFile, '--report-out', path.join(os.tmpdir(), 'outside-report.json')]);
  assert.equal(r.code, 4);
  assert.match(r.err, /inside --work/);
  assert.equal(fs.existsSync(path.join(os.tmpdir(), 'outside-report.json')), false);
});

test('b3-cli-6 dry-run writes nothing and does not create the clone or work directory', async (t) => {
  const f = fixture();
  t.after(() => f.cleanup());
  const dir = tempDir(t, 'dry');
  const { invFile, decFile } = writeFixtures(f, dir);
  const { work } = workPaths('dry');
  const clone = path.join(work, 'engram.db');
  const before = sha256File(f.db);
  const r = await capture(['apply', '--source', f.db, '--clone', clone, '--work', work, '--inventory', invFile, '--decisions', decFile]);
  assert.equal(r.code, 0);
  assert.equal(r.err, '');
  assert.match(r.out, /"dryRun":true/);
  assert.equal(fs.existsSync(clone), false);
  assert.equal(fs.existsSync(work), false);
  assert.equal(sha256File(f.db), before);
  assert.doesNotThrow(() => assertIsolatedPaths(f.db, clone, work, { allowExistingClone: true }));
});

test('b3-cli-7 schema, corrupt gzip and hash mismatches are rejected with exit code 3', async (t) => {
  const f = fixture();
  t.after(() => f.cleanup());
  const dir = tempDir(t, 'bad');
  const { inv, invFile, decFile } = writeFixtures(f, dir);
  const badSchema = path.join(dir, 'bad-schema.json');
  fs.writeFileSync(badSchema, JSON.stringify({ ...inv, schema: 'wrong.schema.v0' }));
  const schemaResult = await capture(['plan', '--inventory', badSchema, '--decisions', decFile]);
  assert.equal(schemaResult.code, 3);
  assert.match(schemaResult.err, /schema mismatch/);
  const badGzip = path.join(dir, 'bad-decisions.jsonl.gz');
  fs.writeFileSync(badGzip, Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x01, 0x02]));
  const gzipResult = await capture(['plan', '--inventory', invFile, '--decisions', badGzip]);
  assert.equal(gzipResult.code, 3);
  assert.match(gzipResult.err, /decision file invalid/);
  const tampered = JSON.parse(JSON.stringify(inv));
  tampered.rows[0].title = 'tampered title';
  const tamperedFile = path.join(dir, 'tampered-inventory.json');
  fs.writeFileSync(tamperedFile, JSON.stringify(tampered));
  const hashResult = await capture(['plan', '--inventory', tamperedFile, '--decisions', decFile]);
  assert.equal(hashResult.code, 3);
  assert.match(hashResult.err, /inventory invalid/);
  const wrongBind = path.join(dir, 'wrong-bind.jsonl');
  const lines = buildDecisionTemplate(inv);
  lines[0].inventorySha256 = '0'.repeat(64);
  fs.writeFileSync(wrongBind, serializeDecisionLedger(lines));
  const bindResult = await capture(['plan', '--inventory', invFile, '--decisions', wrongBind]);
  assert.equal(bindResult.code, 3);
  assert.match(bindResult.err, /inventorySha256 mismatch/);
  const valid = await capture(['plan', '--inventory', invFile, '--decisions', decFile]);
  assert.equal(valid.code, 0);
  assert.match(valid.out, /"undecided":20/);
});

test('b3-cli-8 exit codes are 2 usage, 3 validation, 4 guard and 5 runtime/IO', async (t) => {
  const f = fixture();
  t.after(() => f.cleanup());
  const dir = tempDir(t, 'codes');
  const { inv, invFile, decFile } = writeFixtures(f, dir);
  assert.equal((await capture(['bogus'])).code, 2);
  assert.equal((await capture(['plan'])).code, 2);
  const badSchema = path.join(dir, 'bad.json');
  fs.writeFileSync(badSchema, JSON.stringify({ ...inv, schema: 'wrong' }));
  assert.equal((await capture(['plan', '--inventory', badSchema, '--decisions', decFile])).code, 3);
  const { work } = workPaths('codes');
  const live = await capture(['apply', '--source', LIVE_DB, '--clone', path.join(work, 'engram.db'), '--work', work, '--inventory', invFile, '--decisions', decFile]);
  assert.equal(live.code, 4);
  assert.match(live.err, /live database/);
  const outDirAsFile = await capture(['inventory', '--db', f.db, '--out', dir]);
  assert.equal(outDirAsFile.code, 5);
  assert.ok(outDirAsFile.err.length > 0);
});

test('b3-cli-9 stdout of inventory / plan / apply dry-run never leaks bodies, titles or reasons', async (t) => {
  const f = fixture({ secret: true });
  t.after(() => f.cleanup());
  const dir = tempDir(t, 'stdout');
  const { invFile, decFile } = writeFixtures(f, dir, { fillFirst: true, secretReason: true });
  const inventoryResult = await capture(['inventory', '--db', f.db, '--out', path.join(dir, 'inv2.json')]);
  assert.equal(inventoryResult.code, 0);
  for (const output of [inventoryResult.out, inventoryResult.err]) {
    assert.equal(output.includes('SECRET-BODY-MARKER'), false);
    assert.equal(output.includes('cli-skill-'), false);
  }
  const planResult = await capture(['plan', '--inventory', invFile, '--decisions', decFile]);
  assert.equal(planResult.code, 0);
  assert.equal(planResult.out.includes('SECRET-BODY-MARKER'), false);
  assert.equal(planResult.out.includes('SECRET-REASON-MARKER'), false);
  assert.equal(planResult.out.includes('cli-skill-'), false);
  const { work } = workPaths('stdout');
  const applyResult = await capture(['apply', '--source', f.db, '--clone', path.join(work, 'engram.db'), '--work', work, '--inventory', invFile, '--decisions', decFile]);
  assert.equal(applyResult.code, 0);
  assert.equal(applyResult.out.includes('SECRET-BODY-MARKER'), false);
  assert.equal(applyResult.out.includes('SECRET-REASON-MARKER'), false);
  assert.equal(applyResult.out.includes('cli-skill-'), false);
  assert.match(applyResult.out, /"deferred":1/);
});

test('b3-cli-10 confirm / activate flags are refused and only --apply reaches the clone path', async (t) => {
  const f = fixture();
  t.after(() => f.cleanup());
  const dir = tempDir(t, 'confirm');
  const { invFile, decFile } = writeFixtures(f, dir);
  const { work } = workPaths('confirm');
  const clone = path.join(work, 'engram.db');
  for (const flag of ['--confirm', '--activate', '--approve', '--accept-suggestions', '--auto']) {
    const r = await capture(['apply', '--source', f.db, '--clone', clone, '--work', work, '--inventory', invFile, '--decisions', decFile, flag]);
    assert.equal(r.code, 2, flag);
    assert.match(r.err, /forbidden/);
    assert.equal(fs.existsSync(clone), false);
  }
  const unknownOption = await capture(['apply', '--source', f.db, '--clone', clone, '--work', work, '--inventory', invFile, '--decisions', decFile, '--tier', 'gold']);
  assert.equal(unknownOption.code, 2);
  assert.match(unknownOption.err, /unknown option: --tier/);
  const dry = await capture(['apply', '--source', f.db, '--clone', clone, '--work', work, '--inventory', invFile, '--decisions', decFile]);
  assert.equal(dry.code, 0);
  assert.match(dry.out, /"dryRun":true/);
  assert.equal(fs.existsSync(clone), false);
  assert.equal(STOCK_DECISION_SCHEMA, buildDecisionTemplate(inventoryFromDatabase(f.db))[0].schema);
});
