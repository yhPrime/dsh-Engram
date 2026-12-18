import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { openWriteActor } from '../persistence/write-actor.js'
import { openWriterConnection, openReadOnly } from '../persistence/driver.js'
import { primaryDbPath, writeStoreStateAtomic } from '../persistence/paths.js'
import { migrateDatabase } from '../persistence/migrations.js'

// Real temp-store regression for the actor-owned WAL soft-threshold checkpoint.
// These tests only use public persistence entry points and an independent
// read-only connection that pins a snapshot while the worker keeps writing.
const cleanupDirs = new Set()
after(() => {
  const failed = []
  for (const dir of cleanupDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) } catch (error) { if (fs.existsSync(dir)) failed.push(dir + ': ' + error.code) }
  }
  cleanupDirs.clear()
  if (failed.length) throw new Error('m1-ops WAL temp cleanup failed: ' + failed.join(', '))
})
async function fixture(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m1ops-wal-'))
  cleanupDirs.add(dataDir)
  const bootDb = openWriterConnection(primaryDbPath(dataDir))
  try { migrateDatabase(bootDb, { appliedBy: 'm1-ops-wal-fixture' }) } finally { bootDb.close() }
  writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'gen-' + crypto.randomUUID(), schemaVersion: 1 })
  const actor = await openWriteActor({ dataDir, actor: 'm1-ops-wal-test', actorId: 'm1-ops-wal-test', ...options })
  t.after(async () => { try { await actor.close() } catch {} })
  return { dataDir, actor, dbPath: primaryDbPath(dataDir), walPath: primaryDbPath(dataDir) + '-wal' }
}
function putFact(actor, statement, key) { return actor.putNode({ granularity: 'atomic', kind: 'fact', statement, idempotencyKey: key }) }
function closeAfter(t, db) { t.after(() => { try { db.close() } catch {} }); return db }

