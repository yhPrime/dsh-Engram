/**
 * 被动召回（0.49.0 T1.1–T1.5）：把「模型主动 exp_recall」变成「每轮自动带 1–2 条相关经验」。
 *
 * 设计边界（计划书 §4）：
 * - 只在 `agent/pre-step` 追加一条普通 UserMessage，不碰 system prompt，避免打断宿主缓存；
 * - 只复用 rankExperiences / visibleExperiences 的既有排序，不新增打分公式、不引向量库；
 * - 默认 shadow：算得出、记账、不真正注入；用户确认 3 天无异常后再切 on；
 * - 任何异常只吞到本模块并写审计，绝不让 pre-step 失败拖垮整轮会话。
 */

import { createHash, randomUUID } from 'node:crypto'

import { bumpRetrievals, logUsage, rankExperiences, readStore } from './store.js'
import { readRuntimeEnv } from './settings.js'
import { lifecycleOf } from './retrieval.js'
import { SESSION_CATALOG_KIND } from './skills.js'

/** 注入消息的 source.kind：会话事件扫描时据此跳过自己（与技能目录同一套约定）。 */
export const PASSIVE_KIND = 'engram-passive-recall'
export const PASSIVE_FORM = 'inject'

const VALID_MODES = new Set(['off', 'shadow', 'on'])
const MAX_FINGERPRINTS_PER_SESSION = 80
const DEFAULT_MAX_ITEMS = 2
const DEFAULT_MAX_CHARS = 600
const DEFAULT_MIN_SCORE = 0.2
const DEFAULT_COOLDOWN_TURNS = 1

/** 归一三档开关：未知值一律回落 shadow（宁可少注入，也不静默全开）。 */
export function normalizePassiveMode(value) {
  const mode = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  return VALID_MODES.has(mode) ? mode : 'shadow'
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
  const empty = (skipped) => ({ items: [], skipped, topSimilarity: 0, maxChars })
  if (rawIntent === '') return empty('empty')
  if (dataDir === '') return empty('error')

  let store
  try {
    store = readStore(dataDir)
  } catch {
    return empty('error')
  }
  let ranked
  try {
    ranked = rankExperiences(store, rawIntent, Math.max(8, maxItems * 2), {
      routing: config.routing,
      retrievalMode: config.retrievalMode,
      criticUnknownMode: config.criticUnknownMode,
      current: readRuntimeEnv(config),
      // 主动注入绝不带 mismatch：它默认就被滤掉，这里显式写死避免将来默认值变化。
      includeMismatched: false,
      now,
    })
  } catch {
    return empty('error')
  }

  const candidates = Array.isArray(ranked && ranked.candidates) ? ranked.candidates : []
  const topSimilarity = round4(ranked && ranked.topSimilarity)
  const rowsById = new Map()
  for (const row of Array.isArray(store.experiences) ? store.experiences : []) {
    rowsById.set(String(row.id), row)
  }

  const nowMs = now.getTime()
  const items = []
  for (const candidate of candidates) {
    if (candidate === null || typeof candidate !== 'object') continue
    if (isDeadLifecycle(candidate.lifecycle)) continue
    if (candidate.applicability === 'mismatch') continue
    if (Number(candidate.mean_similarity) < minScore) continue
    const evidence = Array.isArray(candidate.evidence) ? candidate.evidence : []
    const primary = evidence[0] || null
    if (primary === null) continue
    const row = rowsById.get(String(primary.id)) || null
    if (row === null) continue
    const lifecycle = lifecycleOf(row, { now, current: readRuntimeEnv(config) })
    if (isDeadLifecycle(lifecycle)) continue
    if (isExpired(row, nowMs)) continue
    const intent = String(primary.intent === undefined ? '' : primary.intent).trim()
    const action = String(candidate.action === undefined || candidate.action === null ? primary.action : candidate.action).trim()
    if (intent === '' || action === '') continue
    items.push({
      id: String(primary.id),
      ids: evidence.map((entry) => String(entry.id)).filter((id) => id !== ''),
      action,
      intent,
      family: String(candidate.family || row.family || '').trim(),
      outcome: primary.outcome,
      similarity: round4(candidate.mean_similarity),
      score: round4(candidate.rank_score),
      applicability: candidate.applicability || 'unscoped',
      lifecycle,
    })
  }

  const limited = items.slice(0, maxItems)
  return {
    items: limited,
    skipped: skippedReasonOf(limited, candidates, topSimilarity, minScore),
    topSimilarity,
    maxChars,
  }
}

function outcomeLabel(outcome) {
  if (outcome === 'success' || outcome === 'accepted') return '成功'
  if (outcome === 'failed') return '失败'
  if (outcome === 'corrected') return '被纠正'
  if (outcome === 'partial') return '部分成功'
  if (outcome === 'aborted') return '中止'
  return ''
}

/**
 * T1.1 渲染：头部一句话 + 每条形如
 * `1. 【族】场景 → 做法（成功）〔环境部分匹配〕`，按码点硬截到 maxChars。
 */
