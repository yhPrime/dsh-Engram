/**
 * 0.46.0 A2/D3：unknown 结果不进 critic。
 * 覆盖：isUnknownVerdict / normalizeUnknownMode；estimateStateValue 与 estimateActionValue 过滤 unknown；
 *       仅 unknown 的动作按「从未验证」乐观排序（attempted=true）；成功+unknown 的动作只按成功算；
 *       legacy 档保留 0.45.0 行为；rankExperiences 透传 criticUnknownMode；engram_recall 回执带 attempted。
 * Run: node kernel/tests/critic-filter-046.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  estimateActionValue,
  estimateAdvantages,
  estimateStateValue,
  isUnknownVerdict,
  normalizeUnknownMode,
} from '../kernel.js'
import { rankExperiences, readStore, upsertExperience } from '../store.js'
import { buildTools } from '../tools.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

function close(actual, expected, label) {
  assert.ok(Math.abs(Number(actual) - expected) < 1e-9, `${label}: ${actual} ≠ ${expected}`)
}

const SUCCESS_ACTION = '先定主题色再排版'
const UNKNOWN_ACTION = '直接套模板'
const INTENT = '做研学课 PPT 插页（深蓝）'
// 同一意图 + 不同做法 + 都是非负回报时，0.45 的近似替换会把先记的那条标 superseded；
// 用两条高相似但不足 0.9 的意图，既让两条都留在库里，又能同时被召回。
const SIBLING_INTENT = '做研学课 PPT 插页（浅色）'

const at = (id, action, outcome, G, similarity) => ({ experience: { id, action, outcome, G }, similarity })

// 3 条成功 + 5 条 unknown；两个动作不同。
const NEIGHBORS = [
  at('s1', SUCCESS_ACTION, 'success', 0.8, 0.9),
  at('s2', SUCCESS_ACTION, 'success', 0.8, 0.8),
  at('s3', SUCCESS_ACTION, 'success', 0.8, 0.7),
  at('u1', UNKNOWN_ACTION, 'unknown', 0, 0.6),
  at('u2', UNKNOWN_ACTION, 'unknown', 0, 0.6),
  at('u3', UNKNOWN_ACTION, 'unknown', 0, 0.6),
  at('u4', UNKNOWN_ACTION, 'unknown', 0, 0.6),
  at('u5', UNKNOWN_ACTION, 'unknown', 0, 0.6),
]

// 同一动作：1 成功 + 2 unknown。
const MIXED = [
  at('m1', SUCCESS_ACTION, 'success', 0.8, 0.9),
  at('m2', SUCCESS_ACTION, 'unknown', 0, 0.6),
  at('m3', SUCCESS_ACTION, 'unknown', 0, 0.5),
]

const tempStore = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-critic-'))
  return { dir, store: readStore(dir) }
}

const byAction = (ranked, action) => (ranked.candidates || []).find((item) => item.action === action)

/* ------------------------------------------------ 归一 ------ */

check('isUnknownVerdict：只认 outcome=unknown；normalizeUnknownMode 只认 legacy', () => {
  assert.equal(isUnknownVerdict({ outcome: 'unknown' }), true)
  assert.equal(isUnknownVerdict({ outcome: 'success' }), false)
  assert.equal(isUnknownVerdict({ outcome: 'failed' }), false)
  assert.equal(isUnknownVerdict(null), false)
  assert.equal(normalizeUnknownMode('legacy'), 'legacy')
  assert.equal(normalizeUnknownMode(' LEGACY '), 'legacy')
  assert.equal(normalizeUnknownMode('filter'), 'filter')
  assert.equal(normalizeUnknownMode(undefined), 'filter')
  assert.equal(normalizeUnknownMode('bogus'), 'filter')
})

/* --------------------------------------- state / action value ------ */

check('estimateStateValue：3 success + 5 unknown → 0.8（legacy 0.3）', () => {
  close(estimateStateValue(NEIGHBORS), 0.8, 'V filter')
  close(estimateStateValue(NEIGHBORS, { unknownMode: 'legacy' }), 0.3, 'V legacy')
})

