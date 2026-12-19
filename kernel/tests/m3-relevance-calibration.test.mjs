import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calibrateRelevance,
  resolveRelevancePolicy,
  validateDenseCalibration,
  denseCosineToProbability,
  DEFAULT_RELEVANCE_POLICY,
  RELEVANCE_CALIBRATION_CODES as C,
  RELEVANCE_DECISIONS as D,
  RELEVANCE_REASONS as R,
  RELEVANCE_CALIBRATION_VERSION,
  RELEVANCE_CALIBRATION_SCHEMA_VERSION,
  RelevanceCalibrationError,
} from '../continuity/relevance-calibration.js'

const RERANK = Object.freeze({ rerankStatus: 'ok' })
const PROFILE = Object.freeze({ modelKey: 'embeddinggemma-300m:q8-mean-test', center: 0.65, scale: 0.05 })
const DENSE = Object.freeze({ denseModelKey: PROFILE.modelKey, denseCalibration: PROFILE })
function throwsCode(fn, code) {
  assert.throws(fn, (error) => error instanceof RelevanceCalibrationError && error.code === code)
}
function row(id, signals, extra = {}) { return { id, signals, ...extra } }
function one(prob, extra = {}) {
  return calibrateRelevance([row('x', { rerankProb: prob })], { ...RERANK, ...extra }).decisions[0]
}

test('M3CAL-01 defaults are conservative, frozen prior guardrails and validated', () => {
  assert.equal(RELEVANCE_CALIBRATION_VERSION, 'm3-relevance-calibration-v1')
  assert.equal(RELEVANCE_CALIBRATION_SCHEMA_VERSION, 1)
  assert.equal(Object.isFrozen(DEFAULT_RELEVANCE_POLICY), true)
  assert.deepEqual({ ...DEFAULT_RELEVANCE_POLICY }, { rejectProbability: 0.5, acceptProbability: 2 / 3, strongProbability: 0.8, minMargin: 0.1, maxSelected: 1, allowStructuralAnchors: true })
  assert.equal(resolveRelevancePolicy().maxSelected, 1)
  const two = resolveRelevancePolicy({ maxSelected: 2 })
  assert.equal(two.maxSelected, 2)
  assert.equal(DEFAULT_RELEVANCE_POLICY.maxSelected, 1)
  for (const bad of [
    { rejectProbability: -0.1 }, { rejectProbability: 1 }, { rejectProbability: '0.5' },
    { acceptProbability: 0.5 }, { acceptProbability: 0.4 }, { strongProbability: 0.6 }, { strongProbability: 1.2 },
    { minMargin: -0.1 }, { minMargin: 1.1 }, { maxSelected: -1 }, { maxSelected: 3 }, { maxSelected: 1.5 },
    { allowStructuralAnchors: 'yes' },
  ]) throwsCode(() => resolveRelevancePolicy(bad), C.INVALID_POLICY)
  throwsCode(() => resolveRelevancePolicy(null), C.INVALID_POLICY)
})

test('M3CAL-02 explicit probability bands: reject <0.5, uncertain [0.5,2/3), accept >=2/3', () => {
  for (const p of [0, 0.2, 0.499999]) {
    const d = one(p)
    assert.equal(d.action, D.REJECT); assert.equal(d.reason, R.BELOW_REJECT_THRESHOLD); assert.equal(d.confidence, p)
  }
  for (const p of [0.5, 0.55, 0.65, 2 / 3 - 1e-9]) {
    const d = one(p)
    assert.equal(d.action, D.ABSTAIN); assert.equal(d.reason, R.UNCERTAIN_BAND); assert.equal(d.confidence, p)
  }
  for (const p of [2 / 3, 0.7, 0.9, 1]) {
    const d = one(p)
    assert.equal(d.action, D.SELECT); assert.equal(d.reason, R.RERANK_ACCEPTED); assert.equal(d.confidenceSource, 'rerank')
    assert.equal(d.confidence, p); assert.equal(d.calibrated, true)
  }
})

