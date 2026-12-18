import test from 'node:test';
import assert from 'node:assert/strict';
import * as policy from '../continuity/delivery-policy.js';
import defaultPolicy from '../continuity/delivery-policy.js';

const {
  DELIVERY_STATES, DELIVERY_KINDS, DELIVERY_EVENT_TYPES, DELIVERY_NEGATIVE_EVENT_TYPES,
  DELIVERY_UNCERTAIN_EVENT_TYPES, canonicalDeliveryScope, deliveryKey, deliveryFingerprint,
  normalizeDeliveryEvent, decideDeliveryTransition, deliveryEvidenceHash, isSuccessState,
  isConsumedState, checkDeliveryKindExclusivity,
} = policy;

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);
const SESSION = 'session-1';
const OTHER_SESSION = 'session-2';
const FINAL_KEY = 'dk1_' + 'f'.repeat(64);
const OTHER_KEY = 'dk1_' + '0'.repeat(64);
const ID = { materialId: 'mat-1', textSha256: SHA_A };
const SCOPE = { sessionId: SESSION, contextEpoch: 7 };
const OTHER_SCOPE = { sessionId: OTHER_SESSION, contextEpoch: 7 };

const ackRaw = (over = {}) => ({
  type: 'host.ack', authority: 'official-host', persisted: true,
  ...ID, sessionId: SESSION, contextEpoch: 7, ...over,
});
const rejectedRaw = (over = {}) => ({
  type: 'host.rejected', authority: 'official-host', ...ID, notAppended: true, ...over,
});
const notAppendedRaw = (over = {}) => ({
  type: 'host.not_appended', authority: 'official-host', ...ID, ...over,
});
const observedRaw = (over = {}) => ({
  type: 'host.request.observed', authority: 'official-host', observedInRequest: true, ...ID, ...over,
});
const uncertainRaw = (type = 'attempt.timeout', over = {}) => ({
  type, authority: 'adapter-transport', verified: false, ...ID, ...over,
});
const reserveRaw = (over = {}) => ({ type: 'operator.reserve', ...over });
const retryRaw = (over = {}) => ({ type: 'operator.explicit_retry', ...over });

function invalidCode(raw, code) {
  const n = normalizeDeliveryEvent(raw);
  assert.equal(n.type, 'invalid');
  assert.equal(n.authority, 'untrusted');
  assert.equal(n.verified, false);
  assert.equal(n.materialId, null);
  assert.equal(n.textSha256, null);
  assert.equal(n.reasonCode, code);
  assert.equal(n.digest, deliveryEvidenceHash(n));
  assert.ok(Object.isFrozen(n));
  return n;
}

function reject(result, state, reason, extra = {}) {
  assert.equal(result.allowed, false);
  assert.equal(result.appendAttempt, false);
  assert.equal(result.nextState, state);
  if (reason !== undefined) assert.equal(result.reason, reason);
  for (const [k, v] of Object.entries(extra)) assert.deepEqual(result[k], v);
  assert.equal(result.previousState, undefined);
  assert.equal(result.stateChanged, undefined);
}

function allow(result, from, to, reason, appendAttempt, extra = {}) {
  assert.equal(result.allowed, true);
  assert.equal(result.nextState, to);
  assert.equal(result.reason, reason);
  assert.equal(result.appendAttempt, appendAttempt);
  assert.equal(result.stateChanged, true);
  assert.equal(result.previousState, from);
  for (const [k, v] of Object.entries(extra)) assert.deepEqual(result[k], v);
}

test('exports and vocabulary are the frozen M2 delivery policy surface', () => {
  assert.deepEqual(DELIVERY_STATES, ['prepared', 'delivered', 'adopted', 'unknown', 'failed']);
  assert.deepEqual(DELIVERY_KINDS, ['full', 'incremental']);
  assert.deepEqual(DELIVERY_NEGATIVE_EVENT_TYPES, ['host.rejected', 'host.not_appended']);
  assert.deepEqual(DELIVERY_UNCERTAIN_EVENT_TYPES, ['host.uncertain', 'attempt.timeout', 'attempt.exception', 'ack.lost']);
  assert.deepEqual(DELIVERY_EVENT_TYPES, [
    'operator.reserve', 'operator.explicit_retry', 'host.ack', 'host.request.observed',
    'host.rejected', 'host.not_appended', 'host.uncertain', 'attempt.timeout',
    'attempt.exception', 'ack.lost',
  ]);
  for (const list of [DELIVERY_STATES, DELIVERY_KINDS, DELIVERY_EVENT_TYPES, DELIVERY_NEGATIVE_EVENT_TYPES, DELIVERY_UNCERTAIN_EVENT_TYPES]) {
    assert.ok(Object.isFrozen(list));
  }
  assert.throws(() => { DELIVERY_STATES.push('sent'); }, TypeError);
  assert.equal(defaultPolicy.normalizeDeliveryEvent, normalizeDeliveryEvent);
  assert.equal(defaultPolicy.decideDeliveryTransition, decideDeliveryTransition);
  for (const name of ['canonicalDeliveryScope', 'deliveryKey', 'deliveryFingerprint', 'deliveryEvidenceHash', 'isSuccessState', 'isConsumedState', 'checkDeliveryKindExclusivity']) {
    assert.equal(defaultPolicy[name], policy[name]);
  }
  assert.equal(typeof policy.default, 'object');
});

test('canonical scope trims ids, keeps numeric epoch 0 distinct from string 0, and rejects invalid scope', () => {
  const s = canonicalDeliveryScope({ sessionId: '  s-1  ', contextEpoch: 7, ignored: true });
  assert.deepEqual(s, { sessionId: 's-1', contextEpoch: 7 });
  assert.ok(Object.isFrozen(s));
  const zero = canonicalDeliveryScope({ sessionId: 's', contextEpoch: -0 });
  assert.ok(Object.is(zero.contextEpoch, 0));
  assert.notDeepEqual(canonicalDeliveryScope({ sessionId: 's', contextEpoch: 0 }), canonicalDeliveryScope({ sessionId: 's', contextEpoch: '0' }));
  assert.deepEqual(canonicalDeliveryScope({ sessionId: 's', contextEpoch: 'epoch-7:a_b.c' }), { sessionId: 's', contextEpoch: 'epoch-7:a_b.c' });
  assert.equal(canonicalDeliveryScope({ sessionId: 's', contextEpoch: 'a'.repeat(128) }).contextEpoch.length, 128);
  const badInputs = [
    undefined, null, [], 'scope', 7, {}, { sessionId: '', contextEpoch: 1 }, { sessionId: '   ', contextEpoch: 1 },
    { sessionId: 7, contextEpoch: 1 }, { sessionId: 's' }, { sessionId: 's', contextEpoch: null },
    { sessionId: 's', contextEpoch: -1 }, { sessionId: 's', contextEpoch: 1.5 }, { sessionId: 's', contextEpoch: NaN },
    { sessionId: 's', contextEpoch: Infinity }, { sessionId: 's', contextEpoch: Number.MAX_SAFE_INTEGER + 1 },
    { sessionId: 's', contextEpoch: '' }, { sessionId: 's', contextEpoch: ' 7' }, { sessionId: 's', contextEpoch: '-7' },
    { sessionId: 's', contextEpoch: 'bad space' }, { sessionId: 's', contextEpoch: 'a'.repeat(129) },
    { sessionId: 's', contextEpoch: true }, { sessionId: 's', contextEpoch: 7n }, { sessionId: 's', contextEpoch: {} },
  ];
  for (const input of badInputs) assert.throws(() => canonicalDeliveryScope(input), TypeError);
});

test('delivery key K depends only on scope, revision id and kind and is stable over retries and runtime metadata', () => {
  const base = { sessionId: SESSION, contextEpoch: 7, revisionId: 'rev-1', kind: 'full' };
  const k = deliveryKey(base);
  assert.match(k, /^dk1_[0-9a-f]{64}$/);
  assert.equal(deliveryKey({ ...base }), k);
  assert.equal(deliveryKey({ ...base, revisionId: '  rev-1  ', sessionId: ' session-1 ' }), k);
  for (const runtime of [
    { turnKey: 'turn-2' }, { requestId: 'req-99' }, { time: '2026-12-19T01:00:00Z' }, { now: 123456 },
    { attempt: 3 }, { retry: true }, { materialId: 'another-material' }, { textSha256: SHA_B },
    { renderedText: 're-rendered bytes' }, { localSent: true }, { hostRef: { id: 'whatever' } },
  ]) assert.equal(deliveryKey({ ...base, ...runtime }), k);
  assert.equal(deliveryKey({ ...base, turnKey: 'turn-2', attempt: 99 }), deliveryKey({ ...base, turnKey: 'turn-3', attempt: 0 }));
  const variants = [
    { sessionId: OTHER_SESSION }, { contextEpoch: 8 }, { contextEpoch: '7' },
    { revisionId: 'rev-2' }, { kind: 'incremental' },
  ];
  const seen = new Set([k]);
  for (const change of variants) {
    const other = deliveryKey({ ...base, ...change });
    assert.match(other, /^dk1_[0-9a-f]{64}$/);
    assert.notEqual(other, k);
    assert.ok(!seen.has(other));
    seen.add(other);
  }
  assert.notEqual(deliveryKey({ ...base, kind: 'full' }), deliveryKey({ ...base, kind: 'incremental' }));
  for (const bad of [
    undefined, null, [], 'key', {}, { ...base, sessionId: '' }, { ...base, contextEpoch: -1 },
    { ...base, revisionId: '' }, { ...base, revisionId: '   ' }, { ...base, revisionId: 7 },
    { ...base, kind: 'FULL' }, { ...base, kind: 'incremental ' }, { ...base, kind: undefined },
  ]) assert.throws(() => deliveryKey(bad), TypeError);
});

