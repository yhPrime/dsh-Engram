import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_RETRY_BACKOFF_MS,
  openIngest,
} from '../consolidate/ingest.js'
import { openConsolidator } from '../consolidate/consolidator.js'
import { openGraphStore } from '../graph/graph-store.js'

function tempRoot(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-' + name + '-'))
}

function createClock(start = 1800000000000) {
  const state = { t: start }
  return {
    now: () => state.t,
    advance: (ms) => { state.t += ms },
    set: (value) => { state.t = value },
  }
}

function queueLines(root) {
  const file = path.join(root, 'ingest', 'queue.jsonl')
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

function queueRaw(root) {
  return fs.readFileSync(path.join(root, 'ingest', 'queue.jsonl'), 'utf8')
}

function setup(options = {}) {
  const root = options.root || tempRoot('consolidate-reliability')
  const clock = options.clock || createClock()
  const sessionId = options.sessionId || 'default'
  const ingest = openIngest({
    root,
    sessionId,
    maxTokens: 10000,
    threshold: 0.99,
    now: clock.now,
    ...(options.ingestOptions || {}),
  })
  const graph = openGraphStore({
    root,
    now: clock.now,
    resolveRef: (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true),
  })
  const consolidator = openConsolidator({ root, ingest, graph, llm: options.llm || null, now: clock.now })
  async function seed(texts, seedOptions = {}) {
    const target = seedOptions.ingest || ingest
    for (let index = 0; index < texts.length; index += 1) {
      await target.push({ text: texts[index], turn: ((seedOptions.turnBase || 0) + index + 1) })
    }
    return target.flush('manual')
  }
  return {
    root,
    clock,
    ingest,
    graph,
    consolidator,
    seed,
    cleanup() {
      try { graph.close() } catch {}
      try { ingest.close() } catch {}
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
}

function oldJobLine(record) {
  return JSON.stringify({
    type: 'job',
    key: record.key,
    sessionId: record.sessionId,
    reason: record.reason,
    pageId: record.pageId,
    startSeq: record.startSeq,
    endSeq: record.endSeq,
    startTurn: record.startTurn,
    endTurn: record.endTurn,
    tokens: record.tokens,
    entries: record.entries,
    createdAt: record.createdAt,
  })
}

test('① 瞬时失败按 1m/5m 退避，第 3 次隔离有死信回执，重开队列状态一致', async () => {
  const context = setup()
  const { root, ingest, consolidator, clock } = context
  try {
    const job = await context.seed(['第一条：函数。', '第二条：方程。'])
    const t0 = clock.now()
    const originalComplete = ingest.complete
    ingest.complete = (key) => {
      throw new Error('complete failed once')
    }

    const first = await consolidator.consolidatePending({ limit: 5 })
    assert.equal(first.processed, 1)
    assert.equal(first.attempted, 1)
    assert.equal(first.previousPending, 1)
    assert.equal(first.completed, 0)
    assert.equal(first.failed, 1)
    assert.equal(first.retried, 1)
    assert.equal(first.quarantined, 0)
    assert.equal(first.pendingAfter, 1)
    const r1 = first.results[0]
    assert.deepEqual(Object.keys(r1).sort(), ['attempts', 'error', 'jobKey', 'nextRetryAt', 'ok', 'quarantined', 'retryable', 'status'].sort())
    assert.equal(r1.ok, false)
    assert.equal(r1.jobKey, job.key)
    assert.equal(r1.error.code, 'CONSOLIDATION_FAILED')
    assert.equal(r1.error.message, 'complete failed once')
    assert.equal(r1.retryable, true)
    assert.equal(r1.status, 'retry')
    assert.equal(r1.attempts, 1)
    assert.equal(r1.nextRetryAt, t0 + 60000)
    assert.equal(r1.quarantined, false)

    // 活跃积压含冷却中的 retry；eligible 不到点不处理
    assert.equal(ingest.pending().length, 1)
    assert.equal(ingest.eligible().length, 0)
    assert.deepEqual(ingest.snapshot().queueCounts, { complete: 0, pending: 0, retry: 1, quarantined: 0 })
    let jobs = ingest.jobs()
    assert.equal(jobs[0].status, 'retry')
    assert.equal(jobs[0].attempts, 1)
    assert.deepEqual(jobs[0].lastError, { code: 'CONSOLIDATION_FAILED', at: t0 })
    assert.equal(jobs[0].nextRetryAt, t0 + 60000)
    assert.equal(jobs[0].quarantinedAt, null)
    assert.equal(jobs[0].deadLetter, null)

    // 事件只追加，且不含 message/原文正文
    const linesAfterFirst = queueLines(root)
    assert.equal(linesAfterFirst.length, 2)
    assert.deepEqual(linesAfterFirst[1], {
      type: 'retry',
      key: job.key,
      ts: t0,
      error: { code: 'CONSOLIDATION_FAILED' },
      attempts: 1,
      nextRetryAt: t0 + 60000,
    })
    const rawAfterFirst = queueRaw(root)
    assert.ok(!rawAfterFirst.includes('complete failed once'))
    assert.ok(!rawAfterFirst.includes('函数'))
    assert.ok(!rawAfterFirst.includes('方程'))

    // 进程重开：状态一致，冷却中仍不处理
    const reopened = openIngest({ root, maxTokens: 10000, threshold: 0.99, now: clock.now })
    assert.deepEqual(reopened.jobs(), ingest.jobs())
    assert.equal(reopened.eligible().length, 0)
    assert.equal(reopened.pending().length, 1)
    assert.deepEqual(reopened.snapshot().queueCounts, { complete: 0, pending: 0, retry: 1, quarantined: 0 })

    clock.advance(59999)
    const early = await consolidator.consolidatePending({ limit: 5 })
    assert.equal(early.processed, 0)
    assert.equal(early.attempted, 0)
    assert.equal(early.previousPending, 1)
    assert.equal(early.pendingAfter, 1)
    assert.equal(queueLines(root).length, 2)

    // 到点重试：第 2 次失败排 5m
    clock.set(t0 + 60000)
    assert.equal(ingest.eligible().length, 1)
    const second = await consolidator.consolidatePending({ limit: 5 })
    assert.equal(second.processed, 1)
    assert.equal(second.completed, 0)
    assert.equal(second.failed, 1)
    assert.equal(second.retried, 1)
    assert.equal(second.quarantined, 0)
    assert.equal(second.pendingAfter, 1)
    assert.equal(second.results[0].attempts, 2)
    assert.equal(second.results[0].nextRetryAt, t0 + 60000 + 300000)
    assert.equal(second.results[0].status, 'retry')
    assert.deepEqual(queueLines(root)[2], {
      type: 'retry',
      key: job.key,
      ts: t0 + 60000,
      error: { code: 'CONSOLIDATION_FAILED' },
      attempts: 2,
      nextRetryAt: t0 + 60000 + 300000,
    })
    clock.advance(299999)
    assert.equal(ingest.eligible().length, 0)
    assert.equal((await consolidator.consolidatePending({ limit: 5 })).processed, 0)

    // 第 3 次可重试失败 → 终态隔离（死信回执）
    clock.set(t0 + 60000 + 300000)
    const third = await consolidator.consolidatePending({ limit: 5 })
    assert.equal(third.processed, 1)
    assert.equal(third.completed, 0)
    assert.equal(third.failed, 1)
    assert.equal(third.retried, 0)
    assert.equal(third.quarantined, 1)
    assert.equal(third.pendingAfter, 0)
    const r3 = third.results[0]
    assert.equal(r3.ok, false)
    assert.equal(r3.status, 'quarantined')
    assert.equal(r3.quarantined, true)
    assert.equal(r3.retryable, true)
    assert.equal(r3.attempts, 3)
    assert.equal(r3.nextRetryAt, null)
    assert.equal(r3.error.code, 'CONSOLIDATION_FAILED')

    assert.equal(ingest.pending().length, 0)
    assert.equal(ingest.eligible().length, 0)
    const isolated = ingest.quarantined()
    assert.equal(isolated.length, 1)
    assert.equal(isolated[0].status, 'quarantined')
    assert.equal(isolated[0].attempts, 3)
    assert.equal(isolated[0].nextRetryAt, null)
    assert.equal(isolated[0].quarantinedAt, t0 + 360000)
    assert.deepEqual(isolated[0].lastError, { code: 'CONSOLIDATION_FAILED', at: t0 + 360000 })
    assert.deepEqual(isolated[0].deadLetter, { at: t0 + 360000, code: 'CONSOLIDATION_FAILED', attempts: 3 })
    assert.deepEqual(ingest.snapshot().queueCounts, { complete: 0, pending: 0, retry: 0, quarantined: 1 })

    const linesAfterThird = queueLines(root)
    assert.equal(linesAfterThird.length, 4)
    assert.deepEqual(linesAfterThird[3], {
      type: 'quarantine',
      key: job.key,
      ts: t0 + 360000,
      error: { code: 'CONSOLIDATION_FAILED' },
      attempts: 3,
      retryable: true,
    })
    const rawAfterThird = queueRaw(root)
    assert.ok(!rawAfterThird.includes('complete failed once'))
    assert.ok(!rawAfterThird.includes('函数'))

    // 已隔离不重试、不重复计数、不追加事件
    clock.advance(24 * 3600000)
    assert.equal(ingest.eligible().length, 0)
    const fourth = await consolidator.consolidatePending({ limit: 5 })
    assert.equal(fourth.processed, 0)
    assert.equal(queueLines(root).length, 4)
    ingest.complete = originalComplete
    assert.equal(ingest.complete(job.key), false)
    assert.equal(queueLines(root).length, 4)
    assert.deepEqual(ingest.recordFailure(job.key, { code: 'LATE' }), isolated[0])
    assert.equal(queueLines(root).length, 4)

    // 重开：隔离终态与死信回执可从事件重建
    const reopened2 = openIngest({ root, maxTokens: 10000, threshold: 0.99, now: clock.now })
    assert.deepEqual(reopened2.jobs(), ingest.jobs())
    assert.equal(reopened2.eligible().length, 0)
    assert.equal(reopened2.pending().length, 0)
    assert.equal(reopened2.quarantined().length, 1)
    assert.deepEqual(reopened2.quarantined()[0].deadLetter, { at: t0 + 360000, code: 'CONSOLIDATION_FAILED', attempts: 3 })
    assert.deepEqual(reopened2.snapshot().queueCounts, { complete: 0, pending: 0, retry: 0, quarantined: 1 })
  } finally {
    context.cleanup()
  }
})

test('退避表：默认 1m/5m/30m 三档，支持 openIngest/recordFailure 覆盖 maxAttempts 与 backoffMs', async () => {
  assert.equal(DEFAULT_MAX_ATTEMPTS, 3)
  assert.deepEqual([...DEFAULT_RETRY_BACKOFF_MS], [60000, 300000, 1800000])

  const context = setup({ ingestOptions: { maxAttempts: 4 } })
  try {
    const { ingest, clock } = context
    const job = await context.seed(['退避表测试。'])
    const t0 = clock.now()
    assert.equal(ingest.recordFailure('no-such-key'), null)

    let current = ingest.recordFailure(job.key)
    assert.equal(current.status, 'retry')
    assert.equal(current.attempts, 1)
    assert.equal(current.nextRetryAt, t0 + 60000)

    clock.advance(60000)
    current = ingest.recordFailure(job.key, { code: 'SECOND' })
    assert.equal(current.attempts, 2)
    assert.equal(current.nextRetryAt, t0 + 60000 + 300000)

    clock.advance(300000)
    current = ingest.recordFailure(job.key, { code: 'THIRD' })
    assert.equal(current.attempts, 3)
    assert.equal(current.status, 'retry')
    assert.equal(current.nextRetryAt, t0 + 60000 + 300000 + 1800000)

    // 第 4 次（自定义上限）才隔离
    clock.advance(1800000)
    current = ingest.recordFailure(job.key, { code: 'FOURTH' })
    assert.equal(current.attempts, 4)
    assert.equal(current.status, 'quarantined')
    assert.deepEqual(current.deadLetter, { at: t0 + 60000 + 300000 + 1800000, code: 'FOURTH', attempts: 4 })
    assert.deepEqual(ingest.snapshot().queueCounts, { complete: 0, pending: 0, retry: 0, quarantined: 1 })
  } finally {
    context.cleanup()
  }

  const context2 = setup()
  try {
    const { ingest, clock } = context2
    const job = await context2.seed(['单次覆盖参数。'])
    const t0 = clock.now()
    const first = ingest.recordFailure(job.key, { code: 'CUSTOM', maxAttempts: 2, backoffMs: [10] })
    assert.equal(first.status, 'retry')
    assert.equal(first.attempts, 1)
    assert.equal(first.nextRetryAt, t0 + 10)
    clock.advance(10)
    assert.equal(ingest.eligible().length, 1)
    const second = ingest.recordFailure(job.key, { code: 'CUSTOM', maxAttempts: 2, backoffMs: [10] })
    assert.equal(second.status, 'quarantined')
    assert.equal(second.attempts, 2)
    assert.equal(second.nextRetryAt, null)
  } finally {
    context2.cleanup()
  }
})

test('② 永久失败码与 retryable:false 立即隔离', async () => {
  // ingest 直接调用：retryable:false 不排退避、立即终态
  const direct = setup()
  try {
    const { ingest, clock } = direct
    const job = await direct.seed(['立即隔离。'])
    const t0 = clock.now()
    const updated = ingest.recordFailure(job.key, { code: 'PERMANENT_THING', retryable: false })
    assert.equal(updated.status, 'quarantined')
    assert.equal(updated.attempts, 1)
    assert.equal(updated.nextRetryAt, null)
    assert.equal(updated.quarantinedAt, t0)
    assert.deepEqual(updated.lastError, { code: 'PERMANENT_THING', at: t0 })
    assert.deepEqual(updated.deadLetter, { at: t0, code: 'PERMANENT_THING', attempts: 1 })
    assert.deepEqual(ingest.snapshot().queueCounts, { complete: 0, pending: 0, retry: 0, quarantined: 1 })
    assert.deepEqual(queueLines(direct.root)[1], {
      type: 'quarantine', key: job.key, ts: t0, error: { code: 'PERMANENT_THING' }, attempts: 1, retryable: false,
    })
  } finally {
    direct.cleanup()
  }

  // 页面缺失 → CONSOLIDATION_PAGE_MISSING 永久隔离
  const pageMissing = setup()
  try {
    const { ingest, consolidator } = pageMissing
    const job = await pageMissing.seed(['页面缺失。'])
    const originalGet = ingest.pageStore.get
    ingest.pageStore.get = (id) => (id === job.pageId ? null : originalGet.call(ingest.pageStore, id))
    const batch = await consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch.processed, 1)
    assert.equal(batch.completed, 0)
    assert.equal(batch.failed, 1)
    assert.equal(batch.retried, 0)
    assert.equal(batch.quarantined, 1)
    assert.equal(batch.pendingAfter, 0)
    const result = batch.results[0]
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'CONSOLIDATION_PAGE_MISSING')
    assert.equal(result.retryable, false)
    assert.equal(result.status, 'quarantined')
    assert.equal(result.quarantined, true)
    assert.equal(result.attempts, 1)
    assert.equal(result.nextRetryAt, null)
    assert.equal(ingest.quarantined()[0].deadLetter.code, 'CONSOLIDATION_PAGE_MISSING')
    assert.equal((await consolidator.consolidatePending({ limit: 1 })).processed, 0)
  } finally {
    pageMissing.cleanup()
  }

  // graph.verify 失败 → CONSOLIDATION_GRAPH_INVALID 永久隔离
  const graphInvalid = setup()
  try {
    const { ingest, graph, consolidator } = graphInvalid
    await graphInvalid.seed(['图校验失败。'])
    graph.verify = () => ({ ok: false })
    const batch = await consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch.failed, 1)
    assert.equal(batch.retried, 0)
    assert.equal(batch.quarantined, 1)
    assert.equal(batch.pendingAfter, 0)
    const result = batch.results[0]
    assert.equal(result.error.code, 'CONSOLIDATION_GRAPH_INVALID')
    assert.equal(result.retryable, false)
    assert.equal(result.status, 'quarantined')
    assert.equal(result.attempts, 1)
    assert.equal(ingest.quarantined().length, 1)
    assert.deepEqual(ingest.quarantined()[0].deadLetter, {
      at: graphInvalid.clock.now(), code: 'CONSOLIDATION_GRAPH_INVALID', attempts: 1,
    })
  } finally {
    graphInvalid.cleanup()
  }

  // 普通 Error 带 retryable=false → 立即隔离
  const flagged = setup()
  try {
    const { ingest, consolidator } = flagged
    await flagged.seed(['显式不可重试。'])
    ingest.complete = () => {
      const error = new Error('permanent boom')
      error.code = 'CUSTOM_PERMANENT'
      error.retryable = false
      throw error
    }
    const batch = await consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch.quarantined, 1)
    assert.equal(batch.retried, 0)
    const result = batch.results[0]
    assert.equal(result.error.code, 'CUSTOM_PERMANENT')
    assert.equal(result.error.message, 'permanent boom')
    assert.equal(result.retryable, false)
    assert.equal(result.status, 'quarantined')
    assert.equal(result.attempts, 1)
    assert.equal(ingest.quarantined()[0].deadLetter.code, 'CUSTOM_PERMANENT')
  } finally {
    flagged.cleanup()
  }

  // CONSOLIDATION_JOB_INVALID → 永久分类
  const invalid = setup()
  try {
    const { ingest, consolidator } = invalid
    ingest.eligible = () => [{}]
    const batch = await consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch.failed, 1)
    assert.equal(batch.quarantined, 1)
    assert.equal(batch.retried, 0)
    const result = batch.results[0]
    assert.equal(result.ok, false)
    assert.equal(result.jobKey, null)
    assert.equal(result.error.code, 'CONSOLIDATION_JOB_INVALID')
    assert.equal(result.retryable, false)
    assert.equal(result.status, 'quarantined')
    assert.equal(result.quarantined, true)
    assert.equal(result.attempts, 1)
  } finally {
    invalid.cleanup()
  }
})

