/**
 * M3 reference resolver (pure, deterministic, no generative model).
 *
 * Binds demonstratives/ellipses to long-term memory pointers only when the
 * binding is unique inside the current scope. Never guesses: zero candidates
 * is unbound, two or more are ambiguous and listed (title/type/path only).
 */

const KIND_NOUNS = Object.freeze([
  ['报告', 'report'], ['文档', 'document'], ['文件', 'document'], ['方案', 'deliverable'],
  ['计划', 'deliverable'], ['决定', 'decision'], ['提交', 'commit'], ['代码', 'artifact'],
  ['表格', 'artifact'], ['记录', 'deliverable'], ['清单', 'deliverable'], ['数据', 'artifact'],
  ['总结', 'report'], ['设计', 'deliverable'], ['分析', 'report'], ['表', 'artifact'],
  ['问题', 'unknown'], ['内容', 'unknown'], ['东西', 'unknown'], ['任务', 'deliverable'], ['工作', 'deliverable'], ['项目', 'deliverable'], ['事情', 'unknown'],
])

const RETROSPECTIVE = /(上次|上一次|之前|此前|先前|刚才)(?:那|这)(?:份|篇|个|张|项|条)?(?:报告|文档|文件|方案|计划|决定|提交|代码|记录|产物|表格|数据|分析|总结|设计|清单|表)?|(?:上次|上一次|之前|此前|先前)(?:的)?(?:报告|文档|文件|方案|计划|决定|提交|代码|记录|产物|表格|数据|分析|总结|设计|清单)/g
const DEICTIC = /(?<!其)(它)|(?:这个|那个|这份|那份|这篇|那篇|这张|那张|这项|那项|该报告|该文档|该文件|该方案|该决定|该提交|上述(?:的)?(?:报告|文档|文件|方案|决定)?)/g
const PATH_TOKEN = /(?:[A-Za-z]:)?(?:[\\/][\w.\-\u4e00-\u9fff]+)+\.[A-Za-z0-9]{1,8}|[\w\-\u4e00-\u9fff]+\.(?:md|markdown|json|jsonl|js|mjs|cjs|ts|txt|docx?|xlsx?|pptx?|pdf|csv|html?)\b/gi
const SHA_TOKEN = /(?<![0-9a-z])[0-9a-f]{7,40}(?![0-9a-z])/gi
const CONTINUATION_TAIL = /^(\s*[，。,.!?！？；;、]|$|\s*(和|跟|与|一起|接着|继续|怎么|怎样|如何|是否|能|能否|要|帮|给|改|写|做|看看|看一下|呢|吧|啊|也|还|再|先|已|被|把|用|对|的))/

function norm(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase().replace(/\\/g, '/') : ''
}

function isRecord(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }

function kindOf(item) {
  return item.itemKind || item.type || 'deliverable'
}

function kindMatches(item, hint) {
  if (!hint || hint === 'unknown' || hint === 'deliverable') return true
  const kind = kindOf(item)
  if (hint === 'report') return kind === 'report' || kind === 'document' || (kind === 'artifact' && /\.(md|markdown|docx?|pdf|txt)$/i.test(item.path || ''))
  if (hint === 'document') return kind === 'document' || kind === 'report' || kind === 'artifact'
  if (hint === 'artifact') return kind === 'artifact' || kind === 'document' || kind === 'report'
  if (hint === 'commit') return kind === 'commit' || typeof item.commitSha === 'string'
  if (hint === 'decision') return kind === 'decision'
  if (hint === 'thread') return kind === 'thread'
  return kind === hint
}

function hintFromSurface(surface) {
  for (const [noun, kind] of KIND_NOUNS) {
    if (surface.endsWith(noun)) return kind
  }
  if (/提交|commit/i.test(surface)) return 'commit'
  return 'unknown'
}

function normalizeItem(raw, scopeKey) {
  if (!isRecord(raw)) return null
  const rawScope = raw.scopeKey ?? raw.scope_key
  if (rawScope !== undefined && rawScope !== null && rawScope !== scopeKey) return null
  const type = raw.itemKind || raw.item_kind || raw.type || 'deliverable'
  const id = raw.id || raw.itemId || raw.item_id
  if (typeof id !== 'string' || id === '') return null
  const out = { ...raw, type, id, scopeKey }
  if (!out.title) out.title = raw.name || raw.path || id
  return out
}

function candidateOf(item, why) {
  return Object.freeze({
    type: item.itemKind || item.type || 'deliverable',
    id: item.id,
    title: item.title || '',
    scopeKey: item.scopeKey,
    why,
  })
}

