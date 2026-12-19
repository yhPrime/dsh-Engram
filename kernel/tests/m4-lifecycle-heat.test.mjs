import test from 'node:test'
import assert from 'node:assert/strict'
import {
  HEAT_POLICY_VERSION, HEAT_CODES, HeatError, SIGNAL_KINDS, DEFAULT_HEAT_POLICY,
  normalizeHeatPolicy, heatPolicyHash, normalizeSignal, normalizeSignals, computeHeat,
  extractFeedbackSignals, groupFeedbackSignals, canonicalJson
} from '../m4/heat.js'

const NOW = Date.parse('2026-12-19T04:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
function sig(signalId, kind, at = NOW, extra = {}) { return { signalId, kind, at, ...extra } }
function code(c) { return e => { assert.ok(e instanceof HeatError); assert.equal(e.code, c); return true } }

test('heat defaults are frozen, versioned, uncalibrated and hash-stable', () => {
  assert.equal(HEAT_POLICY_VERSION, 'm4-heat-v1-uncalibrated')
  assert.equal(DEFAULT_HEAT_POLICY.calibrated, false)
  assert.equal(DEFAULT_HEAT_POLICY.version, HEAT_POLICY_VERSION)
  assert.ok(Object.isFrozen(DEFAULT_HEAT_POLICY) && Object.isFrozen(DEFAULT_HEAT_POLICY.weights) && Object.isFrozen(DEFAULT_HEAT_POLICY.thresholds))
  assert.deepEqual([...SIGNAL_KINDS], ['use', 'adoption', 'helpful', 'unhelpful', 'incorrect', 'correction', 'disputed'])
  const n = normalizeHeatPolicy({})
  assert.deepEqual(n, DEFAULT_HEAT_POLICY)
  assert.match(heatPolicyHash(n), /^[0-9a-f]{64}$/)
  assert.equal(heatPolicyHash({}), heatPolicyHash(DEFAULT_HEAT_POLICY))
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}')
})

test('policy tuning is bounded and changes the policy hash', () => {
  const tuned = normalizeHeatPolicy({ version: 'test-hot-v2', calibrated: true, halfLifeMs: 7 * DAY, saturation: 1, thresholds: { hotMin: 0.5, warmMin: 0.2 }, weights: { use: 2 }, modelWeightFactor: 0.1, maxWeight: 6, maxSignals: 100 })
  assert.equal(tuned.version, 'test-hot-v2')
  assert.equal(tuned.calibrated, true)
  assert.equal(tuned.halfLifeMs, 7 * DAY)
  assert.equal(tuned.saturation, 1)
  assert.deepEqual(tuned.thresholds, { hotMin: 0.5, warmMin: 0.2 })
  assert.equal(tuned.weights.use, 2)
  assert.equal(tuned.weights.adoption, 2)
  assert.equal(tuned.modelWeightFactor, 0.1)
  assert.equal(tuned.maxWeight, 6)
  assert.equal(tuned.maxSignals, 100)
  assert.notEqual(heatPolicyHash(tuned), heatPolicyHash(DEFAULT_HEAT_POLICY))
  assert.notEqual(heatPolicyHash({ version: 'v2' }), heatPolicyHash(DEFAULT_HEAT_POLICY))
  const ts = Date.now()
  for (const bad of [null, [], 'x', { extra: 1 }, { halfLifeMs: 0 }, { halfLifeMs: -1 }, { halfLifeMs: NaN }, { saturation: 0 }, { saturation: Infinity }, { thresholds: { warmMin: 0.6, hotMin: 0.6 } }, { thresholds: { hotMin: 1.2 } }, { thresholds: { warmMin: -0.1 } }, { weights: { nope: 1 } }, { weights: { use: -1 } }, { weights: { use: 101 } }, { weights: [] }, { modelWeightFactor: -0.1 }, { modelWeightFactor: 1.1 }, { maxWeight: 0 }, { maxSignals: 0 }, { maxSignals: 1.5 }, { calibrated: 'false' }, { version: '' }]) {
    assert.throws(() => normalizeHeatPolicy(bad), code(HEAT_CODES.INVALID_POLICY))
  }
  assert.ok(ts > 0)
})

