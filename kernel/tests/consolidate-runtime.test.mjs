import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createGamPipeline } from '../consolidate/runtime.js'
import { orderPendingJobs } from '../consolidate/consolidator.js'
import { openGraphStore } from '../graph/graph-store.js'

function tempRoot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gam-runtime-'))
  t.after(() => {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* Windows 句柄未关时留给系统清理 */ }
  })
  return dir
}

function utterances(from, count) {
  const rows = []
  for (let index = 0; index < count; index += 1) {
    const seq = from + index
    rows.push({
      seq,
      time: 1765000000000 + seq,
      turn: seq,
      role: index % 2 === 0 ? 'user' : 'assistant',
      kind: index % 2 === 0 ? 'user/message' : 'assistant/message',
      messageId: 'm' + seq,
      sourceKind: 'user',
      text: '第 ' + seq + ' 条原话：记忆系统要保留原文、身份与时间线，任何结论都能回到证据。',
    })
  }
  return rows
}

function graphStats(dataDir) {
  // 读侧用 lock:false，避免和 pipeline 持有的单写者锁抢 10s。
  const store = openGraphStore({ root: path.join(dataDir, 'gam'), lock: false })
  try {
    return store.stats()
  } finally {
    store.close()
  }
}

test('consolidation=off 时完全不建目录、不挂动作', async (t) => {
  const root = tempRoot(t)
  let calls = 0
  const pipeline = createGamPipeline({
    config: { consolidation: 'off' },
    dataDirOf: () => { calls += 1; return root },
    llm: null,
  })
  assert.equal(pipeline.disabled, true)
  assert.equal(await pipeline.onTurnStopping({ agent: { id: 's-off' }, turn: 1 }), null)
  assert.equal(await pipeline.ingestSession('s-off', { utterances: utterances(1, 2) }), null)
  assert.equal(calls, 0)
  assert.equal(fs.existsSync(path.join(root, 'gam')), false)
})

test('开启后摄入原话、巩固一个 job，重复注入不重复建图', async (t) => {
  const root = tempRoot(t)
  const lines = []
  const pipeline = createGamPipeline({
    config: { consolidation: 'on', consolidationMaxTokens: 20, consolidationThreshold: 0.5 },
    dataDirOf: () => root,
    llm: null,
    audit: (line) => lines.push(line),
  })
  t.after(() => pipeline.close())
  const first = await pipeline.ingestSession('s-on', { utterances: utterances(1, 4) })
  assert.equal(first.fresh, 4)
  assert.ok(first.consolidated && first.consolidated.processed >= 1)
  assert.ok(first.pending >= 1)
  const statsAfterFirst = graphStats(root)
  assert.ok(statsAfterFirst.themes >= 1, '应生成主题节点')
  assert.ok(statsAfterFirst.atomics >= 1, '应生成原子节点')
  assert.ok(statsAfterFirst.edges >= 1, '应生成指针边')

  const replay = await pipeline.ingestSession('s-on', { utterances: utterances(1, 4) })
  assert.equal(replay.fresh, 0)
  const statsAfterReplay = graphStats(root)
  assert.deepEqual(statsAfterReplay, statsAfterFirst, '同一批原话重放不得新增节点/边')

  const more = await pipeline.ingestSession('s-on', { utterances: utterances(1, 6) })
  assert.equal(more.fresh, 2)
  const statsAfterMore = graphStats(root)
  assert.ok(statsAfterMore.atomics >= statsAfterFirst.atomics + 1, '新增原话应产生新原子节点')
  assert.ok(lines.some((line) => line.startsWith('gam pipeline: session=s-on')))
})

test('turn-stopping 钩子只跑一次并在空闲后可等待', async (t) => {
  const root = tempRoot(t)
  const pipeline = createGamPipeline({
    config: { consolidation: 'on', consolidationMaxTokens: 20 },
    dataDirOf: () => root,
    llm: null,
    loadUtterances: async () => utterances(1, 2),
  })
  t.after(() => pipeline.close())
  // 夹具里 assistant 的 turn 是 2（utterances turn=seq）；payload turn 与真实宿主一致取 2。
  const pending = pipeline.onTurnStopping({ agent: { id: 's-hook' }, turn: 2 })
  const result = await pending
  assert.ok(result && result.fresh === 2)
  await pipeline.whenIdle()
  const stats = graphStats(root)
  assert.ok(stats.themes >= 1)
  assert.equal(await pipeline.onTurnStopping({ sessionId: '' }), null)
})

