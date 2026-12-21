/**
 * GAM persistence repository: SQLite projections + raw logs with byte-for-byte
 * compatibility with kernel/graph/graph-store.js (v1). Writes run only inside a
 * caller-owned BEGIN IMMEDIATE transaction; reads work on any query_only handle.
 */
import crypto from 'node:crypto'
import { canonicalJson, sha256Hex } from '../event/event-log.js'
import { persistenceError, ERROR_CODES } from './errors.js'

export const GRAPH_REPOSITORY_VERSION = 1
export const NODE_GRANULARITIES = Object.freeze(['theme', 'atomic'])
export const POINTER_KINDS = Object.freeze(['event', 'page', 'node', 'theme'])
export const POINTER_ROLES = Object.freeze(['source', 'mention', 'causal', 'theme', 'cross', 'supports', 'contradicts'])
const ZERO_HASH = '0'.repeat(64)
const ACTOR_KINDS = Object.freeze(['user', 'model', 'system', 'migration', 'maintenance'])

function graphError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}
function badRequest(message, details) { return persistenceError(ERROR_CODES.BAD_REQUEST, message, details ? { details } : null) }
function requireTransaction(db, name) {
  if (!db || db.isTransaction !== true) throw badRequest(name + ' requires an active BEGIN IMMEDIATE transaction')
}

function trimText(value, max) {
  if (value === undefined || value === null) return ''
  const text = String(value).trim()
  return text.length > max ? text.slice(0, max) : text
}
export function normalizeNodeInput(input) {
  if (!input || typeof input !== 'object') throw graphError('NODE_INPUT_INVALID', 'node input must be an object')
  const granularity = String(input.granularity || '')
  if (!NODE_GRANULARITIES.includes(granularity)) throw graphError('NODE_GRANULARITY_INVALID', 'granularity must be theme or atomic')
  const title = trimText(input.title, 400)
  const statement = trimText(input.statement, 4000)
  if (granularity === 'theme' && title === '') throw graphError('NODE_TITLE_REQUIRED', 'theme node needs a title')
  if (granularity === 'atomic' && statement === '') throw graphError('NODE_STATEMENT_REQUIRED', 'atomic node needs a statement')
  return {
    granularity,
    kind: String(input.kind || (granularity === 'theme' ? 'theme' : 'fact')).slice(0, 60),
    title: title === '' ? null : title,
    statement: statement === '' ? null : statement,
    cSum: input.cSum === undefined || input.cSum === null ? null : String(input.cSum),
    attributes: input.attributes && typeof input.attributes === 'object' && !Array.isArray(input.attributes) ? input.attributes : {},
    pinned: input.pinned === true,
    validFrom: input.validFrom ? String(input.validFrom) : null,
    validTo: input.validTo ? String(input.validTo) : null,
  }
}
export function nodeContentOf(value) {
  return {
    granularity: value.granularity,
    kind: value.kind,
    title: value.title === undefined ? null : value.title,
    statement: value.statement === undefined ? null : value.statement,
    cSum: value.cSum === undefined ? null : value.cSum,
    attributes: value.attributes && typeof value.attributes === 'object' ? value.attributes : {},
    pinned: value.pinned === true,
    validFrom: value.validFrom === undefined ? null : value.validFrom,
    validTo: value.validTo === undefined ? null : value.validTo,
  }
}
export function normalizePointerInput(input) {
  if (!input || typeof input !== 'object') throw graphError('POINTER_INPUT_INVALID', 'pointer input must be an object')
  const from = String(input.from || '')
  const to = input.to && typeof input.to === 'object' ? input.to : null
  if (from === '') throw graphError('POINTER_FROM_REQUIRED', 'pointer from is required')
  if (!to || String(to.id || '') === '') throw graphError('POINTER_TO_REQUIRED', 'pointer to.id is required')
  const kind = String(to.kind || '')
  if (!POINTER_KINDS.includes(kind)) throw graphError('POINTER_KIND_INVALID', 'pointer kind must be one of ' + POINTER_KINDS.join('/'))
  const role = String(input.role || 'mention')
  if (!POINTER_ROLES.includes(role)) throw graphError('POINTER_ROLE_INVALID', 'pointer role must be one of ' + POINTER_ROLES.join('/'))
  const confidence = input.confidence === undefined || input.confidence === null
    ? null
    : Math.max(0, Math.min(1, Number(input.confidence)))
  return {
    from,
    to: { kind, id: String(to.id) },
    role,
    confidence: Number.isFinite(confidence) ? confidence : null,
    evidence: Array.isArray(input.evidence) ? [...new Set(input.evidence.map((item) => String(item)).filter((item) => item !== ''))] : [],
  }
}

function isoFrom(nowFn) {
  const value = typeof nowFn === 'function' ? nowFn() : nowFn === undefined ? Date.now() : nowFn
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw badRequest('invalid clock value')
  return date.toISOString()
}
function actorKindOf(actor) { return ACTOR_KINDS.includes(actor) ? actor : 'system' }
function actorIdOf(actor, kind) { return kind === actor || kind === 'system' ? (kind === 'system' && actor === 'system' ? null : actor) : actor }

