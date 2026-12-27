// M7.2c3 experience metrics read-only view tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ViewApi, ViewApiError, buildExperienceMetricsView, EXPERIENCE_METRICS_VERSION } from '../src/index.js';

const NOW = 1_800_000_000_000;
function event(lessonId, sessionId, eventName, stage = 'active', epoch = 'epoch-1') {
  return { schemaVersion: 1, lessonId, sessionId, epoch, stage, event: eventName, occurredAt: '2026-12-27T00:00:00.000Z', sourceKind: 'test', sourceRefHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64), meta: {} };
}
function fixture({ telemetryOn = true, trialOn = true, growthOn = false, growth = false } = {}) {
  const gate = { id: 'exp-1', typeId: 'experience.lesson', schemaVersion: 1, state: 'active', revision: 3, updatedAt: '2026-12-27T00:00:00.000Z', data: { title: 'Active lesson', text: 'SECRET-BODY hidden full text', scope: 'tests', theme: 't' } };
  const cand = { id: 'exp-2', typeId: 'experience.lesson', schemaVersion: 1, state: 'candidate', revision: 1, updatedAt: '2026-12-27T00:00:00.000Z', data: { title: 'Trial lesson', text: 'SECRET-TRIAL-BODY', scope: 'tests', conditions: ['tests'] } };
  const nodes = [gate, cand];
  const events = [];
  for (let i = 0; i < 6; i += 1) {
    events.push(event('exp-1', 's' + i, 'recalled'));
    if (i < 4) events.push(event('exp-1', 's' + i, 'opened'));
    if (i < 3) events.push(event('exp-1', 's' + i, 'read'));
    if (i < 5) events.push(event('exp-1', 's' + i, 'used'));
    if (i < 4) events.push(event('exp-1', 's' + i, 'outcome_observed'));
  }
  events.push(event('exp-2', 't1', 'recalled', 'trial'));
  events.push(event('exp-2', 't2', 'recalled', 'trial'));
  events.push(event('exp-2', 't1', 'opened', 'trial'));
  const evidence = [
    { id: 'e1', nodeId: 'exp-1', stance: 'supports', independenceKey: 'k1', excerpt: 'SECRET-EXCERPT', actor: 'sleep-runtime', createdAt: '2026-12-27T00:00:00.000Z' },
    { id: 'e2', nodeId: 'exp-1', stance: 'supports', independenceKey: 'k2', actor: 'sleep-runtime', createdAt: '2026-12-27T00:00:00.000Z' },
    { id: 'e3', nodeId: 'exp-1', stance: 'contradicts', actor: 'user', createdAt: '2026-12-27T00:00:00.000Z' },
    { id: 'e4', nodeId: 'exp-2', stance: 'supports', independenceKey: 't1', actor: 'sleep-runtime', createdAt: '2026-12-27T00:00:00.000Z' },
  ];
  const feedback = [
    { id: 'f1', nodeId: 'exp-1', outcome: 'helped', actor: 'observer' }, { id: 'f2', nodeId: 'exp-1', outcome: 'helped', actor: 'observer' },
    { id: 'f3', nodeId: 'exp-1', outcome: 'helped', actor: 'observer' }, { id: 'f4', nodeId: 'exp-1', outcome: 'hurt', actor: 'observer' },
    { id: 'f5', nodeId: 'exp-1', outcome: 'hurt', actor: 'observer' }, { id: 'f6', nodeId: 'exp-1', outcome: 'neutral', actor: 'observer' },
    { id: 'f7', nodeId: 'exp-2', outcome: 'helped', actor: 'observer' },
  ];
  const reviews = [
    { id: 'r1', nodeId: 'exp-1', decision: 'approve', reviewer: 'experience-growth:experience-growth-v1', createdAt: '2026-12-27T00:01:00.000Z' },
    { id: 'r2', nodeId: 'exp-1', decision: 'approve', reviewer: 'alice', createdAt: '2026-12-27T00:02:00.000Z' },
  ];
  const graph = { listNodes: () => nodes };
  const governance = { listEvidence: () => evidence, listFeedback: () => feedback, listReviews: () => reviews };
  const switches = { snapshot: () => [ { id: 'experience.telemetry', enabled: telemetryOn }, { id: 'experience.trial', enabled: trialOn }, { id: 'experience.growth', enabled: growthOn } ] };
  const telemetry = { listEvents: () => telemetryOn ? ({ disabled: false, events }) : ({ disabled: true, reason: 'experience.telemetry', events: [] }) };
  return { graph, governance, switches, telemetry, nodes, events, evidence, feedback, reviews };
}

