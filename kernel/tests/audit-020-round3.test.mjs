/**
 * 0.20.0 第三轮独立复验 · 第二轮修复验收 + 新边界
 *
 * 第二轮修复点（48b1e81）逐项守卫：到期行 revive、reviewAfter trim、字符串 context。
 * 新发现：缺面提示仍按「本次入参」算，不看最终落盘标签——
 *   labels-only 新记录不再提示缺对象/缺动作；全非法 context 保留旧标签后却提示缺面。
 *
 * 不加入 npm test；【复现】在修复前是红的。
 * Run: node kernel/tests/audit-020-round3.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createEngine } from '../engine.js'
import { readStore } from '../store.js'
import { normalizeIsoDate } from '../retrieval.js'
import { createSkill, readSkillBySlug, updateSkillMeta } from '../skills.js'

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

const newDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-audit020r3-')), '.exp')
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString()

/* -------------------------------------------------------------------------- */
/* 【守卫】到期行 revive（经验 + 技能）                                        */
/* -------------------------------------------------------------------------- */

check('守卫：reviewAfter 已过的经验可以 revive；需 note；未到期仍拒绝', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const due = engine.record({ intent: '到期恢复三', action: '先记', outcome: 'success', typeName: '开发', reviewAfter: iso(1) })
  assert.throws(() => engine.review({ action: 'revive', id: due.id }), /需要 note/)
  const out = engine.review({ action: 'revive', id: due.id, note: '到期但仍在用' })
  assert.equal(out.lifecycle, 'active')
  assert.ok(Date.parse(out.reviewAfter) > Date.now())
  assert.equal(out.lastVerifiedAt !== null, true)

  const future = engine.record({ intent: '未到期恢复三', action: '先记', outcome: 'success', typeName: '开发', reviewAfter: new Date(Date.now() + 60000).toISOString() })
  assert.throws(() => engine.review({ action: 'revive', id: future.id, note: '恢复' }), /不需要 revive/)
})

check('守卫：到期技能可以 revive（同样要 note）', () => {
  const dir = newDir()
  createSkill(dir, { slug: 'r3-skill', name: '三技能', description: 'd', body: '# 何时用\nx', typeName: '开发' })
  updateSkillMeta(dir, 'r3-skill', { reviewAfter: iso(1) })
  const engine = createEngine({ dataDir: dir })
  assert.throws(() => engine.review({ action: 'revive', id: 'skill:r3-skill' }), /需要 note/)
  const out = engine.review({ action: 'revive', id: 'skill:r3-skill', note: '仍在用' })
  assert.equal(out.lifecycle, 'active')
  assert.ok(Date.parse(readSkillBySlug(dir, 'r3-skill').meta.reviewAfter) > Date.now())
})

/* -------------------------------------------------------------------------- */
/* 【守卫】reviewAfter 空白 trim（经验 record / 经验 review / 技能 review）     */
/* -------------------------------------------------------------------------- */

check('守卫：reviewAfter 首尾空白不再改变时间语义', () => {
  assert.equal(normalizeIsoDate('2026-11-20 '), normalizeIsoDate('2026-11-20'))
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const plain = engine.record({ intent: '空白 A 三', action: 'a', outcome: 'success', typeName: '开发', reviewAfter: '2026-11-20' })
  const spaced = engine.record({ intent: '空白 B 三', action: 'b', outcome: 'success', typeName: '开发', reviewAfter: ' 2026-11-20 ' })
  const store = readStore(dir)
  assert.equal(store.experiences.find((item) => item.id === spaced.id).reviewAfter, store.experiences.find((item) => item.id === plain.id).reviewAfter)
  assert.throws(() => engine.record({ intent: '空白坏时间三', action: 'c', outcome: 'success', typeName: '开发', reviewAfter: ' 不是日期 ' }), /reviewAfter/)

  createSkill(dir, { slug: 'r3-trim', name: '空白技能', description: 'd', body: '# 何时用\nx', typeName: '开发' })
  engine.review({ action: 'verify', id: 'skill:r3-trim', note: 'x', reviewAfter: ' 2026-11-20 ' })
  assert.equal(readSkillBySlug(dir, 'r3-trim').meta.reviewAfter, normalizeIsoDate('2026-11-20'))
})

/* -------------------------------------------------------------------------- */
/* 【守卫】字符串 context：非法保留旧标签、合法替换、显式空串清空               */
/* -------------------------------------------------------------------------- */

check('守卫：context 传字符串时——非法保留旧标签，合法替换，空串清空', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const first = engine.record({ intent: '字符串 context 三', action: 'a', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
  engine.record({ intent: '字符串 context 三', action: 'a', outcome: 'success', typeName: '开发', context: 'engram-ui' })
  let row = readStore(dir).experiences.find((item) => item.id === first.id)
  assert.deepEqual(row.context, ['代码', '校验'], '字符串全非法把旧标签清掉了')

  engine.record({ intent: '字符串 context 三', action: 'a', outcome: 'success', typeName: '开发', context: 'PPT' })
  row = readStore(dir).experiences.find((item) => item.id === first.id)
  assert.deepEqual(row.context, ['PPT'], '字符串合法标签应替换 context')

  engine.record({ intent: '字符串 context 三', action: 'a', outcome: 'success', typeName: '开发', context: '' })
  row = readStore(dir).experiences.find((item) => item.id === first.id)
  assert.deepEqual(row.context, [], '空字符串应视为显式清空')
})

/* -------------------------------------------------------------------------- */
/* 【复现】缺面提示按「最终落盘标签」算，而不是只按本次入参                     */
/* -------------------------------------------------------------------------- */

check('复现：labels-only 新记录也必须提示缺对象/缺动作（不能整个静默）', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const onlyObject = engine.record({ intent: 'labels 只有对象三', action: 'a', outcome: 'success', typeName: '开发', labels: ['代码'] })
  assert.match(String(onlyObject.tagWarning), /动作标签|动作/, `labels 只有对象时没有提示补动作：${JSON.stringify(onlyObject.tagWarning)}`)

  const onlyAction = engine.record({ intent: 'labels 只有动作三', action: 'b', outcome: 'success', typeName: '开发', labels: ['校验'] })
  assert.match(String(onlyAction.tagWarning), /对象标签|对象/, `labels 只有动作时没有提示补对象：${JSON.stringify(onlyAction.tagWarning)}`)
})

check('复现：全非法 context 保留旧标签后，回执不应再提示缺对象/缺动作', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const first = engine.record({ intent: '保留旧标签提示三', action: 'a', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
  const out = engine.record({ intent: '保留旧标签提示三', action: 'a', outcome: 'success', typeName: '开发', context: ['engram-ui'] })
  const row = readStore(dir).experiences.find((item) => item.id === first.id)
  assert.deepEqual(row.context, ['代码', '校验'])
  assert.doesNotMatch(String(out.tagWarning), /对象标签/, `落盘已有对象「代码」，回执仍提示：${out.tagWarning}`)
  assert.doesNotMatch(String(out.tagWarning), /动作标签/, `落盘已有动作「校验」，回执仍提示：${out.tagWarning}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项（失败项是第三轮复验报出的 BUG/风险复现）`)
if (failed > 0) process.exit(1)
