/**
 * M3 legacy association bridge (read-only, explicit provenance).
 *
 * Composes the current deterministic M3 storage reader with the conservative
 * legacy GAM/experience reader. Legacy rows enter ONLY the long-term
 * association candidate pool (lexical channel). They are never current work
 * references, never a dense-vector source, and never bypass scope/eligibility
 * checks in the retrieval pipeline.
 *
 * Dense recall is delegated to the storage reader alone. If no storage dense
 * channel exists the composite omits searchDense; nothing here fabricates
 * vectors or forwards model calls to the legacy reader.
 *
 * Scope namespaces: current M3 storage scopes are normalized workspace paths,
 * while legacy governance rows carry workspaceKeyOf(cwd) hashes. The bridge
 * deterministically maps each requested storage scope to that governance key
 * (or an explicit legacyScopeMap entry) for the legacy reader, and maps only
 * matching legacy hits back to the requested storage scope. The original key
 * stays in item.provenance.legacyScopeKey. No context/guess is used to derive
 * a workspace. For non-path storage scopes, supply an explicit legacyScopeMap.
 */
import { workspaceKeyOf } from '../memory-governance.js'
import { readStoreState, primaryDbPath } from '../persistence/paths.js'
import { openReadOnly, configureReadConnection } from '../persistence/driver.js'
import { assertDatabaseSchema, schemaSummary } from '../persistence/migrations.js'
import { createGamReadRepository } from '../persistence/gam-repository.js'
import { recoverInterruptedRestore } from '../persistence/backup.js'
import { persistenceError, ERROR_CODES } from '../persistence/errors.js'

export const LEGACY_ASSOCIATION_BRIDGE_SCHEMA_VERSION = 1
export const LEGACY_BRIDGE_AUTHORITY = 'legacy-gam-governance'
export const LEGACY_BRIDGE_CODES = Object.freeze({
  CONFIG: 'M3_LEGACY_BRIDGE_CONFIG',
  LEXICAL_UNAVAILABLE: 'M3_LEXICAL_UNAVAILABLE',
})

function isRecord(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }
function errWithCode(code, message) { const e = new Error(message); e.name = 'M3LegacyAssociationBridgeError'; e.code = code; return e }
function shortError(error) {
  const code = error && typeof error.code === 'string' && error.code ? error.code : null
  const name = error && typeof error.name === 'string' ? error.name : 'Error'
  let message = ''
  try { message = String(error && error.message !== undefined ? error.message : error).slice(0, 240) } catch { message = '' }
  return { code: code || name, message }
}
function normalizeScopes(value) {
  const out = []
  if (!Array.isArray(value)) return out
  for (const s of value) {
    if (typeof s !== 'string') continue
    const t = s.trim()
    if (t !== '' && !out.includes(t)) out.push(t)
  }
  return out
}
function itemIdOf(item) {
  if (!isRecord(item)) return null
  const id = item.id ?? item.itemId ?? item.item_id
  return typeof id === 'string' && id !== '' ? id : null
}
function scopeOf(item) { return item && typeof item.scopeKey === 'string' ? item.scopeKey : (item && typeof item.scope_key === 'string' ? item.scope_key : '') }

/**
 * @param {object} options
 * @param {object|null} [options.storageReader] current M3 storage retrieval reader
 * @param {object|null} [options.legacyReader] createLegacyMemoryReader result
 * @param {Map|object} [options.legacyScopeMap] explicit storage scope -> legacy governance workspaceKey map;
 *        when omitted, each path-like storage scope is mapped with workspaceKeyOf(scope)
 * @param {Function} [options.onDiagnostic] receives per-source diagnostic events
 */
