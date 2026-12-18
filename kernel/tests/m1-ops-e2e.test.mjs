import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
// Public storage entry points only: reopen recovery is exercised through these in a fresh main process.
import { openWriteActor } from '../persistence/write-actor.js'
import { openReadIndex } from '../persistence/read-index.js'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, readStoreState } from '../persistence/paths.js'
import { openL0Store } from '../persistence/l0-store.js'
import { createBackup, verifyBackup, listBackups, restoreBackup, restoreJournalPath } from '../persistence/backup.js'

function tmpDir(prefix = 'engram-m1ops-e2e-') { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }
const cleanupDirs = new Set()
after(() => {
  const failed = []
  for (const dir of cleanupDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) } catch (error) { if (fs.existsSync(dir)) failed.push(dir + ': ' + error.code) }
  }
  cleanupDirs.clear()
  if (failed.length) throw new Error('m1-ops e2e temp cleanup failed: ' + failed.join(', '))
})
function rm(dir) { cleanupDirs.add(dir) }
function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') }
const backupUrl = pathToFileURL(path.resolve('kernel/persistence/backup.js')).href
const lockPathOf = (dataDir) => path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')
const putAtom = (actor, statement, key) => actor.putNode({ granularity: 'atomic', kind: 'fact', statement, idempotencyKey: key })

async function fixture(t, prefix) {
  const dataDir = tmpDir(prefix)
  t.after(() => rm(dataDir))
  const boot = openWriterConnection(primaryDbPath(dataDir))
  try { migrateDatabase(boot, { appliedBy: 'm1-ops-e2e-fixture' }) } finally { boot.close() }
  writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'gen-' + crypto.randomUUID(), schemaVersion: 1 })
  const actor = await openWriteActor({ dataDir, actor: 'm1-ops-e2e', actorId: 'm1-ops-e2e', allowTestHooks: true })
  const l0 = openL0Store({ dataDir, actor })
  let closed = false
  const close = async () => { if (closed) return; closed = true; try { l0.close() } catch { /* ignore */ } ; try { await actor.close() } catch { /* ignore */ } }
  t.after(async () => { await close() })
  return { dataDir, actor, l0, close }
}

/** Real external Node process; announce a reached hook on stdout, then force-kill the whole tree. */
async function runCrashChild(t, body, envPoint) {
  const dir = tmpDir('engram-m1ops-e2e-script-')
  t.after(() => rm(dir))
  const script = path.join(dir, 'child.mjs')
  fs.writeFileSync(script, body.join('\n'))
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ENGRAM_TEST_CRASH_AT: envPoint } })
  let out = ''; let err = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { err += d })
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  const deadline = Date.now() + 30000
  while (!out.includes('ENGRAM_TEST_CRASH_READY ') && Date.now() < deadline && child.exitCode === null) await new Promise((r) => setTimeout(r, 35))
  if (!out.includes('ENGRAM_TEST_CRASH_READY ')) {
    if (child.exitCode === null) { try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']) } catch { /* ignore */ } }
    await exited
    throw new Error('e2e crash child did not reach hook: stdout=' + out + ' stderr=' + err)
  }
  const readyText = out.slice(out.indexOf('ENGRAM_TEST_CRASH_READY ') + 'ENGRAM_TEST_CRASH_READY '.length).split('\n')[0]
  let ready
  try { ready = JSON.parse(readyText) } catch { throw new Error('bad ready line: ' + readyText + ' stderr=' + err) }
  const killed = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { encoding: 'utf8' })
  assert.equal(killed.status, 0, 'taskkill /T /F must succeed (real hard kill): ' + killed.stdout + killed.stderr)
  await exited
  return { ready, err }
}

