// M7.2c1 contract tests for the pure experience usage telemetry schema.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPERIENCE_TELEMETRY_SCHEMA_VERSION, EXPERIENCE_TELEMETRY_POLICY_VERSION, EXPERIENCE_TELEMETRY_EVENTS,
  EXPERIENCE_TELEMETRY_DERIVED_EVENTS, EXPERIENCE_TELEMETRY_STAGES, EXPERIENCE_TELEMETRY_FIELDS,
  EXPERIENCE_TELEMETRY_META_FIELDS, experienceTelemetryDedupeKey, validateExperienceTelemetryEvent,
} from '../src/index.js';

const HASH = 'a'.repeat(64);
function validEvent(overrides = {}) {
  return {
    schemaVersion: 1, lessonId: 'exp-1', sessionId: 'sess-1', epoch: 'epoch-1', stage: 'active',
    event: 'recalled', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'disclosure-gate.semantic-card',
    sourceRefHash: HASH, evidenceHash: 'b'.repeat(64), meta: { tier: 1 }, ...overrides,
  };
}

test('telemetry event vocabulary is exactly seven frozen events with one derived-only signal', () => {
  assert.deepEqual([...EXPERIENCE_TELEMETRY_EVENTS], ['recalled', 'opened', 'read', 'used', 'outcome_observed', 'session_ended', 'weakened_signal']);
  assert.equal(EXPERIENCE_TELEMETRY_EVENTS.length, 7);
  assert.deepEqual([...EXPERIENCE_TELEMETRY_DERIVED_EVENTS], ['weakened_signal']);
  assert.deepEqual([...EXPERIENCE_TELEMETRY_STAGES], ['active', 'trial']);
  assert.ok(Object.isFrozen(EXPERIENCE_TELEMETRY_EVENTS));
  assert.ok(Object.isFrozen(EXPERIENCE_TELEMETRY_DERIVED_EVENTS));
  assert.ok(Object.isFrozen(EXPERIENCE_TELEMETRY_STAGES));
  assert.deepEqual(validateExperienceTelemetryEvent(validEvent()), []);
  for (const event of EXPERIENCE_TELEMETRY_EVENTS) assert.deepEqual(validateExperienceTelemetryEvent(validEvent({ event })), []);
  assert.ok(validateExperienceTelemetryEvent(validEvent({ event: 'clicked' })).some((issue) => issue.includes('event')));
});

test('telemetry fields are closed and reject prompt/answer/body/extra keys', () => {
  assert.deepEqual([...EXPERIENCE_TELEMETRY_FIELDS], ['schemaVersion', 'lessonId', 'sessionId', 'epoch', 'stage', 'event', 'occurredAt', 'sourceKind', 'sourceRefHash', 'evidenceHash', 'meta']);
  assert.deepEqual([...EXPERIENCE_TELEMETRY_META_FIELDS], ['tier', 'count', 'length', 'bytes', 'hash', 'enum', 'reason']);
  for (const extra of ['prompt', 'answer', 'text', 'content', 'body', 'tokens', 'confidence', 'token']) {
    const issues = validateExperienceTelemetryEvent(validEvent({ [extra]: 'secret body' }));
    assert.ok(issues.some((issue) => issue === 'unexpected-field:' + extra), extra + ' field rejected');
  }
  assert.ok(validateExperienceTelemetryEvent(validEvent({ stage: 'verified' })).length > 0);
  assert.ok(validateExperienceTelemetryEvent(validEvent({ occurredAt: 'not-a-date' })).length > 0);
});

test('telemetry dedupe key is stable and contains lesson, session, epoch, stage and event', () => {
  const base = validEvent({ lessonId: 'lesson-A', sessionId: 'session-B', epoch: 'epoch-C', stage: 'trial', event: 'opened' });
  const key = experienceTelemetryDedupeKey(base);
  assert.equal(typeof key, 'string');
  assert.equal(key, experienceTelemetryDedupeKey({ ...base }));
  assert.deepEqual(JSON.parse(key), ['lesson-A', 'session-B', 'epoch-C', 'trial', 'opened']);
  assert.notEqual(key, experienceTelemetryDedupeKey({ ...base, epoch: 'epoch-D' }));
  assert.notEqual(key, experienceTelemetryDedupeKey({ ...base, stage: 'active' }));
  assert.notEqual(key, experienceTelemetryDedupeKey({ ...base, event: 'read' }));
  assert.notEqual(key, experienceTelemetryDedupeKey({ ...base, sessionId: 'session-X' }));
  assert.notEqual(key, experienceTelemetryDedupeKey({ ...base, lessonId: 'lesson-X' }));
});

test('telemetry validator rejects body text, plain token refs and confidence in fields or meta', () => {
  const badHash = validateExperienceTelemetryEvent(validEvent({ sourceRefHash: 'v1.plain-token-not-a-hash' }));
  assert.ok(badHash.some((issue) => issue.includes('sourceRefHash')));
  const badEvidence = validateExperienceTelemetryEvent(validEvent({ evidenceHash: 'experience body text' }));
  assert.ok(badEvidence.some((issue) => issue.includes('evidenceHash')));
  for (const meta of [{ confidence: 0.9 }, { text: 'prompt body' }, { answer: 'answer body' }, { prompt: 'prompt body' }]) {
    assert.ok(validateExperienceTelemetryEvent(validEvent({ meta })).some((issue) => issue.includes('unexpected-meta-field')));
  }
  assert.ok(validateExperienceTelemetryEvent(validEvent({ meta: { enum: 'contains spaces and body text' } })).length > 0);
  assert.ok(validateExperienceTelemetryEvent(validEvent({ meta: { tier: 9 } })).length > 0);
  assert.deepEqual(validateExperienceTelemetryEvent(validEvent({ meta: { tier: 1, length: 12, hash: HASH, enum: 'tool-result' } })), []);
});

test('telemetry schema version and policy version are fixed at v1', () => {
  assert.equal(EXPERIENCE_TELEMETRY_SCHEMA_VERSION, 1);
  assert.equal(EXPERIENCE_TELEMETRY_POLICY_VERSION, 'experience-telemetry-v1');
  assert.ok(validateExperienceTelemetryEvent(validEvent({ schemaVersion: 2 })).some((issue) => issue.includes('schemaVersion')));
  assert.ok(validateExperienceTelemetryEvent(validEvent({ schemaVersion: '1' })).length > 0);
  assert.ok(validateExperienceTelemetryEvent(null).length > 0);
  assert.ok(validateExperienceTelemetryEvent(validEvent({ lessonId: '' })).length > 0);
  assert.ok(validateExperienceTelemetryEvent(validEvent({ sessionId: '' })).length > 0);
});
