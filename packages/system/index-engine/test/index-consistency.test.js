// plan: M1a index consistency slice tests (v3 §4.4/M1).
// Covers the projector + checkpoint: write-gate hook makes memory/experience/skill writes visible
// immediately without manual rebuild; revise/retire make old content disappear; outbox is consumed
// in id order with same-batch same-node dedupe to the current final revision; checkpoint persists
// across restart; failed projections and throwing hooks roll back index + checkpoint + domain write;
// syncNode is single-node without moving the checkpoint; vectors degrade when embedding is
// unavailable (no lexical fallback) and backfill automatically on recovery; rebuildAndVerify
// rebuilds, resets the checkpoint, verifies and reports explicit degraded outcomes.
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
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { INDEX_ENGINE_SERVICE, IndexEngine, IndexEngineError, indexEnginePlugin } from '../src/index.js';

const CONSUMER = 'index-engine';
const TYPE_IDS = ['memory.fact', 'experience.lesson', 'skill.entry'];
const invalid = (error) => error instanceof IndexEngineError && error.code === 'INDEX_INVALID';

function createFarm(t) {
  const roots = [];
  const kernels = [];
  t.after(async () => {
    for (const kernel of kernels.reverse()) {
      try { await kernel.dispose(); } catch { /* may already be disposed */ }
    }
    for (const root of roots) {
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 60 }); } catch { /* best effort */ }
    }
  });
  return {
    root(prefix = 'engram-m1a-index-') {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
      roots.push(root);
      return root;
    },
    track(kernel) { kernels.push(kernel); return kernel; },
  };
}

async function boot(farm, root, options = {}) {
  const { withIndex = true, writeGateOrder = 'before', provider } = options;
  const kernel = createKernel();
  farm.track(kernel);
  const mount = async (plugin, config) => {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
    return { handle };
  };
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(contentFsPlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(featureSwitchHubPlugin);
  let writeGateHandle = null;
  if (writeGateOrder === 'before') writeGateHandle = (await mount(writeGatePlugin)).handle;
  await mount(embeddingLocalPlugin, provider === undefined ? {} : { provider });
  if (withIndex) await mount(indexEnginePlugin);
  if (writeGateOrder === 'after') writeGateHandle = (await mount(writeGatePlugin)).handle;
  const schemas = kernel.ctx.get('schemaRegistry');
  for (const typeId of TYPE_IDS) {
    schemas.register({
      typeId, schemaVersion: 1, owner: 'tests', schema: { type: 'object' },
      states: ['active', 'retired'], initialState: 'active',
      transitions: { active: ['retired'], retired: ['active'] },
    });
  }
  return {
    kernel, root,
    store: kernel.ctx.get('sqliteStore'),
    graph: kernel.ctx.get('gamGraph'),
    gate: kernel.ctx.get('writeGate'),
    writeGateHandle,
    index: kernel.ctx.get(INDEX_ENGINE_SERVICE),
    switches: kernel.ctx.get('featureSwitches'),
    embedding: kernel.ctx.get('embeddingLocal'),
  };
}

function checkpointRow(store) {
  return store.get('SELECT consumer, last_outbox_id, updated_at FROM engram_projection_checkpoints WHERE consumer = ?', CONSUMER);
}
function writeSkillFile(root, id, revHash, body) {
  const dir = path.join(root, 'content', 'skills', id, revHash);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), body);
}
const idsOf = (candidates) => candidates.map((candidate) => candidate.nodeId);
const hasNode = (candidates, nodeId) => candidates.some((candidate) => candidate.nodeId === nodeId);

