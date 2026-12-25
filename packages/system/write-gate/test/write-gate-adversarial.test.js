// plan: adversarial contract tests for write-gate: prototype-named states, migration v2, malformed
// commands, initial state/schema/version rules, revision and transition conflicts, forced rollback,
// commandId replay/hash/metadata, failed-command retry, reopen persistence and kernel DI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SqliteStore, sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import {
  SchemaRegistry, SchemaRegistryError, schemaRegistryPlugin, SCHEMA_REGISTRY_SERVICE,
} from '../../schema-registry/src/index.js';
import { GamGraph, GAM_CORE_MIGRATION, gamGraphPlugin, GAM_GRAPH_SERVICE } from '../../gam-graph/src/index.js';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { WriteGate, WriteGateError, WRITE_GATE_MIGRATION, writeGatePlugin, WRITE_GATE_SERVICE } from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const ALL_TABLES = ['gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_outbox', 'write_commands'];
const ZERO = { gam_nodes: 0, gam_node_revisions: 0, gam_edges: 0, gam_outbox: 0, write_commands: 0 };

const NOTE = {
  typeId: 'adv.note', schemaVersion: 1, owner: 'tests',
  schema: {
    type: 'object', required: ['title'], additionalProperties: false,
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 10 },
      body: { type: 'string' },
      weight: { type: 'number', minimum: 0, maximum: 1 },
      tags: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 2 },
    },
  },
  states: ['draft', 'active', 'retired'],
  initialState: 'draft',
  transitions: { draft: ['active'], active: ['retired'] },
};
const CREATE = { kind: 'node.create', typeId: 'adv.note', schemaVersion: 1, data: { title: 'Hello' }, actor: 'tester', reason: 'first' };

function gateError(code) { return (error) => error instanceof WriteGateError && error.code === code; }
function schemaNotFound(error) { return error instanceof SchemaRegistryError && error.code === 'SCHEMA_NOT_FOUND'; }
function tableCounts(store) {
  const out = {};
  for (const table of ALL_TABLES) out[table] = store.get('SELECT count(*) AS n FROM ' + table).n;
  return out;
}

function setup(t, definitions = [NOTE]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k2-gate-adv-'));
  const store = new SqliteStore({ dataRoot: root });
  const schemas = new SchemaRegistry();
  for (const definition of definitions) schemas.register(definition);
  const graph = new GamGraph(store);
  graph.ensureSchema();
  store.migrate([WRITE_GATE_MIGRATION]);
  const gate = new WriteGate({ store, schemas, graph });
  t.after(() => {
    try { store.close(); } catch { /* already closed in a test */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return { root, store, schemas, graph, gate };
}

test('[REGRESSION] states named like Object.prototype members still honour declared transitions and deny undeclared ones', (t) => {
  const { store, schemas, graph, gate } = setup(t, []);
  const names = ['constructor', 'toString', 'hasOwnProperty', 'valueOf', '__proto__'];
  for (let index = 0; index < names.length; index += 1) {
    const state = names[index];
    const typeId = 'adv.proto.' + index;
    try {
      schemas.register({ typeId, schemaVersion: 1, owner: 'tests', schema: { type: 'object' }, states: [state, 'active'], initialState: state, transitions: {} });
    } catch (error) {
      // Rejecting prototype-reserved state names at registration is an acceptable fix.
      assert.ok(error instanceof SchemaRegistryError, state + ': registration must either succeed or throw SchemaRegistryError, got ' + (error && error.name));
      continue;
    }
    const node = gate.submit({ kind: 'node.create', typeId, schemaVersion: 1, data: { a: 1 } });
    assert.equal(node.state, state, 'the registry accepted state ' + state);
    assert.throws(
      () => gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 1, toState: 'active' }),
      gateError('WRITE_TRANSITION_DENIED'),
      state + ': an undeclared transition must be WRITE_TRANSITION_DENIED, not a TypeError',
    );
    assert.equal(graph.getNode(node.id).revision, 1, state + ': a denied transition must not write');
    assert.equal(graph.getNode(node.id).state, state);
  }

  // Declared transitions from prototype-named states must still be honoured, not merely denied.
  schemas.register({ typeId: 'adv.proto.allowed', schemaVersion: 1, owner: 'tests', schema: { type: 'object' }, states: ['constructor', 'active'], initialState: 'constructor', transitions: { constructor: ['active'] } });
  const enabledLiteral = gate.submit({ kind: 'node.create', typeId: 'adv.proto.allowed', schemaVersion: 1, data: { a: 1 } });
  const movedLiteral = gate.submit({ kind: 'node.transition', nodeId: enabledLiteral.id, expectedRevision: 1, toState: 'active' });
  assert.equal(movedLiteral.state, 'active');
  assert.equal(movedLiteral.revision, 2);
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: enabledLiteral.id, expectedRevision: 2, toState: 'constructor' }), gateError('WRITE_TRANSITION_DENIED'), 'an undeclared target from active stays denied');

  schemas.register(JSON.parse('{"typeId":"adv.proto.allowed.proto","schemaVersion":1,"owner":"tests","schema":{"type":"object"},"states":["__proto__","active"],"initialState":"__proto__","transitions":{"__proto__":["active"]}}'));
  const enabledProto = gate.submit({ kind: 'node.create', typeId: 'adv.proto.allowed.proto', schemaVersion: 1, data: { a: 1 } });
  const movedProto = gate.submit({ kind: 'node.transition', nodeId: enabledProto.id, expectedRevision: 1, toState: 'active' });
  assert.equal(movedProto.state, 'active');
  assert.equal(movedProto.revision, 2);
  const lastEvent = graph.listOutbox().filter((event) => event.eventType === 'node.transitioned').pop();
  assert.equal(lastEvent.payload.fromState, '__proto__');
  assert.equal(lastEvent.payload.toState, 'active');
  assert.equal(store.get('SELECT count(*) AS n FROM write_commands').n, 0);
});

