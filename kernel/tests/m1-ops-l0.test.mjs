import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { openWriteActor } from '../persistence/write-actor.js'
import { openL0Store, verifyPointerSlice, sha256Hex, L0_CODES } from '../persistence/l0-store.js'
import { writeStoreStateAtomic, readStoreState } from '../persistence/paths.js'
import { openReadOnly, openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'

function tmpDir(prefix = 'engram-m1ops-l0-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }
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

async function fixture(t) {
  const dataDir = tmpDir()
  t.after(() => rm(dataDir))
  const bootDb = openWriterConnection(path.join(dataDir, 'engram.sqlite3'))
  try { migrateDatabase(bootDb, { appliedBy: 'm1-ops-fixture' }) } finally { bootDb.close() }
  writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'gen-' + crypto.randomUUID(), schemaVersion: 1 })
  const actor = await openWriteActor({ dataDir, actor: 'm1-ops-test', actorId: 'm1-ops-test', allowTestHooks: true })
  const l0 = openL0Store({ dataDir, actor })
  t.after(async () => { try { l0.close() } catch {} ; try { await actor.close() } catch {} })
  return { dataDir, actor, l0 }
}

function auditActions(dataDir) {
  const db = openReadOnly(path.join(dataDir, 'engram.sqlite3'))
  try { return db.prepare('SELECT action, target_id, detail_json FROM audit_log ORDER BY rowid ASC').all() } finally { db.close() }
}

test('L0 putPage/putBlob: content-addressed immutable objects, verified reads, idempotent dedupe', async (t) => {
  const { dataDir, actor, l0 } = await fixture(t)
  assert.ok((await actor.stats()).ops.includes('l0.putPage'))
  const text = '忆痕记忆自主：原文第一页。\n第二行 emoji 🧭'
  const r1 = await l0.putPage(text, { sourceRef: { session: 's1' } })
  assert.equal(r1.created, true)
  assert.equal(r1.id, 'page_' + sha256Hex(Buffer.from(text, 'utf8')))
  assert.equal(r1.contentHash, sha256Hex(Buffer.from(text, 'utf8')))
  assert.equal(r1.pointer.kind, 'page')
  assert.equal(r1.pointer.storage_tier, 'hot')
  assert.equal(r1.pointer.encoding, 'identity')
  assert.equal(r1.pointer.offset, null)
  assert.equal(r1.pointer.length, null)
  assert.equal(r1.pointer.status, 'present')
  assert.equal(r1.pointer.rel_path, 'l0/pages/' + r1.contentHash.slice(0, 2) + '/' + r1.contentHash + '.txt')
  assert.equal(fs.readFileSync(path.join(dataDir, r1.pointer.rel_path), 'utf8'), text)
  const r2 = await l0.putPage(text)
  assert.equal(r2.created, false)
  assert.equal(r2.id, r1.id)
  const read = await l0.readVerified(r1.id)
  assert.equal(read.text, text)
  assert.equal(read.rawBytes, Buffer.byteLength(text, 'utf8'))
  assert.ok(Buffer.isBuffer(read.bytes))

  const blobBytes = crypto.randomBytes(257)
  const b1 = await l0.putBlob(blobBytes, { kind: 'attachment', mimeType: 'application/octet-stream', sourceRef: 'tool:call-1' })
  assert.equal(b1.created, true)
  assert.equal(b1.pointer.kind, 'attachment')
  assert.equal(b1.pointer.raw_bytes, 257)
  assert.equal(b1.pointer.mime_type, 'application/octet-stream')
  assert.ok(b1.pointer.rel_path.startsWith('l0/blobs/'))
  const b2 = await l0.putBlob(new Uint8Array(blobBytes), { kind: 'attachment' })
  assert.equal(b2.created, false)
  assert.equal(b2.id, b1.id)
  const bread = await l0.readVerified(b1.id)
  assert.deepEqual(bread.bytes, blobBytes)

  const textBlob = await l0.putBlob(Buffer.from('长输出：第一段\n第二段', 'utf8'), { kind: 'tool_output', mimeType: 'text/plain; charset=utf-8' })
  assert.equal(textBlob.pointer.kind, 'tool_output')
  assert.equal((await l0.readVerified(textBlob.id)).text, '长输出：第一段\n第二段')

  const report = await l0.verifyAll()
  assert.equal(report.ok, true)
  assert.equal(report.checked, 3)
  assert.equal(report.okCount, 3)
  assert.deepEqual(report.mismatches, [])
  assert.deepEqual(report.missing, [])

  await assert.rejects(() => l0.putPage(''), (e) => e.code === 'STORE_BAD_REQUEST')
  await assert.rejects(() => l0.putPage(123), (e) => e.code === 'STORE_BAD_REQUEST')
  await assert.rejects(() => l0.putBlob('x', { kind: 'page' }), (e) => e.code === 'STORE_BAD_REQUEST')
  await assert.rejects(() => l0.readVerified('page_does_not_exist'), (e) => e.code === L0_CODES.MISSING)
})

