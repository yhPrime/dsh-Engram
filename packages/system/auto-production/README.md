# engram-auto-production

Automatic production runtime for Engram v5: durable Event Journal, leased batches with retry/backoff, and the hot/cold candidate-capture path with an injectable extractor. The built-in deterministic hot-rules extractor parses explicit remember/correct/forget instructions, and the cold path is available as the optional background job `auto-production.cold-drain`. It is wired into the default `dsh-engram` assembly beside `graph-organize`.

Scope boundary: this package only persists canonical events, processing batches and `CandidateItem` rows. It **does not write GAM**, does not activate/govern candidates and does not import `sleep-runtime`, `contracts`, domain packs or `gam-graph`. `graph-organize` and governance consume the persisted candidates through their own pipeline.

## Service

Plugin: `autoProductionPlugin` → service `autoProduction`.

- `inject`: exactly `['sqliteStore', 'featureSwitches']`; `optional`: `['backgroundJobs']` (late-bound scheduler; the plugin stays active when it is absent or when `background.jobs` is off).
- Exports from `src/index.js`: `autoProductionPlugin`, `AUTO_PRODUCTION_SERVICE`, `registerAutoProductionDefinition`, `AutoProductionRuntime` (alias `CaptureRuntime`), `EventJournal`, `AutoProductionError`, `AUTO_PRODUCTION_SWITCHES`, `AUTO_PRODUCTION_SWITCH_ID`, `CAPTURE_SWITCH_IDS`, `AUTO_PRODUCTION_CAPTURE_SWITCHES`, `AUTO_PRODUCTION_TRIGGERS`, `AUTO_PRODUCTION_DEFAULTS`, `EVENT_STATES`, `CANONICAL_EVENT_REQUIRED_FIELDS`, `CANONICAL_EVENT_CONTEXT_FIELDS`, `CANONICAL_EVENT_FIELDS`, `CANDIDATE_ITEM_FIELDS`, `DEFAULT_POLICY_VERSION`, `normalizeCanonicalEvent`, `AUTO_PRODUCTION_CONFIG_KEYS`, `MODEL_TOOL_EXTRACTOR_ID`, `MODEL_TOOL_POLICY_VERSION`.
- **Transition shape**: the seven public service methods `observe/enqueueHot/enqueueCandidate/flushHot/runCold/status/getCursor` are non-enumerable, non-writable, non-configurable **own properties** of the runtime instance. The class prototype is just `constructor`. The service contract constant/method list is **not registered in frozen `contracts`**; `AUTO_PRODUCTION_SERVICE`, the own method list and the switch remain outside that contracts table. Workspace linking, including root `package-lock.json` and `node_modules/engram-auto-production`, is owned by the repository workspace rather than package files.
- **Switch**: `AUTO_PRODUCTION_SWITCHES` defines `auto.production` (`title: 'Auto production'`, `owner: 'auto-production'`, `default: true`, effect `{frontend:'controls.auto.production', backend:'auto-production.enabled'}`). `CAPTURE_SWITCH_IDS` / `AUTO_PRODUCTION_CAPTURE_SWITCHES` define the five L0 capture-scope switches (owner `auto-production`): `capture.tool-call` (Capture tool calls, default **false**), `capture.command` (Capture commands, default **false**), `capture.tool-result` (Capture tool results, default **false**), `capture.assistant` (Capture visible assistant output, text blocks only and never hidden reasoning, default **true**) and `capture.task-state` (Capture task state, default **false**). Registration is `registerAutoProductionDefinition(switches)`, which registers `auto.production` plus all five capture switches, so the feature-switch-hub console lists them. Each capture switch gates only its own category (independently of the others); `AUTO_PRODUCTION_SWITCHES` keeps its single historical entry.
- **开关关闭零副作用**: when `auto.production` is disabled, `plugin.apply` registers the switch and provides the service but performs no store I/O, creates no `engram_auto_*` tables and runs no startup recovery. Every service method returns a generic `{status:'paused', state:'paused', enabled:false, code:'AUTO_PRODUCTION_FEATURE_DISABLED', reason:'auto.production is disabled'}` result without reading the store or throwing (operation-shaped zero/empty fields are added as appropriate; no paths, table names, error details or input payloads are leaked). Re-enabling lazily creates/reads the tables on the next enabled call and resumes existing persisted state. **Mid-await switch-off**: if the switch is turned off while an extractor await is already in flight, that in-flight batch commits nothing (no candidates, batch status, cursor or error update); it remains `leased` until its `lease_expires_at` and is reclaimed by the next enabled claim/startup after expiry — there is no immediate forced release. The in-progress `flushHot`/`runCold` report becomes paused and its loop stops.

