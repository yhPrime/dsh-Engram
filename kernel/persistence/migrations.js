/**
 * Schema migrations for the single local engram.sqlite3. Version 1 is the M1
 * core schema (v1.3 plan): only validated M1 domains and necessary bases are
 * frozen here. M2/M3/M4 ledgers/delivery/rules/deliverables are deliberately
 * absent and must arrive through reviewed migrations. Checksums are enforced.
 */
import crypto from 'node:crypto'
import { sha256Hex, canonicalJson } from '../event/event-log.js'
import { withImmediateTransaction } from './driver.js'
import { M2_MIGRATION } from './m2-schema.js'
import { METER_MIGRATION } from './meter-schema.js'
// Import pure descriptors from schema modules, never from migration wrappers:
// those wrappers import migrateDatabase from this file, which forms a TDZ cycle.
import { M3_MIGRATION } from './m3-schema.js'
import { M4_MIGRATION } from './m4-schema.js'
import { persistenceError, ERROR_CODES } from './errors.js'

export const SCHEMA_V1_SQL = `CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  applied_by TEXT NOT NULL
);

CREATE TABLE store_clock (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE change_feed (
  seq INTEGER PRIMARY KEY,
  tx_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  revision INTEGER,
  op TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_id TEXT,
  occurred_at TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL
);
CREATE INDEX idx_change_feed_entity ON change_feed(entity_kind, entity_id, seq);
CREATE INDEX idx_change_feed_tx ON change_feed(tx_id);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  change_seq INTEGER,
  actor_kind TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  target_kind TEXT,
  target_id TEXT,
  reason TEXT,
  request_id TEXT,
  tx_id TEXT,
  before_hash TEXT,
  after_hash TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}',
  CHECK (json_valid(detail_json))
);
CREATE INDEX idx_audit_target ON audit_log(target_kind, target_id, ts);
CREATE INDEX idx_audit_action ON audit_log(action, ts);
CREATE INDEX idx_audit_actor ON audit_log(actor_kind, actor_id, ts);
CREATE INDEX idx_audit_request ON audit_log(request_id);

CREATE TABLE idempotency_keys (
  scope TEXT NOT NULL,
  idem_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  entity_kind TEXT,
  entity_id TEXT,
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(scope, idem_key)
);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 50,
  status TEXT NOT NULL CHECK(status IN ('queued','leased','succeeded','failed','cancelled','dead')),
  idempotency_key TEXT UNIQUE,
  payload_json TEXT NOT NULL,
  progress_json TEXT NOT NULL DEFAULT '{}',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  available_at TEXT NOT NULL,
  lease_owner TEXT,
  lease_until TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_jobs_ready ON jobs(status, priority, available_at);
CREATE INDEX idx_jobs_lease ON jobs(lease_until);
CREATE INDEX idx_jobs_kind ON jobs(kind, status);

CREATE TABLE l0_objects (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('page','tool_output','attachment','export','archive','other')),
  hash_algo TEXT NOT NULL DEFAULT 'sha256',
  content_hash TEXT NOT NULL,
  storage_tier TEXT NOT NULL CHECK(storage_tier IN ('hot','cold')),
  rel_path TEXT NOT NULL,
  offset INTEGER,
  length INTEGER,
  encoding TEXT NOT NULL CHECK(encoding IN ('json_text','identity','gzip','zstd','br')),
  object_hash TEXT NOT NULL,
  raw_bytes INTEGER NOT NULL,
  stored_bytes INTEGER NOT NULL,
  mime_type TEXT,
  source_ref_json TEXT,
  status TEXT NOT NULL CHECK(status IN ('present','missing','quarantined','evicted')),
  created_at TEXT NOT NULL,
  verified_at TEXT,
  UNIQUE(kind, content_hash)
);
CREATE INDEX idx_l0_tier_status ON l0_objects(storage_tier, status);
CREATE INDEX idx_l0_rel_path ON l0_objects(rel_path);
CREATE INDEX idx_l0_content_hash ON l0_objects(content_hash);

CREATE TABLE protections (
  target_kind TEXT NOT NULL CHECK(target_kind IN ('gam_node','topic','experience','rule','deliverable')),
  target_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  active INTEGER NOT NULL CHECK(active IN (0,1)),
  pinned_by TEXT,
  pin_reason TEXT,
  pin_source TEXT,
  pinned_at TEXT,
  released_at TEXT,
  released_by TEXT,
  release_reason TEXT,
  request_id TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(target_kind, target_id, revision),
  CHECK(active = 0 OR (pinned_by IS NOT NULL AND pin_reason IS NOT NULL AND pin_source IS NOT NULL AND pinned_at IS NOT NULL)),
  CHECK(active = 1 OR (released_at IS NOT NULL AND released_by IS NOT NULL AND release_reason IS NOT NULL))
);
CREATE UNIQUE INDEX idx_protections_active ON protections(target_kind, target_id) WHERE active = 1;
CREATE INDEX idx_protections_lookup ON protections(target_kind, active, target_id);

CREATE TABLE gam_log (
  stream TEXT NOT NULL CHECK(stream IN ('nodes','pointers')),
  seq INTEGER NOT NULL CHECK(seq > 0),
  ts TEXT NOT NULL,
  op TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  entity_version INTEGER,
  record_json TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  record_hash TEXT NOT NULL,
  imported_from TEXT,
  PRIMARY KEY(stream, seq)
);
CREATE INDEX idx_gam_log_entity ON gam_log(stream, entity_id, seq);

CREATE TABLE gam_node_versions (
  node_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version >= 1),
  log_seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  op TEXT NOT NULL DEFAULT 'put',
  idempotency_key TEXT,
  actor TEXT,
  source_event_ids_json TEXT NOT NULL DEFAULT '[]',
  granularity TEXT NOT NULL CHECK(granularity IN ('theme','atomic')),
  kind TEXT NOT NULL,
  title TEXT,
  statement TEXT,
  c_sum_json TEXT,
  attributes_json TEXT NOT NULL,
  pinned INTEGER NOT NULL CHECK(pinned IN (0,1)),
  valid_from TEXT,
  valid_to TEXT,
  node_json TEXT NOT NULL,
  node_hash TEXT NOT NULL,
  record_hash TEXT NOT NULL,
  PRIMARY KEY(node_id, version),
  UNIQUE(log_seq),
  CHECK(json_valid(attributes_json))
);
CREATE INDEX idx_gam_node_versions_hash ON gam_node_versions(record_hash);

CREATE TABLE gam_nodes (
  node_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK(version >= 1),
  granularity TEXT NOT NULL CHECK(granularity IN ('theme','atomic')),
  kind TEXT NOT NULL,
  title TEXT,
  statement TEXT,
  c_sum_json TEXT,
  attributes_json TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
  theme_key TEXT,
  valid_from TEXT,
  valid_to TEXT,
  actor TEXT,
  idempotency_key TEXT,
  source_event_ids_json TEXT NOT NULL DEFAULT '[]',
  ts TEXT NOT NULL,
  node_hash TEXT NOT NULL,
  record_hash TEXT NOT NULL,
  CHECK(json_valid(attributes_json))
);
CREATE INDEX idx_gam_nodes_granularity_kind_ts ON gam_nodes(granularity, kind, ts DESC, node_id);
CREATE INDEX idx_gam_nodes_kind_ts ON gam_nodes(kind, ts DESC, node_id);
CREATE INDEX idx_gam_nodes_ts ON gam_nodes(ts DESC, node_id);
CREATE INDEX idx_gam_nodes_pinned_ts ON gam_nodes(ts DESC, node_id) WHERE pinned = 1;
CREATE INDEX idx_gam_nodes_theme_key ON gam_nodes(theme_key) WHERE theme_key IS NOT NULL;

CREATE TABLE gam_edges (
  edge_id TEXT PRIMARY KEY,
  from_node_id TEXT NOT NULL REFERENCES gam_nodes(node_id),
  to_kind TEXT NOT NULL CHECK(to_kind IN ('event','page','node','theme')),
  to_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('source','mention','causal','theme','cross','supports','contradicts')),
  confidence REAL CHECK(confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  evidence_json TEXT NOT NULL DEFAULT '[]',
  resolved INTEGER CHECK(resolved IS NULL OR resolved IN (0,1)),
  actor TEXT,
  ts TEXT NOT NULL,
  log_seq INTEGER NOT NULL UNIQUE,
  record_hash TEXT NOT NULL,
  CHECK(json_valid(evidence_json))
);
-- Hot-path indexes end in log_seq so ordered reads walk the edge index and
-- then probe gam_log by primary key instead of sorting the whole log stream.
CREATE INDEX idx_gam_edges_from ON gam_edges(from_node_id, log_seq);
CREATE INDEX idx_gam_edges_from_role ON gam_edges(from_node_id, role, log_seq);
CREATE INDEX idx_gam_edges_to ON gam_edges(to_id, log_seq);
CREATE INDEX idx_gam_edges_to_kind ON gam_edges(to_id, to_kind, log_seq);
CREATE INDEX idx_gam_edges_to_role ON gam_edges(to_id, role, log_seq);
CREATE INDEX idx_gam_edges_to_kind_role ON gam_edges(to_id, to_kind, role, log_seq);
CREATE INDEX idx_gam_edges_role_log ON gam_edges(role, log_seq);
CREATE INDEX idx_gam_edges_unresolved ON gam_edges(log_seq) WHERE resolved = 0;
CREATE INDEX idx_gam_edges_unknown_resolved ON gam_edges(log_seq) WHERE resolved IS NULL;


CREATE TABLE topics (
  topic_key TEXT PRIMARY KEY,
  node_id TEXT NOT NULL UNIQUE REFERENCES gam_nodes(node_id),
  title TEXT NOT NULL,
  node_kind TEXT,
  summary TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  updated_at TEXT NOT NULL,
  source_hash TEXT NOT NULL
);
CREATE INDEX idx_topics_title ON topics(title);

CREATE TABLE aliases (
  namespace TEXT NOT NULL CHECK(namespace IN ('topic','entity','family','tag')),
  normalized_alias TEXT NOT NULL,
  canonical_id TEXT NOT NULL,
  display_alias TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  authority TEXT NOT NULL CHECK(authority IN ('native','legacy_cache')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','retired')),
  source TEXT NOT NULL,
  source_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(namespace, normalized_alias, canonical_id)
);
CREATE UNIQUE INDEX idx_aliases_active ON aliases(namespace, normalized_alias) WHERE status = 'active';
CREATE INDEX idx_aliases_canonical ON aliases(namespace, canonical_id, status);
CREATE INDEX idx_aliases_target ON aliases(target_kind, canonical_id);

CREATE TABLE experience_index (
  id TEXT PRIMARY KEY,
  type_id TEXT,
  type_name TEXT,
  family TEXT,
  kind TEXT,
  task_id TEXT,
  step_index INTEGER,
  step_total INTEGER,
  failed_step INTEGER,
  intent TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  outcome TEXT,
  quality_g REAL,
  expected_g REAL,
  prediction_error REAL,
  hits INTEGER,
  retrievals INTEGER,
  state_json TEXT,
  labels_json TEXT,
  context_json TEXT,
  artifacts_json TEXT,
  deleted_at TEXT,
  superseded_by TEXT,
  volatility TEXT,
  last_seen_at TEXT NOT NULL,
  source_file TEXT NOT NULL,
  source_line INTEGER NOT NULL,
  source_row_hash TEXT NOT NULL,
  indexed_at TEXT NOT NULL
);
-- last_seen_at is NOT NULL, so ordering by last_seen_at is the same as the
-- legacy (last_seen_at IS NULL), last_seen_at DESC, id ASC order. Keeping
-- deleted_at between the filter key and sort key serves both the page and
-- its exact COUNT cover.
CREATE INDEX idx_experience_type ON experience_index(type_id, deleted_at, last_seen_at DESC, id ASC);
CREATE INDEX idx_experience_family ON experience_index(family, deleted_at, last_seen_at DESC, id ASC);
CREATE INDEX idx_experience_live_recent ON experience_index(deleted_at, last_seen_at DESC, id ASC);
CREATE INDEX idx_experience_recent ON experience_index(last_seen_at DESC, id ASC);
CREATE INDEX idx_experience_task ON experience_index(task_id, step_index);
CREATE INDEX idx_experience_deleted ON experience_index(deleted_at, superseded_by);

CREATE TABLE skill_index (
  skill_dir TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  name TEXT,
  type_name TEXT,
  description TEXT,
  manifest_path TEXT NOT NULL,
  manifest_hash TEXT NOT NULL,
  skill_md_path TEXT NOT NULL,
  skill_md_hash TEXT NOT NULL,
  confidence_json TEXT,
  graph_json TEXT,
  pending_commit INTEGER,
  source_dir TEXT NOT NULL,
  indexed_at TEXT NOT NULL
);
CREATE INDEX idx_skill_id ON skill_index(skill_id);
CREATE INDEX idx_skill_name ON skill_index(name);
CREATE INDEX idx_skill_pending ON skill_index(pending_commit);

CREATE TABLE search_index_state (
  name TEXT PRIMARY KEY,
  indexed_seq INTEGER NOT NULL DEFAULT 0,
  doc_count INTEGER NOT NULL DEFAULT 0,
  tokenizer_version TEXT NOT NULL,
  built_at TEXT,
  last_error TEXT
);

CREATE VIRTUAL TABLE search_fts_trigram USING fts5(
  doc_kind UNINDEXED, doc_id UNINDEXED, title, body, tokenize='trigram'
);
CREATE VIRTUAL TABLE search_fts_unicode USING fts5(
  doc_kind UNINDEXED, doc_id UNINDEXED, title, body, tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER gam_log_no_update BEFORE UPDATE ON gam_log
BEGIN
  SELECT RAISE(ABORT, 'gam_log is append-only: UPDATE is forbidden');
END;
CREATE TRIGGER gam_log_no_delete BEFORE DELETE ON gam_log
BEGIN
  SELECT RAISE(ABORT, 'gam_log is append-only: DELETE is forbidden');
END;
CREATE TRIGGER change_feed_no_update BEFORE UPDATE ON change_feed
BEGIN
  SELECT RAISE(ABORT, 'change_feed is append-only: UPDATE is forbidden');
END;
CREATE TRIGGER change_feed_no_delete BEFORE DELETE ON change_feed
BEGIN
  SELECT RAISE(ABORT, 'change_feed is append-only: DELETE is forbidden');
END;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only: UPDATE is forbidden');
END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only: DELETE is forbidden');
END;`

