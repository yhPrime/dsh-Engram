import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  M3_RELEVANCE_GUARD_VERSION,
  M3_RELEVANCE_GUARD_SCHEMA_VERSION,
  M3_RELEVANCE_GUARD_DEFAULT_POLICY,
  M3_RELEVANCE_GUARD_CODES,
  M3_RELEVANCE_GUARD_ACTIONS,
  M3_RELEVANCE_GUARD_REASONS,
  M3RelevanceGuardError,
  createM3RelevanceGuard,
  applyM3RelevanceGuard,
} from '../continuity/m3-relevance-guard.js'
import { RERANK_POLICY_VERSION, applyRerankerPolicy } from '../continuity/relevance-reranker-policy.js'

const MODEL = 'embeddinggemma-300m|q8-mean-5090578d9565|768'
const PROFILE = Object.freeze({
  schemaVersion: 1,
  policyVersion: RERANK_POLICY_VERSION,
  profileId: 'fixture-guard-policy',
  modelKey: MODEL,
  scoreSpace: 'raw-logit',
  maxSelected: 1,
  floorLogit: -5,
  minMargin: 1,
})
const candidate = (itemId, rawLogit, denseCosine) => ({ itemId, rawLogit, denseCosine })
const policyInput = (overrides = {}) => {
  const candidates = overrides.candidates ?? [candidate('a', 4, 0.70), candidate('b', 1, 0.80)]
  const profile = overrides.profile ?? PROFILE
  const options = overrides.options ?? { modelKey: MODEL, rerankStatus: 'ok' }
  return { policyResult: applyRerankerPolicy(candidates, profile, options), candidates }
}
const evaluate = (input, options = { enabled: true }) => applyM3RelevanceGuard(input, options)

test('M3G-01 default off bypasses the policy selection unchanged and does not need evidence', () => {
  assert.equal(M3_RELEVANCE_GUARD_VERSION, 'm3-relevance-guard-v0.1')
  assert.equal(M3_RELEVANCE_GUARD_SCHEMA_VERSION, 1)
  assert.equal(M3_RELEVANCE_GUARD_DEFAULT_POLICY.minDenseCosine, 0.70)
  const { policyResult } = policyInput({ candidates: [candidate('a', 4, 0.1), candidate('b', 1, 0.99)] })
  const input = { policyResult, candidates: null }
  const snapshot = JSON.stringify(input)
  const r = evaluate(input, {})
  assert.equal(r.enabled, false)
  assert.equal(r.action, M3_RELEVANCE_GUARD_ACTIONS.BYPASS)
  assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.DISABLED)
  assert.deepEqual(r.selectedIds, ['a'])
  assert.deepEqual(r.policySelectedIds, ['a'])
  assert.deepEqual(r.decisions, [])
  assert.equal(r.diagnostics.withheldCount, 0)
  assert.equal(r.diagnostics.candidateCount, null)
  // disabled factory form is identical and never calls the guard check
  const guard = createM3RelevanceGuard()
  assert.equal(guard.enabled, false)
  assert.deepEqual(guard.evaluate(input).selectedIds, ['a'])
  assert.equal(JSON.stringify(input), snapshot)
  // bypass tolerates missing/malformed input without inventing selections
  assert.deepEqual(applyM3RelevanceGuard(null).selectedIds, [])
  assert.deepEqual(applyM3RelevanceGuard({ policyResult: { selectedIds: ['x', 'x'] } }).selectedIds, [])
  // Setting a threshold does not enable the guard.
  assert.equal(applyM3RelevanceGuard(input, { minDenseCosine: 0.99 }).action, M3_RELEVANCE_GUARD_ACTIONS.BYPASS)
})

