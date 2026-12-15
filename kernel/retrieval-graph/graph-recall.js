/**
 * 图召回适配层（P4，计划书 §5）。
 *
 * 职责：只在 <dataDir>/gam/graph 有数据时用无锁只读句柄跑图检索，
 * 把原子节点映射回 engram_recall 的历史回执形状；图空、坏、无经验节点时返回 null，
 * 由 kernel/tools.js 落回既有排序路径。
 *
 * 读路径不写图、不写经验库；mark 与 usage 由 tools.js 在经验锁内完成。
 */
import { existsSync } from 'node:fs'
import path from 'node:path'

import { openGraphStore } from '../graph/graph-store.js'
import { openPageStore } from '../event/page-store.js'
import { governanceViewOf, normalizeGovernanceMode, scopeEligibilityOf } from '../memory-governance.js'
import { lexicalScore, retrieveGraph, retrieveGraphWithModels, tokenizeGraphText } from './retriever.js'

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000
}

export function graphRootOf(dataDir) {
  return path.join(String(dataDir || ''), 'gam')
}

export function hasGraphData(dataDir) {
  try {
    return existsSync(path.join(graphRootOf(dataDir), 'graph', 'nodes.jsonl'))
  } catch {
    return false
  }
}

function openReader(dataDir) {
  if (!hasGraphData(dataDir)) return null
  try {
    return openGraphStore({ root: graphRootOf(dataDir), lock: false })
  } catch {
    return null
  }
}

function openPages(dataDir) {
  const root = graphRootOf(dataDir)
  if (!existsSync(path.join(root, 'pages'))) return null
  try {
    return openPageStore({ root })
  } catch {
    return null
  }
}

function pageExcerpt(text, query, maxChars = 600) {
  const value = String(text || '').replace(/\s+/gu, ' ').trim()
  if (value === '') return ''
  const needle = String(query || '').trim().toLowerCase()
  let index = needle === '' ? -1 : value.toLowerCase().indexOf(needle)
  if (index < 0 && needle.length > 2) index = value.toLowerCase().indexOf(needle.slice(0, 2))
  const start = index > 120 ? index - 120 : 0
  const out = value.slice(start, start + maxChars)
  return (start > 0 ? '…' : '') + out + (start + maxChars < value.length ? '…' : '')
}

function experienceOfNode(node) {
  const attributes = node && node.attributes && typeof node.attributes === 'object' ? node.attributes : {}
  const id = attributes.experienceId === undefined || attributes.experienceId === null
    ? ''
    : String(attributes.experienceId)
  if (id === '') return null
  return {
    id,
    intent: typeof attributes.intent === 'string' ? attributes.intent : '',
    action: typeof attributes.action === 'string' ? attributes.action : '',
    outcome: typeof attributes.outcome === 'string' ? attributes.outcome : undefined,
    G: Number.isFinite(Number(attributes.G)) ? Number(attributes.G) : 0,
    typeName: typeof attributes.typeName === 'string' ? attributes.typeName : undefined,
    family: typeof attributes.family === 'string' ? attributes.family : undefined,
    tags: Array.isArray(attributes.tags) ? attributes.tags : undefined,
    ...(attributes.governance !== null && typeof attributes.governance === 'object' && !Array.isArray(attributes.governance)
      ? { governance: attributes.governance }
      : {}),
  }
}

function envListOf(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim().toLowerCase()).filter((item) => item !== '')
  const single = value === undefined || value === null ? '' : String(value).trim().toLowerCase()
  return single === '' ? [] : [single]
}

function looseEqual(left, right) {
  if (left === right) return true
  return left.length >= 2 && right.length >= 2 && (left.includes(right) || right.includes(left))
}

/**
 * I4：同一主题只给 env 最匹配的一条；返回 0=match / 1=unscoped / 2=partial / 3=mismatch。
 * 契约（settings.config 的 currentModel/currentTool/currentEnvironment）缺维度时按 partial 处理。
 */
