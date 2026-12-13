/**
 * 迭代 R11 · 黑盒（只走工具入口）：单会话技能目录 V2 的命中一致性、反馈记账与回执形态。
 *
 * 纪律：
 * - 行为断言只走 `engram_record` / `engram_consolidate` / `engram_feedback` / `engram_recall` 的
 *   `execute(args, exec)` 与工具自己声明的 `output.render`（宿主实际拿到的内容形态）；
 *   不 import `kernel/skills.js` 的任何内部函数，不读注册表/回执内部实现。
 * - 会话是手搓假会话（`seq` + `surface.nodes` + `eventAt`），真实宿主接受度属人工未验。
 * - 与 R9/R10 黑盒去重：① R9 用「两个相近技能 + 显式取另一个」，R10 用「专用短描述 vs 120 字
 *   合集」的取舍分支；本轮改成交错调用（A/B/A/B/A），逐次验证命中者、turn、chars 与 usage
 *   行一一对应、互不串账。② R9/R10 只验证一组 helped/hurt 后看一次全文；本轮把 feedback
 *   与 recall 交替四轮，逐次核对 uses 增量、回合号是否被 recall 推进、以及跌出高确定后的
 *   skill-trial 侧门。③ R10 是「先开后关」，本轮从 `skillCatalog=false` 起步：关闭期间的
 *   `{skill,load}`/`{skill}` 全文调用不得往会话注册表落任何状态，重开后必须仍是 first。
 *   ④ R10 的错误夹在 A 首给之后、验 B 的回合号；本轮把三类错误全部放在唯一技能首给之前，
 *   验「错误不写行、不占槽、不消耗给定序号」且正常调用仍是 first 全文。⑤ R10 验混合行类型；
 *   本轮补「逐行键集封闭」与「每行 chars 对齐当次回执序列化长度」的交叉核对。⑥ 本轮把
 *   `info`（工具返回对象）与 `block`（`output.render` 内容块）两种宿主形态都过一遍，证
 *   `reused` 对象在两种形态、两次渲染、正文首给与复用两种回执上都不丢且渲染无副作用。
 *
 * Run: node kernel/tests/iter-r11-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTools } from '../engine.js'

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
    if (process.env.R11_DEBUG === '1' && error && error.stack) console.log(error.stack)
  }
}

/* -------------------------------------------------------------------------- */
/* 公共搭建：临时库 + 假宿主会话 + 经工具沉淀技能                              */
/* -------------------------------------------------------------------------- */

const TYPE_PPT = 'PPT / 课件'
const INTENT_PAGE = '给研学课 PPT 插页（深蓝色调）'
const INTENT_COVER = '给研学课 PPT 做封面（深蓝色调）'
const NAME_PAGE = 'PPT 插页 R11'
const NAME_COVER = 'PPT 封面 R11'
const MARKER_PAGE = `R11-page 正文细节标记${'甲'.repeat(40)}`
const MARKER_COVER = `R11-cover 正文细节标记${'乙'.repeat(40)}`
const BODY_PAGE = [
  '# 何时用',
  '给研学课 PPT 插页时。',
  '',
  '## 插页做法',
  '- 插页先排内容再定版式',
  MARKER_PAGE,
  '',
  '## 插页避免',
  '- 插页堆表格',
  '',
  '## 插页例外',
  '- 无',
  '',
].join('\n')
const BODY_COVER = [
  '# 何时用',
  '给研学课 PPT 做封面时。',
  '',
  '## 封面做法',
  '- 封面两行标题',
  MARKER_COVER,
  '',
  '## 封面避免',
  '- 封面堆满文字',
  '',
  '## 封面例外',
  '- 无',
  '',
].join('\n')
const SAMPLES_PAGE = [
  { action: '插页按环节顺序排', outcome: 'success' },
  { action: '插页标题只占一行', outcome: 'success' },
  { action: '插页塞满表格', outcome: 'failed' },
]
const SAMPLES_COVER = [
  { action: '封面两行标题', outcome: 'success' },
  { action: '封面留白对齐', outcome: 'success' },
  { action: '封面堆满文字', outcome: 'failed' },
]

const PS_INTENT = '写 PowerShell 脚本 ps1 编码，避免中文乱码（R11）'
const PS_TYPE = '环境 / 部署'
const PS_NAME = 'PowerShell 编码 R11'
const PS_MARKER = `R11-ps 正文细节标记${'丙'.repeat(40)}`
const PS_BODY = [
  '# 何时用',
  '写 ps1 时。',
  '',
  '## 做法',
  '- 用 UTF-8 BOM 保存',
  PS_MARKER,
  '',
  '## 避免',
  '- 直接无 BOM',
  '',
  '## 常见例外',
  '- 无',
  '',
].join('\n')
const PS_SAMPLES = [
  { action: '保存为 UTF-8 BOM 并用 CRLF 换行', outcome: 'success' },
  { action: '用 BOM 编码保存 ps1，换行统一 CRLF', outcome: 'success' },
  { action: '直接 UTF-8 无 BOM 保存脚本', outcome: 'failed' },
]

const TOGGLE_INTENT = '校验 R11 导出文件名不含空格（关闭起步）'
const TOGGLE_TYPE = '文件 / 命名'
const TOGGLE_NAME = 'R11 导出文件名'
const TOGGLE_BODY = '纯文本技能：文件名先 NFKC，再把空格换成下划线；含路径分隔符直接拒绝。\n'
const TOGGLE_SAMPLES = [
  { action: '导出前把文件名空格换成下划线', outcome: 'success' },
  { action: '文件名先 NFKC 再校验路径分隔符', outcome: 'success' },
  { action: '直接把带空格的文件名丢给导出器', outcome: 'failed' },
]

const ERROR_INTENT = 'R11 唯一技能（错误在前）'
const ERROR_NAME = 'R11 唯一技能'
const ERROR_BODY = [
  '# 何时用',
  '错误在前。',
  '',
  '## 做法',
  '- 错误不占回合',
  '',
  '## 避免',
  '- 把错误当缺技能',
  '',
].join('\n')
const ERROR_SAMPLES = [
  { action: '错误后仍按首给', outcome: 'success' },
  { action: '复用回合号保持 1', outcome: 'success' },
  { action: '错误写 usage', outcome: 'failed' },
]

