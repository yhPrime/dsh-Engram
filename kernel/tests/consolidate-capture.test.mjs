import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createGamPipeline } from '../consolidate/runtime.js'
import { openIngest } from '../consolidate/ingest.js'
import { openPageStore } from '../event/page-store.js'
import { openGraphStore } from '../graph/graph-store.js'
import {
  DEFAULT_CAPTURE_DELAYS_MS,
  assistantLanded,
  captureDelaysOf,
  errorCodeOf,
  formatPipelineAudit,
  idleSummary,
  summarizeConsolidation,
} from '../consolidate/capture.js'

function tempRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gam-capture-'))
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* Windows 句柄未关时留给系统清理 */ }
  })
  return dir
}

function utterance(seq, role, turn, text) {
  return {
    seq,
    time: 1765000000000 + seq,
    turn,
    role,
    kind: role === 'assistant' ? 'assistant/message' : 'user/message',
    messageId: 'm' + seq,
    sourceKind: role === 'assistant' ? '' : 'user',
    text,
  }
}

const U1 = '第一条用户原话：记忆系统要保留原文、身份与时间线，任何结论都能回到证据。'
const A1 = '第一条助手答复：我会先核对原文，再给出可回查的结论。'
const U2 = '第二条用户原话：再补一份今天的工作记录。'
const A2 = '第二条助手答复：已记录今天的收尾答复。'

function readEntries(root, sessionId, maxTokens = 5000) {
  const ingest = openIngest({ root: path.join(root, 'gam'), sessionId, maxTokens, threshold: 1 })
  return ingest.snapshot().entries
}

function auditLines(lines, sessionId) {
  return lines.filter((line) => line.startsWith('gam pipeline: session=' + sessionId))
}

function pipelineFor(root, lines, extra = {}) {
  return createGamPipeline({
    config: { consolidation: 'on', consolidationMaxTokens: 5000, consolidationThreshold: 1 },
    dataDirOf: () => root,
    audit: (line) => lines.push(line),
    llm: null,
    captureDelaysMs: [10, 10],
    ...extra,
  })
}

test('A4-① turn-stopping 首读只有 user 时延迟补读最终助手答复，重读与再次钩子都不重复', async (t) => {
  const root = tempRoot(t)
  const lines = []
  let reads = 0
  const loader = async () => {
    reads += 1
    return reads === 1 ? [utterance(1, 'user', 1, U1)] : [utterance(1, 'user', 1, U1), utterance(2, 'assistant', 1, A1)]
  }
  const pipeline = pipelineFor(root, lines, { loadUtterances: loader })
  t.after(() => pipeline.close())

  const first = await pipeline.onTurnStopping({ agent: { id: 's-lag' }, turn: 1 })
  assert.equal(first.fresh, 1, '首读只落盘了 user')
  assert.deepEqual(readEntries(root, 's-lag').map((entry) => entry.role), ['user'])

  await pipeline.whenIdle()
  assert.ok(reads >= 2, '应当发生延迟补读')
  const entries = readEntries(root, 's-lag')
  assert.deepEqual(entries.map((entry) => entry.role), ['user', 'assistant'])
  assert.equal(entries[1].text, A1, '最后助手答复进入缓冲原文')

  const before = JSON.stringify(entries)
  const replay = await pipeline.onTurnStopping({ agent: { id: 's-lag' }, turn: 1 })
  assert.ok(replay && replay.fresh === 0, '再次触发只按 source seq 重放，不新增原话')
  await pipeline.whenIdle()
  assert.equal(JSON.stringify(readEntries(root, 's-lag')), before, '再次触发后缓冲不变、无重复')
  assert.equal(readEntries(root, 's-lag')[1].sourceSeq, 2)
})

test('A4-① 延迟补读封口后触发巩固并保留原文页（不只读不巩固）', async (t) => {
  const root = tempRoot(t)
  const lines = []
  let reads = 0
  const loader = async () => {
    reads += 1
    return reads === 1 ? [utterance(1, 'user', 1, U1)] : [utterance(1, 'user', 1, U1), utterance(2, 'assistant', 1, A1)]
  }
  const pipeline = pipelineFor(root, lines, {
    loadUtterances: loader,
    config: { consolidation: 'on', consolidationMaxTokens: 4, consolidationThreshold: 1 },
  })
  t.after(() => pipeline.close())

  const first = await pipeline.onTurnStopping({ agent: { id: 's-seal' }, turn: 1 })
  assert.equal(first.fresh, 1)
  assert.equal(first.consolidated.processed, 1, '首条 user 单独封口并巩固')
  await pipeline.whenIdle()

  const pages = openPageStore({ root: path.join(root, 'gam') })
  const listed = pages.list({ sessionId: 's-seal', limit: 100 })
  assert.equal(listed.total, 2, 'user 与补采到的 assistant 各封一页')
  const texts = listed.items.map((item) => pages.get(item.pageId).text)
  assert.ok(texts.some((text) => text.includes(A1)), '最后助手答复进入原文页')
  assert.deepEqual(readEntries(root, 's-seal', 4), [], '封口后缓冲已清空')
  const graph = openGraphStore({ root: path.join(root, 'gam'), lock: false })
  try {
    assert.ok(graph.stats().themes >= 2, '补采封出的 job 也执行了巩固')
  } finally {
    graph.close()
  }
})

