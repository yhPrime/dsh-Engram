/**
 * Main-thread handle for the single-writer actor. It never opens SQLite: it
 * enqueues bounded commands (interactive priority), forwards them to one
 * dedicated worker thread, and rejects typed on overload, close or death.
 */
import path from 'node:path'
import crypto from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { PersistenceError, persistenceError, ERROR_CODES } from './errors.js'
import { releaseLockIfOwned } from './actor-worker.js'
import { assertSqliteWriteBackend } from './paths.js'

const BUILTIN_REQUEST_OPS = new Set(['gam.putNode', 'gam.linkPointer', 'stats'])
const AUTO_CHECKPOINT_OP = '__auto.walCheckpoint'
const DEFAULT_AUTO_CHECKPOINT_BYTES = 8 * 1024 * 1024
const DEFAULT_AUTO_CHECKPOINT_FRAMES = 1000
const CRASH_HOOKS = ['crashWorker', '__crashWorker', 'testCrashWorker', 'killWorker', '__testKillWorker', '__killWorker']

function positiveInteger(value, fallback, name) {
  if (value === undefined || value === null) return fallback
  const number = Number(value)
  if (!Number.isInteger(number) || number < 1) throw persistenceError(ERROR_CODES.BAD_REQUEST, name + ' must be a positive integer')
  return number
}

function positiveThreshold(explicit, envName, fallback, name) {
  const fromEnv = process.env[envName] === undefined || process.env[envName] === '' ? undefined : process.env[envName]
  const raw = explicit === undefined || explicit === null ? fromEnv : explicit
  if (raw === undefined || raw === null || raw === '') return fallback
  const number = Number(raw)
  if (!Number.isInteger(number) || number < 1) throw persistenceError(ERROR_CODES.BAD_REQUEST, name + ' must be a positive integer')
  return number
}

function deserializeError(data) {
  if (!data || typeof data !== 'object') return persistenceError(ERROR_CODES.BAD_REQUEST, 'write actor failed')
  if (data.code) return new PersistenceError(String(data.code), String(data.message || data.code), { details: data.details === undefined ? null : data.details })
  const error = new Error(String(data.message || 'write actor failure'))
  if (data.name) error.name = String(data.name)
  return error
}