check('仅 unknown 的动作按未验证处理：q=0.8、support=0、attempted=true', () => {
  const est = estimateActionValue(UNKNOWN_ACTION, NEIGHBORS)
  assert.equal(est.unverified, true)
  assert.equal(est.attempted, true)
  assert.equal(est.support, 0)
  close(est.q, 0.8, 'q')
  const legacy = estimateActionValue(UNKNOWN_ACTION, NEIGHBORS, undefined, { unknownMode: 'legacy' })
  assert.equal(legacy.unverified, false)
  assert.equal(legacy.attempted, false)
  assert.equal(legacy.support, 5)
  close(legacy.q, 0, 'q legacy')
})

check('已验证动作不受过滤影响：support=3、q=0.8、attempted=false', () => {
  for (const options of [{}, { unknownMode: 'legacy' }]) {
    const est = estimateActionValue(SUCCESS_ACTION, NEIGHBORS, undefined, options)
    assert.equal(est.unverified, false)
    assert.equal(est.attempted, false)
    assert.equal(est.support, 3)
    close(est.q, 0.8, 'q')
  }
})

check('从未出现过的动作：filter 用 V̂=0.8，legacy 用 V̂=0.3（回退等价）', () => {
  const filter = estimateActionValue('从没做过的动作', NEIGHBORS)
  assert.equal(filter.unverified, true)
  assert.equal(filter.attempted, false)
  close(filter.q, 0.8, 'q filter')
  const legacy = estimateActionValue('从没做过的动作', NEIGHBORS, undefined, { unknownMode: 'legacy' })
  assert.equal(legacy.attempted, false)
  close(legacy.q, 0.3625, 'q legacy = V̂ 0.3 + α/8 0.0625')
})

check('全 unknown：V=0，动作 q=0.5、support=0、attempted=true', () => {
  const onlyUnknown = NEIGHBORS.filter((item) => item.experience.outcome === 'unknown')
  close(estimateStateValue(onlyUnknown), 0, 'V')
  const est = estimateActionValue(UNKNOWN_ACTION, onlyUnknown)
  assert.equal(est.unverified, true)
  assert.equal(est.attempted, true)
  assert.equal(est.support, 0)
  close(est.q, 0.5, 'q')
})

check('同动作 1 成功 + 2 unknown：只按成功算（support=1、q=0.8）；legacy 仍算 3 条', () => {
  close(estimateStateValue(MIXED), 0.8, 'V filter')
  const filter = estimateActionValue(SUCCESS_ACTION, MIXED)
  assert.equal(filter.support, 1)
  assert.equal(filter.attempted, false)
  close(filter.q, 0.8, 'q filter')
  close(estimateStateValue(MIXED, { unknownMode: 'legacy' }), 0.8 / 3, 'V legacy')
  const legacy = estimateActionValue(SUCCESS_ACTION, MIXED, undefined, { unknownMode: 'legacy' })
  assert.equal(legacy.support, 3)
  close(legacy.q, 0.36, 'q legacy')
})

/* ------------------------------------------------ advantages ------ */

check('estimateAdvantages：V̂=0.8；unknown 动作 attempted=true 且 evidence 仍含 5 条', () => {
  const result = estimateAdvantages([], INTENT, {
    candidateActions: [SUCCESS_ACTION, UNKNOWN_ACTION],
    neighbors: NEIGHBORS,
    k: 8,
  })
  close(result.V, 0.8, 'V')
  assert.equal(result.neighbor_count, 8)
  const good = result.candidates.find((item) => item.action === SUCCESS_ACTION)
  const unknown = result.candidates.find((item) => item.action === UNKNOWN_ACTION)
  assert.equal(good.attempted, false)
  assert.equal(good.unverified, false)
  assert.equal(unknown.attempted, true)
  assert.equal(unknown.unverified, true)
  assert.equal(unknown.support, 0)
  assert.equal(unknown.evidence.length, 5)
  assert.ok(unknown.evidence.every((item) => item.outcome === 'unknown'))
})

