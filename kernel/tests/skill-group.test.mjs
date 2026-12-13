/**
 * 0.37 P2：engram_recall({group}) 按技能组取名字
 *  - 组 = skills/ 顶层目录；套件入口（同 slug 无斜杠）与子技能同组；
 *  - 根下没有子技能的独立技能归「未分组」；
 *  - 只给名字 + 一句话，不给正文；组不存在明确报错。
 *
 * Run: node kernel/tests/skill-group.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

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

function makeSkill(dir, rel, name, description) {
  const skillDir = path.join(dir, 'skills', rel)
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n## 做法\n正文\n`,
    'utf8',
  )
}

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-skill-group-'))
  const dataDir = path.join(base, '.exp')
  makeSkill(dataDir, 'my-suite', '套件入口', '套件总入口说明')
  makeSkill(dataDir, 'my-suite/child-a', '子技能甲', '甲的一句话')
  makeSkill(dataDir, 'my-suite/child-b', '子技能乙', '乙的一句话')
  makeSkill(dataDir, 'solo', '独立技能', '根下独立')
  const tools = buildTools((definition) => definition, { dataDir })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)
  return { dataDir, call }
}

check('按组取：套件入口与两个子技能同组（3 个）', () => {
  const { call } = setup()
  const out = call('engram_recall', { group: 'my-suite' })
  assert.equal(out.mode, 'skill-group')
  assert.equal(out.group, 'my-suite')
  assert.equal(out.count, 3)
  assert.deepEqual(out.skills.map((item) => item.name).sort(), ['my-suite', 'my-suite/child-a', 'my-suite/child-b'])
})

check('按组取：只给名字与一句话，不含正文', () => {
  const { call } = setup()
  const out = call('engram_recall', { group: 'my-suite' })
  for (const item of out.skills) {
    assert.equal(typeof item.description, 'string')
    assert.equal(item.body, undefined, '组视图不得带正文')
  }
  assert.ok(out.note.includes('engram_recall({skill'))
})

check('未分组：根下独立技能', () => {
  const { call } = setup()
  const out = call('engram_recall', { group: '未分组' })
  assert.equal(out.group, '未分组')
  assert.deepEqual(out.skills.map((item) => item.name), ['solo'])
})

check('组名大小写不敏感', () => {
  const { call } = setup()
  const out = call('engram_recall', { group: 'MY-SUITE' })
  assert.equal(out.group, 'my-suite')
  assert.equal(out.count, 3)
})

check('组不存在：明确报错，不静默回退', () => {
  const { call } = setup()
  assert.throws(() => call('engram_recall', { group: '不存在的组' }), /没有这个技能组/u)
})

check('只有 skill 与 group 都不给时才要求 intent', () => {
  const { call } = setup()
  assert.throws(() => call('engram_recall', {}), /需要 intent/u)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
