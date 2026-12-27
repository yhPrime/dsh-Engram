// M7.2a4 read-only inventory. Opens SQLite with readOnly:true and only SELECTs.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { STOCK_SCHEMA, stockContentHash, stockDerivedTier } from './rule-stock-core.mjs';
import { classifyMemoryOwners } from './rule-stock-owner.mjs';
export function sha256File(file) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function failure(message) { const e = new Error(message); e.code = 'STOCK_INVENTORY_MISMATCH'; return e; }
export function inventoryFromDatabase(dbPath, options = {}) {
  if (!path.isAbsolute(dbPath)) throw new Error('inventory db path must be absolute');
  const before = fs.statSync(dbPath); const shaBefore = sha256File(dbPath);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let rows = [];
  let memoryRows = [];
  let memoryQueryError = null;
  try {
    const sql = `SELECT n.id,n.schema_version,n.revision,n.state,n.created_at,n.updated_at,r.data_json,r.actor,r.reason FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision WHERE n.type_id='rule.directive' ORDER BY n.id`;
    rows = db.prepare(sql).all();
    try {
      const memorySql = `SELECT n.id,n.revision,r.data_json FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision WHERE n.type_id='memory.fact' AND n.state='active' ORDER BY n.id`;
      memoryRows = db.prepare(memorySql).all().map((row) => {
        const data = JSON.parse(row.data_json);
        return { id: row.id, revision: row.revision, title: typeof data.title === 'string' ? data.title : '', text: typeof data.text === 'string' ? data.text : '' };
      });
    } catch (error) { memoryQueryError = error && error.message ? String(error.message) : String(error); memoryRows = []; }
  } finally { db.close(); }
  const shaAfter = sha256File(dbPath); const after = fs.statSync(dbPath);
  if (shaBefore !== shaAfter || before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw failure('database changed during read-only inventory');
  const parsed = rows.map((row) => { let data; try { data = JSON.parse(row.data_json); } catch { throw failure('rule data_json invalid for ' + row.id); } return { ...row, data }; });
  const byState = {}; for (const r of parsed) byState[r.state] = (byState[r.state] ?? 0) + 1;
  const draft = parsed.filter((r) => r.state === 'draft');
  const classification = options.classification ?? null; const byHash = new Map();
  if (classification) for (const c of classification.rows ?? []) byHash.set(stockContentHash(c.title, c.text), c);
  const list = draft.map((r) => {
    const d = r.data ?? {}; const title = typeof d.title === 'string' ? d.title : ''; const text = typeof d.text === 'string' ? d.text : ''; const h = stockContentHash(title, text); const c = byHash.get(h) ?? null;
    return { n: c ? c.n : null, nodeId: r.id, title, text, class: c?.class ?? null, suggestion: c?.suggestion ?? null, note: c?.note ?? null, state: r.state, schemaVersion: r.schema_version, revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at, actor: r.actor ?? null, reason: r.reason ?? null, hasRecall: Object.hasOwn(d, 'recall'), hasProposedRecall: Object.hasOwn(d, 'proposedRecall'), missingRecall: !Object.hasOwn(d, 'recall'), tier: stockDerivedTier(d.recall), contentHash: h };
  });
  if (classification) {
    for (const row of list) if (row.n === null) throw failure('draft rule did not align to classification: ' + row.nodeId);
    const nums = list.map((r) => r.n).sort((a,b)=>a-b); const expected = Array.from({ length: list.length }, (_, i) => i + 1);
    if (nums.length !== 29 || nums.some((n, i) => n !== expected[i])) throw failure('inventory must align exactly once to n=1..29');
    list.sort((a,b) => a.n - b.n);
  }
  const counts = { ruleTotal: parsed.length, byState, draftCount: draft.length, schemaVersion1: draft.filter((r) => r.schema_version === 1).length, schemaVersion2: draft.filter((r) => r.schema_version === 2).length, recallPresent: draft.filter((r) => r.data && Object.hasOwn(r.data, 'recall')).length, recallMissing: draft.filter((r) => !r.data || !Object.hasOwn(r.data, 'recall')).length, proposedRecallPresent: draft.filter((r) => r.data && Object.hasOwn(r.data, 'proposedRecall')).length, classificationMatched: list.filter((r) => r.n !== null).length, classificationMissing: list.filter((r) => r.n === null).length };
  const memoryOwner = memoryQueryError === null
    ? classifyMemoryOwners(list, memoryRows, { now: options.now ?? Date.now })
    : { policyVersion: 'm72-a4b-memory-owner-v1', source: 'live-readonly-query', readOnly: true, available: false, reason: 'memory-query-failed', error: memoryQueryError, capturedAt: new Date().toISOString(), activeMemoryTotal: null, rules: {}, overlaps: [] };
  const preflight = options.preflight && typeof options.preflight === 'object'
    ? { ...options.preflight, readOnly: true, source: 'live-readonly-query', activeMemoryTotal: memoryOwner.activeMemoryTotal, memoryOwner, overlaps: memoryOwner.overlaps.map((item) => ({ ruleNo: item.ruleNo, status: item.status, candidates: item.candidateMemoryIds, expected: item.reason })) }
    : { readOnly: true, source: 'live-readonly-query', activeMemoryTotal: memoryOwner.activeMemoryTotal, memoryOwner, overlaps: memoryOwner.overlaps.map((item) => ({ ruleNo: item.ruleNo, status: item.status, candidates: item.candidateMemoryIds, expected: item.reason })) };
  return { schema: STOCK_SCHEMA, capturedAt: new Date().toISOString(), source: { database: dbPath, readOnly: true, sha256Before: shaBefore, sha256After: shaAfter, mainDbUnchanged: shaBefore === shaAfter, sizeBefore: before.size, sizeAfter: after.size, mtimeMsBefore: before.mtimeMs, mtimeMsAfter: after.mtimeMs }, counts, rows: list, preflight };
}
export function readInventoryFile(file) { const x = JSON.parse(fs.readFileSync(file, 'utf8')); if (x.schema !== STOCK_SCHEMA) throw failure('inventory schema mismatch'); if (!Array.isArray(x.rows) || x.rows.length !== 29) throw failure('inventory must contain exactly 29 rows'); return x; }
export const DEFAULT_CLASSIFICATION = new URL('../../_tmp/reloc/m72-diag/m72-classification.json', import.meta.url);