test('three domain types written through write-gate are immediately searchable without rebuild; revise and retire remove old content', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-m1a-live-');
  const b = await boot(farm, root);
  const { gate, index, store } = b;

  // M1a API is an instance own, non-enumerable property; prototype stays the K5a nine methods.
  for (const method of ['syncPending', 'syncNode', 'status', 'rebuildAndVerify']) {
    assert.equal(typeof index[method], 'function', method);
    const descriptor = Object.getOwnPropertyDescriptor(index, method);
    assert.ok(descriptor, method + ' is an own property');
    assert.equal(descriptor.enumerable, false, method + ' is non-enumerable');
    assert.equal(descriptor.writable, false, method);
    assert.equal(descriptor.configurable, false, method);
    assert.equal(Object.hasOwn(IndexEngine.prototype, method), false, method + ' is not on the prototype yet');
  }
  assert.deepEqual(Object.getOwnPropertyNames(IndexEngine.prototype).sort(), ['constructor', 'upsert', 'remove', 'clear', 'rebuild', 'search', 'searchLexical', 'searchSemantic', 'expandNeighbors', 'stats'].sort());

  const initial = index.status();
  assert.equal(initial.status, 'ready');
  assert.equal(initial.enabled, true);
  assert.equal(initial.checkpoint, 0);
  assert.equal(initial.latestOutboxId, 0);
  assert.equal(initial.pending, 0);
  assert.equal(initial.indexed, 0);
  assert.equal(initial.vectorsPending, 0);
  assert.equal(initial.vectorStatus, 'ready');
  assert.equal(initial.embedding.available, true);

  // No index.rebuild() and no manual syncPending() are called anywhere in this test.
  index.rebuild = () => { throw new Error('manual rebuild must not be required for write visibility'); };

  // 1) memory.fact: create -> visible (lexical + hybrid), revise -> old token gone / new token hit.
  const memory = gate.submit({ kind: 'node.create', id: 'live-memory', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'quokkameadow memory body', title: 'Memory Live', tags: ['m1a'], scope: 'global' } });
  assert.equal(memory.state, 'active');
  assert.deepEqual(idsOf(index.searchLexical('quokkameadow')), ['live-memory']);
  const memoryHybrid = index.search('quokkameadow');
  assert.equal(memoryHybrid.status, 'ok');
  assert.equal(hasNode(memoryHybrid.candidates, 'live-memory'), true);
  let cp = checkpointRow(store);
  assert.equal(cp.consumer, CONSUMER);
  assert.equal(cp.last_outbox_id, 1);
  assert.equal(typeof cp.updated_at, 'string');
  assert.equal(Number.isNaN(Date.parse(cp.updated_at)), false);
  let status = index.status();
  assert.equal(status.status, 'ready');
  assert.equal(status.checkpoint, 1);
  assert.equal(status.latestOutboxId, 1);
  assert.equal(status.pending, 0);
  assert.equal(status.indexed, 1);
  assert.equal(status.vectorsReady, 1);

  gate.submit({ kind: 'node.revise', nodeId: 'live-memory', expectedRevision: 1, data: { text: 'capybarariver replaced body', title: 'Memory Live v2', tags: ['m1a'], scope: 'global' } });
  assert.equal(index.searchLexical('quokkameadow').length, 0, 'old revision text must not survive the hook projection');
  assert.equal(hasNode(index.search('quokkameadow').candidates, 'live-memory'), false);
  assert.deepEqual(idsOf(index.searchLexical('capybarariver')), ['live-memory']);
  assert.equal(hasNode(index.search('capybarariver').candidates, 'live-memory'), true);
  cp = checkpointRow(store);
  assert.equal(cp.last_outbox_id, 2);
  assert.equal(index.status().indexed, 1, 'revise must replace the doc, not duplicate it');

  // 2) experience.lesson: create -> visible; transition to retired -> excluded from automatic search.
  gate.submit({ kind: 'node.create', id: 'live-experience', typeId: 'experience.lesson', schemaVersion: 1, data: { text: 'narwhallagoon lesson body', title: 'Experience Live', tags: ['m1a'], conditions: ['ci'] } });
  assert.deepEqual(idsOf(index.searchLexical('narwhallagoon')), ['live-experience']);
  assert.equal(hasNode(index.search('narwhallagoon').candidates, 'live-experience'), true);
  gate.submit({ kind: 'node.transition', nodeId: 'live-experience', expectedRevision: 1, toState: 'retired' });
  assert.equal(hasNode(index.search('narwhallagoon').candidates, 'live-experience'), false, 'retired content disappears from default active search');
  assert.deepEqual(idsOf(index.searchLexical('narwhallagoon', { states: ['active'] })), []);
  assert.deepEqual(idsOf(index.searchLexical('narwhallagoon', { states: ['retired'] })), ['live-experience']);
  assert.equal(hasNode(index.search('narwhallagoon', { states: ['retired'] }).candidates, 'live-experience'), true);
  const doc = store.get('SELECT node_id, state, text FROM engram_index_docs WHERE node_id = ?', 'live-experience');
  assert.equal(doc.state, 'retired');
  assert.match(doc.text, /narwhallagoon/);
  cp = checkpointRow(store);
  assert.equal(cp.last_outbox_id, 4);

  // 3) skill.entry: create reads SKILL.md -> visible; revise to a new revHash file -> old body token gone.
  const revHash1 = 'a'.repeat(64);
  const revHash2 = 'b'.repeat(64);
  writeSkillFile(root, 'live-skill', revHash1, '---\nname: Skill Live\n---\n\n# Body\n\nzebraskillreef skill body first.');
  gate.submit({ kind: 'node.create', id: 'live-skill', typeId: 'skill.entry', schemaVersion: 1, data: { name: 'Skill Live', description: 'm1a skill description', whenToUse: 'when testing m1a', revHash: revHash1, tags: ['m1a'] } });
  assert.deepEqual(idsOf(index.searchLexical('zebraskillreef')), ['live-skill']);
  assert.equal(hasNode(index.search('zebraskillreef').candidates, 'live-skill'), true);
  writeSkillFile(root, 'live-skill', revHash2, '---\nname: Skill Live\n---\n\n# Body\n\nokapiskillcove skill body second.');
  gate.submit({ kind: 'node.revise', nodeId: 'live-skill', expectedRevision: 1, data: { name: 'Skill Live', description: 'm1a skill description', whenToUse: 'when testing m1a', revHash: revHash2, tags: ['m1a'] } });
  assert.equal(index.searchLexical('zebraskillreef').length, 0, 'old skill body must disappear after revision projection');
  assert.deepEqual(idsOf(index.searchLexical('okapiskillcove')), ['live-skill']);
  assert.equal(hasNode(index.search('okapiskillcove').candidates, 'live-skill'), true);
  cp = checkpointRow(store);
  assert.equal(cp.last_outbox_id, 6);
  status = index.status();
  assert.equal(status.status, 'ready');
  assert.equal(status.checkpoint, 6);
  assert.equal(status.latestOutboxId, 6);
  assert.equal(status.pending, 0);
  assert.equal(status.indexed, 3);
  assert.equal(status.vectorsReady, 3);
  assert.equal(status.vectorsPending, 0);
  assert.deepEqual(index.searchLexical('quokkameadow'), []);
  assert.equal(index.searchLexical('capybarariver').length, 1);
});

