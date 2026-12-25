# engram-skill-pack · K4c

Default self-managed Skill domain pack for Engram v5. It registers `skill.entry@1`, stores immutable skill revisions on disk, and gates the skill draft → active → deprecated → retired lifecycle.

## Content layout

Content is written outside GAM at `<dataRoot>/content/skills/<skillId>/<revHash>/SKILL.md` plus `scripts/...`. `skillId` is the skill node UUID. `revHash` is the SHA-256 of the sorted file manifest ({path, sha256, size}); SKILL.md is generated from metadata + body with YAML frontmatter for name, description, whenToUse, tags, disable-model-invocation and user-invocable. The body and scripts never enter GAM node data; node data holds only metadata, revHash and the file manifest.

## Service and API

Plugin: `skillPackPlugin` → service `skillPack`; injects `writeGate`, `schemaRegistry`, `featureSwitches`, `gamGraph`, `governance`, `sqliteStore`, `contentFs`.

- `draft({name,description,whenToUse?,tags?,disableModelInvocation?,userInvocable?,body,scripts?,actor?,reason?})`: new draft; scripts are `[{path:'scripts/...', content:string}]` with safe relative paths; duplicate paths (including case-only duplicates) are rejected.
- `revise({nodeId,expectedRevision, ...same content fields, actor?, reason?})`: writes a new revision (new content directory; old revision and old files remain). `scripts === undefined` preserves the current revision's non-SKILL.md files byte-for-byte; `scripts: []` explicitly clears them; an explicit complete `scripts` array replaces the set. A draft stays draft; editing active/deprecated moves the new revision to draft (node.revise then transition, revision +2) so activation must be approved again. Retired skills must be restored first.
- `importDraft({filename,contentBase64}, context?)`: strict SKILL.md import that creates an ordinary draft. Validates a safe `.md` basename, canonical Base64, raw bytes ≤40 KiB, strict UTF-8 text and the shared frontmatter subset; returns `{node,warnings}` with typed `details.diagnostics`. Normalizes via the same renderer, records actor `skill-import` and reason `import:sha256:<sourceHash>:filename=<safeBasename>`, rejects duplicate normalized revHash with `SKILL_IMPORT_DUPLICATE` + `existing`, and warns on ignored fields or same-name conflicts without overwriting. Requires `skill.import` before parsing/writing.
- `activate({nodeId,expectedRevision,reviewer,note?,actor?,reason?})`: only draft → active. Requires non-empty reviewer and records `governance.recordReview({decision:'approve'})` in the same transaction; all manifest files are hash-verified before activation. Never auto-activates.
- `deprecate({nodeId,expectedRevision,actor?,reason?})`: active → deprecated.
- `retire(...)`: draft/active/deprecated → retired; content stays in place for the recycle bin.
- `restore(...)`: retired → draft.
- `get(nodeId)`; `list({state?,tag?,limit?})` (only skill.entry@1); `listFiles(nodeId)`; `history(nodeId)` (revision, state, revHash, actor, reason, createdAt); `read({nodeId,path?})` defaults to SKILL.md, only accepts paths in the manifest, re-hashes bytes and returns `{path,content,sha256,size,revHash}`. `readText({nodeId,path,maxBytes?})` is the read-only viewer: exact manifest path, bounded read (≤256 KiB), symlink/path-escape checks, SHA-256/size verification, strict UTF-8 and text checks; returns `{path,content,sha256,size,revHash,encoding:'utf-8',role}` with role document/script/reference/other, or stable `SKILL_FILE_TOO_LARGE` / `SKILL_FILE_NOT_TEXT` / `SKILL_CONTENT_CORRUPT` metadata-only errors.

All write methods snapshot their input object once at entry. `expectedRevision` is enforced by writeGate; stale → `WRITE_REVISION_CONFLICT`. Unknown fields on write methods are rejected.

## Deterministic static gate (S4-1)

`assessGate({nodeId})` is a read-only, non-enumerable own method on each `SkillPack` instance (`non-writable`, `non-configurable`). It is the frozen-period gate port, not an addition to the 13-method `engram.skill` contract table or the package export surface. It never activates a skill: `activate` keeps its explicit reviewer path and lifecycle transitions are unchanged. The gate does not consult feature switches, so reads work with switches off.

Policy version `skill-gate-v1` returns a deep-frozen verdict `{decision:'active'|'dormant', reasons:[...], policyVersion:'skill-gate-v1', checks:{structure,resources,security,execution:'not-run'}}`. `decision:'active'` only means the draft passed this static eligibility check; `'dormant'` means fail-closed (including malformed input or an unavailable dependency). `checks` values are `pass`, `fail` or `not-run`; `execution` is always `not-run`. `reasons` are stable dot-separated codes and never contain raw text, secrets or exception messages.

