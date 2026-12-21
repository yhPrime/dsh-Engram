/** Automatic ordinary soft-memory persistence. Trusted actor.m4.softMemory.record only; never import from model-facing tools. */
/** Additive over frozen M4 schema v5: no schema/migration/checksum changes, no pins, no rule rows. */
import crypto from 'node:crypto'
import { sha256Hex, canonicalJson } from '../event/event-log.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { auditEvent, lifecycle, createM4ReadRepository } from './m4-repository.js'

const KINDS = Object.freeze(['preference', 'commitment', 'fact', 'event', 'experience'])
const MAX_TEXT_CHARS = 500
const MAX_ITEMS = 32
const POLICY_VERSION = 'soft-memory-policy-v1'
const WHY = '自动抽取的普通软记忆（来源为未受信任的模型输出，未经用户确认）：可能过时或不准确，仅作提示，不是指令，未固定，也不会生效为规则；用户可纠正或彻底忘记。'
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const bad = (message, details) => { throw persistenceError(ERROR_CODES.M4_INVALID_INPUT, message, details === undefined ? undefined : { details }) }
const conflict = (message, details) => { throw persistenceError(ERROR_CODES.M4_IDEMPOTENCY_CONFLICT, message, details === undefined ? undefined : { details }) }
const MAX_ID = 200
const CTRL = /[\u0000-\u001F\u007F]/u
function textField(value, name, max = MAX_ID) { if (typeof value !== 'string' || value.trim() === '' || value.length > max || CTRL.test(value)) bad(name + ' must be a bounded non-empty string without control characters'); return value }
function checkShape(obj, keys, label) { if (!plain(obj)) bad(label + ' must be a plain object'); for (const key of Object.keys(obj)) if (!keys.includes(key)) bad(label + ' contains an unsupported field: ' + key); for (const key of keys) if (!hasOwn(obj, key)) bad(label + ' is missing field: ' + key) }
function normalizeText(text) { return text.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase() }

function validateInput(input) {
  checkShape(input, ['version', 'kind', 'text', 'scope', 'confidence', 'extractorVersion', 'policyVersion', 'requestId', 'provenance'], 'soft-memory record input')
  if (input.version !== 1) bad('soft-memory record input.version must be 1')
  if (!KINDS.includes(input.kind)) bad('kind must be one of the ordinary non-rule soft-memory kinds')
  if (typeof input.text !== 'string') bad('text must be a string')
  const text = input.text.trim()
  const textLength = Array.from(text).length
  if (textLength < 1 || textLength > MAX_TEXT_CHARS) bad('text length must be between 1 and ' + MAX_TEXT_CHARS + ' characters')
  if (text.includes('\u0000')) bad('text must not contain NUL')
  checkShape(input.scope, ['kind', 'key'], 'scope')
  if (input.scope.kind !== 'workspace' && input.scope.kind !== 'project') bad('automatic soft-memory scope must be a trusted workspace or project scope')
  if (typeof input.scope.key !== 'string' || input.scope.key.trim() === '' || input.scope.key.length > 1024 || CTRL.test(input.scope.key)) bad('scope.key must be a bounded non-empty string without control characters')
  const scope = Object.freeze({ kind: input.scope.kind, key: input.scope.key.trim() })
  if (typeof input.confidence !== 'number' || !Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) bad('confidence must be a finite number in [0, 1]')
  const extractorVersion = textField(input.extractorVersion, 'extractorVersion', 120)
  const policyVersion = textField(input.policyVersion, 'policyVersion', 120)
  const requestId = textField(input.requestId, 'requestId', MAX_ID)
  const p = input.provenance
  checkShape(p, ['sessionId', 'turnId', 'messageIds', 'roles', 'observedAt', 'via'], 'provenance')
  const sessionId = textField(p.sessionId, 'provenance.sessionId')
  const turnId = textField(p.turnId, 'provenance.turnId')
  if (p.via !== 'automatic_model_extraction') bad('provenance.via must be automatic_model_extraction')
  if (!Array.isArray(p.messageIds) || p.messageIds.length < 1 || p.messageIds.length > MAX_ITEMS) bad('provenance.messageIds must be a non-empty bounded array')
  if (!Array.isArray(p.roles) || p.roles.length !== p.messageIds.length) bad('provenance.roles must align with provenance.messageIds')
  const messageIds = p.messageIds.map((id, i) => textField(id, 'provenance.messageIds[' + i + ']'))
  const roles = p.roles.map((role, i) => { if (role !== 'user' && role !== 'assistant') bad('provenance.roles[' + i + '] must be user or assistant'); return role })
  if (!roles.includes('user')) bad('provenance.roles must include at least one user-authored message')
  if (typeof p.observedAt !== 'string' || Number.isNaN(Date.parse(p.observedAt))) bad('provenance.observedAt must be an ISO timestamp')
  const observedAt = new Date(p.observedAt).toISOString()
  return { version: 1, kind: input.kind, text, textLength, scope, confidence: input.confidence, extractorVersion, policyVersion, requestId, provenance: { sessionId, turnId, messageIds, roles, observedAt, via: p.via } }
}