test('syncPending consumes outbox by id, dedupes a batch to the current final revision and leaves the checkpoint idempotent', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-m1a-batch-');
  const b = await boot(farm, root);
  const { graph, index, store } = b;

  // Bypass write-gate (low-level GAM mutators) to accumulate several outbox rows without hooks.
  graph.createNode({ id: 'batch-node', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'alphabatchtoken first revision', tags: ['m1a'] } });
  graph.reviseNode({ nodeId: 'batch-node', expectedRevision: 1, data: { text: 'betabatchtoken second revision', tags: ['m1a'] } });
  graph.transitionNode({ nodeId: 'batch-node', expectedRevision: 2, toState: 'retired' });
  graph.reviseNode({ nodeId: 'batch-node', expectedRevision: 3, data: { text: 'gammabatchtoken final revision', tags: ['m1a'] } });
  graph.createNode({ id: 'other-node', typeId: 'experience.lesson', schemaVersion: 1, state: 'active', data: { text: 'deltabatchtoken other body', tags: ['m1a'] } });
  graph.addEdge({ fromId: 'batch-node', relation: 'related', toId: 'other-node' });
  graph.createNode({ id: 'not-indexable', typeId: 'custom.type', schemaVersion: 1, state: 'active', data: { text: 'epsilonbatchtoken not indexed' } });

  assert.equal(index.stats().total, 0, 'nothing is indexed before syncPending');
  let status = index.status();
  assert.equal(status.status, 'indexing');
  assert.equal(status.pending, 7);
  assert.equal(status.checkpoint, 0);
  assert.equal(status.latestOutboxId, 7);

  const report = index.syncPending();
  assert.equal(report.status, 'ok');
  assert.equal(report.consumer, CONSUMER);
  assert.equal(report.consumed, 7);
  assert.equal(report.from, 1);
  assert.equal(report.to, 7);
  assert.equal(report.nodes, 3, 'batch-node, other-node, not-indexable are each projected once');
  assert.equal(report.indexed, 2);
  assert.equal(report.removed, 0);
  assert.equal(report.skipped, 1);
  assert.equal(report.ignoredEvents, 1, 'edge.created only advances the checkpoint');
  assert.equal(report.vectors, 2);
  assert.equal(report.vectorsRebuilt, 0);
  assert.equal(report.vectorStatus, 'ready');
  assert.equal(report.checkpoint, 7);
  assert.equal(report.pendingOutbox, 0);
  assert.equal(report.indexed + report.removed + report.skipped, report.nodes);

  const row = checkpointRow(store);
  assert.equal(row.last_outbox_id, 7);
  const finalDoc = store.get('SELECT state, text FROM engram_index_docs WHERE node_id = ?', 'batch-node');
  assert.equal(finalDoc.state, 'retired', 'the final transitioned state is projected');
  assert.match(finalDoc.text, /gammabatchtoken/);
  assert.equal(index.searchLexical('alphabatchtoken').length, 0, 'old revision one must never be resurrected');
  assert.equal(index.searchLexical('betabatchtoken').length, 0, 'old revision two must never be resurrected');
  assert.deepEqual(idsOf(index.searchLexical('gammabatchtoken')), ['batch-node']);
  assert.deepEqual(idsOf(index.searchLexical('deltabatchtoken')), ['other-node']);
  assert.equal(index.searchLexical('epsilonbatchtoken').length, 0, 'non-indexable type is skipped');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs WHERE node_id = ?', 'batch-node').n, 1);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_fts WHERE node_id = ?', 'batch-node').n, 1);
  assert.equal(hasNode(index.search('gammabatchtoken').candidates, 'batch-node'), false, 'retired final state is not an automatic active candidate');
  status = index.status();
  assert.equal(status.status, 'ready');
  assert.equal(status.pending, 0);
  assert.equal(status.checkpoint, 7);
  assert.equal(status.indexed, 2);

  const again = index.syncPending();
  assert.equal(again.status, 'ok');
  assert.equal(again.consumed, 0);
  assert.equal(again.from, null);
  assert.equal(again.to, null);
  assert.equal(again.indexed, 0);
  assert.equal(again.checkpoint, 7);
  assert.equal(again.updatedAt, report.updatedAt, 'an idle sync leaves updated_at untouched');
  assert.equal(checkpointRow(store).last_outbox_id, 7);
  assert.equal(index.stats().total, 2);
});

