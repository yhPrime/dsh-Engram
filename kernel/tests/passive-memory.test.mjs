/**
 * 0.59.0 GAM 记忆卡：从图里取主题/原子摘要，按分数过阀，渲染成一条短消息。
 * Run: node kernel/tests/passive-memory.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildPassiveMemory, isPassiveMemoryOff, renderPassiveMemory, selectPassiveMemory } from '../passive-memory.js'
import { openGraphStore } from '../graph/graph-store.js'
import { buildPassiveCandidates } from '../passive-recall.js'
import { readStore, upsertExperience, writeStore } from '../store.js'
import { openPageStore } from '../event/page-store.js'

const THEME_TEXT = '用户希望系统保留原话、身份与时间线'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-passive-memory-'))
}

function seedGraph(dataDir, options = {}) {
  const root = path.join(dataDir, 'gam')
  const pages = openPageStore({ root })
  const page = pages.put({ text: '用户说：不只是经验了，是记忆。我希望在 AGI 到来后，你还能记得我。', sessionId: 'session-memory', seqFrom: 10, seqTo: 20, tokenCount: 120 })
  const graph = openGraphStore({ root })
  const theme = graph.putNode({
    granularity: 'theme',
    kind: 'memory',
    title: '记忆与身份',
    cSum: options.cSum || THEME_TEXT,
    attributes: { sessionId: 'session-memory', pageId: page.pageId, startSeq: 10, endSeq: 20, entities: ['记忆', '身份'] },
  })
  if (options.atomic === false) {
    graph.close()
    return
  }
  const atomic = graph.putNode({
    granularity: 'atomic',
    kind: 'fact',
    statement: '用户要求即使 AGI 到来也要认出本人',
    attributes: { sessionId: 'session-memory', pageId: page.pageId, startSeq: 10, endSeq: 20, order: 0, conf: 0.9 },
  })
  // 带置信度：无 confidence 的边会被记成 0，β_conf 会把候选压成 0 分。
  graph.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: atomic.nodeId }, role: 'theme', confidence: 0.9 })
  graph.close()
}

test('记忆卡：命中相关主题时给摘要，默认最多 2 条', () => {
  const dataDir = tempRoot()
  try {
    seedGraph(dataDir)
    const built = buildPassiveMemory({ dataDir, intent: THEME_TEXT, config: {}, now: Date.parse('2026-12-13T15:00:00Z') })
    assert.equal(built.skipped, null, JSON.stringify(built).slice(0, 400))
    assert.ok(built.items.length >= 1, JSON.stringify(built).slice(0, 400))
    assert.ok(built.items.length <= 2)
    // 命中主题后图会把它的原子作为候选返回（摘要取原子陈述），所以这里只校验命中了这张记忆。
    assert.ok(['记忆与身份', THEME_TEXT, '用户要求即使 AGI 到来也要认出本人'].includes(built.items[0].summary), JSON.stringify(built.items[0]))
    assert.ok(built.items[0].score >= 0.4, JSON.stringify(built.items[0]))
    assert.ok(built.items[0].nodeId)
    const text = renderPassiveMemory(built, {})
    assert.ok(text.startsWith('【忆痕·记忆提醒】'), text)
    assert.ok(text.includes('1. '), text)
    assert.ok(Array.from(text).length <= 400, String(Array.from(text).length))
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('记忆卡：分数低于门槛/无图/空意图/关闭都静默跳过', () => {
  const dataDir = tempRoot()
  try {
    seedGraph(dataDir)
    const low = buildPassiveMemory({ dataDir, intent: THEME_TEXT, config: { passiveRecallMemoryMinScore: 0.99 }, now: Date.parse('2026-12-13T15:00:00Z') })
    assert.equal(low.items.length, 0)
    assert.equal(low.skipped, 'low-score')
    assert.equal(renderPassiveMemory(low, {}), '')

    const off = buildPassiveMemory({ dataDir, intent: THEME_TEXT, config: { passiveRecallMemory: 'off' } })
    assert.equal(off.skipped, 'off')
    assert.equal(isPassiveMemoryOff('off'), true)
    assert.equal(isPassiveMemoryOff(undefined), false)

    const emptyIntent = buildPassiveMemory({ dataDir, intent: '   ', config: {} })
    assert.equal(emptyIntent.skipped, 'empty')

    const bare = tempRoot()
    try {
      const noGraph = buildPassiveMemory({ dataDir: bare, intent: THEME_TEXT, config: {} })
      assert.equal(noGraph.skipped, 'no-graph')
    } finally {
      fs.rmSync(bare, { recursive: true, force: true })
    }
    assert.equal(buildPassiveMemory({ dataDir: '', intent: THEME_TEXT, config: {} }).skipped, 'error')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('记忆卡：摘要去重；无句界超长摘要整条跳过而不是切半句', () => {
  const dataDir = tempRoot()
  try {
    // 只留主题节点：主题摘要直接进记忆卡。无标点长串无法在完整句边界压缩，只能整条放弃。
    seedGraph(dataDir, { cSum: '甲'.repeat(300), atomic: false })
    const built = buildPassiveMemory({ dataDir, intent: '甲'.repeat(300), config: { passiveRecallMemoryMaxChars: 120 }, now: Date.parse('2026-12-13T15:00:00Z') })
    assert.equal(built.skipped, null)
    const text = renderPassiveMemory(built, { passiveRecallMemoryMaxChars: 120 })
    assert.equal(text, '')
    const picked = selectPassiveMemory(built, { passiveRecallMemoryMaxChars: 120 })
    assert.equal(picked.items.length, 0)
    assert.ok(picked.rejected.some((row) => row.reason === 'over-budget'))
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('记忆卡：超预算按完整句压缩，带摘要标记与来源 nodeId', () => {
  const dataDir = tempRoot()
  try {
    seedGraph(dataDir, { cSum: '系统保留原话与时间线。' + '第二句补充身份与背景资料。'.repeat(8), atomic: false })
    const built = buildPassiveMemory({ dataDir, intent: '系统保留原话与时间线', config: { passiveRecallMemoryMaxChars: 120 }, now: Date.parse('2026-12-13T15:00:00Z') })
    assert.equal(built.skipped, null)
    const picked = selectPassiveMemory(built, { passiveRecallMemoryMaxChars: 120 })
    assert.equal(picked.items.length, 1)
    assert.equal(picked.items[0].nodeId, built.items[0].nodeId)
    assert.ok(Array.from(picked.text).length <= 120, String(Array.from(picked.text).length))
    assert.ok(picked.text.includes('1. 系统保留原话与时间线。'), picked.text)
    assert.ok(picked.text.includes('（摘要，来源 ' + built.items[0].nodeId + '）'), picked.text)
    const line = picked.text.split('\n')[1]
    const core = line.replace(/^1\. /u, '').replace(/（摘要，来源 .*$/u, '')
    assert.ok(core.endsWith('。'), '压缩后的正文必须在句末结束：' + core)
    assert.match(core, /^(?:系统保留原话与时间线。|第二句补充身份与背景资料。)+$/u, '只能出现完整句')
    assert.equal(picked.text.includes('…'), false)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('记忆卡与经验候选同轮：同一条注入消息里两块都能出', () => {
  const dataDir = tempRoot()
  try {
    seedGraph(dataDir)
    const store = readStore(dataDir)
    upsertExperience(store, { intent: THEME_TEXT, action: '先查主题图再回答', outcome: 'success', type: '记忆系统' })
    writeStore(dataDir, store)
    const built = buildPassiveCandidates({
      dataDir,
      intent: THEME_TEXT,
      config: { passiveRecall: 'on', passiveRecallMinScore: 0.2, passiveRecallMaxItems: 2, passiveRecallMaxChars: 600 },
      now: Date.parse('2026-12-13T15:00:00Z'),
    })
    assert.ok(built.items.length >= 1, JSON.stringify(built.skipped))
    assert.ok(built.memory && built.memory.items.length >= 1, JSON.stringify(built.memory && built.memory.skipped))
    assert.ok(built.memory.items[0].nodeId)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
