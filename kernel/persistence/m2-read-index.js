/** Read-only M2 snapshot reader: separate from the M1 openReadIndex so M1 snapshot keys stay frozen. */
import { readStoreState, primaryDbPath } from './paths.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { openReadOnly, configureReadConnection } from './driver.js'
import { assertM2Schema, M2_SCHEMA_VERSION } from './m2-migrations.js'
import { METER_SCHEMA_VERSION } from './meter-schema.js'
import { schemaSummary } from './migrations.js'
import { createM2ReadRepository } from './m2-repository.js'
import { recoverInterruptedRestore } from './backup.js'

// Exact allow-list of reviewed additive layouts. M2's read model stays usable after
// the checked M3 artifacts (v4) / M4 governed-memory (v5) migrations; unknown newer
// versions remain refused. This does not open the M2 writer gate.
const M2_READABLE_SCHEMA_VERSIONS = Object.freeze([M2_SCHEMA_VERSION, METER_SCHEMA_VERSION, 4, 5])

export function openM2ReadIndex(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'dataDir is required')
  const dir = dataDir
  recoverInterruptedRestore(dir)
  const marker = readStoreState(dir)
  if (marker.backend !== 'sqlite') throw persistenceError(ERROR_CODES.NOT_SQLITE, 'store is not in SQLite mode')
  const dbPath = primaryDbPath(dir)
  const db = openReadOnly(dbPath)
  let schemaVersion
  try {
    configureReadConnection(db)
    assertM2Schema(db)
    const summary = schemaSummary(db)
    if (!M2_READABLE_SCHEMA_VERSIONS.includes(marker.schemaVersion) || summary.schemaVersion !== marker.schemaVersion) throw persistenceError(ERROR_CODES.NOT_SQLITE, 'M2 read index requires matching explicitly supported schema versions (2, 3, 4, 5)', { details: { markerSchemaVersion: marker.schemaVersion, databaseVersion: summary.schemaVersion, supportedVersions: M2_READABLE_SCHEMA_VERSIONS } })
    schemaVersion = summary.schemaVersion
  } catch (e) { try { db.close() } catch { /* ignore */ } throw e }
  let closed = false
  function requireOpen() { if (closed) throw persistenceError(ERROR_CODES.STORE_READER_BUSY, 'M2 read index is closed') }
  function status() { requireOpen(); const a = db.prepare('SELECT COALESCE(MAX(log_seq),0) AS n FROM work_events').get(); const c = db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM change_feed').get(); return { backend: 'sqlite', dbPath, generation: marker.generation, schemaVersion, asOfSeq: Number(a.n), asOfEventSeq: Number(a.n), asOfChangeSeq: Number(c.n) } }
  function withSnapshot(fn) {
    requireOpen(); if (typeof fn !== 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'withSnapshot requires a synchronous callback')
    db.exec('BEGIN DEFERRED')
    let active = true
    try {
      const st = status()
      const ledger = createM2ReadRepository(db, { now: Date.now, txId: null, requestId: null })
      const snapshot = Object.freeze({ backend: 'sqlite', generation: marker.generation, schemaVersion: st.schemaVersion, asOfSeq: st.asOfSeq, asOfEventSeq: st.asOfSeq, asOfChangeSeq: st.asOfChangeSeq, ledger, m2: ledger })
      const result = fn(snapshot)
      if (result && typeof result.then === 'function') { try { result.catch(() => {}) } catch { /* ignore */ } throw persistenceError(ERROR_CODES.BAD_REQUEST, 'withSnapshot callback must be synchronous') }
      return result
    } finally { if (active) { active = false; try { db.exec('ROLLBACK') } catch { /* ignore */ } } }
  }
  function close() { if (closed) return; closed = true; try { db.close() } catch { /* ignore */ } }
  return { status, withSnapshot, close, _connection: db }
}