function envRankOf(entry, currentEnv) {
  const env = entry && entry.env && typeof entry.env === 'object' ? entry.env : {}
  const models = envListOf(env.models)
  const tools = envListOf(env.tools)
  const environment = String(env.environment || '').trim().toLowerCase()
  if (models.length === 0 && tools.length === 0 && environment === '') return 1
  const cur = currentEnv && typeof currentEnv === 'object' ? currentEnv : {}
  const curModels = envListOf(cur.models !== undefined ? cur.models : cur.model)
  const curTools = envListOf(cur.tools !== undefined ? cur.tools : cur.tool)
  const curEnvironment = String(cur.environment || '').trim().toLowerCase()
  let partial = false
  if (models.length > 0) {
    if (curModels.length === 0) partial = true
    else if (!models.some((item) => curModels.some((other) => looseEqual(item, other)))) return 3
  }
  if (tools.length > 0) {
    if (curTools.length === 0) partial = true
    else if (!tools.some((item) => curTools.some((other) => looseEqual(item, other)))) return 3
  }
  if (environment !== '') {
    if (curEnvironment === '') partial = true
    else if (!looseEqual(environment, curEnvironment)) return 3
  }
  return partial ? 2 : 0
}

/**
 * 渐进式披露 T1：从主题节点的 attributes.procedural 组一张技能卡。
 * 卡片只带「叫什么、什么时候用、怎么取正文」，不含正文；上限 skillCardChars（默认 240）。
 */
export function buildSkillCard(result, options = {}) {
  const themes = Array.isArray(result && result.themes) ? result.themes : []
  if (themes.length === 0) return null
  const cfg = options.skillCard && typeof options.skillCard === 'object' ? options.skillCard : {}
  if (cfg.enabled === false) return null
  const maxChars = Math.max(120, Math.trunc(Number(cfg.chars) || 240))
  const maxVariants = Math.max(1, Math.trunc(Number(cfg.max) || 1))
  const themeFloor = Number.isFinite(Number(cfg.themeScore)) ? Number(cfg.themeScore) : 0.28
  const currentEnv = cfg.currentEnv && typeof cfg.currentEnv === 'object' ? cfg.currentEnv : null
  const tokens = tokenizeGraphText(String(options.intent || ''))
  const rows = []
  for (const theme of themes) {
    const themeScore = Number(theme && theme.score) || 0
    if (themeScore < themeFloor) continue
    const node = theme && theme.node ? theme.node : null
    const attributes = node && node.attributes && typeof node.attributes === 'object' ? node.attributes : {}
    const entries = Array.isArray(attributes.procedural) ? attributes.procedural : []
    for (const entry of entries) {
      if (entry === null || typeof entry !== 'object') continue
      const slug = String(entry.slug || '').trim()
      if (slug === '') continue
      const envRank = envRankOf(entry, currentEnv)
      if (envRank === 3) continue
      const lexical = tokens.size === 0 ? 0 : lexicalScore(tokens, { title: slug + ' ' + String(entry.oneLiner || '') + ' ' + String(entry.trigger || ''), statement: '' })
      rows.push({
        entry: entry,
        slug: slug,
        themeId: String(theme.nodeId || ''),
        themeTitle: String(theme.title || ''),
        themeScore: themeScore,
        envRank: envRank,
        conf: Number(entry.conf) || 0,
        lexical: lexical,
      })
    }
  }
  if (rows.length === 0) return null
  rows.sort((left, right) => left.envRank - right.envRank
    || right.conf - left.conf
    || right.lexical - left.lexical
    || right.themeScore - left.themeScore
    || left.slug.localeCompare(right.slug))
  const best = rows.slice(0, maxVariants)
  // 「+N 变体」= 同一主题里除给卡这条以外的其余 payload（env 已过滤）；即便只出 1 张卡也要提示。
  const otherCount = rows.filter((row) => row.themeId === best[0].themeId && row.slug !== best[0].slug).length
  const variants = Math.max(0, otherCount)
  const entry = best[0]
  const suffix = variants > 0 ? ' +' + variants + ' 变体' : ''
  const head = '技能卡｜' + entry.slug + '：'
  const triggerOpen = '（触发：'
  const triggerClose = '）'
  const anchor = '[锚点 ' + entry.themeTitle + '｜展开：engram_recall({skill:"' + entry.slug + '",load:true})]'
  let oneLiner = String(entry.entry.oneLiner || '').trim()
  let trigger = String(entry.entry.trigger || '').trim()
  const overhead = (head + triggerOpen + triggerClose + anchor + suffix).length
  let room = maxChars - overhead
  if (trigger !== '') {
    const keepTrigger = Math.max(0, Math.min(trigger.length, Math.floor(room / 2)))
    trigger = trigger.slice(0, keepTrigger)
    room -= trigger.length
  }
  if (oneLiner !== '') oneLiner = oneLiner.slice(0, Math.max(0, room))
  let text = head + oneLiner + (trigger === '' ? '（触发：未注明）' : triggerOpen + trigger + triggerClose) + anchor + suffix
  if (text.length > maxChars) text = text.slice(0, Math.max(0, maxChars - 1)) + '…'
  return {
    text: text,
    slug: entry.slug,
    themeId: entry.themeId,
    themeTitle: entry.themeTitle,
    themeScore: round4(entry.themeScore),
    conf: entry.conf,
    variantOf: entry.entry.variantOf === undefined ? null : entry.entry.variantOf,
    variants: variants,
    envRank: entry.envRank,
    chars: text.length,
  }
}

