/**
 * M3 residual-error guard — standalone, default-off research prototype.
 *
 * Purpose: given an already-made archived reranker-policy result, optionally
 * withhold a single selected slot when its raw dense-cosine evidence is below
 * an absolute support floor. It never selects, re-ranks, injects, edits a
 * policy/profile, or writes storage. It has no production import.
 *
 * The only active check is the extra dense support floor. Raw-margin raising,
 * raw-floor clearance, lexical thresholds and dense-rank heuristics were
 * evaluated on the development captures and rejected because they either
 * sacrificed accepted correct selections or fitted one observed lexical-trap
 * error post hoc. In particular the HL05 lexical-trap error is NOT fixed here.
 *
 * Default is bypass: the policy's selectedIds are returned unchanged without
 * reading candidate evidence. Enabled evaluation is fail-closed and abstains
 * (selectedIds: []) on malformed input, untrusted/inconsistent policy output,
 * missing/invalid dense evidence, or a below-floor dense cosine.
 *
 * The 0.70 default is a development-set (post-hoc) prototype threshold, not a
 * calibrated probability or a validated generalization claim.
 */

export const M3_RELEVANCE_GUARD_VERSION = 'm3-relevance-guard-v0.1'
export const M3_RELEVANCE_GUARD_SCHEMA_VERSION = 1
export const M3_RELEVANCE_GUARD_SUPPORTED_POLICY_VERSION = 'm3-reranker-policy-v1'

/** Development-set prototype threshold; not calibrated or held-out validated. */
export const M3_RELEVANCE_GUARD_DEFAULT_POLICY = Object.freeze({ minDenseCosine: 0.70 })

export const M3_RELEVANCE_GUARD_CODES = Object.freeze({
  INVALID_OPTIONS: 'M3_RELEVANCE_GUARD_INVALID_OPTIONS',
})

export const M3_RELEVANCE_GUARD_ACTIONS = Object.freeze({
  BYPASS: 'bypass',
  PASS: 'pass',
  ABSTAIN: 'abstain',
})

export const M3_RELEVANCE_GUARD_REASONS = Object.freeze({
  DISABLED: 'guard-disabled',
  POLICY_ABSTAINED: 'policy-abstained',
  ACCEPTED: 'dense-support-accepted',
  BELOW_DENSE_SUPPORT_FLOOR: 'below-dense-support-floor',
  DENSE_SUPPORT_UNAVAILABLE: 'dense-support-unavailable',
  INVALID_GUARD_INPUT: 'invalid-guard-input',
  INVALID_POLICY_RESULT: 'invalid-policy-result',
  POLICY_NOT_TRUSTED: 'policy-not-trusted',
  MULTI_SELECTION_UNSUPPORTED: 'multi-selection-unsupported',
  CANDIDATE_EVIDENCE_MISSING: 'candidate-evidence-missing',
  CANDIDATE_EVIDENCE_AMBIGUOUS: 'candidate-evidence-ambiguous',
  POLICY_FEATURE_MISMATCH: 'policy-feature-mismatch',
})

