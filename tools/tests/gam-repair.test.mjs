/**
 * gam-repair 的安全性与修复语义测试。
 * 全部使用 os.tmpdir() 下的临时图/队列；绝不读写真实 .exp。
 * Run: node tools/tests/gam-repair.test.mjs
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  RepairRefusalError, buildRechain, buildQueueReopen, planGraphRepair,
  repairPlan, applyRepair, assertRepairAllowed, parseRepairArgs,
} from '../gam-repair.mjs'
import { openGraphStore } from '../../kernel/graph/graph-store.js'
import { acquireDirLock, canonicalJson, sha256Hex } from '../../kernel/event/event-log.js'
import { openIngest } from '../../kernel/consolidate/ingest.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = path.join(ROOT, 'tools', 'gam-repair.mjs')
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-gam-repair-test-'))
const CODE = 'CONSOLIDATION_GRAPH_INVALID'
after(() => { try { fs.rmSync(WORK, { recursive: true, force: true }) } catch { /* ignore */ } })

function sha(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') }
function lines(file) { return fs.readFileSync(file, 'utf8').split('\n').filter((x) => x !== '') }
function treeDigest(dir) {
  const rows = []
  const visit = (d) => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { rows.push('D ' + path.relative(dir, p)); visit(p) } else rows.push('F ' + path.relative(dir, p) + ' ' + sha(p))
    }
  }
  visit(dir)
  return rows.join('\n')
}
function withoutChain(line) { const r = JSON.parse(line); delete r.seq; delete r.prev; delete r.hash; return canonicalJson(r) }

/** 用真的 openGraphStore 写一份健康图，再模拟历史改内容未重签 + 并发旧尾插入。 */
function makeBrokenFixture(label) {
  const root = path.join(WORK, label)
  const gam = path.join(root, 'gam')
  fs.mkdirSync(gam, { recursive: true })
  const clock = Date.parse('2026-01-01T00:00:00.000Z')
  const store = openGraphStore({ root: gam, now: () => clock })
  const theme = store.putNode({ granularity: 'theme', kind: 'theme', title: '主题甲', statement: '主题摘要' })
  const atomA = store.putNode({ granularity: 'atomic', kind: 'fact', statement: '原子事实甲 engram_recall' })
  const atomB = store.putNode({ granularity: 'atomic', kind: 'fact', statement: '原子事实乙' })
  for (let i = 0; i < 5; i += 1) store.putNode({ granularity: 'atomic', kind: 'fact', statement: '后续原子 ' + i })
  for (const role of ['mention', 'source', 'causal', 'theme', 'cross', 'supports']) store.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: atomA.nodeId }, role })
  const statsBefore = store.stats()
  const healthyVerify = store.verify()
  store.close()
  assert.equal(healthyVerify.ok, true)
  const nodesFile = path.join(gam, 'graph', 'nodes.jsonl')
  const pointersFile = path.join(gam, 'graph', 'pointers.jsonl')
  const originalNodes = lines(nodesFile)
  const originalPointers = lines(pointersFile)
  const changedNode = JSON.parse(originalNodes[2])
  changedNode.node.statement = '原子事实乙（历史改名替换了正文但旧 hash 没重算）'
  const alteredNodes = originalNodes.slice()
  alteredNodes[2] = JSON.stringify(changedNode)
  const insertedOldNode = JSON.stringify(JSON.parse(originalNodes[0]))
  alteredNodes.splice(5, 0, insertedOldNode) // 在 seq5 后插回一份历史 seq1
  fs.writeFileSync(nodesFile, alteredNodes.join('\n') + '\n', 'utf8')
  const alteredPointers = originalPointers.slice()
  alteredPointers.splice(3, 0, JSON.stringify(JSON.parse(originalPointers[0]))) // 在 seq3 后插回一份历史 seq1
  fs.writeFileSync(pointersFile, alteredPointers.join('\n') + '\n', 'utf8')
  return { root, gam, nodesFile, pointersFile, statsBefore, themeId: theme.nodeId, atomA: atomA.nodeId, atomB: atomB.nodeId, alteredNodes, alteredPointers }
}

