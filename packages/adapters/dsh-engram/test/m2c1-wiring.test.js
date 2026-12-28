// plan: M2c-1 assembly wiring for the default Engram runtime, extended by M5-4b background-jobs:
// auto-production, graph-organize and background-jobs make the 22-plugin default manifest
// (auto-production, graph-organize and recall plugins active), graph-organize gets the live
// memory/experience threshold router, missing packs and unsupported kinds stay dormant, and
// legacy sleep-runtime remains an explicit opt-in through sleepConfig or a manifest that names it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime, ENGRAM_SERVICE_NAMES } from '../src/index.js';
import { MEMORY_TYPE_DEFINITION } from 'engram-memory-pack';
import { EXPERIENCE_TYPE_DEFINITION } from 'engram-experience-pack';

const DEFAULT_IDS = [
  'sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance', 'feature-switch-hub',
  'memory-pack', 'experience-pack', 'skill-pack', 'rule-pack', 'embedding-local', 'index-engine', 'disclosure-gate',
  'auto-production', 'graph-organize', 'background-jobs', 'view-api', 'ui-shell', 'command-api', 'server-adapter', 'client-adapter',
];
const DEFAULT_SERVICES = [
  'sqliteStore', 'contentFs', 'schemaRegistry', 'gamGraph', 'writeGate', 'governance', 'featureSwitches',
  'memoryPack', 'experiencePack', 'skillPack', 'rulePack', 'embeddingLocal', 'indexEngine', 'disclosureGate', 'autoProduction', 'graphOrganize',
  'backgroundJobs', 'viewApi', 'uiShell', 'commandApi', 'serverAdapter', 'clientAdapter',
];
const LEGACY_SLEEP_IDS = [
  'sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance', 'feature-switch-hub',
  'memory-pack', 'experience-pack', 'skill-pack', 'rule-pack', 'embedding-local', 'index-engine', 'disclosure-gate', 'sleep-runtime',
  'auto-production', 'graph-organize', 'background-jobs', 'view-api', 'ui-shell', 'command-api', 'server-adapter', 'client-adapter',
];
const LEGACY_SLEEP_SERVICES = [
  'sqliteStore', 'contentFs', 'schemaRegistry', 'gamGraph', 'writeGate', 'governance', 'featureSwitches',
  'memoryPack', 'experiencePack', 'skillPack', 'rulePack', 'embeddingLocal', 'indexEngine', 'disclosureGate', 'sleepRuntime', 'autoProduction', 'graphOrganize',
  'backgroundJobs', 'viewApi', 'uiShell', 'commandApi', 'serverAdapter', 'clientAdapter',
];
const BASE_TIME = Date.parse('2026-12-24T12:00:00.000Z');
const EMPTY_QUERY = 'm2c1-no-such-engram-content-zzz';
const NO_SLEEP = (error) => error && error.name === 'ServerAdapterError' && error.code === 'SERVER_SLEEP_UNAVAILABLE';

function createFarm(t) {
  const roots = [];
  const runtimes = [];
  t.after(async () => {
    for (const runtime of runtimes.reverse()) { try { await runtime.dispose(); } catch { /* disposed or sticky */ } }
    for (const root of roots) { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ } }
  });
  return {
    root(prefix = 'engram-m2c1-') { const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(root); return root; },
    track(runtime) { runtimes.push(runtime); return runtime; },
  };
}

function seedEvent(store, sessionId, seq, payloadRef) {
  const eventId = `${sessionId}:${seq}`;
  if (store.get('SELECT event_id FROM engram_auto_events WHERE event_id = ?', eventId)) return eventId;
  const occurredAt = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_events(event_id, session_id, seq, occurred_at, kind, actor_role, payload_ref, project_id, task_id, turn_id, source_kind, event_hash, ingested_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    eventId, sessionId, seq, occurredAt, 'user.message', 'user', payloadRef ?? `raw/events/m2c1/${sessionId}/${seq}.jsonl`,
    null, null, `turn-${seq}`, 'conversation', 'a'.repeat(64), occurredAt,
  );
  return eventId;
}

