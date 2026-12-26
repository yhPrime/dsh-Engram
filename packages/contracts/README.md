# engram-contracts

Machine-readable storage contracts for Engram v5. This package is pure data and validation: no SQLite, filesystem writes, DSH imports, or domain pack knowledge.

## Exports

- `BLOB_REF_SCHEMA`, `BLOB_REF_REQUIRED_FIELDS`, `validateBlobRef(value)`: the SHA-256 blob reference `{ algorithm: 'sha256', digest, size }`; lowercase 64-hex digest, non-negative safe integer size, no extra fields.
- `STORAGE_CONTRACT` (`engram.storage.sqlite` 1.0.0) and `STORAGE_PORT_METHODS`: methods a structured-store provider implements.
- `CONTENT_CONTRACT` (`engram.storage.content` 1.0.0) and `CONTENT_PORT_METHODS`: methods a content store provider implements.
- `K1_CONTRACTS`: the two descriptors, ready to pass to `kernel.contracts.define(...)`.
- `resolveDataRoot({ dataRoot?, env?, homeDir? })`: explicit root, else `DSH_HOME/engram`, else `<home>/.dsh/engram` (without filesystem access); `ENGRAM_DIR_NAME`.

## Boundaries

This package defines only the storage-adjacent surface: the blob reference, storage port contracts and data-root resolution. GAM node/edge envelopes, View/Command API DTOs, Agent Tool contracts, lifecycle states and domain schemas belong to their consuming packages and are not defined here.
