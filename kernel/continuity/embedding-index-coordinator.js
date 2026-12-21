/**
 * Opt-in background durable embedding index for verified M3 memory items.
 * No model is loaded, no network call is made and no default asset path is
 * discovered here. A trusted caller supplies a ready embedding provider.
 * Pre-step never waits on this coordinator. Dense recall is enabled only after
 * every verified active item with a real content hash has a ready vector for
 * the exact model/version/dim. Null-hash items (for example some decisions and
 * commits) are reported as unsupported, never given a fabricated hash or vector.
 */
import { openReadOnly } from '../persistence/driver.js'
import { primaryDbPath } from '../persistence/paths.js'

export const EMBEDDING_INDEX_COORDINATOR_VERSION = 'm3-embedding-index-coordinator-v1'
export const EMBEDDING_INDEX_COORDINATOR_CODES = Object.freeze({
  INVALID_OPTIONS: 'EMBEDDING_INDEX_INVALID_OPTIONS',
  INVALID_PROVIDER: 'EMBEDDING_INDEX_INVALID_PROVIDER',
  INVALID_VECTOR: 'EMBEDDING_INDEX_INVALID_VECTOR',
  EMPTY_TEXT: 'EMBEDDING_INDEX_EMPTY_TEXT',
  CLOSED: 'EMBEDDING_INDEX_CLOSED',
})
const ELIGIBLE_KINDS = Object.freeze(['document', 'report', 'decision', 'commit'])
const HASH_RE = /^[0-9a-f]{64}$/
function fail(code, message) { const error = new Error(message); error.code = code; return error }
function isPlainObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) }
function safeAudit(audit, line) { try { if (typeof audit === 'function') audit(line) } catch { /* observer containment */ } }
function errorCode(error) { return String(error && (error.code || error.name) || 'EMBEDDING_INDEX_ERROR') }
function errorMessage(error) { return String(error && error.message || error).slice(0, 300) }

export function embeddingTextForItem(item) {
  if (!item || typeof item !== 'object') return ''
  const title = typeof item.title === 'string' ? item.title.trim() : ''
  const summary = typeof item.summary === 'string' ? item.summary.trim() : ''
  const statement = typeof item.statement === 'string' ? item.statement.trim() : ''
  const body = summary || statement
  return title && body ? title + '\n' + body : (title || body)
}

