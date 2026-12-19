/**
 * Regression for Windows exFAT hard-link fallback in the L0 persistence layer.
 * Real D: exFAT linkSync(temp, final) returns EISDIR for fresh ordinary files.
 * Deterministic fault injection below simulates that exact errno only at the
 * linkSync step. M1-L0-EXFAT-07 uses the real temp filesystem; set
 * ENGRAM_L0_NATIVE_EXFAT_EISDIR=1 there to require observing native EISDIR.
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { putImmutableObject, putNewSegment, sha256Hex, L0_CODES } from '../persistence/l0-store.js'

const roots = new Set()
function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-l0-exfat-'))
  roots.add(root)
  return root
}
after(() => {
  const failed = []
  for (const root of roots) {
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }) }
    catch (error) { if (fs.existsSync(root)) failed.push(root + ': ' + error.code) }
  }
  roots.clear()
  if (failed.length) throw new Error('l0 exfat regression temp cleanup failed: ' + failed.join(', '))
})

function fullFor(root, rel) { return path.join(root, ...rel.split('/')) }
function errno(code, message = 'simulated ' + code) {
  const error = new Error(message)
  error.code = code
  return error
}
/** Replace fs.linkSync only; all other fs calls (including rename/unlink) stay native. */
function injectLinkError(code) {
  const original = fs.linkSync
  let calls = 0
  fs.linkSync = function (tmp, full) {
    calls += 1
    void tmp
    void full
    throw errno(code, 'simulated ' + code + ' from linkSync')
  }
  return { calls: () => calls, restore: () => { fs.linkSync = original } }
}

test('M1-L0-EXFAT-01 EISDIR fallback publishes immutable object, reads back, reuses identical target and leaves no partial', () => {
  const root = tempRoot()
  const payload = Buffer.from('exFAT fallback durable payload\nsecond line 🧭 trailing bytes', 'utf8')
  const expected = sha256Hex(payload)
  const rel = 'l0/pages/' + expected.slice(0, 2) + '/' + expected + '.txt'
  const full = fullFor(root, rel)
  const link = injectLinkError('EISDIR')
  try {
    const first = putImmutableObject(root, rel, payload)
    assert.equal(first.relPath, rel)
    assert.equal(first.fullPath, full)
    assert.equal(first.created, true)
    assert.equal(first.bytes, payload.length)
    assert.equal(first.sha256, expected)
    assert.equal(link.calls(), 1, 'publish really reached linkSync and handled EISDIR')
    assert.deepEqual(fs.readFileSync(full), payload)
    assert.equal(sha256Hex(fs.readFileSync(full)), expected)
    assert.deepEqual(fs.readdirSync(path.dirname(full)), [path.basename(full)], 'renamed temp leaves only the immutable target')

    const second = putImmutableObject(root, rel, Buffer.from(payload))
    assert.equal(second.created, false)
    assert.equal(second.bytes, payload.length)
    assert.equal(second.sha256, expected)
    assert.equal(link.calls(), 1, 'existing identical target is verified and reused without another link attempt')
    assert.deepEqual(fs.readFileSync(full), payload)
    assert.deepEqual(fs.readdirSync(path.dirname(full)), [path.basename(full)])
  } finally { link.restore() }
})

test('M1-L0-EXFAT-02 existing divergent target is rejected with HASH_MISMATCH and never overwritten', () => {
  const root = tempRoot()
  const rel = 'l0/blobs/cd/divergent.bin'
  const full = fullFor(root, rel)
  const original = Buffer.from('already committed immutable bytes')
  const attempted = Buffer.from('attacker replacement bytes')
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, original)
  const link = injectLinkError('EISDIR')
  try {
    assert.throws(() => putImmutableObject(root, rel, attempted), (error) => {
      assert.equal(error.code, L0_CODES.HASH_MISMATCH)
      assert.equal(error.details.relPath, rel)
      assert.equal(error.details.expectedHash, sha256Hex(attempted))
      assert.equal(error.details.actualHash, sha256Hex(original))
      return true
    })
    assert.equal(link.calls(), 0, 'pre-existing target is checked before any link attempt')
    assert.deepEqual(fs.readFileSync(full), original, 'rejected content must not replace the committed object')
    assert.deepEqual(fs.readdirSync(path.dirname(full)), [path.basename(full)])
  } finally { link.restore() }
})