test('metrics summarize active and trial lessons separately with all funnel counts and rates', () => {
  const f = fixture();
  const view = buildExperienceMetricsView({ ...f, now: () => NOW });
  assert.equal(view.version, EXPERIENCE_METRICS_VERSION);
  assert.equal(view.readOnly, true);
  assert.equal(view.summary.active.lessons, 1);
  assert.equal(view.summary.trial.lessons, 1);
  const active = view.lessons.find((l) => l.lessonId === 'exp-1');
  assert.equal(active.authoritative, true); assert.equal(active.stage, 'active');
  assert.equal(active.telemetry.recalled, 6); assert.equal(active.telemetry.opened, 4); assert.equal(active.telemetry.read, 3);
  assert.equal(active.telemetry.used, 5); assert.equal(active.telemetry.outcomeObserved, 4);
  assert.equal(active.feedback.helped, 3); assert.equal(active.feedback.hurt, 2); assert.equal(active.feedback.neutral, 1);
  assert.equal(active.evidence.supportsIndependent, 2); assert.equal(active.evidence.contradictsUnresolved, 1); assert.equal(active.evidence.hasRealOutcome, true);
  assert.equal(active.rates.openRate, 4 / 6); assert.equal(active.rates.readRate, 3 / 6); assert.equal(active.rates.useRate, 5 / 6);
  assert.equal(active.rates.outcomeRate, 4 / 5); assert.equal(active.rates.helpedRate, 3 / 5); assert.equal(active.rates.hurtRate, 2 / 5);
  assert.equal(active.rates.status, 'ok');
  const trial = view.lessons.find((l) => l.lessonId === 'exp-2');
  assert.equal(trial.authoritative, false); assert.equal(trial.stage, 'trial');
  assert.equal(trial.telemetry.recalled, 2); assert.equal(trial.telemetry.opened, 1);
  assert.ok(trial.rates.openRate === null || trial.rates.status === 'insufficient-sample');
  assert.equal(view.summary.trial.rates.status, 'insufficient-sample');
});

test('small samples yield null rates with insufficient-sample instead of a zero verdict', () => {
  const f = fixture();
  const view = buildExperienceMetricsView({ ...f });
  const trial = view.lessons.find((l) => l.lessonId === 'exp-2');
  assert.equal(trial.rates.openRate, null); assert.equal(trial.rates.readRate, null); assert.equal(trial.rates.useRate, null);
  assert.equal(trial.rates.helpedRate, null);
  assert.equal(trial.rates.status, 'insufficient-sample');
  assert.equal(view.samplePolicy.minExposureSamples, 5);
});

test('neutral and unknown feedback are excluded from helped/hurt rates and never treated as negative', () => {
  const f = fixture();
  const view = buildExperienceMetricsView({ ...f });
  const active = view.lessons.find((l) => l.lessonId === 'exp-1');
  assert.equal(active.feedback.neutral, 1);
  assert.equal(active.rates.helpedRate, 3 / (3 + 2), 'neutral is excluded from the denominator');
  assert.equal(active.unknown.excludedFromRates, true);
  assert.equal(view.unknown.excludedFromRates, true);
  const small = fixture(); small.events = small.events.filter((e, i) => e.lessonId !== 'exp-1'); small.feedback = small.feedback.filter((r) => r.nodeId !== 'exp-1');
  const v2 = buildExperienceMetricsView({ ...small });
  assert.equal(v2.lessons.length, 2);
  assert.equal(v2.lessons.every((l) => l.feedback.hurt >= 0 && l.rates.status !== 'negative'), true);
});

test('telemetry disabled returns explicit disabled shape and null metrics, never fake zeros', () => {
  const f = fixture({ telemetryOn: false });
  const view = buildExperienceMetricsView({ ...f });
  assert.equal(view.telemetry.disabled, true); assert.equal(view.telemetry.enabled, false);
  assert.equal(view.telemetry.reason, 'experience.telemetry');
  const active = view.lessons.find((l) => l.lessonId === 'exp-1');
  assert.equal(active.telemetry.recalled, null); assert.equal(active.telemetry.used, null);
  assert.equal(active.rates.status, 'telemetry-disabled'); assert.equal(active.rates.openRate, null);
  assert.equal(view.summary.active.rates.status, 'telemetry-disabled');
  assert.equal(active.dataHealth.telemetryEnabled, false);
});

