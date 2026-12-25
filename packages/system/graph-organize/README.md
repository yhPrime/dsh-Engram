# engram-graph-organize · M2b-1

M2b-1 graph-governance core for Engram v5. The package consumes candidates persisted by
`engram-auto-production` (`engram_auto_candidates`), validates and organizes them, and writes
the resulting GAM nodes/edges, governance evidence/reviews and index projection through the
shared write path.

Scope of this slice:

- It is a mechanism package, not a domain pack. It never imports `engram-memory-pack`,
  `engram-experience-pack` or `engram-skill-pack`, and it contains no hard-coded memory type
  list or promotion thresholds. Target type definitions come from the injected
  `schemaRegistry`; promotion policy comes from the injected `thresholdProvider`.
- It does not connect to or modify the frozen skill pack (K8c17). If no schema definition is
  registered for a candidate kind (for example `skill` while the skill pack is frozen and not
  mounted), that candidate is recorded as `skipped` with
  `GRAPH_ORGANIZE_TYPE_UNAVAILABLE`; no skill node is written.
- 151-backlog replay is M4, not this package. There is no automatic scheduler, startup replay
  or host wiring here; callers invoke `organize` / `organizeCandidate`.
- It is not added to the default `dsh-engram` assembly in this task. Root
  `package-lock.json`, workspace manifests/ledgers and frozen contract documents are outside
  this package's write scope; see **Contract lag** below.

## Service

`graphOrganizePlugin` has `name: 'graph-organize'` and publishes:

```js
inject: ['writeGate', 'gamGraph', 'governance', 'schemaRegistry', 'sqliteStore', 'featureSwitches'],
optional: ['autoProduction', 'embeddingLocal'],
```

`autoProduction` and `embeddingLocal` are looked up live on every use, so either may arrive
after the plugin mounts or leave later without unmounting `graph-organize`. A caller may
instead construct `GraphOrganizer` directly with either as a service object, a getter
returning the service, or `null`. Missing `embeddingLocal` never blocks exact dedupe or
organizing; it only disables the optional semantic-dedupe pass (fail-closed).

The provided service is named `GRAPH_ORGANIZE_SERVICE` (`'graphOrganize'`). In the
Frozen-period transition shape it exposes five **own** non-enumerable, non-writable,
non-configurable methods: `organize`, `organizeCandidate`, `status`, `supersedeChain` and
`expireDue`.
`GraphOrganizer.prototype` has only `constructor`; `GraphOrganizeRuntime` is an alias of
`GraphOrganizer`. Internal helpers are private fields, not enumerable public surface.

The feature switch is `GRAPH_ORGANIZE_SWITCH_ID` (`'graph.organize'`), owned by
`'graph-organize'`, default `true`. While it is off:

- plugin activation still only registers the switch, validates options and provides the
  service; it performs no store access and creates no organizer tables;
- `organize`, `organizeCandidate` and `status` return a generic paused result
  (`status: 'paused'`, `enabled: false`, `code: 'GRAPH_ORGANIZE_FEATURE_DISABLED'`) before
  touching the store, candidates, governance or a threshold provider — zero side effects;
- re-enabling creates the organizer's private tables lazily on the next enabled call.
This is the frozen-period zero-side-effects / 零副作用 contract for `graph.organize`.

If `graph.organize` is enabled but `autoProduction` is absent, or its candidates table does
not exist, `organize` and `organizeCandidate` return
`{ status: 'paused', enabled: true, sourceAvailable: false, code: 'GRAPH_ORGANIZE_NO_SOURCE', ... }`
and do not create organizer state or write GAM/governance. This is a paused/no-source result,
not a fake successful empty run. `status` reports the same paused/no-source state.

`graphOrganizePlugin` accepts only these plugin options:
`thresholdProvider`, `policyVersion`, `defaultLimit`, `maxLimit`, `typeMapping`. Anything else
is rejected before the plugin registers/provides anything. `GraphOrganizer` accepts the same
options plus explicit dependency objects (`store`, `gate`/`writeGate`, `graph`/`gamGraph`,
`governance`, `schemas`/`schemaRegistry`, `switches`/`featureSwitches`, `autoProduction`).
Invalid options/dependencies are rejected at construction, before any store write.

## Threshold provider and policy version

