/**
 * P4 图检索接入 exp_recall（计划书 §5）：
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
    record: built.find((tool) => tool.name === 'exp_record'),
    recall: built.find((tool) => tool.name === 'exp_recall'),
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

test('默认图路径：exp_recall 命中图节点并回经验行', () => {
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