const U_INTENT = 'R11 使用记录技能（逐行键集）'
const U_TYPE = '测试 / 记账'
const U_NAME = 'R11 记账技能'
const U_MARKER = `R11-usage 正文细节标记${'丁'.repeat(40)}`
const U_BODY = [
  '# 何时用',
  '记账轮。',
  '',
  '## 做法',
  '- 逐行写 usage',
  U_MARKER,
  '',
  '## 避免',
  '- 正文进 usage',
  '',
].join('\n')
const U_SAMPLES = [
  { action: '记账前先清空临时目录', outcome: 'success' },
  { action: '每行都是独立 JSON', outcome: 'success' },
  { action: '把正文写进 usage', outcome: 'failed' },
]
const U_NON_SKILL_INTENT = '整理花园土壤酸碱度并记录堆肥温度（R11 无关意图）'

const RENDER_INTENT = 'R11 回执形态技能（info 与 block）'
const RENDER_TYPE = '测试 / 回执'
const RENDER_NAME = 'R11 形态技能'
const RENDER_MARKER = `R11-render 正文细节标记${'戊'.repeat(40)}`
const RENDER_BODY = [
  '# 何时用',
  '回执形态轮。',
  '',
  '## 做法',
  '- 先给全文再说',
  RENDER_MARKER,
  '',
  '## 避免',
  '- 复用回执重发正文',
  '',
  '## 常见例外',
  '- 无',
  '',
].join('\n')
const RENDER_SAMPLES = [
  { action: '首给全文', outcome: 'success' },
  { action: '复用只给回执', outcome: 'success' },
  { action: '复用重发正文', outcome: 'failed' },
]

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r11-bb-')), '.exp')

const toolOf = (tools, name) => {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool, `工具缺失：${name}`)
  return tool
}

const readUsageText = (dataDir) => {
  const file = path.join(dataDir, 'usage.jsonl')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

const readUsageRows = (dataDir, tool = 'engram_recall') => readUsageText(dataDir)
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line))
  .filter((row) => row.tool === tool)

const sha256Hex = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex')
const jsonLength = (value) => JSON.stringify(value).length

function newHost(prefix = 'r11-bb') {
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  const sessionId = `${prefix}-${randomUUID()}`
  return { session, sessionId, exec: { agent: { id: sessionId, session } } }
}

function newWorld(overrides = {}) {
  const dataDir = newDataDir()
  const config = { dataDir, autoBind: false, ...overrides }
  const tools = createTools(config)
  const host = newHost('r11-bb-main')
  return {
    dataDir,
    config,
    tools,
    recall: toolOf(tools, 'engram_recall'),
    feedback: toolOf(tools, 'engram_feedback'),
    host,
  }
}

/** 用工具入口沉淀一个技能：3 条同族样本 → engram_consolidate → helped × N。 */
function seedSkill(tools, options = {}) {
  const {
    intent,
    typeName,
    skillName,
    samples,
    body,
    helped = 3,
    tag = 'r11',
  } = options
  assert.ok(intent && typeName && skillName && samples && body, 'seedSkill 参数不全')
  const record = toolOf(tools, 'engram_record')
  const consolidate = toolOf(tools, 'engram_consolidate')
  const feedback = toolOf(tools, 'engram_feedback')
  samples.forEach((sample, index) => {
    const out = record.execute({ ...sample, intent, typeName, taskId: `${tag}-seed-${index}` })
    assert.equal(out.action, 'added', `样本 ${index + 1} 必须独立成条（不要互相取代）`)
  })
  const made = consolidate.execute({ intent, minSamples: samples.length, skillName, body })
  assert.equal(made.action, 'created', '应当沉淀出技能')
  for (let index = 0; index < helped; index += 1) {
    const out = feedback.execute({ id: `skill:${made.slug}`, result: 'helped' })
    assert.equal(out.action, 'skill-feedback', '技能反馈应记到技能账本')
  }
  return made.slug
}

/** 宿主把上一条工具结果落进日志：结果占 seq，再前进一条助手消息。 */
const appendResult = (host) => {
  const session = host.session
  const at = session.seq
  const nodes = new Set(session.surface.nodes)
  nodes.add(at)
  nodes.add(at + 1)
  session.surface.nodes = [...nodes]
  session.seq = at + 2
}

/** 一次调用后立刻取它写下的最后一条 usage 行（调用前后行数必须恰好 +1）。 */
function callAndRow(world, args, exec = world.host.exec) {
  const before = readUsageRows(world.dataDir).length
  const out = world.recall.execute(args, exec)
  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, before + 1, '每次 engram_recall 命中都只应写 1 条 usage 行')
  return { out, row: rows[rows.length - 1] }
}

/* -------------------------------------------------------------------------- */
/* 1. 相近描述技能交错调用：命中稳定 + usage 逐项对齐、互不串账                */
/* -------------------------------------------------------------------------- */