test('syncPending limit bounds one batch; syncNode projects one node without moving the checkpoint; invalid inputs are controlled', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-m1a-limit-');
  const b = await boot(farm, root);
  const { graph, index } = b;

  graph.createNode({ id: 'limit-one', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'zetalimittoken first node' } });
  graph.createNode({ id: 'limit-two', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'etalimittoken second node' } });

  const first = index.syncPending({ limit: 1 });
  assert.equal(first.status, 'ok');
  assert.equal(first.consumed, 1);
  assert.equal(first.from, 1);
  assert.equal(first.to, 1);
  assert.equal(first.nodes, 1);
  assert.equal(first.indexed, 1);
  assert.equal(first.checkpoint, 1);
  assert.equal(first.pendingOutbox, 1);
  assert.deepEqual(idsOf(index.searchLexical('zetalimittoken')), ['limit-one']);
  assert.equal(index.searchLexical('etalimittoken').length, 0, 'the second node is not projected by a bounded first batch');
  assert.equal(index.status().status, 'indexing');
  assert.equal(index.status().pending, 1);

  const rest = index.syncPending();
  assert.equal(rest.consumed, 1);
  assert.equal(rest.from, 2);
  assert.equal(rest.to, 2);
  assert.equal(rest.checkpoint, 2);
  assert.equal(rest.pendingOutbox, 0);
  assert.deepEqual(idsOf(index.searchLexical('etalimittoken')), ['limit-two']);
  assert.equal(index.status().status, 'ready');

  // syncNode is a single-node reconciliation independent from the outbox cursor.
  graph.createNode({ id: 'solo-node', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'epsilonnodetoken solo body' } });
  assert.equal(index.status().pending, 1);
  assert.equal(index.status().checkpoint, 2);
  const synced = index.syncNode('solo-node');
  assert.equal(synced.status, 'ok');
  assert.equal(synced.nodeId, 'solo-node');
  assert.equal(synced.action, 'indexed');
  assert.equal(synced.indexed, true);
  assert.equal(synced.removed, false);
  assert.equal(synced.vector, true);
  assert.equal(synced.checkpoint, 2, 'syncNode must not advance the outbox checkpoint');
  assert.deepEqual(idsOf(index.searchLexical('epsilonnodetoken')), ['solo-node']);
  assert.equal(index.status().pending, 1, 'the outbox cursor is still behind');
  assert.equal(index.status().status, 'indexing');
  const drain = index.syncPending();
  assert.equal(drain.consumed, 1);
  assert.equal(drain.checkpoint, 3);
  assert.equal(index.stats().total, 3);
  assert.equal(index.status().status, 'ready');
  assert.equal(index.searchLexical('epsilonnodetoken').length, 1, 're-projecting the same final node is idempotent');

  // syncNode of an absent node removes a stale derived doc; an unknown never-indexed node is skipped.
  index.upsert({ nodeId: 'ghost-node', typeId: 'memory.fact', schemaVersion: 1, state: 'active', text: 'ghosttoken stale derived doc' });
  assert.equal(index.searchLexical('ghosttoken').length, 1);
  const removed = index.syncNode('ghost-node');
  assert.equal(removed.action, 'removed');
  assert.equal(removed.indexed, false);
  assert.equal(removed.removed, true);
  assert.equal(index.searchLexical('ghosttoken').length, 0);
  const missing = index.syncNode('never-existed-node');
  assert.equal(missing.action, 'skipped');
  assert.equal(missing.indexed, false);

  assert.throws(() => index.syncNode(''), invalid);
  assert.throws(() => index.syncNode('   '), invalid);
  assert.throws(() => index.syncNode(42), invalid);
  assert.throws(() => index.syncPending(null), invalid);
  assert.throws(() => index.syncPending([]), invalid);
  assert.throws(() => index.syncPending({ bogus: true }), invalid);
  for (const limit of [0, -1, 1.5, '2', NaN, Infinity]) assert.throws(() => index.syncPending({ limit }), invalid, 'limit=' + String(limit));
});

