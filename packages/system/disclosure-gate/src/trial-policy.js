// M7.2c2 pure candidate trial observation policy (experience-trial-v1).
// Trial is observation only: candidates stay candidate and are never activation authority.
export const EXPERIENCE_TRIAL_POLICY_VERSION = 'experience-trial-v1';
export const EXPERIENCE_TRIAL_DEFAULTS = Object.freeze({ maxRefs: 1, maxChars: 240, maxCardsPerEpoch: 2 });
export const EXPERIENCE_TRIAL_CAPS = Object.freeze({ maxRefs: 3, maxChars: 600, maxCardsPerEpoch: 10 });
export const EXPERIENCE_TRIAL_NOTICE = 'Unverified experience candidates under observation (trial only; not active, not yet verified):';

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}

export function normalizeExperienceTrialOptions(input) {
  if (input === undefined) return EXPERIENCE_TRIAL_DEFAULTS;
  if (!isPlainObject(input)) throw new TypeError('trial options must be a plain object');
  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(EXPERIENCE_TRIAL_DEFAULTS, key)) throw new TypeError('unknown trial option: ' + key);
  }
  const out = {};
  for (const key of Object.keys(EXPERIENCE_TRIAL_DEFAULTS)) {
    const value = input[key] === undefined ? EXPERIENCE_TRIAL_DEFAULTS[key] : input[key];
    if (!Number.isSafeInteger(value) || value < 1 || value > EXPERIENCE_TRIAL_CAPS[key]) throw new TypeError('trial.' + key + ' must be an integer 1..' + EXPERIENCE_TRIAL_CAPS[key]);
    out[key] = value;
  }
  return deepFreeze(out);
}

function resolvedContradiction(item) {
  if (!isPlainObject(item)) return false;
  return item.resolved === true || item.resolution === 'resolved' || item.status === 'resolved' || item.status === 'withdrawn' || typeof item.resolvedAt === 'string';
}

// experienceTrialEligibility({node, evidence, contradictions}) -> frozen {eligible, reasons, ...}
export function experienceTrialEligibility(input) {
  if (!isPlainObject(input)) throw new TypeError('experienceTrialEligibility input must be a plain object');
  const node = isPlainObject(input.node) ? input.node : {};
  const evidence = Array.isArray(input.evidence) ? input.evidence : [];
  const contradictions = [];
  for (const item of evidence) if (isPlainObject(item) && item.stance === 'contradicts') contradictions.push(item);
  if (Array.isArray(input.contradictions)) for (const item of input.contradictions) contradictions.push(item);
  const unresolved = contradictions.filter((item) => !resolvedContradiction(item));
  const supports = new Set();
  for (const item of evidence) {
    if (!isPlainObject(item)) continue;
    if (item.stance !== undefined && item.stance !== 'supports') continue;
    const key = item.independenceKey ?? item.independence_key ?? item.sourceId ?? item.source_id;
    if (text(key)) supports.add(key);
  }
  const reasons = [];
  const data = isPlainObject(node.data) ? node.data : {};
  if (node.state !== 'candidate') reasons.push('not-candidate');
  if (!text(data.text)) reasons.push('missing-text');
  if (!text(data.scope)) reasons.push('missing-scope');
  if (!(Array.isArray(data.conditions) && data.conditions.filter((item) => text(item)).length > 0)) reasons.push('missing-conditions');
  if (supports.size < 1) reasons.push('missing-independent-support');
  if (unresolved.length > 0) reasons.push('unresolved-contradictions');
  return deepFreeze({
    policyVersion: EXPERIENCE_TRIAL_POLICY_VERSION,
    eligible: reasons.length === 0, reasons,
    stage: 'trial', authoritative: false,
    independentSupports: supports.size, unresolvedContradictions: unresolved.length,
  });
}
