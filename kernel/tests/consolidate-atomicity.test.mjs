/**
 * P0-A 图原子性与单写者锁回归（2026-12-15）：
 *  - graph-store checkpoint/rollback：失败作业对 nodes.jsonl / pointers.jsonl 净零写入；
 *  - consolidator：既有图无效先 verify fail-fast；任何图写入或最终 verify 失败回滚并保留错误码；
 *  - 幂等冲突立即隔离且零新增；连续失败重试不增长图；
 *  - event-log acquireDirLock：本机活 pid 锁永不因年龄被回收（diag 报告的真实图链损坏根因）。
 * 所有测试只用临时目录，不触碰真实数据根。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { acquireDirLock, sha256Hex } from '../event/event-log.js'
import { openIngest } from '../consolidate/ingest.js'
import { openConsolidator } from '../consolidate/consolidator.js'
import { openGraphStore } from '../graph/graph-store.js'

const NUL = String.fromCharCode(0)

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

function graphFiles(root) {
  return {
    nodes: path.join(root, 'graph', 'nodes.jsonl'),
    pointers: path.join(root, 'graph', 'pointers.jsonl'),
  }
}

function readGraphBytes(root) {
  const files = graphFiles(root)
  return { nodes: fs.readFileSync(files.nodes), pointers: fs.readFileSync(files.pointers) }
}

function assertGraphBytesEqual(root, before, label) {
  const after = readGraphBytes(root)
  assert.ok(after.nodes.equals(before.nodes), (label || 'graph') + ': nodes.jsonl bytes changed')
  assert.ok(after.pointers.equals(before.pointers), (label || 'graph') + ': pointers.jsonl bytes changed')
}

function setup(options = {}) {
  const root = options.root || tempRoot('consolidate-atomicity')
  const clock = options.clock || createClock()
  const ingest = openIngest({
    root,
    sessionId: options.sessionId || 'default',
    maxTokens: 10000,
    threshold: 0.99,
    now: clock.now,
    ...(options.ingestOptions || {}),
  })
  const resolveRef = (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true)
  let graph = openGraphStore({ root, now: clock.now, resolveRef })
  const consolidator = openConsolidator({ root, ingest, graph, llm: options.llm || null, now: clock.now })
  async function seed(texts) {
    for (let index = 0; index < texts.length; index += 1) {
      await ingest.push({ text: texts[index], turn: index + 1 })
    }
    return ingest.flush('manual')
  }
  return {
    root,
    clock,
    ingest,
    get graph() { return graph },
    set graph(value) { graph = value },
    consolidator,
    seed,
    cleanup() {
      try { graph.close() } catch {}
      try { ingest.close() } catch {}
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
}

test('单测：graph-store checkpoint/rollback 字节级回滚，恢复 Map/seq/hash，重开后可继续写', () => {
  const root = tempRoot('atomic-unit')
  const clock = createClock()
  let store = openGraphStore({ root, now: clock.now })
  try {
    const theme = store.putNode({ granularity: 'theme', title: '基线主题', cSum: '基线摘要', idempotencyKey: 'base-theme' })
    const atom = store.putNode({ granularity: 'atomic', kind: 'fact', statement: '基线事实', idempotencyKey: 'base-atomic' })
    const baseEdge = store.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: atom.nodeId }, role: 'theme', confidence: 1 })
    assert.equal(baseEdge.created, true)
    assert.equal(store.verify().ok, true)
    const statsBefore = store.stats()
    const bytesBefore = readGraphBytes(root)
    const baseNodeLines = bytesBefore.nodes.toString('utf8').split('\n').filter(Boolean).length
    const basePointerLines = bytesBefore.pointers.toString('utf8').split('\n').filter(Boolean).length
    const baseNodeTail = JSON.parse(bytesBefore.nodes.toString('utf8').trim().split('\n').slice(-1)[0])

    const checkpoint = store.checkpoint()
    // 模拟失败作业：覆盖既有节点（v2）并追加新主题/新原子/新指针
    const bumped = store.putNode({ nodeId: atom.nodeId, granularity: 'atomic', kind: 'fact', statement: '被回滚的更新', idempotencyKey: 'base-atomic-v2' })
    assert.equal(bumped.version, 2)
    const failedTheme = store.putNode({ granularity: 'theme', title: '失败作业主题', cSum: '不应留下', idempotencyKey: 'fail-theme' })
    const failedAtom = store.putNode({ granularity: 'atomic', kind: 'fact', statement: '不应留下的原子', idempotencyKey: 'fail-atomic' })
    const failedEdge1 = store.linkPointer({ from: failedTheme.nodeId, to: { kind: 'node', id: failedAtom.nodeId }, role: 'theme' })
    const failedEdge2 = store.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: failedAtom.nodeId }, role: 'cross' })
    assert.ok(!readGraphBytes(root).nodes.equals(bytesBefore.nodes))
    assert.ok(!readGraphBytes(root).pointers.equals(bytesBefore.pointers))

    assert.equal(store.rollback(checkpoint), true)
    assertGraphBytesEqual(root, bytesBefore, 'rollback')
    assert.deepEqual(store.stats(), statsBefore)
    assert.equal(store.getNode(atom.nodeId).statement, '基线事实')
    assert.equal(store.getNode(atom.nodeId).version, 1)
    assert.equal(store.getNode(atom.nodeId).idempotencyKey, 'base-atomic')
    assert.equal(store.nodeHistory(atom.nodeId).length, 1)
    assert.equal(store.getNode(failedTheme.nodeId), null)
    assert.equal(store.getNode(failedAtom.nodeId), null)
    assert.equal(store.getEdge(failedEdge1.edgeId), null)
    assert.equal(store.getEdge(failedEdge2.edgeId), null)
    assert.equal(store.verify().ok, true)

    // 同一检查点重复回滚幂等
    assert.equal(store.rollback(checkpoint), true)
    assertGraphBytesEqual(root, bytesBefore, 'rollback twice')
    assert.deepEqual(store.stats(), statsBefore)

    // 回滚后继续写：seq/hash 从被截断后的链尾接续
    const after = store.putNode({ granularity: 'atomic', kind: 'fact', statement: '回滚后继续', idempotencyKey: 'after-rollback' })
    const edgeAfter = store.linkPointer({ from: after.nodeId, to: { kind: 'node', id: theme.nodeId }, role: 'mention' })
    assert.equal(store.verify().ok, true)
    const afterRecord = store.nodeHistory(after.nodeId)[0]
    assert.equal(afterRecord.seq, baseNodeLines + 1)
    assert.equal(afterRecord.prev, baseNodeTail.hash)
    const pointerText = fs.readFileSync(graphFiles(root).pointers, 'utf8').trim().split('\n')
    const pointerTail = JSON.parse(pointerText[pointerText.length - 1])
    assert.equal(pointerTail.seq, basePointerLines + 1)
    assert.equal(pointerTail.role, 'mention')
    assert.equal(store.stats().nodes, 3)
    assert.throws(() => store.rollback({}), (error) => error && error.code === 'GRAPH_CHECKPOINT_INVALID')

    // 关闭重开：verify 通过，seq/hash/内存状态持久一致，再写 seq 连续
    store.close()
    const reopened = openGraphStore({ root, now: clock.now })
    try {
      assert.equal(reopened.verify().ok, true)
      assert.equal(reopened.stats().nodes, 3)
      assert.equal(reopened.stats().nodeSeq, baseNodeLines + 1)
      assert.equal(reopened.stats().pointerSeq, basePointerLines + 1)
      assert.equal(reopened.getNode(after.nodeId).statement, '回滚后继续')
      const finalNode = reopened.putNode({ granularity: 'atomic', kind: 'fact', statement: '重开后再写', idempotencyKey: 'after-reopen' })
      assert.equal(reopened.verify().ok, true)
      assert.equal(reopened.nodeHistory(finalNode.nodeId)[0].seq, baseNodeLines + 2)
    } finally {
      reopened.close()
    }
  } finally {
    try { store.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('单测：全新图日志首次创建；空图 checkpoint 回滚截回 0 字节并可重开继续写', () => {
  const root = tempRoot('atomic-fresh')
  const files = graphFiles(root)
  const store = openGraphStore({ root })
  try {
    // openGraphStore 首次创建两份空日志
    assert.equal(fs.existsSync(files.nodes), true)
    assert.equal(fs.existsSync(files.pointers), true)
    assert.equal(fs.statSync(files.nodes).size, 0)
    assert.equal(fs.statSync(files.pointers).size, 0)
    const checkpoint = store.checkpoint()
    const theme = store.putNode({ granularity: 'theme', title: '首个主题', cSum: '首个摘要', idempotencyKey: 'first-theme' })
    const atom = store.putNode({ granularity: 'atomic', kind: 'fact', statement: '首个原子', idempotencyKey: 'first-atomic' })
    store.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: atom.nodeId }, role: 'theme' })
    assert.ok(fs.statSync(files.nodes).size > 0)
    assert.ok(fs.statSync(files.pointers).size > 0)

    assert.equal(store.rollback(checkpoint), true)
    assert.equal(fs.statSync(files.nodes).size, 0)
    assert.equal(fs.statSync(files.pointers).size, 0)
    assert.equal(fs.readFileSync(files.nodes, 'utf8'), '')
    assert.equal(fs.readFileSync(files.pointers, 'utf8'), '')
    assert.deepEqual(store.stats(), { root, dir: path.join(root, 'graph'), nodes: 0, themes: 0, atomics: 0, edges: 0, unresolved: 0, nodeSeq: 0, pointerSeq: 0 })
    assert.equal(store.verify().ok, true)

    const after = store.putNode({ granularity: 'atomic', kind: 'fact', statement: '空图回滚后首写', idempotencyKey: 'after-empty-rollback' })
    store.linkPointer({ from: after.nodeId, to: { kind: 'node', id: after.nodeId }, role: 'mention' })
    assert.equal(store.verify().ok, true)
    assert.equal(store.nodeHistory(after.nodeId)[0].seq, 1)
    assert.equal(store.nodeHistory(after.nodeId)[0].prev, '0'.repeat(64))
    assert.equal(store.stats().nodes, 1)
    store.close()
    const reopened = openGraphStore({ root })
    try {
      assert.equal(reopened.verify().ok, true)
      assert.equal(reopened.stats().nodes, 1)
      assert.equal(reopened.stats().edges, 1)
      assert.equal(reopened.getNode(after.nodeId).statement, '空图回滚后首写')
    } finally {
      reopened.close()
    }
  } finally {
    try { store.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('既有图链损坏：consolidatePending fail-fast 零写入并立即隔离，不重试不增长', async () => {
  const context = setup()
  const { root, ingest, clock } = context
  try {
    const job = await context.seed(['第一条：函数。', '第二条：方程。'])
    // 先有一份基线图，再模拟历史图链损坏（篡改既有节点行）。
    context.graph.putNode({ granularity: 'theme', title: '既有主题', cSum: '既有摘要', idempotencyKey: 'existing-theme' })
    assert.equal(context.graph.verify().ok, true)
    context.graph.close()
    const nodesFile = graphFiles(root).nodes
    const lines = fs.readFileSync(nodesFile, 'utf8').trimEnd().split('\n')
    const tampered = JSON.parse(lines[0])
    tampered.node.title = '被篡改的标题'
    lines[0] = JSON.stringify(tampered)
    fs.writeFileSync(nodesFile, lines.join('\n') + '\n', 'utf8')
    const graph = openGraphStore({
      root,
      now: clock.now,
      resolveRef: (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true),
    })
    context.graph = graph
    const consolidator = openConsolidator({ root, ingest, graph, now: clock.now })
    const reportBefore = graph.verify()
    assert.equal(reportBefore.ok, false)
    const bytesBefore = readGraphBytes(root)
    const statsBefore = graph.stats()

    const batch = await consolidator.consolidatePending({ limit: 10 })
    assert.equal(batch.processed, 1)
    assert.equal(batch.completed, 0)
    assert.equal(batch.failed, 1)
    assert.equal(batch.retried, 0)
    assert.equal(batch.quarantined, 1)
    assert.equal(batch.pendingAfter, 0)
    const result = batch.results[0]
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'CONSOLIDATION_GRAPH_INVALID')
    assert.equal(result.retryable, false)
    assert.equal(result.status, 'quarantined')
    assert.equal(result.attempts, 1)
    assert.equal(result.quarantined, true)
    assertGraphBytesEqual(root, bytesBefore, 'invalid existing graph')
    assert.deepEqual(graph.stats(), statsBefore)
    const reportAfter = graph.verify()
    assert.equal(reportAfter.errors.length, reportBefore.errors.length)
    const stored = ingest.jobs().find((item) => item.key === job.key)
    assert.equal(stored.status, 'quarantined')
    assert.equal(stored.attempts, 1)
    assert.equal(stored.deadLetter.code, 'CONSOLIDATION_GRAPH_INVALID')

    const again = await consolidator.consolidatePending({ limit: 10 })
    assert.equal(again.processed, 0)
    assertGraphBytesEqual(root, bytesBefore, 'quarantined job not retried')
  } finally {
    context.cleanup()
  }
})

test('最终 verify 失败：consolidateJob 回滚全部写入，队列重试一次即隔离且图零增长', async () => {
  const context = setup()
  const { root, ingest, clock } = context
  try {
    const job = await context.seed(['第一条：函数。', '第二条：方程。'])
    const bytesBefore = readGraphBytes(root)
    const statsBefore = context.graph.stats()
    const realVerify = context.graph.verify.bind(context.graph)
    let failOn = new Set([2])
    let calls = 0
    context.graph.verify = () => {
      calls += 1
      if (failOn.has(calls)) return { ok: false, nodes: 0, edges: 0, errors: [{ log: 'nodes', seq: 0, reason: 'injected final verify failure' }] }
      return realVerify()
    }

    // 直接调用：第 1 次是 preflight，第 2 次是最终校验失败 → 抛 GRAPH_INVALID 且回滚
    await assert.rejects(
      () => context.consolidator.consolidateJob(job),
      (error) => error && error.code === 'CONSOLIDATION_GRAPH_INVALID',
    )
    assert.equal(calls, 2)
    assertGraphBytesEqual(root, bytesBefore, 'final verify failure')
    assert.deepEqual(context.graph.stats(), statsBefore)
    const themeId = 'theme_' + sha256Hex(job.key).slice(0, 32)
    assert.equal(context.graph.getNode(themeId), null)
    const pendingJob = ingest.jobs().find((item) => item.key === job.key)
    assert.equal(pendingJob.status, 'pending')
    assert.equal(pendingJob.attempts, 0)

    // 队列路径：preflight 通过、最终校验失败 → 永久错误，attempts=1 直接隔离（无中间 retry）
    calls = 0
    failOn = new Set([2])
    const batch = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(calls, 2)
    assert.equal(batch.processed, 1)
    assert.equal(batch.completed, 0)
    assert.equal(batch.failed, 1)
    assert.equal(batch.retried, 0)
    assert.equal(batch.quarantined, 1)
    assert.equal(batch.pendingAfter, 0)
    const result = batch.results[0]
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'CONSOLIDATION_GRAPH_INVALID')
    assert.equal(result.retryable, false)
    assert.equal(result.status, 'quarantined')
    assert.equal(result.attempts, 1)
    assert.equal(result.nextRetryAt, null)
    assertGraphBytesEqual(root, bytesBefore, 'queue final verify failure')
    assert.deepEqual(context.graph.stats(), statsBefore)
    const stored = ingest.jobs().find((item) => item.key === job.key)
    assert.equal(stored.status, 'quarantined')
    assert.equal(stored.attempts, 1)
    assert.equal(stored.deadLetter.at, clock.now())
    assert.equal(stored.deadLetter.code, 'CONSOLIDATION_GRAPH_INVALID')
    assert.equal(stored.deadLetter.attempts, 1)
    assert.equal(stored.nextRetryAt, null)

    // 隔离后不再重试；图链本身始终有效（回滚没留下半截）
    const idle = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(idle.processed, 0)
    assertGraphBytesEqual(root, bytesBefore, 'after quarantine')
    context.graph.verify = realVerify
    assert.equal(context.graph.verify().ok, true)
  } finally {
    context.cleanup()
  }
})

test('写中途失败：回滚净零写入，不到点不处理，到点重试成功后无孤儿/重复', async () => {
  const context = setup()
  const { root, ingest, clock } = context
  try {
    const job = await context.seed(['第一条：函数。', '第二条：方程。'])
    const bytesBefore = readGraphBytes(root)
    const statsBefore = context.graph.stats()
    const realLink = context.graph.linkPointer.bind(context.graph)
    let failCausal = true
    context.graph.linkPointer = (input) => {
      if (failCausal && input && input.role === 'causal') {
        const error = new Error('injected link failure')
        error.code = 'INJECTED_LINK_FAILURE'
        throw error
      }
      return realLink(input)
    }

    const first = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(first.processed, 1)
    assert.equal(first.completed, 0)
    assert.equal(first.failed, 1)
    assert.equal(first.retried, 1)
    assert.equal(first.quarantined, 0)
    assert.equal(first.pendingAfter, 1)
    const r1 = first.results[0]
    assert.equal(r1.ok, false)
    assert.equal(r1.error.code, 'INJECTED_LINK_FAILURE')
    assert.equal(r1.error.message, 'injected link failure')
    assert.equal(r1.retryable, true)
    assert.equal(r1.status, 'retry')
    assert.equal(r1.attempts, 1)
    assert.equal(r1.quarantined, false)
    assertGraphBytesEqual(root, bytesBefore, 'mid-write failure')
    assert.deepEqual(context.graph.stats(), statsBefore)
    assert.equal(context.graph.verify().ok, true)

    // 冷却中不处理
    clock.advance(59999)
    const cooling = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(cooling.processed, 0)
    assert.equal(cooling.pendingAfter, 1)
    assertGraphBytesEqual(root, bytesBefore, 'cooling retry')

    // 到点重试，故障消失 → 成功
    clock.advance(1)
    failCausal = false
    const second = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(second.processed, 1)
    assert.equal(second.completed, 1)
    assert.equal(second.failed, 0)
    assert.equal(second.pendingAfter, 0)
    const ok = second.results[0]
    assert.equal(ok.ok, true)
    assert.equal(ok.source, 'rule')
    assert.equal(context.graph.verify().ok, true)
    const statsAfter = context.graph.stats()
    assert.equal(statsAfter.nodes, statsBefore.nodes + 1 + ok.atomics)
    const allNodes = context.graph.listNodes({ limit: 10000 }).items
    assert.equal(allNodes.length, statsBefore.nodes + 1 + ok.atomics)
    assert.equal(allNodes.filter((node) => node.nodeId === 'theme_' + sha256Hex(job.key).slice(0, 32)).length, 1)
    assert.equal(ingest.jobs().find((item) => item.key === job.key).status, 'complete')

    // 幂等重跑：不追加任何字节、不增加图统计、completed=false
    const bytesAfter = readGraphBytes(root)
    const rerun = await context.consolidator.consolidateJob(job)
    assert.equal(rerun.ok, true)
    // ingest.complete 对已 complete 的 job 幂等返回 true，但不追加任何图/队列写入。
    assert.equal(rerun.completed, true)
    assert.equal(rerun.themeVersion, 1)
    assert.deepEqual(context.graph.stats(), statsAfter)
    assertGraphBytesEqual(root, bytesAfter, 'idempotent rerun')
    const idle = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(idle.processed, 0)
  } finally {
    context.cleanup()
  }
})

test('幂等冲突：先写主题/前序原子后撞同 key 不同内容，回滚零新增并立即隔离', async () => {
  const llmOutput = JSON.stringify({
    theme: { title: 'LLM 主题', summary: 'LLM 摘要', entities: ['函数', '方程'] },
    atomics: [
      { statement: 'LLM 原子零', kind: 'fact', confidence: 0.9 },
      { statement: 'LLM 原子一', kind: 'fact', confidence: 0.8 },
    ],
    relations: [],
  })
  const context = setup({ llm: async () => llmOutput })
  const { root, ingest } = context
  try {
    const job = await context.seed(['第一条：函数。', '第二条：方程。'])
    const jobKey = job.key
    const conflictId = 'atomic_' + sha256Hex(jobKey + NUL + 1).slice(0, 32)
    const seeded = context.graph.putNode({
      nodeId: conflictId,
      idempotencyKey: 'atomic:' + jobKey + ':1',
      granularity: 'atomic',
      kind: 'fact',
      statement: '与本次巩固输出不同的旧内容',
      attributes: { seeded: true },
    })
    assert.equal(seeded.created, true)
    const bytesBefore = readGraphBytes(root)
    const statsBefore = context.graph.stats()
    assert.equal(context.graph.verify().ok, true)

    const batch = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(batch.processed, 1)
    assert.equal(batch.completed, 0)
    assert.equal(batch.failed, 1)
    assert.equal(batch.retried, 0)
    assert.equal(batch.quarantined, 1)
    assert.equal(batch.pendingAfter, 0)
    const result = batch.results[0]
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'NODE_IDEMPOTENCY_CONFLICT')
    assert.equal(result.retryable, false)
    assert.equal(result.status, 'quarantined')
    assert.equal(result.attempts, 1)
    assert.equal(result.nextRetryAt, null)
    assert.equal(result.quarantined, true)
    assertGraphBytesEqual(root, bytesBefore, 'idempotency conflict')
    assert.deepEqual(context.graph.stats(), statsBefore)
    const themeId = 'theme_' + sha256Hex(jobKey).slice(0, 32)
    const atomic0Id = 'atomic_' + sha256Hex(jobKey + NUL + 0).slice(0, 32)
    assert.equal(context.graph.getNode(themeId), null, 'theme written before conflict must be rolled back')
    assert.equal(context.graph.getNode(atomic0Id), null, 'earlier atomic written before conflict must be rolled back')
    const existing = context.graph.getNode(conflictId)
    assert.equal(existing.version, 1)
    assert.equal(existing.statement, '与本次巩固输出不同的旧内容')
    assert.equal(context.graph.nodeHistory(conflictId).length, 1)
    assert.equal(context.graph.verify().ok, true)
    const stored = ingest.jobs().find((item) => item.key === jobKey)
    assert.equal(stored.status, 'quarantined')
    assert.equal(stored.attempts, 1)
    assert.equal(stored.deadLetter.code, 'NODE_IDEMPOTENCY_CONFLICT')
    const again = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(again.processed, 0)
    assertGraphBytesEqual(root, bytesBefore, 'conflict quarantined not retried')
  } finally {
    context.cleanup()
  }
})

test('连续失败重试（持续故障）：每次回滚零增长，第 3 次终态隔离', async () => {
  const context = setup()
  const { root, ingest, clock } = context
  try {
    const job = await context.seed(['第一条：函数。', '第二条：方程。'])
    const t0 = clock.now()
    const bytesBefore = readGraphBytes(root)
    const statsBefore = context.graph.stats()
    const realLink = context.graph.linkPointer.bind(context.graph)
    context.graph.linkPointer = (input) => {
      if (input && input.role === 'causal') {
        const error = new Error('persistent link failure')
        error.code = 'PERSISTENT_LINK_FAILURE'
        throw error
      }
      return realLink(input)
    }

    const b1 = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(b1.retried, 1)
    assert.equal(b1.quarantined, 0)
    assert.equal(b1.results[0].status, 'retry')
    assert.equal(b1.results[0].attempts, 1)
    assert.equal(b1.results[0].nextRetryAt, t0 + 60000)
    assertGraphBytesEqual(root, bytesBefore, 'retry 1')
    assert.deepEqual(context.graph.stats(), statsBefore)

    clock.advance(60000)
    const b2 = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(b2.retried, 1)
    assert.equal(b2.quarantined, 0)
    assert.equal(b2.results[0].status, 'retry')
    assert.equal(b2.results[0].attempts, 2)
    assert.equal(b2.results[0].nextRetryAt, t0 + 60000 + 300000)
    assertGraphBytesEqual(root, bytesBefore, 'retry 2')
    assert.deepEqual(context.graph.stats(), statsBefore)

    clock.advance(299999)
    const cooling = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(cooling.processed, 0)
    assertGraphBytesEqual(root, bytesBefore, 'cooling before third')

    clock.advance(1)
    const b3 = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(b3.processed, 1)
    assert.equal(b3.failed, 1)
    assert.equal(b3.retried, 0)
    assert.equal(b3.quarantined, 1)
    assert.equal(b3.pendingAfter, 0)
    const third = b3.results[0]
    assert.equal(third.ok, false)
    assert.equal(third.error.code, 'PERSISTENT_LINK_FAILURE')
    assert.equal(third.retryable, true)
    assert.equal(third.status, 'quarantined')
    assert.equal(third.attempts, 3)
    assert.equal(third.nextRetryAt, null)
    assert.equal(third.quarantined, true)
    assertGraphBytesEqual(root, bytesBefore, 'after third failure')
    assert.deepEqual(context.graph.stats(), statsBefore)
    assert.equal(context.graph.verify().ok, true)
    const stored = ingest.jobs().find((item) => item.key === job.key)
    assert.equal(stored.status, 'quarantined')
    assert.equal(stored.attempts, 3)
    assert.equal(stored.deadLetter.code, 'PERSISTENT_LINK_FAILURE')
    assert.equal(stored.deadLetter.attempts, 3)

    clock.advance(24 * 3600000)
    const idle = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(idle.processed, 0)
    assertGraphBytesEqual(root, bytesBefore, 'quarantined terminal')
  } finally {
    context.cleanup()
  }
})

test('回滚本身失败：抛 CONSOLIDATION_ROLLBACK_FAILED，保留原错误且不可重试隔离', async () => {
  const context = setup()
  const { ingest } = context
  try {
    const job = await context.seed(['第一条：函数。', '第二条：方程。'])
    const realLink = context.graph.linkPointer.bind(context.graph)
    context.graph.linkPointer = (input) => {
      if (input && input.role === 'causal') {
        const error = new Error('link exploded')
        error.code = 'INJECTED_WRITE_FAILURE'
        throw error
      }
      return realLink(input)
    }
    let rollbackCalls = 0
    context.graph.rollback = () => {
      rollbackCalls += 1
      const error = new Error('disk rollback denied')
      error.code = 'GRAPH_ROLLBACK_FAILED'
      throw error
    }

    await assert.rejects(
      () => context.consolidator.consolidateJob(job),
      (error) => {
        assert.equal(error.code, 'CONSOLIDATION_ROLLBACK_FAILED')
        assert.equal(error.retryable, false)
        assert.deepEqual(error.originalError, { code: 'INJECTED_WRITE_FAILURE', message: 'link exploded' })
        assert.equal(error.rollbackError.code, 'GRAPH_ROLLBACK_FAILED')
        assert.match(error.rollbackError.message, /disk rollback denied/)
        assert.equal(error.cause.code, 'GRAPH_ROLLBACK_FAILED')
        assert.match(error.message, /INJECTED_WRITE_FAILURE/)
        assert.match(error.message, /link exploded/)
        return true
      },
    )
    assert.equal(rollbackCalls, 1)

    const batch = await context.consolidator.consolidatePending({ limit: 5 })
    assert.equal(batch.processed, 1)
    assert.equal(batch.failed, 1)
    assert.equal(batch.retried, 0)
    assert.equal(batch.quarantined, 1)
    assert.equal(batch.pendingAfter, 0)
    const result = batch.results[0]
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'CONSOLIDATION_ROLLBACK_FAILED')
    assert.equal(result.retryable, false)
    assert.equal(result.status, 'quarantined')
    assert.equal(result.attempts, 1)
    const stored = ingest.jobs().find((item) => item.key === job.key)
    assert.equal(stored.status, 'quarantined')
    assert.equal(stored.attempts, 1)
    assert.equal(stored.deadLetter.code, 'CONSOLIDATION_ROLLBACK_FAILED')
  } finally {
    context.cleanup()
  }
})

test('锁健康：本机活 pid 锁即使 mtime/at 极旧也绝不回收；死 pid 可回收；坏 meta 按短窗', () => {
  const base = tempRoot('lock-health')
  try {
    const lockDir = path.join(base, 'writer.lock')
    const writerFile = path.join(lockDir, 'writer.json')
    const release = acquireDirLock(lockDir, { lockWaitMs: 500 })
    try {
      const meta = JSON.parse(fs.readFileSync(writerFile, 'utf8'))
      assert.equal(meta.pid, process.pid)
      assert.equal(meta.hostname, os.hostname())
      meta.at = Date.now() - 3600000
      fs.writeFileSync(writerFile, JSON.stringify(meta), 'utf8')
      const old = new Date(Date.now() - 10 * 60000)
      fs.utimesSync(lockDir, old, old)
      const rawBefore = fs.readFileSync(writerFile, 'utf8')
      const mtimeBefore = fs.statSync(lockDir).mtimeMs
      assert.ok(Date.now() - mtimeBefore > 60000)

      let locked = null
      try {
        acquireDirLock(lockDir, { lockWaitMs: 80 })
      } catch (error) {
        locked = error
      }
      assert.ok(locked, 'live local pid lock must not be reclaimed by age')
      assert.equal(locked.code, 'EVENT_LOG_LOCKED')
      assert.equal(fs.existsSync(lockDir), true)
      assert.equal(fs.readFileSync(writerFile, 'utf8'), rawBefore)
      assert.equal(fs.statSync(lockDir).mtimeMs, mtimeBefore)
    } finally {
      release()
    }
    assert.equal(fs.existsSync(lockDir), false)

    // 本机死 pid：无论锁多新都可回收
    let pid999999Dead = false
    try { process.kill(999999, 0) } catch (error) { pid999999Dead = Boolean(error && error.code === 'ESRCH') }
    assert.equal(pid999999Dead, true, 'pid 999999 should be absent on this host')
    fs.mkdirSync(lockDir, { recursive: true })
    fs.writeFileSync(writerFile, JSON.stringify({ pid: 999999, hostname: os.hostname(), at: Date.now() }), 'utf8')
    const releaseDead = acquireDirLock(lockDir, { lockWaitMs: 200 })
    try {
      const meta = JSON.parse(fs.readFileSync(writerFile, 'utf8'))
      assert.equal(meta.pid, process.pid)
      assert.equal(meta.hostname, os.hostname())
    } finally {
      releaseDead()
    }
    assert.equal(fs.existsSync(lockDir), false)

    // 缺 meta / 坏 JSON：短窗 age>2000 内不回收，超过后可回收
    fs.mkdirSync(lockDir, { recursive: true })
    fs.writeFileSync(writerFile, '{broken', 'utf8')
    let freshBad = null
    try { acquireDirLock(lockDir, { lockWaitMs: 80 }) } catch (error) { freshBad = error }
    assert.ok(freshBad)
    assert.equal(freshBad.code, 'EVENT_LOG_LOCKED')
    assert.equal(fs.readFileSync(writerFile, 'utf8'), '{broken')
    const old = new Date(Date.now() - 5000)
    fs.utimesSync(lockDir, old, old)
    const releaseBad = acquireDirLock(lockDir, { lockWaitMs: 200 })
    try {
      const meta = JSON.parse(fs.readFileSync(writerFile, 'utf8'))
      assert.equal(meta.pid, process.pid)
    } finally {
      releaseBad()
    }
    assert.equal(fs.existsSync(lockDir), false)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('openGraphStore 长期持锁：伪造超龄 writer.json/mtime 后第二实例仍锁忙，释放后可重开', () => {
  const root = tempRoot('graph-lock')
  try {
    const store = openGraphStore({ root })
    try {
      const lockDir = path.join(root, 'graph', 'writer.lock')
      const writerFile = path.join(lockDir, 'writer.json')
      const meta = JSON.parse(fs.readFileSync(writerFile, 'utf8'))
      meta.at = Date.now() - 7200000
      fs.writeFileSync(writerFile, JSON.stringify(meta), 'utf8')
      const old = new Date(Date.now() - 2 * 3600000)
      fs.utimesSync(lockDir, old, old)
      const rawBefore = fs.readFileSync(writerFile, 'utf8')

      assert.throws(() => openGraphStore({ root, lockWaitMs: 80 }), (error) => error && error.code === 'EVENT_LOG_LOCKED')
      assert.equal(fs.existsSync(lockDir), true)
      assert.equal(fs.readFileSync(writerFile, 'utf8'), rawBefore)

      // 首个持锁者仍可正常写入与验链
      const put = store.putNode({ granularity: 'atomic', statement: '持锁期间继续写', idempotencyKey: 'still-valid' })
      assert.equal(put.created, true)
      assert.equal(store.verify().ok, true)
    } finally {
      store.close()
    }
    const lockDir = path.join(root, 'graph', 'writer.lock')
    assert.equal(fs.existsSync(lockDir), false)
    const reopened = openGraphStore({ root, lockWaitMs: 500 })
    try {
      assert.equal(reopened.verify().ok, true)
      assert.equal(reopened.stats().nodes, 1)
    } finally {
      reopened.close()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
