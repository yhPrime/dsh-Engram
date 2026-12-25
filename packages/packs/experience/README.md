# engram-experience-pack · K4b

Default Experience domain pack for Engram v5. It registers `experience.lesson@1` and exposes evidence/outcome-gated lifecycle operations over write-gate and governance.

## Use

```js
import { experiencePackPlugin } from 'engram-experience-pack'
const experience = kernel.ctx.get('experiencePack')
const lesson = experience.capture({ text: 'Close SQLite handles before removing temp files.', theme: 'storage' })
experience.attachEvidence({ nodeId: lesson.id, sourceId: sourceA.id })
experience.attachEvidence({ nodeId: lesson.id, sourceId: sourceB.id })
experience.recordOutcome({ nodeId: lesson.id, outcome: 'helped' })
const verified = experience.verify({ nodeId: lesson.id, expectedRevision: 1 })
const active = experience.activate({ nodeId: lesson.id, expectedRevision: verified.revision })
```

Service: `experiencePack`; inject `writeGate`, `schemaRegistry`, `featureSwitches`, `gamGraph`, `governance`, `sqliteStore`. The plugin registers six feature switches and the canonical type (existing definition must deep-equal it, otherwise `EXPERIENCE_SCHEMA_CONFLICT`).

## Type `experience.lesson@1`

`{ text (required, 1..4000), title? (1..120), theme? (1..120), conditions? (array <=16, each 1..40), tags? (array <=16, each 1..40), scope? (1..160), confidence? 0..1, environment? (non-empty string 1..160), validFrom? / validUntil? (ISO-8601 date-time string with zone) }`, additionalProperties false, initial state `candidate`.

`environment`, `validFrom` and `validUntil` are an additive, backward-compatible widening of `experience.lesson@1` (not a version bump): existing rows/capture calls stay valid, `schemaVersion` stays 1, and no migration or reindex is required. The validity window is half-open: recall requires `validFrom <= asOf < validUntil`; an omitted bound is unbounded. A present window must be a zone-qualified ISO-8601 date-time (`Z` or `±HH:MM`) whose real calendar date/time round-trips exactly — rollover strings such as `2026-02-30T00:00:00Z` and timezone-less strings are rejected rather than silently shifted — and must satisfy `validFrom < validUntil` (`EXPERIENCE_INVALID` on capture). Direct gate payloads are also schema-checked for the string shape. `scope` and `environment` are exact-match recall filters when supplied; omitted bounds/tags mean unrestricted. Runtime recall projection/filtering and TTL sweeping live in `index-engine`, `disclosure-gate` and `graph-organize` (S2); experience-pack only accepts and stores the metadata.

## Lifecycle and gates

- `candidate` → `verified` via **verify** only; `candidate/verified` can `retire`.
- `verified` → `active` via **activate**; `verified` can `retire`.
- `active` → `weakened` | `stale` | `superseded` | `retired`; `weakened` → `active` | `stale` | `superseded` | `retired`; `stale` → `active` | `retired`; `superseded` → `retired`; `retired` terminal.
- **verify** requires (a) at least two `supports` evidence rows with at least two distinct `independenceKey` values and (b) at least one `helped` or `hurt` feedback. A neutral outcome does not count. It never changes state on failure.
- **recordOutcome** writes feedback; if the node is active and outcome is `hurt` (and `experience.lifecycle` is enabled) it transits to `weakened` in the same transaction. Returns `{feedback, node}` with the latest node. Other states/outcomes are feedback-only.
- **supersede** requires active/weakened and a different experience target; it writes a `superseded-by` edge in the same transaction.

## API

- `capture({text,title?,theme?,conditions?,tags?,scope?,confidence?,environment?,validFrom?,validUntil?,actor?,reason?})`; `get(nodeId)`; `list({state?,theme?,tag?,limit?})` (only `experience.lesson@1`). Unknown fields and unparseable/inverted validity windows are `EXPERIENCE_INVALID`; other schema issues surface as `WRITE_VALIDATION_FAILED`.
- `verify({nodeId,expectedRevision,actor?,reason?})` → verified.
- `activate`, `weaken`, `stale`, `reactivate`, `retire` with `{nodeId,expectedRevision,actor?,reason?}`.
- `supersede({nodeId,expectedRevision,byNodeId,actor?,reason?})`.
- `addSource({kind,uri?,title?,...})` — gated by `experience.evidence`; registers a provenance source through governance so evidence can use its returned `id`. `kind` is required; other fields follow `GovernanceStore.addSource`.
- `attachEvidence({nodeId,sourceId,stance?,independenceKey?,excerpt?,actor?,id?})`; node must be experience.lesson@1.
- `recordOutcome({nodeId,outcome,note?,actor?,reason?})` → `{feedback,node}`.

All public write methods snapshot their input object once (spread) at entry. expectedRevision is enforced by writeGate; stale → `WRITE_REVISION_CONFLICT`. Review/evidence/feedback/edge and node transitions are in `sqliteStore.transaction`.

## Gate port (M2b-2, frozen-period transition shape)

