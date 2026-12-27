#!/usr/bin/env node
// M7.2c4 stock disposition CLI: read-only export/validate/plan/signoff and isolated-copy apply/verify.
// Never opens the live database; only retire/needs-rewrite/defer exist; no verify/activate/merge/rewrite commands.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { clusterExperienceStock } from '../packages/packs/experience/src/experience-stock-cluster.js';
import {
  EXPERIENCE_DISPOSITION_VERSION, EXPERIENCE_SNAPSHOT_VERSION, buildStockSnapshot, buildDispositionTemplate, validateDispositionLedger,
  buildDispositionPlan, buildSignoffReport, applyReceiptDigest, canonicalDispositionJson, experienceDataDigest,
  dispositionLedgerDigest, EXPERIENCE_E7_ISOLATED_DISCLAIMER,
} from '../packages/packs/experience/src/experience-stock-disposition.js';
import { createKernel } from '../packages/engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../packages/system/sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../packages/system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../packages/system/gam-graph/src/index.js';
import { writeGatePlugin } from '../packages/system/write-gate/src/index.js';
import { governancePlugin } from '../packages/system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../packages/system/feature-switch-hub/src/index.js';
import { experiencePackPlugin } from '../packages/packs/experience/src/index.js';

const USAGE = 'usage: m72c4-stock-disposition.mjs <export|validate|plan|apply|verify|signoff> [options]';
const ALLOWED_DECISIONS = new Set(['retire', 'needs-rewrite', 'defer']);
function fail(message, code = 2) { process.stderr.write('m72c4-stock-disposition: ' + message + '\n'); process.exit(code); }
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function isPlainObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) return false; const p = Object.getPrototypeOf(value); return p === Object.prototype || p === null; }

function isForbiddenLivePath(input) {
  const resolved = path.resolve(input);
  const lower = resolved.toLowerCase();
  const tempRoot = path.resolve(os.tmpdir()).toLowerCase();
  if (lower === tempRoot || lower.startsWith(tempRoot + path.sep)) return false;
  const liveCandidates = [];
  for (const key of ['ENGRAM_DATA_ROOT', 'ENGRAM_DB_PATH', 'DSH_ENGRAM_DB_PATH']) {
    if (typeof process.env[key] === 'string' && process.env[key].trim().length > 0) liveCandidates.push(process.env[key].trim());
  }
  liveCandidates.push(path.join(os.homedir(), '.dsh', 'engram', 'engram.db'));
  liveCandidates.push(path.join(os.homedir(), '.engram', 'engram.db'));
  for (const candidate of liveCandidates) {
    const candidateResolved = path.resolve(candidate);
    if (lower === candidateResolved.toLowerCase()) return true;
    if (path.basename(lower) === 'engram.db' && path.dirname(candidateResolved).toLowerCase() === path.dirname(lower) && !lower.includes(path.sep + '_tmp' + path.sep)) return true;
  }
  if (path.basename(lower) === 'engram.db' && !lower.includes(path.sep + '_tmp' + path.sep)) return true;
  return false;
}
function requireSnapshotArg(value, label) {
  if (typeof value !== 'string' || value.length === 0) fail('--' + label + ' <snapshot-copy.db> is required; refusing any default/live database');
  if (isForbiddenLivePath(value)) fail('refusing known live/default database path: ' + path.resolve(value));
  const resolved = path.resolve(value);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) fail('snapshot copy must be an existing file: ' + resolved);
  return resolved;
}
function parseArgs(argv) {
  const command = argv[0];
  if (!command || command === '--help' || command === '-h') fail(USAGE);
  if (!['export', 'validate', 'plan', 'apply', 'verify', 'signoff'].includes(command)) fail('unknown command: ' + command);
  const options = { command, _flags: [] };
  const valueFlags = new Set(['snapshot', 'snapshot-copy', 'out', 'decisions', 'receipt', 'ledger-out', 'backup', 'format']);
  const boolFlags = new Set(['confirm-user-signoff', 'isolated-copy', 'help']);
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) fail('unexpected positional argument: ' + arg);
    const name = arg.slice(2);
    if (boolFlags.has(name)) { options[name] = true; options._flags.push(name); continue; }
    if (!valueFlags.has(name)) fail('unknown option: --' + name);
    const value = argv[i + 1];
    if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) fail('missing value for --' + name);
    i += 1; options[name] = value; options._flags.push(name);
  }
  return options;
}

