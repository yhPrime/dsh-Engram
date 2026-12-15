/**
 * P1 可信记忆治理（纯确定性，无 fs / 网络 / LLM / 依赖）。
 *
 * 契约（写侧 `row.governance` / 图节点 `attributes.governance` 为原始治理结构；读侧用 governanceViewOf 转视图）：
 * - GOVERNANCE_VERSION = 1
 * - normalizeGovernanceMode(value) -> 'off' | 'shadow' | 'on'（未知/空/缺省回落 'shadow'；true→'on'，false→'off'）
 * - normalizeMemoryKind(kind, fallback='episodic') -> 'episodic'|'fact'|'preference'|'promise'|'correction'|'experience'|'theme'
 * - kindOfAtomicKind(rawKind) -> 原子节点 kind 归一（event→episodic，未知→episodic）
 * - declarationKindOf(text) -> {kind, marker, line} | null（强第一人称/句首祈使的明确用户表达）
 * - declarationMatchesStatement(declaration|lineText, statement) -> boolean（归一化 CJK/alnum bigram 交集≥2 或包含且较短长度≥4）
 * - normalizeScope(value) -> 'workspace'|'global'|'session'|'unknown'
 * - scopeFromCwd(cwd) -> 'workspace' | 'unknown'
 * - normalizeSource(source) -> 只保留声明过的来源字段（不伪造）
 * - buildExperienceGovernance(experienceRow, {now?, source?}) -> 原始治理结构
 * - evaluateExperienceGovernance(row, {now?, source?, observedAt?}) -> 原始治理结构（保留既有 source/observedAt；applyFeedback/review 后重算用）
 * - buildAtomGovernance(atomic, {job?, page?, source?, declaration?, declarationText?, userText?, now?, cwd?, scope?, ...}) -> 原始治理结构
 * - buildThemeGovernance(theme, {job?, page?, source?, now?, cwd?, scope?, ...}) -> 原始治理结构
 * - governanceViewOf(governanceOrRowOrNode) -> 读侧扁平视图
 *     {legacy, version, kind, level, label, reason, source, sourceKind, sourceDetail, scope, observedAt,
 *      evaluatedAt, confirmedBy, missing, evidence}
 * - legacyGovernanceView(rowOrNodeOrGovernance?, {kind?}) -> 旧数据视图 {legacy:true, level:'legacy', label:'旧数据/未验证', ...}
 * - passiveEligibilityOf(entry, options?) -> {eligible, enforced, level, legacy, kind, reason, mode}
 *     options 可为字符串 mode 或 {mode|governanceMode}；缺省按 'on' 判。off/shadow 一律 eligible=true 不强制。
 *     on：trusted/context/legacy 通过；candidate 拒绝（reason 'candidate'）。
 * - isPassivelyEligible(entry, options?) -> boolean
 * - experienceFromNode(node) -> 由经验图节点还原经验行（含 governance/source/origin/复核/反馈字段）
 * - governanceMetaOf(view) -> {sourceLabel, sourceShort, scopeLabel, observedDate, levelLabel, line}（渲染用紧凑元信息）
 * - sourceLabelOf(source) / scopeLabelOf(scope) / governanceLabelOf(level, kind)
 *
 * 原因码：
 *  经验 trusted：feedback-qualified / manual-reviewed / explicit-evidence-complete
 *  经验 candidate：lifecycle-deleted / lifecycle-superseded / lifecycle-retired / lifecycle-stale / review-expired /
 *                  negative-feedback / auto-recorded / external-unverified / evidence-incomplete / unconfirmed
 *  原子：trusted user-explicit-<kind>；fact context unverified-fact；event context episodic-context；
 *        preference/promise/correction candidate auto-extracted
 *  主题：theme context theme-context
 */

export const GOVERNANCE_VERSION = 1

export const GOVERNANCE_MODES = Object.freeze(['off', 'shadow', 'on'])
export const MEMORY_KINDS = Object.freeze(['episodic', 'fact', 'preference', 'promise', 'correction', 'experience', 'theme'])
export const ATOMIC_DECLARABLE_KINDS = Object.freeze(['fact', 'preference', 'promise', 'correction'])
export const EXPERIENCE_EVIDENCE_ITEMS = Object.freeze(['appliesTo', 'notApplicable', 'reviewNote', 'reviewAfter'])
export const SOURCE_KINDS = Object.freeze(['explicit-record', 'auto-record', 'external-record', 'session-consolidation', 'prime-import', 'legacy'])
export const SCOPES = Object.freeze(['workspace', 'global', 'session', 'unknown'])

const LEVEL_LABELS = Object.freeze({
  trusted: '可信',
  candidate: '候选',
  context: '情景上下文',
  legacy: '旧数据/未验证',
})

const SOURCE_LABELS = Object.freeze({
  'explicit-record': '显式记录',
  'auto-record': '自动记录',
  'external-record': '外部记录',
  'session-consolidation': '会话巩固',
  'prime-import': 'prime 导入',
  legacy: '旧数据',
})

const SCOPE_LABELS = Object.freeze({
  workspace: 'workspace',
  global: 'global',
  session: 'session',
  unknown: '未知',
})

/* -------------------------------------------------------------------------- */
/* 模式 / 种类 / 范围 / 来源                                                    */
/* -------------------------------------------------------------------------- */

export function normalizeGovernanceMode(value) {
  if (value === true) return 'on'
  if (value === false) return 'off'
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  return GOVERNANCE_MODES.includes(text) ? text : 'shadow'
}

export function normalizeMemoryKind(kind, fallback = 'episodic') {
  const text = String(kind === undefined || kind === null ? '' : kind).trim().toLowerCase()
  const map = {
    episodic: 'episodic',
    episode: 'episodic',
    event: 'episodic',
    events: 'episodic',
    fact: 'fact',
    facts: 'fact',
    preference: 'preference',
    preferences: 'preference',
    pref: 'preference',
    promise: 'promise',
    promises: 'promise',
    correction: 'correction',
    corrections: 'correction',
    correct: 'correction',
    experience: 'experience',
    theme: 'theme',
  }
  if (map[text] !== undefined) return map[text]
  const fb = String(fallback === undefined || fallback === null ? 'episodic' : fallback).trim().toLowerCase()
  return MEMORY_KINDS.includes(fb) ? fb : 'episodic'
}

