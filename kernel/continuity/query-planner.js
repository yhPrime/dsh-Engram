/**
 * M3 memory query planner (pure, deterministic).
 *
 * Decides whether a long-term retrieval is warranted at all and, if so,
 * builds a bounded QueryRecord. Short generic/status-only utterances never
 * become a long-term query; bound references either feed an explicit history
 * question or keep the turn on the current work without re-retrieval.
 */
import { canonicalStringify, sha256Hex } from './query-bundle.js'
import { GENERIC_WORDS, normalizeText, stripPunctuation, extractInformativeTerms, isGenericWord } from './m3-text.js'

export const MEMORY_QUERY_SCHEMA_VERSION = 1
export const MEMORY_QUERY_LIMITS = Object.freeze({ perChannelTopK: 20, rerankTopN: 16, maxSelected: 2, maxTokens: 400 })
export const DEFAULT_QUERY_DEADLINE_MS = 250
const MAX_SEMANTIC_CHARS = 160

/** Phrases that only drive the current work/card and never a long-term search by themselves. */
export const STATUS_ONLY_PHRASES = Object.freeze([
  '继续', '接着', '继续吧', '接着吧', '继续做', '接着做', '继续干', '接着干', '接着写', '继续写', '继续写完', '接着写完', '续写', '然后呢', '还有呢', '下一步', '现在呢', '开始吧', '好的', '好', '嗯', '做到哪', '做到哪儿', '做到哪了', '做到哪一步了', '进展如何', '进度如何', '怎么样了', '现在怎么样', '把它做完', '把它改完', '做完它', '改完它', '继续完成', '接着完成', '往下做', '接下来做什么', '下一步做什么',
  '上次那份报告接着写', '上次那份报告继续写', '和上次那个一起写', '把它和上次那个一起写', '接着写上次那份报告', '继续写上次那份报告',
])

/** Spoken acknowledgements are conversational glue, not a domain topic. */
const SOCIAL_STATUS_TOKENS = Object.freeze([
  '谢谢', '谢谢你', '谢了', '谢啦', '感谢', '多谢', '辛苦', '辛苦了', '辛苦啦', '啦', '呀', '啊', '哦', '嗯', '哈', '多谢了', '麻烦啦', '麻烦了', '麻烦', '拜托', '劳驾',
  '收到', '明白', '明白了', '了解', '了解了', '知道了', '没问题', '不客气', '加油', '早安', '午安', '晚安', '你好', '您好', '大家好',
  '怎么样', '怎么样呢', ' thanks', 'thank', 'thanks', 'thx', 'okay', 'ok', 'fine', 'great', 'cool', 'gotit', 'understood',
])
const STATUS_RAW_WORDS = new Set([...GENERIC_WORDS, ...SOCIAL_STATUS_TOKENS].map((token) => normalizeText(token).trim()).filter(Boolean))
const STATUS_VOCABULARY = Object.freeze(Array.from(new Set([...GENERIC_WORDS, ...SOCIAL_STATUS_TOKENS].flatMap((token) => {
  const compact = stripPunctuation(token)
  return compact ? [compact] : []
}))).sort((a, b) => b.length - a.length))

/**
 * Whole-utterance recognizer: every part is generic work/status/social glue.
 * This is deliberately a full segmentation, not a prefix match: a real topic
 * such as 发票报销 or SQLite must remain a long-term query even when wrapped in
 * 请/帮我看看/谢谢. It subsumes exact admin phrases and their punctuation and
 * word-order variants without turning into an unbounded phrase denylist.
 */
export function isStatusOnlyUtterance(value) {
  const normalized = normalizeText(typeof value === 'string' ? value : '').trim()
  const stripped = stripPunctuation(normalized)
  if (!stripped) return false
  if (STATUS_ONLY_PHRASES.includes(stripped)) return true
  const rawWords = normalized.split(/[^\p{L}\p{N}_]+/u).filter(Boolean)
  if (rawWords.length > 0 && rawWords.every((word) => STATUS_RAW_WORDS.has(word))) return true
  const reachable = new Uint8Array(stripped.length + 1)
  reachable[0] = 1
  for (let at = 0; at < stripped.length; at += 1) {
    if (!reachable[at]) continue
    for (const token of STATUS_VOCABULARY) {
      if (stripped.startsWith(token, at)) reachable[at + token.length] = 1
    }
  }
  return reachable[stripped.length] === 1
}