function rowToMaterialized(row) {
  if (!row) return null
  const cSum = row.c_sum_json === null || row.c_sum_json === undefined ? null : JSON.parse(row.c_sum_json)
  const attributes = JSON.parse(row.attributes_json)
  return {
    granularity: row.granularity,
    kind: row.kind,
    title: row.title === undefined ? null : row.title,
    statement: row.statement === undefined ? null : row.statement,
    cSum,
    attributes,
    pinned: row.pinned === 1,
    validFrom: row.valid_from === undefined ? null : row.valid_from,
    validTo: row.valid_to === undefined ? null : row.valid_to,
    nodeId: row.node_id,
    version: row.version,
    idempotencyKey: row.idempotency_key === undefined ? null : row.idempotency_key,
    sourceEventIds: JSON.parse(row.source_event_ids_json || '[]'),
    updatedAt: row.ts,
    historyDepth: row.version,
  }
}

function rawEdgeFromRow(row) {
  if (!row) return null
  return JSON.parse(row.record_json)
}

const EDGE_SELECT = "SELECT e.log_seq, l.record_json FROM gam_edges e JOIN gam_log l ON l.stream='pointers' AND l.seq=e.log_seq"
// Ordered edge reads must start at the edge index that already ends in
// log_seq and only then probe gam_log by its (stream, seq) primary key.
// CROSS JOIN pins that join order; without it SQLite walks the whole pointer
// log to satisfy ORDER BY and becomes O(all edges) at scale.
const EDGE_ORDERED_JOIN = " CROSS JOIN gam_log l ON l.stream='pointers' AND l.seq=e.log_seq"
const EDGE_ORDERED = 'SELECT e.log_seq, l.record_json FROM gam_edges e' + EDGE_ORDERED_JOIN
function orderedEdgesBy(indexName) {
  return 'SELECT e.log_seq, l.record_json FROM gam_edges e INDEXED BY ' + indexName + EDGE_ORDERED_JOIN
}

function readNodeRow(db, nodeId) { return db.prepare('SELECT * FROM gam_nodes WHERE node_id=?').get(nodeId) || null }
function readTail(db, stream) {
  const row = db.prepare('SELECT seq, record_hash FROM gam_log WHERE stream=? ORDER BY seq DESC LIMIT 1').get(stream)
  return row ? { seq: Number(row.seq), hash: String(row.record_hash) } : { seq: 0, hash: ZERO_HASH }
}

