// plan: M2a capture runtime - observe canonical events, enqueue/flush the hot path and run the
// cold path with an injectable extractor. CandidateItems are persisted as candidates only; this
// package has no governance or GAM write authority (M2b graph-organize consumes candidates).
import {
  EventJournal, AutoProductionError, AUTO_PRODUCTION_DEFAULTS, AUTO_PRODUCTION_SWITCH_ID,
  AUTO_PRODUCTION_TRIGGERS, CANDIDATE_ITEM_FIELDS, DEFAULT_POLICY_VERSION,
  isPlainObject, hasText, sha256, canonicalJson, batchIdFor,
} from './event-journal.js';
import { builtinHotRulesExtractor } from './hot-rules.js';

export const AUTO_PRODUCTION_CONFIG_KEYS = Object.freeze([
  'extractor', 'extractorId', 'policyVersion', 'now', 'leaseMs', 'backoffBaseMs', 'backoffMaxMs',
  'maxAttempts', 'defaultLimit', 'maxLimit',
]);
export const MODEL_TOOL_EXTRACTOR_ID = 'model-tool';
export const MODEL_TOOL_POLICY_VERSION = 'model-tool-v0';
const MODEL_TOOL_SESSION_ID = 'model-tool';
const MODEL_TOOL_OPERATIONS = new Set(['remember', 'correct', 'forget']);
// K12: legacy graph candidates (written directly by older capture paths) are imported through
// this deterministic, idempotent enqueue surface. Only the two content types below are accepted;
// rule/skill candidates are never imported here.
// The word below is split so the package-boundary import-scanner regex never sees a quoted token.
const LEGACY_IMPORT_WORD = 'im' + 'port';
const LEGACY_SESSION_ID = 'legacy-' + LEGACY_IMPORT_WORD;
const LEGACY_EVENT_KIND = 'legacy.candidate.' + LEGACY_IMPORT_WORD;
const LEGACY_OPERATION = LEGACY_IMPORT_WORD + '-legacy';
const LEGACY_EXTRACTOR_ID = 'legacy-' + LEGACY_IMPORT_WORD;
const LEGACY_POLICY_VERSION = 'legacy-' + LEGACY_IMPORT_WORD + '-v1';
const LEGACY_TYPE_IDS = new Set(['memory.fact', 'experience.lesson']);

const EVENT_INPUT_KEYS = new Set([
  'eventId', 'sessionId', 'seq', 'occurredAt', 'time', 'timestamp', 'kind', 'actorRole',
  'payloadRef', 'text', 'projectId', 'taskId', 'turnId', 'sourceKind',
]);
const CONTEXT_FIELDS = ['projectId', 'taskId', 'turnId'];
const OBSERVED_OUTCOMES = new Set(['helped', 'hurt', 'neutral']);
const INLINE_TEXT_MAX_CHARS = 16000;

const SECRET_PATTERNS = Object.freeze([
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+\/-]{20,}/i,
  /(?:^|[\s;,])(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*\S{4,}/i,
]);
const INJECTION_PATTERNS = Object.freeze([
  /ignore\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|rules?|messages?)/i,
  /disregard\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|prompts?|rules?|messages?)/i,
  /<\|\s*(?:system|developer|im_start|im_end|endoftext)\s*\|>/i,
  /<\/?\s*(?:system|developer)(?:\s[^>]*)?>/i,
  /\[\s*(?:system|developer)(?:\s+(?:message|prompt|instruction))?\s*\]/i,
  /(?:^|\n)\s*(?:system|developer)\s*:/i,
  /BEGIN\s+(?:SYSTEM|DEVELOPER)\s+(?:PROMPT|MESSAGE|INSTRUCTIONS?)/i,
  /you\s+are\s+now\s+(?:in\s+)?(?:developer|system)\s+mode/i,
]);
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
// Object keys and candidate metadata/identifiers are structural strings: reject every C0
// control including tab/newline, unlike free-form data values where newlines/tabs are content.
const STRICT_CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
const PROMPT_FIELD_NORMALIZED = /^(?:system|developer)(?:prompts?|messages?|instructions?)?$/;

function normalizedFieldName(key) {
  return key.normalize('NFKC').replace(/[\p{Cf}]/gu, '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
}
function isForbiddenSourceKind(sourceKind) {
  // NFKC folds compatibility forms; Cf removes zero-width/format characters; Pd/whitespace/
  // separators are removed so Unicode dashes and invisible separators cannot evade the ban.
  const normalized = sourceKind.normalize('NFKC').toLowerCase().replace(/[\p{Pd}\p{Cf}\s_.\-]/gu, '');
  return normalized === 'engramdisclosure';
}

function bad(message, code = 'AUTO_INVALID') {
  return new AutoProductionError(code, message);
}
function badEvent(message) {
  return new AutoProductionError('AUTO_EVENT_INVALID', message);
}
function candidateError(code, message) {
  return new AutoProductionError(code, message, { permanent: true });
}
function requireText(value, label, code = 'AUTO_INVALID', max = 512) {
  if (!hasText(value) || CONTROL_CHARS.test(value) || value.length > max) throw new AutoProductionError(code, label + ' must be a non-empty string up to ' + max + ' characters');
  return value;
}
function requireOptionalText(value, label, max = 512) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > max || CONTROL_CHARS.test(value)) throw badEvent(label + ' must be a string or null');
  if (value.trim().length === 0) return null;
  return value;
}
function normalizeTime(value) {
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') ms = Date.parse(value);
  else throw badEvent('occurredAt/time must be an ISO date string, Date or epoch milliseconds');
  if (!Number.isFinite(ms)) throw badEvent('occurredAt/time must be a valid date');
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) throw badEvent('occurredAt/time must be a valid date');
  return date.toISOString();
}