const EXPERIENCE_CUE = /(以前|曾经|历史|过往|过去|怎么解决|怎么处理|如何解决|如何避免|怎么应对|怎么绕开|踩过|遇到过|先例|借鉴|参考|经验|教训|相关案例|有没有类似|有没有相关)/
const CONTINUATION_CUE = /(接着写|继续写|接着做|继续做|接着干|继续干|续写|写完|改完|做完|做到|一起写|一起做|往下写|往下做|接着|继续)/

function clampText(text, max) {
  const chars = Array.from(text)
  return chars.length <= max ? text : chars.slice(0, max).join('')
}

function termsOf(text, weight) {
  return extractInformativeTerms(text).map((term) => ({ term, weight }))
}

function anchorText(resolution) {
  const parts = []
  for (const m of (resolution && resolution.mentions) || []) {
    if (m.status !== 'bound' || !m.resolved) continue
    const r = m.resolved
    if (r.title) parts.push(r.title)
    if (r.path) parts.push(r.path)
    if (r.commitSha) parts.push(r.commitSha)
    if (r.id) parts.push(r.id)
  }
  return parts.join(' ')
}

function noRetrieval(reason, extra = {}) {
  return Object.freeze({ schemaVersion: MEMORY_QUERY_SCHEMA_VERSION, needRetrieval: false, reason, ...extra })
}

/**
 * @param {object} bundle QueryContextBundle
 * @param {object} resolution ReferenceResolution
 * @param {object} [options] { dense?: 'auto'|'on'|'off', allowCrossScope?: boolean, sourceScopes?: string[], deadlineMs?: number, channels?: {dense} }
 */
