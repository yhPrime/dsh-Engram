/**
 * Persistence worker op registry (loaded dynamically by actor-worker.js).
 * All ops run inside the single writer actor thread, serialized with GAM
 * writes. transaction:'none' ops do their own short BEGIN IMMEDIATE
 * transactions for DB state changes; file I/O stays outside transactions.
 */
import { persistenceError, ERROR_CODES } from '../errors.js'
import { L0_OPS } from '../l0-store.js'
import { createBackupInWorker } from '../backup.js'
import { MAINTENANCE_OPS } from '../maintenance.js'

function checkpointOp(ctx, payload = {}) {
  const mode = payload.mode === undefined || payload.mode === null ? 'PASSIVE' : String(payload.mode).toUpperCase()
  if (!['PASSIVE', 'FULL', 'RESTART', 'TRUNCATE'].includes(mode)) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'unsupported checkpoint mode: ' + mode)
  if (ctx.db.isTransaction) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'checkpoint cannot run inside a transaction')
  const rows = ctx.db.prepare('PRAGMA wal_checkpoint(' + mode + ')').all()
  const row = rows && rows[0] ? rows[0] : {}
  const busy = Number(row.busy !== undefined ? row.busy : 0)
  const log = Number(row.log !== undefined ? row.log : 0)
  const checkpointed = Number(row.checkpointed !== undefined ? row.checkpointed : 0)
  // WAL checkpoint row: `busy` can be 0 while a concurrent reader still prevents
  // every frame from being copied (e.g. log=39, checkpointed=15). `complete`
  // therefore means all frames were checkpointed, not merely that no writer
  // was blocked. PASSIVE is best-effort success even when it is incomplete.
  return { ok: busy === 0 || mode === 'PASSIVE', mode, busy, log, checkpointed, complete: busy === 0 && checkpointed >= log }
}

export const PERSISTENCE_OPS = Object.freeze({
  'l0.putPage': { transaction: 'none', run: async (ctx) => L0_OPS['l0.putPage'](ctx, ctx.payload) },
  'l0.putBlob': { transaction: 'none', run: async (ctx) => L0_OPS['l0.putBlob'](ctx, ctx.payload) },
  'l0.archiveToCold': { transaction: 'none', run: async (ctx) => L0_OPS['l0.archiveToCold'](ctx, ctx.payload) },
  'l0.restoreFromCold': { transaction: 'none', run: async (ctx) => L0_OPS['l0.restoreFromCold'](ctx, ctx.payload) },
  'l0.gcOrphans': { transaction: 'none', run: async (ctx) => L0_OPS['l0.gcOrphans'](ctx, ctx.payload) },
  'l0.verify': { transaction: 'none', run: async (ctx) => L0_OPS['l0.verify'](ctx, ctx.payload) },
  'backup.create': { transaction: 'none', run: async (ctx) => createBackupInWorker(ctx, ctx.payload) },
  'maintenance.checkpoint': { transaction: 'none', run: async (ctx) => checkpointOp(ctx, ctx.payload) },
  ...MAINTENANCE_OPS,
})

export default { PERSISTENCE_OPS }