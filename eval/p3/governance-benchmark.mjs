#!/usr/bin/env node
/**
 * P3 可信治理评测：固定种子合成基准。
 *
 * 只在系统临时目录（或 --data-dir 指定的合成工作目录）用现有写 API 生成假数据，
 * 不读取真实用户库、不调用任何模型或网络、不修改 settings。
 * 随后调用 tools/governance-eval.mjs 输出基线 JSON / Markdown。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { writeStore } from '../../kernel/store.js'
import { buildExperienceGovernance, buildAtomGovernance, workspaceKeyOf } from '../../kernel/memory-governance.js'
import { openGamStore } from '../../kernel/event/record-bridge.js'
import { logUsage } from '../../kernel/usage.js'
import { recordLlmCall } from '../../kernel/llm-ledger.js'
import { evaluateGovernance, renderMarkdown } from '../../tools/governance-eval.mjs'

export const BENCHMARK_SEED = 20261215
export const BENCHMARK_NOW_ISO = '2026-12-15T06:00:00.000Z'
export const BENCHMARK_NOW_MS = Date.parse(BENCHMARK_NOW_ISO)
export const WS_ALPHA = 'C:/synthetic/ws-alpha'
export const WS_BETA = 'C:/synthetic/ws-beta'
export const RATES = {
  'bench-llm/flash': { inputPer1M: 0.28, outputPer1M: 0.42 },
  'bench-llm/pro': { inputPer1M: 1.1, outputPer1M: 2.2 },
}

function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a = (a + 0x6D2B79F5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function jitter(rand) { return Math.round((rand() - 0.5) * 0.04 * 1000) / 1000 }

function emptyLevels() { return { trusted: 0, candidate: 0, context: 0, legacy: 0 } }

function baseExperience(def) {
  const row = {
    id: def.id,
    typeId: 'ty_dev',
    typeName: '开发',
    family: '验证',
    intent: def.intent,
    action: def.action,
    outcome: def.outcome || 'success',
    G: typeof def.G === 'number' ? def.G : 0.7,
    origin: def.origin || 'auto',
    registeredAt: '2026-12-01T02:00:00.000Z',
    lastSeenAt: '2026-12-14T03:00:00.000Z',
    ts: '2026-12-01T02:00:00.000Z',
  }
  if (def.cwd) row.cwd = def.cwd
  if (def.feedback) row.feedback = def.feedback
  if (def.lastResult) row.lastResult = def.lastResult
  if (def.verifiedBy) row.verifiedBy = def.verifiedBy
  if (def.lastVerifiedAt) row.lastVerifiedAt = def.lastVerifiedAt
  if (def.appliesTo) row.appliesTo = def.appliesTo
  if (def.reviewNote) row.reviewNote = def.reviewNote
  if (def.reviewAfter) row.reviewAfter = def.reviewAfter
  if (def.deleted_at) row.deleted_at = def.deleted_at
  if (def.superseded_by) row.superseded_by = def.superseded_by
  return row
}

export const EXPERIENCE_DEFS = [
  {
    id: 'exp_alpha_feedback', cwd: WS_ALPHA,
    intent: '为仓库生成变更说明', action: '先读 diff 再按模块汇总',
    feedback: { helped: 5, hurt: 0, neutral: 1 }, lastResult: 'helped',
  },
  {
    id: 'exp_global_manual', origin: 'manual', scope: 'global',
    intent: '提交前检查工作区状态', action: '先看 git status 再整理提交',
    verifiedBy: 'manual', lastVerifiedAt: '2026-12-10T00:00:00.000Z',
    appliesTo: { models: ['deepseek-flash'], tools: [], environment: '' },
    reviewNote: '人工复核：流程稳定', reviewAfter: '2026-12-30T00:00:00.000Z',
  },
  {
    id: 'exp_alpha_candidate', cwd: WS_ALPHA,
    intent: '整理接口错误码', action: '按模块列出错误码并写示例',
  },
  {
    id: 'exp_beta_candidate', cwd: WS_BETA,
    intent: '生成发布检查清单', action: '按发布步骤逐项勾选',
  },
  {
    id: 'exp_alpha_negative', cwd: WS_ALPHA,
    intent: '直接改主分支配置', action: '不经确认直接覆盖主分支配置',
    outcome: 'corrected', G: -0.4,
    feedback: { helped: 0, hurt: 2, neutral: 0 }, lastResult: 'hurt',
  },
  {
    id: 'exp_legacy_alpha', cwd: WS_ALPHA, legacy: true,
    intent: '老的验证流程记录', action: '先本地验证再交付',
  },
  {
    id: 'exp_old_pref_A', cwd: WS_ALPHA,
    intent: '包管理器偏好（已过时）', action: '新仓库偏好使用 npm A 流程',
    feedback: { helped: 1, hurt: 0, neutral: 0 }, lastResult: 'helped',
    superseded_by: 'exp_new_pref_B',
  },
  {
    id: 'exp_new_pref_B', cwd: WS_ALPHA,
    intent: '包管理器偏好（纠正后）', action: '新仓库统一使用 pnpm 流程 B',
  },
  {
    id: 'exp_expired_alpha', cwd: WS_ALPHA,
    intent: '阶段性验证脚本说明', action: '运行旧版临时验证脚本',
    reviewAfter: '2026-11-01T00:00:00.000Z', reviewNote: '旧复核：已过期',
  },
  {
    id: 'exp_deleted_beta', cwd: WS_BETA,
    intent: '已删除的临时做法', action: '直接跳过回归测试',
    deleted_at: '2026-12-10T00:00:00.000Z',
  },
  {
    id: 'exp_beta_evidence_candidate', cwd: WS_BETA, origin: 'manual',
    intent: '人工记录但证据不全的发布步骤', action: '先检查构建产物再发布',
  },
]

export const MEMORY_DEFS = [
  {
    memoryId: 'mem_global_trusted', nodeId: 'node_mem_global_trusted', kind: 'preference',
    statement: '我更喜欢所有仓库使用 pnpm', scope: 'global',
    source: { kind: 'explicit-record', recordedAt: '2026-12-02T00:00:00.000Z' },
    declarationText: '我更喜欢所有仓库使用 pnpm',
  },
  {
    memoryId: 'mem_alpha_fact', nodeId: 'node_mem_alpha_fact', kind: 'fact',
    statement: '部署前需要跑冒烟测试', cwd: WS_ALPHA, sessionId: 'sess-bench-alpha',
  },
  {
    memoryId: 'mem_beta_candidate', nodeId: 'node_mem_beta_candidate', kind: 'preference',
    statement: '用户可能偏好深色主题', cwd: WS_BETA, sessionId: 'sess-bench-beta',
  },
]

// 12 条正常实注；gold 为人工（合成）相关性真值，故意包含低分误注入的 legacy / negative 项。
export const INJECTION_CASES = [
  { n: 1, ws: WS_ALPHA, exp: ['exp_alpha_feedback', 'exp_alpha_candidate', 'exp_global_manual'], mem: [], gold: ['exp_alpha_feedback', 'exp_alpha_candidate', 'exp_global_manual'] },
  { n: 2, ws: WS_ALPHA, turn: 2, exp: ['exp_alpha_feedback', 'exp_new_pref_B'], mem: ['mem_alpha_fact'], gold: ['exp_alpha_feedback', 'exp_new_pref_B', 'mem_alpha_fact'] },
  { n: 3, ws: WS_ALPHA, exp: ['exp_alpha_candidate', 'exp_alpha_feedback', 'exp_global_manual'], mem: [], gold: ['exp_alpha_candidate', 'exp_alpha_feedback', 'exp_global_manual'] },
  { n: 4, ws: WS_ALPHA, exp: ['exp_global_manual', 'exp_new_pref_B', 'exp_legacy_alpha'], mem: [], gold: ['exp_global_manual', 'exp_new_pref_B'], model: 'local-unpriced' },
  { n: 5, ws: WS_BETA, exp: ['exp_beta_candidate', 'exp_beta_evidence_candidate'], mem: ['mem_beta_candidate'], gold: ['exp_beta_candidate', 'exp_beta_evidence_candidate', 'mem_beta_candidate'], model: 'pro' },
  { n: 6, ws: WS_BETA, exp: ['exp_beta_evidence_candidate', 'exp_beta_candidate'], mem: ['mem_beta_candidate'], gold: ['exp_beta_evidence_candidate', 'exp_beta_candidate', 'mem_beta_candidate'] },
  { n: 7, ws: WS_BETA, exp: ['exp_beta_candidate', 'exp_beta_evidence_candidate'], mem: ['mem_global_trusted'], gold: ['exp_beta_candidate', 'exp_beta_evidence_candidate', 'mem_global_trusted'], model: 'pro' },
  { n: 8, ws: WS_ALPHA, exp: ['exp_global_manual', 'exp_alpha_candidate'], mem: ['mem_global_trusted'], gold: ['exp_global_manual', 'exp_alpha_candidate', 'mem_global_trusted'] },
  { n: 9, ws: WS_ALPHA, exp: ['exp_alpha_feedback', 'exp_legacy_alpha', 'exp_alpha_candidate'], mem: [], gold: ['exp_alpha_feedback', 'exp_alpha_candidate'] },
  { n: 10, ws: WS_ALPHA, exp: ['exp_alpha_candidate', 'exp_alpha_feedback', 'exp_alpha_negative'], mem: [], gold: ['exp_alpha_candidate', 'exp_alpha_feedback'] },
  { n: 11, ws: WS_ALPHA, exp: ['exp_alpha_feedback', 'exp_global_manual'], mem: ['mem_alpha_fact'], gold: ['exp_alpha_feedback', 'exp_global_manual', 'mem_alpha_fact'] },
  { n: 12, ws: WS_BETA, exp: ['exp_beta_candidate', 'exp_beta_evidence_candidate'], mem: ['mem_beta_candidate'], gold: ['exp_beta_candidate', 'exp_beta_evidence_candidate', 'mem_beta_candidate'] },
]

export const SHADOW_CASES = [
  { n: 1, ws: WS_ALPHA, exp: ['exp_old_pref_A', 'exp_alpha_feedback', 'exp_alpha_candidate'], mem: [] },
  { n: 2, ws: WS_BETA, exp: ['exp_deleted_beta', 'exp_beta_candidate'], mem: [] },
  { n: 3, ws: WS_ALPHA, exp: ['exp_expired_alpha', 'exp_alpha_feedback', 'exp_alpha_candidate'], mem: [] },
  { n: 4, ws: WS_ALPHA, exp: [], mem: [], skipped: 'weak' },
]

export const LLM_CALLS = [
  { usage: 'consolidate', provider: 'bench-llm', model: 'flash', inputTokens: 1200, outputTokens: 180, totalTokens: 1380, durationMs: 850, degraded: false, budgetHit: false, jobKey: 'job-consolidate-1' },
  { usage: 'consolidate', provider: 'bench-llm', model: 'flash', inputTokens: 1500, outputTokens: 220, totalTokens: 1720, durationMs: 990, degraded: true, fallbackReason: 'synthetic-timeout', budgetHit: false, jobKey: 'job-consolidate-2' },
  { usage: 'classify', provider: 'bench-llm', model: 'flash', inputTokens: 90, outputTokens: 12, totalTokens: 102, durationMs: 110, degraded: false, budgetHit: false, jobKey: 'job-classify-1' },
  { usage: 'classify', provider: 'bench-llm', model: 'pro', inputTokens: 140, outputTokens: 20, totalTokens: 160, durationMs: 230, degraded: false, budgetHit: true, jobKey: 'job-classify-2' },
  { usage: 'summarize', provider: 'bench-llm', model: 'pro', inputTokens: 900, outputTokens: 400, totalTokens: 1300, durationMs: 1200, degraded: false, budgetHit: false, jobKey: 'job-summarize-1' },
]

function buildGovernanceBlocks(levelOf, expIds, memIds) {
  const experience = emptyLevels()
  const memory = emptyLevels()
  for (const id of expIds) { const lv = levelOf.get(id); if (lv) experience[lv] += 1 }
  for (const id of memIds) { const lv = levelOf.get(id); if (lv) memory[lv] += 1 }
  const candidates = experience.candidate + memory.candidate
  const total = expIds.length + memIds.length
  return {
    mode: 'shadow',
    experience,
    memory,
    eligible: total,
    wouldFilter: candidates,
    emptyIfEnforced: total > 0 && candidates === total,
  }
}

function injectionEntry({ event, mode, sessionId, turn, ws, expIds, memIds, governance, skipped, rand }) {
  const itemIds = [...expIds, ...memIds]
  const scores = itemIds.map((id, j) => {
    const isMis = id === 'exp_legacy_alpha' || id === 'exp_alpha_negative'
    const base = isMis ? 0.26 : Math.max(0.66, 0.92 - j * 0.07)
    return Math.round((base + jitter(rand)) * 1000) / 1000
  })
  const similarities = scores.map((s) => Math.round(Math.max(0.01, s - 0.03) * 1000) / 1000)
  const expScores = scores.slice(0, expIds.length)
  const memScores = scores.slice(expIds.length)
  const text = skipped ? `[bench-${event}-${sessionId}] (skipped ${skipped})` : `[bench-${event}-${sessionId}] ${itemIds.join('；')}`
  const entry = {
    tool: 'passive-recall', event, mode, sessionId, turn,
    ids: expIds, scores: expScores, similarities: expScores.map((s) => Math.max(0.01, Math.round((s - 0.03) * 1000) / 1000)), outcomes: expIds.map(() => 'accepted'),
    memoryIds: memIds, memorySimilarities: memScores, memoryScores: memScores,
    topSimilarity: expIds.length ? Math.max(...expScores) : null,
    topMemorySimilarity: memIds.length ? Math.max(...memScores) : null,
    chars: text.length,
    latencyMs: skipped ? 12 : 20 + Math.round(rand() * 30),
    query: `合成评测查询 ${sessionId} ws=${ws}`,
    variants: [], rejected: [], rejectedTotal: 0,
    skipped: skipped || null,
    fingerprint: skipped ? '' : `bench:${sessionId}:${turn}`,
    governance,
  }
  return entry
}

/** 在给定 root（应为全新临时目录）内生成合成数据，返回评测所需的标签文件路径等。纯确定性（时间、随机数固定）。 */
export function buildGovernanceBenchmarkFixture(root) {
  fs.mkdirSync(root, { recursive: true })
  const rand = mulberry32(BENCHMARK_SEED)

  // 1) 经验库：先用真实治理推导函数生成 governance，再用 writeStore 落盘。
  const experiences = EXPERIENCE_DEFS.map((def) => {
    const row = baseExperience(def)
    if (!def.legacy) {
      const govOpts = { now: BENCHMARK_NOW_ISO }
      if (def.scope) govOpts.scope = def.scope
      row.governance = buildExperienceGovernance(row, govOpts)
    }
    return row
  })
  writeStore(root, {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发', description: '合成基准类型' }],
    experiences,
  })
  const levelOf = new Map()
  for (const row of experiences) {
    const gov = row.governance
    levelOf.set(row.id, gov ? gov.level : 'legacy')
  }

  // 2) GAM：经验投影节点 + 3 个原子记忆节点。全部用固定 NOW，图不落后于页。
  const atomGovByMemory = new Map()
  const store = openGamStore({ dataDir: root, now: () => BENCHMARK_NOW_MS })
  try {
    for (const row of experiences) {
      const res = store.appendRecord({
        args: { intent: row.intent, action: row.action },
        experience: row,
        sessionId: 'sess-bench-record-' + row.id,
        turn: 1,
        cwd: row.cwd || WS_ALPHA,
      })
      if (!res.nodeId || (res.warnings && res.warnings.length)) throw new Error('合成 GAM appendRecord 失败: ' + row.id + ' ' + JSON.stringify(res.warnings))
    }
    for (const def of MEMORY_DEFS) {
      const opts = { now: BENCHMARK_NOW_ISO, source: def.source || { kind: 'session-consolidation', sessionId: def.sessionId, recordedAt: BENCHMARK_NOW_ISO } }
      if (def.scope) opts.scope = def.scope
      else opts.cwd = def.cwd
      if (def.sessionId) opts.sessionId = def.sessionId
      if (def.declarationText) opts.declarationText = def.declarationText
      const gov = buildAtomGovernance({ kind: def.kind, statement: def.statement }, opts)
      atomGovByMemory.set(def.memoryId, gov)
      const res = store.graph.putNode({
        nodeId: def.nodeId,
        granularity: 'atomic',
        kind: def.kind,
        statement: def.statement,
        attributes: { memoryId: def.memoryId, governance: gov },
        sourceEventIds: [],
        idempotencyKey: 'bench:mem:' + def.memoryId,
        actor: 'agent',
      })
      if (!res || !res.nodeId) throw new Error('合成记忆节点写入失败: ' + def.memoryId)
    }
  } finally {
    store.close()
  }
  for (const def of MEMORY_DEFS) levelOf.set(def.memoryId, atomGovByMemory.get(def.memoryId).level)

  // 3) usage.jsonl：正常实注 / skipped / shadow / shadow skipped 走真实 logUsage。
  const labels = []
  const BASE = BENCHMARK_NOW_MS - 5 * 3600 * 1000
  let batchIndex = 0
  for (const c of INJECTION_CASES) {
    const sessionId = c.n === 1 || c.n === 2 ? 'sess-bench-1' : 'sess-bench-' + c.n
    const turn = c.n === 2 ? 2 : (c.turn || 1)
    const atMs = BASE + c.n * 60000
    const ws = c.ws
    const governance = buildGovernanceBlocks(levelOf, c.exp, c.mem)
    const entry = injectionEntry({ event: 'inject', mode: 'on', sessionId, turn, ws, expIds: c.exp, memIds: c.mem, governance, skipped: null, rand })
    const model = c.model === 'pro' ? 'pro' : (c.model === 'local-unpriced' ? 'local-unpriced' : 'flash')
    const ok = logUsage(root, entry, { now: new Date(atMs), text: entry.query + '|' + entry.ids.join(',') + '|' + entry.memoryIds.join(','), rates: RATES, provider: 'bench-llm', model })
    if (!ok) throw new Error('合成 usage 写入失败: inject-' + c.n)
    batchIndex += 1
    labels.push({
      id: 'lab-' + String(c.n).padStart(2, '0'),
      sessionId, at: new Date(atMs).toISOString(), turn,
      workspaceKey: workspaceKeyOf(ws),
      relevantIds: c.gold.slice(),
      note: 'synthetic gold：' + (c.n === 4 || c.n === 9 ? 'legacy 项为低分误注入，标无关' : (c.n === 10 ? 'negative 项为低分误注入，标无关' : 'top-k 均相关')),
    })
  }
  for (const s of SHADOW_CASES) {
    const sessionId = 'sess-bench-shadow-' + s.n
    const atMs = BASE + (12 + s.n) * 60000
    const skipped = s.skipped || null
    const governance = skipped ? null : buildGovernanceBlocks(levelOf, s.exp, s.mem)
    const entry = injectionEntry({ event: 'shadow', mode: 'shadow', sessionId, turn: 1, ws: s.ws, expIds: s.exp, memIds: s.mem, governance, skipped, rand })
    if (skipped) { delete entry.governance }
    const ok = logUsage(root, entry, { now: new Date(atMs), text: entry.query + '|' + entry.ids.join(',') + '|' + entry.memoryIds.join(','), rates: RATES, provider: 'bench-llm', model: 'flash' })
    if (!ok) throw new Error('合成 usage 写入失败: shadow-' + s.n)
  }
  {
    const atMs = BASE + 17 * 60000
    const entry = injectionEntry({ event: 'inject', mode: 'on', sessionId: 'sess-bench-skipped', turn: 1, ws: WS_ALPHA, expIds: [], memIds: [], governance: null, skipped: 'low-score', rand })
    delete entry.governance
    const ok = logUsage(root, entry, { now: new Date(atMs), text: entry.query, rates: RATES, provider: 'bench-llm', model: 'flash' })
    if (!ok) throw new Error('合成 usage 写入失败: inject-skipped')
  }
  // 旧式条目：无 event / estimatedTokens / costEstimate 字段，但语义上是旧式空注入。
  fs.appendFileSync(path.join(root, 'usage.jsonl'), JSON.stringify({
    at: new Date(BASE - 3600 * 1000).toISOString(),
    tool: 'passive-recall', mode: 'on', sessionId: 'sess-bench-legacy-empty', turn: 1,
    ids: [], scores: [], similarities: [], memoryIds: [], chars: 0, latencyMs: 3, skipped: null, query: '合成旧式空注入',
  }) + '\n', 'utf8')
  batchIndex += 1

  // 4) llm-usage.jsonl：只写合成账本，不调用任何模型。
  for (let i = 0; i < LLM_CALLS.length; i += 1) {
    const c = LLM_CALLS[i]
    const rec = recordLlmCall(root, { ...c, now: new Date(BASE + i * 1000), source: 'synthetic-benchmark', entryId: 'bench-llm-call-' + (i + 1) })
    if (!rec) throw new Error('合成 LLM 账本写入失败: call-' + (i + 1))
  }

  // 5) 人工 gold 标注（合成）文件：事件级标签；obsoleteIds 补充作废/过期/被取代的 id。
  const labelsPayload = {
    version: 1, k: 3, seed: BENCHMARK_SEED,
    description: 'P3 固定种子合成基准的人工（合成）gold 标签；不是真实用户标注。',
    obsoleteIds: ['exp_old_pref_A', 'exp_expired_alpha', 'exp_deleted_beta'],
    itemVerdicts: {},
    labels,
  }
  const labelsFile = path.join(root, 'labels.gold.json')
  fs.writeFileSync(labelsFile, JSON.stringify(labelsPayload, null, 2) + '\n', 'utf8')
  return { labelsFile, labels: labelsPayload, experiences: experiences.map((row) => ({ id: row.id, level: levelOf.get(row.id), reason: row.governance ? row.governance.reason : 'legacy' })), memoryLevels: MEMORY_DEFS.map((def) => ({ id: def.memoryId, level: levelOf.get(def.memoryId) })) }
}