export const MIGRATIONS = Object.freeze([
  Object.freeze({ version: 1, name: 'm1-core', sql: SCHEMA_V1_SQL, checksum: sha256Hex(SCHEMA_V1_SQL) }),
])
// All schemas this program can read. MIGRATIONS stays the M1-only default set:
// existing callers keep applying exactly v1 unless they explicitly target v2.
// v3 is an additive, explicitly requested meter ledger. Existing M1 callers
// still default to targetVersion 1; M2 callers still target exactly 2.
export const KNOWN_MIGRATIONS = Object.freeze([...MIGRATIONS, M2_MIGRATION, METER_MIGRATION, M3_MIGRATION, M4_MIGRATION])

function isoNow(now) {
  const value = typeof now === 'function' ? now() : now === undefined ? Date.now() : now
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'invalid timestamp source')
  return date.toISOString()
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name=?").get(name))
}

function readApplied(db) {
  if (!tableExists(db, 'schema_migrations')) return []
  const rows = db.prepare('SELECT version, name, checksum, applied_at, applied_by FROM schema_migrations ORDER BY version ASC').all()
  return rows.map((row) => ({
    version: row.version, name: row.name, checksum: row.checksum,
    appliedAt: row.applied_at, appliedBy: row.applied_by,
  }))
}

