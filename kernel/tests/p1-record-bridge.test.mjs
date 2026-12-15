/**
 * P1 记录桥验收：engram_record 开启 gamStore 后同步落「事件 + 原文页 + 原子节点 + 指针」，
 * 关掉开关不建 gam 目录；新增 p95 开销 < 10ms（计划书 §5）。
 * Run: node kernel/tests/p1-record-bridge.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

import { buildTools } from '../tools.js'
import { canonicalJson } from '../event/event-log.js'
import { openGamStore, closeAllGamStores } from '../event/record-bridge.js'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-gam-bridge-'))
}

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)]
}

function recordToolFor(dataDir, extra = {}) {
  const config = {
    dataDir,
    autoBind: false,
    autoRecord: false,
    skillAutoDraft: false,
    usageLog: false,
    ...extra,
  }
  const tools = buildTools((definition) => definition, config)
  return tools.find((tool) => tool.name === 'engram_record')
}

function recordOnce(tool, turn) {
  return tool.execute({
    intent: '验收记录桥第 ' + turn + ' 条：确认事件层同步落盘',
    action: '为第 ' + turn + ' 条记录追加事件、原文页与原子节点',
    outcome: 'success',
    typeName: '测试',
    force: true,
  }, {})
}

test('gamStore 开启：一条记录落成事件/页/节点/指针，重启可读且校验通过', () => {
  const dataDir = tempRoot()
  try {
    const tool = recordToolFor(dataDir, { gamStore: true })
    const receipt = recordOnce(tool, 1)
    assert.equal(receipt.skipped, undefined, JSON.stringify(receipt))
    assert.ok(receipt.gam, JSON.stringify(receipt))
    assert.equal(receipt.gam.error, undefined, JSON.stringify(receipt.gam))
    assert.equal(receipt.gam.seq, 1)
    assert.match(receipt.gam.pageId, /^page_[a-f0-9]{64}$/u)
    assert.match(receipt.gam.nodeId, /^node_[a-f0-9]{32}$/u)
    closeAllGamStores()

    const reopened = openGamStore({ root: dataDir })
    try {
      const events = reopened.readAll()
      assert.equal(events.length, 1)
      assert.equal(events[0].kind, 'record')
      assert.equal(events[0].seq, 1)
      assert.equal(events[0].source.pageId, receipt.gam.pageId)
      assert.equal(events[0].payload.pageId, receipt.gam.pageId)
      assert.ok(events[0].id)
      const page = reopened.stats().pages
      assert.equal(page.pages, 1)
      assert.equal(page.bytes > 0, true)
      const graph = reopened.stats().graph
      assert.equal(graph.nodes, 1)
      assert.equal(graph.edges, 2)
      assert.equal(graph.unresolved, 0)
      const verification = reopened.verify()
      assert.equal(verification.events.ok, true, JSON.stringify(verification.events.errors))
      assert.equal(verification.pages.ok, true, JSON.stringify(verification.pages.errors))
      assert.equal(verification.graph.ok, true, JSON.stringify(verification.graph.errors))
    } finally {
      reopened.close()
    }

    // 重启后再记一条：seq 连续，不复用旧句柄也不重写旧字节。
    const toolAgain = recordToolFor(dataDir, { gamStore: true })
    const second = recordOnce(toolAgain, 2)
    assert.equal(second.gam.seq, 2)
    closeAllGamStores()
    const final = openGamStore({ root: dataDir })
    try {
      assert.deepEqual(final.readAll().map((event) => event.seq), [1, 2])
      assert.equal(final.stats().graph.nodes, 2)
      assert.equal(final.stats().graph.edges, 4)
    } finally {
      final.close()
    }
  } finally {
    closeAllGamStores()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('gamStore 关闭：完全不建 gam 目录，回执不带 gam', () => {
  const dataDir = tempRoot()
  try {
    const tool = recordToolFor(dataDir)
    const receipt = recordOnce(tool, 1)
    assert.equal(receipt.skipped, undefined, JSON.stringify(receipt))
    assert.equal(receipt.gam, undefined)
    assert.equal(fs.existsSync(path.join(dataDir, 'gam')), false)
  } finally {
    closeAllGamStores()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('同步双写新增 p95 开销 < 10ms（40 条对照）', () => {
  const offDir = tempRoot()
  const onDir = tempRoot()
  try {
    const offTool = recordToolFor(offDir)
    const onTool = recordToolFor(onDir, { gamStore: true })
    // 预热：首次会建库/建 gam 句柄，冷启动不计入 p95。
    recordOnce(offTool, 0)
    recordOnce(onTool, 0)
    const off = []
    const on = []
    for (let turn = 1; turn <= 40; turn += 1) {
      let started = performance.now()
      recordOnce(offTool, turn)
      off.push(performance.now() - started)
      started = performance.now()
      recordOnce(onTool, turn)
      on.push(performance.now() - started)
    }
    const offP95 = p95(off)
    const onP95 = p95(on)
    const delta = onP95 - offP95
    console.log('  p95 off=' + offP95.toFixed(2) + 'ms on=' + onP95.toFixed(2) + 'ms delta=' + delta.toFixed(2) + 'ms')
    assert.ok(delta < 10, 'p95 开销 ' + delta.toFixed(2) + 'ms（off ' + offP95.toFixed(2) + ' / on ' + onP95.toFixed(2) + '）')
    // 活 pid 的写锁不再按年龄回收（P0-A）；同进程重开前须先释放缓存句柄，否则应被锁拒绝。
    closeAllGamStores()
    assert.equal(openGamStore({ root: onDir }).readAll().length, 41)
  } finally {
    closeAllGamStores()
    fs.rmSync(offDir, { recursive: true, force: true })
    fs.rmSync(onDir, { recursive: true, force: true })
  }
})
