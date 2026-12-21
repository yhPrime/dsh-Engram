/**
 * M2 schema (migration version 2). This module is pure schema text + metadata
 * and is deliberately separate from M1's frozen SCHEMA_V1_SQL. The M2 domain
 * is only installed by the explicit, checked migration; M1-only stores never
 * see these tables.
 */
import { sha256Hex } from '../event/event-log.js'

export const M2_SCHEMA_VERSION = 2
export const M2_MIGRATION_NAME = 'm2-ledger-delivery-binding'
export const SCHEMA_V2_SQL = `CREATE TABLE work_threads (
  thread_id TEXT PRIMARY KEY,
  workspace_key TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','archived')),
  archived_at TEXT,
  revision_no INTEGER NOT NULL DEFAULT 0 CHECK(revision_no >= 0),
  current_revision_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  origin TEXT,
  authority TEXT,
  continuity_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(continuity_json)),
  source_event_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(source_event_ids_json)),
  last_event_seq INTEGER NOT NULL DEFAULT 0 CHECK(last_event_seq >= 0)
);
CREATE INDEX idx_work_threads_workspace ON work_threads(workspace_key, status, updated_at);
CREATE INDEX idx_work_threads_status ON work_threads(status, updated_at);

CREATE TABLE work_events (
  log_seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  thread_id TEXT,
  workspace_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  source TEXT,
  authority TEXT,
  actor TEXT,
  source_log_seq INTEGER,
  idempotency_key TEXT,
  request_hash TEXT,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  payload_hash TEXT NOT NULL,
  occurred_at TEXT,
  recorded_at TEXT NOT NULL,
  tx_id TEXT,
  request_id TEXT
);
CREATE INDEX idx_work_events_thread ON work_events(thread_id, log_seq);
CREATE INDEX idx_work_events_workspace ON work_events(workspace_key, log_seq);
CREATE INDEX idx_work_events_kind ON work_events(kind, log_seq);
CREATE UNIQUE INDEX idx_work_events_idem ON work_events(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TRIGGER work_events_no_update BEFORE UPDATE ON work_events BEGIN SELECT RAISE(ABORT, 'work_events is append-only: UPDATE is forbidden'); END;
CREATE TRIGGER work_events_no_delete BEFORE DELETE ON work_events BEGIN SELECT RAISE(ABORT, 'work_events is append-only: DELETE is forbidden'); END;

CREATE TABLE work_evidence_refs (
  evidence_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES work_threads(thread_id),
  kind TEXT NOT NULL,
  source_event_id TEXT NOT NULL REFERENCES work_events(event_id),
  source_log_seq INTEGER,
  locator TEXT NOT NULL,
  content_hash TEXT,
  verification TEXT NOT NULL CHECK(verification IN ('verified','claimed','failed','unknown')),
  verified_by_event_id TEXT,
  superseded_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_work_evidence_thread ON work_evidence_refs(thread_id, verification, superseded_by);
CREATE INDEX idx_work_evidence_source ON work_evidence_refs(source_event_id);
CREATE INDEX idx_work_evidence_verified_by ON work_evidence_refs(verified_by_event_id);
CREATE TRIGGER work_evidence_refs_no_delete BEFORE DELETE ON work_evidence_refs BEGIN SELECT RAISE(ABORT, 'work_evidence_refs is append-only: DELETE is forbidden'); END;
CREATE TRIGGER work_evidence_refs_guard_update BEFORE UPDATE ON work_evidence_refs
WHEN OLD.superseded_by IS NOT NULL OR NEW.superseded_by IS NULL
  OR NEW.evidence_id IS NOT OLD.evidence_id OR NEW.thread_id IS NOT OLD.thread_id OR NEW.kind IS NOT OLD.kind
  OR NEW.source_event_id IS NOT OLD.source_event_id OR NEW.source_log_seq IS NOT OLD.source_log_seq
  OR NEW.locator IS NOT OLD.locator OR NEW.content_hash IS NOT OLD.content_hash
  OR NEW.verification IS NOT OLD.verification OR NEW.verified_by_event_id IS NOT OLD.verified_by_event_id
  OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT, 'work_evidence_refs only allows marking superseded_by once'); END;

CREATE TABLE work_revision_candidates (
  candidate_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES work_threads(thread_id),
  base_revision_id TEXT,
  base_revision_no INTEGER NOT NULL DEFAULT 0 CHECK(base_revision_no >= 0),
  base_as_of_seq INTEGER NOT NULL DEFAULT 0 CHECK(base_as_of_seq >= 0),
  candidate_hash TEXT NOT NULL,
  content_json TEXT NOT NULL CHECK(json_valid(content_json)),
  origin TEXT NOT NULL,
  authority TEXT NOT NULL,
  actor TEXT,
  evidence_refs_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(evidence_refs_json)),
  source_event_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(source_event_ids_json)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','committed','rejected')),
  committed_revision_id TEXT,
  idempotency_key TEXT,
  request_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  tx_id TEXT,
  request_id TEXT
);
CREATE INDEX idx_work_candidates_thread ON work_revision_candidates(thread_id, status, created_at);
CREATE UNIQUE INDEX idx_work_candidates_idem ON work_revision_candidates(thread_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE work_revisions (
  revision_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES work_threads(thread_id),
  revision_no INTEGER NOT NULL CHECK(revision_no >= 1),
  parent_revision_id TEXT,
  supersedes_revision_id TEXT,
  superseded_by_revision_id TEXT,
  origin TEXT NOT NULL,
  authority TEXT NOT NULL,
  revision_hash TEXT NOT NULL,
  as_of_seq INTEGER NOT NULL CHECK(as_of_seq >= 0),
  content_json TEXT NOT NULL CHECK(json_valid(content_json)),
  evidence_refs_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(evidence_refs_json)),
  source_event_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(source_event_ids_json)),
  created_at TEXT NOT NULL,
  idempotency_key TEXT,
  candidate_id TEXT,
  request_hash TEXT,
  tx_id TEXT,
  request_id TEXT,
  UNIQUE(thread_id, revision_no)
);
CREATE INDEX idx_work_revisions_parent ON work_revisions(parent_revision_id);
CREATE INDEX idx_work_revisions_supersedes ON work_revisions(supersedes_revision_id);
CREATE UNIQUE INDEX idx_work_revisions_idem ON work_revisions(thread_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TRIGGER work_revisions_guard_update BEFORE UPDATE ON work_revisions
WHEN OLD.superseded_by_revision_id IS NOT NULL OR NEW.superseded_by_revision_id IS NULL
  OR NEW.revision_id IS NOT OLD.revision_id OR NEW.thread_id IS NOT OLD.thread_id OR NEW.revision_no IS NOT OLD.revision_no
  OR NEW.parent_revision_id IS NOT OLD.parent_revision_id OR NEW.supersedes_revision_id IS NOT OLD.supersedes_revision_id
  OR NEW.origin IS NOT OLD.origin OR NEW.authority IS NOT OLD.authority OR NEW.revision_hash IS NOT OLD.revision_hash
  OR NEW.as_of_seq IS NOT OLD.as_of_seq OR NEW.content_json IS NOT OLD.content_json OR NEW.evidence_refs_json IS NOT OLD.evidence_refs_json
  OR NEW.source_event_ids_json IS NOT OLD.source_event_ids_json OR NEW.created_at IS NOT OLD.created_at
  OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.candidate_id IS NOT OLD.candidate_id
  OR NEW.request_hash IS NOT OLD.request_hash OR NEW.tx_id IS NOT OLD.tx_id OR NEW.request_id IS NOT OLD.request_id
BEGIN SELECT RAISE(ABORT, 'work_revisions is immutable except one superseded_by_revision_id mark'); END;
CREATE TRIGGER work_revisions_no_delete BEFORE DELETE ON work_revisions BEGIN SELECT RAISE(ABORT, 'work_revisions is append-only: DELETE is forbidden'); END;

CREATE TABLE work_deliveries (
  delivery_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  context_epoch TEXT NOT NULL,
  context_epoch_value TEXT NOT NULL CHECK(json_valid(context_epoch_value)),
  epoch_reason TEXT,
  scope_key TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES work_threads(thread_id),
  revision_id TEXT NOT NULL REFERENCES work_revisions(revision_id),
  revision_no INTEGER NOT NULL,
  revision_hash TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('full','incremental')),
  fingerprint TEXT NOT NULL,
  material_id TEXT NOT NULL,
  text_sha256 TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('prepared','delivered','adopted','unknown','failed')),
  prepared_at TEXT NOT NULL,
  delivered_at TEXT,
  adopted_at TEXT,
  unknown_at TEXT,
  failed_at TEXT,
  updated_at TEXT NOT NULL,
  reason TEXT,
  host_message_id TEXT,
  host_request_id TEXT,
  ack_ref TEXT,
  -- K identity is (canonical scope, revision, kind): scope_key hashes the
  -- canonical scope (numeric epoch 7 and string '7' are distinct). This
  -- enforces one effective kind per scope+revision without consulting policy
  -- tables. material_id is material content identity, not a global singleton:
  -- the same card may be reserved for another session or context epoch.
  UNIQUE(scope_key, revision_id)
);
CREATE INDEX idx_work_deliveries_scope ON work_deliveries(session_id, context_epoch, state);
CREATE INDEX idx_work_deliveries_revision ON work_deliveries(revision_id);
CREATE INDEX idx_work_deliveries_thread ON work_deliveries(thread_id, updated_at);
CREATE INDEX idx_work_deliveries_material ON work_deliveries(material_id);

CREATE TABLE work_delivery_attempts (
  attempt_id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id TEXT NOT NULL REFERENCES work_deliveries(delivery_id),
  attempt_no INTEGER NOT NULL CHECK(attempt_no >= 1),
  at TEXT NOT NULL,
  event_type TEXT NOT NULL,
  authority TEXT,
  from_state TEXT,
  to_state TEXT NOT NULL,
  reason TEXT,
  host_ref_json TEXT CHECK(host_ref_json IS NULL OR json_valid(host_ref_json)),
  evidence_json TEXT CHECK(evidence_json IS NULL OR json_valid(evidence_json)),
  evidence_hash TEXT,
  digest TEXT,
  tx_id TEXT,
  request_id TEXT,
  UNIQUE(delivery_id, attempt_no)
);
CREATE INDEX idx_work_delivery_attempts_delivery ON work_delivery_attempts(delivery_id, attempt_no);
CREATE TRIGGER work_delivery_attempts_no_update BEFORE UPDATE ON work_delivery_attempts BEGIN SELECT RAISE(ABORT, 'work_delivery_attempts is append-only: UPDATE is forbidden'); END;
CREATE TRIGGER work_delivery_attempts_no_delete BEFORE DELETE ON work_delivery_attempts BEGIN SELECT RAISE(ABORT, 'work_delivery_attempts is append-only: DELETE is forbidden'); END;
CREATE TRIGGER work_delivery_attempts_sequence BEFORE INSERT ON work_delivery_attempts
WHEN NEW.attempt_no != COALESCE((SELECT MAX(attempt_no) FROM work_delivery_attempts WHERE delivery_id = NEW.delivery_id), 0) + 1
BEGIN SELECT RAISE(ABORT, 'work_delivery_attempts attempt_no must be contiguous'); END;

CREATE TABLE work_bindings (
  binding_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  workspace_key TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES work_threads(thread_id),
  status TEXT NOT NULL CHECK(status IN ('active','released')),
  bound_at TEXT NOT NULL,
  released_at TEXT,
  release_reason TEXT,
  basis_json TEXT NOT NULL CHECK(json_valid(basis_json)),
  rule_version TEXT NOT NULL,
  evidence_event_seqs_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(evidence_event_seqs_json)),
  session_context_seq INTEGER,
  thread_revision_id TEXT,
  thread_revision_no INTEGER,
  thread_as_of_seq INTEGER,
  tx_id TEXT,
  request_id TEXT
);
CREATE UNIQUE INDEX idx_work_bindings_active_thread ON work_bindings(thread_id) WHERE status = 'active';
CREATE UNIQUE INDEX idx_work_bindings_active_scope ON work_bindings(session_id, workspace_key) WHERE status = 'active';
CREATE INDEX idx_work_bindings_session ON work_bindings(session_id, workspace_key, status);
CREATE INDEX idx_work_bindings_thread ON work_bindings(thread_id, status);
CREATE TRIGGER work_bindings_no_delete BEFORE DELETE ON work_bindings BEGIN SELECT RAISE(ABORT, 'work_bindings history cannot be deleted'); END;
CREATE TRIGGER work_bindings_guard_update BEFORE UPDATE ON work_bindings
WHEN OLD.status != 'active' OR NEW.status != 'released'
  OR NEW.binding_id IS NOT OLD.binding_id OR NEW.session_id IS NOT OLD.session_id OR NEW.workspace_key IS NOT OLD.workspace_key
  OR NEW.thread_id IS NOT OLD.thread_id OR NEW.bound_at IS NOT OLD.bound_at OR NEW.basis_json IS NOT OLD.basis_json
  OR NEW.rule_version IS NOT OLD.rule_version OR NEW.evidence_event_seqs_json IS NOT OLD.evidence_event_seqs_json
  OR NEW.tx_id IS NOT OLD.tx_id OR NEW.request_id IS NOT OLD.request_id
BEGIN SELECT RAISE(ABORT, 'work_bindings only allows active -> released once'); END;

CREATE TABLE work_binding_decisions (
  decision_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  workspace_key TEXT NOT NULL,
  thread_id TEXT,
  action TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  candidates_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(candidates_json)),
  exclusions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(exclusions_json)),
  evidence_event_seqs_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(evidence_event_seqs_json)),
  session_context_seq INTEGER,
  thread_revision_id TEXT,
  thread_revision_no INTEGER,
  thread_as_of_seq INTEGER,
  reason TEXT,
  basis_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(basis_json)),
  at TEXT NOT NULL,
  tx_id TEXT,
  request_id TEXT
);
CREATE INDEX idx_work_binding_decisions_scope ON work_binding_decisions(session_id, workspace_key, at);
CREATE INDEX idx_work_binding_decisions_thread ON work_binding_decisions(thread_id, at);
CREATE TRIGGER work_binding_decisions_no_update BEFORE UPDATE ON work_binding_decisions BEGIN SELECT RAISE(ABORT, 'work_binding_decisions is append-only: UPDATE is forbidden'); END;
CREATE TRIGGER work_binding_decisions_no_delete BEFORE DELETE ON work_binding_decisions BEGIN SELECT RAISE(ABORT, 'work_binding_decisions is append-only: DELETE is forbidden'); END;
`

export const M2_MIGRATION = Object.freeze({
  version: M2_SCHEMA_VERSION,
  name: M2_MIGRATION_NAME,
  sql: SCHEMA_V2_SQL,
  checksum: sha256Hex(SCHEMA_V2_SQL),
})
