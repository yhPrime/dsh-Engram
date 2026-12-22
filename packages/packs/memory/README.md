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

`{ text (required, 1..4000), title? (1..120), theme? (1..120), tags? (<=16 strings, each 1..40), scope? (1..160), kind?: 'fact'|'preference'|'rule'|'procedure', confidence?: number 0..1 }`; `additionalProperties:false`. All nodes are created in `candidate`.

Lifecycle transitions:

- `candidate` → `active` | `rejected` | `retired` (promote / reject require a reviewer; review recorded)
- `active` → `contested` | `superseded` | `expired` | `retired`
- `contested` → `active` (reviewer required, review recorded) | `superseded` | `retired`
- `superseded` / `expired` / `rejected` → `retired`; `retired` is terminal.

`contested → active` is `resolveContest`, not `promote`; `promote` accepts only candidate. `reject` records a reject review.

## API

- `capture({text,title?,theme?,tags?,scope?,kind?,confidence?,actor?,reason?})` → candidate node. Unknown fields are `MEMORY_INVALID`; schema issues surface as `WRITE_VALIDATION_FAILED`; `actor` defaults to `memory-pack`.
- `get(nodeId)`; `list({state?,theme?,kind?,limit?})` return `memory.fact` nodes (non-memory ids are `MEMORY_WRONG_TYPE`; missing → `MEMORY_NODE_NOT_FOUND`).
- `promote({nodeId,expectedRevision,reviewer,note?})` — candidate→active. Reviewer is required and an `approve` review is written in the same transaction as the transition.
- `reject({nodeId,expectedRevision,reviewer,note?})` — candidate→rejected with `reject` review.
- `contest({nodeId,expectedRevision,actor?,reason?})` — active→contested; no reviewer required. `resolveContest({nodeId,expectedRevision,reviewer,note?})` — contested→active with `approve` review.
- `supersede({nodeId,expectedRevision,byNodeId,actor?,reason?})` — active/contested→superseded, then an edge with `relation=superseded-by` from old to replacement in the same transaction. `byNodeId` must be a different `memory.fact@1` node and exists. Old revisions/data are kept.
- `expire({nodeId,expectedRevision,...})` — active→expired. `retire({nodeId,expectedRevision,...})` — non-retired valid state→retired.
- `attachEvidence({nodeId,sourceId,stance?,independenceKey?,excerpt?,actor?,id?})` → governance evidence; node must be a memory.fact. `recordFeedback({nodeId,outcome,actor?,note?,id?})` → governance feedback; node must be memory.fact.

`expectedRevision` is required on every lifecycle write and is enforced by writeGate (stale → `WRITE_REVISION_CONFLICT`). Review + transition and transition + edge are wrapped in one sqliteStore transaction, so failure rolls back all parts. The pack does not expose commandId; callers needing replay semantics should use writeGate directly or higher-level idempotency.

## Feature switches (all default true; all depend on `memory.pack`)

`memory.pack` (master), `memory.capture`, `memory.review` (promote/reject/contest/resolveContest), `memory.lifecycle` (supersede/expire/retire), `memory.evidence`, `memory.feedback`. Each write method checks the switch first; disabled throws `MemoryPackError('MEMORY_FEATURE_DISABLED')` before any write. Reads are not disabled by write switches. Switch entries have both `effect.frontend` and `effect.backend` names for the UI controls and backend guards.

## Errors and limits

`MemoryPackError` codes: `MEMORY_FEATURE_DISABLED`, `MEMORY_INVALID`, `MEMORY_NODE_NOT_FOUND`, `MEMORY_WRONG_TYPE`, `MEMORY_STATE_INVALID`, `MEMORY_REVIEW_REQUIRED`, `MEMORY_SCHEMA_CONFLICT` (an existing `memory.fact@1` definition differs from the canonical one). Write-gate/schema/governance errors pass through with their own codes.

All public write methods snapshot their input object fields once at entry before validation. Stateful getters therefore cannot validate one node/reviewer and write another. `list()` returns only `memory.fact@1`. `registerMemoryDefinition` refuses a conflicting existing definition.

Direct `writeGate.submit` remains the lower-level trusted write API and does not run Memory Pack's reviewer/switch checks (or add supersede edges); product code must use `memoryPack` methods. No automatic extraction, sleep candidates, retrieval, disclosure, supersede conflict resolution thresholds, auto-expiry scheduling, or UI controls are in this pack. No persona/sensitive data policy yet. Evidence/review thresholds beyond the reviewer requirement are intentionally left to later packs/runtime. Depends on local workspace packages listed in package.json; no third-party runtime dependency. Tests: `node --test "test/*.test.js"` from this directory.
