/**
 * Dedicated writer thread for the M1 persistence actor. It owns the only
 * writable SQLite connection for one data directory, serializes every write
 * inside BEGIN IMMEDIATE transactions and drains through a single message
 * channel. The main thread never opens a writable connection.
 */
import fs from 'node:fs'
import path from 'node:path'
import { isMainThread, parentPort, threadId, workerData } from 'node:worker_threads'
import { openWriterConnection, withImmediateTransaction, readSchemaVersion } from './driver.js'
import { migrateDatabase } from './migrations.js'
import { applyGamPutNode, applyGamLinkPointer } from './gam-repository.js'
import { PersistenceError, persistenceError, ERROR_CODES } from './errors.js'
import { primaryDbPath, assertSqliteWriteBackend } from './paths.js'
import { createWalObserver } from './wal-observer.js'

const AUTO_CHECKPOINT_OP = '__auto.walCheckpoint'

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)) }

/** True for a pid that exists. EPERM means it exists but belongs to someone else. */
export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return !(error && error.code === 'ESRCH') }
}

export function readLockOwner(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8')
    let owner = null
    try { owner = JSON.parse(raw) } catch { owner = null }
    return { raw, owner }
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    return { raw: null, owner: null }
  }
}

/** Removes the lock only when its recorded token is the caller's token. */
export function releaseLockIfOwned(lockPath, token) {
  try {
    const current = readLockOwner(lockPath)
    if (!current || !current.owner || current.owner.token !== token) return false
    fs.unlinkSync(lockPath)
    return true
  } catch { return false }
}

/**
 * Acquires the per-data-directory writer lock. A live pid is never stolen by
 * age. A malformed or unreadable lock is treated as held (manual recovery).
 * The stale takeover renames the lock and verifies the moved bytes before it
 * deletes anything, so a concurrent fresh lock is not silently discarded.
 */
export async function acquireWriterLock(lockPath, owner, waitMs = 0) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  const deadline = Date.now() + Math.max(0, Number(waitMs) || 0)
  for (;;) {
    let fd = null
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600)
      fs.writeSync(fd, JSON.stringify(owner))
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = null
      return { lockPath, owner }
    } catch (error) {
      if (fd !== null) { try { fs.closeSync(fd) } catch { /* ignore */ } }
      if (!error || error.code !== 'EEXIST') {
        throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'cannot create writer lock: ' + (error && error.message ? error.message : String(error)), { cause: error, details: { lockPath } })
      }
    }
    const current = readLockOwner(lockPath)
    let blockedOwner = null
    let stale = false
    if (!current) { blockedOwner = null; continue }
    const parsed = current.owner
    if (parsed && typeof parsed === 'object' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
      blockedOwner = parsed
      // Same-pid worker locks stay live; the client removes its own token on exit.
      if (!isProcessAlive(parsed.pid)) stale = true
    }
    if (stale) {
      const tomb = lockPath + '.reclaim-' + owner.token + '-' + Math.random().toString(16).slice(2)
      try {
        fs.renameSync(lockPath, tomb)
        let movedRaw = null
        try { movedRaw = fs.readFileSync(tomb, 'utf8') } catch { movedRaw = null }
        if (movedRaw === current.raw) {
          try { fs.unlinkSync(tomb) } catch { /* ignore */ }
          continue
        }
        // A fresh lock won the race between read and rename: put it back.
        try { if (!fs.existsSync(lockPath)) fs.renameSync(tomb, lockPath); else fs.renameSync(tomb, lockPath) } catch { /* best effort */ }
        continue
      } catch (error) {
        if (error && error.code === 'ENOENT') continue
      }
    }
    if (Date.now() >= deadline) {
      throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'writer lock is held by another actor: ' + lockPath, { details: { lockPath, owner: blockedOwner } })
    }
    await sleep(25)
  }
}