`thresholdProvider` is injected through constructor or plugin options, never through a kernel
service dependency. It may be:

- a function `(context) => result` (the same context is also passed as a second argument for
  two-argument ports);
- an object exposing one of `evaluate`, `evaluateCandidate`, `decide`, `decideCandidate`,
  `threshold`, `classify` or `resolve`, optionally with `id` and `policyVersion` metadata.

The provider receives one deeply frozen context:

```js
{
  candidate: { candidateId, kind, data, operation, canonicalKey, sourceRefs,
               independenceKey, observedOutcome, extractor, policyVersion,
               eventId, sessionId, seq, createdAt },
  candidateId, kind, typeId, schemaVersion, operation, canonicalKey, scope, environment,
  normalizedText, data, sourceRefs, independenceKey, observedOutcome, extractor,
  candidatePolicyVersion, runtimePolicyVersion, providerId,
  existing: [{ candidateId, nodeId, state, revision, typeId, schemaVersion, canonicalKey,
               scope, environment, valueHash, validFrom, validUntil, observedOutcome }],
  conflicts: [ /* same shape, only overlapping different-value conflicts */ ],
  retire: boolean
}
```

`existing` lists live organizer-owned facts in the same type/canonicalKey/scope/environment
group; `conflicts` is the subset with a different normalized value and overlapping validity.
Both contain only metadata, not governed content. The provider is called only for a valid,
non-duplicate, live candidate; validation rejects, skipped types, no-op retires and exact
duplicates do not call it. A provider may return synchronously or a Promise/thenable; both
`organize` and `organizeCandidate` then return a Promise, which is awaitable. A synchronous
provider keeps the calls synchronous. No SQLite transaction is held across an await.

Accepted results (case-insensitive aliases in parentheses):

- string `'active'` (`activate`, `approve`, `approved`, `allow`, `allowed`, `accept`,
  `accepted`, `promote`, `promoted`);
- string `'dormant'` (`hold`, `held`, `defer`, `deferred`, `pending`, `candidate`, `sleep`,
  `asleep`);
- string `'reject'` (`rejected`, `deny`, `denied`, `refuse`, `refused`, `discard`,
  `discarded`, `retire`, `retired`);
- an object with a decision in `decision`, `status`, `outcome`, `result`, `action` or `state`,
  plus optional `reason` (string), `reasons` (array of strings), `rules` (arbitrary JSON; or
  `rule` string/array), `evidence` (arbitrary JSON) and `policyVersion` (short non-empty
  control-free string). When singular `reason` is absent, non-empty `reasons` entries are
  folded in order with `'; '` and bounded to 2000 characters; if both are present, singular
  `reason` wins and the previous single-reason behavior is unchanged. The resulting reason
  reaches the threshold audit detail, governance review note, supersede review note/audit
  detail and `supersedeChain` reason fields.

There is no fail-open path:

- no provider: every valid new candidate is `dormant` with rules
  `['no-threshold-provider']` and reason
  `'no thresholdProvider configured; default dormant (fail-closed)'`;
- a provider throw/rejection is wrapped as `GRAPH_ORGANIZE_THRESHOLD_FAILED`; a malformed
  result is `GRAPH_ORGANIZE_THRESHOLD_INVALID`. Either aborts that candidate's transaction
  with no GAM, governance, ledger or audit write, leaving the candidate pending for retry.

`policyVersion` resolution for a decision is:
1. `result.policyVersion` if the provider returned one;
2. the provider object's/function's `policyVersion` metadata;
3. the organizer option `policyVersion` (default `'graph-organize-v0'`).

`reviewer` is always `'auto-governor:' + effectivePolicyVersion`. It is never a human name.
The candidate's own extractor `policyVersion` is stored separately as
`candidatePolicyVersion` in ledger evidence/audit/note and in the provider context.
Per-type gate verdicts own their version: the memory pack returns
`policyVersion: 'memory-gate-v1'` and the experience pack returns
`policyVersion: 'experience-gate-v1'` (decision/reasons semantics unchanged). Because a
non-null result `policyVersion` is the first precedence source, their reviews are
`auto-governor:memory-gate-v1` / `auto-governor:experience-gate-v1`. Providers with no result
version and no metadata still fall back to runtime `graph-organize-v0` (or the configured
runtime policyVersion), so `auto-governor:graph-organize-v0` behavior is unchanged.

