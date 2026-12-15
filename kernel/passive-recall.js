/**
 * 被动召回（0.49.0 T1.1–T1.5）：把「模型主动 engram_recall」变成「每轮自动带 1–2 条相关经验」。
 *
 * 设计边界（计划书 §4）：
 * - 只在 `agent/pre-step` 追加一条普通 UserMessage，不碰 system prompt，避免打断宿主缓存；
 * - 只复用 rankExperiences / visibleExperiences 的既有排序，不新增打分公式、不引向量库；
 * - 默认 on（0.51 B-01 起）：算得出、真正注入；切 shadow 只记账不注入，切 off 整个关掉；
 * - 任何异常只吞到本模块并写审计，绝不让 pre-step 失败拖垮整轮会话。
 */

import { createHash, randomUUID } from 'node:crypto'

import { bumpRetrievals, logUsage, rankExperiences, readStore } from './store.js'
import { coldStartDecision, tokenEstimateOf } from './usage.js'
import { readRuntimeEnv } from './settings.js'
import { lifecycleOf } from './retrieval.js'
import { SESSION_CATALOG_KIND } from './skills.js'
import { buildPassiveMemory, selectPassiveMemory } from './passive-memory.js'
import { selectExperiencePassive } from './passive-render.js'
import { qualityReasonOf } from './passive-quality.js'
import { governanceViewOf, normalizeGovernanceMode, scopeEligibilityOf, workspaceKeyOf } from './memory-governance.js'
import { onSessionLifecycle, rankPenaltyOf } from './injection-feedback.js'

/** 注入消息的 source.kind：会话事件扫描时据此跳过自己（与技能目录同一套约定）。 */
export const PASSIVE_KIND = 'engram-passive-recall'
export const PASSIVE_FORM = 'inject'
/** 真人用户消息的 source.kind；其余（time-context / dsh-ops:* / 子代理通知）都是宿主注入。 */
const USER_KIND = 'user'

const VALID_MODES = new Set(['off', 'shadow', 'on'])
const MAX_FINGERPRINTS_PER_SESSION = 80
const MAX_SEEN_IDS_PER_SESSION = 100
const DEFAULT_MAX_ITEMS = 2
const DEFAULT_MAX_CHARS = 600
const DEFAULT_MIN_SCORE = 0.2
const DEFAULT_COOLDOWN_TURNS = 1
const MAX_QUERY_VARIANTS = 3
const VARIANTS_CLIP_CHARS = 200
const SHORT_QUERY_CHARS = 60
const RRF_K = 60
const RRF_WEIGHT = 0.3

/** 归一三档开关：未知值一律回落 shadow（宁可少注入，也不静默全开）。 */
export function normalizePassiveMode(value) {
  const mode = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  return VALID_MODES.has(mode) ? mode : 'shadow'
}

/**
 * P2：从宿主 pre-step 的 session / payload 多形状兼容提取当前工作区 cwd，返回稳定短键（取不到→''）。
 * 真实 v4 会话：agent.session.header.cwd；兼容 session.cwd/header/meta/config/workspace 与 payload 上的 cwd 兜底。
 */
export function workspaceKeyFromContextOf(session, payload = {}) {
  try {
    const agent = payload && typeof payload === 'object' && payload.agent && typeof payload.agent === 'object' ? payload.agent : null
    const agentSession = agent && agent.session && typeof agent.session === 'object' ? agent.session : null
    const payloadSession = payload && typeof payload === 'object' && payload.session && typeof payload.session === 'object' ? payload.session : null
    const sessionOf = (value) => value && typeof value === 'object' ? value : {}
    const s = sessionOf(session)
    const sources = [
      s.cwd,
      sessionOf(s.header).cwd,
      sessionOf(s.meta).cwd,
      sessionOf(s.config).cwd,
      sessionOf(s.workspace).cwd,
      s.workspaceCwd,
      payload && typeof payload === 'object' ? payload.cwd : '',
      payload && typeof payload === 'object' ? payload.workspaceCwd : '',
      payload && typeof payload === 'object' ? (typeof payload.workspace === 'string' ? payload.workspace : sessionOf(payload.workspace).cwd) : '',
      payload && typeof payload === 'object' ? sessionOf(payload.header).cwd : '',
      sessionOf(payloadSession).cwd,
      sessionOf(sessionOf(payloadSession).header).cwd,
      agent ? agent.cwd : '',
      agent ? sessionOf(agent.header).cwd : '',
      agent ? sessionOf(agent.workspace).cwd : '',
      agent ? sessionOf(agent.config).cwd : '',
      sessionOf(agentSession).cwd,
      sessionOf(sessionOf(agentSession).header).cwd,
      sessionOf(sessionOf(agentSession).meta).cwd,
    ]
    for (const candidate of sources) {
      if (typeof candidate !== 'string' || candidate.trim() === '') continue
      const key = workspaceKeyOf(candidate)
      if (key !== '') return key
    }
  } catch {
    // 上下文形状异常时按未知工作区处理。
  }
  return ''
}

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(number)))
}

function clampNumber(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, number))
}

function round4(value) {
  return Math.round((Number(value) || 0) * 10000) / 10000
}

/** 按码点截断，截断处补省略号；保证返回串的码点数不超过 limit。 */
function clipText(text, limit) {
  const chars = Array.from(String(text === undefined || text === null ? '' : text).replace(/[\r\n\u2028\u2029\u0085]/gu, ' '))
  const max = Math.max(0, Math.trunc(Number(limit) || 0))
  if (chars.length <= max) return chars.join('')
  if (max <= 1) return chars.slice(0, max).join('')
  return chars.slice(0, max - 1).join('') + '…'
}