function readNodes(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');
    const rows = db.prepare("SELECT n.id AS id, n.state AS state, n.revision AS revision, r.data_json AS data_json, r.actor AS actor, r.reason AS reason FROM gam_nodes n LEFT JOIN gam_node_revisions r ON r.node_id = n.id AND r.revision = n.revision WHERE n.type_id = 'experience.lesson' ORDER BY n.id").all();
    return rows.map((row) => {
      let data = {};
      try { const parsed = JSON.parse(row.data_json ?? '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed; } catch { data = {}; }
      return { id: row.id, state: row.state, revision: row.revision, data, actor: row.actor ?? null, reason: row.reason ?? null };
    });
  } finally { try { db.close(); } catch {} }
}
function snapshotFromNodes(nodes, generatedAt = new Date().toISOString()) {
  const cluster = clusterExperienceStock(nodes.map((node) => ({ id: node.id, state: node.state, revision: node.revision, data: node.data })));
  return { snapshot: buildStockSnapshot(nodes, cluster, { generatedAt }), cluster };
}
function readTableCounts(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');
    const has = (name) => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
    const count = (name) => has(name) ? db.prepare('SELECT COUNT(*) AS n FROM ' + name).get().n : 0;
    return {
      writeCommands: count('write_commands'), governanceEvidence: count('governance_evidence'),
      governanceReviews: count('governance_reviews'), governanceFeedback: count('governance_feedback'),
      telemetry: count('experience_usage_events'), governanceSources: count('governance_sources'),
    };
  } finally { try { db.close(); } catch {} }
}

function readJsonFile(filePath, label) {
  if (typeof filePath !== 'string' || filePath.length === 0) fail('--' + label + ' <file.json> is required');
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) fail(label + ' file does not exist: ' + resolved);
  try { return { path: resolved, value: JSON.parse(fs.readFileSync(resolved, 'utf8')) }; }
  catch (error) { fail(label + ' is not valid JSON: ' + (error && error.message ? error.message : String(error))); }
}
function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}
function writeText(filePath, value) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, value, 'utf8');
}
function renderTemplateMarkdown(template) {
  const lines = ['# M7.2c4 337 stock disposition template (read-only, NOT signed, NOT applicable)', '', '> ' + EXPERIENCE_E7_ISOLATED_DISCLAIMER, '', '- snapshotDigest: ' + template.snapshotDigest, '- clusterDigest: ' + template.clusterDigest, '- total: ' + template.rows.length, '- 说明：模板默认 defer 且 decisionSource=template；必须由用户逐条改为 retire/needs-rewrite/defer，填写 decidedBy/decidedAt/decisionSource=user，并设置 signedByUser=true/signedBy/signedAt 后才可 apply。', ''];
  for (const row of template.rows) lines.push('| ' + row.nodeId + ' | ' + row.family + ' | ' + row.decision + ' | ' + (row.clusterId ?? '-') + ' | ' + (row.canonicalNodeId ?? '-') + ' |');
  return lines.join('\n') + '\n';
}
function copySqliteFiles(source, destination) {
  fs.copyFileSync(source, destination);
  for (const suffix of ['-wal', '-shm']) if (fs.existsSync(source + suffix)) fs.copyFileSync(source + suffix, destination + suffix);
}
function postStateDigest(preDigest, rows) {
  return sha256(canonicalDispositionJson({ preDigest, nodes: [...rows].sort((a, b) => a.id < b.id ? -1 : (a.id > b.id ? 1 : 0)).map((row) => ({ id: row.id, state: row.state, revision: row.revision, dataHash: row.dataHash })) }));
}