export function kindOfAtomicKind(rawKind) {
  const text = String(rawKind === undefined || rawKind === null ? '' : rawKind).trim().toLowerCase()
  if (text === 'experience') return 'experience'
  if (text === 'theme') return 'theme'
  if (text === 'fact') return 'fact'
  if (text === 'preference') return 'preference'
  if (text === 'promise') return 'promise'
  if (text === 'correction') return 'correction'
  // event / episodic / 未知 LLM kind：一律按情景叙述处理
  return 'episodic'
}

export function normalizeScope(value) {
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  return SCOPES.includes(text) ? text : 'unknown'
}

export function scopeFromCwd(cwd) {
  const text = String(cwd === undefined || cwd === null ? '' : cwd).trim()
  return text === '' ? 'unknown' : 'workspace'
}

/** P2：规范化 cwd 后生成稳定短键（Windows 反斜杠/大小写/尾斜杠/首尾空白归一；空或非字符串→''）。纯确定性。 */
export function workspaceKeyOf(cwd) {
  if (typeof cwd !== 'string') return ''
  let text = cwd.trim().replace(/\\/gu, '/').toLowerCase()
  if (text === '') return ''
  while (text.length > 1 && text.endsWith('/')) text = text.slice(0, -1)
  if (text === '') return ''
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ code, 0x01000193) >>> 0
  }
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0')
  return 'ws_' + hex(h1) + hex(h2)
}

/** 条目自身记录的 workspaceKey；老治理结构没有该字段时由 source.cwd/cwd 现算；都没有→''。 */
function workspaceKeyOfEntry(input, raw) {
  // 显式记录的 workspaceKey（含 ''）优先；只有老治理结构完全没有该字段时才回退由 cwd 现算。
  if (raw && typeof raw === 'object' && typeof raw.workspaceKey === 'string') {
    return raw.workspaceKey.trim()
  }
  const attrs = input && typeof input === 'object' && input.attributes && typeof input.attributes === 'object' ? input.attributes : {}
  const source = raw && raw.source && typeof raw.source === 'object' ? raw.source : {}
  const cwd = source.cwd || (input && typeof input === 'object' ? (input.cwd || attrs.cwd) : '') || ''
  return workspaceKeyOf(cwd)
}

function deriveScope(entity, explicitScope) {
  const raw = explicitScope !== undefined ? explicitScope : (entity && entity.scope)
  const normalized = normalizeScope(raw)
  if (normalized !== 'unknown') return normalized
  const cwd = entity && typeof entity === 'object' ? (entity.cwd || (entity.source && entity.source.cwd)) : ''
  if (String(cwd || '').trim() !== '') return 'workspace'
  const sessionId = entity && typeof entity === 'object'
    ? (entity.sessionId || (entity.source && entity.source.sessionId) || (entity.attributes && entity.attributes.sessionId))
    : ''
  if (String(sessionId || '').trim() !== '') return 'session'
  return 'unknown'
}

function normalizeSourceKind(kind) {
  const text = String(kind === undefined || kind === null ? '' : kind).trim().toLowerCase()
  const map = {
    'explicit-record': 'explicit-record',
    explicit: 'explicit-record',
    manual: 'explicit-record',
    'manual-record': 'explicit-record',
    user: 'explicit-record',
    'auto-record': 'auto-record',
    auto: 'auto-record',
    'external-record': 'external-record',
    external: 'external-record',
    'session-consolidation': 'session-consolidation',
    session: 'session-consolidation',
    consolidation: 'session-consolidation',
    'prime-import': 'prime-import',
    prime: 'prime-import',
    legacy: 'legacy',
  }
  return map[text] || ''
}

function cleanText(value) {
  if (value === undefined || value === null) return ''
  return String(value).trim()
}

function intOrUndefined(value) {
  if (value === undefined || value === null || value === '') return undefined
  const number = Number(value)
  return Number.isFinite(number) ? Math.trunc(number) : undefined
}

/** 来源只保留真实提供的字段，缺的绝不伪造。 */
export function normalizeSource(source) {
  if (source === null || source === undefined) return null
  const raw = typeof source === 'string' ? { kind: source } : (typeof source === 'object' ? source : null)
  if (raw === null) return null
  const kind = normalizeSourceKind(raw.kind)
  const out = {}
  if (kind !== '') out.kind = kind
  for (const key of ['sessionId', 'cwd', 'pageId', 'eventId', 'jobKey']) {
    const value = cleanText(raw[key])
    if (value !== '') out[key] = value
  }
  for (const key of ['turn', 'eventSeq', 'startSeq', 'endSeq']) {
    const value = intOrUndefined(raw[key])
    if (value !== undefined) out[key] = value
  }
  if (raw.recordedAt !== undefined && raw.recordedAt !== null && String(raw.recordedAt).trim() !== '') {
    // 契约：recordedAt 必须是 ISO；数字毫秒/数字串/SQL 风格时间经 isoOf 归一，无效值不伪造。
    const recordedAt = isoOf(raw.recordedAt)
    if (recordedAt !== '') out.recordedAt = recordedAt
  }
  if (Object.keys(out).length === 0 || out.kind === undefined) {
    // 没有 kind 的来源视为未提供，但保留可读字段（不伪造 kind）
    if (Object.keys(out).length === 0) return null
  }
  return out
}

function withSourceKind(source, kind) {
  const base = normalizeSource(source) || {}
  return normalizeSource({ ...base, kind })
}

/* -------------------------------------------------------------------------- */
/* 时间与证据归一                                                              */
/* -------------------------------------------------------------------------- */

function isoOf(value) {
  if (value === undefined || value === null) return ''
  if (value instanceof Date) {
    const t = value.getTime()
    return Number.isFinite(t) ? value.toISOString() : ''
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return ''
    const d = new Date(value)
    return Number.isFinite(d.getTime()) ? d.toISOString() : ''
  }
  const text = String(value).trim()
  if (text === '') return ''
  // 纯数字毫秒时间戳（openIngest 默认 now=Date.now() 产生的 page.createdAt 等）按 epoch ms 归一为 ISO。
  // 限制 ≥11 位，避免把 YYYYMMDD / 短数字误当毫秒；超范围时间（> ±8.64e15）在 Date 里会变成 Invalid，返回空串不伪造。
  if (/^\d{11,16}$/u.test(text)) {
    const d = new Date(Number(text))
    return Number.isFinite(d.getTime()) ? d.toISOString() : ''
  }
  const time = Date.parse(text)
  return Number.isFinite(time) ? new Date(time).toISOString() : ''
}

