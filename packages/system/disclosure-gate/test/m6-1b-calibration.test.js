// M6-1b: conservative shadow-only calibration diagnostics, gap registry and v1 opt-in integration.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { contentFsPlugin } from '../../content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { indexEnginePlugin } from '../../index-engine/src/index.js';
import { DISCLOSURE_GATE_SERVICE, disclosureGatePlugin } from '../src/index.js';
import { QUERY_PLANNER_ABSTAIN_CODE } from '../src/query-planner.js';
import {
  RELEVANCE_CALIBRATION_ACTIONS, RELEVANCE_CALIBRATION_BASELINE, RELEVANCE_CALIBRATION_DEFAULTS,
  RELEVANCE_CALIBRATION_DIAGNOSTIC_LIMITS, RELEVANCE_CALIBRATION_GAPS, RELEVANCE_CALIBRATION_MODES,
  RELEVANCE_CALIBRATION_VERSION, buildRelevanceCalibrationDiagnostic,
} from '../src/relevance-calibration.js';

const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const GAP_IDS = [
  'selection.margin', 'selection.second-card-0.8', 'selection.structural-anchors', 'selection.correction-veto',
  'selection.trusted-calibration-profile', 'graph.activation-decay', 'heat.recall-rerank', 'fusion.rrf-diversity',
];

async function boot(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m6-1b-calibration-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  for (const [plugin, options] of [
    [sqliteStorePlugin, { dataRoot: root }], [contentFsPlugin, { dataRoot: root }], [schemaRegistryPlugin], [gamGraphPlugin],
    [writeGatePlugin], [governancePlugin], [featureSwitchHubPlugin], [memoryPackPlugin], [embeddingLocalPlugin], [indexEnginePlugin],
    [disclosureGatePlugin, { ...config, provider: undefined }],
  ]) await kernel.plugin(plugin, options).whenReady();
  return {
    kernel, root, switches: kernel.ctx.get('featureSwitches'), graph: kernel.ctx.get('gamGraph'),
    memory: kernel.ctx.get('memoryPack'), index: kernel.ctx.get('indexEngine'),
    disclosure: kernel.ctx.get(DISCLOSURE_GATE_SERVICE),
  };
}

function activeMemory(b, text, extra = {}) {
  const node = b.memory.capture({ text, ...extra });
  return b.memory.promote({ nodeId: node.id, expectedRevision: node.revision, reviewer: 'fixture' });
}

function observeUser(b, text, seq) {
  return b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text, seq });
}

function ctx(overrides = {}) {
  return { sessionId: 'm6-1b-calibration-session', turnId: 'turn-1', contextEpoch: 'epoch-1', ...overrides };
}

function instrumentIndex(b) {
  const calls = { search: 0, searchLexical: 0, searchSemantic: 0, expandNeighbors: 0 };
  for (const name of Object.keys(calls)) {
    if (typeof b.index[name] !== 'function') continue;
    const original = b.index[name];
    b.index[name] = function (...args) { calls[name] += 1; return original.apply(this, args); };
  }
  return calls;
}

async function runInformativeScenario(t, { profile = undefined, diagnostic = undefined } = {}) {
  const base = { now: () => 1_800_000_000_000, secret: 'm6-1b-calibration-secret' };
  const b = await boot(t, profile === undefined ? base : { ...base, queryPlannerProfile: profile });
  activeMemory(b, 'zanzibar protocol details in memory', { title: 'Zanzibar notes' });
  b.index.rebuild();
  observeUser(b, 'zanzibar protocol details in memory', 1);
  const calls = instrumentIndex(b);
  const before = b.disclosure.budgetStatus(ctx());
  const card = diagnostic === undefined ? b.disclosure.semanticCard(ctx()) : b.disclosure.semanticCard(ctx(), undefined, diagnostic);
  const after = b.disclosure.budgetStatus(ctx());
  return { b, calls, before, after, card };
}

function withoutCalibration(card) {
  const { calibration, ...core } = card;
  return core;
}

