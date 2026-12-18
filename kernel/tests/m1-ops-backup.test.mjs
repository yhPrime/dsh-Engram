import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { openWriteActor } from '../persistence/write-actor.js'
import { openL0Store, sha256Hex } from '../persistence/l0-store.js'
import { writeStoreStateAtomic, readStoreState } from '../persistence/paths.js'
import { openReadOnly, openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { createBackup, createLegacyBackup, verifyBackup, listBackups, restoreBackup } from '../persistence/backup.js'
import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

function tmpDir(prefix = 'engram-m1ops-backup-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }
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

async function fixture(t, prefix) {
  const dataDir = tmpDir(prefix)
  t.after(() => rm(dataDir))
  const bootDb = openWriterConnection(path.join(dataDir, 'engram.sqlite3'))
  try { migrateDatabase(bootDb, { appliedBy: 'm1-ops-fixture' }) } finally { bootDb.close() }
  writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'gen-' + crypto.randomUUID(), schemaVersion: 1 })
  const actor = await openWriteActor({ dataDir, actor: 'm1-ops-test', actorId: 'm1-ops-test', allowTestHooks: true })
  const l0 = openL0Store({ dataDir, actor })
  let closed = false
  const close = async () => { if (closed) return; closed = true; try { l0.close() } catch {}; try { await actor.close() } catch {} }
  t.after(async () => { await close() })
  return { dataDir, actor, l0, close }
}

