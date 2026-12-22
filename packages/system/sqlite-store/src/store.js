// plan: SQLite only as the structured primary store: WAL, explicit migrations, sync transactions,
// consistency backup and a kernel plugin service. No GAM/domain schema is created here.
import { DatabaseSync, backup } from 'node:sqlite';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class StorageError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'StorageError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const MIGRATIONS_TABLE = [
  'CREATE TABLE IF NOT EXISTS schema_migrations (',
  '  version INTEGER PRIMARY KEY,',
  '  name TEXT NOT NULL,',
  '  checksum TEXT NOT NULL,',
  '  applied_at TEXT NOT NULL',
  ')',
].join('\n');

const DB_FILE_PATTERN = /^[A-Za-z0-9._-]+\.db$/;
const SQLITE_TRANSACTION = 22;
const SQLITE_SAVEPOINT = 32;

function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
    && typeof value.then === 'function';
}

function migrationChecksum(sql) {
  return createHash('sha256').update(sql, 'utf8').digest('hex');
}

export class SqliteStore {
  #db = null;
  #location;
  #closed = true;
  #transactionDepth = 0;
  #savepointId = 0;
  #backupInFlight = false;
  #allowTransactionControl = false;

  constructor(options) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new StorageError('STORAGE_INVALID_OPTIONS', 'SqliteStore options must be an object');
    }
    const { dataRoot, filename = 'engram.db' } = options;
    if (typeof dataRoot !== 'string' || dataRoot.trim().length === 0) {
      throw new StorageError('STORAGE_INVALID_OPTIONS', 'dataRoot must be a non-empty string');
    }
    if (typeof filename !== 'string' || path.basename(filename) !== filename || !DB_FILE_PATTERN.test(filename)) {
      throw new StorageError('STORAGE_INVALID_OPTIONS', 'filename must be a plain *.db file name');
    }
    const root = path.resolve(dataRoot);
    const location = path.join(root, filename);
    let db;
    try {
      fs.mkdirSync(root, { recursive: true });
      db = new DatabaseSync(location, { timeout: 5000 });
      db.exec('PRAGMA busy_timeout = 5000;');
      const mode = db.prepare('PRAGMA journal_mode = WAL').get()?.journal_mode;
      if (String(mode).toLowerCase() !== 'wal') {
        throw new StorageError('STORAGE_WAL_REQUIRED', `SQLite refused WAL mode (got ${String(mode)})`);
      }
      db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;');
      const foreignKeys = Number(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys);
      if (foreignKeys !== 1) throw new StorageError('STORAGE_FOREIGN_KEYS_REQUIRED', 'SQLite foreign keys are not enabled');
      db.exec(MIGRATIONS_TABLE);
      // Only the transaction() helper may issue BEGIN/COMMIT/ROLLBACK/SAVEPOINT.
      // SQL from callers or migration files cannot escape the ambient transaction.
      db.setAuthorizer((action) => (
        !this.#allowTransactionControl && (action === SQLITE_TRANSACTION || action === SQLITE_SAVEPOINT) ? 1 : 0
      ));
    } catch (error) {
      try { db?.close(); } catch { /* best effort close on failed open */ }
      throw error;
    }
    this.#db = db;
    this.#location = location;
    this.#closed = false;
  }

  get location() { return this.#location; }
  get isOpen() { return !this.#closed; }

  #assertOpen() {
    if (this.#closed || this.#db === null) throw new StorageError('STORE_CLOSED', 'SQLite store is closed');
  }

  exec(sql) {
    this.#assertOpen();
    return this.#db.exec(sql);
  }

  prepare(sql) {
    this.#assertOpen();
    return this.#db.prepare(sql);
  }

  run(sql, ...params) {
    this.#assertOpen();
    return { ...this.#db.prepare(sql).run(...params) };
  }

  get(sql, ...params) {
    this.#assertOpen();
    const row = this.#db.prepare(sql).get(...params);
    return row === undefined ? undefined : { ...row };
  }

  all(sql, ...params) {
    this.#assertOpen();
    return this.#db.prepare(sql).all(...params).map((row) => ({ ...row }));
  }

  #execTransactionControl(sql) {
    const previous = this.#allowTransactionControl;
    this.#allowTransactionControl = true;
    try {
      return this.#db.exec(sql);
    } finally {
      this.#allowTransactionControl = previous;
    }
  }

  transaction(fn) {
    this.#assertOpen();
    if (typeof fn !== 'function') throw new StorageError('TRANSACTION_INVALID', 'transaction callback must be a function');
    const outer = this.#transactionDepth === 0;
    const savepoint = `engram_sp_${++this.#savepointId}`;
    this.#execTransactionControl(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
    this.#transactionDepth += 1;
    try {
      const result = fn(this);
      if (isThenable(result)) {
        Promise.resolve(result).catch(() => {});
        throw new StorageError('TRANSACTION_ASYNC_CALLBACK', 'transaction callback must be synchronous');
      }
      this.#execTransactionControl(outer ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      try {
        if (outer) this.#execTransactionControl('ROLLBACK');
        else {
          this.#execTransactionControl(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          this.#execTransactionControl(`RELEASE SAVEPOINT ${savepoint}`);
        }
      } catch (rollbackError) {
        try {
          if (error && typeof error === 'object' && Object.isExtensible(error)) error.rollbackError = rollbackError;
        } catch { /* do not replace the original error with a diagnostic-field failure */ }
      }
      throw error;
    } finally {
      this.#transactionDepth -= 1;
    }
  }

  migrate(migrations) {
    this.#assertOpen();
    if (!Array.isArray(migrations)) throw new StorageError('MIGRATION_INVALID', 'migrations must be an array');
    const normalized = [];
    for (let index = 0; index < migrations.length; index += 1) {
      if (!(index in migrations)) throw new StorageError('MIGRATION_INVALID', 'migrations must not contain holes');
      const migration = migrations[index];
      if (!migration || typeof migration !== 'object' || Array.isArray(migration)) {
        throw new StorageError('MIGRATION_INVALID', 'migration must be an object');
      }
      const { version, name, sql } = migration;
      if (!Number.isSafeInteger(version) || version < 1) {
        throw new StorageError('MIGRATION_INVALID', 'migration version must be a positive safe integer');
      }
      if (typeof name !== 'string' || name.trim().length === 0) {
        throw new StorageError('MIGRATION_INVALID', 'migration name must be a non-empty string');
      }
      if (typeof sql !== 'string' || sql.trim().length === 0) {
        throw new StorageError('MIGRATION_INVALID', 'migration sql must be a non-empty string');
      }
      normalized.push({ version, name, sql, checksum: migrationChecksum(sql) });
    }
    normalized.sort((a, b) => a.version - b.version);
    for (let i = 1; i < normalized.length; i += 1) {
      if (normalized[i].version === normalized[i - 1].version) {
        throw new StorageError('MIGRATION_INVALID', `duplicate migration version: ${normalized[i].version}`);
      }
    }
    return this.transaction(() => {
      const applied = [];
      const skipped = [];
      for (const migration of normalized) {
        const existing = this.#db.prepare(
          'SELECT version, name, checksum FROM schema_migrations WHERE version = ?',
        ).get(migration.version);
        if (existing) {
          if (existing.name !== migration.name || existing.checksum !== migration.checksum) {
            throw new StorageError('MIGRATION_CHECKSUM_MISMATCH',
              `migration ${migration.version} does not match the applied migration`, { version: migration.version });
          }
          skipped.push(migration.version);
          continue;
        }
        this.#db.exec(migration.sql);
        this.#db.prepare(
          'INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)',
        ).run(migration.version, migration.name, migration.checksum, new Date().toISOString());
        applied.push(migration.version);
      }
      return { applied, skipped };
    });
  }

  async backupTo(destination) {
    this.#assertOpen();
    if (this.#transactionDepth > 0) throw new StorageError('STORE_BUSY', 'cannot back up inside a transaction');
    if (this.#backupInFlight) throw new StorageError('STORE_BUSY', 'a backup is already in progress');
    if (typeof destination !== 'string' || destination.trim().length === 0) {
      throw new StorageError('BACKUP_INVALID_DESTINATION', 'backup destination must be a non-empty path');
    }
    const dest = path.resolve(destination);
    if (dest === this.#location) throw new StorageError('BACKUP_INVALID_DESTINATION', 'backup destination is the live database');
    if (fs.existsSync(dest)) throw new StorageError('BACKUP_TARGET_EXISTS', `backup target already exists: ${dest}`);
    const parent = path.dirname(dest);
    const temp = path.join(parent, `.engram-backup-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
    this.#backupInFlight = true;
    try {
      fs.mkdirSync(parent, { recursive: true });
      await backup(this.#db, temp);
      let check;
      try {
        check = new DatabaseSync(temp);
        const integrity = check.prepare('PRAGMA integrity_check').get()?.integrity_check;
        if (integrity !== 'ok') throw new StorageError('BACKUP_INVALID', `backup integrity check failed: ${String(integrity)}`);
      } finally {
        try { check?.close(); } catch { /* ignore check close failure */ }
      }
      fs.renameSync(temp, dest);
      return dest;
    } catch (error) {
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.rmSync(temp + suffix, { force: true }); } catch { /* best effort */ }
      }
      throw error;
    } finally {
      this.#backupInFlight = false;
    }
  }

  close() {
    if (this.#closed) return false;
    if (this.#transactionDepth > 0) throw new StorageError('STORE_BUSY', 'cannot close a store with an active transaction');
    if (this.#backupInFlight) throw new StorageError('STORE_BUSY', 'cannot close a store while a backup is in progress');
    this.#db.close();
    this.#closed = true;
    this.#db = null;
    return true;
  }
}