function signedSnapshotDigest(snapshot) {
  return sha256(canonicalDispositionJson({ version: EXPERIENCE_SNAPSHOT_VERSION, clusterDigest: snapshot.clusterDigest, nodes: snapshot.nodes }));
}
function expectedRetireReason(decisionDigest, reasonCode) {
  return 'c4-disposition:' + decisionDigest.slice(0, 16) + ':' + (reasonCode ?? 'retire');
}
function verifyReceiptReplay(ledger, existing, currentNodes) {
  const digest = dispositionLedgerDigest(ledger);
  if (existing.decisionDigest !== digest || existing.snapshotDigest !== ledger.snapshotDigest || existing.clusterDigest !== ledger.clusterDigest) return 'existing receipt belongs to another ledger/snapshot';
  if (typeof existing.postSnapshotDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(existing.postSnapshotDigest)) return 'existing receipt is missing its actual postSnapshotDigest';
  if (!Array.isArray(ledger.rows) || ledger.rows.length === 0) return 'existing receipt ledger has no rows';
  const rowsById = new Map(ledger.rows.map((row) => [row.nodeId, row]));
  const currentById = new Map(currentNodes.map((node) => [node.id, node]));
  const ledgerIds = [...rowsById.keys()].sort();
  const currentNodeIds = [...currentById.keys()].sort();
  if (ledgerIds.length !== currentNodeIds.length || ledgerIds.some((id, index) => id !== currentNodeIds[index])) return 'existing receipt node set does not match the signed ledger';
  const retireRows = ledger.rows.filter((row) => row.decision === 'retire');
  const unchangedRows = ledger.rows.filter((row) => row.decision !== 'retire');
  const retireIds = new Set(retireRows.map((row) => row.nodeId));
  if (!Array.isArray(existing.retireNodes) || existing.retireNodes.length !== retireRows.length) return 'existing receipt retire revision audit is missing or has extra rows';
  if (!Array.isArray(existing.unchangedNodeIds) || existing.unchangedNodeIds.length !== unchangedRows.length || new Set(existing.unchangedNodeIds).size !== unchangedRows.length) return 'existing receipt unchanged node set is missing or has duplicates';
  const expectedUnchanged = unchangedRows.map((row) => row.nodeId).sort();
  const receiptUnchanged = [...existing.unchangedNodeIds].sort();
  if (expectedUnchanged.some((id, index) => id !== receiptUnchanged[index])) return 'existing receipt unchanged node set does not match the ledger';
  for (const row of unchangedRows) {
    const cur = currentById.get(row.nodeId);
    if (!cur) return 'existing receipt node set is missing ' + row.nodeId;
    if (experienceDataDigest(cur.data) !== row.dataHash) return 'existing receipt body hash mismatch: ' + row.nodeId;
    if (cur.state !== 'candidate' || cur.revision !== row.expectedRevision) return 'existing receipt unchanged node revision/state mismatch: ' + row.nodeId;
    if (cur.actor === ledger.signedBy && typeof cur.reason === 'string' && cur.reason.startsWith('c4-disposition:')) return 'existing receipt unchanged node carries a retire audit revision: ' + row.nodeId;
  }
  const receiptRetire = new Map();
  for (const item of existing.retireNodes) {
    if (!isPlainObject(item) || typeof item.nodeId !== 'string' || receiptRetire.has(item.nodeId)) return 'existing receipt retire revision audit is malformed or duplicated';
    receiptRetire.set(item.nodeId, item);
  }
  for (const row of retireRows) {
    const cur = currentById.get(row.nodeId);
    if (!cur) return 'existing receipt node set is missing ' + row.nodeId;
    if (experienceDataDigest(cur.data) !== row.dataHash) return 'existing receipt body hash mismatch: ' + row.nodeId;
    if (cur.state !== 'retired' || cur.revision !== row.expectedRevision + 1) return 'existing receipt retire state/revision mismatch: ' + row.nodeId;
    const reason = expectedRetireReason(existing.decisionDigest, row.reasonCode);
    if (cur.actor !== ledger.signedBy) return 'existing receipt retire revision actor audit mismatch: ' + row.nodeId;
    if (cur.reason !== reason) return 'existing receipt retire revision reason audit mismatch: ' + row.nodeId;
    const audited = receiptRetire.get(row.nodeId);
    if (!audited) return 'existing receipt retire revision audit row missing: ' + row.nodeId;
    if (!isPlainObject(audited.before) || audited.before.state !== 'candidate' || audited.before.revision !== row.expectedRevision) return 'existing receipt retire before-revision audit mismatch: ' + row.nodeId;
    if (!isPlainObject(audited.after) || audited.after.state !== 'retired' || audited.after.revision !== row.expectedRevision + 1) return 'existing receipt retire after-revision audit mismatch: ' + row.nodeId;
    if (audited.dataHash !== row.dataHash || audited.actor !== ledger.signedBy || audited.reason !== reason) return 'existing receipt retire revision audit metadata mismatch: ' + row.nodeId;
  }
  if (receiptRetire.size !== retireIds.size) return 'existing receipt retire revision audit has unknown rows';
  for (const id of retireIds) if (!receiptRetire.has(id)) return 'existing receipt retire revision audit missing ' + id;
  const actualPostDigest = postStateDigest(ledger.snapshotDigest, currentNodes.map((node) => ({ id: node.id, state: node.state, revision: node.revision, dataHash: experienceDataDigest(node.data) })));
  if (actualPostDigest !== existing.postSnapshotDigest) return 'existing receipt actual postSnapshotDigest does not match the current isolated copy';
  return null;
}

