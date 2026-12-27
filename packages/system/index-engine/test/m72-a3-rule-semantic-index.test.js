// M7.2a3 index: rule.directive@2 uses the same index with a trigger-only document, never rule bodies.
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
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { INDEX_ENGINE_SERVICE, indexEnginePlugin } from '../src/index.js';
import { DisclosureGate } from '../../disclosure-gate/src/index.js';
import { deriveRuleRecallTier } from 'engram-contracts';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
async function bootRuleIndex(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m72-a3-index-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const mount = async (plugin, config) => {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
  };
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(contentFsPlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(featureSwitchHubPlugin);
  await mount(embeddingLocalPlugin);
  await mount(indexEnginePlugin);
  const graph = kernel.ctx.get('gamGraph');
  const index = kernel.ctx.get(INDEX_ENGINE_SERVICE);
  const store = kernel.ctx.get('sqliteStore');
  const gate = new DisclosureGate({
    switches: { isEnabled: () => true }, graph, index,
    governance: { recordFeedback() {} }, contentFs: { dataRoot: root }, now: () => NOW, secret: 'a3-index-test-secret',
  });
  return { graph, index, store, gate, root };
}
function dataV2(over = {}) {
  return {
    title: 'Release governance alpha title', text: 'BODY-ONLY-SECRET 用户明确要求：不要索引这段正文。',
    scope: 'repo-scope alpha', environment: 'production-env',
    recall: { positions: ['topic-hit'], text: 'triggeralpha topic recall words' }, ...over,
  };
}
const audit = { sessionId: 'index-session', turnId: 'turn-1', contextEpoch: 'dsh-compaction-v1:0' };
const request = { position: 'topic-hit', visible: { status: 'available', messages: [] } };

test('a3-index-01 active @2 rule enters the index through live sync and survives rebuild', async (t) => {
  const b = await bootRuleIndex(t);
  const node = b.graph.createNode({ id: 'rule:a3:active', typeId: 'rule.directive', schemaVersion: 2, state: 'active', data: dataV2() });
  assert.equal(node.schemaVersion, 2);
  b.index.syncPending();
  const row = b.store.get('SELECT node_id, state, type_id, schema_version FROM engram_index_docs WHERE node_id = ?', node.id);
  assert.deepEqual({ ...row }, { node_id: node.id, state: 'active', type_id: 'rule.directive', schema_version: 2 });
  assert.equal(b.index.searchLexical('triggeralpha').some((candidate) => candidate.nodeId === node.id), true);
  const rebuilt = b.index.rebuild();
  assert.equal(rebuilt.indexed, 1);
  assert.equal(b.index.searchLexical('triggeralpha').some((candidate) => candidate.nodeId === node.id), true);
  const again = b.store.get('SELECT node_id, state, type_id, schema_version FROM engram_index_docs WHERE node_id = ?', node.id);
  assert.deepEqual({ ...again }, { ...row });
});

test('a3-index-02 @2 document text is title + recall.text + scope + environment and excludes body, proposedRecall, tier and digest', async (t) => {
  const b = await bootRuleIndex(t);
  const extra = {
    text: 'PRIVATEBODYONLY 用户要求：只读正文不得污染触发。',
    proposedRecall: { positions: ['task-before'], text: 'PROPOSEDONLY ignored trigger' },
    confirmationDigest: 'f'.repeat(64),
  };
  const node = b.graph.createNode({ id: 'rule:a3:projection', typeId: 'rule.directive', schemaVersion: 2, state: 'active', data: dataV2(extra) });
  b.index.syncPending();
  const doc = b.store.get('SELECT title, text, scope, environment FROM engram_index_docs WHERE node_id = ?', node.id);
  const expected = [node.data.title, node.data.recall.text, node.data.scope, node.data.environment].join('\n');
  assert.equal(doc.text, expected);
  assert.equal(doc.title, node.data.title);
  assert.equal(doc.environment, node.data.environment);
  assert.equal(doc.text.includes('PRIVATEBODYONLY'), false);
  assert.equal(doc.text.includes('PROPOSEDONLY'), false);
  assert.equal(doc.text.includes('confirmationDigest'), false);
  assert.equal(doc.text.includes('f'.repeat(64)), false);
  assert.equal(doc.text.includes(deriveRuleRecallTier(node.data.recall.positions)), false);
  assert.deepEqual(b.index.searchLexical('PRIVATEBODYONLY'), []);
  assert.deepEqual(b.index.searchLexical('PROPOSEDONLY'), []);
  assert.deepEqual(b.index.searchLexical('confirmationDigest'), []);
  for (const token of ['Release', 'governance', 'triggeralpha', 'recall', 'repo-scope', 'production-env']) {
    assert.equal(b.index.searchLexical(token).some((candidate) => candidate.nodeId === node.id), true, token);
  }
  b.index.rebuild();
  const rebuiltDoc = b.store.get('SELECT text FROM engram_index_docs WHERE node_id = ?', node.id);
  assert.equal(rebuiltDoc.text, expected);
});

test('a3-index-03 draft @2 is indexed in its draft state but the gate resolver never injects it', async (t) => {
  const b = await bootRuleIndex(t);
  const node = b.graph.createNode({ id: 'rule:a3:draft', typeId: 'rule.directive', schemaVersion: 2, state: 'draft', data: dataV2({ title: 'Draft title', recall: { positions: ['topic-hit'], text: 'draftgatewaytoken trigger words' } }) });
  b.index.syncPending();
  const row = b.store.get('SELECT state FROM engram_index_docs WHERE node_id = ?', node.id);
  assert.equal(row.state, 'draft');
  assert.equal(b.index.searchLexical('draftgatewaytoken').some((candidate) => candidate.nodeId === node.id), true);
  const observed = b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: 'draftgatewaytoken trigger words', seq: 1 });
  assert.equal(observed.accepted, true);
  const result = b.gate.resolveRuleRecall(audit, request);
  assert.equal(result.injected, false);
  assert.equal(result.messages.length, 0);
  assert.equal(JSON.stringify(result).includes(node.id), false);
});

