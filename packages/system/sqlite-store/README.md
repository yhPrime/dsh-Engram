# engram-sqlite-store · K1

The K1 structured-store system plugin for Engram v5. It owns the `engram.db` connection and the mechanics every later repository will share: WAL, foreign keys, synchronous transactions, versioned migrations and online backups. It does not define GAM nodes, edges or domain schemas.

## Use

```js
import { createKernel } from 'engram-kernel'
import { sqliteStorePlugin } from 'engram-sqlite-store'

const kernel = createKernel()
const handle = kernel.plugin(sqliteStorePlugin, { dataRoot: 'C:/data/engram' })
await handle.whenReady()
const store = kernel.ctx.get('sqliteStore') // or inject ['sqliteStore'] in a plugin
store.exec('CREATE TABLE example(id INTEGER PRIMARY KEY)')
store.run('INSERT INTO example DEFAULT VALUES')
```

A plugin declares `inject: ['sqliteStore']` before reading `ctx.sqliteStore`. Disposing the handle or the kernel closes the connection through `ctx.effect`. The service is named `sqliteStore`.

## Store API

`new SqliteStore({ dataRoot, filename = 'engram.db' })`

- Creates `dataRoot` if needed and opens `<dataRoot>/<filename>` with Node 24's built-in `node:sqlite` (`DatabaseSync`). It is synchronous and local-process only.
- Sets WAL, `foreign_keys=ON`, `synchronous=FULL` and a 5000ms busy timeout. `filename` must be a plain `*.db` basename.
- `location`, `isOpen` are read-only getters. `close()` is idempotent and returns whether it actually closed; data methods after close throw `STORE_CLOSED`. Closing during an active transaction or backup throws `STORE_BUSY`.
- `exec(sql)`, `prepare(sql)`, `run/get/all(sql, ...params)`: thin wrappers over `DatabaseSync`/`StatementSync`; `get/all` return plain row copies, not the null-prototype objects from `node:sqlite`. Parameters are passed through positionally (or one object for named parameters). Raw SQL is trusted internal API; no input stripping is attempted.

### Transactions

`store.transaction(() => { ... })` runs a **synchronous** callback. The outer call uses `BEGIN IMMEDIATE`, nested calls use `SAVEPOINT`. Throwing rolls back that level; the callback's return value is returned unchanged after commit. Returning a Promise/thenable is rejected with `TRANSACTION_ASYNC_CALLBACK`, the thenable is observed to avoid unhandled rejections, and synchronous writes made before the first await are rolled back. Never use async code inside a transaction.

The store installs a SQLite authorizer so only the transaction helper can issue BEGIN/COMMIT/ROLLBACK/SAVEPOINT. Raw `exec/prepare/run` SQL is denied those statements; this protects the transaction contract, not the process from trusted code. Code after an `await` in a rejected async callback runs later outside the transaction; that continuation is the caller's bug and is not prevented.

### Migrations

`store.migrate([{ version, name, sql }, ...])`

- Versions are positive safe integers, unique within the call; migrations run in ascending version order in one `BEGIN IMMEDIATE` transaction.
The list must be dense (no holes); holes are `MIGRATION_INVALID`.
- `schema_migrations(version, name, checksum, applied_at)` is created with the database; checksum is SHA-256 of the exact SQL UTF-8 bytes.
- Already applied versions are skipped only if both name and checksum match. A changed migration throws `MIGRATION_CHECKSUM_MISMATCH`; a SQL failure rolls back the whole call. The return value is `{ applied: number[], skipped: number[] }`.
- Migration SQL runs under the same authorizer and cannot issue transaction control statements; such a statement fails the migration and rolls back the whole call, as does a later SQL error. Return value is `{ applied: number[], skipped: number[] }` on success.
- It is intentionally not a migration file loader; callers pass explicit SQL strings. No domain migrations are shipped in K1.

### Backup

`await store.backupTo(destination)` uses `node:sqlite.backup` to a temporary sibling, runs `PRAGMA integrity_check`, then renames it to the destination. Existing destinations, the live database path and empty paths are refused; parent directories are created. The temporary file is removed on failure. The source store remains open. Backing up inside a transaction or while another backup is in flight throws `STORE_BUSY`. Concurrency beyond this single-store guard is not managed by K1.

## Data root

`resolveDataRoot` is re-exported from `engram-contracts`: explicit `dataRoot`, else `$DSH_HOME/engram`, else `<home>/.dsh/engram`. All paths are resolved before use. Tests always pass a temporary explicit root; no test writes to the real default.

## Error codes

`StorageError` exposes `code`: `STORAGE_INVALID_OPTIONS`, `STORAGE_WAL_REQUIRED`, `STORAGE_FOREIGN_KEYS_REQUIRED`, `STORE_CLOSED`, `STORE_BUSY`, `TRANSACTION_INVALID`, `TRANSACTION_ASYNC_CALLBACK`, `MIGRATION_INVALID`, `MIGRATION_CHECKSUM_MISMATCH`, `BACKUP_INVALID_DESTINATION`, `BACKUP_TARGET_EXISTS`, `BACKUP_INVALID`. SQLite engine errors pass through with their own message/code.

## Out of scope for K1

No GAM tables, schema registry, write gate, domain packs, DSH adapter, or UI. The only storage layout this milestone guarantees is `<dataRoot>/engram.db` and the migration ledger.

## Tests

`node --test "test/*.test.js"` from this directory; root `npm test` also runs it. Depends only on `engram-contracts` inside this workspace; no external packages.
