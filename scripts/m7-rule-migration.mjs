#!/usr/bin/env node
// M7 S4 isolated migration: memory.fact data.kind='rule' -> rule-pack claim/review -> rule.directive,
// then retire the old memory household through its own lifecycle and rebuild the derived index.
// Only copies under _tmp/m7/impl/s4/work may be written. Dry-run is read-only. The real profile
// database is deliberately unreachable from this script.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createEngramRuntime } from '../packages/adapters/dsh-engram/src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..');
export const S4_ROOT = path.join(REPO_ROOT, '_tmp/m7/impl/s4');
export const WORK_ROOT = path.join(S4_ROOT, 'work');
export const MIGRATION_VERSION = 'm7-rule-migration-v1';
export const MIGRATION_ACTOR = 'm7-rule-migration';
export const MIGRATION_EVENT_KIND = 'm7.rule-migration.memory-rule';
export const MIGRATION_SOURCE_KIND = 'm7-rule-migration';
export const MIGRATION_EXTRACTOR_ID = 'm7-rule-migration-extractor';
export const MIGRATION_POLICY_VERSION = MIGRATION_VERSION;
export const MIGRATION_GOVERNANCE_KIND = 'm7.rule-migration';
export const RETIRE_REASON = 'migrated-to-rule-pack';
const MEMORY_TYPE_ID = 'memory.fact';
const RULE_TYPE_ID = 'rule.directive';
const MEMORY_SCHEMA_VERSION = 1;
const RULE_SCHEMA_VERSION = 1;
const NONTERMINAL = new Set(['active', 'candidate', 'contested', 'superseded', 'expired', 'rejected']);

function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function sha256Text(value) { return createHash('sha256').update(value, 'utf8').digest('hex'); }
function posixRelative(target) { return path.relative(REPO_ROOT, target).split(path.sep).join('/'); }
function canonical(value, seen = new Set()) {
  if (value === null) return 'null';
  if (value === undefined) return '"__undefined__"';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
  if (typeof value === 'bigint') return JSON.stringify(value.toString() + 'n');
  if (value instanceof Uint8Array) return JSON.stringify({ $blobBase64: Buffer.from(value).toString('base64') });
  if (typeof value !== 'object') return JSON.stringify(String(value));
  if (seen.has(value)) throw new Error('canonical value contains a cycle');
  seen.add(value);
  let text;
  if (Array.isArray(value)) text = '[' + value.map((item) => canonical(item, seen)).join(',') + ']';
  else text = '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key], seen)).join(',') + '}';
  seen.delete(value);
  return text;
}

function realInside(parent, candidate, { allowParent = false } = {}) {
  const parentReal = fs.realpathSync(parent);
  const resolved = path.resolve(candidate);
  const relative = path.relative(parentReal, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative) || (!allowParent && !relative)) {
    throw new Error('m7-rule-migration: path escapes its authorized root: ' + candidate);
  }
  if (fs.existsSync(resolved)) {
    const real = fs.realpathSync(resolved);
    const back = path.relative(parentReal, real);
    if (back.startsWith('..') || path.isAbsolute(back) || (!allowParent && !back)) {
      throw new Error('m7-rule-migration: symlink escapes its authorized root: ' + candidate);
    }
    return real;
  }
  return resolved;
}

function assertS4EvidencePath(raw) {
  if (typeof raw !== 'string' || raw.length === 0) throw new Error('evidence path is required');
  const abs = path.resolve(REPO_ROOT, raw);
  return realInside(S4_ROOT, abs);
}

function assertTarget(raw, mode) {
  if (typeof raw !== 'string' || raw.length === 0) throw new Error('--target is required');
  const abs = path.resolve(REPO_ROOT, raw);
  if (mode === 'run') {
    realInside(S4_ROOT, abs);
    const workReal = realInside(S4_ROOT, WORK_ROOT, { allowParent: true });
    const targetReal = realInside(workReal, abs);
    const dbPath = path.join(targetReal, 'engram.db');
    if (!fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) throw new Error('run target must contain a pre-copied engram.db: ' + raw);
    return { dir: targetReal, dbPath };
  }
  const targetReal = realInside(S4_ROOT, abs);
  const dbPath = path.join(targetReal, 'engram.db');
  if (!fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) throw new Error('target must contain engram.db: ' + raw);
  return { dir: targetReal, dbPath };
}

function writeEvidence(raw, value) {
  const abs = assertS4EvidencePath(raw);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, JSON.stringify(value, null, 2) + '\n', 'utf8');
  return abs;
}

function rawFileHashes(dir) {
  const out = {};
  for (const name of ['engram.db', 'engram.db-wal', 'engram.db-shm']) {
    const p = path.join(dir, name);
    out[name] = fs.existsSync(p) ? { bytes: fs.statSync(p).size, sha256: sha256(fs.readFileSync(p)) } : null;
  }
  return out;
}

function withReadOnly(dbPath, fn) {
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
  try {
    db.exec('PRAGMA query_only = ON;');
    return fn(db);
  } finally { db.close(); }
}

