# engram-contracts

Machine-readable storage contracts for Engram v5. This package is pure data and validation: no SQLite, filesystem writes, DSH imports, or domain pack knowledge.

## Exports

- `BLOB_REF_SCHEMA`, `BLOB_REF_REQUIRED_FIELDS`, `validateBlobRef(value)`: the SHA-256 blob reference `{ algorithm: 'sha256', digest, size }`; lowercase 64-hex digest, non-negative safe integer size, no extra fields.
- `STORAGE_CONTRACT` (`engram.storage.sqlite` 1.0.0) and `STORAGE_PORT_METHODS`: methods a structured-store provider implements.
- `CONTENT_CONTRACT` (`engram.storage.content` 1.0.0) and `CONTENT_PORT_METHODS`: methods a content store provider implements.
- `K1_CONTRACTS`: the two descriptors, ready to pass to `kernel.contracts.define(...)`.
- `resolveDataRoot({ dataRoot?, env?, homeDir? })`: explicit root, else `DSH_HOME/engram`, else `<home>/.dsh/engram` (without filesystem access); `ENGRAM_DIR_NAME`.
- `RULE_CONFIRMATION_KIND` (`'rule.activation-confirmation'`), `RULE_CONFIRMATION_VERSION` (`1`), `RULE_CONFIRMATION_ACTION` (`'rule.activate'`): identity of the governance-review confirmation envelope.
- `ruleConfirmationDigest({ typeId, schemaVersion, data })`: pure SHA-256 over the recursive key-sorted canonical JSON of the complete node payload (arrays keep order, no Unicode/trim normalization); 64 lowercase hex. It rejects non-plain/non-JSON/cyclic/missing input instead of hashing an empty string.
- `ruleActivationFingerprint({ nodeId, expectedRevision, confirmationDigest, reviewer, note, actor, reason })`: pure SHA-256 request fingerprint; missing/null optional strings normalize to null.
- `readRuleActivationConfirmation(note)`: strict reader for the JSON stored in `governance_reviews.note`; accepts only the exact nine-key envelope with kind/version/action, positive integer draftRevision, lowercase hex digests, non-empty policyVersion/confirmedVia, and string-or-null userNote. Returns a frozen copy or null. The digest is never a node.data field or a storage column.

## Boundaries

This package defines only the storage-adjacent surface: the blob reference, storage port contracts and data-root resolution. GAM node/edge envelopes, View/Command API DTOs, Agent Tool contracts, lifecycle states and domain schemas belong to their consuming packages and are not defined here.

## M7.2a3 rule recall witness contract

- `RULE_RECALL_POLICY_VERSION='rule-semantic-recall-v1'`, `RULE_RECALL_MESSAGE_VERSION=1`, `RULE_RECALL_WITNESS_KIND='engram-rule-recall'` and `RULE_RECALL_SOURCE_KIND='engram-rule-recall'` identify the additive rule-recall witness. They are pure constants; this package does no I/O.
- `renderRuleRecallBlock({ruleId,revision,contentDigest,title,text,position,recallTier?})` emits one deterministic T3 text block. Its header is `[engram-rule-recall:v1] ruleId=<id> revision=<n> position=<firstPosition> digest=<64hex> titleLength=<n> textLength=<n>` (plus optional `recallTier=<derived tier>`) followed by the raw title, raw complete rule text and `[end-engram-rule-recall:v1]`. Length framing is what keeps marker-like or quote-like hostile title/text byte-for-byte complete. It emits no ref/token and does not add `sessionId`; extra top-level input fields (including a cross-session id) are ignored and inputs are not mutated.
- `readRuleRecallWitness(messageOrContent)` is strict: a string must begin with the exact generated header and reconstruct canonically from its lengths. A message object must carry `source.kind='engram-rule-recall'`; its single text block (or string content) is length-verified and, when present, `source.ruleWitness` must agree with the content on kind/version/ruleId/revision/contentDigest/position. A plain user message, a different source kind, missing/extra/tampered header fields, an invalid position/tier, non-lowercase or non-64-hex digest, non-positive or non-canonical revision is rejected (null). `isRuleRecallWitnessFor(witness,{ruleId,revision,contentDigest})` checks only the three identity fields. The functions never search arbitrary prose for words such as "must".
- A strict witness proves only the exact generated block identity; it is not proof the model obeyed or adopted the rule. Host/delivery and visibility claims must still use the structured message surface and the in-memory rule-injection ledger.

