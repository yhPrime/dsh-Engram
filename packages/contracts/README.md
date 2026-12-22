# engram-contracts · K1

The first machine-readable contracts consumed by the K1 storage foundation. This package is pure data and validation: no SQLite, filesystem writes, DSH imports, or domain pack knowledge.

## Exports

- `BLOB_REF_SCHEMA`, `BLOB_REF_REQUIRED_FIELDS`, `validateBlobRef(value)`: the SHA-256 blob reference `{ algorithm: 'sha256', digest, size }`; lowercase 64-hex digest, non-negative safe integer size, no extra fields.
- `STORAGE_CONTRACT` (`engram.storage.sqlite` 1.0.0) and `STORAGE_PORT_METHODS`: methods a structured-store provider implements in K1.
- `CONTENT_CONTRACT` (`engram.storage.content` 1.0.0) and `CONTENT_PORT_METHODS`: methods a content store provider implements in K1.
- `K1_CONTRACTS`: the two descriptors, ready to pass to `kernel.contracts.define(...)`.
- `resolveDataRoot({ dataRoot?, env?, homeDir? })`: explicit root, else `DSH_HOME/engram`, else `<home>/.dsh/engram` (without filesystem access); `ENGRAM_DIR_NAME`.

## Boundaries

Only the storage-adjacent K1 surface is frozen here. GAM node/edge envelopes, View/Command API DTOs, Agent Tool contracts, lifecycle states, and domain schemas are not defined by this package yet; they wait for the milestone that consumes them. This avoids fake contracts with no implementation.

## Tests

`node --test "test/*.test.js"` from this directory, or root `npm test`.