test('migration v2 is frozen, ordered after v1, checksum-locked, matches the ledger and creates the write_commands table', (t) => {
  const { store, schemas, graph } = setup(t);
  assert.equal(WRITE_GATE_MIGRATION.version, 2);
  assert.equal(WRITE_GATE_MIGRATION.name, 'write-gate-v0');
  assert.ok(Object.isFrozen(WRITE_GATE_MIGRATION));
  assert.match(WRITE_GATE_MIGRATION.sql, /CREATE TABLE IF NOT EXISTS write_commands/);
  assert.notEqual(WRITE_GATE_MIGRATION.version, GAM_CORE_MIGRATION.version);

  assert.deepEqual(store.all('SELECT version, name FROM schema_migrations ORDER BY version'), [
    { version: 1, name: 'gam-core-v0' }, { version: 2, name: 'write-gate-v0' },
  ]);
  const row = store.get('SELECT version, name, checksum FROM schema_migrations WHERE version = 2');
  assert.equal(row.name, 'write-gate-v0');
  assert.equal(row.checksum, createHash('sha256').update(WRITE_GATE_MIGRATION.sql, 'utf8').digest('hex'));
  assert.deepEqual(store.migrate([WRITE_GATE_MIGRATION]), { applied: [], skipped: [2] });
  assert.throws(
    () => store.migrate([{ ...WRITE_GATE_MIGRATION, sql: WRITE_GATE_MIGRATION.sql + '\n-- drift' }]),
    (error) => error && error.code === 'MIGRATION_CHECKSUM_MISMATCH',
  );

  const info = store.all('PRAGMA table_info(write_commands)');
  assert.deepEqual(info.map((column) => column.name), ['command_id', 'request_hash', 'kind', 'result_json', 'created_at', 'actor', 'reason']);
  assert.equal(info.find((column) => column.name === 'command_id').pk, 1);
  assert.ok(info.filter((column) => column.name !== 'command_id').every((column) => column.pk === 0));

  store.run("INSERT INTO write_commands (command_id, request_hash, kind, result_json, created_at) VALUES ('raw-1','h','node.create','{}','t')");
  assert.throws(() => store.run("INSERT INTO write_commands (command_id, request_hash, kind, result_json, created_at) VALUES ('raw-1','h2','node.create','{}','t')"), /UNIQUE constraint failed: write_commands\.command_id/);
  assert.throws(() => store.run("INSERT INTO write_commands (command_id, request_hash, kind, result_json, created_at) VALUES ('raw-2',NULL,'node.create','{}','t')"), /NOT NULL constraint failed: write_commands\.request_hash/);
  assert.throws(() => store.run("INSERT INTO write_commands (command_id, request_hash, kind, result_json, created_at) VALUES ('raw-3','h','node.create',NULL,'t')"), /NOT NULL constraint failed: write_commands\.result_json/);

  assert.deepEqual(Object.getOwnPropertyNames(WriteGate.prototype).sort(), ['constructor', 'getCommand', 'listCommands', 'registerMutationHook', 'submit']);
  for (const bad of [{}, { store }, { store, schemas }, { store, schemas, graph: null }, { store, schemas: {}, graph }, { store, schemas, graph: {} }]) {
    assert.throws(() => new WriteGate(bad), gateError('WRITE_GATE_INVALID'));
  }

  const ledger = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'architecture', 'migration-ledger.md'), 'utf8');
  assert.match(ledger, /^\|\s*2\s*\|\s*write-gate-v0\s*\|\s*write-gate\s*\|/m, 'v2 must be recorded in the migration ledger');
});

test('malformed commands are rejected with WRITE_COMMAND_INVALID/WRITE_DATA_INVALID and leave every table empty', (t) => {
  const { store, gate } = setup(t);
  const bad = [
    null, undefined, [], 'node.create', 42, new String('node.create'),
    {}, { kind: 'unknown' }, { kind: 'toString' }, { kind: 'constructor' }, { kind: '__proto__' }, { kind: 1 }, { kind: null },
    { ...CREATE, extra: true }, { ...CREATE, unknownField: 1 }, { ...CREATE, constructor: 1 }, { ...CREATE, toString: 1 },
    JSON.parse('{"kind":"node.create","typeId":"adv.note","schemaVersion":1,"data":{"title":"x"},"__proto__":{"a":1}}'),
    { ...CREATE, typeId: '' }, { ...CREATE, typeId: ' ' }, { ...CREATE, typeId: 7 },
    { ...CREATE, schemaVersion: 0 }, { ...CREATE, schemaVersion: -1 }, { ...CREATE, schemaVersion: 1.5 },
    { ...CREATE, schemaVersion: '1' }, { ...CREATE, schemaVersion: NaN }, { ...CREATE, schemaVersion: Infinity },
    { ...CREATE, schemaVersion: Number.MAX_SAFE_INTEGER + 1 },
    { ...CREATE, state: null }, { ...CREATE, state: '' }, { ...CREATE, state: ' ' }, { ...CREATE, state: 7 },
    { ...CREATE, actor: 7 }, { ...CREATE, actor: {} }, { ...CREATE, actor: [] }, { ...CREATE, reason: false }, { ...CREATE, reason: 7n },
    { ...CREATE, commandId: '' }, { ...CREATE, commandId: ' ' }, { ...CREATE, commandId: 7 }, { ...CREATE, commandId: null }, { ...CREATE, commandId: false },
    { ...CREATE, expectedRevision: 1 },
    { kind: 'node.revise', nodeId: 'x', expectedRevision: 1 },
    { kind: 'node.revise', nodeId: '', expectedRevision: 1, data: {} }, { kind: 'node.revise', nodeId: ' ', expectedRevision: 1, data: {} },
    { kind: 'node.revise', nodeId: 'x', expectedRevision: 0, data: {} }, { kind: 'node.revise', nodeId: 'x', expectedRevision: 1.5, data: {} },
    { kind: 'node.revise', nodeId: 'x', expectedRevision: '1', data: {} }, { kind: 'node.revise', nodeId: 'x', expectedRevision: null, data: {} },
    { kind: 'node.revise', nodeId: 'x', expectedRevision: 1, data: {}, state: 'draft' },
    { kind: 'node.revise', nodeId: 'x', expectedRevision: 1, data: undefined },
    { kind: 'node.transition', nodeId: 'x', expectedRevision: 1 },
    { kind: 'node.transition', nodeId: 'x', expectedRevision: 1, toState: '' }, { kind: 'node.transition', nodeId: 'x', expectedRevision: 1, toState: ' ' },
    { kind: 'node.transition', nodeId: 'x', expectedRevision: 1, toState: null }, { kind: 'node.transition', nodeId: 'x', expectedRevision: 1, toState: 5 },
    { kind: 'node.transition', nodeId: 'x', expectedRevision: 1, toState: 'active', data: {} },
    { kind: 'edge.create', fromId: 'a', relation: 'r' }, { kind: 'edge.create', fromId: '', relation: 'r', toId: 'b' },
    { kind: 'edge.create', fromId: 'a', relation: '', toId: 'b' }, { kind: 'edge.create', fromId: 'a', relation: 'r', toId: ' ' },
    { kind: 'edge.create', fromId: 1, relation: 'r', toId: 'b' }, { kind: 'edge.create', fromId: 'a', relation: 'r', toId: 'b', expectedRevision: 1 },
    { kind: 'edge.create', fromId: 'a', relation: 'r', toId: 'b', data: {} },
  ];
  for (let index = 0; index < bad.length; index += 1) {
    assert.throws(
      () => gate.submit(bad[index]),
      (error) => error instanceof WriteGateError && ['WRITE_COMMAND_INVALID', 'WRITE_DATA_INVALID'].includes(error.code),
      'bad case ' + index,
    );
    assert.deepEqual(tableCounts(store), ZERO, 'bad case ' + index + ' must not write');
  }
  const circular = {}; circular.self = circular;
  for (const data of [circular, 1n, () => {}, Symbol('x'), { toJSON() { return undefined; } }, { toJSON() { throw new Error('boom'); } }]) {
    assert.throws(
      () => gate.submit({ ...CREATE, data }),
      (error) => error instanceof WriteGateError && error.code === 'WRITE_DATA_INVALID',
      'unserializable data',
    );
    assert.deepEqual(tableCounts(store), ZERO);
  }

  assert.throws(() => gate.getCommand(''), gateError('WRITE_COMMAND_INVALID'));
  assert.throws(() => gate.getCommand('  '), gateError('WRITE_COMMAND_INVALID'));
  assert.throws(() => gate.getCommand(7), gateError('WRITE_COMMAND_INVALID'));
  assert.throws(() => gate.getCommand(null), gateError('WRITE_COMMAND_INVALID'));
  assert.equal(gate.getCommand('missing'), undefined);

  // A null-prototype command object is a plain command and must still be accepted.
  const nullProto = Object.create(null);
  Object.assign(nullProto, { kind: 'node.create', typeId: 'adv.note', schemaVersion: 1, data: { title: 'np' }, commandId: 'null-proto' });
  const created = gate.submit(nullProto);
  assert.equal(created.state, 'draft');
  assert.equal(created.data.title, 'np');
  assert.equal(gate.getCommand('null-proto').commandId, 'null-proto');
});

