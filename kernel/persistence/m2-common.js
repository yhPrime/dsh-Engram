/** Shared helpers/typed errors for the M2 ledger, delivery and binding domains. */
import crypto from 'node:crypto'
import { canonicalJson, sha256Hex } from '../event/event-log.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { normalizeWorkspaceKey as bindNormalizeWorkspaceKey } from '../continuity/bind.js'

export const M2_CODES = Object.freeze({
  INVALID: 'M2_BAD_REQUEST', NOT_FOUND: 'M2_NOT_FOUND', CONFLICT: 'M2_CONFLICT',
  IDEMPOTENCY_CONFLICT: 'M2_IDEMPOTENCY_CONFLICT', CANDIDATE_STALE: 'M2_CANDIDATE_STALE',
  EVIDENCE_UNVERIFIED: 'M2_EVIDENCE_UNVERIFIED', EVIDENCE_INVALID: 'M2_EVIDENCE_INVALID',
  REVISION_NOT_FOUND: 'M2_REVISION_NOT_FOUND', THREAD_ARCHIVED: 'M2_THREAD_ARCHIVED',
  DELIVERY_NOT_FOUND: 'M2_DELIVERY_NOT_FOUND', DELIVERY_SCOPE_CONFLICT: 'M2_DELIVERY_SCOPE_CONFLICT',
  DELIVERY_INVALID_TRANSITION: 'M2_DELIVERY_INVALID_TRANSITION', DELIVERY_EVIDENCE_INVALID: 'M2_DELIVERY_EVIDENCE_INVALID',
  DELIVERY_KIND_MISMATCH: 'M2_DELIVERY_KIND_MISMATCH',
  BINDING_NOT_FOUND: 'M2_BINDING_NOT_FOUND', BINDING_THREAD_BUSY: 'M2_BINDING_THREAD_BUSY',
  BINDING_SESSION_BUSY: 'M2_BINDING_SESSION_BUSY', BINDING_THREAD_ARCHIVED: 'M2_BINDING_THREAD_ARCHIVED',
  BINDING_WORKSPACE_MISMATCH: 'M2_BINDING_WORKSPACE_MISMATCH', POLICY_UNAVAILABLE: 'M2_POLICY_UNAVAILABLE',
})
export function m2Error(code, message, details) { return persistenceError(code, message, details === undefined ? undefined : { details }) }
export function bad(message, details) { return m2Error(M2_CODES.INVALID, message, details) }
export function plainObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) }
export function requireString(value, name, { allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw bad(name + ' must be a string')
  const trimmed = value.trim()
  if (!allowEmpty && trimmed === '') throw bad(name + ' must be non-empty')
  return allowEmpty ? value : trimmed
}
export function optionalString(value, name) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw bad(name + ' must be a string')
  return value
}
export function timestampOf(now) {
  let value = typeof now === 'function' ? now() : now
  if (value === undefined || value === null) value = Date.now()
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw bad('invalid timestamp source')
  return date.toISOString()
}
export function uuid() { return crypto.randomUUID() }
export function canonical(value) { return canonicalJson(value) }
export function hashCanonical(value) { return sha256Hex(canonicalJson(value)) }
export function hashText(value) { return sha256Hex(value) }
export function parseJson(text, fallback) { if (typeof text !== 'string') return fallback; try { return JSON.parse(text) } catch { return fallback } }
export function assertPlain(value, name) { if (!plainObject(value)) throw bad(name + ' must be a plain object'); return value }
export function assertStringArray(value, name) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw bad(name + ' must be an array')
  const seen = new Set(); const out = []
  for (const item of value) { if (typeof item !== 'string' || item.trim() === '') throw bad(name + ' entries must be non-empty strings'); const v = item.trim(); if (!seen.has(v)) { seen.add(v); out.push(v) } }
  return out
}
export function normalizeWorkspaceKey(value) {
  if (typeof value !== 'string') throw bad('workspaceKey must be a string')
  const key = bindNormalizeWorkspaceKey(value)
  if (key === '') throw bad('workspaceKey must be non-empty')
  return key
}
export function normalizeIdempotencyKey(value) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' && typeof value !== 'number') throw bad('idempotencyKey must be a string')
  const key = String(value).trim(); if (key === '') throw bad('idempotencyKey must be non-empty when supplied'); return key
}
export function auditRow(db, { at, actorKind = 'system', actorId = null, action, targetKind = null, targetId = null, reason = null, requestId = null, txId = null, beforeHash = null, afterHash = null, detail = {} }) {
  const id = 'aud_' + uuid()
  db.prepare('INSERT INTO audit_log(id, ts, change_seq, actor_kind, actor_id, action, target_kind, target_id, reason, request_id, tx_id, before_hash, after_hash, detail_json) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, at, actorKind, actorId, action, targetKind, targetId, reason, requestId, txId, beforeHash, afterHash, canonicalJson(detail && typeof detail === 'object' ? detail : {}))
  return id
}
