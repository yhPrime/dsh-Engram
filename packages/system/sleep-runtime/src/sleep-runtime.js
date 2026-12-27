// plan: K6 sleep-runtime core - completed batches after a persistent cursor, single-flight lock,
// idempotent draft/candidate writes, per-item savepoint isolation, governance run model/usage audit.
import { createHash, randomUUID } from 'node:crypto';

export class SleepRuntimeError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'SleepRuntimeError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const SLEEP_TRIGGERS = Object.freeze(['manual', 'silence', 'session-end', 'scheduled', 'timer']);
export const SLEEP_DEFAULTS = Object.freeze({ defaultLimit: 20, maxLimit: 100, leaseMs: 1800000, admissionMaxPerRun: 1, admissionMaxPendingDrafts: 20 });
const ADMISSION_POLICY_VERSION = 'skill-admission-v1';
const ADMISSION_POLICIES = Object.freeze({ quality: 'skill-quality-v1', gate: 'skill-gate-v1', semantic: 'skill-semantic-v1', evidence: 'skill-execution-evidence-v1' });
const ADMISSION_STAT_KEYS = Object.freeze({ admitted: 'admitted', rejected: 'rejected', 'needs-evidence': 'needsEvidence', duplicate: 'duplicate', 'gray-band': 'grayBand', 'semantic-unavailable': 'semanticUnavailable', disabled: 'disabled', parked: 'parked' });
function emptyAdmissionStats() { return { admitted: 0, rejected: 0, needsEvidence: 0, duplicate: 0, grayBand: 0, semanticUnavailable: 0, disabled: 0, parked: 0 }; }
export const SLEEP_SWITCHES = Object.freeze([
  Object.freeze({ id: 'sleep.runtime', title: '睡眠整理', owner: 'sleep-runtime', group: '知识处理/睡眠整理', default: true, effect: Object.freeze({ frontend: 'controls.sleep.runtime', backend: 'sleep-runtime.enabled' }) }),
]);
const KINDS = new Set(['memory', 'experience', 'skill']);
const USAGE_FIELDS = ['inputTokens', 'outputTokens', 'totalTokens', 'cost'];

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function nowIso(now) { return new Date(now).toISOString(); }
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}
function normalizeUsage(usage) {
  if (usage === undefined) return {};
  if (!isPlainObject(usage)) throw new Error('extractor usage must be an object');
  const out = {};
  for (const field of USAGE_FIELDS) {
    const value = usage[field];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('usage.' + field + ' must be a finite non-negative number');
    out[field] = value;
  }
  return out;
}
function addUsage(total, usage) { for (const [key, value] of Object.entries(usage)) total[key] = (total[key] ?? 0) + value; return total; }
function errorInfo(error) {
  return { code: error && typeof error.code === 'string' ? error.code : 'SLEEP_ITEM_FAILED', message: error && error.message ? String(error.message) : String(error) };
}

export class SleepRuntime {
  #store; #governance; #switches; #memory; #experience; #skill; #index; #source; #extractor; #now; #leaseMs; #defaultLimit; #admissionMaxPerRun; #admissionMaxPendingDrafts;
  #maxLimit = SLEEP_DEFAULTS.maxLimit;

