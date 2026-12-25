# engram-memory-pack · K4a

Default Memory domain pack for Engram v5. It registers the `memory.fact@1` type and exposes the memory lifecycle through the write gate, with candidate review and governance evidence. It is not a UI or a retrieval implementation.

## Use

```js
import { memoryPackPlugin } from 'engram-memory-pack'
// after sqliteStore, schemaRegistry, gamGraph, writeGate, governance, featureSwitches are active:
await kernel.plugin(memoryPackPlugin).whenReady()
const memory = kernel.ctx.get('memoryPack')
const candidate = memory.capture({ text: 'Use explicit revisions', theme: 'engram', kind: 'rule' })
const active = memory.promote({ nodeId: candidate.id, expectedRevision: 1, reviewer: 'alice' })
```

Service name `memoryPack`; plugin injects `writeGate`, `schemaRegistry`, `featureSwitches`, `gamGraph`, `governance`, `sqliteStore`. The plugin registers its type definition (skipping if the same version is already present, so dependency remounts are safe) and six feature switches through the idempotent feature-switch hub.

## Type `memory.fact@1`

`{ text (required, 1..4000), title? (1..120), theme? (1..120), tags? (<=16 strings, each 1..40), scope? (1..160), kind?: 'fact'|'preference'|'rule'|'procedure', confidence?: number 0..1, environment? (non-empty string 1..160), validFrom? / validUntil? (ISO-8601 date-time string with zone) }`; `additionalProperties:false`. All nodes are created in `candidate`.

`environment`, `validFrom` and `validUntil` are an additive, backward-compatible widening of `memory.fact@1` (not a version bump): existing rows/capture calls stay valid, `schemaVersion` stays 1, and no migration or reindex is required. The validity window is half-open: recall requires `validFrom <= asOf < validUntil`; an omitted bound is unbounded. A present window must be a zone-qualified ISO-8601 date-time (`Z` or `±HH:MM`) whose real calendar date/time round-trips exactly — rollover strings such as `2026-02-30T00:00:00Z` and timezone-less strings are rejected rather than silently shifted — and must satisfy `validFrom < validUntil` (`MEMORY_INVALID` on capture). Direct gate payloads are also schema-checked for the string shape. `scope` and `environment` are exact-match recall filters when supplied; omitted bounds/tags mean unrestricted. Runtime recall projection/filtering lives in `disclosure-gate` and `index-engine` (S2); memory-pack only accepts and stores the metadata.

Lifecycle transitions:

- `candidate` → `active` | `rejected` | `retired` (promote / reject require a reviewer; review recorded)
- `active` → `contested` | `superseded` | `expired` | `retired`
- `contested` → `active` (reviewer required, review recorded) | `superseded` | `retired`
- `superseded` / `expired` / `rejected` → `retired`; `retired` is terminal.

`contested → active` is `resolveContest`, not `promote`; `promote` accepts only candidate. `reject` records a reject review.

## API

- `capture({text,title?,theme?,tags?,scope?,kind?,confidence?,environment?,validFrom?,validUntil?,actor?,reason?})` → candidate node. Unknown fields and unparseable/inverted validity windows are `MEMORY_INVALID`; other schema issues surface as `WRITE_VALIDATION_FAILED`; `actor` defaults to `memory-pack`.
- `get(nodeId)`; `list({state?,theme?,kind?,limit?})` return `memory.fact` nodes (non-memory ids are `MEMORY_WRONG_TYPE`; missing → `MEMORY_NODE_NOT_FOUND`).
- `promote({nodeId,expectedRevision,reviewer,note?})` — candidate→active. Reviewer is required and an `approve` review is written in the same transaction as the transition.
- `reject({nodeId,expectedRevision,reviewer,note?})` — candidate→rejected with `reject` review.
- `contest({nodeId,expectedRevision,actor?,reason?})` — active→contested; no reviewer required. `resolveContest({nodeId,expectedRevision,reviewer,note?})` — contested→active with `approve` review.
- `supersede({nodeId,expectedRevision,byNodeId,actor?,reason?})` — active/contested→superseded, then an edge with `relation=superseded-by` from old to replacement in the same transaction. `byNodeId` must be a different `memory.fact@1` node and exists. Old revisions/data are kept.
- `expire({nodeId,expectedRevision,...})` — active→expired. `retire({nodeId,expectedRevision,...})` — non-retired valid state→retired.
- `attachEvidence({nodeId,sourceId,stance?,independenceKey?,excerpt?,actor?,id?})` → governance evidence; node must be a memory.fact. `recordFeedback({nodeId,outcome,actor?,note?,id?})` → governance feedback; node must be memory.fact.

`expectedRevision` is required on every lifecycle write and is enforced by writeGate (stale → `WRITE_REVISION_CONFLICT`). Review + transition and transition + edge are wrapped in one sqliteStore transaction, so failure rolls back all parts. The pack does not expose commandId; callers needing replay semantics should use writeGate directly or higher-level idempotency.

## Gate port (M2b-2, extended by-tool operations in M2c-2b, frozen-period transition shape)