test('M3CAL-03 no trusted reranker: raw dense/lexical/fused never accept', () => {
  const cases = [
    [row('raw-dense', { denseCosine: 0.999999, lexicalCoverage: 1, lexicalMatchedTerms: ['a'], fused: 0.05 }), R.UNCALIBRATED_DENSE],
    [row('raw-lexical', { lexicalCoverage: 0.99, lexicalMatchedTerms: ['部署', '健康'], fused: 0.049 }), R.UNCALIBRATED_LEXICAL],
    [row('untrusted-rerank', { rerankProb: 0.999, rerankRan: false, lexicalCoverage: 1 }), R.RERANK_UNTRUSTED],
    [row('nothing', { fused: 0.032 }), R.NO_CALIBRATED_SIGNAL],
  ]
  for (const [candidate, reason] of cases) {
    for (const rerankStatus of ['unavailable', 'degraded', 'skipped', undefined]) {
      const result = calibrateRelevance([candidate], rerankStatus === undefined ? {} : { rerankStatus })
      assert.deepEqual(result.selectedIds, [])
      const d = result.decisions[0]
      assert.equal(d.action, D.ABSTAIN); assert.equal(d.reason, reason); assert.equal(d.confidence, null)
      assert.equal(d.calibrated, false); assert.equal(d.rerankUsed, false); assert.equal(d.denseProfileUsed, false)
    }
  }
  assert.equal(cases[0][0].signals.rerankProb, undefined)
})

test('M3CAL-04 missing or invalid reranker scores fail closed even when status claims ok', () => {
  let d = calibrateRelevance([row('missing', { denseCosine: 0.95, lexicalCoverage: 0.9 })], { ...RERANK, ...DENSE }).decisions[0]
  assert.equal(d.action, D.ABSTAIN); assert.equal(d.reason, R.RERANK_SCORE_MISSING); assert.equal(d.rerankUsed, false)
  for (const bad of [-0.01, 1.01, Number.NaN, Infinity, '0.9']) {
    d = calibrateRelevance([row('bad', { rerankProb: bad })], RERANK).decisions[0]
    assert.equal(d.action, D.ABSTAIN); assert.equal(d.reason, R.INVALID_RERANK_PROBABILITY); assert.equal(d.confidence, null)
  }
  d = calibrateRelevance([row('bad-dense', { denseCosine: 1.2 })], DENSE).decisions[0]
  assert.equal(d.action, D.ABSTAIN); assert.equal(d.reason, R.INVALID_DENSE_COSINE); assert.equal(d.confidence, null)
})

test('M3CAL-05 raw lexical/fused evidence cannot override or numerically lift reranker confidence', () => {
  const result = calibrateRelevance([
    row('calibrated-low-lexical', { rerankProb: 0.85, lexicalCoverage: 0, lexicalMatchedTerms: [], fused: 0.001, denseCosine: 0.4 }),
    row('lexical-trap', { rerankProb: 0.4, lexicalCoverage: 0.99, lexicalMatchedTerms: ['报告', '模板', '下载'], fused: 0.05, denseCosine: 0.9 }),
    row('fused-only', { rerankProb: 0.3, lexicalCoverage: 0.7, fused: 0.049 }),
  ], RERANK)
  assert.deepEqual(result.selectedIds, ['calibrated-low-lexical'])
  const [a, b, c] = result.decisions
  assert.equal(a.confidence, 0.85); assert.equal(a.reason, R.RERANK_ACCEPTED)
  assert.equal(b.action, D.REJECT); assert.equal(b.reason, R.BELOW_REJECT_THRESHOLD); assert.equal(b.confidence, 0.4)
  assert.equal(c.action, D.REJECT); assert.equal(c.confidence, 0.3)
  assert.deepEqual(result.diagnostics.reasonCounts, { [R.RERANK_ACCEPTED]: 1, [R.BELOW_REJECT_THRESHOLD]: 2 })
})