test('node.create enforces initial state, schema validation issues, explicit versions and never auto-migrates', (t) => {
  const { store, schemas, graph, gate } = setup(t);
  for (const state of ['active', 'retired', 'nope', 'draft ']) {
    assert.throws(() => gate.submit({ ...CREATE, state }), gateError('WRITE_STATE_INVALID'), JSON.stringify(state));
    assert.deepEqual(tableCounts(store), ZERO);
  }
  const badData = [
    { body: 'missing title' }, { title: 'x', extra: true }, { title: 5 }, { title: '' }, { title: 'elevenchars' },
    { title: 'ok', weight: 2 }, { title: 'ok', weight: -0.1 }, { title: 'ok', tags: [''] },
    { title: 'ok', tags: ['a', 'b', 'c'] }, { title: 'ok', tags: 'notarray' }, null, [], 'title',
  ];
  for (const data of badData) {
    assert.throws(
      () => gate.submit({ ...CREATE, data }),
      (error) => error instanceof WriteGateError && error.code === 'WRITE_VALIDATION_FAILED'
        && Array.isArray(error.details && error.details.issues) && error.details.issues.length > 0,
      JSON.stringify(data),
    );
    assert.deepEqual(tableCounts(store), ZERO);
  }
  assert.throws(() => gate.submit({ ...CREATE, typeId: 'missing.type' }), schemaNotFound);
  assert.throws(() => gate.submit({ ...CREATE, schemaVersion: 2 }), schemaNotFound);
  assert.throws(() => gate.submit({ ...CREATE, schemaVersion: 99 }), schemaNotFound);
  assert.deepEqual(tableCounts(store), ZERO);

  const explicit = gate.submit({ ...CREATE, state: 'draft' });
  assert.equal(explicit.state, 'draft');
  assert.equal(explicit.revision, 1);
  const implicit = gate.submit(CREATE);
  assert.equal(implicit.state, 'draft');
  assert.notEqual(implicit.id, explicit.id);
  assert.equal(tableCounts(store).gam_nodes, 2);

  schemas.register({
    typeId: 'adv.ver', schemaVersion: 1, owner: 'tests',
    schema: { type: 'object', required: ['a'], additionalProperties: false, properties: { a: { type: 'string' } } },
    states: ['draft', 'active'], initialState: 'draft', transitions: { draft: ['active'] },
  });
  schemas.register({
    typeId: 'adv.ver', schemaVersion: 2, owner: 'tests',
    schema: { type: 'object', required: ['b'], additionalProperties: false, properties: { b: { type: 'string' } } },
    states: ['draft', 'active'], initialState: 'draft', transitions: { draft: ['active'] },
  });
  const v1 = gate.submit({ kind: 'node.create', typeId: 'adv.ver', schemaVersion: 1, data: { a: 'one' } });
  const v2 = gate.submit({ kind: 'node.create', typeId: 'adv.ver', schemaVersion: 2, data: { b: 'two' } });
  assert.equal(v1.schemaVersion, 1);
  assert.equal(v2.schemaVersion, 2);
  assert.throws(() => gate.submit({ kind: 'node.create', typeId: 'adv.ver', schemaVersion: 1, data: { b: 'wrong version' } }), gateError('WRITE_VALIDATION_FAILED'));
  assert.throws(() => gate.submit({ kind: 'node.create', typeId: 'adv.ver', schemaVersion: 2, data: { a: 'wrong version' } }), gateError('WRITE_VALIDATION_FAILED'));
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: v1.id, expectedRevision: 1, data: { b: 'not v1 data' } }), gateError('WRITE_VALIDATION_FAILED'));
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: v2.id, expectedRevision: 1, data: { a: 'not v2 data' } }), gateError('WRITE_VALIDATION_FAILED'));
  const v1r = gate.submit({ kind: 'node.revise', nodeId: v1.id, expectedRevision: 1, data: { a: 'updated one' } });
  assert.equal(v1r.revision, 2);
  assert.equal(v1r.schemaVersion, 1);
  assert.equal(v2.revision, 1, 'v1 writes must not affect the v2 node');
  assert.equal(graph.getNode(v1.id).schemaVersion, 1);
  assert.equal(graph.getNode(v2.id).schemaVersion, 2);
});