test('delivery fingerprint hashes all eight material inputs and ignores non-material runtime metadata', () => {
  const base = {
    sessionId: SESSION, contextEpoch: 7, revisionId: 'rev-1', revisionHash: 'revhash-1',
    kind: 'full', materialId: 'mat-1', textSha256: SHA_A, schemaVersion: 2,
  };
  const fp = deliveryFingerprint(base);
  assert.match(fp, /^[0-9a-f]{64}$/);
  assert.equal(deliveryFingerprint({ ...base }), fp);
  assert.equal(deliveryFingerprint({ ...base, sessionId: ' session-1 ', materialId: ' mat-1 ' }), fp);
  for (const runtime of [
    { turnKey: 'turn-9' }, { requestId: 'request-9' }, { now: 999999 }, { retry: 5 }, { attempt: 5 },
    { localSent: true }, { renderedText: 'something else' }, { hostRef: { id: 'x' } },
  ]) assert.equal(deliveryFingerprint({ ...base, ...runtime }), fp);
  const changes = {
    sessionId: OTHER_SESSION, contextEpoch: 8, revisionId: 'rev-2', revisionHash: 'revhash-2',
    kind: 'incremental', materialId: 'mat-2', textSha256: SHA_B, schemaVersion: 3,
  };
  assert.deepEqual(Object.keys(changes).sort(), Object.keys(base).sort());
  const seen = new Set([fp]);
  for (const [field, value] of Object.entries(changes)) {
    const other = deliveryFingerprint({ ...base, [field]: value });
    assert.match(other, /^[0-9a-f]{64}$/);
    assert.notEqual(other, fp, 'changing ' + field + ' must change the fingerprint');
    assert.ok(!seen.has(other));
    seen.add(other);
  }
  assert.notEqual(deliveryFingerprint({ ...base, contextEpoch: '7' }), fp);
  for (const bad of [
    undefined, null, [], 'fingerprint', {}, { ...base, schemaVersion: 2, sessionId: '' },
    { ...base, contextEpoch: -1 }, { ...base, revisionId: ' ' }, { ...base, revisionHash: '' },
    { ...base, revisionHash: ' revhash' }, { ...base, revisionHash: 7 }, { ...base, kind: 'other' },
    { ...base, materialId: '' }, { ...base, materialId: '   ' }, { ...base, textSha256: 'A'.repeat(64) },
    { ...base, textSha256: 'a'.repeat(63) }, { ...base, textSha256: 'g'.repeat(64) },
    { ...base, schemaVersion: 0 }, { ...base, schemaVersion: -1 }, { ...base, schemaVersion: 1.5 },
    { ...base, schemaVersion: '2' }, { ...base, schemaVersion: undefined },
  ]) assert.throws(() => deliveryFingerprint(bad), TypeError);
});

test('transport acceptance is distinguished from consumption and only five states are recognized', () => {
  assert.equal(isSuccessState('delivered'), true);
  assert.equal(isSuccessState('adopted'), true);
  for (const s of ['prepared', 'unknown', 'failed', '', null, undefined, 'sent']) assert.equal(isSuccessState(s), false);
  assert.equal(isConsumedState('adopted'), true);
  for (const s of ['prepared', 'delivered', 'unknown', 'failed', '', null, undefined, 'consumed']) assert.equal(isConsumedState(s), false);
});

test('S1: only an operator reservation opens prepared; hook/local/model claims never advance or authorize append', () => {
  const r = normalizeDeliveryEvent(reserveRaw());
  assert.equal(r.type, 'operator.reserve');
  assert.equal(r.authority, 'operator-control');
  assert.equal(r.verified, true);
  assert.equal(r.materialId, null);
  assert.equal(r.textSha256, null);
  assert.equal(r.reasonCode, 'RESERVE');
  assert.equal(r.scope, undefined);
  allow(decideDeliveryTransition(null, r), null, 'prepared', 'reserve', true);
  allow(decideDeliveryTransition(null, reserveRaw({ authority: 'operator' })), null, 'prepared', 'reserve', true);
  allow(decideDeliveryTransition(undefined, reserveRaw({ reasonCode: '  FIRST_WINDOW  ' })), null, 'prepared', 'reserve', true);
  for (const alias of ['reserve', 'delivery.reserve', 'operator.reserve']) {
    assert.equal(normalizeDeliveryEvent({ type: alias }).type, 'operator.reserve');
    allow(decideDeliveryTransition(null, { type: alias }), null, 'prepared', 'reserve', true);
  }
  const withId = normalizeDeliveryEvent(reserveRaw({ ...ID, sessionId: SESSION, contextEpoch: 7, deliveryKey: FINAL_KEY }));
  assert.equal(withId.materialId, 'mat-1');
  assert.equal(withId.textSha256, SHA_A);
  assert.deepEqual(withId.scope, SCOPE);
  assert.equal(withId.deliveryKey, FINAL_KEY);
  allow(decideDeliveryTransition(null, withId), null, 'prepared', 'reserve', true);

  const untrustedClaims = [
    { type: 'hook.return', authority: 'hook', persisted: true, ...ID },
    { type: 'local.sent', authority: 'local', ...ID },
    { type: 'model.claimed', authority: 'model', textSha256: SHA_A },
    { type: 'model.says.done', authority: 'assistant', verified: true, ...ID },
  ];
  for (const raw of untrustedClaims) {
    assert.equal(normalizeDeliveryEvent(raw).reasonCode, 'UNSUPPORTED_EVENT_TYPE');
    for (const state of [null, ...DELIVERY_STATES]) {
      const d = decideDeliveryTransition(state, raw);
      reject(d, state, 'unverified-event', { evidenceReasonCode: 'UNSUPPORTED_EVENT_TYPE' });
    }
  }
  invalidCode(reserveRaw({ verified: false }), 'VERIFICATION_DENIED');
  invalidCode(reserveRaw({ authority: 'hook' }), 'AUTHORITY_NOT_ALLOWED');
  invalidCode(ackRaw({ authority: 'hook' }), 'UNTRUSTED_AUTHORITY');
  invalidCode(ackRaw({ authority: 'model' }), 'UNTRUSTED_AUTHORITY');
  invalidCode(ackRaw({ authority: 'assistant' }), 'UNTRUSTED_AUTHORITY');
  invalidCode(ackRaw({ authority: undefined }), 'UNTRUSTED_AUTHORITY');
  invalidCode(ackRaw({ persisted: undefined }), 'PERSISTENCE_NOT_CONFIRMED');
  invalidCode(ackRaw({ persisted: 'true' }), 'PERSISTENCE_NOT_CONFIRMED');
  invalidCode(ackRaw({ persisted: 1 }), 'PERSISTENCE_NOT_CONFIRMED');
  invalidCode(ackRaw({ persisted: false }), 'PERSISTENCE_NOT_CONFIRMED');
  for (const over of [{ accepted: false }, { appended: false }]) {
    const conflictingAck = normalizeDeliveryEvent(ackRaw(over));
    assert.equal(conflictingAck.type, 'host.uncertain');
    assert.equal(conflictingAck.authority, 'official-host');
    assert.equal(conflictingAck.verified, true);
    assert.equal(conflictingAck.reasonCode, 'ACK_CONTRADICTS_PERSISTENCE');
  }
  invalidCode(ackRaw({ verified: false }), 'VERIFICATION_DENIED');
  invalidCode(ackRaw({ verified: 'yes' }), 'INVALID_VERIFIED_FLAG');
  const notSent = normalizeDeliveryEvent({ type: 'local.sent', ...ID });
  assert.equal(notSent.type, 'invalid');
  assert.equal(notSent.verified, false);
});

