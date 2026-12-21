/**
 * Production M3 storage -> M3 retrieval reader adapter.
 *
 * Reads only through openM3Snapshot(dataDir).withSnapshot(snapshot => snapshot.retrieval)
 * from m3-read-index.js. Every reader method opens its own short-lived read-only
 * snapshot and closes it in finally: no transaction or connection is held across
 * calls, no async work happens inside withSnapshot, and nothing is written or
 * migrated here.
 *
 * Reader contract returned to memory-retrieval.js:
 *   searchLexical({scopeKeys,terms,excludeTerms,limit}) -> [{item,matchedTerms,lexicalScore}]
 *   searchDense({scopeKeys,model,vector,topK}) -> [{itemId,item,cosine}]
 *   getItems(ids) -> [item]
 *   listItems({scopeKeys,limit}) -> [item]
 * All four methods return only active + verified rows inside the requested
 * scopes. Lexical candidates come from storage.searchItems (FTS5 trigram or the
 * short-query LIKE path), and dense candidates come from storage.searchExact
 * (persisted ready vectors of the exact model/version/dim only). No vector is
 * synthesized and no embedding is computed here.
 */
import { openM3Snapshot } from '../persistence/m3-read-index.js'
import { normalizeText, termCoverage, isGenericWord } from './m3-text.js'

export const STORAGE_RETRIEVAL_READER_SCHEMA_VERSION = 1
export const STORAGE_RETRIEVAL_READER_CODES = Object.freeze({
  CONFIG: 'M3_READER_CONFIG',
  CLOSED: 'M3_READER_CLOSED',
  UNAVAILABLE: 'M3_STORAGE_RETRIEVAL_UNAVAILABLE',
  DENSE_UNAVAILABLE: 'M3_DENSE_UNAVAILABLE',
  DENSE_INVALID: 'M3_DENSE_INVALID_INPUT',
})