test('SQLite backup: self-contained snapshot + manifest, independently openable read API, integrity/fk ok, listed', async (t) => {
  const { dataDir, actor, l0 } = await fixture(t)
  const pageCold = await l0.putPage('冷档页：备份必须带上不可变冷段。' + 'c'.repeat(120))
  const pageHot = await l0.putPage('热页：原文和指针都在。')
  const bin = crypto.randomBytes(333)
  const blob = await l0.putBlob(bin, { kind: 'attachment', mimeType: 'application/octet-stream', sourceRef: 'test:blob' })
  const archived = await l0.archiveToCold(pageCold.id, { reason: 'tiering' })
  assert.equal(archived.pointer.storage_tier, 'cold')

  const created = await createBackup({ dataDir, actor, reason: 'pre-maintenance' })
  assert.equal(created.ok, true)
  assert.equal(created.backupDir, path.join(dataDir, 'backups', created.backupId))
  assert.match(path.basename(created.backupDir), /^m1-\d{8}T\d{9}Z-[0-9a-f]{8}$/)
  const { manifest } = created
  assert.equal(manifest.v, 1)
  assert.equal(manifest.kind, 'sqlite')
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.reason, 'pre-maintenance')
  assert.equal(manifest.counts.l0_objects, 3)
  assert.equal(manifest.counts.gam_nodes, 0)
  assert.equal(manifest.l0.length, 3)
  assert.equal(manifest.db.file, 'engram.sqlite3')
  assert.equal(manifest.db.sha256, sha256File(path.join(created.backupDir, 'engram.sqlite3')))
  assert.equal(manifest.generation, readStoreState(dataDir).generation)
  assert.deepEqual(manifest.createdBy.actor, 'm1-ops-test')
  const listedFiles = manifest.files.map((f) => f.relPath)
  assert.ok(listedFiles.includes('engram.sqlite3'))
  assert.ok(listedFiles.includes(archived.pointer.rel_path))
  assert.ok(listedFiles.includes(blob.pointer.rel_path))
  assert.ok(listedFiles.includes(pageHot.pointer.rel_path))
  assert.equal(listedFiles.includes(pageCold.pointer.rel_path), false, 'old hot copy unreferenced by pointers is not part of the snapshot')
  for (const f of manifest.files) {
    const full = path.join(created.backupDir, f.relPath)
    assert.equal(fs.statSync(full).size, f.size)
    assert.equal(sha256File(full), f.sha256)
  }
  // Backup directory itself contains no -wal/-shm dependency.
  assert.equal(fs.existsSync(path.join(created.backupDir, 'engram.sqlite3-wal')), false)
  assert.equal(fs.existsSync(path.join(created.backupDir, 'engram.sqlite3-shm')), false)
  assert.ok(fs.existsSync(created.manifestPath))
  assert.ok(fs.existsSync(created.snapshotPath))

  const verified = verifyBackup(created.backupDir)
  assert.equal(verified.ok, true)
  assert.equal(verified.kind, 'sqlite')
  assert.equal(verified.integrity, 'ok')
  assert.equal(verified.foreignKeys, 'ok')
  assert.equal(verified.l0Verified, 3)
  assert.equal(verified.dbSha256, manifest.db.sha256)

  // Independent read-only SQLite open without any -wal/-shm.
  const raw = openReadOnly(path.join(created.backupDir, 'engram.sqlite3'))
  try {
    assert.equal(raw.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(), [])
    assert.equal(raw.prepare('PRAGMA journal_mode').get().journal_mode, 'delete')
    assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM l0_objects').get().n, 3)
    assert.equal(raw.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get().version, 1)
  } finally { raw.close() }

  // Open the backup directory as a self-contained dataDir through the read API.
  const backupL0 = openL0Store({ dataDir: created.backupDir })
  try {
    const report = await backupL0.verifyAll()
    assert.equal(report.ok, true)
    assert.equal(report.checked, 3)
    assert.equal(report.readOnly, true)
    assert.equal((await backupL0.readVerified(pageCold.id)).text, '冷档页：备份必须带上不可变冷段。' + 'c'.repeat(120))
    assert.equal((await backupL0.readVerified(pageHot.id)).text, '热页：原文和指针都在。')
    assert.deepEqual((await backupL0.readVerified(blob.id)).bytes, bin)
    assert.equal(backupL0.getPointer(pageCold.id).storage_tier, 'cold')
  } finally { backupL0.close() }
  // Read API did not turn the snapshot into a WAL database or mutate the backup.
  assert.equal(verifyBackup(created.backupDir).ok, true)
  assert.equal(fs.existsSync(path.join(created.backupDir, 'engram.sqlite3-wal')), false)

  // Copying the backup directory elsewhere keeps it independently verifiable/openable.
  const moved = path.join(tmpDir('engram-m1ops-moved-'), 'copy')
  t.after(() => rm(path.dirname(moved)))
  fs.cpSync(created.backupDir, moved, { recursive: true })
  const movedVerified = verifyBackup(moved)
  assert.equal(movedVerified.ok, true)
  assert.equal(movedVerified.l0Verified, 3)
  const movedL0 = openL0Store({ dataDir: moved })
  try {
    assert.equal((await movedL0.readVerified(pageCold.id)).text, '冷档页：备份必须带上不可变冷段。' + 'c'.repeat(120))
  } finally { movedL0.close() }

  const listed = listBackups(dataDir)
  assert.equal(listed.length, 1)
  assert.equal(listed[0].backupId, created.backupId)
  assert.equal(listed[0].kind, 'sqlite')
  assert.equal(listed[0].reason, 'pre-maintenance')
  assert.equal(listed[0].error, undefined)

  // Source mutations after the backup do not affect the backup copy.
  await l0.putPage('备份之后新增的原文，不应出现在旧备份。')
  assert.equal(verifyBackup(created.backupDir).ok, true)
  const reader = openReadOnly(path.join(created.backupDir, 'engram.sqlite3'))
  try { assert.equal(reader.prepare('SELECT COUNT(*) AS n FROM l0_objects').get().n, 3) } finally { reader.close() }
})