test('A4-② 连续快速两轮 + 首读滞后 + 并发 busy：排队不丢、不重不漏、顺序稳定', async (t) => {
  const root = tempRoot(t)
  const lines = []
  let phase = 0
  let release
  let entered
  const enteredPromise = new Promise((resolve) => { entered = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  const loader = async () => {
    if (phase === 0) {
      entered()
      await gate
      return [utterance(1, 'user', 1, U1)]
    }
    if (phase === 1) return [utterance(1, 'user', 1, U1), utterance(2, 'assistant', 1, A1), utterance(3, 'user', 2, U2)]
    return [
      utterance(1, 'user', 1, U1),
      utterance(2, 'assistant', 1, A1),
      utterance(3, 'user', 2, U2),
      utterance(4, 'assistant', 2, A2),
    ]
  }
  const pipeline = pipelineFor(root, lines, {
    loadUtterances: loader,
    captureDelaysMs: [15, 15, 15],
    config: { consolidation: 'on', consolidationMaxTokens: 5000, consolidationThreshold: 1, consolidationJobsPerTurn: 1 },
  })
  t.after(() => pipeline.close())

  // 第一轮首读卡在 loader 里（模拟 busy）；此时第二轮钩子重入，必须入队而不是 skip 丢弃。
  const firstPromise = pipeline.onTurnStopping({ agent: { id: 's-rapid' }, turn: 1 })
  await enteredPromise
  const secondPromise = pipeline.onTurnStopping({ agent: { id: 's-rapid' }, turn: 2 })
  phase = 1
  release()
  const [first, second] = await Promise.all([firstPromise, secondPromise])
  assert.ok(first && first.fresh === 1, '第一轮首读只拿到 user1')
  assert.ok(second, 'busy 时重入的第二轮不能被 skip 成 null')
  assert.equal(second.fresh, 2, '第二轮首读补到 assistant1 与 user2')

  // 第一轮的延迟补读可能已看到 assistant2；无论谁先读到，最终只能各出现一次。
  phase = 2
  await pipeline.whenIdle()
  const entries = readEntries(root, 's-rapid')
  assert.deepEqual(entries.map((entry) => entry.role), ['user', 'assistant', 'user', 'assistant'])
  assert.deepEqual(entries.map((entry) => entry.text), [U1, A1, U2, A2])
  assert.deepEqual(entries.map((entry) => entry.sourceSeq), [1, 2, 3, 4])
  const ingest = openIngest({ root: path.join(root, 'gam'), sessionId: 's-rapid', maxTokens: 5000 })
  assert.equal(ingest.snapshot().lastSourceSeq, 4)

  const replay = await pipeline.catchUpSession('s-rapid')
  assert.equal(replay.fresh, 0, '补采后再重读按 source seq 去重')
  assert.equal(readEntries(root, 's-rapid').length, 4, '无重复条目')
})

test('A4-② 两轮各自落盘延迟：第一轮不会吞掉第二轮尾答复，最终四句各一次', async (t) => {
  const root = tempRoot(t)
  const lines = []
  let visible = 1
  const all = [
    utterance(1, 'user', 1, U1),
    utterance(2, 'assistant', 1, A1),
    utterance(3, 'user', 2, U2),
    utterance(4, 'assistant', 2, A2),
  ]
  const loader = async () => all.slice(0, visible)
  // 时间线：首读(仅U1) -> 30ms 首次补读(仅U1,A1) -> turn2 补读链在 +80ms 后重试(110ms)。
  const pipeline = pipelineFor(root, lines, { loadUtterances: loader, captureDelaysMs: [30, 80, 80] })
  t.after(() => pipeline.close())

  // 两轮钩子相邻触发：此刻磁盘上只有 user1。
  const firstPromise = pipeline.onTurnStopping({ agent: { id: 's-two' }, turn: 1 })
  const secondPromise = pipeline.onTurnStopping({ agent: { id: 's-two' }, turn: 2 })
  const [first, second] = await Promise.all([firstPromise, secondPromise])
  assert.equal(first.fresh, 1)
  assert.equal(second.fresh, 0)
  // 首次补读时只刷出了 user1 与 assistant1，第二轮尾答复仍未落盘。
  visible = 2
  await new Promise((resolve) => setTimeout(resolve, 60))
  const mid = readEntries(root, 's-two')
  assert.deepEqual(mid.map((entry) => entry.text), [U1, A1], 'turn1 补采成功，turn2 仍未落盘')
  // 稍后两轮全部落盘；第二轮的补读链仍在，必须取到尾答复。
  visible = 4
  await pipeline.whenIdle()
  const entries = readEntries(root, 's-two')
  assert.deepEqual(entries.map((entry) => entry.text), [U1, A1, U2, A2])
  assert.equal(new Set(entries.map((entry) => entry.sourceSeq)).size, 4)
})

test('A4-③ 始终读不到最终答复：audit 明确 unpersisted，手动补采入口可重试成功', async (t) => {
  const root = tempRoot(t)
  const lines = []
  let landed = false
  const loader = async () => landed
    ? [utterance(1, 'user', 1, U1), utterance(2, 'assistant', 1, A1)]
    : [utterance(1, 'user', 1, U1)]
  const pipeline = pipelineFor(root, lines, { loadUtterances: loader, captureDelaysMs: [5, 5] })
  t.after(() => pipeline.close())

  const first = await pipeline.onTurnStopping({ agent: { id: 's-unpersisted' }, turn: 1 })
  assert.equal(first.fresh, 1)
  await pipeline.whenIdle()
  const unpersisted = lines.filter((line) => line.includes('capture unpersisted'))
  assert.equal(unpersisted.length, 1, '档位耗尽后只记一条明确未落盘审计')
  assert.ok(unpersisted[0].startsWith('gam pipeline: session=s-unpersisted'))
  assert.match(unpersisted[0], /turn=1/)
  assert.match(unpersisted[0], /attempts=3/)
  assert.equal(unpersisted[0].includes(A1), false, '审计不包含原话/答复正文')
  assert.deepEqual(readEntries(root, 's-unpersisted').map((entry) => entry.role), ['user'])

  // 文件稍后落盘，手动补采入口立即重读并完整摄入最后答复。
  landed = true
  assert.equal(typeof pipeline.recoverSession, 'function')
  const recovered = await pipeline.recoverSession('s-unpersisted', { turn: 1 })
  assert.ok(recovered)
  assert.equal(recovered.fresh, 1)
  assert.deepEqual(recovered.capture, { turn: 1, landed: true })
  const entries = readEntries(root, 's-unpersisted')
  assert.deepEqual(entries.map((entry) => entry.role), ['user', 'assistant'])
  assert.equal(entries[1].text, A1)
  const again = await pipeline.catchUpSession('s-unpersisted', { turn: 1 })
  assert.equal(again.fresh, 0)
  assert.equal(again.capture.landed, true)
  assert.equal(readEntries(root, 's-unpersisted').length, 2)
})

test('A4-③ 延迟期间 close：清计时器、审计取消、whenIdle 不挂起、关闭后不写', async (t) => {
  const root = tempRoot(t)
  const lines = []
  const pipeline = pipelineFor(root, lines, {
    loadUtterances: async () => [utterance(1, 'user', 1, U1)],
    captureDelaysMs: [60000],
  })
  const first = await pipeline.onTurnStopping({ agent: { id: 's-close' }, turn: 1 })
  assert.equal(first.fresh, 1)
  pipeline.close()
  await Promise.race([
    pipeline.whenIdle(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('whenIdle 未在 close 后释放')), 1000)),
  ])
  assert.ok(lines.some((line) => line.includes('capture cancelled (closed)') && line.includes('session=s-close') && line.includes('turn=1')))
  assert.equal(await pipeline.onTurnStopping({ agent: { id: 's-close' }, turn: 2 }), null)
  assert.deepEqual(await pipeline.catchUpSession('s-close'), { skipped: true, reason: 'closed' })
  assert.deepEqual(readEntries(root, 's-close').map((entry) => entry.text), [U1])
})

