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
import { MemoryPackError, MEMORY_PACK_SERVICE, MEMORY_TYPE_ID, MEMORY_SWITCHES, memoryPackPlugin, registerMemoryDefinition } from '../src/index.js';
import { MEMORY_PACK_METHODS } from 'engram-contracts';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k4-memory-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch { /* already disposed */ } fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  const sqlite = kernel.plugin(sqliteStorePlugin, { dataRoot: root }); await sqlite.whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  const writeGate = kernel.plugin(writeGatePlugin); await writeGate.whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  const memoryHandle = kernel.plugin(memoryPackPlugin); await memoryHandle.whenReady();
  return {
    kernel, root, sqlite, writeGate, memoryHandle,
    memory: kernel.ctx.get(MEMORY_PACK_SERVICE),
    graph: kernel.ctx.get('gamGraph'),
    governance: kernel.ctx.get('governance'),
    switches: kernel.ctx.get('featureSwitches'),
    schemas: kernel.ctx.get('schemaRegistry'),
    store: kernel.ctx.get('sqliteStore'),
  };
}
function memoryError(code) { return (error) => error instanceof MemoryPackError && error.code === code; }
const BASE = { text: 'Use a fresh temp directory for every test.', title: 'Test temp', theme: 'testing', tags: ['node', 'temp'], kind: 'preference', confidence: 0.9 };

test('memory pack registers its type, switches and all frozen methods', async (t) => {
  const { memory, schemas, switches, kernel } = await boot(t);
  for (const method of MEMORY_PACK_METHODS) assert.equal(typeof memory[method], 'function', 'MemoryPack.' + method);
  assert.ok(schemas.has(MEMORY_TYPE_ID, 1));
  assert.equal(schemas.require(MEMORY_TYPE_ID, 1).initialState, 'candidate');
  for (const entry of MEMORY_SWITCHES) assert.ok(switches.get(entry.id));
  assert.equal(switches.isEnabled('memory.pack'), true);
  assert.equal(switches.isEnabled('memory.review'), true);
  assert.equal(registerMemoryDefinition, registerMemoryDefinition);
  assert.doesNotThrow(() => registerMemoryDefinition(schemas, switches), 're-register after dependency remount is idempotent');
  assert.ok(kernel.health.snapshot().some((entry) => entry.id.includes('memory-pack') && entry.state === 'active'));
});

test('capture writes a candidate, validates fields via schema and list filters by state/theme/kind/limit', async (t) => {
  const { memory, graph } = await boot(t);
  const node = memory.capture(BASE);
  assert.equal(node.typeId, MEMORY_TYPE_ID);
  assert.equal(node.schemaVersion, 1);
  assert.equal(node.state, 'candidate');
  assert.equal(node.revision, 1);
  assert.deepEqual({ ...node.data }, BASE);
  assert.equal(node.actor, 'memory-pack');
  assert.deepEqual(memory.get(node.id), node);
  assert.deepEqual(memory.list({ state: 'candidate' }).map((n) => n.id), [node.id]);
  assert.deepEqual(memory.list({ theme: 'testing' }).map((n) => n.id), [node.id]);
  assert.deepEqual(memory.list({ kind: 'preference' }).map((n) => n.id), [node.id]);
  assert.deepEqual(memory.list({ theme: 'other' }), []);
  assert.equal(memory.list({ limit: 1 }).length, 1);
  assert.throws(() => memory.list({ limit: 0 }), memoryError('MEMORY_INVALID'));
  assert.throws(() => memory.capture({ ...BASE, extra: 1 }), memoryError('MEMORY_INVALID'));
  assert.throws(() => memory.capture({ ...BASE, text: '' }), (e) => e.code === 'WRITE_VALIDATION_FAILED');
  assert.throws(() => memory.capture({ ...BASE, tags: new Array(17).fill('x') }), (e) => e.code === 'WRITE_VALIDATION_FAILED');
  assert.equal(graph.listNodes({ typeId: MEMORY_TYPE_ID }).length, 1);
  assert.throws(() => memory.get('missing'), memoryError('MEMORY_NODE_NOT_FOUND'));
});

