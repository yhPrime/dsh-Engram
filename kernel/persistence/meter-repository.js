/**
 * Immutable M3 meter ledger repository. Every ledger write is performed by the
 * single-writer worker inside BEGIN IMMEDIATE; reads are pure SELECTs and can
 * also be used by a read-only connection via createMeterReadRepository(db).
 * No full user/assistant text is accepted or stored here: only hashes, ids,
 * counts and compact usage objects cross this boundary.
 */
import crypto from 'node:crypto'
import { sha256Hex, canonicalJson } from '../event/event-log.js'
import { persistenceError, ERROR_CODES } from './errors.js'

const { BAD_REQUEST, METER_IDEMPOTENCY_CONFLICT, METER_EPOCH_UNKNOWN, METER_EPOCH_CLOSED, METER_TOKENIZER_UNKNOWN, METER_TOKENIZER_RETIRED, METER_RECEIPT_UNKNOWN, METER_RECEIPT_INVALID, METER_BINDING_CONFLICT } = ERROR_CODES
const HEX64 = /^[0-9a-f]{64}$/
const SLOTS = new Set(['protected_rules', 'continuation_full', 'continuation_incremental', 'evidence', 'association', 'other'])
const TOKENIZER_KINDS = new Set(['model_asset', 'host_service'])
const USAGE_STATUSES = new Set(['reported', 'missing', 'malformed'])

function bad(message, details) { return persistenceError(BAD_REQUEST, message, details === undefined ? undefined : { details }) }
function conflict(message, details) { return persistenceError(METER_IDEMPOTENCY_CONFLICT, message, details === undefined ? undefined : { details }) }
function isPlain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) }
function requirePlain(value, name) { if (!isPlain(value)) throw bad(name + ' must be a plain object'); return value }
function requiredString(value, name) { if (typeof value !== 'string' || value.length === 0) throw bad(name + ' must be a non-empty string'); return value }
function optionalString(value, name) { if (value === undefined || value === null) return null; if (typeof value !== 'string' || value.length === 0) throw bad(name + ' must be a non-empty string when supplied'); return value }
function optionalRawString(value, name) { if (value === undefined || value === null) return null; if (typeof value !== 'string') throw bad(name + ' must be a string when supplied'); return value }
function hashRecord(value) { return sha256Hex(canonicalJson(value)) }
function requireHash(value, name) { if (typeof value !== 'string' || !HEX64.test(value)) throw bad(name + ' must be 64 lowercase hex characters'); return value }
function requireNonNegInt(value, name) { if (!Number.isSafeInteger(value) || value < 0) throw bad(name + ' must be a non-negative safe integer'); return value }
function optionalNonNegInt(value, name) { if (value === undefined || value === null) return null; return requireNonNegInt(value, name) }
function requireVersion(value, name) { if (value === undefined || value === null) return null; if (!Number.isSafeInteger(value) || value < 0) throw bad(name + ' must be a non-negative safe integer'); return value }
function isoAt(value, fallback, name) { const raw = value === undefined || value === null ? fallback() : value; const date = raw instanceof Date ? raw : new Date(raw); if (Number.isNaN(date.getTime())) throw bad(name + ' is not a valid timestamp'); return date.toISOString() }
function clock(ctx) { return () => new Date().toISOString() }
function epochOpen(db, processEpoch) {
  const epoch = db.prepare('SELECT process_epoch FROM meter_epochs WHERE process_epoch=?').get(processEpoch)
  if (!epoch) throw persistenceError(METER_EPOCH_UNKNOWN, 'meter epoch is not registered: ' + processEpoch, { details: { processEpoch } })
  const closed = db.prepare('SELECT 1 AS present FROM meter_epoch_closures WHERE process_epoch=?').get(processEpoch)
  if (closed) throw persistenceError(METER_EPOCH_CLOSED, 'meter epoch is closed: ' + processEpoch, { details: { processEpoch } })
}
function jsonParse(value, fallback) { if (value === null || value === undefined) return fallback; try { return JSON.parse(value) } catch { return fallback } }

// ---------- epochs ----------
function decodeEpoch(row) {
  if (!row) return null
  return { processEpoch: row.process_epoch, startedAt: row.started_at, context: jsonParse(row.context_json, {}), actor: row.actor, actorId: row.actor_id, recordHash: row.record_hash, closedAt: row.closed_at ?? null, closedBy: row.closed_by ?? null, closeReason: row.close_reason ?? null }
}
const EPOCH_SELECT = 'SELECT e.*, c.closed_at, c.closed_by, c.reason AS close_reason FROM meter_epochs e LEFT JOIN meter_epoch_closures c ON c.process_epoch=e.process_epoch'
export function applyMeterOpenEpoch(db, input, ctx = {}) {
  requirePlain(input, 'openEpoch input')
  const processEpoch = requiredString(input.processEpoch, 'processEpoch')
  const context = input.context === undefined ? {} : requirePlain(input.context, 'context')
  const contextJson = canonicalJson(context)
  const recordHash = hashRecord({ processEpoch, context })
  const existing = db.prepare(EPOCH_SELECT + ' WHERE e.process_epoch=?').get(processEpoch)
  if (existing) {
    if (existing.record_hash !== recordHash) throw conflict('epoch already registered with different context', { processEpoch })
    if (existing.closed_at) throw persistenceError(METER_EPOCH_CLOSED, 'meter epoch is closed: ' + processEpoch, { details: { processEpoch } })
    return { ...decodeEpoch(existing), idempotent: true }
  }
  const startedAt = isoAt(input.startedAt, clock(ctx), 'startedAt')
  db.prepare('INSERT INTO meter_epochs(process_epoch, started_at, context_json, actor, actor_id, record_hash) VALUES (?, ?, ?, ?, ?, ?)').run(processEpoch, startedAt, contextJson, ctx.actor == null ? null : String(ctx.actor), ctx.actorId == null ? null : String(ctx.actorId), recordHash)
  return decodeEpoch(db.prepare(EPOCH_SELECT + ' WHERE e.process_epoch=?').get(processEpoch))
}
export function applyMeterCloseEpoch(db, input, ctx = {}) {
  requirePlain(input, 'closeEpoch input')
  const processEpoch = requiredString(input.processEpoch, 'processEpoch')
  const epoch = db.prepare('SELECT 1 AS present FROM meter_epochs WHERE process_epoch=?').get(processEpoch)
  if (!epoch) throw persistenceError(METER_EPOCH_UNKNOWN, 'meter epoch is not registered: ' + processEpoch, { details: { processEpoch } })
  const reason = optionalRawString(input.reason, 'reason') ?? ''
  const closedBy = optionalString(input.closedBy, 'closedBy') ?? (ctx.actor == null ? 'system' : String(ctx.actor))
  const recordHash = hashRecord({ processEpoch, reason, closedBy })
  const existing = db.prepare('SELECT * FROM meter_epoch_closures WHERE process_epoch=?').get(processEpoch)
  if (existing) {
    if (existing.record_hash !== recordHash) throw conflict('epoch was already closed with different metadata', { processEpoch })
    return { processEpoch, closedAt: existing.closed_at, closedBy: existing.closed_by, reason: existing.reason, recordHash: existing.record_hash, idempotent: true }
  }
  const closedAt = isoAt(input.closedAt, clock(ctx), 'closedAt')
  db.prepare('INSERT INTO meter_epoch_closures(process_epoch, closed_at, closed_by, reason, record_hash) VALUES (?, ?, ?, ?, ?)').run(processEpoch, closedAt, closedBy, reason, recordHash)
  const row = db.prepare('SELECT * FROM meter_epoch_closures WHERE process_epoch=?').get(processEpoch)
  return { processEpoch, closedAt: row.closed_at, closedBy: row.closed_by, reason: row.reason, recordHash: row.record_hash, idempotent: false }
}

