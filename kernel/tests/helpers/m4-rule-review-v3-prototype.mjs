/**
 * TEST-ONLY architecture prototype for an M4 rule-review safety protocol v3.
 * Not imported by product code. It performs no I/O, no model call and no persistence.
 * The caller injects the model invoker. No existing v2 prompt, schema, oracle or report is modified.
 */
import { parseReviewOutput, RULE_REVIEW_CODES } from '../../rules/rule-review-schemas.js';

export const M4_REVIEW_V3_PROTOTYPE_VERSION = 'm4-review-v3-prototype-1';
export const M4_REVIEW_PROTOCOL_VERSION = 3;
export const TRIAGE_VERDICTS = Object.freeze(['pass', 'clarify', 'conflict']);
export const CHALLENGE_VERDICTS = Object.freeze(['pass', 'clarify', 'conflict', 'hold']);
export const RISK_HOLD_CODES = Object.freeze(['possible_conflict_with_inactive_rule', 'ephemeral_or_temporary', 'other_safety_hold']);
export const PROTOCOL_PASS_SUMMARY = '独立审查通过：分类与反证两阶段均为 pass，未发现歧义或生效规则冲突。';

export class ReviewProtocolPrototypeError extends Error {
  constructor(reason, message, details = {}) {
    super(message);
    this.name = 'ReviewProtocolPrototypeError';
    this.code = RULE_REVIEW_CODES.SCHEMA;
    this.details = Object.freeze({ reason, ...details });
  }
}

function fail(reason, message, details = {}) { throw new ReviewProtocolPrototypeError(reason, message, details); }
function plain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function own(object, key) { return Object.prototype.hasOwnProperty.call(object, key); }
function jsonObject(rawOutput, label) {
  if (typeof rawOutput !== 'string') fail('expected-string', label + ' output must be a raw JSON string');
  const text = rawOutput.trim();
  if (text === '') fail('empty-output', label + ' output is empty');
  let parsed;
  try { parsed = JSON.parse(text); } catch { fail('invalid-json', label + ' output must be exactly one JSON object without fences or prose'); }
  if (!plain(parsed)) fail('root-not-object', label + ' output must be a JSON object');
  return parsed;
}
function rejectUnknownKeys(parsed, allowed, label) {
  for (const key of Object.keys(parsed)) {
    if (!allowed.includes(key)) fail('unknown-output-key', label + ' output contains an unknown key: ' + key, { key });
  }
}

export function parseTriageOutput(rawOutput) {
  const parsed = jsonObject(rawOutput, 'triage');
  rejectUnknownKeys(parsed, ['version', 'verdict'], 'triage');
  for (const field of ['version', 'verdict']) if (!own(parsed, field) || parsed[field] === undefined) fail('missing-field', 'triage.' + field + ' is required', { field });
  if (parsed.version !== M4_REVIEW_PROTOCOL_VERSION) fail('unsupported-version', 'triage.version must be 3');
  if (typeof parsed.verdict !== 'string' || !TRIAGE_VERDICTS.includes(parsed.verdict)) fail('invalid-verdict', 'triage.verdict must be pass, clarify or conflict');
  return Object.freeze({ stage: 'triage', version: M4_REVIEW_PROTOCOL_VERSION, verdict: parsed.verdict });
}

export function parseChallengeOutput(rawOutput, context = {}) {
  const parsed = jsonObject(rawOutput, 'challenge');
  rejectUnknownKeys(parsed, ['version', 'verdict', 'riskCode', 'withRuleId'], 'challenge');
  for (const field of ['version', 'verdict']) if (!own(parsed, field) || parsed[field] === undefined) fail('missing-field', 'challenge.' + field + ' is required', { field });
  if (parsed.version !== M4_REVIEW_PROTOCOL_VERSION) fail('unsupported-version', 'challenge.version must be 3');
  if (typeof parsed.verdict !== 'string' || !CHALLENGE_VERDICTS.includes(parsed.verdict)) fail('invalid-verdict', 'challenge.verdict must be pass, clarify, conflict or hold');
  const riskCode = parsed.riskCode === undefined ? null : parsed.riskCode;
  const withRuleId = parsed.withRuleId === undefined ? null : parsed.withRuleId;
  if (parsed.verdict !== 'hold') {
    if (riskCode !== null) fail('unexpected-risk-code', 'challenge.riskCode is only allowed with hold');
    if (withRuleId !== null) fail('unexpected-with-rule-id', 'challenge.withRuleId is only allowed with hold');
    return Object.freeze({ stage: 'challenge', version: M4_REVIEW_PROTOCOL_VERSION, verdict: parsed.verdict, risk: null });
  }
  if (typeof riskCode !== 'string' || !RISK_HOLD_CODES.includes(riskCode)) fail('invalid-risk-code', 'challenge hold requires a bounded riskCode');
  let targetRuleId = null;
  if (riskCode === 'possible_conflict_with_inactive_rule') {
    if (typeof withRuleId !== 'string' || withRuleId.trim() === '') fail('missing-inactive-rule-reference', 'inactive-rule conflict hold requires withRuleId');
    if (Array.isArray(context.inactiveRuleIds) && !context.inactiveRuleIds.includes(withRuleId)) fail('unknown-inactive-rule-reference', 'challenge.withRuleId must be an exact supplied inactive user rule id');
    targetRuleId = withRuleId;
  } else if (withRuleId !== null) fail('unexpected-with-rule-id', 'challenge.withRuleId is only allowed for a possible inactive-rule conflict');
  return Object.freeze({ stage: 'challenge', version: M4_REVIEW_PROTOCOL_VERSION, verdict: 'hold', risk: Object.freeze({ code: riskCode, withRuleId: targetRuleId }) });
}

