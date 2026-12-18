import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { openWriteActor } from '../persistence/write-actor.js'
import { openL0Store, sha256Hex } from '../persistence/l0-store.js'
import { openWriterConnection, openReadOnly } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, readStoreState } from '../persistence/paths.js'
import { createBackup, verifyBackup, listBackups, restoreBackup, recoverInterruptedRestore, restoreJournalPath } from '../persistence/backup.js'

function tmpDir(prefix = 'engram-m1ops-matrix-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }
// Deferred, ordered cleanup: test-level t.after hooks close actors/read connections first;
// this file-level hook then removes every temp dir with Windows retries (never hides leftovers).
const cleanupDirs = new Set()
after(() => {
  const failed = []
  for (const dir of cleanupDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) } catch (error) { if (fs.existsSync(dir)) failed.push(dir + ': ' + error.code) }
  }
  cleanupDirs.clear()
  if (failed.length) throw new Error('m1-ops temp cleanup failed: ' + failed.join(', '))
})
function rm(dir) { cleanupDirs.add(dir) }
function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') }
const backupUrl = pathToFileURL(path.resolve('kernel/persistence/backup.js')).href

async function openHandle(t, dataDir, name) {
  const actor = await openWriteActor({ dataDir, actor: name, actorId: name, allowTestHooks: true })
  const l0 = openL0Store({ dataDir, actor })
  let closed = false
  const close = async () => { if (closed) return; closed = true; try { l0.close() } catch { /* ignore */ } ; try { await actor.close() } catch { /* ignore */ } }
  t.after(async () => { await close() })
  return { actor, l0, close }
}

async function fixture(t, prefix, name = 'm1-ops-matrix') {
  const dataDir = tmpDir(prefix)
  t.after(() => rm(dataDir))
  const bootDb = openWriterConnection(primaryDbPath(dataDir))
  try { migrateDatabase(bootDb, { appliedBy: 'm1-ops-fixture' }) } finally { bootDb.close() }
  writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'gen-' + crypto.randomUUID(), schemaVersion: 1 })
  const handle = await openHandle(t, dataDir, name)
  return { dataDir, ...handle }
}

/** Spawn an external Node process, wait for the env-gated test crash hook, then force-kill its tree. */
async function runCrashChild(t, scriptLines, args, envExtra) {
  const helperDir = tmpDir('engram-m1ops-matrix-script-')
  t.after(() => rm(helperDir))
  const script = path.join(helperDir, 'child.mjs')
  fs.writeFileSync(script, scriptLines.join('\n'))
  const child = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...envExtra } })
  let out = ''; let err = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { err += d })
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  const deadline = Date.now() + 30000
  while (!out.includes('ENGRAM_TEST_CRASH_READY ') && Date.now() < deadline && child.exitCode === null) await new Promise((r) => setTimeout(r, 40))
  if (!out.includes('ENGRAM_TEST_CRASH_READY ')) {
    if (child.exitCode === null) { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']) } catch { /* ignore */ } }
    await exited
    throw new Error('crash child did not reach hook: stdout=' + out + ' stderr=' + err)
  }
  const readyText = out.slice(out.indexOf('ENGRAM_TEST_CRASH_READY ') + 'ENGRAM_TEST_CRASH_READY '.length).split('\n')[0]
  let ready
  try { ready = JSON.parse(readyText) } catch { throw new Error('bad ready line: ' + readyText + ' stderr=' + err) }
  const killed = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8' })
  assert.equal(killed.status, 0, 'taskkill /T /F must succeed (hard kill): ' + killed.stdout + killed.stderr)
  await exited
  return { ready, out, err }
}

