import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  applyReplay,
  adoptMaterializedPending,
  validateMaterializedJob,
  formatApplyReport,
  parseReplayArgs,
  main as replayMain,
} from '../../tools/gam-replay.mjs'
import { openIngest } from '../../kernel/consolidate/ingest.js'
import { openGraphStore } from '../../kernel/graph/graph-store.js'
import { openConsolidator } from '../../kernel/consolidate/consolidator.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const NOW = 1797307200000
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-adopt-'))
after(() => fs.rmSync(WORK, { recursive: true, force: true }))
let seq = 0
function fixtureBase(name) {
  const base = path.join(WORK, (++seq) + '-' + name)
  fs.mkdirSync(base, { recursive: true })
  return base
}
const TEXT_A = '重放演练先备份原始目录。随后在独立副本重建有向图链。校验通过后仍需另行授权才能应用。整个演练没有调用大模型。'
const TEXT_B = '新的待处理页面只包含规则回退才能生成的内容。它还没有写进图里。'

async function seed(base, { mixed = false } = {}) {
  const dataDir = path.join(base, 'data')
  const gam = path.join(dataDir, 'gam')
  const clock = { t: NOW }
  let ingest = openIngest({ root: gam, sessionId: 'session-adopt', maxTokens: 10000, threshold: 0.99, now: () => clock.t })
  await ingest.push({ text: TEXT_A, role: 'user', turn: 1, ts: NOW - 5000, sourceSeq: 1 })
  const jobA = ingest.flush('manual')
  ingest.close()
  const queueFile = path.join(gam, 'ingest', 'queue.jsonl')
  const pendingQueueText = fs.readFileSync(queueFile, 'utf8')
  const graph = openGraphStore({ root: gam, now: () => clock.t, resolveRef: () => true })
  const writer = openIngest({ root: gam, sessionId: 'session-adopt', maxTokens: 10000, threshold: 0.99, now: () => clock.t })
  const consolidator = openConsolidator({ root: gam, ingest: writer, graph, llm: null, now: () => clock.t })
  try {
    const result = await consolidator.consolidatePending({ limit: 10 })
    const item = (result.results || []).find((entry) => (entry.jobKey || entry.key) === jobA.key)
    assert.ok(item, 'engine returned a result for the seeded job: ' + JSON.stringify(result).slice(0, 600))
    assert.equal(item.ok, true, 'engine materializes the fixture: ' + JSON.stringify(item))
  } finally {
    graph.close()
    writer.close()
  }
  // 旧版 bug：图已经完整写入，队列却停在 pending（终态记录未落盘）。
  fs.writeFileSync(queueFile, pendingQueueText, 'utf8')
  let keyB = null
  if (mixed) {
    const second = openIngest({ root: gam, sessionId: 'session-adopt', maxTokens: 10000, threshold: 0.99, now: () => clock.t })
    try {
      await second.push({ text: TEXT_B, role: 'user', turn: 2, ts: NOW - 2000, sourceSeq: 2 })
      keyB = second.flush('manual').key
    } finally { second.close() }
  }
  return { dataDir, gam, keyA: jobA.key, keyB }
}

function openFixture(gam) {
  const now = () => NOW
  const ingest = openIngest({ root: gam, sessionId: 'reader', maxTokens: 10000, threshold: 0.99, now })
  const graph = openGraphStore({ root: gam, now, resolveRef: (ref) => ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true })
  return { ingest, graph, close() { graph.close(); ingest.close() } }
}