function comparableCard(card) {
  // Node ids, refs, card ids and message refs are necessarily random across independent boots.
  // Compare semantic output after aliasing only those generated values; calibration is omitted.
  const refAliases = new Map(card.refs.map((ref, index) => [ref, '<ref-' + index + '>']));
  const nodeAliases = new Map(card.materials.map((material, index) => [material.nodeId, '<node-' + index + '>']));
  const normalizeString = (value) => {
    let out = value;
    for (const [ref, alias] of refAliases) out = out.split(ref).join(alias);
    return out;
  };
  const visit = (value, key = '') => {
    if (typeof value === 'string') {
      if (key === 'nodeId' || key === 'duplicateOf') return nodeAliases.get(value) ?? value;
      if (card.cardId !== null && value === card.cardId) return '<cardId>';
      return normalizeString(value);
    }
    if (Array.isArray(value)) return value.map((item) => visit(item));
    if (value && typeof value === 'object') {
      const out = {};
      for (const [name, nested] of Object.entries(value)) {
        if (name === 'calibration') continue;
        out[name] = visit(nested, name);
      }
      return out;
    }
    return value;
  };
  return visit(card);
}

test('M6-1b defaults are frozen shadow-only declarations with no active numeric policy parameter', () => {
  assert.equal(RELEVANCE_CALIBRATION_VERSION, 'm6-relevance-calibration-v1');
  assert.equal(RELEVANCE_CALIBRATION_BASELINE, 'm3c-v1');
  assert.deepEqual(RELEVANCE_CALIBRATION_MODES, { SHADOW: 'shadow' });
  assert.deepEqual(RELEVANCE_CALIBRATION_ACTIONS, { ABSTAIN: 'abstain' });
  assert.ok(Object.isFrozen(RELEVANCE_CALIBRATION_DEFAULTS));
  assert.ok(Object.isFrozen(RELEVANCE_CALIBRATION_MODES));
  assert.ok(Object.isFrozen(RELEVANCE_CALIBRATION_ACTIONS));
  assert.ok(Object.isFrozen(RELEVANCE_CALIBRATION_DIAGNOSTIC_LIMITS));
  assert.deepEqual(RELEVANCE_CALIBRATION_DEFAULTS, {
    version: 'm6-relevance-calibration-v1',
    mode: 'shadow',
    baseline: 'm3c-v1',
    applied: false,
    calibrated: false,
    shadowAction: 'abstain',
    shadowReason: 'uncalibrated-shadow-only',
    statusSocialGate: 'defer-to-planner',
  });
  assert.equal(Object.values(RELEVANCE_CALIBRATION_DEFAULTS).some((value) => typeof value === 'number'), false);
  for (const banned of ['minMargin', 'margin', 'strongProbability', 'acceptProbability', 'rejectProbability', 'halfLifeMs', 'weights', 'maxWeight', 'expansionDecay', 'relationWeights', 'calibratedProfile']) {
    assert.equal(hasOwn(RELEVANCE_CALIBRATION_DEFAULTS, banned), false, 'no active legacy parameter: ' + banned);
  }

  assert.ok(Object.isFrozen(RELEVANCE_CALIBRATION_GAPS));
  assert.equal(RELEVANCE_CALIBRATION_GAPS.length, 8);
  assert.deepEqual(RELEVANCE_CALIBRATION_GAPS.map((gap) => gap.id), GAP_IDS);
  assert.deepEqual(RELEVANCE_CALIBRATION_DIAGNOSTIC_LIMITS, { maxEligibleCandidates: 10, maxGraphDecay: 1, maxRecallHeat: 1000000 });
  for (const gap of RELEVANCE_CALIBRATION_GAPS) {
    assert.ok(Object.isFrozen(gap));
    assert.deepEqual(Object.keys(gap).sort(), ['applied', 'id', 'status', 'summary']);
    assert.equal(gap.status, 'uncalibrated');
    assert.equal(gap.applied, false);
    assert.ok(gap.summary.length > 0);
    assert.equal(Object.values(gap).some((value) => typeof value === 'number'), false, 'gap registration must not carry a numeric prior');
  }
  assert.equal(typeof buildRelevanceCalibrationDiagnostic, 'function');
});

