/**
 * 迭代 R10 · 黑盒（只走工具入口）：单会话技能目录 V2 的恢复链路与记账面。
 *
 * 纪律：
 * - 行为断言只走 `engram_record` / `engram_consolidate` / `engram_feedback` / `engram_recall` 的
 *   `execute(args, exec)` 与工具自己声明的 `output.render`（宿主实际拿到的内容形态）；
 *   不 import `kernel/skills.js` 的任何内部函数，不读注册表/回执内部实现。
 * - 会话是手搓假会话（`seq` + `surface.nodes` + `eventAt`），真实宿主接受度属人工未验。
 * - 与 R8/R9 黑盒的去重：R8 用「description 字面相同」的同 intent 双技能、R9 用「只差
 *   一个差异词」的双技能；本轮 ① 换成「短描述专用技能 vs 120 字长描述合集技能」的
 *   具体性取舍分支。② R8/R9 只验 helped(+hurt) 对 uses 的推进；本轮补 neutral 不落账、
 *   hurt 把技能跌出高确定后 **intent 命中形态转为 skill-trial** 的侧门。③ R8/R9 只验
 *   静态关闭总开关；本轮验 true→false→true 热切换后注册表仍在、复用回合不重算。
 *   ④ R8/R9 验错误夹在首给前后；本轮验错误不消耗「给全文回合号」（第二个技能仍拿 turn=2）
 *   与 `SKILL:` 大写前缀。⑤ R8/R9 只验 engram_recall 行；本轮把 record/consolidate/feedback
 *   行一起逐行 parse + 类型/值域。⑥ R8/R9 的 info/block 回执都没超 400 字；本轮用
 *   3×150 字二级标题 + 超长 slug 路径把回执压到预算极限，验 `skillFile` 尾部截断与锚点
 *   降级后仍不丢 `reused`。
 * - 新增 ⑦：目录条目名（`engram:<slug>`）按 README「模型照清单里的名字重新 engram_recall」
 *   必须能作为 `skill` 入参重取正文——这是 P1 压缩恢复链路的入口契约。
 *
 * Run: node kernel/tests/iter-r10-blackbox.test.mjs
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
    if (process.env.R10_DEBUG === '1' && error && error.stack) console.log(error.stack)
  }
}

/* -------------------------------------------------------------------------- */
/* 公共搭建：临时库 + 假宿主会话 + 经工具沉淀技能                              */
/* -------------------------------------------------------------------------- */

const SPECIFIC_INTENT = '给 R10 研学课 PPT 插一页（深蓝色调）'
const GENERIC_INTENT = 'R10 研学课 PPT 全套制作：插页、封面、内容页、目录页、结束页，深蓝色调，兼顾学生手册与教师讲义，含导出与打印参数'
  + '通用说明'.repeat(80)
const TYPE_PPT = 'PPT / 课件'
const NAME_SPECIFIC = 'R10 PPT 插页专用'
const NAME_GENERIC = 'R10 PPT 全套'
const SPECIFIC_MARKER = `R10-specific 正文细节标记${'甲'.repeat(40)}`
const GENERIC_MARKER = `R10-generic 正文细节标记${'乙'.repeat(40)}`
const BODY_SPECIFIC = [
  '# 何时用',
  '给研学课 PPT 插页时。',
  '',
  '## 做法',
  '- 插页先排内容再定版式',
  SPECIFIC_MARKER,
  '',
  '## 避免',
  '- 插页堆表格',
  '',
  '## 常见例外',
  '- 无',
  '',
].join('\n')
const BODY_GENERIC = [
  '# 何时用',
  '做研学课 PPT 全套时。',
  '',
  '## 做法',
  '- 先定大纲再分页',
  GENERIC_MARKER,
  '',
  '## 避免',
  '- 一次把全套做完',
  '',
  '## 常见例外',
  '- 无',
  '',
].join('\n')
const SAMPLES_SPECIFIC = [
  { action: '插页按环节顺序排', outcome: 'success' },
  { action: '插页标题只占一行', outcome: 'success' },
  { action: '插页塞满表格', outcome: 'failed' },
]
const SAMPLES_GENERIC = [
  { action: '全套先定大纲再分页', outcome: 'success' },
  { action: '导出前统一字号', outcome: 'success' },
  { action: '一次把全套做到底', outcome: 'failed' },
]

const PS_INTENT = '写 PowerShell 脚本 ps1 编码，避免中文乱码（R10）'
const PS_TYPE = '环境 / 部署'
const PS_NAME = 'PowerShell 编码 R10'
const PS_MARKER = `R10-ps 正文细节标记${'丙'.repeat(40)}`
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

