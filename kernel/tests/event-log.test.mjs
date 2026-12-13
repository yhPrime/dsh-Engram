/**
 * P1 事件层与原文页（计划书 §5）：append-only 零丢失、重启不重、坏尾修复、哈希链自检、原文页内容寻址。
 * Run: node kernel/tests/event-log.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  GENESIS_HASH,
  canonicalJson,
  openEventLog,
  readEvents,
  repairEventLogTail,
  sha256Hex,
} from '../event/event-log.js'
import { openPageStore } from '../event/page-store.js'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-event-'))
}

function cleanup(root) {
  try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ }
}

function listSegmentFiles(root) {
  const dir = path.join(root, 'events')
  return fs.readdirSync(dir).filter((name) => /^events-\d{6,}\.jsonl$/u.test(name)).sort()
    .map((name) => path.join(dir, name))
}

function rawLines(root) {
  return listSegmentFiles(root).flatMap((file) => fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== ''))
}

test('append/read 100 turns: seq, prev chain, verify and payload intact', () => {
  const root = tempRoot()
  try {
    const log = openEventLog({ root, now: () => Date.parse('2026-12-11T00:00:00Z') })
    let prev = GENESIS_HASH
    for (let turn = 1; turn <= 100; turn += 1) {
      const result = log.append({
        kind: 'record',
        actor: 'agent',
        session: 'session-test',
        turn,
        source: { kind: 'tool', ref: 'engram_record' },
        payload: { text: `第 ${turn} 轮原话：记忆与经验`, note: '中文/emoji 🧠', n: turn },
      })
      assert.equal(result.seq, turn)
      const last = log.readAll({ from: turn, to: turn })[0]
      assert.equal(last.id, result.id)
      assert.equal(last.prev, prev)
      assert.equal(last.prev, turn === 1 ? GENESIS_HASH : log.readAll({ from: turn - 1, to: turn - 1 })[0].hash)
      prev = result.hash
    }
    const all = log.readAll()
    assert.equal(all.length, 100)
    assert.equal(all[0].seq, 1)
    assert.equal(all[99].payload.text, '第 100 轮原话：记忆与经验')
    assert.equal(all[42].payload.n, 43)
    assert.deepEqual(log.tail(2).map((event) => event.seq), [99, 100])
    const report = log.verify()
    assert.equal(report.ok, true, JSON.stringify(report.errors))
    assert.equal(report.events, 100)
    assert.equal(report.lastSeq, 100)
    log.close()
  } finally { cleanup(root) }
})

test('restart: no loss, no duplicate, earlier bytes untouched', () => {
  const root = tempRoot()
  try {
    const first = openEventLog({ root })
    for (let turn = 1; turn <= 5; turn += 1) {
      first.append({ kind: 'record', actor: 'agent', turn, payload: { text: 'turn ' + turn } })
    }
    const bytesBefore = listSegmentFiles(root).map((file) => sha256Hex(fs.readFileSync(file, 'utf8')))
    first.close()

    const second = openEventLog({ root })
    assert.equal(second.stats().lastSeq, 5)
    // 重开不改旧字节
    assert.deepEqual(listSegmentFiles(root).map((file) => sha256Hex(fs.readFileSync(file, 'utf8'))), bytesBefore)
    second.append({ kind: 'feedback', actor: 'tool', turn: 5, payload: { outcome: 'success' } })
    second.close()

    const third = openEventLog({ root })
    const all = third.readAll()
    assert.equal(all.length, 6)
    assert.deepEqual(all.map((event) => event.seq), [1, 2, 3, 4, 5, 6])
    assert.equal(new Set(all.map((event) => event.id)).size, 6)
    assert.equal(third.verify().ok, true)
    third.close()
  } finally { cleanup(root) }
})

test('100-turn zero loss: original text and tool pointers read back byte-identical', () => {
  const root = tempRoot()
  try {
    const expected = []
    const log = openEventLog({ root })
    for (let turn = 1; turn <= 100; turn += 1) {
      const text = `原话#${turn}：${'记忆'.repeat(turn % 7)} 「不只是经验了，是记忆。」`
      const payload = { text, tool: { name: 'engram_record', argsHash: sha256Hex('args-' + turn) }, turn }
      expected.push(payload)
      log.append({ kind: 'record', actor: 'user', session: { id: 's-1' }, turn, payload })
    }
    log.close()

    const reopened = openEventLog({ root })
    const all = reopened.readAll()
    assert.equal(all.length, 100)
    assert.equal(rawLines(root).length, 100)
    for (let index = 0; index < all.length; index += 1) {
      assert.equal(all[index].payload.text, expected[index].text)
      assert.equal(all[index].payload.turn, expected[index].turn)
      assert.equal(all[index].payload.tool.argsHash, expected[index].tool.argsHash)
    }
    assert.equal(reopened.verify().ok, true)
    reopened.close()
  } finally { cleanup(root) }
})

test('single writer: second open is rejected while lock is held', () => {
  const root = tempRoot()
  try {
    const first = openEventLog({ root })
    first.append({ kind: 'record', payload: { n: 1 } })
    assert.throws(() => openEventLog({ root, lockWaitMs: 80 }), (error) => error && error.code === 'EVENT_LOG_LOCKED')
    first.close()
    const second = openEventLog({ root, lockWaitMs: 500 })
    assert.equal(second.stats().lastSeq, 1)
    second.close()
  } finally { cleanup(root) }
})

test('partial tail: open fails clearly, repair drops only the half line', () => {
  const root = tempRoot()
  try {
    const log = openEventLog({ root })
    log.append({ kind: 'record', payload: { n: 1 } })
    log.append({ kind: 'record', payload: { n: 2 } })
    log.close()
    const file = listSegmentFiles(root)[0]
    fs.appendFileSync(file, '{"seq":3,"partial":true', 'utf8')
    assert.throws(() => openEventLog({ root }), (error) => error && error.code === 'EVENT_LOG_CORRUPT')
    const repaired = repairEventLogTail({ root })
    assert.equal(repaired.removedBytes > 0, true)
    const reopened = openEventLog({ root })
    assert.deepEqual(reopened.readAll().map((event) => event.seq), [1, 2])
    assert.equal(reopened.verify().ok, true)
    reopened.close()
  } finally { cleanup(root) }
})

test('tamper: hash chain detects an edited payload line', () => {
  const root = tempRoot()
  try {
    const log = openEventLog({ root })
    log.append({ kind: 'record', payload: { text: '原始一' } })
    log.append({ kind: 'record', payload: { text: '原始二' } })
    log.append({ kind: 'record', payload: { text: '原始三' } })
    log.close()
    const file = listSegmentFiles(root)[0]
    const text = fs.readFileSync(file, 'utf8').replace('原始二', '被篡改')
    fs.writeFileSync(file, text, 'utf8')
    const reopened = openEventLog({ root })
    const report = reopened.verify()
    assert.equal(report.ok, false)
    assert.equal(report.errors.some((item) => /hash mismatch|id mismatch/u.test(item.reason)), true)
    reopened.close()
  } finally { cleanup(root) }
})

test('page store: content-addressed, immutable, sha-verified', () => {
  const root = tempRoot()
  try {
    const pages = openPageStore({ root, now: () => Date.parse('2026-12-11T01:00:00Z') })
    const text = '原话页面：不只是经验了，是记忆。\n第二行\t制表符'
    const first = pages.put({ text, sessionId: 's-1', seqFrom: 10, seqTo: 12, tokenCount: 18, sourceVersion: 4 })
    const second = pages.put({ text, sessionId: 's-2' })
    assert.equal(first.created, true)
    assert.equal(second.created, false)
    assert.equal(second.pageId, first.pageId)
    assert.match(first.pageId, /^page_[a-f0-9]{64}$/u)
    const loaded = pages.get(first.pageId)
    assert.equal(loaded.text, text)
    assert.equal(loaded.tokenCount, 18)
    assert.equal(loaded.sourceVersion, 4)
    assert.equal(pages.has(first.pageId), true)
    assert.equal(pages.get('page_' + '0'.repeat(64)), null)
    assert.throws(() => pages.put({ text: '' }), (error) => error && error.code === 'PAGE_EMPTY')
    const listed = pages.list({ sessionId: 's-1' })
    assert.equal(listed.total, 1)
    assert.equal(pages.verify().ok, true)

    // 直接改磁盘上的 text：读时重算 sha 必须报 PAGE_CORRUPT
    const file = path.join(root, 'pages', first.pageId.slice(5, 7), first.pageId.slice(5) + '.json')
    const meta = JSON.parse(fs.readFileSync(file, 'utf8'))
    meta.text = '被篡改的页面'
    fs.writeFileSync(file, JSON.stringify(meta), 'utf8')
    assert.throws(() => pages.get(first.pageId), (error) => error && error.code === 'PAGE_CORRUPT')
  } finally { cleanup(root) }
})

test('append latency: p95 under 50ms for 200 events (fsync off)', () => {
  const root = tempRoot()
  try {
    const log = openEventLog({ root })
    const samples = []
    for (let index = 1; index <= 200; index += 1) {
      const started = process.hrtime.bigint()
      log.append({ kind: 'record', turn: index, payload: { text: 'x'.repeat(200), index } })
      samples.push(Number(process.hrtime.bigint() - started) / 1e6)
    }
    samples.sort((a, b) => a - b)
    const p95 = samples[Math.floor(samples.length * 0.95)]
    assert.ok(p95 < 50, 'p95 append latency ' + p95.toFixed(3) + 'ms')
    console.log('      append p95 = ' + p95.toFixed(3) + ' ms')
    log.close()
  } finally { cleanup(root) }
})

test('canonicalJson: stable order and rejects non-JSON values', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}')
  assert.equal(canonicalJson({ a: undefined, b: [1, undefined, 2] }), '{"b":[1,null,2]}')
  assert.throws(() => canonicalJson({ n: Number.NaN }), /non-finite/u)
  const circular = {}
  circular.self = circular
  assert.throws(() => canonicalJson(circular), /circular/u)
})
