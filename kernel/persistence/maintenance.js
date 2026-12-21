/**
 * M1 maintenance: derived FTS5 indexes over gam_nodes / experience_index / skill_index.
 * FTS is derivative, never authoritative. All mutations happen inside the single write actor
 * (or inside the caller's transaction for enqueueSearchIndex).
 *
 * Incremental model:
 *   - GAM source changes are read from the append-only change_feed using indexed_seq as watermark.
 *   - experience/skill writers call enqueueSearchIndex(tx, docKind, docId) in the same transaction;
 *     the durable jobs row is the dirty marker.
 *   - One runSearchIndexChunk call = one bounded BEGIN IMMEDIATE transaction; on failure the whole
 *     batch rolls back and only last_error is recorded in a separate short transaction.
 *
 * Rebuild is chunked in three keyset phases (gam_nodes, experience_index, skill_index). Begin clears
 * target FTS tables and sets built_at=NULL; batches fill them while built_at stays NULL; finish stamps
 * built_at and keeps indexed_seq at the begin-time feed watermark, so writes that raced the rebuild
 * remain visible as stale and are replayed by the next incremental refresh.
 */
import crypto from 'node:crypto'
import { persistenceError, ERROR_CODES } from './errors.js'
import { openReadOnly } from './driver.js'
import { primaryDbPath } from './paths.js'
import { withImmediateTransaction } from './driver.js'

export const SEARCH_TOKENIZERS = Object.freeze({
  trigram: Object.freeze({ key: 'trigram', name: 'fts_trigram', table: 'search_fts_trigram', version: 'fts5-trigram-v1' }),
  unicode: Object.freeze({ key: 'unicode', name: 'fts_unicode', table: 'search_fts_unicode', version: 'fts5-unicode61-v1' }),
})
export const SEARCH_DOC_KINDS = Object.freeze(['gam_node', 'experience', 'skill'])
export const REBUILD_PHASES = Object.freeze(['gam', 'experience', 'skill'])
export const DEFAULT_SEARCH_BATCH_LIMIT = 100
const MAX_SEARCH_BATCH_LIMIT = 1000
const JOB_KIND = 'search.index'

/** Typed maintenance failures: a concurrent rebuild never silently shares or destroys an active one. */
export const SEARCH_REBUILD_BUSY = 'SEARCH_REBUILD_BUSY'
export const SEARCH_REBUILD_INCOMPLETE = 'SEARCH_REBUILD_INCOMPLETE'

function badRequest(message, details) { return persistenceError(ERROR_CODES.BAD_REQUEST, message, details ? { details } : undefined) }

function resolveTokenizers(value, { allowDefaultBoth = true } = {}) {
  const raw = value === undefined || value === null ? (allowDefaultBoth ? 'both' : '') : String(value).trim().toLowerCase()
  if (raw === 'both' || raw === 'all') return allowDefaultBoth ? ['trigram', 'unicode'] : (() => { throw badRequest('searchDerived requires explicit tokenizer') })()
  if (raw === 'trigram' || raw === 'fts_trigram' || raw === 'trigram_v1') return ['trigram']
  if (raw === 'unicode' || raw === 'unicode61' || raw === 'fts_unicode' || raw === 'fts_unicode61' || raw === 'unicode61_v1') return ['unicode']
  throw badRequest('unsupported search tokenizer: ' + String(value) + ' (expected trigram | unicode | both)')
}

function tokenizerArg(tokens) { return tokens.length === 2 ? 'both' : tokens[0] }

function normalizeBatchLimit(value, fallback = DEFAULT_SEARCH_BATCH_LIMIT) {
  if (value === undefined || value === null) return fallback
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_SEARCH_BATCH_LIMIT) throw badRequest('batchLimit must be an integer between 1 and ' + MAX_SEARCH_BATCH_LIMIT)
  return value
}

function nowIso(value) { return value instanceof Date ? value.toISOString() : typeof value === 'string' && value ? value : new Date().toISOString() }

export function normalizeSearchDocKind(value) {
  const raw = String(value === undefined || value === null ? '' : value)
  const aliases = { gam: 'gam_node', gam_node: 'gam_node', gam_nodes: 'gam_node', experience: 'experience', experience_index: 'experience', skill: 'skill', skill_index: 'skill' }
  if (!Object.prototype.hasOwnProperty.call(aliases, raw)) throw badRequest('unsupported search doc kind: ' + raw + ' (expected gam_node | experience | skill)')
  return aliases[raw]
}

function collectStrings(value, out = []) {
  if (value === null || value === undefined) return out
  if (typeof value === 'string') { const s = value.trim(); if (s) out.push(s); return out }
  if (Array.isArray(value)) { for (const item of value) collectStrings(item, out); return out }
  if (typeof value === 'object') { for (const item of Object.values(value)) collectStrings(item, out); return out }
  return out
}
function jsonStrings(text) {
  if (text === null || text === undefined || text === '') return []
  if (typeof text !== 'string') return collectStrings(text)
  try { return collectStrings(JSON.parse(text)) } catch { return [text] }
}
function joinUnique(parts) {
  const seen = new Set(); const out = []
  for (const part of parts) { for (const s of collectStrings(part)) { if (!seen.has(s)) { seen.add(s); out.push(s) } } }
  return out.join('\n')
}