test('M3CAL-06 top candidate abstains when its lead over nearest credible contender is under margin', () => {
  let result = calibrateRelevance([row('A', { rerankProb: 0.7, fused: 0.04 }), row('B', { rerankProb: 0.68, fused: 0.02 })], RERANK)
  assert.deepEqual(result.selectedIds, [])
  assert.equal(result.decisions[0].action, D.ABSTAIN); assert.equal(result.decisions[0].reason, R.AMBIGUOUS_MARGIN)
  assert.equal(result.decisions[1].action, D.ABSTAIN); assert.equal(result.decisions[1].reason, R.TOP_AMBIGUOUS)
  // A low-probability runner-up (< reject boundary) is not a credible contender.
  result = calibrateRelevance([row('A', { rerankProb: 0.78 }), row('B', { rerankProb: 0.55 })], RERANK)
  assert.deepEqual(result.selectedIds, ['A'])
  assert.equal(result.decisions[1].reason, R.UNCERTAIN_BAND)
  // Exactly the minimum margin is accepted (0.78 - 0.60 = 0.18 >= 0.10).
  result = calibrateRelevance([row('A', { rerankProb: 0.78 }), row('B', { rerankProb: 0.6 })], RERANK)
  assert.deepEqual(result.selectedIds, ['A'])
  assert.equal(result.decisions[1].reason, R.UNCERTAIN_BAND)
})

test('M3CAL-07 default single slot rejects second high-confidence candidate explicitly', () => {
  const result = calibrateRelevance([row('A', { rerankProb: 1 }), row('B', { rerankProb: 0.875 }), row('C', { rerankProb: 0.6 })], RERANK)
  assert.deepEqual(result.selectedIds, ['A'])
  assert.equal(result.decisions[1].action, D.ABSTAIN); assert.equal(result.decisions[1].reason, R.MAX_SELECTED_REACHED)
  assert.equal(result.decisions[2].reason, R.UNCERTAIN_BAND)
})

test('M3CAL-08 opt-in two slots require strongProbability=0.8 and an independent margin', () => {
  const two = { ...RERANK, policy: { maxSelected: 2 } }
  let result = calibrateRelevance([row('A', { rerankProb: 1 }), row('B', { rerankProb: 0.875 }), row('C', { rerankProb: 0.6 })], two)
  assert.deepEqual(result.selectedIds, ['A', 'B'])
  assert.equal(result.decisions[0].reason, R.RERANK_ACCEPTED)
  assert.equal(result.decisions[1].reason, R.RERANK_SECOND_STRONG)
  assert.equal(result.decisions[2].reason, R.UNCERTAIN_BAND)
  result = calibrateRelevance([row('A', { rerankProb: 1 }), row('B', { rerankProb: 0.78 }), row('C', { rerankProb: 0.6 })], two)
  assert.deepEqual(result.selectedIds, ['A'])
  assert.equal(result.decisions[1].reason, R.SECOND_NOT_STRONG)
  // B and C are too close to choose one for the second slot. Do not promote C arbitrarily.
  result = calibrateRelevance([row('A', { rerankProb: 1 }), row('B', { rerankProb: 0.875 }), row('C', { rerankProb: 0.83 }), row('D', { rerankProb: 0.6 })], two)
  assert.deepEqual(result.selectedIds, ['A'])
  assert.equal(result.decisions[1].reason, R.MARGIN_TOO_SMALL)
  assert.equal(result.decisions[2].reason, R.TOP_AMBIGUOUS)
  assert.equal(result.decisions[3].reason, R.UNCERTAIN_BAND)
})

