/**
 * 0.20.0 第三轮独立复验 · 第二轮修复验收 + 新边界
 *
 * 第二轮修复点（48b1e81）逐项守卫：到期行 revive、reviewAfter trim、字符串 context。
 * 新发现：缺面提示仍按「本次入参」算，不看最终落盘标签——
 *   labels-only 新记录不再提示缺对象/缺动作；全非法 context 保留旧标签后却提示缺面。
 * 0.38 口径：object 面已退休、动作面不再必填（族承担动作语义），缺面提示整体不再产生；
 *   本节改为守卫「标签照常落盘 + 回执不虚构缺面 + 被拒标签仍点名」。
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
  const plain = engine.record({ intent: '空白 A 三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', reviewAfter: '2026-11-20' })
  const spaced = engine.record({ intent: '空白 B 三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', reviewAfter: ' 2026-11-20 ' })
  const store = readStore(dir)
  assert.equal(store.experiences.find((item) => item.id === spaced.id).reviewAfter, store.experiences.find((item) => item.id === plain.id).reviewAfter)
  assert.throws(() => engine.record({ intent: '空白坏时间三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', reviewAfter: ' 不是日期 ' }), /reviewAfter/)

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
  // 0.38.1 族即动作：action 面标签（校验/提交）写入即剥离，这里用 主题标签 走同一条字符串归一语义。
  const first = engine.record({ intent: '字符串 context 三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', context: ['社交'] })
  engine.record({ intent: '字符串 context 三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', context: 'engram-ui' })
  let row = readStore(dir).experiences.find((item) => item.id === first.id)
  assert.deepEqual(row.context, ['社交'], '字符串全非法把旧标签清掉了')

  engine.record({ intent: '字符串 context 三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', context: '交易' })
  row = readStore(dir).experiences.find((item) => item.id === first.id)
  assert.deepEqual(row.context, ['交易'], '字符串合法标签应替换 context')

  engine.record({ intent: '字符串 context 三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', context: '' })
  row = readStore(dir).experiences.find((item) => item.id === first.id)
  assert.deepEqual(row.context, [], '空字符串应视为显式清空')
})

/* -------------------------------------------------------------------------- */
/* 【守卫】缺面提示：0.38 动作面不再必填，回执不虚构缺面；非法标签仍要点名      */
/* -------------------------------------------------------------------------- */

check('守卫：labels-only 记录标签照常落盘，不虚构缺面提示', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  // 0.38 已改：动作语义由「族」承担（拍板①），动作面不再必填；代码 也不再是对象标签。
  const onlyObject = engine.record({ intent: 'labels 只有对象三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', labels: ['代码'] })
  assert.equal(onlyObject.tagWarning, undefined, `动作面非必填，不该再提示缺面：${JSON.stringify(onlyObject.tagWarning)}`)
  assert.deepEqual(readStore(dir).experiences.find((item) => item.id === onlyObject.id).context, ['代码'])

  const onlyAction = engine.record({ intent: 'labels 只有动作三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', labels: ['校验'] })
  assert.equal(onlyAction.tagWarning, undefined, `动作面已不必填，有动作标签时更不该提示：${JSON.stringify(onlyAction.tagWarning)}`)
  // 0.38.1 族即动作：action 面标签落库前剥离（族承担动作语义），不留 context，也不虚构缺面提示。
  assert.deepEqual(readStore(dir).experiences.find((item) => item.id === onlyAction.id).context, [], 'action 面标签应在落库前剥离')
})

check('守卫：全非法 context 保留旧标签后，回执只报被拒标签、不误报缺面', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const first = engine.record({ intent: '保留旧标签提示三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
  const out = engine.record({ intent: '保留旧标签提示三', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', context: ['engram-ui'] })
  const row = readStore(dir).experiences.find((item) => item.id === first.id)
  // 0.38：代码 作为主题标签保留；0.38.1 族即动作：校验 属 action 面被剥离；全非法 context 仍不清旧标签。
  assert.deepEqual(row.context, ['代码'])
  assert.ok(!row.context.includes('校验'), '校验 是 action 面标签，不该落进 context')
  assert.match(String(out.tagWarning), /已忽略「engram-ui」/, `被拒标签没点名：${out.tagWarning}`)
  assert.doesNotMatch(String(out.tagWarning), /对象标签/, `落盘已有「代码」，回执仍提示：${out.tagWarning}`)
  assert.doesNotMatch(String(out.tagWarning), /动作标签/, `回执仍提示缺面动作标签：${out.tagWarning}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项（失败项是第三轮复验报出的 BUG/风险复现）`)
if (failed > 0) process.exit(1)