test('M3G-02 enabled passes at/above the dense floor and abstains below it while retaining policy output', () => {
  const above = policyInput({ candidates: [candidate('a', 4, 0.70), candidate('b', 1, 0.80)] })
  const pass = evaluate(above)
  assert.equal(pass.enabled, true)
  assert.equal(pass.action, M3_RELEVANCE_GUARD_ACTIONS.PASS)
  assert.equal(pass.reason, M3_RELEVANCE_GUARD_REASONS.ACCEPTED)
  assert.deepEqual(pass.selectedIds, ['a'])
  assert.deepEqual(pass.policySelectedIds, ['a'])
  assert.equal(pass.policy.minDenseCosine, 0.70)
  assert.equal(pass.decisions.length, 1)
  assert.equal(pass.decisions[0].action, 'pass')
  assert.equal(pass.decisions[0].evidence.itemId, 'a')
  assert.equal(pass.decisions[0].evidence.rawLogit, 4)
  assert.equal(pass.decisions[0].evidence.denseCosine, 0.70)
  assert.equal(pass.decisions[0].evidence.minDenseCosine, 0.70)
  assert.equal(pass.decisions[0].evidence.denseClearance, 0)
  assert.equal(pass.diagnostics.withheldCount, 0)

  const below = policyInput({ candidates: [candidate('a', 4, 0.699999), candidate('b', 1, 0.80)] })
  // The archived policy alone accepts this raw-logit top; the extra guard floor is what withholds it.
  assert.deepEqual(below.policyResult.selectedIds, ['a'])
  const hold = evaluate(below)
  assert.equal(hold.action, M3_RELEVANCE_GUARD_ACTIONS.ABSTAIN)
  assert.equal(hold.reason, M3_RELEVANCE_GUARD_REASONS.BELOW_DENSE_SUPPORT_FLOOR)
  assert.deepEqual(hold.selectedIds, [])
  assert.deepEqual(hold.policySelectedIds, ['a'])
  assert.equal(hold.diagnostics.policySelectedCount, 1)
  assert.equal(hold.diagnostics.selectedCount, 0)
  assert.equal(hold.diagnostics.withheldCount, 1)
  assert.equal(hold.decisions[0].evidence.denseCosine, 0.699999)
  assert.ok(hold.decisions[0].evidence.denseClearance < 0)
  assert.equal(hold.decisions[0].action, 'abstain')
})

test('M3G-03 custom floor is explicit and only enabled mode applies it', () => {
  const input = policyInput({ candidates: [candidate('a', 4, 0.7554), candidate('b', 1, 0.60)] })
  assert.equal(evaluate(input).action, M3_RELEVANCE_GUARD_ACTIONS.PASS)
  const strict = createM3RelevanceGuard({ enabled: true, minDenseCosine: 0.80 })
  const held = strict.evaluate(input)
  assert.equal(held.action, M3_RELEVANCE_GUARD_ACTIONS.ABSTAIN)
  assert.equal(held.reason, M3_RELEVANCE_GUARD_REASONS.BELOW_DENSE_SUPPORT_FLOOR)
  assert.deepEqual(held.selectedIds, [])
  assert.equal(held.policy.minDenseCosine, 0.80)
  // Boundary inclusivity for the configured floor itself.
  assert.equal(evaluate(policyInput({ candidates: [candidate('a', 4, 0.80), candidate('b', 1, 0.2)] }), { enabled: true, minDenseCosine: 0.80 }).action, 'pass')
})

test('M3G-04 enabled mode withholds a policy that made no selection', () => {
  for (const reason of ['below-floor-logit', 'ambiguous-margin']) {
    const candidates = reason === 'below-floor-logit'
      ? [candidate('a', -5.0001, 0.99), candidate('b', -5.2, 0.99)]
      : [candidate('a', 4, 0.99), candidate('b', 3.5, 0.99)]
    const { policyResult } = policyInput({ candidates })
    assert.deepEqual(policyResult.selectedIds, [])
    const r = evaluate({ policyResult, candidates })
    assert.equal(r.action, M3_RELEVANCE_GUARD_ACTIONS.ABSTAIN)
    assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.POLICY_ABSTAINED)
    assert.deepEqual(r.selectedIds, [])
    assert.deepEqual(r.policySelectedIds, [])
    assert.deepEqual(r.decisions, [])
  }
})