await check('1 相近描述双技能 A/B 交错调用 5 次：每次命中对应技能、turn 1/2 不串、chars 与 usage 行逐项对齐，复用回执只带本技能锚点', () => {
  const world = newWorld()
  const slugA = seedSkill(world.tools, {
    intent: INTENT_PAGE,
    typeName: TYPE_PPT,
    skillName: NAME_PAGE,
    samples: SAMPLES_PAGE,
    body: BODY_PAGE,
    tag: 'r11-c1a',
  })
  const slugB = seedSkill(world.tools, {
    intent: INTENT_COVER,
    typeName: TYPE_PPT,
    skillName: NAME_COVER,
    samples: SAMPLES_COVER,
    body: BODY_COVER,
    tag: 'r11-c1b',
  })
  assert.notEqual(slugA, slugB, '两个技能必须是不同 slug')
  const anchorA = ['## 插页做法', '## 插页避免', '## 插页例外']
  const anchorB = ['## 封面做法', '## 封面避免', '## 封面例外']
  const returns = []

  const firstA = callAndRow(world, { intent: INTENT_PAGE })
  returns.push(firstA.out)
  assert.equal(firstA.out.mode, 'skill', 'A 的 intent 必须命中技能，不能退回经验列表')
  assert.equal(firstA.out.skill.id, slugA, 'A 的 intent 必须命中 A（不能串到描述相近的 B）')
  assert.deepEqual(firstA.out.give, { state: 'first', reason: 'first' })
  assert.equal(firstA.out.skill.body.trim(), BODY_PAGE.trim(), 'A 首给正文必须完整')
  assert.equal(firstA.row.skill, slugA, 'usage 的 skill 必须就是返回的技能')
  assert.equal(firstA.row.mode, 'skill')
  assert.equal(firstA.row.reused, 'first')
  assert.equal(firstA.row.catalogSize, 1, 'A 首给后目录只有 1 条')
  assert.equal(firstA.row.chars, jsonLength(firstA.out), 'usage.chars 必须等于本次回执序列化长度')
  assert.equal(firstA.row.bodyHash, sha256Hex(BODY_PAGE).slice(0, 16))
  assert.match(firstA.row.session, /^[0-9a-f]{8}$/)

  appendResult(world.host)
  const firstB = callAndRow(world, { intent: INTENT_COVER })
  returns.push(firstB.out)
  assert.equal(firstB.out.mode, 'skill', 'B 的 intent 也必须命中技能')
  assert.equal(firstB.out.skill.id, slugB, 'B 的 intent 必须命中 B（不能串到 A）')
  assert.deepEqual(firstB.out.give, { state: 'first', reason: 'first' })
  assert.equal(firstB.out.skill.body.trim(), BODY_COVER.trim(), 'B 首给正文必须完整')
  assert.equal(firstB.row.skill, slugB)
  assert.equal(firstB.row.reused, 'first')
  assert.equal(firstB.row.catalogSize, 2, 'A/B 各首给一次后目录 2 条')
  assert.equal(firstB.row.chars, jsonLength(firstB.out))

  appendResult(world.host)
  const secondA = callAndRow(world, { intent: INTENT_PAGE })
  returns.push(secondA.out)
  assert.equal(secondA.out.mode, 'skill-reuse', 'A 第二次必须复用')
  assert.equal(secondA.out.skill, slugA, '交错调用后 A 的复用不得串到 B')
  assert.equal(secondA.out.reused.turn, 1, 'A 的首给回合号是 1，不因 B 首给而过期')
  assert.equal(secondA.out.reused.chars, BODY_PAGE.length)
  assert.deepEqual(secondA.out.anchors, anchorA, 'A 的复用回执只能带 A 的二级标题锚点')
  assert.equal(JSON.stringify(secondA.out).includes(MARKER_PAGE), false, '复用回执不得含正文')
  assert.equal(JSON.stringify(secondA.out).includes(MARKER_COVER), false, 'A 的复用回执不得混入 B 的正文')
  assert.ok(jsonLength(secondA.out) <= 400)
  assert.equal(secondA.row.skill, slugA)
  assert.equal(secondA.row.mode, 'skill-reuse')
  assert.equal(secondA.row.reused, 'reuse')
  assert.equal(secondA.row.catalogSize, 2)
  assert.equal(secondA.row.chars, jsonLength(secondA.out))

  appendResult(world.host)
  const secondB = callAndRow(world, { intent: INTENT_COVER })
  returns.push(secondB.out)
  assert.equal(secondB.out.mode, 'skill-reuse')
  assert.equal(secondB.out.skill, slugB)
  assert.equal(secondB.out.reused.turn, 2, 'B 的首给回合号是 2（第二次给全文）')
  assert.equal(secondB.out.reused.chars, BODY_COVER.length)
  assert.deepEqual(secondB.out.anchors, anchorB, 'B 的复用回执只能带 B 的锚点')
  assert.equal(JSON.stringify(secondB.out).includes(MARKER_COVER), false)
  assert.equal(secondB.row.skill, slugB)
  assert.equal(secondB.row.chars, jsonLength(secondB.out))

  appendResult(world.host)
  const thirdA = callAndRow(world, { intent: INTENT_PAGE })
  returns.push(thirdA.out)
  assert.equal(thirdA.out.mode, 'skill-reuse', 'A 第三次仍复用，不抖动')
  assert.equal(thirdA.out.skill, slugA)
  assert.equal(thirdA.out.reused.turn, 1, '交错调用不得推进 A 的首给回合号')
  assert.equal(thirdA.row.catalogSize, 2)

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map((row) => row.skill), [slugA, slugB, slugA, slugB, slugA], '五条 usage 的 skill 必须与每次返回逐项一致')
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill', 'skill-reuse', 'skill-reuse', 'skill-reuse'], 'A/B 各首给一次 + 三次复用')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'reuse', 'reuse', 'reuse'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 2, 2, 2], '目录条数只随真实命中技能数增长')
  assert.deepEqual(rows.map((row) => row.chars), returns.map((item) => jsonLength(item)), '每条 usage 的 chars 必须逐次等于当次回执序列化长度')
})

/* -------------------------------------------------------------------------- */
/* 2. engram_feedback 前后交替 recall：uses 逐步推进、回执三态与阈值侧门          */
/* -------------------------------------------------------------------------- */