const TOGGLE_INTENT = '校验 R10 导出文件名不含空格（热切换）'
const TOGGLE_TYPE = '文件 / 命名'
const TOGGLE_NAME = 'R10 导出文件名'
const TOGGLE_BODY = '纯文本技能：文件名先 NFKC，再把空格换成下划线；含路径分隔符直接拒绝。\n'
const TOGGLE_SAMPLES = [
  { action: '导出前把文件名空格换成下划线', outcome: 'success' },
  { action: '文件名先 NFKC 再校验路径分隔符', outcome: 'success' },
  { action: '直接把带空格的文件名丢给导出器', outcome: 'failed' },
]

const ERROR_A_INTENT = 'R10 PPT 插页 A（错误不占回合）'
const ERROR_B_INTENT = 'R10 PPT 封面 B（错误不占回合）'
const ERROR_A_NAME = 'R10 A 技能'
const ERROR_B_NAME = 'R10 B 技能'
const ERROR_A_BODY = ['# 何时用', 'A。', '', '## 做法', '- a', ''].join('\n')
const ERROR_B_BODY = ['# 何时用', 'B。', '', '## 做法', '- b', ''].join('\n')
const ERROR_A_SAMPLES = [
  { action: 'A 做法一', outcome: 'success' },
  { action: 'A 做法二', outcome: 'success' },
  { action: 'A 反例', outcome: 'failed' },
]
const ERROR_B_SAMPLES = [
  { action: 'B 做法一', outcome: 'success' },
  { action: 'B 做法二', outcome: 'success' },
  { action: 'B 反例', outcome: 'failed' },
]

const U_INTENT = 'R10 使用记录技能（混合工具行）'
const U_TYPE = '测试 / 记账'
const U_NAME = 'R10 记账技能'
const U_MARKER = `R10-usage 正文细节标记${'丁'.repeat(40)}`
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
const U_NON_SKILL_INTENT = '整理花园土壤酸碱度并记录堆肥温度（R10 无关意图）'

const LONG_INTENT = 'R10 超长标题回执技能'
const LONG_TYPE = '测试 / 回执'
const LONG_NAME = `超长标题技能${'长'.repeat(60)}`
const LONG_HEADING = (prefix) => `## ${prefix.repeat(150)}`
const LONG_BODY = [
  '# 何时用',
  '压回执预算。',
  '',
  LONG_HEADING('一'),
  '- a',
  '',
  LONG_HEADING('二'),
  '- b',
  '',
  LONG_HEADING('三'),
  '- c',
  '',
].join('\n')
const LONG_SAMPLES = [
  { action: '长标题回执做法一', outcome: 'success' },
  { action: '长标题回执做法二', outcome: 'success' },
  { action: '长标题回执反例', outcome: 'failed' },
]

const RECOVERY_INTENT = 'R10 目录条目名恢复链路技能'
const RECOVERY_TYPE = '测试 / 恢复'
const RECOVERY_NAME = 'R10 恢复链路'
const RECOVERY_BODY = [
  '# 何时用',
  '压缩恢复。',
  '',
  '## 做法',
  '- 先重取正文再动手',
  '',
  '## 避免',
  '- 凭印象执行',
  '',
].join('\n')
const RECOVERY_SAMPLES = [
  { action: '恢复前先 load 正文', outcome: 'success' },
  { action: '恢复后按锚点核对', outcome: 'success' },
  { action: '凭印象执行旧版本', outcome: 'failed' },
]

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r10-bb-')), '.exp')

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

