/**
 * 写侧质量闸门：GAM 巩固与 prime-memory 导入落图前复用 passive-quality，坏条不入图且留拒绝/隔离记录。
 * Run: node --test kernel/tests/passive-quality-write.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { openIngest } from '../consolidate/ingest.js'
import { openConsolidator } from '../consolidate/consolidator.js'
import { openGraphStore } from '../graph/graph-store.js'
import { openEventLog } from '../event/event-log.js'
import { scanPrimeMemories, importPrimeMemories, verifyPrimeImport } from '../migrate/prime-memory.js'

function tempRoot(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function setupConsolidator(llm) {
  const root = tempRoot('engram-consolidator-quality-')
  const ingest = openIngest({ root, maxTokens: 10000, threshold: 0.99 })
  const graph = openGraphStore({ root, resolveRef: (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true) })
  const consolidator = openConsolidator({ root, ingest, graph, llm })
  return { root, ingest, graph, consolidator }
}

function cleanupConsolidator(context) {
  context.graph.close()
  context.ingest.close()
  fs.rmSync(context.root, { recursive: true, force: true })
}

test('巩固：坏原子不入图，健康原子与关系保留；拒绝原因进结果与隔离记录，graph.verify 通过', async () => {
  const payload = {
    theme: { title: '函数与方程', summary: '函数与方程的关系', entities: ['函数', '方程'] },
    atomics: [
      { statement: '函数是一一对应', kind: 'fact', confidence: 0.9 },
      { statement: '部署前先读名称（名称未记录）', kind: 'event', confidence: 0.8 },
      { statement: '方程有根', kind: 'fact', confidence: 0.8 },
      { statement: '先核对版本 →', kind: 'event', confidence: 0.7 },
    ],
    relations: [
      { from: 0, to: 2, role: 'supports', confidence: 0.85 },
      { from: 0, to: 1, role: 'supports', confidence: 0.8 },
      { from: 1, to: 2, role: 'supports', confidence: 0.6 },
    ],
  }
  const context = setupConsolidator(async () => JSON.stringify(payload))
  try {
    await context.ingest.push({ text: '函数与方程。', turn: 1 })
    const job = await context.ingest.flush('manual')
    const result = await context.consolidator.consolidateJob(job)
    assert.equal(result.ok, true)
    assert.equal(result.source, 'llm')
    assert.equal(result.degraded, false)
    assert.equal(result.completed, true)
    assert.equal(result.atomics, 2)
    assert.equal(result.themeVersion, 1)
    assert.equal(result.baseEdges, 1)
    assert.equal(result.rejectedCount, 2)
    assert.deepEqual(result.rejected.map((row) => `${row.kind}:${row.reason}`).sort(), ['atomic:fragment', 'atomic:hole'])
    assert.equal(result.rejected.every((row) => row.id.startsWith('atomic_') && row.id !== result.themeId), true)
    assert.ok(result.qualityQuarantine && result.qualityQuarantine.created === true)
    const quarantined = context.consolidator.listQuarantine()
    assert.equal(quarantined.length, 1)
    assert.equal(quarantined[0].code, 'CONSOLIDATION_QUALITY_REJECTED')
    const saved = JSON.parse(fs.readFileSync(result.qualityQuarantine.file, 'utf8'))
    assert.equal(saved.code, 'CONSOLIDATION_QUALITY_REJECTED')
    assert.ok(saved.raw.includes('themeTitle'))
    // 只落健康原子及其指针：主题→页、健康原子→页/主题、健康原子间时间边、0→2 关系。
    const atomics = context.graph.listNodes({ granularity: 'atomic', limit: 100 }).items
    assert.deepEqual(atomics.map((node) => node.statement), ['函数是一一对应', '方程有根'])
    const rejectedIds = new Set(result.rejected.map((row) => row.id))
    for (const id of rejectedIds) {
      const nodes = context.graph.listNodes({ granularity: 'atomic', limit: 100 }).items
      assert.equal(nodes.some((node) => node.nodeId === id), false)
    }
    assert.equal(context.graph.stats().themes, 1)
    assert.equal(context.graph.stats().atomics, 2)
    assert.equal(context.graph.stats().edges, 7)
    assert.equal(context.graph.verify().ok, true)
    assert.equal(context.ingest.pending().length, 0)
  } finally {
    cleanupConsolidator(context)
  }
})

test('巩固：主题摘要含空洞则不建主题；健康原子仍落图且有来源，不产生悬挂指针', async () => {
  const payload = {
    theme: { title: '部署核验', summary: '先读名称（名称未记录）', entities: ['部署'] },
    atomics: [
      { statement: '函数是一一对应', kind: 'fact', confidence: 0.9 },
      { statement: '方程有根', kind: 'fact', confidence: 0.8 },
    ],
    relations: [{ from: 0, to: 1, role: 'supports', confidence: 0.85 }],
  }
  const context = setupConsolidator(async () => JSON.stringify(payload))
  try {
    await context.ingest.push({ text: '函数与方程。', turn: 1 })
    const job = await context.ingest.flush('manual')
    const result = await context.consolidator.consolidateJob(job)
    assert.equal(result.ok, true)
    assert.equal(result.completed, true)
    assert.equal(result.themeVersion, null)
    assert.equal(result.baseEdges, 0)
    assert.equal(result.atomics, 2)
    assert.equal(result.rejectedCount, 1)
    assert.deepEqual(result.rejected, [{ kind: 'theme', id: result.themeId, reason: 'hole' }])
    assert.ok(result.qualityQuarantine && result.qualityQuarantine.created === true)
    const stats = context.graph.stats()
    assert.equal(stats.themes, 0)
    assert.equal(stats.atomics, 2)
    assert.equal(stats.edges, 4)
    assert.equal(context.graph.listNodes({ granularity: 'theme', limit: 100 }).items.length, 0)
    for (const node of context.graph.listNodes({ granularity: 'atomic', limit: 100 }).items) {
      const edges = context.graph.outgoing(node.nodeId)
      assert.ok(edges.some((edge) => edge.role === 'source' && edge.to && edge.to.kind === 'page'))
      assert.equal(edges.some((edge) => edge.role === 'theme'), false)
    }
    assert.equal(context.graph.verify().ok, true)
    assert.equal(context.ingest.pending().length, 0)
  } finally {
    cleanupConsolidator(context)
  }
})

function memoryText(id, name, body, hash) {
  return [
    '---',
    'name: ' + name,
    'type: work_fact',
    'priority: 80',
    'createdAt: 2026-12-01T10:00:00.000Z',
    'updatedAt: 2026-12-02T10:00:00.000Z',
    'usageScenario: [部署, 排障]',
    'extKey: prime-memory:' + id,
    'id: ' + id,
    'hash: ' + hash,
    '---',
    '',
    body,
    '',
  ].join('\n')
}

function writeMixedSource(root) {
  const dir = path.join(root, 'memories', 'work_fact')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '健康.memory.md'), memoryText('mem_ok1', '健康甲', '正文甲：部署前先干跑，再写盘。', 'h1'), 'utf8')
  fs.writeFileSync(path.join(dir, '空洞.memory.md'), memoryText('mem_hole2', '空洞乙', '正文乙：部署前先读名称（名称未记录），再继续。', 'h2'), 'utf8')
  fs.writeFileSync(path.join(dir, '碎片.memory.md'), memoryText('mem_frag3', '碎片丙', '正文丙：先核对部署清单 →', 'h3'), 'utf8')
  return path.join(root, 'memories')
}

test('prime 导入：干跑与落盘都报质量拒绝；坏条不建 page/event/node；verify 只按健康条算覆盖', () => {
  const root = tempRoot('engram-prime-quality-')
  const dataDir = path.join(root, 'exp')
  try {
    const sourceDir = writeMixedSource(root)
    const scan = scanPrimeMemories({ sourceDir })
    assert.equal(scan.memories.length, 3)

    const dry = importPrimeMemories({ dataDir, sourceDir, scan })
    assert.equal(dry.applied, false)
    assert.equal(dry.memories, 3)
    assert.equal(dry.gamExists, false)
    assert.equal(dry.rejectedCount, 2)
    assert.deepEqual(dry.rejected.map((row) => `${row.kind}:${row.id}:${row.reason}`).sort(), ['prime-memory:mem_frag3:fragment', 'prime-memory:mem_hole2:hole'])
    assert.equal(fs.existsSync(dataDir), false)

    const first = importPrimeMemories({ dataDir, sourceDir, scan, apply: true })
    assert.equal(first.ok, true, JSON.stringify(first.warnings))
    assert.equal(first.memories, 3)
    assert.equal(first.rejectedCount, 2)
    assert.deepEqual(first.rejected.map((row) => row.id).sort(), ['mem_frag3', 'mem_hole2'])
    assert.deepEqual(first.rejected.map((row) => row.reason).sort(), ['fragment', 'hole'])
    assert.equal(first.eventsAppended, 1)
    assert.equal(first.pagesCreated, 1)
    assert.equal(first.atomicNodesCreated, 1)
    assert.equal(first.themeNodesCreated, 1)
    assert.equal(first.edgesCreated, 3)
    assert.equal(first.graph.atomics, 1)
    assert.equal(first.graph.themes, 1)

    const coverage = verifyPrimeImport({ dataDir, sourceDir })
    assert.equal(coverage.ok, true, JSON.stringify(coverage.missing))
    assert.equal(coverage.coverage, 1)
    assert.equal(coverage.memories, 1)
    assert.equal(coverage.events, 1)
    assert.equal(coverage.pages, 1)
    assert.equal(coverage.nodes, 1)
    assert.deepEqual(coverage.missing, { event: [], page: [], node: [], pointer: [] })
    assert.equal(coverage.rejectedCount, 2)
    assert.deepEqual(coverage.rejected.map((row) => row.id).sort(), ['mem_frag3', 'mem_hole2'])

    const second = importPrimeMemories({ dataDir, sourceDir, scan: scanPrimeMemories({ sourceDir }), apply: true })
    assert.equal(second.ok, true)
    assert.equal(second.alreadyImported, 1)
    assert.equal(second.rejectedCount, 2)
    assert.equal(second.eventsAppended, 0)
    assert.equal(second.pagesCreated, 0)
    assert.equal(second.atomicNodesCreated, 0)
    assert.equal(second.themeNodesCreated, 0)
    assert.equal(second.edgesCreated, 0)
    assert.equal(second.graph.atomics, 1)

    const gamRoot = path.join(dataDir, 'gam')
    const events = openEventLog({ root: gamRoot, lock: false })
    const graph = openGraphStore({ root: gamRoot, lock: false })
    try {
      const records = events.readAll().filter((event) => event.kind === 'record')
      assert.equal(records.length, 1)
      assert.equal(records[0].payload.primeMemoryId, 'mem_ok1')
      const nodes = graph.listNodes({ granularity: 'atomic', limit: 100 }).items
      assert.equal(nodes.length, 1)
      assert.equal(nodes[0].attributes.primeMemoryId, 'mem_ok1')
      assert.equal(nodes.some((node) => String(node.statement).includes('未记录') || String(node.statement).includes('→')), false)
      assert.equal(graph.verify().ok, true)
    } finally {
      graph.close()
      events.close()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
