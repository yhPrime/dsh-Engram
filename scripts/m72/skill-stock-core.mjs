// M7.2b3 stock skill disposition core: pure policy, hashes, ledger and mutation plan.
// No filesystem, database or runtime access here. Never approves or activates a skill.
import { createHash } from 'node:crypto';

export const STOCK_SKILL_SCHEMA = 'engram.m72-b3.skill-inventory.v1';
export const STOCK_DECISION_SCHEMA = 'engram.m72-b3.skill-decisions.v1';
export const STOCK_APPLY_SCHEMA = 'engram.m72-b3.skill-apply-report.v1';
export const STOCK_AUDIT_CHAIN_SCHEMA = 'engram.m72-b3.audit-chain.v1';
export const STOCK_DISPOSITIONS = Object.freeze(['retire', 'needs-rewrite', 'defer']);
export const LEGACY_DRAFT_COUNT = 20;
// Diagnostic line IDs (1-based, created_at ascending). These are audit clues only.
export const DIAGNOSTIC_PAIRS = Object.freeze([[11, 12], [16, 17], [18, 19]]);
// V2 stock disposition proposal, read-only sourceSuggestion for display only.
export const RETIRE_SUGGESTIONS = Object.freeze([2, 3, 4, 6, 7, 10, 12, 13, 14, 17, 18, 19, 20]);
export const NEEDS_REWRITE_SUGGESTIONS = Object.freeze([1, 5, 8, 9, 11, 15, 16]);
export const FORBIDDEN_DECISION_FIELDS = Object.freeze([
  'approve', 'approved', 'active', 'activate', 'confirmed', 'confirm', 'tier', 'weight', 'stability',
  'publish', 'review', 'reviewer', 'decision', 'force', 'auto', 'batch', 'acceptAll', 'accept-all',
  'sessionId', 'thisSession', 'this-session',
]);
export const DECISION_ALLOWED_FIELDS = Object.freeze([
  'seq', 'n', 'nodeId', 'revHash', 'contentHash', 'expectedRevision', 'action', 'reason', 'decidedBy',
  'decidedAt', 'sourceSuggestion', 'tags', 'revisesSeq',
]);
export const DECISION_META_ALLOWED_FIELDS = Object.freeze([
  'schema', 'inventorySha256', 'total', 'decisionsSha256', 'generatedAt', 'note',
]);
export const BATCH_DECIDER_TOKENS = Object.freeze([
  'auto', 'automatic', 'batch', 'all', '*', '--all', 'system', 'script', 'suggestion', 'suggest',
  'm72-auto', 'auto-batch', 'anyone', 'everyone',
]);