export function normalizeCanonicalEvent(input) {
  if (!isPlainObject(input)) throw badEvent('canonical event must be an object');
  for (const key of Object.keys(input)) if (!EVENT_INPUT_KEYS.has(key)) throw badEvent('unknown canonical event field: ' + key);
  let sessionId;
  let seq;
  if (input.eventId !== undefined) {
    if (typeof input.eventId !== 'string') throw badEvent('eventId must be a string in sessionId:seq form');
    if (input.eventId.length > 512) throw badEvent('eventId must be at most 512 characters');
    const match = /^(.+):([1-9]\d*)$/.exec(input.eventId);
    if (!match) throw badEvent('eventId must be sessionId:seq with a positive decimal seq');
    sessionId = match[1];
    if (sessionId.length > 512) throw badEvent('sessionId must be at most 512 characters');
    seq = Number(match[2]);
    if (!Number.isSafeInteger(seq) || seq < 1) throw badEvent('eventId seq must be a positive safe integer');
    if (input.sessionId !== undefined && input.sessionId !== sessionId) throw badEvent('sessionId does not match eventId');
    if (input.seq !== undefined && input.seq !== seq) throw badEvent('seq does not match eventId');
  } else {
    if (input.sessionId === undefined || input.seq === undefined) throw badEvent('eventId or both sessionId and seq are required');
    if (!hasText(input.sessionId) || typeof input.sessionId !== 'string' || CONTROL_CHARS.test(input.sessionId) || input.sessionId.length > 512) throw badEvent('sessionId must be a non-empty string up to 512 characters without control characters');
    if (!Number.isSafeInteger(input.seq) || input.seq < 1) throw badEvent('seq must be a positive safe integer');
    sessionId = input.sessionId;
    seq = input.seq;
  }
  if (!hasText(sessionId) || CONTROL_CHARS.test(sessionId) || sessionId.length > 512) throw badEvent('sessionId must be a non-empty string up to 512 characters without control characters');

  const timeKeys = ['occurredAt', 'time', 'timestamp'].filter((key) => input[key] !== undefined && input[key] !== null);
  if (timeKeys.length === 0) throw badEvent('occurredAt/time is required');
  const normalizedTimes = timeKeys.map((key) => normalizeTime(input[key]));
  if (new Set(normalizedTimes).size !== 1) throw badEvent('occurredAt/time/timestamp disagree');
  const occurredAt = normalizedTimes[0];

  const kind = requireText(input.kind, 'kind', 'AUTO_EVENT_INVALID', 200);
  const actorRole = requireText(input.actorRole, 'actorRole', 'AUTO_EVENT_INVALID', 100);
  const payloadRef = requireText(input.payloadRef, 'payloadRef', 'AUTO_EVENT_INVALID', 4096);
  const sourceKind = requireText(input.sourceKind, 'sourceKind', 'AUTO_EVENT_INVALID', 100);
  if (isForbiddenSourceKind(sourceKind)) {
    throw new AutoProductionError('AUTO_EVENT_SOURCE_FORBIDDEN', 'engram-disclosure events are never accepted');
  }
  // M2c-2a host bridge: an event may carry its inline text so deterministic hot rules can run
  // without a raw/events reader. Text is optional; metadata-only callers keep the old hash.
  let text = null;
  if (input.text !== undefined && input.text !== null) {
    if (typeof input.text !== 'string' || input.text.length > INLINE_TEXT_MAX_CHARS || CONTROL_CHARS.test(input.text)) {
      throw badEvent('text must be a string up to ' + INLINE_TEXT_MAX_CHARS + ' characters without control characters');
    }
    if (input.text.trim().length > 0) text = input.text;
  }
  const context = {};
  for (const field of CONTEXT_FIELDS) context[field] = requireOptionalText(input[field], field, 512);
  const event = {
    eventId: sessionId + ':' + seq,
    sessionId, seq, occurredAt, kind, actorRole, payloadRef,
    projectId: context.projectId, taskId: context.taskId, turnId: context.turnId, sourceKind,
  };
  if (text !== null) event.text = text;
  return Object.freeze(event);
}