async function prepareBackup(t, prefix) {
  const f = await fixture(t, prefix)
  const { dataDir, actor, l0, close } = f
  const textA = '备份点 A：公开读栈重开时必须完整且唯一。'
  const pageA = await l0.putPage(textA)
  const atomA = await putAtom(actor, '备份点原子事实 ALPHABOOKMARK', 'backup-point-a')
  const payload = crypto.randomBytes(401)
  const blob = await l0.putBlob(payload, { kind: 'attachment' })
  const backup = await createBackup({ dataDir, actor, reason: 'e2e-' + prefix })
  assert.equal(backup.ok, true)
  // Advance live state beyond the backup point and make backup-point hot blobs GC-eligible in the live root.
  const textB = '备份点之后写入的 B：回滚到旧库时可见，前滚到备份点时缺失。'
  const pageB = await l0.putPage(textB)
  const atomB = await putAtom(actor, '备份点之后的新事实 BETAMARKER', 'after-backup-b')
  const oldGen = readStoreState(dataDir).generation
  await close()
  return { ...f, textA, textB, pageA, pageB, atomA, atomB, payload, blob, backup, oldGen }
}

function readStatus(ctx) {
  const idx = openReadIndex(ctx.dataDir)
  try {
    const status = idx.status()
    const view = idx.withSnapshot((v) => ({
      asOfSeq: v.asOfSeq,
      pageA: v.l0.getObject(ctx.pageA.id),
      pageB: v.l0.getObject(ctx.pageB.id),
      blob: v.l0.getObject(ctx.blob.id),
      hasA: v.gam.hasNode(ctx.atomA.nodeId),
      hasB: v.gam.hasNode(ctx.atomB.nodeId),
    }))
    return { status, view }
  } finally { idx.close() }
}

test('E2E hard crash: offline backup interrupted before promotion leaves old complete store readable via openReadIndex; retry verifies', async (t) => {
  const f = await fixture(t, 'engram-m1ops-e2e-backup2-')
  const page = await f.l0.putPage('离线备份构建期已提交的页。')
  const atom = await putAtom(f.actor, '离线备份构建期事实 GAMMA', 'offline-backup-a')
  const oldGen = readStoreState(f.dataDir).generation
  await f.close()
  const { ready } = await runCrashChild(t, [
    'import { createBackup } from ' + JSON.stringify(backupUrl),
    'await createBackup(' + JSON.stringify({ dataDir: f.dataDir, reason: 'e2e-offline-killed' }) + ')',
    'process.stdout.write("RESULT reached after crash hook\\n")',
  ], 'backup.after-snapshot')
  assert.equal(ready.point, 'backup.after-snapshot')
  const entries = fs.readdirSync(path.join(f.dataDir, 'backups'))
  assert.ok(entries.some((n) => n.startsWith('.building-') && n.includes(ready.backupId)))
  assert.equal(entries.filter((n) => n.startsWith('m1-')).length, 0)
  assert.equal(listBackups(f.dataDir).length, 0)
  assert.equal(fs.existsSync(lockPathOf(f.dataDir)), true)
  const idx = openReadIndex(f.dataDir)
  try {
    assert.equal(idx.status().generation, oldGen)
    idx.withSnapshot((v) => {
      assert.ok(v.l0.getObject(page.id))
      assert.equal(v.gam.hasNode(atom.nodeId), true)
    })
  } finally { idx.close() }
  // Old complete store is writable again after reclaiming the dead offline builder lock.
  const a2 = await openWriteActor({ dataDir: f.dataDir, actor: 'after-killed-backup', actorId: 'after-killed-backup' })
  try {
    await putAtom(a2, '备份被杀后旧库仍可写 DELTA', 'offline-backup-after')
    assert.ok((await a2.stats()).ops.includes('backup.create'))
  } finally { await a2.close() }
  const fresh = await createBackup({ dataDir: f.dataDir, reason: 'e2e-retry-after-kill' })
  assert.equal(fresh.ok, true)
  assert.notEqual(fresh.backupId, ready.backupId)
  assert.equal(verifyBackup(fresh.backupDir).ok, true)
  assert.equal(listBackups(f.dataDir).length, 1)
})