function seedCandidate(store, seqState, overrides = {}) {
  const seq = overrides.seq ?? (seqState.value += 1);
  const sessionId = overrides.sessionId ?? 'm2c1-seed';
  const eventId = seedEvent(store, sessionId, seq);
  const candidateId = overrides.candidateId ?? `m2c1-candidate-${seq}`;
  const kind = overrides.kind ?? 'memory';
  const data = overrides.data ?? { text: 'M2c1 candidate ' + candidateId };
  const operation = overrides.operation ?? 'remember';
  const canonicalKey = overrides.canonicalKey ?? 'm2c1:candidate:' + seq;
  const sourceRefs = overrides.sourceRefs ?? [eventId];
  const independenceKey = overrides.independenceKey ?? 'user:m2c1:' + seq;
  const observedOutcome = overrides.observedOutcome ?? null;
  const extractor = overrides.extractor ?? 'm2c1-seed-extractor';
  const policyVersion = overrides.policyVersion ?? 'candidate-policy-m2c1';
  const createdAt = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_candidates(candidate_id, batch_id, event_id, session_id, seq, kind, data_json, operation, canonical_key, source_refs_json, independence_key, observed_outcome, extractor, policy_version, created_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    candidateId, 'batch:' + eventId, eventId, sessionId, seq, kind, JSON.stringify(data), operation, canonicalKey,
    JSON.stringify(sourceRefs), independenceKey, observedOutcome, extractor, policyVersion, createdAt,
  );
  return { candidateId, eventId, seq, candidate: { candidateId, kind, data, operation, canonicalKey, sourceRefs, independenceKey, observedOutcome, extractor, policyVersion, eventId, sessionId, seq, createdAt } };
}

test('default manifest is the M7 22-plugin composition: legacy sleep absent, rule-pack active and serverAdapter degraded explicitly', async (t) => {
  const farm = createFarm(t);
  const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m2c1-full-') }));
  assert.equal(ENGRAM_SERVICE_NAMES.length, 22);
  assert.deepEqual([...ENGRAM_SERVICE_NAMES], DEFAULT_SERVICES);
  assert.equal(ENGRAM_SERVICE_NAMES.includes('sleepRuntime'), false);
  assert.deepEqual(rt.assembly.manifest, DEFAULT_IDS);
  assert.equal(rt.assembly.manifest.length, 22);
  assert.deepEqual(rt.assembly.omitted, []);
  assert.equal(rt.assembly.entries.length, 22);
  assert.deepEqual(Object.keys(rt.assembly.groups), ['engine-base', 'mechanism', 'memory-type', 'ordinary']);
  assert.equal(rt.assembly.groups['engine-base'].length, 8);
  assert.deepEqual(rt.assembly.groups.mechanism, ['index-engine', 'disclosure-gate', 'auto-production', 'graph-organize', 'background-jobs']);
  assert.equal(rt.assembly.groups.mechanism.length, 5);
  assert.equal(rt.assembly.groups['memory-type'].length, 4);
  assert.equal(rt.assembly.groups.ordinary.length, 5);
  const roles = rt.assembly.mechanismRoles;
  assert.deepEqual(roles.map((role) => [role.id, role.planned, role.implemented, [...role.plugins]]), [
    ['background-jobs', false, true, ['background-jobs']],
    ['auto-production', false, true, ['auto-production']],
    ['graph-organize', false, true, ['graph-organize']],
    ['recall-engine', false, true, ['index-engine', 'disclosure-gate']],
  ]);
  assert.equal(JSON.stringify(roles).includes('sleep-runtime'), false);
  for (const entry of rt.assembly.entries) {
    assert.equal(entry.included, true, entry.id);
    assert.equal(entry.state, 'active', entry.id);
    assert.equal(entry.reason, null, entry.id);
    assert.deepEqual([...entry.missingDependencies], [], entry.id);
    assert.equal(entry.errorCode, null, entry.id);
    assert.ok(rt.services[entry.service] !== undefined && rt.services[entry.service] !== null, entry.service + ' is live');
  }
  assert.deepEqual(Object.keys(rt.services), DEFAULT_SERVICES);
  assert.equal(Object.isFrozen(rt.services), true);
  assert.equal('sleepRuntime' in rt.services, false);
  assert.equal('sleepRuntime' in rt.assembly.capabilities, false);
  assert.equal(rt.kernel.healthSnapshot().length, 22);
  assert.deepEqual(rt.kernel.healthSnapshot().map((record) => record.name), DEFAULT_IDS);
  assert.equal(rt.kernel.healthSnapshot().every((record) => record.state === 'active'), true);
  assert.ok(rt.services.autoProduction !== undefined && rt.services.graphOrganize !== undefined && rt.services.backgroundJobs !== undefined);
  assert.equal(rt.services.backgroundJobs, rt.kernel.ctx.get('backgroundJobs'));
  assert.equal(rt.services.backgroundJobs.constructor.name, 'BackgroundJobs');
  const backgroundSwitch = rt.services.featureSwitches.get('background.jobs');
  assert.equal(backgroundSwitch.id, 'background.jobs');
  assert.equal(backgroundSwitch.owner, 'background-jobs');
  assert.equal(backgroundSwitch.default, true);
  assert.equal(rt.services.featureSwitches.isEnabled('background.jobs'), true);

  const adapter = rt.services.serverAdapter;
  assert.deepEqual(adapter.status(), {
    disclosure: rt.services.disclosureGate.status(),
    sleep: { status: 'paused', enabled: false, code: 'SERVER_SLEEP_UNAVAILABLE', reason: 'sleepRuntime is unavailable' },
    organize: { status: 'ready', enabled: true, available: true },
  });
  assert.deepEqual(adapter.listTools().map((tool) => tool.name), ['engram_find', 'engram_open', 'engram_read', 'engram_feedback', 'engram_remember', 'engram_correct', 'engram_forget']);
  assert.equal(adapter.listTools().some((tool) => tool.name === 'engram_sleep'), false);
  assert.deepEqual(adapter.buildToolDefinitions((spec) => spec).map((spec) => spec.name), ['engram_find', 'engram_open', 'engram_read', 'engram_feedback', 'engram_remember', 'engram_correct', 'engram_forget']);
  assert.throws(() => adapter.runSleep({}), NO_SLEEP);
  assert.throws(() => adapter.runSleep(), NO_SLEEP);
  assert.throws(() => adapter.sessionEnded({ sourceId: 's1' }), NO_SLEEP);
  assert.throws(() => adapter.callTool('engram_sleep', {}), NO_SLEEP);
  assert.throws(() => adapter.callTool('engram_sleep', { trigger: 'session-end' }), NO_SLEEP);
  assert.equal(adapter.callTool('engram_find', { intent: EMPTY_QUERY }).results.length, 0, 'recall tool still works without sleepRuntime');
  assert.throws(() => adapter.callTool('constructor', {}), (error) => error && error.code === 'SERVER_TOOL_UNKNOWN');
});