test('[REGRESSION] JSON data deeper than 256 levels is WRITE_DATA_INVALID for creates and revises without side effects; depth 256 and wide objects remain valid', (t) => {
  const { store, schemas, graph, gate } = setup(t);
  schemas.register({ typeId: 'adv.any', schemaVersion: 1, owner: 'tests', schema: { type: 'object' } });
  const chain = (levels) => { let value = 'leaf'; for (let i = 0; i < levels; i += 1) value = { x: value }; return value; };

  const atLimit = gate.submit({ kind: 'node.create', typeId: 'adv.any', schemaVersion: 1, data: chain(256), commandId: 'depth-256' });
  assert.equal(atLimit.revision, 1);
  assert.deepEqual(Object.keys(atLimit.data), ['x']);
  const afterLimit = tableCounts(store);
  assert.deepEqual(afterLimit, { gam_nodes: 1, gam_node_revisions: 1, gam_edges: 0, gam_outbox: 1, write_commands: 1 });

  assert.throws(() => gate.submit({ kind: 'node.create', typeId: 'adv.any', schemaVersion: 1, data: chain(257), commandId: 'depth-257' }), gateError('WRITE_DATA_INVALID'));
  assert.deepEqual(tableCounts(store), afterLimit);
  assert.equal(gate.getCommand('depth-257'), undefined);
  // Without a commandId the same over-deep data must fail closed and write nothing.
  assert.throws(() => gate.submit({ kind: 'node.create', typeId: 'adv.any', schemaVersion: 1, data: chain(300) }), gateError('WRITE_DATA_INVALID'));
  assert.throws(() => gate.submit({ kind: 'node.create', typeId: 'adv.any', schemaVersion: 1, data: chain(300), commandId: 'depth-300' }), gateError('WRITE_DATA_INVALID'));
  assert.deepEqual(tableCounts(store), afterLimit);
  assert.equal(gate.getCommand('depth-300'), undefined);

  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: atLimit.id, expectedRevision: 1, data: chain(257), commandId: 'rev-depth-257' }), gateError('WRITE_DATA_INVALID'));
  assert.deepEqual(tableCounts(store), afterLimit);
  assert.equal(graph.getNode(atLimit.id).revision, 1);
  assert.equal(gate.getCommand('rev-depth-257'), undefined);

  // A wide-but-shallow object is not deep and must keep working.
  const wide = {};
  for (let i = 0; i < 300; i += 1) wide['k' + i] = i;
  const wideNode = gate.submit({ kind: 'node.create', typeId: 'adv.any', schemaVersion: 1, data: wide });
  assert.equal(Object.keys(wideNode.data).length, 300);
  assert.deepEqual(tableCounts(store), { gam_nodes: 2, gam_node_revisions: 2, gam_edges: 0, gam_outbox: 2, write_commands: 1 });
});


test('node.revise and node.transition enforce revision, schema and the transition map while preserving history', (t) => {
  const { store, graph, gate } = setup(t);
  const node = gate.submit(CREATE);
  assert.equal(node.revision, 1);
  assert.equal(node.state, 'draft');

  const revised = gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 1, data: { title: 'Changed', weight: 0.5 }, actor: 'editor', reason: 'typo' });
  assert.equal(revised.revision, 2);
  assert.equal(revised.state, 'draft');
  assert.deepEqual(revised.data, { title: 'Changed', weight: 0.5 });
  assert.equal(revised.actor, 'editor');
  assert.equal(revised.reason, 'typo');
  assert.equal(tableCounts(store).gam_outbox, 2);

  for (const data of [{}, { title: 'x', extra: true }, { title: 'way too long title' }, { title: 'ok', weight: 2 }, { title: 'ok', tags: [''] }]) {
    assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 2, data }), gateError('WRITE_VALIDATION_FAILED'), JSON.stringify(data));
  }
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: 'unknown-node', expectedRevision: 1, data: { title: 'x' } }), gateError('WRITE_UNKNOWN_NODE'));
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: 'unknown-node', expectedRevision: 1, toState: 'active' }), gateError('WRITE_UNKNOWN_NODE'));
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 1, data: { title: 'stale' } }), gateError('WRITE_REVISION_CONFLICT'));
  assert.equal(graph.getNode(node.id).revision, 2);
  assert.deepEqual(tableCounts(store), { gam_nodes: 1, gam_node_revisions: 2, gam_edges: 0, gam_outbox: 2, write_commands: 0 });

  const active = gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 2, toState: 'active', actor: 'reviewer', reason: 'approve' });
  assert.equal(active.revision, 3);
  assert.equal(active.state, 'active');
  assert.deepEqual(active.data, revised.data);
  assert.equal(active.actor, 'reviewer');
  assert.equal(active.reason, 'approve');

  for (const toState of ['draft', 'candidate', 'nope', 'constructor']) {
    assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 3, toState }), gateError('WRITE_TRANSITION_DENIED'), toState);
  }
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 2, toState: 'retired' }), gateError('WRITE_REVISION_CONFLICT'));
  assert.equal(graph.getNode(node.id).state, 'active');
  assert.equal(graph.getNode(node.id).revision, 3);
  assert.equal(tableCounts(store).gam_node_revisions, 3);
  assert.equal(tableCounts(store).gam_outbox, 3);

  const activeEdit = gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 3, data: { title: 'activeEdit' } });
  assert.equal(activeEdit.revision, 4);
  assert.equal(activeEdit.state, 'active');
  const retired = gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 4, toState: 'retired' });
  assert.equal(retired.revision, 5);
  assert.equal(retired.state, 'retired');
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 5, toState: 'active' }), gateError('WRITE_TRANSITION_DENIED'));
  const finalEdit = gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 5, data: { title: 'final' } });
  assert.equal(finalEdit.revision, 6);
  assert.equal(finalEdit.state, 'retired');
  for (const data of [{ title: 'x', extra: true }, {}, { title: 'way too long title' }]) {
    assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 6, data }), gateError('WRITE_VALIDATION_FAILED'));
  }

  assert.deepEqual(graph.listRevisions(node.id).map((revision) => revision.state), ['draft', 'draft', 'active', 'active', 'retired', 'retired']);
  assert.deepEqual(graph.listOutbox().map((event) => event.eventType), ['node.created', 'node.revised', 'node.transitioned', 'node.revised', 'node.transitioned', 'node.revised']);
  assert.deepEqual(tableCounts(store), { gam_nodes: 1, gam_node_revisions: 6, gam_edges: 0, gam_outbox: 6, write_commands: 0 });
});

