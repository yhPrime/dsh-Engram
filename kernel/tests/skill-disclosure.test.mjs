/**
 * 技能渐进式披露（独立来源）回归。
 * Run: node kernel/tests/skill-disclosure.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { discloseSkillFromSource, listDisclosureSkills } from '../skill-disclosure.js'

let passed = 0
let failed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}`); console.log(`       ${error && error.stack ? error.stack : error}`) }
}
const keys = ['DSH_HOME', 'DSH_AGENTS_HOME', 'DSH_CODEX_HOME', 'DSH_WORKBUDDY_HOME']
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-skill-disclosure-'))
for (const key of keys) process.env[key] = path.join(tmp, key.toLowerCase())
const skillDir = path.join(process.env.DSH_HOME, 'skills', 'long-skill')
fs.mkdirSync(skillDir, { recursive: true })
const longBody = [
  '---', 'name: long-skill', 'description: long fixture', '---', '',
  '## 概述', '这是概述。' + '概述内容。'.repeat(80), '',
  '## 安全边界', 'SAFETY-MARKER：绝不删除用户数据。', '',
  '## 数据库迁移步骤', 'MIGRATE-MARKER：先备份数据库，再执行数据库迁移并校验迁移结果。' + '数据库迁移步骤说明。'.repeat(60), '',
  '## 无关的装饰章节', 'DECOR-MARKER：颜色、字体、排版与装饰。' + '装饰说明。'.repeat(80), '',
].join('\n')
fs.writeFileSync(path.join(skillDir, 'SKILL.md'), longBody, 'utf8')
const agentDir = path.join(process.env.DSH_AGENTS_HOME, 'skills', 'short-agent-skill')
fs.mkdirSync(agentDir, { recursive: true })
fs.writeFileSync(path.join(agentDir, 'SKILL.md'), '---\nname: short-agent-skill\ndescription: short fixture\n---\n\nSHORT-AGENT-BODY\n', 'utf8')

try {
  await check('listDisclosureSkills：列出全机来源可加载技能', async () => {
    const skills = await listDisclosureSkills({})
    const names = skills.map((item) => item.slug)
    assert.ok(names.includes('long-skill'))
    assert.ok(names.includes('short-agent-skill'))
  })

  await check('T2 默认档：保留安全边界 + 选中意图相关章节，无关章节仅留索引', async () => {
    const got = await discloseSkillFromSource('long-skill', { intent: '数据库迁移' })
    assert.ok(got)
    assert.equal(got.full, false)
    assert.match(got.body, /SAFETY-MARKER/, '安全边界必须永不省略')
    assert.match(got.body, /MIGRATE-MARKER/, '相关章节应被选中')
    assert.equal(got.body.includes('DECOR-MARKER'), false, '无关长章节不应出现')
    assert.ok(got.omitted.includes('无关的装饰章节'))
    assert.ok(got.sections && got.sections.sectionHashes && got.sections.bodyHash)
    assert.ok(got.body.includes('其余章节已省略'))
  })

  await check('load:true 返回全文；短正文直接全文（不做多轮披露）', async () => {
    const full = await discloseSkillFromSource('long-skill', { intent: '数据库迁移', load: true })
    assert.equal(full.full, true)
    assert.match(full.body, /DECOR-MARKER/)
    assert.equal(full.sections, null)
    const short = await discloseSkillFromSource('short-agent-skill', { intent: 'anything' })
    assert.equal(short.full, true)
    assert.match(short.body, /SHORT-AGENT-BODY/)
  })

  await check('不存在的技能返回 null（不抛出、不伪造空正文）', async () => {
    assert.equal(await discloseSkillFromSource('no-such-skill-xyz'), null)
  })

  await check('独立技能卡：只按全机技能词面匹配，不依赖记忆图；≤240 字', async () => {
    const { findSkillCard } = await import('../skill-disclosure.js')
    const card = await findSkillCard('long skill fixture', {})
    assert.ok(card, '未命中技能卡')
    assert.equal(card.slug, 'long-skill')
    assert.ok(card.chars <= 240)
    assert.match(card.text, /技能卡｜long-skill：/)
    assert.equal(await findSkillCard('zzzz-no-match-qqq', {}), null)
  })
} finally {
  for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key] }
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