test('computeHeat scores positive evidence with explicit decay, saturation and thresholds', () => {
  const none = computeHeat([], { now: NOW })
  assert.deepEqual({ score: none.heatScore, band: none.thermalBand, usefulness: none.usefulness, useCount: none.useCount, lastUsedAt: none.lastUsedAt, signalCount: none.signalCount }, { score: 0, band: 'cold', usefulness: 0, useCount: 0, lastUsedAt: null, signalCount: 0 })
  assert.equal(none.policyVersion, HEAT_POLICY_VERSION)
  assert.equal(none.calibrated, false)
  assert.equal(none.computedAt, new Date(NOW).toISOString())
  assert.equal(none.policyHash, heatPolicyHash(DEFAULT_HEAT_POLICY))
  const use = computeHeat([sig('s1', 'use')], { now: NOW })
  assert.equal(use.heatScore, 0.285714286)
  assert.equal(use.thermalBand, 'warm')
  assert.equal(use.useCount, 1)
  assert.equal(use.lastUsedAt, new Date(NOW).toISOString())
  assert.equal(use.usefulness, 1)
  const adoption = computeHeat([sig('s1', 'adoption')], { now: NOW })
  assert.equal(adoption.heatScore, 0.444444444)
  assert.equal(adoption.thermalBand, 'warm')
  const hot = computeHeat([sig('s1', 'adoption'), sig('s2', 'adoption')], { now: NOW })
  assert.equal(hot.heatScore, 0.615384615)
  assert.equal(hot.thermalBand, 'hot')
  assert.equal(hot.useCount, 2)
  const half = computeHeat([sig('s1', 'use', NOW - 14 * DAY)], { now: NOW })
  assert.equal(half.positiveWeight, 0.5)
  assert.equal(half.heatScore, 0.166666667)
  assert.equal(half.thermalBand, 'cold')
  const quarter = computeHeat([sig('s1', 'helpful', NOW - 28 * DAY)], { now: NOW })
  assert.equal(quarter.positiveWeight, 0.375)
  assert.equal(quarter.heatScore, 0.130434783)
  const future = computeHeat([sig('s1', 'use', NOW + 5 * DAY)], { now: NOW })
  assert.equal(future.positiveWeight, 1)
  assert.equal(future.heatScore, use.heatScore)
  const explicitWeight = computeHeat([sig('s1', 'use', NOW, { weight: 3 })], { now: NOW })
  assert.equal(explicitWeight.heatScore, 0.545454545)
  assert.equal(explicitWeight.thermalBand, 'warm')
  const zeroWeight = computeHeat([sig('s1', 'use', NOW, { weight: 0 })], { now: NOW })
  assert.equal(zeroWeight.heatScore, 0)
  assert.equal(zeroWeight.useCount, 1)
})

test('negative evidence subtracts from positive and never yields a negative heat score', () => {
  const mixed = computeHeat([sig('s1', 'helpful'), sig('s2', 'unhelpful')], { now: NOW })
  assert.equal(mixed.positiveWeight, 1.5)
  assert.equal(mixed.negativeWeight, 1)
  assert.equal(mixed.heatScore, 0.166666667)
  assert.equal(mixed.thermalBand, 'cold')
  assert.equal(mixed.usefulness, 0.2)
  const neg = computeHeat([sig('s1', 'correction')], { now: NOW })
  assert.equal(neg.heatScore, 0)
  assert.equal(neg.usefulness, -1)
  assert.equal(neg.useCount, 0)
  const outweighed = computeHeat([sig('s1', 'use'), sig('s2', 'incorrect'), sig('s3', 'disputed')], { now: NOW })
  assert.equal(outweighed.positiveWeight, 1)
  assert.equal(outweighed.negativeWeight, 2.5)
  assert.equal(outweighed.heatScore, 0)
  assert.equal(outweighed.usefulness, -0.428571429)
})

test('model feedback is low-weight evidence and cannot masquerade as user/trusted usage', () => {
  const model = computeHeat([sig('m1', 'helpful', NOW, { actorKind: 'model', actorId: 'model:a' })], { now: NOW })
  assert.equal(model.positiveWeight, 0.375)
  assert.equal(model.heatScore, 0.130434783)
  assert.equal(model.thermalBand, 'cold')
  assert.equal(model.usefulness, 1)
  const correction = computeHeat([sig('m1', 'correction', NOW, { actorKind: 'model' })], { now: NOW })
  assert.equal(correction.negativeWeight, 0.5)
  const weightedModel = computeHeat([sig('m1', 'helpful', NOW, { actorKind: 'model', weight: 4 })], { now: NOW })
  assert.equal(weightedModel.positiveWeight, 1)
  const user = computeHeat([sig('u1', 'helpful', NOW, { actorKind: 'user' })], { now: NOW })
  assert.equal(user.positiveWeight, 1.5)
  assert.equal(user.heatScore, 0.375)
  assert.equal(user.thermalBand, 'warm')
  const lastUse = new Date(NOW - 1000).toISOString()
  const uses = computeHeat([sig('a', 'use', NOW), sig('b', 'adoption', NOW - 1000), sig('c', 'helpful', NOW - 2000)], { now: NOW })
  assert.equal(uses.useCount, 2)
  assert.equal(uses.lastUsedAt, new Date(NOW).toISOString())
  const oldUse = computeHeat([sig('a', 'adoption', NOW - 1000), sig('b', 'use', NOW)], { now: NOW })
  assert.equal(oldUse.lastUsedAt, new Date(NOW).toISOString())
  assert.ok(lastUse < new Date(NOW).toISOString())
})

