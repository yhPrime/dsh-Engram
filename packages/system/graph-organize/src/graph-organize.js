// plan: M2b-1 graph organizer. Candidates from engram_auto_candidates are
// validated, deduplicated, conflict-checked, thresholded through an injected
// policy port, then written through writeGate. Governance provenance/reviews,
// GAM transitions and the organizer's append-only audit share one SQLite
// transaction; the write-gate hook projects the index in that same transaction.
import { GraphOrganizeError } from './errors.js';
import {
  DEFAULT_POLICY_VERSION, GRAPH_ORGANIZE_DECISIONS, isPlainObject, isThenable,
  sha256Hex, normalizeValueText, canonicalJson, jsonOrFallback, findUnsafeContent,
  containsControlChars, validVersionText, normalizeThresholdProvider,
  callThresholdProvider, createDefaultDormantThreshold, findTransitionPath,
  intervalOverlaps,
} from './policy.js';
import {
  LEGACY_ADOPT_DEFAULT_LIMIT, LEGACY_ADOPT_MAX_LIMIT, LEGACY_ADOPT_SWITCH_ID, LEGACY_RETIRE_SWITCH_ID, LEGACY_RETIRE_SOURCE_LIMIT,
  buildLegacyIndex, gamNodeProvenanceRef, isAutoNodeId, isLegacyCandidateKind, legacyCandidateId,
  legacyCanonicalKey, legacyRetireCommandId, legacyRetireReason, preScreenLegacyCandidate,
  sleepProvenanceRef, validateLegacyData,
} from './legacy-adopt.js';

export const GRAPH_ORGANIZE_SERVICE = 'graphOrganize';
export const GRAPH_ORGANIZE_SWITCH_ID = 'graph.organize';
export const GRAPH_ORGANIZE_DUE_SWITCH_ID = 'graph-organize.organize-due';
export const GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_ID = LEGACY_ADOPT_SWITCH_ID;
export const GRAPH_ORGANIZE_LEGACY_RETIRE_SWITCH_ID = LEGACY_RETIRE_SWITCH_ID;
export const GRAPH_ORGANIZE_SWITCHES = Object.freeze([
  Object.freeze({
    id: GRAPH_ORGANIZE_SWITCH_ID,
    title: '图谱整理',
    owner: 'graph-organize',
    group: '知识处理/图谱整理',
    default: true,
    effect: Object.freeze({ frontend: 'controls.graph.organize', backend: 'graph-organize.enabled' }),
  }),
  Object.freeze({
    id: GRAPH_ORGANIZE_DUE_SWITCH_ID,
    title: '自动转正调度',
    owner: 'graph-organize',
    group: '知识处理/自动转正',
    default: true,
    effect: Object.freeze({ frontend: 'controls.graph.organize-due', backend: 'graph-organize.organize-due.enabled' }),
  }),
  Object.freeze({
    id: GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_ID,
    title: '接管历史记忆',
    owner: 'graph-organize',
    group: '知识处理/历史记忆接管',
    default: false,
    effect: Object.freeze({ frontend: 'controls.graph-organize.legacy-adopt', backend: 'graph-organize.legacy-adopt.enabled' }),
  }),
  Object.freeze({
    id: GRAPH_ORGANIZE_LEGACY_RETIRE_SWITCH_ID,
    title: '接管后归档旧记录',
    owner: 'graph-organize',
    group: '知识处理/历史记忆接管',
    default: false,
    effect: Object.freeze({ frontend: 'controls.graph-organize.legacy-retire-source', backend: 'graph-organize.legacy-retire-source.enabled' }),
  }),
]);
export const GRAPH_ORGANIZE_DEFAULTS = Object.freeze({
  defaultLimit: 20,
  maxLimit: 100,
  policyVersion: DEFAULT_POLICY_VERSION,
});
export const GRAPH_ORGANIZE_STATUSES = Object.freeze([
  'active', 'dormant', 'rejected', 'draft', 'duplicate', 'skipped', 'retired', 'noop',
]);

export function registerGraphOrganizeDefinition(switches) {
  if (!switches || typeof switches.register !== 'function') {
    throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'registerGraphOrganizeDefinition needs featureSwitches');
  }
  for (const entry of GRAPH_ORGANIZE_SWITCHES) switches.register(entry);
}

const LEDGER_TABLE = 'engram_graph_organize_items';
const AUDIT_TABLE = 'engram_graph_organize_audit';
const CANDIDATE_TABLE = 'engram_auto_candidates';
const EVENT_TABLE = 'engram_auto_events';
const TERMINAL_STATES = new Set(['superseded', 'retired', 'rejected', 'expired']);
const STATE_PRIORITY = new Map([
  ['active', 0], ['contested', 1], ['verified', 2], ['weakened', 3], ['stale', 4], ['candidate', 5],
]);
const SEMANTIC_DUPLICATE_THRESHOLD = 0.97;
const ORGANIZE_DUE_LIMIT = 20;
const RULE_GRAY_CONFLICT_THRESHOLD = 0.55;
const RULE_PROPOSAL_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;
const RULE_TERMINAL_STATES = new Set(['retired', 'superseded', 'rejected']);
function ruleNormalizeTopic(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ') : '';
}
function ruleTopicKeyOf(data) {
  const parts = ['title', 'text', 'scope', 'environment'].map((key) => ruleNormalizeTopic(data?.[key]));
  return sha256Hex(parts.join('\u0000'));
}
function ruleTierOf(node) {
  const positions = node?.data?.recall?.positions;
  if (!Array.isArray(positions) || positions.length === 0) return null;
  if (positions.includes('this-session')) return 'session';
  if (positions.includes('session-assembly')) return 'constitution';
  if (positions.includes('task-before')) return 'large';
  if (positions.includes('topic-hit')) return 'small';
  return null;
}

const LEDGER_SQL = [
  'CREATE TABLE IF NOT EXISTS engram_graph_organize_items (',
  '  candidate_id TEXT PRIMARY KEY,',
  '  status TEXT NOT NULL,',
  '  decision TEXT,',
  '  node_id TEXT,',
  '  duplicate_of TEXT,',
  '  type_id TEXT,',
  '  schema_version INTEGER,',
  '  kind TEXT,',
  '  canonical_key TEXT,',
  '  scope TEXT,',
  '  environment TEXT,',
  '  observed_outcome TEXT,',
  '  value_hash TEXT,',
  '  dedupe_key TEXT,',
  '  valid_from INTEGER,',
  '  valid_until INTEGER,',
  '  policy_version TEXT,',
  '  reviewer TEXT,',
  '  supersedes_json TEXT NOT NULL DEFAULT \'[]\',',
  '  rules_json TEXT,',
  '  evidence_json TEXT,',
  '  error_code TEXT,',
  '  error_message TEXT,',
  '  result_json TEXT NOT NULL,',
  '  is_fact INTEGER NOT NULL DEFAULT 0,',
  '  processed_at TEXT NOT NULL',
  ');',
  'CREATE INDEX IF NOT EXISTS engram_graph_organize_items_conflict',
  '  ON engram_graph_organize_items(type_id, canonical_key, scope, environment, is_fact);',
  'CREATE INDEX IF NOT EXISTS engram_graph_organize_items_dedupe',
  '  ON engram_graph_organize_items(dedupe_key, is_fact);',
  'CREATE TABLE IF NOT EXISTS engram_graph_organize_audit (',
  '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
  '  candidate_id TEXT NOT NULL,',
  '  node_id TEXT,',
  '  action TEXT NOT NULL,',
  '  from_state TEXT,',
  '  to_state TEXT,',
  '  decision TEXT,',
  '  reviewer TEXT,',
  '  rules_json TEXT,',
  '  evidence_json TEXT,',
  '  detail_json TEXT,',
  '  created_at TEXT NOT NULL',
  ');',
  'CREATE INDEX IF NOT EXISTS engram_graph_organize_audit_candidate',
  '  ON engram_graph_organize_audit(candidate_id, id);',
  'CREATE INDEX IF NOT EXISTS engram_graph_organize_audit_node',
  '  ON engram_graph_organize_audit(node_id, id);',
].join('\n');

function nowIso() {
  return new Date().toISOString();
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function parseJsonOr(textValue, fallback) {
  try {
    const parsed = JSON.parse(textValue);
    return parsed === undefined || parsed === null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

// Real memory/experience gate verdicts expose reasons:[...]; the threshold parser accepts
// singular reason. Fold only that shape into a bounded reason, preserving singular providers.
function adaptThresholdReasons(provider) {
  if (!provider) return null;
  const call = provider.fn;
  const thisArg = provider.thisArg;
  const adapt = (raw) => {
    try {
      if (!isPlainObject(raw) || raw.reason !== undefined || !Array.isArray(raw.reasons)) return raw;
      let reason = '';
      for (let index = 0; index < raw.reasons.length && index < 32; index += 1) {
        const item = raw.reasons[index];
        if (typeof item !== 'string') continue;
        const part = item.trim().slice(0, 2000);
        if (part.length === 0) continue;
        reason += (reason.length > 0 ? '; ' : '') + part;
        if (reason.length >= 2000) { reason = reason.slice(0, 2000); break; }
      }
      return reason.length === 0 ? raw : { ...raw, reason };
    } catch {
      return raw;
    }
  };
  return {
    ...provider,
    thisArg: undefined,
    fn(...args) {
      const raw = call.apply(thisArg, args);
      let thenable;
      try { thenable = isThenable(raw); } catch { return raw; }
      return thenable ? Promise.resolve(raw).then(adapt) : adapt(raw);
    },
  };
}

function messageOf(error, fallback) {
  const raw = error instanceof Error ? String(error.message || error.name) : fallback;
  return raw.replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, 500);
}

function errorReport(error, fallbackCode) {
  const code = error && typeof error.code === 'string' ? error.code : fallbackCode;
  return { code, message: messageOf(error, 'graph organize candidate failed') };
}

function vectorCosine(left, right) {
  if (!Array.isArray(left) && !ArrayBuffer.isView(left)) return null;
  if (!Array.isArray(right) && !ArrayBuffer.isView(right)) return null;
  if (left.length !== right.length || left.length === 0) return null;
  let dot = 0; let leftNorm = 0; let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]; const b = right[index];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    dot += a * b; leftNorm += a * a; rightNorm += b * b;
  }
  if (!(leftNorm > 0) || !(rightNorm > 0)) return null;
  const value = dot / Math.sqrt(leftNorm * rightNorm);
  return Number.isFinite(value) ? value : null;
}

function vectorMatchesDimension(vector, dimension) {
  return (Array.isArray(vector) || ArrayBuffer.isView(vector))
    && Number.isSafeInteger(dimension) && dimension > 0 && vector.length === dimension;
}

const STRICT_ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/u;

function strictIsoInstantMs(value) {
  if (typeof value !== 'string') return null;
  const match = STRICT_ISO_INSTANT.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > days) return null;
  let offsetMinutes = 0;
  if (match[8] !== 'Z') {
    const offsetHour = Number(match[8].slice(1, 3));
    const offsetMinute = Number(match[8].slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return null;
    offsetMinutes = (offsetHour * 60 + offsetMinute) * (match[8][0] === '+' ? 1 : -1);
  }
  const millis = Number(((match[7] ?? '') + '000').slice(0, 3));
  const local = new Date(0);
  local.setUTCFullYear(year, month - 1, day);
  local.setUTCHours(hour, minute, second, millis);
  const epoch = local.getTime() - offsetMinutes * 60000;
  if (!Number.isFinite(epoch)) return null;
  const check = new Date(epoch + offsetMinutes * 60000);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second
    || check.getUTCMilliseconds() !== millis) return null;
  return epoch;
}

export class GraphOrganizer {
  #store;
  #gate;
  #graph;
  #governance;
  #schemas;
  #switches;
  #autoProduction;
  #embeddingLocal;
  #thresholdProvider;
  #policyVersion;
  #defaultLimit;
  #maxLimit;
  #typeMapping;
  #schemaReady = false;

