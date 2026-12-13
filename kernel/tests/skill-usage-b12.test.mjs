/**
 * 技能使用回执 + 弱信号（0.51.0 B-12）。
 *  - ① 技能正文进上下文 / 目录发布 → usage event:'skill-shown'；
 *  - ② engram_feedback(skill) 记 uses/helped，usage 显式 inferred:false；
 *  - ③ 成功回合 + 本会话已进上下文的技能 → confidence.inferredUses+1、usage inferred:true，uses 不变；
 *    失败/部分成败不推断，skillUsageInference=false 整体回滚。
 * Run: node tests/skill-usage-b12.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createSkill, createSkillCatalogHook, readSkillBySlug, skillSessionOf } from '../skills.js'
import { buildTools } from '../tools.js'
import { readUsage } from '../store.js'
import { createAutoRecorder, inferSkillUsesOnSuccess } from '../auto-record.js'

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + (error && error.message ? error.message : error))
  }
}

const newAgent = (config = {}) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-usage-b12-'))
  const dataDir = path.join(base, '.exp')
  const tools = buildTools((definition) => definition, { dataDir, ...config })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)
  return { dataDir, call }
}

const makeSkill = (dataDir, slug = 'b12-skill') => {
  const made = createSkill(dataDir, {
    id: slug,
    name: 'B12 测试技能',
    description: '验证使用回执与推断使用',
    body: '## 步骤\n- 跑一次验证',
    typeName: '测试',
    triggers: ['b12'],
  })
  return made.slug
}

const usageOf = (dataDir, tool) => readUsage(dataDir, 300).filter((row) => row && row.tool === tool)

await check('① engram_recall 给技能正文时记 skill-shown', () => {
  const agent = newAgent({ skillCatalog: false })
  const slug = makeSkill(agent.dataDir)
  agent.call('engram_recall', { skill: slug })
  const rows = usageOf(agent.dataDir, 'engram_recall').filter((row) => row.event === 'skill-shown')
  assert.equal(rows.length, 1, '全文进上下文必须记一条 skill-shown')
  assert.equal(rows[0].skill, slug)
})

await check('① 目录发布时 onShown 收到本次条目 slug', async () => {
  const agent = newAgent()
  const slug = makeSkill(agent.dataDir)
  const sessionId = 'b12-catalog-s'
  skillSessionOf(sessionId, { maxGiven: 5 }).skills.set(slug, { givenAt: 0 })
  const shown = []
  const hook = createSkillCatalogHook({
    config: { skillCatalog: true },
    dataDirOf: () => agent.dataDir,
    onShown: (info) => shown.push(info),
  })
  const session = {
    seq: 2,
    surface: { nodes: [0, 1] },
    header: { cwd: '' },
    eventAt: () => ({ seq: 0, type: 'noise', data: {} }),
  }
  const out = await hook.listener({ agent: { id: sessionId, session } }, () => ({ kind: 'continue', messages: [] }))
  assert.ok(Array.isArray(out.messages) && out.messages.length === 1, '目录必须真的发出')
  assert.equal(shown.length, 1, '发布目录必须回调 onShown 一次')
  assert.deepEqual(shown[0].slugs, [slug])
  assert.equal(shown[0].sessionId, sessionId)
})

await check('② engram_feedback(skill,helped) 记 uses/helped 且 usage inferred=false', () => {
  const agent = newAgent()
  const slug = makeSkill(agent.dataDir)
  const out = agent.call('engram_feedback', { id: 'skill:' + slug, result: 'helped' })
  assert.equal(out.inferred, false, '真实回执必须显式 inferred:false')
  const after = readSkillBySlug(agent.dataDir, slug)
  assert.equal(after.meta.confidence.uses, 1)
  assert.equal(after.meta.confidence.helped, 1)
  assert.equal(after.meta.confidence.inferredUses, 0, '真实回执不得记到推断计数')
  const rows = usageOf(agent.dataDir, 'engram_feedback')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].inferred, false)
})

await check('③ 成功回合 + 上下文中技能 → inferredUses+1，uses 不变', () => {
  const agent = newAgent()
  const slug = makeSkill(agent.dataDir)
  const sessionId = 'b12-success-s'
  skillSessionOf(sessionId, { maxGiven: 5 }).skills.set(slug, { givenAt: 0 })
  const out = inferSkillUsesOnSuccess({ config: {}, dataDir: agent.dataDir, sessionId, turn: 3, outcome: 'success', audit: () => {} })
  assert.deepEqual(out && out.slugs, [slug])
  const after = readSkillBySlug(agent.dataDir, slug)
  assert.equal(after.meta.confidence.inferredUses, 1)
  assert.equal(after.meta.confidence.uses, 0, '弱信号不得写 uses（硬不变量）')
  assert.equal(after.meta.confidence.helped, 0)
  const rows = usageOf(agent.dataDir, 'skill-usage')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].inferred, true)
  assert.deepEqual(rows[0].skills, [slug])
  assert.equal(rows[0].turn, 3)
})

await check('④ autoRecord=false 时仍按 skillUsageInference 推断（解耦）', async () => {
  const agent = newAgent({ autoRecord: false, skillCatalog: false })
  const slug = makeSkill(agent.dataDir)
  const sessionId = 'b12-decoupled-s'
  skillSessionOf(sessionId, { maxGiven: 5 }).skills.set(slug, { givenAt: 0 })
  const audits = []
  const recorder = createAutoRecorder({
    config: { autoRecord: false, dataDir: agent.dataDir },
    record: null,
    audit: (cfg, line) => audits.push(line),
  })
  recorder.onToolResult({ agent: { id: sessionId }, name: 'write', arguments: { path: 'x.txt' } }, { isError: false })
  await recorder.onTurnStopping({ agent: { id: sessionId }, turn: 7 })
  const after = readSkillBySlug(agent.dataDir, slug)
  assert.equal(after.meta.confidence.inferredUses, 1, '自动记录关闭不得连带关掉推断')
  assert.equal(after.meta.confidence.uses, 0, '推断不写 uses')
  assert.ok(audits.some((line) => /skill-inferred/.test(line)), '推断要留 audit')
  // 交付动作失败 → 回合不算 success，不推断。
  const failedSession = 'b12-decoupled-fail-s'
  skillSessionOf(failedSession, { maxGiven: 5 }).skills.set(slug, { givenAt: 0 })
  const recorder2 = createAutoRecorder({ config: { autoRecord: false, dataDir: agent.dataDir }, record: null, audit: () => {} })
  recorder2.onToolResult({ agent: { id: failedSession }, name: 'write', arguments: { path: 'y.txt' } }, { isError: true })
  await recorder2.onTurnStopping({ agent: { id: failedSession }, turn: 8 })
  assert.equal(readSkillBySlug(agent.dataDir, slug).meta.confidence.inferredUses, 1, '失败回合不得推断')
})

await check('③ 失败 / 部分成败 / 无技能 / 开关 false 都不推断', () => {
  const agent = newAgent()
  const slug = makeSkill(agent.dataDir)
  const sessionId = 'b12-skip-s'
  skillSessionOf(sessionId, { maxGiven: 5 }).skills.set(slug, { givenAt: 0 })
  assert.equal(inferSkillUsesOnSuccess({ config: {}, dataDir: agent.dataDir, sessionId, turn: 1, outcome: 'failed', audit: () => {} }), null)
  assert.equal(inferSkillUsesOnSuccess({ config: {}, dataDir: agent.dataDir, sessionId, turn: 2, outcome: 'partial', audit: () => {} }), null)
  assert.equal(inferSkillUsesOnSuccess({ config: {}, dataDir: agent.dataDir, sessionId: 'b12-empty-s', turn: 3, outcome: 'success', audit: () => {} }), null)
  assert.equal(inferSkillUsesOnSuccess({ config: { skillUsageInference: false }, dataDir: agent.dataDir, sessionId, turn: 4, outcome: 'success', audit: () => {} }), null)
  const after = readSkillBySlug(agent.dataDir, slug)
  assert.equal(Number(after.meta.confidence.inferredUses) || 0, 0)
})

console.log('')
console.log('通过：' + passed + '，失败：' + failed)
if (failed > 0) process.exitCode = 1