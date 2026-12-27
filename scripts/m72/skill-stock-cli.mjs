#!/usr/bin/env node
// M7.2b3 manual stock skill CLI: read-only inventory, dry-run plan, clone-only apply.
// There is no --all/--accept-suggestions path and no approve/activate path.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { STOCK_SKILL_SCHEMA, STOCK_DECISION_SCHEMA, SkillStockError, planStockDecisions } from './skill-stock-core.mjs';
import { readInventoryFile, inventoryFromDatabase } from './skill-stock-inventory.mjs';
import { readDecisionText } from './skill-stock-decisions.mjs';
import {
  applyStockDecisions, LIVE_DB, WORK_ROOT, guardApplySource, guardWorkDirectory, guardReportOut, assertIsolatedPaths,
} from './skill-stock-apply.mjs';

export { STOCK_SKILL_SCHEMA, STOCK_DECISION_SCHEMA, guardApplySource, guardWorkDirectory, guardReportOut, assertIsolatedPaths };
const FORBIDDEN_FLAGS = Object.freeze([
  '--all', '--yes', '--accept-suggestions', '--accept-all', '--activate', '--approve', '--confirm', '--auto',
  '--publish', '--force', '--batch', '--system', '--reviewer', '--decision',
]);

function usageError(message) {
  return new SkillStockError(message, 2, 'SKILL_STOCK_USAGE');
}

function samePath(a, b) {
  const x = path.resolve(a), y = path.resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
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

export function assertNoBatchFlags(args) {
  if (!Array.isArray(args)) throw usageError('arguments must be an array');
  for (const arg of args) {
    const name = String(arg).split('=')[0];
    if (FORBIDDEN_FLAGS.includes(name)) throw usageError('batch/automatic/approval flags are forbidden: ' + name);
  }
}

export function guardInventoryPath(db) {
  if (typeof db !== 'string' || db.length === 0) throw usageError('inventory requires --db');
  const p = path.resolve(db);
  const realLive = (() => { try { return fs.realpathSync.native(LIVE_DB); } catch { return path.resolve(LIVE_DB); } })();
  if (samePath(p, LIVE_DB) || samePath(canonicalForNewPath(p), realLive)) {
    throw new SkillStockError('inventory requires an explicit non-live database path', 4, 'SKILL_STOCK_GUARD');
  }
  if (!fs.existsSync(p)) throw usageError('database not found: ' + p);
  if (!fs.statSync(p).isFile()) throw usageError('database path is not a file: ' + p);
  return p;
}

function readTextMaybeGzip(file) {
  const buffer = fs.readFileSync(file);
  const decoded = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b ? gunzipSync(buffer) : buffer;
  return decoded.toString('utf8');
}

function readJsonFile(file, label) {
  try {
    return JSON.parse(readTextMaybeGzip(file));
  } catch (error) {
    throw new SkillStockError(label + ' file invalid: ' + error.message, 3, 'SKILL_STOCK_INPUT_INVALID');
  }
}

function readDecisionLedgerFile(file, inv) {
  let text;
  try {
    text = readTextMaybeGzip(file);
  } catch (error) {
    throw new SkillStockError('decision file invalid: ' + error.message, 3, 'SKILL_STOCK_INPUT_INVALID');
  }
  return readDecisionText(text, inv);
}

function writeOutputFile(file, content) {
  const target = path.resolve(file);
  if (samePath(target, LIVE_DB)) throw new SkillStockError('output must not be the live database', 4, 'SKILL_STOCK_GUARD');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (target.toLowerCase().endsWith('.gz')) fs.writeFileSync(target, gzipSync(Buffer.from(content, 'utf8')));
  else fs.writeFileSync(target, content, 'utf8');
  return target;
}

function parseOptions(rest, allowed) {
  const opt = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (typeof token !== 'string' || !token.startsWith('--')) throw usageError('unexpected argument: ' + String(token));
    const key = token.slice(2);
    if (!allowed.includes(key)) throw usageError('unknown option: --' + key);
    if (Object.prototype.hasOwnProperty.call(opt, key)) throw usageError('duplicate option: --' + key);
    const next = rest[i + 1];
    if (next !== undefined && !String(next).startsWith('--')) {
      opt[key] = next;
      i += 1;
    } else {
      opt[key] = true;
    }
  }
  return opt;
}

function summarizePlan(plan) {
  return {
    total: plan.total,
    undecided: plan.undecided,
    planned: plan.planned,
    deferred: plan.deferred,
    blocked: plan.blocked,
    decided: plan.decided,
    digest: plan.digest,
    items: plan.items.map((item) => ({ n: item.n, status: item.status, action: item.action ?? null })),
  };
}

