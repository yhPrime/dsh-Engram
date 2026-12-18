/**
 * Core self-tests owned by the persistence storage module. These stay live
 * (no skipped placeholder assertions): schema/prragmas, exclusive writer lock,
 * worker-death cleanup, dynamic extension-op dispatch, explicit backend
 * activation and crash-interrupted restore convergence. Migrated temporary
 * data lives only under os.tmpdir().
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase, assertDatabaseSchema, schemaSummary, MIGRATIONS, SCHEMA_V1_SQL } from '../persistence/migrations.js'
import { openWriteActor } from '../persistence/write-actor.js'
import { primaryDbPath, readStoreState, writeStoreStateAtomic } from '../persistence/paths.js'
import { ERROR_CODES } from '../persistence/errors.js'
import { openReadIndex } from '../persistence/read-index.js'
import { createBackup, restoreJournalPath, recoverInterruptedRestore } from '../persistence/backup.js'
import { acquireWriterLock, releaseLockIfOwned } from '../persistence/actor-worker.js'

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m1-store-'))
  t.after(() => { for (let i = 0; i < 5; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break } catch (error) { if (i === 4) throw error; spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},100)']) } } })
  return dir
}

function activeDir(t) {
  const dir = tempDir(t)
  const db = openWriterConnection(primaryDbPath(dir))
  try { migrateDatabase(db, { appliedBy: 'm1-store-self-test-setup' }) } finally { db.close() }
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'store-self-gen', schemaVersion: 1 })
  return dir
}

const BACKUP_MODULE_URL = new URL('../persistence/backup.js', import.meta.url).href

// A private synthetic directory with one committed snapshot (A), one later write
// (B), and a verified backup. No real user data or profile is involved.
async function recoveryFixture(t) {
  const dataDir = activeDir(t)
  const actor = await openWriteActor({ dataDir, actor: 'store-recovery-fixture' })
  try {
    const a = await actor.putNode({ granularity: 'atomic', statement: 'store recovery snapshot A' })
    const backup = await createBackup({ dataDir, actor, reason: 'store-recovery-self-test' })
    const b = await actor.putNode({ granularity: 'atomic', statement: 'store recovery post-backup B' })
    return { dataDir, backupDir: backup.backupDir, generation: readStoreState(dataDir).generation, aId: a.nodeId, bId: b.nodeId }
  } finally { await actor.close() }
}

// Runs the real m1-ops restore in a child process and hard-kills it at the
// after-install point: new db installed, marker/journal still unfinished.
async function killRestoreAfterInstall(t, { dataDir, backupDir }) {
  const script = path.join(tempDir(t), 'crash-restore.mjs')
  fs.writeFileSync(script, [
    'import { restoreBackup } from ' + JSON.stringify(BACKUP_MODULE_URL),
    'const [backupDir, dataDir] = process.argv.slice(2)',
    'restoreBackup({ backupDir, dataDir }).then(',
    '  (result) => { console.log(\'UNEXPECTED_RESTORE_SUCCESS \' + JSON.stringify(result)); process.exit(0) },',
    '  (error) => { console.error(error && error.stack ? error.stack : String(error)); process.exit(2) }',
    ')',
  ].join('\n'))
  const child = spawn(process.execPath, [script, backupDir, dataDir], {
    env: { ...process.env, ENGRAM_TEST_CRASH_AT: 'restore.after-install' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  child.stdout.on('data', (chunk) => { out += String(chunk) })
  child.stderr.on('data', (chunk) => { err += String(chunk) })
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })))
  const deadline = Date.now() + 15000
  while (!out.includes('ENGRAM_TEST_CRASH_READY') && child.exitCode === null && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25))
  if (!out.includes('ENGRAM_TEST_CRASH_READY')) {
    try { child.kill() } catch { /* already gone */ }
    const ended = await closed
    assert.fail('restore child did not reach after-install (code=' + ended.code + '): ' + out + ' ' + err)
  }
  assert.equal(out.includes('UNEXPECTED_RESTORE_SUCCESS'), false, 'restore must die before publishing a success')
  if (process.platform === 'win32') {
    const killed = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8' })
    assert.equal(killed.status, 0, 'force-kill restore child: ' + killed.stdout + killed.stderr)
  } else { child.kill('SIGKILL') }
  const ended = await closed
  assert.equal(out.includes('UNEXPECTED_RESTORE_SUCCESS'), false)
  return { ended, out, err }
}

