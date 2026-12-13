import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_MAX_TOKENS, estimateTokens, ingestUtterances, openIngest } from '../consolidate/ingest.js'

function tempRoot(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-' + name + '-'))
}

test('2048 token 计量与容量触发', async () => {
  assert.equal(estimateTokens(''), 0)
  assert.equal(estimateTokens('a'.repeat(8192)), 2048)
  assert.equal(estimateTokens('你好'), 2)

  const root = tempRoot('capacity')
  const ingest = openIngest({ root, maxTokens: 64, threshold: 0.99 })
  const pushed = []
  let sealed = null
  for (let index = 0; index < 20; index += 1) {
    const text = '第' + index + '条数学题：函数和方程的解法与图像。'
    pushed.push(text)
    const result = await ingest.push({ text, turn: index })
    if (result.sealed) {
      sealed = result
      break
    }
  }
  assert.ok(sealed, 'buffer should seal at capacity')
  assert.equal(sealed.reason, 'capacity')
  assert.equal(ingest.snapshot().tokens, 0)
  assert.equal(ingest.snapshot().entries.length, 0)
  const page = ingest.pageStore.get(sealed.job.pageId)
  for (const text of pushed) assert.ok(page.text.includes(text), 'page should contain ' + text)
  assert.equal(ingest.pending().length, 1)
  assert.equal(ingest.pending()[0].tokens, sealed.job.tokens)
})

test('边界命中触发，页内容零丢失且重复 flush 不重复建任务', async () => {
  const root = tempRoot('boundary')
  const ingest = openIngest({ root, maxTokens: 10000, threshold: DEFAULT_MAX_TOKENS ? 0.5 : 0.5 })
  const first = await ingest.push({ text: '我们在讨论数学题，函数和方程。', turn: 1 })
  assert.equal(first.sealed, false)
  const second = await ingest.push({ text: '换个话题，今晚吃什么？', turn: 2 })
  assert.equal(second.sealed, true)
  assert.equal(second.reason, 'boundary')
  const page = ingest.pageStore.get(second.job.pageId)
  assert.equal(page.text, '我们在讨论数学题，函数和方程。\n换个话题，今晚吃什么？')
  assert.equal(ingest.flush('manual'), null)
  assert.equal(ingest.pending().length, 1)
})

test('重启后恢复队列与缓冲，complete 后进入 semantic', async () => {
  const root = tempRoot('restart')
  const first = openIngest({ root, maxTokens: 10000, threshold: 2 })
  await first.push({ text: '第一条：数学题的函数。', turn: 1 })
  const sealed = await first.push({ text: '第二条：方程和图像。', turn: 3 })
  assert.equal(sealed.sealed, false)
  const flushed = first.flush('manual')
  assert.ok(flushed)
  const key = flushed.key
  first.close()

  const second = openIngest({ root, maxTokens: 10000, threshold: 2 })
  assert.equal(second.pending().length, 1)
  assert.equal(second.pending()[0].key, key)
  assert.equal(second.complete(key), true)
  assert.equal(second.pending().length, 0)
  assert.equal(second.snapshot().phase, 'semantic')
  assert.equal(second.snapshot().lastConsolidatedKey, key)
  assert.equal(second.complete(key), true)
  assert.equal(second.pending().length, 0)
})

test('半行崩溃恢复后继续摄入，不把坏行夹进新记录', async () => {
  const root = tempRoot('tail')
  const first = openIngest({ root, maxTokens: 10000, threshold: 2 })
  await first.push({ text: '第一条：函数。', turn: 1 })
  first.close()
  fs.appendFileSync(path.join(root, 'ingest', 'buffer.jsonl'), '{"seq":99,"text":"半行', 'utf8')
  const second = openIngest({ root, maxTokens: 10000, threshold: 2 })
  assert.equal(second.snapshot().entries.length, 1)
  await second.push({ text: '第二条：方程。', turn: 2 })
  assert.deepEqual(second.snapshot().entries.map((entry) => entry.text), ['第一条：函数。', '第二条：方程。'])
})

test('摄入路径在 LLM 抛错时仍用启发式完成', async () => {
  const root = tempRoot('degraded')
  const ingest = openIngest({ root, maxTokens: 10000, threshold: 0.5 })
  await ingest.push({ text: '我们在讨论数学题，函数和方程。', turn: 1 })
  const result = await ingest.push({
    text: '换个话题，今晚吃什么？',
    turn: 2,
    llmScore: async () => { throw new Error('model offline') },
  })
  assert.equal(result.boundary.source, 'heuristic')
  assert.equal(result.boundary.degraded, true)
  assert.equal(result.sealed, true)
  assert.equal(result.reason, 'boundary')
})

