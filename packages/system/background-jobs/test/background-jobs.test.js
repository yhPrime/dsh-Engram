// M5-3a standalone background-jobs package tests (temp roots, explicit clocks, leases, drain, timer/plugin).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SqliteStore } from '../../sqlite-store/src/index.js';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import {
  BackgroundJobs, BackgroundJobsError, BACKGROUND_JOBS_MIGRATION, BACKGROUND_JOBS_SWITCHES,
  BACKGROUND_JOBS_SWITCH_ID, BACKGROUND_JOBS_DEFAULTS, backgroundJobsPlugin, BACKGROUND_JOBS_SERVICE,
} from '../src/index.js';

const err = (code) => (error) => error instanceof BackgroundJobsError && error.code === code;
const T0 = '2026-01-01T00:00:00.000Z';
const iso = (ms) => new Date(ms).toISOString();

function setup(t, { enabled = true, governance = null, tickMs = 1000 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m5-bg-'));
  const store = new SqliteStore({ dataRoot: root });
  store.migrate([BACKGROUND_JOBS_MIGRATION]);
  let on = enabled;
  const switches = { isEnabled: (id) => id === BACKGROUND_JOBS_SWITCH_ID && on };
  const runner = new BackgroundJobs({ store, switches, governance, tickMs, owner: 'test-owner' });
  t.after(() => {
    try { runner.stop(); } catch { /* ignore */ }
    try { store.close(); } catch { /* already closed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  return { root, store, switches, runner, setEnabled: (value) => { on = value; } };
}

function fakeGovernance() {
  const started = [];
  const finished = [];
  return {
    started, finished,
    startRun(input) { started.push(input); return { id: input.id, kind: input.kind, status: 'running' }; },
    finishRun(input) { finished.push(input); return { id: input.id, status: input.status }; },
  };
}

const counts = (store) => ({
  jobs: store.get('SELECT COUNT(*) AS n FROM engram_background_jobs').n,
  leases: store.get('SELECT COUNT(*) AS n FROM engram_background_leases').n,
});

test('migration v6 creates jobs/leases with constraints and the package surfaces are frozen', (t) => {
  const { store, runner } = setup(t);
  assert.equal(BACKGROUND_JOBS_MIGRATION.version, 6);
  assert.equal(BACKGROUND_JOBS_MIGRATION.name, 'background-jobs-v0');
  assert.equal(Object.isFrozen(BACKGROUND_JOBS_MIGRATION), true);
  assert.equal(Object.isFrozen(BACKGROUND_JOBS_SWITCHES), true);
  assert.equal(BACKGROUND_JOBS_SWITCHES[0].id, 'background.jobs');
  assert.equal(BACKGROUND_JOBS_SWITCHES[0].default, true);
  assert.equal(BACKGROUND_JOBS_DEFAULTS.tickMs, 1000);
  assert.deepEqual(store.all('SELECT version, name FROM schema_migrations ORDER BY version'), [{ version: 6, name: 'background-jobs-v0' }]);
  assert.deepEqual(store.all("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'engram_background_%' ORDER BY name").map((row) => row.name), ['engram_background_jobs', 'engram_background_leases']);
  assert.throws(() => store.run("INSERT INTO engram_background_jobs (job_id,schedule_json,status,enabled,next_run_at,attempts,max_attempts,created_at,updated_at) VALUES ('bad','{}','weird',1,?,0,1,?,?)", T0, T0, T0), /CHECK constraint failed/);
  assert.throws(() => store.run("INSERT INTO engram_background_jobs (job_id,schedule_json,status,enabled,next_run_at,attempts,max_attempts,created_at,updated_at) VALUES ('bad2','{}','pending',2,?,0,1,?,?)", T0, T0, T0), /CHECK constraint failed/, 'enabled must be 0/1');
  assert.equal(runner.status().status, 'ready');
  assert.deepEqual(runner.status().jobs, []);
  const ledger = fs.readFileSync(new URL('../../../../docs/architecture/migration-ledger.md', import.meta.url), 'utf8');
  assert.match(ledger, /\| 5 \| index-projection-v0 \| index-engine \|/);
  assert.match(ledger, /\| 6 \| background-jobs-v0 \| background-jobs \|/);
});

test('schedule validates input and preserves persisted progress on re-registration', async (t) => {
  const { runner, store } = setup(t);
  const handler = () => ({ cursor: { n: 1 } });
  assert.throws(() => runner.schedule({ id: 'x' }), err('BACKGROUND_INVALID'));
  assert.throws(() => runner.schedule({ id: 'x', handler, extra: 1 }), err('BACKGROUND_INVALID'));
  assert.throws(() => runner.schedule({ id: '', handler }), err('BACKGROUND_INVALID'));
  assert.throws(() => runner.schedule({ id: 'x', handler, intervalMs: 0 }), err('BACKGROUND_INVALID'));
  assert.throws(() => runner.schedule({ id: 'x', handler, maxAttempts: 0 }), err('BACKGROUND_INVALID'));
  assert.throws(() => runner.schedule({ id: 'x', handler, backoffBaseMs: 10, backoffMaxMs: 5 }), err('BACKGROUND_INVALID'));
  assert.throws(() => runner.schedule({ id: 'x', handler, dueAt: 'not-a-date' }), err('BACKGROUND_INVALID'));
  assert.throws(() => runner.schedule({ id: 'x', handler, dueAt: Number.MAX_SAFE_INTEGER }), err('BACKGROUND_INVALID'));
  assert.equal(counts(store).jobs, 0);
  const job = runner.schedule({ id: 'job.preserve', handler, intervalMs: 1000, dueAt: T0 });
  assert.equal(job.nextRunAt, T0);
  let first = await runner.drain({ now: T0 });
  assert.equal(first.status, 'ok'); assert.equal(first.succeeded, 1);
  assert.deepEqual(runner.cursor('job.preserve'), { n: 1 });
  const after = runner.status().jobs[0];
  assert.equal(after.nextRunAt, iso(Date.parse(T0) + 1000));
  // Re-registering after a restart must not reset cursor/next_run/attempts/status.
  const again = runner.schedule({ id: 'job.preserve', handler: () => ({ cursor: { n: 2 } }), intervalMs: 1000, dueAt: '2030-01-01T00:00:00Z' });
  assert.deepEqual(again.cursor, { n: 1 });
  assert.equal(again.nextRunAt, after.nextRunAt);
  assert.equal(again.enabled, true);
  const next = await runner.drain({ now: after.nextRunAt });
  assert.equal(next.succeeded, 1);
  assert.deepEqual(runner.cursor('job.preserve'), { n: 2 });
});

test('lease CAS blocks concurrent/unexpired holders, expires at lease_until, renews only the held run, releases once', (t) => {
  const { runner, store } = setup(t);
  runner.schedule({ id: 'job.lease', handler: () => ({}), intervalMs: 1000, dueAt: T0, leaseMs: 100 });
  assert.throws(() => runner.lease('missing', { now: T0 }), err('BACKGROUND_JOB_UNKNOWN'));
  assert.throws(() => runner.cursor('missing'), err('BACKGROUND_JOB_UNKNOWN'));
  assert.equal(runner.cursor('job.lease'), null);
  const at0 = Date.parse(T0);
  const lease1 = runner.lease('job.lease', { now: T0 });
  assert.equal(lease1.jobId, 'job.lease'); assert.equal(lease1.owner, 'test-owner');
  assert.equal(lease1.acquiredAt, T0); assert.equal(lease1.leaseUntil, iso(at0 + 100));
  assert.equal(runner.lease('job.lease', { now: T0 }), null, 'unexpired lease blocks');
  assert.equal(runner.lease('job.lease', { now: iso(at0 + 99) }), null);
  assert.equal(runner.status().jobs[0].lease.runId, lease1.runId);
  const lease2 = runner.lease('job.lease', { now: iso(at0 + 100), owner: 'other-owner', runId: 'run-two' });
  assert.ok(lease2);
  assert.notEqual(lease2.runId, lease1.runId);
  assert.equal(lease2.owner, 'other-owner');
  assert.throws(() => runner.renewLease(lease1, { now: iso(at0 + 100), ttlMs: 100 }), err('BACKGROUND_LEASE_LOST'));
  assert.throws(() => runner.releaseLease(lease1), err('BACKGROUND_LEASE_LOST'));
  const renewed = runner.renewLease(lease2, { now: iso(at0 + 150), ttlMs: 200 });
  assert.equal(renewed.runId, 'run-two'); assert.equal(renewed.leaseUntil, iso(at0 + 350));
  assert.equal(runner.renewLease(lease2, { now: iso(at0 + 160) }).leaseUntil, iso(at0 + 160 + 100), 'default ttl from job schedule');
  assert.equal(runner.releaseLease(lease2), true);
  assert.throws(() => runner.releaseLease(lease2), err('BACKGROUND_LEASE_LOST'));
  assert.equal(runner.status().jobs[0].lease, null);
  const lease3 = runner.lease('job.lease', { now: iso(at0 + 160) });
  assert.ok(lease3, 'after release the still-due job can be leased again');
  assert.equal(runner.releaseLease(lease3), true);
});

test('drain runs due jobs, defaults cursor preservation, supports jobIds/limit, and completes one-shot jobs disabled', async (t) => {
  const { runner, store } = setup(t);
  const seen = [];
  let aCalls = 0;
  const a = runner.schedule({ id: 'job.a', intervalMs: 60000, dueAt: T0, handler: async (ctx) => {
    seen.push({ ...ctx });
    aCalls += 1;
    return aCalls === 1 ? { cursor: { n: 1 }, stats: { processed: 1 } } : { stats: { processed: aCalls } };
  } });
  assert.equal(a.nextRunAt, T0);
  const b = runner.schedule({ id: 'job.b', intervalMs: 3600000, dueAt: T0, handler: () => ({ stats: { b: true } }) });
  assert.equal(b.jobId, 'job.b');
  const first = await runner.drain({ now: T0, limit: 1 });
  assert.equal(first.status, 'ok'); assert.equal(first.selected, 1); assert.equal(first.leased, 1); assert.equal(first.succeeded, 1); assert.equal(first.failed, 0);
  assert.equal(first.results[0].jobId, 'job.a');
  assert.equal(seen.length, 1); assert.equal(seen[0].jobId, 'job.a'); assert.equal(seen[0].trigger, 'drain'); assert.equal(seen[0].cursor, null); assert.equal(seen[0].now, T0); assert.equal(seen[0].leaseUntil, iso(Date.parse(T0) + 30000)); assert.equal(seen[0].lease.owner, 'test-owner');
  let st = runner.status();
  assert.equal(st.jobs.find((j) => j.jobId === 'job.a').nextRunAt, iso(Date.parse(T0) + 60000));
  assert.deepEqual(st.jobs.find((j) => j.jobId === 'job.a').cursor, { n: 1 });
  assert.deepEqual(st.jobs.find((j) => j.jobId === 'job.a').lastStats, { processed: 1 });
  assert.equal(st.jobs.find((j) => j.jobId === 'job.b').cursor, null);
  const second = await runner.drain({ now: T0 });
  assert.equal(second.selected, 1); assert.equal(second.succeeded, 1); assert.equal(second.results[0].jobId, 'job.b');
  assert.deepEqual(runner.cursor('job.b'), null);
  // job.a's next run returns no cursor: the existing cursor must stay; one-shot job is disabled after success.
  const third = await runner.drain({ now: iso(Date.parse(T0) + 60000) });
  assert.equal(third.status, 'ok'); assert.equal(third.succeeded, 1); assert.equal(third.results[0].jobId, 'job.a');
  assert.deepEqual(runner.cursor('job.a'), { n: 1 });
  const afterA = runner.status().jobs.find((j) => j.jobId === 'job.a');
  assert.equal(afterA.nextRunAt, iso(Date.parse(T0) + 120000)); assert.equal(afterA.attempts, 0); assert.equal(afterA.lease, null);
  const once = runner.schedule({ id: 'job.once', dueAt: T0, handler: () => ({ cursor: { done: true }, stats: { once: 1 } }) });
  assert.equal(once.intervalMs, null);
  const fourth = await runner.drain({ now: iso(Date.parse(T0) + 120000), jobIds: ['job.once'] });
  assert.equal(fourth.selected, 1); assert.equal(fourth.succeeded, 1);
  const onceAfter = runner.status().jobs.find((j) => j.jobId === 'job.once');
  assert.equal(onceAfter.enabled, false); assert.equal(onceAfter.status, 'pending'); assert.deepEqual(onceAfter.cursor, { done: true }); assert.deepEqual(onceAfter.lastStats, { once: 1 });
  const fifth = await runner.drain({ now: '2030-01-01T00:00:00Z', jobIds: ['job.once'] });
  assert.equal(fifth.selected, 0);
  // Re-registering a completed one-shot without explicit enabled preserves disabled state.
  runner.schedule({ id: 'job.once', dueAt: T0, handler: () => ({}) });
  assert.equal(runner.status().jobs.find((j) => j.jobId === 'job.once').enabled, false);
  await assert.rejects(() => runner.drain({ limit: 0 }), err('BACKGROUND_INVALID'));
  await assert.rejects(() => runner.drain({ unknown: 1 }), err('BACKGROUND_INVALID'));
  assert.equal(counts(store).jobs, 3);
});

test('concurrent drain calls share one in-flight promise and execute the handler once', async (t) => {
  const { runner, store } = setup(t);
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  runner.schedule({ id: 'job.single', intervalMs: 1000, dueAt: T0, handler: async () => { calls += 1; await gate; return { cursor: { calls } }; } });
  const p1 = runner.drain({ now: T0 });
  const p2 = runner.drain({ now: T0 });
  assert.equal(p1, p2);
  assert.equal(runner.status().draining, true);
  assert.equal(calls, 1);
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, r2);
  assert.equal(r1.succeeded, 1); assert.equal(calls, 1);
  assert.equal(runner.status().draining, false);
  assert.deepEqual(runner.cursor('job.single'), { calls: 1 });
  assert.deepEqual(counts(store), { jobs: 1, leases: 0 });
});

test('expired crashed lease is taken over by drain; active lease is not run', async (t) => {
  const { runner, store } = setup(t);
  let calls = 0;
  runner.schedule({ id: 'job.crash', intervalMs: 1000, dueAt: T0, leaseMs: 100, handler: () => { calls += 1; return { cursor: { calls } }; } });
  const crashed = runner.lease('job.crash', { now: T0, runId: 'crashed-run' });
  assert.ok(crashed);
  const blocked = await runner.drain({ now: T0 });
  assert.equal(blocked.selected, 1); assert.equal(blocked.leased, 0); assert.equal(blocked.succeeded, 0); assert.equal(calls, 0);
  assert.equal(runner.status().jobs[0].lease.runId, 'crashed-run');
  assert.deepEqual(runner.cursor('job.crash'), null);
  const takeover = await runner.drain({ now: iso(Date.parse(T0) + 100) });
  assert.equal(takeover.status, 'ok'); assert.equal(takeover.leased, 1); assert.equal(takeover.succeeded, 1); assert.equal(calls, 1);
  assert.equal(runner.status().jobs[0].lease, null);
  assert.deepEqual(runner.cursor('job.crash'), { calls: 1 });
  assert.equal(counts(store).leases, 0);
});

test('handler failures keep cursor, apply exponential backoff, dead-letter after max attempts, and retry recovers', async (t) => {
  const { runner, store } = setup(t);
  let calls = 0;
  let fail = false;
  runner.schedule({
    id: 'job.fail', intervalMs: 1000, dueAt: T0, maxAttempts: 3, backoffBaseMs: 1000, backoffMaxMs: 5000,
    handler: () => {
      calls += 1;
      if (fail) throw new BackgroundJobsError('TEST_FAIL', 'boom');
      return { cursor: { n: calls } };
    },
  });
  assert.equal((await runner.drain({ now: T0 })).succeeded, 1);
  assert.deepEqual(runner.cursor('job.fail'), { n: 1 });
  assert.equal(runner.status().jobs[0].nextRunAt, iso(Date.parse(T0) + 1000));
  fail = true;
  const f1 = await runner.drain({ now: iso(Date.parse(T0) + 1000) });
  assert.equal(f1.status, 'degraded'); assert.equal(f1.failed, 1); assert.equal(f1.succeeded, 0);
  assert.equal(f1.results[0].outcome, 'retry'); assert.equal(f1.results[0].status, 'retry_wait'); assert.equal(f1.results[0].attempts, 1);
  let job = runner.status().jobs[0];
  assert.equal(job.status, 'retry_wait'); assert.equal(job.attempts, 1); assert.equal(job.nextRunAt, iso(Date.parse(T0) + 2000));
  assert.match(job.lastError, /TEST_FAIL: boom/);
  assert.deepEqual(runner.cursor('job.fail'), { n: 1 }, 'cursor must not advance on failure');
  assert.equal(job.lease, null);
  const early = await runner.drain({ now: iso(Date.parse(T0) + 1999) });
  assert.equal(early.selected, 0);
  const f2 = await runner.drain({ now: iso(Date.parse(T0) + 2000) });
  assert.equal(f2.results[0].outcome, 'retry'); assert.equal(f2.results[0].attempts, 2);
  job = runner.status().jobs[0];
  assert.equal(job.nextRunAt, iso(Date.parse(T0) + 4000), 'second wait base*2 from now 2000 -> 4000');
  const f2b = await runner.drain({ now: iso(Date.parse(T0) + 4000) });
  assert.equal(f2b.results[0].outcome, 'dead_letter'); assert.equal(f2b.results[0].status, 'dead_letter'); assert.equal(f2b.results[0].attempts, 3);
  job = runner.status().jobs[0];
  assert.equal(job.status, 'dead_letter'); assert.equal(job.attempts, 3); assert.equal(job.lease, null); assert.deepEqual(runner.cursor('job.fail'), { n: 1 });
  const idle = await runner.drain({ now: '2030-01-01T00:00:00Z' });
  assert.equal(idle.selected, 0);
  fail = false;
  const retried = runner.retry('job.fail', { now: iso(Date.parse(T0) + 10000) });
  assert.equal(retried.status, 'pending'); assert.equal(retried.attempts, 0); assert.equal(retried.enabled, true); assert.equal(retried.lastError, null);
  const recovered = await runner.drain({ now: iso(Date.parse(T0) + 10000) });
  assert.equal(recovered.status, 'ok'); assert.equal(recovered.succeeded, 1);
  assert.deepEqual(runner.cursor('job.fail'), { n: 5 });
  assert.equal(runner.status().jobs[0].nextRunAt, iso(Date.parse(T0) + 11000));
  assert.equal(calls, 5);
  assert.equal(counts(store).leases, 0);
});

test('invalid handler results are handler failures; cursor is not advanced and error is bounded', async (t) => {
  const { runner } = setup(t);
  let mode = 'bad';
  runner.schedule({ id: 'job.result', intervalMs: 1000, dueAt: T0, maxAttempts: 1, handler: () => {
    if (mode === 'bad') return ['not', 'a', 'plain', 'object'];
    if (mode === 'cycles') { const cycle = {}; cycle.self = cycle; return { cursor: cycle }; }
    return { cursor: { ok: true } };
  } });
  const before = await runner.drain({ now: T0 });
  assert.equal(before.status, 'degraded'); assert.equal(before.results[0].outcome, 'dead_letter'); assert.equal(before.results[0].code, 'BACKGROUND_RESULT_INVALID');
  assert.equal(runner.cursor('job.result'), null);
  mode = 'cycles';
  runner.retry('job.result', { now: T0 });
  const circular = await runner.drain({ now: T0 });
  assert.equal(circular.status, 'degraded'); assert.equal(circular.results[0].code, 'BACKGROUND_RESULT_INVALID');
  assert.equal(runner.cursor('job.result'), null);
  mode = 'good';
  runner.retry('job.result', { now: T0 });
  const good = await runner.drain({ now: T0 });
  assert.equal(good.status, 'ok'); assert.deepEqual(runner.cursor('job.result'), { ok: true });
});

test('optional governance audit records one kind=background run per non-empty drain and never blocks job success when audit fails', async (t) => {
  const { store } = setup(t);
  let calls = 0;
  const gov = fakeGovernance();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m5-bg-gov-'));
  const gStore = new SqliteStore({ dataRoot: root });
  gStore.migrate([BACKGROUND_JOBS_MIGRATION]);
  const switches = { isEnabled: () => true };
  const runner = new BackgroundJobs({ store: gStore, switches, governance: gov, tickMs: 1000 });
  t.after(() => { try { runner.stop(); } catch {} try { gStore.close(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  runner.schedule({ id: 'job.gov', dueAt: T0, handler: () => { calls += 1; return { cursor: { done: true }, stats: { items: 1 } }; } });
  const out = await runner.drain({ now: T0 });
  assert.equal(out.status, 'ok'); assert.equal(out.audit.recorded, true);
  assert.equal(gov.started.length, 1); assert.equal(gov.finished.length, 1);
  assert.equal(gov.started[0].kind, 'background'); assert.equal(gov.finished[0].id, gov.started[0].id);
  assert.equal(out.audit.runId, gov.started[0].id);
  assert.equal(gov.finished[0].status, 'succeeded'); assert.deepEqual(gov.finished[0].stats, { selected: 1, leased: 1, succeeded: 1, failed: 0, leaseLost: 0, skipped: 0 });
  assert.equal(calls, 1);
  const empty = await runner.drain({ now: '2030-01-01T00:00:00Z' });
  assert.equal(empty.selected, 0); assert.equal(empty.audit, null);
  assert.equal(gov.started.length, 1, 'drain with no due jobs must not write an audit run');
  // Audit failure is reported but must not roll back handler success.
  const failingGov = { startRun() { throw new Error('audit down'); }, finishRun() { throw new Error('audit down finish'); } };
  const runner2 = new BackgroundJobs({ store: gStore, switches, governance: failingGov });
  runner2.schedule({ id: 'job.gov2', dueAt: T0, handler: () => ({ cursor: { still: 'advanced' } }) });
  const out2 = await runner2.drain({ now: T0 });
  assert.equal(out2.status, 'degraded'); assert.equal(out2.succeeded, 1); assert.equal(out2.audit.recorded, false);
  assert.equal(out2.audit.errors[0].stage, 'start');
  assert.deepEqual(runner2.cursor('job.gov2'), { still: 'advanced' });
  assert.equal(typeof gStore.get, 'function');
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_background_jobs').n, 0, 'governance test used its own isolated store');
});

test('switch off is paused with zero writes and zero handler calls; start/stop owns exactly one timer', async (t) => {
  const { runner, store, setEnabled } = setup(t, { enabled: false, tickMs: 50 });
  const before = counts(store);
  assert.equal(runner.start(), false);
  assert.equal(runner.status().status, 'paused'); assert.equal(runner.status().timerActive, false);
  assert.throws(() => runner.schedule({ id: 'job.off', handler: () => ({}) }), err('BACKGROUND_FEATURE_DISABLED'));
  assert.throws(() => runner.lease('missing'), err('BACKGROUND_FEATURE_DISABLED'));
  assert.throws(() => runner.retry('missing'), err('BACKGROUND_FEATURE_DISABLED'));
  const paused = await runner.drain({ now: T0 });
  assert.equal(paused.status, 'paused'); assert.equal(paused.code, 'BACKGROUND_FEATURE_DISABLED'); assert.equal(paused.succeeded, 0);
  assert.deepEqual(counts(store), before);
  setEnabled(true);
  runner.schedule({ id: 'job.timer', handler: () => ({ cursor: { ran: true } }), dueAt: '2030-01-01T00:00:00Z' });
  assert.equal(runner.start(), true); assert.equal(runner.status().timerActive, true);
  assert.equal(runner.start(), true, 'start is idempotent while armed');
  runner.stop(); assert.equal(runner.status().timerActive, false);
  runner.start(); assert.equal(runner.status().timerActive, true);
  runner.stop(); assert.equal(runner.status().timerActive, false);
});

function waitFor(check, timeoutMs = 2000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      let value;
      try { value = check(); } catch (error) { reject(error); return; }
      if (value) { resolve(value); return; }
      if (Date.now() - startedAt > timeoutMs) { reject(new Error('timed out waiting for background timer')); return; }
      setTimeout(tick, 10);
    };
    tick();
  });
}

test('plugin registers the switch, auto-drains with one unref timer, stops when disabled, and cleans up on dispose', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m5-bg-plugin-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(backgroundJobsPlugin, { tickMs: 10, owner: 'plugin-owner' }).whenReady();
  const runner = kernel.ctx.get(BACKGROUND_JOBS_SERVICE);
  const switches = kernel.ctx.get('featureSwitches');
  assert.equal(runner.constructor.name, 'BackgroundJobs');
  assert.equal(switches.get('background.jobs').owner, 'background-jobs');
  assert.equal(switches.isEnabled('background.jobs'), true);
  assert.equal(runner.status().status, 'ready');
  let runs = 0;
  runner.schedule({ id: 'job.auto', handler: () => { runs += 1; return { cursor: { runs } }; }, dueAt: new Date(Date.now() - 1000).toISOString(), intervalMs: 60000 });
  await waitFor(() => runs >= 1);
  assert.deepEqual(runner.cursor('job.auto'), { runs: 1 });
  assert.equal(runner.status().timerActive, true);
  switches.setEnabled('background.jobs', false);
  assert.equal(runner.status().status, 'paused');
  assert.equal(runner.status().timerActive, false);
  assert.throws(() => runner.schedule({ id: 'job.blocked', handler: () => ({}), dueAt: '2030-01-01T00:00:00Z' }), err('BACKGROUND_FEATURE_DISABLED'));
  switches.setEnabled('background.jobs', true);
  assert.equal(runner.status().status, 'ready');
  assert.equal(runner.status().timerActive, true);
  let stops = 0;
  const realStop = runner.stop.bind(runner);
  runner.stop = () => { stops += 1; realStop(); };
  await kernel.dispose();
  assert.equal(stops >= 1, true, 'plugin dispose must stop the runner timer');
});

test('plugin autoStart:false keeps the timer off while manual drain still works', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m5-bg-plugin-noauto-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(backgroundJobsPlugin, { tickMs: 10, autoStart: false }).whenReady();
  const runner = kernel.ctx.get(BACKGROUND_JOBS_SERVICE);
  assert.equal(runner.status().timerActive, false);
  let runs = 0;
  runner.schedule({ id: 'job.manual', handler: () => { runs += 1; return { cursor: { runs } }; }, dueAt: T0 });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(runs, 0, 'autoStart:false must not drain on a timer');
  const out = await runner.drain({ now: T0 });
  assert.equal(out.succeeded, 1); assert.equal(runs, 1);
  assert.equal(runner.status().timerActive, false);
});

test('a late commit or failure record after lease takeover is rejected with BACKGROUND_LEASE_LOST and never advances cursor', async (t) => {
  const { runner, store } = setup(t);
  let calls = 0;
  let releaseFirst;
  let releaseSecond;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const secondGate = new Promise((resolve) => { releaseSecond = resolve; });
  runner.schedule({
    id: 'job.takeover', intervalMs: 1000, dueAt: T0, leaseMs: 100,
    handler: async () => {
      calls += 1;
      if (calls === 1) { await firstGate; return { cursor: { calls } }; }
      if (calls === 2) { await secondGate; throw new Error('handler failed after takeover'); }
      return { cursor: { calls } };
    },
  });
  const tAt = (ms) => iso(Date.parse(T0) + ms);
  const firstDrain = runner.drain({ now: T0 });
  assert.equal(calls, 1);
  const takeover1 = runner.lease('job.takeover', { now: tAt(100), runId: 'takeover-1' });
  assert.ok(takeover1);
  releaseFirst();
  const first = await firstDrain;
  assert.equal(first.status, 'degraded'); assert.equal(first.leaseLost, 1); assert.equal(first.succeeded, 0);
  assert.equal(first.results[0].outcome, 'lease_lost'); assert.equal(first.results[0].code, 'BACKGROUND_LEASE_LOST');
  assert.deepEqual(runner.cursor('job.takeover'), null, 'late success must not advance the cursor');
  assert.equal(runner.status().jobs[0].lease.runId, 'takeover-1');
  assert.equal(runner.releaseLease(takeover1), true);

  const secondDrain = runner.drain({ now: tAt(100) });
  assert.equal(calls, 2);
  const takeover2 = runner.lease('job.takeover', { now: tAt(200), runId: 'takeover-2' });
  assert.ok(takeover2);
  releaseSecond();
  const second = await secondDrain;
  assert.equal(second.status, 'degraded'); assert.equal(second.leaseLost, 1); assert.equal(second.failed, 0);
  assert.equal(second.results[0].outcome, 'lease_lost'); assert.equal(second.results[0].code, 'BACKGROUND_LEASE_LOST');
  assert.deepEqual(runner.cursor('job.takeover'), null, 'late failure must not touch cursor or attempts');
  assert.equal(runner.status().jobs[0].attempts, 0);
  assert.equal(runner.status().jobs[0].lease.runId, 'takeover-2');
  assert.equal(runner.releaseLease(takeover2), true);

  const third = await runner.drain({ now: tAt(200) });
  assert.equal(third.status, 'ok'); assert.equal(third.succeeded, 1); assert.equal(calls, 3);
  assert.deepEqual(runner.cursor('job.takeover'), { calls: 3 });
  assert.equal(counts(store).leases, 0);
});

test('start arms exactly one unref timer and stop clears it', (t) => {
  const { runner } = setup(t, { tickMs: 1000 });
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const timers = [];
  let cleared = 0;
  globalThis.setTimeout = (fn, ms, ...args) => { const timer = realSetTimeout(fn, ms, ...args); timers.push(timer); return timer; };
  globalThis.clearTimeout = (timer) => { cleared += 1; return realClearTimeout(timer); };
  try {
    assert.equal(runner.start(), true);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].hasRef(), false, 'background timer must not keep the process alive');
    assert.equal(runner.start(), true);
    assert.equal(timers.length, 1, 'start is idempotent while armed');
    assert.equal(runner.status().timerActive, true);
    runner.stop();
    assert.equal(cleared, 1);
    assert.equal(runner.status().timerActive, false);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    runner.stop();
  }
});

test('handler-thrown BACKGROUND_LEASE_LOST is an ordinary failure: attempts, backoff and lease release still apply', async (t) => {
  const { runner, store } = setup(t);
  let calls = 0;
  runner.schedule({
    id: 'job.collision', intervalMs: 1000, dueAt: T0, maxAttempts: 2, backoffBaseMs: 1000, backoffMaxMs: 5000,
    handler: () => { calls += 1; throw new BackgroundJobsError('BACKGROUND_LEASE_LOST', 'handler spoof'); },
  });
  const first = await runner.drain({ now: T0 });
  assert.equal(first.status, 'degraded');
  assert.equal(first.failed, 1); assert.equal(first.leaseLost, 0); assert.equal(first.succeeded, 0);
  assert.equal(first.results[0].outcome, 'retry'); assert.equal(first.results[0].status, 'retry_wait');
  assert.equal(first.results[0].attempts, 1); assert.equal(first.results[0].code, 'BACKGROUND_LEASE_LOST');
  assert.equal(first.errors[0].stage, 'handler');
  let job = runner.status().jobs[0];
  assert.equal(job.status, 'retry_wait'); assert.equal(job.attempts, 1); assert.equal(job.lease, null);
  assert.equal(job.nextRunAt, iso(Date.parse(T0) + 1000));
  assert.match(job.lastError, /^BACKGROUND_LEASE_LOST: handler spoof/);
  assert.equal(runner.cursor('job.collision'), null);
  assert.deepEqual(counts(store), { jobs: 1, leases: 0 });

  const second = await runner.drain({ now: iso(Date.parse(T0) + 1000) });
  assert.equal(second.status, 'degraded'); assert.equal(second.failed, 1); assert.equal(second.leaseLost, 0);
  assert.equal(second.results[0].outcome, 'dead_letter'); assert.equal(second.results[0].attempts, 2);
  job = runner.status().jobs[0];
  assert.equal(job.status, 'dead_letter'); assert.equal(job.attempts, 2); assert.equal(job.lease, null);
  assert.equal(calls, 2);
  assert.deepEqual(counts(store), { jobs: 1, leases: 0 });
});

test('synchronous handler re-entering drain shares the outer in-flight promise and runs the handler once', async (t) => {
  const { runner, store } = setup(t);
  let calls = 0;
  let inner = null;
  runner.schedule({
    id: 'job.reenter', intervalMs: 1000, dueAt: T0, leaseMs: 100, handler: () => {
      calls += 1;
      if (calls === 1) inner = runner.drain(); // default real clock; old window let this lease the T0 lease as expired
      return { cursor: { calls } };
    },
  });
  const outer = runner.drain({ now: T0 });
  assert.ok(inner !== null, 'handler ran synchronously before drain returned');
  assert.equal(inner, outer, 'reentrant drain must return the existing in-flight operation');
  assert.equal(runner.status().draining, true);
  const result = await outer;
  const innerResult = await inner;
  assert.equal(calls, 1, 'handler must run once, not twice');
  assert.equal(result.status, 'ok'); assert.equal(result.succeeded, 1); assert.equal(result.leaseLost, 0);
  assert.equal(innerResult, result);
  assert.deepEqual(runner.cursor('job.reenter'), { calls: 1 });
  assert.equal(runner.status().draining, false);
  assert.deepEqual(counts(store), { jobs: 1, leases: 0 });
});

test('stats must be JSON-serializable unless omitted/null; non-JSON values fail and do not advance cursor', async (t) => {
  const { runner } = setup(t);
  let mode = 'fn';
  runner.schedule({
    id: 'job.stats', intervalMs: 1000, dueAt: T0, maxAttempts: 1, handler: () => {
      if (mode === 'fn') return { cursor: { page: 1 }, stats: () => 1 };
      if (mode === 'symbol') return { cursor: { page: 1 }, stats: Symbol('not-json') };
      if (mode === 'bigint') return { cursor: { page: 1 }, stats: 1n };
      if (mode === 'null') return { cursor: { page: 2 }, stats: null };
      if (mode === 'omitted') return { cursor: { page: 3 } };
      return { cursor: { page: 4 }, stats: { seen: 4, nested: ['x', true] } };
    },
  });
  for (const bad of ['fn', 'symbol', 'bigint']) {
    mode = bad;
    const out = await runner.drain({ now: T0 });
    assert.equal(out.status, 'degraded', bad); assert.equal(out.failed, 1, bad);
    assert.equal(out.results[0].outcome, 'dead_letter', bad); assert.equal(out.results[0].code, 'BACKGROUND_RESULT_INVALID', bad);
    assert.equal(runner.cursor('job.stats'), null, bad + ': cursor must not advance');
    assert.equal(runner.status().jobs[0].lastStats, null, bad + ': stats must not be stored');
    runner.retry('job.stats', { now: T0 });
  }
  mode = 'null';
  let ok = await runner.drain({ now: T0 });
  assert.equal(ok.status, 'ok'); assert.equal(ok.results[0].outcome, 'ok');
  assert.deepEqual(runner.cursor('job.stats'), { page: 2 });
  assert.equal(runner.status().jobs[0].lastStats, null);
  runner.retry('job.stats', { now: T0 });
  mode = 'omitted';
  ok = await runner.drain({ now: T0 });
  assert.equal(ok.status, 'ok'); assert.deepEqual(runner.cursor('job.stats'), { page: 3 });
  assert.equal(runner.status().jobs[0].lastStats, null);
  runner.retry('job.stats', { now: T0 });
  mode = 'object';
  ok = await runner.drain({ now: T0 });
  assert.equal(ok.status, 'ok'); assert.deepEqual(runner.cursor('job.stats'), { page: 4 });
  assert.deepEqual(runner.status().jobs[0].lastStats, { seen: 4, nested: ['x', true] });
});

test('lease validates explicit ttlMs and its range before job eligibility checks', (t) => {
  const { runner, store } = setup(t);
  runner.schedule({ id: 'job.future', handler: () => ({}), dueAt: '2030-01-01T00:00:00Z', leaseMs: 100 });
  runner.schedule({ id: 'job.due', handler: () => ({}), dueAt: T0, leaseMs: 100 });
  for (const bad of [0, -1, 1.5, '100', 2147483648]) {
    assert.throws(() => runner.lease('job.future', { now: T0, ttlMs: bad }), err('BACKGROUND_INVALID'), 'future job bad ttlMs ' + String(bad));
    assert.throws(() => runner.lease('job.due', { now: T0, ttlMs: bad }), err('BACKGROUND_INVALID'), 'due job bad ttlMs ' + String(bad));
  }
  assert.throws(() => runner.lease('missing', { now: T0, ttlMs: 0 }), err('BACKGROUND_INVALID'), 'explicit invalid ttl is checked before job lookup');
  assert.deepEqual(counts(store).leases, 0);
  assert.equal(runner.lease('job.future', { now: T0 }), null, 'valid default ttl simply returns null when not due');
  assert.equal(runner.lease('job.future', { now: T0, ttlMs: 1 }), null, 'valid explicit ttl simply returns null when not due');
  assert.equal(counts(store).leases, 0);
  const at2030 = '2030-01-01T00:00:00.000Z';
  const held = runner.lease('job.future', { now: at2030, ttlMs: 500 });
  assert.ok(held);
  assert.equal(held.leaseUntil, iso(Date.parse(at2030) + 500));
  assert.equal(runner.releaseLease(held), true);
});

test('retry preserves dead-letter cursor, lastStats and lastRunAt until the next success', async (t) => {
  const { runner, store } = setup(t);
  let calls = 0;
  const handler = () => {
    calls += 1;
    if (calls === 2) throw new BackgroundJobsError('TEST_RETRY_FAIL', 'boom');
    return {
      cursor: { page: calls === 1 ? 7 : 8 },
      stats: { seen: calls, mode: calls === 1 ? 'ok' : 'recovered' },
    };
  };
  runner.schedule({ id: 'job.retry-keep', intervalMs: 1000, dueAt: T0, maxAttempts: 1, backoffBaseMs: 1000, backoffMaxMs: 5000, handler });
  const t1 = iso(Date.parse(T0) + 1000);
  const t5 = iso(Date.parse(T0) + 5000);
  assert.equal((await runner.drain({ now: T0 })).succeeded, 1);
  const firstStats = { seen: 1, mode: 'ok' };
  assert.deepEqual(runner.cursor('job.retry-keep'), { page: 7 });
  assert.deepEqual(runner.status().jobs[0].lastStats, firstStats);
  const dead = await runner.drain({ now: t1 });
  assert.equal(dead.results[0].outcome, 'dead_letter');
  let job = runner.status().jobs[0];
  assert.equal(job.status, 'dead_letter'); assert.equal(job.attempts, 1); assert.equal(job.lastRunAt, t1);
  assert.deepEqual(job.cursor, { page: 7 }); assert.deepEqual(job.lastStats, firstStats);
  assert.equal(job.lease, null);

  const retried = runner.retry('job.retry-keep', { now: t5 });
  assert.equal(retried.status, 'pending'); assert.equal(retried.enabled, true); assert.equal(retried.attempts, 0);
  assert.equal(retried.nextRunAt, t5); assert.equal(retried.lastError, null);
  assert.deepEqual(retried.cursor, { page: 7 }, 'retry must keep the persisted cursor');
  assert.deepEqual(retried.lastStats, firstStats, 'retry must keep lastStats');
  assert.equal(retried.lastRunAt, t1, 'retry must keep lastRunAt');
  assert.deepEqual(runner.cursor('job.retry-keep'), { page: 7 });
  const raw = store.get('SELECT cursor_json, last_stats_json, last_run_at FROM engram_background_jobs WHERE job_id = ?', 'job.retry-keep');
  assert.deepEqual(JSON.parse(raw.cursor_json), { page: 7 });
  assert.deepEqual(JSON.parse(raw.last_stats_json), firstStats);
  assert.equal(raw.last_run_at, t1);

  const recovered = await runner.drain({ now: t5 });
  assert.equal(recovered.status, 'ok'); assert.equal(recovered.succeeded, 1); assert.equal(calls, 3);
  assert.deepEqual(runner.cursor('job.retry-keep'), { page: 8 });
  job = runner.status().jobs[0];
  assert.deepEqual(job.lastStats, { seen: 3, mode: 'recovered' });
  assert.equal(job.lastRunAt, t5);
  assert.equal(job.lease, null);
});
