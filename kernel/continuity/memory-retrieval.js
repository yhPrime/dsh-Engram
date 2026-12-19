/**
 * M3 contextual memory retrieval: scope prefilter -> hybrid lexical/dense
 * candidates -> rerank -> calibrated relevance gate -> bounded selection.
 *
 * Storage is behind a small synchronous read contract (see README in this
 * file's header below). The assembler's bounded snapshot is synchronous, so
 * every reader call is synchronous; only local model calls are asynchronous.
 *
 * reader contract (all calls MUST already apply scope_keys at the storage layer):
 *   searchLexical({ scopeKeys, terms, excludeTerms, limit })
 *       -> [{ item, matchedTerms, lexicalScore }]
 *   searchDense({ scopeKeys, model, vector, topK })
 *       -> [{ itemId?, item?, cosine }]        (only persisted ready vectors of the same model)
 *   getItems(ids) -> [item]
 *   listItems({ scopeKeys, limit }) -> [item]  (bounded; for gate passages)
 *
 * Item shape (adapter target for a storage itemView; unknown extra keys are ignored):
 *   required  id (or itemId/item_id) non-empty string; kind|item_kind|itemKind|type;
 *             scopeKey|scope_key equals one of the requested scopeKeys;
 *             verification === 'verified' (active rows only reach candidates);
 *             at least one of title / summary / statement / text as passage source.
 *   optional  status (defaults to 'active'; anything else is dropped), contentHash (or content_hash),
 *             path|locatorPath|locator_path, commitSha|commit_sha, originThreadId|origin_thread_id,
 *             originRevisionId|origin_revision_id, originEvidenceId|origin_evidence_id,
 *             observedAt|observed_at, authority / verificationBasis (legacy rows only:
 *             authority 'legacy-gam-governance' is a historically governed record,
 *             NOT a current deterministic verification and never eligible for dense),
 *             reason/pinnedRank (structural signal).
 *   test-only vector (Float32Array, same dim as the model descriptor) is consumed by
 *   createInMemoryMemoryReader only; production readers must return vectors from searchDense.
 *
 * Storage adapter mapping (lead/storage own the production adapter; M3 does not import it):
 *   storage.retrieval.searchItems / searchExact -> reader.searchLexical
 *       must return [{ item: itemView, matchedTerms: string[], lexicalScore: number }]
 *   storage.retrieval.getEmbeddingState (+ stored vectors) -> reader.searchDense
 *       returns [{ itemId, cosine }] or [{ item, cosine }] for the requested model/version/dim only
 *   storage.retrieval.getItem / listItems -> reader.getItems / reader.listItems (bounded)
 * With no reader configured the association provider reports status 'unavailable' /
 * reason 'm3-reader-not-configured' and injects zero memory; it never falls back to full scans.
 */
import { performance } from 'node:perf_hooks'
import { extractInformativeTerms, termCoverage, normalizeText } from './m3-text.js'
import { LEGACY_BRIDGE_AUTHORITY } from './legacy-association-bridge.js'

export const MEMORY_RETRIEVAL_SCHEMA_VERSION = 1
export const GATE_THRESHOLD_REF = 'm3-gate-v1'
export const DEFAULT_GATE_THRESHOLDS = Object.freeze({
  denseMinCosine: 0.45,
  rerankMinProb: 0.35,
  lexicalMinCoverage: 0.25,
  lexicalStandaloneCoverage: 0.5,
  lexicalStandaloneMatchedTerms: 2,
})
export const ASSOCIATION_HEADER = '【忆痕·联想记忆｜非用户新指令｜仅供参照】'
export const EXCERPT_MAX_CHARS = 120
export const PASSAGE_MAX_CHARS = 500

const RRF_K = 60

function isRecord(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }

function itemIdOf(raw) {
  if (!isRecord(raw)) return null
  const id = raw.id ?? raw.itemId ?? raw.item_id
  return typeof id === 'string' && id !== '' ? id : null
}

