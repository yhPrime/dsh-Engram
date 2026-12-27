// M7.2c2 telemetry read-model stage separation and privacy tests (ledger direct).
import test from 'node:test';
import assert from 'node:assert/strict';
import { LessonUsageLedger } from '../src/lesson-usage-ledger.js';

const HASH = 'a'.repeat(64);
function event(overrides = {}) {
  return {
    schemaVersion: 1, lessonId: 'lesson-1', sessionId: 'session-1', epoch: 'epoch-1', stage: 'active',
    event: 'recalled', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'disclosure-gate.semantic-card',
    sourceRefHash: HASH, evidenceHash: 'b'.repeat(64), meta: { tier: 1 }, ...overrides,
  };
}
function setup(flags = { 'experience.telemetry': true }) {
  const switches = { isEnabled: (id) => flags[id] === true };
  const ledger = new LessonUsageLedger({ switches, now: () => 1_800_000_000_000 });
  return { flags, switches, ledger };
}

test('enabled readback includes a stage-separated summary for active and trial events', () => {
  const { ledger } = setup();
  ledger.append(event({ event: 'recalled' }));
  ledger.append(event({ event: 'opened' }));
  ledger.append(event({ event: 'read' }));
  ledger.append(event({ lessonId: 'lesson-2', stage: 'trial', event: 'recalled' }));
  ledger.append(event({ lessonId: 'lesson-2', stage: 'trial', event: 'used' }));
  const listed = ledger.listEvents();
  assert.equal(listed.disabled, false);
  assert.equal(listed.count, 5);
  assert.equal(listed.summary.active.events, 3);
  assert.equal(listed.summary.trial.events, 2);
  assert.equal(listed.summary.active.lessons, 1);
  assert.equal(listed.summary.trial.lessons, 1);
  assert.equal(listed.summary.active.recalled, 1);
  assert.equal(listed.summary.active.opened, 1);
  assert.equal(listed.summary.active.read, 1);
  assert.equal(listed.summary.trial.recalled, 1);
  assert.equal(listed.summary.trial.used, 1);
  assert.equal(listed.summary.activeEvents, 3);
  assert.equal(listed.summary.trialEvents, 2);
  assert.equal(Object.isFrozen(listed.summary), true);
});

test('filtered readback and status keep active/trial buckets separate', () => {
  const { ledger } = setup();
  ledger.append(event({ event: 'recalled' }));
  ledger.append(event({ stage: 'trial', event: 'recalled' }));
  ledger.append(event({ stage: 'trial', event: 'opened' }));
  const active = ledger.listEvents({ stage: 'active' });
  assert.equal(active.count, 1);
  assert.equal(active.summary.active.events, 1);
  assert.equal(active.summary.trial.events, 0);
  const trial = ledger.listEvents({ stage: 'trial' });
  assert.equal(trial.count, 2);
  assert.equal(trial.summary.trial.events, 2);
  assert.equal(trial.summary.active.events, 0);
  const recalled = ledger.listEvents({ event: 'recalled' });
  assert.equal(recalled.count, 2);
  assert.equal(recalled.summary.active.recalled, 1);
  assert.equal(recalled.summary.trial.recalled, 1);
  const status = ledger.status();
  assert.equal(status.enabled, true);
  assert.deepEqual({ ...status.stages }, { active: 1, trial: 2 });
  assert.equal(status.summary.trial.events, 2);
});

test('disabled readback is exact and writes stop before validation or storage', () => {
  const calls = { migrate: 0, run: 0, all: 0, exec: 0 };
  const store = { migrate() { calls.migrate += 1; }, run() { calls.run += 1; return { changes: 1 }; }, all() { calls.all += 1; return []; }, exec() { calls.exec += 1; } };
  const ledger = new LessonUsageLedger({ store, switches: { isEnabled: () => false } });
  const listed = ledger.listEvents({ lessonId: 'lesson-1' });
  assert.deepEqual(listed, { disabled: true, reason: 'experience.telemetry', events: [] });
  assert.deepEqual(Object.keys(listed).sort(), ['disabled', 'events', 'reason']);
  const appended = ledger.append({ nonsense: 'not even a valid event' });
  assert.equal(appended.disabled, true);
  assert.equal(appended.reason, 'experience.telemetry');
  assert.equal(appended.appended, false);
  assert.deepEqual(appended.events, []);
  assert.deepEqual(calls, { migrate: 0, run: 0, all: 0, exec: 0 }, 'disabled never validates, migrates or writes');
  const disabledStatus = ledger.status();
  assert.equal(disabledStatus.disabled, true); assert.equal(disabledStatus.enabled, false); assert.equal(disabledStatus.events, 0);
});

test('dedupe key includes epoch and stage so repeated calls stay idempotent without collapsing stages', () => {
  const { ledger } = setup();
  const first = ledger.append(event());
  assert.equal(first.appended, true); assert.equal(first.duplicate, false);
  const again = ledger.append(event());
  assert.equal(again.appended, false); assert.equal(again.duplicate, true);
  const trial = ledger.append(event({ stage: 'trial' }));
  assert.equal(trial.appended, true, 'trial stage is a separate row');
  const nextEpoch = ledger.append(event({ epoch: 'epoch-2' }));
  assert.equal(nextEpoch.appended, true, 'new epoch is a separate row');
  const nextSession = ledger.append(event({ sessionId: 'session-2' }));
  assert.equal(nextSession.appended, true, 'new session is a separate row');
  assert.equal(ledger.listEvents().count, 4);
  assert.equal(ledger.listEvents().events.filter((item) => item.stage === 'trial').length, 1);
});

test('closed-field validation rejects prompt, body, token and confidence content and stored events keep no bodies', () => {
  const { ledger } = setup();
  const forbidden = [
    event({ prompt: 'PROMPT-BODY' }), event({ answer: 'ANSWER-BODY' }), event({ text: 'BODY-SECRET' }),
    event({ body: 'BODY-SECRET' }), event({ tokens: 12 }), event({ confidence: 0.9 }),
    event({ meta: { confidence: 0.9 } }), event({ meta: { text: 'BODY-SECRET' } }),
  ];
  for (const input of forbidden) assert.throws(() => ledger.append(input), /invalid|unexpected/i);
  assert.equal(ledger.listEvents().count, 0, 'rejected events are never stored');
  ledger.append(event({ meta: { tier: 1, count: 1, length: 3, bytes: 3, hash: 'c'.repeat(64), enum: 'ok', reason: 'short' } }));
  const listed = ledger.listEvents();
  assert.equal(listed.count, 1);
  const stored = listed.events[0];
  assert.deepEqual(Object.keys(stored).sort(), ['epoch', 'event', 'evidenceHash', 'lessonId', 'meta', 'occurredAt', 'schemaVersion', 'sessionId', 'sourceKind', 'sourceRefHash', 'stage'].sort());
  assert.deepEqual(Object.keys(stored.meta).sort(), ['bytes', 'count', 'enum', 'hash', 'length', 'reason', 'tier'].sort());
  const serialized = JSON.stringify(listed);
  for (const needle of ['PROMPT-BODY', 'ANSWER-BODY', 'BODY-SECRET', 'confidence', '"prompt"', '"answer"', '"tokens"', '"text"']) assert.equal(serialized.includes(needle), false, needle);
});
