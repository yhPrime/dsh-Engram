/** Unified trusted runtime: one dedicated writer actor, checked additive migrations v1→v5, shared facades. */
import { openWriteActor } from './write-actor.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { readStoreState, writeStoreStateAtomic } from './paths.js'
import { createM2Facade } from './m2-runtime.js'
import { attachM3Facade } from './m3-runtime.js'
import { attachM4Facade } from './m4-runtime.js'
import { attachMeterFacade } from './meter-runtime.js'
import { M4_SCHEMA_VERSION } from './m4-schema.js'

function plain(value, name) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) throw persistenceError(ERROR_CODES.BAD_REQUEST, name + ' requires a plain object')
  return value
}

/**
 * Trusted host-only entry. Acquires the single writer for dataDir, applies the
 * already-reviewed additive migrations up to v5 in order, publishes the v5
 * marker after the worker reports success, then exposes m2/meter/m3/m4 on the
 * same actor. Never returns or exposes the database connection or worker.
 * Optional processEpoch/processContext configure the meter epoch opened during
 * startup. Caller must close the actor; no meter epoch is auto-closed.
 */
export async function openEngramRuntime(options = {}) {
  plain(options, 'openEngramRuntime options')
  const before = readStoreState(options.dataDir)
  if (before.backend !== 'sqlite') throw persistenceError(ERROR_CODES.STORE_NOT_SQLITE, 'unified runtime requires an explicitly activated SQLite store marker')
  if (before.schemaVersion > M4_SCHEMA_VERSION) throw persistenceError(ERROR_CODES.SCHEMA_TOO_NEW, 'store marker schemaVersion is newer than unified runtime v5', { details: { markerSchemaVersion: before.schemaVersion, supportedVersion: M4_SCHEMA_VERSION } })
  if (options.processEpoch !== undefined && (typeof options.processEpoch !== 'string' || options.processEpoch.length === 0)) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'processEpoch must be a non-empty string')
  if (options.processContext !== undefined) plain(options.processContext, 'processContext')
  const actor = await openWriteActor({ ...options, m2: true, meter: true, m3: true, m4: true })
  try {
    const stats = await actor.stats()
    if (stats.schemaVersion !== M4_SCHEMA_VERSION) throw persistenceError(ERROR_CODES.STORE_SCHEMA_MISMATCH, 'unified runtime opened but database schema is not version 5', { details: { schemaVersion: stats.schemaVersion } })
    const marker = readStoreState(options.dataDir)
    if (marker.backend !== 'sqlite') throw persistenceError(ERROR_CODES.STORE_NOT_SQLITE, 'store marker changed while opening unified runtime')
    if (marker.schemaVersion < M4_SCHEMA_VERSION) { writeStoreStateAtomic(options.dataDir, { ...marker, schemaVersion: M4_SCHEMA_VERSION }); actor.markerUpgradedTo = M4_SCHEMA_VERSION }
    actor.m2 = createM2Facade(actor)
    actor.m3 = attachM3Facade(actor)
    actor.m4 = attachM4Facade(actor)
    await attachMeterFacade(actor, { processEpoch: options.processEpoch, processContext: options.processContext })
    return actor
  } catch (error) {
    try { await actor.close() } catch { /* ignore */ }
    throw error
  }
}

/** Stable alias for hosts that prefer the governance-oriented name. Same function and return shape. */
export const openGovernedRuntime = openEngramRuntime
export default openEngramRuntime
