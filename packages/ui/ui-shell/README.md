# engram-ui-shell · K7a

UI shell foundation for Engram v5. It owns the UI feature-switch manifest and the contribution registry, and gates each read-only view request before calling view-api. K7a has no DOM/canvas renderer and no host adapter yet; those are the next slices (K7b/K8).

## Service

Plugin: `uiShellPlugin` → `uiShell`; injects `viewApi, featureSwitches`; local contract `engram.ui.shell`, 4 methods: `bootstrap, getView, listContributions, registerContribution`. `UiShellError` codes: `UI_INVALID`, `UI_UNKNOWN_VIEW`, `UI_CONTRIBUTION_CONFLICT`.

## Switch manifest (13)

- master `ui.shell` (default true)
- workbenches (each dependsOn `ui.shell`): `ui.star-map`, `ui.knowledge-tree`, `ui.inbox`, `ui.skill-manager`, `ui.runtime-trace`, `ui.controls`
- star-map front-end flags (each dependsOn `ui.star-map`): `ui.star-map.labels` (default **false**), `ui.star-map.layers`, `ui.star-map.relations`, `ui.star-map.motion`, `ui.star-map.breathing`, `ui.star-map.stardust` (others default true)

Every switch is rendered by the front-end via bootstrap's switchManifest and is enforced by `getView` before View API is called. Off = no data, not a reduced parameter.

## API

- `bootstrap()`: `{enabled,version:1,contributions,switchManifest}`; switchManifest is the **full** hub snapshot (all domains) so every function is visible. Contributions include an enabled flag (master AND workbench switch).
- `listContributions()`: built-ins in order `star-map, knowledge-tree, inbox, skill-manager, runtime-trace, controls`, each `{id,title,view,switchId,readOnly,description,enabled}`.
- `getView(name, options?)`: name is a contribution id. If `ui.shell` or its switch is off → `{enabled:false,view,data:null,reason}` without calling View API; otherwise `{enabled:true,view,data}` where data is the View API DTO. Unknown name → `UI_UNKNOWN_VIEW`; invalid options → `UI_INVALID`.
- `registerContribution({id,title,view,switchId,description?,readOnly?})`: adds an in-memory contribution for later Client Adapter UI plugins. id must be kebab-case and unique; view must be a View API view name (not getView); switchId must already be registered. Returns the described entry. No persistence.

All public inputs snapshot once. Contributions are metadata only in K7a; the six built-ins name their target views and switches. Colors by theme, shape drawings, label suppression, star-orbit/3D layouts and motion freeze will be implemented as pure render functions in K7b and wired by the Client Adapter in K8. No DB access here; only View API. No install. Test: `node --test "test/*.test.js"`.
