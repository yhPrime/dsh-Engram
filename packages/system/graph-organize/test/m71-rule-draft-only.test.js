// M7.1 A3: rule directives are advisory drafts only; the organizer never auto-approves,
// supersedes, retires or resurrects them, even with a forced active threshold provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ruleConfirmationDigest, readRuleActivationConfirmation } from 'engram-contracts';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { autoProductionPlugin } from '../../auto-production/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { rulePackPlugin } from '../../../packs/rule/src/index.js';
import { graphOrganizePlugin, GRAPH_ORGANIZE_SERVICE } from '../src/index.js';
import { bootRule, createFarm } from '../../../packs/rule/test/helpers.js';

const LEDGER = 'engram_graph_organize_items';
const AUDIT = 'engram_graph_organize_audit';
const BASE_TIME = Date.parse('2026-12-24T12:00:00.000Z');
const nodeIdOf = (candidateId) => 'auto:' + candidateId;
const STRONG = { title: '回答格式', text: '用户明确要求：所有回答先给结论。', scope: 'project', environment: 'production', recall: { positions: ['task-before'], text: '回答前检查格式规则' } };
const digestOf = (node) => ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data });

function seedCandidate(store, seqState, overrides = {}) {
  const seq = overrides.seq ?? (seqState.value += 1);
  const sessionId = overrides.sessionId ?? 'm71-rules-session';
  const eventId = sessionId + ':' + seq;
  const timestamp = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_events(event_id, session_id, seq, occurred_at, kind, actor_role, payload_ref, project_id, task_id, turn_id, source_kind, event_hash, ingested_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    eventId, sessionId, seq, timestamp, 'user.message', 'user', 'raw/events/m71/' + sessionId + '/' + seq + '.jsonl',
    null, null, 'turn-' + seq, 'conversation', 'a'.repeat(64), timestamp,
  );
  const candidateId = overrides.candidateId ?? ('m71-rule-candidate-' + seq);
  const data = overrides.data ?? STRONG;
  const operation = overrides.operation ?? 'remember';
  const canonicalKey = overrides.canonicalKey ?? ('rule:m71:' + seq);
  const independenceKey = overrides.independenceKey ?? ('user:m71:' + seq);
  store.run(
    'INSERT INTO engram_auto_candidates(candidate_id, batch_id, event_id, session_id, seq, kind, data_json, operation, canonical_key, source_refs_json, independence_key, observed_outcome, extractor, policy_version, created_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    candidateId, 'batch:' + eventId, eventId, sessionId, seq, overrides.kind ?? 'rule', JSON.stringify(data), operation, canonicalKey,
    JSON.stringify([eventId]), independenceKey, null, 'm71-test-extractor', 'm71-test-policy-v1', timestamp,
  );
  return { candidateId, eventId, seq, operation, data, canonicalKey };
}

async function bootCustom(t, provider, memory = false) {
  const farm = createFarm(t);
  const root = farm.root();
  const kernel = farm.track(createKernel());
  const mount = async (plugin, config) => {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
    return handle;
  };
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(writeGatePlugin);
  await mount(governancePlugin);
  await mount(featureSwitchHubPlugin);
  if (memory) await mount(memoryPackPlugin);
  await mount(rulePackPlugin);
  await mount(autoProductionPlugin);
  const auto = kernel.ctx.get('autoProduction');
  auto.status();
  await mount(graphOrganizePlugin, { policyVersion: 'm71-forced-policy', thresholdProvider: provider });
  return {
    kernel, store: kernel.ctx.get('sqliteStore'), graph: kernel.ctx.get('gamGraph'),
    gate: kernel.ctx.get('writeGate'), governance: kernel.ctx.get('governance'),
    pack: kernel.ctx.get('rulePack'), memory: memory ? kernel.ctx.get('memoryPack') : null,
    auto, organizer: kernel.ctx.get(GRAPH_ORGANIZE_SERVICE),
  };
}