export function inspectDatabase(dbPath) {
  return withReadOnly(dbPath, (db) => {
    const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check);
    const rows = db.prepare(
      'SELECT n.id,n.type_id,n.schema_version,n.revision,n.state,n.created_at,n.updated_at,r.data_json,r.actor,r.reason '
      + 'FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision '
      + 'WHERE n.type_id=? AND n.schema_version=? ORDER BY n.id',
    ).all(MEMORY_TYPE_ID, MEMORY_SCHEMA_VERSION);
    const kinds = {};
    const rules = [];
    for (const row of rows) {
      let data;
      try { data = JSON.parse(row.data_json); } catch { data = null; }
      const kind = data && typeof data.kind === 'string' ? data.kind : '(missing)';
      const bucket = kind + '|' + row.state;
      kinds[bucket] = (kinds[bucket] ?? 0) + 1;
      if (!data || data.kind !== 'rule') continue;
      const title = typeof data.title === 'string' ? data.title : null;
      const text = typeof data.text === 'string' ? data.text : null;
      rules.push({
        id: row.id, typeId: row.type_id, schemaVersion: row.schema_version, state: row.state,
        revision: row.revision, title, text, kind: data.kind,
        textSha256: text === null ? null : sha256Text(text),
        dataSha256: sha256(canonical(data)), data,
        actor: row.actor, reason: row.reason, createdAt: row.created_at, updatedAt: row.updated_at,
      });
    }
    const nodes = db.prepare('SELECT type_id,state,COUNT(*) AS n FROM gam_nodes GROUP BY type_id,state ORDER BY type_id,state').all();
    const scalars = {};
    for (const table of ['gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_graph_organize_items'.replace('gam_graph', 'engram_graph'), 'governance_sources', 'governance_evidence', 'governance_reviews', 'governance_runs', 'engram_auto_events', 'engram_auto_batches', 'engram_auto_candidates', 'engram_index_docs', 'engram_index_fts', 'write_commands']) {
      const present = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name=?").get(table);
      if (present) scalars[table] = db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n;
    }
    const batches = db.prepare('SELECT status,COUNT(*) AS n FROM engram_auto_batches GROUP BY status ORDER BY status').all();
    return {
      dbFile: posixRelative(dbPath), readOnly: true, integrity, memoryNodes: rows.length, memoryKinds: kinds,
      ruleMemoryCount: rules.length, rules, nodesByTypeState: nodes, scalars, autoBatchesByStatus: batches,
    };
  });
}

// Logical digest of every user table. This is deliberately not a raw SQLite file hash: WAL
// checkpoints change bytes without changing logical state. Rows are canonicalized and sorted
// so the digest is independent of unordered SELECT results.
export function logicalState(dbPath) {
  return withReadOnly(dbPath, (db) => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
    const digest = createHash('sha256');
    const counts = {};
    for (const name of tables) {
      const rows = db.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"').all().map((row) => canonical(row)).sort();
      counts[name] = rows.length;
      digest.update(name + '\0' + rows.length + '\0');
      for (const row of rows) digest.update(row + '\n');
      digest.update('\0');
    }
    return { logicalSha256: digest.digest('hex'), userTableCount: tables.length, rowCounts: counts };
  });
}

function migrationExtractorFactory(getRuntime) {
  return Object.freeze({
    id: MIGRATION_EXTRACTOR_ID,
    policyVersion: MIGRATION_POLICY_VERSION,
    extract(context) {
      const raw = context?.event?.text;
      let envelope;
      try { envelope = JSON.parse(raw); } catch { throw new Error('migration event is not a JSON envelope'); }
      if (!envelope || envelope.migrationVersion !== MIGRATION_VERSION || typeof envelope.sourceNodeId !== 'string') {
        throw new Error('migration event envelope is invalid');
      }
      const runtime = getRuntime();
      if (!runtime) throw new Error('isolated migration runtime is not ready');
      const original = runtime.services.gamGraph.getNode(envelope.sourceNodeId);
      if (!original || original.typeId !== MEMORY_TYPE_ID || original.schemaVersion !== MEMORY_SCHEMA_VERSION) {
        throw new Error('migration source node is unavailable or not memory.fact@1');
      }
      const claims = runtime.services.rulePack.claim(original);
      if (!Array.isArray(claims) || claims.length !== 1) throw new Error('migration claim must yield exactly one candidate');
      const c = claims[0];
      return { items: [{
        candidateId: c.candidateId, kind: c.kind, data: c.data, operation: c.operation,
        canonicalKey: c.canonicalKey, sourceRefs: [original.id], independenceKey: c.independenceKey, observedOutcome: null,
      }] };
    },
  });
}

function resultSummary(run) {
  const counts = { total: 0, 'L1-active': 0, 'L2-conditional-review': 0, 'weak-no-candidate': 0 };
  for (const row of run.rows) { counts.total += 1; counts[row.outcome] += 1; }
  return counts;
}

function baseResult(mode, target, beforeRaw) {
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true });
  return {
    schema: 'm7-s4-rule-migration-result-v1', migrationVersion: MIGRATION_VERSION,
    head: head.status === 0 ? head.stdout.trim() : null,
    mode, target: posixRelative(target.dir), startedAt: new Date().toISOString(),
    before: { logical: null, rawFiles: beforeRaw },
  };
}