## Configuration

Plugin/runtime options (unknown fields are rejected with `AUTO_INVALID`):

| option | default | meaning |
|---|---:|---|
| `extractor` | built-in deterministic hot rules `{id:'builtin-hot-rules', policyVersion:'hot-rules-v0'}` (`extractHot` parses explicit remember/correct/forget, cold returns no candidates) | function or object with `extract`, `extractHot`, `extractCold` or `capture`; may be sync or async. Passing one replaces the built-in default completely. |
| `extractorId` | `extractor.id` (if non-empty) else `'injected'` | runtime-stamped `CandidateItem.extractor`; never trusted from extractor output. Default built-in rules stamp `builtin-hot-rules`. |
| `policyVersion` | `extractor.policyVersion` else `'auto-production-v0'` | runtime-stamped `CandidateItem.policyVersion`; never trusted from extractor output. Default built-in rules stamp `hot-rules-v0`. |
| `now` | `Date.now` | injectable clock returning epoch ms, a `Date` or an ISO string |
| `leaseMs` | `30000` | batch lease duration in milliseconds |
| `backoffBaseMs` | `500` | first retry delay; delay after attempt `a` is `min(backoffMaxMs, backoffBaseMs * 2^(a-1))` |
| `backoffMaxMs` | `30000` | retry delay cap |
| `maxAttempts` | `3` | an attempt is counted when a batch is claimed; reaching this many failed attempts dead-letters a temporary failure |
| `defaultLimit` | `min(20, maxLimit)` | default `runCold` batch limit |
| `maxLimit` | `100` | upper bound for `runCold`/`flushHot` limits and the startup-recovery drain per mode (1..1000) |

Example:

```js
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { autoProductionPlugin, AUTO_PRODUCTION_SERVICE } from '../src/index.js';

const kernel = createKernel();
await kernel.plugin(sqliteStorePlugin, { dataRoot }).whenReady();
await kernel.plugin(featureSwitchHubPlugin).whenReady();
await kernel.plugin(autoProductionPlugin, {
  extractor: { id: 'my-extractor', policyVersion: 'policy-1', extract: async ({ event, mode }) => ({ items: [] }) },
}).whenReady();
const auto = kernel.ctx.get(AUTO_PRODUCTION_SERVICE);
```

## Event Journal

`observe(canonicalEvent)` synchronously validates and persists one canonical event, idempotently by `eventId`. The canonical event carries the six required fields (`CANONICAL_EVENT_REQUIRED_FIELDS`: `eventId`, `occurredAt`, `kind`, `actorRole`, `payloadRef`, `sourceKind`) plus the three optional context fields from the plan (`CANONICAL_EVENT_CONTEXT_FIELDS`: `projectId`, `taskId`, `turnId`); `CANONICAL_EVENT_FIELDS` lists all nine names.

- **Inline event text (optional)**: `observe` also accepts an optional `text` string (up to 16000 characters, no C0 controls other than tab/newline/CR) so the host can persist the user message text without a raw/events reader. It is stored in `engram_auto_events.event_text`, participates in `event_hash` only when present (metadata-only events keep their original hash), and is exposed to the extractor as `context.text` / `context.event.text`. Databases without this column are upgraded in place by `ALTER TABLE ... ADD COLUMN event_text TEXT`; rows written before the column existed read back without a `text` property.

```js
{
  eventId: 'sess-1:1',              // required: sessionId:seq, seq is a positive decimal integer
  occurredAt: '2026-12-24T10:00:00.000Z', // ISO/Date/epoch ms; `time` and `timestamp` are accepted aliases
  kind: 'user.message',              // non-empty string (no hard-coded memory-type list)
  actorRole: 'user',                 // non-empty string
  payloadRef: 'raw/events/2026/12/sess-1/1-1.jsonl.zst', // non-empty reference string
  sourceKind: 'conversation',        // non-empty string; disclosure sources are forbidden
  projectId: null, taskId: null, turnId: 'turn-1', // optional strings or null
}
```

