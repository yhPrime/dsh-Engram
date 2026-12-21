/**
 * Additive M3 schema: immutable meter/token accounting for M2 continuity delivery.
 * The v1 and v2 schemas are frozen and are not touched. Every meter ledger row
 * is append-only; reservations, observations, usage and reconciliations are
 * separate immutable facts so no lifecycle transition needs an UPDATE.
 */
import crypto from 'node:crypto'

export const METER_SCHEMA_VERSION = 3
export const METER_MIGRATION_NAME = 'm3-meter-ledger'

export const SCHEMA_V3_SQL = `CREATE TABLE meter_tokenizers (
  tokenizer_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('model_asset','host_service')),
  model_family TEXT NOT NULL CHECK(length(model_family) > 0),
  model_revision TEXT NOT NULL CHECK(length(model_revision) > 0),
  asset_sha256 TEXT NOT NULL CHECK(length(asset_sha256) = 64 AND asset_sha256 NOT GLOB '*[^0-9a-f]*'),
  encoding TEXT NOT NULL CHECK(length(encoding) > 0),
  implementation TEXT NOT NULL CHECK(length(implementation) > 0),
  implementation_version TEXT NOT NULL CHECK(length(implementation_version) > 0),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)),
  registered_at TEXT NOT NULL,
  registered_by TEXT,
  record_hash TEXT NOT NULL CHECK(length(record_hash) = 64)
);

CREATE TABLE meter_tokenizer_retirements (
  tokenizer_id TEXT PRIMARY KEY REFERENCES meter_tokenizers(tokenizer_id),
  retired_at TEXT NOT NULL,
  retired_by TEXT,
  reason TEXT NOT NULL DEFAULT '',
  record_hash TEXT NOT NULL CHECK(length(record_hash) = 64)
);

CREATE TABLE meter_epochs (
  process_epoch TEXT PRIMARY KEY CHECK(length(process_epoch) > 0),
  started_at TEXT NOT NULL,
  context_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(context_json)),
  actor TEXT,
  actor_id TEXT,
  record_hash TEXT NOT NULL CHECK(length(record_hash) = 64)
);

CREATE TABLE meter_epoch_closures (
  process_epoch TEXT PRIMARY KEY REFERENCES meter_epochs(process_epoch),
  closed_at TEXT NOT NULL,
  closed_by TEXT,
  reason TEXT NOT NULL DEFAULT '',
  record_hash TEXT NOT NULL CHECK(length(record_hash) = 64)
);

-- A receipt is a pre-append reservation/identity for one host message attempt.
-- It does NOT prove that the message reached final options.messages.
CREATE TABLE meter_injection_receipts (
  receipt_id TEXT PRIMARY KEY CHECK(length(receipt_id) > 0),
  issuer_epoch TEXT NOT NULL REFERENCES meter_epochs(process_epoch),
  session_id TEXT NOT NULL CHECK(length(session_id) > 0),
  host_message_id TEXT NOT NULL CHECK(length(host_message_id) > 0),
  context_epoch TEXT,
  slot TEXT NOT NULL CHECK(slot IN ('protected_rules','continuation_full','continuation_incremental','evidence','association','other')),
  material_id TEXT NOT NULL CHECK(length(material_id) > 0),
  form TEXT NOT NULL CHECK(length(form) > 0),
  schema_version INTEGER CHECK(schema_version IS NULL OR (typeof(schema_version) = 'integer' AND schema_version >= 0)),
  source_kind TEXT,
  content_hash TEXT,
  text_sha256 TEXT NOT NULL CHECK(length(text_sha256) = 64 AND text_sha256 NOT GLOB '*[^0-9a-f]*'),
  text_bytes INTEGER NOT NULL CHECK(typeof(text_bytes) = 'integer' AND text_bytes >= 0),
  count_state TEXT NOT NULL CHECK(count_state IN ('measured','unmeasured')),
  tokenizer_id TEXT REFERENCES meter_tokenizers(tokenizer_id),
  token_count INTEGER CHECK(token_count IS NULL OR (typeof(token_count) = 'integer' AND token_count >= 0)),
  reported_tokenizer_id TEXT,
  reported_token_count INTEGER CHECK(reported_token_count IS NULL OR (typeof(reported_token_count) = 'integer' AND reported_token_count >= 0)),
  delivery_id TEXT,
  revision_id TEXT,
  thread_id TEXT,
  created_at TEXT NOT NULL,
  record_hash TEXT NOT NULL CHECK(length(record_hash) = 64),
  CHECK ((count_state = 'measured' AND tokenizer_id IS NOT NULL AND token_count IS NOT NULL) OR (count_state = 'unmeasured' AND tokenizer_id IS NULL AND token_count IS NULL)),
  CHECK (reported_token_count IS NULL OR reported_tokenizer_id IS NOT NULL),
  UNIQUE(session_id, host_message_id)
);
CREATE INDEX idx_meter_receipts_session ON meter_injection_receipts(session_id, created_at);
CREATE INDEX idx_meter_receipts_delivery ON meter_injection_receipts(delivery_id);
CREATE INDEX idx_meter_receipts_material ON meter_injection_receipts(material_id);

-- Reserving a request identity is not a physical observation and never enters p95.
CREATE TABLE meter_dispatch_reservations (
  request_id TEXT PRIMARY KEY CHECK(length(request_id) > 0),
  observer_epoch TEXT NOT NULL REFERENCES meter_epochs(process_epoch),
  session_id TEXT NOT NULL CHECK(length(session_id) > 0),
  context_epoch TEXT,
  provider TEXT,
  model TEXT,
  purpose TEXT,
  turn INTEGER CHECK(turn IS NULL OR (typeof(turn) = 'integer' AND turn >= 0)),
  step INTEGER CHECK(step IS NULL OR (typeof(step) = 'integer' AND step >= 0)),
  attempt TEXT,
  transport_source TEXT NOT NULL CHECK(length(transport_source) > 0),
  reserved_at TEXT NOT NULL,
  descriptor_hash TEXT NOT NULL CHECK(length(descriptor_hash) = 64),
  actor TEXT,
  actor_id TEXT
);

-- Only this table plus dispatch_materials is physical injection evidence.
CREATE TABLE meter_dispatches (
  dispatch_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL UNIQUE CHECK(length(request_id) > 0),
  observer_epoch TEXT NOT NULL REFERENCES meter_epochs(process_epoch),
  session_id TEXT NOT NULL CHECK(length(session_id) > 0),
  context_epoch TEXT,
  provider TEXT,
  model TEXT,
  purpose TEXT,
  turn INTEGER CHECK(turn IS NULL OR (typeof(turn) = 'integer' AND turn >= 0)),
  step INTEGER CHECK(step IS NULL OR (typeof(step) = 'integer' AND step >= 0)),
  attempt TEXT,
  transport_source TEXT NOT NULL CHECK(length(transport_source) > 0),
  observed_at TEXT NOT NULL,
  descriptor_hash TEXT NOT NULL CHECK(length(descriptor_hash) = 64),
  observation_hash TEXT NOT NULL CHECK(length(observation_hash) = 64)
);
CREATE INDEX idx_meter_dispatches_session ON meter_dispatches(session_id, dispatch_seq);
CREATE INDEX idx_meter_dispatches_epoch ON meter_dispatches(observer_epoch, dispatch_seq);
CREATE INDEX idx_meter_dispatches_observed ON meter_dispatches(observed_at, dispatch_seq);

CREATE TABLE meter_dispatch_materials (
  request_id TEXT NOT NULL REFERENCES meter_dispatches(request_id),
  receipt_id TEXT NOT NULL REFERENCES meter_injection_receipts(receipt_id),
  message_index INTEGER NOT NULL CHECK(typeof(message_index) = 'integer' AND message_index >= 0),
  last_message_index INTEGER NOT NULL CHECK(typeof(last_message_index) = 'integer' AND last_message_index >= message_index),
  copy_count INTEGER NOT NULL CHECK(typeof(copy_count) = 'integer' AND copy_count >= 1),
  is_new INTEGER NOT NULL CHECK(is_new IN (0,1)),
  text_sha256 TEXT NOT NULL CHECK(length(text_sha256) = 64 AND text_sha256 NOT GLOB '*[^0-9a-f]*'),
  text_bytes INTEGER NOT NULL CHECK(typeof(text_bytes) = 'integer' AND text_bytes >= 0),
  count_state TEXT NOT NULL CHECK(count_state IN ('measured','unmeasured')),
  tokenizer_id TEXT REFERENCES meter_tokenizers(tokenizer_id),
  token_count INTEGER CHECK(token_count IS NULL OR (typeof(token_count) = 'integer' AND token_count >= 0)),
  record_hash TEXT NOT NULL CHECK(length(record_hash) = 64),
  PRIMARY KEY(request_id, receipt_id),
  UNIQUE(request_id, message_index),
  CHECK ((count_state = 'measured' AND tokenizer_id IS NOT NULL AND token_count IS NOT NULL) OR (count_state = 'unmeasured' AND tokenizer_id IS NULL AND token_count IS NULL))
);
CREATE INDEX idx_meter_materials_receipt_new ON meter_dispatch_materials(receipt_id, is_new);
CREATE INDEX idx_meter_materials_request_new ON meter_dispatch_materials(request_id, is_new);

-- One row per terminal attempt. Missing/malformed usage keeps NULL counts.
CREATE TABLE meter_usage_facts (
  usage_id TEXT PRIMARY KEY CHECK(length(usage_id) > 0),
  observer_epoch TEXT NOT NULL REFERENCES meter_epochs(process_epoch),
  evidence_key TEXT NOT NULL UNIQUE CHECK(length(evidence_key) > 0),
  evidence_kind TEXT NOT NULL DEFAULT 'meter.usage.terminal' CHECK(length(evidence_kind) > 0),
  evidence_session_id TEXT,
  evidence_event_seq INTEGER,
  evidence_event_hash TEXT,
  evidence_retry_id TEXT,
  evidence_terminal_ref TEXT,
  evidence_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(evidence_json)),
  session_id TEXT NOT NULL CHECK(length(session_id) > 0),
  provider TEXT,
  model TEXT,
  turn INTEGER CHECK(turn IS NULL OR (typeof(turn) = 'integer' AND turn >= 0)),
  step INTEGER CHECK(step IS NULL OR (typeof(step) = 'integer' AND step >= 0)),
  attempt TEXT,
  claimed_request_id TEXT,
  auto_binding_state TEXT NOT NULL CHECK(auto_binding_state IN ('bound','unbound')),
  auto_binding_reason TEXT,
  bound_request_id TEXT REFERENCES meter_dispatches(request_id),
  status TEXT NOT NULL CHECK(status IN ('reported','missing','malformed')),
  input_tokens INTEGER CHECK(input_tokens IS NULL OR (typeof(input_tokens) = 'integer' AND input_tokens >= 0)),
  output_tokens INTEGER CHECK(output_tokens IS NULL OR (typeof(output_tokens) = 'integer' AND output_tokens >= 0)),
  cache_read_tokens INTEGER CHECK(cache_read_tokens IS NULL OR (typeof(cache_read_tokens) = 'integer' AND cache_read_tokens >= 0)),
  cache_write_tokens INTEGER CHECK(cache_write_tokens IS NULL OR (typeof(cache_write_tokens) = 'integer' AND cache_write_tokens >= 0)),
  total_tokens INTEGER CHECK(total_tokens IS NULL OR (typeof(total_tokens) = 'integer' AND total_tokens >= 0)),
  reasoning_tokens INTEGER CHECK(reasoning_tokens IS NULL OR (typeof(reasoning_tokens) = 'integer' AND reasoning_tokens >= 0)),
  raw_usage_json TEXT CHECK(raw_usage_json IS NULL OR json_valid(raw_usage_json)),
  raw_usage_hash TEXT,
  latency_ms REAL CHECK(latency_ms IS NULL OR latency_ms >= 0),
  observed_at TEXT NOT NULL,
  record_hash TEXT NOT NULL CHECK(length(record_hash) = 64),
  CHECK ((auto_binding_state = 'bound' AND bound_request_id IS NOT NULL AND auto_binding_reason IS NULL) OR (auto_binding_state = 'unbound' AND bound_request_id IS NULL AND auto_binding_reason IS NOT NULL)),
  CHECK ((status = 'reported' AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL) OR (status IN ('missing','malformed') AND input_tokens IS NULL AND output_tokens IS NULL AND cache_read_tokens IS NULL AND cache_write_tokens IS NULL AND total_tokens IS NULL AND reasoning_tokens IS NULL))
);
CREATE INDEX idx_meter_usage_session ON meter_usage_facts(session_id, observed_at);
CREATE INDEX idx_meter_usage_claim ON meter_usage_facts(claimed_request_id);
CREATE INDEX idx_meter_usage_bound ON meter_usage_facts(bound_request_id);

-- Explicit, immutable reconciliation of one previously unbound usage fact.
CREATE TABLE meter_usage_reconciliations (
  usage_id TEXT PRIMARY KEY REFERENCES meter_usage_facts(usage_id),
  request_id TEXT NOT NULL REFERENCES meter_dispatches(request_id),
  reconciled_by_epoch TEXT NOT NULL REFERENCES meter_epochs(process_epoch),
  reason TEXT NOT NULL CHECK(length(reason) > 0),
  cross_epoch INTEGER NOT NULL CHECK(cross_epoch IN (0,1)),
  evidence_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(evidence_json)),
  created_at TEXT NOT NULL,
  record_hash TEXT NOT NULL CHECK(length(record_hash) = 64)
);
CREATE INDEX idx_meter_reconciliations_request ON meter_usage_reconciliations(request_id);

-- Semantic model calls are a completely separate cost ledger, never injection materials.
CREATE TABLE meter_semantic_invocations (
  semantic_id TEXT PRIMARY KEY CHECK(length(semantic_id) > 0),
  observer_epoch TEXT NOT NULL REFERENCES meter_epochs(process_epoch),
  evidence_key TEXT NOT NULL UNIQUE CHECK(length(evidence_key) > 0),
  evidence_kind TEXT NOT NULL DEFAULT 'meter.semantic.invocation' CHECK(length(evidence_kind) > 0),
  evidence_session_id TEXT,
  evidence_event_seq INTEGER,
  evidence_event_hash TEXT,
  evidence_retry_id TEXT,
  evidence_terminal_ref TEXT,
  evidence_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(evidence_json)),
  session_id TEXT,
  purpose TEXT NOT NULL CHECK(length(purpose) > 0),
  provider TEXT,
  model TEXT,
  turn INTEGER CHECK(turn IS NULL OR (typeof(turn) = 'integer' AND turn >= 0)),
  step INTEGER CHECK(step IS NULL OR (typeof(step) = 'integer' AND step >= 0)),
  attempt TEXT,
  request_ref TEXT,
  status TEXT NOT NULL CHECK(status IN ('reported','missing','malformed')),
  input_tokens INTEGER CHECK(input_tokens IS NULL OR (typeof(input_tokens) = 'integer' AND input_tokens >= 0)),
  output_tokens INTEGER CHECK(output_tokens IS NULL OR (typeof(output_tokens) = 'integer' AND output_tokens >= 0)),
  cache_read_tokens INTEGER CHECK(cache_read_tokens IS NULL OR (typeof(cache_read_tokens) = 'integer' AND cache_read_tokens >= 0)),
  cache_write_tokens INTEGER CHECK(cache_write_tokens IS NULL OR (typeof(cache_write_tokens) = 'integer' AND cache_write_tokens >= 0)),
  total_tokens INTEGER CHECK(total_tokens IS NULL OR (typeof(total_tokens) = 'integer' AND total_tokens >= 0)),
  reasoning_tokens INTEGER CHECK(reasoning_tokens IS NULL OR (typeof(reasoning_tokens) = 'integer' AND reasoning_tokens >= 0)),
  raw_usage_json TEXT CHECK(raw_usage_json IS NULL OR json_valid(raw_usage_json)),
  raw_usage_hash TEXT,
  latency_ms REAL CHECK(latency_ms IS NULL OR latency_ms >= 0),
  outcome TEXT CHECK(outcome IS NULL OR outcome IN ('success','failed','unknown')),
  error_code TEXT,
  observed_at TEXT NOT NULL,
  record_hash TEXT NOT NULL CHECK(length(record_hash) = 64),
  CHECK ((status = 'reported' AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL) OR (status IN ('missing','malformed') AND input_tokens IS NULL AND output_tokens IS NULL AND cache_read_tokens IS NULL AND cache_write_tokens IS NULL AND total_tokens IS NULL AND reasoning_tokens IS NULL))
);
CREATE INDEX idx_meter_semantic_session ON meter_semantic_invocations(session_id, observed_at);
CREATE INDEX idx_meter_semantic_purpose ON meter_semantic_invocations(purpose, observed_at);

`.trim()

