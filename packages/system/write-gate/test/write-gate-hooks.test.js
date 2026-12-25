// plan: M1a generic optional mutation hooks on WriteGate.
// Hooks are a public non-enumerable WriteGate.prototype method synced with WRITE_GATE_METHODS (M5-1), run
// synchronously inside submit's transaction after the GAM/command-log writes, see a detached
// frozen context, are skipped on commandId replay, and any hook error/async result rolls back
// the whole transaction (including derived-table side effects made by earlier hooks).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore } from '../../sqlite-store/src/index.js';
import { SchemaRegistry } from '../../schema-registry/src/index.js';
import { GamGraph } from '../../gam-graph/src/index.js';
import { WriteGate, WriteGateError, WRITE_GATE_MIGRATION } from '../src/index.js';
import { WRITE_GATE_METHODS } from 'engram-contracts';

const NOTE = {
  typeId: 'hook.note', schemaVersion: 1, owner: 'tests',
  schema: {
    type: 'object', required: ['title'], additionalProperties: false,
    properties: { title: { type: 'string', minLength: 1, maxLength: 20 }, body: { type: 'string' } },
  },
  states: ['draft', 'active', 'retired'],
  initialState: 'draft',
  transitions: { draft: ['active'], active: ['retired'] },
};
const CREATE = { kind: 'node.create', typeId: 'hook.note', schemaVersion: 1, data: { title: 'First' }, commandId: 'hook-create-1' };

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m1a-hooks-'));
  const store = new SqliteStore({ dataRoot: root });
  const schemas = new SchemaRegistry();
  schemas.register(NOTE);
  const graph = new GamGraph(store);
  graph.ensureSchema();
  store.migrate([WRITE_GATE_MIGRATION]);
  store.exec('CREATE TABLE IF NOT EXISTS hook_probe (x TEXT NOT NULL)');
  const gate = new WriteGate({ store, schemas, graph });
  t.after(() => {
    try { store.close(); } catch { /* already closed */ }
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* best effort */ }
  });
  return { root, store, schemas, graph, gate };
}

test('registerMutationHook is a non-enumerable prototype method, rejects invalid hooks, and no-hook submits stay unchanged', (t) => {
  const { gate, graph, store } = setup(t);
  assert.equal(Object.hasOwn(gate, 'registerMutationHook'), false, 'the hook API is not an instance own property');
  const descriptor = Object.getOwnPropertyDescriptor(WriteGate.prototype, 'registerMutationHook');
  assert.ok(descriptor, 'registerMutationHook must be on WriteGate.prototype');
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.writable, true);
  assert.equal(descriptor.configurable, true);
  assert.equal(typeof gate.registerMutationHook, 'function');
  assert.equal(gate.registerMutationHook, WriteGate.prototype.registerMutationHook);
  assert.equal(Object.keys(gate).includes('registerMutationHook'), false);
  assert.deepEqual(Object.getOwnPropertyNames(WriteGate.prototype).sort(), ['constructor', ...WRITE_GATE_METHODS].sort());
  assert.equal(Object.hasOwn(WriteGate.prototype, 'registerMutationHook'), true);

  for (const bad of [null, undefined, 0, 42, 'hook', {}, [], new String('hook'), Symbol('hook')]) {
    assert.throws(() => gate.registerMutationHook(bad), (error) => error instanceof WriteGateError && error.code === 'WRITE_HOOK_INVALID', String(typeof bad));
  }
  // No hooks registered: the K2 path is untouched and writes normally.
  const created = gate.submit(CREATE);
  assert.equal(created.typeId, 'hook.note');
  assert.equal(created.state, 'draft');
  assert.equal(graph.getNode(created.id).revision, 1);
  assert.equal(graph.listOutbox().length, 1);
  assert.equal(gate.getCommand('hook-create-1').result.id, created.id);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hook_probe').n, 0);
});

