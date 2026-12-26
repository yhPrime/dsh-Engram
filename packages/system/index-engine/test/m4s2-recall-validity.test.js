// M4 S2: graph validity fields are projected into index docs, and semanticStep caches are filter-keyed.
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
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { INDEX_ENGINE_SERVICE, indexEnginePlugin } from '../src/index.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4s2-index-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  for (const [plugin, options] of [
    [sqliteStorePlugin, { dataRoot: root }], [contentFsPlugin, { dataRoot: root }], [schemaRegistryPlugin], [gamGraphPlugin],
    [featureSwitchHubPlugin], [embeddingLocalPlugin, {}], [writeGatePlugin], [governancePlugin], [memoryPackPlugin], [indexEnginePlugin],
  ]) await kernel.plugin(plugin, options).whenReady();
  return {
    store: kernel.ctx.get('sqliteStore'), graph: kernel.ctx.get('gamGraph'), memory: kernel.ctx.get('memoryPack'),
    index: kernel.ctx.get(INDEX_ENGINE_SERVICE),
  };
}

test('node projection copies canonical validity/scope/environment for real graph nodes and asOf filters them', async (t) => {
  const { store, memory, index } = await boot(t);
  const window = memory.capture({
    text: 'Use pnpm for the workspace build', title: 'Build tool', kind: 'fact', theme: 'build',
    scope: 'repo', environment: 'ci', validFrom: '2026-01-01T08:00:00.123456789+08:00', validUntil: '2026-02-01T00:00:00Z',
  });
  const active = memory.capture({ text: 'Always use tabs in Go', kind: 'preference', theme: 'style', scope: 'repo', environment: 'ci' });
  assert.equal(index.rebuild().indexed, 2);
  const row = store.get('SELECT valid_from, valid_until, scope, environment FROM engram_index_docs WHERE node_id = ?', window.id);
  assert.equal(row.valid_from, '2026-01-01T00:00:00.123Z');
  assert.equal(row.valid_until, '2026-02-01T00:00:00.000Z');
  assert.equal(row.scope, 'repo');
  assert.equal(row.environment, 'ci');
  assert.equal(store.get('SELECT valid_from, valid_until FROM engram_index_docs WHERE node_id = ?', active.id).valid_from, null);
  const base = { typeIds: ['memory.fact'], states: ['candidate'], scope: 'repo', environment: 'ci' };
  const hits = (options) => index.searchLexical('workspace build', options).map((hit) => hit.nodeId);
  assert.deepEqual(hits({ ...base, asOf: '2026-01-01T00:00:00.123Z' }), [window.id], 'validFrom is inclusive at canonical UTC instant');
  assert.deepEqual(hits({ ...base, asOf: '2026-01-31T23:59:59.999Z' }), [window.id]);
  assert.equal(hits({ ...base, asOf: '2026-02-01T00:00:00.000Z' }).includes(window.id), false, 'validUntil is exclusive');
  assert.equal(hits({ ...base, asOf: '2025-12-31T23:59:59.999Z' }).includes(window.id), false);
  assert.equal(hits({ ...base, scope: 'other', asOf: '2026-01-15T00:00:00Z' }).length, 0);
  assert.equal(hits({ ...base, environment: 'prod', asOf: '2026-01-15T00:00:00Z' }).length, 0);
  assert.deepEqual(index.searchLexical('Always use tabs', { ...base, asOf: '2026-03-01T00:00:00Z' }).map((hit) => hit.nodeId), [active.id], 'unbounded nodes remain visible');
});

test('semanticStep cacheKey separates filter-specific plans without changing the snapshot hash', async (t) => {
  const { index } = await boot(t);
  index.semanticObserve({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '统一索引的 scope 过滤', projectId: 'engram', taskId: 'S2', seq: 1 });
  let calls = 0;
  const compute = (snapshot) => { calls += 1; return Object.freeze({ tag: 'plan-' + calls, project: snapshot.project }); };
  const a1 = index.semanticStep({ compute, cacheKey: 'scope=repo&environment=ci' });
  const a2 = index.semanticStep({ compute, cacheKey: 'scope=repo&environment=ci' });
  assert.equal(a1.computed, true); assert.equal(a1.reused, false); assert.equal(calls, 1);
  assert.equal(a2.computed, false); assert.equal(a2.reused, true); assert.equal(calls, 1); assert.equal(a2.result, a1.result);
  assert.equal(a2.snapshotHash, a1.snapshotHash);
  const b1 = index.semanticStep({ compute, cacheKey: 'scope=repo&environment=prod' });
  assert.equal(b1.computed, true); assert.equal(b1.reused, false); assert.equal(calls, 2); assert.notEqual(b1.result, a1.result);
  assert.equal(b1.snapshotHash, a1.snapshotHash);
  const b2 = index.semanticStep({ compute, cacheKey: 'scope=repo&environment=prod' });
  assert.equal(b2.reused, true); assert.equal(calls, 2);
  const default1 = index.semanticStep({ compute });
  assert.equal(default1.computed, true); assert.equal(calls, 3);
  assert.equal(index.semanticStep({ compute }).reused, true); assert.equal(calls, 3);
  assert.throws(() => index.semanticStep({ compute, cacheKey: '' }), TypeError);
  assert.throws(() => index.semanticStep({ compute, cacheKey: 7 }), TypeError);
});