test('A2/A4-④ 审计计数齐全、errors 只含去重 error.code，不泄漏 message/正文', () => {
  const sensitive = ['SENSITIVE_ASSISTANT_BODY', 'SENSITIVE_LLM_MESSAGE', 'SENSITIVE_TOOL_STDOUT']
  const consolidated = {
    processed: 4,
    completed: 1,
    failed: 3,
    retried: 2,
    quarantined: 1,
    pendingAfter: 4,
    results: [
      { ok: true, completed: true, source: 'fallback', error: { code: 'LLM_TIMEOUT', message: sensitive[0] + sensitive[1] } },
      { ok: false, status: 'retry', error: { code: 'LLM_RATE_LIMITED', message: sensitive[1] } },
      { ok: false, status: 'quarantined', error: { code: 'CONSOLIDATION_SCHEMA_INVALID', message: sensitive[2] } },
      { ok: false, status: 'retry', error: { code: 'LLM_RATE_LIMITED', message: sensitive[0] } },
    ],
  }
  const summary = summarizeConsolidation(consolidated, { previousPending: 6, pendingAfterFallback: 99 })
  assert.equal(summary.processed, 4)
  assert.equal(summary.completed, 1)
  assert.equal(summary.failed, 3)
  assert.equal(summary.retried, 2)
  assert.equal(summary.quarantined, 1)
  assert.equal(summary.pendingAfter, 4)
  assert.equal(summary.previousPending, 6)
  assert.deepEqual(summary.errorCodes, ['LLM_RATE_LIMITED', 'CONSOLIDATION_SCHEMA_INVALID'])
  assert.equal(summary.fallbacks, 1, '仅 ok:true 的回退成功计入 fallbacks')
  assert.deepEqual(summary.fallbackErrorCodes, ['LLM_TIMEOUT'], '回退成功保留底层错误码，供审计诊断')
  const line = formatPipelineAudit({ sessionId: 's-audit', fresh: 5, summary })
  assert.ok(line.startsWith('gam pipeline: session=s-audit'))
  for (const field of [
    'fresh=5', 'previousPending=6', 'attempted=4', 'completed=1', 'failed=3',
    'retried=2', 'quarantined=1', 'pendingAfter=4', 'processed=4',
    'errors=LLM_RATE_LIMITED,CONSOLIDATION_SCHEMA_INVALID', 'pending=6',
    'fallbacks=1 fallbackErrors=LLM_TIMEOUT',
  ]) {
    assert.ok(line.includes(field), '审计行应含 ' + field + '：' + line)
  }
  for (const secret of sensitive) assert.equal(line.includes(secret), false, '审计不得泄漏 ' + secret)
  const fields = Object.fromEntries(line.split(' ').filter((token) => token.includes('=') && !token.startsWith('session=')).map((token) => {
    const at = token.indexOf('=')
    return [token.slice(0, at), token.slice(at + 1)]
  }))
  assert.equal(fields.errors, 'LLM_RATE_LIMITED,CONSOLIDATION_SCHEMA_INVALID', 'errors= 只含真正失败的错误码')
  assert.equal(fields.errors.includes('LLM_TIMEOUT'), false, 'ok:true 的 LLM 回退不算失败，不进 errors=')
  assert.equal(fields.fallbackErrors, 'LLM_TIMEOUT', 'LLM 回退及底层码只在 fallbackErrors= 体现')

  // 非法 error.code（含空格/正文）按 UNKNOWN 输出，绝不透传。
  const poisoned = summarizeConsolidation({
    processed: 1, completed: 0, failed: 1, retried: 0, quarantined: 1, pendingAfter: 1,
    results: [{ ok: false, status: 'quarantined', error: { code: 'bad code ' + sensitive[0], message: sensitive[0] } }],
  }, { previousPending: 1 })
  const poisonedLine = formatPipelineAudit({ sessionId: 's-poison', fresh: 0, summary: poisoned })
  assert.ok(poisonedLine.includes('errors=UNKNOWN'))
  for (const secret of sensitive) assert.equal(poisonedLine.includes(secret), false)

  const idle = formatPipelineAudit({ sessionId: 's-idle', fresh: 0, summary: idleSummary(2) })
  for (const field of ['fresh=0', 'previousPending=2', 'attempted=0', 'completed=0', 'failed=0', 'retried=0', 'quarantined=0', 'pendingAfter=2', 'processed=0']) {
    assert.ok(idle.includes(field), 'fresh=0 同组零值应含 ' + field)
  }
  assert.equal(idle.includes('errors='), false, '无失败不输出 errors=')
  assert.equal(idle.includes('fallbacks='), false, '无回退不输出 fallbacks=')
  assert.equal(idle.includes('fallbackErrors='), false, '无回退不输出 fallbackErrors=')
})

