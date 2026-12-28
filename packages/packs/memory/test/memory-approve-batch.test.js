// M7 recall fix: memory.approve-batch walks the same memory.review + write-gate + governance
// approval chain as promote(), is idempotent for already-processed items and caps one batch at 50.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { MemoryPackError, MEMORY_PACK_SERVICE, memoryPackPlugin } from '../src/index.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-memory-batch-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch { /* already disposed */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(memoryPackPlugin).whenReady();
  return {
    kernel,
    memory: kernel.ctx.get(MEMORY_PACK_SERVICE),
    graph: kernel.ctx.get('gamGraph'),
    governance: kernel.ctx.get('governance'),
    switches: kernel.ctx.get('featureSwitches'),
    store: kernel.ctx.get('sqliteStore'),
  };
}
const memoryError = (code) => (error) => error instanceof MemoryPackError && error.code === code;
const BASE = { text: 'Batch approval fixture', title: 'Batch fixture', theme: 'batch', kind: 'preference', confidence: 0.9 };

test('approveBatch uses the same memory.review permission as promote: switch off, blank reviewer and missing items all refuse before any write', async (t) => {
  const b = await boot(t);
  const candidate = b.memory.capture({ ...BASE, text: 'batch permission candidate' });
  const before = {
    node: b.memory.get(candidate.id),
    reviews: b.governance.listReviews({ nodeId: candidate.id }).length,
    revisions: b.store.get('SELECT COUNT(*) AS n FROM gam_node_revisions').n,
  };
  const items = [{ nodeId: candidate.id, expectedRevision: candidate.revision }];
  // memory.review is the single-approve permission switch; approveBatch must require it too.
  b.switches.setEnabled('memory.review', false);
  assert.throws(() => b.memory.approveBatch({ items, reviewer: 'alice' }), memoryError('MEMORY_FEATURE_DISABLED'));
  b.switches.setEnabled('memory.review', true);
  b.switches.setEnabled('memory.pack', false);
  assert.throws(() => b.memory.approveBatch({ items, reviewer: 'alice' }), memoryError('MEMORY_FEATURE_DISABLED'), 'memory.pack off cascades to review');
  b.switches.setEnabled('memory.pack', true);
  for (const reviewer of [undefined, '', '   ']) {
    assert.throws(() => b.memory.approveBatch({ items, ...(reviewer === undefined ? {} : { reviewer }) }), memoryError('MEMORY_REVIEW_REQUIRED'));
  }
  assert.throws(() => b.memory.approveBatch({ reviewer: 'alice' }), memoryError('MEMORY_INVALID'));
  assert.throws(() => b.memory.approveBatch({ items: [], reviewer: 'alice' }), memoryError('MEMORY_INVALID'));
  assert.throws(() => b.memory.approveBatch(null), memoryError('MEMORY_INVALID'));
  assert.deepEqual(b.memory.get(candidate.id), before.node, 'refused calls never change state or revision');
  assert.equal(b.governance.listReviews({ nodeId: candidate.id }).length, before.reviews);
  assert.equal(b.store.get('SELECT COUNT(*) AS n FROM gam_node_revisions').n, before.revisions);
});

test('approveBatch caps one batch at 50 items, reporting MEMORY_INVALID before touching any candidate', async (t) => {
  const b = await boot(t);
  const candidates = [];
  for (let i = 0; i < 51; i += 1) candidates.push(b.memory.capture({ ...BASE, title: 'batch-' + i, text: 'batch limit candidate ' + i }));
  const items = candidates.map((node) => ({ nodeId: node.id, expectedRevision: node.revision }));
  let error;
  try { b.memory.approveBatch({ items, reviewer: 'alice' }); } catch (caught) { error = caught; }
  assert.ok(error instanceof MemoryPackError);
  assert.equal(error.code, 'MEMORY_INVALID');
  assert.deepEqual(error.details, { max: 50, count: 51 });
  assert.equal(b.memory.list({ state: 'active' }).length, 0, 'an oversized batch refuses atomically');
  assert.equal(b.store.get('SELECT COUNT(*) AS n FROM gam_node_revisions').n, 51, 'only the 51 captures wrote node revisions');

  const fifty = b.memory.approveBatch({ items: items.slice(0, 50), reviewer: 'alice', note: 'batch ok' });
  assert.equal(fifty.ok, true);
  assert.equal(fifty.partial, false);
  assert.deepEqual(fifty.summary, { requested: 50, approved: 50, alreadyProcessed: 0, failed: 0 });
  assert.equal(b.memory.list({ state: 'active' }).length, 50);
  assert.equal(b.store.get('SELECT COUNT(*) AS n FROM gam_node_revisions').n, 101, '50 approvals went through write-gate transitions');
  assert.equal(b.memory.get(candidates[50].id).state, 'candidate', 'the over-limit item was not silently approved');
});