function confirmDraft(b, node, reviewer = 'alice') {
  let current = node;
  if (!current.data.recall) {
    const proposed = current.data.proposedRecall ?? { positions: ['task-before'], text: '用户补充的召回条件' };
    current = b.pack.capture({ ...current.data, nodeId: current.id, expectedRevision: current.revision, recall: { positions: [...proposed.positions], text: proposed.text } }, { actor: 'ui:inbox', reason: 'ui:rule.capture' });
  }
  return b.pack.activate({ nodeId: current.id, expectedRevision: current.revision, reviewer, confirmationDigest: digestOf(current), actor: 'ui:inbox' });
}

function makeConfirmedRule(b, seq, { candidateId, canonicalKey, data = STRONG }) {
  seedCandidate(b.store, seq, { candidateId, canonicalKey, data });
  const result = b.organizer.organizeCandidate(candidateId);
  assert.equal(result.status, 'draft');
  const node = b.graph.getNode(nodeIdOf(candidateId));
  const active = confirmDraft(b, node);
  assert.equal(active.state, 'active');
  return { active, result, node };
}

test('M7.1-G1 real RulePack v2 L1 candidate only creates a draft: report.active=0, report.draft=1, reviewer is defer', async (t) => {
  const b = await bootRule(t, { pipeline: true });
  const seq = { value: 0 };
  const seeded = seedCandidate(b.store, seq, { candidateId: 'm71-l1-draft', canonicalKey: 'rule:m71:l1' });
  const report = b.organizer.organize({ limit: 10 });
  assert.equal(report.status, 'ok');
  assert.equal(report.processed, 1);
  assert.equal(report.active, 0);
  assert.equal(report.draft, 1);
  assert.equal(report.dormant, 0);
  assert.equal(report.failed, 0);
  const result = report.results.find((item) => item.candidateId === seeded.candidateId);
  assert.equal(result.status, 'draft');
  assert.equal(result.decision, 'draft');
  const node = b.graph.getNode(nodeIdOf(seeded.candidateId));
  assert.equal(node.typeId, 'rule.directive');
  assert.equal(node.state, 'draft');
  assert.deepEqual(b.graph.listRevisions(node.id).map((entry) => entry.state), ['draft'], 'no automatic transition occurred');
  assert.deepEqual(b.pack.list({ state: 'active' }), []);
  const reviews = b.governance.listReviews({ nodeId: node.id });
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].decision, 'defer');
  assert.match(reviews[0].reviewer, /^auto-governor:/u);
  assert.equal(readRuleActivationConfirmation(reviews[0].note), null);
  const audit = b.store.get('SELECT decision, detail_json FROM ' + AUDIT + ' WHERE candidate_id = ? AND action = ?', seeded.candidateId, 'threshold');
  const detail = JSON.parse(audit.detail_json);
  assert.equal(audit.decision, 'draft');
  assert.equal(detail.requestedDecision, 'draft');
  assert.equal(detail.effectiveDecision, 'draft');
});