test('live routing: explicit preferences use memoryPack, explicit rule candidates use rulePack, weak memory stays dormant', async (t) => {
  const farm = createFarm(t);
  const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m2c1-memory-') }));
  rt.services.featureSwitches.setEnabled('governance.auto-activate-explicit', true);
  rt.services.autoProduction.status();
  const store = rt.services.sqliteStore;
  const seq = { value: 0 };
  const preference = seedCandidate(store, seq, {
    candidateId: 'm2c1-memory-pref', kind: 'memory', operation: 'remember',
    data: { text: 'Explicit persistent preference m2c1memorytoken', kind: 'preference', scope: 'personal' },
    canonicalKey: 'm2c1:memory:preference', independenceKey: 'user:m2c1:memory:pref',
  });
  const rule = seedCandidate(store, seq, {
    // M7 S5: a rule candidate is native rule.directive input, never memory data.kind=rule.
    candidateId: 'm2c1-memory-rule', kind: 'rule', operation: 'remember',
    data: { title: 'M2c1 explicit rule', text: 'The user requires every answer to include m2c1ruletoken.', scope: 'personal' },
    canonicalKey: 'm2c1:memory:rule', independenceKey: 'user:m2c1:memory:rule',
  });
  const weak = seedCandidate(store, seq, {
    candidateId: 'm2c1-memory-weak', kind: 'memory', operation: 'remember',
    data: { text: 'Weak speculative memory m2c1weaktoken', kind: 'fact', scope: 'personal' },
    canonicalKey: 'm2c1:memory:weak', independenceKey: 'user:m2c1:memory:weak',
  });
  const report = rt.services.graphOrganize.organize({ limit: 10 });
  assert.equal(report.status, 'ok');
  assert.equal(report.processed, 3);
  assert.equal(report.active, 1);
  assert.equal(report.draft, 1);
  assert.equal(report.dormant, 1);
  assert.equal(report.rejected, 0);
  assert.equal(report.failed, 0);
  assert.equal(report.results.find((item) => item.candidateId === preference.candidateId).status, 'active');
  assert.equal(report.results.find((item) => item.candidateId === rule.candidateId).status, 'draft');
  assert.equal(report.results.find((item) => item.candidateId === rule.candidateId).threshold.decision, 'draft');
  assert.equal(report.results.find((item) => item.candidateId === weak.candidateId).status, 'dormant');
  assert.equal(report.results.find((item) => item.candidateId === weak.candidateId).threshold.decision, 'dormant');
  assert.equal(report.results.find((item) => item.candidateId === preference.candidateId).threshold.decision, 'active');
  for (const [id, state] of [[preference.candidateId, 'active'], [rule.candidateId, 'draft'], [weak.candidateId, 'candidate']]) {
    assert.equal(rt.services.gamGraph.getNode('auto:' + id).state, state, id);
  }
  assert.equal(rt.services.memoryPack.get('auto:' + preference.candidateId).state, 'active');
  const ruleNode = rt.services.rulePack.get('auto:' + rule.candidateId);
  assert.equal(ruleNode.typeId, 'rule.directive');
  assert.equal(ruleNode.state, 'draft');
  assert.equal(rt.services.gamGraph.getNode('auto:' + rule.candidateId).typeId, 'rule.directive', 'rule route is owned by rule-pack, not memory-pack');
  assert.equal(rt.services.gamGraph.listNodes({ typeId: 'memory.fact' }).some((node) => node.id === 'auto:' + rule.candidateId), false);
  const found = rt.services.disclosureGate.find('m2c1memorytoken');
  assert.equal(found.status, 'ok');
  assert.equal(found.results.length, 1, 'active memory is immediately visible through the live disclosure gate');
  assert.equal(rt.services.disclosureGate.find('m2c1ruletoken').results.length, 0, 'draft rule.directive is not recallable before user confirmation');
  const weakFound = rt.services.disclosureGate.find('m2c1weaktoken');
  assert.equal(weakFound.results.length, 1, 'dormant candidate is findable by default');
  assert.equal(weakFound.results[0].state, 'candidate');
  assert.equal(rt.services.indexEngine.stats().byState.active, 1);
  assert.equal(rt.services.indexEngine.stats().byState.candidate, 1);
  assert.equal(rt.services.graphOrganize.status().thresholdProvider.configured, true);
  assert.equal(rt.services.graphOrganize.status().thresholdProvider.id, 'engram-threshold-router');
});