test('L0 tamper detection: content hash mismatch is quarantined + L0_HASH_MISMATCH; missing is L0_MISSING (no fabricated text)', async (t) => {
  const { dataDir, l0 } = await fixture(t)
  const good = await l0.putPage('原文会被篡改')
  const gone = await l0.putPage('原文会消失')
  const missingRead = await l0.readVerified(gone.id)
  assert.equal(missingRead.text, '原文会消失')
  // Tamper bytes in place, preserving length.
  const p = path.join(dataDir, good.pointer.rel_path)
  const original = Buffer.from(good.pointer.content_hash ? fs.readFileSync(p) : '')
  const tampered = Buffer.from(original)
  tampered[0] = tampered[0] === 0x61 ? 0x62 : 0x61
  assert.notEqual(sha256Hex(tampered), good.contentHash)
  fs.writeFileSync(p, tampered)
  await assert.rejects(() => l0.readVerified(good.id), (e) => e.code === L0_CODES.HASH_MISMATCH && e.details && e.details.id === good.id && e.details.kind === 'object_hash')
  assert.equal(l0.getPointer(good.id).status, 'quarantined')
  // Archive refuses to copy a quarantined/tampered object and never updates pointer to cold.
  await assert.rejects(() => l0.archiveToCold(good.id), (e) => e.code === L0_CODES.HASH_MISMATCH)
  assert.equal(l0.getPointer(good.id).storage_tier, 'hot')
  assert.equal(l0.getPointer(good.id).status, 'quarantined')

  // Missing object: remove file, read must throw L0_MISSING, never return empty text.
  fs.unlinkSync(path.join(dataDir, gone.pointer.rel_path))
  await assert.rejects(() => l0.readVerified(gone.id), (e) => e.code === L0_CODES.MISSING && e.details && e.details.id === gone.id)
  assert.equal(l0.getPointer(gone.id).status, 'missing')
  const report = await l0.verifyAll()
  assert.equal(report.ok, false)
  assert.equal(report.checked, 2)
  assert.equal(report.okCount, 0)
  assert.equal(report.mismatches.length, 1)
  assert.equal(report.mismatches[0].id, good.id)
  assert.equal(report.mismatches[0].code, L0_CODES.HASH_MISMATCH)
  assert.equal(report.missing.length, 1)
  assert.equal(report.missing[0].id, gone.id)
  const rows = l0.listPointers({ status: 'quarantined' })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, good.id)

  const actions = auditActions(dataDir)
  assert.ok(actions.some((a) => a.action === 'l0.quarantine' && a.target_id === good.id))
  assert.ok(actions.some((a) => a.action === 'l0.status' && a.target_id === gone.id))

  // Repair bytes, then verification restores present status.
  fs.writeFileSync(p, original)
  const repaired = await l0.verifyAll({ id: good.id })
  assert.equal(repaired.ok, true)
  assert.equal(repaired.checked, 1)
  assert.equal(l0.getPointer(good.id).status, 'present')
  assert.equal((await l0.readVerified(good.id)).text, '原文会被篡改')
})

