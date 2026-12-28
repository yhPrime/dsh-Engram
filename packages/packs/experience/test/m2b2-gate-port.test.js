// plan: M2b-2 experience gate port: read-only assessGate on each experiencePack instance,
// own non-enumerable transition property, K4b evidence gate (>=2 distinct independenceKey
// supports + >=1 helped/hurt outcome), conflict/validation rejects, and a real-kernel
// graph-organize link where insufficient evidence is dormant and supplemented evidence activates.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../../system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { embeddingLocalPlugin } from '../../../system/embedding-local/src/index.js';
import { indexEnginePlugin } from '../../../system/index-engine/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { disclosureGatePlugin } from '../../../system/disclosure-gate/src/index.js';
import { autoProductionPlugin } from '../../../system/auto-production/src/index.js';
import { graphOrganizePlugin, GRAPH_ORGANIZE_SERVICE } from '../../../system/graph-organize/src/index.js';
import { ExperiencePack, experiencePackPlugin, EXPERIENCE_PACK_SERVICE } from '../src/index.js';

const BASE_TIME = Date.parse('2026-12-24T12:00:00.000Z');
const count = (store, table) => store.get(`SELECT COUNT(*) AS n FROM ${table}`).n;
const nodeIdOf = (candidateId) => 'auto:' + candidateId;

function createFarm(t) {
  const roots = [];
  const kernels = [];
  t.after(async () => {
    for (const kernel of kernels.reverse()) {
      try { await kernel.dispose(); } catch { /* already disposed */ }
    }
    for (const root of roots) {
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ }
    }
  });
  return {
    root() { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m2b2-experience-')); roots.push(root); return root; },
    track(kernel) { kernels.push(kernel); return kernel; },
  };
}