/** 逐 UTF-16 码元检查孤立代理（JSON 往返/截断把字符切坏时会命中）。 */
function hasLoneSurrogate(text) {
  const value = String(text)
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

/** 临时库 + 工具面；config 保留引用，供 ③ 热切换用（createTools 直接持有该对象）。 */
function newWorld(overrides = {}) {
  const dataDir = newDataDir()
  const config = { dataDir, autoBind: false, ...overrides }
  const tools = createTools(config)
  const host = newHost('r10-bb-main')
  return {
    dataDir,
    config,
    tools,
    recall: toolOf(tools, 'engram_recall'),
    feedback: toolOf(tools, 'engram_feedback'),
    host,
  }
}

/** 只造一个假宿主会话（同一 world 可多会话，用来验跨会话不串账）。 */
function newHost(prefix = 'r10-bb') {
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  const sessionId = `${prefix}-${randomUUID()}`
  return { session, sessionId, exec: { agent: { id: sessionId, session } } }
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
    tag = 'r10',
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

/**
 * 模拟宿主把上一条工具结果落进日志：结果占 `session.seq`，再前进一条助手消息，
 * 下一次调用时 `session.seq` 已 +2，旧结果 seq 仍在可见面（与 iter-blackbox 的约定一致）。
 */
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
/* 1. 短描述专用技能 vs 长描述合集技能：具体性取舍稳定 + usage 一致            */
/* -------------------------------------------------------------------------- */

await check('1 同主题短描述专用技能与长描述合集技能：同 intent 连命中专用技能不抖动，两技能各占槽后仍命中专用，usage 逐项一致', () => {
  const world = newWorld()
  const slugSpecific = seedSkill(world.tools, {
    intent: SPECIFIC_INTENT,
    typeName: TYPE_PPT,
    skillName: NAME_SPECIFIC,
    samples: SAMPLES_SPECIFIC,
    body: BODY_SPECIFIC,
    tag: 'r10-c1-specific',
  })
  const slugGeneric = seedSkill(world.tools, {
    intent: GENERIC_INTENT,
    typeName: TYPE_PPT,
    skillName: NAME_GENERIC,
    samples: SAMPLES_GENERIC,
    body: BODY_GENERIC,
    tag: 'r10-c1-generic',
  })
  assert.notEqual(slugSpecific, slugGeneric, '两个技能必须是不同 slug')

  const first = callAndRow(world, { intent: SPECIFIC_INTENT })
  assert.equal(first.out.mode, 'skill', '同主题双技能下 intent 必须命中技能，不能因描述相近而退回经验列表')
  assert.equal(first.out.skill.id, slugSpecific, '同主题时专用短描述技能必须赢过 120 字合集技能（具体性取舍）')
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' })
  assert.equal(first.out.skill.body.trim(), BODY_SPECIFIC.trim(), '首给正文必须完整')
  assert.equal(first.row.skill, slugSpecific)
  assert.equal(first.row.reused, 'first')
  assert.equal(first.row.catalogSize, 1, '只命中一个技能时目录只记 1 条')
  const bodyLength = first.out.skill.body.length

  appendResult(world.host)
  const second = callAndRow(world, { intent: SPECIFIC_INTENT })
  assert.equal(second.out.mode, 'skill-reuse', '第二次同 intent 必须复用')
  assert.equal(second.out.skill, slugSpecific, '合集技能不得把同 intent 抖动走')
  assert.equal(second.out.reused.turn, 1)
  assert.equal(second.out.reused.chars, bodyLength)
  assert.ok(jsonLength(second.out) <= 400)
  assert.equal(JSON.stringify(second.out).includes(SPECIFIC_MARKER), false, '复用回执不得含正文')

  appendResult(world.host)
  const third = callAndRow(world, { intent: SPECIFIC_INTENT })
  assert.equal(third.out.mode, 'skill-reuse', '第三次同 intent 仍复用')
  assert.equal(third.out.skill, slugSpecific)
  assert.equal(third.out.reused.turn, 1, '复用不得推进首给回合号')
  assert.equal(third.row.catalogSize, 1)

  // 显式取合集技能：首次给全文，目录槽位变 2；之后同 intent 仍只命中专用技能。
  const genericFirst = callAndRow(world, { skill: slugGeneric, load: true })
  assert.equal(genericFirst.out.mode, 'skill')
  assert.equal(genericFirst.out.skill.id, slugGeneric, '显式入口必须命中指定技能')
  assert.deepEqual(genericFirst.out.give, { state: 'first', reason: 'first' }, '合集技能本会话尚未给过 → first（load 也不改写首给语义）')
  assert.equal(genericFirst.out.skill.body.trim(), BODY_GENERIC.trim())
  assert.equal(genericFirst.row.skill, slugGeneric)
  assert.equal(genericFirst.row.reused, 'first')
  assert.equal(genericFirst.row.catalogSize, 2, '两个技能都首给过后目录是 2 条')

  appendResult(world.host)
  const afterGeneric = callAndRow(world, { intent: SPECIFIC_INTENT })
  assert.equal(afterGeneric.out.mode, 'skill-reuse', '目录里多了合集技能后同 intent 仍应命中专用技能的复用')
  assert.equal(afterGeneric.out.skill, slugSpecific, '目录槽位增加不得改变 intent 的具体性取舍')
  assert.equal(afterGeneric.out.reused.turn, 1)
  assert.equal(afterGeneric.row.catalogSize, 2)

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map((row) => row.skill), [slugSpecific, slugSpecific, slugSpecific, slugGeneric, slugSpecific], '五条命中行必须与每次返回的技能逐项一致')
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill-reuse', 'skill-reuse', 'skill', 'skill-reuse'])
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse', 'first', 'reuse'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 1, 2, 2])
})

/* -------------------------------------------------------------------------- */
/* 2. neutral 不落账 + hurt 把技能跌出高确定：intent 仍复用、load 变试用全文    */
/* -------------------------------------------------------------------------- */

await check('2 engram_feedback：neutral 不改账不写行；hurt 后 confidence 跌破阈值仍按复用回执，intent+load 变为 skill-trial 全文且 uses===helped+hurt', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, {
    intent: PS_INTENT,
    typeName: PS_TYPE,
    skillName: PS_NAME,
    samples: PS_SAMPLES,
    body: PS_BODY,
    tag: 'r10-c2',
  })

  const first = callAndRow(world, { intent: PS_INTENT })
  assert.equal(first.out.mode, 'skill', '种子 helped×3 后 intent 必须是高确定技能命中（不是试用）')
  assert.equal(first.out.give.state, 'first')
  const confFirst = first.out.skill.confidence
  assert.equal(confFirst.uses, 3)
  assert.equal(confFirst.uses, confFirst.helped + confFirst.hurt, '不变量：uses === helped + hurt')
  const bodyLength = first.out.skill.body.length

  appendResult(world.host)
  const reuse1 = callAndRow(world, { intent: PS_INTENT })
  assert.equal(reuse1.out.mode, 'skill-reuse')
  assert.equal(reuse1.out.reused.turn, 1)
  assert.equal(reuse1.out.reused.chars, bodyLength)
  assert.equal(Object.prototype.hasOwnProperty.call(reuse1.out, 'confidence'), false, '复用回执不暴露技能账本')

  // neutral：不改 confidence、不写 usage 行、不影响三态。
  const feedbackBefore = readUsageRows(world.dataDir, 'engram_feedback').length
  const neutral = world.feedback.execute({ id: `skill:${slug}`, result: 'neutral' })
  assert.equal(neutral.action, 'skill-neutral')
  assert.equal(neutral.result, 'neutral')
  assert.equal(readUsageRows(world.dataDir, 'engram_feedback').length, feedbackBefore, 'neutral 不写 usage 行（账本与计量都不动）')

  const hurt1 = world.feedback.execute({ id: `skill:${slug}`, result: 'hurt' })
  assert.equal(hurt1.action, 'skill-feedback')
  assert.equal(hurt1.confident, false, 'helped 3/4 比例 0.75 已跌破 0.8：反馈回执必须说跌出高确定')
  const hurt2 = world.feedback.execute({ id: `skill:${slug}`, result: 'hurt' })
  assert.equal(hurt2.confident, false)

  // 跌出高确定后：同一 intent 仍走复用（三态只看 bodyHash + 可见面，不看 confidence）。
  appendResult(world.host)
  const afterHurt = callAndRow(world, { intent: PS_INTENT })
  assert.equal(afterHurt.out.mode, 'skill-reuse', 'confidence 下降不得把已给过的技能打回首次全文')
  assert.equal(afterHurt.out.reused.turn, 1, 'feedback 不得推进首给回合号')
  assert.equal(afterHurt.out.reused.chars, bodyLength, 'feedback 不得改变已给正文长度')
  assert.equal(JSON.stringify(afterHurt.out).includes(PS_MARKER), false, '复用回执不得含正文')

  // 同一 intent 加 load:true：此时匹配已降为试用，全文形态的 mode 必须是 skill-trial。
  const trialFull = world.recall.execute({ intent: PS_INTENT, load: true }, world.host.exec)
  assert.equal(trialFull.mode, 'skill-trial', 'confidence 跌破阈值后 intent 命中的全文形态必须是试用技能')
  assert.deepEqual(trialFull.give, { state: 'regive', reason: 'load' })
  const conf = trialFull.skill.confidence
  assert.equal(conf.uses, 5, '2 次 hurt 后 uses=5')
  assert.equal(conf.helped, 3)
  assert.equal(conf.hurt, 2)
  assert.equal(conf.uses, conf.helped + conf.hurt, 'hurt 也推进 uses，不变量不得破')
  assert.equal(trialFull.skill.body.trim(), PS_BODY.trim(), 'load 全文必须完整')

  appendResult(world.host)
  const afterLoad = callAndRow(world, { intent: PS_INTENT })
  assert.equal(afterLoad.out.mode, 'skill-reuse')
  assert.equal(afterLoad.out.skill, slug)
  assert.equal(afterLoad.out.reused.turn, 2, 'load 重给全文后，新的首给回合号应为 2')
  assert.equal(afterLoad.out.reused.chars, bodyLength)

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse', 'regive', 'reuse'])
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill-reuse', 'skill-reuse', 'skill-trial', 'skill-reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'visible', 'load', 'visible'])
  const feedbackRows = readUsageRows(world.dataDir, 'engram_feedback')
  assert.equal(feedbackRows.length, 5, 'neutral 不写行；helped×3 + hurt×2 共 5 条')
  assert.deepEqual(feedbackRows.map((row) => row.result), ['helped', 'helped', 'helped', 'hurt', 'hurt'])
})

