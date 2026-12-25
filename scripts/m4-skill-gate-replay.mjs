#!/usr/bin/env node
// S4-2: content-aware, isolated replay of the two historical skill drafts (151-replay ranks 41/99).
// Reads the immutable evidence snapshot and the real content store read-only, copies ONLY those two
// version directories plus the DB snapshot into _tmp/m4-skill-gate-<run>/dataRoot, and evaluates the
// real SkillPack.assessGate on a read-only view. Dry-run never opens dataRoot with SQLite and never
// calls activate/recordReview. Execute is explicit, isolated, and idempotent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SchemaRegistry } from '../packages/system/schema-registry/src/index.js';
import {
  SkillPack, SKILL_TYPE_DEFINITION, SKILL_TYPE_ID, SKILL_SCHEMA_VERSION, revHashOf,
} from '../packages/packs/skill/src/index.js';

export const REPLAY_VERSION = 'm4-skill-gate-replay-v1';
export const OUTPUT_PREFIX = 'm4-skill-gate-';
export const DEFAULT_SNAPSHOT_DB = '_tmp/m4-replay/s0b-2026-12-25T1940/snapshot/engram.db';
export const EXPECTED_SNAPSHOT_SHA256 = '42c78acbc70d92183949800aaa5afc77918c1ad9e75f0af7565acffe80a1fb18';
export const EXPECTED_SNAPSHOT_BYTES = 3551232;
export const TARGETS = Object.freeze([
  Object.freeze({ rank: 41, id: 'c3910081-4560-4e89-9545-1c214587f3e3' }),
  Object.freeze({ rank: 99, id: '8f4f0e4c-5654-41fb-a4a0-e882e27cd3dd' }),
]);
const EXECUTE_MANIFEST = Object.freeze([
  'sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance', 'feature-switch-hub', 'skill-pack',
]);
const REVIEWER = 'auto-governor:skill-gate-v1';
const REVIEW_ACTOR = 'skill-gate-replay';
const SCRIPT_FILE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_FILE), '..');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export class ReplayError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'ReplayError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
function fail(code, message, details) { throw new ReplayError(code, message, details); }
function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function sha256File(file) { return sha256(fs.readFileSync(file)); }
function toPosix(value) { return value.split(path.sep).join('/'); }
function displayPath(file, repoRoot) {
  const rel = path.relative(repoRoot, file);
  return rel === '' || rel.startsWith('..') || path.isAbsolute(rel) ? toPosix(file) : toPosix(rel);
}
function stableJson(value) { return JSON.stringify(value, null, 2) + '\n'; }
function writeJsonAtomic(file, value) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, stableJson(value));
  fs.renameSync(tmp, file);
}
function readJson(file, code, label) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { fail(code, label + ' is missing or unreadable'); }
  try { return JSON.parse(text); } catch { fail(code, label + ' is not valid JSON'); }
}
function lstatOrNull(file) {
  try { return fs.lstatSync(file); } catch (error) { if (error && error.code === 'ENOENT') return null; throw error; }
}
function assertRegularFile(file, code, label) {
  const st = lstatOrNull(file);
  if (!st) fail(code, label + ' is missing');
  if (st.isSymbolicLink()) fail(code, label + ' must not be a symbolic link');
  if (!st.isFile()) fail(code, label + ' must be a regular file');
  return st;
}
function assertPlainDirectory(file, code, label) {
  const st = lstatOrNull(file);
  if (!st) fail(code, label + ' is missing');
  if (st.isSymbolicLink()) fail(code, label + ' must not be a symbolic link');
  if (!st.isDirectory()) fail(code, label + ' must be a directory');
  return st;
}
export function validateRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID.test(runId) || runId.includes('..')) {
    fail('REPLAY_INVALID', 'run id must be 1..64 chars of letters, digits, dot, underscore or dash');
  }
  return runId;
}
function sourceContentRootDefault() {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim().length > 0
    ? process.env.DSH_HOME : path.join(os.homedir(), '.dsh');
  return path.join(home, 'engram', 'content', 'skills');
}

/** Strict POSIX relative path validator used before any path.join for a manifest entry. */
export function assertSafeSkillPath(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0 || relativePath.length > 512) {
    fail('REPLAY_PATH_UNSAFE', 'skill path must be a non-empty string up to 512 characters');
  }
  if (relativePath.includes('\\') || relativePath.includes('\0') || relativePath.startsWith('/') || /^[A-Za-z]:/.test(relativePath)) {
    fail('REPLAY_PATH_UNSAFE', 'skill path must be a relative POSIX path');
  }
  const parts = relativePath.split('/');
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..' || part.length > 255 || /[<>:"|?*\u0000-\u001F\u007F]/.test(part)) {
      fail('REPLAY_PATH_UNSAFE', 'skill path contains an unsafe segment');
    }
  }
  return relativePath;
}

