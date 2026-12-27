// M7.2c1 pure-rule experience outcome observer tests (no LLM, no invented outcomes).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ExperienceOutcomeObserver, EXPERIENCE_OBSERVER_ACTOR } from '../src/index.js';
import { LessonUsageLedger } from '../../disclosure-gate/src/lesson-usage-ledger.js';
import { EXPERIENCE_TELEMETRY_EVENTS } from 'engram-contracts';

function setup({ telemetryOn = true, trialOn = true, nodes = {} } = {}) {
  const flags = { 'experience.telemetry': telemetryOn, 'experience.trial': trialOn };
  const switches = { isEnabled: (id) => flags[id] === true };
  const ledger = new LessonUsageLedger({ switches, now: () => 1_800_000_000_000 });
  const state = { feedback: [], ids: new Set(), nodes: { 'exp-1': { id: 'exp-1', state: 'active', revision: 1 }, 'cand-1': { id: 'cand-1', state: 'candidate', revision: 1 }, ...nodes } };
  const pack = {
    get: (id) => state.nodes[id],
    recordOutcome: (input) => {
      if (state.ids.has(input.id)) { const error = new Error('duplicate feedback'); error.code = 'GOVERNANCE_DUPLICATE'; throw error; }
      state.ids.add(input.id); state.feedback.push(input); return { feedback: input, node: state.nodes[input.nodeId] };
    },
  };
  const observer = new ExperienceOutcomeObserver({ pack, telemetry: ledger, switches, now: () => 1_800_000_000_000 });
  return { flags, switches, ledger, state, pack, observer };
}
const BASE = { sessionId: 'obs-session', epoch: 'epoch-1', lessonId: 'exp-1' };

test('observer producers cover used, outcome_observed and session_ended within the seven-event telemetry vocabulary', () => {
  assert.deepEqual([...EXPERIENCE_TELEMETRY_EVENTS], ['recalled', 'opened', 'read', 'used', 'outcome_observed', 'session_ended', 'weakened_signal']);
  const s = setup();
  s.ledger.append({ schemaVersion: 1, lessonId: 'exp-1', sessionId: 'obs-session', epoch: 'epoch-1', stage: 'active', event: 'recalled', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'disclosure-gate.semantic-card', sourceRefHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64), meta: { tier: 1 } });
  s.ledger.append({ schemaVersion: 1, lessonId: 'exp-1', sessionId: 'obs-session', epoch: 'epoch-1', stage: 'active', event: 'opened', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'disclosure-gate.open', sourceRefHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64), meta: { tier: 2 } });
  s.ledger.append({ schemaVersion: 1, lessonId: 'exp-1', sessionId: 'obs-session', epoch: 'epoch-1', stage: 'active', event: 'read', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'disclosure-gate.read', sourceRefHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64), meta: { tier: 3 } });
  const used = s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', ok: true, sessionId: 'obs-session', epoch: 'epoch-1', lessonId: 'exp-1', sourceRef: 'tool:result:1' });
  assert.equal(used.recorded, true);
  const outcome = s.observer.observeOutcome({ ...BASE, outcome: 'helped', evidenceKind: 'tool-result', sourceRef: 'tool:result:1', observed: true });
  assert.equal(outcome.recorded, true);
  const ended = s.observer.sessionEnded({ sessionId: 'obs-session' });
  assert.ok(ended.events.length >= 1);
  const events = s.ledger.listEvents({ lessonId: 'exp-1' }).events.map((event) => event.event);
  for (const name of ['recalled', 'opened', 'read', 'used', 'outcome_observed', 'session_ended']) assert.ok(events.includes(name), name);
  assert.equal(s.state.feedback.length, 1);
  assert.equal(s.state.feedback[0].actor, EXPERIENCE_OBSERVER_ACTOR);
});

test('used and session_ended require real observed tool results and a real touched session', () => {
  const s = setup();
  const missing = s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', ok: true, sessionId: 'obs-session' });
  assert.equal(missing.status, 'unknown');
  assert.equal(missing.recorded, false);
  const failed = s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', ok: false, isError: true, sessionId: 'obs-session', epoch: 'epoch-1', lessonId: 'exp-1', sourceRef: 'tool:result:2' });
  assert.equal(failed.recorded, false);
  const unsupported = s.observer.observeToolResult({ kind: 'tool.result', toolName: 'bash', ok: true, sessionId: 'obs-session', epoch: 'epoch-1', lessonId: 'exp-1', sourceRef: 'tool:result:3' });
  assert.equal(unsupported.recorded, false);
  const ended = s.observer.sessionEnded({ sessionId: 'never-recalled-session' });
  assert.equal(ended.status, 'noop');
  assert.equal(ended.recorded, false);
  assert.equal(s.ledger.listEvents({ lessonId: 'exp-1' }).events.length, 0);
  const trial = s.observer.observeToolResult({ kind: 'tool.result', toolName: 'engram_read', ok: true, sessionId: 'obs-session', epoch: 'epoch-1', lessonId: 'cand-1', sourceRef: 'tool:result:4' });
  assert.equal(trial.recorded, true);
  assert.equal(trial.events[0].stage, 'trial');
});