test('experience candidates route to the live experiencePack.assessGate: insufficient evidence is dormant, supplemented independent evidence activates the replacement', async (t) => {
  const farm = createFarm(t);
  const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m2c1-exp-') }));
  rt.services.autoProduction.status();
  const store = rt.services.sqliteStore;
  const seq = { value: 0 };
  const first = seedCandidate(store, seq, {
    candidateId: 'm2c1-exp-first', kind: 'experience', operation: 'remember',
    canonicalKey: 'm2c1:experience:lesson', independenceKey: 'user:m2c1:exp-a', observedOutcome: 'helped',
    data: { text: 'Experience lesson initial m2c1expfirst', conditions: ['when testing'], scope: 'personal' },
  });
  const firstResult = rt.services.graphOrganize.organizeCandidate(first.candidateId);
  assert.equal(firstResult.status, 'dormant');
  assert.equal(firstResult.decision, 'dormant');
  assert.equal(firstResult.threshold.decision, 'dormant');
  const firstNodeId = firstResult.nodeId;
  assert.equal(rt.services.gamGraph.getNode(firstNodeId).state, 'candidate');
  assert.equal(rt.services.governance.listReviews({ nodeId: firstNodeId })[0].decision, 'defer');
  const firstFound = rt.services.disclosureGate.find('m2c1expfirst');
  assert.equal(firstFound.results.length, 1, 'dormant experience candidate is findable by default');
  assert.equal(firstFound.results[0].state, 'candidate');
  const source = rt.services.experiencePack.addSource({ kind: 'conversation', uri: 'session://m2c1-wire-supplement' });
  rt.services.experiencePack.attachEvidence({ nodeId: firstNodeId, sourceId: source.id, stance: 'supports', independenceKey: 'user:m2c1:exp-b' });
  const replacement = seedCandidate(store, seq, {
    candidateId: 'm2c1-exp-second', kind: 'experience', operation: 'correct',
    canonicalKey: 'm2c1:experience:lesson', independenceKey: 'user:m2c1:exp-c', observedOutcome: null,
    data: { text: 'Experience lesson improved m2c1expsecond', conditions: ['when testing'], scope: 'personal' },
  });
  const secondResult = rt.services.graphOrganize.organizeCandidate(replacement.candidateId);
  assert.equal(secondResult.status, 'active');
  assert.equal(secondResult.decision, 'active');
  assert.equal(secondResult.threshold.decision, 'active');
  assert.deepEqual(secondResult.supersedes, [firstNodeId]);
  assert.equal(rt.services.gamGraph.getNode(secondResult.nodeId).state, 'active');
  assert.equal(rt.services.gamGraph.getNode(firstNodeId).state, 'superseded');
  assert.equal(rt.services.disclosureGate.find('m2c1expsecond').results.length, 1);
  assert.equal(rt.services.disclosureGate.find('m2c1expfirst').results.length, 0);
  assert.equal(rt.services.indexEngine.stats().byState.active, 1);
  assert.equal(rt.services.indexEngine.stats().byState.superseded, 1);
  assert.equal(rt.services.graphOrganize.status().pending, 0);
});

