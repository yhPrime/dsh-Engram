// M7.2a4b persistent apply journal, append-only audit chain and rollback helpers.
// File-only module (node:fs/path/crypto); no database access, no runtime, no LLM, no activation.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const JOURNAL_SCHEMA = 'engram.m72-a4b.journal.v1';
export const STATE_SCHEMA = 'engram.m72-a4b.apply-state.v1';
export const AUDIT_SCHEMA = 'engram.m72-a4.audit-chain.v2';
export const AUDIT_LEDGER_SCHEMA = 'engram.m72-a4b.audit-event.v1';
export const ZERO_HASH = '0'.repeat(64);
export const STATE_FILE = 'apply-state.json';
export const RECEIPTS_FILE = 'receipts.jsonl';
export const AUDIT_FILE = 'audit-ledger.jsonl';
export const CHAIN_FILE = 'audit-chain.json';

function codeError(message, code) { const error = new Error(message); error.code = code; return error; }
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}
export function sha256Text(value) { return createHash('sha256').update(String(value), 'utf8').digest('hex'); }
export function sha256Json(value) { return sha256Text(canonicalJson(value)); }
export function fileSha256(file) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
export function decisionDigest(decisions) { return sha256Json(decisions); }
export function inventoryDigest(inventory) { return typeof inventory?.ledgerSha256 === 'string' ? inventory.ledgerSha256 : sha256Json(inventory); }
function atomicWrite(file, content) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}
function appendLineSync(file, line) {
  const fd = fs.openSync(file, 'a');
  try { fs.writeSync(fd, line + '\n', null, 'utf8'); try { fs.fsyncSync(fd); } catch {} } finally { fs.closeSync(fd); }
}
export function journalPaths(workDir) {
  const wr = path.resolve(workDir);
  return Object.freeze({ workDir: wr, state: path.join(wr, STATE_FILE), receipts: path.join(wr, RECEIPTS_FILE), audit: path.join(wr, AUDIT_FILE), chain: path.join(wr, CHAIN_FILE) });
}

