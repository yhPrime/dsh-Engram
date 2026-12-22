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

- `register(entry)`: validates and delegates to `kernel.switches.register`; returns the frozen normalized entry and emits a change on first registration. Re-registering an identical definition (normal for dependency remounts) is idempotent and returns the existing entry without another event. Same id with a different definition throws `FeatureSwitchError('SWITCH_CONFLICT')`; malformed definitions still surface the K0 `KernelError` codes.
- `get(id)`: manifest entry or `SWITCH_UNKNOWN`.
- `isEnabled(id)`: effective value = own setting (`override ?? default`) AND every `dependsOn` entry effective. A dependent stays off while any dependency is off, even with its own override `true`.
- `setEnabled(id, boolean)`: upsert `feature_switch_overrides`; returns snapshot entry. Setting the same already-persisted override is a no-op; explicitly setting the manifest default still pins an override (it will survive a later default change). Invalid value → `SWITCH_VALUE_INVALID`; unknown id → `SWITCH_UNKNOWN`.
- `clearOverride(id)`: deletes the persisted override (falls back to manifest default), returns snapshot entry.
- `snapshot()`: sorted array `{id,title,owner,default,enabled,override,effect,dependsOn}` from the manifest plus current overrides.
- `onChange(listener)`: listener receives the same shape for the changed id; returns an unsubscribe function. Listener exceptions are isolated. `setEnabled`/`clearOverride`/`register` changes only; recompute with `snapshot()` after any change.

## Persistence and errors

`feature_switch_overrides(switch_id PK, value INTEGER 0/1, updated_at)` holds only explicit overrides; the manifest default is never copied. Rows survive reopening the database. Unknown persisted ids are kept but ignored until a matching switch is registered. Errors are `FeatureSwitchError` with `SWITCH_UNKNOWN`, `SWITCH_VALUE_INVALID`, `SWITCH_HUB_INVALID`, `SWITCH_CONFLICT`, `SWITCH_CYCLE`.

## Boundary

This hub does not define the feature catalog, does not enforce a feature by itself, and has no UI. Product features must call `isEnabled`; off means the whole backend path is skipped. Depends on `engram-contracts` and `engram-sqlite-store` only; no third-party packages. Tests: `node --test "test/*.test.js"` from this directory.