/* -------------------------------------------------------------------------- */
/* 3. skillCatalog true→false→true 热切换：注册表仍在，复用回合不重算           */
/* -------------------------------------------------------------------------- */

await check('3 skillCatalog 热切换 true→false→true：关闭期间每次全文且不写 0.21 键，重开立即按原回合复用、load 重给', () => {
  const world = newWorld({ skillCatalog: true })
  const slug = seedSkill(world.tools, {
    intent: TOGGLE_INTENT,
    typeName: TOGGLE_TYPE,
    skillName: TOGGLE_NAME,
    samples: TOGGLE_SAMPLES,
    body: TOGGLE_BODY,
    tag: 'r10-c3',
  })
  const explicitKeys = ['at', 'chars', 'hit', 'intent', 'mode', 'skill', 'tool']
  const retrievalKeys = ['at', 'candidates', 'chars', 'hit', 'intent', 'marked', 'mode', 'skill', 'tool']

  const firstOn = callAndRow(world, { intent: TOGGLE_INTENT })
  assert.equal(firstOn.out.mode, 'skill')
  assert.deepEqual(firstOn.out.give, { state: 'first', reason: 'first' })
  const bodyLength = firstOn.out.skill.body.length

  // 关闭总开关：注册表仍有该技能，但工具必须完全退回 0.20.9（每次全文、不写 0.21 键）。
  world.config.skillCatalog = false
  const offExplicit = callAndRow(world, { skill: slug, load: true })
  assert.equal(offExplicit.out.mode, 'skill', '关闭总开关后显式入口仍是 0.20.9 全文')
  assert.equal(Object.prototype.hasOwnProperty.call(offExplicit.out, 'give'), false, '关闭后不得出现三态 give')
  assert.equal(Object.prototype.hasOwnProperty.call(offExplicit.out, 'reused'), false, '关闭后不得出现复用回执')
  assert.equal(offExplicit.out.skill.body.trim(), TOGGLE_BODY.trim())
  assert.deepEqual(Object.keys(offExplicit.row).sort(), explicitKeys)
  for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
    assert.equal(Object.prototype.hasOwnProperty.call(offExplicit.row, key), false, `关闭后显式行不得出现 0.21 键 ${key}`)
  }

  const offIntent = callAndRow(world, { intent: TOGGLE_INTENT })
  assert.equal(offIntent.out.mode, 'skill', '关闭总开关后 intent 入口也只给全文')
  assert.equal(Object.prototype.hasOwnProperty.call(offIntent.out, 'give'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(offIntent.out, 'reused'), false)
  assert.equal(offIntent.out.skill.body.trim(), TOGGLE_BODY.trim())
  assert.deepEqual(Object.keys(offIntent.row).sort(), retrievalKeys)
  for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
    assert.equal(Object.prototype.hasOwnProperty.call(offIntent.row, key), false, `关闭后 intent 行不得出现 0.21 键 ${key}`)
  }

  // 重开：注册表是纯内存、关闭期间不动它，所以原首给仍在可见面 → 必须按 turn=1 复用，不能重新首给。
  world.config.skillCatalog = true
  const backOn = callAndRow(world, { intent: TOGGLE_INTENT })
  assert.equal(backOn.out.mode, 'skill-reuse', '重开总开关后注册表应仍在，直接进入复用')
  assert.equal(backOn.out.skill, slug)
  assert.equal(backOn.out.reused.turn, 1, '关闭期间的全文调用不得消耗新的「给全文回合」')
  assert.equal(backOn.out.reused.chars, bodyLength)
  assert.equal(backOn.row.catalog, true)
  assert.equal(backOn.row.catalogSize, 1)

  const backLoad = callAndRow(world, { skill: slug, load: true })
  assert.equal(backLoad.out.mode, 'skill')
  assert.deepEqual(backLoad.out.give, { state: 'regive', reason: 'load' }, '重开后 load:true 必须按重给全文')
  assert.equal(backLoad.out.skill.body.trim(), TOGGLE_BODY.trim())

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map((row) => row.reused === undefined ? '(none)' : row.reused), ['first', '(none)', '(none)', 'reuse', 'regive'])
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill', 'skill', 'skill-reuse', 'skill'])
  assert.deepEqual(rows.map((row) => row.catalog === undefined ? '(none)' : row.catalog), [true, '(none)', '(none)', true, true])
})

