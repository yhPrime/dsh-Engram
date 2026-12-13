/**
 * 0.37 技能索引导航 · 第 1 轮验收 · 模拟真实使用（S1）
 *
 * 模拟一个模型在一个会话里的实际动作序列，每一步都断言回执对得上：
 *   1) 会话开始看提示段：能读到「技能：…组计数」与「经验族 …」两行；
 *   2) 做动效任务：engram_recall({group:'动画'}) 拿名字 → engram_recall({skill}) 拿正文；
 *   3) 做经验复用：engram_recall({family:'写断言'})，条数与 note 语义（<=8 直接给）一致；
 *   4) 错配自查：组名拼错报错并列可用组；族名拼错报错且带「没有这个族」。
 *
 * 夹具全部用 mkdtemp 造（套件技能树 + 多个经验族），不读写真实库。
 * Run: node kernel/tests/iter-037-s1-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes, renderHint } from '../core.js'

let passed = 0
let failed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    const detail = error && error.message ? error.message : String(error)
    const stack = error && error.stack ? String(error.stack).split('\n').slice(1, 4).join('\n       ') : ''
    failures.push({ name, detail, stack })
    console.log(`  FAIL ${name}`)
    console.log(`       期望/实际：${detail}`)
    if (stack !== '') console.log(`       ${stack}`)
  }
}

/* -------------------------------------------------------------------------- */
/* 夹具：一份「套件目录 + 多个族」的临时库                                      */
/* -------------------------------------------------------------------------- */

const SKILL_FIXTURES = Object.freeze([
  { rel: '动画/入场动画', name: '入场动画', description: '给页面加入场动画', marker: 'MARKER_ENTRY_ANIM' },
  { rel: '动画/转场动画', name: '转场动画', description: '页面切换的转场动画', marker: 'MARKER_SCENE_ANIM' },
  { rel: '测试/断言', name: '断言', description: '写断言的小技巧', marker: 'MARKER_ASSERT' },
  { rel: 'solo', name: '独立技能', description: '根下独立技能', marker: 'MARKER_SOLO' },
])

// 族内 <=8 的族，用来验收「直接给」语义；>8 的族用来验收 note 不会被写反。
const ASSERT_RECORDS = Object.freeze([
  { intent: '写断言时先想失败面', action: '把断言拆成最小失败面' },
  { intent: '写断言要写期望值', action: '给断言补期望值说明' },
  { intent: '写断言的报错信息', action: '把断言报错改成中文' },
])
const TEST_RECORDS = Object.freeze([
  { intent: '跑全量测试', action: '改测试入口并跑全量' },
  { intent: '跑分片测试', action: '补分片测试覆盖' },
])
const PAGE_RECORDS = Array.from({ length: 9 }, (_, index) => ({
  intent: `改第 ${index} 个页面的入场段`,
  action: `把第 ${index} 个页面改成分段入场`,
}))
const UNFILED_RECORD = Object.freeze({ intent: '随手记一条', action: '把临时结论写进笔记' })

function writeSkill(dataDir, fixture) {
  const dir = path.join(dataDir, 'skills', fixture.rel)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${fixture.name}\ndescription: ${fixture.description}\n---\n\n## 做法\n${fixture.marker}\n`,
    'utf8',
  )
}

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-037-s1-simuse-'))
  const dataDir = path.join(base, '.exp')
  for (const fixture of SKILL_FIXTURES) writeSkill(dataDir, fixture)
  ensureDefaultTypes(dataDir)
  const tools = buildTools((definition) => definition, { dataDir })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)

  // 记录必须真的落库：被记录门槛跳过时要立刻暴露，不能让后面的条数断言变成假通过。
  const record = (args) => {
    const receipt = call('engram_record', { outcome: 'success', type: '开发', ...args })
    assert.equal(receipt.action, 'added', `夹具记录没落库：${JSON.stringify(args)} → ${JSON.stringify(receipt)}`)
    return receipt
  }
  for (const item of ASSERT_RECORDS) record({ ...item, family: '写断言' })
  for (const item of TEST_RECORDS) record({ ...item, family: '跑测试' })
  for (const item of PAGE_RECORDS) record({ ...item, family: '改页面' })
  record(UNFILED_RECORD)

  return { base, dataDir, call }
}

let fixture = null
try {
  fixture = setup()
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}
const { base, dataDir, call } = fixture

/* -------------------------------------------------------------------------- */
/* 步骤 1：会话开始看提示段                                                     */
/* -------------------------------------------------------------------------- */

