import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore, sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { SchemaRegistry, SchemaRegistryError, schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { GamGraph, gamGraphPlugin } from '../../gam-graph/src/index.js';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { WriteGate, WriteGateError, WRITE_GATE_MIGRATION, writeGatePlugin, WRITE_GATE_SERVICE } from '../src/index.js';
import { WRITE_GATE_CONTRACT, WRITE_GATE_METHODS } from 'engram-contracts';

const NOTE = {
  typeId: 'test.note', schemaVersion: 1, owner: 'tests',
  schema: {
    type: 'object', required: ['title'], additionalProperties: false,
    properties: { title: { type: 'string', minLength: 1 }, body: { type: 'string' }, weight: { type: 'number', minimum: 0, maximum: 1 } },
  },
  states: ['candidate', 'active', 'retired'],
  initialState: 'candidate',
  transitions: { candidate: ['active'], active: ['retired'] },
};
const CREATE = { kind: 'node.create', typeId: 'test.note', schemaVersion: 1, data: { title: 'Hello' }, actor: 'tester', reason: 'first' };

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k2-gate-'));
  const store = new SqliteStore({ dataRoot: root });
  const schemas = new SchemaRegistry();
  schemas.register(NOTE);
  const graph = new GamGraph(store);
  graph.ensureSchema();
  store.migrate([WRITE_GATE_MIGRATION]);
  const gate = new WriteGate({ store, schemas, graph });
  t.after(() => {
    try { store.close(); } catch { /* already closed by the test */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return { root, store, schemas, graph, gate };
}

function gateError(code) { return (error) => error instanceof WriteGateError && error.code === code; }
function count(store, table) { return store.get(`SELECT count(*) AS n FROM ${table}`).n; }
function createNote(gate, extra = {}) { return gate.submit({ ...CREATE, ...extra }); }

test('write gate migration v2 is frozen and the 1.1.0 contract lists all four prototype methods', (t) => {
  const { store, gate } = setup(t);
  assert.deepEqual(WRITE_GATE_MIGRATION, { ...WRITE_GATE_MIGRATION });
  assert.equal(WRITE_GATE_MIGRATION.version, 2);
  assert.equal(WRITE_GATE_MIGRATION.name, 'write-gate-v0');
  assert.ok(Object.isFrozen(WRITE_GATE_MIGRATION));
  assert.deepEqual(store.all('SELECT version, name FROM schema_migrations ORDER BY version'), [
    { version: 1, name: 'gam-core-v0' }, { version: 2, name: 'write-gate-v0' },
  ]);
  assert.deepEqual(WRITE_GATE_CONTRACT, { id: 'engram.write.gate', version: '1.1.0' });
  assert.deepEqual([...WRITE_GATE_METHODS], ['submit', 'getCommand', 'listCommands', 'registerMutationHook']);
  assert.deepEqual(Object.getOwnPropertyNames(WriteGate.prototype).sort(), ['constructor', ...WRITE_GATE_METHODS].sort());
  for (const method of WRITE_GATE_METHODS) {
    assert.equal(typeof WriteGate.prototype[method], 'function', 'WriteGate.prototype.' + method);
    assert.equal(Object.hasOwn(gate, method), false, 'WriteGate.' + method + ' must not be an instance own property');
    assert.equal(typeof gate[method], 'function', 'WriteGate.' + method);
  }
});

test('node.create validates, stores a candidate revision and outbox in one call', (t) => {
  const { store, graph, gate } = setup(t);
  const node = createNote(gate);
  assert.equal(node.typeId, 'test.note');
  assert.equal(node.schemaVersion, 1);
  assert.equal(node.state, 'candidate');
  assert.equal(node.revision, 1);
  assert.deepEqual(node.data, CREATE.data);
  assert.equal(node.actor, 'tester');
  assert.equal(node.reason, 'first');
  assert.deepEqual(graph.getNode(node.id), node);
  assert.equal(count(store, 'gam_nodes'), 1);
  assert.equal(count(store, 'gam_node_revisions'), 1);
  assert.equal(count(store, 'gam_outbox'), 1);
  assert.equal(count(store, 'write_commands'), 0);
  assert.equal(gate.getCommand('none'), undefined);
  assert.deepEqual(gate.listCommands(), []);
  node.data.title = 'caller mutation';
  assert.equal(graph.getNode(node.id).data.title, 'Hello');
});

test('node.create rejects invalid data/initial state/schema/type without writing a node or outbox', (t) => {
  const { store, gate } = setup(t);
  assert.throws(() => gate.submit({ ...CREATE, data: { body: 'missing title' } }), (error) => {
    assert.ok(error instanceof WriteGateError);
    assert.equal(error.code, 'WRITE_VALIDATION_FAILED');
    assert.ok(error.details.issues.some((issue) => issue.includes('title')));
    return true;
  });
  assert.throws(() => gate.submit({ ...CREATE, data: { title: 'x', extra: true } }), gateError('WRITE_VALIDATION_FAILED'));
  assert.throws(() => gate.submit({ ...CREATE, state: 'active' }), gateError('WRITE_STATE_INVALID'));
  assert.throws(() => gate.submit({ ...CREATE, state: 'nope' }), gateError('WRITE_STATE_INVALID'));
  assert.throws(() => gate.submit({ ...CREATE, schemaVersion: 2 }), (e) => e instanceof SchemaRegistryError && e.code === 'SCHEMA_NOT_FOUND');
  assert.throws(() => gate.submit({ ...CREATE, typeId: 'missing.type' }), (e) => e instanceof SchemaRegistryError && e.code === 'SCHEMA_NOT_FOUND');
  assert.throws(() => gate.submit({ ...CREATE, data: { title: 5 } }), gateError('WRITE_VALIDATION_FAILED'));
  for (const table of ['gam_nodes', 'gam_node_revisions', 'gam_outbox', 'write_commands']) assert.equal(count(store, table), 0, table);
});

test('node.revise and node.transition enforce expectedRevision, schema and allowed transitions', (t) => {
  const { store, graph, gate } = setup(t);
  const node = createNote(gate);
  const revised = gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 1, data: { title: 'Changed', weight: 0.5 }, actor: 'editor', reason: 'typo' });
  assert.equal(revised.revision, 2);
  assert.equal(revised.state, 'candidate');
  assert.deepEqual(revised.data, { title: 'Changed', weight: 0.5 });
  assert.equal(revised.reason, 'typo');
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 1, data: { title: 'stale' } }), gateError('WRITE_REVISION_CONFLICT'));
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 2, data: {} }), gateError('WRITE_VALIDATION_FAILED'));
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: 'missing', expectedRevision: 1, data: { title: 'x' } }), gateError('WRITE_UNKNOWN_NODE'));
  const active = gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 2, toState: 'active', actor: 'reviewer' });
  assert.equal(active.revision, 3);
  assert.equal(active.state, 'active');
  assert.deepEqual(active.data, revised.data);
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 3, toState: 'candidate' }), gateError('WRITE_TRANSITION_DENIED'));
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 2, toState: 'retired' }), gateError('WRITE_REVISION_CONFLICT'));
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: 'missing', expectedRevision: 1, toState: 'active' }), gateError('WRITE_UNKNOWN_NODE'));
  const retired = gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 3, toState: 'retired' });
  assert.equal(retired.revision, 4);
  assert.equal(retired.state, 'retired');
  assert.deepEqual(graph.listRevisions(node.id).map((r) => r.state), ['candidate', 'candidate', 'active', 'retired']);
  assert.deepEqual(graph.listOutbox().map((e) => e.eventType), ['node.created', 'node.revised', 'node.transitioned', 'node.transitioned']);
  assert.equal(count(store, 'write_commands'), 0);
});

