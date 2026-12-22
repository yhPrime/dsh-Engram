# engram-content-fs · K1

The K1 immutable content-addressed blob store for Engram v5. It stores exact bytes under `raw/blobs/sha256/aa/bb/<digest>` and exposes a `contentFs` kernel service. It is not a general filesystem, index or skill manager.

## Use

```js
import { ContentFs } from 'engram-content-fs'
const content = new ContentFs({ dataRoot: 'C:/data/engram' })
const ref = content.putBlob('hello') // { algorithm: 'sha256', digest, size }
const bytes = content.readBlob(ref) // Buffer; re-hashes before returning
```

Plugin form: `kernel.plugin(contentFsPlugin, { dataRoot })` provides `ctx.contentFs` (`inject: ['contentFs']`). `contentFsPlugin.normalizeConfig` uses `resolveDataRoot` and creates no directories by itself.

## API

- `new ContentFs({ dataRoot })`: accepts a non-empty directory path; all blob paths live below `<dataRoot>/raw/blobs/sha256`. No directory is created until a write.
- `putBlob(string | Buffer | Uint8Array | ArrayBuffer)`: hashes bytes as SHA-256, writes a temporary sibling with mode 0600, fsyncs and renames it to the final path. If the digest already exists it verifies the stored bytes first (idempotent) and never overwrites corrupt bytes. Returns a frozen `{ algorithm: 'sha256', digest, size }` valid against `BLOB_REF_SCHEMA`. There is no update/delete API.
- `readBlob(refOrDigest)`: accepts a 64-lowercase-hex digest or a valid ref, re-hashes the file (and checks ref.size when supplied), and returns a Buffer. Missing → `BLOB_NOT_FOUND`; digest/size mismatch or corrupt bytes → `BLOB_CORRUPT`; malformed/blob-traversal input → `BLOB_REF_INVALID`.
- `statBlob(refOrDigest)`: metadata-only existence/size lookup; returns `undefined` if missing, or a frozen BlobRef. It checks a supplied ref's size but does not re-hash; use `readBlob` for verification.
- `blobPath(digest)`: validates the lowercase hex digest and returns the deterministic absolute path. Invalid digest → `BLOB_DIGEST_INVALID`.

## Error codes

`ContentFsError.code` values: `CONTENT_INVALID_OPTIONS`, `BLOB_INVALID_INPUT`, `BLOB_REF_INVALID`, `BLOB_DIGEST_INVALID`, `BLOB_NOT_FOUND`, `BLOB_CORRUPT`. These are thrown as `ContentFsError`; Node filesystem failures outside the mapped digest cases pass through.

## Deliberately not in K1

No `raw/events/...jsonl.zst` session segment writer yet: that needs the session source and DB registration path; the layout remains reserved in v5. No garbage collection, deduplication ledger, index, attachment metadata, skill content store, GAM or write gate.

## Boundary

Only Node built-ins plus `engram-contracts`; no DSH/sqlite/domain imports. The package ships its own MIT LICENSE and declares `license: MIT`.

## Tests

`node --test "test/*.test.js"` from this directory; root `npm test` also runs it.