test('shadow diagnostic is total, deterministic and never claims calibrated selection or echoes raw input', () => {
  const diagnostic = buildRelevanceCalibrationDiagnostic();
  assert.ok(Object.isFrozen(diagnostic));
  assert.equal(diagnostic.version, RELEVANCE_CALIBRATION_VERSION);
  assert.equal(diagnostic.mode, 'shadow');
  assert.equal(diagnostic.baseline, 'm3c-v1');
  assert.equal(diagnostic.applied, false);
  assert.equal(diagnostic.calibrated, false);
  assert.equal(diagnostic.planStatus, 'unknown');
  assert.equal(diagnostic.statusSocialGate, 'defer-to-planner');
  assert.equal(diagnostic.shadowAction, 'abstain');
  assert.equal(diagnostic.shadowReason, 'uncalibrated-shadow-only');
  assert.equal(diagnostic.eligibleCandidates, 0);
  assert.equal(diagnostic.shadowSelectedCandidates, 0);
  assert.equal(diagnostic.graphDecay, null);
  assert.equal(diagnostic.recallHeat, null);
  assert.equal(diagnostic.graphDecayApplied, false);
  assert.equal(diagnostic.recallHeatApplied, false);
  assert.strictEqual(diagnostic.gaps, RELEVANCE_CALIBRATION_GAPS);
  assert.deepEqual(buildRelevanceCalibrationDiagnostic({}), diagnostic);
  assert.deepEqual(buildRelevanceCalibrationDiagnostic({ unknownField: 'ignored' }), diagnostic);
  for (const malformed of [null, 'text', 7, true, [], [1, 2], () => {}]) assert.deepEqual(buildRelevanceCalibrationDiagnostic(malformed), diagnostic);

  const upstream = buildRelevanceCalibrationDiagnostic({ planStatus: 'abstain', plannerAbstain: true });
  assert.equal(upstream.applied, false);
  assert.equal(upstream.calibrated, false);
  assert.equal(upstream.planStatus, 'abstain');
  assert.equal(upstream.statusSocialGate, 'blocked-by-planner-abstain');
  assert.equal(upstream.shadowReason, 'upstream-planner-abstain');
  assert.equal(upstream.shadowAction, 'abstain');
  assert.equal(upstream.eligibleCandidates, 0);
  assert.equal(upstream.shadowSelectedCandidates, 0);

  const secret = 'RAW-DIAGNOSTIC-MUST-NOT-ECHO';
  for (const count of [-10, -0, 0, 0.9, 1, 3.9, 10, 11, 999999, NaN, Infinity, -Infinity, '3', {}, [3], true, null, 3n]) {
    const result = buildRelevanceCalibrationDiagnostic({ planStatus: 'ok', candidateCount: count, raw: secret, query: secret });
    assert.ok(Number.isInteger(result.eligibleCandidates));
    assert.ok(result.eligibleCandidates >= 0 && result.eligibleCandidates <= 10);
    assert.equal(JSON.stringify(result).includes(secret), false);
  }
  assert.equal(buildRelevanceCalibrationDiagnostic({ candidateCount: 3.9 }).eligibleCandidates, 3);
  assert.equal(buildRelevanceCalibrationDiagnostic({ candidateCount: 999999 }).eligibleCandidates, 10);
  const weirdStatus = buildRelevanceCalibrationDiagnostic({ planStatus: secret });
  assert.equal(weirdStatus.planStatus, 'unknown');
  assert.equal(JSON.stringify(weirdStatus).includes(secret), false);
});