Decision-to-GAM mapping follows the target schema's declared state machine; it is not a
hard-coded promotion rule:

- `active`: create in `initialState`, then follow the shortest allowed transition path to
  `active`. For `memory.fact@1` that is `candidate -> active`; for `experience.lesson@1` it is
  `candidate -> verified -> active`.
- `dormant`: create in `initialState` and, for `memory.fact@1` / `experience.lesson@1`, leave it
  in `candidate`; if the target schema declares a `dormant` state reachable from the initial
  state, that path is followed. No active projection is emitted.
- `reject`: create in `initialState`, then reach `rejected` if the schema declares it and a
  path exists, otherwise `retired` if reachable. Memory becomes `rejected`; experience has no
  `rejected` state in `@1`, so it becomes `retired`. Either way history is retained. If the
  schema declares neither terminal state, or neither is reachable from the current node state,
  the decision fails closed with `GRAPH_ORGANIZE_THRESHOLD_UNSATISFIABLE`: the whole candidate
  transaction rolls back, the candidate stays pending, and no GAM/governance/ledger/audit row
  is written. An initial state that is itself a reachable terminal target needs zero
  transitions.
- If a provider demands a state the schema cannot reach, the candidate transaction fails with
  `GRAPH_ORGANIZE_THRESHOLD_UNSATISFIABLE` (or `GRAPH_ORGANIZE_RETIRE_UNSATISFIABLE` /
  `GRAPH_ORGANIZE_SUPERSEDE_UNSATISFIABLE`); there is no partial write and no silent
  downgrade to active.

## Candidate resolution and validation

Candidates are read from the M2a table `engram_auto_candidates`. Candidate ids are processed
in deterministic order (`created_at`, then insertion row order). `organize({ limit })` takes an
optional integer from `1..maxLimit` (default `20`, max `100`); it snapshots pending candidates
before processing so a failed candidate is attempted at most once per call and stays pending.
`organizeCandidate(candidateId)` takes a non-empty control-free string; an unknown id throws
`GRAPH_ORGANIZE_CANDIDATE_NOT_FOUND`. A candidate already in the organizer ledger is
idempotent: it returns its stored result with `alreadyOrganized: true` and writes nothing.

Each candidate goes through all of these before any GAM write:

1. **Shape**: `data_json` parses to a plain object; `source_refs_json` parses to a non-empty
   string array; `kind`, `operation`, `canonical_key`, `independence_key`, `extractor`,
   `policy_version`, `event_id` are non-empty strings; `observed_outcome` is
   `null|helped|hurt|neutral`.
2. **Scope / environment / validity metadata**: optional `data.scope` and
   `data.environment` must be non-empty strings when present, and are trimmed for grouping.
   Optional `data.validFrom`/`valid_from` and `data.validUntil`/`valid_until`/`validTo`/
   `valid_to`/`expiresAt`/`expires_at` are parsed as timestamps when the target schema allows
   those fields. Missing validity means unbounded (`-inf..+inf`). String timestamps must be
   zone-qualified ISO-8601 date-times (`Z` or `±HH:MM`) and must round-trip to a real calendar
   date/time: rollover strings such as `2026-02-30T00:00:00Z`, timezone-less or date-only
   strings, and out-of-range hours/minutes/seconds/offsets are rejected (no silent
   `Date.parse` shifting). Finite numeric millisecond timestamps remain accepted for
   compatibility. `memory.fact@1` / `experience.lesson@1` now admit these optional fields
   (additive widening); validity windows are half-open and non-empty, and an invalid,
   inverted or zero-width window (`validFrom >= validUntil`) is rejected with
   `GRAPH_ORGANIZE_VALIDITY_INVALID` before any GAM write.
3. **Safety screen**: candidate metadata and data are rechecked for control characters,
   high-signal secret/Bearer/private-key material, prompt-injection/system-developer-instruction
   patterns and prompt-control keys. Any hit is `rejected` with
   `GRAPH_ORGANIZE_UNSAFE_CONTENT` (generic message; content is not echoed).
4. **Provenance**: `event_id` must exist in `engram_auto_events`, and every `sourceRefs` entry
   must equal that event's `event_id` or `payload_ref`. Forged references are rejected with
   `GRAPH_ORGANIZE_SOURCE_INVALID`.