test('M7.1-G2 a forced active threshold verdict for a rule stays draft and never supersedes an already active rule', async (t) => {
  const b = await bootCustom(t, (ctx) => ctx.kind === 'rule'
    ? { decision: 'active', rules: ['forced-active-test'], reason: 'forced active provider' }
    : { decision: 'dormant' });
  const seq = { value: 0 };
  const oldId = 'm71-conflict-old';
  const old = makeConfirmedRule(b, seq, { candidateId: oldId, canonicalKey: 'rule:m71:conflict', data: { ...STRONG, text: '用户明确要求：所有回答先给旧版结论。' } });
  const oldRevision = old.active.revision;
  const replacementId = 'm71-conflict-new';
  seedCandidate(b.store, seq, {
    candidateId: replacementId, canonicalKey: 'rule:m71:conflict', data: { ...STRONG, text: '用户明确要求：所有回答先给新版结论。' },
  });
  const result = b.organizer.organizeCandidate(replacementId);
  assert.equal(result.status, 'draft');
  assert.equal(result.decision, 'draft');
  assert.deepEqual(result.supersedes, []);
  const newNode = b.graph.getNode(nodeIdOf(replacementId));
  assert.equal(newNode.state, 'draft');
  const oldNode = b.graph.getNode(old.active.id);
  assert.equal(oldNode.state, 'active');
  assert.equal(oldNode.revision, oldRevision);
  assert.deepEqual(b.graph.listEdges({ fromId: old.active.id, relation: 'superseded-by' }), []);
  assert.deepEqual(b.graph.listEdges({ relation: 'superseded-by' }), []);
  assert.deepEqual(b.pack.list({ state: 'active' }).map((node) => node.id), [old.active.id]);
  assert.deepEqual(b.pack.list({ state: 'superseded' }), []);
  const audit = b.store.all('SELECT action, decision, detail_json FROM ' + AUDIT + ' WHERE candidate_id = ? ORDER BY id', replacementId);
  assert.deepEqual(audit.map((row) => row.action), ['threshold', 'node.create', 'rule.conflict', 'governance.review']);
  const threshold = audit.find((row) => row.action === 'threshold');
  assert.equal(threshold.decision, 'draft');
  assert.deepEqual([JSON.parse(threshold.detail_json).requestedDecision, JSON.parse(threshold.detail_json).effectiveDecision], ['active', 'draft']);
  const newNodeReviews = b.governance.listReviews({ nodeId: newNode.id });
  assert.deepEqual(newNodeReviews.map((item) => item.decision), ['defer']);
  assert.equal(readRuleActivationConfirmation(newNodeReviews[0].note), null);
  assert.equal(b.governance.listReviews({ nodeId: old.active.id }).filter((item) => String(item.reviewer).startsWith('auto-governor:') && item.decision === 'approve').length, 0);
});

test('M7.1-G3 a forced active rule forget candidate only records a pending draft ledger row and retires no live rule', async (t) => {
  const b = await bootCustom(t, (ctx) => ctx.kind === 'rule'
    ? { decision: 'active', rules: ['forced-retire-test'], reason: 'forced active forget provider' }
    : { decision: 'dormant' });
  const seq = { value: 0 };
  const target = makeConfirmedRule(b, seq, { candidateId: 'm71-forget-target', canonicalKey: 'rule:m71:forget', data: { ...STRONG, text: '用户明确要求：回答必须附风险。' } });
  const targetId = target.active.id;
  const targetRevision = target.active.revision;
  const beforeReviews = b.governance.listReviews({ nodeId: targetId }).length;
  seedCandidate(b.store, seq, {
    candidateId: 'm71-forget-candidate', kind: 'rule', operation: 'forget', canonicalKey: 'rule:m71:forget',
    independenceKey: 'user:m71:forget', data: { title: '回答格式', text: '不再生效', scope: 'project', environment: 'production' },
  });
  const result = b.organizer.organizeCandidate('m71-forget-candidate');
  assert.equal(result.status, 'draft');
  assert.equal(result.decision, 'draft');
  assert.deepEqual(result.retiredNodeIds, []);
  assert.equal(result.nodeId, null);
  assert.deepEqual(result.supersedes, []);
  const current = b.graph.getNode(targetId);
  assert.equal(current.state, 'active');
  assert.equal(current.revision, targetRevision);
  assert.equal(b.governance.listReviews({ nodeId: targetId }).length, beforeReviews, 'no automatic evidence review was added to the target');
  assert.equal(b.governance.listReviews({ nodeId: targetId }).filter((item) => item.decision === 'approve').length, 1, 'only the manually confirmed approval exists');
  const ledger = b.store.get('SELECT status, decision, node_id, is_fact, result_json FROM ' + LEDGER + ' WHERE candidate_id = ?', 'm71-forget-candidate');
  assert.deepEqual({ status: ledger.status, decision: ledger.decision, nodeId: ledger.node_id, isFact: ledger.is_fact }, { status: 'draft', decision: 'draft', nodeId: null, isFact: 0 });
  const stored = JSON.parse(ledger.result_json);
  assert.deepEqual(stored.retiredNodeIds, []);
  assert.equal(stored.nodeId, null);
  const audits = b.store.all('SELECT action, decision, detail_json FROM ' + AUDIT + ' WHERE candidate_id = ? ORDER BY id', 'm71-forget-candidate');
  assert.deepEqual(audits.map((row) => row.action), ['threshold'], 'no governance approve/review row was recorded for a rule forget');
  const detail = JSON.parse(audits[0].detail_json);
  assert.equal(detail.requestedDecision, 'active');
  assert.equal(detail.effectiveDecision, 'draft');
  assert.equal(detail.retire, true);
});

