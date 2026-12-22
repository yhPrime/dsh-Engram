// plan: adversarial contract tests for the K2 GAM graph core: SQL constraints, failed-write rollback,
// outbox ordering and payloads, reopen, malformed input and migration v1.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SqliteStore } from '../../sqlite-store/src/index.js';
import { GamGraph, GamGraphError, GAM_CORE_MIGRATION } from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const CREATE = {
  typeId: 'adv.note', schemaVersion: 1, state: 'candidate',
  data: { title: 'Hello', body: 'world', tags: ['a'] }, actor: 'tester', reason: 'first',
};

function graphError(code) { return (error) => error instanceof GamGraphError && error.code === code; }
function count(store, table) { return store.get('SELECT count(*) AS n FROM ' + table).n; }
function columns(store, table) { return store.all('PRAGMA table_info(' + table + ')').map((row) => row.name); }

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k2-graph-adv-'));
  const store = new SqliteStore({ dataRoot: root });
  const graph = new GamGraph(store);
  graph.ensureSchema();
  t.after(() => {
    try { store.close(); } catch { /* already closed in a test */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return { root, store, graph };
}

test('migration v1 creates the documented tables, columns, foreign keys and indexes; checksum locks the SQL and the ledger names it', (t) => {
  const { store, graph } = setup(t);
  assert.equal(GAM_CORE_MIGRATION.version, 1);
  assert.equal(GAM_CORE_MIGRATION.name, 'gam-core-v0');
  assert.ok(Object.isFrozen(GAM_CORE_MIGRATION));
  assert.equal(typeof GAM_CORE_MIGRATION.sql, 'string');
  for (const table of ['gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_outbox']) {
    assert.match(GAM_CORE_MIGRATION.sql, new RegExp('CREATE TABLE IF NOT EXISTS ' + table));
  }
  const row = store.get('SELECT version, name, checksum, applied_at FROM schema_migrations WHERE version = 1');
  assert.equal(row.name, 'gam-core-v0');
  assert.equal(row.checksum, createHash('sha256').update(GAM_CORE_MIGRATION.sql, 'utf8').digest('hex'));
  assert.equal(typeof row.applied_at, 'string');
  assert.deepEqual(graph.ensureSchema(), { applied: [], skipped: [1] }, 'ensureSchema must be idempotent');

  assert.deepEqual(columns(store, 'gam_nodes'), ['id', 'type_id', 'schema_version', 'revision', 'state', 'created_at', 'updated_at']);
  assert.deepEqual(columns(store, 'gam_node_revisions'), ['node_id', 'revision', 'type_id', 'schema_version', 'state', 'data_json', 'actor', 'reason', 'created_at']);
  assert.deepEqual(columns(store, 'gam_edges'), ['id', 'from_id', 'relation', 'to_id', 'created_at', 'actor']);
  assert.deepEqual(columns(store, 'gam_outbox'), ['id', 'event_type', 'subject_id', 'revision', 'payload_json', 'created_at', 'processed_at']);

  const fk = (table) => store.all('PRAGMA foreign_key_list(' + table + ')').map((r) => [r.table, r.from, r.to]).sort();
  assert.deepEqual(fk('gam_node_revisions'), [['gam_nodes', 'node_id', 'id']]);
  assert.deepEqual(fk('gam_edges'), [['gam_nodes', 'from_id', 'id'], ['gam_nodes', 'to_id', 'id']].sort());
  const indexes = store.all("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'gam_%' ORDER BY name").map((r) => r.name);
  assert.deepEqual(indexes, ['gam_edges_from', 'gam_edges_to', 'gam_nodes_type_state', 'gam_outbox_pending']);

  assert.throws(
    () => store.migrate([{ ...GAM_CORE_MIGRATION, sql: GAM_CORE_MIGRATION.sql + '\n-- drift' }]),
    (error) => error && error.code === 'MIGRATION_CHECKSUM_MISMATCH',
    'an applied migration with different SQL must not be accepted',
  );
  assert.equal(store.get('SELECT count(*) AS n FROM schema_migrations').n, 1);

  const ledger = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'architecture', 'migration-ledger.md'), 'utf8');
  assert.match(ledger, /^\|\s*1\s*\|\s*gam-core-v0\s*\|\s*gam-graph\s*\|/m, 'v1 must be recorded in the migration ledger');
});

