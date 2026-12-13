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

function clipText(text, limit) {
  const chars = Array.from(String(text === undefined || text === null ? '' : text).replace(/[\r\n\u2028\u2029\u0085]/gu, ' '))
  const max = Math.max(0, Math.trunc(Number(limit) || 0))
  if (chars.length <= max) return chars.join('')
  if (max <= 1) return chars.slice(0, max).join('')
  return chars.slice(0, max - 1).join('') + '…'
}

/** 记忆注入开关：默认 on；只认显式 off/false/0。 */
export function isPassiveMemoryOff(value) {
  if (value === false) return true
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  return text === 'off' || text === 'false' || text === '0'
}

/**
 * 取图里的记忆摘要（主题与原子都算），按分数过阀后最多 limit 条。纯读，不写盘。
 * @returns {{items: Array, skipped: string|null, maxChars: number, topSimilarity: number}}
 */
export function buildPassiveMemory(options = {}) {
  const dataDir = String(options.dataDir || '')
  const intent = String(options.intent === undefined || options.intent === null ? '' : options.intent).trim()
  const config = options.config !== null && typeof options.config === 'object' ? options.config : {}
  const maxChars = clampInt(config.passiveRecallMemoryMaxChars, options.maxChars !== undefined ? options.maxChars : DEFAULT_MAX_CHARS, 120, 1200)
  const limit = clampInt(options.limit !== undefined ? options.limit : config.passiveRecallMemoryLimit, DEFAULT_LIMIT, 1, 4)
  const minScore = clampNumber(config.passiveRecallMemoryMinScore, DEFAULT_MIN_SCORE, 0, 1)
  const empty = (skipped) => ({ items: [], skipped, maxChars, topSimilarity: 0 })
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
      memoryLimit: limit + 2,
    })
  } catch {
    return empty('error')
  }
  const rows = Array.isArray(payload && payload.memories) ? payload.memories : []
  const topSimilarity = rows.length > 0 ? round4(rows[0].score) : 0
  const items = []
  const seen = new Set()
  for (const row of rows) {
    if (items.length >= limit) break
    const score = Number(row && row.score) || 0
    if (score < minScore) continue
    const summary = String(row.summary === undefined || row.summary === null ? '' : row.summary).replace(/\s+/gu, ' ').trim()
    if (summary === '') continue
    const dedupeKey = summary.slice(0, 40)
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    items.push({
      nodeId: String(row.nodeId || ''),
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
    skipped: items.length > 0 ? null : (rows.length > 0 ? 'low-score' : 'empty'),
    maxChars,
    topSimilarity,
  }
}

/** 渲染记忆卡：一句头 + 每条一行摘要，按 maxChars 硬截。 */
export function renderPassiveMemory(result, config = {}) {
  const items = Array.isArray(result && result.items) ? result.items : []
  if (items.length === 0) return ''
  const maxChars = clampInt(
    result && result.maxChars !== undefined ? result.maxChars : config.passiveRecallMemoryMaxChars,
    DEFAULT_MAX_CHARS,
    120,
    1200,
  )
  const lines = ['【忆痕·记忆提醒】与当前请求相关的历史记忆（自动检索，仅供参考）：']
  items.forEach((item, index) => {
    lines.push((index + 1) + '. ' + clipText(item.summary, 150))
  })
  return clipText(lines.join('\n'), maxChars)
}

export default buildPassiveMemory