test('③ 失败 job 不阻塞后续健康 job 与其他会话；永久毒丸只隔离自己', async () => {
  const root = tempRoot('poison-transient')
  const clock = createClock()
  const ingestA = openIngest({ root, sessionId: 'session-a', maxTokens: 10000, threshold: 0.99, now: clock.now })
  const jobA = await (async () => {
    await ingestA.push({ text: 'A 会话第一条：函数。', turn: 1 })
    return ingestA.flush('manual')
  })()
  ingestA.close()
  const ingestB = openIngest({ root, sessionId: 'session-b', maxTokens: 10000, threshold: 0.99, now: clock.now })
  const jobB = await (async () => {
    await ingestB.push({ text: 'B 会话第一条：数列。', turn: 1 })
    return ingestB.flush('manual')
  })()
  ingestB.close()
  const ingestA2 = openIngest({ root, sessionId: 'session-a', maxTokens: 10000, threshold: 0.99, now: clock.now })
  const jobA2 = await (async () => {
    await ingestA2.push({ text: 'A 会话第二条：方程。', turn: 2 })
    return ingestA2.flush('manual')
  })()
  ingestA2.close()

  const context = setup({ root, clock, sessionId: 'main' })
  try {
    const { ingest, graph, consolidator } = context
    assert.equal(ingest.jobs().length, 3)
    const originalComplete = ingest.complete
    let failKey = jobA.key
    ingest.complete = (key) => {
      if (key === failKey) throw new Error('poison transient')
      return originalComplete(key)
    }
    // 公平顺序：A、B、A2。limit=1 先碰到毒丸 A
    const batch1 = await consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch1.previousPending, 3)
    assert.equal(batch1.results[0].jobKey, jobA.key)
    assert.equal(batch1.results[0].status, 'retry')
    assert.equal(batch1.retried, 1)
    assert.equal(batch1.pendingAfter, 3)
    // 同一时刻 A 在冷却：其他会话 B 与同会话 A2 照常完成
    const batch2 = await consolidator.consolidatePending({ limit: 2 })
    assert.equal(batch2.previousPending, 3)
    assert.deepEqual(batch2.results.map((item) => [item.jobKey, item.ok]), [[jobB.key, true], [jobA2.key, true]])
    assert.equal(batch2.completed, 2)
    assert.equal(batch2.failed, 0)
    assert.equal(batch2.pendingAfter, 1)
    // 冷却到点后 A 重试成功
    failKey = null
    clock.advance(60000)
    const batch3 = await consolidator.consolidatePending({ limit: 5 })
    assert.equal(batch3.previousPending, 1)
    assert.equal(batch3.processed, 1)
    assert.equal(batch3.completed, 1)
    assert.equal(batch3.failed, 0)
    assert.equal(batch3.pendingAfter, 0)
    assert.equal(batch3.results[0].jobKey, jobA.key)
    assert.equal(graph.stats().themes, 3)
    assert.equal(graph.verify().ok, true)
    assert.deepEqual(ingest.snapshot().queueCounts, { complete: 3, pending: 0, retry: 0, quarantined: 0 })
  } finally {
    context.cleanup()
  }

  // 永久毒丸：同批继续处理其他会话，后续批也不再碰它
  const root2 = tempRoot('poison-permanent')
  const clock2 = createClock()
  const sessions = [
    { sessionId: 'session-p', text: '毒丸会话原文。' },
    { sessionId: 'session-q', text: '健康会话原文：导数。' },
  ]
  const jobs = []
  for (const item of sessions) {
    const writer = openIngest({ root: root2, sessionId: item.sessionId, maxTokens: 10000, threshold: 0.99, now: clock2.now })
    await writer.push({ text: item.text, turn: 1 })
    jobs.push(writer.flush('manual'))
    writer.close()
  }
  const context2 = setup({ root: root2, clock: clock2, sessionId: 'main' })
  try {
    const { ingest, graph, consolidator } = context2
    const originalGet = ingest.pageStore.get
    ingest.pageStore.get = (id) => (id === jobs[0].pageId ? null : originalGet.call(ingest.pageStore, id))
    const batch = await consolidator.consolidatePending({ limit: 2 })
    assert.equal(batch.processed, 2)
    assert.deepEqual(batch.results.map((item) => [item.jobKey, item.ok, item.status]), [
      [jobs[0].key, false, 'quarantined'],
      [jobs[1].key, true, undefined],
    ])
    assert.equal(batch.completed, 1)
    assert.equal(batch.failed, 1)
    assert.equal(batch.retried, 0)
    assert.equal(batch.quarantined, 1)
    assert.equal(batch.pendingAfter, 0)
    assert.equal(ingest.pending().length, 0)
    assert.equal(ingest.quarantined().length, 1)
    assert.equal(ingest.quarantined()[0].key, jobs[0].key)
    assert.equal(graph.stats().themes, 1)
    assert.equal(graph.verify().ok, true)
    clock2.advance(3600000)
    const later = await consolidator.consolidatePending({ limit: 5 })
    assert.equal(later.processed, 0)
    assert.equal(graph.stats().themes, 1)
    assert.equal(ingest.quarantined().length, 1)
  } finally {
    context2.cleanup()
  }
})

