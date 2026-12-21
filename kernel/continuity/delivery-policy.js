import { createHash } from 'node:crypto';

/**
 * Pure delivery policy for M2 continuation cards.
 *
 * No I/O, wall clock, randomness or ambient state lives here. Callers own the
 * durable delivery record, attempt history and transaction boundary. This
 * module only validates stable scope/material identity, normalizes evidence
 * and decides whether an evidence event may advance the five-state machine.
 *
 * Trust boundary: normalizeDeliveryEvent is a structural, deterministic
 * normalizer, not a signature verifier. "verified: true" means the adapter
 * supplied an event of an admitted authority kind with all required facts.
 * Only a host adapter that really observed an official ack / actual model
 * request may construct those facts. A hook return value, a local "sent"
 * log, usage accounting or a model's self-report is never such a fact.
 */

export const DELIVERY_STATES = Object.freeze(['prepared', 'delivered', 'adopted', 'unknown', 'failed']);
export const DELIVERY_KINDS = Object.freeze(['full', 'incremental']);

export const DELIVERY_EVENT_TYPES = Object.freeze([
  'operator.reserve',
  'operator.explicit_retry',
  'host.ack',
  'host.request.observed',
  'host.rejected',
  'host.not_appended',
  'host.uncertain',
  'attempt.timeout',
  'attempt.exception',
  'ack.lost',
]);

export const DELIVERY_NEGATIVE_EVENT_TYPES = Object.freeze(['host.rejected', 'host.not_appended']);
export const DELIVERY_UNCERTAIN_EVENT_TYPES = Object.freeze(['host.uncertain', 'attempt.timeout', 'attempt.exception', 'ack.lost']);

const STATE_SET = new Set(DELIVERY_STATES);
const KIND_SET = new Set(DELIVERY_KINDS);
const NEGATIVE_SET = new Set(DELIVERY_NEGATIVE_EVENT_TYPES);
const UNCERTAIN_SET = new Set(DELIVERY_UNCERTAIN_EVENT_TYPES);
const OFFICIAL_HOST = 'official-host';
const ADAPTER_TRANSPORT = 'adapter-transport';
const OPERATOR_CONTROL = 'operator-control';
const MAX_REASON_CODE_LENGTH = 160;

const TYPE_ALIASES = Object.freeze({
  reserve: 'operator.reserve',
  'delivery.reserve': 'operator.reserve',
  'operator.reserve': 'operator.reserve',
  'explicit_retry': 'operator.explicit_retry',
  'retry.explicit': 'operator.explicit_retry',
  'delivery.retry.explicit': 'operator.explicit_retry',
  'operator.explicit_retry': 'operator.explicit_retry',
  'host.ack': 'host.ack',
  'host.accepted': 'host.ack',
  'host.request.observed': 'host.request.observed',
  'host.rejected': 'host.rejected',
  'host.not_appended': 'host.not_appended',
  'host.not_present': 'host.not_appended',
  'host.absent': 'host.not_appended',
  'host.uncertain': 'host.uncertain',
  'host.presence.unconfirmed': 'host.uncertain',
  'transport.uncertain': 'host.uncertain',
  'attempt.timeout': 'attempt.timeout',
  'attempt.exception': 'attempt.exception',
  'ack.lost': 'ack.lost',
});

const UNTRUSTED_AUTHORITIES = new Set([
  'hook', 'hook-return', 'hook.return', 'local', 'local-sent', 'local.sent', 'model',
  'model-claim', 'model.claim', 'assistant', 'usage', 'tool', 'transport-local',
]);