function queueRecord(fields) { return JSON.stringify({ v: 1, ts: 1000, ...fields }) }
function makeQueueLines() {
  return [
    queueRecord({ type: 'job', key: 'pending-P', sessionId: 's1', cwd: '/tmp/project', sourceTokens: 12 }),
    queueRecord({ type: 'job', key: 'quarantine-Q', sessionId: 's2', cwd: '/tmp/project', sourceTokens: 20 }),
    queueRecord({ type: 'quarantine', key: 'quarantine-Q', error: { code: CODE }, attempts: 1 }),
    queueRecord({ type: 'job', key: 'retry-R', sessionId: 's3' }),
    queueRecord({ type: 'retry', key: 'retry-R', error: { code: CODE }, attempts: 1, ts: 1100 }),
    queueRecord({ type: 'quarantine', key: 'retry-R', error: { code: CODE }, attempts: 2, ts: 1200 }),
    queueRecord({ type: 'job', key: 'complete-C' }),
    queueRecord({ type: 'complete', key: 'complete-C', ts: 1300 }),
    queueRecord({ type: 'job', key: 'other-code-O' }),
    queueRecord({ type: 'quarantine', key: 'other-code-O', error: { code: 'OTHER_FAILURE' }, attempts: 1 }),
    queueRecord({ type: 'job', key: 'complete-D' }),
    queueRecord({ type: 'complete', key: 'complete-D', ts: 1400 }),
    queueRecord({ type: 'quarantine', key: 'complete-D', error: { code: CODE }, attempts: 1 }), // 终态后的 quarantine 应被 loadQueue 忽略
  ]
}

test('纯函数：重封保留每条业务内容与顺序，只重算链字段，原 hash 失效单独计入 reSigned', () => {
  // 先按真实 hash 规则造一条原本健康的链，再把第 3 条正文改掉但不重签，模拟历史改名事故。
  const forged = []
  let originalHash = '0'.repeat(64)
  for (let i = 1; i <= 7; i += 1) {
    const base = { v: 1, seq: i, prev: originalHash, op: 'put', nodeId: 'n' + (i === 3 ? 2 : i), ts: '2026-01-01T00:00:0' + i + '.000Z', node: { statement: '内容-' + i, nested: { z: 1, a: [1, 2] }, bool: i % 2 === 0 } }
    const hash = sha256Hex(canonicalJson(base))
    const stored = { ...base, hash }
    if (i === 3) stored.node = { ...base.node, statement: '内容被改名替换但没有重签' }
    forged.push(stored)
    originalHash = hash
  }
  const original = JSON.stringify(forged)
  const built = buildRechain(forged)
  assert.equal(JSON.stringify(forged), original, 'buildRechain 不应修改入参')
  assert.equal(built.records.length, 7)
  assert.equal(built.summary.records, 7)
  assert.equal(built.summary.reSigned, 1, '只有第 3 条原本 hash 对不上当前内容')
  assert.equal(built.summary.hashInvalidBefore, 1)
  assert.equal(built.summary.untouched, 2, '第 1、2 条无需改')
  assert.equal(built.summary.rewritten, 5, '改签第 3 条后，4..7 级联换链；1、2 保持原样')
  assert.equal(built.summary.reLinkedOnly, 4)
  assert.equal(built.summary.seqChanged, 0, '纯级联不改原本连续的 seq')
  assert.equal(built.summary.prevChanged, 4)
  assert.equal(built.summary.hashChanged, 5)
  assert.deepEqual(built.changes.map((c) => c.line), [3, 4, 5, 6, 7])
  assert.deepEqual(built.changes[0].reasons, ['hashMismatch'])
  assert.deepEqual(built.changes[1].reasons, ['prevMismatch'], '原第 4 条 hash 对其自身内容有效，只是 prev 指向上一条旧签名')
  assert.equal(built.text.endsWith('\n'), true)
  const out = built.text.trim().split('\n').map((x) => JSON.parse(x))
  const byLine = new Map(built.changes.map((c) => [c.line, c]))
  let prev = '0'.repeat(64)
  for (let i = 0; i < out.length; i += 1) {
    assert.equal(out[i].seq, i + 1)
    assert.equal(out[i].prev, prev)
    const { hash, ...rest } = out[i]
    assert.equal(rest.seq, i + 1)
    assert.equal(rest.nodeId, forged[i].nodeId)
    assert.deepEqual(rest.node, forged[i].node)
    assert.equal(hash, sha256Hex(canonicalJson(rest)))
    if (byLine.has(i + 1)) assert.equal(hash, byLine.get(i + 1).newHash); else assert.equal(hash, forged[i].hash)
    prev = hash
  }
  assert.throws(() => buildRechain([null]), (e) => e instanceof RepairRefusalError && e.code === 'GRAPH_RECORD_INVALID')
})