test('④ 成功路径：规则、LLM 抛错/坏 JSON/schema 非法降级仍完成，坏输出落原隔离文件', async () => {
  // 无 LLM：规则
  const rule = setup()
  try {
    const job = await rule.seed(['函数和方程是重点。', '图像是抛物线。'])
    const batch = await rule.consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch.processed, 1)
    assert.equal(batch.completed, 1)
    assert.equal(batch.failed, 0)
    assert.equal(batch.retried, 0)
    assert.equal(batch.quarantined, 0)
    assert.equal(batch.pendingAfter, 0)
    const result = batch.results[0]
    assert.equal(result.ok, true)
    assert.equal(result.completed, true)
    assert.equal(result.source, 'rule')
    assert.equal(result.degraded, false)
    const jobs = rule.ingest.jobs()
    assert.equal(jobs[0].key, job.key)
    assert.equal(jobs[0].status, 'complete')
    assert.equal(jobs[0].attempts, 0)
    assert.equal(jobs[0].lastError, null)
    assert.equal(jobs[0].deadLetter, null)
    assert.deepEqual(rule.ingest.snapshot().queueCounts, { complete: 1, pending: 0, retry: 0, quarantined: 0 })
  } finally {
    rule.cleanup()
  }

  // LLM 抛错：降级规则，不进 quarantine，作业成功 complete
  const throwing = setup({ llm: async () => { throw new Error('model offline') } })
  try {
    await throwing.seed(['模型离线也要完成。'])
    const batch = await throwing.consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch.processed, 1)
    assert.equal(batch.completed, 1)
    assert.equal(batch.failed, 0)
    assert.equal(batch.quarantined, 0)
    assert.equal(batch.pendingAfter, 0)
    const result = batch.results[0]
    assert.equal(result.ok, true)
    assert.equal(result.completed, true)
    assert.equal(result.source, 'fallback')
    assert.equal(result.degraded, true)
    assert.equal(result.quarantine, null)
    assert.equal(result.error.code, 'LLM_ERROR')
    assert.equal(result.error.message, 'model offline')
    assert.equal(throwing.consolidator.listQuarantine().length, 0)
    assert.equal(throwing.ingest.jobs()[0].status, 'complete')
    assert.equal(throwing.ingest.jobs()[0].attempts, 0)
    assert.deepEqual(throwing.ingest.snapshot().queueCounts, { complete: 1, pending: 0, retry: 0, quarantined: 0 })
  } finally {
    throwing.cleanup()
  }

  // 坏 JSON：降级规则 + 原 quarantine 文件，作业仍成功、不计入批 quarantined
  const badJson = setup({ llm: async () => '这不是 JSON' })
  try {
    await badJson.seed(['坏输出回退。'])
    const batch = await badJson.consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch.completed, 1)
    assert.equal(batch.failed, 0)
    assert.equal(batch.quarantined, 0)
    assert.equal(batch.retried, 0)
    assert.equal(batch.pendingAfter, 0)
    const result = batch.results[0]
    assert.equal(result.source, 'fallback')
    assert.equal(result.degraded, true)
    assert.ok(result.quarantine && result.quarantine.created)
    const files = badJson.consolidator.listQuarantine()
    assert.equal(files.length, 1)
    assert.equal(files[0].code, 'CONSOLIDATION_BAD_JSON')
    assert.ok(fs.existsSync(files[0].file))
    assert.equal(badJson.ingest.jobs()[0].status, 'complete')
    assert.equal(badJson.ingest.jobs()[0].deadLetter, null)
    assert.equal(badJson.ingest.quarantined().length, 0)
    assert.deepEqual(badJson.ingest.snapshot().queueCounts, { complete: 1, pending: 0, retry: 0, quarantined: 0 })
  } finally {
    badJson.cleanup()
  }

  // schema 非法：降级规则 + quarantine 文件记录 SCHEMA_INVALID，作业仍完成
  const badSchema = setup({
    llm: async () => JSON.stringify({ theme: { title: '主题' }, atomics: [{ statement: '缺 summary' }] }),
  })
  try {
    await badSchema.seed(['schema 非法回退。'])
    const batch = await badSchema.consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch.completed, 1)
    assert.equal(batch.failed, 0)
    assert.equal(batch.quarantined, 0)
    const result = batch.results[0]
    assert.equal(result.source, 'fallback')
    assert.equal(result.degraded, true)
    const files = badSchema.consolidator.listQuarantine()
    assert.equal(files.length, 1)
    assert.equal(files[0].code, 'CONSOLIDATION_SCHEMA_INVALID')
    assert.equal(badSchema.ingest.jobs()[0].status, 'complete')
    assert.equal(badSchema.ingest.quarantined().length, 0)
  } finally {
    badSchema.cleanup()
  }

  // 合法 LLM 输出：source llm，degraded false
  const llmOk = setup({
    llm: async () => JSON.stringify({
      theme: { title: '函数', summary: '函数与方程', entities: ['函数', '方程'] },
      atomics: [
        { statement: '函数是一一对应', kind: 'fact', confidence: 0.9 },
        { statement: '方程有根', kind: 'fact', confidence: 0.8 },
      ],
      relations: [{ from: 0, to: 1, role: 'supports', confidence: 0.85 }],
    }),
  })
  try {
    await llmOk.seed(['函数是一一对应。', '方程有根。'])
    const batch = await llmOk.consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch.completed, 1)
    assert.equal(batch.results[0].source, 'llm')
    assert.equal(batch.results[0].degraded, false)
    assert.equal(llmOk.ingest.quarantined().length, 0)
  } finally {
    llmOk.cleanup()
  }

  // graph.verify 失败走失败隔离（不是降级完成）
  const graphBad = setup()
  try {
    await graphBad.seed(['图校验失败路径。'])
    graphBad.graph.verify = () => ({ ok: false })
    const batch = await graphBad.consolidator.consolidatePending({ limit: 1 })
    assert.equal(batch.completed, 0)
    assert.equal(batch.failed, 1)
    assert.equal(batch.quarantined, 1)
    assert.equal(batch.results[0].source, undefined)
    assert.equal(batch.results[0].error.code, 'CONSOLIDATION_GRAPH_INVALID')
    assert.equal(batch.results[0].status, 'quarantined')
  } finally {
    graphBad.cleanup()
  }
})

