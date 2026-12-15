/**
 * P2 接线集成：冷启动门（on 前 N 轮只 shadow，shadow 只观察）、注入账本估算 token/provider、
 * 巩固 LLM 调用独立账本（成功/失败降级，无正文泄漏）。只用临时目录与假 llm，不联网、不写真实库。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createPassiveRecallHook, resetPassiveStateForTests } from '../passive-recall.js'
import { readUsage } from '../usage.js'
import { tokenEstimateOf } from '../usage.js'
import { openPageStore } from '../event/page-store.js'
import { openGraphStore } from '../graph/graph-store.js'
import { readLlmLedger } from '../llm-ledger.js'
import { openIngest } from '../consolidate/ingest.js'
import { openConsolidator } from '../consolidate/consolidator.js'

const MEMORY_QUERY = '用户希望系统保留原话、身份与时间线'
function tempDir(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-' + tag + '-')) }
function makeSession(id) {
  const events = []
  const nodes = []
  let seq = 0
  const push = (type, data) => { seq += 1; events.push({ seq, type, data }); nodes.push(seq) }
  return { session: { id, surface: { nodes }, eventAt: (t) => events.find((e) => e.seq === t) || null }, push }
}
function turn(handle, n) {
  handle.push('turn/start', { turn: n })
  handle.push('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: MEMORY_QUERY }] })
}
function seedMemoryOnly(dir) {
  const root = path.join(dir, 'gam')
  const pages = openPageStore({ root })
  const page = pages.put({ text: '用户说：希望系统保留原话与时间线。', sessionId: 'session-memory', seqFrom: 1, seqTo: 2, tokenCount: 40 })
  const graph = openGraphStore({ root })
  graph.putNode({
    granularity: 'theme', kind: 'memory', title: '记忆与身份',
    cSum: '用户希望系统保留原话、身份与时间线',
    attributes: { sessionId: 'session-memory', pageId: page.pageId, startSeq: 1, endSeq: 2, entities: ['记忆', '身份'] },
  })
  graph.close()
}
const BASE = {
  passiveRecall: 'on', passiveRecallMemory: 'on', passiveRecallMinScore: 0.2, passiveRecallMaxItems: 2,
  passiveRecallMaxChars: 600, passiveRecallCooldownTurns: 0, currentModel: 'deepseek-flash',
  provider: 'mockprov', model: 'mockmodel',
}
async function runHook(hook, dir, sid, session, n) {
  turn(session, n)
  const decision = { messages: [] }
  await hook.listener({ agent: { id: sid, session: session.session } }, async () => decision)
  return { decision, row: readUsage(dir).filter((r) => r.sessionId === sid && r.tool === 'passive-recall').at(-1) }
}

test('冷启动 on：新库（仅 GAM 记忆、无经验）前 N 轮强制 shadow，过窗口才真正注入并记 token/provider', async () => {
  const dir = tempDir('p2-cold-on')
  try {
    seedMemoryOnly(dir)
    resetPassiveStateForTests()
    const hook = createPassiveRecallHook({ config: { ...BASE, coldStart: 'on', coldStartTurns: 2 }, dataDirOf: () => dir })
    const sid = 'sess-cold-on'
    const s = makeSession(sid)
    const d1 = await runHook(hook, dir, sid, s, 1)
    assert.equal(d1.decision.messages.length, 0, '冷启动窗口内不得注入')
    assert.equal(d1.row.event, 'shadow')
    assert.equal(d1.row.mode, 'shadow')
    assert.equal(d1.row.skipped, 'cold-start')
    assert.ok(d1.row.memoryIds.length >= 1, '影子账本仍应记录候选')
    assert.ok(d1.row.coldStart && d1.row.coldStart.active === true && d1.row.coldStart.mode === 'on')
    assert.ok(d1.row.estimatedTokens > 0 && d1.row.tokenEstimateMethod === 'provided', '影子账本按候选文本估算 token')
    const d2 = await runHook(hook, dir, sid, s, 2)
    assert.equal(d2.decision.messages.length, 0)
    assert.equal(d2.row.skipped, 'cold-start')
    const d3 = await runHook(hook, dir, sid, s, 3)
    assert.equal(d3.decision.messages.length, 1, 'N 轮后应恢复注入（之前 shadow 未记已读）')
    const text = d3.decision.messages[0].content[0].text
    assert.equal(d3.row.event, 'inject')
    assert.equal(d3.row.skipped, null)
    assert.equal(d3.row.coldStart.active, false)
    assert.equal(d3.row.estimatedTokens, tokenEstimateOf(text))
    assert.ok(d3.row.estimatedTokens > 0)
    assert.equal(d3.row.tokenEstimateMethod, 'provided')
    assert.equal(d3.row.provider, 'mockprov')
    assert.equal(d3.row.model, 'mockmodel')
  } finally { resetPassiveStateForTests(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('冷启动 shadow 只观察仍注入；off 明确停用；未配置不记 coldStart 字段', async () => {
  const dir = tempDir('p2-cold-observe')
  try {
    seedMemoryOnly(dir)
    resetPassiveStateForTests()
    const shadowHook = createPassiveRecallHook({ config: { ...BASE, coldStart: 'shadow', coldStartTurns: 10 }, dataDirOf: () => dir })
    const a = await runHook(shadowHook, dir, 'sess-cold-observe', makeSession('sess-cold-observe'), 1)
    assert.equal(a.decision.messages.length, 1)
    assert.equal(a.row.event, 'inject')
    assert.equal(a.row.coldStart.mode, 'shadow')
    assert.equal(a.row.coldStart.active, true)
    const offHook = createPassiveRecallHook({ config: { ...BASE, coldStart: 'off' }, dataDirOf: () => dir })
    const b = await runHook(offHook, dir, 'sess-cold-off', makeSession('sess-cold-off'), 1)
    assert.equal(b.decision.messages.length, 1)
    assert.equal(b.row.coldStart.mode, 'off')
    assert.equal(b.row.coldStart.active, false)
    const plainHook = createPassiveRecallHook({ config: BASE, dataDirOf: () => dir })
    const c = await runHook(plainHook, dir, 'sess-cold-unset', makeSession('sess-cold-unset'), 1)
    assert.equal(c.decision.messages.length, 1)
    assert.equal(Object.prototype.hasOwnProperty.call(c.row, 'coldStart'), false)
  } finally { resetPassiveStateForTests(); fs.rmSync(dir, { recursive: true, force: true }) }
})

function setupConsolidation(dataDir, llm) {
  const root = path.join(dataDir, 'gam')
  fs.mkdirSync(root, { recursive: true })
  const ingest = openIngest({ root, maxTokens: 10000, threshold: 0.99 })
  const graph = openGraphStore({ root, resolveRef: (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true) })
  const consolidator = openConsolidator({ root, ingest, graph, llm, dataDir })
  return { root, ingest, graph, consolidator }
}
const GOOD = {
  theme: { title: '函数与方程', summary: '函数和方程互相验证', entities: ['函数', '方程'] },
  atomics: [{ statement: '函数图像是一条抛物线', kind: 'fact', confidence: 0.9 }],
  relations: [],
}

test('巩固 LLM 账本：成功调用记 provider/model/tokens/耗时；budgetHit 由 finish length 判定，不落正文', async () => {
  const dataDir = tempDir('p2-llm-ledger-ok')
  let seenArgs = null
  const llm = {
    async chat(args) {
      seenArgs = args
      return { text: JSON.stringify(GOOD), provider: 'resp-prov', model: 'resp-model', usage: { inputTokens: 11, outputTokens: 22, totalTokens: 33 }, finish: { kind: 'length' } }
    },
  }
  const ctx = setupConsolidation(dataDir, llm)
  try {
    const marker = '机密正文标记-函数和方程-保留原文'
    await ctx.ingest.push({ text: marker + '。函数图像是一条抛物线。', turn: 1 })
    const job = await ctx.ingest.flush('manual')
    const result = await ctx.consolidator.consolidateJob(job)
    assert.equal(result.ok, true)
    assert.equal(result.source, 'llm')
    assert.ok(seenArgs && seenArgs.maxTokens === 1200)
    const rows = readLlmLedger(dataDir)
    assert.equal(rows.length, 1)
    const row = rows[0]
    assert.equal(row.usage, 'consolidation')
    assert.equal(row.source, 'gam-consolidate')
    assert.equal(row.provider, 'resp-prov')
    assert.equal(row.model, 'resp-model')
    assert.equal(row.inputTokens, 11)
    assert.equal(row.outputTokens, 22)
    assert.equal(row.totalTokens, 33)
    assert.equal(row.degraded, false)
    assert.equal(row.fallbackReason, null)
    assert.equal(row.budgetHit, true)
    assert.ok(Number.isFinite(row.durationMs) && row.durationMs >= 0)
    assert.equal(typeof row.ts, 'string')
    assert.ok(Number.isFinite(Date.parse(row.ts)))
    assert.equal(row.jobKey, job.key)
    const raw = fs.readFileSync(path.join(dataDir, 'llm-usage.jsonl'), 'utf8')
    assert.equal(raw.includes(marker), false, '账本不得含原文/提示词')
    assert.equal(raw.includes('messages'), false)
    assert.equal(Object.keys(row).includes('prompt'), false)
    assert.equal(Object.keys(row).includes('text'), false)
  } finally { ctx.graph.close(); ctx.ingest.close(); fs.rmSync(dataDir, { recursive: true, force: true }) }
})

test('巩固 LLM 失败：工具错误码降级记 degraded/fallbackReason，账本不落错误 message 与正文', async () => {
  const dataDir = tempDir('p2-llm-ledger-fail')
  const secretMessage = 'provider said 机密错误细节 ' + 'x'.repeat(20)
  const llm = {
    provider: 'fallback-prov', model: 'fallback-model',
    async chat() { const error = new Error(secretMessage); error.code = 'LLM_TIMEOUT'; throw error },
  }
  const ctx = setupConsolidation(dataDir, llm)
  try {
    const marker = '机密正文标记-失败降级'
    await ctx.ingest.push({ text: marker + '。函数图像是一条抛物线。', turn: 1 })
    const job = await ctx.ingest.flush('manual')
    const result = await ctx.consolidator.consolidateJob(job)
    assert.equal(result.ok, true)
    assert.equal(result.degraded, true)
    assert.equal(result.source, 'fallback')
    assert.equal(result.error.code, 'LLM_TIMEOUT')
    const rows = readLlmLedger(dataDir)
    assert.equal(rows.length, 1)
    const row = rows[0]
    assert.equal(row.usage, 'consolidation')
    assert.equal(row.degraded, true)
    assert.equal(row.fallbackReason, 'LLM_TIMEOUT')
    assert.equal(row.provider, 'fallback-prov')
    assert.equal(row.model, 'fallback-model')
    assert.equal(row.inputTokens, null)
    assert.equal(row.totalTokens, null)
    assert.equal(row.budgetHit, false)
    const raw = fs.readFileSync(path.join(dataDir, 'llm-usage.jsonl'), 'utf8')
    assert.equal(raw.includes(secretMessage), false)
    assert.equal(raw.includes(marker), false)
    assert.equal(raw.includes('机密错误细节'), false)
  } finally { ctx.graph.close(); ctx.ingest.close(); fs.rmSync(dataDir, { recursive: true, force: true }) }
})
