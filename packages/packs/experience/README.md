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

`{ text (required, 1..4000), title? (1..120), theme? (1..120), conditions? (array <=16, each 1..40), tags? (array <=16, each 1..40), scope? (1..160), confidence? 0..1 }`, additionalProperties false, initial state `candidate`.

## Lifecycle and gates

- `candidate` → `verified` via **verify** only; `candidate/verified` can `retire`.
- `verified` → `active` via **activate**; `verified` can `retire`.
- `active` → `weakened` | `stale` | `superseded` | `retired`; `weakened` → `active` | `stale` | `superseded` | `retired`; `stale` → `active` | `retired`; `superseded` → `retired`; `retired` terminal.
- **verify** requires (a) at least two `supports` evidence rows with at least two distinct `independenceKey` values and (b) at least one `helped` or `hurt` feedback. A neutral outcome does not count. It never changes state on failure.
- **recordOutcome** writes feedback; if the node is active and outcome is `hurt` (and `experience.lifecycle` is enabled) it transits to `weakened` in the same transaction. Returns `{feedback, node}` with the latest node. Other states/outcomes are feedback-only.
- **supersede** requires active/weakened and a different experience target; it writes a `superseded-by` edge in the same transaction.

## API

- `capture({text,title?,theme?,conditions?,tags?,scope?,confidence?,actor?,reason?})`; `get(nodeId)`; `list({state?,theme?,tag?,limit?})` (only `experience.lesson@1`).
- `verify({nodeId,expectedRevision,actor?,reason?})` → verified.
- `activate`, `weaken`, `stale`, `reactivate`, `retire` with `{nodeId,expectedRevision,actor?,reason?}`.
- `supersede({nodeId,expectedRevision,byNodeId,actor?,reason?})`.
- `addSource({kind,uri?,title?,...})` — gated by `experience.evidence`; registers a provenance source through governance so evidence can use its returned `id`. `kind` is required; other fields follow `GovernanceStore.addSource`.
- `attachEvidence({nodeId,sourceId,stance?,independenceKey?,excerpt?,actor?,id?})`; node must be experience.lesson@1.
- `recordOutcome({nodeId,outcome,note?,actor?,reason?})` → `{feedback,node}`.

All public write methods snapshot their input object once (spread) at entry. expectedRevision is enforced by writeGate; stale → `WRITE_REVISION_CONFLICT`. Review/evidence/feedback/edge and node transitions are in `sqliteStore.transaction`.

## Feature switches (all default true; all depend on `experience.pack`)

`experience.pack` (master), `experience.capture`, `experience.evidence`, `experience.verify`, `experience.lifecycle`, `experience.feedback`. Each write path checks its switch before any change; disabled → `ExperiencePackError('EXPERIENCE_FEATURE_DISABLED')`; reads are not disabled.

## Errors

`EXPERIENCE_FEATURE_DISABLED`, `EXPERIENCE_INVALID`, `EXPERIENCE_NODE_NOT_FOUND`, `EXPERIENCE_WRONG_TYPE`, `EXPERIENCE_STATE_INVALID`, `EXPERIENCE_EVIDENCE_REQUIRED`, `EXPERIENCE_OUTCOME_REQUIRED`, `EXPERIENCE_SCHEMA_CONFLICT`. Write-gate/schema/governance errors pass through.

## Boundary

Direct `writeGate.submit` is the lower-level trusted write API and does not run Experience Pack's gate checks, switches, or supersede edge; direct `governance.addEvidence` / `recordFeedback` calls are also lower-level and can satisfy store-level counts without switches. Product code must call `experiencePack` methods. No automatic extraction, candidate generation, retrieval, disclosure, or automatic reactivation from feedback (only active+ hurt → weakened is automatic). No UI. Depends on local workspace packages only; tests: `node --test "test/*.test.js"`.