test('SQL constraints backstop the API: not-null, check, foreign key, primary and unique constraints reject bypasses', (t) => {
  const { store, graph } = setup(t);
  const a = graph.createNode(CREATE);
  const b = graph.createNode({ ...CREATE, data: { title: 'b' } });
  graph.addEdge({ fromId: a.id, relation: 'r', toId: b.id });
  const before = { nodes: count(store, 'gam_nodes'), revisions: count(store, 'gam_node_revisions'), edges: count(store, 'gam_edges'), outbox: count(store, 'gam_outbox') };

  assert.throws(() => store.run("INSERT INTO gam_nodes (id,type_id,schema_version,revision,state,created_at,updated_at) VALUES ('bad','t',1,0,'s','t','t')"), /CHECK constraint failed: revision >= 1/);
  assert.throws(() => store.run("INSERT INTO gam_nodes (id,type_id,schema_version,revision,state,created_at,updated_at) VALUES (?, 't', 1, 1, 's', 't', 't')", a.id), /UNIQUE constraint failed: gam_nodes\.id/);
  assert.throws(() => store.run("INSERT INTO gam_nodes (id,type_id,schema_version,revision,state,created_at,updated_at) VALUES ('null-type',NULL,1,1,'s','t','t')"), /NOT NULL constraint failed: gam_nodes\.type_id/);
  assert.throws(() => store.run("INSERT INTO gam_nodes (id,type_id,schema_version,revision,state,created_at,updated_at) VALUES ('null-rev','t',1,NULL,'s','t','t')"), /NOT NULL constraint failed: gam_nodes\.revision/);

  assert.throws(() => store.run("INSERT INTO gam_node_revisions (node_id,revision,type_id,schema_version,state,data_json,created_at) VALUES ('ghost-node',1,'t',1,'s','{}','t')"), /FOREIGN KEY constraint failed/);
  assert.throws(() => store.run("INSERT INTO gam_node_revisions (node_id,revision,type_id,schema_version,state,data_json,created_at) VALUES (?,0,'t',1,'s','{}','t')", a.id), /CHECK constraint failed: revision >= 1/);
  assert.throws(() => store.run("INSERT INTO gam_node_revisions (node_id,revision,type_id,schema_version,state,data_json,created_at) VALUES (?,1,'t',1,'s','{}','t')", a.id), /UNIQUE constraint failed: gam_node_revisions\.node_id/);
  assert.throws(() => store.run("INSERT INTO gam_node_revisions (node_id,revision,type_id,schema_version,state,data_json,created_at) VALUES (?,2,'t',1,'s',NULL,'t')", a.id), /NOT NULL constraint failed: gam_node_revisions\.data_json/);

  assert.throws(() => store.run("INSERT INTO gam_edges (id,from_id,relation,to_id,created_at) VALUES ('e-ghost-from','ghost','r',?,'t')", b.id), /FOREIGN KEY constraint failed/);
  assert.throws(() => store.run("INSERT INTO gam_edges (id,from_id,relation,to_id,created_at) VALUES ('e-ghost-to',?,'r','ghost','t')", a.id), /FOREIGN KEY constraint failed/);
  assert.throws(() => store.run("INSERT INTO gam_edges (id,from_id,relation,to_id,created_at) VALUES ('e-dup',?,?,?,'t')", a.id, 'r', b.id), /UNIQUE constraint failed: gam_edges\.from_id/);
  assert.throws(() => store.run("INSERT INTO gam_edges (id,from_id,relation,to_id,created_at) VALUES (?,?,?,?,'t')", store.get('SELECT id FROM gam_edges').id, a.id, 'r2', b.id), /UNIQUE constraint failed: gam_edges\.id/);
  assert.throws(() => store.run("INSERT INTO gam_edges (id,from_id,relation,to_id,created_at) VALUES ('e-null-rel',?,NULL,?,'t')", a.id, b.id), /NOT NULL constraint failed: gam_edges\.relation/);

  assert.throws(() => store.run("INSERT INTO gam_outbox (event_type,subject_id,revision,payload_json,created_at) VALUES ('x','s',1,NULL,'t')"), /NOT NULL constraint failed: gam_outbox\.payload_json/);
  assert.throws(() => store.run("INSERT INTO gam_outbox (event_type,subject_id,revision,payload_json,created_at) VALUES (NULL,'s',1,'{}','t')"), /NOT NULL constraint failed: gam_outbox\.event_type/);

  assert.deepEqual({ nodes: count(store, 'gam_nodes'), revisions: count(store, 'gam_node_revisions'), edges: count(store, 'gam_edges'), outbox: count(store, 'gam_outbox') }, before);
});