/**
 * 把 retrieveGraph 的节点结果转成 engram_recall 回执。
 * 经验节点 → candidates（保持原契约）；会话节点（无 experienceId）→ memories，
 * 只带摘要与原文摘录，不参与 mark/feedback。两类都为空时返回 null（交给 legacy）。
 */
export function buildGraphPayload(result, options = {}) {
  const intent = String(options.intent || '')
  const limit = Math.max(1, Math.min(8, Math.trunc(Number(options.limit) || 3)))
  const memoryLimit = Math.max(1, Math.min(50, Math.trunc(Number(options.memoryLimit) || 3)))
  // P1 读侧：只有显式 on 才附治理视图；shadow/off 的回执结构与旧版逐字段一致。
  const governanceOn = normalizeGovernanceMode(options.governanceMode) === 'on'
  // P2 作用域隔离：独立于 trustGovernance；只有 on 才过滤，shadow/off 不改回执。
  const scopeMode = normalizeGovernanceMode(options.scopeIsolation)
  const scopeOn = scopeMode === 'on'
  const includeCrossScope = options.includeCrossScope === true
  const needGovernance = governanceOn || scopeOn
  const scopeContext = {
    workspaceKey: typeof options.workspaceKey === 'string' ? options.workspaceKey : '',
    sessionId: typeof options.sessionId === 'string' ? options.sessionId : '',
  }
  const scopeTally = { mode: scopeMode, total: 0, eligible: 0, wouldFilter: 0, byReason: {} }
  const scopeVerdictOf = (input) => {
    if (scopeMode === 'off') return null
    const verdict = scopeEligibilityOf(input, { mode: 'on', ...scopeContext })
    scopeTally.total += 1
    if (verdict.eligible) scopeTally.eligible += 1
    else {
      scopeTally.wouldFilter += 1
      scopeTally.byReason[verdict.reason] = (scopeTally.byReason[verdict.reason] || 0) + 1
    }
    return verdict
  }
  let scopeFilteredOut = 0
  // 主动召回维持 500 字摘要上限；被动注入可传 null 取完整摘要，先过质量闸门再由渲染层按句取舍。
  const summaryMaxChars = options.summaryMaxChars === null || options.summaryMaxChars === Infinity
    ? null
    : (Number.isFinite(Number(options.summaryMaxChars))
      ? Math.max(0, Math.trunc(Number(options.summaryMaxChars)))
      : 500)
  const query = String(options.query || intent)
  const pages = options.pages || null
  const candidates = []
  const memories = []
  const seen = new Set()
  const seenMemories = new Set()
  const hits = Array.isArray(result && result.candidates) ? result.candidates : []
  for (const hit of hits) {
    const node = hit.node || {}
    const row = experienceOfNode(node)
    if (row !== null) {
      const scopeVerdict = scopeVerdictOf(node)
      if (scopeOn && !includeCrossScope && scopeVerdict !== null && !scopeVerdict.eligible) {
        scopeFilteredOut += 1
        continue
      }
      if (seen.has(row.id)) continue
      seen.add(row.id)
      if (candidates.length >= limit) continue
      const statement = typeof node.statement === 'string' ? node.statement : ''
      const action = row.action !== '' ? row.action : (typeof node.title === 'string' ? node.title : statement)
      const governance = needGovernance ? governanceViewOf(node) : null
      if (governance !== null && scopeOn && scopeVerdict !== null) governance.crossScope = scopeVerdict.eligible !== true
      const evidenceRow = { ...row }
      if (governance === null) delete evidenceRow.governance
      else evidenceRow.governance = governance
      candidates.push({
        action,
        advantage: row.G,
        support: 1,
        mean_similarity: round4(hit.score),
        ...(row.typeName === undefined ? {} : { typeName: row.typeName }),
        ...(governance === null ? {} : { governance }),
        freshness: round4(hit.recency),
        evidence: [{
          ...evidenceRow,
          similarity: round4(hit.score),
        }],
        graph: {
          nodeId: hit.nodeId,
          granularity: node.granularity,
          score: round4(hit.score),
          depth: hit.depth,
          via: hit.via,
          roleFactor: round4(hit.roleFactor),
          confFactor: round4(hit.confFactor),
        },
      })
      continue
    }
    if (memories.length >= memoryLimit) continue
    const attributes = node.attributes && typeof node.attributes === 'object' ? node.attributes : {}
    const sessionId = attributes.sessionId === undefined || attributes.sessionId === null ? '' : String(attributes.sessionId)
    const pageId = attributes.pageId === undefined || attributes.pageId === null ? '' : String(attributes.pageId)
    if (sessionId === '' && pageId === '') continue
    if (seenMemories.has(hit.nodeId)) continue
    seenMemories.add(hit.nodeId)
    const scopeVerdict = scopeVerdictOf(node)
    if (scopeOn && !includeCrossScope && scopeVerdict !== null && !scopeVerdict.eligible) {
      scopeFilteredOut += 1
      continue
    }
    let page = null
    if (pageId !== '' && pages !== null && typeof pages.get === 'function') {
      try { page = pages.get(pageId) } catch { page = null }
    }
    const pageSession = page && page.sessionId !== undefined && page.sessionId !== null ? String(page.sessionId) : ''
    const finalSession = sessionId !== '' ? sessionId : pageSession
    const pageSeqFrom = page && Number.isFinite(Number(page.seqFrom)) ? Number(page.seqFrom) : null
    const pageSeqTo = page && Number.isFinite(Number(page.seqTo)) ? Number(page.seqTo) : null
    const attrSeqFrom = Number.isFinite(Number(attributes.startSeq)) ? Number(attributes.startSeq) : null
    const attrSeqTo = Number.isFinite(Number(attributes.endSeq)) ? Number(attributes.endSeq) : null
    const seqFrom = pageSeqFrom === null ? attrSeqFrom : pageSeqFrom
    const seqTo = pageSeqTo === null ? attrSeqTo : pageSeqTo
    const summary = String(node.statement || node.cSum || node.title || '').trim()
    const excerptNeedle = String(node.statement || node.cSum || node.title || query)
    const excerpt = page && typeof page.text === 'string' ? pageExcerpt(page.text, excerptNeedle) : ''
    const memoryGovernance = needGovernance ? governanceViewOf(node) : null
    if (memoryGovernance !== null && scopeOn && scopeVerdict !== null) memoryGovernance.crossScope = scopeVerdict.eligible !== true
    memories.push({
      nodeId: hit.nodeId,
      granularity: node.granularity,
      kind: node.kind,
      ...(memoryGovernance === null ? {} : { governance: memoryGovernance }),
      summary: summaryMaxChars === null ? summary : summary.slice(0, summaryMaxChars),
      score: round4(hit.score),
      ...(finalSession === '' ? {} : { sessionId: finalSession }),
      ...(pageId === '' ? {} : { pageId }),
      ...(page ? {
        excerpt,
        pageChars: page.text.length,
        ...(seqFrom === null ? {} : { seqFrom }),
        ...(seqTo === null ? {} : { seqTo }),
        ...(page.createdAt ? { createdAt: String(page.createdAt) } : {}),
      } : (pageId === '' ? {} : { raw_unavailable: true })),
    })
  }
  const skillCard = buildSkillCard(result, {
    intent,
    skillCard: options.skillCard,
    currentEnv: options.currentEnv,
  })
  // 经验/记忆都空但主题上有技能卡时，仍然算命中（否则「巩固出的技能」永远出不来）。
  // 作用域 on 过滤掉全部命中时返回空回执（而不是 null 落回旧排序绕过过滤）。
  if (candidates.length === 0 && memories.length === 0 && skillCard === null && scopeFilteredOut === 0) return null
  if (options.scopeStats && typeof options.scopeStats === 'object' && scopeMode !== 'off') {
    try { Object.assign(options.scopeStats, scopeTally, { byReason: { ...scopeTally.byReason } }) } catch { /* 记账失败不影响召回 */ }
  }
  const topSimilarity = candidates.length > 0 ? candidates[0].mean_similarity : (memories.length > 0 ? memories[0].score : 0)
  const hasMemories = memories.length > 0
  return {
    intent,
    mode: candidates.length === 0 ? (hasMemories || scopeFilteredOut === 0 ? 'graph-memory' : 'graph') : 'graph',
    rankMode: 'graph',
    degenerate: false,
    weak: false,
    topSimilarity,
    note: candidates.length > 0 && hasMemories
      ? '图检索：经验节点回 candidates；会话节点回 memories（主题/原子摘要+原文摘录），memories 不可 mark/feedback。'
      : hasMemories
        ? '图检索：只命中会话原文记忆（主题/原子），memories 给出摘要与原文摘录；本轮没有经验节点。'
        : '图检索：主题锚定→一阶扩展→E_cross 下钻→β 时间/角色/置信度；只回原话对应的经验节点。',
    candidates,
    ...(hasMemories ? { memories } : {}),
    ...(skillCard === null ? {} : {
      skillCard,
      skillNote: 'skillCard 来自主题节点的 procedural 载荷（每轮最多一张）；正文用 engram_recall({skill,load:true}) 取。',
    }),
    recent: [],
    consolidated: false,
    neighbor_count: hits.length,
    V: seen.size,
    graph: {
      stats: result.stats || null,
      rerank: options.rerank || 'none',
    },
    ...(scopeOn ? { scope: { mode: 'on', enforced: true, includeCrossScope, filtered: scopeFilteredOut } } : {}),
  }
}

