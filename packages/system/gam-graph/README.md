# engram-gam-graph · K2

SQLite-backed GAM core for Engram v5. It stores typed current nodes, append-only node revisions, typed edges and a pending-outbox. Domain packs and the public write path go through `engram-write-gate`; the low-level mutating methods on this service are trusted internal API.

## Use

```js
import { createKernel } from 'engram-kernel'
import { sqliteStorePlugin } from 'engram-sqlite-store'
import { gamGraphPlugin } from 'engram-gam-graph'

const kernel = createKernel()
await kernel.plugin(sqliteStorePlugin, { dataRoot }).whenReady()
await kernel.plugin(gamGraphPlugin).whenReady()
const graph = kernel.ctx.get('gamGraph')
```

Service name: `gamGraph`; it injects `sqliteStore`. The plugin calls `ensureSchema()` (global migration v1 `gam-core-v0`). Migration versions are allocated in `docs/architecture/migration-ledger.md`.

## Data model

- `gam_nodes(id PK, type_id, schema_version, revision, state, created_at, updated_at)` — current head.
- `gam_node_revisions(node_id, revision, type_id, schema_version, state, data_json, actor, reason, created_at)` — primary key `(node_id, revision)`, append-only. There is no update/delete API for a revision.
- `gam_edges(id PK, from_id, relation, to_id, created_at, actor)` — unique `(from_id, relation, to_id)`; no delete API.
- `gam_outbox(id AUTOINCREMENT, event_type, subject_id, revision, payload_json, created_at, processed_at)` — written in the same transaction as the node/edge change.

`node.create` → `node.created`; `reviseNode` → `node.revised`; `transitionNode` → `node.transitioned`; `addEdge` → `edge.created`. Payloads contain locator/change fields only (not a second copy of the body).

## Read API

`getNode(id)` returns one object `{ id, typeId, schemaVersion, revision, state, data, actor, reason, createdAt, updatedAt }` or `undefined`. `listNodes({ typeId?, state?, limit?, offset? })` returns current nodes ordered by creation time/id. `listRevisions(nodeId)` returns `{ nodeId, revision, typeId, schemaVersion, state, data, actor, reason, createdAt }` in revision order (old revisions keep their historical data and state). `listEdges({ fromId?, toId?, relation? })` and `listOutbox({ pendingOnly?, afterId?, limit? })` return plain copies with parsed payloads.

## Internal write API

`createNode(input)`, `reviseNode(input)`, `transitionNode(input)` require `expectedRevision` for changes; a stale revision throws `GAM_REVISION_CONFLICT`. `createNode` generates a UUID unless a test supplies `id`. `addEdge` returns the existing edge for the same `(from, relation, to)` and does not add another outbox event. Failures roll back the whole graph transaction. `GAM_NODE_NOT_FOUND`, `GAM_REVISION_CONFLICT`, `GAM_NODE_EXISTS`, `GAM_EDGE_EXISTS`, `GAM_INVALID_ARGUMENT`, `GAM_DATA_INVALID`, `GAM_INVALID_STORE` are the `GamGraphError` codes.

State names/transitions and JSON Schema validation are **not** enforced here: those belong to `schemaRegistry` and `writeGate`. Callers that are not the gate bypass the product contract.

## Deliberately not in K2

No node/edge deletion, garbage collection, source/evidence tables, review/feedback tables, run tables, search/index consumer, or domain-specific invariants. Outbox delivery is not implemented: rows remain pending until a future index worker marks `processed_at`.

Dependencies are `engram-contracts` and `engram-sqlite-store` only. Tests: `node --test "test/*.test.js"` from this directory.