export function renderPassiveMessage(result, config = {}) {
  const items = Array.isArray(result && result.items) ? result.items : []
  if (items.length === 0) return ''
  const maxChars = clampInt(
    result && result.maxChars !== undefined ? result.maxChars : config.passiveRecallMaxChars,
    DEFAULT_MAX_CHARS,
    120,
    2000,
  )
  const lines = ['【一痕·经验提醒】以下是与当前请求可能相关的历史做法，仅供参考，不必照搬：']
  items.forEach((item, index) => {
    const family = item.family === '' ? '' : '【' + clipText(item.family, 16) + '】'
    const scene = clipText(item.intent, 44)
    const action = clipText(item.action, 80)
    const label = outcomeLabel(item.outcome)
    const partial = item.applicability === 'partial' ? '〔环境部分匹配〕' : ''
    lines.push((index + 1) + '. ' + family + scene + ' → ' + action + (label === '' ? '' : '（' + label + '）') + partial)
  })
  const text = lines.join('\n')
  return clipText(text, maxChars)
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

function nodesOf(session) {
  const nodes = session && session.surface && Array.isArray(session.surface.nodes) ? session.surface.nodes : null
  return nodes
}

/** 从会话可见面倒扫最近一条「真人用户消息」；跳过本插件注入的提醒与技能目录。 */
export function latestUserIntentOf(session, options = {}) {
  const nodes = nodesOf(session)
  if (nodes === null || typeof session.eventAt !== 'function') return ''
  const lookback = clampInt(options.lookback, 200, 1, 2000)
  const scanned = Math.min(nodes.length, lookback)
  for (let offset = 0; offset < scanned; offset += 1) {
    const seq = nodes[nodes.length - 1 - offset]
    let event = null
    try {
      event = session.eventAt(seq)
    } catch {
      event = null
    }
    if (event === null || typeof event !== 'object' || event.type !== 'user/message') continue
    const source = event.data !== null && typeof event.data === 'object' && event.data.source !== null && typeof event.data.source === 'object'
      ? event.data.source
      : {}
    if (source.kind === PASSIVE_KIND || source.kind === SESSION_CATALOG_KIND) continue
    const text = messageTextOf(event)
    if (text !== '') return text
  }
  return ''
}

/** 从会话事件里取当前回合号；宿主的 turn/start 事件带 data.turn。取不到返回 null。 */
export function latestTurnOf(session) {
  const nodes = nodesOf(session)
  if (nodes === null || typeof session.eventAt !== 'function') return null
  const scanned = Math.min(nodes.length, 200)
  for (let offset = 0; offset < scanned; offset += 1) {
    const seq = nodes[nodes.length - 1 - offset]
    let event = null
    try {
      event = session.eventAt(seq)
    } catch {
      event = null
    }
    if (event === null || typeof event !== 'object' || event.type !== 'turn/start') continue
    const turn = Number(event.data && event.data.turn)
    return Number.isInteger(turn) && turn > 0 ? turn : null
  }
  return null
}

/** 指纹：归一后的意图 + 排序后的条目 id。同一轮重复执行时用它防重复注入。 */
function fingerprintOf(intent, ids) {
  const normalizedIntent = String(intent).toLowerCase().replace(/\s+/gu, ' ').trim()
  const normalizedIds = [...ids].map(String).sort().join(',')
  return createHash('sha256').update(normalizedIntent + '\u0000' + normalizedIds).digest('hex').slice(0, 16)
}

function sessionStateOf(state, sessionId) {
  let entry = state.get(sessionId)
  if (entry === undefined) {
    entry = { fingerprints: new Set(), lastInjectTurn: null, lastAttemptTurn: null }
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
      const intent = latestUserIntentOf(session)
      const turn = latestTurnOf(session)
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
      const built = buildPassiveCandidates({ dataDir, intent, config })
      const chars = built.items.length === 0 ? 0 : Array.from(renderPassiveMessage(built, config)).length
      const baseEntry = {
        mode,
        sessionId,
        turn,
        ids: built.items.map((item) => item.id),
        scores: built.items.map((item) => item.score),
        chars,
        latencyMs: Date.now() - startedAt,
      }
      if (built.items.length === 0) {
        log(dataDir, { ...baseEntry, skipped: built.skipped || 'empty', fingerprint: '' })
        return decision
      }

      const fingerprint = fingerprintOf(intent, built.items.map((item) => item.id))
      if (entryState.fingerprints.has(fingerprint)) {
        log(dataDir, { ...baseEntry, skipped: 'repeat', fingerprint })
        return decision
      }
      if (mode === 'shadow') {
        log(dataDir, { ...baseEntry, skipped: null, fingerprint })
        return decision
      }

      const text = renderPassiveMessage(built, config)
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
          mode,
          ids: built.items.map((item) => item.id),
          chars: Array.from(text).length,
          fingerprint,
        },
      }
      if (!applyPassiveMessage(decision, message)) {
        log(dataDir, { ...baseEntry, skipped: 'error', fingerprint })
        return decision
      }
      rememberFingerprint(entryState, fingerprint)
      entryState.lastInjectTurn = turn
      // B-03：真正进了上下文的经验才算「被提取」；只发一条 id 给账本，其余照旧。
      try {
        bumpRetrievals(dataDir, built.items.flatMap((item) => [item.id, ...(Array.isArray(item.ids) ? item.ids : [])]))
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

  return {
    listener,
    register(target) {
      if (target === null || target === undefined || typeof target.on !== 'function') return () => {}
      return target.on('agent/pre-step', listener)
    },
  }
}