test('⑤ 幂等：失败后重试不重复写图；重复 consolidate/complete/旧 job 行不重复不减计数', async () => {
  const context = setup()
  const { root, ingest, graph, consolidator, clock } = context
  try {
    const job = await context.seed(['甲条。', '乙条。', '丙条。'])
    const originalComplete = ingest.complete
    let failOnce = true
    ingest.complete = (key) => {
      if (failOnce) throw new Error('complete failed once')
      return originalComplete(key)
    }
    const failed = await consolidator.consolidatePending({ limit: 1 })
    assert.equal(failed.failed, 1)
    assert.equal(failed.retried, 1)
    const statsAfterFailure = graph.stats()
    assert.equal(statsAfterFailure.themes, 1)
    assert.equal(statsAfterFailure.atomics, 3)

    // 冷却后重试成功：图写入幂等，增量 0
    failOnce = false
    clock.advance(60000)
    const succeeded = await consolidator.consolidatePending({ limit: 1 })
    assert.equal(succeeded.processed, 1)
    assert.equal(succeeded.completed, 1)
    assert.equal(succeeded.failed, 0)
    assert.equal(succeeded.retried, 0)
    assert.equal(succeeded.quarantined, 0)
    assert.equal(succeeded.pendingAfter, 0)
    const statsAfterRetry = graph.stats()
    assert.deepEqual(statsAfterRetry, statsAfterFailure)
    assert.equal(graph.verify().ok, true)
    const themeId = succeeded.results[0].themeId
    assert.equal(graph.nodeHistory(themeId).length, 1)
    assert.equal(ingest.jobs()[0].status, 'complete')
    assert.equal(ingest.jobs()[0].attempts, 1)
    assert.equal(ingest.jobs()[0].nextRetryAt, null)
    assert.deepEqual(ingest.snapshot().queueCounts, { complete: 1, pending: 0, retry: 0, quarantined: 0 })

    // 已完成后不再进入批处理
    const again = await consolidator.consolidatePending({ limit: 5 })
    assert.equal(again.processed, 0)
    assert.equal(again.completed, 0)
    assert.equal(again.failed, 0)
    assert.equal(again.previousPending, 0)

    // 重复 complete 幂等且不再追加行
    const linesBefore = queueLines(root).length
    assert.equal(ingest.complete(job.key), true)
    assert.equal(ingest.complete(job.key), true)
    assert.equal(queueLines(root).length, linesBefore)

    // 直接重复 consolidateJob：节点/边增量 0
    const direct = await consolidator.consolidateJob(job)
    assert.equal(direct.completed, true)
    assert.equal(direct.themeId, themeId)
    assert.deepEqual(graph.stats(), statsAfterRetry)
    assert.equal(graph.nodeHistory(themeId).length, 1)

    // 重复 enqueue（旧格式 job 行）与重复 complete 行回放：不重置状态、不增加 job
    const queueFile = path.join(root, 'ingest', 'queue.jsonl')
    const rawLines = fs.readFileSync(queueFile, 'utf8').trim().split('\n')
    const firstJobRecord = JSON.parse(rawLines[0])
    fs.appendFileSync(queueFile, oldJobLine(firstJobRecord) + '\n' + JSON.stringify({ type: 'complete', key: job.key, ts: clock.now() }) + '\n')
    const reopened = openIngest({ root, maxTokens: 10000, threshold: 0.99, now: clock.now })
    assert.equal(reopened.jobs().length, 1)
    assert.equal(reopened.jobs()[0].status, 'complete')
    assert.equal(reopened.jobs()[0].attempts, 1)
    assert.equal(reopened.jobs()[0].nextRetryAt, null)
    assert.deepEqual(reopened.snapshot().queueCounts, { complete: 1, pending: 0, retry: 0, quarantined: 0 })
    assert.equal(reopened.pending().length, 0)
  } finally {
    context.cleanup()
  }
})

