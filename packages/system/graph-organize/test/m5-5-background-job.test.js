// plan M5-5: the existing graph-organize expireDue TTL sweep is exposed only as an optional
// background-jobs handler. The scheduler owns cadence/lease/retry; graph-organize keeps its own
// synchronous sweep semantics and never uses a timer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { backgroundJobsPlugin } from '../../background-jobs/src/index.js';
import { registerMemoryDefinition } from '../../../packs/memory/src/index.js';
import { registerExperienceDefinition } from '../../../packs/experience/src/index.js';
import { GRAPH_ORGANIZE_SERVICE, graphOrganizePlugin } from '../src/index.js';

const JOB_ID = 'graph-organize.expire-due';
const DUE_JOB_ID = 'graph-organize.organize-due';

test('M5-5 graph-organize registers expire-due only when backgroundJobs arrives and its scheduled drain runs the real TTL sweep', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-graph-m55-job-'));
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
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(writeGatePlugin);
  await mount(featureSwitchHubPlugin);
  await mount(governancePlugin);
  const schemas = kernel.ctx.get('schemaRegistry');
  const switches = kernel.ctx.get('featureSwitches');
  registerMemoryDefinition(schemas, switches);
  registerExperienceDefinition(schemas, switches);
  await mount(graphOrganizePlugin);
  const graph = kernel.ctx.get('gamGraph');
  const gate = kernel.ctx.get('writeGate');
  const organizer = kernel.ctx.get(GRAPH_ORGANIZE_SERVICE);
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'graph-organize').optionalDependencies.backgroundJobs, 'unavailable');

  let node = gate.submit({
    kind: 'node.create', typeId: 'memory.fact', schemaVersion: 1, actor: 'm55-fixture',
    data: { text: 'TTL job due memory', kind: 'fact', scope: 'repo', environment: 'ci', validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-01-05T00:00:00.000Z' },
  });
  node = gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: node.revision, toState: 'active', actor: 'm55-fixture' });
  assert.equal(graph.getNode(node.id).state, 'active');

  await mount(backgroundJobsPlugin);
  const scheduler = kernel.ctx.get('backgroundJobs');
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'graph-organize').optionalDependencies.backgroundJobs, 'available');
  const job = scheduler.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.ok(job, 'graph-organize registers its expire-due job when backgroundJobs arrives late');
  assert.equal(job.enabled, true);
  assert.equal(job.status, 'pending');
  assert.equal(job.intervalMs, 60000);
  const dueJob = scheduler.status().jobs.find((entry) => entry.jobId === DUE_JOB_ID);
  assert.ok(dueJob, 'graph-organize also registers its organize-due job when backgroundJobs arrives late');
  assert.equal(dueJob.enabled, true);
  assert.equal(dueJob.status, 'pending');
  assert.equal(dueJob.intervalMs, 15000);
  assert.equal(dueJob.maxAttempts, 100);
  const deferralMs = Date.parse(job.nextRunAt) - Date.parse(job.createdAt);
  assert.ok(deferralMs >= 59999 && deferralMs <= 60001, 'first TTL sweep is deferred by one cadence interval: ' + deferralMs);
  const dueDeferralMs = Date.parse(dueJob.nextRunAt) - Date.parse(dueJob.createdAt);
  assert.ok(dueDeferralMs >= 14999 && dueDeferralMs <= 15001, 'first organize sweep is deferred by one 15s cadence interval: ' + dueDeferralMs);
  assert.equal(job.lastStats, null);
  assert.equal(job.cursor, null);

  const earliest = Math.min(Date.parse(job.nextRunAt), Date.parse(dueJob.nextRunAt));
  assert.equal((await scheduler.drain({ now: earliest - 1 })).selected, 0, 'first sweeps are deferred by one cadence interval');
  assert.equal(graph.getNode(node.id).state, 'active');

  const due = Date.parse(job.nextRunAt);
  const drained = await scheduler.drain({ now: due });
  assert.equal(drained.status, 'ok');
  assert.equal(drained.succeeded, 2);
  const expireResult = drained.results.find((result) => result.jobId === JOB_ID);
  const dueResult = drained.results.find((result) => result.jobId === DUE_JOB_ID);
  assert.equal(expireResult.outcome, 'ok');
  assert.equal(dueResult.outcome, 'ok');
  assert.equal(dueResult.stats.mode, 'organize-due');
  const after = scheduler.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(after.enabled, true);
  assert.equal(after.status, 'pending');
  assert.equal(after.attempts, 0);
  assert.equal(after.lastError, null);
  assert.equal(after.lastRunAt, new Date(due).toISOString());
  assert.equal(after.nextRunAt, new Date(due + 60000).toISOString());
  assert.equal(after.lastStats.status, 'ok');
  assert.equal(after.lastStats.state, 'ok');
  assert.equal(after.lastStats.enabled, true);
  assert.ok(after.lastStats.scanned >= 1);
  assert.ok(after.lastStats.due >= 1);
  assert.equal(after.lastStats.transitioned, 1);
  assert.equal(after.lastStats.expired, 1);
  assert.equal(after.lastStats.staled, 0);
  assert.equal(after.lastStats.remainingDue, 0);
  assert.deepEqual(after.lastStats.errors, []);
  assert.equal(after.lastStats.results.length, 1);
  assert.equal(after.lastStats.results[0].nodeId, node.id);
  assert.equal(after.lastStats.results[0].fromState, 'active');
  assert.equal(after.lastStats.results[0].toState, 'expired');
  assert.equal(graph.getNode(node.id).state, 'expired', 'the scheduled handler ran the real expireDue sweep');

  // The same handler sees graph.organize paused as a successful job result with paused stats.
  switches.setEnabled('graph.organize', false);
  const paused = await scheduler.drain({ now: due + 60000 });
  const pausedExpire = paused.results.find((result) => result.jobId === JOB_ID);
  const pausedDue = paused.results.find((result) => result.jobId === DUE_JOB_ID);
  assert.equal(pausedExpire.outcome, 'ok');
  assert.equal(pausedDue.outcome, 'ok');
  assert.equal(pausedDue.stats.status, 'paused');
  const pausedJob = scheduler.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(pausedJob.lastStats.status, 'paused');
  assert.equal(pausedJob.lastStats.enabled, false);
  assert.equal(pausedJob.lastStats.code, 'GRAPH_ORGANIZE_FEATURE_DISABLED');
  assert.equal(pausedJob.lastStats.transitioned, 0);
  assert.deepEqual(pausedJob.lastStats.results, []);

  switches.setEnabled('graph.organize', true);
  const resumed = organizer.expireDue({});
  assert.equal(resumed.status, 'ok');
  assert.equal(resumed.transitioned, 0, 'already expired nodes are idempotently skipped after a paused scheduled sweep');
});

