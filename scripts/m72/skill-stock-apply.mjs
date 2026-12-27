// M7.2b3 isolated stock skill apply. NEVER writes the live database and NEVER approves or activates a skill.
// Only retire / needs-rewrite (tag only) / defer are accepted. The clone is VACUUM INTO a fresh isolated copy.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createKernel } from '../../packages/engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../packages/system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../packages/system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../packages/system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../packages/system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../packages/system/write-gate/src/index.js';
import { governancePlugin } from '../../packages/system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../packages/system/feature-switch-hub/src/index.js';
import { SKILL_PACK_SERVICE, skillPackPlugin, parseSkillMarkdown } from '../../packages/packs/skill/src/index.js';
import {
  SkillStockError, STOCK_APPLY_SCHEMA, STOCK_AUDIT_CHAIN_SCHEMA,
  planStockDecisions,
} from './skill-stock-core.mjs';
import { sha256File, statSignature } from './skill-stock-inventory.mjs';

export const STOCK_RECEIPT_SCHEMA = 'engram.m72-b3.skill-receipt.v1';
export const STOCK_RUN_SCHEMA = 'engram.m72-b3.run.v1';
export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const WORK_ROOT = path.join(REPO, '_tmp', 'reloc', 'm72-b3-work');
export const LIVE_DB = path.resolve(os.homedir(), '.dsh', 'engram', 'engram.db');

