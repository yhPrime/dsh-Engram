/**
 * 技能来源层回归：不依赖记忆线，实读全机多 Agent 技能目录夹具。
 * Run: node kernel/tests/skill-source.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readSkillSource, loadSkillBySlug } from '../skill-source.js'

let passed = 0
let failed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}`); console.log(`       ${error && error.stack ? error.stack : error}`) }
}

const keys = ['DSH_HOME', 'DSH_AGENTS_HOME', 'DSH_CODEX_HOME', 'DSH_WORKBUDDY_HOME']
const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-skill-source-'))
function writeSkill(root, dir, name, description, bodyExtra = '') {
  const target = path.join(root, 'skills', dir)
  fs.mkdirSync(target, { recursive: true })
  fs.writeFileSync(path.join(target, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${bodyExtra}\n`, 'utf8')
}
process.env.DSH_HOME = path.join(tmp, 'dsh-home')
process.env.DSH_AGENTS_HOME = path.join(tmp, 'agents-home')
process.env.DSH_CODEX_HOME = path.join(tmp, 'codex-home')
process.env.DSH_WORKBUDDY_HOME = path.join(tmp, 'workbuddy-home')
writeSkill(process.env.DSH_HOME, 'official-skill', 'official-skill', 'DSH official fixture', 'OFFICIAL-BODY-MARKER')
writeSkill(process.env.DSH_AGENTS_HOME, 'agent-skill', 'agent-skill', 'shared agent fixture', 'AGENT-BODY-MARKER')
writeSkill(process.env.DSH_CODEX_HOME, 'codex-skill', 'codex-skill', 'codex fixture')
writeSkill(process.env.DSH_WORKBUDDY_HOME, 'workbuddy-skill', 'workbuddy-skill', 'workbuddy fixture')
writeSkill(process.env.DSH_HOME, '中文技能', 'chinese-skill', '中文目录 + 英文 name 夹具', 'CHINESE-BODY-MARKER')

try {
  await check('readSkillSource：一次读取 DSH 官方、公共 Agent、Codex、WorkBuddy 与中文目录技能', async () => {
    const source = await readSkillSource({})
    const bySlug = new Map(source.skills.map((row) => [row.slug, row]))
    for (const name of ['official-skill', 'agent-skill', 'codex-skill', 'workbuddy-skill', 'chinese-skill']) assert.ok(bySlug.has(name), '缺少技能 ' + name + '；实际 ' + [...bySlug.keys()].join(', '))
    assert.equal(bySlug.get('official-skill').rootKey, 'dsh')
    assert.equal(bySlug.get('agent-skill').rootKey, 'agents')
    assert.equal(bySlug.get('codex-skill').rootKey, 'codex')
    assert.equal(bySlug.get('workbuddy-skill').rootKey, 'workbuddy')
    assert.equal(bySlug.get('chinese-skill').loadable, true, '中文目录 + 英文 frontmatter name 应可加载')
    assert.ok(bySlug.get('official-skill').sourceReadOnly === false, 'DSH 用户目录应可写')
    assert.ok(bySlug.get('workbuddy-skill').sourceReadOnly === true, '第三方 Agent 目录应标只读')
  })

  await check('loadSkillBySlug：按 slug / 声明名读取任意来源正文，不依赖记忆线', async () => {
    const agents = await loadSkillBySlug('agent-skill')
    assert.ok(agents, '读不到 agent-skill')
    assert.match(agents.body, /AGENT-BODY-MARKER/)
    assert.equal(agents.rootKey, 'agents')
    const chinese = await loadSkillBySlug('chinese-skill')
    assert.ok(chinese, '读不到 chinese-skill')
    assert.match(chinese.body, /CHINESE-BODY-MARKER/)
    const prefixed = await loadSkillBySlug('engram:official-skill')
    assert.ok(prefixed && /OFFICIAL-BODY-MARKER/.test(prefixed.body))
    assert.equal(await loadSkillBySlug('no-such-skill-xyz'), null)
  })

  await check('readSkillSource：不把记忆线开关当门槛（本模块无 config / passiveRecall 依赖）', async () => {
    const src = fs.readFileSync(new URL('../skill-source.js', import.meta.url), 'utf8')
    assert.equal(/passiveRecall|graphRetrieval|memoryLine|engram_recall\(/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), false, '技能来源层不应依赖记忆线')
  })
} finally {
  for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key] }
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
