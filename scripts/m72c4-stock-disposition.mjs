#!/usr/bin/env node
// M7.2c4 isolated rehearsal CLI (system actor, no human decision input, no automatic disposition).
// Read-only preview/verify/replay; apply rehearsal only writes a receipt and never mutates any database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { clusterExperienceStock } from '../packages/packs/experience/src/experience-stock-cluster.js';
import {
  EXPERIENCE_DISPOSITION_VERSION, EXPERIENCE_E7_SIGNOFF_VERSION, EXPERIENCE_STOCK_POLICY_VERSION,
  EXPERIENCE_REHEARSAL_ACTOR, EXPERIENCE_E7_ISOLATED_DISCLAIMER,
  applyReceiptDigest, buildStockSnapshot, buildDispositionPlan, validateDispositionLedger, buildSignoffReport,
} from '../packages/packs/experience/src/experience-stock-disposition.js';

const USAGE = 'usage: preview --snapshot <copy.db> | apply --snapshot-copy <copy.db> --isolated-copy <copy.db> --confirm-isolated [--report-out <file.json>] | verify|replay --snapshot-copy <copy.db> --receipt <report.json> [--isolated-copy <copy.db>]';
function fail(message, code = 2) { const error = new Error(message); error.exitCode = code; throw error; }
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (!arg.startsWith('--')) fail('unknown argument: ' + arg);
    const key = arg.slice(2);
    if (Object.prototype.hasOwnProperty.call(out, key)) fail('duplicate option: --' + key);
    if (['confirm-isolated'].includes(key)) { out[key] = true; continue; }
    const value = argv[i + 1];
    if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) fail('missing value for ' + arg);
    i += 1; out[key] = value;
  }
  return out;
}
function assertAllowedOptions(options, allowed) {
  for (const key of Object.keys(options)) if (!allowed.includes(key)) fail('unknown option: --' + key);
}
export function sha256File(file) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
export function isForbiddenLivePath(input) {
  const resolved = path.resolve(String(input));
  const lower = resolved.toLowerCase();
  const tempRoot = path.resolve(os.tmpdir()).toLowerCase();
  const live = [];
  for (const key of ['ENGRAM_DATA_ROOT', 'ENGRAM_DB_PATH', 'DSH_ENGRAM_DB_PATH']) if (typeof process.env[key] === 'string' && process.env[key].trim().length > 0) live.push(process.env[key].trim());
  live.push(path.join(os.homedir(), '.dsh', 'engram', 'engram.db'));
  live.push(path.join(os.homedir(), '.engram', 'engram.db'));
  for (const candidate of live) {
    const candidateResolved = path.resolve(candidate);
    if (lower === candidateResolved.toLowerCase()) return true;
    if (lower === tempRoot || lower.startsWith(tempRoot + path.sep)) continue;
    if (path.basename(lower) === 'engram.db' && path.dirname(candidateResolved).toLowerCase() === path.dirname(resolved).toLowerCase()) return true;
  }
  if (lower === tempRoot || lower.startsWith(tempRoot + path.sep)) return false;
  if (path.basename(lower) === 'engram.db') {
    const cwdTmp = path.resolve(process.cwd(), '_tmp').toLowerCase();
    if (!(lower === cwdTmp || lower.startsWith(cwdTmp + path.sep))) return true;
  }
  return false;
}
function guardCopyPath(input, label) {
  if (typeof input !== 'string' || input.length === 0) fail('--' + label + ' is required');
  const resolved = path.resolve(input);
  if (isForbiddenLivePath(resolved)) fail('refusing to open a live/default database path: ' + resolved);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) fail('database copy not found: ' + resolved);
  return resolved;
}