test('M1-L0-EXFAT-03 unsupported-link race rechecks the winner: identical is reused, divergent is rejected intact', () => {
  const root = tempRoot()
  const sameRel = 'l0/pages/aa/winner-same.txt'
  const diffRel = 'l0/pages/bb/winner-different.txt'
  const sameFull = fullFor(root, sameRel)
  const diffFull = fullFor(root, diffRel)
  const wanted = Buffer.from('the intended immutable payload')
  const winner = Buffer.from(wanted)
  const divergentWinner = Buffer.from('a different immutable payload already won')
  const loser = Buffer.from('this writer must never replace the winner')
  const originalLink = fs.linkSync
  let calls = 0
  fs.linkSync = function (tmp, full) {
    calls += 1
    // Model another cooperative writer publishing between our first existsSync
    // and the unsupported linkSync returning an error.
    if (full === sameFull) fs.writeFileSync(full, winner)
    else if (full === diffFull) fs.writeFileSync(full, divergentWinner)
    else assert.fail('unexpected link target ' + full)
    void tmp
    throw errno('EISDIR', 'simulated EISDIR from linkSync')
  }
  try {
    const reused = putImmutableObject(root, sameRel, wanted)
    assert.equal(reused.created, false)
    assert.equal(reused.sha256, sha256Hex(winner))
    assert.equal(reused.bytes, winner.length)
    assert.deepEqual(fs.readFileSync(sameFull), winner)
    assert.deepEqual(fs.readdirSync(path.dirname(sameFull)), [path.basename(sameFull)], 'our temp is removed after winner reuse')

    assert.throws(() => putImmutableObject(root, diffRel, loser), (error) => {
      assert.equal(error.code, L0_CODES.HASH_MISMATCH)
      assert.equal(error.details.expectedHash, sha256Hex(loser))
      assert.equal(error.details.actualHash, sha256Hex(divergentWinner))
      return true
    })
    assert.equal(calls, 2)
    assert.deepEqual(fs.readFileSync(diffFull), divergentWinner, 'rename fallback is never reached after a divergent winner')
    assert.deepEqual(fs.readdirSync(path.dirname(diffFull)), [path.basename(diffFull)], 'our temp is removed after rejecting the divergent winner')
  } finally { fs.linkSync = originalLink }
})

test('M1-L0-EXFAT-04 fallback rename failure removes the temp, leaves no target, and a later retry succeeds', () => {
  const root = tempRoot()
  const payload = Buffer.from('retry after failed rename')
  const expected = sha256Hex(payload)
  const rel = 'l0/pages/ee/' + expected + '.txt'
  const full = fullFor(root, rel)
  const link = injectLinkError('EISDIR')
  const originalRename = fs.renameSync
  fs.renameSync = function (from, to) {
    if (String(to).startsWith(root)) throw errno('EIO', 'simulated rename failure')
    return originalRename.call(fs, from, to)
  }
  try {
    assert.throws(() => putImmutableObject(root, rel, payload), (error) => {
      assert.equal(error.code, 'EIO')
      return true
    })
    assert.equal(link.calls(), 1)
    assert.equal(fs.existsSync(full), false, 'failed publish must not expose a target')
    assert.deepEqual(fs.readdirSync(path.dirname(full)), [], 'fsynced temp was cleaned up, no .partial remains')
    fs.renameSync = originalRename
    const retried = putImmutableObject(root, rel, payload)
    assert.equal(retried.created, true)
    assert.equal(retried.sha256, expected)
    assert.equal(link.calls(), 2)
    assert.deepEqual(fs.readFileSync(full), payload)
    assert.deepEqual(fs.readdirSync(path.dirname(full)), [path.basename(full)])
  } finally {
    link.restore()
    fs.renameSync = originalRename
  }
})

