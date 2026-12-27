// M7.2a4 stock-rule disposition core: pure validators and read-only derivations. No I/O.
import { createHash } from 'node:crypto';
import { RULE_RECALL_POSITIONS, deriveRuleRecallTier } from 'engram-contracts';
import { memoryOwnerState } from './rule-stock-owner.mjs';
export const STOCK_SCHEMA = 'engram.m72-a4.stock-inventory.v1';
export const DECISION_SCHEMA = 'engram.m72-a4.decisions.v1';
export const STOCK_ACTIONS = Object.freeze(['approve', 'retire', 'defer']);
export const STOCK_DECISION_KEYS = new Set(['seq','n','nodeId','contentHash','expectedRevision','action','reason','decidedBy','decidedAt','recall','memoryOwnerResolution','revisesSeq','sourceSuggestion']);
export const MEMORY_BLOCKED_NUMBERS = Object.freeze([1, 3, 7]);
const HEX = /^[0-9a-f]{64}$/u;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonblank = (v) => typeof v === 'string' && v.trim().length > 0;
export function stockContentHash(title, text) { return createHash('sha256').update(String(title) + '\n' + String(text), 'utf8').digest('hex'); }
export function validateRecallInput(recall) {
  if (!isObj(recall)) return 'recall must be an object';
  for (const k of Object.keys(recall)) if (k !== 'positions' && k !== 'text') return 'recall.' + k + ' is not an allowed user field';
  if (!Array.isArray(recall.positions) || recall.positions.length < 1 || recall.positions.length > 4) return 'recall.positions must have 1..4 positions';
  if (new Set(recall.positions).size !== recall.positions.length) return 'recall.positions must not repeat';
  for (const p of recall.positions) if (!RULE_RECALL_POSITIONS.includes(p)) return 'unknown recall position: ' + String(p);
  if (!nonblank(recall.text)) return 'recall.text must be non-blank';
  if ([...recall.text].length > 800) return 'recall.text exceeds 800 code points';
  return null;
}
export function stockDerivedTier(recall) { return recall && Array.isArray(recall.positions) ? deriveRuleRecallTier(recall.positions) : null; }
export function approvalBlockedReasons(n, inventory) {
  const reasons = [];
  if (MEMORY_BLOCKED_NUMBERS.includes(Number(n))) {
    const owner = memoryOwnerState(n, inventory);
    if (owner === null) {
      reasons.push('memory-owner-unresolved');
      reasons.push('memory-owner-verification-unavailable');
    } else if (owner.status === 'unique') {
      reasons.push('memory-owner-unique');
    } else if (owner.status === 'not-unique') {
      reasons.push('memory-owner-unresolved');
      reasons.push('memory-owner-not-unique');
    } else {
      reasons.push('memory-owner-unresolved');
      reasons.push('memory-owner-not-found');
    }
  }
  const row = inventory?.rows?.find((r) => r.n === Number(n));
  if (row && row.missingRecall) reasons.push('legacy-no-recall');
  return reasons;
}
export function validateDecision(entry, inventory) {
  const errors = [];
  if (!isObj(entry)) return ['decision must be an object'];
  for (const k of Object.keys(entry)) if (!STOCK_DECISION_KEYS.has(k)) errors.push('field is not allowed: ' + k);
  const row = inventory?.rows?.find((r) => r.n === entry.n);
  if (!row) errors.push('unknown stock n');
  if (row) { if (entry.nodeId !== row.nodeId) errors.push('nodeId does not match inventory'); if (entry.contentHash !== row.contentHash) errors.push('contentHash does not match inventory'); }
  if (!STOCK_ACTIONS.includes(entry.action)) errors.push('action must be approve, retire or defer');
  if (!nonblank(entry.reason)) errors.push('reason is required');
  if (!nonblank(entry.decidedBy)) errors.push('decidedBy is required');
  if (typeof entry.decidedAt !== 'string' || Number.isNaN(Date.parse(entry.decidedAt))) errors.push('decidedAt must be an ISO time');
  if (entry.action === 'approve') {
    const issue = validateRecallInput(entry.recall); if (issue) errors.push(issue);
    if (!Number.isSafeInteger(entry.expectedRevision) || entry.expectedRevision < 1) errors.push('expectedRevision is required');
    if (entry.memoryOwnerResolution !== undefined && entry.memoryOwnerResolution !== null && !nonblank(entry.memoryOwnerResolution)) errors.push('memoryOwnerResolution must be a receipt id or null');
  }
  if (entry.action === 'retire' && entry.recall !== undefined) errors.push('retire does not accept recall');
  if (entry.action === 'defer' && entry.recall !== undefined) errors.push('defer does not accept recall');
  return errors;
}
export function latestDecisions(decisions) {
  const meta = decisions[0] || {};
  if (meta.schema !== DECISION_SCHEMA) throw new Error('decision ledger schema mismatch');
  const byN = new Map(); const seqs = new Set();
  for (let i = 1; i < decisions.length; i += 1) {
    const e = decisions[i]; if (!isObj(e)) throw new Error('decision row must be object');
    if (!Number.isSafeInteger(e.seq) || e.seq < 1 || seqs.has(e.seq)) throw new Error('duplicate or invalid decision seq'); seqs.add(e.seq);
    if (!Number.isSafeInteger(e.n) || e.n < 1 || e.n > 29) throw new Error('decision n out of range');
    if (e.revisesSeq !== null && e.revisesSeq !== undefined) { if (!seqs.has(e.revisesSeq)) throw new Error('revisesSeq must reference an earlier seq'); }
    else if (byN.has(e.n)) throw new Error('duplicate decision for n without revisesSeq');
    byN.set(e.n, e);
  }
  return byN;
}
export function planStockDecisions(inventory, decisions) {
  if (!inventory || inventory.schema !== STOCK_SCHEMA) throw new Error('inventory schema mismatch');
  const meta = decisions[0] || {}; if (meta.inventorySha256 && meta.inventorySha256 !== inventory.ledgerSha256) throw new Error('decision ledger inventorySha256 mismatch');
  const byN = latestDecisions(decisions); const items = [];
  for (const row of inventory.rows) {
    const d = byN.get(row.n); if (!d) { items.push({ n: row.n, action: null, status: 'undecided' }); continue; }
    const errors = validateDecision(d, inventory); if (errors.length) throw new Error('decision '+row.n+': '+errors.join('; '));
    const tier = d.action === 'approve' ? stockDerivedTier(d.recall) : null;
    const reasons = approvalBlockedReasons(row.n, inventory);
    const isMemoryBlocked = MEMORY_BLOCKED_NUMBERS.includes(Number(row.n));
    const owner = memoryOwnerState(row.n, inventory);
    const failSafe = reasons.includes('memory-owner-verification-unavailable');
    let blockedReason = null;
    if (isMemoryBlocked) {
      if (owner === null) {
        if (d.action !== 'defer') blockedReason = 'memory-owner-verification-unavailable';
      } else if (d.action === 'approve') {
        if (owner.status !== 'unique') blockedReason = owner.status === 'not-unique' ? 'memory-owner-not-unique' : 'memory-owner-not-found';
        else if (typeof d.memoryOwnerResolution !== 'string' || d.memoryOwnerResolution.trim().length === 0 || d.memoryOwnerResolution !== owner.owners[0].id) blockedReason = 'memory-owner-resolution-mismatch';
      }
    }
    const blocked = blockedReason !== null;
    items.push({ n: row.n, seq: d.seq, action: d.action, status: blocked ? 'blocked' : d.action === 'defer' ? 'deferred' : 'planned', tier, approvalBlockedReasons: reasons, ...(blocked ? { blocked: true, blockedReason } : {}) });
  }
  return { total: items.length, decided: items.filter((x) => x.action).length, undecided: items.filter((x) => !x.action).length, blocked: items.filter((x) => x.blocked).length, approve: items.filter((x) => x.action === 'approve').length, retire: items.filter((x) => x.action === 'retire').length, defer: items.filter((x) => x.action === 'defer').length, items };
}