async function runNoop(mode, target, beforeRaw, inventory, beforeLogical) {
  const result = baseResult(mode, target, beforeRaw);
  result.action = 'no-op';
  result.before.logical = beforeLogical;
  result.inventory = inventory;
  result.completedAt = new Date().toISOString();
  if (mode === 'dry-run') {
    result.predictedPending = inventory.rules.filter((row) => row.state !== 'retired').map((row) => row.id);
    result.verification = { ok: true, checks: [{ id: 'dry-run-readonly', ok: true, detail: 'no runtime created and no write connection opened' }] };
    return result;
  }
  const afterRaw = rawFileHashes(target.dir);
  const afterLogical = logicalState(target.dbPath);
  const afterInventory = inspectDatabase(target.dbPath);
  result.after = { logical: afterLogical, rawFiles: afterRaw };
  result.completedAt = new Date().toISOString();
  result.unchanged = {
    logicalDigest: beforeLogical.logicalSha256 === afterLogical.logicalSha256,
    rawDb: beforeRaw['engram.db'].sha256 === afterRaw['engram.db'].sha256,
    rawWal: (beforeRaw['engram.db-wal']?.sha256 ?? null) === (afterRaw['engram.db-wal']?.sha256 ?? null),
    memoryRuleCounts: inventory.ruleMemoryCount === afterInventory.ruleMemoryCount,
  };
  const checks = [];
  const push = (id, ok, detail) => checks.push({ id, ok: ok === true, detail });
  push('logical-digest-unchanged', result.unchanged.logicalDigest, beforeLogical.logicalSha256 + ' -> ' + afterLogical.logicalSha256);
  push('raw-db-unchanged', result.unchanged.rawDb, beforeRaw['engram.db'].sha256 + ' -> ' + afterRaw['engram.db'].sha256);
  push('raw-wal-unchanged', result.unchanged.rawWal, String(beforeRaw['engram.db-wal']?.sha256) + ' -> ' + String(afterRaw['engram.db-wal']?.sha256));
  push('memory-rule-inventory-unchanged', result.unchanged.memoryRuleCounts, String(inventory.ruleMemoryCount) + ' target rule memories before and after');
  for (const row of afterInventory.rules) {
    if (row.state === 'retired' && !(row.actor === MIGRATION_ACTOR && row.reason === RETIRE_REASON)) {
      push('unrecognized-retired-rule:' + row.id, false, 'retired rule memory is not marked migrated-to-rule-pack by this migration');
    }
  }
  result.verification = { ok: checks.every((check) => check.ok), checks };
  if (!result.verification.ok) throw Object.assign(new Error('no-op verification failed'), { result });
  return result;
}