- `eventId` can instead be derived from explicit `sessionId` + `seq`; if both forms are given they must agree. `eventId` input and `sessionId` are each capped at **512 characters** (matching `enqueueHot`/`getCursor`; the derived event id is `sessionId:seq`). Unknown fields, malformed ids/times (including finite numeric `occurredAt` values outside the JS Date range), empty required scalars, control characters and invalid context types throw `AutoProductionError('AUTO_EVENT_INVALID', ...)`.
- **Ordering precondition**: new events for a session must be observed with a `seq` **strictly greater** than the highest `seq` already observed for that session. A late new event with `seq <= sessionMaxObservedSeq` throws `AutoProductionError('AUTO_EVENT_OUT_OF_ORDER')` with **zero writes** (no event/batch/cursor/hot-mark/candidate change) and leaves the cursor unchanged. Gaps (for example observed `2` then `5`) are allowed. Same-`eventId` repeats are still handled first as idempotent duplicates or `AUTO_EVENT_CONFLICT`. `getCursor`'s contiguous-terminal, monotonic guarantee relies on this ordering precondition.
- `sourceKind` is normalized with NFKC + case folding, strips Unicode format/zero-width characters (`\p{Cf}`, e.g. U+200B), dash punctuation (`\p{Pd}`, e.g. en dash U+2013, em dash U+2014, hyphen U+2010), whitespace, `_`, `.` and `-`; the normalized value is never `engram-disclosure`: `observe` throws `AUTO_EVENT_SOURCE_FORBIDDEN` and persists **no** event, no batch and no cursor (no self-amplification).
- Idempotency: repeating the same `eventId` with the same canonical content returns `{accepted:true, duplicate:true, status:<current batch status>, ...}` and leaves one event/batch. Reusing an `eventId` with different canonical content throws `AUTO_EVENT_CONFLICT` without overwriting.
- `observe` returns `{status, accepted:true, duplicate, eventId, sessionId, seq, batchId, event, batch}`. `batchId` is deterministic `batch:<eventId>`. It never calls an extractor and never writes GAM.
- **Raw events boundary**: `observe` takes `payloadRef` as supplied and stores a canonical-event hash (`engram_auto_events.event_hash`, used for idempotency/conflict detection). The upstream session source/host owns writing complete raw payloads to `raw/events/...` and registering the raw-content hash before calling `observe`; raw file writing/readback is outside this package's `sqliteStore + featureSwitches` inject surface. No raw file I/O happens here.

SQLite tables (created lazily only while enabled; no global migration version is registered):

- `engram_auto_events`: canonical event columns (`event_id`, `session_id`, `seq`, `occurred_at`, `kind`, `actor_role`, `payload_ref`, `project_id`, `task_id`, `turn_id`, `source_kind`, `event_hash`, `ingested_at`), `PRIMARY KEY(event_id)`, `UNIQUE(session_id, seq)`.
- `engram_auto_batches`: `batch_id`, `event_id`, `session_id`, `seq`, `status`, `hot`, `attempts`, `available_at` (epoch ms), `lease_owner`, `lease_expires_at` (epoch ms), `error_code`, `error_message`, `last_error_at`, `created_at`, `updated_at`, `completed_at`. Each observed event creates one batch.
- `engram_auto_hot_marks`: per-session `through_seq` effective high-water mark set by `enqueueHot`; it survives restart and applies to later in-order events within the range.
- `engram_auto_cursors`: per-session `last_seq` cursor (see below).
- `engram_auto_candidates`: persisted `CandidateItem` rows (`candidate_id`, `batch_id`, `event_id`, `session_id`, `seq`, `kind`, `data_json`, `operation`, `canonical_key`, `source_refs_json`, `independence_key`, `observed_outcome`, `extractor`, `policy_version`, `created_at`).

### Batch state machine, leases and retry

`pending → leased → done | retry_wait | dead_letter`