await check('2 feedback 与 recall 交替四轮：uses 只在 feedback 后 +1（3→4→5→6）、复用回执不暴露 uses、跌出高确定后 intent+load 变 skill-trial', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, {
    intent: PS_INTENT,
    typeName: PS_TYPE,
    skillName: PS_NAME,
    samples: PS_SAMPLES,
    body: PS_BODY,
    tag: 'r11-c2',
  })
  const bodyLength = PS_BODY.length

  const first = callAndRow(world, { intent: PS_INTENT })
  assert.equal(first.out.mode, 'skill')
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' })
  const conf0 = first.out.skill.confidence
  assert.equal(conf0.uses, 3, '种子 helped×3 后 uses=3')
  assert.equal(conf0.helped, 3)
  assert.equal(conf0.hurt, 0)
  assert.equal(conf0.uses, conf0.helped + conf0.hurt)

  // 第一次 load：recall 不能改 uses（§3.6 复用只记账、不动 uses；load 也不回填）。
  appendResult(world.host)
  const load1 = callAndRow(world, { intent: PS_INTENT, load: true })
  assert.equal(load1.out.mode, 'skill', 'helped 比例 1.0 高于阈值时 intent+load 仍是高确定技能全文')
  assert.deepEqual(load1.out.give, { state: 'regive', reason: 'load' })
  assert.equal(load1.out.skill.confidence.uses, 3, 'recall 本身不得推进 uses')
  assert.equal(Object.prototype.hasOwnProperty.call(load1.out, 'reused'), false, '全文形态只给 give，不给复用回执')
  assert.equal(load1.row.reused, 'regive')
  assert.equal(load1.row.reuseReason, 'load')
  assert.equal(load1.row.skill, slug)

  // helped +1：uses 3→4，回执 confident=true。
  const helped = world.feedback.execute({ id: `skill:${slug}`, result: 'helped' })
  assert.equal(helped.action, 'skill-feedback')
  assert.equal(helped.result, 'helped')
  assert.equal(helped.confident, true, '4/4 比例 1.0 应仍为高确定')
  assert.equal(typeof helped.commit, 'boolean')

  appendResult(world.host)
  const load2 = callAndRow(world, { intent: PS_INTENT, load: true })
  assert.equal(load2.out.mode, 'skill')
  assert.deepEqual(load2.out.give, { state: 'regive', reason: 'load' })
  assert.equal(load2.out.skill.confidence.uses, 4, 'helped 后 uses 必须为 4')
  assert.equal(load2.out.skill.confidence.helped, 4)
  assert.equal(load2.out.skill.confidence.hurt, 0)
  assert.equal(load2.out.skill.confidence.uses, load2.out.skill.confidence.helped + load2.out.skill.confidence.hurt)
  assert.equal(Object.prototype.hasOwnProperty.call(load2.out, 'reused'), false, '全文形态不暴露复用回执')

  // 复用回执不暴露账本：uses 只能从全文回执读，复用形态不给 confidence。
  appendResult(world.host)
  const reuse = callAndRow(world, { intent: PS_INTENT })
  assert.equal(reuse.out.mode, 'skill-reuse')
  assert.equal(reuse.out.skill, slug)
  assert.equal(reuse.out.reused.turn, 3, '首给 + 两次 load 全文后，复用记 turn=3')
  assert.equal(reuse.out.reused.chars, bodyLength)
  assert.equal(Object.prototype.hasOwnProperty.call(reuse.out, 'confidence'), false, '复用回执不暴露技能账本')
  assert.equal(JSON.stringify(reuse.out).includes(PS_MARKER), false)
  assert.equal(reuse.row.reused, 'reuse')
  assert.equal(reuse.row.reuseReason, 'visible')

  // hurt +1：uses 5，比例 4/5=0.8 仍在阈值上（>=0.8）。
  const hurt1 = world.feedback.execute({ id: `skill:${slug}`, result: 'hurt' })
  assert.equal(hurt1.action, 'skill-feedback')
  assert.equal(hurt1.confident, true, '4/5=0.8 未跌破 0.8，应仍为高确定')
  assert.equal(typeof hurt1.commit, 'boolean')

  appendResult(world.host)
  const load3 = callAndRow(world, { intent: PS_INTENT, load: true })
  assert.equal(load3.out.mode, 'skill', '4/5=0.8 仍高确定，不应打回试用')
  assert.deepEqual(load3.out.give, { state: 'regive', reason: 'load' })
  assert.equal(load3.out.skill.confidence.uses, 5, 'hurt 也推进 uses：3→4→5')
  assert.equal(load3.out.skill.confidence.helped, 4)
  assert.equal(load3.out.skill.confidence.hurt, 1)
  assert.equal(load3.out.skill.confidence.uses, load3.out.skill.confidence.helped + load3.out.skill.confidence.hurt)
  assert.equal(Object.prototype.hasOwnProperty.call(load3.out, 'reused'), false, '全文形态不暴露复用回执')

  // 再 hurt：uses 6，比例 4/6≈0.667 跌破阈值 → 反馈回执 confident=false。
  const hurt2 = world.feedback.execute({ id: `skill:${slug}`, result: 'hurt' })
  assert.equal(hurt2.action, 'skill-feedback')
  assert.equal(hurt2.confident, false, '4/6≈0.667 已跌破 0.8：反馈回执必须说跌出高确定')

  appendResult(world.host)
  const trial = callAndRow(world, { intent: PS_INTENT, load: true })
  assert.equal(trial.out.mode, 'skill-trial', '跌出高确定后 intent 命中的全文形态必须是试用技能')
  assert.deepEqual(trial.out.give, { state: 'regive', reason: 'load' })
  const confTrial = trial.out.skill.confidence
  assert.equal(confTrial.uses, 6, '两次 hurt 后 uses=6')
  assert.equal(confTrial.helped, 4)
  assert.equal(confTrial.hurt, 2)
  assert.equal(confTrial.uses, confTrial.helped + confTrial.hurt, 'uses === helped + hurt 不变量不得破')
  assert.equal(trial.out.skill.body.trim(), PS_BODY.trim(), '试用全文仍必须完整')
  assert.equal(Object.prototype.hasOwnProperty.call(trial.out, 'reused'), false, '试用全文形态不暴露复用回执')
  assert.ok(trial.out.note.includes('试用技能'), '试用全文必须说明是试用技能')

  // 跌出高确定后，已给过的正文仍在可见面 → 同 intent 不带 load 仍走复用。
  appendResult(world.host)
  const reuseAfterHurt = callAndRow(world, { intent: PS_INTENT })
  assert.equal(reuseAfterHurt.out.mode, 'skill-reuse', 'confidence 下降不得把已给过的技能打回首次全文')
  assert.equal(reuseAfterHurt.out.skill, slug)
  assert.equal(reuseAfterHurt.out.reused.turn, 5, '首给 + 四次 load 全文后，复用记 turn=5')
  assert.equal(reuseAfterHurt.out.reused.chars, bodyLength)

  const recallRows = readUsageRows(world.dataDir)
  assert.equal(recallRows.length, 7, '首给 + 4 次 load 全文 + 2 次复用 = 7 条 recall 行')
  assert.deepEqual(recallRows.map((row) => row.reused), ['first', 'regive', 'regive', 'reuse', 'regive', 'regive', 'reuse'])
  assert.deepEqual(recallRows.map((row) => row.mode), ['skill', 'skill', 'skill', 'skill-reuse', 'skill', 'skill-trial', 'skill-reuse'])
  assert.deepEqual(recallRows.map((row) => row.reuseReason), ['first', 'load', 'load', 'visible', 'load', 'load', 'visible'])
  assert.deepEqual(recallRows.map((row) => row.skill), Array(7).fill(slug))
  assert.deepEqual(recallRows.map((row) => row.chars), [jsonLength(first.out), jsonLength(load1.out), jsonLength(load2.out), jsonLength(reuse.out), jsonLength(load3.out), jsonLength(trial.out), jsonLength(reuseAfterHurt.out)])

  const feedbackRows = readUsageRows(world.dataDir, 'engram_feedback')
  assert.equal(feedbackRows.length, 6, '3 条种子 helped + 1 次 helped + 2 次 hurt = 6 条')
  assert.deepEqual(feedbackRows.map((row) => row.result), ['helped', 'helped', 'helped', 'helped', 'hurt', 'hurt'])
  assert.deepEqual(feedbackRows.map((row) => row.confident), [false, false, true, true, true, false], 'confident 必须随 helped 比例与阈值同步')
  assert.deepEqual(feedbackRows.map((row) => row.id), Array(6).fill(`skill:${slug}`))
})