Each `memoryPack` instance exposes one read-only threshold method as an **own** non-enumerable, non-writable, non-configurable property:

```js
const verdict = memory.assessGate(candidate) // or memory.assessGate(thresholdContext)
// => deeply frozen { decision: 'active' | 'dormant' | 'reject', reasons: string[], policyVersion: 'memory-gate-v1' }
```

`assessGate` is not on `MemoryPack.prototype` and is not a new package export. It performs **no writes** — no GAM node/transition, no governance record, no write-gate command and no store mutation; it also remains readable when write switches are off. It accepts an M2a `CandidateItem`, a graph-organize threshold context (`{ candidate, ... }`, from which `candidate` is used), or an equivalent object. Candidate `kind`/`typeId` may be absent, but when present must identify `memory`/`memory.fact`; `operation` must be a non-empty string and `data` must satisfy `memory.fact@1` (same fields, limits, enum and `additionalProperties:false` as the schema). Invalid candidates are rejected rather than throwing or mutating input.

The memory gate policy is:

Every verdict (including invalid candidates) carries `policyVersion: 'memory-gate-v1'`. `graph-organize` gives a non-null result `policyVersion` precedence over provider/runtime metadata, so a memory-specific review is recorded as `auto-governor:memory-gate-v1`; its decision/reasons semantics and thresholds are unchanged.

- `active` for an explicit persistent preference or rule: normalized `operation === 'remember'` **and** `data.kind` is `preference` or `rule`. Reasons are `['explicit-remember-preference']` or `['explicit-remember-rule']` (unchanged M2b-2 rule).
- M2c-2b by-tool operations (only additive): `operation === 'correct'` is `active` with reason `['explicit-correct-tool']` only when `candidate.canonicalKey` is an explicit non-derived key (non-empty and not the auto-production default `auto:` + exactly 64 lowercase hex characters); a correct candidate with missing/derived key is `dormant` with reason `['missing-explicit-canonical-key']` (conservative, never guesses a key). Uppercase hex or 63-hex edge forms are not treated as derived and are not additionally tightened by this gate. `operation === 'forget'` is `active` with reason `['explicit-forget-tool']` so graph-organize can take its retire path. Other non-`remember` operations are unchanged.
- `dormant` for every other valid candidate (weak speculation, missing/other `data.kind`, or other non-`remember` operation). Reasons include the stable codes `weak-speculation`, `operation-not-remember` and/or `missing-explicit-canonical-key`.
- `reject` for invalid input/data with reasons `invalid-candidate`, `wrong-candidate-kind`, `invalid-operation` or `invalid-data`.

The result only chooses among existing lifecycle states (`active`, `dormant`/`candidate`, `reject`/`rejected`); it invents no new state and does not itself transition a node. `graph-organize` owns the subsequent transaction and writes. **Contract lag / 契约滞后 (frozen period)**: the `engram.memory` / `MEMORY_PACK_METHODS` contract table, prototype method table and public export surface are unchanged; `assessGate` is an own-property transition shape pending thaw and migration to a versioned gate port. Frozen contract tables in `engram-contracts` are intentionally not updated in this slice; when thawed, add a versioned port to the contract and move the method/prototype declaration accordingly.

## Feature switches (all default true; all depend on `memory.pack`)

`memory.pack` (master), `memory.capture`, `memory.review` (promote/reject/contest/resolveContest), `memory.lifecycle` (supersede/expire/retire), `memory.evidence`, `memory.feedback`. Each write method checks the switch first; disabled throws `MemoryPackError('MEMORY_FEATURE_DISABLED')` before any write. Reads are not disabled by write switches. Switch entries have both `effect.frontend` and `effect.backend` names for the UI controls and backend guards.

## Errors and limits

`MemoryPackError` codes: `MEMORY_FEATURE_DISABLED`, `MEMORY_INVALID`, `MEMORY_NODE_NOT_FOUND`, `MEMORY_WRONG_TYPE`, `MEMORY_STATE_INVALID`, `MEMORY_REVIEW_REQUIRED`, `MEMORY_SCHEMA_CONFLICT` (an existing `memory.fact@1` definition differs from the canonical one). Write-gate/schema/governance errors pass through with their own codes.

All public write methods snapshot their input object fields once at entry before validation. Stateful getters therefore cannot validate one node/reviewer and write another. `list()` returns only `memory.fact@1`. `registerMemoryDefinition` refuses a conflicting existing definition.

Direct `writeGate.submit` remains the lower-level trusted write API and does not run Memory Pack's reviewer/switch checks (or add supersede edges); product code must use `memoryPack` methods. No automatic extraction, sleep candidates, retrieval, disclosure, supersede conflict resolution thresholds, auto-expiry scheduling, or UI controls are in this pack. The M2b-2 `assessGate` is only a read-only gate port; `graph-organize` owns activation writes and `memory` write lifecycle methods still require a reviewer. No persona/sensitive data policy yet. Depends on local workspace packages listed in package.json; no third-party runtime dependency. Tests: `node --test "test/*.test.js"` from this directory.