test('restart catch-up resumes from the persisted checkpoint without rebuild; writes made while the index was absent become visible on the next boot', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-m1a-restart-');

  const first = await boot(farm, root);
  first.gate.submit({ kind: 'node.create', id: 'restart-one', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'restarttokenone first body' } });
  first.gate.submit({ kind: 'node.create', id: 'restart-two', typeId: 'experience.lesson', schemaVersion: 1, data: { text: 'restarttokentwo second body' } });
  assert.equal(first.index.status().checkpoint, 2);
  assert.equal(checkpointRow(first.store).last_outbox_id, 2);
  assert.equal(first.index.stats().total, 2);
  await first.kernel.dispose();
  assert.equal(first.kernel.healthSnapshot().every((record) => record.state === 'stopped'), true);

  // Boot 2: index-engine absent (hook absent too); domain writes still work and append outbox rows.
  const second = await boot(farm, root, { withIndex: false });
  assert.equal(second.gate.constructor.name, 'WriteGate');
  second.gate.submit({ kind: 'node.create', id: 'restart-three', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'restarttokenthree third body' } });
  const revHash = 'c'.repeat(64);
  writeSkillFile(root, 'restart-four', revHash, '---\nname: Restart Skill\n---\n\n# Body\n\nrestarttokenfour skill body.');
  second.gate.submit({ kind: 'node.create', id: 'restart-four', typeId: 'skill.entry', schemaVersion: 1, data: { name: 'Restart Skill', description: 'restart skill', whenToUse: 'on restart', revHash } });
  assert.equal(second.store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, 2, 'index docs remain from the first process while index-engine is absent');
  assert.equal(second.store.get('SELECT MAX(id) AS m FROM gam_outbox').m, 4);
  assert.equal(second.store.get('SELECT COUNT(*) AS n FROM gam_outbox WHERE id > 2').n, 2);
  await second.kernel.dispose();

  // Boot 3: index-engine startup catch-up consumes only the persisted-checkpoint tail.
  const third = await boot(farm, root);
  assert.equal(third.index.status().status, 'ready');
  assert.equal(third.index.status().checkpoint, 4);
  assert.equal(third.index.status().latestOutboxId, 4);
  assert.equal(third.index.status().pending, 0);
  assert.equal(third.index.status().indexed, 4);
  assert.equal(checkpointRow(third.store).last_outbox_id, 4);
  for (const [token, nodeId] of [['restarttokenone', 'restart-one'], ['restarttokentwo', 'restart-two'], ['restarttokenthree', 'restart-three'], ['restarttokenfour', 'restart-four']]) {
    assert.equal(hasNode(third.index.searchLexical(token), nodeId), true, token + ' should be visible after restart catch-up');
  }
  const noop = third.index.syncPending();
  assert.equal(noop.consumed, 0);
  assert.equal(noop.checkpoint, 4);
  await third.kernel.dispose();
});

test('projection failure rolls back index docs and checkpoint atomically, then retries from the same outbox rows', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-m1a-fault-');
  const b = await boot(farm, root);
  const { graph, index, store } = b;

  graph.createNode({ id: 'good-node', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'projectiongoodtoken good body', tags: ['m1a'] } });
  graph.createNode({ id: 'bad-node', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'badnodetoken bad body', tags: [1] } });
  assert.equal(index.status().pending, 2);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, 0);

  assert.throws(() => index.syncPending(), invalid);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, 0, 'no partial good doc may survive the failed batch');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_fts').n, 0);
  assert.equal(checkpointRow(store), undefined, 'the checkpoint must not move on a failed batch');
  assert.equal(index.status().pending, 2);
  assert.equal(index.status().checkpoint, 0);
  assert.equal(graph.listOutbox().length, 2);

  // Fix the malformed GAM node through the low-level graph; the next run reprojects both rows.
  graph.reviseNode({ nodeId: 'bad-node', expectedRevision: 1, data: { text: 'fixednodetoken repaired body', tags: ['ok'] } });
  const retried = index.syncPending();
  assert.equal(retried.status, 'ok');
  assert.equal(retried.consumed, 3);
  assert.equal(retried.nodes, 2);
  assert.equal(retried.indexed, 2);
  assert.equal(retried.checkpoint, 3);
  assert.equal(retried.pendingOutbox, 0);
  assert.deepEqual(idsOf(index.searchLexical('projectiongoodtoken')), ['good-node']);
  assert.deepEqual(idsOf(index.searchLexical('fixednodetoken')), ['bad-node']);
  assert.equal(index.searchLexical('badnodetoken').length, 0);
  assert.equal(index.stats().total, 2);
  assert.equal(checkpointRow(store).last_outbox_id, 3);
});

