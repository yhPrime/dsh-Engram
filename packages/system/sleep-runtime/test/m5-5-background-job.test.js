// plan M5-5: the legacy sleep-runtime plugin remains opt-in and keeps its own lock/cursor. When
// backgroundJobs is available the plugin registers one scheduled run job; the scheduler owns
// cadence/lease/retry and the job mirrors cursorAfter/stats from the real sleep run.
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
import { backgroundJobsPlugin } from '../../background-jobs/src/index.js';
import { SLEEP_RUNTIME_SERVICE, sleepRuntimePlugin } from '../src/index.js';

const JOB_ID = 'sleep-runtime.run';

test('M5-5 legacy sleep-runtime registers a scheduled job when backgroundJobs arrives late and the drain mirrors run cursorAfter/stats', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-sleep-m55-job-'));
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
  await mount(writeGatePlugin);
  await mount(governancePlugin);
  await mount(featureSwitchHubPlugin);
  await mount(memoryPackPlugin);
  await mount(experiencePackPlugin);
  await mount(skillPackPlugin);
  await mount(embeddingLocalPlugin);
  await mount(indexEnginePlugin);
  const sourceCalls = [];
  const extractorCalls = [];
  const source = {
    async listCompleted(request) {
      sourceCalls.push({ ...request });
      if (request.after !== null) return [];
      return [{ id: 'm55-batch-1', cursor: 'm55-cursor-1', completed: true, sessionId: 'm55-session' }];
    },
  };
  const extractor = {
    async extract(request) {
      extractorCalls.push({ batchId: request.batch.id, cursor: request.cursor, sourceId: request.sourceId });
      return { items: [{ kind: 'memory', data: { text: 'Scheduled sleep memory m55narwhal', title: 'Scheduled sleep memory', theme: 'sleep' } }], model: 'm55-stub', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } };
    },
  };
  await mount(sleepRuntimePlugin, { source, extractor });
  const sleep = kernel.ctx.get(SLEEP_RUNTIME_SERVICE);
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'sleep-runtime').optionalDependencies.backgroundJobs, 'unavailable');
  assert.equal(sourceCalls.length, 0, 'mounting the legacy plugin does not run extraction by itself');
  assert.equal(sleep.getCursor(), null);

  await mount(backgroundJobsPlugin);
  const scheduler = kernel.ctx.get('backgroundJobs');
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'sleep-runtime').optionalDependencies.backgroundJobs, 'available');
  let job = scheduler.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.ok(job, 'legacy sleep-runtime registers its run job when backgroundJobs arrives late');
  assert.equal(job.enabled, true);
  assert.equal(job.status, 'pending');
  assert.equal(job.intervalMs, 60000);
  const deferralMs = Date.parse(job.nextRunAt) - Date.parse(job.createdAt);
  assert.ok(deferralMs >= 59999 && deferralMs <= 60001, 'first scheduled sleep run is deferred by one cadence interval: ' + deferralMs);
  assert.equal(job.lastStats, null);
  assert.equal(job.cursor, null);
  assert.equal(sourceCalls.length, 0);

  const due = Date.parse(job.nextRunAt);
  assert.equal((await scheduler.drain({ now: due - 1, jobIds: [JOB_ID] })).selected, 0, 'first scheduled sleep run is deferred by one cadence interval');
  assert.equal(sourceCalls.length, 0);
  assert.equal(sleep.getCursor(), null);

  const drained = await scheduler.drain({ now: due, jobIds: [JOB_ID] });
  const sleepResult = drained.results.find((entry) => entry.jobId === JOB_ID);
  assert.equal(sleepResult.outcome, 'ok');
  assert.equal(sleepResult.cursor, 'm55-cursor-1');
  assert.equal(drained.failed, 0);
  assert.equal(sourceCalls.length, 1);
  assert.deepEqual(sourceCalls[0], { after: null, limit: 20 });
  assert.equal(extractorCalls.length, 1);
  assert.deepEqual(extractorCalls[0], { batchId: 'm55-batch-1', cursor: null, sourceId: 'session' });
  job = scheduler.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(job.enabled, true);
  assert.equal(job.status, 'pending');
  assert.equal(job.attempts, 0);
  assert.equal(job.lastError, null);
  assert.equal(job.lastRunAt, new Date(due).toISOString());
  assert.equal(job.nextRunAt, new Date(due + 60000).toISOString());
  assert.equal(job.cursor, 'm55-cursor-1', 'job cursor mirrors the domain cursorAfter');
  assert.equal(job.lastStats.status, 'succeeded');
  assert.equal(job.lastStats.trigger, 'scheduled');
  assert.equal(job.lastStats.sourceId, 'session');
  assert.equal(job.lastStats.cursorBefore, null);
  assert.equal(job.lastStats.cursorAfter, 'm55-cursor-1');
  assert.equal(job.lastStats.batches.length, 1);
  assert.equal(job.lastStats.batches[0].batchId, 'm55-batch-1');
  assert.equal(job.lastStats.items.created, 1);
  assert.equal(job.lastStats.items.failed, 0);
  assert.deepEqual([...job.lastStats.models], ['m55-stub']);
  assert.equal(sleep.getCursor(), 'm55-cursor-1');
  assert.equal(sleep.status().lock.held, false, 'the domain single-flight lock is released after the scheduled run');
  assert.match(job.lastStats.runId, /^sleep-/);
  assert.equal(kernel.ctx.get('governance').listRuns().some((run) => run.id === job.lastStats.runId && run.status === 'succeeded'), true);
  assert.equal(kernel.ctx.get('memoryPack').list({ state: 'candidate' }).length >= 1, true, 'the scheduled run really created the candidate/draft through the existing sleep path');
});

