import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { openIngest } from '../consolidate/ingest.js'
import { openConsolidator } from '../consolidate/consolidator.js'
import { openGraphStore } from '../graph/graph-store.js'
import { openEventLog } from '../event/event-log.js'

function setup(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-consolidator-edge-'))
  const ingest = openIngest({ root, maxTokens: options.maxTokens || 10000, threshold: 0.99, now: options.now })
  const graph = openGraphStore({
    root,
    now: options.now,
    resolveRef: (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true),
  })
  const consolidator = openConsolidator({ root, ingest, graph, llm: options.llm || null, now: options.now })
  return { root, ingest, graph, consolidator }
}

async function seed(ingest, texts, turnBase = 0) {
  for (let index = 0; index < texts.length; index += 1) {
    await ingest.push({ text: texts[index], turn: turnBase + index + 1 })
  }
  return ingest.flush('manual')
}

function cleanup(context) {
  context.graph.close()
  context.ingest.close()
  fs.rmSync(context.root, { recursive: true, force: true })
}

test('共享实体主题建 cross 边（TAN）', async () => {
  const context = setup()
  try {
    const firstJob = await seed(context.ingest, ['函数和方程是初中数学重点。', '函数图像是一条抛物线。'])
    const first = await context.consolidator.consolidateJob(firstJob)
    const secondJob = await seed(context.ingest, ['今天聊聊函数和方程。'])
    const second = await context.consolidator.consolidateJob(secondJob)
    assert.notEqual(first.themeId, second.themeId)
    const crosses = context.graph.outgoing(second.themeId).filter((edge) => edge.role === 'cross')
    assert.ok(crosses.length >= 1)
    assert.equal(crosses[0].to.id, first.themeId)
    assert.ok(crosses[0].confidence > 0 && crosses[0].confidence <= 1)
  } finally {
    cleanup(context)
  }
})

test('巩固期间事件循环可被读侧事件插入（异步让出）', async () => {
  const context = setup({ maxTokens: 20000 })
  const log = openEventLog({ root: path.join(context.root, 'eventlog') })
  try {
    const texts = []
    for (let index = 0; index < 120; index += 1) texts.push('第' + index + '条：函数和方程。')
    const job = await seed(context.ingest, texts)
    let appended = false
    const timer = setTimeout(() => {
      log.append({ kind: 'record', actor: 'user', turn: 1, payload: { text: 'consolidation read probe' } })
      appended = true
    }, 0)
    const result = await context.consolidator.consolidateJob(job)
    clearTimeout(timer)
    assert.equal(result.completed, true)
    assert.equal(appended, true)
    assert.equal(log.stats().lastSeq, 1)
  } finally {
    log.close()
    cleanup(context)
  }
})

test('consolidatePending 单 job 失败不影响后续 job', async () => {
  const context = setup()
  try {
    const firstJob = await seed(context.ingest, ['第一条。'])
    const secondJob = await seed(context.ingest, ['第二条。'])
    assert.notEqual(firstJob.key, secondJob.key)
    const originalComplete = context.ingest.complete
    let calls = 0
    context.ingest.complete = (key) => {
      calls += 1
      if (calls === 1) throw new Error('complete failed once')
      return originalComplete(key)
    }
    const batch = await context.consolidator.consolidatePending({ limit: 2 })
    assert.equal(batch.processed, 2)
    assert.equal(batch.failed, 1)
    assert.equal(batch.completed, 1)
    assert.equal(batch.results[0].ok, false)
    assert.equal(batch.results[1].ok, true)
    assert.equal(context.ingest.pending().length, 1)
  } finally {
    cleanup(context)
  }
})