test('a throwing write-gate hook (including an index projection failure) rolls back the domain write, outbox, command row, index docs and checkpoint together', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-m1a-hook-rollback-');
  const b = await boot(farm, root);
  const { gate, graph, index, store } = b;

  gate.submit({ kind: 'node.create', id: 'rollback-base', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'rollbase token body' } });
  const before = {
    nodes: graph.listNodes({}).length,
    outbox: graph.listOutbox().length,
    docs: store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n,
    checkpoint: checkpointRow(store).last_outbox_id,
  };

  // 1) A later hook throws after the index hook has already projected inside the transaction.
  const sentinel = new Error('hook exploded after index projection');
  const unregister = gate.registerMutationHook(() => { throw sentinel; });
  let thrown;
  try {
    gate.submit({ kind: 'node.create', id: 'rollback-extra', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'rollbacktoken extra body' }, commandId: 'rollback-cmd' });
  } catch (error) { thrown = error; }
  assert.equal(thrown, sentinel);
  assert.equal(graph.getNode('rollback-extra'), undefined);
  assert.equal(graph.listNodes({}).length, before.nodes);
  assert.equal(graph.listOutbox().length, before.outbox);
  assert.equal(gate.getCommand('rollback-cmd'), undefined, 'the command log row rolls back too');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, before.docs);
  assert.equal(index.searchLexical('rollbacktoken').length, 0);
  assert.equal(checkpointRow(store).last_outbox_id, before.checkpoint, 'the checkpoint rolls back with the savepoint');
  assert.equal(index.status().pending, 0);
  unregister();

  // Retrying the same command after removing the bad hook succeeds and projects normally.
  const retried = gate.submit({ kind: 'node.create', id: 'rollback-extra', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'rollbacktoken extra body' }, commandId: 'rollback-cmd' });
  assert.equal(retried.id, 'rollback-extra');
  assert.deepEqual(idsOf(index.searchLexical('rollbacktoken')), ['rollback-extra']);
  assert.equal(checkpointRow(store).last_outbox_id, before.checkpoint + 1);

  // 2) The index hook itself fails because the gate-validated data cannot become an index doc
  //    (tags: [1]). No hook rethrow is needed: the projector error aborts the domain write too.
  const mid = { outbox: graph.listOutbox().length, docs: store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, checkpoint: checkpointRow(store).last_outbox_id };
  let indexFailure;
  try {
    gate.submit({ kind: 'node.create', id: 'gate-bad-index', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'gatebadindex token body', tags: [1] }, commandId: 'gate-bad-cmd' });
  } catch (error) { indexFailure = error; }
  assert.ok(indexFailure instanceof IndexEngineError);
  assert.equal(indexFailure.code, 'INDEX_INVALID');
  assert.equal(graph.getNode('gate-bad-index'), undefined);
  assert.equal(graph.listOutbox().length, mid.outbox);
  assert.equal(gate.getCommand('gate-bad-cmd'), undefined);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, mid.docs);
  assert.equal(checkpointRow(store).last_outbox_id, mid.checkpoint);
  assert.equal(index.searchLexical('gatebadindex').length, 0);
  assert.equal(index.status().pending, 0);
});

test('embedding outage degrades projection without lexical fallback; recovery backfills vectors automatically', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-m1a-vector-');
  const provider = {
    id: 'm1a-probe-embedder', dimension: 8, available: true,
    embed() { return [1, 0, 0, 0, 0, 0, 0, 0]; },
  };
  const b = await boot(farm, root, { provider });
  const { gate, index, store, switches } = b;

  provider.available = false;
  const node = gate.submit({ kind: 'node.create', id: 'vector-node', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'vectorrecoverytoken memory body', title: 'Vector Recovery', tags: ['m1a'] } });
  assert.equal(node.id, 'vector-node');

  // Lexical projection advanced and wrote the doc, but vectors are explicitly degraded.
  assert.deepEqual(idsOf(index.searchLexical('vectorrecoverytoken')), ['vector-node']);
  const degraded = index.status();
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.state, 'degraded');
  assert.equal(degraded.enabled, true);
  assert.equal(degraded.pending, 0);
  assert.equal(degraded.checkpoint, 1);
  assert.equal(degraded.indexed, 1);
  assert.equal(degraded.vectorsReady, 0);
  assert.equal(degraded.vectorsPending, 1);
  assert.equal(degraded.vectorStatus, 'degraded');
  assert.match(degraded.vectorCode, /EMBEDDING/);
  assert.equal(degraded.embedding.available, false);
  const row = store.get('SELECT vector, model_id, dimension FROM engram_index_docs WHERE node_id = ?', 'vector-node');
  assert.equal(row.vector, null);
  assert.equal(row.model_id, null);
  assert.equal(row.dimension, null);

  // Automatic hybrid/semantic search pauses; it must not fall back to lexical guessing.
  const paused = index.search('vectorrecoverytoken');
  assert.equal(paused.status, 'paused');
  assert.deepEqual(paused.candidates, []);
  assert.equal(paused.code, 'EMBEDDING_UNAVAILABLE');
  assert.equal(index.searchSemantic('vectorrecoverytoken').status, 'paused');
  assert.ok(index.searchLexical('vectorrecoverytoken').length >= 1, 'explicit lexical remains available');

  // Provider recovers: an idle syncPending (no new outbox rows) backfills pending vectors.
  provider.available = true;
  const filled = index.syncPending();
  assert.equal(filled.status, 'ok');
  assert.equal(filled.consumed, 0);
  assert.equal(filled.checkpoint, 1);
  assert.equal(filled.vectorsRebuilt, 1);
  assert.equal(filled.vectorsPending, 0);
  assert.equal(filled.vectorStatus, 'ready');
  const filledRow = store.get('SELECT vector, model_id, dimension FROM engram_index_docs WHERE node_id = ?', 'vector-node');
  assert.notEqual(filledRow.vector, null);
  assert.equal(filledRow.model_id, 'm1a-probe-embedder');
  assert.equal(filledRow.dimension, 8);
  const ready = index.status();
  assert.equal(ready.status, 'ready');
  assert.equal(ready.vectorsReady, 1);
  assert.equal(ready.vectorsPending, 0);
  assert.equal(ready.vectorStatus, 'ready');
  const semantic = index.searchSemantic('vectorrecoverytoken');
  assert.equal(semantic.status, 'ok');
  assert.equal(hasNode(semantic.candidates, 'vector-node'), true);
  const hybrid = index.search('vectorrecoverytoken');
  assert.equal(hybrid.status, 'ok');
  assert.equal(hasNode(hybrid.candidates, 'vector-node'), true);

  // Switching retrieval.embedding off again is also explicit degraded, not silent success.
  switches.setEnabled('retrieval.embedding', false);
  const disabledEmbedding = index.status();
  assert.equal(disabledEmbedding.status, 'degraded');
  assert.equal(disabledEmbedding.vectorStatus, 'degraded');
  assert.equal(disabledEmbedding.vectorCode, 'EMBEDDING_DISABLED');
  assert.equal(index.search('vectorrecoverytoken').status, 'paused');
  switches.setEnabled('retrieval.embedding', true);
  assert.equal(index.status().status, 'ready');
  assert.equal(index.syncPending().vectorStatus, 'ready');
});