test('E2E hard crash: fresh-process openReadIndex / openWriteActor automatically converge every interrupted restore window', async (t) => {
  const rollbackPoints = ['restore.after-journal', 'restore.after-staging', 'restore.after-quarantine', 'restore.after-checkpoint']
  const forwardPoints = ['restore.after-install', 'restore.after-marker', 'restore.after-record']
  const points = [...rollbackPoints, ...forwardPoints]
  for (const point of points) {
    await t.test(point, async (st) => {
      const ctx = await prepareBackup(st, 'engram-m1ops-e2e-' + point.replace(/[^a-z]/g, '-') + '-')
      const { dataDir, backup, oldGen } = ctx
      const backupSha = backup.manifest.db.sha256
      const journalPath = restoreJournalPath(dataDir)
      const { ready } = await runCrashChild(st, [
        'import { restoreBackup } from ' + JSON.stringify(backupUrl),
        'const r = await restoreBackup(JSON.parse(process.argv[2]))',
        'process.stdout.write("RESULT " + JSON.stringify(r) + "\\n")',
      ].map((line, i) => i === 1 ? 'const r = await restoreBackup(' + JSON.stringify({ backupDir: backup.backupDir, dataDir }) + ')' : line), point)
      assert.equal(ready.point, point)
      assert.equal(fs.existsSync(journalPath), true, 'external kill happened at the real durable journal window')
      const killedJournal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
      assert.equal(killedJournal.restoreId, ready.restoreId)
      assert.equal(fs.existsSync(lockPathOf(dataDir)), true, 'killed process left a stale writer lock for the fresh process to reclaim')
      const root = primaryDbPath(dataDir)
      const isRollback = rollbackPoints.includes(point)
      // No explicit recovery call: the production public read entry must converge first.
      const { status, view } = readStatus(ctx)
      assert.equal(fs.existsSync(journalPath), false, 'read entry retired the durable restore journal')
      assert.equal(fs.existsSync(lockPathOf(dataDir)), false, 'recovery lock released')
      assert.equal(fs.existsSync(path.join(dataDir, killedJournal.stagingName)), false, 'no restore staging file remains')
      if (isRollback) {
        assert.equal(status.generation, oldGen, 'rolled back to complete pre-restore database (old marker generation)')
        assert.ok(view.pageA && view.pageB && view.blob, 'old root retains all pre-restore pointers including post-backup B')
        assert.equal(view.hasA, true); assert.equal(view.hasB, true)
        // The old online pages/blob are intact: fresh actor + L0 verify reads all three and writes anew.
        const a2 = await openWriteActor({ dataDir, actor: 'e2e-after-rollback', actorId: 'e2e-after-rollback' })
        const l02 = openL0Store({ dataDir, actor: a2 })
        try {
          const all = await l02.verifyAll()
          assert.equal(all.ok, true); assert.equal(all.checked, 3)
          assert.equal((await l02.readVerified(ctx.pageA.id)).text, ctx.textA)
          assert.equal((await l02.readVerified(ctx.pageB.id)).text, ctx.textB)
          const readBlob = await l02.readVerified(ctx.blob.id)
          assert.equal(Buffer.compare(readBlob.raw, ctx.payload), 0)
          await putAtom(a2, '自动回滚后新写入 EPSILON', 'after-auto-rollback-write')
        } finally { l02.close(); await a2.close() }
        const afterRollback = readStatus(ctx)
        assert.equal(afterRollback.status.generation, oldGen)
        assert.equal(afterRollback.view.hasB, true)
      } else {
        assert.equal(status.generation, killedJournal.newGeneration, 'marker publishes exactly the committed restore generation')
        assert.equal(sha256File(root), backupSha, 'installed root is the verified backup snapshot')
        assert.ok(view.pageA && view.blob, 'backup-point L0 rows present')
        assert.equal(view.pageB, null, 'post-backup page B is absent')
        assert.equal(view.hasA, true); assert.equal(view.hasB, false, 'post-backup GAM fact is absent')
        const marker = readStoreState(dataDir)
        assert.equal(marker.generation, status.generation)
        assert.equal(marker.restoredFrom.backupId, backup.manifest.backupId)
        assert.equal(marker.restoredFrom.generation, backup.manifest.generation)
        assert.equal(marker.restoredFrom.restoreId, ready.restoreId)
        const recordPath = path.join(dataDir, 'forensics', ready.restoreId, 'restore-record.json')
        assert.equal(fs.existsSync(recordPath), true, 'external restore record exists after convergence')
        const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'))
        assert.equal(record.action, 'restore'); assert.equal(record.restoreId, ready.restoreId)
        assert.equal(record.restoredDbSha256, backupSha); assert.equal(record.generation, status.generation)
        // Fresh writer actor opens the restored root, WAL mode, verified L0 closure, and commits a new write.
        const a2 = await openWriteActor({ dataDir, actor: 'e2e-after-rollforward', actorId: 'e2e-after-rollforward' })
        const l02 = openL0Store({ dataDir, actor: a2 })
        try {
          const all = await l02.verifyAll()
          assert.equal(all.ok, true); assert.equal(all.checked, 2)
          assert.equal(l02.getPointer(ctx.pageB.id), null)
          assert.equal((await l02.readVerified(ctx.pageA.id)).text, ctx.textA)
          const readBlob = await l02.readVerified(ctx.blob.id)
          assert.equal(Buffer.compare(readBlob.raw, ctx.payload), 0)
          const c = await l02.putPage('恢复后新写入的页 C。')
          assert.equal(c.created, true)
          const n = await putAtom(a2, '恢复后新写入 ZETA', 'after-auto-rollforward-write')
          assert.ok(n.nodeId)
        } finally { l02.close(); await a2.close() }
      }
      assert.equal(verifyBackup(backup.backupDir).ok, true, 'source backup stays independent and verified')
      assert.equal(sha256File(backup.snapshotPath), backupSha, 'source backup snapshot bytes unchanged')
    })
  }
})