test('S1 the complete allowed-edge matrix is exhaustive for valid evidence and every rejection is side-effect free', () => {
  const events = {
    reserve: normalizeDeliveryEvent(reserveRaw()),
    retry: normalizeDeliveryEvent(retryRaw()),
    ack: normalizeDeliveryEvent(ackRaw()),
    observed: normalizeDeliveryEvent(observedRaw()),
    rejected: normalizeDeliveryEvent(rejectedRaw()),
    not_appended: normalizeDeliveryEvent(notAppendedRaw()),
    host_uncertain: normalizeDeliveryEvent({ type: 'host.uncertain', authority: 'official-host', ...ID }),
    timeout: normalizeDeliveryEvent(uncertainRaw('attempt.timeout')),
    exception: normalizeDeliveryEvent({ type: 'attempt.exception', authority: 'adapter-transport', verified: false, ...ID }),
    lost: normalizeDeliveryEvent({ type: 'ack.lost', authority: 'adapter-transport', verified: false, ...ID }),
  };
  for (const [name, ev] of Object.entries(events)) {
    assert.equal(ev.verified, true, name + ' complete evidence is normalized');
    assert.notEqual(ev.type, 'invalid', name);
  }
  const expected = new Set([
    'null|operator.reserve',
    'prepared|host.ack', 'prepared|host.rejected', 'prepared|host.not_appended', 'prepared|host.uncertain',
    'prepared|attempt.timeout', 'prepared|attempt.exception', 'prepared|ack.lost',
    'delivered|host.request.observed', 'delivered|host.uncertain', 'delivered|attempt.timeout',
    'delivered|attempt.exception', 'delivered|ack.lost',
    'unknown|host.ack', 'unknown|host.request.observed', 'unknown|host.rejected', 'unknown|host.not_appended',
    'failed|operator.explicit_retry',
  ]);
  assert.equal(expected.size, 18);
  const context = {
    explicitRetry: true, expectedMaterialId: 'mat-1', expectedTextSha256: SHA_A,
    expectedScope: SCOPE, expectedDeliveryKey: FINAL_KEY,
  };
  const destinations = {
    'null|operator.reserve': 'prepared', 'prepared|host.ack': 'delivered', 'prepared|host.rejected': 'failed',
    'prepared|host.not_appended': 'failed', 'prepared|host.uncertain': 'unknown', 'prepared|attempt.timeout': 'unknown',
    'prepared|attempt.exception': 'unknown', 'prepared|ack.lost': 'unknown',
    'delivered|host.request.observed': 'adopted', 'delivered|host.uncertain': 'unknown', 'delivered|attempt.timeout': 'unknown',
    'delivered|attempt.exception': 'unknown', 'delivered|ack.lost': 'unknown',
    'unknown|host.ack': 'delivered', 'unknown|host.request.observed': 'adopted', 'unknown|host.rejected': 'failed',
    'unknown|host.not_appended': 'failed', 'failed|operator.explicit_retry': 'prepared',
  };
  assert.deepEqual(Object.keys(destinations).sort(), [...expected].sort());
  const seen = new Set();
  for (const state of [null, ...DELIVERY_STATES]) {
    for (const [name, ev] of Object.entries(events)) {
      const edge = String(state) + '|' + ev.type;
      const d = decideDeliveryTransition(state, ev, context);
      if (expected.has(edge)) {
        seen.add(edge);
        const appends = ev.type === 'operator.reserve' || ev.type === 'operator.explicit_retry';
        allow(d, state, destinations[edge], ev.type === 'operator.reserve' ? 'reserve' : ev.type, appends);
      } else {
        reject(d, state);
      }
      assert.equal(typeof d.allowed, 'boolean', name);
    }
  }
  assert.deepEqual([...seen].sort(), [...expected].sort());
});

test('S1 positive evidence: official persisted ack -> delivered, observed in request -> adopted, adopted is terminal', () => {
  const n = normalizeDeliveryEvent(ackRaw({ hostRef: { official: { seq: 12 } } }));
  assert.equal(n.type, 'host.ack');
  assert.equal(n.verified, true);
  assert.equal(n.authority, 'official-host');
  assert.equal(n.materialId, 'mat-1');
  assert.equal(n.textSha256, SHA_A);
  assert.deepEqual(n.scope, SCOPE);
  assert.deepEqual(n.hostRef, { official: { seq: 12 } });
  assert.ok(Object.isFrozen(n) && Object.isFrozen(n.scope) && Object.isFrozen(n.hostRef) && Object.isFrozen(n.hostRef.official));
  assert.equal(n.reasonCode, undefined);
  assert.equal(n.digest, deliveryEvidenceHash(n));
  allow(decideDeliveryTransition('prepared', ackRaw(), { expectedMaterialId: 'mat-1', expectedTextSha256: SHA_A }), 'prepared', 'delivered', 'host.ack', false);
  allow(decideDeliveryTransition('unknown', n, { expectedMaterialId: 'mat-1', expectedTextSha256: SHA_A }), 'unknown', 'delivered', 'host.ack', false);
  assert.equal(normalizeDeliveryEvent(ackRaw({ type: 'host.accepted' })).type, 'host.ack');
  allow(decideDeliveryTransition('prepared', ackRaw({ type: 'host.accepted' })), 'prepared', 'delivered', 'host.ack', false);
  allow(decideDeliveryTransition('prepared', ackRaw({ reasonCode: '  HOST_CONFIRMED  ' })), 'prepared', 'delivered', 'host.ack', false);

  for (const state of [null, 'delivered', 'failed', 'adopted']) {
    const d = decideDeliveryTransition(state, ackRaw());
    assert.equal(d.allowed, false);
    assert.equal(d.appendAttempt, false);
    assert.equal(d.nextState, state);
  }
  reject(decideDeliveryTransition('delivered', ackRaw()), 'delivered', 'already-delivered-duplicate-ack');
  reject(decideDeliveryTransition('failed', ackRaw()), 'failed', 'failed-requires-explicit-retry', { requiresEvidence: ['operator.explicit_retry'] });
  reject(decideDeliveryTransition(null, ackRaw()), null, 'delivery-not-prepared', { requiresEvidence: ['operator.reserve'] });

  const observed = normalizeDeliveryEvent(observedRaw());
  assert.equal(observed.type, 'host.request.observed');
  assert.equal(observed.verified, true);
  allow(decideDeliveryTransition('delivered', observedRaw()), 'delivered', 'adopted', 'host.request.observed', false);
  allow(decideDeliveryTransition('unknown', observed), 'unknown', 'adopted', 'host.request.observed', false);
  reject(decideDeliveryTransition('prepared', observedRaw()), 'prepared', 'adoption-requires-delivery-evidence', { requiresEvidence: ['host.ack'] });
  reject(decideDeliveryTransition('delivered', observedRaw({ observedInRequest: false })), 'delivered', 'unverified-event', { evidenceReasonCode: 'REQUEST_OBSERVATION_NOT_CONFIRMED' });
  invalidCode(observedRaw({ observedInRequest: undefined }), 'REQUEST_OBSERVATION_NOT_CONFIRMED');
  invalidCode(observedRaw({ observedInRequest: 'true' }), 'REQUEST_OBSERVATION_NOT_CONFIRMED');
  invalidCode(observedRaw({ authority: 'model' }), 'UNTRUSTED_AUTHORITY');
  invalidCode(observedRaw({ authority: 'adapter-transport' }), 'UNTRUSTED_AUTHORITY');
  invalidCode(observedRaw({ verified: false }), 'VERIFICATION_DENIED');
  reject(decideDeliveryTransition('adopted', observed), 'adopted', 'adopted-is-terminal');
  reject(decideDeliveryTransition('prepared', observed), 'prepared', 'adoption-requires-delivery-evidence');
  // observedInRequest says the current request contains the card; it does not prove transport delivery.
  reject(decideDeliveryTransition(null, observedRaw()), null, 'delivery-not-prepared');

  for (const state of [null, ...DELIVERY_STATES]) {
    for (const raw of [reserveRaw(), retryRaw(), ackRaw(), observedRaw(), rejectedRaw(), notAppendedRaw(), uncertainRaw(), { type: 'host.uncertain', authority: 'official-host', ...ID }]) {
      const d = decideDeliveryTransition('adopted', raw, { explicitRetry: true });
      if (d.nextState !== 'adopted' || d.reason !== 'unverified-event') reject(d, 'adopted', 'adopted-is-terminal');
    }
  }
});

