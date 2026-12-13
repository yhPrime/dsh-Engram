/**
 * 提示段预算（0.50 B-05 / R5）：瘦身档只留一行 ≤160 字符；0.56.0 起提示段不得出现任何技能名/计数（技能走图召回卡片）；full 档回滚旧样式。
 *
 * Run: node tests/hint-budget.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readStore, renderHint, renderHintFull, writeStore } from '../store.js'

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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-hint-'))
const store = readStore(dir)
store.types.push(
  { id: 'ty_ppt', name: 'PPT / 课件', description: '做课件、插页、改版式' },
  { id: 'ty_code', name: '代码 / 插件', description: '写插件、改 bug、跑测试' },
)
store.experiences.push(
  { id: 'ex_a', intent: '给研学课 PPT 插页', action: '先克隆相邻页', outcome: 'success', G: 0.8, GOutcome: 0.8, ts: '2026-11-01T00:00:00.000Z', typeId: 'ty_ppt', typeName: 'PPT / 课件', verdict: 'decided', hits: 1 },
  { id: 'ex_b', intent: '导出 PDF 字体丢了', action: '用 LibreOffice 嵌入字体', outcome: 'failed', G: -0.6, GOutcome: -0.6, ts: '2026-11-02T00:00:00.000Z', typeId: 'ty_ppt', typeName: 'PPT / 课件', verdict: 'decided', hits: 1 },
)
writeStore(dir, store)

/** 造一个技能目录：meta 非空即「沉淀」，只有 SKILL.md 的算「导入」。 */
function makeSkill(slug, name, derivedFrom) {
  const skillDir = path.join(dir, 'skills', slug)
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} 专用说明\n---\n\n正文\n`, 'utf8')
  if (Array.isArray(derivedFrom) && derivedFrom.length > 0) {
    fs.writeFileSync(path.join(skillDir, 'skill.json'), `${JSON.stringify({ derivedFrom }, null, 2)}\n`, 'utf8')
  }
}
makeSkill('import-a', '导入甲')
makeSkill('import-b', '导入乙')
makeSkill('derived-c', '沉淀丙', ['ex_a', 'ex_b'])

check('瘦身档（不列技能）：单行 ≤160，含三个工具名与库条数', () => {
  const hint = renderHint({ dataDir: dir, hintMode: 'slim', hintSkills: false }, 1400)
  assert.ok(hint.length <= 160, `实际 ${hint.length} 字符：${hint}`)
  assert.equal(hint.includes('\n'), false, `瘦身档应只有一行：${JSON.stringify(hint)}`)
  for (const word of ['engram_recall', 'engram_record', 'engram_object', '共 2 条']) {
    assert.ok(hint.includes(word), `提示段缺「${word}」：${hint}`)
  }
  assert.ok(!hint.includes('类型/簇'))
})

check('瘦身档（I2）：技能库再大，提示段也不出现技能名 / 计数', () => {
  const hint = renderHint({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400)
  assert.ok(hint.length <= 160, `实际 ${hint.length} 字符：${hint}`)
  for (const word of ['技能：', '沉淀丙', '导入甲', '导入乙', '沉淀 1', '导入 2']) {
    assert.equal(hint.includes(word), false, `提示段不应出现「${word}」：${hint}`)
  }
  assert.ok(hint.includes('共 2 条'), `经验库计数应保留：${hint}`)
})

check('瘦身档：不列技能时也不出现技能目录', () => {
  const hint = renderHint({ dataDir: dir, hintMode: 'slim', hintSkills: false }, 1400)
  assert.ok(!hint.includes('技能：'))
})

check('full 档：保留类型目录（回滚用）', () => {
  const hint = renderHint({ dataDir: dir, hintMode: 'full' }, 2000)
  assert.ok(hint.includes('类型/簇'), 'full 档应列类型目录')
  assert.ok(hint.length > 130)
  assert.ok(renderHintFull({ dataDir: dir }, 2000).includes('类型/簇'))
})

check('预算裁剪：cap 很小时不超长，且不挤技能行', () => {
  const hint = renderHint({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 100)
  assert.ok(hint.length <= 100)
  assert.ok(!hint.includes('技能：'), `cap 100 时不应挤技能行：${hint}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
