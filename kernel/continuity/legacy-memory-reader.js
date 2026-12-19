/**
 * M3 legacy long-term memory: STRICT read-only bridge from M1 SQLite GAM.
 *
 * This is a deliberately narrow slice, not a migration/automatic promotion:
 * only an atomic kind=experience GAM node carrying an explicit, well-formed
 * old-governance proof for a workspace scope is visible. Ordinary GAM facts,
 * themes, missing/candidate/claimed governance, unknown/session/global scope
 * and ambiguous keys are never guessed into the current workspace.
 *
 * Reads go only through public openReadIndex(dataDir).withSnapshot, one short
 * synchronous read-only snapshot per call, closed in finally. Nothing here
 * writes, migrates, produces embeddings or loads legacy files outside M1.
 * "verified" below means the stored old governance explicitly carries one of
 * the supported proofs; it is not a signature or a fresh trust evaluation.
 */
import { openReadIndex } from '../persistence/read-index.js'
import { workspaceKeyOf } from '../memory-governance.js'
import { normalizeText, termCoverage, isGenericWord } from './m3-text.js'

export const LEGACY_MEMORY_READER_SCHEMA_VERSION = 1
export const LEGACY_MEMORY_AUTHORITY = 'legacy-gam-governance'
export const LEGACY_MEMORY_READER_CODES = Object.freeze({
  CONFIG: 'M3_LEGACY_READER_CONFIG',
  CLOSED: 'M3_READER_CLOSED',
  UNAVAILABLE: 'M3_LEGACY_MEMORY_UNAVAILABLE',
  DENSE_UNAVAILABLE: 'M3_DENSE_UNAVAILABLE',
  DENSE_INVALID: 'M3_DENSE_INVALID_INPUT',
})

function readerError(code, message) {
  const error = new Error(message)
  error.name = 'M3LegacyMemoryReaderError'
  error.code = code
  return error
}
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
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
function passageText(item) {
  return [item.title, item.summary, item.statement, item.text]
    .filter((v) => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()).join('\n')
}
function termString(entry) {
  if (typeof entry === 'string') return entry
  if (isRecord(entry) && typeof entry.term === 'string') return entry.term
  return ''
}

/** Return null when explicitly stored old-governance evidence qualifies, else a stable exclusion reason. */
function proofReason(raw) {
  if (raw.legacy === true || raw.level === 'legacy') return 'legacy-governance-untrusted'
  if (raw.version !== 1) return 'unsupported-governance-version'
  if (raw.kind !== 'experience') return 'unsupported-governance-kind'
  if (raw.level !== 'trusted') return 'governance-not-trusted'
  const evidence = raw.evidence
  if (!isRecord(evidence)) return 'missing-verification-evidence'
  if (raw.reason === 'manual-reviewed') {
    if (evidence.verification !== 'manual-review') return 'missing-verification-evidence'
    if (raw.confirmedBy !== 'user') return 'review-not-confirmed'
    // The old governor records only the status, not the due timestamp. Refuse
    // missing/expired statuses; cannot re-check the actual deadline from M1.
    if (evidence.reviewAfter !== 'provided') return 'review-after-not-provided'
    return null
  }
  if (raw.reason === 'feedback-qualified') {
    if (evidence.verification !== 'feedback') return 'missing-verification-evidence'
    const fb = evidence.feedback
    if (!isRecord(fb)) return 'feedback-evidence-insufficient'
    const counts = [fb.helped, fb.hurt, fb.neutral]
    if (!counts.every((n) => Number.isSafeInteger(n) && n >= 0)) return 'feedback-evidence-insufficient'
    const denom = fb.helped + fb.hurt
    if (!(fb.helped >= 3 && denom > 0 && fb.helped / denom >= 0.8)) return 'feedback-evidence-insufficient'
    return null
  }
  return 'unsupported-verification-proof'
}

function scopeReason(raw) {
  const scope = String(raw.scope === undefined || raw.scope === null ? '' : raw.scope).trim().toLowerCase()
  if (scope === 'workspace') return null
  if (scope === '' || scope === 'unknown') return 'scope-missing-or-unknown'
  return 'scope-not-supported-by-legacy-bridge'
}