export async function migrateTarget(target, { dryRun = false } = {}) {
  const mode = dryRun ? 'dry-run' : 'run';
  const beforeRaw = rawFileHashes(target.dir);
  const inventory = inspectDatabase(target.dbPath);
  const beforeLogical = logicalState(target.dbPath);
  const pending = inventory.rules.filter((row) => row.state !== 'retired');
  if (mode === 'dry-run' || pending.length === 0) {
    if (mode === 'run') {
      const alien = inventory.rules.filter((row) => row.state === 'retired' && !(row.actor === MIGRATION_ACTOR && row.reason === RETIRE_REASON));
      if (alien.length > 0) throw new Error('found retired rule memories without this migration provenance: ' + alien.map((row) => row.id).join(', '));
    }
    return runNoop(mode, target, beforeRaw, inventory, beforeLogical);
  }
  if (inventory.integrity.some((item) => item !== 'ok')) throw new Error('target integrity_check is not ok');
  for (const row of pending) if (!NONTERMINAL.has(row.state)) throw new Error('unsupported source state: ' + row.state);
  const unfinishedBatches = inventory.autoBatchesByStatus.filter((row) => ['pending', 'leased', 'retry_wait'].includes(row.status));
  if (unfinishedBatches.length > 0) throw new Error('target has unfinished background capture batches; refusing to repurpose auto-production startup');

  const result = baseResult(mode, target, beforeRaw);
  result.before.logical = beforeLogical;
  result.inventory = inventory;
  result.action = 'migrate';
  result.rows = [];
  result.index = { removals: [] };
  result.checks = [];
  const check = (id, ok, detail) => result.checks.push({ id, ok: ok === true, detail });
  let runtimeRef = null;
  let runtime = null;
  let governanceRunId = null;
  let runFinished = false;
  try {
    const extractor = migrationExtractorFactory(() => runtimeRef);
    runtime = await createEngramRuntime({
      dataRoot: target.dir,
      autoProductionConfig: { extractor, extractorId: MIGRATION_EXTRACTOR_ID, policyVersion: MIGRATION_POLICY_VERSION },
    });
    runtimeRef = runtime;
    const { sqliteStore: store, featureSwitches: switches, memoryPack: memory, rulePack: rules, autoProduction: auto, graphOrganize: organizer, gamGraph: graph, governance, indexEngine: index } = runtime.services;
    for (const [name, value] of Object.entries({ store, switches, memory, rules, auto, organizer, graph, governance, index })) {
      if (!value) throw new Error('isolated runtime is missing service: ' + name);
    }
    if (path.resolve(store.location) !== path.resolve(target.dbPath)) throw new Error('runtime store is not the authorized work copy');
    governanceRunId = MIGRATION_GOVERNANCE_KIND + ':' + new Date().toISOString() + ':' + process.pid;
    governance.startRun({
      id: governanceRunId, kind: MIGRATION_GOVERNANCE_KIND,
      cursorBefore: { migrationVersion: MIGRATION_VERSION, target: posixRelative(target.dir), pendingSourceIds: pending.map((row) => row.id), beforeLogicalSha256: beforeLogical.logicalSha256 },
    });
    for (const source of pending) {
      const original = graph.getNode(source.id);
      if (!original || original.typeId !== MEMORY_TYPE_ID || original.schemaVersion !== MEMORY_SCHEMA_VERSION || original.data.kind !== 'rule') {
        throw new Error('source rule memory changed or disappeared: ' + source.id);
      }
      if (!NONTERMINAL.has(original.state)) throw new Error('source state is no longer migratable: ' + original.id + '/' + original.state);
      const row = {
        sourceNodeId: original.id, title: typeof original.data.title === 'string' ? original.data.title : null,
        originalState: original.state, originalRevision: original.revision,
        textSha256: typeof original.data.text === 'string' ? sha256Text(original.data.text) : null,
        dataSha256: sha256(canonical(original.data)),
        claim: { count: 0, candidateId: null, canonicalKey: null, conditional: null, evidence: null },
        gate: null, outcome: null, ruleNodeId: null, ruleState: null, organizer: null, provenance: null,
      };
      let verdict = null;
      let claimed = null;
      const claims = rules.claim(original);
      if (!Array.isArray(claims) || claims.length > 1) throw new Error('unexpected claim multiplicity for ' + original.id);
      if (claims.length === 1) {
        claimed = claims[0];
        if (claimed.kind !== 'rule' || claimed.operation !== 'remember' || claimed.evidence !== 'explicit-user-rule') {
          throw new Error('claim shape is not the rule-pack candidate contract for ' + original.id);
        }
        verdict = rules.assessGate(claimed);
        row.claim = {
          count: 1, candidateId: claimed.candidateId, canonicalKey: claimed.canonicalKey,
          conditional: claimed.data.conditional === true, evidence: claimed.evidence,
          claimExtractor: claimed.extractor, claimPolicyVersion: claimed.policyVersion,
        };
        row.gate = { decision: verdict.decision, reasons: [...verdict.reasons], policyVersion: verdict.policyVersion };
        if (verdict.policyVersion !== 'rule-gate-v1') throw new Error('unexpected rule gate policy version');
        if (verdict.decision === 'active' && verdict.reasons.length === 1 && verdict.reasons[0] === 'explicit-claim-rule' && claimed.data.conditional !== true) {
          row.outcome = 'L1-active';
        } else if (verdict.decision === 'dormant' && verdict.reasons.includes('conditional-review') && claimed.data.conditional === true) {
          row.outcome = 'L2-conditional-review';
        } else {
          throw new Error('rule gate returned an unsupported verdict for claimed rule: ' + JSON.stringify(row.gate));
        }
        const sessionId = MIGRATION_SOURCE_KIND + ':' + original.id;
        const eventId = sessionId + ':1';
        const envelope = { migrationVersion: MIGRATION_VERSION, sourceNodeId: original.id, sourceRevision: original.revision, canonicalKey: claimed.canonicalKey };
        const observed = auto.observe({
          eventId, occurredAt: original.createdAt ?? new Date().toISOString(), kind: MIGRATION_EVENT_KIND, actorRole: 'system',
          payloadRef: original.id, sourceKind: MIGRATION_SOURCE_KIND, text: JSON.stringify(envelope),
        });
        if (!observed || observed.accepted !== true) throw new Error('migration event was not accepted for ' + original.id);
        const queued = auto.enqueueHot({ sessionId, throughSeq: 1 });
        if (!queued || queued.status !== 'ok') throw new Error('migration event was not queued for ' + original.id + ': ' + JSON.stringify(queued));
        const flushed = await auto.flushHot({ sessionId, limit: 1 });
        const candidateRow = store.get('SELECT candidate_id,kind,source_refs_json,data_json FROM engram_auto_candidates WHERE candidate_id=?', claimed.candidateId);
        if (!candidateRow) throw new Error('rule candidate was not captured for ' + original.id + ': ' + JSON.stringify(flushed?.errors ?? flushed));
        if (candidateRow.kind !== 'rule' || candidateRow.source_refs_json !== JSON.stringify([original.id]) || canonical(JSON.parse(candidateRow.data_json)) !== canonical(claimed.data)) {
          throw new Error('captured candidate does not preserve the claim/provenance for ' + original.id);
        }
        const organized = await organizer.organizeCandidate(claimed.candidateId);
        if (!organized || typeof organized !== 'object') throw new Error('organizer returned no result for ' + original.id);
        if (row.outcome === 'L1-active') {
          if (organized.status !== 'active' || organized.decision !== 'active') throw new Error('L1 did not become active for ' + original.id + ': ' + JSON.stringify({ status: organized.status, decision: organized.decision }));
        } else if (organized.status !== 'dormant' || organized.decision !== 'dormant') {
          throw new Error('L2 did not stay dormant for ' + original.id + ': ' + JSON.stringify({ status: organized.status, decision: organized.decision }));
        }
        const ruleNode = graph.getNode(organized.nodeId);
        const wantState = row.outcome === 'L1-active' ? 'active' : 'draft';
        if (!ruleNode || ruleNode.typeId !== RULE_TYPE_ID || ruleNode.schemaVersion !== RULE_SCHEMA_VERSION || ruleNode.state !== wantState) {
          throw new Error('new rule household has the wrong type/state for ' + original.id);
        }
        if (canonical(ruleNode.data) !== canonical(claimed.data)) throw new Error('new rule data differs from the claim data for ' + original.id);
        row.ruleNodeId = ruleNode.id;
        row.ruleState = ruleNode.state;
        row.ruleRevision = ruleNode.revision;
        const threshold = organized.threshold && typeof organized.threshold === 'object' ? organized.threshold : {};
        row.organizer = {
          status: organized.status, decision: organized.decision, nodeId: organized.nodeId,
          alreadyOrganized: organized.alreadyOrganized === true, policyVersion: organized.policyVersion ?? null,
          reviewer: organized.reviewer ?? null, thresholdReason: threshold.reason ?? null,
          thresholdReasons: Array.isArray(threshold.reasons) ? [...threshold.reasons] : null,
          thresholdPolicyVersion: threshold.policyVersion ?? null,
          sourcesAdded: organized.sourcesAdded ?? null, evidenceAdded: organized.evidenceAdded ?? null,
        };
        if (row.outcome === 'L1-active') {
          if (row.organizer.thresholdReason !== 'explicit-claim-rule' && !(row.organizer.thresholdReasons ?? []).includes('explicit-claim-rule')) {
            throw new Error('organizer threshold reason is not explicit-claim-rule for ' + original.id + ': ' + JSON.stringify(threshold));
          }
        } else if (row.organizer.thresholdReason !== 'conditional-review' && !(row.organizer.thresholdReasons ?? []).includes('conditional-review')) {
          throw new Error('organizer threshold reason is not conditional-review for ' + original.id + ': ' + JSON.stringify(threshold));
        }
        const evidence = governance.listEvidence({ nodeId: ruleNode.id });
        const sources = governance.listSources({});
        const linkedSources = evidence.map((item) => sources.find((source) => source.id === item.sourceId)).filter(Boolean);
        row.provenance = {
          candidateSourceRefs: JSON.parse(candidateRow.source_refs_json),
          governanceEvidenceIds: evidence.map((item) => item.id).sort(),
          governanceSourceIds: [...new Set(linkedSources.map((source) => source.id))].sort(),
          governanceSourceUris: [...new Set(linkedSources.map((source) => source.uri))].sort(),
          independenceKeys: [...new Set(evidence.map((item) => item.independenceKey))].sort(),
          allSourcesContainOriginalId: linkedSources.length > 0 && linkedSources.every((source) => source.uri === original.id),
        };
        if (!row.provenance.candidateSourceRefs.includes(original.id) || !row.provenance.governanceSourceUris.includes(original.id)) {
          throw new Error('new rule household lacks original-node provenance for ' + original.id);
        }
      } else {
        row.outcome = 'weak-no-candidate';
        row.organizer = null;
      }
      const retired = memory.retire({ nodeId: original.id, expectedRevision: original.revision, actor: MIGRATION_ACTOR, reason: RETIRE_REASON });
      const afterNode = graph.getNode(original.id);
      if (!afterNode || afterNode.state !== 'retired' || afterNode.actor !== MIGRATION_ACTOR || afterNode.reason !== RETIRE_REASON || afterNode.revision !== original.revision + 1) {
        throw new Error('memory retirement did not append the expected governance revision for ' + original.id + ': ' + JSON.stringify({ state: afterNode?.state, actor: afterNode?.actor, reason: afterNode?.reason, revision: afterNode?.revision }));
      }
      row.memoryRetire = { nodeId: afterNode.id, state: afterNode.state, revision: afterNode.revision, actor: afterNode.actor, reason: afterNode.reason, returnedState: retired?.state ?? null };
      result.rows.push(row);
    }

    // Rebuild is the application index API. S2a indexes draft/retired households as derived
    // state for auditing, so this migration explicitly removes the old rule-memory docs and
    // the L2 review-only rule docs to meet the S4 index acceptance contract.
    const rebuild = index.rebuild();
    result.index.rebuild = { indexed: rebuild.indexed, vectors: rebuild.vectors };
    for (const row of result.rows) {
      const removedOldMemoryDoc = index.remove(row.sourceNodeId);
      result.index.removals.push({ nodeId: row.sourceNodeId, role: 'old-rule-memory', removed: removedOldMemoryDoc === true });
      if (row.outcome === 'L2-conditional-review') {
        const removedDraftRuleDoc = index.remove(row.ruleNodeId);
        result.index.removals.push({ nodeId: row.ruleNodeId, role: 'conditional-draft-rule', removed: removedDraftRuleDoc === true });
      }
    }
    const outcomes = resultSummary(result);
    const finished = governance.finishRun({
      id: governanceRunId, status: 'succeeded',
      cursorAfter: { processed: result.rows.length, active: outcomes['L1-active'], conditionalReviewDraft: outcomes['L2-conditional-review'], weakWithoutRule: outcomes['weak-no-candidate'], rebuiltDocs: rebuild.indexed, removals: result.index.removals.filter((entry) => entry.removed).length },
      stats: { migrationVersion: MIGRATION_VERSION, outcomes, index: result.index },
    });
    runFinished = true;
    result.governanceRun = { id: finished.id, kind: finished.kind, status: finished.status };
  } catch (error) {
    if (runtime && governanceRunId && !runFinished) {
      try {
        runtime.services.governance.finishRun({ id: governanceRunId, status: 'failed', cursorAfter: { processed: result.rows.length, pending: pending.length }, stats: { migrationVersion: MIGRATION_VERSION, outcomes: resultSummary(result) }, error: String(error?.message ?? error) });
      } catch { /* preserve the primary failure */ }
    }
    error.partialResult = result;
    throw error;
  } finally {
    if (runtime) { try { await runtime.dispose(); } catch (error) { result.disposeError = String(error?.message ?? error); } }
  }
  if (result.disposeError) throw new Error('isolated runtime disposal failed: ' + result.disposeError);
  const afterRaw = rawFileHashes(target.dir);
  const afterLogical = logicalState(target.dbPath);
  const afterInventory = inspectDatabase(target.dbPath);
  result.after = { logical: afterLogical, rawFiles: afterRaw };
  result.completedAt = new Date().toISOString();
  result.changed = beforeLogical.logicalSha256 !== afterLogical.logicalSha256;
  result.outcomes = resultSummary(result);
  const verification = verifyMigrationReadback(target.dbPath, result.rows, result, beforeLogical, afterLogical);
  result.verification = verification;
  if (!verification.ok) throw Object.assign(new Error('migration verification failed'), { result });
  return result;
}

