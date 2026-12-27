// M7.2c2 observer attribution hardening tests (pure rules, no LLM).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ExperienceOutcomeObserver, EXPERIENCE_OBSERVER_ACTOR } from '../src/index.js';
import { LessonUsageLedger } from '../../disclosure-gate/src/lesson-usage-ledger.js';

function setup({ telemetryOn = true, trialOn = true, now = 1_800_000_000_000 } = {}) {
  const flags = { 'experience.telemetry': telemetryOn, 'experience.trial': trialOn };
  const switches = { isEnabled: (id) => flags[id] === true };
  const ledger = new LessonUsageLedger({ switches, now: () => now });
  const state = {
    feedback: [], ids: new Set(),
    nodes: {
      'exp-1': { id: 'exp-1', state: 'active', revision: 1 },
      'exp-2': { id: 'exp-2', state: 'active', revision: 1 },
      'cand-1': { id: 'cand-1', state: 'candidate', revision: 1 },
    },
  };
  const pack = {
    get: (id) => state.nodes[id],
    recordOutcome: (input) => {
      if (state.ids.has(input.id)) { const error = new Error('duplicate feedback'); error.code = 'GOVERNANCE_DUPLICATE'; throw error; }
      state.ids.add(input.id); state.feedback.push(input); return { feedback: input, node: state.nodes[input.nodeId] };
    },
  };
  const observer = new ExperienceOutcomeObserver({ pack, telemetry: ledger, switches, now: () => now });
  return { flags, switches, ledger, state, pack, observer };
}
const BASE = { sessionId: 'attr-session', epoch: 'epoch-1', lessonId: 'exp-1' };

test('observer derives stage from real node state and ignores caller-forged stage claims', () => {
  const s = setup();
  const forgedTrial = s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', ok: true, sessionId: 'attr-session', epoch: 'epoch-1', lessonId: 'cand-1', stage: 'active', sourceRef: 'tool:1' });
  assert.equal(forgedTrial.recorded, true);
  assert.equal(forgedTrial.events[0].stage, 'trial');
  const forgedActive = s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', ok: true, sessionId: 'attr-session', epoch: 'epoch-1', lessonId: 'exp-1', stage: 'trial', sourceRef: 'tool:2' });
  assert.equal(forgedActive.recorded, true);
  assert.equal(forgedActive.events[0].stage, 'active');
  s.flags['experience.trial'] = false;
  const trialOff = s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', ok: true, sessionId: 'attr-session', epoch: 'epoch-1', lessonId: 'cand-1', stage: 'trial', sourceRef: 'tool:3' });
  assert.equal(trialOff.recorded, false, 'candidate cannot be observed as trial while trial switch is off');
});

test('a single tool result records used for every unique real lesson reference', () => {
  const s = setup();
  const result = s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram.read', ok: true, sessionId: 'attr-session', epoch: 'epoch-1', lessonIds: ['exp-1', 'exp-2', 'exp-1'], sourceRef: 'tool:multi' });
  assert.equal(result.recorded, true);
  assert.equal(result.events.length, 2);
  assert.deepEqual(result.events.map((event) => event.lessonId).sort(), ['exp-1', 'exp-2']);
  assert.ok(result.events.every((event) => event.event === 'used' && event.stage === 'active'));
  const again = s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram.read', ok: true, sessionId: 'attr-session', epoch: 'epoch-1', lessonIds: ['exp-1', 'exp-2'], sourceRef: 'tool:multi' });
  assert.equal(again.recorded, false);
  assert.equal(again.status, 'duplicate');
  assert.equal(s.ledger.listEvents({ event: 'used' }).count, 2);
});

test('failed, unsupported, unknown and evidence-less raw inputs never invent usage or outcomes', () => {
  const s = setup();
  const inputs = [
    { kind: 'tool.result', toolName: 'engram_read', ok: false, isError: true, sessionId: 'attr-session', epoch: 'epoch-1', lessonId: 'exp-1', sourceRef: 'tool:bad' },
    { kind: 'tool.result', toolName: 'bash', ok: true, sessionId: 'attr-session', epoch: 'epoch-1', lessonId: 'exp-1', sourceRef: 'tool:bash' },
    { kind: 'tool.result', toolName: 'engram_read', ok: true, sessionId: 'attr-session', epoch: 'epoch-1', sourceRef: 'tool:missing-lesson' },
    { kind: 'unknown.event', sessionId: 'attr-session', epoch: 'epoch-1', lessonId: 'exp-1' },
  ];
  for (const input of inputs) {
    const result = s.observer.observe(input);
    assert.equal(result.recorded, false);
    assert.ok(result.status === 'unknown' || result.status === 'noop');
  }
  const outcome = s.observer.observeOutcome({ ...BASE, outcome: 'helped' });
  assert.equal(outcome.recorded, false);
  assert.equal(s.ledger.listEvents().count, 0);
  assert.equal(s.state.feedback.length, 0);
});