test('A2/A4-④ 回退审计：仅成功回退计数并去重 fallbackErrors，失败不混入，无回退不出现字段', () => {
  const secret = 'SENSITIVE_PROVIDER_BODY_ARREARAGE_ACCOUNT'
  const summary = summarizeConsolidation({
    processed: 7, completed: 4, failed: 3, retried: 2, quarantined: 1, pendingAfter: 3,
    results: [
      // 成功回退：source=fallback 与 degraded=true 两种标记都算，但同一个底层码只记一次。
      { ok: true, completed: true, source: 'fallback', error: { code: 'PROVIDER_HTTP_400', message: 'Arrearage ' + secret } },
      { ok: true, completed: true, source: 'rule', degraded: true, error: { code: 'PROVIDER_HTTP_400', message: secret } },
      // 稳定码非法/缺失时归 UNKNOWN，绝不透传含正文的错误码或 message。
      { ok: true, completed: true, degraded: true, error: { code: 'bad code ' + secret, message: secret } },
      // 正常 LLM 成功，不算回退。
      { ok: true, completed: true, source: 'llm' },
      // 失败结果即使带 source=fallback/degraded 也不能混入成功回退统计，只进 errors=。
      { ok: false, status: 'retry', source: 'fallback', degraded: true, error: { code: 'FAILURE_ONLY', message: secret } },
      { ok: false, status: 'quarantined', source: 'fallback', degraded: true, error: { code: 'FAILURE_ONLY', message: secret } },
      { ok: false, status: 'retry', error: { code: 'FAILURE_ONLY', message: secret } },
    ],
  }, { previousPending: 7 })
  assert.equal(summary.processed, 7)
  assert.equal(summary.completed, 4)
  assert.equal(summary.failed, 3)
  assert.equal(summary.retried, 2)
  assert.equal(summary.quarantined, 1)
  assert.deepEqual(summary.errorCodes, ['FAILURE_ONLY'], 'errors= 只来自失败结果并去重')
  assert.equal(summary.fallbacks, 3, '只统计成功结果中的 source=fallback 或 degraded=true')
  assert.deepEqual(summary.fallbackErrorCodes, ['PROVIDER_HTTP_400', 'UNKNOWN'], '回退码去重、空/非法归 UNKNOWN，不含失败码')
  const line = formatPipelineAudit({ sessionId: 's-mixed-fallback', fresh: 7, summary })
  assert.ok(line.includes('completed=4 failed=3'), '回退成功仍计 completed，不算 failed：' + line)
  const fields = Object.fromEntries(line.split(' ').filter((token) => token.includes('=') && !token.startsWith('session=')).map((token) => {
    const at = token.indexOf('=')
    return [token.slice(0, at), token.slice(at + 1)]
  }))
  assert.equal(fields.errors, 'FAILURE_ONLY')
  assert.equal(fields.fallbacks, '3')
  assert.equal(fields.fallbackErrors, 'PROVIDER_HTTP_400,UNKNOWN')
  assert.equal(line.includes('FAILURE_ONLY,') || fields.fallbackErrors.includes('FAILURE_ONLY'), false, '失败码不混入 fallbackErrors')
  assert.equal(line.includes(secret), false, '不泄漏 Provider 原始 message')
  assert.equal(line.includes('Arrearage'), false, '不泄漏原始错误正文')

  // 仅有成功回退：不出现 errors=，只出现 fallbacks= 与 fallbackErrors=。
  const onlyFallback = summarizeConsolidation({
    processed: 1, completed: 1, failed: 0, retried: 0, quarantined: 0, pendingAfter: 0,
    results: [{ ok: true, completed: true, degraded: true, error: { code: 'LLM_BILLING', message: secret } }],
  }, { previousPending: 1 })
  assert.equal(onlyFallback.fallbacks, 1)
  assert.deepEqual(onlyFallback.fallbackErrorCodes, ['LLM_BILLING'])
  assert.deepEqual(onlyFallback.errorCodes, [] )
  const onlyLine = formatPipelineAudit({ sessionId: 's-only-fallback', fresh: 1, summary: onlyFallback })
  assert.ok(onlyLine.includes('completed=1 failed=0'))
  assert.ok(onlyLine.includes('fallbacks=1 fallbackErrors=LLM_BILLING'))
  assert.equal(onlyLine.includes(' errors='), false, '仅回退没有真正失败，不输出 errors=')
  assert.equal(onlyLine.includes(secret), false)

  // 无任何回退：新字段一律不追加，审计行保持旧形状。
  const normal = summarizeConsolidation({
    processed: 1, completed: 1, failed: 0, retried: 0, quarantined: 0, pendingAfter: 0,
    results: [{ ok: true, completed: true, source: 'llm', error: null }],
  }, { previousPending: 1 })
  assert.equal(normal.fallbacks, 0)
  assert.deepEqual(normal.fallbackErrorCodes, [])
  const normalLine = formatPipelineAudit({ sessionId: 's-normal', fresh: 1, summary: normal })
  assert.equal(normalLine.includes('fallbacks='), false)
  assert.equal(normalLine.includes('fallbackErrors='), false)
  assert.equal(normalLine.includes(' errors='), false)

  // 旧回执/缺失字段：idleSummary 与逐字段量化后仍为 0 个回退。
  assert.equal(idleSummary(0).fallbacks, 0)
  assert.deepEqual(idleSummary(0).fallbackErrorCodes, [])
  assert.equal(idleSummary(2).fallbacks, 0)
  assert.deepEqual(idleSummary(2).fallbackErrorCodes, [])
})

