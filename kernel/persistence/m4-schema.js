/** M4 trusted governed-memory schema. Additive only; no earlier table or frozen migration is rewritten. */
import { sha256Hex } from '../event/event-log.js'
export const M4_SCHEMA_VERSION = 5
export const M4_MIGRATION_NAME = 'm5-governed-memory'
export const M4_IMMUTABLE_TABLES = Object.freeze(['m4_memory_versions','m4_rule_reviews','m4_rule_findings','m4_rule_confirmations','m4_rule_decisions','m4_candidates','m4_lifecycle_events','m4_usage_events','m4_audit_events'])
export const SCHEMA_V5_SQL = `
CREATE TABLE m4_memories (
 memory_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('preference','commitment','fact','event','experience','rule')),
 scope_kind TEXT NOT NULL CHECK(scope_kind IN ('user','workspace','project')), scope_key TEXT NOT NULL CHECK(length(trim(scope_key))>0),
 state TEXT NOT NULL CHECK(state IN ('live','superseded','withdrawn')), presence TEXT NOT NULL CHECK(presence IN ('always','retrieve','core_only')),
 activation_state TEXT CHECK(activation_state IS NULL OR activation_state IN ('pending_review','clarify','conflict','passed_staged','active','superseded','withdrawn')),
 authority TEXT NOT NULL CHECK(authority IN ('user','model_recorded')), origin TEXT NOT NULL CHECK(origin IN ('user_manual','user_dialogue','model_inferred')),
 title TEXT, summary TEXT, current_version_no INTEGER NOT NULL CHECK(current_version_no>=1), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 CHECK((kind='rule')=(activation_state IS NOT NULL)), CHECK(kind<>'rule' OR activation_state IN ('pending_review','clarify','conflict','passed_staged','active','superseded','withdrawn')), CHECK(presence<>'always' OR (kind='rule' AND state='live' AND activation_state='active'))
);
CREATE INDEX idx_m4_memories_kind_state_presence ON m4_memories(kind,state,presence,memory_id);
CREATE INDEX idx_m4_memories_scope ON m4_memories(scope_kind,scope_key,kind,state,memory_id);
CREATE TRIGGER trg_m4_memories_no_delete BEFORE DELETE ON m4_memories BEGIN SELECT RAISE(ABORT,'m4_memories cannot be physically deleted'); END;
CREATE TABLE m4_memory_versions (
 version_id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES m4_memories(memory_id), revision INTEGER NOT NULL CHECK(revision>=1), text TEXT NOT NULL, content_hash TEXT NOT NULL CHECK(length(content_hash)=64 AND content_hash NOT GLOB '*[^0-9a-f]*'), normalized_text_hash TEXT CHECK(normalized_text_hash IS NULL OR (length(normalized_text_hash)=64 AND normalized_text_hash NOT GLOB '*[^0-9a-f]*')),
 authority TEXT NOT NULL CHECK(authority IN ('user','model_recorded')), origin TEXT NOT NULL CHECK(origin IN ('user_manual','user_dialogue','model_inferred')), created_by TEXT NOT NULL, created_via TEXT, source_refs_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(source_refs_json)), metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)), created_at TEXT NOT NULL, UNIQUE(memory_id,revision)
);
CREATE INDEX idx_m4_memory_versions_memory ON m4_memory_versions(memory_id,revision DESC);
CREATE INDEX idx_m4_memory_versions_norm ON m4_memory_versions(normalized_text_hash,memory_id);
CREATE TABLE m4_rules (
 rule_id TEXT PRIMARY KEY REFERENCES m4_memories(memory_id), current_version_id TEXT NOT NULL, current_version_no INTEGER NOT NULL CHECK(current_version_no>=1), active_version_id TEXT, activation_state TEXT NOT NULL CHECK(activation_state IN ('pending_review','clarify','conflict','passed_staged','active','superseded','withdrawn')), scope_kind TEXT NOT NULL CHECK(scope_kind IN ('user','workspace','project')), scope_key TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_m4_rules_state ON m4_rules(activation_state,rule_id);
CREATE UNIQUE INDEX idx_m4_rules_one_active_per_memory ON m4_rules(active_version_id) WHERE activation_state='active';
CREATE TABLE m4_rule_versions (
 version_id TEXT PRIMARY KEY REFERENCES m4_memory_versions(version_id), rule_id TEXT NOT NULL REFERENCES m4_rules(rule_id), revision INTEGER NOT NULL CHECK(revision>=1), original_text TEXT NOT NULL, original_text_hash TEXT NOT NULL CHECK(length(original_text_hash)=64), confirmed_text TEXT, confirmed_text_hash TEXT CHECK(confirmed_text_hash IS NULL OR length(confirmed_text_hash)=64), scope_kind TEXT NOT NULL CHECK(scope_kind IN ('user','workspace','project')), scope_key TEXT NOT NULL, created_by TEXT NOT NULL, created_via TEXT, source_refs_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(source_refs_json)), created_at TEXT NOT NULL, request_id TEXT, CHECK((confirmed_text IS NULL AND confirmed_text_hash IS NULL) OR (confirmed_text IS NOT NULL AND confirmed_text_hash IS NOT NULL)), UNIQUE(rule_id,revision)
);
CREATE INDEX idx_m4_rule_versions_rule ON m4_rule_versions(rule_id,revision DESC);
CREATE TRIGGER trg_m4_rule_versions_no_delete BEFORE DELETE ON m4_rule_versions BEGIN SELECT RAISE(ABORT,'m4_rule_versions cannot be deleted'); END;
CREATE TRIGGER trg_m4_rule_versions_frozen_confirmed BEFORE UPDATE ON m4_rule_versions WHEN OLD.confirmed_text IS NOT NULL BEGIN SELECT RAISE(ABORT,'confirmed rule version text is immutable'); END;
CREATE TABLE m4_rule_reviews (
 review_id TEXT PRIMARY KEY, rule_id TEXT NOT NULL REFERENCES m4_rules(rule_id), version_id TEXT NOT NULL REFERENCES m4_rule_versions(version_id), review_no INTEGER NOT NULL CHECK(review_no>=1), status TEXT NOT NULL CHECK(status IN ('pending','pass','clarify','conflict','error')), reviewed_text_hash TEXT NOT NULL CHECK(length(reviewed_text_hash)=64), base_rules_hash TEXT NOT NULL CHECK(length(base_rules_hash)=64), input_hash TEXT, prompt_version TEXT, prompt_hash TEXT, provider TEXT, model TEXT, route TEXT, usage_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(usage_json)), finish TEXT, started_at TEXT, finished_at TEXT, latency_ms REAL CHECK(latency_ms IS NULL OR latency_ms>=0), error_code TEXT, created_at TEXT NOT NULL, UNIQUE(version_id,review_no)
);
CREATE INDEX idx_m4_reviews_version ON m4_rule_reviews(version_id,review_no DESC);
CREATE INDEX idx_m4_reviews_rule ON m4_rule_reviews(rule_id,created_at DESC);
CREATE TABLE m4_rule_findings (
 finding_id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES m4_rule_reviews(review_id), ordinal INTEGER NOT NULL CHECK(ordinal>=0), code TEXT NOT NULL, severity TEXT, message TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)), created_at TEXT NOT NULL, UNIQUE(review_id,ordinal)
);
CREATE INDEX idx_m4_findings_review ON m4_rule_findings(review_id,ordinal);
CREATE TABLE m4_rule_confirmations (
 confirmation_id TEXT PRIMARY KEY, rule_id TEXT NOT NULL REFERENCES m4_rules(rule_id), version_id TEXT NOT NULL REFERENCES m4_rule_versions(version_id), confirmed_text_hash TEXT NOT NULL CHECK(length(confirmed_text_hash)=64), action TEXT NOT NULL CHECK(action IN ('submit_initial','confirm_final','arbitrate_confirm')), confirmed_by TEXT NOT NULL, user_gesture TEXT NOT NULL CHECK(length(user_gesture)>0), request_id TEXT, request_hash TEXT, created_at TEXT NOT NULL
);
CREATE INDEX idx_m4_confirmations_version ON m4_rule_confirmations(version_id,confirmed_text_hash,action);
CREATE INDEX idx_m4_confirmations_rule ON m4_rule_confirmations(rule_id,created_at DESC);
CREATE UNIQUE INDEX idx_m4_confirmations_request ON m4_rule_confirmations(request_id) WHERE request_id IS NOT NULL;
CREATE TABLE m4_rule_decisions (
 decision_id TEXT PRIMARY KEY, rule_id TEXT NOT NULL REFERENCES m4_rules(rule_id), version_id TEXT NOT NULL REFERENCES m4_rule_versions(version_id), review_id TEXT, finding_id TEXT, choice TEXT, target_rule_id TEXT, reason TEXT, decided_by TEXT NOT NULL, resolved INTEGER NOT NULL DEFAULT 1 CHECK(resolved IN (0,1)), created_at TEXT NOT NULL
);
CREATE INDEX idx_m4_decisions_version ON m4_rule_decisions(version_id,resolved,created_at);
CREATE TABLE m4_pins (
 pin_id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES m4_memories(memory_id), active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)), pin_class TEXT NOT NULL CHECK(pin_class IN ('user','model_auto','legacy_projected')), pinned_by TEXT NOT NULL, pin_source TEXT NOT NULL, pin_reason TEXT, pinned_at TEXT NOT NULL, released_at TEXT, released_by TEXT, release_reason TEXT, release_via TEXT, created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_m4_pins_active_memory ON m4_pins(memory_id) WHERE active=1;
CREATE INDEX idx_m4_pins_memory ON m4_pins(memory_id,pinned_at DESC);
CREATE INDEX idx_m4_pins_class ON m4_pins(pin_class,pin_source,active);
CREATE INDEX idx_m4_pins_source ON m4_pins(pin_source,pinned_at DESC);
CREATE TABLE m4_candidates (
 candidate_id TEXT PRIMARY KEY, source_tool_call_id TEXT NOT NULL, raw_args_hash TEXT NOT NULL CHECK(length(raw_args_hash)=64), raw_args_json TEXT NOT NULL CHECK(json_valid(raw_args_json)), session_id TEXT, workspace_key TEXT, thread_id TEXT, project_key TEXT, turn_id TEXT, actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('on','shadow')), proposed_kind TEXT, scope_kind TEXT, scope_key TEXT, normalized_text TEXT, normalized_text_hash TEXT, title TEXT, summary TEXT, reason TEXT, reject_code TEXT, outcome TEXT NOT NULL CHECK(outcome IN ('auto_pinned','created_unpinned','registered_pending_rule','shadow_would_auto_pin','rejected','duplicate_noop','recorded_unpinned','accepted')), memory_id TEXT, rule_id TEXT, version_id TEXT, pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)), duplicate_of TEXT, policy_version TEXT, policy_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(policy_json)), validation_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(validation_json)), created_at TEXT NOT NULL, UNIQUE(source_tool_call_id,raw_args_hash)
);
CREATE INDEX idx_m4_candidates_auto_pin_rate ON m4_candidates(actor_kind,outcome,pinned,session_id,created_at);
CREATE INDEX idx_m4_candidates_session_turn_rate ON m4_candidates(session_id,turn_id,outcome,pinned,created_at);
CREATE INDEX idx_m4_candidates_memory ON m4_candidates(memory_id,created_at);
CREATE TABLE m4_derived_state (memory_id TEXT PRIMARY KEY REFERENCES m4_memories(memory_id), temperature TEXT NOT NULL DEFAULT 'cold' CHECK(temperature IN ('hot','warm','cold')), visibility TEXT NOT NULL DEFAULT 'visible' CHECK(visibility IN ('visible','hidden')), computed_at TEXT NOT NULL, reason TEXT, details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)));
CREATE TABLE m4_policy_runs (run_id TEXT PRIMARY KEY, policy_version TEXT NOT NULL, actor_kind TEXT, actor_id TEXT, subject_kind TEXT, subject_id TEXT, decision TEXT, reason TEXT, created_at TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)));
CREATE TABLE m4_policy_decisions (decision_id TEXT PRIMARY KEY, run_id TEXT, subject_kind TEXT, subject_id TEXT, decision TEXT NOT NULL, reason TEXT, rule_id TEXT, created_at TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)));
CREATE TABLE m4_lifecycle_events (event_id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES m4_memories(memory_id), event_type TEXT NOT NULL, from_state TEXT, to_state TEXT, actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL, reason TEXT, request_id TEXT, created_at TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)));
CREATE INDEX idx_m4_lifecycle_memory ON m4_lifecycle_events(memory_id,created_at,event_id);
CREATE TABLE m4_usage_events (usage_id TEXT PRIMARY KEY, scope TEXT NOT NULL CHECK(scope IN ('rule_review','rule_polish','nomination','other')), provider TEXT, model TEXT, started_at TEXT, finished_at TEXT, latency_ms REAL CHECK(latency_ms IS NULL OR latency_ms>=0), status TEXT NOT NULL CHECK(status IN ('ok','error','timeout','cancelled')), error_code TEXT, input_tokens INTEGER CHECK(input_tokens IS NULL OR input_tokens>=0), output_tokens INTEGER CHECK(output_tokens IS NULL OR output_tokens>=0), total_tokens INTEGER CHECK(total_tokens IS NULL OR total_tokens>=0), rule_id TEXT, review_id TEXT, memory_id TEXT, actor_kind TEXT, actor_id TEXT, created_at TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)));
CREATE INDEX idx_m4_usage_scope ON m4_usage_events(scope,created_at,usage_id);
CREATE TABLE m4_erase_requests (erase_id TEXT PRIMARY KEY, memory_id TEXT NOT NULL REFERENCES m4_memories(memory_id), requested_by TEXT NOT NULL, reason TEXT, status TEXT NOT NULL CHECK(status IN ('requested','pin_released','scrubbed','rejected','cancelled')), requested_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT, details_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details_json)));
CREATE TABLE m4_audit_events (audit_id TEXT PRIMARY KEY, ts TEXT NOT NULL, actor_kind TEXT NOT NULL, actor_id TEXT NOT NULL, action TEXT NOT NULL, target_kind TEXT NOT NULL, target_id TEXT, version_id TEXT, request_id TEXT, detail_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(detail_json)), record_hash TEXT NOT NULL CHECK(length(record_hash)=64));
CREATE INDEX idx_m4_audit_target ON m4_audit_events(target_kind,target_id,ts,audit_id);
CREATE INDEX idx_m4_audit_action ON m4_audit_events(action,ts,audit_id);
INSERT INTO m4_derived_state(memory_id,temperature,visibility,computed_at) SELECT memory_id,'cold','visible',strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM m4_memories WHERE 1=0;
`
const im = (table) => `CREATE TRIGGER trg_${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'${table} is append-only'); END;\nCREATE TRIGGER trg_${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'${table} is append-only'); END;`
export const SCHEMA_V5_TRIGGERS_SQL = M4_IMMUTABLE_TABLES.map(im).join('\n') + `\nCREATE TRIGGER trg_m4_rule_versions_no_delete2 BEFORE DELETE ON m4_rule_versions BEGIN SELECT RAISE(ABORT,'m4_rule_versions cannot be deleted'); END;\n`
export const SCHEMA_V5_FULL_SQL = SCHEMA_V5_SQL + '\n' + SCHEMA_V5_TRIGGERS_SQL
// Pure schema descriptor: migrations.js can import this without cycling through
// m4-migrations.js (which imports the migration runner).
export const M4_MIGRATION_CHECKSUM = sha256Hex(SCHEMA_V5_FULL_SQL)
export const M4_MIGRATION = Object.freeze({ version: M4_SCHEMA_VERSION, name: M4_MIGRATION_NAME, sql: SCHEMA_V5_FULL_SQL, checksum: M4_MIGRATION_CHECKSUM })