test('malformed options and filters are rejected and filter strings are parameterized, never SQL', (t) => {
  const { store, graph } = setup(t);
  const a = graph.createNode(CREATE);
  assert.throws(() => graph.listNodes(null), graphError('GAM_INVALID_ARGUMENT'));
  assert.throws(() => graph.listNodes([]), graphError('GAM_INVALID_ARGUMENT'));
  assert.throws(() => graph.listNodes('x'), graphError('GAM_INVALID_ARGUMENT'));
  for (const options of [
    { typeId: '' }, { typeId: '   ' }, { typeId: 5 }, { state: '' }, { state: 5 },
    { limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: '1' }, { limit: NaN }, { limit: Infinity },
    { offset: -1 }, { offset: 1.5 }, { offset: '1' }, { offset: null },
  ]) {
    assert.throws(() => graph.listNodes(options), graphError('GAM_INVALID_ARGUMENT'), JSON.stringify(options));
  }
  assert.throws(() => graph.listEdges(null), graphError('GAM_INVALID_ARGUMENT'));
  assert.throws(() => graph.listEdges([]), graphError('GAM_INVALID_ARGUMENT'));
  for (const options of [{ fromId: '' }, { fromId: ' ' }, { fromId: 1 }, { toId: '' }, { relation: '' }, { relation: 5 }]) {
    assert.throws(() => graph.listEdges(options), graphError('GAM_INVALID_ARGUMENT'), JSON.stringify(options));
  }
  assert.throws(() => graph.listOutbox(null), graphError('GAM_INVALID_ARGUMENT'));
  assert.throws(() => graph.listOutbox([]), graphError('GAM_INVALID_ARGUMENT'));
  for (const options of [
    { pendingOnly: 'true' }, { pendingOnly: 1 }, { afterId: -1 }, { afterId: 1.5 }, { afterId: '1' }, { afterId: null },
    { limit: 0 }, { limit: -1 }, { limit: 1.5 }, { limit: '1' },
  ]) {
    assert.throws(() => graph.listOutbox(options), graphError('GAM_INVALID_ARGUMENT'), JSON.stringify(options));
  }
  for (const id of ['', '   ', 5, null, undefined, {}]) {
    assert.throws(() => graph.getNode(id), graphError('GAM_INVALID_ARGUMENT'), 'getNode ' + String(id));
    assert.throws(() => graph.listRevisions(id), graphError('GAM_INVALID_ARGUMENT'), 'listRevisions ' + String(id));
  }

  const injected = "x' OR '1'='1";
  assert.deepEqual(graph.listNodes({ typeId: injected }), []);
  assert.deepEqual(graph.listNodes({ state: injected }), []);
  assert.deepEqual(graph.listEdges({ relation: injected }), []);
  assert.equal(graph.listNodes().length, 1);
  assert.equal(graph.listNodes({ typeId: a.typeId })[0].id, a.id);
  assert.equal(store.get('SELECT count(*) AS n FROM gam_nodes').n, 1);
  assert.equal(graph.listNodes({ limit: 1, offset: 99 }).length, 0);
  assert.deepEqual(graph.listOutbox({ afterId: 999999 }), []);
  assert.equal(graph.listNodes().length, 1, 'injection-looking filters must not drop or duplicate rows');
});

test('createNode rejects duplicate ids, malformed input and unserializable data without partial rows and rolls back outbox failures', (t) => {
  const { store, graph } = setup(t);
  const first = graph.createNode({ ...CREATE, id: 'fixed-node' });
  const snapshot = () => ({ nodes: count(store, 'gam_nodes'), revisions: count(store, 'gam_node_revisions'), outbox: count(store, 'gam_outbox') });
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 1, outbox: 1 });

  assert.throws(() => graph.createNode({ ...CREATE, id: 'fixed-node', data: { title: 'replacement' } }), graphError('GAM_NODE_EXISTS'));
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 1, outbox: 1 });
  assert.deepEqual(graph.getNode('fixed-node'), first);

  const circular = {}; circular.self = circular;
  for (const data of [circular, 1n, () => {}, Symbol('x'), undefined, { toJSON() { return undefined; } }, { toJSON() { throw new Error('boom'); } }]) {
    assert.throws(() => graph.createNode({ ...CREATE, data }), graphError('GAM_DATA_INVALID'), typeof data);
    assert.deepEqual(snapshot(), { nodes: 1, revisions: 1, outbox: 1 });
  }
  const withoutData = { ...CREATE }; delete withoutData.data;
  assert.throws(() => graph.createNode(withoutData), graphError('GAM_INVALID_ARGUMENT'));
  const badInputs = [
    null, undefined, [], 'create', 5,
    { ...CREATE, typeId: '' }, { ...CREATE, typeId: '  ' }, { ...CREATE, typeId: 5 },
    { ...CREATE, schemaVersion: 0 }, { ...CREATE, schemaVersion: 1.5 }, { ...CREATE, schemaVersion: '1' }, { ...CREATE, schemaVersion: null },
    { ...CREATE, state: '' }, { ...CREATE, state: '  ' }, { ...CREATE, state: null }, { ...CREATE, state: 5 },
    { ...CREATE, id: '' }, { ...CREATE, id: '  ' }, { ...CREATE, id: 5 },
    { ...CREATE, actor: 5 }, { ...CREATE, actor: {} }, { ...CREATE, actor: [] }, { ...CREATE, reason: false }, { ...CREATE, reason: 7n },
  ];
  for (const input of badInputs) {
    assert.throws(() => graph.createNode(input), graphError('GAM_INVALID_ARGUMENT'), 'bad createNode input');
    assert.deepEqual(snapshot(), { nodes: 1, revisions: 1, outbox: 1 });
  }
  assert.throws(() => graph.createNode(new (class { constructor() { Object.assign(this, CREATE); } })()), graphError('GAM_INVALID_ARGUMENT'));

  store.exec("CREATE TRIGGER adv_fail_created BEFORE INSERT ON gam_outbox WHEN NEW.event_type = 'node.created' BEGIN SELECT RAISE(ABORT, 'forced outbox failure'); END");
  assert.throws(() => graph.createNode({ ...CREATE, id: 'rollback' }), /forced outbox failure/);
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 1, outbox: 1 });
  assert.equal(graph.getNode('rollback'), undefined);
  store.exec('DROP TRIGGER adv_fail_created');
  const ok = graph.createNode({ ...CREATE, id: 'rollback' });
  assert.equal(ok.revision, 1);
  assert.deepEqual(snapshot(), { nodes: 2, revisions: 2, outbox: 2 });
});