- `enqueueHot({sessionId, throughSeq})` upserts the hot mark (max of existing and requested `throughSeq`), marks existing non-terminal batches with `seq <= throughSeq` as `hot=1`, and returns `{status:'ok', sessionId, throughSeq, queued, hotPending}` where returned **`throughSeq` is the effective persisted high-water mark** (so a lower request after a higher mark returns the existing higher mark; it does not echo the lower request). `queued` is the number of batches newly marked hot; a later in-order `observe` with `seq <= effective throughSeq` is automatically hot. Enqueueing before events are observed is supported. It does not extract by itself.
- `flushHot({sessionId?, limit?})` (async) claims hot batches in ascending `seq` order, awaits the extractor per batch, persists candidates + marks the batch done in one transaction, and resolves only after the hot facts are persisted. `limit` defaults to `maxLimit` (1..maxLimit). Optional `sessionId` filters one session. With the default built-in hot-rules extractor, metadata-only events and text without an explicit command complete with zero candidates; explicit remember/correct/forget text produces candidates.
- `runCold({trigger?, limit?})` (async) claims non-hot batches (`hot=0`) in ascending `seq` order. `trigger` defaults to `manual` and must be one of `manual, silence, session-end, scheduled, timer, startup`; `limit` defaults to `defaultLimit` (1..maxLimit). Hot batches are reserved for `flushHot` and are not consumed by cold runs.
- A claim sets `status:'leased'`, a fresh `lease_owner`, `lease_expires_at = now + leaseMs`, and increments `attempts`. Before every claim (and therefore on the first startup recovery claim) expired leases (`lease_expires_at <= now`) are reset to `pending` and can be taken over by another runtime/worker. Unexpired leases are honored: a second worker does not steal them. A worker whose lease was taken over fails its completion/failure update with `AUTO_LEASE_LOST` and writes no candidates or batch status; that outcome is reported as `leaseLost` (degraded), not an unhandled rejection.
- Extractor errors are isolated per batch: a synchronous throw or rejected promise is classified as temporary by default → `retry_wait` with exponential backoff (`available_at` in the future) until `attempts >= maxAttempts`, then `dead_letter`. An extractor error with `permanent === true`, `retryable === false` or `temporary === false` dead-letters immediately. Invalid extractor output and candidate validation/provenance failures are permanent (`dead_letter`) and persist no candidates from that batch. Other batches continue; neither `flushHot` nor `runCold` rejects for extractor/candidate failures — the report carries `status:'degraded'` and sanitized `errors` entries.
- Before `available_at` a `retry_wait` batch is not claimable by either path; after it is due, `flushHot` retries hot batches and `runCold` retries cold batches. `attempts` is visible on the batch and in `status().batches`.
- `dead_letter` and `done` are terminal for cursor purposes. A dead-letter batch stays in the table with its error fields for inspection; it does not wedge later events in the same session.
- **Cursor**: `engram_auto_cursors.last_seq` is the per-session highest contiguous terminal (`done` or `dead_letter`) sequence among observed batches, monotonic (new observations are strictly increasing per the Ordering precondition above). `pending`, `leased` and `retry_wait` batches hold the cursor at the previous terminal seq — in particular a temporary error in `retry_wait` does **not** advance the cursor; after the retry succeeds (or a permanent error dead-letters) the cursor catches up over all contiguous terminal events. `getCursor(sessionId='default')` returns that integer (`0` when none); `status().cursors` maps every persisted session to its cursor. When disabled `getCursor` returns the generic paused object.
- **Startup recovery**: `autoProductionPlugin.apply` is async. When enabled it awaits `flushHot({limit:maxLimit})` and then `runCold({trigger:'startup', limit:maxLimit})`, so persisted pending/retry-due work and expired leases resume on boot without any new `observe`/`enqueueHot` kick. Hot work is drained first. At most `maxLimit` batches per mode are drained during startup; remaining work stays observable via `status().pending`. A crash before commit leaves the batch leased/expired or pending; a crash after commit is already `done` with its candidates committed atomically. Unexpired leases from another live worker are not stolen; they become claimable after expiry.

## CandidateItem and extractor contract

Candidate rows persist these ten fields:

```
candidateId, kind, data, operation, canonicalKey, sourceRefs,
independenceKey, observedOutcome, extractor, policyVersion
```

Extractor invocation per batch:

- The runtime awaits one call per claimed batch. A function extractor is called with one frozen context; an object extractor uses `extractHot(ctx)` for hot, `extractCold(ctx)` for cold if present, else `extract(ctx)`, else `capture(ctx)`. It may be sync or async.
- Context: `{...event, event, events:[event], mode:'hot'|'cold', trigger, batch:{batchId,eventId,sessionId,seq,attempts}, batchId, attempts}`. It contains only the canonical event metadata, never raw secrets or a database handle.
- Accepted return forms: an array of candidate objects, `{items:[...]}`, `{candidates:[...]}`, one candidate object with `kind`+`data`, or `undefined`/`null` (treated as zero candidates). Anything else is `AUTO_EXTRACTOR_INVALID` → permanent batch `dead_letter`.
- Candidate fields:
  - `kind` and `operation`: required non-empty strings up to 200 chars, no C0 control characters (including tab/newline), and secret/injection-scanned like data (no hard-coded kind list; hot examples: `remember`/`correct`/`forget`/task-state).
  - `data`: required plain JSON object (canonicalizable; no functions/undefined/cycles/non-finite numbers). Every string value is scanned with control characters (C0 except tab/newline/CR for multiline content), secrets and injection rules. **Every object key — root and nested, including keys inside array elements — is scanned with the same secret/injection rules and rejects all C0 controls including tab/newline/NUL/BEL**; prompt/message field names are normalized with NFKC and separator stripping (so `systemPrompt`, `system_prompt`, `system-prompt`, `system prompt`, `system_instructions`, `developer_message`, etc. are all rejected) before recursing. `role`/`actorRole` values `system`/`developer` are rejected.
  - `candidateId`: optional; when omitted the runtime assigns deterministic `candidate:<eventId>:<index>` (index is zero-based within the extraction). Supplied ids must be non-empty, at most 512 chars, contain no C0 controls, and are secret/injection-scanned; ids must be unique within the extraction and globally unique. Duplicate/unknown-field/illegal-value errors reference only safe schema field names or the candidate index — never the candidate text/id/key/value.
  - `canonicalKey`: optional non-empty string up to 512 chars, no C0 controls, secret/injection-scanned; default `auto:<sha256(kind + NUL + canonicalJson(data)>>`.
  - `sourceRefs`: optional; when omitted/empty the runtime stamps `[event.eventId]`. Any supplied entry must be a non-empty string equal to this batch's actual `event.eventId` or its `payloadRef`; anything else is **forged** (`AUTO_CANDIDATE_FORGED_SOURCE`) and rejects the batch. Entries are de-duplicated.
  - `independenceKey`: optional non-empty string up to 512 chars, no C0 controls, secret/injection-scanned; default `<sourceKind>:<sessionId>`.
  - `observedOutcome`: optional `helped`/`hurt`/`neutral` or null (default null).
  - `extractor`, `policyVersion`: **runtime-stamped** actual values, ignoring/overwriting anything the extractor puts there.