/** valid_to 是可选字段：旧库没有；有且已过期就当作废，不参与被动注入。 */
function isExpired(row, nowMs) {
  if (row === null || row === undefined) return false
  const raw = row.valid_to === undefined || row.valid_to === null ? '' : String(row.valid_to).trim()
  if (raw === '') return false
  const at = Date.parse(raw)
  return Number.isFinite(at) && at <= nowMs
}

function isDeadLifecycle(lifecycle) {
  return lifecycle === 'deleted' || lifecycle === 'superseded' || lifecycle === 'retired'
}

/**
 * B-02：确定性查询变体（不用分词器、不调模型）。
 * 长用户消息会把关键句稀释到阈值以下，所以除了原句，再补最近一条用户消息与一个短查询。
 * 变体按顺序去重，最多 MAX_QUERY_VARIANTS 个。
 */
export function passiveQueryVariants(intent, extraTexts = []) {
  const variants = []
  const push = (text) => {
    const clipped = clipText(String(text === undefined || text === null ? '' : text).trim(), VARIANTS_CLIP_CHARS).trim()
    if (clipped !== '' && !variants.includes(clipped)) variants.push(clipped)
  }
  const merged = [String(intent || '')]
    .concat((Array.isArray(extraTexts) ? extraTexts : []).slice(0, 2).map((text) => String(text || '')))
    .filter((text) => text.trim() !== '')
    .join(' ')
  push(merged)
  // 长消息里请求可能在前半句也可能在末尾；短查询取首尾各 60 个码点，两段都试。
  push(shortEdgeOf(merged, 'head'))
  push(shortEdgeOf(merged, 'tail'))
  return variants.slice(0, MAX_QUERY_VARIANTS)
}

/** 去掉常见开头虚词后取开头或结尾 SHORT_QUERY_CHARS 个码点，作为「动作+对象」的粗短查询。 */
function shortEdgeOf(text, edge) {
  const chars = Array.from(String(text === undefined || text === null ? '' : text).replace(/[\s\u3000]+/gu, ' ').trim())
  if (chars.length <= SHORT_QUERY_CHARS) return ''
  const head = edge === 'tail' ? chars.slice(-SHORT_QUERY_CHARS) : chars.slice(0, SHORT_QUERY_CHARS)
  let value = head.join('')
  if (edge !== 'tail') value = value.replace(/^(请你|请|帮我|帮忙|麻烦你|麻烦|现在|我们|能不能|可不可以|你)+/u, '')
  return value.trim()
}

function skippedReasonOf(items, candidates, topSimilarity, minScore) {
  if (items.length > 0) return null
  if (candidates.length === 0) return 'empty'
  if (topSimilarity < minScore) return 'low-score'
  return 'weak'
}

/**
 * T1.1：纯函数。读库 + 复用现行排序 + 三道阀，返回可注入条目；不写盘、不改任何状态。
 *
 * 三道阀（计划书 §5.1）：
 * 1) 相似度低于 passiveRecallMinScore；
 * 2) 时效已死（deleted / superseded / retired，或 valid_to 已过）；
 * 3) 适用性 mismatch（rankExperiences 默认已滤，这里再兜一层）。
 */