test('signal validation, dedupe, ordering and limits are strict', () => {
  const n = normalizeSignal({ signalId: ' s1 ', kind: 'use', at: '2026-12-19T04:00:00.000Z', actorKind: 'user', actorId: 'u1', sourceRef: 'turn:1', weight: 2 })
  assert.equal(n.signalId, 's1')
  assert.equal(n.atMs, NOW)
  assert.equal(n.at, new Date(NOW).toISOString())
  assert.equal(n.weight, 2)
  assert.ok(Object.isFrozen(n))
  const ordered = normalizeSignals([sig('b', 'use', NOW), sig('a', 'use', NOW - 10), sig('c', 'use', NOW - 10)])
  assert.deepEqual(ordered.map(s => s.signalId), ['a', 'c', 'b'])
  const dedup = normalizeSignals([sig('x', 'use', NOW), sig('x', 'use', NOW)])
  assert.equal(dedup.length, 1)
  assert.throws(() => normalizeSignals([sig('x', 'use', NOW), sig('x', 'helpful', NOW)]), e => e instanceof HeatError && e.code === HEAT_CODES.INVALID_SIGNAL && /conflicting duplicate/.test(e.message))
  assert.throws(() => normalizeSignals([sig('x', 'use', NOW), sig('x', 'use', NOW, { weight: 2 })]), code(HEAT_CODES.INVALID_SIGNAL))
  const badSignals = [null, [], 'x', {}, { signalId: '', kind: 'use', at: NOW }, { signalId: 'x', kind: 'unknown', at: NOW }, { signalId: 'x', kind: 'use' }, { signalId: 'x', kind: 'use', at: 'not-a-date' }, { signalId: 'x', kind: 'use', at: NaN }, { signalId: 'x', kind: 'use', at: NOW, weight: -1 }, { signalId: 'x', kind: 'use', at: NOW, weight: 5.1 }, { signalId: 'x', kind: 'use', at: NOW, weight: '1' }, { signalId: 'x', kind: 'use', at: NOW, actorKind: '' }, { signalId: 'x', kind: 'use', at: NOW, actorId: 3 }, { signalId: 'x', kind: 'use', at: NOW, memoryId: 'm1' }, { signalId: 'x', kind: 'use', at: NOW, extra: true }, { signalId: 'x', kind: 'use', at: NOW, sourceRef: '' }, { signalId: 'x'.repeat(201), kind: 'use', at: NOW }]
  for (const s of badSignals) assert.throws(() => normalizeSignal(s), e => e instanceof HeatError)
  assert.throws(() => normalizeSignals(Array.from({ length: 5001 }, (_, i) => sig('s' + i, 'use', NOW))), code(HEAT_CODES.INVALID_SIGNAL))
  assert.throws(() => computeHeat([], { now: NOW, extra: true }), code(HEAT_CODES.INVALID_INPUT))
  assert.throws(() => computeHeat([], { now: 'bad' }), code(HEAT_CODES.INVALID_INPUT))
  assert.throws(() => computeHeat([], { now: NOW, policy: { saturation: 0 } }), code(HEAT_CODES.INVALID_POLICY))
  const custom = computeHeat([sig('x', 'use', NOW)], { now: NOW, policy: { version: 'v2', saturation: 1, thresholds: { hotMin: 0.5, warmMin: 0.1 }, halfLifeMs: DAY } })
  assert.equal(custom.policyVersion, 'v2')
  assert.equal(custom.heatScore, 0.5)
  assert.equal(custom.thermalBand, 'hot')
  assert.equal(custom.lastUsedAt, new Date(NOW).toISOString())
  assert.equal(computeHeat([sig('x', 'use', NOW)], { now: NOW, policy: { version: 'v2', thresholds: { hotMin: 0.5, warmMin: 0.1 } } }).thermalBand, 'warm')
  assert.equal(computeHeat([sig('x', 'use', NOW)], { now: NOW, policy: { version: 'v2', thresholds: { hotMin: 0.5, warmMin: 0.29 } } }).thermalBand, 'cold')
})