test('S2: uncertainty from prepared or delivered becomes unknown; unknown never blind-retries or records repeat attempts', () => {
  const variants = [
    uncertainRaw('attempt.timeout'), uncertainRaw('attempt.exception'), uncertainRaw('ack.lost'),
    { type: 'host.uncertain', authority: 'official-host', ...ID },
    { type: 'host.uncertain', authority: 'adapter-transport', ...ID },
    { type: 'host.uncertain', ...ID },
    { type: 'host.uncertain', authority: 'official-host', verified: false, ...ID },
    { type: 'attempt.timeout', authority: 'adapter-transport', verified: false, ...ID, reasonCode: 'TIMED_OUT', hostRef: { attempt: 3 } },
  ];
  for (const raw of variants) {
    const n = normalizeDeliveryEvent(raw);
    assert.ok(['host.uncertain', 'attempt.timeout', 'attempt.exception', 'ack.lost'].includes(n.type));
    assert.equal(n.verified, true);
    assert.equal(n.digest, deliveryEvidenceHash(n));
    const expectedReason = n.type === 'host.uncertain' ? 'HOST_UNCERTAIN' : n.type === 'attempt.timeout' ? 'ATTEMPT_TIMEOUT' : n.type === 'attempt.exception' ? 'ATTEMPT_EXCEPTION' : 'ACK_LOST';
    assert.equal(n.reasonCode, raw.reasonCode === undefined ? expectedReason : raw.reasonCode);
    for (const from of ['prepared', 'delivered']) {
      allow(decideDeliveryTransition(from, raw), from, 'unknown', n.type, false);
      allow(decideDeliveryTransition(from, n), from, 'unknown', n.type, false);
    }
  }
  invalidCode(uncertainRaw('attempt.timeout', { authority: 'official-host' }), 'AUTHORITY_NOT_ALLOWED');
  invalidCode(uncertainRaw('attempt.timeout', { authority: 'model' }), 'AUTHORITY_NOT_ALLOWED');
  invalidCode(uncertainRaw('attempt.exception', { authority: 'hook' }), 'AUTHORITY_NOT_ALLOWED');
  invalidCode(uncertainRaw('ack.lost', { authority: 'operator-control' }), 'AUTHORITY_NOT_ALLOWED');
  invalidCode({ type: 'host.uncertain', authority: 'model', ...ID }, 'AUTHORITY_NOT_ALLOWED');
  invalidCode({ type: 'host.uncertain', authority: 'hook', ...ID }, 'AUTHORITY_NOT_ALLOWED');
  invalidCode(uncertainRaw('attempt.timeout', { reasonCode: '   ' }), 'INVALID_REASON_CODE');
  invalidCode(uncertainRaw('attempt.timeout', { reasonCode: 'BAD\nCODE' }), 'INVALID_REASON_CODE');

  assert.equal(normalizeDeliveryEvent({ type: 'transport.uncertain', ...ID }).type, 'host.uncertain');
  assert.equal(normalizeDeliveryEvent({ type: 'host.presence.unconfirmed', ...ID }).type, 'host.uncertain');
  for (const alias of ['transport.uncertain', 'host.presence.unconfirmed']) {
    allow(decideDeliveryTransition('prepared', { type: alias, ...ID }), 'prepared', 'unknown', 'host.uncertain', false);
  }

  const unknownEvents = [
    uncertainRaw('attempt.timeout'), uncertainRaw('attempt.exception'), uncertainRaw('ack.lost'),
    { type: 'host.uncertain', authority: 'official-host', ...ID },
    { type: 'host.uncertain', authority: 'adapter-transport', ...ID },
    { type: 'host.uncertain', authority: 'official-host', verified: false, ...ID },
    { type: 'transport.uncertain', ...ID },
  ];
  for (const raw of unknownEvents) {
    reject(decideDeliveryTransition('unknown', raw), 'unknown', 'already-unknown');
    reject(decideDeliveryTransition('unknown', normalizeDeliveryEvent(raw)), 'unknown', 'already-unknown');
  }
  reject(decideDeliveryTransition('unknown', retryRaw(), { explicitRetry: true }), 'unknown', 'unknown-must-reconcile-not-retry');
  reject(decideDeliveryTransition('unknown', reserveRaw()), 'unknown', 'already-has-logical-delivery');
  reject(decideDeliveryTransition('prepared', retryRaw(), { explicitRetry: true }), 'prepared', 'explicit-retry-only-from-failed');
  reject(decideDeliveryTransition('delivered', retryRaw(), { explicitRetry: true }), 'delivered', 'explicit-retry-only-from-failed');
  reject(decideDeliveryTransition('prepared', reserveRaw()), 'prepared', 'already-prepared');
  reject(decideDeliveryTransition('delivered', reserveRaw()), 'delivered', 'already-delivered');
});

test('S3 negative evidence reaches failed only with definite non-append proof; otherwise it normalizes to uncertainty', () => {
  for (const proof of [{ notAppended: true }, { definitelyNotAppended: true }, { appended: false }, { persisted: false }]) {
    const n = normalizeDeliveryEvent(rejectedRaw(proof));
    assert.equal(n.type, 'host.rejected');
    assert.equal(n.verified, true);
    assert.equal(n.authority, 'official-host');
    assert.equal(n.reasonCode, 'HOST_REJECTED');
    assert.equal(n.digest, deliveryEvidenceHash(n));
    allow(decideDeliveryTransition('prepared', rejectedRaw(proof)), 'prepared', 'failed', 'host.rejected', false);
    allow(decideDeliveryTransition('unknown', n), 'unknown', 'failed', 'host.rejected', false);
  }
  const notAppended = normalizeDeliveryEvent(notAppendedRaw());
  assert.equal(notAppended.type, 'host.not_appended');
  assert.equal(notAppended.reasonCode, 'HOST_NOT_APPENDED');
  allow(decideDeliveryTransition('prepared', notAppendedRaw()), 'prepared', 'failed', 'host.not_appended', false);
  allow(decideDeliveryTransition('unknown', notAppended), 'unknown', 'failed', 'host.not_appended', false);
  for (const alias of ['host.not_present', 'host.absent']) {
    const n = normalizeDeliveryEvent({ type: alias, authority: 'official-host', ...ID });
    assert.equal(n.type, 'host.not_appended');
    assert.equal(n.verified, true);
    allow(decideDeliveryTransition('prepared', n), 'prepared', 'failed', 'host.not_appended', false);
    allow(decideDeliveryTransition('unknown', n), 'unknown', 'failed', 'host.not_appended', false);
  }
  invalidCode(rejectedRaw({ authority: 'model' }), 'UNTRUSTED_AUTHORITY');
  invalidCode(rejectedRaw({ authority: 'adapter-transport' }), 'UNTRUSTED_AUTHORITY');
  invalidCode(notAppendedRaw({ authority: undefined }), 'UNTRUSTED_AUTHORITY');
  invalidCode(rejectedRaw({ verified: false }), 'VERIFICATION_DENIED');
  invalidCode(notAppendedRaw({ verified: false }), 'VERIFICATION_DENIED');

  const uncertainCases = [
    [rejectedRaw({ notAppended: undefined }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ appended: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ persisted: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ accepted: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: true, appended: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: true, inFlight: true }), 'IN_FLIGHT_NOT_EXCLUDED'],
    [rejectedRaw({ appended: false, inFlight: true }), 'IN_FLIGHT_NOT_EXCLUDED'],
    [rejectedRaw({ appended: false, noInFlight: false }), 'IN_FLIGHT_NOT_EXCLUDED'],
    [notAppendedRaw({ appended: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ persisted: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ inFlight: true }), 'IN_FLIGHT_NOT_EXCLUDED'],
    [notAppendedRaw({ notAppended: true, noInFlight: false }), 'IN_FLIGHT_NOT_EXCLUDED'],
  ];
  for (const [raw, reason] of uncertainCases) {
    const n = normalizeDeliveryEvent(raw);
    assert.equal(n.type, 'host.uncertain', JSON.stringify(raw));
    assert.equal(n.authority, 'official-host');
    assert.equal(n.verified, true);
    assert.equal(n.reasonCode, reason);
    assert.equal(n.digest, deliveryEvidenceHash(n));
    allow(decideDeliveryTransition('prepared', raw), 'prepared', 'unknown', 'host.uncertain', false);
    reject(decideDeliveryTransition('unknown', raw), 'unknown', 'already-unknown');
    reject(decideDeliveryTransition('unknown', n), 'unknown', 'already-unknown');
  }
});

test('S3 definite rejection/absence normalizes to failed-safe uncertainty and the in-flight gate rejects negative evidence', () => {
  for (const raw of [
    rejectedRaw({ notAppended: undefined }), rejectedRaw({ appended: true }), rejectedRaw({ inFlight: true }),
    notAppendedRaw({ notAppended: false }), notAppendedRaw({ persisted: true }), notAppendedRaw({ inFlight: true }),
  ]) {
    const d = decideDeliveryTransition('prepared', raw);
    assert.equal(d.allowed, true);
    assert.equal(d.nextState, 'unknown');
    assert.notEqual(d.nextState, 'failed');
    assert.equal(d.appendAttempt, false);
  }
  for (const raw of [rejectedRaw(), rejectedRaw({ definitelyNotAppended: true }), rejectedRaw({ appended: false }), notAppendedRaw()]) {
    reject(decideDeliveryTransition('prepared', raw, { inFlight: true }), 'prepared', 'negative-evidence-while-in-flight');
    reject(decideDeliveryTransition('prepared', raw, { expected: { inFlight: true } }), 'prepared', 'negative-evidence-while-in-flight');
    reject(decideDeliveryTransition('unknown', raw, { hasInFlight: true }), 'unknown', 'negative-evidence-while-in-flight');
    reject(decideDeliveryTransition('unknown', raw, { inFlight: 'true' }), 'unknown', 'invalid-context');
    allow(decideDeliveryTransition('prepared', raw, { inFlight: false }), 'prepared', 'failed', raw.type, false);
  }
  reject(decideDeliveryTransition('delivered', rejectedRaw()), 'delivered', 'inconsistent-negative-evidence-after-delivery');
  reject(decideDeliveryTransition('delivered', notAppendedRaw()), 'delivered', 'inconsistent-negative-evidence-after-delivery');
  reject(decideDeliveryTransition('prepared', rejectedRaw({ inFlight: false, reasonCode: 'X' }), { inFlight: true }), 'prepared', 'negative-evidence-while-in-flight');
  const custom = normalizeDeliveryEvent(rejectedRaw({ notAppended: undefined, reasonCode: 'PARTIAL_WRITE_MAYBE' }));
  assert.equal(custom.type, 'host.uncertain');
  assert.equal(custom.reasonCode, 'PARTIAL_WRITE_MAYBE');
});