export function buildPassiveCandidates(options = {}) {
  const dataDir = String(options.dataDir || '')
  const rawIntent = String(options.intent === undefined || options.intent === null ? '' : options.intent).trim()
  const config = options.config !== null && typeof options.config === 'object' ? options.config : {}
  const now = options.now instanceof Date ? options.now : new Date()
  const maxItems = clampInt(config.passiveRecallMaxItems, DEFAULT_MAX_ITEMS, 1, 5)
  const maxChars = clampInt(config.passiveRecallMaxChars, DEFAULT_MAX_CHARS, 120, 2000)
  const minScore = clampNumber(config.passiveRecallMinScore, DEFAULT_MIN_SCORE, 0, 1)
  const trustMode = normalizeGovernanceMode(config.trustGovernance)
  // P2 作用域隔离：独立于 trustGovernance；shadow 只统计，on 才硬过滤。
  const scopeMode = normalizeGovernanceMode(config.scopeIsolation)
  const enforceScope = scopeMode === 'on'
  const scopeContext = {
    workspaceKey: typeof options.workspaceKey === 'string' && options.workspaceKey !== '' ? options.workspaceKey : workspaceKeyOf(options.cwd),
    sessionId: typeof options.sessionId === 'string' ? options.sessionId : '',
  }
  const scopeOfMemory = (mem) => {
    const sc = mem && mem.governance && mem.governance.scope ? mem.governance.scope : (mem && mem.scope ? mem.scope : null)
    return { eligible: Number(sc && sc.eligible) || 0, wouldFilter: Number(sc && sc.wouldFilter) || 0 }
  }
  const excludedExperienceIds = options.excludeExperienceIds instanceof Set
    ? options.excludeExperienceIds
    : new Set(Array.isArray(options.excludeExperienceIds) ? options.excludeExperienceIds.map(String) : [])
  const rawExcludedMemory = options.excludeMemoryNodeIds !== undefined ? options.excludeMemoryNodeIds : options.excludeNodeIds
  const excludedMemoryNodeIds = rawExcludedMemory instanceof Set
    ? rawExcludedMemory
    : new Set(Array.isArray(rawExcludedMemory) ? rawExcludedMemory.map(String) : [])
  const empty = (skipped) => ({
    items: [],
    memory,
    skipped,
    topSimilarity: 0,
    maxChars,
    rejected: Array.isArray(memory && memory.rejected) ? memory.rejected : [],
    rejectedTotal: Array.isArray(memory && memory.rejected) ? memory.rejected.length : 0,
    ...(trustMode === 'off' ? {} : {
      governance: {
        mode: trustMode,
        experience: { trusted: 0, candidate: 0, context: 0, legacy: 0 },
        memory: (memory && memory.governance && memory.governance.memory) || { trusted: 0, candidate: 0, context: 0, legacy: 0 },
        eligible: Number((memory && memory.governance && memory.governance.eligible) || 0),
        wouldFilter: Number((memory && memory.governance && memory.governance.wouldFilter) || 0),
        emptyIfEnforced: Boolean(memory && memory.governance && memory.governance.emptyIfEnforced),
        scope: { mode: scopeMode, ...scopeOfMemory(memory) },
      },
    }),
    ...(trustMode === 'off' && enforceScope ? { scope: { mode: 'on', ...scopeOfMemory(memory) } } : {}),
  })
  // 记忆卡与经验提醒同轮计算：图缺数据/低分时它自己静默为空，不拖累经验召回。
  const memory = rawIntent === '' || dataDir === ''
    ? { items: [], skipped: rawIntent === '' ? 'empty' : 'error', maxChars: 0, topSimilarity: 0, rejected: [], rejectedTotal: 0 }
    : buildPassiveMemory({ dataDir, intent: rawIntent, config, now, excludeNodeIds: excludedMemoryNodeIds, workspaceKey: scopeContext.workspaceKey, sessionId: scopeContext.sessionId })
  if (rawIntent === '') return empty('empty')
  if (dataDir === '') return empty('error')

  let store
  try {
    store = readStore(dataDir)
  } catch {
    return empty('error')
  }
  const extraTexts = Array.isArray(options.extraTexts) ? options.extraTexts : []
  // B-02 可回滚：passiveRecallQueryExpand=false 退回单查询（0.49.0 行为）。
  const variants = config.passiveRecallQueryExpand === false
    ? [rawIntent]
    : passiveQueryVariants(rawIntent, extraTexts)
  if (variants.length === 0) return empty('empty')
  const rankOptions = {
    routing: config.routing,
    retrievalMode: config.retrievalMode,
    criticUnknownMode: config.criticUnknownMode,
    current: readRuntimeEnv(config),
    // 主动注入绝不带 mismatch：它默认就被滤掉，这里显式写死避免将来默认值变化。
    includeMismatched: false,
    now,
  }

  // B-02：多查询 + RRF 合并。每个变体各召回一次，同一条经验按
  // 「相似度 + 0.3×1/(60+排名)」合流；相似度取各变体最高值，避免长消息把关键句埋掉。
  // P2 注入负反馈：排序前先按经验行算隔离/乘子（不改 G；excluded 仍进候选循环以记录 rejected 原因）。
  const rowsById = new Map()
  for (const row of Array.isArray(store.experiences) ? store.experiences : []) {
    rowsById.set(String(row.id), row)
  }
  const merged = new Map()
  let topSimilarity = 0
  const poolSize = trustMode === 'off' ? Math.max(8, maxItems + 8) : Math.max(16, maxItems + 12)
  for (const variant of variants) {
    let ranked
    try {
      ranked = rankExperiences(store, variant, poolSize, rankOptions)
    } catch {
      continue
    }
    const rankedCandidates = Array.isArray(ranked && ranked.candidates) ? ranked.candidates : []
    rankedCandidates.forEach((candidate, rank) => {
      if (candidate === null || typeof candidate !== 'object') return
      const evidence = Array.isArray(candidate.evidence) ? candidate.evidence : []
      const primary = evidence[0]
      if (primary === undefined || primary === null) return
      const key = String(primary.id)
      const similarity = Number(candidate.mean_similarity) || 0
      topSimilarity = Math.max(topSimilarity, round4(similarity))
      const rrf = 1 / (RRF_K + rank + 1)
      const seen = merged.get(key)
      if (seen === undefined) {
        merged.set(key, { candidate, similarity, rrf })
        return
      }
      seen.rrf += rrf
      if (similarity > seen.similarity) {
        seen.candidate = candidate
        seen.similarity = similarity
      }
    })
  }
  // 排序分 = 原合流分 × 注入反馈乘子（irrelevant 一次 ×0.5；excluded 沉底且循环中拒绝）。
  const penaltyOfCandidate = (candidate) => {
    const ev = Array.isArray(candidate && candidate.evidence) ? candidate.evidence : []
    const row = ev[0] ? rowsById.get(String(ev[0].id)) : null
    const penalty = row ? rankPenaltyOf(row) : { excluded: false, multiplier: 1 }
    const factor = penalty.excluded ? 0 : (Number(penalty.multiplier) > 0 ? Number(penalty.multiplier) : 1)
    return { penalty, factor }
  }
  const orderedEntries = Array.from(merged.values()).map((entry) => {
    const { penalty, factor } = penaltyOfCandidate(entry.candidate)
    const baseOrder = entry.similarity + RRF_WEIGHT * entry.rrf
    return { entry, penalty, factor, baseOrder, order: baseOrder * factor }
  }).sort((left, right) => right.order - left.order)
  const candidates = orderedEntries.map((item) => item.entry.candidate)
  const penaltyByCandidate = new Map(orderedEntries.map((item) => [item.entry.candidate, item.penalty]))

  const nowMs = now.getTime()
  const items = []
  const rejected = []
  const experienceDistribution = { trusted: 0, candidate: 0, context: 0, legacy: 0 }
  let experienceEligible = 0
  let experienceWouldFilter = 0
  let experienceEvaluated = 0
  let expScopeEligible = 0
  let expScopeWouldFilter = 0
  for (const candidate of candidates) {
    if (candidate === null || typeof candidate !== 'object') continue
    const evidence = Array.isArray(candidate.evidence) ? candidate.evidence : []
    const primary = evidence[0] || null
    const primaryId = primary === null ? '' : String(primary.id)
    if (primaryId !== '' && excludedExperienceIds.has(primaryId)) {
      rejected.push({ kind: 'experience', id: primaryId, reason: 'seen' })
      continue
    }
    if (primary === null || primaryId === '') {
      rejected.push({ kind: 'experience', id: primaryId, reason: 'invalid' })
      continue
    }
    if (isDeadLifecycle(candidate.lifecycle)) {
      rejected.push({ kind: 'experience', id: primaryId, reason: 'invalid' })
      continue
    }
    if (candidate.applicability === 'mismatch') {
      rejected.push({ kind: 'experience', id: primaryId, reason: 'invalid' })
      continue
    }
    if (Number(candidate.mean_similarity) < minScore) {
      rejected.push({ kind: 'experience', id: primaryId, reason: 'low-score' })
      continue
    }
    const row = rowsById.get(primaryId) || null
    if (row === null) {
      rejected.push({ kind: 'experience', id: primaryId, reason: 'invalid' })
      continue
    }
    const lifecycle = lifecycleOf(row, { now, current: readRuntimeEnv(config) })
    if (isDeadLifecycle(lifecycle) || isExpired(row, nowMs)) {
      rejected.push({ kind: 'experience', id: primaryId, reason: 'invalid' })
      continue
    }
    const intent = String(primary.intent === undefined ? '' : primary.intent).trim()
    const action = String(candidate.action === undefined || candidate.action === null ? primary.action : candidate.action).trim()
    const family = String(candidate.family || row.family || '').trim()
    const quality = qualityReasonOf(intent) || qualityReasonOf(action) || (family === '' ? null : qualityReasonOf(family))
    if (quality !== null) {
      rejected.push({ kind: 'experience', id: primaryId, reason: quality })
      continue
    }
    const penalty = penaltyByCandidate.get(candidate) || rankPenaltyOf(row)
    if (penalty.excluded) {
      rejected.push({ kind: 'experience', id: primaryId, reason: penalty.reason })
      continue
    }
    const injectionMultiplier = Number(penalty.multiplier) > 0 ? Number(penalty.multiplier) : 1
    let governance = null
    if (trustMode !== 'off' || scopeMode !== 'off') governance = governanceViewOf(row)
    let scopeVerdict = null
    if (scopeMode !== 'off') {
      scopeVerdict = scopeEligibilityOf(row, { mode: 'on', ...scopeContext })
      if (scopeVerdict.eligible) expScopeEligible += 1
      else expScopeWouldFilter += 1
    }
    if (trustMode !== 'off') {
      const levelKey = governance.legacy === true || governance.level === 'legacy'
        ? 'legacy'
        : (['trusted', 'candidate', 'context'].includes(governance.level) ? governance.level : 'candidate')
      experienceDistribution[levelKey] += 1
      experienceEvaluated += 1
      if (trustMode === 'on') {
        // 被动经验提醒：on 只接受可信或旧数据（标未验证）；候选一律跳过并继续看后续。
        const allowed = governance.legacy === true || governance.level === 'trusted'
        if (!allowed) {
          experienceWouldFilter += 1
          rejected.push({ kind: 'experience', id: primaryId, reason: 'candidate' })
          continue
        }
      }
      experienceEligible += 1
    }
    if (enforceScope && scopeVerdict !== null && !scopeVerdict.eligible) {
      rejected.push({ kind: 'experience', id: primaryId, reason: scopeVerdict.reason })
      continue
    }
    const originalScore = round4(candidate.rank_score)
    items.push({
      id: String(primary.id),
      ids: evidence.map((entry) => String(entry.id)).filter((id) => id !== ''),
      action,
      intent,
      family,
      outcome: primary.outcome,
      similarity: round4(candidate.mean_similarity),
      score: round4(originalScore * injectionMultiplier),
      ...(injectionMultiplier !== 1 ? { originalScore, injectionMultiplier } : {}),
      applicability: candidate.applicability || 'unscoped',
      lifecycle,
      ...(trustMode === 'on' && governance !== null ? { governance } : {}),
    })
  }

  const limited = items.slice(0, maxItems)
  const allRejected = [...rejected, ...(Array.isArray(memory && memory.rejected) ? memory.rejected : [])]
  const memoryGovernance = memory && memory.governance ? memory.governance : null
  const memoryEligible = Number((memoryGovernance && memoryGovernance.eligible) || 0)
  const memoryWouldFilter = Number((memoryGovernance && memoryGovernance.wouldFilter) || 0)
  const memoryEvaluated = memoryGovernance && memoryGovernance.memory
    ? Object.values(memoryGovernance.memory).reduce((sum, value) => sum + (Number(value) || 0), 0)
    : 0
  const totalScopeEligible = expScopeEligible + scopeOfMemory(memory).eligible
  const totalScopeWouldFilter = expScopeWouldFilter + scopeOfMemory(memory).wouldFilter
  const governanceStats = trustMode === 'off' ? null : {
    mode: trustMode,
    experience: experienceDistribution,
    memory: (memoryGovernance && memoryGovernance.memory) || { trusted: 0, candidate: 0, context: 0, legacy: 0 },
    eligible: experienceEligible + memoryEligible,
    wouldFilter: experienceWouldFilter + memoryWouldFilter,
    emptyIfEnforced: (experienceEvaluated + memoryEvaluated) > 0 && (experienceEligible + memoryEligible) === 0,
    scope: { mode: scopeMode, eligible: totalScopeEligible, wouldFilter: totalScopeWouldFilter },
  }
  const skipped = skippedReasonOf(limited, candidates, topSimilarity, minScore)
  const trustAllFiltered = skipped === 'weak' && trustMode === 'on'
    && limited.length === 0 && experienceWouldFilter > 0 && experienceEligible === 0 && memoryEligible === 0
  const scopeAllFiltered = skipped === 'weak' && enforceScope
    && limited.length === 0 && totalScopeWouldFilter > 0 && totalScopeEligible === 0
  const skippedAdjusted = trustAllFiltered || scopeAllFiltered ? 'empty' : skipped
  const scopeOut = trustMode === 'off' && enforceScope
    ? { scope: { mode: 'on', eligible: totalScopeEligible, wouldFilter: totalScopeWouldFilter } }
    : {}
  return {
    items: limited,
    memory,
    skipped: skippedAdjusted,
    topSimilarity,
    maxChars,
    variantCount: variants.length,
    rejected: allRejected,
    rejectedTotal: allRejected.length,
    ...(governanceStats === null ? {} : { governance: governanceStats }),
    ...scopeOut,
  }
}