test('graph decay and recall-heat inputs pass only as finite bounded diagnostic scalars, never as raw values', () => {
  const graphCases = [[0, 0], [-0, 0], [0.37, 0.37], [1, 1], [-0.0001, null], [1.0001, null], [2, null], [NaN, null], [Infinity, null], [-Infinity, null], [1e100, null], ['0.5', null], [{ value: 0.5 }, null], [[0.5], null], [true, null], [null, null], [undefined, null], [0n, null]];
  for (const [input, expected] of graphCases) {
    const result = buildRelevanceCalibrationDiagnostic({ planStatus: 'ok', graphDecay: input });
    assert.equal(result.graphDecay, expected, 'graphDecay input ' + String(input));
    assert.equal(result.recallHeat, null);
    assert.equal(result.graphDecayApplied, false);
    assert.equal(result.recallHeatApplied, false);
    assert.equal(result.applied, false);
    assert.equal(result.shadowAction, 'abstain');
    assert.ok(result.graphDecay === null || typeof result.graphDecay === 'number');
  }
  const heatCases = [[0, 0], [-0, 0], [0.5, 0.5], [2.5, 2.5], [5, 5], [1000000, 1000000], [-0.0001, null], [1000000.01, null], [Number.MAX_SAFE_INTEGER, null], [NaN, null], [Infinity, null], [-Infinity, null], ['2.5', null], [{ value: 2.5 }, null], [[2.5], null], [true, null], [null, null], [undefined, null], [0n, null]];
  for (const [input, expected] of heatCases) {
    const result = buildRelevanceCalibrationDiagnostic({ planStatus: 'ok', recallHeat: input });
    assert.equal(result.recallHeat, expected, 'recallHeat input ' + String(input));
    assert.equal(result.graphDecay, null);
    assert.equal(result.graphDecayApplied, false);
    assert.equal(result.recallHeatApplied, false);
    assert.equal(result.applied, false);
    assert.equal(result.shadowAction, 'abstain');
    assert.ok(result.recallHeat === null || typeof result.recallHeat === 'number');
  }
  const secret = 'SCALAR-OBJECT-MUST-NOT-LEAK';
  const both = buildRelevanceCalibrationDiagnostic({ planStatus: 'ok', graphDecay: 0.25, recallHeat: 2.5, raw: { secret } });
  assert.equal(both.graphDecay, 0.25);
  assert.equal(both.recallHeat, 2.5);
  assert.equal(Object.values(both).some((value) => typeof value === 'object' && value !== null && value !== RELEVANCE_CALIBRATION_GAPS), false);
  assert.equal(JSON.stringify(both).includes(secret), false);
  assert.equal(both.applied, false);
  assert.equal(both.calibrated, false);
});

test('default off adds no calibration property and supplied diagnostic inputs have zero effect on card, calls or ledger', async (t) => {
  const plain = await runInformativeScenario(t);
  const withInputs = await runInformativeScenario(t, { profile: 'off', diagnostic: { graphDecay: 0.5, recallHeat: 2.5, raw: 'OFF-DIAGNOSTIC-SECRET' } });
  for (const run of [plain, withInputs]) {
    assert.equal(run.card.status, 'ok');
    assert.equal(run.card.selectionVersion, 'm3c-v1');
    assert.equal(run.card.injected, true);
    assert.equal(run.card.tier, 1);
    assert.ok(run.card.materials.length >= 1);
    assert.ok(run.card.tokens > 0);
    assert.equal(hasOwn(run.card, 'calibration'), false, 'off result must have no calibration property');
    assert.equal(hasOwn(run.card, 'graphDecay'), false);
    assert.equal(hasOwn(run.card, 'recallHeat'), false);
    assert.equal(Object.values(run.calls).reduce((sum, count) => sum + count, 0) > 0, true);
    assert.equal(run.calls.expandNeighbors, 0);
    assert.notDeepEqual(run.after, run.before);
  }
  assert.deepEqual(comparableCard(withInputs.card), comparableCard(plain.card));
  assert.deepEqual(withInputs.calls, plain.calls);
  assert.deepEqual(withInputs.before, plain.before);
  assert.deepEqual(withInputs.after, plain.after);
  assert.equal(JSON.stringify(withInputs.card).includes('OFF-DIAGNOSTIC-SECRET'), false);
});

