/**
 * 0.20.0 第四轮独立复验 · 缺面提示按 savedTags 的收敛守卫
 *
 * 第三轮修复（acaff36）：缺面提示改为按最终落盘标签算。
 * 本文件锁住修复后的完整矩阵，防止再次出现「labels-only 静默 / 保留旧标签却误报」。
 * 只做守卫，不加入 npm test 前也可独立运行。
 * Run: node kernel/tests/audit-020-round4.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createEngine } from '../engine.js'
import { readStore } from '../store.js'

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

const INTENT = '给研学课 PPT 插一页过渡页'
const ACTION = '克隆相邻页再改字'
const newDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-audit020r4-')), '.exp')

function fresh() {
  const dir = newDir()
  return { dir, engine: createEngine({ dataDir: dir }) }
}

/** 新记一条（不同 intent 防止互相取代/合并），返回 receipts 与落盘行。 */
function recordOnce(extra = {}) {
  const { dir, engine } = fresh()
  const made = engine.record({ intent: `任务 ${Math.random()}`, action: 'a', outcome: 'success', typeName: '开发', ...extra })
  const row = readStore(dir).experiences.find((item) => item.id === made.id)
  return { made, row }
}

/** 同一条重记（合并），返回前一条的落盘行。 */
function recordTwice(seedExtra, secondExtra) {
  const { dir, engine } = fresh()
  const first = engine.record({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '开发', ...seedExtra })
  const second = engine.record({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '开发', ...secondExtra })
  const row = readStore(dir).experiences.find((item) => item.id === first.id)
  return { first, second, row }
}

/* -------------------------------------------------------------------------- */
/* 缺面提示矩阵：按最终落盘标签（savedTags）                                    */
/* -------------------------------------------------------------------------- */

check('守卫：labels-only 新记录缺面提示（对象/动作/齐全）', () => {
  const objectOnly = recordOnce({ labels: ['代码'] })
  assert.match(String(objectOnly.made.tagWarning), /动作标签/)
  assert.doesNotMatch(String(objectOnly.made.tagWarning), /对象标签/)
  assert.deepEqual(objectOnly.row.context, ['代码'])

  const actionOnly = recordOnce({ labels: ['校验'] })
  assert.match(String(actionOnly.made.tagWarning), /对象标签/)
  assert.doesNotMatch(String(actionOnly.made.tagWarning), /动作标签/)
  assert.deepEqual(actionOnly.row.context, ['校验'])

  const full = recordOnce({ labels: ['代码', '校验'] })
  assert.equal(full.made.tagWarning, undefined)
})

check('守卫：context 只有质量标签时同时提示对象与动作', () => {
  const out = recordOnce({ context: ['假绿'] })
  assert.match(String(out.made.tagWarning), /对象标签/)
  assert.match(String(out.made.tagWarning), /动作标签/)
})

check('守卫：labels 追加按「旧 + 新」最终标签判断（追加后补齐另一面就不再提示）', () => {
  const full = recordTwice({ context: ['代码', '校验'] }, { labels: ['提交'] })
  assert.equal(full.second.action, 'updated')
  assert.deepEqual(full.row.context, ['代码', '校验', '提交'])
  assert.equal(full.second.tagWarning, undefined, `补齐两面后仍提示：${full.second.tagWarning}`)

  // 只有对象时追加动作 → 追加后两面齐全，不提示。
  const fromObject = recordTwice({ context: ['代码'] }, { labels: ['提交'] })
  assert.deepEqual(fromObject.row.context, ['代码', '提交'])
  assert.equal(fromObject.second.tagWarning, undefined)

  // 只有动作时追加对象 → 齐全，不提示。
  const fromAction = recordTwice({ context: ['校验'] }, { labels: ['代码'] })
  assert.deepEqual(fromAction.row.context, ['校验', '代码'])
  assert.equal(fromAction.second.tagWarning, undefined)
})

check('守卫：labels 追加后仍缺面时只提示缺的那一面', () => {
  const fromObject = recordTwice({ context: ['代码'] }, { labels: ['假绿'] })
  assert.deepEqual(fromObject.row.context, ['代码', '假绿'])
  assert.match(String(fromObject.second.tagWarning), /动作标签/)
  assert.doesNotMatch(String(fromObject.second.tagWarning), /对象标签/)

  const fromAction = recordTwice({ context: ['校验'] }, { labels: ['假绿'] })
  assert.deepEqual(fromAction.row.context, ['校验', '假绿'])
  assert.match(String(fromAction.second.tagWarning), /对象标签/)
  assert.doesNotMatch(String(fromAction.second.tagWarning), /动作标签/)
})

check('守卫：全非法 context 保留旧标签时不再误报缺面（只报被拒标签）', () => {
  const full = recordTwice({ context: ['代码', '校验'] }, { context: ['engram-ui'] })
  assert.deepEqual(full.row.context, ['代码', '校验'])
  assert.match(String(full.second.tagWarning), /已忽略「engram-ui」/)
  assert.doesNotMatch(String(full.second.tagWarning), /对象标签/)
  assert.doesNotMatch(String(full.second.tagWarning), /动作标签/)

  const objectOnly = recordTwice({ context: ['代码'] }, { context: ['engram-ui'] })
  assert.deepEqual(objectOnly.row.context, ['代码'])
  assert.match(String(objectOnly.second.tagWarning), /动作标签/)
  assert.doesNotMatch(String(objectOnly.second.tagWarning), /对象标签/)
})

check('守卫：显式清空 context 后按空集提示两面', () => {
  const cleared = recordTwice({ context: ['代码', '校验'] }, { context: [] })
  assert.deepEqual(cleared.row.context, [])
  assert.match(String(cleared.second.tagWarning), /对象标签/)
  assert.match(String(cleared.second.tagWarning), /动作标签/)
})

check('守卫：截断后按保留的 8 个判断缺面（动作被截掉就提示动作）', () => {
  const objects = ['代码', 'PPT', 'Word', '课件', '任务卡', '版式', '插页', '网页应用']
  const droppedAction = recordOnce({ context: [...objects, '提交'] })
  assert.equal(droppedAction.row.context.length, 8)
  assert.match(String(droppedAction.made.tagWarning), /动作标签/)
  assert.match(String(droppedAction.made.tagWarning), /提交/)

  const keptBoth = recordOnce({ context: ['代码', '提交', 'PPT', 'Word', '课件', '任务卡', '版式', '插页', 'Agent'] })
  assert.equal(keptBoth.row.context.length, 8)
  assert.doesNotMatch(String(keptBoth.made.tagWarning), /对象标签/)
  assert.doesNotMatch(String(keptBoth.made.tagWarning), /动作标签/)
  assert.match(String(keptBoth.made.tagWarning), /被截断|被丢弃/)
})

check('守卫：别名先归一再看面（DSH-Engram 算对象）', () => {
  const out = recordOnce({ labels: ['DSH-Engram'] })
  assert.deepEqual(out.row.context, ['DSH插件'])
  assert.match(String(out.made.tagWarning), /动作标签/)
  assert.doesNotMatch(String(out.made.tagWarning), /对象标签/)
})

check('守卫：非法 labels-only 只报被拒，不误报缺面', () => {
  const out = recordTwice({ context: ['代码', '校验'] }, { labels: ['engram-ui'] })
  assert.deepEqual(out.row.context, ['代码', '校验'])
  assert.match(String(out.second.tagWarning), /已忽略「engram-ui」/)
  assert.doesNotMatch(String(out.second.tagWarning), /对象标签/)
  assert.doesNotMatch(String(out.second.tagWarning), /动作标签/)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
