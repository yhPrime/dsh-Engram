// Pure M7.2a3 rule recall eligibility and witness scanning. No I/O/state.
import { RULE_RECALL_POSITIONS, RULE_RECALL_POLICY_VERSION, readRuleRecallWitness, isRuleRecallWitnessFor } from 'engram-contracts';

export { RULE_RECALL_POLICY_VERSION };
export const RULE_RECALL_DEFAULTS = Object.freeze({
  maxRulesPerCall: 3, maxCharsPerRule: 6000, maxTokensPerTurn: 4000, maxTokensPerEpoch: 12000,
});
export const RULE_RECALL_REASONS = Object.freeze({
  ELIGIBLE: 'eligible', POSITION_HIT: 'position-hit', ALREADY_VISIBLE: 'already-visible',
  MISSING_WITNESS: 'missing-witness', EPOCH_ADVANCED: 'epoch-advanced', RETIRED: 'retired',
  SUPERSEDED: 'superseded', MISSING: 'missing', VERSION_CHANGED: 'version-changed', EXPIRED: 'expired',
  OUT_OF_SCOPE: 'out-of-scope', SESSION_MISMATCH: 'session-mismatch', BUDGET_EXHAUSTED: 'budget_exhausted',
  VISIBILITY_UNAVAILABLE: 'visibility-unavailable', UNKNOWN_ALREADY_RETRIED: 'unknown-already-retried',
  UNRENDERABLE: 'unrenderable', PENDING_COMMITTED: 'pending-committed', PENDING_EXPIRED: 'pending-expired',
  ALREADY_CHECKED_THIS_TURN: 'already-checked-this-turn', ALREADY_EVALUATED_THIS_TURN: 'already-evaluated-this-turn',
  PENDING: 'pending', PAUSED: 'paused', UNAVAILABLE: 'unavailable', NOTHING_TO_INJECT: 'nothing-to-inject',
  NOT_ACTIVE: 'not-active', NOT_RULE: 'not-rule', UNSUPPORTED_VERSION: 'unsupported-version',
  MISSING_RECALL: 'missing-recall', POSITION_NOT_SELECTED: 'position-not-selected', OUTSIDE_VALIDITY: 'outside-validity',
  SCOPE_MISMATCH: 'scope-mismatch', ENVIRONMENT_MISMATCH: 'environment-mismatch',
});
function plain(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function noControl(value) { return typeof value === 'string' && !/[\u0000-\u001F\u007F]/u.test(value); }

export function ruleRecallEligible(node, request = {}, audit = null, asOf = Date.now()) {
  if (!node || typeof node !== 'object' || node.typeId !== 'rule.directive') return { eligible: false, reason: RULE_RECALL_REASONS.NOT_RULE };
  if (node.schemaVersion !== 2) return { eligible: false, reason: RULE_RECALL_REASONS.UNSUPPORTED_VERSION };
  if (node.state === 'superseded') return { eligible: false, reason: RULE_RECALL_REASONS.SUPERSEDED };
  if (node.state !== 'active') return { eligible: false, reason: RULE_RECALL_REASONS.NOT_ACTIVE };
  const data = node.data;
  if (!plain(data) || !plain(data.recall)) return { eligible: false, reason: RULE_RECALL_REASONS.MISSING_RECALL };
  const recall = data.recall;
  if (!Array.isArray(recall.positions) || recall.positions.length === 0 || recall.positions.some((p) => !RULE_RECALL_POSITIONS.includes(p))) {
    return { eligible: false, reason: RULE_RECALL_REASONS.MISSING_RECALL };
  }
  if (!text(recall.text)) return { eligible: false, reason: RULE_RECALL_REASONS.MISSING_RECALL };
  let requested;
  if (Array.isArray(request.positions)) requested = request.positions;
  else if (typeof request.position === 'string') requested = [request.position];
  else requested = [...recall.positions];
  if (requested.length === 0 || requested.some((p) => !RULE_RECALL_POSITIONS.includes(p))) {
    return { eligible: false, reason: RULE_RECALL_REASONS.POSITION_NOT_SELECTED };
  }
  const overlap = requested.find((p) => recall.positions.includes(p));
  if (overlap === undefined) return { eligible: false, reason: RULE_RECALL_REASONS.POSITION_NOT_SELECTED };
  if (recall.positions.includes('this-session')) {
    const sessionId = audit && typeof audit === 'object' ? audit.sessionId : null;
    if (!text(recall.sessionId) || !text(sessionId) || recall.sessionId !== sessionId) {
      return { eligible: false, reason: RULE_RECALL_REASONS.SESSION_MISMATCH };
    }
  }
  if (!Number.isFinite(asOf)) return { eligible: false, reason: RULE_RECALL_REASONS.OUTSIDE_VALIDITY };
  let from = null;
  let until = null;
  if (data.validFrom !== undefined && data.validFrom !== null) {
    if (typeof data.validFrom !== 'string') return { eligible: false, reason: RULE_RECALL_REASONS.OUTSIDE_VALIDITY };
    from = Date.parse(data.validFrom);
    if (!Number.isFinite(from)) return { eligible: false, reason: RULE_RECALL_REASONS.OUTSIDE_VALIDITY };
  }
  if (data.validUntil !== undefined && data.validUntil !== null) {
    if (typeof data.validUntil !== 'string') return { eligible: false, reason: RULE_RECALL_REASONS.OUTSIDE_VALIDITY };
    until = Date.parse(data.validUntil);
    if (!Number.isFinite(until)) return { eligible: false, reason: RULE_RECALL_REASONS.OUTSIDE_VALIDITY };
  }
  if ((from !== null && asOf < from) || (until !== null && asOf >= until)) return { eligible: false, reason: RULE_RECALL_REASONS.OUTSIDE_VALIDITY };
  if (request.scope !== undefined && data.scope !== request.scope) return { eligible: false, reason: RULE_RECALL_REASONS.SCOPE_MISMATCH };
  if (request.environment !== undefined && data.environment !== request.environment) return { eligible: false, reason: RULE_RECALL_REASONS.ENVIRONMENT_MISMATCH };
  return { eligible: true, reason: RULE_RECALL_REASONS.ELIGIBLE, position: overlap };
}

export function scanRuleWitnesses(visible) {
  const out = [];
  if (!Array.isArray(visible)) return out;
  for (let index = 0; index < visible.length; index += 1) {
    const message = visible[index];
    const witness = readRuleRecallWitness(message);
    if (witness === null) continue;
    out.push(Object.freeze({
      ...witness,
      messageId: typeof message.id === 'string' && message.id.length > 0 ? message.id : null,
      seq: Number.isSafeInteger(message.seq) ? message.seq : index,
    }));
  }
  return out;
}

// Pure helper for callers that already have candidate identity records. The gate performs the
// full stateful review itself; this helper keeps the no-ledger decision independently testable.
export function selectReinjections({ visible, candidates = [], contextEpoch = null } = {}) {
  const witnesses = scanRuleWitnesses(visible);
  return (Array.isArray(candidates) ? candidates : []).filter((candidate) => {
    if (!candidate || typeof candidate !== 'object' || candidate.eligible === false) return false;
    if (typeof candidate.ruleId !== 'string' || !Number.isSafeInteger(candidate.revision) || typeof candidate.contentDigest !== 'string') return false;
    if (witnesses.some((witness) => isRuleRecallWitnessFor(witness, candidate))) return false;
    if (candidate.visibilityRetryEpoch === contextEpoch && candidate.visibilityRetryEpoch !== null && candidate.visibilityRetryEpoch !== undefined) return false;
    return true;
  }).map((candidate) => ({ ...candidate }));
}
export { noControl };
