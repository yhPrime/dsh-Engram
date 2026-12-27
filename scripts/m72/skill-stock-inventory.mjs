// M7.2b3 read-only stock skill inventory. This tool never writes to the audited database.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import {
  STOCK_SKILL_SCHEMA, LEGACY_DRAFT_COUNT, DIAGNOSTIC_PAIRS, SkillStockError, canonicalTitle,
  skillStockHash, skillStockContentHash, sourceSuggestionFor, assertInventoryIntegrity,
} from './skill-stock-core.mjs';

export function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function statSignature(file) {
  const stat = fs.statSync(file);
  return { sha256: sha256File(file), size: stat.size, mtimeMs: stat.mtimeMs };
}

function sameSignature(a, b) {
  return a.sha256 === b.sha256 && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

function optionalRows(db, sql) {
  try {
    return db.prepare(sql).all();
  } catch {
    return [];
  }
}

function optionalCount(db, sql) {
  try {
    return Number(db.prepare(sql).get()?.n ?? 0);
  } catch {
    return 0;
  }
}

function normalizeDiagnostic(diagnostic) {
  const list = Array.isArray(diagnostic) ? diagnostic : (diagnostic && Array.isArray(diagnostic.rows) ? diagnostic.rows : null);
  if (!list) return null;
  return list.map((entry) => ({
    n: entry.n ?? entry.i,
    id: entry.id ?? entry.nodeId,
    title: entry.title ?? entry.name,
    createdAt: entry.createdAt ?? entry.created_at ?? null,
    contentHash: entry.contentHash ?? null,
  }));
}

function alignDiagnostic(rows, diagnostic) {
  const expected = normalizeDiagnostic(diagnostic);
  if (expected === null) return;
  const fail = (message) => { throw new SkillStockError('inventory did not align with diagnostic: ' + message, 3, 'SKILL_STOCK_INVENTORY_ALIGN_FAILED'); };
  if (expected.length !== LEGACY_DRAFT_COUNT) fail('expected ' + LEGACY_DRAFT_COUNT + ' diagnostic entries, got ' + expected.length);
  const byN = new Map();
  for (const entry of expected) {
    if (!Number.isSafeInteger(entry.n) || entry.n < 1 || entry.n > LEGACY_DRAFT_COUNT) fail('diagnostic n out of range: ' + String(entry.n));
    if (byN.has(entry.n)) fail('duplicate diagnostic n=' + entry.n);
    byN.set(entry.n, entry);
  }
  for (const row of rows) {
    const entry = byN.get(row.n);
    if (!entry) fail('missing diagnostic n=' + row.n);
    if (entry.id !== row.nodeId) fail('id mismatch at n=' + row.n);
    if (entry.title !== undefined && entry.title !== null && entry.title !== row.title) fail('title mismatch at n=' + row.n);
    if (entry.createdAt !== null && entry.createdAt !== undefined && entry.createdAt !== row.createdAt) fail('createdAt mismatch at n=' + row.n);
    if (entry.contentHash !== null && entry.contentHash !== undefined && entry.contentHash !== row.contentHash) fail('contentHash mismatch at n=' + row.n);
  }
  if (byN.size !== rows.length) fail('diagnostic has extra entries');
}

export function buildInventory(rawRows, others = {}) {
  if (!Array.isArray(rawRows)) throw new Error('rawRows must be an array');
  if (rawRows.length !== LEGACY_DRAFT_COUNT) {
    throw new SkillStockError('draft count ' + rawRows.length + ' != ' + LEGACY_DRAFT_COUNT + ' expected stock skill drafts', 3, 'SKILL_STOCK_DRAFT_COUNT');
  }
  const sorted = [...rawRows].sort((a, b) => {
    const ta = String(a.createdAt ?? '');
    const tb = String(b.createdAt ?? '');
    if (ta !== tb) return ta < tb ? -1 : 1;
    const ia = String(a.nodeId ?? a.id ?? '');
    const ib = String(b.nodeId ?? b.id ?? '');
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  });
  const rows = sorted.map((raw, index) => {
    const n = index + 1;
    const nodeId = raw.nodeId ?? raw.id;
    const title = raw.title ?? raw.name;
    const description = raw.description ?? '';
    const whenToUse = raw.whenToUse ?? '';
    const files = Array.isArray(raw.files) ? raw.files.map((file) => ({ path: file.path, sha256: file.sha256, size: file.size })) : [];
    const revHash = raw.revHash ?? '';
    const familyIndex = DIAGNOSTIC_PAIRS.findIndex((pair) => pair.includes(n));
    const evidenceCount = Number(raw.evidenceCount ?? 0);
    const reviews = Number(raw.reviewCount ?? 0);
    const feedback = Number(raw.feedbackCount ?? 0);
    return {
      n,
      nodeId,
      title,
      name: title,
      description,
      whenToUse,
      state: raw.state ?? 'draft',
      schemaVersion: raw.schemaVersion ?? 1,
      revision: raw.revision,
      revHash,
      contentHash: skillStockContentHash({ title, description, whenToUse, files, revHash }),
      files,
      createdAt: raw.createdAt ?? null,
      updatedAt: raw.updatedAt ?? null,
      actor: raw.actor ?? null,
      reason: raw.reason ?? null,
      runId: raw.runId ?? null,
      tags: [...(raw.tags ?? [])],
      sourceSuggestion: sourceSuggestionFor(n),
      clusterId: familyIndex >= 0 ? 'P' + (familyIndex + 1) : null,
      evidence: {
        governanceEvidence: evidenceCount,
        supports: Number(raw.supports ?? 0),
        contradicts: Number(raw.contradicts ?? 0),
        context: Number(raw.context ?? 0),
        reviews,
        feedback,
        executions: 0,
        executionEvidence: 'none',
        status: 'needs-evidence',
        qualifiesForActive: false,
        canAutoActivate: false,
      },
    };
  });
  alignDiagnostic(rows, others.diagnostic ?? null);
  const groups = new Map();
  for (const row of rows) {
    const key = canonicalTitle(row.title);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row.n);
  }
  const exactDuplicateGroups = [...groups.values()].filter((ns) => ns.length > 1);
  const possibleFamilies = DIAGNOSTIC_PAIRS.map((pair, index) => ({
    familyId: 'P' + (index + 1),
    n: [...pair],
    basis: 'diagnostic-manual-review',
    autoMerged: false,
    action: 'manual-review-only',
  }));
  const stateCounts = others.stateCounts ?? {};
  const countRows = (state) => rows.filter((row) => row.state === state).length;
  const counts = {
    listed: rows.length,
    draft: Number(stateCounts.draft ?? countRows('draft')),
    active: Number(stateCounts.active ?? countRows('active')),
    deprecated: Number(stateCounts.deprecated ?? countRows('deprecated')),
    retired: Number(stateCounts.retired ?? countRows('retired')),
    reviews: Number(others.reviews ?? 0),
    feedback: Number(others.feedback ?? 0),
    governanceEvidence: rows.reduce((sum, row) => sum + row.evidence.governanceEvidence, 0),
    executions: 0,
    sleepItemsSkillCreated: Number(others.sleepItemsSkillCreated ?? 0),
    sleepItemsMatched: Number(others.sleepItemsMatched ?? 0),
  };
  const inv = {
    schema: STOCK_SKILL_SCHEMA,
    generatedAt: new Date().toISOString(),
    mode: 'read-only',
    counts,
    rows,
    ledgerSha256: skillStockHash(rows),
    normalized: {
      uniqueTitles: new Set(rows.map((row) => row.title)).size,
      uniqueNormalizedTitles: groups.size,
      exactDuplicateCount: exactDuplicateGroups.length,
      exactDuplicateGroups,
      note: 'normalization never mutates ledger titles or database state',
    },
    possibleFamilies,
    evidenceAudit: {
      reviews: counts.reviews,
      feedback: counts.feedback,
      governanceEvidence: counts.governanceEvidence,
      executions: 0,
      executionEvidence: 'none',
      status: 'needs-evidence',
      qualifiesForActive: false,
      canAutoActivate: false,
      note: 'no real execution receipts or human approvals exist for the legacy drafts; this never blocks a user retire/needs-rewrite decision and never auto-activates',
    },
    diagnosticAligned: (others.diagnostic ?? null) !== null,
  };
  return inv;
}