/* -------------------------------------------------------------------------- */
/* 3. {skill,load} × skillCatalog=false：关闭期不落注册表，重开后仍是 first    */
/* -------------------------------------------------------------------------- */

await check('3 skillCatalog=false 起步：{skill,load} 与 {skill} 都只给全文且不写 0.21 键、不登记会话；重开后 {skill} 仍是 first 全文，再 load 才 regive', () => {
  const world = newWorld({ skillCatalog: false })
  const slug = seedSkill(world.tools, {
    intent: TOGGLE_INTENT,
    typeName: TOGGLE_TYPE,
    skillName: TOGGLE_NAME,
    samples: TOGGLE_SAMPLES,
    body: TOGGLE_BODY,
    tag: 'r11-c3',
  })
  const explicitKeys = ['at', 'chars', 'hit', 'intent', 'mode', 'skill', 'tool']

  // 关闭期第一次：显式 {skill, load:true} 必须完全退回 0.20.9 全文，且不落任何会话状态。
  const offLoad = callAndRow(world, { skill: slug, load: true })
  assert.equal(offLoad.out.mode, 'skill', '关闭总开关后显式入口仍是全文')
  assert.equal(offLoad.out.skill.id, slug)
  assert.equal(offLoad.out.skill.body.trim(), TOGGLE_BODY.trim())
  assert.equal(Object.prototype.hasOwnProperty.call(offLoad.out, 'give'), false, '关闭后不得出现三态 give')
  assert.equal(Object.prototype.hasOwnProperty.call(offLoad.out, 'reused'), false, '关闭后不得出现复用回执')
  assert.deepEqual(Object.keys(offLoad.row).sort(), explicitKeys, '关闭后显式行只能是 0.20.9 的 7 键')
  for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
    assert.equal(Object.prototype.hasOwnProperty.call(offLoad.row, key), false, `关闭后显式行不得出现 0.21 键 ${key}`)
  }
  assert.equal(offLoad.row.chars, jsonLength(offLoad.out))

  // 关闭期第二次：不传 load 也必须全文（不能因为上次给过就复用）。
  const offBare = callAndRow(world, { skill: slug })
  assert.equal(offBare.out.mode, 'skill')
  assert.equal(offBare.out.skill.body.trim(), TOGGLE_BODY.trim())
  assert.equal(Object.prototype.hasOwnProperty.call(offBare.out, 'give'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(offBare.out, 'reused'), false)
  assert.deepEqual(Object.keys(offBare.row).sort(), explicitKeys)

  // 重开：关闭期间两次全文都没登记 → 现在 {skill} 必须按 first 给全文（不是复用）。
  world.config.skillCatalog = true
  const firstOn = callAndRow(world, { skill: slug })
  assert.equal(firstOn.out.mode, 'skill')
  assert.deepEqual(firstOn.out.give, { state: 'first', reason: 'first' }, '关闭期间的全文调用不得往会话注册表落状态')
  assert.equal(firstOn.out.skill.body.trim(), TOGGLE_BODY.trim(), '重开后首次仍给完整正文')
  assert.equal(firstOn.row.reused, 'first')
  assert.equal(firstOn.row.catalog, true)
  assert.equal(firstOn.row.catalogSize, 1, '重开后第一次命中才建立目录条目')
  assert.equal(firstOn.row.chars, jsonLength(firstOn.out))

  // 重开后 load:true → regive/load，回合号推进到 2。
  appendResult(world.host)
  const onLoad = callAndRow(world, { skill: slug, load: true })
  assert.equal(onLoad.out.mode, 'skill')
  assert.deepEqual(onLoad.out.give, { state: 'regive', reason: 'load' })
  assert.equal(onLoad.out.skill.body.trim(), TOGGLE_BODY.trim())
  assert.equal(onLoad.row.reused, 'regive')
  assert.equal(onLoad.row.reuseReason, 'load')
  assert.equal(onLoad.row.catalogSize, 1)
  assert.equal(onLoad.row.chars, jsonLength(onLoad.out))

  // 再同 intent → 复用 turn=2（首给/重给各推进一次）。
  appendResult(world.host)
  const reuse = callAndRow(world, { intent: TOGGLE_INTENT })
  assert.equal(reuse.out.mode, 'skill-reuse')
  assert.equal(reuse.out.skill, slug)
  assert.equal(reuse.out.reused.turn, 2, 'first 与 regive 两次给全文后，复用记 turn=2')
  assert.equal(reuse.out.reused.chars, TOGGLE_BODY.length)
  assert.equal(reuse.row.catalogSize, 1)

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill', 'skill', 'skill', 'skill-reuse'])
  assert.deepEqual(rows.map((row) => row.reused === undefined ? '(none)' : row.reused), ['(none)', '(none)', 'first', 'regive', 'reuse'])
  assert.deepEqual(rows.map((row) => row.catalog === undefined ? '(none)' : row.catalog), ['(none)', '(none)', true, true, true], '关闭期两行不得写 catalog 键')
  assert.deepEqual(rows.map((row) => row.catalogSize === undefined ? '(none)' : row.catalogSize), ['(none)', '(none)', 1, 1, 1])
  assert.deepEqual(rows.map((row) => row.chars), [
    jsonLength(offLoad.out),
    jsonLength(offBare.out),
    jsonLength(firstOn.out),
    jsonLength(onLoad.out),
    jsonLength(reuse.out),
  ])
})

