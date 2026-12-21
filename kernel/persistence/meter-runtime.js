/** Explicit opt-in M3 meter runtime over the M2 single-writer actor. Opening it installs the additive meter migration and publishes marker schemaVersion 3. */
import crypto from 'node:crypto'
import { openWriteActor } from './write-actor.js'
import { createM2Facade } from './m2-runtime.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { readStoreState, writeStoreStateAtomic } from './paths.js'

function plain(value, name) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) throw persistenceError(ERROR_CODES.BAD_REQUEST, name + ' requires a plain object')
  return value
}
function newProcessEpoch() { return 'mep_' + crypto.randomUUID() }

/** Attach the trusted meter facade and open this process epoch on an already-open writer actor. */
export async function attachMeterFacade(actor, options = {}) {
  plain(options, 'attachMeterFacade options')
  const processEpoch = options.processEpoch === undefined ? newProcessEpoch() : options.processEpoch
  if (typeof processEpoch !== 'string' || processEpoch.length === 0) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'processEpoch must be a non-empty string')
  const processContext = options.processContext === undefined ? {} : plain(options.processContext, 'processContext')
    const send = (op, payload, name) => actor.request({ op, payload: payload === undefined ? {} : plain(payload, name) })
    const meter = {
      processEpoch, ready: true,
      registerTokenizer(input) { return send('meter.tokenizer.register', input, 'registerTokenizer input') },
      retireTokenizer(tokenizerId, opts = {}) { return send('meter.tokenizer.retire', typeof tokenizerId === 'string' ? { ...plain(opts, 'retireTokenizer options'), tokenizerId } : tokenizerId, 'retireTokenizer input') },
      openEpoch(input) { return send('meter.epoch.open', input, 'openEpoch input') },
      closeEpoch(epochOrOptions = processEpoch, opts = {}) { return send('meter.epoch.close', typeof epochOrOptions === 'string' ? { ...plain(opts, 'closeEpoch options'), processEpoch: epochOrOptions } : epochOrOptions, 'closeEpoch input') },
      issueReceipt(input) { return send('meter.receipt.issue', input, 'issueReceipt input') },
      reserveDispatch(input) { return send('meter.dispatch.reserve', input, 'reserveDispatch input') },
      observeDispatch(input) { return send('meter.dispatch.observe', input, 'observeDispatch input') },
      recordUsage(input) { return send('meter.usage.record', input, 'recordUsage input') },
      reconcileUsage(input) { return send('meter.usage.reconcile', input, 'reconcileUsage input') },
      recordSemanticInvocation(input) { return send('meter.semantic.record', input, 'recordSemanticInvocation input') },
      getReceipt(receiptId) { return send('meter.read.receipt', { receiptId }, 'getReceipt') },
      listReceipts(filter = {}) { return send('meter.read.receipts', filter, 'listReceipts filter') },
      getDispatch(requestId) { return send('meter.read.dispatch', { requestId }, 'getDispatch') },
      listMaterials(filter = {}) { return send('meter.read.materials', filter, 'listMaterials filter') },
      getRequest(requestId) { return send('meter.read.request', { requestId }, 'getRequest') },
      getUsage(usageId) { return send('meter.read.usage', { usageId }, 'getUsage') },
      getSemantic(semanticId) { return send('meter.read.semantic', { semanticId }, 'getSemantic') },
      summarizeInjection(filter = {}) { return send('meter.read.injectionSummary', filter, 'summarizeInjection filter') },
      summary() { return send('meter.read.summary', {}, 'summary') },
    }
    await meter.openEpoch({ processEpoch, context: processContext })
  actor.meter = Object.freeze(meter)
  return actor.meter
}

export async function openMeterRuntime(options = {}) {
  plain(options, 'openMeterRuntime options')
  const before = readStoreState(options.dataDir)
  if (before.backend === 'sqlite' && before.schemaVersion > 3) throw persistenceError(ERROR_CODES.SCHEMA_TOO_NEW, 'store marker schemaVersion is newer than the meter ledger', { details: { markerSchemaVersion: before.schemaVersion, supportedVersion: 3 } })
  const processEpoch = options.processEpoch === undefined ? newProcessEpoch() : options.processEpoch
  if (typeof processEpoch !== 'string' || processEpoch.length === 0) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'processEpoch must be a non-empty string')
  const processContext = options.processContext === undefined ? {} : plain(options.processContext, 'processContext')
  const actor = await openWriteActor({ ...options, m2: true, meter: true })
  try {
    const marker = readStoreState(options.dataDir)
    if (marker.backend === 'sqlite' && marker.schemaVersion < 3) {
      const stats = await actor.stats()
      if (stats.schemaVersion !== 3) throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'meter runtime opened but database schema is not version 3', { details: { schemaVersion: stats.schemaVersion } })
      writeStoreStateAtomic(options.dataDir, { ...marker, schemaVersion: 3 })
      if (marker.schemaVersion < 3) actor.markerUpgradedTo = 3
    }
    actor.m2 = createM2Facade(actor)
    await attachMeterFacade(actor, { processEpoch, processContext })
    return actor
  } catch (error) {
    try { await actor.close() } catch { /* ignore */ }
    throw error
  }
}
export default openMeterRuntime
