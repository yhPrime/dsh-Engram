/**
 * 技能来源口径（0.51.0 B-11）：沉淀 / 导入 / 待固化 三项可加总，提示段与技能页同源
 *  - skillSourceOf：draft（pendingCommit）/ derived（derivedFrom 非空）/ import；
 *  - countSkillSources 加总 === total，skillCatalogOf 带 groups；
 *  - 提示段「沉淀 X / 导入 Y（/ 待固化 Z）」与 catalog 数字一致；
 *  - 导入包不再被算成沉淀。
 * Run: node kernel/tests/skill-catalog-b11.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { countSkillSources, listSkills, skillCatalogOf, skillSourceOf } from '../skills.js'
import { renderHint } from '../store.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + (error && error.message ? error.message : error))
  }
}

const skill = (slug, meta) => ({ slug, id: slug, name: slug, meta: meta || {} })

check('skillSourceOf：待固化 / 沉淀 / 导入 三分', () => {
  assert.equal(skillSourceOf(skill('a', { pendingCommit: true })), 'draft')
  assert.equal(skillSourceOf(skill('b', { derivedFrom: ['ex_1'] })), 'derived')
  assert.equal(skillSourceOf(skill('c', {})), 'import')
  assert.equal(skillSourceOf(skill('d', { derivedFrom: [] })), 'import')
})

check('countSkillSources：三项加总等于总数', () => {
  const rows = [
    skill('a', { pendingCommit: true }),
    skill('b', { derivedFrom: ['ex_1'] }),
    skill('c', { derivedFrom: ['ex_2', 'ex_3'] }),
    skill('d', {}),
    skill('e', {}),
  ]
  const counts = countSkillSources(rows)
  assert.deepEqual(counts, { derived: 2, imported: 2, drafts: 1, total: 5 })
  assert.equal(counts.derived + counts.imported + counts.drafts, counts.total)
})

check('skillCatalogOf：四项口径 + 套件组数（组 = slug 第一段）', () => {
  const rows = [
    skill('suite/a', { derivedFrom: ['ex_1'] }),
    skill('suite/b', {}),
    skill('solo', { pendingCommit: true }),
  ]
  const catalog = skillCatalogOf(rows)
  assert.equal(catalog.derived, 1)
  assert.equal(catalog.imported, 1)
  assert.equal(catalog.drafts, 1)
  assert.equal(catalog.groups, 1)
  assert.equal(catalog.total, 3)
})

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-catalog-b11-'))

function makeSkill(slug, meta) {
  const skillDir = path.join(dir, 'skills', slug)
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: ' + slug + '\ndescription: ' + slug + ' 说明\n---\n\n正文\n', 'utf8')
  fs.writeFileSync(path.join(skillDir, 'skill.json'), JSON.stringify(meta || {}) + '\n', 'utf8')
}

makeSkill('derived-one', { derivedFrom: ['ex_1', 'ex_2', 'ex_3'] })
makeSkill('import-a', {})
makeSkill('import-b', {})
makeSkill('draft-one', { pendingCommit: true, derivedFrom: ['ex_4', 'ex_5', 'ex_6'] })

const rows = listSkills(dir, { onlyLocal: true })
const skillLineOf = (text) => String(text).split('\n').find((line) => line.includes('技能：')) || ''

check('提示段数字与控制台 catalog 一致，且可加总', () => {
  const catalog = skillCatalogOf(rows)
  assert.equal(rows.length, 4)
  const line = skillLineOf(renderHint({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400))
  const match = line.match(/沉淀 (\d+).*?导入 (\d+)(?: \/ 待固化 (\d+))?（共 (\d+)）/)
  assert.ok(match, '提示段没有技能行：' + line)
  assert.equal(Number(match[1]), catalog.derived)
  assert.equal(Number(match[2]), catalog.imported)
  assert.equal(Number(match[3] || 0), catalog.drafts)
  assert.equal(Number(match[4]), rows.length)
  assert.equal(catalog.derived + catalog.imported + catalog.drafts, rows.length)
})

check('导入包不再显示为沉淀', () => {
  const line = skillLineOf(renderHint({ dataDir: dir, hintMode: 'slim', hintSkills: true }, 1400))
  assert.ok(line.includes('导入 2'), line)
  assert.ok(!line.includes('沉淀 3'), '导入包被算进沉淀：' + line)
})

console.log('\n结果：通过 ' + passed + ' 项，失败 ' + failed + ' 项')
if (failed > 0) process.exitCode = 1