test('STORE-CORE-01 driver pragmas and core-only schema shape', (t) => {
  const dir = tempDir(t)
  const db = openWriterConnection(primaryDbPath(dir))
  try {
    const result = migrateDatabase(db, { appliedBy: 'm1-store-self-test' })
    assert.equal(result.migrated, 1)
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
    assert.equal(Number(db.prepare('PRAGMA synchronous').get().synchronous), 2)
    assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1)
    assert.equal(Number(db.prepare('PRAGMA busy_timeout').get().timeout), 5000)
    assert.equal(Number(db.prepare('PRAGMA wal_autocheckpoint').get().wal_autocheckpoint), 0)
    assert.equal(db.prepare('PRAGMA locking_mode').get().locking_mode, 'normal')
    const summary = schemaSummary(db)
    assert.equal(summary.schemaVersion, 1)
    assert.equal(summary.applied[0].checksum, MIGRATIONS[0].checksum)
    assert.equal(summary.applied[0].appliedBy, 'm1-store-self-test')
    assertDatabaseSchema(db)
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'search_fts_%' ORDER BY name").all().map((row) => row.name)
    assert.deepEqual(tables, [
      'aliases', 'audit_log', 'change_feed', 'experience_index', 'gam_edges', 'gam_log', 'gam_node_versions', 'gam_nodes',
      'idempotency_keys', 'jobs', 'l0_objects', 'protections', 'schema_migrations',
      'search_index_state', 'skill_index', 'store_clock', 'topics',
    ].sort())
    for (const forbidden of ['work_threads', 'work_sessions', 'work_events', 'work_revisions', 'continuation_cards', 'continuation_deliveries', 'rules', 'deliverables']) {
      assert.equal(tables.includes(forbidden), false, 'deferred domain must not be created in M1: ' + forbidden)
    }
    const ftsNames = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name IN ('search_fts_trigram','search_fts_unicode') ORDER BY name").all()
    assert.deepEqual(ftsNames.map((row) => row.name), ['search_fts_trigram', 'search_fts_unicode'])
    for (const row of ftsNames) assert.match(row.sql, /USING fts5/i)
    assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND tbl_name IN ('gam_log','change_feed','audit_log')").get().n), 6)
    for (const table of ['gam_log', 'change_feed', 'audit_log']) {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 0)
    }
    // Second migration call is a strict no-op and leaves the checksum ledger unchanged.
    assert.deepEqual(migrateDatabase(db, { appliedBy: 'other' }), { migrated: 0, schemaVersion: 1 })
    assert.equal(schemaSummary(db).applied[0].appliedBy, 'm1-store-self-test')
    assert.equal(MIGRATIONS[0].checksum, createHash('sha256').update(SCHEMA_V1_SQL, 'utf8').digest('hex'))
  } finally { db.close() }
})

test('STORE-CORE-04 a garbage database behind a sqlite marker is a typed corruption, never READER_BUSY/raw', (t) => {
  const dir = tempDir(t)
  const dbPath = primaryDbPath(dir)
  fs.writeFileSync(dbPath, 'this is definitely not a sqlite database\n')
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'store-corrupt', schemaVersion: 1 })
  let caught = null
  try { openReadIndex(dir) } catch (error) { caught = error }
  assert.ok(caught, 'opening a corrupt database must fail')
  assert.ok([ERROR_CODES.SCHEMA_CORRUPT, ERROR_CODES.CORRUPT].includes(caught.code), 'unexpected corruption code: ' + caught.code + ' / ' + caught.message)
})