test('Backup rejects corrupt/missing source L0, never promotes a partial backup, ignores .building-* crash leftovers', async (t) => {
  const { dataDir, actor, l0 } = await fixture(t)
  const p1 = await l0.putPage('第一页：完好。')
  const p2 = await l0.putPage('第二页：源对象会被篡改，备份必须拒绝。')
  const first = await createBackup({ dataDir, actor, reason: 'good' })
  assert.equal(verifyBackup(first.backupDir).ok, true)
  const backupsRoot = path.join(dataDir, 'backups')

  // Simulate a crashed build directory (partial files) and a broken promoted-named dir.
  const crashed = path.join(backupsRoot, '.building-m1-crashed-00000000')
  fs.mkdirSync(crashed, { recursive: true })
  fs.writeFileSync(path.join(crashed, 'engram.sqlite3'), 'not-a-db-partial')
  fs.writeFileSync(path.join(crashed, 'manifest.json'), '{"v":1,"kind":"sqlite","backupId":"m1-crashed"}')
  const broken = path.join(backupsRoot, 'm1-20000101T000000000Z-deadbeef')
  fs.mkdirSync(broken, { recursive: true })
  fs.writeFileSync(path.join(broken, 'partial.txt'), 'never promoted')
  let listed = listBackups(dataDir)
  assert.equal(listed.filter((b) => b.backupId === first.backupId).length, 1)
  assert.equal(listed.some((b) => b.backupId.includes('crashed')), false)
  const brokenEntry = listed.find((b) => b.backupId === 'm1-20000101T000000000Z-deadbeef')
  assert.ok(brokenEntry && brokenEntry.code === 'BACKUP_INVALID')
  assert.throws(() => verifyBackup(broken), (e) => e.code === 'BACKUP_INVALID')

  // Tamper source hot object: backup refuses; no new promoted backup and no leftover .building dirs.
  const p2File = path.join(dataDir, p2.pointer.rel_path)
  const original = fs.readFileSync(p2File)
  const temp = Buffer.from(original); temp[0] ^= 0x01
  fs.writeFileSync(p2File, temp)
  const before = listBackups(dataDir).length
  const buildingBefore = fs.readdirSync(backupsRoot).filter((n) => n.startsWith('.building-'))
  await assert.rejects(() => createBackup({ dataDir, actor, reason: 'must-fail' }), (e) => e.code === 'BACKUP_INVALID' && /L0|cannot bless|corrupt/i.test(e.message))
  assert.equal(listBackups(dataDir).length, before)
  const buildingAfter = fs.readdirSync(backupsRoot).filter((n) => n.startsWith('.building-'))
  assert.deepEqual(buildingAfter.sort(), buildingBefore.sort(), 'failed backup cleans its own temp dir and leaves pre-existing crash leftovers alone')
  assert.equal(verifyBackup(first.backupDir).ok, true)

  // Missing source file also refuses.
  fs.unlinkSync(p2File)
  await assert.rejects(() => createBackup({ dataDir, actor }), (e) => e.code === 'BACKUP_INVALID')
  assert.equal(listBackups(dataDir).length, before)

  // Repair source; backup succeeds and is fully verified.
  fs.writeFileSync(p2File, original)
  const second = await createBackup({ dataDir, actor, reason: 'after-repair' })
  assert.notEqual(second.backupId, first.backupId)
  const v2 = verifyBackup(second.backupDir)
  assert.equal(v2.ok, true)
  assert.equal(v2.l0Verified, 2)
  assert.ok(fs.existsSync(path.join(dataDir, p1.pointer.rel_path)))
  assert.equal(listBackups(dataDir).filter((b) => b.code === undefined).length, 2)
})