/* -------------------------------------------------------------------------- */
/* 4. 连续 no-such-skill 后正常调用：仍 first 全文、回合号从 1 起              */
/* -------------------------------------------------------------------------- */

await check('4 三类 no-such-skill 全部放在首给之前：错误精确回显、不写行不占槽不消耗给定序号；正常调用仍 first 全文并给满正文', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, {
    intent: ERROR_INTENT,
    typeName: TYPE_PPT,
    skillName: ERROR_NAME,
    samples: ERROR_SAMPLES,
    body: ERROR_BODY,
    tag: 'r11-c4',
  })
  const rowsBefore = readUsageRows(world.dataDir).length
  const badInputs = ['ghost-r11-plain', 'skill:ghost-r11-prefixed', 'engram:ghost-r11-engram']
  for (const [index, tried] of badInputs.entries()) {
    const out = world.recall.execute({ skill: tried, load: index % 2 === 0 }, world.host.exec)
    assert.deepEqual(out, { error: 'no-such-skill', tried }, `第 ${index + 1} 次坏 slug 必须精确回显原始入参`)
    assert.deepEqual(Object.keys(out).sort(), ['error', 'tried'], '错误回执只能有 error/tried 两个键')
    assert.equal(out.mode, undefined, '错误回执不得带 mode')
  }
  assert.equal(readUsageRows(world.dataDir).length, rowsBefore, '三类错误都不得写 usage 行')

  // 正常调用：必须是 first 全文，而不是 regive/shadowed；目录只有 1 条。
  const first = callAndRow(world, { intent: ERROR_INTENT })
  assert.equal(first.out.mode, 'skill', '错误之后正常调用必须命中技能')
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' }, '错误不得消耗「给全文」序号：正常调用仍是 first')
  assert.equal(first.out.skill.id, slug)
  assert.equal(first.out.skill.body.trim(), ERROR_BODY.trim(), 'first 全文必须完整')
  assert.equal(first.row.reused, 'first')
  assert.equal(first.row.catalogSize, 1, '错误不占目录槽位')
  assert.equal(first.row.chars, jsonLength(first.out))

  // 首给之后再插一次错误，再复用：回合号仍是 1，正文长度不变。
  const again = world.recall.execute({ skill: 'engram:ghost-r11-after-first', load: true }, world.host.exec)
  assert.deepEqual(again, { error: 'no-such-skill', tried: 'engram:ghost-r11-after-first' })
  appendResult(world.host)
  const reuse = callAndRow(world, { intent: ERROR_INTENT })
  assert.equal(reuse.out.mode, 'skill-reuse')
  assert.equal(reuse.out.skill, slug)
  assert.equal(reuse.out.reused.turn, 1, '错误不得把首给回合号顶到 2 以上')
  assert.equal(reuse.out.reused.chars, ERROR_BODY.length)
  assert.equal(reuse.row.catalogSize, 1)

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 2, '只有 first 与 reuse 两行；四次错误都不写行')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse'])
  assert.deepEqual(rows.map((row) => row.skill), [slug, slug])
  assert.deepEqual(rows.map((row) => row.chars), [jsonLength(first.out), jsonLength(reuse.out)])
})

/* -------------------------------------------------------------------------- */
/* 5. usage.jsonl 逐行 parse + 键集封闭 + 类型/值域 + 与当次回执对齐            */
/* -------------------------------------------------------------------------- */

