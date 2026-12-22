# engram-client-adapter · K8b

Host-agnostic Client Adapter core for Engram v5 workbenches. It bridges the UI shell's contribution catalogue and View DTOs to an eventual DSH client binding. It contains no DSH imports, no browser globals, no React, no slot identifiers and no cache; real DSH slots/locale/theme wiring is K8c.

Contract `engram.client.adapter`, 4 methods; plugin `clientAdapterPlugin` → service `clientAdapter`; injects `uiShell, commandApi`. `ClientAdapterError` code `CLIENT_INVALID` only for missing/incorrect constructor collaborators.

- `listContributions()` → shallow copies of `uiShell.listContributions()`: six workbench descriptors with enabled flags, no new registry.
- `getView(name,options={})` → delegates `uiShell.getView`; disabled state and `UI_*` errors pass through.
- `executeCommand(action,input={})` → delegates `commandApi.execute`; UI gate, validation and domain errors are unchanged. It does not expose a bypass.
- `renderLocalPage({active?,options?})` → delegates the local HTML document renderer in ui-shell, always using this adapter's uiShell (a caller cannot supply another uiShell). Other arbitrary args are forwarded through the same snapshot semantics; non-object args use the local page default view.

No theme tokens, locale catalog, real DSH slot IDs or host registration are invented here. K8c must add the thin DSH slot/theme/locale binding. Tests: `node --test "test/*.test.js"`.