test('WAL auto PASSIVE: only real changed writes arm it; a pinned reader keeps its snapshot during partial checkpoints, the next write completes, and no write is lost', async (t) => {
  const { actor, dbPath, walPath } = await fixture(t, { autoCheckpointBytes: 1, autoCheckpointFrames: 1000000 })
  let st = await actor.stats()
  assert.equal(st.autoCheckpoint.enabled, true)
  assert.equal(st.autoCheckpoint.thresholdBytes, 1)
  assert.equal(st.autoCheckpoint.thresholdFrames, 1000000)
  assert.equal(st.autoCheckpoint.lastAuto, null)
  assert.equal(st.autoCheckpoint.lastObservationError, null)
  assert.ok(st.ops.includes('search.refresh'), 'extension maintenance ops remain registered')
  // Non-writing requests must not arm the automatic checkpoint.
  const ck0 = await actor.request({ op: 'maintenance.checkpoint', priority: 'maintenance', payload: { mode: 'PASSIVE' } })
  assert.equal(ck0.ok, true); assert.equal(ck0.mode, 'PASSIVE')
  await actor.request({ op: 'search.status', payload: {} })
  assert.equal((await actor.stats()).autoCheckpoint.lastAuto, null)

  const ro = closeAfter(t, openReadOnly(dbPath))
  assert.equal(ro.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
  ro.exec('BEGIN')
  assert.equal(ro.prepare('SELECT count(*) AS c FROM gam_nodes').get().c, 0, 'reader establishes a snapshot before any write')

  // A large real statement forces many WAL frames. With the reader pinned on
  // the old snapshot, PASSIVE may report busy=0 yet checkpoint 0 frames.
  const a = await putFact(actor, 'A'.repeat(12000), 'wal-a')
  assert.match(a.nodeId, /^node_[0-9a-f]+$/)
  st = await actor.stats()
  const first = st.autoCheckpoint.lastAuto
  assert.ok(first, 'an actual changed write crossing the byte threshold must trigger auto PASSIVE')
  assert.equal(first.mode, 'PASSIVE'); assert.equal(first.trigger, 'wal-soft-threshold'); assert.equal(first.ok, true)
  assert.equal(first.thresholdBytes, 1); assert.equal(first.thresholdFrames, 1000000)
  assert.ok(first.walBytesBefore >= 1); assert.ok(first.walFramesBefore > 0); assert.ok(first.log > 0)
  assert.equal(first.busy, 0); assert.ok(first.checkpointed < first.log, 'the pinned reader prevents this PASSIVE from checkpointing every frame')
  assert.equal(first.complete, false, 'busy=0 with checkpointed<log is an incomplete checkpoint')
  assert.equal(typeof first.durationMs, 'number'); assert.ok(Number.isFinite(first.durationMs) && first.durationMs >= 0)
  assert.equal(st.autoCheckpoint.lastObservationError, null)
  assert.equal(ro.prepare('SELECT count(*) AS c FROM gam_nodes').get().c, 0, 'the pinned reader still sees its original snapshot, never a half-checkpointed value')
  const roLatest = closeAfter(t, openReadOnly(dbPath))
  assert.equal(roLatest.prepare('SELECT count(*) AS c FROM gam_nodes').get().c, 1, 'other readers can observe the committed row while the old snapshot is held')

  const b = await putFact(actor, 'B'.repeat(12000), 'wal-b')
  st = await actor.stats()
  const second = st.autoCheckpoint.lastAuto
  assert.ok(second); assert.equal(second.ok, true); assert.equal(second.busy, 0)
  assert.equal(second.complete, false); assert.ok(second.log > 0)
  assert.equal(ro.prepare('SELECT count(*) AS c FROM gam_nodes').get().c, 0)
  assert.equal(roLatest.prepare('SELECT count(*) AS c FROM gam_nodes').get().c, 2)
  assert.ok(fs.statSync(walPath).size > 0, 'PASSIVE does not delete or truncate the WAL out from under a reader')

  // Release the old snapshot. The next committed change retries the same soft threshold. PASSIVE does not shrink the -wal file, but it checkpoints every frame and lets SQLite reset/reuse the log.
  ro.exec('ROLLBACK'); ro.close()
  const c = await putFact(actor, 'C'.repeat(12000), 'wal-c')
  st = await actor.stats()
  const third = st.autoCheckpoint.lastAuto
  assert.ok(third); assert.equal(third.ok, true); assert.equal(third.busy, 0)
  assert.equal(third.complete, true, 'after the reader is released the next real write triggers a complete auto checkpoint')
  assert.ok(third.log > 0 && third.checkpointed >= third.log)
  assert.equal(third.thresholdBytes, 1); assert.equal(third.mode, 'PASSIVE'); assert.equal(st.autoCheckpoint.lastObservationError, null)

  const d = await putFact(actor, 'D'.repeat(500), 'wal-d')
  st = await actor.stats()
  assert.equal(st.autoCheckpoint.lastAuto.complete, true, 'later writes keep the auto checkpoint healthy')
  assert.equal(st.autoCheckpoint.lastAuto.thresholdBytes, 1)
  assert.equal(st.state, 'ready'); assert.equal(st.inflight, null)
  const roFinal = closeAfter(t, openReadOnly(dbPath))
  assert.equal(roFinal.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.deepEqual(roFinal.prepare('PRAGMA foreign_key_check').all(), [])
  const rows = roFinal.prepare('SELECT node_id, statement FROM gam_nodes').all()
  assert.equal(rows.length, 4, 'no committed write was lost or duplicated across partial checkpoints')
  const byId = new Map(rows.map((r) => [r.node_id, r.statement]))
  // GAM normalizes atomic statements to at most 4000 characters; the long inputs above still produce a many-frame WAL.
  assert.equal(byId.get(a.nodeId), 'A'.repeat(4000))
  assert.equal(byId.get(b.nodeId), 'B'.repeat(4000))
  assert.equal(byId.get(c.nodeId), 'C'.repeat(4000))
  assert.equal(byId.get(d.nodeId), 'D'.repeat(500))
  assert.equal(roFinal.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
})

test('WAL auto checkpoint can be disabled: WAL grows past the configured soft thresholds, lastAuto stays null, manual PASSIVE still works and all rows persist', async (t) => {
  const { actor, dbPath, walPath } = await fixture(t, { autoCheckpoint: false, autoCheckpointBytes: 1024, autoCheckpointFrames: 100 })
  let st = await actor.stats()
  assert.equal(st.autoCheckpoint.enabled, false)
  assert.equal(st.autoCheckpoint.thresholdBytes, 1024)
  assert.equal(st.autoCheckpoint.thresholdFrames, 100)
  assert.equal(st.autoCheckpoint.lastAuto, null)
  const ids = []
  for (let i = 0; i < 3; i++) {
    const res = await putFact(actor, ('W' + i + '-').repeat(3000), 'disabled-' + i)
    ids.push(res.nodeId)
    st = await actor.stats()
    assert.equal(st.autoCheckpoint.enabled, false)
    assert.equal(st.autoCheckpoint.lastAuto, null, 'no automatic checkpoint may run while disabled')
    assert.equal(st.autoCheckpointPending, false)
  }
  const walBytes = fs.statSync(walPath).size
  assert.ok(walBytes > 1024, 'the real WAL grew well past the soft byte threshold without an automatic checkpoint')
  const ro = closeAfter(t, openReadOnly(dbPath))
  assert.equal(ro.prepare('SELECT count(*) AS c FROM gam_nodes').get().c, 3)
  assert.equal(ro.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  // Manual maintenance.checkpoint remains available and reports the full row shape.
  const manual = await actor.request({ op: 'maintenance.checkpoint', priority: 'maintenance', payload: { mode: 'PASSIVE' } })
  assert.equal(manual.ok, true); assert.equal(manual.mode, 'PASSIVE'); assert.equal(manual.busy, 0)
  assert.ok(manual.log > 0); assert.ok(manual.checkpointed >= manual.log); assert.equal(manual.complete, true)
  st = await actor.stats()
  assert.equal(st.autoCheckpoint.lastAuto, null, 'a manual checkpoint is not recorded as an automatic one')
  const last = await putFact(actor, 'still running with auto disabled', 'disabled-last')
  st = await actor.stats()
  assert.equal(st.autoCheckpoint.lastAuto, null, 'subsequent writes also do not arm an automatic checkpoint')
  assert.equal(ro.prepare('SELECT count(*) AS c FROM gam_nodes').get().c, 4)
  assert.ok(ro.prepare('SELECT 1 FROM gam_nodes WHERE node_id = ?').get(last.nodeId))
  assert.equal(ids.length, 3)
})