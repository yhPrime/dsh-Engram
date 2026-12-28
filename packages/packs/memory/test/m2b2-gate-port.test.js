// plan: M2b-2 memory gate port: read-only assessGate on each memoryPack instance,
// own non-enumerable transition property, K4a data validation, frozen reasons,
// and a real-kernel graph-organize link proving active memory is immediately findable.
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
import { MemoryPack, memoryPackPlugin, MEMORY_PACK_SERVICE } from '../src/index.js';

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
    root() { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m2b2-memory-')); roots.push(root); return root; },
    track(kernel) { kernels.push(kernel); return kernel; },
  };
}

async function bootMemory(farm, root, options = {}) {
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
    await mount(memoryPackPlugin);
    const memory = kernel.ctx.get(MEMORY_PACK_SERVICE);
    await mount(graphOrganizePlugin, {
      policyVersion: 'm2b2-memory-gate',
      thresholdProvider: (ctx) => memory.assessGate(ctx),
    });
  } else {
    await mount(governancePlugin);
    await mount(featureSwitchHubPlugin);
    await mount(memoryPackPlugin);
  }
  return {
    kernel, root,
    store: kernel.ctx.get('sqliteStore'),
    graph: kernel.ctx.get('gamGraph'),
    governance: kernel.ctx.get('governance'),
    switches: kernel.ctx.get('featureSwitches'),
    pack: kernel.ctx.get(MEMORY_PACK_SERVICE),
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
  const candidateId = overrides.candidateId ?? `m2b2-memory-${seq}`;
  const kind = overrides.kind ?? 'memory';
  const data = overrides.data ?? { text: 'Memory gate test ' + candidateId };
  const operation = overrides.operation ?? 'remember';
  const canonicalKey = overrides.canonicalKey ?? 'gate:memory:' + seq;
  const sourceRefs = overrides.sourceRefs ?? [eventId];
  const independenceKey = overrides.independenceKey ?? 'user:m2b2-memory:' + seq;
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

test('assessGate is an own frozen-period read-only property; prototype/export unchanged and README records contract lag', async (t) => {
  const farm = createFarm(t);
  const b = await bootMemory(farm, farm.root());
  const descriptor = Object.getOwnPropertyDescriptor(b.pack, 'assessGate');
  assert.ok(descriptor, 'assessGate is an own property of each instance');
  assert.equal(typeof descriptor.value, 'function');
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.writable, false);
  assert.equal(descriptor.configurable, false);
  assert.equal(Object.hasOwn(MemoryPack.prototype, 'assessGate'), false, 'prototype method table stays frozen');
  assert.equal(Object.getOwnPropertyNames(MemoryPack.prototype).includes('assessGate'), false);
  assert.deepEqual(Object.keys(b.pack), [], 'the own method is non-enumerable');
  const module = await import('../src/index.js');
  assert.equal(Object.keys(module).includes('assessGate'), false);
  assert.equal(typeof module.MemoryPack, 'function');
  const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const phrase of ['assessGate', 'frozen-period transition shape', '契约滞后', 'Contract lag']) {
    assert.ok(readme.includes(phrase), 'memory README documents: ' + phrase);
  }

  const tables = ['gam_nodes', 'gam_edges', 'gam_outbox', 'write_commands', 'governance_sources',
    'governance_evidence', 'governance_reviews', 'governance_feedback'];
  const snapshot = () => Object.fromEntries(tables.map((table) => [table, count(b.store, table)]));
  const before = snapshot();
  const activeCandidate = { kind: 'memory', operation: 'remember', data: { text: 'Explicit memory gate preference', kind: 'preference' } };
  const beforeJson = JSON.stringify(activeCandidate);
  const results = [
    b.pack.assessGate(activeCandidate),
    b.pack.assessGate({ ...activeCandidate, data: { text: 'Weak memory guess', kind: 'fact' } }),
    b.pack.assessGate({ ...activeCandidate, data: { text: '', kind: 'preference' } }),
    b.pack.assessGate({ candidate: { ...activeCandidate, data: { text: 'Explicit rule', kind: 'rule' } }, existing: [], conflicts: [] }),
  ];
  assert.equal(JSON.stringify(activeCandidate), beforeJson, 'assessment never mutates the candidate');
  for (const result of results) {
    assert.deepEqual(Object.keys(result), ['decision', 'reasons', 'policyVersion']);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.reasons), true);
    assert.ok(Array.isArray(result.reasons) && result.reasons.length > 0);
    assert.ok(result.reasons.every((reason) => typeof reason === 'string' && reason.length > 0));
  }
  assert.deepEqual(snapshot(), before, 'read-only assessment writes no graph, command, governance or outbox row');
  assert.equal(b.graph.listNodes({}).length, 0);
  assert.equal(b.pack.list().length, 0);

  b.switches.setEnabled('memory.pack', false);
  const whileDisabled = b.pack.assessGate({ ...activeCandidate, data: { text: 'Read while writes disabled', kind: 'preference' } });
  assert.equal(whileDisabled.decision, 'dormant', 'switch defaults off (and dependsOn memory.pack), so no auto-activation');
  assert.deepEqual(whileDisabled.reasons, ['explicit-remember-preference', 'auto-activate-disabled']);
  assert.deepEqual(snapshot(), before, 'read-only port remains readable without write side effects');
});

