/**
 * GAM 记忆被动注入（0.59.0）：pre-step 时从图里取「与当前请求相关的主题/原子记忆」，
 * 渲染成一张短记忆卡，和被动召回的经验提醒同一条消息送出。
 *
 * 边界（与 GAM 计划书一致）：
 * - 只读 gam/graph，不写图、不建向量库、不改经验库；
 * - 图缺数据 / 分数不够 / 任何异常都静默跳过，绝不让 pre-step 失败；
 * - 只给摘要（主题 cSum 或原子 statement），原文仍留在 L0，需要时由 engram_recall 取。
 */
import { graphRecallSync, hasGraphData } from './retrieval-graph/graph-recall.js'
import { qualityReasonOf } from './passive-quality.js'
import { selectMemoryPassive } from './passive-render.js'

const DEFAULT_MAX_CHARS = 400
const DEFAULT_LIMIT = 2
const DEFAULT_MIN_SCORE = 0.4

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

/** 记忆注入开关：默认 on；只认显式 off/false/0。 */
export function isPassiveMemoryOff(value) {
  if (value === false) return true
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  return text === 'off' || text === 'false' || text === '0'
}

/**
 * 取图里的记忆摘要（主题与原子都算），按分数过阀后最多 limit 条。纯读，不写盘。
 * @returns {{items: Array, skipped: string|null, maxChars: number, topSimilarity: number, rejected: Array, rejectedTotal: number}}
 */
export function buildPassiveMemory(options = {}) {
  const dataDir = String(options.dataDir || '')
  const intent = String(options.intent === undefined || options.intent === null ? '' : options.intent).trim()
  const config = options.config !== null && typeof options.config === 'object' ? options.config : {}
  const maxChars = clampInt(config.passiveRecallMemoryMaxChars, options.maxChars !== undefined ? options.maxChars : DEFAULT_MAX_CHARS, 120, 1200)
  const limit = clampInt(options.limit !== undefined ? options.limit : config.passiveRecallMemoryLimit, DEFAULT_LIMIT, 1, 4)
  const minScore = clampNumber(config.passiveRecallMemoryMinScore, DEFAULT_MIN_SCORE, 0, 1)
  const rawExcluded = options.excludeNodeIds !== undefined ? options.excludeNodeIds : options.excludeMemoryNodeIds
  const excludedNodeIds = rawExcluded instanceof Set
    ? rawExcluded
    : new Set(Array.isArray(rawExcluded) ? rawExcluded.map(String) : [])
  const empty = (skipped) => ({ items: [], skipped, maxChars, topSimilarity: 0, rejected: [], rejectedTotal: 0 })
  if (isPassiveMemoryOff(config.passiveRecallMemory)) return empty('off')
  if (intent === '') return empty('empty')
  if (dataDir === '') return empty('error')
  if (!hasGraphData(dataDir)) return empty('no-graph')

  let payload = null
  try {
    payload = graphRecallSync({
      dataDir,
      intent,
      now: options.now,
      limit: 1,
      memoryLimit: limit + 8,
      summaryMaxChars: null,
    })
  } catch {
    return empty('error')
  }
  const rows = Array.isArray(payload && payload.memories) ? payload.memories : []
  let topSimilarity = 0
  for (const row of rows) {
    topSimilarity = Math.max(topSimilarity, round4(row && row.score))
  }
  const items = []
  const rejected = []
  const seen = new Set()
  for (const row of rows) {
    if (items.length >= limit) break
    const nodeId = String(row && row.nodeId ? row.nodeId : '')
    if (nodeId !== '' && excludedNodeIds.has(nodeId)) {
      rejected.push({ kind: 'memory', id: nodeId, reason: 'seen' })
      continue
    }
    const score = Number(row && row.score) || 0
    if (score < minScore) {
      rejected.push({ kind: 'memory', id: nodeId, reason: 'low-score' })
      continue
    }
    const summary = String(row && row.summary !== undefined && row.summary !== null ? row.summary : '')
      .replace(/\r\n?/gu, '\n')
      .replace(/[^\S\n]+/gu, ' ')
      .replace(/\n+/gu, '\n')
      .trim()
    if (nodeId === '') {
      rejected.push({ kind: 'memory', id: nodeId, reason: 'invalid' })
      continue
    }
    const quality = qualityReasonOf(summary)
    if (quality !== null) {
      rejected.push({ kind: 'memory', id: nodeId, reason: quality })
      continue
    }
    const dedupeKey = summary.slice(0, 40)
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    items.push({
      nodeId,
      summary,
      score: round4(score),
      kind: typeof row.kind === 'string' ? row.kind : '',
      granularity: typeof row.granularity === 'string' ? row.granularity : '',
      ...(Number.isFinite(Number(row.seqFrom)) ? { seqFrom: Number(row.seqFrom) } : {}),
      ...(Number.isFinite(Number(row.seqTo)) ? { seqTo: Number(row.seqTo) } : {}),
    })
  }
  return {
    items,
    skipped: items.length > 0 ? null : (rows.length > 0 && topSimilarity < minScore ? 'low-score' : 'empty'),
    maxChars,
    topSimilarity,
    rejected,
    rejectedTotal: rejected.length,
  }
}

export function selectPassiveMemory(result, config = {}) {
  return selectMemoryPassive(result, config)
}

/** 渲染记忆卡：整条取舍；超预算只保留完整句前缀并标摘要+来源 nodeId。 */
export function renderPassiveMemory(result, config = {}) {
  return selectPassiveMemory(result, config).text
}

export default buildPassiveMemory
