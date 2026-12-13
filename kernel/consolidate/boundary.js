/**
 * 语义边界检测（计划书 §5 P2）：启发式默认可跑，LLM 只作为可替换打分器。
 * 论文 ε 未取到；DEFAULT_BOUNDARY_THRESHOLD 为 inferred，P3 消融时校准。
 */
export const DEFAULT_BOUNDARY_THRESHOLD = 0.5

// 只认句首/分句首的切换提示，避免「另外，这个函数还有一个参数」这类句中误报。
const CUE_RE = /(^|[。！？!?；;\n]\s*)(换个话题|换一个话题|另外|顺便|对了|回到|说回|接下来|下面|下一步|再问|还有个|另一个|最后|总结一下|先说到这|我们聊聊|我想问|问你个)/u

function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value))
}

export function contentBigrams(text) {
  const clean = String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')
  const chars = [...clean.replace(/\s+/g, '')]
  const grams = new Set()
  for (let index = 0; index < chars.length - 1; index += 1) {
    grams.add(chars[index] + chars[index + 1])
  }
  return grams
}

// 用重叠系数而不是 Jaccard：长句不会因为自身规模大而把「同题」误判成低重叠。
export function overlapCoefficient(left, right) {
  if (!left.size || !right.size) return 0
  let intersection = 0
  for (const gram of left) {
    if (right.has(gram)) intersection += 1
  }
  return intersection / Math.min(left.size, right.size)
}

export function heuristicBoundary({ previousText = '', currentText = '', turnGap = 1 } = {}) {
  const current = String(currentText || '').trim()
  const previous = String(previousText || '').trim()
  if (!current) return { score: 0, overlap: 0, reasons: ['empty'] }
  if (!previous) return { score: 1, overlap: 0, reasons: ['start'] }

  let score = 0
  const reasons = []
  if (CUE_RE.test(current)) {
    score += 0.45
    reasons.push('cue')
  }

  const overlap = overlapCoefficient(contentBigrams(previous), contentBigrams(current))
  if (overlap <= 0.04) {
    score += 0.35
    reasons.push('topic-shift')
  } else if (overlap <= 0.10) {
    score += 0.2
    reasons.push('low-overlap')
  } else if (overlap >= 0.45) {
    score -= 0.15
    reasons.push('same-topic')
  }

  if (Number(turnGap) >= 2) {
    score += 0.1
    reasons.push('turn-gap')
  }
  if (/^[#>*\-\d]+[.、)]?\s/u.test(current)) {
    score += 0.05
    reasons.push('block')
  }
  if (current.length > 600) {
    score -= 0.05
    reasons.push('long')
  }

  return { score: clamp(score), overlap, reasons }
}

/**
 * @param {object} options
 * @param {string} options.previousText
 * @param {string} options.currentText
 * @param {number} [options.turnGap]
 * @param {number} [options.threshold]
 * @param {(input: object) => Promise<number|{score:number}>|number|{score:number}} [options.llmScore]
 */
export async function detectBoundary({
  previousText = '',
  currentText = '',
  turnGap = 1,
  threshold = DEFAULT_BOUNDARY_THRESHOLD,
  llmScore,
} = {}) {
  const heuristic = heuristicBoundary({ previousText, currentText, turnGap })
  const thresholdValue = Number.isFinite(Number(threshold)) ? Number(threshold) : DEFAULT_BOUNDARY_THRESHOLD
  if (typeof llmScore !== 'function') {
    return {
      score: heuristic.score,
      boundary: heuristic.score >= thresholdValue,
      source: 'heuristic',
      degraded: false,
      heuristicScore: heuristic.score,
      overlap: heuristic.overlap,
      reasons: heuristic.reasons,
    }
  }
  try {
    const raw = await llmScore({ previousText, currentText, turnGap, heuristic })
    const score = typeof raw === 'number' ? raw : Number(raw && raw.score)
    if (!Number.isFinite(score)) throw new Error('invalid llm boundary score')
    const normalized = clamp(score)
    return {
      score: normalized,
      boundary: normalized >= thresholdValue,
      source: 'llm',
      degraded: false,
      heuristicScore: heuristic.score,
      overlap: heuristic.overlap,
      reasons: heuristic.reasons,
    }
  } catch (error) {
    return {
      score: heuristic.score,
      boundary: heuristic.score >= thresholdValue,
      source: 'heuristic',
      degraded: true,
      error: String((error && error.message) || error),
      heuristicScore: heuristic.score,
      overlap: heuristic.overlap,
      reasons: heuristic.reasons,
    }
  }
}
