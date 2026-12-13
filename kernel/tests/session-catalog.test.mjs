/**
 * 单会话技能目录（0.21.1 P1）测试：首发/不重复/遮罩补发/集合变化重发/降级/总开关。
 *
 * 覆盖（计划书 §3.2 / §3.3 / §6.2）：
 * - 空注册表不发目录；
 * - 首次命中后 pre-step 发首发目录（条目 `engram:` 前缀、描述截断 300、不带正文/绝对路径）；
 * - 目录仍在 surface → 不重复发；
 * - surface 不含该 seq（被压缩遮罩）→ 补发 update:true 整份替换；
 * - 技能集合变化 → 重发；
 * - surface 不可用 → 降级不抛错（记审计，每次命中多给全文）；
 * - skillCatalog=false → `agent/pre-step` 完全不注册。
 *
 * Run: node kernel/tests/session-catalog.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  createSkill,
  createSkillCatalogHook,
  resetSkillSessions,
  skillGiveDecision,
} from '../skills.js'

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-catalog-')), '.exp')

const draft = (over = {}) => ({
  slug: 'catalog-alpha',
  name: '目录技能 A',
  description: '目录里的截断描述：先看锚点再动手',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['catalog'],
  derivedFrom: ['ex_a'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: '# 何时用\n写目录测试时\n\n## 做法\n- 先读正文\n- 再按锚点执行\n\n## 避免\n- 别从清单猜步骤\n\n## 常见例外\n- 宿主没暴露 surface 时降级\n',
  ...over,
})

/** 假会话：按 seq 存事件；surface.nodes 就是可见面。 */
function fakeSession(numberOfEvents = 0) {
  const bySeq = new Map()
  const session = {
    seq: numberOfEvents,
    surface: { nodes: [] },
    eventAt(index) {
      return bySeq.get(index)
    },
    appendCatalog(seq, message) {
      bySeq.set(seq, { type: 'user/message', seq, data: { source: message.source } })
      session.seq = seq + 1
      if (!session.surface.nodes.includes(seq)) session.surface.nodes.push(seq)
    },
    hide(seq) {
      session.surface.nodes = session.surface.nodes.filter((item) => item !== seq)
    },
    bySeq,
  }
  return session
}

/** 模拟 engram_recall 命中：把技能记进本会话注册表（真实流程由 tools.js 调这个函数）。 */
function hitSkill(dataDir, sessionId, session, skill) {
  const nodes = session.surface !== undefined && Array.isArray(session.surface.nodes) ? session.surface.nodes : []
  return skillGiveDecision({
    sessionId,
    session,
    slug: skill.slug,
    body: skill.body,
    visible: new Set(nodes),
  })
}

const preStep = (sessionId, session) => {
  const agent = { id: sessionId }
  if (session !== undefined) agent.session = session
  return { agent }
}

await check('空注册表：pre-step 直接返回，不查日志也不发目录', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const session = fakeSession(10)
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const decision = { messages: [{ id: 'keep' }] }
  const out = await hook.listener(preStep('sess-empty', session), () => decision)
  assert.equal(out, decision)
  assert.equal(out.messages.length, 1)
})

await check('首次命中后：首发目录（engram: 前缀、描述截断 300、无正文/绝对路径）', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const skill = createSkill(dataDir, draft({ description: `${'D'.repeat(400)}` }))
  const session = fakeSession(10)
  hitSkill(dataDir, 'sess-first', session, skill)
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: () => {} })
  const out = await hook.listener(preStep('sess-first', session), () => ({ messages: [] }))
  assert.equal(out.messages.length, 1)
  const message = out.messages[0]
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, SESSION_CATALOG_KIND)
  assert.equal(message.source.form, 'catalog')
  assert.equal(message.source.update, undefined, '首发不写 update')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length >= 8, '目录消息要有 id')
  assert.equal(message.source.entries.length, 1)
  const entry = message.source.entries[0]
  assert.equal(entry.name, `engram:${skill.slug}`)
  assert.equal(entry.description.length, 300, '描述截断到 300 字')
  assert.ok(entry.description.endsWith('…'))
  const text = message.content[0].text
  assert.ok(text.includes('这是本会话已命中的 Engram 技能清单'))
  assert.ok(text.includes('engram_recall({skill, load:true})'))
  assert.ok(text.includes(`engram:${skill.slug}`))
  assert.ok(!text.includes('## 做法'), '清单不带正文')
  assert.ok(!text.includes(dataDir), '清单不带绝对路径')
  assert.deepEqual(message.source.bodyHashes.length, 1)
  // 宿主把这条消息落进日志（seq = 发布时的 session.seq），并进可见面。
  session.appendCatalog(10, message)
  assert.deepEqual(session.surface.nodes, [10])
})