test('会话原话按 sourceSeq 幂等重放', async () => {
  const root = tempRoot('replay')
  const ingest = openIngest({ root, maxTokens: 10000, threshold: 2 })
  const utterances = [
    { seq: 10, time: 1797000000000, turn: 1, role: 'user', text: '第一条：函数。' },
    { seq: 11, time: 1797000001000, turn: 1, role: 'assistant', text: '函数图像是抛物线。' },
  ]
  const first = await ingestUtterances(ingest, utterances)
  assert.equal(first.length, 2)
  assert.equal(ingest.snapshot().entries.length, 2)
  assert.equal(ingest.snapshot().lastSourceSeq, 11)

  const replay = await ingestUtterances(ingest, utterances)
  assert.equal(replay.length, 2)
  assert.ok(replay.every((result) => result.skipped === true))
  assert.equal(ingest.snapshot().entries.length, 2)

  await ingestUtterances(ingest, [{ seq: 12, time: 1797000002000, turn: 2, role: 'user', text: '第二条：方程。' }])
  assert.equal(ingest.snapshot().entries.length, 3)
  assert.equal(ingest.snapshot().lastSourceSeq, 12)
})

test('多段连续摄入跨多次封页，原文按序完整保留', async () => {
  const root = tempRoot('noloss')
  const ingest = openIngest({ root, maxTokens: 24, threshold: 2 })
  const pushed = []
  for (let index = 0; index < 30; index += 1) {
    const text = '第' + index + '段：数学题的函数、方程与图像。'
    pushed.push(text)
    await ingest.push({ text, turn: index })
  }
  ingest.flush('manual')
  const jobs = ingest.jobs()
  assert.ok(jobs.length >= 2, 'should create multiple jobs')
  const texts = []
  for (const job of jobs) {
    const page = ingest.pageStore.get(job.pageId)
    texts.push(...page.text.split('\n'))
  }
  assert.deepEqual(texts, pushed)
  assert.equal(ingest.snapshot().entries.length, 0)
  assert.ok(ingest.pending().length === jobs.length)
})

test('摄入进度按会话隔离：各会话 seq 从 1 开始都能摄入，各自重放不重复', async () => {
  const root = tempRoot('session-isolation')
  const sessionA = openIngest({ root, sessionId: 'session-a', maxTokens: 10000, threshold: 2 })
  const aFirst = await ingestUtterances(sessionA, [
    { seq: 1, turn: 1, role: 'user', text: 'A 会话第一条：函数。' },
    { seq: 2, turn: 1, role: 'assistant', text: 'A 会话第二条：方程。' },
  ])
  assert.ok(aFirst.every((result) => !result.skipped))
  assert.equal(sessionA.snapshot().lastSourceSeq, 2)
  sessionA.flush('manual')
  sessionA.close()

  const sessionB = openIngest({ root, sessionId: 'session-b', maxTokens: 10000, threshold: 2 })
  const bFirst = await ingestUtterances(sessionB, [
    { seq: 1, turn: 1, role: 'user', text: 'B 会话第一条：导数。' },
    { seq: 2, turn: 1, role: 'assistant', text: 'B 会话第二条：积分。' },
  ])
  assert.ok(bFirst.every((result) => !result.skipped), '另一会话的 seq 1 不能被当成 replay')
  assert.deepEqual(sessionB.snapshot().entries.map((entry) => entry.text), ['B 会话第一条：导数。', 'B 会话第二条：积分。'])
  sessionB.close()

  const sessionA2 = openIngest({ root, sessionId: 'session-a', maxTokens: 10000, threshold: 2 })
  const replay = await ingestUtterances(sessionA2, [
    { seq: 1, turn: 1, role: 'user', text: 'A 会话第一条：函数。' },
    { seq: 2, turn: 1, role: 'assistant', text: 'A 会话第二条：方程。' },
  ])
  assert.ok(replay.every((result) => result.skipped === true), '同一会话重放仍要跳过')
  sessionA2.close()
})

test('旧版全局 lastSourceSeq 不再把新会话判成 replay', async () => {
  const root = tempRoot('legacy-global')
  fs.mkdirSync(path.join(root, 'ingest'), { recursive: true })
  fs.writeFileSync(path.join(root, 'ingest', 'state.json'), JSON.stringify({
    v: 1, phase: 'episodic', lastConsolidatedKey: null, lastSourceSeq: 30449,
  }))
  const ingest = openIngest({ root, sessionId: 'fresh-session', maxTokens: 10000, threshold: 2 })
  const result = await ingestUtterances(ingest, [
    { seq: 8, turn: 1, role: 'user', text: '新会话第一条：从头开始。' },
  ])
  assert.equal(result[0].skipped, undefined)
  assert.equal(ingest.snapshot().entries.length, 1)
  assert.equal(ingest.snapshot().lastSourceSeq, 8)
  assert.equal(ingest.snapshot().lastSourceSeqBySession['fresh-session'], 8)
})