test('A2/A4-④ LLM 失败回退规则仍计 completed=，errors 不泄露敏感 message/正文', async (t) => {
  const root = tempRoot(t)
  const lines = []
  const secret = 'SENSITIVE_LLM_MESSAGE_DO_NOT_LEAK'
  const utterances = [utterance(1, 'user', 1, U1), utterance(2, 'assistant', 1, A1)]
  const pipeline = pipelineFor(root, lines, {
    loadUtterances: async () => utterances,
    config: { consolidation: 'on', consolidationMaxTokens: 4, consolidationThreshold: 1, consolidationJobsPerTurn: 2 },
    llm: async () => { throw Object.assign(new Error(secret + ' ' + A1), { code: 'LLM_TIMEOUT' }) },
  })
  t.after(() => pipeline.close())

  const result = await pipeline.ingestSession('s-fallback')
  assert.ok(result)
  assert.equal(result.fresh, 2)
  const consolidated = result.consolidated
  assert.equal(consolidated.processed, 2)
  assert.equal(consolidated.completed, 2, 'LLM 失败后规则回退成功计入 completed')
  assert.equal(consolidated.failed, 0)
  assert.equal(consolidated.retried, 0)
  assert.equal(consolidated.quarantined, 0)
  assert.equal(consolidated.pendingAfter, 0)
  assert.equal(consolidated.results.every((item) => item.ok === true && item.source === 'fallback'), true)

  const sessionLines = auditLines(lines, 's-fallback')
  assert.equal(sessionLines.length, 1)
  const line = sessionLines[0]
  for (const field of ['fresh=2', 'completed=2', 'failed=0', 'retried=0', 'quarantined=0', 'pendingAfter=0', 'processed=2']) {
    assert.ok(line.includes(field), '审计行应含 ' + field + '：' + line)
  }
  assert.equal(line.includes('errors='), false, '回退成功不算失败，不输出 errors=')
  assert.equal(line.includes(secret), false, '不得泄漏 error.message')
  assert.ok(line.includes('fallbacks=2 fallbackErrors=LLM_TIMEOUT'), '回退成功必须让底层错误码在审计可见：' + line)
  assert.equal(line.includes('LLM_TIMEOUT') && !line.includes('fallbackErrors=LLM_TIMEOUT'), false)
  assert.equal(/\berrors=/.test(line), false, '回退成功不计失败，不输出 errors=')
  assert.equal(/ fallbacks=/.test(line), true)
  assert.equal(line.includes(U1), false)
  assert.equal(line.includes(A1), false)
  assert.ok(lines.every((item) => !item.includes(secret)))

  // 原文页确实基于原文建立，规则回退仍然成功。
  const pages = openPageStore({ root: path.join(root, 'gam') })
  const listed = pages.list({ sessionId: 's-fallback', limit: 100 })
  assert.equal(listed.total, 2)
  assert.ok(listed.items.map((item) => pages.get(item.pageId).text).some((text) => text.includes(A1)))

  // 重放 fresh=0 也输出同一组零值计数，不再触发巩固/LLM。
  const replay = await pipeline.ingestSession('s-fallback')
  assert.equal(replay.fresh, 0)
  const replayLine = auditLines(lines, 's-fallback')[1]
  for (const field of ['fresh=0', 'completed=0', 'failed=0', 'retried=0', 'quarantined=0', 'pendingAfter=0', 'processed=0']) {
    assert.ok(replayLine.includes(field), '重放审计行应含 ' + field + '：' + replayLine)
  }
  assert.equal(replayLine.includes('errors='), false)
  assert.equal(replayLine.includes('fallbacks='), false, '重放无新结果，不输出 fallbacks=')
  assert.equal(replayLine.includes('fallbackErrors='), false)
})

