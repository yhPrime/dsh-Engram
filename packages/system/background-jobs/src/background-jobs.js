// plan M5-3a: durable background job scheduling with SQLite leases and an in-memory handler registry.
import { randomUUID } from 'node:crypto';

export class BackgroundJobsError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'BackgroundJobsError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const BACKGROUND_JOBS_SWITCH_ID = 'background.jobs';

export const BACKGROUND_JOBS_SWITCHES = Object.freeze([
  Object.freeze({
    id: BACKGROUND_JOBS_SWITCH_ID,
    title: '后台任务',
    owner: 'background-jobs',
    group: '运行支撑/后台任务',
    default: true,
    effect: { frontend: 'controls.background.jobs', backend: 'background-jobs.enabled' },
  }),
]);

export const BACKGROUND_JOBS_MIGRATION = Object.freeze({
  version: 6,
  name: 'background-jobs-v0',
  sql: [
    'CREATE TABLE IF NOT EXISTS engram_background_jobs (',
    '  job_id TEXT PRIMARY KEY,',
    '  schedule_json TEXT NOT NULL,',
    "  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'retry_wait', 'dead_letter')),",
    '  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),',
    '  next_run_at TEXT NOT NULL,',
    '  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),',
    '  max_attempts INTEGER NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),',
    '  cursor_json TEXT,',
    '  last_run_at TEXT,',
    '  last_stats_json TEXT,',
    '  last_error TEXT,',
    '  created_at TEXT NOT NULL,',
    '  updated_at TEXT NOT NULL',
    ');',
    'CREATE INDEX IF NOT EXISTS engram_background_jobs_due_idx ON engram_background_jobs(status, enabled, next_run_at);',
    'CREATE TABLE IF NOT EXISTS engram_background_leases (',
    '  job_id TEXT PRIMARY KEY REFERENCES engram_background_jobs(job_id) ON DELETE CASCADE,',
    '  run_id TEXT NOT NULL UNIQUE,',
    '  owner TEXT NOT NULL,',
    '  acquired_at TEXT NOT NULL,',
    '  lease_until TEXT NOT NULL',
    ');',
  ].join('\n'),
});

export const BACKGROUND_JOBS_DEFAULTS = Object.freeze({
  tickMs: 1000,
  leaseMs: 30000,
  maxAttempts: 3,
  backoffBaseMs: 1000,
  backoffMaxMs: 60000,
  drainLimit: 100,
  maxDrainLimit: 1000,
});