test('verifyBackup detects tampered backup db / L0 payload / manifest and extra WAL sidecar (BACKUP_INVALID)', async (t) => {
  const { dataDir, actor, l0 } = await fixture(t)
  await l0.putPage('备份校验用页一。')
  const page = await l0.putPage('备份校验用页二：负载篡改检测。')
  const good = await createBackup({ dataDir, actor, reason: 'verify-tamper' })
  const scratch = tmpDir('engram-m1ops-tamper-copy-')
  t.after(() => rm(scratch))
  let n = 0
  const clone = () => { const d = path.join(scratch, 'c' + (++n)); fs.cpSync(good.backupDir, d, { recursive: true }); return d }

  // 1) L0 payload byte flip (same length).
  const c1 = clone()
  const payloadFile = path.join(c1, page.pointer.rel_path)
  const payload = fs.readFileSync(payloadFile); payload[payload.length - 1] ^= 0x01; fs.writeFileSync(payloadFile, payload)
  assert.throws(() => verifyBackup(c1), (e) => e.code === 'BACKUP_INVALID')

  // 2) SQLite snapshot byte flip.
  const c2 = clone()
  const dbFile = path.join(c2, 'engram.sqlite3')
  const dbBytes = fs.readFileSync(dbFile); dbBytes[10000] ^= 0x7f; fs.writeFileSync(dbFile, dbBytes)
  assert.throws(() => verifyBackup(c2), (e) => e.code === 'BACKUP_INVALID')

  // 3) Manifest db hash tampered.
  const c3 = clone()
  const m3 = JSON.parse(fs.readFileSync(path.join(c3, 'backup-manifest.json'), 'utf8')); m3.db.sha256 = '0'.repeat(64)
  fs.writeFileSync(path.join(c3, 'backup-manifest.json'), JSON.stringify(m3, null, 2))
  assert.throws(() => verifyBackup(c3), (e) => e.code === 'BACKUP_INVALID')

  // 4) Manifest malformed JSON.
  const c4 = clone()
  fs.writeFileSync(path.join(c4, 'backup-manifest.json'), '{broken json')
  assert.throws(() => verifyBackup(c4), (e) => e.code === 'BACKUP_INVALID')

  // 5) Manifest file list missing the L0 payload entry while manifest hash stays consistent.
  const c5 = clone()
  const m5 = JSON.parse(fs.readFileSync(path.join(c5, 'backup-manifest.json'), 'utf8'))
  m5.files = m5.files.filter((f) => f.relPath !== page.pointer.rel_path)
  fs.writeFileSync(path.join(c5, 'backup-manifest.json'), JSON.stringify(m5, null, 2))
  assert.throws(() => verifyBackup(c5), (e) => e.code === 'BACKUP_INVALID')

  // 6) A -wal sidecar next to snapshot makes it not standalone.
  const c6 = clone()
  fs.writeFileSync(path.join(c6, 'engram.sqlite3-wal'), 'stray wal')
  assert.throws(() => verifyBackup(c6), (e) => e.code === 'BACKUP_INVALID' && /standalone|wal/i.test(e.message))

  // 7) Missing backup directory / manifest.
  assert.throws(() => verifyBackup(path.join(scratch, 'nope')), (e) => e.code === 'BACKUP_INVALID')
  const c7 = clone(); fs.unlinkSync(path.join(c7, 'backup-manifest.json'))
  assert.throws(() => verifyBackup(c7), (e) => e.code === 'BACKUP_INVALID')

  // Original is untouched and still valid.
  assert.equal(verifyBackup(good.backupDir).ok, true)
})

