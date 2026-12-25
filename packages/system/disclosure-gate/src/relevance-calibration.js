// M6-1b: conservative shadow-only relevance calibration policy and gap registry.
// Pure and deterministic: no imports, I/O, clock, model, network, randomness or execution.
// This module never admits, rejects, reorders or scores a material. M3c remains the only
// active selection policy; uncalibrated legacy ideas are registered below and not enabled.

export const RELEVANCE_CALIBRATION_VERSION = 'm6-relevance-calibration-v1';
export const RELEVANCE_CALIBRATION_BASELINE = 'm3c-v1';
export const RELEVANCE_CALIBRATION_MODES = Object.freeze({ SHADOW: 'shadow' });
export const RELEVANCE_CALIBRATION_ACTIONS = Object.freeze({ ABSTAIN: 'abstain' });

// Booleans/strings only: there is deliberately no acceptance, margin, second-card,
// anchor, decay or heat numeric policy parameter in the defaults.
export const RELEVANCE_CALIBRATION_DEFAULTS = Object.freeze({
  version: RELEVANCE_CALIBRATION_VERSION,
  mode: RELEVANCE_CALIBRATION_MODES.SHADOW,
  baseline: RELEVANCE_CALIBRATION_BASELINE,
  applied: false,
  calibrated: false,
  shadowAction: RELEVANCE_CALIBRATION_ACTIONS.ABSTAIN,
  shadowReason: 'uncalibrated-shadow-only',
  statusSocialGate: 'defer-to-planner',
});

// Bounds for diagnostic presentation only. They are not relevance thresholds or weights.
export const RELEVANCE_CALIBRATION_DIAGNOSTIC_LIMITS = Object.freeze({
  maxEligibleCandidates: 10,
  maxGraphDecay: 1,
  maxRecallHeat: 1000000,
});

// Register every known uncalibrated mechanism as inactive. No legacy numeric prior is
// copied into an executable policy object, default or diagnostic field.
export const RELEVANCE_CALIBRATION_GAPS = Object.freeze([
  Object.freeze({
    id: 'selection.margin', status: 'uncalibrated', applied: false,
    summary: 'No confidence margin is computed, required or enforced for admission.',
  }),
  Object.freeze({
    id: 'selection.second-card-0.8', status: 'uncalibrated', applied: false,
    summary: 'The legacy strong-second-card 0.8 prior is registered only and is not migrated into active policy.',
  }),
  Object.freeze({
    id: 'selection.structural-anchors', status: 'uncalibrated', applied: false,
    summary: 'No structural anchor selection or preference is active.',
  }),
  Object.freeze({
    id: 'selection.correction-veto', status: 'uncalibrated', applied: false,
    summary: 'No correction veto precedence is interpreted or applied by calibration.',
  }),
  Object.freeze({
    id: 'selection.trusted-calibration-profile', status: 'uncalibrated', applied: false,
    summary: 'No trusted reranker or dense model-profile probability conversion is assumed.',
  }),
  Object.freeze({
    id: 'graph.activation-decay', status: 'uncalibrated', applied: false,
    summary: 'No graph expansion, activation decay weight or superseded-node revival is performed.',
  }),
  Object.freeze({
    id: 'heat.recall-rerank', status: 'uncalibrated', applied: false,
    summary: 'No recall heat, feedback weight or heat-based reranking is performed.',
  }),
  Object.freeze({
    id: 'fusion.rrf-diversity', status: 'uncalibrated', applied: false,
    summary: 'No reciprocal-rank fusion, diversity penalty or weighting migration is active.',
  }),
]);

const PLAN_STATUSES = new Set(['ok', 'abstain', 'empty', 'paused', 'unavailable', 'suppressed', 'unknown']);

function isRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function boundedCandidateCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(RELEVANCE_CALIBRATION_DIAGNOSTIC_LIMITS.maxEligibleCandidates, Math.floor(value));
}

function boundedDecay(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  if (value > RELEVANCE_CALIBRATION_DIAGNOSTIC_LIMITS.maxGraphDecay) return null;
  return Object.is(value, -0) ? 0 : value;
}

function boundedHeat(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  if (value > RELEVANCE_CALIBRATION_DIAGNOSTIC_LIMITS.maxRecallHeat) return null;
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Build the bounded shadow diagnostic attached by the v1 semantic card path.
 * It is total for arbitrary input, never throws for malformed optional inputs, and never
 * returns raw caller text/objects. Graph decay and recall heat are display-only scalars:
 * they are not applied to selection, confidence, ordering, dedupe, budget or ledger.
 */
export function buildRelevanceCalibrationDiagnostic(options = {}) {
  const input = isRecord(options) ? options : {};
  const planStatus = typeof input.planStatus === 'string' && PLAN_STATUSES.has(input.planStatus) ? input.planStatus : 'unknown';
  const plannerAbstain = input.plannerAbstain === true;
  return Object.freeze({
    version: RELEVANCE_CALIBRATION_DEFAULTS.version,
    mode: RELEVANCE_CALIBRATION_DEFAULTS.mode,
    baseline: RELEVANCE_CALIBRATION_DEFAULTS.baseline,
    applied: false,
    calibrated: false,
    planStatus,
    // An upstream planner abstention (including status/social glue) is always honored.
    // Otherwise the planner still owns the search/abstain decision; calibration is shadow.
    statusSocialGate: plannerAbstain ? 'blocked-by-planner-abstain' : RELEVANCE_CALIBRATION_DEFAULTS.statusSocialGate,
    shadowAction: RELEVANCE_CALIBRATION_ACTIONS.ABSTAIN,
    shadowReason: plannerAbstain ? 'upstream-planner-abstain' : 'uncalibrated-shadow-only',
    eligibleCandidates: boundedCandidateCount(input.candidateCount),
    shadowSelectedCandidates: 0,
    graphDecay: boundedDecay(input.graphDecay),
    recallHeat: boundedHeat(input.recallHeat),
    graphDecayApplied: false,
    recallHeatApplied: false,
    gaps: RELEVANCE_CALIBRATION_GAPS,
  });
}
