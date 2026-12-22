import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore } from '../../sqlite-store/src/index.js';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { GamGraph, GamGraphError, GAM_CORE_MIGRATION, gamGraphPlugin, GAM_GRAPH_SERVICE } from '../src/index.js';
import { GAM_GRAPH_METHODS } from 'engram-contracts';

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k2-graph-'));
  const store = new SqliteStore({ dataRoot: root });
  t.after(() => {
    try { store.close(); } catch { /* already closed in a test */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  const graph = new GamGraph(store);
  graph.ensureSchema();
  return { root, store, graph };
}

const DATA = { title: 'Hello', body: 'world', tags: ['a'] };
const CREATE = { typeId: 'test.note', schemaVersion: 1, state: 'candidate', data: DATA, actor: 'tester', reason: 'first' };

function graphError(code) { return (error) => error instanceof GamGraphError && error.code === code; }

test('ensureSchema applies one frozen migration, is idempotent and exposes the frozen port methods', (t) => {
  const { store, graph } = setup(t);
  assert.equal(GAM_CORE_MIGRATION.version, 1);
  assert.equal(GAM_CORE_MIGRATION.name, 'gam-core-v0');
  assert.ok(Object.isFrozen(GAM_CORE_MIGRATION));
  assert.deepEqual(graph.ensureSchema(), { applied: [], skipped: [1] });
  for (const table of ['gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_outbox']) {
    assert.ok(store.get("SELECT name FROM sqlite_master WHERE type='table' AND name=?", table).name);
  }
  for (const method of GAM_GRAPH_METHODS) assert.equal(typeof graph[method], 'function', 'GamGraph.' + method);
});

test('createNode writes head, revision 1 and one outbox event atomically; reads are detached copies', (t) => {
  const { graph } = setup(t);
  const node = graph.createNode(CREATE);
  assert.match(node.id, /^[0-9a-f-]{36}$/);
  assert.equal(node.typeId, 'test.note');
  assert.equal(node.schemaVersion, 1);
  assert.equal(node.revision, 1);
  assert.equal(node.state, 'candidate');
  assert.deepEqual(node.data, DATA);
  assert.equal(node.actor, 'tester');
  assert.equal(node.reason, 'first');
  assert.equal(typeof node.createdAt, 'string');
  assert.equal(node.updatedAt, node.createdAt);
  assert.deepEqual(graph.getNode(node.id), node);
  node.data.title = 'mutated by caller';
  assert.equal(graph.getNode(node.id).data.title, 'Hello');
  const revisions = graph.listRevisions(node.id);
  assert.equal(revisions.length, 1);
  assert.deepEqual(revisions[0].data, DATA);
  assert.equal(revisions[0].revision, 1);
  const events = graph.listOutbox();
  assert.equal(events.length, 1);
  assert.equal(events[0].eventType, 'node.created');
  assert.equal(events[0].subjectId, node.id);
  assert.equal(events[0].revision, 1);
  assert.deepEqual(events[0].payload, { typeId: 'test.note', schemaVersion: 1, state: 'candidate' });
});

test('listNodes applies type/state filters and slice options; unknown ids return undefined', (t) => {
  const { graph } = setup(t);
  const a = graph.createNode({ ...CREATE, data: { title: 'a', body: '1' } });
  const b = graph.createNode({ ...CREATE, state: 'active', data: { title: 'b', body: '2' } });
  const c = graph.createNode({ ...CREATE, typeId: 'test.other', data: { title: 'c', body: '3' } });
  assert.deepEqual(graph.listNodes().map((n) => n.id).sort(), [a.id, b.id, c.id].sort());
  assert.deepEqual(graph.listNodes({ typeId: 'test.note' }).map((n) => n.id).sort(), [a.id, b.id].sort());
  assert.deepEqual(graph.listNodes({ state: 'active' }).map((n) => n.id), [b.id]);
  assert.equal(graph.listNodes({ typeId: 'test.note', limit: 1 }).length, 1);
  assert.equal(graph.listNodes({ typeId: 'test.note', limit: 1, offset: 1 }).length, 1);
  assert.equal(graph.listNodes({ limit: 1, offset: 0 }).length, 1);
  assert.equal(graph.getNode('missing-id'), undefined);
  assert.deepEqual(graph.listRevisions('missing-id'), []);
});

test('revise and transition only add revisions; old data/state remain immutable and outbox records changes', (t) => {
  const { graph } = setup(t);
  const node = graph.createNode(CREATE);
  const revised = graph.reviseNode({ nodeId: node.id, expectedRevision: 1, data: { title: 'Changed', body: 'new' }, actor: 'editor', reason: 'fix' });
  assert.equal(revised.revision, 2);
  assert.equal(revised.state, 'candidate');
  assert.deepEqual(revised.data, { title: 'Changed', body: 'new' });
  assert.equal(revised.reason, 'fix');
  const transitioned = graph.transitionNode({ nodeId: node.id, expectedRevision: 2, toState: 'active', actor: 'reviewer' });
  assert.equal(transitioned.revision, 3);
  assert.equal(transitioned.state, 'active');
  assert.deepEqual(transitioned.data, revised.data);
  const revisions = graph.listRevisions(node.id);
  assert.deepEqual(revisions.map((r) => r.revision), [1, 2, 3]);
  assert.deepEqual(revisions.map((r) => r.state), ['candidate', 'candidate', 'active']);
  assert.deepEqual(revisions[0].data, DATA);
  assert.deepEqual(revisions[1].data, revised.data);
  assert.ok(Object.isFrozen(revisions[0]) === false);
  const events = graph.listOutbox();
  assert.deepEqual(events.map((e) => e.eventType), ['node.created', 'node.revised', 'node.transitioned']);
  assert.deepEqual(events[2].payload, { fromState: 'candidate', toState: 'active', typeId: 'test.note', schemaVersion: 1 });
});

test('revise/transition reject missing nodes and stale revisions without writing', (t) => {
  const { store, graph } = setup(t);
  const node = graph.createNode(CREATE);
  assert.throws(() => graph.reviseNode({ nodeId: 'missing', expectedRevision: 1, data: DATA }), graphError('GAM_NODE_NOT_FOUND'));
  assert.throws(() => graph.reviseNode({ nodeId: node.id, expectedRevision: 2, data: DATA }), graphError('GAM_REVISION_CONFLICT'));
  assert.throws(() => graph.transitionNode({ nodeId: node.id, expectedRevision: 2, toState: 'active' }), graphError('GAM_REVISION_CONFLICT'));
  assert.equal(graph.getNode(node.id).revision, 1);
  assert.equal(graph.listOutbox().length, 1);
  assert.equal(store.get('SELECT count(*) AS n FROM gam_node_revisions').n, 1);
  assert.throws(() => graph.createNode({ ...CREATE, id: node.id }), graphError('GAM_NODE_EXISTS'));
});

test('edges deduplicate by (from, relation, to), filter, require both nodes, and do not emit duplicate outbox', (t) => {
  const { graph, store } = setup(t);
  const a = graph.createNode({ ...CREATE, data: { title: 'a', body: '1' } });
  const b = graph.createNode({ ...CREATE, data: { title: 'b', body: '2' } });
  const first = graph.addEdge({ fromId: a.id, relation: 'supports', toId: b.id, actor: 'writer' });
  const again = graph.addEdge({ fromId: a.id, relation: 'supports', toId: b.id });
  assert.deepEqual(again, first);
  assert.equal(graph.listEdges().length, 1);
  assert.equal(graph.listEdges({ fromId: a.id, relation: 'supports' }).length, 1);
  assert.equal(graph.listEdges({ toId: a.id }).length, 0);
  assert.equal(graph.listOutbox().filter((e) => e.eventType === 'edge.created').length, 1);
  assert.throws(() => graph.addEdge({ fromId: a.id, relation: 'x', toId: 'missing' }), graphError('GAM_NODE_NOT_FOUND'));
  assert.equal(graph.listEdges().length, 1);
  assert.throws(() => graph.addEdge({ fromId: a.id, relation: 'x', toId: b.id, id: first.id }), graphError('GAM_EDGE_EXISTS'));
  assert.equal(store.get('SELECT count(*) AS n FROM gam_edges').n, 1);
});

test('listOutbox supports afterId, limit and pendingOnly when a consumer marks processed_at', (t) => {
  const { store, graph } = setup(t);
  const a = graph.createNode(CREATE);
  graph.reviseNode({ nodeId: a.id, expectedRevision: 1, data: { title: 'v2', body: 'x' } });
  graph.createNode(CREATE);
  const all = graph.listOutbox();
  assert.equal(all.length, 3);
  assert.deepEqual(graph.listOutbox({ afterId: all[0].id }).map((e) => e.id), all.slice(1).map((e) => e.id));
  assert.equal(graph.listOutbox({ limit: 1 }).length, 1);
  store.run('UPDATE gam_outbox SET processed_at = ? WHERE id = ?', 'done', all[0].id);
  assert.deepEqual(graph.listOutbox({ pendingOnly: true }).map((e) => e.id), all.slice(1).map((e) => e.id));
  assert.equal(graph.listOutbox({ pendingOnly: true, afterId: all[0].id, limit: 1 }).length, 1);
});

test('nodes, revisions, edges, outbox and migrations survive close and reopen', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k2-graph-reopen-'));
  let store = new SqliteStore({ dataRoot: root });
  t.after(() => {
    try { store.close(); } catch { /* already closed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  let graph = new GamGraph(store);
  graph.ensureSchema();
  const a = graph.createNode(CREATE);
  const b = graph.createNode({ ...CREATE, data: { title: 'b', body: '2' } });
  const edge = graph.addEdge({ fromId: a.id, relation: 'links', toId: b.id });
  const revised = graph.reviseNode({ nodeId: a.id, expectedRevision: 1, data: { title: 'durable', body: 'x' } });
  store.close();
  store = new SqliteStore({ dataRoot: root });
  graph = new GamGraph(store);
  assert.deepEqual(graph.ensureSchema(), { applied: [], skipped: [1] });
  assert.deepEqual(graph.getNode(a.id), revised);
  assert.equal(graph.listRevisions(a.id).length, 2);
  assert.deepEqual(graph.listEdges()[0], edge);
  assert.equal(graph.listOutbox().length, 4);
});

test('gamGraphPlugin uses the sqliteStore plugin and exposes the graph service through kernel DI', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k2-graph-plugin-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch { /* already disposed */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  const sqlite = kernel.plugin(sqliteStorePlugin, { dataRoot: root });
  await sqlite.whenReady();
  const handle = kernel.plugin(gamGraphPlugin);
  await handle.whenReady();
  const graph = kernel.ctx.get(GAM_GRAPH_SERVICE);
  assert.ok(graph instanceof GamGraph);
  let injected;
  const consumer = kernel.plugin({ name: 'graph-consumer', inject: [GAM_GRAPH_SERVICE], apply(ctx) { injected = ctx[GAM_GRAPH_SERVICE]; } });
  await consumer.whenReady();
  assert.equal(injected, graph);
  const node = graph.createNode(CREATE);
  assert.deepEqual(graph.getNode(node.id).data, DATA);
  assert.ok(kernel.health.snapshot().some((entry) => entry.id.includes('gam-graph')));
});