- **Candidate safety**: candidate `data` values/keys and the free-text metadata fields `candidateId/kind/operation/canonicalKey/independenceKey` are rejected (permanent, no candidates persisted from that batch) with `AUTO_CANDIDATE_SECRET` for high-signal secret material (private-key blocks, common provider tokens, bearer tokens, `password/secret/api_key/token=...`), `AUTO_CANDIDATE_INJECTION` for system/developer instruction markers (`ignore previous instructions`, `<system>`, `<|system|>`, `system:`, `developer:` etc., system/developer role fields or prompt/message field names), and `AUTO_CANDIDATE_INVALID` for malformed/unknown fields/control characters/duplicate ids. **Error messages never echo candidate content, object keys, candidate ids or unknown field names**; they reference only schema field names and candidate indexes. Extractor-thrown errors are likewise untrusted: **Error-object messages are never echoed** (always persisted as `extractor failed`); only primitive diagnostic throws (for example a plain string) may pass through when short/simple (collapsed to ≤200 chars), while strings containing secret/injection markers, JSON/serialized punctuation, digits or long token-like runs are replaced with `extractor failed`; unsafe/secret-shaped error codes fall back to `AUTO_EXTRACTOR_FAILED`. (This remains high-signal heuristic scanning, not a complete DLP classifier.)
- Persistence is atomic with completion: candidate rows and `status:'done'` are written in one SQLite transaction together with cursor recalculation. If candidate validation or insertion fails, the transaction rolls back and the batch is dead-lettered (permanent). No GAM table/row is touched. `graph-organize` is the intended consumer of `engram_auto_candidates`.
- **Built-in deterministic hot rules**: the default extractor `builtinHotRulesExtractor` (id `builtin-hot-rules`, policyVersion `hot-rules-v0`) parses only explicit commands at the start of the hot event text: remember / 记住 (including `记住：`), correct / 更正 / 改 (`更正为`, `改成`), forget / 忘记 / 忘掉 (with a target). Chinese 忘记/忘掉 require an explicit instruction separator (whitespace or punctuation) after the verb, so `忘记：用户喝茶`, `忘记 用户喝牛奶` and `忘掉 用户喝咖啡` parse but bare narration `忘记带伞`/`忘掉带伞` stays zero candidates; English `Correct that/this/it to: X` strips the command `to:` from the stored target while bare `Correct to: X` stays zero. A match produces one `kind:'memory'`, `operation:'remember'|'correct'|'forget'`, `data:{text:<target>,kind:'preference'}`, `sourceRefs:[eventId]` candidate, stamped with `extractor:'builtin-hot-rules'` and `policyVersion:'hot-rules-v0'`. Unmatched, ambiguous, question-form or metadata-only text produces zero candidates; no model or network call is made; injected extractors still override the default completely. Cold-mode default returns zero candidates. Exported names: `builtinHotRulesExtractor`, `extractBuiltinHotRules`, `BUILTIN_HOT_RULES_EXTRACTOR_ID`, `BUILTIN_HOT_RULES_POLICY_VERSION`. Each observed event is one batch; `payloadRef` is still not dereferenced.
- **Explicit model-tool candidate intake**: `enqueueCandidate({kind,operation,data,canonicalKey?})` is the second write entry for model maintenance tools. It accepts only `kind:'memory'`, `operation:'remember'|'correct'|'forget'`, `data:{text,kind:'preference'}` (text 1..4000 chars), and optional `canonicalKey` (undefined/empty means derive the existing `auto:<sha256>` key; a supplied key is preserved). It runs the same `CandidateItem` normalization, secret/injection scanning, canonical-key/source-ref handling and SQLite persistence as extractor output, in one transaction; invalid/unsafe input throws `AUTO_INVALID`/`AUTO_CANDIDATE_*` before any event or candidate row is written. A synthetic Event Journal row (`session_id:'model-tool'`, `eventId:'model-tool:<n>'`, `kind:'model.tool.call'`, `actorRole:'assistant'`, `payloadRef:'model-tool:<operation>'`, `sourceKind:'model-tool'`) is stored without an extractor batch, and the candidate row gets `batch_id:'batch:model-tool:<n>'`, `extractor:'model-tool'`, `policyVersion:'model-tool-v0'`, `sourceRefs:['model-tool:<n>']`. It returns the candidateId string; when `auto.production` is disabled it returns the generic paused object `{accepted:false,candidateId:null,...}` and touches no store. Callers then pass that id to graph-organize `organizeCandidate(id)`; `status().events`/`candidates` include tool rows while `batches`/hot/cold queues do not. Exported constants: `MODEL_TOOL_EXTRACTOR_ID='model-tool'`, `MODEL_TOOL_POLICY_VERSION='model-tool-v0'`.

## Service methods at a glance

- `observe(canonicalEvent)` → sync `{status, accepted:true, duplicate, eventId, sessionId, seq, batchId, event, batch}`; throws typed validation/forbidden/conflict errors. Disabled → paused `{accepted:false, duplicate:false}`.
- `enqueueHot({sessionId, throughSeq})` → `{status:'ok', sessionId, throughSeq, queued, hotPending}` (returned `throughSeq` is the effective persisted high-water mark). Disabled → paused `{queued:0, hotPending:0}`.
- `enqueueCandidate({kind, operation, data, canonicalKey?})` → candidateId string; disabled → paused `{accepted:false,candidateId:null}`.
- `flushHot(options?)` → `Promise<{status:'ok'|'degraded'|'paused', mode:'hot', trigger:null, enabled, processed, done, retryWait, deadLetter, leaseLost, candidates, candidateIds, errors}>`.
- `runCold({trigger?, limit?})` → `Promise<{status:'ok'|'degraded'|'paused', mode:'cold', trigger, enabled, processed, done, retryWait, deadLetter, leaseLost, candidates, candidateIds, errors}>`.
- `status()` → enabled: `{status, state, enabled:true, switchId, extractor:{id,noop,policyVersion}, leaseMs, backoffBaseMs, backoffMaxMs, maxAttempts, defaultLimit, maxLimit, events, candidates, pending, leased, retryWait, deadLetter, done, hotPending, batches:{total,pending,leased,done,retryWait,deadLetter}, hot:{total,pending,leased,done,retryWait,deadLetter}, cursors:{sessionId:throughSeq}, lastError}`. `status/state` is `paused` when disabled; `degraded` when any `retry_wait` or `dead_letter` batch exists; `pending` when unfinished `pending+leased+retry_wait` batches exist; else `ready`. `pending` is the unfinished backlog (`pending + leased + retry_wait`), while `batches.pending` is the exact DB status count. Disabled → generic paused object only (no store read, no details).
- `getCursor(sessionId?)` → enabled integer throughSeq (`0` for none; default session `'default'`; also accepts `{sessionId}`); disabled → generic paused object with `{sessionId:null, throughSeq:null}`.