function canonicalExisting(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}
function canonicalForNewPath(p) {
  let cur = path.resolve(p);
  const tail = [];
  while (!fs.existsSync(cur)) {
    tail.unshift(path.basename(cur));
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  let realCur;
  try { realCur = fs.realpathSync.native(cur); } catch { realCur = cur; }
  return path.join(realCur, ...tail);
}
function samePath(a, b) {
  const x = path.resolve(a), y = path.resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}
function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function sameSignature(a, b) {
  return a.sha256 === b.sha256 && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

export function guardApplySource(source) {
  if (typeof source !== 'string' || source.length === 0) throw new SkillStockError('apply source is required', 4, 'SKILL_STOCK_GUARD');
  if (!path.isAbsolute(source)) throw new SkillStockError('source must be an absolute path', 4, 'SKILL_STOCK_GUARD');
  const resolved = path.resolve(source);
  const realLive = canonicalExisting(LIVE_DB);
  const realSource = canonicalForNewPath(resolved);
  if (samePath(resolved, LIVE_DB) || samePath(realSource, realLive)) {
    throw new SkillStockError('source must not be the live database; use an explicitly supplied snapshot copy instead', 4, 'SKILL_STOCK_GUARD');
  }
  return resolved;
}

export function guardWorkDirectory(workDir) {
  if (typeof workDir !== 'string' || workDir.length === 0 || !path.isAbsolute(workDir)) {
    throw new SkillStockError('--work must be an absolute directory under _tmp/reloc/m72-b3-work', 4, 'SKILL_STOCK_GUARD');
  }
  const wr = path.resolve(workDir);
  const base = path.resolve(WORK_ROOT);
  if (!isInside(wr, base)) throw new SkillStockError('--work must stay under _tmp/reloc/m72-b3-work', 4, 'SKILL_STOCK_GUARD');
  const canonicalWr = canonicalForNewPath(wr);
  const canonicalBase = canonicalForNewPath(base);
  if (!isInside(canonicalWr, canonicalBase)) throw new SkillStockError('--work realpath must stay under _tmp/reloc/m72-b3-work', 4, 'SKILL_STOCK_GUARD');
  return wr;
}

export function guardReportOut(reportOut, workDir) {
  const wr = guardWorkDirectory(workDir);
  const fallback = path.join(wr, 'skill-stock-apply-report.json');
  if (reportOut === undefined) return fallback;
  if (typeof reportOut !== 'string' || !path.isAbsolute(reportOut)) {
    throw new SkillStockError('--report-out must be an absolute path inside --work', 4, 'SKILL_STOCK_GUARD');
  }
  const p = path.resolve(reportOut);
  if (!isInside(canonicalForNewPath(p), canonicalForNewPath(wr))) {
    throw new SkillStockError('--report-out must stay inside --work', 4, 'SKILL_STOCK_GUARD');
  }
  if (samePath(p, LIVE_DB)) throw new SkillStockError('--report-out must not be the live database', 4, 'SKILL_STOCK_GUARD');
  return p;
}

export function assertIsolatedPaths(source, clone, workDir = WORK_ROOT, options = {}) {
  if (typeof source !== 'string' || !path.isAbsolute(source)) throw new SkillStockError('source must be an absolute path', 4, 'SKILL_STOCK_GUARD');
  if (typeof clone !== 'string' || !path.isAbsolute(clone)) throw new SkillStockError('source and clone must be absolute paths', 4, 'SKILL_STOCK_GUARD');
  const s = guardApplySource(source);
  const work = guardWorkDirectory(workDir);
  const c = path.resolve(clone);
  if (samePath(s, c)) throw new SkillStockError('clone must differ from source', 4, 'SKILL_STOCK_GUARD');
  const canonSource = canonicalForNewPath(s);
  const canonClone = canonicalForNewPath(c);
  const canonWork = canonicalForNewPath(work);
  const canonLive = canonicalExisting(LIVE_DB);
  if (!isInside(canonClone, canonWork)) throw new SkillStockError('clone must be under the explicit work directory (realpath/junction guarded)', 4, 'SKILL_STOCK_GUARD');
  if (path.basename(c) !== 'engram.db') throw new SkillStockError('clone must be engram.db inside work dir', 4, 'SKILL_STOCK_GUARD');
  if (samePath(canonClone, canonLive) || samePath(canonClone, canonSource)) {
    throw new SkillStockError('clone canonical path equals source or live database', 4, 'SKILL_STOCK_GUARD');
  }
  if (options.allowExistingClone !== true && fs.existsSync(c)) throw new SkillStockError('clone already exists: ' + c, 4, 'SKILL_STOCK_GUARD');
  return { source: s, clone: c, work, canonicalSource: canonSource, canonicalClone: canonClone };
}

function snapshotDatabase(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (fs.existsSync(to)) fs.rmSync(to, { force: true });
  const db = new DatabaseSync(from, { readOnly: true });
  try {
    db.exec("VACUUM INTO '" + path.resolve(to).replaceAll("'", "''") + "'");
  } finally {
    db.close();
  }
}

function databaseSignature(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const signature = {};
    for (const [key, table] of [['gamNodes', 'gam_nodes'], ['gamRevisions', 'gam_node_revisions'], ['governanceReviews', 'governance_reviews'], ['governanceFeedback', 'governance_feedback'], ['governanceEvidence', 'governance_evidence']]) {
      try { signature[key] = Number(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n); } catch { signature[key] = null; }
    }
    try {
      signature.skillStates = db.prepare("SELECT state, COUNT(*) AS n FROM gam_nodes WHERE type_id = 'skill.entry' GROUP BY state ORDER BY state").all()
        .map((row) => row.state + ':' + row.n).join(',');
    } catch { signature.skillStates = null; }
    const checks = db.prepare('PRAGMA integrity_check').all();
    signature.integrity = checks.map((row) => row.integrity_check ?? Object.values(row)[0]).join(',');
    return signature;
  } finally {
    db.close();
  }
}

function copyTreeNoSymlinks(from, to) {
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink()) throw new SkillStockError('clone source content must not contain symlinks: ' + from, 4, 'SKILL_STOCK_GUARD');
  if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) copyTreeNoSymlinks(path.join(from, name), path.join(to, name));
    return;
  }
  if (stat.isFile()) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    return;
  }
  throw new SkillStockError('clone source content has unsupported file type: ' + from, 4, 'SKILL_STOCK_GUARD');
}