test('⑥ 旧 queue job/complete 行兼容：字段补默认、不被改写、仍可正常巩固', async () => {
  const root = tempRoot('legacy-queue')
  const clock = createClock()
  const writer = openIngest({ root, sessionId: 'legacy', maxTokens: 10000, threshold: 0.99, now: clock.now })
  await writer.push({ text: '旧第一条：函数。', turn: 1 })
  const job1 = writer.flush('manual')
  await writer.push({ text: '旧第二条：方程。', turn: 2 })
  const job2 = writer.flush('manual')
  writer.close()

  // 把队列改写成 0.59.1 旧格式：只有 job 行与 complete 行，无新字段
  const queueFile = path.join(root, 'ingest', 'queue.jsonl')
  const legacyText = [
    oldJobLine(job1),
    JSON.stringify({ type: 'complete', key: job1.key, ts: clock.now() }),
    oldJobLine(job2),
  ].join('\n') + '\n'
  fs.writeFileSync(queueFile, legacyText, 'utf8')

  const ingest = openIngest({ root, sessionId: 'legacy', maxTokens: 10000, threshold: 0.99, now: clock.now })
  const graph = openGraphStore({
    root,
    now: clock.now,
    resolveRef: (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true),
  })
  try {
    const jobs = ingest.jobs()
    assert.equal(jobs.length, 2)
    const first = jobs.find((item) => item.key === job1.key)
    const second = jobs.find((item) => item.key === job2.key)
    assert.equal(first.status, 'complete')
    assert.equal(first.attempts, 0)
    assert.equal(first.lastError, null)
    assert.equal(first.nextRetryAt, null)
    assert.equal(first.quarantinedAt, null)
    assert.equal(first.deadLetter, null)
    assert.equal(second.status, 'pending')
    assert.equal(second.attempts, 0)
    assert.equal(second.lastError, null)
    assert.equal(second.nextRetryAt, null)
    assert.equal(second.quarantinedAt, null)
    assert.equal(second.deadLetter, null)

    assert.deepEqual(ingest.pending().map((item) => item.key), [job2.key])
    assert.deepEqual(ingest.eligible().map((item) => item.key), [job2.key])
    assert.equal(ingest.quarantined().length, 0)
    const snapshot = ingest.snapshot()
    assert.deepEqual(snapshot.queueCounts, { complete: 1, pending: 1, retry: 0, quarantined: 0 })
    for (const field of ['version', 'sessionId', 'phase', 'maxTokens', 'threshold', 'tokens', 'entries', 'jobs', 'lastConsolidatedKey', 'lastSourceSeq', 'lastSourceSeqBySession']) {
      assert.ok(Object.prototype.hasOwnProperty.call(snapshot, field), 'snapshot keeps ' + field)
    }

    // 旧行字节保持不变，新事件只追加
    const t0 = clock.now()
    const updated = ingest.recordFailure(job2.key)
    assert.equal(updated.status, 'retry')
    assert.equal(updated.attempts, 1)
    assert.equal(updated.nextRetryAt, t0 + 60000)
    const rawAfter = fs.readFileSync(queueFile, 'utf8')
    assert.ok(rawAfter.startsWith(legacyText), 'legacy lines must stay untouched')
    assert.equal(rawAfter.slice(legacyText.length), JSON.stringify({
      type: 'retry', key: job2.key, ts: t0, error: { code: 'CONSOLIDATION_FAILED' }, attempts: 1, nextRetryAt: t0 + 60000,
    }) + '\n')

    // 旧格式 job 仍可由 consolidator 正常巩固完成
    const consolidator = openConsolidator({ root, ingest, graph, now: clock.now })
    assert.equal((await consolidator.consolidatePending({ limit: 5 })).processed, 0)
    clock.advance(60000)
    const batch = await consolidator.consolidatePending({ limit: 5 })
    assert.equal(batch.previousPending, 1)
    assert.equal(batch.processed, 1)
    assert.equal(batch.completed, 1)
    assert.equal(batch.failed, 0)
    assert.equal(batch.pendingAfter, 0)
    assert.equal(batch.results[0].source, 'rule')
    assert.equal(graph.stats().themes, 1)
    assert.deepEqual(ingest.snapshot().queueCounts, { complete: 2, pending: 0, retry: 0, quarantined: 0 })
    const done = ingest.jobs().find((item) => item.key === job2.key)
    assert.equal(done.status, 'complete')
    assert.equal(done.attempts, 1)
    assert.deepEqual(done.lastError, { code: 'CONSOLIDATION_FAILED', at: t0 })
    assert.equal(done.nextRetryAt, null)
    assert.equal(done.deadLetter, null)
  } finally {
    graph.close()
    ingest.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