test('assessGate memory matrix: auto-activate switch defaults off; when on only explicit preference/tool candidates are active, weak speculation stays dormant, invalid candidates reject', async (t) => {
  const farm = createFarm(t);
  const b = await bootMemory(farm, farm.root());
  const base = { kind: 'memory', operation: 'remember', data: { text: 'Persistent preference text', kind: 'preference' } };
  const verdict = (candidate) => b.pack.assessGate(candidate);
  const autoSwitch = b.switches.get('governance.auto-activate-explicit');
  assert.equal(autoSwitch.default, false);
  assert.equal(b.switches.isEnabled('governance.auto-activate-explicit'), false);
  assert.match(autoSwitch.title, /[\u4e00-\u9fff]/, 'switch carries a Chinese title');
  assert.deepEqual(verdict(base), { decision: 'dormant', reasons: ['explicit-remember-preference', 'auto-activate-disabled'], policyVersion: 'memory-gate-v1' });
  assert.deepEqual(verdict({ ...base, operation: 'forget' }), { decision: 'dormant', reasons: ['explicit-forget-tool', 'auto-activate-disabled'], policyVersion: 'memory-gate-v1' });
  assert.deepEqual(verdict({ ...base, data: { text: 'Ordinary auto capture', kind: 'fact', confidence: 0.99 } }), { decision: 'dormant', reasons: ['weak-speculation'], policyVersion: 'memory-gate-v1' }, 'ordinary auto capture never auto-activates');
  b.switches.setEnabled('governance.auto-activate-explicit', true);
  assert.deepEqual(verdict(base), { decision: 'active', reasons: ['explicit-remember-preference'], policyVersion: 'memory-gate-v1' });
  assert.deepEqual(verdict({ operation: 'remember', data: { text: 'Kind optional preference', kind: 'preference' } }), { decision: 'active', reasons: ['explicit-remember-preference'], policyVersion: 'memory-gate-v1' });
  assert.deepEqual(verdict({ candidate: base }), { decision: 'active', reasons: ['explicit-remember-preference'], policyVersion: 'memory-gate-v1' });
  assert.deepEqual(verdict({ kind: 'memory.fact', operation: ' REMEMBER ', data: { text: 'Case/space normalized remember', kind: 'preference' } }), { decision: 'active', reasons: ['explicit-remember-preference'], policyVersion: 'memory-gate-v1' });

  for (const data of [
    { text: 'Weak fact', kind: 'fact' },
    { text: 'Weak unspecified kind' },
  ]) {
    assert.deepEqual(verdict({ ...base, data }), { decision: 'dormant', reasons: ['weak-speculation'], policyVersion: 'memory-gate-v1' });
  }
  assert.deepEqual(verdict({ ...base, data: { text: 'High-confidence ordinary capture', kind: 'fact', confidence: 0.99 } }), { decision: 'dormant', reasons: ['weak-speculation'], policyVersion: 'memory-gate-v1' }, 'ordinary auto capture is not auto-activated even when the switch is on');
  // M2c-2b by-tool operations: explicit correct requires an explicit (non auto-derived) canonicalKey.
  assert.deepEqual(verdict({ ...base, operation: 'correct' }), { decision: 'dormant', reasons: ['missing-explicit-canonical-key'], policyVersion: 'memory-gate-v1' });
  assert.deepEqual(verdict({ ...base, operation: 'correct', canonicalKey: 'auto:' + 'a'.repeat(64) }), { decision: 'dormant', reasons: ['missing-explicit-canonical-key'], policyVersion: 'memory-gate-v1' });
  assert.deepEqual(verdict({ ...base, operation: 'correct', canonicalKey: 'pref:tea' }), { decision: 'active', reasons: ['explicit-correct-tool'], policyVersion: 'memory-gate-v1' });
  assert.deepEqual(verdict({ ...base, operation: 'correct', canonicalKey: 'pref:tea', data: { text: 'Weak correction fact', kind: 'fact' } }), { decision: 'active', reasons: ['explicit-correct-tool'], policyVersion: 'memory-gate-v1' });
  assert.deepEqual(verdict({ ...base, operation: 'forget' }), { decision: 'active', reasons: ['explicit-forget-tool'], policyVersion: 'memory-gate-v1' });
  assert.deepEqual(verdict({ ...base, operation: 'forget', canonicalKey: 'pref:tea' }), { decision: 'active', reasons: ['explicit-forget-tool'], policyVersion: 'memory-gate-v1' });

  for (const invalid of [null, undefined, 'candidate', 42, [], () => {}]) {
    assert.deepEqual(verdict(invalid), { decision: 'reject', reasons: ['invalid-candidate'], policyVersion: 'memory-gate-v1' });
  }
  for (const wrongKind of [{ kind: 'experience' }, { kind: 'note' }, { typeId: 'experience.lesson' }, { kind: 7 }]) {
    const result = verdict({ ...base, ...wrongKind });
    assert.equal(result.decision, 'reject');
    assert.deepEqual(result.reasons, ['wrong-candidate-kind']);
  }
  for (const badOperation of [undefined, null, '', '   ', 7, {}]) {
    const candidate = { ...base, operation: badOperation };
    assert.deepEqual(verdict(candidate), { decision: 'reject', reasons: ['invalid-operation'], policyVersion: 'memory-gate-v1' });
  }
  const invalidData = [
    null, 'text', [], {},
    { text: '' }, { text: 7 }, { text: 'x'.repeat(4001) },
    { text: 'valid', extra: true }, { text: 'valid', title: '' }, { text: 'valid', title: 'x'.repeat(121) },
    { text: 'valid', theme: 7 }, { text: 'valid', scope: 'x'.repeat(161) },
    { text: 'valid', tags: 'not-array' }, { text: 'valid', tags: new Array(17).fill('x') },
    { text: 'valid', tags: [''] }, { text: 'valid', tags: ['x'.repeat(41)] }, { text: 'valid', tags: [7] },
    { text: 'valid', kind: 'procedure' },
    { text: 'valid', kind: 'wish' }, { text: 'valid', confidence: -0.1 }, { text: 'valid', confidence: 1.1 },
    { text: 'valid', confidence: Number.NaN }, { text: 'valid', confidence: '0.5' },
  ];
  for (const data of invalidData) {
    assert.deepEqual(verdict({ ...base, data }), { decision: 'reject', reasons: ['invalid-data'], policyVersion: 'memory-gate-v1' });
  }
  b.switches.setEnabled('governance.auto-activate-explicit', false);
  assert.equal(verdict(base).decision, 'dormant', 'turning the switch off again stops auto-activation');
  assert.equal(b.pack.list().length, 0);
  assert.equal(b.graph.listNodes({}).length, 0);
});