5. **Type/schema**: the target definition is selected from the injected `schemaRegistry` (no
   built-in type list): an explicit `typeMapping[kind]` wins; otherwise a definition with
   `typeId === kind`; otherwise any registered `typeId` with the prefix `<kind>.*`. If several
   prefixed typeIds match, the definition with the highest `schemaVersion` wins (ties are
   broken by the lexicographically smallest `typeId`); use `typeMapping` when that choice must
   be pinned to a specific typeId. A kind with no registered definition is `skipped` with
   `GRAPH_ORGANIZE_TYPE_UNAVAILABLE`. The data is validated with the registry; failures are
   `rejected` with `GRAPH_ORGANIZE_SCHEMA_INVALID`. Scope errors use
   `GRAPH_ORGANIZE_SCOPE_INVALID`; malformed, inverted or zero-width validity uses
   `GRAPH_ORGANIZE_VALIDITY_INVALID`.

Validation rejections and skipped types are stable ledger entries (status `rejected` or
`skipped`, `is_fact = 0`, `nodeId: null`, `threshold: null`, `reviewer: null`) with an audit
row, so rejected/skipped candidates are not retried forever and never block later candidates.

## Deduplication, conflict replacement and operations

The normalized text is Unicode NFKC, whitespace-collapsed, trimmed and lower-cased.
`valueHash = sha256(normalizedText)`. The exact-duplicate key is
`sha256(typeId, canonicalKey, scope, environment, valueHash)` — i.e. normalized text + mapped
kind/type + canonicalKey + scope (+ environment so distinct environments are not merged).
Facts considered are only this organizer's live ledger rows (`is_fact = 1` and a current GAM
node not in `superseded|retired|rejected|expired`).

- **Exact duplicate**: a live fact with the same dedupe key is not re-created and gets no new
  revision or review. Its governance provenance is appended to the existing node (new
  deterministic source/evidence rows for new source refs, and outcome feedback when present).
  The candidate is recorded as `status: 'duplicate'`, `duplicate_of`/`duplicateOf` the existing
  node, `is_fact = 0`, `evidenceAdded`/`sourcesAdded` in its result, and an audit action
  `dedupe.evidence` with detail `duplicateKind:'exact'` (semantic fields null). The threshold provider is not called.
- **Semantic duplicate (optional, exact-first complement)**: only after exact dedupe misses and
  only when the live optional `embeddingLocal` service reports `available:true` with a model id
  and dimension. It compares the candidate's normalized text (one embedding) with every live
  fact of the same `typeId` + normalized `scope` + normalized `environment` whose validity
  window overlaps the candidate's (different `canonicalKey` is allowed). Existing node text is
  normalized the same way; cosine similarity is computed locally (no new dependency). Only
  the highest similarity at or above the conservative internal threshold `0.97` is merged
  (ties by lower `nodeId`); no public configuration/export is added. The merge reuses the
  exact duplicate path: evidence/provenance is attached to the representative node, the
  candidate is `status/decision:'duplicate'`, the threshold provider is not called, no new
  node/revision is created, and no supersede occurs. Semantic duplicate results also carry
  `duplicateKind:'semantic'`, `similarity`, `modelId`, `threshold`; the `dedupe.evidence` audit
  detail always distinguishes `duplicateKind:'exact'|'semantic'` and carries those semantic
  fields (null for exact). Missing service, `status().available !== true`, malformed returned
  vectors/model/dimension, or any thrown error from status/embed makes the semantic pass
  silently fall back to exact-only (no merge, candidate continues to normal validation/threshold).
- **Conflict**: same type + canonicalKey + scope + environment, a different `valueHash`, and
  overlapping validity windows (`aFrom < bUntil && bFrom < aUntil`, null = infinity). A
  different scope or environment never conflicts or supersedes. Only an `active` decision
  replaces: the new node is created and activated first; every live conflicting old node is
  transitioned by the shortest schema-allowed path to `superseded`; then
  `edge.create(old, 'superseded-by', new)` is written through the gate. The old node's data and
  every append-only revision are retained (transitions only, never `revise`); it simply no
  longer matches default active retrieval. A `dormant` or `rejected` new candidate never
  removes an existing active fact; it is recorded without superseding, and the conflict stays
  visible to the next threshold evaluation.