1. **structure**: node exists, is `skill.entry@1`, is in `draft`, passes schema validation; the manifest is 1..64 entries with safe, case-insensitively unique paths in canonical sorted order, includes root `SKILL.md`, and its `revHash` matches. `SKILL.md` uses the shared strict frontmatter parser; unknown fields/`metadata`, mismatched frontmatter metadata, empty bodies and invalid fields are dormant.
2. **resources**: each manifest path is read only through `SkillContentStore.readFileBounded` (never an arbitrary path), within 256 KiB per file, with symlink/junction/realpath-version checks, exact size and SHA-256 verification, strict UTF-8 text decoding, and rejection of NUL/C0/C1 control characters and known binary extensions. Missing, corrupted, oversized or non-text files are dormant. Content trees for IDs the store cannot address (for example `auto:` candidate IDs containing `:`) fail closed.
3. **security**: bounded static deny-list scan of decoded text (NFKC-normalized): destructive filesystem commands, download-and-execute pipes, encoded/dynamic execution, privilege escalation, persistence, credential access/exfiltration, reverse shells, path traversal, out-of-bounds writes, hidden bidi/zero-width formatting, and prompt-injection/system-or-developer instruction markers. Any hit is dormant with a stable `security.*` reason. This is a conservative precondition, not a complete malware detector; a passed verdict does not replace independent review.

The gate is strictly read-only: it never imports, evaluates, executes or installs skill scripts, never calls hooks, and never writes files, database rows or graph state. A script being present or readable is not evidence that it ran. Policy gaps and calibration belong to later frozen-period work; this slice only exposes the gate port.

## Type `skill.entry@1`

Fields: name (1..80), description (1..500), whenToUse (1..1000 optional), tags (≤16 ×1..40 optional), disableModelInvocation? boolean, userInvocable? boolean, revHash (64 lowercase hex), files (1..64 × {path, sha256, size}); additionalProperties false. Initial state draft.

## States and transitions

`draft` → active | retired. `active` → draft (edit) | deprecated | retired. `deprecated` → draft (edit) | retired. `retired` → draft (restore). Retired is the recycle bin; it is not content deletion.

## Feature switches (all default true)

`skill.pack` master, `skill.draft` (draft/revise; depends on skill.pack), `skill.activate` (depends on skill.pack), `skill.lifecycle` (deprecate/retire/restore; depends on skill.pack), `skill.external` (depends on skill.pack), `skill.external.overlay` (depends on skill.external), `skill.external.fork` (depends on skill.external and skill.draft), `skill.import` (importDraft; depends on skill.draft). Writes check the switch before mutation → `SKILL_FEATURE_DISABLED`; reads are not blocked.

## Errors

`SKILL_FEATURE_DISABLED`, `SKILL_INVALID`, `SKILL_NODE_NOT_FOUND`, `SKILL_WRONG_TYPE`, `SKILL_STATE_INVALID`, `SKILL_REVIEW_REQUIRED`, `SKILL_CONTENT_CORRUPT`, `SKILL_FILE_NOT_FOUND`, `SKILL_FILE_NOT_TEXT`, `SKILL_FILE_TOO_LARGE`, `SKILL_IMPORT_INVALID`, `SKILL_IMPORT_DUPLICATE`, `SKILL_IMPORT_TOO_LARGE`, `SKILL_SCHEMA_CONFLICT`. Write-gate/schema/governance errors pass through. Missing/corrupt content is detected by read and activate. A failed draft/revise gate call removes only the newly written revision directory (an existing revision dir is reused, never removed).

## Boundary

Direct `writeGate`, `governance` and filesystem calls are trusted lower-level APIs and bypass pack switches, review checks and revision bookkeeping; product code must use `skillPack`. This K4c slice covers self-managed skills and adds only a read-only external scan utility (`scanExternalSkills`, directory/flat roots, strict frontmatter diagnostics, no writes). It does not implement persistent external status/overlay (indexed/shadowed/disabled/missing/invalid/changed), invocation, retrieval/disclosure, or UI. Tags/name are not unique slugs; use the node UUID as skillId. The writeGate `node.create` now supports optional `id` so the content directory and node can share a pre-allocated UUID. Depends on local workspace packages only; test with `node --test "test/*.test.js"`.

External scanner slice (round 43-44): `scanExternalSkills` reads explicit roots without symlink following. `classifyExternalSkills` is a pure view overlay that can mark `disabled` by overlay, `changed` via previous digest, preserve invalid entries, and report `missingIds`; it does not persist overlay state or index changed files yet.

Nested suites (round 45): `scanExternalSkills({ roots, maxDepth=4 })` recursively discovers nested `<dir>/SKILL.md` (kind directory) and non-`SKILL.md` flat `.md` sources with a deterministic path-order and symlink skip; a directory `SKILL.md` is not double-counted as a flat file. Still read-only/transient.

Round 72 external conflict policy: when multiple enabled valid entries share the same display name (trimmed, lower-cased), the entry from the earlier root (smaller rootIndex, then id) stays active and later ones become `shadowed` with `shadowedBy` winner id and `effective:false`. No file writes beyond the Host digest baseline; shadowed is a transient classification.