test('纯函数：只移除孤立 quarantine 终态，保留 pending/complete/retry 与其它错误码，不合格 keys 被拒绝', () => {
  const rawLines = makeQueueLines()
  const text = rawLines.join('\n') + '\n'
  const plan = buildQueueReopen(text, { code: CODE })
  assert.equal(plan.changed, true)
  assert.deepEqual(plan.candidates.map((c) => c.key), ['quarantine-Q'])
  assert.deepEqual(plan.removed.map((r) => r.key), ['quarantine-Q'])
  assert.equal(plan.removed[0].removedLine, rawLines[2], '保存被删原行')
  assert.equal(plan.removed[0].quarantineLine, 3)
  assert.deepEqual(plan.droppedLines, [2])
  const after = plan.text.split('\n').filter(Boolean)
  assert.equal(after.length, rawLines.length - 1)
  // 除被删的终态行外，原始字节与顺序完全不动
  assert.deepEqual(after, rawLines.filter((_, i) => i !== 2))
  assert.equal(plan.text.endsWith('\n'), true)
  // 再跑一次：没有新的孤立 quarantine 可移除
  const again = buildQueueReopen(plan.text, { code: CODE })
  assert.equal(again.changed, false); assert.equal(again.text, plan.text)
  // 显式 keys：合格可选中；重试过的、其它错误码、已完成、不存在都不合格
  const selected = buildQueueReopen(text, { code: CODE, keys: ['quarantine-Q'] })
  assert.deepEqual(selected.candidates.map((c) => c.key), ['quarantine-Q'])
  for (const key of ['retry-R', 'complete-C', 'other-code-O', 'complete-D', 'missing-X']) {
    assert.throws(() => buildQueueReopen(text, { code: CODE, keys: [key] }), (e) => e instanceof RepairRefusalError && e.code === 'QUEUE_REOPEN_INELIGIBLE')
  }
  assert.throws(() => buildQueueReopen(text, { code: CODE, keys: [] }), (e) => e instanceof RepairRefusalError && e.code === 'REOPEN_KEYS_EMPTY')
})

