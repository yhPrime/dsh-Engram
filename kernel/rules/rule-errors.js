// M4 rule service errors: typed, stable codes shared by the rule service and HTTP/UI adapters.
// This module is pure and has no storage or model dependencies.

export const RULE_SERVICE_ERROR_CODES = Object.freeze({
  INVALID_INPUT: 'M4_INVALID_INPUT',
  NOT_FOUND: 'M4_NOT_FOUND',
  ACTOR_FORBIDDEN: 'M4_ACTOR_FORBIDDEN',
  CONFIRMATION_REQUIRED: 'M4_CONFIRMATION_REQUIRED',
  HASH_MISMATCH: 'M4_HASH_MISMATCH',
  REVIEW_NOT_PASS: 'M4_REVIEW_NOT_PASS',
  REVIEW_STALE: 'M4_REVIEW_STALE',
  REVIEW_SCHEMA: 'M4_REVIEW_SCHEMA',
  REVIEW_FAILED: 'M4_REVIEW_FAILED',
  REVIEW_NOT_RETRYABLE: 'M4_REVIEW_NOT_RETRYABLE',
  REVIEWER_UNAVAILABLE: 'M4_REVIEWER_UNAVAILABLE',
  CONFLICT_UNRESOLVED: 'M4_CONFLICT_UNRESOLVED',
  INVALID_VERDICT: 'M4_INVALID_VERDICT',
  INVALID_CHOICE: 'M4_INVALID_CHOICE',
  TARGET_REQUIRED: 'M4_TARGET_REQUIRED',
  TARGET_NOT_FOUND: 'M4_TARGET_NOT_FOUND',
  TARGET_NOT_ACTIVE: 'M4_TARGET_NOT_ACTIVE',
  RULE_SCOPE_UNSUPPORTED_FOR_RULE: 'M4_RULE_SCOPE_UNSUPPORTED_FOR_RULE',
  RULE_NOT_PENDING: 'M4_RULE_NOT_PENDING',
  RULE_NOT_ACTIVE: 'M4_RULE_NOT_ACTIVE',
  VERSION_CONFLICT: 'M4_VERSION_CONFLICT',
  ACTIVATION_BLOCKED: 'M4_ACTIVATION_BLOCKED',
  ATOMIC_BATCH_UNAVAILABLE: 'M4_ATOMIC_BATCH_UNAVAILABLE',
  STORAGE_ERROR: 'M4_STORAGE_ERROR',
});

const HTTP_STATUS = Object.freeze({
  M4_NOT_FOUND: 404,
  M4_TARGET_NOT_FOUND: 404,
  M4_ACTOR_FORBIDDEN: 403,
  M4_CONFIRMATION_REQUIRED: 400,
  M4_INVALID_INPUT: 400,
  M4_HASH_MISMATCH: 400,
  M4_INVALID_VERDICT: 400,
  M4_INVALID_CHOICE: 400,
  M4_TARGET_REQUIRED: 400,
  M4_RULE_SCOPE_UNSUPPORTED_FOR_RULE: 400,
  M4_VERSION_CONFLICT: 409,
  M4_RULE_NOT_PENDING: 409,
  M4_RULE_NOT_ACTIVE: 409,
  M4_TARGET_NOT_ACTIVE: 409,
  M4_REVIEW_STALE: 409,
  M4_REVIEW_NOT_PASS: 409,
  M4_REVIEW_NOT_RETRYABLE: 409,
  M4_CONFLICT_UNRESOLVED: 409,
  M4_ACTIVATION_BLOCKED: 409,
  M4_REVIEWER_UNAVAILABLE: 503,
  M4_ATOMIC_BATCH_UNAVAILABLE: 503,
  M4_STORAGE_ERROR: 500,
  M4_REVIEW_SCHEMA: 502,
  M4_REVIEW_FAILED: 502,
});

export class RuleServiceError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'RuleServiceError';
    this.code = typeof code === 'string' && code ? code : RULE_SERVICE_ERROR_CODES.STORAGE_ERROR;
    const safeDetails = details && typeof details === 'object' && !Array.isArray(details) ? details : {};
    this.details = Object.freeze({ ...safeDetails });
    const status = HTTP_STATUS[this.code];
    this.status = Number.isInteger(status) ? status : 400;
  }
}

export function isRuleServiceError(error) {
  return error instanceof RuleServiceError || Boolean(error && error.name === 'RuleServiceError' && typeof error.code === 'string');
}

export function toRuleServiceError(error, fallbackCode = RULE_SERVICE_ERROR_CODES.STORAGE_ERROR) {
  if (isRuleServiceError(error)) return error;
  const sourceCode = error && typeof error.code === 'string' ? error.code : '';
  if (sourceCode.startsWith('M4_')) {
    const details = error.details && typeof error.details === 'object' ? { ...error.details } : {};
    delete details.cause;
    return new RuleServiceError(sourceCode, error.message || sourceCode, details);
  }
  const out = new RuleServiceError(fallbackCode, error && error.message ? error.message : String(error), { causeCode: sourceCode || null });
  if (error instanceof Error) out.cause = error;
  return out;
}

export function mapRuleErrorToHttp(error) {
  if (isRuleServiceError(error)) {
    return { status: error.status || 400, code: error.code, message: error.message, details: error.details || {} };
  }
  const sourceCode = error && typeof error.code === 'string' ? error.code : '';
  if (sourceCode.startsWith('M4_')) {
    const mapped = toRuleServiceError(error);
    return { status: mapped.status, code: mapped.code, message: mapped.message, details: mapped.details };
  }
  return { status: 500, code: fallbackInternalCode(), message: error && error.message ? error.message : String(error), details: {} };
}

function fallbackInternalCode() { return RULE_SERVICE_ERROR_CODES.STORAGE_ERROR; }

export function invalid(message, details = {}) { return new RuleServiceError(RULE_SERVICE_ERROR_CODES.INVALID_INPUT, message, details); }
export function forbidden(message = 'this rule operation requires a trusted user action') { return new RuleServiceError(RULE_SERVICE_ERROR_CODES.ACTOR_FORBIDDEN, message); }
export function notFound(message = 'rule not found') { return new RuleServiceError(RULE_SERVICE_ERROR_CODES.NOT_FOUND, message); }

export default { RULE_SERVICE_ERROR_CODES, RuleServiceError, isRuleServiceError, toRuleServiceError, mapRuleErrorToHttp };
