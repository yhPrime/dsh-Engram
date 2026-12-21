/**
 * Thin node:sqlite connection layer. node:sqlite is loaded lazily so an
 * unsupported runtime yields a typed STORE_UNSUPPORTED_RUNTIME error rather
 * than an import-time crash. No business logic lives here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { persistenceError, ERROR_CODES } from './errors.js'

const require = createRequire(import.meta.url)
let sqliteModule = null

export function loadNodeSqlite() {
  if (sqliteModule) return sqliteModule
  let loaded
  try { loaded = require('node:sqlite') } catch (error) {
    throw persistenceError(ERROR_CODES.UNSUPPORTED_RUNTIME, 'node:sqlite is not available in this Node runtime (need a runtime that ships SQLite; see support matrix)', { cause: error, details: { node: process.version } })
  }
  if (!loaded || typeof loaded.DatabaseSync !== 'function') {
    throw persistenceError(ERROR_CODES.UNSUPPORTED_RUNTIME, 'node:sqlite does not export DatabaseSync in this Node runtime', { details: { node: process.version } })
  }
  sqliteModule = loaded
  return sqliteModule
}

function one(db, sql) { return db.prepare(sql).get() }
function valueOf(row) { if (!row) return undefined; const keys = Object.keys(row); return keys.length ? row[keys[0]] : undefined }

export function probeRuntimeCapabilities() {
  try {
    const mod = loadNodeSqlite()
    return Object.freeze({ ok: true, node: process.version, nodeSqlite: true, sqliteVersion: process.versions.sqlite || null, hasBackup: typeof mod.backup === 'function' })
  } catch (error) {
    return Object.freeze({ ok: false, node: process.version, nodeSqlite: false, code: error && error.code ? error.code : ERROR_CODES.UNSUPPORTED_RUNTIME, message: error && error.message ? error.message : String(error) })
  }
}

export function openWriterConnection(dbPath) {
  if (typeof dbPath !== 'string' || dbPath.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'writer database path is required')
  const memory = dbPath === ':memory:'
  if (!memory) fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true })
  const { DatabaseSync } = loadNodeSqlite()
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    if (!memory) {
      const mode = one(db, 'PRAGMA journal_mode = WAL')
      if (String(valueOf(mode)).toLowerCase() !== 'wal') throw new Error('failed to enable WAL journal mode: got ' + String(valueOf(mode)))
    }
    db.exec('PRAGMA synchronous = FULL')
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('PRAGMA wal_autocheckpoint = 0')
    db.exec('PRAGMA locking_mode = NORMAL')
    return db
  } catch (error) {
    try { db.close() } catch { /* ignore */ }
    throw error
  }
}

export function configureReadConnection(db) {
  if (!db || typeof db.exec !== 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'database connection required')
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA query_only = ON')
  const row = one(db, 'PRAGMA query_only')
  if (Number(valueOf(row)) !== 1) throw persistenceError(ERROR_CODES.READ_ONLY, 'failed to enable query_only on reader connection')
  return db
}

export function openReadOnly(dbPath, options = {}) {
  if (typeof dbPath !== 'string' || dbPath.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'reader database path is required')
  const resolved = dbPath === ':memory:' ? dbPath : path.resolve(dbPath)
  if (resolved !== ':memory:' && !fs.existsSync(resolved)) throw persistenceError(ERROR_CODES.CORRUPT, 'database file does not exist: ' + resolved)
  const { DatabaseSync } = loadNodeSqlite()
  let db
  try { db = new DatabaseSync(resolved, { readOnly: true }) } catch (error) {
    throw readerOpenError(error)
  }
  try { configureReadConnection(db); return db } catch (error) {
    try { db.close() } catch { /* ignore */ }
    throw error && error.code === ERROR_CODES.READ_ONLY ? error : readerOpenError(error)
  }
}

// SQLITE_CORRUPT=11 and SQLITE_NOTADB=26 are corruption, not contention.
function readerOpenError(error) {
  const message = error && error.message ? error.message : String(error)
  const errcode = error && typeof error.errcode === 'number' ? error.errcode : null
  const corrupt = errcode === 11 || errcode === 26 || /not a database|malformed|corrupt/i.test(message)
  return persistenceError(corrupt ? ERROR_CODES.CORRUPT : ERROR_CODES.READER_BUSY, (corrupt ? 'cannot read database: ' : 'cannot open read-only database: ') + message, { cause: error, details: { errcode, reader: true } })
}

export function withImmediateTransaction(db, fn) {
  if (typeof fn !== 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'transaction callback must be a function')
  db.exec('BEGIN IMMEDIATE')
  let finished = false
  try {
    const result = fn(db)
    if (result && typeof result.then === 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'transaction callback must be synchronous')
    db.exec('COMMIT')
    finished = true
    return result
  } catch (error) {
    if (!finished) {
      try { db.exec('ROLLBACK') } catch (rollbackError) {
        if (!error || typeof error !== 'object') throw error
        try { error.rollbackError = rollbackError && rollbackError.message ? rollbackError.message : String(rollbackError) } catch { /* ignore */ }
      }
    }
    throw error
  }
}

export function readSchemaVersion(db) {
  const table = one(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
  if (!table) return 0
  const row = one(db, 'SELECT MAX(version) AS version FROM schema_migrations')
  const version = Number(row && row.version !== undefined ? row.version : 0)
  return Number.isFinite(version) ? version : 0
}