- **Evidence carried to an active replacement**: when a candidate is activated while its
  threshold context contained live/fact rows (`existing` / `conflicts`), the new node keeps
  the candidate's own provenance and also receives one `supports` evidence row per distinct
  `independenceKey` found on those live nodes (deduplicated by key; a key already present on
  the new node is not copied again) and each distinct real `helped`/`hurt` outcome found in
  their governance feedback or ledger `observedOutcome`. Several rows with the same
  `independenceKey` never become multiple independent supports. A dormant or rejected
  candidate does not inherit this evidence.
- **Supersede chain context**: every superseded old node receives one governance `context`
  evidence row (`auto-supersede-context:*`) linking it to the replacement candidate/node, an
  `approve` supersede review (`auto-supersede-review:*`, note `action:'superseded'` with old
  state, replacement id, policyVersion, reason, rules and evidence) and an append-only audit
  action `supersede.context` (old node id, edge id, evidence/review ids, previous state,
  replacement id and reason). Old data and all revisions are retained. A dormant candidate is
  re-evaluated when a later candidate arrives through the normal provider path; its node may
  take schema transitions (for `experience.lesson@1`: `candidate → verified → active →
  superseded`) and remains in history. Terminal nodes are never deleted.
- **Operations**: `forget`, `delete`, `remove`, `retire`, `dismiss` (case-insensitive) target
  all live facts in the same type/canonicalKey/scope/environment group. Only an `active`
  decision retires them (shortest path to `retired`, `contradicts` evidence, approve review);
  `dormant`/`reject` leave targets untouched. No node is created for a forget candidate. No
  live target is `noop` with `GRAPH_ORGANIZE_NO_TARGET`. `correct`, `update`, `replace`,
  `remember`, `create`, `upsert` and other operations use the normal dedupe/conflict path.

## GAM, governance, audit and transactions

All writes for one candidate are inside one outer `sqliteStore.transaction(...)`. That includes:

- the organizer ledger row and append-only audit rows;
- `writeGate.submit` calls for `node.create`, every `node.transition`, and `edge.create`;
  mutation hooks therefore run inside the same transaction and the M1a index projection
  (`indexEngine.syncPending()` registered on write gate) is committed or rolled back with
  the domain rows. This package does not import or call the index engine, and tests never
  call manual `rebuild`/`syncPending` (no manual index rebuild);
- governance source/evidence/feedback/review writes.

Node ids are deterministic: `auto:<candidateId>`. Command ids are deterministic too, for
example `graph-organize:<candidateId>:create`,
`graph-organize:<candidateId>:transition:new:<index>:<toState>` and
`graph-organize:<candidateId>:edge:<oldNodeId>`. GAM command `actor` is `'graph-organize'`;
`reason` is `'auto-governor:<effectivePolicyVersion>'`. If any write, hook, index projection or
governance call throws, the outer transaction rolls back the GAM node/edge/revisions/outbox,
write commands, governance rows, ledger, audit and index docs together. `organize` catches a
candidate failure per candidate, reports `status: 'degraded'` with `failed`/`errors`, and
leaves that candidate pending; `organizeCandidate` rethrows the failure. Retrying after the
cause is fixed reuses the same deterministic ids/commands and commits cleanly.

Governance attachment for a new node:

- one source per unique `sourceRefs` entry, with deterministic id
  `auto-source:<sha256(sourceRef)[0..32]>`, `kind: 'auto-production'`, `uri: sourceRef`,
  `occurredAt: candidate.createdAt` and metadata `{ sourceRef }`; an existing source is reused;
- one `supports` evidence row per source ref (deterministic id from
  node/source/independenceKey/stance), carrying `candidate.independenceKey`, actor = reviewer,
  and a bounded text excerpt; existing evidence ids are not duplicated. Retire uses
  `contradicts` evidence on each retired target;
- when `observedOutcome` is `helped|hurt|neutral`, one deterministic feedback row
  (`auto-feedback:<sha256(candidateId)[0..32]>`) with that outcome, actor = reviewer;
- one review for active/dormant/reject nodes (and retire targets):
  `approve` for active/verified activation, `defer` for dormant, `reject` for reject; reviewer
  is exactly `auto-governor:<effectivePolicyVersion>`. Its `note` is JSON containing
  candidateId, typeId, canonicalKey, scope, environment, thresholdDecision, policyVersion,
  reason, `rules` and an `evidence` record with candidate/source provenance and the provider's
  threshold evidence. It is an automated-governor review, not a human review. Exact duplicates
  do not add a review.