function resolvedOf(item) {
  const pointer = {}
  if (item.path || item.locatorPath || item.locator_path) pointer.path = item.path || item.locatorPath || item.locator_path
  if (item.commitSha) pointer.commitSha = item.commitSha
  if (item.originThreadId || item.threadId) pointer.threadId = item.originThreadId || item.threadId
  if (item.originRevisionId) pointer.revisionId = item.originRevisionId
  if (item.evidenceId || item.originEvidenceId) pointer.evidenceId = item.evidenceId || item.originEvidenceId
  return Object.freeze({
    type: item.itemKind || item.type || 'deliverable',
    id: item.id,
    title: item.title || '',
    scopeKey: item.scopeKey,
    verification: item.verification || 'unknown',
    ...(item.contentHash ? { contentHash: item.contentHash } : {}),
    ...(item.path || item.locatorPath || item.locator_path ? { path: item.path || item.locatorPath || item.locator_path } : {}),
    ...(item.commitSha ? { commitSha: item.commitSha } : {}),
    ...(item.originThreadId ? { originThreadId: item.originThreadId } : {}),
    pointer: Object.freeze(pointer),
  })
}

function listCandidates(items) {
  // Presentation order only (newest first, then title/id); never a relevance pick.
  return items.slice().sort((a, b) => String(b.observedAt || '').localeCompare(String(a.observedAt || '')) || String(a.title || '').localeCompare(String(b.title || '')) || String(a.id).localeCompare(String(b.id)))
}

function decide(items, { rule, why }) {
  if (items.length === 1) {
    return { status: 'bound', resolved: resolvedOf(items[0]), rule }
  }
  if (items.length > 1) {
    return { status: 'ambiguous', candidates: listCandidates(items).slice(0, 3).map((item) => candidateOf(item, why)), rule: 'none' }
  }
  return { status: 'unbound', rule: 'none' }
}

function detectMentions(utterance, items) {
  const text = utterance
  const found = []
  // [start,end) always indexes the real utterance; kindHint is derived from the sliced surface unless supplied.
  const push = (start, end, kindHint, source) => {
    if (start < 0 || end <= start) return
    const surface = text.slice(start, end)
    found.push({ start, end, surface, kindHint: kindHint || hintFromSurface(surface), source })
  }
  for (const m of text.matchAll(RETROSPECTIVE)) {
    push(m.index, m.index + m[0].length, hintFromSurface(m[0]), 'retrospective')
  }
  for (const m of text.matchAll(PATH_TOKEN)) {
    push(m.index, m.index + m[0].length, 'unknown', 'path')
  }
  for (const m of text.matchAll(SHA_TOKEN)) {
    const token = m[0]
    if (!/[0-9]/.test(token) || !/[a-f]/i.test(token)) continue
    push(m.index, m.index + m[0].length, 'commit', 'sha')
  }
  for (const m of text.matchAll(DEICTIC)) {
    const surface = m[0]
    const end = m.index + surface.length
    if (surface === '它') { push(m.index, end, 'unknown', 'deictic'); continue }
    if (/^(该|上述)/.test(surface) || (surface.length > 2 && surface !== '这个' && surface !== '那个')) {
      push(m.index, end, hintFromSurface(surface), 'deictic'); continue
    }
    const rest = text.slice(end)
    const noun = KIND_NOUNS.find(([n]) => rest.startsWith(n))
    if (noun) { push(m.index, end + noun[0].length, noun[1], 'deictic-noun'); continue }
    if (CONTINUATION_TAIL.test(rest)) push(m.index, end, 'unknown', 'deictic')
    // Otherwise the demonstrative modifies an explicit topic noun ("这个 SQLite 迁移"); not a reference mention.
  }
  // Explicit item ids / titles present verbatim in the utterance.
  for (const item of items) {
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    if (title.length >= 2 && !/^(报告|文档|文件|方案|计划|决定|提交)$/.test(title)) {
      const idx = text.indexOf(title)
      if (idx >= 0) push(idx, idx + title.length, item.itemKind || item.type, 'title')
    }
    const id = String(item.id)
    if (id.length >= 4) {
      const idx = text.indexOf(id)
      if (idx >= 0) push(idx, idx + id.length, item.itemKind || item.type, 'id')
    }
  }
  // Longest match wins at overlaps; otherwise earliest first.
  found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
  const kept = []
  let lastEnd = -1
  for (const m of found) {
    if (m.start < lastEnd) continue
    kept.push(m)
    lastEnd = m.end
  }
  return kept
}