test('只读计划：与真实图存储 verify 同口径报错，不加锁不创建审计目录不改任何字节', () => {
  const fx = makeBrokenFixture('plan')
  const store = openGraphStore({ root: fx.gam, lock: false })
  const actual = store.verify(); store.close()
  assert.equal(actual.ok, false)
  const before = treeDigest(fx.root)
  const plan = repairPlan({ dataDir: fx.root })
  assert.equal(treeDigest(fx.root), before, '只读计划不能改文件树（含锁文件）')
  assert.equal(plan.mode, 'dry-run'); assert.equal(plan.readOnly, true); assert.equal(plan.wouldMutate, false)
  assert.equal(plan.graph.needsRepair, true); assert.equal(plan.graph.ok, false)
  assert.equal(plan.graph.errorCount, actual.errors.length, '计划错误数与真实 verify 相同')
  const nodes = plan.graph.files.find((f) => f.name === 'nodes'); const pointers = plan.graph.files.find((f) => f.name === 'pointers')
  assert.equal(nodes.summary.reSigned, 1); assert.deepEqual(nodes.byReason, { seqMismatch: 2, prevMismatch: 2, hashMismatch: 1 })
  assert.equal(pointers.summary.reSigned, 0); assert.deepEqual(pointers.byReason, { seqMismatch: 2, prevMismatch: 2, hashMismatch: 0 })
  assert.equal(nodes.records, fx.alteredNodes.length); assert.equal(pointers.records, fx.alteredPointers.length)
  assert.equal(plan.queue, null, '没传 reopen 不碰队列')
  assert.equal(fs.existsSync(path.join(fx.root, 'audit')), false)
  assert.equal(fs.existsSync(path.join(fx.gam, 'writer.lock')), false)
  assert.equal(fs.existsSync(path.join(fx.gam, 'graph', 'writer.lock')), false)
  // 内部修复计划生成的文本保留全部记录（公开只读报告为了轻量不内嵌整份文本）
  assert.equal(plan.graph.files.every((f) => !('newText' in f)), true)
  const raw = planGraphRepair(fx.gam)
  assert.equal(treeDigest(fx.root), before)
  for (const f of raw.files) { assert.equal(typeof f.newText, 'string'); const parsed = f.newText.trim().split('\n').map((x) => JSON.parse(x)); assert.equal(parsed.length, f.records) }
})

test('权限守卫：副本缺/错确认、伪真实根缺授权或错确认、活跃根锁均拒绝且不改字节', () => {
  const fx = makeBrokenFixture('guard')
  const before = treeDigest(fx.root)
  const base = { dataDir: fx.root, apply: true }
  assert.throws(() => applyRepair({ ...base, auditDir: path.join(fx.root, 'audit-a') }), (e) => e instanceof RepairRefusalError && e.code === 'COPY_CONFIRM_REQUIRED')
  assert.throws(() => applyRepair({ ...base, confirmCopy: path.join(fx.root, 'elsewhere'), auditDir: path.join(fx.root, 'audit-b') }), (e) => e instanceof RepairRefusalError && e.code === 'COPY_CONFIRM_REQUIRED')
  assert.throws(() => applyRepair({ ...base, confirmCopy: fx.root, realRoots: [fx.root], auditDir: path.join(fx.root, 'audit-c') }), (e) => e instanceof RepairRefusalError && e.code === 'REAL_REPAIR_NOT_AUTHORIZED')
  assert.throws(() => applyRepair({ ...base, confirmCopy: fx.root, realRoots: [fx.root], authorizeRealRepair: true, confirmRealRepair: path.join(fx.root, 'wrong'), auditDir: path.join(fx.root, 'audit-d') }), (e) => e instanceof RepairRefusalError && e.code === 'REAL_REPAIR_CONFIRM_MISMATCH')
  const allowed = assertRepairAllowed({ ...base, realRoots: [fx.root], authorizeRealRepair: true, confirmRealRepair: fx.root })
  assert.equal(allowed.mode, 'real-apply'); assert.equal(allowed.authorizedReal, true)
  assert.equal(treeDigest(fx.root), before)
  for (const name of ['audit-a', 'audit-b', 'audit-c', 'audit-d']) assert.equal(fs.existsSync(path.join(fx.root, name)), false)
  const release = acquireDirLock(path.join(fx.gam, 'writer.lock'), { lockWaitMs: 100 })
  try {
    assert.throws(() => applyRepair({ ...base, confirmCopy: fx.root, auditDir: path.join(fx.root, 'audit-lock'), lockWaitMs: 30 }), (e) => e instanceof RepairRefusalError && e.code === 'ROOT_LOCK_BUSY')
    assert.equal(fs.existsSync(path.join(fx.root, 'audit-lock')), false)
  } finally { release() }
  assert.equal(treeDigest(fx.root), before, '所有拒绝都不改业务文件')
})