export function createEmbeddingIndexCoordinator(options = {}) {
  if (!isPlainObject(options)) throw fail(EMBEDDING_INDEX_COORDINATOR_CODES.INVALID_OPTIONS, 'embedding coordinator options must be plain object')
  const { runtime, dataDir, provider, audit } = options
  if (!runtime || !runtime.m3 || !runtime.m3.vectors || typeof runtime.m3.vectors.put !== 'function' || typeof runtime.m3.vectors.setState !== 'function') throw fail(EMBEDDING_INDEX_COORDINATOR_CODES.INVALID_OPTIONS, 'embedding coordinator requires the trusted unified runtime')
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw fail(EMBEDDING_INDEX_COORDINATOR_CODES.INVALID_OPTIONS, 'embedding coordinator requires dataDir')
  if (!provider || typeof provider.embed !== 'function' || typeof provider.modelId !== 'string' || !provider.modelId || typeof provider.modelVersion !== 'string' || !provider.modelVersion || !Number.isInteger(provider.dim) || provider.dim < 1) throw fail(EMBEDDING_INDEX_COORDINATOR_CODES.INVALID_PROVIDER, 'embedding coordinator requires a compatible provider')
  const modelId = provider.modelId
  const modelVersion = provider.modelVersion
  const dim = provider.dim
  const batchSize = options.batchSize === undefined ? 32 : options.batchSize
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 256) throw fail(EMBEDDING_INDEX_COORDINATOR_CODES.INVALID_OPTIONS, 'batchSize must be 1..256')
  const maxPasses = options.maxPasses === undefined ? 3 : options.maxPasses
  if (!Number.isInteger(maxPasses) || maxPasses < 1 || maxPasses > 8) throw fail(EMBEDDING_INDEX_COORDINATOR_CODES.INVALID_OPTIONS, 'maxPasses must be 1..8')
  const abortController = new AbortController()
  let closed = false
  let state = 'idle'
  let indexReady = false
  let lastScan = null
  let lastError = null
  let inFlight = null
  let rerun = false
  let scanCount = 0
  let writtenCount = 0

  function countMissing() {
    const db = openReadOnly(primaryDbPath(dataDir))
    try {
      const placeholders = ELIGIBLE_KINDS.map(() => '?').join(',')
      const sql = `SELECT i.content_hash FROM m3_memory_items i LEFT JOIN m3_embeddings e ON e.subject_kind='memory_item' AND e.subject_id=i.item_id AND e.model_id=? AND e.model_version=? WHERE i.status='active' AND i.verification='verified' AND i.item_kind IN (${placeholders}) AND (e.status IS NULL OR e.status<>'ready' OR e.content_hash<>i.content_hash OR e.dim<>?)`
      const rows = db.prepare(sql).all(modelId, modelVersion, ...ELIGIBLE_KINDS, dim)
      let missing = 0; let unsupported = 0
      for (const row of rows) { if (typeof row.content_hash === 'string' && HASH_RE.test(row.content_hash)) missing += 1; else unsupported += 1 }
      return { missing, unsupported }
    } finally { try { db.close() } catch { /* ignore */ } }
  }
  function readPage(afterId) {
    const db = openReadOnly(primaryDbPath(dataDir))
    try {
      const placeholders = ELIGIBLE_KINDS.map(() => '?').join(',')
      const sql = `SELECT i.item_id, i.scope_key, i.content_hash, i.item_kind, i.title, i.summary, i.statement, i.updated_at, CASE WHEN e.status='ready' AND e.dim=? AND e.content_hash=i.content_hash THEN 1 ELSE 0 END AS has_current FROM m3_memory_items i LEFT JOIN m3_embeddings e ON e.subject_kind='memory_item' AND e.subject_id=i.item_id AND e.model_id=? AND e.model_version=? WHERE i.status='active' AND i.verification='verified' AND i.item_kind IN (${placeholders}) AND i.item_id>? ORDER BY i.item_id ASC LIMIT ?`
      return db.prepare(sql).all(dim, modelId, modelVersion, ...ELIGIBLE_KINDS, afterId, batchSize)
    } finally { try { db.close() } catch { /* ignore */ } }
  }
  async function persistState(status, pendingCount = 0, details = {}) {
    return runtime.m3.vectors.setState({ modelId, modelVersion, dim, status, pendingCount, ...(lastError ? { lastError } : {}), details: { coordinatorVersion: EMBEDDING_INDEX_COORDINATOR_VERSION, ...details } })
  }
  function snapshot() {
    return {
      coordinatorVersion: EMBEDDING_INDEX_COORDINATOR_VERSION, modelId, modelVersion, dim, state,
      available: !closed && indexReady && state === 'ready' && provider.available === true,
      indexReady: !closed && indexReady && state === 'ready', closed, scanCount, writtenCount,
      providerAvailable: provider.available === true, providerReason: provider.reason || null,
      lastError, lastScan,
    }
  }
  async function runScan() {
    indexReady = false
    if (closed) return snapshot()
    if (provider.available !== true) {
      state = 'unavailable'; lastError = provider.reason || 'embedding-provider-unavailable'
      try { await persistState('unavailable', 0, { reason: lastError }) } catch (error) { safeAudit(audit, `continuity: embedding-state persist failed code=${errorCode(error)}`) }
      return snapshot()
    }
    state = 'scanning'
    let embedded = 0; let fresh = 0; let unsupported = 0; let failed = 0; let scanned = 0
    const failures = []
    try { await persistState('pending', 0, { reason: 'scan-in-progress' }) } catch (error) { safeAudit(audit, `continuity: embedding-state persist failed code=${errorCode(error)}`) }
    let afterId = ''
    try {
      while (!closed) {
        const rows = readPage(afterId)
        if (rows.length === 0) break
        afterId = rows[rows.length - 1].item_id
        for (const row of rows) {
          if (closed) return snapshot()
          scanned += 1
          if (typeof row.content_hash !== 'string' || !HASH_RE.test(row.content_hash)) { unsupported += 1; continue }
          if (row.has_current === 1) { fresh += 1; continue }
          try {
            const text = embeddingTextForItem(row)
            if (!text) throw fail(EMBEDDING_INDEX_COORDINATOR_CODES.EMPTY_TEXT, 'verified item has no embeddable text')
            const raw = await provider.embed(text, { signal: abortController.signal, timeoutMs: options.timeoutMs })
            if (closed) return snapshot()
            if (!raw || typeof raw.length !== 'number' || raw.length !== dim) throw fail(EMBEDDING_INDEX_COORDINATOR_CODES.INVALID_VECTOR, 'provider returned wrong vector length')
            const vector = new Array(dim); let energy = 0
            for (let i = 0; i < dim; i += 1) { const x = Number(raw[i]); if (!Number.isFinite(x)) throw fail(EMBEDDING_INDEX_COORDINATOR_CODES.INVALID_VECTOR, 'provider returned non-finite vector component'); vector[i] = x; energy += x * x }
            if (!(energy > 0)) throw fail(EMBEDDING_INDEX_COORDINATOR_CODES.INVALID_VECTOR, 'provider returned a zero vector')
            await runtime.m3.vectors.put({ modelId, modelVersion, dim, vectors: [{ subjectId: row.item_id, scopeKey: row.scope_key, contentHash: row.content_hash, vector, status: 'ready' }] })
            embedded += 1; writtenCount += 1
          } catch (error) {
            failed += 1; lastError = errorCode(error) + ': ' + errorMessage(error)
            if (failures.length < 20) failures.push({ itemId: row.item_id, code: errorCode(error) })
            safeAudit(audit, `continuity: embedding item failed item=${row.item_id.slice(0, 96)} code=${errorCode(error)}`)
          }
        }
      }
      if (closed) return snapshot()
      scanCount += 1
      const missing = countMissing()
      lastScan = { scanned, embedded, fresh, unsupported, failed, remaining: missing.missing, unsupportedTotal: missing.unsupported, failures, at: new Date().toISOString() }
      if (missing.missing === 0) {
        state = 'ready'; indexReady = true; lastError = null
        await persistState('ready', 0, { scanned: lastScan.scanned, indexed: embedded + fresh, unsupported: missing.unsupported, failures: failed })
        safeAudit(audit, `continuity: embedding index ready model=${modelId}/${modelVersion}/${dim} indexed=${embedded + fresh} new=${embedded} reused=${fresh} unsupported=${missing.unsupported} failed=${failed}`)
      } else {
        state = provider.available === true ? 'pending' : 'unavailable'; indexReady = false
        await persistState(state, missing.missing, { remaining: missing.missing, failures: failed, unsupported: missing.unsupported, ...(lastError ? { error: lastError } : {}) })
        safeAudit(audit, `continuity: embedding index incomplete state=${state} remaining=${missing.missing} new=${embedded} failed=${failed}`)
      }
    } catch (error) {
      if (closed) return snapshot()
      state = 'pending'; indexReady = false; lastError = errorCode(error) + ': ' + errorMessage(error)
      let remaining = 0; try { remaining = countMissing().missing } catch { /* report only */ }
      try { await persistState('pending', remaining, { error: lastError }) } catch { /* state report is best effort */ }
      safeAudit(audit, `continuity: embedding scan failed closed code=${errorCode(error)}`)
    }
    return snapshot()
  }
  async function runEnsured() {
    let result = snapshot()
    for (let pass = 0; pass < maxPasses && !closed; pass += 1) {
      result = await runScan()
      if (result.state !== 'pending' || !result.lastScan || result.lastScan.embedded === 0 || result.lastScan.remaining === 0) break
    }
    return result
  }
  function ensureIndexed() {
    if (closed) return Promise.resolve(snapshot())
    if (inFlight) { rerun = true; return inFlight }
    inFlight = (async () => {
      let result
      do { rerun = false; result = await runEnsured() } while (rerun && !closed)
      return result
    })().finally(() => { inFlight = null })
    return inFlight
  }
  function notifyChanged() {
    if (closed) return
    if (indexReady || state === 'ready') { indexReady = false; state = 'dirty' }
  }
  async function close() {
    if (closed) { if (inFlight) { try { await inFlight } catch { /* ignore */ } } return }
    closed = true; indexReady = false; rerun = false
    try { abortController.abort() } catch { /* ignore */ }
    if (inFlight) { try { await inFlight } catch { /* ignore */ } }
    state = 'closed'
  }
  const models = Object.freeze({
    get modelId() { return modelId }, get modelVersion() { return modelVersion }, get dim() { return dim },
    get available() { return !closed && indexReady && state === 'ready' && provider.available === true },
    get reason() { return !closed && indexReady ? null : (closed ? 'embedding-index-closed' : (state === 'ready' ? 'embedding-provider-unavailable' : 'embedding-index-' + state)) },
    embed(text, embedOptions) { if (closed || !indexReady || provider.available !== true) return Promise.reject(fail(EMBEDDING_INDEX_COORDINATOR_CODES.CLOSED, 'embedding provider is not ready')); return provider.embed(text, embedOptions) },
  })
  return Object.freeze({ models, ensureIndexed, notifyChanged, close, status: snapshot, whenIdle() { return inFlight || Promise.resolve(snapshot()) } })
}
export default { createEmbeddingIndexCoordinator, embeddingTextForItem, EMBEDDING_INDEX_COORDINATOR_VERSION, EMBEDDING_INDEX_COORDINATOR_CODES }
