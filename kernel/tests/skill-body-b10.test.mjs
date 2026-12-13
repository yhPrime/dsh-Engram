/**
 * 技能正文生成测试（0.51.0 B-10）：稳定短语 + 三节模板 + 占位词 lint
 *  - skillPhrase 去括注/省略号、超 60 字按词边界截断；
 *  - 正例按 hits/最近 ts 排序且 ≤5，反例 ≤3，「坑」带障碍；
 *  - 生成正文含「适用场景 / 步骤 / 坑」，模板版本 b10-1；
 *  - 来源里带占位词时 engram_consolidate 拒写并说明原因。
 * Run: node tests/skill-body-b10.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { deriveSkillDraft, lintSkillBody, listSkills, skillPhrase } from '../skills.js'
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

const newAgent = () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-body-b10-'))
  const dataDir = path.join(base, '.exp')
  const tools = buildTools((definition) => definition, { dataDir })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)
  return { dataDir, call }
}

const row = (over = {}) => ({
  id: over.id,
  intent: '给 PPT 插页',
  action: over.action,
  family: 'PPT',
  typeName: 'PPT / 课件',
  G: over.G === undefined ? 1 : over.G,
  hits: over.hits === undefined ? 1 : over.hits,
  ts: over.ts || '2026-12-01T00:00:00.000Z',
  taskId: over.taskId,
  obstacles: over.obstacles,
  ...over,
})

check('skillPhrase：去括注、去省略号、去尾部标点', () => {
  assert.equal(skillPhrase('给 PPT 插页（先克隆相邻页）…'), '给 PPT 插页')
  assert.equal(skillPhrase('先备份，再装。'), '先备份，再装')
  assert.equal(skillPhrase('  先克隆   再改字  '), '先克隆 再改字')
})

check('skillPhrase：超 60 字按最近的词边界截断，不写半句', () => {
  assert.equal(skillPhrase('word word word word word', 20), 'word word word word')
  const long = '先克隆相邻页再改字再重画主体再对齐再导出再检查再提交再复盘再归档再收尾再补文档再更新链接再通知'
  const cut = skillPhrase(long)
  assert.ok(cut.length <= 60, `截断后仍超长：${cut.length}`)
  assert.ok(!cut.endsWith('…'))
})

check('生成正文三节齐全，正例按 hits 排序且 ≤5，反例 ≤3 且带障碍', () => {
  const positives = [
    row({ id: 'p1', action: '先克隆再改字' }),
    row({ id: 'p2', action: '先克隆再重画' }),
    row({ id: 'p3', action: '先克隆再检查' }),
    row({ id: 'p4', action: '先克隆再导出', hits: 9 }),
    row({ id: 'p5', action: '先克隆再提交' }),
  ]
  const negatives = [
    row({ id: 'n1', action: '直接套模板不做克隆', G: -1, ts: '2026-12-03T00:00:00.000Z', obstacles: ['pwsh', 'npm'] }),
    row({ id: 'n2', action: '不备份直接改', G: -1, ts: '2026-12-02T00:00:00.000Z' }),
    row({ id: 'n3', action: '跳过检查直接交', G: -1, ts: '2026-12-01T12:00:00.000Z' }),
    row({ id: 'n4', action: '不读文档硬写', G: -1, ts: '2026-12-01T06:00:00.000Z' }),
  ]
  const draft = deriveSkillDraft([{ evidence: [...positives, ...negatives] }], { intent: '给 PPT 插页' })
  assert.ok(draft !== null, '应当生成草稿')
  assert.equal(draft.templateVersion, 'b10-1')
  const body = draft.body
  assert.ok(body.includes('## 适用场景'))
  assert.ok(body.includes('## 步骤'))
  assert.ok(body.includes('## 坑'))
  const positivesLines = body.split('\n').filter((line) => line.startsWith('- 优先：'))
  assert.equal(positivesLines.length, 5)
  assert.equal(positivesLines[0], '- 优先：先克隆再导出', 'hits 最高的做法应排第一')
  const avoidLines = body.split('\n').filter((line) => line.startsWith('- 避免：'))
  assert.equal(avoidLines.length, 3, '反例最多 3 条')
  assert.ok(avoidLines[0].includes('障碍：pwsh'), avoidLines[0])
  assert.equal(lintSkillBody(body), null, '干净正文不应命中占位词')
})

check('lintSkillBody：未留存 / emoji 命中；正文省略号不算占位（0.52 审计 22/28 真实技能被误杀）', () => {
  assert.deepEqual(lintSkillBody('结果未留存'), { hits: ['未留存'] })
  assert.deepEqual(lintSkillBody('这里写了 emoji 占位'), { hits: ['emoji'] })
  assert.equal(lintSkillBody('先克隆…'), null, '中文省略号是正常写法')
  assert.equal(lintSkillBody('--title-pages ...'), null, '命令行省略号是正常写法')
  assert.equal(lintSkillBody('[RIGID][首帧][…]'), null, '方括号里的省略号是正常写法')
  assert.equal(lintSkillBody('## 步骤\n- 优先：先克隆再改字'), null)
})

check('来源带占位词 → engram_consolidate 拒写并给出原因', () => {
  const agent = newAgent()
  const common = { type: '环境 / 部署', family: '装插件环境', taskId: 'task-lint' }
  // 同 intent 原文会被 store 当重复条目 supersede，这里用「同主题不同场景」的 intent 保证 3 条都在。
  agent.call('engram_record', { ...common, intent: '装插件：先备份再装', action: '先备份再装', outcome: 'success' })
  agent.call('engram_record', { ...common, intent: '装插件：先备份再跑安装脚本', action: '先备份再跑脚本', outcome: 'success' })
  agent.call('engram_record', { ...common, intent: '装插件：直接装不备份', action: '直接装未留存备份', outcome: 'failed' })
  const made = agent.call('engram_consolidate', { intent: '装插件' })
  assert.equal(made.action, 'skipped')
  assert.ok(String(made.reason).includes('未留存'), made.reason)
  assert.equal(listSkills(agent.dataDir).length, 0)
})

console.log(`\n通过：${passed}，失败：${failed}`)
if (failed > 0) process.exitCode = 1