export function makeClone(source, clone, workDir = WORK_ROOT) {
  const g = assertIsolatedPaths(source, clone, workDir);
  if (!fs.existsSync(g.source) || !fs.statSync(g.source).isFile()) throw new SkillStockError('source database not found: ' + g.source, 4, 'SKILL_STOCK_GUARD');
  const before = statSignature(g.source);
  fs.mkdirSync(path.dirname(g.clone), { recursive: true });
  snapshotDatabase(g.source, g.clone);
  if (fs.lstatSync(g.clone).isSymbolicLink() || !fs.statSync(g.clone).isFile()) throw new SkillStockError('clone must be a regular file', 4, 'SKILL_STOCK_GUARD');
  const sourceSignature = databaseSignature(g.source);
  const cloneSignature = databaseSignature(g.clone);
  if (JSON.stringify(sourceSignature) !== JSON.stringify(cloneSignature)) {
    fs.rmSync(g.clone, { force: true });
    throw new SkillStockError('clone content/schema/counts differ from source', 4, 'SKILL_STOCK_CLONE_MISMATCH');
  }
  const sourceContent = path.join(path.dirname(g.source), 'content');
  const cloneContent = path.join(path.dirname(g.clone), 'content');
  let contentCopied = false;
  if (fs.existsSync(sourceContent)) {
    if (fs.existsSync(cloneContent)) throw new SkillStockError('clone content directory already exists', 4, 'SKILL_STOCK_GUARD');
    copyTreeNoSymlinks(sourceContent, cloneContent);
    contentCopied = true;
  }
  const after = statSignature(g.source);
  if (!sameSignature(before, after)) throw new SkillStockError('source database changed during isolated clone', 5, 'SKILL_STOCK_SOURCE_CHANGED');
  return {
    clone: g.clone,
    sourceHash: before.sha256,
    sourceSignatureBefore: before,
    cloneHash: sha256File(g.clone),
    cloneIntegrity: cloneSignature.integrity,
    contentCopied,
  };
}

function rawReceiptOf(receipt) {
  const { prevReceiptHash, receiptHash, ...raw } = receipt;
  return raw;
}

export function appendChainedReceipt(chain, raw) {
  const prev = chain.length > 0 ? chain[chain.length - 1].receiptHash : '0'.repeat(64);
  const hash = createHash('sha256').update(JSON.stringify({ prevReceiptHash: prev, receipt: raw }), 'utf8').digest('hex');
  return { ...raw, prevReceiptHash: prev, receiptHash: hash };
}

export function verifyReceiptChain(chain) {
  const errors = [];
  if (!Array.isArray(chain)) return { valid: false, errors: ['receipt chain must be an array'], finalHash: null };
  let prev = '0'.repeat(64);
  for (let i = 0; i < chain.length; i += 1) {
    const entry = chain[i];
    if (!entry || typeof entry !== 'object') { errors.push('receipt ' + i + ' is not an object'); break; }
    if (entry.prevReceiptHash !== prev) errors.push('receipt ' + i + ' prevReceiptHash mismatch');
    const raw = rawReceiptOf(entry);
    const expected = createHash('sha256').update(JSON.stringify({ prevReceiptHash: prev, receipt: raw }), 'utf8').digest('hex');
    if (entry.receiptHash !== expected) errors.push('receipt ' + i + ' receiptHash mismatch');
    prev = entry.receiptHash;
  }
  return { valid: errors.length === 0, errors, finalHash: chain.length > 0 ? prev : null };
}

export function readReceiptChain(workDir) {
  const file = path.join(guardWorkDirectory(workDir), 'receipts.jsonl');
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/u).filter((line) => line.trim().length > 0);
  let chain;
  try { chain = lines.map((line) => JSON.parse(line)); } catch (error) { throw new SkillStockError('existing receipts.jsonl is not valid JSONL: ' + error.message, 5, 'SKILL_STOCK_RECEIPT_CHAIN'); }
  const verified = verifyReceiptChain(chain);
  if (!verified.valid) throw new SkillStockError('existing receipts hash chain is invalid: ' + verified.errors.join('; '), 5, 'SKILL_STOCK_RECEIPT_CHAIN');
  return chain;
}