export function verifyMigrationReadback(dbPath, rows, result, beforeLogical, afterLogical) {
  const checks = [];
  const check = (id, ok, detail) => checks.push({ id, ok: ok === true, detail });
  return withReadOnly(dbPath, (db) => {
    const getNode = (id) => db.prepare('SELECT n.id,n.type_id,n.schema_version,n.revision,n.state,r.actor,r.reason,r.data_json FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision WHERE n.id=?').get(id);
    const revisions = (id) => db.prepare('SELECT revision,type_id,schema_version,state,data_json,actor,reason FROM gam_node_revisions WHERE node_id=? ORDER BY revision').all(id);
    const docs = (id) => db.prepare('SELECT node_id,type_id,state,title,text FROM engram_index_docs WHERE node_id=?').get(id);
    const fts = (id) => db.prepare('SELECT node_id,tokens FROM engram_index_fts WHERE node_id=?').get(id);
    const memoryRules = db.prepare("SELECT n.id,n.state,r.data_json FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision WHERE n.type_id=? AND json_extract(r.data_json,'$.kind')='rule' ORDER BY n.id").all(MEMORY_TYPE_ID);
    const outcomeCounts = { total: 0, 'L1-active': 0, 'L2-conditional-review': 0, 'weak-no-candidate': 0 };
    let activeRuleNodes = 0;
    let draftRuleNodes = 0;
    const expectedRuleIds = new Set();
    for (const row of rows) {
      outcomeCounts.total += 1;
      outcomeCounts[row.outcome] += 1;
      const id = row.sourceNodeId;
      const mem = getNode(id);
      const revs = revisions(id);
      check('source-retired:' + id, mem && mem.state === 'retired' && mem.actor === MIGRATION_ACTOR && mem.reason === RETIRE_REASON && mem.revision === row.originalRevision + 1, JSON.stringify({ state: mem?.state, actor: mem?.actor, reason: mem?.reason, revision: mem?.revision }));
      check('source-revision-history-preserved:' + id, revs.length === row.originalRevision + 1 && revs[row.originalRevision - 1].state === row.originalState && revs.every((rev) => rev.type_id === MEMORY_TYPE_ID && rev.schema_version === MEMORY_SCHEMA_VERSION) && revs[revs.length - 1].state === 'retired' && revs[revs.length - 1].reason === RETIRE_REASON, 'revisions=' + revs.length + ' oldCurrent=' + revs[row.originalRevision - 1]?.state + ' final=' + revs[revs.length - 1]?.state);
      check('source-index-docs-cleared:' + id, docs(id) === undefined && fts(id) === undefined, 'engram_index_docs and engram_index_fts must both have no row');
      if (row.outcome === 'weak-no-candidate') {
        check('weak-no-rule-node:' + id, row.ruleNodeId === null, 'weak claim emits no candidate and no rule node');
        continue;
      }
      expectedRuleIds.add(row.ruleNodeId);
      const rule = getNode(row.ruleNodeId);
      const ruleRevs = revisions(row.ruleNodeId);
      const wantState = row.outcome === 'L1-active' ? 'active' : 'draft';
      const wantDecision = row.outcome === 'L1-active' ? 'approve' : 'defer';
      const wantAuditDecision = row.outcome === 'L1-active' ? 'active' : 'dormant';
      check('rule-node:' + id, rule && rule.id === 'auto:' + row.claim.candidateId && rule.type_id === RULE_TYPE_ID && rule.schema_version === RULE_SCHEMA_VERSION && rule.state === wantState, JSON.stringify({ id: rule?.id, type: rule?.type_id, state: rule?.state }));
      check('rule-revisions:' + id, ruleRevs.length > 0 && ruleRevs.every((rev) => rev.type_id === RULE_TYPE_ID && rev.schema_version === RULE_SCHEMA_VERSION) && ruleRevs[ruleRevs.length - 1].state === wantState && canonical(JSON.parse(rule.data_json)) === canonical(JSON.parse(ruleRevs[0].data_json)), 'revision states=' + JSON.stringify(ruleRevs.map((rev) => rev.state)));
      if (row.outcome === 'L2-conditional-review') {
        check('conditional-flag-durable:' + id, JSON.parse(rule.data_json).conditional === true, 'draft rule data.conditional must be true');
        check('conditional-review-only-not-indexed:' + id, docs(row.ruleNodeId) === undefined && fts(row.ruleNodeId) === undefined, 'conditional draft rule must not have a docs/FTS row');
      } else {
        const doc = docs(row.ruleNodeId);
        const ft = fts(row.ruleNodeId);
        check('active-rule-indexed:' + id, doc && doc.type_id === RULE_TYPE_ID && doc.state === 'active' && ft && typeof ft.tokens === 'string' && ft.tokens.length > 0, JSON.stringify({ title: doc?.title, state: doc?.state, hasFts: Boolean(ft) }));
        check('active-rule-no-conditional-flag:' + id, JSON.parse(rule.data_json).conditional === undefined, 'L1 rule has no conditional flag');
      }
      const candidate = db.prepare('SELECT candidate_id,kind,operation,data_json,source_refs_json,canonical_key FROM engram_auto_candidates WHERE candidate_id=?').get(row.claim.candidateId);
      check('candidate-provenance:' + id, candidate && candidate.kind === 'rule' && candidate.operation === 'remember' && JSON.stringify(JSON.parse(candidate.source_refs_json)) === JSON.stringify([id]), JSON.stringify({ kind: candidate?.kind, sourceRefs: candidate ? JSON.parse(candidate.source_refs_json) : null }));
      const ledger = db.prepare('SELECT status,decision,node_id,type_id,schema_version,kind,evidence_json,rules_json,result_json,is_fact FROM engram_graph_organize_items WHERE candidate_id=?').get(row.claim.candidateId);
      let evidenceRecord = null;
      try { evidenceRecord = ledger ? JSON.parse(ledger.evidence_json) : null; } catch {}
      check('organizer-ledger:' + id, ledger && ledger.status === row.organizer.status && ledger.decision === row.organizer.decision && ledger.node_id === row.ruleNodeId && ledger.type_id === RULE_TYPE_ID && ledger.kind === 'rule' && ledger.is_fact === 1 && Array.isArray(evidenceRecord?.sourceRefs) && evidenceRecord.sourceRefs.includes(id), JSON.stringify({ status: ledger?.status, decision: ledger?.decision, sourceRefs: evidenceRecord?.sourceRefs }));
      const ev = db.prepare('SELECT id,node_id,source_id,stance,independence_key FROM governance_evidence WHERE node_id=? ORDER BY id').all(row.ruleNodeId);
      const sourceIds = ev.map((entry) => entry.source_id);
      const sourceRows = sourceIds.length === 0 ? [] : db.prepare('SELECT id,uri,kind FROM governance_sources WHERE id IN (' + sourceIds.map(() => '?').join(',') + ') ORDER BY id').all(...sourceIds);
      check('governance-provenance:' + id, ev.length > 0 && ev.every((entry) => entry.stance === 'supports') && sourceRows.some((source) => source.uri === id), JSON.stringify({ evidenceIds: ev.map((entry) => entry.id), sourceUris: sourceRows.map((entry) => entry.uri) }));
      const reviews = db.prepare('SELECT id,decision,reviewer,note FROM governance_reviews WHERE node_id=? ORDER BY created_at,id').all(row.ruleNodeId);
      let deferredConditional = false;
      if (row.outcome === 'L2-conditional-review') {
        for (const review of reviews) {
          try { const note = JSON.parse(review.note); if (note.reason === 'conditional-review' || note.thresholdDecision === 'dormant') deferredConditional = true; } catch {}
        }
      }
      check('governance-review:' + id, reviews.length > 0 && reviews.some((review) => review.decision === wantDecision) && reviews.every((review) => review.reviewer === 'auto-governor:rule-gate-v1') && (row.outcome === 'L1-active' || deferredConditional), JSON.stringify(reviews.map((review) => ({ decision: review.decision, reviewer: review.reviewer }))));
      const audit = db.prepare('SELECT action,decision FROM engram_graph_organize_audit WHERE candidate_id=? ORDER BY id').all(row.claim.candidateId);
      check('organizer-audit:' + id, audit.some((entry) => entry.action === 'threshold' && entry.decision === wantAuditDecision) && audit.some((entry) => entry.action === 'governance.review' && entry.decision === wantAuditDecision), JSON.stringify(audit));
      if (row.outcome === 'L1-active') activeRuleNodes += 1; else draftRuleNodes += 1;
    }
    check('source-count-exact', rows.length === result.inventory.ruleMemoryCount, rows.length + ' processed of ' + result.inventory.ruleMemoryCount);
    check('memory-no-active-rule', memoryRules.every((row) => row.state === 'retired'), JSON.stringify(memoryRules.map((row) => ({ id: row.id, state: row.state }))));
    check('all-memory-rules-retired', memoryRules.length === rows.length && memoryRules.every((row) => row.state === 'retired'), 'remaining kind=rule memory households=' + memoryRules.length);
    const ruleNodes = db.prepare('SELECT id,state,revision FROM gam_nodes WHERE type_id=? ORDER BY id').all(RULE_TYPE_ID);
    const rulesByState = {};
    for (const node of ruleNodes) rulesByState[node.state] = (rulesByState[node.state] ?? 0) + 1;
    check('rule-library-distribution', ruleNodes.length === activeRuleNodes + draftRuleNodes + (rows.some((row) => row.existingRuleNodeId) ? rows.filter((row) => row.existingRuleNodeId).length : 0) && ruleNodes.filter((node) => node.state === 'active').length === activeRuleNodes, JSON.stringify(rulesByState));
    check('only-expected-active-rules', ruleNodes.filter((node) => node.state === 'active').every((node) => expectedRuleIds.has(node.id)), 'active rules=' + JSON.stringify(ruleNodes.filter((node) => node.state === 'active').map((node) => node.id)));
    const ruleDocs = db.prepare('SELECT node_id,type_id,state,title,text FROM engram_index_docs WHERE type_id=? ORDER BY node_id').all(RULE_TYPE_ID);
    check('rule-docs-only-active-expected', ruleDocs.length === activeRuleNodes && ruleDocs.every((doc) => doc.state === 'active' && expectedRuleIds.has(doc.node_id)), JSON.stringify(ruleDocs.map((doc) => ({ nodeId: doc.node_id, state: doc.state }))));
    const indexedRuleIds = new Set(ruleDocs.map((doc) => doc.node_id));
    check('active-rule-docs-fts-parity', activeRuleNodes === 0 ? true : ruleDocs.every((doc) => fts(doc.node_id) && fts(doc.node_id).tokens.length > 0) && ruleDocs.length === db.prepare('SELECT COUNT(*) AS n FROM engram_index_fts WHERE node_id IN (' + ruleDocs.map(() => '?').join(',') + ')').get(...indexedRuleIds).n, 'active rule docs=' + ruleDocs.length);
    const oldRuleIds = rows.map((row) => row.sourceNodeId);
    const residualDocs = oldRuleIds.length === 0 ? 0 : db.prepare('SELECT COUNT(*) AS n FROM engram_index_docs WHERE node_id IN (' + oldRuleIds.map(() => '?').join(',') + ')').get(...oldRuleIds).n;
    const residualFts = oldRuleIds.length === 0 ? 0 : db.prepare('SELECT COUNT(*) AS n FROM engram_index_fts WHERE node_id IN (' + oldRuleIds.map(() => '?').join(',') + ')').get(...oldRuleIds).n;
    check('old-rule-memory-docs-fts-absent', residualDocs === 0 && residualFts === 0, 'residualDocs=' + residualDocs + ' residualFts=' + residualFts);
    const ftsTotal = db.prepare('SELECT COUNT(*) AS n FROM engram_index_fts').get().n;
    const docTotal = db.prepare('SELECT COUNT(*) AS n FROM engram_index_docs').get().n;
    check('index-docs-fts-parity', ftsTotal === docTotal, 'docs=' + docTotal + ' fts=' + ftsTotal);
    check('index-rebuilt-then-removed', result.index.rebuild && result.index.rebuild.indexed > docTotal && result.index.removals.every((entry) => entry.removed === true), JSON.stringify({ rebuild: result.index.rebuild, removed: result.index.removals.length, docTotal }));
    const edges = db.prepare('SELECT COUNT(*) AS n FROM gam_edges').get().n;
    check('edges-unchanged-by-migration', edges === (beforeLogical.rowCounts.gam_edges ?? 0), 'gam_edges ' + (beforeLogical.rowCounts.gam_edges ?? 0) + ' -> ' + edges + ' (provenance is sources/evidence/ledger, not an invented edge)');
    const run = db.prepare('SELECT id,kind,status,stats_json FROM governance_runs WHERE id=?').get(result.governanceRun?.id);
    let stats = null;
    try { stats = run ? JSON.parse(run.stats_json ?? 'null') : null; } catch {}
    check('governance-run-succeeded', run && run.kind === MIGRATION_GOVERNANCE_KIND && run.status === 'succeeded' && stats && canonical(stats.outcomes) === canonical(outcomeCounts), JSON.stringify({ id: run?.id, status: run?.status, statsOutcomes: stats?.outcomes }));
    check('logical-state-changed-by-first-run', result.changed === true && beforeLogical.logicalSha256 !== afterLogical.logicalSha256, beforeLogical.logicalSha256 + ' -> ' + afterLogical.logicalSha256);
    return {
      schema: 'm7-s4-rule-migration-verification-v1', migrationVersion: MIGRATION_VERSION,
      target: result.target, checkedAt: new Date().toISOString(), ok: checks.every((entry) => entry.ok),
      outcomeCounts, activeRuleNodes, draftRuleNodes, ruleNodesByState: rulesByState,
      summary: { total: checks.length, passed: checks.filter((entry) => entry.ok).length, failed: checks.filter((entry) => !entry.ok).length },
      checks,
    };
  });
}

