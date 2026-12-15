/**
 * 巩固摘要、实体抽取与 LLM 输出 schema 校验（P3，计划书 §5）。
 *
 * 这一层不碰存储、不调模型：只把一段原文变成可写入图的结构，
 * 并把模型输出严格校验成固定形状。任何不合格输出都抛带 code 的错误，
 * 由 consolidator 负责 quarantine 与回退。
 */
import { declarationKindOf } from '../memory-governance.js'

export const SUMMARY_VERSION = 1

const SENTENCE_SPLIT = /[。！？!?；;\n]+/u
const ALLOWED_RELATIONS = new Set(['causal', 'supports', 'contradicts', 'mention', 'cross'])
const STOPWORDS = new Set([
  '的', '了', '是', '在', '和', '与', '就', '都', '而', '及', '或', '一个',
  '我们', '你们', '他们', '这个', '那个', '什么', '怎么', '为什么', '可以',
  '没有', '不是', '还是', '但是', '因为', '所以', '如果', '然后', '已经',
  '通过', '进行', '以及', '对于', '关于', '其中', '这种', '那种',
])
const LATIN_STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'will', 'are',
  'was', 'were', 'but', 'not', 'you', 'your', 'our', 'can', 'all', 'any',
  'how', 'what', 'when', 'where', 'which', 'who', 'why', 'its', 'it', 'is',
  'to', 'of', 'in', 'on', 'at', 'by', 'as', 'be', 'or', 'an', 'a',
])

function schemaError(path, message) {
  const error = new Error('consolidation schema invalid at ' + path + ': ' + message)
  error.code = 'CONSOLIDATION_SCHEMA_INVALID'
  error.path = path
  return error
}

function trim(value, max) {
  if (value === undefined || value === null) return ''
  const text = String(value).trim()
  return text.length > max ? text.slice(0, max) : text
}

function clamp01(value, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(0, Math.min(1, number))
}

/** 按句号/问号/换行切段，超长句按字符切开；超出 maxSegments 时把尾部并成最后一段。 */
export function splitSegments(text, options = {}) {
  const maxSegments = Math.max(1, Math.min(Number(options.maxSegments) || 12, 50))
  const maxChars = Math.max(40, Math.min(Number(options.maxChars) || 240, 2000))
  const pieces = []
  for (const raw of String(text || '').split(SENTENCE_SPLIT)) {
    const piece = raw.trim()
    if (piece === '') continue
    let rest = piece
    while (rest.length > maxChars) {
      pieces.push(rest.slice(0, maxChars))
      rest = rest.slice(maxChars)
    }
    if (rest !== '') pieces.push(rest)
  }
  if (pieces.length === 0) return []
  if (pieces.length <= maxSegments) return pieces
  const head = pieces.slice(0, maxSegments - 1)
  const tail = pieces.slice(maxSegments - 1).join('。')
  head.push(tail.length > maxChars * 2 ? tail.slice(0, maxChars * 2 - 1) + '…' : tail)
  return head
}

/** 规则版 c_sum：取首两段 + 末段，控制长度；模型不可用时用它。 */
export function extractiveSummary(segments, maxChars = 320) {
  const list = Array.isArray(segments) ? segments.filter((item) => typeof item === 'string' && item.trim() !== '') : []
  if (list.length === 0) return ''
  const chosen = list.length <= 3 ? list : [list[0], list[1], list[list.length - 1]]
  let out = chosen.join('。')
  if (out.length > maxChars) out = out.slice(0, maxChars - 1) + '…'
  return out
}

/** 中文二元组 + 英文词，去停用词；用于主题间实体重叠。 */
export function entitiesOf(text) {
  const out = new Set()
  const source = String(text || '')
  for (const word of source.match(/[A-Za-z][A-Za-z0-9_-]{2,}/g) || []) {
    const lowered = word.toLowerCase()
    if (!LATIN_STOP.has(lowered)) out.add(lowered)
  }
  for (const run of source.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    if (run.length <= 6) out.add(run)
    for (let index = 0; index + 1 < run.length; index += 1) {
      const bigram = run.slice(index, index + 2)
      if (!STOPWORDS.has(bigram)) out.add(bigram)
    }
  }
  return [...out].sort()
}