test('E2E hard crash: write actor restart is also a recovery entry and auto-rolls-forward after-install within its held writer lock', async (t) => {
  const ctx = await prepareBackup(t, 'engram-m1ops-e2e-actor-entry-')
  const { dataDir, backup, oldGen } = ctx
  const { ready } = await runCrashChild(t, [
    'import { restoreBackup } from ' + JSON.stringify(backupUrl),
    'await restoreBackup(' + JSON.stringify({ backupDir: backup.backupDir, dataDir }) + ')',
    'process.stdout.write("RESULT after hook\\n")',
  ], 'restore.after-install')
  assert.equal(ready.point, 'restore.after-install')
  assert.equal(fs.existsSync(restoreJournalPath(dataDir)), true)
  assert.equal(readStoreState(dataDir).generation, oldGen, 'marker still old before actor startup recovers')
  assert.equal(sha256File(primaryDbPath(dataDir)), backup.manifest.db.sha256, 'installed snapshot bytes intact before the restarting actor switches journal mode')
  // No openReadIndex and no explicit recover call: the write actor owns recovery on startup.
  const actor = await openWriteActor({ dataDir, actor: 'e2e-actor-entry', actorId: 'e2e-actor-entry' })
  try {
    assert.equal(fs.existsSync(restoreJournalPath(dataDir)), false)
    assert.notEqual(readStoreState(dataDir).generation, oldGen)
    const marker = readStoreState(dataDir)
    assert.equal(marker.restoredFrom.restoreId, ready.restoreId)
    assert.equal(marker.restoredFrom.backupId, backup.manifest.backupId)
    const l0 = openL0Store({ dataDir, actor })
    const idx = openReadIndex(dataDir)
    try {
      const all = await l0.verifyAll()
      assert.equal(all.ok, true); assert.equal(all.checked, 2)
      assert.equal(l0.getPointer(ctx.pageB.id), null)
      idx.withSnapshot((v) => {
        assert.equal(v.l0.getObject(ctx.pageA.id).storage_tier, 'hot')
        assert.equal(v.gam.hasNode(ctx.atomA.nodeId), true)
        assert.equal(v.gam.hasNode(ctx.atomB.nodeId), false)
      })
      const committed = await putAtom(actor, 'actor 启动恢复后提交 ETA', 'actor-entry-after-write')
      assert.ok(committed.nodeId)
    } finally { idx.close(); l0.close() }
  } finally { await actor.close() }
  const after = readStatus(ctx)
  assert.equal(after.status.generation, readStoreState(dataDir).generation)
  assert.equal(after.view.hasA, true)
})