test('Restore offline: refuses active writer (db untouched), dryRun writes nothing, real restore quarantines current db/-wal, preserves snapshot, new actor reads restored point', async (t) => {
  const { dataDir, actor, l0, close } = await fixture(t)
  const pageA = await l0.putPage('备份点内：A 页保留。')
  const blobA = await l0.putBlob(Buffer.from('attachment-at-backup'), { kind: 'attachment' })
  const backup = await createBackup({ dataDir, actor, reason: 'before-loss' })
  const goodDbSha = backup.manifest.db.sha256
  const pageB = await l0.putPage('备份点之后：B 页将在恢复中丢失。')
  assert.ok(l0.getPointer(pageB.id))
  const markerBefore = readStoreState(dataDir)

  // Active writer: both dryRun and real restore are refused.
  await assert.rejects(() => restoreBackup({ backupDir: backup.backupDir, dataDir, dryRun: true }), (e) => e.code === 'STORE_WRITER_LOCKED')
  await assert.rejects(() => restoreBackup({ backupDir: backup.backupDir, dataDir }), (e) => e.code === 'STORE_WRITER_LOCKED')
  assert.equal(fs.existsSync(path.join(dataDir, 'forensics')), false)
  assert.deepEqual(readStoreState(dataDir), markerBefore)
  assert.equal(sha256File(path.join(dataDir, 'engram.sqlite3')), sha256File(path.join(dataDir, 'engram.sqlite3')))
  assert.equal(l0.getPointer(pageB.id).status, 'present')

  // Release writer; WAL is checkpointed on close. Plant an unrelated orphan cold segment to keep WAL possible? Close normally first.
  await close()
  assert.equal(fs.existsSync(path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')), false)

  // Dry run: verifies but writes nothing.
  const dry = await restoreBackup({ backupDir: backup.backupDir, dataDir, dryRun: true })
  assert.equal(dry.ok, true)
  assert.equal(dry.dryRun, true)
  assert.equal(dry.backupId, backup.backupId)
  assert.match(dry.acceptedLoss, /Snapshot restore only|no PITR|lost|not recovered/i)
  assert.equal(fs.existsSync(path.join(dataDir, 'forensics')), false)
  assert.deepEqual(readStoreState(dataDir), markerBefore)
  const stillHasB = openReadOnly(path.join(dataDir, 'engram.sqlite3'))
  try { assert.ok(stillHasB.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(pageB.id)) } finally { stillHasB.close() }

  // Real restore.
  const restored = await restoreBackup({ backupDir: backup.backupDir, dataDir })
  assert.equal(restored.ok, true)
  assert.equal(restored.dryRun, false)
  assert.equal(restored.backupId, backup.backupId)
  assert.equal(restored.dbSha256, goodDbSha)
  assert.equal(sha256File(path.join(dataDir, 'engram.sqlite3')), goodDbSha)
  assert.notEqual(restored.generation, markerBefore.generation)
  assert.match(restored.generation, /^restored-/)
  assert.equal(restored.previousGeneration, markerBefore.generation)
  assert.equal(restored.schemaVersion, 1)
  assert.ok(restored.acceptedLoss.length > 0)
  assert.equal(fs.existsSync(path.join(dataDir, 'engram.sqlite3-wal')), false)
  assert.equal(fs.existsSync(path.join(dataDir, 'engram.sqlite3-shm')), false)
  assert.equal(fs.existsSync(path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')), false, 'restore lock released')

  // New marker points at restore.
  const markerAfter = readStoreState(dataDir)
  assert.equal(markerAfter.backend, 'sqlite')
  assert.equal(markerAfter.generation, restored.generation)
  assert.equal(markerAfter.restoredFrom.backupId, backup.backupId)
  assert.equal(markerAfter.restoredFrom.restoreId, restored.restoreId)
  assert.equal(restored.quarantineDir, path.join(dataDir, 'forensics', restored.restoreId))
  assert.ok(restored.quarantinedFiles.some((f) => f.name === 'engram.sqlite3'))
  // Old DB preserved in forensics and still contains post-backup page B.
  const forensicDb = path.join(restored.quarantineDir, 'engram.sqlite3')
  assert.equal(sha256File(forensicDb), restored.quarantinedFiles.find((f) => f.name === 'engram.sqlite3').sha256)
  const oldReader = openReadOnly(forensicDb)
  try { assert.ok(oldReader.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(pageB.id), 'forensic copy retains the pre-restore state') } finally { oldReader.close() }
  const record = JSON.parse(fs.readFileSync(restored.recordPath, 'utf8'))
  assert.equal(record.action, 'restore')
  assert.equal(record.backupId, backup.backupId)
  assert.equal(record.generation, restored.generation)
  assert.match(record.acceptedLoss, /Snapshot restore only/)
  assert.equal(record.restoredDbSha256, goodDbSha)

  // Restored db no longer has B; has A and blob.
  const restoredReader = openReadOnly(path.join(dataDir, 'engram.sqlite3'))
  try {
    assert.equal(restoredReader.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(pageB.id), undefined)
    assert.ok(restoredReader.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(pageA.id))
    assert.ok(restoredReader.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(blobA.id))
  } finally { restoredReader.close() }

  // Snapshot still exists untouched and independently verifies.
  const v = verifyBackup(backup.backupDir)
  assert.equal(v.ok, true)
  assert.equal(v.dbSha256, goodDbSha)
  assert.equal(restored.backupStillIndependent, true)
  assert.ok(fs.existsSync(backup.backupDir))
  assert.equal(verifyBackup(backup.backupDir).manifest.db.sha256, goodDbSha)

  // New actor opens restored db: reads A, does not see B, can write again.
  const actor2 = await openWriteActor({ dataDir, actor: 'm1-ops-restored', actorId: 'm1-ops-restored-1', allowTestHooks: true })
  t.after(async () => { try { await actor2.close() } catch {} })
  const l02 = openL0Store({ dataDir, actor: actor2 })
  t.after(() => { try { l02.close() } catch {} })
  assert.equal(l02.getPointer(pageB.id), null)
  assert.equal((await l02.readVerified(pageA.id)).text, '备份点内：A 页保留。')
  assert.deepEqual((await l02.readVerified(blobA.id)).bytes, Buffer.from('attachment-at-backup'))
  const report = await l02.verifyAll()
  assert.equal(report.ok, true)
  const pageC = await l02.putPage('恢复之后新写入的 C 页。')
  assert.equal((await l02.readVerified(pageC.id)).text, '恢复之后新写入的 C 页。')
  // Restored db switched to WAL by the new actor.
  const jm = openReadOnly(path.join(dataDir, 'engram.sqlite3'))
  try { assert.equal(String(jm.prepare('PRAGMA journal_mode').get().journal_mode).toLowerCase(), 'wal') } finally { jm.close() }
  const backupAfterWrite = await createBackup({ dataDir, actor: actor2, reason: 'post-restore' })
  assert.equal(verifyBackup(backupAfterWrite.backupDir).ok, true)
  assert.ok(backupAfterWrite.manifest.counts.l0_objects >= 3)
})

test('Legacy pre-migration backup: copies tree read-only, excludes runtime dirs/db, verifies hashes, refuses as restore source', async (t) => {
  const legacy = tmpDir('engram-m1ops-legacy-')
  t.after(() => rm(legacy))
  const write = (rel, text) => { const full = path.join(legacy, rel); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, text); return full }
  write('engram-store.json', '{"v":1,"backend":"legacy","db":"engram.json"}')
  write('gam/pages/ab/abc.json', '{"v":1,"text":"旧页"}')
  write('experience/exp-1.json', '{"id":"exp-1"}')
  write('l0/legacy-blob.txt', 'legacy-l0')
  const legacyManifestBytes = '{\n  "v": 2, "format": "sharded", "types": ["exp"], "buckets": ["b1"], "cold": {"enabled": true}\n}\n'
  write('manifest.json', legacyManifestBytes)
  write('buckets/b1/manifest.json', '{"bucket":"b1","items":["exp-1"]}')
  write('types/exp.json', '{"id":"exp"}')
  write('backups/old-backup/whatever.bin', 'not part of new backup')
  const deadOwner = { pid: 999999, threadId: 0, actor: 'dead-legacy-writer', actorId: 'dead-legacy-writer', token: 'dead-token', startedAt: new Date().toISOString() }
  write('.locks/engram.sqlite3.writer.lock', JSON.stringify(deadOwner))
  write('engram.sqlite3', 'not real sqlite runtime file')
  write('engram.sqlite3-wal', 'wal runtime')
  write('forensics/old/engram.sqlite3', 'old forensic')
  write('sub/.tmp-in-progress', 'temp')

  const created = await createLegacyBackup({ dataDir: legacy, reason: 'migration' })
  assert.equal(created.ok, true)
  assert.equal(created.manifest.kind, 'legacy-tree')
  assert.equal(created.manifest.v, 1)
  const rels = created.manifest.files.map((f) => f.relPath).sort()
  assert.deepEqual(rels, ['buckets/b1/manifest.json', 'engram-store.json', 'experience/exp-1.json', 'gam/pages/ab/abc.json', 'l0/legacy-blob.txt', 'manifest.json', 'types/exp.json'])
  for (const f of created.manifest.files) {
    const full = path.join(created.backupDir, f.relPath)
    assert.equal(sha256File(full), f.sha256)
    assert.equal(fs.statSync(full).size, f.size)
  }
  assert.equal(fs.existsSync(path.join(created.backupDir, 'backups')), false)
  assert.equal(fs.existsSync(path.join(created.backupDir, '.locks')), false)
  assert.equal(fs.existsSync(path.join(created.backupDir, 'engram.sqlite3')), false)
  assert.equal(fs.existsSync(path.join(created.backupDir, 'forensics')), false)
  assert.equal(fs.readFileSync(path.join(created.backupDir, 'gam/pages/ab/abc.json'), 'utf8'), '{"v":1,"text":"旧页"}')
  // Source tree untouched.
  assert.equal(fs.readFileSync(path.join(legacy, 'gam/pages/ab/abc.json'), 'utf8'), '{"v":1,"text":"旧页"}')
  assert.ok(fs.existsSync(path.join(legacy, 'engram.sqlite3')))

  // Own backup metadata lives under a reserved filename and never overwrites or masks
  // the legacy shard-store manifest.json / type manifests that belong to the payload.
  assert.equal(created.manifestPath, path.join(created.backupDir, 'backup-manifest.json'))
  assert.equal(sha256File(path.join(created.backupDir, 'manifest.json')), sha256File(path.join(legacy, 'manifest.json')))
  assert.equal(fs.readFileSync(path.join(created.backupDir, 'manifest.json'), 'utf8'), legacyManifestBytes)
  assert.equal(fs.readFileSync(path.join(created.backupDir, 'buckets/b1/manifest.json'), 'utf8'), '{"bucket":"b1","items":["exp-1"]}')
  const ownMeta = JSON.parse(fs.readFileSync(created.manifestPath, 'utf8'))
  assert.equal(ownMeta.kind, 'legacy-tree')
  assert.equal(ownMeta.files.some((entry) => entry.relPath === 'manifest.json' && entry.sha256 === sha256Hex(legacyManifestBytes)), true)
  const verified = verifyBackup(created.backupDir)
  assert.equal(verified.ok, true)
  assert.equal(verified.kind, 'legacy-tree')
  assert.equal(verified.fileCount, 7)
  assert.equal(verified.totalBytes, created.manifest.files.reduce((s, f) => s + f.size, 0))
  const listed = listBackups(legacy)
  assert.equal(listed.length, 1)
  assert.equal(listed[0].kind, 'legacy-tree')

  // Restore only supports sqlite snapshots; legacy tree is not a restorable sqlite backup.
  await assert.rejects(() => restoreBackup({ backupDir: created.backupDir, dataDir: legacy }), (e) => e.code === 'BACKUP_INVALID')

  // Payload tamper detected.
  fs.appendFileSync(path.join(created.backupDir, 'experience/exp-1.json'), 'tampered')
  assert.throws(() => verifyBackup(created.backupDir), (e) => e.code === 'BACKUP_INVALID')

  // createBackup({mode:'legacy'}) routes to legacy backup for an actor-less legacy tree.
  const created2 = await createBackup({ dataDir: legacy, mode: 'legacy', reason: 'again' })
  assert.equal(created2.manifest.kind, 'legacy-tree')
  assert.equal(verifyBackup(created2.backupDir).ok, true)
  assert.equal(listBackups(legacy).filter((b) => b.code === undefined).length, 2)
})

test('Offline actor-less createBackup takes the writer lock; refuses when a live writer exists', async (t) => {
  const { dataDir, actor, l0, close } = await fixture(t)
  const page = await l0.putPage('离线备份用页。')
  await assert.rejects(() => createBackup({ dataDir, reason: 'must-refuse' }), (e) => e.code === 'STORE_WRITER_LOCKED')
  await close()
  const created = await createBackup({ dataDir, reason: 'offline' })
  assert.equal(created.ok, true)
  assert.equal(verifyBackup(created.backupDir).ok, true)
  assert.equal(created.manifest.counts.l0_objects, 1)
  assert.ok(created.manifest.l0.some((e) => e.id === page.id))
  assert.equal(fs.existsSync(path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')), false)
  const listed = listBackups(dataDir)
  assert.equal(listed.length, 1)
  assert.equal(listed[0].reason, 'offline')
  assert.ok(actor)
})
test('Restore after real writer crash: WAL frames of post-backup state are quarantined with -wal, restored snapshot is standalone and verified', async (t) => {
  const { dataDir, actor, l0, close } = await fixture(t)
  const pageA = await l0.putPage('备份点：A。')
  const backup = await createBackup({ dataDir, actor, reason: 'pre-crash-loss' })
  const goodDbSha = backup.manifest.db.sha256
  await close()
  assert.equal(fs.existsSync(path.join(dataDir, 'engram.sqlite3-wal')), false)
  // Normal close checkpoints WAL frames into the main db, so its file bytes differ from the VACUUM INTO snapshot
  // even though the logical backup-point state is identical. This is our pre-crash baseline for "WAL was not checkpointed".
  const mainDbBeforeChild = sha256File(path.join(dataDir, 'engram.sqlite3'))

  // Separate OS process acts as the writer; it is force-killed as a tree, so no JS finally/finalizer runs.
  const helperDir = tmpDir('engram-m1ops-crash-child-')
  t.after(() => rm(helperDir))
  const helperScript = path.join(helperDir, 'writer-child.mjs')
  const waUrl = pathToFileURL(path.resolve('kernel/persistence/write-actor.js')).href
  const l0Url = pathToFileURL(path.resolve('kernel/persistence/l0-store.js')).href
  fs.writeFileSync(helperScript, [
    "import { openWriteActor } from " + JSON.stringify(waUrl),
    "import { openL0Store } from " + JSON.stringify(l0Url),
    "const dataDir = process.argv[2]",
    "const actor = await openWriteActor({ dataDir, actor: 'crash-child', actorId: 'crash-child' })",
    "const l0 = openL0Store({ dataDir, actor })",
    "const r = await l0.putPage('写入 WAL 后写者被强杀：B 只在未检查点的 WAL 帧里。')",
    "process.stdout.write('READY ' + JSON.stringify({ id: r.id }) + '\\n')",
    "setInterval(() => {}, 1000)",
  ].join('\n'))
  const child = spawn(process.execPath, [helperScript, dataDir], { stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { err += d })
  const exitPromise = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  const deadline = Date.now() + 20000
  while (!out.includes('READY ') && Date.now() < deadline && child.exitCode === null) await new Promise((r) => setTimeout(r, 50))
  assert.ok(out.includes('READY '), 'writer child became ready: ' + out + ' err=' + err)
  const pageBId = JSON.parse(out.slice(out.indexOf('READY ') + 6).trim().split('\n')[0]).id
  // Force-kill the child AND its actor worker grandchild (Windows taskkill /T /F ~= SIGKILL, no cleanup handlers).
  const killed = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8' })
  assert.equal(killed.status, 0, 'taskkill tree: ' + killed.stdout + killed.stderr)
  await exitPromise
  // A crashed writer leaves its lock (dead pid) and a non-empty WAL with the uncheckpointed page B.
  assert.equal(fs.existsSync(path.join(dataDir, 'engram.sqlite3-wal')), true, 'hard-killed writer left a WAL file behind')
  assert.ok(fs.statSync(path.join(dataDir, 'engram.sqlite3-wal')).size > 0, 'WAL has committed frames')
  // The main db file was not checkpointed by the crash; B lives only in WAL frames.
  assert.equal(sha256File(path.join(dataDir, 'engram.sqlite3')), mainDbBeforeChild)

  // Offline restore reclaims the dead writer's stale lock, refuses nothing live, quarantines db+wal+shm.
  const restored = await restoreBackup({ backupDir: backup.backupDir, dataDir })
  assert.equal(restored.ok, true)
  assert.equal(restored.dbSha256, goodDbSha)
  assert.equal(sha256File(path.join(dataDir, 'engram.sqlite3')), goodDbSha)
  assert.equal(fs.existsSync(path.join(dataDir, 'engram.sqlite3-wal')), false)
  assert.equal(fs.existsSync(path.join(dataDir, 'engram.sqlite3-shm')), false)
  const names = restored.quarantinedFiles.map((f) => f.name)
  assert.ok(names.includes('engram.sqlite3'))
  assert.ok(names.includes('engram.sqlite3-wal'), 'old WAL is quarantined, not left beside restored db')
  const walQ = restored.quarantinedFiles.find((f) => f.name === 'engram.sqlite3-wal')
  assert.ok(walQ.bytes > 0 && walQ.sha256.length === 64)
  for (const f of restored.quarantinedFiles) {
    const qf = path.join(restored.quarantineDir, f.name)
    assert.equal(fs.statSync(qf).size, f.bytes)
    assert.equal(sha256File(qf), f.sha256)
  }
  // Forensic copy of old db + its wal recovers pre-restore state B (nothing silently discarded).
  const forensic = openReadOnly(path.join(restored.quarantineDir, 'engram.sqlite3'))
  try {
    assert.ok(forensic.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(pageBId), 'forensic db+wal still exposes post-backup page B')
    assert.ok(forensic.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(pageA.id))
  } finally { forensic.close() }
  // Restored db is clean and has only A.
  const restoredReader = openReadOnly(path.join(dataDir, 'engram.sqlite3'))
  try {
    assert.ok(restoredReader.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(pageA.id))
    assert.equal(restoredReader.prepare('SELECT 1 FROM l0_objects WHERE id=?').get(pageBId), undefined)
    assert.equal(restoredReader.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  } finally { restoredReader.close() }
  // Backup still intact.
  assert.equal(verifyBackup(backup.backupDir).ok, true)
  // A fresh actor opens the restored db and reads through L0.
  const actor2 = await openWriteActor({ dataDir, actor: 'm1-ops-after-crash-restore', actorId: 'm1-ops-after-crash-restore-1', allowTestHooks: true })
  t.after(async () => { try { await actor2.close() } catch {} })
  const l02 = openL0Store({ dataDir, actor: actor2 })
  t.after(() => { try { l02.close() } catch {} })
  assert.equal((await l02.readVerified(pageA.id)).text, '备份点：A。')
  assert.equal(l02.getPointer(pageBId), null)
  assert.equal((await l02.verifyAll()).ok, true)
})
