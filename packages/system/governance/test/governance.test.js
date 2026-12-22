import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore, sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { GamGraph, gamGraphPlugin } from '../../gam-graph/src/index.js';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { GOVERNANCE_METHODS } from 'engram-contracts';
import { GovernanceStore, GovernanceError, GOVERNANCE_MIGRATION, governancePlugin, GOVERNANCE_SERVICE } from '../src/index.js';

const BLOB_REF = { algorithm: 'sha256', digest: 'a'.repeat(64), size: 5 };
function setup(t, withNode = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k3-gov-'));
  const store = new SqliteStore({ dataRoot: root });
  const graph = new GamGraph(store);
  graph.ensureSchema();
  store.migrate([GOVERNANCE_MIGRATION]);
  const gov = new GovernanceStore(store);
  const node = withNode ? graph.createNode({ typeId: 'test.item', schemaVersion: 1, state: 'candidate', data: { text: 'x' } }) : undefined;
  t.after(() => { try { store.close(); } catch { /* already closed */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  return { root, store, graph, gov, node };
}
function govError(code) { return (error) => error instanceof GovernanceError && error.code === code; }

test('governance migration v4 applies once, all frozen port methods exist and unknown lookups return undefined', (t) => {
  const { store, gov } = setup(t);
  assert.equal(GOVERNANCE_MIGRATION.version, 4);
  assert.equal(GOVERNANCE_MIGRATION.name, 'governance-v0');
  for (const method of GOVERNANCE_METHODS) assert.equal(typeof gov[method], 'function', 'GovernanceStore.' + method);
  assert.deepEqual(store.migrate([GOVERNANCE_MIGRATION]), { applied: [], skipped: [4] });
  assert.equal(gov.getSource('missing'), undefined);
  assert.equal(gov.getRun('missing'), undefined);
});

test('sources store metadata, BlobRef content, filters and reject duplicates/invalid input', (t) => {
  const { gov } = setup(t, false);
  const source = gov.addSource({ kind: 'document', uri: 'file:///note.md', title: 'Note', contentRef: BLOB_REF, occurredAt: '2026-12-22T00:00:00.000Z', metadata: { author: 'u1', n: 1 } });
  assert.equal(source.kind, 'document');
  assert.deepEqual(source.contentRef, BLOB_REF);
  assert.deepEqual(source.metadata, { author: 'u1', n: 1 });
  assert.equal(source.occurredAt, '2026-12-22T00:00:00.000Z');
  assert.equal(typeof source.createdAt, 'string');
  assert.deepEqual(gov.getSource(source.id), source);
  assert.deepEqual(gov.listSources({ kind: 'document' }), [source]);
  assert.deepEqual(gov.listSources({ kind: 'other' }), []);
  assert.equal(gov.listSources().length, 1);
  assert.throws(() => gov.addSource({ id: source.id, kind: 'document' }), govError('GOVERNANCE_DUPLICATE'));
  assert.throws(() => gov.addSource({ kind: 'document', contentRef: { ...BLOB_REF, digest: 'bad' } }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.addSource({ kind: '' }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.addSource({ kind: 'document', metadata: { x: 1n } }), govError('GOVERNANCE_INVALID'));
  assert.equal(gov.listSources().length, 1);
});

test('evidence defaults independenceKey to the source and supports stance/filter queries', (t) => {
  const { gov, node } = setup(t);
  const s1 = gov.addSource({ kind: 'conversation', uri: 'conv://1' });
  const s2 = gov.addSource({ kind: 'document', uri: 'doc://2' });
  const e1 = gov.addEvidence({ nodeId: node.id, sourceId: s1.id, excerpt: 'quote', actor: 'tester' });
  const e2 = gov.addEvidence({ nodeId: node.id, sourceId: s2.id, stance: 'contradicts', independenceKey: 'same-origin', id: 'ev-2' });
  assert.equal(e1.stance, 'supports');
  assert.equal(e1.independenceKey, s1.id);
  assert.equal(e1.excerpt, 'quote');
  assert.equal(e2.id, 'ev-2');
  assert.equal(e2.stance, 'contradicts');
  assert.equal(gov.listEvidence({ nodeId: node.id }).length, 2);
  assert.deepEqual(gov.listEvidence({ nodeId: node.id, stance: 'contradicts' }), [e2]);
  assert.equal(gov.listEvidence({ sourceId: s1.id }).length, 1);
  assert.throws(() => gov.addEvidence({ nodeId: 'missing', sourceId: s1.id }), govError('GOVERNANCE_NOT_FOUND'));
  assert.throws(() => gov.addEvidence({ nodeId: node.id, sourceId: 'missing' }), govError('GOVERNANCE_NOT_FOUND'));
  assert.throws(() => gov.addEvidence({ nodeId: node.id, sourceId: s1.id, stance: 'maybe' }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.addEvidence({ nodeId: node.id, sourceId: s1.id, id: e1.id }), govError('GOVERNANCE_DUPLICATE'));
  assert.equal(gov.listEvidence({ nodeId: node.id }).length, 2);
});

test('reviews and feedback are append-only records tied to an existing node', (t) => {
  const { gov, node } = setup(t);
  const review = gov.recordReview({ nodeId: node.id, decision: 'approve', reviewer: 'reviewer', note: 'looks good' });
  assert.equal(review.decision, 'approve');
  assert.equal(review.reviewer, 'reviewer');
  assert.equal(gov.listReviews({ nodeId: node.id }).length, 1);
  assert.equal(gov.listReviews({ decision: 'reject' }).length, 0);
  assert.throws(() => gov.recordReview({ nodeId: node.id, decision: 'maybe', reviewer: 'r' }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.recordReview({ nodeId: 'missing', decision: 'approve', reviewer: 'r' }), govError('GOVERNANCE_NOT_FOUND'));
  const fb = gov.recordFeedback({ nodeId: node.id, outcome: 'helped', actor: 'user', note: 'used it' });
  assert.equal(fb.outcome, 'helped');
  assert.equal(gov.listFeedback({ nodeId: node.id }).length, 1);
  assert.equal(gov.listFeedback({ outcome: 'hurt' }).length, 0);
  assert.throws(() => gov.recordFeedback({ nodeId: node.id, outcome: 'unknown' }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.recordFeedback({ nodeId: 'missing', outcome: 'helped' }), govError('GOVERNANCE_NOT_FOUND'));
});

test('runs are created running and can be finished exactly once with JSON cursors/stats', (t) => {
  const { gov } = setup(t, false);
  const run = gov.startRun({ kind: 'sleep', cursorBefore: { seq: 4 } });
  assert.equal(run.status, 'running');
  assert.deepEqual(run.cursorBefore, { seq: 4 });
  assert.equal(run.endedAt, null);
  assert.equal(gov.listRuns({ status: 'running' }).length, 1);
  const finished = gov.finishRun({ id: run.id, status: 'succeeded', cursorAfter: { seq: 9 }, stats: { processed: 5 } });
  assert.equal(finished.status, 'succeeded');
  assert.deepEqual(finished.cursorAfter, { seq: 9 });
  assert.deepEqual(finished.stats, { processed: 5 });
  assert.equal(gov.listRuns({ status: 'succeeded' }).length, 1);
  assert.throws(() => gov.finishRun({ id: run.id, status: 'failed' }), govError('GOVERNANCE_CONFLICT'));
  assert.throws(() => gov.finishRun({ id: 'missing', status: 'failed' }), govError('GOVERNANCE_NOT_FOUND'));
  assert.throws(() => gov.startRun({ kind: '' }), govError('GOVERNANCE_INVALID'));
  assert.throws(() => gov.finishRun({ id: run.id, status: 'running' }), govError('GOVERNANCE_INVALID'));
});

test('governance records survive close and reopen', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k3-gov-reopen-'));
  let store = new SqliteStore({ dataRoot: root });
  let graph = new GamGraph(store); graph.ensureSchema(); store.migrate([GOVERNANCE_MIGRATION]);
  let gov = new GovernanceStore(store);
  const node = graph.createNode({ typeId: 'test.item', schemaVersion: 1, state: 'candidate', data: {} });
  const source = gov.addSource({ kind: 'conversation' });
  gov.addEvidence({ nodeId: node.id, sourceId: source.id });
  gov.recordReview({ nodeId: node.id, decision: 'defer', reviewer: 'r' });
  gov.recordFeedback({ nodeId: node.id, outcome: 'neutral' });
  const run = gov.startRun({ kind: 'sleep' });
  gov.finishRun({ id: run.id, status: 'cancelled' });
  store.close();
  store = new SqliteStore({ dataRoot: root });
  try {
    graph = new GamGraph(store); graph.ensureSchema(); store.migrate([GOVERNANCE_MIGRATION]);
    gov = new GovernanceStore(store);
    assert.equal(gov.listSources().length, 1);
    assert.equal(gov.listEvidence({ nodeId: node.id }).length, 1);
    assert.equal(gov.listReviews({ nodeId: node.id }).length, 1);
    assert.equal(gov.listFeedback({ nodeId: node.id }).length, 1);
    assert.equal(gov.listRuns().length, 1);
    assert.equal(gov.listRuns()[0].status, 'cancelled');
  } finally { store.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});

test('governancePlugin joins sqliteStore and gamGraph in a kernel and exposes the service', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k3-gov-kernel-'));
  const kernel = createKernel();
  try {
    await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
    await kernel.plugin(gamGraphPlugin).whenReady();
    await kernel.plugin(governancePlugin).whenReady();
    const gov = kernel.ctx.get(GOVERNANCE_SERVICE);
    assert.ok(gov instanceof GovernanceStore);
    const graph = kernel.ctx.get('gamGraph');
    const node = graph.createNode({ typeId: 'test.item', schemaVersion: 1, state: 'candidate', data: {} });
    const source = gov.addSource({ kind: 'manual' });
    assert.equal(gov.addEvidence({ nodeId: node.id, sourceId: source.id }).sourceId, source.id);
    assert.deepEqual(kernel.ctx.sqliteStore.all('SELECT version, name FROM schema_migrations ORDER BY version'), [
      { version: 1, name: 'gam-core-v0' }, { version: 4, name: 'governance-v0' },
    ]);
  } finally {
    await kernel.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
test('stateful getters on governance inputs are read once: validated values cannot drift before insertion', (t) => {
  const { gov, node } = setup(t);
  let kindReads = 0;
  const source = gov.addSource({ id: 'getter-source', get kind() { kindReads += 1; return kindReads === 1 ? 'conversation' : 'mutated'; } });
  assert.equal(kindReads, 1);
  assert.equal(source.kind, 'conversation');
  let reviewerReads = 0;
  const review = gov.recordReview({ nodeId: node.id, decision: 'approve', get reviewer() { reviewerReads += 1; return reviewerReads === 1 ? 'alice' : 'mallory'; } });
  assert.equal(reviewerReads, 1);
  assert.equal(review.reviewer, 'alice');
  let outcomeReads = 0;
  const feedback = gov.recordFeedback({ nodeId: node.id, get outcome() { outcomeReads += 1; return outcomeReads === 1 ? 'helped' : 'hurt'; } });
  assert.equal(outcomeReads, 1);
  assert.equal(feedback.outcome, 'helped');
  let cursorReads = 0;
  const run = gov.startRun({ kind: 'sleep', get cursorBefore() { cursorReads += 1; return cursorReads === 1 ? { seq: 1 } : { seq: 99 }; } });
  assert.equal(cursorReads, 1);
  assert.deepEqual(run.cursorBefore, { seq: 1 });
  let refReads = 0;
  const ref = { algorithm: 'sha256', digest: 'a'.repeat(64), size: 1 };
  const holder = { kind: 'document', get contentRef() { refReads += 1; return refReads === 1 ? ref : null; } };
  assert.equal(gov.addSource(holder).contentRef.digest, ref.digest);
  assert.equal(refReads, 1);
});