test('Gate blocker 1: restore materializes the backup point L0 payload closure after hot->cold->hot + GC; divergent bytes are preserved; verifyAll ok', async (t) => {
  const { dataDir, actor, l0, close } = await fixture(t, 'engram-m1ops-closure-')
  const pageText = '备份点热页：restore must bring back my payload.'
  const page = await l0.putPage(pageText)
  const payload = crypto.randomBytes(777)
  const blob = await l0.putBlob(payload, { kind: 'attachment', mimeType: 'application/octet-stream' })
  const originalBlobRel = blob.pointer.rel_path
  const originalBlobPath = path.join(dataDir, ...originalBlobRel.split('/'))
  const backup = await createBackup({ dataDir, actor, reason: 'closure-chain' })
  // Advance the live store beyond the backup: blob moved hot -> cold -> new hot path, old hot + cold GC'd.
  const archived = await l0.archiveToCold(blob.id)
  const coldPath = path.join(dataDir, ...archived.pointer.rel_path.split('/'))
  const restoredHot = await l0.restoreFromCold(blob.id)
  assert.notEqual(restoredHot.pointer.rel_path, originalBlobRel)
  const gc = await l0.gcOrphans({ dryRun: false })
  assert.ok(Array.isArray(gc.removed) && gc.removed.length > 0)
  assert.equal(fs.existsSync(originalBlobPath), false, 'backup-point hot payload was GC-eligible and removed from live store')
  assert.equal(fs.existsSync(coldPath), false, 'old cold segment was GC-eligible and removed from live store')
  await close()
  // A divergent file at the backup relPath must not be silently trusted or silently discarded.
  fs.mkdirSync(path.dirname(originalBlobPath), { recursive: true })
  fs.writeFileSync(originalBlobPath, Buffer.from('divergent local bytes before restore'))
  const restored = await restoreBackup({ backupDir: backup.backupDir, dataDir })
  assert.equal(restored.ok, true)
  assert.equal(sha256File(path.join(dataDir, 'engram.sqlite3')), backup.manifest.db.sha256)
  assert.equal(sha256File(originalBlobPath), sha256Hex(payload), 'backup-point hot payload was materialized byte-for-byte from the backup')
  const conflict = path.join(restored.quarantineDir, 'l0-conflicts', ...originalBlobRel.split('/'))
  assert.equal(fs.readFileSync(conflict, 'utf8'), 'divergent local bytes before restore')
  const h = await openHandle(t, dataDir, 'after-closure-restore')
  const ptr = h.l0.getPointer(blob.id)
  assert.equal(ptr.rel_path, originalBlobRel)
  assert.equal(ptr.storage_tier, 'hot')
  assert.equal(ptr.status, 'present')
  const read = await h.l0.readVerified(blob.id)
  assert.equal(Buffer.compare(read.raw, payload), 0)
  assert.equal((await h.l0.readVerified(page.id)).text, pageText)
  const all = await h.l0.verifyAll()
  assert.equal(all.ok, true)
  assert.equal(all.checked, 2)
  await h.close()
  assert.equal(verifyBackup(backup.backupDir).ok, true, 'source backup stays independent and unchanged')
})