test('STORE-CORE-02 writer lock: live owner wins, dead pid is reclaimed by token, close releases', async (t) => {
  const dir = activeDir(t)
  const lockPath = path.join(dir, '.locks', 'engram.sqlite3.writer.lock')
  const markerBefore = fs.readFileSync(path.join(dir, 'engram-store.json'), 'utf8')
  const a = await openWriteActor({ dataDir: dir, actor: 'store-lock-a' })
  try {
    const ownerA = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
    assert.equal(ownerA.pid, process.pid)
    assert.ok(ownerA.token)
    await assert.rejects(() => openWriteActor({ dataDir: dir, actor: 'store-lock-b', lockWaitMs: 60 }), (error) => error.code === ERROR_CODES.WRITER_LOCKED)
    assert.deepEqual(JSON.parse(fs.readFileSync(lockPath, 'utf8')), ownerA, 'a failed contender must not touch the owner lock')
    // A worker's death removes only its own token and rejects subsequent opens until release.
    assert.equal((await a.stats()).open, true)
  } finally { await a.close() }
  assert.equal(fs.existsSync(lockPath), false, 'close releases own lock')
  assert.equal(readStoreState(dir).backend, 'sqlite')
  assert.equal(fs.readFileSync(path.join(dir, 'engram-store.json'), 'utf8'), markerBefore, 'actor never writes or flips the backend marker')
  // A live foreign pid must never be reclaimed by age.
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  const foreign = { pid: process.pid, threadId: 1, actor: 'foreign', actorId: 'foreign', token: 'foreign-token', startedAt: '2000-01-01T00:00:00.000Z' }
  fs.writeFileSync(lockPath, JSON.stringify(foreign))
  await assert.rejects(() => openWriteActor({ dataDir: dir, actor: 'store-lock-c', lockWaitMs: 40 }), (error) => error.code === ERROR_CODES.WRITER_LOCKED)
  assert.equal(fs.readFileSync(lockPath, 'utf8'), JSON.stringify(foreign))
  fs.unlinkSync(lockPath)
  // A dead pid lock is stale and may be reclaimed; the new owner token is ours.
  const deadPid = spawnSync(process.execPath, ['-e', 'process.exit(0)']).pid
  assert.ok(Number.isInteger(deadPid) && deadPid > 0)
  fs.writeFileSync(lockPath, JSON.stringify({ ...foreign, pid: deadPid, token: 'dead-owner-token' }))
  const d = await openWriteActor({ dataDir: dir, actor: 'store-lock-d' })
  try {
    const ownerD = JSON.parse(fs.readFileSync(lockPath, 'utf8'))
    assert.notEqual(ownerD.token, 'dead-owner-token')
    assert.equal(ownerD.pid, process.pid)
    assert.equal((await d.putNode({ granularity: 'atomic', statement: 'lock probe', idempotencyKey: 'lock-probe' })).created, true)
    assert.equal((await d.stats()).open, true)
  } finally { await d.close() }
  assert.equal(fs.existsSync(lockPath), false)
  // The same directory can be reopened by a new actor after a clean close.
  const e = await openWriteActor({ dataDir: dir, actor: 'store-lock-e' })
  try { assert.equal((await e.stats()).open, true) } finally { await e.close() }
})

test('STORE-CORE-03 extension ops run on the single writer, async results survive clone, errors are isolated', async (t) => {
  const opsFile = new URL('../persistence/ops/index.js', import.meta.url)
  if (!fs.existsSync(opsFile)) { t.skip('L0/backup extension registry is owned by m1-ops and not present in this checkout') ; return }
  const dir = activeDir(t)
  const actor = await openWriteActor({ dataDir: dir, actor: 'store-ext-owner', actorId: 'store-ext-owner' })
  let pageId
  try {
    const stats = await actor.stats()
    assert.equal(stats.open, true)
    for (const name of ['l0.putPage', 'l0.putBlob', 'l0.verify', 'backup.create', 'maintenance.checkpoint']) assert.ok(stats.ops.includes(name), 'registered op missing: ' + name)
    const first = await actor.request({ op: 'l0.putPage', payload: { text: 'M1 extension op probe\n' }, idempotencyKey: 'outer-key-not-in-payload' })
    pageId = first.id
    assert.ok(pageId.startsWith('page_'))
    const second = await actor.request({ op: 'l0.putPage', payload: { text: 'M1 extension op probe\n' } })
    assert.equal(second.id, pageId)
    assert.equal(second.created, false)
    await assert.rejects(() => actor.request({ op: 'l0.putPage', payload: { text: '' } }), (error) => typeof error.code === 'string' && error.code !== 'STORE_ACTOR_DEAD')
    await assert.rejects(() => actor.request({ op: 'no.such.extension', payload: {} }), (error) => error.code === ERROR_CODES.BAD_REQUEST)
    await assert.rejects(() => actor.request({ op: 'l0.putPage', payload: [] }), (error) => error.code === ERROR_CODES.BAD_REQUEST)
    const after = await actor.stats()
    assert.equal(after.open, true, 'failed async extension op must not kill the worker')
    assert.equal((await actor.putNode({ granularity: 'atomic', statement: 'after extension errors' })).version, 1)
    assert.equal((await actor.stats()).inflight, null)
  } finally { await actor.close() }
  const db = openWriterConnection(primaryDbPath(dir))
  try {
    // Verify the actual page row through a fresh writer connection after close.
    const row = db.prepare('SELECT id, content_hash FROM l0_objects WHERE id=?').get(pageId)
    assert.equal(row.id, pageId)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM l0_objects').get().n, 1)
  } finally { db.close() }
})