test('revise and transition roll back head updates, revisions and outbox when a later statement fails', (t) => {
  const { store, graph } = setup(t);
  const node = graph.createNode({ ...CREATE, id: 'n1' });
  const snapshot = () => ({ nodes: count(store, 'gam_nodes'), revisions: count(store, 'gam_node_revisions'), outbox: count(store, 'gam_outbox') });
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 1, outbox: 1 });

  store.exec("CREATE TRIGGER adv_fail_revised BEFORE INSERT ON gam_outbox WHEN NEW.event_type = 'node.revised' BEGIN SELECT RAISE(ABORT, 'forced revised outbox'); END");
  assert.throws(() => graph.reviseNode({ nodeId: 'n1', expectedRevision: 1, data: { title: 'v2' } }), /forced revised outbox/);
  assert.deepEqual(graph.getNode('n1'), node);
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 1, outbox: 1 });
  store.exec('DROP TRIGGER adv_fail_revised');

  store.exec('CREATE TRIGGER adv_fail_rev2 BEFORE INSERT ON gam_node_revisions WHEN NEW.revision = 2 BEGIN SELECT RAISE(ABORT, \'forced revision insert\'); END');
  assert.throws(() => graph.reviseNode({ nodeId: 'n1', expectedRevision: 1, data: { title: 'v2' } }), /forced revision insert/);
  assert.deepEqual(graph.getNode('n1'), node);
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 1, outbox: 1 });
  store.exec('DROP TRIGGER adv_fail_rev2');

  const r2 = graph.reviseNode({ nodeId: 'n1', expectedRevision: 1, data: { title: 'v2' }, actor: 'editor' });
  assert.equal(r2.revision, 2);
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 2, outbox: 2 });

  store.exec("CREATE TRIGGER adv_fail_transitioned BEFORE INSERT ON gam_outbox WHEN NEW.event_type = 'node.transitioned' BEGIN SELECT RAISE(ABORT, 'forced transition outbox'); END");
  assert.throws(() => graph.transitionNode({ nodeId: 'n1', expectedRevision: 2, toState: 'active' }), /forced transition outbox/);
  assert.deepEqual(graph.getNode('n1'), r2);
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 2, outbox: 2 });
  store.exec('DROP TRIGGER adv_fail_transitioned');

  store.exec('CREATE TRIGGER adv_fail_rev3 BEFORE INSERT ON gam_node_revisions WHEN NEW.revision = 3 BEGIN SELECT RAISE(ABORT, \'forced revision 3\'); END');
  assert.throws(() => graph.transitionNode({ nodeId: 'n1', expectedRevision: 2, toState: 'active' }), /forced revision 3/);
  assert.deepEqual(graph.getNode('n1'), r2);
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 2, outbox: 2 });
  store.exec('DROP TRIGGER adv_fail_rev3');

  const r3 = graph.transitionNode({ nodeId: 'n1', expectedRevision: 2, toState: 'active', actor: 'reviewer' });
  assert.equal(r3.revision, 3);
  assert.equal(r3.state, 'active');
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 3, outbox: 3 });

  // Stale and missing writes also leave the head, revisions and outbox untouched.
  assert.throws(() => graph.reviseNode({ nodeId: 'n1', expectedRevision: 1, data: { title: 'stale' } }), graphError('GAM_REVISION_CONFLICT'));
  assert.throws(() => graph.transitionNode({ nodeId: 'n1', expectedRevision: 2, toState: 'retired' }), graphError('GAM_REVISION_CONFLICT'));
  assert.throws(() => graph.reviseNode({ nodeId: 'ghost', expectedRevision: 1, data: { title: 'x' } }), graphError('GAM_NODE_NOT_FOUND'));
  assert.throws(() => graph.transitionNode({ nodeId: 'ghost', expectedRevision: 1, toState: 'active' }), graphError('GAM_NODE_NOT_FOUND'));
  assert.throws(() => graph.reviseNode({ nodeId: 'n1', expectedRevision: 3, data: 1n }), graphError('GAM_DATA_INVALID'));
  assert.throws(() => graph.reviseNode({ nodeId: 'n1', expectedRevision: 3, data: undefined }), graphError('GAM_DATA_INVALID'));
  assert.throws(() => graph.reviseNode({ nodeId: 'n1', expectedRevision: 3 }), graphError('GAM_INVALID_ARGUMENT'));
  assert.throws(() => graph.reviseNode({ nodeId: 'n1', expectedRevision: 0, data: { title: 'x' } }), graphError('GAM_INVALID_ARGUMENT'));
  assert.throws(() => graph.reviseNode({ nodeId: '', expectedRevision: 3, data: { title: 'x' } }), graphError('GAM_INVALID_ARGUMENT'));
  assert.throws(() => graph.transitionNode({ nodeId: 'n1', expectedRevision: 3, toState: '' }), graphError('GAM_INVALID_ARGUMENT'));
  assert.throws(() => graph.transitionNode({ nodeId: 'n1', expectedRevision: '3', toState: 'active' }), graphError('GAM_INVALID_ARGUMENT'));
  assert.throws(() => graph.transitionNode({ nodeId: 'n1', expectedRevision: 3, toState: '  ' }), graphError('GAM_INVALID_ARGUMENT'));
  for (const input of [null, undefined, [], 'x']) {
    assert.throws(() => graph.reviseNode(input), graphError('GAM_INVALID_ARGUMENT'));
    assert.throws(() => graph.transitionNode(input), graphError('GAM_INVALID_ARGUMENT'));
  }
  assert.deepEqual(graph.getNode('n1'), r3);
  assert.deepEqual(snapshot(), { nodes: 1, revisions: 3, outbox: 3 });
});