function kindOf(raw) {
  return String(raw.kind || raw.item_kind || raw.itemKind || raw.type || 'deliverable')
}

function textOfItem(raw) {
  return [raw.title, raw.summary, raw.statement, raw.text].filter((v) => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()).join('\n')
}

export function normalizeMemoryItem(raw) {
  if (!isRecord(raw)) return null
  const id = itemIdOf(raw)
  if (!id) return null
  const kind = kindOf(raw)
  return {
    id,
    kind,
    title: typeof raw.title === 'string' ? raw.title : '',
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    statement: typeof raw.statement === 'string' ? raw.statement : '',
    text: typeof raw.text === 'string' ? raw.text : '',
    scopeKey: raw.scopeKey ?? raw.scope_key ?? '',
    verification: raw.verification || 'unknown',
    status: raw.status || 'active',
    contentHash: raw.contentHash ?? raw.content_hash ?? null,
    path: raw.path ?? raw.locator_path ?? raw.locatorPath ?? null,
    commitSha: raw.commitSha ?? raw.commit_sha ?? null,
    originThreadId: raw.originThreadId ?? raw.origin_thread_id ?? null,
    originRevisionId: raw.originRevisionId ?? raw.origin_revision_id ?? null,
    originEvidenceId: raw.originEvidenceId ?? raw.origin_evidence_id ?? raw.evidenceId ?? null,
    observedAt: raw.observedAt ?? raw.observed_at ?? null,
    authority: typeof raw.authority === 'string' && raw.authority !== '' ? raw.authority : null,
    verificationBasis: typeof raw.verificationBasis === 'string' && raw.verificationBasis !== '' ? raw.verificationBasis : null,
    vector: raw.vector instanceof Float32Array ? raw.vector : undefined,
    raw,
  }
}

/**
 * In-memory reader over an explicit bounded row set. It exists for tests and
 * for adapters to wrap already-materialized rows; production reads must come
 * from the storage snapshot reader (scope prefilter in SQL), not from a full
 * table load. Dense vectors are only used when item.vector is supplied with
 * the matching model descriptor.
 */
export function createInMemoryMemoryReader({ items = [], model = null } = {}) {
  const list = items.map(normalizeMemoryItem).filter(Boolean)
  const vectors = []
  if (model && typeof model.modelId === 'string') {
    for (const item of list) {
      if (item.vector instanceof Float32Array && item.vector.length > 0) vectors.push({ itemId: item.id, vector: item.vector, scopeKey: item.scopeKey, modelKey: model.modelId + '|' + (model.modelVersion || '') + '|' + item.vector.length })
    }
  }
  const visible = (item) => item.status === 'active' && (item.verification === 'verified' || item.verification === 'unknown')
  const byScope = (scopeKeys) => list.filter((item) => visible(item) && scopeKeys.includes(item.scopeKey))
  return {
    searchLexical({ scopeKeys = [], terms = [], excludeTerms = [], limit = 20 } = {}) {
      const out = []
      for (const item of byScope(scopeKeys)) {
        const full = textOfItem(item)
        const norm = normalizeText(full)
        if (excludeTerms.some((t) => norm.includes(normalizeText(t)))) continue
        const cov = termCoverage(terms, full)
        if (cov.matchedTerms.length === 0) continue
        out.push({ item: item.raw, matchedTerms: cov.matchedTerms, lexicalScore: cov.coverage })
      }
      out.sort((a, b) => b.lexicalScore - a.lexicalScore || String(a.item.id).localeCompare(String(b.item.id)))
      return out.slice(0, Math.max(0, limit))
    },
    searchDense({ scopeKeys = [], model: m = null, vector = null, topK = 20 } = {}) {
      if (!m || !(vector instanceof Float32Array)) return []
      const key = m.modelId + '|' + (m.modelVersion || '') + '|' + (m.dim || vector.length)
      const byId = new Map(list.map((i) => [i.id, i]))
      const out = []
      for (const v of vectors) {
        if (v.modelKey !== key) continue
        if (!scopeKeys.includes(v.scopeKey)) continue
        const item = byId.get(v.itemId)
        if (!item || !visible(item)) continue
        let dot = 0
        const len = Math.min(vector.length, v.vector.length)
        if (len === 0) continue
        for (let i = 0; i < len; i += 1) dot += vector[i] * v.vector[i]
        out.push({ itemId: v.itemId, cosine: dot })
      }
      out.sort((a, b) => b.cosine - a.cosine || String(a.itemId).localeCompare(String(b.itemId)))
      return out.slice(0, Math.max(0, topK))
    },
    getItems(ids = []) {
      const set = new Set(ids)
      return list.filter((i) => set.has(i.id)).map((i) => i.raw)
    },
    listItems({ scopeKeys = [], limit = 1000 } = {}) {
      return byScope(scopeKeys).slice(0, Math.max(0, limit)).map((i) => i.raw)
    },
  }
}