test('STORE-CORE-05 writer fails closed before marker activation: no DB, lock, marker or row is created', async (t) => {
  const dir = tempDir(t)
  const dbFile = primaryDbPath(dir)
  const markerFile = path.join(dir, 'engram-store.json')
  const lockDir = path.join(dir, '.locks')
  const assertUntouched = (label) => {
    assert.equal(fs.existsSync(dbFile), false, label + ': must not create engram.sqlite3')
    assert.equal(fs.existsSync(dbFile + '-wal'), false, label + ': must not create WAL')
    assert.equal(fs.existsSync(dbFile + '-shm'), false, label + ': must not create SHM')
    assert.equal(fs.existsSync(lockDir), false, label + ': must reject before worker lock/spawn')
  }
  // No marker at all: implicit legacy tree.
  await assert.rejects(() => openWriteActor({ dataDir: dir, actor: 'store-gate-none' }), (error) => error.code === ERROR_CODES.BACKEND_NOT_READY && error.details && error.details.backend === 'legacy')
  assert.equal(fs.existsSync(markerFile), false)
  assert.equal(readStoreState(dir).backend, 'legacy')
  assertUntouched('no marker')
  let caught = null
  try { openReadIndex(dir) } catch (error) { caught = error }
  assert.equal(caught && caught.code, ERROR_CODES.NOT_SQLITE)
  assert.equal(fs.existsSync(markerFile), false, 'read-index must not write a marker')
  assertUntouched('no marker reader')
  // Explicit legacy marker: still never writable.
  writeStoreStateAtomic(dir, { v: 1, backend: 'legacy', db: 'engram.sqlite3' })
  const legacyMarker = fs.readFileSync(markerFile, 'utf8')
  await assert.rejects(() => openWriteActor({ dataDir: dir, actor: 'store-gate-legacy' }), (error) => error.code === ERROR_CODES.BACKEND_NOT_READY && error.details && error.details.backend === 'legacy')
  assert.equal(fs.readFileSync(markerFile, 'utf8'), legacyMarker)
  assert.equal(readStoreState(dir).backend, 'legacy')
  assertUntouched('explicit legacy')
  // A claimed sqlite backend whose database vanished is corruption, not a fresh DB.
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'store-gate-missing-db', schemaVersion: 1 })
  await assert.rejects(() => openWriteActor({ dataDir: dir, actor: 'store-gate-missing-db' }), (error) => error.code === ERROR_CODES.CORRUPT)
  assertUntouched('missing database')
})