/** Resolve only an explicit old workspace key, or derive it from old governance.source.cwd. */
function scopeKeyReason(raw) {
  let source
  if (raw.source !== undefined && raw.source !== null) {
    if (!isRecord(raw.source)) return { reason: 'governance-source-invalid' }
    source = raw.source
  } else source = {}
  const cwd = source.cwd
  if (cwd !== undefined && cwd !== null && typeof cwd !== 'string') return { reason: 'governance-source-cwd-invalid' }
  const hasCwd = typeof cwd === 'string' && cwd.trim() !== ''
  const derived = hasCwd ? workspaceKeyOf(cwd) : ''
  if (raw.workspaceKey !== undefined && raw.workspaceKey !== null) {
    if (typeof raw.workspaceKey !== 'string') return { reason: 'workspace-key-invalid' }
    const explicit = raw.workspaceKey.trim()
    if (explicit === '') return { reason: 'workspace-key-missing' }
    if (hasCwd && derived !== '' && explicit !== derived) return { reason: 'workspace-key-mismatch' }
    return { key: explicit }
  }
  if (derived !== '') return { key: derived }
  return { reason: 'workspace-key-missing' }
}

/** Pure classifier over one materialized M1 GAM node. No I/O. */
function classifyNode(node, nowMs) {
  const fail = (reason) => ({ ok: false, reason })
  if (!isRecord(node)) return fail('invalid-gam-node')
  if (node.granularity !== 'atomic' || node.kind !== 'experience') return fail('not-legacy-experience')
  const attrs = node.attributes
  if (!isRecord(attrs)) return fail('missing-attributes')
  const raw = attrs.governance
  if (!isRecord(raw)) return fail('missing-governance')
  const sc = scopeReason(raw)
  if (sc) return fail(sc)
  const keyed = scopeKeyReason(raw)
  if (keyed.reason) return fail(keyed.reason)
  const pr = proofReason(raw)
  if (pr) return fail(pr)
  const validity = []
  for (const field of ['validFrom', 'validTo']) {
    const value = node[field]
    if (value === undefined || value === null) { validity.push(null); continue }
    if (typeof value !== 'string') return fail('node-validity-invalid')
    const ms = Date.parse(value)
    if (!Number.isFinite(ms)) return fail('node-validity-invalid')
    validity.push(ms)
  }
  if (validity[0] !== null && validity[0] > nowMs) return fail('node-not-yet-valid')
  if (validity[1] !== null && validity[1] <= nowMs) return fail('node-validity-expired')
  if (validity[0] !== null && validity[1] !== null && validity[0] > validity[1]) return fail('node-validity-invalid')
  const title = typeof node.title === 'string' ? node.title : ''
  const statement = typeof node.statement === 'string' ? node.statement : ''
  if (title.trim() === '' && statement.trim() === '') return fail('no-searchable-text')
  const nodeId = typeof node.nodeId === 'string' ? node.nodeId : ''
  if (nodeId === '') return fail('invalid-gam-node')
  const updatedAt = typeof node.updatedAt === 'string' ? node.updatedAt : null
  const serviceEventIds = Array.isArray(node.sourceEventIds) ? node.sourceEventIds.filter((v) => typeof v === 'string') : []
  const summary = typeof attrs.intent === 'string' ? attrs.intent : ''
  const provenance = Object.freeze({
    source: 'm1.gam.materialized', nodeId, version: node.version,
    idempotencyKey: node.idempotencyKey ?? null, sourceEventIds: Object.freeze([...serviceEventIds]),
    authority: LEGACY_MEMORY_AUTHORITY, governanceVersion: raw.version, governanceKind: raw.kind,
    governanceReason: raw.reason, verificationProof: raw.evidence.verification,
    reviewAfterStatus: raw.evidence.reviewAfter,
    originalExperienceId: typeof attrs.experienceId === 'string' ? attrs.experienceId : null,
  })
  const item = Object.freeze({
    id: nodeId, itemId: nodeId, kind: 'experience', itemKind: 'experience', type: 'experience',
    scopeKey: keyed.key, title, summary, statement, text: statement,
    verification: 'verified', status: 'active', authority: LEGACY_MEMORY_AUTHORITY,
    contentHash: null, hashAlgo: null, sizeBytes: null, mime: null,
    locatorPath: null, path: null, decidedAt: null, commitSha: null, repoLocator: null,
    subject: null, originThreadId: null, originRevisionId: null, originRevisionNo: null,
    originEvidenceId: null,
    originSourceEventId: serviceEventIds.length > 0 ? serviceEventIds[0] : null,
    originSourceLogSeq: null,
    sessionId: typeof raw.source?.sessionId === 'string' ? raw.source.sessionId : null,
    observedAt: updatedAt, provenance, supersedesId: null, supersededBy: null,
    validFrom: node.validFrom ?? null, validTo: node.validTo ?? null,
    versionNo: Number.isInteger(node.version) ? node.version : null, revisionHash: null,
    createdAt: null, updatedAt,
  })
  return { ok: true, item, scopeKey: keyed.key, orderKey: updatedAt || '' }
}