function buildReadback({ currentNodes, snapshot, cluster, plan, receipt, beforeCounts, now }) {
  const currentById = new Map(currentNodes.map((node) => [node.id, { id: node.id, state: node.state, revision: node.revision, data: node.data, dataHash: experienceDataDigest(node.data) }]));
  const snapshotById = new Map(snapshot.nodes.map((row) => [row.nodeId, row]));
  let nodeSetUnchanged = currentById.size === snapshotById.size && [...snapshotById.keys()].every((id) => currentById.has(id));
  let allDataHashesUnchanged = true; let onlyRetireTransitions = true; let promotedNodes = 0;
  const decisionById = new Map(plan.retireNodes.map((row) => [row.nodeId, 'retire']));
  for (const row of snapshot.nodes) {
    const cur = currentById.get(row.nodeId);
    if (!cur) { allDataHashesUnchanged = false; onlyRetireTransitions = false; continue; }
    if (cur.dataHash !== row.dataHash) allDataHashesUnchanged = false;
    const isRetire = decisionById.has(row.nodeId);
    if (isRetire) {
      if (!(cur.state === 'retired' && cur.revision === row.revision + 1)) onlyRetireTransitions = false;
    } else if (!(cur.state === 'candidate' && cur.revision === row.revision)) onlyRetireTransitions = false;
    if (cur.state === 'verified' || cur.state === 'active') promotedNodes += 1;
  }
  const afterCounts = beforeCounts; // placeholder for readability
  const nowCounts = readTableCounts(receipt.__dbPath);
  const delta = {};
  for (const key of Object.keys(nowCounts)) delta[key] = nowCounts[key] - ((beforeCounts && beforeCounts[key]) ?? 0);
  const rows = [...currentById.values()].map((row) => ({ id: row.id, state: row.state, revision: row.revision, dataHash: row.dataHash }));
  const postSnapshotDigest = postStateDigest(snapshot.snapshotDigest, rows);
  const expectedReasonById = new Map(plan.retireNodes.map((row) => [row.nodeId, row.reason]));
  let auditRows = 0; const auditActors = new Set();
  for (const cur of currentNodes) {
    if (!expectedReasonById.has(cur.id)) continue;
    if (cur.actor === plan.signedBy && typeof cur.reason === 'string' && cur.reason === expectedReasonById.get(cur.id)) { auditRows += 1; auditActors.add(cur.actor); }
  }
  const auditActor = auditRows === expectedReasonById.size && auditActors.size === 1 ? plan.signedBy : null;
  return {
    generatedAt: now, totalNodes: currentById.size, counts: { retire: plan.counts.retire, 'needs-rewrite': plan.counts['needs-rewrite'], defer: plan.counts.defer },
    stateCounts: rows.reduce((acc, row) => { acc[row.state] = (acc[row.state] ?? 0) + 1; return acc; }, {}),
    snapshotDigest: snapshot.snapshotDigest, decisionDigest: plan.decisionDigest,
    nodeSetUnchanged, allDataHashesUnchanged, onlyRetireTransitions,
    promotedNodes, verifyActivateReviewsCreated: delta.governanceReviews ?? 0,
    governanceReviewsCreated: delta.governanceReviews ?? 0,
    evidenceCreated: delta.governanceEvidence ?? 0, feedbackCreated: delta.governanceFeedback ?? 0,
    telemetryCreated: delta.telemetry ?? 0,
    auditActor, auditRows,
    clusters: { exactTitleClusters: cluster.exactTitleClusters, nearDuplicateClusters: cluster.nearDuplicateClusters, familyCounts: cluster.familyCounts },
    backupPath: receipt.backupPath ?? null, postSnapshotDigest,
  };
}