function resolveOne(mention, ctx) {
  const { items, bundle, snapshot, text } = ctx
  const surface = mention.surface
  const normSurface = norm(surface)
  const active = items.filter((i) => (i.status === undefined || i.status === 'active'))
  const verified = active.filter((i) => i.verification === 'verified' || i.confirmed === true)

  if (mention.source === 'path') {
    const matches = active.filter((i) => {
      const p = norm(i.path || i.locatorPath || i.locator_path)
      return p !== '' && (p === normSurface || p.endsWith('/' + normSurface.replace(/^\/+/, '')))
    })
    return { ...decide(matches, { rule: 'exact_path', why: '路径匹配' }), rule: matches.length === 1 ? 'exact_path' : 'none' }
  }
  if (mention.source === 'sha') {
    const sha = surface.toLowerCase()
    const matches = active.filter((i) => typeof i.commitSha === 'string' && i.commitSha.toLowerCase().startsWith(sha))
    return { ...decide(matches, { rule: 'exact_id', why: '提交哈希前缀匹配' }), rule: matches.length === 1 ? 'exact_id' : 'none' }
  }
  if (mention.source === 'id') {
    const matches = active.filter((i) => i.id === surface)
    return { ...decide(matches, { rule: 'exact_id', why: '条目 ID 精确匹配' }), rule: matches.length === 1 ? 'exact_id' : 'none' }
  }
  if (mention.source === 'title') {
    const matches = active.filter((i) => norm(i.title) === normSurface)
    return { ...decide(matches, { rule: 'exact_alias', why: '标题精确匹配' }), rule: matches.length === 1 ? 'exact_alias' : 'none' }
  }
  const hint = mention.kindHint
  if (mention.source === 'retrospective') {
    const matches = verified.filter((i) => kindMatches(i, hint))
    return decide(matches, { rule: 'unique_antecedent', why: '同作用域已核验' + (hint !== 'unknown' ? hint : '条目') })
  }
  // Deictic/elliptic mention: only a referenced slot of the current work.
  const scoped = verified.filter((i) => kindMatches(i, hint))
  const recentlyNamed = Array.isArray(snapshot.recentlyNamed) ? snapshot.recentlyNamed : []
  const namedKeys = new Set(recentlyNamed.map((r) => (isRecord(r) ? String(r.id ?? '') : String(r))))
  const namedMatches = scoped.filter((i) => namedKeys.has(String(i.id)))
  if (namedMatches.length === 1) return { ...decide(namedMatches, { rule: 'unique_antecedent', why: '本轮之前用户点名的实体' }) }
  if (namedMatches.length > 1) return { ...decide(namedMatches, { rule: 'unique_antecedent', why: '用户点名候选' }) }
  const currentThread = bundle.binding.threadId
  const currentDeliverables = scoped.filter((i) => i.originThreadId === currentThread || (i.type === 'deliverable' && !i.originThreadId))
  if (currentDeliverables.length >= 1) return decide(currentDeliverables, { rule: 'unique_antecedent', why: '当前线程已核验产物' })
  return { status: 'unbound', rule: 'none' }
}

/**
 * @param {object} bundle QueryContextBundle
 * @param {object} snapshot { items: [Ref...same or other scopes], recentlyNamed?: [id] }
 * @param {object} [options] { maxCandidates?: 3 }
 * @returns ReferenceResolution
 */
export function resolveReferences(bundle, snapshot = {}, options = {}) {
  const b = isRecord(bundle) ? bundle : {}
  const scopeKey = b.scopeKey || (b.binding && b.binding.scopeKey) || ''
  const snap = isRecord(snapshot) ? snapshot : {}
  const rawItems = Array.isArray(snap.items) ? snap.items : (typeof snap.items === 'function' ? snap.items() : [])
  const items = []
  const seen = new Set()
  for (const raw of rawItems) {
    const item = normalizeItem(raw, scopeKey)
    if (!item) continue
    const key = item.type + ':' + item.id
    if (seen.has(key)) continue
    seen.add(key)
    items.push(item)
  }
  const utterance = b.utterance && typeof b.utterance.text === 'string' ? b.utterance.text : ''
  const reasons = []
  const mentions = []
  if (utterance.trim() !== '') {
    const detected = detectMentions(utterance, items)
    for (const m of detected) {
      const r = resolveOne(m, { items, bundle: b, snapshot: snap, text: utterance })
      mentions.push(Object.freeze({
        surface: m.surface,
        kindHint: m.kindHint || 'unknown',
        status: r.status,
        ...(r.resolved ? { resolved: r.resolved } : {}),
        ...(r.candidates ? { candidates: r.candidates.slice(0, Math.max(1, options.maxCandidates || 3)) } : {}),
        rule: r.rule || 'none',
      }))
      if (r.status === 'ambiguous') reasons.push('ambiguous:' + m.surface)
      else if (r.status === 'unbound') reasons.push('unbound:' + m.surface)
    }
  }
  let status = 'none'
  if (mentions.length > 0) {
    if (mentions.some((m) => m.status === 'unbound')) status = 'unbound'
    else if (mentions.some((m) => m.status === 'ambiguous')) status = 'ambiguous'
    else if (mentions.every((m) => m.status === 'bound')) status = 'bound'
  }
  const first = mentions.find((m) => m.status === 'bound' && m.resolved)
  const queryAnchor = first
    ? Object.freeze({ type: first.resolved.type, id: first.resolved.id, title: first.resolved.title || '', terms: Object.freeze([]) })
    : undefined
  return Object.freeze({
    status,
    mentions: Object.freeze(mentions),
    ...(queryAnchor ? { queryAnchor } : {}),
    reasons: Object.freeze(reasons),
  })
}

export default { resolveReferences }
