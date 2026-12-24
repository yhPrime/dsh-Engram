import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { contentFsPlugin } from '../../content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { experiencePackPlugin } from '../../../packs/experience/src/index.js';
import { skillPackPlugin } from '../../../packs/skill/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { indexEnginePlugin } from '../../index-engine/src/index.js';
import { SleepRuntimeError, SLEEP_RUNTIME_SERVICE, sleepRuntimePlugin } from '../src/index.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k6-provenance-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(memoryPackPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  await kernel.plugin(sleepRuntimePlugin).whenReady();
  return { store: kernel.ctx.get('sqliteStore'), skill: kernel.ctx.get('skillPack'), sleep: kernel.ctx.get(SLEEP_RUNTIME_SERVICE) };
}
function insert(store, fields) {
  store.run('INSERT INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', fields.sourceId, fields.batchId, fields.itemIndex, fields.kind ?? 'skill', fields.status ?? 'created', fields.nodeId ?? null, fields.dedupeKey ?? null, null, null, fields.createdAt ?? '2026-12-24T00:00:00.000Z');
}
function snapshot(store) {
  return JSON.stringify(['engram_sleep_items', 'engram_sleep_batches', 'engram_sleep_dedupe', 'engram_sleep_cursors', 'engram_sleep_locks'].map((table) => [table, store.all('SELECT * FROM ' + table)]));
}

test('skillProvenance is a read-only lookup that returns null for unknown or non-skill nodes', async (t) => {
  const b = await boot(t);
  assert.equal(b.sleep.skillProvenance('missing-skill'), null);
  const skill = b.skill.draft({ name: 'Provenance target', description: 'read only', body: 'body' });
  assert.equal(b.sleep.skillProvenance(skill.id), null, 'a locally drafted skill has no sleep record');
  insert(b.store, { sourceId: 's-memory', batchId: 'b-memory', itemIndex: 0, kind: 'memory', nodeId: skill.id, createdAt: '2026-12-24T00:00:00.000Z' });
  assert.equal(b.sleep.skillProvenance(skill.id), null, 'non-skill sleep rows do not claim skill provenance');
  const before = snapshot(b.store);
  for (const bad of ['', '   ', 1, null, undefined, {}, []]) assert.throws(() => b.sleep.skillProvenance(bad), (error) => error instanceof SleepRuntimeError && error.code === 'SLEEP_INVALID');
  assert.equal(snapshot(b.store), before, 'lookup and rejects never write the sleep tables');
});

test('skillProvenance returns one frozen row with the documented fields and deterministic earliest ordering', async (t) => {
  const b = await boot(t);
  const skill = b.skill.draft({ name: 'Sleeped skill', description: 'has provenance', body: 'body' });
  insert(b.store, { sourceId: 's-late', batchId: 'b-z', itemIndex: 2, nodeId: skill.id, status: 'duplicate', dedupeKey: 'key-late', createdAt: '2026-12-24T02:00:00.000Z' });
  insert(b.store, { sourceId: 's-first', batchId: 'b-a', itemIndex: 1, nodeId: skill.id, dedupeKey: 'key-first', createdAt: '2026-12-24T00:00:00.000Z' });
  insert(b.store, { sourceId: 's-tie', batchId: 'b-a', itemIndex: 3, nodeId: skill.id, createdAt: '2026-12-24T00:00:00.000Z' });
  const before = snapshot(b.store);
  const first = b.sleep.skillProvenance(skill.id);
  assert.ok(first); assert.equal(Object.isFrozen(first), true);
  assert.deepEqual({ ...first }, { origin: 'sleep', nodeId: skill.id, sourceId: 's-first', batchId: 'b-a', itemIndex: 1, kind: 'skill', status: 'created', dedupeKey: 'key-first', createdAt: '2026-12-24T00:00:00.000Z' });
  assert.equal(b.sleep.skillProvenance(skill.id).sourceId, 's-first', 'repeated reads are stable');
  assert.equal(snapshot(b.store), before, 'repeated provenance reads never write');
  const another = b.skill.draft({ name: 'Another skill', description: 'second', body: 'body' });
  insert(b.store, { sourceId: 's-other', batchId: 'b-only', itemIndex: 0, nodeId: another.id, createdAt: '2026-12-24T03:00:00.000Z' });
  assert.equal(b.sleep.skillProvenance(another.id).sourceId, 's-other');
  assert.equal(b.sleep.skillProvenance(skill.id).sourceId, 's-first', 'other node rows do not leak into the lookup');
});
