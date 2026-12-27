// M7 S2a/M7.1 A3: the default runtime mounts engram-rule-pack and routes kind=rule candidates
// through the real write path into a draft; only an explicit user confirmation activates a rule.
// An active rule is visible at T1/T2/T3 and semanticCard; drafts never surface through recall.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEngramRuntime, ENGRAM_SERVICE_NAMES } from '../src/index.js';
import { RulePack, RULE_TYPE_ID, RULE_GATE_POLICY_VERSION } from 'engram-rule-pack';
import { ruleConfirmationDigest } from 'engram-contracts';

const BASE_TIME = Date.parse('2026-12-24T12:00:00.000Z');
const ACTIVE_TOKEN = 'ruleverifytoken';
const CONDITIONAL_TOKEN = 'ruleguardtoken';
const WEAK_TOKEN = 'ruleweaktoken';
const CONTEXT = Object.freeze({ sessionId: 'm7-s2a-rule-session', turnId: 'turn-1', contextEpoch: 'epoch-1' });
const nodeIdOfRef = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).n;

function createFarm(t) {
  const roots = [];
  const runtimes = [];
  t.after(async () => {
    for (const runtime of runtimes.reverse()) { try { await runtime.dispose(); } catch { /* best effort */ } }
    for (const root of roots) { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 }); } catch { /* best effort */ } }
  });
  return {
    root(prefix = 'engram-m7-s2a-') { const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(root); return root; },
    track(runtime) { runtimes.push(runtime); return runtime; },
  };
}

function seedRuleCandidate(store, seq, { candidateId, data, canonicalKey }) {
  const sessionId = 'm7-s2a-rules';
  const eventId = `${sessionId}:${seq}`;
  const occurredAt = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_events(event_id, session_id, seq, occurred_at, kind, actor_role, payload_ref, project_id, task_id, turn_id, source_kind, event_hash, ingested_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    eventId, sessionId, seq, occurredAt, 'user.message', 'user', `raw/events/m7-s2a/${seq}.jsonl`,
    null, null, `turn-${seq}`, 'conversation', 'a'.repeat(64), occurredAt,
  );
  store.run(
    'INSERT INTO engram_auto_candidates(candidate_id, batch_id, event_id, session_id, seq, kind, data_json, operation, canonical_key, source_refs_json, independence_key, observed_outcome, extractor, policy_version, created_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    candidateId, 'batch:' + eventId, eventId, sessionId, seq, 'rule', JSON.stringify(data), 'remember', canonicalKey,
    JSON.stringify([eventId]), `user:m7-s2a:${candidateId}`, null, 'm7-s2a-fixture', 'm7-s2a-fixture-v1', occurredAt,
  );
}

test('default assembly mounts the real RulePack as service 22 in the memory-type group', async (t) => {
  const farm = createFarm(t);
  const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m7-s2a-assembly-') }));
  assert.equal(ENGRAM_SERVICE_NAMES.length, 22);
  assert.equal(ENGRAM_SERVICE_NAMES.filter((name) => name === 'rulePack').length, 1);
  assert.equal(ENGRAM_SERVICE_NAMES.indexOf('rulePack'), ENGRAM_SERVICE_NAMES.indexOf('skillPack') + 1, 'rulePack follows the existing three domain packs');
  assert.deepEqual(Object.keys(rt.services), [...ENGRAM_SERVICE_NAMES]);
  assert.ok(rt.services.rulePack instanceof RulePack);
  assert.equal(rt.services.rulePack, rt.kernel.ctx.get('rulePack'));
  const entry = rt.assembly.entries.find((item) => item.id === 'rule-pack');
  assert.deepEqual({ ...entry, missingDependencies: [...entry.missingDependencies] }, {
    id: 'rule-pack', plugin: 'rule-pack', group: 'memory-type', service: 'rulePack', critical: false,
    included: true, state: 'active', reason: null, missingDependencies: [], errorCode: null,
  });
  assert.deepEqual(rt.assembly.groups['memory-type'], ['memory-pack', 'experience-pack', 'skill-pack', 'rule-pack']);
  assert.equal(rt.assembly.manifest.length, 22);
  assert.equal(rt.kernel.healthSnapshot().length, 22);
  assert.equal(rt.kernel.healthSnapshot().find((item) => item.name === 'rule-pack').state, 'active');
  assert.equal(rt.services.featureSwitches.isEnabled('rule.pack'), true);
});

