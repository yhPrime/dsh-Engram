// M7.1 A3 confirmation contract: deterministic digest, request fingerprint and strict evidence reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ruleConfirmationDigest, ruleActivationFingerprint, readRuleActivationConfirmation,
  RULE_CONFIRMATION_KIND, RULE_CONFIRMATION_VERSION, RULE_CONFIRMATION_ACTION,
} from '../src/index.js';

const HEX64 = /^[0-9a-f]{64}$/u;
const DATA = { title: '回答格式', text: '用户明确要求：所有回答先给结论。' };
const DIGEST = 'b68adf259145c06bc9d3c71c1c921cb33a18bb44600c0dc122bfc00b11086c67';

test('M7.1 digest: fixed vector, lowercase 64-hex, sorted object keys, ordered arrays, no string normalization, input untouched', () => {
  assert.equal(ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data: DATA }), DIGEST);
  assert.match(DIGEST, HEX64);
  assert.equal(ruleConfirmationDigest({ data: { text: DATA.text, title: DATA.title }, schemaVersion: 1, typeId: 'rule.directive' }), DIGEST);
  assert.notEqual(ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data: { ...DATA, title: ' 回答格式 ' } }), DIGEST, 'no trim');
  assert.notEqual(ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data: { ...DATA, text: DATA.text.normalize('NFKC') } }), ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data: { ...DATA, text: DATA.text.normalize('NFD') } }), 'no Unicode normalization');
  const before = JSON.stringify(DATA);
  const frozen = Object.freeze({ ...DATA });
  assert.equal(ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data: frozen }), DIGEST);
  assert.equal(JSON.stringify(DATA), before, 'digest must not mutate its input');
  const unordered = ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data: { text: 'b', title: 'a', conditional: false, scope: 's', environment: 'e', validFrom: '2026-01-01T00:00:00Z', validUntil: '2026-02-01T00:00:00Z' } });
  const differentlyOrdered = ruleConfirmationDigest({ data: { validUntil: '2026-02-01T00:00:00Z', validFrom: '2026-01-01T00:00:00Z', environment: 'e', scope: 's', conditional: false, title: 'a', text: 'b' }, schemaVersion: 1, typeId: 'rule.directive' });
  assert.equal(unordered, differentlyOrdered);
  assert.notEqual(ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data: { ...DATA, recall: { positions: ['topic-hit', 'task-before'], text: 'x' } } }), ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data: { ...DATA, recall: { positions: ['task-before', 'topic-hit'], text: 'x' } } }), 'array order is significant');
});

test('M7.1 digest: typeId, schemaVersion and every @1 data field participate; nested future fields are covered automatically', () => {
  const base = ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data: DATA });
  assert.notEqual(ruleConfirmationDigest({ typeId: 'rule.directive@2', schemaVersion: 1, data: DATA }), base);
  assert.notEqual(ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 2, data: DATA }), base);
  const full = { text: 'x', title: 't', scope: 's', environment: 'e', conditional: false, validFrom: '2026-01-01T00:00:00Z', validUntil: '2026-02-01T00:00:00Z' };
  const start = ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data: full });
  const variants = [
    { ...full, text: 'y' }, { ...full, title: 'u' }, { ...full, scope: 'p' }, { ...full, environment: 'p' },
    { ...full, conditional: true }, { ...full, validFrom: '2026-01-01T00:00:01Z' }, { ...full, validUntil: '2026-02-01T00:00:01Z' },
  ];
  const seen = new Set([start]);
  for (const data of variants) {
    const digest = ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 1, data });
    assert.notEqual(digest, start);
    assert.equal(seen.has(digest), false, 'each changed field gives a distinct digest');
    seen.add(digest);
  }
  const at2 = { ...full, recall: { positions: ['topic-hit'], text: 'when talking about tests' }, proposedRecall: { positions: ['task-before'], text: 'before tests' } };
  const at2Digest = ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 2, data: at2 });
  assert.notEqual(ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 2, data: { ...at2, recall: { ...at2.recall, text: 'other' } } }), at2Digest);
  assert.notEqual(ruleConfirmationDigest({ typeId: 'rule.directive', schemaVersion: 2, data: { ...at2, proposedRecall: { ...at2.proposedRecall, text: 'other' } } }), at2Digest);
});

test('M7.1 digest fails closed for non-plain, missing or non-JSON data instead of hashing an empty string', () => {
  const valid = { typeId: 'rule.directive', schemaVersion: 1, data: DATA };
  const cyclic = { ...DATA }; cyclic.self = cyclic;
  const bad = [null, undefined, [], 'rule', new Date(), { typeId: 'rule.directive', schemaVersion: 1 },
    { ...valid, schemaVersion: 0 }, { ...valid, schemaVersion: 1.5 }, { ...valid, schemaVersion: '1' }, { ...valid, typeId: '' },
    { ...valid, typeId: 7 }, { ...valid, data: null }, { ...valid, data: [] }, { ...valid, data: new Map() },
    { ...valid, data: { ...DATA, n: NaN } }, { ...valid, data: { ...DATA, n: Infinity } }, { ...valid, data: { ...DATA, n: 1n } },
    { ...valid, data: { ...DATA, extra: undefined } }, { ...valid, data: { ...DATA, fn: () => 1 } }, { ...valid, data: cyclic },
    { ...valid, data: { ...DATA, [Symbol('x')]: 1 } },
  ];
  for (const input of bad) assert.throws(() => ruleConfirmationDigest(input), /RULE_CONFIRMATION_INVALID/u);
  assert.throws(() => ruleConfirmationDigest({ ...valid, data: Object.assign(Object.create({ inherited: true }), DATA) }), /RULE_CONFIRMATION_INVALID/u);
});