test('failed only leaves via explicit operator retry with explicitRetry:true; evidence, timeouts and implicit retry never reopen it', () => {
  for (const raw of [
    ackRaw(), observedRaw(), rejectedRaw(), notAppendedRaw(), uncertainRaw(), uncertainRaw('ack.lost'),
    { type: 'host.uncertain', authority: 'official-host', ...ID }, reserveRaw(),
  ]) {
    reject(decideDeliveryTransition('failed', raw, { explicitRetry: true }), 'failed', 'failed-requires-explicit-retry', { requiresEvidence: ['operator.explicit_retry'] });
  }
  const rn = normalizeDeliveryEvent(retryRaw());
  assert.equal(rn.type, 'operator.explicit_retry');
  assert.equal(rn.authority, 'operator-control');
  assert.equal(rn.verified, true);
  assert.equal(rn.materialId, null);
  assert.equal(rn.textSha256, null);
  assert.equal(rn.reasonCode, 'OPERATOR_EXPLICIT_RETRY');
  assert.equal(normalizeDeliveryEvent(retryRaw({ authority: 'operator' })).authority, 'operator-control');
  for (const alias of ['explicit_retry', 'retry.explicit', 'delivery.retry.explicit', 'operator.explicit_retry']) {
    assert.equal(normalizeDeliveryEvent({ type: alias }).type, 'operator.explicit_retry');
    allow(decideDeliveryTransition('failed', { type: alias }, { explicitRetry: true }), 'failed', 'prepared', 'operator.explicit_retry', true);
  }
  allow(decideDeliveryTransition('failed', rn, { explicitRetry: true, expectedMaterial: ID }), 'failed', 'prepared', 'operator.explicit_retry', true);
  allow(decideDeliveryTransition('failed', retryRaw(), { explicitRetry: true, expectedMaterialId: 'mat-1', expectedTextSha256: SHA_A, expectedScope: SCOPE, expectedDeliveryKey: FINAL_KEY }), 'failed', 'prepared', 'operator.explicit_retry', true);
  for (const ctx of [{}, { explicitRetry: false }, { explicitRetry: null }, { explicitRetry: 'true' }, { explicitRetry: 1 }, { explicitRetry: 'yes' }, { explicitRetry: {} }]) {
    const d = decideDeliveryTransition('failed', rn, ctx);
    assert.equal(d.allowed, false);
    assert.equal(d.nextState, 'failed');
    assert.equal(d.appendAttempt, false);
    assert.equal(d.reason, typeof ctx.explicitRetry === 'string' || typeof ctx.explicitRetry === 'number' || (ctx.explicitRetry && typeof ctx.explicitRetry === 'object') ? 'invalid-context' : 'explicit-retry-not-authorized');
  }
  invalidCode(retryRaw({ authority: 'official-host' }), 'AUTHORITY_NOT_ALLOWED');
  invalidCode(retryRaw({ authority: 'model' }), 'AUTHORITY_NOT_ALLOWED');
  invalidCode(retryRaw({ verified: false }), 'VERIFICATION_DENIED');
  invalidCode(retryRaw({ materialId: 'mat-1' }), 'INCOMPLETE_MATERIAL_IDENTITY');
  invalidCode(retryRaw({ textSha256: SHA_A }), 'INCOMPLETE_MATERIAL_IDENTITY');

  const baseKey = { sessionId: SESSION, contextEpoch: 7, revisionId: 'rev-1', kind: 'full' };
  const beforeRetry = deliveryKey(baseKey);
  allow(decideDeliveryTransition('failed', rn, { explicitRetry: true }), 'failed', 'prepared', 'operator.explicit_retry', true);
  assert.equal(deliveryKey({ ...baseKey, attempt: 2, turnKey: 'turn-new', requestId: 'req-new' }), beforeRetry);
  for (const state of [null, 'prepared', 'delivered', 'unknown', 'adopted']) {
    const d = decideDeliveryTransition(state, rn, { explicitRetry: true });
    assert.equal(d.allowed, false);
    assert.equal(d.appendAttempt, false);
    assert.equal(d.nextState, state);
  }
});

test('context binds expected material identity, scope and delivery key; nested/durable-record spellings agree', () => {
  const withAll = ackRaw({ deliveryKey: FINAL_KEY });
  const n = normalizeDeliveryEvent(withAll);
  assert.equal(n.deliveryKey, FINAL_KEY);
  const baseCtx = { expectedMaterialId: 'mat-1', expectedTextSha256: SHA_A, expectedScope: { sessionId: SESSION, contextEpoch: 7 }, expectedDeliveryKey: FINAL_KEY };
  allow(decideDeliveryTransition('prepared', withAll, baseCtx), 'prepared', 'delivered', 'host.ack', false);
  for (const ctx of [
    { expected: { materialId: 'mat-1', textSha256: SHA_A, scope: { sessionId: SESSION, contextEpoch: 7 }, deliveryKey: FINAL_KEY } },
    { record: { materialId: 'mat-1', textSha256: SHA_A, scope: { sessionId: SESSION, contextEpoch: 7 }, deliveryKey: FINAL_KEY } },
    { expectedMaterial: { materialId: 'mat-1', textSha256: SHA_A }, expectedScope: SCOPE, expectedDeliveryKey: FINAL_KEY },
    { materialId: 'mat-1', textSha256: SHA_A, scope: SCOPE, deliveryKey: FINAL_KEY },
  ]) allow(decideDeliveryTransition('prepared', n, ctx), 'prepared', 'delivered', 'host.ack', false);
  reject(decideDeliveryTransition('prepared', withAll, { ...baseCtx, expectedMaterialId: 'mat-2' }), 'prepared', 'evidence-material-mismatch');
  reject(decideDeliveryTransition('prepared', withAll, { ...baseCtx, expectedTextSha256: SHA_B }), 'prepared', 'evidence-text-hash-mismatch');
  reject(decideDeliveryTransition('prepared', withAll, { ...baseCtx, expectedScope: OTHER_SCOPE }), 'prepared', 'evidence-scope-mismatch');
  reject(decideDeliveryTransition('prepared', withAll, { ...baseCtx, expectedScope: { sessionId: SESSION, contextEpoch: '7' } }), 'prepared', 'evidence-scope-mismatch');
  reject(decideDeliveryTransition('prepared', withAll, { ...baseCtx, expectedDeliveryKey: OTHER_KEY }), 'prepared', 'evidence-key-mismatch');
  reject(decideDeliveryTransition('prepared', withAll, { expectedMaterial: { materialId: 'mat-1', textSha256: SHA_A }, record: { materialId: 'mat-2' } }), 'prepared', 'evidence-material-mismatch');
  for (const raw of [observedRaw(), rejectedRaw(), notAppendedRaw(), uncertainRaw()]) {
    reject(decideDeliveryTransition('prepared', raw, { expectedMaterialId: 'mat-2' }), 'prepared', 'evidence-material-mismatch');
    reject(decideDeliveryTransition('prepared', raw, { expectedTextSha256: SHA_B }), 'prepared', 'evidence-text-hash-mismatch');
  }
  // Omitting scope/key in evidence is allowed because the durable record already binds them.
  const noScopeOrKey = normalizeDeliveryEvent({ type: 'host.ack', authority: 'official-host', persisted: true, ...ID });
  assert.equal(noScopeOrKey.scope, undefined);
  assert.equal(noScopeOrKey.deliveryKey, undefined);
  allow(decideDeliveryTransition('prepared', noScopeOrKey, { expectedScope: OTHER_SCOPE, expectedDeliveryKey: OTHER_KEY, expectedMaterial: ID }), 'prepared', 'delivered', 'host.ack', false);
  // A reserve control with identity present is still checked against expected identity.
  const boundReserve = reserveRaw({ ...ID });
  reject(decideDeliveryTransition(null, boundReserve, { expectedMaterialId: 'mat-2' }), null, 'evidence-material-mismatch');
  // Expected material is validated even when the control event carries no identity.
  const unboundRetry = retryRaw();
  allow(decideDeliveryTransition('failed', unboundRetry, { explicitRetry: true, expectedMaterial: { materialId: 'mat-2', textSha256: SHA_B } }), 'failed', 'prepared', 'operator.explicit_retry', true);
  reject(decideDeliveryTransition('failed', unboundRetry, { explicitRetry: true, expectedMaterial: { materialId: '', textSha256: SHA_B } }), 'failed', 'invalid-context');
  for (const bad of [
    'ctx', true, 1, [], { expectedMaterialId: '' }, { expectedMaterialId: 7 }, { expectedMaterialId: '  ' },
    { expectedTextSha256: 'A'.repeat(64) }, { expectedTextSha256: 'short' }, { expectedTextSha256: 9 },
    { expectedScope: { sessionId: '', contextEpoch: 1 } }, { expectedScope: 's' },
    { expectedDeliveryKey: 123 }, { expectedDeliveryKey: '' }, { expectedDeliveryKey: ' key' },
    { explicitRetry: 'true' }, { explicitRetry: 1 }, { explicitRetry: {} }, { inFlight: 'false' }, { inFlight: 1 },
    { hasInFlight: 'no' }, { expectedMaterial: { materialId: '', textSha256: SHA_A } },
  ]) {
    reject(decideDeliveryTransition('prepared', ackRaw(), bad), 'prepared', 'invalid-context');
    reject(decideDeliveryTransition(null, reserveRaw(), bad), null, 'invalid-context');
  }
  allow(decideDeliveryTransition('prepared', ackRaw(), undefined), 'prepared', 'delivered', 'host.ack', false);
  allow(decideDeliveryTransition('prepared', ackRaw(), null), 'prepared', 'delivered', 'host.ack', false);
});