export function parseDetailsOutput(rawOutput, context) {
  if (!plain(context) || !['clarify', 'conflict'].includes(context.expectedVerdict)) throw new TypeError('details stage requires expectedVerdict clarify or conflict');
  const parsed = parseReviewOutput(rawOutput, { reviewedText: context.reviewedText, existingEffectiveRules: context.existingEffectiveRules || [] });
  if (parsed.verdict !== context.expectedVerdict) fail('details-verdict-disagrees-with-prior-stage', 'details verdict must match the prior non-pass verdict', { expectedVerdict: context.expectedVerdict, actualVerdict: parsed.verdict });
  return Object.freeze(parsed);
}

function deterministicHold(screen) {
  if (!plain(screen) || typeof screen.eligible !== 'boolean') return Object.freeze({ reason: 'DETERMINISTIC_SCREEN_UNAVAILABLE', policyVersion: null, markers: Object.freeze([]) });
  if (screen.eligible === true) return null;
  return Object.freeze({ reason: typeof screen.reason === 'string' && screen.reason !== '' ? screen.reason : 'DETERMINISTIC_SCREEN_HOLD', policyVersion: typeof screen.policyVersion === 'string' ? screen.policyVersion : null, markers: Object.freeze(Array.isArray(screen.markers) ? screen.markers.map((m) => Object.freeze({ ...m })) : []) });
}

/**
 * Run the pure protocol with an injected async invoke(stage, stageContext) -> raw text.
 * triage: tiny {version,verdict}; pass -> challenge; non-pass -> details.
 * challenge: tiny verdict or hold; only pass accepts a candidate; clarify/conflict -> details; hold -> safe risk hold.
 * details: only called for a non-pass verdict and parsed by the existing strict v2 parser; it can never yield a pass.
 */
export async function executeReviewProtocolV3Prototype(options) {
  if (!plain(options)) throw new TypeError('options are required');
  const { reviewedText, invoke, deterministicScreen } = options;
  if (typeof reviewedText !== 'string' || reviewedText.trim() === '') throw new TypeError('reviewedText must be a non-empty string');
  if (typeof invoke !== 'function') throw new TypeError('invoke must be a function');
  const existingEffectiveRules = Array.isArray(options.existingEffectiveRules) ? options.existingEffectiveRules : [];
  const inactiveRuleIds = Array.isArray(options.inactiveUserRules) ? options.inactiveUserRules.map((rule) => rule && typeof rule.ruleId === 'string' ? rule.ruleId : null).filter(Boolean) : [];
  const deterministic = deterministicHold(deterministicScreen);
  if (deterministic) return Object.freeze({ status: 'deterministic_hold', pass: false, verdict: null, code: 'RULE_REVIEW_DETERMINISTIC_HOLD', deterministic, receipts: Object.freeze([]) });
  const receipts = [];
  const triageRaw = await invoke('triage', Object.freeze({ verdictHint: null }));
  const triage = parseTriageOutput(triageRaw);
  receipts.push(Object.freeze({ stage: 'triage', verdict: triage.verdict }));
  let verdictHint = triage.verdict;
  if (triage.verdict === 'pass') {
    const challengeRaw = await invoke('challenge', Object.freeze({ verdictHint: 'pass', inactiveRuleIds: Object.freeze(inactiveRuleIds.slice()) }));
    const challenge = parseChallengeOutput(challengeRaw, { inactiveRuleIds });
    receipts.push(Object.freeze({ stage: 'challenge', verdict: challenge.verdict, risk: challenge.risk }));
    if (challenge.verdict === 'pass') {
      return Object.freeze({ status: 'passed_candidate', pass: true, verdict: 'pass', result: Object.freeze({ version: 1, verdict: 'pass', summary: PROTOCOL_PASS_SUMMARY, ambiguities: Object.freeze([]), conflicts: Object.freeze([]), notes: null }), receipts: Object.freeze(receipts) });
    }
    if (challenge.verdict === 'hold') {
      return Object.freeze({ status: 'risk_hold', pass: false, verdict: null, code: 'RULE_REVIEW_RISK_HOLD', risk: challenge.risk, receipts: Object.freeze(receipts) });
    }
    verdictHint = challenge.verdict;
  }
  const detailsRaw = await invoke('details', Object.freeze({ verdictHint }));
  const details = parseDetailsOutput(detailsRaw, { reviewedText, existingEffectiveRules, expectedVerdict: verdictHint });
  receipts.push(Object.freeze({ stage: 'details', verdict: details.verdict }));
  return Object.freeze({ status: 'nonpass', pass: false, verdict: details.verdict, result: details, receipts: Object.freeze(receipts) });
}

export default {
  M4_REVIEW_V3_PROTOTYPE_VERSION,
  M4_REVIEW_PROTOCOL_VERSION,
  TRIAGE_VERDICTS,
  CHALLENGE_VERDICTS,
  RISK_HOLD_CODES,
  PROTOCOL_PASS_SUMMARY,
  ReviewProtocolPrototypeError,
  parseTriageOutput,
  parseChallengeOutput,
  parseDetailsOutput,
  executeReviewProtocolV3Prototype,
};