function parseArgs(argv) {
  const options = { mode: null, target: null, out: null, verifyOut: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') options.mode = options.mode === 'run' ? (() => { throw new Error('choose exactly one mode'); })() : 'dry-run';
    else if (arg === '--run') options.mode = options.mode === 'dry-run' ? (() => { throw new Error('choose exactly one mode'); })() : 'run';
    else if (arg === '--target' || arg === '--out' || arg === '--verify-out') {
      const value = argv[++i];
      if (typeof value !== 'string' || value.length === 0) throw new Error('missing value for ' + arg);
      if (arg === '--target') options.target = value; else if (arg === '--out') options.out = value; else options.verifyOut = value;
    } else throw new Error('unknown argument: ' + arg);
  }
  if (options.mode === null) options.mode = 'dry-run';
  if (options.target === null) {
    if (options.mode === 'run') throw new Error('--target is required with --run');
    options.target = path.join(S4_ROOT, 'snapshot');
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const target = assertTarget(options.target, options.mode);
  if (options.out !== null) assertS4EvidencePath(options.out);
  if (options.verifyOut !== null) assertS4EvidencePath(options.verifyOut);
  let result;
  try { result = await migrateTarget(target, { dryRun: options.mode === 'dry-run' }); }
  catch (error) {
    if (error?.result) {
      if (options.out !== null) writeEvidence(options.out, error.result);
      if (options.verifyOut !== null) writeEvidence(options.verifyOut, error.result.verification);
      console.error(JSON.stringify(error.result.verification.checks.filter((entry) => !entry.ok)));
    }
    if (error?.partialResult) {
      error.partialResult.error = String(error.message ?? error);
      if (options.out !== null) writeEvidence(options.out, error.partialResult);
    }
    throw error;
  }
  if (options.out !== null) writeEvidence(options.out, result);
  if (options.verifyOut !== null) writeEvidence(options.verifyOut, result.verification);
  const summary = {
    mode: result.mode, action: result.action, target: result.target,
    verification: { ok: result.verification.ok, checks: result.verification.checks.length },
  };
  if (Object.hasOwn(result, 'changed')) summary.changed = result.changed;
  else if (result.unchanged) summary.changed = Object.values(result.unchanged).some((value) => value !== true);
  if (result.rows) summary.outcomes = result.outcomes;
  if (result.unchanged) summary.unchanged = result.unchanged;
  if (result.before?.logical) summary.beforeLogicalSha256 = result.before.logical.logicalSha256;
  if (result.after?.logical) summary.afterLogicalSha256 = result.after.logical.logicalSha256;
  if (result.index?.rebuild) summary.index = result.index;
  console.log(JSON.stringify(summary));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error('M7_RULE_MIGRATION_FAILED: ' + String(error?.message ?? error));
    if (error?.partialResult?.checks?.length) console.error(JSON.stringify(error.partialResult.checks.filter((entry) => !entry.ok)));
    process.exitCode = 1;
  });
}