test('edge.create requires both endpoints and deduplicates semantic edges without extra outbox', (t) => {
  const { store, graph, gate } = setup(t);
  const a = createNote(gate);
  const b = createNote(gate);
  const edge = gate.submit({ kind: 'edge.create', fromId: a.id, relation: 'related', toId: b.id, actor: 'linker' });
  assert.equal(edge.fromId, a.id);
  assert.equal(edge.toId, b.id);
  assert.equal(edge.relation, 'related');
  assert.equal(edge.actor, 'linker');
  const again = gate.submit({ kind: 'edge.create', fromId: a.id, relation: 'related', toId: b.id });
  assert.deepEqual(again, edge);
  assert.equal(count(store, 'gam_edges'), 1);
  assert.equal(graph.listOutbox().filter((e) => e.eventType === 'edge.created').length, 1);
  assert.throws(() => gate.submit({ kind: 'edge.create', fromId: a.id, relation: 'x', toId: 'missing' }), gateError('WRITE_UNKNOWN_NODE'));
  assert.throws(() => gate.submit({ kind: 'edge.create', fromId: 'missing', relation: 'x', toId: a.id }), gateError('WRITE_UNKNOWN_NODE'));
  assert.equal(count(store, 'gam_edges'), 1);
});

test('commandId replays the original result without side effects and conflicts on reuse with another request', (t) => {
  const { store, graph, gate } = setup(t);
  const command = { ...CREATE, commandId: 'cmd-1' };
  const first = gate.submit(command);
  const replay = gate.submit(command);
  assert.deepEqual(replay, first);
  assert.equal(count(store, 'gam_nodes'), 1);
  assert.equal(count(store, 'gam_outbox'), 1);
  assert.equal(count(store, 'write_commands'), 1);
  const record = gate.getCommand('cmd-1');
  assert.equal(record.commandId, 'cmd-1');
  assert.equal(record.kind, 'node.create');
  assert.deepEqual(record.result, first);
  assert.equal(record.actor, 'tester');
  assert.equal(gate.listCommands().length, 1);
  // The same semantic request with object keys in a different order has the same request hash.
  const c1 = gate.submit({ ...CREATE, commandId: 'cmd-2', data: { title: 'x', body: 'y' } });
  const c2 = gate.submit({ ...CREATE, commandId: 'cmd-2', data: { body: 'y', title: 'x' } });
  assert.deepEqual(c2, c1);
  assert.throws(() => gate.submit({ ...command, data: { title: 'different' } }), gateError('WRITE_COMMAND_ID_CONFLICT'));
  assert.equal(count(store, 'gam_nodes'), 2);
  assert.equal(count(store, 'gam_outbox'), 2);
  // Replaying an old create command still returns the creation result, not the later head.
  gate.submit({ kind: 'node.revise', nodeId: first.id, expectedRevision: 1, data: { title: 'later' } });
  assert.deepEqual(gate.submit(command), first);
  assert.equal(graph.getNode(first.id).revision, 2);
  assert.equal(count(store, 'gam_outbox'), 3);
});

