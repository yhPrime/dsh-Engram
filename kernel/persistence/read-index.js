/**
 * Read-only, marker-gated access to the SQLite persistence index. Every
 * connection is query_only, never migrates and never writes. withSnapshot
 * exposes a single WAL read snapshot of GAM and bounded index lookups.
 */
import path from 'node:path'
import { readStoreState, primaryDbPath } from './paths.js'
import { openReadOnly, readSchemaVersion } from './driver.js'
import { assertDatabaseSchema, schemaSummary } from './migrations.js'
import { createGamReadRepository } from './gam-repository.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { recoverInterruptedRestore } from './backup.js'

const MAX_PAGE = 1000

function boundedInt(value, fallback, min, max, name) {
  if (value === undefined || value === null) return fallback
  const number = Number(value)
  if (!Number.isFinite(number)) throw persistenceError(ERROR_CODES.BAD_REQUEST, (name || 'value') + ' must be a finite number')
  const integer = Math.trunc(number)
  if (integer < min) return min
  if (integer > max) return max
  return integer
}

function requireText(value, name) {
  if (typeof value !== 'string' || value === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, name + ' must be a non-empty string')
  return value
}

function plainRow(row) { return row === undefined || row === null ? null : { ...row } }
function plainRows(rows) { return rows.map((row) => ({ ...row })) }

export function normalizeAlias(value) {
  if (typeof value !== 'string') return null
  const normalized = value.normalize('NFKC').trim().replace(/\s+/gu, ' ').replace(/[A-Z]/g, (letter) => letter.toLowerCase())
  return normalized === '' ? null : normalized
}

function createSnapshotDomains(db) {
  const gam = createGamReadRepository(db)
  const all = (sql, ...params) => plainRows(db.prepare(sql).all(...params))

  const topics = {
    get(topicKey) {
      if (typeof topicKey !== 'string' || topicKey === '') return null
      return plainRow(db.prepare('SELECT * FROM topics WHERE topic_key = ?').get(topicKey))
    },
    findByTitle(title) {
      if (typeof title !== 'string' || title === '') return null
      return plainRow(db.prepare('SELECT * FROM topics WHERE title = ? ORDER BY updated_at DESC, topic_key ASC LIMIT 1').get(title))
    },
  }

  const aliases = {
    resolve(namespace, alias) {
      if (typeof namespace !== 'string' || namespace === '') return null
      const normalized = normalizeAlias(alias)
      if (normalized === null) return null
      return plainRow(db.prepare("SELECT * FROM aliases WHERE namespace = ? AND normalized_alias = ? AND status = 'active' ORDER BY updated_at DESC, canonical_id ASC LIMIT 1").get(namespace, normalized))
    },
  }

  const protections = {
    listActive(targetKind, options = {}) {
      requireText(targetKind, 'targetKind')
      const opts = options && typeof options === 'object' ? options : {}
      if (opts.targetId !== undefined && opts.targetId !== null) {
        return all('SELECT * FROM protections WHERE target_kind = ? AND target_id = ? AND active = 1 ORDER BY revision ASC', targetKind, String(opts.targetId))
      }
      return all('SELECT * FROM protections WHERE target_kind = ? AND active = 1 ORDER BY target_id ASC, revision ASC', targetKind)
    },
  }

  const experiences = {
    getMeta(id) {
      if (typeof id !== 'string' || id === '') return null
      return plainRow(db.prepare('SELECT * FROM experience_index WHERE id = ?').get(id))
    },
    listMeta(options = {}) {
      const opts = options && typeof options === 'object' ? options : {}
      const where = []
      const params = []
      if (opts.typeId !== undefined && opts.typeId !== null && opts.typeId !== '') { where.push('type_id = ?'); params.push(String(opts.typeId)) }
      if (opts.family !== undefined && opts.family !== null && opts.family !== '') { where.push('family = ?'); params.push(String(opts.family)) }
      if (opts.includeDeleted !== true) where.push('deleted_at IS NULL')
      const clause = where.length ? ' WHERE ' + where.join(' AND ') : ''
      const limit = boundedInt(opts.limit, 100, 1, MAX_PAGE, 'limit')
      const offset = boundedInt(opts.offset, 0, 0, Number.MAX_SAFE_INTEGER, 'offset')
      const total = Number(db.prepare('SELECT COUNT(*) AS n FROM experience_index' + clause).get(...params).n)
      // last_seen_at is declared NOT NULL: ordering by it directly is the same
      // order as the legacy NULLS-last expression and lets the composite
      // indexes serve both the filtered page and id tie-break without a sort.
      const items = all('SELECT * FROM experience_index' + clause + ' ORDER BY last_seen_at DESC, id ASC LIMIT ? OFFSET ?', ...params, limit, offset)
      return { total, items }
    },
  }

  const skills = {
    getMeta(skillDir) {
      if (typeof skillDir !== 'string' || skillDir === '') return null
      return plainRow(db.prepare('SELECT * FROM skill_index WHERE skill_dir = ?').get(skillDir))
    },
    findBySkillId(skillId) {
      if (typeof skillId !== 'string' || skillId === '') return null
      return plainRow(db.prepare('SELECT * FROM skill_index WHERE skill_id = ? ORDER BY indexed_at DESC, skill_dir ASC LIMIT 1').get(skillId))
    },
  }

  const l0 = {
    getObject(id) {
      if (typeof id !== 'string' || id === '') return null
      return plainRow(db.prepare('SELECT * FROM l0_objects WHERE id = ?').get(id))
    },
  }

  return { gam, topics, aliases, experiences, skills, protections, l0 }
}

