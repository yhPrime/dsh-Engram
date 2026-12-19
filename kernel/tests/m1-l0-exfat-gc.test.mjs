import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { openWriteActor } from '../persistence/write-actor.js'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { writeStoreStateAtomic } from '../persistence/paths.js'
import { openL0Store } from '../persistence/l0-store.js'

test('M1-L0-EXFAT-GC-01 zero-grace GC still finds an unreferenced file whose filesystem mtime is ahead of now; positive grace remains conservative', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-l0-exfat-gc-'))
  let actor = null
  let l0 = null
  try {
    const boot = openWriterConnection(path.join(dataDir, 'engram.sqlite3'))
    try { migrateDatabase(boot, { appliedBy: 'm1-l0-exfat-gc-test' }) } finally { boot.close() }
    writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'gen-' + crypto.randomUUID(), schemaVersion: 1 })
    actor = await openWriteActor({ dataDir, actor: 'm1-l0-exfat-gc-test', actorId: 'm1-l0-exfat-gc-test' })
    l0 = openL0Store({ dataDir, actor })
    // Real exFAT mtime rounds up (observed on D: more than a second ahead of
    // Date.now). This fixture makes the clock skew deterministic on any FS.
    const orphanRel = 'l0/pages/0a/orphan-ahead-of-clock.txt'
    const orphanFull = path.join(dataDir, ...orphanRel.split('/'))
    fs.mkdirSync(path.dirname(orphanFull), { recursive: true })
    fs.writeFileSync(orphanFull, 'unreferenced bytes must still be collectable with zero grace')
    const mtimeMs = fs.lstatSync(orphanFull).mtimeMs
    const nowMs = Math.floor(mtimeMs) - 2000
    assert.ok(nowMs - mtimeMs <= -2000 && nowMs < Date.now(), 'fixture clock is behind the file mtime, as with exFAT rounding')

    const dry = await l0.gcOrphans({ nowMs })
    assert.equal(dry.dryRun, true)
    assert.ok(dry.candidates.includes(orphanRel), 'default graceMs=0 must not skip an orphan because its mtime is ahead of now')
    assert.equal(dry.skippedRecent.includes(orphanRel), false)
    assert.ok(fs.existsSync(orphanFull), 'dry run never removes')

    const protectedGrace = await l0.gcOrphans({ nowMs, graceMs: 60_000, dryRun: false })
    assert.ok(protectedGrace.skippedRecent.includes(orphanRel), 'positive grace still protects a timestamp ahead of now')
    assert.equal(protectedGrace.candidates.includes(orphanRel), false)
    assert.deepEqual(protectedGrace.removed, [])
    assert.ok(fs.existsSync(orphanFull))

    const collected = await l0.gcOrphans({ nowMs, dryRun: false })
    assert.deepEqual(collected.candidates, [orphanRel])
    assert.deepEqual(collected.removed, [orphanRel])
    assert.equal(fs.existsSync(orphanFull), false)
  } finally {
    try { l0?.close() } catch { /* ignore */ }
    try { await actor?.close() } catch { /* ignore */ }
    try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) } catch { /* reported below */ }
    if (fs.existsSync(dataDir)) throw new Error('m1-l0-exfat-gc temp cleanup failed: ' + dataDir)
  }
})