Each `experiencePack` instance exposes one read-only threshold method as an **own** non-enumerable, non-writable, non-configurable property:

```js
const verdict = experience.assessGate(candidate) // or experience.assessGate(thresholdContext) / experience.assessGate(node)
// => deeply frozen { decision: 'active' | 'dormant' | 'reject', reasons: string[], policyVersion: 'experience-gate-v1' }
```

`assessGate` is not on `ExperiencePack.prototype` and is not a new package export. It performs **no writes** — no GAM node/transition, no governance record, no write-gate command and no store mutation; it remains readable when write switches are off. It accepts an M2a `CandidateItem`, a graph-organize threshold context (`{ candidate, existing?, conflicts?, ... }`), or a candidate GAM node (`typeId: 'experience.lesson'`, `id`) mixed with optional `nodeId`/`existing`/`conflicts` references. Candidate `kind`/`typeId` may be absent, but when present must identify `experience`/`experience.lesson`; `data` must satisfy `experience.lesson@1`; optional `operation`, `independenceKey` and `observedOutcome` are validated when present.

The evidence pool follows the K4b verify gate and is read-only:

- the candidate's own non-empty `independenceKey` counts as one prospective support (graph-organize attaches it as evidence when it writes), and the candidate's `observedOutcome` of `helped`/`hurt` counts as one real outcome; `neutral`/null does not;
- governance `supports` evidence and `helped`/`hurt` feedback attached to an optional `nodeId`/node `id`, and to live `existing`/`conflicts` facts referenced by a graph-organize threshold context, are counted; distinct `independenceKey` values are required for the two-support threshold, and context-entry `observedOutcome` also counts as an outcome; terminal context entries are ignored;
- optional candidate/context `evidence` or `supports` arrays (strings or `{ stance?, independenceKey?, sourceId?, id? }`) and `feedback` or `outcomes` arrays (strings or `{ outcome }`) may supply assessment inputs directly; malformed hints are rejected;
- any `contradicts` evidence in the pool is a conflict and rejects the candidate.

Every verdict (including invalid candidates) carries `policyVersion: 'experience-gate-v1'`. `graph-organize` gives a non-null result `policyVersion` precedence over provider/runtime metadata, so an experience-specific review is recorded as `auto-governor:experience-gate-v1`; its decision/reasons semantics and thresholds are unchanged.

The frozen experience gate policy is:

- `active` when at least **two distinct `independenceKey` supports** and at least **one `helped`/`hurt` real outcome** are present and there is no contradicting evidence; reasons `['two-independent-supports', 'real-outcome-present']`;
- `dormant` when evidence is insufficient; reasons `insufficient-independent-supports` and/or `insufficient-real-outcomes`;
- `reject` for a conflicting evidence pool (`conflicting-evidence`), unreadable evidence (`evidence-unavailable`), or invalid candidate/data/hints (`invalid-candidate`, `wrong-candidate-kind`, `invalid-data`, `invalid-operation`, `invalid-independence-key`, `invalid-observed-outcome`, `invalid-evidence-input`).

The port only returns a decision; it does not call `verify`/`activate` or invent states. `graph-organize` applies the existing schema transitions (`candidate → verified → active` for an active decision). **Contract lag / 契约滞后 (frozen period)**: the `engram.experience` / 13-method `EXPERIENCE_PACK_METHODS` contract table, prototype method table and public export surface are unchanged; `assessGate` is an own-property transition shape pending thaw and migration to a versioned gate port. `engram-contracts` is intentionally not updated in this slice.

## Feature switches (all default true; all depend on `experience.pack`)

`experience.pack` (master), `experience.capture`, `experience.evidence`, `experience.verify`, `experience.lifecycle`, `experience.feedback`. Each write path checks its switch before any change; disabled → `ExperiencePackError('EXPERIENCE_FEATURE_DISABLED')`; reads are not disabled.

## Errors

`EXPERIENCE_FEATURE_DISABLED`, `EXPERIENCE_INVALID`, `EXPERIENCE_NODE_NOT_FOUND`, `EXPERIENCE_WRONG_TYPE`, `EXPERIENCE_STATE_INVALID`, `EXPERIENCE_EVIDENCE_REQUIRED`, `EXPERIENCE_OUTCOME_REQUIRED`, `EXPERIENCE_SCHEMA_CONFLICT`. Write-gate/schema/governance errors pass through.

## Boundary

Direct `writeGate.submit` is the lower-level trusted write API and does not run Experience Pack's gate checks, switches, or supersede edge; direct `governance.addEvidence` / `recordFeedback` calls are also lower-level and can satisfy store-level counts without switches. Product code must call `experiencePack` methods. The M2b-2 `assessGate` is only a read-only gate port; it does not activate or write, and `graph-organize` owns subsequent activation writes. No automatic extraction, candidate generation, retrieval, disclosure, or automatic reactivation from feedback (only active+ hurt → weakened is automatic). No UI. Depends on local workspace packages only; tests: `node --test "test/*.test.js"`.