Threshold decisions and every state/edge action are also written as append-only audit rows in
`engram_graph_organize_audit` (`action` values `threshold`, `node.create`, `node.transition`,
`edge.create`, `supersede.context`, `governance.review`, `dedupe.evidence`, `reject`, `skip`, `noop`, `lifecycle.expire`), with candidate
id, node id, from/to state, decision, reviewer, rules/evidence JSON and detail JSON.

### Organizer tables

Tables are created lazily only when the switch is on and the M2a source exists (names prefixed
`engram_graph_organize_`; no global migration version is consumed):

- `engram_graph_organize_items` — one row per processed candidate: `candidate_id` PK,
  `status` (`active|dormant|rejected|duplicate|skipped|retired|noop`), `decision`, `node_id`,
  `duplicate_of`, `type_id`, `schema_version`, `kind`, `canonical_key`, `scope`, `environment`,
  `observed_outcome` (candidate outcome copied for provider context), `value_hash`, `dedupe_key`,
  `valid_from`, `valid_until` (epoch ms, nullable), `policy_version`, `reviewer`,
  `supersedes_json`, `rules_json`, `evidence_json`, `error_code`, `error_message`, `result_json`,
  `is_fact` (1 for rows that created a GAM node, including terminal threshold rejects; 0 for
  validation rejects/skips/duplicates/retires/noops), `processed_at`.
- `engram_graph_organize_audit` — append-only `id`, `candidate_id`, `node_id`, `action`,
  `from_state`, `to_state`, `decision`, `reviewer`, `rules_json`, `evidence_json`,
  `detail_json`, `created_at`.

Existing organizer ledgers created by an earlier M2b-1 build are upgraded in place with
`ALTER TABLE ... ADD COLUMN observed_outcome` when the column is missing; provider-context
summaries also fall back to the source candidate's outcome for legacy rows whose column is
null.

`is_fact = 0` action rows (duplicates, retires, validation rejects/skips, noops) never
participate in dedupe or conflict detection. Threshold-reject decisions do create a GAM node,
so their ledger row has `is_fact = 1`, but that node is terminal (`rejected` for schemas that
declare it, otherwise `retired`) and is therefore excluded from live facts by the
`superseded|retired|rejected|expired` filter.

## Service methods at a glance

### `organize({ limit }?)`

Returns a report (or a Promise when the provider is async):

```js
{
  status: 'ok' | 'degraded' | 'paused', state: same as status,
  enabled: true, sourceAvailable: true,
  policyVersion, thresholdProvider: { configured, id: null|string, policyVersion: null|string },
  processed, active, dormant, rejected, duplicate, skipped, retired, noop, failed,
  results: [result...], errors: [{ candidateId, code, message }...], pending
}
```

`processed` counts successful per-candidate result entries (including rejected/skipped/noop
decisions); `failed` counts unexpected exceptions whose candidate transactions rolled back.
`pending` is the remaining unledgered auto-candidate count. `status` is `'degraded'` when any
candidate failed, otherwise `'ok'`; paused shapes carry zero counts and empty arrays.

### `organizeCandidate(candidateId)`

Returns one result (or Promise when async), with:

```js
{
  status: 'active' | 'dormant' | 'rejected' | 'duplicate' | 'skipped' | 'retired' | 'noop',
  decision, candidateId, kind, typeId, schemaVersion, canonicalKey, scope, environment,
  nodeId, duplicateOf, supersedes: [oldNodeId...], retiredNodeIds: [nodeId...],
  policyVersion, reviewer, threshold: { decision, reason, rules, evidence, policyVersion } | null,
  errorCode, errorMessage, reason,
  sourcesAdded, sourcesReused, evidenceAdded, evidenceSkipped, feedbackAdded, feedbackSkipped,
  alreadyOrganized
}
```

Field availability depends on the path (for example validation rejections have
`threshold: null` and `nodeId: null`). `alreadyOrganized` is `true` only on an idempotent
ledger replay.

### `status()`

Disabled: generic paused shape with no store read. Enabled but source unavailable: paused shape
with `enabled: true`, `sourceAvailable: false`, `code: 'GRAPH_ORGANIZE_NO_SOURCE'`. Otherwise:

```js
{
  status: 'ready' | 'pending', state: same,
  enabled: true, switchId: 'graph.organize', sourceAvailable: true,
  policyVersion, thresholdProvider: { configured, id, policyVersion },
  defaultLimit, maxLimit, candidates, pending, processed,
  active, dormant, rejected, duplicate, skipped, retired, noop,
  counts: { active, dormant, rejected, duplicate, skipped, retired, noop },
  auditCount
}
```

`state` is `'pending'` while unprocessed auto candidates exist, otherwise `'ready'`.
`status()` is synchronous; it only reads when enabled and the source is available.

### `expireDue({ now?, limit? }?)`

Own, synchronous, bounded TTL sweep for already-active nodes; the method itself adds **no**
timer/startup hook. M5-5 exposes this unchanged method only as the optional background-jobs
handler `graph-organize.expire-due` when the late-bound `backgroundJobs` service is available. Input accepts only optional `now` (finite numeric
timestamp or parseable ISO date string; default current clock) and `limit` (integer
`1..maxLimit`; default `defaultLimit`). Invalid input throws `GRAPH_ORGANIZE_INVALID`. While
`graph.organize` is off it returns a paused shape (`status/state:'paused'`, `enabled:false`,
`code:'GRAPH_ORGANIZE_FEATURE_DISABLED'`, zero counts/errors/results) **before** touching the
store, including not lazily creating organizer tables. A malformed active window is recorded in
`errors` and the bounded batch continues; each node has its own transaction so a failed node
leaves no review/audit/transition residue for that node. A single success transitions memory
`active → expired` and experience `active → stale` (no new state is invented; stale is
non-active for recall), and writes `reviewer:'auto-governor:ttl-v1'` review
(`decision:'approve'`, note JSON `{action:'ttl-expired', previousState, toState, validFrom,
validUntil, now, policyVersion:'ttl-v1'}`; deterministic id `auto-ttl-review:<hash>`) plus an
append-only audit action `lifecycle.expire` with synthetic `candidate_id` `ttl:<nodeId>:<revision>`
and detail `commandId`, policyVersion, reason, validFrom/validUntil, sweepNow, reviewId.
Candidate/verified states are not swept; only `validUntil !== null && validUntil <= now` is due;
missing window or future `validUntil` stays active. `expireDue` never calls the threshold
provider and never writes/reads organizer candidate ledger rows. Return shape:
`{status:'ok'|'degraded'|'paused', state, enabled, now, limit, scanned, due, transitioned,
expired, staled, remainingDue, errors:[{nodeId, code, message}], results:[{nodeId,typeId,
fromState,toState,action,reviewId,reviewAdded,commandId,revision}]}`; `status:'degraded'` when
any scan/transition error occurred and still reports successful results. Repeated calls are
idempotent because transitions leave `active`. Recall filtering in disclosure-gate is the
authoritative read guard even before a sweep.

### `supersedeChain(nodeId)`

Read-only, own-method explanation of the `superseded-by` chain containing `nodeId`.
Invalid node ids throw `GRAPH_ORGANIZE_INVALID`; when `graph.organize` is disabled it returns
a paused shape with `enabled:false`, `code:'GRAPH_ORGANIZE_FEATURE_DISABLED'`, and empty
`chain`/`links` without store access. Enabled calls return a deeply frozen
`{status:'ok', nodeId, found, truncated, chain:[...], links:[...]}`; an unknown id has
`found:false`. Every enabled result includes `truncated` (boolean): it is `true` only when the
100-node cap actually omitted related nodes; a complete component of exactly 100 nodes hits
the cap but is `truncated:false`, and `found:false`/pre-ledger/unknown results also carry
`truncated:false`. (The paused shape is independent and does not promise `truncated`.) The
chain component is derived from organizer ledger `supersedes_json` and ordered oldest-to-newest
by a topological sort using in-degree recomputed inside the selected component, so even a
truncated tail begins at its oldest retained node. It is bounded to 100 nodes, and each node reports its current
GAM state/revision (or `exists:false`), ledger candidate/policy/reviewer metadata,
`supersedes`/`supersededBy`, latest supersede summary (reason, policyVersion, edge id,
context evidence id, audit id), supersede context evidence, supersede reviews and bounded
audit rows. `links` lists each `{from,to,relation:'superseded-by',candidateId,policyVersion,
reviewer,reason,edgeId}`. This method never writes and never deletes terminal history.