export async function openWriteActor(options = {}) {
  if (!options || typeof options !== 'object') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'openWriteActor requires an options object')
  if (typeof options.dataDir !== 'string' || options.dataDir.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'openWriteActor requires dataDir')
  const dataDir = path.resolve(options.dataDir)
  // Fail closed before spawning a worker: writing is allowed only after an
  // explicit migration/activation published the sqlite marker. A missing or
  // legacy marker must never gain an implicitly created database.
  assertSqliteWriteBackend(dataDir)
  const actor = options.actor === undefined || options.actor === null ? 'system' : String(options.actor)
  const actorId = options.actorId === undefined || options.actorId === null ? actor : String(options.actorId)
  const queueLimit = positiveInteger(options.queueLimit, 64, 'queueLimit')
  const maintenanceLimit = positiveInteger(options.maintenanceLimit, 256, 'maintenanceLimit')
  const lockWaitRaw = options.lockWaitMs === undefined || options.lockWaitMs === null ? 0 : Number(options.lockWaitMs)
  if (!Number.isFinite(lockWaitRaw) || lockWaitRaw < 0) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'lockWaitMs must be a non-negative finite number')
  const lockWaitMs = lockWaitRaw
  const allowTestHooks = options.allowTestHooks === true
  // Soft threshold for the actor-owned automatic PASSIVE checkpoint. Disable
  // with autoCheckpoint:false (or ENGRAM_WAL_AUTOCHECKPOINT=0). Options win over
  // the test-tuning environment variables; explicit zero/negative is rejected.
  const autoCheckpointEnabled = options.autoCheckpoint !== false && process.env.ENGRAM_WAL_AUTOCHECKPOINT !== '0'
  const autoCheckpointBytes = positiveThreshold(options.autoCheckpointBytes, 'ENGRAM_WAL_AUTOCHECKPOINT_BYTES', DEFAULT_AUTO_CHECKPOINT_BYTES, 'autoCheckpointBytes')
  const autoCheckpointFrames = positiveThreshold(options.autoCheckpointFrames, 'ENGRAM_WAL_AUTOCHECKPOINT_FRAMES', DEFAULT_AUTO_CHECKPOINT_FRAMES, 'autoCheckpointFrames')
  const resolveRef = options.resolveRef === undefined || options.resolveRef === null ? null : options.resolveRef
  if (resolveRef !== null && typeof resolveRef !== 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'openWriteActor resolveRef must be a function when provided')
  const lockToken = crypto.randomUUID()
  const lockPath = path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')
  const worker = new Worker(new URL('./actor-worker.js', import.meta.url), {
    workerData: { dshEngramWriter: true, dataDir, actor, actorId, queueLimit, maintenanceLimit, lockWaitMs, allowTestHooks, lockToken, m2: options.m2 === true, meter: options.meter === true, m3: options.m3 === true, m4: options.m4 === true, autoCheckpoint: { enabled: autoCheckpointEnabled, bytes: autoCheckpointBytes, frames: autoCheckpointFrames } },
  })

  let ready = false
  let closing = false
  let dead = false
  let deadError = null
  let shuttingDown = false
  let initError = null
  let workerError = null
  let nextId = 1
  let registeredOps = new Set()
  let pendingAutoCheckpoint = false
  let inflight = null
  const interactiveQueue = []
  const maintenanceQueue = []
  const entriesById = new Map()
  let resolveReady
  let rejectReady
  let closePromise = null
  let resolveClose = null

  const makeDeadError = (message) => persistenceError(ERROR_CODES.ACTOR_DEAD, message || 'write actor worker is no longer running')

  const finishSettle = (entry, kind, value) => {
    entriesById.delete(entry.id)
    if (entry.id === (inflight && inflight.id)) inflight = null
    if (kind === 'resolve') entry.resolve(value)
    else entry.reject(value)
  }

  const beginShutdown = () => {
    if (dead) { if (resolveClose) resolveClose(); return }
    if (shuttingDown) return
    shuttingDown = true
    try { worker.postMessage({ type: 'shutdown' }) } catch (error) {
      // Worker already gone; exit handler owns final rejection/resolution.
      workerError = error
    }
  }

  const pump = () => {
    if (dead || shuttingDown || inflight) return
    const next = interactiveQueue.shift() || maintenanceQueue.shift()
    if (next) {
      inflight = next
      try { worker.postMessage({ type: 'request', id: next.id, op: next.op, payload: next.payload, idempotencyKey: next.idempotencyKey, resolvedRef: next.resolvedRef }) } catch (error) {
        workerError = error
        finishSettle(next, 'reject', makeDeadError('cannot send command to write actor: ' + (error && error.message ? error.message : String(error))))
        pump()
      }
      return
    }
    // A soft-threshold PASSIVE checkpoint is only dispatched in an idle slot:
    // queued interactive and maintenance work always goes first. The main
    // thread never writes SQLite; the dedicated worker owns the connection.
    if (pendingAutoCheckpoint && !closing) {
      pendingAutoCheckpoint = false
      const auto = { id: nextId++, op: AUTO_CHECKPOINT_OP, priority: 'maintenance', internal: true }
      inflight = auto
      try { worker.postMessage({ type: 'request', id: auto.id, op: AUTO_CHECKPOINT_OP, payload: {} }) } catch (error) {
        workerError = error
        inflight = null
        pump()
      }
      return
    }
    if (closing) beginShutdown()
  }

  const exitPromise = new Promise((resolve) => {
    const onExit = (code) => {
      // A worker that crashed cannot run its finally block; remove only our token.
      if (!dead) {
        dead = true
        try { releaseLockIfOwned(lockPath, lockToken) } catch { /* ignore */ }
        const reason = makeDeadError('write actor worker exited unexpectedly' + (code !== undefined ? ' (code ' + code + ')' : ''))
        deadError = reason
        if (!ready) {
          const startup = initError || workerError
          if (rejectReady) rejectReady(startup || reason)
        }
        const pending = []
        if (inflight) { if (!inflight.internal) pending.push(inflight); inflight = null }
        pendingAutoCheckpoint = false
        while (interactiveQueue.length) pending.push(interactiveQueue.shift())
        while (maintenanceQueue.length) pending.push(maintenanceQueue.shift())
        for (const entry of pending) {
          entriesById.delete(entry.id)
          entry.reject(reason)
        }
        if (resolveClose) resolveClose()
      }
      resolve(code)
    }
    worker.on('exit', onExit)
  })

  worker.on('message', (message) => {
    if (!message || typeof message !== 'object') return
    if (message.type === 'ready') {
      if (Array.isArray(message.ops)) registeredOps = new Set(message.ops.filter((name) => typeof name === 'string'))
      ready = true
      if (resolveReady) resolveReady()
      return
    }
    if (message.type === 'init-error') {
      initError = deserializeError(message.error)
      return
    }
    if (message.type === 'fatal') {
      workerError = deserializeError(message.error)
      return
    }
    if (message.type === 'closed') return
    if (message.type === 'result' || message.type === 'error') {
      if (!inflight || message.id !== inflight.id) return
      const entry = inflight
      if (entry.internal) {
        // Automatic checkpoint outcome is already recorded by the worker in
        // stats().autoCheckpoint.lastAuto. It never settles a user request.
        inflight = null
      } else if (message.type === 'result') {
        if (message.autoDue === true) pendingAutoCheckpoint = true
        finishSettle(entry, 'resolve', message.result)
      } else finishSettle(entry, 'reject', deserializeError(message.error))
      pump()
    }
  })
  worker.on('error', (error) => { workerError = error instanceof Error ? error : new Error(String(error)) })

  const submit = (op, payload, submitOptions = {}) => new Promise((resolve, reject) => {
    if (closing) { reject(persistenceError(ERROR_CODES.ACTOR_CLOSED, 'write actor is closing or closed')); return }
    if (dead) { reject(deadError || makeDeadError()); return }
    const priority = submitOptions.priority === 'maintenance' ? 'maintenance' : 'interactive'
    const queue = priority === 'maintenance' ? maintenanceQueue : interactiveQueue
    const limit = priority === 'maintenance' ? maintenanceLimit : queueLimit
    if (queue.length >= limit) {
      reject(persistenceError(ERROR_CODES.BUSY_QUEUE_FULL, 'write actor ' + priority + ' queue is full', { details: { queueLimit: limit, priority } }))
      return
    }
    const entry = { id: nextId++, op, payload, idempotencyKey: submitOptions.idempotencyKey, resolvedRef: submitOptions.resolvedRef, priority, resolve, reject }
    entriesById.set(entry.id, entry)
    queue.push(entry)
    pump()
  })

  await new Promise((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
    if (ready) resolve()
    if (dead) reject(initError || workerError || deadError || makeDeadError())
  })

  const close = () => {
    if (closePromise) return closePromise
    closing = true
    closePromise = new Promise((resolve) => {
      resolveClose = resolve
      if (dead) { resolve(); return }
      if (!inflight && interactiveQueue.length === 0 && maintenanceQueue.length === 0) beginShutdown()
    })
    return closePromise
  }

  // Resolve event/page references on the main thread (sync or async resolver).
  // null/undefined means unknown; node/theme never use the resolver.
  const resolveBeforeEnqueue = async (op, payload) => {
    if (op !== 'gam.linkPointer' || resolveRef === null) return undefined
    const to = payload && payload.to
    if (!to || typeof to !== 'object') return undefined
    const kind = String(to.kind === undefined || to.kind === null ? '' : to.kind)
    if (kind !== 'event' && kind !== 'page') return undefined
    const value = await resolveRef({ kind, id: String(to.id === undefined || to.id === null ? '' : to.id) })
    return value === null || value === undefined ? null : Boolean(value)
  }

  const request = async (command = {}) => {
    if (!command || typeof command !== 'object' || Array.isArray(command)) return Promise.reject(persistenceError(ERROR_CODES.BAD_REQUEST, 'request requires a command object'))
    if (!BUILTIN_REQUEST_OPS.has(command.op) && !registeredOps.has(command.op)) return Promise.reject(persistenceError(ERROR_CODES.BAD_REQUEST, 'unsupported write actor op: ' + String(command.op)))
    if (command.payload !== undefined && (command.payload === null || typeof command.payload !== 'object' || Array.isArray(command.payload))) return Promise.reject(persistenceError(ERROR_CODES.BAD_REQUEST, command.op + ' payload must be an object'))
    const idempotencyKey = command.idempotencyKey === undefined || command.idempotencyKey === null ? null : String(command.idempotencyKey)
    const payload = command.payload === undefined ? {} : command.payload
    const resolvedRef = await resolveBeforeEnqueue(command.op, payload)
    return submit(command.op, payload, { priority: command.priority === 'maintenance' ? 'maintenance' : 'interactive', idempotencyKey, resolvedRef })
  }

  const stats = async () => {
    const result = await submit('stats', {}, { priority: 'interactive' })
    return {
      ...result,
      actor,
      actorId,
      state: dead ? 'dead' : closing ? 'closing' : 'ready',
      queueDepth: interactiveQueue.length + maintenanceQueue.length,
      queueLimit,
      maintenanceLimit,
      inflight: inflight ? { id: inflight.id, op: inflight.op, priority: inflight.priority } : null,
      autoCheckpointPending: pendingAutoCheckpoint,
    }
  }

  const crashWorker = () => {
    if (!allowTestHooks) return Promise.reject(persistenceError(ERROR_CODES.BAD_REQUEST, 'crashWorker is only available with allowTestHooks: true'))
    if (dead) return exitPromise
    return worker.terminate().then(() => exitPromise)
  }

  const handle = {
    dataDir,
    actor,
    actorId,
    putNode(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return Promise.reject(persistenceError(ERROR_CODES.BAD_REQUEST, 'gam.putNode payload must be an object'))
      return submit('gam.putNode', input, { priority: 'interactive' })
    },
    linkPointer(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) return Promise.reject(persistenceError(ERROR_CODES.BAD_REQUEST, 'gam.linkPointer payload must be an object'))
      return (async () => {
        const resolvedRef = await resolveBeforeEnqueue('gam.linkPointer', input)
        return submit('gam.linkPointer', input, { priority: 'interactive', resolvedRef })
      })()
    },
    request,
    stats,
    close,
  }
  for (const name of CRASH_HOOKS) handle[name] = crashWorker
  return handle
}