test('A2/A4-④ runtime 异常 catch 只审计 error.code 与 session，不泄漏 message', async (t) => {
  const root = tempRoot(t)
  const lines = []
  const secret = 'SENSITIVE_SESSION_READ_MESSAGE'
  const loader = async () => {
    throw Object.assign(new Error(secret + ' ' + U1), { code: 'SESSION_READ_FAILED' })
  }
  const pipeline = pipelineFor(root, lines, { loadUtterances: loader, captureDelaysMs: [5, 5] })
  t.after(() => pipeline.close())

  const first = await pipeline.onTurnStopping({ agent: { id: 's-error' }, turn: 3 })
  assert.equal(first, null, '首读失败返回 null，不让异常冒到宿主事件循环')
  await pipeline.whenIdle()
  assert.ok(lines.some((line) => line.startsWith('gam pipeline: session=s-error failed: code=SESSION_READ_FAILED')), '首读失败审计只带错误码')
  assert.ok(lines.some((line) => line.includes('catch-up failed: code=SESSION_READ_FAILED')))
  assert.ok(lines.some((line) => line.includes('capture unpersisted') && line.includes('turn=3')))
  assert.ok(lines.every((line) => !line.includes(secret)), '任何审计行不得出现 error.message')
  assert.ok(lines.every((line) => !line.includes(U1)), '任何审计行不得出现会话正文')
  assert.equal(JSON.stringify(lines).includes('SENSITIVE'), false)

  const manual = await pipeline.catchUpSession('s-error', { turn: 3 })
  assert.equal(manual, null, '手动补采读取失败返回 null 并审计错误码')
  assert.ok(lines.some((line) => line.startsWith('gam pipeline: session=s-error failed: code=SESSION_READ_FAILED')))
  assert.ok(lines.every((line) => !line.includes(secret)))
})