test('M1-L0-EXFAT-05 putNewSegment EISDIR fallback appends a new cold segment and rejects an existing name without overwrite', () => {
  const root = tempRoot()
  const payload = Buffer.from('cold segment bytes on exfat')
  const expected = sha256Hex(payload)
  const rel = 'cold/segments/cold-rv-exfat-1.seg'
  const full = fullFor(root, rel)
  const link = injectLinkError('EISDIR')
  try {
    const first = putNewSegment(root, rel, payload)
    assert.equal(first.relPath, rel)
    assert.equal(first.fullPath, full)
    assert.equal(first.bytes, payload.length)
    assert.equal(first.sha256, expected)
    assert.equal(link.calls(), 1)
    assert.deepEqual(fs.readFileSync(full), payload)
    assert.deepEqual(fs.readdirSync(path.dirname(full)), [path.basename(full)])

    assert.throws(() => putNewSegment(root, rel, Buffer.from('must not replace segment')), (error) => {
      assert.equal(error.code, L0_CODES.INVALID)
      return true
    })
    assert.equal(link.calls(), 1, 'existing cold segment is rejected before any link attempt')
    assert.deepEqual(fs.readFileSync(full), payload)
    assert.deepEqual(fs.readdirSync(path.dirname(full)), [path.basename(full)])
  } finally { link.restore() }
})

test('M1-L0-EXFAT-06 cold-segment unsupported-link race rejects a fresh divergent winner intact and cleans our temp', () => {
  const root = tempRoot()
  const rel = 'cold/segments/cold-rv-winner.seg'
  const full = fullFor(root, rel)
  const winner = Buffer.from('an already append-only cold winner')
  const originalLink = fs.linkSync
  let calls = 0
  fs.linkSync = function (tmp, target) {
    calls += 1
    assert.equal(target, full)
    fs.writeFileSync(target, winner)
    void tmp
    throw errno('EISDIR', 'simulated EISDIR from linkSync')
  }
  try {
    assert.throws(() => putNewSegment(root, rel, Buffer.from('loser cold bytes')), (error) => {
      assert.equal(error.code, L0_CODES.INVALID)
      return true
    })
    assert.equal(calls, 1)
    assert.deepEqual(fs.readFileSync(full), winner)
    assert.deepEqual(fs.readdirSync(path.dirname(full)), [path.basename(full)], 'our temp is removed after rejecting the fresh existing segment')
  } finally { fs.linkSync = originalLink }
})

test('M1-L0-EXFAT-07 cold-segment fallback rename failure removes the temp, leaves no target, and a later retry succeeds', () => {
  const root = tempRoot()
  const payload = Buffer.from('cold retry after failed rename')
  const expected = sha256Hex(payload)
  const rel = 'cold/segments/cold-rv-retry.seg'
  const full = fullFor(root, rel)
  const link = injectLinkError('EISDIR')
  const originalRename = fs.renameSync
  fs.renameSync = function (from, to) {
    if (String(to).startsWith(root)) throw errno('EIO', 'simulated rename failure')
    return originalRename.call(fs, from, to)
  }
  try {
    assert.throws(() => putNewSegment(root, rel, payload), (error) => {
      assert.equal(error.code, 'EIO')
      return true
    })
    assert.equal(link.calls(), 1)
    assert.equal(fs.existsSync(full), false)
    assert.deepEqual(fs.readdirSync(path.dirname(full)), [], 'no .partial remains after failed cold segment rename')
    fs.renameSync = originalRename
    const retried = putNewSegment(root, rel, payload)
    assert.equal(retried.sha256, expected)
    assert.equal(retried.bytes, payload.length)
    assert.equal(link.calls(), 2)
    assert.deepEqual(fs.readFileSync(full), payload)
    assert.deepEqual(fs.readdirSync(path.dirname(full)), [path.basename(full)])
  } finally {
    link.restore()
    fs.renameSync = originalRename
  }
})