export function writeApplyAudit(workDir, result, reportOut = undefined) {
  const wr = guardWorkDirectory(workDir);
  const out = guardReportOut(reportOut, wr);
  fs.mkdirSync(wr, { recursive: true });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const receipts = Array.isArray(result.receipts) ? result.receipts : [];
  const normalized = receipts.map((receipt) => (receipt && typeof receipt.receiptHash === 'string' ? receipt : appendChainedReceipt([], receipt)));
  const receiptsPath = path.join(wr, 'receipts.jsonl');
  fs.writeFileSync(receiptsPath, normalized.length > 0 ? normalized.map((r) => JSON.stringify(r)).join('\n') + '\n' : '');
  const chainPath = path.join(wr, 'audit-chain.json');
  const finalReceiptHash = normalized.length > 0 ? normalized[normalized.length - 1].receiptHash : null;
  fs.writeFileSync(chainPath, JSON.stringify({ schema: STOCK_AUDIT_CHAIN_SCHEMA, count: normalized.length, finalReceiptHash }, null, 2) + '\n');
  const plan = result.plan ?? null;
  const summary = {
    total: plan?.total ?? null,
    undecided: plan?.undecided ?? null,
    planned: plan?.planned ?? null,
    deferred: plan?.deferred ?? null,
    blocked: plan?.blocked ?? null,
    receipts: normalized.length,
    failedReceipts: normalized.filter((r) => r.status === 'failed').length,
    retired: normalized.filter((r) => r.status === 'retired').length,
    needsRewrite: normalized.filter((r) => r.status === 'needs-rewrite-tagged').length,
    deferredReceipts: normalized.filter((r) => r.status === 'deferred').length,
    activeBeforeAfter: result.activeBeforeAfter ?? null,
    autoActivated: 0,
  };
  const report = {
    schema: STOCK_APPLY_SCHEMA,
    generatedAt: new Date().toISOString(),
    applied: result.applied === true,
    dryRun: result.dryRun === true,
    workDir: wr,
    sourceHash: result.sourceHash ?? null,
    sourceHashAfter: result.sourceHashAfter ?? null,
    cloneHashBefore: result.cloneHashBefore ?? null,
    cloneHashAfter: result.cloneHashAfter ?? null,
    sourceUnchanged: result.sourceUnchanged ?? null,
    autoActivated: 0,
    activeBeforeAfter: result.activeBeforeAfter ?? null,
    planDigest: plan?.digest ?? null,
    summary,
    failedAt: result.failedAt ?? null,
    receipts: normalized,
    audit: { receiptsPath, chainPath, finalReceiptHash },
  };
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  return report;
}

export async function bootCloneRuntime(dataRoot, options = {}) {
  const kernel = createKernel();
  let ready = false;
  try {
    await kernel.plugin(sqliteStorePlugin, { dataRoot }).whenReady();
    await kernel.plugin(contentFsPlugin, { dataRoot }).whenReady();
    await kernel.plugin(schemaRegistryPlugin).whenReady();
    await kernel.plugin(gamGraphPlugin).whenReady();
    await kernel.plugin(writeGatePlugin).whenReady();
    await kernel.plugin(governancePlugin).whenReady();
    await kernel.plugin(featureSwitchHubPlugin).whenReady();
    await kernel.plugin(skillPackPlugin).whenReady();
    const switches = kernel.ctx.get('featureSwitches');
    for (const id of options.disableSwitches ?? []) {
      if (!switches || typeof switches.setEnabled !== 'function') throw new Error('feature switch hub is unavailable');
      switches.setEnabled(id, false);
    }
    const pack = kernel.ctx.get(SKILL_PACK_SERVICE);
    ready = true;
    return {
      kernel,
      pack,
      switches,
      async dispose() {
        if (!ready) return;
        ready = false;
        try { await kernel.dispose(); } catch {}
      },
    };
  } catch (error) {
    try { await kernel.dispose(); } catch {}
    throw error;
  }
}

function checkpointDatabase(file) {
  try {
    const db = new DatabaseSync(file);
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } finally { db.close(); }
  } catch {}
}

