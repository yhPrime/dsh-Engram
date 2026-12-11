/**
 * P1 存储贯通验收：100 turn 事件→原文页→双粒度节点→跨层指针，重启零丢失、零重复。
 * Run: node kernel/tests/p1-storage-integration.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

import { openEventLog } from '../event/event-log.js'
import { openPageStore } from '../event/page-store.js'
import { openGraphStore } from '../graph/graph-store.js'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-p1-'))
}

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)]
}

test('100 turn 贯通：事件/页/节点/指针齐备，重启不丢不重', () => {
  const root = tempRoot()
  const eventIds = new Set()
  const pageIds = new Set()
  const eventLatency = []
  const nodeLatency = []
  try {
    const log = openEventLog({ root })
    const pages = openPageStore({ root })
    const graph = openGraphStore({
      root,
      resolveRef: (ref) => (ref.kind === 'event' ? eventIds.has(ref.id) : ref.kind === 'page' ? pageIds.has(ref.id) : null),
    })
    for (let turn = 1; turn <= 100; turn += 1) {
      const text = '第 ' + turn + ' 轮原话：先给数字，再给结论。'
      const eventStart = performance.now()
      const event = log.append({ kind: 'utterance', actor: 'user', session: 'session-p1', turn, source: { kind: 'session', ref: 'session-p1' }, payload: { role: 'user', text } })
      eventLatency.push(performance.now() - eventStart)
      eventIds.add(event.id)
      const page = pages.put({ text, sessionId: 'session-p1', seqFrom: turn, seqTo: turn })
      pageIds.add(page.pageId)
      const nodeStart = performance.now()
      const node = graph.putNode({ granularity: 'atomic', kind: 'fact', statement: text, idempotencyKey: 'turn-' + turn, sourceEventIds: [event.id], actor: 'tool' })
      nodeLatency.push(performance.now() - nodeStart)
      assert.equal(graph.linkPointer({ from: node.nodeId, to: { kind: 'event', id: event.id }, role: 'source' }).resolved, true)
      assert.equal(graph.linkPointer({ from: node.nodeId, to: { kind: 'page', id: page.pageId }, role: 'source' }).resolved, true)
    }
    assert.equal(log.readAll().length, 100)
    assert.equal(pages.stats().pages, 100)
    assert.equal(graph.stats().nodes, 100)
    assert.equal(graph.stats().edges, 200)
    assert.equal(graph.stats().unresolved, 0)
    assert.equal(graph.verify().ok, true, JSON.stringify(graph.verify().errors))
    assert.equal(log.verify().ok, true)
    assert.equal(pages.verify().ok, true)
    log.close()
    graph.close()

    const reopenedLog = openEventLog({ root })
    const reopenedPages = openPageStore({ root })
    const reopenedGraph = openGraphStore({ root })
    const events = reopenedLog.readAll()
    assert.equal(events.length, 100)
    assert.equal(events[0].payload.text, '第 1 轮原话：先给数字，再给结论。')
    assert.equal(events[99].payload.text, '第 100 轮原话：先给数字，再给结论。')
    assert.equal(events[56].seq, 57)
    assert.equal(reopenedPages.stats().pages, 100)
    const firstPage = events[0].payload.text
    const firstPageId = pages.list({ limit: 1 }).items[0]?.pageId
    assert.ok(firstPageId)
    assert.equal(reopenedPages.get(firstPageId).text, firstPage)
    assert.equal(reopenedGraph.stats().nodes, 100)
    assert.equal(reopenedGraph.stats().edges, 200)
    assert.equal(reopenedGraph.stats().unresolved, 0)
    const sample = reopenedGraph.listNodes({ granularity: 'atomic', limit: 1 }).items[0]
    assert.equal(sample.sourceEventIds.length, 1)
    const replay = reopenedGraph.putNode({ granularity: 'atomic', kind: 'fact', statement: sample.statement, idempotencyKey: sample.idempotencyKey })
    assert.equal(replay.created, false)
    assert.equal(reopenedGraph.stats().nodes, 100)
    assert.equal(reopenedGraph.linkPointer({ from: sample.nodeId, to: { kind: 'event', id: sample.sourceEventIds[0] }, role: 'source' }).created, false)
    reopenedLog.close()
    reopenedGraph.close()
    const eventP95 = p95(eventLatency)
    const nodeP95 = p95(nodeLatency)
    console.log('P1 latency: event p95=' + eventP95.toFixed(3) + 'ms, node p95=' + nodeP95.toFixed(3) + 'ms')
    assert.ok(eventP95 < 50, 'event append p95 too high: ' + eventP95)
    assert.ok(nodeP95 < 50, 'node put p95 too high: ' + nodeP95)
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})