// M7 S5: slim memory-pack no longer classifies rule/procedure content or activates rules.
// These are negative guards against restoring either half of the removed branch.
test('M7 S5 memory refuses legacy kind=rule/procedure at capture, direct write gate and assessGate without writing', async (t) => {
  const farm = createFarm(t);
  const b = await bootMemory(farm, farm.root());
  const writeGate = b.kernel.ctx.get('writeGate');
  const tables = ['gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_outbox', 'write_commands', 'governance_reviews'];
  const counts = () => Object.fromEntries(tables.map((table) => [table, count(b.store, table)]));
  const before = counts();
  const legacy = {
    rule: { text: '用户明确要求：所有回答先给结论。', title: 'Legacy rule', tags: ['legacy'], kind: 'rule', confidence: 0.9 },
    procedure: { text: 'Legacy procedure material', title: 'Legacy procedure', kind: 'procedure' },
  };
  for (const [kind, data] of Object.entries(legacy)) {
    assert.throws(() => b.pack.capture(data), (error) => error && error.code === 'WRITE_VALIDATION_FAILED', 'capture rejects ' + kind);
    assert.throws(() => writeGate.submit({ kind: 'node.create', typeId: 'memory.fact', schemaVersion: 1, data }), (error) => error && error.code === 'WRITE_VALIDATION_FAILED', 'schema rejects ' + kind);
    const verdict = b.pack.assessGate({ kind: 'memory', operation: 'remember', data });
    assert.deepEqual(verdict, { decision: 'reject', reasons: ['invalid-data'], policyVersion: 'memory-gate-v1' }, 'memory gate rejects ' + kind + ' before classification');
  }
  // Only fact/preference (or an absent kind) remain valid memory material; facts stay dormant here.
  b.switches.setEnabled('governance.auto-activate-explicit', true);
  assert.equal(b.pack.assessGate({ kind: 'memory', operation: 'remember', data: { text: 'fact material', kind: 'fact' } }).decision, 'dormant');
  assert.equal(b.pack.assessGate({ kind: 'memory', operation: 'remember', data: { text: 'preference material', kind: 'preference' } }).decision, 'active');
  assert.deepEqual(counts(), before, 'every refusal is read-only and writes no memory or governance row');
  assert.equal(b.pack.list().length, 0);
});