## M7.2b1 skill admission contract (minor addition)

- `SKILL_PACK_CONTRACT` is `{ id: 'engram.skill', version: '1.2.0' }` (minor addition from 1.1.0). `SKILL_PACK_METHODS` keeps all 13 existing names and appends `admitCandidate` as the 14th public method. No other contract/method table changed; no CommandApi action or view is added.

## M7.2b2 skill pack contract (minor addition)

- `SKILL_PACK_CONTRACT` is `{ id: 'engram.skill', version: '1.3.0' }` (additive minor from 1.2.0). `SKILL_PACK_METHODS` keeps all 14 existing names and appends `reviseTags` as the 15th public method. `COMMAND_API_METHODS` stays 2; no other contract, version or method table changed.
- `SkillPack.admitCandidate(candidateInput, context)` is the sleep-only admission entry. `candidateInput` adds `evidenceSourceIds` to the original content fields; `context` carries the trusted actor/reason. It returns a structured decision and may create only a `draft` plus governance evidence, never an `active` skill.

## M7.2c1 experience usage telemetry contract (additive, pure)
- `EXPERIENCE_TELEMETRY_SCHEMA_VERSION = 1`, `EXPERIENCE_TELEMETRY_POLICY_VERSION = 'experience-telemetry-v1'`, `EXPERIENCE_TELEMETRY_EVENTS` has exactly seven frozen events: `recalled`, `opened`, `read`, `used`, `outcome_observed`, `session_ended`, plus the internal-only derived `weakened_signal` (`EXPERIENCE_TELEMETRY_DERIVED_EVENTS`). Stages are `active` or `trial` (`EXPERIENCE_TELEMETRY_STAGES`).
- Event fields are closed (`EXPERIENCE_TELEMETRY_FIELDS`): `schemaVersion, lessonId, sessionId, epoch, stage, event, occurredAt, sourceKind, sourceRefHash, evidenceHash, meta`. Hashes must be lowercase 64-hex sha256 digests; raw refs/tokens are never fields.
- `meta` is closed to lengths, hashes and short enum/reason tokens (`EXPERIENCE_TELEMETRY_META_FIELDS`: `tier, count, length, bytes, hash, enum, reason`). Prompt, answer, body text, tokens and confidence are rejected by `validateExperienceTelemetryEvent(event)` (returns an issues array; empty means valid).
- `experienceTelemetryDedupeKey(event)` is the stable unique key `(lessonId, sessionId, epoch, stage, event)` serialized as a JSON array. These exports are additive; all existing contracts and method tables are unchanged.

## M8-P3 type visual truth table (additive, pure)

- `type-visual.js` is the single source of truth for knowledge-type shapes, levels, flat fallback and 24x24 line icons: `GEOMETRIES` (icosahedron 12v/30e/20f, dodecahedron 20v/30e/12f, octahedron 6v/12e/8f, cube 8v/12e/6f, tetrahedron 4v/6e/4f, sphere container), `TYPE_VISUAL` (root + four levels + theme), `TYPE_LEVELS`, `ICONS`, `resolveTypeVisual` (unknown typeId -> frozen `FLAT_TYPE_VISUAL` with geometry `flat` and icon `dot`), `TYPE_VISUAL_DATA`, `createTypeVisualRegistry`, `registerLevel` and `registerType`. The module has zero imports and is browser-safe.
- Truth table: memory `dodecahedron`, experience `octahedron`, skill `cube`, rule `tetrahedron`, root `icosahedron`, theme `sphere`. Registry instances can add levels and types; a new type must reference an existing `levelId` (inheriting shape/faces and adding only an icon/label), while duplicates, unknown geometry/icons/levels or attempts to override geometry are rejected with code `TYPE_VISUAL_INVALID`. Level metadata supplies the inherited shape/faces; registered type metadata (icon, labelKey, flatFallback) is preserved and takes precedence when `resolve()` is called. The JSON data block is mirrored into `dsh-engram/client.js` and `engram-ui-shell/src/star-map.js` by `scripts/sync-type-visual.mjs` (`--check` verifies no drift).
