/** M2 durable ledger repository. Write methods expect the caller to hold an active BEGIN IMMEDIATE transaction (actor ops do this). */
import crypto from 'node:crypto'
import {
  M2_CODES, bad, m2Error, plainObject, requireString, optionalString, timestampOf, uuid, canonical, hashCanonical, hashText, parseJson, assertPlain, assertStringArray, normalizeWorkspaceKey, normalizeIdempotencyKey, auditRow
} from './m2-common.js'
import { semanticProjection, classifyChange } from '../continuity/card.js'
import { deterministicEvidenceProblem } from './m2-evidence.js'
import { decideBinding, validateExplicitSelection, BIND_RULE_VERSION } from '../continuity/bind.js'
import {
  DELIVERY_KINDS, DELIVERY_STATES, canonicalDeliveryScope, deliveryKey, deliveryFingerprint, normalizeDeliveryEvent, decideDeliveryTransition, checkDeliveryKindExclusivity
} from '../continuity/delivery-policy.js'

const VIEW_FIELDS = ['goal','constraints','plan','done','decisions','deliverables','blockers','next_steps']
const SHA256 = /^[0-9a-f]{64}$/
const DELIVERED_UNVERIFIED_STATUSES = new Set(['open','pending','in_progress','blocked','failed','claim','claimed','todo','cancelled'])
// Verification spellings understood by card.js.  The effective view below never
// trusts these stored flags for an item that claims completion: it re-proves
// the cited evidence on every read.  Raw revisions remain immutable snapshots.
const ITEM_STATUS_KEYS = Object.freeze(['verified', 'verification', 'verification_status', 'verificationStatus', 'verification_state', 'verificationState', 'verify', 'status', 'state', 'result'])
const COMPLETION_STATUS_WORDS = new Set(['completed', 'complete', 'done', 'success', 'succeeded', 'finished', 'verified'])
function affirmativeMarkerValue(value, depth = 0) {
  if (value === true) return true
  if (value === false) return false
  if (typeof value === 'string') return value.trim().toLowerCase() === 'verified'
  if (plainObject(value) && depth < 4) {
    let saw = false
    for (const key of ITEM_STATUS_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) continue
      saw = true
      if (!affirmativeMarkerValue(value[key], depth + 1)) return false
    }
    return saw
  }
  return false
}
function itemClaimsCompletion(item) {
  if (!plainObject(item)) return false
  let sawMarker = false
  for (const key of ITEM_STATUS_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(item, key) || item[key] === undefined) continue
    sawMarker = true
    const value = item[key]
    if (affirmativeMarkerValue(value)) return true
    if (typeof value === 'string' && COMPLETION_STATUS_WORDS.has(value.trim().toLowerCase())) return true
  }
  // No status at all: commit-time treats such a plain done/deliverable item as
  // a completion claim, so the read projection must validate it too.
  return !sawMarker
}
function bool(v) { return v ? 1 : 0 }
function parseArray(text) { const v = parseJson(text, []); return Array.isArray(v) ? v : [] }

export function normalizeContentView(raw) {
  assertPlain(raw, 'view')
  const view = {}
  for (const f of VIEW_FIELDS) {
    if (f === 'goal') view.goal = raw.goal === undefined || raw.goal === null ? null : raw.goal
    else { const v = raw[f]; if (v === undefined || v === null) view[f] = []; else if (!Array.isArray(v)) throw bad('view.' + f + ' must be an array'); else view[f] = v }
  }
  if (raw.continuity !== undefined && raw.continuity !== null && !plainObject(raw.continuity)) throw bad('view.continuity must be a plain object')
  view.continuity = raw.continuity && plainObject(raw.continuity) ? raw.continuity : {}
  try { canonical(view) } catch (e) { throw bad('view must be JSON-serializable: ' + e.message) }
  return view
}
function contentFromInput(input) {
  if (plainObject(input.view)) return normalizeContentView(input.view)
  if (plainObject(input.content) && VIEW_FIELDS.some((f) => f in input.content)) return normalizeContentView(input.content)
  if (VIEW_FIELDS.some((f) => f in input)) return normalizeContentView(input)
  throw bad('revision content/view is required')
}
function evidenceRefsFromInput(input) {
  const raw = input.evidenceRefIds ?? input.evidence_refs ?? input.evidenceRefs ?? []
  if (!Array.isArray(raw)) throw bad('evidenceRefIds must be an array of evidence ids')
  const out = []; const seen = new Set()
  for (const item of raw) { let id; if (typeof item === 'string') id = item.trim(); else if (plainObject(item) && typeof (item.evidenceId ?? item.id ?? item.evidence_id) === 'string') id = String(item.evidenceId ?? item.id ?? item.evidence_id).trim(); else throw bad('evidenceRefs entries must be evidence ids'); if (!id) throw bad('evidence id must be non-empty'); if (!seen.has(id)) { seen.add(id); out.push(id) } }
  return out
}
const REV_HASH_FIELDS = 'threadId revisionNo parentRevisionId supersedesRevisionId content evidenceRefIds sourceEventIds'.split(' ')
function revisionHashOf({ threadId, revisionNo, parentRevisionId, supersedesRevisionId, content, evidenceRefIds, sourceEventIds }) {
  return hashCanonical({ v: 1, domain: 'engram.work.revision', threadId, revisionNo, parentRevisionId: parentRevisionId ?? null, supersedesRevisionId: supersedesRevisionId ?? null, content, evidenceRefIds, sourceEventIds })
}

export function rowToEvent(row) { return row ? { logSeq: row.log_seq, eventId: row.event_id, threadId: row.thread_id, workspaceKey: row.workspace_key, kind: row.kind, source: row.source, authority: row.authority, actor: row.actor, sourceLogSeq: row.source_log_seq, idempotencyKey: row.idempotency_key, payload: parseJson(row.payload_json, {}), payloadHash: row.payload_hash, requestHash: row.request_hash, occurredAt: row.occurred_at, recordedAt: row.recorded_at } : null }
export function rowToCandidate(row) { if (!row) return null; return { candidateId: row.candidate_id, threadId: row.thread_id, baseRevisionId: row.base_revision_id, baseRevisionNo: row.base_revision_no, baseAsOfSeq: row.base_as_of_seq, candidateHash: row.candidate_hash, content: parseJson(row.content_json, {}), origin: row.origin, authority: row.authority, actor: row.actor, evidenceRefs: parseArray(row.evidence_refs_json), sourceEventIds: parseArray(row.source_event_ids_json), status: row.status, committedRevisionId: row.committed_revision_id, idempotencyKey: row.idempotency_key, createdAt: row.created_at, updatedAt: row.updated_at } }
export function rowToRevision(row) { if (!row) return null; const content = parseJson(row.content_json, {}); return { revisionId: row.revision_id, threadId: row.thread_id, revisionNo: row.revision_no, parentRevisionId: row.parent_revision_id, supersedesRevisionId: row.supersedes_revision_id, supersededByRevisionId: row.superseded_by_revision_id ?? null, origin: row.origin, authority: row.authority, revisionHash: row.revision_hash, asOfSeq: row.as_of_seq, view: content, evidenceRefs: parseArray(row.evidence_refs_json), sourceEventIds: parseArray(row.source_event_ids_json), createdAt: row.created_at, idempotencyKey: row.idempotency_key, candidateId: row.candidate_id } }
export function rowToEvidence(row) { if (!row) return null; return { evidenceId: row.evidence_id, threadId: row.thread_id, kind: row.kind, sourceEventId: row.source_event_id, sourceLogSeq: row.source_log_seq, locator: row.locator, contentHash: row.content_hash, verification: row.verification, verifiedByEventId: row.verified_by_event_id, supersededBy: row.superseded_by, createdAt: row.created_at, updatedAt: row.updated_at } }
export function rowToThread(row) { if (!row) return null; return { threadId: row.thread_id, workspaceKey: row.workspace_key, title: row.title, status: row.status, archivedAt: row.archived_at, revisionNo: row.revision_no, currentRevisionId: row.current_revision_id, origin: row.origin, authority: row.authority, continuity: parseJson(row.continuity_json, {}), sourceEventIds: parseArray(row.source_event_ids_json), lastEventSeq: row.last_event_seq, createdAt: row.created_at, updatedAt: row.updated_at } }
export function rowToDelivery(row) { if (!row) return null; return { deliveryId: row.delivery_id, sessionId: row.session_id, contextEpoch: parseJson(row.context_epoch_value, row.context_epoch), epochReason: row.epoch_reason, scopeKey: row.scope_key, threadId: row.thread_id, revisionId: row.revision_id, revisionNo: row.revision_no, revisionHash: row.revision_hash, kind: row.kind, fingerprint: row.fingerprint, materialId: row.material_id, textSha256: row.text_sha256, state: row.state, preparedAt: row.prepared_at, deliveredAt: row.delivered_at, adoptedAt: row.adopted_at, unknownAt: row.unknown_at, failedAt: row.failed_at, updatedAt: row.updated_at, reason: row.reason, hostMessageId: row.host_message_id, hostRequestId: row.host_request_id, ackRef: row.ack_ref } }
export function rowToBinding(row) { if (!row) return null; return { bindingId: row.binding_id, sessionId: row.session_id, workspaceKey: row.workspace_key, threadId: row.thread_id, status: row.status, active: row.status === 'active', boundAt: row.bound_at, releasedAt: row.released_at, releaseReason: row.release_reason, basis: parseJson(row.basis_json, {}), ruleVersion: row.rule_version, evidenceEventSeqs: parseArray(row.evidence_event_seqs_json), sessionContextSeq: row.session_context_seq, threadRevisionId: row.thread_revision_id, threadRevisionNo: row.thread_revision_no, threadAsOfSeq: row.thread_as_of_seq } }