export class SkillStockError extends Error {
  constructor(message, exitCode = 5, code = 'SKILL_STOCK_ERROR', details = undefined) {
    super(message);
    this.name = 'SkillStockError';
    this.exitCode = exitCode;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

export function skillStockHash(value) {
  return createHash('sha256').update(JSON.stringify(canonicalize(value)), 'utf8').digest('hex');
}

export function canonicalTitle(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

export function sourceSuggestionFor(n) {
  if (RETIRE_SUGGESTIONS.includes(n)) return 'retire';
  if (NEEDS_REWRITE_SUGGESTIONS.includes(n)) return 'needs-rewrite';
  return null;
}

export function skillStockContentHash({ title, description, whenToUse, files, revHash }) {
  return skillStockHash({
    title: String(title ?? ''),
    description: String(description ?? ''),
    whenToUse: String(whenToUse ?? ''),
    files: Array.isArray(files) ? files.map((file) => ({ path: String(file.path ?? ''), sha256: String(file.sha256 ?? ''), size: Number(file.size ?? 0) })) : [],
    revHash: String(revHash ?? ''),
  });
}

export function assertInventoryIntegrity(inv) {
  const fail = (message) => { throw new SkillStockError('inventory invalid: ' + message, 3, 'SKILL_STOCK_INVENTORY_INVALID'); };
  if (!isObject(inv)) fail('must be an object');
  if (inv.schema !== STOCK_SKILL_SCHEMA) fail('schema mismatch (got ' + String(inv.schema) + ')');
  if (!Array.isArray(inv.rows) || inv.rows.length !== LEGACY_DRAFT_COUNT) fail('rows must contain exactly ' + LEGACY_DRAFT_COUNT + ' drafts');
  if (typeof inv.ledgerSha256 !== 'string' || inv.ledgerSha256.length !== 64) fail('ledgerSha256 required');
  for (let i = 0; i < inv.rows.length; i += 1) {
    const row = inv.rows[i];
    if (!isObject(row)) fail('row ' + (i + 1) + ' must be an object');
    if (row.n !== i + 1) fail('rows must be ordered n=1..' + LEGACY_DRAFT_COUNT);
    if (typeof row.nodeId !== 'string' || row.nodeId.length === 0) fail('row ' + row.n + ' nodeId required');
    if (typeof row.revHash !== 'string' || row.revHash.length === 0) fail('row ' + row.n + ' revHash required');
    if (!Number.isSafeInteger(row.revision) || row.revision < 1) fail('row ' + row.n + ' revision required');
    const expected = skillStockContentHash(row);
    if (row.contentHash !== expected) fail('row ' + row.n + ' contentHash does not match its content fields');
    if (row.sourceSuggestion !== sourceSuggestionFor(row.n)) fail('row ' + row.n + ' sourceSuggestion is not the read-only source suggestion');
  }
  if (skillStockHash(inv.rows) !== inv.ledgerSha256) fail('ledger hash mismatch');
  return true;
}

function badDecisionFields(d) {
  const errors = [];
  for (const key of Object.keys(d)) {
    if (FORBIDDEN_DECISION_FIELDS.includes(key)) errors.push('field is not allowed: ' + key);
    else if (!DECISION_ALLOWED_FIELDS.includes(key)) errors.push('field is not allowed: ' + key);
  }
  return errors;
}

// Returns an array of validation errors. action null/undefined means undecided (no-op).
export function validateSkillDecision(d, inv) {
  const errors = [];
  if (!isObject(d)) return ['decision must be object'];
  errors.push(...badDecisionFields(d));
  const row = inv && Array.isArray(inv.rows) ? inv.rows.find((r) => r.n === d.n) : undefined;
  const hasAction = d.action !== null && d.action !== undefined;
  if (!Number.isSafeInteger(d.seq) || d.seq < 1) errors.push('seq must be a positive integer');
  if (!Number.isSafeInteger(d.n) || d.n < 1 || d.n > LEGACY_DRAFT_COUNT) errors.push('n out of range');
  if (hasAction && !STOCK_DISPOSITIONS.includes(d.action)) errors.push('action must be retire, needs-rewrite or defer');
  if (!row) {
    errors.push('n does not match inventory');
  } else {
    if (d.nodeId !== row.nodeId) errors.push('nodeId does not match inventory');
    if (d.revHash !== row.revHash) errors.push('revHash does not match inventory');
    if (d.contentHash !== row.contentHash) errors.push('contentHash does not match inventory');
    if (d.expectedRevision !== row.revision) errors.push('expectedRevision must equal inventory revision ' + row.revision);
    if (d.sourceSuggestion !== undefined && d.sourceSuggestion !== null && d.sourceSuggestion !== row.sourceSuggestion) {
      errors.push('sourceSuggestion is read-only and must match the inventory suggestion');
    }
  }
  if (hasAction && STOCK_DISPOSITIONS.includes(d.action)) {
    if (typeof d.reason !== 'string' || d.reason.trim().length === 0) errors.push('reason required');
    else if (d.reason.length > 512) errors.push('reason must be at most 512 characters');
    if (typeof d.decidedBy !== 'string' || d.decidedBy.trim().length === 0) errors.push('decidedBy required');
    else if (BATCH_DECIDER_TOKENS.includes(d.decidedBy.trim().toLowerCase())) errors.push('decidedBy cannot be an automated or batch value');
    if (typeof d.decidedAt !== 'string' || Number.isNaN(Date.parse(d.decidedAt))) errors.push('decidedAt must be an ISO date string');
    if (row && row.state !== 'draft' && (d.action === 'retire' || d.action === 'needs-rewrite')) {
      errors.push(d.action + ' cannot target a non-draft skill (state ' + row.state + ')');
    }
    if (d.action === 'needs-rewrite') {
      if (!Array.isArray(d.tags) || d.tags.length !== 1 || d.tags[0] !== 'needs-rewrite') errors.push("needs-rewrite tags must be exactly ['needs-rewrite']");
    } else if (d.tags !== undefined && d.tags !== null) {
      errors.push(d.action + ' does not accept tags');
    }
  } else {
    for (const field of ['reason', 'decidedBy', 'decidedAt']) {
      if (d[field] !== undefined && d[field] !== null) errors.push('undecided decision must not set ' + field);
    }
    if (d.tags !== undefined && d.tags !== null) errors.push('undecided decision must not set tags');
  }
  if (d.revisesSeq !== undefined && d.revisesSeq !== null && (!Number.isSafeInteger(d.revisesSeq) || d.revisesSeq < 1)) {
    errors.push('revisesSeq must be a positive integer');
  }
  return errors;
}

export function buildDecisionTemplate(inv) {
  assertInventoryIntegrity(inv);
  const meta = { schema: STOCK_DECISION_SCHEMA, inventorySha256: inv.ledgerSha256, total: inv.rows.length };
  const rows = inv.rows.map((row) => ({
    seq: row.n,
    n: row.n,
    nodeId: row.nodeId,
    revHash: row.revHash,
    contentHash: row.contentHash,
    expectedRevision: row.revision,
    action: null,
    reason: null,
    decidedBy: null,
    decidedAt: null,
    sourceSuggestion: row.sourceSuggestion,
  }));
  return [meta, ...rows];
}

export function decisionLedgerDigest(decisions) {
  return skillStockHash(Array.isArray(decisions) ? decisions : []);
}

export function validateDecisionMeta(meta, decisions, inv) {
  const errors = [];
  if (!isObject(meta)) return ['decision ledger meta must be an object'];
  for (const key of Object.keys(meta)) {
    if (FORBIDDEN_DECISION_FIELDS.includes(key)) errors.push('meta field is not allowed: ' + key);
    else if (!DECISION_META_ALLOWED_FIELDS.includes(key)) errors.push('meta field is not allowed: ' + key);
  }
  if (meta.schema !== STOCK_DECISION_SCHEMA) errors.push('decision ledger schema mismatch');
  if (!inv || meta.inventorySha256 !== inv.ledgerSha256) errors.push('inventorySha256 mismatch');
  if (meta.total !== LEGACY_DRAFT_COUNT) errors.push('decision ledger total must be ' + LEGACY_DRAFT_COUNT);
  if (meta.decisionsSha256 !== undefined) {
    if (typeof meta.decisionsSha256 !== 'string' || meta.decisionsSha256.length !== 64) errors.push('decisionsSha256 must be a sha256 hex digest');
    else if (meta.decisionsSha256 !== decisionLedgerDigest(decisions)) errors.push('decision ledger digest mismatch');
  }
  return errors;
}

// Validates a ledger (meta first, then append-only decision lines) against an inventory.
export function normalizeDecisionLedger(lines, inv) {
  assertInventoryIntegrity(inv);
  if (!Array.isArray(lines) || lines.length < 1) throw new Error('decision ledger must be a non-empty array');
  const [meta, ...decisions] = lines;
  const metaErrors = validateDecisionMeta(meta, decisions, inv);
  if (metaErrors.length > 0) throw new Error('decision ledger: ' + metaErrors.join('; '));
  const seenSeq = new Set();
  const bySeq = new Map();
  const latestByN = new Map();
  for (const d of decisions) {
    if (!isObject(d)) throw new Error('decision ledger line must be an object');
    if (!Number.isSafeInteger(d.seq) || d.seq < 1 || seenSeq.has(d.seq)) throw new Error('invalid/duplicate seq: ' + String(d.seq));
    const errors = validateSkillDecision(d, inv);
    if (errors.length > 0) throw new Error('decision ' + String(d.n) + ': ' + errors.join('; '));
    if (d.revisesSeq !== undefined && d.revisesSeq !== null) {
      if (!bySeq.has(d.revisesSeq)) throw new Error('revisesSeq must reference an earlier seq: ' + d.revisesSeq);
      if (bySeq.get(d.revisesSeq).n !== d.n) throw new Error('revisesSeq must reference an earlier decision for the same n');
    } else if (latestByN.has(d.n)) {
      throw new Error('duplicate decision for n=' + d.n + ' without revisesSeq');
    }
    seenSeq.add(d.seq);
    bySeq.set(d.seq, d);
    latestByN.set(d.n, d);
  }
  return { meta, decisions, latestByN, digest: decisionLedgerDigest(decisions) };
}

export function planStockDecisions(inv, lines) {
  assertInventoryIntegrity(inv);
  const ledger = normalizeDecisionLedger(lines, inv);
  const items = inv.rows.map((row) => {
    const d = ledger.latestByN.get(row.n);
    if (!d || d.action === null || d.action === undefined) {
      return { n: row.n, nodeId: row.nodeId, title: row.title, state: row.state, revHash: row.revHash, status: 'undecided', action: null, tags: null, decisionSeq: null };
    }
    const base = {
      n: row.n, nodeId: row.nodeId, title: row.title, state: row.state, revHash: row.revHash,
      action: d.action, decisionSeq: d.seq, sourceSuggestion: row.sourceSuggestion,
    };
    if (row.state !== 'draft') return { ...base, status: 'blocked', blockedReason: 'skill state is ' + row.state + ', not draft', tags: null };
    if (d.action === 'defer') return {
      ...base,
      status: 'deferred',
      tags: null,
      written: false,
      decision: { seq: d.seq, action: d.action, reason: d.reason, decidedBy: d.decidedBy, decidedAt: d.decidedAt, tags: null },
    };
    return {
      ...base,
      status: 'planned',
      tags: d.action === 'needs-rewrite' ? ['needs-rewrite'] : null,
      decision: { seq: d.seq, action: d.action, reason: d.reason, decidedBy: d.decidedBy, decidedAt: d.decidedAt, tags: d.tags ?? null },
    };
  });
  const count = (status) => items.filter((item) => item.status === status).length;
  return {
    total: items.length,
    undecided: count('undecided'),
    planned: count('planned'),
    deferred: count('deferred'),
    blocked: count('blocked'),
    decided: items.length - count('undecided'),
    digest: ledger.digest,
    items,
  };
}