function runWithReader(dataDir, callback) {
  const graph = openReader(dataDir)
  if (graph === null) return null
  let pages = null
  try { pages = openPages(dataDir) } catch { pages = null }
  try {
    return callback(graph, pages)
  } finally {
    try { graph.close() } catch { /* 只读句柄关失败不拖垮召回 */ }
  }
}

export function graphRecallSync(options = {}) {
  const dataDir = options.dataDir
  const intent = String(options.intent || '')
  return runWithReader(dataDir, (graph, pages) => {
    const result = retrieveGraph({ graph, query: intent, now: options.now })
    return buildGraphPayload(result, {
      intent,
      query: intent,
      limit: options.limit,
      memoryLimit: options.memoryLimit,
      summaryMaxChars: options.summaryMaxChars,
      pages,
      skillCard: options.skillCard,
      currentEnv: options.currentEnv,
      governanceMode: options.governanceMode,
      scopeIsolation: options.scopeIsolation,
      workspaceKey: options.workspaceKey,
      sessionId: options.sessionId,
      includeCrossScope: options.includeCrossScope,
      scopeStats: options.scopeStats,
    })
  })
}

export async function graphRecallWithModels(options = {}) {
  const dataDir = options.dataDir
  const intent = String(options.intent || '')
  const graph = openReader(dataDir)
  if (graph === null) return null
  let pages = null
  try { pages = openPages(dataDir) } catch { pages = null }
  try {
    const result = await retrieveGraphWithModels({ graph, query: intent, now: options.now, models: options.models })
    return buildGraphPayload(result, {
      intent,
      query: intent,
      limit: options.limit,
      memoryLimit: options.memoryLimit,
      summaryMaxChars: options.summaryMaxChars,
      pages,
      skillCard: options.skillCard,
      currentEnv: options.currentEnv,
      governanceMode: options.governanceMode,
      scopeIsolation: options.scopeIsolation,
      workspaceKey: options.workspaceKey,
      sessionId: options.sessionId,
      includeCrossScope: options.includeCrossScope,
      scopeStats: options.scopeStats,
      rerank: result.rerank === 'cross-encoder' ? 'cross-encoder' : (result.modelFallback === true ? 'fallback' : 'none'),
    })
  } catch {
    return null
  } finally {
    try { graph.close() } catch { /* 只读句柄关失败不拖垮召回 */ }
  }
}

export default graphRecallSync
