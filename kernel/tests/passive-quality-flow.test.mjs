/**
 * 被动召回质量闭环：漏斗拒绝、会话按经验 id / 图 nodeId 去重、真实账本字段、shadow/失败不记已读。
 * Run: node --test kernel/tests/passive-quality-flow.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  PASSIVE_KIND,
  buildPassiveCandidates,
  createPassiveRecallHook,
  resetPassiveStateForTests,
} from '../passive-recall.js'
import { readStore, readUsage, upsertExperience, writeStore } from '../store.js'
import { openPageStore } from '../event/page-store.js'
import { openGraphStore } from '../graph/graph-store.js'
import { MEMORY_HEADER } from '../passive-render.js'

const QUERY = '核验部署清单'
const CONFIG = {
  passiveRecall: 'on',
  passiveRecallMinScore: 0.2,
  passiveRecallMaxItems: 2,
  passiveRecallMaxChars: 600,
  passiveRecallCooldownTurns: 0,
  currentModel: 'deepseek-flash',
}

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-passive-quality-flow-'))
}

function seedDeployment(dir) {
  const store = readStore(dir)
  const rows = [
    { intent: '核验部署清单甲', action: '先读版本文件再核对', outcome: 'success', type: '部署核验' },
    { intent: '核验部署清单乙', action: '再核对配置项并记录', outcome: 'success', type: '部署核验' },
    { intent: '核验部署清单丙', action: '先读配置（版本号未留存）', outcome: 'success', type: '部署核验' },
    { intent: '核验部署清单丁', action: '整理核对结果并汇报', outcome: 'failed', type: '部署核验' },
  ]
  for (const row of rows) upsertExperience(store, row)
  writeStore(dir, store)
  return readStore(dir)
}

function makeSession(id) {
  const events = []
  const nodes = []
  let seq = 0
  const push = (type, data) => {
    seq += 1
    events.push({ seq, type, data })
    nodes.push(seq)
  }
  const session = { id, surface: { nodes }, eventAt: (target) => events.find((event) => event.seq === target) || null }
  return { session, push }
}

function fakeTurn(handle, turn, text) {
  handle.push('turn/start', { turn })
  handle.push('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

function seedMemoryGraph(dir) {
  const root = path.join(dir, 'gam')
  const pages = openPageStore({ root })
  const page = pages.put({ text: '用户说：希望系统保留原话与时间线。', sessionId: 'session-memory', seqFrom: 1, seqTo: 2, tokenCount: 40 })
  const graph = openGraphStore({ root })
  graph.putNode({
    granularity: 'theme',
    kind: 'memory',
    title: '记忆与身份',
    cSum: '用户希望系统保留原话、身份与时间线',
    attributes: { sessionId: 'session-memory', pageId: page.pageId, startSeq: 1, endSeq: 2, entities: ['记忆', '身份'] },
  })
  graph.close()
}

test('读侧漏斗：空洞经验不进 items、不计 topScore；后续健康条补位到 maxItems', () => {
  const dir = tempRoot()
  try {
    const store = seedDeployment(dir)
    assert.equal(store.experiences.length, 4)
    const hole = store.experiences.find((row) => row.action.includes('未留存'))
    assert.ok(hole)
    const built = buildPassiveCandidates({ dataDir: dir, intent: QUERY, config: CONFIG })
    assert.equal(built.items.length, 2)
    assert.equal(built.items.some((item) => item.id === hole.id), false)
    assert.equal(built.items.some((item) => item.action.includes('未留存')), false)
    assert.ok(built.rejected.some((row) => row.kind === 'experience' && row.id === hole.id && row.reason === 'hole'), JSON.stringify(built.rejected))
    assert.ok(built.topSimilarity > 0)
    assert.equal(built.skipped, null)
    const excluded = built.items.map((item) => item.id)
    const next = buildPassiveCandidates({ dataDir: dir, intent: QUERY, config: CONFIG, excludeExperienceIds: excluded })
    assert.equal(next.items.length, 1)
    assert.equal(excluded.includes(next.items[0].id), false)
    assert.ok(next.rejected.some((row) => row.id === excluded[0] && row.reason === 'seen'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('钩子 on：账本记真实相似度/成败/拒绝，注入成功才记已读；换轮按 id 去重，跨会话隔离', async () => {
  const dir = tempRoot()
  try {
    const store = seedDeployment(dir)
    const byAction = Object.fromEntries(store.experiences.map((row) => [row.action, row]))
    const hole = store.experiences.find((row) => row.action.includes('未留存'))
    resetPassiveStateForTests()
    const hook = createPassiveRecallHook({ config: CONFIG, dataDirOf: () => dir })
    const a = makeSession('sess-quality-a')
    fakeTurn(a, 1, QUERY)
    const d1 = { messages: [] }
    await hook.listener({ agent: { id: 'sess-quality-a', session: a.session } }, async () => d1)
    assert.equal(d1.messages.length, 1)
    const injected = d1.messages[0]
    assert.equal(injected.source.kind, PASSIVE_KIND)
    const text1 = injected.content[0].text
    assert.equal(text1.includes('未留存'), false)
    const row1 = readUsage(dir).filter((row) => row.sessionId === 'sess-quality-a' && row.tool === 'passive-recall').at(-1)
    assert.equal(row1.event, 'inject')
    assert.equal(row1.skipped, null)
    assert.equal(row1.ids.length, 2)
    assert.deepEqual(row1.ids, injected.source.ids)
    assert.equal(row1.scores.length, 2)
    assert.equal(row1.similarities.length, 2)
    assert.equal(row1.outcomes.length, 2)
    assert.ok(row1.similarities.every((v) => typeof v === 'number' && v > 0.2 && v <= 1), JSON.stringify(row1.similarities))
    assert.ok(row1.topSimilarity > 0.2)
    assert.equal(row1.topMemorySimilarity, 0)
    assert.deepEqual(row1.memoryIds, [])
    assert.deepEqual(row1.memorySimilarities, [])
    assert.equal(row1.chars, Array.from(text1).length)
    assert.ok(row1.chars <= 600)
    assert.ok(row1.rejected.some((r) => r.kind === 'experience' && r.id === hole.id && r.reason === 'hole'))
    assert.ok(row1.rejected.every((r) => Object.keys(r).sort().join(',') === 'id,kind,reason'))
    assert.equal(row1.rejectedTotal, row1.rejected.length)
    // 每条入选经验都能在账本里对齐 similarity/outcome/scores（都是真实候选值）。
    row1.ids.forEach((id, index) => {
      const row = store.experiences.find((item) => item.id === id)
      assert.ok(row)
      assert.notEqual(row.action, '先读配置（版本号未留存）')
      assert.equal(row.outcome, row1.outcomes[index])
      assert.ok(row1.scores.every((v) => typeof v === 'number'))
    })
    const after1 = readStore(dir)
    const selectedRows = after1.experiences.filter((row) => row1.ids.includes(row.id))
    assert.equal(selectedRows.every((row) => Number(row.retrievals) >= 1), true)
    assert.equal(Number(after1.experiences.find((row) => row.id === hole.id).retrievals || 0), 0)

    // 同会话第二轮：先前的两条被按主 id 排除，未读过的第四条补上（不靠指纹，意图措辞不变）。
    fakeTurn(a, 2, QUERY)
    const d2 = { messages: [] }
    await hook.listener({ agent: { id: 'sess-quality-a', session: a.session } }, async () => d2)
    assert.equal(d2.messages.length, 1)
    const row2 = readUsage(dir).filter((row) => row.sessionId === 'sess-quality-a' && row.tool === 'passive-recall').at(-1)
    assert.equal(row2.skipped, null)
    assert.equal(row2.ids.length, 1)
    assert.equal(row1.ids.includes(row2.ids[0]), false)
    assert.ok(row2.rejected.some((r) => r.id === row1.ids[0] && r.reason === 'seen'))
    assert.equal(row2.outcomes[0], 'failed')
    assert.ok(row2.similarities[0] > 0.2)

    // 第三轮：三条健康经验都已注入过，只剩空洞/已读，必须安静返回 repeat。
    fakeTurn(a, 3, QUERY)
    const d3 = { messages: [] }
    await hook.listener({ agent: { id: 'sess-quality-a', session: a.session } }, async () => d3)
    assert.equal(d3.messages.length, 0)
    const row3 = readUsage(dir).filter((row) => row.sessionId === 'sess-quality-a' && row.tool === 'passive-recall').at(-1)
    assert.equal(row3.skipped, 'repeat')
    assert.deepEqual(row3.ids, [])
    assert.equal(row3.chars, 0)
    assert.ok(row3.rejected.some((r) => r.id === hole.id && r.reason === 'hole'))

    // 不同会话隔离：同样的查询仍然能重新拿到健康经验，状态不串会话。
    fakeTurn(a, 4, QUERY) // 不用于 a；下面的 b 用自己的 id
    const b = makeSession('sess-quality-b')
    fakeTurn(b, 1, QUERY)
    const dB = { messages: [] }
    await hook.listener({ agent: { id: 'sess-quality-b', session: b.session } }, async () => dB)
    assert.equal(dB.messages.length, 1)
    const rowB = readUsage(dir).filter((row) => row.sessionId === 'sess-quality-b' && row.tool === 'passive-recall').at(-1)
    assert.equal(rowB.skipped, null)
    assert.equal(rowB.ids.length, 2)
    assert.equal(dB.messages[0].content[0].text.includes('未留存'), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('shadow 只记账不记已读/不累加 retrievals；on 真正 apply 失败也不记已读', async () => {
  const dir = tempRoot()
  try {
    seedDeployment(dir)
    resetPassiveStateForTests()
    const handle = makeSession('sess-shadow-then-on')
    fakeTurn(handle, 1, QUERY)
    const shadow = createPassiveRecallHook({ config: { ...CONFIG, passiveRecall: 'shadow' }, dataDirOf: () => dir })
    const dShadow = { messages: [] }
    await shadow.listener({ agent: { id: 'sess-shadow-then-on', session: handle.session } }, async () => dShadow)
    assert.equal(dShadow.messages.length, 0)
    const shadowRow = readUsage(dir).filter((row) => row.sessionId === 'sess-shadow-then-on').at(-1)
    assert.equal(shadowRow.event, 'shadow')
    assert.equal(shadowRow.skipped, null)
    assert.equal(shadowRow.ids.length, 2)
    assert.equal(readStore(dir).experiences.every((row) => !Number(row.retrievals)), true, 'shadow 不得累加 retrievals')

    // 同一会话换 on：shadow 算过的两条仍是未读，应能真正注入。
    const on = createPassiveRecallHook({ config: CONFIG, dataDirOf: () => dir })
    fakeTurn(handle, 2, QUERY)
    const dOn = { messages: [] }
    await on.listener({ agent: { id: 'sess-shadow-then-on', session: handle.session } }, async () => dOn)
    assert.equal(dOn.messages.length, 1)
    const onRow = readUsage(dir).filter((row) => row.sessionId === 'sess-shadow-then-on').at(-1)
    assert.equal(onRow.skipped, null)
    assert.deepEqual(onRow.ids, shadowRow.ids)

    // apply 失败：decision 没有 messages 数组，注入没有落地，不能记已读或指纹。
    const fail = makeSession('sess-apply-fail')
    fakeTurn(fail, 1, QUERY)
    const badDecision = {}
    await on.listener({ agent: { id: 'sess-apply-fail', session: fail.session } }, async () => badDecision)
    const failRow = readUsage(dir).filter((row) => row.sessionId === 'sess-apply-fail').at(-1)
    assert.equal(failRow.skipped, 'error')
    assert.equal(failRow.ids.length, 2)
    fakeTurn(fail, 2, QUERY)
    const goodDecision = { messages: [] }
    await on.listener({ agent: { id: 'sess-apply-fail', session: fail.session } }, async () => goodDecision)
    assert.equal(goodDecision.messages.length, 1)
    const retryRow = readUsage(dir).filter((row) => row.sessionId === 'sess-apply-fail').at(-1)
    assert.equal(retryRow.skipped, null)
    assert.deepEqual(retryRow.ids, failRow.ids)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('超预算只记 over-budget 与空 ids：不注入半句、不记已读、不累加 retrievals', async () => {
  const dir = tempRoot()
  try {
    const store = readStore(dir)
    const longIntent = '核验超长部署说明' + '甲'.repeat(110)
    upsertExperience(store, { intent: longIntent, action: '乙'.repeat(160), outcome: 'success', type: '部署核验' })
    writeStore(dir, store)
    resetPassiveStateForTests()
    const hook = createPassiveRecallHook({ config: { ...CONFIG, passiveRecallMaxChars: 120 }, dataDirOf: () => dir })
    const handle = makeSession('sess-over-budget')
    fakeTurn(handle, 1, longIntent)
    const decision = { messages: [] }
    await hook.listener({ agent: { id: 'sess-over-budget', session: handle.session } }, async () => decision)
    assert.equal(decision.messages.length, 0)
    const row = readUsage(dir).filter((r) => r.sessionId === 'sess-over-budget').at(-1)
    assert.equal(row.skipped, 'over-budget')
    assert.deepEqual(row.ids, [])
    assert.equal(row.chars, 0)
    assert.ok(row.rejected.some((r) => r.reason === 'over-budget' && r.kind === 'experience'))
    assert.equal(readStore(dir).experiences.every((r) => !Number(r.retrievals)), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('图记忆卡：账本记 memoryIds/memorySimilarities，注入过的 nodeId 下一轮按 seen 排除', async () => {
  const dir = tempRoot()
  try {
    seedMemoryGraph(dir)
    const store = readStore(dir)
    upsertExperience(store, { intent: '完全无关的话题', action: '只记一条无关经验', outcome: 'success', type: '杂项' })
    writeStore(dir, store)
    resetPassiveStateForTests()
    const hook = createPassiveRecallHook({ config: CONFIG, dataDirOf: () => dir })
    const handle = makeSession('sess-memory-dedupe')
    const intent = '用户希望系统保留原话、身份与时间线'
    fakeTurn(handle, 1, intent)
    const d1 = { messages: [] }
    await hook.listener({ agent: { id: 'sess-memory-dedupe', session: handle.session } }, async () => d1)
    assert.equal(d1.messages.length, 1)
    const text = d1.messages[0].content[0].text
    assert.ok(text.startsWith(MEMORY_HEADER), text)
    const nodeId = d1.messages[0].source.memoryIds[0]
    assert.ok(nodeId)
    const row1 = readUsage(dir).filter((r) => r.sessionId === 'sess-memory-dedupe').at(-1)
    assert.equal(row1.skipped, null)
    assert.deepEqual(row1.memoryIds, [nodeId])
    assert.equal(row1.memorySimilarities.length, 1)
    assert.ok(row1.memorySimilarities[0] >= 0.4)
    assert.ok(row1.topMemorySimilarity >= 0.4)
    assert.equal(row1.chars, Array.from(text).length)

    fakeTurn(handle, 2, intent)
    const d2 = { messages: [] }
    await hook.listener({ agent: { id: 'sess-memory-dedupe', session: handle.session } }, async () => d2)
    assert.equal(d2.messages.length, 0)
    const row2 = readUsage(dir).filter((r) => r.sessionId === 'sess-memory-dedupe').at(-1)
    assert.equal(row2.skipped, 'repeat')
    assert.deepEqual(row2.memoryIds, [])
    assert.deepEqual(row2.memorySimilarities, [])
    assert.ok(row2.rejected.some((r) => r.kind === 'memory' && r.id === nodeId && r.reason === 'seen'), JSON.stringify(row2.rejected))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