function hashText(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function policyTypeError(message) {
  return new TypeError('delivery-policy: ' + message);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Deterministic JSON (sorted object keys, JSON values only). Not exported as a generic helper. */
function canonicalJson(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'string' || t === 'boolean') return JSON.stringify(value);
  if (t === 'number') {
    if (!Number.isFinite(value)) throw policyTypeError('non-finite number is not JSON');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  if (t === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw policyTypeError('non-plain object is not JSON');
    const keys = Object.keys(value).sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  // undefined, bigint, function, symbol are deliberately not JSON evidence.
  throw policyTypeError('value is not JSON-serializable');
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function cloneJson(value) {
  return deepFreeze(JSON.parse(canonicalJson(value)));
}

function normalizeId(value, label) {
  if (typeof value !== 'string') throw policyTypeError(label + ' must be a non-empty string');
  const normalized = value.trim();
  if (normalized.length === 0) throw policyTypeError(label + ' must be a non-empty string');
  return normalized;
}

function requireExactString(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw policyTypeError(label + ' must be a non-empty string without surrounding whitespace');
  }
  return value;
}

function normalizeKind(kind) {
  if (typeof kind !== 'string' || !KIND_SET.has(kind)) {
    throw policyTypeError("kind must be exactly 'full' or 'incremental'");
  }
  return kind;
}

function validTextSha256(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

const EPOCH_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Canonical consumption scope. The epoch is explicit caller input: a
 * non-negative safe integer or a legal identifier (ASCII letter/digit first,
 * then letters, digits, '.', '_', ':', '-'; max 128 chars). Numeric epoch 0
 * and string epoch "0" remain distinct. The session id is trimmed; blank ids
 * are rejected.
 * @returns {{sessionId:string, contextEpoch:(number|string)}}
 */
export function canonicalDeliveryScope(input) {
  if (!isPlainObject(input)) throw policyTypeError('scope must be an object with sessionId and contextEpoch');
  const sessionId = normalizeId(input.sessionId, 'sessionId');
  let contextEpoch = input.contextEpoch;
  if (typeof contextEpoch === 'number') {
    if (!Number.isSafeInteger(contextEpoch) || contextEpoch < 0) {
      throw policyTypeError('contextEpoch must be a non-negative safe integer or a legal identifier');
    }
    if (Object.is(contextEpoch, -0)) contextEpoch = 0;
  } else if (typeof contextEpoch === 'string') {
    if (!EPOCH_ID_RE.test(contextEpoch)) {
      throw policyTypeError('contextEpoch must be a non-negative safe integer or a legal identifier');
    }
  } else {
    throw policyTypeError('contextEpoch is required (non-negative safe integer or legal identifier)');
  }
  return Object.freeze({ sessionId, contextEpoch });
}

/**
 * Stable delivery key K for (scope, revisionId, kind). It deliberately excludes
 * turn/request ids, timestamps, attempt counters, material hashes and render
 * output: a retry, new turn, new request, restart or re-render keeps the same K.
 * Different kinds necessarily have different keys; see
 * checkDeliveryKindExclusivity for the same-revision one-kind gate.
 */
export function deliveryKey(input) {
  if (!isPlainObject(input)) throw policyTypeError('deliveryKey input must be an object');
  const scope = canonicalDeliveryScope(input);
  const revisionId = normalizeId(input.revisionId, 'revisionId');
  const kind = normalizeKind(input.kind);
  const payload = {
    v: 1,
    domain: 'engram.delivery.key',
    sessionId: scope.sessionId,
    contextEpoch: scope.contextEpoch,
    revisionId,
    kind,
  };
  return 'dk1_' + hashText(canonicalJson(payload));
}

/**
 * SHA-256 over the canonical delivery material identity. Changing any of the
 * eight material/scoping inputs changes the fingerprint. Non-material attempt
 * metadata (turn key, request id, time, retry counter, local "sent") is not an
 * input and cannot change it.
 */
export function deliveryFingerprint(input) {
  if (!isPlainObject(input)) throw policyTypeError('deliveryFingerprint input must be an object');
  const scope = canonicalDeliveryScope(input);
  const revisionId = normalizeId(input.revisionId, 'revisionId');
  const kind = normalizeKind(input.kind);
  const revisionHash = requireExactString(input.revisionHash, 'revisionHash');
  const materialId = normalizeId(input.materialId, 'materialId');
  if (!validTextSha256(input.textSha256)) {
    throw policyTypeError('textSha256 must be a lowercase 64-character sha256 hex digest');
  }
  if (!Number.isSafeInteger(input.schemaVersion) || input.schemaVersion < 1) {
    throw policyTypeError('schemaVersion must be a positive safe integer');
  }
  const payload = {
    v: 1,
    domain: 'engram.delivery.fingerprint',
    sessionId: scope.sessionId,
    contextEpoch: scope.contextEpoch,
    revisionId,
    revisionHash,
    kind,
    materialId,
    textSha256: input.textSha256,
    schemaVersion: input.schemaVersion,
  };
  return hashText(canonicalJson(payload));
}

/** Transport acceptance succeeded (delivered or adopted). Not behavioral success. */
export function isSuccessState(state) {
  return state === 'delivered' || state === 'adopted';
}

/** The card material was actually observed in a same-scope model request. */
export function isConsumedState(state) {
  return state === 'adopted';
}

/**
 * Hash of a normalized evidence record (its canonical JSON without 'digest').
 * normalizeDeliveryEvent attaches the same value as .digest.
 */
export function deliveryEvidenceHash(event) {
  if (!isPlainObject(event)) throw policyTypeError('event must be an object');
  const body = {};
  for (const key of Object.keys(event)) {
    if (key !== 'digest') body[key] = event[key];
  }
  return hashText(canonicalJson(body));
}

function invalidEvidence(reasonCode) {
  const out = {
    v: 1,
    type: 'invalid',
    authority: 'untrusted',
    verified: false,
    materialId: null,
    textSha256: null,
    reasonCode,
  };
  out.digest = deliveryEvidenceHash(out);
  return deepFreeze(out);
}

function finalizeEvidence(fields) {
  const out = {
    v: 1,
    type: fields.type,
    authority: fields.authority,
    verified: true,
    materialId: fields.materialId === undefined ? null : fields.materialId,
    textSha256: fields.textSha256 === undefined ? null : fields.textSha256,
  };
  if (fields.scope !== undefined) out.scope = fields.scope;
  if (fields.deliveryKey !== undefined) out.deliveryKey = fields.deliveryKey;
  if (fields.hostRef !== undefined) out.hostRef = fields.hostRef;
  if (fields.reasonCode !== undefined) out.reasonCode = fields.reasonCode;
  out.digest = deliveryEvidenceHash(out);
  return deepFreeze(out);
}

function readReasonCode(raw, fallback) {
  const value = raw.reasonCode;
  if (value === undefined || value === null) {
    return fallback === null ? { ok: true, value: undefined } : { ok: true, value: fallback };
  }
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_REASON_CODE_LENGTH || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

function parseOptionalMaterial(raw) {
  const hasMaterialId = raw.materialId !== undefined && raw.materialId !== null;
  const hasTextSha256 = raw.textSha256 !== undefined && raw.textSha256 !== null;
  let materialId = null;
  let textSha256 = null;
  if (hasMaterialId) {
    if (typeof raw.materialId !== 'string' || raw.materialId.trim().length === 0) {
      return { ok: false, code: 'INVALID_MATERIAL_ID' };
    }
    materialId = raw.materialId.trim();
  }
  if (hasTextSha256) {
    if (!validTextSha256(raw.textSha256)) return { ok: false, code: 'INVALID_TEXT_SHA256' };
    textSha256 = raw.textSha256;
  }
  return { ok: true, materialId, textSha256, hasMaterialId, hasTextSha256 };
}

function parseOptionalScope(raw) {
  if (raw.scope !== undefined && raw.scope !== null) {
    try {
      return { ok: true, value: canonicalDeliveryScope(raw.scope) };
    } catch {
      return { ok: false, code: 'INVALID_SCOPE' };
    }
  }
  if (raw.sessionId !== undefined || raw.contextEpoch !== undefined) {
    try {
      return { ok: true, value: canonicalDeliveryScope({ sessionId: raw.sessionId, contextEpoch: raw.contextEpoch }) };
    } catch {
      return { ok: false, code: 'INVALID_SCOPE' };
    }
  }
  return { ok: true, value: undefined };
}

function isOptionalDeliveryKeyValid(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

const NORMALIZED_KEYS = new Set(['v', 'type', 'authority', 'verified', 'materialId', 'textSha256', 'scope', 'deliveryKey', 'hostRef', 'reasonCode', 'digest']);

function isWellFormedSealedNormalized(raw, canonicalType) {
  if (raw.v !== 1 || raw.type !== canonicalType || raw.verified !== true || typeof raw.digest !== 'string') return false;
  for (const key of Object.keys(raw)) if (!NORMALIZED_KEYS.has(key)) return false;
  const materialIdOk = (v) => typeof v === 'string' && v.trim().length > 0 && v === v.trim();
  const shaOk = (v) => validTextSha256(v);
  const isControl = canonicalType === 'operator.reserve' || canonicalType === 'operator.explicit_retry';
  if (isControl) {
    if (raw.authority !== OPERATOR_CONTROL) return false;
    const bothNull = raw.materialId === null && raw.textSha256 === null;
    const bothPresent = materialIdOk(raw.materialId) && shaOk(raw.textSha256);
    if (!bothNull && !bothPresent) return false;
  } else if (canonicalType === 'host.ack' || canonicalType === 'host.request.observed') {
    if (raw.authority !== OFFICIAL_HOST || !materialIdOk(raw.materialId) || !shaOk(raw.textSha256)) return false;
  } else if (canonicalType === 'host.rejected' || canonicalType === 'host.not_appended') {
    if (raw.authority !== OFFICIAL_HOST || !materialIdOk(raw.materialId) || !shaOk(raw.textSha256)) return false;
  } else if (canonicalType === 'host.uncertain') {
    if (![OFFICIAL_HOST, ADAPTER_TRANSPORT].includes(raw.authority) || !materialIdOk(raw.materialId) || !shaOk(raw.textSha256)) return false;
  } else if (UNCERTAIN_SET.has(canonicalType)) {
    if (raw.authority !== ADAPTER_TRANSPORT || !materialIdOk(raw.materialId) || !shaOk(raw.textSha256)) return false;
  } else {
    return false;
  }
  if (raw.scope !== undefined) {
    try {
      const canonicalScope = canonicalDeliveryScope(raw.scope);
      if (!isPlainObject(raw.scope)) return false;
      if (Object.keys(raw.scope).length !== 2 || raw.scope.sessionId !== canonicalScope.sessionId || raw.scope.contextEpoch !== canonicalScope.contextEpoch) return false;
    } catch { return false; }
  }
  if (raw.deliveryKey !== undefined && !isOptionalDeliveryKeyValid(raw.deliveryKey)) return false;
  if (raw.hostRef !== undefined) {
    try { canonicalJson(raw.hostRef); } catch { return false; }
  }
  if (raw.reasonCode !== undefined) {
    if (typeof raw.reasonCode !== 'string' || raw.reasonCode.length === 0 || raw.reasonCode.length > MAX_REASON_CODE_LENGTH
      || raw.reasonCode.trim() !== raw.reasonCode || /[\u0000-\u001f\u007f]/.test(raw.reasonCode)) return false;
  }
  try {
    return deliveryEvidenceHash(raw) === raw.digest;
  } catch {
    return false;
  }
}

function normalizeInner(raw) {
  if (!isPlainObject(raw)) return invalidEvidence('INVALID_EVENT');
  if (raw.v !== undefined && raw.v !== 1) return invalidEvidence('UNSUPPORTED_EVENT_VERSION');
  if (raw.type === undefined) return invalidEvidence('EVENT_TYPE_REQUIRED');
  if (typeof raw.type !== 'string') return invalidEvidence('INVALID_EVENT_TYPE');
  const type = TYPE_ALIASES[raw.type];
  if (type === undefined) return invalidEvidence('UNSUPPORTED_EVENT_TYPE');
  // Sealed output of this normalizer is valid input to normalize/decide again.
  // This is what lets storage persist normalized evidence and later hand the
  // deserialized record to decideDeliveryTransition without raw proof fields.
  if (raw.type === type && raw.digest !== undefined && isWellFormedSealedNormalized(raw, type)) {
    try { return cloneJson(raw); } catch { return invalidEvidence('MALFORMED_EVENT'); }
  }
  if (raw.verified !== undefined && typeof raw.verified !== 'boolean') return invalidEvidence('INVALID_VERIFIED_FLAG');
  // Transport/attempt uncertainty may arrive marked verified:false because it is
  // not positive host proof. It can only ever yield the non-success state
  // 'unknown' (and never authorizes a resend). All other event families must
  // not claim an affirmative fact while explicitly marked unverified.
  if (raw.verified === false && !UNCERTAIN_SET.has(type)) return invalidEvidence('VERIFICATION_DENIED');

  const material = parseOptionalMaterial(raw);
  if (!material.ok) return invalidEvidence(material.code);
  const scope = parseOptionalScope(raw);
  if (!scope.ok) return invalidEvidence(scope.code);

  let deliveryKeyValue;
  if (raw.deliveryKey !== undefined && raw.deliveryKey !== null) {
    if (!isOptionalDeliveryKeyValid(raw.deliveryKey)) return invalidEvidence('INVALID_DELIVERY_KEY');
    deliveryKeyValue = raw.deliveryKey;
  }

  let hostRef;
  if (raw.hostRef !== undefined) {
    try {
      hostRef = cloneJson(raw.hostRef);
    } catch {
      return invalidEvidence('INVALID_HOST_REF');
    }
  }

  const optionalScope = scope.value;
  const optionalKey = deliveryKeyValue;
  const materialId = material.materialId;
  const textSha256 = material.textSha256;
  const hasMaterialId = material.hasMaterialId;
  const hasTextSha256 = material.hasTextSha256;
  const requireIdentity = () => {
    if (!hasMaterialId) return 'MATERIAL_ID_REQUIRED';
    if (!hasTextSha256) return 'TEXT_SHA256_REQUIRED';
    return null;
  };

  if (type === 'operator.reserve') {
    if (raw.authority !== undefined && raw.authority !== null && raw.authority !== 'operator' && raw.authority !== OPERATOR_CONTROL) {
      return invalidEvidence('AUTHORITY_NOT_ALLOWED');
    }
    if (hasMaterialId !== hasTextSha256) return invalidEvidence('INCOMPLETE_MATERIAL_IDENTITY');
    const reason = readReasonCode(raw, 'RESERVE');
    if (!reason.ok) return invalidEvidence('INVALID_REASON_CODE');
    const fields = { type, authority: OPERATOR_CONTROL, materialId, textSha256, reasonCode: reason.value };
    if (optionalScope !== undefined) fields.scope = optionalScope;
    if (optionalKey !== undefined) fields.deliveryKey = optionalKey;
    return finalizeEvidence(fields);
  }

  if (type === 'operator.explicit_retry') {
    if (raw.authority !== undefined && raw.authority !== null && raw.authority !== 'operator' && raw.authority !== OPERATOR_CONTROL) {
      return invalidEvidence('AUTHORITY_NOT_ALLOWED');
    }
    if (hasMaterialId !== hasTextSha256) return invalidEvidence('INCOMPLETE_MATERIAL_IDENTITY');
    const reason = readReasonCode(raw, 'OPERATOR_EXPLICIT_RETRY');
    if (!reason.ok) return invalidEvidence('INVALID_REASON_CODE');
    const fields = { type, authority: OPERATOR_CONTROL, materialId, textSha256, reasonCode: reason.value };
    if (optionalScope !== undefined) fields.scope = optionalScope;
    if (optionalKey !== undefined) fields.deliveryKey = optionalKey;
    // hostRef on an operator control is retained only when JSON; it is not host proof.
    if (hostRef !== undefined) fields.hostRef = hostRef;
    return finalizeEvidence(fields);
  }

  // Every event below is attributable to a specific material identity.
  const missingIdentity = requireIdentity();
  if (missingIdentity !== null) return invalidEvidence(missingIdentity);

  if (type === 'host.ack') {
    if (raw.authority !== OFFICIAL_HOST) return invalidEvidence('UNTRUSTED_AUTHORITY');
    // An official acceptance object alone is not enough: persistence must be affirmed.
    if (raw.persisted !== true) return invalidEvidence('PERSISTENCE_NOT_CONFIRMED');
    // A positive persistence claim must be read together with every other host
    // fact supplied on the same observation. A false acceptance/append, an
    // explicit non-append, or an in-flight marker contradicts that claim. Such
    // a record must never prove delivery: fail closed as an uncertain host
    // observation (which can only move prepared/delivered to unknown).
    const ackContradictions = {
      accepted: (value) => value === false,
      appended: (value) => value === false,
      notAppended: (value) => value === true,
      definitelyNotAppended: (value) => value === true,
      inFlight: (value) => value === true,
      noInFlight: (value) => value === false,
    };
    let ackContradicted = false;
    for (const [field, contradicts] of Object.entries(ackContradictions)) {
      const value = raw[field];
      if (value === undefined) continue;
      if (typeof value !== 'boolean' || contradicts(value)) {
        ackContradicted = true;
        break;
      }
    }
    if (ackContradicted) {
      const reason = readReasonCode(raw, 'ACK_CONTRADICTS_PERSISTENCE');
      if (!reason.ok) return invalidEvidence('INVALID_REASON_CODE');
      const fields = { type: 'host.uncertain', authority: OFFICIAL_HOST, materialId, textSha256, reasonCode: reason.value };
      if (optionalScope !== undefined) fields.scope = optionalScope;
      if (optionalKey !== undefined) fields.deliveryKey = optionalKey;
      if (hostRef !== undefined) fields.hostRef = hostRef;
      return finalizeEvidence(fields);
    }
    const reason = readReasonCode(raw, null);
    if (!reason.ok) return invalidEvidence('INVALID_REASON_CODE');
    const fields = { type, authority: OFFICIAL_HOST, materialId, textSha256, reasonCode: reason.value };
    if (optionalScope !== undefined) fields.scope = optionalScope;
    if (optionalKey !== undefined) fields.deliveryKey = optionalKey;
    if (hostRef !== undefined) fields.hostRef = hostRef;
    return finalizeEvidence(fields);
  }

  if (type === 'host.request.observed') {
    if (raw.authority !== OFFICIAL_HOST) return invalidEvidence('UNTRUSTED_AUTHORITY');
    if (raw.observedInRequest !== true) return invalidEvidence('REQUEST_OBSERVATION_NOT_CONFIRMED');
    // Seeing the card in the real model request asserts that it was placed
    // there. Facts denying append/persistence/acceptance, or saying the send
    // is still in flight, contradict that observation. Keep the whole record
    // as uncertainty rather than selecting whichever flag happens to yield
    // adoption.
    const observationContradictions = {
      accepted: (value) => value === false,
      appended: (value) => value === false,
      persisted: (value) => value === false,
      notAppended: (value) => value === true,
      definitelyNotAppended: (value) => value === true,
      inFlight: (value) => value === true,
      noInFlight: (value) => value === false,
    };
    let observationContradicted = false;
    for (const [field, contradicts] of Object.entries(observationContradictions)) {
      const value = raw[field];
      if (value === undefined) continue;
      if (typeof value !== 'boolean' || contradicts(value)) {
        observationContradicted = true;
        break;
      }
    }
    if (observationContradicted) {
      const reason = readReasonCode(raw, 'OBSERVATION_CONTRADICTS_APPEND');
      if (!reason.ok) return invalidEvidence('INVALID_REASON_CODE');
      const fields = { type: 'host.uncertain', authority: OFFICIAL_HOST, materialId, textSha256, reasonCode: reason.value };
      if (optionalScope !== undefined) fields.scope = optionalScope;
      if (optionalKey !== undefined) fields.deliveryKey = optionalKey;
      if (hostRef !== undefined) fields.hostRef = hostRef;
      return finalizeEvidence(fields);
    }
    const reason = readReasonCode(raw, null);
    if (!reason.ok) return invalidEvidence('INVALID_REASON_CODE');
    const fields = { type, authority: OFFICIAL_HOST, materialId, textSha256, reasonCode: reason.value };
    if (optionalScope !== undefined) fields.scope = optionalScope;
    if (optionalKey !== undefined) fields.deliveryKey = optionalKey;
    if (hostRef !== undefined) fields.hostRef = hostRef;
    return finalizeEvidence(fields);
  }

  if (UNCERTAIN_SET.has(type)) {
    let authority;
    if (type === 'host.uncertain') {
      if (raw.authority === undefined || raw.authority === null) authority = ADAPTER_TRANSPORT;
      else if (raw.authority === OFFICIAL_HOST || raw.authority === ADAPTER_TRANSPORT) authority = raw.authority;
      else return invalidEvidence('AUTHORITY_NOT_ALLOWED');
    } else {
      if (raw.authority !== undefined && raw.authority !== null && raw.authority !== ADAPTER_TRANSPORT) {
        return invalidEvidence('AUTHORITY_NOT_ALLOWED');
      }
      authority = ADAPTER_TRANSPORT;
    }
    const defaultReason = type === 'attempt.timeout' ? 'ATTEMPT_TIMEOUT'
      : type === 'attempt.exception' ? 'ATTEMPT_EXCEPTION'
        : type === 'ack.lost' ? 'ACK_LOST' : 'HOST_UNCERTAIN';
    const reason = readReasonCode(raw, defaultReason);
    if (!reason.ok) return invalidEvidence('INVALID_REASON_CODE');
    const fields = { type, authority, materialId, textSha256, reasonCode: reason.value };
    if (optionalScope !== undefined) fields.scope = optionalScope;
    if (optionalKey !== undefined) fields.deliveryKey = optionalKey;
    if (hostRef !== undefined) fields.hostRef = hostRef;
    return finalizeEvidence(fields);
  }

  if (NEGATIVE_SET.has(type)) {
    if (raw.authority !== OFFICIAL_HOST) return invalidEvidence('UNTRUSTED_AUTHORITY');
    // "Rejected" alone does not prove non-append (e.g. timeout after partial write).
    const positiveConflict = raw.appended === true || raw.persisted === true || raw.accepted === true;
    const inFlightConflict = raw.inFlight === true || raw.noInFlight === false;
    // Secondary host flags must be actual booleans; an unreadable claim is not
    // proof of a definite outcome. A non-append proof also conflicts with an
    // explicit denial of non-append (notAppended:false or
    // definitelyNotAppended:false), whichever spelling supplied the proof.
    const malformedFacts = ['appended', 'persisted', 'accepted', 'notAppended', 'definitelyNotAppended', 'inFlight', 'noInFlight']
      .some((field) => raw[field] !== undefined && typeof raw[field] !== 'boolean');
    const explicitNotAppended = raw.notAppended === true || raw.definitelyNotAppended === true;
    const nonAppendByFalse = raw.appended === false || raw.persisted === false;
    const deniedNotAppended = raw.notAppended === false || raw.definitelyNotAppended === false;
    const negativeFactsContradict = deniedNotAppended && (explicitNotAppended || nonAppendByFalse);
    let definite = false;
    if (!positiveConflict && !inFlightConflict && !malformedFacts && !negativeFactsContradict) {
      if (explicitNotAppended || nonAppendByFalse) definite = true;
      else if (type === 'host.not_appended' && raw.notAppended === undefined && raw.definitelyNotAppended === undefined) definite = true;
    }
    if (!definite) {
      let reason;
      if (inFlightConflict) {
        reason = readReasonCode(raw, 'IN_FLIGHT_NOT_EXCLUDED');
      } else if (positiveConflict) {
        reason = readReasonCode(raw, 'APPEND_OUTCOME_UNPROVEN');
      } else {
        reason = readReasonCode(raw, 'APPEND_OUTCOME_UNPROVEN');
      }
      if (!reason.ok) return invalidEvidence('INVALID_REASON_CODE');
      const fields = { type: 'host.uncertain', authority: OFFICIAL_HOST, materialId, textSha256, reasonCode: reason.value };
      if (optionalScope !== undefined) fields.scope = optionalScope;
      if (optionalKey !== undefined) fields.deliveryKey = optionalKey;
      if (hostRef !== undefined) fields.hostRef = hostRef;
      return finalizeEvidence(fields);
    }
    const reason = readReasonCode(raw, type === 'host.not_appended' ? 'HOST_NOT_APPENDED' : 'HOST_REJECTED');
    if (!reason.ok) return invalidEvidence('INVALID_REASON_CODE');
    const fields = { type, authority: OFFICIAL_HOST, materialId, textSha256, reasonCode: reason.value };
    if (optionalScope !== undefined) fields.scope = optionalScope;
    if (optionalKey !== undefined) fields.deliveryKey = optionalKey;
    if (hostRef !== undefined) fields.hostRef = hostRef;
    return finalizeEvidence(fields);
  }

  return invalidEvidence('UNSUPPORTED_EVENT_TYPE');
}

/**
 * Normalize one evidence event. Never throws for malformed/untrusted input:
 * an unrecognized claim becomes { type:'invalid', verified:false, reasonCode }.
 *
 * Canonical evidence fields: v,type,authority,verified,materialId,textSha256,
 * optional scope, deliveryKey, hostRef (JSON), reasonCode, digest.
 *
 * Required facts for advancing events (all also require materialId and a
 * lowercase sha256 textSha256, except operator control events):
 *  - host.ack:               authority 'official-host', persisted === true
 *  - host.request.observed:  authority 'official-host', observedInRequest === true
 *  - host.rejected:          authority 'official-host', explicit notAppended:true
 *                            (or definitelyNotAppended, appended:false / persisted:false)
 *  - host.not_appended:      authority 'official-host'; definite unless contradicted
 *  - host.uncertain:         authority 'official-host'|'adapter-transport'
 *  - attempt.timeout / attempt.exception / ack.lost:
 *                            authority 'adapter-transport' (or omitted)
 *  - operator.explicit_retry / operator.reserve:
 *                            authority 'operator-control' (or omitted), identity optional
 * Alias spellings ('reserve', 'host.accepted', 'host.not_present', ...) are
 * canonicalized to the names in DELIVERY_EVENT_TYPES.
 *
 * A rejection/negative claim that does not prove non-append (or that says an
 * append is still in flight / may have happened) normalizes to host.uncertain,
 * never host.rejected/host.not_appended. Contradictory host facts fail closed
 * the same way: a positive ack/observation combined with a denial, in-flight
 * marker, or unreadable secondary host flag becomes host.uncertain (official
 * authority retained), so it can only move prepared/delivered to unknown and
 * never proves delivered/adopted/failed. Untrusted sources/hook returns/model
 * claims become type 'invalid'.
 */
export function normalizeDeliveryEvent(raw) {
  try {
    return normalizeInner(raw);
  } catch {
    return invalidEvidence('MALFORMED_EVENT');
  }
}

function rejection(state, reason, extra = {}) {
  return { allowed: false, nextState: state, reason, appendAttempt: false, ...extra };
}

function allowedTransition(from, to, reason, appendAttempt, stateChanged = true) {
  const out = { allowed: true, nextState: to, reason, appendAttempt, stateChanged };
  if (from !== to) out.previousState = from;
  return out;
}

function pickDefined(...values) {
  for (const value of values) if (value !== undefined && value !== null) return value;
  return undefined;
}

function decodeContext(context) {
  if (context === undefined || context === null) return { ok: true, ctx: {} };
  if (!isPlainObject(context)) return { ok: false };
  try {
    const ctx = context;
    const expected = isPlainObject(ctx.expected) ? ctx.expected : {};
    const record = isPlainObject(ctx.record) ? ctx.record : {};
    const expectedMaterial = isPlainObject(ctx.expectedMaterial) ? ctx.expectedMaterial : {};
    const expectedMaterialId = pickDefined(ctx.expectedMaterialId, expected.materialId, ctx.materialId, record.materialId, expectedMaterial.materialId);
    const expectedTextSha256 = pickDefined(ctx.expectedTextSha256, expected.textSha256, ctx.textSha256, record.textSha256, expectedMaterial.textSha256);
    const expectedScopeRaw = pickDefined(ctx.expectedScope, expected.scope, ctx.scope, record.scope);
    const expectedDeliveryKey = pickDefined(ctx.expectedDeliveryKey, expected.deliveryKey, ctx.deliveryKey, record.deliveryKey);
    const explicitRetry = ctx.explicitRetry;
    const inFlight = pickDefined(ctx.inFlight, ctx.hasInFlight, expected.inFlight, record.inFlight);
    if (expectedMaterialId !== undefined && (typeof expectedMaterialId !== 'string' || expectedMaterialId.trim().length === 0)) return { ok: false };
    if (expectedTextSha256 !== undefined && !validTextSha256(expectedTextSha256)) return { ok: false };
    let expectedScope;
    if (expectedScopeRaw !== undefined && expectedScopeRaw !== null) {
      try { expectedScope = canonicalDeliveryScope(expectedScopeRaw); } catch { return { ok: false }; }
    }
    if (expectedDeliveryKey !== undefined && !isOptionalDeliveryKeyValid(expectedDeliveryKey)) return { ok: false };
    if (explicitRetry !== undefined && explicitRetry !== null && typeof explicitRetry !== 'boolean') return { ok: false };
    if (inFlight !== undefined && inFlight !== null && typeof inFlight !== 'boolean') return { ok: false };
    return {
      ok: true,
      ctx: {
        expectedMaterialId: expectedMaterialId === undefined ? undefined : expectedMaterialId.trim(),
        expectedTextSha256,
        expectedScope,
        expectedDeliveryKey,
        explicitRetry: explicitRetry === true,
        inFlight: inFlight === true,
      },
    };
  } catch {
    return { ok: false };
  }
}

function validateEvidenceContext(normalized, ctx) {
  const isControl = normalized.type === 'operator.reserve' || normalized.type === 'operator.explicit_retry';
  if (normalized.materialId !== null) {
    if (ctx.expectedMaterialId !== undefined && normalized.materialId !== ctx.expectedMaterialId) {
      return 'evidence-material-mismatch';
    }
    if (ctx.expectedTextSha256 !== undefined && normalized.textSha256 !== ctx.expectedTextSha256) {
      return 'evidence-text-hash-mismatch';
    }
  } else if (!isControl) {
    // Normalized evidence always has identity; defensive only.
    return 'evidence-material-missing';
  }
  if (normalized.scope !== undefined && ctx.expectedScope !== undefined) {
    if (normalized.scope.sessionId !== ctx.expectedScope.sessionId || normalized.scope.contextEpoch !== ctx.expectedScope.contextEpoch) {
      return 'evidence-scope-mismatch';
    }
  }
  if (normalized.deliveryKey !== undefined && ctx.expectedDeliveryKey !== undefined && normalized.deliveryKey !== ctx.expectedDeliveryKey) {
    return 'evidence-key-mismatch';
  }
  return null;
}

/**
 * Decide a state transition from normalized evidence.
 *
 * currentState: one of DELIVERY_STATES, or null/undefined when no record exists.
 * event: raw or already-normalized evidence (re-normalized deterministically).
 * context (all optional): expectedMaterialId, expectedTextSha256,
 *   expectedScope, expectedDeliveryKey (also accepted as context.expected.* or
 *   context.record.*), explicitRetry:boolean, inFlight:boolean.
 *
 * allowed:false is returned for every illegal/under-evidenced transition and
 * never authorizes a write. appendAttempt:true only for a fresh reservation or
 * an authorized explicit retry after failed; evidence updates never authorize
 * a second host append. unknown + uncertain evidence is rejected as
 * 'already-unknown' (zero side effects, no new attempt); it never becomes
 * delivered/adopted or prepared and never opens a blind retry.
 * No event can move out of adopted. failed can leave only via
 * operator.explicit_retry with context.explicitRetry === true, keeping K.
 *
 * Scope/deliveryKey carried by evidence, when present, must equal the expected
 * values. Omission is allowed because the durable record already binds them.
 */
export function decideDeliveryTransition(currentState, event, context = {}) {
  let state;
  if (currentState === null || currentState === undefined) state = null;
  else if (typeof currentState === 'string' && STATE_SET.has(currentState)) state = currentState;
  else return rejection(currentState === undefined ? null : currentState, 'invalid-current-state');

  let normalized;
  try {
    normalized = normalizeDeliveryEvent(event);
  } catch {
    normalized = invalidEvidence('MALFORMED_EVENT');
  }
  if (normalized.verified !== true) {
    return rejection(state, 'unverified-event', { evidenceReasonCode: normalized.reasonCode });
  }
  const decoded = decodeContext(context);
  if (!decoded.ok) return rejection(state, 'invalid-context');
  const ctx = decoded.ctx;

  const mismatch = validateEvidenceContext(normalized, ctx);
  if (mismatch !== null) return rejection(state, mismatch);

  const type = normalized.type;

  if (state === null) {
    if (type === 'operator.reserve') return allowedTransition(null, 'prepared', 'reserve', true, true);
    return rejection(null, 'delivery-not-prepared', { requiresEvidence: ['operator.reserve'] });
  }

  if (state === 'adopted') {
    return rejection(state, 'adopted-is-terminal');
  }

  if (state === 'failed') {
    if (type === 'operator.explicit_retry') {
      if (ctx.explicitRetry !== true) return rejection(state, 'explicit-retry-not-authorized');
      return allowedTransition(state, 'prepared', 'operator.explicit_retry', true, true);
    }
    return rejection(state, 'failed-requires-explicit-retry', { requiresEvidence: ['operator.explicit_retry'] });
  }

  if (state === 'prepared') {
    if (type === 'host.ack') return allowedTransition(state, 'delivered', 'host.ack', false, true);
    if (NEGATIVE_SET.has(type)) {
      if (ctx.inFlight) return rejection(state, 'negative-evidence-while-in-flight');
      return allowedTransition(state, 'failed', type, false, true);
    }
    if (UNCERTAIN_SET.has(type)) return allowedTransition(state, 'unknown', type, false, true);
    if (type === 'host.request.observed') {
      return rejection(state, 'adoption-requires-delivery-evidence', { requiresEvidence: ['host.ack'] });
    }
    if (type === 'operator.explicit_retry') return rejection(state, 'explicit-retry-only-from-failed');
    if (type === 'operator.reserve') return rejection(state, 'already-prepared');
    return rejection(state, 'invalid-transition');
  }

  if (state === 'delivered') {
    if (type === 'host.request.observed') return allowedTransition(state, 'adopted', 'host.request.observed', false, true);
    if (UNCERTAIN_SET.has(type)) return allowedTransition(state, 'unknown', type, false, true);
    if (type === 'host.ack') return rejection(state, 'already-delivered-duplicate-ack');
    if (NEGATIVE_SET.has(type)) return rejection(state, 'inconsistent-negative-evidence-after-delivery');
    if (type === 'operator.explicit_retry') return rejection(state, 'explicit-retry-only-from-failed');
    if (type === 'operator.reserve') return rejection(state, 'already-delivered');
    return rejection(state, 'invalid-transition');
  }

  if (state === 'unknown') {
    if (type === 'host.ack') return allowedTransition(state, 'delivered', 'host.ack', false, true);
    if (type === 'host.request.observed') return allowedTransition(state, 'adopted', 'host.request.observed', false, true);
    if (NEGATIVE_SET.has(type)) {
      if (ctx.inFlight) return rejection(state, 'negative-evidence-while-in-flight');
      return allowedTransition(state, 'failed', type, false, true);
    }
    if (UNCERTAIN_SET.has(type)) {
      // Repeated uncertainty is not a state change and must not add an attempt or
      // authorize any resend. The store rejects it with zero side effects.
      return rejection(state, 'already-unknown');
    }
    if (type === 'operator.explicit_retry') return rejection(state, 'unknown-must-reconcile-not-retry');
    if (type === 'operator.reserve') return rejection(state, 'already-has-logical-delivery');
    return rejection(state, 'invalid-transition');
  }

  return rejection(state, 'invalid-transition');
}

/**
 * Pure same-revision kind exclusivity gate. existingKinds lists kinds already
 * present for the SAME (sessionId, contextEpoch, revisionId) across any state
 * (or {kind,state?} records). A card revision is either full OR incremental:
 * once any sibling kind exists, requesting the other kind is rejected rather
 * than minting a second delivery and reusing a failed/unknown state to bypass
 * the gate. Same-kind renewal is not decided here (use the state machine).
 * Returns a plain decision object; malformed kinds throw TypeError.
 */
export function checkDeliveryKindExclusivity(kind, existingKinds = []) {
  const requestedKind = normalizeKind(kind);
  if (!Array.isArray(existingKinds)) throw policyTypeError('existingKinds must be an array');
  const seen = new Set();
  for (const item of existingKinds) {
    let existingKind;
    if (typeof item === 'string') {
      existingKind = item;
      if (!KIND_SET.has(existingKind)) throw policyTypeError('existingKinds contains an invalid kind');
    } else if (isPlainObject(item)) {
      existingKind = normalizeKind(item.kind);
      if (item.state !== undefined && item.state !== null) {
        if (typeof item.state !== 'string' || !STATE_SET.has(item.state)) throw policyTypeError('existingKinds contains an invalid state');
      }
    } else {
      throw policyTypeError('existingKinds entries must be kinds or {kind,state?} records');
    }
    if (existingKind !== requestedKind) {
      return Object.freeze({ allowed: false, kind: requestedKind, conflictKind: existingKind, reason: 'kind-exclusive-conflict' });
    }
    seen.add(existingKind);
  }
  return Object.freeze({ allowed: true, kind: requestedKind, conflictKind: null, reason: 'kind-available' });
}

export default {
  DELIVERY_STATES,
  DELIVERY_KINDS,
  DELIVERY_EVENT_TYPES,
  DELIVERY_NEGATIVE_EVENT_TYPES,
  DELIVERY_UNCERTAIN_EVENT_TYPES,
  canonicalDeliveryScope,
  deliveryKey,
  deliveryFingerprint,
  normalizeDeliveryEvent,
  decideDeliveryTransition,
  deliveryEvidenceHash,
  isSuccessState,
  isConsumedState,
  checkDeliveryKindExclusivity,
};
