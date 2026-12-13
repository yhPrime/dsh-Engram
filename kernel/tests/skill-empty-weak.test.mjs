/**
 * 显式技能命中与经验召回分离后的口径（0.38）：
 *  - 空经验库只有技能时，engram_recall({skill}) 直接给正文、candidates 为空；
 *  - 普通 {intent} 召回在空库上 weak=true（weak 只管经验相关性，不再承担技能命中）；
 *  - 显式取技能不再混入 recent；recent 仍由经验召回携带。
 *
 * Run: node tests/skill-empty-weak.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createSkill, readSkillBySlug, validateSkill } from '../skills.js'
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-skill-empty-'))
createSkill(dir, {
  slug: 'sonner-toast',
  name: 'sonner-toast',
  description: 'Sonner toast 通知组件样式定制：位置、颜色、动画与关闭行为',
  body: '# 何时用\nSonner toast 通知组件样式定制',
})
const tools = buildTools((definition) => definition, { dataDir: dir, autoBind: false })
const call = (name, args) => tools.find((item) => item.name === name).execute(args)

check('空经验库：显式 {skill} 直接取正文，经验候选为空', () => {
  const recalled = call('engram_recall', { intent: 'Sonner toast 通知组件样式定制', skill: 'sonner-toast' })
  assert.equal(recalled.mode, 'skill', `应命中技能，实际 mode=${recalled.mode}`)
  assert.equal(recalled.skill.id, 'sonner-toast')
  assert.ok(String(recalled.skill.body || '').includes('# 何时用'), recalled.skill.body)
  assert.equal((recalled.candidates || []).length, 0)
  assert.ok(String(recalled.note || '').includes('按 skill 指定直接取正文'), recalled.note)
  // 0.38 的 weak 只判经验相关性：空库上普通召回仍 weak=true、无候选。
  const plain = call('engram_recall', { intent: 'Sonner toast 通知组件样式定制' })
  assert.equal(plain.mode, 'evidence', `空库召回 mode 异常：${plain.mode}`)
  assert.equal(plain.weak, true)
  assert.equal((plain.candidates || []).length, 0)
})

check('engram_record 的裸 slug skillId 也解析并落账（真实使用模拟发现）', () => {
  const before = readSkillBySlug(dir, 'sonner-toast').meta.confidence.uses
  const recorded = call('engram_record', { intent: 'Sonner toast 通知组件样式定制', action: '按技能做', outcome: 'success', skillId: 'skill:sonner-toast' })
  assert.equal(recorded.skill.action, 'feedback')
  const after = readSkillBySlug(dir, 'sonner-toast').meta.confidence.uses
  assert.equal(after, before + 1)
})
check('显式 {skill} 不塞 recent；普通召回仍带 recent（0.38 口径）', () => {
  const archived = call('engram_record', { intent: '给研学课 PPT 插页', action: '先套模板', outcome: 'success', typeName: 'PPT / 课件' })
  const recalled = call('engram_recall', { intent: 'Sonner toast 通知组件样式定制', skill: 'sonner-toast' })
  assert.equal(recalled.mode, 'skill', `应命中技能，实际 mode=${recalled.mode}`)
  assert.ok(Array.isArray(recalled.recent), JSON.stringify(recalled.recent))
  assert.equal(recalled.recent.length, 0, '直接取技能不再混入 recent（recent 归经验召回）')
  const plain = call('engram_recall', { intent: 'Sonner toast 通知组件样式定制' })
  assert.ok(Array.isArray(plain.recent), JSON.stringify(plain.recent))
  assert.ok(plain.recent.some((item) => item.id === archived.id), JSON.stringify(plain.recent))
})
check('pending 技能不抬 uses/helped，账本自检通过（复验发现）', () => {
  const before = readSkillBySlug(dir, 'sonner-toast').meta.confidence
  const usesBefore = Number(before.uses) || 0
  const helpedBefore = Number(before.helped) || 0
  call('engram_record', { intent: 'Sonner toast 关闭按钮的位置怎么调', action: '按技能调位置', skillId: 'skill:sonner-toast' })
  const skill = readSkillBySlug(dir, 'sonner-toast')
  assert.equal(Number(skill.meta.confidence.uses) || 0, usesBefore, 'pending 不应抬 uses')
  assert.equal(Number(skill.meta.confidence.helped) || 0, helpedBefore, 'pending 不应记 helped')
  assert.deepEqual(validateSkill(skill), [])
})
console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