test('feature switches refuse whole write paths; pack switch disables dependent features', async (t) => {
  const { memory, switches, graph } = await boot(t);
  switches.setEnabled('memory.capture', false);
  assert.throws(() => memory.capture(BASE), memoryError('MEMORY_FEATURE_DISABLED'));
  assert.equal(graph.listNodes({ typeId: MEMORY_TYPE_ID }).length, 0);
  switches.setEnabled('memory.capture', true);
  const node = memory.capture(BASE);
  switches.setEnabled('memory.review', false);
  assert.throws(() => memory.promote({ nodeId: node.id, expectedRevision: 1, reviewer: 'r' }), memoryError('MEMORY_FEATURE_DISABLED'));
  assert.equal(memory.get(node.id).state, 'candidate');
  switches.setEnabled('memory.review', true);
  switches.setEnabled('memory.pack', false);
  assert.throws(() => memory.capture(BASE), memoryError('MEMORY_FEATURE_DISABLED'));
  assert.throws(() => memory.promote({ nodeId: node.id, expectedRevision: 1, reviewer: 'r' }), memoryError('MEMORY_FEATURE_DISABLED'));
  assert.equal(memory.get(node.id).state, 'candidate');
});

test('promote/reject/contest/resolveContest/expire/retire follow the lifecycle and record reviews', async (t) => {
  const { memory, governance } = await boot(t);
  const a = memory.capture(BASE);
  assert.throws(() => memory.promote({ nodeId: a.id, expectedRevision: 1 }), memoryError('MEMORY_REVIEW_REQUIRED'));
  assert.equal(memory.get(a.id).state, 'candidate');
  const active = memory.promote({ nodeId: a.id, expectedRevision: 1, reviewer: 'alice', note: 'approved' });
  assert.equal(active.state, 'active'); assert.equal(active.revision, 2);
  assert.equal(governance.listReviews({ nodeId: a.id })[0].decision, 'approve');
  assert.throws(() => memory.contest({ nodeId: a.id, expectedRevision: 2, from: 'nowhere' }), memoryError('MEMORY_INVALID'));
  const contested = memory.contest({ nodeId: a.id, expectedRevision: 2, actor: 'bob', reason: 'conflict' });
  assert.equal(contested.state, 'contested');
  assert.throws(() => memory.resolveContest({ nodeId: a.id, expectedRevision: 2, reviewer: 'alice' }), (e) => e.code === 'WRITE_REVISION_CONFLICT');
  assert.equal(memory.get(a.id).state, 'contested');
  assert.equal(governance.listReviews({ nodeId: a.id }).length, 1, 'failed stale review is rolled back');
  const resolved = memory.resolveContest({ nodeId: a.id, expectedRevision: 3, reviewer: 'alice' });
  assert.equal(resolved.state, 'active');
  const expired = memory.expire({ nodeId: a.id, expectedRevision: 4, actor: 'ops' });
  assert.equal(expired.state, 'expired');
  const retired = memory.retire({ nodeId: a.id, expectedRevision: 5, reason: 'no longer relevant' });
  assert.equal(retired.state, 'retired');
  assert.throws(() => memory.retire({ nodeId: a.id, expectedRevision: 6 }), memoryError('MEMORY_STATE_INVALID'));
  const b = memory.capture(BASE);
  const rejected = memory.reject({ nodeId: b.id, expectedRevision: 1, reviewer: 'alice' });
  assert.equal(rejected.state, 'rejected');
  assert.equal(governance.listReviews({ nodeId: b.id }).at(-1).decision, 'reject');
});