test('A4-① 真实读盘路径：同回合中间 assistant 已落盘、最终答复未刷盘时不误判已采，最终以 turn/end 确认', async (t) => {
  const root = tempRoot(t)
  const sessionsRoot = path.join(root, 'sessions')
  const sessionDir = path.join(sessionsRoot, 'session-s-disk')
  fs.mkdirSync(sessionDir, { recursive: true })
  const file = path.join(sessionDir, 'session.v4.jsonl')
  const lines = []
  const header = { type: 'session', version: 4, seq: 0, cwd: root }
  const userEvent = {
    type: 'user/message', seq: 1, time: 1765000000001,
    data: { turn: 1, content: [{ type: 'text', text: U1 }], source: { kind: 'user' } },
  }
  const mid = '中间进度：先查一下资料，再给最终结论。'
  const intermediate = {
    type: 'assistant/message', seq: 2, time: 1765000000002,
    data: {
      turn: 1, step: 1,
      message: {
        id: 'm-mid',
        content: [
          { type: 'text', text: mid },
          { type: 'tool-call', id: 'call-1', name: 'read', arguments: '{}' },
        ],
      },
    },
  }
  fs.writeFileSync(file, [header, userEvent, intermediate].map((event) => JSON.stringify(event)).join('\n') + '\n', 'utf8')

  // 默认 loadUtterances 读取真实会话文件；不注入 loader。
  const pipeline = createGamPipeline({
    config: { consolidation: 'on', consolidationMaxTokens: 5000, consolidationThreshold: 1, sessionsRoot },
    dataDirOf: () => root,
    audit: (line) => lines.push(line),
    llm: null,
    captureDelaysMs: [30, 80, 80],
  })
  t.after(() => pipeline.close())

  const first = await pipeline.onTurnStopping({ agent: { id: 's-disk' }, turn: 1 })
  assert.equal(first.fresh, 2, '首读已见 user 与同回合中间 assistant')
  const entriesFirst = readEntries(root, 's-disk')
  assert.deepEqual(entriesFirst.map((entry) => entry.text), [U1, mid])

  // 30ms 首次补读：仍只有中间 assistant，没有本回合 turn/end，不得误判最终答复已落盘。
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(lines.some((line) => line.includes('capture unpersisted')), false, '仍在有界重试窗口内，不应提前报未落盘')
  assert.equal(readEntries(root, 's-disk').length, 2)

  // 最终 assistant/message 与 turn/end 稍后同批刷盘（顺序追加）。
  const finalText = '最终答复：资料已核对完毕，这就是本回合最后一条助手答复。'
  const finalEvent = {
    type: 'assistant/message', seq: 3, time: 1765000000003,
    data: { turn: 1, step: 2, message: { id: 'm-final', content: [{ type: 'text', text: finalText }] } },
  }
  const turnEnd = { type: 'turn/end', seq: 4, time: 1765000000004, data: { turn: 1, reason: { kind: 'completed' } } }
  fs.appendFileSync(file, [finalEvent, turnEnd].map((event) => JSON.stringify(event)).join('\n') + '\n', 'utf8')

  await pipeline.whenIdle()
  const entries = readEntries(root, 's-disk')
  assert.deepEqual(entries.map((entry) => entry.text), [U1, mid, finalText])
  assert.deepEqual(entries.map((entry) => entry.sourceSeq), [1, 2, 3])
  assert.equal(lines.some((line) => line.includes('capture unpersisted')), false, '最终答复与 turn/end 已落盘，不应报未落盘')

  const replay = await pipeline.catchUpSession('s-disk', { turn: 1 })
  assert.equal(replay.fresh, 0)
  assert.deepEqual(replay.capture, { turn: 1, landed: true })
  assert.equal(readEntries(root, 's-disk').length, 3, '补采后再次重读无重复')
})