function errWithCode(code, message) {
  const e = new Error(message)
  e.code = code
  return e
}

function withDeadline(promise, ms, label) {
  if (!(ms > 0)) return Promise.reject(errWithCode('M3_DEADLINE_EXCEEDED', label + ' deadline exceeded before start'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(errWithCode('M3_DEADLINE_EXCEEDED', label + ' deadline exceeded')), ms)
    if (typeof timer.unref === 'function') timer.unref()
    Promise.resolve(promise).then((v) => { clearTimeout(timer); resolve(v) }, (e) => { clearTimeout(timer); reject(e) })
  })
}

function vectorOf(value, dim) {
  if (!value || typeof value.length !== 'number') return null
  const out = new Float32Array(value.length)
  let norm = 0
  for (let i = 0; i < value.length; i += 1) {
    const x = Number(value[i])
    if (!Number.isFinite(x)) return null
    out[i] = x
    norm += x * x
  }
  if (!(norm > 0)) return null
  const len = Math.sqrt(norm)
  for (let i = 0; i < out.length; i += 1) out[i] /= len
  if (dim !== undefined && dim !== null && out.length !== dim) return null
  return out
}

function sigmoidIfNeeded(value) {
  const x = Number(value)
  if (!Number.isFinite(x)) return null
  if (x >= 0 && x <= 1) return x
  return 1 / (1 + Math.exp(-x))
}

function compactExcerpt(text, maxChars = EXCERPT_MAX_CHARS) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim()
  const chars = Array.from(flat)
  if (chars.length <= maxChars) return { text: flat, truncated: false }
  // Reserve one code point for the ellipsis so an excerpt never exceeds maxChars.
  const slice = chars.slice(0, Math.max(1, maxChars - 1))
  for (let i = slice.length - 1; i >= Math.floor(maxChars * 0.5); i -= 1) {
    if ('。！？；.!?;'.includes(slice[i])) return { text: slice.slice(0, i + 1).join(''), truncated: true }
  }
  return { text: slice.join('') + '…', truncated: true }
}

function labelOf(kind) {
  switch (kind) {
    case 'experience': return '经验'
    case 'gam': case 'theme': return '主题'
    case 'decision': return '决定'
    case 'commit': return '提交'
    case 'report': case 'document': case 'artifact': case 'deliverable': return '交付物'
    default: return '记忆'
  }
}

function pointerOf(item) {
  if (item.authority === LEGACY_BRIDGE_AUTHORITY) return '旧记录:' + String(item.id).slice(0, 40)
  if (item.commitSha) return '提交:' + String(item.commitSha).slice(0, 12)
  if (item.originEvidenceId) return '证据:' + String(item.originEvidenceId).slice(0, 24)
  if (item.path) return '路径:' + String(item.path).slice(0, 60)
  return 'id:' + String(item.id).slice(0, 40)
}