test('forced failures in every write kind roll back graph rows, outbox and command record; the same commandId can then succeed', (t) => {
  const { store, graph, gate } = setup(t);
  const counts = () => tableCounts(store);

  store.exec("CREATE TRIGGER adv_fail_outbox BEFORE INSERT ON gam_outbox WHEN NEW.event_type = 'node.created' BEGIN SELECT RAISE(ABORT, 'forced node.created outbox'); END");
  assert.throws(() => gate.submit({ ...CREATE, commandId: 'c-create-fail' }), /forced node\.created outbox/);
  assert.deepEqual(counts(), ZERO);
  assert.equal(gate.getCommand('c-create-fail'), undefined);
  store.exec('DROP TRIGGER adv_fail_outbox');
  const created = gate.submit({ ...CREATE, commandId: 'c-create-fail' });
  assert.equal(created.revision, 1);
  assert.deepEqual(counts(), { gam_nodes: 1, gam_node_revisions: 1, gam_edges: 0, gam_outbox: 1, write_commands: 1 });

  store.exec("CREATE TRIGGER adv_fail_outbox BEFORE INSERT ON gam_outbox WHEN NEW.event_type = 'node.revised' BEGIN SELECT RAISE(ABORT, 'forced node.revised outbox'); END");
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 1, data: { title: 'v2' }, commandId: 'c-revise-fail' }), /forced node\.revised outbox/);
  assert.deepEqual(counts(), { gam_nodes: 1, gam_node_revisions: 1, gam_edges: 0, gam_outbox: 1, write_commands: 1 });
  assert.equal(graph.getNode(created.id).revision, 1);
  assert.deepEqual(graph.getNode(created.id).data, CREATE.data);
  assert.equal(gate.getCommand('c-revise-fail'), undefined);
  store.exec('DROP TRIGGER adv_fail_outbox');
  const revised = gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 1, data: { title: 'v2' }, commandId: 'c-revise-fail' });
  assert.equal(revised.revision, 2);
  assert.deepEqual(counts(), { gam_nodes: 1, gam_node_revisions: 2, gam_edges: 0, gam_outbox: 2, write_commands: 2 });

  store.exec("CREATE TRIGGER adv_fail_outbox BEFORE INSERT ON gam_outbox WHEN NEW.event_type = 'node.transitioned' BEGIN SELECT RAISE(ABORT, 'forced node.transitioned outbox'); END");
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: created.id, expectedRevision: 2, toState: 'active', commandId: 'c-transition-fail' }), /forced node\.transitioned outbox/);
  assert.deepEqual(counts(), { gam_nodes: 1, gam_node_revisions: 2, gam_edges: 0, gam_outbox: 2, write_commands: 2 });
  assert.equal(graph.getNode(created.id).state, 'draft');
  assert.equal(gate.getCommand('c-transition-fail'), undefined);
  store.exec('DROP TRIGGER adv_fail_outbox');
  const transitioned = gate.submit({ kind: 'node.transition', nodeId: created.id, expectedRevision: 2, toState: 'active', commandId: 'c-transition-fail' });
  assert.equal(transitioned.revision, 3);
  assert.equal(transitioned.state, 'active');
  assert.deepEqual(counts(), { gam_nodes: 1, gam_node_revisions: 3, gam_edges: 0, gam_outbox: 3, write_commands: 3 });

  const other = gate.submit({ ...CREATE, data: { title: 'other' } });
  assert.deepEqual(counts(), { gam_nodes: 2, gam_node_revisions: 4, gam_edges: 0, gam_outbox: 4, write_commands: 3 });
  store.exec("CREATE TRIGGER adv_fail_outbox BEFORE INSERT ON gam_outbox WHEN NEW.event_type = 'edge.created' BEGIN SELECT RAISE(ABORT, 'forced edge.created outbox'); END");
  assert.throws(() => gate.submit({ kind: 'edge.create', fromId: created.id, relation: 'supports', toId: other.id, commandId: 'c-edge-fail' }), /forced edge\.created outbox/);
  assert.deepEqual(counts(), { gam_nodes: 2, gam_node_revisions: 4, gam_edges: 0, gam_outbox: 4, write_commands: 3 });
  assert.equal(gate.getCommand('c-edge-fail'), undefined);
  store.exec('DROP TRIGGER adv_fail_outbox');
  const edge = gate.submit({ kind: 'edge.create', fromId: created.id, relation: 'supports', toId: other.id, commandId: 'c-edge-fail' });
  assert.equal(edge.relation, 'supports');
  assert.deepEqual(counts(), { gam_nodes: 2, gam_node_revisions: 4, gam_edges: 1, gam_outbox: 5, write_commands: 4 });

  store.exec("CREATE TRIGGER adv_fail_command BEFORE INSERT ON write_commands WHEN NEW.command_id = 'c-log-fail' BEGIN SELECT RAISE(ABORT, 'forced command log insert'); END");
  assert.throws(() => gate.submit({ ...CREATE, data: { title: 'log fail' }, commandId: 'c-log-fail' }), /forced command log insert/);
  assert.deepEqual(counts(), { gam_nodes: 2, gam_node_revisions: 4, gam_edges: 1, gam_outbox: 5, write_commands: 4 });
  assert.equal(gate.getCommand('c-log-fail'), undefined);
  assert.equal(graph.listNodes().length, 2);
  store.exec('DROP TRIGGER adv_fail_command');
  const logged = gate.submit({ ...CREATE, data: { title: 'log ok' }, commandId: 'c-log-fail' });
  assert.equal(logged.revision, 1);
  assert.deepEqual(counts(), { gam_nodes: 3, gam_node_revisions: 5, gam_edges: 1, gam_outbox: 6, write_commands: 5 });

  store.exec('CREATE TRIGGER adv_fail_rev_insert BEFORE INSERT ON gam_node_revisions WHEN NEW.revision = 4 BEGIN SELECT RAISE(ABORT, \'forced revision insert\'); END');
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 3, data: { title: 'rev fail' }, commandId: 'c-rev-insert-fail' }), /forced revision insert/);
  assert.deepEqual(counts(), { gam_nodes: 3, gam_node_revisions: 5, gam_edges: 1, gam_outbox: 6, write_commands: 5 });
  assert.equal(graph.getNode(created.id).revision, 3);
  assert.equal(gate.getCommand('c-rev-insert-fail'), undefined);
  store.exec('DROP TRIGGER adv_fail_rev_insert');
  const retried = gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 3, data: { title: 'rev ok' }, commandId: 'c-rev-insert-fail' });
  assert.equal(retried.revision, 4);
  assert.deepEqual(counts(), { gam_nodes: 3, gam_node_revisions: 6, gam_edges: 1, gam_outbox: 7, write_commands: 6 });
});

