/**
 * M3 relevance calibration (pure, deterministic, zero dependencies).
 *
 * Purpose: turn retrieval-channel evidence into an explicit conservative
 * selection proposal. This module never reads storage, never calls a model,
 * never edits the query planner, and never changes verification/authority.
 * Wiring belongs to the retrieval owner.
 *
 * Design invariants:
 *  - A calibrated probability is the only numeric evidence that may ACCEPT a
 *    semantic candidate. Raw lexical coverage, RRF fused rank and uncalibrated
 *    dense cosine never add to confidence and never promote a candidate past a
 *    calibrated rejection or uncertainty band.
 *  - Without a trusted calibrated reranker OR an explicitly trusted dense
 *    calibration profile, non-anchor candidates abstain. Raw dense cosine is
 *    an uncalibrated similarity, not a relevance probability.
 *  - 0.5 is the neutral probability boundary; [0.5, 2/3) is an explicit
 *    abstention band; 2/3 is posterior odds 2:1; a second item needs 0.8
 *    (odds 4:1). These are conservative prior rule-of-thumb guardrails, not a
 *    claim of empirically optimal thresholds. A deployment must validate any
 *    override on a larger independent calibration set before changing them.
 *  - A positive probability needs separation from the strongest remaining
 *    contender (default margin 0.10) or the selection abstains. Additional
 *    slots are capped at one by default until multi-item calibration exists.
 *  - Upstream correction vetoes take precedence over every score.
 *
 * Input candidates are plain evidence rows, e.g.
 *   { id, structural?, correctionVetoed?, signals: { denseCosine, rerankProb,
 *     lexicalCoverage, lexicalMatchedTerms, fused } }
 * (signals may also be supplied directly on the candidate).
 * Context flags are explicit and fail-closed:
 *   { rerankStatus: 'ok'|'unavailable'|'degraded'|'skipped', denseModelKey,
 *     denseCalibration: { modelKey, center, scale } | null, policy? }
 */

export const RELEVANCE_CALIBRATION_VERSION = 'm3-relevance-calibration-v1'
export const RELEVANCE_CALIBRATION_SCHEMA_VERSION = 1

export const RELEVANCE_CALIBRATION_CODES = Object.freeze({
  INVALID_INPUT: 'M3_CALIBRATION_INVALID_INPUT',
  INVALID_POLICY: 'M3_CALIBRATION_INVALID_POLICY',
})

export const RELEVANCE_DECISIONS = Object.freeze({
  SELECT: 'select',
  ABSTAIN: 'abstain',
  REJECT: 'reject',
})

export const RELEVANCE_REASONS = Object.freeze({
  ANCHOR_EXACT: 'anchor-exact',
  CORRECTION_VETO: 'correction-veto',
  RERANK_ACCEPTED: 'rerank-accepted',
  RERANK_SECOND_STRONG: 'rerank-second-strong',
  DENSE_PROFILE_ACCEPTED: 'dense-profile-accepted',
  DENSE_PROFILE_SECOND_STRONG: 'dense-profile-second-strong',
  BELOW_REJECT_THRESHOLD: 'below-reject-threshold',
  UNCERTAIN_BAND: 'uncertain-band',
  AMBIGUOUS_MARGIN: 'ambiguous-margin',
  TOP_AMBIGUOUS: 'top-ambiguous',
  SECOND_NOT_STRONG: 'second-not-strong',
  MARGIN_TOO_SMALL: 'margin-too-small',
  MAX_SELECTED_REACHED: 'max-selected-reached',
  RERANK_UNTRUSTED: 'rerank-untrusted',
  RERANK_SCORE_MISSING: 'rerank-score-missing',
  INVALID_RERANK_PROBABILITY: 'invalid-rerank-probability',
  DENSE_PROFILE_MODEL_MISMATCH: 'dense-profile-model-mismatch',
  INVALID_DENSE_COSINE: 'invalid-dense-cosine',
  UNCALIBRATED_DENSE: 'uncalibrated-dense',
  UNCALIBRATED_LEXICAL: 'uncalibrated-lexical',
  NO_CALIBRATED_SIGNAL: 'no-calibrated-signal',
})

/**
 * Conservative defaults. Numeric bands are fixed before held-out evaluation
 * and must not be adjusted per query or from held-out labels.
 */