test('M7.1-G4 automatic rule decisions never approve: reviews are defer only, the auto reviewer is not a confirmation, audit keeps requested/effective decisions', async (t) => {
  const b = await bootRule(t, { pipeline: true });
  const seq = { value: 0 };
  seedCandidate(b.store, seq, { candidateId: 'm71-auto-l1', canonicalKey: 'rule:m71:auto-l1', data: STRONG });
  seedCandidate(b.store, seq, { candidateId: 'm71-auto-weak', canonicalKey: 'rule:m71:auto-weak', data: { title: '猜测', text: '所有回答先给结论。' } });
  seedCandidate(b.store, seq, { candidateId: 'm71-auto-conditional', canonicalKey: 'rule:m71:auto-cond', data: { title: '条件', text: '用户要求：只要开始构建就先跑测试。' } });
  const report = b.organizer.organize({ limit: 10 });
  assert.equal(report.status, 'ok');
  assert.equal(report.active, 0);
  assert.equal(report.draft, 1);
  assert.equal(report.dormant, 2);
  assert.equal(report.failed, 0);
  assert.equal(report.rejected, 0);
  const reviews = b.governance.listReviews();
  assert.ok(reviews.length >= 3);
  assert.equal(reviews.some((item) => item.decision === 'approve'), false, 'no automatic reviewer may approve a rule');
  for (const review of reviews) {
    assert.equal(review.decision, 'defer');
    assert.match(review.reviewer, /^auto-governor:/u);
    assert.equal(readRuleActivationConfirmation(review.note), null);
  }
  for (const node of b.pack.list()) assert.equal(node.state, 'draft');
  const audit = b.store.get('SELECT decision, detail_json FROM ' + AUDIT + ' WHERE candidate_id = ? AND action = ?', 'm71-auto-l1', 'threshold');
  const detail = JSON.parse(audit.detail_json);
  assert.equal(audit.decision, 'draft');
  assert.equal(detail.requestedDecision, 'draft');
  assert.equal(detail.effectiveDecision, 'draft');
  assert.equal(b.organizer.status().active, 0);
  assert.equal(b.organizer.status().draft, 1);
});