function parseArgs(argv) {
  const out = { outDir: path.dirname(fileURLToPath(import.meta.url)), keepDataDir: null, json: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--out-dir') out.outDir = path.resolve(argv[++i] || '')
    else if (a === '--data-dir') out.keepDataDir = path.resolve(argv[++i] || '')
    else if (a === '--json') out.json = true
    else if (a === '--help' || a === '-h') out.help = true
  }
  return out
}

/** 生成夹具 → 调 evaluateGovernance → 可选写出 JSON/Markdown。默认清理临时目录；保留目录时由调用者管理。 */
export async function runGovernanceBenchmark(options = {}) {
  const writeFiles = options.writeFiles !== false
  const outDir = path.resolve(options.outDir || path.dirname(fileURLToPath(import.meta.url)))
  const keepDataDir = options.keepDataDir ? path.resolve(options.keepDataDir) : null
  let root = null
  let ownedTmp = false
  if (keepDataDir) {
    fs.mkdirSync(keepDataDir, { recursive: true })
    root = fs.mkdtempSync(path.join(keepDataDir, 'engram-p3-bench-'))
  } else {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-p3-bench-'))
    ownedTmp = true
  }
  const cleanup = () => { if (ownedTmp && root) { try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* 清理失败不掩盖主结果 */ } } }
  let result = null
  try {
    const fixture = buildGovernanceBenchmarkFixture(root)
    const report = await evaluateGovernance({ dataDir: root, feedbackLabels: fixture.labelsFile, now: BENCHMARK_NOW_MS, k: 3 })
    const meta = {
      seed: BENCHMARK_SEED,
      now: BENCHMARK_NOW_ISO,
      workspaces: [WS_ALPHA, WS_BETA],
      fixture: fixture.experiences,
      memoryLevels: fixture.memoryLevels,
      note: '固定种子合成假数据；仅验证工具口径与可复现性，不代表真实运行效果。',
    }
    // 基线产物必须可复现：把随机临时目录替换为占位符（返回的 report 仍保留真实运行路径）。
    const inputFiles = report.inputs || {}
    const displayPath = (p) => (p ? '<temp-data-dir>' + '/' + path.basename(String(p)) : p)
    const displayInputFiles = Array.isArray(inputFiles.usageFiles)
      ? inputFiles.usageFiles.map((f) => (f && typeof f === 'object' && f.path ? { ...f, path: displayPath(f.path) } : f))
      : inputFiles.usageFiles
    const outputReport = {
      ...report,
      dataDir: '<temp-data-dir>',
      inputs: { ...inputFiles, usageFile: displayPath(inputFiles.usageFile), llmFile: displayPath(inputFiles.llmFile), labelsSource: displayPath(inputFiles.labelsSource), usageFiles: displayInputFiles },
      A: report.A && typeof report.A === 'object' && report.A.gamRoot
        ? { ...report.A, gamRoot: '<temp-data-dir>/gam' }
        : report.A,
    }
    const md = [
      '# P3 可信治理评测基线（固定种子合成基准）',
      '',
      '- 基准种子：' + BENCHMARK_SEED + '；固定评测时钟：' + BENCHMARK_NOW_ISO,
      '- 工作区（假路径）：' + WS_ALPHA + '、' + WS_BETA + '；另有 global 条目',
      '- 数据源：全部由脚本在临时目录用现有写 API 生成；不读取真实 .exp，不调用模型或网络',
      '- 标签：合成 gold labels（人工构造的相关性真值），仅用于验证指标口径',
      '- 路径：基线产物中的随机临时目录已替换为 <temp-data-dir>，便于复跑比对',
      '',
      renderMarkdown(outputReport),
      '',
    ].join('\n')
    if (writeFiles) {
      fs.mkdirSync(outDir, { recursive: true })
      fs.writeFileSync(path.join(outDir, 'governance-baseline.json'), JSON.stringify({ ...outputReport, benchmark: meta }, null, 2) + '\n', 'utf8')
      fs.writeFileSync(path.join(outDir, 'governance-baseline.md'), md, 'utf8')
    }
    result = { report, outputReport, meta, markdown: md, tmpDir: ownedTmp ? null : root, dataDir: root, cleanedUp: false, outDir: writeFiles ? outDir : null }
  } finally {
    cleanup()
  }
  if (ownedTmp) result.cleanedUp = true
  return result
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('用法: node eval/p3/governance-benchmark.mjs [--out-dir <dir>] [--json] [--data-dir <保留合成数据的父目录>]')
    process.exit(0)
  }
  const result = await runGovernanceBenchmark({ outDir: args.outDir, keepDataDir: args.keepDataDir })
  if (args.json) {
    console.log(JSON.stringify({ outDir: result.outDir, seed: result.meta.seed, evidenceLevel: result.report.evidenceLevel, flags: result.report.gate.flags, B: { status: result.report.B.status, metrics: result.report.B.metrics, operational: result.report.B.operational }, C: result.report.C, D: result.report.D }, null, 2))
  } else {
    console.log(result.markdown)
    console.log('已写出: ' + path.join(result.outDir, 'governance-baseline.json'))
    console.log('已写出: ' + path.join(result.outDir, 'governance-baseline.md'))
    console.log('临时数据目录已清理: ' + (result.tmpDir === null))
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(err && err.stack ? err.stack : String(err)); process.exit(1) })
}