test('real kernel: memory gate activates explicit preferences and refuses legacy rule data before any node is written', async (t) => {
  const farm = createFarm(t);
  const b = await bootMemory(farm, farm.root(), { withGraph: true });
  b.switches.setEnabled('governance.auto-activate-explicit', true);
  const seq = { value: 0 };
  const preference = seedCandidate(b.store, seq, {
    operation: 'remember', data: { text: 'Explicit persistent preference m2b2memorytoken', kind: 'preference', scope: 'personal' },
    canonicalKey: 'gate:memory:preference', independenceKey: 'user:m2b2:memory',
  });
  const legacyRule = seedCandidate(b.store, seq, {
    operation: 'remember', data: { text: 'Explicit persistent rule m2b2ruletoken', kind: 'rule', scope: 'personal' },
    canonicalKey: 'gate:memory:rule', independenceKey: 'user:m2b2:rule',
  });
  const weak = seedCandidate(b.store, seq, {
    operation: 'remember', data: { text: 'Weak speculative memory m2b2weaktoken', kind: 'fact', scope: 'personal' },
    canonicalKey: 'gate:memory:weak', independenceKey: 'user:m2b2:weak',
  });
  const report = b.organizer.organize({ limit: 10 });
  assert.equal(report.status, 'ok');
  assert.equal(report.processed, 3);
  assert.equal(report.active, 1);
  assert.equal(report.dormant, 1);
  assert.equal(report.rejected, 1);
  assert.equal(report.failed, 0);
  assert.equal(report.results.find((item) => item.candidateId === preference.candidateId).status, 'active');
  const rejectedRule = report.results.find((item) => item.candidateId === legacyRule.candidateId);
  assert.equal(rejectedRule.status, 'rejected');
  assert.equal(rejectedRule.threshold, null, 'schema rejects legacy data.kind=rule before the gate');
  assert.equal(rejectedRule.errorCode, 'GRAPH_ORGANIZE_SCHEMA_INVALID');
  assert.equal(report.results.find((item) => item.candidateId === weak.candidateId).status, 'dormant');
  assert.equal(b.graph.getNode(nodeIdOf(preference.candidateId)).state, 'active');
  assert.equal(b.graph.getNode(nodeIdOf(legacyRule.candidateId)), undefined, 'no memory node exists for legacy rule data');
  assert.equal(b.graph.getNode(nodeIdOf(weak.candidateId)).state, 'candidate');
  assert.equal(b.pack.get(nodeIdOf(preference.candidateId)).state, 'active');
  assert.throws(() => b.pack.get(nodeIdOf(legacyRule.candidateId)), (error) => error.code === 'MEMORY_NODE_NOT_FOUND');
  const prefFound = b.disclosure.find('m2b2memorytoken');
  assert.equal(prefFound.status, 'ok');
  assert.equal(prefFound.results.length, 1, 'active memory is findable immediately after graph-organize write');
  const prefRead = b.disclosure.read({ ref: prefFound.results[0].ref, full: true });
  assert.equal(prefRead.tier, 3);
  assert.match(prefRead.content, /Explicit persistent preference m2b2memorytoken/);
  assert.equal(b.disclosure.find('m2b2ruletoken').results.length, 0);
  const weakFound = b.disclosure.find('m2b2weaktoken');
  assert.equal(weakFound.results.length, 1, 'dormant candidate is findable by default now');
  assert.equal(weakFound.results[0].state, 'candidate');
  assert.equal(b.index.stats().byState.active, 1);
  assert.equal(b.index.stats().byState.candidate, 1);
  for (const candidate of [preference]) {
    const reviews = b.governance.listReviews({ nodeId: nodeIdOf(candidate.candidateId) });
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].decision, 'approve');
    assert.equal(reviews[0].reviewer, 'auto-governor:memory-gate-v1');
    const judged = report.results.find((item) => item.candidateId === candidate.candidateId);
    assert.equal(judged.policyVersion, 'memory-gate-v1');
    assert.equal(judged.reviewer, 'auto-governor:memory-gate-v1');
    assert.equal(judged.threshold.policyVersion, 'memory-gate-v1');
    const thresholdAudit = b.store.get(
      "SELECT reviewer, detail_json FROM engram_graph_organize_audit WHERE candidate_id = ? AND action = 'threshold'",
      candidate.candidateId,
    );
    assert.equal(thresholdAudit.reviewer, 'auto-governor:memory-gate-v1');
    assert.equal(JSON.parse(thresholdAudit.detail_json).policyVersion, 'memory-gate-v1');
    assert.equal(JSON.parse(reviews[0].note).policyVersion, 'memory-gate-v1');
  }
  const weakReviews = b.governance.listReviews({ nodeId: nodeIdOf(weak.candidateId) });
  assert.equal(weakReviews.length, 1);
  assert.equal(weakReviews[0].decision, 'defer');
  assert.equal(weakReviews[0].reviewer, 'auto-governor:memory-gate-v1');
  const storeRow = b.store.get('SELECT status, decision, node_id, is_fact FROM engram_graph_organize_items WHERE candidate_id = ?', weak.candidateId);
  assert.deepEqual({ ...storeRow }, { status: 'dormant', decision: 'dormant', node_id: nodeIdOf(weak.candidateId), is_fact: 1 });
  assert.equal(b.organizer.status().active, 1);
  assert.equal(b.organizer.status().dormant, 1);
  assert.equal(b.organizer.status().pending, 0);
});