/* -------------------------------------------------------------------------- */
/* 4. 错误不消耗「给全文回合号」：两个技能仍按 1/2 回合复用                     */
/* -------------------------------------------------------------------------- */

await check('4 连续 no-such-skill 不写行、不占目录、不消耗给全文回合号：A/B 两个技能仍按 turn=1/2 复用，SKILL: 大写前缀可用', () => {
  const world = newWorld()
  const slugA = seedSkill(world.tools, {
    intent: ERROR_A_INTENT,
    typeName: TYPE_PPT,
    skillName: ERROR_A_NAME,
    samples: ERROR_A_SAMPLES,
    body: ERROR_A_BODY,
    tag: 'r10-c4a',
  })
  const slugB = seedSkill(world.tools, {
    intent: ERROR_B_INTENT,
    typeName: TYPE_PPT,
    skillName: ERROR_B_NAME,
    samples: ERROR_B_SAMPLES,
    body: ERROR_B_BODY,
    tag: 'r10-c4b',
  })

  const firstA = callAndRow(world, { intent: ERROR_A_INTENT })
  assert.equal(firstA.out.mode, 'skill')
  assert.deepEqual(firstA.out.give, { state: 'first', reason: 'first' })
  assert.equal(firstA.out.skill.id, slugA)
  const bodyALength = firstA.out.skill.body.length

  // 两次真错误：一次裸 slug、一次带 skill: 前缀 + load:true。都必须在查找阶段返回，不写 usage。
  const errors = [
    { args: { skill: 'ghost-r10-absolutely' }, tried: 'ghost-r10-absolutely' },
    { args: { skill: 'skill:ghost-r10-prefixed', load: true }, tried: 'skill:ghost-r10-prefixed' },
  ]
  for (const [index, item] of errors.entries()) {
    const out = world.recall.execute(item.args, world.host.exec)
    assert.deepEqual(out, { error: 'no-such-skill', tried: item.tried }, `第 ${index + 1} 次坏 slug 必须精确报 no-such-skill`)
    assert.equal(out.mode, undefined)
  }
  assert.equal(readUsageRows(world.dataDir).length, 1, '两次错误不得写 usage（只有 A 的首给 1 行）')

  // 错误之后第二个技能首给：回合号必须是 2，而不是被两次错误顶到 4。
  const firstB = callAndRow(world, { intent: ERROR_B_INTENT })
  assert.equal(firstB.out.mode, 'skill')
  assert.deepEqual(firstB.out.give, { state: 'first', reason: 'first' })
  assert.equal(firstB.out.skill.id, slugB)
  assert.equal(firstB.row.catalogSize, 2, '两个技能各占一槽')

  appendResult(world.host)
  const reuseB = callAndRow(world, { intent: ERROR_B_INTENT })
  assert.equal(reuseB.out.mode, 'skill-reuse')
  assert.equal(reuseB.out.skill, slugB)
  assert.equal(reuseB.out.reused.turn, 2, 'B 是第 2 次给全文，回合号必须是 2（两次错误不得消耗回合号）')

  const reuseA = callAndRow(world, { skill: slugA })
  assert.equal(reuseA.out.mode, 'skill-reuse')
  assert.equal(reuseA.out.skill, slugA)
  assert.equal(reuseA.out.reused.turn, 1, 'A 仍是第 1 次给全文')
  assert.equal(reuseA.out.reused.chars, bodyALength)

  // 输入容忍：`SKILL:` 前缀大小写不敏感，仍能命中同一个技能并复用。
  const upperPrefix = callAndRow(world, { skill: `SKILL:${slugA}` })
  assert.equal(upperPrefix.out.mode, 'skill-reuse')
  assert.equal(upperPrefix.out.skill, slugA)
  assert.equal(upperPrefix.out.reused.turn, 1)

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 5, '两次错误不写行：A 首给、B 首给、B 复用、A 复用、A 大写前缀复用共 5 行')
  assert.deepEqual(rows.map((row) => row.skill), [slugA, slugB, slugB, slugA, slugA])
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'reuse', 'reuse', 'reuse'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 2, 2, 2])
})