test('revisions preserve every historical snapshot and all read results are detached copies', (t) => {
  const { graph } = setup(t);
  const inputData = { title: 'original', body: 'first', tags: ['a'] };
  const node = graph.createNode({ ...CREATE, data: inputData });
  inputData.title = 'mutated input';
  assert.equal(graph.getNode(node.id).data.title, 'original', 'caller mutation after create must not change stored data');

  const revised = graph.reviseNode({ nodeId: node.id, expectedRevision: 1, data: { title: 'second', body: 'two', tags: ['b'] }, actor: 'editor', reason: 'edit' });
  const transitioned = graph.transitionNode({ nodeId: node.id, expectedRevision: 2, toState: 'active', actor: 'reviewer', reason: 'approve' });
  assert.equal(revised.revision, 2);
  assert.equal(revised.state, 'candidate');
  assert.equal(transitioned.revision, 3);
  assert.equal(transitioned.state, 'active');
  assert.deepEqual(transitioned.data, revised.data);

  const revisions = graph.listRevisions(node.id);
  assert.equal(revisions.length, 3);
  assert.deepEqual(revisions.map((r) => r.revision), [1, 2, 3]);
  assert.deepEqual(revisions.map((r) => r.state), ['candidate', 'candidate', 'active']);
  assert.deepEqual(revisions.map((r) => r.data), [
    { title: 'original', body: 'first', tags: ['a'] },
    { title: 'second', body: 'two', tags: ['b'] },
    { title: 'second', body: 'two', tags: ['b'] },
  ]);
  assert.deepEqual(revisions.map((r) => r.actor), ['tester', 'editor', 'reviewer']);
  assert.deepEqual(revisions.map((r) => r.reason), ['first', 'edit', 'approve']);
  assert.ok(revisions.every((r) => r.nodeId === node.id && r.typeId === 'adv.note' && r.schemaVersion === 1));
  assert.equal(revisions[0].data.title, 'original', 'old revision data must stay immutable');
  assert.deepEqual(graph.getNode(node.id), transitioned);

  const got = graph.getNode(node.id);
  got.data.title = 'caller mutation';
  got.state = 'mutated';
  got.revision = 99;
  revisions[0].data.title = 'mutated';
  graph.listRevisions(node.id).pop().data.body = 'mutated';
  assert.deepEqual(graph.getNode(node.id), transitioned);
  assert.deepEqual(graph.listRevisions(node.id)[0].data, { title: 'original', body: 'first', tags: ['a'] });

  const other = graph.createNode({ ...CREATE, data: { title: 'other' } });
  assert.equal(graph.listRevisions(other.id).length, 1, 'revisions are scoped to one node');
  assert.equal(graph.listRevisions(other.id)[0].revision, 1);
});

