import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildLegacyGraphFixture, makeTempDataRoot } from './helpers/m1-contract-fixture.mjs'
import { openGraphStore } from '../graph/graph-store.js'
import { openWriteActor } from '../persistence/write-actor.js'
import { openReadOnly } from '../persistence/driver.js'
import { readStoreState } from '../persistence/paths.js'
import { runM1Migration } from '../persistence/migrate-m1.js'
import { exportM1Rollback, applyM1Rollback, recoverM1Rollback } from '../persistence/rollback-m1.js'

const CHILD = fileURLToPath(new URL('./helpers/m1-rollback-child.mjs', import.meta.url))
const TX_PREFIX = '.m1-rollback-txn-'
const CRASH_MARKER = 'ENGRAM_ROLLBACK_CRASH_READY '
function sha256File(file) { return createHash('sha256').update(fs.readFileSync(file)).digest('hex') }
function removeOutside(file) {
  const resolved = path.resolve(file), temp = path.resolve(os.tmpdir()), rel = path.relative(temp, resolved)
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('refusing to remove outside os.tmpdir(): ' + resolved)
  fs.rmSync(resolved, { recursive: true, force: true })
}
function pendingTxs(root) { try { return fs.readdirSync(path.join(root, 'forensics'), { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name.startsWith(TX_PREFIX)).map((entry) => entry.name) } catch (error) { if (error && error.code === 'ENOENT') return []; throw error } }
function rollbackTemps(root) { const dir = path.join(root, 'gam', 'graph'); try { return fs.readdirSync(dir).filter((name) => name.startsWith('.tmp-m1-rollback-')) } catch (error) { if (error && error.code === 'ENOENT') return []; throw error } }
function lockExists(root) { return fs.existsSync(path.join(root, '.locks', 'engram.sqlite3.writer.lock')) }
function assertLockGone(root) { assert.equal(lockExists(root), false, 'stale child writer lock must be reclaimed and released by recovery') }
function runChild({ mode, root, exportDir, runId, crashAt }) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    if (crashAt) env.ENGRAM_TEST_ROLLBACK_CRASH_AT = crashAt
    else delete env.ENGRAM_TEST_ROLLBACK_CRASH_AT
    const child = spawn(process.execPath, [CHILD, mode, root, exportDir || '-', runId || 'crashkid'], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = '', stderr = '', settled = false, marker = null
    const timeout = setTimeout(() => { child.kill('SIGKILL'); finish(new Error('rollback child timed out: ' + stdout + ' ' + stderr)) }, 30000)
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timeout); error ? reject(error) : resolve(value) }
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      if (crashAt && !marker && stdout.includes(CRASH_MARKER)) {
        const line = stdout.split('\n').find((item) => item.startsWith(CRASH_MARKER))
        try { marker = JSON.parse(line.slice(CRASH_MARKER.length)) } catch (error) { child.kill('SIGKILL'); finish(error); return }
        // Real OS termination, not an in-process exception or a mocked fs. The hook blocks in Atomics.wait until killed here.
        const killed = child.kill('SIGKILL')
        if (!killed) { finish(new Error('could not SIGKILL blocked rollback child')); return }
      }
    })
    child.on('error', (error) => finish(error))
    child.on('close', (code, signal) => {
      if (crashAt) {
        if (!marker) return finish(new Error('child exited before crash marker: code=' + code + ' signal=' + signal + ' stdout=' + stdout + ' stderr=' + stderr))
        return finish(null, { crashed: true, code, signal, marker, stdout, stderr })
      }
      if (code !== 0) return finish(new Error('rollback child failed: code=' + code + ' signal=' + signal + ' stderr=' + stderr))
      const doneLine = stdout.split('\n').find((item) => item.startsWith('ENGRAM_ROLLBACK_CHILD_DONE '))
      if (!doneLine) return finish(new Error('rollback child did not report completion: ' + stdout + ' ' + stderr))
      finish(null, { crashed: false, code, signal, done: JSON.parse(doneLine.slice('ENGRAM_ROLLBACK_CHILD_DONE '.length)), stdout, stderr })
    })
  })
}