test('normalized evidence is frozen, content-addressed, idempotent across persistence round-trips, and self-tamper is rejected', () => {
  const raws = [
    reserveRaw(), reserveRaw({ ...ID, scope: SCOPE, deliveryKey: FINAL_KEY }),
    retryRaw(), retryRaw({ ...ID, hostRef: { note: 'operator' } }),
    ackRaw({ hostRef: { nested: [1, { b: 2, a: 1 }] }, deliveryKey: FINAL_KEY, scope: SCOPE }),
    observedRaw({ hostRef: { req: 1 } }), rejectedRaw(), notAppendedRaw(),
    { type: 'host.uncertain', authority: 'official-host', ...ID }, uncertainRaw('attempt.timeout'), uncertainRaw('attempt.exception'), uncertainRaw('ack.lost'),
    uncertainRaw('attempt.timeout', { reasonCode: 'CUSTOM_TIMEOUT' }),
  ];
  for (const raw of raws) {
    const n = normalizeDeliveryEvent(raw);
    assert.notEqual(n.type, 'invalid', JSON.stringify(raw));
    assert.equal(n.verified, true);
    assert.equal(n.v, 1);
    assert.equal(n.digest, deliveryEvidenceHash(n));
    assert.match(n.digest, /^[0-9a-f]{64}$/);
    assert.ok(Object.isFrozen(n));
    assert.deepEqual(normalizeDeliveryEvent(n), n);
    const wire = JSON.parse(JSON.stringify(n));
    assert.deepEqual(normalizeDeliveryEvent(wire), n);
    assert.equal(normalizeDeliveryEvent(wire).digest, n.digest);
    assert.equal(deliveryEvidenceHash({ ...n, digest: 'not-the-digest' }), n.digest);
  }
  const changedDigest = { ...normalizeDeliveryEvent(ackRaw()), digest: '0'.repeat(64) };
  assert.equal(normalizeDeliveryEvent(changedDigest).type, 'invalid');
  const ack = normalizeDeliveryEvent(ackRaw());
  const modelAuthority = { ...ack, authority: 'model' };
  modelAuthority.digest = deliveryEvidenceHash(modelAuthority);
  assert.equal(normalizeDeliveryEvent(modelAuthority).type, 'invalid');
  const badScope = { ...ack, scope: { sessionId: '', contextEpoch: 7 } };
  badScope.digest = deliveryEvidenceHash(badScope);
  assert.equal(normalizeDeliveryEvent(badScope).type, 'invalid');
  const reserve = normalizeDeliveryEvent(reserveRaw());
  const forgedReserve = { ...reserve, authority: 'model' };
  forgedReserve.digest = deliveryEvidenceHash(forgedReserve);
  assert.equal(normalizeDeliveryEvent(forgedReserve).type, 'invalid');
  const badReason = normalizeDeliveryEvent(uncertainRaw());
  const forgedReason = { ...badReason, reasonCode: 'BAD\nCODE' };
  forgedReason.digest = deliveryEvidenceHash(forgedReason);
  assert.equal(normalizeDeliveryEvent(forgedReason).type, 'invalid');
  // Replaying the exact normalized evidence (not its raw form) still decides identically.
  allow(decideDeliveryTransition('prepared', ack), 'prepared', 'delivered', 'host.ack', false);
  allow(decideDeliveryTransition('delivered', normalizeDeliveryEvent(observedRaw())), 'delivered', 'adopted', 'host.request.observed', false);
  allow(decideDeliveryTransition(null, reserve), null, 'prepared', 'reserve', true);
  assert.equal(normalizeDeliveryEvent(ack).digest, ack.digest);
  assert.throws(() => deliveryEvidenceHash(null), TypeError);
  assert.throws(() => deliveryEvidenceHash({ x: NaN }), TypeError);
});

test('metadata and evidence codecs reject malformed inputs without throwing from the normalizer or decision', () => {
  invalidCode(undefined, 'INVALID_EVENT');
  invalidCode(null, 'INVALID_EVENT');
  invalidCode([], 'INVALID_EVENT');
  invalidCode('reserve', 'INVALID_EVENT');
  invalidCode(42, 'INVALID_EVENT');
  invalidCode({}, 'EVENT_TYPE_REQUIRED');
  invalidCode({ type: 7 }, 'INVALID_EVENT_TYPE');
  invalidCode({ v: 2, type: 'operator.reserve' }, 'UNSUPPORTED_EVENT_VERSION');
  invalidCode({ v: 0, type: 'operator.reserve' }, 'UNSUPPORTED_EVENT_VERSION');
  invalidCode({ type: 'operator.reserve', verified: 'yes' }, 'INVALID_VERIFIED_FLAG');
  invalidCode({ type: 'host.accepted' }, 'MATERIAL_ID_REQUIRED');
  invalidCode({ type: 'host.ack', authority: 'official-host', persisted: true, textSha256: SHA_A }, 'MATERIAL_ID_REQUIRED');
  invalidCode({ type: 'host.ack', authority: 'official-host', persisted: true, materialId: 'mat-1' }, 'TEXT_SHA256_REQUIRED');
  invalidCode(ackRaw({ materialId: '   ' }), 'INVALID_MATERIAL_ID');
  invalidCode(ackRaw({ materialId: 7 }), 'INVALID_MATERIAL_ID');
  invalidCode(ackRaw({ textSha256: 'A'.repeat(64) }), 'INVALID_TEXT_SHA256');
  invalidCode(ackRaw({ textSha256: 'a'.repeat(63) }), 'INVALID_TEXT_SHA256');
  invalidCode(observedRaw({ materialId: undefined }), 'MATERIAL_ID_REQUIRED');
  invalidCode(rejectedRaw({ textSha256: undefined }), 'TEXT_SHA256_REQUIRED');
  invalidCode(uncertainRaw('attempt.timeout', { materialId: undefined }), 'MATERIAL_ID_REQUIRED');
  invalidCode(reserveRaw({ ...ID, scope: { sessionId: '', contextEpoch: 7 } }), 'INVALID_SCOPE');
  invalidCode(ackRaw({ scope: { sessionId: SESSION } }), 'INVALID_SCOPE');
  invalidCode(ackRaw({ deliveryKey: ' bad' }), 'INVALID_DELIVERY_KEY');
  invalidCode(ackRaw({ deliveryKey: 'x'.repeat(513) }), 'INVALID_DELIVERY_KEY');
  invalidCode(ackRaw({ deliveryKey: 7 }), 'INVALID_DELIVERY_KEY');
  invalidCode(ackRaw({ reasonCode: 'BAD\nCODE' }), 'INVALID_REASON_CODE');
  invalidCode(ackRaw({ reasonCode: 'x'.repeat(161) }), 'INVALID_REASON_CODE');
  invalidCode(ackRaw({ reasonCode: 7 }), 'INVALID_REASON_CODE');
  const cyclic = {}; cyclic.self = cyclic;
  invalidCode(ackRaw({ hostRef: cyclic }), 'INVALID_HOST_REF');
  invalidCode(ackRaw({ hostRef: { n: NaN } }), 'INVALID_HOST_REF');
  const proxy = new Proxy({}, { get() { throw new Error('hostile getter'); } });
  assert.equal(normalizeDeliveryEvent(proxy).reasonCode, 'MALFORMED_EVENT');
  assert.equal(normalizeDeliveryEvent(proxy).verified, false);
  const nastyEvents = [undefined, null, 0, false, 'x', [], {}, { type: 1 }, proxy, { type: 'host.ack', get persisted() { throw new Error('boom'); } }, cyclic];
  const nastyContexts = [undefined, null, {}, 'ctx', true, 42, [], Symbol('ctx'), { expectedMaterialId: {} }, { expectedScope: proxy }, () => {}];
  for (const state of [undefined, null, ...DELIVERY_STATES]) {
    for (const event of nastyEvents) {
      for (const ctx of nastyContexts) {
        let d;
        assert.doesNotThrow(() => { d = decideDeliveryTransition(state, event, ctx); });
        assert.equal(typeof d.allowed, 'boolean');
        assert.equal(d.allowed, false);
        assert.equal(d.appendAttempt, false);
        assert.equal(d.nextState, state ?? null);
      }
    }
  }
  for (const state of ['', 'none', 'sent', 'consumed', 'DELIVERED', 0, 7, true, {}, [], () => {}]) {
    const input = typeof state === 'function' ? state : state;
    const d = decideDeliveryTransition(input, reserveRaw(), { explicitRetry: true });
    assert.equal(d.allowed, false);
    assert.equal(d.reason, 'invalid-current-state');
    assert.equal(d.appendAttempt, false);
    assert.equal(d.nextState, input);
  }
  assert.equal(decideDeliveryTransition('prepared', reserveRaw(), { explicitRetry: 'true' }).reason, 'invalid-context');
  assert.equal(decideDeliveryTransition('failed', retryRaw(), { explicitRetry: 'true' }).reason, 'invalid-context');
});