export function chainReceipts(receipts, startPrev = ZERO_HASH) {
  let prev = startPrev;
  return receipts.map((receipt) => {
    const base = { ...receipt }; delete base.prevReceiptHash; delete base.receiptHash;
    const hash = createHash('sha256').update(JSON.stringify({ prevReceiptHash: prev, receipt: base }), 'utf8').digest('hex');
    const out = { ...base, prevReceiptHash: prev, receiptHash: hash };
    prev = hash; return out;
  });
}
export function verifyReceiptLines(lines) {
  const receipts = []; let prev = ZERO_HASH;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    let receipt; try { receipt = JSON.parse(line); } catch { throw codeError('receipts.jsonl contains a partial or invalid line', 'STOCK_AUDIT_CORRUPT'); }
    if (!receipt || typeof receipt !== 'object') throw codeError('receipt line is not an object', 'STOCK_AUDIT_CORRUPT');
    const base = { ...receipt }; delete base.prevReceiptHash; delete base.receiptHash;
    const expected = createHash('sha256').update(JSON.stringify({ prevReceiptHash: prev, receipt: base }), 'utf8').digest('hex');
    if (receipt.prevReceiptHash !== prev || receipt.receiptHash !== expected) throw codeError('receipt hash chain broken', 'STOCK_AUDIT_CORRUPT');
    receipts.push(receipt); prev = receipt.receiptHash;
  }
  return { receipts, finalReceiptHash: receipts.length ? prev : null };
}
function readLines(file) {
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, 'utf8');
  if (raw.length === 0) return [];
  if (!raw.endsWith('\n')) throw codeError('append-only ledger has a partial trailing line: ' + path.basename(file), 'STOCK_AUDIT_CORRUPT');
  return raw.slice(0, -1).split('\n');
}
export function auditEntryHash(entry, prevEntryHash) {
  const base = { ...entry }; delete base.prevEntryHash; delete base.entryHash;
  return sha256Json({ ...base, prevEntryHash });
}
export function readAuditEntries(workDir) {
  const files = journalPaths(workDir); const lines = readLines(files.audit); const entries = []; let prev = ZERO_HASH;
  for (const line of lines) {
    let entry; try { entry = JSON.parse(line); } catch { throw codeError('audit ledger contains invalid line', 'STOCK_AUDIT_CORRUPT'); }
    if (!entry || entry.schema !== AUDIT_LEDGER_SCHEMA || !Number.isSafeInteger(entry.seq) || entry.seq < 1) throw codeError('audit event schema/seq invalid', 'STOCK_AUDIT_CORRUPT');
    if (entry.seq !== entries.length + 1 || entry.prevEntryHash !== prev) throw codeError('audit event chain broken at seq ' + entry.seq, 'STOCK_AUDIT_CORRUPT');
    if (entry.entryHash !== auditEntryHash(entry, prev)) throw codeError('audit event hash mismatch at seq ' + entry.seq, 'STOCK_AUDIT_CORRUPT');
    entries.push(entry); prev = entry.entryHash;
  }
  return entries;
}
export function readAuditChain(workDir) {
  const files = journalPaths(workDir); const entries = readAuditEntries(workDir); const receipts = verifyReceiptLines(readLines(files.receipts));
  let head = null;
  if (fs.existsSync(files.chain)) {
    try { head = JSON.parse(fs.readFileSync(files.chain, 'utf8')); } catch { throw codeError('audit-chain.json is unreadable', 'STOCK_AUDIT_CORRUPT'); }
    if (!head || typeof head !== 'object') throw codeError('audit-chain.json shape invalid', 'STOCK_AUDIT_CORRUPT');
    const entryCount = entries.length; const entryHead = entryCount ? entries[entryCount - 1].entryHash : null;
    if (head.schema === AUDIT_SCHEMA) {
      if (head.count !== receipts.receipts.length || (head.finalReceiptHash ?? null) !== receipts.finalReceiptHash) throw codeError('audit head receipt count/hash mismatch', 'STOCK_AUDIT_CORRUPT');
      if (head.entryCount !== entryCount || (head.finalEntryHash ?? null) !== entryHead) throw codeError('audit head event count/hash mismatch', 'STOCK_AUDIT_CORRUPT');
    } else if (head.count !== undefined) {
      if (head.count !== receipts.receipts.length || (head.finalReceiptHash ?? null) !== receipts.finalReceiptHash) throw codeError('legacy audit head mismatch', 'STOCK_AUDIT_CORRUPT');
    }
  } else if (receipts.receipts.length > 0 || entries.length > 0) throw codeError('audit-chain.json missing while ledgers are non-empty', 'STOCK_AUDIT_CORRUPT');
  return { entries, receipts: receipts.receipts, finalReceiptHash: receipts.finalReceiptHash, head };
}
function writeHead(workDir, entries, receipts, extra = {}) {
  const files = journalPaths(workDir);
  const runs = new Map();
  for (const entry of entries) {
    if (!entry.runId) continue;
    if (!runs.has(entry.runId)) runs.set(entry.runId, { runId: entry.runId, events: [] });
    runs.get(entry.runId).events.push(entry.event);
  }
  const head = {
    schema: AUDIT_SCHEMA, count: receipts.receipts.length, finalReceiptHash: receipts.finalReceiptHash,
    entryCount: entries.length, finalEntryHash: entries.length ? entries[entries.length - 1].entryHash : null,
    runs: [...runs.values()].map((run) => ({ runId: run.runId, events: run.events, lastEvent: run.events[run.events.length - 1] ?? null })),
    ...extra,
  };
  atomicWrite(files.chain, JSON.stringify(head, null, 2) + '\n');
  return head;
}
export function appendAuditEvent(workDir, base, options = {}) {
  const files = journalPaths(workDir); fs.mkdirSync(files.workDir, { recursive: true });
  const current = readAuditChain(workDir);
  const entries = current.entries.slice(); const receipts = { receipts: current.receipts, finalReceiptHash: current.finalReceiptHash };
  if (!base || typeof base.runId !== 'string' || typeof base.event !== 'string') throw new TypeError('audit event needs runId and event');
  const prev = entries.length ? entries[entries.length - 1].entryHash : ZERO_HASH;
  const event = { schema: AUDIT_LEDGER_SCHEMA, seq: entries.length + 1, ...base, prevEntryHash: prev };
  event.entryHash = auditEntryHash(event, prev);
  appendLineSync(files.audit, JSON.stringify(event)); entries.push(event);
  writeHead(workDir, entries, receipts, options.headExtra ?? {});
  return event;
}
export function appendReceipts(workDir, receipts) {
  const files = journalPaths(workDir); fs.mkdirSync(files.workDir, { recursive: true });
  if (!Array.isArray(receipts)) throw new TypeError('appendReceipts needs an array');
  const current = readAuditChain(workDir);
  if (receipts.length === 0) return { added: [], head: current.head };
  const prev = current.receipts.length ? current.finalReceiptHash : ZERO_HASH;
  const chained = chainReceipts(receipts, prev);
  for (const receipt of chained) appendLineSync(files.receipts, JSON.stringify(receipt));
  const next = { receipts: [...current.receipts, ...chained], finalReceiptHash: chained[chained.length - 1].receiptHash };
  const head = writeHead(workDir, current.entries, next);
  return { added: chained, head };
}
export function loadApplyState(workDir) {
  const files = journalPaths(workDir);
  if (!fs.existsSync(files.state)) return { schema: STATE_SCHEMA, activeRunId: null, runs: {} };
  let state; try { state = JSON.parse(fs.readFileSync(files.state, 'utf8')); } catch { throw codeError('apply-state.json unreadable', 'STOCK_JOURNAL_CORRUPT'); }
  if (!state || state.schema !== STATE_SCHEMA || typeof state.runs !== 'object' || state.runs === null || Array.isArray(state.runs)) throw codeError('apply-state schema mismatch', 'STOCK_JOURNAL_CORRUPT');
  return state;
}
export function saveApplyState(workDir, state) {
  const files = journalPaths(workDir); fs.mkdirSync(files.workDir, { recursive: true });
  const target = { ...state, schema: STATE_SCHEMA, updatedAt: new Date().toISOString() };
  atomicWrite(files.state, JSON.stringify(target, null, 2) + '\n');
  return target;
}
export function saveRunState(workDir, runState) {
  const store = loadApplyState(workDir);
  const runs = { ...store.runs, [runState.runId]: runState };
  const saved = saveApplyState(workDir, { ...store, activeRunId: runState.runId, runs });
  return saved.runs[runState.runId];
}
export function backupClone(workDir, runId, cloneDb) {
  const wr = path.resolve(workDir); const backup = path.join(wr, 'backup-' + runId + '.db');
  if (fs.existsSync(backup)) throw codeError('backup already exists: ' + backup, 'STOCK_BACKUP_EXISTS');
  fs.mkdirSync(wr, { recursive: true });
  fs.copyFileSync(cloneDb, backup, fs.constants.COPYFILE_EXCL);
  const hash = fileSha256(backup); if (hash !== fileSha256(cloneDb)) throw codeError('backup hash differs from clone', 'STOCK_BACKUP_INVALID');
  return { backupPath: backup, backupHash: hash };
}
export function removeSqliteSidecars(dbPath) {
  for (const suffix of ['-wal', '-shm', '-journal']) { try { fs.rmSync(dbPath + suffix, { force: true }); } catch {} }
}
export function restoreBackup(cloneDb, backupPath, expectedHash) {
  if (!fs.existsSync(cloneDb) || !fs.existsSync(backupPath)) throw codeError('clone or backup missing for rollback', 'STOCK_BACKUP_MISSING');
  const backupHash = fileSha256(backupPath);
  if (fileSha256(backupPath) !== backupHash) throw codeError('backup changed', 'STOCK_BACKUP_INVALID');
  if (expectedHash && backupHash !== expectedHash) throw codeError('backup hash does not match journal', 'STOCK_BACKUP_INVALID');
  removeSqliteSidecars(cloneDb);
  fs.copyFileSync(backupPath, cloneDb);
  removeSqliteSidecars(cloneDb);
  if (fileSha256(cloneDb) !== backupHash) throw codeError('clone restore hash mismatch', 'STOCK_BACKUP_INVALID');
  return { cloneHashAfter: fileSha256(cloneDb), backupHash };
}
export function runAuditEvents(workDir, runId) { return readAuditEntries(workDir).filter((entry) => entry.runId === runId); }
export function verifyJournalState(workDir) { const chain = readAuditChain(workDir); const state = loadApplyState(workDir); return { ok: true, chain, state }; }
export function receiptHashOf(receipt) { return sha256Json(receipt); }
