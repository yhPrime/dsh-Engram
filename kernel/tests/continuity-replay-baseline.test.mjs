/**
 * M0 隔离回放基线（session-1802d08a…，本仓库仅保留脱敏夹具）：
 *   - 三条真人 turn 的旧被动召回读数；
 *   - 与原始日志注入正文哈希、usage 首条观测的逐字段对账；
 *   - 工具计数/Token 观测、无显式 compaction 事件、turn3 runtime-context 的 Timeline 状态；
 *   - 只用仓库内 mini-exp 的临时副本重放两次必须一致，源夹具哈希不变。
 *
 * Run: node --test kernel/tests/continuity-replay-baseline.test.mjs
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createIsolatedCopy, replayConversation, replayTurn } from '../../tools/continuity/replay/replay-core.mjs'
import { readStore } from '../store.js'
import { openGraphStore } from '../graph/graph-store.js'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const fixtureRoot = path.join(repoRoot, 'kernel/tests/fixtures/continuity/replay')
const miniDir = path.join(fixtureRoot, 'mini-exp')
const baselinePath = path.join(fixtureRoot, 'session-baseline.json')
const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')

function listFiles(root) {
  const out = []
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full)); else out.push(full)
  }
  return out
}

function hashTree(root) {
  const out = {}
  for (const file of listFiles(root)) out[path.relative(root, file).replaceAll('\\', '/')] = sha256(fs.readFileSync(file))
  return out
}

function reasonCounts(rejected) {
  const out = {}
  for (const row of rejected) { const key = row.kind + ':' + row.reason; out[key] = (out[key] || 0) + 1 }
  return out
}

test('夹具可离线读取：52 条经验、28 节点/10 边、图哈希链有效且脱敏', () => {
  assert.equal(baseline.schemaVersion, 1)
  assert.deepEqual(baseline.turns.map((turn) => [turn.turn, Array.from(turn.intent).length, turn.extraTexts.length]), [[1, 439, 0], [2, 2, 1], [3, 15, 1]])
  assert.equal(baseline.turns[1].intent, '继续')
  assert.equal(baseline.turns[2].intent, '和上一次的一起写一个改进建议书')
  assert.equal(baseline.turns[1].extraTexts[0], baseline.turns[0].intent)
  assert.equal(baseline.turns[2].extraTexts[0], baseline.turns[1].intent)

  const store = readStore(miniDir)
  assert.equal(store.experiences.length, 52)
  assert.equal(baseline.fixture.fixtureExperienceRecords, 52)
  assert.equal(baseline.fixture.sourceExperiences, 466)
  assert.equal(baseline.fixture.sourceVisibleExperiences, 450)
  assert.equal(baseline.fixture.sourceGraphNodes, 3171)
  for (const row of store.experiences) {
    assert.equal(Object.hasOwn(row, 'sessionId'), false, row.id + ' 仍带 sessionId')
    assert.equal(Object.hasOwn(row, 'cwd'), false, row.id + ' 仍带 cwd')
  }

  const graph = openGraphStore({ root: path.join(miniDir, 'gam'), lock: false })
  try {
    const nodes = graph.listNodes({ limit: 10000 })
    const edges = graph.listEdges({ limit: 10000 })
    assert.equal(nodes.total, 28)
    assert.equal(edges.total, 10)
    const verified = graph.verify()
    assert.equal(verified.ok, true)
    for (const node of nodes.items) {
      const attrs = node.attributes || {}
      assert.equal(Object.hasOwn(attrs, 'jobKey'), false)
      assert.ok(attrs.sessionId === undefined || attrs.sessionId === 'session-fixture', node.nodeId + ' sessionId 未替换')
      assert.ok(attrs.pageId === undefined || attrs.pageId === 'page-fixture', node.nodeId + ' pageId 未替换')
    }
  } finally { graph.close() }

  // 防回归：夹具正文与 baseline 不落真实会话 UUID、本机用户路径、RPC ID 或加密信封。
  const forbidden = [/session-[0-9a-f]{8}-[0-9a-f-]{27,}/i, /C:[\\/]Users[\\/]/i, /\/home\//i, /rpcId/i, /tail-encrypted:/i]
  for (const file of [baselinePath, ...listFiles(miniDir)]) {
    const text = fs.readFileSync(file, 'utf8')
    for (const pattern of forbidden) assert.equal(pattern.test(text), false, path.relative(repoRoot, file) + ' 命中 ' + pattern)
  }
})

test('turn1 无历史：长请求首轮经验错配，双条旧跑校验经验注入 291 字', () => {
  const result = replayTurn(miniDir, baseline.turns[0])
  assert.equal(result.variantCount, 3)
  assert.equal(result.topSimilarity, 0.3269)
  assert.equal(result.topMemorySimilarity, 0.235)
  assert.equal(result.skipped, null)
  assert.equal(result.memorySkipped, 'low-score')
  assert.deepEqual(result.ids, ['ex_16d2ccd35b99', 'ex_dfcfcbd4aaf8'])
  assert.deepEqual(result.similarities, [0.3269, 0.3194])
  assert.deepEqual(result.scores, [-0.692, 0.3358])
  assert.deepEqual(result.memoryIds, [])
  assert.deepEqual(result.memorySimilarities, [])
  assert.equal(result.chars, 291)
  assert.equal(result.rejectedTotal, 25)
  assert.deepEqual(reasonCounts(result.rejected), { 'experience:hole': 2, 'experience:fragment': 3, 'experience:low-score': 10, 'memory:low-score': 10 })
  assert.match(result.text, /^【忆痕·经验提醒】/)
  assert.match(result.experienceText, /EigenFlux 心跳/)
  assert.match(result.experienceText, /无人值守 Agent 的静默失败/)
  assert.equal(result.memoryText, '')
  // 原始 turn1 注入（raw seq10）正文 sha256；重放正文必须逐字一致。
  const injection = baseline.observed.injections.find((row) => row.turn === 1)
  assert.equal(injection.seq, 10)
  assert.equal(injection.chars, 291)
  assert.equal(injection.fingerprint, 'a09f4d73bd3c584d')
  assert.equal(injection.textSha256, '37f84da32a4f6140f5227b6592721dfdabbc95273f8e13bf8493cff47225b5b7')
  assert.equal(sha256(result.text), injection.textSha256)
})

test('turn2 短词继续：上一轮长文把 query 撑成 3 变体，0.9126 高分命中无关记忆并复读旧经验', () => {
  const result = replayTurn(miniDir, baseline.turns[1])
  assert.equal(baseline.turns[1].intent, '继续')
  assert.equal(baseline.turns[1].extraTexts.length, 1)
  assert.equal(result.variantCount, 3)
  assert.equal(result.topSimilarity, 0.3269)
  assert.equal(result.topMemorySimilarity, 0.9126)
  assert.equal(result.skipped, null)
  assert.equal(result.memorySkipped, null)
  assert.deepEqual(result.ids, ['ex_16d2ccd35b99', 'ex_dfcfcbd4aaf8'])
  assert.deepEqual(result.similarities, [0.3269, 0.3194])
  assert.deepEqual(result.scores, [-0.692, 0.3358])
  assert.deepEqual(result.memoryIds, ['atomic_b1964d621e4d94a4b8dd7af3f2c8db74'])
  assert.deepEqual(result.memorySimilarities, [0.9126])
  assert.equal(result.chars, 693)
  assert.equal(result.rejectedTotal, 16)
  assert.deepEqual(reasonCounts(result.rejected), { 'experience:hole': 2, 'experience:fragment': 2, 'experience:low-score': 11, 'memory:over-budget': 1 })
  assert.deepEqual(result.memoryRejected, [{ kind: 'memory', id: 'atomic_536f370257f66db0bfa26e3fbd7c1af1', reason: 'over-budget' }])
  assert.match(result.memoryText, /^【忆痕·记忆提醒】/)
  assert.match(result.memoryText, /树形预览/)
  assert.match(result.memoryText, /来源 atomic_b1964d621e4d94a4b8dd7af3f2c8db74/)
  assert.match(result.experienceText, /EigenFlux 心跳/)
  assert.match(result.experienceText, /无人值守 Agent 的静默失败/)
  assert.equal(Array.from(result.text).length, 693)
  // 原始 turn2 注入（raw seq189）：记忆卡 1 条 + 两条旧经验，fingerprint d25639ac302fcedb。
  const injection = baseline.observed.injections.find((row) => row.turn === 2)
  assert.equal(injection.seq, 189)
  assert.equal(injection.chars, 693)
  assert.equal(injection.fingerprint, 'd25639ac302fcedb')
  assert.equal(injection.textSha256, 'b522cef220792320fd6b43ca0200c70c8c651cbf8e34617734ef836dcfef0dbb')
  assert.equal(sha256(result.text), injection.textSha256)
})

test('turn3 续写建议书：只拼上一句继续 → 1 变体、经验 0.1701/记忆 0.372 全低分，不注入任何正文', () => {
  const result = replayTurn(miniDir, baseline.turns[2])
  assert.equal(result.variantCount, 1)
  assert.equal(result.topSimilarity, 0.1701)
  assert.equal(result.topMemorySimilarity, 0.372)
  assert.equal(result.skipped, 'low-score')
  assert.equal(result.memorySkipped, 'low-score')
  assert.deepEqual(result.ids, [])
  assert.deepEqual(result.scores, [])
  assert.deepEqual(result.similarities, [])
  assert.deepEqual(result.memoryIds, [])
  assert.deepEqual(result.memorySimilarities, [])
  assert.equal(result.chars, 0)
  assert.equal(result.text, '')
  assert.equal(result.rejectedTotal, 26)
  assert.deepEqual(reasonCounts(result.rejected), { 'experience:low-score': 16, 'memory:low-score': 10 })
  assert.equal(baseline.observed.injections.some((row) => row.turn === 3), false)
  // 无显式 compaction 事件；turn1 是 aborted(user)，因此不能把线索缺口武断归因于一次显式压缩。
  assert.deepEqual(baseline.observed.compactionEvents, [])
  for (const type of Object.keys(baseline.observed.eventTypes)) assert.equal(/compact/i.test(type), false, '出现压缩事件类型 ' + type)
  assert.equal(baseline.observed.turnEnds[0].turn, 1)
  assert.equal(baseline.observed.turnEnds[0].reason.kind, 'aborted')
  assert.equal(baseline.observed.turnEnds[0].reason.reason.kind, 'user')
  assert.deepEqual(baseline.observed.turnEnds.slice(1).map((row) => row.reason.kind), ['completed', 'completed'])
  // turn3 并非“无上下文”：harness runtime-context(seq725) 保留了旧 Timeline 树标题+done 状态，但 tasks=[]、无建议书正文。
  const planContext = baseline.observed.runtimeContexts.find((row) => row.hasTimelinePlan)
  assert.equal(planContext.seq, 725)
  assert.equal(planContext.turn, 3)
  assert.equal(planContext.timeline.selectedTree, 'tree-f3fe87da02a8e4c6')
  assert.deepEqual(planContext.timeline.trees, [{ id: 'tree-observed-selected', title: '网络记忆情报分析 2026-12-18', status: 'done', taskCount: 0, tasks: [] }])
  assert.equal(baseline.observed.runtimeContexts.filter((row) => row.hasTimelinePlan).length, 1)
  assert.equal(baseline.observed.runtimeContexts.filter((row) => row.turn === 3).length, 1)
})

test('与历史 usage 首条观测逐字段对账：三 turn 均同分、同 id、同拒绝总数、同正文哈希', () => {
  assert.equal(baseline.usage.totals.records, 110)
  assert.deepEqual(baseline.usage.totals.byTurn, { 1: 17, 2: 56, 3: 37 })
  assert.deepEqual(baseline.usage.totals.skipCounts, { none: 2, repeat: 107, 'low-score': 1 })
  assert.equal(baseline.usage.firstAttempts.length, 3)
  const replay = replayConversation(miniDir, baseline.turns)
  for (const [index, result] of replay.entries()) {
    const observed = baseline.usage.firstAttempts[index]
    assert.equal(observed.turn, result.turn)
    assert.equal(observed.at, baseline.turns[index].at)
    for (const key of ['ids', 'scores', 'similarities', 'memoryIds', 'memorySimilarities', 'topSimilarity', 'topMemorySimilarity', 'chars', 'rejectedTotal', 'skipped']) {
      assert.deepEqual(result[key], observed[key], 'turn ' + result.turn + ' 字段 ' + key)
    }
    assert.equal(result.variantCount, observed.variants)
    const injection = baseline.observed.injections.find((row) => row.turn === result.turn)
    if (injection) assert.equal(sha256(result.text), injection.textSha256)
    assert.equal(observed.fingerprint, injection ? injection.fingerprint : '')
    assert.equal(observed.tool, 'passive-recall')
    assert.equal(observed.event, 'inject')
  }
  // usage 每轮只保留前 20 条拒绝日志；实际总数由重放合并后分别是 25/16/26。
  assert.deepEqual(baseline.usage.firstAttempts.map((row) => row.rejected.length), [20, 16, 20])
  assert.deepEqual(baseline.usage.firstAttempts.map((row) => row.rejectedTotal), [25, 16, 26])
})

test('观测计数：工具调用 107 root+165 PTC=272（不是 126），0 次 engram_recall；Token 合计与分 turn 一致', () => {
  const tools = baseline.observed.tools
  assert.equal(tools.rootCalls, 107)
  assert.deepEqual(tools.rootNames, { run_code: 107 })
  assert.deepEqual(Object.values(tools.rootByTurn).map((row) => row.total), [16, 55, 36])
  assert.equal(tools.ptcDispatches, 165)
  assert.deepEqual(Object.values(tools.ptcByTurn).map((row) => row.total), [25, 82, 58])
  assert.deepEqual(Object.values(tools.ptcByTurn).map((row) => row.errors), [0, 0, 0])
  assert.equal(tools.combinedObservedCalls, 272)
  assert.equal(tools.combinedObservedCalls, tools.rootCalls + tools.ptcDispatches)
  assert.equal(tools.toolCallEvents, 107)
  assert.equal(tools.toolResultEvents, 107)
  assert.equal(tools.ptcDispatchStartEvents, 165)
  assert.equal('engram_recall' in tools.ptcNames, false)
  assert.equal('engram_recall' in tools.rootNames, false)
  assert.notEqual(tools.combinedObservedCalls, 126)
  assert.equal(baseline.observed.eventTypes['assistant/message'], 109)
  assert.equal(baseline.observed.eventTypes['user/message'], 18)
  assert.equal(baseline.observed.eventTypes['turn/start'], 3)
  assert.equal(baseline.observed.eventTypes['turn/end'], 3)
  assert.equal(baseline.observed.sessionEvents, 1102)

  const tokens = baseline.observed.tokens
  assert.deepEqual(tokens.byTurn, {
    '1': { messages: 16, inputTokens: 44859, outputTokens: 3933, cacheReadTokens: 939904, cacheWriteTokens: 0, totalTokens: 988696 },
    '2': { messages: 56, inputTokens: 173800, outputTokens: 55070, cacheReadTokens: 4625152, cacheWriteTokens: 0, totalTokens: 4854022 },
    '3': { messages: 37, inputTokens: 126041, outputTokens: 53912, cacheReadTokens: 2930688, cacheWriteTokens: 0, totalTokens: 3110641 },
  })
  assert.deepEqual(tokens.totals, { messages: 109, inputTokens: 344700, outputTokens: 112915, cacheReadTokens: 8495744, cacheWriteTokens: 0, totalTokens: 8953359 })
  for (const key of ['messages', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens']) {
    assert.equal(Object.values(tokens.byTurn).reduce((sum, row) => sum + row[key], 0), tokens.totals[key], key)
  }
})

test('隔离可重复：夹具临时副本重放两次逐字段一致，源夹具文件哈希全程不变', () => {
  const before = hashTree(fixtureRoot)
  const original = replayConversation(miniDir, baseline.turns)
  assert.equal(sha256(fs.readFileSync(path.join(fixtureRoot, 'session-baseline.json'))), before['session-baseline.json'])
  const tmp = createIsolatedCopy(miniDir)
  try {
    assert.notEqual(path.resolve(tmp), path.resolve(miniDir))
    assert.ok(tmp.startsWith(path.resolve(process.env.TEMP || process.env.TMP || path.dirname(tmp))))
    const first = replayConversation(tmp, baseline.turns)
    const second = replayConversation(tmp, baseline.turns)
    assert.deepEqual(first, second)
    assert.deepEqual(first, original)
    assert.deepEqual(first.map((row) => row.turn), [1, 2, 3])
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  assert.deepEqual(hashTree(fixtureRoot), before)
})
