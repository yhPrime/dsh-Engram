/** M2 write runtime: an opt-in explicit-migration single-writer actor with ergonomic ledger methods. Reads use openM2ReadIndex. */
import { openWriteActor } from './write-actor.js'
import { PersistenceError, persistenceError, ERROR_CODES } from './errors.js'
import { readStoreState, writeStoreStateAtomic } from './paths.js'

function commandPayload(value, name) {
  if (value === undefined) return {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw persistenceError(ERROR_CODES.BAD_REQUEST, name + ' requires a plain object')
  return value
}

export function createM2Facade(actor) {
  const send = (op, payload, name) => actor.request({ op, payload: commandPayload(payload, name) })
  return Object.freeze({
    appendEvent(input) { return send('m2.event.append', input, 'appendEvent') },
    createThread(input) { return send('m2.thread.create', input, 'createThread') },
    startThread(input) { return send('m2.thread.start', input, 'startThread') },
    archiveThread(threadId, options = {}) { return send('m2.thread.archive', { threadId, options: commandPayload(options, 'archiveThread options') }, 'archiveThread') },
    addEvidence(input) { return send('m2.evidence.add', input, 'addEvidence') },
    supersedeEvidence(evidenceId, supersededBy, options = {}) { return send('m2.evidence.supersede', { evidenceId, supersededBy, at: options.at }, 'supersedeEvidence') },
    recheckEvidence(evidenceId, options = {}) { return send('m2.evidence.recheck', { evidenceId, ...commandPayload(options, 'recheckEvidence options') }, 'recheckEvidence') },
    proposeRevision(threadId, input = {}) { return send('m2.revision.propose', { threadId, input: commandPayload(input, 'proposeRevision input') }, 'proposeRevision') },
    commitRevision(candidateId, options = {}) { return send('m2.revision.commit', { candidateId, options: commandPayload(options, 'commitRevision options') }, 'commitRevision') },
    rejectCandidate(candidateId, options = {}) { return send('m2.revision.reject', { candidateId, ...commandPayload(options, 'rejectCandidate options') }, 'rejectCandidate') },
    reserveDelivery(input) { return send('m2.delivery.reserve', input, 'reserveDelivery') },
    transitionDelivery(deliveryId, event, options = {}) { return send('m2.delivery.transition', { deliveryId, event, options: commandPayload(options, 'transitionDelivery options') }, 'transitionDelivery') },
    reconcileDelivery(deliveryId, event, options = {}) { return send('m2.delivery.reconcile', { deliveryId, event, options: commandPayload(options, 'reconcileDelivery options') }, 'reconcileDelivery') },
    retryDelivery(deliveryId, options = {}) { return send('m2.delivery.retry', { deliveryId, ...commandPayload(options, 'retryDelivery options') }, 'retryDelivery') },
    applyBinding(input) { return send('m2.binding.apply', input, 'applyBinding') },
    selectBinding(input) { return send('m2.binding.select', input, 'selectBinding') },
    releaseBinding(bindingId, options = {}) { return send('m2.binding.release', { bindingId, ...commandPayload(options, 'releaseBinding options') }, 'releaseBinding') },
  })
}

export async function openM2Runtime(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'openM2Runtime requires an options object')
  // Read the published marker before spawning. openWriteActor gates missing or
  // legacy backends; here we also refuse a marker from a newer schema.
  const before = readStoreState(options.dataDir)
  if (before.backend === 'sqlite' && before.schemaVersion > 2) throw persistenceError(ERROR_CODES.SCHEMA_TOO_NEW, 'store marker schemaVersion is newer than M2', { details: { markerSchemaVersion: before.schemaVersion, supportedVersion: 2 } })
  const actor = await openWriteActor({ ...options, m2: true })
  // Opening the explicit M2 runtime activates an already SQLite-marked M1
  // store: the worker has committed schema version 2, so publish the matching
  // marker atomically before returning the handle. A crash between migration
  // and marker publication is healed by the next explicit open.
  let upgraded = false
  try {
    const marker = readStoreState(options.dataDir)
    if (marker.backend === 'sqlite' && marker.schemaVersion < 2) {
      const stats = await actor.stats()
      if (stats.schemaVersion !== 2) throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'M2 runtime opened but database schema is not version 2', { details: { schemaVersion: stats.schemaVersion } })
      writeStoreStateAtomic(options.dataDir, { ...marker, schemaVersion: 2 })
      upgraded = true
    }
  } catch (error) {
    try { await actor.close() } catch { /* ignore */ }
    throw error
  }
  actor.m2 = createM2Facade(actor)
  if (upgraded) actor.markerUpgradedTo = 2
  return actor
}
export const openRuntime = openM2Runtime
export default openM2Runtime