test('autoProductionConfig forwards an injected extractor; a captured candidate flows through the threshold router to an immediately findable active memory', async (t) => {
  const farm = createFarm(t);
  const calls = [];
  const extractor = Object.freeze({
    id: 'm2c1-injected-extractor', policyVersion: 'm2c1-injected-policy',
    extract(context) {
      calls.push(context.eventId);
      if (context.eventId !== 'm2c1-e2e:1') return { items: [] };
      return {
        items: [{
          candidateId: 'm2c1-e2e-candidate', kind: 'memory',
          data: { text: 'Explicit captured preference m2c1extractortoken', kind: 'preference', scope: 'personal' },
          operation: 'remember', canonicalKey: 'm2c1:e2e:preference', sourceRefs: [context.eventId],
          independenceKey: 'user:m2c1:e2e', observedOutcome: null,
        }],
      };
    },
  });
  const autoProductionConfig = Object.freeze({ extractor });
  const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m2c1-e2e-'), autoProductionConfig }));
  rt.services.featureSwitches.setEnabled('governance.auto-activate-explicit', true);
  assert.equal(Object.keys(autoProductionConfig).join(','), 'extractor');
  const auto = rt.services.autoProduction;
  assert.deepEqual(auto.status().extractor, { id: 'm2c1-injected-extractor', noop: false, policyVersion: 'm2c1-injected-policy' });
  auto.observe({
    eventId: 'm2c1-e2e:1', occurredAt: new Date(BASE_TIME).toISOString(), kind: 'user.message', actorRole: 'user',
    payloadRef: 'raw/events/m2c1/e2e/1.jsonl', projectId: null, taskId: null, turnId: 'turn-1', sourceKind: 'conversation',
  });
  auto.enqueueHot({ sessionId: 'm2c1-e2e', throughSeq: 1 });
  const hot = await auto.flushHot();
  assert.equal(hot.status, 'ok');
  assert.equal(hot.candidates, 1);
  assert.deepEqual(calls, ['m2c1-e2e:1']);
  const stored = rt.services.sqliteStore.get('SELECT candidate_id, kind, operation, canonical_key, extractor, policy_version FROM engram_auto_candidates WHERE candidate_id = ?', 'm2c1-e2e-candidate');
  assert.deepEqual({ ...stored }, {
    candidate_id: 'm2c1-e2e-candidate', kind: 'memory', operation: 'remember', canonical_key: 'm2c1:e2e:preference',
    extractor: 'm2c1-injected-extractor', policy_version: 'm2c1-injected-policy',
  });
  const report = rt.services.graphOrganize.organize({ limit: 10 });
  assert.equal(report.status, 'ok');
  assert.equal(report.processed, 1);
  assert.equal(report.active, 1);
  assert.equal(report.dormant, 0);
  assert.equal(report.rejected, 0);
  assert.equal(report.failed, 0);
  const found = rt.services.disclosureGate.find('m2c1extractortoken');
  assert.equal(found.status, 'ok');
  assert.equal(found.results.length, 1);
  assert.equal(rt.services.memoryPack.get('auto:m2c1-e2e-candidate').state, 'active');
});