Reports are frozen at the top level (`candidateIds`/`errors` arrays frozen). Invalid options/unknown fields throw `AUTO_INVALID`; disabled calls never throw for service operations and never touch SQLite. Extractor/candidate failures never become unhandled rejections: every await is inside per-batch try/catch and both flush/run loops resolve with a report.

## Boundaries

- Only Node built-ins (`node:crypto`) are imported by `src`; no `sleep-runtime`, contracts, GAM, domain packs or `engram-background-jobs` import.
- **Background job consumer**: when the optional `backgroundJobs` service is available (also when it arrives later), the plugin registers `auto-production.cold-drain` with `intervalMs:60000`, `dueAt` one interval after registration, and a handler that calls the same `runCold({trigger:'scheduled'})` path. The scheduler owns cadence, job lease, retry/backoff/dead-letter, job cursor and stats; the Event Journal keeps its per-batch leases and per-session cursors as the domain authority. Hot/pre-step handling, synchronous `flushHot`/`runCold` APIs, startup recovery, and domain locks are unchanged. If `auto.production` is off the handler returns the service's paused report as successful job stats; handler throw/projection errors propagate to the scheduler. A disabled `background.jobs` switch means no registration until it is enabled; leaving/detaching marks the closure inactive and best-effort disables the persisted row. No timer is added to this package.
- Wired into the default `dsh-engram` assembly; this package still has no host-specific imports.
- No GAM writes, no governance/review/activation, no UI, no network/model calls. Default extractor is the deterministic built-in hot-rules parser; cold default returns no candidates.

## M7.2c1 experience outcome observer (pure rules, no LLM)
- `ExperienceOutcomeObserver` / `createExperienceOutcomeObserver` map actual raw tool results to `used`, real observed outcomes to `outcome_observed`, and real session end to `session_ended`; the full vocabulary stays the seven contract events. Model self-description, self-rating and claims never record helped/hurt; unknown/neutral/evidence-less outcomes are never guessed; missing real references are noops.
- The observer writes only through the shared append-only `experienceTelemetry` ledger and the public `experiencePack.recordOutcome` API with deterministic feedback ids (idempotent), never via SQL business-node writes. It performs no LLM calls and no scoring. `experience.telemetry` off stops all observer writes and reads back the disabled shape.
- `autoProductionPlugin` provides the wired observer as `experienceOutcomeObserver` (and a non-enumerable `runtime.experienceOutcomeObserver`) resolving the optional `experienceTelemetry` and `experiencePack` services; existing auto-production capture, journal and hot/cold behavior are unchanged.

## M7.2c2 observer attribution hardening
- Observer stages are always derived from the real pack node state when the pack is available (active -> `active`; candidate -> `trial` only while `experience.trial` is on); a caller-supplied stage cannot forge authority. Tool results accept multiple `lessonIds`, failed/non-Engram results record nothing, and real user/tool correction evidence may support outcomes but only through `recordOutcome` with deterministic ids.
- `session_ended` groups touched events by lesson + stage + epoch and ignores prior `session_ended` rows for evidence hashing; it never records an outcome. Unknown/neutral/evidence-less inputs remain noops; telemetry-off returns the disabled shape; no prompt/answer/body/token/confidence is stored and no LLM is invoked.