function validateApplied(rows, { allowNewer = false, allowIncomplete = false, requiredVersion = 1, strictKnown = false } = {}) {
  const knownByVersion = new Map(KNOWN_MIGRATIONS.map((m) => [m.version, m]))
  const m1Max = MIGRATIONS[MIGRATIONS.length - 1].version
  const maxKnown = KNOWN_MIGRATIONS[KNOWN_MIGRATIONS.length - 1].version
  let expectedVersion = 1
  for (const row of rows) {
    if (!Number.isInteger(row.version) || row.version < 1) {
      throw persistenceError(ERROR_CODES.SCHEMA_CORRUPT, 'schema_migrations contains an invalid version', { details: { row } })
    }
    if (row.version !== expectedVersion) {
      throw persistenceError(ERROR_CODES.SCHEMA_CORRUPT, 'schema_migrations is not a contiguous prefix: expected ' + expectedVersion + ' got ' + row.version, { details: { expectedVersion, actual: row.version } })
    }
    // An M1-only reader does not understand M2 tables. Even a correctly
    // checksummed v2 row is "too new" unless the explicit M2 path asks for
    // strict validation of all known migrations.
    if (!strictKnown && row.version > m1Max) {
      if (!allowNewer) {
        throw persistenceError(ERROR_CODES.SCHEMA_TOO_NEW, 'database schema version ' + row.version + ' is not a known compatible migration (expected ' + m1Max + ')', { details: { databaseVersion: row.version, supportedVersion: m1Max } })
      }
      expectedVersion += 1
      continue
    }
    const known = knownByVersion.get(row.version)
    if (known) {
      const matches = row.name === known.name && row.checksum === known.checksum
      if (!matches) {
        // An M1-only reader keeps treating a would-be v2 row as a newer schema
        // unless the explicit M2 path (strictKnown) validates its exact checksum.
        if (row.version > m1Max && !strictKnown) {
          if (!allowNewer) {
            throw persistenceError(ERROR_CODES.SCHEMA_TOO_NEW, 'database schema version ' + row.version + ' is not a known compatible migration (expected ' + m1Max + ')', { details: { databaseVersion: row.version, supportedVersion: m1Max } })
          }
        } else {
          throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'schema migration ' + row.version + ' does not match this program (name/checksum mismatch)', { details: { version: row.version, expectedName: known.name, actualName: row.name, expectedChecksum: known.checksum, actualChecksum: row.checksum } })
        }
      }
    } else if (!allowNewer) {
      throw persistenceError(ERROR_CODES.SCHEMA_TOO_NEW, 'database schema version ' + row.version + ' is newer than supported version ' + maxKnown, { details: { databaseVersion: row.version, supportedVersion: maxKnown } })
    }
    expectedVersion += 1
  }
  const maxApplied = rows.length ? rows[rows.length - 1].version : 0
  if (!allowNewer && !allowIncomplete && maxApplied < requiredVersion) {
    throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'database schema is not fully migrated: database=' + maxApplied + ' expected=' + requiredVersion, { details: { databaseVersion: maxApplied, supportedVersion: requiredVersion } })
  }
  return { maxApplied, maxSupported: maxKnown }
}