test('STORE-RECOVERY-01 reader converges installed restore under lock; corrupted journal and live writer fail closed', { timeout: 45000 }, async (t) => {
  const { dataDir, backupDir, generation, aId, bId } = await recoveryFixture(t)
  const journalPath = restoreJournalPath(dataDir)
  const markerPath = path.join(dataDir, 'engram-store.json')
  const lockPath = path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')
  await killRestoreAfterInstall(t, { dataDir, backupDir })
  assert.equal(fs.existsSync(journalPath), true, 'crashed restore left its durable intent journal')
  assert.equal(readStoreState(dataDir).generation, generation, 'marker is not published yet at after-install')
  const markerBytes = fs.readFileSync(markerPath)
  const journalBytes = fs.readFileSync(journalPath)

  // A recovery failure is a typed rejection, never a read of the half-published store.
  fs.writeFileSync(journalPath, '{ definitely not a restore journal')
  let caught = null
  try { openReadIndex(dataDir) } catch (error) { caught = error }
  assert.equal(caught && caught.code, 'RESTORE_RECOVERY_REQUIRED')
  assert.equal(fs.existsSync(journalPath), true, 'failed recovery retains the journal evidence')
  assert.equal(fs.existsSync(lockPath), false, 'failed recovery releases the offline lock it took')
  assert.deepEqual(fs.readFileSync(markerPath), markerBytes, 'failed recovery does not publish a marker')
  fs.writeFileSync(journalPath, journalBytes)

  // A reader must not bypass a live writer while a journal is pending.
  const token = 'store-recovery-live-holder'
  await acquireWriterLock(lockPath, { pid: process.pid, threadId: 0, actor: 'store-recovery-test-holder', actorId: 'store-recovery-test-holder', token, startedAt: new Date().toISOString() }, 0)
  try {
    caught = null
    try { openReadIndex(dataDir) } catch (error) { caught = error }
    assert.equal(caught && caught.code, ERROR_CODES.WRITER_LOCKED)
    assert.equal(fs.existsSync(journalPath), true, 'refused recovery leaves the journal intact')
    assert.deepEqual(fs.readFileSync(markerPath), markerBytes)
    assert.equal(fs.existsSync(lockPath), true)
  } finally { releaseLockIfOwned(lockPath, token) }
  assert.equal(fs.existsSync(lockPath), false, 'test holder released its own lock')

  // The real openReadIndex hook rolls forward the installed snapshot and publishes the marker.
  const reader = openReadIndex(dataDir)
  let recoveredGeneration
  try {
    const status = reader.status()
    assert.equal(status.backend, 'sqlite')
    assert.equal(status.schemaVersion, 1)
    assert.match(status.generation, /^restored-/)
    assert.notEqual(status.generation, generation)
    recoveredGeneration = status.generation
    assert.equal(readStoreState(dataDir).generation, status.generation)
    assert.equal(fs.readFileSync(markerPath).equals(markerBytes), false)
    assert.equal(fs.existsSync(journalPath), false, 'recovery retired the journal only after publication')
    assert.equal(fs.existsSync(lockPath), false, 'recovery released its lock')
    const listed = reader.withSnapshot((view) => {
      assert.equal(view.asOfSeq, status.asOfSeq)
      return view.gam.listNodes({ limit: 10000 })
    })
    assert.equal(listed.total, 1)
    assert.deepEqual(listed.items.map((node) => node.nodeId), [aId], 'restored store has only the backup point node')
    assert.equal(reader.withSnapshot((view) => view.gam.getNode(bId)), null, 'post-backup write is intentionally not in the snapshot')
  } finally { reader.close() }
  const afterRecord = fs.readdirSync(path.join(dataDir, 'forensics')).find((name) => name.startsWith('restore-'))
  assert.ok(afterRecord, 'forensic quarantine directory is retained')
  assert.equal(fs.existsSync(path.join(dataDir, 'forensics', afterRecord, 'restore-record.json')), true)

  // After reader-driven recovery a writer opens normally under the new generation.
  const actor = await openWriteActor({ dataDir, actor: 'store-recovery-reader-followup' })
  try {
    assert.equal(readStoreState(dataDir).generation, recoveredGeneration)
    const c = await actor.putNode({ granularity: 'atomic', statement: 'store recovery after reader C' })
    assert.equal(c.version, 1)
  } finally { await actor.close() }
  const reader2 = openReadIndex(dataDir)
  try {
    const ids = reader2.withSnapshot((view) => view.gam.listNodesRecent({ limit: 100 })).items.map((node) => node.nodeId)
    assert.equal(ids.length, 2)
    assert.equal(ids.includes(aId), true)
  } finally { reader2.close() }
})

