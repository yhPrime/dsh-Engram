// M7.2c1 pure experience usage telemetry contract (schema v1, append-only, no bodies).
// No storage and no IO: only the closed event vocabulary, field whitelist, dedupe key and validator.

export const EXPERIENCE_TELEMETRY_SCHEMA_VERSION = 1;
export const EXPERIENCE_TELEMETRY_POLICY_VERSION = 'experience-telemetry-v1';
export const EXPERIENCE_TELEMETRY_EVENTS = Object.freeze([
  'recalled', 'opened', 'read', 'used', 'outcome_observed', 'session_ended', 'weakened_signal',
]);
export const EXPERIENCE_TELEMETRY_DERIVED_EVENTS = Object.freeze(['weakened_signal']);
export const EXPERIENCE_TELEMETRY_STAGES = Object.freeze(['active', 'trial']);
export const EXPERIENCE_TELEMETRY_FIELDS = Object.freeze([
  'schemaVersion', 'lessonId', 'sessionId', 'epoch', 'stage', 'event',
  'occurredAt', 'sourceKind', 'sourceRefHash', 'evidenceHash', 'meta',
]);
// meta only carries lengths, hashes or short enum/reason tokens: never prompt/answer/body text.
export const EXPERIENCE_TELEMETRY_META_FIELDS = Object.freeze(['tier', 'count', 'length', 'bytes', 'hash', 'enum', 'reason']);

const EVENT_SET = new Set(EXPERIENCE_TELEMETRY_EVENTS);
const STAGE_SET = new Set(EXPERIENCE_TELEMETRY_STAGES);
const FIELD_SET = new Set(EXPERIENCE_TELEMETRY_FIELDS);
const META_FIELD_SET = new Set(EXPERIENCE_TELEMETRY_META_FIELDS);
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const HASH_RE = /^[0-9a-f]{64}$/u;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function validId(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && [...value].length <= max && !/[\u0000-\u001F\u007F]/u.test(value);
}

export function experienceTelemetryDedupeKey(event) {
  const e = event && typeof event === 'object' ? event : {};
  // The full unique key is (lessonId, sessionId, epoch, stage, event); JSON keeps separators unambiguous.
  return JSON.stringify([e.lessonId ?? null, e.sessionId ?? null, e.epoch ?? null, e.stage ?? null, e.event ?? null]);
}

export function validateExperienceTelemetryEvent(event) {
  const issues = [];
  if (!isPlainObject(event)) return ['event must be a plain object'];
  for (const key of Object.keys(event)) {
    if (!FIELD_SET.has(key)) issues.push('unexpected-field:' + key);
  }
  if (event.schemaVersion !== EXPERIENCE_TELEMETRY_SCHEMA_VERSION) issues.push('schemaVersion must be 1');
  if (!validId(event.lessonId, 256)) issues.push('lessonId must be a non-empty control-free string up to 256 characters');
  if (!validId(event.sessionId, 256)) issues.push('sessionId must be a non-empty control-free string up to 256 characters');
  if (!(typeof event.epoch === 'string' && validId(event.epoch, 128)) && !Number.isSafeInteger(event.epoch)) issues.push('epoch must be a non-empty string or safe integer');
  if (!STAGE_SET.has(event.stage)) issues.push('stage must be active or trial');
  if (!EVENT_SET.has(event.event)) issues.push('event must be one of the experience telemetry events');
  if (typeof event.occurredAt !== 'string' || event.occurredAt.length > 64 || Number.isNaN(Date.parse(event.occurredAt))) issues.push('occurredAt must be an ISO date-time string');
  if (typeof event.sourceKind !== 'string' || !TOKEN_RE.test(event.sourceKind)) issues.push('sourceKind must be a short enum-like token');
  if (typeof event.sourceRefHash !== 'string' || !HASH_RE.test(event.sourceRefHash)) issues.push('sourceRefHash must be a lowercase sha256 hex digest');
  if (typeof event.evidenceHash !== 'string' || !HASH_RE.test(event.evidenceHash)) issues.push('evidenceHash must be a lowercase sha256 hex digest');
  if (!isPlainObject(event.meta)) { issues.push('meta must be a plain object'); return issues; }
  for (const [key, value] of Object.entries(event.meta)) {
    if (!META_FIELD_SET.has(key)) { issues.push('unexpected-meta-field:' + key); continue; }
    if (key === 'tier') { if (!(Number.isSafeInteger(value) && value >= 1 && value <= 3)) issues.push('meta.tier must be 1..3'); continue; }
    if (key === 'count' || key === 'length' || key === 'bytes') { if (!(Number.isSafeInteger(value) && value >= 0)) issues.push('meta.' + key + ' must be a non-negative safe integer'); continue; }
    if (key === 'hash') { if (typeof value !== 'string' || !HASH_RE.test(value)) issues.push('meta.hash must be a lowercase sha256 hex digest'); continue; }
    if (typeof value !== 'string' || !TOKEN_RE.test(value)) issues.push('meta.' + key + ' must be a short enum-like token');
  }
  return issues;
}