/** Defense in depth on the real gate verdict; never trust only verdict.decision. */
export function isEligibleForActivation(verdict) {
  return Boolean(isPlainObject(verdict) && verdict.decision === 'active'
    && Array.isArray(verdict.reasons) && verdict.reasons.length === 0
    && isPlainObject(verdict.checks) && verdict.checks.structure === 'pass'
    && verdict.checks.resources === 'pass' && verdict.checks.security === 'pass'
    && verdict.checks.execution === 'not-run');
}

function expectedSnapshot(repoRoot) { return path.resolve(repoRoot, DEFAULT_SNAPSHOT_DB); }

function validateSnapshotFile(snapshotPath) {
  assertRegularFile(snapshotPath, 'REPLAY_SOURCE_INVALID', 'snapshot database');
  const bytes = fs.readFileSync(snapshotPath);
  const digest = sha256(bytes);
  if (bytes.length !== EXPECTED_SNAPSHOT_BYTES || digest !== EXPECTED_SNAPSHOT_SHA256) {
    fail('REPLAY_SOURCE_INVALID', 'snapshot database bytes do not match the pinned evidence snapshot', { bytes: bytes.length, sha256: digest });
  }
  return { path: snapshotPath, bytes: bytes.length, sha256: digest };
}

function validateTargetData(expected, row, revision) {
  if (!row) fail('REPLAY_TARGET_INVALID', 'target skill node is missing: ' + expected.id);
  if (row.type_id !== SKILL_TYPE_ID || row.schema_version !== SKILL_SCHEMA_VERSION || row.state !== 'draft' || row.revision !== 1) {
    fail('REPLAY_TARGET_INVALID', 'target skill is not the expected draft@revision1/schema1 node: ' + expected.id);
  }
  if (!revision || typeof revision.data_json !== 'string' || revision.type_id !== SKILL_TYPE_ID || revision.state !== 'draft') {
    fail('REPLAY_TARGET_INVALID', 'target skill revision payload is missing or inconsistent: ' + expected.id);
  }
  let data;
  try { data = JSON.parse(revision.data_json); } catch { fail('REPLAY_TARGET_INVALID', 'target skill payload is not valid JSON: ' + expected.id); }
  if (!isPlainObject(data) || Object.keys(data).sort().join(',') !== 'description,files,name,revHash') {
    fail('REPLAY_TARGET_INVALID', 'target skill payload keys differ from the historical shape: ' + expected.id);
  }
  if (typeof data.name !== 'string' || data.name.trim().length === 0 || typeof data.description !== 'string' || typeof data.revHash !== 'string' || !HEX64.test(data.revHash)) {
    fail('REPLAY_TARGET_INVALID', 'target skill metadata/revHash is invalid: ' + expected.id);
  }
  if (!Array.isArray(data.files) || data.files.length !== 1) fail('REPLAY_TARGET_INVALID', 'target skill must have exactly one manifest file: ' + expected.id);
  const file = data.files[0];
  if (!isPlainObject(file) || Object.keys(file).sort().join(',') !== 'path,sha256,size') {
    fail('REPLAY_TARGET_INVALID', 'target skill manifest entry shape is invalid: ' + expected.id);
  }
  assertSafeSkillPath(file.path);
  if (file.path !== 'SKILL.md') fail('REPLAY_TARGET_INVALID', 'the only historical skill file must be the canonical root SKILL.md: ' + expected.id);
  if (typeof file.sha256 !== 'string' || !HEX64.test(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0) {
    fail('REPLAY_TARGET_INVALID', 'target skill manifest digest/size is invalid: ' + expected.id);
  }
  const normalized = [{ path: file.path, sha256: file.sha256, size: file.size }];
  let computed;
  try { computed = revHashOf(normalized); } catch { fail('REPLAY_TARGET_INVALID', 'target skill revHash cannot be recomputed: ' + expected.id); }
  if (computed !== data.revHash) fail('REPLAY_TARGET_INVALID', 'target skill revHash differs from manifest digest: ' + expected.id);
  return {
    rank: expected.rank, id: expected.id, typeId: row.type_id, schemaVersion: row.schema_version,
    state: row.state, revision: row.revision, name: data.name, description: data.description,
    revHash: data.revHash, files: normalized, payloadSha256: sha256(Buffer.from(revision.data_json, 'utf8')),
  };
}

function readSnapshotTargets(db, expected) {
  const nodeStmt = db.prepare('SELECT id, type_id, schema_version, revision, state, created_at, updated_at FROM gam_nodes WHERE id = ?');
  const revStmt = db.prepare('SELECT node_id, revision, type_id, schema_version, state, data_json FROM gam_node_revisions WHERE node_id = ? AND revision = ?');
  const out = [];
  for (const item of expected) {
    const row = nodeStmt.get(item.id);
    const rev = row ? revStmt.get(item.id, row.revision) : undefined;
    out.push(validateTargetData(item, row, rev));
  }
  return out;
}

function withReadScratch(runDir, dbFile, fn) {
  const scratchDir = path.join(runDir, '.read-scratch');
  fs.rmSync(scratchDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  fs.mkdirSync(scratchDir, { recursive: true });
  const scratchDb = path.join(scratchDir, 'engram.db');
  fs.copyFileSync(dbFile, scratchDb, fs.constants.COPYFILE_EXCL);
  const db = new DatabaseSync(scratchDb, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');
    return fn(db);
  } finally {
    try { db.close(); } catch { /* best effort */ }
    fs.rmSync(scratchDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

function readReadOnlyGraph(db) {
  const stmt = db.prepare(
    'SELECT n.id, n.type_id, n.schema_version, n.revision, n.state, n.created_at, n.updated_at, r.data_json '
    + 'FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id = n.id AND r.revision = n.revision WHERE n.id = ?',
  );
  return Object.freeze({
    getNode(id) {
      const row = stmt.get(id);
      if (!row) return undefined;
      return Object.freeze({
        id: row.id, typeId: row.type_id, schemaVersion: row.schema_version, revision: row.revision, state: row.state,
        createdAt: row.created_at, updatedAt: row.updated_at, data: JSON.parse(row.data_json),
      });
    },
    listNodes() { fail('REPLAY_READ_ONLY', 'listNodes is not available in the dry-run graph view'); },
    listRevisions() { fail('REPLAY_READ_ONLY', 'listRevisions is not available in the dry-run graph view'); },
  });
}

function readSourceSkill(sourceRootReal, target) {
  const id = target.id; const rev = target.revHash;
  if (!UUID.test(id) || !HEX64.test(rev)) fail('REPLAY_PATH_UNSAFE', 'unsafe target id or revHash');
  const versionDir = path.join(sourceRootReal, id, rev);
  const dirStat = lstatOrNull(versionDir);
  if (!dirStat) fail('REPLAY_SOURCE_INVALID', 'source skill version directory is missing: ' + id);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) fail('REPLAY_SOURCE_INVALID', 'source skill version must be a real directory (no junction/symlink): ' + id);
  const realDir = fs.realpathSync(versionDir);
  const expectedDir = path.join(sourceRootReal, id, rev);
  if (realDir !== expectedDir) fail('REPLAY_PATH_UNSAFE', 'source skill directory resolves outside its expected location: ' + id);
  const names = fs.readdirSync(realDir).sort();
  if (names.length !== 1 || names[0] !== 'SKILL.md') fail('REPLAY_SOURCE_INVALID', 'source skill version directory must contain exactly SKILL.md: ' + id);
  const sourceFile = path.join(realDir, 'SKILL.md');
  assertRegularFile(sourceFile, 'REPLAY_SOURCE_INVALID', 'source SKILL.md');
  const realFile = fs.realpathSync(sourceFile);
  if (realFile !== path.join(expectedDir, 'SKILL.md')) fail('REPLAY_PATH_UNSAFE', 'source SKILL.md escapes its version directory: ' + id);
  const bytes = fs.readFileSync(sourceFile);
  const digest = sha256(bytes);
  const expected = target.files[0];
  if (bytes.length !== expected.size || digest !== expected.sha256) {
    fail('REPLAY_SOURCE_INVALID', 'source SKILL.md digest/size differs from the snapshot manifest: ' + id, { bytes: bytes.length, sha256: digest });
  }
  return { bytes, digest, relSource: toPosix(path.join(id, rev, 'SKILL.md')) };
}

function validateAllSourceContent(sourceRootReal, targets) {
  const out = new Map();
  for (const target of targets) out.set(target.id, readSourceSkill(sourceRootReal, target));
  return out;
}

function walkDataRoot(dataRoot) {
  const files = []; const dirs = [];
  function walk(dir, relPrefix) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const abs = path.join(dir, entry.name); const rel = relPrefix ? relPrefix + '/' + entry.name : entry.name;
      const st = fs.lstatSync(abs);
      if (st.isSymbolicLink()) fail('REPLAY_COPY_INVALID', 'isolated dataRoot contains a symlink/junction: ' + rel);
      if (st.isDirectory()) { dirs.push(rel); walk(abs, rel); }
      else if (st.isFile()) {
        const bytes = fs.readFileSync(abs);
        files.push({ path: rel, size: bytes.length, sha256: sha256(bytes) });
      } else fail('REPLAY_COPY_INVALID', 'isolated dataRoot contains a non-regular entry: ' + rel);
    }
  }
  walk(dataRoot, '');
  const treeHash = sha256(dirs.map((d) => 'dir\0' + d).concat(files.map((f) => 'file\0' + f.path + '\0' + f.size + '\0' + f.sha256)).join('\n'));
  return { treeHash, dirs: dirs.sort(), files: files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0) };
}

function expectedDataRootLayout(targets) {
  const files = new Set(['engram.db']);
  for (const target of targets) files.add('content/skills/' + target.id + '/' + target.revHash + '/SKILL.md');
  const dirs = new Set();
  for (const file of files) {
    let dir = path.posix.dirname(file);
    while (dir !== '.' && dir !== '') { dirs.add(dir); dir = path.posix.dirname(dir); }
  }
  return { files: [...files].sort(), dirs: [...dirs].sort() };
}

function verifyIsolatedTree(dataRoot, targets) {
  const actual = walkDataRoot(dataRoot);
  const expected = expectedDataRootLayout(targets);
  if (JSON.stringify(actual.files.map((f) => f.path)) !== JSON.stringify(expected.files)) {
    fail('REPLAY_COPY_INVALID', 'isolated dataRoot files differ from the exact expected two-skill layout', { actual: actual.files.map((f) => f.path), expected: expected.files });
  }
  if (JSON.stringify(actual.dirs) !== JSON.stringify(expected.dirs)) {
    fail('REPLAY_COPY_INVALID', 'isolated dataRoot directories differ from the exact expected layout', { actual: actual.dirs, expected: expected.dirs });
  }
  return actual;
}

function prepareIsolatedDataRoot(runDir, snapshotPath, targets, contents) {
  const dataRoot = path.join(runDir, 'dataRoot');
  const st = lstatOrNull(dataRoot);
  if (st) assertPlainDirectory(dataRoot, 'REPLAY_RUN_CONFLICT', 'isolated dataRoot');
  else fs.mkdirSync(dataRoot, { recursive: true });
  const realRoot = fs.realpathSync(dataRoot);
  const dbDest = path.join(realRoot, 'engram.db');
  const dbSt = lstatOrNull(dbDest);
  if (dbSt) {
    assertRegularFile(dbDest, 'REPLAY_RUN_CONFLICT', 'isolated snapshot database');
    if (sha256File(dbDest) !== EXPECTED_SNAPSHOT_SHA256) fail('REPLAY_RUN_CONFLICT', 'existing isolated database differs from the pristine snapshot; use a new runId');
  } else {
    fs.copyFileSync(snapshotPath, dbDest, fs.constants.COPYFILE_EXCL);
    if (sha256File(dbDest) !== EXPECTED_SNAPSHOT_SHA256) fail('REPLAY_COPY_INVALID', 'copied database does not match the pinned snapshot');
  }
  for (const target of targets) {
    const bytes = contents.get(target.id).bytes;
    const relDir = path.join('content', 'skills', target.id, target.revHash);
    const destDir = path.join(realRoot, relDir);
    fs.mkdirSync(destDir, { recursive: true });
    const realDir = fs.realpathSync(destDir);
    if (!realDir.startsWith(realRoot + path.sep) || !realDir.toLowerCase().startsWith((realRoot + path.sep).toLowerCase())) {
      fail('REPLAY_PATH_UNSAFE', 'destination skill directory escapes isolated dataRoot');
    }
    const destFile = path.join(realDir, 'SKILL.md');
    const existing = lstatOrNull(destFile);
    if (existing) {
      assertRegularFile(destFile, 'REPLAY_RUN_CONFLICT', 'existing isolated SKILL.md');
      if (!fs.readFileSync(destFile).equals(bytes)) fail('REPLAY_RUN_CONFLICT', 'existing isolated SKILL.md differs from the pristine source bytes: ' + target.id);
    } else {
      fs.writeFileSync(destFile, bytes, { flag: 'wx' });
    }
  }
  const tree = verifyIsolatedTree(realRoot, targets);
  for (const target of targets) {
    const file = tree.files.find((entry) => entry.path === 'content/skills/' + target.id + '/' + target.revHash + '/SKILL.md');
    if (!file || file.sha256 !== target.files[0].sha256 || file.size !== target.files[0].size) {
      fail('REPLAY_COPY_INVALID', 'copied SKILL.md does not match the snapshot manifest: ' + target.id);
    }
  }
  return { dataRoot: realRoot, tree };
}

function verdictSummary(verdict, target) {
  if (!isPlainObject(verdict) || typeof verdict.decision !== 'string' || typeof verdict.policyVersion !== 'string' || !Array.isArray(verdict.reasons) || !isPlainObject(verdict.checks)) {
    fail('REPLAY_GATE_INVALID', 'assessGate returned an invalid verdict for ' + target.id);
  }
  const checks = verdict.checks;
  for (const key of ['structure', 'resources', 'security', 'execution']) {
    if (typeof checks[key] !== 'string') fail('REPLAY_GATE_INVALID', 'assessGate checks.' + key + ' is missing for ' + target.id);
  }
  const summary = {
    decision: verdict.decision,
    reasons: [...verdict.reasons],
    policyVersion: verdict.policyVersion,
    checks: { structure: checks.structure, resources: checks.resources, security: checks.security, execution: checks.execution },
  };
  return Object.freeze({ ...summary, wouldActivate: isEligibleForActivation(summary) });
}

function collectDryVerdicts(dataRoot, targets) {
  const schemas = new SchemaRegistry();
  schemas.register(SKILL_TYPE_DEFINITION);
  return withReadScratch(path.dirname(dataRoot), path.join(dataRoot, 'engram.db'), (db) => {
    const graph = readReadOnlyGraph(db);
    const reject = (name) => () => { fail('REPLAY_READ_ONLY', name + ' must never be called by dry-run assessGate'); };
    const pack = new SkillPack({
      gate: { submit: reject('writeGate.submit') }, schemaRegistry: schemas, graph,
      governance: { recordReview: reject('governance.recordReview') }, switches: { isEnabled: reject('featureSwitches.isEnabled') },
      store: { transaction: reject('sqliteStore.transaction') }, dataRoot,
    });
    const rows = [];
    for (const target of targets) {
      const verdict = pack.assessGate({ nodeId: target.id });
      rows.push({ id: target.id, verdict: verdictSummary(verdict, target) });
    }
    return rows;
  });
}

function sourceFacts(repoRoot, snapshotPath, sourceRootReal, targets, contentsPre) {
  return {
    snapshot: { path: displayPath(snapshotPath, repoRoot), bytes: EXPECTED_SNAPSHOT_BYTES, sha256: EXPECTED_SNAPSHOT_SHA256 },
    contentRoot: displayPath(sourceRootReal, repoRoot),
    targets: targets.map((target) => ({
      rank: target.rank, id: target.id, name: target.name, typeId: target.typeId, schemaVersion: target.schemaVersion,
      state: target.state, revision: target.revision, revHash: target.revHash, payloadSha256: target.payloadSha256,
      files: target.files.map((file) => ({ path: file.path, size: file.size, sha256: file.sha256 })),
      sourceCopy: { path: contentsPre.get(target.id).relSource, sha256: contentsPre.get(target.id).digest },
    })),
  };
}

function buildInventory(targets, dataRoot) {
  return {
    replayVersion: REPLAY_VERSION,
    isolatedPaths: 'relative to isolated dataRoot',
    database: { path: 'engram.db', bytes: EXPECTED_SNAPSHOT_BYTES, sha256: EXPECTED_SNAPSHOT_SHA256 },
    targets: targets.map((target) => ({
      rank: target.rank, id: target.id, revHash: target.revHash, name: target.name,
      manifestMatchesSnapshot: true,
      files: target.files.map((file) => {
        const rel = 'content/skills/' + target.id + '/' + target.revHash + '/' + file.path;
        return { path: rel, sourceManifestPath: file.path, expectedSha256: file.sha256, expectedSize: file.size, actualSha256: file.sha256, actualSize: file.size, matchesManifest: true };
      }),
    })),
  };
}

function collectSourceAfter(snapshotPath, sourceRootReal, targets, before) {
  const snap = validateSnapshotFile(snapshotPath);
  if (snap.sha256 !== before.snapshotSha) fail('REPLAY_SOURCE_CHANGED', 'source database snapshot sha changed');
  for (const target of targets) {
    const now = readSourceSkill(sourceRootReal, target);
    if (now.digest !== before.get(target.id)) fail('REPLAY_SOURCE_CHANGED', 'source skill file sha changed: ' + target.id);
  }
  return true;
}

export async function runReplay(options = {}) {
  const mode = options.mode ?? 'dry-run';
  if (mode !== 'dry-run' && mode !== 'execute') fail('REPLAY_INVALID', 'mode must be dry-run or execute');
  const runId = validateRunId(options.runId);
  const repoRoot = path.resolve(options.repoRoot ?? REPO_ROOT);
  const outputRoot = path.join(repoRoot, '_tmp');
  // Accept run ids written either with or without the output prefix (e.g. s4-2-dry-01
  // and m4-skill-gate-s4-2-exec-01 both map to a single m4-skill-gate-* directory).
  const runDir = path.join(outputRoot, runId.startsWith(OUTPUT_PREFIX) ? runId : OUTPUT_PREFIX + runId);
  if (!runDir.startsWith(outputRoot + path.sep)) fail('REPLAY_PATH_UNSAFE', 'run directory escapes _tmp');
  const snapshotPath = options.sourceSnapshotPath ? path.resolve(options.sourceSnapshotPath) : expectedSnapshot(repoRoot);
  const sourceRoot = path.resolve(options.sourceContentRoot ?? sourceContentRootDefault());
  const dataRoot = path.join(runDir, 'dataRoot');
  if (mode === 'execute') return executeReplay({ runId, repoRoot, runDir, dataRoot, snapshotPath, sourceRoot });

  // ----- dry-run -----
  const snapBefore = validateSnapshotFile(snapshotPath);
  assertPlainDirectory(sourceRoot, 'REPLAY_SOURCE_INVALID', 'read-only content snapshot root');
  const sourceRootReal = fs.realpathSync(sourceRoot);
  const existingRun = lstatOrNull(runDir);
  if (existingRun) assertPlainDirectory(runDir, 'REPLAY_RUN_CONFLICT', 'run directory');
  else fs.mkdirSync(runDir, { recursive: true });
  const targets = withReadScratch(runDir, snapshotPath, (db) => readSnapshotTargets(db, TARGETS));
  const contentsPre = validateAllSourceContent(sourceRootReal, targets);
  const manifest = sourceFacts(repoRoot, snapshotPath, sourceRootReal, targets, contentsPre);
  const isolated = prepareIsolatedDataRoot(runDir, snapshotPath, targets, contentsPre);
  const treeBefore = isolated.tree;
  const verdicts = collectDryVerdicts(isolated.dataRoot, targets);
  const treeAfter = walkDataRoot(isolated.dataRoot);
  if (treeAfter.treeHash !== treeBefore.treeHash) fail('REPLAY_COPY_MUTATED', 'dry-run modified the isolated dataRoot', { before: treeBefore.treeHash, after: treeAfter.treeHash });
  collectSourceAfter(snapshotPath, sourceRootReal, targets, { snapshotSha: snapBefore.sha256, get: (id) => contentsPre.get(id).digest });
  const inventory = buildInventory(targets, isolated.dataRoot);
  const report = {
    replayVersion: REPLAY_VERSION, mode: 'dry-run', status: 'ok', runId,
    source: manifest,
    sourceUnmodified: true,
    isolated: {
      dataRoot: displayPath(isolated.dataRoot, repoRoot),
      treeHashBefore: treeBefore.treeHash, treeHashAfter: treeAfter.treeHash, treeUnchanged: true,
      dirs: treeAfter.dirs, files: treeAfter.files,
    },
    gate: { method: 'SkillPack.assessGate', policyVersion: verdicts[0].verdict.policyVersion, execution: 'not-run', writePerformed: false },
    targets: targets.map((target, index) => {
      const row = verdicts.find((item) => item.id === target.id);
      return {
        rank: target.rank, id: target.id, name: target.name, revHash: target.revHash, stateBefore: target.state, revisionBefore: target.revision,
        manifest: target.files, verdict: row.verdict,
        checks: row.verdict.checks, reasons: row.verdict.reasons, wouldActivate: row.verdict.wouldActivate,
        action: 'not-executed', writePerformed: false,
      };
    }),
  };
  writeJsonAtomic(path.join(runDir, 'source-manifest.json'), manifest);
  writeJsonAtomic(path.join(runDir, 'inventory.json'), inventory);
  writeJsonAtomic(path.join(runDir, 'dry-run.json'), report);
  verifyIsolatedTree(isolated.dataRoot, targets);
  return report;
}

async function executeReplay({ runId, repoRoot, runDir, dataRoot, snapshotPath, sourceRoot }) {
  assertPlainDirectory(runDir, 'REPLAY_EXECUTE_INVALID', 'run directory (run --dry-run first)');
  const reportPath = path.join(runDir, 'dry-run.json');
  const dry = readJson(reportPath, 'REPLAY_EXECUTE_INVALID', 'dry-run report');
  if (dry.replayVersion !== REPLAY_VERSION || dry.mode !== 'dry-run' || dry.status !== 'ok' || dry.runId !== runId) {
    fail('REPLAY_EXECUTE_INVALID', 'a successful dry-run report for this runId is required before execute');
  }
  const executePath = path.join(runDir, 'execute.json');
  if (lstatOrNull(executePath)) return { ...readJson(executePath, 'REPLAY_EXECUTE_INVALID', 'execute report'), idempotentReplay: true };
  assertPlainDirectory(dataRoot, 'REPLAY_EXECUTE_INVALID', 'isolated dataRoot');
  const beforeTree = walkDataRoot(dataRoot);
  if (beforeTree.treeHash !== dry.isolated.treeHashAfter) fail('REPLAY_RUN_CONFLICT', 'isolated dataRoot changed since dry-run; execute refused');
  const snapBefore = validateSnapshotFile(snapshotPath);
  assertPlainDirectory(sourceRoot, 'REPLAY_SOURCE_INVALID', 'read-only content snapshot root');
  const sourceRootReal = fs.realpathSync(sourceRoot);
  const targets = withReadScratch(runDir, snapshotPath, (db) => readSnapshotTargets(db, TARGETS));
  const contentsPre = validateAllSourceContent(sourceRootReal, targets);

  const { createEngramRuntime } = await import('../packages/adapters/dsh-engram/src/index.js');
  const rt = await createEngramRuntime({ dataRoot, manifest: [...EXECUTE_MANIFEST] });
  const results = [];
  let failure = null;
  try {
    const pack = rt.services.skillPack;
    const seenCommands = new Set(rt.services.sqliteStore.all('SELECT command_id FROM write_commands').map((row) => row.command_id));
    for (const target of targets) {
      const before = pack.get(target.id);
      const reviewsBefore = rt.services.governance.listReviews({ nodeId: target.id });
      const seenReviews = new Set(reviewsBefore.map((review) => review.id));
      const historyBefore = pack.history(target.id);
      if (before.state === 'active') {
        results.push({ rank: target.rank, id: target.id, stateBefore: 'active', revisionBefore: before.revision, action: 'already-active', stateAfter: before.state, revisionAfter: before.revision, verdict: verdictSummary(pack.assessGate({ nodeId: target.id }), target), activationCalls: 0, reviewsAdded: [], newWriteCommands: [], historyBefore, historyAfter: historyBefore });
        continue;
      }
      if (before.state !== 'draft') fail('REPLAY_UNEXPECTED_STATE', 'target skill is neither draft nor active: ' + target.id + ' (' + before.state + ')');
      const liveVerdict = verdictSummary(pack.assessGate({ nodeId: target.id }), target);
      const dryTarget = dry.targets.find((item) => item.id === target.id);
      if (!dryTarget || JSON.stringify(liveVerdict) !== JSON.stringify({ ...dryTarget.verdict, wouldActivate: dryTarget.wouldActivate })) {
        fail('REPLAY_VERDICT_DRIFT', 'live gate verdict differs from the signed dry-run verdict: ' + target.id);
      }
      if (!isEligibleForActivation(liveVerdict)) {
        results.push({ rank: target.rank, id: target.id, stateBefore: 'draft', revisionBefore: before.revision, action: 'held-draft', stateAfter: before.state, revisionAfter: before.revision, verdict: liveVerdict, activationCalls: 0, reviewsAdded: [], newWriteCommands: [], historyBefore, historyAfter: pack.history(target.id) });
        continue;
      }
      const activated = pack.activate({
        nodeId: target.id, expectedRevision: before.revision, reviewer: REVIEWER,
        note: 'skill-gate-v1 static gate passed; replay ' + REPLAY_VERSION + '; run ' + runId,
        actor: REVIEW_ACTOR, reason: 'skill-gate:active:' + liveVerdict.policyVersion,
      });
      const after = pack.get(target.id);
      if (!activated || after.state !== 'active' || activated.id !== target.id) fail('REPLAY_EXECUTE_FAILED', 'activation did not reach active state: ' + target.id);
      const addedReviews = rt.services.governance.listReviews({ nodeId: target.id }).filter((review) => !seenReviews.has(review.id));
      const newWriteCommands = rt.services.sqliteStore.all('SELECT command_id, kind, created_at, actor, reason FROM write_commands ORDER BY created_at, command_id').filter((row) => !seenCommands.has(row.command_id));
      for (const row of newWriteCommands) seenCommands.add(row.command_id);
      results.push({ rank: target.rank, id: target.id, stateBefore: 'draft', revisionBefore: before.revision, action: 'activated', stateAfter: after.state, revisionAfter: after.revision, activationCalls: 1, verdict: liveVerdict, historyBefore, historyAfter: pack.history(target.id), reviewsAdded: addedReviews, newWriteCommands });
    }
  } catch (error) { failure = error; } finally { try { await rt.dispose(); } catch (error) { if (!failure) failure = error; } }
  if (failure) throw failure;
  collectSourceAfter(snapshotPath, sourceRootReal, targets, { snapshotSha: snapBefore.sha256, get: (id) => contentsPre.get(id).digest });
  const afterTree = walkDataRoot(dataRoot);
  const executed = {
    replayVersion: REPLAY_VERSION, mode: 'execute', status: 'ok', runId,
    dryRunSha256: sha256File(reportPath), reviewer: REVIEWER,
    sourceUnmodified: true,
    isolated: { dataRoot: displayPath(dataRoot, repoRoot), treeHashBefore: beforeTree.treeHash, treeHashAfter: afterTree.treeHash, filesAfter: afterTree.files },
    targets: results,
  };
  writeJsonAtomic(executePath, executed);
  return executed;
}

export function parseCliArgs(argv) {
  let mode = null; let runId = null; let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--dry-run') { if (mode) fail('REPLAY_INVALID', 'choose exactly one of --dry-run or --execute'); mode = 'dry-run'; }
    else if (arg === '--execute') { if (mode) fail('REPLAY_INVALID', 'choose exactly one of --dry-run or --execute'); mode = 'execute'; }
    else if (arg === '--run-id') {
      if (index + 1 >= argv.length) fail('REPLAY_INVALID', '--run-id needs a value');
      if (runId !== null) fail('REPLAY_INVALID', '--run-id may appear only once');
      runId = argv[++index];
    } else fail('REPLAY_INVALID', 'unknown argument: ' + arg);
  }
  if (help) return { help: true };
  if (!mode) mode = 'dry-run';
  if (!runId) fail('REPLAY_INVALID', '--run-id is required');
  validateRunId(runId);
  return { help: false, mode, runId };
}