// These triggers deliberately cover every new table: facts and metadata are immutable.
export const METER_IMMUTABLE_TABLES = Object.freeze([
  'meter_tokenizers', 'meter_tokenizer_retirements', 'meter_epochs', 'meter_epoch_closures',
  'meter_injection_receipts', 'meter_dispatch_reservations', 'meter_dispatches',
  'meter_dispatch_materials', 'meter_usage_facts', 'meter_usage_reconciliations',
  'meter_semantic_invocations',
])

export const SCHEMA_V3_TRIGGERS_SQL = METER_IMMUTABLE_TABLES.map((table) => `CREATE TRIGGER trg_${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'meter ledger is append-only: ${table}'); END;\nCREATE TRIGGER trg_${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'meter ledger is append-only: ${table}'); END;`).join('\n') + '\n'

export const SCHEMA_V3_FULL_SQL = SCHEMA_V3_SQL + '\n' + SCHEMA_V3_TRIGGERS_SQL

export const METER_MIGRATION = Object.freeze({
  version: METER_SCHEMA_VERSION,
  name: METER_MIGRATION_NAME,
  sql: SCHEMA_V3_FULL_SQL,
  checksum: crypto.createHash('sha256').update(SCHEMA_V3_FULL_SQL).digest('hex'),
})
