// plan M5-5: index-engine incremental syncPending is a registrable background job. The domain
// checkpoint in engram_projection_checkpoints stays authoritative; the background job mirrors
// it as its cursor. No full rebuild is scheduled.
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
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { backgroundJobsPlugin } from '../../background-jobs/src/index.js';
import { INDEX_ENGINE_SERVICE, indexEnginePlugin } from '../src/index.js';

const JOB_ID = 'index-engine.sync-pending';

test('M5-5 late backgroundJobs registers index-engine sync-pending and the scheduled drain projects pending outbox with a mirrored checkpoint cursor', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-index-m55-job-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ }
  });
  const mount = async (plugin, config) => {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
    return handle;
  };
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(contentFsPlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(featureSwitchHubPlugin);
  await mount(embeddingLocalPlugin);
  await mount(indexEnginePlugin);
  const graph = kernel.ctx.get('gamGraph');
  const switches = kernel.ctx.get('featureSwitches');
  const engine = kernel.ctx.get(INDEX_ENGINE_SERVICE);
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'index-engine').optionalDependencies.backgroundJobs, 'unavailable');

  // No writeGate plugin is mounted here, so there is no synchronous mutation hook: this is a
  // genuine pending outbox row for the scheduled background job to consume incrementally.
  const node = graph.createNode({
    typeId: 'memory.fact', schemaVersion: 1, state: 'active', actor: 'm55-fixture', reason: 'seed pending outbox',
    data: { text: 'scheduled index sync token m55quokka', title: 'Scheduled index sync token', kind: 'fact', scope: 'global', tags: ['m55'] },
  });
  assert.equal(engine.status().pending, 1);
  assert.equal(engine.status().checkpoint, 0);
  assert.deepEqual(engine.searchLexical('m55quokka'), []);

  await mount(backgroundJobsPlugin);
  const scheduler = kernel.ctx.get('backgroundJobs');
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'index-engine').optionalDependencies.backgroundJobs, 'available');
  let job = scheduler.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.ok(job, 'index-engine registers its sync-pending job when backgroundJobs arrives late');
  assert.equal(job.enabled, true);
  assert.equal(job.status, 'pending');
  assert.equal(job.intervalMs, 60000);
  const deferralMs = Date.parse(job.nextRunAt) - Date.parse(job.createdAt);
  assert.ok(deferralMs >= 59999 && deferralMs <= 60001, 'first sync is deferred by one cadence interval: ' + deferralMs);
  assert.equal(job.lastStats, null);
  assert.equal(job.cursor, null);

  const due = Date.parse(job.nextRunAt);
  assert.equal((await scheduler.drain({ now: due - 1 })).selected, 0, 'first sync is deferred by one cadence interval');
  assert.equal(engine.status().pending, 1);
  assert.deepEqual(engine.searchLexical('m55quokka'), []);

  const drained = await scheduler.drain({ now: due });
  assert.equal(drained.status, 'ok');
  assert.equal(drained.succeeded, 1);
  assert.equal(drained.results[0].jobId, JOB_ID);
  assert.equal(drained.results[0].outcome, 'ok');
  assert.equal(drained.results[0].cursor, 1);
  job = scheduler.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(job.enabled, true);
  assert.equal(job.status, 'pending');
  assert.equal(job.attempts, 0);
  assert.equal(job.lastError, null);
  assert.equal(job.lastRunAt, new Date(due).toISOString());
  assert.equal(job.nextRunAt, new Date(due + 60000).toISOString());
  assert.equal(job.cursor, 1, 'job cursor mirrors the persisted projection checkpoint');
  assert.equal(job.lastStats.status, 'ok');
  assert.equal(job.lastStats.consumer, 'index-engine');
  assert.equal(job.lastStats.consumed, 1);
  assert.equal(job.lastStats.indexed, 1);
  assert.equal(job.lastStats.pendingOutbox, 0);
  assert.equal(job.lastStats.checkpoint, 1);
  assert.equal(job.lastStats.vectorStatus, 'ready');
  assert.equal(engine.status().pending, 0);
  assert.equal(engine.status().checkpoint, 1);
  assert.deepEqual(engine.searchLexical('m55quokka').map((candidate) => candidate.nodeId), [node.id], 'the scheduled handler really projected the pending outbox incrementally');

  // A later tick with the index switch off succeeds as paused stats without moving state.
  switches.setEnabled('retrieval.index', false);
  const paused = await scheduler.drain({ now: due + 60000 });
  assert.equal(paused.results[0].outcome, 'ok');
  job = scheduler.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(job.lastStats.status, 'paused');
  assert.equal(job.lastStats.code, 'INDEX_FEATURE_DISABLED');
  assert.equal(job.lastStats.consumed, 0);
  assert.equal(job.lastStats.checkpoint, 1);
  assert.equal(job.cursor, 1);
  assert.equal(engine.status().checkpoint, 1);
  switches.setEnabled('retrieval.index', true);
  assert.deepEqual(engine.searchLexical('m55quokka').map((candidate) => candidate.nodeId), [node.id], 'pausing a scheduled tick did not lose the projected doc');
});