test('commandId replay returns stored results without new writes; any semantic difference conflicts; records stay detached', (t) => {
  const { store, graph, gate } = setup(t);
  const command = { ...CREATE, commandId: 'cmd-create' };
  const first = gate.submit(command);
  const afterFirst = tableCounts(store);
  assert.deepEqual(afterFirst, { gam_nodes: 1, gam_node_revisions: 1, gam_edges: 0, gam_outbox: 1, write_commands: 1 });

  const record = gate.getCommand('cmd-create');
  assert.deepEqual(Object.keys(record).sort(), ['actor', 'commandId', 'createdAt', 'kind', 'reason', 'requestHash', 'result']);
  assert.equal(record.commandId, 'cmd-create');
  assert.equal(record.kind, 'node.create');
  assert.equal(record.actor, 'tester');
  assert.equal(record.reason, 'first');
  assert.deepEqual(record.result, first);
  assert.match(record.requestHash, /^[0-9a-f]{64}$/);
  assert.equal(typeof record.createdAt, 'string');
  assert.ok(record.createdAt.length > 0);

  assert.deepEqual(gate.submit(command), first);
  assert.deepEqual(tableCounts(store), afterFirst, 'replay must not add rows');

  const normalized = { kind: 'node.create', typeId: 'adv.note', schemaVersion: 1, data: { body: 'b', title: 'x' }, commandId: 'cmd-normalized' };
  const second = gate.submit(normalized);
  assert.deepEqual(gate.submit({ ...normalized, data: { title: 'x', body: 'b' }, actor: null, reason: null }), second,
    'key order and null/omitted actor/reason are the same command');
  assert.deepEqual(tableCounts(store), { gam_nodes: 2, gam_node_revisions: 2, gam_edges: 0, gam_outbox: 2, write_commands: 2 });
  assert.equal(gate.getCommand('cmd-normalized').actor, null);
  assert.equal(gate.getCommand('cmd-normalized').reason, null);

  const conflicts = [
    { ...command, data: { title: 'other' } },
    { ...command, actor: 'other' },
    { ...command, reason: 'other' },
    { ...command, state: 'draft' },
    { ...command, schemaVersion: 2 },
    { kind: 'edge.create', fromId: first.id, relation: 'r', toId: second.id, commandId: 'cmd-create' },
  ];
  for (const conflict of conflicts) {
    assert.throws(() => gate.submit(conflict), gateError('WRITE_COMMAND_ID_CONFLICT'));
    assert.deepEqual(tableCounts(store), { gam_nodes: 2, gam_node_revisions: 2, gam_edges: 0, gam_outbox: 2, write_commands: 2 });
  }
  assert.deepEqual(gate.getCommand('cmd-create').result, first);

  const moved = gate.submit({ kind: 'node.revise', nodeId: first.id, expectedRevision: 1, data: { title: 'moved' } });
  assert.equal(moved.revision, 2);
  assert.deepEqual(gate.submit(command), first, 'replay returns the original revision, not the newer head');
  assert.equal(graph.getNode(first.id).revision, 2);
  assert.deepEqual(gate.submit({ ...normalized, actor: null, reason: null }), second);
  assert.deepEqual(tableCounts(store), { gam_nodes: 2, gam_node_revisions: 3, gam_edges: 0, gam_outbox: 3, write_commands: 2 });

  const edgeCommand = { kind: 'edge.create', fromId: first.id, relation: 'links', toId: second.id, commandId: 'cmd-edge' };
  const edge = gate.submit(edgeCommand);
  const afterEdge = tableCounts(store);
  assert.deepEqual(afterEdge, { gam_nodes: 2, gam_node_revisions: 3, gam_edges: 1, gam_outbox: 4, write_commands: 3 });
  assert.deepEqual(gate.submit(edgeCommand), edge);
  assert.throws(() => gate.submit({ ...edgeCommand, relation: 'other' }), gateError('WRITE_COMMAND_ID_CONFLICT'));
  assert.deepEqual(tableCounts(store), afterEdge);

  const listed = gate.listCommands();
  assert.equal(listed.length, 3);
  assert.deepEqual(listed.map((entry) => entry.commandId).sort(), ['cmd-create', 'cmd-edge', 'cmd-normalized']);
  for (const entry of listed) {
    assert.deepEqual(Object.keys(entry).sort(), ['actor', 'commandId', 'createdAt', 'kind', 'reason', 'requestHash']);
    assert.equal('result' in entry, false);
  }

  record.result.data.title = 'mutated';
  record.actor = 'mutated';
  first.data.title = 'mutated';
  listed[0].kind = 'mutated';
  assert.equal(gate.getCommand('cmd-create').actor, 'tester');
  assert.equal(gate.getCommand('cmd-create').result.data.title, 'Hello');
  assert.equal(gate.submit(command).data.title, 'Hello');
  assert.equal(gate.listCommands()[0].kind === 'mutated', false);
});