test('threshold routing never fails open: skill candidates and candidates whose matching pack is absent resolve to the documented dormant object', async (t) => {
  const farm = createFarm(t);
  const noProvider = { decision: 'dormant', rules: ['no-threshold-provider'], reason: 'no gate provider for candidate kind' };

  // 1) Supported schema (skill.entry) but no gate for kind "skill": the router returns dormant, not null.
  const skillRuntime = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m2c1-skill-') }));
  skillRuntime.services.autoProduction.status();
  const skillSeq = { value: 0 };
  const skillCandidate = seedCandidate(skillRuntime.services.sqliteStore, skillSeq, {
    candidateId: 'm2c1-skill-candidate', kind: 'skill', operation: 'draft',
    data: { name: 'No gate skill', description: 'Skill candidate m2c1skilltoken without a gate', revHash: 'a'.repeat(64), files: [{ path: 'SKILL.md', sha256: 'b'.repeat(64), size: 11 }] },
    canonicalKey: 'm2c1:skill:candidate', independenceKey: 'user:m2c1:skill',
  });
  const skillResult = skillRuntime.services.graphOrganize.organizeCandidate(skillCandidate.candidateId);
  assert.equal(skillResult.status, 'dormant', JSON.stringify({ status: skillResult.status, errorCode: skillResult.errorCode, errorMessage: skillResult.errorMessage }));
  assert.equal(skillResult.decision, 'dormant');
  assert.equal(skillResult.threshold.decision, 'dormant');
  assert.deepEqual(skillResult.threshold.rules, noProvider.rules);
  assert.equal(skillResult.threshold.reason, noProvider.reason);
  assert.notEqual(skillRuntime.services.gamGraph.getNode(skillResult.nodeId)?.state, 'active');
  assert.equal(skillRuntime.services.disclosureGate.find('m2c1skilltoken').results.length, 0);
  await skillRuntime.dispose();

  // 2) memory-pack omitted: register only its schema (so the candidate reaches the gate router),
  // while the live memoryPack service is absent. A normally-active preference must stay dormant.
  const memoryRuntime = farm.track(await createEngramRuntime({
    dataRoot: farm.root('engram-m2c1-nomemory-'), manifest: DEFAULT_IDS.filter((id) => id !== 'memory-pack'), dependencyTimeoutMs: 120,
  }));
  assert.equal(memoryRuntime.services.memoryPack, undefined);
  assert.ok(memoryRuntime.services.autoProduction !== undefined && memoryRuntime.services.graphOrganize !== undefined);
  memoryRuntime.services.schemaRegistry.register(MEMORY_TYPE_DEFINITION);
  const memorySeq = { value: 0 };
  const memoryCandidate = seedCandidate(memoryRuntime.services.sqliteStore, memorySeq, {
    candidateId: 'm2c1-nomemory-candidate', kind: 'memory', operation: 'remember',
    data: { text: 'Explicit preference m2c1nomemorytoken', kind: 'preference', scope: 'personal' },
    canonicalKey: 'm2c1:nomemory:preference', independenceKey: 'user:m2c1:nomemory',
  });
  const memoryResult = memoryRuntime.services.graphOrganize.organizeCandidate(memoryCandidate.candidateId);
  assert.equal(memoryResult.status, 'dormant');
  assert.equal(memoryResult.decision, 'dormant');
  assert.equal(memoryResult.threshold.decision, 'dormant');
  assert.deepEqual(memoryResult.threshold.rules, noProvider.rules);
  assert.equal(memoryResult.threshold.reason, noProvider.reason);
  assert.notEqual(memoryRuntime.services.gamGraph.getNode(memoryResult.nodeId)?.state, 'active');
  assert.equal(memoryRuntime.services.disclosureGate.find('m2c1nomemorytoken').results.length, 0);
  assert.equal(memoryRuntime.assembly.entries.find((entry) => entry.id === 'memory-pack').state, 'omitted');
  assert.equal(memoryRuntime.assembly.entries.find((entry) => entry.id === 'graph-organize').state, 'active');
  await memoryRuntime.dispose();

  // 3) experience-pack omitted: same live lookup, same dormant fallback.
  const experienceRuntime = farm.track(await createEngramRuntime({
    dataRoot: farm.root('engram-m2c1-noexp-'), manifest: DEFAULT_IDS.filter((id) => id !== 'experience-pack'), dependencyTimeoutMs: 120,
  }));
  assert.equal(experienceRuntime.services.experiencePack, undefined);
  assert.ok(experienceRuntime.services.graphOrganize !== undefined);
  experienceRuntime.services.schemaRegistry.register(EXPERIENCE_TYPE_DEFINITION);
  const expSeq = { value: 0 };
  const expCandidate = seedCandidate(experienceRuntime.services.sqliteStore, expSeq, {
    candidateId: 'm2c1-noexp-candidate', kind: 'experience', operation: 'remember',
    data: { text: 'Experience lesson m2c1noexptoken', conditions: ['when testing'], scope: 'personal' },
    canonicalKey: 'm2c1:noexp:lesson', independenceKey: 'user:m2c1:noexp', observedOutcome: 'helped',
  });
  const expResult = experienceRuntime.services.graphOrganize.organizeCandidate(expCandidate.candidateId);
  assert.equal(expResult.status, 'dormant');
  assert.equal(expResult.decision, 'dormant');
  assert.equal(expResult.threshold.decision, 'dormant');
  assert.deepEqual(expResult.threshold.rules, noProvider.rules, 'the experience gate itself is not reached when the pack is absent');
  assert.equal(expResult.threshold.reason, noProvider.reason);
  assert.equal(experienceRuntime.services.disclosureGate.find('m2c1noexptoken').results.length, 0);
  assert.equal(experienceRuntime.assembly.entries.find((entry) => entry.id === 'experience-pack').state, 'omitted');
  assert.equal(experienceRuntime.assembly.entries.find((entry) => entry.id === 'graph-organize').state, 'active');
});