async function commandApply(options) {
  const snapshotCopy = requireSnapshotArg(options['snapshot-copy'], 'snapshot-copy');
  if (options['confirm-user-signoff'] !== true) fail('apply requires explicit --confirm-user-signoff');
  if (options['isolated-copy'] !== true) fail('apply requires explicit --isolated-copy');
  if (typeof options['ledger-out'] !== 'string' || options['ledger-out'].length === 0) fail('apply requires --ledger-out <receipt.json>');
  const ledgerFile = readJsonFile(options.decisions, 'decisions');
  const receiptPath = path.resolve(options['ledger-out']);
  const currentNodes = readNodes(snapshotCopy);
  const ledger = ledgerFile.value;
  if (fs.existsSync(receiptPath)) {
    const existing = readJsonFile(receiptPath, 'ledger-out').value;
    if (!isPlainObject(existing) || existing.receiptDigest !== applyReceiptDigest(existing)) fail('existing receipt is corrupted', 4);
    const replayIssue = verifyReceiptReplay(ledger, existing, currentNodes);
    if (replayIssue !== null) fail(replayIssue, 4);
    process.stdout.write(JSON.stringify({ ok: true, mode: 'apply', alreadyApplied: true, idempotent: true, receiptPath, decisionDigest: existing.decisionDigest }) + '\n');
    return;
  }
  const { snapshot, cluster } = snapshotFromNodes(currentNodes);
  const validation = validateDispositionLedger(ledger, snapshot, cluster);
  if (!validation.valid) fail('decision ledger is invalid: ' + validation.errors.slice(0, 10).join('; '), 3);
  const plan = buildDispositionPlan(ledger, snapshot, cluster);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = options.backup ? path.resolve(options.backup) : snapshotCopy + '.backup-' + stamp + '.db';
  if (fs.existsSync(backupPath)) fail('backup path already exists: ' + backupPath, 4);
  copySqliteFiles(snapshotCopy, backupPath);
  const beforeCounts = readTableCounts(snapshotCopy);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72c4-apply-'));
  const tempDb = path.join(tempRoot, 'engram.db');
  let kernel;
  try {
    copySqliteFiles(snapshotCopy, tempDb);
    kernel = createKernel();
    await kernel.plugin(sqliteStorePlugin, { dataRoot: tempRoot }).whenReady();
    await kernel.plugin(schemaRegistryPlugin).whenReady();
    await kernel.plugin(gamGraphPlugin).whenReady();
    await kernel.plugin(writeGatePlugin).whenReady();
    await kernel.plugin(governancePlugin).whenReady();
    await kernel.plugin(featureSwitchHubPlugin).whenReady();
    await kernel.plugin(experiencePackPlugin).whenReady();
    const pack = kernel.ctx.get('experiencePack');
    const store = kernel.ctx.get('sqliteStore');
    store.transaction(() => {
      for (const node of plan.retireNodes) {
        const current = pack.get(node.nodeId);
        if (current.state !== 'candidate' || current.revision !== node.expectedRevision) { const error = new Error('stale node before retire: ' + node.nodeId); error.code = 'EXPERIENCE_DISPOSITION_STALE'; throw error; }
        if (experienceDataDigest(current.data) !== node.dataHash) { const error = new Error('body hash changed before retire: ' + node.nodeId); error.code = 'EXPERIENCE_DISPOSITION_STALE'; throw error; }
        pack.retire({ nodeId: node.nodeId, expectedRevision: node.expectedRevision, actor: node.actor, reason: node.reason });
      }
    });
    await kernel.dispose(); kernel = null;
    for (const suffix of ['-wal', '-shm']) { try { fs.rmSync(snapshotCopy + suffix, { force: true }); } catch {} }
    fs.copyFileSync(tempDb, snapshotCopy);
  } catch (error) {
    try { if (kernel) await kernel.dispose(); } catch {}
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fail('isolated apply failed and rolled back: ' + (error && error.message ? error.message : String(error)), 4);
  } finally { try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {} }
  const postNodes = readNodes(snapshotCopy);
  const appliedAt = new Date().toISOString();
  const receiptDraft = {
    version: EXPERIENCE_DISPOSITION_VERSION, mode: 'isolated-copy-apply', appliedAt, snapshotDigest: snapshot.snapshotDigest, clusterDigest: plan.clusterDigest,
    decisionDigest: plan.decisionDigest, signedBy: plan.signedBy, signedAt: plan.signedAt, backupPath,
    counts: { retire: plan.counts.retire, 'needs-rewrite': plan.counts['needs-rewrite'], defer: plan.counts.defer },
    retireNodes: plan.retireNodes.map((row) => { const cur = postNodes.find((node) => node.id === row.nodeId); return { nodeId: row.nodeId, before: { state: 'candidate', revision: row.expectedRevision }, after: { state: cur ? cur.state : null, revision: cur ? cur.revision : null }, dataHash: row.dataHash, actor: row.actor, reason: row.reason }; }),
    unchangedNodeIds: plan.unchanged.map((row) => row.nodeId), beforeCounts, toolVersion: 'm72c4-stock-disposition-v1',
  };
  receiptDraft.postSnapshotDigest = postStateDigest(snapshot.snapshotDigest, postNodes.map((node) => ({ id: node.id, state: node.state, revision: node.revision, dataHash: experienceDataDigest(node.data) })));
  const receipt = { ...receiptDraft, receiptDigest: applyReceiptDigest(receiptDraft) };
  writeJson(receiptPath, receipt);
  process.stdout.write(JSON.stringify({ ok: true, mode: 'apply', receiptPath, counts: receipt.counts, decisionDigest: receipt.decisionDigest, postSnapshotDigest: receipt.postSnapshotDigest, backupPath }) + '\n');
}