await check('目录仍在 surface：digest 相同 → 不重复发，原 decision 原样透传', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const skill = createSkill(dataDir, draft())
  const session = fakeSession(10)
  hitSkill(dataDir, 'sess-visible', session, skill)
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const first = await hook.listener(preStep('sess-visible', session), () => ({ messages: [] }))
  session.appendCatalog(10, first.messages[0])
  const decision = { messages: [{ id: 'keep' }] }
  const out = await hook.listener(preStep('sess-visible', session), () => decision)
  assert.equal(out, decision, '不应追加任何目录消息')
  assert.equal(out.messages.length, 1)
})

await check('被压缩遮罩（surface 不含该 seq）：补发 update:true 整份替换目录', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const skill = createSkill(dataDir, draft())
  const session = fakeSession(10)
  hitSkill(dataDir, 'sess-shadowed', session, skill)
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const first = await hook.listener(preStep('sess-shadowed', session), () => ({ messages: [] }))
  session.appendCatalog(10, first.messages[0])
  session.hide(10)
  const out = await hook.listener(preStep('sess-shadowed', session), () => ({ messages: [] }))
  assert.equal(out.messages.length, 1)
  const message = out.messages[0]
  assert.equal(message.source.kind, SESSION_CATALOG_KIND)
  assert.equal(message.source.update, true, '替换目录必须带 update:true')
  assert.ok(message.content[0].text.includes('Engram 技能清单已更新，替换本会话此前所有同类清单'))
  assert.equal(message.source.entries.length, 1)
  assert.equal(message.source.entries[0].name, `engram:${skill.slug}`)
  session.appendCatalog(11, message)
})

await check('技能集合变化：可见目录 digest 不同 → 重发 update:true', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const firstSkill = createSkill(dataDir, draft())
  const session = fakeSession(10)
  hitSkill(dataDir, 'sess-changed', session, firstSkill)
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const first = await hook.listener(preStep('sess-changed', session), () => ({ messages: [] }))
  session.appendCatalog(10, first.messages[0])
  // 第二个技能命中：目录集合 1 → 2。
  const secondSkill = createSkill(dataDir, draft({ slug: 'catalog-beta', name: '目录技能 B', description: '第二个技能' }))
  hitSkill(dataDir, 'sess-changed', session, secondSkill)
  const out = await hook.listener(preStep('sess-changed', session), () => ({ messages: [] }))
  assert.equal(out.messages.length, 1)
  const message = out.messages[0]
  assert.equal(message.source.update, true)
  assert.equal(message.source.entries.length, 2)
  assert.deepEqual(message.source.entries.map((entry) => entry.name).sort(), [`engram:${firstSkill.slug}`, 'engram:catalog-beta'])
  assert.equal(message.source.bodyHashes.length, 2)
})

await check('surface 不可用：降级不抛错、目录不发、记一次审计', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const skill = createSkill(dataDir, draft())
  const sessionId = 'sess-no-surface'
  const bareSession = { seq: 5, eventAt: () => undefined }
  hitSkill(dataDir, sessionId, bareSession, skill)
  const auditLines = []
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: (line) => auditLines.push(line) })
  const decision = { messages: [] }
  const out = await hook.listener(preStep(sessionId, bareSession), () => decision)
  assert.equal(out, decision)
  assert.equal(hook.isDegraded(), true)
  assert.ok(auditLines.some((line) => line.includes('surface unavailable')))
  const before = auditLines.length
  const again = await hook.listener(preStep(sessionId, bareSession), () => decision)
  assert.equal(again, decision)
  assert.equal(auditLines.length, before, '降级只记一次，不刷审计')
})

await check('skillCatalog=false：agent/pre-step 完全不注册，listener 也原样放行', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const skill = createSkill(dataDir, draft())
  const session = fakeSession(10)
  hitSkill(dataDir, 'sess-off', session, skill)
  const hook = createSkillCatalogHook({ config: { skillCatalog: false }, dataDirOf: () => dataDir })
  assert.equal(hook.disabled, true)
  const events = []
  const off = hook.register({ on(event) { events.push(event); return () => {} } })
  assert.equal(off, null)
  assert.deepEqual(events, [], '总开关关掉时不得注册 pre-step')
  const decision = { messages: [] }
  const out = await hook.listener(preStep('sess-off', session), () => decision)
  assert.equal(out, decision)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
