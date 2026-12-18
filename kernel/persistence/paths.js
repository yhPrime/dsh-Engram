/**
 * Data-root layout and the legacy/sqlite backend marker.
 * The marker is written only by migration/management callers; the write actor
 * never flips it. All paths resolve against an explicit data root.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { canonicalJson } from '../event/event-log.js'
import { persistenceError, ERROR_CODES } from './errors.js'

export const PRIMARY_DB_FILENAME = 'engram.sqlite3'
export const STORE_STATE_FILENAME = 'engram-store.json'

function requireDataDir(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') {
    throw persistenceError(ERROR_CODES.STATE_INVALID, 'dataDir must be a non-empty path')
  }
  return path.resolve(dataDir)
}
export function primaryDbPath(dataDir) { return path.join(requireDataDir(dataDir), PRIMARY_DB_FILENAME) }
export function storeStatePath(dataDir) { return path.join(requireDataDir(dataDir), STORE_STATE_FILENAME) }
export function backupRoot(dataDir) { return path.join(requireDataDir(dataDir), 'backups') }

function invalid(reason, details) {
  return persistenceError(ERROR_CODES.STATE_INVALID, 'invalid store state: ' + reason, details || { reason })
}
function isPlainObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }

export function validateStoreState(raw) {
  if (!isPlainObject(raw)) throw invalid('state must be an object')
  if (raw.v !== 1) throw invalid('unsupported state version')
  if (raw.backend !== 'legacy' && raw.backend !== 'sqlite') throw invalid('unknown backend')
  if (raw.db !== PRIMARY_DB_FILENAME) throw invalid('db must be ' + PRIMARY_DB_FILENAME)
  if (raw.previousBackend !== undefined && raw.previousBackend !== null && raw.previousBackend !== 'legacy' && raw.previousBackend !== 'sqlite') throw invalid('unknown previousBackend')
  if (raw.activatedAt !== undefined && raw.activatedAt !== null && (typeof raw.activatedAt !== 'string' || raw.activatedAt === '')) throw invalid('activatedAt must be a non-empty string')
  if (raw.legacy !== undefined && raw.legacy !== null && !isPlainObject(raw.legacy)) throw invalid('legacy must be an object')
  if (raw.backend === 'sqlite') {
    if (typeof raw.generation !== 'string' || raw.generation.length === 0) throw invalid('sqlite state requires a non-empty generation')
    if (!Number.isInteger(raw.schemaVersion) || raw.schemaVersion < 1) throw invalid('sqlite state requires a positive integer schemaVersion')
  }
  return raw
}

export function readStoreState(dataDir) {
  const file = storeStatePath(dataDir)
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (error) {
    if (error && error.code === 'ENOENT') return { v: 1, backend: 'legacy', db: PRIMARY_DB_FILENAME }
    throw error
  }
  let raw
  try { raw = JSON.parse(text) } catch (error) {
    throw invalid('not valid JSON', { reason: 'json', cause: error && error.message ? error.message : String(error) })
  }
  return validateStoreState(raw)
}

/**
 * Write-side backend gate. Only an explicit migration/activation that has
 * already installed SQLite and published backend=sqlite may open a writer.
 * This function is read-only: it never creates directories, a DB or a marker.
 */
export function assertSqliteWriteBackend(dataDir) {
  const dir = requireDataDir(dataDir)
  const state = readStoreState(dir)
  if (state.backend !== 'sqlite') {
    throw persistenceError(ERROR_CODES.BACKEND_NOT_READY, 'sqlite writer is not active for this data directory; run the explicit migration/activation first', { details: { backend: state.backend, dataDir: dir } })
  }
  if (!fs.existsSync(primaryDbPath(dir))) {
    throw persistenceError(ERROR_CODES.CORRUPT, 'sqlite backend marker is active but the primary database is missing; refusing to create an empty replacement', { details: { backend: 'sqlite', db: PRIMARY_DB_FILENAME } })
  }
  return state
}

/**
 * Validate, serialize canonically, write same-directory temp, fsync, atomic rename.
 * A crash before the rename leaves either the old marker or the new marker.
 * Returns the validated state that was written.
 */
export function writeStoreStateAtomic(dataDir, state) {
  const validated = validateStoreState(state)
  const dir = requireDataDir(dataDir)
  fs.mkdirSync(dir, { recursive: true })
  const target = path.join(dir, STORE_STATE_FILENAME)
  const temp = path.join(dir, '.engram-store.' + process.pid + '.' + crypto.randomBytes(8).toString('hex') + '.tmp')
  let fd = null
  let renamed = false
  try {
    fd = fs.openSync(temp, 'wx', 0o600)
    fs.writeFileSync(fd, canonicalJson(validated) + '\n', 'utf8')
    fs.fsyncSync(fd)
    fs.closeSync(fd); fd = null
    fs.renameSync(temp, target)
    renamed = true
    try { const dfd = fs.openSync(dir, 'r'); try { fs.fsyncSync(dfd) } finally { fs.closeSync(dfd) } } catch { /* directory flush not supported on every platform */ }
  } catch (error) {
    if (fd !== null) { try { fs.closeSync(fd) } catch { /* ignore */ } }
    if (!renamed) { try { fs.unlinkSync(temp) } catch { /* ignore */ } }
    throw error
  }
  return validated
}
