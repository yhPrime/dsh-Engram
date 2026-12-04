/**
 * 0.51 B-11 回归：技能来源三分要同时认内核形状（skill.meta.*）与界面行形状（拍平到顶层）。
 *  - 原缺陷：ui/live.js 把 meta 拍平后交给 api-skill，skillSourceOf 只读 meta，
 *    导致 GET /skills 的 catalog.derived 恒为 0（内核直接算是 1），同一行却带 derivedFrom。
 *  - 验收：两种形状同一答案；pendingCommit 优先于 derivedFrom；三项计数之和等于总数。
 * Run: node kernel/tests/skill-source-b11.test.mjs
 */
import assert from 'node:assert/strict'

import { countSkillSources, skillCatalogOf, skillSourceOf } from '../skills.js'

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
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

check('内核形状：meta.pendingCommit 优先，其次 meta.derivedFrom', () => {
  assert.equal(skillSourceOf({ meta: { pendingCommit: true } }), 'draft')
  assert.equal(skillSourceOf({ meta: { derivedFrom: ['ex_1'] } }), 'derived')
  assert.equal(skillSourceOf({ meta: { derivedFrom: [] } }), 'import')
  assert.equal(skillSourceOf({ meta: {} }), 'import')
  assert.equal(skillSourceOf({}), 'import')
  assert.equal(skillSourceOf(null), 'import')
})

check('界面行形状（meta 已拍平）：derivedFrom/pendingCommit 在顶层也认得', () => {
  assert.equal(skillSourceOf({ id: 'a', derivedFrom: ['ex_1', 'ex_2'] }), 'derived')
  assert.equal(skillSourceOf({ id: 'b', pendingCommit: true }), 'draft')
  // 同一行同时有两个字段时待固化优先（与内核形状一致）
  assert.equal(skillSourceOf({ id: 'c', pendingCommit: true, derivedFrom: ['ex_3'] }), 'draft')
  assert.equal(skillSourceOf({ id: 'd', derivedFrom: [] }), 'import')
  assert.equal(skillSourceOf({ id: 'e' }), 'import')
})

check('两种形状给同一答案：同一份技能翻译成界面行后计数不变', () => {
  const kernelRows = [
    { slug: 'x/derived', meta: { derivedFrom: ['ex_1'] } },
    { slug: 'x/draft', meta: { pendingCommit: true } },
    { slug: 'x/imported', meta: {} },
  ]
  const uiRows = [
    { id: 'x/derived', derivedFrom: ['ex_1'] },
    { id: 'x/draft', pendingCommit: true },
    { id: 'x/imported' },
  ]
  assert.deepEqual(countSkillSources(uiRows), countSkillSources(kernelRows))
  assert.deepEqual(countSkillSources(uiRows), { derived: 1, imported: 1, drafts: 1, total: 3 })
})

check('catalog：三项之和等于总数，界面与提示段可共用', () => {
  const rows = [{ derivedFrom: ['ex_1'] }, { pendingCommit: true }, {}, {}]
  const catalog = skillCatalogOf(rows)
  assert.equal(catalog.derived, 1)
  assert.equal(catalog.drafts, 1)
  assert.equal(catalog.imported, 2)
  assert.equal(catalog.total, 4)
  assert.equal(catalog.derived + catalog.drafts + catalog.imported, catalog.total)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