/** Pure projection from the current authoritative row to FTS columns; null means the doc is absent. */
export function searchDocFor(db, docKind, docId) {
  const kind = normalizeSearchDocKind(docKind); const id = String(docId)
  if (kind === 'gam_node') {
    const row = db.prepare('SELECT node_id, title, statement, c_sum_json, attributes_json, kind, granularity FROM gam_nodes WHERE node_id=?').get(id)
    if (!row) return null
    return { docKind: kind, docId: id, title: row.title === null || row.title === undefined ? '' : String(row.title), body: joinUnique([row.statement, jsonStrings(row.c_sum_json), jsonStrings(row.attributes_json)]) }
  }
  if (kind === 'experience') {
    const row = db.prepare('SELECT id, intent, action, type_name, family, kind, outcome, labels_json, context_json, artifacts_json FROM experience_index WHERE id=?').get(id)
    if (!row) return null
    const title = row.intent || row.action || id
    return { docKind: kind, docId: id, title: String(title), body: joinUnique([row.intent, row.action, row.type_name, row.family, row.kind, row.outcome, jsonStrings(row.labels_json), jsonStrings(row.context_json), jsonStrings(row.artifacts_json)]) }
  }
  const row = db.prepare('SELECT skill_dir, skill_id, name, type_name, description FROM skill_index WHERE skill_dir=?').get(id)
  if (!row) return null
  return { docKind: kind, docId: id, title: row.name || row.skill_id || id, body: joinUnique([row.description, row.type_name, row.skill_id]) }
}