test('M3G-05 missing, non-finite or out-of-range dense evidence fails closed', () => {
  const cases = [
    candidate('a', 4, null),
    candidate('a', 4, undefined),
    candidate('a', 4, NaN),
    candidate('a', 4, Infinity),
    candidate('a', 4, 1.01),
    candidate('a', 4, -1.01),
  ]
  for (const top of cases) {
    // Some raw values would be rejected loudly by the policy itself. Build a
    // valid policy result, then feed the guard malformed raw evidence to
    // exercise its independent fail-closed check; it must never pass it through.
    const { policyResult } = policyInput()
    const r = evaluate({ policyResult, candidates: [top, candidate('b', 1, 0.8)] })
    assert.deepEqual(r.selectedIds, [], 'must not select for dense=' + String(top.denseCosine))
    assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.DENSE_SUPPORT_UNAVAILABLE)
    assert.equal(r.decisions[0].reason, M3_RELEVANCE_GUARD_REASONS.DENSE_SUPPORT_UNAVAILABLE)
  }
  // Valid dense in the raw candidate but the policy ranking lost it.
  for (const lostDense of [null, NaN, Infinity, 1.01]) {
    const { policyResult, candidates } = policyInput()
    policyResult.ranking.find(r => r.itemId === 'a').denseCosine = lostDense
    const lost = evaluate({ policyResult, candidates })
    assert.equal(lost.reason, M3_RELEVANCE_GUARD_REASONS.DENSE_SUPPORT_UNAVAILABLE)
    assert.deepEqual(lost.selectedIds, [])
    assert.deepEqual(lost.policySelectedIds, ['a'])
  }
})

test('M3G-06 policy/candidate feature mismatch or missing/duplicate candidate evidence fails closed', () => {
  // rawLogit in the policy result no longer matches the raw candidate evidence.
  {
    const { policyResult, candidates } = policyInput()
    const r = evaluate({ policyResult, candidates: [candidate('a', 4.0000001, 0.70), candidate('b', 1, 0.80)] })
    assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.POLICY_FEATURE_MISMATCH)
    assert.deepEqual(r.selectedIds, [])
    assert.deepEqual(r.policySelectedIds, ['a'])
  }
  // denseCosine differs between policy ranking and raw candidate.
  {
    const { policyResult, candidates } = policyInput()
    candidates[0].denseCosine = 0.95 // raw now looks strong but policy saw 0.70; must not let it pass
    const r = evaluate({ policyResult, candidates })
    assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.POLICY_FEATURE_MISMATCH)
    assert.deepEqual(r.selectedIds, [])
  }
  // Raw candidate with dense changed weaker than the policy's own ranking evidence.
  {
    const { policyResult, candidates } = policyInput()
    candidates[0].denseCosine = 0.20
    const r = evaluate({ policyResult, candidates })
    assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.POLICY_FEATURE_MISMATCH)
    assert.deepEqual(r.selectedIds, [])
  }
  // Candidate missing.
  {
    const { policyResult, candidates } = policyInput()
    const r = evaluate({ policyResult, candidates: candidates.filter(c => c.itemId !== 'a') })
    assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.CANDIDATE_EVIDENCE_MISSING)
    assert.deepEqual(r.selectedIds, [])
    assert.equal(r.decisions[0].action, 'abstain')
  }
  // Duplicate candidate id.
  {
    const { policyResult, candidates } = policyInput()
    const r = evaluate({ policyResult, candidates: [...candidates, candidate('a', 4, 0.9)] })
    assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.CANDIDATE_EVIDENCE_AMBIGUOUS)
    assert.deepEqual(r.selectedIds, [])
  }
})

