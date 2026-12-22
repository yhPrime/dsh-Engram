# engram-write-gate · K2

The only supported application write entry for the GAM core. It turns a validated command into a schema-checked, atomic node/revision/edge write with an outbox event; optional `commandId` makes retries idempotent.

## Use

```js
const gate = kernel.ctx.get('writeGate') // inject ['writeGate']
const node = gate.submit({
  kind: 'node.create', typeId: 'memory.fact', schemaVersion: 1, data: { text: 'hello' },
  commandId: 'local-001', actor: 'pipeline', reason: 'first save',
})
const revised = gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: node.revision, data: { text: 'hello!' } })
gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: revised.revision, toState: 'active' })
gate.submit({ kind: 'edge.create', fromId: node.id, relation: 'supports', toId: other.id })
```

The plugin injects `sqliteStore`, `schemaRegistry` and `gamGraph`, applies global migration v2 `write-gate-v0` (table `write_commands`), and provides the `writeGate` service.

## Commands

All commands accept optional `commandId` (non-empty string), `actor`, `reason`. Unknown fields are rejected.

- `node.create`: `typeId`, `schemaVersion`, `data`; optional `state` must equal the schema's `initialState`; optional `id` lets a caller pre-allocate a deterministic node id (e.g. a skill whose content directory is written first). Without `id` the graph generates a UUID. Selecting any other valid state at creation is rejected (`WRITE_STATE_INVALID`).
- `node.revise`: `nodeId`, `expectedRevision`, `data`. Schema is the node's `typeId` + `schemaVersion`; state is unchanged.
- `node.transition`: `nodeId`, `expectedRevision`, `toState`. The transition must be listed in the schema's `transitions[currentState]`.
- `edge.create`: `fromId`, `relation`, `toId`. Both nodes must exist. Re-creating the same semantic edge returns the existing edge without another outbox event.

`submit(command)` returns the created/updated node record, or the edge record. It runs inside one `sqliteStore.transaction`; the graph methods use nested savepoints. Any error rolls back the graph change, its outbox event and the command record together. `data` is JSON-round-tripped and capped at 256 nested container levels; deeper data throws `WRITE_DATA_INVALID` with or without a `commandId`, before any row is written.

## Validation and errors

`WriteGateError.code`: `WRITE_COMMAND_INVALID`, `WRITE_DATA_INVALID` (not JSON-serializable), `WRITE_VALIDATION_FAILED` (`details.issues` from the registry), `WRITE_STATE_INVALID`, `WRITE_UNKNOWN_NODE`, `WRITE_REVISION_CONFLICT`, `WRITE_TRANSITION_DENIED`, `WRITE_COMMAND_ID_CONFLICT`. A missing type/schema version surfaces `SchemaRegistryError` with `SCHEMA_NOT_FOUND`. A stale revision loses before any write; expectedRevision is mandatory for revise and transition.

## commandId and command log

`commandId` is optional. With one, the gate stores a canonical request hash (object keys sorted recursively) and the JSON result in `write_commands`. Repeating the same normalized command returns the stored result and performs no graph/outbox write, even after the node has moved to a newer revision. Object key order is ignored, but omitting an optional field is not equivalent to writing its default (e.g. omitted `state` vs explicit `initialState` conflicts; `actor`/`reason` also enter the hash). Reusing the id with a different normalized request throws `WRITE_COMMAND_ID_CONFLICT`. Commands without an id are not stored.

`getCommand(commandId)` → `{ commandId, requestHash, kind, result, createdAt, actor, reason }` or `undefined`; `listCommands()` returns metadata only. Commands are immutable log rows; K2 has no delete/purge API.

## Boundary

`writeGate.submit` is the only **supported** write path. The `gamGraph` service still exposes its low-level mutators because this is a trusted in-process plugin architecture, not a security boundary; plugins must not use them for product writes. No domain thresholds, review/feedback, retrieval, scheduler or UI. Dependencies: `engram-contracts`, `engram-gam-graph`, `engram-schema-registry`; no third-party package.

Tests: `node --test "test/*.test.js"` from this directory.