let hintLines = []
check('步骤1-a 提示段存在「技能：…组计数」行（L0，不列技能全路径）', () => {
  const hint = renderHint({ dataDir }, 1400) // 与 plugin.js 的注入路径同参
  hintLines = hint.split('\n')
  const skillLine = hintLines.find((line) => line.startsWith('技能：'))
  assert.ok(skillLine !== undefined, `提示段里没有以「技能：」开头的行；实际提示段：\n${hint}`)
  assert.equal(skillLine, '技能：动画 2 / 测试 1 / 未分组 1（共 4）', `技能组计数行不符；实际：${skillLine}`)
  assert.ok(!skillLine.includes('动画/入场动画'), `L0 行不应列出技能全路径；实际：${skillLine}`)
})

check('步骤1-b 提示段存在「经验族 …」行（E0，族计数 + 总条数）', () => {
  assert.ok(hintLines.length > 0, '提示段为空，步骤1-a 未产出提示段')
  const familyLine = hintLines.find((line) => line.startsWith('经验族 '))
  assert.ok(familyLine !== undefined, `提示段里没有以「经验族 」开头的行；实际提示段：\n${hintLines.join('\n')}`)
  assert.equal(
    familyLine,
    '经验族 4：改页面 9、写断言 3、跑测试 2、未分族 1（共 15 条）',
    `经验族目录行不符；实际：${familyLine}`,
  )
})