function resolveNow(value) {
  const iso = isoOf(value)
  return iso === '' ? new Date().toISOString() : iso
}

function normalizeEvidenceDate(value) {
  const iso = isoOf(value)
  return iso === '' ? null : iso
}

function hasAppliesTo(value) {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) return false
  const listOf = (input) => {
    const raw = Array.isArray(input) ? input : (typeof input === 'string' && input.trim() !== '' ? [input] : [])
    return raw.map((item) => String(item).trim()).filter((item) => item !== '')
  }
  if (listOf(value.models).length > 0) return true
  if (listOf(value.tools).length > 0) return true
  return String(value.environment === undefined || value.environment === null ? '' : value.environment).trim() !== ''
}

function normalizeAppliesToObject(value) {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) return null
  if (!hasAppliesTo(value)) return null
  const listOf = (input) => {
    const raw = Array.isArray(input) ? input : (typeof input === 'string' && input.trim() !== '' ? [input] : [])
    return raw.map((item) => String(item).trim()).filter((item) => item !== '').slice(0, 12)
  }
  const environment = String(value.environment === undefined || value.environment === null ? '' : value.environment).trim().slice(0, 120)
  return { models: listOf(value.models), tools: listOf(value.tools), environment }
}

function feedbackCountsOf(row) {
  const raw = row && row.feedback && typeof row.feedback === 'object' ? row.feedback : {}
  const count = (value) => {
    const n = Math.trunc(Number(value))
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  const feedback = { helped: count(raw.helped), hurt: count(raw.hurt), neutral: count(raw.neutral) }
  const lastResult = typeof raw.lastResult === 'string' ? raw.lastResult : ''
  return { feedback, lastResult }
}

function reviewNoteOf(row) {
  const raw = row && (row.review_note !== undefined && row.review_note !== null && String(row.review_note).trim() !== ''
    ? row.review_note
    : row.reviewNote)
  return cleanText(raw)
}

function emptyEvidence() {
  return {
    appliesTo: 'missing',
    notApplicable: 'not-provided',
    reviewNote: 'missing',
    reviewAfter: 'missing',
    verification: 'none',
    feedback: { helped: 0, hurt: 0, neutral: 0 },
  }
}

function normalizeEvidence(raw, fallback) {
  if (!raw || typeof raw !== 'object') return fallback
  const base = fallback || emptyEvidence()
  const fbRaw = raw.feedback && typeof raw.feedback === 'object' ? raw.feedback : {}
  const count = (value) => {
    const n = Math.trunc(Number(value))
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  return {
    appliesTo: raw.appliesTo === 'provided' ? 'provided' : (raw.appliesTo === 'missing' ? 'missing' : base.appliesTo),
    notApplicable: 'not-provided',
    reviewNote: raw.reviewNote === 'provided' ? 'provided' : (raw.reviewNote === 'missing' ? 'missing' : base.reviewNote),
    reviewAfter: ['provided', 'missing', 'expired'].includes(raw.reviewAfter) ? raw.reviewAfter : base.reviewAfter,
    verification: ['manual-review', 'feedback', 'none'].includes(raw.verification) ? raw.verification : base.verification,
    feedback: {
      helped: count(fbRaw.helped !== undefined ? fbRaw.helped : base.feedback.helped),
      hurt: count(fbRaw.hurt !== undefined ? fbRaw.hurt : base.feedback.hurt),
      neutral: count(fbRaw.neutral !== undefined ? fbRaw.neutral : base.feedback.neutral),
    },
  }
}

/* -------------------------------------------------------------------------- */
/* 明确用户表达的确定性规则（§4）                                               */
/* -------------------------------------------------------------------------- */

function firstMatchIndex(chunk, patterns) {
  let best = null
  for (const pattern of patterns) {
    const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g')
    let match
    while ((match = re.exec(chunk)) !== null) {
      const index = match.index
      if (best === null || index < best.index) best = { index, marker: match[0] }
      if (match[0].length === 0) re.lastIndex += 1
    }
  }
  return best
}

const ADVISORY_WORDS = ['建议', '应该', '可以', '不妨', '最好', '如果', '要是', '假设', '比如', '例如', '他说', '她说', '你说', '帮我']

function looksAdvisory(chunk, index) {
  const prefix = chunk.slice(Math.max(0, index - 6), index)
  return ADVISORY_WORDS.some((word) => prefix.includes(word))
}

// 引语/转述的句尾（"助手说：…"、"你之前说…"、"据说，"），命中位置在其后即不是用户在声明。
const REPORTING_TAIL = /(?:说|讲|提到|表示|称|回复|回答|写道|告诉我|问我|问|转发|转述|引用|提醒|警告|告诫|要求|劝|催|叮嘱|嘱咐|强调)(?:过)?\s*[，,]?\s*[:：]?\s*["“「『']?\s*$/u
// 同一子句里位于声明之前的转述主体（他说/同事说/你说过/据说…）。
const REPORTING_SUBJECT = /(?:助手|同事|朋友|他|她|他们|她们|别人|有人|对方|老板|领导|老师|客服|模型|系统|AI|用户|你|您|大家|网友们?)(?:也|还|曾|曾经|之前|刚才|刚刚|以前|一直|都)?(?:说过?|讲过?|提到过?|表示过?|称|回复|回答|告诉我|写道|认为|觉得|提醒|警告|告诫|要求|劝|催|叮嘱|嘱咐|强调)/u
// 否定/不确定主导声明（"我没有说过我更喜欢…"、"我不确定我更喜欢…"）。
const NEGATION_PATTERNS = [
  /(?:没有|没|从未|未曾|并未|并不|从不|绝不|不曾|绝没|从没|并没有)(?:说过?|讲过?|提到过?|表示过?|承诺过?|答应过?|保证过?|喜欢过?|偏好过?|习惯过?|觉得|认为|记得|会)/u,
  /(?:否认|否定|拒绝|不同意|不承认|并未承认|从未承认)/u,
  /(?:不是|并非|绝非|并不是|才不是)[^，,。；;]{0,8}$/u,
  /(?:没有|没|未|不|别|勿|不要|莫|无须|无需|不用)\s*$/u,
  /(?:不确定|不知道|说不清|不清楚|没想好|很难说|怀疑|好像|似乎|可能|也许|大概|或许|猜)/u,
]

function quoteIsOpen(prefix) {
  for (const [open, close] of [['“', '”'], ['「', '」'], ['『', '』'], ['‘', '’']]) {
    let depth = 0
    for (const ch of prefix) {
      if (ch === open) depth += 1
      else if (ch === close && depth > 0) depth -= 1
    }
    if (depth > 0) return true
  }
  return prefix.split('"').length % 2 === 0
}

function isNonUserDeclaration(chunk, index) {
  const prefix = chunk.slice(0, index)
  if (prefix === '') return false
  if (quoteIsOpen(prefix)) return true
  if (REPORTING_TAIL.test(prefix)) return true
  const clause = prefix.split(/[，,；;]/u).pop().trim()
  if (clause === '') return false
  if (REPORTING_SUBJECT.test(clause)) return true
  return NEGATION_PATTERNS.some((re) => re.test(clause))
}

const DECLARATION_RULES = [
  {
    kind: 'correction',
    patterns: [
      /我(?:来|要|想)?纠正(?:一下)?/u,
      /我(?:来|要)?更正(?:一下)?/u,
      /我(?:搞|说|记)错了/u,
      /(?:^|[，,。；;！!\s])(?:以后|今后|从现在起|之后)(?:不要|别|不用|不再)/u,
      /(?:^|[，,。；;！!\s])我(?:以后|今后|现在)?改用/u,
      /(?:^|[，,。；;！!\s])改用/u,
      /不是[^。；;！!？?\n]{1,60}而是/u,
    ],
  },
  {
    kind: 'promise',
    patterns: [
      /我(?:郑重)?承诺/u,
      /我(?:保证|担保)/u,
      /我答应/u,
      /(?:^|[，,。；;！!\s])(?:以后|今后|之后|下次)我会/u,
    ],
  },
  {
    kind: 'preference',
    patterns: [
      /我更喜欢/u,
      /我更?偏好/u,
      /我(?:个人)?默认用/u,
      /我(?:的)?习惯/u,
      /(?:^|[，,。；;！!\s])(?:以后|今后|之后)(?:都|就)?(?:这样|按这个|这么)/u,
      /(?:^|[，,。；;！!\s])默认(?:用|采用)/u,
      /(?:^|[，,。；;！!\s])以后(?:都|就)用/u,
    ],
  },
  {
    kind: 'fact',
    patterns: [
      /^(?:请|请你|麻烦你?|帮我)?(?:记住|记一下|记下来|记着|别忘了|不要忘了|不要忘记)/u,
      /我明确记得/u,
      /事实是/u,
    ],
  },
]

function stripSentenceLead(text) {
  return text.replace(/^[\s\-*•·>]+/u, '')
}

function sentencesOf(text) {
  const out = []
  for (const line of String(text).split(/\r?\n/u)) {
    for (const part of line.split(/[。！!？?；;]+/u)) {
      const trimmed = part.trim()
      if (trimmed !== '') out.push(trimmed)
    }
  }
  return out
}

/**
 * 明确用户表达检测：优先 correction > promise > preference > fact；同种取最靠前的一处。
 * 只认强第一人称 / 句首祈使；不解析反讽、引用（局限见设计 §4）。
 */
export function declarationKindOf(text) {
  if (typeof text !== 'string' || text.trim() === '') return null
  let best = null
  for (const sentence of sentencesOf(text)) {
    const chunk = stripSentenceLead(sentence)
    for (let priority = 0; priority < DECLARATION_RULES.length; priority += 1) {
      const rule = DECLARATION_RULES[priority]
      const found = firstMatchIndex(chunk, rule.patterns)
      if (found === null) continue
      // 引语/他人转述/否定/不确定一律不算用户明确声明（宁可漏判，不误升级）。
      // 注意：规则里部分 pattern 带前导分隔符，found.index 可能指向分隔符；prefix 仍正确包含引语和否定词。
      if (isNonUserDeclaration(chunk, found.index)) break
      if (rule.kind !== 'fact' && looksAdvisory(chunk, found.index)) break
      const candidate = { priority, kind: rule.kind, marker: found.marker, line: sentence }
      if (best === null || candidate.priority < best.priority) best = candidate
      else if (candidate.priority === best.priority) { /* 保持最早 */ }
      break // 同一句内只取最高优先种类
    }
  }
  if (best === null) return null
  return { kind: best.kind, marker: best.marker, line: best.line }
}

function normalizeForBigram(text) {
  const lowered = String(text === undefined || text === null ? '' : text).toLowerCase()
  let out = ''
  for (const ch of lowered) {
    if (/[\p{Script=Han}a-z0-9]/u.test(ch)) out += ch
  }
  return out
}

function bigramsOf(normalized) {
  const chars = Array.from(normalized)
  const set = new Set()
  for (let i = 0; i + 1 < chars.length; i += 1) set.add(chars[i] + chars[i + 1])
  return set
}

/** 词面支撑：归一化 CJK/alnum bigram 交集≥2，或包含且较短一方长度≥4。 */
export function declarationMatchesStatement(declaration, statement) {
  const declarationLine = typeof declaration === 'string'
    ? declaration
    : (declaration && typeof declaration === 'object' ? (declaration.line || declaration.text || '') : '')
  const statementText = typeof statement === 'string'
    ? statement
    : (statement && typeof statement === 'object' ? (statement.statement || statement.text || '') : '')
  const left = normalizeForBigram(declarationLine)
  const right = normalizeForBigram(statementText)
  if (left === '' || right === '') return false
  if (left.includes(right) || right.includes(left)) {
    if (Math.min(Array.from(left).length, Array.from(right).length) >= 4) return true
  }
  const a = bigramsOf(left)
  const b = bigramsOf(right)
  if (a.size === 0 || b.size === 0) return false
  let shared = 0
  for (const gram of a) if (b.has(gram)) shared += 1
  return shared >= 2
}

/* -------------------------------------------------------------------------- */
/* 经验治理（§3）                                                              */
/* -------------------------------------------------------------------------- */

function originOfRow(row) {
  const origin = String((row && row.origin) || '').trim().toLowerCase()
  if (origin === 'auto') return 'auto'
  if (origin === 'external') return 'external'
  if (origin === 'manual') return 'manual'
  const existing = row && row.governance && row.governance.source ? normalizeSourceKind(row.governance.source.kind) : ''
  if (existing === 'auto-record') return 'auto'
  if (existing === 'external-record') return 'external'
  if (existing === 'explicit-record') return 'manual'
  return ''
}

export function experienceSourceOf(row, options = {}) {
  const now = resolveNow(options.now)
  const origin = originOfRow(row)
  const kind = origin === 'auto' ? 'auto-record' : origin === 'external' ? 'external-record' : 'explicit-record'
  return withSourceKind({
    sessionId: row && row.sessionId,
    turn: row && row.turn,
    cwd: row && row.cwd,
    recordedAt: (row && (row.registeredAt || row.ts || row.createdAt)) || now,
    pageId: row && row.pageId,
    eventId: row && row.eventId,
  }, kind)
}

export function evaluateExperienceGovernance(row, options = {}) {
  const input = row && typeof row === 'object' ? row : {}
  const now = resolveNow(options.now)
  const nowMs = Date.parse(now)
  const existing = input.governance && typeof input.governance === 'object' ? input.governance : null
  const source = normalizeSource(options.source !== undefined ? options.source : (existing && existing.source))
    || experienceSourceOf(input, { now })
  const observedAt = isoOf(options.observedAt) || isoOf(existing && existing.observedAt)
    || isoOf(input.observedAt) || isoOf(input.registeredAt) || isoOf(input.ts) || isoOf(input.createdAt) || now
  // 治理来源（options.source）显式给出了 cwd/sessionId 时也参与范围推导（如 memory-governance 构建器仅传来源的场景）。
  const scopeEntity = {
    ...input,
    ...(input.cwd ? {} : (source && source.cwd ? { cwd: source.cwd } : {})),
    ...(input.sessionId ? {} : (source && source.sessionId ? { sessionId: source.sessionId } : {})),
  }
  const scope = deriveScope(scopeEntity, options.scope !== undefined ? options.scope : (existing && existing.scope && existing.scope !== 'unknown' ? existing.scope : undefined))
  const origin = originOfRow(input)

  const appliesTo = normalizeAppliesToObject(input.appliesTo)
  const appliesProvided = appliesTo !== null
  const reviewNote = reviewNoteOf(input)
  const reviewNoteProvided = reviewNote !== ''
  const reviewAfterRaw = input.reviewAfter !== undefined && input.reviewAfter !== null && String(input.reviewAfter).trim() !== ''
    ? normalizeEvidenceDate(input.reviewAfter)
    : null
  const reviewAfterMs = reviewAfterRaw === null ? NaN : Date.parse(reviewAfterRaw)
  const reviewAfterProvided = reviewAfterRaw !== null
  const reviewAfterExpired = reviewAfterProvided && Number.isFinite(reviewAfterMs) && reviewAfterMs <= nowMs
  const { feedback, lastResult } = feedbackCountsOf(input)
  const lastVerified = isoOf(input.lastVerifiedAt)
  const verifiedByManual = input.verifiedBy === 'manual' && lastVerified !== ''

  const evidence = {
    appliesTo: appliesProvided ? 'provided' : 'missing',
    notApplicable: 'not-provided',
    reviewNote: reviewNoteProvided ? 'provided' : 'missing',
    reviewAfter: reviewAfterProvided ? (reviewAfterExpired ? 'expired' : 'provided') : 'missing',
    verification: 'none',
    feedback,
  }
  const missing = []
  if (!appliesProvided) missing.push('appliesTo')
  missing.push('notApplicable')
  if (!reviewNoteProvided) missing.push('reviewNote')
  if (!reviewAfterProvided) missing.push('reviewAfter')

  let level = 'candidate'
  let reason = ''
  let confirmedBy = null

  const denom = feedback.helped + feedback.hurt
  const ratioOk = denom > 0 && feedback.helped / denom >= 0.8
  const feedbackQualified = feedback.helped >= 3 && ratioOk
  const negativeFeedback = feedback.hurt > feedback.helped || (lastResult === 'hurt' && !feedbackQualified)
  const explicitEvidence = origin === 'manual'
    && source && source.kind === 'explicit-record'
    && appliesProvided && reviewNoteProvided && reviewAfterProvided && Number.isFinite(reviewAfterMs) && reviewAfterMs > nowMs

  if (input.deleted_at) {
    reason = 'lifecycle-deleted'
  } else if (input.superseded_by) {
    reason = 'lifecycle-superseded'
  } else if (input.retired_at) {
    reason = 'lifecycle-retired'
  } else if (input.stale_at) {
    reason = 'lifecycle-stale'
  } else if (reviewAfterExpired) {
    reason = 'review-expired'
  } else if (negativeFeedback) {
    reason = 'negative-feedback'
  } else if (feedbackQualified) {
    level = 'trusted'
    reason = 'feedback-qualified'
    evidence.verification = 'feedback'
  } else if (verifiedByManual) {
    // 已过期在上面拦掉；这里 reviewAfter 给且合法即未过期，缺失不看不足
    const manualAfterOk = !reviewAfterProvided || (Number.isFinite(reviewAfterMs) && reviewAfterMs > nowMs)
    if (manualAfterOk) {
      level = 'trusted'
      reason = 'manual-reviewed'
      confirmedBy = 'user'
      evidence.verification = 'manual-review'
    } else {
      reason = 'evidence-incomplete'
    }
  } else if (explicitEvidence) {
    level = 'trusted'
    reason = 'explicit-evidence-complete'
    confirmedBy = 'user'
  } else if (origin === 'auto') {
    reason = 'auto-recorded'
  } else if (origin === 'external') {
    reason = 'external-unverified'
  } else if (origin === 'manual') {
    reason = 'evidence-incomplete'
  } else {
    reason = 'unconfirmed'
  }

  const workspaceKey = workspaceKeyOf((source && source.cwd) || input.cwd || (existing && existing.source && existing.source.cwd) || '')
  return {
    version: GOVERNANCE_VERSION,
    kind: 'experience',
    level,
    reason,
    source,
    scope,
    workspaceKey,
    observedAt,
    evaluatedAt: now,
    confirmedBy,
    missing,
    evidence,
  }
}

export function buildExperienceGovernance(experience, options = {}) {
  const row = experience && typeof experience === 'object' ? experience : {}
  const now = resolveNow(options.now)
  const source = options.source !== undefined
    ? normalizeSource(options.source)
    : experienceSourceOf(row, { now })
  return evaluateExperienceGovernance(row, { ...options, now, source })
}

/* -------------------------------------------------------------------------- */
/* 原子 / 主题治理（§2、§4）                                                    */
/* -------------------------------------------------------------------------- */

function sourceFromContext(options = {}, extra = {}) {
  const job = options.job && typeof options.job === 'object' ? options.job : {}
  const page = options.page && typeof options.page === 'object' ? options.page : {}
  const explicit = options.source && typeof options.source === 'object' ? options.source : {}
  const now = resolveNow(options.now)
  const built = {
    kind: 'session-consolidation',
    sessionId: options.sessionId ?? job.sessionId ?? page.sessionId ?? (extra.atomic && extra.atomic.sessionId),
    cwd: options.cwd ?? job.cwd,
    pageId: options.pageId ?? job.pageId ?? page.pageId ?? (extra.atomic && extra.atomic.pageId),
    eventId: options.eventId ?? extra.atomic?.eventId,
    eventSeq: options.eventSeq ?? extra.atomic?.eventSeq,
    jobKey: options.jobKey ?? job.key,
    startSeq: job.startSeq ?? page.seqFrom,
    endSeq: job.endSeq ?? page.seqTo,
    recordedAt: (page.createdAt || job.createdAt || now),
  }
  const merged = { ...built, ...explicit }
  if (merged.kind === undefined || merged.kind === null || merged.kind === '') merged.kind = 'session-consolidation'
  return normalizeSource(merged) || normalizeSource({ kind: 'session-consolidation', recordedAt: now })
}

function resolveDeclaration(atomic, options = {}, page = {}) {
  if (options.declaration && typeof options.declaration === 'object' && typeof options.declaration.kind === 'string') {
    return options.declaration
  }
  const textCandidates = [options.declarationText, options.userText, options.sourceText, options.text]
  for (const candidate of textCandidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') return declarationKindOf(candidate)
  }
  if (typeof atomic.declarationText === 'string' && atomic.declarationText.trim() !== '') {
    return declarationKindOf(atomic.declarationText)
  }
  if (typeof page.text === 'string' && page.text.trim() !== '') return declarationKindOf(page.text)
  return null
}

export function buildAtomGovernance(atomic, options = {}) {
  const atom = atomic && typeof atomic === 'object' ? atomic : { statement: String(atomic === undefined || atomic === null ? '' : atomic) }
  const statement = String(atom.statement ?? atom.text ?? atom.content ?? '')
  const rawKind = options.kind !== undefined ? options.kind : (atom.kind !== undefined ? atom.kind : atom.rawKind)
  const kind = kindOfAtomicKind(rawKind)
  const page = options.page && typeof options.page === 'object' ? options.page : {}
  const job = options.job && typeof options.job === 'object' ? options.job : {}
  // 重跑同一 job 必须字节稳定：优先显式 now，其次 page/job 的 createdAt，最后才用运行时钟。
  const now = isoOf(options.now) || isoOf(page.createdAt) || isoOf(job.createdAt) || resolveNow(null)
  const source = sourceFromContext({ ...options, now }, { atomic: atom })
  const scope = deriveScope({ scope: options.scope ?? atom.scope, cwd: source.cwd || options.cwd, sessionId: source.sessionId })
  const workspaceKey = workspaceKeyOf(source.cwd || options.cwd || job.cwd || '')
  const observedAt = isoOf(options.observedAt) || isoOf(atom.observedAt) || isoOf(page.createdAt) || isoOf(job.createdAt) || now
  const declaration = resolveDeclaration(atom, options, page)

  let level = 'context'
  let reason = 'episodic-context'
  let confirmedBy = null
  if (kind === 'fact') {
    level = 'context'
    reason = 'unverified-fact'
  } else if (kind === 'preference' || kind === 'promise' || kind === 'correction') {
    level = 'candidate'
    reason = 'auto-extracted'
  } else if (kind === 'experience' || kind === 'theme') {
    level = 'context'
    reason = kind === 'theme' ? 'theme-context' : 'episodic-context'
  }
  if (ATOMIC_DECLARABLE_KINDS.includes(kind) && declaration !== null && typeof declaration === 'object'
    && declaration.kind === kind && declarationMatchesStatement(declaration, statement)) {
    level = 'trusted'
    reason = 'user-explicit-' + kind
    confirmedBy = 'user'
  }

  return {
    version: GOVERNANCE_VERSION,
    kind,
    level,
    reason,
    source,
    scope,
    workspaceKey,
    observedAt,
    evaluatedAt: now,
    confirmedBy,
    missing: [],
    evidence: emptyEvidence(),
  }
}

export function buildThemeGovernance(theme, options = {}) {
  const page = options.page && typeof options.page === 'object' ? options.page : {}
  const job = options.job && typeof options.job === 'object' ? options.job : {}
  const node = theme && typeof theme === 'object' ? theme : {}
  // 同 buildAtomGovernance：稳定时间优先，不让同一 job 重跑时 evaluatedAt 漂移。
  const now = isoOf(options.now) || isoOf(page.createdAt) || isoOf(job.createdAt) || resolveNow(null)
  const source = sourceFromContext({ ...options, now }, { atomic: node })
  const scope = deriveScope({ scope: options.scope ?? node.scope ?? (node.attributes && node.attributes.scope), cwd: source.cwd || options.cwd, sessionId: source.sessionId })
  const workspaceKey = workspaceKeyOf(source.cwd || options.cwd || job.cwd || '')
  const observedAt = isoOf(options.observedAt) || isoOf(node.observedAt) || isoOf(page.createdAt) || isoOf(job.createdAt) || now
  return {
    version: GOVERNANCE_VERSION,
    kind: 'theme',
    level: 'context',
    reason: 'theme-context',
    source,
    scope,
    workspaceKey,
    observedAt,
    evaluatedAt: now,
    confirmedBy: null,
    missing: [],
    evidence: emptyEvidence(),
  }
}

/* -------------------------------------------------------------------------- */
/* 读侧视图与被动准入                                                          */
/* -------------------------------------------------------------------------- */

export function sourceLabelOf(source) {
  const raw = source && typeof source === 'object' ? source : (typeof source === 'string' ? { kind: source } : null)
  if (raw === null) return '未提供'
  const kind = normalizeSourceKind(raw.kind)
  if (kind === '') return '未提供'
  return SOURCE_LABELS[kind] || '未提供'
}

export function scopeLabelOf(scope) {
  const normalized = normalizeScope(scope)
  return SCOPE_LABELS[normalized] || '未知'
}

export function governanceLabelOf(level, kind) {
  const normalized = String(level || '').trim().toLowerCase()
  if (normalized === 'trusted') return '可信'
  if (normalized === 'candidate') return '候选'
  if (normalized === 'context') return normalizeMemoryKind(kind) === 'theme' ? '主题摘要' : '情景上下文'
  if (normalized === 'legacy') return '旧数据/未验证'
  return '候选'
}

function looksLikeGovernance(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && typeof value.level === 'string'
    && ['trusted', 'candidate', 'context', 'legacy'].includes(value.level)
    && (value.version !== undefined || value.kind !== undefined) && value.legacy !== true
}

function rawGovernanceOf(input) {
  if (input === null || input === undefined) return null
  if (typeof input !== 'object') return null
  if (looksLikeGovernance(input)) return input
  if (looksLikeGovernance(input.governance)) return input.governance
  if (input.attributes && typeof input.attributes === 'object' && looksLikeGovernance(input.attributes.governance)) {
    return input.attributes.governance
  }
  return null
}

function inferKindOf(input, options = {}) {
  const explicit = options.kind !== undefined ? options.kind : (input && input.kind)
  if (input && typeof input === 'object') {
    const attributes = input.attributes && typeof input.attributes === 'object' ? input.attributes : null
    if (input.granularity === 'theme') return 'theme'
    if (input.granularity === 'atomic') {
      const raw = input.kind !== undefined ? input.kind : (attributes && attributes.kind)
      if (raw === 'experience') return 'experience'
      return kindOfAtomicKind(raw)
    }
    if (attributes && attributes.experienceId !== undefined) return 'experience'
    if (input.kind === 'experience' || input.intent !== undefined || input.action !== undefined || input.typeId !== undefined) return 'experience'
    if (input.kind === 'theme') return 'theme'
    if (typeof input.kind === 'string') return normalizeMemoryKind(input.kind)
  }
  if (explicit !== undefined) return normalizeMemoryKind(explicit, 'experience')
  return 'experience'
}

function inferObservedAtOf(input) {
  if (input === null || input === undefined || typeof input !== 'object') return null
  const attributes = input.attributes && typeof input.attributes === 'object' ? input.attributes : null
  const raw = input.ts || input.registeredAt || input.createdAt || input.observedAt
    || (attributes && (attributes.observedAt || attributes.createdAt || attributes.ts)) || null
  if (raw === null || raw === undefined || String(raw).trim() === '') return null
  return isoOf(raw) || String(raw).trim()
}

export function legacyGovernanceView(input, options = {}) {
  return {
    legacy: true,
    version: null,
    kind: inferKindOf(input, options),
    level: 'legacy',
    label: LEVEL_LABELS.legacy,
    reason: 'legacy-unverified',
    source: '未提供',
    sourceKind: null,
    sourceDetail: null,
    scope: 'unknown',
    workspaceKey: '',
    observedAt: inferObservedAtOf(input),
    evaluatedAt: null,
    confirmedBy: null,
    missing: [...EXPERIENCE_EVIDENCE_ITEMS],
    evidence: emptyEvidence(),
  }
}

export function governanceViewOf(input, options = {}) {
  const raw = rawGovernanceOf(input)
  if (raw === null) return legacyGovernanceView(input, options)
  const kind = normalizeMemoryKind(raw.kind, inferKindOf(input, options))
  const rawLevel = String(raw.level || '').trim().toLowerCase()
  const level = ['trusted', 'candidate', 'context', 'legacy'].includes(rawLevel) ? rawLevel : 'candidate'
  const source = normalizeSource(raw.source)
  const hasSourceKind = source !== null && source.kind !== undefined
  const evidence = normalizeEvidence(raw.evidence, emptyEvidence())
  const missing = Array.isArray(raw.missing) ? raw.missing.map((item) => String(item)) : []
  return {
    legacy: level === 'legacy',
    version: raw.version !== undefined ? raw.version : GOVERNANCE_VERSION,
    kind,
    level,
    label: governanceLabelOf(level, kind),
    reason: cleanText(raw.reason) || (level === 'legacy' ? 'legacy-unverified' : ''),
    source: hasSourceKind ? (SOURCE_LABELS[source.kind] || '未提供') : '未提供',
    sourceKind: hasSourceKind ? source.kind : null,
    sourceDetail: hasSourceKind ? source : null,
    scope: normalizeScope(raw.scope),
    workspaceKey: workspaceKeyOfEntry(input, raw),
    observedAt: isoOf(raw.observedAt) || null,
    evaluatedAt: isoOf(raw.evaluatedAt) || null,
    confirmedBy: raw.confirmedBy === 'user' ? 'user' : null,
    missing,
    evidence,
  }
}

export function passiveEligibilityOf(entry, options = {}) {
  const modeInput = typeof options === 'string'
    ? options
    : (options && typeof options === 'object' ? (options.mode !== undefined ? options.mode : options.governanceMode) : undefined)
  const mode = normalizeGovernanceMode(modeInput === undefined ? 'on' : modeInput)
  const view = governanceViewOf(entry)
  if (mode !== 'on') {
    return { eligible: true, enforced: false, level: view.level, legacy: view.legacy === true, kind: view.kind, reason: 'not-enforced', mode }
  }
  if (view.legacy === true || view.level === 'legacy') {
    return { eligible: true, enforced: true, level: 'legacy', legacy: true, kind: view.kind, reason: 'legacy', mode }
  }
  const eligible = view.level === 'trusted' || view.level === 'context'
  return {
    eligible,
    enforced: true,
    level: view.level,
    legacy: false,
    kind: view.kind,
    reason: eligible ? view.level : 'candidate',
    mode,
  }
}

export function isPassivelyEligible(entry, options = {}) {
  return passiveEligibilityOf(entry, options).eligible === true
}

/**
 * P2 作用域准入（与可信治理独立）。mode!=='on' 恒允许且 enforced=false；
 * on：legacy（旧无 governance）兼容允许；global 允许；workspace 需 context.workspaceKey 非空且等于条目 workspaceKey；
 * session 需 context.sessionId 非空且等于条目来源/自身 sessionId；unknown 一律拒绝。
 * @returns {{eligible:boolean, enforced:boolean, reason:string}}
 */
export function scopeEligibilityOf(input, context = {}) {
  const ctx = context && typeof context === 'object' ? context : {}
  const mode = normalizeGovernanceMode(ctx.mode !== undefined ? ctx.mode : ctx.governanceMode)
  if (mode !== 'on') return { eligible: true, enforced: false, reason: 'not-enforced' }
  const raw = rawGovernanceOf(input)
  if (raw === null) return { eligible: true, enforced: true, reason: 'legacy' }
  const scope = normalizeScope(raw.scope)
  if (scope === 'global') return { eligible: true, enforced: true, reason: 'global' }
  if (scope === 'workspace') {
    const ctxKey = typeof ctx.workspaceKey === 'string' ? ctx.workspaceKey.trim() : ''
    if (ctxKey === '') return { eligible: false, enforced: true, reason: 'workspace-unknown' }
    const entryKey = workspaceKeyOfEntry(input, raw)
    if (entryKey === '' || entryKey !== ctxKey) return { eligible: false, enforced: true, reason: 'workspace-mismatch' }
    return { eligible: true, enforced: true, reason: 'workspace' }
  }
  if (scope === 'session') {
    const ctxSid = typeof ctx.sessionId === 'string' ? ctx.sessionId.trim() : ''
    if (ctxSid === '') return { eligible: false, enforced: true, reason: 'session-mismatch' }
    const attrs = input && typeof input === 'object' && input.attributes && typeof input.attributes === 'object' ? input.attributes : {}
    const source = raw.source && typeof raw.source === 'object' ? raw.source : (raw.sourceDetail && typeof raw.sourceDetail === 'object' ? raw.sourceDetail : {})
    const candidates = [source.sessionId, input && input.sessionId, input && input.source && input.source.sessionId, attrs.sessionId]
    const matched = candidates.some((sid) => typeof sid === 'string' && sid.trim() !== '' && sid.trim() === ctxSid)
    return matched ? { eligible: true, enforced: true, reason: 'session' } : { eligible: false, enforced: true, reason: 'session-mismatch' }
  }
  return { eligible: false, enforced: true, reason: 'scope-unknown' }
}

/** P2 统计 helper：按“假设切到 on”统计一组条目的作用域分布与会被过滤的条数（shadow 记账用，不改输出）。 */
export function scopeDistributionOf(inputs, context = {}) {
  const entries = Array.isArray(inputs) ? inputs : []
  const ctx = context && typeof context === 'object' ? context : {}
  const stats = { mode: 'on', total: entries.length, eligible: 0, wouldFilter: 0, byScope: { workspace: 0, global: 0, session: 0, unknown: 0, legacy: 0 }, byReason: {} }
  for (const entry of entries) {
    const raw = rawGovernanceOf(entry)
    const scopeLabel = raw === null ? 'legacy' : normalizeScope(raw.scope)
    stats.byScope[scopeLabel] = (stats.byScope[scopeLabel] || 0) + 1
    const verdict = scopeEligibilityOf(entry, { mode: 'on', workspaceKey: ctx.workspaceKey, sessionId: ctx.sessionId })
    if (verdict.eligible) stats.eligible += 1
    else {
      stats.wouldFilter += 1
      stats.byReason[verdict.reason] = (stats.byReason[verdict.reason] || 0) + 1
    }
  }
  return stats
}

/* -------------------------------------------------------------------------- */
/* 图节点还原与渲染辅助                                                        */
/* -------------------------------------------------------------------------- */

export function experienceFromNode(node) {
  if (!node || typeof node !== 'object') return null
  const attributes = node.attributes && typeof node.attributes === 'object' ? node.attributes : {}
  const id = attributes.experienceId === undefined || attributes.experienceId === null ? '' : String(attributes.experienceId)
  if (id === '') return null
  const governance = attributes.governance && typeof attributes.governance === 'object' ? attributes.governance : null
  const sourceKind = governance && governance.source ? normalizeSourceKind(governance.source.kind) : ''
  const origin = attributes.origin === 'auto' || attributes.origin === 'external' || attributes.origin === 'manual'
    ? attributes.origin
    : (sourceKind === 'auto-record' ? 'auto' : sourceKind === 'external-record' ? 'external' : sourceKind === 'explicit-record' ? 'manual' : '')
  const row = {
    id,
    intent: typeof attributes.intent === 'string' ? attributes.intent : '',
    action: typeof attributes.action === 'string' ? attributes.action : '',
    outcome: typeof attributes.outcome === 'string' ? attributes.outcome : undefined,
    G: Number.isFinite(Number(attributes.G)) ? Number(attributes.G) : 0,
    typeName: typeof attributes.typeName === 'string' ? attributes.typeName : undefined,
    family: typeof attributes.family === 'string' ? attributes.family : undefined,
    context: Array.isArray(attributes.tags) ? attributes.tags : undefined,
    governance,
  }
  if (origin !== '') row.origin = origin
  for (const key of ['appliesTo', 'reviewAfter', 'review_note', 'reviewNote', 'verifiedBy', 'lastVerifiedAt', 'feedback', 'registeredAt', 'ts', 'cwd', 'sessionId', 'turn', 'retired_at', 'stale_at', 'superseded_by', 'deleted_at', 'scope']) {
    if (attributes[key] !== undefined) row[key] = attributes[key]
  }
  return row
}

export function governanceMetaOf(viewInput) {
  const view = viewInput && typeof viewInput === 'object' && viewInput.label !== undefined && viewInput.legacy !== undefined
    ? viewInput
    : governanceViewOf(viewInput)
  const detail = view.sourceDetail && typeof view.sourceDetail === 'object' ? view.sourceDetail : null
  let sourceShort = view.source || '未提供'
  if (detail !== null) {
    const ids = []
    if (typeof detail.pageId === 'string' && detail.pageId !== '') ids.push('页 ' + detail.pageId.slice(0, 8))
    if (typeof detail.sessionId === 'string' && detail.sessionId !== '') ids.push('会话 ' + detail.sessionId.slice(0, 8))
    if (detail.jobKey && ids.length === 0) ids.push('job ' + String(detail.jobKey).slice(0, 8))
    if (ids.length > 0) sourceShort += '（' + ids.join('·') + '）'
    else if (detail.cwd && view.sourceKind === 'explicit-record') {
      const base = String(detail.cwd).split(/[\\/]/u).filter((part) => part !== '').pop()
      if (base) sourceShort += '（' + base + '）'
    }
  }
  const observedDate = view.observedAt ? String(view.observedAt).slice(0, 10) : '未提供'
  const scopeLabel = scopeLabelOf(view.scope)
  const levelLabel = view.label || governanceLabelOf(view.level, view.kind)
  const line = '来源：' + sourceShort + '｜范围：' + scopeLabel + '｜观察时间：' + observedDate + '｜' + levelLabel
  return { sourceLabel: view.source || '未提供', sourceShort, scopeLabel, observedDate, levelLabel, line }
}
