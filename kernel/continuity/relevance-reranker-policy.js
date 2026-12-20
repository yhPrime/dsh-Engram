/**
 * Pure reranker acceptance policy for M3 retrieval experiments.
 *
 * The cross-encoder emits raw UNBOUNDED logits, not probabilities. This module
 * treats them as raw logits only, ranks candidates by raw logit, and abstains
 * unless an explicit frozen, model-specific policy is supplied. It never
 * fabricates a score, falls back to lexical/dense injection, writes storage,
 * executes tools, or changes retrieved rules/continuation cards.
 *
 * A profile is fit on a calibration set by the experiment harness and frozen
 * before the sealed acceptance run. This module itself is label-free.
 */
export const RERANK_POLICY_VERSION = 'm3-reranker-policy-v1';
export const RERANK_POLICY_SCHEMA_VERSION = 1;
export const RERANK_POLICY_CODES = Object.freeze({
  INVALID_PROFILE: 'RERANK_POLICY_INVALID_PROFILE',
  INVALID_CANDIDATES: 'RERANK_POLICY_INVALID_CANDIDATES',
  INVALID_OPTIONS: 'RERANK_POLICY_INVALID_OPTIONS',
});
export class RerankerPolicyError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = 'RerankerPolicyError'; this.code = code; this.details = details; }
}
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
function fail(code, message, details) { throw new RerankerPolicyError(code, message, details); }
export function rawLogitToProbability(rawLogit) {
  if (!finite(rawLogit)) return null;
  if (rawLogit >= 0) { const z = Math.exp(-rawLogit); return 1 / (1 + z); }
  const z = Math.exp(rawLogit); return z / (1 + z);
}
export function validateRerankPolicy(profile) {
  if (!isPlain(profile)) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'reranker policy profile must be a plain object');
  const allowed = new Set(['schemaVersion','policyVersion','profileId','modelKey','scoreSpace','maxSelected','floorLogit','minMargin','secondFloorLogit','secondMinMargin','minDenseCosine','description','fittedFromCalibration']);
  for (const key of Object.keys(profile)) if (!allowed.has(key)) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'unknown profile field: ' + key);
  if (profile.schemaVersion !== RERANK_POLICY_SCHEMA_VERSION) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'unsupported policy schemaVersion');
  if (profile.policyVersion !== RERANK_POLICY_VERSION) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'unsupported policyVersion');
  if (typeof profile.modelKey !== 'string' || profile.modelKey.length === 0) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'modelKey must be a non-empty string');
  if (profile.scoreSpace !== 'raw-logit') fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'scoreSpace must be raw-logit');
  if (![1,2].includes(profile.maxSelected)) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'maxSelected must be 1 or 2');
  if (!finite(profile.floorLogit)) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'floorLogit must be finite');
  if (!finite(profile.minMargin) || profile.minMargin < 0) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'minMargin must be finite and >= 0');
  if (profile.maxSelected === 2) {
    if (!finite(profile.secondFloorLogit)) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'secondFloorLogit is required for maxSelected=2');
    if (!finite(profile.secondMinMargin) || profile.secondMinMargin < 0) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'secondMinMargin must be finite and >= 0 for maxSelected=2');
  } else if ((profile.secondFloorLogit !== undefined && profile.secondFloorLogit !== null) || (profile.secondMinMargin !== undefined && profile.secondMinMargin !== null)) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'second-slot thresholds are only valid with maxSelected=2');
  if (profile.minDenseCosine !== undefined && profile.minDenseCosine !== null && (!finite(profile.minDenseCosine) || profile.minDenseCosine < -1 || profile.minDenseCosine > 1)) fail(RERANK_POLICY_CODES.INVALID_PROFILE, 'minDenseCosine must be null or in [-1,1]');
  return Object.freeze({ schemaVersion: profile.schemaVersion, policyVersion: profile.policyVersion, profileId: typeof profile.profileId === 'string' ? profile.profileId : null, modelKey: profile.modelKey, scoreSpace: 'raw-logit', maxSelected: profile.maxSelected, floorLogit: profile.floorLogit, minMargin: profile.minMargin, secondFloorLogit: profile.maxSelected === 2 ? profile.secondFloorLogit : null, secondMinMargin: profile.maxSelected === 2 ? profile.secondMinMargin : null, minDenseCosine: profile.minDenseCosine ?? null });
}
export function applyRerankerPolicy(candidates, profile, options = {}) {
  if (!Array.isArray(candidates)) fail(RERANK_POLICY_CODES.INVALID_CANDIDATES, 'candidates must be an array');
  if (!isPlain(options)) fail(RERANK_POLICY_CODES.INVALID_OPTIONS, 'options must be a plain object');
  const status = options.rerankStatus ?? 'ok';
  if (typeof status !== 'string') fail(RERANK_POLICY_CODES.INVALID_OPTIONS, 'rerankStatus must be a string');
  const policy = validateRerankPolicy(profile);
  const normalized = candidates.map((candidate, index) => {
    if (!isPlain(candidate)) fail(RERANK_POLICY_CODES.INVALID_CANDIDATES, 'candidate ' + index + ' must be a plain object');
    if (typeof candidate.itemId !== 'string' || candidate.itemId.length === 0) fail(RERANK_POLICY_CODES.INVALID_CANDIDATES, 'candidate ' + index + ' needs non-empty itemId');
    const rawLogit = candidate.rawLogit ?? null;
    const denseCosine = candidate.denseCosine ?? null;
    if (rawLogit !== null && !finite(rawLogit)) fail(RERANK_POLICY_CODES.INVALID_CANDIDATES, 'candidate ' + candidate.itemId + ' rawLogit must be finite when present');
    if (denseCosine !== null && (!finite(denseCosine) || denseCosine < -1 || denseCosine > 1)) fail(RERANK_POLICY_CODES.INVALID_CANDIDATES, 'candidate ' + candidate.itemId + ' denseCosine must be null or in [-1,1]');
    return Object.freeze({ itemId: candidate.itemId, rawLogit: rawLogit === null ? null : rawLogit, denseCosine: denseCosine === null ? null : denseCosine, originalIndex: index });
  });
  const seen = new Set(); for (const c of normalized) { if (seen.has(c.itemId)) fail(RERANK_POLICY_CODES.INVALID_CANDIDATES, 'duplicate itemId: ' + c.itemId); seen.add(c.itemId); }
  const context = Object.freeze({ status, policyModelKey: policy.modelKey, trust: 'untrusted', reason: null });
  const base = { schemaVersion: RERANK_POLICY_SCHEMA_VERSION, version: RERANK_POLICY_VERSION, policy, profileId: policy.profileId, context: { ...context }, selectedIds: [], ranking: [], decisions: [], diagnostics: { candidateCount: normalized.length, validLogitCount: 0, selectedCount: 0, abstainedCount: normalized.length, rejectedCount: 0 } };
  // Trust is explicit: a profile cannot be applied to another model, another
  // score space, or a degraded/unavailable reranker status.
  if (status !== 'ok') return { ...base, context: { status, policyModelKey: policy.modelKey, trust: 'untrusted', reason: 'reranker-not-ok' }, decisions: normalized.map(c => ({ itemId: c.itemId, action: 'abstain', reason: 'reranker-not-ok', rawLogit: c.rawLogit, rank: null })) };
  if (typeof options.modelKey !== 'string' || options.modelKey.length === 0) return { ...base, context: { status, policyModelKey: policy.modelKey, trust: 'untrusted', reason: 'reranker-model-key-missing' }, decisions: normalized.map(c => ({ itemId: c.itemId, action: 'abstain', reason: 'reranker-model-key-missing', rawLogit: c.rawLogit, rank: null })) };
  if (options.modelKey !== policy.modelKey) return { ...base, context: { status, policyModelKey: policy.modelKey, modelKey: options.modelKey, trust: 'untrusted', reason: 'reranker-model-mismatch' }, decisions: normalized.map(c => ({ itemId: c.itemId, action: 'abstain', reason: 'reranker-model-mismatch', rawLogit: c.rawLogit, rank: null })) };
  const reasons = new Map();
  const valid = [];
  for (const c of normalized) {
    if (c.rawLogit === null) reasons.set(c.itemId, 'raw-logit-missing');
    else if (policy.minDenseCosine !== null && (c.denseCosine === null || c.denseCosine < policy.minDenseCosine)) reasons.set(c.itemId, c.denseCosine === null ? 'dense-cosine-missing' : 'below-dense-floor');
    else valid.push(c);
  }
  valid.sort((a,b) => (b.rawLogit - a.rawLogit) || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
  const rankOf = new Map(valid.map((c,i) => [c.itemId, i+1]));
  const decisions = [];
  const rankInfo = [];
  for (const c of valid) rankInfo.push({ itemId: c.itemId, rawLogit: c.rawLogit, probability: rawLogitToProbability(c.rawLogit), rank: rankOf.get(c.itemId), denseCosine: c.denseCosine });
  if (valid.length > 0) {
    const top = valid[0]; const next = valid[1] ?? null; const topMargin = next === null ? Infinity : top.rawLogit - next.rawLogit;
    let topAccepted = false; let topReason = null;
    if (top.rawLogit < policy.floorLogit) topReason = 'below-floor-logit';
    else if (topMargin < policy.minMargin) topReason = 'ambiguous-margin';
    else { topAccepted = true; topReason = 'raw-logit-accepted'; }
    decisions.push({ itemId: top.itemId, action: topAccepted ? 'select' : 'abstain', reason: topReason, rawLogit: top.rawLogit, probability: rawLogitToProbability(top.rawLogit), rank: 1, marginToNext: next === null ? null : topMargin });
    for (let i = 1; i < valid.length; i += 1) {
      const c = valid[i]; let action = 'abstain'; let reason = 'not-selected';
      if (!topAccepted) reason = 'top-not-accepted';
      else if (policy.maxSelected === 1) reason = 'max-selected-reached';
      else if (i === 1) {
        const third = valid[2] ?? null; const margin = third === null ? Infinity : c.rawLogit - third.rawLogit;
        if (c.rawLogit < policy.secondFloorLogit) reason = 'below-second-floor';
        else if (margin < policy.secondMinMargin) reason = 'second-ambiguous-margin';
        else { action = 'select'; reason = 'raw-logit-second-accepted'; }
      } else reason = 'max-selected-reached';
      decisions.push({ itemId: c.itemId, action, reason, rawLogit: c.rawLogit, probability: rawLogitToProbability(c.rawLogit), rank: rankOf.get(c.itemId), marginToNext: valid[i+1] ? c.rawLogit - valid[i+1].rawLogit : null });
    }
  }
  for (const c of normalized) if (reasons.has(c.itemId)) decisions.push({ itemId: c.itemId, action: 'abstain', reason: reasons.get(c.itemId), rawLogit: c.rawLogit, probability: c.rawLogit === null ? null : rawLogitToProbability(c.rawLogit), rank: null });
  // Restore deterministic input order for decisions; ranking stays score order.
  const inputIndex = new Map(normalized.map(c => [c.itemId, c.originalIndex]));
  decisions.sort((a,b) => inputIndex.get(a.itemId) - inputIndex.get(b.itemId));
  const selectedSet = new Set(decisions.filter(d => d.action === 'select').map(d => d.itemId));
  const selectedIds = rankInfo.filter(r => selectedSet.has(r.itemId)).map(r => r.itemId); // rank order, top first
  const diagnostics = { candidateCount: normalized.length, validLogitCount: valid.length, selectedCount: selectedIds.length, acceptedCount: selectedIds.length, abstainedCount: decisions.filter(d => d.action === 'abstain').length, rejectedCount: normalized.length - valid.length, reasonCounts: Object.fromEntries([...new Set(decisions.map(d => d.reason))].sort().map(reason => [reason, decisions.filter(d => d.reason === reason).length])) };
  return { schemaVersion: RERANK_POLICY_SCHEMA_VERSION, version: RERANK_POLICY_VERSION, policy, profileId: policy.profileId, context: { status, policyModelKey: policy.modelKey, modelKey: options.modelKey, trust: 'trusted', reason: null }, selectedIds, ranking: rankInfo, decisions, diagnostics };
}
export default { RERANK_POLICY_VERSION, RERANK_POLICY_SCHEMA_VERSION, RERANK_POLICY_CODES, RerankerPolicyError, rawLogitToProbability, validateRerankPolicy, applyRerankerPolicy };