export function readNodes(snapshotPath) {
  if (isForbiddenLivePath(snapshotPath)) fail('refusing to open a live/default database path: ' + snapshotPath);
  let db;
  try { db = new DatabaseSync(snapshotPath, { readOnly: true }); }
  catch (error) { fail('cannot open snapshot read-only: ' + (error && error.message ? error.message : String(error))); }
  try {
    db.exec('PRAGMA query_only = ON');
    const rows = db.prepare("SELECT n.id AS id, n.state AS state, n.revision AS revision, r.data_json AS data_json FROM gam_nodes n LEFT JOIN gam_node_revisions r ON r.node_id = n.id AND r.revision = n.revision WHERE n.type_id = 'experience.lesson' ORDER BY n.id").all();
    return rows.map((row) => {
      let data = {};
      try { const parsed = JSON.parse(row.data_json ?? '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed; } catch { data = {}; }
      return { id: row.id, state: row.state, revision: row.revision, data };
    });
  } finally { try { db.close(); } catch {} }
}

export function snapshotFromNodes(nodes, { generatedAt = undefined } = {}) {
  const cluster = clusterExperienceStock(nodes.map((node) => ({ id: node.id, state: node.state, revision: node.revision, data: node.data })));
  const snapshot = buildStockSnapshot(nodes, cluster, generatedAt === undefined ? {} : { generatedAt });
  const plan = buildDispositionPlan(snapshot, cluster);
  const validation = validateDispositionLedger(plan, snapshot, cluster);
  if (!validation.valid) throw new Error('system rehearsal plan invalid: ' + validation.errors.join('; '));
  return { cluster, snapshot, plan, validation };
}

export function verifyReceipt(snapshot, plan, receipt, isolatedSnapshot = undefined) {
  const errors = [];
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) throw new Error('receipt must be a JSON object');
  if (receipt.version !== EXPERIENCE_E7_SIGNOFF_VERSION) errors.push('receipt version mismatch');
  if (receipt.actor !== EXPERIENCE_REHEARSAL_ACTOR) errors.push('receipt actor must be the rehearsal system actor');
  if (receipt.policyVersion !== EXPERIENCE_STOCK_POLICY_VERSION) errors.push('receipt policy version mismatch');
  if (receipt.formalSignoff !== false) errors.push('receipt formalSignoff must stay false');
  if (receipt.rehearsalOnly !== true) errors.push('receipt must be rehearsal-only');
  if (receipt.mutations !== 0) errors.push('receipt must report zero mutations');
  if (receipt.disclaimer !== EXPERIENCE_E7_ISOLATED_DISCLAIMER) errors.push('receipt disclaimer mismatch');
  if (receipt.snapshotDigest !== plan.snapshotDigest || snapshot.snapshotDigest !== plan.snapshotDigest) errors.push('receipt snapshotDigest mismatch');
  if (receipt.planDigest !== plan.planDigest) errors.push('receipt planDigest mismatch');
  if (receipt.receiptDigest !== applyReceiptDigest(receipt)) errors.push('receiptDigest mismatch (receipt was modified)');
  if (!receipt.counts || receipt.counts.total !== plan.counts.total || receipt.counts.keep !== plan.counts.keep) errors.push('receipt counts mismatch');
  const checks = receipt.checks;
  if (!checks || Object.values(checks).some((value) => value !== true)) errors.push('receipt readback checks are not all true');
  if (receipt.signoffStatus !== 'rehearsal-ready') errors.push('receipt is not rehearsal-ready');
  if (receipt.readback && receipt.readback.snapshotDigest !== plan.snapshotDigest) errors.push('receipt readback snapshot mismatch');
  if (receipt.readback && receipt.readback.isolatedDigest !== undefined && receipt.readback.isolatedDigest !== plan.snapshotDigest) errors.push('receipt readback isolated mismatch');
  if (isolatedSnapshot !== undefined) {
    const isolatedPlan = buildDispositionPlan(isolatedSnapshot);
    if (isolatedPlan.snapshotDigest !== plan.snapshotDigest) errors.push('isolated copy differs from bound snapshot');
  }
  if (errors.length > 0) throw new Error('receipt verification failed: ' + errors.join('; '));
  return Object.freeze({ ok: true, version: receipt.version, actor: receipt.actor, policyVersion: receipt.policyVersion, snapshotDigest: plan.snapshotDigest, planDigest: plan.planDigest, receiptDigest: receipt.receiptDigest, counts: plan.counts, mutations: 0, rehearsalOnly: true, formalSignoff: false, signoffStatus: receipt.signoffStatus, disclaimer: EXPERIENCE_E7_ISOLATED_DISCLAIMER });
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === undefined || command === '--help' || command === '-h') { process.stdout.write(USAGE + '\n'); return 0; }
  const options = parseArgs(rest);
  if (options.help === true) { process.stdout.write(USAGE + '\n'); return 0; }
  if (command === 'preview') {
    assertAllowedOptions(options, ['snapshot']);
    const copy = guardCopyPath(options.snapshot, 'snapshot');
    const before = sha256File(copy);
    const { snapshot, plan } = snapshotFromNodes(readNodes(copy));
    if (sha256File(copy) !== before) fail('snapshot changed during preview', 3);
    process.stdout.write(JSON.stringify({ ...plan, readOnly: true, sourceFileSha256: before, sourceUnchanged: true }) + '\n');
    return 0;
  }
  if (command === 'apply') {
    assertAllowedOptions(options, ['snapshot-copy', 'isolated-copy', 'confirm-isolated', 'report-out']);
    if (options['confirm-isolated'] !== true) fail('apply rehearsal requires explicit --confirm-isolated');
    const sourcePath = guardCopyPath(options['snapshot-copy'], 'snapshot-copy');
    const isolatedPath = guardCopyPath(options['isolated-copy'], 'isolated-copy');
    if (sourcePath === isolatedPath) fail('--snapshot-copy and --isolated-copy must be two explicit copies');
    const outPath = path.resolve(typeof options['report-out'] === 'string' && options['report-out'].length > 0 ? options['report-out'] : path.join('_tmp', 'reloc', 'm72c4-rehearsal-report.json'));
    if (outPath === sourcePath || outPath === isolatedPath || isForbiddenLivePath(outPath)) fail('report output must not overwrite a database or live path');
    const sourceBefore = sha256File(sourcePath); const isolatedBefore = sha256File(isolatedPath);
    const source = snapshotFromNodes(readNodes(sourcePath));
    const isolated = snapshotFromNodes(readNodes(isolatedPath));
    if (source.snapshot.snapshotDigest !== isolated.snapshot.snapshotDigest) fail('isolated copy snapshot differs from explicit snapshot copy');
    const plan = source.plan;
    const validation = validateDispositionLedger(plan, source.snapshot, source.cluster);
    if (!validation.valid) fail('plan validation failed: ' + validation.errors.join('; '));
    const sourceUnchanged = sha256File(sourcePath) === sourceBefore; const isolatedUnchanged = sha256File(isolatedPath) === isolatedBefore;
    const nodeSetUnchanged = source.snapshot.total === isolated.snapshot.total;
    const bodiesUnchanged = source.snapshot.rows.every((row, index) => isolated.snapshot.rows[index] && isolated.snapshot.rows[index].id === row.id && isolated.snapshot.rows[index].dataHash === row.dataHash);
    const candidatesPreserved = isolated.snapshot.rows.every((row) => row.state === 'candidate') && source.snapshot.rows.every((row) => row.state === 'candidate');
    const readback = { planValid: validation.valid, snapshotDigest: source.snapshot.snapshotDigest, isolatedDigest: isolated.snapshot.snapshotDigest, nodeSetUnchanged, bodiesUnchanged, candidatesPreserved, sourceUnchanged, isolatedUnchanged, mutations: 0, sourceFileSha256: sourceBefore, isolatedFileSha256: isolatedBefore, reportOut: outPath };
    const report = buildSignoffReport(plan, readback);
    const stored = { ...report, isolatedDigest: isolated.snapshot.snapshotDigest, sourceFileSha256: sourceBefore, isolatedFileSha256: isolatedBefore, reportOut: outPath };
    const finalReport = buildSignoffReport(plan, readback, { sourceFileSha256: sourceBefore, isolatedFileSha256: isolatedBefore, isolatedDigest: isolated.snapshot.snapshotDigest });
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(finalReport, null, 2) + '\n', 'utf8');
    process.stdout.write(JSON.stringify({ ok: true, mode: 'apply-rehearsal', rehearsalOnly: true, formalSignoff: false, mutations: 0, actor: finalReport.actor, policyVersion: finalReport.policyVersion, snapshotDigest: finalReport.snapshotDigest, planDigest: finalReport.planDigest, receiptDigest: finalReport.receiptDigest, counts: finalReport.counts, reportOut: outPath, disclaimer: finalReport.disclaimer }) + '\n');
    return 0;
  }
  if (command === 'verify' || command === 'replay') {
    assertAllowedOptions(options, ['snapshot-copy', 'receipt', 'isolated-copy']);
    const copy = guardCopyPath(options['snapshot-copy'], 'snapshot-copy');
    if (typeof options.receipt !== 'string' || options.receipt.length === 0) fail('--receipt is required');
    const receiptPath = path.resolve(options.receipt);
    if (!fs.existsSync(receiptPath) || !fs.statSync(receiptPath).isFile()) fail('receipt file not found: ' + receiptPath);
    const before = sha256File(copy);
    const source = snapshotFromNodes(readNodes(copy));
    let receipt; try { receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')); } catch { fail('receipt is not valid JSON', 1); }
    let isolatedSnapshot;
    if (typeof options['isolated-copy'] === 'string') {
      const isoPath = guardCopyPath(options['isolated-copy'], 'isolated-copy');
      const isoBefore = sha256File(isoPath);
      isolatedSnapshot = snapshotFromNodes(readNodes(isoPath)).snapshot;
      if (sha256File(isoPath) !== isoBefore) fail('isolated copy changed during verify', 1);
    }
    if (sha256File(copy) !== before) fail('snapshot changed during verify', 1);
    const result = verifyReceipt(source.snapshot, source.plan, receipt, isolatedSnapshot);
    process.stdout.write(JSON.stringify({ ...result, mode: command, readOnly: true, sourceUnchanged: true, replayedPlanDigest: command === 'replay' ? source.plan.planDigest : undefined }) + '\n');
    return 0;
  }
  fail('unknown command: ' + String(command));
}
export { main as runCli, EXPERIENCE_E7_ISOLATED_DISCLAIMER };
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => { process.stderr.write((error && error.message ? error.message : String(error)) + '\n'); process.exitCode = error && Number.isSafeInteger(error.exitCode) ? error.exitCode : 2; });
