/** M3 additive derived-memory schema: verified/claimed artifacts, links, cursor, exact vectors. Never rewrites M1/M2/meter tables. */
import { sha256Hex } from '../event/event-log.js'
export const M3_SCHEMA_VERSION = 4
export const M3_MIGRATION_NAME = 'm4-artifacts-retrieval'

const ITEM_COLUMNS = `
  item_id TEXT PRIMARY KEY,
  item_kind TEXT NOT NULL CHECK(item_kind IN ('document','report','decision','commit')),
  scope_key TEXT NOT NULL CHECK(length(trim(scope_key))>0),
  title TEXT NOT NULL CHECK(length(trim(title))>0),
  locator_path TEXT,
  content_hash TEXT CHECK(content_hash IS NULL OR (length(content_hash)=64 AND content_hash NOT GLOB '*[^0-9a-f]*')),
  hash_algo TEXT NOT NULL DEFAULT 'sha256' CHECK(hash_algo='sha256'),
  size_bytes INTEGER CHECK(size_bytes IS NULL OR size_bytes>=0),
  mime TEXT,
  summary TEXT NOT NULL DEFAULT '',
  statement TEXT,
  decided_at TEXT,
  authority TEXT,
  commit_sha TEXT CHECK(commit_sha IS NULL OR commit_sha GLOB '[0-9a-f]*'),
  repo_locator TEXT,
  subject TEXT,
  origin_thread_id TEXT,
  origin_revision_id TEXT,
  origin_revision_no INTEGER CHECK(origin_revision_no IS NULL OR origin_revision_no>=1),
  origin_evidence_id TEXT,
  origin_source_event_id TEXT,
  origin_source_log_seq INTEGER CHECK(origin_source_log_seq IS NULL OR origin_source_log_seq>=0),
  session_id TEXT,
  observed_at TEXT,
  verification TEXT NOT NULL CHECK(verification IN ('verified','claimed','unknown')),
  provenance_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(provenance_json)),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded','retracted')),
  supersedes_id TEXT,
  superseded_by TEXT,
  valid_from TEXT,
  valid_to TEXT,
  version_no INTEGER NOT NULL CHECK(version_no>=1),
  revision_hash TEXT NOT NULL CHECK(length(revision_hash)=64 AND revision_hash NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
`
const SNAPSHOT_COLUMNS = `
  version_no INTEGER NOT NULL CHECK(version_no>=1),
  item_kind TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  title TEXT NOT NULL,
  locator_path TEXT,
  content_hash TEXT,
  hash_algo TEXT NOT NULL,
  size_bytes INTEGER,
  mime TEXT,
  summary TEXT NOT NULL,
  statement TEXT,
  decided_at TEXT,
  authority TEXT,
  commit_sha TEXT,
  repo_locator TEXT,
  subject TEXT,
  origin_thread_id TEXT,
  origin_revision_id TEXT,
  origin_revision_no INTEGER,
  origin_evidence_id TEXT,
  origin_source_event_id TEXT,
  origin_source_log_seq INTEGER,
  session_id TEXT,
  observed_at TEXT,
  verification TEXT NOT NULL,
  provenance_json TEXT NOT NULL,
  status TEXT NOT NULL,
  supersedes_id TEXT,
  superseded_by TEXT,
  valid_from TEXT,
  valid_to TEXT,
  revision_hash TEXT NOT NULL,
  recorded_at TEXT NOT NULL
`