async function bootExperience(farm, root, options = {}) {
  const kernel = farm.track(createKernel());
  const mount = async (plugin, config) => {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
    return handle;
  };
  await mount(sqliteStorePlugin, { dataRoot: root });
  if (options.withGraph) await mount(contentFsPlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(writeGatePlugin);
  if (options.withGraph) {
    await mount(featureSwitchHubPlugin);
    await mount(embeddingLocalPlugin);
    await mount(indexEnginePlugin);
    await mount(governancePlugin);
    await mount(disclosureGatePlugin);
    await mount(autoProductionPlugin);
    kernel.ctx.get('autoProduction').status();
    await mount(experiencePackPlugin);
    const experience = kernel.ctx.get(EXPERIENCE_PACK_SERVICE);
    await mount(graphOrganizePlugin, {
      policyVersion: 'm2b2-experience-gate',
      thresholdProvider: (ctx) => experience.assessGate(ctx),
    });
  } else {
    await mount(governancePlugin);
    await mount(featureSwitchHubPlugin);
    await mount(experiencePackPlugin);
  }
  return {
    kernel, root,
    store: kernel.ctx.get('sqliteStore'),
    graph: kernel.ctx.get('gamGraph'),
    governance: kernel.ctx.get('governance'),
    switches: kernel.ctx.get('featureSwitches'),
    pack: kernel.ctx.get(EXPERIENCE_PACK_SERVICE),
    organizer: kernel.ctx.get(GRAPH_ORGANIZE_SERVICE) ?? null,
    disclosure: kernel.ctx.get('disclosureGate') ?? null,
    index: kernel.ctx.get('indexEngine') ?? null,
    auto: kernel.ctx.get('autoProduction') ?? null,
  };
}

function seedEvent(store, sessionId, seq, payloadRef) {
  const eventId = `${sessionId}:${seq}`;
  if (store.get('SELECT event_id FROM engram_auto_events WHERE event_id = ?', eventId)) return eventId;
  const occurredAt = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_events(event_id, session_id, seq, occurred_at, kind, actor_role, payload_ref, project_id, task_id, turn_id, source_kind, event_hash, ingested_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    eventId, sessionId, seq, occurredAt, 'user.message', 'user', payloadRef ?? `raw/events/gate/${sessionId}/${seq}.jsonl`,
    null, null, `turn-${seq}`, 'conversation', 'a'.repeat(64), occurredAt,
  );
  return eventId;
}

function seedCandidate(store, seqState, overrides = {}) {
  const seq = overrides.seq ?? (seqState.value += 1);
  const sessionId = overrides.sessionId ?? 's1';
  const eventId = seedEvent(store, sessionId, seq);
  const candidateId = overrides.candidateId ?? `m2b2-experience-${seq}`;
  const kind = overrides.kind ?? 'experience';
  const data = overrides.data ?? { text: 'Experience gate test ' + candidateId };
  const operation = overrides.operation ?? 'remember';
  const canonicalKey = overrides.canonicalKey ?? 'gate:experience:' + seq;
  const sourceRefs = overrides.sourceRefs ?? [eventId];
  const independenceKey = overrides.independenceKey ?? 'user:m2b2-experience:' + seq;
  const observedOutcome = overrides.observedOutcome ?? null;
  const extractor = overrides.extractor ?? 'm2b2-gate-extractor';
  const policyVersion = overrides.policyVersion ?? 'candidate-policy-m2b2';
  const createdAt = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_candidates(candidate_id, batch_id, event_id, session_id, seq, kind, data_json, operation, canonical_key, source_refs_json, independence_key, observed_outcome, extractor, policy_version, created_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    candidateId, 'batch:' + eventId, eventId, sessionId, seq, kind, JSON.stringify(data), operation, canonicalKey,
    JSON.stringify(sourceRefs), independenceKey, observedOutcome, extractor, policyVersion, createdAt,
  );
  return {
    candidateId, eventId, seq,
    candidate: {
      candidateId, kind, data, operation, canonicalKey, sourceRefs, independenceKey, observedOutcome,
      extractor, policyVersion, eventId, sessionId, seq, createdAt,
    },
  };
}

const renderBase = (overrides = {}) => ({
  kind: 'experience', operation: 'remember',
  data: { text: 'Gate lesson render base', conditions: ['when testing'], scope: 'personal' },
  canonicalKey: 'gate:experience', sourceRefs: ['s1:1'], independenceKey: 'user:exp-a', observedOutcome: null,
  ...overrides,
});

test('assessGate is an own frozen-period read-only property; prototype/export unchanged and README records contract lag', async (t) => {
  const farm = createFarm(t);
  const b = await bootExperience(farm, farm.root());
  const descriptor = Object.getOwnPropertyDescriptor(b.pack, 'assessGate');
  assert.ok(descriptor, 'assessGate is an own property of each instance');
  assert.equal(typeof descriptor.value, 'function');
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.writable, false);
  assert.equal(descriptor.configurable, false);
  assert.equal(Object.hasOwn(ExperiencePack.prototype, 'assessGate'), false, 'prototype method table stays frozen');
  assert.equal(Object.getOwnPropertyNames(ExperiencePack.prototype).includes('assessGate'), false);
  assert.deepEqual(Object.keys(b.pack), []);
  const module = await import('../src/index.js');
  assert.equal(Object.keys(module).includes('assessGate'), false);
  assert.equal(typeof module.ExperiencePack, 'function');
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const phrase of ['assessGate', 'frozen-period transition shape', '契约滞后', 'Contract lag']) {
    assert.ok(readme.includes(phrase), 'experience README documents: ' + phrase);
  }

  const node = b.pack.capture({ text: 'Read-only gate evidence lesson', conditions: ['when testing'], scope: 'personal' });
  const sourceA = b.pack.addSource({ kind: 'conversation', uri: 'session://gate-a' });
  const sourceB = b.pack.addSource({ kind: 'conversation', uri: 'session://gate-b' });
  b.pack.attachEvidence({ nodeId: node.id, sourceId: sourceA.id, independenceKey: 'user:a' });
  b.pack.attachEvidence({ nodeId: node.id, sourceId: sourceB.id, independenceKey: 'user:b' });
  b.pack.recordOutcome({ nodeId: node.id, outcome: 'helped' });
  const tables = ['gam_nodes', 'gam_edges', 'gam_outbox', 'write_commands', 'governance_sources',
    'governance_evidence', 'governance_reviews', 'governance_feedback'];
  const snapshot = () => Object.fromEntries(tables.map((table) => [table, count(b.store, table)]));
  const before = snapshot();
  const nodeBefore = b.pack.get(node.id);
  const hintCandidate = {
    kind: 'experience', operation: 'remember',
    data: { text: 'Direct gate hints lesson', conditions: ['when testing'] },
    independenceKey: 'user:h1', observedOutcome: 'helped', evidence: ['user:h2'],
  };
  const hintJson = JSON.stringify(hintCandidate);
  const nodeVerdict = b.pack.assessGate(node);
  const candidateVerdict = b.pack.assessGate({ ...renderBase({ nodeId: node.id }), independenceKey: 'user:self' });
  const hintVerdict = b.pack.assessGate(hintCandidate);
  const dormantVerdict = b.pack.assessGate({ kind: 'experience', data: { text: 'Only one support lesson' }, independenceKey: 'user:only' });
  const rejectVerdict = b.pack.assessGate({ kind: 'memory', data: { text: 'Wrong kind' } });
  assert.deepEqual(nodeVerdict, { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  assert.equal(candidateVerdict.decision, 'active');
  assert.equal(hintVerdict.decision, 'active');
  assert.equal(dormantVerdict.decision, 'dormant');
  assert.equal(rejectVerdict.decision, 'reject');
  assert.equal(JSON.stringify(hintCandidate), hintJson, 'assessment never mutates the candidate');
  for (const result of [nodeVerdict, candidateVerdict, hintVerdict, dormantVerdict, rejectVerdict]) {
    assert.deepEqual(Object.keys(result), ['decision', 'reasons', 'policyVersion']);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.reasons), true);
    assert.ok(Array.isArray(result.reasons) && result.reasons.length > 0);
    assert.ok(result.reasons.every((reason) => typeof reason === 'string' && reason.length > 0));
  }
  assert.deepEqual(snapshot(), before, 'read-only assessment writes no graph, command, governance or outbox row');
  assert.deepEqual(b.pack.get(node.id), nodeBefore);
  assert.equal(b.pack.get(node.id).state, 'candidate');
  assert.equal(b.pack.get(node.id).revision, 1);

  b.switches.setEnabled('experience.pack', false);
  const whileDisabled = b.pack.assessGate(node);
  assert.equal(whileDisabled.decision, 'active');
  assert.deepEqual(snapshot(), before, 'read-only port remains readable without write side effects');
  assert.deepEqual(b.pack.get(node.id), nodeBefore);
});