const MAX_MS = 2147483647;
const MAX_DATE_MS = 8640000000000000;
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/u;
const JOB_FIELDS = new Set(['id', 'handler', 'intervalMs', 'dueAt', 'leaseMs', 'maxAttempts', 'backoffBaseMs', 'backoffMaxMs', 'enabled']);
const DRAIN_FIELDS = new Set(['now', 'limit', 'jobIds']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function text(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function identifier(value, label) {
  if (!text(value) || value.length > 128 || CONTROL_CHARS.test(value)) {
    throw new BackgroundJobsError('BACKGROUND_INVALID', label + ' must be a non-empty string up to 128 characters without control characters');
  }
  return value;
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function errorCodeOf(error, fallback = 'BACKGROUND_HANDLER_ERROR') {
  return error && typeof error.code === 'string' && error.code.length > 0 && error.code.length <= 128 ? error.code : fallback;
}

function messageOf(error) {
  const raw = error && typeof error.message === 'string' ? error.message : String(error);
  return raw.slice(0, 1000);
}

function normalizeNow(value, label = 'now') {
  let ms;
  if (value === undefined || value === null) {
    ms = Date.now();
  } else if (value instanceof Date) {
    ms = value.getTime();
  } else if (typeof value === 'number') {
    ms = value;
  } else if (typeof value === 'string' && value.trim().length > 0) {
    ms = Date.parse(value);
  } else {
    throw new BackgroundJobsError('BACKGROUND_INVALID', label + ' must be a Date, timestamp number, ISO string or omitted');
  }
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_DATE_MS) {
    throw new BackgroundJobsError('BACKGROUND_INVALID', label + ' is outside the supported date range');
  }
  return { ms, iso: new Date(ms).toISOString() };
}

function toIso(ms, label = 'time') {
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_DATE_MS) {
    throw new BackgroundJobsError('BACKGROUND_INVALID', label + ' is outside the supported date range');
  }
  return new Date(ms).toISOString();
}

function duration(value, label, fallback, maximum = MAX_MS) {
  const selected = value === undefined || value === null ? fallback : value;
  if (!Number.isSafeInteger(selected) || selected < 1 || selected > maximum) {
    throw new BackgroundJobsError('BACKGROUND_INVALID', label + ' must be an integer in 1..' + maximum);
  }
  return selected;
}

function boundedInteger(value, label, fallback, minimum, maximum) {
  const selected = value === undefined || value === null ? fallback : value;
  if (!Number.isSafeInteger(selected) || selected < minimum || selected > maximum) {
    throw new BackgroundJobsError('BACKGROUND_INVALID', label + ' must be an integer in ' + minimum + '..' + maximum);
  }
  return selected;
}

function disabledError() {
  return new BackgroundJobsError('BACKGROUND_FEATURE_DISABLED', 'background.jobs is disabled');
}

function backoffFor(attempts, base, maximum) {
  let wait = base;
  for (let index = 1; index < attempts && wait < maximum; index += 1) wait = Math.min(maximum, wait * 2);
  return Math.min(maximum, wait);
}

function pausedStatus(timerActive, draining) {
  return Object.freeze({
    status: 'paused', state: 'paused', enabled: false, switchId: BACKGROUND_JOBS_SWITCH_ID,
    code: 'BACKGROUND_FEATURE_DISABLED', reason: 'background.jobs is disabled',
    timerActive, draining, jobs: Object.freeze([]),
  });
}

function pausedDrain(nowIso, limit) {
  return Object.freeze({
    status: 'paused', state: 'paused', enabled: false, switchId: BACKGROUND_JOBS_SWITCH_ID,
    code: 'BACKGROUND_FEATURE_DISABLED', reason: 'background.jobs is disabled',
    now: nowIso, limit,
    selected: 0, leased: 0, processed: 0, succeeded: 0, failed: 0, leaseLost: 0, skipped: 0,
    results: Object.freeze([]), errors: Object.freeze([]), audit: null,
  });
}

export class BackgroundJobs {
  #store; #switches; #governance; #owner; #tickMs;
  #registry = new Map();
  #drainPromise = null;
  #timer = null;
  #timerToken = 0;

  constructor({ store, switches, governance = null, tickMs = BACKGROUND_JOBS_DEFAULTS.tickMs, owner } = {}) {
    if (!store || typeof store.get !== 'function' || typeof store.all !== 'function' || typeof store.run !== 'function' || typeof store.transaction !== 'function') {
      throw new BackgroundJobsError('BACKGROUND_INVALID', 'background-jobs needs sqliteStore');
    }
    if (!switches || typeof switches.isEnabled !== 'function') {
      throw new BackgroundJobsError('BACKGROUND_INVALID', 'background-jobs needs featureSwitches');
    }
    this.#store = store;
    this.#switches = switches;
    this.#governance = governance;
    this.#tickMs = duration(tickMs, 'tickMs', BACKGROUND_JOBS_DEFAULTS.tickMs);
    this.#owner = identifier(owner ?? ('background-jobs:' + process.pid), 'owner');
  }

  #enabled() { return this.#switches.isEnabled(BACKGROUND_JOBS_SWITCH_ID) === true; }

  #governanceService() {
    let service = this.#governance;
    if (typeof service === 'function') {
      try { service = service(); } catch { return null; }
    }
    if (!service || typeof service.startRun !== 'function' || typeof service.finishRun !== 'function') return null;
    return service;
  }

  #jobView(row) {
    const schedule = JSON.parse(row.schedule_json);
    return Object.freeze({
      jobId: row.job_id,
      enabled: row.enabled === 1,
      status: row.status,
      nextRunAt: row.next_run_at,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      cursor: row.cursor_json === null || row.cursor_json === undefined ? null : JSON.parse(row.cursor_json),
      lastRunAt: row.last_run_at ?? null,
      lastError: row.last_error ?? null,
      lastStats: row.last_stats_json === null || row.last_stats_json === undefined ? null : JSON.parse(row.last_stats_json),
      intervalMs: schedule.intervalMs,
      leaseMs: schedule.leaseMs,
      backoffBaseMs: schedule.backoffBaseMs,
      backoffMaxMs: schedule.backoffMaxMs,
      lease: row.lease_run_id
        ? Object.freeze({ runId: row.lease_run_id, owner: row.lease_owner, acquiredAt: row.lease_acquired_at, leaseUntil: row.lease_until })
        : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  #describeJob(jobId) {
    const row = this.#store.get(
      'SELECT j.*, l.run_id AS lease_run_id, l.owner AS lease_owner, l.acquired_at AS lease_acquired_at, l.lease_until AS lease_until '
      + 'FROM engram_background_jobs j LEFT JOIN engram_background_leases l ON l.job_id = j.job_id WHERE j.job_id = ?',
      jobId,
    );
    return row ? this.#jobView(row) : null;
  }

  schedule(job) {
    if (!this.#enabled()) throw disabledError();
    if (!isPlainObject(job)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'job must be an object');
    for (const key of Object.keys(job)) if (!JOB_FIELDS.has(key)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'unknown job field: ' + key);
    const jobId = identifier(job.id, 'job id');
    if (typeof job.handler !== 'function') throw new BackgroundJobsError('BACKGROUND_INVALID', 'job handler must be a function');
    const now = normalizeNow(undefined, 'schedule time');
    const intervalMs = job.intervalMs === undefined || job.intervalMs === null
      ? null : duration(job.intervalMs, 'intervalMs', null);
    const dueAt = job.dueAt === undefined ? now.ms : normalizeNow(job.dueAt, 'dueAt').ms;
    const leaseMs = duration(job.leaseMs, 'leaseMs', BACKGROUND_JOBS_DEFAULTS.leaseMs);
    const maxAttempts = boundedInteger(job.maxAttempts, 'maxAttempts', BACKGROUND_JOBS_DEFAULTS.maxAttempts, 1, 100);
    const backoffBaseMs = duration(job.backoffBaseMs, 'backoffBaseMs', BACKGROUND_JOBS_DEFAULTS.backoffBaseMs);
    const backoffMaxMs = duration(job.backoffMaxMs, 'backoffMaxMs', BACKGROUND_JOBS_DEFAULTS.backoffMaxMs);
    if (backoffMaxMs < backoffBaseMs) throw new BackgroundJobsError('BACKGROUND_INVALID', 'backoffMaxMs must be >= backoffBaseMs');
    if (job.enabled !== undefined && typeof job.enabled !== 'boolean') throw new BackgroundJobsError('BACKGROUND_INVALID', 'enabled must be boolean');
    const scheduleJson = JSON.stringify({ intervalMs, leaseMs, backoffBaseMs, backoffMaxMs });
    let view;
    this.#store.transaction(() => {
      const existing = this.#store.get('SELECT job_id, enabled FROM engram_background_jobs WHERE job_id = ?', jobId);
      if (existing) {
        const enabled = job.enabled === undefined ? existing.enabled : (job.enabled ? 1 : 0);
        this.#store.run(
          'UPDATE engram_background_jobs SET schedule_json = ?, max_attempts = ?, enabled = ?, updated_at = ? WHERE job_id = ?',
          scheduleJson, maxAttempts, enabled, now.iso, jobId,
        );
      } else {
        this.#store.run(
          'INSERT INTO engram_background_jobs (job_id, schedule_json, status, enabled, next_run_at, attempts, max_attempts, cursor_json, created_at, updated_at) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          jobId, scheduleJson, 'pending', job.enabled === false ? 0 : 1, toIso(dueAt), 0, maxAttempts, null, now.iso, now.iso,
        );
      }
      view = this.#describeJob(jobId);
    });
    this.#registry.set(jobId, job.handler);
    return view;
  }

  lease(jobId, options = {}) {
    if (!this.#enabled()) throw disabledError();
    identifier(jobId, 'job id');
    if (!isPlainObject(options)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'lease options must be an object');
    for (const key of Object.keys(options)) if (!['now', 'ttlMs', 'owner', 'runId'].includes(key)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'unknown lease field: ' + key);
    const now = normalizeNow(options.now, 'now');
    const owner = options.owner === undefined ? this.#owner : identifier(options.owner, 'owner');
    const runId = options.runId === undefined ? randomUUID() : identifier(options.runId, 'runId');
    const explicitTtl = options.ttlMs === undefined || options.ttlMs === null ? null : duration(options.ttlMs, 'ttlMs');
    const explicitLeaseUntil = explicitTtl === null ? null : toIso(now.ms + explicitTtl, 'leaseUntil');
    let lease = null;
    this.#store.transaction(() => {
      const job = this.#store.get('SELECT * FROM engram_background_jobs WHERE job_id = ?', jobId);
      if (!job) throw new BackgroundJobsError('BACKGROUND_JOB_UNKNOWN', 'unknown background job: ' + jobId, { jobId });
      if (job.enabled !== 1 || (job.status !== 'pending' && job.status !== 'retry_wait') || job.next_run_at > now.iso) return;
      const existing = this.#store.get('SELECT * FROM engram_background_leases WHERE job_id = ?', jobId);
      if (existing && existing.lease_until > now.iso) return;
      const schedule = JSON.parse(job.schedule_json);
      const leaseUntil = explicitLeaseUntil !== null ? explicitLeaseUntil : toIso(now.ms + schedule.leaseMs, 'leaseUntil');
      if (existing) {
        this.#store.run('UPDATE engram_background_leases SET run_id = ?, owner = ?, acquired_at = ?, lease_until = ? WHERE job_id = ?',
          runId, owner, now.iso, leaseUntil, jobId);
      } else {
        this.#store.run('INSERT INTO engram_background_leases (job_id, run_id, owner, acquired_at, lease_until) VALUES (?, ?, ?, ?, ?)',
          jobId, runId, owner, now.iso, leaseUntil);
      }
      lease = Object.freeze({ jobId, runId, owner, acquiredAt: now.iso, leaseUntil });
    });
    return lease;
  }

  renewLease(lease, options = {}) {
    if (!this.#enabled()) throw disabledError();
    if (!isPlainObject(lease)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'lease must be an object');
    const jobId = identifier(lease.jobId, 'lease.jobId');
    const runId = identifier(lease.runId, 'lease.runId');
    if (!isPlainObject(options)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'renewLease options must be an object');
    for (const key of Object.keys(options)) if (!['now', 'ttlMs'].includes(key)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'unknown renewLease field: ' + key);
    const now = normalizeNow(options.now, 'now');
    return this.#store.transaction(() => {
      const existing = this.#store.get('SELECT * FROM engram_background_leases WHERE job_id = ? AND run_id = ?', jobId, runId);
      if (!existing) throw new BackgroundJobsError('BACKGROUND_LEASE_LOST', 'background job lease is no longer held', { jobId, runId });
      const job = this.#store.get('SELECT schedule_json FROM engram_background_jobs WHERE job_id = ?', jobId);
      if (!job) throw new BackgroundJobsError('BACKGROUND_LEASE_LOST', 'background job lease is no longer held', { jobId, runId });
      const schedule = JSON.parse(job.schedule_json);
      const ttlMs = options.ttlMs === undefined ? schedule.leaseMs : duration(options.ttlMs, 'ttlMs', schedule.leaseMs);
      const leaseUntil = toIso(now.ms + ttlMs, 'leaseUntil');
      this.#store.run('UPDATE engram_background_leases SET lease_until = ? WHERE job_id = ? AND run_id = ?', leaseUntil, jobId, runId);
      return Object.freeze({ jobId, runId, owner: existing.owner, acquiredAt: existing.acquired_at, leaseUntil });
    });
  }

  releaseLease(lease) {
    if (!this.#enabled()) throw disabledError();
    if (!isPlainObject(lease)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'lease must be an object');
    const jobId = identifier(lease.jobId, 'lease.jobId');
    const runId = identifier(lease.runId, 'lease.runId');
    const result = this.#store.run('DELETE FROM engram_background_leases WHERE job_id = ? AND run_id = ?', jobId, runId);
    if (result.changes !== 1) throw new BackgroundJobsError('BACKGROUND_LEASE_LOST', 'background job lease is no longer held', { jobId, runId });
    return true;
  }

  cursor(jobId) {
    identifier(jobId, 'job id');
    const row = this.#store.get('SELECT cursor_json FROM engram_background_jobs WHERE job_id = ?', jobId);
    if (!row) throw new BackgroundJobsError('BACKGROUND_JOB_UNKNOWN', 'unknown background job: ' + jobId, { jobId });
    return row.cursor_json === null ? null : JSON.parse(row.cursor_json);
  }

  retry(jobId, options = {}) {
    if (!this.#enabled()) throw disabledError();
    identifier(jobId, 'job id');
    if (!isPlainObject(options)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'retry options must be an object');
    for (const key of Object.keys(options)) if (key !== 'now') throw new BackgroundJobsError('BACKGROUND_INVALID', 'unknown retry field: ' + key);
    const now = normalizeNow(options.now, 'now');
    return this.#store.transaction(() => {
      const existing = this.#store.get('SELECT job_id FROM engram_background_jobs WHERE job_id = ?', jobId);
      if (!existing) throw new BackgroundJobsError('BACKGROUND_JOB_UNKNOWN', 'unknown background job: ' + jobId, { jobId });
      this.#store.run(
        "UPDATE engram_background_jobs SET status = 'pending', enabled = 1, attempts = 0, next_run_at = ?, last_error = NULL, updated_at = ? WHERE job_id = ?",
        now.iso, now.iso, jobId,
      );
      return this.#describeJob(jobId);
    });
  }

  status() {
    const timerActive = this.#timer !== null;
    const draining = this.#drainPromise !== null;
    if (!this.#enabled()) return pausedStatus(timerActive, draining);
    const rows = this.#store.all(
      'SELECT j.*, l.run_id AS lease_run_id, l.owner AS lease_owner, l.acquired_at AS lease_acquired_at, l.lease_until AS lease_until '
      + 'FROM engram_background_jobs j LEFT JOIN engram_background_leases l ON l.job_id = j.job_id ORDER BY j.job_id ASC',
    );
    return Object.freeze({
      status: 'ready', state: 'ready', enabled: true, switchId: BACKGROUND_JOBS_SWITCH_ID, code: null, reason: null,
      timerActive, draining, jobs: Object.freeze(rows.map((row) => this.#jobView(row))),
    });
  }

  #drainOptions(options) {
    if (!isPlainObject(options)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'drain options must be an object');
    for (const key of Object.keys(options)) if (!DRAIN_FIELDS.has(key)) throw new BackgroundJobsError('BACKGROUND_INVALID', 'unknown drain field: ' + key);
    const now = normalizeNow(options.now, 'now');
    const limit = boundedInteger(options.limit, 'limit', BACKGROUND_JOBS_DEFAULTS.drainLimit, 1, BACKGROUND_JOBS_DEFAULTS.maxDrainLimit);
    let jobIds = null;
    if (options.jobIds !== undefined) {
      if (!Array.isArray(options.jobIds) || options.jobIds.length === 0) throw new BackgroundJobsError('BACKGROUND_INVALID', 'jobIds must be a non-empty array');
      jobIds = options.jobIds.map((id) => identifier(id, 'jobIds[]'));
    }
    return { nowMs: now.ms, nowIso: now.iso, limit, jobIds };
  }

  #dueRows(nowIso, limit, jobIds) {
    let rows = this.#store.all(
      "SELECT * FROM engram_background_jobs WHERE enabled = 1 AND status IN ('pending', 'retry_wait') AND next_run_at <= ? ORDER BY next_run_at ASC, job_id ASC",
      nowIso,
    );
    if (jobIds !== null) {
      const wanted = new Set(jobIds);
      rows = rows.filter((row) => wanted.has(row.job_id));
    }
    return rows.slice(0, limit);
  }

  drain(options = {}) {
    if (this.#drainPromise !== null) return this.#drainPromise;
    let resolveOuter;
    let rejectOuter;
    const outer = new Promise((resolve, reject) => { resolveOuter = resolve; rejectOuter = reject; });
    // Install the in-flight sentinel before the async body runs so a synchronous handler
    // calling drain() again sees the same operation instead of starting a nested drain.
    this.#drainPromise = outer;
    const body = (async () => {
      if (!this.#enabled()) {
        const now = normalizeNow(undefined, 'now');
        let limit = BACKGROUND_JOBS_DEFAULTS.drainLimit;
        try { limit = this.#drainOptions(options).limit; } catch { /* paused never validates options or writes */ }
        return pausedDrain(now.iso, limit);
      }
      const normalized = this.#drainOptions(options);
      return this.#drainOnce(normalized);
    })();
    body.then(
      (value) => {
        if (this.#drainPromise === outer) this.#drainPromise = null;
        resolveOuter(value);
      },
      (error) => {
        if (this.#drainPromise === outer) this.#drainPromise = null;
        rejectOuter(error);
      },
    );
    return outer;
  }

  async #drainOnce({ nowMs, nowIso, limit, jobIds }) {
    const dueRows = this.#dueRows(nowIso, limit, jobIds);
    const results = [];
    const errors = [];
    let selected = dueRows.length;
    let leased = 0;
    let succeeded = 0;
    let failed = 0;
    let leaseLost = 0;
    let skipped = 0;
    const governance = this.#governanceService();
    let auditRunId = null;
    let audit = null;
    if (dueRows.length > 0 && governance) {
      auditRunId = 'background:' + randomUUID();
      audit = { runId: auditRunId, recorded: false, errors: [] };
      try {
        await governance.startRun({ id: auditRunId, kind: 'background', cursorBefore: { now: nowIso, limit, jobIds: jobIds ?? [] } });
      } catch (error) {
        auditRunId = null;
        audit.errors.push({ stage: 'start', code: errorCodeOf(error), message: messageOf(error) });
      }
    }
    for (const selectedRow of dueRows) {
      if (!this.#enabled()) break;
      const jobId = selectedRow.job_id;
      const handler = this.#registry.get(jobId);
      if (typeof handler !== 'function') {
        skipped += 1;
        const code = 'BACKGROUND_HANDLER_MISSING';
        errors.push({ jobId, code, message: 'no handler registered', stage: 'lookup' });
        results.push(Object.freeze({ jobId, outcome: 'skipped', status: 'skipped', code, error: 'no handler registered' }));
        continue;
      }
      let lease;
      try {
        lease = this.lease(jobId, { now: nowMs });
      } catch (error) {
        failed += 1;
        const code = errorCodeOf(error);
        const message = messageOf(error);
        errors.push({ jobId, code, message, stage: 'lease' });
        results.push(Object.freeze({ jobId, outcome: 'error', status: 'failed', code, error: message, stage: 'lease' }));
        continue;
      }
      if (lease === null) continue;
      leased += 1;
      const fresh = this.#store.get('SELECT * FROM engram_background_jobs WHERE job_id = ?', jobId);
      if (!fresh) {
        leaseLost += 1;
        errors.push({ jobId, runId: lease.runId, code: 'BACKGROUND_JOB_UNKNOWN', message: 'job disappeared after lease', stage: 'load' });
        results.push(Object.freeze({ jobId, runId: lease.runId, outcome: 'lease_lost', status: 'lease_lost', code: 'BACKGROUND_JOB_UNKNOWN', error: 'job disappeared after lease' }));
        continue;
      }
      const previousCursor = fresh.cursor_json === null ? null : JSON.parse(fresh.cursor_json);
      let committing = false;
      try {
        const rawResult = await handler(Object.freeze({
          jobId, runId: lease.runId, trigger: 'drain', cursor: previousCursor,
          now: nowIso, leaseUntil: lease.leaseUntil, lease,
        }));
        const result = rawResult === undefined ? {} : rawResult;
        if (!isPlainObject(result)) throw new BackgroundJobsError('BACKGROUND_RESULT_INVALID', 'handler result must be a plain object');
        for (const key of Object.keys(result)) if (key !== 'cursor' && key !== 'stats') throw new BackgroundJobsError('BACKGROUND_RESULT_INVALID', 'unknown handler result field: ' + key);
        let cursorJson = fresh.cursor_json;
        let cursorValue = previousCursor;
        if (hasOwn(result, 'cursor') && result.cursor !== undefined) {
          try { cursorJson = JSON.stringify(result.cursor); } catch { throw new BackgroundJobsError('BACKGROUND_RESULT_INVALID', 'handler cursor must be JSON-serializable'); }
          if (cursorJson === undefined) throw new BackgroundJobsError('BACKGROUND_RESULT_INVALID', 'handler cursor must be JSON-serializable');
          cursorValue = result.cursor;
        }
        const rawStats = hasOwn(result, 'stats') ? result.stats : undefined;
        const statsValue = rawStats === undefined || rawStats === null ? null : rawStats;
        let statsJson = null;
        if (statsValue !== null) {
          try { statsJson = JSON.stringify(statsValue); } catch { throw new BackgroundJobsError('BACKGROUND_RESULT_INVALID', 'handler stats must be JSON-serializable'); }
          if (statsJson === undefined) throw new BackgroundJobsError('BACKGROUND_RESULT_INVALID', 'handler stats must be JSON-serializable');
        }
        committing = true;
        const committed = this.#commitSuccess({ jobId, runId: lease.runId, nowMs, nowIso, cursorJson, statsJson });
        committing = false;
        succeeded += 1;
        results.push(Object.freeze({
          jobId, runId: lease.runId, outcome: 'ok', status: 'succeeded', attempts: 0,
          cursor: cursorValue, stats: statsValue, nextRunAt: committed.nextRunAt, enabled: committed.enabled,
        }));
      } catch (error) {
        if (committing && error instanceof BackgroundJobsError && error.code === 'BACKGROUND_LEASE_LOST') {
          leaseLost += 1;
          errors.push({ jobId, runId: lease.runId, code: 'BACKGROUND_LEASE_LOST', message: messageOf(error), stage: 'commit' });
          results.push(Object.freeze({ jobId, runId: lease.runId, outcome: 'lease_lost', status: 'lease_lost', code: 'BACKGROUND_LEASE_LOST', error: messageOf(error) }));
          continue;
        }
        const code = errorCodeOf(error);
        const message = messageOf(error);
        let failure;
        try {
          failure = this.#recordFailure({ jobId, runId: lease.runId, nowMs, nowIso, code, message });
        } catch (recordError) {
          failed += 1;
          errors.push({ jobId, runId: lease.runId, code: errorCodeOf(recordError), message: messageOf(recordError), stage: 'failure-record' });
          results.push(Object.freeze({ jobId, runId: lease.runId, outcome: 'error', status: 'failed', code, error: message, stage: 'handler' }));
          continue;
        }
        if (failure.leaseLost) {
          leaseLost += 1;
          errors.push({ jobId, runId: lease.runId, code: 'BACKGROUND_LEASE_LOST', message: 'lease was lost before failure could be recorded', stage: 'failure-commit' });
          results.push(Object.freeze({ jobId, runId: lease.runId, outcome: 'lease_lost', status: 'lease_lost', code: 'BACKGROUND_LEASE_LOST', error: 'lease was lost before failure could be recorded' }));
          continue;
        }
        failed += 1;
        errors.push({ jobId, runId: lease.runId, code, message, stage: 'handler', attempts: failure.attempts, status: failure.status });
        results.push(Object.freeze({
          jobId, runId: lease.runId, outcome: failure.status === 'dead_letter' ? 'dead_letter' : 'retry',
          status: failure.status, code, error: message, attempts: failure.attempts, nextRunAt: failure.nextRunAt,
        }));
      }
    }
    if (auditRunId !== null && governance) {
      const failedTotal = failed + leaseLost + skipped;
      try {
        await governance.finishRun({
          id: auditRunId,
          status: failedTotal > 0 ? 'failed' : 'succeeded',
          cursorAfter: { results: results.map((entry) => ({ jobId: entry.jobId, outcome: entry.outcome, runId: entry.runId ?? null })) },
          stats: { selected, leased, succeeded, failed, leaseLost, skipped },
          ...(failedTotal > 0 ? { error: errors.length > 0 ? (errors[0].code + ': ' + errors[0].message) : 'background jobs failed' } : {}),
        });
        audit.recorded = true;
      } catch (error) {
        audit.errors.push({ stage: 'finish', code: errorCodeOf(error), message: messageOf(error) });
      }
    }
    const auditErrors = audit ? audit.errors.length : 0;
    const degraded = failed > 0 || leaseLost > 0 || skipped > 0 || errors.length > 0 || auditErrors > 0;
    return Object.freeze({
      status: degraded ? 'degraded' : 'ok', enabled: true, now: nowIso, limit,
      selected, leased, processed: results.length, succeeded, failed, leaseLost, skipped,
      results: Object.freeze(results),
      errors: Object.freeze(errors.map((entry) => Object.freeze(entry))),
      audit: audit ? Object.freeze({
        runId: audit.runId, recorded: audit.recorded, errors: Object.freeze(audit.errors.map((entry) => Object.freeze(entry))),
      }) : null,
    });
  }

  #commitSuccess({ jobId, runId, nowMs, nowIso, cursorJson, statsJson }) {
    return this.#store.transaction(() => {
      const held = this.#store.get('SELECT run_id FROM engram_background_leases WHERE job_id = ?', jobId);
      if (!held || held.run_id !== runId) throw new BackgroundJobsError('BACKGROUND_LEASE_LOST', 'background job lease is no longer held', { jobId, runId });
      const job = this.#store.get('SELECT * FROM engram_background_jobs WHERE job_id = ?', jobId);
      if (!job) throw new BackgroundJobsError('BACKGROUND_LEASE_LOST', 'background job lease is no longer held', { jobId, runId });
      const schedule = JSON.parse(job.schedule_json);
      const enabled = schedule.intervalMs === null ? 0 : 1;
      const nextRunAt = schedule.intervalMs === null ? nowIso : toIso(Math.min(MAX_DATE_MS, nowMs + schedule.intervalMs), 'nextRunAt');
      this.#store.run(
        "UPDATE engram_background_jobs SET status = 'pending', enabled = ?, next_run_at = ?, attempts = 0, cursor_json = ?, last_run_at = ?, last_stats_json = ?, last_error = NULL, updated_at = ? WHERE job_id = ?",
        enabled, nextRunAt, cursorJson, nowIso, statsJson, nowIso, jobId,
      );
      const removed = this.#store.run('DELETE FROM engram_background_leases WHERE job_id = ? AND run_id = ?', jobId, runId);
      if (removed.changes !== 1) throw new BackgroundJobsError('BACKGROUND_LEASE_LOST', 'background job lease is no longer held', { jobId, runId });
      return { nextRunAt, enabled: enabled === 1 };
    });
  }

  #recordFailure({ jobId, runId, nowMs, nowIso, code, message }) {
    return this.#store.transaction(() => {
      const held = this.#store.get('SELECT run_id FROM engram_background_leases WHERE job_id = ?', jobId);
      if (!held || held.run_id !== runId) return { leaseLost: true };
      const job = this.#store.get('SELECT * FROM engram_background_jobs WHERE job_id = ?', jobId);
      if (!job) return { leaseLost: true };
      const schedule = JSON.parse(job.schedule_json);
      const attempts = job.attempts + 1;
      const dead = attempts >= job.max_attempts;
      const status = dead ? 'dead_letter' : 'retry_wait';
      const wait = dead ? 0 : backoffFor(attempts, schedule.backoffBaseMs, schedule.backoffMaxMs);
      const nextRunAt = toIso(Math.min(MAX_DATE_MS, nowMs + wait), 'nextRunAt');
      const lastError = (code + ': ' + message).slice(0, 1000);
      const removed = this.#store.run('DELETE FROM engram_background_leases WHERE job_id = ? AND run_id = ?', jobId, runId);
      if (removed.changes !== 1) return { leaseLost: true };
      this.#store.run(
        'UPDATE engram_background_jobs SET status = ?, attempts = ?, next_run_at = ?, last_run_at = ?, last_error = ?, updated_at = ? WHERE job_id = ?',
        status, attempts, nextRunAt, nowIso, lastError, nowIso, jobId,
      );
      return { leaseLost: false, status, attempts, nextRunAt };
    });
  }

  #armTimer(token) {
    const timer = setTimeout(() => {
      this.#timer = null;
      if (token !== this.#timerToken) return;
      if (!this.#enabled()) return;
      this.drain({ now: Date.now() }).catch(() => {}).then(() => {
        if (token === this.#timerToken && this.#enabled()) this.#armTimer(token);
      });
    }, this.#tickMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    this.#timer = timer;
  }

  start() {
    if (!this.#enabled()) { this.stop(); return false; }
    if (this.#timer !== null) return true;
    this.#timerToken += 1;
    this.#armTimer(this.#timerToken);
    return true;
  }

  stop() {
    this.#timerToken += 1;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}