check('步骤1-c 两行都在、技能行在前，且提示段没有多余行', () => {
  assert.equal(hintLines.length, 3, `提示段应只有 3 行（说明+技能组+经验族）；实际 ${hintLines.length} 行：\n${hintLines.join('\n')}`)
  assert.match(hintLines[0], /共 15 条/u, `首行条数不符；实际：${hintLines[0]}`)
  assert.ok(hintLines[1].startsWith('技能：'), `第 2 行不是技能组行；实际：${hintLines[1]}`)
  assert.ok(hintLines[2].startsWith('经验族 '), `第 3 行不是经验族行；实际：${hintLines[2]}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 2：做动效任务 —— 先按组拿名字，再按名字拿正文                           */
/* -------------------------------------------------------------------------- */

let groupReply = null
check('步骤2-a 按组名「动画」取名字列表（给名字+一句话，不含正文）', () => {
  groupReply = call('engram_recall', { group: '动画' })
  assert.equal(groupReply.mode, 'skill-group', `mode 不对；实际：${groupReply.mode}`)
  assert.equal(groupReply.group, '动画', `group 回执不对；实际：${groupReply.group}`)
  assert.equal(groupReply.count, 2, `组内技能数不对；实际：${groupReply.count}`)
  assert.deepEqual(
    groupReply.skills.map((item) => item.name).sort(),
    ['动画/入场动画', '动画/转场动画'],
    `名字列表不对；实际：${JSON.stringify(groupReply.skills)}`,
  )
  assert.equal(groupReply.skills.find((item) => item.name === '动画/入场动画').description, '给页面加入场动画')
  for (const item of groupReply.skills) {
    assert.equal(item.body, undefined, `组回执不应带正文：${item.name}`)
  }
  assert.ok(groupReply.note.includes('engram_recall({skill'), `组回执 note 没指向 {skill}；实际：${groupReply.note}`)
})

check('步骤2-b 按组里拿到的名字取正文（mode=skill，正文对得上）', () => {
  assert.ok(groupReply !== null, '前置步骤失败：组回执缺失，无法按名字取正文')
  const picked = groupReply.skills.find((item) => item.name.endsWith('入场动画'))
  assert.ok(picked !== undefined, `组回执里没有入场动画；实际：${JSON.stringify(groupReply.skills)}`)
  const reply = call('engram_recall', { skill: picked.name })
  assert.equal(reply.mode, 'skill', `mode 不对；实际：${reply.mode}`)
  assert.equal(reply.skill.id, picked.name, `技能 id 回执不对；实际：${reply.skill && reply.skill.id}`)
  assert.equal(reply.skill.description, '给页面加入场动画', `描述回执不对；实际：${reply.skill && reply.skill.description}`)
  assert.ok(reply.skill.body.includes('MARKER_ENTRY_ANIM'), `正文不包含该技能标记；实际正文：${JSON.stringify(reply.skill.body)}`)
  assert.ok(!reply.skill.body.includes('MARKER_SCENE_ANIM'), '正文串到了同组另一个技能')
})

/* -------------------------------------------------------------------------- */
/* 步骤 3：做经验复用 —— 按族取经验，条数与 note 语义一致                       */
/* -------------------------------------------------------------------------- */

let familyReply = null
check('步骤3-a 按族名「写断言」取经验：条数与族内一致，<=8 直接给', () => {
  familyReply = call('engram_recall', { family: '写断言' })
  assert.equal(familyReply.mode, 'family', `mode 不对；实际：${familyReply.mode}`)
  assert.equal(familyReply.family, '写断言', `family 回执不对；实际：${familyReply.family}`)
  assert.equal(familyReply.count, ASSERT_RECORDS.length, `族内总条数不对；期望 ${ASSERT_RECORDS.length}，实际 ${familyReply.count}`)
  assert.equal(
    familyReply.candidates.length,
    ASSERT_RECORDS.length,
    `<=8 条应直接全给；期望 ${ASSERT_RECORDS.length} 条，实际 ${familyReply.candidates.length} 条`,
  )
  assert.ok(familyReply.note.includes('没算相似度'), `<=8 条的 note 应说明没算相似度；实际：${familyReply.note}`)
  assert.ok(!familyReply.note.includes('族内超过 8 条'), `<=8 条却写了「超过 8 条」；实际：${familyReply.note}`)
  assert.deepEqual(
    familyReply.candidates.map((item) => item.action).sort(),
    ASSERT_RECORDS.map((item) => item.action).sort(),
    `候选动作集合与写入不一致；实际：${JSON.stringify(familyReply.candidates)}`,
  )
})

check('步骤3-b 族内 <=8 时按最近使用倒序给', () => {
  assert.ok(familyReply !== null, '前置步骤失败：族回执缺失')
  const stamps = familyReply.candidates.map((item) => String(item.lastSeenAt || ''))
  for (let index = 1; index < stamps.length; index += 1) {
    assert.ok(
      stamps[index - 1] >= stamps[index],
      `候选没有按最近使用倒序；第 ${index} 条 ${stamps[index - 1]} < 第 ${index + 1} 条 ${stamps[index]}`,
    )
  }
})

check('步骤3-c 族内 >8 时 note 语义反过来（按相似度排，条数受 limit 约束）', () => {
  const reply = call('engram_recall', { family: '改页面', intent: '改页面入场动画' })
  assert.equal(reply.mode, 'family', `mode 不对；实际：${reply.mode}`)
  assert.equal(reply.count, PAGE_RECORDS.length, `族内总条数不对；期望 ${PAGE_RECORDS.length}，实际 ${reply.count}`)
  assert.ok(reply.note.includes('族内超过 8 条'), `>8 条的 note 不对；实际：${reply.note}`)
  assert.ok(reply.candidates.length >= 1 && reply.candidates.length <= 8,
    `候选条数应 1..8；实际 ${reply.candidates.length}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 4：错配自查                                                             */
/* -------------------------------------------------------------------------- */

check('步骤4-a 组名拼错：报错并列出现有组（动画、测试、未分组）', () => {
  let caught = null
  try {
    call('engram_recall', { group: '动化组' })
  } catch (error) {
    caught = error
  }
  assert.ok(caught !== null, '组名拼错没有报错（被静默吞掉或回退）')
  const message = String(caught.message || caught)
  assert.match(message, /没有这个技能组/u, `报错没带「没有这个技能组」；实际：${message}`)
  assert.ok(message.includes('动化组'), `报错没带拼错的组名；实际：${message}`)
  for (const name of ['动画', '测试', '未分组']) {
    assert.ok(message.includes(name), `报错没列出现有组「${name}」；实际：${message}`)
  }
})

check('步骤4-b 族名拼错：报错且带「没有这个族」', () => {
  let caught = null
  try {
    call('engram_recall', { family: '写断验' })
  } catch (error) {
    caught = error
  }
  assert.ok(caught !== null, '族名拼错没有报错（被静默吞掉或回退全库）')
  const message = String(caught.message || caught)
  assert.ok(message.includes('没有这个族'), `报错没带「没有这个族」；实际：${message}`)
  assert.ok(message.includes('写断验'), `报错没带拼错的族名；实际：${message}`)
  assert.ok(message.includes('写断言'), `族名报错的现有族样例里应有真族「写断言」；实际：${message}`)
})

/* -------------------------------------------------------------------------- */

fs.rmSync(base, { recursive: true, force: true })

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('')
  console.log('失败详情：')
  for (const item of failures) {
    console.log(`- ${item.name}`)
    console.log(`  ${item.detail}`)
  }
  console.log('')
  console.log('复现命令：node kernel/tests/iter-037-s1-simuse.test.mjs')
  process.exit(1)
}