test('assessGate experience matrix: two distinct supports plus helped/hurt outcome is active; insufficient is dormant; conflict/invalid reject', async (t) => {
  const farm = createFarm(t);
  const b = await bootExperience(farm, farm.root());
  const bare = { kind: 'experience', operation: 'remember', data: { text: 'Experience gate evidence lesson', conditions: ['when testing'] } };
  const verdict = (candidate) => b.pack.assessGate(candidate);
  assert.deepEqual(verdict({ ...bare, independenceKey: 'user:a', observedOutcome: 'helped' }), { decision: 'dormant', reasons: ['insufficient-independent-supports'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({ ...bare, independenceKey: 'user:a', observedOutcome: 'neutral' }), { decision: 'dormant', reasons: ['insufficient-independent-supports', 'insufficient-real-outcomes'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({ ...bare, independenceKey: 'user:a', observedOutcome: null }), { decision: 'dormant', reasons: ['insufficient-independent-supports', 'insufficient-real-outcomes'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict(bare), { decision: 'dormant', reasons: ['insufficient-independent-supports', 'insufficient-real-outcomes'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({ ...bare, evidence: ['user:a', 'user:b'], feedback: ['helped'] }), { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({ ...bare, evidence: ['user:a', 'user:b'], observedOutcome: 'hurt' }), { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({ ...bare, evidence: ['user:a', 'user:a'], observedOutcome: 'helped' }), { decision: 'dormant', reasons: ['insufficient-independent-supports'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({ ...bare, independenceKey: 'user:a', observedOutcome: 'helped', evidence: [{ stance: 'supports', sourceId: 'user:b' }] }), { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({ ...bare, evidence: ['user:a', 'user:b'], feedback: ['neutral'] }), { decision: 'dormant', reasons: ['insufficient-real-outcomes'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({ ...bare, evidence: ['user:a', 'user:b'], feedback: [{ outcome: 'hurt' }] }), { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({ ...bare, evidence: ['user:a', 'user:b', { stance: 'contradicts', independenceKey: 'user:c' }], observedOutcome: 'helped' }), { decision: 'reject', reasons: ['conflicting-evidence'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({ ...bare, evidence: ['user:a', 'user:b'], observedOutcome: 'helped', nodeId: 'missing-node' }), { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  const withoutOperation = { ...bare };
  delete withoutOperation.operation;
  assert.equal(verdict({ ...withoutOperation, evidence: ['user:a', 'user:b'], observedOutcome: 'helped' }).decision, 'active');

  for (const invalid of [null, undefined, 'candidate', 42, [], () => {}]) {
    assert.deepEqual(verdict(invalid), { decision: 'reject', reasons: ['invalid-candidate'], policyVersion: 'experience-gate-v1' });
  }
  for (const wrongKind of [{ kind: 'memory' }, { kind: 'note' }, { typeId: 'memory.fact' }, { kind: 7 }]) {
    assert.deepEqual(verdict({ ...bare, ...wrongKind }), { decision: 'reject', reasons: ['wrong-candidate-kind'], policyVersion: 'experience-gate-v1' });
  }
  for (const badOperation of ['', '   ', 7, {}]) {
    assert.deepEqual(verdict({ ...bare, operation: badOperation }), { decision: 'reject', reasons: ['invalid-operation'], policyVersion: 'experience-gate-v1' });
  }
  for (const badIndependence of ['', '   ', 7, {}]) {
    assert.deepEqual(verdict({ ...bare, independenceKey: badIndependence }), { decision: 'reject', reasons: ['invalid-independence-key'], policyVersion: 'experience-gate-v1' });
  }
  for (const badOutcome of ['maybe', 1, {}]) {
    assert.deepEqual(verdict({ ...bare, observedOutcome: badOutcome }), { decision: 'reject', reasons: ['invalid-observed-outcome'], policyVersion: 'experience-gate-v1' });
  }
  const invalidData = [
    null, 'text', [], {},
    { text: '' }, { text: 7 }, { text: 'x'.repeat(4001) }, { text: 'valid', extra: true },
    { text: 'valid', title: '' }, { text: 'valid', title: 'x'.repeat(121) }, { text: 'valid', theme: 7 },
    { text: 'valid', scope: 'x'.repeat(161) }, { text: 'valid', conditions: 'not-array' },
    { text: 'valid', conditions: new Array(17).fill('x') }, { text: 'valid', conditions: [''] },
    { text: 'valid', conditions: [7] }, { text: 'valid', conditions: ['x'.repeat(41)] },
    { text: 'valid', tags: 'not-array' }, { text: 'valid', tags: [''] }, { text: 'valid', tags: [7] },
    { text: 'valid', confidence: -0.1 }, { text: 'valid', confidence: 1.1 }, { text: 'valid', confidence: Number.NaN },
    { text: 'valid', confidence: '0.5' },
  ];
  for (const data of invalidData) {
    assert.deepEqual(verdict({ ...bare, data }), { decision: 'reject', reasons: ['invalid-data'], policyVersion: 'experience-gate-v1' });
  }
  const invalidHints = [
    { evidence: 'user:a' }, { evidence: [7] }, { evidence: [{ stance: 'unknown', independenceKey: 'user:a' }] },
    { evidence: [{ stance: 'supports' }] }, { evidence: [''] }, { supports: {} }, { supports: [7] },
    { feedback: 'helped' }, { feedback: [7] }, { feedback: [{ outcome: 'maybe' }] }, { outcomes: {} },
    { existing: 'bad' }, { existing: [null] }, { conflicts: [7] }, { existing: [{ observedOutcome: 'maybe' }] },
  ];
  for (const hints of invalidHints) {
    assert.deepEqual(verdict({ ...bare, ...hints }), { decision: 'reject', reasons: ['invalid-evidence-input'], policyVersion: 'experience-gate-v1' });
  }
  assert.equal(b.graph.listNodes({}).length, 0);

  const node = b.pack.capture({ text: 'Governance-backed gate lesson', conditions: ['when testing'], scope: 'personal' });
  const nodeCandidate = { kind: 'experience', operation: 'remember', data: { text: 'Governance-backed gate lesson' }, nodeId: node.id };
  assert.deepEqual(verdict(nodeCandidate), { decision: 'dormant', reasons: ['insufficient-independent-supports', 'insufficient-real-outcomes'], policyVersion: 'experience-gate-v1' });
  const sourceA = b.pack.addSource({ kind: 'conversation', uri: 'session://node-a' });
  const sourceB = b.pack.addSource({ kind: 'conversation', uri: 'session://node-b' });
  b.pack.attachEvidence({ nodeId: node.id, sourceId: sourceA.id, independenceKey: 'user:a' });
  b.pack.attachEvidence({ nodeId: node.id, sourceId: sourceB.id, independenceKey: 'user:a' });
  b.pack.recordOutcome({ nodeId: node.id, outcome: 'neutral' });
  assert.deepEqual(verdict(nodeCandidate), { decision: 'dormant', reasons: ['insufficient-independent-supports', 'insufficient-real-outcomes'], policyVersion: 'experience-gate-v1' });
  const sourceC = b.pack.addSource({ kind: 'conversation', uri: 'session://node-c' });
  b.pack.attachEvidence({ nodeId: node.id, sourceId: sourceC.id, independenceKey: 'user:b' });
  assert.deepEqual(verdict(nodeCandidate), { decision: 'dormant', reasons: ['insufficient-real-outcomes'], policyVersion: 'experience-gate-v1' });
  b.pack.recordOutcome({ nodeId: node.id, outcome: 'helped' });
  assert.deepEqual(verdict(nodeCandidate), { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict(node), { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  const sourceD = b.pack.addSource({ kind: 'conversation', uri: 'session://node-d' });
  b.pack.attachEvidence({ nodeId: node.id, sourceId: sourceD.id, stance: 'contradicts', independenceKey: 'user:c' });
  assert.deepEqual(verdict(nodeCandidate), { decision: 'reject', reasons: ['conflicting-evidence'], policyVersion: 'experience-gate-v1' });
  assert.equal(b.pack.get(node.id).state, 'candidate');
  assert.equal(b.pack.get(node.id).revision, 1);

  const contextNode = b.pack.capture({ text: 'Context evidence lesson', conditions: ['when testing'] });
  const contextSourceA = b.pack.addSource({ kind: 'conversation', uri: 'session://context-a' });
  const contextSourceB = b.pack.addSource({ kind: 'conversation', uri: 'session://context-b' });
  b.pack.attachEvidence({ nodeId: contextNode.id, sourceId: contextSourceA.id, independenceKey: 'user:x' });
  b.pack.attachEvidence({ nodeId: contextNode.id, sourceId: contextSourceB.id, independenceKey: 'user:y' });
  const contextCandidate = { kind: 'experience', operation: 'remember', data: { text: 'Context evidence candidate' } };
  assert.deepEqual(verdict({
    candidate: contextCandidate,
    existing: [{ nodeId: contextNode.id, state: 'candidate', observedOutcome: 'helped' }],
    conflicts: [],
  }), { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({
    candidate: contextCandidate,
    existing: [],
    conflicts: [{ nodeId: contextNode.id, state: 'active', observedOutcome: 'hurt' }],
  }), { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  assert.deepEqual(verdict({
    candidate: contextCandidate,
    existing: [{ nodeId: contextNode.id, state: 'superseded', observedOutcome: 'helped' }],
    conflicts: [],
  }), { decision: 'dormant', reasons: ['insufficient-independent-supports', 'insufficient-real-outcomes'], policyVersion: 'experience-gate-v1' });
});

test('real kernel: experience assessGate as graph-organize provider keeps insufficient evidence dormant; supplementing evidence activates a later candidate', async (t) => {
  const farm = createFarm(t);
  const b = await bootExperience(farm, farm.root(), { withGraph: true });
  const seq = { value: 0 };
  const first = seedCandidate(b.store, seq, {
    canonicalKey: 'gate:experience:lesson', operation: 'remember', independenceKey: 'user:exp-a', observedOutcome: 'helped',
    data: { text: 'Experience lesson initial cobaltowlx', conditions: ['when testing'], scope: 'personal' },
  });
  const firstResult = b.organizer.organizeCandidate(first.candidateId);
  assert.equal(firstResult.status, 'dormant');
  assert.equal(firstResult.nodeId, nodeIdOf(first.candidateId));
  const firstNodeId = firstResult.nodeId;
  assert.equal(b.graph.getNode(firstNodeId).state, 'candidate');
  assert.equal(b.graph.getNode(firstNodeId).revision, 1);
  const firstEvidence = b.governance.listEvidence({ nodeId: firstNodeId });
  assert.equal(firstEvidence.length, 1);
  assert.equal(firstEvidence[0].stance, 'supports');
  assert.equal(firstEvidence[0].independenceKey, 'user:exp-a');
  assert.deepEqual(b.governance.listFeedback({ nodeId: firstNodeId }).map((item) => item.outcome), ['helped']);
  assert.equal(b.governance.listReviews({ nodeId: firstNodeId })[0].decision, 'defer');
  assert.equal(b.governance.listReviews({ nodeId: firstNodeId })[0].reviewer, 'auto-governor:experience-gate-v1');
  const dormantFound = b.disclosure.find('cobaltowlx');
  assert.equal(dormantFound.results.some((item) => item.state === 'active'), false);
  assert.equal(dormantFound.results.some((item) => item.state === 'candidate'), true, 'dormant candidate is findable by default');

  // Read-only port re-assessment of the same candidate before/after supplementing evidence on its dormant node.
  const beforeSupplement = b.pack.assessGate({ candidate: first.candidate, nodeId: firstNodeId });
  assert.deepEqual(beforeSupplement, { decision: 'dormant', reasons: ['insufficient-independent-supports'], policyVersion: 'experience-gate-v1' });
  const commandsBefore = count(b.store, 'write_commands');
  const source = b.pack.addSource({ kind: 'conversation', uri: 'session://m2b2-experience-supplement' });
  b.pack.attachEvidence({ nodeId: firstNodeId, sourceId: source.id, stance: 'supports', independenceKey: 'user:exp-b' });
  assert.equal(b.pack.get(firstNodeId).state, 'candidate');
  assert.equal(b.pack.get(firstNodeId).revision, 1);
  const afterSupplement = b.pack.assessGate({ candidate: first.candidate, nodeId: firstNodeId });
  assert.deepEqual(afterSupplement, { decision: 'active', reasons: ['two-independent-supports', 'real-outcome-present'], policyVersion: 'experience-gate-v1' });
  assert.equal(count(b.store, 'write_commands'), commandsBefore, 'read-only assessGate does not issue GAM commands');
  assert.equal(b.pack.get(firstNodeId).state, 'candidate', 'assessGate does not itself transition the dormant node');
  assert.equal(b.pack.get(firstNodeId).revision, 1);
  assert.equal(b.governance.listEvidence({ nodeId: firstNodeId }).length, 2);
  // With the supplemented evidence the dormant node can now pass the existing K4b lifecycle gate.
  const verifiedFirst = b.pack.verify({ nodeId: firstNodeId, expectedRevision: 1 });
  const activatedFirst = b.pack.activate({ nodeId: firstNodeId, expectedRevision: verifiedFirst.revision });
  assert.equal(activatedFirst.state, 'active');
  assert.equal(b.disclosure.find('cobaltowlx').results.length, 1, 'supplemented experience becomes active and findable');

  const replacement = seedCandidate(b.store, seq, {
    canonicalKey: 'gate:experience:lesson', operation: 'correct', independenceKey: 'user:exp-c', observedOutcome: null,
    data: { text: 'Experience lesson improved zephyrfalconx', conditions: ['when testing'], scope: 'personal' },
  });
  const secondResult = b.organizer.organizeCandidate(replacement.candidateId);
  assert.equal(secondResult.status, 'active');
  assert.equal(secondResult.nodeId, nodeIdOf(replacement.candidateId));
  assert.deepEqual(secondResult.supersedes, [firstNodeId]);
  assert.equal(secondResult.policyVersion, 'experience-gate-v1');
  assert.equal(secondResult.reviewer, 'auto-governor:experience-gate-v1');
  assert.equal(secondResult.threshold.policyVersion, 'experience-gate-v1');
  const secondThresholdAudit = b.store.get(
    "SELECT reviewer, detail_json FROM engram_graph_organize_audit WHERE candidate_id = ? AND action = 'threshold'",
    replacement.candidateId,
  );
  assert.equal(secondThresholdAudit.reviewer, 'auto-governor:experience-gate-v1');
  assert.equal(JSON.parse(secondThresholdAudit.detail_json).policyVersion, 'experience-gate-v1');
  const secondNodeId = secondResult.nodeId;
  assert.equal(b.graph.getNode(secondNodeId).state, 'active');
  assert.equal(b.graph.getNode(firstNodeId).state, 'superseded');
  assert.deepEqual(b.graph.listRevisions(firstNodeId).map((revision) => revision.state), ['candidate', 'verified', 'active', 'superseded']);
  assert.deepEqual(b.graph.listRevisions(secondNodeId).map((revision) => revision.state), ['candidate', 'verified', 'active']);
  assert.equal(b.governance.listReviews({ nodeId: secondNodeId })[0].decision, 'approve');
  assert.equal(b.governance.listReviews({ nodeId: secondNodeId })[0].reviewer, 'auto-governor:experience-gate-v1');
  const secondEvidence = b.governance.listEvidence({ nodeId: secondNodeId });
  assert.equal(secondEvidence.length, 3, 'the replacement carries all three distinct independent support keys');
  assert.deepEqual(secondEvidence.map((item) => item.independenceKey).sort(), ['user:exp-a', 'user:exp-b', 'user:exp-c']);
  assert.equal(secondEvidence.every((item) => item.stance === 'supports'), true);
  assert.deepEqual(b.governance.listFeedback({ nodeId: secondNodeId }).map((item) => item.outcome), ['helped'], 'the real outcome that activated the replacement is persisted on the new node');
  const oldSupersedeEvidence = b.governance.listEvidence({ nodeId: firstNodeId }).filter((item) => item.stance === 'context');
  assert.equal(oldSupersedeEvidence.length, 1, 'superseded old node gets a governance context record');
  const oldSupersedeReview = b.governance.listReviews({ nodeId: firstNodeId }).filter((item) => item.id.startsWith('auto-supersede-review:'));
  assert.equal(oldSupersedeReview.length, 1);
  assert.equal(oldSupersedeReview[0].decision, 'approve');
  assert.equal(oldSupersedeReview[0].reviewer, 'auto-governor:experience-gate-v1');
  assert.equal(JSON.parse(oldSupersedeReview[0].note).action, 'superseded');
  const newFound = b.disclosure.find('zephyrfalconx');
  assert.equal(newFound.status, 'ok');
  assert.equal(newFound.results.length, 1, 'active experience is findable immediately after graph-organize write');
  assert.equal(b.disclosure.find('cobaltowlx').results.length, 0);
  assert.equal(b.index.stats().byState.active, 1);
  assert.equal(b.index.stats().byState.superseded, 1);
  assert.equal(b.organizer.status().pending, 0);
  assert.equal(b.organizer.status().processed, 2);
});