## Boundaries and tests

Source is ESM and imports only Node built-ins (`node:crypto`) plus package-local modules. There
are no imports from `engram-kernel`, `engram-contracts`, frozen sleep runtime, GAM/governance
implementations or any domain pack; all effects go through injected services and the typed
write gate. The package is `private`, MIT licensed, with explicit `files` allowlist
(`src`, `README.md`, `LICENSE`) and exact local workspace dependency pins for the six required
services. `engram-auto-production` is intentionally an optional injected service rather than
a hard dependency: no source module imports it, and `autoProduction` may be absent. This
package does not modify root manifests, so the root `package-lock.json` and workspace
linkage remain a root-wiring follow-up.

Run package tests with:

```sh
node --test "test/*.test.js"
```

- `test/graph-organize.test.js` covers plugin surface/injections, switch-off zero side
  effects and lazy re-enable, autoProduction absence and late arrival plus real M2a extractor
  capture, the default-dormant matrix and validation rejects/skills skip, injected provider
  decisions and policy-version routing, exact duplicate evidence-only behavior, same-key
  conflict supersession with history/edge/scope/dormant safety, validity-overlap and
  environment isolation, rollback of GAM/governance/ledger/audit/index on hook failure,
  provider throw/malformed fail-closed behavior, retire/forget, and async providers.
- `test/k-m2b1-package-boundary.test.js` checks the manifest/LICENSE/README allowlist,
  package-local imports, exports/service/switch shape and documentation phrases.
- `test/m4s2-ttl-dedupe.test.js` covers `expireDue` limit boundary/ordering, memory→expired and
  experience→stale, deterministic review/audit evidence, pause/no-schema writes, malformed-node
  errors continuing, and semantic dedupe guards (type/scope/environment/overlap), threshold
  fail-closed fallbacks, optional-service absence/unavailable/throw, evidence carry and audit.

Tests use temporary data roots, dispose kernels in `t.after`, and the integration tests mount
the real M1a index-engine/write-gate hook and disclosure-gate; they never call a manual index
rebuild.

### Contract lag (frozen-period, not changed here)

- Root `package-lock.json` / workspace package ledger and default `dsh-engram` assembly
  membership are not updated; root wiring is a separate follow-up.
- Snapshot/contract docs and any central service/plugin listing for `graphOrganize` /
  `graph.organize` are not changed here; this package documents the frozen-period own-property
  service shape and switch owner only.
- M2b-1 provides the generic `thresholdProvider` port and schema-registry state-path mapping.
  M4 S1 adds per-type `policyVersion` pass-through (memory-gate-v1 / experience-gate-v1),
  carried evidence/outcomes for active replacements, supersede context/review on old nodes,
  and the read-only `supersedeChain` explanation. The gate port remains the existing own
  property/frozen-period shape (not a contracts/prototype migration).
- M5-5 adds the optional late-bound `backgroundJobs` consumer dependency (`optional: ['autoProduction', 'embeddingLocal', 'backgroundJobs']`). The plugin registers `graph-organize.expire-due` with `intervalMs:60000`, first due one interval after registration; the scheduler owns cadence/job lease/retry/statistics and the handler merely calls the existing `expireDue({})`. `graph.organize` off yields a successful job with paused sweep stats; thrown sweep/DB errors propagate to the scheduler. The package still adds no timer and no public method/export; only `backgroundJobs`/`autoProduction` optional arrival controls registration.
- M4 S2 adds own `expireDue` TTL sweep, optional `embeddingLocal` semantic dedupe with fail-closed
  fallback, and consumes the additive `memory.fact@1`/`experience.lesson@1` validity/environment
  metadata (backward-compatible widening, still schemaVersion 1). Retrieval projection/filtering
  lives in `index-engine`/`disclosure-gate`. Skill deterministic gating remains blocked by the
  dirty/frozen skill pack (K8c17); no skill schema is registered by this package. M4 S2 itself
  added no scheduler, timer or startup job; M5-5 later registers the existing sweep as the
  optional `graph-organize.expire-due` background job without adding a timer here.
  auto-production is not invoked by the sweep.