test('supersede transitions the old node and adds a superseded-by edge in one transaction', async (t) => {
  const { memory, graph, writeGate } = await boot(t);
  const old = memory.promote({ nodeId: memory.capture({ ...BASE, title: 'Old' }).id, expectedRevision: 1, reviewer: 'alice' });
  const replacement = memory.promote({ nodeId: memory.capture({ ...BASE, title: 'New' }).id, expectedRevision: 1, reviewer: 'alice' });
  const superseded = memory.supersede({ nodeId: old.id, expectedRevision: 2, byNodeId: replacement.id, actor: 'alice' });
  assert.equal(superseded.state, 'superseded');
  assert.equal(superseded.revision, 3);
  const edges = graph.listEdges({ fromId: old.id, relation: 'superseded-by', toId: replacement.id });
  assert.equal(edges.length, 1);
  assert.equal(memory.get(replacement.id).state, 'active');
  assert.throws(() => memory.supersede({ nodeId: old.id, expectedRevision: 3, byNodeId: replacement.id }), memoryError('MEMORY_STATE_INVALID'));
  assert.throws(() => memory.supersede({ nodeId: replacement.id, expectedRevision: 2, byNodeId: replacement.id }), memoryError('MEMORY_INVALID'));
  assert.throws(() => memory.supersede({ nodeId: replacement.id, expectedRevision: 2, byNodeId: 'missing' }), memoryError('MEMORY_NODE_NOT_FOUND'));
  assert.equal(memory.get(replacement.id).state, 'active', 'invalid supersede preconditions do not transition');
});

test('evidence and feedback require a memory node and delegate to governance', async (t) => {
  const { memory, governance, graph } = await boot(t);
  const node = memory.capture(BASE);
  const source = governance.addSource({ kind: 'conversation', uri: 'session://m1' });
  const ev = memory.attachEvidence({ nodeId: node.id, sourceId: source.id, excerpt: 'quoted' });
  assert.equal(ev.nodeId, node.id); assert.equal(ev.stance, 'supports');
  assert.equal(governance.listEvidence({ nodeId: node.id }).length, 1);
  const fb = memory.recordFeedback({ nodeId: node.id, outcome: 'helped', note: 'worked' });
  assert.equal(fb.outcome, 'helped');
  assert.equal(governance.listFeedback({ nodeId: node.id }).length, 1);
  // A non-memory node is rejected before governance writes.
  const other = graph.createNode({ typeId: 'other.fact', schemaVersion: 1, state: 'candidate', data: {} });
  assert.throws(() => memory.attachEvidence({ nodeId: other.id, sourceId: source.id }), memoryError('MEMORY_WRONG_TYPE'));
  assert.throws(() => memory.recordFeedback({ nodeId: other.id, outcome: 'helped' }), memoryError('MEMORY_WRONG_TYPE'));
  assert.equal(governance.listEvidence({ nodeId: other.id }).length, 0);
});

test('remounting writeGate restarts memory pack without duplicate schema/switch registration failures', async (t) => {
  const { kernel, memoryHandle, memory, writeGate, switches } = await boot(t);
  const node = memory.capture(BASE);
  await writeGate.dispose();
  assert.notEqual(memoryHandle.state, 'active');
  const next = kernel.plugin(writeGatePlugin); await next.whenReady();
  await memoryHandle.whenReady();
  assert.equal(memoryHandle.state, 'active');
  assert.equal(kernel.switches.size, MEMORY_SWITCHES.length + 1, 'memory switches plus governance.auto-activate-explicit');
  const after = kernel.ctx.get(MEMORY_PACK_SERVICE);
  assert.ok(after);
  assert.equal(after.get(node.id).state, 'candidate');
  assert.equal(switches.isEnabled('memory.capture'), true);
  const more = after.capture({ ...BASE, title: 'After remount' });
  assert.equal(more.state, 'candidate');
});

test('promote is atomic: a forced transition failure rolls back its review record', async (t) => {
  const { memory, governance, store } = await boot(t);
  const node = memory.capture(BASE);
  store.exec("CREATE TRIGGER fail_memory_transition BEFORE UPDATE OF state ON gam_nodes WHEN NEW.state = 'active' BEGIN SELECT RAISE(ABORT, 'forced memory transition failure'); END");
  assert.throws(() => memory.promote({ nodeId: node.id, expectedRevision: 1, reviewer: 'alice' }), /forced memory transition failure|not authorized|SQLITE/i);
  assert.equal(memory.get(node.id).state, 'candidate');
  assert.equal(governance.listReviews({ nodeId: node.id }).length, 0);
  store.exec('DROP TRIGGER fail_memory_transition');
  const active = memory.promote({ nodeId: node.id, expectedRevision: 1, reviewer: 'alice' });
  assert.equal(active.state, 'active');
});
