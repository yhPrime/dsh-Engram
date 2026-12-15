/**
 * 被动注入的整条预算与完整句压缩（纯函数）。
 * 不按字段/整卡硬截；只允许整条或完整句前缀 + 摘要标记 + 来源 id。
 */
import { qualityReasonOf } from './passive-quality.js'
import { governanceMetaOf } from './memory-governance.js'

export const EXPERIENCE_HEADER = '【忆痕·经验提醒】以下是与当前请求可能相关的历史做法，仅供参考，不必照搬：'
export const MEMORY_HEADER = '【忆痕·记忆提醒】与当前请求相关的历史记忆（自动检索，仅供参考）：'

const CLOSERS = new Set(['）', ')', '】', ']', '」', '』', '”', '’', '》', '}', '"', "'"])

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(number)))
}

function cpLen(text) {
  return Array.from(text).length
}

function normalizeBreaks(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\r\n?/gu, '\n')
    .replace(/[\u2028\u2029\u0085]/gu, '\n')
}

function fieldForScan(value) {
  return normalizeBreaks(value).trim()
}

function oneLineField(value) {
  return fieldForScan(value).replace(/\n/gu, ' ').trim()
}

/** 句末位置（码点前缀长度）：中文句末与换行无条件切；ASCII 要求后随空白/行尾/闭合符，避开版本号、小数与 ...。 */
export function sentenceEndPositions(text) {
  const chars = Array.from(fieldForScan(text))
  const out = []
  let i = 0
  while (i < chars.length) {
    const ch = chars[i]
    let isEnd = false
    if (ch === '\n' || ch === '。' || ch === '！' || ch === '？' || ch === '；') {
      isEnd = true
    } else if (ch === '.' || ch === '!' || ch === '?' || ch === ';') {
      const prev = i > 0 ? chars[i - 1] : ''
      const next = i + 1 < chars.length ? chars[i + 1] : ''
      if (ch === '.' && (next === '.' || prev === '.')) {
        i += 1
        continue
      }
      if (ch === '.' && /[0-9]/u.test(prev) && /[0-9]/u.test(next)) {
        i += 1
        continue
      }
      if (next === '' || /\s/u.test(next) || CLOSERS.has(next) || '.!?;'.includes(next)) isEnd = true
    }
    if (!isEnd) {
      i += 1
      continue
    }
    let j = i + 1
    while (j < chars.length) {
      const c = chars[j]
      if (CLOSERS.has(c) || '。！？；.!?;'.includes(c)) j += 1
      else break
    }
    out.push(j)
    i = j
  }
  return out
}

/** 可作为完整字段候选的长度：完整句前缀 + 完整原字段。 */
function fieldCuts(scan) {
  const full = cpLen(scan)
  const positions = sentenceEndPositions(scan)
  positions.push(full)
  return { full, positions: [...new Set(positions)].filter((n) => n > 0 && n <= full).sort((a, b) => a - b) }
}

function sliceByScan(scan, length) {
  return Array.from(scan).slice(0, length).join('').replace(/\n/gu, ' ').trim()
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
 * P1：on 模式下条目带治理视图时，生成一行紧凑元信息（来源/范围/观察时间/可信标签）。
 * 没有治理视图（shadow/off 或非治理条目）返回空串，渲染与旧版逐字一致。
 */
function governanceMetaLineOf(raw) {
  const governance = raw && typeof raw === 'object' ? raw.governance : null
  if (governance === null || typeof governance !== 'object') return ''
  if (typeof governance.level !== 'string' && typeof governance.label !== 'string') return ''
  try {
    const meta = governanceMetaOf(governance)
    if (meta === null || typeof meta !== 'object' || typeof meta.line !== 'string' || meta.line.trim() === '') return ''
    return '   〔' + meta.line + '〕'
  } catch {
    return ''
  }
}

/**
 * 经验卡整条选择：完整条放得下放整条；超预算只按完整句边界压缩并带摘要+来源 id；仍放不下跳过。
 * @returns {{text: string, items: Array, rejected: Array<{kind:string,id:string,reason:string}>}}
 */
export function selectExperiencePassive(result, config = {}) {
  const items = Array.isArray(result && result.items) ? result.items : []
  const maxChars = clampInt(
    result && result.maxChars !== undefined ? result.maxChars : (config && config.passiveRecallMaxChars),
    600,
    120,
    2000,
  )
  const selected = []
  const rejected = []
  if (items.length === 0) return { text: '', items: selected, rejected }
  const header = EXPERIENCE_HEADER
  if (cpLen(header) > maxChars) return { text: '', items: selected, rejected }
  const lines = [header]
  let used = cpLen(header)
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') {
      rejected.push({ kind: 'experience', id: '', reason: 'invalid' })
      continue
    }
    const badIntent = qualityReasonOf(raw.intent)
    const badAction = qualityReasonOf(raw.action)
    const badFamily = raw.family === undefined || raw.family === null || raw.family === '' ? null : qualityReasonOf(raw.family)
    const reason = badIntent || badAction || badFamily
    if (reason !== null) {
      rejected.push({ kind: 'experience', id: String(raw.id ?? ''), reason })
      continue
    }
    const budget = maxChars - used - 1
    if (budget <= 0) {
      rejected.push({ kind: 'experience', id: String(raw.id ?? ''), reason: 'over-budget' })
      continue
    }
    const intentScan = fieldForScan(raw.intent)
    const actionScan = fieldForScan(raw.action)
    const familyRaw = oneLineField(raw.family === undefined || raw.family === null ? '' : raw.family)
    const family = familyRaw === '' ? '' : '【' + familyRaw + '】'
    const label = outcomeLabel(raw.outcome)
    const partial = raw.applicability === 'partial' ? '〔环境部分匹配〕' : ''
    const metaLine = governanceMetaLineOf(raw)
    const metaExtra = metaLine === '' ? 0 : 1 + cpLen(metaLine)
    const n = selected.length + 1
    const prefix = n + '. ' + family
    const sep = ' → '
    const suffix = (label === '' ? '' : '（' + label + '）') + partial
    const fullLine = prefix + intentScan.replace(/\n/gu, ' ').trim() + sep + actionScan.replace(/\n/gu, ' ').trim() + suffix
    if (cpLen(fullLine) + metaExtra <= budget) {
      lines.push(fullLine)
      if (metaLine !== '') lines.push(metaLine)
      used += 1 + cpLen(fullLine) + metaExtra
      selected.push(raw)
      continue
    }
    const marker = '（摘要，来源 ' + String(raw.id === undefined || raw.id === null ? '' : raw.id) + '）'
    const overhead = cpLen(prefix + sep + suffix + marker) + metaExtra
    const avail = budget - overhead
    let line = null
    if (avail > 0) {
      const intentCuts = fieldCuts(intentScan)
      const actionCuts = fieldCuts(actionScan)
      let best = null
      for (const pI of intentCuts.positions) {
        if (pI > avail) break
        for (const pA of actionCuts.positions) {
          const sum = pI + pA
          if (sum > avail) break
          if (pI === intentCuts.full && pA === actionCuts.full) continue
          if (best === null || sum > best.sum || (sum === best.sum && pA > best.pA)) best = { pI, pA, sum }
        }
      }
      if (best !== null) {
        const merged = prefix + sliceByScan(intentScan, best.pI) + sep + sliceByScan(actionScan, best.pA) + suffix + marker
        if (cpLen(merged) + metaExtra <= budget && !merged.includes('\n')) line = merged
      }
    }
    if (line !== null) {
      lines.push(line)
      if (metaLine !== '') lines.push(metaLine)
      used += 1 + cpLen(line) + metaExtra
      selected.push(raw)
    } else {
      rejected.push({ kind: 'experience', id: String(raw.id ?? ''), reason: 'over-budget' })
    }
  }
  if (selected.length === 0) return { text: '', items: selected, rejected }
  return { text: lines.join('\n'), items: selected, rejected }
}