export const SCHEMA_V4_SQL = `
CREATE TABLE m3_ingest_cursor (
  cursor_name TEXT PRIMARY KEY,
  last_event_seq INTEGER NOT NULL DEFAULT 0 CHECK(last_event_seq>=0),
  updated_at TEXT NOT NULL
);
CREATE TABLE m3_memory_items ( ${ITEM_COLUMNS},
  CHECK(item_kind<>'commit' OR (commit_sha IS NOT NULL AND length(commit_sha) IN (40,64) AND commit_sha NOT GLOB '*[^0-9a-f]*')),
  CHECK(item_kind NOT IN ('document','report') OR (locator_path IS NOT NULL AND length(locator_path)>0 AND content_hash IS NOT NULL)),
  CHECK(length(summary)<=300)
);
CREATE INDEX idx_m3_items_scope_kind_status ON m3_memory_items(scope_key,item_kind,status,updated_at DESC,item_id);
CREATE INDEX idx_m3_items_scope_path ON m3_memory_items(scope_key,locator_path);
CREATE INDEX idx_m3_items_scope_commit ON m3_memory_items(scope_key,commit_sha);
CREATE INDEX idx_m3_items_thread ON m3_memory_items(origin_thread_id);
CREATE INDEX idx_m3_items_content_hash ON m3_memory_items(content_hash);
CREATE INDEX idx_m3_items_source ON m3_memory_items(origin_source_event_id,item_kind,origin_source_log_seq);
CREATE INDEX idx_m3_items_verification ON m3_memory_items(scope_key,verification,status);
CREATE UNIQUE INDEX idx_m3_items_source_dedupe ON m3_memory_items(origin_source_event_id,item_kind,content_hash) WHERE origin_source_event_id IS NOT NULL AND content_hash IS NOT NULL;
CREATE TABLE m3_memory_item_versions (
  item_id TEXT NOT NULL,
  ${SNAPSHOT_COLUMNS},
  PRIMARY KEY(item_id,version_no)
);
CREATE INDEX idx_m3_item_versions_source ON m3_memory_item_versions(origin_source_event_id,item_kind);
CREATE TRIGGER trg_m3_item_versions_no_update BEFORE UPDATE ON m3_memory_item_versions BEGIN SELECT RAISE(ABORT,'m3_memory_item_versions is append-only'); END;
CREATE TRIGGER trg_m3_item_versions_no_delete BEFORE DELETE ON m3_memory_item_versions BEGIN SELECT RAISE(ABORT,'m3_memory_item_versions is append-only'); END;
CREATE TRIGGER trg_m3_items_no_delete BEFORE DELETE ON m3_memory_items BEGIN SELECT RAISE(ABORT,'m3 memo items cannot be physically deleted; retract or supersede'); END;
CREATE TABLE m3_memory_links (
  link_id TEXT PRIMARY KEY,
  from_kind TEXT NOT NULL CHECK(length(trim(from_kind))>0),
  from_id TEXT NOT NULL CHECK(length(trim(from_id))>0),
  predicate TEXT NOT NULL CHECK(predicate IN ('produced_by','present_in','verified_by','committed_as','supersedes','decided_in','supported_by','affects','recorded_in','includes')),
  to_kind TEXT NOT NULL CHECK(length(trim(to_kind))>0),
  to_id TEXT NOT NULL CHECK(length(trim(to_id))>0),
  scope_key TEXT NOT NULL CHECK(length(trim(scope_key))>0),
  provenance_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(provenance_json)),
  created_at TEXT NOT NULL,
  UNIQUE(from_kind,from_id,predicate,to_kind,to_id)
);
CREATE INDEX idx_m3_links_scope_from ON m3_memory_links(scope_key,from_kind,from_id,predicate);
CREATE INDEX idx_m3_links_scope_to ON m3_memory_links(scope_key,to_kind,to_id,predicate);
CREATE TRIGGER trg_m3_links_no_update BEFORE UPDATE ON m3_memory_links BEGIN SELECT RAISE(ABORT,'m3_memory_links is append-only'); END;
CREATE TRIGGER trg_m3_links_no_delete BEFORE DELETE ON m3_memory_links BEGIN SELECT RAISE(ABORT,'m3_memory_links is append-only'); END;
CREATE VIRTUAL TABLE m3_memory_items_fts USING fts5(item_id UNINDEXED,title,summary,locator_path,statement,tokenize='trigram');
CREATE VIRTUAL TABLE m3_memory_items_fts_ascii USING fts5(item_id UNINDEXED,title,summary,locator_path,statement,tokenize='unicode61');
CREATE TABLE m3_embeddings (
  subject_kind TEXT NOT NULL CHECK(subject_kind='memory_item'),
  subject_id TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
  model_id TEXT NOT NULL CHECK(length(model_id)>0),
  model_version TEXT NOT NULL CHECK(length(model_version)>0),
  dim INTEGER NOT NULL CHECK(dim>=1),
  dtype TEXT NOT NULL DEFAULT 'float32-le' CHECK(dtype='float32-le'),
  vector BLOB NOT NULL CHECK(length(vector)=dim*4),
  norm REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready' CHECK(status IN ('ready','unavailable')),
  indexed_at TEXT NOT NULL,
  PRIMARY KEY(subject_kind,subject_id,model_id,model_version),
  FOREIGN KEY(subject_id) REFERENCES m3_memory_items(item_id) ON DELETE RESTRICT
);
CREATE INDEX idx_m3_embeddings_scope_model ON m3_embeddings(scope_key,subject_kind,model_id,model_version,dim,status);
CREATE INDEX idx_m3_embeddings_subject ON m3_embeddings(subject_kind,subject_id);
CREATE TABLE m3_index_state (
  state_key TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK(status IN ('ready','pending','unavailable','stale')),
  model_id TEXT,
  model_version TEXT,
  dim INTEGER CHECK(dim IS NULL OR dim>=1),
  pending_count INTEGER NOT NULL DEFAULT 0 CHECK(pending_count>=0),
  last_error TEXT,
  updated_at TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json))
);
INSERT INTO m3_index_state(state_key,status,updated_at) VALUES('embeddings','pending',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
`

export const M3_IMMUTABLE_TABLES = Object.freeze(['m3_memory_item_versions','m3_memory_links'])
const trigger = (table) => `CREATE TRIGGER trg_${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'${table} is append-only'); END;\nCREATE TRIGGER trg_${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'${table} is append-only'); END;`
export const SCHEMA_V4_FULL_SQL = SCHEMA_V4_SQL + '\n' + M3_IMMUTABLE_TABLES.map(trigger).join('\n') + '\n'
// The pure schema module owns its immutable descriptor so migrations.js can
// enumerate known versions without importing a migration runner back from m3-migrations.js.
export const M3_MIGRATION_CHECKSUM = sha256Hex(SCHEMA_V4_FULL_SQL)
export const M3_MIGRATION = Object.freeze({ version: M3_SCHEMA_VERSION, name: M3_MIGRATION_NAME, sql: SCHEMA_V4_FULL_SQL, checksum: M3_MIGRATION_CHECKSUM })