function restoreClone(cloneDb, backupFile) {
  fs.copyFileSync(backupFile, cloneDb);
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = cloneDb + suffix;
    if (fs.existsSync(sidecar)) fs.rmSync(sidecar, { force: true });
  }
}

function versionDirs(cloneDb, nodeId) {
  const dir = path.join(path.dirname(cloneDb), 'content', 'skills', nodeId);
  try {
    return new Set(fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name));
  } catch {
    return new Set();
  }
}

function removeNewVersionDirs(cloneDb, nodeId, beforeDirs) {
  const dir = path.join(path.dirname(cloneDb), 'content', 'skills', nodeId);
  const after = versionDirs(cloneDb, nodeId);
  for (const name of after) {
    if (!beforeDirs.has(name)) {
      try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch {}
    }
  }
}

function countActiveSkillEntries(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return Number(db.prepare("SELECT COUNT(*) AS n FROM gam_nodes WHERE type_id = 'skill.entry' AND state = 'active'").get().n);
  } catch {
    return 0;
  } finally {
    db.close();
  }
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export async function applyStockDecisions({
  sourceDb, cloneDb, inventory, decisions, apply = false, workDir = undefined, reportOut = undefined, disableSwitches = [],
}) {
  const plan = planStockDecisions(inventory, decisions);
  if (plan.blocked > 0) {
    const blocked = plan.items.filter((item) => item.status === 'blocked').map((item) => item.n).join(',');
    throw new SkillStockError('blocked stock skill items (n=' + blocked + '): only draft skills can be retired or tagged', 5, 'SKILL_STOCK_BLOCKED');
  }
  const source = guardApplySource(sourceDb);
  const work = guardWorkDirectory(workDir ?? WORK_ROOT);
  if (!apply) {
    assertIsolatedPaths(source, cloneDb, work, { allowExistingClone: true });
    guardReportOut(reportOut, work);
    return { applied: false, dryRun: true, plan, receipts: [], replayedKeys: [], sourceUnchanged: null, autoActivated: 0, activeBeforeAfter: null, workDir: work };
  }
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new SkillStockError('source database not found: ' + source, 4, 'SKILL_STOCK_GUARD');
  const before = statSignature(source);
  fs.mkdirSync(work, { recursive: true });
  const cloneExists = fs.existsSync(cloneDb);
  let cloneInfo = null;
  if (!cloneExists) {
    cloneInfo = makeClone(source, cloneDb, work);
  } else {
    assertIsolatedPaths(source, cloneDb, work, { allowExistingClone: true });
    const sourceContent = path.join(path.dirname(source), 'content');
    const cloneContent = path.join(path.dirname(cloneDb), 'content');
    if (fs.existsSync(sourceContent) && !fs.existsSync(cloneContent)) copyTreeNoSymlinks(sourceContent, cloneContent);
  }
  const runPath = path.join(work, 'skill-stock-run.json');
  const runManifest = { schema: STOCK_RUN_SCHEMA, sourceHash: before.sha256, inventorySha256: inventory.ledgerSha256, decisionsDigest: plan.digest };
  if (cloneExists) {
    if (!fs.existsSync(runPath)) throw new SkillStockError('existing clone has no run manifest; refusing an unbound resume', 5, 'SKILL_STOCK_RESUME_MISMATCH');
    let old;
    try { old = JSON.parse(fs.readFileSync(runPath, 'utf8')); } catch { throw new SkillStockError('existing run manifest is invalid', 5, 'SKILL_STOCK_RESUME_MISMATCH'); }
    if (old.sourceHash !== runManifest.sourceHash || old.inventorySha256 !== runManifest.inventorySha256 || old.decisionsDigest !== runManifest.decisionsDigest) {
      throw new SkillStockError('resume manifest mismatch: source/inventory/decisions differ from the existing run', 5, 'SKILL_STOCK_RESUME_MISMATCH');
    }
  } else {
    fs.writeFileSync(runPath, JSON.stringify(runManifest, null, 2) + '\n');
  }
  const cloneHashBefore = sha256File(cloneDb);
  let chain = readReceiptChain(work);
  const successfulReceipts = new Map(chain.filter((receipt) => receipt.status !== 'failed').map((receipt) => [receipt.itemKey, receipt]));
  const replayedKeys = [];
  const newReceipts = [];
  const activeBefore = Number(inventory.counts.active ?? 0);
  const rowByN = new Map(inventory.rows.map((row) => [row.n, row]));
  const itemKeyFor = (item, seq) => 'skill-stock:' + item.n + ':' + item.revHash + ':' + seq;

  const buildResult = (extra = {}) => {
    const after = statSignature(source);
    return {
      applied: true,
      dryRun: false,
      plan,
      receipts: chain,
      replayedKeys,
      sourceHash: before.sha256,
      sourceHashAfter: after.sha256,
      sourceUnchanged: sameSignature(before, after) && before.sha256 === after.sha256,
      cloneHashBefore,
      cloneHashAfter: sha256File(cloneDb),
      cloneIntegrity: cloneInfo?.cloneIntegrity ?? 'ok',
      contentCopied: cloneInfo?.contentCopied ?? null,
      autoActivated: 0,
      activeBeforeAfter: { before: activeBefore, after: countActiveSkillEntries(cloneDb) },
      ...extra,
    };
  };
  const persist = (extra = {}) => {
    const result = buildResult(extra);
    writeApplyAudit(work, result, reportOut);
    return result;
  };

  // Deferred decisions are ledger-only: they never touch the clone database.
  for (const item of plan.items) {
    if (item.status !== 'deferred') continue;
    const key = itemKeyFor(item, item.decisionSeq);
    if (successfulReceipts.has(key)) {
      replayedKeys.push(key);
      continue;
    }
    const row = rowByN.get(item.n);
    const raw = {
      schema: STOCK_RECEIPT_SCHEMA,
      itemKey: key,
      seq: item.decisionSeq,
      n: item.n,
      nodeId: row.nodeId,
      action: 'defer',
      reason: item.decision.reason,
      decidedBy: item.decision.decidedBy,
      decidedAt: item.decision.decidedAt,
      oldState: row.state,
      oldRevision: row.revision,
      oldRevHash: row.revHash,
      status: 'deferred',
      newState: row.state,
      newRevision: row.revision,
      newRevHash: row.revHash,
      newTags: [...row.tags],
      written: false,
      error: null,
    };
    chain = [...chain, appendChainedReceipt(chain, raw)];
    successfulReceipts.set(key, chain[chain.length - 1]);
    newReceipts.push(chain[chain.length - 1]);
  }

  const pending = [];
  for (const item of plan.items) {
    if (item.status !== 'planned') continue;
    const key = itemKeyFor(item, item.decisionSeq);
    if (successfulReceipts.has(key)) {
      replayedKeys.push(key);
      continue;
    }
    pending.push(item);
  }

  let runtime = null;
  let disposed = false;
  let usedRuntime = false;
  if (pending.length > 0) {
    fs.mkdirSync(path.join(work, 'backups'), { recursive: true });
    const baseline = path.join(work, 'backups', 'snapshot-before-apply.db');
    snapshotDatabase(cloneDb, baseline);
    try {
      runtime = await bootCloneRuntime(path.dirname(cloneDb), { disableSwitches });
    } catch (error) {
      restoreClone(cloneDb, baseline);
      try { persist({ failedAt: { n: null, itemKey: null, error: error?.message ?? String(error), errorCode: error?.code ?? null } }); } catch {}
      throw new SkillStockError('clone runtime boot failed: ' + (error?.message ?? String(error)), 5, 'SKILL_STOCK_APPLY_FAILED', { errorCode: error?.code ?? null });
    }
    usedRuntime = true;
    for (const item of pending) {
      const row = rowByN.get(item.n);
      const decision = item.decision;
      const key = itemKeyFor(item, decision.seq);
      const backup = path.join(work, 'backups', 'item-' + item.n + '-' + decision.seq + '.db');
      try { snapshotDatabase(cloneDb, backup); } catch (error) {
        await runtime.dispose(); disposed = true;
        throw new SkillStockError('per-item backup failed at n=' + item.n + ': ' + (error?.message ?? String(error)), 5, 'SKILL_STOCK_APPLY_FAILED');
      }
      const beforeDirs = versionDirs(cloneDb, row.nodeId);
      let receiptRaw = null;
      try {
        const current = runtime.pack.get(row.nodeId);
        if (current.state !== 'draft') throw new Error('preflight: skill state is ' + current.state + ', not draft');
        if (current.revision !== row.revision) throw new Error('preflight: revision ' + current.revision + ' != expected ' + row.revision);
        if (current.data.revHash !== row.revHash) throw new Error('preflight: revHash differs from inventory');
        if (decision.action === 'retire') {
          runtime.pack.retire({ nodeId: row.nodeId, expectedRevision: current.revision, reason: 'm72-b3:retire:' + item.n, actor: 'm72-b3-stock' });
          const after = runtime.pack.get(row.nodeId);
          if (after.state !== 'retired') throw new Error('retire readback: state is ' + after.state);
          if (after.revision !== current.revision + 1) throw new Error('retire readback: revision did not advance by one');
          if (after.data.revHash !== row.revHash) throw new Error('retire readback: content revHash changed');
          if (!sameJson(after.data.files, current.data.files)) throw new Error('retire readback: manifest changed');
          const history = runtime.pack.history(row.nodeId);
          if (!history.some((entry) => entry.revision === current.revision && entry.revHash === row.revHash)) throw new Error('retire readback: old revision history missing');
          receiptRaw = {
            schema: STOCK_RECEIPT_SCHEMA, itemKey: key, seq: decision.seq, n: item.n, nodeId: row.nodeId,
            action: 'retire', reason: decision.reason, decidedBy: decision.decidedBy, decidedAt: decision.decidedAt,
            oldState: 'draft', oldRevision: current.revision, oldRevHash: row.revHash,
            status: 'retired', newState: after.state, newRevision: after.revision, newRevHash: after.data.revHash,
            newTags: [...(after.data.tags ?? [])], written: true, error: null,
          };
        } else if (decision.action === 'needs-rewrite') {
          const read = runtime.pack.readText({ nodeId: row.nodeId, path: 'SKILL.md' });
          const parsed = parseSkillMarkdown(read.content);
          if (!parsed || parsed.ok !== true) throw new Error('SKILL.md is not parseable, refusing to rewrite frontmatter tags');
          const oldFullBody = parsed.body;
          const bodyForRevise = oldFullBody.startsWith('\n') ? oldFullBody.slice(1) : oldFullBody;
          const oldTags = [...(current.data.tags ?? [])];
          const newTags = oldTags.includes('needs-rewrite') ? oldTags : [...oldTags, 'needs-rewrite'];
          if (newTags.length === oldTags.length) {
            receiptRaw = {
              schema: STOCK_RECEIPT_SCHEMA, itemKey: key, seq: decision.seq, n: item.n, nodeId: row.nodeId,
              action: 'needs-rewrite', reason: decision.reason, decidedBy: decision.decidedBy, decidedAt: decision.decidedAt,
              oldState: 'draft', oldRevision: current.revision, oldRevHash: row.revHash,
              status: 'needs-rewrite-tagged', newState: 'draft', newRevision: current.revision, newRevHash: current.data.revHash,
              newTags: [...oldTags], alreadyTagged: true, written: false, error: null,
            };
          } else {
            runtime.pack.revise({
              nodeId: row.nodeId,
              expectedRevision: current.revision,
              name: current.data.name,
              description: current.data.description,
              ...(current.data.whenToUse !== undefined ? { whenToUse: current.data.whenToUse } : {}),
              tags: newTags,
              ...(current.data.disableModelInvocation !== undefined ? { disableModelInvocation: current.data.disableModelInvocation } : {}),
              ...(current.data.userInvocable !== undefined ? { userInvocable: current.data.userInvocable } : {}),
              body: bodyForRevise,
              actor: 'm72-b3-stock',
              reason: 'm72-b3:needs-rewrite:' + item.n,
            });
            const after = runtime.pack.get(row.nodeId);
            if (after.state !== 'draft') throw new Error('needs-rewrite readback: state is ' + after.state + ', not draft');
            if (after.revision !== current.revision + 1) throw new Error('needs-rewrite readback: revision did not advance by one');
            if (after.data.revHash === current.data.revHash) throw new Error('needs-rewrite readback: revHash did not change with the frontmatter tags');
            if (!sameJson([...(after.data.tags ?? [])], newTags)) throw new Error('needs-rewrite readback: tags do not match [' + newTags.join(',') + ']');
            const newRead = runtime.pack.readText({ nodeId: row.nodeId, path: 'SKILL.md' });
            const newParsed = parseSkillMarkdown(newRead.content);
            if (!newParsed || newParsed.ok !== true || newParsed.body !== oldFullBody) throw new Error('needs-rewrite readback: skill body changed');
            const oldOther = current.data.files.filter((file) => file.path !== 'SKILL.md');
            const newOther = after.data.files.filter((file) => file.path !== 'SKILL.md');
            if (!sameJson(oldOther, newOther)) throw new Error('needs-rewrite readback: non-document files changed');
            receiptRaw = {
              schema: STOCK_RECEIPT_SCHEMA, itemKey: key, seq: decision.seq, n: item.n, nodeId: row.nodeId,
              action: 'needs-rewrite', reason: decision.reason, decidedBy: decision.decidedBy, decidedAt: decision.decidedAt,
              oldState: 'draft', oldRevision: current.revision, oldRevHash: row.revHash,
              status: 'needs-rewrite-tagged', newState: 'draft', newRevision: after.revision, newRevHash: after.data.revHash,
              newTags: [...(after.data.tags ?? [])], written: true, error: null,
            };
          }
        } else {
          throw new Error('unsupported action: ' + String(decision.action));
        }
      } catch (error) {
        const message = error?.message ?? String(error);
        const errorCode = error?.code ?? null;
        const failedRaw = {
          schema: STOCK_RECEIPT_SCHEMA, itemKey: key, seq: decision.seq, n: item.n, nodeId: row.nodeId,
          action: decision.action, reason: decision.reason, decidedBy: decision.decidedBy, decidedAt: decision.decidedAt,
          oldState: 'draft', oldRevision: row.revision, oldRevHash: row.revHash,
          status: 'failed', newState: null, newRevision: null, newRevHash: null, newTags: null,
          written: false, error: message, errorCode,
        };
        chain = [...chain, appendChainedReceipt(chain, failedRaw)];
        newReceipts.push(chain[chain.length - 1]);
        await runtime.dispose();
        disposed = true;
        runtime = null;
        restoreClone(cloneDb, backup);
        removeNewVersionDirs(cloneDb, row.nodeId, beforeDirs);
        try { persist({ failedAt: { n: item.n, itemKey: key, error: message, errorCode } }); } catch {}
        throw new SkillStockError('apply failed at n=' + item.n + ': ' + message, 5, 'SKILL_STOCK_APPLY_FAILED', { n: item.n, itemKey: key, error: message, errorCode });
      }
      chain = [...chain, appendChainedReceipt(chain, receiptRaw)];
      const entry = chain[chain.length - 1];
      successfulReceipts.set(key, entry);
      newReceipts.push(entry);
    }
    if (!disposed && runtime) {
      await runtime.dispose();
      disposed = true;
      runtime = null;
    }
  }
  if (usedRuntime) checkpointDatabase(cloneDb);
  const after = statSignature(source);
  if (!sameSignature(before, after) || before.sha256 !== after.sha256) {
    throw new SkillStockError('source database changed during isolated apply', 5, 'SKILL_STOCK_SOURCE_CHANGED');
  }
  const result = persist();
  if (result.activeBeforeAfter.after !== result.activeBeforeAfter.before) {
    throw new SkillStockError('active skill count changed during stock apply (' + result.activeBeforeAfter.before + ' -> ' + result.activeBeforeAfter.after + ')', 5, 'SKILL_STOCK_ACTIVE_CHANGED');
  }
  return result;
}