export function assertDatabaseSchema(db, { allowNewer = false, strictKnown = false, requiredVersion = 1 } = {}) {
  let rows
  try { rows = readApplied(db) } catch (error) {
    // Native sqlite errors are not TypeErrors (ERR_SQLITE_ERROR, errcode 11/26);
    // all read failures here mean the schema catalog cannot be trusted.
    if (error && (error instanceof TypeError || error.code === 'ERR_SQLITE_ERROR' || error.errcode !== undefined)) {
      throw persistenceError(ERROR_CODES.SCHEMA_CORRUPT, 'cannot read schema_migrations: ' + (error.message || String(error)), { cause: error })
    }
    throw error
  }
  if (rows.length === 0) {
    throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'database has no applied schema migrations', { details: { databaseVersion: 0, supportedVersion: requiredVersion } })
  }
  return validateApplied(rows, { allowNewer, strictKnown, requiredVersion })
}

export function schemaSummary(db) {
  const applied = readApplied(db)
  let schemaVersion = 0
  if (applied.length) schemaVersion = Number(applied[applied.length - 1].version)
  // For a v1-only store this remains 1 (M1 callers unchanged); after the
  // explicit v2 migration it is 2 so marker/database checks line up.
  const latestVersion = Math.max(MIGRATIONS[MIGRATIONS.length - 1].version, schemaVersion)
  return { schemaVersion, latestVersion, applied }
}