  constructor(options = {}) {
    if (!isPlainObject(options)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'GraphOrganizer options must be an object');
    const allowed = new Set([
      'store', 'gate', 'writeGate', 'graph', 'gamGraph', 'governance', 'schemas', 'schemaRegistry',
      'switches', 'featureSwitches', 'autoProduction', 'embeddingLocal', 'thresholdProvider', 'policyVersion',
      'defaultLimit', 'maxLimit', 'typeMapping',
    ]);
    for (const key of Object.keys(options)) {
      if (!allowed.has(key)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'unknown GraphOrganizer option: ' + key);
    }
    const store = options.store;
    const gate = options.gate ?? options.writeGate;
    const graph = options.graph ?? options.gamGraph;
    const governance = options.governance;
    const schemas = options.schemas ?? options.schemaRegistry;
    const switches = options.switches ?? options.featureSwitches;
    if (!store || typeof store.get !== 'function' || typeof store.all !== 'function' || typeof store.run !== 'function'
      || typeof store.exec !== 'function' || typeof store.transaction !== 'function') {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'GraphOrganizer needs sqliteStore');
    }
    if (!gate || typeof gate.submit !== 'function') throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'GraphOrganizer needs writeGate');
    if (!graph || typeof graph.getNode !== 'function') throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'GraphOrganizer needs gamGraph');
    if (!governance || typeof governance.addSource !== 'function' || typeof governance.getSource !== 'function'
      || typeof governance.addEvidence !== 'function' || typeof governance.listEvidence !== 'function'
      || typeof governance.recordReview !== 'function' || typeof governance.listReviews !== 'function'
      || typeof governance.recordFeedback !== 'function' || typeof governance.listFeedback !== 'function') {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'GraphOrganizer needs governance');
    }
    if (!schemas || typeof schemas.list !== 'function' || typeof schemas.get !== 'function' || typeof schemas.validate !== 'function') {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'GraphOrganizer needs schemaRegistry');
    }
    if (!switches || typeof switches.isEnabled !== 'function') throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'GraphOrganizer needs featureSwitches');
    const auto = options.autoProduction;
    if (auto !== undefined && auto !== null && typeof auto !== 'object' && typeof auto !== 'function') {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'autoProduction must be a service, a getter or null');
    }
    const embedding = options.embeddingLocal;
    if (embedding !== undefined && embedding !== null && typeof embedding !== 'object' && typeof embedding !== 'function') {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'embeddingLocal must be a service, a getter or null');
    }
    const provider = adaptThresholdReasons(normalizeThresholdProvider(options.thresholdProvider));
    let policyVersion = DEFAULT_POLICY_VERSION;
    if (options.policyVersion !== undefined) {
      if (!validVersionText(options.policyVersion)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'policyVersion must be a short control-free non-empty string');
      policyVersion = options.policyVersion.trim();
    }
    let maxLimit = GRAPH_ORGANIZE_DEFAULTS.maxLimit;
    if (options.maxLimit !== undefined) {
      if (!Number.isSafeInteger(options.maxLimit) || options.maxLimit < 1 || options.maxLimit > 1000) {
        throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'maxLimit must be an integer 1..1000');
      }
      maxLimit = options.maxLimit;
    }
    let defaultLimit = Math.min(GRAPH_ORGANIZE_DEFAULTS.defaultLimit, maxLimit);
    if (options.defaultLimit !== undefined) {
      if (!Number.isSafeInteger(options.defaultLimit) || options.defaultLimit < 1 || options.defaultLimit > maxLimit) {
        throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'defaultLimit must be an integer 1..maxLimit');
      }
      defaultLimit = options.defaultLimit;
    }
    const typeMapping = new Map();
    if (options.typeMapping !== undefined) {
      if (!isPlainObject(options.typeMapping)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'typeMapping must be an object');
      for (const [kind, raw] of Object.entries(options.typeMapping)) {
        if (typeof kind !== 'string' || kind.trim().length === 0) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'typeMapping keys must be non-empty candidate kinds');
        let target;
        if (typeof raw === 'string') target = { typeId: raw, schemaVersion: null };
        else if (isPlainObject(raw)) {
          for (const key of Object.keys(raw)) if (!['typeId', 'schemaVersion'].includes(key)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'typeMapping entries only accept typeId and schemaVersion');
          target = { typeId: raw.typeId, schemaVersion: raw.schemaVersion ?? null };
        } else throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'typeMapping entries must be typeId strings or objects');
        if (typeof target.typeId !== 'string' || target.typeId.trim().length === 0) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'typeMapping typeId must be a non-empty string');
        if (target.schemaVersion !== null && (!Number.isSafeInteger(target.schemaVersion) || target.schemaVersion < 1)) {
          throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'typeMapping schemaVersion must be a positive integer');
        }
        typeMapping.set(kind, { typeId: target.typeId.trim(), schemaVersion: target.schemaVersion });
      }
    }
    this.#store = store;
    this.#gate = gate;
    this.#graph = graph;
    this.#governance = governance;
    this.#schemas = schemas;
    this.#switches = switches;
    this.#autoProduction = auto ?? null;
    this.#embeddingLocal = embedding ?? null;
    this.#thresholdProvider = provider;
    this.#policyVersion = policyVersion;
    this.#defaultLimit = defaultLimit;
    this.#maxLimit = maxLimit;
    this.#typeMapping = typeMapping;
    Object.defineProperties(this, {
      organize: { value: (input) => this.#organize(input), enumerable: false, writable: false, configurable: false },
      organizeCandidate: { value: (candidateId) => this.#organizeCandidate(candidateId), enumerable: false, writable: false, configurable: false },
      status: { value: () => this.#status(), enumerable: false, writable: false, configurable: false },
      supersedeChain: { value: (nodeId) => this.#supersedeChain(nodeId), enumerable: false, writable: false, configurable: false },
      expireDue: { value: (input) => this.#expireDue(input), enumerable: false, writable: false, configurable: false },
      organizeDue: { value: () => this.#organizeDue(), enumerable: false, writable: false, configurable: false },
      legacyAdopt: { value: (input) => this.#legacyAdopt(input), enumerable: false, writable: false, configurable: false },
    });
  }

  #isEnabled() {
    try {
      return this.#switches.isEnabled(GRAPH_ORGANIZE_SWITCH_ID) === true;
    } catch (error) {
      if (error && error.code === 'SWITCH_UNKNOWN') return false;
      throw error;
    }
  }

  #isDueEnabled() {
    try {
      return this.#switches.isEnabled(GRAPH_ORGANIZE_DUE_SWITCH_ID) === true;
    } catch (error) {
      if (error && error.code === 'SWITCH_UNKNOWN') return false;
      const detail = error && typeof error.message === 'string' && error.message.length > 0 ? error.message : 'unknown switch error';
      throw new GraphOrganizeError('GRAPH_ORGANIZE_DUE_SWITCH_FAILED', 'organize-due switch evaluation failed for ' + GRAPH_ORGANIZE_DUE_SWITCH_ID + ': ' + detail);
    }
  }

  #autoService() {
    const raw = this.#autoProduction;
    if (typeof raw === 'function') return raw();
    return raw ?? null;
  }
  #embeddingService() {
    const raw = this.#embeddingLocal;
    if (typeof raw === 'function') return raw() ?? null;
    return raw ?? null;
  }

  #sourceState() {
    const service = this.#autoService();
    if (!service) return { available: false, reason: 'autoProduction is unavailable' };
    let table;
    try {
      table = this.#store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", CANDIDATE_TABLE);
    } catch {
      return { available: false, reason: 'autoProduction candidates table is unavailable' };
    }
    if (!table) return { available: false, reason: 'autoProduction candidates table is unavailable' };
    return { available: true, service };
  }

  #ensureSchema() {
    if (this.#schemaReady) return;
    this.#store.exec(LEDGER_SQL);
    const columns = this.#store.all(`PRAGMA table_info(${LEDGER_TABLE})`).map((row) => row.name);
    if (!columns.includes('observed_outcome')) {
      this.#store.exec(`ALTER TABLE ${LEDGER_TABLE} ADD COLUMN observed_outcome TEXT`);
    }
    this.#schemaReady = true;
  }

  #pausedBase() {
    return {
      status: 'paused', state: 'paused', enabled: false,
      code: 'GRAPH_ORGANIZE_FEATURE_DISABLED', reason: 'graph.organize is disabled',
    };
  }

  #noSourceBase(reason) {
    return {
      status: 'paused', state: 'paused', enabled: true, sourceAvailable: false,
      code: 'GRAPH_ORGANIZE_NO_SOURCE', reason: reason ?? 'autoProduction is unavailable',
    };
  }

  #emptyCounts() {
    return { processed: 0, active: 0, dormant: 0, rejected: 0, draft: 0, duplicate: 0, skipped: 0, retired: 0, noop: 0, failed: 0, results: [], errors: [] };
  }

  #pausedReport() {
    return { ...this.#pausedBase(), ...this.#emptyCounts() };
  }

  #noSourceReport(reason) {
    return { ...this.#noSourceBase(reason), ...this.#emptyCounts() };
  }

  #thresholdInfo() {
    return {
      configured: this.#thresholdProvider !== null,
      id: this.#thresholdProvider?.id ?? null,
      policyVersion: this.#thresholdProvider?.policyVersion ?? null,
    };
  }

  #pendingCount() {
    const row = this.#store.get(
      `SELECT COUNT(*) AS n FROM ${CANDIDATE_TABLE} c LEFT JOIN ${LEDGER_TABLE} i ON i.candidate_id = c.candidate_id WHERE i.candidate_id IS NULL`,
    );
    return row.n;
  }

  #pendingCountReadOnly() {
    let ledgerExists = false;
    try {
      ledgerExists = Boolean(this.#store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", LEDGER_TABLE));
    } catch { ledgerExists = false; }
    if (!ledgerExists) return this.#store.get(`SELECT COUNT(*) AS n FROM ${CANDIDATE_TABLE}`).n;
    return this.#pendingCount();
  }

  #status() {
    if (!this.#isEnabled()) return this.#pausedBase();
    const source = this.#sourceState();
    if (!source.available) return { ...this.#noSourceBase(source.reason), switchId: GRAPH_ORGANIZE_SWITCH_ID, policyVersion: this.#policyVersion };
    this.#ensureSchema();
    const counts = Object.fromEntries(GRAPH_ORGANIZE_STATUSES.map((status) => [status, 0]));
    for (const row of this.#store.all(`SELECT status, COUNT(*) AS n FROM ${LEDGER_TABLE} GROUP BY status`)) {
      if (Object.prototype.hasOwnProperty.call(counts, row.status)) counts[row.status] = row.n;
    }
    const pending = this.#pendingCount();
    const totalCandidates = this.#store.get(`SELECT COUNT(*) AS n FROM ${CANDIDATE_TABLE}`).n;
    const auditCount = this.#store.get(`SELECT COUNT(*) AS n FROM ${AUDIT_TABLE}`).n;
    const processed = Object.values(counts).reduce((sum, value) => sum + value, 0);
    const state = pending > 0 ? 'pending' : 'ready';
    return {
      status: state, state, enabled: true, switchId: GRAPH_ORGANIZE_SWITCH_ID,
      sourceAvailable: true,
      policyVersion: this.#policyVersion,
      thresholdProvider: this.#thresholdInfo(),
      defaultLimit: this.#defaultLimit, maxLimit: this.#maxLimit,
      candidates: totalCandidates,
      pending, processed,
      active: counts.active, dormant: counts.dormant, rejected: counts.rejected, draft: counts.draft, duplicate: counts.duplicate,
      skipped: counts.skipped, retired: counts.retired, noop: counts.noop,
      counts, auditCount,
    };
  }

  #organize(input) {
    if (!this.#isEnabled()) return this.#pausedReport();
    if (input === undefined) input = {};
    if (!isPlainObject(input)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'organize input must be an object');
    for (const key of Object.keys(input)) {
      if (key !== 'limit') throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'unknown organize field: ' + key);
    }
    let limit = this.#defaultLimit;
    if (input.limit !== undefined) {
      if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > this.#maxLimit) {
        throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', `limit must be an integer 1..${this.#maxLimit}`);
      }
      limit = input.limit;
    }
    const source = this.#sourceState();
    if (!source.available) return this.#noSourceReport(source.reason);
    this.#ensureSchema();
    const pendingRows = this.#store.all(
      `SELECT c.candidate_id FROM ${CANDIDATE_TABLE} c LEFT JOIN ${LEDGER_TABLE} i ON i.candidate_id = c.candidate_id `
      + 'WHERE i.candidate_id IS NULL ORDER BY c.created_at ASC, c.rowid ASC LIMIT ?',
      limit,
    );
    const report = {
      status: 'ok', state: 'ok', enabled: true, sourceAvailable: true,
      ...this.#emptyCounts(),
      policyVersion: this.#policyVersion, thresholdProvider: this.#thresholdInfo(),
    };
    const addResult = (result) => {
      report.processed += 1;
      report.results.push(result);
      if (Object.prototype.hasOwnProperty.call(report, result.status) && result.status !== 'results' && result.status !== 'errors') {
        report[result.status] += 1;
      }
      return result;
    };
    const addError = (candidateId, error) => {
      const info = errorReport(error, 'GRAPH_ORGANIZE_INTERNAL');
      report.failed += 1;
      report.errors.push({ candidateId, code: info.code, message: info.message });
    };
    const step = (index) => {
      if (index >= pendingRows.length) return this.#finishReport(report);
      const candidateId = pendingRows[index].candidate_id;
      let outcome;
      try {
        outcome = this.#organizeCandidateInternal(candidateId);
      } catch (error) {
        addError(candidateId, error);
        return step(index + 1);
      }
      if (isThenable(outcome)) {
        return Promise.resolve(outcome).then(
          (result) => { addResult(result); return step(index + 1); },
          (error) => { addError(candidateId, error); return step(index + 1); },
        );
      }
      addResult(outcome);
      return step(index + 1);
    };
    return step(0);
  }

  #organizeDue() {
    if (!this.#isEnabled()) {
      return { ...this.#pausedReport(), mode: 'organize-due', switchId: GRAPH_ORGANIZE_DUE_SWITCH_ID };
    }
    if (!this.#isDueEnabled()) {
      return {
        status: 'idle', state: 'idle', enabled: true, dueEnabled: false, mode: 'organize-due',
        switchId: GRAPH_ORGANIZE_DUE_SWITCH_ID, code: 'GRAPH_ORGANIZE_DUE_DISABLED',
        reason: 'graph-organize.organize-due is disabled',
        ...this.#emptyCounts(),
      };
    }
    const source = this.#sourceState();
    if (!source.available) {
      return { ...this.#noSourceReport(source.reason), mode: 'organize-due', dueEnabled: true, switchId: GRAPH_ORGANIZE_DUE_SWITCH_ID };
    }
    const pending = this.#pendingCountReadOnly();
    if (pending === 0) {
      return {
        status: 'idle', state: 'idle', enabled: true, dueEnabled: true, mode: 'organize-due',
        switchId: GRAPH_ORGANIZE_DUE_SWITCH_ID, pending: 0, ...this.#emptyCounts(),
      };
    }
    const limit = Math.min(ORGANIZE_DUE_LIMIT, this.#maxLimit);
    const decorate = (report) => ({
      ...report, mode: 'organize-due', dueEnabled: true,
      switchId: GRAPH_ORGANIZE_DUE_SWITCH_ID, pendingBefore: pending, limit,
    });
    const report = this.#organize({ limit });
    if (isThenable(report)) return Promise.resolve(report).then(decorate);
    return decorate(report);
  }

  #finishReport(report) {
    report.pending = this.#pendingCount();
    report.status = report.errors.length > 0 ? 'degraded' : 'ok';
    report.state = report.status;
    return report;
  }

  #emptyLegacyCounts() {
    return {
      scanned: 0, eligible: 0, imported: 0, duplicatesPreScreen: 0, titleOverlaps: 0, blocked: 0,
      invalid: 0, skippedExisting: 0, skippedUnsupported: 0, skippedAuto: 0, alreadyImported: 0,
      provenanceRecovered: 0, provenanceFallback: 0, canonicalKeyFallback: 0,
      remainingLegacy: 0, retiredSources: 0, errors: [], blockedDetails: [], titleOverlapDetails: [],
      retireEligible: 0, retireAttempted: 0, retireRemaining: 0, retireRounds: 0, retireSourceLimit: LEGACY_RETIRE_SOURCE_LIMIT,
      provenance: [], importedItems: [], retireResults: [],
    };
  }

  // K12: copy legacy graph candidates (candidate-state memory.fact / experience.lesson nodes that
  // were written directly to GAM by older capture paths) into the auto-production queue. The
  // organizer still decides every candidate later through organize-due; this method only feeds
  // the queue and optionally retires source nodes through writeGate once a ledger exists.
  #legacyAdopt(input) {
    if (input === undefined || input === null) input = {};
    if (!isPlainObject(input)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'legacyAdopt input must be an object');
    for (const key of Object.keys(input)) if (key !== 'limit') throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'unknown legacyAdopt field: ' + key);
    let limit = LEGACY_ADOPT_DEFAULT_LIMIT;
    if (input.limit !== undefined) {
      if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > LEGACY_ADOPT_MAX_LIMIT) {
        throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'limit must be an integer 1..' + LEGACY_ADOPT_MAX_LIMIT);
      }
      limit = input.limit;
    }
    const counts = this.#emptyLegacyCounts();
    let masterEnabled = false;
    let switchError = null;
    try {
      masterEnabled = this.#isEnabled();
    } catch (error) {
      masterEnabled = false;
      switchError = errorReport(error, 'GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_FAILED');
    }
    if (!masterEnabled) {
      return {
        ...this.#pausedBase(), mode: 'legacy-adopt',
        ...(switchError ? { switchError } : {}),
        ...counts,
      };
    }
    let adoptEnabled = false;
    try {
      adoptEnabled = this.#switches.isEnabled(GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_ID) === true;
    } catch (error) {
      return {
        status: 'idle', state: 'idle', enabled: true, adoptedEnabled: false, mode: 'legacy-adopt',
        code: 'GRAPH_ORGANIZE_LEGACY_ADOPT_DISABLED',
        reason: 'graph-organize.legacy-adopt switch evaluation failed; treated as disabled',
        switchId: GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_ID,
        switchError: errorReport(error, 'GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_FAILED'), ...counts,
      };
    }
    if (!adoptEnabled) {
      return {
        status: 'idle', state: 'idle', enabled: true, adoptedEnabled: false, mode: 'legacy-adopt',
        code: 'GRAPH_ORGANIZE_LEGACY_ADOPT_DISABLED', reason: 'graph-organize.legacy-adopt is disabled',
        switchId: GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_ID, ...counts,
      };
    }
    const source = this.#sourceState();
    if (!source.available) {
      return { ...this.#noSourceBase(source.reason), mode: 'legacy-adopt', ...counts };
    }
    const service = source.service;
    if (!service || typeof service.enqueueLegacyCandidate !== 'function') {
      return { ...this.#noSourceBase('autoProduction.enqueueLegacyCandidate is unavailable'), mode: 'legacy-adopt', ...counts };
    }
    let retireEnabled = false;
    let retireSwitchError = null;
    try {
      retireEnabled = this.#switches.isEnabled(GRAPH_ORGANIZE_LEGACY_RETIRE_SWITCH_ID) === true;
    } catch (error) {
      retireEnabled = false;
      retireSwitchError = errorReport(error, 'GRAPH_ORGANIZE_LEGACY_RETIRE_SWITCH_FAILED');
    }
    let nodes;
    try {
      nodes = this.#graph.listNodes({});
    } catch (error) {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_LEGACY_SCAN_FAILED', 'legacy adopt could not list graph nodes: ' + messageOf(error, 'unknown error'));
    }
    if (!Array.isArray(nodes)) throw new GraphOrganizeError('GRAPH_ORGANIZE_LEGACY_SCAN_FAILED', 'legacy adopt graph.listNodes did not return an array');
    let existingRows;
    try {
      existingRows = this.#store.all(`SELECT candidate_id FROM ${CANDIDATE_TABLE} WHERE candidate_id LIKE 'legacy:%'`);
    } catch (error) {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_LEGACY_SCAN_FAILED', 'legacy adopt could not read the auto candidate queue: ' + messageOf(error, 'unknown error'));
    }
    const existing = new Set();
    for (const row of existingRows) if (row && typeof row.candidate_id === 'string') existing.add(row.candidate_id);
    const report = counts;
    if (retireSwitchError) report.retireSwitchError = retireSwitchError;
    // Legacy candidates wait in the same queue and are judged by the organizer's canonicalKey;
    // the pre-screen index covers every other graph node (active/draft/retired and organizer
    // candidate nodes), never the legacy candidates themselves.
    const index = buildLegacyIndex(nodes.filter((node) => node && !(node.state === 'candidate'
      && isLegacyCandidateKind(node.typeId) && !isAutoNodeId(node.id))));
    const legacy = [];
    for (const node of nodes) {
      if (!node || typeof node.id !== 'string') continue;
      if (node.state !== 'candidate') continue;
      if (isAutoNodeId(node.id)) { report.skippedAuto += 1; continue; }
      if (!isLegacyCandidateKind(node.typeId)) { report.skippedUnsupported += 1; continue; }
      if (existing.has(legacyCandidateId(node.id))) { report.alreadyImported += 1; continue; }
      legacy.push(node);
    }
    legacy.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || String(a.id).localeCompare(String(b.id)));
    report.eligible = legacy.length;
    const batch = legacy.slice(0, limit);
    report.scanned = batch.length;
    let sleepItemsAvailable = false;
    try {
      sleepItemsAvailable = Boolean(this.#store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", 'engram_sleep_items'));
    } catch { sleepItemsAvailable = false; }
    let autoPaused = false;
    for (const node of batch) {
      const data = node.data;
      const candidateId = legacyCandidateId(node.id);
      const validation = validateLegacyData(node.typeId, data);
      if (!validation.ok) {
        report.invalid += 1;
        report.errors.push({ sourceNodeId: node.id, candidateId, code: validation.code, message: validation.message });
        continue;
      }
      const preScreen = preScreenLegacyCandidate(index, node);
      if (preScreen.blocked) {
        report.duplicatesPreScreen += 1;
        report.blocked += 1;
        report.blockedDetails.push(preScreen.blocked);
        continue;
      }
      if (preScreen.titleOverlaps.length > 0) {
        report.titleOverlaps += 1;
        report.titleOverlapDetails.push({ sourceNodeId: node.id, typeId: node.typeId, titleOverlapWith: preScreen.titleOverlaps });
      }
      let sleepRow = null;
      if (sleepItemsAvailable) {
        try {
          sleepRow = this.#store.get('SELECT source_id, batch_id, item_index FROM engram_sleep_items WHERE node_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 1', node.id);
        } catch { sleepRow = null; }
      }
      const sleepRef = sleepRow ? sleepProvenanceRef(sleepRow) : null;
      const provenanceRef = sleepRef ?? gamNodeProvenanceRef(node.id);
      const provenanceRecovered = sleepRef !== null;
      const canonicalKey = legacyCanonicalKey(node.typeId, data.text);
      let result;
      try {
        result = service.enqueueLegacyCandidate({
          sourceNodeId: node.id, typeId: node.typeId, data, createdAt: node.createdAt, provenanceRef,
          ...(canonicalKey !== null ? { canonicalKey } : {}),
        });
      } catch (error) {
        const info = errorReport(error, 'GRAPH_ORGANIZE_LEGACY_ENQUEUE_FAILED');
        report.errors.push({ sourceNodeId: node.id, candidateId, code: info.code, message: info.message });
        continue;
      }
      if (result && result.status === 'paused') {
        autoPaused = true;
        report.errors.push({ sourceNodeId: node.id, candidateId, code: typeof result.code === 'string' ? result.code : 'AUTO_PRODUCTION_PAUSED', message: 'auto.production is disabled; legacy candidate was not enqueued' });
        break;
      }
      if (!result || result.accepted !== true) {
        if (result && result.duplicate === true) { report.skippedExisting += 1; continue; }
        report.errors.push({ sourceNodeId: node.id, candidateId, code: 'GRAPH_ORGANIZE_LEGACY_ENQUEUE_FAILED', message: 'auto-production did not accept the legacy candidate' });
        continue;
      }
      report.imported += 1;
      if (canonicalKey === null) report.canonicalKeyFallback += 1;
      if (provenanceRecovered) report.provenanceRecovered += 1; else report.provenanceFallback += 1;
      report.provenance.push({
        sourceNodeId: node.id, provenanceRef, provenanceRecovered,
        originalActor: typeof node.actor === 'string' ? node.actor : null,
        originalReason: typeof node.reason === 'string' ? node.reason : null,
        sourceId: provenanceRecovered ? sleepRow.source_id : null,
        batchId: provenanceRecovered ? sleepRow.batch_id : null,
        itemIndex: provenanceRecovered ? sleepRow.item_index : null,
      });
      report.importedItems.push({ sourceNodeId: node.id, candidateId, typeId: node.typeId, canonicalKey: canonicalKey ?? null, provenanceRef, provenanceRecovered });
    }
    report.remainingLegacy = Math.max(0, legacy.length - report.imported - report.duplicatesPreScreen);
    if (retireEnabled) {
      let ledgerExists = false;
      try {
        ledgerExists = Boolean(this.#store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", LEDGER_TABLE));
      } catch { ledgerExists = false; }
      if (ledgerExists) {
        let ledgerRows = [];
        try {
          ledgerRows = this.#store.all(
            `SELECT candidate_id, status FROM ${LEDGER_TABLE} WHERE candidate_id LIKE 'legacy:%' AND status IN ('dormant','draft','duplicate') ORDER BY candidate_id ASC`,
          );
        } catch (error) {
          const info = errorReport(error, 'GRAPH_ORGANIZE_LEGACY_RETIRE_FAILED');
          report.errors.push({ sourceNodeId: null, candidateId: null, code: info.code, message: 'legacy retire phase could not read organizer ledger: ' + info.message });
          ledgerRows = [];
        }
        const nodeById = new Map();
        for (const node of nodes) if (node && typeof node.id === 'string') nodeById.set(node.id, node);
        const eligible = [];
        for (const row of ledgerRows) {
          if (!row || typeof row.candidate_id !== 'string' || !row.candidate_id.startsWith('legacy:')) continue;
          const sourceNodeId = row.candidate_id.slice('legacy:'.length);
          if (sourceNodeId.length === 0 || isAutoNodeId(sourceNodeId)) continue;
          const currentNode = nodeById.get(sourceNodeId);
          if (!currentNode || currentNode.state !== 'candidate' || !isLegacyCandidateKind(currentNode.typeId)) continue;
          eligible.push({ row, currentNode });
        }
        // The retire phase is capped per call (deterministic candidate_id order). Remaining eligible
        // sources are retried by later rounds; each commandId stays deterministic and idempotent.
        const retireBatch = eligible.slice(0, LEGACY_RETIRE_SOURCE_LIMIT);
        report.retireEligible = eligible.length;
        report.retireAttempted = retireBatch.length;
        for (const { row, currentNode } of retireBatch) {
          const sourceNodeId = row.candidate_id.slice('legacy:'.length);
          const commandId = legacyRetireCommandId(sourceNodeId);
          try {
            const retired = this.#gate.submit({
              kind: 'node.transition', commandId, nodeId: currentNode.id, expectedRevision: currentNode.revision,
              toState: 'retired', actor: 'graph-organize', reason: legacyRetireReason(row.candidate_id),
            });
            report.retiredSources += 1;
            report.retireResults.push({
              sourceNodeId, candidateId: row.candidate_id, ledgerStatus: row.status, status: 'retired', commandId,
              revision: retired && retired.revision !== undefined ? retired.revision : null,
            });
          } catch (error) {
            const info = errorReport(error, 'GRAPH_ORGANIZE_LEGACY_RETIRE_FAILED');
            report.errors.push({ sourceNodeId, candidateId: row.candidate_id, code: info.code, message: info.message });
            report.retireResults.push({ sourceNodeId, candidateId: row.candidate_id, ledgerStatus: row.status, status: 'failed', code: info.code });
          }
        }
        report.retireRemaining = Math.max(0, eligible.length - report.retiredSources);
        report.retireRounds = Math.ceil(report.retireRemaining / LEGACY_RETIRE_SOURCE_LIMIT);
      }
    }
    if (autoPaused) {
      return { ...report, status: 'paused', state: 'paused', enabled: false, code: 'AUTO_PRODUCTION_PAUSED' };
    }
    report.status = report.errors.length > 0 ? 'degraded'
      : (report.imported > 0 || report.retiredSources > 0 || report.titleOverlaps > 0 || report.duplicatesPreScreen > 0 || report.invalid > 0 ? 'ok' : 'idle');
    report.state = report.status;
    return report;
  }

  #organizeCandidate(candidateId) {
    if (!this.#isEnabled()) return this.#pausedBase();
    if (typeof candidateId !== 'string' || candidateId.trim().length === 0 || candidateId.length > 1024 || containsControlChars(candidateId)) {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'candidateId must be a non-empty control-free string');
    }
    const source = this.#sourceState();
    if (!source.available) return this.#noSourceBase(source.reason);
    this.#ensureSchema();
    return this.#organizeCandidateInternal(candidateId);
  }

  #organizeCandidateInternal(candidateId) {
    const existing = this.#store.get(`SELECT * FROM ${LEDGER_TABLE} WHERE candidate_id = ?`, candidateId);
    if (existing) {
      let result;
      try { result = JSON.parse(existing.result_json); } catch { result = { status: existing.status, candidateId, nodeId: existing.node_id ?? null }; }
      result.alreadyOrganized = true;
      return result;
    }
    const row = this.#store.get(`SELECT * FROM ${CANDIDATE_TABLE} WHERE candidate_id = ?`, candidateId);
    if (!row) throw new GraphOrganizeError('GRAPH_ORGANIZE_CANDIDATE_NOT_FOUND', 'candidate not found: ' + candidateId, { candidateId });
    const prepared = this.#prepareCandidate(row);
    if (prepared.disposition === 'duplicate') return this.#applyDuplicate(prepared);
    if (prepared.disposition === 'reject' || prepared.disposition === 'skip' || prepared.disposition === 'noop') {
      return this.#recordTerminal(prepared);
    }
    let threshold;
    try {
      threshold = callThresholdProvider(this.#thresholdProvider, this.#thresholdContext(prepared));
    } catch (error) {
      if (error instanceof GraphOrganizeError) throw error;
      const detail = error && typeof error.message === 'string' && error.message.length > 0 ? ': ' + error.message : '';
      throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_FAILED', 'thresholdProvider failed while evaluating candidate ' + candidate.candidateId + detail, { candidateId: candidate.candidateId });
    }
    if (isThenable(threshold)) return Promise.resolve(threshold).then((resolved) => this.#applyDecision(prepared, resolved));
    return this.#applyDecision(prepared, threshold);
  }

  #resolveType(kind) {
    const definitions = this.#schemas.list();
    const mapped = this.#typeMapping.get(kind);
    if (mapped) {
      let selected;
      if (mapped.schemaVersion !== null) selected = this.#schemas.get(mapped.typeId, mapped.schemaVersion);
      else selected = definitions.filter((def) => def.typeId === mapped.typeId).sort((a, b) => b.schemaVersion - a.schemaVersion)[0];
      return selected ?? null;
    }
    const exact = definitions.filter((def) => def.typeId === kind).sort((a, b) => b.schemaVersion - a.schemaVersion);
    if (exact.length > 0) return exact[0];
    const prefix = kind + '.';
    const related = definitions.filter((def) => def.typeId.startsWith(prefix));
    if (related.length === 0) return null;
    return related.slice().sort((a, b) => b.schemaVersion - a.schemaVersion || a.typeId.localeCompare(b.typeId))[0];
  }

  #readValidity(data) {
    const parse = (raw, label) => {
      if (raw === undefined || raw === null) return null;
      if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
      if (typeof raw === 'string') {
        const ms = strictIsoInstantMs(raw);
        if (ms !== null) return ms;
      }
      throw new GraphOrganizeError('GRAPH_ORGANIZE_VALIDITY_INVALID', `candidate ${label} is not a valid date or timestamp`);
    };
    const fromRaw = data.validFrom ?? data.valid_from;
    const untilRaw = data.validUntil ?? data.valid_until ?? data.validTo ?? data.valid_to ?? data.expiresAt ?? data.expires_at;
    const validFrom = parse(fromRaw, 'validFrom');
    const validUntil = parse(untilRaw, 'validUntil');
    if (validFrom !== null && validUntil !== null && validFrom >= validUntil) {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_VALIDITY_INVALID', 'candidate validity window must have validFrom earlier than validUntil');
    }
    return { validFrom, validUntil };
  }

  #semanticDuplicate(prepared) {
    const service = this.#embeddingService();
    if (!service || typeof service.status !== 'function' || typeof service.embed !== 'function') return null;
    try {
      const status = service.status();
      if (!status || status.available !== true || typeof status.modelId !== 'string' || status.modelId.length === 0
        || !Number.isSafeInteger(status.dimension) || status.dimension < 1) return null;
      if (typeof prepared.valueText !== 'string' || prepared.valueText.length === 0) return null;
      const candidateEmbedding = service.embed(prepared.valueText);
      if (!candidateEmbedding || candidateEmbedding.modelId !== status.modelId || candidateEmbedding.dimension !== status.dimension
        || !vectorMatchesDimension(candidateEmbedding.vector, status.dimension)) return null;
      const rows = this.#store.all(
        `SELECT * FROM ${LEDGER_TABLE} WHERE is_fact = 1 AND type_id = ? AND COALESCE(scope, '') = ? AND COALESCE(environment, '') = ? `
        + 'ORDER BY processed_at ASC, candidate_id ASC',
        prepared.typeId, prepared.scope ?? '', prepared.environment ?? '',
      );
      let best = null;
      for (const row of rows) {
        if (!row.node_id) continue;
        if (!intervalOverlaps(row.valid_from ?? null, row.valid_until ?? null, prepared.validFrom, prepared.validUntil)) continue;
        const node = this.#graph.getNode(row.node_id);
        if (!node || TERMINAL_STATES.has(node.state) || node.typeId !== prepared.typeId) continue;
        const existingText = normalizeValueText(typeof node.data?.text === 'string' ? node.data.text : canonicalJson(node.data ?? {}));
        if (existingText.length === 0) continue;
        const embedded = service.embed(existingText);
        if (!embedded || embedded.modelId !== status.modelId || embedded.dimension !== status.dimension
          || !vectorMatchesDimension(embedded.vector, status.dimension)) return null;
        const similarity = vectorCosine(candidateEmbedding.vector, embedded.vector);
        if (similarity === null) return null;
        if (similarity < SEMANTIC_DUPLICATE_THRESHOLD) continue;
        if (best === null || similarity > best.similarity
          || (similarity === best.similarity && String(node.id) < String(best.entry.node.id))) {
          best = { entry: { row, node }, similarity, modelId: status.modelId, dimension: status.dimension, threshold: SEMANTIC_DUPLICATE_THRESHOLD };
        }
      }
      return best;
    } catch {
      return null;
    }
  }

  #prepareCandidate(row) {
    const candidate = {
      candidateId: row.candidate_id,
      kind: row.kind ?? null,
      data: null,
      operation: row.operation ?? null,
      canonicalKey: row.canonical_key ?? null,
      sourceRefs: [],
      independenceKey: row.independence_key ?? null,
      observedOutcome: row.observed_outcome ?? null,
      extractor: row.extractor ?? null,
      policyVersion: row.policy_version ?? null,
      eventId: row.event_id ?? null,
      sessionId: row.session_id ?? null,
      seq: row.seq ?? null,
      createdAt: row.created_at ?? null,
    };
    const prepared = {
      disposition: 'reject', candidate, data: null, typeId: null, schemaVersion: null, definition: null,
      canonicalKey: candidate.canonicalKey, scope: null, environment: null,
      valueText: null, valueHash: null, dedupeKey: null, validFrom: null, validUntil: null,
      duplicate: null, duplicateKind: 'exact', semantic: null, conflicts: [], targets: [], liveRows: [], retire: false,
      errorCode: null, errorMessage: null, reason: null, details: null,
    };
    let parsedData;
    try { parsedData = JSON.parse(row.data_json); } catch {
      prepared.errorCode = 'GRAPH_ORGANIZE_VALIDATION_FAILED';
      prepared.errorMessage = 'candidate data_json is not valid JSON';
      return prepared;
    }
    candidate.data = parsedData;
    prepared.data = parsedData;
    if (!isPlainObject(parsedData)) {
      prepared.errorCode = 'GRAPH_ORGANIZE_VALIDATION_FAILED';
      prepared.errorMessage = 'candidate data must be a JSON object';
      return prepared;
    }
    try {
      const refs = JSON.parse(row.source_refs_json);
      if (!Array.isArray(refs)) throw new Error('not array');
      candidate.sourceRefs = refs;
    } catch {
      prepared.errorCode = 'GRAPH_ORGANIZE_SOURCE_INVALID';
      prepared.errorMessage = 'candidate source_refs_json must be an array';
      return prepared;
    }
    const isNonEmptyText = (value) => typeof value === 'string' && value.trim().length > 0;
    const checks = [
      [isNonEmptyText(candidate.kind), 'candidate kind must be a non-empty string'],
      [isNonEmptyText(candidate.operation), 'candidate operation must be a non-empty string'],
      [isNonEmptyText(candidate.canonicalKey), 'candidate canonicalKey must be a non-empty string'],
      [isNonEmptyText(candidate.independenceKey), 'candidate independenceKey must be a non-empty string'],
      [isNonEmptyText(candidate.extractor), 'candidate extractor must be a non-empty string'],
      [isNonEmptyText(candidate.policyVersion), 'candidate policyVersion must be a non-empty string'],
      [isNonEmptyText(candidate.eventId), 'candidate eventId must be a non-empty string'],
      [typeof candidate.createdAt === 'string' && candidate.createdAt.trim().length > 0 && !containsControlChars(candidate.createdAt), 'candidate createdAt must be a non-empty control-free string'],
      [Array.isArray(candidate.sourceRefs) && candidate.sourceRefs.length > 0 && candidate.sourceRefs.every(isNonEmptyText), 'candidate sourceRefs must be a non-empty string array'],
      [candidate.observedOutcome === null || ['helped', 'hurt', 'neutral'].includes(candidate.observedOutcome), 'candidate observedOutcome is invalid'],
    ];
    for (const [ok, message] of checks) {
      if (!ok) {
        prepared.errorCode = 'GRAPH_ORGANIZE_VALIDATION_FAILED';
        prepared.errorMessage = message;
        return prepared;
      }
    }
    if (parsedData.scope !== undefined) {
      if (typeof parsedData.scope !== 'string' || parsedData.scope.trim().length === 0) {
        prepared.errorCode = 'GRAPH_ORGANIZE_SCOPE_INVALID';
        prepared.errorMessage = 'candidate scope must be a non-empty string when present';
        return prepared;
      }
      prepared.scope = parsedData.scope.trim();
    }
    if (parsedData.environment !== undefined) {
      if (typeof parsedData.environment !== 'string' || parsedData.environment.trim().length === 0) {
        prepared.errorCode = 'GRAPH_ORGANIZE_SCOPE_INVALID';
        prepared.errorMessage = 'candidate environment must be a non-empty string when present';
        return prepared;
      }
      prepared.environment = parsedData.environment.trim();
    }
    const metadata = {
      kind: candidate.kind, operation: candidate.operation, canonicalKey: candidate.canonicalKey,
      independenceKey: candidate.independenceKey, extractor: candidate.extractor, policyVersion: candidate.policyVersion,
      eventId: candidate.eventId, sessionId: candidate.sessionId, sourceRefs: candidate.sourceRefs,
      createdAt: candidate.createdAt, scope: prepared.scope, environment: prepared.environment,
    };
    const unsafeReason = findUnsafeContent(metadata) ?? findUnsafeContent(parsedData);
    if (unsafeReason) {
      prepared.errorCode = 'GRAPH_ORGANIZE_UNSAFE_CONTENT';
      prepared.errorMessage = 'candidate contains unsafe control, secret, injection or prompt content';
      return prepared;
    }
    try {
      const validity = this.#readValidity(parsedData);
      prepared.validFrom = validity.validFrom;
      prepared.validUntil = validity.validUntil;
    } catch (error) {
      if (error instanceof GraphOrganizeError) {
        prepared.errorCode = error.code;
        prepared.errorMessage = error.message;
        return prepared;
      }
      throw error;
    }
    try {
      const event = this.#store.get(`SELECT event_id, payload_ref, session_id, actor_role, event_text FROM ${EVENT_TABLE} WHERE event_id = ?`, candidate.eventId);
      if (!event) {
        prepared.errorCode = 'GRAPH_ORGANIZE_SOURCE_INVALID';
        prepared.errorMessage = 'candidate source event was not found in the Event Journal';
        return prepared;
      }
      prepared.sourceEvent = { eventId: event.event_id, sessionId: event.session_id ?? candidate.sessionId ?? null, actorRole: event.actor_role ?? null, text: typeof event.event_text === 'string' ? event.event_text : null };
      const allowed = new Set([event.event_id, event.payload_ref]);
      if (candidate.sourceRefs.some((ref) => !allowed.has(ref))) {
        prepared.errorCode = 'GRAPH_ORGANIZE_SOURCE_INVALID';
        prepared.errorMessage = 'candidate sourceRefs do not resolve to its Event Journal event';
        return prepared;
      }
    } catch (error) {
      if (error instanceof GraphOrganizeError) throw error;
      prepared.errorCode = 'GRAPH_ORGANIZE_SOURCE_INVALID';
      prepared.errorMessage = 'candidate source event could not be verified';
      return prepared;
    }
    const definition = this.#resolveType(candidate.kind);
    if (!definition) {
      prepared.disposition = 'skip';
      prepared.errorCode = 'GRAPH_ORGANIZE_TYPE_UNAVAILABLE';
      prepared.errorMessage = 'no registered schema definition matches candidate kind; type is skipped';
      return prepared;
    }
    prepared.typeId = definition.typeId;
    prepared.schemaVersion = definition.schemaVersion;
    prepared.definition = definition;
    if (prepared.typeId === 'rule.directive') {
      // M7.2a2: automatic candidates never persist an effective recall condition.
      // A valid suggestion becomes proposedRecall (positions/text only); recall/sessionId are stripped.
      const normalized = deepClone(parsedData);
      if (Object.prototype.hasOwnProperty.call(normalized, 'recall')) {
        const rawRecall = normalized.recall;
        if (!Object.prototype.hasOwnProperty.call(normalized, 'proposedRecall') && isPlainObject(rawRecall)
          && Array.isArray(rawRecall.positions) && typeof rawRecall.text === 'string') {
          normalized.proposedRecall = { positions: [...rawRecall.positions], text: rawRecall.text };
        }
        delete normalized.recall;
      }
      parsedData = normalized; candidate.data = parsedData; prepared.data = parsedData;
    }
    let issues;
    try { issues = this.#schemas.validate(parsedData, definition.typeId, definition.schemaVersion); } catch (error) {
      prepared.errorCode = 'GRAPH_ORGANIZE_SCHEMA_UNAVAILABLE';
      prepared.errorMessage = messageOf(error, 'target schema could not be validated');
      return prepared;
    }
    if (!Array.isArray(issues) || issues.length > 0) {
      prepared.errorCode = 'GRAPH_ORGANIZE_SCHEMA_INVALID';
      prepared.errorMessage = 'candidate data does not satisfy the target schema';
      prepared.details = { issueCount: Array.isArray(issues) ? issues.length : 1 };
      return prepared;
    }
    const rawText = typeof parsedData.text === 'string' ? parsedData.text : canonicalJson(parsedData);
    const valueText = normalizeValueText(rawText);
    if (valueText.length === 0) {
      prepared.errorCode = 'GRAPH_ORGANIZE_VALIDATION_FAILED';
      prepared.errorMessage = 'candidate has no usable text value';
      return prepared;
    }
    prepared.valueText = valueText;
    prepared.valueHash = sha256Hex(valueText);
    prepared.dedupeKey = sha256Hex([definition.typeId, candidate.canonicalKey, prepared.scope ?? '', prepared.environment ?? '', prepared.valueHash].join('\u0000'));
    let rows;
    try {
      rows = this.#store.all(
        `SELECT * FROM ${LEDGER_TABLE} WHERE is_fact = 1 AND type_id = ? AND canonical_key = ? `
        + "AND COALESCE(scope, '') = ? AND COALESCE(environment, '') = ? ORDER BY processed_at ASC, candidate_id ASC",
        definition.typeId, candidate.canonicalKey, prepared.scope ?? '', prepared.environment ?? '',
      );
    } catch (error) {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_STATE_INVALID', 'could not read organizer state: ' + messageOf(error, 'unknown error'));
    }
    const liveRows = [];
    for (const ledgerRow of rows) {
      if (!ledgerRow.node_id) continue;
      const node = this.#graph.getNode(ledgerRow.node_id);
      if (!node || TERMINAL_STATES.has(node.state)) continue;
      if (node.typeId !== definition.typeId) continue;
      liveRows.push({ row: ledgerRow, node });
    }
    liveRows.sort((a, b) => {
      const pa = STATE_PRIORITY.get(a.node.state) ?? 9;
      const pb = STATE_PRIORITY.get(b.node.state) ?? 9;
      return pa - pb || String(a.row.processed_at).localeCompare(String(b.row.processed_at)) || String(a.row.candidate_id).localeCompare(String(b.row.candidate_id));
    });
    prepared.liveRows = liveRows;
    const isRetire = /^(?:forget|delete|remove|retire|dismiss)$/iu.test(candidate.operation.trim());
    if (isRetire) {
      prepared.retire = true;
      prepared.targets = liveRows;
      if (liveRows.length === 0) {
        prepared.disposition = 'noop';
        prepared.errorCode = 'GRAPH_ORGANIZE_NO_TARGET';
        prepared.errorMessage = 'no live node matches the forget/retire candidate';
        prepared.reason = 'no target node';
        return prepared;
      }
      prepared.disposition = 'ready';
      return prepared;
    }
    const duplicate = liveRows.find((entry) => entry.row.dedupe_key === prepared.dedupeKey && entry.row.value_hash === prepared.valueHash);
    if (duplicate) {
      prepared.disposition = 'duplicate';
      prepared.duplicate = duplicate;
      return prepared;
    }
    const semantic = this.#semanticDuplicate(prepared);
    if (semantic) {
      prepared.disposition = 'duplicate';
      prepared.duplicate = semantic.entry;
      prepared.duplicateKind = 'semantic';
      prepared.semantic = semantic;
      return prepared;
    }
    prepared.conflicts = liveRows.filter((entry) => entry.row.value_hash !== prepared.valueHash
      && intervalOverlaps(entry.row.valid_from ?? null, entry.row.valid_until ?? null, prepared.validFrom, prepared.validUntil));
    if (prepared.typeId === 'rule.directive') {
      const seen = new Set(prepared.conflicts.map((entry) => entry.node.id));
      for (const entry of this.#ruleGrayConflicts(prepared)) {
        if (seen.has(entry.node.id)) continue;
        seen.add(entry.node.id); prepared.conflicts.push(entry);
      }
    }
    prepared.disposition = 'ready';
    return prepared;
  }

  #ruleGrayConflicts(prepared) {
    const service = this.#embeddingService();
    if (!service || typeof service.status !== 'function' || typeof service.embed !== 'function') return [];
    try {
      const status = service.status();
      if (!status || status.available !== true || typeof status.modelId !== 'string' || status.modelId.length === 0
        || !Number.isSafeInteger(status.dimension) || status.dimension < 1) return [];
      if (typeof prepared.valueText !== 'string' || prepared.valueText.length === 0) return [];
      const candidateEmbedding = service.embed(prepared.valueText);
      if (!candidateEmbedding || candidateEmbedding.modelId !== status.modelId || candidateEmbedding.dimension !== status.dimension
        || !vectorMatchesDimension(candidateEmbedding.vector, status.dimension)) return [];
      const out = [];
      for (const entry of prepared.liveRows) {
        const node = entry.node;
        if (!node || RULE_TERMINAL_STATES.has(node.state)) continue;
        const existingText = normalizeValueText(typeof node.data?.text === 'string' ? node.data.text : canonicalJson(node.data ?? {}));
        if (existingText.length === 0) continue;
        const embedded = service.embed(existingText);
        if (!embedded || embedded.modelId !== status.modelId || embedded.dimension !== status.dimension
          || !vectorMatchesDimension(embedded.vector, status.dimension)) continue;
        const similarity = vectorCosine(candidateEmbedding.vector, embedded.vector);
        if (similarity === null || similarity < RULE_GRAY_CONFLICT_THRESHOLD || similarity >= SEMANTIC_DUPLICATE_THRESHOLD) continue;
        out.push({ ...entry, similarity });
      }
      return out;
    } catch { return []; }
  }

  #ruleStance(prepared) {
    const event = prepared.sourceEvent;
    const body = typeof prepared.data?.text === 'string' ? prepared.data.text : '';
    if (event && event.actorRole === 'user' && typeof event.text === 'string' && body.length > 0) {
      const at = event.text.indexOf(body);
      if (at >= 0) {
        return { stance: 'supports', independenceKey: 'rule-user-message:' + sha256Hex(String(event.sessionId ?? '') + '\u0000' + event.eventId), excerpt: event.text.slice(at, at + 500) };
      }
    }
    return { stance: 'context', independenceKey: prepared.candidate.independenceKey, excerpt: typeof prepared.valueText === 'string' ? prepared.valueText.slice(0, 500) : null };
  }

  #applyRuleConflicts(prepared, node, reviewer, effectivePolicyVersion) {
    const ids = [];
    for (const entry of prepared.conflicts) {
      const peer = this.#graph.getNode(entry.node.id);
      if (!peer || RULE_TERMINAL_STATES.has(peer.state) || peer.id === node.id) continue;
      const commandId = `graph-organize:${prepared.candidate.candidateId}:conflicts-with:${peer.id}`;
      this.#gate.submit({ kind: 'edge.create', commandId, fromId: node.id, toId: peer.id, relation: 'conflicts-with', actor: 'graph-organize', reason: 'auto-governor:' + effectivePolicyVersion });
      ids.push(peer.id);
    }
    return ids;
  }

  #ruleSuppression(prepared, nowMs) {
    let nodes = [];
    try { nodes = this.#graph.listNodes({ typeId: 'rule.directive' }); } catch { nodes = []; }
    const activeConstitution = (nodes || []).find((node) => node && node.typeId === 'rule.directive' && node.state === 'active' && ruleTierOf(node) === 'constitution');
    const topic = ruleTopicKeyOf(prepared.data);
    const touchesConstitution = activeConstitution && ((prepared.conflicts || []).some((entry) => entry.node.id === activeConstitution.id) || ruleTopicKeyOf(activeConstitution.data) === topic);
    if (touchesConstitution) return { reason: 'constitution-protected', nodeId: activeConstitution.id };
    const recent = (nodes || []).find((node) => node && node.typeId === 'rule.directive' && !RULE_TERMINAL_STATES.has(node.state) && ruleTopicKeyOf(node.data) === topic
      && Number.isFinite(Date.parse(String(node.updatedAt ?? ''))) && nowMs - Date.parse(String(node.updatedAt)) < RULE_PROPOSAL_COOLDOWN_MS);
    if (recent) return { reason: 'proposal-cooldown', nodeId: recent.id };
    return null;
  }

  #applyRuleSuppressed(prepared, threshold, reviewer, effectivePolicyVersion, evidenceRecord, reason, now) {
    const result = this.#baseResult(prepared, { status: 'draft', decision: 'draft', nodeId: null, retiredNodeIds: [], supersedes: [], policyVersion: effectivePolicyVersion, reviewer, threshold });
    result.suppressed = true; result.suppressedReason = reason;
    this.#appendAudit(prepared.candidate.candidateId, { action: 'rule.suppressed', decision: 'draft', reviewer, detail: { reason, requestedDecision: threshold.decision, policyVersion: effectivePolicyVersion }, now });
    this.#saveLedger(prepared, { status: 'draft', decision: 'draft', nodeId: null, policyVersion: effectivePolicyVersion, reviewer, supersedes: [], rules: threshold.rules, evidence: evidenceRecord, result, isFact: 0, now });
    return result;
  }

  #thresholdContext(prepared) {
    const candidate = deepFreeze(deepClone(prepared.candidate));
    const summarize = (entry) => {
      let observedOutcome = entry.row.observed_outcome ?? null;
      if (observedOutcome === null) {
        const source = this.#store.get(`SELECT observed_outcome FROM ${CANDIDATE_TABLE} WHERE candidate_id = ?`, entry.row.candidate_id);
        observedOutcome = source?.observed_outcome ?? null;
      }
      return {
        candidateId: entry.row.candidate_id,
        nodeId: entry.node.id,
        state: entry.node.state,
        revision: entry.node.revision,
        typeId: entry.node.typeId,
        schemaVersion: entry.node.schemaVersion,
        canonicalKey: entry.row.canonical_key,
        scope: entry.row.scope ?? null,
        environment: entry.row.environment ?? null,
        valueHash: entry.row.value_hash,
        validFrom: entry.row.valid_from ?? null,
        validUntil: entry.row.valid_until ?? null,
        observedOutcome,
      };
    };
    return deepFreeze({
      candidate,
      candidateId: candidate.candidateId,
      kind: candidate.kind,
      typeId: prepared.typeId,
      schemaVersion: prepared.schemaVersion,
      operation: candidate.operation,
      canonicalKey: prepared.canonicalKey,
      scope: prepared.scope,
      environment: prepared.environment,
      normalizedText: prepared.valueText,
      data: candidate.data,
      sourceRefs: candidate.sourceRefs,
      independenceKey: candidate.independenceKey,
      observedOutcome: candidate.observedOutcome,
      extractor: candidate.extractor,
      candidatePolicyVersion: candidate.policyVersion,
      existing: prepared.liveRows.map(summarize),
      conflicts: prepared.conflicts.map(summarize),
      retire: prepared.retire,
      runtimePolicyVersion: this.#policyVersion,
      providerId: this.#thresholdProvider?.id ?? null,
    });
  }

  #saveLedger(prepared, fields) {
    const candidate = prepared.candidate;
    const candidateId = candidate.candidateId;
    const result = fields.result;
    const supersedes = Array.isArray(fields.supersedes) ? fields.supersedes : [];
    this.#store.run(
      `INSERT INTO ${LEDGER_TABLE} (candidate_id, status, decision, node_id, duplicate_of, type_id, schema_version, kind, `
      + 'canonical_key, scope, environment, observed_outcome, value_hash, dedupe_key, valid_from, valid_until, policy_version, reviewer, '
      + 'supersedes_json, rules_json, evidence_json, error_code, error_message, result_json, is_fact, processed_at) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      candidateId, fields.status, fields.decision ?? null, fields.nodeId ?? null, fields.duplicateOf ?? null,
      prepared.typeId ?? null, prepared.schemaVersion ?? null, candidate.kind ?? null,
      prepared.canonicalKey ?? null, prepared.scope ?? null, prepared.environment ?? null,
      candidate.observedOutcome ?? null,
      prepared.valueHash ?? null, prepared.dedupeKey ?? null, prepared.validFrom ?? null, prepared.validUntil ?? null,
      fields.policyVersion ?? this.#policyVersion, fields.reviewer ?? null,
      JSON.stringify(supersedes),
      fields.rules === undefined || fields.rules === null ? null : jsonOrFallback(fields.rules, 'null'),
      fields.evidence === undefined || fields.evidence === null ? null : jsonOrFallback(fields.evidence, 'null'),
      fields.errorCode ?? null, fields.errorMessage ?? null,
      jsonOrFallback(result, '{}'), fields.isFact ? 1 : 0, fields.now,
    );
  }

  #appendAudit(candidateId, entry) {
    this.#store.run(
      `INSERT INTO ${AUDIT_TABLE} (candidate_id, node_id, action, from_state, to_state, decision, reviewer, rules_json, evidence_json, detail_json, created_at) `
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      candidateId, entry.nodeId ?? null, entry.action, entry.fromState ?? null, entry.toState ?? null,
      entry.decision ?? null, entry.reviewer ?? null,
      entry.rules === undefined || entry.rules === null ? null : jsonOrFallback(entry.rules, 'null'),
      entry.evidence === undefined || entry.evidence === null ? null : jsonOrFallback(entry.evidence, 'null'),
      entry.detail === undefined || entry.detail === null ? null : jsonOrFallback(entry.detail, 'null'),
      entry.now,
    );
  }

  #baseResult(prepared, fields) {
    const candidate = prepared.candidate;
    return {
      status: fields.status,
      decision: fields.decision ?? null,
      candidateId: candidate.candidateId,
      kind: candidate.kind ?? null,
      typeId: prepared.typeId ?? null,
      schemaVersion: prepared.schemaVersion ?? null,
      canonicalKey: prepared.canonicalKey ?? null,
      scope: prepared.scope ?? null,
      environment: prepared.environment ?? null,
      nodeId: fields.nodeId ?? null,
      duplicateOf: fields.duplicateOf ?? null,
      supersedes: fields.supersedes ?? [],
      retiredNodeIds: fields.retiredNodeIds ?? [],
      policyVersion: fields.policyVersion ?? this.#policyVersion,
      reviewer: fields.reviewer ?? null,
      threshold: fields.threshold ?? null,
      errorCode: fields.errorCode ?? null,
      errorMessage: fields.errorMessage ?? null,
      reason: fields.reason ?? null,
      ...(fields.evidenceSummary ?? {}),
      ...(fields.duplicateKind !== undefined ? {
        duplicateKind: fields.duplicateKind, similarity: fields.similarity ?? null,
        modelId: fields.modelId ?? null, threshold: fields.threshold ?? null,
      } : {}),
      alreadyOrganized: false,
    };
  }

  #recordTerminal(prepared) {
    return this.#store.transaction(() => {
      const now = nowIso();
      const status = prepared.disposition === 'skip' ? 'skipped' : prepared.disposition === 'noop' ? 'noop' : 'rejected';
      const decision = prepared.disposition === 'skip' ? 'skip' : prepared.disposition === 'noop' ? 'noop' : 'reject';
      const result = this.#baseResult(prepared, {
        status, decision, errorCode: prepared.errorCode, errorMessage: prepared.errorMessage,
        reason: prepared.reason ?? prepared.errorMessage, policyVersion: this.#policyVersion, reviewer: null,
      });
      this.#appendAudit(prepared.candidate.candidateId, {
        action: status === 'rejected' ? 'reject' : status === 'skipped' ? 'skip' : 'noop',
        decision, detail: { errorCode: prepared.errorCode, errorMessage: prepared.errorMessage, details: prepared.details ?? null },
        now,
      });
      this.#saveLedger(prepared, {
        status, decision, policyVersion: this.#policyVersion, reviewer: null, rules: null, evidence: null,
        errorCode: prepared.errorCode, errorMessage: prepared.errorMessage, result, isFact: 0, now,
      });
      return result;
    });
  }

  #buildEvidenceRecord(prepared, threshold) {
    const candidate = prepared.candidate;
    return {
      candidateId: candidate.candidateId,
      typeId: prepared.typeId,
      schemaVersion: prepared.schemaVersion,
      canonicalKey: prepared.canonicalKey,
      scope: prepared.scope,
      environment: prepared.environment,
      sourceRefs: [...candidate.sourceRefs],
      independenceKey: candidate.independenceKey,
      observedOutcome: candidate.observedOutcome,
      extractor: candidate.extractor,
      candidatePolicyVersion: candidate.policyVersion,
      thresholdEvidence: threshold?.evidence ?? null,
    };
  }

  #attachGovernanceEvidence(nodeId, prepared, reviewer, stance, now, includeFeedback = true) {
    const candidate = prepared.candidate;
    const summary = { sourcesAdded: 0, sourcesReused: 0, evidenceAdded: 0, evidenceSkipped: 0, feedbackAdded: 0, feedbackSkipped: 0 };
    const existingEvidence = new Set(this.#governance.listEvidence({ nodeId }).map((item) => item.id));
    const ruleStance = prepared.typeId === 'rule.directive' ? this.#ruleStance(prepared) : null;
    const effectiveStance = ruleStance ? ruleStance.stance : stance;
    const effectiveKey = ruleStance ? ruleStance.independenceKey : candidate.independenceKey;
    const effectiveExcerpt = ruleStance ? ruleStance.excerpt : (typeof prepared.valueText === 'string' ? prepared.valueText.slice(0, 500) : null);
    const refs = [...new Set(candidate.sourceRefs)];
    if (ruleStance) refs.splice(1);
    for (const ref of refs) {
      const sourceId = 'auto-source:' + sha256Hex(ref).slice(0, 32);
      let source = this.#governance.getSource(sourceId);
      if (!source) {
        source = this.#governance.addSource({
          id: sourceId, kind: 'auto-production', uri: ref, occurredAt: candidate.createdAt ?? undefined,
          metadata: { sourceRef: ref },
        });
        summary.sourcesAdded += 1;
      } else {
        summary.sourcesReused += 1;
      }
      const evidenceId = 'auto-evidence:' + sha256Hex([nodeId, source.id, effectiveKey, effectiveStance].join('\u0000')).slice(0, 32);
      if (existingEvidence.has(evidenceId)) {
        summary.evidenceSkipped += 1;
        continue;
      }
      this.#governance.addEvidence({
        id: evidenceId, nodeId, sourceId: source.id, stance: effectiveStance, independenceKey: effectiveKey,
        excerpt: effectiveExcerpt === null ? undefined : effectiveExcerpt, actor: reviewer,
      });
      existingEvidence.add(evidenceId);
      summary.evidenceAdded += 1;
    }
    if (includeFeedback && candidate.observedOutcome !== null
      && ['helped', 'hurt', 'neutral'].includes(candidate.observedOutcome)) {
      const existingFeedback = new Set(this.#governance.listFeedback({ nodeId }).map((item) => item.id));
      const feedbackId = 'auto-feedback:' + sha256Hex(candidate.candidateId).slice(0, 32);
      if (existingFeedback.has(feedbackId)) summary.feedbackSkipped += 1;
      else {
        this.#governance.recordFeedback({
          id: feedbackId, nodeId, outcome: candidate.observedOutcome, actor: reviewer,
          note: 'auto-governed candidate observed outcome',
        });
        summary.feedbackAdded += 1;
      }
    }
    return summary;
  }

  #attachCarriedGovernanceEvidence(nodeId, prepared, reviewer) {
    const summary = { sourcesAdded: 0, sourcesReused: 0, evidenceAdded: 0, evidenceSkipped: 0, feedbackAdded: 0, feedbackSkipped: 0 };
    if (!Array.isArray(prepared.liveRows) || prepared.liveRows.length === 0) return summary;
    const currentEvidence = this.#governance.listEvidence({ nodeId });
    const existingEvidence = new Set(currentEvidence.map((item) => item.id));
    // Carry one support per independence key; repeated evidence from the same key must never
    // be inflated into multiple apparent supports on the replacement node.
    const carriedKeys = new Set(currentEvidence
      .filter((item) => item && item.stance === 'supports' && typeof item.independenceKey === 'string' && item.independenceKey.trim().length > 0)
      .map((item) => item.independenceKey.trim()));
    const currentFeedback = this.#governance.listFeedback({ nodeId });
    const existingFeedback = new Set(currentFeedback.map((item) => item.id));
    const carriedOutcomes = new Set(currentFeedback
      .filter((item) => item && (item.outcome === 'helped' || item.outcome === 'hurt'))
      .map((item) => item.outcome));
    const seenOld = new Set();
    for (const entry of prepared.liveRows) {
      const oldNode = entry && entry.node;
      if (!oldNode || typeof oldNode.id !== 'string' || oldNode.id === nodeId || seenOld.has(oldNode.id)) continue;
      seenOld.add(oldNode.id);
      const oldEvidence = this.#governance.listEvidence({ nodeId: oldNode.id });
      for (const item of Array.isArray(oldEvidence) ? oldEvidence : []) {
        if (!item || item.stance !== 'supports') continue;
        const independenceKey = typeof item.independenceKey === 'string' ? item.independenceKey.trim() : '';
        if (independenceKey.length === 0 || carriedKeys.has(independenceKey)) continue;
        const sourceId = typeof item.sourceId === 'string' ? item.sourceId : '';
        if (sourceId.length === 0) continue;
        const source = this.#governance.getSource(sourceId);
        if (!source) continue;
        carriedKeys.add(independenceKey);
        const evidenceId = 'auto-evidence:' + sha256Hex([nodeId, sourceId, independenceKey, 'supports'].join('\u0000')).slice(0, 32);
        if (existingEvidence.has(evidenceId)) { summary.evidenceSkipped += 1; continue; }
        const excerpt = typeof item.excerpt === 'string' && item.excerpt.length > 0 ? item.excerpt.slice(0, 500) : undefined;
        this.#governance.addEvidence({
          id: evidenceId, nodeId, sourceId, stance: 'supports', independenceKey,
          ...(excerpt === undefined ? {} : { excerpt }),
          actor: typeof item.actor === 'string' && item.actor.length > 0 ? item.actor : reviewer,
        });
        existingEvidence.add(evidenceId);
        summary.evidenceAdded += 1;
      }
      const oldFeedback = this.#governance.listFeedback({ nodeId: oldNode.id });
      const realOutcomes = new Set();
      for (const item of Array.isArray(oldFeedback) ? oldFeedback : []) {
        if (item && (item.outcome === 'helped' || item.outcome === 'hurt')) realOutcomes.add(item.outcome);
      }
      const recorded = entry.row && (entry.row.observed_outcome === 'helped' || entry.row.observed_outcome === 'hurt')
        ? entry.row.observed_outcome : null;
      if (recorded !== null) realOutcomes.add(recorded);
      for (const outcome of realOutcomes) {
        if (carriedOutcomes.has(outcome)) continue;
        carriedOutcomes.add(outcome);
        const feedbackId = 'auto-carried-feedback:' + sha256Hex([nodeId, outcome].join('\u0000')).slice(0, 32);
        if (existingFeedback.has(feedbackId)) { summary.feedbackSkipped += 1; continue; }
        this.#governance.recordFeedback({
          id: feedbackId, nodeId, outcome, actor: reviewer,
          note: 'carried outcome (origin node ' + oldNode.id + ')',
        });
        existingFeedback.add(feedbackId);
        summary.feedbackAdded += 1;
      }
    }
    return summary;
  }

  #recordSupersedeContext({ oldNode, oldRow, oldState, newNodeId, prepared, reviewer, effectivePolicyVersion, threshold, evidenceRecord, edgeId, now }) {
    const candidate = prepared.candidate;
    const oldNodeId = oldNode.id;
    const reference = candidate.sourceRefs[0];
    const sourceId = 'auto-source:' + sha256Hex(reference).slice(0, 32);
    const contextId = 'auto-supersede-context:' + sha256Hex([oldNodeId, newNodeId, candidate.candidateId].join('\u0000')).slice(0, 32);
    const reviewId = 'auto-supersede-review:' + sha256Hex([oldNodeId, newNodeId, candidate.candidateId].join('\u0000')).slice(0, 32);
    const existingEvidence = new Set(this.#governance.listEvidence({ nodeId: oldNodeId }).map((item) => item.id));
    let contextAdded = false;
    if (!existingEvidence.has(contextId)) {
      this.#governance.addEvidence({
        id: contextId, nodeId: oldNodeId, sourceId, stance: 'context',
        excerpt: 'superseded by ' + newNodeId + ' (candidate ' + candidate.candidateId + ')',
        actor: reviewer,
      });
      contextAdded = true;
    }
    let reviewAdded = false;
    const existingReviews = this.#governance.listReviews({ nodeId: oldNodeId });
    if (!existingReviews.some((item) => item.id === reviewId)) {
      const note = jsonOrFallback({
        action: 'superseded',
        oldNodeId,
        oldCandidateId: oldRow.candidate_id ?? null,
        replacementNodeId: newNodeId,
        replacementCandidateId: candidate.candidateId,
        previousState: oldState,
        policyVersion: effectivePolicyVersion,
        reason: threshold.reason ?? null,
        rules: threshold.rules ?? [],
        evidence: evidenceRecord,
        chain: { oldNodeId, replacementNodeId: newNodeId, replacementCandidateId: candidate.candidateId, edgeId, contextEvidenceId: contextId },
      }, '{}');
      this.#governance.recordReview({ id: reviewId, nodeId: oldNodeId, decision: 'approve', reviewer, note });
      reviewAdded = true;
    }
    this.#appendAudit(candidate.candidateId, {
      nodeId: oldNodeId, action: 'supersede.context', fromState: oldState, toState: 'superseded',
      decision: threshold.decision, reviewer, evidence: evidenceRecord,
      detail: {
        supersededBy: newNodeId, replacementCandidateId: candidate.candidateId, oldCandidateId: oldRow.candidate_id ?? null,
        edgeId, contextEvidenceId: contextId, contextAdded, reviewId, reviewAdded,
        reason: threshold.reason ?? null, policyVersion: effectivePolicyVersion,
      },
      now,
    });
    return { contextAdded, reviewAdded, contextId, reviewId };
  }

  #recordGovernanceReview(nodeId, prepared, decision, reviewer, threshold, effectivePolicyVersion, evidenceRecord, now, requestedDecision = threshold.decision) {
    const candidate = prepared.candidate;
    const reviewId = 'auto-review:' + sha256Hex([candidate.candidateId, nodeId, decision].join('\u0000')).slice(0, 32);
    const existing = this.#governance.listReviews({ nodeId }).some((item) => item.id === reviewId);
    if (existing) return { added: false, reviewId, decision };
    const noteValue = {
      candidateId: candidate.candidateId,
      typeId: prepared.typeId,
      canonicalKey: prepared.canonicalKey,
      scope: prepared.scope,
      environment: prepared.environment,
      thresholdDecision: threshold.decision,
      policyVersion: effectivePolicyVersion,
      reason: threshold.reason ?? null,
      rules: threshold.rules ?? [],
      evidence: evidenceRecord,
    };
    if (threshold.decision === 'draft' || requestedDecision !== threshold.decision) noteValue.requestedDecision = requestedDecision;
    const note = jsonOrFallback(noteValue, '{}');
    this.#governance.recordReview({ id: reviewId, nodeId, decision, reviewer, note });
    return { added: true, reviewId, decision };
  }

  #writeCreate(prepared, nodeId, reviewer, effectivePolicyVersion, now, threshold) {
    const candidate = prepared.candidate;
    const commandId = `graph-organize:${candidate.candidateId}:create`;
    const node = this.#gate.submit({
      kind: 'node.create', commandId, id: nodeId,
      typeId: prepared.typeId, schemaVersion: prepared.schemaVersion, data: prepared.data,
      actor: 'graph-organize', reason: 'auto-governor:' + effectivePolicyVersion,
    });
    this.#appendAudit(candidate.candidateId, {
      nodeId: node.id, action: 'node.create', toState: node.state, decision: threshold.decision,
      reviewer, detail: { commandId, typeId: prepared.typeId, schemaVersion: prepared.schemaVersion }, now,
    });
    return node;
  }

  #applyTransitionPath(prepared, nodeId, path, scope, decision, reviewer, effectivePolicyVersion, now) {
    const candidate = prepared.candidate;
    let node = this.#graph.getNode(nodeId);
    if (!node) throw new GraphOrganizeError('GRAPH_ORGANIZE_NODE_MISSING', 'node disappeared during transition path: ' + nodeId);
    for (let index = 0; index < path.length; index += 1) {
      const toState = path[index];
      const commandId = `graph-organize:${candidate.candidateId}:transition:${scope}:${index}:${toState}`;
      const fromState = node.state;
      const next = this.#gate.submit({
        kind: 'node.transition', commandId, nodeId: node.id, expectedRevision: node.revision, toState,
        actor: 'graph-organize', reason: 'auto-governor:' + effectivePolicyVersion,
      });
      this.#appendAudit(candidate.candidateId, {
        nodeId: node.id, action: 'node.transition', fromState, toState: next.state, decision,
        reviewer, detail: { commandId }, now,
      });
      node = next;
    }
    return node;
  }

  #applyDuplicate(prepared) {
    const target = prepared.duplicate;
    const candidate = prepared.candidate;
    const semantic = prepared.semantic ?? null;
    const duplicateKind = prepared.duplicateKind ?? 'exact';
    return this.#store.transaction(() => {
      const now = nowIso();
      const policyVersion = this.#thresholdProvider?.policyVersion ?? this.#policyVersion;
      const reviewer = 'auto-governor:' + policyVersion;
      const evidenceRecord = this.#buildEvidenceRecord(prepared, null);
      const summary = this.#attachGovernanceEvidence(target.node.id, prepared, reviewer, 'supports', now, true);
      this.#appendAudit(candidate.candidateId, {
        nodeId: target.node.id, action: 'dedupe.evidence', decision: 'duplicate', reviewer,
        evidence: evidenceRecord, detail: {
          duplicateOf: target.node.id, originalCandidateId: target.row.candidate_id, ...summary,
          duplicateKind, similarity: semantic?.similarity ?? null, modelId: semantic?.modelId ?? null,
          threshold: semantic?.threshold ?? null,
        }, now,
      });
      const result = this.#baseResult(prepared, {
        status: 'duplicate', decision: 'duplicate', nodeId: target.node.id, duplicateOf: target.node.id,
        policyVersion, reviewer, evidenceSummary: summary,
        ...(semantic ? { duplicateKind, similarity: semantic.similarity, modelId: semantic.modelId, threshold: semantic.threshold } : {}),
      });
      this.#saveLedger(prepared, {
        status: 'duplicate', decision: 'duplicate', nodeId: target.node.id, duplicateOf: target.node.id,
        policyVersion, reviewer, rules: null, evidence: evidenceRecord, result, isFact: 0, now,
      });
      return result;
    });
  }

  #applyDecision(prepared, threshold) {
    const candidate = prepared.candidate;
    const effectivePolicyVersion = threshold.policyVersion
      ?? this.#thresholdProvider?.policyVersion ?? this.#policyVersion;
    const reviewer = 'auto-governor:' + effectivePolicyVersion;
    const requestedDecision = threshold.decision;
    // A3 defense in depth: a directive suggestion is advisory only. Both the RulePack
    // v2 draft verdict and any forced active verdict from another provider stay drafts.
    if (prepared.typeId === 'rule.directive' && (threshold.decision === 'active' || threshold.decision === 'draft')) {
      threshold = { ...threshold, decision: 'draft' };
    }
    const advisoryDraft = threshold.decision === 'draft';
    return this.#store.transaction(() => {
      const now = nowIso();
      const evidenceRecord = this.#buildEvidenceRecord(prepared, threshold);
      this.#appendAudit(candidate.candidateId, {
        action: 'threshold', decision: threshold.decision, reviewer, rules: threshold.rules,
        evidence: evidenceRecord,
        detail: {
          reason: threshold.reason ?? null, policyVersion: effectivePolicyVersion,
          thresholdPolicyVersion: threshold.policyVersion ?? null,
          candidatePolicyVersion: candidate.policyVersion, retire: prepared.retire,
          ...(advisoryDraft ? { requestedDecision, effectiveDecision: 'draft' } : {}),
        }, now,
      });
      if (prepared.retire) {
        if (advisoryDraft) return this.#applyDraftOnlyRetire(prepared, threshold, reviewer, effectivePolicyVersion, evidenceRecord, now);
        return this.#applyRetireInside(prepared, threshold, reviewer, effectivePolicyVersion, evidenceRecord, now);
      }
      if (prepared.typeId === 'rule.directive' && advisoryDraft) {
        const suppression = this.#ruleSuppression(prepared, Date.parse(now));
        if (suppression) return this.#applyRuleSuppressed(prepared, threshold, reviewer, effectivePolicyVersion, evidenceRecord, suppression.reason, now);
      }
      const definition = prepared.definition;
      const nodeId = 'auto:' + candidate.candidateId;
      if (this.#graph.getNode(nodeId)) {
        throw new GraphOrganizeError('GRAPH_ORGANIZE_NODE_CONFLICT', 'deterministic node id already exists: ' + nodeId);
      }
      let node = this.#writeCreate(prepared, nodeId, reviewer, effectivePolicyVersion, now, threshold);
      let conflictIds = [];
      if (prepared.typeId === 'rule.directive') {
        conflictIds = this.#applyRuleConflicts(prepared, node, reviewer, effectivePolicyVersion);
        if (conflictIds.length > 0) this.#appendAudit(candidate.candidateId, { nodeId: node.id, action: 'rule.conflict', decision: 'draft', reviewer, detail: { conflictsWith: conflictIds, policyVersion: effectivePolicyVersion }, now });
      }
      let targetState = null;
      let path = null;
      if (threshold.decision === 'active') {
        targetState = 'active';
        path = findTransitionPath(definition, node.state, targetState);
        if (path === null) {
          throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_UNSATISFIABLE', `type ${definition.typeId}@${definition.schemaVersion} cannot reach active`);
        }
      } else if (threshold.decision === 'reject') {
        targetState = definition.states.includes('rejected') ? 'rejected' : (definition.states.includes('retired') ? 'retired' : null);
        if (targetState) path = findTransitionPath(definition, node.state, targetState);
        if (targetState && path === null) {
          targetState = definition.states.includes('retired') ? 'retired' : null;
          path = targetState ? findTransitionPath(definition, node.state, targetState) : null;
        }
        if (path === null) {
          throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_UNSATISFIABLE', `type ${definition.typeId}@${definition.schemaVersion} cannot reach a rejected or retired terminal state for a rejected candidate (current state: ${node.state})`);
        }
      } else if (threshold.decision === 'dormant' && definition.states.includes('dormant') && node.state !== 'dormant') {
        const dormantPath = findTransitionPath(definition, node.state, 'dormant');
        if (dormantPath !== null) path = dormantPath;
      }
      if (threshold.decision === 'dormant' && node.state === 'active' && (!path || path.length === 0)) {
        throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_UNSATISFIABLE', `type ${definition.typeId}@${definition.schemaVersion} cannot represent a dormant decision without leaving the active state`);
      }
      if (path && path.length > 0) {
        node = this.#applyTransitionPath(prepared, node.id, path, 'new', threshold.decision, reviewer, effectivePolicyVersion, now);
      }
      // Persist the candidate's own provenance before supersede context links refer to its
      // source row. Any later failure still rolls this back inside the same transaction.
      const ownSummary = this.#attachGovernanceEvidence(node.id, prepared, reviewer, 'supports', now, true);
      const supersedes = [];
      if (threshold.decision === 'active') {
        for (const old of prepared.conflicts) {
          const oldNode = this.#graph.getNode(old.node.id);
          if (!oldNode || TERMINAL_STATES.has(oldNode.state)) continue;
          const oldState = oldNode.state;
          const supersedePath = findTransitionPath(definition, oldNode.state, 'superseded');
          if (supersedePath === null) {
            throw new GraphOrganizeError('GRAPH_ORGANIZE_SUPERSEDE_UNSATISFIABLE', `type ${definition.typeId}@${definition.schemaVersion} cannot supersede node ${oldNode.id} from ${oldNode.state}`);
          }
          const scope = 'supersede:' + sha256Hex(oldNode.id).slice(0, 12);
          this.#applyTransitionPath(prepared, oldNode.id, supersedePath, scope, threshold.decision, reviewer, effectivePolicyVersion, now);
          const edgeCommandId = `graph-organize:${candidate.candidateId}:edge:${oldNode.id}`;
          const edge = this.#gate.submit({
            kind: 'edge.create', commandId: edgeCommandId, fromId: oldNode.id, relation: 'superseded-by', toId: node.id,
            actor: 'graph-organize', reason: 'auto-governor:' + effectivePolicyVersion,
          });
          this.#appendAudit(candidate.candidateId, {
            nodeId: oldNode.id, action: 'edge.create', decision: threshold.decision, reviewer,
            detail: { commandId: edgeCommandId, edgeId: edge.id, fromId: oldNode.id, relation: 'superseded-by', toId: node.id }, now,
          });
          this.#recordSupersedeContext({
            oldNode, oldRow: old.row, oldState, newNodeId: node.id, prepared, reviewer,
            effectivePolicyVersion, threshold, evidenceRecord, edgeId: edge.id, now,
          });
          supersedes.push(oldNode.id);
        }
      }
      const summary = { ...ownSummary };
      if (threshold.decision === 'active') {
        const carried = this.#attachCarriedGovernanceEvidence(node.id, prepared, reviewer);
        for (const key of Object.keys(summary)) summary[key] += carried[key] ?? 0;
      }
      const reviewDecision = threshold.decision === 'active' ? 'approve' : (threshold.decision === 'dormant' || threshold.decision === 'draft') ? 'defer' : 'reject';
      const review = this.#recordGovernanceReview(node.id, prepared, reviewDecision, reviewer, threshold, effectivePolicyVersion, evidenceRecord, now, requestedDecision);
      this.#appendAudit(candidate.candidateId, {
        nodeId: node.id, action: 'governance.review', decision: threshold.decision, reviewer,
        detail: { ...summary, reviewDecision, reviewId: review.reviewId, reviewAdded: review.added, policyVersion: effectivePolicyVersion }, now,
      });
      const status = threshold.decision === 'active' ? 'active' : threshold.decision === 'dormant' ? 'dormant' : threshold.decision === 'draft' ? 'draft' : 'rejected';
      const result = this.#baseResult(prepared, {
        status, decision: threshold.decision, nodeId: node.id, supersedes,
        policyVersion: effectivePolicyVersion, reviewer, threshold, evidenceSummary: summary,
      });
      if (conflictIds.length > 0) result.conflictsWith = conflictIds;
      this.#saveLedger(prepared, {
        status, decision: threshold.decision, nodeId: node.id, policyVersion: effectivePolicyVersion, reviewer,
        supersedes, rules: threshold.rules, evidence: evidenceRecord, result, isFact: 1, now,
      });
      return result;
    });
  }

  #applyDraftOnlyRetire(prepared, threshold, reviewer, effectivePolicyVersion, evidenceRecord, now) {
    const totals = { sourcesAdded: 0, sourcesReused: 0, evidenceAdded: 0, evidenceSkipped: 0, feedbackAdded: 0, feedbackSkipped: 0 };
    const result = this.#baseResult(prepared, {
      status: 'draft', decision: 'draft', nodeId: null, retiredNodeIds: [], supersedes: [],
      policyVersion: effectivePolicyVersion, reviewer, threshold, evidenceSummary: totals,
    });
    this.#saveLedger(prepared, {
      status: 'draft', decision: 'draft', nodeId: null, policyVersion: effectivePolicyVersion, reviewer,
      supersedes: [], rules: threshold.rules, evidence: evidenceRecord, result, isFact: 0, now,
    });
    return result;
  }

  #applyRetireInside(prepared, threshold, reviewer, effectivePolicyVersion, evidenceRecord, now) {
    const candidate = prepared.candidate;
    const definition = prepared.definition;
    const retiredNodeIds = [];
    const totals = { sourcesAdded: 0, sourcesReused: 0, evidenceAdded: 0, evidenceSkipped: 0, feedbackAdded: 0, feedbackSkipped: 0 };
    if (threshold.decision === 'active') {
      for (const target of prepared.targets) {
        const current = this.#graph.getNode(target.node.id);
        if (!current || current.state === 'retired') {
          if (current) retiredNodeIds.push(current.id);
          continue;
        }
        const targetState = definition.states.includes('retired') ? 'retired' : (definition.states.includes('rejected') ? 'rejected' : null);
        const path = targetState ? findTransitionPath(definition, current.state, targetState) : null;
        if (path === null) {
          throw new GraphOrganizeError('GRAPH_ORGANIZE_RETIRE_UNSATISFIABLE', `type ${definition.typeId}@${definition.schemaVersion} cannot retire node ${current.id} from ${current.state}`);
        }
        if (path.length > 0) {
          this.#applyTransitionPath(prepared, current.id, path, 'retire:' + sha256Hex(current.id).slice(0, 12), threshold.decision, reviewer, effectivePolicyVersion, now);
        }
        const summary = this.#attachGovernanceEvidence(current.id, prepared, reviewer, 'contradicts', now, false);
        for (const key of Object.keys(totals)) totals[key] += summary[key];
        const review = this.#recordGovernanceReview(current.id, prepared, 'approve', reviewer, threshold, effectivePolicyVersion, evidenceRecord, now);
        this.#appendAudit(candidate.candidateId, {
          nodeId: current.id, action: 'governance.review', decision: threshold.decision, reviewer,
          detail: { ...summary, reviewDecision: 'approve', reviewId: review.reviewId, reviewAdded: review.added, policyVersion: effectivePolicyVersion, retired: true }, now,
        });
        retiredNodeIds.push(current.id);
      }
    }
    const status = threshold.decision === 'active' ? 'retired' : threshold.decision === 'dormant' ? 'dormant' : 'rejected';
    const result = this.#baseResult(prepared, {
      status, decision: threshold.decision, nodeId: retiredNodeIds.length === 1 ? retiredNodeIds[0] : null,
      retiredNodeIds, policyVersion: effectivePolicyVersion, reviewer, threshold, evidenceSummary: totals,
    });
    this.#saveLedger(prepared, {
      status, decision: threshold.decision, nodeId: result.nodeId, policyVersion: effectivePolicyVersion, reviewer,
      rules: threshold.rules, evidence: evidenceRecord, result, isFact: 0, now,
    });
    return result;
  }

  #expireDue(input) {
    if (!this.#isEnabled()) {
      return {
        status: 'paused', state: 'paused', enabled: false, code: 'GRAPH_ORGANIZE_FEATURE_DISABLED', reason: 'graph.organize is disabled',
        now: null, limit: null, scanned: 0, due: 0, transitioned: 0, expired: 0, staled: 0, remainingDue: 0, errors: [], results: [],
      };
    }
    if (input === undefined) input = {};
    if (!isPlainObject(input)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'expireDue input must be an object');
    for (const key of Object.keys(input)) if (!['now', 'limit'].includes(key)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'unknown expireDue field: ' + key);
    let limit = this.#defaultLimit;
    if (input.limit !== undefined) {
      if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > this.#maxLimit) {
        throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', `limit must be an integer 1..${this.#maxLimit}`);
      }
      limit = input.limit;
    }
    let nowMs;
    if (input.now === undefined) nowMs = Date.now();
    else if (typeof input.now === 'number' && Number.isFinite(input.now)) nowMs = input.now;
    else if (typeof input.now === 'string' && input.now.trim().length > 0 && !Number.isNaN(Date.parse(input.now))) nowMs = Date.parse(input.now);
    else throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'expireDue now must be a finite timestamp or ISO date string');
    const nowDate = new Date(nowMs);
    if (!Number.isFinite(nowDate.getTime())) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'expireDue now is outside the supported date range');
    const sweepNow = nowDate.toISOString();
    if (typeof this.#graph.listNodes !== 'function') throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'expireDue needs gamGraph.listNodes');
    this.#ensureSchema();
    let activeNodes;
    try { activeNodes = this.#graph.listNodes({ state: 'active' }); } catch (error) {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_STATE_INVALID', 'could not list active nodes: ' + messageOf(error, 'unknown error'));
    }
    if (!Array.isArray(activeNodes)) throw new GraphOrganizeError('GRAPH_ORGANIZE_STATE_INVALID', 'gamGraph.listNodes must return an array');
    const errors = [];
    const dueCandidates = [];
    for (const node of activeNodes) {
      if (!node || !['memory.fact', 'experience.lesson'].includes(node.typeId)) continue;
      let validity;
      try { validity = this.#readValidity(node.data ?? {}); } catch (error) {
        const info = errorReport(error, 'GRAPH_ORGANIZE_VALIDITY_INVALID');
        errors.push({ nodeId: node.id ?? null, code: info.code, message: info.message });
        continue;
      }
      if (validity.validUntil === null || validity.validUntil > nowMs) continue;
      dueCandidates.push({ node, targetState: node.typeId === 'memory.fact' ? 'expired' : 'stale', validUntil: validity.validUntil });
    }
    dueCandidates.sort((a, b) => a.validUntil - b.validUntil || String(a.node.id).localeCompare(String(b.node.id)));
    const due = dueCandidates.length;
    const batch = dueCandidates.slice(0, limit);
    const results = [];
    let expired = 0;
    let staled = 0;
    for (const item of batch) {
      try {
        const outcome = this.#store.transaction(() => {
          const current = this.#graph.getNode(item.node.id);
          if (!current || current.state !== 'active' || current.typeId !== item.node.typeId) return null;
          const validity = this.#readValidity(current.data ?? {});
          if (validity.validUntil === null || validity.validUntil > nowMs) return null;
          const definition = this.#schemas.get(current.typeId, current.schemaVersion);
          if (!definition) throw new GraphOrganizeError('GRAPH_ORGANIZE_TYPE_UNAVAILABLE', 'no schema definition for ' + current.typeId + '@' + current.schemaVersion);
          const targetState = current.typeId === 'memory.fact' ? 'expired' : 'stale';
          const path = findTransitionPath(definition, current.state, targetState);
          if (path === null || path.length === 0) {
            throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_UNSATISFIABLE', `type ${current.typeId}@${current.schemaVersion} cannot expire from ${current.state}`);
          }
          let next = current;
          let commandId = null;
          for (let index = 0; index < path.length; index += 1) {
            const toState = path[index];
            commandId = 'graph-organize:ttl:' + sha256Hex([current.id, current.revision, targetState, index, toState].join('\u0000')).slice(0, 40);
            next = this.#gate.submit({
              kind: 'node.transition', commandId, nodeId: current.id, expectedRevision: next.revision, toState,
              actor: 'graph-organize', reason: 'ttl-expired',
            });
          }
          const reviewer = 'auto-governor:ttl-v1';
          const reviewId = 'auto-ttl-review:' + sha256Hex([current.id, current.revision, targetState].join('\u0000')).slice(0, 32);
          const reviewAdded = !this.#governance.listReviews({ nodeId: current.id }).some((review) => review.id === reviewId);
          if (reviewAdded) {
            this.#governance.recordReview({
              id: reviewId, nodeId: current.id, decision: 'approve', reviewer,
              note: JSON.stringify({
                action: 'ttl-expired', previousState: current.state, toState: next.state,
                validFrom: validity.validFrom === null ? null : new Date(validity.validFrom).toISOString(),
                validUntil: new Date(validity.validUntil).toISOString(), now: sweepNow, policyVersion: 'ttl-v1',
              }),
            });
          }
          const candidateId = 'ttl:' + current.id + ':' + current.revision;
          this.#appendAudit(candidateId, {
            nodeId: current.id, action: 'lifecycle.expire', fromState: current.state, toState: next.state,
            decision: 'expired', reviewer,
            detail: {
              commandId, policyVersion: 'ttl-v1', reason: 'ttl-expired',
              validFrom: validity.validFrom === null ? null : new Date(validity.validFrom).toISOString(),
              validUntil: new Date(validity.validUntil).toISOString(), sweepNow, reviewId, reviewAdded, previousRevision: current.revision,
            },
            now: nowIso(),
          });
          return {
            nodeId: current.id, typeId: current.typeId, fromState: current.state, toState: next.state,
            action: next.state === 'expired' ? 'expired' : 'stale', reviewId, reviewAdded, commandId, revision: next.revision,
          };
        });
        if (outcome === null) continue;
        results.push(outcome);
        if (outcome.toState === 'expired') expired += 1;
        else if (outcome.toState === 'stale') staled += 1;
      } catch (error) {
        const info = errorReport(error, 'GRAPH_ORGANIZE_TTL_FAILED');
        errors.push({ nodeId: item.node.id, code: info.code, message: info.message });
      }
    }
    const status = errors.length > 0 ? 'degraded' : 'ok';
    let remainingDue = Math.max(0, due - results.length);
    try {
      const afterNodes = this.#graph.listNodes({ state: 'active' });
      if (Array.isArray(afterNodes)) {
        remainingDue = 0;
        for (const node of afterNodes) {
          if (!node || !['memory.fact', 'experience.lesson'].includes(node.typeId)) continue;
          try {
            const validity = this.#readValidity(node.data ?? {});
            if (validity.validUntil !== null && validity.validUntil <= nowMs) remainingDue += 1;
          } catch { /* malformed windows were reported during the pre-scan */ }
        }
      }
    } catch { /* retain the conservative due-minus-transitioned count */ }
    return {
      status, state: status, enabled: true, now: sweepNow, limit, scanned: activeNodes.length, due,
      transitioned: results.length, expired, staled, remainingDue, errors, results,
    };
  }

  #supersedeChain(nodeId) {
    if (typeof nodeId !== 'string' || nodeId.trim().length === 0 || nodeId.trim().length > 512 || containsControlChars(nodeId)) {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'supersedeChain needs a non-empty control-free node id');
    }
    const id = nodeId.trim();
    if (!this.#isEnabled()) {
      return Object.freeze({
        status: 'paused', enabled: false, code: 'GRAPH_ORGANIZE_FEATURE_DISABLED',
        reason: 'graph.organize is disabled', nodeId: id, found: false,
        chain: Object.freeze([]), links: Object.freeze([]),
      });
    }
    let tables = false;
    try { tables = Boolean(this.#store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", LEDGER_TABLE)); } catch { tables = false; }
    if (!tables) {
      const node = this.#graph.getNode(id);
      if (!node) return Object.freeze({ status: 'ok', nodeId: id, found: false, truncated: false, chain: Object.freeze([]), links: Object.freeze([]) });
      return Object.freeze({
        status: 'ok', nodeId: id, found: true, truncated: false,
        chain: Object.freeze([Object.freeze({
          nodeId: id, exists: true, state: node.state, revision: node.revision, typeId: node.typeId, schemaVersion: node.schemaVersion,
          ledger: null, supersedes: Object.freeze([]), supersededBy: Object.freeze([]), supersede: null,
          contextEvidence: Object.freeze([]), reviews: Object.freeze([]), audits: Object.freeze([]),
        })]),
        links: Object.freeze([]),
      });
    }
    const rows = this.#store.all(
      `SELECT candidate_id, node_id, status, decision, policy_version, reviewer, canonical_key, scope, environment, `
      + `supersedes_json, processed_at, value_hash FROM ${LEDGER_TABLE} WHERE is_fact = 1 AND node_id IS NOT NULL `
      + 'ORDER BY processed_at ASC, candidate_id ASC',
    );
    const byNode = new Map();
    for (const row of rows) if (!byNode.has(row.node_id)) byNode.set(row.node_id, row);
    const forward = new Map();
    const backward = new Map();
    for (const row of rows) {
      const oldIds = parseJsonOr(row.supersedes_json, []);
      if (!Array.isArray(oldIds)) continue;
      for (const oldId of oldIds) {
        if (typeof oldId !== 'string' || oldId.length === 0 || oldId === row.node_id) continue;
        if (!forward.has(oldId)) forward.set(oldId, new Set());
        forward.get(oldId).add(row.node_id);
        if (!backward.has(row.node_id)) backward.set(row.node_id, new Set());
        backward.get(row.node_id).add(oldId);
      }
    }
    const maxNodes = 100;
    const component = new Set([id]);
    const queue = [id];
    while (queue.length > 0 && component.size < maxNodes) {
      const current = queue.shift();
      const neighbors = [...(forward.get(current) ?? []), ...(backward.get(current) ?? [])].sort();
      for (const next of neighbors) {
        if (component.has(next)) continue;
        component.add(next);
        queue.push(next);
        if (component.size >= maxNodes) break;
      }
    }
    const graphRoot = this.#graph.getNode(id);
    if (!byNode.has(id) && graphRoot === undefined && component.size === 1 && !forward.has(id) && !backward.has(id)) {
      return Object.freeze({ status: 'ok', nodeId: id, found: false, truncated: false, chain: Object.freeze([]), links: Object.freeze([]) });
    }
    const nodeIds = [...component];
    // Recompute in-degree inside the selected component: in a truncated chain the oldest
    // retained node can still have an ancestor outside the 100-node window.
    const localIndegree = new Map();
    for (const item of nodeIds) {
      let degree = 0;
      for (const oldId of backward.get(item) ?? []) if (component.has(oldId)) degree += 1;
      localIndegree.set(item, degree);
    }
    const ordered = [];
    const visited = new Set();
    const ready = nodeIds.filter((item) => localIndegree.get(item) === 0).sort();
    while (ready.length > 0 && ordered.length < maxNodes) {
      const current = ready.shift();
      if (visited.has(current)) continue;
      visited.add(current);
      ordered.push(current);
      for (const next of [...(forward.get(current) ?? [])].sort()) {
        if (!component.has(next) || visited.has(next)) continue;
        const remaining = localIndegree.get(next) - 1;
        localIndegree.set(next, remaining);
        if (remaining === 0) { ready.push(next); ready.sort(); }
      }
    }
    for (const current of nodeIds.slice().sort()) {
      if (ordered.length >= maxNodes) break;
      if (!visited.has(current)) { visited.add(current); ordered.push(current); }
    }
    // Cap-hit is not truncation: exactly 100 complete nodes report truncated:false.
    let truncated = false;
    if (component.size >= maxNodes) {
      for (const current of component) {
        const neighbors = [...(forward.get(current) ?? []), ...(backward.get(current) ?? [])];
        if (neighbors.some((next) => !component.has(next))) { truncated = true; break; }
      }
    }
    const nodes = ordered.map((nodeIdValue) => {
      const node = this.#graph.getNode(nodeIdValue);
      const row = byNode.get(nodeIdValue) ?? null;
      const supersedes = [...(backward.get(nodeIdValue) ?? [])].sort();
      const supersededBy = [...(forward.get(nodeIdValue) ?? [])].sort();
      let audits = [];
      try {
        audits = this.#store.all(
          `SELECT id, candidate_id, action, decision, reviewer, detail_json, created_at FROM ${AUDIT_TABLE} `
          + "WHERE node_id = ? AND action = 'supersede.context' ORDER BY id ASC", nodeIdValue,
        );
      } catch { audits = []; }
      const auditSummaries = audits.slice(-20).map((auditRow) => Object.freeze({
        id: auditRow.id,
        candidateId: auditRow.candidate_id,
        action: auditRow.action,
        decision: auditRow.decision ?? null,
        reviewer: auditRow.reviewer ?? null,
        createdAt: auditRow.created_at,
        detail: deepFreeze(parseJsonOr(auditRow.detail_json, {})),
      }));
      const latest = auditSummaries.length > 0 ? auditSummaries[auditSummaries.length - 1] : null;
      const contextEvidence = this.#governance.listEvidence({ nodeId: nodeIdValue })
        .filter((item) => item && item.stance === 'context' && typeof item.id === 'string' && item.id.startsWith('auto-supersede-context:'))
        .slice(0, 20)
        .map((item) => Object.freeze({
          id: item.id, sourceId: item.sourceId ?? null, actor: item.actor ?? null,
          excerpt: item.excerpt ?? null, createdAt: item.createdAt ?? null,
        }));
      const reviews = this.#governance.listReviews({ nodeId: nodeIdValue })
        .filter((item) => item && typeof item.id === 'string' && item.id.startsWith('auto-supersede-review:'))
        .slice(0, 20)
        .map((item) => {
          const note = parseJsonOr(item.note, {});
          return Object.freeze({
            id: item.id, decision: item.decision, reviewer: item.reviewer,
            action: note && note.action === 'superseded' ? 'superseded' : null,
            replacementNodeId: note && typeof note.replacementNodeId === 'string' ? note.replacementNodeId : null,
            previousState: note && typeof note.previousState === 'string' ? note.previousState : null,
            policyVersion: note && typeof note.policyVersion === 'string' ? note.policyVersion : null,
            reason: note && typeof note.reason === 'string' ? note.reason : null,
            createdAt: item.createdAt ?? null,
          });
        });
      const supersede = latest ? Object.freeze({
        supersededBy: latest.detail.supersededBy ?? null,
        replacementCandidateId: latest.detail.replacementCandidateId ?? null,
        oldCandidateId: latest.detail.oldCandidateId ?? null,
        reason: latest.detail.reason ?? null,
        policyVersion: latest.detail.policyVersion ?? null,
        edgeId: latest.detail.edgeId ?? null,
        contextEvidenceId: latest.detail.contextEvidenceId ?? null,
        auditId: latest.id,
      }) : null;
      const selfSupersedes = row ? parseJsonOr(row.supersedes_json, []) : [];
      return Object.freeze({
        nodeId: nodeIdValue,
        exists: Boolean(node),
        ...(node ? { state: node.state, revision: node.revision, typeId: node.typeId, schemaVersion: node.schemaVersion } : {}),
        ledger: row ? Object.freeze({
          candidateId: row.candidate_id, status: row.status, decision: row.decision ?? null,
          policyVersion: row.policy_version ?? null, reviewer: row.reviewer ?? null,
          canonicalKey: row.canonical_key ?? null, scope: row.scope ?? null, environment: row.environment ?? null,
          valueHash: row.value_hash ?? null, processedAt: row.processed_at,
          supersedes: Object.freeze(Array.isArray(selfSupersedes) ? selfSupersedes.slice() : []),
        }) : null,
        supersedes: Object.freeze(supersedes),
        supersededBy: Object.freeze(supersededBy),
        supersede,
        contextEvidence: Object.freeze(contextEvidence),
        reviews: Object.freeze(reviews),
        audits: Object.freeze(auditSummaries),
      });
    });
    const componentLinks = [];
    for (const row of rows) {
      if (!component.has(row.node_id)) continue;
      const oldIds = parseJsonOr(row.supersedes_json, []);
      if (!Array.isArray(oldIds)) continue;
      for (const oldId of oldIds) {
        if (typeof oldId !== 'string' || !component.has(oldId)) continue;
        let detail = {};
        try {
          const auditRow = this.#store.get(
            `SELECT detail_json FROM ${AUDIT_TABLE} WHERE candidate_id = ? AND node_id = ? AND action = 'supersede.context' ORDER BY id ASC LIMIT 1`,
            row.candidate_id, oldId,
          );
          detail = parseJsonOr(auditRow && auditRow.detail_json, {});
        } catch { detail = {}; }
        componentLinks.push(Object.freeze({
          from: oldId, to: row.node_id, relation: 'superseded-by', candidateId: row.candidate_id,
          policyVersion: row.policy_version ?? null, reviewer: row.reviewer ?? null,
          reason: detail.reason ?? null, edgeId: detail.edgeId ?? null,
        }));
      }
    }
    return deepFreeze({
      status: 'ok', nodeId: id, found: true, truncated,
      chain: Object.freeze(nodes), links: Object.freeze(componentLinks),
    });
  }
}