test('the graph surface has no update/delete API and rejects incompatible stores', (t) => {
  const { graph } = setup(t);
  assert.deepEqual(Object.getOwnPropertyNames(GamGraph.prototype).sort(), [
    'addEdge', 'constructor', 'createNode', 'ensureSchema', 'getNode', 'listEdges',
    'listNodes', 'listOutbox', 'listRevisions', 'reviseNode', 'transitionNode',
  ]);
  for (const name of Object.getOwnPropertyNames(GamGraph.prototype)) {
    assert.equal(/delete|remove|drop|update|purge|truncate/i.test(name), false, 'unexpected mutator: ' + name);
  }
  for (const name of ['deleteNode', 'updateNode', 'removeNode', 'deleteEdge', 'updateEdge', 'removeEdge', 'deleteRevision', 'updateRevision']) {
    assert.equal(name in graph, false, 'graph must not expose ' + name);
  }
  for (const bad of [null, undefined, {}, { transaction() {} }, { all() {} }, { transaction: 1, all() {} }, []]) {
    assert.throws(() => new GamGraph(bad), graphError('GAM_INVALID_STORE'), JSON.stringify(bad));
  }
});

test('outbox ordering, pagination, pending filter and payload summaries are exact for all four event types', (t) => {
  const { store, graph } = setup(t);
  const a = graph.createNode({ ...CREATE, id: 'a', data: { title: 'SECRET-A' } });
  graph.reviseNode({ nodeId: 'a', expectedRevision: 1, data: { title: 'SECRET-B' } });
  graph.transitionNode({ nodeId: 'a', expectedRevision: 2, toState: 'active' });
  graph.createNode({ ...CREATE, id: 'b', data: { title: 'SECRET-C' } });
  const edge = graph.addEdge({ fromId: 'a', relation: 'supports', toId: 'b', actor: 'linker' });

  const events = graph.listOutbox();
  assert.deepEqual(events.map((e) => e.eventType), ['node.created', 'node.revised', 'node.transitioned', 'node.created', 'edge.created']);
  assert.deepEqual(events.map((e) => e.revision), [1, 2, 3, 1, null]);
  assert.deepEqual(events.map((e) => e.subjectId), ['a', 'a', 'a', 'b', edge.id]);
  assert.deepEqual(events.map((e) => e.payload), [
    { typeId: 'adv.note', schemaVersion: 1, state: 'candidate' },
    { typeId: 'adv.note', schemaVersion: 1, state: 'candidate' },
    { fromState: 'candidate', toState: 'active', typeId: 'adv.note', schemaVersion: 1 },
    { typeId: 'adv.note', schemaVersion: 1, state: 'candidate' },
    { fromId: 'a', relation: 'supports', toId: 'b' },
  ]);
  for (const event of events) {
    assert.equal(event.processedAt, null);
    assert.equal(typeof event.createdAt, 'string');
    assert.equal(JSON.stringify(event.payload).includes('SECRET'), false, 'payload must not duplicate node data');
    assert.equal('data' in event.payload, false);
  }
  const ids = events.map((e) => e.id);
  assert.ok(ids.every((id, index) => Number.isInteger(id) && id > 0 && (index === 0 || id > ids[index - 1])), JSON.stringify(ids));

  const collected = [];
  let afterId = 0;
  for (;;) {
    const page = graph.listOutbox({ afterId, limit: 2 });
    if (page.length === 0) break;
    collected.push(...page.map((e) => e.id));
    afterId = page[page.length - 1].id;
  }
  assert.deepEqual(collected, ids, 'afterId/limit paging must visit every event exactly once in order');
  assert.deepEqual(graph.listOutbox({ afterId: ids[ids.length - 1] }), []);
  assert.deepEqual(graph.listOutbox({ afterId: 999999 }), []);
  assert.deepEqual(graph.listOutbox({ limit: 2 }).map((e) => e.id), ids.slice(0, 2));

  store.run('UPDATE gam_outbox SET processed_at = ? WHERE id = ?', '2026-01-01T00:00:00.000Z', ids[1]);
  store.run('UPDATE gam_outbox SET processed_at = ? WHERE id = ?', '2026-01-02T00:00:00.000Z', ids[3]);
  assert.deepEqual(graph.listOutbox({ pendingOnly: true }).map((e) => e.id), [ids[0], ids[2], ids[4]]);
  assert.deepEqual(graph.listOutbox({ pendingOnly: true, afterId: ids[2], limit: 1 }).map((e) => e.id), [ids[4]]);
  assert.equal(graph.listOutbox()[1].processedAt, '2026-01-01T00:00:00.000Z');
  assert.equal(graph.listOutbox()[0].processedAt, null);

  events[0].payload.state = 'hacked';
  assert.equal(graph.listOutbox()[0].payload.state, 'candidate', 'outbox payloads must be detached copies');
  const again = graph.addEdge({ fromId: 'a', relation: 'supports', toId: 'b', actor: 'someone-else' });
  assert.deepEqual(again, edge);
  assert.equal(graph.listOutbox().length, 5, 'deduplicated edges must not append another outbox event');
});