test('L0 json_text legacy envelope slice verification: sha/pageId/text checks', () => {
  const text = '旧页原文：json_text 信封。'
  const contentHash = sha256Hex(Buffer.from(text, 'utf8'))
  const meta = { v: 1, pageId: 'page_' + contentHash, sha256: contentHash, bytes: Buffer.byteLength(text, 'utf8'), text }
  const stored = Buffer.from(JSON.stringify(meta), 'utf8')
  const pointer = { id: 'page_' + contentHash, kind: 'page', content_hash: contentHash, object_hash: sha256Hex(stored), encoding: 'json_text', raw_bytes: Buffer.byteLength(text, 'utf8'), stored_bytes: stored.length, offset: null, length: null }
  const ok = verifyPointerSlice(pointer, stored)
  assert.equal(ok.text, text)
  assert.equal(ok.contentHash, contentHash)
  // Wrong object hash / logical content mismatch.
  assert.throws(() => verifyPointerSlice({ ...pointer, object_hash: '0'.repeat(64) }, stored), (e) => e.code === L0_CODES.HASH_MISMATCH && e.details.kind === 'object_hash')
  const changed = { ...meta, text: '改过的原文' }
  assert.throws(() => verifyPointerSlice(pointer, Buffer.from(JSON.stringify(changed))), (e) => e.code === L0_CODES.HASH_MISMATCH)
})

