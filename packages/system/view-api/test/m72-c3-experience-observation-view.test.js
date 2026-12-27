// M7.2c3 experience trial observation read-only view tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ViewApi, ViewApiError, buildExperienceObservationView, EXPERIENCE_OBSERVATION_VERSION, EXPERIENCE_TRIAL_LABEL, EXPERIENCE_TRIAL_NOTICE } from '../src/index.js';

const NOW = 1_800_000_000_000;
function fixture({ trialOn = true, growthOn = false, telemetryOn = true } = {}) {
  const nodes = [
    { id: 'cand-1', typeId: 'experience.lesson', schemaVersion: 1, state: 'candidate', revision: 2, updatedAt: '2026-12-27T00:00:00.000Z', data: { title: 'Candidate one', text: 'SECRET-CANDIDATE-BODY', scope: 'tests', conditions: ['tests'] } },
    { id: 'active-1', typeId: 'experience.lesson', schemaVersion: 1, state: 'active', revision: 4, updatedAt: '2026-12-27T00:00:00.000Z', data: { title: 'Active one', text: 'SECRET-ACTIVE-BODY', scope: 'tests', conditions: ['tests'] } },
  ];
  const evidence = [
    { id: 'e1', nodeId: 'cand-1', stance: 'supports', independenceKey: 'k1', createdAt: '2026-12-27T00:00:00.000Z' },
    { id: 'e2', nodeId: 'cand-1', stance: 'contradicts', createdAt: '2026-12-27T00:00:00.000Z' },
  ];
  const feedback = [{ id: 'f1', nodeId: 'cand-1', outcome: 'helped', actor: 'observer' }];
  const events = [
    { schemaVersion: 1, lessonId: 'cand-1', sessionId: 's1', epoch: 'e1', stage: 'trial', event: 'recalled', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'test', sourceRefHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64), meta: { tier: 1 } },
    { schemaVersion: 1, lessonId: 'cand-1', sessionId: 's1', epoch: 'e1', stage: 'trial', event: 'used', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'test', sourceRefHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64), meta: { enum: 'tool-result', tier: 2 } },
    { schemaVersion: 1, lessonId: 'cand-1', sessionId: 's1', epoch: 'e1', stage: 'active', event: 'recalled', occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'test', sourceRefHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64), meta: { tier: 1 } },
  ];
  const graph = { listNodes: () => nodes };
  const governance = { listEvidence: () => evidence, listFeedback: () => feedback, listReviews: () => [], listRuns: () => [] };
  const switches = { snapshot: () => [ { id: 'experience.trial', enabled: trialOn }, { id: 'experience.growth', enabled: growthOn }, { id: 'experience.telemetry', enabled: telemetryOn } ] };
  const telemetry = { listEvents: () => telemetryOn ? ({ disabled: false, events }) : ({ disabled: true, reason: 'experience.telemetry', events: [] }) };
  return { graph, governance, switches, telemetry, nodes };
}

test('observation view lists only candidate trial rows with non-authoritative labels and notices', () => {
  const view = buildExperienceObservationView({ ...fixture(), now: () => NOW });
  assert.equal(view.version, EXPERIENCE_OBSERVATION_VERSION);
  assert.equal(view.readOnly, true);
  assert.equal(view.trial.stage, 'trial'); assert.equal(view.trial.authoritative, false); assert.equal(view.trial.effective, false);
  assert.equal(view.trial.label, EXPERIENCE_TRIAL_LABEL); assert.equal(view.trial.notice, EXPERIENCE_TRIAL_NOTICE);
  assert.equal(view.items.length, 1);
  const item = view.items[0];
  assert.equal(item.lessonId, 'cand-1'); assert.equal(item.state, 'candidate');
  assert.equal(item.stage, 'trial'); assert.equal(item.authoritative, false); assert.equal(item.effective, false);
  assert.equal(item.label, EXPERIENCE_TRIAL_LABEL); assert.equal(item.approvalRequired, false);
  assert.equal(view.items.some((row) => row.lessonId === 'active-1'), false, 'active lessons never enter the trial list');
});