test('宿主 llm 服务在首个 job 后被释放时仍复用缓存', async (t) => {
  const root = tempRoot(t)
  let llmAvailable = true
  let routeAvailable = true
  let streams = 0
  const service = {
    async *stream() {
      streams += 1
      yield {
        type: 'text-delta',
        text: JSON.stringify({
          theme: { title: '缓存主题', summary: '宿主服务释放后仍应可调用', entities: ['记忆'] },
          atomics: [{ statement: '原话与身份必须保留', kind: 'fact', confidence: 0.9 }],
          relations: [],
        }),
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
      llmAvailable = false
      routeAvailable = false
    },
  }
  const ctx = {
    get(name) {
      if (name === 'llm') return llmAvailable ? service : null
      if (name === 'agentDefaultModel') {
        return routeAvailable ? { currentSelection: () => ({ provider: 'fake-provider', model: 'fake-model' }) } : null
      }
      return null
    },
  }
  const pipeline = createGamPipeline({
    // 这个用例只验证「宿主 llm 释放后仍复用缓存」，固定每回合 1 页，别让吞吐默认值改变调用次数。
    config: { consolidation: 'on', consolidationMaxTokens: 20, consolidationThreshold: 0.5, consolidationJobsPerTurn: 1 },
    dataDirOf: () => root,
    ctx,
  })
  t.after(() => pipeline.close())

  const first = await pipeline.ingestSession('s-cache', { utterances: utterances(1, 4) })
  assert.equal(first.consolidated.results[0].source, 'llm')
  assert.equal(llmAvailable, false, '首个 job 完成后宿主上下文应已释放')

  const second = await pipeline.ingestSession('s-cache', { utterances: utterances(1, 6) })
  assert.ok(second.consolidated && second.consolidated.processed >= 1)
  assert.equal(second.consolidated.results[0].source, 'llm')
  assert.equal(streams, 2)
})

test('两个会话各自的 seq 从 1 开始都进管线，互不压制', async (t) => {
  const root = tempRoot(t)
  const pipeline = createGamPipeline({
    config: { consolidation: 'on', consolidationMaxTokens: 1000, consolidationThreshold: 0.5 },
    dataDirOf: () => root,
    llm: null,
  })
  t.after(() => pipeline.close())
  const first = await pipeline.ingestSession('session-one', { utterances: utterances(1, 2) })
  assert.equal(first.fresh, 2)
  const second = await pipeline.ingestSession('session-two', { utterances: utterances(1, 2) })
  assert.equal(second.fresh, 2, '另一会话的 seq 1..2 不能被上一会话的进度挡掉')
  const replay = await pipeline.ingestSession('session-one', { utterances: utterances(1, 2) })
  assert.equal(replay.fresh, 0, '同一会话重放仍要跳过')
})

test('巩固吞吐可配：每回合最多巩固 consolidationJobsPerTurn 页（默认 2，夹在 1–4）', async (t) => {
  for (const [jobs, expected] of [[1, 1], [2, 2], [4, 4]]) {
    const root = tempRoot(t)
    const pipeline = createGamPipeline({
      config: { consolidation: 'on', consolidationMaxTokens: 20, consolidationThreshold: 0.5, consolidationJobsPerTurn: jobs },
      dataDirOf: () => root,
      llm: null,
    })
    const result = await pipeline.ingestSession('s-throughput', { utterances: utterances(1, 12) })
    assert.equal(result.consolidated.processed, expected, 'jobs=' + jobs)
    pipeline.close()
  }
  // 不传键时走默认 2：12 条原话按 20 token 封 12 页，一回合巩固 2 页。
  const root = tempRoot(t)
  const pipeline = createGamPipeline({
    config: { consolidation: 'on', consolidationMaxTokens: 20, consolidationThreshold: 0.5 },
    dataDirOf: () => root,
    llm: null,
  })
  const result = await pipeline.ingestSession('s-throughput-default', { utterances: utterances(1, 12) })
  assert.equal(result.consolidated.processed, 2, '默认每回合 2 页')
  pipeline.close()
})

test('巩固队列按会话轮转：积压的长会话不会把新会话挤到队尾', () => {
  const jobs = [
    { key: 'a1', sessionId: 'A' },
    { key: 'a2', sessionId: 'A' },
    { key: 'a3', sessionId: 'A' },
    { key: 'b1', sessionId: 'B' },
    { key: 'c1', sessionId: 'C' },
  ]
  assert.deepEqual(orderPendingJobs(jobs).map((job) => job.key), ['a1', 'b1', 'c1', 'a2', 'a3'])
  assert.deepEqual(jobs.map((job) => job.key), ['a1', 'a2', 'a3', 'b1', 'c1'], '排序不能改原队列')
})