export function inventoryFromDatabase(dbPath, options = {}) {
  if (typeof dbPath !== 'string' || dbPath.length === 0) throw new SkillStockError('inventory needs an explicit database path', 2, 'SKILL_STOCK_USAGE');
  if (!fs.existsSync(dbPath)) throw new SkillStockError('database not found: ' + dbPath, 2, 'SKILL_STOCK_USAGE');
  if (!fs.statSync(dbPath).isFile()) throw new SkillStockError('database path is not a file: ' + dbPath, 2, 'SKILL_STOCK_USAGE');
  const before = statSignature(dbPath);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let draftRows = [];
  let stateCounts = {};
  let reviews = 0;
  let feedback = 0;
  let evidenceByNode = new Map();
  let reviewsByNode = new Map();
  let feedbackByNode = new Map();
  let sleepMap = new Map();
  let sleepCreated = 0;
  try {
    db.exec('BEGIN');
    draftRows = db.prepare(
      "SELECT n.id AS id, n.state AS state, n.schema_version AS schemaVersion, n.revision AS revision, n.created_at AS createdAt, n.updated_at AS updatedAt, r.data_json AS dataJson, r.actor AS actor, r.reason AS reason " +
      "FROM gam_nodes n LEFT JOIN gam_node_revisions r ON r.node_id = n.id AND r.revision = n.revision " +
      "WHERE n.type_id = 'skill.entry' AND n.state = 'draft'",
    ).all().map((x) => {
      let data;
      try { data = JSON.parse(x.dataJson ?? 'null'); } catch { throw new SkillStockError('skill row ' + x.id + ' has invalid data_json', 3, 'SKILL_STOCK_DATA_INVALID'); }
      if (!data || typeof data !== 'object' || typeof data.name !== 'string' || data.name.length === 0 || typeof data.revHash !== 'string' || data.revHash.length === 0) {
        throw new SkillStockError('skill row ' + x.id + ' is missing name/revHash', 3, 'SKILL_STOCK_DATA_INVALID');
      }
      return {
        id: x.id,
        title: data.name,
        description: data.description ?? '',
        whenToUse: data.whenToUse ?? '',
        files: Array.isArray(data.files) ? data.files : [],
        tags: Array.isArray(data.tags) ? data.tags : [],
        state: x.state,
        schemaVersion: x.schemaVersion ?? 1,
        revision: x.revision,
        revHash: data.revHash,
        createdAt: x.createdAt ?? null,
        updatedAt: x.updatedAt ?? null,
        actor: x.actor ?? null,
        reason: x.reason ?? null,
      };
    });
    for (const row of db.prepare("SELECT state, COUNT(*) AS n FROM gam_nodes WHERE type_id = 'skill.entry' GROUP BY state").all()) {
      stateCounts[row.state] = Number(row.n);
    }
    reviews = optionalCount(db, "SELECT COUNT(*) AS n FROM governance_reviews r JOIN gam_nodes n ON n.id = r.node_id WHERE n.type_id = 'skill.entry'");
    feedback = optionalCount(db, "SELECT COUNT(*) AS n FROM governance_feedback f JOIN gam_nodes n ON n.id = f.node_id WHERE n.type_id = 'skill.entry'");
    for (const row of optionalRows(db, "SELECT e.node_id AS node_id, e.stance AS stance, COUNT(*) AS n FROM governance_evidence e JOIN gam_nodes n ON n.id = e.node_id WHERE n.type_id = 'skill.entry' GROUP BY e.node_id, e.stance")) {
      const current = evidenceByNode.get(row.node_id) ?? { count: 0, supports: 0, contradicts: 0, context: 0 };
      current.count += Number(row.n);
      if (row.stance === 'supports') current.supports += Number(row.n);
      if (row.stance === 'contradicts') current.contradicts += Number(row.n);
      if (row.stance === 'context') current.context += Number(row.n);
      evidenceByNode.set(row.node_id, current);
    }
    for (const row of optionalRows(db, "SELECT r.node_id AS node_id, COUNT(*) AS n FROM governance_reviews r JOIN gam_nodes n ON n.id = r.node_id WHERE n.type_id = 'skill.entry' GROUP BY r.node_id")) {
      reviewsByNode.set(row.node_id, Number(row.n));
    }
    for (const row of optionalRows(db, "SELECT f.node_id AS node_id, COUNT(*) AS n FROM governance_feedback f JOIN gam_nodes n ON n.id = f.node_id WHERE n.type_id = 'skill.entry' GROUP BY f.node_id")) {
      feedbackByNode.set(row.node_id, Number(row.n));
    }
    const sleepRows = optionalRows(db, "SELECT node_id, batch_id FROM engram_sleep_items WHERE kind = 'skill' AND status = 'created'");
    sleepCreated = sleepRows.length;
    for (const row of sleepRows) if (row.node_id && !sleepMap.has(row.node_id)) sleepMap.set(row.node_id, row.batch_id ?? null);
  } finally {
    try { db.exec('ROLLBACK'); } catch {}
    db.close();
  }
  const after = statSignature(dbPath);
  if (!sameSignature(before, after)) {
    throw new SkillStockError('database changed during read-only inventory; refusing to emit apply evidence', 3, 'SKILL_STOCK_DB_CHANGED');
  }
  const rawRows = draftRows.map((row) => {
    const evidence = evidenceByNode.get(row.id);
    const sleepRun = sleepMap.get(row.id);
    return {
      ...row,
      runId: sleepRun ?? null,
      evidenceCount: evidence?.count ?? 0,
      supports: evidence?.supports ?? 0,
      contradicts: evidence?.contradicts ?? 0,
      context: evidence?.context ?? 0,
      reviewCount: reviewsByNode.get(row.id) ?? 0,
      feedbackCount: feedbackByNode.get(row.id) ?? 0,
    };
  });
  const matched = draftRows.filter((row) => sleepMap.has(row.id)).length;
  const inv = buildInventory(rawRows, {
    stateCounts,
    reviews,
    feedback,
    sleepItemsSkillCreated: sleepCreated,
    sleepItemsMatched: matched,
    diagnostic: options.diagnostic ?? null,
  });
  inv.source = {
    path: dbPath,
    readOnly: true,
    before,
    after,
    unchanged: sameSignature(before, after),
    hashUnchanged: before.sha256 === after.sha256,
    sizeUnchanged: before.size === after.size,
    mtimeUnchanged: before.mtimeMs === after.mtimeMs,
  };
  return inv;
}

function decodeBufferMaybeGzip(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) return gunzipSync(buffer);
  return buffer;
}

export function readInventoryFile(file) {
  let inv;
  try {
    const buffer = decodeBufferMaybeGzip(fs.readFileSync(file));
    inv = JSON.parse(buffer.toString('utf8'));
  } catch (error) {
    throw new SkillStockError('inventory file invalid: ' + error.message, 3, 'SKILL_STOCK_INVENTORY_INVALID');
  }
  assertInventoryIntegrity(inv);
  return inv;
}