test('sessionEnded splits touched lessons by stage and epoch, ignores prior session_ended hashing, and is idempotent', () => {
  const s = setup();
  s.ledger.append({ schemaVersion: 1, lessonId: 'exp-1', sessionId: 'attr-session', epoch: 'epoch-1', stage: 'active', event: 'recalled', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'test', sourceRefHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64), meta: { tier: 1 } });
  s.ledger.append({ schemaVersion: 1, lessonId: 'cand-1', sessionId: 'attr-session', epoch: 'epoch-1', stage: 'trial', event: 'recalled', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'test', sourceRefHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64), meta: { tier: 1 } });
  s.ledger.append({ schemaVersion: 1, lessonId: 'exp-1', sessionId: 'attr-session', epoch: 'epoch-2', stage: 'active', event: 'used', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'test', sourceRefHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64), meta: { enum: 'tool-result', tier: 2 } });
  const first = s.observer.sessionEnded({ sessionId: 'attr-session' });
  assert.equal(first.recorded, true);
  assert.equal(first.events.length, 3, 'lesson+stage+epoch buckets stay separate');
  const keys = first.events.map((event) => [event.lessonId, event.stage, event.epoch].join('|')).sort();
  assert.deepEqual(keys, ['cand-1|trial|epoch-1', 'exp-1|active|epoch-1', 'exp-1|active|epoch-2']);
  assert.ok(first.events.every((event) => event.event === 'session_ended'));
  const second = s.observer.sessionEnded({ sessionId: 'attr-session' });
  assert.equal(second.recorded, false);
  assert.equal(s.ledger.listEvents({ event: 'session_ended' }).count, 3);
  assert.equal(s.state.feedback.length, 0, 'session end never invents an outcome');
});

test('real correction evidence records outcome via public API while model self-report and unknown stay unknown', () => {
  const s = setup();
  const modelHelp = s.observer.observeOutcome({ ...BASE, actorRole: 'assistant', outcome: 'helped', evidenceKind: 'tool-result', sourceRef: 'assistant:1', observed: true });
  assert.equal(modelHelp.recorded, false); assert.equal(modelHelp.status, 'unknown');
  const unknown = s.observer.observeOutcome({ ...BASE, outcome: 'partially-good', evidenceKind: 'correction', sourceRef: 'user:2', observed: true });
  assert.equal(unknown.recorded, false); assert.equal(unknown.status, 'unknown');
  const correction = s.observer.observeOutcome({ ...BASE, outcome: 'hurt', evidenceKind: 'correction', sourceRef: 'user:correction:3', observed: true });
  assert.equal(correction.recorded, true);
  assert.equal(s.state.feedback.length, 1);
  assert.equal(s.state.feedback[0].outcome, 'hurt');
  assert.equal(s.state.feedback[0].actor, EXPERIENCE_OBSERVER_ACTOR);
  assert.equal(s.state.feedback[0].nodeId, 'exp-1');
  const recorded = s.ledger.listEvents({ lessonId: 'exp-1' }).events;
  assert.ok(recorded.some((event) => event.event === 'outcome_observed' && event.meta.enum === 'hurt'));
  const duplicate = s.observer.observeOutcome({ ...BASE, outcome: 'hurt', evidenceKind: 'correction', sourceRef: 'user:correction:3', observed: true });
  assert.equal(duplicate.telemetry.duplicate, true);
  assert.equal(s.state.feedback.length, 1);
});

test('observer stores no prompt/answer/body/confidence text and telemetry-off stops all writes', () => {
  const s = setup();
  const secret = 'SECRET-BODY-ANSWER-PROMPT-CONFIDENCE';
  s.observer.observeOutcome({ ...BASE, outcome: 'helped', evidenceKind: 'tool-result', sourceRef: 'tool:secret', observed: true, text: secret, prompt: secret, answer: secret, confidence: 0.99 });
  s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', ok: true, sessionId: 'attr-session', epoch: 'epoch-1', lessonId: 'exp-1', sourceRef: 'tool:secret2', text: secret });
  const listed = s.ledger.listEvents();
  const serialized = JSON.stringify(listed);
  for (const needle of [secret, 'SECRET-BODY', 'confidence', '"prompt"', '"answer"', '"text"']) assert.equal(serialized.includes(needle), false, needle);
  s.flags['experience.telemetry'] = false;
  const countBefore = s.state.feedback.length;
  assert.equal(s.observer.observeOutcome({ ...BASE, outcome: 'helped', evidenceKind: 'tool-result', sourceRef: 'tool:off', observed: true }).status, 'disabled');
  assert.equal(s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', ok: true, sessionId: 'attr-session', epoch: 'epoch-1', lessonId: 'exp-1', sourceRef: 'tool:off2' }).status, 'disabled');
  assert.equal(s.state.feedback.length, countBefore, 'disabled observer stops before recordOutcome');
  assert.deepEqual(s.ledger.listEvents(), { disabled: true, reason: 'experience.telemetry', events: [] });
});