function buildVerifyResult(options) {
  const snapshotCopy = requireSnapshotArg(options['snapshot-copy'], 'snapshot-copy');
  const ledgerFile = readJsonFile(options.decisions, 'decisions');
  const receiptFile = readJsonFile(options.receipt, 'receipt');
  const ledger = ledgerFile.value; const receipt = receiptFile.value;
  if (!isPlainObject(receipt) || receipt.receiptDigest !== applyReceiptDigest(receipt)) fail('receipt digest is invalid', 4);
  if (typeof options.snapshot !== 'string' || options.snapshot.length === 0) fail('verify/signoff requires --snapshot <signed-snapshot.json> (the exported pre-apply snapshot bound to the signed snapshotDigest)', 4);
  const signedSnapshotFile = readJsonFile(options.snapshot, 'snapshot');
  const snapshot = signedSnapshotFile.value;
  if (!isPlainObject(snapshot) || snapshot.version !== EXPERIENCE_SNAPSHOT_VERSION || !Array.isArray(snapshot.nodes) || typeof snapshot.snapshotDigest !== 'string' || typeof snapshot.clusterDigest !== 'string' || !isPlainObject(snapshot.cluster)) fail('signed snapshot artifact is invalid', 4);
  if (signedSnapshotDigest(snapshot) !== snapshot.snapshotDigest) fail('signed snapshot artifact digest is invalid', 4);
  if (ledger.snapshotDigest !== snapshot.snapshotDigest) fail('decision ledger snapshotDigest does not match the signed snapshot artifact', 4);
  if (receipt.snapshotDigest !== snapshot.snapshotDigest) fail('receipt snapshotDigest does not match the signed snapshot artifact', 4);
  if (ledger.clusterDigest !== snapshot.clusterDigest || receipt.clusterDigest !== snapshot.clusterDigest) fail('ledger/receipt clusterDigest does not match the signed snapshot artifact', 4);
  if (receipt.decisionDigest !== dispositionLedgerDigest(ledger)) fail('receipt decisionDigest does not match the signed decision ledger', 4);
  const currentNodes = readNodes(snapshotCopy);
  const cluster = snapshot.cluster;
  const validation = validateDispositionLedger(ledger, snapshot);
  if (!validation.valid) fail('decision ledger does not validate against the signed snapshot artifact: ' + validation.errors.slice(0, 10).join('; '), 4);
  const plan = buildDispositionPlan(ledger, snapshot);
  if (receipt.decisionDigest !== plan.decisionDigest || receipt.snapshotDigest !== plan.snapshotDigest) fail('receipt does not match decision ledger/snapshot', 4);
  const readback = buildReadback({ currentNodes, snapshot, cluster, plan, receipt: { ...receipt, __dbPath: snapshotCopy }, beforeCounts: receipt.beforeCounts, now: new Date().toISOString() });
  const report = buildSignoffReport(plan, readback);
  return { snapshotCopy, ledger, receipt, snapshot, cluster, plan, readback, report };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.command === 'export') {
    const snapshotPath = requireSnapshotArg(options.snapshot, 'snapshot');
    const outDir = path.resolve(options.out ?? path.join('_tmp', 'reloc', 'm72c4-stock'));
    const nodes = readNodes(snapshotPath);
    const { snapshot, cluster } = snapshotFromNodes(nodes);
    const template = buildDispositionTemplate(snapshot, cluster);
    writeJson(path.join(outDir, 'snapshot.json'), snapshot);
    writeJson(path.join(outDir, 'cluster.json'), cluster);
    writeJson(path.join(outDir, 'disposition-template.json'), template);
    writeText(path.join(outDir, 'disposition-template.md'), renderTemplateMarkdown(template));
    process.stdout.write(JSON.stringify({ ok: true, mode: 'export', readOnly: true, total: snapshot.total, snapshotDigest: snapshot.snapshotDigest, clusterDigest: snapshot.clusterDigest, outDir }) + '\n');
    return;
  }
  if (options.command === 'validate' || options.command === 'plan') {
    const snapshotPath = requireSnapshotArg(options.snapshot, 'snapshot');
    const ledger = readJsonFile(options.decisions, 'decisions').value;
    const nodes = readNodes(snapshotPath);
    const { snapshot, cluster } = snapshotFromNodes(nodes);
    const validation = validateDispositionLedger(ledger, snapshot, cluster);
    if (options.command === 'validate') {
      process.stdout.write(JSON.stringify({ ok: validation.valid, mode: 'validate', readOnly: true, valid: validation.valid, errors: validation.errors, counts: validation.counts, decisionDigest: validation.decisionDigest }) + '\n');
      if (!validation.valid) process.exit(3);
      return;
    }
    if (!validation.valid) fail('decision ledger is invalid: ' + validation.errors.slice(0, 10).join('; '), 3);
    const plan = buildDispositionPlan(ledger, snapshot, cluster);
    process.stdout.write(JSON.stringify({ ok: true, mode: 'plan', readOnly: true, ...plan }) + '\n');
    return;
  }
  if (options.command === 'apply') { await commandApply(options); return; }
  if (options.command === 'verify' || options.command === 'signoff') {
    const verified = buildVerifyResult(options);
    if (options.command === 'verify') {
      process.stdout.write(JSON.stringify({ ok: verified.report.ok, mode: 'verify', readOnly: true, formalSignoff: false, disclaimer: EXPERIENCE_E7_ISOLATED_DISCLAIMER, machineVerified: verified.report.machineVerified, failedChecks: verified.report.failedChecks, report: verified.report }) + '\n');
      if (!verified.report.ok) process.exit(5);
      return;
    }
    const outPath = options.out ? path.resolve(options.out) : path.join('_tmp', 'reloc', 'm72c4-stock-e7-signoff.json');
    writeJson(outPath, verified.report);
    const mdPath = outPath.toLowerCase().endsWith('.json') ? outPath.slice(0, -5) + '.md' : outPath + '.md';
    const lines = ['# M7.2c4 E-7 stock disposition signoff (machine readback; requires independent user signoff)', '', '> ' + EXPERIENCE_E7_ISOLATED_DISCLAIMER, '', '- machineVerified: ' + verified.report.machineVerified, '- formalSignoff: false (tool never signs for the user)', '- signedBy (ledger user): ' + verified.report.signedBy, '- decisionDigest: ' + verified.report.decisionDigest, '- snapshotDigest: ' + verified.report.snapshotDigest, '- counts: ' + JSON.stringify(verified.report.counts), '- clusters: ' + JSON.stringify({ exact: verified.report.clusters.exactTitleNodeCount, near: verified.report.clusters.nearDuplicateNodeCount, families: verified.report.clusters.familyCounts }), '- backup: ' + verified.report.backupPath, ''];
    writeText(mdPath, lines.join('\n') + '\n');
    process.stdout.write(JSON.stringify({ ok: verified.report.ok, mode: 'signoff', readOnly: true, formalSignoff: false, disclaimer: EXPERIENCE_E7_ISOLATED_DISCLAIMER, outPath, mdPath, report: verified.report }) + '\n');
    if (!verified.report.ok) process.exit(5);
    return;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) { main().catch((error) => fail(error && error.message ? error.message : String(error), 1)); }

export { isForbiddenLivePath, readNodes, snapshotFromNodes, renderTemplateMarkdown, postStateDigest };