test('same-revision kind exclusivity is pure, covers every sibling state, and rejects invalid kind/state inputs', () => {
  for (const kind of DELIVERY_KINDS) {
    for (const existing of [[], [kind], [kind, kind], [kind, { kind }, { kind, state: 'failed' }], [{ kind, state: 'unknown' }, { kind, state: 'adopted' }]]) {
      const d = checkDeliveryKindExclusivity(kind, existing);
      assert.equal(d.allowed, true);
      assert.equal(d.kind, kind);
      assert.equal(d.conflictKind, null);
      assert.equal(d.reason, 'kind-available');
      assert.ok(Object.isFrozen(d));
    }
  }
  for (const existing of [
    ['incremental'], ['full'], [{ kind: 'incremental', state: 'prepared' }], [{ kind: 'incremental', state: 'unknown' }],
    [{ kind: 'incremental', state: 'failed' }], ['full', 'incremental'], [{ kind: 'full', state: 'adopted' }, { kind: 'incremental', state: 'prepared' }],
  ]) {
    for (const requested of DELIVERY_KINDS) {
      const other = requested === 'full' ? 'incremental' : 'full';
      if (!existing.some((item) => (typeof item === 'string' ? item : item.kind) === other)) continue;
      const d = checkDeliveryKindExclusivity(requested, existing);
      assert.equal(d.allowed, false);
      assert.equal(d.kind, requested);
      assert.equal(d.conflictKind, other);
      assert.equal(d.reason, 'kind-exclusive-conflict');
      assert.ok(Object.isFrozen(d));
    }
  }
  const before = ['incremental'];
  checkDeliveryKindExclusivity('full', before);
  assert.deepEqual(before, ['incremental']);
  for (const badKind of [undefined, null, '', 'full ', 'Full', 'other', 1]) {
    assert.throws(() => checkDeliveryKindExclusivity(badKind, []), TypeError);
    assert.throws(() => checkDeliveryKindExclusivity('full', [String(badKind)]), TypeError);
  }
  for (const badList of [null, undefined, 'full', {}, 1, {0: 'full', length: 1}]) {
    if (badList === undefined) { assert.equal(checkDeliveryKindExclusivity('full').allowed, true); continue; }
    assert.throws(() => checkDeliveryKindExclusivity('full', badList), TypeError);
  }
  for (const badEntry of [null, undefined, 0, true, [], ['full'], {}, {kind: 'other'}, {kind: 'full', state: 'sent'}, {kind: 'full', state: 1}, {kind: 'full', state: {}}]) {
    assert.throws(() => checkDeliveryKindExclusivity('full', [badEntry]), TypeError);
  }
});

function forEachHostFactAssignment(fields, visit) {
  const values = [undefined, false, true];
  const total = 3 ** fields.length;
  for (let encoded = 0; encoded < total; encoded += 1) {
    let rest = encoded;
    const over = {};
    for (const field of fields) {
      over[field] = values[rest % 3];
      rest = Math.floor(rest / 3);
    }
    visit(Object.freeze(over));
  }
}

