# engram-feature-switch-hub · K3

Persists per-install feature overrides and computes the dependency-aware effective value of a K0 Feature Switch Manifest entry. It renders/executes nothing itself: each feature owner must call `isEnabled` at its backend entry, and the future UI renders the same snapshot to its frontend switch.

## Use

```js
import { featureSwitchHubPlugin } from 'engram-feature-switch-hub'
await kernel.plugin(featureSwitchHubPlugin).whenReady()
const switches = kernel.ctx.get('featureSwitches')
switches.register({
  id: 'memory.inject', title: 'Memory injection', owner: 'memory-pack', default: false,
  effect: { frontend: 'controls.memory.inject', backend: 'disclosure-gate.memory' },
})
switches.setEnabled('memory.inject', true)
if (switches.isEnabled('memory.inject')) { /* backend path */ }
```

Requires `sqliteStore` and `kernel` services. It applies global migration v3 `feature-switch-v0`; the manifest stays owned by `kernel.switches` (K0 validation, ordering and dependency existence).

## API

- `register(entry)`: delegates to `kernel.switches.register`, returns the frozen normalized entry and emits a change.
- `get(id)`: manifest entry or `SWITCH_UNKNOWN`.
- `isEnabled(id)`: effective value = own setting (`override ?? default`) AND every `dependsOn` entry effective. A dependent stays off while any dependency is off, even with its own override `true`.
- `setEnabled(id, boolean)`: upsert `feature_switch_overrides`; returns snapshot entry; same value is a no-op. Invalid value → `SWITCH_VALUE_INVALID`; unknown id → `SWITCH_UNKNOWN`.
- `clearOverride(id)`: deletes the persisted override (falls back to manifest default), returns snapshot entry.
- `snapshot()`: sorted array `{id,title,owner,default,enabled,override,effect,dependsOn}` from the manifest plus current overrides.
- `onChange(listener)`: listener receives the same shape for the changed id; returns an unsubscribe function. Listener exceptions are isolated. `setEnabled`/`clearOverride`/`register` changes only; recompute with `snapshot()` after any change.

## Persistence and errors

`feature_switch_overrides(switch_id PK, value INTEGER 0/1, updated_at)` holds only explicit overrides; the manifest default is never copied. Rows survive reopening the database. Unknown persisted ids are kept but ignored until a matching switch is registered. Errors are `FeatureSwitchError` with `SWITCH_UNKNOWN`, `SWITCH_VALUE_INVALID`, `SWITCH_HUB_INVALID`.

## Boundary

This hub does not define the feature catalog, does not enforce a feature by itself, and has no UI. Product features must call `isEnabled`; off means the whole backend path is skipped. Depends on `engram-contracts` and `engram-sqlite-store` only; no third-party packages. Tests: `node --test "test/*.test.js"` from this directory.
