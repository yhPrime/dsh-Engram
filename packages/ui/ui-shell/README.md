# engram-ui-shell

UI shell foundation for Engram v5. It owns the UI feature-switch manifest and the contribution registry, and gates each read-only view request before calling view-api. The package provides a pure Canvas star-map renderer, pure DOM/canvas HTML panels and the local UI document. It has no DSH host slot/theme adapter and starts no server. **The real DSH workbench is rendered by `packages/adapters/dsh-engram/client.js`; this package's renderers remain standalone pure models/local-page reference and are not invoked by the Host bundle.**

## Service

Plugin: `uiShellPlugin` → `uiShell`; injects `viewApi, featureSwitches`; local contract `engram.ui.shell`, 4 methods: `bootstrap, getView, listContributions, registerContribution`. `UiShellError` codes: `UI_INVALID`, `UI_UNKNOWN_VIEW`, `UI_CONTRIBUTION_CONFLICT`.

## Switch manifest (15)

- master `ui.shell` (default true)
- navigation (`ui.nav.mode`, title 导航形态与位置, group `界面与星图/导航`, default true, dependsOn `ui.shell`): gates the dual-form navigation shell (top bar / side rail, position top|left|right, expand/collapse). Position and expanded state are client-side shell preferences under the localStorage key `engram:ui.nav`, not hub switches; the switch is enforced only by the client adapter.
- workbenches (each dependsOn `ui.shell`): `ui.home`, `ui.star-map`, `ui.knowledge-tree`, `ui.inbox`, `ui.skill-manager`, `ui.runtime-trace`, `ui.controls`
- star-map front-end flags (each dependsOn `ui.star-map`): `ui.star-map.labels` (default **false**), `ui.star-map.layers`, `ui.star-map.relations`, `ui.star-map.motion`, `ui.star-map.breathing`, `ui.star-map.stardust` (others default true)

Every switch is rendered by the front-end via bootstrap's switchManifest and is enforced by `getView` before View API is called. Off = no data, not a reduced parameter.

## API

- `bootstrap()`: `{enabled,version:1,contributions,switchManifest}`; switchManifest is the **full** hub snapshot (all domains) so every function is visible. Contributions include an enabled flag (master AND workbench switch).
- `listContributions()`: built-ins in order `home, star-map, knowledge-tree, inbox, skill-manager, runtime-trace, controls`, each `{id,title,view,switchId,readOnly,description,group,entryKind,enabled}`. Built-in metadata (m8-P6): `home`, `knowledge-tree`, `inbox`, `skill-manager` are `group:'main'` + `entryKind:'tab'`; `runtime-trace` and `controls` are `group:'system'` + `entryKind:'tab'`; `star-map` is `group:'main'` + `entryKind:'standalone-entry'` (served by `getView`, but not a page tab in the client navigation).
- `getView(name, options?)`: name is a contribution id. If `ui.shell` or its switch is off → `{enabled:false,view,data:null,reason}` without calling View API; otherwise `{enabled:true,view,data}` where data is the View API DTO. Unknown name → `UI_UNKNOWN_VIEW`; invalid options → `UI_INVALID`.
- `registerContribution({id,title,view,switchId,description?,readOnly?,group?,entryKind?})`: adds an in-memory contribution for later Client Adapter UI plugins. id must be kebab-case and unique; view must be a View API view name (not getView); switchId must already be registered. `group` defaults to `main` and accepts only `main|system`; `entryKind` defaults to `tab` and accepts only `tab|standalone-entry`; any other value is `UI_INVALID` and leaves the registry untouched. Returns the described entry. No persistence.

All public inputs snapshot once. Contributions are metadata only; the seven built-ins name their target views and switches. Colors by theme, shape drawings, label suppression, star-orbit/3D layouts and motion freeze are pure render functions exposed by the star-map renderer and wired by the Client Adapter. No DB access here; only View API. No install.

## Star map renderer

`src/star-map.js` provides a browser-safe, pure Canvas 2D renderer (no Node imports, no DOM globals, no timers). The caller passes the starMap DTO from View API and a `CanvasRenderingContext2D`-like object. The renderer does not own a canvas element, resize observer or requestAnimationFrame; the Client Adapter/host drives those.