async function prepared(t, name) {
  const root = makeTempDataRoot(t, name)
  const fixture = buildLegacyGraphFixture(root)
  const oldNodesSha = sha256File(fixture.files.nodes), oldPointersSha = sha256File(fixture.files.pointers)
  const migrated = await runM1Migration({ dataDir: root, runId: 'crashm' + name.replace(/[^a-z0-9]/gi, '').slice(0, 4) })
  assert.equal(migrated.ok, true)
  // One post-migration fact makes the export contain genuinely new records, not only the imported prefix.
  const actor = await openWriteActor({ dataDir: root, actor: 'agent:rollback-crash' })
  let fact
  const statement = '回退故障注入前的新事实 ' + name
  try { fact = await actor.putNode({ granularity: 'atomic', kind: 'fact', statement, attributes: { tag: 'rollback-crash' }, idempotencyKey: 'rollback-crash-' + name }) } finally { await actor.close() }
  const outDir = path.join(os.tmpdir(), 'engram-m1-crash-export-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(16).slice(2))
  t.after(() => removeOutside(outDir))
  const exported = await exportM1Rollback({ dataDir: root, outDir, runId: 'crashrub' })
  assert.equal(exported.counts.exportedNewNodes, 1)
  return { root, fixture, oldNodesSha, oldPointersSha, fact, statement, outDir, exported }
}

test('M1-ROLLBACK-ATOMIC injected fsync/rename EIO at each install/commit/post-commit step yields one complete state', async (t) => {
  for (const mode of ['first-install', 'second-install', 'marker', 'quarantine-main']) {
    await t.test(mode, async (st) => {
      const p = await prepared(st, 'inject' + mode.replace('-', ''))
      const { root, outDir, exported, fixture } = p
      const oldNodes = fs.readFileSync(fixture.files.nodes), oldPointers = fs.readFileSync(fixture.files.pointers)
      const originalRename = fs.renameSync
      let injected = 0
      fs.renameSync = function (from, to) {
        if (typeof from === 'string' && typeof to === 'string') {
          const fromTemp = path.basename(from).startsWith('.tmp-m1-rollback-')
          const markerWrite = path.basename(from).includes('.engram-store.') && path.basename(to) === 'engram-store.json'
          const hit = (mode === 'first-install' && fromTemp && to === path.join(root, 'gam', 'graph', 'nodes.jsonl'))
            || (mode === 'second-install' && fromTemp && to === path.join(root, 'gam', 'graph', 'pointers.jsonl'))
            || (mode === 'marker' && markerWrite)
            || (mode === 'quarantine-main' && from === path.join(root, 'engram.sqlite3') && to.startsWith(path.join(root, 'forensics') + path.sep))
          if (hit && injected === 0) { injected++; const error = new Error('injected EIO in rollback rename: ' + mode); error.code = 'EIO'; throw error }
        }
        return originalRename.apply(this, arguments)
      }
      let error = null
      try { await applyM1Rollback({ dataDir: root, exportDir: outDir, runId: 'inject01' }) } catch (caught) { error = caught } finally { fs.renameSync = originalRename }
      assert.equal(injected, 1, 'the intended filesystem rename must actually have been reached')
      assert.ok(error, 'injected fault must surface to the caller')
      assert.equal(error.code, 'EIO')
      assert.equal(error.rollback.recoveryCompleted, true, 'journal recovery converges before returning control')
      assert.equal(error.rollback.pendingRecovery, false)
      if (mode === 'quarantine-main') {
        // Marker already committed: recovery rolls forward, never reverts to mixed/old text.
        assert.equal(error.rollback.committed, true); assert.equal(error.rollback.markerWritten, true); assert.equal(error.rollback.oldTreeRestored, false)
        assert.equal(readStoreState(root).backend, 'legacy')
        assert.equal(pendingTxs(root).length, 0); assertLockGone(root); assert.deepEqual(rollbackTemps(root), [])
        assert.equal(sha256File(path.join(root, 'gam', 'graph', 'nodes.jsonl')), exported.manifest.streams.nodes.sha256)
        assert.equal(sha256File(path.join(root, 'gam', 'graph', 'pointers.jsonl')), exported.manifest.streams.pointers.sha256)
        const forensicDb = path.join(root, 'forensics', error.rollback.rollbackId, 'engram.sqlite3')
        assert.ok(fs.statSync(forensicDb).size > 0)
        const forensic = openReadOnly(forensicDb); try { assert.ok(forensic.prepare('SELECT node_id FROM gam_nodes WHERE node_id=?').get(p.fact.nodeId)) } finally { forensic.close() }
        const old = openGraphStore({ root: path.join(root, 'gam') })
        try { assert.equal(old.verify().ok, true); assert.equal(old.getNode(p.fact.nodeId).statement, p.statement) } finally { old.close() }
      } else {
        assert.equal(error.rollback.committed, false); assert.equal(error.rollback.markerWritten, false); assert.equal(error.rollback.oldTreeRestored, true)
        assert.equal(readStoreState(root).backend, 'sqlite')
        assert.equal(pendingTxs(root).length, 0); assertLockGone(root); assert.deepEqual(rollbackTemps(root), [])
        assert.deepEqual(fs.readFileSync(path.join(root, 'gam', 'graph', 'nodes.jsonl')), oldNodes, 'old nodes restored byte-for-byte')
        assert.deepEqual(fs.readFileSync(path.join(root, 'gam', 'graph', 'pointers.jsonl')), oldPointers, 'old pointers restored byte-for-byte')
        const actor = await openWriteActor({ dataDir: root, actor: 'agent:inject-read' }); try { const stats = await actor.stats(); assert.equal(stats.schemaVersion, 1); assert.equal(stats.state, 'ready') } finally { await actor.close() }
      }
    })
  }
})

test('M1-ROLLBACK-ATOMIC real SIGKILL at journal/install/marker/post-commit points converges on next open', async (t) => {
  const points = ['rollback.after-journal', 'rollback.after-first-install', 'rollback.after-install', 'rollback.after-marker', 'rollback.after-quarantine-main', 'rollback.after-record']
  for (const point of points) {
    await t.test(point, async (st) => {
      const p = await prepared(st, 'kill' + point.split('.').slice(1).join('').slice(0, 8))
      const { root, outDir, exported } = p
      const killed = await runChild({ mode: 'apply', root, exportDir: outDir, runId: 'kill0001', crashAt: point })
      assert.equal(killed.crashed, true); assert.equal(killed.marker.point, point)
      assert.ok(killed.signal === 'SIGKILL' || killed.code !== 0, 'worker was really terminated while paused')
      // Immediately after the kill the durable journal is still present and blocks a blind second transaction.
      assert.equal(pendingTxs(root).length, 1, 'durable transaction journal survives SIGKILL')
      assert.equal(lockExists(root), true, 'the dead child left a stale writer lock; recovery must reclaim only stale locks')
      const recovery = await recoverM1Rollback({ dataDir: root })
      assert.equal(recovery.ok, true); assert.equal(recovery.recovered.length, 1); assert.equal(recovery.recovered[0].rollbackId, killed.marker.rollbackId)
      assert.equal(pendingTxs(root).length, 0); assertLockGone(root); assert.deepEqual(rollbackTemps(root), [])
      const committed = ['rollback.after-marker', 'rollback.after-quarantine-main', 'rollback.after-record'].includes(point)
      if (committed) {
        assert.equal(recovery.recovered[0].outcome, 'completed')
        assert.equal(readStoreState(root).backend, 'legacy')
        assert.equal(sha256File(path.join(root, 'gam', 'graph', 'nodes.jsonl')), exported.manifest.streams.nodes.sha256)
        assert.equal(sha256File(path.join(root, 'gam', 'graph', 'pointers.jsonl')), exported.manifest.streams.pointers.sha256)
        const forensicDir = path.join(root, 'forensics', recovery.recovered[0].rollbackId)
        assert.ok(fs.statSync(path.join(forensicDir, 'engram.sqlite3')).size > 0)
        assert.equal(JSON.parse(fs.readFileSync(recovery.recovered[0].recordPath, 'utf8')).rollbackId, recovery.recovered[0].rollbackId)
        const old = openGraphStore({ root: path.join(root, 'gam') })
        try { assert.equal(old.verify().ok, true); assert.equal(old.getNode(p.fact.nodeId).statement, p.statement); assert.equal(old.unresolved().length, 5) } finally { old.close() }
        const second = await recoverM1Rollback({ dataDir: root }); assert.deepEqual(second.recovered, [])
      } else {
        assert.equal(recovery.recovered[0].outcome, 'restored-old')
        assert.equal(readStoreState(root).backend, 'sqlite')
        assert.equal(fs.statSync(path.join(root, 'gam', 'graph', 'nodes.jsonl')).size, fs.statSync(p.fixture.files.nodes).size)
        assert.equal(fs.statSync(path.join(root, 'gam', 'graph', 'pointers.jsonl')).size, fs.statSync(p.fixture.files.pointers).size)
        // The fixture emits pretty JSON, whereas the later export canonicalizes. Untouched pre-rollback files must keep their original hash.
        assert.equal(sha256File(path.join(root, 'gam', 'graph', 'nodes.jsonl')), p.oldNodesSha)
        assert.equal(sha256File(path.join(root, 'gam', 'graph', 'pointers.jsonl')), p.oldPointersSha)
        // SQLite still opens and the post-import fact is still there; rollback did not switch authority.
        const actor = await openWriteActor({ dataDir: root, actor: 'agent:recover-read' }); try { const stats = await actor.stats(); assert.equal(stats.schemaVersion, 1); assert.equal(stats.state, 'ready') } finally { await actor.close() }
        const again = await exportM1Rollback({ dataDir: root, outDir: outDir + '-again', runId: 'again001' }); assert.equal(again.ok, true)
      }
    })
  }
})

test('M1-ROLLBACK-ATOMIC recovery itself is crash-idempotent (kill during undo and during committed cleanup)', async (t) => {
  await t.test('undo-after-first-old-restore', async (st) => {
    const p = await prepared(st, 'recundo')
    const first = await runChild({ mode: 'apply', root: p.root, exportDir: p.outDir, runId: 'recover1', crashAt: 'rollback.after-first-install' })
    assert.equal(first.marker.point, 'rollback.after-first-install')
    const interrupted = await runChild({ mode: 'recover', root: p.root, crashAt: 'rollback.recovery.after-first-restore' })
    assert.equal(interrupted.marker.point, 'rollback.recovery.after-first-restore')
    assert.equal(readStoreState(p.root).backend, 'sqlite'); assert.equal(pendingTxs(p.root).length, 1, 'killed recovery leaves its journal for another retry')
    const done = await runChild({ mode: 'recover', root: p.root })
    assert.equal(done.done.recovered[0].outcome, 'restored-old')
    assert.equal(readStoreState(p.root).backend, 'sqlite'); assert.equal(pendingTxs(p.root).length, 0); assertLockGone(p.root); assert.deepEqual(rollbackTemps(p.root), [])
    assert.equal(sha256File(path.join(p.root, 'gam', 'graph', 'nodes.jsonl')), p.oldNodesSha)
    assert.equal(sha256File(path.join(p.root, 'gam', 'graph', 'pointers.jsonl')), p.oldPointersSha)
  })
  await t.test('redo-kill-after-reinstall', async (st) => {
    const p = await prepared(st, 'recredo')
    const first = await runChild({ mode: 'apply', root: p.root, exportDir: p.outDir, runId: 'recover2', crashAt: 'rollback.after-marker' })
    assert.equal(first.marker.point, 'rollback.after-marker')
    const interrupted = await runChild({ mode: 'recover', root: p.root, crashAt: 'rollback.recovery.after-reinstall' })
    assert.equal(interrupted.marker.point, 'rollback.recovery.after-reinstall')
    assert.equal(readStoreState(p.root).backend, 'legacy'); assert.equal(pendingTxs(p.root).length, 1)
    const done = await runChild({ mode: 'recover', root: p.root })
    assert.equal(done.done.recovered[0].outcome, 'completed')
    assert.equal(readStoreState(p.root).backend, 'legacy'); assert.equal(pendingTxs(p.root).length, 0); assertLockGone(p.root); assert.deepEqual(rollbackTemps(p.root), [])
    assert.equal(sha256File(path.join(p.root, 'gam', 'graph', 'nodes.jsonl')), p.exported.manifest.streams.nodes.sha256)
    assert.ok(fs.statSync(path.join(p.root, 'forensics', done.done.recovered[0].rollbackId, 'engram.sqlite3')).size > 0)
  })
  await t.test('redo-kill-after-record-before-retire', async (st) => {
    const p = await prepared(st, 'recrecord')
    const first = await runChild({ mode: 'apply', root: p.root, exportDir: p.outDir, runId: 'recover3', crashAt: 'rollback.after-marker' })
    assert.equal(first.marker.point, 'rollback.after-marker')
    const interrupted = await runChild({ mode: 'recover', root: p.root, crashAt: 'rollback.recovery.after-record' })
    assert.equal(interrupted.marker.point, 'rollback.recovery.after-record')
    assert.equal(readStoreState(p.root).backend, 'legacy'); assert.equal(pendingTxs(p.root).length, 1)
    // SQLite main file is already quarantined here; journal old/new snapshots are still intact.
    assert.equal(fs.existsSync(path.join(p.root, 'engram.sqlite3')), false)
    const done = await runChild({ mode: 'recover', root: p.root })
    assert.equal(done.done.recovered[0].outcome, 'completed')
    assert.equal(readStoreState(p.root).backend, 'legacy'); assert.equal(pendingTxs(p.root).length, 0); assertLockGone(p.root); assert.deepEqual(rollbackTemps(p.root), [])
    assert.ok(fs.existsSync(path.join(p.root, 'forensics', done.done.recovered[0].rollbackId, 'rollback-record.json')))
    const again = await runChild({ mode: 'recover', root: p.root }); assert.deepEqual(again.done.recovered, [])
  })
})

test('M1-ROLLBACK-ATOMIC stale child is auto-converged by next apply; corrupt snapshot refuses before touching targets', async (t) => {
  await t.test('next apply auto-recovers then commits a fresh consistent rollback', async (st) => {
    const p = await prepared(st, 'autoretry')
    const killed = await runChild({ mode: 'apply', root: p.root, exportDir: p.outDir, runId: 'autokill', crashAt: 'rollback.after-first-install' })
    assert.equal(killed.marker.point, 'rollback.after-first-install')
    assert.equal(readStoreState(p.root).backend, 'sqlite'); assert.equal(pendingTxs(p.root).length, 1); assert.equal(lockExists(p.root), true)
    // No explicit recoverM1Rollback call: apply must finish the dead child's journal, reclaim its stale lock, then start again.
    const applied = await applyM1Rollback({ dataDir: p.root, exportDir: p.outDir, runId: 'autore01' })
    assert.equal(applied.ok, true); assert.equal(applied.status, 'rolled-back')
    assert.equal(readStoreState(p.root).backend, 'legacy')
    assert.equal(pendingTxs(p.root).length, 0); assertLockGone(p.root); assert.deepEqual(rollbackTemps(p.root), [])
    assert.equal(sha256File(path.join(p.root, 'gam', 'graph', 'nodes.jsonl')), p.exported.manifest.streams.nodes.sha256)
    assert.equal(sha256File(path.join(p.root, 'gam', 'graph', 'pointers.jsonl')), p.exported.manifest.streams.pointers.sha256)
    assert.ok(fs.statSync(path.join(p.root, 'forensics', applied.rollbackId, 'engram.sqlite3')).size > 0)
    assert.ok(fs.existsSync(applied.recordPath))
    const old = openGraphStore({ root: path.join(p.root, 'gam') })
    try { assert.equal(old.verify().ok, true); assert.equal(old.getNode(p.fact.nodeId).statement, p.statement); assert.equal(old.unresolved().length, 5) } finally { old.close() }
    const again = await recoverM1Rollback({ dataDir: p.root }); assert.deepEqual(again.recovered, [])
  })
  await t.test('corrupt journal snapshot refuses without changing any target; repair then recovers', async (st) => {
    const p = await prepared(st, 'corruptsnap')
    const killed = await runChild({ mode: 'apply', root: p.root, exportDir: p.outDir, runId: 'badsnap1', crashAt: 'rollback.after-first-install' })
    assert.equal(killed.marker.point, 'rollback.after-first-install')
    const txName = pendingTxs(p.root)[0]
    const snapshot = path.join(p.root, 'forensics', txName, 'new', 'pointers.jsonl')
    const expectedSnapshot = fs.readFileSync(snapshot)
    fs.appendFileSync(snapshot, Buffer.from('corrupt-tail'))
    const beforeNodes = fs.readFileSync(path.join(p.root, 'gam', 'graph', 'nodes.jsonl'))
    const beforePointers = fs.readFileSync(path.join(p.root, 'gam', 'graph', 'pointers.jsonl'))
    await assert.rejects(recoverM1Rollback({ dataDir: p.root }), (error) => error.code === 'M1_ROLLBACK_RECOVERY_FAILED' && /snapshot is corrupt/.test(error.message))
    assert.equal(pendingTxs(p.root).length, 1, 'corrupt journal stays pending for forensic inspection or repair')
    assert.deepEqual(fs.readFileSync(path.join(p.root, 'gam', 'graph', 'nodes.jsonl')), beforeNodes, 'validation happens before changing target nodes')
    assert.deepEqual(fs.readFileSync(path.join(p.root, 'gam', 'graph', 'pointers.jsonl')), beforePointers, 'validation happens before changing target pointers')
    fs.writeFileSync(snapshot, expectedSnapshot)
    const recovered = await recoverM1Rollback({ dataDir: p.root })
    assert.equal(recovered.recovered[0].outcome, 'restored-old')
    assert.equal(readStoreState(p.root).backend, 'sqlite'); assert.equal(pendingTxs(p.root).length, 0); assertLockGone(p.root)
    assert.equal(sha256File(path.join(p.root, 'gam', 'graph', 'nodes.jsonl')), p.oldNodesSha)
    assert.equal(sha256File(path.join(p.root, 'gam', 'graph', 'pointers.jsonl')), p.oldPointersSha)
  })
  await t.test('orphan transaction directory from pre-journal preparation is retired safely', async (st) => {
    const p = await prepared(st, 'orphanprep')
    const beforeNodes = sha256File(path.join(p.root, 'gam', 'graph', 'nodes.jsonl'))
    const beforePointers = sha256File(path.join(p.root, 'gam', 'graph', 'pointers.jsonl'))
    // Simulates SIGKILL while copying snapshots, before journal.json is published: no target was ever touched.
    const orphan = path.join(p.root, 'forensics', '.m1-rollback-txn-rollback-orphan123')
    fs.mkdirSync(path.join(orphan, 'old'), { recursive: true }); fs.mkdirSync(path.join(orphan, 'new'), { recursive: true })
    fs.writeFileSync(path.join(orphan, 'old', 'nodes.jsonl'), Buffer.from('partial snapshot, not active'))
    const recovered = await recoverM1Rollback({ dataDir: p.root })
    assert.equal(recovered.orphansRemoved, 1); assert.deepEqual(recovered.recovered, []); assert.equal(pendingTxs(p.root).length, 0)
    assert.equal(readStoreState(p.root).backend, 'sqlite')
    assert.equal(sha256File(path.join(p.root, 'gam', 'graph', 'nodes.jsonl')), beforeNodes)
    assert.equal(sha256File(path.join(p.root, 'gam', 'graph', 'pointers.jsonl')), beforePointers)
  })
})