test('M7.1 fingerprint: every bound request field changes it; undefined/null normalize to null; digest stays lowercase hex', () => {
  const base = { nodeId: 'n1', expectedRevision: 1, confirmationDigest: DIGEST, reviewer: 'alice', note: 'seen text', actor: 'ui:inbox', reason: 'ui:rule.activate' };
  const fp = ruleActivationFingerprint(base);
  assert.match(fp, HEX64);
  assert.equal(ruleActivationFingerprint({ ...base, note: undefined, reason: null }), ruleActivationFingerprint({ ...base, note: null, reason: undefined }));
  assert.equal(ruleActivationFingerprint({ ...base, note: undefined, reason: null }), '7d63c7dd31bdf10219f756c8d9ecc003986e1cfd37b4ef987593d6300a4e7452');
  assert.notEqual(fp, ruleActivationFingerprint({ ...base, note: undefined, reason: null }));
  for (const change of [{ nodeId: 'n2' }, { expectedRevision: 2 }, { confirmationDigest: 'b'.repeat(64) }, { reviewer: 'bob' }, { note: 'other' }, { actor: 'rule-pack' }, { reason: 'other' }]) {
    assert.notEqual(ruleActivationFingerprint({ ...base, ...change }), fp, JSON.stringify(change));
  }
  for (const bad of [null, [], { ...base, expectedRevision: 0 }, { ...base, confirmationDigest: DIGEST.toUpperCase() }, { ...base, reviewer: '  ' }, { ...base, actor: 1 }, { ...base, note: {} }]) {
    assert.throws(() => ruleActivationFingerprint(bad), /RULE_CONFIRMATION_INVALID/u, JSON.stringify(bad));
  }
});

test('M7.1 confirmation evidence reader accepts only the exact versioned envelope and returns a frozen copy', () => {
  const envelope = {
    kind: RULE_CONFIRMATION_KIND, version: RULE_CONFIRMATION_VERSION, action: RULE_CONFIRMATION_ACTION,
    draftRevision: 1, confirmationDigest: DIGEST, policyVersion: 'rule-gate-v2',
    requestFingerprint: 'e146fc3653048be134ad5639a3d4702828ea810d016411555281d6f7f8fb340d',
    confirmedVia: 'ui:inbox', userNote: null,
  };
  const note = JSON.stringify(envelope);
  assert.deepEqual(readRuleActivationConfirmation(note), envelope);
  const parsed = readRuleActivationConfirmation(note);
  assert.ok(Object.isFrozen(parsed));
  assert.throws(() => { parsed.reviewer = 'mallory'; }, TypeError);
  assert.equal(RULE_CONFIRMATION_KIND, 'rule.activation-confirmation');
  assert.equal(RULE_CONFIRMATION_VERSION, 1);
  assert.equal(RULE_CONFIRMATION_ACTION, 'rule.activate');
  const { kind, version, action } = envelope;
  const invalid = [
    null, undefined, 42, '', '{', '[]', JSON.stringify([]), JSON.stringify({ decision: 'approve', reviewer: 'alice' }),
    JSON.stringify({ ...envelope, kind: 'auto-governor' }), JSON.stringify({ ...envelope, version: 2 }), JSON.stringify({ ...envelope, version: '1' }),
    JSON.stringify({ ...envelope, action: 'rule.retire' }), JSON.stringify({ ...envelope, draftRevision: 0 }), JSON.stringify({ ...envelope, draftRevision: '1' }),
    JSON.stringify({ ...envelope, confirmationDigest: 'A'.repeat(64) }), JSON.stringify({ ...envelope, requestFingerprint: 'abc' }),
    JSON.stringify({ ...envelope, policyVersion: '' }), JSON.stringify({ ...envelope, confirmedVia: '' }), JSON.stringify({ ...envelope, userNote: 7 }),
    JSON.stringify({ ...envelope, extra: true }), JSON.stringify({ ...envelope, reviewer: 'alice' }),
    JSON.stringify({ ...envelope, kind: undefined }), JSON.stringify({ kind, version, action, draftRevision: 2, confirmationDigest: DIGEST, policyVersion: 'x', requestFingerprint: 'a'.repeat(64), confirmedVia: 'ui:inbox', userNote: 'a note' }),
  ];
  for (const raw of invalid.slice(0, -1)) assert.equal(readRuleActivationConfirmation(raw), null, String(raw));
  assert.equal(readRuleActivationConfirmation(invalid.at(-1)).userNote, 'a note', 'userNote may be a string');
  assert.equal(readRuleActivationConfirmation(JSON.stringify({ ...envelope, userNote: 'human note' })).userNote, 'human note');
});
