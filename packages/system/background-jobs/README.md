# engram-background-jobs · M5-3a

Durable scheduler for Engram v5. It persists job schedules, cursors, retry state and exclusive leases in SQLite, keeps handlers only in an in-memory registry, and can drain due work from a single unreferenced timer. It is wired into the root workspace lockfile by M5-4a and mounted in the default `dsh-engram` adapter manifest by M5-4b.

No third-party packages are used: only Node built-ins plus the existing `sqlite-store`, `feature-switch-hub` and `contracts` package dependencies.

## Migration

The package exports global migration **v6 `background-jobs-v0`**:

- `engram_background_jobs(job_id PK, schedule_json, status pending|retry_wait|dead_letter, enabled 0|1, next_run_at, attempts, max_attempts, cursor_json, last_run_at, last_stats_json, last_error, created_at, updated_at)`
- `engram_background_leases(job_id PK → jobs, run_id UNIQUE, owner, acquired_at, lease_until)` and a due-job index.

`docs/architecture/migration-ledger.md` records v5 (`index-projection-v0`, M1a) and v6 `background-jobs-v0`. `backgroundJobsPlugin.apply` calls `sqliteStore.migrate([BACKGROUND_JOBS_MIGRATION])`; M5-4b mounts that plugin in the default `dsh-engram` adapter manifest. Handlers are never serialized into SQLite.

## API

`BackgroundJobs({store, switches, governance?, tickMs?, owner?})`; service name `backgroundJobs`; switch `background.jobs` (default true, owner `background-jobs`).

- `schedule(job)` — `job` fields: `id` (non-empty ≤128 chars), `handler` (function), optional `intervalMs` (positive integer; omitted = one-shot), `dueAt` (Date/timestamp/ISO; default now), `leaseMs` (default 30000), `maxAttempts` (1..100, default 3), `backoffBaseMs` (default 1000), `backoffMaxMs` (default 60000, ≥base), `enabled` (boolean, default true). Unknown/invalid fields throw `BackgroundJobsError('BACKGROUND_INVALID')`. New jobs start `pending` with `next_run_at=dueAt`. Re-registering an existing id updates schedule/maxAttempts (and `enabled` only when explicitly provided) but **preserves** persisted status, attempts, cursor and next_run_at; this is the restart path. The handler replaces the in-memory registry entry. Returns the frozen job view.
- `lease(jobId, {now?, ttlMs?, owner?, runId?})` — validates all supplied options first (including explicit `ttlMs` in `1..2147483647` and the resulting lease deadline), then inside a SQLite transaction acquires only when the job exists, is enabled, is `pending`/`retry_wait`, `next_run_at <= now`, and there is no unexpired lease. An expired lease (`lease_until <= now`) is replaced with a new `runId` (default random UUID). Returns frozen `{jobId, runId, owner, acquiredAt, leaseUntil}` or `null` when not due/locked; unknown job → `BACKGROUND_JOB_UNKNOWN`. `ttlMs` defaults to the job's `leaseMs`.
- `renewLease(lease, {now?, ttlMs?})` — extends only the held `job_id+run_id`; missing/mismatched lease → `BACKGROUND_LEASE_LOST`. Returns updated lease.
- `releaseLease(lease)` — deletes only the held run; returns `true`; missing/mismatched → `BACKGROUND_LEASE_LOST`.
- `cursor(jobId)` — read-only persisted cursor value (JSON) or `null`; unknown → `BACKGROUND_JOB_UNKNOWN`.
- `retry(jobId, {now?})` — manual reschedule: sets `pending`, enabled, attempts 0, `next_run_at=now`, clears `last_error`; persisted `cursor`, `lastStats` and `lastRunAt` are preserved until the next successful drain. Does not steal an active lease.
- `drain({now?, limit?, jobIds?})` — see below. `limit` 1..1000 (default 100).
- `status()` — enabled: `{status:'ready', enabled:true, timerActive, draining, jobs:[jobView...]}`. `jobView` contains `jobId, enabled, status, nextRunAt, attempts, maxAttempts, cursor, lastRunAt, lastError, lastStats, intervalMs, leaseMs, backoffBaseMs, backoffMaxMs, lease, createdAt, updatedAt`. Disabled: frozen `{status:'paused', state:'paused', enabled:false, switchId:'background.jobs', code:'BACKGROUND_FEATURE_DISABLED', reason:'background.jobs is disabled', timerActive, draining, jobs:[]}` with no store reads.
- `start()` — arms one `setTimeout` with `tickMs` only when the switch is enabled; returns false and clears any timer when disabled; idempotent while armed. `stop()` — clears the timer and invalidates any in-flight re-arm.
- `backgroundJobsPlugin` — `inject:['sqliteStore','featureSwitches']`, `optional:['governance']`, config `{autoStart?:boolean (default true), tickMs?:positive integer (default 1000), owner?:string}`. Registers the switch, migrates v6, provides `backgroundJobs`, arms the timer only when enabled and `autoStart !== false`, subscribes to `featureSwitches.onChange` for `background.jobs` to start/stop, and stops/unsubscribes through `ctx.effect` cleanup on dispose.