test('M3G-07 untrusted, multi-slot, wrong-version or structurally forged policy output fails closed', () => {
  {
    const { policyResult, candidates } = policyInput()
    // Exercise the guard even when the policy context is not trusted.
    const untrusted = { ...policyResult, context: { ...policyResult.context, trust: 'untrusted' } }
    const r = evaluate({ policyResult: untrusted, candidates })
    assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.POLICY_NOT_TRUSTED)
    assert.deepEqual(r.selectedIds, [])
  }
  {
    const { policyResult, candidates } = policyInput()
    // Multi-slot unsupported: guard v0.1 only guards a single top selection.
    const multi = { ...policyResult, selectedIds: ['a', 'a2'] }
    const r = evaluate({ policyResult: multi, candidates })
    assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.MULTI_SELECTION_UNSUPPORTED)
    assert.deepEqual(r.selectedIds, [])
  }
  {
    const { policyResult, candidates } = policyInput()
    for (const bad of [
      { ...policyResult, version: 'other-policy-v9' },
      { ...policyResult, selectedIds: 'a' },
      { ...policyResult, selectedIds: [7] },
      { ...policyResult, decisions: [] },
      { ...policyResult, decisions: policyResult.decisions.map(d => ({ ...d, action: d.action === 'select' ? 'abstain' : d.action })) },
      { ...policyResult, decisions: policyResult.decisions.map(d => ({ ...d, reason: d.action === 'select' ? 'other-reason' : d.reason })) },
      { ...policyResult, ranking: policyResult.ranking.filter(r => r.itemId !== 'a') },
      { ...policyResult, ranking: policyResult.ranking.map(r => r.itemId === 'a' ? { ...r, rawLogit: 4.5 } : r) },
    ]) {
      const r = evaluate({ policyResult: bad, candidates })
      assert.deepEqual(r.selectedIds, [])
      assert.ok([M3_RELEVANCE_GUARD_REASONS.INVALID_POLICY_RESULT, M3_RELEVANCE_GUARD_REASONS.POLICY_FEATURE_MISMATCH].includes(r.reason), 'unexpected reason ' + r.reason)
    }
    for (const input of [null, {}, { policyResult, candidates: 'not-an-array' }]) {
      const r = evaluate(input)
      assert.equal(r.reason, M3_RELEVANCE_GUARD_REASONS.INVALID_GUARD_INPUT)
      assert.deepEqual(r.selectedIds, [])
    }
  }
  // A policy that abstained for a wrong model is still simply an empty selection.
  {
    const { policyResult, candidates } = policyInput({ options: { modelKey: 'other-model', rerankStatus: 'ok' } })
    assert.deepEqual(policyResult.selectedIds, [])
    assert.equal(evaluate({ policyResult, candidates }).reason, M3_RELEVANCE_GUARD_REASONS.POLICY_ABSTAINED)
  }
})

test('M3G-08 options reject unknown/invalid values and results/inputs are not mutated', () => {
  for (const bad of [null, [], 'x', 1]) {
    assert.throws(() => createM3RelevanceGuard(bad), e => e instanceof M3RelevanceGuardError && e.code === M3_RELEVANCE_GUARD_CODES.INVALID_OPTIONS)
  }
  for (const bad of [
    { enabled: 1 }, { enabled: 'true' }, { extra: true }, { enabled: true, extra: true },
    { enabled: true, minDenseCosine: NaN }, { enabled: true, minDenseCosine: Infinity },
    { enabled: true, minDenseCosine: '0.7' }, { enabled: true, minDenseCosine: 1.01 }, { enabled: true, minDenseCosine: -1.01 },
  ]) {
    assert.throws(() => createM3RelevanceGuard(bad), e => e instanceof M3RelevanceGuardError && e.code === M3_RELEVANCE_GUARD_CODES.INVALID_OPTIONS)
  }
  for (const ok of [{ enabled: true, minDenseCosine: -1 }, { enabled: true, minDenseCosine: 1 }, { enabled: true, minDenseCosine: 0 }]) {
    assert.doesNotThrow(() => createM3RelevanceGuard(ok))
  }
  const input = policyInput()
  const snapshot = JSON.stringify(input)
  const guard = createM3RelevanceGuard({ enabled: true })
  const first = guard.evaluate(input)
  const second = guard.evaluate(input)
  assert.equal(JSON.stringify(input), snapshot)
  assert.deepEqual(first.selectedIds, second.selectedIds)
  assert.notEqual(first, second)
  assert.notEqual(first.selectedIds, second.selectedIds)
  assert.notEqual(first.decisions, second.decisions)
  assert.ok(Object.isFrozen(guard) && Object.isFrozen(guard.policy))
  assert.ok(Object.isFrozen(first) && Object.isFrozen(first.selectedIds) && Object.isFrozen(first.decisions) && Object.isFrozen(first.decisions[0].evidence))
  // Returned evidence is a snapshot, not a live view of the input objects.
  input.candidates[0].denseCosine = 0.01
  input.candidates[0].rawLogit = 99
  assert.equal(first.decisions[0].evidence.denseCosine, 0.70)
  assert.equal(first.decisions[0].evidence.rawLogit, 4)
  const bypass = applyM3RelevanceGuard({ policyResult: input.policyResult, candidates: input.candidates })
  input.policyResult.selectedIds.push('zzz')
  assert.deepEqual(bypass.selectedIds, ['a'])
})