test('feedback audit extraction groups only explicit well-formed feedback rows', () => {
  const rows = [
    { auditId: 'row1', action: 'memory.feedback.recorded', targetKind: 'm4_memory', targetId: 'memA', actorKind: 'user', actorId: 'user:u1', ts: new Date(NOW).toISOString(), detail: { signalId: 's1', kind: 'helpful', at: new Date(NOW).toISOString(), sourceRef: 'turn:1' } },
    { auditId: 'row2', action: 'memory.feedback.recorded', targetKind: 'm4_memory', targetId: 'memA', actorKind: 'model', actorId: 'model:a', ts: new Date(NOW).toISOString(), detail: '{"signalId":"s2","kind":"unhelpful","at":"' + new Date(NOW).toISOString() + '"}' },
    { auditId: 'row3', action: 'memory.feedback.recorded', targetKind: 'm4_memory', targetId: 'memB', actorKind: 'user', detail: { signalId: 's3', kind: 'use', at: new Date(NOW).toISOString(), weight: 2 } },
    { auditId: 'row4', action: 'memory.feedback.recorded', targetKind: 'm4_memory', targetId: 'memB', actorKind: 'model', detail: { signalId: 's4', kind: 'correction', at: new Date(NOW).toISOString(), sourceRef: 'turn:9' } },
    { auditId: 'row5', action: 'memory.feedback.recorded', targetKind: 'm4_memory', targetId: 'memC', actorKind: 'user', detail: { signalId: 's5', kind: 'not-a-kind', at: new Date(NOW).toISOString() } },
    { auditId: 'row6', action: 'memory.feedback.recorded', targetKind: 'm4_memory', targetId: 'memC', actorKind: 'user', detail: { signalId: 's6', kind: 'use', at: 'bad-date' } },
    { auditId: 'row7', action: 'other.action', targetKind: 'm4_memory', targetId: 'memC', actorKind: 'user', detail: { signalId: 's7', kind: 'use', at: new Date(NOW).toISOString() } },
    { auditId: 'row8', action: 'memory.feedback.recorded', targetKind: 'other', targetId: 'memC', actorKind: 'user', detail: { signalId: 's8', kind: 'use', at: new Date(NOW).toISOString() } },
    { auditId: 'row9', action: 'memory.feedback.recorded', targetKind: 'm4_memory', targetId: '', actorKind: 'user', detail: { signalId: 's9', kind: 'use', at: new Date(NOW).toISOString() } },
    null, 'x', []
  ]
  const signals = extractFeedbackSignals(rows)
  assert.deepEqual(signals.map(s => s.signalId), ['s1', 's3', 's4'])
  assert.equal(signals[1].weight, 2)
  assert.equal(signals[0].memoryId, 'memA')
  assert.equal(signals[2].memoryId, 'memB')
  assert.equal(signals[2].sourceRef, 'turn:9')
  assert.deepEqual(extractFeedbackSignals(null), [])
  assert.deepEqual(extractFeedbackSignals('x'), [])
  const grouped = groupFeedbackSignals(rows)
  assert.deepEqual(Object.keys(grouped).sort(), ['memA', 'memB'])
  assert.equal(grouped.memA.length, 1)
  assert.equal('memoryId' in grouped.memA[0], false)
  assert.equal(grouped.memB.length, 2)
  const heatA = computeHeat(grouped.memA, { now: NOW })
  assert.equal(heatA.signalCount, 1)
  assert.equal(heatA.positiveWeight, 1.5)
  const heatB = computeHeat(grouped.memB, { now: NOW })
  assert.equal(heatB.signalCount, 2)
  assert.equal(heatB.positiveWeight, 2)
  assert.equal(heatB.negativeWeight, 0.5)
  assert.equal(heatB.useCount, 1)
  assert.equal(heatB.thermalBand, 'warm')
  assert.equal(heatB.heatScore, 0.375)
  assert.ok(Object.isFrozen(signals[0]))
  const before = JSON.stringify(grouped)
  computeHeat(grouped.memB, { now: NOW })
  assert.equal(JSON.stringify(grouped), before)
})
