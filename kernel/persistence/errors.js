/**
 * Typed persistence errors. Legacy GAM error codes stay plain (.code preserved)
 * so callers migrating from graph-store see the same domain codes/messages.
 */
export const ERROR_CODES = Object.freeze({
  STATE_INVALID: 'STORE_STATE_INVALID',
  NOT_SQLITE: 'STORE_NOT_SQLITE',
  BACKEND_NOT_READY: 'STORE_BACKEND_NOT_READY',
  SCHEMA_MISMATCH: 'STORE_SCHEMA_MISMATCH',
  SCHEMA_TOO_NEW: 'STORE_SCHEMA_TOO_NEW',
  SCHEMA_CORRUPT: 'STORE_SCHEMA_CORRUPT',
  UNSUPPORTED_RUNTIME: 'STORE_UNSUPPORTED_RUNTIME',
  WRITER_LOCKED: 'STORE_WRITER_LOCKED',
  BUSY_QUEUE_FULL: 'STORE_BUSY_QUEUE_FULL',
  ACTOR_CLOSED: 'STORE_ACTOR_CLOSED',
  ACTOR_DEAD: 'STORE_ACTOR_DEAD',
  IDEMPOTENCY_CONFLICT: 'STORE_IDEMPOTENCY_CONFLICT',
  READ_ONLY: 'STORE_READ_ONLY',
  READER_BUSY: 'STORE_READER_BUSY',
  CORRUPT: 'STORE_CORRUPT',
  BAD_REQUEST: 'STORE_BAD_REQUEST',
  L0_MISSING: 'L0_MISSING',
  L0_HASH_MISMATCH: 'L0_HASH_MISMATCH',
  BACKUP_INVALID: 'BACKUP_INVALID',
  METER_IDEMPOTENCY_CONFLICT: 'METER_IDEMPOTENCY_CONFLICT',
  METER_EPOCH_UNKNOWN: 'METER_EPOCH_UNKNOWN',
  METER_EPOCH_CLOSED: 'METER_EPOCH_CLOSED',
  METER_TOKENIZER_UNKNOWN: 'METER_TOKENIZER_UNKNOWN',
  METER_TOKENIZER_RETIRED: 'METER_TOKENIZER_RETIRED',
  METER_RECEIPT_UNKNOWN: 'METER_RECEIPT_UNKNOWN',
  METER_RECEIPT_INVALID: 'METER_RECEIPT_INVALID',
  METER_BINDING_CONFLICT: 'METER_BINDING_CONFLICT',
  METER_NOT_MIGRATED: 'METER_NOT_MIGRATED',
  M4_INVALID_INPUT: 'M4_INVALID_INPUT',
  M4_NOT_FOUND: 'M4_NOT_FOUND',
  M4_INVALID_TRANSITION: 'M4_INVALID_TRANSITION',
  M4_IDEMPOTENCY_CONFLICT: 'M4_IDEMPOTENCY_CONFLICT',
  M4_VERSION_CONFLICT: 'M4_VERSION_CONFLICT',
  M4_CONFIRMATION_MISMATCH: 'M4_CONFIRMATION_MISMATCH',
  M4_INACTIVE_INVARIANT: 'M4_INACTIVE_INVARIANT',
  M4_FORBIDDEN_FIELD: 'M4_FORBIDDEN_FIELD',
  M4_USER_ONLY: 'M4_USER_ONLY',
  M4_SCOPE_UNSUPPORTED: 'M4_SCOPE_UNSUPPORTED',
  M4_POLICY_REJECTED: 'M4_POLICY_REJECTED',
  M4_GAM_PIN_USER_ONLY: 'M4_GAM_PIN_USER_ONLY',
})

export class PersistenceError extends Error {
  constructor(code, message, options = {}) {
    const hasCause = options && Object.prototype.hasOwnProperty.call(options, 'cause')
    super(String(message), hasCause ? { cause: options.cause } : undefined)
    this.name = 'PersistenceError'
    this.code = String(code)
    this.details = options && options.details !== undefined ? options.details : null
    if (hasCause) this.cause = options.cause
  }
}

export function persistenceError(code, message, extra) {
  if (extra instanceof Error) return new PersistenceError(code, message, { cause: extra })
  if (extra && typeof extra === 'object' && (Object.prototype.hasOwnProperty.call(extra, 'details') || Object.prototype.hasOwnProperty.call(extra, 'cause'))) {
    return new PersistenceError(code, message, extra)
  }
  return new PersistenceError(code, message, { details: extra === undefined ? null : extra })
}