export function planMemoryQuery(bundle, resolution, options = {}) {
  const b = bundle || {}
  const res = resolution || { status: 'none', mentions: [] }
  const text = b.utterance && typeof b.utterance.text === 'string' ? b.utterance.text : ''
  if (res.status === 'ambiguous') return noRetrieval('reference-ambiguous', { references: res.mentions || [] })
  if (res.status === 'unbound') return noRetrieval('reference-unbound', { references: res.mentions || [] })
  const normalized = normalizeText(text).trim()
  if (normalized === '') return noRetrieval('empty-utterance')
  const stripped = stripPunctuation(normalized)
  const anchors = []
  for (const m of res.mentions || []) {
    if (m.status !== 'bound' || !m.resolved) continue
    const a = { type: m.resolved.type, id: m.resolved.id }
    if (m.resolved.contentHash) a.contentHash = m.resolved.contentHash
    if (!anchors.some((x) => x.type === a.type && x.id === a.id)) anchors.push(a)
  }
  const anchored = anchors.length > 0
  const utteranceTerms = extractInformativeTerms(text)
  const anchorTerms = anchored ? extractInformativeTerms(anchorText(res)) : []
  const anchorTermSet = new Set(anchorTerms)
  const extraTerms = utteranceTerms.filter((t) => !anchorTermSet.has(t))
  const experienceCue = EXPERIENCE_CUE.test(normalized)
  const continuationCue = CONTINUATION_CUE.test(normalized)

  // Status/social-only wording is glue for the live card only while it stands
  // alone. A resolved artifact anchor plus an explicit history/experience
  // question (e.g. "上次那份报告…最后是怎么处理的？") is a real retrospective
  // lookup: its anchored topic lives in storage, not in the generic words of
  // the utterance. Anchored non-history turns still pass the narrower
  // continuation/no-new-terms guards below.
  if (!anchored && isStatusOnlyUtterance(text)) return noRetrieval('current-work-not-search')
  if (!anchored && utteranceTerms.length === 0) return noRetrieval('current-work-not-search')
  if (anchored && !experienceCue) {
    if (continuationCue) return noRetrieval('bound-artifact-continuation', { anchors: Object.freeze(anchors.map((a) => Object.freeze(a))) })
    if (extraTerms.length === 0) return noRetrieval('current-work-not-search', { anchors: Object.freeze(anchors.map((a) => Object.freeze(a))) })
  }

  // Weighted lexical terms: corrections > anchors > utterance > goal/open items.
  const weightByTerm = new Map()
  const addAll = (list, weight) => {
    for (const { term } of list) {
      if (isGenericWord(term)) continue
      weightByTerm.set(term, Math.max(weightByTerm.get(term) || 0, weight))
    }
  }
  const excludeTerms = []
  for (const c of b.corrections || []) {
    const newText = typeof c.term === 'string' ? c.term : ''
    const oldText = typeof c.oldTerm === 'string' ? c.oldTerm : ''
    addAll(termsOf(newText, 4), 4)
    if (oldText) {
      for (const t of extractInformativeTerms(oldText)) if (!excludeTerms.includes(t)) excludeTerms.push(t)
      // Only an explicit old wrong term is excluded; new term is the positive signal.
      weightByTerm.set(normalizeText(oldText), 0)
      weightByTerm.delete(normalizeText(oldText))
    }
  }
  addAll(termsOf(anchorText(res).replace(/[\\/]/g, ' ')), 3)
  addAll(utteranceTerms.map((term) => ({ term })), 2)
  if (b.work && typeof b.work.goal === 'string') addAll(termsOf(b.work.goal), 1)
  for (const item of (b.work && b.work.openItems) || []) addAll(termsOf(item.text || ''), 1)
  for (const ref of (b.work && b.work.verifiedDeliverables) || []) addAll(termsOf([ref.title, ref.path].filter(Boolean).join(' ')), 1)
  for (const t of excludeTerms) weightByTerm.delete(t)
  const should = [...weightByTerm.entries()].filter(([term, weight]) => weight > 0 && !isGenericWord(term)).map(([term, weight]) => Object.freeze({ term, weight }))
  if (should.length === 0) return noRetrieval('no-informative-query-terms')

  // Controlled semantic text: anchors + the utterance + a short goal/open-item hint; never the whole card.
  const parts = []
  if (anchored) parts.push(clampText(anchorText(res).replace(/\s+/g, ' ').trim(), 60))
  parts.push(clampText(normalized.replace(/\s+/g, ' ').trim(), 80))
  if (b.work && typeof b.work.goal === 'string' && b.work.goal.trim()) parts.push(clampText(b.work.goal.trim(), 30))
  if (b.work && b.work.openItems && b.work.openItems[0]) parts.push(clampText(b.work.openItems[0].text || '', 24))
  const semanticText = clampText(parts.filter(Boolean).join(' '), MAX_SEMANTIC_CHARS)

  const denseOpt = options.channels && options.channels.dense !== undefined ? options.channels.dense : (options.dense !== undefined ? options.dense : 'auto')
  const dense = (denseOpt === 'on' || denseOpt === 'off') ? denseOpt : 'auto'
  const scope = {
    workspaceKey: b.workspaceKey || '',
    scopeKey: b.scopeKey || '',
    allowCrossScope: options.allowCrossScope === true,
    sourceScopes: Array.isArray(options.sourceScopes) ? [...new Set(options.sourceScopes.filter((s) => typeof s === 'string' && s !== ''))] : [],
  }
  const deadlineMs = Number.isInteger(options.deadlineMs) && options.deadlineMs > 0 ? options.deadlineMs : DEFAULT_QUERY_DEADLINE_MS
  const limits = { ...MEMORY_QUERY_LIMITS, ...(options.limits || {}) }
  const core = {
    schemaVersion: MEMORY_QUERY_SCHEMA_VERSION,
    bundleHash: b.bundleHash || null,
    scope,
    anchors,
    semanticText,
    lexical: { should, excludeTerms },
    channels: { lexical: true, dense },
    limits,
    deadlineMs,
  }
  const queryId = 'mq_' + sha256Hex(canonicalStringify(core)).slice(0, 24)
  return Object.freeze({
    ...core,
    queryId,
    needRetrieval: true,
    scope: Object.freeze({ ...scope, sourceScopes: Object.freeze(scope.sourceScopes) }),
    anchors: Object.freeze(anchors.map((a) => Object.freeze(a))),
    semanticText,
    lexical: Object.freeze({ should: Object.freeze(should), excludeTerms: Object.freeze(excludeTerms) }),
    channels: Object.freeze(core.channels),
    limits: Object.freeze(limits),
  })
}

export default { planMemoryQuery, STATUS_ONLY_PHRASES, MEMORY_QUERY_LIMITS }
