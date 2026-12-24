# engram-disclosure-gate · K5b

Shared T0–T3 disclosure gate for memory, experience and skills. It turns index candidates into short-lived reference tokens; it never lets automatic retrieval carry titles, summaries or bodies.

## Service

Plugin: `disclosureGatePlugin` → service `disclosureGate`; injects `featureSwitches, gamGraph, indexEngine, governance, contentFs`; registers `retrieval.disclosure` (default true). All public methods check that switch; off makes explicit calls throw `DISCLOSURE_FEATURE_DISABLED` (no injection). `status()` still reports settings and enabled state.

Contracts: 6 methods `status, propose, open, find, read, feedback`. Defaults: TTL 5 min, T1 max 3 refs, T1 max 600 characters, T3 max 4000 Unicode code points. Constructor/plugin config can override `now, secret, ttlMs, t1MaxRefs, t1MaxChars, t3MaxChars`.

## Tier 0 / Tier 1 — automatic

- `propose(input)`: `input` is a query string or `{query, ...indexSearchOptions}`. It calls `indexEngine.search` with active state default.
  - no candidates → `{tier:0,injected:false,status:'empty',messages:[],refs:[]}` (zero injection; no system prompt, names, count, summary).
  - embedding/index search paused → `{tier:0,injected:false,status:'paused',code,reason,messages:[],refs:[]}` — no lexical fallback.
  - hits → `{tier:1,injected:true,messages:[{role:'user',channel:'source',content}],refs:[token...]}`.
- T1 content is one plain source message: a fixed sentence plus only short-lived HMAC reference tokens. It contains no title, slug, name, theme, summary, score, type, node id or body. It is not a system message. Budgets `t1MaxRefs` and `t1MaxChars` are hard; an oversized token is skipped rather than stopping the scan, and if not even one token fits, result is T0 with no messages.

## Tier 2 — explicit open/find metadata only

- `open(input)` accepts a token string or `{ref}`. It re-validates HMAC, expiry, current node state and its pack master switch. Returns `{tier:2,ref,kind,expiresAt,metadata}`.
- memory: `{kind:'memory',theme,count,title,summary}` where count is active memory nodes with that theme; `title` is the text collapsed to one line and truncated to at most 80 Unicode code points (with `…` when truncated), and `summary` is the same one-line derivation truncated to at most 200 code points. `title`/`summary` are truncated excerpts of `text`; for short text they can equal the full stored text, so they are not a guarantee that the body is absent. They are T2 metadata only; T3 read is the path that returns the complete stored text, subject to the unchanged `t3MaxChars` budget, and T1 bytes/budgets are unchanged.
  - experience: `{kind:'experience',conditions:[...],tags:[...]}`.
  - skill: `{kind:'skill',name,description,sections:[{id,title,required}],resources:[{path}]}` from SKILL.md headings and manifest paths; no body.
- `find(input)` accepts an intent string or `{intent,...indexSearchOptions}`. It explicitly searches and returns `{tier:2,status:'ok',results:[{ref,expiresAt,kind,metadata}]}` for current active docs; paused returns `{status:'paused',reason,results:[]}`; no implicit T1.
- Memory T2 `title`/`summary` are bounded one-line extracts of `text` (they can equal the whole text for short memories); other metadata never includes experience or skill body text. Section headings are H2 headings after frontmatter; headings inside fenced ```/~~~ code blocks are not headings. A heading containing `<!-- engram:optional -->` is optional; every other section (including intuitive intro) is required by default. No title-keyword guessing.

## Tier 3 — explicit content only

`read(input)` requires exactly one of `full:true`, `sections:[ids]`, or `file:'scripts/...'` with a valid ref.

- memory/experience: implicit section id `body`; `full:true` or `sections:['body']` returns `{tier:3,ref,kind,content,sections:['body'],truncated:false}`. A non-empty `title` may also be returned at T3.
- skill: `full:true` returns body (frontmatter stripped); `sections` returns requested sections plus all required sections automatically (hard constraints cannot be omitted), ordered as in the document. Unknown section → `DISCLOSURE_SECTION_UNKNOWN`. Missing body sections never silently omit required ones. `file` returns only a manifest-listed file and verifies its sha256/size.
- Budget `t3MaxChars` counts codepoints of returned content. Over budget throws `DISCLOSURE_BUDGET_EXCEEDED` for the whole request and returns no content. No silent truncation. `t3MaxChars` is not a demand to fill.
- Every manifest file is re-read and compared at every T2/T3 access (including `file` reads): missing or changed → `DISCLOSURE_CONTENT_CHANGED` (rebuild the index). Scripts/resources are listed at T2 but their content is only returned by explicit `read({file})`; never executed. `file` must be a safe relative manifest path.

## References

`v1.<base64url(payload)>.<hmac>` payload has node id and expiry. Secret is per gate instance (or injected for tests); no ref store or session catalog is kept. Expiry → `DISCLOSURE_REF_EXPIRED`; malformed/bad signature → `DISCLOSURE_REF_INVALID`; node not active or its `memory.pack`/`experience.pack`/`skill.pack` master off → `DISCLOSURE_REF_REVOKED`. Open/read recheck every time so disabling is immediate. A missing/garbled node also fails. Tokens are not reusable across instances with different secrets. Do not persist tokens.

`feedback({ref,outcome,note?,actor?})` re-validates the signed unexpired reference, current node state/type and pack switch, then calls `governance.recordFeedback`; it records usage feedback only (no automatic state transition). Retired/disabled references are rejected. Outcome validation comes from governance. `DISCLOSURE_INVALID` covers bad config/input/missing mode; `DISCLOSURE_FEATURE_DISABLED` is the switch gate. Invalid index options from `propose`/`find` surface as `IndexEngineError`; when the index/embedding is disabled they return paused shapes instead of injecting. Direct state/DB access is trusted lower-level and can bypass the gate.

## Boundary

No persistent session directory, no accumulated prompt list, no UI, no automatic prompt injection by itself (caller uses returned messages). Only local workspace deps. `node --test "test/*.test.js"`.