/* -------------------------------------------------------------------------- */
/* 5. usage.jsonl 混合工具：逐行 parse + 键集/类型/值域                        */
/* -------------------------------------------------------------------------- */

await check('5 usage.jsonl 混合四种工具：每行 JSON.parse、at 合法且非递减；record/consolidate/feedback/recall 各自字段类型与值域正确', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, {
    intent: U_INTENT,
    typeName: U_TYPE,
    skillName: U_NAME,
    samples: U_SAMPLES,
    body: U_BODY,
    tag: 'r10-c5',
  })

  const first = callAndRow(world, { intent: U_INTENT })
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' })
  appendResult(world.host)
  const reuse = callAndRow(world, { intent: U_INTENT })
  assert.equal(reuse.out.mode, 'skill-reuse')

  // 完全无关的 intent：走普通召回，必须写非技能行（hit=false），供类型检查。
  const nonSkill = world.recall.execute({ intent: U_NON_SKILL_INTENT }, world.host.exec)
  assert.ok(Array.isArray(nonSkill.candidates), '普通召回必须返回 candidates 数组')
  assert.equal(nonSkill.candidates.length, 0, '无关意图不得命中候选')
  const hurt = world.feedback.execute({ id: `skill:${slug}`, result: 'hurt' })
  assert.equal(hurt.action, 'skill-feedback')

  const raw = readUsageText(world.dataDir)
  assert.ok(!raw.includes(world.host.sessionId), 'usage.jsonl 不得落原始 sessionId')
  const lines = raw.split('\n').filter((line) => line.trim() !== '')
  assert.equal(lines.length, 11, '3 record + 1 consolidate + 4 feedback（helped×3+hurt）+ 3 recall（首给/复用/普通）')
  const rows = []
  for (const [index, line] of lines.entries()) {
    let row
    assert.doesNotThrow(() => { row = JSON.parse(line) }, `第 ${index + 1} 行必须是合法 JSON`)
    assert.equal(typeof row, 'object', `第 ${index + 1} 行必须是 JSON 对象`)
    assert.equal(Array.isArray(row), false)
    assert.equal(typeof row.at, 'string', `第 ${index + 1} 行必须有 at`)
    assert.equal(new Date(row.at).toISOString(), row.at, `第 ${index + 1} 行 at 必须是合法 ISO`)
    assert.equal(['engram_record', 'engram_consolidate', 'engram_feedback', 'engram_recall'].includes(row.tool), true, `第 ${index + 1} 行 tool 非法：${row.tool}`)
    rows.push(row)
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
  assert.deepEqual(feedbackRows.map((row) => row.confident), [false, false, true, false], 'helped×3 时第三次才到高确定；hurt 后回落')
  for (const row of feedbackRows) {
    assert.equal(row.skill, slug)
    assert.equal(row.id, `skill:${slug}`)
    assert.equal(typeof row.commit, 'boolean')
  }

  const recallRows = rows.filter((row) => row.tool === 'engram_recall')
  assert.equal(recallRows.length, 3)
  const skillRows = recallRows.filter((row) => row.mode === 'skill' || row.mode === 'skill-reuse')
  assert.equal(skillRows.length, 2)
  assert.deepEqual(skillRows.map((row) => row.reused), ['first', 'reuse'])
  assert.deepEqual(skillRows.map((row) => row.chars), [jsonLength(first.out), jsonLength(reuse.out)], 'chars 必须等于该次回执的序列化长度')
  for (const row of skillRows) {
    assert.equal(row.skill, slug)
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/, 'bodyHash 必须是 16 位十六进制')
    assert.match(row.session, /^[0-9a-f]{8}$/, 'session 必须是 8 位十六进制')
    assert.equal(row.catalog, true)
    assert.equal(row.catalogSize, 1)
    // 复用分支沿用 0.20.9 的字段集（不写 marked）；首给分支才写 marked:false。
    if (row.reused === 'first') assert.equal(row.marked, false)
    else assert.equal(Object.prototype.hasOwnProperty.call(row, 'marked'), false, '复用行沿用 0.20.9 键集（无 marked）')
  }

  const plainRows = recallRows.filter((row) => row.mode !== 'skill' && row.mode !== 'skill-reuse' && row.mode !== 'skill-trial')
  assert.equal(plainRows.length, 1, '无关意图必须写一条非技能召回行')
  const plain = plainRows[0]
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
  assert.equal(plain.chars, jsonLength(nonSkill), '普通召回行的 chars 也必须等于该次回执序列化长度')
  for (const key of ['reused', 'skill', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
    assert.equal(Object.prototype.hasOwnProperty.call(plain, key), false, `非技能召回行不得出现技能键 ${key}`)
  }
})

