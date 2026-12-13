/**
 * 0.46.0 A1：召回档位显式化。
 * 覆盖：resolveRetrievalMode 归一；auto 与 0.45.0 同序（有对照→blend、无对照→evidence）；
 *       显式 advantage/evidence/blend 强制生效且不被退化判据改写；
 *       回执 mode=生效档位 / rankMode=请求档位；瘦身回执与 usage 都带 rankMode。
 * Run: node kernel/tests/retrieval-mode-046.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  RETRIEVAL_MODES,
  rankExperiences,
  readStore,
  readUsage,
  resolveRetrievalMode,
  upsertExperience,
} from '../store.js'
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

function tempStore(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  return { dir, store: readStore(dir) }
}

const SUCCESS_ACTION = '先定主题色再排版'
const FAILED_ACTION = '直接套模板'
const INTENT = '做研学课 PPT 插页'

function contrastStore(prefix) {
  const made = tempStore(prefix)
  upsertExperience(made.store, { intent: INTENT, action: SUCCESS_ACTION, outcome: 'success', type: 'PPT / 课件' })
  upsertExperience(made.store, { intent: INTENT, action: FAILED_ACTION, outcome: 'failed', type: 'PPT / 课件', note: '页脚错位' })
  return made
}

const byAction = (ranked, action) => (ranked.candidates || []).find((item) => item.action === action)

/* ------------------------------------------------ 归一 ------ */

check('resolveRetrievalMode：四档原样、大小写与空白归一、非法值一律 auto', () => {
  assert.deepEqual(RETRIEVAL_MODES, ['auto', 'advantage', 'evidence', 'blend'])
  for (const mode of RETRIEVAL_MODES) {
    assert.equal(resolveRetrievalMode(mode), mode)
    assert.equal(resolveRetrievalMode(`  ${mode.toUpperCase()}  `), mode)
  }
  assert.equal(resolveRetrievalMode(undefined), 'auto')
  assert.equal(resolveRetrievalMode(null), 'auto')
  assert.equal(resolveRetrievalMode(''), 'auto')
  assert.equal(resolveRetrievalMode('bogus'), 'auto')
})

/* ------------------------------------------------ auto ------ */

check('auto：有对照库→mode=blend / rankMode=auto，好坏做法仍按 Â 分到两侧', () => {
  const { store } = contrastStore('exp-mode-auto-')
  const ranked = rankExperiences(store, INTENT, 5)
  assert.equal(ranked.mode, 'blend')
  assert.equal(ranked.rankMode, 'auto')
  assert.equal(ranked.degenerate, false)
  assert.equal(ranked.candidates[0].action, SUCCESS_ACTION)
  assert.ok(byAction(ranked, SUCCESS_ACTION).advantage > 0)
  assert.ok(byAction(ranked, FAILED_ACTION).advantage < 0)
})

check('auto：单条库退化→mode=evidence / rankMode=auto', () => {
  const made = tempStore('exp-mode-auto-degenerate-')
  upsertExperience(made.store, { intent: INTENT, action: SUCCESS_ACTION, outcome: 'success', type: 'PPT / 课件' })
  const ranked = rankExperiences(made.store, INTENT, 5)
  assert.equal(ranked.mode, 'evidence')
  assert.equal(ranked.rankMode, 'auto')
  assert.equal(ranked.degenerate, true)
})

check('auto + rankBlend=false：不退化时走 advantage', () => {
  const { store } = contrastStore('exp-mode-auto-noblend-')
  const ranked = rankExperiences(store, INTENT, 5, { rankBlend: false })
  assert.equal(ranked.mode, 'advantage')
  assert.equal(ranked.rankMode, 'auto')
})

/* --------------------------------------------- 显式档位 ------ */

check('显式 advantage：mode=advantage / rankMode=advantage，按 Â×置信度 排序', () => {
  const { store } = contrastStore('exp-mode-adv-')
  const ranked = rankExperiences(store, INTENT, 5, { retrievalMode: 'advantage' })
  assert.equal(ranked.mode, 'advantage')
  assert.equal(ranked.rankMode, 'advantage')
  assert.equal(ranked.candidates[0].action, SUCCESS_ACTION)
  // 每条 rank_score 都应等于 advantage×confidence（A1 拆函数后不再被其余分支改写）
  for (const item of ranked.candidates) {
    const expected = Math.round(item.advantage * item.confidence * 1e4) / 1e4
    assert.equal(item.rank_score, expected, `${item.action} rank_score=${item.rank_score} 期望 ${expected}`)
  }
})

check('显式 advantage：退化库不被改判成 evidence', () => {
  const made = tempStore('exp-mode-adv-degenerate-')
  upsertExperience(made.store, { intent: INTENT, action: SUCCESS_ACTION, outcome: 'success', type: 'PPT / 课件' })
  const ranked = rankExperiences(made.store, INTENT, 5, { retrievalMode: 'advantage' })
  assert.equal(ranked.mode, 'advantage')
  assert.equal(ranked.rankMode, 'advantage')
  assert.equal(ranked.degenerate, true)
})

check('显式 evidence：mode=evidence，rank_score 改写成 evidence_strength', () => {
  const { store } = contrastStore('exp-mode-evi-')
  const ranked = rankExperiences(store, INTENT, 5, { retrievalMode: 'evidence' })
  assert.equal(ranked.mode, 'evidence')
  assert.equal(ranked.rankMode, 'evidence')
  assert.equal(ranked.degenerate, false)
  for (const item of ranked.candidates) {
    assert.equal(item.rank_score, item.evidence_strength, `${item.action} rank_score 应为 evidence_strength`)
  }
})

check('显式 blend：mode=blend 且 rankMode 记录请求值', () => {
  const { store } = contrastStore('exp-mode-blend-')
  const ranked = rankExperiences(store, INTENT, 5, { retrievalMode: 'blend' })
  assert.equal(ranked.mode, 'blend')
  assert.equal(ranked.rankMode, 'blend')
})

/* ------------------------------------- 回执 / usage 记账 ------ */

check('engram_recall：瘦身回执带 mode+rankMode，usage 行同时记两者', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-mode-tools-'))
  const tools = buildTools((definition) => definition, { dataDir: dir, retrievalMode: 'evidence' })
  const find = (name) => tools.find((item) => item.name === name)
  find('engram_record').execute({ intent: INTENT, action: SUCCESS_ACTION, outcome: 'success', type: 'PPT / 课件' })
  find('engram_record').execute({ intent: INTENT, action: FAILED_ACTION, outcome: 'failed', type: 'PPT / 课件', note: '页脚错位' })
  const out = find('engram_recall').execute({ intent: INTENT, limit: 5 })
  assert.equal(out.mode, 'evidence', `回执 mode=${out.mode}`)
  assert.equal(out.rankMode, 'evidence', `回执 rankMode=${out.rankMode}`)
  const row = readUsage(dir).find((item) => item.tool === 'engram_recall')
  assert.ok(row, '应有 engram_recall usage 行')
  assert.equal(row.mode, 'evidence')
  assert.equal(row.rankMode, 'evidence')
})

console.log(`\nretrieval-mode-046: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