/**
 * Apply pending migrations in order, each in its own BEGIN IMMEDIATE transaction.
 * targetVersion defaults to 1 so existing M1 callers never silently install M2.
 * The explicit M2 caller passes targetVersion: 2 and an audit descriptor; the
 * final migration row and its audit_log row are inserted in the same transaction.
 */
export function migrateDatabase(db, { appliedBy = 'migration-runner', now, targetVersion = 1, audit = null } = {}) {
  if (!db || typeof db.exec !== 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'database connection required')
  if (db.isTransaction) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'migrateDatabase must not be called inside an open transaction')
  if (!Number.isInteger(targetVersion) || targetVersion < 1 || targetVersion > KNOWN_MIGRATIONS.length) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'unsupported targetVersion: ' + String(targetVersion))
  if (audit !== null && (typeof audit !== 'object' || Array.isArray(audit) || !Number.isInteger(audit.version))) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'migration audit descriptor requires an integer version')
  let rows = readApplied(db)
  validateApplied(rows, { allowIncomplete: true, strictKnown: targetVersion > 1 })
  let appliedCount = 0
  for (const migration of KNOWN_MIGRATIONS.slice(0, targetVersion)) {
    if (rows.some((row) => row.version === migration.version)) continue
    const by = appliedBy === 'migration-runner' ? 'migration-runner:' + migration.version : String(appliedBy)
    const appliedAt = isoNow(now)
    withImmediateTransaction(db, (tx) => {
      // Another writer could have migrated while this connection waited for the lock.
      const current = tableExists(tx, 'schema_migrations') ? tx.prepare('SELECT name, checksum FROM schema_migrations WHERE version=?').get(migration.version) : null
      if (current) {
        if (current.name !== migration.name || current.checksum !== migration.checksum) throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'schema migration ' + migration.version + ' checksum mismatch')
        return
      }
      const previousMax = tableExists(tx, 'schema_migrations') ? Number((tx.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get() || {}).v || 0) : 0
      if (previousMax !== migration.version - 1) throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'migration ' + migration.version + ' requires schema version ' + (migration.version - 1))
      tx.exec(migration.sql)
      tx.prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at, applied_by) VALUES (?, ?, ?, ?, ?)').run(migration.version, migration.name, migration.checksum, appliedAt, by)
      if (audit && audit.version === migration.version) {
        const actorKind = audit.actorKind == null ? 'migration' : String(audit.actorKind)
        if (!actorKind) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'migration audit actorKind must be non-empty')
        const txId = audit.txId == null ? 'tx_m2mig_' + crypto.randomUUID() : String(audit.txId)
        const detail = { migration: migration.name, version: migration.version, checksum: migration.checksum, fromVersion: previousMax, toVersion: migration.version, ...(audit.detail && typeof audit.detail === 'object' && !Array.isArray(audit.detail) ? audit.detail : {}) }
        tx.prepare('INSERT INTO audit_log(id, ts, change_seq, actor_kind, actor_id, action, target_kind, target_id, reason, request_id, tx_id, before_hash, after_hash, detail_json) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)').run(
          audit.id == null ? 'aud_' + crypto.randomUUID() : String(audit.id), appliedAt, actorKind, audit.actorId == null ? (audit.actor == null ? by : String(audit.actor)) : String(audit.actorId),
          audit.action == null ? 'm' + migration.version + '.migrate' : String(audit.action), 'store', 'engram', audit.reason == null ? null : String(audit.reason), audit.requestId == null ? null : String(audit.requestId), txId, migration.checksum, canonicalJson(detail))
      }
      appliedCount += 1
    })
    rows = readApplied(db)
  }
  assertDatabaseSchema(db, { strictKnown: targetVersion > 1, requiredVersion: targetVersion })
  const migratedSchemaVersion = rows.length ? rows[rows.length - 1].version : 0
  // Keep the legacy M1 return shape byte-for-byte for existing callers. The
  // explicit multi-version migration path alone exposes progress metadata.
  if (targetVersion > 1 || audit !== null) return { migrated: appliedCount, schemaVersion: migratedSchemaVersion, targetVersion, alreadyAtTarget: appliedCount === 0 }
  return { migrated: appliedCount, schemaVersion: migratedSchemaVersion }
}