function serializeError(error) {
  const out = {
    name: error && error.name ? String(error.name) : 'Error',
    message: error && error.message ? String(error.message) : String(error),
    code: error && error.code ? String(error.code) : null,
    stack: error && error.stack ? String(error.stack) : null,
  }
  if (error && error.details !== undefined) {
    try { out.details = structuredClone(error.details) } catch { out.details = null }
  }
  return out
}

/**
 * Optional extension points owned by the L0/backup/maintenance modules. The
 * file is absent in pure-core deployments; if present it must export a plain
 * PERSISTENCE_OPS registry and any load error fails actor startup loudly.
 */
async function loadExtensionOps(db, workerContext) {
  const fileUrl = new URL('./ops/index.js', import.meta.url)
  const entries = new Map()
  if (!fs.existsSync(fileUrl)) return entries
  const mod = await import(fileUrl.href)
  const registry = mod.PERSISTENCE_OPS || (mod.default && mod.default.PERSISTENCE_OPS)
  if (!registry || typeof registry !== 'object' || Array.isArray(registry)) {
    throw persistenceError(ERROR_CODES.BAD_REQUEST, 'persistence ops module must export a PERSISTENCE_OPS object')
  }
  const builtin = new Set(['stats', 'gam.putNode', 'gam.linkPointer'])
  for (const [name, value] of Object.entries(registry)) {
    if (typeof name !== 'string' || name === '' || builtin.has(name)) {
      throw persistenceError(ERROR_CODES.BAD_REQUEST, 'invalid or reserved persistence op name: ' + String(name))
    }
    const entry = typeof value === 'function' ? { run: value } : value
    if (!entry || typeof entry !== 'object' || typeof entry.run !== 'function') {
      throw persistenceError(ERROR_CODES.BAD_REQUEST, 'persistence op ' + name + ' must provide run(ctx)')
    }
    const transaction = entry.transaction === undefined ? 'immediate' : entry.transaction
    if (transaction !== 'immediate' && transaction !== 'none') {
      throw persistenceError(ERROR_CODES.BAD_REQUEST, 'persistence op ' + name + ' has invalid transaction mode: ' + String(transaction))
    }
    entries.set(name, { run: entry.run, transaction })
  }
  return entries
}