  constructor({ store, governance, switches, memoryPack, experiencePack, skillPack, indexEngine, source, extractor, now = Date.now, leaseMs = SLEEP_DEFAULTS.leaseMs, defaultLimit = SLEEP_DEFAULTS.defaultLimit, admissionMaxPerRun = SLEEP_DEFAULTS.admissionMaxPerRun, admissionMaxPendingDrafts = SLEEP_DEFAULTS.admissionMaxPendingDrafts }) {
    if (!store || typeof store.transaction !== 'function' || typeof store.exec !== 'function' || typeof store.get !== 'function' || typeof store.all !== 'function') throw new SleepRuntimeError('SLEEP_INVALID', 'SleepRuntime needs sqliteStore');
    if (!governance || typeof governance.startRun !== 'function' || typeof governance.finishRun !== 'function') throw new SleepRuntimeError('SLEEP_INVALID', 'SleepRuntime needs governance');
    if (!switches || typeof switches.isEnabled !== 'function') throw new SleepRuntimeError('SLEEP_INVALID', 'SleepRuntime needs featureSwitches');
    if (!memoryPack || typeof memoryPack.capture !== 'function' || !experiencePack || typeof experiencePack.capture !== 'function' || !skillPack || typeof skillPack.admitCandidate !== 'function') throw new SleepRuntimeError('SLEEP_INVALID', 'SleepRuntime needs the three default domain packs');
    if (indexEngine !== undefined && indexEngine !== null && typeof indexEngine.rebuild !== 'function') throw new SleepRuntimeError('SLEEP_INVALID', 'indexEngine must expose rebuild');
    if (typeof now !== 'function') throw new SleepRuntimeError('SLEEP_INVALID', 'now must be a function');
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) throw new SleepRuntimeError('SLEEP_INVALID', 'leaseMs must be a positive integer');
    if (!Number.isSafeInteger(defaultLimit) || defaultLimit < 1 || defaultLimit > SLEEP_DEFAULTS.maxLimit) throw new SleepRuntimeError('SLEEP_INVALID', 'defaultLimit must be 1..' + SLEEP_DEFAULTS.maxLimit);
    if (!Number.isSafeInteger(admissionMaxPerRun) || admissionMaxPerRun < 1) throw new SleepRuntimeError('SLEEP_INVALID', 'admissionMaxPerRun must be a positive integer');
    if (!Number.isSafeInteger(admissionMaxPendingDrafts) || admissionMaxPendingDrafts < 1) throw new SleepRuntimeError('SLEEP_INVALID', 'admissionMaxPendingDrafts must be a positive integer');
    this.#admissionMaxPerRun = admissionMaxPerRun; this.#admissionMaxPendingDrafts = admissionMaxPendingDrafts;
    this.#store = store; this.#governance = governance; this.#switches = switches;
    this.#memory = memoryPack; this.#experience = experiencePack; this.#skill = skillPack; this.#index = indexEngine ?? null;
    this.#source = source ?? null; this.#extractor = extractor ?? null; this.#now = now; this.#leaseMs = leaseMs; this.#defaultLimit = defaultLimit;
    this.#ensureTables();
  }

  #ensureTables() {
    this.#store.exec('CREATE TABLE IF NOT EXISTS engram_sleep_cursors (source_id TEXT PRIMARY KEY, cursor TEXT NOT NULL, updated_at TEXT NOT NULL)');
    this.#store.exec('CREATE TABLE IF NOT EXISTS engram_sleep_batches (source_id TEXT NOT NULL, batch_id TEXT NOT NULL, cursor TEXT NOT NULL, items_total INTEGER NOT NULL, items_created INTEGER NOT NULL, items_duplicate INTEGER NOT NULL, items_failed INTEGER NOT NULL, processed_at TEXT NOT NULL, PRIMARY KEY (source_id, batch_id))');
    this.#store.exec('CREATE TABLE IF NOT EXISTS engram_sleep_items (source_id TEXT NOT NULL, batch_id TEXT NOT NULL, item_index INTEGER NOT NULL, kind TEXT, status TEXT NOT NULL, node_id TEXT, dedupe_key TEXT, error_code TEXT, error_message TEXT, created_at TEXT NOT NULL, PRIMARY KEY (source_id, batch_id, item_index))');
    this.#store.exec('CREATE TABLE IF NOT EXISTS engram_sleep_dedupe (dedupe_key TEXT PRIMARY KEY, source_id TEXT NOT NULL, batch_id TEXT NOT NULL, item_index INTEGER NOT NULL, kind TEXT NOT NULL, node_id TEXT NOT NULL, created_at TEXT NOT NULL)');
    this.#store.exec('CREATE TABLE IF NOT EXISTS engram_sleep_locks (lock_name TEXT PRIMARY KEY, owner TEXT NOT NULL, acquired_at TEXT NOT NULL, expires_at TEXT NOT NULL)');
    this.#store.exec('CREATE TABLE IF NOT EXISTS engram_sleep_admission_reports (source_id TEXT NOT NULL, batch_id TEXT NOT NULL, item_index INTEGER NOT NULL, decision TEXT NOT NULL, reasons_json TEXT NOT NULL, policy_version TEXT NOT NULL, policies_json TEXT NOT NULL, existing_id TEXT, created_at TEXT NOT NULL, PRIMARY KEY(source_id, batch_id, item_index))');
  }

  #requireEnabled() { if (!this.#switches.isEnabled('sleep.runtime')) throw new SleepRuntimeError('SLEEP_FEATURE_DISABLED', 'sleep.runtime is disabled'); }
  #cursorOf(sourceId) { const row = this.#store.get('SELECT cursor FROM engram_sleep_cursors WHERE source_id = ?', sourceId); return row === undefined ? null : row.cursor; }
  #lockRow() { const row = this.#store.get("SELECT owner, expires_at FROM engram_sleep_locks WHERE lock_name = 'sleep'"); return row === undefined ? null : row; }
  #tryAcquire(owner) {
    const now = this.#now();
    return this.#store.transaction(() => {
      const existing = this.#lockRow();
      if (existing && existing.expires_at > nowIso(now)) return false;
      this.#store.run("INSERT INTO engram_sleep_locks(lock_name, owner, acquired_at, expires_at) VALUES ('sleep', ?, ?, ?) ON CONFLICT(lock_name) DO UPDATE SET owner = excluded.owner, acquired_at = excluded.acquired_at, expires_at = excluded.expires_at", owner, nowIso(now), nowIso(now + this.#leaseMs));
      return true;
    });
  }
  #renewLock(owner) {
    const result = this.#store.run("UPDATE engram_sleep_locks SET expires_at = ? WHERE lock_name = 'sleep' AND owner = ?", nowIso(this.#now() + this.#leaseMs), owner);
    if (!result || result.changes !== 1) throw new SleepRuntimeError('SLEEP_LOCK_LOST', 'sleep lock is no longer owned by this run', { owner });
  }
  #releaseLock(owner) { this.#store.run("DELETE FROM engram_sleep_locks WHERE lock_name = 'sleep' AND owner = ?", owner); }

  status() {
    const enabled = this.#switches.isEnabled('sleep.runtime');
    const lock = this.#lockRow();
    return Object.freeze({
      enabled,
      sourceConfigured: Boolean(this.#source && typeof this.#source.listCompleted === 'function'),
      extractorConfigured: Boolean(this.#extractor && typeof this.#extractor.extract === 'function'),
      leaseMs: this.#leaseMs, defaultLimit: this.#defaultLimit,
      triggers: SLEEP_TRIGGERS,
      lock: lock ? { held: lock.expires_at > nowIso(this.#now()), expiresAt: lock.expires_at } : { held: false },
    });
  }

  getCursor(sourceId = 'session') {
    this.#requireEnabled();
    if (!text(sourceId)) throw new SleepRuntimeError('SLEEP_INVALID', 'sourceId must be a non-empty string');
    return this.#cursorOf(sourceId);
  }

  /** Read-only provenance for a skill node referenced by sleep items. Never writes; null when no sleep item references the node. */
  skillProvenance(nodeId) {
    if (!text(nodeId)) throw new SleepRuntimeError('SLEEP_INVALID', 'nodeId must be a non-empty string');
    const row = this.#store.get("SELECT source_id, batch_id, item_index, kind, status, node_id, dedupe_key, created_at FROM engram_sleep_items WHERE node_id = ? AND kind = 'skill' ORDER BY created_at ASC, batch_id ASC, item_index ASC LIMIT 1", nodeId);
    if (!row) return null;
    return Object.freeze({ origin: 'sleep', nodeId: row.node_id, sourceId: row.source_id, batchId: row.batch_id, itemIndex: row.item_index, kind: row.kind, status: row.status, dedupeKey: row.dedupe_key ?? null, createdAt: row.created_at });
  }

  #recordFailure(sourceId, batchId, itemIndex, kind, error, dedupeKey, createdAt) {
    const info = errorInfo(error);
    this.#store.run('INSERT OR REPLACE INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', sourceId, batchId, itemIndex, kind ?? 'unknown', 'failed', null, dedupeKey ?? null, info.code, info.message, createdAt);
  }

  #recordAdmissionReport(sourceId, batchId, itemIndex, outcome, existingId, createdAt) {
    const reasons = Array.isArray(outcome.reasons) ? outcome.reasons.map(String) : [];
    const policies = outcome.policies && isPlainObject(outcome.policies) ? outcome.policies : ADMISSION_POLICIES;
    const policyVersion = typeof outcome.policyVersion === 'string' && outcome.policyVersion.length > 0 ? outcome.policyVersion : ADMISSION_POLICY_VERSION;
    this.#store.run('INSERT OR REPLACE INTO engram_sleep_admission_reports(source_id,batch_id,item_index,decision,reasons_json,policy_version,policies_json,existing_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)', sourceId, batchId, itemIndex, outcome.decision, JSON.stringify(reasons), policyVersion, JSON.stringify(policies), existingId ?? null, createdAt);
    return { reasons, policies, policyVersion };
  }
  #attachDistilledEvidence(nodeId, distill, sourceKey) {
    const sources = Array.isArray(distill.sources) && distill.sources.length > 0
      ? distill.sources
      : [{ sourceRef: distill.sourceRef, excerpt: distill.excerpt, independenceKey: distill.independenceKey }];
    for (const source of sources.slice(0, 8)) {
      const key = sha256(sourceKey + ':source:' + String(source.sourceRef ?? source.sourceRefHash ?? ''));
      const evidenceSourceId = 'experience-source:' + key;
      if (typeof this.#experience.addSource === 'function') {
        try { this.#experience.addSource({ id: evidenceSourceId, kind: 'conversation', uri: 'sleep://' + evidenceSourceId, title: 'sleep distilled experience source' }); }
        catch (error) { if (!error || error.code !== 'GOVERNANCE_DUPLICATE') throw error; }
      }
      if (typeof this.#experience.attachEvidence === 'function') {
        try {
          this.#experience.attachEvidence({
            id: 'experience-evidence:' + sha256(key + ':supports:' + nodeId), nodeId, sourceId: evidenceSourceId,
            stance: 'supports', independenceKey: source.independenceKey ?? distill.independenceKey, excerpt: source.excerpt ?? distill.excerpt, actor: 'sleep-runtime',
          });
        } catch (error) { if (!error || error.code !== 'GOVERNANCE_DUPLICATE') throw error; }
      }
    }
  }

  #storeItem(sourceId, batchId, itemIndex, item, admissionState, batch = undefined) {
    if (!isPlainObject(item)) throw new SleepRuntimeError('SLEEP_ITEM_FAILED', 'item must be an object');
    const c = { ...item };
    if (!KINDS.has(c.kind)) throw new SleepRuntimeError('SLEEP_ITEM_FAILED', 'unknown item kind: ' + String(c.kind));
    if (!isPlainObject(c.data)) throw new SleepRuntimeError('SLEEP_ITEM_FAILED', 'item.data must be an object');
    if (c.dedupeKey !== undefined && !text(c.dedupeKey)) throw new SleepRuntimeError('SLEEP_ITEM_FAILED', 'dedupeKey must be a non-empty string');
    let dedupeKey;
    if (c.dedupeKey !== undefined) dedupeKey = c.dedupeKey;
    else {
      let canonical;
      try { canonical = canonicalJson(c.data); } catch (error) { throw new SleepRuntimeError('SLEEP_ITEM_FAILED', 'item data is not canonicalizable: ' + error.message); }
      let distillOn = false;
      if (c.kind === 'experience') { try { distillOn = this.#switches.isEnabled('experience.distill') === true; } catch { distillOn = false; } }
      if (distillOn) {
        const sourceIdentity = JSON.stringify([c.sourceRef ?? null, ...(Array.isArray(c.sourceRefs) ? c.sourceRefs : [])]);
        dedupeKey = sha256(c.kind + '\0' + canonical + '\0' + sourceIdentity);
      } else dedupeKey = sha256(c.kind + '\0' + canonical);
    }
    const seen = this.#store.get('SELECT node_id, kind FROM engram_sleep_dedupe WHERE dedupe_key = ?', dedupeKey);
    if (seen) {
      this.#store.run('INSERT OR REPLACE INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', sourceId, batchId, itemIndex, c.kind, 'duplicate', seen.node_id, dedupeKey, null, null, nowIso(this.#now()));
      return { status: 'duplicate', nodeId: seen.node_id };
    }
    const createdAt = nowIso(this.#now());
    if (c.kind === 'skill') {
      // M7.2b1: automatic skill candidates never call draft() directly. Rate/backpressure
      // decisions are taken before admitCandidate; only an admitted outcome reaches dedupe.
      let outcome;
      let admissionEnabled = false;
      try { admissionEnabled = this.#switches.isEnabled('skill.admission'); } catch { admissionEnabled = false; }
      if (!admissionEnabled) {
        outcome = { decision: 'disabled', reasons: ['skill.admission-disabled'], policyVersion: ADMISSION_POLICY_VERSION, policies: ADMISSION_POLICIES };
      } else if (admissionState.admitted >= this.#admissionMaxPerRun) {
        outcome = { decision: 'parked', reasons: ['per-run-cap'], policyVersion: ADMISSION_POLICY_VERSION, policies: ADMISSION_POLICIES };
      } else {
        const drafts = typeof this.#skill.list === 'function' ? this.#skill.list({ state: 'draft' }) : [];
        if (!Array.isArray(drafts)) throw new SleepRuntimeError('SLEEP_ADMISSION_INVALID', 'skill list must return an array');
        if (drafts.length >= this.#admissionMaxPendingDrafts) {
          outcome = { decision: 'parked', reasons: ['backpressure'], policyVersion: ADMISSION_POLICY_VERSION, policies: ADMISSION_POLICIES };
        } else {
          const candidateData = { ...c.data };
          const evidenceSourceIds = c.evidenceSourceIds !== undefined ? c.evidenceSourceIds : candidateData.evidenceSourceIds;
          outcome = this.#skill.admitCandidate({ ...candidateData, evidenceSourceIds }, {
            actor: 'sleep-runtime',
            reason: 'sleep:' + sourceId + '/' + batchId + '#' + itemIndex,
            provenance: { sourceId, batchId, itemIndex },
          });
          if (!outcome || typeof outcome !== 'object' || typeof outcome.decision !== 'string' || !Object.prototype.hasOwnProperty.call(ADMISSION_STAT_KEYS, outcome.decision)) {
            throw new SleepRuntimeError('SLEEP_ADMISSION_INVALID', 'skill admission returned an invalid decision');
          }
        }
      }
      if (outcome.decision === 'admitted') {
        if (!text(outcome.nodeId)) throw new SleepRuntimeError('SLEEP_ADMISSION_INVALID', 'admitted skill has no nodeId');
        this.#store.run('INSERT INTO engram_sleep_dedupe(dedupe_key,source_id,batch_id,item_index,kind,node_id,created_at) VALUES (?,?,?,?,?,?,?)', dedupeKey, sourceId, batchId, itemIndex, c.kind, outcome.nodeId, createdAt);
        this.#recordAdmissionReport(sourceId, batchId, itemIndex, outcome, null, createdAt);
        this.#store.run('INSERT OR REPLACE INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', sourceId, batchId, itemIndex, c.kind, 'created', outcome.nodeId, dedupeKey, null, null, createdAt);
        admissionState.admitted += 1;
        return { status: 'created', nodeId: outcome.nodeId, admissionDecision: 'admitted' };
      }
      const report = this.#recordAdmissionReport(sourceId, batchId, itemIndex, outcome, outcome.existingId ?? null, createdAt);
      const errorCode = 'SKILL_ADMISSION_' + outcome.decision.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
      const rawMessage = JSON.stringify({ reasons: report.reasons, policyVersion: report.policyVersion, policies: report.policies });
      const errorMessage = rawMessage.length > 1200 ? rawMessage.slice(0, 1200) : rawMessage;
      this.#store.run('INSERT OR REPLACE INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', sourceId, batchId, itemIndex, c.kind, 'admission:' + outcome.decision, null, dedupeKey, errorCode, errorMessage, createdAt);
      return { status: 'admission', decision: outcome.decision };
    }
    let node;
    let distill = null;
    if (c.kind === 'experience') {
      let distillEnabled = false;
      try { distillEnabled = this.#switches.isEnabled('experience.distill') === true; } catch { distillEnabled = false; }
      if (distillEnabled) {
        if (typeof this.#experience.assessDistill !== 'function') {
          const outcome = { decision: 'reject', reasons: ['distill-assessor-unavailable'], policyVersion: 'experience-distill-v1', route: null };
          this.#recordAdmissionReport(sourceId, batchId, itemIndex, outcome, null, createdAt);
          this.#store.run('INSERT OR REPLACE INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', sourceId, batchId, itemIndex, c.kind, 'admission:reject', null, dedupeKey, 'EXPERIENCE_DISTILL_REJECT', JSON.stringify({ reasons: outcome.reasons, policyVersion: outcome.policyVersion }), createdAt);
          return { status: 'admission', decision: 'reject' };
        }
        const eventId = 'sleep:' + sourceId + ':' + batchId + ':' + String(itemIndex);
        const plainBatch = isPlainObject(batch) ? batch : { id: batchId };
        const assessed = this.#experience.assessDistill(c, {
          batch: plainBatch, eventId, sessionId: text(batch.sessionId) ? batch.sessionId : sourceId,
          sourceRef: c.sourceRef, sourceRefs: Array.isArray(c.sourceRefs) ? c.sourceRefs : undefined,
          excerpt: c.excerpt ?? undefined, sourceRole: c.sourceRole ?? undefined, excerptRole: c.excerptRole ?? undefined,
        });
        if (assessed && assessed.decision === 'merge') {
          let target = null;
          try { if (typeof this.#experience.get === 'function') target = this.#experience.get(assessed.mergeTargetId); } catch { target = null; }
          if (!target || target.state !== 'candidate' || target.typeId !== 'experience.lesson') {
            const outcome = { decision: 'needs-evidence', reasons: ['merge-target-invalid'], policyVersion: assessed.policyVersion ?? 'experience-distill-v1', route: null };
            const report = this.#recordAdmissionReport(sourceId, batchId, itemIndex, outcome, null, createdAt);
            this.#store.run('INSERT OR REPLACE INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', sourceId, batchId, itemIndex, c.kind, 'admission:needs-evidence', null, dedupeKey, 'EXPERIENCE_DISTILL_NEEDS_EVIDENCE', JSON.stringify({ reasons: report.reasons, policyVersion: report.policyVersion }), createdAt);
            return { status: 'admission', decision: 'needs-evidence' };
          }
          const mergeKey = sha256('sleep:' + sourceId + ':' + batchId + ':' + String(itemIndex) + ':' + String(assessed.sourceRef));
          this.#attachDistilledEvidence(target.id, assessed, mergeKey);
          this.#store.run('INSERT INTO engram_sleep_dedupe(dedupe_key,source_id,batch_id,item_index,kind,node_id,created_at) VALUES (?,?,?,?,?,?,?)', dedupeKey, sourceId, batchId, itemIndex, c.kind, target.id, createdAt);
          const outcome = { decision: 'merge', reasons: ['merged-evidence-into-existing-candidate'], policyVersion: assessed.policyVersion, route: null };
          const report = this.#recordAdmissionReport(sourceId, batchId, itemIndex, outcome, target.id, createdAt);
          this.#store.run('INSERT OR REPLACE INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', sourceId, batchId, itemIndex, c.kind, 'admission:merge', target.id, dedupeKey, 'EXPERIENCE_DISTILL_MERGE', JSON.stringify({ reasons: report.reasons, policyVersion: report.policyVersion, route: null }).slice(0, 1200), createdAt);
          return { status: 'admission', decision: 'merge' };
        }
        if (!assessed || assessed.decision !== 'accept') {
          const decision = assessed && typeof assessed.decision === 'string' ? assessed.decision : 'reject';
          const outcome = { decision, reasons: assessed && Array.isArray(assessed.reasons) ? assessed.reasons : ['distill-invalid'], policyVersion: assessed && assessed.policyVersion ? assessed.policyVersion : 'experience-distill-v1', route: assessed && assessed.route ? assessed.route : null };
          const report = this.#recordAdmissionReport(sourceId, batchId, itemIndex, outcome, null, createdAt);
          const rawMessage = JSON.stringify({ reasons: report.reasons, policyVersion: report.policyVersion, route: outcome.route });
          this.#store.run('INSERT OR REPLACE INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', sourceId, batchId, itemIndex, c.kind, 'admission:' + decision, null, dedupeKey, 'EXPERIENCE_DISTILL_' + decision.toUpperCase().replace(/[^A-Z0-9]+/g, '_'), rawMessage.slice(0, 1200), createdAt);
          return { status: 'admission', decision };
        }
        distill = assessed;
      }
    }
    if (c.kind === 'memory') node = this.#memory.capture(c.data);
    else if (c.kind === 'experience' && distill !== null) {
      try {
        node = this.#experience.capture(distill.data);
        const sourceKey = sha256('sleep:' + sourceId + ':' + batchId + ':' + String(itemIndex) + ':' + distill.sourceRef);
        this.#attachDistilledEvidence(node.id, distill, sourceKey);
        const realOutcome = (c.observedOutcome === 'helped' || c.observedOutcome === 'hurt')
          && (c.outcomeObserved === true || text(c.outcomeSourceRef) || c.outcomeSource === 'tool-result') ? c.observedOutcome : null;
        if (realOutcome !== null && typeof this.#experience.recordOutcome === 'function') {
          try {
            this.#experience.recordOutcome({
              id: 'experience-feedback:' + sha256(sourceKey + ':outcome:' + node.id), nodeId: node.id, outcome: realOutcome,
              actor: 'sleep-runtime', note: 'observed-outcome:' + realOutcome, reason: 'sleep-distill:' + sourceKey.slice(0, 16),
            });
          } catch (error) { if (!error || error.code !== 'GOVERNANCE_DUPLICATE') throw error; }
        }
      } catch (error) {
        if (error && (error.code === 'EXPERIENCE_FEATURE_DISABLED' || error.code === 'EXPERIENCE_INVALID')) throw error;
        throw error;
      }
    }
    else node = this.#experience.capture(c.data);
    this.#store.run('INSERT INTO engram_sleep_dedupe(dedupe_key,source_id,batch_id,item_index,kind,node_id,created_at) VALUES (?,?,?,?,?,?,?)', dedupeKey, sourceId, batchId, itemIndex, c.kind, node.id, createdAt);
    this.#store.run('INSERT OR REPLACE INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', sourceId, batchId, itemIndex, c.kind, 'created', node.id, dedupeKey, null, null, createdAt);
    return { status: 'created', nodeId: node.id };
  }

  #processBatch(sourceId, batch, items, admissionState) {
    const counts = { total: items.length, created: 0, duplicates: 0, failed: 0, admission: emptyAdmissionStats() }; const now = nowIso(this.#now());
    this.#store.transaction(() => {
      for (let i = 0; i < items.length; i += 1) {
        const raw = items[i];
        try {
          this.#store.transaction(() => {
            const item = isPlainObject(raw) ? { ...raw } : raw;
            const outcome = this.#storeItem(sourceId, batch.id, i, item, admissionState, batch);
            if (outcome.status === 'created') { counts.created += 1; if (outcome.admissionDecision) { const key = ADMISSION_STAT_KEYS[outcome.admissionDecision]; if (key) counts.admission[key] += 1; } }
            else if (outcome.status === 'duplicate') counts.duplicates += 1;
            else if (outcome.status === 'admission') { const key = ADMISSION_STAT_KEYS[outcome.decision]; if (key) counts.admission[key] += 1; }
          });
        } catch (error) {
          counts.failed += 1;
          let kind = null; let dedupeKey = null;
          try { if (raw && typeof raw === 'object') { kind = raw.kind; if (typeof raw.dedupeKey === 'string' && raw.dedupeKey.length > 0) dedupeKey = raw.dedupeKey; } } catch {}
          this.#recordFailure(sourceId, batch.id, i, kind, error, dedupeKey, now);
        }
      }
      this.#store.run('INSERT INTO engram_sleep_batches(source_id,batch_id,cursor,items_total,items_created,items_duplicate,items_failed,processed_at) VALUES (?,?,?,?,?,?,?,?)', sourceId, batch.id, batch.cursor, counts.total, counts.created, counts.duplicates, counts.failed, now);
      this.#store.run('INSERT INTO engram_sleep_cursors(source_id,cursor,updated_at) VALUES (?,?,?) ON CONFLICT(source_id) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at', sourceId, batch.cursor, now);
    });
    return counts;
  }

  #emptyStats() {
    return { batches: [], items: { total: 0, created: 0, duplicates: 0, failed: 0 }, admission: emptyAdmissionStats(), models: [], usage: {}, index: null };
  }
  #addModels(stats, model) { if (typeof model === 'string' && model.length > 0 && !stats.models.includes(model)) stats.models.push(model); }

  async run(input = {}) {
    this.#requireEnabled();
    if (!isPlainObject(input)) throw new SleepRuntimeError('SLEEP_INVALID', 'run input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!['trigger', 'sourceId', 'limit'].includes(key)) throw new SleepRuntimeError('SLEEP_INVALID', 'unknown run field: ' + key);
    if (!SLEEP_TRIGGERS.includes(c.trigger)) throw new SleepRuntimeError('SLEEP_INVALID', 'trigger must be one of ' + SLEEP_TRIGGERS.join(', '));
    const sourceId = c.sourceId === undefined ? 'session' : c.sourceId;
    if (!text(sourceId)) throw new SleepRuntimeError('SLEEP_INVALID', 'sourceId must be a non-empty string');
    const limit = c.limit === undefined ? this.#defaultLimit : c.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > this.#maxLimit) throw new SleepRuntimeError('SLEEP_INVALID', 'limit must be an integer 1..' + this.#maxLimit);
    if (!this.#source || typeof this.#source.listCompleted !== 'function') throw new SleepRuntimeError('SLEEP_SOURCE_UNAVAILABLE', 'no completed-session source is configured');
    if (!this.#extractor || typeof this.#extractor.extract !== 'function') throw new SleepRuntimeError('SLEEP_EXTRACTOR_UNAVAILABLE', 'no extractor is configured');

    const runId = 'sleep-' + randomUUID();
    if (!this.#tryAcquire(runId)) { const existing = this.#lockRow(); throw new SleepRuntimeError('SLEEP_BUSY', 'another sleep run is in progress', existing ? { expiresAt: existing.expires_at } : undefined); }
    let cursorBefore = null;
    let cursor = null;
    const stats = this.#emptyStats();
    const admissionState = { admitted: 0 };
    stats.trigger = c.trigger; stats.sourceId = sourceId;
    let started = false;
    try {
      cursorBefore = this.#cursorOf(sourceId);
      cursor = cursorBefore;
      this.#governance.startRun({ id: runId, kind: 'sleep', cursorBefore: { sourceId, cursor: cursorBefore } });
      started = true;
      let listed;
      try { listed = await this.#source.listCompleted({ after: cursorBefore, limit }); }
      catch (error) { throw new SleepRuntimeError('SLEEP_SOURCE_FAILED', 'completed-session source failed: ' + (error && error.message ? error.message : String(error)), { cause: error }); }
      if (!Array.isArray(listed)) throw new SleepRuntimeError('SLEEP_SOURCE_FAILED', 'listCompleted must return an array');
      let processed = 0;
      for (const raw of listed) {
        if (processed >= limit) break;
        if (!isPlainObject(raw)) throw new SleepRuntimeError('SLEEP_SOURCE_FAILED', 'each batch must be an object');
        let batch;
        try { batch = { ...raw }; } catch (error) { throw new SleepRuntimeError('SLEEP_SOURCE_FAILED', 'source batch is not readable: ' + (error && error.message ? error.message : String(error)), { cause: error }); }
        if (batch.completed !== true) continue;
        if (!text(batch.id) || !text(batch.cursor)) throw new SleepRuntimeError('SLEEP_SOURCE_FAILED', 'each completed batch needs a non-empty id and cursor string');
        if (this.#store.get('SELECT batch_id FROM engram_sleep_batches WHERE source_id = ? AND batch_id = ?', sourceId, batch.id)) continue;
        let extraction;
        try { extraction = await this.#extractor.extract({ batch, cursor, sourceId }); }
        catch (error) { throw new SleepRuntimeError('SLEEP_EXTRACTOR_FAILED', 'extractor failed: ' + (error && error.message ? error.message : String(error)), { cause: error, batchId: batch.id }); }
        if (!isPlainObject(extraction)) throw new SleepRuntimeError('SLEEP_EXTRACTOR_INVALID', 'extractor result must be {items:[]}');
        const ex = { ...extraction };
        const items = Array.isArray(ex.items) ? ex.items.slice() : null;
        if (items === null) throw new SleepRuntimeError('SLEEP_EXTRACTOR_INVALID', 'extractor result must be {items:[]}');
        if (ex.model !== undefined && (!text(ex.model))) throw new SleepRuntimeError('SLEEP_EXTRACTOR_INVALID', 'model must be a non-empty string when present');
        let usage = {};
        try { usage = normalizeUsage(ex.usage); } catch (error) { throw new SleepRuntimeError('SLEEP_EXTRACTOR_INVALID', error.message); }
        this.#addModels(stats, ex.model); addUsage(stats.usage, usage);
        this.#renewLock(runId);
        const counts = this.#processBatch(sourceId, batch, items, admissionState);
        cursor = batch.cursor;
        stats.batches.push({ batchId: batch.id, cursor: batch.cursor, items: counts, admission: counts.admission, model: typeof ex.model === 'string' ? ex.model : null });
        stats.items.total += counts.total; stats.items.created += counts.created; stats.items.duplicates += counts.duplicates; stats.items.failed += counts.failed;
        for (const key of Object.keys(stats.admission)) stats.admission[key] += counts.admission[key];
        processed += 1;
      }
      if (this.#index) { try { stats.index = this.#index.rebuild(); } catch (error) { stats.index = { error: error && error.message ? String(error.message) : String(error) }; } }
      this.#governance.finishRun({ id: runId, status: 'succeeded', cursorAfter: { sourceId, cursor }, stats });
      return Object.freeze({ runId, status: 'succeeded', trigger: c.trigger, sourceId, cursorBefore, cursorAfter: cursor, batches: stats.batches, items: stats.items, admission: stats.admission, models: stats.models, usage: stats.usage, index: stats.index });
    } catch (error) {
      if (started) { try { this.#governance.finishRun({ id: runId, status: 'failed', cursorAfter: { sourceId, cursor }, stats, error: error && error.message ? error.message : String(error) }); } catch {} }
      if (error instanceof SleepRuntimeError) { if (error.details === undefined) error.details = { runId }; throw error; }
      throw new SleepRuntimeError('SLEEP_RUN_FAILED', error && error.message ? error.message : String(error), { runId, cause: error });
    } finally {
      try { this.#releaseLock(runId); } catch {}
    }
  }
}