When the switch is off, write operations (`schedule`, `lease`, `renewLease`, `releaseLease`, `retry`) throw `BackgroundJobsError('BACKGROUND_FEATURE_DISABLED')`; `drain` returns a paused result without store access/writes; `status` is paused; no timer is armed. `cursor` remains a read-only query.

Integer durations (`intervalMs`, `leaseMs`, `backoffBaseMs`, `backoffMaxMs`, `tickMs`) must be safe integers in `1..2147483647`; `now`/`dueAt` must fall in the JavaScript Date range (`±8,640,000,000,000,000 ms`), otherwise `BACKGROUND_INVALID` is thrown. `drain`/audit timestamps are stored as canonical UTC ISO strings.

## Handler contract and drain

A handler is called sequentially for each due leased job with a frozen context `{jobId, runId, trigger:'drain', cursor, now, leaseUntil, lease}`. It returns (or resolves) `undefined` or `{cursor?, stats?}`; any other result is a handler failure (`BACKGROUND_RESULT_INVALID`). `cursor`/`stats` must be JSON-serializable. `cursor` omitted leaves the persisted cursor unchanged; returning `cursor` advances it **only on successful commit**. For `stats`, only omitted/`undefined`/`null` are stored as null; any other value whose JSON serialization throws or yields `undefined` (for example a function or symbol) is `BACKGROUND_RESULT_INVALID`. A handler that throws an error whose `code` happens to be `BACKGROUND_LEASE_LOST` is still an ordinary handler failure (attempts/backoff/dead-letter and lease release apply); `lease_lost` is reserved for the actual lease-ownership recheck during failure/success commit.

On success, one transaction rechecks the lease `run_id`, writes the new cursor/stats, resets attempts to 0, clears last_error, sets `next_run_at = now + intervalMs` for periodic jobs or disables the job (enabled=0, pending) for one-shot jobs, and deletes the held lease. A commit after another process has taken over the expired lease throws `BACKGROUND_LEASE_LOST`, records a `lease_lost` result and changes no job state/cursor.

On handler failure (or invalid result), the lease is still held: attempts increment, cursor and stats stay unchanged, `last_error` is `"<code>: <message>"` (bounded), and the job moves to `retry_wait` with `next_run_at = now + min(backoffMaxMs, backoffBaseMs × 2^(attempts-1))`. When `attempts >= maxAttempts` it becomes `dead_letter` with `next_run_at=now` and is not selected by drain until `retry(jobId)` is called. If the lease was taken over before the failure could be recorded, the result is `lease_lost` and the new holder's state is untouched.

`drain` processes due rows ordered by `next_run_at ASC, job_id ASC`, optionally limited/filtered by `jobIds`. Concurrent calls on one instance share the exact same in-flight promise (`#drainPromise`), and the sentinel is installed before the async drain body runs, so even a synchronous handler that calls `drain()` re-entrantly receives the outer in-flight promise instead of starting a nested drain. Do not `await` a re-entrant `drain()` from inside its own handler: it waits on the outer drain (a self-deadlock). Across instances/processes the SQLite lease CAS is the exclusion mechanism. Each drain returns:

`{status:'ok'|'degraded'|'paused', enabled, now, limit, selected, leased, processed, succeeded, failed, leaseLost, skipped, results[], errors[], audit}`

- result outcomes: `ok`, `retry`, `dead_letter`, `lease_lost`, `skipped` (persisted job with no in-memory handler) or `error` (lease acquisition failure).
- `status` is `degraded` if any failure, lease loss, skipped/missing handler, error or audit error occurred.
- `selected` is the number of due rows considered; a row locked by another valid lease is selected but not leased.

### Optional governance audit