test('legacy sleep-runtime stays opt-in through the manifest: explicit sleep-runtime or explicit sleepConfig mounts it, and neither opt-in keeps the strict 22-plugin default', async (t) => {
  const farm = createFarm(t);
  const strict = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m2c1-strict-') }));
  assert.equal(strict.assembly.manifest.length, 22);
  assert.equal(strict.assembly.manifest.includes('sleep-runtime'), false);
  assert.equal('sleepRuntime' in strict.services, false);
  assert.equal(strict.assembly.groups.mechanism.includes('sleep-runtime'), false);
  await strict.dispose();

  const byManifest = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m2c1-legacy-manifest-'), manifest: [...DEFAULT_IDS, 'sleep-runtime'] }));
  assert.deepEqual(byManifest.assembly.manifest, LEGACY_SLEEP_IDS);
  assert.equal(byManifest.assembly.manifest.length, 23);
  assert.deepEqual(byManifest.assembly.omitted, []);
  assert.equal(byManifest.assembly.entries.length, 23);
  assert.equal(byManifest.assembly.entries.find((entry) => entry.id === 'sleep-runtime').state, 'active');
  assert.equal(byManifest.assembly.capabilities.sleepRuntime.code, 'active');
  assert.deepEqual(byManifest.assembly.groups.mechanism, ['index-engine', 'disclosure-gate', 'sleep-runtime', 'auto-production', 'graph-organize', 'background-jobs']);
  assert.deepEqual(Object.keys(byManifest.services), LEGACY_SLEEP_SERVICES);
  assert.equal(byManifest.services.sleepRuntime, byManifest.kernel.ctx.get('sleepRuntime'));
  assert.equal(byManifest.services.serverAdapter.listTools().length, 8);
  assert.deepEqual(byManifest.services.serverAdapter.listTools().map((tool) => tool.name), ['engram_find', 'engram_open', 'engram_read', 'engram_feedback', 'engram_sleep', 'engram_remember', 'engram_correct', 'engram_forget']);
  assert.equal(byManifest.services.serverAdapter.status().sleep.enabled, true);
  assert.equal(byManifest.services.serverAdapter.status().sleep.sourceConfigured, false);
  const legacyHealth = byManifest.kernel.healthSnapshot();
  assert.equal(legacyHealth.length, 23);
  assert.equal(legacyHealth.every((record) => record.state === 'active'), true);
  assert.deepEqual(legacyHealth.map((record) => record.name), LEGACY_SLEEP_IDS);
  await byManifest.dispose();

  const sleepConfig = Object.freeze({});
  const byConfig = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m2c1-legacy-config-'), manifest: [...DEFAULT_IDS], sleepConfig }));
  assert.deepEqual(byConfig.assembly.manifest, LEGACY_SLEEP_IDS, 'explicit sleepConfig keeps the legacy plugin even when the manifest did not name it');
  assert.equal(byConfig.assembly.entries.find((entry) => entry.id === 'sleep-runtime').state, 'active');
  assert.deepEqual(Object.keys(byConfig.services), LEGACY_SLEEP_SERVICES);
  assert.equal(byConfig.services.serverAdapter.listTools().length, 8);
  assert.equal(byConfig.kernel.healthSnapshot().length, 23);
  assert.equal(byConfig.kernel.healthSnapshot().every((record) => record.state === 'active'), true);
});