/**
 * T1.1 渲染：头部一句话 + 每条形如
 * `1. 【族】场景 → 做法（成功）〔环境部分匹配〕`；整条取舍，超预算只压缩完整句并标摘要+来源 id。
 */
export function selectPassiveItems(result, config = {}) {
  return selectExperiencePassive(result, config)
}

export function renderPassiveMessage(result, config = {}) {
  return selectPassiveItems(result, config).text
}

function messageTextOf(event) {
  const data = event && event.data !== null && typeof event.data === 'object' ? event.data : null
  if (data === null) return ''
  const content = Array.isArray(data.content)
    ? data.content
    : (data.message !== null && typeof data.message === 'object' && Array.isArray(data.message.content) ? data.message.content : [])
  const pieces = []
  for (const part of content) {
    if (part !== null && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') pieces.push(part.text)
    else if (typeof part === 'string') pieces.push(part)
  }
  return pieces.join('\n').trim()
}

function normalizeIntentKey(text) {
  return String(text).toLowerCase().replace(/\s+/gu, ' ').trim()
}

/**
 * 0.59.1：pre-step 的 payload.messages 是「本步从 inbox 领走的批次」。回合首个 pre-step 时这些消息
 * 还没写进会话事件（要等 step/start 之后才落 user/message），只扫 session.surface 只能读到上一轮的
 * 意图 —— 表现就是记忆卡晚一轮。这里先取本批次的真人文本，扫面结果只用来兜底和补上一条。
 */
function userTextsOfBatch(messages) {
  if (!Array.isArray(messages)) return []
  const texts = []
  for (const item of messages) {
    if (item === null || typeof item !== 'object' || item.role !== 'user') continue
    const source = item.source !== null && typeof item.source === 'object' ? item.source : {}
    if (source.kind === PASSIVE_KIND || source.kind === SESSION_CATALOG_KIND) continue
    if (typeof source.kind === 'string' && source.kind !== '' && source.kind !== USER_KIND) continue
    const text = Array.isArray(item.content) ? messageTextOf({ data: { content: item.content } }) : ''
    if (text !== '') texts.push(text)
  }
  // 批次是时间序，倒过来让最新一条排最前。
  return texts.reverse()
}

/**
 * 从 agent/inbox/spliced 事件里取真人用户文本（子智能体任务就是这种投递）。
 * 只收 role='user' 且 source.kind 为空或 'user' 的条目；宿主注入与助手消息一律跳过。
 */
function splicedUserTextsOf(event) {
  const data = event !== null && event.data !== null && typeof event.data === 'object' ? event.data : null
  const inserted = data !== null && Array.isArray(data.inserted) ? data.inserted : []
  const texts = []
  for (const item of inserted) {
    if (item === null || typeof item !== 'object' || item.role !== 'user') continue
    const source = item.source !== null && typeof item.source === 'object' ? item.source : {}
    if (source.kind === PASSIVE_KIND || source.kind === SESSION_CATALOG_KIND) continue
    if (typeof source.kind === 'string' && source.kind !== '' && source.kind !== USER_KIND) continue
    const text = Array.isArray(item.content) ? messageTextOf({ data: { content: item.content } }) : ''
    if (text !== '') texts.push(text)
  }
  return texts
}

function nodesOf(session) {
  const nodes = session && session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : null
  return nodes
}

/** 从会话可见面倒扫最近 N 条「真人用户消息」（含 agent/inbox/spliced 投递的任务）；跳过本插件注入的提醒与技能目录。 */
export function latestUserIntentsOf(session, options = {}) {
  const nodes = nodesOf(session)
  if (nodes === null || typeof session.eventAt !== 'function') return []
  const want = clampInt(options.limit, 1, 1, 4)
  const lookback = clampInt(options.lookback, 200, 1, 2000)
  const scanned = Math.min(nodes.length, lookback)
  const texts = []
  for (let offset = 0; offset < scanned && texts.length < want; offset += 1) {
    const seq = nodes[nodes.length - 1 - offset]
    let event = null
    try {
      event = session.eventAt(seq)
    } catch {
      event = null
    }
    if (event === null || typeof event !== 'object') continue
    if (event.type === 'agent/inbox/spliced') {
      // 盲测 P0 修复：子智能体任务不是以 user/message 投递，而是 agent/inbox/spliced，任务正文在
      // data.inserted[].content（role='user'、source.kind='user'）。原实现只认 user/message，
      // 把整条事件 continue 掉 → intent 恒空 → 被动召回对子会话永久空转。
      // 解析沿用 kernel/chat-save.js:117 userTextOf 的既有格局，并同样过滤宿主注入。
      const spliced = splicedUserTextsOf(event)
      for (let index = spliced.length - 1; index >= 0 && texts.length < want; index -= 1) texts.push(spliced[index])
      continue
    }
    if (event.type !== 'user/message') continue
    const source = event.data !== null && typeof event.data === 'object' && event.data.source !== null && typeof event.data.source === 'object'
      ? event.data.source
      : {}
    if (source.kind === PASSIVE_KIND || source.kind === SESSION_CATALOG_KIND) continue
    // 0.53 修复（被动召回 P1）：宿主注入的提醒（time-context / dsh-ops:* / subagent-settled /
    // agent-message）role 也是 user，但 source.kind 明确不是 'user'；它们会顶掉真人意图，
    // 让召回拿「Your last program did not open with a plan line」去检索。只有真人消息
    // （kind='user'）与没有标注的老消息才算意图。
    if (typeof source.kind === 'string' && source.kind !== '' && source.kind !== USER_KIND) continue
    const text = messageTextOf(event)
    if (text !== '') texts.push(text)
  }
  return texts
}

/** 最近一条真人用户消息（B-02 起内部走 latestUserIntentsOf）。 */
export function latestUserIntentOf(session, options = {}) {
  return latestUserIntentsOf(session, { ...options, limit: 1 })[0] || ''
}

/**
 * 从会话事件里取当前回合号。宿主的 turn/start、step/start、assistant/message、tool/call 都带 data.turn，
 * 0.53 修复：原来只认最后 200 个节点内的 turn/start——长回合里 pre-step 距 turn/start 常超过 200 个事件，
 * 于是 turn 恒为 null，冷却判定（同回合只试一次）永远不成立。现在放宽 lookback 并接受任意带 turn 的事件。
 */
export function latestTurnOf(session) {
  const nodes = nodesOf(session)
  if (nodes === null || typeof session.eventAt !== 'function') return null
  const scanned = Math.min(nodes.length, 2000)
  for (let offset = 0; offset < scanned; offset += 1) {
    const seq = nodes[nodes.length - 1 - offset]
    let event = null
    try {
      event = session.eventAt(seq)
    } catch {
      event = null
    }
    if (event === null || typeof event !== 'object') continue
    const turn = Number(event.data && event.data.turn)
    if (Number.isInteger(turn) && turn > 0) return turn
  }
  return null
}

/** 指纹：归一后的意图 + 排序后的条目 id。同一轮重复执行时用它防重复注入。 */
function fingerprintOf(intent, ids) {
  const normalizedIntent = normalizeIntentKey(intent)
  const normalizedIds = [...ids].map(String).sort().join(',')
  return createHash('sha256').update(normalizedIntent + '\u0000' + normalizedIds).digest('hex').slice(0, 16)
}

function sessionStateOf(state, sessionId) {
  let entry = state.get(sessionId)
  if (entry === undefined) {
    entry = {
      fingerprints: new Set(),
      lastInjectTurn: null,
      lastAttemptTurn: null,
      seenExperienceIds: new Set(),
      seenMemoryNodeIds: new Set(),
    }
    state.set(sessionId, entry)
  }
  return entry
}

function rememberFingerprint(entry, fingerprint) {
  entry.fingerprints.add(fingerprint)
  while (entry.fingerprints.size > MAX_FINGERPRINTS_PER_SESSION) {
    const oldest = entry.fingerprints.values().next().value
    entry.fingerprints.delete(oldest)
  }
}

function rememberSeenId(set, id) {
  const value = String(id === undefined || id === null ? '' : id)
  if (value === '') return
  if (set.has(value)) set.delete(value)
  set.add(value)
  while (set.size > MAX_SEEN_IDS_PER_SESSION) {
    set.delete(set.values().next().value)
  }
}

function mergeRejected(lists) {
  const seen = new Set()
  const out = []
  for (const list of lists) {
    for (const row of Array.isArray(list) ? list : []) {
      if (!row || typeof row !== 'object') continue
      const item = {
        kind: row.kind === 'memory' ? 'memory' : 'experience',
        id: String(row.id === undefined || row.id === null ? '' : row.id),
        reason: String(row.reason || 'invalid'),
      }
      const key = item.kind + '\u0000' + item.id + '\u0000' + item.reason
      if (seen.has(key)) continue
      seen.add(key)
      out.push(item)
    }
  }
  return out
}

function applyPassiveMessage(decision, message) {
  if (decision === null || typeof decision !== 'object' || !Array.isArray(decision.messages)) return false
  const index = decision.messages.findIndex((item) => item !== null && typeof item === 'object'
    && item.source !== null && typeof item.source === 'object' && item.source.kind === PASSIVE_KIND)
  if (index >= 0) decision.messages[index] = message
  else decision.messages.push(message)
  return true
}

/** 测试用：清空跨调用保存的会话去重状态。 */
export function resetPassiveStateForTests() {
  PASSIVE_STATE.clear()
}

const PASSIVE_STATE = new Map()

/**
 * T1.2：`agent/pre-step` 监听。调用链与技能目录钩子一致（last arg = next），
 * 但只在自己那段逻辑外层吞异常；next() 的异常必须原样抛回宿主。
 */
export function createPassiveRecallHook(options = {}) {
  const config = options.config !== null && typeof options.config === 'object' ? options.config : {}
  const dataDirOf = typeof options.dataDirOf === 'function' ? options.dataDirOf : () => ''
  const audit = typeof options.audit === 'function' ? options.audit : () => {}
  const state = PASSIVE_STATE

  const log = (dataDir, entry) => {
    try {
      // B-03：shadow 只记「算过」，on 才记「注入」；两者必须可区分，否则注入率永远算不清。
      logUsage(dataDir, { tool: 'passive-recall', event: entry.mode === 'on' ? 'inject' : 'shadow', ...entry }, {
        enabled: config.usageLog !== false,
        maxBytes: config.usageLogMaxBytes,
        config,
      })
    } catch {
      // 记账失败不影响注入。
    }
  }

  const listener = async (...args) => {
    const next = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
    if (next === null) return undefined
    const payload = args[0] !== null && typeof args[0] === 'object' ? args[0] : {}
    const decision = await next()
    const startedAt = Date.now()
    try {
      const mode = normalizePassiveMode(config.passiveRecall)
      if (mode === 'off') return decision
      if (decision === null || typeof decision !== 'object' || decision.kind === 'reject') return decision

      const agent = payload.agent !== null && typeof payload.agent === 'object' ? payload.agent : null
      const session = agent !== null && agent.session !== null && typeof agent.session === 'object' ? agent.session : null
      const sessionId = agent !== null && typeof agent.id === 'string' && agent.id !== ''
        ? agent.id
        : (session !== null && typeof session.id === 'string' ? session.id : '')
      const workspaceKey = workspaceKeyFromContextOf(session, payload) || workspaceKeyFromContextOf(null, { agent, messages: payload.messages, turn: payload.turn })
      const scanned = latestUserIntentsOf(session, { limit: 2 })
      const batch = userTextsOfBatch(payload.messages)
      const seen = new Set(batch.map(normalizeIntentKey))
      const intents = [...batch, ...scanned.filter((text) => !seen.has(normalizeIntentKey(text)))].slice(0, 2)
      const intent = intents[0] || ''
      // 0.53 修复：pre-step payload 若直接带回合号优先用它（同回合冷却更准），取不到再扫会话事件。
      const payloadTurn = Number(payload.turn)
      const turn = Number.isInteger(payloadTurn) && payloadTurn > 0 ? payloadTurn : latestTurnOf(session)
      const entryState = sessionStateOf(state, sessionId)
      const cooldown = clampInt(config.passiveRecallCooldownTurns, DEFAULT_COOLDOWN_TURNS, 0, 20)
      const sameTurn = turn !== null && entryState.lastAttemptTurn === turn
      if (sameTurn && cooldown > 0) {
        log(String(dataDirOf() || ''), {
          mode,
          sessionId,
          turn,
          ids: [],
          scores: [],
          chars: 0,
          latencyMs: Date.now() - startedAt,
          skipped: 'repeat',
          fingerprint: '',
        })
        return decision
      }
      entryState.lastAttemptTurn = turn

      const dataDir = String(dataDirOf() || '')
      const built = buildPassiveCandidates({
        dataDir,
        intent,
        extraTexts: intents.slice(1),
        config,
        workspaceKey,
        sessionId,
        excludeExperienceIds: entryState.seenExperienceIds,
        excludeMemoryNodeIds: entryState.seenMemoryNodeIds,
      })
      const memorySelected = Array.isArray(built.memory && built.memory.items) && built.memory.items.length > 0
        ? selectPassiveMemory(built.memory, config)
        : { text: '', items: [], rejected: [] }
      const experienceSelected = built.items.length === 0
        ? { text: '', items: [], rejected: [] }
        : selectPassiveItems(built, config)
      const text = [memorySelected.text, experienceSelected.text].filter((part) => part !== '').join('\n\n')
      const chars = Array.from(text).length
      const ids = experienceSelected.items.map((item) => item.id).filter((id) => id !== '')
      const memoryIds = memorySelected.items.map((item) => item.nodeId).filter((id) => id !== '')
      const allRejected = mergeRejected([built.rejected, memorySelected.rejected, experienceSelected.rejected])
      const REJECTED_LOG_LIMIT = 20
      // P2-5 冷启动：默认 shadow 只观察（记录 coldStart 判定，不改输出）；显式 on 时新库窗口内强制只记账不注入。
      let librarySize = null
      try {
        const lib = readStore(dataDir)
        librarySize = Array.isArray(lib && lib.experiences) ? lib.experiences.length : 0
      } catch {
        librarySize = null
      }
      const cold = config.coldStart === undefined
        ? null
        : coldStartDecision({ config, librarySize, turn: Number.isInteger(turn) ? turn : null, confidence: null })
      const forcedColdShadow = Boolean(cold && cold.mode === 'on' && cold.active)
      const effectiveMode = forcedColdShadow ? 'shadow' : mode
      const estimateProvider = typeof config.provider === 'string' && config.provider !== '' ? config.provider
        : (typeof config.llmProvider === 'string' && config.llmProvider !== '' ? config.llmProvider : '')
      const estimateModel = typeof config.model === 'string' && config.model !== '' ? config.model
        : (typeof config.llmModel === 'string' && config.llmModel !== '' ? config.llmModel : '')
      const baseEntry = {
        mode: effectiveMode,
        sessionId,
        turn,
        ids,
        scores: experienceSelected.items.map((item) => item.score),
        similarities: experienceSelected.items.map((item) => round4(item.similarity)),
        outcomes: experienceSelected.items.map((item) => item.outcome === undefined ? null : item.outcome),
        memoryIds,
        memorySimilarities: memorySelected.items.map((item) => round4(item.score)),
        topSimilarity: round4(built.topSimilarity),
        topMemorySimilarity: round4(built.memory && built.memory.topSimilarity),
        chars,
        latencyMs: Date.now() - startedAt,
        // B-02 取证：记下判定用的查询与变体数，下轮才能回放「为什么没注入」。
        query: clipText(intent, 120),
        variants: Number(built.variantCount) || 1,
        rejected: allRejected.slice(0, REJECTED_LOG_LIMIT),
        rejectedTotal: allRejected.length,
        estimatedTokens: tokenEstimateOf(text),
        ...(estimateProvider !== '' ? { provider: estimateProvider } : {}),
        ...(estimateModel !== '' ? { model: estimateModel } : {}),
        ...(cold ? { coldStart: { mode: cold.mode, active: cold.active, reason: cold.reason, turns: config.coldStartTurns === undefined ? null : config.coldStartTurns } } : {}),
        // P1 治理账本：off 不记；shadow 记分布与「若强制会滤掉多少」，不改变注入。
        ...(built.governance && typeof built.governance === 'object' ? { governance: built.governance } : {}),
        ...(built.scope && typeof built.scope === 'object' ? { scope: built.scope } : {}),
      }
      if (ids.length === 0 && memoryIds.length === 0) {
        const hasSeen = allRejected.some((row) => row.reason === 'seen')
        const skipped = hasSeen
          ? 'repeat'
          : (allRejected.some((row) => row.reason === 'over-budget')
            ? 'over-budget'
            : (built.skipped || (built.memory && built.memory.skipped) || 'empty'))
        log(dataDir, { ...baseEntry, skipped, fingerprint: '' })
        return decision
      }

      const fingerprint = fingerprintOf(intent, [
        ...ids,
        ...memoryIds.map((id) => 'mem:' + id),
      ])
      if (entryState.fingerprints.has(fingerprint)) {
        log(dataDir, { ...baseEntry, skipped: 'repeat', fingerprint })
        return decision
      }
      if (effectiveMode === 'shadow') {
        log(dataDir, { ...baseEntry, skipped: forcedColdShadow ? 'cold-start' : null, fingerprint })
        return decision
      }

      if (text === '') {
        log(dataDir, { ...baseEntry, skipped: 'empty', fingerprint })
        return decision
      }
      const message = {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text }],
        source: {
          kind: PASSIVE_KIND,
          form: PASSIVE_FORM,
          mode: effectiveMode,
          ids,
          memoryIds,
          chars: Array.from(text).length,
          fingerprint,
        },
      }
      if (!applyPassiveMessage(decision, message)) {
        log(dataDir, { ...baseEntry, skipped: 'error', fingerprint })
        return decision
      }
      rememberFingerprint(entryState, fingerprint)
      for (const id of ids) rememberSeenId(entryState.seenExperienceIds, id)
      for (const id of memoryIds) rememberSeenId(entryState.seenMemoryNodeIds, id)
      entryState.lastInjectTurn = turn
      // B-03：真正进了上下文的经验才算「被提取」；只发一条 id 给账本，其余照旧。
      try {
        bumpRetrievals(dataDir, experienceSelected.items.flatMap((item) => [item.id, ...(Array.isArray(item.ids) ? item.ids : [])]))
      } catch {
        // 计数失败不影响注入。
      }
      log(dataDir, { ...baseEntry, chars: Array.from(text).length, skipped: null, fingerprint })
      return decision
    } catch (error) {
      try {
        audit('passive-recall: ' + (error && error.message ? error.message : String(error)))
      } catch {
        // 审计失败也不影响整轮。
      }
      return decision
    }
  }

  // P2-3：host 会话生命周期。仅 on 真正注入后才记 seen/fingerprints，所以 shadow 下重置不影响输出；
  // 成功的压缩（compaction/end 无 error）清空本会话去重状态，session/disposed 删除本会话条目。
  const lifecycleListener = (...args) => {
    try {
      const first = args[0]
      const second = args[1]
      if (second === undefined && first !== null && typeof first === 'object') {
        // 兼容单参事件 { type, ... } 与宿主包装 { session, event }。
        if (typeof first.type === 'string' || (first.event !== null && typeof first.event === 'object')) {
          return onSessionLifecycle(state, first)
        }
        return false
      }
      return onSessionLifecycle(state, second, first)
    } catch {
      return false
    }
  }
  return {
    listener,
    lifecycleListener,
    register(target) {
      if (target === null || target === undefined || typeof target.on !== 'function') return () => {}
      const offStep = target.on('agent/pre-step', listener)
      let offLifecycle = null
      try {
        offLifecycle = target.on('session/event', lifecycleListener)
      } catch {
        // 旧宿主不认识该事件名时至少保留 pre-step 钩子。
        offLifecycle = null
      }
      return () => {
        try { if (typeof offStep === 'function') offStep() } catch { /* ignore */ }
        try { if (typeof offLifecycle === 'function') offLifecycle() } catch { /* ignore */ }
      }
    },
  }
}