If a governance service with `startRun`/`finishRun` is available (direct option or plugin optional service), each non-empty drain starts one run with `kind:'background'`, unique id `background:<uuid>`, and finishes it `succeeded` or `failed` with stats `{selected, leased, succeeded, failed, leaseLost, skipped}`. A drain with no due jobs writes no audit run. Audit failures are captured in `audit.errors` and mark the drain `degraded` but never roll back handler/lease state.

### Automatic drain

`apply` arms exactly one `setTimeout` (`tickMs`) and calls `.unref()` on it, so it never keeps the process alive. A tick drains once with `now=Date.now()`; when the drain settles and the switch is still enabled the same single timer is re-armed (no overlapping ticks). `autoStart:false` or the `background.jobs` switch off means no timer. Disabling the switch stops the timer; re-enabling starts it again. Plugin dispose stops the runner and unsubscribes.

## Consumer jobs (M5-5)

Consumers register themselves only through their optional late-bound `backgroundJobs` dependency; this package does not import their code and its public API/exports are unchanged. Each registered row starts `pending`, with `intervalMs:60000`, first `dueAt` one cadence interval after registration (no immediate boot-time sweep), the scheduler's default `leaseMs:30000`, `maxAttempts:3`, `backoffBaseMs:1000`, `backoffMaxMs:60000`. The cadence is a first-pass conservative value, not a benchmarked/calibrated optimum.

| job id | handler action | job cursor | stats |
|---|---|---|---|
| `auto-production.cold-drain` | `autoProduction.runCold({trigger:'scheduled'})` (cold only; hot/startup untouched) | none (Event Journal per-session cursors remain authority) | cold run report incl. mode/trigger/processed/done/errors |
| `graph-organize.expire-due` | existing synchronous `graphOrganize.expireDue({})` TTL sweep | none | sweep report incl. status/scanned/due/transitioned/remainingDue/results/errors |
| `index-engine.sync-pending` | existing incremental `indexEngine.syncPending()` (never full rebuild) | integer `report.checkpoint` mirror; `engram_projection_checkpoints` authoritative | sync report incl. consumer/consumed/from/to/checkpoint/pendingOutbox/vectors |
| `sleep-runtime.run` (legacy opt-in mount only) | existing `sleepRuntime.run({trigger:'scheduled'})` | `report.cursorAfter` mirror; sleep cursors/lock authoritative | sleep run report incl. status succeeded/trigger/items/stats |

The three default jobs are registered in the default 21-plugin `dsh-engram` runtime; the fourth exists only when legacy `sleep-runtime` is explicitly mounted. Handlers receive the normal scheduler context/lease; a handler may return paused/degraded domain reports as successful stats, while thrown errors use the normal retry/backoff/dead-letter path. Domain locks/cursors/checkpoints are intentionally retained for idempotence and direct-API compatibility. The scheduler's in-memory handler registry still requires re-registration after restart; persisted job progress/cursors survive. Removing a consumer does not delete its persisted row (there is no job deletion API).

## Errors

`BackgroundJobsError` codes used here: `BACKGROUND_INVALID`, `BACKGROUND_JOB_UNKNOWN`, `BACKGROUND_FEATURE_DISABLED`, `BACKGROUND_LEASE_LOST`, `BACKGROUND_RESULT_INVALID`. Handler-specific codes are preserved in failure results and the `last_error` prefix (fallback `BACKGROUND_HANDLER_ERROR`).

## Boundary and open items

- Package API remains standalone: no contracts method table/row is registered for `backgroundJobs`; root workspace wiring, adapter manifest/role and the M5-5 consumer registrations are owned by their separate slices. The package still has no root manifest edits of its own.
- Handlers must be idempotent and should renew their lease with `runner.renewLease(ctx.lease)` before a long-running operation exceeds `leaseMs`; there is no background lease-heartbeat timer in M5-3a.
- No job deletion/cancellation API, no priority queues, no cross-process wake-up notification (other processes poll/lease on their own drain), no UI or host tool in this package.
- `schedule` does not serialize handlers; registrations must be re-applied after a restart. Persisted progress/cursor survive and are preserved by re-registration.
- Tests: `node --test "test/*.test.js"` from this package (temp roots, explicit clocks, same-instance concurrent drain plus synchronous handler re-entry, expired/crashed lease takeover, late commit/failure after takeover, handler-thrown reserved code, strict result/stats validation, entry ttlMs validation, backoff/dead-letter/retry with cursor/lastStats/lastRunAt retention, optional governance audit, switch-off zero-write/no-timer, unref timer cleanup, plugin auto-drain/autoStart:false).