test('approveBatch is idempotent for already-active items, isolates per-item failures, and records one governance review per real approval', async (t) => {
  const b = await boot(t);
  const first = b.memory.capture({ ...BASE, title: 'batch first', text: 'batch first candidate' });
  const second = b.memory.capture({ ...BASE, title: 'batch second', text: 'batch second candidate' });
  const already = b.memory.promote({ nodeId: b.memory.capture({ ...BASE, title: 'batch active', text: 'batch already active' }).id, expectedRevision: 1, reviewer: 'seed' });
  const revisionsBefore = b.store.get('SELECT COUNT(*) AS n FROM gam_node_revisions').n;

  // A stale revision on a still-candidate item fails inside its own transaction (the governance
  // review is rolled back with it) and never blocks the other items.
  const mixed = b.memory.approveBatch({
    reviewer: 'alice', note: 'mixed batch',
    items: [
      { nodeId: first.id, expectedRevision: first.revision },
      { nodeId: second.id, expectedRevision: second.revision + 5 },
      { nodeId: already.id, expectedRevision: already.revision - 1 },
      { nodeId: 'missing-memory-node', expectedRevision: 1 },
    ],
  });
  assert.equal(mixed.ok, false);
  assert.equal(mixed.partial, true);
  assert.equal(mixed.action, 'memory.approve-batch');
  assert.equal(mixed.reviewer, 'alice');
  assert.deepEqual(mixed.summary, { requested: 4, approved: 1, alreadyProcessed: 1, failed: 2 });
  assert.equal(mixed.results[0].ok, true);
  assert.equal(mixed.results[0].status, 'approved');
  assert.equal(mixed.results[0].state, 'active');
  assert.equal(mixed.results[1].ok, false);
  assert.equal(mixed.results[1].code, 'WRITE_REVISION_CONFLICT');
  assert.equal(mixed.results[2].ok, true);
  assert.equal(mixed.results[2].status, 'already_processed');
  assert.equal(mixed.results[2].alreadyProcessed, true);
  assert.equal(mixed.results[3].ok, false);
  assert.equal(mixed.results[3].code, 'MEMORY_NODE_NOT_FOUND');
  assert.equal(b.memory.get(first.id).state, 'active');
  assert.equal(b.memory.get(second.id).state, 'candidate', 'failed item is untouched');
  assert.equal(b.governance.listReviews({ nodeId: first.id }).length, 1);
  assert.equal(b.governance.listReviews({ nodeId: first.id })[0].decision, 'approve');
  assert.equal(b.governance.listReviews({ nodeId: first.id })[0].reviewer, 'alice');
  assert.equal(b.governance.listReviews({ nodeId: first.id })[0].note, 'mixed batch');
  assert.equal(b.governance.listReviews({ nodeId: second.id }).length, 0, 'stale-revision review rolled back');
  assert.equal(b.governance.listReviews({ nodeId: already.id }).length, 1, 'already-active item keeps its earlier review only');
  assert.equal(b.store.get('SELECT COUNT(*) AS n FROM gam_node_revisions').n, revisionsBefore + 1, 'only one new write-gate transition was committed');

  // Repeating the exact request (with stale revisions) is idempotent: no error, no new writes.
  const afterFirst = { first: b.memory.get(first.id), second: b.memory.get(second.id), already: b.memory.get(already.id) };
  const revisionsAfter = b.store.get('SELECT COUNT(*) AS n FROM gam_node_revisions').n;
  const repeated = b.memory.approveBatch({
    reviewer: 'alice',
    items: [
      { nodeId: first.id, expectedRevision: first.revision },
      { nodeId: already.id, expectedRevision: already.revision },
    ],
  });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.partial, false);
  assert.deepEqual(repeated.summary, { requested: 2, approved: 0, alreadyProcessed: 2, failed: 0 });
  assert.deepEqual(repeated.results.map((entry) => [entry.status, entry.alreadyProcessed]), [['already_processed', true], ['already_processed', true]]);
  assert.deepEqual(b.memory.get(first.id), afterFirst.first, 'repeat approval never bumps revision');
  assert.equal(b.memory.get(first.id).revision, first.revision + 1);
  assert.equal(b.governance.listReviews({ nodeId: first.id }).length, 1, 'repeat approval adds no duplicate review');
  assert.equal(b.governance.listReviews({ nodeId: already.id }).length, 1);
  assert.equal(b.store.get('SELECT COUNT(*) AS n FROM gam_node_revisions').n, revisionsAfter, 'repeat approval writes no new node revision');

  // A non-candidate terminal state is not silently treated as approved.
  const rejected = b.memory.capture({ ...BASE, title: 'batch rejected', text: 'batch rejected candidate' });
  b.memory.reject({ nodeId: rejected.id, expectedRevision: rejected.revision, reviewer: 'alice', note: 'no' });
  const rejectedBatch = b.memory.approveBatch({ reviewer: 'alice', items: [{ nodeId: rejected.id, expectedRevision: rejected.revision + 1 }] });
  assert.equal(rejectedBatch.ok, false);
  assert.equal(rejectedBatch.results[0].ok, false);
  assert.equal(rejectedBatch.results[0].code, 'MEMORY_STATE_INVALID');
  assert.equal(b.memory.get(rejected.id).state, 'rejected');
});