test('commands without commandId and distinct commandIds are not deduplicated; failed commands do not consume an id', (t) => {
  const { store, schemas, graph, gate } = setup(t);
  const a = gate.submit(CREATE);
  const b = gate.submit(CREATE);
  assert.notEqual(a.id, b.id);
  assert.deepEqual(tableCounts(store), { gam_nodes: 2, gam_node_revisions: 2, gam_edges: 0, gam_outbox: 2, write_commands: 0 });

  const c = gate.submit({ ...CREATE, commandId: 'same-a' });
  const d = gate.submit({ ...CREATE, commandId: 'same-b' });
  assert.notEqual(c.id, d.id);
  assert.deepEqual(tableCounts(store), { gam_nodes: 4, gam_node_revisions: 4, gam_edges: 0, gam_outbox: 4, write_commands: 2 });

  assert.throws(() => gate.submit({ kind: 'node.create', typeId: 'adv.later', schemaVersion: 1, data: { x: 'ok' }, commandId: 'retry-schema' }), schemaNotFound);
  assert.deepEqual(tableCounts(store), { gam_nodes: 4, gam_node_revisions: 4, gam_edges: 0, gam_outbox: 4, write_commands: 2 });
  assert.equal(gate.getCommand('retry-schema'), undefined);
  schemas.register({
    typeId: 'adv.later', schemaVersion: 1, owner: 'tests',
    schema: { type: 'object', required: ['x'], properties: { x: { type: 'string' } } },
  });
  const later = gate.submit({ kind: 'node.create', typeId: 'adv.later', schemaVersion: 1, data: { x: 'ok' }, commandId: 'retry-schema' });
  assert.equal(later.typeId, 'adv.later');
  assert.equal(tableCounts(store).write_commands, 3);

  assert.throws(() => gate.submit({ ...CREATE, data: { body: 'no title' }, commandId: 'retry-validation' }), gateError('WRITE_VALIDATION_FAILED'));
  assert.equal(gate.getCommand('retry-validation'), undefined);
  const validated = gate.submit({ ...CREATE, data: { title: 'valid' }, commandId: 'retry-validation' });
  assert.equal(validated.revision, 1);
  assert.equal(tableCounts(store).write_commands, 4);

  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: 'fixed-node', expectedRevision: 1, data: { title: 'rev' }, commandId: 'retry-revise' }), gateError('WRITE_UNKNOWN_NODE'));
  assert.equal(gate.getCommand('retry-revise'), undefined);
  graph.createNode({ typeId: 'adv.note', schemaVersion: 1, state: 'draft', data: { title: 'seed' }, id: 'fixed-node' });
  const fixed = gate.submit({ kind: 'node.revise', nodeId: 'fixed-node', expectedRevision: 1, data: { title: 'rev' }, commandId: 'retry-revise' });
  assert.equal(fixed.revision, 2);
  assert.equal(fixed.state, 'draft');
  assert.deepEqual(tableCounts(store), { gam_nodes: 7, gam_node_revisions: 8, gam_edges: 0, gam_outbox: 8, write_commands: 5 });
});

test('getCommand metadata and listCommands expose only committed command rows and are unchanged by failures', (t) => {
  const { store, gate } = setup(t);
  const node = gate.submit({ ...CREATE, commandId: 'one', actor: 'alice', reason: 'why' });
  assert.deepEqual(gate.getCommand('one').result, node);
  assert.equal(gate.getCommand('one').actor, 'alice');
  assert.equal(gate.getCommand('one').reason, 'why');
  assert.equal(gate.getCommand('not-there'), undefined);
  assert.deepEqual(gate.listCommands().map((entry) => entry.commandId), ['one']);

  assert.throws(() => gate.submit({ ...CREATE, data: { body: 'bad' }, commandId: 'one' }), gateError('WRITE_COMMAND_ID_CONFLICT'));
  assert.throws(() => gate.submit({ ...CREATE, data: { body: 'bad' }, commandId: 'failed-validation' }), gateError('WRITE_VALIDATION_FAILED'));
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: 'missing', expectedRevision: 1, data: { title: 'x' }, commandId: 'failed-node' }), gateError('WRITE_UNKNOWN_NODE'));
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 1, toState: 'retired', commandId: 'failed-transition' }), gateError('WRITE_TRANSITION_DENIED'));
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 9, data: { title: 'x' }, commandId: 'failed-stale' }), gateError('WRITE_REVISION_CONFLICT'));
  assert.throws(() => gate.submit({ ...CREATE, commandId: 'failed-malformed', extra: 1 }), gateError('WRITE_COMMAND_INVALID'));

  assert.deepEqual(gate.listCommands().map((entry) => entry.commandId), ['one']);
  assert.equal(gate.getCommand('failed-validation'), undefined);
  assert.equal(gate.getCommand('failed-node'), undefined);
  assert.equal(gate.getCommand('failed-transition'), undefined);
  assert.equal(gate.getCommand('failed-stale'), undefined);
  assert.equal(gate.getCommand('failed-malformed'), undefined);
  assert.equal(store.get('SELECT count(*) AS n FROM write_commands').n, 1);
  assert.equal(store.get('SELECT command_id FROM write_commands').command_id, 'one');
});