test('v1 informative path attaches bounded shadow calibration without changing M3c selection, evidence, calls or ledger', async (t) => {
  const plain = await runInformativeScenario(t, { profile: 'v1' });
  const withInputs = await runInformativeScenario(t, { profile: 'v1', diagnostic: { graphDecay: 0.5, recallHeat: 2.5, raw: 'DIAGNOSTIC-RAW-SECRET' } });
  assert.equal(withInputs.card.status, 'ok');
  assert.equal(withInputs.card.selectionVersion, 'm3c-v1');
  assert.equal(withInputs.card.injected, true);
  assert.ok(withInputs.card.materials.length >= 1);
  assert.ok(withInputs.card.tokens > 0);
  assert.equal(Object.values(plain.calls).reduce((sum, count) => sum + count, 0) > 0, true);
  assert.equal(plain.calls.expandNeighbors, 0);
  assert.notDeepEqual(plain.after, plain.before);

  for (const run of [plain, withInputs]) {
    assert.equal(hasOwn(run.card, 'calibration'), true);
    const calibration = run.card.calibration;
    assert.ok(Object.isFrozen(calibration));
    assert.equal(calibration.version, 'm6-relevance-calibration-v1');
    assert.equal(calibration.mode, 'shadow');
    assert.equal(calibration.baseline, 'm3c-v1');
    assert.equal(calibration.applied, false);
    assert.equal(calibration.calibrated, false);
    assert.equal(calibration.planStatus, 'ok');
    assert.equal(calibration.statusSocialGate, 'defer-to-planner');
    assert.equal(calibration.shadowAction, 'abstain');
    assert.equal(calibration.shadowReason, 'uncalibrated-shadow-only');
    assert.ok(calibration.eligibleCandidates >= 1 && calibration.eligibleCandidates <= 10);
    assert.equal(calibration.shadowSelectedCandidates, 0);
    assert.equal(calibration.graphDecayApplied, false);
    assert.equal(calibration.recallHeatApplied, false);
    assert.strictEqual(calibration.gaps, RELEVANCE_CALIBRATION_GAPS);
    assert.equal(JSON.stringify(calibration).includes('zanzibar protocol details in memory'), false);
    assert.equal(JSON.stringify(run.card.messages).includes('calibration'), false);
    assert.equal(JSON.stringify(run.card.messages).includes('selection.margin'), false);
  }
  assert.equal(plain.card.calibration.graphDecay, null);
  assert.equal(plain.card.calibration.recallHeat, null);
  assert.equal(withInputs.card.calibration.graphDecay, 0.5);
  assert.equal(withInputs.card.calibration.recallHeat, 2.5);
  assert.equal(JSON.stringify(withInputs.card).includes('DIAGNOSTIC-RAW-SECRET'), false);

  assert.deepEqual(withInputs.calls, plain.calls);
  assert.deepEqual(withInputs.before, plain.before);
  assert.deepEqual(withInputs.after, plain.after);
  assert.deepEqual(comparableCard(withInputs.card), comparableCard(plain.card));
});

test('v1 reused cached plan keeps shadow diagnostics current per call and never caches graph or heat inputs into selection', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm6-1b-calibration-cache-secret', queryPlannerProfile: 'v1' });
  activeMemory(b, 'zanzibar protocol details in memory', { title: 'Zanzibar notes' });
  b.index.rebuild();
  observeUser(b, 'zanzibar protocol details in memory', 1);
  const calls = instrumentIndex(b);

  const first = b.disclosure.semanticCard(ctx(), undefined, { graphDecay: 0.25, recallHeat: 1.5 });
  assert.equal(first.status, 'ok');
  assert.equal(first.computed, true);
  assert.equal(first.reused, false);
  assert.equal(first.calibration.graphDecay, 0.25);
  assert.equal(first.calibration.recallHeat, 1.5);
  const afterFirst = { calls: { ...calls }, budget: b.disclosure.budgetStatus(ctx()) };

  const second = b.disclosure.semanticCard(ctx({ turnId: 'turn-2' }), undefined, { graphDecay: 0.75, recallHeat: 4 });
  assert.equal(second.reused, true);
  assert.equal(second.computed, false);
  assert.equal(second.snapshotHash, first.snapshotHash);
  assert.notEqual(second.stepId, first.stepId);
  assert.equal(second.status, 'suppressed');
  assert.equal(second.reason, 'already_observed');
  assert.equal(second.calibration.applied, false);
  assert.equal(second.calibration.calibrated, false);
  assert.equal(second.calibration.graphDecay, 0.75, 'diagnostic scalar is built for the current call, not frozen in the cached plan');
  assert.equal(second.calibration.recallHeat, 4);
  assert.deepEqual(calls, afterFirst.calls, 'reused plan performs no extra index calls');
  assert.deepEqual(b.disclosure.budgetStatus(ctx()), afterFirst.budget, 'suppressed reuse leaves the ledger unchanged');

  const third = b.disclosure.semanticCard(ctx({ turnId: 'turn-3' }), undefined, { graphDecay: '0.99', recallHeat: { value: 9 } });
  assert.equal(third.reused, true);
  assert.equal(third.calibration.graphDecay, null);
  assert.equal(third.calibration.recallHeat, null);
  assert.deepEqual(calls, afterFirst.calls);
  assert.deepEqual(b.disclosure.budgetStatus(ctx()), afterFirst.budget);
});