function waterline(db) {
  const row = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM change_feed').get()
  return Number(row && row.seq !== undefined ? row.seq : 0)
}

export function openReadIndex(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'openReadIndex requires dataDir')
  const resolvedDir = path.resolve(dataDir)
  // A reader must never observe a half-published restore. With no restore
  // journal this is only one existsSync; recovery itself acquires the writer
  // lock and refuses live writers, and runs before the marker gate/DB open.
  recoverInterruptedRestore(resolvedDir)
  const state = readStoreState(resolvedDir)
  if (state.backend !== 'sqlite') throw persistenceError(ERROR_CODES.NOT_SQLITE, 'read index requires a sqlite backend marker', { details: { backend: state.backend } })
  const dbPath = primaryDbPath(resolvedDir)
  const db = openReadOnly(dbPath)
  let closed = false
  let metadata
  try {
    assertDatabaseSchema(db)
    const summary = schemaSummary(db)
    if (Number(state.schemaVersion) !== Number(summary.latestVersion)) {
      throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'store marker schemaVersion does not match the database schema: ' + state.schemaVersion + ' != ' + summary.latestVersion, { details: { marker: state.schemaVersion, database: summary.latestVersion } })
    }
    metadata = { schemaVersion: summary.latestVersion, generation: state.generation }
  } catch (error) {
    try { db.close() } catch { /* ignore */ }
    throw error
  }

  let snapshotCache = null
  const snapshot = () => {
    if (!snapshotCache) snapshotCache = createSnapshotDomains(db)
    return snapshotCache
  }

  return {
    status() {
      if (closed) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'read index is closed')
      return { backend: 'sqlite', dbPath, generation: metadata.generation, schemaVersion: metadata.schemaVersion, asOfSeq: waterline(db) }
    },
    withSnapshot(fn) {
      if (closed) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'read index is closed')
      if (typeof fn !== 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'withSnapshot requires a synchronous callback function')
      if (db.isTransaction) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'nested read snapshots are not supported')
      db.exec('BEGIN DEFERRED')
      let finished = false
      try {
        const asOfSeq = waterline(db)
        const domains = snapshot()
        const view = { asOfSeq, ...domains }
        const result = fn(view)
        if (result && typeof result.then === 'function') {
          throw persistenceError(ERROR_CODES.BAD_REQUEST, 'withSnapshot callback must be synchronous; async work belongs outside the snapshot')
        }
        db.exec('ROLLBACK')
        finished = true
        return result
      } catch (error) {
        if (!finished) { try { db.exec('ROLLBACK') } catch { /* ignore */ } }
        throw error
      }
    },
    close() {
      if (closed) return
      closed = true
      try { db.close() } catch { /* ignore */ }
    },
    // Exposed for diagnostics/tests only; still the same query_only connection.
    _connection: db,
  }
}
