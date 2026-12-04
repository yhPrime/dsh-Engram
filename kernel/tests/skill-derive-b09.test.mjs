/** 0.51 B-09：固化分组键改 family，组内按 intent 相似度取最大簇；typeName 只做过滤。 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { deriveSkillDraft } from '../skills.js'

function row(id, options = {}) {
  return {
    id,
    action: options.action || '改 client.js 设置页开关',
    intent: options.intent || '给设置页加自动记录开关',
    G: options.G === undefined ? 0.5 : options.G,
    typeName: options.typeName || 'ty_action',
    family: options.family === undefined ? '改页面' : options.family,
    tags: options.tags || [],
  }
}

test('B-09：family 分组，跨 typeName 取到 4 条经验', () => {
  const candidates = [{
    evidence: [
      row('ex_a', { typeName: 'ty_action', G: 0.6 }),
      row('ex_b', { typeName: 'ty_env', G: 0.5 }),
      row('ex_c', { typeName: 'ty_action', G: -0.4 }),
      row('ex_d', { typeName: 'ty_env', G: 0.4 }),
    ],
  }]
  const draft = deriveSkillDraft(candidates, { intent: '给设置页加自动记录开关' })
  assert.ok(draft, '同族 4 条应能归纳')
  assert.deepEqual(draft.derivedFrom.sort(), ['ex_a', 'ex_b', 'ex_c', 'ex_d'])
})

test('B-09：typeName 只做过滤（过滤后不足 3 条返回 null）', () => {
  const candidates = [{
    evidence: [
      row('ex_a', { typeName: 'ty_action' }),
      row('ex_b', { typeName: 'ty_env' }),
      row('ex_c', { typeName: 'ty_action' }),
      row('ex_d', { typeName: 'ty_env' }),
    ],
  }]
  assert.equal(deriveSkillDraft(candidates, { intent: '给设置页加自动记录开关', typeName: 'ty_env' }), null)
  assert.equal(deriveSkillDraft(candidates, { intent: '给设置页加自动记录开关', typeName: 'ty_missing' }), null)
})

test('B-09：组内按 intent 相似 ≥0.5 取最大簇，derivedFrom 只含簇内经验', () => {
  const candidates = [{
    evidence: [
      row('ex_a', { G: 0.6 }),
      row('ex_b', { G: 0.5 }),
      row('ex_c', { G: -0.3 }),
      row('ex_d', { intent: '给导出按钮加重试并补日志', action: '改导出模块加重试', G: 0.3 }),
      row('ex_e', { intent: '给导出按钮加重试并补日志', action: '改导出模块加日志', G: -0.1 }),
    ],
  }]
  const draft = deriveSkillDraft(candidates, { intent: '给设置页加自动记录开关' })
  assert.ok(draft)
  assert.deepEqual(draft.derivedFrom.sort(), ['ex_a', 'ex_b', 'ex_c'])
})

test('B-09：既有族又有空族旧行时，空族按 intent 并入最像的族', () => {
  const candidates = [{
    evidence: [
      row('ex_a', { family: '改页面', G: 0.6 }),
      row('ex_b', { family: '', tags: [], G: 0.5 }),
      row('ex_c', { family: '', tags: [], G: -0.3 }),
    ],
  }]
  const draft = deriveSkillDraft(candidates, { intent: '给设置页加自动记录开关' })
  assert.ok(draft)
  assert.deepEqual(draft.derivedFrom.sort(), ['ex_a', 'ex_b', 'ex_c'])
})

test('B-09：空族回退标签（前 2 个），跨 typeName 也能成组', () => {
  const candidates = [{
    evidence: [
      row('ex_a', { family: '', tags: ['改页面', '设置页'], typeName: 'ty_action', G: 0.6 }),
      row('ex_b', { family: '', tags: ['改页面', '设置页'], typeName: 'ty_env', G: 0.5 }),
      row('ex_c', { family: '', tags: ['改页面', '设置页'], typeName: 'ty_action', G: -0.4 }),
    ],
  }]
  const draft = deriveSkillDraft(candidates, { intent: '给设置页加自动记录开关' })
  assert.ok(draft)
  assert.deepEqual(draft.derivedFrom.sort(), ['ex_a', 'ex_b', 'ex_c'])
})