export async function runCli(argv, io = {}) {
  const stdout = io.stdout ?? ((text) => process.stdout.write(text));
  const stderr = io.stderr ?? ((text) => process.stderr.write(text));
  try {
    if (!Array.isArray(argv)) throw usageError('arguments must be an array');
    assertNoBatchFlags(argv);
    const [command, ...rest] = argv;
    if (command === 'inventory') {
      const opt = parseOptions(rest, ['db', 'out', 'diagnostic']);
      if (!opt.db || !opt.out || opt.db === true || opt.out === true) throw usageError('inventory requires --db and --out');
      const db = guardInventoryPath(String(opt.db));
      let diagnostic = null;
      if (opt.diagnostic !== undefined && opt.diagnostic !== true) {
        diagnostic = readJsonFile(path.resolve(String(opt.diagnostic)), 'diagnostic');
      }
      const inv = inventoryFromDatabase(db, { diagnostic });
      const out = writeOutputFile(String(opt.out), JSON.stringify(inv, null, 2) + '\n');
      stdout(JSON.stringify({ command: 'inventory', ok: true, readOnly: true, counts: inv.counts, out }) + '\n');
      return 0;
    }
    if (command === 'plan') {
      const opt = parseOptions(rest, ['inventory', 'decisions', 'out']);
      if (!opt.inventory || opt.inventory === true || !opt.decisions || opt.decisions === true) {
        throw usageError('plan requires --inventory and --decisions');
      }
      const inv = readInventoryFile(path.resolve(String(opt.inventory)));
      const ledger = readDecisionLedgerFile(path.resolve(String(opt.decisions)), inv);
      const plan = planStockDecisions(inv, [ledger.meta, ...ledger.decisions]);
      const summary = summarizePlan(plan);
      if (opt.out !== undefined && opt.out !== true) writeOutputFile(String(opt.out), JSON.stringify(summary, null, 2) + '\n');
      stdout(JSON.stringify({ command: 'plan', dryRun: true, ...summary, items: undefined }) + '\n');
      return 0;
    }
    if (command === 'apply') {
      const opt = parseOptions(rest, ['source', 'clone', 'work', 'decisions', 'inventory', 'apply', 'report-out', 'diagnostic']);
      if (!opt.source || opt.source === true || !opt.clone || opt.clone === true || !opt.work || opt.work === true || !opt.decisions || opt.decisions === true) {
        throw usageError('apply requires --source --clone --work --decisions');
      }
      const source = guardApplySource(String(opt.source));
      const work = guardWorkDirectory(String(opt.work));
      if (typeof opt.clone !== 'string' || !path.isAbsolute(opt.clone)) throw usageError('--clone must be an absolute path under --work');
      if (typeof opt.decisions !== 'string') throw usageError('--decisions must be a file path');
      const clone = path.resolve(opt.clone);
      const reportOut = guardReportOut(opt['report-out'], work);
      assertIsolatedPaths(source, clone, work, { allowExistingClone: true });
      const inventory = (opt.inventory !== undefined && opt.inventory !== true)
        ? readInventoryFile(path.resolve(String(opt.inventory)))
        : inventoryFromDatabase(source, { diagnostic: (opt.diagnostic !== undefined && opt.diagnostic !== true) ? readJsonFile(path.resolve(String(opt.diagnostic)), 'diagnostic') : null });
      const ledger = readDecisionLedgerFile(path.resolve(opt.decisions), inventory);
      const lines = [ledger.meta, ...ledger.decisions];
      if (opt.apply !== true) {
        const plan = planStockDecisions(inventory, lines);
        stdout(JSON.stringify({ command: 'apply', dryRun: true, workDir: work, source, clone, plan: summarizePlan(plan) }) + '\n');
        return 0;
      }
      const result = await applyStockDecisions({
        sourceDb: source, cloneDb: clone, inventory, decisions: lines, apply: true, workDir: work, reportOut,
      });
      stdout(JSON.stringify({
        command: 'apply',
        applied: true,
        dryRun: false,
        workDir: work,
        clone,
        receipts: result.receipts.length,
        sourceUnchanged: result.sourceUnchanged,
        autoActivated: 0,
        summary: { total: result.plan.total, undecided: result.plan.undecided, planned: result.plan.planned, deferred: result.plan.deferred, activeBefore: result.activeBeforeAfter.before, activeAfter: result.activeBeforeAfter.after },
      }) + '\n');
      return 0;
    }
    throw usageError('unknown command: ' + String(command));
  } catch (error) {
    const code = Number.isInteger(error?.exitCode) ? error.exitCode : 5;
    stderr((error?.code ? error.code + ': ' : '') + (error?.message ?? String(error)) + '\n');
    return code;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runCli(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