test('L0 archive -> cold -> restore: append-only segment, verified slices, audit, crash-survivability', async (t) => {
  const { dataDir, actor, l0 } = await fixture(t)
  const text = '需要下沉到冷档的长原文。'.repeat(50)
  const page = await l0.putPage(text)
  const blobBytes = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256))
  const blob = await l0.putBlob(blobBytes, { kind: 'tool_output' })
  const hotPageFile = path.join(dataDir, page.pointer.rel_path)

  const archived = await l0.archiveToCold(page.id, { reason: 'test' })
  assert.equal(archived.archived, true)
  assert.equal(archived.pointer.storage_tier, 'cold')
  assert.equal(archived.pointer.encoding, 'identity')
  assert.equal(archived.pointer.offset, 0)
  assert.equal(archived.pointer.length, Buffer.byteLength(text, 'utf8'))
  assert.equal(archived.pointer.stored_bytes, archived.pointer.length)
  assert.equal(archived.pointer.object_hash, page.contentHash)
  assert.ok(archived.pointer.rel_path.startsWith('cold/segments/'))
  const segmentFile = path.join(dataDir, archived.pointer.rel_path)
  assert.equal(fs.readFileSync(segmentFile, 'utf8'), text)
  // Old hot copy is retained until post-commit GC; it is now an orphan.
  assert.ok(fs.existsSync(hotPageFile))
  assert.equal((await l0.readVerified(page.id)).text, text)
  const coldRead = await l0.verifyAll()
  assert.equal(coldRead.ok, true)

  // Already cold is idempotent and creates no new segment.
  const again = await l0.archiveToCold(page.id)
  assert.equal(again.archived, false)
  assert.equal(again.alreadyCold, true)
  assert.equal(again.pointer.rel_path, archived.pointer.rel_path)

  // Archive blob as well.
  const archivedBlob = await l0.archiveToCold(blob.id)
  assert.equal(archivedBlob.pointer.storage_tier, 'cold')
  assert.deepEqual((await l0.readVerified(blob.id)).bytes, blobBytes)

  // Crash the actor after archive commit: cold pointer remains readable after restart.
  await actor.crashWorker()
  const actor2 = await openWriteActor({ dataDir, actor: 'm1-ops-test', actorId: 'm1-ops-test-2', allowTestHooks: true })
  t.after(async () => { try { await actor2.close() } catch {} })
  const l02 = openL0Store({ dataDir, actor: actor2 })
  t.after(() => { try { l02.close() } catch {} })
  assert.equal((await l02.readVerified(page.id)).text, text)
  assert.equal(l02.getPointer(page.id).storage_tier, 'cold')

  // Restore from cold: new hot copy, cold segment retained, pointer updated, audit written.
  const restored = await l02.restoreFromCold(page.id, { reason: 'test-restore' })
  assert.equal(restored.restored, true)
  assert.equal(restored.pointer.storage_tier, 'hot')
  assert.equal(restored.pointer.offset, null)
  assert.equal(restored.pointer.length, null)
  assert.equal(restored.pointer.encoding, 'identity')
  assert.equal(restored.pointer.object_hash, page.contentHash)
  assert.ok(restored.pointer.rel_path.startsWith('l0/restored/page/'))
  assert.equal(fs.readFileSync(path.join(dataDir, restored.pointer.rel_path), 'utf8'), text)
  assert.ok(fs.existsSync(segmentFile), 'cold segment is retained after restore')
  assert.equal((await l02.readVerified(page.id)).text, text)
  const restoredAgain = await l02.restoreFromCold(page.id)
  assert.equal(restoredAgain.restored, false)
  assert.equal(restoredAgain.alreadyHot, true)
  const actions = auditActions(dataDir)
  const archiveAudit = actions.find((a) => a.action === 'archive' && a.target_id === page.id)
  assert.ok(archiveAudit)
  assert.equal(JSON.parse(archiveAudit.detail_json).toTier, 'cold')
  const restoreAudit = actions.find((a) => a.action === 'restore_l0' && a.target_id === page.id)
  assert.ok(restoreAudit)
  assert.equal(JSON.parse(restoreAudit.detail_json).toTier, 'hot')

  // Orphan GC: dry-run lists old hot copies / now-unreferenced cold segment; real run removes only orphans.
  const backupKeep = path.join(dataDir, 'backups', 'm1-keep', 'cold-seg-copy.bin')
  fs.mkdirSync(path.dirname(backupKeep), { recursive: true }); fs.writeFileSync(backupKeep, 'must not be touched by gc')
  const legacyKeep = path.join(dataDir, 'gam', 'pages', 'aa', 'legacy.json')
  fs.mkdirSync(path.dirname(legacyKeep), { recursive: true }); fs.writeFileSync(legacyKeep, '{"frozen":true}')
  const rogueTemp = path.join(dataDir, 'l0', 'pages', 'rogue.partial-123')
  fs.writeFileSync(rogueTemp, 'partial')
  const dry = await l02.gcOrphans({})
  assert.equal(dry.dryRun, true)
  assert.ok(dry.candidates.includes('l0/pages/' + page.contentHash.slice(0, 2) + '/' + page.contentHash + '.txt'))
  assert.ok(dry.candidates.includes(archived.pointer.rel_path))
  const rogueRel = 'l0/pages/rogue.partial-123'
  assert.ok(dry.candidates.includes(rogueRel))
  assert.deepEqual(dry.removed, [])
  assert.ok(fs.existsSync(hotPageFile))

  const real = await l02.gcOrphans({ dryRun: false })
  assert.equal(real.dryRun, false)
  assert.equal(dry.candidates.includes(restored.pointer.rel_path), false, 'restored hot file is referenced and not an orphan')
  assert.equal(dry.candidates.includes(archivedBlob.pointer.rel_path), false, 'cold segment referenced by blob pointer is not an orphan')
  assert.ok(real.removed.includes('l0/pages/' + page.contentHash.slice(0, 2) + '/' + page.contentHash + '.txt'))
  assert.ok(real.removed.includes(archived.pointer.rel_path))
  assert.equal(fs.existsSync(hotPageFile), false)
  assert.equal(fs.existsSync(segmentFile), false)
  assert.equal(fs.existsSync(rogueTemp), false)
  // Active pointers' files and non-L0 trees untouched.
  assert.equal(fs.existsSync(path.join(dataDir, restored.pointer.rel_path)), true)
  assert.equal(fs.existsSync(path.join(dataDir, archivedBlob.pointer.rel_path)), true)
  assert.equal(fs.readFileSync(backupKeep, 'utf8'), 'must not be touched by gc')
  assert.equal(fs.existsSync(legacyKeep), true)
  assert.equal((await l02.readVerified(page.id)).text, text)
  assert.deepEqual((await l02.readVerified(blob.id)).bytes, blobBytes)
  // Recent-orphan grace respected.
  fs.writeFileSync(rogueTemp, 'partial-again')
  const grace = await l02.gcOrphans({ dryRun: false, graceMs: 60_000 })
  assert.ok(grace.skippedRecent.includes(rogueRel))
  assert.equal(fs.existsSync(rogueTemp), true)
  await l02.gcOrphans({ dryRun: false, graceMs: 0 })
  assert.equal(fs.existsSync(rogueTemp), false)
})