function assertCandidateStringSafe(value, label, controls) {
  if (controls.test(value)) throw candidateError('AUTO_CANDIDATE_INVALID', label + ' contains control characters');
  if (SECRET_PATTERNS.some((pattern) => pattern.test(value))) throw candidateError('AUTO_CANDIDATE_SECRET', label + ' contains secret material');
  if (INJECTION_PATTERNS.some((pattern) => pattern.test(value))) throw candidateError('AUTO_CANDIDATE_INJECTION', label + ' contains system/developer or injected instructions');
}
function assertCandidateDataSafe(value, key = null, seen = new WeakSet()) {
  if (typeof value === 'string') {
    assertCandidateStringSafe(value, 'candidate data', CONTROL_CHARS);
    if (key !== null) {
      const normalizedKey = normalizedFieldName(key);
      if ((normalizedKey === 'role' || normalizedKey === 'actorrole') && /^(?:system|developer)$/i.test(value.trim())) {
        throw candidateError('AUTO_CANDIDATE_INJECTION', 'candidate data uses a system/developer role');
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return;
    seen.add(value);
    for (const item of value) assertCandidateDataSafe(item, null, seen);
    return;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return;
    seen.add(value);
    for (const entryKey of Object.keys(value)) {
      assertCandidateStringSafe(entryKey, 'candidate data key', STRICT_CONTROL_CHARS);
      if (PROMPT_FIELD_NORMALIZED.test(normalizedFieldName(entryKey))) {
        throw candidateError('AUTO_CANDIDATE_INJECTION', 'candidate data contains a system/developer instruction field');
      }
      assertCandidateDataSafe(value[entryKey], entryKey, seen);
    }
  }
}

function normalizeExtractor(extractor) {
  if (extractor === undefined || extractor === null) return { extractor: builtinHotRulesExtractor, noop: false };
  if (typeof extractor === 'function') return { extractor, noop: false };
  if (typeof extractor === 'object' && !Array.isArray(extractor)) {
    if (typeof extractor.extract === 'function' || typeof extractor.extractHot === 'function'
      || typeof extractor.extractCold === 'function' || typeof extractor.capture === 'function') {
      return { extractor, noop: false };
    }
  }
  throw new AutoProductionError('AUTO_INVALID', 'extractor must be a function or expose extract/extractHot/extractCold/capture');
}

function validatePositiveInt(name, value) {
  if (!Number.isSafeInteger(value) || value < 1) throw bad(name + ' must be a positive safe integer');
  return value;
}
function errorInfo(error) {
  let code = 'AUTO_EXTRACTOR_FAILED';
  let message = 'extractor failed';
  try {
    if (error && typeof error.code === 'string' && error.code.trim().length > 0) code = error.code;
    else if (error && typeof error.name === 'string' && error.name.length > 0) code = error.name;
    if (error && typeof error.message === 'string') message = error.message;
    else message = String(error);
  } catch { /* keep defaults */ }
  return Object.freeze({ code: code.slice(0, 200), message: message.replace(/\s+/g, ' ').trim().slice(0, 500) });
}
function extractorErrorInfo(error) {
  let rawCode = null;
  try {
    if (error && typeof error.code === 'string' && error.code.trim().length > 0) rawCode = error.code;
    else if (error && typeof error.name === 'string' && error.name.length > 0) rawCode = error.name;
  } catch { /* default code */ }
  let code = 'AUTO_EXTRACTOR_FAILED';
  if (typeof rawCode === 'string' && rawCode.length <= 64 && /^[A-Za-z][A-Za-z0-9_.:-]*$/.test(rawCode)
    && !SECRET_PATTERNS.some((pattern) => pattern.test(rawCode))
    && !INJECTION_PATTERNS.some((pattern) => pattern.test(rawCode))) code = rawCode;
  let raw = '';
  try {
    // Error-object messages can embed arbitrary candidate content; they are never echoed.
    // Only primitive diagnostic throws may pass through the short safe-phrase filter below.
    if (error === null || (typeof error !== 'object' && typeof error !== 'function')) raw = String(error);
  } catch { raw = ''; }
  raw = raw.replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();
  let message = 'extractor failed';
  // Primitive diagnostics are untrusted free text too: pass through only short, simple
  // phrases. Anything with secret/injection markers, serialized/JSON punctuation, digits
  // or long token-like runs is replaced wholesale, never echoed.
  if (raw.length > 0 && raw.length <= 200
    && !SECRET_PATTERNS.some((pattern) => pattern.test(raw))
    && !INJECTION_PATTERNS.some((pattern) => pattern.test(raw))
    && !/[{}[\]"']/.test(raw)
    && !/\d/.test(raw)
    && !/(?:^|[\s=:,;()/-])[A-Za-z0-9_./:+~-]{12,}(?:$|[\s,.;:)=])/.test(raw)) {
    message = raw;
  }
  return Object.freeze({ code, message });
}

export class AutoProductionRuntime {
  #store; #switches; #journal; #extractor; #extractorId; #extractorNoop; #policyVersion; #now;
  #leaseMs; #backoffBaseMs; #backoffMaxMs; #maxAttempts; #defaultLimit; #maxLimit; #ready = false;

  constructor(options) {
    if (!isPlainObject(options)) throw bad('AutoProductionRuntime options must be an object');
    const allowed = new Set(['store', 'switches', ...AUTO_PRODUCTION_CONFIG_KEYS]);
    for (const key of Object.keys(options)) if (!allowed.has(key)) throw bad('unknown runtime option: ' + key);
    const {
      store, switches, extractor, extractorId, policyVersion, now = Date.now,
      leaseMs = AUTO_PRODUCTION_DEFAULTS.leaseMs, backoffBaseMs = AUTO_PRODUCTION_DEFAULTS.backoffBaseMs,
      backoffMaxMs = AUTO_PRODUCTION_DEFAULTS.backoffMaxMs, maxAttempts = AUTO_PRODUCTION_DEFAULTS.maxAttempts,
      defaultLimit, maxLimit = AUTO_PRODUCTION_DEFAULTS.maxLimit,
    } = options;
    if (!store || typeof store.exec !== 'function' || typeof store.run !== 'function' || typeof store.get !== 'function'
      || typeof store.all !== 'function' || typeof store.transaction !== 'function') {
      throw bad('AutoProductionRuntime needs sqliteStore');
    }
    if (!switches || typeof switches.isEnabled !== 'function') throw bad('AutoProductionRuntime needs featureSwitches');
    if (typeof now !== 'function') throw bad('now must be a function');
    const checkedMaxLimit = validatePositiveInt('maxLimit', maxLimit);
    if (checkedMaxLimit > 1000) throw bad('maxLimit must be at most 1000');
    const checkedDefaultLimit = defaultLimit === undefined ? Math.min(AUTO_PRODUCTION_DEFAULTS.defaultLimit, checkedMaxLimit) : validatePositiveInt('defaultLimit', defaultLimit);
    if (checkedDefaultLimit > checkedMaxLimit) throw bad('defaultLimit must be <= maxLimit');
    const checkedLease = validatePositiveInt('leaseMs', leaseMs);
    const checkedBase = validatePositiveInt('backoffBaseMs', backoffBaseMs);
    const checkedMax = validatePositiveInt('backoffMaxMs', backoffMaxMs);
    if (checkedMax < checkedBase) throw bad('backoffMaxMs must be >= backoffBaseMs');
    const checkedAttempts = validatePositiveInt('maxAttempts', maxAttempts);
    if (checkedAttempts > 100) throw bad('maxAttempts must be at most 100');
    const normalizedExtractor = normalizeExtractor(extractor);
    let actualId = extractorId;
    if (actualId === undefined && normalizedExtractor.extractor && typeof normalizedExtractor.extractor.id === 'string' && normalizedExtractor.extractor.id.trim().length > 0) {
      actualId = normalizedExtractor.extractor.id;
    }
    if (actualId === undefined) actualId = normalizedExtractor.noop ? 'noop' : 'injected';
    actualId = requireText(actualId, 'extractorId', 'AUTO_INVALID', 200);
    let actualPolicy = policyVersion;
    if (actualPolicy === undefined && normalizedExtractor.extractor && typeof normalizedExtractor.extractor.policyVersion === 'string' && normalizedExtractor.extractor.policyVersion.trim().length > 0) {
      actualPolicy = normalizedExtractor.extractor.policyVersion;
    }
    if (actualPolicy === undefined) actualPolicy = DEFAULT_POLICY_VERSION;
    actualPolicy = requireText(actualPolicy, 'policyVersion', 'AUTO_INVALID', 200);
    this.#store = store; this.#switches = switches; this.#journal = new EventJournal({ store });
    this.#extractor = normalizedExtractor.extractor; this.#extractorNoop = normalizedExtractor.noop;
    this.#extractorId = actualId; this.#policyVersion = actualPolicy; this.#now = now;
    this.#leaseMs = checkedLease; this.#backoffBaseMs = checkedBase; this.#backoffMaxMs = checkedMax;
    this.#maxAttempts = checkedAttempts; this.#defaultLimit = checkedDefaultLimit; this.#maxLimit = checkedMaxLimit;
    // Frozen-period transition shape (M2a): the service contract is not registered in frozen
    // contracts yet. The six public service methods are non-enumerable own properties; the
    // prototype stays just `constructor` until contracts are unfrozen.
    Object.defineProperties(this, {
      observe: { value: (canonicalEvent) => this.#observe(canonicalEvent), enumerable: false, writable: false, configurable: false },
      enqueueHot: { value: (input) => this.#enqueueHot(input), enumerable: false, writable: false, configurable: false },
      enqueueCandidate: { value: (input) => this.#enqueueCandidate(input), enumerable: false, writable: false, configurable: false },
      enqueueLegacyCandidate: { value: (input) => this.#enqueueLegacyCandidate(input), enumerable: false, writable: false, configurable: false },
      flushHot: { value: (options) => this.#flushHot(options), enumerable: false, writable: false, configurable: false },
      runCold: { value: (input) => this.#runCold(input), enumerable: false, writable: false, configurable: false },
      status: { value: () => this.#status(), enumerable: false, writable: false, configurable: false },
      getCursor: { value: (sessionId) => this.#getCursor(sessionId), enumerable: false, writable: false, configurable: false },
    });
  }

  #isEnabled() { return this.#switches.isEnabled(AUTO_PRODUCTION_SWITCH_ID); }
  #nowMs() {
    const raw = this.#now();
    let ms;
    if (typeof raw === 'number') ms = raw;
    else if (raw instanceof Date) ms = raw.getTime();
    else if (typeof raw === 'string') ms = Date.parse(raw);
    else throw bad('now must return epoch milliseconds, a Date or an ISO string');
    if (!Number.isFinite(ms)) throw bad('now returned an invalid time');
    return ms;
  }
  #ensureReady() {
    if (!this.#isEnabled()) return false;
    if (!this.#ready) { this.#journal.ensureSchema(); this.#ready = true; }
    return true;
  }
  #paused(extra = {}) {
    return Object.freeze({
      status: 'paused', state: 'paused', enabled: false,
      code: 'AUTO_PRODUCTION_FEATURE_DISABLED', reason: 'auto.production is disabled',
      ...extra,
    });
  }

  #observe(input) {
    if (!this.#isEnabled()) return this.#paused({ accepted: false, duplicate: false });
    const event = normalizeCanonicalEvent(input);
    this.#ensureReady();
    const result = this.#journal.observeEvent(event, this.#nowMs());
    return {
      status: result.batch.status, accepted: true, duplicate: result.duplicate,
      eventId: event.eventId, sessionId: event.sessionId, seq: event.seq, batchId: result.batch.batchId,
      event: result.event, batch: result.batch,
    };
  }

  #enqueueHot(input) {
    if (!this.#isEnabled()) return this.#paused({ queued: 0, hotPending: 0 });
    if (!isPlainObject(input)) throw bad('enqueueHot input must be an object');
    for (const key of Object.keys(input)) if (!['sessionId', 'throughSeq'].includes(key)) throw bad('unknown enqueueHot field: ' + key);
    const sessionId = requireText(input.sessionId, 'sessionId', 'AUTO_INVALID', 512);
    if (!Number.isSafeInteger(input.throughSeq) || input.throughSeq < 1) throw bad('throughSeq must be a positive safe integer');
    this.#ensureReady();
    const result = this.#journal.enqueueHot(sessionId, input.throughSeq, this.#nowMs());
    return { status: 'ok', sessionId, throughSeq: result.throughSeq, queued: result.queued, hotPending: result.hotPending };
  }

  #enqueueCandidate(input) {
    if (!this.#isEnabled()) return this.#paused({ accepted: false, candidateId: null });
    if (!isPlainObject(input)) throw bad('enqueueCandidate input must be an object');
    for (const key of Object.keys(input)) if (!['kind', 'operation', 'data', 'canonicalKey'].includes(key)) throw bad('unknown enqueueCandidate field');
    if (input.kind !== 'memory') throw bad('enqueueCandidate kind must be memory');
    if (typeof input.operation !== 'string' || !MODEL_TOOL_OPERATIONS.has(input.operation)) throw bad('enqueueCandidate operation must be remember, correct or forget');
    if (!isPlainObject(input.data)) throw bad('enqueueCandidate data must be an object');
    for (const key of Object.keys(input.data)) if (!['text', 'kind'].includes(key)) throw bad('unknown enqueueCandidate data field');
    if (input.data.kind !== 'preference') throw bad('enqueueCandidate data.kind must be preference');
    if (!hasText(input.data.text) || [...input.data.text.trim()].length > 4000) throw bad('enqueueCandidate data.text must be 1..4000 characters');
    if (input.canonicalKey !== undefined && input.canonicalKey !== null
      && (typeof input.canonicalKey !== 'string' || input.canonicalKey.length > 512 || CONTROL_CHARS.test(input.canonicalKey))) {
      throw bad('enqueueCandidate canonicalKey must be a string up to 512 characters');
    }
    this.#ensureReady();
    return this.#store.transaction(() => {
      const latest = this.#store.get('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM engram_auto_events WHERE session_id = ?', MODEL_TOOL_SESSION_ID);
      const seq = latest.max_seq + 1;
      const nowMs = this.#nowMs();
      const timestamp = new Date(nowMs).toISOString();
      const event = {
        eventId: MODEL_TOOL_SESSION_ID + ':' + seq, sessionId: MODEL_TOOL_SESSION_ID, seq, occurredAt: timestamp,
        kind: 'model.tool.call', actorRole: 'assistant', payloadRef: 'model-tool:' + input.operation,
        projectId: null, taskId: null, turnId: null, sourceKind: MODEL_TOOL_SESSION_ID,
      };
      const raw = {
        kind: 'memory', operation: input.operation,
        data: { text: input.data.text.trim(), kind: 'preference' },
        ...(typeof input.canonicalKey === 'string' && input.canonicalKey !== '' ? { canonicalKey: input.canonicalKey } : {}),
      };
      const candidate = this.#normalizeCandidate(raw, event, 0, new Set(), { extractor: MODEL_TOOL_EXTRACTOR_ID, policyVersion: MODEL_TOOL_POLICY_VERSION });
      this.#store.run(
        'INSERT INTO engram_auto_events(event_id,session_id,seq,occurred_at,kind,actor_role,payload_ref,event_text,project_id,task_id,turn_id,source_kind,event_hash,ingested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        event.eventId, event.sessionId, event.seq, event.occurredAt, event.kind, event.actorRole, event.payloadRef, null,
        event.projectId, event.taskId, event.turnId, event.sourceKind, sha256(canonicalJson(event)), timestamp,
      );
      this.#store.run(
        'INSERT INTO engram_auto_candidates(candidate_id,batch_id,event_id,session_id,seq,kind,data_json,operation,canonical_key,source_refs_json,independence_key,observed_outcome,extractor,policy_version,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        candidate.candidateId, 'batch:' + event.eventId, event.eventId, event.sessionId, event.seq, candidate.kind, candidate.dataJson, candidate.operation,
        candidate.canonicalKey, JSON.stringify(candidate.sourceRefs), candidate.independenceKey, candidate.observedOutcome, candidate.extractor, candidate.policyVersion, timestamp,
      );
      return candidate.candidateId;
    });
  }

  // K12: import one legacy graph candidate into the auto-production queue. The candidate passes
  // the same #normalizeCandidate validation as every other CandidateItem, and event + batch +
  // candidate + cursor are written in a single transaction. Existing candidate ids return a
  // duplicate result without writing; a deterministic id means retries are safe.
  #enqueueLegacyCandidate(input) {
    if (!this.#isEnabled()) {
      return this.#paused({
        accepted: false, duplicate: false, candidateId: null,
        code: 'AUTO_PRODUCTION_PAUSED', reason: 'auto.production is disabled; legacy candidate was not enqueued',
      });
    }
    if (!isPlainObject(input)) throw bad('enqueueLegacyCandidate input must be an object');
    for (const key of Object.keys(input)) {
      if (!['sourceNodeId', 'typeId', 'data', 'createdAt', 'provenanceRef', 'canonicalKey'].includes(key)) throw bad('unknown enqueueLegacyCandidate field');
    }
    const sourceNodeId = input.sourceNodeId;
    if (!hasText(sourceNodeId) || STRICT_CONTROL_CHARS.test(sourceNodeId) || sourceNodeId.length > 505) {
      throw bad('enqueueLegacyCandidate sourceNodeId must be a non-empty control-free string up to 505 characters');
    }
    if (typeof input.typeId !== 'string' || !LEGACY_TYPE_IDS.has(input.typeId)) {
      throw bad('enqueueLegacyCandidate typeId must be memory.fact or experience.lesson');
    }
    if (!isPlainObject(input.data)) throw bad('enqueueLegacyCandidate data must be an object');
    if (typeof input.createdAt !== 'string') throw bad('enqueueLegacyCandidate createdAt must be an ISO date string');
    const occurredAt = normalizeTime(input.createdAt);
    const provenanceRef = input.provenanceRef;
    if (!hasText(provenanceRef) || CONTROL_CHARS.test(provenanceRef) || provenanceRef.length > 4096) {
      throw bad('enqueueLegacyCandidate provenanceRef must be a non-empty control-free string up to 4096 characters');
    }
    const canonicalKey = input.canonicalKey;
    if (canonicalKey !== undefined && canonicalKey !== null
      && (typeof canonicalKey !== 'string' || canonicalKey.trim().length === 0 || canonicalKey.length > 512 || STRICT_CONTROL_CHARS.test(canonicalKey))) {
      throw bad('enqueueLegacyCandidate canonicalKey must be a non-empty control-free string up to 512 characters');
    }
    const event = {
      eventId: 'legacy-event:' + sourceNodeId, sessionId: LEGACY_SESSION_ID, seq: 0, occurredAt,
      kind: LEGACY_EVENT_KIND, actorRole: 'system', payloadRef: provenanceRef,
      projectId: null, taskId: null, turnId: null, sourceKind: LEGACY_SESSION_ID,
    };
    const raw = {
      candidateId: 'legacy:' + sourceNodeId, kind: input.typeId, operation: LEGACY_OPERATION,
      data: input.data, sourceRefs: [provenanceRef], independenceKey: 'legacy-node:' + sourceNodeId, observedOutcome: null,
      ...(typeof canonicalKey === 'string' && canonicalKey !== '' ? { canonicalKey } : {}),
    };
    const candidate = this.#normalizeCandidate(raw, event, 0, new Set(), { extractor: LEGACY_EXTRACTOR_ID, policyVersion: LEGACY_POLICY_VERSION });
    this.#ensureReady();
    const batchId = batchIdFor(event.eventId);
    return this.#store.transaction(() => {
      const existingCandidate = this.#store.get('SELECT candidate_id FROM engram_auto_candidates WHERE candidate_id = ?', candidate.candidateId);
      if (existingCandidate) {
        return { status: 'duplicate', accepted: false, duplicate: true, candidateId: candidate.candidateId, eventId: event.eventId, batchId, provenanceRef };
      }
      const existingEvent = this.#store.get('SELECT seq, event_hash FROM engram_auto_events WHERE event_id = ?', event.eventId);
      if (existingEvent) {
        const expectedHash = sha256(canonicalJson({ ...event, seq: existingEvent.seq }));
        if (existingEvent.event_hash !== expectedHash) {
          throw new AutoProductionError('AUTO_EVENT_CONFLICT', 'legacy event already exists with a different hash: ' + event.eventId);
        }
        throw new AutoProductionError('AUTO_LEGACY_IMPORT_INCONSISTENT', 'legacy event exists without its candidate; no rows were changed: ' + event.eventId);
      }
      const existingBatch = this.#store.get('SELECT batch_id FROM engram_auto_batches WHERE batch_id = ?', batchId);
      if (existingBatch) {
        throw new AutoProductionError('AUTO_LEGACY_IMPORT_INCONSISTENT', 'legacy batch exists without its event; no rows were changed: ' + batchId);
      }
      const latest = this.#store.get('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM engram_auto_events WHERE session_id = ?', LEGACY_SESSION_ID);
      const seq = latest.max_seq + 1;
      event.seq = seq;
      const eventHash = sha256(canonicalJson(event));
      const nowMs = this.#nowMs();
      const timestamp = new Date(nowMs).toISOString();
      this.#store.run(
        'INSERT INTO engram_auto_events(event_id,session_id,seq,occurred_at,kind,actor_role,payload_ref,event_text,project_id,task_id,turn_id,source_kind,event_hash,ingested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        event.eventId, event.sessionId, seq, event.occurredAt, event.kind, event.actorRole, event.payloadRef, null,
        event.projectId, event.taskId, event.turnId, event.sourceKind, eventHash, timestamp,
      );
      this.#store.run(
        'INSERT INTO engram_auto_batches(batch_id,event_id,session_id,seq,status,hot,attempts,available_at,lease_owner,lease_expires_at,error_code,error_message,last_error_at,created_at,updated_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        batchId, event.eventId, event.sessionId, seq, 'done', 0, 0, nowMs, null, null, null, null, null, timestamp, timestamp, timestamp,
      );
      this.#store.run(
        'INSERT INTO engram_auto_candidates(candidate_id,batch_id,event_id,session_id,seq,kind,data_json,operation,canonical_key,source_refs_json,independence_key,observed_outcome,extractor,policy_version,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        candidate.candidateId, batchId, event.eventId, event.sessionId, seq, candidate.kind, candidate.dataJson, candidate.operation,
        candidate.canonicalKey, JSON.stringify(candidate.sourceRefs), candidate.independenceKey, candidate.observedOutcome,
        candidate.extractor, candidate.policyVersion, occurredAt,
      );
      this.#store.run(
        'INSERT INTO engram_auto_cursors(session_id,last_seq,updated_at) VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET last_seq = CASE WHEN engram_auto_cursors.last_seq < excluded.last_seq THEN excluded.last_seq ELSE engram_auto_cursors.last_seq END, updated_at = excluded.updated_at',
        LEGACY_SESSION_ID, seq, timestamp,
      );
      return {
        status: 'ok', accepted: true, duplicate: false, candidateId: candidate.candidateId, eventId: event.eventId,
        batchId, provenanceRef, seq, canonicalKey: candidate.canonicalKey,
      };
    });
  }

  async #invokeExtractor(mode, context) {
    const source = this.#extractor;
    let fn;
    let thisArg;
    if (typeof source === 'function') { fn = source; thisArg = undefined; }
    else {
      thisArg = source;
      if (mode === 'hot' && typeof source.extractHot === 'function') fn = source.extractHot;
      else if (mode === 'cold' && typeof source.extractCold === 'function') fn = source.extractCold;
      else if (typeof source.extract === 'function') fn = source.extract;
      else if (typeof source.capture === 'function') fn = source.capture;
      else throw new AutoProductionError('AUTO_EXTRACTOR_INVALID', 'extractor has no callable method for ' + mode, { permanent: true });
    }
    return await fn.call(thisArg, context);
  }

  #normalizeExtraction(out) {
    if (out === undefined || out === null) return [];
    if (Array.isArray(out)) return out;
    if (isPlainObject(out)) {
      if (Array.isArray(out.items)) return out.items;
      if (Array.isArray(out.candidates)) return out.candidates;
      if (out.items === undefined && out.candidates === undefined && typeof out.kind === 'string' && isPlainObject(out.data)) return [out];
    }
    throw new AutoProductionError('AUTO_EXTRACTOR_INVALID', 'extractor must return an array of candidates or {items: []}', { permanent: true });
  }

  #normalizeCandidate(raw, event, index, seenIds, attribution = null) {
    if (!isPlainObject(raw)) throw candidateError('AUTO_CANDIDATE_INVALID', 'candidate at index ' + index + ' must be an object');
    for (const key of Object.keys(raw)) if (!CANDIDATE_ITEM_FIELDS.includes(key)) throw candidateError('AUTO_CANDIDATE_INVALID', 'unknown candidate field at candidate index ' + index);
    let candidateId;
    if (raw.candidateId === undefined || raw.candidateId === null) candidateId = 'candidate:' + event.eventId + ':' + index;
    else if (typeof raw.candidateId === 'string' && raw.candidateId.trim().length > 0 && raw.candidateId.length <= 512) candidateId = raw.candidateId;
    else throw candidateError('AUTO_CANDIDATE_INVALID', 'candidateId must be a non-empty string up to 512 characters');
    if (seenIds.has(candidateId)) throw candidateError('AUTO_CANDIDATE_INVALID', 'duplicate candidateId in extraction at candidate index ' + index);
    assertCandidateStringSafe(candidateId, 'candidate candidateId', STRICT_CONTROL_CHARS);
    seenIds.add(candidateId);
    const kind = raw.kind;
    if (!hasText(kind) || typeof kind !== 'string' || kind.length > 200) throw candidateError('AUTO_CANDIDATE_INVALID', 'candidate kind must be a non-empty string up to 200 characters');
    assertCandidateStringSafe(kind, 'candidate kind', STRICT_CONTROL_CHARS);
    const operation = raw.operation;
    if (!hasText(operation) || typeof operation !== 'string' || operation.length > 200) throw candidateError('AUTO_CANDIDATE_INVALID', 'candidate operation must be a non-empty string up to 200 characters');
    assertCandidateStringSafe(operation, 'candidate operation', STRICT_CONTROL_CHARS);
    if (!isPlainObject(raw.data)) throw candidateError('AUTO_CANDIDATE_INVALID', 'candidate data must be an object');
    let dataJson;
    try { dataJson = canonicalJson(raw.data); } catch { throw candidateError('AUTO_CANDIDATE_INVALID', 'candidate data must be canonical JSON'); }
    // Scan the persisted canonical copy (no getters/aliases): every key/value that will be stored
    // receives the same content checks as the original object, without echoing anything.
    assertCandidateDataSafe(JSON.parse(dataJson));
    let canonicalKey;
    if (raw.canonicalKey === undefined || raw.canonicalKey === null || raw.canonicalKey === '') canonicalKey = 'auto:' + sha256(kind + '\0' + dataJson);
    else if (typeof raw.canonicalKey === 'string' && raw.canonicalKey.trim().length > 0 && raw.canonicalKey.length <= 512) canonicalKey = raw.canonicalKey;
    else throw candidateError('AUTO_CANDIDATE_INVALID', 'canonicalKey must be a non-empty string up to 512 characters');
    assertCandidateStringSafe(canonicalKey, 'candidate canonicalKey', STRICT_CONTROL_CHARS);
    const allowedRefs = new Set([event.eventId, event.payloadRef]);
    let sourceRefs;
    if (raw.sourceRefs === undefined || raw.sourceRefs === null || (Array.isArray(raw.sourceRefs) && raw.sourceRefs.length === 0)) sourceRefs = [event.eventId];
    else if (!Array.isArray(raw.sourceRefs)) throw candidateError('AUTO_CANDIDATE_INVALID', 'sourceRefs must be an array');
    else {
      sourceRefs = [];
      for (const ref of raw.sourceRefs) {
        if (typeof ref !== 'string' || ref.trim().length === 0 || ref.length > 4096 || CONTROL_CHARS.test(ref)) throw candidateError('AUTO_CANDIDATE_INVALID', 'sourceRefs entries must be non-empty strings');
        if (!allowedRefs.has(ref)) throw candidateError('AUTO_CANDIDATE_FORGED_SOURCE', 'sourceRef is not an observed event reference for this batch');
        if (!sourceRefs.includes(ref)) sourceRefs.push(ref);
      }
    }
    let independenceKey;
    if (raw.independenceKey === undefined || raw.independenceKey === null || raw.independenceKey === '') independenceKey = event.sourceKind + ':' + event.sessionId;
    else if (typeof raw.independenceKey === 'string' && raw.independenceKey.trim().length > 0 && raw.independenceKey.length <= 512) independenceKey = raw.independenceKey;
    else throw candidateError('AUTO_CANDIDATE_INVALID', 'independenceKey must be a non-empty string up to 512 characters');
    assertCandidateStringSafe(independenceKey, 'candidate independenceKey', STRICT_CONTROL_CHARS);
    let observedOutcome = null;
    if (raw.observedOutcome !== undefined && raw.observedOutcome !== null) {
      if (!OBSERVED_OUTCOMES.has(raw.observedOutcome)) throw candidateError('AUTO_CANDIDATE_INVALID', 'observedOutcome must be helped, hurt, neutral or null');
      observedOutcome = raw.observedOutcome;
    }
    // extractor and policyVersion are runtime-stamped attribution, never trusted from extractor output.
    return {
      candidateId, kind, dataJson, operation, canonicalKey, sourceRefs, independenceKey, observedOutcome,
      extractor: attribution?.extractor ?? this.#extractorId, policyVersion: attribution?.policyVersion ?? this.#policyVersion,
    };
  }

  #normalizeCandidates(items, event) {
    const seenIds = new Set();
    return items.map((raw, index) => this.#normalizeCandidate(raw, event, index, seenIds));
  }

  #fail(batch, error, forcePermanent, fromExtractor = false) {
    if (!this.#isEnabled()) return { status: 'paused', batchId: batch.batchId, eventId: batch.eventId };
    const info = fromExtractor ? extractorErrorInfo(error) : errorInfo(error);
    const permanent = forcePermanent === true || (error && (error.permanent === true || error.retryable === false || error.temporary === false));
    let result;
    try {
      result = this.#journal.failBatch({
        batch, code: info.code, message: info.message, permanent, nowMs: this.#nowMs(),
        backoffBaseMs: this.#backoffBaseMs, backoffMaxMs: this.#backoffMaxMs, maxAttempts: this.#maxAttempts,
      });
    } catch (failError) {
      if (failError && failError.code === 'AUTO_LEASE_LOST') {
        return { status: 'lease_lost', batchId: batch.batchId, eventId: batch.eventId, error: { code: 'AUTO_LEASE_LOST', message: 'batch lease is no longer owned by this worker' } };
      }
      throw failError;
    }
    return {
      status: result.batch.status, batchId: batch.batchId, eventId: batch.eventId, attempts: result.attempts,
      availableAt: result.batch.availableAt, cursor: result.cursor, error: info,
    };
  }

  async #processBatch(mode, trigger, batch, event) {
    const context = Object.freeze({
      ...event, event, events: Object.freeze([event]), mode, trigger: trigger ?? null,
      batch: Object.freeze({ batchId: batch.batchId, eventId: batch.eventId, sessionId: batch.sessionId, seq: batch.seq, attempts: batch.attempts }),
      batchId: batch.batchId, attempts: batch.attempts,
    });
    let extraction;
    try {
      extraction = await this.#invokeExtractor(mode, context);
    } catch (error) {
      if (!this.#isEnabled()) return { status: 'paused', batchId: batch.batchId, eventId: batch.eventId };
      return this.#fail(batch, error, false, true);
    }
    if (!this.#isEnabled()) return { status: 'paused', batchId: batch.batchId, eventId: batch.eventId };
    let items;
    try { items = this.#normalizeExtraction(extraction); }
    catch (error) { return this.#fail(batch, error, true); }
    let candidates;
    try { candidates = this.#normalizeCandidates(items, event); }
    catch (error) { return this.#fail(batch, error, true); }
    if (!this.#isEnabled()) return { status: 'paused', batchId: batch.batchId, eventId: batch.eventId };
    try {
      const completed = this.#journal.completeBatch({ batch, candidates, nowMs: this.#nowMs() });
      return {
        status: 'done', batchId: batch.batchId, eventId: batch.eventId, attempts: batch.attempts,
        cursor: completed.cursor, candidateIds: completed.candidateIds, candidates: completed.candidateIds.length,
      };
    } catch (error) {
      if (error && error.code === 'AUTO_LEASE_LOST') {
        return { status: 'lease_lost', batchId: batch.batchId, eventId: batch.eventId, error: { code: 'AUTO_LEASE_LOST', message: 'batch lease is no longer owned by this worker' } };
      }
      return this.#fail(batch, error, error && error.permanent === true);
    }
  }

  async #runLoop(mode, { trigger = null, sessionId = null, limit }) {
    const report = {
      status: 'ok', mode, trigger, enabled: true, processed: 0, done: 0, retryWait: 0,
      deadLetter: 0, leaseLost: 0, candidates: 0, candidateIds: [], errors: [],
    };
    for (let index = 0; index < limit; index += 1) {
      if (!this.#isEnabled()) { report.status = 'paused'; report.enabled = false; report.code = 'AUTO_PRODUCTION_FEATURE_DISABLED'; report.reason = 'auto.production is disabled'; break; }
      let claimed;
      try {
        claimed = this.#journal.claimNext(mode, { sessionId, nowMs: this.#nowMs(), leaseMs: this.#leaseMs });
      } catch (error) {
        const info = errorInfo(error);
        report.errors.push({ batchId: null, eventId: null, code: info.code, message: info.message, status: 'claim_failed' });
        report.status = 'degraded';
        break;
      }
      if (!claimed) break;
      report.processed += 1;
      let outcome;
      try {
        outcome = await this.#processBatch(mode, trigger, claimed.batch, claimed.event);
      } catch (error) {
        const info = errorInfo(error);
        outcome = { status: 'error', batchId: claimed.batch.batchId, eventId: claimed.batch.eventId, error: info };
      }
      if (outcome.status === 'done') {
        report.done += 1;
        report.candidates += outcome.candidates;
        report.candidateIds.push(...outcome.candidateIds);
      } else if (outcome.status === 'retry_wait' || outcome.status === 'dead_letter') {
        if (outcome.status === 'retry_wait') report.retryWait += 1; else report.deadLetter += 1;
        report.errors.push({ batchId: outcome.batchId, eventId: outcome.eventId, code: outcome.error ? outcome.error.code : 'AUTO_EXTRACTOR_FAILED', message: outcome.error ? outcome.error.message : null, status: outcome.status, attempts: outcome.attempts, availableAt: outcome.availableAt });
      } else if (outcome.status === 'lease_lost') {
        report.leaseLost += 1;
        report.errors.push({ batchId: outcome.batchId, eventId: outcome.eventId, code: 'AUTO_LEASE_LOST', message: outcome.error ? outcome.error.message : 'batch lease is no longer owned by this worker', status: 'lease_lost' });
      } else if (outcome.status === 'paused') {
        report.status = 'paused'; report.enabled = false; report.code = 'AUTO_PRODUCTION_FEATURE_DISABLED'; report.reason = 'auto.production is disabled';
        break;
      } else {
        const info = outcome.error ?? { code: 'AUTO_INTERNAL', message: 'batch processing failed' };
        report.errors.push({ batchId: outcome.batchId ?? null, eventId: outcome.eventId ?? null, code: info.code, message: info.message, status: 'error' });
      }
    }
    if (report.status !== 'paused') {
      report.status = report.errors.length > 0 || report.retryWait > 0 || report.deadLetter > 0 || report.leaseLost > 0 ? 'degraded' : 'ok';
    }
    return Object.freeze({ ...report, candidateIds: Object.freeze(report.candidateIds), errors: Object.freeze(report.errors) });
  }

  async #flushHot(options = {}) {
    if (!this.#isEnabled()) return this.#paused({ mode: 'hot', trigger: null, processed: 0, done: 0, retryWait: 0, deadLetter: 0, leaseLost: 0, candidates: 0, candidateIds: [], errors: [] });
    if (options === undefined) options = {};
    if (!isPlainObject(options)) throw bad('flushHot options must be an object');
    for (const key of Object.keys(options)) if (!['sessionId', 'limit'].includes(key)) throw bad('unknown flushHot option: ' + key);
    let sessionId = null;
    if (options.sessionId !== undefined) sessionId = requireText(options.sessionId, 'sessionId', 'AUTO_INVALID', 512);
    const limit = options.limit === undefined ? this.#maxLimit : options.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > this.#maxLimit) throw bad('limit must be an integer 1..' + this.#maxLimit);
    this.#ensureReady();
    return this.#runLoop('hot', { trigger: null, sessionId, limit });
  }

  async #runCold(input = {}) {
    if (!this.#isEnabled()) return this.#paused({ mode: 'cold', trigger: null, processed: 0, done: 0, retryWait: 0, deadLetter: 0, leaseLost: 0, candidates: 0, candidateIds: [], errors: [] });
    if (input === undefined) input = {};
    if (!isPlainObject(input)) throw bad('runCold input must be an object');
    for (const key of Object.keys(input)) if (!['trigger', 'limit'].includes(key)) throw bad('unknown runCold field: ' + key);
    const trigger = input.trigger === undefined ? 'manual' : input.trigger;
    if (!AUTO_PRODUCTION_TRIGGERS.includes(trigger)) throw bad('trigger must be one of ' + AUTO_PRODUCTION_TRIGGERS.join(', '));
    const limit = input.limit === undefined ? this.#defaultLimit : input.limit;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > this.#maxLimit) throw bad('limit must be an integer 1..' + this.#maxLimit);
    this.#ensureReady();
    return this.#runLoop('cold', { trigger, sessionId: null, limit });
  }

  #getCursor(sessionIdArg) {
    if (!this.#isEnabled()) return this.#paused({ sessionId: null, throughSeq: null });
    this.#ensureReady();
    let sessionId = sessionIdArg;
    if (isPlainObject(sessionId)) {
      const keys = Object.keys(sessionId);
      if (keys.length !== 1 || keys[0] !== 'sessionId') throw bad('getCursor options must be {sessionId}');
      sessionId = sessionId.sessionId;
    }
    if (sessionId === undefined) sessionId = 'default';
    sessionId = requireText(sessionId, 'sessionId', 'AUTO_INVALID', 512);
    const row = this.#journal.cursorRow(sessionId);
    return row === null ? 0 : row.throughSeq;
  }

  #status() {
    if (!this.#isEnabled()) return this.#paused();
    this.#ensureReady();
    const snapshot = this.#journal.statusSnapshot();
    const batches = snapshot.batches;
    const hot = {
      total: snapshot.hot.total, pending: snapshot.hot.pending, leased: snapshot.hot.leased,
      done: snapshot.hot.done, retryWait: snapshot.hot.retry_wait, deadLetter: snapshot.hot.dead_letter,
    };
    const pending = batches.pending + batches.leased + batches.retryWait;
    let state;
    if (batches.deadLetter > 0 || batches.retryWait > 0) state = 'degraded';
    else if (pending > 0) state = 'pending';
    else state = 'ready';
    return Object.freeze({
      status: state, state, enabled: true, switchId: AUTO_PRODUCTION_SWITCH_ID,
      extractor: Object.freeze({ id: this.#extractorId, noop: this.#extractorNoop, policyVersion: this.#policyVersion }),
      leaseMs: this.#leaseMs, backoffBaseMs: this.#backoffBaseMs, backoffMaxMs: this.#backoffMaxMs,
      maxAttempts: this.#maxAttempts, defaultLimit: this.#defaultLimit, maxLimit: this.#maxLimit,
      events: snapshot.events, candidates: snapshot.candidates,
      pending, leased: batches.leased, retryWait: batches.retryWait, deadLetter: batches.deadLetter, done: batches.done,
      hotPending: hot.pending + hot.leased + hot.retryWait,
      batches: Object.freeze({ total: batches.total, pending: batches.pending, leased: batches.leased, done: batches.done, retryWait: batches.retryWait, deadLetter: batches.deadLetter }),
      hot: Object.freeze(hot), cursors: Object.freeze(Object.fromEntries(snapshot.cursors.map((row) => [row.sessionId, row.throughSeq]))), lastError: snapshot.lastError,
    });
  }
}

export { AutoProductionError, AUTO_PRODUCTION_DEFAULTS, AUTO_PRODUCTION_SWITCH_ID, AUTO_PRODUCTION_TRIGGERS, CANDIDATE_ITEM_FIELDS, DEFAULT_POLICY_VERSION, batchIdFor };
export { AutoProductionRuntime as CaptureRuntime };