function stateRows(db) { const out = new Map(); for (const row of db.prepare('SELECT * FROM search_index_state').all()) out.set(row.name, row); return out }
function latestFeedSeq(db) { return Number(db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM change_feed').get().m) }
function pendingJobs(db) { return Number(db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE kind=? AND status IN ('queued','leased')").get(JOB_KIND).n) }

function ensureState(tx, spec, now) {
  tx.prepare('INSERT INTO search_index_state(name, indexed_seq, doc_count, tokenizer_version, built_at, last_error) VALUES (?, 0, 0, ?, NULL, NULL) ON CONFLICT(name) DO NOTHING').run(spec.name, spec.version)
}
function countDocs(tx, spec) { return Number(tx.prepare('SELECT COUNT(*) AS n FROM ' + spec.table).get().n) }
function docList(tokens) { return tokens.map((key) => SEARCH_TOKENIZERS[key]) }
function placeholders(list) { return list.map(() => '?').join(', ') }

function upsertDoc(tx, tokens, docKind, docId, doc) {
  for (const key of tokens) {
    const spec = SEARCH_TOKENIZERS[key]
    tx.prepare('DELETE FROM ' + spec.table + ' WHERE doc_kind=? AND doc_id=?').run(docKind, docId)
    if (doc) tx.prepare('INSERT INTO ' + spec.table + '(doc_kind, doc_id, title, body) VALUES (?, ?, ?, ?)').run(docKind, docId, doc.title, doc.body)
  }
}

function auditSearch(tx, ctx, now, action, targetId, detail) {
  const actorKind = ctx.actor === 'system' ? 'system' : 'maintenance'
  const actorId = ctx.actorId !== undefined && ctx.actorId !== null ? String(ctx.actorId) : (ctx.actor !== undefined && ctx.actor !== null ? String(ctx.actor) : 'search-maintenance')
  tx.prepare('INSERT INTO audit_log(id, ts, change_seq, actor_kind, actor_id, action, target_kind, target_id, reason, request_id, tx_id, before_hash, after_hash, detail_json) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, ?)').run(
    'aud_' + crypto.randomUUID(), now, actorKind, actorId, action, 'search_index', targetId,
    ctx.requestId === undefined || ctx.requestId === null ? null : String(ctx.requestId),
    ctx.txId === undefined || ctx.txId === null ? null : String(ctx.txId), JSON.stringify(detail || {})
  )
}

function stateView(db, key, latestSeq, pending) {
  const spec = SEARCH_TOKENIZERS[key]
  const row = db.prepare('SELECT * FROM search_index_state WHERE name=?').get(spec.name) || null
  const indexedSeq = row ? Number(row.indexed_seq) : 0
  const docCount = row ? Number(row.doc_count) : 0
  const builtAt = row ? row.built_at : null
  const versionOk = !!row && row.tokenizer_version === spec.version
  const ready = !!row && builtAt !== null && builtAt !== undefined && versionOk
  return { tokenizer: key, name: spec.name, table: spec.table, tokenizerVersion: row ? row.tokenizer_version : spec.version, expectedTokenizerVersion: spec.version, indexedSeq, docCount, builtAt: builtAt === undefined ? null : builtAt, lastError: row && row.last_error !== undefined ? row.last_error : null, ready, stale: !ready || indexedSeq < latestSeq || pending > 0 }
}

function noteError(db, tokens, error) {
  const message = error && error.message ? String(error.message) : String(error)
  try {
    if (db.isTransaction) return
    withImmediateTransaction(db, () => {
      for (const key of tokens) { const spec = SEARCH_TOKENIZERS[key]; db.prepare('UPDATE search_index_state SET last_error=? WHERE name=?').run(message.slice(0, 2000), spec.name) }
    })
  } catch { /* recording a diagnostic must never hide the original batch failure */ }
}

function sourceExists(tx, phase, cursor) {
  if (phase === 'gam') return !!tx.prepare('SELECT 1 AS present FROM gam_nodes WHERE node_id > ? ORDER BY node_id LIMIT 1').get(String(cursor))
  if (phase === 'experience') return !!tx.prepare('SELECT 1 AS present FROM experience_index WHERE id > ? ORDER BY id LIMIT 1').get(String(cursor))
  return !!tx.prepare('SELECT 1 AS present FROM skill_index WHERE skill_dir > ? ORDER BY skill_dir LIMIT 1').get(String(cursor))
}

function feedBatch(tx, tokens, limit, now) {
  const states = tokens.map((key) => tx.prepare('SELECT * FROM search_index_state WHERE name=?').get(SEARCH_TOKENIZERS[key].name))
  const startSeq = Math.min(...states.map((row) => Number(row.indexed_seq)))
  const rows = tx.prepare('SELECT seq, entity_kind, entity_id, op FROM change_feed WHERE seq > ? ORDER BY seq ASC LIMIT ?').all(startSeq, limit)
  const seen = new Set()
  for (const row of rows) {
    if (row.entity_kind !== 'gam_node') continue
    const docId = String(row.entity_id); const key = 'gam_node:' + docId; seen.add(key)
    // Project the authoritative current row for every feed event, including repeated events for
    // the same node in one batch: a delete followed by a re-put must end up present, not deleted.
    const doc = row.op === 'delete' ? null : searchDocFor(tx, 'gam_node', docId)
    upsertDoc(tx, tokens, 'gam_node', docId, doc)
  }
  let nextSeq = startSeq; let hasMore = false
  // A zero-change refresh is a no-op for counts: preserve the verified doc_count of the
  // healthy index instead of overwriting it with an uncomputed zero.
  let count = Number(states[0].doc_count)
  if (rows.length > 0) {
    nextSeq = Number(rows[rows.length - 1].seq)
    hasMore = !!tx.prepare('SELECT 1 AS present FROM change_feed WHERE seq > ? LIMIT 1').get(nextSeq)
    count = countDocs(tx, SEARCH_TOKENIZERS[tokens[0]])
  }
  for (const key of tokens) { const spec = SEARCH_TOKENIZERS[key]; tx.prepare('UPDATE search_index_state SET indexed_seq=?, doc_count=?, last_error=NULL, tokenizer_version=? WHERE name=?').run(nextSeq, count, spec.version, spec.name) }
  return { rows: rows.length, docs: seen.size, hasMore, nextSeq, docCount: count }
}

function jobsBatch(tx, tokens, limit, now) {
  const rows = tx.prepare("SELECT id, payload_json, attempts FROM jobs WHERE kind=? AND status IN ('queued','leased') AND available_at <= ? ORDER BY priority ASC, created_at ASC, id ASC LIMIT ?").all(JOB_KIND, now, limit)
  for (const job of rows) {
    let payload; try { payload = JSON.parse(job.payload_json) } catch { throw persistenceError(ERROR_CODES.CORRUPT, 'search.index job has invalid payload_json: ' + job.id) }
    const docKind = normalizeSearchDocKind(payload.docKind); const docId = String(payload.docId)
    const doc = searchDocFor(tx, docKind, docId)
    upsertDoc(tx, tokens, docKind, docId, doc)
    tx.prepare("UPDATE jobs SET status='succeeded', attempts=attempts+1, started_at=COALESCE(started_at, ?), finished_at=?, updated_at=?, lease_owner=NULL, lease_until=NULL, last_error=NULL, progress_json=? WHERE id=?").run(now, now, now, JSON.stringify({ processed: 1, docKind, docId, found: !!doc }), job.id)
  }
  const count = rows.length > 0 ? countDocs(tx, SEARCH_TOKENIZERS[tokens[0]]) : null
  if (rows.length > 0) for (const key of tokens) { const spec = SEARCH_TOKENIZERS[key]; tx.prepare('UPDATE search_index_state SET doc_count=?, last_error=NULL WHERE name=?').run(count, spec.name) }
  const hasMore = !!tx.prepare("SELECT 1 AS present FROM jobs WHERE kind=? AND status IN ('queued','leased') AND available_at <= ? LIMIT 1").get(JOB_KIND, now)
  return { jobs: rows.length, docs: rows.length, hasMore, docCount: count }
}

/**
 * One bounded incremental batch. ctx is the actor worker context ({db,...}) or any object with a synchronous
 * write DatabaseSync on ctx.db; exported for maintenance ops and direct unit use. Never call on a read connection.
 */
export function runSearchIndexChunk(ctx, tokenizer = 'both', batchLimit = DEFAULT_SEARCH_BATCH_LIMIT) {
  if (!ctx || !ctx.db || typeof ctx.db.prepare !== 'function') throw badRequest('runSearchIndexChunk requires actor context with db')
  const db = ctx.db; if (db.isTransaction) throw badRequest('runSearchIndexChunk must not run inside an open transaction')
  const tokens = resolveTokenizers(tokenizer); const arg = tokenizerArg(tokens); const limit = normalizeBatchLimit(batchLimit)
  const now = nowIso(ctx.now)
  try {
    return withImmediateTransaction(db, () => {
      for (const key of tokens) ensureState(db, SEARCH_TOKENIZERS[key], now)
      const states = tokens.map((key) => db.prepare('SELECT * FROM search_index_state WHERE name=?').get(SEARCH_TOKENIZERS[key].name))
      if (states.some((row) => !row || row.built_at === null || row.built_at === undefined || row.tokenizer_version !== SEARCH_TOKENIZERS[tokens[states.indexOf(row)]].version)) {
        return { ok: true, tokenizer: arg, tokenizers: tokens, skipped: true, reason: 'index-not-ready', processed: { feedRows: 0, jobs: 0, docs: 0 }, hasMore: false }
      }
      const feed = feedBatch(db, tokens, limit, now)
      const jobs = jobsBatch(db, tokens, limit, now)
      const view = stateView(db, tokens[0], latestFeedSeq(db), pendingJobs(db))
      return { ok: true, tokenizer: arg, tokenizers: tokens, skipped: false, processed: { feedRows: feed.rows, jobs: jobs.jobs, docs: feed.docs + jobs.docs }, hasMore: feed.hasMore || jobs.hasMore, indexedSeq: view.indexedSeq, docCount: view.docCount, indexed: view.indexedSeq, stale: view.stale }
    })
  } catch (error) { if (!error || error.code !== ERROR_CODES.BAD_REQUEST) noteError(db, tokens, error); throw error }
}

/** Async convenience wrapper around the actor op; yields at every batch boundary. */
export async function refreshSearchIndex(actorOrOptions, options = {}) {
  let handle, opts
  if (actorOrOptions && typeof actorOrOptions.request === 'function') { handle = actorOrOptions; opts = options || {} } else { opts = actorOrOptions || {}; handle = opts.actor }
  if (!handle || typeof handle.request !== 'function') throw badRequest('refreshSearchIndex requires a write actor handle')
  const arg = tokenizerArg(resolveTokenizers(opts.tokenizer)); const limit = normalizeBatchLimit(opts.batchLimit)
  const maxBatches = opts.maxBatches === undefined || opts.maxBatches === null ? 1000 : opts.maxBatches
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1) throw badRequest('maxBatches must be a positive integer')
  let batches = 0; let feedRows = 0, jobs = 0, docs = 0; let last = null; let hasMore = false; let skipped = false
  for (let i = 0; i < maxBatches; i++) {
    last = await handle.request({ op: 'search.refresh', payload: { tokenizer: arg, batchLimit: limit }, priority: 'maintenance' })
    batches++
    if (last.skipped) { skipped = true; hasMore = false; break }
    feedRows += last.processed.feedRows; jobs += last.processed.jobs; docs += last.processed.docs; hasMore = !!last.hasMore
    if (!hasMore) break
    if (last.processed.feedRows === 0 && last.processed.jobs === 0) break
  }
  return { ok: true, tokenizer: arg, batches, processed: { feedRows, jobs, docs }, hasMore, skipped, ...(last ? { last } : {}), ...(skipped ? { reason: last.reason } : {}) }
}

function protocolError(code, message, details) { return persistenceError(code, message, details ? { details } : undefined) }
function isProtocolError(error) { return !!error && (error.code === ERROR_CODES.BAD_REQUEST || error.code === SEARCH_REBUILD_BUSY || error.code === SEARCH_REBUILD_INCOMPLETE) }

/** The single durable rebuild owner: the latest lifecycle row is a begin without a later finish/abort. */
function readActiveRebuild(db) {
  const row = db.prepare("SELECT rowid AS rid, action, target_id, detail_json, ts FROM audit_log WHERE target_kind='search_index' AND action IN ('search.rebuild.begin','search.rebuild.finish','search.rebuild.abort') ORDER BY rowid DESC LIMIT 1").get()
  if (!row || row.action !== 'search.rebuild.begin') return null
  let detail = null
  try { detail = JSON.parse(row.detail_json) } catch { detail = null }
  if (!detail || typeof detail.generation !== 'string' || !Array.isArray(detail.tokenizers)) {
    return { rid: Number(row.rid), arg: String(row.target_id), generation: null, tokenizers: [], baseSeq: 0, ts: row.ts, corruptOwner: true }
  }
  return { rid: Number(row.rid), arg: String(row.target_id), generation: detail.generation, tokenizers: detail.tokenizers, baseSeq: Number(detail.baseSeq) || 0, ts: row.ts }
}

function rebuildBusy(active, requestedArg) {
  return protocolError(SEARCH_REBUILD_BUSY, 'search index rebuild already active (' + active.arg + ', generation ' + String(active.generation) + '); refusing to start ' + requestedArg + ' without disturbing it',
    { reason: 'rebuild-in-progress', activeGeneration: active.generation, activeTokenizer: active.arg, activeTokenizers: active.tokenizers, requestedTokenizer: requestedArg })
}

function assertRebuildGeneration(db, tokens, arg, generation) {
  const active = readActiveRebuild(db)
  if (!active) throw badRequest('no active rebuild for ' + arg + ' (call searchRebuildBegin first)')
  const activeTokens = Array.isArray(active.tokenizers) ? active.tokenizers : []
  // Tokenizer sets are part of ownership: a trigram caller cannot drive a both-tokenizer rebuild.
  if (active.arg !== arg || activeTokens.length !== tokens.length || !tokens.every((key) => activeTokens.includes(key))) throw badRequest('no active rebuild for ' + arg + ' (call searchRebuildBegin first)')
  if (typeof generation !== 'string' || generation === '') throw badRequest('rebuild generation is required for ' + arg)
  if (active.generation !== generation) throw badRequest('stale rebuild generation for ' + arg + ': the active rebuild belongs to a different generation')
  return active
}

/** Ordered phase/cursor journal: every committed batch appends one progress row in its own transaction. */
function validateRebuildProgress(db, active) {
  const rows = db.prepare("SELECT rowid AS rid, ts, detail_json FROM audit_log WHERE target_kind='search_index' AND target_id=? AND action='search.rebuild.progress' AND rowid > ? ORDER BY rowid ASC").all(active.arg, active.rid)
  let phaseIndex = 0, expectedCursor = null
  for (const row of rows) {
    let d = null; try { d = JSON.parse(row.detail_json) } catch { d = null }
    const bad = (why) => { throw protocolError(SEARCH_REBUILD_INCOMPLETE, 'rebuild progress is incomplete or out of order: ' + why, { reason: 'progress-invalid', why, generation: active.generation, tokenizer: active.arg, expectedPhase: REBUILD_PHASES[phaseIndex] || null, expectedCursor, failedProgressRow: Number(row.rid) }) }
    if (!d || typeof d !== 'object') bad('malformed progress row')
    if (d.generation !== active.generation) bad('progress belongs to another generation')
    if (phaseIndex >= REBUILD_PHASES.length) bad('progress recorded after all phases completed')
    const phase = REBUILD_PHASES[phaseIndex]
    if (d.phase !== phase) bad('expected phase ' + phase + ' but found ' + String(d.phase))
    if (d.cursor !== expectedCursor) bad('expected cursor ' + String(expectedCursor) + ' but found ' + String(d.cursor))
    if (!Number.isSafeInteger(d.processed) || d.processed < 0 || typeof d.done !== 'boolean') bad('invalid batch counters')
    if (d.done) {
      if (d.processed > 0 && (typeof d.nextCursor !== 'string' || d.nextCursor === '')) bad('completed non-empty batch has no final cursor')
      phaseIndex++; expectedCursor = null
    } else {
      if (typeof d.nextCursor !== 'string' || d.nextCursor === '') bad('unfinished batch has no continuation cursor')
      if (d.processed === 0) bad('unfinished batch with zero rows cannot advance')
      expectedCursor = d.nextCursor
    }
  }
  return { rows: rows.length, completedPhases: phaseIndex, complete: phaseIndex === REBUILD_PHASES.length, expectedPhase: REBUILD_PHASES[phaseIndex] || null, expectedCursor }
}

export function searchRebuildBegin(ctx, payload = {}) {
  if (!ctx || !ctx.db) throw badRequest('searchRebuildBegin requires actor context')
  const db = ctx.db; if (db.isTransaction) throw badRequest('searchRebuildBegin must not run inside an open transaction')
  const tokens = resolveTokenizers(payload.tokenizer); const arg = tokenizerArg(tokens); const now = nowIso(ctx.now); const generation = 'sr_' + crypto.randomUUID()
  return withImmediateTransaction(db, () => {
    // Ownership check must happen before ANY state/FTS mutation. A concurrent or stale caller gets a typed
    // BUSY and leaves the active rebuild (and the previously published shape) untouched.
    const active = readActiveRebuild(db)
    if (active) throw rebuildBusy(active, arg)
    for (const key of tokens) ensureState(db, SEARCH_TOKENIZERS[key], now)
    const baseSeq = latestFeedSeq(db)
    for (const key of tokens) { const spec = SEARCH_TOKENIZERS[key]; db.prepare('DELETE FROM ' + spec.table).run(); db.prepare('UPDATE search_index_state SET indexed_seq=?, doc_count=0, tokenizer_version=?, built_at=NULL, last_error=NULL WHERE name=?').run(baseSeq, spec.version, spec.name) }
    auditSearch(db, ctx, now, 'search.rebuild.begin', arg, { generation, tokenizers: tokens, baseSeq })
    return { ok: true, generation, tokenizer: arg, tokenizers: tokens, baseSeq, startedAt: now, phase: REBUILD_PHASES[0] }
  })
}

export function searchRebuildBatch(ctx, payload = {}) {
  if (!ctx || !ctx.db) throw badRequest('searchRebuildBatch requires actor context')
  const db = ctx.db; if (db.isTransaction) throw badRequest('searchRebuildBatch must not run inside an open transaction')
  const tokens = resolveTokenizers(payload.tokenizer); const arg = tokenizerArg(tokens)
  const phase = String(payload.phase || 'gam')
  if (!REBUILD_PHASES.includes(phase)) throw badRequest('unsupported rebuild phase: ' + phase)
  const limit = normalizeBatchLimit(payload.batchLimit !== undefined ? payload.batchLimit : payload.limit)
  const rawCursor = payload.cursor === undefined || payload.cursor === null ? '' : String(payload.cursor)
  const cursor = rawCursor === '' ? null : rawCursor
  const now = nowIso(ctx.now)
  try {
    return withImmediateTransaction(db, () => {
      const active = assertRebuildGeneration(db, tokens, arg, payload.generation)
      const progress = validateRebuildProgress(db, active)
      if (progress.complete) throw protocolError(SEARCH_REBUILD_INCOMPLETE, 'rebuild is already fully scanned; call searchRebuildFinish', { reason: 'already-scanned', generation: active.generation })
      if (progress.expectedPhase !== phase) throw protocolError(SEARCH_REBUILD_INCOMPLETE, 'out-of-order rebuild phase: expected ' + progress.expectedPhase + ' but got ' + phase, { reason: 'phase-out-of-order', expectedPhase: progress.expectedPhase, gotPhase: phase, generation: active.generation })
      if (progress.expectedCursor !== cursor) throw protocolError(SEARCH_REBUILD_INCOMPLETE, 'rebuild cursor does not continue the active scan: expected ' + String(progress.expectedCursor) + ' but got ' + String(cursor), { reason: 'cursor-mismatch', phase, expectedCursor: progress.expectedCursor, gotCursor: cursor, generation: active.generation })
      for (const key of tokens) { const row = db.prepare('SELECT built_at FROM search_index_state WHERE name=?').get(SEARCH_TOKENIZERS[key].name); if (!row || row.built_at !== null) throw badRequest('no active rebuild for ' + key + ' (call searchRebuildBegin first)') }
      let rows
      const sqlCursor = cursor === null ? '' : cursor
      if (phase === 'gam') rows = db.prepare('SELECT node_id AS id FROM gam_nodes WHERE node_id > ? ORDER BY node_id LIMIT ?').all(sqlCursor, limit)
      else if (phase === 'experience') rows = db.prepare('SELECT id FROM experience_index WHERE id > ? ORDER BY id LIMIT ?').all(sqlCursor, limit)
      else rows = db.prepare('SELECT skill_dir AS id FROM skill_index WHERE skill_dir > ? ORDER BY skill_dir LIMIT ?').all(sqlCursor, limit)
      const docKind = phase === 'gam' ? 'gam_node' : phase
      for (const row of rows) { const docId = String(row.id); upsertDoc(db, tokens, docKind, docId, searchDocFor(db, docKind, docId)) }
      const lastId = rows.length ? String(rows[rows.length - 1].id) : sqlCursor
      const hasMore = rows.length > 0 && sourceExists(db, phase, lastId)
      const count = countDocs(db, SEARCH_TOKENIZERS[tokens[0]])
      if (rows.length > 0) for (const key of tokens) { const spec = SEARCH_TOKENIZERS[key]; db.prepare('UPDATE search_index_state SET doc_count=?, last_error=NULL WHERE name=?').run(count, spec.name) }
      const nextCursor = rows.length > 0 ? lastId : (sqlCursor === '' ? null : sqlCursor)
      const done = !hasMore
      // Written in the same transaction as the FTS rows: a rolled-back batch leaves no progress.
      auditSearch(db, ctx, now, 'search.rebuild.progress', arg, { generation: active.generation, tokenizers: tokens, phase, cursor, nextCursor, processed: rows.length, done })
      return { ok: true, generation: active.generation, tokenizer: arg, tokenizers: tokens, phase, processed: rows.length, nextCursor, hasMore, done, indexedSeq: null, docCount: count }
    })
  } catch (error) { if (!isProtocolError(error)) noteError(db, tokens, error); throw error }
}

/**
 * Finish-time completeness proof. Bytes scanned may have raced live writes; repair only those
 * differences (missing/deleted/updated rows) inside the finish transaction, then verify that each
 * target FTS table contains exactly the authoritative document set. Only then may built_at publish it.
 */
function reconcileRebuildDocumentSet(db, tokens) {
  const report = {}
  for (const docKind of SEARCH_DOC_KINDS) {
    const rows = docKind === 'gam_node' ? db.prepare('SELECT node_id AS id FROM gam_nodes').all() : docKind === 'experience' ? db.prepare('SELECT id FROM experience_index').all() : db.prepare('SELECT skill_dir AS id FROM skill_index').all()
    const sourceIds = rows.map((r) => String(r.id))
    const sourceSet = new Set(sourceIds)
    // Drop rows whose authoritative document disappeared while the scan was in flight.
    for (const key of tokens) {
      const spec = SEARCH_TOKENIZERS[key]
      for (const row of db.prepare('SELECT doc_id FROM ' + spec.table + ' WHERE doc_kind=?').all(docKind)) {
        if (!sourceSet.has(String(row.doc_id))) db.prepare('DELETE FROM ' + spec.table + ' WHERE doc_kind=? AND doc_id=?').run(docKind, String(row.doc_id))
      }
    }
    // Add missing rows and refresh stale content so a published index is never half a document set.
    for (const id of sourceIds) {
      const doc = searchDocFor(db, docKind, id)
      if (!doc) continue
      let differs = false
      for (const key of tokens) {
        const row = db.prepare('SELECT title, body FROM ' + SEARCH_TOKENIZERS[key].table + ' WHERE doc_kind=? AND doc_id=?').get(docKind, id)
        if (!row || String(row.title) !== String(doc.title) || String(row.body) !== String(doc.body)) { differs = true; break }
      }
      if (differs) upsertDoc(db, tokens, docKind, id, doc)
    }
    // Independent post-condition per tokenizer: exact set equality, duplicates included in count check.
    for (const key of tokens) {
      const spec = SEARCH_TOKENIZERS[key]
      const indexed = db.prepare('SELECT doc_id FROM ' + spec.table + ' WHERE doc_kind=?').all(docKind).map((r) => String(r.doc_id))
      if (indexed.length !== sourceSet.size || new Set(indexed).size !== indexed.length || indexed.some((id) => !sourceSet.has(id))) {
        throw persistenceError(ERROR_CODES.CORRUPT, 'search rebuild document set mismatch for ' + docKind + ' in ' + key + ': authoritative=' + sourceSet.size + ' indexed=' + indexed.length, { details: { tokenizer: key, docKind, authoritative: sourceSet.size, indexed: indexed.length } })
      }
    }
    report[docKind] = sourceSet.size
  }
  return report
}

export function searchRebuildFinish(ctx, payload = {}) {
  if (!ctx || !ctx.db) throw badRequest('searchRebuildFinish requires actor context')
  const db = ctx.db; if (db.isTransaction) throw badRequest('searchRebuildFinish must not run inside an open transaction')
  const tokens = resolveTokenizers(payload.tokenizer); const arg = tokenizerArg(tokens); const now = nowIso(ctx.now)
  return withImmediateTransaction(db, () => {
    const active = assertRebuildGeneration(db, tokens, arg, payload.generation)
    for (const key of tokens) { const spec = SEARCH_TOKENIZERS[key]; const row = db.prepare('SELECT built_at, indexed_seq FROM search_index_state WHERE name=?').get(spec.name); if (!row || row.built_at !== null) throw badRequest('no active rebuild to finish for ' + key) }
    const progress = validateRebuildProgress(db, active)
    if (!progress.complete) {
      throw protocolError(SEARCH_REBUILD_INCOMPLETE, 'cannot finish rebuild generation ' + active.generation + ': phase ' + String(progress.expectedPhase) + ' has not completed its ordered scan (' + progress.completedPhases + '/' + REBUILD_PHASES.length + ' phases complete)',
        { reason: 'phases-incomplete', generation: active.generation, completedPhases: progress.completedPhases, expectedPhase: progress.expectedPhase, expectedCursor: progress.expectedCursor, phases: REBUILD_PHASES })
    }
    const docKinds = reconcileRebuildDocumentSet(db, tokens)
    const feedSeq = Number(db.prepare('SELECT indexed_seq FROM search_index_state WHERE name=?').get(SEARCH_TOKENIZERS[tokens[0]].name).indexed_seq)
    if (feedSeq !== active.baseSeq) throw persistenceError(ERROR_CODES.CORRUPT, 'rebuild feed watermark drifted from its begin generation', { details: { generation: active.generation, baseSeq: active.baseSeq, indexedSeq: feedSeq } })
    const counts = tokens.map((key) => countDocs(db, SEARCH_TOKENIZERS[key]))
    if (counts.some((n) => n !== counts[0])) throw persistenceError(ERROR_CODES.CORRUPT, 'rebuild tokenizers disagree on document count', { details: { counts, tokenizers: tokens } })
    const count = counts[0]
    for (const key of tokens) { const spec = SEARCH_TOKENIZERS[key]; db.prepare('UPDATE search_index_state SET doc_count=?, built_at=?, last_error=NULL, tokenizer_version=? WHERE name=?').run(count, now, spec.version, spec.name) }
    auditSearch(db, ctx, now, 'search.rebuild.finish', arg, { generation: active.generation, tokenizers: tokens, docCount: count, docKinds, indexedSeq: feedSeq })
    return { ok: true, generation: active.generation, tokenizer: arg, tokenizers: tokens, builtAt: now, indexedSeq: feedSeq, docCount: count, docKinds }
  })
}

/** Explicitly abandon the active global rebuild. Partial FTS rows stay hidden (built_at NULL). */
export function searchRebuildAbort(ctx, payload = {}) {
  if (!ctx || !ctx.db) throw badRequest('searchRebuildAbort requires actor context')
  const db = ctx.db; if (db.isTransaction) throw badRequest('searchRebuildAbort must not run inside an open transaction')
  const now = nowIso(ctx.now)
  return withImmediateTransaction(db, () => {
    const active = readActiveRebuild(db)
    if (!active) throw badRequest('no active rebuild to abort')
    if (payload.generation !== undefined && payload.generation !== active.generation) throw badRequest('stale rebuild generation for ' + active.arg + ': cannot abort another generation')
    if (payload.tokenizer !== undefined) { const requested = tokenizerArg(resolveTokenizers(payload.tokenizer)); if (requested !== active.arg) throw badRequest('no active rebuild for ' + requested + ' to abort') }
    auditSearch(db, ctx, now, 'search.rebuild.abort', active.arg, { generation: active.generation, tokenizers: active.tokenizers, reason: payload.reason === undefined ? 'aborted by caller' : String(payload.reason).slice(0, 500) })
    return { ok: true, aborted: true, generation: active.generation, tokenizer: active.arg, tokenizers: active.tokenizers, ready: false, published: false }
  })
}

/** Async driver: one actor-owned rebuild; yields at every batch boundary and aborts its own active generation on failure. */
export async function rebuildSearchIndex(actorOrOptions, options = {}) {
  let handle, opts
  if (actorOrOptions && typeof actorOrOptions.request === 'function') { handle = actorOrOptions; opts = options || {} } else { opts = actorOrOptions || {}; handle = opts.actor }
  if (!handle || typeof handle.request !== 'function') throw badRequest('rebuildSearchIndex requires a write actor handle')
  const arg = tokenizerArg(resolveTokenizers(opts.tokenizer)); const limit = normalizeBatchLimit(opts.batchLimit)
  const begin = await handle.request({ op: 'search.rebuildBegin', payload: { tokenizer: arg }, priority: 'maintenance' })
  let processed = 0, batches = 0
  try {
    for (const phase of REBUILD_PHASES) {
      let cursor = null
      for (;;) {
        const res = await handle.request({ op: 'search.rebuildBatch', payload: { tokenizer: arg, generation: begin.generation, phase, cursor, batchLimit: limit }, priority: 'maintenance' })
        batches++; processed += res.processed
        if (res.done) break
        cursor = res.nextCursor
      }
    }
    const finish = await handle.request({ op: 'search.rebuildFinish', payload: { tokenizer: arg, generation: begin.generation }, priority: 'maintenance' })
    return { ...finish, tokenizers: begin.tokenizers, baseSeq: begin.baseSeq, processed, batches }
  } catch (error) {
    // Release only our own generation; a concurrent caller's begin failed BUSY and never reaches here.
    try { await handle.request({ op: 'search.rebuildAbort', payload: { tokenizer: arg, generation: begin.generation, reason: error && error.message ? String(error.message).slice(0, 300) : 'rebuild failed' }, priority: 'maintenance' }) } catch { /* original error is authoritative */ }
    throw error
  }
}

/**
 * Enqueue (or re-arm) a durable dirty-doc job. MUST be called inside the caller's write transaction so the
 * source row change and the dirty marker commit atomically. Idempotent per (docKind, docId).
 */
export function enqueueSearchIndex(tx, docKind, docId, opts = {}) {
  if (!tx || typeof tx.prepare !== 'function') throw badRequest('enqueueSearchIndex requires a transaction handle')
  if (!tx.isTransaction) throw badRequest('enqueueSearchIndex must be called inside the caller write transaction')
  const kind = normalizeSearchDocKind(docKind); const id = String(docId === undefined || docId === null ? '' : docId).trim()
  if (!id) throw badRequest('enqueueSearchIndex requires a non-empty docId')
  const now = nowIso(opts.now); const key = JOB_KIND + ':' + kind + ':' + id
  const existing = tx.prepare('SELECT id, status FROM jobs WHERE idempotency_key=?').get(key)
  if (existing) {
    if (existing.status === 'queued' || existing.status === 'leased') return { enqueued: false, jobId: existing.id, status: existing.status, docKind: kind, docId: id }
    tx.prepare("UPDATE jobs SET status='queued', payload_json=?, progress_json='{}', attempts=0, available_at=?, lease_owner=NULL, lease_until=NULL, last_error=NULL, started_at=NULL, finished_at=NULL, updated_at=? WHERE id=?").run(JSON.stringify({ docKind: kind, docId: id }), now, now, existing.id)
    return { enqueued: true, requeued: true, jobId: existing.id, status: 'queued', docKind: kind, docId: id }
  }
  const jobId = 'job_' + crypto.randomUUID()
  tx.prepare("INSERT INTO jobs(id, kind, priority, status, idempotency_key, payload_json, progress_json, attempts, max_attempts, available_at, created_at, updated_at) VALUES (?, ?, 50, 'queued', ?, ?, '{}', 0, 5, ?, ?, ?)").run(jobId, JOB_KIND, key, JSON.stringify({ docKind: kind, docId: id }), now, now, now)
  return { enqueued: true, jobId, status: 'queued', docKind: kind, docId: id }
}

function withConnection(readDb, fn) {
  if (readDb && typeof readDb.prepare === 'function') return fn(readDb)
  if (readDb && typeof readDb.withSnapshot === 'function') return readDb.withSnapshot(fn)
  if (readDb && readDb._connection && typeof readDb._connection.prepare === 'function') return fn(readDb._connection)
  if (typeof readDb === 'string') { const db = openReadOnly(primaryDbPath(readDb), { fileMustExist: true }); try { return fn(db) } finally { db.close() } }
  throw badRequest('a read-only database connection, openReadIndex handle or dataDir is required')
}

/** Read-only index watermark/status snapshot (no writes, no implicit build). */
export function searchIndexStatus(readDb) {
  return withConnection(readDb, (db) => {
    const latestSeq = latestFeedSeq(db); const pending = pendingJobs(db)
    const tokens = {}; const list = []
    for (const key of ['trigram', 'unicode']) { const view = stateView(db, key, latestSeq, pending); tokens[key] = view; list.push(view) }
    return { ok: true, latestSeq, pendingJobs: pending, stale: list.some((v) => v.stale), tokenizers: tokens, states: list }
  })
}

function escapeMatchQuery(query) { return '"' + query.replace(/"/g, '""') + '"' }

/**
 * Read-only derived search. tokenizer is explicit: 'trigram' (substring >= 3 chars, CJK-friendly) or
 * 'unicode' (unicode61 token words, does NOT segment continuous Chinese). Returns watermark/stale flag with hits.
 * When the index is not ready (never built / rebuilding) no partial hits are returned.
 */
export function searchDerived(readDb, { tokenizer, query, limit = 20, docKind, minSeq } = {}) {
  const key = resolveTokenizers(tokenizer, { allowDefaultBoth: false })[0]; const spec = SEARCH_TOKENIZERS[key]
  if (typeof query !== 'string' || query.trim() === '') throw badRequest('searchDerived requires a non-empty query string')
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw badRequest('searchDerived limit must be an integer between 1 and 200')
  const kind = docKind === undefined || docKind === null ? null : normalizeSearchDocKind(docKind)
  const match = escapeMatchQuery(query.trim())
  return withConnection(readDb, (db) => {
    const latestSeq = latestFeedSeq(db); const pending = pendingJobs(db); const view = stateView(db, key, latestSeq, pending)
    const stale = view.stale || (minSeq !== undefined && view.indexedSeq < Number(minSeq))
    const base = { ok: true, tokenizer: key, table: spec.table, tokenizerVersion: view.tokenizerVersion, indexedSeq: view.indexedSeq, latestSeq, pendingJobs: pending, docCount: view.docCount, builtAt: view.builtAt, ready: view.ready, stale, query: query.trim() }
    if (!view.ready) return { ...base, hits: [], items: [] }
    const sql = 'SELECT doc_kind, doc_id, title, snippet(' + spec.table + ', 3, \'[\', \']\', \'…\', 16) AS snippet, bm25(' + spec.table + ') AS rank FROM ' + spec.table + ' WHERE ' + spec.table + ' MATCH ?' + (kind ? ' AND doc_kind = ?' : '') + ' ORDER BY rank ASC, doc_kind ASC, doc_id ASC LIMIT ?'
    const params = kind ? [match, kind, limit] : [match, limit]
    const rows = db.prepare(sql).all(...params)
    const hits = rows.map((row) => ({ docKind: row.doc_kind, docId: row.doc_id, title: row.title, snippet: row.snippet, rank: Number(row.rank) }))
    return { ...base, hits, items: hits }
  })
}

export const MAINTENANCE_OPS = Object.freeze({
  'search.refresh': { transaction: 'none', run: async (ctx) => runSearchIndexChunk(ctx, ctx.payload.tokenizer, ctx.payload.batchLimit) },
  'search.rebuildBegin': { transaction: 'none', run: async (ctx) => searchRebuildBegin(ctx, ctx.payload) },
  'search.rebuildBatch': { transaction: 'none', run: async (ctx) => searchRebuildBatch(ctx, ctx.payload) },
  'search.rebuildFinish': { transaction: 'none', run: async (ctx) => searchRebuildFinish(ctx, ctx.payload) },
  'search.rebuildAbort': { transaction: 'none', run: async (ctx) => searchRebuildAbort(ctx, ctx.payload) },
  'search.status': { transaction: 'none', run: async (ctx) => searchIndexStatus(ctx.db) },
  'search.enqueue': { transaction: 'none', run: async (ctx) => withImmediateTransaction(ctx.db, () => enqueueSearchIndex(ctx.db, ctx.payload.docKind, ctx.payload.docId, { now: nowIso(ctx.now) })) },
})

export default {
  SEARCH_TOKENIZERS, SEARCH_DOC_KINDS, REBUILD_PHASES, DEFAULT_SEARCH_BATCH_LIMIT,
  searchDocFor, normalizeSearchDocKind, runSearchIndexChunk, refreshSearchIndex, enqueueSearchIndex,
  SEARCH_REBUILD_BUSY, SEARCH_REBUILD_INCOMPLETE,
  searchRebuildBegin, searchRebuildBatch, searchRebuildFinish, searchRebuildAbort, rebuildSearchIndex,
  searchIndexStatus, searchDerived, MAINTENANCE_OPS,
}