test('addEdge validates inputs and endpoints, dedupes semantic edges, allows self-edges and never leaks outbox rows on failure', (t) => {
  const { store, graph } = setup(t);
  const a = graph.createNode({ ...CREATE, id: 'a' });
  const b = graph.createNode({ ...CREATE, id: 'b' });
  const snapshot = () => ({ edges: count(store, 'gam_edges'), outbox: count(store, 'gam_outbox') });
  assert.deepEqual(snapshot(), { edges: 0, outbox: 2 });

  const badInputs = [
    null, undefined, [], 'edge', {},
    { fromId: 'a', relation: 'r' }, { toId: 'b', relation: 'r' }, { fromId: 'a', toId: 'b' },
    { fromId: '', relation: 'r', toId: 'b' }, { fromId: ' ', relation: 'r', toId: 'b' }, { fromId: 5, relation: 'r', toId: 'b' },
    { fromId: 'a', relation: '', toId: 'b' }, { fromId: 'a', relation: ' ', toId: 'b' }, { fromId: 'a', relation: null, toId: 'b' },
    { fromId: 'a', relation: 'r', toId: '' }, { fromId: 'a', relation: 'r', toId: 5 },
    { fromId: 'a', relation: 'r', toId: 'b', id: '' }, { fromId: 'a', relation: 'r', toId: 'b', id: ' ' },
    { fromId: 'a', relation: 'r', toId: 'b', actor: 7 }, { fromId: 'a', relation: 'r', toId: 'b', actor: {} },
  ];
  for (const input of badInputs) {
    assert.throws(() => graph.addEdge(input), graphError('GAM_INVALID_ARGUMENT'), JSON.stringify(input));
    assert.deepEqual(snapshot(), { edges: 0, outbox: 2 });
  }
  assert.throws(() => graph.addEdge({ fromId: 'ghost', relation: 'r', toId: 'b' }), graphError('GAM_NODE_NOT_FOUND'));
  assert.throws(() => graph.addEdge({ fromId: 'a', relation: 'r', toId: 'ghost' }), graphError('GAM_NODE_NOT_FOUND'));
  assert.throws(() => graph.addEdge({ fromId: 'a', relation: 'r', toId: 'ghost', id: 'would-be-id' }), graphError('GAM_NODE_NOT_FOUND'));
  assert.deepEqual(snapshot(), { edges: 0, outbox: 2 });

  const self = graph.addEdge({ fromId: 'a', relation: 'self', toId: 'a' });
  assert.equal(self.fromId, 'a');
  assert.equal(self.toId, 'a');
  assert.deepEqual(snapshot(), { edges: 1, outbox: 3 });
  const selfAgain = graph.addEdge({ fromId: 'a', relation: 'self', toId: 'a', actor: 'other' });
  assert.deepEqual(selfAgain, self);
  assert.equal(selfAgain.actor, null);
  assert.deepEqual(snapshot(), { edges: 1, outbox: 3 });

  const first = graph.addEdge({ fromId: 'a', relation: 'links', toId: 'b', id: 'edge-fixed', actor: 'alice' });
  assert.equal(first.id, 'edge-fixed');
  assert.equal(first.actor, 'alice');
  assert.deepEqual(snapshot(), { edges: 2, outbox: 4 });
  const duplicate = graph.addEdge({ fromId: 'a', relation: 'links', toId: 'b', actor: 'bob' });
  assert.deepEqual(duplicate, first, 'dedupe returns the existing edge, including its original actor');
  const withOtherId = graph.addEdge({ fromId: 'a', relation: 'links', toId: 'b', id: 'other-edge-id' });
  assert.equal(withOtherId.id, 'edge-fixed');
  assert.deepEqual(snapshot(), { edges: 2, outbox: 4 });
  assert.throws(() => graph.addEdge({ fromId: 'a', relation: 'other', toId: 'b', id: 'edge-fixed' }), graphError('GAM_EDGE_EXISTS'));
  assert.deepEqual(snapshot(), { edges: 2, outbox: 4 });

  assert.deepEqual(graph.listEdges({ fromId: 'a', relation: 'links', toId: 'b' }).map((e) => e.id), ['edge-fixed']);
  assert.deepEqual(graph.listEdges({ fromId: 'b' }), []);
  assert.deepEqual(graph.listEdges({ toId: 'b' }).map((e) => e.id), ['edge-fixed']);
  assert.deepEqual(graph.listEdges({ relation: 'self' }).map((e) => e.id), [self.id]);
  assert.deepEqual(graph.listEdges().map((e) => e.id).sort(), ['edge-fixed', self.id].sort());
  const edges = graph.listEdges();
  edges[0].relation = 'mutated';
  assert.notEqual(graph.listEdges()[0].relation, 'mutated', 'edges must be detached copies');
  assert.equal(graph.listEdges().every((e) => typeof e.createdAt === 'string' && typeof e.id === 'string'), true);
});

