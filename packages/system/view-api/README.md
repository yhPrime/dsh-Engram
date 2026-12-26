# engram-view-api

Read-only View API for Engram v5 UI workbenches. It composes plain DTOs from gamGraph, governance and feature-switch snapshots; it never writes GAM/governance/SQLite and does not expose a database handle to the UI.

## Service

Plugin: `viewApiPlugin` → `viewApi`; injects `gamGraph, governance, featureSwitches`. Contract `engram.view.api`, methods: `overview, starMap, knowledgeTree, inbox, skillManager, runtimeTrace, controls, getView`. All methods are sync and read-only; `getView(name, options)` accepts exactly those view method names. `ViewApiError` codes: `VIEW_INVALID` (options/constructor), `VIEW_UNKNOWN` (getView).

- `overview()`: `{generatedAt,totalNodes,byType,byState,byTheme,totalEdges,totalOutbox}`. byTheme uses `__uncategorized__` for the null-theme bucket; an actual theme equal to that reserved key or starting with `theme:` is escaped with a leading `theme:` (e.g. real `__uncategorized__` → key `theme:__uncategorized__`).
- `starMap()`: `{generatedAt,root:{id:'engram-root',title:'Engram',shape:'icosahedron'},themes:[{id,theme,label,shape:'dodecahedron',count}],nodes:[{id,typeId,schemaVersion,state,revision,title,theme,themeId,shape,updatedAt}],edges:[{id,fromId,toId,relation}]}`. Shapes: memory `octahedron`, experience `cube`, skill `icosahedron`, rule `octahedron`, unknown `sphere`. Themes are `theme-<sha256 prefix>`; null theme is labeled `Uncategorized` and still gets a theme id.
- `knowledgeTree()`: `{themes:[{themeId,theme,label,count,children:[{typeId,label,shape,count,nodes:[{id,title,state,revision}]}]}]}` grouped by theme then type.
- `inbox({limit?=100})`: only pending review states (memory candidate; experience candidate/verified; skill draft; rule draft) with action hints and a text/description excerpt (up to 240 characters plus an ellipsis); `{total,items:[{id,typeId,state,revision,title,theme,excerpt,updatedAt,actions}],experience:{total,items:[{id,state,revision,title,theme,updatedAt,evidenceCount,feedbackCount,lastOutcome}],sources:[{id,kind,uri,title,createdAt}]}}`. The additive `experience` directory covers every `experience.lesson@1` state so active lessons can receive evidence/outcome forms; counts are read-only projections of governance evidence/feedback and sources come from governance. `limit` bounds both pending items and directory items, not the small source option list or totals. Not an authority; actions are hints.
- `skillManager({limit?=200})`: all skill.entry DTOs `{id,name,description,state,revision,tags,revHash,files,updatedAt,actions}`; no body.
- `runtimeTrace({limit?=50})`: latest governance runs (all kinds) and latest GAM outbox rows, newest first, bounded by limit 1..200; includes outbox payload.
- `controls()`: all current feature-switch descriptors (`id,title,owner,default,enabled,override,dependsOn`), enabled/disabled counts.
- limits: inbox 1..500, skillManager 1..500, runtimeTrace 1..200. Unknown options → `VIEW_INVALID`. DTOs are constructed copies; callers mutating them cannot affect GAM. No state-changing methods in this package.

The view API is intentionally domain-aware but storage-agnostic: no sqliteStore injection. No write, no migration. Pure UI rendering lives in `engram-ui-shell`; the host-facing client surface lives in `engram-client-adapter` and `dsh-engram`.