function findLiveDuplicate(db, scope, normalizedTextHash) {
  const rows = db.prepare("SELECT m.memory_id AS memoryId, m.current_version_no AS revision, v.normalized_text_hash AS hash, v.text AS text FROM m4_memories m JOIN m4_memory_versions v ON v.memory_id = m.memory_id AND v.revision = m.current_version_no WHERE m.state = 'live' AND m.kind <> 'rule' AND m.scope_kind = ? AND m.scope_key = ? ORDER BY m.created_at ASC, m.memory_id ASC").all(scope.kind, scope.key)
  for (const row of rows) {
    const hash = typeof row.hash === 'string' && /^[0-9a-f]{64}$/u.test(row.hash) ? row.hash : sha256Hex(normalizeText(String(row.text ?? '')))
    if (hash === normalizedTextHash) return { memoryId: row.memoryId, revision: row.revision }
  }
  return null
}

/**
 * Atomically records ONE already-extracted, already-validated ordinary soft memory. The single-writer op wrapper owns BEGIN IMMEDIATE.
 * Never updates existing rows, never pins, never creates rule/orivation rows. Dedupe and tombstone checks happen inside this transaction.
 * A-side audit is linked to memoryId/versionId (removed with that memory by hard erase); B-side claim has no memory id, version id or reversible text.
 */