export function createM2Repository(db, ctx = {}) {
  if (!db || typeof db.prepare !== 'function') throw bad('database connection required')
  const now = ctx.now || Date.now
  const txId = ctx.txId ?? ctx.tx_id ?? null
  const requestId = ctx.requestId ?? ctx.request_id ?? null
  const actor = ctx.actor == null ? 'system' : String(ctx.actor)
  const actorId = ctx.actorId == null ? null : String(ctx.actorId)
  const at = (explicit) => timestampOf(explicit === undefined || explicit === null ? now : explicit)
  const requireThread = (threadId) => { const t = db.prepare('SELECT * FROM work_threads WHERE thread_id=?').get(String(threadId)); if (!t) throw m2Error(M2_CODES.NOT_FOUND, 'thread not found: ' + threadId, { threadId }); return t }
  const requireEvent = (eventId) => { const e = db.prepare('SELECT * FROM work_events WHERE event_id=?').get(String(eventId)); if (!e) throw m2Error(M2_CODES.NOT_FOUND, 'event not found: ' + eventId, { eventId }); return e }
  const requireEvidence = (id) => { const e = db.prepare('SELECT * FROM work_evidence_refs WHERE evidence_id=?').get(String(id)); if (!e) throw m2Error(M2_CODES.NOT_FOUND, 'evidence not found: ' + id, { evidenceId: id }); return e }
  const audit = (fields) => auditRow(db, { at: at(), actorKind: actorId ? 'actor' : 'system', actorId: actorId ?? actor, requestId, txId, ...fields })

  function appendEvent(input = {}) {
    assertPlain(input, 'event input')
    const kind = requireString(input.kind, 'kind')
    const idem = normalizeIdempotencyKey(input.idempotencyKey ?? input.idempotency_key)
    const threadRow = input.threadId == null ? null : requireThread(requireString(input.threadId, 'threadId'))
    let workspaceKey = input.workspaceKey == null && input.workspace_key == null ? null : normalizeWorkspaceKey(input.workspaceKey ?? input.workspace_key)
    if (workspaceKey === null) { if (!threadRow) throw bad('workspaceKey or threadId is required'); workspaceKey = threadRow.workspace_key }
    if (threadRow && threadRow.workspace_key !== workspaceKey) throw bad('event workspaceKey does not match its thread')
    const payload = input.payload === undefined ? {} : input.payload
    if (!plainObject(payload)) throw bad('payload must be a plain object')
    canonical(payload)
    const payloadHash = hashCanonical(payload)
    const source = input.source == null ? 'system' : String(input.source)
    const authority = input.authority == null ? source : String(input.authority)
    const eventActor = input.actor == null ? actor : String(input.actor)
    const eventThreadId = threadRow ? threadRow.thread_id : null
    const requestHash = hashCanonical({ kind, threadId: eventThreadId, workspaceKey, payload })
    if (idem !== null) {
      const existing = db.prepare('SELECT * FROM work_events WHERE idempotency_key=?').get(idem)
      if (existing) { if (existing.request_hash !== requestHash) throw m2Error(M2_CODES.IDEMPOTENCY_CONFLICT, 'idempotencyKey reused with a different event request', { idempotencyKey: idem }); return { event: rowToEvent(existing), idempotent: true } }
    }
    let eventId = input.eventId == null ? 'evt_' + uuid() : requireString(input.eventId, 'eventId')
    const duplicate = db.prepare('SELECT * FROM work_events WHERE event_id=?').get(eventId)
    if (duplicate) { if (duplicate.request_hash === requestHash) return { event: rowToEvent(duplicate), idempotent: true }; throw m2Error(M2_CODES.IDEMPOTENCY_CONFLICT, 'eventId already exists with different content', { eventId }) }
    const recordedAt = at(input.recordedAt ?? input.at)
    const occurredAt = input.occurredAt == null ? recordedAt : at(input.occurredAt)
    const sourceLogSeq = input.sourceLogSeq == null ? null : Number(input.sourceLogSeq)
    if (sourceLogSeq !== null && (!Number.isInteger(sourceLogSeq) || sourceLogSeq < 0)) throw bad('sourceLogSeq must be a non-negative integer')
    let info
    try { info = db.prepare('INSERT INTO work_events(event_id, thread_id, workspace_key, kind, source, authority, actor, source_log_seq, idempotency_key, request_hash, payload_json, payload_hash, occurred_at, recorded_at, tx_id, request_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(eventId, eventThreadId, workspaceKey, kind, source, authority, eventActor, sourceLogSeq, idem, requestHash, canonical(payload), payloadHash, occurredAt, recordedAt, txId, requestId) } catch (e) { if (idem !== null && /UNIQUE/i.test(e.message)) { const ex = db.prepare('SELECT * FROM work_events WHERE idempotency_key=?').get(idem); if (ex && ex.request_hash === requestHash) return { event: rowToEvent(ex), idempotent: true }; throw m2Error(M2_CODES.IDEMPOTENCY_CONFLICT, 'idempotencyKey conflict', { idempotencyKey: idem }) } throw e }
    const logSeq = Number(info.lastInsertRowid)
    if (threadRow) db.prepare('UPDATE work_threads SET last_event_seq=?, updated_at=? WHERE thread_id=?').run(logSeq, recordedAt, eventThreadId)
    const row = db.prepare('SELECT * FROM work_events WHERE log_seq=?').get(logSeq)
    return { event: rowToEvent(row), idempotent: false }
  }

  function createThread(input = {}) {
    assertPlain(input, 'thread input')
    const workspaceKey = normalizeWorkspaceKey(requireString(input.workspaceKey ?? input.workspace_key, 'workspaceKey'))
    const threadId = input.threadId == null ? 'th_' + uuid() : requireString(input.threadId, 'threadId')
    const existing = db.prepare('SELECT * FROM work_threads WHERE thread_id=?').get(threadId)
    if (existing) { if (existing.workspace_key === workspaceKey) return { thread: rowToThread(existing), idempotent: true }; throw m2Error(M2_CODES.CONFLICT, 'threadId already exists in another workspace', { threadId }) }
    const title = input.title == null ? '' : requireString(input.title, 'title', { allowEmpty: true })
    const origin = input.origin == null ? 'user' : String(input.origin)
    const authority = input.authority == null ? 'user' : String(input.authority)
    const continuity = input.continuity == null ? {} : input.continuity
    if (!plainObject(continuity)) throw bad('continuity must be a plain object')
    const sourceEventIds = assertStringArray(input.sourceEventIds ?? input.source_event_ids, 'sourceEventIds')
    const createdAt = at(input.at ?? input.createdAt)
    db.prepare('INSERT INTO work_threads(thread_id, workspace_key, title, status, revision_no, current_revision_id, created_at, updated_at, origin, authority, continuity_json, source_event_ids_json, last_event_seq) VALUES (?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?, 0)').run(threadId, workspaceKey, title, 'open', createdAt, createdAt, origin, authority, canonical(continuity), canonical(sourceEventIds))
    audit({ action: 'm2.thread.create', targetKind: 'work_thread', targetId: threadId, afterHash: hashCanonical({ workspaceKey, title, origin, authority }), detail: { workspaceKey } })
    return { thread: rowToThread(requireThread(threadId)), idempotent: false }
  }

  function getThread(threadId) { return rowToThread(db.prepare('SELECT * FROM work_threads WHERE thread_id=?').get(String(threadId))) }
  function listThreads(filter = {}) {
    const where = []; const params = []
    if (filter.workspaceKey != null) { where.push('workspace_key=?'); params.push(normalizeWorkspaceKey(filter.workspaceKey)) }
    if (filter.status != null) { if (!['open','archived'].includes(filter.status)) throw bad('status must be open or archived'); where.push('status=?'); params.push(filter.status) }
    const rows = db.prepare('SELECT * FROM work_threads' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY updated_at ASC, thread_id ASC').all(...params)
    return rows.map(rowToThread)
  }
  function archiveThread(threadId, { reason = null, at: explicitAt } = {}) {
    const row = requireThread(threadId); const ts = at(explicitAt)
    if (row.status === 'archived') return { thread: rowToThread(row), idempotent: true }
    db.prepare('UPDATE work_threads SET status=?, archived_at=?, updated_at=? WHERE thread_id=?').run('archived', ts, ts, row.thread_id)
    audit({ action: 'm2.thread.archive', targetKind: 'work_thread', targetId: row.thread_id, reason: reason == null ? null : String(reason), beforeHash: hashCanonical({ status: row.status }), afterHash: hashCanonical({ status: 'archived' }), detail: { archivedAt: ts } })
    return { thread: rowToThread(requireThread(threadId)), idempotent: false }
  }

  function addEvidence(input = {}) {
    assertPlain(input, 'evidence input')
    const thread = requireThread(requireString(input.threadId ?? input.thread_id, 'threadId'))
    const kind = requireString(input.kind, 'kind')
    const sourceEventId = requireString(input.sourceEventId ?? input.source_event_id, 'sourceEventId')
    const sourceEvent = requireEvent(sourceEventId)
    if (sourceEvent.thread_id !== thread.thread_id) throw m2Error(M2_CODES.EVIDENCE_INVALID, 'evidence source event does not belong to the thread', { sourceEventId, threadId: thread.thread_id })
    const locator = requireString(input.locator, 'locator')
    let contentHash = input.contentHash ?? input.content_hash ?? null
    if (contentHash !== null) { if (typeof contentHash !== 'string' || !SHA256.test(contentHash)) throw m2Error(M2_CODES.EVIDENCE_INVALID, 'contentHash must be lowercase sha256 hex'); }
    let verification = input.verification == null ? 'claimed' : String(input.verification)
    if (!['verified','claimed','failed','unknown'].includes(verification)) throw m2Error(M2_CODES.EVIDENCE_INVALID, 'invalid verification state')
    const verifiedBy = input.verifiedByEventId ?? input.verified_by_event_id ?? null
    if (verifiedBy !== null) { if (typeof verifiedBy !== 'string') throw bad('verifiedByEventId must be a string'); const v = db.prepare('SELECT * FROM work_events WHERE event_id=?').get(verifiedBy); if (!v || v.thread_id !== thread.thread_id) throw m2Error(M2_CODES.EVIDENCE_UNVERIFIED, 'verifier event does not belong to the thread', { verifiedByEventId: verifiedBy }) }
    let verifierEvent = null
    if (verification === 'verified') {
      if (verifiedBy === null) throw m2Error(M2_CODES.EVIDENCE_UNVERIFIED, 'verified evidence requires a deterministic verifier event', { reason: 'missing-verifier' })
      verifierEvent = db.prepare('SELECT * FROM work_events WHERE event_id=?').get(verifiedBy)
      // Kind alone is never proof (R05): authority, payload success, exit code,
      // test counts and declared artifact bytes are all checked fail-closed.
      const proofProblem = deterministicEvidenceProblem({ sourceEvent, verifierEvent, contentHash })
      if (proofProblem) throw m2Error(M2_CODES.EVIDENCE_UNVERIFIED, 'evidence event does not prove deterministic success: ' + proofProblem, { reason: proofProblem, sourceEventId, verifiedByEventId: verifiedBy })
    }
    const supersedes = input.supersedesEvidenceId ?? input.supersedes_evidence_id ?? null
    if (supersedes !== null) { const old = requireEvidence(supersedes); if (old.thread_id !== thread.thread_id) throw m2Error(M2_CODES.EVIDENCE_INVALID, 'cannot supersede evidence of another thread'); if (old.superseded_by) throw m2Error(M2_CODES.CONFLICT, 'evidence already superseded', { evidenceId: supersedes }) }
    const duplicate = db.prepare('SELECT * FROM work_evidence_refs WHERE thread_id=? AND kind=? AND source_event_id=? AND locator=? AND content_hash IS ? AND verification=? AND superseded_by IS NULL').get(thread.thread_id, kind, sourceEventId, locator, contentHash, verification)
    if (duplicate) return { evidence: rowToEvidence(duplicate), idempotent: true }
    const evidenceId = input.evidenceId == null ? 'ev_' + uuid() : requireString(input.evidenceId, 'evidenceId')
    if (db.prepare('SELECT 1 AS x FROM work_evidence_refs WHERE evidence_id=?').get(evidenceId)) throw m2Error(M2_CODES.CONFLICT, 'evidenceId already exists', { evidenceId })
    const ts = at(input.at)
    db.prepare('INSERT INTO work_evidence_refs(evidence_id, thread_id, kind, source_event_id, source_log_seq, locator, content_hash, verification, verified_by_event_id, superseded_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)').run(evidenceId, thread.thread_id, kind, sourceEventId, sourceEvent.log_seq, locator, contentHash, verification, verifiedBy, ts, ts)
    if (supersedes !== null) db.prepare('UPDATE work_evidence_refs SET superseded_by=?, updated_at=? WHERE evidence_id=? AND superseded_by IS NULL').run(evidenceId, ts, supersedes)
    audit({ action: 'm2.evidence.add', targetKind: 'work_evidence_ref', targetId: evidenceId, afterHash: hashCanonical({ kind, sourceEventId, locator, contentHash, verification }), detail: { threadId: thread.thread_id, supersedes } })
    return { evidence: rowToEvidence(requireEvidence(evidenceId)), idempotent: false }
  }
  const getEvidence = (id) => rowToEvidence(db.prepare('SELECT * FROM work_evidence_refs WHERE evidence_id=?').get(String(id)))
  function listEvidence(threadId) { return db.prepare('SELECT * FROM work_evidence_refs WHERE thread_id=? ORDER BY created_at ASC, evidence_id ASC').all(String(threadId)).map(rowToEvidence) }
  function supersedeEvidence(oldId, newId, { at: explicitAt } = {}) {
    const old = requireEvidence(oldId); const neu = requireEvidence(newId); if (old.thread_id !== neu.thread_id) throw m2Error(M2_CODES.EVIDENCE_INVALID, 'cannot supersede evidence across threads')
    if (old.superseded_by === neu.evidence_id) return { evidence: rowToEvidence(old), idempotent: true }
    if (old.superseded_by) throw m2Error(M2_CODES.CONFLICT, 'evidence already superseded', { evidenceId: old.evidence_id })
    db.prepare('UPDATE work_evidence_refs SET superseded_by=?, updated_at=? WHERE evidence_id=? AND superseded_by IS NULL').run(neu.evidence_id, at(explicitAt), old.evidence_id)
    return { evidence: rowToEvidence(requireEvidence(oldId)), idempotent: false }
  }
  /** Deterministic re-hash of an external artifact; mismatch preserves old history and appends a failed observation. */
  function recheckEvidence(evidenceId, { actualHash, locator, verifyEventId, at: explicitAt } = {}) {
    const old = requireEvidence(evidenceId); if (typeof actualHash !== 'string' || !SHA256.test(actualHash)) throw m2Error(M2_CODES.EVIDENCE_INVALID, 'actualHash must be lowercase sha256 hex')
    // A superseded evidence row can never become current again: its stale successor
    // is already an append-only failed observation.  Re-verification requires a
    // new deterministic fact/evidence row and a new revision that cites it.
    if (old.superseded_by) return { valid: false, stale: true, evidence: rowToEvidence(requireEvidence(old.superseded_by)) }
    if (old.verification === 'verified' && old.content_hash === actualHash) return { valid: true, stale: false, evidence: rowToEvidence(old) }
    const ts = at(explicitAt)
    const checkEvent = appendEvent({ threadId: old.thread_id, kind: 'file_hash', source: 'adapter-verifier', authority: 'deterministic', payload: { evidenceId: old.evidence_id, expected: old.content_hash ?? null, actual: actualHash, matched: false }, occurredAt: ts, eventId: verifyEventId })
    const added = addEvidence({ threadId: old.thread_id, kind: old.kind + '.stale', sourceEventId: checkEvent.event.eventId, locator: locator ?? old.locator, contentHash: actualHash, verification: 'failed', at: ts })
    if (!old.superseded_by) supersedeEvidence(old.evidence_id, added.evidence.evidenceId, { at: ts })
    return { valid: false, stale: true, evidence: added.evidence }
  }

  function proposeRevision(threadId, input = {}) {
    const thread = requireThread(threadId); if (thread.status !== 'open') throw m2Error(M2_CODES.THREAD_ARCHIVED, 'thread is archived', { threadId: thread.thread_id })
    assertPlain(input, 'candidate input')
    const content = contentFromInput(input)
    const evidenceRefIds = evidenceRefsFromInput(input)
    const sourceEventIds = assertStringArray(input.sourceEventIds ?? input.source_event_ids, 'sourceEventIds')
    const origin = input.origin == null ? 'agent' : requireString(input.origin, 'origin')
    const authority = input.authority == null ? 'assistant' : requireString(input.authority, 'authority')
    const idem = normalizeIdempotencyKey(input.idempotencyKey ?? input.idempotency_key)
    const expectedBase = (input.baseRevisionId ?? input.expectedBase) === undefined ? null : (input.baseRevisionId ?? input.expectedBase)
    if (expectedBase !== null && typeof expectedBase !== 'string') throw bad('baseRevisionId must be a string or null')
    const rawExpectedAsOf = input.baseAsOfSeq ?? input.expectedAsOf
    const expectedAsOf = rawExpectedAsOf === undefined || rawExpectedAsOf === null ? null : Number(rawExpectedAsOf)
    if (expectedAsOf !== null && (!Number.isInteger(expectedAsOf) || expectedAsOf < 0)) throw bad('baseAsOfSeq must be a non-negative integer')
    const requestHash = hashCanonical({ v: 1, domain: 'engram.revision.propose', threadId: thread.thread_id, baseRevisionId: expectedBase, baseAsOfSeq: expectedAsOf, content, evidenceRefIds, sourceEventIds, origin, authority })
    if (idem !== null) { const ex = db.prepare('SELECT * FROM work_revision_candidates WHERE thread_id=? AND idempotency_key=?').get(thread.thread_id, idem); if (ex) { if (ex.request_hash !== requestHash) throw m2Error(M2_CODES.IDEMPOTENCY_CONFLICT, 'idempotencyKey reused with different candidate content', { idempotencyKey: idem }); return { candidate: rowToCandidate(ex), idempotent: true } } }
    if (expectedBase !== null && expectedBase !== thread.current_revision_id) throw m2Error(M2_CODES.CANDIDATE_STALE, 'candidate base revision is not current', { expected: expectedBase, current: thread.current_revision_id ?? null })
    if (expectedAsOf !== null && expectedAsOf !== thread.last_event_seq) throw m2Error(M2_CODES.CANDIDATE_STALE, 'candidate base watermark is stale', { baseAsOfSeq: expectedAsOf, currentAsOfSeq: thread.last_event_seq })
    for (const id of [...evidenceRefIds, ...sourceEventIds]) { if (sourceEventIds.includes(id) && evidenceRefIds.includes(id)) continue; if (evidenceRefIds.includes(id)) { const ev = db.prepare('SELECT thread_id FROM work_evidence_refs WHERE evidence_id=?').get(id); if (!ev || ev.thread_id !== thread.thread_id) throw m2Error(M2_CODES.EVIDENCE_INVALID, 'evidence reference not found in this thread: ' + id) } else { const e = db.prepare('SELECT thread_id FROM work_events WHERE event_id=?').get(id); if (!e || (e.thread_id !== null && e.thread_id !== thread.thread_id)) throw m2Error(M2_CODES.EVIDENCE_INVALID, 'source event not found for this thread: ' + id) } }
    const baseRevisionId = thread.current_revision_id; const baseRevisionNo = thread.revision_no; const baseAsOfSeq = thread.last_event_seq
    const candidateHash = hashCanonical({ v: 1, domain: 'engram.revision.candidate', threadId: thread.thread_id, baseRevisionId, baseRevisionNo, baseAsOfSeq, origin, authority, content, evidenceRefIds, sourceEventIds })
    const candidateId = input.candidateId == null ? 'cand_' + uuid() : requireString(input.candidateId, 'candidateId')
    if (db.prepare('SELECT 1 AS x FROM work_revision_candidates WHERE candidate_id=?').get(candidateId)) throw m2Error(M2_CODES.CONFLICT, 'candidateId already exists', { candidateId })
    const ts = at(input.at)
    db.prepare('INSERT INTO work_revision_candidates(candidate_id, thread_id, base_revision_id, base_revision_no, base_as_of_seq, candidate_hash, content_json, origin, authority, actor, evidence_refs_json, source_event_ids_json, status, committed_revision_id, idempotency_key, request_hash, created_at, updated_at, tx_id, request_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)').run(candidateId, thread.thread_id, baseRevisionId, baseRevisionNo, baseAsOfSeq, candidateHash, canonical(content), origin, authority, input.actor == null ? actor : String(input.actor), canonical(evidenceRefIds), canonical(sourceEventIds), 'pending', idem, requestHash, ts, ts, txId, requestId)
    return { candidate: rowToCandidate(db.prepare('SELECT * FROM work_revision_candidates WHERE candidate_id=?').get(candidateId)), idempotent: false }
  }

  function getCandidate(id) { return rowToCandidate(db.prepare('SELECT * FROM work_revision_candidates WHERE candidate_id=?').get(String(id))) }
  function listCandidates(threadId) { return db.prepare('SELECT * FROM work_revision_candidates WHERE thread_id=? ORDER BY created_at ASC, candidate_id ASC').all(String(threadId)).map(rowToCandidate) }
  function rejectCandidate(candidateId, { reason = null, at: explicitAt } = {}) {
    const row = db.prepare('SELECT * FROM work_revision_candidates WHERE candidate_id=?').get(String(candidateId)); if (!row) throw m2Error(M2_CODES.NOT_FOUND, 'candidate not found')
    if (row.status === 'committed') throw m2Error(M2_CODES.CONFLICT, 'committed candidate cannot be rejected')
    if (row.status === 'rejected') return { candidate: rowToCandidate(row), idempotent: true }
    db.prepare('UPDATE work_revision_candidates SET status=?, updated_at=? WHERE candidate_id=? AND status=?').run('rejected', at(explicitAt), row.candidate_id, 'pending')
    audit({ action: 'm2.candidate.reject', targetKind: 'work_revision_candidate', targetId: row.candidate_id, reason: reason == null ? null : String(reason), detail: { threadId: row.thread_id } })
    return { candidate: rowToCandidate(db.prepare('SELECT * FROM work_revision_candidates WHERE candidate_id=?').get(row.candidate_id)), idempotent: false }
  }
  /** Effective non-superseded, deterministic verified evidence referenced by an item. */
  function itemEvidenceRefs(item) { if (typeof item === 'string') return []; if (!plainObject(item)) return []; const raw = item.evidenceRefs ?? item.evidence_refs ?? item.evidenceRefIds ?? item.evidence_ref_ids ?? item.evidenceRef ?? item.evidence_ref; if (raw === undefined || raw === null) return []; const arr = Array.isArray(raw) ? raw : [raw]; return arr.map((v) => typeof v === 'string' ? v : (plainObject(v) ? (v.evidenceId ?? v.id ?? null) : null)).filter((v) => typeof v === 'string' && v.trim() !== '') }
  /** Re-read the durable event pair at commit time; a stored verification flag cannot bypass R05. */
  function verifiedEvidenceProblem(row) {
    if (!row) return 'missing-evidence-row'
    if (row.verification !== 'verified') return 'not-verified'
    if (row.superseded_by !== null) return 'superseded'
    if (row.content_hash !== null && (typeof row.content_hash !== 'string' || !SHA256.test(row.content_hash))) return 'malformed-content-hash'
    const source = db.prepare('SELECT * FROM work_events WHERE event_id=?').get(row.source_event_id)
    if (!source || source.thread_id !== row.thread_id) return 'missing-or-foreign-source-event'
    if (row.verified_by_event_id === null) return 'missing-verifier'
    const verifier = db.prepare('SELECT * FROM work_events WHERE event_id=?').get(row.verified_by_event_id)
    if (!verifier || verifier.thread_id !== row.thread_id) return 'missing-or-foreign-verifier-event'
    return deterministicEvidenceProblem({ sourceEvent: source, verifierEvent: verifier, contentHash: row.content_hash })
  }
  function assertCompletionEvidence(threadId, view, evidenceRefIds) {
    const requireValid = (id) => {
      const row = db.prepare('SELECT * FROM work_evidence_refs WHERE evidence_id=?').get(id)
      let problem = row && row.thread_id === threadId ? verifiedEvidenceProblem(row) : 'missing-or-foreign-evidence'
      if (problem) throw m2Error(M2_CODES.EVIDENCE_UNVERIFIED, 'evidence is not a verified deterministic fact: ' + id + ' (' + problem + ')', { evidenceId: id, reason: problem })
    }
    const requireItem = (label, item) => {
      if (plainObject(item)) {
        // Explicitly unverified claims (claimed/failed/unknown/pending/blocked)
        // are honest non-completions: they may be recorded, but never count as
        // verified done.  Only omitted/affirmative verification needs proof.
        if (typeof item.verification === 'string' && item.verification !== 'verified') return
        if (item.verified === false || item.verify === false) return
        const status = item.status === undefined || item.status === null ? 'completed' : String(item.status).toLowerCase()
        if (DELIVERED_UNVERIFIED_STATUSES.has(status) || status === 'pending_review') return
      }
      const refs = itemEvidenceRefs(item); if (refs.length === 0) throw m2Error(M2_CODES.EVIDENCE_UNVERIFIED, label + ' requires at least one verified EvidenceRef id')
      for (const id of refs) { if (!evidenceRefIds.includes(id)) throw m2Error(M2_CODES.EVIDENCE_UNVERIFIED, label + ' references evidence not attached to this candidate: ' + id); requireValid(id) }
    }
    view.done.forEach((item, i) => requireItem('done[' + i + ']', item)); view.deliverables.forEach((item, i) => requireItem('deliverables[' + i + ']', item))
  }

  function commitRevision(candidateId, options = {}) {
    assertPlain(options, 'commit options')
    const cand = db.prepare('SELECT * FROM work_revision_candidates WHERE candidate_id=?').get(String(candidateId)); if (!cand) throw m2Error(M2_CODES.NOT_FOUND, 'candidate not found', { candidateId })
    const thread = requireThread(cand.thread_id)
    if (cand.status === 'committed') return { revision: rowToRevision(db.prepare('SELECT * FROM work_revisions WHERE revision_id=?').get(cand.committed_revision_id)), candidate: rowToCandidate(cand), idempotent: true }
    if (cand.status === 'rejected') throw m2Error(M2_CODES.CONFLICT, 'candidate was rejected', { candidateId: cand.candidate_id })
    if (thread.status !== 'open') throw m2Error(M2_CODES.THREAD_ARCHIVED, 'thread is archived', { threadId: thread.thread_id })
    const baseMatches = (cand.base_revision_id === null ? null : cand.base_revision_id) === (thread.current_revision_id === null ? null : thread.current_revision_id)
    if (!baseMatches || cand.base_revision_no !== thread.revision_no || cand.base_as_of_seq !== thread.last_event_seq) throw m2Error(M2_CODES.CANDIDATE_STALE, 'candidate base is stale; rebase before committing', { baseRevisionId: cand.base_revision_id ?? null, currentRevisionId: thread.current_revision_id ?? null, baseAsOfSeq: cand.base_as_of_seq, currentAsOfSeq: thread.last_event_seq })
    const content = normalizeContentView(parseJson(cand.content_json, null)); const evidenceRefIds = parseArray(cand.evidence_refs_json); const sourceEventIds = parseArray(cand.source_event_ids_json)
    for (const id of evidenceRefIds) { const ev = requireEvidence(id); if (ev.thread_id !== thread.thread_id) throw m2Error(M2_CODES.EVIDENCE_INVALID, 'candidate evidence belongs to another thread: ' + id); if (ev.verification === 'verified') { const proofProblem = verifiedEvidenceProblem(ev); if (proofProblem) throw m2Error(M2_CODES.EVIDENCE_UNVERIFIED, 'candidate verified evidence no longer proves deterministic success: ' + id + ' (' + proofProblem + ')', { evidenceId: id, reason: proofProblem }) } }
    assertCompletionEvidence(thread.thread_id, content, evidenceRefIds)
    const prevRow = thread.current_revision_id ? db.prepare('SELECT * FROM work_revisions WHERE revision_id=?').get(thread.current_revision_id) : null
    const prevView = prevRow ? parseJson(prevRow.content_json, {}) : null
    const change = classifyChange(prevView, content)
    if (prevRow && change.kind === 'none') throw m2Error(M2_CODES.CONFLICT, 'no semantic change: refusing to create an empty revision', { reason: 'no-semantic-change', threadId: thread.thread_id, baseRevisionId: prevRow.revision_id })
    let supersedes = options.supersedesRevisionId === undefined ? (cand.origin === 'user_correction' ? (thread.current_revision_id ?? null) : null) : options.supersedesRevisionId
    if (supersedes !== null) { if (typeof supersedes !== 'string') throw bad('supersedesRevisionId must be a string'); const target = db.prepare('SELECT * FROM work_revisions WHERE revision_id=?').get(supersedes); if (!target || target.thread_id !== thread.thread_id) throw m2Error(M2_CODES.REVISION_NOT_FOUND, 'superseded revision not found in thread', { revisionId: supersedes }); if (target.superseded_by_revision_id != null) throw m2Error(M2_CODES.CONFLICT, 'superseded revision is already superseded', { reason: 'supersedes-target-already-superseded', revisionId: supersedes, supersededByRevisionId: target.superseded_by_revision_id }) }
    if (cand.origin === 'user_correction' && cand.authority !== 'user') throw bad('user_correction requires user authority')
    const revisionId = options.revisionId == null ? 'rev_' + uuid() : requireString(options.revisionId, 'revisionId')
    if (db.prepare('SELECT 1 AS x FROM work_revisions WHERE revision_id=?').get(revisionId)) throw m2Error(M2_CODES.CONFLICT, 'revisionId already exists', { revisionId })
    const revisionNo = thread.revision_no + 1; const parentRevisionId = thread.current_revision_id ?? null; const asOfSeq = cand.base_as_of_seq
    const revisionHash = revisionHashOf({ threadId: thread.thread_id, revisionNo, parentRevisionId, supersedesRevisionId: supersedes, content, evidenceRefIds, sourceEventIds })
    const ts = at(options.at); const requestHash = hashCanonical({ candidateHash: cand.candidate_hash, threadId: thread.thread_id, revisionNo })
    db.prepare('INSERT INTO work_revisions(revision_id, thread_id, revision_no, parent_revision_id, supersedes_revision_id, superseded_by_revision_id, origin, authority, revision_hash, as_of_seq, content_json, evidence_refs_json, source_event_ids_json, created_at, idempotency_key, candidate_id, request_hash, tx_id, request_id) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(revisionId, thread.thread_id, revisionNo, parentRevisionId, supersedes, cand.origin, cand.authority, revisionHash, asOfSeq, canonical(content), canonical(evidenceRefIds), canonical(sourceEventIds), ts, null, cand.candidate_id, requestHash, txId, requestId)
    if (supersedes !== null) db.prepare('UPDATE work_revisions SET superseded_by_revision_id=? WHERE revision_id=? AND superseded_by_revision_id IS NULL').run(revisionId, supersedes)
    db.prepare('UPDATE work_threads SET revision_no=?, current_revision_id=?, continuity_json=?, updated_at=? WHERE thread_id=?').run(revisionNo, revisionId, canonical(content.continuity), ts, thread.thread_id)
    db.prepare('UPDATE work_revision_candidates SET status=?, committed_revision_id=?, updated_at=? WHERE candidate_id=? AND status=?').run('committed', revisionId, ts, cand.candidate_id, 'pending')
    audit({ action: 'm2.revision.commit', targetKind: 'work_revision', targetId: revisionId, beforeHash: prevRow ? prevRow.revision_hash : null, afterHash: revisionHash, detail: { threadId: thread.thread_id, revisionNo, candidateId: cand.candidate_id, change: change.kind, changedFields: change.changedFields, supersedesRevisionId: supersedes } })
    return { revision: rowToRevision(db.prepare('SELECT * FROM work_revisions WHERE revision_id=?').get(revisionId)), candidate: rowToCandidate(db.prepare('SELECT * FROM work_revision_candidates WHERE candidate_id=?').get(cand.candidate_id)), change, idempotent: false }
  }
  /** Why a completion-claim item is not currently proven; null when every cited id is attached, same-thread and still a valid deterministic fact. */
  function completionEvidenceProblem(threadId, item, attachedEvidenceIds) {
    const refs = [...new Set(itemEvidenceRefs(item))]
    if (refs.length === 0) return { invalidReason: 'missing-evidence', invalidEvidenceRefs: [] }
    const badRefs = []
    for (const id of refs) {
      let reason = null
      if (!attachedEvidenceIds.has(id)) reason = 'evidence-not-attached-to-revision'
      else { const row = db.prepare('SELECT * FROM work_evidence_refs WHERE evidence_id=?').get(id); reason = row && row.thread_id === threadId ? verifiedEvidenceProblem(row) : 'missing-or-foreign-evidence' }
      if (reason) badRefs.push({ evidenceId: id, reason })
    }
    return badRefs.length ? { invalidReason: badRefs[0].reason, invalidEvidenceRefs: badRefs } : null
  }
  /** Effective view for the current revision only. Invalid completion claims are downgraded to pending review with a reason; no stored row is changed. */
  function projectCompletionItems(threadId, items, attachedEvidenceIds) {
    if (!Array.isArray(items)) return []
    return items.map((item) => {
      if (!itemClaimsCompletion(item)) return item
      const invalid = completionEvidenceProblem(threadId, item, attachedEvidenceIds)
      if (!invalid) return item
      const projected = {}
      for (const [k, v] of Object.entries(item)) if (!ITEM_STATUS_KEYS.includes(k)) projected[k] = v
      projected.verification = 'unknown'
      projected.status = 'pending_review'
      projected.invalidReason = invalid.invalidReason
      projected.invalidEvidenceRefs = invalid.invalidEvidenceRefs
      return projected
    })
  }
  const getRevision = (id) => rowToRevision(db.prepare('SELECT * FROM work_revisions WHERE revision_id=?').get(String(id)))
  function listRevisions(threadId) { return db.prepare('SELECT * FROM work_revisions WHERE thread_id=? ORDER BY revision_no ASC').all(String(threadId)).map(rowToRevision) }
  function getWorkView(threadId) {
    const row = requireThread(threadId); const t = rowToThread(row); const rev = row.current_revision_id ? getRevision(row.current_revision_id) : null; const v = rev ? rev.view : { goal: null, constraints: [], plan: [], done: [], decisions: [], deliverables: [], blockers: [], next_steps: [], continuity: {} }
    // Revolutions keep their immutable snapshot (getRevision/listRevisions),
    // while the effective view reflects evidence validity right now.
    const attached = new Set(rev ? rev.evidenceRefs : [])
    const done = rev ? projectCompletionItems(t.threadId, v.done, attached) : []
    const deliverables = rev ? projectCompletionItems(t.threadId, v.deliverables, attached) : []
    return { thread_id: t.threadId, workspace_key: t.workspaceKey, title: t.title, status: t.status, archived_at: t.archivedAt, revision_no: t.revisionNo, revision_id: t.currentRevisionId, revision_hash: rev ? rev.revisionHash : null, as_of_seq: t.lastEventSeq, parent_revision_id: rev ? rev.parentRevisionId : null, supersedes_revision_id: rev ? rev.supersedesRevisionId : null, superseded_by_revision_id: rev ? rev.supersededByRevisionId : null, origin: rev ? rev.origin : t.origin, authority: rev ? rev.authority : t.authority, goal: v.goal, constraints: v.constraints, plan: v.plan, done, decisions: v.decisions, deliverables, blockers: v.blockers, next_steps: v.next_steps, continuity: v.continuity ?? t.continuity, source_event_ids: rev ? rev.sourceEventIds : t.sourceEventIds }
  }
  /** Convenience for first user event + first revision in one transaction. */
  function startThread(input = {}) {
    assertPlain(input, 'startThread input')
    const created = createThread(input)
    if (created.idempotent) return { thread: created.thread, event: null, revision: getRevision(created.thread.currentRevisionId), idempotent: true }
    let ev = null
    if (input.userText !== undefined || input.appendUserEvent === true) { ev = appendEvent({ threadId: created.thread.threadId, kind: input.userEventKind ?? 'user_message', source: 'user', authority: 'user', payload: { text: input.userText == null ? '' : String(input.userText) }, idempotencyKey: input.eventIdempotencyKey ?? null }).event }
    const sourceEventIds = [...created.thread.sourceEventIds]; if (ev && !sourceEventIds.includes(ev.eventId)) sourceEventIds.push(ev.eventId)
    const proposed = proposeRevision(created.thread.threadId, { ...input, sourceEventIds, origin: input.revisionOrigin ?? input.origin ?? 'user', authority: input.revisionAuthority ?? input.authority ?? 'user' })
    if (proposed.idempotent && proposed.candidate.status === 'committed') return { thread: getThread(created.thread.threadId), event: ev, revision: getRevision(proposed.candidate.committedRevisionId), idempotent: true }
    const committed = commitRevision(proposed.candidate.candidateId, { at: input.at })
    return { thread: getThread(created.thread.threadId), event: ev, revision: committed.revision, change: committed.change, idempotent: false }
  }

  function reserveDelivery(input = {}) {
    assertPlain(input, 'delivery reservation input')
    let scope; try { scope = canonicalDeliveryScope({ sessionId: input.sessionId, contextEpoch: input.contextEpoch }) } catch (e) { throw bad(e.message) }
    const revisionId = requireString(input.revisionId, 'revisionId')
    const kind = input.kind == null ? 'full' : String(input.kind); if (!DELIVERY_KINDS.includes(kind)) throw bad('kind must be full or incremental')
    const rev = db.prepare('SELECT * FROM work_revisions WHERE revision_id=?').get(revisionId); if (!rev) throw m2Error(M2_CODES.REVISION_NOT_FOUND, 'revision not found', { revisionId })
    if (input.threadId != null && String(input.threadId) !== rev.thread_id) throw bad('threadId does not match revision')
    const materialId = requireString(input.materialId, 'materialId'); const textSha256 = requireString(input.textSha256, 'textSha256')
    if (!SHA256.test(textSha256)) throw bad('textSha256 must be lowercase sha256 hex')
    const schemaVersion = input.schemaVersion == null ? 1 : input.schemaVersion; if (!Number.isInteger(schemaVersion) || schemaVersion < 1) throw bad('schemaVersion must be a positive integer')
    let key, fingerprint, scopeKey
    try {
      key = deliveryKey({ sessionId: scope.sessionId, contextEpoch: scope.contextEpoch, revisionId, kind })
      fingerprint = deliveryFingerprint({ sessionId: scope.sessionId, contextEpoch: scope.contextEpoch, revisionId, kind, revisionHash: rev.revision_hash, materialId, textSha256, schemaVersion })
    } catch (e) { throw bad(e.message) }
    scopeKey = hashText(canonical({ v: 1, domain: 'engram.delivery.scope', sessionId: scope.sessionId, contextEpoch: scope.contextEpoch }))
    const siblings = db.prepare('SELECT delivery_id, kind, state FROM work_deliveries WHERE scope_key=? AND revision_id=?').all(scopeKey, revisionId)
    let exclusivity; try { exclusivity = checkDeliveryKindExclusivity(kind, siblings) } catch (e) { throw bad(e.message) }
    if (!exclusivity.allowed) throw m2Error(M2_CODES.DELIVERY_KIND_MISMATCH, 'same revision already has a sibling delivery of another kind', { revisionId, existingKind: exclusivity.conflictKind, requestedKind: kind })
    const existing = db.prepare('SELECT * FROM work_deliveries WHERE delivery_id=?').get(key)
    if (existing) {
      if (existing.fingerprint !== fingerprint || existing.material_id !== materialId || existing.text_sha256 !== textSha256 || existing.revision_hash !== rev.revision_hash || existing.kind !== kind) throw m2Error(M2_CODES.DELIVERY_SCOPE_CONFLICT, 'delivery key already bound to different material identity', { deliveryId: key })
      return { delivery: getDelivery(key), created: false, idempotent: true }
    }
    const raw = { type: 'operator.reserve', materialId, textSha256, reasonCode: input.reasonCode ?? 'RESERVE' }
    const normalized = normalizeDeliveryEvent(raw); const decision = decideDeliveryTransition(null, normalized, { expectedMaterialId: materialId, expectedTextSha256: textSha256, expectedDeliveryKey: key, expectedScope: scope })
    if (!decision.allowed) throw m2Error(M2_CODES.DELIVERY_EVIDENCE_INVALID, 'delivery reservation was not accepted by policy', { reason: decision.reason, evidenceReasonCode: normalized.reasonCode })
    const ts = at(input.at ?? input.preparedAt); const epochReason = input.epochReason == null ? null : String(input.epochReason)
    try {
      db.prepare('INSERT INTO work_deliveries(delivery_id, session_id, context_epoch, context_epoch_value, epoch_reason, scope_key, thread_id, revision_id, revision_no, revision_hash, kind, fingerprint, material_id, text_sha256, state, prepared_at, updated_at, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(key, scope.sessionId, String(scope.contextEpoch), canonical(scope.contextEpoch), epochReason, scopeKey, rev.thread_id, rev.revision_id, rev.revision_no, rev.revision_hash, kind, fingerprint, materialId, textSha256, 'prepared', ts, ts, decision.reason)
    } catch (e) { if (/UNIQUE/i.test(e.message)) { const ex = db.prepare('SELECT * FROM work_deliveries WHERE delivery_id=?').get(key); if (ex && ex.fingerprint === fingerprint) return { delivery: getDelivery(key), created: false, idempotent: true }; throw m2Error(M2_CODES.DELIVERY_SCOPE_CONFLICT, 'material or scope conflicts with an existing delivery', { cause: e.message }) } throw e }
    insertAttempt({ deliveryId: key, attemptNo: 1, ts, normalized, fromState: null, toState: 'prepared', reason: decision.reason })
    audit({ action: 'm2.delivery.reserve', targetKind: 'work_delivery', targetId: key, afterHash: fingerprint, detail: { sessionId: scope.sessionId, contextEpoch: scope.contextEpoch, revisionId, kind, materialId, state: 'prepared' } })
    return { delivery: getDelivery(key), created: true, idempotent: false }
  }

  function insertAttempt({ deliveryId, attemptNo, ts, normalized, decision = null, fromState, toState, reason = null }) {
    const hostRef = normalized.hostRef === undefined ? null : canonical(normalized.hostRef)
    db.prepare('INSERT INTO work_delivery_attempts(delivery_id, attempt_no, at, event_type, authority, from_state, to_state, reason, host_ref_json, evidence_json, evidence_hash, digest, tx_id, request_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(deliveryId, attemptNo, ts, normalized.type, normalized.authority ?? null, fromState ?? null, toState, reason ?? normalized.reasonCode ?? (decision ? decision.reason : null), hostRef, canonical(normalized), normalized.digest ?? null, normalized.digest ?? null, txId, requestId)
  }
  function rowToAttempt(row) { return { attemptId: row.attempt_id, deliveryId: row.delivery_id, attemptNo: row.attempt_no, at: row.at, eventType: row.event_type, authority: row.authority, fromState: row.from_state, toState: row.to_state, reason: row.reason, hostRef: row.host_ref_json == null ? null : parseJson(row.host_ref_json, null), evidence: row.evidence_json == null ? null : parseJson(row.evidence_json, null), evidenceHash: row.evidence_hash, digest: row.digest } }
  function getDelivery(deliveryId) {
    const row = db.prepare('SELECT * FROM work_deliveries WHERE delivery_id=?').get(String(deliveryId)); if (!row) return null; const delivery = rowToDelivery(row)
    delivery.attempts = db.prepare('SELECT * FROM work_delivery_attempts WHERE delivery_id=? ORDER BY attempt_no ASC').all(row.delivery_id).map(rowToAttempt)
    return delivery
  }
  function listDeliveries(filter = {}) {
    const where = []; const params = []
    if (filter.sessionId != null) { where.push('session_id=?'); params.push(String(filter.sessionId)) }
    if (filter.revisionId != null) { where.push('revision_id=?'); params.push(String(filter.revisionId)) }
    if (filter.threadId != null) { where.push('thread_id=?'); params.push(String(filter.threadId)) }
    if (filter.state != null) { if (!DELIVERY_STATES.includes(filter.state)) throw bad('invalid delivery state'); where.push('state=?'); params.push(filter.state) }
    if (filter.contextEpoch !== undefined) { if (filter.sessionId == null) throw bad('contextEpoch filter requires sessionId'); let scope; try { scope = canonicalDeliveryScope({ sessionId: filter.sessionId, contextEpoch: filter.contextEpoch }) } catch (e) { throw bad(e.message) } where.push('scope_key=?'); params.push(hashText(canonical({ v: 1, domain: 'engram.delivery.scope', sessionId: scope.sessionId, contextEpoch: scope.contextEpoch }))) }
    const rows = db.prepare('SELECT delivery_id FROM work_deliveries' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY prepared_at ASC, delivery_id ASC').all(...params)
    return { total: rows.length, items: rows.map((r) => getDelivery(r.delivery_id)) }
  }

  function applyDeliveryEvent(deliveryId, rawEvent, options = {}) {
    const row = db.prepare('SELECT * FROM work_deliveries WHERE delivery_id=?').get(String(deliveryId)); if (!row) throw m2Error(M2_CODES.DELIVERY_NOT_FOUND, 'delivery not found', { deliveryId })
    assertPlain(rawEvent, 'delivery event'); assertPlain(options, 'delivery options')
    const merged = { ...rawEvent }
    if (merged.materialId === undefined || merged.materialId === null) merged.materialId = row.material_id
    if (merged.textSha256 === undefined || merged.textSha256 === null) merged.textSha256 = row.text_sha256
    const normalized = normalizeDeliveryEvent(merged)
    if (normalized.verified !== true) throw m2Error(M2_CODES.DELIVERY_EVIDENCE_INVALID, 'delivery evidence is malformed or from an untrusted authority', { reason: normalized.reasonCode, eventType: normalized.type })
    const epoch = parseJson(row.context_epoch_value, row.context_epoch)
    const decision = decideDeliveryTransition(row.state, normalized, { expectedMaterialId: row.material_id, expectedTextSha256: row.text_sha256, expectedScope: { sessionId: row.session_id, contextEpoch: epoch }, expectedDeliveryKey: row.delivery_id, explicitRetry: options.explicitRetry === true, inFlight: options.inFlight === true })
    if (!decision.allowed) throw m2Error(M2_CODES.DELIVERY_INVALID_TRANSITION, 'delivery transition rejected: ' + decision.reason, { reason: decision.reason, fromState: row.state, nextState: decision.nextState, eventType: normalized.type, evidenceReasonCode: normalized.reasonCode })
    const ts = at(options.at); const next = decision.nextState; const t = normalized.type
    const reason = normalized.reasonCode ?? decision.reason ?? null
    let preparedAt = row.prepared_at, deliveredAt = row.delivered_at, adoptedAt = row.adopted_at, unknownAt = row.unknown_at, failedAt = row.failed_at
    let hostMessageId = row.host_message_id, hostRequestId = row.host_request_id, ackRef = row.ack_ref
    if (t === 'operator.explicit_retry') { preparedAt = ts; deliveredAt = null; adoptedAt = null; unknownAt = null; failedAt = null; hostMessageId = null; hostRequestId = null; ackRef = null }
    if (next === 'delivered') deliveredAt = ts; if (next === 'adopted') adoptedAt = ts; if (next === 'unknown') unknownAt = ts; if (next === 'failed') failedAt = ts
    if (normalized.hostRef && typeof normalized.hostRef === 'object' && !Array.isArray(normalized.hostRef)) {
      const hr = normalized.hostRef; if (typeof (hr.messageId ?? hr.message_id) === 'string') hostMessageId = hr.messageId ?? hr.message_id; if (typeof (hr.requestId ?? hr.request_id) === 'string') hostRequestId = hr.requestId ?? hr.request_id; if (typeof hr.ackRef === 'string') ackRef = hr.ackRef; else if (typeof hr.ack_ref === 'string') ackRef = hr.ack_ref; else if (ackRef == null && next !== 'failed') ackRef = canonical(hr)
    }
    const info = db.prepare('UPDATE work_deliveries SET state=?, prepared_at=?, delivered_at=?, adopted_at=?, unknown_at=?, failed_at=?, updated_at=?, reason=?, host_message_id=?, host_request_id=?, ack_ref=? WHERE delivery_id=? AND state=?').run(next, preparedAt, deliveredAt, adoptedAt, unknownAt, failedAt, ts, reason, hostMessageId, hostRequestId, ackRef, row.delivery_id, row.state)
    if (Number(info.changes) !== 1) throw m2Error(M2_CODES.CONFLICT, 'delivery changed concurrently')
    const attemptNo = Number(db.prepare('SELECT COALESCE(MAX(attempt_no),0)+1 AS n FROM work_delivery_attempts WHERE delivery_id=?').get(row.delivery_id).n)
    insertAttempt({ deliveryId: row.delivery_id, attemptNo, ts, normalized, decision, fromState: row.state, toState: next, reason })
    audit({ action: 'm2.delivery.transition', targetKind: 'work_delivery', targetId: row.delivery_id, beforeHash: hashCanonical({ state: row.state }), afterHash: hashCanonical({ state: next }), reason, detail: { eventType: t, attemptNo, authority: normalized.authority, decisionReason: decision.reason } })
    return { delivery: getDelivery(row.delivery_id), decision, event: normalized, idempotent: false }
  }

  function rowToDecision(row) { if (!row) return null; const basis = parseJson(row.basis_json, {}); return { decisionId: row.decision_id, sessionId: row.session_id, workspaceKey: row.workspace_key, threadId: row.thread_id, action: row.action, ruleId: basis.ruleId ?? null, ruleVersion: row.rule_version, candidates: parseJson(row.candidates_json, []), exclusions: parseJson(row.exclusions_json, []), evidenceEventSeqs: parseArray(row.evidence_event_seqs_json), sessionContextSeq: row.session_context_seq, threadRevisionId: row.thread_revision_id, threadRevisionNo: row.thread_revision_no, threadAsOfSeq: row.thread_as_of_seq, reason: row.reason, basis, at: row.at } }
  function evaluateBinding(input = {}) {
    assertPlain(input, 'binding input')
    const workspaceKey = normalizeWorkspaceKey(requireString(input.workspaceKey ?? input.workspace_key, 'workspaceKey'))
    const sessionId = requireString(input.sessionId, 'sessionId')
    const rows = db.prepare("SELECT * FROM work_threads WHERE workspace_key=? AND status='open' ORDER BY thread_id ASC").all(workspaceKey)
    const eligibleOpenThreads = rows.map((row) => {
      const active = db.prepare("SELECT session_id FROM work_bindings WHERE thread_id=? AND status='active'").get(row.thread_id)
      const cont = parseJson(row.continuity_json, {})
      const record = { threadId: row.thread_id, workspaceKey: row.workspace_key, title: row.title, status: row.status, resumable: row.revision_no > 0, hasUnfinishedWork: row.revision_no > 0, exclusiveSessionId: active ? active.session_id : null }
      if (typeof cont.resumeToken === 'string') record.resumeToken = cont.resumeToken; if (Array.isArray(cont.resumeTokens)) record.resumeTokens = cont.resumeTokens
      return record
    })
    const existing = db.prepare("SELECT * FROM work_bindings WHERE session_id=? AND workspace_key=? AND status='active'").get(sessionId, workspaceKey)
    const existingBinding = existing ? { active: true, status: 'active', bindingId: existing.binding_id, threadId: existing.thread_id, workspaceKey: existing.workspace_key, sessionId: existing.session_id } : null
    const decision = decideBinding({ workspaceKey, sessionId, eligibleOpenThreads, existingBinding, currentUserFact: input.currentUserFact, resumeFact: input.resumeFact })
    return { decision, existingBinding: existing ? rowToBinding(existing) : null, binding: decision.action === 'existing' ? rowToBinding(existing) : null, eligibleOpenThreads, evaluatedAt: at(input.at), sessionId, workspaceKey }
  }
  function insertBinding({ existing = null, sessionId, workspaceKey, thread, decision, ruleVersion, basis, evidenceEventSeqs = [], sessionContextSeq = null, at: ts, bindingId = null, reason = null }) {
    // Callers may hand over either the DB row (snake_case) or rowToBinding() (camelCase); all SQL below needs the raw identifiers.
    if (existing) existing = { ...existing, binding_id: existing.binding_id ?? existing.bindingId, thread_id: existing.thread_id ?? existing.threadId }
    if (thread.status === 'archived') throw m2Error(M2_CODES.BINDING_THREAD_ARCHIVED, 'cannot bind an archived thread', { threadId: thread.thread_id })
    const occupied = db.prepare("SELECT binding_id, session_id FROM work_bindings WHERE thread_id=? AND status='active'").get(thread.thread_id)
    if (occupied && (!existing || existing.binding_id !== occupied.binding_id)) throw m2Error(M2_CODES.BINDING_THREAD_BUSY, 'thread is already bound by an active session', { threadId: thread.thread_id, bindingId: occupied.binding_id })
    if (existing && existing.thread_id !== thread.thread_id) {
      const updated = db.prepare("UPDATE work_bindings SET status='released', released_at=?, release_reason=? WHERE binding_id=? AND status='active'").run(ts, reason ?? 'rebound', existing.binding_id)
      if (Number(updated.changes) !== 1) throw m2Error(M2_CODES.CONFLICT, 'binding changed concurrently')
    }
    const id = bindingId ?? 'bind_' + uuid()
    if (db.prepare('SELECT 1 AS x FROM work_bindings WHERE binding_id=?').get(id)) throw m2Error(M2_CODES.CONFLICT, 'bindingId already exists', { bindingId: id })
    const evidenceSeqJson = canonical(Array.isArray(evidenceEventSeqs) ? evidenceEventSeqs : [])
    try { db.prepare('INSERT INTO work_bindings(binding_id, session_id, workspace_key, thread_id, status, bound_at, released_at, release_reason, basis_json, rule_version, evidence_event_seqs_json, session_context_seq, thread_revision_id, thread_revision_no, thread_as_of_seq, tx_id, request_id) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, sessionId, workspaceKey, thread.thread_id, 'active', ts, canonical(basis ?? {}), ruleVersion, evidenceSeqJson, sessionContextSeq, thread.current_revision_id, thread.revision_no, thread.last_event_seq, txId, requestId) } catch (e) { if (/UNIQUE/i.test(e.message)) { const t = db.prepare("SELECT session_id FROM work_bindings WHERE thread_id=? AND status='active'").get(thread.thread_id); if (t && t.session_id !== sessionId) throw m2Error(M2_CODES.BINDING_THREAD_BUSY, 'thread already bound'); throw m2Error(M2_CODES.BINDING_SESSION_BUSY, 'session already has an active binding in this workspace') } throw e }
    const binding = rowToBinding(db.prepare('SELECT * FROM work_bindings WHERE binding_id=?').get(id))
    audit({ action: 'm2.binding.bind', targetKind: 'work_binding', targetId: id, afterHash: hashCanonical({ sessionId, workspaceKey, threadId: thread.thread_id }), detail: { ruleVersion, ruleId: decision.ruleId ?? null, reason: decision.reason ?? reason ?? null, evidence: Array.isArray(decision.evidence) ? decision.evidence : [] } })
    return binding
  }
  function recordDecisionRow({ sessionId, workspaceKey, thread, decision, ruleVersion, evidenceEventSeqs = [], sessionContextSeq = null, reason = null, basis = {}, at: ts, action = null }) {
    const id = 'bdec_' + uuid()
    const decisionEvidence = Array.isArray(decision.evidence) ? decision.evidence.map((e) => ({ ...e })) : []
    const storedBasis = { ...(basis && plainObject(basis) ? basis : {}) }
    if (!Object.prototype.hasOwnProperty.call(storedBasis, 'evidence')) storedBasis.evidence = decisionEvidence
    db.prepare('INSERT INTO work_binding_decisions(decision_id, session_id, workspace_key, thread_id, action, rule_version, candidates_json, exclusions_json, evidence_event_seqs_json, session_context_seq, thread_revision_id, thread_revision_no, thread_as_of_seq, reason, basis_json, at, tx_id, request_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, sessionId, workspaceKey, thread ? thread.thread_id : null, action ?? decision.action, ruleVersion, canonical(decision.candidates ?? []), canonical(decision.excluded ?? []), canonical(Array.isArray(evidenceEventSeqs) ? evidenceEventSeqs : []), sessionContextSeq ?? null, thread ? thread.current_revision_id : null, thread ? thread.revision_no : null, thread ? thread.last_event_seq : null, reason ?? decision.reason ?? null, canonical(storedBasis), ts, txId, requestId)
    return id
  }

  /** Evaluate with the pure bind policy, persist the audit decision, and apply an automatic/existing binding. */
  function applyBindingDecision(input = {}) {
    const evaluated = evaluateBinding(input)
    const decision = evaluated.decision; const ts = at(input.at); const thread = decision.threadId ? db.prepare('SELECT * FROM work_threads WHERE thread_id=?').get(decision.threadId) : null
    const ruleVersion = decision.ruleVersion ?? BIND_RULE_VERSION; const evidenceEventSeqs = Array.isArray(input.evidenceEventSeqs) ? input.evidenceEventSeqs : []
    const basis = { ...(input.basis && plainObject(input.basis) ? input.basis : {}), ruleId: decision.ruleId, decisionReason: decision.reason, evidence: Array.isArray(decision.evidence) ? decision.evidence : [] }; const sessionContextSeq = Number.isInteger(input.sessionContextSeq) ? input.sessionContextSeq : null
    const decisionId = recordDecisionRow({ sessionId: evaluated.sessionId, workspaceKey: evaluated.workspaceKey, thread, decision, ruleVersion, evidenceEventSeqs, sessionContextSeq, basis, at: ts })
    let binding = decision.action === 'existing' ? evaluated.existingBinding : null; let idempotent = true
    if (decision.action === 'bind') { binding = insertBinding({ existing: evaluated.existingBinding, sessionId: evaluated.sessionId, workspaceKey: evaluated.workspaceKey, thread, decision, ruleVersion, basis, evidenceEventSeqs, sessionContextSeq, at: ts, bindingId: input.bindingId ?? null }); idempotent = false }
    return { decision, decisionId, binding, idempotent, sessionId: evaluated.sessionId, workspaceKey: evaluated.workspaceKey }
  }
  /** Explicit ledger selection guarded by a freshly regenerated hard-eligible candidate set. */
  function selectBinding(input = {}) {
    assertPlain(input, 'selection input')
    const workspaceKey = normalizeWorkspaceKey(requireString(input.workspaceKey ?? input.workspace_key, 'workspaceKey')); const sessionId = requireString(input.sessionId, 'sessionId'); const selected = requireString(input.selectedThreadId ?? input.threadId, 'selectedThreadId')
    const currentUserFact = input.currentUserFact === undefined ? { genericContinuation: true } : input.currentUserFact
    const evaluated = evaluateBinding({ workspaceKey, sessionId, currentUserFact, resumeFact: input.resumeFact })
    const freshIds = evaluated.eligibleOpenThreads.filter((t) => t.resumable && t.hasUnfinishedWork && (t.exclusiveSessionId == null || t.exclusiveSessionId === sessionId)).map((t) => t.threadId).sort()
    if (input.candidateThreadIds !== undefined) { if (!Array.isArray(input.candidateThreadIds) || input.candidateThreadIds.length === 0) throw bad('candidateThreadIds must be the non-empty presented candidate list'); const presented = [...new Set(input.candidateThreadIds.map((x) => typeof x === 'string' ? x.trim() : x))].sort(); if (presented.length !== input.candidateThreadIds.length || canonical(presented) !== canonical(freshIds)) throw m2Error(M2_CODES.CONFLICT, 'presented candidates are stale; recompute from a fresh decision', { code: 'stale-candidates', presented, freshIds }) }
    const validated = validateExplicitSelection({ workspaceKey, sessionId, candidateThreadIds: freshIds, selectedThreadId: selected })
    if (!validated.ok) throw m2Error(M2_CODES.CONFLICT, 'explicit selection rejected: ' + validated.reason, { reason: validated.reason, selectedThreadId: selected, freshCandidateIds: freshIds })
    const thread = requireThread(selected); if (thread.status !== 'open') throw m2Error(M2_CODES.BINDING_THREAD_ARCHIVED, 'thread is not open')
    if (thread.workspace_key !== workspaceKey) throw m2Error(M2_CODES.BINDING_WORKSPACE_MISMATCH, 'selected thread is in another workspace')
    const existing = db.prepare("SELECT * FROM work_bindings WHERE session_id=? AND workspace_key=? AND status='active'").get(sessionId, workspaceKey)
    const ts = at(input.at); const evidenceEventSeqs = Array.isArray(input.evidenceEventSeqs) ? input.evidenceEventSeqs : []; const sessionContextSeq = Number.isInteger(input.sessionContextSeq) ? input.sessionContextSeq : null
    const decision = { action: 'explicit_select', threadId: selected, candidates: freshIds.map((threadId) => ({ threadId })), excluded: evaluated.decision.excluded ?? [], ruleId: 'explicit-ledger-selection', reason: 'explicit-selection-of-fresh-hard-eligible-thread', ruleVersion: BIND_RULE_VERSION }
    const basis = { ...(input.basis && plainObject(input.basis) ? input.basis : {}), ruleId: decision.ruleId, decisionReason: decision.reason, selectedFrom: freshIds, validatedBy: 'validateExplicitSelection', evidence: [{ source: 'explicit-ledger-selection', threadId: selected }] }
    if (existing && existing.thread_id === selected) { const decisionId = recordDecisionRow({ sessionId, workspaceKey, thread, decision, ruleVersion: BIND_RULE_VERSION, evidenceEventSeqs, sessionContextSeq, basis, at: ts, action: 'explicit_select' }); return { binding: rowToBinding(existing), decision, decisionId, idempotent: true } }
    const binding = insertBinding({ existing: existing ?? null, sessionId, workspaceKey, thread, decision, ruleVersion: BIND_RULE_VERSION, basis, evidenceEventSeqs, sessionContextSeq, at: ts, bindingId: input.bindingId ?? null, reason: 'explicit-selection' })
    // Project the old row after insertBinding released it: callers need the persisted released state (status/reason/releasedAt), not the pre-transaction snapshot.
    const released = existing ? rowToBinding(db.prepare('SELECT * FROM work_bindings WHERE binding_id=?').get(existing.binding_id)) : null
    const decisionId = recordDecisionRow({ sessionId, workspaceKey, thread, decision, ruleVersion: BIND_RULE_VERSION, evidenceEventSeqs, sessionContextSeq, basis, at: ts, action: 'explicit_select' })
    return { binding, releasedBinding: released, decision, decisionId, idempotent: false }
  }
  function getActiveBinding({ sessionId, workspaceKey } = {}) { const row = db.prepare("SELECT * FROM work_bindings WHERE session_id=? AND workspace_key=? AND status='active'").get(String(sessionId), normalizeWorkspaceKey(String(workspaceKey))); return rowToBinding(row) }
  function getBinding(bindingId) { return rowToBinding(db.prepare('SELECT * FROM work_bindings WHERE binding_id=?').get(String(bindingId))) }
  function listBindings(filter = {}) { const rows = db.prepare('SELECT * FROM work_bindings ORDER BY bound_at ASC, binding_id ASC').all().map(rowToBinding); return rows.filter((b) => (filter.sessionId == null || b.sessionId === filter.sessionId) && (filter.workspaceKey == null || b.workspaceKey === normalizeWorkspaceKey(filter.workspaceKey)) && (filter.threadId == null || b.threadId === filter.threadId) && (filter.status == null || b.status === filter.status)) }
  function releaseBinding(bindingId, { reason = 'released', at: explicitAt } = {}) {
    const row = db.prepare('SELECT * FROM work_bindings WHERE binding_id=?').get(String(bindingId)); if (!row) throw m2Error(M2_CODES.BINDING_NOT_FOUND, 'binding not found', { bindingId }); if (row.status === 'released') return { binding: rowToBinding(row), idempotent: true }
    const ts = at(explicitAt); const info = db.prepare("UPDATE work_bindings SET status='released', released_at=?, release_reason=? WHERE binding_id=? AND status='active'").run(ts, String(reason ?? 'released'), row.binding_id); if (Number(info.changes) !== 1) throw m2Error(M2_CODES.CONFLICT, 'binding changed concurrently')
    audit({ action: 'm2.binding.release', targetKind: 'work_binding', targetId: row.binding_id, reason: String(reason ?? 'released'), beforeHash: hashCanonical({ status: 'active' }), afterHash: hashCanonical({ status: 'released' }), detail: { threadId: row.thread_id } })
    return { binding: rowToBinding(db.prepare('SELECT * FROM work_bindings WHERE binding_id=?').get(row.binding_id)), idempotent: false }
  }
  function listBindingDecisions(filter = {}) { const rows = db.prepare('SELECT * FROM work_binding_decisions ORDER BY at ASC, decision_id ASC').all().map(rowToDecision); return rows.filter((d) => (filter.sessionId == null || d.sessionId === filter.sessionId) && (filter.workspaceKey == null || d.workspaceKey === normalizeWorkspaceKey(filter.workspaceKey)) && (filter.threadId == null || d.threadId === filter.threadId)) }
  /** Reconcile an existing (often unknown) delivery using new host evidence; never sends anything. */
  function reconcileDelivery(deliveryId, event, options = {}) { return applyDeliveryEvent(deliveryId, event, { ...options, explicitRetry: false }) }
  /** Explicit operator retry: only failed -> prepared, same delivery_id, new contiguous attempt. */
  function retryDelivery(deliveryId, { at: explicitAt, reasonCode = 'OPERATOR_EXPLICIT_RETRY' } = {}) {
    const row = db.prepare('SELECT * FROM work_deliveries WHERE delivery_id=?').get(String(deliveryId)); if (!row) throw m2Error(M2_CODES.DELIVERY_NOT_FOUND, 'delivery not found', { deliveryId })
    return applyDeliveryEvent(row.delivery_id, { type: 'operator.explicit_retry', authority: 'operator-control', materialId: row.material_id, textSha256: row.text_sha256, reasonCode }, { explicitRetry: true, at: explicitAt })
  }

  return { appendEvent, getEvent: (id) => rowToEvent(db.prepare('SELECT * FROM work_events WHERE event_id=?').get(String(id))), listEvents: (threadId) => db.prepare('SELECT * FROM work_events WHERE thread_id=? ORDER BY log_seq ASC').all(String(threadId)).map(rowToEvent), createThread, getThread, listThreads, archiveThread, startThread, getWorkView, addEvidence, getEvidence, listEvidence, supersedeEvidence, recheckEvidence, proposeRevision, getCandidate, listCandidates, rejectCandidate, commitRevision, getRevision, listRevisions, reserveDelivery, getDelivery, listDeliveries, applyDeliveryEvent, reconcileDelivery, retryDelivery, evaluateBinding, applyBindingDecision, selectBinding, getActiveBinding, getBinding, getBindingById: getBinding, listBindings, releaseBinding, listBindingDecisions }
}

export function createM2ReadRepository(db, ctx = {}) {
  const repo = createM2Repository(db, { ...ctx, actor: 'read', actorId: null })
  return { getThread: repo.getThread, listThreads: repo.listThreads, getWorkView: repo.getWorkView, getEvent: repo.getEvent, listEvents: repo.listEvents, getEvidence: repo.getEvidence, listEvidence: repo.listEvidence, getCandidate: repo.getCandidate, listCandidates: repo.listCandidates, getRevision: repo.getRevision, listRevisions: repo.listRevisions, getDelivery: repo.getDelivery, listDeliveries: repo.listDeliveries, getActiveBinding: repo.getActiveBinding, getBinding: repo.getBinding, listBindings: repo.listBindings, listBindingDecisions: repo.listBindingDecisions, evaluateBinding: (input) => { const result = repo.evaluateBinding(input); return { decision: result.decision, existingBinding: result.existingBinding, binding: null, eligibleOpenThreads: result.eligibleOpenThreads, evaluatedAt: result.evaluatedAt, sessionId: result.sessionId, workspaceKey: result.workspaceKey } } }
}