test('model self-description and outcome claims never produce helped or hurt', () => {
  const s = setup();
  for (const input of [
    { actorRole: 'assistant', outcome: 'helped', evidenceKind: 'tool-result', sourceRef: 'assistant:text', observed: true, ...BASE },
    { kind: 'assistant.message', outcome: 'hurt', sessionId: 'obs-session', epoch: 'epoch-1', lessonId: 'exp-1', sourceRef: 'assistant:text' },
    { selfReported: true, outcome: 'helped', evidenceKind: 'tool-result', sourceRef: 'self', observed: true, ...BASE },
  ]) {
    const result = s.observer.observeOutcome(input);
    assert.equal(result.recorded, false);
    assert.equal(result.status, 'unknown');
  }
  assert.equal(s.state.feedback.length, 0);
  assert.equal(s.ledger.listEvents({ lessonId: 'exp-1' }).events.length, 0);
});

test('unknown, neutral and evidence-less outcomes are not guessed; out-of-evidence claims are noop', () => {
  const s = setup();
  const unknown = s.observer.observeOutcome({ ...BASE, outcome: 'unknown' });
  assert.equal(unknown.status, 'unknown'); assert.equal(unknown.recorded, false);
  const neutral = s.observer.observeOutcome({ ...BASE, outcome: 'neutral', evidenceKind: 'tool-result', sourceRef: 'tool:5', observed: true });
  assert.equal(neutral.status, 'noop'); assert.equal(neutral.recorded, false);
  const noEvidence = s.observer.observeOutcome({ ...BASE, outcome: 'helped' });
  assert.equal(noEvidence.status, 'unknown'); assert.equal(noEvidence.recorded, false);
  const noRef = s.observer.observeOutcome({ ...BASE, outcome: 'hurt', evidenceKind: 'tool-result', observed: true });
  assert.equal(noRef.recorded, false);
  assert.equal(s.state.feedback.length, 0);
  assert.equal(s.ledger.listEvents({ lessonId: 'exp-1' }).events.length, 0);
});

test('observer writes are idempotent and never store prompt, answer or body text', () => {
  const s = setup();
  const input = { ...BASE, outcome: 'helped', evidenceKind: 'tool-result', sourceRef: 'tool:result:7', observed: true };
  const first = s.observer.observeOutcome(input);
  const second = s.observer.observeOutcome(input);
  assert.equal(first.recorded, true);
  assert.equal(second.telemetry.duplicate, true);
  assert.equal(s.state.feedback.length, 1, 'duplicate feedback id is ignored');
  assert.equal(s.ledger.listEvents({ lessonId: 'exp-1' }).events.filter((event) => event.event === 'outcome_observed').length, 1);
  const ended1 = s.observer.sessionEnded({ sessionId: 'obs-session' });
  const ended2 = s.observer.sessionEnded({ sessionId: 'obs-session' });
  assert.equal(ended1.recorded, true);
  assert.equal(ended2.recorded, false, 'session_ended dedupe key is idempotent');
  const listed = s.ledger.listEvents({ lessonId: 'exp-1' }).events;
  const serialized = JSON.stringify(listed);
  for (const forbidden of ['PROMPT-BODY', 'ANSWER-BODY', 'confidence', '"prompt"', '"answer"']) assert.equal(serialized.includes(forbidden), false, forbidden);
  for (const event of listed) assert.equal(Object.keys(event).every((key) => ['schemaVersion', 'lessonId', 'sessionId', 'epoch', 'stage', 'event', 'occurredAt', 'sourceKind', 'sourceRefHash', 'evidenceHash', 'meta'].includes(key)), true);
  s.flags['experience.telemetry'] = false;
  assert.equal(s.observer.observeOutcome(input).status, 'disabled');
  assert.deepEqual(s.ledger.listEvents({ lessonId: 'exp-1' }), { disabled: true, reason: 'experience.telemetry', events: [] });
});