test('M7.1-G5 replay returns the existing ledger result without writes and never downgrades a manually confirmed active rule; equal content dedupes to it', async (t) => {
  const b = await bootRule(t, { pipeline: true });
  const seq = { value: 0 };
  const first = seedCandidate(b.store, seq, { candidateId: 'm71-replay-first', canonicalKey: 'rule:m71:replay', data: STRONG });
  const admitted = b.organizer.organizeCandidate(first.candidateId);
  assert.equal(admitted.status, 'draft');
  const nodeId = nodeIdOf(first.candidateId);
  const tables = ['gam_nodes', 'gam_node_revisions', 'gam_edges', 'governance_reviews', 'write_commands', LEDGER, AUDIT];
  const snapshot = () => Object.fromEntries(tables.map((table) => [table, b.store.get('SELECT COUNT(*) AS n FROM ' + table).n]));
  const beforeReplay = snapshot();
  const replay = b.organizer.organizeCandidate(first.candidateId);
  assert.equal(replay.alreadyOrganized, true);
  assert.equal(replay.status, 'draft');
  assert.equal(replay.nodeId, nodeId);
  assert.deepEqual(snapshot(), beforeReplay, 'ledger replay writes nothing');

  const active = confirmDraft(b, b.graph.getNode(nodeId));
  assert.equal(active.state, 'active');
  assert.equal(active.revision, 3);
  seedCandidate(b.store, seq, { candidateId: 'm71-replay-same', canonicalKey: 'rule:m71:replay', data: STRONG });
  const beforeDuplicate = snapshot();
  const duplicate = b.organizer.organizeCandidate('m71-replay-same');
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(duplicate.nodeId, nodeId);
  const afterDuplicate = snapshot();
  assert.equal(afterDuplicate.gam_nodes, beforeDuplicate.gam_nodes, 'duplicate content never creates a second rule or active node');
  assert.equal(afterDuplicate.gam_edges, beforeDuplicate.gam_edges);
  assert.equal(b.graph.getNode(nodeId).state, 'active');
  assert.equal(b.graph.getNode(nodeId).revision, active.revision);
  assert.deepEqual(b.pack.list({ state: 'active' }).map((node) => node.id), [nodeId]);

  const beforeOldReplay = snapshot();
  const oldReplay = b.organizer.organizeCandidate(first.candidateId);
  assert.equal(oldReplay.alreadyOrganized, true);
  assert.equal(oldReplay.status, 'draft', 'the prior ledger result is returned verbatim as historical status');
  assert.deepEqual(snapshot(), beforeOldReplay, 'old ledger replay does not modify any table');
  assert.equal(b.graph.getNode(nodeId).state, 'active');
  assert.equal(b.graph.getNode(nodeId).revision, active.revision);
});

test('M7.1-G6 non-rule memory facts keep active and supersede semantics under a forced active provider', async (t) => {
  const b = await bootCustom(t, (ctx) => ctx.kind === 'memory'
    ? { decision: 'active', rules: ['forced-memory-test'], reason: 'non-rule active path' }
    : { decision: 'dormant' }, true);
  const seq = { value: 0 };
  const old = seedCandidate(b.store, seq, {
    candidateId: 'm71-memory-old', kind: 'memory', canonicalKey: 'memory:m71:pref', operation: 'remember',
    data: { text: 'Real memory old preference amberfoxword', kind: 'preference', scope: 'personal' },
  });
  const first = b.organizer.organizeCandidate(old.candidateId);
  assert.equal(first.status, 'active');
  assert.equal(b.graph.getNode(first.nodeId).state, 'active');
  assert.equal(b.graph.getNode(first.nodeId).typeId, 'memory.fact');
  const replacement = seedCandidate(b.store, seq, {
    candidateId: 'm71-memory-new', kind: 'memory', canonicalKey: 'memory:m71:pref', operation: 'correct',
    data: { text: 'Real memory new preference cobaltowlword', kind: 'preference', scope: 'personal' },
  });
  const second = b.organizer.organizeCandidate(replacement.candidateId);
  assert.equal(second.status, 'active');
  assert.deepEqual(second.supersedes, [first.nodeId]);
  assert.equal(b.graph.getNode(first.nodeId).state, 'superseded');
  assert.equal(b.graph.getNode(second.nodeId).state, 'active');
  assert.equal(b.graph.listEdges({ fromId: first.nodeId, relation: 'superseded-by' }).length, 1);
  assert.deepEqual(b.pack.list(), [], 'the rule pack never lists memory nodes');
  const latestAudit = b.store.all('SELECT action FROM ' + AUDIT + ' WHERE candidate_id = ? ORDER BY id', replacement.candidateId).map((row) => row.action);
  assert.ok(latestAudit.includes('node.transition'));
  assert.ok(latestAudit.includes('edge.create'));
});