test('M5-5/K12 default runtime registers the five consumer jobs with the real scheduler and a legacy sleepConfig runtime adds only the sixth sleep job', async (t) => {
  const farm = createFarm(t);
  const defaultIds = ['auto-production.cold-drain', 'graph-organize.expire-due', 'graph-organize.legacy-adopt', 'graph-organize.organize-due', 'index-engine.sync-pending'];
  const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m55-default-jobs-') }));
  const scheduler = rt.services.backgroundJobs;
  const before = scheduler.status();
  assert.equal(before.status, 'ready');
  assert.equal(before.timerActive, true);
  assert.deepEqual(before.jobs.map((job) => job.jobId), defaultIds);
  for (const job of before.jobs) {
    assert.equal(job.enabled, true);
    assert.equal(job.status, 'pending');
    const intervalMs = job.jobId === 'graph-organize.organize-due' ? 15000 : 60000;
    assert.equal(job.intervalMs, intervalMs, job.jobId);
    assert.equal(job.attempts, 0);
    assert.equal(job.lastStats, null);
    assert.equal(job.cursor, null);
    const deferralMs = Date.parse(job.nextRunAt) - Date.parse(job.createdAt);
    assert.ok(deferralMs >= intervalMs - 1 && deferralMs <= intervalMs + 1, job.jobId + ' first run deferred one interval: ' + deferralMs);
  }
  assert.equal(rt.kernel.healthSnapshot().find((record) => record.name === 'auto-production').optionalDependencies.backgroundJobs, 'available');
  assert.equal(rt.kernel.healthSnapshot().find((record) => record.name === 'graph-organize').optionalDependencies.backgroundJobs, 'available');
  assert.equal(rt.kernel.healthSnapshot().find((record) => record.name === 'index-engine').optionalDependencies.backgroundJobs, 'available');

  const observed = rt.services.autoProduction.observe({
    eventId: 'm55-adapter:1', occurredAt: new Date().toISOString(), kind: 'user.message', actorRole: 'user',
    payloadRef: 'raw/events/m55-adapter/1.jsonl', projectId: null, taskId: null, turnId: 'turn-1',
    sourceKind: 'conversation', text: 'A cold plain observation for the scheduled background drain',
  });
  assert.equal(observed.accepted, true);
  const due = Math.max(...before.jobs.map((job) => Date.parse(job.nextRunAt)));
  const drained = await scheduler.drain({ now: due });
  assert.equal(drained.status, 'ok');
  assert.equal(drained.selected, 5);
  assert.equal(drained.succeeded, 5);
  assert.equal(drained.failed, 0);
  const results = Object.fromEntries(drained.results.map((result) => [result.jobId, result]));
  assert.deepEqual(Object.keys(results).sort(), [...defaultIds].sort());
  for (const id of defaultIds) {
    assert.equal(results[id].outcome, 'ok', id);
    assert.equal(results[id].status, 'succeeded', id);
  }
  assert.equal(results['auto-production.cold-drain'].stats.mode, 'cold');
  assert.equal(results['auto-production.cold-drain'].stats.trigger, 'scheduled');
  assert.equal(results['auto-production.cold-drain'].stats.status, 'ok');
  assert.equal(results['auto-production.cold-drain'].stats.processed, 1);
  assert.equal(results['auto-production.cold-drain'].stats.done, 1);
  assert.equal(results['graph-organize.expire-due'].stats.status, 'ok');
  assert.equal(results['graph-organize.expire-due'].stats.state, 'ok');
  assert.equal(typeof results['graph-organize.expire-due'].stats.scanned, 'number');
  assert.equal(typeof results['graph-organize.expire-due'].stats.remainingDue, 'number');
  assert.equal(results['graph-organize.organize-due'].stats.mode, 'organize-due');
  assert.equal(results['graph-organize.organize-due'].stats.status, 'idle');
  assert.equal(results['graph-organize.organize-due'].stats.pending, 0);
  assert.equal(results['graph-organize.organize-due'].stats.processed, 0);
  assert.equal(results['graph-organize.legacy-adopt'].stats.mode, 'legacy-adopt');
  assert.equal(results['graph-organize.legacy-adopt'].stats.status, 'idle');
  assert.equal(results['graph-organize.legacy-adopt'].stats.code, 'GRAPH_ORGANIZE_LEGACY_ADOPT_DISABLED');
  assert.equal(results['graph-organize.legacy-adopt'].stats.imported, 0);
  assert.equal(results['index-engine.sync-pending'].stats.consumer, 'index-engine');
  assert.equal(results['index-engine.sync-pending'].stats.status, 'ok');
  assert.equal(results['index-engine.sync-pending'].stats.pendingOutbox, 0);
  assert.equal(results['index-engine.sync-pending'].cursor, results['index-engine.sync-pending'].stats.checkpoint);
  for (const job of scheduler.status().jobs) {
    const intervalMs = job.jobId === 'graph-organize.organize-due' ? 15000 : 60000;
    assert.equal(job.lastError, null, job.jobId);
    assert.equal(job.lastRunAt, new Date(due).toISOString(), job.jobId);
    assert.equal(job.nextRunAt, new Date(due + intervalMs).toISOString(), job.jobId);
    const okStatus = job.lastStats.status === 'ok' || job.lastStats.status === 'succeeded'
      || ((job.jobId === 'graph-organize.organize-due' || job.jobId === 'graph-organize.legacy-adopt') && job.lastStats.status === 'idle');
    assert.equal(okStatus, true, job.jobId);
  }
  await rt.dispose();

  const sleepSource = { async listCompleted() { return []; } };
  const sleepExtractor = { async extract() { return { items: [] }; } };
  const legacy = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m55-legacy-jobs-'), sleepConfig: { source: sleepSource, extractor: sleepExtractor } }));
  const legacyBefore = legacy.services.backgroundJobs.status();
  assert.deepEqual(legacyBefore.jobs.map((job) => job.jobId), [...defaultIds, 'sleep-runtime.run']);
  const legacyDue = Math.max(...legacyBefore.jobs.map((job) => Date.parse(job.nextRunAt)));
  const legacyDrained = await legacy.services.backgroundJobs.drain({ now: legacyDue });
  assert.equal(legacyDrained.status, 'ok');
  assert.equal(legacyDrained.selected, 6);
  assert.equal(legacyDrained.succeeded, 6);
  assert.equal(legacyDrained.failed, 0);
  const sleepResult = legacyDrained.results.find((result) => result.jobId === 'sleep-runtime.run');
  assert.equal(sleepResult.outcome, 'ok');
  assert.equal(sleepResult.stats.status, 'succeeded');
  assert.equal(sleepResult.stats.trigger, 'scheduled');
  assert.equal(sleepResult.stats.sourceId, 'session');
  assert.equal(sleepResult.stats.cursorAfter, null);
  assert.equal(sleepResult.cursor, null);
});
