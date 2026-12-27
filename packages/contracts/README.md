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