test('opt-in 收编（CLI）：完整旧产物只补队列 complete，不重写节点/指针，文本报告可见收编摘要', async () => {
  const seeded = await seed(fixtureBase('adopt-only'))
  const args = [path.join(ROOT, 'tools', 'gam-replay.mjs'), '--data-dir', seeded.dataDir, '--apply', '--adopt-materialized', '--confirm-copy', seeded.dataDir, '--now', String(NOW), '--json']
  const child = spawnSync(process.execPath, args, { cwd: ROOT, env: { ...process.env, ENGRAM_DATA_DIR: path.join(path.dirname(seeded.dataDir), 'not-real') }, encoding: 'utf8' })
  assert.equal(child.status, 0, 'stderr=' + child.stderr + '\nstdout=' + child.stdout.slice(0, 2000))
  const report = JSON.parse(child.stdout)
  assert.equal(report.ok, true, JSON.stringify({ engineError: report.engineError, loop: report.loop, unsettled: report.unsettled }))
  assert.equal(report.path, 'adopted-existing')
  assert.equal(report.applied, true)
  assert.equal(report.adoption.enabled, true)
  assert.equal(report.adoption.graphVerifiedBefore, true)
  assert.equal(report.adoption.adoptedCount, 1)
  assert.equal(report.adoption.rejected.length, 0)
  assert.deepEqual(report.adoption.notMaterialized, [])
  assert.equal(report.receipts.length, 1)
  const receipt = report.receipts[0]
  assert.equal(receipt.jobKey, seeded.keyA)
  assert.equal(receipt.ok, true)
  assert.equal(receipt.completed, true)
  assert.equal(receipt.outcome, 'complete')
  assert.equal(receipt.adoptedExisting, true)
  assert.equal(receipt.source, 'existing-graph')
  assert.ok(receipt.atomics >= 1)
  assert.equal(receipt.themeVersion, 1)
  assert.equal(receipt.at, NOW)
  assert.equal(receipt.atIso, new Date(NOW).toISOString())
  assert.equal(report.adoption.adopted[0].jobKey, seeded.keyA)
  assert.equal(report.adoption.adopted[0].source, 'existing-graph')
  assert.equal(typeof report.adoption.adopted[0].governancePresent, 'boolean')
  assert.deepEqual(report.countsBefore, { complete: 0, pending: 1, retry: 0, quarantine: 0 })
  assert.deepEqual(report.countsAfter, { complete: 1, pending: 0, retry: 0, quarantine: 0 })
  assert.equal(report.backlogAfter, 0)
  assert.equal(report.loop.iterations, 0)
  assert.equal(report.loop.settled, true)
  assert.equal(report.graph.verify.ok, true)
  assert.equal(report.graph.after.nodesRecords, report.graph.before.nodesRecords, '收编不重新物化节点')
  assert.equal(report.graph.after.pointersRecords, report.graph.before.pointersRecords, '收编不改指针')
  const text = formatApplyReport(report)
  assert.match(text, /旧产物收编: adopted=1/u)
  assert.match(text, /existing-graph/u)
  assert.match(text, /无规则回退/u)
  // 持久状态：队列已完成、图版本未增加，且关闭后可重新打开。
  const reopened = openFixture(seeded.gam)
  try {
    assert.equal(reopened.ingest.pending().length, 0)
    assert.equal(reopened.ingest.snapshot().queueCounts.complete, 1)
    assert.equal(reopened.graph.verify().ok, true)
    const candidate = report.adoption.candidates[0]
    assert.equal(reopened.graph.getNode(candidate.themeId).version, 1)
  } finally { reopened.close() }
})