test('M5-5 detach on backgroundJobs provider loss disables the persisted sync job and remount reattaches the real incremental handler', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-index-m55-detach-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ }
  });
  const mount = async (plugin, config) => {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
    return handle;
  };
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(contentFsPlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(featureSwitchHubPlugin);
  await mount(embeddingLocalPlugin);
  await mount(indexEnginePlugin);
  const graph = kernel.ctx.get('gamGraph');
  const engine = kernel.ctx.get(INDEX_ENGINE_SERVICE);
  const node = graph.createNode({
    typeId: 'memory.fact', schemaVersion: 1, state: 'active', actor: 'm55-detach', reason: 'seed pending outbox',
    data: { text: 'detached scheduled index sync token m55narwhal', title: 'Detached scheduled index sync token', kind: 'fact', scope: 'global', tags: ['m55'] },
  });
  assert.equal(engine.status().pending, 1);
  assert.equal(engine.status().checkpoint, 0);
  assert.deepEqual(engine.searchLexical('m55narwhal'), []);

  const firstHandle = kernel.plugin(backgroundJobsPlugin, { autoStart: false });
  await firstHandle.whenReady();
  const first = kernel.ctx.get('backgroundJobs');
  const initial = first.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.ok(initial);
  assert.equal(initial.enabled, true);
  const due = Date.parse(initial.nextRunAt);

  await firstHandle.dispose();
  const afterLoss = kernel.healthSnapshot().find((record) => record.name === 'index-engine');
  assert.equal(afterLoss.state, 'active');
  assert.equal(afterLoss.optionalDependencies.backgroundJobs, 'unavailable');
  const detached = first.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(detached.enabled, false, 'provider loss persists enabled:false on the job row');
  assert.equal(detached.nextRunAt, initial.nextRunAt, 'detach preserves the persisted schedule');
  const oldDrain = await first.drain({ now: due });
  assert.equal(oldDrain.selected, 0, 'the old scheduler has no due enabled job after detach');
  assert.equal(oldDrain.succeeded, 0);
  assert.equal(engine.status().pending, 1, 'detached drain leaves pending outbox work untouched');
  assert.equal(engine.status().checkpoint, 0);
  assert.deepEqual(engine.searchLexical('m55narwhal'), []);

  const secondHandle = kernel.plugin(backgroundJobsPlugin, { autoStart: false });
  await secondHandle.whenReady();
  const second = kernel.ctx.get('backgroundJobs');
  assert.notEqual(second, first, 'remount provides a fresh scheduler instance');
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'index-engine').optionalDependencies.backgroundJobs, 'available');
  const reattached = second.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(reattached.enabled, true, 'remount re-enables the persisted job row');
  assert.equal(reattached.status, 'pending');
  assert.equal(reattached.nextRunAt, initial.nextRunAt, 'remount preserves the persisted schedule row');
  const remountDrain = await second.drain({ now: due });
  assert.equal(remountDrain.status, 'ok');
  assert.equal(remountDrain.selected, 1);
  assert.equal(remountDrain.succeeded, 1);
  assert.equal(remountDrain.results[0].jobId, JOB_ID);
  assert.equal(remountDrain.results[0].outcome, 'ok');
  assert.equal(remountDrain.results[0].cursor, 1);
  assert.equal(remountDrain.results[0].stats.consumer, 'index-engine');
  assert.equal(remountDrain.results[0].stats.consumed, 1);
  assert.equal(remountDrain.results[0].stats.indexed, 1);
  assert.equal(remountDrain.results[0].stats.pendingOutbox, 0);
  assert.equal(remountDrain.results[0].stats.checkpoint, 1);
  assert.equal(engine.status().pending, 0, 'the reattached real handler consumed the retained pending outbox work incrementally');
  assert.equal(engine.status().checkpoint, 1);
  assert.deepEqual(engine.searchLexical('m55narwhal').map((candidate) => candidate.nodeId), [node.id]);
});
