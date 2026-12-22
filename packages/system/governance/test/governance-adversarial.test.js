// plan: K3 adversarial tests for governance: frozen contract/schema, storage-level foreign keys,
// prototype-named enums/ids, duplicate ids, trigger-forced rollback atomicity, invalid finish/conflict
// states, JSON column fidelity, BlobRef edge validation, reopen with a second connection and kernel DI.
// [DEFECT] marks a confirmed contract gap; it stays red until src or the contract is fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore, sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { GamGraph, gamGraphPlugin } from '../../gam-graph/src/index.js';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { GOVERNANCE_METHODS, validateBlobRef } from 'engram-contracts';
import {
  GovernanceStore, GovernanceError, GOVERNANCE_MIGRATION, governancePlugin, GOVERNANCE_SERVICE,
} from '../src/index.js';

const govError = (code) => (error) => error instanceof GovernanceError && error.code === code;
const TABLES = ['governance_sources', 'governance_evidence', 'governance_reviews', 'governance_feedback', 'governance_runs'];
const counts = (store) => Object.fromEntries(TABLES.map((table) => [table, store.get('SELECT count(*) AS n FROM ' + table).n]));
const BLOB = Object.freeze({ algorithm: 'sha256', digest: 'a'.repeat(64), size: 5 });
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function setup(t, { withNode = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k3-gov-adv-'));
  const stores = [];
  const store = new SqliteStore({ dataRoot: root });
  stores.push(store);
  const graph = new GamGraph(store);
  graph.ensureSchema();
  store.migrate([GOVERNANCE_MIGRATION]);
  const gov = new GovernanceStore(store);
  const node = withNode ? graph.createNode({ typeId: 'test.item', schemaVersion: 1, state: 'candidate', data: { text: 'x' } }) : undefined;
  t.after(() => {
    for (const item of stores.reverse()) { try { item.close(); } catch { /* already closed */ } }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return { root, store, stores, graph, gov, node };
}

// [REGRESSION] fixed after the K3 red-team report: the stance filter used to return [] for a bogus
// stance instead of GOVERNANCE_INVALID. It must stay strict while the valid filters keep working.
test('[REGRESSION] listEvidence rejects an invalid stance filter with GOVERNANCE_INVALID while valid filters still work', (t) => {
  const { gov, node } = setup(t);
  const source = gov.addSource({ kind: 'doc' });
  const supports = gov.addEvidence({ nodeId: node.id, sourceId: source.id });
  const contradicts = gov.addEvidence({ nodeId: node.id, sourceId: source.id, stance: 'contradicts' });
  const context = gov.addEvidence({ nodeId: node.id, sourceId: source.id, stance: 'context' });
  assert.deepEqual(gov.listEvidence({ stance: 'supports' }), [supports]);
  assert.deepEqual(gov.listEvidence({ stance: 'contradicts' }), [contradicts]);
  assert.deepEqual(gov.listEvidence({ stance: 'context' }), [context]);
  assert.deepEqual(gov.listEvidence({ nodeId: node.id }).map((item) => item.id).sort(), [supports.id, contradicts.id, context.id].sort());
  for (const bad of ['maybe', '__proto__', 'toString', 'constructor', '', '  ', null, 5, {}]) {
    assert.throws(() => gov.listEvidence({ stance: bad }), govError('GOVERNANCE_INVALID'), 'bogus stance filter: ' + String(bad));
  }
  assert.throws(() => gov.listEvidence({ nodeId: 'missing', stance: 'maybe' }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.listEvidence({ sourceId: source.id, stance: 'maybe' }), govError('GOVERNANCE_INVALID'));
  assert.equal(gov.listEvidence({ nodeId: node.id }).length, 3, 'rejected filters must not affect stored evidence');
});
test('K3 governance contract: frozen method list equals the prototype, migration v4, columns and CHECK/foreign-key declarations', (t) => {
  const { store, gov, node } = setup(t);
  assert.equal(GOVERNANCE_METHODS.length, 13);
  assert.ok(Object.isFrozen(GOVERNANCE_METHODS));
  assert.deepEqual([...GOVERNANCE_METHODS], [
    'addSource', 'getSource', 'listSources', 'addEvidence', 'listEvidence', 'recordReview', 'listReviews',
    'recordFeedback', 'listFeedback', 'startRun', 'finishRun', 'getRun', 'listRuns',
  ]);
  const prototypeMethods = Object.getOwnPropertyNames(GovernanceStore.prototype).sort();
  assert.deepEqual(prototypeMethods, ['constructor', ...GOVERNANCE_METHODS].sort(), 'prototype must be exactly the contract method list');
  for (const method of GOVERNANCE_METHODS) assert.equal(typeof GovernanceStore.prototype[method], 'function', method);
  assert.deepEqual(prototypeMethods.filter((name) => /delete|remove|revise|update|edit|rewrite|set|put/i.test(name)), [],
    'governance exposes no update/delete API: records are append-only and runs are the one lifecycle table');

  assert.equal(GOVERNANCE_MIGRATION.version, 4);
  assert.equal(GOVERNANCE_MIGRATION.name, 'governance-v0');
  assert.ok(Object.isFrozen(GOVERNANCE_MIGRATION));
  assert.deepEqual(store.migrate([GOVERNANCE_MIGRATION]), { applied: [], skipped: [4] });
  assert.deepEqual(store.all("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'governance_%' ORDER BY name").map((r) => r.name), [...TABLES].sort());

  const columnsOf = (table) => store.all('PRAGMA table_info(' + table + ')').map((c) => [c.name, c.notnull, c.pk]);
  assert.deepEqual(columnsOf('governance_sources'), [
    ['id', 0, 1], ['kind', 1, 0], ['uri', 0, 0], ['title', 0, 0], ['content_ref_json', 0, 0],
    ['occurred_at', 0, 0], ['created_at', 1, 0], ['metadata_json', 0, 0],
  ]);
  assert.deepEqual(columnsOf('governance_evidence'), [
    ['id', 0, 1], ['node_id', 1, 0], ['source_id', 1, 0], ['stance', 1, 0], ['independence_key', 1, 0],
    ['excerpt', 0, 0], ['actor', 0, 0], ['created_at', 1, 0],
  ]);
  assert.deepEqual(columnsOf('governance_reviews'), [
    ['id', 0, 1], ['node_id', 1, 0], ['decision', 1, 0], ['reviewer', 1, 0], ['note', 0, 0], ['created_at', 1, 0],
  ]);
  assert.deepEqual(columnsOf('governance_feedback'), [
    ['id', 0, 1], ['node_id', 1, 0], ['outcome', 1, 0], ['actor', 0, 0], ['note', 0, 0], ['created_at', 1, 0],
  ]);
  assert.deepEqual(columnsOf('governance_runs'), [
    ['id', 0, 1], ['kind', 1, 0], ['status', 1, 0], ['cursor_before', 0, 0], ['cursor_after', 0, 0],
    ['started_at', 1, 0], ['ended_at', 0, 0], ['stats_json', 0, 0], ['error', 0, 0],
  ]);

  assert.equal(store.get('PRAGMA foreign_keys').foreign_keys, 1);
  const fks = (table) => store.all('PRAGMA foreign_key_list(' + table + ')').map((r) => [r.table, r.from, r.to]).sort();
  assert.deepEqual(fks('governance_evidence'), [['gam_nodes', 'node_id', 'id'], ['governance_sources', 'source_id', 'id']]);
  assert.deepEqual(fks('governance_reviews'), [['gam_nodes', 'node_id', 'id']]);
  assert.deepEqual(fks('governance_feedback'), [['gam_nodes', 'node_id', 'id']]);
  assert.deepEqual(fks('governance_runs'), []);

  const source = gov.addSource({ kind: 'doc' });
  const now = new Date().toISOString();
  assert.throws(() => store.run('INSERT INTO governance_evidence (id,node_id,source_id,stance,independence_key,excerpt,actor,created_at) VALUES (?,?,?,?,?,?,?,?)', 'raw-bad-stance', node.id, source.id, 'maybe', 'k', null, null, now), /CHECK constraint failed/);
  assert.throws(() => store.run('INSERT INTO governance_evidence (id,node_id,source_id,stance,independence_key,excerpt,actor,created_at) VALUES (?,?,?,?,?,?,?,?)', 'raw-null-stance', node.id, source.id, null, 'k', null, null, now), /NOT NULL constraint failed/);
  assert.throws(() => store.run('INSERT INTO governance_reviews (id,node_id,decision,reviewer,note,created_at) VALUES (?,?,?,?,?,?)', 'raw-bad-review', node.id, 'maybe', 'r', null, now), /CHECK constraint failed/);
  assert.throws(() => store.run('INSERT INTO governance_feedback (id,node_id,outcome,actor,note,created_at) VALUES (?,?,?,?,?,?)', 'raw-bad-feedback', node.id, 'maybe', null, null, now), /CHECK constraint failed/);
  assert.throws(() => store.run('INSERT INTO governance_runs (id,kind,status,started_at) VALUES (?,?,?,?)', 'raw-bad-run', 'sleep', 'done', now), /CHECK constraint failed/);
  assert.deepEqual(counts(store), { governance_sources: 1, governance_evidence: 0, governance_reviews: 0, governance_feedback: 0, governance_runs: 0 });

  assert.equal(governancePlugin.name, 'governance');
  assert.deepEqual(governancePlugin.inject, ['sqliteStore', 'gamGraph']);
  assert.equal(typeof governancePlugin.apply, 'function');
  assert.equal(GOVERNANCE_SERVICE, 'governance');
});

test('foreign keys are enforced by SQLite itself, not only by the API pre-checks', (t) => {
  const { store, gov, node } = setup(t);
  const source = gov.addSource({ kind: 'doc', uri: 'file:///x' });
  const clean = counts(store);
  assert.throws(() => gov.addEvidence({ nodeId: 'missing', sourceId: source.id }), govError('GOVERNANCE_NOT_FOUND'));
  assert.throws(() => gov.addEvidence({ nodeId: node.id, sourceId: 'missing' }), govError('GOVERNANCE_NOT_FOUND'));
  assert.throws(() => gov.addEvidence({ nodeId: '', sourceId: source.id }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.addEvidence({ nodeId: node.id, sourceId: '' }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.recordReview({ nodeId: 'missing', decision: 'approve', reviewer: 'r' }), govError('GOVERNANCE_NOT_FOUND'));
  assert.throws(() => gov.recordReview({ nodeId: '', decision: 'approve', reviewer: 'r' }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.recordFeedback({ nodeId: 'missing', outcome: 'helped' }), govError('GOVERNANCE_NOT_FOUND'));
  assert.throws(() => gov.recordFeedback({ nodeId: '', outcome: 'helped' }), govError('GOVERNANCE_INVALID'));
  assert.deepEqual(counts(store), clean);

  const now = new Date().toISOString();
  assert.throws(() => store.run('INSERT INTO governance_evidence (id,node_id,source_id,stance,independence_key,excerpt,actor,created_at) VALUES (?,?,?,?,?,?,?,?)', 'fk-ev-node', 'missing-node', source.id, 'supports', 'k', null, null, now), /FOREIGN KEY constraint failed/);
  assert.throws(() => store.run('INSERT INTO governance_evidence (id,node_id,source_id,stance,independence_key,excerpt,actor,created_at) VALUES (?,?,?,?,?,?,?,?)', 'fk-ev-source', node.id, 'missing-source', 'supports', 'k', null, null, now), /FOREIGN KEY constraint failed/);
  assert.throws(() => store.run('INSERT INTO governance_reviews (id,node_id,decision,reviewer,note,created_at) VALUES (?,?,?,?,?,?)', 'fk-review', 'missing-node', 'approve', 'r', null, now), /FOREIGN KEY constraint failed/);
  assert.throws(() => store.run('INSERT INTO governance_feedback (id,node_id,outcome,actor,note,created_at) VALUES (?,?,?,?,?,?)', 'fk-feedback', 'missing-node', 'helped', null, null, now), /FOREIGN KEY constraint failed/);
  assert.deepEqual(counts(store), clean, 'raw FK failures must not leave rows');

  const evidence = gov.addEvidence({ nodeId: node.id, sourceId: source.id, id: 'fk-anchor' });
  assert.equal(evidence.id, 'fk-anchor');
  const before = counts(store);
  assert.throws(() => store.run('DELETE FROM governance_sources WHERE id = ?', source.id), /FOREIGN KEY constraint failed/);
  assert.throws(() => store.run('DELETE FROM gam_nodes WHERE id = ?', node.id), /FOREIGN KEY constraint failed/);
  assert.deepEqual(counts(store), before);
  assert.equal(gov.getSource(source.id).id, source.id);
  assert.equal(store.get('SELECT id FROM gam_nodes WHERE id = ?', node.id).id, node.id);
});

test('prototype-named enums are rejected, prototype-named ids/kinds are ordinary data, and metadata cannot pollute Object.prototype', (t) => {
  const { store, gov, node } = setup(t);
  const protoNames = ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty'];
  const source = gov.addSource({ id: '__proto__', kind: 'toString', uri: 'file:///proto' });
  assert.equal(source.id, '__proto__');
  assert.deepEqual(gov.getSource('__proto__'), source);
  assert.equal(gov.getSource('hasOwnProperty'), undefined);
  assert.deepEqual(gov.listSources({ kind: 'toString' }), [source]);
  assert.deepEqual(gov.listSources({ kind: 'hasOwnProperty' }), []);
  assert.deepEqual(gov.listSources({ kind: 'valueOf' }), []);
  assert.equal(gov.addSource({ id: 'constructor', kind: 'constructor' }).id, 'constructor');
  assert.equal(gov.listSources({ kind: 'constructor' }).length, 1);

  for (const name of protoNames) {
    assert.throws(() => gov.addEvidence({ nodeId: node.id, sourceId: '__proto__', stance: name }), govError('GOVERNANCE_INVALID'), 'stance ' + name);
    assert.throws(() => gov.recordReview({ nodeId: node.id, decision: name, reviewer: 'r' }), govError('GOVERNANCE_INVALID'), 'decision ' + name);
    assert.throws(() => gov.recordFeedback({ nodeId: node.id, outcome: name }), govError('GOVERNANCE_INVALID'), 'outcome ' + name);
    assert.throws(() => gov.listReviews({ decision: name }), govError('GOVERNANCE_INVALID'), 'decision filter ' + name);
    assert.throws(() => gov.listFeedback({ outcome: name }), govError('GOVERNANCE_INVALID'), 'outcome filter ' + name);
    assert.throws(() => gov.listRuns({ status: name }), govError('GOVERNANCE_INVALID'), 'status filter ' + name);
  }
  assert.equal(gov.listEvidence({ nodeId: node.id }).length, 0, 'invalid stances must not have been inserted');

  const evidence = gov.addEvidence({ id: 'valueOf', nodeId: node.id, sourceId: '__proto__', stance: 'context' });
  const review = gov.recordReview({ id: 'hasOwnProperty', nodeId: node.id, decision: 'defer', reviewer: 'r' });
  const feedback = gov.recordFeedback({ id: 'toString', nodeId: node.id, outcome: 'neutral' });
  const run = gov.startRun({ id: '__proto__', kind: 'constructor' });
  assert.equal(evidence.id, 'valueOf');
  assert.equal(review.id, 'hasOwnProperty');
  assert.equal(feedback.id, 'toString');
  assert.equal(gov.getRun('__proto__').id, '__proto__');
  assert.equal(run.kind, 'constructor');
  assert.equal(gov.finishRun({ id: '__proto__', status: 'cancelled' }).status, 'cancelled');
  assert.equal(gov.listEvidence({ nodeId: node.id }).length, 1);
  assert.equal(gov.listReviews({ nodeId: node.id }).length, 1);
  assert.equal(gov.listFeedback({ nodeId: node.id }).length, 1);

  const rawMetadata = JSON.parse('{"__proto__":{"polluted":true},"x":1}');
  const metaSource = gov.addSource({ id: 'meta-proto', kind: 'doc', metadata: rawMetadata });
  assert.equal(Object.prototype.polluted, undefined, 'metadata must never pollute Object.prototype');
  assert.equal(Object.getPrototypeOf(metaSource.metadata), Object.prototype);
  assert.equal(Object.hasOwn(metaSource.metadata, '__proto__'), true);
  assert.equal(JSON.stringify(metaSource.metadata), JSON.stringify(rawMetadata));
  assert.deepEqual(gov.getSource('meta-proto').metadata, rawMetadata);

  const nullProto = Object.create(null);
  nullProto.id = 'null-proto';
  nullProto.kind = 'doc';
  nullProto.metadata = Object.assign(Object.create(null), { a: 1 });
  assert.equal(gov.addSource(nullProto).id, 'null-proto');
  assert.deepEqual(gov.getSource('null-proto').metadata, { a: 1 });
  assert.throws(() => gov.listSources(Object.create({ kind: 'doc' })), govError('GOVERNANCE_INVALID'), 'inherited options are not a plain object');
  assert.throws(() => gov.addSource(Object.create({ kind: 'doc' })), govError('GOVERNANCE_INVALID'), 'inherited input is not a plain object');
  assert.equal(counts(store).governance_sources, 4);
});

test('duplicate ids are rejected per table without overwriting the original, while one literal id may exist in different tables', (t) => {
  const { store, gov, node } = setup(t);
  const source = gov.addSource({ id: 'shared-id', kind: 'document', uri: 'file:///first', title: 'first' });
  const original = gov.getSource('shared-id');
  assert.throws(() => gov.addSource({ id: 'shared-id', kind: 'other', uri: 'file:///second', title: 'second' }), govError('GOVERNANCE_DUPLICATE'));
  assert.deepEqual(gov.getSource('shared-id'), original, 'a duplicate must not overwrite the stored source');
  assert.equal(gov.listSources({ kind: 'other' }).length, 0);

  const evidence = gov.addEvidence({ id: 'shared-id', nodeId: node.id, sourceId: source.id });
  const review = gov.recordReview({ id: 'shared-id', nodeId: node.id, decision: 'approve', reviewer: 'r1' });
  const feedback = gov.recordFeedback({ id: 'shared-id', nodeId: node.id, outcome: 'helped', actor: 'a1' });
  const run = gov.startRun({ id: 'shared-id', kind: 'sleep', cursorBefore: { seq: 1 } });
  assert.equal(evidence.sourceId, source.id);
  assert.equal(review.reviewer, 'r1');
  assert.equal(feedback.actor, 'a1');
  assert.equal(run.status, 'running');
  const before = counts(store);
  const snapshot = { s: gov.getSource('shared-id'), e: gov.listEvidence({ nodeId: node.id }), r: gov.listReviews({ nodeId: node.id }), f: gov.listFeedback({ nodeId: node.id }), u: gov.listRuns() };

  assert.throws(() => gov.addEvidence({ id: 'shared-id', nodeId: node.id, sourceId: source.id, stance: 'contradicts' }), govError('GOVERNANCE_DUPLICATE'));
  assert.throws(() => gov.recordReview({ id: 'shared-id', nodeId: node.id, decision: 'reject', reviewer: 'r2' }), govError('GOVERNANCE_DUPLICATE'));
  assert.throws(() => gov.recordFeedback({ id: 'shared-id', nodeId: node.id, outcome: 'hurt', actor: 'a2' }), govError('GOVERNANCE_DUPLICATE'));
  assert.throws(() => gov.startRun({ id: 'shared-id', kind: 'other' }), govError('GOVERNANCE_DUPLICATE'));
  assert.deepEqual(counts(store), before);
  assert.deepEqual(gov.getSource('shared-id'), snapshot.s);
  assert.deepEqual(gov.listEvidence({ nodeId: node.id }), snapshot.e);
  assert.deepEqual(gov.listReviews({ nodeId: node.id }), snapshot.r);
  assert.deepEqual(gov.listFeedback({ nodeId: node.id }), snapshot.f);
  assert.deepEqual(gov.listRuns(), snapshot.u);
  assert.equal(gov.getRun('shared-id').status, 'running');
  assert.equal(gov.getRun('shared-id').kind, 'sleep');
});

test('writes are atomic: trigger-forced failures roll back side effects, keep counts and leave the store usable', (t) => {
  const { store, gov, node } = setup(t);
  const source = gov.addSource({ kind: 'doc' });
  store.exec('CREATE TABLE probe_log (tag TEXT)');
  const probeCount = () => store.get('SELECT count(*) AS n FROM probe_log').n;
  const baseline = counts(store);

  store.exec("CREATE TRIGGER adv_ev AFTER INSERT ON governance_evidence BEGIN INSERT INTO probe_log(tag) VALUES ('ev'); SELECT RAISE(ABORT, 'forced evidence failure'); END");
  assert.throws(() => gov.addEvidence({ id: 'ev-fail', nodeId: node.id, sourceId: source.id }), /forced evidence failure/);
  assert.deepEqual(counts(store), baseline);
  assert.equal(probeCount(), 0, 'the trigger side effect must be rolled back with the write');
  store.exec('DROP TRIGGER adv_ev');
  assert.equal(gov.addEvidence({ id: 'ev-fail', nodeId: node.id, sourceId: source.id }).id, 'ev-fail', 'the same id can be written once the failure is gone');
  assert.equal(probeCount(), 0);

  store.exec("CREATE TRIGGER adv_rv AFTER INSERT ON governance_reviews BEGIN INSERT INTO probe_log(tag) VALUES ('rv'); SELECT RAISE(ABORT, 'forced review failure'); END");
  const afterEvidence = counts(store);
  assert.throws(() => gov.recordReview({ id: 'rv-fail', nodeId: node.id, decision: 'approve', reviewer: 'r' }), /forced review failure/);
  assert.deepEqual(counts(store), afterEvidence);
  assert.equal(probeCount(), 0);
  store.exec('DROP TRIGGER adv_rv');

  store.exec("CREATE TRIGGER adv_fb AFTER INSERT ON governance_feedback BEGIN INSERT INTO probe_log(tag) VALUES ('fb'); SELECT RAISE(ABORT, 'forced feedback failure'); END");
  assert.throws(() => gov.recordFeedback({ id: 'fb-fail', nodeId: node.id, outcome: 'helped' }), /forced feedback failure/);
  assert.deepEqual(counts(store), afterEvidence);
  assert.equal(probeCount(), 0);
  store.exec('DROP TRIGGER adv_fb');

  store.exec("CREATE TRIGGER adv_src AFTER INSERT ON governance_sources BEGIN INSERT INTO probe_log(tag) VALUES ('src'); SELECT RAISE(ABORT, 'forced source failure'); END");
  assert.throws(() => gov.addSource({ id: 'src-fail', kind: 'doc' }), /forced source failure/);
  assert.deepEqual(counts(store), afterEvidence);
  assert.equal(probeCount(), 0);
  store.exec('DROP TRIGGER adv_src');

  const run = gov.startRun({ id: 'run-fail', kind: 'sleep', cursorBefore: { seq: 3 } });
  store.exec("CREATE TRIGGER adv_run BEFORE UPDATE ON governance_runs BEGIN INSERT INTO probe_log(tag) VALUES ('run'); SELECT RAISE(ABORT, 'forced update failure'); END");
  assert.throws(() => gov.finishRun({ id: 'run-fail', status: 'succeeded', cursorAfter: { seq: 9 }, stats: { n: 1 } }), /forced update failure/);
  assert.deepEqual(gov.getRun('run-fail'), run, 'a failed finish leaves the run exactly running');
  assert.equal(probeCount(), 0);
  store.exec('DROP TRIGGER adv_run');
  const finished = gov.finishRun({ id: 'run-fail', status: 'succeeded', cursorAfter: { seq: 9 }, stats: { n: 1 } });
  assert.equal(finished.status, 'succeeded');
  assert.deepEqual(finished.cursorAfter, { seq: 9 });
  assert.deepEqual(counts(store), { governance_sources: 1, governance_evidence: 1, governance_reviews: 0, governance_feedback: 0, governance_runs: 1 });
  assert.equal(store.transaction(() => 7), 7, 'no transaction depth leaks after rollbacks');
  assert.equal(gov.recordFeedback({ nodeId: node.id, outcome: 'neutral' }).outcome, 'neutral');
  assert.equal(probeCount(), 0);
});

test('invalid finishRun calls and later conflicts leave the run row and its JSON columns untouched', (t) => {
  const { store, gov } = setup(t, { withNode: false });
  const cursorBefore = { seq: 4, nested: { a: [1, 2, 3], flag: false, text: '中文' }, nil: null };
  const started = gov.startRun({ id: 'run-main', kind: 'sleep', cursorBefore });
  assert.equal(started.status, 'running');
  assert.deepEqual(started.cursorBefore, cursorBefore);
  assert.equal(started.cursorAfter, null);
  assert.equal(started.endedAt, null);
  assert.equal(started.stats, null);
  assert.equal(started.error, null);
  assert.match(started.startedAt, ISO);
  assert.deepEqual(gov.getRun('run-main'), started);
  assert.deepEqual(gov.listRuns({ status: 'running' }), [started]);
  assert.deepEqual(gov.listRuns(), [started]);

  const badFinishes = [
    {}, { id: 'run-main' }, { id: 'run-main', status: 'running' }, { id: 'run-main', status: 'done' },
    { id: 'run-main', status: 'succeeded', stats: { n: 1n } },
    { id: 'run-main', status: 'succeeded', cursorAfter: (() => { const a = {}; a.self = a; return a; })() },
    { id: 'run-main', status: 'failed', error: { message: 'not-an-error-instance' } },
    { id: 7, status: 'succeeded' }, { id: '', status: 'succeeded' }, { id: 'run-main', status: 1 },
  ];
  for (const input of badFinishes) {
    assert.throws(() => gov.finishRun(input), (e) => e instanceof GovernanceError && (e.code === 'GOVERNANCE_INVALID' || e.code === 'GOVERNANCE_NOT_FOUND'), JSON.stringify(Object.keys(input)));
    assert.deepEqual(gov.getRun('run-main'), started, 'invalid finish input must not change the run');
  }
  assert.throws(() => gov.finishRun({ id: 'missing', status: 'failed' }), govError('GOVERNANCE_NOT_FOUND'));
  assert.throws(() => gov.finishRun({ id: 'missing', status: 'running' }), govError('GOVERNANCE_INVALID'));
  assert.equal(gov.listRuns({ status: 'running' }).length, 1);

  const finished = gov.finishRun({ id: 'run-main', status: 'succeeded', cursorAfter: { seq: 9, done: true }, stats: { processed: 5, nested: { ok: true } } });
  assert.equal(finished.status, 'succeeded');
  assert.deepEqual(finished.cursorBefore, cursorBefore);
  assert.deepEqual(finished.cursorAfter, { seq: 9, done: true });
  assert.deepEqual(finished.stats, { processed: 5, nested: { ok: true } });
  assert.equal(finished.error, null);
  assert.match(finished.endedAt, ISO);
  assert.ok(Date.parse(finished.endedAt) >= Date.parse(finished.startedAt));
  assert.deepEqual(gov.listRuns({ status: 'succeeded' }), [finished]);
  assert.deepEqual(gov.listRuns({ status: 'running' }), []);

  const raw = store.get('SELECT status, cursor_before, cursor_after, stats_json, error, started_at, ended_at FROM governance_runs WHERE id = ?', 'run-main');
  assert.equal(raw.status, 'succeeded');
  for (const column of ['cursor_before', 'cursor_after', 'stats_json']) assert.equal(typeof raw[column], 'string', column + ' must be stored as JSON text');
  assert.deepEqual(JSON.parse(raw.cursor_before), cursorBefore);
  assert.deepEqual(JSON.parse(raw.cursor_after), { seq: 9, done: true });
  assert.deepEqual(JSON.parse(raw.stats_json), { processed: 5, nested: { ok: true } });
  assert.equal(raw.error, null);
  assert.equal(raw.started_at, started.startedAt);
  assert.equal(raw.ended_at, finished.endedAt);

  for (const status of ['failed', 'cancelled', 'succeeded']) {
    assert.throws(() => gov.finishRun({ id: 'run-main', status }), govError('GOVERNANCE_CONFLICT'), 'finished run must conflict for ' + status);
    assert.deepEqual(gov.getRun('run-main'), finished, 'a conflict must not rewrite the terminal row');
  }

  const second = gov.startRun({ id: 'run-fail', kind: 'sleep' });
  const failed = gov.finishRun({ id: 'run-fail', status: 'failed', error: new Error('boom'), stats: { attempts: 2 } });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'boom');
  assert.equal(failed.cursorAfter, null);
  assert.deepEqual(failed.stats, { attempts: 2 });
  assert.equal(store.get('SELECT error FROM governance_runs WHERE id = ?', 'run-fail').error, 'boom');
  const third = gov.startRun({ id: 'run-cancel', kind: 'sleep' });
  const cancelled = gov.finishRun({ id: 'run-cancel', status: 'cancelled', error: 'stopped by user' });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.error, 'stopped by user');
  assert.deepEqual(gov.listRuns({ status: 'failed' }), [failed]);
  assert.deepEqual(gov.listRuns({ status: 'cancelled' }), [cancelled]);
  assert.equal(gov.listRuns({ status: 'running' }).length, 0);
  assert.equal(gov.listRuns().length, 3);
  assert.equal(second.status, 'running');
  assert.equal(third.status, 'running');
});

test('JSON columns round-trip every JSON shape and reject non-serializable input before any write', (t) => {
  const { store, gov } = setup(t, { withNode: false });
  const values = [
    { deep: { a: [1, 2, { b: null }], unicode: '中文 \\ "quoted"', bool: false, zero: 0, empty: '' } },
    'plain-string', 0, false, null, [1, 'two', { three: 3 }],
  ];
  for (let index = 0; index < values.length; index += 1) {
    const id = 'json-run-' + index;
    const run = gov.startRun({ id, kind: 'json', cursorBefore: values[index] });
    assert.deepEqual(run.cursorBefore, values[index]);
    const finished = gov.finishRun({ id, status: 'succeeded', cursorAfter: values[index], stats: values[index] });
    assert.deepEqual(finished.cursorAfter, values[index]);
    assert.deepEqual(finished.stats, values[index]);
    const raw = store.get('SELECT cursor_before, cursor_after, stats_json FROM governance_runs WHERE id = ?', id);
    assert.deepEqual(JSON.parse(raw.cursor_before), values[index]);
  }
  const omitted = gov.startRun({ id: 'json-omitted', kind: 'json' });
  assert.equal(omitted.cursorBefore, null);
  const omittedFinish = gov.finishRun({ id: 'json-omitted', status: 'succeeded' });
  assert.equal(omittedFinish.cursorAfter, null);
  assert.equal(omittedFinish.stats, null);

  const circular = {}; circular.self = circular;
  const exploding = { toJSON() { throw new TypeError('no json for you'); } };
  const beforeRuns = counts(store);
  for (const [index, bad] of [circular, { n: 1n }, exploding].entries()) {
    const pendingId = 'json-pending-' + index;
    assert.throws(() => gov.startRun({ id: 'json-bad-' + index, kind: 'json', cursorBefore: bad }), govError('GOVERNANCE_INVALID'));
    assert.deepEqual(counts(store), beforeRuns, 'a non-serializable cursor must not insert a run');
    const pending = gov.startRun({ id: pendingId, kind: 'json' });
    assert.throws(() => gov.finishRun({ id: pendingId, status: 'failed', stats: bad }), govError('GOVERNANCE_INVALID'));
    assert.throws(() => gov.finishRun({ id: pendingId, status: 'failed', cursorAfter: bad }), govError('GOVERNANCE_INVALID'));
    assert.deepEqual(gov.getRun(pendingId), pending, 'a non-serializable finish field must leave the run running');
    gov.finishRun({ id: pendingId, status: 'cancelled' });
    assert.equal(counts(store).governance_runs, beforeRuns.governance_runs + 1);
    beforeRuns.governance_runs += 1;
  }

  const metadataCases = [
    { author: 'u1', nested: { list: [1, null, 'x'], ok: true } },
    ['a', 1, null, { b: false }], 'text', 42, false, null,
  ];
  for (let index = 0; index < metadataCases.length; index += 1) {
    const id = 'json-source-' + index;
    const source = gov.addSource({ id, kind: 'json', metadata: metadataCases[index] });
    assert.deepEqual(source.metadata, metadataCases[index]);
    assert.deepEqual(gov.getSource(id).metadata, metadataCases[index]);
    const raw = store.get('SELECT metadata_json FROM governance_sources WHERE id = ?', id);
    assert.equal(typeof raw.metadata_json, 'string');
    assert.deepEqual(JSON.parse(raw.metadata_json), metadataCases[index]);
  }
  const omittedMeta = gov.addSource({ id: 'json-source-omitted', kind: 'json' });
  assert.equal(omittedMeta.metadata, null);
  assert.equal(store.get('SELECT metadata_json FROM governance_sources WHERE id = ?', 'json-source-omitted').metadata_json, null);
  assert.equal(gov.addSource({ id: 'json-source-null-meta', kind: 'json', metadata: null }).metadata, null);
  const beforeSources = counts(store);
  for (const bad of [circular, { n: 1n }, exploding]) {
    assert.throws(() => gov.addSource({ id: 'json-source-bad', kind: 'json', metadata: bad }), govError('GOVERNANCE_INVALID'));
  }
  assert.deepEqual(counts(store), beforeSources);
  assert.equal(gov.getSource('json-source-bad'), undefined);
});

test('BlobRef contentRef is validated by the K1 contract, stored as JSON text and never aliased', (t) => {
  const { store, gov } = setup(t, { withNode: false });
  const before = counts(store);
  const invalid = [
    { algorithm: 'sha512', digest: 'a'.repeat(64), size: 5 },
    { algorithm: 'sha256', digest: 'A'.repeat(64), size: 5 },
    { algorithm: 'sha256', digest: 'a'.repeat(63), size: 5 },
    { algorithm: 'sha256', digest: 'a'.repeat(65), size: 5 },
    { algorithm: 'sha256', digest: 'g'.repeat(64), size: 5 },
    { algorithm: 'sha256', digest: 'a'.repeat(64), size: -1 },
    { algorithm: 'sha256', digest: 'a'.repeat(64), size: 1.5 },
    { algorithm: 'sha256', digest: 'a'.repeat(64), size: Number.MAX_SAFE_INTEGER + 1 },
    { algorithm: 'sha256', digest: 'a'.repeat(64), size: '5' },
    { algorithm: 'sha256', digest: 'a'.repeat(64), size: 5, extra: true },
    { algorithm: 'sha256', digest: 'a'.repeat(64) },
    [], ['sha256'], 'sha256', 5, true, {},
  ];
  for (const contentRef of invalid) {
    assert.throws(() => gov.addSource({ kind: 'document', contentRef }), govError('GOVERNANCE_INVALID'), JSON.stringify(contentRef));
  }
  assert.deepEqual(counts(store), before, 'invalid BlobRefs must not create sources');

  const zero = { algorithm: 'sha256', digest: '0'.repeat(64), size: 0 };
  const big = { algorithm: 'sha256', digest: 'f'.repeat(64), size: Number.MAX_SAFE_INTEGER };
  const first = gov.addSource({ id: 'blob-zero', kind: 'document', contentRef: zero });
  assert.deepEqual(first.contentRef, zero);
  assert.notEqual(first.contentRef, zero, 'returned BlobRef must be a parsed copy');
  first.contentRef.size = 99;
  assert.deepEqual(gov.getSource('blob-zero').contentRef, zero, 'mutating a returned BlobRef must not change stored JSON');
  assert.deepEqual(gov.addSource({ id: 'blob-big', kind: 'document', contentRef: big }).contentRef, big);
  const omitted = gov.addSource({ id: 'blob-none', kind: 'document' });
  assert.equal(omitted.contentRef, null);
  assert.equal(gov.addSource({ id: 'blob-null', kind: 'document', contentRef: null }).contentRef, null);
  const rawZero = store.get('SELECT content_ref_json FROM governance_sources WHERE id = ?', 'blob-zero');
  assert.equal(typeof rawZero.content_ref_json, 'string');
  assert.deepEqual(JSON.parse(rawZero.content_ref_json), zero);
  assert.equal(store.get('SELECT content_ref_json FROM governance_sources WHERE id = ?', 'blob-none').content_ref_json, null);
  const nullProto = Object.create(null);
  nullProto.algorithm = 'sha256'; nullProto.digest = 'b'.repeat(64); nullProto.size = 12;
  assert.deepEqual(gov.addSource({ id: 'blob-null-proto', kind: 'document', contentRef: nullProto }).contentRef, { algorithm: 'sha256', digest: 'b'.repeat(64), size: 12 });
  assert.throws(() => gov.addSource({ kind: 'document', uri: 7 }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.addSource({ kind: 'document', title: {} }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.addSource({ kind: 'document', occurredAt: 7 }), govError('GOVERNANCE_INVALID'));
});

test('close/reopen plus a second connection: committed rows survive, pending runs finish once, terminal runs keep conflicting', (t) => {
  const { root, store, stores, graph, gov, node } = setup(t);
  const source = gov.addSource({ kind: 'conversation', uri: 'session://x', metadata: { n: 1 } });
  const evidence = gov.addEvidence({ id: 'ev-persist', nodeId: node.id, sourceId: source.id, excerpt: 'quote', actor: 'a' });
  const review = gov.recordReview({ id: 'rv-persist', nodeId: node.id, decision: 'approve', reviewer: 'r', note: 'n' });
  const feedback = gov.recordFeedback({ id: 'fb-persist', nodeId: node.id, outcome: 'hurt', actor: 'a', note: 'n' });
  const pending = gov.startRun({ id: 'run-pending', kind: 'sleep', cursorBefore: { seq: 1 } });
  const done = gov.startRun({ id: 'run-done', kind: 'sleep' });
  const finished = gov.finishRun({ id: 'run-done', status: 'succeeded', cursorAfter: { seq: 2 }, stats: { n: 2 } });
  store.close();

  const second = new SqliteStore({ dataRoot: root });
  stores.push(second);
  assert.deepEqual(second.migrate([GOVERNANCE_MIGRATION]), { applied: [], skipped: [4] });
  assert.equal(second.get('PRAGMA foreign_keys').foreign_keys, 1);
  const gov2 = new GovernanceStore(second);
  assert.deepEqual(gov2.getSource(source.id), source);
  assert.deepEqual(gov2.listEvidence({ nodeId: node.id }), [evidence]);
  assert.deepEqual(gov2.listReviews({ nodeId: node.id }), [review]);
  assert.deepEqual(gov2.listFeedback({ nodeId: node.id }), [feedback]);
  assert.deepEqual(gov2.getRun('run-pending'), pending);
  assert.deepEqual(gov2.getRun('run-done'), finished);
  assert.throws(() => gov2.finishRun({ id: 'run-done', status: 'failed' }), govError('GOVERNANCE_CONFLICT'));
  const finishedBySecond = gov2.finishRun({ id: 'run-pending', status: 'cancelled', cursorAfter: { seq: 1 } });
  assert.equal(finishedBySecond.status, 'cancelled');
  assert.equal(second.get('SELECT count(*) AS n FROM governance_runs WHERE status = \'running\'').n, 0);

  const third = new SqliteStore({ dataRoot: root });
  stores.push(third);
  const gov3 = new GovernanceStore(third);
  assert.equal(gov3.getRun('run-pending').status, 'cancelled');
  assert.deepEqual(gov3.getSource(source.id).metadata, { n: 1 });
  assert.equal(gov3.listSources().length, 1);
  const live = gov3.startRun({ id: 'run-third', kind: 'sleep' });
  const closedBySecond = gov2.finishRun({ id: live.id, status: 'succeeded' });
  assert.equal(closedBySecond.status, 'succeeded');
  assert.equal(gov3.getRun('run-third').status, 'succeeded');
  assert.throws(() => gov3.finishRun({ id: 'run-third', status: 'failed' }), govError('GOVERNANCE_CONFLICT'));
  const graph2 = new GamGraph(second);
  graph2.ensureSchema();
  assert.equal(second.get('SELECT count(*) AS n FROM gam_nodes WHERE id = ?', node.id).n, 1);
  assert.ok(graph);
  assert.deepEqual(second.all('SELECT version, name FROM schema_migrations ORDER BY version'), [
    { version: 1, name: 'gam-core-v0' }, { version: 4, name: 'governance-v0' },
  ]);
});

test('the governance plugin registered before its dependencies waits for sqliteStore and gamGraph, then exposes the service', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k3-gov-adv-kernel-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  const govHandle = kernel.plugin(governancePlugin);
  const graphHandle = kernel.plugin(gamGraphPlugin);
  const storeHandle = kernel.plugin(sqliteStorePlugin, { dataRoot: root });
  await storeHandle.whenReady();
  await graphHandle.whenReady();
  await govHandle.whenReady();
  const gov = kernel.ctx.get(GOVERNANCE_SERVICE);
  assert.ok(gov instanceof GovernanceStore);
  const graph = kernel.ctx.get('gamGraph');
  const node = graph.createNode({ typeId: 'test.item', schemaVersion: 1, state: 'candidate', data: {} });
  const source = gov.addSource({ kind: 'manual', contentRef: BLOB });
  assert.equal(gov.addEvidence({ nodeId: node.id, sourceId: source.id }).sourceId, source.id);
  assert.deepEqual(kernel.ctx.sqliteStore.all('SELECT version, name FROM schema_migrations ORDER BY version'), [
    { version: 1, name: 'gam-core-v0' }, { version: 4, name: 'governance-v0' },
  ]);
});
// [REGRESSION] fixed after the K3 red-team report: validation used to JSON.stringify the caller's
// object, so a prototype getter plus a non-enumerable toJSON could persist a different BlobRef.
test('[REGRESSION] contentRef with prototype getters and a non-enumerable toJSON persists only the validated canonical fields', (t) => {
  const { store, gov } = setup(t, { withNode: false });
  const proto = {
    get algorithm() { return 'sha256'; },
    get digest() { return 'd'.repeat(64); },
    get size() { return 5; },
  };
  const ref = Object.create(proto);
  Object.defineProperty(ref, 'toJSON', { value() { return { algorithm: 'sha512', digest: 'e'.repeat(64), size: 999 }; }, enumerable: false });
  assert.deepEqual(validateBlobRef(ref), [], 'the crafted object still passes the K1 BlobRef validator');
  const source = gov.addSource({ id: 'proto-ref', kind: 'doc', contentRef: ref });
  assert.deepEqual(source.contentRef, { algorithm: 'sha256', digest: 'd'.repeat(64), size: 5 });
  assert.deepEqual(validateBlobRef(source.contentRef), []);
  assert.deepEqual(JSON.parse(store.get('SELECT content_ref_json AS j FROM governance_sources WHERE id = ?', 'proto-ref').j),
    { algorithm: 'sha256', digest: 'd'.repeat(64), size: 5 });
});

// [REGRESSION] fixed after the K3 red-team report: validation and persistence used to read caller getters
// at different times. Each field is now snapshotted once, validated, and that same snapshot is stored; a
// stateful getter is either rejected or persists exactly the digest it was validated with.
test('[REGRESSION] a stateful contentRef getter cannot pass validation with one digest and persist another', (t) => {
  const { gov } = setup(t, { withNode: false });
  let reads = 0;
  const ref = {
    algorithm: 'sha256',
    get digest() { reads += 1; return reads <= 2 ? 'a'.repeat(64) : 'not-a-digest'; },
    size: 5,
  };
  let source;
  try {
    source = gov.addSource({ id: 'drift-stateful', kind: 'doc', contentRef: ref });
  } catch (error) {
    assert.ok(error instanceof GovernanceError && error.code === 'GOVERNANCE_INVALID', 'rejecting a drifting getter is fine');
    return;
  }
  assert.deepEqual(validateBlobRef(source.contentRef), [], 'a stored contentRef must still satisfy the K1 BlobRef contract');
  assert.equal(gov.getSource('drift-stateful').contentRef.digest, 'a'.repeat(64), 'the stored digest must be the validated snapshot');
});