test('M5-5 detach on backgroundJobs provider loss disables the persisted TTL job and remount reattaches the real sweep handler', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-graph-m55-detach-'));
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
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(writeGatePlugin);
  await mount(featureSwitchHubPlugin);
  await mount(governancePlugin);
  const schemas = kernel.ctx.get('schemaRegistry');
  const switches = kernel.ctx.get('featureSwitches');
  registerMemoryDefinition(schemas, switches);
  registerExperienceDefinition(schemas, switches);
  await mount(graphOrganizePlugin);
  const graph = kernel.ctx.get('gamGraph');
  const gate = kernel.ctx.get('writeGate');
  let node = gate.submit({
    kind: 'node.create', typeId: 'memory.fact', schemaVersion: 1, actor: 'm55-detach',
    data: { text: 'TTL detach pending memory', kind: 'fact', scope: 'repo', environment: 'ci', validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2026-01-05T00:00:00.000Z' },
  });
  node = gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: node.revision, toState: 'active', actor: 'm55-detach' });
  assert.equal(graph.getNode(node.id).state, 'active');

  const firstHandle = kernel.plugin(backgroundJobsPlugin, { autoStart: false });
  await firstHandle.whenReady();
  const first = kernel.ctx.get('backgroundJobs');
  const initial = first.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.ok(initial);
  assert.equal(initial.enabled, true);
  const due = Date.parse(initial.nextRunAt);

  await firstHandle.dispose();
  const afterLoss = kernel.healthSnapshot().find((record) => record.name === 'graph-organize');
  assert.equal(afterLoss.state, 'active');
  assert.equal(afterLoss.optionalDependencies.backgroundJobs, 'unavailable');
  const detached = first.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(detached.enabled, false, 'provider loss persists enabled:false on the job row');
  assert.equal(detached.nextRunAt, initial.nextRunAt, 'detach preserves the persisted schedule');
  const oldDrain = await first.drain({ now: due });
  assert.equal(oldDrain.selected, 0, 'the old scheduler has no due enabled job after detach');
  assert.equal(oldDrain.succeeded, 0);
  assert.equal(graph.getNode(node.id).state, 'active', 'detached drain leaves the due TTL transition pending');

  const secondHandle = kernel.plugin(backgroundJobsPlugin, { autoStart: false });
  await secondHandle.whenReady();
  const second = kernel.ctx.get('backgroundJobs');
  assert.notEqual(second, first, 'remount provides a fresh scheduler instance');
  assert.equal(kernel.healthSnapshot().find((record) => record.name === 'graph-organize').optionalDependencies.backgroundJobs, 'available');
  const reattached = second.status().jobs.find((entry) => entry.jobId === JOB_ID);
  assert.equal(reattached.enabled, true, 'remount re-enables the persisted job row');
  assert.equal(reattached.status, 'pending');
  assert.equal(reattached.nextRunAt, initial.nextRunAt, 'remount preserves the persisted schedule row');
  const remountDrain = await second.drain({ now: due });
  assert.equal(remountDrain.status, 'ok');
  assert.equal(remountDrain.selected, 2);
  assert.equal(remountDrain.succeeded, 2);
  const remountExpire = remountDrain.results.find((result) => result.jobId === JOB_ID);
  const remountDue = remountDrain.results.find((result) => result.jobId === DUE_JOB_ID);
  assert.equal(remountExpire.outcome, 'ok');
  assert.equal(remountDue.outcome, 'ok');
  assert.equal(remountExpire.stats.status, 'ok');
  assert.equal(remountExpire.stats.transitioned, 1);
  assert.equal(remountExpire.stats.expired, 1);
  assert.equal(remountExpire.stats.results[0].nodeId, node.id);
  assert.equal(remountExpire.stats.results[0].fromState, 'active');
  assert.equal(remountExpire.stats.results[0].toState, 'expired');
  assert.equal(graph.getNode(node.id).state, 'expired', 'the reattached real handler swept the retained pending TTL transition');
});