export const DEFAULT_RELEVANCE_POLICY = Object.freeze({
  rejectProbability: 0.5,
  acceptProbability: 2 / 3,
  strongProbability: 0.8,
  minMargin: 0.1,
  maxSelected: 1,
  allowStructuralAnchors: true,
})

export class RelevanceCalibrationError extends Error {
  constructor(code, message, details = {}) {
    super(message || code)
    this.name = 'RelevanceCalibrationError'
    this.code = code
    this.details = details
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteOrNull(value) {
  const n = typeof value === 'number' ? value : Number.NaN
  return Number.isFinite(n) ? n : null
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value))
}

function logistic(value) {
  if (value >= 0) return 1 / (1 + Math.exp(-value))
  const e = Math.exp(value)
  return e / (1 + e)
}

/** Resolve and validate a policy without mutating defaults. */
export function resolveRelevancePolicy(overrides = {}) {
  if (!isRecord(overrides)) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_POLICY, 'policy overrides must be a plain object')
  }
  const p = { ...DEFAULT_RELEVANCE_POLICY, ...overrides }
  const finite = (n) => typeof n === 'number' && Number.isFinite(n)
  if (!finite(p.rejectProbability) || p.rejectProbability < 0 || p.rejectProbability >= 1) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_POLICY, 'rejectProbability must be in [0, 1)')
  }
  if (!finite(p.acceptProbability) || p.acceptProbability <= p.rejectProbability || p.acceptProbability > 1) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_POLICY, 'acceptProbability must be greater than rejectProbability and at most 1')
  }
  if (!finite(p.strongProbability) || p.strongProbability < p.acceptProbability || p.strongProbability > 1) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_POLICY, 'strongProbability must be at least acceptProbability and at most 1')
  }
  if (!finite(p.minMargin) || p.minMargin < 0 || p.minMargin > 1) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_POLICY, 'minMargin must be in [0, 1]')
  }
  if (!Number.isInteger(p.maxSelected) || p.maxSelected < 0 || p.maxSelected > 2) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_POLICY, 'maxSelected must be integer 0..2')
  }
  if (typeof p.allowStructuralAnchors !== 'boolean') {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_POLICY, 'allowStructuralAnchors must be boolean')
  }
  return Object.freeze(p)
}

/**
 * Required trusted dense calibration descriptor. Raw cosine is NEVER usable
 * for acceptance by itself. The descriptor must be supplied by trusted host
 * config after independent calibration and must match the actual model key.
 */
export function validateDenseCalibration(calibration) {
  if (calibration === undefined || calibration === null) return null
  if (!isRecord(calibration)) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_INPUT, 'denseCalibration must be an object or null')
  }
  if (typeof calibration.modelKey !== 'string' || calibration.modelKey.trim() === '') {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_INPUT, 'denseCalibration.modelKey is required')
  }
  const center = finiteOrNull(calibration.center)
  const scale = finiteOrNull(calibration.scale)
  if (center === null || center < -1 || center > 1) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_INPUT, 'denseCalibration.center must be finite in [-1, 1]')
  }
  if (scale === null || scale <= 0) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_INPUT, 'denseCalibration.scale must be finite and > 0')
  }
  return Object.freeze({ modelKey: calibration.modelKey, center, scale })
}

/** Logistic mapping of cosine to a probability. Only valid with a trusted profile. */
export function denseCosineToProbability(cosine, calibration) {
  const profile = validateDenseCalibration(calibration)
  if (!profile) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_INPUT, 'a trusted dense calibration descriptor is required')
  }
  const c = finiteOrNull(cosine)
  if (c === null || c < -1 || c > 1) return null
  return clamp01(logistic((c - profile.center) / profile.scale))
}