test('rebuildAndVerify rebuilds from GAM, resets the checkpoint, verifies the derived state, and reports explicit degraded outcomes', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-m1a-verify-');
  const provider = {
    id: 'm1a-verify-embedder', dimension: 8, available: true,
    embed() { return [0, 1, 0, 0, 0, 0, 0, 0]; },
  };
  const b = await boot(farm, root, { provider });
  const { gate, graph, index, store } = b;

  gate.submit({ kind: 'node.create', id: 'verify-good', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'verifygoodtoken memory body', title: 'Verify Good', tags: ['m1a'] } });
  assert.equal(index.status().checkpoint, 1);

  // Extra derived doc not present in GAM; rebuild must remove it.
  index.upsert({ nodeId: 'verify-ghost', typeId: 'memory.fact', schemaVersion: 1, state: 'active', text: 'ghostverifytoken extra derived doc' });
  assert.equal(index.searchLexical('ghostverifytoken').length, 1);

  // Vector outage: structural rebuild verifies, but status is explicitly degraded.
  provider.available = false;
  const degraded = index.rebuildAndVerify();
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.state, 'degraded');
  assert.equal(degraded.verified, true);
  assert.equal(degraded.indexed, 1);
  assert.equal(degraded.vectors, 0);
  assert.equal(degraded.vectorsPending, 1);
  assert.equal(degraded.vectorStatus, 'degraded');
  assert.match(degraded.vectorCode, /EMBEDDING/);
  assert.deepEqual(degraded.mismatches, []);
  assert.equal(degraded.checkpoint, 1);
  assert.equal(index.searchLexical('ghostverifytoken').length, 0);
  assert.deepEqual(idsOf(index.searchLexical('verifygoodtoken')), ['verify-good']);
  assert.equal(index.search('verifygoodtoken').status, 'paused');

  // Recovery: a second rebuildAndVerify fills vectors and reports ok/verified.
  provider.available = true;
  const recovered = index.rebuildAndVerify();
  assert.equal(recovered.status, 'ok');
  assert.equal(recovered.state, 'ok');
  assert.equal(recovered.verified, true);
  assert.equal(recovered.indexed, 1);
  assert.equal(recovered.vectors, 1);
  assert.equal(recovered.vectorsPending, 0);
  assert.equal(recovered.vectorStatus, 'ready');
  assert.deepEqual(recovered.mismatches, []);
  assert.equal(recovered.checkpoint, 1);
  assert.equal(index.status().status, 'ready');
  assert.equal(hasNode(index.search('verifygoodtoken').candidates, 'verify-good'), true);

  // A malformed GAM node makes rebuildAndVerify roll back and report degraded explicitly;
  // previous derived docs and the checkpoint remain intact, and the outbox row is still pending.
  graph.createNode({ id: 'verify-bad', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'verifybadtoken body', tags: [1] } });
  assert.equal(index.status().pending, 1);
  const failed = index.rebuildAndVerify();
  assert.equal(failed.status, 'degraded');
  assert.equal(failed.verified, false);
  assert.equal(failed.error.code, 'INDEX_INVALID');
  assert.equal(failed.error.name, 'IndexEngineError');
  assert.deepEqual(failed.mismatches, []);
  assert.equal(failed.checkpoint, 1, 'checkpoint does not move when rebuild verification aborts');
  assert.equal(index.searchLexical('verifygoodtoken').length, 1, 'old derived docs survive the rolled-back rebuild');
  assert.equal(index.status().pending, 1);

  // Repairing the node lets the next rebuildAndVerify succeed over both nodes.
  graph.reviseNode({ nodeId: 'verify-bad', expectedRevision: 1, data: { text: 'verifyfixedtoken repaired body', tags: ['ok'] } });
  const repaired = index.rebuildAndVerify();
  assert.equal(repaired.status, 'ok');
  assert.equal(repaired.verified, true);
  assert.equal(repaired.indexed, 2);
  assert.equal(repaired.vectors, 2);
  assert.equal(repaired.vectorsPending, 0);
  assert.deepEqual(repaired.mismatches, []);
  assert.equal(repaired.checkpoint, 3);
  assert.equal(checkpointRow(store).last_outbox_id, 3);
  assert.equal(index.status().pending, 0);
  assert.equal(index.status().status, 'ready');
  assert.deepEqual(idsOf(index.searchLexical('verifyfixedtoken')), ['verify-bad']);
  assert.deepEqual(idsOf(index.searchLexical('verifygoodtoken')), ['verify-good']);
});