test('副本 apply：重封后真实 verify 通过、节点/边物化数与顺序不变、审计保留原件', () => {
  const fx = makeBrokenFixture('apply')
  const auditDir = path.join(fx.root, 'audit')
  const report = applyRepair({ dataDir: fx.root, apply: true, confirmCopy: fx.root, auditDir, now: Date.parse('2026-12-16T05:30:00.000Z') })
  assert.equal(report.ok, true); assert.equal(report.applied, true); assert.equal(report.noop, false); assert.equal(report.mode, 'copy-apply'); assert.equal(report.realTarget, false)
  assert.equal(report.graphVerify.ok, true); assert.deepEqual(report.graphVerify.errors, [])
  assert.equal(report.graphVerify.nodes, fx.statsBefore.nodes, '唯一节点数保持')
  assert.equal(report.graphVerify.edges, fx.statsBefore.edges, '唯一边数保持')
  assert.equal(report.graphVerify.stats.nodes, fx.statsBefore.nodes); assert.equal(report.graphVerify.stats.edges, fx.statsBefore.edges)
  assert.equal(report.removedQuarantineLines.length, 0)
  // 审计备份字节级等于损坏前原文件
  assert.equal(sha(path.join(auditDir, 'before', 'gam', 'graph', 'nodes.jsonl')), report.graph.files.find((f) => f.name === 'nodes').sha256)
  assert.equal(sha(path.join(auditDir, 'before', 'gam', 'graph', 'pointers.jsonl')), report.graph.files.find((f) => f.name === 'pointers').sha256)
  assert.equal(fs.existsSync(path.join(auditDir, 'report.json')), true)
  const savedReport = JSON.parse(fs.readFileSync(path.join(auditDir, 'report.json'), 'utf8')); assert.equal(savedReport.graphVerify.ok, true); assert.equal(savedReport.applied, true)
  // 文件行序、非链字段逐条保留；新链完整
  for (const [label, original, repairedFile] of [['nodes', fx.alteredNodes, fx.nodesFile], ['pointers', fx.alteredPointers, fx.pointersFile]]) {
    const out = lines(repairedFile)
    assert.equal(out.length, original.length, label + ' records all preserved')
    let prev = '0'.repeat(64)
    for (let i = 0; i < out.length; i += 1) {
      const r = JSON.parse(out[i]); assert.equal(withoutChain(out[i]), withoutChain(original[i]), label + ' line ' + (i + 1) + ' business content/order preserved')
      assert.equal(r.seq, i + 1); assert.equal(r.prev, prev)
      const { hash, ...rest } = r
      assert.equal(crypto.createHash('sha256').update(canonicalJson(rest)).digest('hex'), hash)
      prev = hash
    }
  }
  assert.equal(report.graph.files.find((f) => f.name === 'nodes').summary.reSigned, 1)
  assert.equal(report.graph.files.find((f) => f.name === 'pointers').summary.reSigned, 0)
  // 锁全部释放，后续真实图写者可以正常追加并继续通过 verify
  assert.equal(fs.existsSync(path.join(fx.gam, 'writer.lock')), false); assert.equal(fs.existsSync(path.join(fx.gam, 'graph', 'writer.lock')), false)
  const store = openGraphStore({ root: fx.gam, now: () => Date.parse('2026-12-16T05:31:00.000Z') })
  try {
    const added = store.putNode({ granularity: 'atomic', kind: 'fact', statement: '修复之后新追加的事实' })
    const linked = store.linkPointer({ from: fx.themeId, to: { kind: 'node', id: added.nodeId }, role: 'mention' })
    assert.equal(added.created, true); assert.equal(linked.created, true); assert.equal(added.version, 1)
    const post = store.verify(); assert.equal(post.ok, true); assert.equal(post.nodes, fx.statsBefore.nodes + 1); assert.equal(post.edges, fx.statsBefore.edges + 1)
    assert.equal(store.getNode(fx.atomB).statement, '原子事实乙（历史改名替换了正文但旧 hash 没重算）')
    assert.equal(store.getNode(fx.atomA).statement, '原子事实甲 engram_recall', '未改内容的节点保持原样')
  } finally { store.close() }
  // 二次 apply：图健康且无可重开项 → noop，不写业务文件
  const digest = treeDigest(path.join(fx.gam, 'graph')) + '|' + sha(fx.nodesFile)
  const auditDir2 = path.join(fx.root, 'audit-2')
  const second = applyRepair({ dataDir: fx.root, apply: true, confirmCopy: fx.root, auditDir: auditDir2, reopenQuarantine: CODE })
  assert.equal(second.ok, true); assert.equal(second.noop, true); assert.equal(second.applied, false); assert.equal(second.graph.needsRepair, false); assert.equal(second.verified.skipped, true); assert.equal(second.verified.reason, 'NOTHING_TO_CHANGE')
  assert.equal(treeDigest(path.join(fx.gam, 'graph')) + '|' + sha(fx.nodesFile), digest)
})