function normalizeEvidence(candidate, index) {
  if (!isRecord(candidate)) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_INPUT, 'candidate at index ' + index + ' must be a plain object')
  }
  if (typeof candidate.id !== 'string' || candidate.id.trim() === '') {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_INPUT, 'candidate at index ' + index + ' needs a non-empty string id')
  }
  const s = isRecord(candidate.signals) ? candidate.signals : candidate
  const present = (value) => value !== undefined && value !== null
  const denseValue = s.denseCosine
  const denseRaw = finiteOrNull(denseValue)
  const denseCosine = denseRaw !== null && denseRaw >= -1 && denseRaw <= 1 ? denseRaw : null
  // A present but non-finite/out-of-range score is malformed evidence, not a
  // missing score. Keep that distinction so the public reason is explicit.
  const denseInvalid = present(denseValue) && denseCosine === null
  const rerankValue = s.rerankProb
  const rerankRaw = finiteOrNull(rerankValue)
  const rerankProb = rerankRaw !== null && rerankRaw >= 0 && rerankRaw <= 1 ? rerankRaw : null
  const rerankInvalid = present(rerankValue) && rerankProb === null
  const lexicalRaw = finiteOrNull(s.lexicalCoverage)
  const lexicalCoverage = lexicalRaw === null ? null : clamp01(lexicalRaw)
  const lexicalMatchedTerms = Array.isArray(s.lexicalMatchedTerms)
    ? [...new Set(s.lexicalMatchedTerms.filter((t) => typeof t === 'string' && t !== ''))].sort()
    : []
  const fusedRaw = finiteOrNull(s.fused)
  const fused = fusedRaw !== null && fusedRaw >= 0 ? fusedRaw : 0
  const structural = candidate.structural === true || s.structural === true || candidate.anchor === true
  const correctionVetoed = candidate.correctionVetoed === true || s.correctionVetoed === true
  return {
    id: candidate.id,
    position: index,
    structural,
    correctionVetoed,
    denseCosine,
    denseInvalid,
    rerankProb,
    rerankInvalid,
    lexicalCoverage,
    lexicalMatchedTerms,
    fused,
  }
}

function evidenceRecord(e, trustedRerank, denseProfileState, denseProfile) {
  const out = {
    id: e.id,
    action: RELEVANCE_DECISIONS.ABSTAIN,
    reason: RELEVANCE_REASONS.NO_CALIBRATED_SIGNAL,
    confidence: null,
    confidenceSource: null,
    calibrated: false,
    structural: e.structural,
    correctionVetoed: e.correctionVetoed,
    denseCosine: e.denseCosine,
    rerankProb: e.rerankProb,
    lexicalCoverage: e.lexicalCoverage,
    lexicalMatchedTerms: e.lexicalMatchedTerms,
    fused: e.fused,
    rerankUsed: false,
    denseProfileUsed: false,
  }
  if (e.correctionVetoed) {
    return { ...out, action: RELEVANCE_DECISIONS.REJECT, reason: RELEVANCE_REASONS.CORRECTION_VETO }
  }
  if (e.structural) {
    return out // anchor acceptance is applied separately by the caller/context policy
  }
  if (trustedRerank) {
    if (e.rerankInvalid) return { ...out, reason: RELEVANCE_REASONS.INVALID_RERANK_PROBABILITY }
    if (e.rerankProb === null) return { ...out, reason: RELEVANCE_REASONS.RERANK_SCORE_MISSING }
    return { ...out, confidence: e.rerankProb, confidenceSource: 'rerank', calibrated: true, rerankUsed: true }
  }
  // Rerank present but not complete/trusted is never used as final evidence.
  if (denseProfileState === 'matched') {
    if (e.denseInvalid) return { ...out, reason: RELEVANCE_REASONS.INVALID_DENSE_COSINE }
    if (e.denseCosine !== null) {
      const confidence = denseCosineToProbability(e.denseCosine, denseProfile)
      return { ...out, confidence, confidenceSource: 'dense-profile', calibrated: true, denseProfileUsed: true }
    }
  }
  if (denseProfileState === 'mismatch') return { ...out, reason: RELEVANCE_REASONS.DENSE_PROFILE_MODEL_MISMATCH }
  if (e.denseInvalid) return { ...out, reason: RELEVANCE_REASONS.INVALID_DENSE_COSINE }
  if (e.rerankProb !== null || e.rerankInvalid) return { ...out, reason: RELEVANCE_REASONS.RERANK_UNTRUSTED }
  if (e.denseCosine !== null) return { ...out, reason: RELEVANCE_REASONS.UNCALIBRATED_DENSE }
  if (e.lexicalCoverage !== null || e.lexicalMatchedTerms.length > 0) return { ...out, reason: RELEVANCE_REASONS.UNCALIBRATED_LEXICAL }
  return out
}

function compareConfidence(a, b) {
  // Only calibrated confidence defines primary order. Dense cosine (if present),
  // RRF fused rank and finally id are deterministic tie-breakers only.
  const ca = a.confidence === null ? -Infinity : a.confidence
  const cb = b.confidence === null ? -Infinity : b.confidence
  if (cb !== ca) return cb - ca
  const da = a.denseCosine === null ? -Infinity : a.denseCosine
  const db = b.denseCosine === null ? -Infinity : b.denseCosine
  if (db !== da) return db - da
  if (b.fused !== a.fused) return b.fused - a.fused
  return String(a.id).localeCompare(String(b.id))
}