test('a failure after graph writes rolls back node, revisions, outbox and command record', (t) => {
  const { store, gate } = setup(t);
  store.exec("CREATE TRIGGER fail_outbox BEFORE INSERT ON gam_outbox WHEN NEW.event_type = 'node.created' BEGIN SELECT RAISE(ABORT, 'forced outbox failure'); END");
  assert.throws(() => gate.submit({ ...CREATE, commandId: 'cmd-rollback' }), (error) => error.code === 'ERR_SQLITE_ERROR' || /forced outbox failure/.test(error.message));
  for (const table of ['gam_nodes', 'gam_node_revisions', 'gam_outbox', 'write_commands']) assert.equal(count(store, table), 0, table);
  store.exec('DROP TRIGGER fail_outbox');
  const node = gate.submit({ ...CREATE, commandId: 'cmd-rollback' });
  assert.equal(node.revision, 1);
  assert.equal(count(store, 'write_commands'), 1);
  assert.equal(count(store, 'gam_outbox'), 1);
});

test('malformed and unknown commands are rejected without touching the graph', (t) => {
  const { store, gate } = setup(t);
  const bad = [
    null, undefined, [], 'node.create', {}, { kind: 'unknown' }, { kind: 'toString' }, { kind: 'constructor' },
    { ...CREATE, unknownField: true }, { ...CREATE, typeId: '' }, { ...CREATE, schemaVersion: 0 },
    { ...CREATE, data: undefined }, { ...CREATE, actor: 7 }, { ...CREATE, commandId: '' },
    { kind: 'node.revise', nodeId: 'x', expectedRevision: 1 },
    { kind: 'node.revise', nodeId: 'x', expectedRevision: 0, data: {} },
    { kind: 'node.transition', nodeId: 'x', expectedRevision: 1 },
    { kind: 'node.transition', nodeId: 'x', expectedRevision: 1, toState: '' },
    { kind: 'edge.create', fromId: 'a', relation: '', toId: 'b' },
    { kind: 'edge.create', fromId: 'a', relation: 'r' },
  ];
  for (const command of bad) {
    assert.throws(() => gate.submit(command), (e) => e instanceof WriteGateError && ['WRITE_COMMAND_INVALID', 'WRITE_DATA_INVALID'].includes(e.code), JSON.stringify(command));
  }
  assert.equal(count(store, 'gam_nodes'), 0);
  assert.equal(count(store, 'write_commands'), 0);
  assert.throws(() => gate.submit({ ...CREATE, data: { title: 'bad', weight: 1n } }), (e) => e instanceof WriteGateError);
  assert.equal(count(store, 'gam_nodes'), 0);
});

