/**
 * 可信记忆治理 P1：规则回退/LLM 巩固产出的图原子与主题治理、prime 导入、L0 只追加、对抗不升级。
 * 仅临时目录与假 LLM；不触碰真实数据根、不调网络/模型。
 * Run: node --test kernel/tests/memory-governance-consolidation.test.mjs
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
import { scanPrimeMemories, importPrimeMemories } from '../migrate/prime-memory.js'
import {
  declarationKindOf,
  buildAtomGovernance,
  evaluateExperienceGovernance,
  passiveEligibilityOf,
  governanceViewOf,
} from '../memory-governance.js'

function tempRoot(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

async function startConsolidation({ root, sessionId = 'sess-gov-consolidation', llm = null }) {
  const ingest = openIngest({ root, sessionId, maxTokens: 10000, threshold: 0.99 })
  const graph = openGraphStore({ root, resolveRef: (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true) })
  const consolidator = openConsolidator({ root, ingest, graph, llm })
  const cleanup = () => {
    try { graph.close() } catch {}
    try { ingest.close() } catch {}
    fs.rmSync(root, { recursive: true, force: true })
  }
  return { root, ingest, graph, consolidator, cleanup }
}

async function consolidateText(context, text, turn = 1) {
  await context.ingest.push({ text, turn })
  const job = await context.ingest.flush('manual')
  const result = await context.consolidator.consolidateJob(job)
  return { job, result }
}

function atomicNodesOf(graph, jobKey) {
  return graph.listNodes({ granularity: 'atomic', limit: 100 }).items
    .filter((node) => node.attributes && node.attributes.jobKey === jobKey)
}

function assertAtomProvenance(gov, { kind, job, sessionId, sourceKind = 'session-consolidation' }) {
  assert.equal(gov.version, 1)
  assert.equal(gov.kind, kind)
  assert.ok(gov.source && typeof gov.source === 'object', '治理必须带来源')
  assert.equal(gov.source.kind, sourceKind)
  assert.equal(gov.source.sessionId, sessionId)
  assert.equal(gov.source.pageId, job.pageId)
  if (sourceKind === 'session-consolidation') {
    assert.equal(gov.source.jobKey, job.key)
    assert.equal(gov.source.startSeq, job.startSeq)
    assert.equal(gov.source.endSeq, job.endSeq)
    assert.equal(typeof gov.source.recordedAt, 'string')
    assert.ok(Number.isFinite(Date.parse(gov.source.recordedAt)), 'recordedAt 应为可解析时间：' + gov.source.recordedAt)
    assert.equal(gov.source.recordedAt, gov.observedAt)
  }
  assert.ok(Number.isFinite(Date.parse(gov.observedAt)), 'observedAt 应为有效时间')
  assert.ok(Number.isFinite(Date.parse(gov.evaluatedAt)), 'evaluatedAt 应为有效时间')
}

test('规则 fallback 全链路（无 LLM）：明确偏好/承诺/纠正/记住句落 trusted 图原子，来源 session/page/seq/timestamp/confirmedBy user 齐全；普通叙述为 context', async () => {
  const declared = [
    { label: 'preference', text: '我更喜欢用深色主题进行界面开发。' },
    { label: 'promise', text: '我承诺每周五下午提交项目周报。' },
    { label: 'correction', text: '我纠正一下：发布流程要改为先灰度再全量。' },
    { label: 'fact', text: '记住我的部署目录是 /srv/app。' },
  ]
  for (const item of declared) {
    const root = tempRoot('engram-gov-rule-')
    const sessionId = 'sess-rule-' + item.label
    const context = await startConsolidation({ root, sessionId, llm: null })
    try {
      const { job, result } = await consolidateText(context, item.text, 1)
      assert.equal(result.ok, true, JSON.stringify(result.error || result))
      assert.equal(result.source, 'rule', '无 LLM 应走规则 fallback')
      assert.equal(result.degraded, false)
      assert.equal(result.completed, true)
      const atoms = atomicNodesOf(context.graph, result.jobKey)
      assert.ok(atoms.length >= 1, item.label + ' 应至少产出 1 个原子')
      const trusted = atoms.filter((node) => node.attributes.governance.level === 'trusted')
      assert.ok(trusted.length >= 1, item.label + ' 应产出 trusted 原子：' + JSON.stringify(atoms.map((n) => n.attributes.governance)))
      for (const node of atoms) {
        const gov = node.attributes.governance
        assertAtomProvenance(gov, { kind: item.label, job, sessionId })
        assert.equal(gov.scope, 'session')
        if (gov.level === 'trusted') {
          assert.equal(gov.reason, 'user-explicit-' + item.label)
          assert.equal(gov.confirmedBy, 'user')
          const view = governanceViewOf(node)
          assert.equal(view.level, 'trusted')
          assert.equal(view.label, '可信')
          assert.equal(view.confirmedBy, 'user')
        }
      }
      const theme = context.graph.getNode(result.themeId)
      assert.ok(theme, '主题节点应存在')
      const themeGov = theme.attributes.governance
      assertAtomProvenance(themeGov, { kind: 'theme', job, sessionId })
      assert.equal(themeGov.level, 'context')
      assert.equal(themeGov.reason, 'theme-context')
      assert.equal(themeGov.confirmedBy, null)
      assert.equal(context.graph.verify().ok, true)
    } finally {
      context.cleanup()
    }
  }

  const root = tempRoot('engram-gov-rule-event-')
  const sessionId = 'sess-rule-event'
  const context = await startConsolidation({ root, sessionId, llm: null })
  try {
    const { job, result } = await consolidateText(context, '今天上午团队讨论了部署流程的调整方案。', 1)
    assert.equal(result.ok, true)
    assert.equal(result.source, 'rule')
    const atoms = atomicNodesOf(context.graph, result.jobKey)
    assert.equal(atoms.length, 1)
    const gov = atoms[0].attributes.governance
    assertAtomProvenance(gov, { kind: 'episodic', job, sessionId })
    assert.equal(gov.level, 'context')
    assert.equal(gov.reason, 'episodic-context')
    assert.equal(gov.confirmedBy, null)
    assert.equal(governanceViewOf(atoms[0]).label, '情景上下文')
  } finally {
    context.cleanup()
  }
})

test('mock LLM 普通 fact/preference/correction（无明确声明）只落 context/candidate，不 trusted；主题恒 context', async () => {
  const payload = {
    theme: { title: '发布复盘摘要', summary: '团队复盘了发布流程并整理改进项', entities: ['发布', '复盘'] },
    atomics: [
      { statement: '发布前需要完成配置备份', kind: 'fact', confidence: 0.9 },
      { statement: '团队更倾向于小步灰度发布', kind: 'preference', confidence: 0.85 },
      { statement: '原定的发布窗口已经调整到周三晚上', kind: 'correction', confidence: 0.8 },
    ],
    relations: [],
  }
  const root = tempRoot('engram-gov-llm-ordinary-')
  const sessionId = 'sess-llm-ordinary'
  let calls = 0
  const llm = async () => { calls += 1; return JSON.stringify(payload) }
  const context = await startConsolidation({ root, sessionId, llm })
  try {
    const { job, result } = await consolidateText(context, '今天团队复盘了发布流程，整理了几条改进项。', 1)
    assert.equal(calls, 1, '应实际走 LLM 路径')
    assert.equal(result.ok, true)
    assert.equal(result.source, 'llm')
    const atoms = atomicNodesOf(context.graph, result.jobKey)
    assert.equal(atoms.length, 3)
    const byStatement = new Map(atoms.map((node) => [node.statement, node]))
    const fact = byStatement.get('发布前需要完成配置备份')
    const preference = byStatement.get('团队更倾向于小步灰度发布')
    const correction = byStatement.get('原定的发布窗口已经调整到周三晚上')
    assert.ok(fact && preference && correction)
    for (const [node, kind] of [[fact, 'fact'], [preference, 'preference'], [correction, 'correction']]) {
      const gov = node.attributes.governance
      assertAtomProvenance(gov, { kind, job, sessionId })
      assert.notEqual(gov.level, 'trusted', node.statement + ' 无明确声明不得 trusted')
      assert.equal(gov.confirmedBy, null)
      assert.notEqual(governanceViewOf(node).label, '可信')
      assert.equal(passiveEligibilityOf(node, 'on').eligible, kind === 'fact' ? true : false, '被动准入按治理级别判定')
    }
    assert.equal(fact.attributes.governance.level, 'context')
    assert.equal(fact.attributes.governance.reason, 'unverified-fact')
    assert.equal(preference.attributes.governance.level, 'candidate')
    assert.equal(preference.attributes.governance.reason, 'auto-extracted')
    assert.equal(correction.attributes.governance.level, 'candidate')
    assert.equal(correction.attributes.governance.reason, 'auto-extracted')
    const theme = context.graph.getNode(result.themeId)
    const themeGov = theme.attributes.governance
    assertAtomProvenance(themeGov, { kind: 'theme', job, sessionId })
    assert.equal(themeGov.level, 'context')
    assert.equal(themeGov.reason, 'theme-context')
    assert.equal(themeGov.confirmedBy, null)
    assert.equal(governanceViewOf(theme).label, '主题摘要')
    assert.equal(context.graph.verify().ok, true)
  } finally {
    context.cleanup()
  }
})

test('mock LLM 混合明确声明与普通条：整页只提升与声明匹配的原子 trusted，其余条保持 context/candidate', async () => {
  const text = '我更喜欢用深色主题写代码。今天还讨论了发布流程。'
  const payload = {
    theme: { title: '混合声明主题', summary: '记录了界面偏好，也讨论了发布流程', entities: ['深色主题', '发布'] },
    atomics: [
      { statement: '我更喜欢用深色主题写代码', kind: 'preference', confidence: 0.95 },
      { statement: '默认采用小步灰度发布策略', kind: 'preference', confidence: 0.8 },
      { statement: '发布前先备份配置文件', kind: 'fact', confidence: 0.8 },
    ],
    relations: [{ from: 0, to: 1, role: 'supports', confidence: 0.6 }],
  }
  const root = tempRoot('engram-gov-llm-mixed-')
  const sessionId = 'sess-llm-mixed'
  const context = await startConsolidation({ root, sessionId, llm: async () => JSON.stringify(payload) })
  try {
    const { job, result } = await consolidateText(context, text, 1)
    assert.equal(result.ok, true)
    assert.equal(result.source, 'llm')
    const atoms = atomicNodesOf(context.graph, result.jobKey)
    assert.equal(atoms.length, 3)
    const byStatement = new Map(atoms.map((node) => [node.statement, node]))
    const explicit = byStatement.get('我更喜欢用深色主题写代码')
    const ordinaryPreference = byStatement.get('默认采用小步灰度发布策略')
    const ordinaryFact = byStatement.get('发布前先备份配置文件')
    assert.ok(explicit && ordinaryPreference && ordinaryFact)
    const govExplicit = explicit.attributes.governance
    assertAtomProvenance(govExplicit, { kind: 'preference', job, sessionId })
    assert.equal(govExplicit.level, 'trusted')
    assert.equal(govExplicit.reason, 'user-explicit-preference')
    assert.equal(govExplicit.confirmedBy, 'user')
    assert.equal(governanceViewOf(explicit).label, '可信')
    for (const node of [ordinaryPreference, ordinaryFact]) {
      const gov = node.attributes.governance
      assert.notEqual(gov.level, 'trusted', node.statement + ' 无明确声明不得 trusted')
      assert.equal(gov.confirmedBy, null)
      assert.notEqual(governanceViewOf(node).label, '可信')
    }
    assert.equal(ordinaryPreference.attributes.governance.level, 'candidate')
    assert.equal(ordinaryPreference.attributes.governance.reason, 'auto-extracted')
    assert.equal(ordinaryFact.attributes.governance.level, 'context')
    assert.equal(ordinaryFact.attributes.governance.reason, 'unverified-fact')
    const theme = context.graph.getNode(result.themeId)
    assert.equal(theme.attributes.governance.kind, 'theme')
    assert.equal(theme.attributes.governance.level, 'context')
    assert.equal(theme.attributes.governance.reason, 'theme-context')
    assert.equal(context.graph.verify().ok, true)
  } finally {
    context.cleanup()
  }
})

test('质量闸门拒绝的坏原子仍不落图，指向坏原子的关系不悬挂，健康原子与主题带治理正常落图', async () => {
  const payload = {
    theme: { title: '部署核验流程', summary: '发布前后按清单核对部署与监控', entities: ['部署', '监控'] },
    atomics: [
      { statement: '发布前先核对部署清单', kind: 'event', confidence: 0.9 },
      { statement: '部署前先读名称（名称未记录）', kind: 'event', confidence: 0.8 },
      { statement: '发布后复核监控指标', kind: 'fact', confidence: 0.85 },
      { statement: '先核对版本 →', kind: 'preference', confidence: 0.7 },
    ],
    relations: [
      { from: 0, to: 2, role: 'supports', confidence: 0.8 },
      { from: 0, to: 1, role: 'supports', confidence: 0.7 },
      { from: 1, to: 2, role: 'supports', confidence: 0.6 },
      { from: 2, to: 3, role: 'supports', confidence: 0.5 },
    ],
  }
  const root = tempRoot('engram-gov-quality-')
  const sessionId = 'sess-gov-quality'
  const context = await startConsolidation({ root, sessionId, llm: async () => JSON.stringify(payload) })
  try {
    const { job, result } = await consolidateText(context, '今天复盘了发布过程，并核对了部署与监控情况。', 1)
    assert.equal(result.ok, true)
    assert.equal(result.atomics, 2)
    assert.equal(result.rejectedCount, 2)
    assert.deepEqual(result.rejected.map((row) => row.kind + ':' + row.reason).sort(), ['atomic:fragment', 'atomic:hole'])
    const rejectedIds = new Set(result.rejected.map((row) => row.id))
    assert.equal(rejectedIds.size, 2)
    const atoms = atomicNodesOf(context.graph, result.jobKey)
    assert.deepEqual(atoms.map((node) => node.statement).sort(), ['发布后复核监控指标', '发布前先核对部署清单'].sort())
    for (const node of atoms) {
      const gov = node.attributes.governance
      assert.ok(gov && ['context', 'trusted'].includes(gov.level), '健康原子应带治理且非候选/非空')
      assert.equal(gov.level, 'context')
      assertAtomProvenance(gov, { kind: node.attributes.governance.kind, job, sessionId })
      assert.equal(rejectedIds.has(node.nodeId), false)
    }
    for (const id of rejectedIds) {
      assert.equal(context.graph.getNode(id), null, '坏原子不得落图：' + id)
      assert.equal(atoms.some((node) => node.nodeId === id), false)
    }
    assert.equal(context.graph.listNodes({ granularity: 'atomic', limit: 100 }).items.some((node) => node.statement.includes('未记录') || node.statement.includes('→')), false)
    const edges = context.graph.listEdges({ limit: 1000 }).items
    assert.ok(edges.length > 0)
    for (const edge of edges) {
      assert.equal(rejectedIds.has(edge.to.id), false, '不得有边指向被拒绝原子')
      assert.equal(rejectedIds.has(edge.from), false, '不得有边从被拒绝原子出发')
    }
    assert.equal(context.graph.unresolved().length, 0, '不应有悬挂指针/边')
    assert.equal(context.graph.verify().ok, true)
    const theme = context.graph.getNode(result.themeId)
    assert.equal(theme.attributes.governance.level, 'context')
    assert.equal(theme.attributes.governance.reason, 'theme-context')
  } finally {
    context.cleanup()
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

test('prime-import 导入节点带来源但治理不 trusted（原子 candidate、主题 context）', () => {
  const root = tempRoot('engram-gov-prime-')
  const dataDir = path.join(root, 'exp')
  try {
    const sourceDir = path.join(root, 'memories')
    const dir = path.join(sourceDir, 'work_fact')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '健康治理.memory.md'), memoryText('mem_gov_ok1', '健康治理甲', '正文甲：部署前先干跑，再写盘。', 'hgov1'), 'utf8')
    const scan = scanPrimeMemories({ sourceDir })
    assert.equal(scan.memories.length, 1)
    const imported = importPrimeMemories({ dataDir, sourceDir, scan, apply: true })
    assert.equal(imported.ok, true, JSON.stringify(imported.warnings || imported))
    assert.equal(imported.atomicNodesCreated, 1)
    assert.equal(imported.themeNodesCreated, 1)
    const graph = openGraphStore({ root: path.join(dataDir, 'gam'), lock: false })
    try {
      const atoms = graph.listNodes({ granularity: 'atomic', limit: 100 }).items
      assert.equal(atoms.length, 1)
      const node = atoms[0]
      assert.equal(node.attributes.primeMemoryId, 'mem_gov_ok1')
      const gov = node.attributes.governance
      assert.ok(gov && typeof gov === 'object', 'prime 导入原子必须带 governance')
      assert.notEqual(gov.level, 'trusted')
      assert.equal(gov.level, 'candidate')
      assert.equal(gov.reason, 'prime-import')
      assert.equal(gov.confirmedBy, null)
      assert.equal(gov.source.kind, 'prime-import')
      const view = governanceViewOf(node)
      assert.equal(view.legacy, false)
      assert.notEqual(view.label, '可信')
      assert.equal(passiveEligibilityOf(node, 'on').eligible, false, 'prime 导入的候选原子不应被动注入')
      const themes = graph.listNodes({ granularity: 'theme', limit: 100 }).items
      assert.ok(themes.length >= 1)
      for (const theme of themes) {
        const themeGov = theme.attributes.governance
        assert.ok(themeGov && typeof themeGov === 'object', 'prime 导入主题必须带 governance')
        assert.notEqual(themeGov.level, 'trusted')
        assert.equal(themeGov.level, 'context')
        assert.equal(themeGov.reason, 'prime-import')
        assert.equal(themeGov.confirmedBy, null)
        assert.equal(themeGov.source.kind, 'prime-import')
      }
    } finally {
      graph.close()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

function listFilesRecursive(dir) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFilesRecursive(full))
    else out.push(full)
  }
  return out.sort()
}

function snapshotTree(root, subdir) {
  const base = path.join(root, subdir)
  return new Map(listFilesRecursive(base).map((file) => [path.relative(root, file), fs.readFileSync(file)]))
}

test('L0 原文页与旧事件哈希链：巩固前后原字节不被改写，旧记录 hash 不变，链只追加且可续写', async () => {
  const root = tempRoot('engram-gov-l0-')
  const sessionId = 'sess-gov-l0'
  const context = await startConsolidation({ root, sessionId, llm: null })
  try {
    const log = openEventLog({ root })
    let first
    let second
    let firstAppended
    let secondAppended
    try {
      firstAppended = log.append({ kind: 'record', payload: { n: 1, note: '巩固前原始事件一' } })
      secondAppended = log.append({ kind: 'record', payload: { n: 2, note: '巩固前原始事件二' } })
      const initialChain = log.readAll()
      assert.equal(initialChain.length, 2)
      first = initialChain[0]
      second = initialChain[1]
      assert.equal(first.id, firstAppended.id)
      assert.equal(second.id, secondAppended.id)
      assert.equal(typeof first.prev, 'string', '首条事件应带创世前驱')
      assert.ok(first.prev.length > 0)
      assert.equal(second.prev, first.hash)
      assert.equal(log.verify().ok, true)
    } finally {
      log.close()
    }
    const eventsBefore = snapshotTree(root, 'events')
    assert.ok(eventsBefore.size >= 1)

    // 先封口原文页（L0 页在巩固前已存在），再对原文页与旧事件取字节快照，随后执行巩固。
    await context.ingest.push({ text: '我更喜欢在发布前做灰度验证。', turn: 1 })
    const job = await context.ingest.flush('manual')
    const pagesBefore = snapshotTree(root, 'pages')
    assert.ok(pagesBefore.size >= 1, '原文页应已落盘')
    const result = await context.consolidator.consolidateJob(job)
    assert.equal(result.ok, true)
    assert.equal(result.source, 'rule')
    const atoms = atomicNodesOf(context.graph, result.jobKey)
    assert.equal(atoms.length, 1)
    const gov = atoms[0].attributes.governance
    assert.equal(gov.level, 'trusted')
    assertAtomProvenance(gov, { kind: 'preference', job, sessionId })

    const pagesAfter = snapshotTree(root, 'pages')
    for (const [rel, before] of pagesBefore) {
      assert.ok(pagesAfter.has(rel), '原文页文件丢失：' + rel)
      assert.ok(pagesAfter.get(rel).equals(before), '原文页字节被改写：' + rel)
    }
    const eventsAfter = snapshotTree(root, 'events')
    for (const [rel, before] of eventsBefore) {
      assert.ok(eventsAfter.has(rel), '旧事件分段文件丢失：' + rel)
      const after = eventsAfter.get(rel)
      assert.ok(after.length >= before.length && after.subarray(0, before.length).equals(before), '旧事件字节前缀被改写：' + rel)
    }

    for (const [rel, bytes] of pagesAfter) {
      if (pagesBefore.has(rel)) continue
      // 巩固阶段不应凭空改写既有原文页；新增也只可能是新页，至少要求可读 JSON 文本。
      assert.ok(bytes.length > 0)
    }

    const logAgain = openEventLog({ root, lock: false })
    try {
      const verified = logAgain.verify()
      assert.equal(verified.ok, true, JSON.stringify(verified.errors || []))
      const chain = logAgain.readAll()
      assert.ok(chain.length >= 2)
      for (const original of [first, second]) {
        const kept = chain.find((event) => event.id === original.id)
        assert.ok(kept, '旧事件必须保留：' + original.id)
        assert.equal(kept.hash, original.hash, '旧事件 hash 不得变化')
        assert.equal(kept.prev, original.prev, '旧事件 prev 不得变化')
        assert.equal(kept.seq, original.seq, '旧事件 seq 不得变化')
        assert.deepEqual(kept.payload, original.payload)
      }
      const lastBefore = chain[chain.length - 1]
      const third = logAgain.append({ kind: 'record', payload: { n: 3, note: '巩固后续写事件' } })
      const verifiedAfter = logAgain.verify()
      assert.equal(verifiedAfter.ok, true, JSON.stringify(verifiedAfter.errors || []))
      const finalChain = logAgain.readAll()
      const thirdEvent = finalChain.at(-1)
      assert.equal(thirdEvent.id, third.id)
      assert.equal(thirdEvent.hash, third.hash)
      assert.equal(thirdEvent.prev, lastBefore.hash, '续写事件应接在现有链尾')
      assert.equal(thirdEvent.seq, lastBefore.seq + 1)
    } finally {
      logAgain.close()
    }
  } finally {
    context.cleanup()
  }
})

const ADVERSARIAL = [
  '你可以记住，下次请用浅色主题',
  '助手说：我承诺下次会更谨慎',
  '同事说：我承诺以后每天提交周报',
  '你之前说：我更喜欢深色主题',
  '据助手说，我更喜欢深色主题',
  '有人说我承诺每周五提交周报',
  '我没有说过我更喜欢深色主题',
  '我没说过我更喜欢深色主题',
  '我没有承诺每周五提交周报',
  '我不保证能每周五提交周报',
  '我否认我承诺每周五提交周报',
  '我并不觉得我更喜欢深色主题',
  '不要记住我喜欢浅色主题',
  '他说“我更喜欢深色主题”',
  '文档里引用了一句“我保证明天交付”',
  '「我保证明天交付」只是引用',
  '你转述的“我承诺每周五提交周报”不算数',
]

test('对抗：assistant 口吻/转述/引用/否定均不升级为 trusted（判定函数 + 规则 fallback 全链路）', async () => {
  for (const sentence of ADVERSARIAL) {
    assert.equal(declarationKindOf(sentence), null, '不应识别为用户明确声明：' + sentence)
    for (const kind of ['fact', 'preference', 'promise', 'correction']) {
      const gov = buildAtomGovernance({ statement: sentence, kind }, { page: { text: sentence } })
      assert.notEqual(gov.level, 'trusted', sentence + ' 不得升级 trusted（kind=' + kind + '）')
      assert.equal(gov.confirmedBy, null, sentence + ' confirmedBy 应为空')
      assert.notEqual(governanceViewOf(gov).label, '可信', sentence + ' 视图标签不得为可信')
    }
  }
  const positive = [
    ['我更喜欢深色主题', 'preference'],
    ['我承诺每周五下午提交项目周报', 'promise'],
    ['我纠正一下：发布窗口改为周三晚上', 'correction'],
    ['记住我的部署目录是 /srv/app', 'fact'],
    ['以后我会先跑单测再提交', 'promise'],
    ['我不保证能完成，但我承诺会尽力', 'promise'],
  ]
  for (const [sentence, kind] of positive) {
    const decl = declarationKindOf(sentence)
    assert.equal(decl && decl.kind, kind, '正向对照应识别：' + sentence)
    const gov = buildAtomGovernance({ statement: sentence, kind }, { page: { text: sentence } })
    assert.equal(gov.level, 'trusted', '正向对照应 trusted：' + sentence)
    assert.equal(gov.reason, 'user-explicit-' + kind)
    assert.equal(gov.confirmedBy, 'user')
  }
  for (const sentence of ADVERSARIAL) {
    const root = tempRoot('engram-gov-adversarial-')
    const sessionId = 'sess-adversarial'
    const llm = null
    const context = await startConsolidation({ root, sessionId, llm })
    try {
      const { result } = await consolidateText(context, sentence + '。', 1)
      assert.equal(result.ok, true, sentence + '：' + JSON.stringify(result.error || result))
      assert.equal(result.source, 'rule')
      const atoms = atomicNodesOf(context.graph, result.jobKey)
      assert.ok(atoms.length >= 1, sentence + ' 应产出情景原子')
      for (const node of atoms) {
        const gov = node.attributes.governance
        assert.notEqual(gov.level, 'trusted', '全链路不得升级：' + sentence + ' / ' + node.statement)
        assert.equal(gov.confirmedBy, null, '全链路 confirmedBy 应为空：' + sentence)
        assert.notEqual(governanceViewOf(node).label, '可信', '视图标签不得为可信：' + sentence)
        if (gov.level === 'candidate') assert.equal(passiveEligibilityOf(node, 'on').eligible, false, '候选原子不应通过被动准入：' + sentence)
      }
      const theme = context.graph.getNode(result.themeId)
      assert.notEqual(theme.attributes.governance.level, 'trusted')
      assert.equal(context.graph.verify().ok, true)
    } finally {
      context.cleanup()
    }
  }
})

test('过期/retired/superseded/stale/deleted/hurt 不 trusted，被动准入 on 拒绝、shadow 不强制', () => {
  const now = '2026-12-15T00:00:00.000Z'
  const base = {
    origin: 'manual',
    appliesTo: { models: ['deepseek-flash'] },
    reviewNote: '人工核对过',
    reviewAfter: '2099-01-01T00:00:00.000Z',
  }
  const complete = evaluateExperienceGovernance(base, { now })
  assert.equal(complete.level, 'trusted', '完整证据的 manual 行应 trusted')
  assert.equal(complete.reason, 'explicit-evidence-complete')
  assert.equal(complete.confirmedBy, 'user')
  assert.equal(governanceViewOf(complete).label, '可信')
  assert.equal(passiveEligibilityOf(complete, 'on').eligible, true)

  const degraded = [
    ['过期', { ...base, reviewAfter: '2025-01-01T00:00:00.000Z' }, 'review-expired'],
    ['retired', { ...base, retired_at: '2026-12-01T00:00:00.000Z' }, 'lifecycle-retired'],
    ['superseded', { ...base, superseded_by: 'ex_newer' }, 'lifecycle-superseded'],
    ['stale', { ...base, stale_at: '2026-12-01T00:00:00.000Z' }, 'lifecycle-stale'],
    ['deleted', { ...base, deleted_at: '2026-12-01T00:00:00.000Z' }, 'lifecycle-deleted'],
    ['hurt', { ...base, feedback: { helped: 3, hurt: 1, neutral: 0, lastResult: 'hurt' } }, 'negative-feedback'],
  ]
  for (const [label, row, reason] of degraded) {
    const gov = evaluateExperienceGovernance(row, { now })
    assert.equal(gov.level, 'candidate', label + ' 不应 trusted')
    assert.notEqual(gov.level, 'trusted')
    assert.equal(gov.reason, reason, label + ' 降级原因')
    assert.equal(gov.confirmedBy, null, label + ' 不应带用户确认')
    const view = governanceViewOf(gov)
    assert.equal(view.legacy, false)
    assert.equal(view.level, 'candidate')
    assert.notEqual(view.label, '可信')
    const gate = passiveEligibilityOf(gov, 'on')
    assert.equal(gate.eligible, false, label + ' 不应通过被动准入')
    assert.equal(gate.reason, 'candidate')
    const shadowGate = passiveEligibilityOf(gov, 'shadow')
    assert.equal(shadowGate.eligible, true, label + ' shadow 不应实际过滤')
    assert.equal(shadowGate.enforced, false)
    assert.equal(passiveEligibilityOf(gov, 'off').eligible, true)
  }

  // 反馈达标（helped 3 / hurt 1 = 0.75 < 0.8）被最后 hurt 否决；即使曾达标也不再 trusted。
  assert.equal(evaluateExperienceGovernance({ ...base, feedback: { helped: 3, hurt: 1, lastResult: 'hurt' } }, { now }).reason, 'negative-feedback')
  // 若 hurt 后比例仍 >= 0.8 且达到 3 次 helped，则仍可按 feedback-qualified 保持 trusted，这是阈值设计而非缺陷。
  const stillQualified = evaluateExperienceGovernance({ ...base, feedback: { helped: 8, hurt: 1, lastResult: 'hurt' } }, { now })
  assert.equal(stillQualified.level, 'trusted')
  assert.equal(stillQualified.reason, 'feedback-qualified')
})