test('a3-index-04 superseded and retired @2 documents remain indexed by state but never revive through recall', async (t) => {
  const b = await bootRuleIndex(t);
  const superseded = b.graph.createNode({ id: 'rule:a3:superseded', typeId: 'rule.directive', schemaVersion: 2, state: 'active', data: dataV2({ title: 'Superseded title', recall: { positions: ['topic-hit'], text: 'obsoletetrigger shared words' } }) });
  const retired = b.graph.createNode({ id: 'rule:a3:retired', typeId: 'rule.directive', schemaVersion: 2, state: 'active', data: dataV2({ title: 'Retired title', recall: { positions: ['topic-hit'], text: 'obsoletetrigger shared words' } }) });
  b.graph.transitionNode({ nodeId: superseded.id, expectedRevision: superseded.revision, toState: 'superseded' });
  b.graph.transitionNode({ nodeId: retired.id, expectedRevision: retired.revision, toState: 'retired' });
  b.index.syncPending();
  assert.equal(b.store.get('SELECT state FROM engram_index_docs WHERE node_id = ?', superseded.id).state, 'superseded');
  assert.equal(b.store.get('SELECT state FROM engram_index_docs WHERE node_id = ?', retired.id).state, 'retired');
  assert.equal(b.index.searchLexical('obsoletetrigger').filter((candidate) => candidate.nodeId === superseded.id).length > 0, true);
  b.index.rebuild();
  assert.equal(b.store.get('SELECT state FROM engram_index_docs WHERE node_id = ?', superseded.id).state, 'superseded');
  const observed = b.index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: 'obsoletetrigger shared words', seq: 1 });
  assert.equal(observed.accepted, true);
  const result = b.gate.resolveRuleRecall(audit, request);
  assert.equal(result.injected, false);
  assert.equal(result.messages.length, 0);
  assert.equal(JSON.stringify(result).includes('obsoletetrigger'), false);
});

test('a3-index-05 legacy @1 rule document is unchanged and non-rule schemaVersion 2 stays skipped', async (t) => {
  const b = await bootRuleIndex(t);
  const legacyData = { title: 'Legacy title', text: '用户明确要求：legacytoken 原文必须保留。', scope: 'legacy-scope', environment: 'legacy-env' };
  const legacy = b.graph.createNode({ id: 'rule:a3:legacy', typeId: 'rule.directive', schemaVersion: 1, state: 'active', data: legacyData });
  const memoryV2 = b.graph.createNode({ id: 'memory:a3:v2', typeId: 'memory.fact', schemaVersion: 2, state: 'active', data: { text: 'v2memorytoken must remain skipped', title: 'v2 memory title' } });
  b.index.syncPending();
  const doc = b.store.get('SELECT text, title, scope, environment FROM engram_index_docs WHERE node_id = ?', legacy.id);
  assert.equal(doc.text, [legacyData.title, legacyData.text, legacyData.scope].join('\n'));
  assert.equal(doc.text.includes('legacy-env'), false);
  assert.deepEqual(b.index.searchLexical('legacytoken').map((candidate) => candidate.nodeId), [legacy.id]);
  assert.equal(b.index.searchLexical('v2memorytoken').length, 0);
  assert.equal(b.store.get('SELECT node_id FROM engram_index_docs WHERE node_id = ?', memoryV2.id), undefined);
  const rebuilt = b.index.rebuild();
  assert.equal(rebuilt.indexed, 1);
  assert.equal(b.store.get('SELECT text FROM engram_index_docs WHERE node_id = ?', legacy.id).text, [legacyData.title, legacyData.text, legacyData.scope].join('\n'));
  assert.equal(b.store.get('SELECT node_id FROM engram_index_docs WHERE node_id = ?', memoryV2.id), undefined);
});