export function createLegacyBridgedRetrievalReader(options = {}) {
  const opts = isRecord(options) ? options : {}
  const storage = opts.storageReader || null
  const legacy = opts.legacyReader || null
  const onDiagnostic = typeof opts.onDiagnostic === 'function' ? opts.onDiagnostic : null
  if (storage !== null && typeof storage.searchLexical !== 'function') throw errWithCode(LEGACY_BRIDGE_CODES.CONFIG, 'storageReader must implement searchLexical when provided')
  if (legacy !== null && typeof legacy.searchLexical !== 'function') throw errWithCode(LEGACY_BRIDGE_CODES.CONFIG, 'legacyReader must implement searchLexical when provided')
  if (storage === null && legacy === null) throw errWithCode(LEGACY_BRIDGE_CODES.CONFIG, 'at least one retrieval reader is required')
  const storageDense = !!(storage && typeof storage.searchDense === 'function')
  const explicitScopeMap = opts.legacyScopeMap instanceof Map ? opts.legacyScopeMap
    : (isRecord(opts.legacyScopeMap) ? new Map(Object.entries(opts.legacyScopeMap)) : null)
  function legacyScopeKeyFor(storageScope) {
    if (explicitScopeMap && explicitScopeMap.has(storageScope)) {
      const mapped = explicitScopeMap.get(storageScope)
      return typeof mapped === 'string' && mapped.trim() !== '' ? mapped.trim() : ''
    }
    if (explicitScopeMap) return ''
    return workspaceKeyOf(storageScope)
  }
  function planLegacyScopes(storageScopes) {
    const entries = []
    const byStorage = new Map()
    const byLegacy = new Map()
    const ambiguousLegacy = new Set()
    for (const storageScope of storageScopes) {
      const legacyScopeKey = legacyScopeKeyFor(storageScope)
      if (!legacyScopeKey) continue
      if (byLegacy.has(legacyScopeKey) && byLegacy.get(legacyScopeKey) !== storageScope) { ambiguousLegacy.add(legacyScopeKey); continue }
      byStorage.set(storageScope, legacyScopeKey)
      byLegacy.set(legacyScopeKey, storageScope)
      entries.push({ storageScope, legacyScopeKey })
    }
    for (const key of ambiguousLegacy) byLegacy.delete(key)
    return { entries, byStorage, byLegacy }
  }
  /** Attach only the bridge scope namespace translation; original governance key stays in provenance. */
  function adaptLegacyItem(raw, originScope) {
    if (!isRecord(raw) || raw.authority !== LEGACY_BRIDGE_AUTHORITY) return null
    const rawLegacyScope = scopeOf(raw)
    const provenance = isRecord(raw.provenance) ? { ...raw.provenance, legacyScopeKey: rawLegacyScope } : { legacyScopeKey: rawLegacyScope }
    return Object.freeze({ ...raw, scopeKey: originScope, provenance: Object.freeze(provenance) })
  }
  const events = []
  function emit(event) {
    const frozen = Object.freeze({ ...event })
    events.push(frozen)
    if (onDiagnostic) { try { onDiagnostic(frozen) } catch { /* diagnostics must never break retrieval */ } }
  }
  function diagnostics() { return events.map((e) => ({ ...e })) }
  function describeSources() {
    return Object.freeze({
      schemaVersion: LEGACY_ASSOCIATION_BRIDGE_SCHEMA_VERSION,
      storage: Object.freeze({ configured: storage !== null, lexical: storage !== null, dense: storageDense, authority: 'deterministic-m3-storage' }),
      legacy: Object.freeze({ configured: legacy !== null, lexical: legacy !== null, dense: false, authority: LEGACY_BRIDGE_AUTHORITY, verificationBasis: 'legacy-governance-record', scopeMapping: explicitScopeMap ? 'explicit-legacyScopeMap' : 'workspaceKeyOf' }),
    })
  }

  function searchLexical({ scopeKeys = [], terms = [], excludeTerms = [], limit = 20 } = {}) {
    const scopes = normalizeScopes(scopeKeys)
    const maxResults = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20
    if (scopes.length === 0) return []
    const legacyPlan = planLegacyScopes(scopes)
    const claimed = []
    const sources = [
      { name: 'storage', reader: storage, priority: 0 },
      { name: 'legacy', reader: legacy, priority: 1 },
    ]
    let succeeded = 0
    let failed = 0
    for (const src of sources) {
      if (!src.reader) { emit({ source: src.name, operation: 'searchLexical', status: 'not-configured', count: 0 }); continue }
      try {
        const isLegacy = src.name === 'legacy'
        const callScopes = isLegacy ? [...legacyPlan.byStorage.values()] : scopes
        if (isLegacy && callScopes.length === 0) {
          succeeded += 1
          emit({ source: src.name, operation: 'searchLexical', status: 'ok', count: 0, partial: failed > 0 })
          continue
        }
        const raw = src.reader.searchLexical({ scopeKeys: callScopes, terms, excludeTerms, limit: maxResults })
        const list = Array.isArray(raw) ? raw : []
        let accepted = 0
        for (let i = 0; i < list.length; i += 1) {
          const entry = list[i]
          if (!isRecord(entry) || !isRecord(entry.item)) continue
          let item = entry.item
          if (isLegacy) {
            const originScope = legacyPlan.byLegacy.get(scopeOf(entry.item))
            if (!originScope) continue
            item = adaptLegacyItem(entry.item, originScope)
          }
          const id = itemIdOf(item)
          if (!id || !scopes.includes(scopeOf(item))) continue
          const score = typeof entry.lexicalScore === 'number' && Number.isFinite(entry.lexicalScore) ? entry.lexicalScore : 0
          const termsOut = Array.isArray(entry.matchedTerms) ? entry.matchedTerms.filter((t) => typeof t === 'string') : []
          claimed.push({ src: src.name, priority: src.priority, rank: i + 1, id, item, matchedTerms: termsOut, lexicalScore: score })
          accepted += 1
        }
        succeeded += 1
        emit({ source: src.name, operation: 'searchLexical', status: 'ok', count: accepted, partial: failed > 0 })
      } catch (error) {
        failed += 1
        emit({ source: src.name, operation: 'searchLexical', status: 'error', count: 0, error: shortError(error), partial: true })
      }
    }
    if (succeeded === 0) {
      const error = errWithCode(LEGACY_BRIDGE_CODES.LEXICAL_UNAVAILABLE, 'no configured lexical memory source succeeded')
      error.diagnostics = diagnostics()
      throw error
    }
    // Merge by item id. Storage wins identity/body; scores never add across sources.
    const merged = new Map()
    for (const hit of claimed) {
      const existing = merged.get(hit.id)
      if (!existing) {
        merged.set(hit.id, { item: hit.item, matchedTerms: [...hit.matchedTerms], lexicalScore: hit.lexicalScore, priority: hit.priority, rank: hit.rank, sources: [hit.src] })
        continue
      }
      if (hit.priority < existing.priority) {
        existing.item = hit.item; existing.priority = hit.priority; existing.rank = hit.rank
      }
      for (const t of hit.matchedTerms) if (!existing.matchedTerms.includes(t)) existing.matchedTerms.push(t)
      if (hit.lexicalScore > existing.lexicalScore) existing.lexicalScore = hit.lexicalScore
      if (!existing.sources.includes(hit.src)) existing.sources.push(hit.src)
    }
    return [...merged.values()]
      .sort((a, b) => b.lexicalScore - a.lexicalScore || a.priority - b.priority || a.rank - b.rank || String(a.item.id).localeCompare(String(b.item.id)))
      .slice(0, maxResults)
      .map((m) => ({ item: m.item, matchedTerms: m.matchedTerms, lexicalScore: m.lexicalScore, sources: m.sources }))
  }

  function getItems(ids = [], callOptions = {}) {
    if (!Array.isArray(ids)) return []
    const requested = []
    for (const id of ids) if (typeof id === 'string' && id !== '' && !requested.includes(id)) requested.push(id)
    if (requested.length === 0) return []
    const out = []
    const seen = new Set()
    if (storage && typeof storage.getItems === 'function') {
      try {
        const rows = storage.getItems(requested)
        if (Array.isArray(rows)) for (const row of rows) {
          const id = itemIdOf(row)
          if (!id || seen.has(id)) continue
          seen.add(id); out.push(row)
          emit({ source: 'storage', operation: 'getItems', status: 'ok', count: 1 })
        }
      } catch (error) { emit({ source: 'storage', operation: 'getItems', status: 'error', count: 0, error: shortError(error), partial: true }) }
    }
    // Legacy rows are scope-bound: require an explicit request scope rather than
    // inheriting any broad reader default. Current storage rows always win on id clash.
    const scopes = normalizeScopes(isRecord(callOptions) ? callOptions.scopeKeys : undefined)
    if (legacy && typeof legacy.getItems === 'function' && scopes.length > 0) {
      const legacyPlan = planLegacyScopes(scopes)
      try {
        const legacyKeys = [...legacyPlan.byStorage.values()]
        const rows = legacyKeys.length > 0 ? legacy.getItems(requested, { scopeKeys: legacyKeys }) : []
        if (Array.isArray(rows)) for (const row of rows) {
          const originScope = legacyPlan.byLegacy.get(scopeOf(row))
          if (!originScope) continue
          const adapted = adaptLegacyItem(row, originScope)
          const id = itemIdOf(adapted)
          if (!id || seen.has(id)) continue
          seen.add(id); out.push(adapted)
          emit({ source: 'legacy', operation: 'getItems', status: 'ok', count: 1 })
        }
      } catch (error) { emit({ source: 'legacy', operation: 'getItems', status: 'error', count: 0, error: shortError(error), partial: true }) }
    }
    return out
  }

  /** Bounded merged listing for diagnostics/adapters. Not used for work references. */
  function listItems({ scopeKeys = [], limit = 100 } = {}) {
    const scopes = normalizeScopes(scopeKeys)
    const maxResults = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 1000) : 100
    if (scopes.length === 0) return []
    const legacyPlan = planLegacyScopes(scopes)
    const rows = []
    const seen = new Set()
    for (const src of [{ name: 'storage', reader: storage }, { name: 'legacy', reader: legacy }]) {
      if (!src.reader || typeof src.reader.listItems !== 'function') continue
      try {
        const isLegacy = src.name === 'legacy'
        const callScopes = isLegacy ? [...legacyPlan.byStorage.values()] : scopes
        if (isLegacy && callScopes.length === 0) {
          emit({ source: src.name, operation: 'listItems', status: 'ok', count: 0 })
          continue
        }
        const raw = src.reader.listItems({ scopeKeys: callScopes, limit: maxResults })
        const list = Array.isArray(raw) ? raw : []
        let count = 0
        for (const rawRow of list) {
          let row = rawRow
          if (isLegacy) {
            const originScope = legacyPlan.byLegacy.get(scopeOf(rawRow))
            if (!originScope) continue
            row = adaptLegacyItem(rawRow, originScope)
          }
          const id = itemIdOf(row)
          if (!id || seen.has(id) || !scopes.includes(scopeOf(row))) continue
          seen.add(id); rows.push(row); count += 1
        }
        emit({ source: src.name, operation: 'listItems', status: 'ok', count })
      } catch (error) { emit({ source: src.name, operation: 'listItems', status: 'error', count: 0, error: shortError(error), partial: true }) }
    }
    return rows.slice(0, maxResults)
  }

  /** Current-work reference snapshot: deterministic storage rows only, never legacy experiences. */
  function listReferenceItems({ scopeKeys = [], limit = 500 } = {}) {
    const scopes = normalizeScopes(scopeKeys)
    if (!storage || typeof storage.listItems !== 'function' || scopes.length === 0) return []
    const maxResults = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 2000) : 500
    try {
      const raw = storage.listItems({ scopeKeys: scopes, limit: maxResults })
      const list = Array.isArray(raw) ? raw : []
      return list.filter((row) => { const id = itemIdOf(row); return id && scopes.includes(scopeOf(row)) && (row.authority === undefined || row.authority === null || row.authority !== LEGACY_BRIDGE_AUTHORITY) }).slice(0, maxResults)
    } catch (error) {
      emit({ source: 'storage', operation: 'listReferenceItems', status: 'error', count: 0, error: shortError(error), partial: true })
      return []
    }
  }

  const composite = {
    schemaVersion: LEGACY_ASSOCIATION_BRIDGE_SCHEMA_VERSION,
    searchLexical, getItems, listItems, listReferenceItems,
    diagnostics, describeSources,
  }
  if (storageDense) {
    composite.searchDense = function searchDense(request = {}) {
      // Dense channel is storage-only. Legacy reader dense is never called.
      const raw = storage.searchDense(request)
      const hits = Array.isArray(raw) ? raw : []
      return hits.filter((h) => !(isRecord(h) && isRecord(h.item) && h.item.authority === LEGACY_BRIDGE_AUTHORITY))
    }
  }
  return Object.freeze(composite)
}