test('the four plugins assemble through kernel DI and data/commands survive a restart with a re-registered schema', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k2-gate-kernel-'));
  const boot = async () => {
    const kernel = createKernel();
    const sqlite = kernel.plugin(sqliteStorePlugin, { dataRoot: root });
    await sqlite.whenReady();
    await kernel.plugin(schemaRegistryPlugin).whenReady();
    await kernel.plugin(gamGraphPlugin).whenReady();
    await kernel.plugin(writeGatePlugin).whenReady();
    return kernel;
  };
  let kernel = await boot();
  try {
    const registry = kernel.ctx.get('schemaRegistry');
    const graph = kernel.ctx.get('gamGraph');
    const gate = kernel.ctx.get(WRITE_GATE_SERVICE);
    assert.ok(gate instanceof WriteGate);
    registry.register(NOTE);
    const node = gate.submit({ ...CREATE, commandId: 'across-restart' });
    assert.equal(node.state, 'candidate');
    assert.deepEqual(graph.getNode(node.id), node);
    await kernel.dispose();
    kernel = await boot();
    const registry2 = kernel.ctx.get('schemaRegistry');
    const gate2 = kernel.ctx.get(WRITE_GATE_SERVICE);
    registry2.register(NOTE);
    assert.deepEqual(gate2.getCommand('across-restart').result, node);
    assert.deepEqual(gate2.submit({ ...CREATE, commandId: 'across-restart' }), node);
    const revised = gate2.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 1, data: { title: 'after restart' } });
    assert.equal(revised.revision, 2);
    assert.deepEqual(kernel.ctx.get('gamGraph').getNode(node.id), revised);
  } finally {
    await kernel.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test('node.create accepts an optional deterministic id and rejects empty ids', (t) => {
  const { gate, graph } = setup(t);
  const node = gate.submit({ ...CREATE, id: 'preallocated-id' });
  assert.equal(node.id, 'preallocated-id');
  assert.equal(graph.getNode('preallocated-id').revision, 1);
  assert.equal(gate.submit({ ...CREATE, commandId: 'id-replay', id: 'preallocated-id-2' }).id, 'preallocated-id-2');
  assert.deepEqual(gate.submit({ ...CREATE, commandId: 'id-replay', id: 'preallocated-id-2' }).id, 'preallocated-id-2');
  assert.throws(() => gate.submit({ ...CREATE, id: '' }), gateError('WRITE_COMMAND_INVALID'));
  assert.throws(() => gate.submit({ ...CREATE, id: 42 }), gateError('WRITE_COMMAND_INVALID'));
});