test('队列重开 apply：仅归档并移除孤立 quarantine 行，复位 job 回 pending，保留其它状态；二次 apply noop', () => {
  const fx = makeBrokenFixture('queue-apply')
  const rawLines = makeQueueLines()
  const queueDir = path.join(fx.gam, 'ingest'); fs.mkdirSync(queueDir, { recursive: true })
  const queueFile = path.join(queueDir, 'queue.jsonl'); fs.writeFileSync(queueFile, rawLines.join('\n') + '\n', 'utf8')
  const originalQueue = fs.readFileSync(queueFile, 'utf8')
  const auditDir = path.join(fx.root, 'audit')
  const report = applyRepair({ dataDir: fx.root, apply: true, confirmCopy: fx.root, auditDir, reopenQuarantine: CODE })
  assert.equal(report.ok, true); assert.equal(report.graphVerify.ok, true)
  assert.deepEqual(report.removedQuarantineLines.map((r) => r.key), ['quarantine-Q'])
  assert.equal(report.after.queueReopened, true); assert.equal(report.queueAfterChanged, false); assert.equal(report.queueRemainingMatching, 0)
  assert.equal(report.queue.candidates.length, 1, '重试后隔离/其它错误码/已完成的 job 不入选')
  assert.equal(fs.readFileSync(path.join(auditDir, 'before', 'gam', 'ingest', 'queue.jsonl'), 'utf8'), originalQueue, '原队列逐字节归档')
  const removedLines = fs.readFileSync(path.join(auditDir, 'removed-quarantine-lines.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x))
  assert.equal(removedLines.length, 1); assert.equal(removedLines[0].key, 'quarantine-Q'); assert.equal(removedLines[0].raw, rawLines[2]); assert.equal(removedLines[0].code, CODE)
  assert.equal(fs.readFileSync(queueFile, 'utf8'), rawLines.filter((_, i) => i !== 2).join('\n') + '\n', '其它活动队列行原始字节不变')
  // 用真实 openIngest 从磁盘回放：Q 回到 pending attempts0；P 保持 pending；其它终态保持不变
  const ingest = openIngest({ root: fx.gam })
  try {
    const jobs = new Map(ingest.jobs().map((j) => [j.key, j]))
    assert.equal(jobs.get('quarantine-Q').status, 'pending'); assert.equal(jobs.get('quarantine-Q').attempts, 0); assert.equal(jobs.get('quarantine-Q').deadLetter, null)
    assert.equal(jobs.get('pending-P').status, 'pending'); assert.equal(jobs.get('pending-P').attempts, 0)
    assert.equal(jobs.get('complete-C').status, 'complete'); assert.equal(jobs.get('complete-D').status, 'complete')
    assert.equal(jobs.get('retry-R').status, 'quarantined'); assert.equal(jobs.get('retry-R').attempts, 2)
    assert.equal(jobs.get('other-code-O').status, 'quarantined')
    assert.deepEqual(ingest.snapshot().queueCounts, { complete: 2, pending: 2, retry: 0, quarantined: 2 })
  } finally { ingest.close() }
  // 此时图已健康、Q 已重开为 pending；再次申请 reopen 不再有孤立 quarantine，不应再写队列
  const auditDir2 = path.join(fx.root, 'audit-2')
  const second = applyRepair({ dataDir: fx.root, apply: true, confirmCopy: fx.root, auditDir: auditDir2, reopenQuarantine: CODE })
  assert.equal(second.ok, true); assert.equal(second.noop, true); assert.equal(second.removedQuarantineLines.length, 0); assert.equal(second.verified.skipped, true); assert.equal(second.verified.reason, 'NOTHING_TO_CHANGE')
  const store = openGraphStore({ root: fx.gam, lock: false }); try { assert.equal(store.verify().ok, true) } finally { store.close() }
})

test('参数解析与 CLI：dry-run 退出 0、缺确认退出 1 且零写入、完整确认后副本成功', () => {
  assert.equal(parseRepairArgs(['--data-dir', '/x', '--reopen-quarantine', CODE]).reopenQuarantine, CODE)
  assert.deepEqual(parseRepairArgs(['--data-dir', '/x', '--reopen-quarantine', CODE, '--keys', 'a,b']).reopenKeys, ['a', 'b'])
  assert.throws(() => parseRepairArgs(['--data-dir', '/x', '--keys', 'a']), (e) => e.code === 'ARG_KEYS_NEED_REOPEN')
  assert.throws(() => parseRepairArgs(['--unknown']), (e) => e.code === 'ARG_UNKNOWN')
  const fx = makeBrokenFixture('cli')
  const before = treeDigest(fx.root)
  const dry = spawnSync(process.execPath, [SCRIPT, '--data-dir', fx.root, '--json'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(dry.status, 0, dry.stderr); const dryJson = JSON.parse(dry.stdout); assert.equal(dryJson.mode, 'dry-run'); assert.equal(dryJson.graph.errorCount, 9)
  assert.equal(treeDigest(fx.root), before, 'CLI 只读不改')
  const refused = spawnSync(process.execPath, [SCRIPT, '--data-dir', fx.root, '--apply', '--json'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(refused.status, 1); assert.match(refused.stderr, /COPY_CONFIRM_REQUIRED/); assert.equal(treeDigest(fx.root), before)
  const auditDir = path.join(fx.root, 'audit-cli')
  const applied = spawnSync(process.execPath, [SCRIPT, '--data-dir', fx.root, '--apply', '--confirm-copy', fx.root, '--audit-dir', auditDir, '--reopen-quarantine', CODE, '--json'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(applied.status, 0, applied.stderr); const appliedJson = JSON.parse(applied.stdout); assert.equal(appliedJson.mode, 'copy-apply'); assert.equal(appliedJson.graphVerify.ok, true); assert.equal(appliedJson.ok, true)
  assert.equal(fs.existsSync(path.join(auditDir, 'report.json')), true)
  const again = spawnSync(process.execPath, [SCRIPT, '--data-dir', fx.root, '--json'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(again.status, 0, again.stderr); const againJson = JSON.parse(again.stdout); assert.equal(againJson.graph.ok, true); assert.equal(againJson.graph.errorCount, 0); assert.equal(againJson.graph.needsRepair, false)
})