test('A4 辅助：assistantLanded 识别事件/回合元数据，errorCodeOf 只回稳定码，延迟档位有界', () => {
  assert.deepEqual([...DEFAULT_CAPTURE_DELAYS_MS], [200, 500, 1000, 2000])
  assert.equal(Object.isFrozen(DEFAULT_CAPTURE_DELAYS_MS), true)
  assert.deepEqual(captureDelaysOf([10, 20]), [10, 20])
  assert.deepEqual(captureDelaysOf([]), [...DEFAULT_CAPTURE_DELAYS_MS])
  assert.deepEqual(captureDelaysOf([-1]), [...DEFAULT_CAPTURE_DELAYS_MS])
  assert.deepEqual(captureDelaysOf('bad'), [...DEFAULT_CAPTURE_DELAYS_MS])

  const u1 = utterance(1, 'user', 1, U1)
  const a1 = utterance(2, 'assistant', 1, A1)
  assert.equal(assistantLanded({ utterances: [u1] }, 1), false, '只有 user 未落盘')
  assert.equal(assistantLanded({ utterances: [u1, a1] }, 1), true)
  assert.equal(assistantLanded({ utterances: [u1, a1] }, 2), false, '回合元数据不匹配不算本回合已落盘')
  // 真实事件路径：中间 step 的 assistant/message 不能当作最终答复已落盘；turn/end 才是完成标记。
  assert.equal(assistantLanded({ utterances: [u1, a1], events: [{ type: 'assistant/message', data: { turn: 1, step: 1 } }] }, 1), false)
  assert.equal(assistantLanded({ utterances: [u1, a1], events: [{ type: 'assistant/message', data: { turn: 1, step: 1 } }, { type: 'turn/end', data: { turn: 1 } }] }, 1), true)
  assert.equal(assistantLanded({ utterances: [u1, a1], events: [{ type: 'turn/end', data: { turn: 2 } }] }, 1), false)
  assert.equal(assistantLanded({ utterances: [u1] }, undefined), false)
  assert.equal(assistantLanded({ utterances: [u1, a1] }, undefined), true)
  assert.equal(assistantLanded(null, 1), false)

  assert.equal(errorCodeOf(Object.assign(new Error('secret body'), { code: 'LLM_TIMEOUT' })), 'LLM_TIMEOUT')
  assert.equal(errorCodeOf({ message: 'only message secret' }), 'UNKNOWN')
  assert.equal(errorCodeOf({ code: 'bad code secret' }), 'UNKNOWN')
  assert.equal(errorCodeOf({ cause: { code: 'ECONNRESET' } }), 'ECONNRESET')
  assert.equal(errorCodeOf({ name: 'TypeError', message: 'secret body' }), 'TypeError')
  assert.equal(errorCodeOf(null), 'UNKNOWN')
  assert.equal(errorCodeOf('secret body'), 'UNKNOWN')

  // 旧回执/缺失字段按零值兼容。
  const legacy = summarizeConsolidation({ processed: 1 }, { previousPending: 2, pendingAfterFallback: 3 })
  assert.equal(legacy.processed, 1)
  assert.equal(legacy.completed, 0)
  assert.equal(legacy.failed, 0)
  assert.equal(legacy.retried, 0)
  assert.equal(legacy.quarantined, 0)
  assert.equal(legacy.pendingAfter, 3)
  assert.equal(legacy.previousPending, 2)
  assert.deepEqual(legacy.errorCodes, [])
  assert.equal(legacy.fallbacks, 0)
  assert.deepEqual(legacy.fallbackErrorCodes, [])
})