test('reopen: data, outbox and command log persist; replay needs no schema; new writes fail closed until the schema is re-registered', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k2-gate-adv-reopen-'));
  let store = new SqliteStore({ dataRoot: root });
  t.after(() => {
    try { store.close(); } catch { /* already closed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  let schemas = new SchemaRegistry();
  schemas.register(NOTE);
  let graph = new GamGraph(store);
  graph.ensureSchema();
  store.migrate([WRITE_GATE_MIGRATION]);
  let gate = new WriteGate({ store, schemas, graph });
  const created = gate.submit({ ...CREATE, commandId: 'persist-create' });
  const revised = gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 1, data: { title: 'v2' }, commandId: 'persist-revise' });
  const transitioned = gate.submit({ kind: 'node.transition', nodeId: created.id, expectedRevision: 2, toState: 'active', commandId: 'persist-transition' });
  const beforeCounts = tableCounts(store);
  const beforeOutbox = graph.listOutbox();
  store.close();

  store = new SqliteStore({ dataRoot: root });
  graph = new GamGraph(store);
  assert.deepEqual(graph.ensureSchema(), { applied: [], skipped: [1] });
  schemas = new SchemaRegistry();
  gate = new WriteGate({ store, schemas, graph });

  assert.equal(gate.getCommand('persist-create').kind, 'node.create');
  assert.deepEqual(gate.getCommand('persist-revise').result, revised);
  assert.deepEqual(gate.getCommand('persist-transition').result, transitioned);
  assert.deepEqual(gate.listCommands().map((entry) => entry.commandId).sort(), ['persist-create', 'persist-revise', 'persist-transition']);
  assert.deepEqual(gate.submit({ ...CREATE, commandId: 'persist-create' }), created, 'replay must work without a re-registered schema');
  assert.deepEqual(gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 1, data: { title: 'v2' }, commandId: 'persist-revise' }), revised);
  assert.deepEqual(gate.submit({ kind: 'node.transition', nodeId: created.id, expectedRevision: 2, toState: 'active', commandId: 'persist-transition' }), transitioned);
  assert.deepEqual(tableCounts(store), beforeCounts);
  assert.deepEqual(graph.getNode(created.id), transitioned);
  assert.deepEqual(graph.listOutbox(), beforeOutbox);
  assert.deepEqual(graph.listRevisions(created.id).map((revision) => revision.revision), [1, 2, 3]);

  assert.throws(() => gate.submit({ kind: 'node.create', typeId: 'adv.note', schemaVersion: 1, data: { title: 'new' } }), schemaNotFound);
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 3, data: { title: 'v3' } }), schemaNotFound);
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: created.id, expectedRevision: 3, toState: 'retired' }), schemaNotFound);
  assert.deepEqual(tableCounts(store), beforeCounts);
  assert.deepEqual(graph.getNode(created.id), transitioned);

  schemas.register(NOTE);
  const next = gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 3, data: { title: 'v3' } });
  assert.equal(next.revision, 4);
  assert.equal(next.state, 'active');
  assert.equal(next.data.title, 'v3');
  assert.equal(tableCounts(store).write_commands, 3, 'commands without commandId are not logged');
  assert.equal(tableCounts(store).gam_outbox, 4);
});

test('kernel DI: writeGatePlugin waits for all three injected services, assembles, and re-mounts after dispose', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k2-gate-adv-kernel-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  assert.equal(schemaRegistryPlugin.name, 'schema-registry');
  assert.equal(gamGraphPlugin.name, 'gam-graph');
  assert.equal(writeGatePlugin.name, 'write-gate');
  assert.equal(schemaRegistryPlugin.inject, undefined);
  assert.deepEqual(gamGraphPlugin.inject, ['sqliteStore']);
  assert.deepEqual(writeGatePlugin.inject, ['sqliteStore', 'schemaRegistry', 'gamGraph']);
  assert.equal(SCHEMA_REGISTRY_SERVICE, 'schemaRegistry');
  assert.equal(GAM_GRAPH_SERVICE, 'gamGraph');
  assert.equal(WRITE_GATE_SERVICE, 'writeGate');

  const gateHandle = kernel.plugin(writeGatePlugin);
  assert.equal(gateHandle.state, 'pending');
  const sqliteHandle = kernel.plugin(sqliteStorePlugin, { dataRoot: root });
  await sqliteHandle.whenReady();
  assert.equal(gateHandle.state, 'pending', 'writeGate must wait for schemaRegistry');
  const registryHandle = kernel.plugin(schemaRegistryPlugin);
  await registryHandle.whenReady();
  assert.equal(gateHandle.state, 'pending', 'writeGate must wait for gamGraph');
  const graphHandle = kernel.plugin(gamGraphPlugin);
  await graphHandle.whenReady();
  await gateHandle.whenReady();
  assert.equal(gateHandle.state, 'active');

  const store = kernel.ctx.get('sqliteStore');
  const schemas = kernel.ctx.get(SCHEMA_REGISTRY_SERVICE);
  const graph = kernel.ctx.get(GAM_GRAPH_SERVICE);
  const gate = kernel.ctx.get(WRITE_GATE_SERVICE);
  assert.ok(schemas instanceof SchemaRegistry);
  assert.ok(graph instanceof GamGraph);
  assert.ok(gate instanceof WriteGate);
  assert.deepEqual(store.all('SELECT version, name FROM schema_migrations ORDER BY version'), [
    { version: 1, name: 'gam-core-v0' }, { version: 2, name: 'write-gate-v0' },
  ]);
  schemas.register(NOTE);
  const created = gate.submit({ ...CREATE, commandId: 'kernel-cmd' });
  assert.equal(created.state, 'draft');
  const revised = gate.submit({ kind: 'node.revise', nodeId: created.id, expectedRevision: 1, data: { title: 'kernel v2' } });
  assert.equal(revised.revision, 2);
  assert.deepEqual(graph.getNode(created.id), revised);
  const beforeDispose = tableCounts(store);

  await gateHandle.dispose();
  assert.equal(kernel.ctx.get(WRITE_GATE_SERVICE), undefined);
  assert.equal(gateHandle.state, 'stopped');
  assert.equal(kernel.ctx.get(GAM_GRAPH_SERVICE), graph, 'disposing write-gate must not dispose gamGraph');
  assert.equal(kernel.ctx.get(SCHEMA_REGISTRY_SERVICE), schemas, 'disposing write-gate must not dispose schemaRegistry');
  const health = kernel.health.snapshot();
  assert.equal(health.find((entry) => entry.name === 'write-gate').state, 'stopped');
  assert.equal(health.find((entry) => entry.name === 'gam-graph').state, 'active');
  assert.equal(health.find((entry) => entry.name === 'schema-registry').state, 'active');

  const remounted = kernel.plugin(writeGatePlugin);
  await remounted.whenReady();
  const gate2 = kernel.ctx.get(WRITE_GATE_SERVICE);
  assert.ok(gate2 instanceof WriteGate);
  assert.notEqual(gate2, gate);
  assert.deepEqual(gate2.submit({ ...CREATE, commandId: 'kernel-cmd' }), created, 'replay after re-mount uses the durable command log');
  assert.deepEqual(tableCounts(store), beforeDispose);
  assert.deepEqual(gate2.getCommand('kernel-cmd').result, created);

  await kernel.dispose();
  assert.equal(kernel.ctx.get(WRITE_GATE_SERVICE), undefined);
  assert.equal(kernel.ctx.get(GAM_GRAPH_SERVICE), undefined);
  assert.equal(kernel.ctx.get(SCHEMA_REGISTRY_SERVICE), undefined);
  assert.equal(store.isOpen, false, 'sqliteStore plugin owns closing the store on dispose');
});