test('混合重放：只收编已有的完整图；未物化的新 job 仍由规则回退生成，最终全部终态', async () => {
  const seeded = await seed(fixtureBase('mixed'), { mixed: true })
  assert.ok(seeded.keyB && seeded.keyB !== seeded.keyA)
  const base = path.dirname(seeded.dataDir)
  const report = await applyReplay({ dataDir: seeded.dataDir, apply: true, adoptMaterialized: true, confirmCopy: seeded.dataDir, now: NOW, realRoots: [path.join(base, 'not-real')] })
  assert.equal(report.ok, true, JSON.stringify({ engineError: report.engineError, loop: report.loop, unsettled: report.unsettled, rejected: report.adoption && report.adoption.rejected }))
  assert.equal(report.path, 'adopted-existing+rule-fallback')
  assert.equal(report.adoption.adoptedCount, 1)
  assert.equal(report.adoption.adopted.length, 1)
  assert.equal(report.adoption.adopted[0].jobKey, seeded.keyA)
  assert.deepEqual(report.adoption.notMaterialized, [seeded.keyB])
  assert.equal(report.adoption.rejected.length, 0)
  assert.equal(report.receipts.length, 2)
  const a = report.receipts.find((r) => r.jobKey === seeded.keyA)
  const b = report.receipts.find((r) => r.jobKey === seeded.keyB)
  assert.equal(a.adoptedExisting, true)
  assert.equal(a.source, 'existing-graph')
  assert.equal(b.adoptedExisting, undefined)
  assert.equal(b.source, 'rule')
  assert.equal(b.adoptedExisting, undefined)
  assert.ok(b.atomics >= 1)
  assert.deepEqual(report.outcomes, { complete: 2, quarantined: 0, retry: 0, other: 0 })
  assert.equal(report.allTerminal, true)
  assert.equal(report.loop.iterations, 1, '收编后的 job 不再进入规则重放循环')
  assert.equal(report.loop.clockAdvances, 0)
  assert.equal(report.loop.settled, true)
  assert.equal(report.backlogAfter, 0)
  assert.equal(report.graph.verify.ok, true)
  assert.ok(report.graph.after.nodesRecords >= report.graph.before.nodesRecords + b.atomics + 1, '新增的只有 B 的节点')
  assert.ok(report.graph.after.pointersRecords > report.graph.before.pointersRecords, 'B 的规则回退仍生成指针')
  const candidate = report.adoption.candidates[0]
  const reopened = openFixture(seeded.gam)
  try {
    assert.equal(reopened.graph.getNode(candidate.themeId).version, 1, 'A 的主题保持原版本，没有被规则重写')
    assert.equal(reopened.ingest.pending().length, 0)
    assert.deepEqual(reopened.ingest.snapshot().queueCounts, { complete: 2, pending: 0, retry: 0, quarantined: 0 })
    assert.equal(reopened.graph.verify().ok, true)
  } finally { reopened.close() }
  const text = formatApplyReport(report)
  assert.match(text, /旧 LLM 产物对账收编 \+ 规则回退/u)
  assert.match(text, /adopted=1, rejected=0, notMaterialized=1/u)
})

test('只读校验：承认完整旧结构，但拒绝缺正文、错版本、缺 atomic、悬空指针或丢了必需边', async () => {
  const seeded = await seed(fixtureBase('validate'))
  const fx = openFixture(seeded.gam)
  try {
    assert.equal(fx.ingest.pending().length, 1)
    const job = fx.ingest.pending()[0]
    const valid = validateMaterializedJob({ job, ingest: fx.ingest, graph: fx.graph })
    assert.equal(valid.ok, true, JSON.stringify(valid.issues))
    assert.equal(valid.present, true)
    assert.equal(valid.jobKey, job.key)
    assert.equal(valid.pageId, job.pageId)
    assert.ok(valid.atomics >= 2, '夹具须覆盖多个 atomic 及相邻 causal 链，实际=' + valid.atomics)
    assert.ok(valid.themeVersion >= 1)
    assert.ok(valid.edgeCount >= valid.atomics * 3, '核心边齐备: ' + JSON.stringify(valid.edgeRoles))
    assert.ok(Number(valid.edgeRoles.causal) >= valid.atomics - 1, '相邻 atomic 的 causal 链齐备: ' + JSON.stringify(valid.edgeRoles))
    assert.ok(Number(valid.edgeRoles.theme) >= valid.atomics, '主题指向所有 atomic: ' + JSON.stringify(valid.edgeRoles))
    const all = fx.graph.listNodes({ limit: 10000 }).items.map((node) => structuredClone(node))
    const theme = all.find((node) => node.nodeId === valid.themeId)
    const atomic = all.find((node) => node.granularity === 'atomic' && node.attributes.jobKey === job.key)
    const view = (nodes, outgoing = (id) => fx.graph.outgoing(id)) => ({ getNode: (id) => nodes.find((node) => node.nodeId === id) || null, outgoing, listNodes: () => ({ total: nodes.length, items: nodes }) })
    const emptyStatement = structuredClone(all)
    emptyStatement.find((node) => node.nodeId === atomic.nodeId).statement = '   '
    const r1 = validateMaterializedJob({ job, ingest: fx.ingest, graph: view(emptyStatement) })
    assert.equal(r1.ok, false, '不能把空正文当完整产物')
    assert.ok(r1.issues.some((issue) => issue.includes('atomic statement empty')))
    const wrongVersion = structuredClone(all)
    wrongVersion.find((node) => node.nodeId === theme.nodeId).version = 0
    const r2 = validateMaterializedJob({ job, ingest: fx.ingest, graph: view(wrongVersion) })
    assert.equal(r2.ok, false)
    assert.ok(r2.issues.some((issue) => issue.includes('theme version invalid')))
    const missingAtomic = all.filter((node) => node.nodeId !== atomic.nodeId)
    const r3 = validateMaterializedJob({ job, ingest: fx.ingest, graph: view(missingAtomic) })
    assert.equal(r3.ok, false, '主题仍指向缺失的原子或必需计数不完整')
    assert.ok(r3.issues.some((issue) => issue.includes('dangling owned pointer') || issue.includes('owned node count mismatch')))
    const dropSource = (from) => (fx.graph.outgoing(from) || []).filter((edge) => !(edge.from === atomic.nodeId && edge.role === 'source' && edge.to.kind === 'page'))
    const r4 = validateMaterializedJob({ job, ingest: fx.ingest, graph: { getNode: fx.graph.getNode, outgoing: (id) => id === atomic.nodeId ? dropSource(id) : fx.graph.outgoing(id), listNodes: fx.graph.listNodes } })
    assert.equal(r4.ok, false)
    assert.ok(r4.issues.some((issue) => issue.includes('missing pointer: atomic') && issue.includes('page source')))
    const unresolved = (from) => (fx.graph.outgoing(from) || []).map((edge) => edge.role === 'theme' ? { ...edge, resolved: false } : edge)
    const r5 = validateMaterializedJob({ job, ingest: fx.ingest, graph: { getNode: fx.graph.getNode, outgoing: unresolved, listNodes: fx.graph.listNodes } })
    assert.equal(r5.ok, false)
    assert.ok(r5.issues.some((issue) => issue.includes('unresolved owned pointer')))
    const r6 = validateMaterializedJob({ job: { ...job, sessionId: 'other-session' }, ingest: fx.ingest, graph: fx.graph })
    assert.equal(r6.ok, false)
    assert.ok(r6.issues.some((issue) => issue.includes('theme sessionId mismatch')))
  } finally { fx.close() }
})