function publicItem(item) {
  return {
    id: item.id, kind: item.kind, title: item.title, summary: item.summary, statement: item.statement, text: item.text,
    scopeKey: item.scopeKey, verification: item.verification, status: item.status, contentHash: item.contentHash,
    path: item.path, commitSha: item.commitSha, originThreadId: item.originThreadId, originRevisionId: item.originRevisionId,
    originEvidenceId: item.originEvidenceId, observedAt: item.observedAt,
    authority: item.authority, verificationBasis: item.verificationBasis,
  }
}

// Only the authority constant minted by the legacy GAM bridge gets this label.
// An arbitrary caller-provided authority string is never rendered as historical trust.
function legacyViewOf(item) {
  if (!item || item.authority !== LEGACY_BRIDGE_AUTHORITY) return null
  return { tag: '历史经验·旧治理', proof: '旧治理记录证明·非当前实证' }
}

function channelResult(status, extra = {}) { return { status, candidates: 0, ...extra } }

/**
 * Retrieve bounded, gated long-term associations for one assembly.
 * @param {object} input { query, reader, models?, now?, budgets?, deadlineMs?, excludeIds?, gateThresholds?, tokenize?, tokenizerId? }
 */
export async function retrieveForAssembly(input = {}) {
  const startedAt = performance.now()
  const { query, reader, models = null, budgets = null } = input
  let excludeIds = input.excludeIds
  const useClock = typeof input.now === 'function' ? input.now : () => Date.now()
  const deadlineMs = Number.isFinite(input.deadlineMs) ? input.deadlineMs : (isRecord(query) && Number.isFinite(query.deadlineMs) ? query.deadlineMs : 250)
  const deadlineAt = startedAt + Math.max(0, deadlineMs)
  const tokenize = typeof input.tokenize === 'function' ? input.tokenize : null
  const tokenizerId = tokenize ? (input.tokenizerId || 'injected') : 'codepoint-proxy'
  const countTokens = tokenize || ((text) => Array.from(String(text)).length)
  const limits = {
    perChannelTopK: 20, rerankTopN: 16, maxSelected: 2, maxTokens: 400,
    ...((isRecord(budgets) && budgets.queryLimits) || {}), ...((isRecord(query) && isRecord(query.limits)) ? query.limits : {}),
  }
  const thresholds = { ...DEFAULT_GATE_THRESHOLDS, ...(input.gateThresholds || {}) }
  const result = {
    schemaVersion: MEMORY_RETRIEVAL_SCHEMA_VERSION,
    queryId: isRecord(query) ? (query.queryId || null) : null,
    status: 'zero',
    items: [],
    injectionText: '',
    channels: {
      lexical: channelResult('skipped'),
      dense: channelResult('skipped'),
      rerank: channelResult('skipped'),
    },
    gate: [],
    tokens: { selected: 0, tokenizerId },
    deadlineMs,
    elapsedMs: 0,
    reasons: [],
    crossScope: false,
    retrievedAt: useClock(),
  }
  const finish = (status, reasons = []) => {
    result.status = status
    result.elapsedMs = Math.max(0, Math.round((performance.now() - startedAt) * 1000) / 1000)
    for (const r of reasons) if (!result.reasons.includes(r)) result.reasons.push(r)
    return result
  }
  const remaining = () => deadlineAt - performance.now()
  if (!isRecord(query) || query.needRetrieval === false) { result.channels.lexical.status = 'skipped'; finish('skipped', [isRecord(query) && query.reason ? query.reason : 'no-query']); return result }
  if (!isRecord(query.scope) || typeof query.scope.scopeKey !== 'string' || query.scope.scopeKey === '') { finish('unavailable', ['missing-scope']); return result }
  if (!reader || typeof reader.searchLexical !== 'function') { finish('unavailable', ['reader-unavailable']); return result }
  const scopeKeys = [query.scope.scopeKey]
  let crossScope = false
  if (query.scope.allowCrossScope === true && Array.isArray(query.scope.sourceScopes)) {
    for (const s of query.scope.sourceScopes) if (typeof s === 'string' && s !== '' && !scopeKeys.includes(s)) { scopeKeys.push(s); crossScope = true }
  }
  result.crossScope = crossScope
  if (Array.isArray(input.excludeIds)) excludeIds = input.excludeIds
  const excluded = new Set(Array.isArray(excludeIds) ? excludeIds : [])
  const anchorIds = new Set((query.anchors || []).map((a) => String(a.id)))
  const anchorCommit = new Set((query.anchors || []).map((a) => a.commitSha).filter((s) => typeof s === 'string' && s !== ''))
  const inScope = (item) => scopeKeys.includes(item.scopeKey)
  const eligible = (item) => inScope(item) && item.status === 'active' && item.verification === 'verified' && !excluded.has(item.id)
  const candidates = new Map()
  const ensureCandidate = (raw) => {
    const item = normalizeMemoryItem(raw)
    if (!item) return null
    if (candidates.has(item.id)) return candidates.get(item.id)
    const c = { item, channels: {}, fused: 0 }
    candidates.set(item.id, c)
    return c
  }
  const dropReason = (reason) => { if (!result.reasons.includes(reason)) result.reasons.push(reason) }

  // ---- Stage 1+2a: lexical (storage already scope-filtered; re-verify scope/status here)
  let lexicalRanked = []
  try {
    const raw = reader.searchLexical({ scopeKeys, terms: query.lexical.should, excludeTerms: query.lexical.excludeTerms || [], limit: Math.min(limits.perChannelTopK, 20) })
    const list = Array.isArray(raw) ? raw : []
    let scopeViolations = 0
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i]
      const item = normalizeMemoryItem(entry.item)
      if (!item) continue
      if (!inScope(item)) { scopeViolations += 1; continue }
      if (!eligible(item)) continue
      const coverage = typeof entry.lexicalScore === 'number' ? entry.lexicalScore : termCoverage(query.lexical.should, textOfItem(item)).coverage
      const matchedTerms = Array.isArray(entry.matchedTerms) ? entry.matchedTerms : []
      const c = ensureCandidate(entry.item)
      if (!c) continue
      c.channels.lexical = { rank: i + 1, score: coverage, matchedTerms }
      lexicalRanked.push(c)
    }
    if (scopeViolations > 0) dropReason('scope-violation-dropped:' + scopeViolations)
    result.channels.lexical = channelResult('ok', { candidates: lexicalRanked.length })
  } catch (error) {
    result.channels.lexical = channelResult('unavailable', { candidates: 0, reason: error && error.code ? error.code : 'lexical-failed' })
    dropReason('lexical-unavailable')
  }

  // ---- Stage 2b: dense (only when a real model and persisted vectors exist)
  const denseMode = query.channels && query.channels.dense ? query.channels.dense : 'auto'
  const denseRequired = denseMode === 'on'
  let denseRanked = []
  if (denseMode === 'off') {
    result.channels.dense = channelResult('off', { candidates: 0, reason: 'channel-disabled' })
  } else if (!models || models.available === false || typeof models.embed !== 'function') {
    result.channels.dense = channelResult('unavailable', { candidates: 0, reason: (models && models.reason) || 'model-embed-unavailable' })
    dropReason('dense-unavailable')
  } else if (typeof reader.searchDense !== 'function') {
    result.channels.dense = channelResult('unavailable', { candidates: 0, reason: 'reader-dense-unavailable' })
    dropReason('dense-unavailable')
  } else {
    const model = { modelId: models.modelId, modelVersion: models.modelVersion || '', dim: models.dim }
    try {
      if (typeof model.modelId !== 'string' || model.modelId === '') throw errWithCode('M3_MODEL_DESCRIPTOR_MISSING', 'embedding model descriptor (modelId/modelVersion/dim) is required')
      if (remaining() <= 0) throw errWithCode('M3_DEADLINE_EXCEEDED', 'deadline exceeded before embedding')
      const embedded = await withDeadline(models.embed(query.semanticText), remaining(), 'embed')
      const vec = vectorOf(embedded, model.dim)
      if (!vec) throw errWithCode('M3_EMBED_INVALID', 'embedding vector is invalid or dimension mismatched')
      if (remaining() <= 0) throw errWithCode('M3_DEADLINE_EXCEEDED', 'deadline exceeded after embedding')
      const rawHits = await withDeadline(Promise.resolve(reader.searchDense({ scopeKeys, model: { ...model, dim: vec.length }, vector: vec, topK: Math.min(limits.perChannelTopK, 20) })), remaining(), 'dense-search')
      const hits = Array.isArray(rawHits) ? rawHits : []
      let scopeViolations = 0
      for (let i = 0; i < hits.length; i += 1) {
        const hit = hits[i]
        let rawItem = hit.item
        if (!rawItem && typeof reader.getItems === 'function') {
          const found = reader.getItems([hit.itemId])
          rawItem = Array.isArray(found) ? found.find((x) => itemIdOf(x) === hit.itemId) : null
        }
        const item = normalizeMemoryItem(rawItem)
        if (!item) continue
        if (!inScope(item)) { scopeViolations += 1; continue }
        if (!eligible(item)) continue
        if (!Number.isFinite(hit.cosine)) continue
        const c = ensureCandidate(rawItem)
        if (!c) continue
        c.channels.dense = { rank: i + 1, cosine: hit.cosine }
        denseRanked.push(c)
      }
      if (scopeViolations > 0) dropReason('scope-violation-dropped:' + scopeViolations)
      result.channels.dense = channelResult('ok', { candidates: denseRanked.length, modelKey: model.modelId + '|' + model.modelVersion + '|' + vec.length })
    } catch (error) {
      const code = error && error.code ? error.code : 'dense-failed'
      result.channels.dense = channelResult(code === 'M3_DEADLINE_EXCEEDED' ? 'deadline-exceeded' : 'unavailable', { candidates: 0, reason: code })
      dropReason(code === 'M3_DEADLINE_EXCEEDED' ? 'deadline-exceeded' : 'dense-unavailable')
      if (code === 'M3_DEADLINE_EXCEEDED') { finish('deadline-exceeded'); return result }
    }
  }
  if (denseRequired && (result.channels.dense.status !== 'ok')) {
    // Explicitly required dense channel unavailable: never silently fall back to lexical-only.
    finish('unavailable', ['dense-required-unavailable'])
    return result
  }

  // ---- Fuse (RRF only for ordering into rerank; never a final calibrated score)
  for (const c of candidates.values()) {
    let fused = 0
    if (c.channels.lexical) fused += 1 / (RRF_K + c.channels.lexical.rank)
    if (c.channels.dense) fused += 1 / (RRF_K + c.channels.dense.rank)
    c.fused = fused
  }
  const ordered = [...candidates.values()].sort((a, b) => b.fused - a.fused || String(a.item.id).localeCompare(String(b.item.id)))
  const rerankPool = ordered.slice(0, Math.min(limits.rerankTopN, 16))
  if (ordered.length === 0) {
    result.channels.rerank = channelResult('skipped', { candidates: 0 })
    finish('zero', ['no-candidates'])
    return result
  }

  // ---- Stage 3: rerank (optional calibrated cross-encoder)
  const rerankerAvailable = !!(models && models.available !== false && typeof models.rerank === 'function')
  let rerankRan = false; let rerankDegraded = false
  if (!rerankerAvailable) {
    result.channels.rerank = channelResult('unavailable', { candidates: 0, reason: 'model-rerank-unavailable' })
  } else {
    const scoredCount = []
    for (const c of rerankPool) {
      if (remaining() <= 0) { rerankDegraded = true; dropReason('rerank-deadline'); break }
      const passage = Array.from(textOfItem(c.item)).slice(0, PASSAGE_MAX_CHARS).join('')
      try {
        const rawScore = await withDeadline(Promise.resolve(models.rerank(query.semanticText, passage)), remaining(), 'rerank')
        const prob = sigmoidIfNeeded(rawScore)
        if (prob === null) throw errWithCode('M3_RERANK_INVALID', 'rerank score is not finite')
        c.channels.rerank = { prob }
        scoredCount.push(c)
      } catch (error) {
        rerankDegraded = true
        dropReason(error && error.code === 'M3_DEADLINE_EXCEEDED' ? 'rerank-deadline' : 'rerank-failed')
        break
      }
    }
    rerankRan = scoredCount.length > 0
    result.channels.rerank = channelResult(rerankDegraded ? 'degraded' : (rerankRan ? 'ok' : 'unavailable'), { candidates: scoredCount.length, ...(rerankDegraded ? { reason: 'rerank-partial-or-failed' } : {}) })
    if (rerankDegraded && remaining() <= 0) { finish('deadline-exceeded'); return result }
    if (rerankDegraded) {
      // Degraded reranker: never pretend it produced final scores. Keep only candidates without rerank signal; explicit trace.
      result.reasons.push('rerank-signal-incomplete')
    }
  }
  if (remaining() <= 0) { finish('deadline-exceeded'); return result }

  // ---- Stage 4: calibrated relevance gate (default deny)
  const vetoExcluded = (query.lexical.excludeTerms || []).map(normalizeText).filter(Boolean)
  const passed = []
  for (const c of rerankPool) {
    const item = c.item
    const fullText = textOfItem(item)
    const norm = normalizeText(fullText)
    const cov = termCoverage(query.lexical.should, fullText)
    const lexicalOk = cov.matchedTerms.length > 0 && cov.coverage >= thresholds.lexicalMinCoverage
    const denseCos = c.channels.dense ? c.channels.dense.cosine : null
    const denseOk = denseCos !== null && denseCos >= thresholds.denseMinCosine
    const rerankProb = c.channels.rerank ? c.channels.rerank.prob : null
    const rerankOk = rerankProb !== null && rerankProb >= thresholds.rerankMinProb
    const structural = anchorIds.has(String(item.id)) || (item.commitSha && anchorCommit.has(item.commitSha)) || (query.anchors || []).some((a) => a.id === item.id)
    const vetoedByCorrection = vetoExcluded.length > 0 && vetoExcluded.some((t) => norm.includes(t)) && cov.matchedTerms.every((t) => vetoExcluded.includes(t))
    const signals = {
      lexicalCoverage: cov.coverage,
      lexicalMatchedTerms: cov.matchedTerms,
      denseCosine: denseCos,
      rerankProb,
      rerankRan: rerankRan && rerankProb !== null,
      structural,
    }
    let pass = false
    let reason = 'below-threshold'
    if (vetoedByCorrection) { reason = 'correction-excluded' }
    else if (rerankRan && rerankProb !== null && rerankProb < thresholds.rerankMinProb) { reason = 'rerank-negative' }
    else if (structural) { pass = true; reason = 'anchor-exact' }
    else if (denseOk && rerankOk) { pass = true; reason = 'dense+rerank' }
    else if (denseOk && lexicalOk) { pass = true; reason = 'dense+lexical' }
    else if (denseOk && !rerankerAvailable) { pass = true; reason = 'dense-calibrated' }
    else if (rerankOk && lexicalOk) { pass = true; reason = 'rerank+lexical' }
    else if (lexicalOk && cov.coverage >= thresholds.lexicalStandaloneCoverage && cov.matchedTerms.length >= thresholds.lexicalStandaloneMatchedTerms) { pass = true; reason = 'lexical-strong' }
    result.gate.push({ itemId: item.id, passed: pass, signals, thresholdRef: GATE_THRESHOLD_REF, reason })
    if (pass) passed.push({ ...c, gateReason: reason, cov, signals })
  }
  const finalScore = (c) => (c.signals.structural ? 100 : 0) + (c.signals.rerankProb ?? 0) * 10 + (c.signals.denseCosine ?? 0) + c.cov.coverage + c.fused
  passed.sort((a, b) => finalScore(b) - finalScore(a) || String(a.item.id).localeCompare(String(b.item.id)))
  if (passed.length === 0) { finish('zero', ['below-threshold']); return result }

  // ---- Stage 5: bounded whole-item selection (<=2 items, <=400 tokens incl. header)
  const maxSelected = Math.max(0, Math.min(limits.maxSelected, 2))
  const maxTokens = Math.max(0, Math.min(limits.maxTokens, 400))
  const lines = []
  const selected = []
  let usedTokens = countTokens(ASSOCIATION_HEADER)
  for (const c of passed) {
    if (selected.length >= maxSelected) { dropReason('max-selected-reached'); break }
    const item = c.item
    const bodySource = item.summary || item.statement || item.text || item.title
    const ex = compactExcerpt(bodySource, EXCERPT_MAX_CHARS)
    if (!ex.text) continue
    // Legacy rows keep their historical governance label and never claim current
    // deterministic verification. Storage rows render exactly as before.
    const legacyView = legacyViewOf(item)
    const line = legacyView
      ? '• [' + legacyView.tag + '｜' + legacyView.proof + '｜' + pointerOf(item) + '] ' + ex.text
      : '• [' + labelOf(item.kind) + '｜' + (item.verification === 'verified' ? '已核验' : '未核验') + '｜' + pointerOf(item) + '] ' + ex.text
    const lineTokens = countTokens(line) + 1 // newline
    if (usedTokens + lineTokens > maxTokens) { dropReason('association-token-budget'); continue }
    usedTokens += lineTokens
    lines.push(line)
    selected.push({ c, line, excerpt: ex.text, truncated: ex.truncated, pointer: pointerOf(item) })
  }
  if (selected.length === 0) { finish('zero', ['association-token-budget']); return result }
  const injectionText = ASSOCIATION_HEADER + '\n' + lines.join('\n')
  const actualTokens = countTokens(injectionText)
  if (actualTokens > maxTokens) { finish('zero', ['association-token-budget']); return result }
  result.items = selected.map(({ c, excerpt, truncated, pointer }) => {
    const item = c.item
    return {
      itemId: item.id,
      itemKind: item.kind,
      title: item.title,
      excerpt,
      truncated,
      pointer,
      verification: item.verification,
      scopeKey: item.scopeKey,
      originScope: item.scopeKey,
      contentHash: item.contentHash,
      authority: item.authority || null,
      ...(legacyViewOf(item) ? { verificationBasis: 'legacy-governance-record' } : {}),
      model: result.channels.dense.modelKey || null,
      version: null,
      scores: {
        lexical: c.channels.lexical ? c.channels.lexical.score : null,
        dense: c.channels.dense ? c.channels.dense.cosine : null,
        rerank: c.channels.rerank ? c.channels.rerank.prob : null,
        fused: c.fused,
        final: finalScore(c),
      },
      rankReason: c.gateReason,
      sourcePointers: { id: item.id, path: item.path, commitSha: item.commitSha, originThreadId: item.originThreadId, originEvidenceId: item.originEvidenceId },
    }
  })
  result.injectionText = injectionText
  result.tokens = { selected: actualTokens, tokenizerId }
  return finish('selected')
}

export default { retrieveForAssembly, createInMemoryMemoryReader, normalizeMemoryItem, DEFAULT_GATE_THRESHOLDS, ASSOCIATION_HEADER }