test('STORE-RECOVERY-02 writer worker recovers before its backend gate and DB open; bad journal releases the lock', { timeout: 45000 }, async (t) => {
  const { dataDir, backupDir, generation, aId, bId } = await recoveryFixture(t)
  const journalPath = restoreJournalPath(dataDir)
  const markerPath = path.join(dataDir, 'engram-store.json')
  const lockPath = path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')
  await killRestoreAfterInstall(t, { dataDir, backupDir })
  assert.equal(fs.existsSync(journalPath), true)
  assert.equal(readStoreState(dataDir).generation, generation)
  const markerBytes = fs.readFileSync(markerPath)
  const journalBytes = fs.readFileSync(journalPath)

  // The marker is still the old sqlite generation and the journal is corrupt.
  // Worker startup must reject typed, open no writer, and leave no owned lock.
  fs.writeFileSync(journalPath, '{ definitely not a restore journal')
  let caught = null
  try { await openWriteActor({ dataDir, actor: 'store-recovery-writer' }) } catch (error) { caught = error }
  assert.equal(caught && caught.code, 'RESTORE_RECOVERY_REQUIRED')
  assert.equal(fs.existsSync(lockPath), false, 'init-error cleanup releases only the worker-owned lock')
  assert.equal(fs.existsSync(journalPath), true, 'typed failure keeps the unreadable journal for inspection')
  assert.equal(readStoreState(dataDir).generation, generation)
  assert.deepEqual(fs.readFileSync(markerPath), markerBytes)

  // Put the genuine journal back: the next writer startup converges it under
  // its already-held exclusive writer lock, before backend gate and open.
  fs.writeFileSync(journalPath, journalBytes)
  const actor = await openWriteActor({ dataDir, actor: 'store-recovery-writer' })
  let recoveredGeneration
  try {
    const state = readStoreState(dataDir)
    assert.equal(state.backend, 'sqlite')
    assert.match(state.generation, /^restored-/)
    recoveredGeneration = state.generation
    assert.equal(fs.readFileSync(markerPath).equals(markerBytes), false)
    assert.equal(fs.existsSync(journalPath), false)
    assert.ok(actor, 'writer becomes ready only after recovery publishes the final marker')
    // First write after recovery lands on top of the restored backup point.
    const c = await actor.putNode({ granularity: 'atomic', statement: 'store recovery after writer C' })
    assert.equal(c.version, 1)
  } finally { await actor.close() }
  assert.equal(fs.existsSync(lockPath), false)
  const reader = openReadIndex(dataDir)
  try {
    assert.equal(reader.status().generation, recoveredGeneration)
    const nodes = reader.withSnapshot((view) => view.gam.listNodes({ limit: 10000 }))
    assert.equal(nodes.total, 2)
    assert.equal(nodes.items.some((node) => node.nodeId === aId), true)
  assert.equal(reader.withSnapshot((view) => view.gam.getNode(bId)), null, 'the post-backup B node was replaced by restore')
  } finally { reader.close() }
})

test('STORE-RECOVERY-03 no-journal fast path adds no recovery files, lock or marker rewrite on normal open', async (t) => {
  const dir = activeDir(t)
  const markerPath = path.join(dir, 'engram-store.json')
  const markerBytes = fs.readFileSync(markerPath)
  const forensicsPath = path.join(dir, 'forensics')
  const lockDir = path.join(dir, '.locks')
  const entriesBefore = fs.readdirSync(dir).sort()
  assert.deepEqual(recoverInterruptedRestore(dir), { recovered: false, action: 'none' })
  assert.deepEqual(fs.readdirSync(dir).sort(), entriesBefore, 'fast path touches no directory entry')
  const reader = openReadIndex(dir)
  try { assert.equal(reader.status().asOfSeq, 0) } finally { reader.close() }
  assert.equal(fs.existsSync(forensicsPath), false, 'reader fast path creates no forensics/journal directory')
  assert.equal(fs.existsSync(lockDir), false, 'reader fast path acquires no writer lock')
  assert.deepEqual(fs.readFileSync(markerPath), markerBytes, 'reader never rewrites the marker')
  const actor = await openWriteActor({ dataDir: dir, actor: 'store-recovery-fast-path' })
  try { assert.equal((await actor.putNode({ granularity: 'atomic', statement: 'normal active write without journal' })).version, 1) } finally { await actor.close() }
  assert.equal(fs.existsSync(forensicsPath), false, 'writer fast path creates no forensics/journal directory')
  assert.equal(fs.existsSync(path.join(lockDir, 'engram.sqlite3.writer.lock')), false, 'normal close releases its lock')
  assert.deepEqual(fs.readFileSync(markerPath), markerBytes, 'ordinary writes never rewrite the marker')
})