async function runWorker() {
  const { dataDir, actor = 'system', actorId, queueLimit = 64, maintenanceLimit = 256, lockWaitMs = 0, allowTestHooks = false, lockToken, autoCheckpoint = {} } = workerData || {}
  const autoEnabled = autoCheckpoint.enabled === true
  const autoBytes = Number(autoCheckpoint.bytes)
  const autoFrames = Number(autoCheckpoint.frames)
  const dbPath = primaryDbPath(dataDir)
  const lockPath = path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')
  let db = null
  let locked = false
  let closed = false
  let extensionOps = new Map()
  const walObserver = createWalObserver(dbPath + '-wal')
  let lastAutoCheckpoint = null
  let lastWalObservationError = null
  const autoCheckpointInfo = () => ({
    enabled: autoEnabled, thresholdBytes: autoBytes, thresholdFrames: autoFrames,
    lastAuto: lastAutoCheckpoint, lastObservationError: lastWalObservationError,
  })
  const observeWal = () => {
    try { lastWalObservationError = null; return walObserver.observe() } catch (error) {
      lastWalObservationError = { code: error && error.code ? String(error.code) : null, message: error && error.message ? String(error.message) : String(error) }
      return null
    }
  }
  const readTotalChanges = () => {
    try { const row = db.prepare('SELECT total_changes() AS n').get(); return row ? Number(row.n) : null } catch { return null }
  }
  // Only PASSIVE is ever issued from this automatic slot. It lets readers keep
  // their snapshots, never truncates the WAL and never changes synchronous or
  // foreign_keys. A partial checkpoint is reported as incomplete (busy can be
  // zero while checkpointed < log when a reader pins an older frame); it is not
  // a write failure. The next committed write may retry the soft threshold.
  const runAutoCheckpoint = () => {
    const at = new Date().toISOString()
    const startedAt = performance.now()
    const usage = observeWal()
    const base = {
      at, trigger: 'wal-soft-threshold', mode: 'PASSIVE',
      walBytesBefore: usage ? usage.bytes : null, walFramesBefore: usage ? usage.frames : null, walFileBytes: usage ? usage.fileBytes : null,
      thresholdBytes: autoBytes, thresholdFrames: autoFrames,
    }
    try {
      const row = db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()
      const log = Number(row.log)
      const checkpointed = Number(row.checkpointed)
      const busy = Number(row.busy)
      lastAutoCheckpoint = {
        ...base, ok: true, log, checkpointed, busy,
        complete: busy === 0 && checkpointed >= log && log > 0,
        durationMs: Math.round((performance.now() - startedAt) * 1000) / 1000,
      }
    } catch (error) {
      lastAutoCheckpoint = {
        ...base, ok: false, log: null, checkpointed: null, busy: null, complete: false,
        error: { code: error && error.code ? String(error.code) : null, message: error && error.message ? String(error.message) : String(error) },
        durationMs: Math.round((performance.now() - startedAt) * 1000) / 1000,
      }
    } finally { walObserver.invalidate() }
    return lastAutoCheckpoint
  }
  const cleanup = () => {
    if (db) { try { db.close() } catch { /* ignore */ } db = null }
    if (locked && lockToken) { releaseLockIfOwned(lockPath, lockToken); locked = false }
  }
  try {
    await acquireWriterLock(lockPath, { pid: process.pid, threadId, actor: String(actor), actorId: actorId == null ? null : String(actorId), token: lockToken, startedAt: new Date().toISOString() }, lockWaitMs)
    locked = true
    // The restore journal must be converged under this same exclusive lock and
    // before any SQLite connection is opened. Recovery may publish the final
    // marker for an already-installed snapshot, so it deliberately precedes the
    // backend gate below. With no journal it is a single read-only existsSync.
    const recovery = await import('./backup.js')
    if (typeof recovery.recoverInterruptedRestore !== 'function') {
      throw persistenceError(ERROR_CODES.BAD_REQUEST, 'restore recovery API is unavailable; refusing to open the primary database')
    }
    const recoveryResult = recovery.recoverInterruptedRestore(dataDir, { lockAlreadyHeld: true })
    if (recoveryResult && typeof recoveryResult.then === 'function') {
      recoveryResult.catch(() => {})
      throw persistenceError(ERROR_CODES.BAD_REQUEST, 'restore recovery must complete synchronously before the writer opens the database')
    }
    // Re-check under the exclusive lock: the marker may have changed between
    // the main-thread preflight and this worker acquiring ownership. No SQLite
    // path is opened or created before recovery and this gate pass.
    assertSqliteWriteBackend(dataDir)
    db = openWriterConnection(dbPath)
    const appliedBy = actorId == null ? String(actor) : String(actorId)
    if (workerData.m2 === true) {
      // Explicit opt-in only: installs version 2 (+ its audit row) atomically.
      const { migrateM2Database } = await import('./m2-migrations.js')
      const { M2_PERSISTENCE_OPS } = await import('./m2-ops.js')
      migrateM2Database(db, { appliedBy, actor: String(actor), actorId, reason: 'm2-runtime-open' })
      if (workerData.meter === true) {
        // Explicit additive opt-in: installs only the meter ledger v3 migration.
        const { migrateMeterDatabase } = await import('./meter-migrations.js')
        migrateMeterDatabase(db, { appliedBy, actor: String(actor), actorId, reason: 'meter-runtime-open' })
      }
      if (workerData.m3 === true) {
        const { migrateM3Database } = await import('./m3-migrations.js')
        migrateM3Database(db, { appliedBy, actor: String(actor), actorId, reason: 'm3-runtime-open' })
      }
      if (workerData.m4 === true) {
        const { migrateM4Database } = await import('./m4-migrations.js')
        migrateM4Database(db, { appliedBy, actor: String(actor), actorId, reason: 'm4-runtime-open' })
      }
      extensionOps = await loadExtensionOps(db, { actor: String(actor), actorId, dataDir })
      for (const [name, entry] of Object.entries(M2_PERSISTENCE_OPS)) {
        if (extensionOps.has(name) || name === 'stats' || name === 'gam.putNode' || name === 'gam.linkPointer' || name === '__auto.walCheckpoint') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'M2 op name collides with an existing op: ' + name)
        extensionOps.set(name, { run: entry.run, transaction: entry.transaction })
      }
      if (workerData.meter === true) {
        const { METER_PERSISTENCE_OPS } = await import('./meter-repository.js')
        for (const [name, entry] of Object.entries(METER_PERSISTENCE_OPS)) {
          if (extensionOps.has(name) || name === 'stats' || name === 'gam.putNode' || name === 'gam.linkPointer' || name === '__auto.walCheckpoint') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'meter op name collides with an existing op: ' + name)
          extensionOps.set(name, { run: entry.run, transaction: entry.transaction })
        }
      }
      if (workerData.m3 === true) {
        const { M3_PERSISTENCE_OPS } = await import('./m3-ops.js')
        for (const [name, entry] of Object.entries(M3_PERSISTENCE_OPS)) {
          if (extensionOps.has(name) || name === 'stats' || name === 'gam.putNode' || name === 'gam.linkPointer' || name === '__auto.walCheckpoint') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'M3 op name collides with an existing op: ' + name)
          extensionOps.set(name, { run: entry.run, transaction: entry.transaction })
        }
      }
      if (workerData.m4 === true) {
        const { M4_PERSISTENCE_OPS } = await import('./m4-ops.js')
        for (const [name, entry] of Object.entries(M4_PERSISTENCE_OPS)) {
          if (extensionOps.has(name) || name === 'stats' || name === 'gam.putNode' || name === 'gam.linkPointer' || name === '__auto.walCheckpoint') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'M4 op name collides with an existing op: ' + name)
          extensionOps.set(name, { run: entry.run, transaction: entry.transaction })
        }
      }
    } else {
      if (workerData.meter === true || workerData.m3 === true || workerData.m4 === true) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'derived ledgers require the explicit M2 runtime')
      if (readSchemaVersion(db) > 1) throw persistenceError(ERROR_CODES.SCHEMA_TOO_NEW, 'database schema is M2; open the writer with { m2: true }', { details: { databaseVersion: readSchemaVersion(db), supportedVersion: 1 } })
      migrateDatabase(db, { appliedBy })
      extensionOps = await loadExtensionOps(db, { actor: String(actor), actorId, dataDir })
    }
    if (closed) { cleanup(); return }
    parentPort.postMessage({ type: 'ready', pid: process.pid, threadId, schemaVersion: readSchemaVersion(db), ops: [...extensionOps.keys()] })
  } catch (error) {
    cleanup()
    // No request listener is installed on this path, so close the port after
    // reporting. Otherwise an invalid start would leave the worker alive idle.
    try { parentPort.postMessage({ type: 'init-error', error: serializeError(error) }); parentPort.close() } catch { /* ignore */ }
    return
  }

  const handle = async (message) => {
    if (!message || typeof message !== 'object') return
    if (message.type === 'shutdown') {
      cleanup()
      closed = true
      parentPort.postMessage({ type: 'closed' })
      try { parentPort.removeAllListeners('message'); parentPort.close() } catch { /* ignore */ }
      return
    }
    if (message.type === 'crash') { process.exit(1); return }
    if (message.type !== 'request') return
    const id = message.id
    try {
      const op = String(message.op || '')
      if (op === AUTO_CHECKPOINT_OP) {
        parentPort.postMessage({ type: 'result', id, result: runAutoCheckpoint() })
        return
      }
      let result
      const changesBefore = readTotalChanges()
      // Persisted request IDs need a per-runtime namespace: local ids restart at 1 in each worker, while M4 durable request keys span restarts. lockToken is a fresh UUID per openWriteActor runtime.
      const contextBase = {
        payload: message.payload,
        actor: String(actor), actorId,
        dataDir, requestId: 'req_' + String(lockToken) + '_' + String(id), idempotencyKey: message.idempotencyKey,
        threadId, pid: process.pid,
      }
      if (op === 'stats') {
        result = { actor: String(actor), pid: process.pid, threadId, schemaVersion: readSchemaVersion(db), open: true, ops: [...extensionOps.keys()], autoCheckpoint: autoCheckpointInfo() }
      } else if (op === 'gam.putNode' || op === 'gam.linkPointer') {
        if (!message.payload || typeof message.payload !== 'object' || Array.isArray(message.payload)) {
          throw persistenceError(ERROR_CODES.BAD_REQUEST, op + ' payload must be an object')
        }
        const input = { ...message.payload }
        // A request-level key may supply a missing node key; an explicit input key wins.
        if (op === 'gam.putNode' && (input.idempotencyKey === undefined || input.idempotencyKey === null) && message.idempotencyKey !== undefined && message.idempotencyKey !== null) {
          input.idempotencyKey = message.idempotencyKey
        }
        const ctx = { requestId: contextBase.requestId, txId: 'tx_' + String(lockToken) + '_' + String(id) }
        if (op === 'gam.linkPointer' && message.resolvedRef !== undefined && message.resolvedRef !== null) {
          const value = message.resolvedRef
          ctx.resolveRef = () => value
        }
        result = withImmediateTransaction(db, () => op === 'gam.putNode' ? applyGamPutNode(db, input, ctx) : applyGamLinkPointer(db, input, ctx))
      } else if (extensionOps.has(op)) {
        const entry = extensionOps.get(op)
        if (!message.payload || typeof message.payload !== 'object' || Array.isArray(message.payload)) {
          throw persistenceError(ERROR_CODES.BAD_REQUEST, op + ' payload must be an object')
        }
        const ctx = { ...contextBase, db }
        if (entry.transaction === 'immediate') {
          result = withImmediateTransaction(db, () => entry.run(ctx))
        } else {
          result = await entry.run(ctx)
        }
      } else {
        throw persistenceError(ERROR_CODES.BAD_REQUEST, 'unsupported write actor op: ' + op)
      }
      // Maintenance is advisory and is scheduled by the main thread only when
      // its higher-priority queues are empty. Statistics/read-only ops never arm
      // it; only a successful request that actually changed rows can make the
      // logical WAL cross a soft threshold. Observer trouble never fails a
      // committed write.
      let autoDue = false
      if (autoEnabled && op !== 'stats' && changesBefore !== null) {
        const changesAfter = readTotalChanges()
        if (changesAfter !== null && changesAfter > changesBefore) {
          const usage = observeWal()
          if (usage && (usage.frames >= autoFrames || usage.bytes >= autoBytes)) autoDue = true
        }
      }
      const envelope = { type: 'result', id, result }
      if (autoDue) envelope.autoDue = true
      parentPort.postMessage(envelope)
    } catch (error) {
      parentPort.postMessage({ type: 'error', id, error: serializeError(error) })
    }
  }
  parentPort.on('message', handle)
  process.on('uncaughtException', (error) => {
    // Unexpected fault: cleanup best-effort, tell the parent, then die.
    cleanup()
    try { parentPort.postMessage({ type: 'fatal', error: serializeError(error) }) } catch { /* ignore */ }
    process.exit(1)
  })
}

if (!isMainThread && parentPort && workerData && workerData.dshEngramWriter) {
  runWorker().catch((error) => {
    try { parentPort.postMessage({ type: 'fatal', error: serializeError(error) }) } catch { /* ignore */ }
    process.exit(1)
  })
}