/** 规则版巩固产物：主题 + 每段一个原子事件 + 相邻因果边。 */
export function fallbackConsolidation({ job, page } = {}) {
  const text = page && typeof page.text === 'string' ? page.text : ''
  const segments = splitSegments(text)
  const statements = segments.length > 0 ? segments : [trim(text, 4000)]
  // 规则回退也用确定性声明检测给原子定 kind（无命中保持 event）；
  // LLM 路径仍走 validateConsolidation，其 kind 只是线索，可信与否由 consolidator 的治理规则判定。
  const atomics = statements.map((statement) => {
    const declaration = declarationKindOf(statement)
    const kind = declaration && declaration.kind ? declaration.kind : 'event'
    return { statement, kind, confidence: 0.6 }
  })
  const relations = []
  for (let index = 0; index + 1 < atomics.length; index += 1) {
    relations.push({ from: index, to: index + 1, role: 'causal', confidence: 0.9 })
  }
  const title = statements[0] ? statements[0].slice(0, 60) : '未命名主题'
  return {
    theme: {
      title,
      summary: extractiveSummary(statements),
      entities: entitiesOf(text),
    },
    atomics,
    relations,
    meta: { jobKey: job ? String(job.key || '') : '', source: 'rule' },
  }
}

/** 严格校验模型/规则输出；形状不对就抛 CONSOLIDATION_SCHEMA_INVALID。 */
export function validateConsolidation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw schemaError('$', 'root must be an object')
  }
  const themeRaw = value.theme
  if (!themeRaw || typeof themeRaw !== 'object' || Array.isArray(themeRaw)) {
    throw schemaError('$.theme', 'theme must be an object')
  }
  const title = trim(themeRaw.title, 400)
  if (title === '') throw schemaError('$.theme.title', 'title is required')
  const summary = trim(themeRaw.summary, 4000)
  if (summary === '') throw schemaError('$.theme.summary', 'summary is required')
  const entities = []
  if (themeRaw.entities !== undefined) {
    if (!Array.isArray(themeRaw.entities)) throw schemaError('$.theme.entities', 'entities must be an array')
    for (const item of themeRaw.entities) {
      const entity = trim(item, 80)
      if (entity !== '') entities.push(entity)
    }
  }
  if (!Array.isArray(value.atomics) || value.atomics.length === 0 || value.atomics.length > 50) {
    throw schemaError('$.atomics', 'atomics must be an array of 1..50 items')
  }
  const atomics = value.atomics.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw schemaError('$.atomics[' + index + ']', 'item must be an object')
    const statement = trim(raw.statement, 4000)
    if (statement === '') throw schemaError('$.atomics[' + index + '].statement', 'statement is required')
    return {
      statement,
      kind: trim(raw.kind, 60) || 'event',
      confidence: clamp01(raw.confidence, 0.5),
    }
  })
  const relationsRaw = value.relations === undefined ? [] : value.relations
  if (!Array.isArray(relationsRaw) || relationsRaw.length > 100) {
    throw schemaError('$.relations', 'relations must be an array of 0..100 items')
  }
  const relations = relationsRaw.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw schemaError('$.relations[' + index + ']', 'item must be an object')
    const from = Number(raw.from)
    const to = Number(raw.to)
    if (!Number.isInteger(from) || from < 0 || from >= atomics.length) throw schemaError('$.relations[' + index + '].from', 'from is out of range')
    if (!Number.isInteger(to) || to < 0 || to >= atomics.length) throw schemaError('$.relations[' + index + '].to', 'to is out of range')
    if (from === to) throw schemaError('$.relations[' + index + ']', 'self relation is not allowed')
    const role = String(raw.role || '')
    if (!ALLOWED_RELATIONS.has(role)) throw schemaError('$.relations[' + index + '].role', 'role must be one of ' + [...ALLOWED_RELATIONS].join('/'))
    return { from, to, role, confidence: clamp01(raw.confidence, 0.5) }
  })
  return { theme: { title, summary, entities }, atomics, relations }
}

/** 从模型文本里抠 JSON（允许 JSON 代码围栏和前后废话）；失败抛 CONSOLIDATION_BAD_JSON。 */
export function parseModelJson(raw) {
  const text = String(raw === undefined || raw === null ? '' : raw).trim()
  const fenced = text.match(/\x60\x60\x60(?:json)?\s*([\s\S]*?)\x60\x60\x60/i)
  const body = (fenced ? fenced[1] : text).trim()
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) {
    const error = new Error('model output has no JSON object')
    error.code = 'CONSOLIDATION_BAD_JSON'
    throw error
  }
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch (cause) {
    const error = new Error('model output JSON parse failed: ' + (cause && cause.message ? cause.message : cause))
    error.code = 'CONSOLIDATION_BAD_JSON'
    throw error
  }
}

export { ALLOWED_RELATIONS }