test('hooks run in registration order with a frozen detached context for real mutations only; replay and conflicts never invoke them', (t) => {
  const { gate, graph } = setup(t);
  const calls = [];
  const hookA = (context) => {
    calls.push(['A', context.kind, context.commandId]);
    // Mutating the context (top-level frozen, nested clones detached) cannot change the result/log.
    context.result.id = 'mutated-by-hook-a';
    if (context.command.data) context.command.data.title = 'Mutated';
  };
  const hookB = (context) => {
    calls.push(['B', context.kind, context.commandId, context.result.id, context.command.data ? context.command.data.title : null]);
  };
  const offA = gate.registerMutationHook(hookA);
  const offB = gate.registerMutationHook(hookB);
  assert.equal(typeof offA, 'function');
  assert.equal(typeof offB, 'function');

  const created = gate.submit(CREATE);
  assert.equal(created.id === 'mutated-by-hook-a', false, 'returned result is not the hook context clone');
  assert.equal(created.data.title, 'First');
  assert.equal(gate.getCommand('hook-create-1').result.id, created.id);
  assert.equal(graph.getNode(created.id).data.title, 'First');
  assert.deepEqual(calls, [
    ['A', 'node.create', 'hook-create-1'],
    ['B', 'node.create', 'hook-create-1', created.id, 'First'],
  ]);

  // Replay of the same commandId returns the stored result with no hooks and no writes.
  const replayed = gate.submit(CREATE);
  assert.deepEqual(replayed, created);
  assert.equal(calls.length, 2);
  assert.equal(graph.getNode(created.id).revision, 1);
  assert.equal(graph.listOutbox().length, 1);

  // Same commandId with another request conflicts before mutation/hooks.
  assert.throws(
    () => gate.submit({ ...CREATE, data: { title: 'Other' } }),
    (error) => error instanceof WriteGateError && error.code === 'WRITE_COMMAND_ID_CONFLICT',
  );
  assert.equal(calls.length, 2);
  assert.equal(graph.getNode(created.id).data.title, 'First');

  // Every successful mutation kind invokes the hooks (revise / transition / edge.create).
  gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 1, data: { title: 'Revised' } });
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[2], ['A', 'node.revise', null]);
  gate.submit({ kind: 'node.transition', nodeId: created.id, expectedRevision: 2, toState: 'active' });
  assert.equal(calls.length, 6);
  assert.deepEqual(calls[4], ['A', 'node.transition', null]);
  const second = gate.submit({ kind: 'node.create', typeId: 'hook.note', schemaVersion: 1, data: { title: 'Second' } });
  assert.equal(calls.length, 8);
  gate.submit({ kind: 'edge.create', fromId: created.id, relation: 'related', toId: second.id });
  assert.equal(calls.length, 10);
  assert.equal(calls[8][0], 'A');
  assert.equal(calls[8][1], 'edge.create');
  assert.equal(graph.listOutbox().length, 5);

  // Disposers are idempotent and independent.
  offA();
  assert.equal(offA(), false, 'second unregister returns false');
  calls.length = 0;
  gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 3, data: { title: 'After A off' } });
  assert.deepEqual(calls.map((entry) => entry[0]), ['B']);
  offB();
  calls.length = 0;
  gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 4, data: { title: 'After B off' } });
  assert.deepEqual(calls, []);
});

test('a throwing hook rolls back the GAM write, outbox event, command log row and earlier hook side effects together', (t) => {
  const { gate, graph, store } = setup(t);
  const boom = new Error('hook rejected the mutation');
  let sawContext = null;
  const offInsert = gate.registerMutationHook((context) => {
    sawContext = context;
    if (context.kind === 'node.create' && context.commandId === 'rollback-1') store.run('INSERT INTO hook_probe (x) VALUES (?)', 'written-inside-transaction');
  });
  const offThrow = gate.registerMutationHook((context) => {
    if (context.commandId === 'rollback-1') throw boom;
  });

  let thrown;
  try {
    gate.submit({ ...CREATE, commandId: 'rollback-1' });
  } catch (error) { thrown = error; }
  assert.equal(thrown, boom, 'the original hook error identity propagates');
  assert.equal(sawContext.commandId, 'rollback-1');
  assert.equal(graph.listNodes({}).length, 0);
  assert.equal(graph.listOutbox().length, 0);
  assert.equal(gate.getCommand('rollback-1'), undefined);
  assert.equal(gate.listCommands().length, 0);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hook_probe').n, 0, 'the earlier hook side effect is rolled back in the same transaction');

  // Removing the throwing hook lets the same command succeed, including the earlier hook effect.
  offThrow();
  const created = gate.submit({ ...CREATE, commandId: 'rollback-1' });
  assert.equal(created.data.title, 'First');
  assert.equal(graph.getNode(created.id).revision, 1);
  assert.equal(graph.listOutbox().length, 1);
  assert.equal(gate.getCommand('rollback-1').result.id, created.id);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM hook_probe').n, 1);
  offInsert();
});

test('an async hook is rejected with WRITE_HOOK_ASYNC, rolls back, and the abandoned promise rejection is observed without unhandled rejections', async (t) => {
  const { gate, graph, store } = setup(t);
  const unhandled = [];
  const onUnhandled = (reason) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const offInsert = gate.registerMutationHook(() => {
      if (graph.listOutbox().length === 0) store.run('INSERT INTO hook_probe (x) VALUES (?)', 'async-side-effect');
    });
    const offAsync = gate.registerMutationHook(() => Promise.reject(new Error('late async hook failure')));
    let thrown;
    try {
      gate.submit({ ...CREATE, commandId: 'async-hook-1' });
    } catch (error) { thrown = error; }
    assert.ok(thrown instanceof WriteGateError);
    assert.equal(thrown.code, 'WRITE_HOOK_ASYNC');
    assert.equal(graph.listNodes({}).length, 0);
    assert.equal(graph.listOutbox().length, 0);
    assert.equal(gate.getCommand('async-hook-1'), undefined);
    assert.equal(store.get('SELECT COUNT(*) AS n FROM hook_probe').n, 0, 'earlier hook side effects roll back on the async rejection');

    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(unhandled, [], 'the rejected promise returned by the hook must be observed by the gate');
    offAsync();
    offInsert();

    // A hook returning an already-resolved thenable is rejected the same way (hooks must be sync).
    const offResolved = gate.registerMutationHook(() => Promise.resolve('ok'));
    assert.throws(() => gate.submit({ ...CREATE, commandId: 'async-hook-2' }), (error) => error instanceof WriteGateError && error.code === 'WRITE_HOOK_ASYNC');
    assert.equal(graph.listNodes({}).length, 0);
    offResolved();
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});