/* -------------------------------------------------------------------------- */
/* 6. 长锚点 + 超长 slug 路径：回执压到预算极限仍不丢 reused                    */
/* -------------------------------------------------------------------------- */

await check('6 3×150 字二级标题 + 超长 slug 路径：≤400 字回执压缩锚点并尾部截断 skillFile，reused 字段不丢、render 往返一致', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, {
    intent: LONG_INTENT,
    typeName: LONG_TYPE,
    skillName: LONG_NAME,
    samples: LONG_SAMPLES,
    body: LONG_BODY,
    tag: 'r10-c6',
  })
  const headingLines = LONG_BODY.split('\n').filter((line) => line.startsWith('## '))
  assert.equal(headingLines.length, 3, '正文必须真有 3 条二级标题')
  assert.equal(headingLines.every((line) => line.length === 153), true, '每条标题原文必须是 153 字（150 字标题 + “## ”）')

  const first = callAndRow(world, { intent: LONG_INTENT })
  assert.equal(first.out.mode, 'skill')
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' })
  assert.equal(first.out.skill.body.trim(), LONG_BODY.trim(), '首给正文必须完整')
  const bodyLength = first.out.skill.body.length
  const fullPath = first.out.skill.runtime && first.out.skill.runtime.skillFile
  assert.equal(typeof fullPath, 'string', '首给必须带 runtime.skillFile')
  assert.ok(fullPath.endsWith('SKILL.md'))

  appendResult(world.host)
  const reuse = callAndRow(world, { intent: LONG_INTENT })
  assert.equal(reuse.out.mode, 'skill-reuse')
  assert.ok(jsonLength(reuse.out) <= 400, `复用回执必须 ≤400 字，实测 ${jsonLength(reuse.out)}`)
  assert.deepEqual(reuse.out.reused !== null && typeof reuse.out.reused === 'object', true, '复用回执必须保留 reused 对象')
  assert.equal(reuse.out.reused.turn, 1)
  assert.equal(reuse.out.reused.chars, bodyLength, 'reused.chars 必须是已给正文长度')
  assert.equal(JSON.stringify(reuse.out).includes(LONG_HEADING('一')), false, '复用回执不得含正文')

  const skillFile = reuse.out.reused.skillFile
  assert.equal(typeof skillFile, 'string')
  assert.equal(skillFile.length, 80, '超长路径必须被压到 80 字尾部窗口')
  assert.equal(skillFile.startsWith('…'), true, '尾部窗口必须以省略号开头')
  assert.equal(skillFile.endsWith('SKILL.md'), true, '尾部窗口必须仍以 SKILL.md 收尾')
  assert.equal(fullPath.endsWith(skillFile.slice(1)), true, '尾部窗口必须是真实路径的后缀')

  assert.equal(Array.isArray(reuse.out.anchors), true)
  assert.equal(reuse.out.anchors.length, 3, '锚点条数优先保住 3 条')
  assert.equal(reuse.out.anchors.every((anchor) => anchor.startsWith('## ')), true)
  assert.equal(reuse.out.anchors.every((anchor) => anchor.length < 153), true, '锚点必须被截短才能进预算')
  assert.notDeepEqual(reuse.out.anchors, headingLines, '截短后的锚点不应再等于 150 字标题原文')
  assert.equal(typeof reuse.out.note, 'string')
  assert.ok(reuse.out.note.includes('load:true'), '回执必须保留 load:true 重取指引')
  assert.ok(reuse.out.note.includes(slug), '回执必须保留 slug')
  assert.equal(hasLoneSurrogate(JSON.stringify(reuse.out)), false, '回执不得含孤立代理码元')

  const text = JSON.stringify(reuse.out)
  const parsed = JSON.parse(text)
  assert.deepEqual(parsed, reuse.out, 'JSON 往返必须逐字段不变')
  const rendered = world.recall.output.render({ intent: LONG_INTENT }, reuse.out)
  assert.equal(Array.isArray(rendered), true)
  assert.equal(rendered[0].type, 'text')
  assert.deepEqual(JSON.parse(rendered[0].text), reuse.out, '宿主内容块必须与工具返回逐字段一致（reused 不丢）')
  assert.deepEqual(JSON.parse(rendered[0].text).reused, reuse.out.reused)

  const row = reuse.row
  assert.equal(row.skill, slug)
  assert.equal(row.mode, 'skill-reuse')
  assert.equal(row.reused, 'reuse')
  assert.equal(row.chars, jsonLength(reuse.out), 'usage.chars 必须等于压缩后回执的序列化长度')
  assert.equal(row.bodyHash, sha256Hex(first.out.skill.body).slice(0, 16), 'bodyHash 必须是正文 sha256 前 16 位')
})