function adapterError(code, message) {
  const error = new Error(message)
  error.name = 'M3StorageRetrievalReaderError'
  error.code = code
  return error
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function boundedInt(value, fallback, min, max) {
  if (!Number.isInteger(value) || value < min) return fallback
  return Math.min(value, max)
}

function normalizeScopes(value) {
  const out = []
  if (!Array.isArray(value)) return out
  for (const scope of value) {
    if (typeof scope !== 'string') continue
    const trimmed = scope.trim()
    if (trimmed === '' || out.includes(trimmed)) continue
    out.push(trimmed)
  }
  return out
}

/** Complete camelCase mapping of storage itemView -> retrieval item shape. */
export function mapStorageItem(view) {
  if (!isRecord(view) || typeof view.itemId !== 'string' || view.itemId === '') return null
  const locatorPath = typeof view.locatorPath === 'string' ? view.locatorPath : null
  return {
    id: view.itemId,
    itemId: view.itemId,
    kind: view.itemKind ?? null,
    itemKind: view.itemKind ?? null,
    type: view.itemKind ?? null,
    scopeKey: typeof view.scopeKey === 'string' ? view.scopeKey : '',
    title: typeof view.title === 'string' ? view.title : '',
    summary: typeof view.summary === 'string' ? view.summary : '',
    statement: typeof view.statement === 'string' ? view.statement : '',
    text: typeof view.text === 'string' ? view.text : '',
    verification: view.verification ?? 'unknown',
    status: view.status ?? null,
    contentHash: view.contentHash ?? null,
    hashAlgo: view.hashAlgo ?? null,
    sizeBytes: view.sizeBytes ?? null,
    mime: view.mime ?? null,
    locatorPath,
    path: locatorPath,
    decidedAt: view.decidedAt ?? null,
    authority: view.authority ?? null,
    commitSha: view.commitSha ?? null,
    repoLocator: view.repoLocator ?? null,
    subject: view.subject ?? null,
    originThreadId: view.originThreadId ?? null,
    originRevisionId: view.originRevisionId ?? null,
    originRevisionNo: view.originRevisionNo ?? null,
    originEvidenceId: view.originEvidenceId ?? null,
    originSourceEventId: view.originSourceEventId ?? null,
    originSourceLogSeq: view.originSourceLogSeq ?? null,
    sessionId: view.sessionId ?? null,
    observedAt: view.observedAt ?? null,
    provenance: isRecord(view.provenance) ? { ...view.provenance } : {},
    supersedesId: view.supersedesId ?? null,
    supersededBy: view.supersededBy ?? null,
    validFrom: view.validFrom ?? null,
    validTo: view.validTo ?? null,
    versionNo: view.versionNo ?? null,
    revisionHash: view.revisionHash ?? null,
    createdAt: view.createdAt ?? null,
    updatedAt: view.updatedAt ?? null,
  }
}

function visibleItem(view, allowedScopes) {
  if (!isRecord(view)) return null
  if (view.status !== 'active' || view.verification !== 'verified') return null
  const item = mapStorageItem(view)
  if (!item || item.scopeKey === '') return null
  if (allowedScopes && !allowedScopes.includes(item.scopeKey)) return null
  return item
}

/** Same passage fields as memory-retrieval textOfItem: title, summary, statement, text. */
function passageText(item) {
  return [item.title, item.summary, item.statement, item.text]
    .filter((v) => typeof v === 'string' && v.trim() !== '')
    .map((v) => v.trim())
    .join('\n')
}

function termString(entry) {
  if (typeof entry === 'string') return entry
  if (isRecord(entry) && typeof entry.term === 'string') return entry.term
  return ''
}

export function createStorageRetrievalReader(options = {}) {
  const opts = isRecord(options) ? options : {}
  if (typeof opts.dataDir !== 'string' || opts.dataDir.trim() === '') {
    throw adapterError(STORAGE_RETRIEVAL_READER_CODES.CONFIG, 'createStorageRetrievalReader requires a non-empty dataDir')
  }
  const dataDir = opts.dataDir
  const openSnapshot = opts.openSnapshot === undefined ? openM3Snapshot : opts.openSnapshot
  if (typeof openSnapshot !== 'function') {
    throw adapterError(STORAGE_RETRIEVAL_READER_CODES.CONFIG, 'openSnapshot must be a function')
  }
  const maxLexicalTerms = boundedInt(opts.maxLexicalTerms, 16, 1, 64)
  const maxListItems = boundedInt(opts.maxListItems, 1000, 1, 1000)
  let closed = false

  function withRetrieval(fn) {
    if (closed) throw adapterError(STORAGE_RETRIEVAL_READER_CODES.CLOSED, 'M3 storage retrieval reader is closed')
    const handle = openSnapshot(dataDir)
    try {
      return handle.withSnapshot((snapshot) => {
        const retrieval = snapshot && snapshot.retrieval
        if (!isRecord(retrieval)) {
          throw adapterError(STORAGE_RETRIEVAL_READER_CODES.UNAVAILABLE, 'snapshot.retrieval is unavailable')
        }
        return fn(retrieval)
      })
    } finally {
      try { if (handle && typeof handle.close === 'function') handle.close() } catch { /* close is best effort */ }
    }
  }

  function searchLexical({ scopeKeys = [], terms = [], excludeTerms = [], limit = 20 } = {}) {
    const scopes = normalizeScopes(scopeKeys)
    if (scopes.length === 0) return []
    const maxResults = boundedInt(limit, 20, 1, 100)
    const weighted = []
    const seen = new Set()
    if (Array.isArray(terms)) {
      for (const entry of terms) {
        const raw = termString(entry)
        if (raw === '') continue
        const term = normalizeText(raw).trim()
        if (term.length < 2 || isGenericWord(term) || seen.has(term)) continue
        seen.add(term)
        const weight = typeof entry === 'string' ? 1 : (Number.isFinite(entry.weight) && entry.weight > 0 ? entry.weight : 1)
        weighted.push({ term, weight })
        if (weighted.length >= maxLexicalTerms) break
      }
    }
    if (weighted.length === 0) return []
    const excludes = (Array.isArray(excludeTerms) ? excludeTerms : [])
      .map((entry) => normalizeText(termString(entry)).trim())
      .filter((term) => term !== '')
    return withRetrieval((retrieval) => {
      if (typeof retrieval.searchItems !== 'function') {
        throw adapterError(STORAGE_RETRIEVAL_READER_CODES.UNAVAILABLE, 'storage retrieval.searchItems is unavailable')
      }
      const byId = new Map()
      let order = 0
      for (const scopeKey of scopes) {
        for (const { term } of weighted) {
          const response = retrieval.searchItems({
            scopeKey,
            query: term,
            limit: maxResults,
            verification: 'verified',
            status: 'active',
          })
          const rows = response && Array.isArray(response.items) ? response.items : []
          for (const row of rows) {
            const item = visibleItem(row, scopes)
            if (!item) continue
            const fullText = passageText(item)
            if (excludes.length > 0) {
              const normalized = normalizeText(fullText)
              if (excludes.some((excluded) => normalized.includes(excluded))) continue
            }
            if (byId.has(item.id)) continue
            const coverage = termCoverage(weighted, fullText)
            if (coverage.matchedTerms.length === 0) continue
            const rank = Number.isFinite(row.rank) ? row.rank : Number.POSITIVE_INFINITY
            byId.set(item.id, { item, matchedTerms: coverage.matchedTerms, lexicalScore: coverage.coverage, rank, order: order++ })
          }
        }
      }
      return [...byId.values()]
        .sort((a, b) => b.lexicalScore - a.lexicalScore || a.rank - b.rank || a.order - b.order || a.item.id.localeCompare(b.item.id))
        .slice(0, maxResults)
        .map(({ item, matchedTerms, lexicalScore }) => ({ item, matchedTerms, lexicalScore }))
    })
  }

  function searchDense({ scopeKeys = [], model = null, vector = null, topK = 20 } = {}) {
    const scopes = normalizeScopes(scopeKeys)
    if (scopes.length === 0) return []
    if (!isRecord(model)) throw adapterError(STORAGE_RETRIEVAL_READER_CODES.DENSE_INVALID, 'embedding model descriptor is required')
    const modelId = model.modelId
    const modelVersion = model.modelVersion
    const dim = model.dim
    const invalid = (message) => adapterError(STORAGE_RETRIEVAL_READER_CODES.DENSE_INVALID, message)
    if (typeof modelId !== 'string' || modelId.trim() === '') throw invalid('model.modelId must be a non-empty string')
    if (typeof modelVersion !== 'string' || modelVersion.trim() === '') throw invalid('model.modelVersion must be a non-empty string')
    if (!Number.isInteger(dim) || dim < 1 || dim > 65536) throw invalid('model.dim must be a positive integer')
    if (!vector || typeof vector.length !== 'number' || vector.length !== dim) throw invalid('vector length must equal model.dim')
    let energy = 0
    for (let i = 0; i < dim; i += 1) {
      const x = Number(vector[i])
      if (!Number.isFinite(x)) throw invalid('vector components must be finite numbers')
      energy += x * x
    }
    if (!(energy > 0)) throw invalid('vector must be non-zero')
    const maxResults = boundedInt(topK, 20, 1, 100)
    return withRetrieval((retrieval) => {
      if (typeof retrieval.searchExact !== 'function') {
        throw adapterError(STORAGE_RETRIEVAL_READER_CODES.DENSE_UNAVAILABLE, 'storage retrieval.searchExact is unavailable')
      }
      if (typeof retrieval.getEmbeddingState === 'function') {
        const state = retrieval.getEmbeddingState({ modelId, modelVersion, dim })
        if (isRecord(state) && state.status === 'unavailable') {
          throw adapterError(STORAGE_RETRIEVAL_READER_CODES.DENSE_UNAVAILABLE, 'embedding index for the requested model is unavailable')
        }
      }
      const best = new Map()
      for (const scopeKey of scopes) {
        const response = retrieval.searchExact({
          scopeKey,
          modelId,
          modelVersion,
          dim,
          queryVector: vector,
          topK: maxResults,
          verification: 'verified',
        })
        if (!isRecord(response)) continue
        if (response.state === 'unavailable') {
          throw adapterError(STORAGE_RETRIEVAL_READER_CODES.DENSE_UNAVAILABLE, 'stored embeddings are unavailable')
        }
        const hits = Array.isArray(response.items) ? response.items : []
        for (const hit of hits) {
          if (!isRecord(hit)) continue
          const id = typeof hit.subjectId === 'string' ? hit.subjectId : hit.itemId
          if (typeof id !== 'string' || id === '') continue
          const cosine = Number(hit.score)
          if (!Number.isFinite(cosine)) continue
          if (typeof retrieval.getItem !== 'function') {
            throw adapterError(STORAGE_RETRIEVAL_READER_CODES.UNAVAILABLE, 'storage retrieval.getItem is unavailable')
          }
          const item = visibleItem(retrieval.getItem(id), [scopeKey])
          if (!item) continue
          if (typeof hit.contentHash === 'string' && item.contentHash !== hit.contentHash) continue
          const previous = best.get(item.id)
          if (!previous || cosine > previous.cosine) best.set(item.id, { itemId: item.id, item, cosine })
        }
      }
      return [...best.values()].sort((a, b) => b.cosine - a.cosine || a.itemId.localeCompare(b.itemId)).slice(0, maxResults)
    })
  }

  function getItems(ids = []) {
    if (!Array.isArray(ids)) return []
    const wanted = []
    for (const id of ids) {
      if (typeof id !== 'string' || id === '' || wanted.includes(id)) continue
      wanted.push(id)
      if (wanted.length >= 200) break
    }
    if (wanted.length === 0) return []
    return withRetrieval((retrieval) => {
      if (typeof retrieval.getItem !== 'function') {
        throw adapterError(STORAGE_RETRIEVAL_READER_CODES.UNAVAILABLE, 'storage retrieval.getItem is unavailable')
      }
      const out = []
      for (const id of wanted) {
        const item = visibleItem(retrieval.getItem(id), null)
        if (item) out.push(item)
      }
      return out
    })
  }

  function listItems({ scopeKeys = [], limit = 100 } = {}) {
    const scopes = normalizeScopes(scopeKeys)
    if (scopes.length === 0) return []
    const maxResults = boundedInt(limit, 100, 1, Math.min(maxListItems, 1000))
    return withRetrieval((retrieval) => {
      if (typeof retrieval.listItems !== 'function') {
        throw adapterError(STORAGE_RETRIEVAL_READER_CODES.UNAVAILABLE, 'storage retrieval.listItems is unavailable')
      }
      const byId = new Map()
      for (const scopeKey of scopes) {
        const response = retrieval.listItems({
          scopeKey,
          status: 'active',
          verification: 'verified',
          limit: maxResults,
          offset: 0,
        })
        const rows = Array.isArray(response) ? response : (response && Array.isArray(response.items) ? response.items : [])
        for (const row of rows) {
          const item = visibleItem(row, scopes)
          if (item && !byId.has(item.id)) byId.set(item.id, item)
        }
      }
      return [...byId.values()]
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || a.id.localeCompare(b.id))
        .slice(0, maxResults)
    })
  }

  /** Diagnostic: raw storage embedding-index state for a model descriptor (or all states). */
  function embeddingState(filter = {}) {
    const safeFilter = isRecord(filter) ? filter : {}
    return withRetrieval((retrieval) => {
      if (typeof retrieval.getEmbeddingState !== 'function') return null
      return retrieval.getEmbeddingState(safeFilter)
    })
  }

  function close() {
    closed = true
  }

  return Object.freeze({ searchLexical, searchDense, getItems, listItems, embeddingState, close })
}

export default { createStorageRetrievalReader, mapStorageItem, STORAGE_RETRIEVAL_READER_SCHEMA_VERSION, STORAGE_RETRIEVAL_READER_CODES }
