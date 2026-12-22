/** 独立 pre-step 技能卡通道回归。Run: node kernel/tests/skill-card-hook.test.mjs */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSkillCardHook, resetSkillCardStateForTests } from '../skill-card-hook.js'
const keys = ['DSH_HOME', 'DSH_AGENTS_HOME', 'DSH_CODEX_HOME', 'DSH_WORKBUDDY_HOME']
const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-skill-card-hook-'))
for (const key of keys) process.env[key] = path.join(tmp, key.toLowerCase())
const dir = path.join(process.env.DSH_HOME, 'skills', 'alpha-skill')
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: alpha-skill\ndescription: alpha widget builder for tests\n---\n\nBODY\n', 'utf8')
try {
  resetSkillCardStateForTests()
  const hook = createSkillCardHook({ config: {} })
  assert.equal(hook.disabled, false)
  const listeners = []
  hook.register({ on(name, fn) { listeners.push({ name, fn }); return () => {} } })
  assert.equal(listeners.length, 1); assert.equal(listeners[0].name, 'agent/pre-step')
  const payload = { agent: { id: 's1', session: {} }, messages: [{ role: 'user', content: [{ type: 'text', text: 'please build an alpha widget builder' }] }] }
  const r1 = await listeners[0].fn(payload, async () => ({ messages: [] }))
  assert.equal(r1.messages.length, 1)
  assert.equal(r1.messages[0].source.kind, 'engram-skill-card')
  assert.match(r1.messages[0].content[0].text, /技能卡｜alpha-skill：/)
  assert.ok(r1.messages[0].content[0].text.length <= 260)
  const r2 = await listeners[0].fn(payload, async () => ({ messages: [] }))
  assert.equal(r2.messages.length, 0, 'same session same skill should not repeat')
  const other = await listeners[0].fn({ agent: { id: 's2', session: {} }, messages: [{ role: 'user', content: 'zzz-no-match' }] }, async () => ({ messages: [] }))
  assert.equal(other.messages.length, 0)
  const disabled = createSkillCardHook({ config: { skillCardAuto: false } })
  assert.equal(disabled.disabled, true)
} finally {
  for (const k of keys) { if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k] }
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log('ok 独立技能卡 hook：命中注入 / 同会话不重复 / 无匹配不注入 / skillCardAuto=false 关闭')