function usage() {
  return [
    'Usage: node scripts/m4-skill-gate-replay.mjs --dry-run|--execute --run-id <id>',
    'Dry-run: copy the pinned DB snapshot + T1/T2 SKILL.md into _tmp/m4-skill-gate-<id>/dataRoot, verify hashes, run the real read-only assessGate; never run execute without separate authorization.',
    'Execute: explicit; requires the same runId dry-run; activates only verdict-eligible draft nodes in the isolated copy.',
  ].join('\n');
}

async function main() {
  let args;
  try { args = parseCliArgs(process.argv.slice(2)); } catch (error) {
    process.stderr.write((error.code ?? 'REPLAY_INVALID') + ': ' + error.message + '\n' + usage() + '\n'); process.exitCode = 2; return;
  }
  if (args.help) { process.stdout.write(usage() + '\n'); return; }
  try {
    const result = await runReplay(args);
    const summary = args.mode === 'execute'
      ? { mode: result.mode, status: result.status, runId: result.runId, idempotentReplay: result.idempotentReplay === true, targets: result.targets }
      : { mode: result.mode, status: result.status, runId: result.runId, runDir: result.isolated.dataRoot.replace(/\/dataRoot$/, ''), dataRootUnchanged: result.isolated.treeUnchanged, sourceUnmodified: result.sourceUnmodified, targets: result.targets.map((item) => ({ rank: item.rank, id: item.id, name: item.name, revHash: item.revHash, stateBefore: item.stateBefore, revisionBefore: item.revisionBefore, decision: item.verdict.decision, reasons: item.verdict.reasons, checks: item.verdict.checks, policyVersion: item.verdict.policyVersion, wouldActivate: item.wouldActivate, action: item.action })) };
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } catch (error) {
    process.stderr.write((error.code ?? 'REPLAY_FAILED') + ': ' + (error.message ?? String(error)) + '\n'); process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_FILE)) await main();
