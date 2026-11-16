/** stepRewards 校验（0.24.1）：非法值拒绝、越界夹到 [-1,1]。 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeStepRewards, upsertExperience } from '../store.js'

function blankStore() {
  return { version: 1, types: [], experiences: [] }
}

test('normalizeStepRewards: 越界夹到 -1..1，数字字符串也收', () => {
  assert.deepEqual(normalizeStepRewards([0.5, -5, '0.25', 3]), [0.5, -1, 0.25, 1])
})

test('normalizeStepRewards: 未给/空数组视为没给', () => {
  assert.equal(normalizeStepRewards(undefined), null)
  assert.equal(normalizeStepRewards(null), null)
  assert.equal(normalizeStepRewards([]), null)
})

test('normalizeStepRewards: 非数组拒绝', () => {
  assert.throws(() => normalizeStepRewards('0.5'), /stepRewards 必须是数组/)
  assert.throws(() => normalizeStepRewards({ a: 1 }), /stepRewards 必须是数组/)
})

test('normalizeStepRewards: 非数字拒绝（null/boolean/对象/空串/NaN）', () => {
  assert.throws(() => normalizeStepRewards([null]), /stepRewards\[0\] 必须是数字/)
  assert.throws(() => normalizeStepRewards([true]), /stepRewards\[0\] 必须是数字/)
  assert.throws(() => normalizeStepRewards([{ v: 1 }]), /stepRewards\[0\] 必须是数字/)
  assert.throws(() => normalizeStepRewards(['']), /stepRewards\[0\] 必须是数字/)
  assert.throws(() => normalizeStepRewards([' ']), /stepRewards\[0\] 必须是数字/)
  assert.throws(() => normalizeStepRewards([NaN]), /stepRewards\[0\] 必须是数字/)
  assert.throws(() => normalizeStepRewards([Infinity]), /stepRewards\[0\] 必须是数字/)
})

test('upsertExperience: 分步回报越界被夹紧，整条 G 取最弱步', () => {
  const result = upsertExperience(blankStore(), {
    intent: '给插件加分步回报校验',
    action: '先写校验再跑测试',
    outcome: 'success',
    stepRewards: [0.9, -3],
  })
  assert.deepEqual(result.experience.step_rewards, [0.9, -1])
  assert.equal(result.experience.G, -1)
})

test('upsertExperience: 非法分步回报不落库', () => {
  assert.throws(() => upsertExperience(blankStore(), {
    intent: 'x',
    action: 'y',
    outcome: 'success',
    stepRewards: ['abc'],
  }), /stepRewards\[0\] 必须是数字/)
})