test('M3CAL-09 dense calibration is opt-in, model-key bound, deterministic logistic; unknown model never applies', () => {
  const oneSigmoid = 1 / (1 + Math.exp(-1))
  assert.ok(Math.abs(denseCosineToProbability(0.7, PROFILE) - oneSigmoid) < 1e-12)
  assert.equal(denseCosineToProbability(0.65, PROFILE), 0.5)
  assert.equal(denseCosineToProbability(1.01, PROFILE), null)
  throwsCode(() => denseCosineToProbability(0.7, null), C.INVALID_INPUT)
  const profile = validateDenseCalibration(PROFILE)
  assert.equal(Object.isFrozen(profile), true)
  for (const bad of ['p', { modelKey: '', center: 0.5, scale: 0.1 }, { modelKey: 'm', center: 1.1, scale: 0.1 }, { modelKey: 'm', center: 0.5, scale: 0 }, { modelKey: 'm', center: 0.5, scale: -1 }]) {
    throwsCode(() => validateDenseCalibration(bad), C.INVALID_INPUT)
  }
  let result = calibrateRelevance([row('semantic', { denseCosine: 0.7, lexicalCoverage: 0, fused: 0.001 }), row('lexical-trap', { denseCosine: 0.67, lexicalCoverage: 0.96, lexicalMatchedTerms: ['x', 'y'], fused: 0.05 })], DENSE)
  assert.equal(result.context.denseProfileState, 'matched'); assert.equal(result.context.denseProfileUsed, true)
  assert.deepEqual(result.selectedIds, ['semantic'])
  assert.equal(result.decisions[0].confidenceSource, 'dense-profile'); assert.equal(result.decisions[0].reason, R.DENSE_PROFILE_ACCEPTED)
  assert.ok(Math.abs(result.decisions[0].confidence - 0.7310585786300049) < 1e-12)
  assert.equal(result.decisions[1].action, D.ABSTAIN); assert.equal(result.decisions[1].reason, R.UNCERTAIN_BAND); assert.equal(result.decisions[1].confidenceSource, 'dense-profile')
  assert.ok(result.decisions[1].confidence < DEFAULT_RELEVANCE_POLICY.acceptProbability)
  // Without an explicit profile raw dense never accepts.
  result = calibrateRelevance([row('semantic', { denseCosine: 0.7 })], { denseModelKey: PROFILE.modelKey })
  assert.deepEqual(result.selectedIds, []); assert.equal(result.decisions[0].reason, R.UNCALIBRATED_DENSE)
  // A profile for another model key fails closed, even at cosine 0.999.
  result = calibrateRelevance([row('x', { denseCosine: 0.999 })], { denseModelKey: 'different-model', denseCalibration: PROFILE })
  assert.deepEqual(result.selectedIds, []); assert.equal(result.context.denseProfileState, 'mismatch'); assert.equal(result.decisions[0].reason, R.DENSE_PROFILE_MODEL_MISMATCH)
})

test('M3CAL-10 degraded reranker is ignored; explicitly configured dense profile may be fallback only', () => {
  let result = calibrateRelevance([row('x', { rerankProb: 0.999, denseCosine: 0.7 })], { rerankStatus: 'degraded' })
  assert.deepEqual(result.selectedIds, []); assert.equal(result.decisions[0].reason, R.RERANK_UNTRUSTED); assert.equal(result.decisions[0].confidence, null)
  result = calibrateRelevance([row('x', { rerankProb: 0.999, denseCosine: 0.7 })], { rerankStatus: 'degraded', ...DENSE })
  assert.deepEqual(result.selectedIds, ['x']); assert.equal(result.decisions[0].confidenceSource, 'dense-profile'); assert.equal(result.decisions[0].rerankUsed, false); assert.equal(result.decisions[0].denseProfileUsed, true)
  assert.ok(result.decisions[0].confidence < 0.999)
})

