// plan M5-5: auto-production cold drain is a registrable background job; the scheduler (not
// this package) owns cadence, lease, retry/backoff and job stats. Hot/pre-step and startup
// recovery behavior stay owned by auto-production.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { backgroundJobsPlugin } from '../../background-jobs/src/index.js';
import { autoProductionPlugin, AUTO_PRODUCTION_SERVICE } from '../src/index.js';

const JOB_ID = 'auto-production.cold-drain';

function setup(t, prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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
  return { root, kernel, mount };
}

function observedEvent() {
  return {
    eventId: 'job-session:1', occurredAt: new Date().toISOString(), kind: 'user.message', actorRole: 'user',
    payloadRef: 'raw/events/job-session/1.jsonl', projectId: null, taskId: null, turnId: 'turn-1',
    sourceKind: 'conversation', text: 'A plain cold-path observation with no explicit remember command',
  };
}

test('M5-5 late-mounted backgroundJobs registers the cold-drain job and its scheduled drain runs runCold', async (t) => {
  const { root, kernel, mount } = setup(t, 'engram-auto-m55-drain-');
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(featureSwitchHubPlugin);
  const autoHandle = await mount(autoProductionPlugin);
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'auto-production').optionalDependencies.backgroundJobs, 'unavailable');
  const auto = kernel.ctx.get(AUTO_PRODUCTION_SERVICE);
  const observed = auto.observe(observedEvent());
  assert.equal(observed.accepted, true);
  assert.equal(auto.status().pending, 1);
  assert.equal(auto.status().hotPending, 0);

  await mount(backgroundJobsPlugin);
  const scheduler = kernel.ctx.get('backgroundJobs');
  const record = kernel.healthSnapshot().find((entry) => entry.name === 'auto-production');
  assert.equal(record.optionalDependencies.backgroundJobs, 'available');
  let job = scheduler.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.ok(job, 'auto-production cold-drain job is registered when the optional scheduler arrives late');
  assert.equal(job.enabled, true);
  assert.equal(job.status, 'pending');
  assert.equal(job.intervalMs, 60000);
  assert.equal(job.attempts, 0);
  assert.equal(job.lastStats, null);
  const deferralMs = Date.parse(job.nextRunAt) - Date.parse(job.createdAt);
  assert.ok(deferralMs >= 59999 && deferralMs <= 60001, 'first drain is deferred by one cadence interval: ' + deferralMs);

  const due = Date.parse(job.nextRunAt);
  const early = await scheduler.drain({ now: due - 1 });
  assert.equal(early.selected, 0);
  assert.equal(auto.status().pending, 1, 'the cold batch is untouched before the job is due');

  const drained = await scheduler.drain({ now: due });
  assert.equal(drained.status, 'ok');
  assert.equal(drained.succeeded, 1);
  assert.equal(drained.results.length, 1);
  assert.equal(drained.results[0].jobId, JOB_ID);
  assert.equal(drained.results[0].outcome, 'ok');
  job = scheduler.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(job.status, 'pending');
  assert.equal(job.enabled, true);
  assert.equal(job.attempts, 0);
  assert.equal(job.lastError, null);
  assert.equal(job.lastRunAt, new Date(due).toISOString());
  assert.equal(job.lastStats.mode, 'cold');
  assert.equal(job.lastStats.trigger, 'scheduled');
  assert.equal(job.lastStats.status, 'ok');
  assert.equal(job.lastStats.processed, 1);
  assert.equal(job.lastStats.done, 1);
  assert.equal(job.lastStats.candidates, 0);
  assert.deepEqual([...job.lastStats.errors], []);
  assert.equal(job.cursor, null, 'per-session Event Journal cursors remain the domain authority');
  assert.equal(auto.status().pending, 0);
  assert.equal(auto.status().batches.done, 1);
  assert.equal(auto.status().events, 1);
});

test('M5-5 background.jobs off keeps auto-production active without a registration error and enabling registers the job', async (t) => {
  const { root, kernel, mount } = setup(t, 'engram-auto-m55-switch-');
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(featureSwitchHubPlugin);
  const switches = kernel.ctx.get('featureSwitches');
  await mount(backgroundJobsPlugin, { autoStart: false });
  const scheduler = kernel.ctx.get('backgroundJobs');
  switches.setEnabled('background.jobs', false);
  await mount(autoProductionPlugin);
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'auto-production').state, 'active');
  assert.equal(switches.isEnabled('background.jobs'), false);
  assert.equal(scheduler.status().status, 'paused');

  switches.setEnabled('background.jobs', true);
  assert.equal(switches.isEnabled('background.jobs'), true);
  const jobs = scheduler.status().jobs;
  assert.deepEqual(jobs.map((entry) => entry.jobId), [JOB_ID]);
  assert.equal(jobs[0].enabled, true);
  assert.equal(jobs[0].intervalMs, 60000);
  assert.equal(scheduler.status().timerActive, false, 'autoStart:false exercises registration without a real timer');
});

test('M5-5 detach on backgroundJobs provider loss disables the persisted job and remount reattaches the real cold handler', async (t) => {
  const { root, kernel, mount } = setup(t, 'engram-auto-m55-detach-');
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(featureSwitchHubPlugin);
  await mount(autoProductionPlugin);
  const auto = kernel.ctx.get(AUTO_PRODUCTION_SERVICE);
  const firstHandle = kernel.plugin(backgroundJobsPlugin, { autoStart: false });
  await firstHandle.whenReady();
  const first = kernel.ctx.get('backgroundJobs');
  const initial = first.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.ok(initial);
  assert.equal(initial.enabled, true);
  const due = Date.parse(initial.nextRunAt);
  assert.equal(auto.observe(observedEvent()).accepted, true);
  assert.equal(auto.status().pending, 1);

  await firstHandle.dispose();
  const afterLoss = kernel.healthSnapshot().find((record) => record.name === 'auto-production');
  assert.equal(afterLoss.state, 'active');
  assert.equal(afterLoss.optionalDependencies.backgroundJobs, 'unavailable');
  const detached = first.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(detached.enabled, false, 'provider loss persists enabled:false on the job row');
  assert.equal(detached.nextRunAt, initial.nextRunAt, 'detach preserves the persisted schedule');
  const oldDrain = await first.drain({ now: due });
  assert.equal(oldDrain.selected, 0, 'the old scheduler has no due enabled job after detach');
  assert.equal(oldDrain.succeeded, 0);
  assert.equal(auto.status().pending, 1, 'detached drain leaves pending cold work untouched');
  assert.equal(auto.status().batches.done, 0);

  const secondHandle = kernel.plugin(backgroundJobsPlugin, { autoStart: false });
  await secondHandle.whenReady();
  const second = kernel.ctx.get('backgroundJobs');
  assert.notEqual(second, first, 'remount provides a fresh scheduler instance');
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'auto-production').optionalDependencies.backgroundJobs, 'available');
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
  assert.equal(remountDrain.results[0].stats.mode, 'cold');
  assert.equal(remountDrain.results[0].stats.trigger, 'scheduled');
  assert.equal(remountDrain.results[0].stats.processed, 1);
  assert.equal(remountDrain.results[0].stats.done, 1);
  assert.equal(auto.status().pending, 0, 'the reattached real handler consumed the retained pending cold work');
  assert.equal(auto.status().batches.done, 1);
});
