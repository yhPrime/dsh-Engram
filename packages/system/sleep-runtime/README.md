# engram-sleep-runtime · K6

Sleep-runtime core for Engram v5. It consumes completed session batches after a persistent cursor, calls an injected extractor, writes only candidates / skill drafts, and audits each run (models, tokens, cost). It does not start timers or read a live session itself; those host events are wired later by the Server Adapter.

M5-5 adds an optional late-bound `backgroundJobs` consumer dependency to `sleepRuntimePlugin` only (this legacy plugin is still not a default manifest entry). When the plugin is explicitly mounted and the scheduler service is available, it registers `sleep-runtime.run` with `intervalMs:60000`, first due one interval after registration; the scheduler handler calls the existing `run({trigger:'scheduled'})` path, returns cursorAfter as the job cursor mirror and the run report as job stats. The scheduler owns cadence/job lease/retry/backoff; this package keeps its own `engram_sleep_locks`, `engram_sleep_cursors` and batch/item/dedupe ledgers as the domain idempotence authority. A throw from run (for example no configured source/extractor) propagates to scheduler retry/dead-letter. When `backgroundJobs` is absent the plugin stays active with no job; `background.jobs` off defers registration until enabled; leaving/dispose deactivates the handler and best-effort disables the persisted row. No timer, export or public method is added here.

## Service and contract

Plugin: `sleepRuntimePlugin` → service `sleepRuntime`; injects `sqliteStore, governance, featureSwitches, memoryPack, experiencePack, skillPack, indexEngine`; registers `sleep.runtime` (default true). Contract `engram.sleep.runtime`, 3 methods: `status, getCursor, run`. Constructor/plugin config accepts `source, extractor, now, leaseMs, defaultLimit`. Triggers accepted: `manual, silence, session-end, scheduled, timer` (timer alias); caller decides when to call.

- `status()` → `{enabled, sourceConfigured, extractorConfigured, leaseMs, defaultLimit, triggers, lock:{held,expiresAt?}}`. status remains readable when the switch is off.
- `getCursor(sourceId='session')` → stored cursor string or null (requires switch on).
- `run({trigger, sourceId?='session', limit?=20})` (async) → `{runId,status:'succeeded',trigger,sourceId,cursorBefore,cursorAfter,batches,items,models,usage,index}`. limit is 1..100; it counts completed, unprocessed batches after incomplete and already-processed entries are skipped.
- Errors: `SLEEP_FEATURE_DISABLED`, `SLEEP_INVALID`, `SLEEP_BUSY`, `SLEEP_SOURCE_UNAVAILABLE`, `SLEEP_EXTRACTOR_UNAVAILABLE`, `SLEEP_SOURCE_FAILED`, `SLEEP_EXTRACTOR_FAILED`, `SLEEP_EXTRACTOR_INVALID`, `SLEEP_LOCK_LOST`, `SLEEP_RUN_FAILED`. Per-item failures do not throw; they are ledger rows with status failed and a code/message.

## Ports

- source: `listCompleted({after, limit}) -> Promise<batch[]> | batch[]`. after is exclusive and may be null; batches must be sorted and only completed batches should be returned. Runtime additionally requires `batch.completed === true` (skipped before id/cursor validation otherwise); completed batches need non-empty `batch.id` and `batch.cursor` strings. Cursor is, by contract, an opaque string. Source is a trusted injected provider; K6 does not contain a session reader.
- extractor: `extract({batch, cursor, sourceId}) -> Promise|{items, model?, usage?}`. items: `{kind:'memory'|'experience'|'skill', data:object, dedupeKey?:non-empty-string}`. `usage` may contain finite non-negative `inputTokens/outputTokens/totalTokens/cost`; unknown usage fields are ignored. `model`, when present, must be a non-empty string. Invalid result/model/usage → `SLEEP_EXTRACTOR_INVALID`.

## Write semantics

- memory → `memoryPack.capture(data)`; experience → `experiencePack.capture(data)`; skill → `skillPack.draft(data)`. This runtime never promotes, approves, verifies, activates or sets state itself. New memory/experience are candidate; skill is draft. Old entries are never overwritten.
- dedupe: item.dedupeKey or stable sha256(kind + canonical JSON of data); a key already in the dedupe ledger → status duplicate (node_id points at the original) and no new node. Conflict evaluation stays in the domain packs; sleep only creates candidates.
- per batch: items are processed sequentially; each item has its own savepoint so a failure is rolled back alone and recorded in `engram_sleep_items` (status failed, error_code/error_message), while other items continue. The batch row and cursor advance only after the batch loop completes; cursor, batch row and successful item/dedupe rows commit atomically. A failed item does not block later items or later batches and is retained in the audit ledger.
- run-level source/extractor failure stops the run, leaves the cursor at the last committed batch, and governance finishes the run as failed. No cursor is reset or skipped forward past unprocessed batches.
- idempotence: after commit, cursor + `engram_sleep_batches(source_id,batch_id)` ledger skip a replayed batch even if a source ignores after; dedupe skips identical re-extracted items across batches.

## Durability, lock, audit

Own tables (CREATE IF NOT EXISTS, not a migration): `engram_sleep_cursors`, `engram_sleep_batches`, `engram_sleep_items`, `engram_sleep_dedupe`, `engram_sleep_locks`. They are runtime ledgers/time-indexes, not GAM knowledge.

Single-flight: one global `sleep` lock owned by the run id; existing unexpired lock → `SLEEP_BUSY` (before starting a governance run). acquire is atomic in SQLite; run finally releases its own lock. `leaseMs` default 30 min; an expired lock may be taken over; after awaiting the extractor the runtime renews/checks ownership and raises `SLEEP_LOCK_LOST` instead of writing if it was taken. No background heartbeat, so a very long extractor can lose its lease.

Governance: `startRun({id,kind:'sleep',cursorBefore:{sourceId,cursor}})` and `finishRun({status,cursorAfter,stats,error?})`. Stats include trigger/sourceId, per-batch item counts, total item counts, models array and summed usage tokens/cost. If indexEngine is present, a successful run calls `indexEngine.rebuild()` (K6 has no automatic outbox consumer) and records its result or error in stats.index; index failure does not roll back committed GAM writes or the cursor. There is no real timer, DSH session source, LLM client, UI, or model cost table beyond governance runs. `node --test "test/*.test.js"`.