/* -------------------------------------------------------------------------- */
/* 7. 目录条目名恢复链路：engram:<slug> 必须能作为 skill 入参                  */
/* -------------------------------------------------------------------------- */

await check('7 目录条目名（engram:<slug>）按 README 可直接作为 skill 入参重取全文：恢复调用给全文并记 regive 行', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, {
    intent: RECOVERY_INTENT,
    typeName: RECOVERY_TYPE,
    skillName: RECOVERY_NAME,
    samples: RECOVERY_SAMPLES,
    body: RECOVERY_BODY,
    tag: 'r10-c7',
  })

  const first = callAndRow(world, { intent: RECOVERY_INTENT })
  assert.equal(first.out.mode, 'skill')
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' })
  const bodyLength = first.out.skill.body.length

  // 会话技能目录里的条目名就是 `engram:<slug>`（计划书 §3.2/§3.7）；README 写明
  // 「模型照清单里的名字重新 engram_recall 即可」，压缩后恢复链路就是按这个入参重取。
  const catalogName = `engram:${slug}`
  appendResult(world.host)
  const before = readUsageRows(world.dataDir).length
  const recovered = world.recall.execute({ skill: catalogName, load: true }, world.host.exec)
  assert.equal(Object.prototype.hasOwnProperty.call(recovered, 'error'), false, `目录条目名 ${catalogName} 必须能作为 skill 入参；实测 ${JSON.stringify(recovered)}`)
  assert.equal(recovered.mode, 'skill')
  assert.deepEqual(recovered.give, { state: 'regive', reason: 'load' })
  assert.equal(recovered.skill.id, slug)
  assert.equal(recovered.skill.body.trim(), RECOVERY_BODY.trim(), '按目录条目名重取必须给完整正文')
  assert.equal(readUsageRows(world.dataDir).length, before + 1, '成功的恢复调用必须写 1 条 usage 行')
  const row = readUsageRows(world.dataDir).at(-1)
  assert.equal(row.reused, 'regive')
  assert.equal(row.reuseReason, 'load')
  assert.equal(row.skill, slug)

  // 与用例 1/2/3/4/5 同一约定：宿主把这次重给结果落进日志后，下一次调用才看得到它。
  // 少了这一步，假会话会停在「重给结果还没提交」的时序上，下一次调用必然判 shadowed。
  appendResult(world.host)
  const bare = world.recall.execute({ skill: slug }, world.host.exec)
  assert.equal(bare.mode, 'skill-reuse')
  assert.equal(bare.reused.turn, 2, '重取后下一次复用记新的首给回合号')
  assert.equal(bare.reused.chars, bodyLength)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
