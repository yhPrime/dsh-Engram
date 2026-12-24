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

## Optional mutation hooks (M1a)

`gate.registerMutationHook(hook)` registers a generic, optional, synchronous hook and returns an idempotent `unregister()` function (`true` only for the call that removed the registration). It is a non-enumerable own property on each `WriteGate` instance (not on `WriteGate.prototype`, not a new module export); see the frozen-period note below.

- `hook` must be a function; anything else throws `WriteGateError('WRITE_HOOK_INVALID')` without registering.
- Hook context is a frozen snapshot `{ kind, commandId, command: <normalized command clone>, result: <command result clone> }`; mutating it cannot change the stored/returned result.
- Hooks run synchronously in registration order inside `submit()`'s existing `sqliteStore.transaction`, after the GAM write / outbox event / optional `write_commands` row and before commit. Every successful mutation kind (`node.create`, `node.revise`, `node.transition`, `edge.create`) invokes them; a `commandId` replay (same request hash) returns the stored result and does **not** invoke hooks again.
- A throwing hook propagates its original error and rolls back the whole transaction: GAM node/revision/edge, outbox event, `write_commands` row and any derived-table/checkpoint changes the hook made. A hook returning a thenable is observed (`catch` attached) and rejected with `WriteGateError('WRITE_HOOK_ASYNC')`, also rolling back. Hooks are the only extension point; `WriteGate` itself still writes only GAM + `write_commands`.
- No hooks registered (e.g. the index-engine plugin is absent): `submit` behaves exactly like K2 with zero hooks and no fake service/placeholder. Domain writes never depend on the index being present. The optional index-engine plugin registers a hook only when it is active and `writeGate` is available (`optional: ['writeGate']`); that hook calls `indexEngine.syncPending()`, which returns paused (not throw) when `retrieval.index` is disabled.

### Frozen-period transition shape

当前为冻结期过渡形态：`registerMutationHook` 为实例自有属性（non-enumerable own property），待 `contracts` 解冻后移入 `WriteGate.prototype` 并同步 `contracts.WRITE_GATE_METHODS` / `WRITE_GATE_CONTRACT`。在此之前 prototype 仍精确保持 K2 的 `constructor/getCommand/listCommands/submit`，包公开导出仍为 K2 的五个名字，旧契约常量未改。

## Boundary

`writeGate.submit` is the only **supported** write path. The `gamGraph` service still exposes its low-level mutators because this is a trusted in-process plugin architecture, not a security boundary; plugins must not use them for product writes. No domain thresholds, review/feedback, retrieval, scheduler or UI. Dependencies: `engram-contracts`, `engram-gam-graph`, `engram-schema-registry`; no third-party package.

Tests: `node --test "test/*.test.js"` from this directory.