/**
 * 记忆卡整条选择：摘要完整放得下放整条；超预算只取完整句前缀 + 摘要标记 + nodeId；无句界的超长摘要跳过。
 * @returns {{text: string, items: Array, rejected: Array<{kind:string,id:string,reason:string}>}}
 */
export function selectMemoryPassive(result, config = {}) {
  const items = Array.isArray(result && result.items) ? result.items : []
  const maxChars = clampInt(
    result && result.maxChars !== undefined ? result.maxChars : (config && config.passiveRecallMemoryMaxChars),
    400,
    120,
    1200,
  )
  const selected = []
  const rejected = []
  if (items.length === 0) return { text: '', items: selected, rejected }
  const header = MEMORY_HEADER
  if (cpLen(header) > maxChars) return { text: '', items: selected, rejected }
  const lines = [header]
  let used = cpLen(header)
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') {
      rejected.push({ kind: 'memory', id: '', reason: 'invalid' })
      continue
    }
    const nodeId = String(raw.nodeId === undefined || raw.nodeId === null ? '' : raw.nodeId)
    if (nodeId === '' || qualityReasonOf(raw.summary) !== null) {
      rejected.push({ kind: 'memory', id: nodeId, reason: nodeId === '' ? 'invalid' : qualityReasonOf(raw.summary) })
      continue
    }
    const budget = maxChars - used - 1
    if (budget <= 0) {
      rejected.push({ kind: 'memory', id: nodeId, reason: 'over-budget' })
      continue
    }
    const scan = fieldForScan(raw.summary)
    const metaLine = governanceMetaLineOf(raw)
    const metaExtra = metaLine === '' ? 0 : 1 + cpLen(metaLine)
    const n = selected.length + 1
    const prefix = n + '. '
    const fullLine = prefix + scan.replace(/\n/gu, ' ').trim()
    if (cpLen(fullLine) + metaExtra <= budget) {
      lines.push(fullLine)
      if (metaLine !== '') lines.push(metaLine)
      used += 1 + cpLen(fullLine) + metaExtra
      selected.push(raw)
      continue
    }
    const marker = '（摘要，来源 ' + nodeId + '）'
    const avail = budget - cpLen(prefix + marker) - metaExtra
    let line = null
    if (avail > 0) {
      const cuts = fieldCuts(scan)
      let best = null
      for (const pos of cuts.positions) {
        if (pos > avail) break
        if (pos === cuts.full) continue
        if (best === null || pos > best) best = pos
      }
      if (best !== null) {
        const merged = prefix + sliceByScan(scan, best) + marker
        if (cpLen(merged) + metaExtra <= budget && !merged.includes('\n')) line = merged
      }
    }
    if (line !== null) {
      lines.push(line)
      if (metaLine !== '') lines.push(metaLine)
      used += 1 + cpLen(line) + metaExtra
      selected.push(raw)
    } else {
      rejected.push({ kind: 'memory', id: nodeId, reason: 'over-budget' })
    }
  }
  if (selected.length === 0) return { text: '', items: selected, rejected }
  return { text: lines.join('\n'), items: selected, rejected }
}
