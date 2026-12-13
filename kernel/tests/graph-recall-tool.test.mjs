/**
 * P4 图检索接入 engram_recall（计划书 §5）：
 * 默认图路径、legacyRanking 回退、无图回退、gamRerank 异步模型重排、mark 落库。
 * Run: node kernel/tests/graph-recall-tool.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore } from '../store.js'
import { closeAllGamStores } from '../event/record-bridge.js'
import { openGraphStore } from '../graph/graph-store.js'
import { openPageStore } from '../event/page-store.js'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-graph-recall-'))
}

function toolsFor(dataDir, extra = {}) {
  const config = {
    dataDir,
    autoBind: false,
    autoRecord: false,
    skillAutoDraft: false,
    usageLog: false,
    ...extra,
  }
  const built = buildTools((definition) => definition, config)
  return {
    record: built.find((tool) => tool.name === 'engram_record'),
    recall: built.find((tool) => tool.name === 'engram_recall'),
  }
}

function seed(dataDir, options = {}) {
  const { record } = toolsFor(dataDir, { gamStore: true, ...options })
  const receipts = [
    record.execute({ intent: '部署前先运行完整测试套件', action: '运行 pnpm test', outcome: 'success', typeName: '测试', force: true }, {}),
    record.execute({ intent: '部署失败立即回滚', action: '执行回滚脚本', outcome: 'success', typeName: '测试', force: true }, {}),
    record.execute({ intent: '发布前需要负责人审批', action: '提交审批单', outcome: 'success', typeName: '测试', force: true }, {}),
    record.execute({ intent: '给课件加入引导页', action: '修改 pptx 版式', outcome: 'success', typeName: '测试', force: true }, {}),
  ]
  closeAllGamStores()
  return receipts
}

function seedMemoryGraph(dataDir, text) {
  const root = path.join(dataDir, 'gam')
  const pages = openPageStore({ root })
  const page = pages.put({ text, sessionId: 'session-memory', seqFrom: 10, seqTo: 20, tokenCount: 120 })
  const graph = openGraphStore({ root })
  const theme = graph.putNode({
    granularity: 'theme',
    kind: 'memory',
    title: '记忆与身份',
    cSum: '用户希望系统保留原话、身份与时间线',
    attributes: { sessionId: 'session-memory', pageId: page.pageId, startSeq: 10, endSeq: 20, entities: ['记忆', '身份'] },
  })
  const atomic = graph.putNode({
    granularity: 'atomic',
    kind: 'fact',
    statement: '用户要求即使 AGI 到来也要认出本人',
    attributes: { sessionId: 'session-memory', pageId: page.pageId, startSeq: 10, endSeq: 20, order: 0, conf: 0.9 },
  })
  graph.linkPointer({ from: theme.nodeId, to: { kind: 'page', id: page.pageId }, role: 'source' })
  graph.linkPointer({ from: atomic.nodeId, to: { kind: 'page', id: page.pageId }, role: 'source' })
  graph.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: atomic.nodeId }, role: 'theme' })
  graph.close()
}

test('只有会话节点：engram_recall 返回 memories 与原文摘录', () => {
  const dataDir = tempRoot()
  try {
    const text = '用户说：不只是经验了，是记忆。我希望在 AGI 到来后，你还能记得我。'
    seedMemoryGraph(dataDir, text)
    const { recall } = toolsFor(dataDir, { graphRetrieval: true })
    const result = recall.execute({ intent: '记忆 身份 原话', limit: 3 }, {})
    assert.equal(result.mode, 'graph-memory', JSON.stringify(result).slice(0, 500))
    assert.deepEqual(result.candidates, [])
    assert.ok(result.memories.length >= 1, JSON.stringify(result).slice(0, 500))
    const found = result.memories.find((item) => String(item.excerpt || '').includes('AGI'))
    assert.ok(found, JSON.stringify(result).slice(0, 800))
    assert.ok(String(found.summary || '').includes('记忆') || String(found.summary || '').includes('AGI'))
    assert.ok(found.pageId)
    assert.equal(found.raw_unavailable, undefined)

    const full = toolsFor(dataDir, { graphRetrieval: true, slimRecall: false }).recall.execute({ intent: '记忆 身份 原话', limit: 3 }, {})
    assert.ok(Array.isArray(full.memories))
    assert.ok(full.memories[0].pageChars >= text.length)
    assert.equal(full.memories[0].excerpt.includes('AGI'), true)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('默认图路径：engram_recall 命中图节点并回经验行', () => {
  const dataDir = tempRoot()
  try {
    const receipts = seed(dataDir)
    const { recall } = toolsFor(dataDir, { graphRetrieval: true, slimRecall: false })
    const result = recall.execute({ intent: '部署前测试', limit: 3 }, {})
    assert.equal(typeof result.then, 'undefined', 'sync graph path must not return Promise')
    assert.equal(result.mode, 'graph', JSON.stringify(result).slice(0, 500))
    assert.ok(result.candidates.length >= 1)
    const ids = new Set(receipts.map((item) => item.id))
    assert.ok(result.candidates.every((candidate) => ids.has(candidate.evidence[0].id)))
    assert.equal(result.candidates[0].evidence[0].id, receipts[0].id)
    assert.equal(result.graph.stats.returned > 0, true)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('legacyRanking:true：图数据存在也回旧排序路径', () => {
  const dataDir = tempRoot()
  try {
    seed(dataDir)
    const { recall } = toolsFor(dataDir, { legacyRanking: true, slimRecall: false })
    const result = recall.execute({ intent: '部署前测试', limit: 3 }, {})
    assert.notEqual(result.mode, 'graph')
    assert.ok(Array.isArray(result.candidates))
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('无图数据：默认路径落回旧排序', () => {
  const dataDir = tempRoot()
  try {
    const { record, recall } = toolsFor(dataDir)
    record.execute({ intent: '部署前先运行完整测试套件', action: '运行 pnpm test', outcome: 'success', typeName: '测试', force: true }, {})
    const result = recall.execute({ intent: '部署前测试', limit: 3 }, {})
    assert.notEqual(result.mode, 'graph')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('gamRerank:on：走异步模型路径，返回 cross-encoder 重排标记', async () => {
  const dataDir = tempRoot()
  try {
    seed(dataDir)
    const fakeModels = {
      available: true,
      embed: async () => new Array(384).fill(0.01),
      rerank: async () => 2,
    }
    const { recall } = toolsFor(dataDir, { gamRerank: 'on', models: fakeModels, slimRecall: false })
    const pending = recall.execute({ intent: '部署前测试', limit: 2 }, {})
    assert.equal(typeof pending.then, 'function')
    const result = await pending
    assert.equal(result.mode, 'graph')
    assert.equal(result.graph.rerank, 'cross-encoder')
    assert.ok(result.candidates.length >= 1)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('mark：图路径命中经验写回 retrievals/adoptions', () => {
  const dataDir = tempRoot()
  try {
    const receipts = seed(dataDir)
    const { recall } = toolsFor(dataDir, { graphRetrieval: true, slimRecall: false })
    const result = recall.execute({ intent: '部署前测试', limit: 2, mark: true }, {})
    assert.equal(result.mode, 'graph')
    assert.ok(result.marked >= 1)
    const store = readStore(dataDir)
    const hit = store.experiences.find((row) => row.id === receipts[0].id)
    assert.ok(hit)
    assert.ok(Number(hit.retrievals) >= 1)
    assert.ok(Number(hit.adoptions) >= 1)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('readOnly:true：legacy 召回不写计数，mark 也不写', () => {
  const dataDir = tempRoot()
  try {
    seed(dataDir)
    const { recall } = toolsFor(dataDir, { legacyRanking: true, graphRetrieval: false, readOnly: true, slimRecall: false })
    const before = readStore(dataDir).experiences.map((row) => ({ id: row.id, retrievals: Number(row.retrievals) || 0, adoptions: Number(row.adoptions) || 0 }))
    const plain = recall.execute({ intent: '部署前测试', limit: 2 }, {})
    assert.ok(plain.candidates.length >= 1)
    recall.execute({ intent: '部署前测试', limit: 2, mark: true }, {})
    const after = readStore(dataDir).experiences.map((row) => ({ id: row.id, retrievals: Number(row.retrievals) || 0, adoptions: Number(row.adoptions) || 0 }))
    assert.deepEqual(after, before)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