check('estimateAdvantages legacy：V̂=0.3；unknown 邻居按已判定算（support=5）', () => {
  const result = estimateAdvantages([], INTENT, {
    candidateActions: [UNKNOWN_ACTION],
    neighbors: NEIGHBORS,
    k: 8,
    unknownMode: 'legacy',
  })
  close(result.V, 0.3, 'V')
  const unknown = result.candidates.find((item) => item.action === UNKNOWN_ACTION)
  assert.equal(unknown.unverified, false)
  assert.equal(unknown.attempted, false)
  assert.equal(unknown.support, 5)
})

/* ------------------------------- rankExperiences 透传 / 回执 ------ */

check('rankExperiences：默认 filter；unknown 候选 attempted=true、support=0', () => {
  const { store } = tempStore()
  upsertExperience(store, { intent: INTENT, action: SUCCESS_ACTION, outcome: 'success', type: 'PPT / 课件' })
  upsertExperience(store, { intent: SIBLING_INTENT, action: UNKNOWN_ACTION, outcome: 'unknown', type: 'PPT / 课件' })
  const ranked = rankExperiences(store, INTENT, 5)
  close(ranked.V, 0.8, 'V')
  const good = byAction(ranked, SUCCESS_ACTION)
  const unknown = byAction(ranked, UNKNOWN_ACTION)
  assert.ok(good && unknown, '两条候选都应在')
  assert.equal(good.attempted, undefined)
  assert.equal(unknown.attempted, true)
  assert.equal(unknown.support, 0)
})

check('rankExperiences：criticUnknownMode=legacy 恢复 0.45.0 口径（V̂=0.4）', () => {
  const { store } = tempStore()
  upsertExperience(store, { intent: INTENT, action: SUCCESS_ACTION, outcome: 'success', type: 'PPT / 课件' })
  upsertExperience(store, { intent: SIBLING_INTENT, action: UNKNOWN_ACTION, outcome: 'unknown', type: 'PPT / 课件' })
  const ranked = rankExperiences(store, INTENT, 5, { criticUnknownMode: 'legacy' })
  close(ranked.V, 0.4, 'V')
  const unknown = byAction(ranked, UNKNOWN_ACTION)
  assert.equal(unknown.attempted, undefined)
  assert.equal(unknown.support, 1)
})

check('engram_recall 瘦身回执：unknown 候选带 attempted=true；legacy 配置下不带', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-critic-tools-'))
  const tools = buildTools((definition) => definition, { dataDir: dir })
  const find = (name) => tools.find((item) => item.name === name)
  find('engram_record').execute({ intent: INTENT, action: SUCCESS_ACTION, outcome: 'success', type: 'PPT / 课件' })
  find('engram_record').execute({ intent: SIBLING_INTENT, action: UNKNOWN_ACTION, outcome: 'unknown', type: 'PPT / 课件' })
  const out = find('engram_recall').execute({ intent: INTENT, limit: 5 })
  const unknown = (out.candidates || []).find((item) => item.action === UNKNOWN_ACTION)
  assert.ok(unknown, '回执应有 unknown 动作候选')
  assert.equal(unknown.attempted, true)
  assert.equal(unknown.support, 0)

  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-critic-tools-legacy-'))
  const legacyTools = buildTools((definition) => definition, { dataDir: legacyDir, criticUnknownMode: 'legacy' })
  const legacyFind = (name) => legacyTools.find((item) => item.name === name)
  legacyFind('engram_record').execute({ intent: INTENT, action: SUCCESS_ACTION, outcome: 'success', type: 'PPT / 课件' })
  legacyFind('engram_record').execute({ intent: SIBLING_INTENT, action: UNKNOWN_ACTION, outcome: 'unknown', type: 'PPT / 课件' })
  const legacyOut = legacyFind('engram_recall').execute({ intent: INTENT, limit: 5 })
  const legacyUnknown = (legacyOut.candidates || []).find((item) => item.action === UNKNOWN_ACTION)
  assert.ok(legacyUnknown, 'legacy 回执应有 unknown 动作候选')
  assert.equal(legacyUnknown.attempted, undefined)
  assert.equal(legacyUnknown.support, 1)
})

console.log(`\ncritic-filter-046: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