test('trial switch off returns empty items with explicit disabled reason/notice', () => {
  const view = buildExperienceObservationView({ ...fixture({ trialOn: false }) });
  assert.deepEqual(view.items, []);
  assert.equal(view.trial.enabled, false); assert.equal(view.trial.disabled, true); assert.equal(view.trial.reason, 'experience.trial');
  assert.equal(view.trial.authoritative, false); assert.equal(view.trial.label, EXPERIENCE_TRIAL_LABEL);
});

test('growth switch state is reported separately and never implied by trial', () => {
  const off = buildExperienceObservationView({ ...fixture({ trialOn: true, growthOn: false }) });
  assert.equal(off.growth.enabled, false); assert.equal(off.growth.disabled, true); assert.equal(off.growth.reason, 'experience.growth');
  const on = buildExperienceObservationView({ ...fixture({ trialOn: true, growthOn: true }) });
  assert.equal(on.growth.enabled, true); assert.equal(on.growth.disabled, false); assert.equal(on.growth.reason, null);
  assert.equal(on.trial.authoritative, false);
});

test('exits expose supervision actions only and never verify/activate or approval buttons', () => {
  const view = buildExperienceObservationView({ ...fixture() });
  const actions = view.items[0].exits.map((entry) => entry.action);
  assert.deepEqual(actions, ['experience.weaken', 'experience.retire', 'experience.supersede']);
  assert.ok(view.items[0].exits.every((entry) => entry.kind === 'supervision'));
  assert.deepEqual(view.exits.map((entry) => entry.action), actions);
  assert.equal(view.approvalRequired, false); assert.equal(view.items[0].approvalRequired, false);
  const serialized = JSON.stringify(view);
  for (const forbidden of ['experience.verify', 'experience.activate', 'approve-button', 'promote-button']) assert.equal(serialized.includes(forbidden), false, forbidden);
  assert.ok(view.items[0].blockers.includes('unresolved-contradictions'));
  assert.ok(view.items[0].blockers.includes('insufficient-real-outcomes') === false, 'one real helped exists');
});

test('trial telemetry counts stay stage trial and telemetry-off yields null counts with disabled reason', () => {
  const on = buildExperienceObservationView({ ...fixture() });
  assert.equal(on.items[0].telemetry.stage, 'trial');
  assert.equal(on.items[0].telemetry.recalled, 1); assert.equal(on.items[0].telemetry.used, 1);
  const off = buildExperienceObservationView({ ...fixture({ telemetryOn: false }) });
  assert.equal(off.telemetry.disabled, true); assert.equal(off.telemetry.reason, 'experience.telemetry');
  assert.equal(off.items[0].telemetry.disabled, true); assert.equal(off.items[0].telemetry.recalled, null);
  assert.equal(off.items[0].telemetry.used, null);
});

test('observation DTO is frozen, read-only, validates options and exposes no bodies via ViewApi', () => {
  const f = fixture();
  const before = JSON.stringify(f.nodes);
  const view = buildExperienceObservationView({ ...f, options: { lessonId: 'cand-1' } });
  assert.equal(Object.isFrozen(view), true); assert.equal(Object.isFrozen(view.items), true); assert.equal(Object.isFrozen(view.items[0]), true);
  const serialized = JSON.stringify(view);
  assert.equal(serialized.includes('SECRET-CANDIDATE-BODY'), false); assert.equal(serialized.includes('SECRET-ACTIVE-BODY'), false);
  assert.equal(JSON.stringify(f.nodes), before);
  assert.throws(() => buildExperienceObservationView({ ...f, options: { bogus: 1 } }), TypeError);
  const api = new ViewApi({ graph: { listNodes: f.graph.listNodes, listEdges: () => [], listOutbox: () => [] }, governance: f.governance, switches: f.switches, now: () => NOW, experienceTelemetry: f.telemetry });
  assert.deepEqual(api.getView('experienceObservations', { limit: 1 }), api.experienceObservations({ limit: 1 }));
  assert.throws(() => api.experienceObservations({ limit: 0 }), (e) => e instanceof ViewApiError && e.code === 'VIEW_INVALID');
});