// ---------- tokenizers ----------
function tokenizerFields(input) {
  requirePlain(input, 'tokenizer input')
  const kind = requiredString(input.kind, 'kind')
  if (!TOKENIZER_KINDS.has(kind)) throw bad('kind must be model_asset or host_service')
  const metadata = input.metadata === undefined ? {} : requirePlain(input.metadata, 'metadata')
  const fields = {
    tokenizerId: requiredString(input.tokenizerId, 'tokenizerId'), kind,
    modelFamily: requiredString(input.modelFamily, 'modelFamily'), modelRevision: requiredString(input.modelRevision, 'modelRevision'),
    assetSha256: requireHash(input.assetSha256, 'assetSha256'), encoding: requiredString(input.encoding, 'encoding'),
    implementation: requiredString(input.implementation, 'implementation'), implementationVersion: requiredString(input.implementationVersion, 'implementationVersion'),
    metadataJson: canonicalJson(metadata),
  }
  return { ...fields, recordHash: hashRecord({ tokenizerId: fields.tokenizerId, kind: fields.kind, modelFamily: fields.modelFamily, modelRevision: fields.modelRevision, assetSha256: fields.assetSha256, encoding: fields.encoding, implementation: fields.implementation, implementationVersion: fields.implementationVersion, metadata }) }
}
function decodeTokenizer(row) {
  if (!row) return null
  return { tokenizerId: row.tokenizer_id, kind: row.kind, modelFamily: row.model_family, modelRevision: row.model_revision, assetSha256: row.asset_sha256, encoding: row.encoding, implementation: row.implementation, implementationVersion: row.implementation_version, metadata: jsonParse(row.metadata_json, {}), registeredAt: row.registered_at, registeredBy: row.registered_by, recordHash: row.record_hash, retiredAt: row.retired_at ?? null, retirementReason: row.retirement_reason ?? null }
}
const TOKENIZER_SELECT = 'SELECT t.*, r.retired_at, r.reason AS retirement_reason FROM meter_tokenizers t LEFT JOIN meter_tokenizer_retirements r ON r.tokenizer_id=t.tokenizer_id'
export function applyMeterRegisterTokenizer(db, input, ctx = {}) {
  const f = tokenizerFields(input)
  const existing = db.prepare(TOKENIZER_SELECT + ' WHERE t.tokenizer_id=?').get(f.tokenizerId)
  if (existing) { if (existing.record_hash !== f.recordHash) throw conflict('tokenizer id already registered with different asset identity', { tokenizerId: f.tokenizerId }); return { ...decodeTokenizer(existing), idempotent: true } }
  requirePlain(ctx.processEpoch === undefined ? {} : {}, 'ctx') // ctx is trusted; no epoch required for asset registration
  const registeredAt = isoAt(input.registeredAt, clock(ctx), 'registeredAt')
  db.prepare('INSERT INTO meter_tokenizers(tokenizer_id, kind, model_family, model_revision, asset_sha256, encoding, implementation, implementation_version, metadata_json, registered_at, registered_by, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(f.tokenizerId, f.kind, f.modelFamily, f.modelRevision, f.assetSha256, f.encoding, f.implementation, f.implementationVersion, f.metadataJson, registeredAt, ctx.actor == null ? null : String(ctx.actor), f.recordHash)
  return decodeTokenizer(db.prepare(TOKENIZER_SELECT + ' WHERE t.tokenizer_id=?').get(f.tokenizerId))
}
export function applyMeterRetireTokenizer(db, input, ctx = {}) {
  requirePlain(input, 'retireTokenizer input')
  const tokenizerId = requiredString(input.tokenizerId, 'tokenizerId')
  const tokenizer = db.prepare('SELECT tokenizer_id FROM meter_tokenizers WHERE tokenizer_id=?').get(tokenizerId)
  if (!tokenizer) throw persistenceError(METER_TOKENIZER_UNKNOWN, 'tokenizer is not registered: ' + tokenizerId, { details: { tokenizerId } })
  const reason = optionalRawString(input.reason, 'reason') ?? ''
  const retiredBy = optionalString(input.retiredBy, 'retiredBy') ?? (ctx.actor == null ? 'system' : String(ctx.actor))
  const recordHash = hashRecord({ tokenizerId, reason, retiredBy })
  const existing = db.prepare('SELECT * FROM meter_tokenizer_retirements WHERE tokenizer_id=?').get(tokenizerId)
  if (existing) { if (existing.record_hash !== recordHash) throw conflict('tokenizer already retired with different metadata', { tokenizerId }); return { tokenizerId, retiredAt: existing.retired_at, retiredBy: existing.retired_by, reason: existing.reason, recordHash: existing.record_hash, idempotent: true } }
  const retiredAt = isoAt(input.retiredAt, clock(ctx), 'retiredAt')
  db.prepare('INSERT INTO meter_tokenizer_retirements(tokenizer_id, retired_at, retired_by, reason, record_hash) VALUES (?, ?, ?, ?, ?)').run(tokenizerId, retiredAt, retiredBy, reason, recordHash)
  return { tokenizerId, retiredAt, retiredBy, reason, recordHash, idempotent: false }
}

// ---------- injection receipts ----------
function receiptFields(input) {
  requirePlain(input, 'receipt input')
  const sessionId = requiredString(input.sessionId, 'sessionId')
  let receiptId = optionalString(input.receiptId, 'receiptId')
  let hostMessageId = optionalString(input.hostMessageId, 'hostMessageId')
  if (!receiptId && !hostMessageId) { receiptId = 'mtr_' + crypto.randomUUID(); hostMessageId = receiptId }
  if (!receiptId) receiptId = 'mtr_' + hashRecord({ sessionId, hostMessageId }).slice(0, 40)
  if (!hostMessageId) hostMessageId = receiptId
  const slot = requiredString(input.slot, 'slot')
  if (!SLOTS.has(slot)) throw bad('unknown material slot: ' + slot)
  const textSha256 = requireHash(input.textSha256, 'textSha256')
  const textBytes = requireNonNegInt(input.textBytes, 'textBytes')
  const countState = requiredString(input.countState, 'countState')
  if (countState !== 'measured' && countState !== 'unmeasured') throw bad("countState must be 'measured' or 'unmeasured'")
  let tokenizerId = optionalString(input.tokenizerId, 'tokenizerId')
  let tokenCount = optionalNonNegInt(input.tokenCount, 'tokenCount')
  if (countState === 'measured') { if (!tokenizerId || tokenCount === null) throw bad('measured receipt requires tokenizerId and tokenCount'); }
  else { if (input.tokenizerId != null || input.tokenCount != null) throw bad('unmeasured receipt must have null tokenizerId and tokenCount'); tokenizerId = null; tokenCount = null }
  const reportedTokenizerId = optionalString(input.reportedTokenizerId, 'reportedTokenizerId')
  const reportedTokenCount = optionalNonNegInt(input.reportedTokenCount, 'reportedTokenCount')
  if (reportedTokenCount !== null && !reportedTokenizerId) throw bad('reportedTokenCount requires reportedTokenizerId')
  const fields = {
    receiptId, issuerEpoch: requiredString(input.issuerEpoch, 'issuerEpoch'), sessionId, hostMessageId,
    contextEpoch: optionalString(input.contextEpoch, 'contextEpoch'), slot, materialId: requiredString(input.materialId, 'materialId'),
    form: requiredString(input.form, 'form'), schemaVersion: requireVersion(input.schemaVersion, 'schemaVersion'), sourceKind: optionalString(input.sourceKind, 'sourceKind'),
    contentHash: optionalRawString(input.contentHash, 'contentHash'), textSha256, textBytes, countState, tokenizerId, tokenCount,
    reportedTokenizerId, reportedTokenCount, deliveryId: optionalString(input.deliveryId, 'deliveryId'), revisionId: optionalString(input.revisionId, 'revisionId'), threadId: optionalString(input.threadId, 'threadId'),
  }
  return { ...fields, recordHash: hashRecord({ receiptId, sessionId, hostMessageId, contextEpoch: fields.contextEpoch, slot, materialId: fields.materialId, form: fields.form, schemaVersion: fields.schemaVersion, sourceKind: fields.sourceKind, contentHash: fields.contentHash, textSha256, textBytes, countState, tokenizerId, tokenCount, reportedTokenizerId, reportedTokenCount, deliveryId: fields.deliveryId, revisionId: fields.revisionId, threadId: fields.threadId }) }
}
function decodeReceipt(row) {
  if (!row) return null
  return { receiptId: row.receipt_id, issuerEpoch: row.issuer_epoch, sessionId: row.session_id, hostMessageId: row.host_message_id, contextEpoch: row.context_epoch, slot: row.slot, materialId: row.material_id, form: row.form, schemaVersion: row.schema_version, sourceKind: row.source_kind, contentHash: row.content_hash, textSha256: row.text_sha256, textBytes: row.text_bytes, countState: row.count_state, tokenizerId: row.tokenizer_id, tokenCount: row.token_count, reportedTokenizerId: row.reported_tokenizer_id, reportedTokenCount: row.reported_token_count, deliveryId: row.delivery_id, revisionId: row.revision_id, threadId: row.thread_id, createdAt: row.created_at, recordHash: row.record_hash, retiredAt: row.retired_at ?? null }
}
const RECEIPT_SELECT = 'SELECT i.*, r.retired_at FROM meter_injection_receipts i LEFT JOIN meter_tokenizer_retirements r ON r.tokenizer_id=i.tokenizer_id'
export function applyMeterIssueReceipt(db, input, ctx = {}) {
  const f = receiptFields(input)
  requirePlain(ctx, 'ctx')
  const byId = db.prepare(RECEIPT_SELECT + ' WHERE i.receipt_id=?').get(f.receiptId)
  const byHost = db.prepare(RECEIPT_SELECT + ' WHERE i.session_id=? AND i.host_message_id=?').get(f.sessionId, f.hostMessageId)
  if (byId && byHost && byId.receipt_id !== byHost.receipt_id) throw conflict('receipt id and host message id belong to different receipts', { receiptId: f.receiptId, hostMessageId: f.hostMessageId })
  const existing = byId || byHost
  if (existing) { if (existing.record_hash !== f.recordHash) throw conflict('receipt already issued with different identity/content', { receiptId: existing.receipt_id }); return { ...decodeReceipt(existing), idempotent: true } }
  epochOpen(db, f.issuerEpoch)
  if (f.countState === 'measured') {
    const t = db.prepare(TOKENIZER_SELECT + ' WHERE t.tokenizer_id=?').get(f.tokenizerId)
    if (!t) throw persistenceError(METER_TOKENIZER_UNKNOWN, 'receipt tokenizer is not registered: ' + f.tokenizerId, { details: { tokenizerId: f.tokenizerId } })
    if (t.retired_at) throw persistenceError(METER_TOKENIZER_RETIRED, 'retired tokenizer cannot back a new measured receipt: ' + f.tokenizerId, { details: { tokenizerId: f.tokenizerId } })
  }
  const createdAt = isoAt(input.issuedAt, clock(ctx), 'issuedAt')
  db.prepare('INSERT INTO meter_injection_receipts(receipt_id, issuer_epoch, session_id, host_message_id, context_epoch, slot, material_id, form, schema_version, source_kind, content_hash, text_sha256, text_bytes, count_state, tokenizer_id, token_count, reported_tokenizer_id, reported_token_count, delivery_id, revision_id, thread_id, created_at, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(f.receiptId, f.issuerEpoch, f.sessionId, f.hostMessageId, f.contextEpoch, f.slot, f.materialId, f.form, f.schemaVersion, f.sourceKind, f.contentHash, f.textSha256, f.textBytes, f.countState, f.tokenizerId, f.tokenCount, f.reportedTokenizerId, f.reportedTokenCount, f.deliveryId, f.revisionId, f.threadId, createdAt, f.recordHash)
  return { ...decodeReceipt(db.prepare(RECEIPT_SELECT + ' WHERE i.receipt_id=?').get(f.receiptId)), idempotent: false }
}
export function getReceipt(db, receiptId, options = {}) {
  requiredString(receiptId, 'receiptId'); requirePlain(options, 'options')
  return decodeReceipt(db.prepare(RECEIPT_SELECT + ' WHERE i.receipt_id=?').get(receiptId))
}
export function listReceipts(db, filter = {}) {
  requirePlain(filter, 'filter')
  const where = []; const params = []
  for (const [key, column] of [['sessionId', 'i.session_id'], ['contextEpoch', 'i.context_epoch'], ['deliveryId', 'i.delivery_id'], ['materialId', 'i.material_id'], ['slot', 'i.slot'], ['hostMessageId', 'i.host_message_id']]) {
    if (filter[key] !== undefined && filter[key] !== null) { where.push(column + '=?'); params.push(requiredString(filter[key], 'filter.' + key)) }
  }
  if (filter.slot !== undefined && filter.slot !== null && !SLOTS.has(filter.slot)) throw bad('unknown material slot filter')
  const limit = filter.limit === undefined ? 1000 : requireNonNegInt(filter.limit, 'limit'); if (limit < 1 || limit > 10000) throw bad('limit must be between 1 and 10000')
  const offset = filter.offset === undefined ? 0 : requireNonNegInt(filter.offset, 'offset')
  const tail = where.length ? ' WHERE ' + where.join(' AND ') : ''
  const total = Number(db.prepare('SELECT COUNT(*) AS n FROM meter_injection_receipts i' + tail).get(...params).n)
  const rows = db.prepare(RECEIPT_SELECT + tail + ' ORDER BY i.created_at ASC, i.receipt_id ASC LIMIT ? OFFSET ?').all(...params, limit, offset)
  return { total, limit, offset, items: rows.map(decodeReceipt) }
}

// ---------- physical dispatch observation ----------
function optionalAttempt(value, name) {
  if (value === undefined || value === null) return null
  if (Number.isSafeInteger(value) && value >= 0) return String(value)
  if (typeof value === 'string' && value.length > 0) return value
  throw bad(name + ' must be a non-negative integer or a non-empty string')
}
function dispatchDescriptor(input) {
  requirePlain(input, 'dispatch input')
  const fields = {
    observerEpoch: requiredString(input.observerEpoch, 'observerEpoch'), sessionId: requiredString(input.sessionId, 'sessionId'),
    contextEpoch: optionalString(input.contextEpoch, 'contextEpoch'), provider: optionalString(input.provider, 'provider'), model: optionalString(input.model, 'model'),
    purpose: optionalString(input.purpose, 'purpose'), turn: optionalNonNegInt(input.turn, 'turn'), step: optionalNonNegInt(input.step, 'step'),
    attempt: optionalAttempt(input.attempt, 'attempt'), transportSource: requiredString(input.transportSource, 'transportSource'),
  }
  return { ...fields, descriptorHash: hashRecord(fields) }
}
function decodeDispatchRow(row) {
  if (!row) return null
  return { requestId: row.request_id, observerEpoch: row.observer_epoch, sessionId: row.session_id, contextEpoch: row.context_epoch, provider: row.provider, model: row.model, purpose: row.purpose, turn: row.turn, step: row.step, attempt: row.attempt, transportSource: row.transport_source, observedAt: row.observed_at, descriptorHash: row.descriptor_hash, observationHash: row.observation_hash, dispatchSeq: row.dispatch_seq, reserved: Boolean(row.reserved_present) }
}
function normalizeObservationMaterials(input) {
  if (!Array.isArray(input)) throw bad('materials must be an array (use [] for a request with zero physical engram materials)')
  const groups = new Map()
  for (let n = 0; n < input.length; n++) {
    const raw = input[n]
    requirePlain(raw, 'materials[' + n + ']')
    const receiptId = requiredString(raw.receiptId, 'materials[' + n + '].receiptId')
    const messageIndex = requireNonNegInt(raw.messageIndex, 'materials[' + n + '].messageIndex')
    const suppliedHash = raw.textSha256 === undefined || raw.textSha256 === null ? null : requireHash(raw.textSha256, 'materials[' + n + '].textSha256')
    const suppliedBytes = raw.textBytes === undefined || raw.textBytes === null ? null : requireNonNegInt(raw.textBytes, 'materials[' + n + '].textBytes')
    const messageIdAlias = optionalString(raw.messageId, 'materials[' + n + '].messageId')
    const hostMessageIdAlias = optionalString(raw.hostMessageId, 'materials[' + n + '].hostMessageId')
    if (messageIdAlias !== null && hostMessageIdAlias !== null && messageIdAlias !== hostMessageIdAlias) throw persistenceError(METER_RECEIPT_INVALID, 'conflicting messageId and hostMessageId for the same observed material')
    const messageId = messageIdAlias ?? hostMessageIdAlias
    let group = groups.get(receiptId)
    if (!group) { group = { receiptId, indexes: new Set(), suppliedHash: null, suppliedBytes: null, messageId: null }; groups.set(receiptId, group) }
    if (suppliedHash !== null) { if (group.suppliedHash !== null && group.suppliedHash !== suppliedHash) throw persistenceError(METER_RECEIPT_INVALID, 'conflicting textSha256 for the same receipt in one observation'); group.suppliedHash = suppliedHash }
    if (suppliedBytes !== null) { if (group.suppliedBytes !== null && group.suppliedBytes !== suppliedBytes) throw persistenceError(METER_RECEIPT_INVALID, 'conflicting textBytes for the same receipt in one observation'); group.suppliedBytes = suppliedBytes }
    if (messageId !== null) { if (group.messageId !== null && group.messageId !== messageId) throw persistenceError(METER_RECEIPT_INVALID, 'conflicting host message id for the same receipt'); group.messageId = messageId }
    group.indexes.add(messageIndex)
  }
  const byIndex = new Map()
  for (const group of groups.values()) for (const index of group.indexes) {
    if (byIndex.has(index)) throw bad('two receipts claim the same final messageIndex ' + index)
    byIndex.set(index, group.receiptId)
  }
  return [...groups.values()].sort((a, b) => Math.min(...a.indexes) - Math.min(...b.indexes) || a.receiptId.localeCompare(b.receiptId))
}
export function applyMeterReserveDispatch(db, input, ctx = {}) {
  const d = dispatchDescriptor(input)
  let requestId = optionalString(input.requestId, 'requestId')
  if (!requestId) requestId = 'mreq_' + crypto.randomUUID()
  const existing = db.prepare('SELECT r.*, d.request_id AS observed_request FROM meter_dispatch_reservations r LEFT JOIN meter_dispatches d ON d.request_id=r.request_id WHERE r.request_id=?').get(requestId)
  if (existing) {
    if (existing.descriptor_hash !== d.descriptorHash) throw conflict('requestId already reserved for a different dispatch descriptor', { requestId })
    return { requestId, observerEpoch: d.observerEpoch, sessionId: d.sessionId, descriptorHash: d.descriptorHash, reservedAt: existing.reserved_at, observed: Boolean(existing.observed_request), idempotent: true }
  }
  const observed = db.prepare('SELECT * FROM meter_dispatches WHERE request_id=?').get(requestId)
  if (observed) { if (observed.descriptor_hash !== d.descriptorHash) throw conflict('requestId already observed for a different dispatch descriptor', { requestId }); return { requestId, observerEpoch: d.observerEpoch, sessionId: d.sessionId, descriptorHash: d.descriptorHash, reservedAt: observed.observed_at, observed: true, idempotent: true } }
  epochOpen(db, d.observerEpoch)
  const reservedAt = isoAt(input.reservedAt, clock(ctx), 'reservedAt')
  db.prepare('INSERT INTO meter_dispatch_reservations(request_id, observer_epoch, session_id, context_epoch, provider, model, purpose, turn, step, attempt, transport_source, reserved_at, descriptor_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(requestId, d.observerEpoch, d.sessionId, d.contextEpoch, d.provider, d.model, d.purpose, d.turn, d.step, d.attempt, d.transportSource, reservedAt, d.descriptorHash)
  return { requestId, observerEpoch: d.observerEpoch, sessionId: d.sessionId, descriptorHash: d.descriptorHash, reservedAt, observed: false, idempotent: false }
}
export function applyMeterObserveDispatch(db, input, ctx = {}) {
  requirePlain(input, 'observeDispatch input')
  const d = dispatchDescriptor(input)
  const requestId = requiredString(input.requestId, 'requestId')
  // Physical observation must state its final material list explicitly. Omitting it
  // (or passing null) is not the same statement as an observed request with [].
  const groups = normalizeObservationMaterials(input.materials)
  const resolved = []
  for (const g of groups) {
    const receipt = db.prepare(RECEIPT_SELECT + ' WHERE i.receipt_id=?').get(g.receiptId)
    if (!receipt) throw persistenceError(METER_RECEIPT_UNKNOWN, 'observed material has no issued receipt: ' + g.receiptId, { details: { requestId, receiptId: g.receiptId } })
    if (receipt.session_id !== d.sessionId) throw persistenceError(METER_RECEIPT_INVALID, 'receipt session does not match observed request session', { receiptId: g.receiptId })
    if (g.messageId !== null && g.messageId !== receipt.host_message_id) throw persistenceError(METER_RECEIPT_INVALID, 'observed host message id does not match receipt hostMessageId', { receiptId: g.receiptId })
    if (g.suppliedHash !== null && g.suppliedHash !== receipt.text_sha256) throw persistenceError(METER_RECEIPT_INVALID, 'observed physical textSha256 does not match receipt', { receiptId: g.receiptId })
    if (g.suppliedBytes !== null && g.suppliedBytes !== receipt.text_bytes) throw persistenceError(METER_RECEIPT_INVALID, 'observed physical textBytes does not match receipt', { receiptId: g.receiptId })
    const indexes = [...g.indexes].sort((a, b) => a - b)
    resolved.push({ receipt, messageIndex: indexes[0], lastMessageIndex: indexes[indexes.length - 1], copyCount: indexes.length })
  }
  resolved.sort((a, b) => a.messageIndex - b.messageIndex || a.receipt.receipt_id.localeCompare(b.receipt.receipt_id))
  const materialHashInputs = resolved.map(m => ({ receiptId: m.receipt.receipt_id, messageIndex: m.messageIndex, lastMessageIndex: m.lastMessageIndex, copyCount: m.copyCount, textSha256: m.receipt.text_sha256, textBytes: m.receipt.text_bytes, countState: m.receipt.count_state, tokenizerId: m.receipt.tokenizer_id, tokenCount: m.receipt.token_count }))
  const observationHash = hashRecord({ descriptorHash: d.descriptorHash, materials: materialHashInputs })
  const existing = db.prepare('SELECT * FROM meter_dispatches WHERE request_id=?').get(requestId)
  if (existing) {
    if (existing.descriptor_hash !== d.descriptorHash) throw conflict('requestId already observed with a different dispatch descriptor', { requestId })
    if (existing.observation_hash !== observationHash) throw conflict('requestId already observed with different physical materials', { requestId })
    return { ...getDispatch(db, requestId), idempotent: true }
  }
  epochOpen(db, d.observerEpoch)
  const reservation = db.prepare('SELECT * FROM meter_dispatch_reservations WHERE request_id=?').get(requestId)
  if (reservation && reservation.descriptor_hash !== d.descriptorHash) throw conflict('request reservation descriptor does not match observation', { requestId })
  const observedAt = isoAt(input.observedAt, clock(ctx), 'observedAt')
  db.prepare('INSERT INTO meter_dispatches(request_id, observer_epoch, session_id, context_epoch, provider, model, purpose, turn, step, attempt, transport_source, observed_at, descriptor_hash, observation_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(requestId, d.observerEpoch, d.sessionId, d.contextEpoch, d.provider, d.model, d.purpose, d.turn, d.step, d.attempt, d.transportSource, observedAt, d.descriptorHash, observationHash)
  const seen = db.prepare('SELECT 1 AS present FROM meter_dispatch_materials WHERE receipt_id=? LIMIT 1')
  const insert = db.prepare('INSERT INTO meter_dispatch_materials(request_id, receipt_id, message_index, last_message_index, copy_count, is_new, text_sha256, text_bytes, count_state, tokenizer_id, token_count, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  for (const m of resolved) {
    const receipt = m.receipt
    const isNew = !seen.get(receipt.receipt_id)
    const recordHash = hashRecord({ requestId, receiptId: receipt.receipt_id, messageIndex: m.messageIndex, lastMessageIndex: m.lastMessageIndex, copyCount: m.copyCount, isNew, textSha256: receipt.text_sha256, textBytes: receipt.text_bytes, countState: receipt.count_state, tokenizerId: receipt.tokenizer_id, tokenCount: receipt.token_count })
    insert.run(requestId, receipt.receipt_id, m.messageIndex, m.lastMessageIndex, m.copyCount, isNew ? 1 : 0, receipt.text_sha256, receipt.text_bytes, receipt.count_state, receipt.tokenizer_id, receipt.token_count, recordHash)
  }
  return { ...getDispatch(db, requestId), idempotent: false }
}
function decodeObservedMaterial(row) {
  return { requestId: row.request_id, receiptId: row.receipt_id, messageIndex: row.message_index, lastMessageIndex: row.last_message_index, copyCount: row.copy_count, isNew: row.is_new === 1, slot: row.slot, materialId: row.material_id, form: row.form, schemaVersion: row.schema_version, sourceKind: row.source_kind, contentHash: row.content_hash, textSha256: row.text_sha256, textBytes: row.text_bytes, countState: row.count_state, tokenizerId: row.tokenizer_id, tokenCount: row.token_count, reportedTokenizerId: row.reported_tokenizer_id, reportedTokenCount: row.reported_token_count, deliveryId: row.delivery_id, revisionId: row.revision_id, threadId: row.thread_id, hash: row.record_hash, recordHash: row.record_hash, receiptRecordHash: row.receipt_record_hash }
}
const OBSERVED_MATERIAL_COLUMNS = 'SELECT m.*, i.slot, i.material_id, i.form, i.schema_version, i.source_kind, i.content_hash, i.reported_tokenizer_id, i.reported_token_count, i.delivery_id, i.revision_id, i.thread_id, i.record_hash AS receipt_record_hash'
const OBSERVED_MATERIAL_SELECT = OBSERVED_MATERIAL_COLUMNS + ' FROM meter_dispatch_materials m JOIN meter_injection_receipts i ON i.receipt_id=m.receipt_id'
export function getDispatch(db, requestId, options = {}) {
  requiredString(requestId, 'requestId'); requirePlain(options, 'options')
  const row = db.prepare('SELECT d.*, CASE WHEN r.request_id IS NULL THEN 0 ELSE 1 END AS reserved_present FROM meter_dispatches d LEFT JOIN meter_dispatch_reservations r ON r.request_id=d.request_id WHERE d.request_id=?').get(requestId)
  if (!row) return null
  const materials = db.prepare(OBSERVED_MATERIAL_SELECT + ' WHERE m.request_id=? ORDER BY m.message_index ASC, m.receipt_id ASC').all(requestId).map(decodeObservedMaterial)
  return { ...decodeDispatchRow(row), materials }
}
export function listMaterials(db, filter = {}) {
  requirePlain(filter, 'filter')
  const where = []; const params = []
  for (const [key, column] of [['sessionId', 'd.session_id'], ['requestId', 'm.request_id'], ['receiptId', 'm.receipt_id'], ['slot', 'i.slot'], ['countState', 'm.count_state'], ['observerEpoch', 'd.observer_epoch'], ['contextEpoch', 'd.context_epoch']]) {
    if (filter[key] !== undefined && filter[key] !== null) { where.push(column + '=?'); params.push(requiredString(filter[key], 'filter.' + key)) }
  }
  if (filter.isNew !== undefined && filter.isNew !== null) { if (typeof filter.isNew !== 'boolean') throw bad('filter.isNew must be boolean'); where.push('m.is_new=?'); params.push(filter.isNew ? 1 : 0) }
  if (filter.slot !== undefined && filter.slot !== null && !SLOTS.has(filter.slot)) throw bad('unknown material slot filter')
  if (filter.countState !== undefined && filter.countState !== null && !['measured', 'unmeasured'].includes(filter.countState)) throw bad('invalid countState filter')
  const limit = filter.limit === undefined ? 1000 : requireNonNegInt(filter.limit, 'limit'); if (limit < 1 || limit > 10000) throw bad('limit must be between 1 and 10000')
  const offset = filter.offset === undefined ? 0 : requireNonNegInt(filter.offset, 'offset')
  const tail = where.length ? ' WHERE ' + where.join(' AND ') : ''
  const base = ' FROM meter_dispatch_materials m JOIN meter_injection_receipts i ON i.receipt_id=m.receipt_id JOIN meter_dispatches d ON d.request_id=m.request_id'
  const total = Number(db.prepare('SELECT COUNT(*) AS n' + base + tail).get(...params).n)
  const rows = db.prepare(OBSERVED_MATERIAL_COLUMNS + base + tail + ' ORDER BY d.dispatch_seq ASC, m.message_index ASC, m.receipt_id ASC LIMIT ? OFFSET ?').all(...params, limit, offset)
  return { total, limit, offset, items: rows.map(decodeObservedMaterial) }
}

// ---------- usage facts and reconciliation ----------
function usageFields(input) {
  requirePlain(input, 'usage input')
  const evidenceKey = requiredString(input.evidenceKey, 'evidenceKey')
  const status = requiredString(input.status, 'status')
  if (!USAGE_STATUSES.has(status)) throw bad('status must be reported, missing or malformed')
  const rawProvided = input.rawUsage !== undefined
  const rawUsage = rawProvided ? input.rawUsage : null
  const rawUsageHash = rawProvided ? sha256Hex(canonicalJson(rawUsage)) : null
  let inputTokens = null, outputTokens = null, cacheReadTokens = null, cacheWriteTokens = null, reasoningTokens = null, totalTokens = null
  if (status === 'reported') {
    if (!isPlain(input.usage)) throw bad('reported usage requires a usage object')
    inputTokens = requireNonNegInt(input.usage.inputTokens, 'usage.inputTokens')
    outputTokens = requireNonNegInt(input.usage.outputTokens, 'usage.outputTokens')
    cacheReadTokens = optionalNonNegInt(input.usage.cacheReadTokens, 'usage.cacheReadTokens')
    cacheWriteTokens = optionalNonNegInt(input.usage.cacheWriteTokens, 'usage.cacheWriteTokens')
    reasoningTokens = optionalNonNegInt(input.usage.reasoningTokens, 'usage.reasoningTokens')
    totalTokens = optionalNonNegInt(input.usage.totalTokens, 'usage.totalTokens')
  }
  const evidence = input.evidence === undefined ? {} : requirePlain(input.evidence, 'evidence')
  const evidenceJson = canonicalJson(evidence)
  const fields = {
    usageId: optionalString(input.usageId, 'usageId'), evidenceKey, status, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, totalTokens,
    rawUsageHash, evidenceJson, sessionId: requiredString(input.sessionId, 'sessionId'), provider: optionalString(input.provider, 'provider'), model: optionalString(input.model, 'model'),
    turn: optionalNonNegInt(input.turn, 'turn'), step: optionalNonNegInt(input.step, 'step'), attempt: optionalAttempt(input.attempt, 'attempt'),
    claimedRequestId: optionalString(input.claimedRequestId, 'claimedRequestId') ?? optionalString(input.requestId, 'requestId'),
  }
  if (!fields.usageId) fields.usageId = 'mus_' + hashRecord({ evidenceKey }).slice(0, 32)
  fields.recordHash = hashRecord({ usageId: fields.usageId, evidenceKey, status, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, totalTokens, rawUsageHash, evidence, sessionId: fields.sessionId, provider: fields.provider, model: fields.model, turn: fields.turn, step: fields.step, attempt: fields.attempt, claimedRequestId: fields.claimedRequestId })
  return fields
}
function decodeUsageRow(row) {
  if (!row) return null
  const reconciled = row.recon_request_id !== null && row.recon_request_id !== undefined
  return { usageId: row.usage_id, evidenceKey: row.evidence_key, status: row.status, inputTokens: row.input_tokens, outputTokens: row.output_tokens, cacheReadTokens: row.cache_read_tokens, cacheWriteTokens: row.cache_write_tokens, reasoningTokens: row.reasoning_tokens, totalTokens: row.total_tokens, rawUsageHash: row.raw_usage_hash, evidence: jsonParse(row.evidence_json, {}), sessionId: row.session_id, provider: row.provider, model: row.model, turn: row.turn, step: row.step, attempt: row.attempt, claimedRequestId: row.claimed_request_id, observerEpoch: row.observer_epoch, observedAt: row.observed_at, recordHash: row.record_hash, bindingState: reconciled ? 'reconciled' : row.bound_request_id ? 'auto_bound' : 'unbound', bindingReason: reconciled ? row.recon_reason : row.auto_binding_reason, boundRequestId: reconciled ? row.recon_request_id : row.bound_request_id ?? null, autoBoundRequestId: row.bound_request_id ?? null, reconciliation: reconciled ? { requestId: row.recon_request_id, reason: row.recon_reason, evidence: jsonParse(row.recon_evidence_json, {}), reconciledByEpoch: row.reconciled_by_epoch, allowCrossEpoch: row.recon_allow_cross_epoch === 1, reconciledAt: row.recon_reconciled_at, recordHash: row.recon_record_hash } : null }
}
const USAGE_SELECT = 'SELECT u.*, c.request_id AS recon_request_id, c.reason AS recon_reason, c.evidence_json AS recon_evidence_json, c.reconciled_by_epoch, c.cross_epoch AS recon_allow_cross_epoch, c.created_at AS recon_reconciled_at, c.record_hash AS recon_record_hash FROM meter_usage_facts u LEFT JOIN meter_usage_reconciliations c ON c.usage_id=u.usage_id'
function bindingCompatible(fact, dispatch) { return fact.sessionId === dispatch.sessionId && (fact.provider === null || dispatch.provider === null || fact.provider === dispatch.provider) && (fact.model === null || dispatch.model === null || fact.model === dispatch.model) }
export function applyMeterRecordUsage(db, input, ctx = {}) {
  const f = usageFields(input)
  const existing = db.prepare(USAGE_SELECT + ' WHERE u.usage_id=?').get(f.usageId) || db.prepare(USAGE_SELECT + ' WHERE u.evidence_key=?').get(f.evidenceKey)
  if (existing) { if (existing.record_hash !== f.recordHash) throw conflict('usage fact already recorded with different content', { usageId: existing.usage_id, evidenceKey: f.evidenceKey }); return { ...decodeUsageRow(existing), idempotent: true } }
  epochOpen(db, requiredString(input.observerEpoch, 'observerEpoch'))
  const observedAt = isoAt(input.observedAt, clock(ctx), 'observedAt')
  let autoRequestId = null; let reason = null
  if (!f.claimedRequestId) reason = 'no_request_claim'
  else {
    const dispatch = getDispatch(db, f.claimedRequestId)
    if (!dispatch) reason = 'dispatch_missing'
    else if (input.observerEpoch !== dispatch.observerEpoch) reason = 'epoch_mismatch'
    else if (!bindingCompatible(f, dispatch)) reason = 'binding_mismatch'
    else autoRequestId = dispatch.requestId
  }
  const autoBindingState = autoRequestId ? 'bound' : 'unbound'
  db.prepare('INSERT INTO meter_usage_facts(usage_id, evidence_key, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, total_tokens, raw_usage_hash, evidence_json, session_id, provider, model, turn, step, attempt, claimed_request_id, observer_epoch, observed_at, auto_binding_state, bound_request_id, auto_binding_reason, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(f.usageId, f.evidenceKey, f.status, f.inputTokens, f.outputTokens, f.cacheReadTokens, f.cacheWriteTokens, f.reasoningTokens, f.totalTokens, f.rawUsageHash, f.evidenceJson, f.sessionId, f.provider, f.model, f.turn, f.step, f.attempt, f.claimedRequestId, input.observerEpoch, observedAt, autoBindingState, autoRequestId, reason, f.recordHash)
  const row = db.prepare(USAGE_SELECT + ' WHERE u.usage_id=?').get(f.usageId)
  return { ...decodeUsageRow(row), idempotent: false }
}
export function getUsage(db, usageId, options = {}) { requiredString(usageId, 'usageId'); requirePlain(options, 'options'); return decodeUsageRow(db.prepare(USAGE_SELECT + ' WHERE u.usage_id=?').get(usageId)) }
export function applyMeterReconcileUsage(db, input, ctx = {}) {
  requirePlain(input, 'reconcileUsage input')
  const usageId = requiredString(input.usageId, 'usageId')
  const requestId = requiredString(input.requestId, 'requestId')
  const reason = requiredString(input.reason, 'reason')
  const observerEpoch = requiredString(input.reconciledByEpoch ?? input.observerEpoch, 'reconciledByEpoch')
  if (input.allowCrossEpoch !== undefined && typeof input.allowCrossEpoch !== 'boolean') throw bad('allowCrossEpoch must be boolean')
  const allowCrossEpoch = input.allowCrossEpoch === true
  const evidence = input.evidence === undefined ? {} : requirePlain(input.evidence, 'evidence')
  const recordHash = hashRecord({ usageId, requestId, reason, observerEpoch, allowCrossEpoch, evidence })
  const existing = db.prepare('SELECT * FROM meter_usage_reconciliations WHERE usage_id=?').get(usageId)
  if (existing) { if (existing.record_hash !== recordHash) throw persistenceError(METER_BINDING_CONFLICT, 'usage fact already reconciled with different binding metadata', { usageId }); return { usageId, requestId, reason, evidence: jsonParse(existing.evidence_json, {}), reconciledByEpoch: existing.reconciled_by_epoch, allowCrossEpoch: existing.cross_epoch === 1, reconciledAt: existing.created_at, recordHash: existing.record_hash, idempotent: true } }
  const fact = db.prepare('SELECT * FROM meter_usage_facts WHERE usage_id=?').get(usageId)
  if (!fact) throw bad('usage fact does not exist: ' + usageId)
  if (fact.bound_request_id) throw persistenceError(METER_BINDING_CONFLICT, 'usage fact is already auto-bound to ' + fact.bound_request_id, { usageId })
  if (fact.claimed_request_id && fact.claimed_request_id !== requestId) throw persistenceError(METER_BINDING_CONFLICT, 'usage fact claims a different request; refusing contradictory reconciliation', { usageId, claimedRequestId: fact.claimed_request_id, requestId })
  const dispatch = db.prepare('SELECT * FROM meter_dispatches WHERE request_id=?').get(requestId)
  if (!dispatch) throw persistenceError(METER_BINDING_CONFLICT, 'cannot reconcile usage to an unobserved request: ' + requestId, { usageId, requestId })
  if (fact.session_id !== dispatch.session_id) throw persistenceError(METER_BINDING_CONFLICT, 'usage fact session does not match observed request session', { usageId, requestId })
  const compatible = (fact.provider === null || dispatch.provider === null || fact.provider === dispatch.provider) && (fact.model === null || dispatch.model === null || fact.model === dispatch.model)
  if (!compatible) throw persistenceError(METER_BINDING_CONFLICT, 'usage fact provider/model does not match observed request', { usageId, requestId })
  epochOpen(db, observerEpoch)
  const crossEpoch = fact.observer_epoch !== dispatch.observer_epoch
  if (crossEpoch && !allowCrossEpoch) throw persistenceError(METER_BINDING_CONFLICT, 'cross-epoch reconciliation requires allowCrossEpoch:true', { usageId, requestId, factEpoch: fact.observer_epoch, requestEpoch: dispatch.observer_epoch })
  const reconciledAt = isoAt(input.reconciledAt, clock(ctx), 'reconciledAt')
  db.prepare('INSERT INTO meter_usage_reconciliations(usage_id, request_id, reason, evidence_json, reconciled_by_epoch, cross_epoch, created_at, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(usageId, requestId, reason, canonicalJson(evidence), observerEpoch, allowCrossEpoch ? 1 : 0, reconciledAt, recordHash)
  return { ...decodeUsageRow(db.prepare(USAGE_SELECT + ' WHERE u.usage_id=?').get(usageId)).reconciliation, usageId, idempotent: false }
}

// ---------- semantic invocations (independent from injection accounting) ----------
function semanticFields(input) {
  requirePlain(input, 'semantic invocation input')
  const evidenceKey = requiredString(input.evidenceKey, 'evidenceKey')
  const status = requiredString(input.status, 'status')
  if (!USAGE_STATUSES.has(status)) throw bad('status must be reported, missing or malformed')
  const rawProvided = input.rawUsage !== undefined
  const rawUsage = rawProvided ? input.rawUsage : null
  const rawUsageHash = rawProvided ? sha256Hex(canonicalJson(rawUsage)) : null
  let inputTokens = null, outputTokens = null, cacheReadTokens = null, cacheWriteTokens = null, reasoningTokens = null, totalTokens = null
  if (status === 'reported') {
    if (!isPlain(input.usage)) throw bad('reported usage requires a usage object')
    inputTokens = requireNonNegInt(input.usage.inputTokens, 'usage.inputTokens')
    outputTokens = requireNonNegInt(input.usage.outputTokens, 'usage.outputTokens')
    cacheReadTokens = optionalNonNegInt(input.usage.cacheReadTokens, 'usage.cacheReadTokens')
    cacheWriteTokens = optionalNonNegInt(input.usage.cacheWriteTokens, 'usage.cacheWriteTokens')
    reasoningTokens = optionalNonNegInt(input.usage.reasoningTokens, 'usage.reasoningTokens')
    totalTokens = optionalNonNegInt(input.usage.totalTokens, 'usage.totalTokens')
  }
  const evidence = input.evidence === undefined ? {} : requirePlain(input.evidence, 'evidence')
  let latencyMs = null; if (input.latencyMs !== undefined && input.latencyMs !== null) { if (typeof input.latencyMs !== 'number' || !Number.isFinite(input.latencyMs) || input.latencyMs < 0) throw bad('latencyMs must be a non-negative finite number'); latencyMs = input.latencyMs }
  const outcome = optionalRawString(input.outcome, 'outcome'); if (outcome !== null && !['success', 'failed', 'unknown'].includes(outcome)) throw bad('outcome must be success, failed or unknown')
  const fields = {
    semanticId: optionalString(input.semanticId, 'semanticId'), evidenceKey, purpose: requiredString(input.purpose, 'purpose'), status, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, totalTokens, rawUsageHash, evidenceJson: canonicalJson(evidence),
    sessionId: optionalString(input.sessionId, 'sessionId'), requestRef: optionalString(input.requestRef, 'requestRef'), provider: optionalString(input.provider, 'provider'), model: optionalString(input.model, 'model'), outcome, errorCode: optionalRawString(input.errorCode, 'errorCode'), latencyMs,
  }
  if (!fields.semanticId) fields.semanticId = 'msm_' + hashRecord({ evidenceKey }).slice(0, 32)
  // latencyMs is normalized above (undefined/null => null; valid non-negative finite
  // numbers stay numbers). New rows bind it into record_hash. Rows written before
  // this fix used the same fields without latencyMs; see the explicit legacy
  // verification in applyMeterRecordSemanticInvocation. Do not rewrite those rows.
  fields.recordHash = hashRecord({ semanticId: fields.semanticId, evidenceKey, purpose: fields.purpose, status, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens, totalTokens, rawUsageHash, evidence, sessionId: fields.sessionId, requestRef: fields.requestRef, provider: fields.provider, model: fields.model, outcome: fields.outcome, errorCode: fields.errorCode, latencyMs })
  return fields
}
// The pre-fix hash material, reconstructed from the immutable STORED row (not from
// the incoming request). Such a row does not cryptographically bind latency_ms by
// itself, so legacy replay must also compare that stored column by exact value.
function legacySemanticStoredHash(row) {
  return hashRecord({ semanticId: row.semantic_id, evidenceKey: row.evidence_key, purpose: row.purpose, status: row.status, inputTokens: row.input_tokens, outputTokens: row.output_tokens, cacheReadTokens: row.cache_read_tokens, cacheWriteTokens: row.cache_write_tokens, reasoningTokens: row.reasoning_tokens, totalTokens: row.total_tokens, rawUsageHash: row.raw_usage_hash, evidence: JSON.parse(row.evidence_json), sessionId: row.session_id, requestRef: row.request_ref, provider: row.provider, model: row.model, outcome: row.outcome, errorCode: row.error_code })
}
function decodeSemantic(row) { if (!row) return null; return { semanticId: row.semantic_id, evidenceKey: row.evidence_key, purpose: row.purpose, status: row.status, inputTokens: row.input_tokens, outputTokens: row.output_tokens, cacheReadTokens: row.cache_read_tokens, cacheWriteTokens: row.cache_write_tokens, reasoningTokens: row.reasoning_tokens, totalTokens: row.total_tokens, rawUsageHash: row.raw_usage_hash, evidence: jsonParse(row.evidence_json, {}), sessionId: row.session_id, requestRef: row.request_ref, provider: row.provider, model: row.model, outcome: row.outcome, errorCode: row.error_code, latencyMs: row.latency_ms, observerEpoch: row.observer_epoch, observedAt: row.observed_at, recordHash: row.record_hash } }
export function applyMeterRecordSemanticInvocation(db, input, ctx = {}) {
  const f = semanticFields(input)
  const existing = db.prepare('SELECT * FROM meter_semantic_invocations WHERE semantic_id=?').get(f.semanticId) || db.prepare('SELECT * FROM meter_semantic_invocations WHERE evidence_key=?').get(f.evidenceKey)
  if (existing) {
    const currentHashMatches = existing.record_hash === f.recordHash
    // Explicit backward-compatible replay for ce8d5dc rows: the old stored hash must
    // match every stored field, and stored latency must equal the incoming normalized
    // latency exactly. A changed latency can therefore never fall back to an old hash.
    const legacyHashMatches = !currentHashMatches && existing.record_hash === legacySemanticStoredHash(existing) && existing.latency_ms === f.latencyMs
    if (!currentHashMatches && !legacyHashMatches) throw conflict('semantic invocation already recorded with different content', { semanticId: existing.semantic_id, evidenceKey: f.evidenceKey })
    return { ...decodeSemantic(existing), idempotent: true }
  }
  epochOpen(db, requiredString(input.observerEpoch, 'observerEpoch'))
  const observedAt = isoAt(input.observedAt, clock(ctx), 'observedAt')
  db.prepare('INSERT INTO meter_semantic_invocations(semantic_id, evidence_key, purpose, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, total_tokens, raw_usage_hash, evidence_json, session_id, request_ref, provider, model, outcome, error_code, latency_ms, observer_epoch, observed_at, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(f.semanticId, f.evidenceKey, f.purpose, f.status, f.inputTokens, f.outputTokens, f.cacheReadTokens, f.cacheWriteTokens, f.reasoningTokens, f.totalTokens, f.rawUsageHash, f.evidenceJson, f.sessionId, f.requestRef, f.provider, f.model, f.outcome, f.errorCode, f.latencyMs, input.observerEpoch, observedAt, f.recordHash)
  return { ...decodeSemantic(db.prepare('SELECT * FROM meter_semantic_invocations WHERE semantic_id=?').get(f.semanticId)), idempotent: false }
}
export function getSemantic(db, semanticId, options = {}) { requiredString(semanticId, 'semanticId'); requirePlain(options, 'options'); return decodeSemantic(db.prepare('SELECT * FROM meter_semantic_invocations WHERE semantic_id=?').get(semanticId)) }
function nullableSum(facts, key) { let sum = 0; for (const f of facts) { if (f[key] === null || f[key] === undefined) return null; sum += f[key] } return sum }
export function getRequest(db, requestId, options = {}) {
  requiredString(requestId, 'requestId'); requirePlain(options, 'options')
  const dispatch = getDispatch(db, requestId)
  if (!dispatch) return null
  const facts = db.prepare(USAGE_SELECT + ' WHERE u.bound_request_id=? OR c.request_id=? ORDER BY u.observed_at ASC, u.usage_id ASC').all(requestId, requestId).map(decodeUsageRow)
  const reportedFacts = facts.filter(f => f.status === 'reported')
  const missingCount = facts.filter(f => f.status === 'missing').length
  const malformedCount = facts.filter(f => f.status === 'malformed').length
  const usageState = reportsCount(reportedFacts, missingCount, malformedCount)
  const totals = reportedFacts.length ? {
    inputTokens: reportedFacts.reduce((sum, f) => sum + f.inputTokens, 0), outputTokens: reportedFacts.reduce((sum, f) => sum + f.outputTokens, 0),
    cacheReadTokens: nullableSum(reportedFacts, 'cacheReadTokens'), cacheWriteTokens: nullableSum(reportedFacts, 'cacheWriteTokens'), reasoningTokens: nullableSum(reportedFacts, 'reasoningTokens'),
    totalTokens: nullableSum(reportedFacts, 'totalTokens'), billedInputTokens: nullableSum(reportedFacts, 'inputTokens') === null || nullableSum(reportedFacts, 'cacheReadTokens') === null || nullableSum(reportedFacts, 'cacheWriteTokens') === null ? null : nullableSum(reportedFacts, 'inputTokens') + nullableSum(reportedFacts, 'cacheReadTokens') + nullableSum(reportedFacts, 'cacheWriteTokens'),
  } : null
  return { ...dispatch, usageState, totals, totalsLowerBound: usageState === 'partial', counts: { facts: facts.length, reported: reportedFacts.length, missing: missingCount, malformed: malformedCount }, facts }
}
function reportsCount(reportedFacts, missingCount, malformedCount) { if (reportedFacts.length === 0) return 'unknown'; if (missingCount + malformedCount > 0) return 'partial'; return 'reported' }

export function summarizeInjection(db, filter = {}) {
  requirePlain(filter, 'filter')
  const where = []; const params = []
  for (const [key, column] of [['sessionId', 'd.session_id'], ['contextEpoch', 'd.context_epoch'], ['observerEpoch', 'd.observer_epoch'], ['purpose', 'd.purpose']]) {
    if (filter[key] !== undefined && filter[key] !== null) { where.push(column + '=?'); params.push(requiredString(filter[key], 'filter.' + key)) }
  }
  for (const [key, op] of [['since', '>='], ['until', '<=']]) { if (filter[key] !== undefined && filter[key] !== null) { requiredString(filter[key], 'filter.' + key); const date = new Date(filter[key]); if (Number.isNaN(date.getTime())) throw bad('filter.' + key + ' must be a timestamp'); where.push('d.observed_at ' + op + ' ?'); params.push(date.toISOString()) } }
  const tail = where.length ? ' WHERE ' + where.join(' AND ') : ''
  const rows = db.prepare("SELECT d.request_id, d.session_id, d.turn, d.step, d.attempt, d.observed_at, COALESCE(SUM(CASE WHEN m.is_new=1 THEN 1 ELSE 0 END), 0) AS new_receipt_count, COALESCE(SUM(CASE WHEN m.is_new=1 THEN 1 ELSE 0 END) - SUM(CASE WHEN m.is_new=1 AND m.count_state='measured' THEN 1 ELSE 0 END), 0) AS missing_count, COUNT(m.receipt_id) AS observed_material_rows, COALESCE(SUM(CASE WHEN m.is_new=1 AND m.count_state='measured' THEN m.token_count ELSE 0 END), 0) AS new_measured_tokens, COALESCE(SUM(CASE WHEN m.is_new=1 AND m.count_state='measured' THEN m.token_count * m.copy_count ELSE 0 END), 0) AS new_measured_physical_tokens, COALESCE(SUM(CASE WHEN m.is_new=1 THEN m.copy_count ELSE 0 END), 0) AS new_copy_count FROM meter_dispatches d LEFT JOIN meter_dispatch_materials m ON m.request_id=d.request_id" + tail + ' GROUP BY d.request_id ORDER BY d.dispatch_seq ASC').all(...params)
  const requests = rows.map(row => ({ requestId: row.request_id, sessionId: row.session_id, turn: row.turn, step: row.step, attempt: row.attempt, observedAt: row.observed_at, newMeasuredTokens: Number(row.new_measured_tokens), newMeasuredPhysicalTokens: Number(row.new_measured_physical_tokens), newReceiptCount: Number(row.new_receipt_count), newCopyCount: Number(row.new_copy_count), unmeasuredNewReceiptCount: Number(row.missing_count), observedMaterialRows: Number(row.observed_material_rows) }))
  const measuredTail = ' WHERE ' + [...where, "m.is_new=1", "m.count_state='measured'"].join(' AND ')
  const tokens = db.prepare('SELECT m.token_count AS tokens FROM meter_dispatch_materials m JOIN meter_dispatches d ON d.request_id=m.request_id' + measuredTail + ' ORDER BY m.token_count ASC').all(...params).map(r => Number(r.tokens))
  const bySlot = db.prepare('SELECT i.slot, COUNT(*) AS receipts, COALESCE(SUM(m.token_count), 0) AS tokens FROM meter_dispatch_materials m JOIN meter_injection_receipts i ON i.receipt_id=m.receipt_id JOIN meter_dispatches d ON d.request_id=m.request_id' + measuredTail + ' GROUP BY i.slot ORDER BY i.slot').all(...params).map(r => ({ slot: r.slot, receipts: Number(r.receipts), tokens: Number(r.tokens) }))
  const p95 = tokens.length ? tokens[Math.ceil(tokens.length * 0.95) - 1] : null
  return {
    definition: 'new physical measured engram tokens in observed final request options; excluded/planned/virtual materials never enter; unmeasured receipts contribute 0 measured tokens and are counted as unknown; semantic invocations are excluded',
    p95Rule: 'nearest-rank over one new measured receipt token_count per observed request; empty sample => null; not a latency measurement',
    observedDispatchCount: requests.length, newMeasuredTokens: tokens.reduce((a, b) => a + b, 0), newMeasuredPhysicalTokens: requests.reduce((s, r) => s + r.newMeasuredPhysicalTokens, 0), newReceiptCount: requests.reduce((s, r) => s + r.newReceiptCount, 0), newCopyCount: requests.reduce((s, r) => s + r.newCopyCount, 0), unmeasuredNewReceiptCount: requests.reduce((s, r) => s + r.unmeasuredNewReceiptCount, 0), observedMaterialRows: requests.reduce((s, r) => s + r.observedMaterialRows, 0), newMeasuredTokensPerRequestP95: p95, sampleCount: tokens.length, bySlot, requests,
  }
}
export function summary(db) {
  const count = table => Number(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n)
  const versionRow = db.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get()
  return {
    meterSchemaVersion: Number(db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get().v), latestMigration: versionRow ? Number(versionRow.version) : 0,
    counts: { tokenizers: count('meter_tokenizers'), tokenizerRetirements: count('meter_tokenizer_retirements'), epochs: count('meter_epochs'), epochClosures: count('meter_epoch_closures'), receipts: count('meter_injection_receipts'), dispatchReservations: count('meter_dispatch_reservations'), dispatches: count('meter_dispatches'), dispatchMaterials: count('meter_dispatch_materials'), usageFacts: count('meter_usage_facts'), usageReconciliations: count('meter_usage_reconciliations'), semanticInvocations: count('meter_semantic_invocations') },
    usageBindings: { autoBound: Number(db.prepare('SELECT COUNT(*) AS n FROM meter_usage_facts WHERE bound_request_id IS NOT NULL').get().n), reconciled: Number(db.prepare('SELECT COUNT(*) AS n FROM meter_usage_reconciliations').get().n), unbound: Number(db.prepare('SELECT COUNT(*) AS n FROM meter_usage_facts u WHERE u.bound_request_id IS NULL AND NOT EXISTS (SELECT 1 FROM meter_usage_reconciliations c WHERE c.usage_id=u.usage_id)').get().n) },
  }
}
export function createMeterReadRepository(db) {
  return {
    getReceipt: receiptId => getReceipt(db, receiptId), listReceipts: filter => listReceipts(db, filter), getDispatch: requestId => getDispatch(db, requestId), listMaterials: filter => listMaterials(db, filter), getUsage: usageId => getUsage(db, usageId), getSemantic: semanticId => getSemantic(db, semanticId), getRequest: requestId => getRequest(db, requestId), summarizeInjection: filter => summarizeInjection(db, filter), summary: () => summary(db),
  }
}

export const METER_PERSISTENCE_OPS = Object.freeze({
  'meter.tokenizer.register': { transaction: 'immediate', run: ctx => applyMeterRegisterTokenizer(ctx.db, ctx.payload, ctx) },
  'meter.tokenizer.retire': { transaction: 'immediate', run: ctx => applyMeterRetireTokenizer(ctx.db, ctx.payload, ctx) },
  'meter.epoch.open': { transaction: 'immediate', run: ctx => applyMeterOpenEpoch(ctx.db, ctx.payload, ctx) },
  'meter.epoch.close': { transaction: 'immediate', run: ctx => applyMeterCloseEpoch(ctx.db, ctx.payload, ctx) },
  'meter.receipt.issue': { transaction: 'immediate', run: ctx => applyMeterIssueReceipt(ctx.db, ctx.payload, ctx) },
  'meter.dispatch.reserve': { transaction: 'immediate', run: ctx => applyMeterReserveDispatch(ctx.db, ctx.payload, ctx) },
  'meter.dispatch.observe': { transaction: 'immediate', run: ctx => applyMeterObserveDispatch(ctx.db, ctx.payload, ctx) },
  'meter.usage.record': { transaction: 'immediate', run: ctx => applyMeterRecordUsage(ctx.db, ctx.payload, ctx) },
  'meter.usage.reconcile': { transaction: 'immediate', run: ctx => applyMeterReconcileUsage(ctx.db, ctx.payload, ctx) },
  'meter.semantic.record': { transaction: 'immediate', run: ctx => applyMeterRecordSemanticInvocation(ctx.db, ctx.payload, ctx) },
  'meter.read.receipt': { transaction: 'none', run: ctx => { requirePlain(ctx.payload, 'payload'); return getReceipt(ctx.db, ctx.payload.receiptId) } },
  'meter.read.receipts': { transaction: 'none', run: ctx => { requirePlain(ctx.payload, 'payload'); return listReceipts(ctx.db, ctx.payload) } },
  'meter.read.dispatch': { transaction: 'none', run: ctx => { requirePlain(ctx.payload, 'payload'); return getDispatch(ctx.db, ctx.payload.requestId) } },
  'meter.read.materials': { transaction: 'none', run: ctx => { requirePlain(ctx.payload, 'payload'); return listMaterials(ctx.db, ctx.payload) } },
  'meter.read.usage': { transaction: 'none', run: ctx => { requirePlain(ctx.payload, 'payload'); return getUsage(ctx.db, ctx.payload.usageId) } },
  'meter.read.semantic': { transaction: 'none', run: ctx => { requirePlain(ctx.payload, 'payload'); return getSemantic(ctx.db, ctx.payload.semanticId) } },
  'meter.read.request': { transaction: 'none', run: ctx => { requirePlain(ctx.payload, 'payload'); return getRequest(ctx.db, ctx.payload.requestId) } },
  'meter.read.summary': { transaction: 'none', run: ctx => { requirePlain(ctx.payload, 'payload'); return summary(ctx.db) } },
  'meter.read.injectionSummary': { transaction: 'none', run: ctx => { requirePlain(ctx.payload, 'payload'); return summarizeInjection(ctx.db, ctx.payload) } },
})