await check('5 usage.jsonl 12 行逐行 JSON.parse、tool 键集封闭、at 合法非递减；每行字段类型/值域正确且 recall 行 chars 逐次等于回执长度', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, {
    intent: U_INTENT,
    typeName: U_TYPE,
    skillName: U_NAME,
    samples: U_SAMPLES,
    body: U_BODY,
    tag: 'r11-c5',
  })

  const first = callAndRow(world, { intent: U_INTENT })
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' })
  appendResult(world.host)
  const reuse = callAndRow(world, { intent: U_INTENT })
  assert.equal(reuse.out.mode, 'skill-reuse')
  appendResult(world.host)
  const regive = callAndRow(world, { skill: slug, load: true })
  assert.deepEqual(regive.out.give, { state: 'regive', reason: 'load' })
  const hurt = world.feedback.execute({ id: `skill:${slug}`, result: 'hurt' })
  assert.equal(hurt.action, 'skill-feedback')
  const nonSkill = world.recall.execute({ intent: U_NON_SKILL_INTENT }, world.host.exec)
  assert.ok(Array.isArray(nonSkill.candidates), '普通召回必须返回 candidates 数组')
  assert.equal(nonSkill.candidates.length, 0, '无关意图不得命中候选')
  const returns = [first.out, reuse.out, regive.out, nonSkill]

  const raw = readUsageText(world.dataDir)
  assert.ok(!raw.includes(world.host.sessionId), 'usage.jsonl 不得落原始 sessionId')
  const lines = raw.split('\n').filter((line) => line.trim() !== '')
  assert.equal(lines.length, 12, '3 record + 1 consolidate + 4 feedback（helped×3+hurt）+ 4 recall（首给/复用/重给/普通）')
  const rows = []
  for (const [index, line] of lines.entries()) {
    assert.doesNotThrow(() => { rows.push(JSON.parse(line)) }, `第 ${index + 1} 行必须是合法 JSON`)
  }
  assert.equal(rows.length, 12)

  const allowedKeys = {
    engram_record: ['at', 'tool', 'op', 'id', 'intent', 'action', 'outcome', 'verdict', 'typeName', 'hits', 'chars', 'skill'],
    engram_consolidate: ['at', 'tool', 'slug', 'derivedFrom', 'commit', 'files'],
    engram_feedback: ['at', 'tool', 'id', 'result', 'skill', 'confident', 'commit', 'G_before', 'G_after', 'outcome'],
    engram_recall: ['at', 'tool', 'intent', 'mode', 'skill', 'candidates', 'hit', 'marked', 'reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize', 'chars', 'neighbors', 'cold', 'route', 'route_score', 'limit', 'ids', 'induction', 'markedCount'],
  }
  const allowedTools = Object.keys(allowedKeys)
  for (const [index, row] of rows.entries()) {
    const label = `第 ${index + 1} 行`
    assert.equal(typeof row, 'object', `${label}必须是对象`)
    assert.equal(Array.isArray(row), false, `${label}不得是数组`)
    assert.equal(typeof row.at, 'string', `${label}必须有 at`)
    assert.equal(new Date(row.at).toISOString(), row.at, `${label}的 at 必须是合法 ISO`)
    assert.ok(allowedTools.includes(row.tool), `${label}的 tool 非法：${row.tool}`)
    for (const key of Object.keys(row)) {
      assert.ok(allowedKeys[row.tool].includes(key), `${label}（${row.tool}）出现未登记键：${key}`)
    }
  }
  const ats = rows.map((row) => row.at)
  for (let index = 1; index < ats.length; index += 1) {
    assert.ok(ats[index - 1] <= ats[index], `第 ${index + 1} 行 at 不得早于上一行（${ats[index - 1]} → ${ats[index]}）`)
  }

  const recordRows = rows.filter((row) => row.tool === 'engram_record')
  assert.equal(recordRows.length, 3)
  for (const row of recordRows) {
    assert.equal(typeof row.op, 'string')
    assert.match(row.id, /^ex_/, 'record 行的 id 必须是经验 id')
    assert.equal(typeof row.intent, 'string')
    assert.equal(typeof row.action, 'string')
    assert.ok(['success', 'failed', 'partial', 'unknown'].includes(row.outcome), `outcome 值域非法：${row.outcome}`)
    assert.equal(typeof row.verdict, 'string')
    assert.equal(typeof row.typeName, 'string')
    assert.ok(Number.isSafeInteger(row.hits) && row.hits >= 1)
    assert.ok(Number.isSafeInteger(row.chars) && row.chars > 0)
  }

  const consolidateRows = rows.filter((row) => row.tool === 'engram_consolidate')
  assert.equal(consolidateRows.length, 1)
  assert.equal(consolidateRows[0].slug, slug)
  assert.ok(Number.isSafeInteger(consolidateRows[0].derivedFrom) && consolidateRows[0].derivedFrom >= 3)
  assert.equal(typeof consolidateRows[0].commit, 'boolean')
  assert.ok(Number.isSafeInteger(consolidateRows[0].files) && consolidateRows[0].files >= 0)

  const feedbackRows = rows.filter((row) => row.tool === 'engram_feedback')
  assert.equal(feedbackRows.length, 4)
  assert.deepEqual(feedbackRows.map((row) => row.result), ['helped', 'helped', 'helped', 'hurt'])
  assert.deepEqual(feedbackRows.map((row) => row.confident), [false, false, true, false])
  for (const row of feedbackRows) {
    assert.equal(row.skill, slug)
    assert.equal(row.id, `skill:${slug}`)
    assert.equal(typeof row.confident, 'boolean')
    assert.equal(typeof row.commit, 'boolean')
  }

  const recallRows = rows.filter((row) => row.tool === 'engram_recall')
  assert.equal(recallRows.length, 4, '首给/复用/重给/普通召回各 1 行')
  assert.deepEqual(recallRows.map((row) => row.chars), returns.map((item) => jsonLength(item)), 'recall 行 chars 必须逐次等于该次回执序列化长度')

  const [firstRow, reuseRow, regiveRow, plain] = recallRows
  assert.equal(firstRow.skill, slug)
  assert.equal(firstRow.mode, 'skill')
  assert.equal(firstRow.reused, 'first')
  assert.equal(firstRow.reuseReason, 'first')
  assert.equal(firstRow.catalog, true)
  assert.equal(firstRow.catalogSize, 1)
  assert.equal(firstRow.marked, false)
  assert.equal(firstRow.candidates, first.out.candidates.length, '技能行的 candidates 必须等于该次返回的经验候选数')
  assert.equal(firstRow.hit, true)
  assert.equal(firstRow.bodyHash, sha256Hex(U_BODY).slice(0, 16), 'bodyHash 必须是正文 sha256 前 16 位')
  assert.match(firstRow.session, /^[0-9a-f]{8}$/, 'session 必须是 8 位十六进制短哈希')

  assert.equal(reuseRow.skill, slug)
  assert.equal(reuseRow.mode, 'skill-reuse')
  assert.equal(reuseRow.reused, 'reuse')
  assert.equal(reuseRow.reuseReason, 'visible')
  assert.equal(reuseRow.catalogSize, 1)
  assert.equal(Object.prototype.hasOwnProperty.call(reuseRow, 'marked'), false, '复用行沿用 0.20.9 键集（无 marked）')
  assert.equal(Object.prototype.hasOwnProperty.call(reuseRow, 'candidates'), false)

  assert.equal(regiveRow.skill, slug)
  assert.equal(regiveRow.mode, 'skill')
  assert.equal(regiveRow.reused, 'regive')
  assert.equal(regiveRow.reuseReason, 'load')
  assert.equal(regiveRow.catalogSize, 1)
  assert.equal(Object.prototype.hasOwnProperty.call(regiveRow, 'marked'), false, '显式入口全文行没有 marked 键')
  assert.equal(regiveRow.bodyHash, sha256Hex(U_BODY).slice(0, 16))

  assert.equal(plain.candidates, 0)
  assert.equal(plain.hit, false)
  assert.ok(['advantage', 'evidence', 'blend'].includes(plain.mode), `普通召回 mode 非法：${plain.mode}`)
  assert.equal(plain.cold, false)
  assert.equal(typeof plain.route, 'string')
  assert.equal(typeof plain.route_score, 'number')
  assert.ok(Number.isSafeInteger(plain.limit) && plain.limit >= 1)
  assert.ok(Array.isArray(plain.ids) && plain.ids.length === 0)
  assert.equal(typeof plain.induction, 'boolean')
  assert.equal(plain.marked, false)
  assert.equal(plain.markedCount, 0)
  for (const key of ['reused', 'skill', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
    assert.equal(Object.prototype.hasOwnProperty.call(plain, key), false, `非技能召回行不得出现技能键 ${key}`)
  }
})