function appendFeedAndAudit(db, info) {
  const clock = db.prepare(
    "INSERT INTO store_clock(name, value, updated_at) VALUES ('change_feed_seq', 1, ?) " +
    "ON CONFLICT(name) DO UPDATE SET value = value + 1, updated_at = excluded.updated_at RETURNING value"
  ).get(info.ts)
  const seq = Number(clock.value)
  const previous = db.prepare('SELECT entry_hash FROM change_feed ORDER BY seq DESC LIMIT 1').get()
  const prevHash = previous ? String(previous.entry_hash) : ZERO_HASH
  const actorKind = info.actorKind || actorKindOf(info.actor)
  const actorId = info.actorId !== undefined ? info.actorId : actorIdOf(info.actor, actorKind)
  const row = {
    seq,
    tx_id: info.txId,
    entity_kind: info.entityKind,
    entity_id: info.entityId,
    revision: info.revision === undefined ? null : info.revision,
    op: info.op,
    actor_kind: actorKind,
    actor_id: actorId,
    occurred_at: info.ts,
    payload_hash: info.payloadHash,
    prev_hash: prevHash,
  }
  row.entry_hash = sha256Hex(canonicalJson(row))
  db.prepare(
    'INSERT INTO change_feed(seq, tx_id, entity_kind, entity_id, revision, op, actor_kind, actor_id, occurred_at, payload_hash, prev_hash, entry_hash) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(row.seq, row.tx_id, row.entity_kind, row.entity_id, row.revision, row.op, row.actor_kind, row.actor_id, row.occurred_at, row.payload_hash, row.prev_hash, row.entry_hash)
  const detail = {
    entity_id: info.entityId,
    revision: row.revision,
    op: info.op,
    ...(info.detail && typeof info.detail === 'object' ? info.detail : {}),
  }
  db.prepare(
    'INSERT INTO audit_log(id, ts, change_seq, actor_kind, actor_id, action, target_kind, target_id, reason, request_id, tx_id, before_hash, after_hash, detail_json) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'aud_' + crypto.randomUUID(), info.ts, seq, actorKind, actorId, info.auditAction || info.op,
    info.targetKind || info.entityKind, info.entityId, null, info.requestId === undefined ? null : info.requestId,
    info.txId, info.beforeHash === undefined ? null : info.beforeHash, info.afterHash === undefined ? null : info.afterHash,
    canonicalJson(detail)
  )
  return seq
}

function syncTopicProjection(db, { node, nodeId, nodeHash, themeKey, ts }) {
  if (node.granularity !== 'theme') {
    db.prepare('DELETE FROM topics WHERE node_id=?').run(nodeId)
    return
  }
  const conflicting = db.prepare('SELECT node_id FROM topics WHERE topic_key=?').get(themeKey)
  if (conflicting && conflicting.node_id !== nodeId) {
    throw badRequest('theme_key conflict: ' + themeKey + ' already belongs to node ' + conflicting.node_id, { themeKey, nodeId, existingNodeId: conflicting.node_id })
  }
  const summary = node.cSum !== null ? node.cSum : node.statement !== null ? node.statement : null
  const sourceHash = sha256Hex(canonicalJson({ title: node.title, nodeKind: node.kind, summary }))
  db.prepare('DELETE FROM topics WHERE node_id=?').run(nodeId)
  db.prepare('INSERT INTO topics(topic_key, node_id, title, node_kind, summary, status, updated_at, source_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(themeKey, nodeId, node.title, node.kind, summary, 'active', ts, sourceHash)
}

function syncPinProtection(db, { nodeId, actor, pinned, ts }) {
  const active = db.prepare("SELECT * FROM protections WHERE target_kind='gam_node' AND target_id=? AND active=1").get(nodeId)
  if (pinned) {
    if (active) return
    const max = db.prepare("SELECT COALESCE(MAX(revision), 0) AS max_revision FROM protections WHERE target_kind='gam_node' AND target_id=?").get(nodeId)
    const revision = Number(max.max_revision) + 1
    db.prepare(
      'INSERT INTO protections(target_kind, target_id, revision, active, pinned_by, pin_reason, pin_source, pinned_at, created_at) ' +
      'VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)'
    ).run('gam_node', nodeId, revision, actor, 'gam_node.pinned', 'gam.putNode', ts, ts)
  } else if (active) {
    // The prior active revision is closed in place (kept as history), and a
    // release snapshot is appended. Both carry the release metadata so the
    // CHECK constraint on inactive rows holds and the partial unique active
    // index no longer blocks a later re-pin (which gets the next revision).
    db.prepare(
      "UPDATE protections SET active=0, released_at=?, released_by=?, release_reason=? WHERE target_kind='gam_node' AND target_id=? AND revision=? AND active=1"
    ).run(ts, actor, 'gam_node.unpinned', nodeId, active.revision)
    const max = db.prepare("SELECT COALESCE(MAX(revision), 0) AS max_revision FROM protections WHERE target_kind='gam_node' AND target_id=?").get(nodeId)
    const revision = Number(max.max_revision) + 1
    db.prepare(
      'INSERT INTO protections(target_kind, target_id, revision, active, pinned_by, pin_reason, pin_source, pinned_at, released_at, released_by, release_reason, request_id, created_at) ' +
      'VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('gam_node', nodeId, revision, active.pinned_by === undefined ? null : active.pinned_by, active.pin_reason === undefined ? null : active.pin_reason, active.pin_source === undefined ? null : active.pin_source, active.pinned_at === undefined ? null : active.pinned_at, ts, actor, 'gam_node.unpinned', active.request_id === undefined ? null : active.request_id, ts)
  }
}

/**
 * Append a real GAM node version. Idempotent replay and validation errors produce
 * no side effects. Pin projection is part of the same transaction (lead ruling).
 */
export function applyGamPutNode(db, input = {}, ctx = {}) {
  requireTransaction(db, 'applyGamPutNode')
  const node = normalizeNodeInput(input)
  const idempotencyKey = input.idempotencyKey === undefined || input.idempotencyKey === null ? null : String(input.idempotencyKey)
  const explicitId = input.nodeId ? String(input.nodeId) : ''
  let nodeId = explicitId
  if (nodeId === '') {
    const identity = idempotencyKey || node.title || node.statement
    nodeId = 'node_' + sha256Hex(canonicalJson({ granularity: node.granularity, kind: node.kind, identity })).slice(0, 32)
  }
  const existingRow = readNodeRow(db, nodeId)
  const existing = existingRow ? rowToMaterialized(existingRow) : null
  if (existing) {
    const sameContent = canonicalJson(nodeContentOf(existing)) === canonicalJson(node)
    const sameKey = idempotencyKey === null ? existing.idempotencyKey === null : existing.idempotencyKey === idempotencyKey
    if (sameContent && sameKey) return { nodeId, version: existing.version, created: false, idempotent: true }
    if (idempotencyKey !== null && sameKey && !sameContent) {
      throw graphError('NODE_IDEMPOTENCY_CONFLICT', 'same idempotencyKey used with different node content: ' + idempotencyKey)
    }
  }
  const version = existing ? existing.version + 1 : 1
  const nowFn = typeof ctx.now === 'function' ? ctx.now : ctx.now !== undefined ? ctx.now : Date.now
  const ts = isoFrom(nowFn)
  const effectiveActor = input.actor !== undefined && input.actor !== null ? String(input.actor) : 'system'
  const sourceEventIds = Array.isArray(input.sourceEventIds) ? input.sourceEventIds.map((id) => String(id)) : []
  const tail = readTail(db, 'nodes')
  const record = { v: GRAPH_REPOSITORY_VERSION, seq: tail.seq + 1, ts, op: 'put', nodeId, version, idempotencyKey, actor: effectiveActor, sourceEventIds, node }
  const hash = sha256Hex(canonicalJson({ ...record, prev: tail.hash }))
  const stored = { ...record, prev: tail.hash, hash }
  const recordJson = canonicalJson(stored)
  db.prepare('INSERT INTO gam_log(stream, seq, ts, op, entity_id, entity_version, record_json, prev_hash, record_hash, imported_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('nodes', record.seq, ts, 'put', nodeId, version, recordJson, tail.hash, hash, null)

  const nodeHash = sha256Hex(canonicalJson(node))
  const cSumJson = node.cSum === null ? null : canonicalJson(node.cSum)
  const attributesJson = canonicalJson(node.attributes)
  const sourceIdsJson = canonicalJson(sourceEventIds)
  db.prepare(
    'INSERT INTO gam_node_versions(node_id, version, log_seq, ts, op, idempotency_key, actor, source_event_ids_json, granularity, kind, title, statement, c_sum_json, attributes_json, pinned, valid_from, valid_to, node_json, node_hash, record_hash) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(nodeId, version, record.seq, ts, 'put', idempotencyKey, effectiveActor, sourceIdsJson, node.granularity, node.kind, node.title, node.statement, cSumJson, attributesJson, node.pinned ? 1 : 0, node.validFrom, node.validTo, canonicalJson(node), nodeHash, hash)

  let themeKey = null
  if (node.granularity === 'theme') {
    const themeRow = db.prepare("SELECT COALESCE(json_extract(?, '$.themeKey'), ?, ?) AS theme_key").get(attributesJson, idempotencyKey, nodeId)
    themeKey = themeRow.theme_key === null || themeRow.theme_key === undefined ? null : String(themeRow.theme_key)
  }
  db.prepare(
    'INSERT INTO gam_nodes(node_id, version, granularity, kind, title, statement, c_sum_json, attributes_json, pinned, theme_key, valid_from, valid_to, actor, idempotency_key, source_event_ids_json, ts, node_hash, record_hash) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(node_id) DO UPDATE SET version=excluded.version, granularity=excluded.granularity, kind=excluded.kind, title=excluded.title, statement=excluded.statement, ' +
    'c_sum_json=excluded.c_sum_json, attributes_json=excluded.attributes_json, pinned=excluded.pinned, theme_key=excluded.theme_key, valid_from=excluded.valid_from, valid_to=excluded.valid_to, ' +
    'actor=excluded.actor, idempotency_key=excluded.idempotency_key, source_event_ids_json=excluded.source_event_ids_json, ts=excluded.ts, node_hash=excluded.node_hash, record_hash=excluded.record_hash'
  ).run(nodeId, version, node.granularity, node.kind, node.title, node.statement, cSumJson, attributesJson, node.pinned ? 1 : 0, themeKey, node.validFrom, node.validTo, effectiveActor, idempotencyKey, sourceIdsJson, ts, nodeHash, hash)

  syncTopicProjection(db, { node, nodeId, nodeHash, themeKey, ts })
  syncPinProtection(db, { nodeId, actor: effectiveActor, pinned: node.pinned, ts })

  const txId = ctx.txId ? String(ctx.txId) : 'tx_' + crypto.randomUUID()
  appendFeedAndAudit(db, {
    txId, entityKind: 'gam_node', entityId: nodeId, revision: version, op: 'put', actor: effectiveActor,
    actorKind: ctx.actorKind, actorId: ctx.actorId, ts,
    payloadHash: nodeHash, auditAction: 'gam.putNode', targetKind: 'gam_node', entityIdForAudit: nodeId,
    beforeHash: existingRow ? existingRow.record_hash : null, afterHash: hash, requestId: ctx.requestId === undefined ? null : ctx.requestId,
    detail: { nodeId, version, granularity: node.granularity, pinned: node.pinned },
  })
  return { nodeId, version, created: version === 1, idempotent: false, hash }
}

/** Append a real GAM edge. Duplicate edge identity is a pure replay. */
export function applyGamLinkPointer(db, input = {}, ctx = {}) {
  requireTransaction(db, 'applyGamLinkPointer')
  const normalized = normalizePointerInput(input)
  if (!db.prepare('SELECT 1 AS present FROM gam_nodes WHERE node_id=?').get(normalized.from)) {
    throw graphError('POINTER_FROM_UNKNOWN', 'pointer from node does not exist: ' + normalized.from)
  }
  let resolved = null
  if (normalized.to.kind === 'node' || normalized.to.kind === 'theme') {
    resolved = Boolean(db.prepare('SELECT 1 AS present FROM gam_nodes WHERE node_id=?').get(normalized.to.id))
  } else if (typeof ctx.resolveRef === 'function') {
    resolved = Boolean(ctx.resolveRef(normalized.to))
  }
  const identity = canonicalJson({ from: normalized.from, to: normalized.to, role: normalized.role })
  const edgeId = 'edge_' + sha256Hex(identity).slice(0, 32)
  const existingRow = db.prepare('SELECT * FROM gam_edges WHERE edge_id=?').get(edgeId)
  if (existingRow) {
    return { edgeId, created: false, idempotent: true, resolved: existingRow.resolved === null || existingRow.resolved === undefined ? null : existingRow.resolved === 1 }
  }
  const nowFn = typeof ctx.now === 'function' ? ctx.now : ctx.now !== undefined ? ctx.now : Date.now
  const ts = isoFrom(nowFn)
  const effectiveActor = input.actor !== undefined && input.actor !== null ? String(input.actor) : 'system'
  const tail = readTail(db, 'pointers')
  const record = { v: GRAPH_REPOSITORY_VERSION, seq: tail.seq + 1, ts, op: 'link', edgeId, ...normalized, resolved, actor: effectiveActor }
  const hash = sha256Hex(canonicalJson({ ...record, prev: tail.hash }))
  const stored = { ...record, prev: tail.hash, hash }
  const recordJson = canonicalJson(stored)
  db.prepare('INSERT INTO gam_log(stream, seq, ts, op, entity_id, entity_version, record_json, prev_hash, record_hash, imported_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('pointers', record.seq, ts, 'link', edgeId, null, recordJson, tail.hash, hash, null)
  const evidenceJson = canonicalJson(normalized.evidence)
  db.prepare(
    'INSERT INTO gam_edges(edge_id, from_node_id, to_kind, to_id, role, confidence, evidence_json, resolved, actor, ts, log_seq, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(edgeId, normalized.from, normalized.to.kind, normalized.to.id, normalized.role, normalized.confidence, evidenceJson, resolved === null ? null : resolved ? 1 : 0, effectiveActor, ts, record.seq, hash)
  const txId = ctx.txId ? String(ctx.txId) : 'tx_' + crypto.randomUUID()
  const payload = { edgeId, from: normalized.from, to: normalized.to, role: normalized.role, confidence: normalized.confidence, evidence: normalized.evidence, resolved }
  appendFeedAndAudit(db, {
    txId, entityKind: 'gam_edge', entityId: edgeId, revision: null, op: 'link', actor: effectiveActor,
    actorKind: ctx.actorKind, actorId: ctx.actorId, ts, payloadHash: sha256Hex(canonicalJson(payload)),
    auditAction: 'gam.linkPointer', targetKind: 'gam_edge', beforeHash: null, afterHash: hash,
    requestId: ctx.requestId === undefined ? null : ctx.requestId,
    detail: { edgeId, from: normalized.from, to: normalized.to, role: normalized.role, resolved },
  })
  return { edgeId, created: true, idempotent: false, resolved }
}

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n) || n === 0) return fallback
  return Math.max(min, Math.min(Math.trunc(n), max))
}
function offsetOf(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}
function buildWhere(parts, params) { return parts.length ? ' WHERE ' + parts.join(' AND ') : '' }

function collectErrors(db) {
  return db
}

/** Build the legacy-compatible GAM read API over a connection (query_only in production). */
export function createGamReadRepository(db, options = {}) {
  const root = options.root === undefined ? null : options.root
  const dir = options.dir === undefined ? null : options.dir

  function getNode(nodeId) {
    return rowToMaterialized(readNodeRow(db, String(nodeId || '')))
  }
  function hasNode(nodeId) {
    return Boolean(db.prepare('SELECT 1 AS present FROM gam_nodes WHERE node_id=?').get(String(nodeId || '')))
  }
  function nodeHistory(nodeId) {
    const wanted = String(nodeId || '')
    return db.prepare("SELECT record_json FROM gam_log WHERE stream='nodes' AND entity_id=? AND op='put' ORDER BY seq ASC").all(wanted).map((row) => JSON.parse(row.record_json))
  }
  function listNodes(rawOptions = {}) {
    const opts = rawOptions && typeof rawOptions === 'object' ? rawOptions : {}
    const granularity = opts.granularity ? String(opts.granularity) : null
    const kind = opts.kind ? String(opts.kind) : null
    const limit = clampInt(opts.limit, 100, 1, 10000)
    const offset = offsetOf(opts.offset)
    const parts = []
    const params = []
    if (granularity !== null) { parts.push('n.granularity = ?'); params.push(granularity) }
    if (kind !== null) { parts.push('n.kind = ?'); params.push(kind) }
    const where = buildWhere(parts, params)
    const total = Number(db.prepare('SELECT COUNT(*) AS n FROM gam_nodes n' + where).get(...params).n)
    const rows = db.prepare(
      'SELECT n.* FROM gam_nodes n' + where +
      ' ORDER BY n.ts COLLATE BINARY ASC, (SELECT MIN(v.log_seq) FROM gam_node_versions v WHERE v.node_id = n.node_id) ASC, n.node_id ASC LIMIT ? OFFSET ?'
    ).all(...params, limit, offset)
    return { total, items: rows.map(rowToMaterialized) }
  }
  function listNodesRecent(rawOptions = {}) {
    const opts = rawOptions && typeof rawOptions === 'object' ? rawOptions : {}
    const granularity = opts.granularity ? String(opts.granularity) : null
    const kind = opts.kind ? String(opts.kind) : null
    const limit = clampInt(opts.limit, 100, 1, 1000)
    const offset = offsetOf(opts.offset)
    const parts = []
    const params = []
    if (granularity !== null) { parts.push('n.granularity = ?'); params.push(granularity) }
    if (kind !== null) { parts.push('n.kind = ?'); params.push(kind) }
    const where = buildWhere(parts, params)
    const total = Number(db.prepare('SELECT COUNT(*) AS n FROM gam_nodes n' + where).get(...params).n)
    const rows = db.prepare('SELECT n.* FROM gam_nodes n' + where + ' ORDER BY n.ts DESC, n.node_id ASC LIMIT ? OFFSET ?').all(...params, limit, offset)
    return { total, items: rows.map(rowToMaterialized) }
  }
  function listPinnedRecent(rawOptions = {}) {
    const opts = rawOptions && typeof rawOptions === 'object' ? rawOptions : {}
    const limit = clampInt(opts.limit, 100, 1, 1000)
    const offset = offsetOf(opts.offset)
    const total = Number(db.prepare('SELECT COUNT(*) AS n FROM gam_nodes WHERE pinned=1').get().n)
    const rows = db.prepare('SELECT n.* FROM gam_nodes n INDEXED BY idx_gam_nodes_pinned_ts WHERE n.pinned=1 ORDER BY n.ts DESC, n.node_id ASC LIMIT ? OFFSET ?').all(limit, offset)
    return { total, items: rows.map(rowToMaterialized) }
  }
  function outgoing(nodeId, filter) {
    const wanted = String(nodeId || '')
    let role = ''
    if (typeof filter === 'string') role = filter
    else if (filter && typeof filter === 'object' && filter.role !== undefined && filter.role !== null && filter.role !== '') role = String(filter.role)
    const rows = role === ''
      ? db.prepare(orderedEdgesBy('idx_gam_edges_from') + ' WHERE e.from_node_id=? ORDER BY e.log_seq ASC').all(wanted)
      : db.prepare(orderedEdgesBy('idx_gam_edges_from_role') + ' WHERE e.from_node_id=? AND e.role=? ORDER BY e.log_seq ASC').all(wanted, role)
    return rows.map(rawEdgeFromRow)
  }
  function incoming(targetId, filter) {
    const wanted = String(targetId || '')
    let kind = ''
    let role = ''
    if (typeof filter === 'string') kind = filter
    else if (filter && typeof filter === 'object') {
      if (filter.kind !== undefined && filter.kind !== null && filter.kind !== '') kind = String(filter.kind)
      if (filter.role !== undefined && filter.role !== null && filter.role !== '') role = String(filter.role)
    }
    const parts = ['e.to_id=?']
    const params = [wanted]
    if (kind !== '') { parts.push('e.to_kind=?'); params.push(kind) }
    if (role !== '') { parts.push('e.role=?'); params.push(role) }
    const indexName = kind !== '' && role !== '' ? 'idx_gam_edges_to_kind_role'
      : kind !== '' ? 'idx_gam_edges_to_kind'
        : role !== '' ? 'idx_gam_edges_to_role' : 'idx_gam_edges_to'
    return db.prepare(orderedEdgesBy(indexName) + ' WHERE ' + parts.join(' AND ') + ' ORDER BY e.log_seq ASC').all(...params).map(rawEdgeFromRow)
  }
  function getEdge(edgeId) {
    const row = db.prepare(EDGE_ORDERED + ' WHERE e.edge_id=?').get(String(edgeId || ''))
    return rawEdgeFromRow(row || null)
  }
  function listEdges(rawOptions = {}) {
    const opts = rawOptions && typeof rawOptions === 'object' ? rawOptions : {}
    const role = opts.role === undefined || opts.role === null || opts.role === '' ? '' : String(opts.role)
    const limit = clampInt(opts.limit, 10000, 1, 10000)
    const where = role === '' ? '' : ' WHERE e.role=?'
    const params = role === '' ? [] : [role]
    const total = Number(db.prepare('SELECT COUNT(*) AS n FROM gam_edges e' + where).get(...params).n)
    const rows = (role === ''
      ? db.prepare(EDGE_ORDERED + ' ORDER BY e.log_seq ASC LIMIT ?')
      : db.prepare(orderedEdgesBy('idx_gam_edges_role_log') + ' WHERE e.role=? ORDER BY e.log_seq ASC LIMIT ?')
    ).all(...params, limit)
    return { total, items: rows.map(rawEdgeFromRow) }
  }
  function sliceOptions(options) {
    const opts = options && typeof options === 'object' ? options : {}
    const hasLimit = opts.limit !== undefined && opts.limit !== null
    const limit = hasLimit ? Math.max(0, Math.trunc(Number(opts.limit) || 0)) : -1
    const offset = offsetOf(opts.offset)
    return { limit, offset }
  }
  function unresolved(options) {
    const { limit, offset } = sliceOptions(options)
    const rows = db.prepare(orderedEdgesBy('idx_gam_edges_unresolved') + ' WHERE e.resolved=0 ORDER BY e.log_seq ASC LIMIT ? OFFSET ?').all(limit, offset)
    return rows.map(rawEdgeFromRow)
  }
  function unknownResolved(options) {
    const { limit, offset } = sliceOptions(options)
    const rows = db.prepare(orderedEdgesBy('idx_gam_edges_unknown_resolved') + ' WHERE e.resolved IS NULL ORDER BY e.log_seq ASC LIMIT ? OFFSET ?').all(limit, offset)
    return rows.map(rawEdgeFromRow)
  }
  function listUnresolvedPage(rawOptions = {}) {
    const opts = rawOptions && typeof rawOptions === 'object' ? rawOptions : {}
    const limit = clampInt(opts.limit, 100, 1, 1000)
    const offset = offsetOf(opts.offset)
    const totalRow = db.prepare('SELECT COUNT(*) AS n FROM gam_edges INDEXED BY idx_gam_edges_unresolved WHERE resolved=0').get()
    const rows = db.prepare(orderedEdgesBy('idx_gam_edges_unresolved') + ' WHERE e.resolved=0 ORDER BY e.log_seq ASC LIMIT ? OFFSET ?').all(limit, offset)
    return { total: Number(totalRow.n), items: rows.map(rawEdgeFromRow) }
  }
  function queryEdgesPage(rawOptions = {}) {
    const opts = rawOptions && typeof rawOptions === 'object' ? rawOptions : {}
    const limit = clampInt(opts.limit, 100, 1, 1000)
    const offset = offsetOf(opts.offset)
    const parts = []
    const params = []
    const hasFrom = opts.from !== undefined && opts.from !== null && opts.from !== ''
    const hasTo = opts.toId !== undefined && opts.toId !== null && opts.toId !== ''
    const hasKind = opts.toKind !== undefined && opts.toKind !== null && opts.toKind !== ''
    const hasRole = opts.role !== undefined && opts.role !== null && opts.role !== ''
    if (hasFrom) { parts.push('e.from_node_id=?'); params.push(String(opts.from)) }
    if (hasTo) { parts.push('e.to_id=?'); params.push(String(opts.toId)) }
    if (hasKind) { parts.push('e.to_kind=?'); params.push(String(opts.toKind)) }
    if (hasRole) { parts.push('e.role=?'); params.push(String(opts.role)) }
    if (opts.resolved !== undefined) {
      if (opts.resolved === null) parts.push('e.resolved IS NULL')
      else if (opts.resolved === false) parts.push('e.resolved=0')
      else if (opts.resolved === true) parts.push('e.resolved=1')
      else throw badRequest('resolved must be true, false, null, or undefined')
    }
    const where = buildWhere(parts, params)
    const total = Number(db.prepare('SELECT COUNT(*) AS n FROM gam_edges e' + where).get(...params).n)
    // Pick the narrowest available ordered access path. Every candidate index
    // ends in log_seq; residual filters are applied after the ordered seek.
    let indexName = null
    if (hasFrom) indexName = hasRole ? 'idx_gam_edges_from_role' : 'idx_gam_edges_from'
    else if (hasTo) indexName = hasKind && hasRole ? 'idx_gam_edges_to_kind_role'
      : hasKind ? 'idx_gam_edges_to_kind'
        : hasRole ? 'idx_gam_edges_to_role' : 'idx_gam_edges_to'
    else if (hasRole) indexName = 'idx_gam_edges_role_log'
    else if (opts.resolved === false) indexName = 'idx_gam_edges_unresolved'
    else if (opts.resolved === null) indexName = 'idx_gam_edges_unknown_resolved'
    const rows = db.prepare((indexName ? orderedEdgesBy(indexName) : EDGE_ORDERED) + where + ' ORDER BY e.log_seq ASC LIMIT ? OFFSET ?').all(...params, limit, offset)
    return { total, items: rows.map(rawEdgeFromRow) }
  }
  function stats() {
    const one = (sql) => Number(db.prepare(sql).get().n)
    return {
      root,
      dir,
      nodes: one('SELECT COUNT(*) AS n FROM gam_nodes'),
      themes: one("SELECT COUNT(*) AS n FROM gam_nodes WHERE granularity='theme'"),
      atomics: one("SELECT COUNT(*) AS n FROM gam_nodes WHERE granularity='atomic'"),
      edges: one('SELECT COUNT(*) AS n FROM gam_edges'),
      unresolved: one('SELECT COUNT(*) AS n FROM gam_edges WHERE resolved=0'),
      nodeSeq: one("SELECT COALESCE(MAX(seq), 0) AS n FROM gam_log WHERE stream='nodes'"),
      pointerSeq: one("SELECT COALESCE(MAX(seq), 0) AS n FROM gam_log WHERE stream='pointers'"),
    }
  }
  function verify() {
    const errors = []
    const logs = { nodes: [], pointers: [] }
    for (const stream of ['nodes', 'pointers']) {
      const rows = db.prepare('SELECT seq, record_json, prev_hash, record_hash FROM gam_log WHERE stream=? ORDER BY seq ASC').all(stream)
      let expected = 1
      let prev = ZERO_HASH
      for (const row of rows) {
        let record
        try { record = JSON.parse(row.record_json) } catch { errors.push({ log: stream, seq: Number(row.seq), reason: 'bad record JSON' }); continue }
        logs[stream].push(record)
        if (Number(row.seq) !== expected) errors.push({ log: stream, seq: Number(row.seq), reason: 'seq mismatch: expected ' + expected })
        if (record.prev !== prev) errors.push({ log: stream, seq: row.seq, reason: 'prev mismatch' })
        const { hash, ...rest } = record
        if (sha256Hex(canonicalJson(rest)) !== hash) errors.push({ log: stream, seq: row.seq, reason: 'hash mismatch' })
        if (row.record_hash !== hash) errors.push({ log: stream, seq: row.seq, reason: 'log record_hash mismatch' })
        if (row.prev_hash !== record.prev) errors.push({ log: stream, seq: row.seq, reason: 'log prev_hash mismatch' })
        if (Number(record.seq) !== Number(row.seq)) errors.push({ log: stream, seq: row.seq, reason: 'record seq does not match log seq' })
        expected = Number(row.seq) + 1
        prev = String(row.record_hash || '')
      }
    }
    const count = (sql) => Number(db.prepare(sql).get().n)
    for (const row of db.prepare('SELECT * FROM gam_nodes').all()) {
      const log = db.prepare("SELECT record_json, record_hash, entity_version FROM gam_log WHERE stream='nodes' AND seq=(SELECT MAX(log_seq) FROM gam_node_versions WHERE node_id=?)").get(row.node_id)
      if (!log) { errors.push({ log: 'nodes', seq: null, reason: 'projection has no gam_log version: ' + row.node_id }); continue }
      const rec = JSON.parse(log.record_json)
      if (row.record_hash !== log.record_hash || row.record_hash !== rec.hash) errors.push({ log: 'nodes', seq: rec.seq, reason: 'projection record_hash mismatch: ' + row.node_id })
      if (row.version !== rec.version || Number(row.version) !== Number(log.entity_version)) errors.push({ log: 'nodes', seq: rec.seq, reason: 'projection version mismatch: ' + row.node_id })
      const materialized = rowToMaterialized(row)
      const nodeHash = sha256Hex(canonicalJson(nodeContentOf(materialized)))
      if (nodeHash !== row.node_hash || canonicalJson(materialized).length === 0) errors.push({ log: 'nodes', seq: rec.seq, reason: 'projection node_hash mismatch: ' + row.node_id })
    }
    for (const row of db.prepare('SELECT * FROM gam_node_versions ORDER BY log_seq ASC').all()) {
      const log = db.prepare("SELECT record_json, record_hash FROM gam_log WHERE stream='nodes' AND seq=?").get(row.log_seq)
      if (!log) { errors.push({ log: 'nodes', seq: row.log_seq, reason: 'version has no gam_log row: ' + row.node_id + ' v' + row.version }); continue }
      if (row.record_hash !== log.record_hash) errors.push({ log: 'nodes', seq: row.log_seq, reason: 'version record_hash mismatch: ' + row.node_id })
      let node
      try { node = JSON.parse(row.node_json) } catch { errors.push({ log: 'nodes', seq: row.log_seq, reason: 'version node_json invalid: ' + row.node_id }); continue }
      if (sha256Hex(canonicalJson(node)) !== row.node_hash) errors.push({ log: 'nodes', seq: row.log_seq, reason: 'version node_hash mismatch: ' + row.node_id })
      const rec = JSON.parse(log.record_json)
      if (Number(rec.version) !== row.version || rec.nodeId !== row.node_id || rec.hash !== row.record_hash) errors.push({ log: 'nodes', seq: row.log_seq, reason: 'version/log identity mismatch: ' + row.node_id })
    }
    for (const row of db.prepare('SELECT * FROM gam_edges ORDER BY log_seq ASC').all()) {
      const log = db.prepare("SELECT record_json, record_hash FROM gam_log WHERE stream='pointers' AND seq=?").get(row.log_seq)
      if (!log) { errors.push({ log: 'pointers', seq: row.log_seq, reason: 'edge has no gam_log row: ' + row.edge_id }); continue }
      if (row.record_hash !== log.record_hash) errors.push({ log: 'pointers', seq: row.log_seq, reason: 'edge record_hash mismatch: ' + row.edge_id })
      const rec = JSON.parse(log.record_json)
      const resolvedNorm = rec.resolved === null || rec.resolved === undefined ? null : rec.resolved ? 1 : 0
      if (rec.edgeId !== row.edge_id || rec.from !== row.from_node_id || rec.to.id !== row.to_id || rec.to.kind !== row.to_kind || rec.role !== row.role || resolvedNorm !== row.resolved) errors.push({ log: 'pointers', seq: row.log_seq, reason: 'edge projection/log mismatch: ' + row.edge_id })
    }
    return { ok: errors.length === 0, nodes: count('SELECT COUNT(*) AS n FROM gam_nodes'), edges: count('SELECT COUNT(*) AS n FROM gam_edges'), errors }
  }
  return { getNode, hasNode, nodeHistory, listNodes, listNodesRecent, listPinnedRecent, outgoing, incoming, getEdge, listEdges, unresolved, unknownResolved, listUnresolvedPage, queryEdgesPage, listEdgesPage: queryEdgesPage, stats, verify }
}