export default { createLegacyBridgedRetrievalReader, LEGACY_BRIDGE_AUTHORITY }

/**
 * Read-only snapshot opener for governed legacy GAM nodes on the current store.
 * The frozen M1 openReadIndex accepts only v1; this opener validates every
 * known applied migration (v1..v5) with its real checksum and requires the
 * marker/database versions to match. Unknown newer layouts stay refused.
 * It never migrates, writes, or falls back to guessed scopes.
 */
export function openLegacyCompatibleGamReadIndex(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'legacy GAM read index requires dataDir')
  recoverInterruptedRestore(dataDir)
  const state = readStoreState(dataDir)
  if (state.backend !== 'sqlite') throw persistenceError(ERROR_CODES.NOT_SQLITE, 'legacy GAM read index requires a sqlite backend marker', { details: { backend: state.backend } })
  const dbPath = primaryDbPath(dataDir)
  const db = openReadOnly(dbPath)
  let metadata
  try {
    configureReadConnection(db)
    // strictKnown validates v1..v5 names/checksums; allowNewer stays false so an unknown future layout is refused.
    assertDatabaseSchema(db, { strictKnown: true, allowNewer: false })
    const summary = schemaSummary(db)
    if (Number(state.schemaVersion) !== Number(summary.schemaVersion)) {
      throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'store marker schemaVersion does not match the database schema: ' + state.schemaVersion + ' != ' + summary.schemaVersion, { details: { marker: state.schemaVersion, database: summary.schemaVersion } })
    }
    metadata = { schemaVersion: summary.schemaVersion, generation: state.generation }
  } catch (error) { try { db.close() } catch { /* ignore */ } throw error }
  let closed = false
  let gam = null
  return {
    status() { if (closed) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'legacy GAM read index is closed'); return { backend: 'sqlite', dbPath, generation: metadata.generation, schemaVersion: metadata.schemaVersion } },
    withSnapshot(fn) {
      if (closed) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'legacy GAM read index is closed')
      if (typeof fn !== 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'withSnapshot requires a synchronous callback function')
      if (db.isTransaction) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'nested read snapshots are not supported')
      if (!gam) gam = createGamReadRepository(db)
      db.exec('BEGIN DEFERRED')
      let finished = false
      try {
        const seqRow = db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM change_feed').get()
        const view = Object.freeze({ backend: 'sqlite', generation: metadata.generation, schemaVersion: metadata.schemaVersion, asOfSeq: Number(seqRow && seqRow.seq !== undefined ? seqRow.seq : 0), gam })
        const result = fn(view)
        if (result && typeof result.then === 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'withSnapshot callback must be synchronous')
        db.exec('ROLLBACK'); finished = true
        return result
      } catch (error) { if (!finished) { try { db.exec('ROLLBACK') } catch { /* ignore */ } } throw error }
    },
    close() { if (closed) return; closed = true; try { db.close() } catch { /* ignore */ } },
  }
}