function errorMessage(error) {
  return error && error.message ? error.message : String(error)
}

export function createLegacyMemoryReader(options = {}) {
  const opts = isRecord(options) ? options : {}
  if (typeof opts.dataDir !== 'string' || opts.dataDir.trim() === '') {
    throw readerError(LEGACY_MEMORY_READER_CODES.CONFIG, 'createLegacyMemoryReader requires a non-empty dataDir')
  }
  const dataDir = opts.dataDir
  const openSnapshot = opts.openReadIndex === undefined ? openReadIndex : opts.openReadIndex
  if (typeof openSnapshot !== 'function') throw readerError(LEGACY_MEMORY_READER_CODES.CONFIG, 'openReadIndex must be a function')
  let allowedScopes = null
  if (opts.allowedScopes !== undefined) {
    if (!Array.isArray(opts.allowedScopes) || opts.allowedScopes.some((v) => typeof v !== 'string' || v.trim() === '')) {
      throw readerError(LEGACY_MEMORY_READER_CODES.CONFIG, 'allowedScopes must be an array of non-empty strings when provided')
    }
    allowedScopes = Object.freeze(normalizeScopes(opts.allowedScopes))
  }
  if (opts.now !== undefined && typeof opts.now !== 'function' && !(typeof opts.now === 'number' && Number.isFinite(opts.now))) {
    throw readerError(LEGACY_MEMORY_READER_CODES.CONFIG, 'now must be a finite number or function when provided')
  }
  const maxLexicalTerms = boundedInt(opts.maxLexicalTerms, 16, 1, 64)
  const maxListItems = boundedInt(opts.maxListItems, 1000, 1, 1000)
  const maxScanNodes = boundedInt(opts.maxScanNodes, 10000, 1, 100000)
  let closed = false

  function nowMs() {
    try {
      const value = typeof opts.now === 'function' ? opts.now() : (typeof opts.now === 'number' ? opts.now : Date.now())
      if (!Number.isFinite(value)) throw new Error('non-finite clock')
      return value
    } catch (error) {
      throw readerError(LEGACY_MEMORY_READER_CODES.CONFIG, 'clock failed: ' + errorMessage(error))
    }
  }
  function withSnapshot(fn) {
    if (closed) throw readerError(LEGACY_MEMORY_READER_CODES.CLOSED, 'M3 legacy memory reader is closed')
    const handle = openSnapshot(dataDir)
    try {
      if (!handle || typeof handle.withSnapshot !== 'function') {
        throw readerError(LEGACY_MEMORY_READER_CODES.UNAVAILABLE, 'M1 read index snapshot is unavailable')
      }
      return handle.withSnapshot((snapshot) => {
        if (!isRecord(snapshot) || !isRecord(snapshot.gam) || typeof snapshot.gam.listNodes !== 'function') {
          throw readerError(LEGACY_MEMORY_READER_CODES.UNAVAILABLE, 'M1 snapshot.gam is unavailable')
        }
        return fn(snapshot)
      })
    } finally {
      try { if (handle && typeof handle.close === 'function') handle.close() } catch { /* best effort, never masks result */ }
    }
  }
  function effectiveScopes(requested) {
    const scopes = normalizeScopes(requested)
    return allowedScopes === null ? scopes : scopes.filter((scope) => allowedScopes.includes(scope))
  }
  function scan(snapshot, now) {
    const gam = snapshot.gam
    const first = gam.listNodes({ granularity: 'atomic', kind: 'experience', limit: 10000, offset: 0 })
    const total = Number.isFinite(first?.total) ? first.total : (Array.isArray(first?.items) ? first.items.length : 0)
    const nodes = Array.isArray(first?.items) ? [...first.items] : []
    while (nodes.length < Math.min(total, maxScanNodes)) {
      const page = gam.listNodes({ granularity: 'atomic', kind: 'experience', limit: 10000, offset: nodes.length })
      const rows = Array.isArray(page?.items) ? page.items : []
      if (rows.length === 0) break
      for (const row of rows) { if (nodes.length < maxScanNodes) nodes.push(row) }
    }
    const visible = []
    const excluded = {}
    for (let order = 0; order < nodes.length; order += 1) {
      const verdict = classifyNode(nodes[order], now)
      if (!verdict.ok) { excluded[verdict.reason] = (excluded[verdict.reason] || 0) + 1; continue }
      visible.push({ ...verdict, order })
    }
    return { total, scanned: nodes.length, truncated: total > nodes.length, visible: visible.map((v) => ({ ...v, orderKey: v.orderKey })), excluded, orderCounter: nodes.length }
  }
  function errorState(error) {
    return { reason: error && error.code ? error.code : 'legacy-reader-failed', message: errorMessage(error) }
  }

  function searchLexical({ scopeKeys = [], terms = [], excludeTerms = [], limit = 20 } = {}) {
    if (closed) throw readerError(LEGACY_MEMORY_READER_CODES.CLOSED, 'M3 legacy memory reader is closed')
    const scopes = effectiveScopes(scopeKeys)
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
      .map((entry) => normalizeText(termString(entry)).trim()).filter((term) => term !== '')
    const now = nowMs()
    return withSnapshot((snapshot) => {
      const state = scan(snapshot, now)
      const hits = []
      for (const entry of state.visible) {
        if (!scopes.includes(entry.scopeKey)) continue
        const fullText = passageText(entry.item)
        if (excludes.length > 0) {
          const normalized = normalizeText(fullText)
          if (excludes.some((excluded) => normalized.includes(excluded))) continue
        }
        const coverage = termCoverage(weighted, fullText)
        if (coverage.matchedTerms.length === 0) continue
        hits.push({ entry, matchedTerms: [...coverage.matchedTerms], lexicalScore: coverage.coverage })
      }
      hits.sort((a, b) => b.lexicalScore - a.lexicalScore || a.entry.order - b.entry.order || a.entry.item.id.localeCompare(b.entry.item.id))
      return hits.slice(0, maxResults).map(({ entry, matchedTerms, lexicalScore }) => ({ item: entry.item, matchedTerms: Object.freeze(matchedTerms), lexicalScore }))
    })
  }

  function getItems(ids = [], callOptions = {}) {
    if (closed) throw readerError(LEGACY_MEMORY_READER_CODES.CLOSED, 'M3 legacy memory reader is closed')
    if (!Array.isArray(ids)) return []
    const callScopes = isRecord(callOptions) && callOptions.scopeKeys !== undefined ? callOptions.scopeKeys : allowedScopes
    const scopes = effectiveScopes(callScopes || [])
    if (scopes.length === 0) return []
    const wanted = []
    for (const id of ids) {
      if (typeof id !== 'string' || id === '' || wanted.includes(id)) continue
      wanted.push(id)
      if (wanted.length >= 200) break
    }
    if (wanted.length === 0) return []
    const now = nowMs()
    return withSnapshot((snapshot) => {
      if (typeof snapshot.gam.getNode !== 'function') throw readerError(LEGACY_MEMORY_READER_CODES.UNAVAILABLE, 'M1 snapshot.gam.getNode is unavailable')
      const out = []
      for (const id of wanted) {
        const verdict = classifyNode(snapshot.gam.getNode(id), now)
        if (verdict.ok && scopes.includes(verdict.scopeKey)) out.push(verdict.item)
      }
      return out
    })
  }

  function listItems({ scopeKeys = [], limit = 100 } = {}) {
    if (closed) throw readerError(LEGACY_MEMORY_READER_CODES.CLOSED, 'M3 legacy memory reader is closed')
    const scopes = effectiveScopes(scopeKeys)
    if (scopes.length === 0) return []
    const maxResults = boundedInt(limit, 100, 1, maxListItems)
    const now = nowMs()
    return withSnapshot((snapshot) => {
      const state = scan(snapshot, now)
      return state.visible.filter((entry) => scopes.includes(entry.scopeKey))
        .sort((a, b) => String(b.orderKey || '').localeCompare(String(a.orderKey || '')) || a.item.id.localeCompare(b.item.id))
        .slice(0, maxResults).map((entry) => entry.item)
    })
  }

  const DENSE_UNAVAILABLE_MESSAGE = 'legacy GAM/experience projection contains no persisted M3 embedding vectors'
  function searchDense({ scopeKeys = [], model = null, vector = null, topK = 20 } = {}) {
    if (closed) throw readerError(LEGACY_MEMORY_READER_CODES.CLOSED, 'M3 legacy memory reader is closed')
    const scopes = effectiveScopes(scopeKeys)
    if (scopes.length === 0) return []
    const invalid = (message) => readerError(LEGACY_MEMORY_READER_CODES.DENSE_INVALID, message)
    if (!isRecord(model)) throw invalid('embedding model descriptor is required')
    if (typeof model.modelId !== 'string' || model.modelId.trim() === '') throw invalid('model.modelId must be a non-empty string')
    if (typeof model.modelVersion !== 'string' || model.modelVersion.trim() === '') throw invalid('model.modelVersion must be a non-empty string')
    const dim = model.dim
    if (!Number.isInteger(dim) || dim < 1 || dim > 65536) throw invalid('model.dim must be a positive integer')
    if (!vector || typeof vector.length !== 'number' || vector.length !== dim) throw invalid('vector length must equal model.dim')
    let energy = 0
    for (let i = 0; i < dim; i += 1) {
      const x = Number(vector[i])
      if (!Number.isFinite(x)) throw invalid('vector components must be finite numbers')
      energy += x * x
    }
    if (!(energy > 0)) throw invalid('vector must be non-zero')
    boundedInt(topK, 20, 1, 100)
    throw readerError(LEGACY_MEMORY_READER_CODES.DENSE_UNAVAILABLE, DENSE_UNAVAILABLE_MESSAGE)
  }

  /** Diagnostics only: counts and reasons, never excluded rows or their text. */
  function diagnostics() {
    if (closed) throw readerError(LEGACY_MEMORY_READER_CODES.CLOSED, 'M3 legacy memory reader is closed')
    const now = nowMs()
    return withSnapshot((snapshot) => {
      const state = scan(snapshot, now)
      return Object.freeze({
        schemaVersion: LEGACY_MEMORY_READER_SCHEMA_VERSION, authority: LEGACY_MEMORY_AUTHORITY,
        asOfSeq: snapshot.asOfSeq, candidateKind: 'atomic/experience',
        totalCandidates: state.total, scannedNodes: state.scanned, truncated: state.truncated,
        eligible: state.visible.length, excluded: Object.freeze({ ...state.excluded }),
        dense: Object.freeze({ status: 'unavailable', reason: 'no-persisted-legacy-vectors' }),
      })
    })
  }
  function getEmbeddingState() {
    if (closed) throw readerError(LEGACY_MEMORY_READER_CODES.CLOSED, 'M3 legacy memory reader is closed')
    return Object.freeze({ status: 'unavailable', available: false, count: 0, reason: 'no-persisted-legacy-vectors', authority: LEGACY_MEMORY_AUTHORITY })
  }
  function close() {
    closed = true
  }
  return Object.freeze({
    searchLexical, searchDense, getItems, listItems, diagnostics,
    getEmbeddingState, embeddingState: getEmbeddingState, close,
  })
}

export default { createLegacyMemoryReader, LEGACY_MEMORY_READER_SCHEMA_VERSION, LEGACY_MEMORY_AUTHORITY, LEGACY_MEMORY_READER_CODES }