test('kind=rule candidates route through rulePack gate to @2 draft-only rules; generic T1 uses legacy @1 and a3 resolver returns active @2 as T3', async (t) => {
  const farm = createFarm(t);
  const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m7-s2a-recall-') }));
  rt.services.autoProduction.status();
  const store = rt.services.sqliteStore;
  const graph = rt.services.gamGraph;
  const pack = rt.services.rulePack;
  const gate = rt.services.disclosureGate;
  const activeData = Object.freeze({
    title: '回答格式 ruleverifytitle',
    text: `The user requires every final answer to start with ${ACTIVE_TOKEN} and cite the release verification rule.`,
    scope: 'project', environment: 'production',
    recall: { positions: ['task-before'], text: '回答格式任务前以及主题命中时召回这条规则' },
  });
  const conditionalData = Object.freeze({
    title: '构建条件规则',
    text: `用户要求：只要开始构建就先运行 ${CONDITIONAL_TOKEN} 测试。`,
    scope: 'project', environment: 'production', conditional: true,
  });
  const weakData = Object.freeze({
    title: '猜测规则',
    text: `也许用户要求所有回答先给 ${WEAK_TOKEN} 结论。`,
    scope: 'project', environment: 'production',
  });
  const rows = [
    { candidateId: 'm7-s2a-active', data: activeData, canonicalKey: 'rule:m7-s2a:active' },
    { candidateId: 'm7-s2a-conditional', data: conditionalData, canonicalKey: 'rule:m7-s2a:conditional' },
    { candidateId: 'm7-s2a-weak', data: weakData, canonicalKey: 'rule:m7-s2a:weak' },
  ];
  rows.forEach((row, index) => seedRuleCandidate(store, index + 1, row));
  const report = rt.services.graphOrganize.organize({ limit: 10 });
  assert.equal(report.status, 'ok');
  assert.equal(report.processed, 3);
  assert.equal(report.active, 0);
  assert.equal(report.draft, 1);
  assert.equal(report.dormant, 2);
  assert.equal(report.rejected, 0);
  assert.equal(report.failed, 0);
  assert.equal(report.pending, 0);
  const resultOf = (candidateId) => report.results.find((item) => item.candidateId === candidateId);
  const draftResult = resultOf('m7-s2a-active');
  const conditionalResult = resultOf('m7-s2a-conditional');
  const weakResult = resultOf('m7-s2a-weak');
  assert.equal(draftResult.status, 'draft');
  assert.equal(draftResult.threshold.decision, 'draft');
  assert.equal(draftResult.threshold.policyVersion, RULE_GATE_POLICY_VERSION);
  assert.equal(draftResult.threshold.reason, 'explicit-claim-rule');
  assert.deepEqual([...draftResult.threshold.rules], []);
  assert.equal(draftResult.threshold.reason === 'no gate provider for candidate kind', false, 'rule route must not fall back to NO_THRESHOLD_PROVIDER');
  for (const [result, reason] of [[conditionalResult, 'conditional-review'], [weakResult, 'weak-user-attribution']]) {
    assert.equal(result.status, 'dormant');
    assert.equal(result.threshold.decision, 'dormant');
    assert.equal(result.threshold.policyVersion, RULE_GATE_POLICY_VERSION);
    assert.equal(result.threshold.reason, reason);
  }

  const nodeIdOf = (candidateId) => 'auto:' + candidateId;
  let activeNode = graph.getNode(nodeIdOf('m7-s2a-active'));
  const conditionalNode = graph.getNode(nodeIdOf('m7-s2a-conditional'));
  const weakNode = graph.getNode(nodeIdOf('m7-s2a-weak'));
  for (const node of [activeNode, conditionalNode, weakNode]) {
    assert.equal(node.typeId, RULE_TYPE_ID);
    assert.equal(node.schemaVersion, 2);
  }
  assert.equal(activeNode.state, 'draft');
  assert.equal(conditionalNode.state, 'draft');
  assert.equal(weakNode.state, 'draft');
  assert.equal(Object.hasOwn(activeNode.data, 'recall'), false, 'auto candidate recall is suggestion-only');
  assert.deepEqual(activeNode.data.proposedRecall, activeData.recall);
  assert.deepEqual(conditionalNode.data, conditionalData);
  assert.equal(conditionalNode.data.conditional, true);
  assert.equal(Object.hasOwn(weakNode.data, 'conditional'), false);
  assert.deepEqual(pack.list({ state: 'active' }).map((node) => node.id), []);
  assert.deepEqual(pack.list({ state: 'draft' }).map((node) => node.id).sort(), [activeNode.id, conditionalNode.id, weakNode.id].sort());
  assert.equal(graph.listNodes({ typeId: RULE_TYPE_ID }).length, 3);
  assert.equal(graph.listNodes({ typeId: 'memory.fact' }).length, 0);
  assert.equal(gate.find(ACTIVE_TOKEN).results.length, 0, 'a draft rule is not recallable before user confirmation');

  // M7.1 A3: the user's explicit confirmation is the only path from draft to active.
  activeNode = pack.capture({ ...activeNode.data, nodeId: activeNode.id, expectedRevision: activeNode.revision, recall: activeData.recall }, { actor: 'ui:inbox', reason: 'ui:rule.capture' });
  assert.equal(activeNode.state, 'draft');
  const confirmed = pack.activate({
    nodeId: activeNode.id, expectedRevision: activeNode.revision, reviewer: 'm7-s2a-reviewer',
    confirmationDigest: ruleConfirmationDigest(activeNode),
  });
  assert.equal(confirmed.state, 'active');
  activeNode = graph.getNode(activeNode.id);
  assert.equal(activeNode.state, 'active');
  assert.equal(activeNode.revision, confirmed.revision);
  assert.deepEqual(activeNode.data.recall, activeData.recall);
  assert.deepEqual(activeNode.data.proposedRecall, activeData.recall);
  assert.deepEqual(pack.list({ state: 'active' }).map((node) => node.id), [activeNode.id]);
  assert.deepEqual(pack.list({ state: 'draft' }).map((node) => node.id).sort(), [conditionalNode.id, weakNode.id].sort());

  // M7.2a3: generic T1/T2/T3 and find still serve only legacy @1. The unified rule resolver
  // owns active @2 full-text T3; keep the existing legacy active recall regression below.
  const legacyData = { title: activeData.title, text: activeData.text, scope: activeData.scope, environment: activeData.environment };
  const legacyDraft = rt.services.writeGate.submit({ kind: 'node.create', typeId: RULE_TYPE_ID, schemaVersion: 1, data: legacyData });
  const legacyActive = rt.services.writeGate.submit({ kind: 'node.transition', nodeId: legacyDraft.id, expectedRevision: legacyDraft.revision, toState: 'active', actor: 'm7-s2a-legacy-fixture' });
  assert.equal(legacyActive.schemaVersion, 1); assert.equal(legacyActive.state, 'active');

  // T1: an active rule is an on-demand reference-only card. Dormant drafts never surface.
  const t1 = gate.propose(ACTIVE_TOKEN);
  assert.equal(t1.tier, 1);
  assert.equal(t1.injected, true);
  assert.equal(t1.refs.length, 1);
  assert.equal(nodeIdOfRef(t1.refs[0]), legacyActive.id, 'generic T1 still uses only legacy @1; active @2 stays out of T1');
  assert.equal(t1.messages.length, 1);
  assert.equal(t1.messages[0].role, 'user');
  assert.equal(t1.messages[0].channel, 'source');
  assert.equal(t1.messages[0].content.includes(ACTIVE_TOKEN), false, 'T1 does not leak rule body');
  assert.equal(t1.messages[0].content.includes('The user requires'), false, 'T1 does not leak rule body');
  assert.equal(t1.messages[0].content.includes(activeNode.id), false, 'T1 does not leak raw node id');
  for (const token of [CONDITIONAL_TOKEN, WEAK_TOKEN]) {
    const proposedForDraft = gate.propose(token);
    for (const ref of proposedForDraft.refs) {
      assert.equal(nodeIdOfRef(ref), legacyActive.id, token + ': generic propose still only uses active legacy @1; draft and active @2 stay out of T1');
    }
    for (const hit of gate.find(token).results) {
      assert.equal(nodeIdOfRef(hit.ref), legacyActive.id, token + ': explicit find keeps only active legacy @1; draft and active @2 stay out of its refs');
    }
  }
  assert.equal(gate.find(ACTIVE_TOKEN).results.some((hit) => nodeIdOfRef(hit.ref) === activeNode.id), false, 'generic find does not issue an active @2 T1/T2 ref');

  // T2: explicit find/open returns rule metadata and counts only active, usable rule.directive.
  const found = gate.find(ACTIVE_TOKEN);
  assert.equal(found.status, 'ok');
  assert.equal(found.results.length, 1);
  assert.equal(found.results[0].kind, 'rule');
  assert.equal(found.results[0].metadata.kind, 'rule');
  assert.equal(found.results[0].metadata.count, 1);
  assert.equal(found.results[0].metadata.title.includes(ACTIVE_TOKEN), true);
  assert.equal(found.results[0].metadata.summary.includes(ACTIVE_TOKEN), true);
  const opened = gate.open({ ref: t1.refs[0] });
  assert.equal(opened.tier, 2);
  assert.equal(opened.kind, 'rule');
  assert.equal(opened.ref, t1.refs[0]);
  assert.deepEqual(opened.metadata, found.results[0].metadata);
  assert.equal(Object.hasOwn(opened.metadata, 'conditional'), false);
  assert.equal(Object.hasOwn(opened.metadata, 'theme'), false);
  assert.equal(Object.hasOwn(opened.metadata, 'sections'), false, 'rule must not fall through to the skill metadata branch');

  // T3: explicit full read returns the stored directive text/title for the active rule only.
  const full = gate.read({ ref: t1.refs[0], full: true });
  assert.equal(full.tier, 3);
  assert.equal(full.kind, 'rule');
  assert.equal(full.content, activeData.text);
  assert.equal(full.title, activeData.title);
  assert.deepEqual(full.sections, ['body']);
  assert.equal(full.truncated, false);

  // T1 semanticCard is on-demand and contains only the active materialKind=rule.
  const observed = rt.services.indexEngine.semanticObserve({
    kind: 'user.message', actorRole: 'user', sourceKind: 'conversation',
    text: activeData.text, seq: 1,
  });
  assert.equal(observed.accepted, true);
  const card = gate.semanticCard(CONTEXT);
  assert.equal(card.status, 'ok', JSON.stringify({ status: card.status, reason: card.reason, code: card.code }));
  assert.equal(card.tier, 1);
  assert.equal(card.injected, true);
  assert.equal(card.materials.length, 1);
  assert.equal(card.materials[0].nodeId, legacyActive.id);
  assert.equal(card.materials[0].typeId, RULE_TYPE_ID);
  assert.equal(card.materials[0].materialKind, 'rule');
  assert.equal(card.refs.length, 1);
  assert.equal(card.messages[0].content.includes(ACTIVE_TOKEN), false, 'semanticCard T1 is reference only');
  assert.equal(card.messages[0].content.includes('m7-s2a-active'), false);
  assert.equal(card.messages[0].content.includes('conditional'), false);

  // M7.2a3: the same real runtime now recalls the confirmed @2 through the additive resolver only.
  const recallObserved = rt.services.indexEngine.semanticObserve({
    kind: 'user.message', actorRole: 'user', sourceKind: 'conversation',
    text: activeData.recall.text, seq: 2,
  });
  assert.equal(recallObserved.accepted, true);
  const resolved = gate.resolveRuleRecall(CONTEXT, {
    position: 'task-before', snapshot: { latestUserIntent: activeData.recall.text },
    visible: { status: 'available', messages: [] },
  });
  assert.equal(resolved.status, 'ok', JSON.stringify({ status: resolved.status, reason: resolved.reason, code: resolved.code }));
  assert.equal(resolved.injected, true);
  assert.equal(resolved.tier, 3);
  assert.equal(resolved.messages.length, 1);
  assert.equal(resolved.items[0].ruleId, activeNode.id);
  assert.equal(resolved.items[0].revision, activeNode.revision);
  assert.equal(resolved.items[0].action, 'first-inject');
  assert.equal(resolved.messages[0].source.kind, 'engram-rule-recall');
  assert.equal(resolved.messages[0].source.ruleWitness.ruleId, activeNode.id);
  assert.ok(resolved.messages[0].content.includes(activeData.title));
  assert.ok(resolved.messages[0].content.includes(activeData.text));
  assert.equal(Object.hasOwn(resolved, 'refs'), false);
});