test('Gate blocker 2: migrated legacy json_text page l0.putPage(same text) dedups idempotently, verifies legacy envelope, and leaves no l0/pages orphan; tamper rejects without orphan', async (t) => {
  const dataDir = tmpDir('engram-m1ops-legacy-page-')
  t.after(() => rm(dataDir))
  const text = '被迁移的旧 GAM 页面：忆痕原文不可伪造。'
  const textBuf = Buffer.from(text, 'utf8')
  const hash = sha256Hex(textBuf)
  const ts = '2026-12-18T00:00:00.000Z'
  const envelope = { v: 1, pageId: 'page_' + hash, sha256: hash, bytes: textBuf.length, tokenCount: 3, sessionId: 'legacy-session', seqFrom: 1, seqTo: 3, sourceVersion: 1, actor: 'legacy', createdAt: ts, text }
  const fileBuf = Buffer.from(JSON.stringify(envelope), 'utf8')
  const fileSha = sha256Hex(fileBuf)
  const rel = 'gam/pages/' + hash.slice(0, 2) + '/' + hash + '.json'
  const legacyPath = path.join(dataDir, ...rel.split('/'))
  fs.mkdirSync(path.dirname(legacyPath), { recursive: true })
  fs.writeFileSync(legacyPath, fileBuf)
  const boot = openWriterConnection(primaryDbPath(dataDir))
  try {
    migrateDatabase(boot, { appliedBy: 'm1-ops-fixture' })
    boot.prepare('INSERT INTO l0_objects(id,kind,hash_algo,content_hash,storage_tier,rel_path,offset,length,encoding,object_hash,raw_bytes,stored_bytes,mime_type,source_ref_json,status,created_at,verified_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run('l0_page_' + hash, 'page', 'sha256', hash, 'hot', rel, null, null, 'json_text', fileSha, textBuf.length, fileBuf.length, 'application/json', JSON.stringify({ pageId: 'page_' + hash, sessionId: 'legacy-session' }), 'present', ts, ts)
  } finally { boot.close() }
  writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'gen-' + crypto.randomUUID(), schemaVersion: 1 })
  const h = await openHandle(t, dataDir, 'legacy-page-dedup')
  const orphanRel = 'l0/pages/' + hash.slice(0, 2) + '/' + hash + '.txt'
  const orphanPath = path.join(dataDir, ...orphanRel.split('/'))
  const first = await h.l0.putPage(text)
  assert.equal(first.created, false)
  assert.equal(first.existing, true)
  assert.equal(first.objectCreated, false)
  assert.equal(first.id, 'l0_page_' + hash)
  assert.equal(first.contentHash, hash)
  assert.equal(first.pointer.encoding, 'json_text')
  assert.equal(first.pointer.rel_path, rel)
  assert.equal(first.pointer.object_hash, fileSha, 'legacy object_hash is the envelope-file hash, not the logical content hash')
  assert.equal(fs.existsSync(orphanPath), false, 'no l0/pages identity orphan after dedup')
  assert.equal(fs.existsSync(path.join(dataDir, 'l0')), false, 'no l0 object directory was created at all')
  const second = await h.l0.putPage(text)
  assert.equal(second.created, false)
  assert.equal(second.objectCreated, false)
  assert.equal(second.id, first.id)
  assert.equal(fs.existsSync(path.join(dataDir, 'l0')), false)
  assert.equal((await h.l0.listPointers({ kind: 'page' })).length, 1)
  assert.equal((await h.l0.readVerified(first.id)).text, text, 'readVerified decodes the legacy json_text envelope and preserves logical content')
  assert.equal((await h.l0.verifyAll()).ok, true)
  assert.equal(fs.readFileSync(legacyPath).equals(fileBuf), true, 'legacy frozen page bytes unchanged')
  // Tampered legacy bytes: same-text put must reject through content verification, still without creating l0/pages orphan.
  const tampered = Buffer.from(fileBuf)
  tampered[tampered.length - 2] = tampered[tampered.length - 2] === 0x20 ? 0x21 : 0x20
  fs.writeFileSync(legacyPath, tampered)
  await assert.rejects(h.l0.putPage(text), (error) => error && error.code === 'L0_HASH_MISMATCH')
  assert.equal(fs.existsSync(orphanPath), false)
  assert.equal(fs.existsSync(path.join(dataDir, 'l0')), false)
  await h.close()
})