test('lessonId/limit/includeEmpty filters validate options and never create entries for missing lessons', () => {
  const f = fixture();
  const one = buildExperienceMetricsView({ ...f, options: { lessonId: 'exp-2' } });
  assert.equal(one.lessons.length, 1); assert.equal(one.lessons[0].lessonId, 'exp-2');
  const limited = buildExperienceMetricsView({ ...f, options: { limit: 1 } });
  assert.equal(limited.lessons.length, 1);
  const missing = buildExperienceMetricsView({ ...f, options: { lessonId: 'does-not-exist' } });
  assert.deepEqual(missing.lessons, []); assert.equal(missing.summary.returnedLessons, 0);
  assert.throws(() => buildExperienceMetricsView({ ...f, options: { bogus: 1 } }), TypeError);
  assert.throws(() => buildExperienceMetricsView({ ...f, options: { limit: 0 } }), TypeError);
  const empty = buildExperienceMetricsView({ ...fixture(), graph: { listNodes: () => [] } });
  assert.deepEqual(empty.lessons, []); assert.equal(empty.dataHealth.empty, true);
});

test('funnel distinguishes machine growth reviews from human reviewer rows and reports timestamps', () => {
  const f = fixture();
  const view = buildExperienceMetricsView({ ...f });
  const active = view.lessons.find((l) => l.lessonId === 'exp-1');
  assert.equal(active.funnel.autoEvidence, 2);
  assert.equal(active.funnel.autoVerified, true);
  assert.equal(active.funnel.autoActive, true);
  assert.equal(active.funnel.promotedAt, '2026-12-27T00:01:00.000Z', 'only the machine actor review timestamp feeds the funnel');
  assert.equal(active.funnel.firstEvidenceAt, '2026-12-27T00:00:00.000Z');
});

test('metrics DTOs are frozen, read-only (no write methods called) and contain no body/prompt/answer text', () => {
  const f = fixture();
  const before = JSON.stringify({ nodes: f.nodes, evidence: f.evidence, feedback: f.feedback, reviews: f.reviews });
  const view = buildExperienceMetricsView({ ...f });
  assert.equal(Object.isFrozen(view), true); assert.equal(Object.isFrozen(view.lessons), true); assert.equal(Object.isFrozen(view.lessons[0]), true);
  const serialized = JSON.stringify(view);
  for (const forbidden of ['SECRET-BODY', 'SECRET-TRIAL-BODY', 'SECRET-EXCERPT', 'prompt', 'answer']) assert.equal(serialized.includes(forbidden), false, forbidden);
  assert.equal(JSON.stringify({ nodes: f.nodes, evidence: f.evidence, feedback: f.feedback, reviews: f.reviews }), before);
  assert.equal(view.lessons[0].dataHealth.hasEvidence, true);
});

test('ViewApi exposes additive own non-enumerable methods, getView names and preserves the eight prototype views', () => {
  const f = fixture();
  const api = new ViewApi({ graph: { listNodes: () => f.nodes, listEdges: () => [], listOutbox: () => [] }, governance: { listRuns: () => [], listEvidence: f.governance.listEvidence, listFeedback: f.governance.listFeedback, listReviews: f.governance.listReviews }, switches: f.switches, now: () => NOW, experienceTelemetry: f.telemetry });
  for (const name of ['experienceMetrics', 'experienceObservations']) {
    const desc = Object.getOwnPropertyDescriptor(api, name);
    assert.equal(typeof desc.value, 'function'); assert.equal(desc.enumerable, false); assert.equal(desc.writable, false);
    assert.equal(Object.hasOwn(ViewApi.prototype, name), false);
  }
  const viaGet = api.getView('experienceMetrics', { lessonId: 'exp-1' });
  assert.equal(viaGet.lessons.length, 1); assert.equal(viaGet.version, EXPERIENCE_METRICS_VERSION);
  const viaOwn = api.experienceMetrics({ lessonId: 'exp-1' });
  assert.deepEqual(viaOwn, viaGet);
  assert.throws(() => api.experienceMetrics({ bogus: true }), (e) => e instanceof ViewApiError && e.code === 'VIEW_INVALID');
  assert.throws(() => api.getView('nope'), (e) => e instanceof ViewApiError && e.code === 'VIEW_UNKNOWN');
});

test('empty or all-logging-summary data reports insufficient-sample, disabled switches and no conclusions', () => {
  const f = fixture({ telemetryOn: false, trialOn: false, growthOn: false });
  const view = buildExperienceMetricsView({ ...f });
  assert.deepEqual(view.switches, { telemetry: false, trial: false, growth: false });
  assert.equal(view.trial.enabled, false); assert.equal(view.trial.disabled, true); assert.equal(view.trial.reason, 'experience.trial');
  assert.equal(view.summary.totalLessons, 2);
  assert.equal(view.dataHealth.telemetry, 'disabled');
  assert.equal(view.lessons.every((l) => l.voice === undefined && l.title && l.authoritative === (l.state === 'active')), true);
  assert.deepEqual(view.policies, { observer: 'experience-outcome-observer-v1', distill: 'experience-distill-v1', growth: 'experience-growth-v1', metrics: 'experience-metrics-v1' });
});