test('v1 status and social utterances stay T0 planner abstains with upstream-gate calibration, zero index calls and no charge', async (t) => {
  for (const [index, utterance] of ['好的', '谢谢你'].entries()) {
    const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm6-1b-calibration-gate-secret-' + index, queryPlannerProfile: 'v1' });
    activeMemory(b, 'zanzibar protocol details in memory', { title: 'Zanzibar notes' });
    b.index.rebuild();
    observeUser(b, utterance, 1);
    const calls = instrumentIndex(b);
    const before = b.disclosure.budgetStatus(ctx());
    const card = b.disclosure.semanticCard(ctx(), undefined, { graphDecay: 0.5, recallHeat: 2.5, raw: 'STATUS-RAW-SECRET' });
    assert.equal(card.status, 'abstain', utterance);
    assert.equal(card.code, QUERY_PLANNER_ABSTAIN_CODE, utterance);
    assert.equal(card.reason, 'query-planner:current-work-not-search', utterance);
    assert.equal(card.tier, 0);
    assert.equal(card.injected, false);
    assert.equal(card.tokens, 0);
    assert.equal(card.cardId, null);
    assert.equal(card.selectionVersion, null);
    assert.deepEqual(card.messages, []);
    assert.deepEqual(card.refs, []);
    assert.deepEqual(card.materials, []);
    assert.deepEqual(card.channels, []);
    assert.deepEqual(card.excluded, []);
    assert.deepEqual(calls, { search: 0, searchLexical: 0, searchSemantic: 0, expandNeighbors: 0 });
    assert.deepEqual(b.disclosure.budgetStatus(ctx()), before, 'abstention does not charge or retain tokens');

    const calibration = card.calibration;
    assert.ok(Object.isFrozen(calibration));
    assert.equal(calibration.version, 'm6-relevance-calibration-v1');
    assert.equal(calibration.mode, 'shadow');
    assert.equal(calibration.baseline, 'm3c-v1');
    assert.equal(calibration.applied, false);
    assert.equal(calibration.calibrated, false);
    assert.equal(calibration.planStatus, 'abstain');
    assert.equal(calibration.statusSocialGate, 'blocked-by-planner-abstain');
    assert.equal(calibration.shadowAction, 'abstain');
    assert.equal(calibration.shadowReason, 'upstream-planner-abstain');
    assert.equal(calibration.eligibleCandidates, 0);
    assert.equal(calibration.shadowSelectedCandidates, 0);
    assert.equal(calibration.graphDecay, 0.5);
    assert.equal(calibration.recallHeat, 2.5);
    assert.equal(calibration.graphDecayApplied, false);
    assert.equal(calibration.recallHeatApplied, false);
    assert.strictEqual(calibration.gaps, RELEVANCE_CALIBRATION_GAPS);
    assert.equal(JSON.stringify(card).includes('STATUS-RAW-SECRET'), false);
    assert.equal(JSON.stringify(calibration).includes('zanzibar'), false);
  }
});

test('v1 without an actual semantic plan adds no calibration property', async (t) => {
  const b = await boot(t, { now: () => 1_800_000_000_000, secret: 'm6-1b-calibration-no-plan', queryPlannerProfile: 'v1' });
  activeMemory(b, 'zanzibar protocol details in memory', { title: 'Zanzibar notes' });
  b.index.rebuild();
  const calls = instrumentIndex(b);
  const before = b.disclosure.budgetStatus(ctx());
  const card = b.disclosure.semanticCard(ctx(), undefined, { graphDecay: 0.5, recallHeat: 2.5 });
  assert.equal(card.status, 'abstain');
  assert.equal(card.code, 'SEMANTIC_ABSTAIN');
  assert.equal(card.reason, 'no-semantic-content');
  assert.equal(hasOwn(card, 'calibration'), false);
  assert.deepEqual(calls, { search: 0, searchLexical: 0, searchSemantic: 0, expandNeighbors: 0 });
  assert.deepEqual(b.disclosure.budgetStatus(ctx()), before);
});