/**
 * Calibrate evidence rows and return an explicit selection proposal.
 * The function does not mutate candidates or options.
 */
export function calibrateRelevance(candidates, options = {}) {
  if (!Array.isArray(candidates)) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_INPUT, 'candidates must be an array')
  }
  if (!isRecord(options)) {
    throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_INPUT, 'options must be a plain object')
  }
  const policy = resolveRelevancePolicy(options.policy || {})
  const rerankStatus = typeof options.rerankStatus === 'string' ? options.rerankStatus : 'unavailable'
  const trustedRerank = rerankStatus === 'ok'
  const denseModelKey = typeof options.denseModelKey === 'string' && options.denseModelKey !== '' ? options.denseModelKey : null
  const denseCalibration = validateDenseCalibration(options.denseCalibration)
  let denseProfileState = 'none'
  if (denseCalibration) {
    denseProfileState = denseModelKey !== null && denseCalibration.modelKey === denseModelKey ? 'matched' : 'mismatch'
  }
  const normalized = candidates.map(normalizeEvidence)
  const seen = new Set()
  for (const e of normalized) {
    if (seen.has(e.id)) {
      throw new RelevanceCalibrationError(RELEVANCE_CALIBRATION_CODES.INVALID_INPUT, 'duplicate candidate id: ' + e.id)
    }
    seen.add(e.id)
  }
  const evidence = normalized.map((e) => evidenceRecord(e, trustedRerank, denseProfileState, denseCalibration))
  const byId = new Map(evidence.map((d) => [d.id, d]))
  const sourceReason = (d, second) => {
    if (d.confidenceSource === 'rerank') return second ? RELEVANCE_REASONS.RERANK_SECOND_STRONG : RELEVANCE_REASONS.RERANK_ACCEPTED
    return second ? RELEVANCE_REASONS.DENSE_PROFILE_SECOND_STRONG : RELEVANCE_REASONS.DENSE_PROFILE_ACCEPTED
  }

  // Structural anchors are explicit current-work pointers, not similarity
  // guesses. They remain selected unless a correction vetoed them. They are
  // reported separately and do not participate in calibrated confidence order.
  const anchors = normalized
    .filter((e) => e.structural && !e.correctionVetoed && policy.allowStructuralAnchors)
    .map((e) => e.id)
  if (policy.allowStructuralAnchors) {
    for (const id of anchors) {
      const d = byId.get(id)
      d.action = RELEVANCE_DECISIONS.SELECT
      d.reason = RELEVANCE_REASONS.ANCHOR_EXACT
      d.confidence = 1
      d.confidenceSource = 'anchor'
      d.calibrated = true
    }
  }

  const calibrated = evidence.filter((d) => d.calibrated && d.confidenceSource !== 'anchor')
  const ordered = [...calibrated].sort(compareConfidence)
  for (const d of ordered) {
    if (d.confidence < policy.rejectProbability) {
      d.action = RELEVANCE_DECISIONS.REJECT
      d.reason = RELEVANCE_REASONS.BELOW_REJECT_THRESHOLD
    } else if (d.confidence < policy.acceptProbability) {
      d.action = RELEVANCE_DECISIONS.ABSTAIN
      d.reason = RELEVANCE_REASONS.UNCERTAIN_BAND
    } else {
      // Eligible pending margin / slot allocation below.
      d.action = RELEVANCE_DECISIONS.ABSTAIN
      d.reason = RELEVANCE_REASONS.MAX_SELECTED_REACHED
    }
  }

  const selectedCalibrated = []
  if (ordered.length > 0 && policy.maxSelected > 0) {
    const top = ordered[0]
    if (top.confidence >= policy.acceptProbability) {
      const contender = ordered[1] && ordered[1].confidence >= policy.rejectProbability ? ordered[1] : null
      if (contender && top.confidence - contender.confidence < policy.minMargin) {
        top.action = RELEVANCE_DECISIONS.ABSTAIN
        top.reason = RELEVANCE_REASONS.AMBIGUOUS_MARGIN
        // If the best candidate cannot be separated from its nearest
        // contender, do not guess a lower-ranked candidate either.
        for (let i = 1; i < ordered.length; i += 1) {
          const d = ordered[i]
          if (d.confidence >= policy.rejectProbability) {
            if (d.reason === RELEVANCE_REASONS.MAX_SELECTED_REACHED) d.reason = RELEVANCE_REASONS.TOP_AMBIGUOUS
          }
        }
      } else {
        top.action = RELEVANCE_DECISIONS.SELECT
        top.reason = sourceReason(top, false)
        selectedCalibrated.push(top)
      }
    }
    if (selectedCalibrated.length > 0) {
      for (let i = 1; i < ordered.length; i += 1) {
        const d = ordered[i]
        // Only candidates at or above the acceptance band compete for a
        // calibrated slot. Reject/uncertain decisions keep their own reason.
        if (!(d.confidence >= policy.acceptProbability)) continue
        if (selectedCalibrated.length >= policy.maxSelected) {
          d.action = RELEVANCE_DECISIONS.ABSTAIN
          d.reason = RELEVANCE_REASONS.MAX_SELECTED_REACHED
          continue
        }
        if (d.confidence < policy.strongProbability) {
          d.action = RELEVANCE_DECISIONS.ABSTAIN
          d.reason = RELEVANCE_REASONS.SECOND_NOT_STRONG
          continue
        }
        const next = ordered.slice(i + 1).find((x) => x.confidence >= policy.rejectProbability) || null
        if (next && d.confidence - next.confidence < policy.minMargin) {
          d.action = RELEVANCE_DECISIONS.ABSTAIN
          d.reason = RELEVANCE_REASONS.MARGIN_TOO_SMALL
          // Do not skip an uncertain pair and arbitrarily promote a lower
          // candidate into the remaining slot. Stop filling calibrated slots.
          for (let j = i + 1; j < ordered.length; j += 1) {
            const later = ordered[j]
            if (later.action === RELEVANCE_DECISIONS.ABSTAIN && later.reason === RELEVANCE_REASONS.MAX_SELECTED_REACHED) {
              later.reason = RELEVANCE_REASONS.TOP_AMBIGUOUS
            }
          }
          break
        }
        d.action = RELEVANCE_DECISIONS.SELECT
        d.reason = sourceReason(d, true)
        selectedCalibrated.push(d)
      }
    }
  }

  // Stable public order: anchors first, then calibrated selections by confidence.
  const selectedIds = [...anchors, ...selectedCalibrated.map((d) => d.id)]
  const selectedSet = new Set(selectedIds)
  const publicDecisions = evidence.map((d) => {
    // Defensive: only entries actually present in selectedIds may claim select.
    if (d.action === RELEVANCE_DECISIONS.SELECT && !selectedSet.has(d.id)) {
      return { ...d, action: RELEVANCE_DECISIONS.ABSTAIN, reason: RELEVANCE_REASONS.MAX_SELECTED_REACHED }
    }
    return { ...d }
  })
  const reasonCounts = {}
  for (const d of publicDecisions) reasonCounts[d.reason] = (reasonCounts[d.reason] || 0) + 1
  return {
    schemaVersion: RELEVANCE_CALIBRATION_SCHEMA_VERSION,
    version: RELEVANCE_CALIBRATION_VERSION,
    policy: { ...policy },
    context: {
      rerankStatus,
      rerankUsed: trustedRerank,
      denseModelKey,
      denseCalibrationModelKey: denseCalibration ? denseCalibration.modelKey : null,
      denseProfileUsed: denseProfileState === 'matched',
      denseProfileState,
    },
    decisions: publicDecisions,
    selectedIds,
    // Rules-ahead guarantee: anchors precede any calibrated association.
    ranking: [...anchors, ...ordered.map((d) => d.id)],
    diagnostics: {
      candidateCount: publicDecisions.length,
      selectedCount: selectedIds.length,
      anchorCount: anchors.length,
      calibratedSelectedCount: selectedCalibrated.length,
      abstainedCount: publicDecisions.filter((d) => d.action === RELEVANCE_DECISIONS.ABSTAIN).length,
      rejectedCount: publicDecisions.filter((d) => d.action === RELEVANCE_DECISIONS.REJECT).length,
      reasonCounts,
    },
  }
}

export default { calibrateRelevance, resolveRelevancePolicy, validateDenseCalibration, denseCosineToProbability }