/* -------------------------------------------------------------------------- */
/* 6. info（返回对象）与 block（render 内容块）两种形态：reused 不丢、渲染无副作用 */
/* -------------------------------------------------------------------------- */

await check('6 info 与 block 两种返回形态：复用回执的 reused 逐字段保留、render 文本=JSON.stringify(info)、两次渲染不写 usage、首给全文形态同样不丢 give/body', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, {
    intent: RENDER_INTENT,
    typeName: RENDER_TYPE,
    skillName: RENDER_NAME,
    samples: RENDER_SAMPLES,
    body: RENDER_BODY,
    tag: 'r11-c6',
  })

  const first = callAndRow(world, { intent: RENDER_INTENT })
  assert.equal(first.out.mode, 'skill')
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' })
  assert.equal(first.out.skill.body.trim(), RENDER_BODY.trim())
  const bodyLength = first.out.skill.body.length

  // 首给全文的 block 形态也必须保留 give 与完整正文（render 不得截断/丢字段）。
  const firstBlocks = world.recall.output.render({ intent: RENDER_INTENT }, first.out)
  assert.equal(Array.isArray(firstBlocks), true)
  assert.equal(firstBlocks.length, 1)
  assert.equal(firstBlocks[0].type, 'text')
  assert.equal(typeof firstBlocks[0].text, 'string')
  const firstParsed = JSON.parse(firstBlocks[0].text)
  // 宿主 block 是 JSON 序列化形态：undefined 字段按 JSON 规则消失，属序列化契约而非丢字段。
  assert.deepEqual(firstParsed, JSON.parse(JSON.stringify(first.out)), '首给全文 block 必须与 info 逐字段一致')
  assert.deepEqual(firstParsed.give, { state: 'first', reason: 'first' })
  assert.equal(firstParsed.skill.body.trim(), RENDER_BODY.trim(), 'block 形态不得截断正文')

  appendResult(world.host)
  const reuse = callAndRow(world, { intent: RENDER_INTENT })
  assert.equal(reuse.out.mode, 'skill-reuse')
  assert.equal(reuse.out.skill, slug)
  assert.equal(reuse.out.reused.turn, 1)
  assert.equal(reuse.out.reused.chars, bodyLength)
  assert.equal(Object.prototype.hasOwnProperty.call(reuse.out, 'reused'), true, 'info 形态必须保留 reused')

  const usageRowsBeforeRender = readUsageRows(world.dataDir).length
  const blocks = world.recall.output.render({ intent: RENDER_INTENT }, reuse.out)
  assert.equal(Array.isArray(blocks), true)
  assert.equal(blocks.length, 1, '渲染必须只产出一个内容块')
  assert.equal(blocks[0].type, 'text')
  assert.equal(typeof blocks[0].text, 'string')
  assert.equal(blocks[0].text, JSON.stringify(reuse.out), 'block 文本必须就是 info 的 JSON 序列化（逐字段不丢）')
  const blockParsed = JSON.parse(blocks[0].text)
  assert.deepEqual(blockParsed, reuse.out, 'block 解析后必须与 info 逐字段一致')
  assert.equal(Object.prototype.hasOwnProperty.call(blockParsed, 'reused'), true, 'block 形态必须保留 reused')
  assert.deepEqual(blockParsed.reused, reuse.out.reused, 'block 的 reused 必须与 info 的 reused 完全相同')
  assert.equal(typeof blockParsed.reused.turn, 'number')
  assert.equal(typeof blockParsed.reused.chars, 'number')
  assert.equal(typeof blockParsed.reused.skillFile, 'string')
  assert.equal(blockParsed.reused.turn, 1)
  assert.equal(blockParsed.reused.chars, bodyLength)
  assert.ok(blockParsed.reused.skillFile.endsWith('SKILL.md'))
  assert.equal(blockParsed.anchors.length, 3)
  assert.ok(blockParsed.note.includes("engram_recall({skill:'" + slug + "', load:true})"), '复用回执必须保留重取指引')
  assert.equal(JSON.stringify(blockParsed).includes(RENDER_MARKER), false, 'block 形态的复用回执不得含正文')

  // 渲染是宿主侧格式转换：不得写 usage、不得改会话注册表/回合号。
  const blocksAgain = world.recall.output.render({ intent: RENDER_INTENT }, reuse.out)
  assert.deepEqual(blocksAgain, blocks, '同一 info 两次渲染必须逐字段一致')
  assert.equal(readUsageRows(world.dataDir).length, usageRowsBeforeRender, '渲染不得写 usage 行')
  appendResult(world.host)
  const afterRender = callAndRow(world, { intent: RENDER_INTENT })
  assert.equal(afterRender.out.mode, 'skill-reuse', '渲染之后同 intent 仍复用')
  assert.equal(afterRender.out.skill, slug)
  assert.equal(afterRender.out.reused.turn, 1, '渲染不得推进给全文回合号')
  assert.equal(afterRender.out.reused.chars, bodyLength)

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 3, '首给 + 复用 + 渲染后的复用 = 3 条 recall 行；两次渲染不写行')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse'])
  assert.deepEqual(rows.map((row) => row.skill), [slug, slug, slug])
  assert.deepEqual(rows.map((row) => row.chars), [jsonLength(first.out), jsonLength(reuse.out), jsonLength(afterRender.out)])
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