test('L0 tampered cold segment is detected, quarantined, and cannot be restored', async (t) => {
  const { dataDir, l0 } = await fixture(t)
  const text = '冷档内容不可悄悄变坏。' + 'x'.repeat(100)
  const page = await l0.putPage(text)
  const archived = await l0.archiveToCold(page.id)
  assert.equal(archived.pointer.storage_tier, 'cold')
  // Flip the segment byte.
  const seg = path.join(dataDir, archived.pointer.rel_path)
  const bytes = fs.readFileSync(seg)
  bytes[bytes.length - 1] ^= 0x01
  fs.writeFileSync(seg, bytes)
  await assert.rejects(() => l0.readVerified(page.id), (e) => e.code === L0_CODES.HASH_MISMATCH)
  assert.equal(l0.getPointer(page.id).status, 'quarantined')
  await assert.rejects(() => l0.restoreFromCold(page.id), (e) => e.code === L0_CODES.HASH_MISMATCH)
  assert.equal(l0.getPointer(page.id).storage_tier, 'cold')
  assert.equal(l0.getPointer(page.id).status, 'quarantined')
  assert.equal(l0.listPointers({ tier: 'hot' }).length, 0)
  const report = await l0.verifyAll()
  assert.equal(report.ok, false)
  assert.equal(report.mismatches[0].id, page.id)
})

test('L0 cold slice bounds and non-zero offset verification (append-only segment semantics)', async (t) => {
  const { dataDir, l0 } = await fixture(t)
  // Simulate two logical objects packed into one append-only cold segment via a legacy pointer row is not writable via actor;
  // verify the pure slice verifier honours offset/length for a non-zero offset instead.
  const a = Buffer.from('AAAA-first-object-', 'utf8')
  const b = Buffer.from('BBBB-second-object', 'utf8')
  const segment = Buffer.concat([a, b])
  const pointer = { id: 'l0_cold_slice_test', kind: 'other', content_hash: sha256Hex(b), object_hash: sha256Hex(b), encoding: 'identity', raw_bytes: b.length, stored_bytes: b.length, offset: a.length, length: b.length }
  const slice = segment.subarray(pointer.offset, pointer.offset + pointer.length)
  const out = verifyPointerSlice(pointer, slice)
  assert.equal(out.raw.toString(), b.toString())
  assert.throws(() => verifyPointerSlice(pointer, segment.subarray(0, b.length)), (e) => e.code === L0_CODES.HASH_MISMATCH)
  assert.equal(typeof dataDir, 'string')
  // read-only mode reports without mutating status.
  const readOnly = openL0Store({ dataDir })
  try {
    const report = await readOnly.verifyAll()
    assert.equal(report.ok, true)
    assert.equal(report.readOnly, true)
  } finally { readOnly.close() }
})