test('M1-L0-EXFAT-09 native EEXIST race reuses only an identical winner and removes the losing temp in both branches', () => {
  const root = tempRoot()
  const sameRel = 'l0/pages/ac/eexist-same.txt'
  const diffRel = 'l0/pages/ad/eexist-different.txt'
  const sameFull = fullFor(root, sameRel)
  const diffFull = fullFor(root, diffRel)
  const wanted = Buffer.from('intended payload for EEXIST winner reuse')
  const winner = Buffer.from(wanted)
  const divergentWinner = Buffer.from('different committed EEXIST winner')
  const loser = Buffer.from('loser write must be removed and rejected')
  const originalLink = fs.linkSync
  let calls = 0
  fs.linkSync = function (tmp, full) {
    calls += 1
    assert.ok(fs.existsSync(tmp), 'the fsynced temp exists before the losing link race')
    if (full === sameFull) fs.writeFileSync(full, winner)
    else if (full === diffFull) fs.writeFileSync(full, divergentWinner)
    else assert.fail('unexpected link target ' + full)
    throw errno('EEXIST')
  }
  try {
    const reused = putImmutableObject(root, sameRel, wanted)
    assert.equal(reused.created, false)
    assert.equal(reused.sha256, sha256Hex(winner))
    assert.deepEqual(fs.readFileSync(sameFull), winner)
    assert.deepEqual(fs.readdirSync(path.dirname(sameFull)), [path.basename(sameFull)], 'EEXIST identical winner reuse must not leak our .partial temp')

    assert.throws(() => putImmutableObject(root, diffRel, loser), (error) => {
      assert.equal(error.code, L0_CODES.HASH_MISMATCH)
      assert.equal(error.details.actualHash, sha256Hex(divergentWinner))
      return true
    })
    assert.equal(calls, 2)
    assert.deepEqual(fs.readFileSync(diffFull), divergentWinner)
    assert.deepEqual(fs.readdirSync(path.dirname(diffFull)), [path.basename(diffFull)], 'EEXIST divergent winner rejection must not leak our .partial temp')
  } finally { fs.linkSync = originalLink }
})

test('M1-L0-EXFAT-08 native temp filesystem publishes and verifies both immutable kinds (strict EISDIR evidence optional on exFAT)', () => {
  const root = tempRoot()
  const object = Buffer.from('native temp filesystem object bytes 🧭')
  const segment = Buffer.from('native temp filesystem cold segment bytes')
  const objectRel = 'l0/pages/ff/native-' + sha256Hex(object) + '.txt'
  const segmentRel = 'cold/segments/cold-rv-native.seg'
  const originalLink = fs.linkSync
  const observed = []
  fs.linkSync = function (...args) {
    try { return originalLink.apply(fs, args) } catch (error) { observed.push(error.code); throw error }
  }
  try {
    const published = putImmutableObject(root, objectRel, object)
    const cold = putNewSegment(root, segmentRel, segment)
    assert.equal(published.created, true)
    assert.equal(published.sha256, sha256Hex(object))
    assert.deepEqual(fs.readFileSync(published.fullPath), object)
    assert.equal(cold.sha256, sha256Hex(segment))
    assert.deepEqual(fs.readFileSync(cold.fullPath), segment)
    assert.deepEqual(fs.readdirSync(path.dirname(published.fullPath)), [path.basename(published.fullPath)])
    assert.deepEqual(fs.readdirSync(path.dirname(cold.fullPath)), [path.basename(cold.fullPath)])
    assert.ok(observed.every((code) => ['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS', 'EISDIR'].includes(code)), 'native failures are limited to known unsupported-link codes: ' + observed.join(','))
    if (process.env.ENGRAM_L0_NATIVE_EXFAT_EISDIR === '1') {
      assert.deepEqual(observed, ['EISDIR', 'EISDIR'], 'D: exFAT native linkSync failure must be observed for both publishes')
    }
  } finally { fs.linkSync = originalLink }
})
