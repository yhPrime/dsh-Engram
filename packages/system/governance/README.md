# engram-governance · K3

SQLite records for provenance and governance shared by later domain packs: sources, evidence, reviews, feedback and run lifecycle. It defines no lifecycle thresholds and does not mutate GAM nodes.

## Use

```js
import { governancePlugin } from 'engram-governance'
await kernel.plugin(governancePlugin).whenReady() // needs sqliteStore + gamGraph
const gov = kernel.ctx.get('governance')
const source = gov.addSource({ kind: 'conversation', uri: 'session://abc' })
gov.addEvidence({ nodeId, sourceId: source.id, stance: 'supports', excerpt: '…' })
gov.recordReview({ nodeId, decision: 'approve', reviewer: 'user' })
gov.recordFeedback({ nodeId, outcome: 'helped' })
```

The plugin injects `sqliteStore` and `gamGraph`, applies global migration v4 `governance-v0`, and provides service `governance`. Node references are validated with the existing GAM node table.

## Records and API

- **Sources** — `addSource({id?, kind, uri?, title?, contentRef?, occurredAt?, metadata?})`, `getSource(id)`, `listSources({kind?})`. `kind` is required and non-empty. `contentRef` must validate as the K1 BlobRef; metadata/cursors are JSON. Source ids are generated UUIDs unless explicitly supplied.
- **Evidence** — `addEvidence({id?, nodeId, sourceId, stance?, independenceKey?, excerpt?, actor?})`, `listEvidence({nodeId?, sourceId?, stance?})`. `stance` default `supports`, also `contradicts`/`context`; `independenceKey` defaults to `sourceId` so repeated evidence from one source does not count as independent at the pack layer. Node and source must exist. `stance` is defaulted only when omitted; an unknown/null stance or filter is `GOVERNANCE_INVALID`.
- **Reviews** — `recordReview({id?, nodeId, decision, reviewer, note?})`, `listReviews({nodeId?, decision?})`; decisions `approve|reject|defer`.
- **Feedback** — `recordFeedback({id?, nodeId, outcome, actor?, note?})`, `listFeedback({nodeId?, outcome?})`; outcomes `helped|hurt|neutral`.
- **Runs** — `startRun({id?, kind, cursorBefore?})` creates `running`; `finishRun({id, status, cursorAfter?, stats?, error?})` finishes once with `succeeded|failed|cancelled`; `getRun(id)`, `listRuns({status?})`. `cursorBefore`/`cursorAfter`/`stats` are JSON; `error` is a string or Error message. Finishing an ended run is `GOVERNANCE_CONFLICT`.

All row-returning methods use camelCase objects and JSON columns are parsed. Timestamps use ISO strings generated at write time. Writes are transactional. Source, evidence, review and feedback rows are append-only (no update/delete API); runs are the one lifecycle-edited table.

## Errors

`GovernanceError`: `GOVERNANCE_INVALID`, `GOVERNANCE_NOT_FOUND`, `GOVERNANCE_DUPLICATE`, `GOVERNANCE_CONFLICT`. Missing referenced node/source → `GOVERNANCE_NOT_FOUND`; invalid enum/type/JSON → `GOVERNANCE_INVALID`.

## Boundary

No domain promotion/rejection logic, no evidence thresholds, no query ranking, no UI, no source ingestion. Later packs decide what evidence/review/feedback means. Depends on `engram-contracts` and `engram-sqlite-store`; no external packages. Tests: `node --test "test/*.test.js"` from this directory.