test('收编守卫：图校验失败或抛错时零写入；默认关闭、必须与 --apply 联用；不存在的图不猜造', async () => {
  let completeCalls = 0
  const ingest = { pending: () => [{ key: 'not-materialized' }], complete: () => { completeCalls += 1; return true } }
  const invalid = adoptMaterializedPending({ ingest, graph: { verify: () => ({ ok: false, errors: [{ reason: 'seq mismatch' }] }) }, clock: { t: NOW } })
  assert.equal(invalid.enabled, false)
  assert.equal(invalid.reason, 'GRAPH_INVALID')
  assert.equal(invalid.adoptedCount, 0)
  assert.equal(invalid.receipts.length, 0)
  assert.equal(invalid.graphErrors.length, 1)
  assert.equal(completeCalls, 0)
  const thrown = adoptMaterializedPending({ ingest, graph: { verify: () => { throw new Error('corrupt chain') } }, clock: { t: NOW } })
  assert.equal(thrown.enabled, false)
  assert.equal(thrown.reason, 'GRAPH_VERIFY_FAILED')
  assert.match(thrown.graphError, /corrupt chain/u)
  assert.equal(completeCalls, 0)
  const empty = adoptMaterializedPending({ ingest: { pending: () => [], complete: () => { completeCalls += 1; return true } }, graph: { verify: () => ({ ok: true, errors: [] }) }, clock: { t: NOW } })
  assert.equal(empty.enabled, true)
  assert.equal(empty.graphVerifiedBefore, true)
  assert.equal(empty.adoptedCount, 0)
  assert.equal(completeCalls, 0)
  assert.equal(parseReplayArgs(['--data-dir', 'x']).adoptMaterialized, false)
  assert.equal(parseReplayArgs(['--data-dir', 'x', '--apply']).adoptMaterialized, false)
  assert.equal(parseReplayArgs(['--data-dir', 'x', '--apply', '--adopt-materialized']).adoptMaterialized, true)
  let stdout = '', stderr = ''
  const io = { stdout: { write: (s) => { stdout += s } }, stderr: { write: (s) => { stderr += s } } }
  assert.equal(await replayMain(['--data-dir', 'x', '--adopt-materialized'], io), 2)
  assert.match(stderr, /--adopt-materialized requires --apply/u)
  stdout = ''; stderr = ''
  assert.equal(await replayMain(['rollback', '--data-dir', 'x', '--apply', '--adopt-materialized'], io), 2)
  assert.match(stderr, /--adopt-materialized requires --apply/u)
})
