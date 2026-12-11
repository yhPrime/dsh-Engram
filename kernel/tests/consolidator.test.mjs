import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { openIngest } from '../consolidate/ingest.js'
import { openConsolidator } from '../consolidate/consolidator.js'
import { openGraphStore } from '../graph/graph-store.js'

function setup(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-consolidator-'))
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

test('一次巩固产出双粒度节点、层级/时间/来源指针并完成 job', async () => {
  const context = setup()
  try {
    const job = await seed(context.ingest, [
      '函数和方程是初中数学重点。',
      '函数图像是一条抛物线。',
      '方程有两个根。',
      '判别式决定根的情况。',
      '图像和方程要互相验证。',
    ])
    const result = await context.consolidator.consolidateJob(job)
    assert.equal(result.ok, true)
    assert.equal(result.source, 'rule')
    assert.equal(result.degraded, false)
    assert.equal(result.atomics, 5)
    assert.equal(result.completed, true)
    const stats = context.graph.stats()
    assert.equal(stats.themes, 1)
    assert.equal(stats.atomics, 5)
    assert.equal(stats.edges, 15)
    assert.equal(context.graph.verify().ok, true)
    assert.equal(context.ingest.pending().length, 0)
    assert.equal(context.ingest.snapshot().phase, 'semantic')
    const theme = context.graph.getNode(result.themeId)
    assert.equal(theme.granularity, 'theme')
    assert.ok(theme.title.length > 0)
    assert.ok(theme.cSum.length > 0)
  } finally {
    cleanup(context)
  }
})

test('同一 job 二次巩固节点/边增量必须为 0', async () => {
  const context = setup()
  try {
    const job = await seed(context.ingest, ['甲。', '乙。', '丙。'])
    const first = await context.consolidator.consolidateJob(job)
    const before = context.graph.stats()
    const second = await context.consolidator.consolidateJob(job)
    const after = context.graph.stats()
    assert.deepEqual(after, before)
    assert.equal(second.completed, true)
    assert.equal(second.themeId, first.themeId)
    assert.equal(context.graph.nodeHistory(first.themeId).length, 1)
    assert.equal(context.graph.verify().ok, true)
  } finally {
    cleanup(context)
  }
})

test('坏 JSON 进 quarantine，规则回退且主流程完成', async () => {
  const context = setup({ llm: async () => '这不是 JSON' })
  try {
    const job = await seed(context.ingest, ['函数和方程。'])
    const result = await context.consolidator.consolidateJob(job)
    assert.equal(result.source, 'fallback')
    assert.equal(result.degraded, true)
    assert.ok(result.quarantine && result.quarantine.created)
    const quarantined = context.consolidator.listQuarantine()
    assert.equal(quarantined.length, 1)
    assert.equal(quarantined[0].code, 'CONSOLIDATION_BAD_JSON')
    assert.ok(fs.existsSync(quarantined[0].file))
    assert.equal(result.completed, true)
    assert.equal(context.graph.stats().themes, 1)
    assert.equal(context.ingest.pending().length, 0)
  } finally {
    cleanup(context)
  }
})

test('schema 不合格同样进 quarantine，并记录 schema code', async () => {
  const context = setup({
    llm: async () => JSON.stringify({ theme: { title: '主题' }, atomics: [{ statement: '缺 summary' }] }),
  })
  try {
    const job = await seed(context.ingest, ['甲。'])
    const result = await context.consolidator.consolidateJob(job)
    assert.equal(result.source, 'fallback')
    assert.equal(result.degraded, true)
    const quarantined = context.consolidator.listQuarantine()
    assert.equal(quarantined.length, 1)
    assert.equal(quarantined[0].code, 'CONSOLIDATION_SCHEMA_INVALID')
  } finally {
    cleanup(context)
  }
})

test('模型调用失败不进 quarantine，直接降级规则', async () => {
  const context = setup({
    llm: async () => {
      throw new Error('model offline')
    },
  })
  try {
    const job = await seed(context.ingest, ['甲。'])
    const result = await context.consolidator.consolidateJob(job)
    assert.equal(result.source, 'fallback')
    assert.equal(result.degraded, true)
    assert.equal(result.quarantine, null)
    assert.equal(context.consolidator.listQuarantine().length, 0)
    assert.equal(result.completed, true)
  } finally {
    cleanup(context)
  }
})

test('合法模型输出采纳 relations 与置信度', async () => {
  const payload = {
    theme: { title: '函数', summary: '函数与方程的关系', entities: ['函数', '方程'] },
    atomics: [
      { statement: '函数是一一对应', kind: 'fact', confidence: 0.9 },
      { statement: '方程有根', kind: 'fact', confidence: 0.8 },
    ],
    relations: [{ from: 0, to: 1, role: 'supports', confidence: 0.85 }],
  }
  const context = setup({ llm: async () => JSON.stringify(payload) })
  try {
    const job = await seed(context.ingest, ['函数是一一对应。', '方程有根。'])
    const result = await context.consolidator.consolidateJob(job)
    assert.equal(result.source, 'llm')
    assert.equal(result.degraded, false)
    const atomics = context.graph.listNodes({ granularity: 'atomic' }).items
    assert.equal(atomics.length, 2)
    const supports = context.graph.outgoing(atomics[0].nodeId).find((edge) => edge.role === 'supports')
    assert.ok(supports)
    assert.equal(supports.confidence, 0.85)
  } finally {
    cleanup(context)
  }
})