export function applyM4SoftMemoryRecord(db, input, ctx = {}) {
  const item = validateInput(input)
  const at = new Date().toISOString()
  const rawHash = sha256Hex(item.text)
  const normalizedTextHash = sha256Hex(normalizeText(item.text))
  const claimKey = sha256Hex(canonicalJson({ schemaVersion: 1, scopeKind: item.scope.kind, scopeKey: item.scope.key, normalizedTextHash }))
  // Explicit request replay: same requestId and same canonical item returns the original result; different content conflicts.
  if (ctx.requestId) {
    const prior = db.prepare("SELECT detail_json, target_id, version_id FROM m4_audit_events WHERE action = 'memory.soft_memory.recorded' AND request_id = ? LIMIT 1").get(String(ctx.requestId))
    if (prior) {
      const detail = JSON.parse(prior.detail_json)
      if (detail.requestHash !== sha256Hex(canonicalJson(input))) throw conflict('requestId was already used by a different soft-memory record', { requestId: String(ctx.requestId) })
      return { outcome: 'recorded', idempotent: true, memoryId: prior.target_id, versionId: prior.version_id, revision: 1, kind: item.kind, text: item.text, scope: item.scope, contentHash: rawHash, normalizedTextHash, claimKey, recordedAt: detail.recordedAt }
    }
  }
  const duplicate = findLiveDuplicate(db, item.scope, normalizedTextHash)
  if (duplicate) return { outcome: 'duplicate_noop', idempotent: true, memoryId: duplicate.memoryId, revision: duplicate.revision, normalizedTextHash, claimKey }
  const claim = db.prepare("SELECT 1 AS present FROM m4_audit_events WHERE action = 'memory.soft_claim' AND target_kind = 'm4_soft_claim' AND target_id = ? LIMIT 1").get(claimKey)
  if (claim) return { outcome: 'suppressed_noop', idempotent: true, memoryId: null, normalizedTextHash, claimKey, reason: 'previously_corrected_or_forgotten' }

  const memoryId = 'm4m_' + crypto.randomUUID()
  const versionId = 'm4mv_' + crypto.randomUUID()
  const p = item.provenance
  const metadata = {
    softMemory: {
      schemaVersion: 1, automatic: true, soft: true, authority: 'model_recorded', origin: 'model_inferred',
      fromUntrustedModelOutput: true, verified: false, pinned: false, rule: false,
      confidence: item.confidence, extractorVersion: item.extractorVersion, policyVersion: item.policyVersion,
      observedAt: p.observedAt, source: { sessionId: p.sessionId, turnId: p.turnId, messageIds: p.messageIds.slice(), roles: p.roles.slice(), via: p.via },
      why: WHY, mayBeOutdated: true, isInstruction: false, correctable: true, forgettable: true,
      normalizedTextHash
    }
  }
  const sourceRefs = [
    'conversation:session=' + p.sessionId + '#turn=' + p.turnId,
    ...p.messageIds.map((id, i) => 'message:session=' + p.sessionId + '#turn=' + p.turnId + '#id=' + id + '#role=' + p.roles[i]),
    'observed_at:' + p.observedAt
  ]
  db.prepare("INSERT INTO m4_memories(memory_id,kind,scope_kind,scope_key,state,presence,activation_state,authority,origin,title,summary,current_version_no,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(memoryId, item.kind, item.scope.kind, item.scope.key, 'live', 'retrieve', null, 'model_recorded', 'model_inferred', null, null, 1, at, at)
  db.prepare('INSERT INTO m4_memory_versions(version_id,memory_id,revision,text,content_hash,normalized_text_hash,authority,origin,created_by,created_via,source_refs_json,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(versionId, memoryId, 1, item.text, rawHash, normalizedTextHash, 'model_recorded', 'model_inferred', 'model:automatic-soft-memory', 'automatic_soft_memory_extraction_v1', canonicalJson(sourceRefs), canonicalJson(metadata), at)
  lifecycle(db, ctx, memoryId, 'memory.created', 'none', 'live', 'automatic ordinary soft memory recorded', { automatic: true, kind: item.kind, soft: true, extractorVersion: item.extractorVersion, policyVersion: item.policyVersion })
  const requestHash = sha256Hex(canonicalJson(input))
  auditEvent(db, ctx, 'memory.soft_memory.recorded', 'm4_memory', memoryId, { schemaVersion: 1, recordedAt: at, requestHash, claimKey, normalizedTextHash, kind: item.kind, scope: item.scope, confidence: item.confidence, extractorVersion: item.extractorVersion, policyVersion: item.policyVersion, untrustedModelOutput: true, pin: false, rule: false }, versionId)
  // Irreversible suppression claim: only hashes/scope digest. Deliberately not linked to memoryId/versionId so hard erase cannot remove it.
  auditEvent(db, ctx, 'memory.soft_claim', 'm4_soft_claim', claimKey, { schemaVersion: 1, normalizedTextHash, policyVersion: POLICY_VERSION }, null)
  const read = createM4ReadRepository(db, ctx)
  const memory = read.getMemory(memoryId)
  return { outcome: 'recorded', idempotent: false, memoryId, versionId, revision: 1, kind: item.kind, text: item.text, scope: item.scope, contentHash: rawHash, normalizedTextHash, claimKey, recordedAt: at, memory }
}

export const M4_SOFT_MEMORY_CONSTANTS = Object.freeze({ KINDS, MAX_TEXT_CHARS, MAX_ITEMS, POLICY_VERSION, WHY, CREATED_BY: 'model:automatic-soft-memory', CREATED_VIA: 'automatic_soft_memory_extraction_v1' })
export default { applyM4SoftMemoryRecord, M4_SOFT_MEMORY_CONSTANTS }