test('M5-5 detach on backgroundJobs provider loss disables the persisted sleep job and remount reattaches the real scheduled run handler', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-sleep-m55-detach-'));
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
  await mount(writeGatePlugin);
  await mount(governancePlugin);
  await mount(featureSwitchHubPlugin);
  await mount(memoryPackPlugin);
  await mount(experiencePackPlugin);
  await mount(skillPackPlugin);
  await mount(embeddingLocalPlugin);
  await mount(indexEnginePlugin);
  const sourceCalls = [];
  const extractorCalls = [];
  const source = {
    async listCompleted(request) {
      sourceCalls.push({ ...request });
      if (request.after !== null) return [];
      return [{ id: 'm55-detach-batch-1', cursor: 'm55-detach-cursor-1', completed: true, sessionId: 'm55-detach-session' }];
    },
  };
  const extractor = {
    async extract(request) {
      extractorCalls.push({ batchId: request.batch.id, cursor: request.cursor, sourceId: request.sourceId });
      return { items: [{ kind: 'memory', data: { text: 'Reattached scheduled sleep memory m55axolotl', title: 'Reattached scheduled sleep memory', theme: 'sleep' } }], model: 'm55-stub', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } };
    },
  };
  await mount(sleepRuntimePlugin, { source, extractor });
  const sleep = kernel.ctx.get(SLEEP_RUNTIME_SERVICE);
  const memoryPack = kernel.ctx.get('memoryPack');

  const firstHandle = kernel.plugin(backgroundJobsPlugin, { autoStart: false });
  await firstHandle.whenReady();
  const first = kernel.ctx.get('backgroundJobs');
  const initial = first.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.ok(initial);
  assert.equal(initial.enabled, true);
  const due = Date.parse(initial.nextRunAt);

  await firstHandle.dispose();
  const afterLoss = kernel.healthSnapshot().find((record) => record.name === 'sleep-runtime');
  assert.equal(afterLoss.state, 'active');
  assert.equal(afterLoss.optionalDependencies.backgroundJobs, 'unavailable');
  const detached = first.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(detached.enabled, false, 'provider loss persists enabled:false on the job row');
  assert.equal(detached.nextRunAt, initial.nextRunAt, 'detach preserves the persisted schedule');
  const oldDrain = await first.drain({ now: due, jobIds: [JOB_ID] });
  assert.equal(oldDrain.selected, 0, 'the old scheduler has no due enabled job after detach');
  assert.equal(oldDrain.succeeded, 0);
  assert.equal(sourceCalls.length, 0, 'detached drain does not invoke the sleep source');
  assert.equal(extractorCalls.length, 0);
  assert.equal(sleep.getCursor(), null, 'detached drain does not advance the pending sleep work');
  assert.equal(memoryPack.list({ state: 'candidate' }).length, 0);

  const secondHandle = kernel.plugin(backgroundJobsPlugin, { autoStart: false });
  await secondHandle.whenReady();
  const second = kernel.ctx.get('backgroundJobs');
  assert.notEqual(second, first, 'remount provides a fresh scheduler instance');
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'sleep-runtime').optionalDependencies.backgroundJobs, 'available');
  const reattached = second.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(reattached.enabled, true, 'remount re-enables the persisted job row');
  assert.equal(reattached.status, 'pending');
  assert.equal(reattached.nextRunAt, initial.nextRunAt, 'remount preserves the persisted schedule row');
  const remountDrain = await second.drain({ now: due, jobIds: [JOB_ID] });
  const sleepResult = remountDrain.results.find((entry) => entry.jobId === JOB_ID);
  assert.equal(remountDrain.status, 'ok');
  assert.equal(remountDrain.selected, 1);
  assert.equal(remountDrain.succeeded, 1);
  assert.equal(sleepResult.outcome, 'ok');
  assert.equal(sleepResult.cursor, 'm55-detach-cursor-1');
  assert.equal(sleepResult.stats.status, 'succeeded');
  assert.equal(sleepResult.stats.trigger, 'scheduled');
  assert.equal(sleepResult.stats.cursorAfter, 'm55-detach-cursor-1');
  assert.equal(sleepResult.stats.items.created, 1);
  assert.equal(sourceCalls.length, 1, 'the reattached real handler ran the retained pending sleep work');
  assert.equal(extractorCalls.length, 1);
  assert.equal(sleep.getCursor(), 'm55-detach-cursor-1');
  assert.equal(sleep.status().lock.held, false);
  assert.equal(memoryPack.list({ state: 'candidate' }).length >= 1, true);
});