Exports: `buildStarMapScene(viewModel, options)`, `drawStarMap(ctx, viewModel, options)`, `themeColor(themeId)`, `STAR_MAP_LAYOUTS`, `STAR_MAP_DEFAULTS`, `StarMapRenderError`.

- `STAR_MAP_LAYOUTS = ['orbit','layers']`; default orbit. `STAR_MAP_DEFAULTS`: width 960, height 640, time 0, labels **false**, layers/relations/motion/breathing/stardust **true**.
- `buildStarMapScene` first takes a `structuredClone` snapshot of the whole viewModel, so every nested getter is read once and its first value is used throughout; an uncloneable input → `STAR_MAP_INVALID`. It returns deterministic scene geometry: `{layout,width,height,time,motionTime,breathingTime,camera,root,themes,nodes,edges,layers,spines,orbits,stardust}`. Orbit: root center + theme clusters with three concentric orbits; layers: three glass plates + projected grid planes, a theme-colored vertical spine per theme, true 3D coordinates (x,y,z), perspective camera yaw/pitch and projected screen coordinates. Layer 0 memory, 1 experience, 2 skill; cross-layer edges carry arrowheads when drawn downward.
- colors: every theme's nodes, edges (from source theme), halos and layer spine share `themeColor(themeId)` (stable HSL hue from a local string hash). Root is neutral. Shapes follow the `engram-contracts` type-visual truth table mirrored into this file by `scripts/sync-type-visual.mjs`: memory `dodecahedron`, experience `octahedron`, skill `cube`, rule `tetrahedron`, root `icosahedron`, theme container `sphere` + halo without wireframe, and unknown node shapes use the `flat` sentinel (drawn as a visible circle, never an invisible zero-edge polyhedron). `octahedron/cube/icosahedron/dodecahedron/tetrahedron` wireframes are computed from canonical 3D vertices; color never encodes type.
- options accepted: the six defaults above plus `selectedId`. Width 320..8192, height 240..8192, time finite ≥0; unknown option/bad type/layout → `StarMapRenderError` code `STAR_MAP_INVALID`.
- switch truth: `labels:false` makes **zero** `fillText` calls (node/theme/root/layer/bottom text all suppressed); labels true adds all of them. `relations:false` draws no actual edges. `layers:false` skips orbit ellipses or glass plates/grid/spines. `stardust:false` skips seeded dust. `breathing:false` fixes halo pulse; `motion:false` freezes camera yaw/pitch, orbit phase and polyhedron spin (with breathing also off, changing `time` leaves the whole command stream identical). Layers/spines remain visible independent of labels.
- `drawStarMap` draws background, stardust, layouts (when layers on), edges (when relations on), theme/root/node halos and wireframes, then labels last. It returns `{layout,width,height,nodes,edges,themes,textDraws}`; `edges` is the scene edge total, not the number drawn when relations is off. Required ctx methods are validated per chosen options: always beginPath/moveTo/lineTo/stroke/fill/arc, plus fillText when labels on, ellipse when orbit+layers on, and closePath for layers layout. clearRect/save/restore/fillRect are optional. It uses only standard canvas primitives: beginPath/moveTo/lineTo/closePath/stroke/fill/arc/ellipse/fillRect/clearRect/fillText/save/restore.
- Every switch maps to an existing `ui.star-map.*` manifest entry; gate with `uiShell.getView('star-map')` first and pass the enabled switch values. Nothing here reads storage or performs a transition.

Other workbenches (overview, knowledge tree/inbox/skills/runtime/controls) render through their View DTOs; their DOM panels are provided below, the local app shell by `src/local-app.js`, and write commands by `engram-command-api`.

## Workbench panels and local UI document

`src/panels.js` renders pure HTML strings from a View DTO (no DOM globals or Node imports). All strings are escaped with `escapeHtml` (five metacharacters) for both text and attributes; external or user text can never become markup. It exports `renderKnowledgeTree, renderInbox, renderRuleForm, renderSkillManager, renderRuntimeTrace, renderControls, renderStarMapPanel, renderWorkbench, experienceObservationPresentation, escapeHtml`.