test('listNodes filters and stable offset/limit paging agree with the full ordered list', (t) => {
  const { graph } = setup(t);
  const typeA = [];
  for (let i = 0; i < 5; i += 1) {
    typeA.push(graph.createNode({ ...CREATE, typeId: 'adv.a', state: i % 2 === 0 ? 'candidate' : 'active', data: { i } }).id);
  }
  const extra = graph.createNode({ ...CREATE, typeId: 'adv.b', state: 'active', data: { i: 99 } }).id;
  const all = graph.listNodes().map((n) => n.id);
  assert.equal(all.length, 6);
  const paged = [];
  for (let offset = 0; offset < 6; offset += 2) {
    const page = graph.listNodes({ limit: 2, offset });
    assert.equal(page.length, 2);
    paged.push(...page.map((n) => n.id));
  }
  assert.deepEqual(paged, all, 'offset/limit must follow the same total order as the full list');
  assert.equal(new Set(paged).size, 6);
  assert.deepEqual(graph.listNodes({ typeId: 'adv.a' }).map((n) => n.id).sort(), [...typeA].sort());
  assert.deepEqual(
    graph.listNodes({ state: 'active' }).map((n) => n.id).sort(),
    [...typeA.filter((_, i) => i % 2 === 1), extra].sort(),
  );
  assert.deepEqual(graph.listNodes({ typeId: 'adv.a', state: 'active' }).map((n) => n.id).sort(), typeA.filter((_, i) => i % 2 === 1).sort());
  assert.deepEqual(graph.listNodes({ limit: 1, offset: 6 }), []);
  assert.equal(graph.listNodes({ offset: 5 }).length, 1);
  assert.equal(graph.listNodes({ limit: 1, offset: 0 }).length, 1);
  assert.deepEqual(graph.listNodes({ typeId: 'adv.none' }), []);
  assert.deepEqual(graph.listNodes({ state: 'adv.none' }), []);
});

test('data with an own __proto__ key round-trips as data without polluting Object.prototype', (t) => {
  const { graph } = setup(t);
  const data = JSON.parse('{"title":"proto","__proto__":{"polluted":true}}');
  const node = graph.createNode({ ...CREATE, data });
  const got = graph.getNode(node.id);
  assert.equal(Object.prototype.hasOwnProperty.call(got.data, '__proto__'), true);
  assert.deepEqual(got.data['__proto__'], { polluted: true });
  assert.equal(got.data.title, 'proto');
  assert.equal(Object.prototype.hasOwnProperty.call(graph.listRevisions(node.id)[0].data, '__proto__'), true);
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(JSON.stringify(got.data).includes('polluted'), true);
  assert.equal(JSON.stringify(node.data).includes('polluted'), true);
  assert.equal(graph.listNodes({ typeId: '__proto__' }).length, 0);
  assert.equal(graph.listNodes({ state: '__proto__' }).length, 0);
});

test('close and reopen keeps nodes, revisions, edges, outbox and SQL constraints; outbox ids continue increasing', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k2-graph-adv-reopen-'));
  let store = new SqliteStore({ dataRoot: root });
  t.after(() => {
    try { store.close(); } catch { /* already closed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  let graph = new GamGraph(store);
  graph.ensureSchema();
  const a = graph.createNode({ ...CREATE, id: 'a' });
  const revised = graph.reviseNode({ nodeId: 'a', expectedRevision: 1, data: { title: 'durable' }, actor: 'editor' });
  const b = graph.createNode({ ...CREATE, id: 'b', data: { title: 'b' } });
  const edge = graph.addEdge({ fromId: 'a', relation: 'links', toId: 'b' });
  const beforeOutbox = graph.listOutbox();
  const beforeRevisions = graph.listRevisions('a');
  store.close();

  store = new SqliteStore({ dataRoot: root });
  graph = new GamGraph(store);
  assert.deepEqual(graph.ensureSchema(), { applied: [], skipped: [1] });
  assert.deepEqual(graph.getNode('a'), revised);
  assert.deepEqual(graph.getNode('b'), b);
  assert.deepEqual(graph.listRevisions('a'), beforeRevisions);
  assert.deepEqual(graph.listEdges(), [edge]);
  assert.deepEqual(graph.listOutbox(), beforeOutbox);
  assert.equal(count(store, 'schema_migrations'), 1);

  assert.throws(
    () => store.run("INSERT INTO gam_node_revisions (node_id,revision,type_id,schema_version,state,data_json,created_at) VALUES ('ghost',1,'t',1,'s','{}','t')"),
    /FOREIGN KEY constraint failed/,
    'reopened connections must still enforce foreign keys',
  );
  const c = graph.createNode({ ...CREATE, id: 'c', data: { title: 'after' } });
  assert.equal(c.revision, 1);
  const after = graph.listOutbox();
  assert.equal(after.length, beforeOutbox.length + 1);
  assert.ok(after[after.length - 1].id > beforeOutbox[beforeOutbox.length - 1].id, 'outbox AUTOINCREMENT must continue after reopen');
  assert.deepEqual(graph.getNode('a'), revised);
});
