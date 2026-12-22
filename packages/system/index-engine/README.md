# engram-index-engine · K5a

Rebuildable derived index for v5 retrieval. It stores SQLite FTS5 lexical tokens plus model-namespaced vectors in SQLite tables `engram_index_docs` and `engram_index_fts`; it never writes GAM and never stores its derived text in GAM node revisions. Rebuild from GAM when needed.

## Service

Plugin: `indexEnginePlugin` → service `indexEngine`; injects `sqliteStore`, `gamGraph`, `embeddingLocal`, `featureSwitches`, `contentFs`; registers `retrieval.index` (default true).

- `upsert(doc)`: doc fields `nodeId,typeId,schemaVersion,state,text,title?,theme?,tags?,scope?,environment?,validFrom?,validUntil?,updatedAt?`. Unknown fields rejected. Replaces the doc's FTS and vector row. `remove(nodeId)` → boolean; `clear()` → count.
- `rebuild()`: scans current GAM nodes of `memory.fact@1`, `experience.lesson@1`, `skill.entry@1`, reading skill body from `<dataRoot>/content/skills/<id>/<revHash>/SKILL.md`; clears and recreates the derived tables in one transaction. Returns `{indexed, vectors}`. Retired/draft/candidate docs may be in the index but automatic search defaults to state active.
- `searchLexical(query, options?)` → CandidateRef[] via FTS5 MATCH + BM25. `searchSemantic(query, options?)` → `{status:'ok'|'paused', candidates, modelId?, dimension?}` by cosine over the current model+dimension namespace.
- `search(query, options?)` → semantic-primary + lexical auxiliary reciprocal-rank fusion. If embedding is unavailable it returns `{status:'paused', code, reason, candidates:[]}` and does NOT fall back to lexical. Default state filter is `['active']`; pass `states` explicitly to search other states. `expand:true` adds one GAM edge layer via `expandNeighbors`.
- `expandNeighbors(candidates, options?)`: one layer over incoming and outgoing GAM edges; neighbours must pass the same filters; score is 0.5×parent, reason is `graph:<relation>`.
- `stats()` → `{total,byType,byState,vectorsReady,embedding}`.

CandidateRef is exactly `{nodeId, score, reason}` (frozen). Reasons include semantic/lexical/hybrid/graph:<relation>. No full nodes/details are returned by search. Filter options: `typeIds,states,scope,environment,tags,updatedAfter,asOf,limit,minScore,expand` as applicable. `tags` requires all tags; `asOf` checks validFrom/validUntil. Semantic default `minScore` is 0.12; threshold can be overridden 0..1. Vectors whose model_id/dimension do not match the current embedding are ignored; rebuild after changing providers. Vector columns are null when embedding is unavailable. FTS5 tokens come from embedding-local `lexicalTerms`. The switch is checked for every operation (`INDEX_FEATURE_DISABLED`); bad options throw `INDEX_INVALID`.

## Boundary

Only local workspace packages plus Node built-ins; no network/model downloads, no GAM writes, no disclosure/T0–T3, no automatic outbox consumer yet (explicit rebuild/upsert for now), no UI. The index is derived and disposable; backup policy excludes it. `node --test "test/*.test.js"`.
