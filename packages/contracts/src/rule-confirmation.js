// M7.1 A3: pure, storage-free confirmation digest/fingerprint/evidence parsing.
// The digest covers the complete node payload; the pack stores the evidence only in
// governance review notes, never in node.data. No I/O and no third-party imports.
import { createHash } from 'node:crypto';

export const RULE_CONFIRMATION_KIND = 'rule.activation-confirmation';
export const RULE_CONFIRMATION_VERSION = 1;
export const RULE_CONFIRMATION_ACTION = 'rule.activate';

const HEX64 = /^[0-9a-f]{64}$/u;
const CONFIRMATION_KEYS = Object.freeze([
  'kind', 'version', 'action', 'draftRevision', 'confirmationDigest',
  'policyVersion', 'requestFingerprint', 'confirmedVia', 'userNote',
]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwn(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }

function invalid(message) { throw new TypeError('RULE_CONFIRMATION_INVALID: ' + message); }

// Recursive key-sorted JSON (arrays keep order). Rejects anything that cannot be
// faithfully represented as JSON data; never silently normalizes strings or numbers.
function canonicalJson(value, seen = new Set()) {
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'string') return JSON.stringify(value);
  if (kind === 'boolean') return value ? 'true' : 'false';
  if (kind === 'number') {
    if (!Number.isFinite(value)) invalid('number must be finite');
    return JSON.stringify(value);
  }
  if (kind !== 'object') invalid('value must be JSON data');
  if (seen.has(value)) invalid('cyclic value');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const parts = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!hasOwn(value, index)) invalid('sparse array');
        parts.push(canonicalJson(value[index], seen));
      }
      return '[' + parts.join(',') + ']';
    }
    if (!isPlainObject(value)) invalid('value must be a plain object');
    if (Object.getOwnPropertySymbols(value).length > 0) invalid('symbol keys are not JSON data');
    const keys = Object.keys(value).sort();
    const parts = keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key], seen));
    return '{' + parts.join(',') + '}';
  } finally {
    seen.delete(value);
  }
}

function sha256Hex(value) { return createHash('sha256').update(value, 'utf8').digest('hex'); }

function requireDigestValue(value, field) {
  if (typeof value !== 'string' || !HEX64.test(value)) invalid(field + ' must be 64 lowercase hex characters');
  return value;
}

function optionalString(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') invalid(field + ' must be a string or null');
  return value;
}

/** SHA-256 over canonical {typeId,schemaVersion,data}; node identity/revision are not input. */
export function ruleConfirmationDigest(input) {
  if (!isPlainObject(input)) invalid('digest input must be an object');
  if (!hasOwn(input, 'typeId') || typeof input.typeId !== 'string' || input.typeId.trim().length === 0) invalid('typeId must be a non-empty string');
  if (!hasOwn(input, 'schemaVersion') || !Number.isSafeInteger(input.schemaVersion) || input.schemaVersion < 1) invalid('schemaVersion must be a positive integer');
  if (!hasOwn(input, 'data') || !isPlainObject(input.data)) invalid('data must be a plain object');
  return sha256Hex(canonicalJson({ typeId: input.typeId, schemaVersion: input.schemaVersion, data: input.data }));
}

/** Stable request fingerprint: retry identity plus the user-visible confirmation fields. */
export function ruleActivationFingerprint(input) {
  if (!isPlainObject(input)) invalid('fingerprint input must be an object');
  for (const field of ['nodeId', 'reviewer']) {
    if (typeof input[field] !== 'string' || input[field].trim().length === 0) invalid(field + ' must be a non-empty string');
  }
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) invalid('expectedRevision must be a positive integer');
  const confirmationDigest = requireDigestValue(input.confirmationDigest, 'confirmationDigest');
  const normalized = {
    nodeId: input.nodeId,
    expectedRevision: input.expectedRevision,
    confirmationDigest,
    reviewer: input.reviewer,
    note: optionalString(input.note, 'note'),
    actor: optionalString(input.actor, 'actor'),
    reason: optionalString(input.reason, 'reason'),
  };
  return sha256Hex(canonicalJson(normalized));
}

/** Strict reader for governance_reviews.note evidence. Returns a frozen copy or null. */
export function readRuleActivationConfirmation(note) {
  if (typeof note !== 'string') return null;
  let raw;
  try { raw = JSON.parse(note); } catch { return null; }
  if (!isPlainObject(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== CONFIRMATION_KEYS.length || CONFIRMATION_KEYS.some((key) => !hasOwn(raw, key))) return null;
  if (raw.kind !== RULE_CONFIRMATION_KIND || raw.version !== RULE_CONFIRMATION_VERSION || raw.action !== RULE_CONFIRMATION_ACTION) return null;
  if (!Number.isSafeInteger(raw.draftRevision) || raw.draftRevision < 1) return null;
  if (typeof raw.confirmationDigest !== 'string' || !HEX64.test(raw.confirmationDigest)) return null;
  if (typeof raw.requestFingerprint !== 'string' || !HEX64.test(raw.requestFingerprint)) return null;
  if (typeof raw.policyVersion !== 'string' || raw.policyVersion.trim().length === 0) return null;
  if (typeof raw.confirmedVia !== 'string' || raw.confirmedVia.trim().length === 0) return null;
  if (raw.userNote !== null && typeof raw.userNote !== 'string') return null;
  return Object.freeze({
    kind: raw.kind, version: raw.version, action: raw.action, draftRevision: raw.draftRevision,
    confirmationDigest: raw.confirmationDigest, policyVersion: raw.policyVersion,
    requestFingerprint: raw.requestFingerprint, confirmedVia: raw.confirmedVia, userNote: raw.userNote,
  });
}