- knowledge-tree: nested `details` per theme → type → node, counts/state/revision, empty state.
- inbox: cards with title/type/state/revision/excerpt. Each action becomes `<button data-command="...">` with `data-node-id`, `data-revision`, `data-requires-reviewer`; actions needing a reviewer (`memory.promote/reject`, `skill.activate`) also add one `data-reviewer-input` text input per card. Unknown/empty actions are omitted with an explanation. Buttons only declare commands; the host wires events.
- skill-manager: name/description/state/tags/revHash/file count and action buttons with the same data attributes; `revise` is marked `data-needs-form="true"` (no inline form); the body is never rendered.
- runtime-trace: semantic tables for recent governance runs and outbox events; payloads are not expanded/rendered; empty states for each.
- controls: one row per switch with `data-switch-id`, checked checkbox reflecting `enabled`, visible id/owner/default/override/enabled state and `data-command="controls.setEnabled"`.
- home: read-only overview cards for to-dos, four knowledge domains, capability switches (critical-off list, summary counts) and anomalies (failed jobs/runs); it renders View data only and adds no command buttons.
- star-map: a focusable `<canvas data-engram-star-map="true">` shell (width/height/layout, role img + aria label) plus a theme legend with themeColor swatches. `drawStarMap` paints the actual canvas in the client.

`renderWorkbench(name, dto, options?)` dispatches the seven contribution ids; unknown id → UiShellError `UI_UNKNOWN_VIEW`. It never reads storage or calls commands.

`src/local-app.js` builds a complete self-contained HTML document for the local workbench: `renderLocalPage({uiShell, active='star-map', options={}})` calls `bootstrap()` and `getView(active, options)`, emits nav tabs (enabled links, disabled spans), switch count, inline CSS, no script, and one of: enabled panel, disabled workbench notice, shell-disabled notice, unknown-workbench notice. `normalizeLocalRequest(url='')` parses a `?view=` query (fragment ignored, missing/blank → star-map). It uses URLSearchParams only; no server, no network, no host slot. Private/sensitive data is never embedded as script; the host adapter provides HTTP routes and client event wiring. Footer and labels are English; `lang="zh-CN"` is the document language setting.

These functions do not start a server, install a profile or mount into DSH. Canvas drawing requires the star-map renderer bound by the host adapter.


## M7.2b2 skill manager aging hints (read-only)

`renderSkillManager(dto)` optionally renders read-only aging hints when the DTO carries them: `data-skill-age-days` on an item's `ageDays` and `data-skill-stale-advice` (plus `data-skill-stale-threshold`/`data-skill-stale-days`) for a `staleAdvice` object, with the text "Draft age N days" / "Retire suggested (advice only)". No button or command is added and no styling is rewritten: old DTOs without these fields keep the previous output unchanged, and active/deprecated/retired items never show advice.

## M7.2a2 shared rule form contract

`renderRuleForm(rule, options)` exposes the shared functional rule form (no visual redesign): title, full text, four fixed recall positions (session-assembly, task-before, topic-hit, this-session), recall text, optional scope/environment/conditional/validity, read-only derived tier, read-only proposedRecall marked as a suggestion only, and save/confirm hooks. Missing recall, missing reviewer, unresolved conflicts or disabled capabilities disable confirmation. `renderControls` remains switches-only; the detailed layout belongs to m8.

## M7.2c3 trial observation presentation contract
- `experienceObservationPresentation(dto)` is a pure frozen helper exported from panels/index. It renders the observation DTO contract only: candidate rows stay `state:'candidate'`, `stage:'trial'`, `authoritative:false`, `effective:false`, use the independent non-active label/notice, expose supervision exits only (`experience.weaken`/`experience.retire`/`experience.supersede`), and never expose approval/promotion buttons (`approvalRequired:false`).
- Disabled trial/observation state is explicit in the presentation; input DTOs are not mutated and no bodies are rendered. Visual layout/pixel work stays in m8; existing panel renderers are unchanged.