export class M3RelevanceGuardError extends Error {
  constructor(code, message, details = {}) {
    super(message || code)
    this.name = 'M3RelevanceGuardError'
    this.code = code
    this.details = details
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isNonEmptyString = (value) => typeof value === 'string' && value.length > 0
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)
const isUniqueIdList = (value) => Array.isArray(value) && value.every(isNonEmptyString) && new Set(value).size === value.length

function freezeResult(result) {
  for (const decision of result.decisions) {
    if (decision.evidence) Object.freeze(decision.evidence)
    Object.freeze(decision)
  }
  Object.freeze(result.policySelectedIds)
  Object.freeze(result.selectedIds)
  Object.freeze(result.decisions)
  Object.freeze(result.diagnostics)
  Object.freeze(result.policy)
  return Object.freeze(result)
}

function resolveOptions(options) {
  if (!isRecord(options)) {
    throw new M3RelevanceGuardError(M3_RELEVANCE_GUARD_CODES.INVALID_OPTIONS, 'guard options must be a plain object')
  }
  const keys = Object.keys(options)
  for (const key of keys) {
    if (key !== 'enabled' && key !== 'minDenseCosine') {
      throw new M3RelevanceGuardError(M3_RELEVANCE_GUARD_CODES.INVALID_OPTIONS, 'unknown guard option: ' + key, { option: key })
    }
  }
  const enabled = options.enabled === undefined ? false : options.enabled
  if (typeof enabled !== 'boolean') {
    throw new M3RelevanceGuardError(M3_RELEVANCE_GUARD_CODES.INVALID_OPTIONS, 'enabled must be a boolean when supplied')
  }
  const minDenseCosine = options.minDenseCosine === undefined ? M3_RELEVANCE_GUARD_DEFAULT_POLICY.minDenseCosine : options.minDenseCosine
  if (!isFiniteNumber(minDenseCosine) || minDenseCosine < -1 || minDenseCosine > 1) {
    throw new M3RelevanceGuardError(M3_RELEVANCE_GUARD_CODES.INVALID_OPTIONS, 'minDenseCosine must be a finite number in [-1, 1]')
  }
  return Object.freeze({ enabled, minDenseCosine })
}

function buildResult(policy, fields) {
  const policySelectedIds = fields.policySelectedIds ?? []
  const selectedIds = fields.selectedIds ?? []
  const decisions = fields.decisions ?? []
  return freezeResult({
    schemaVersion: M3_RELEVANCE_GUARD_SCHEMA_VERSION,
    version: M3_RELEVANCE_GUARD_VERSION,
    enabled: policy.enabled,
    policy: { minDenseCosine: policy.minDenseCosine },
    action: fields.action,
    reason: fields.reason,
    policySelectedIds: [...policySelectedIds],
    selectedIds: [...selectedIds],
    decisions,
    diagnostics: {
      policySelectedCount: policySelectedIds.length,
      selectedCount: selectedIds.length,
      withheldCount: policySelectedIds.length - selectedIds.length,
      candidateCount: fields.candidateCount ?? null,
    },
  })
}

function readPolicySelectedIds(policyResult) {
  if (!isRecord(policyResult) || !Array.isArray(policyResult.selectedIds)) return []
  // Bypass is a plain pass-through for well-formed policy output. For malformed
  // output, fall back to [] rather than inventing or coercing an id.
  return isUniqueIdList(policyResult.selectedIds) ? policyResult.selectedIds.slice() : []
}

function evaluateEnabled(input, policy) {
  const abstain = (reason, extra = {}) => buildResult(policy, {
    action: M3_RELEVANCE_GUARD_ACTIONS.ABSTAIN,
    reason,
    policySelectedIds: extra.policySelectedIds,
    selectedIds: [],
    decisions: extra.decisions ?? [],
    candidateCount: extra.candidateCount,
  })

  if (!isRecord(input) || !Array.isArray(input.candidates)) {
    return abstain(M3_RELEVANCE_GUARD_REASONS.INVALID_GUARD_INPUT)
  }
  const { policyResult, candidates } = input
  const candidateCount = candidates.length
  if (!isRecord(policyResult) || policyResult.version !== M3_RELEVANCE_GUARD_SUPPORTED_POLICY_VERSION
    || !isUniqueIdList(policyResult.selectedIds) || !Array.isArray(policyResult.decisions) || !Array.isArray(policyResult.ranking)) {
    return abstain(M3_RELEVANCE_GUARD_REASONS.INVALID_POLICY_RESULT, { candidateCount })
  }
  const policySelectedIds = policyResult.selectedIds.slice()
  if (policySelectedIds.length === 0) {
    return abstain(M3_RELEVANCE_GUARD_REASONS.POLICY_ABSTAINED, { policySelectedIds, candidateCount })
  }
  if (policySelectedIds.length > 1) {
    return abstain(M3_RELEVANCE_GUARD_REASONS.MULTI_SELECTION_UNSUPPORTED, { policySelectedIds, candidateCount })
  }
  if (policyResult.context?.trust !== 'trusted') {
    return abstain(M3_RELEVANCE_GUARD_REASONS.POLICY_NOT_TRUSTED, { policySelectedIds, candidateCount })
  }
  const itemId = policySelectedIds[0]
  const selectedDecisions = policyResult.decisions.filter((d) => isRecord(d) && d.action === 'select')
  if (selectedDecisions.length !== 1 || selectedDecisions[0].itemId !== itemId || selectedDecisions[0].reason !== 'raw-logit-accepted') {
    return abstain(M3_RELEVANCE_GUARD_REASONS.INVALID_POLICY_RESULT, { policySelectedIds, candidateCount })
  }
  const decision = selectedDecisions[0]
  const rankingEntries = policyResult.ranking.filter((r) => isRecord(r) && r.itemId === itemId)
  if (!isFiniteNumber(decision.rawLogit) || rankingEntries.length !== 1 || !isFiniteNumber(rankingEntries[0].rawLogit)
    || rankingEntries[0].rawLogit !== decision.rawLogit) {
    return abstain(M3_RELEVANCE_GUARD_REASONS.INVALID_POLICY_RESULT, { policySelectedIds, candidateCount })
  }
  const rankingEntry = rankingEntries[0]
  const matchingCandidates = candidates.filter((c) => isRecord(c) && c.itemId === itemId)
  if (matchingCandidates.length === 0) {
    const decisionOut = { itemId, action: M3_RELEVANCE_GUARD_ACTIONS.ABSTAIN, reason: M3_RELEVANCE_GUARD_REASONS.CANDIDATE_EVIDENCE_MISSING, evidence: null }
    return abstain(M3_RELEVANCE_GUARD_REASONS.CANDIDATE_EVIDENCE_MISSING, { policySelectedIds, candidateCount, decisions: [decisionOut] })
  }
  if (matchingCandidates.length > 1) {
    const decisionOut = { itemId, action: M3_RELEVANCE_GUARD_ACTIONS.ABSTAIN, reason: M3_RELEVANCE_GUARD_REASONS.CANDIDATE_EVIDENCE_AMBIGUOUS, evidence: null }
    return abstain(M3_RELEVANCE_GUARD_REASONS.CANDIDATE_EVIDENCE_AMBIGUOUS, { policySelectedIds, candidateCount, decisions: [decisionOut] })
  }
  const candidate = matchingCandidates[0]
  if (!isFiniteNumber(candidate.rawLogit) || candidate.rawLogit !== decision.rawLogit || rankingEntry.rawLogit !== candidate.rawLogit) {
    const decisionOut = { itemId, action: M3_RELEVANCE_GUARD_ACTIONS.ABSTAIN, reason: M3_RELEVANCE_GUARD_REASONS.POLICY_FEATURE_MISMATCH, evidence: null }
    return abstain(M3_RELEVANCE_GUARD_REASONS.POLICY_FEATURE_MISMATCH, { policySelectedIds, candidateCount, decisions: [decisionOut] })
  }
  if (!isFiniteNumber(rankingEntry.denseCosine) || rankingEntry.denseCosine < -1 || rankingEntry.denseCosine > 1) {
    const decisionOut = { itemId, action: M3_RELEVANCE_GUARD_ACTIONS.ABSTAIN, reason: M3_RELEVANCE_GUARD_REASONS.DENSE_SUPPORT_UNAVAILABLE, evidence: null }
    return abstain(M3_RELEVANCE_GUARD_REASONS.DENSE_SUPPORT_UNAVAILABLE, { policySelectedIds, candidateCount, decisions: [decisionOut] })
  }
  if (!isFiniteNumber(candidate.denseCosine) || candidate.denseCosine < -1 || candidate.denseCosine > 1 || candidate.denseCosine !== rankingEntry.denseCosine) {
    const mismatch = isFiniteNumber(candidate.denseCosine) && candidate.denseCosine >= -1 && candidate.denseCosine <= 1
    const reason = mismatch ? M3_RELEVANCE_GUARD_REASONS.POLICY_FEATURE_MISMATCH : M3_RELEVANCE_GUARD_REASONS.DENSE_SUPPORT_UNAVAILABLE
    const decisionOut = { itemId, action: M3_RELEVANCE_GUARD_ACTIONS.ABSTAIN, reason, evidence: null }
    return abstain(reason, { policySelectedIds, candidateCount, decisions: [decisionOut] })
  }
  const denseCosine = candidate.denseCosine
  const evidence = Object.freeze({
    itemId,
    rawLogit: candidate.rawLogit,
    denseCosine,
    minDenseCosine: policy.minDenseCosine,
    denseClearance: denseCosine - policy.minDenseCosine,
  })
  if (denseCosine < policy.minDenseCosine) {
    const decisionOut = { itemId, action: M3_RELEVANCE_GUARD_ACTIONS.ABSTAIN, reason: M3_RELEVANCE_GUARD_REASONS.BELOW_DENSE_SUPPORT_FLOOR, evidence }
    return abstain(M3_RELEVANCE_GUARD_REASONS.BELOW_DENSE_SUPPORT_FLOOR, { policySelectedIds, candidateCount, decisions: [decisionOut] })
  }
  const decisionOut = { itemId, action: M3_RELEVANCE_GUARD_ACTIONS.PASS, reason: M3_RELEVANCE_GUARD_REASONS.ACCEPTED, evidence }
  return buildResult(policy, {
    action: M3_RELEVANCE_GUARD_ACTIONS.PASS,
    reason: M3_RELEVANCE_GUARD_REASONS.ACCEPTED,
    policySelectedIds,
    selectedIds: [itemId],
    decisions: [decisionOut],
    candidateCount,
  })
}

/**
 * Create a frozen guard instance. enabled defaults to false. Evaluation never
 * mutates its input; default bypass returns policy selectedIds unchanged.
 */
export function createM3RelevanceGuard(options = {}) {
  const resolved = resolveOptions(options)
  return Object.freeze({
    version: M3_RELEVANCE_GUARD_VERSION,
    schemaVersion: M3_RELEVANCE_GUARD_SCHEMA_VERSION,
    enabled: resolved.enabled,
    policy: Object.freeze({ minDenseCosine: resolved.minDenseCosine }),
    evaluate(input) {
      if (!resolved.enabled) {
        const policySelectedIds = readPolicySelectedIds(input?.policyResult)
        return buildResult(resolved, {
          action: M3_RELEVANCE_GUARD_ACTIONS.BYPASS,
          reason: M3_RELEVANCE_GUARD_REASONS.DISABLED,
          policySelectedIds,
          selectedIds: policySelectedIds,
          decisions: [],
          candidateCount: null,
        })
      }
      return evaluateEnabled(input, resolved)
    },
  })
}

/** Pure one-shot form. Default off; enabled must be passed explicitly. */
export function applyM3RelevanceGuard(input, options = {}) {
  return createM3RelevanceGuard(options).evaluate(input)
}

export default { M3_RELEVANCE_GUARD_VERSION, M3_RELEVANCE_GUARD_SCHEMA_VERSION, M3_RELEVANCE_GUARD_DEFAULT_POLICY, M3_RELEVANCE_GUARD_CODES, M3_RELEVANCE_GUARD_ACTIONS, M3_RELEVANCE_GUARD_REASONS, M3RelevanceGuardError, createM3RelevanceGuard, applyM3RelevanceGuard }
