#!/usr/bin/env node
// M7.2c2 read-only experience stock cluster inspection CLI. Never opens the live DB by default.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { clusterExperienceStock, EXPERIENCE_STOCK_CLUSTER_VERSION } from '../packages/packs/experience/src/index.js';

const USAGE = 'usage: node scripts/m72c2-stock-cluster.mjs --snapshot <explicit-copy.db> [--out <file.json|file.md>] [--format json|md]';

function fail(message, code = 2) { process.stderr.write('m72c2-stock-cluster: ' + message + '\n'); process.exit(code); }
function parseArgs(argv) {
  const out = { snapshot: null, out: null, format: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') { process.stdout.write(USAGE + '\n'); process.exit(0); }
    if (arg === '--snapshot' || arg === '--out' || arg === '--format') {
      const value = argv[i + 1];
      if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) fail('missing value for ' + arg);
      i += 1;
      if (arg === '--snapshot') out.snapshot = value;
      else if (arg === '--out') out.out = value;
      else out.format = value;
      continue;
    }
    fail('unknown argument: ' + arg);
  }
  return out;
}

function isForbiddenLivePath(input) {
  const resolved = path.resolve(input);
  const lower = resolved.toLowerCase();
  const liveCandidates = [];
  for (const key of ['ENGRAM_DATA_ROOT', 'ENGRAM_DB_PATH', 'DSH_ENGRAM_DB_PATH']) {
    if (typeof process.env[key] === 'string' && process.env[key].trim().length > 0) liveCandidates.push(process.env[key].trim());
  }
  liveCandidates.push(path.join(os.homedir(), '.dsh', 'engram', 'engram.db'));
  liveCandidates.push(path.join(os.homedir(), '.engram', 'engram.db'));
  for (const candidate of liveCandidates) {
    const candidateResolved = path.resolve(candidate);
    if (lower === candidateResolved.toLowerCase()) return true;
    if (path.basename(lower) === 'engram.db' && path.dirname(candidateResolved) === path.dirname(resolved) && !resolved.toLowerCase().includes(path.sep + '_tmp' + path.sep) && !resolved.toLowerCase().includes(path.sep + 'tmp' + path.sep)) {
      // An authorized copy is expected under an explicit _tmp/snapshot directory.
      return true;
    }
  }
  return false;
}

function readNodes(snapshotPath) {
  const stat = fs.statSync(snapshotPath);
  if (!stat.isFile()) fail('snapshot must be a file: ' + snapshotPath);
  let db;
  try { db = new DatabaseSync(snapshotPath, { readOnly: true }); }
  catch (error) { fail('cannot open snapshot read-only: ' + (error && error.message ? error.message : String(error))); }
  try {
    db.exec('PRAGMA query_only = ON');
    const stateRows = db.prepare("SELECT state, COUNT(*) AS n FROM gam_nodes WHERE type_id = 'experience.lesson' GROUP BY state ORDER BY state").all();
    const rows = db.prepare("SELECT n.id AS id, n.state AS state, n.revision AS revision, r.data_json AS data_json FROM gam_nodes n LEFT JOIN gam_node_revisions r ON r.node_id = n.id AND r.revision = n.revision WHERE n.type_id = 'experience.lesson' ORDER BY n.id").all();
    const nodes = rows.map((row) => {
      let data = {};
      try { const parsed = JSON.parse(row.data_json ?? '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed; } catch { data = {}; }
      return { id: row.id, state: row.state, revision: row.revision, data };
    });
    return { nodes, stateRows };
  } finally { try { db.close(); } catch {} }
}

function renderMarkdown(report) {
  const lines = [];
  lines.push('# M7.2c2 experience stock read-only cluster report');
  lines.push('');
  lines.push('- version: ' + report.version);
  lines.push('- readOnly: ' + report.readOnly);
  lines.push('- total: ' + report.total);
  lines.push('- stateCounts: ' + JSON.stringify(report.stateCounts));
  lines.push('- familyCounts: ' + JSON.stringify(report.familyCounts) + ' (sum=' + report.familyTotal + ')');
  lines.push('- exactTitleClusters: ' + report.exactTitleClusters.length);
  lines.push('- nearDuplicateClusters: ' + report.nearDuplicateClusters.length);
  lines.push('- advice disposition: keep-candidate-readonly (no automatic promotion/disposal)');
  lines.push('');
  for (const cluster of report.nearDuplicateClusters) lines.push('- cluster ' + cluster.clusterId + ' ' + cluster.reason + ' [' + cluster.count + '] canonical=' + cluster.canonicalNodeId + ' nodes=' + cluster.nodeIds.join(','));
  lines.push('');
  for (const item of report.advice) lines.push('- ' + item.nodeId + ' [' + item.family + '] ' + item.suggestion + ' (' + item.disposition + ')');
  return lines.join('\n') + '\n';
}

const args = parseArgs(process.argv.slice(2));
if (args.snapshot === null) fail('--snapshot <explicit-copy.db> is required; refusing to open any default/live database');
if (args.format !== null && args.format !== 'json' && args.format !== 'md') fail('--format must be json or md');
if (isForbiddenLivePath(args.snapshot)) fail('refusing to open the known live database path: ' + path.resolve(args.snapshot));
const snapshotPath = path.resolve(args.snapshot);
const { nodes, stateRows } = readNodes(snapshotPath);
const cluster = clusterExperienceStock(nodes);
const report = {
  version: cluster.version, readOnly: true, queryOnly: true, snapshot: snapshotPath,
  generatedAt: new Date().toISOString(), stateCountsFromStore: stateRows.map((row) => ({ state: row.state, count: row.n })),
  ...cluster,
};
const format = args.format ?? (args.out && args.out.toLowerCase().endsWith('.md') ? 'md' : 'json');
const outPath = args.out ?? path.join('_tmp', 'reloc', 'm72c2-stock-cluster.' + format);
if (isForbiddenLivePath(outPath)) fail('refusing to write over a live database path');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
const body = format === 'md' ? renderMarkdown(report) : JSON.stringify(report, null, 2) + '\n';
fs.writeFileSync(outPath, body, 'utf8');
process.stdout.write(JSON.stringify({ ok: true, version: EXPERIENCE_STOCK_CLUSTER_VERSION, total: report.total, readOnly: true, out: outPath }) + '\n');