test('disabled retrieval.index returns paused (never throws) from the new projector API, so hooked domain writes still commit and catch up after re-enable', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-m1a-paused-');
  const b = await boot(farm, root);
  const { gate, graph, index, store, switches } = b;

  switches.setEnabled('retrieval.index', false);
  const status = index.status();
  assert.equal(status.status, 'paused');
  assert.equal(status.state, 'paused');
  assert.equal(status.enabled, false);
  assert.equal(status.checkpoint, 0);
  assert.equal(status.pending, 0);

  const node = gate.submit({ kind: 'node.create', id: 'paused-node', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'pausedindextoken body' } });
  assert.equal(node.id, 'paused-node');
  assert.equal(graph.getNode('paused-node').state, 'active', 'the domain write commits even when the index hook is paused');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, 0);
  assert.equal(graph.listOutbox().length, 1);
  assert.equal(index.status().pending, 1);
  assert.equal(index.status().status, 'paused');

  const pausedSync = index.syncPending();
  assert.equal(pausedSync.status, 'paused');
  assert.equal(pausedSync.code, 'INDEX_FEATURE_DISABLED');
  assert.equal(pausedSync.consumed, 0);
  assert.equal(pausedSync.checkpoint, 0);
  assert.equal(pausedSync.pendingOutbox, 1);
  assert.equal(checkpointRow(store), undefined, 'a paused sync must not advance the checkpoint');
  const pausedNode = index.syncNode('paused-node');
  assert.equal(pausedNode.status, 'paused');
  assert.equal(pausedNode.code, 'INDEX_FEATURE_DISABLED');
  assert.equal(pausedNode.action, 'skipped');
  const pausedRebuild = index.rebuildAndVerify();
  assert.equal(pausedRebuild.status, 'paused');
  assert.equal(pausedRebuild.code, 'INDEX_FEATURE_DISABLED');
  assert.equal(pausedRebuild.verified, false);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, 0);

  switches.setEnabled('retrieval.index', true);
  const resumed = index.syncPending();
  assert.equal(resumed.status, 'ok');
  assert.equal(resumed.consumed, 1);
  assert.equal(resumed.indexed, 1);
  assert.equal(resumed.checkpoint, 1);
  assert.equal(resumed.pendingOutbox, 0);
  assert.deepEqual(idsOf(index.searchLexical('pausedindextoken')), ['paused-node']);
  assert.equal(index.status().status, 'ready');
});

test('write-gate is an optional hook host: index mounts first, attaches when writeGate arrives late, detaches on disposal and reattaches after remount', async (t) => {
  const farm = createFarm(t);
  const root = farm.root('engram-m1a-late-hook-');
  const b = await boot(farm, root, { writeGateOrder: 'after' });
  const { kernel, index, graph } = b;

  // At boot index-engine was active before write-gate arrived; optional service is now available.
  const indexRecord = kernel.healthSnapshot().find((record) => record.name === 'index-engine');
  assert.equal(indexRecord.state, 'active');
  assert.equal(indexRecord.optionalDependencies.writeGate, 'available');
  let gate = b.gate;
  gate.submit({ kind: 'node.create', id: 'late-one', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'latehookattachedtoken first body' } });
  assert.deepEqual(idsOf(index.searchLexical('latehookattachedtoken')), ['late-one'], 'hook auto-attached once writeGate became available');
  assert.equal(index.status().checkpoint, 1);

  // Remove write-gate: the hook is detached; a low-level domain write still lands in GAM/outbox,
  // but the index is explicitly behind (pending) instead of falsely succeeding.
  await b.writeGateHandle.dispose();
  const afterDispose = kernel.healthSnapshot().find((record) => record.name === 'index-engine');
  assert.equal(afterDispose.state, 'active', 'index-engine remains active without write-gate');
  assert.equal(afterDispose.optionalDependencies.writeGate, 'unavailable');
  graph.createNode({ id: 'late-direct', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'latedirecttoken direct body' } });
  assert.equal(index.searchLexical('latedirecttoken').length, 0);
  assert.equal(index.status().pending, 1);
  assert.equal(index.status().status, 'indexing');

  // Remount write-gate: the new instance gets the hook; its next mutation consumes the tail.
  const remountHandle = kernel.plugin(writeGatePlugin);
  await remountHandle.whenReady();
  gate = kernel.ctx.get('writeGate');
  const afterRemount = kernel.healthSnapshot().find((record) => record.name === 'index-engine');
  assert.equal(afterRemount.optionalDependencies.writeGate, 'available');
  gate.submit({ kind: 'node.create', id: 'late-two', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'latehookreattachedtoken second body' } });
  assert.deepEqual(idsOf(index.searchLexical('latedirecttoken')), ['late-direct'], 'the first mutation after reattach catches up the pending tail');
  assert.deepEqual(idsOf(index.searchLexical('latehookreattachedtoken')), ['late-two']);
  assert.equal(index.status().pending, 0);
  assert.equal(index.status().checkpoint, 3);
  assert.equal(index.status().status, 'ready');
});