test('M2 independent review regression: every contradictory host fact combination fails closed to uncertainty', () => {
  const labelOf = (raw) => JSON.stringify(raw);
  const assertUncertain = (raw, expectedReason) => {
    const label = labelOf(raw);
    const normalized = normalizeDeliveryEvent(raw);
    assert.equal(normalized.type, 'host.uncertain', label);
    assert.equal(normalized.authority, 'official-host', label);
    assert.equal(normalized.verified, true, label);
    assert.equal(normalized.reasonCode, expectedReason, label);
    assert.equal(normalized.materialId, ID.materialId, label);
    assert.equal(normalized.textSha256, ID.textSha256, label);
    assert.equal(normalized.digest, deliveryEvidenceHash(normalized), label);
    assert.deepEqual(normalizeDeliveryEvent(normalized), normalized, label + ' sealed round-trip');
    for (const state of [null, ...DELIVERY_STATES]) {
      const decision = decideDeliveryTransition(state, raw, { explicitRetry: true });
      assert.equal(decision.appendAttempt, false, label + ' never authorizes append');
      if (decision.allowed) {
        assert.ok(state === 'prepared' || state === 'delivered', label + ' only prepared/delivered may change');
        assert.equal(decision.nextState, 'unknown', label + ' only unknown is reachable');
        assert.equal(decision.reason, 'host.uncertain', label);
      } else {
        assert.equal(decision.nextState, state, label + ' rejected leaves state untouched');
      }
      const replay = decideDeliveryTransition(state, normalized, { explicitRetry: true });
      assert.deepEqual(replay, decision, label + ' sealed replay must agree');
    }
    assert.equal(decideDeliveryTransition('prepared', raw).nextState, 'unknown', label);
    assert.equal(decideDeliveryTransition('delivered', raw).nextState, 'unknown', label);
    // Even explicit retry cannot turn contradictory evidence into failed or prepared.
    assert.equal(decideDeliveryTransition('failed', raw, { explicitRetry: true }).allowed, false, label);
    assert.equal(decideDeliveryTransition('adopted', raw, { explicitRetry: true }).allowed, false, label);
    assert.equal(decideDeliveryTransition('unknown', raw, { explicitRetry: true }).reason, 'already-unknown', label);
    return normalized;
  };

  // 1) A persisted ack contradicted by any denial/in-flight/contradictory fact.
  const ackConflicts = [
    { accepted: false }, { appended: false }, { notAppended: true }, { definitelyNotAppended: true },
    { inFlight: true }, { noInFlight: false },
    { accepted: false, appended: false, notAppended: true, definitelyNotAppended: true, inFlight: true, noInFlight: false },
    { accepted: false, reasonCode: 'ACK_FACTS_CONFLICT' },
    // Present but unreadable secondary facts are not permission to ignore them.
    { accepted: 'false' }, { appended: 0 }, { notAppended: null }, { definitelyNotAppended: 'true' }, { inFlight: 'true' }, { noInFlight: null },
  ];
  for (const over of ackConflicts) {
    assertUncertain(ackRaw(over), over.reasonCode === undefined ? 'ACK_CONTRADICTS_PERSISTENCE' : over.reasonCode);
  }
  forEachHostFactAssignment(['accepted', 'appended', 'notAppended', 'definitelyNotAppended', 'inFlight', 'noInFlight'], (over) => {
    const consistent = over.accepted !== false && over.appended !== false && over.notAppended !== true
      && over.definitelyNotAppended !== true && over.inFlight !== true && over.noInFlight !== false;
    const raw = ackRaw(over);
    const normalized = normalizeDeliveryEvent(raw);
    if (!consistent) {
      assert.equal(normalized.type, 'host.uncertain', labelOf(raw));
      assert.equal(normalized.reasonCode, 'ACK_CONTRADICTS_PERSISTENCE', labelOf(raw));
      assert.equal(decideDeliveryTransition('prepared', normalized).nextState, 'unknown', labelOf(raw));
      assert.equal(decideDeliveryTransition('delivered', normalized).nextState, 'unknown', labelOf(raw));
    } else {
      assert.equal(normalized.type, 'host.ack', labelOf(raw));
      assert.equal(decideDeliveryTransition('prepared', normalized).nextState, 'delivered', labelOf(raw));
    }
  });

  // 2) Observed in a real request contradicted by any denial/in-flight fact.
  const observedConflicts = [
    { accepted: false }, { appended: false }, { persisted: false }, { notAppended: true }, { definitelyNotAppended: true },
    { inFlight: true }, { noInFlight: false },
    { accepted: false, appended: false, persisted: false, notAppended: true, definitelyNotAppended: true, inFlight: true, noInFlight: false },
    { accepted: false, reasonCode: 'REQUEST_FACTS_CONFLICT' },
    { accepted: 'false' }, { appended: 0 }, { persisted: null }, { notAppended: 'true' }, { definitelyNotAppended: 'false' }, { inFlight: 'true' }, { noInFlight: null },
  ];
  for (const over of observedConflicts) {
    assertUncertain(observedRaw(over), over.reasonCode === undefined ? 'OBSERVATION_CONTRADICTS_APPEND' : over.reasonCode);
  }
  forEachHostFactAssignment(['accepted', 'appended', 'persisted', 'notAppended', 'definitelyNotAppended', 'inFlight', 'noInFlight'], (over) => {
    const consistent = over.accepted !== false && over.appended !== false && over.persisted !== false
      && over.notAppended !== true && over.definitelyNotAppended !== true && over.inFlight !== true && over.noInFlight !== false;
    const raw = observedRaw(over);
    const normalized = normalizeDeliveryEvent(raw);
    if (!consistent) {
      assert.equal(normalized.type, 'host.uncertain', labelOf(raw));
      assert.equal(normalized.reasonCode, 'OBSERVATION_CONTRADICTS_APPEND', labelOf(raw));
      assert.equal(decideDeliveryTransition('prepared', normalized).nextState, 'unknown', labelOf(raw));
      assert.equal(decideDeliveryTransition('delivered', normalized).nextState, 'unknown', labelOf(raw));
    } else {
      assert.equal(normalized.type, 'host.request.observed', labelOf(raw));
      assert.equal(decideDeliveryTransition('delivered', normalized).nextState, 'adopted', labelOf(raw));
    }
  });

  // 3) Negative host events: false/denied non-append must beat every other proof.
  const negativeConflicts = [
    [rejectedRaw({ notAppended: false, appended: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: false, persisted: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: false, definitelyNotAppended: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: true, definitelyNotAppended: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: undefined, definitelyNotAppended: false, appended: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: undefined, definitelyNotAppended: false, persisted: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: false, appended: false, accepted: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: false, appended: false, persisted: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: false, appended: false, inFlight: true }), 'IN_FLIGHT_NOT_EXCLUDED'],
    [rejectedRaw({ notAppended: undefined, definitelyNotAppended: false, persisted: false, inFlight: true }), 'IN_FLIGHT_NOT_EXCLUDED'],
    [notAppendedRaw({ notAppended: false, appended: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: false, persisted: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: false, definitelyNotAppended: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: true, definitelyNotAppended: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: undefined, definitelyNotAppended: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: undefined, definitelyNotAppended: false, appended: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: undefined, definitelyNotAppended: false, persisted: false }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: false, accepted: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: false, persisted: true }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: undefined, definitelyNotAppended: false, appended: false, noInFlight: false }), 'IN_FLIGHT_NOT_EXCLUDED'],
    // Contradictory/unreadable extra flags must also defeat an otherwise explicit proof.
    [rejectedRaw({ notAppended: true, appended: null }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ notAppended: 'true' }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ appended: 'false' }), 'APPEND_OUTCOME_UNPROVEN'],
    [rejectedRaw({ persisted: 0 }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ appended: null }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ notAppended: true, persisted: 'false' }), 'APPEND_OUTCOME_UNPROVEN'],
    [notAppendedRaw({ inFlight: 'false' }), 'APPEND_OUTCOME_UNPROVEN'],
  ];
  for (const [raw, reasonCode] of negativeConflicts) assertUncertain(raw, reasonCode);
  for (const type of ['host.rejected', 'host.not_appended']) {
    const base = type === 'host.rejected' ? rejectedRaw({ notAppended: undefined }) : notAppendedRaw({ notAppended: undefined });
    forEachHostFactAssignment(['appended', 'persisted', 'accepted', 'notAppended', 'definitelyNotAppended', 'inFlight', 'noInFlight'], (over) => {
      const positiveConflict = over.appended === true || over.persisted === true || over.accepted === true;
      const inFlightConflict = over.inFlight === true || over.noInFlight === false;
      const explicitNotAppended = over.notAppended === true || over.definitelyNotAppended === true;
      const nonAppendByFalse = over.appended === false || over.persisted === false;
      const deniedNotAppended = over.notAppended === false || over.definitelyNotAppended === false;
      const negativeContradiction = deniedNotAppended && (explicitNotAppended || nonAppendByFalse);
      const definite = !positiveConflict && !inFlightConflict && !negativeContradiction
        && (explicitNotAppended || nonAppendByFalse || (type === 'host.not_appended' && over.notAppended === undefined && over.definitelyNotAppended === undefined));
      const raw = { ...base, ...over };
      const normalized = normalizeDeliveryEvent(raw);
      if (definite) {
        assert.equal(normalized.type, type, labelOf(raw));
        assert.equal(normalized.verified, true, labelOf(raw));
        assert.equal(decideDeliveryTransition('prepared', normalized).nextState, 'failed', labelOf(raw));
        assert.equal(decideDeliveryTransition('unknown', normalized).nextState, 'failed', labelOf(raw));
      } else {
        assert.equal(normalized.type, 'host.uncertain', labelOf(raw));
        assert.equal(normalized.authority, 'official-host', labelOf(raw));
        assert.equal(normalized.reasonCode, inFlightConflict ? 'IN_FLIGHT_NOT_EXCLUDED' : 'APPEND_OUTCOME_UNPROVEN', labelOf(raw));
        assert.equal(decideDeliveryTransition('prepared', normalized).nextState, 'unknown', labelOf(raw));
        assert.equal(decideDeliveryTransition('delivered', normalized).nextState, 'unknown', labelOf(raw));
        assert.equal(decideDeliveryTransition('unknown', normalized).reason, 'already-unknown', labelOf(raw));
      }
    });
  }

  // Positive controls remain intact: consistent facts still prove their exact outcome.
  const consistentAck = normalizeDeliveryEvent(ackRaw({ accepted: true, appended: true, notAppended: false, definitelyNotAppended: false, inFlight: false, noInFlight: true }));
  assert.equal(consistentAck.type, 'host.ack');
  assert.equal(decideDeliveryTransition('prepared', consistentAck).nextState, 'delivered');
  const consistentObserved = normalizeDeliveryEvent(observedRaw({ accepted: true, appended: true, persisted: true, notAppended: false, definitelyNotAppended: false, inFlight: false, noInFlight: true }));
  assert.equal(consistentObserved.type, 'host.request.observed');
  assert.equal(decideDeliveryTransition('delivered', consistentObserved).nextState, 'adopted');
  const consistentNegativeProofs = [
    rejectedRaw(), rejectedRaw({ accepted: false }),
    rejectedRaw({ notAppended: undefined, definitelyNotAppended: true }),
    rejectedRaw({ notAppended: undefined, appended: false }),
    rejectedRaw({ notAppended: undefined, persisted: false }),
    rejectedRaw({ accepted: false, appended: false, persisted: false, notAppended: true, definitelyNotAppended: true, inFlight: false, noInFlight: true }),
    notAppendedRaw(), notAppendedRaw({ accepted: false }),
    notAppendedRaw({ notAppended: true }),
    notAppendedRaw({ notAppended: undefined, definitelyNotAppended: true }),
    notAppendedRaw({ notAppended: undefined, appended: false }),
    notAppendedRaw({ notAppended: undefined, persisted: false }),
    notAppendedRaw({ accepted: false, appended: false, persisted: false, notAppended: true, definitelyNotAppended: true, inFlight: false, noInFlight: true }),
  ];
  for (const raw of consistentNegativeProofs) {
    const n = normalizeDeliveryEvent(raw);
    assert.equal(n.type, raw.type, labelOf(raw));
    assert.equal(n.verified, true, labelOf(raw));
    assert.equal(n.authority, 'official-host', labelOf(raw));
    assert.equal(n.reasonCode, raw.type === 'host.rejected' ? 'HOST_REJECTED' : 'HOST_NOT_APPENDED', labelOf(raw));
    const fromPrepared = decideDeliveryTransition('prepared', n);
    assert.equal(fromPrepared.allowed, true, labelOf(raw));
    assert.equal(fromPrepared.nextState, 'failed', labelOf(raw));
    assert.equal(fromPrepared.appendAttempt, false, labelOf(raw));
    const fromUnknown = decideDeliveryTransition('unknown', n);
    assert.equal(fromUnknown.allowed, true, labelOf(raw));
    assert.equal(fromUnknown.nextState, 'failed', labelOf(raw));
    assert.equal(fromUnknown.appendAttempt, false, labelOf(raw));
  }
});