test('Backup hard-crash: real killed offline backup leaves only an unpromoted .building dir; old db intact, stale lock reclaimed, retry promotes verified backup', async (t) => {
  const { dataDir, l0, close } = await fixture(t, 'engram-m1ops-backup-crash-')
  const page = await l0.putPage('备份构建期强杀前已提交的页 A。')
  const markerBefore = readStoreState(dataDir)
  await close()
  const { ready } = await runCrashChild(t, [
    'import { createBackup } from ' + JSON.stringify(backupUrl),
    'const dataDir = process.argv[2]',
    'const r = await createBackup({ dataDir, reason: "offline-crash" })',
    'process.stdout.write("RESULT " + JSON.stringify(r) + "\\n")',
  ], [dataDir], { ENGRAM_TEST_CRASH_AT: 'backup.after-snapshot' })
  assert.equal(ready.point, 'backup.after-snapshot')
  assert.ok(ready.backupId)
  const backupsRoot = path.join(dataDir, 'backups')
  const entries = fs.readdirSync(backupsRoot)
  assert.ok(entries.some((n) => n.startsWith('.building-') && n.includes(ready.backupId)), 'killed snapshot stays an unpromoted builder')
  assert.equal(entries.filter((n) => n.startsWith('m1-')).length, 0, 'no promoted backup exists')
  assert.equal(listBackups(dataDir).length, 0)
  assert.equal(fs.existsSync(path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')), true, 'dead builder pid lock remains to be reclaimed')
  // Old live db is untouched/usable (opening read-only must not fabricate a replacement).
  const reader = openReadOnly(primaryDbPath(dataDir))
  try {
    assert.equal(reader.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.ok(reader.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(page.id))
  } finally { reader.close() }
  assert.deepEqual(readStoreState(dataDir), markerBefore)
  // Offline retry reclaims the dead lock, ignores the crashed builder, promotes a complete verified backup.
  const fresh = await createBackup({ dataDir, reason: 'after-crash-retry' })
  assert.equal(fresh.ok, true)
  assert.notEqual(fresh.backupId, ready.backupId)
  assert.equal(verifyBackup(fresh.backupDir).ok, true)
  assert.equal(fresh.manifest.counts.l0_objects, 1)
  assert.equal(listBackups(dataDir).length, 1)
  assert.equal(listBackups(dataDir)[0].backupId, fresh.backupId)
  assert.equal(fs.existsSync(path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')), false)
})

test('Restore hard-crash matrix: external taskkill at every journal phase converges to complete old or backup-point state; recovery/retry idempotent', async (t) => {
  const points = ['restore.after-journal', 'restore.after-staging', 'restore.after-quarantine', 'restore.after-payload', 'restore.after-checkpoint', 'restore.before-install', 'restore.after-install', 'restore.after-marker', 'restore.after-record']
  const rollbackPoints = ['restore.after-journal', 'restore.after-staging', 'restore.after-quarantine', 'restore.after-payload', 'restore.after-checkpoint', 'restore.before-install']
  const expectedPhase = (p) => p.endsWith('after-journal') || p.endsWith('after-staging') || p.endsWith('after-quarantine') || p.endsWith('after-payload') ? 'prepared' : (p.endsWith('after-marker') || p.endsWith('after-record') ? 'installed' : 'checkpointed')
  for (const point of points) {
    await t.test(point, async (st) => {
      const safe = point.replace(/[^a-z.]/g, '-')
      const { dataDir, actor, l0, close } = await fixture(st, 'engram-m1ops-matrix-' + safe + '-', 'matrix-' + safe)
      const textA = '备份点 A：只有它和 blob 应该在恢复后的库里。'
      const pageA = await l0.putPage(textA)
      const payload = crypto.randomBytes(333)
      const blob = await l0.putBlob(payload, { kind: 'attachment' })
      const originalRel = blob.pointer.rel_path
      const originalPath = path.join(dataDir, ...originalRel.split('/'))
      const backup = await createBackup({ dataDir, actor, reason: 'matrix-' + point })
      const backupSha = backup.manifest.db.sha256
      // Move live blob beyond backup point and GC backup-point hot/cold paths.
      const archived = await l0.archiveToCold(blob.id)
      const coldPath = path.join(dataDir, ...archived.pointer.rel_path.split('/'))
      await l0.restoreFromCold(blob.id)
      const gc = await l0.gcOrphans({ dryRun: false })
      assert.ok(Array.isArray(gc.removed) && gc.removed.length > 0)
      assert.equal(fs.existsSync(originalPath), false)
      assert.equal(fs.existsSync(coldPath), false)
      const textB = '备份点之后写入的 B：在完整旧库里必须可见，恢复点只允许丢 B 而绝不能半套。'
      const pageB = await l0.putPage(textB)
      const oldGen = readStoreState(dataDir).generation
      await close()
      const root = primaryDbPath(dataDir)
      const { ready } = await runCrashChild(st, [
        'import { restoreBackup } from ' + JSON.stringify(backupUrl),
        'const [dataDir, backupDir] = process.argv.slice(2)',
        'const r = await restoreBackup({ backupDir, dataDir })',
        'process.stdout.write("RESULT " + JSON.stringify(r) + "\\n")',
      ], [dataDir, backup.backupDir], { ENGRAM_TEST_CRASH_AT: point })
      assert.equal(ready.point, point)
      const jp = restoreJournalPath(dataDir)
      assert.equal(fs.existsSync(jp), true, 'killed child left durable restore journal')
      const journal = JSON.parse(fs.readFileSync(jp, 'utf8'))
      assert.equal(journal.restoreId, ready.restoreId)
      assert.equal(journal.phase, expectedPhase(point))
      assert.equal(journal.newGeneration, 'restored-' + backup.manifest.backupId + '-' + journal.newGeneration.split('-').pop())
      const staging = path.join(dataDir, journal.stagingName)
      if (['restore.after-staging', 'restore.after-quarantine', 'restore.after-payload', 'restore.after-checkpoint', 'restore.before-install'].includes(point)) assert.equal(fs.existsSync(staging), true, 'staged snapshot exists while old root not yet replaced')
      if (['restore.after-install', 'restore.after-marker', 'restore.after-record'].includes(point)) assert.equal(fs.existsSync(staging), false, 'staged file was atomically renamed into root')
      // The dead child's writer lock is stale and must be reclaimed by recovery/retry.
      assert.equal(fs.existsSync(path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')), true)
      const forensicDir = path.join(dataDir, 'forensics', journal.restoreId)
      if (!['restore.after-journal', 'restore.after-staging'].includes(point)) {
        assert.ok(journal.quarantinedFiles.some((f) => f.name === 'engram.sqlite3'), 'old db was captured as forensic evidence before any destructive step')
        for (const entry of journal.quarantinedFiles) {
          const file = path.join(forensicDir, entry.name)
          assert.equal(fs.statSync(file).size, entry.bytes)
          assert.equal(sha256File(file), entry.sha256)
        }
      }
      // Retry restoreBackup for staging/installed windows; direct recovery for the rest.
      let rec; let rolledForward = false; let retryKind = null
      if (point === 'restore.after-staging') {
        rec = await restoreBackup({ backupDir: backup.backupDir, dataDir })
        assert.equal(rec.ok, true); assert.equal(rec.recoveredFromJournal, undefined); retryKind = 'fresh-after-rollback'; rolledForward = true
      } else if (point === 'restore.after-install') {
        rec = await restoreBackup({ backupDir: backup.backupDir, dataDir })
        assert.equal(rec.ok, true); assert.equal(rec.recoveredFromJournal, true); retryKind = 'rolled-forward'; rolledForward = true
      } else {
        rec = recoverInterruptedRestore(dataDir)
        assert.equal(rec.recovered, true)
        if (rollbackPoints.includes(point)) {
          assert.equal(rec.action, 'rolled-back-old')
          assert.equal(rec.reason, point === 'restore.after-journal' || point === 'restore.after-staging' ? 'prepared-before-install' : (['restore.after-quarantine', 'restore.after-payload'].includes(point) ? 'prepared-before-install' : 'checkpointed-before-install'))
          assert.equal(rec.journalRemoved, true)
          assert.equal(rec.generation, oldGen)
        } else {
          assert.equal(rec.action, 'rolled-forward')
          rolledForward = true
          assert.equal(rec.result.recoveredFromJournal, true)
        }
      }
      assert.equal(fs.existsSync(jp), false, 'journal retired after convergence')
      assert.equal(fs.existsSync(staging), false, 'no restore staging remains after convergence')
      assert.equal(fs.existsSync(path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')), false, 'offline recovery/retry released its lock')
      // Second recovery call is a pure no-op fast path.
      assert.deepEqual(recoverInterruptedRestore(dataDir), { recovered: false, action: 'none' })
      const result = rolledForward ? (rec.result || rec) : null
      if (!rolledForward) {
        // Old complete state: A + B committed before restore; marker generation unchanged.
        assert.equal(readStoreState(dataDir).generation, oldGen)
        const reader = openReadOnly(root)
        try {
          assert.equal(reader.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
          assert.ok(reader.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(pageA.id))
          assert.ok(reader.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(pageB.id), 'old state retains post-backup B')
          assert.ok(reader.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(blob.id))
        } finally { reader.close() }
      } else {
        // Backup point state: verified snapshot bytes, A + blob only, marker + external record agree.
        assert.equal(result.dbSha256, backupSha)
        assert.equal(sha256File(root), backupSha)
        if (retryKind === 'fresh-after-rollback') assert.notEqual(result.restoreId, journal.restoreId, 'fresh retry rolled back staged old state then ran a new restore with its own id')
        else assert.equal(result.generation, journal.newGeneration)
        assert.equal(result.previousGeneration, oldGen)
        const effectiveRestoreId = retryKind === 'fresh-after-rollback' ? result.restoreId : journal.restoreId
        assert.match(result.acceptedLoss, /no PITR/)
        const marker = readStoreState(dataDir)
        assert.equal(marker.backend, 'sqlite')
        assert.equal(marker.generation, result.generation)
        assert.equal(marker.restoredFrom.restoreId, effectiveRestoreId)
        assert.equal(marker.restoredFrom.backupId, backup.manifest.backupId)
        assert.equal(fs.existsSync(path.join(dataDir, 'engram.sqlite3-wal')), false)
        assert.equal(fs.existsSync(path.join(dataDir, 'engram.sqlite3-shm')), false)
        assert.equal(fs.existsSync(result.recordPath), true, 'external restore record exists')
        const record = JSON.parse(fs.readFileSync(result.recordPath, 'utf8'))
        assert.equal(record.action, 'restore')
        assert.equal(record.restoreId, effectiveRestoreId)
        assert.equal(record.restoredDbSha256, backupSha)
        assert.equal(record.generation, result.generation)
        if (result.recoveredFromJournal === true) assert.equal(record.recoveredFromJournal, true)
        const evidenceDir = retryKind === 'fresh-after-rollback' ? result.quarantineDir : forensicDir
        assert.equal(fs.existsSync(path.join(evidenceDir, 'engram.sqlite3')), true, 'forensic old db preserved by the restore that replaced it')
      }
      // A fresh actor opens whichever complete state converged; L0 closure verifies.
      const h = await openHandle(st, dataDir, 'after-' + safe)
      const all = await h.l0.verifyAll()
      assert.equal(all.ok, true, 'L0 verifyAll after convergence: ' + JSON.stringify(all))
      if (!rolledForward) {
        assert.equal(all.checked, 3)
        assert.equal((await h.l0.readVerified(pageA.id)).text, textA)
        assert.equal((await h.l0.readVerified(pageB.id)).text, textB)
      } else {
        assert.equal(all.checked, 2, 'only backup-point rows exist')
        assert.equal(h.l0.getPointer(pageB.id), null, 'post-backup B is absent from restored snapshot')
        assert.equal((await h.l0.readVerified(pageA.id)).text, textA)
        const blobRead = await h.l0.readVerified(blob.id)
        assert.equal(Buffer.compare(blobRead.raw, payload), 0, 'backup-point hot blob was materialized from backup manifest payload')
        assert.equal(h.l0.getPointer(blob.id).rel_path, originalRel)
        assert.equal(fs.existsSync(originalPath), true)
      }
      await h.close()
      assert.equal(verifyBackup(backup.backupDir).ok, true, 'backup remains unchanged and independent after crash recovery')
    })
  }
})
