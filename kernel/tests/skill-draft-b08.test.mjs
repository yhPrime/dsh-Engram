/**
 * 技能自动沉淀候选（0.51.0 B-08）：同族连续 3 条成功 → 待固化候选 → 确认 / 丢弃。
 *  - buildAutoSkillDraft 形状：3 条来源、pendingCommit、三节正文、lint 干净；
 *  - engram_record 造 3 条同族 success 自动生成 1 条候选（derivedFrom=3）；
 *  - confirm 后 pendingCommit=false；discard 后目录消失；
 *  - skillAutoDraft=false 不生成；已有技能 derivedFrom 有交集时不重复生成。
 * Run: node tests/skill-draft-b08.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildAutoSkillDraft, confirmSkillDraft, discardSkillDraft, listSkills } from '../skills.js'
import { buildTools } from '../tools.js'
import { readUsage } from '../store.js'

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

const newAgent = (config = {}) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-draft-b08-'))
  const dataDir = path.join(base, '.exp')
  // 写侧自动候选默认关（0.56.0）：本测试验证的是「显式打开后」的行为。
  const tools = buildTools((definition) => definition, { dataDir, skillAutoCandidate: true, ...config })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)
  return { dataDir, call }
}

const row = (over = {}) => ({
  id: over.id,
  intent: over.intent || '给设置页加自动沉淀开关',
  action: over.action || '改 client.js 设置页',
  family: over.family === undefined ? '改页面' : over.family,
  typeName: over.typeName || '环境 / 部署',
  G: over.G === undefined ? 1 : over.G,
  ts: over.ts || '2026-12-01T00:00:00.000Z',
})

check('buildAutoSkillDraft：3 条同族成功 → 候选形状正确且正文过 lint', () => {
  const draft = buildAutoSkillDraft([
    row({ id: 'ex_1', ts: '2026-12-01T00:00:00.000Z' }),
    row({ id: 'ex_2', ts: '2026-12-02T00:00:00.000Z' }),
    row({ id: 'ex_3', ts: '2026-12-03T00:00:00.000Z' }),
  ])
  assert.ok(draft !== null, '应生成候选')
  assert.equal(draft.pendingCommit, true)
  assert.equal(draft.templateVersion, 'b10-1')
  assert.equal(draft.derivedFrom.length, 3)
  assert.deepEqual(draft.derivedFrom, ['ex_3', 'ex_2', 'ex_1'], '按 ts 降序取最近 3 条')
  assert.ok(draft.body.includes('## 适用场景'))
  assert.ok(draft.body.includes('## 步骤'))
  assert.ok(draft.body.includes('## 坑'))
  assert.ok(draft.id.length > 0)
})

check('buildAutoSkillDraft：不足 3 条 / 有负回报 / 未分族 都返回 null', () => {
  assert.equal(buildAutoSkillDraft([row({ id: 'a' }), row({ id: 'b' })]), null)
  assert.equal(buildAutoSkillDraft([row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c', G: -1 })]), null)
  assert.equal(buildAutoSkillDraft([
    row({ id: 'a', family: '', typeName: '' }),
    row({ id: 'b', family: '', typeName: '' }),
    row({ id: 'c', family: '', typeName: '' }),
  ]), null)
})

check('engram_record 3 条同族 success → 自动生成 1 条待固化候选', () => {
  const agent = newAgent()
  const common = { type: '环境 / 部署', family: '装插件环境', outcome: 'success' }
  agent.call('engram_record', { ...common, intent: '装插件：先备份再装', action: '先备份再装' })
  agent.call('engram_record', { ...common, intent: '装插件：先备份再跑安装脚本', action: '先备份再跑脚本' })
  const third = agent.call('engram_record', { ...common, intent: '装插件：先备份再复核版本', action: '先备份再复核版本' })
  assert.equal(third.autoSkill && third.autoSkill.action, 'created', '第 3 条应触发候选')
  const skills = listSkills(agent.dataDir)
  assert.equal(skills.length, 1)
  assert.equal(skills[0].meta.pendingCommit, true)
  assert.equal(skills[0].meta.derivedFrom.length, 3)
})

check('候选被跳过时 usage 留痕（reason 可查）', () => {
  // 样本不足是常态：不留痕。
  const sparse = newAgent()
  sparse.call('engram_record', { type: '环境 / 部署', family: '装插件环境', outcome: 'success', intent: '装插件：一条', action: '动作' })
  assert.equal(readUsage(sparse.dataDir, 300).filter((row) => row && row.event === 'auto-skill-skipped').length, 0, '不足 3 条不该留痕')
  // 够 3 条但最近 3 条含负回报 → has-negative。
  const other = newAgent()
  const neg = { type: '环境 / 部署', family: '装插件环境' }
  other.call('engram_record', { ...neg, outcome: 'success', intent: '装插件：甲', action: '甲' })
  other.call('engram_record', { ...neg, outcome: 'success', intent: '装插件：乙', action: '乙' })
  other.call('engram_record', { ...neg, outcome: 'failed', intent: '装插件：丙', action: '丙' })
  const negSkips = readUsage(other.dataDir, 300).filter((row) => row && row.event === 'auto-skill-skipped')
  assert.ok(negSkips.some((row) => row.reason === 'has-negative'), '负回报族要留 has-negative')
})

check('confirmSkillDraft：确认后 pendingCommit=false，derivedFrom 保留', () => {
  const agent = newAgent()
  const common = { type: '环境 / 部署', family: '装插件环境', outcome: 'success' }
  agent.call('engram_record', { ...common, intent: '装插件：先备份再装', action: '先备份再装' })
  agent.call('engram_record', { ...common, intent: '装插件：先备份再跑安装脚本', action: '先备份再跑脚本' })
  agent.call('engram_record', { ...common, intent: '装插件：先备份再复核版本', action: '先备份再复核版本' })
  const slug = listSkills(agent.dataDir)[0].id
  const made = confirmSkillDraft(agent.dataDir, slug)
  assert.equal(made.action, 'confirmed')
  const after = listSkills(agent.dataDir)[0]
  assert.equal(after.meta.pendingCommit, false)
  assert.equal(after.meta.derivedFrom.length, 3)
})

check('discardSkillDraft：丢弃后技能目录消失，来源经验不受影响', () => {
  const agent = newAgent()
  const common = { type: '环境 / 部署', family: '装插件环境', outcome: 'success' }
  agent.call('engram_record', { ...common, intent: '装插件：先备份再装', action: '先备份再装' })
  agent.call('engram_record', { ...common, intent: '装插件：先备份再跑安装脚本', action: '先备份再跑脚本' })
  agent.call('engram_record', { ...common, intent: '装插件：先备份再复核版本', action: '先备份再复核版本' })
  const slug = listSkills(agent.dataDir)[0].id
  const made = discardSkillDraft(agent.dataDir, slug)
  assert.equal(made.action, 'discarded')
  assert.equal(listSkills(agent.dataDir).length, 0)
})

check('skillAutoDraft=false 不生成候选', () => {
  const agent = newAgent({ skillAutoDraft: false })
  const common = { type: '环境 / 部署', family: '装插件环境', outcome: 'success' }
  agent.call('engram_record', { ...common, intent: '装插件：先备份再装', action: '先备份再装' })
  agent.call('engram_record', { ...common, intent: '装插件：先备份再跑安装脚本', action: '先备份再跑脚本' })
  agent.call('engram_record', { ...common, intent: '装插件：先备份再复核版本', action: '先备份再复核版本' })
  assert.equal(listSkills(agent.dataDir).length, 0)
})

check('已有技能 derivedFrom 有交集时不重复生成', () => {
  const agent = newAgent()
  const common = { type: '环境 / 部署', family: '装插件环境', outcome: 'success' }
  agent.call('engram_record', { ...common, intent: '装插件：先备份再装', action: '先备份再装' })
  agent.call('engram_record', { ...common, intent: '装插件：先备份再跑安装脚本', action: '先备份再跑脚本' })
  agent.call('engram_record', { ...common, intent: '装插件：先备份再复核版本', action: '先备份再复核版本' })
  const slug = listSkills(agent.dataDir)[0].id
  confirmSkillDraft(agent.dataDir, slug)
  agent.call('engram_record', { ...common, intent: '装插件：先备份再记录日志', action: '先备份再记录日志' })
  assert.equal(listSkills(agent.dataDir).length, 1, '不应再生成第二条候选')
})

check('skillAutoCandidate 默认关：不生成候选', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-draft-b08-default-'))
  const dataDir = path.join(base, '.exp')
  const tools = buildTools((definition) => definition, { dataDir })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)
  const common = { type: '环境 / 部署', family: '装插件环境', outcome: 'success' }
  call('engram_record', { ...common, intent: '装插件：先备份再装', action: '先备份再装' })
  call('engram_record', { ...common, intent: '装插件：先备份再跑安装脚本', action: '先备份再跑脚本' })
  call('engram_record', { ...common, intent: '装插件：先备份再复核版本', action: '先备份再复核版本' })
  assert.equal(listSkills(dataDir).length, 0, '默认配置不应自动产候选')
})

console.log('')
console.log('通过：' + passed + '，失败：' + failed)
if (failed > 0) process.exitCode = 1
