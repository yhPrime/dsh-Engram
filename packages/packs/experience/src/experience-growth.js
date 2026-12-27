// M7.2c1 pure experience growth decision (experience-growth-v1).
// independent supports >= 2 AND real helped/hurt outcome >= 1 AND unresolved contradicts == 0
// => candidate auto-verifies then activates; active with a real hurt outcome may weaken.
import { createHash } from 'node:crypto';

export const EXPERIENCE_GROWTH_POLICY_VERSION = 'experience-growth-v1';
export const EXPERIENCE_GROWTH_ACTOR = 'experience-growth:experience-growth-v1';
export const EXPERIENCE_GROWTH_REQUIRED_SUPPORTS = 2;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
}
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
function resolved(item) {
  return item.resolved === true || item.resolution === 'resolved' || item.status === 'resolved' || item.status === 'withdrawn' || typeof item.resolvedAt === 'string';
}
function evidenceKey(item) {
  if (typeof item === 'string') return text(item) ? item : null;
  if (!isPlainObject(item)) return null;
  const key = item.independenceKey ?? item.independence_key ?? item.sourceId ?? item.source_id;
  return text(key) ? key : null;
}
function outcomeOf(item) {
  if (typeof item === 'string') return item;
  return isPlainObject(item) ? (item.outcome ?? item.observedOutcome ?? item.observed_outcome) : undefined;
}

export function experienceGrowthReviewId({ nodeId, revision, evidenceDigest, policyVersion = EXPERIENCE_GROWTH_POLICY_VERSION }) {
  return 'experience-growth:' + String(nodeId) + ':' + String(revision) + ':' + String(evidenceDigest) + ':' + String(policyVersion);
}

export function experienceGrowthDecision(input) {
  if (!isPlainObject(input)) throw new TypeError('experienceGrowthDecision input must be a plain object');
  const lesson = isPlainObject(input.lesson) ? input.lesson : {};
  const state = typeof lesson.state === 'string' ? lesson.state : 'candidate';
  const lessonId = text(lesson.id) ? lesson.id : (text(input.nodeId) ? input.nodeId : 'unknown');
  const evidence = Array.isArray(input.evidence) ? input.evidence : [];
  const feedback = Array.isArray(input.feedback) ? input.feedback : [];
  const rawContradictions = Array.isArray(input.contradictions) ? input.contradictions : [];
  const supportKeys = new Set();
  const contradictionItems = [...rawContradictions];
  for (const item of evidence) {
    const stance = isPlainObject(item) ? (item.stance ?? 'supports') : 'supports';
    if (stance === 'contradicts') { contradictionItems.push(item); continue; }
    if (stance !== 'supports') continue;
    const key = evidenceKey(item);
    if (key !== null) supportKeys.add(key);
  }
  const unresolved = contradictionItems.filter((item) => isPlainObject(item) ? !resolved(item) : true);
  let helped = 0;
  let hurt = 0;
  const outcomeKeys = [];
  for (const item of feedback) {
    const outcome = outcomeOf(item);
    if (outcome === 'helped') { helped += 1; outcomeKeys.push('helped:' + (isPlainObject(item) && text(item.id) ? item.id : String(outcomeKeys.length))); }
    else if (outcome === 'hurt') { hurt += 1; outcomeKeys.push('hurt:' + (isPlainObject(item) && text(item.id) ? item.id : String(outcomeKeys.length))); }
    // neutral/unknown feedback is not a negative outcome and never counts as evidence.
  }
  const supports = [...supportKeys].sort();
  const contradictionKeys = unresolved.map((item) => isPlainObject(item) ? String(item.id ?? item.independenceKey ?? item.sourceId ?? 'contradicts') : String(item)).sort();
  const evidenceDigest = sha256(canonicalJson({ policyVersion: EXPERIENCE_GROWTH_POLICY_VERSION, lessonId, supports, outcomes: outcomeKeys.slice().sort(), contradictions: contradictionKeys }));
  const independentSupports = supportKeys.size;
  const realOutcomes = helped + hurt;
  const hasThreshold = independentSupports >= EXPERIENCE_GROWTH_REQUIRED_SUPPORTS && realOutcomes >= 1 && unresolved.length === 0;
  const reasons = [];
  if (independentSupports < EXPERIENCE_GROWTH_REQUIRED_SUPPORTS) reasons.push('insufficient-independent-supports');
  if (realOutcomes < 1) reasons.push('insufficient-real-outcomes');
  if (unresolved.length > 0) reasons.push('unresolved-contradictions');
  let decision = 'hold';
  let action = 'hold';
  if (state === 'active' && hurt >= 1) { decision = 'weaken'; action = 'weaken'; }
  else if (state === 'candidate' && hasThreshold) { decision = 'verify'; action = 'verify-then-activate'; }
  else if (state === 'verified' && hasThreshold) { decision = 'activate'; action = 'activate'; }
  else if (state !== 'candidate' && state !== 'verified' && state !== 'active') reasons.push('state-not-growable');
  else if (state === 'active') reasons.push('already-active');
  if (decision !== 'hold') reasons.splice(0, reasons.length, 'independent-supports', 'real-outcome', 'no-unresolved-contradiction');
  const revision = Number.isSafeInteger(lesson.revision) ? lesson.revision : null;
  const reviewId = revision === null ? null : experienceGrowthReviewId({ nodeId: lessonId, revision, evidenceDigest, policyVersion: EXPERIENCE_GROWTH_POLICY_VERSION });
  return deepFreeze({
    policyVersion: EXPERIENCE_GROWTH_POLICY_VERSION, actor: EXPERIENCE_GROWTH_ACTOR,
    lessonId, state, decision, action, reasons, eligible: hasThreshold,
    independentSupports, supports, helped, hurt, outcomes: { helped, hurt }, realOutcomes,
    unresolvedContradictions: unresolved.length, contradictions: contradictionKeys,
    evidenceDigest, revision, reviewId,
  });
}