test('governance.auto-activate-explicit defaults off and, when on, activates only explicit preference/tool candidates; ordinary auto capture stays candidate', async (t) => {
  const farm = createFarm(t);
  const seedThree = (b) => {
    const seq = { value: 0 };
    return {
      preference: seedCandidate(b.store, seq, {
        candidateId: 'm2b2-switch-preference', operation: 'remember', canonicalKey: 'gate:switch:preference',
        data: { text: 'Explicit preference m2b2switchpreftoken', kind: 'preference', scope: 'personal' },
      }),
      tool: seedCandidate(b.store, seq, {
        candidateId: 'm2b2-switch-tool', operation: 'correct', canonicalKey: 'pref:m2b2:switch:tool',
        data: { text: 'Explicit tool correction m2b2switchtooltoken', kind: 'fact', scope: 'personal' },
      }),
      ordinary: seedCandidate(b.store, seq, {
        candidateId: 'm2b2-switch-ordinary', operation: 'remember', canonicalKey: 'auto:' + 'c'.repeat(64),
        data: { text: 'Ordinary auto capture m2b2switchordinarytoken', kind: 'fact', confidence: 0.99, scope: 'personal' },
      }),
    };
  };

  const off = await bootMemory(farm, farm.root(), { withGraph: true });
  const autoSwitch = off.switches.get('governance.auto-activate-explicit');
  assert.equal(autoSwitch.default, false);
  assert.equal(off.switches.isEnabled('governance.auto-activate-explicit'), false);
  assert.equal(typeof autoSwitch.title, 'string');
  assert.ok(autoSwitch.title.length > 0);
  const offSeeds = seedThree(off);
  const offReport = off.organizer.organize({ limit: 10 });
  assert.equal(offReport.status, 'ok');
  assert.equal(offReport.active, 0, 'default-off: nothing auto-activates');
  assert.equal(offReport.dormant, 3);
  for (const seeded of Object.values(offSeeds)) {
    assert.equal(off.graph.getNode(nodeIdOf(seeded.candidateId)).state, 'candidate', seeded.candidateId);
  }
  // The unverified preference is still findable as candidate metadata, but its body is not readable.
  const found = off.disclosure.find('m2b2switchpreftoken');
  assert.equal(found.status, 'ok');
  const offeredPreference = found.results.find((item) => item.metadata?.title === 'Explicit preference m2b2switchpreftoken');
  assert.ok(offeredPreference);
  assert.equal(offeredPreference.state, 'candidate');
  assert.throws(() => off.disclosure.read({ ref: offeredPreference.ref, full: true }), (error) => error && error.code === 'DISCLOSURE_REF_REVOKED');

  const on = await bootMemory(farm, farm.root(), { withGraph: true });
  const onSeeds = seedThree(on);
  on.switches.setEnabled('governance.auto-activate-explicit', true);
  const onReport = on.organizer.organize({ limit: 10 });
  assert.equal(onReport.status, 'ok');
  assert.equal(onReport.processed, 3);
  assert.equal(onReport.active, 2, 'only explicit preference and explicit tool candidates activate');
  assert.equal(onReport.dormant, 1);
  assert.equal(on.graph.getNode(nodeIdOf(onSeeds.preference.candidateId)).state, 'active');
  assert.equal(on.graph.getNode(nodeIdOf(onSeeds.tool.candidateId)).state, 'active');
  assert.equal(on.graph.getNode(nodeIdOf(onSeeds.ordinary.candidateId)).state, 'candidate', 'ordinary auto capture never auto-activates');
  const activeFound = on.disclosure.find('m2b2switchpreftoken');
  assert.equal(activeFound.results.find((item) => item.metadata?.title === 'Explicit preference m2b2switchpreftoken').state, 'active');
  const candidateFound = on.disclosure.find('m2b2switchordinarytoken');
  assert.equal(candidateFound.results.find((item) => item.metadata?.title === 'Ordinary auto capture m2b2switchordinarytoken').state, 'candidate');
});