test('M3CAL-11 structural anchors are explicit, ordered ahead of associations, and never bypass correction vetoes', () => {
  const candidates = [
    row('calibrated', { rerankProb: 0.85 })
    ,{ id: 'anchor-vetoed', structural: true, correctionVetoed: true, signals: { rerankProb: 0.99 } }
    ,{ id: 'anchor-good', structural: true, signals: { rerankProb: 0.1 } }
  ]
  const result = calibrateRelevance(candidates, RERANK)
  assert.deepEqual(result.selectedIds, ['anchor-good', 'calibrated'])
  const [cal, vetoed, anchor] = result.decisions
  assert.equal(vetoed.action, D.REJECT); assert.equal(vetoed.reason, R.CORRECTION_VETO); assert.equal(vetoed.confidence, null)
  assert.equal(anchor.action, D.SELECT); assert.equal(anchor.reason, R.ANCHOR_EXACT); assert.equal(anchor.confidenceSource, 'anchor'); assert.equal(anchor.confidence, 1)
  assert.equal(cal.action, D.SELECT); assert.equal(cal.reason, R.RERANK_ACCEPTED)
  assert.deepEqual(result.ranking, ['anchor-good', 'calibrated'])
  assert.equal(result.diagnostics.anchorCount, 1); assert.equal(result.diagnostics.calibratedSelectedCount, 1)
  // Correction veto also beats calibrated confidence and raw lexical evidence.
  let veto = calibrateRelevance([{ id: 'bad', correctionVetoed: true, rerankProb: 1, denseCosine: 1, lexicalCoverage: 1 }], RERANK)
  assert.deepEqual(veto.selectedIds, []); assert.equal(veto.decisions[0].action, D.REJECT); assert.equal(veto.decisions[0].reason, R.CORRECTION_VETO)
  // A policy may disable structural anchor recovery; anchors then never select.
  let noAnchors = calibrateRelevance([{ id: 'anchor', structural: true }, row('calibrated', { rerankProb: 0.85 })], { ...RERANK, policy: { allowStructuralAnchors: false } })
  assert.deepEqual(noAnchors.selectedIds, ['calibrated'])
  assert.equal(noAnchors.decisions[0].reason, R.NO_CALIBRATED_SIGNAL)
})

test('M3CAL-12 inputs/outputs are not shared, deterministic, and malformed inputs fail with typed errors', () => {
  const input = [row('b', { rerankProb: 0.7, lexicalMatchedTerms: ['z', 'a', 'z'] }), row('a', { rerankProb: 0.55, lexicalCoverage: 2 })]
  const options = { rerankStatus: 'ok', policy: { maxSelected: 1 } }
  const inputBefore = structuredClone(input); const optionsBefore = structuredClone(options)
  const first = calibrateRelevance(input, options); const second = calibrateRelevance(input, options)
  assert.deepEqual(input, inputBefore); assert.deepEqual(options, optionsBefore)
  assert.deepEqual(first, second)
  assert.deepEqual(first.decisions[0].lexicalMatchedTerms, ['a', 'z'])
  assert.deepEqual(first.decisions[0].lexicalCoverage, null)
  assert.equal(first.decisions[1].lexicalCoverage, 1)
  assert.deepEqual(first.selectedIds, ['b'])
  // Mutating a returned decision cannot poison a later call.
  first.decisions[0].action = 'reject'; first.policy.maxSelected = 2
  assert.deepEqual(calibrateRelevance(input, options).selectedIds, ['b'])
  assert.equal(DEFAULT_RELEVANCE_POLICY.maxSelected, 1)
  for (const bad of [null, {}, 'x']) throwsCode(() => calibrateRelevance(bad), C.INVALID_INPUT)
  for (const bad of [null, {}, { id: '' }, { id: 1 }]) throwsCode(() => calibrateRelevance([bad]), C.INVALID_INPUT)
  throwsCode(() => calibrateRelevance([row('dup', {}), row('dup', { rerankProb: 0.9 })], RERANK), C.INVALID_INPUT)
  throwsCode(() => calibrateRelevance([], null), C.INVALID_INPUT)
  const empty = calibrateRelevance([], RERANK)
  assert.deepEqual(empty.selectedIds, []); assert.deepEqual(empty.decisions, [])
  assert.equal(empty.diagnostics.candidateCount, 0); assert.equal(empty.diagnostics.selectedCount, 0)
})
