/**
 * 迭代 R8 · 黑盒（只走工具入口）：单会话技能目录 V2 的 P0/P1 对外行为。
 *
 * 纪律：
 * - 行为断言只走 `engram_record` / `engram_consolidate` / `engram_feedback` / `engram_recall` 的
 *   `execute(args, exec)`（工具入口）与工具自己声明的 `output.render`（宿主实际拿到的内容形态），
 *   不 import `kernel/skills.js` 的任何内部函数，也不读注册表/回执的内部实现。
 * - 会话是手搓假会话（`seq` + `surface.nodes` + `eventAt`），模拟宿主可见面；真实宿主接受度属人工未验。
 * - 真实宿主接受手搓 `UserMessage`、真实压缩一轮后目录补发、模型是否按锚点重取，均不在黑盒范围。
 *
 * 本轮 7 条按任务单给的六个新角度（⑤拆成「格式/键集」与「语义独立重算」两条）；R2~R7 已写过的
 * 「入口矩阵基础形态 / intent 极端值 / 三连击预算 / 热切换 / 错误分支不占槽位」不再重复：
 * 1. 库里两个**描述相同**（同 intent 沉淀）的技能：同一 intent 反复命中必须稳定同一技能，
 *    且每次命中的 usage 行 `skill/mode/reused` 与回执逐项一致（三种入口互操作也一致）。
 * 2. `engram_feedback` 前/后再次 `engram_recall`：复用回执不暴露 uses 且 turn/chars 不漂移；
 *    只有 feedback 推进 uses，load 全文才看得到新账本。
 * 3. `{skill, load:true}` × `skillCatalog=false`：三入参组合全部退回 0.20.9 全文，不出现三态与 0.21 键。
 * 4. 连续两次 `no-such-skill` 后正常调用仍首给全文；错误不写 usage、不占目录槽位。
 * 5. `usage.jsonl` 逐行 `JSON.parse` 成功 + 命中行键集/字段类型/值域（session 8 位、bodyHash 16 位、
 *    reused 三值、catalog/catalogSize/chars）。
 * 6. 同一批 usage 的语义独立重算：session/bodyHash 与 sha256 独立结果一致、reused 三态全覆盖。
 * 7. `engram_recall` 返回在 **info（无小节标题的短平文本）与 block（Markdown 小节块）** 两种内容形态下
 *    都不丢 `reused` 字段：回执本体与 `output.render` 出来的宿主内容块都要有且逐字段一致。
 *
 * Run: node kernel/tests/iter-r8-blackbox.test.mjs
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
  }
}

/* -------------------------------------------------------------------------- */
/* 公共搭建：临时库 + 假宿主会话 + 经工具沉淀技能                              */
/* -------------------------------------------------------------------------- */

const INTENT_A = '写 PowerShell 脚本 ps1 编码，避免中文乱码'
const TYPE_A = '环境 / 部署'
const NAME_A = 'PowerShell 脚本编码'
const MARKER_A = `A 正文细节标记${'甲'.repeat(120)}`
const BODY_A = [
  '# 何时用',
  '写 ps1 时。',
  '',
  '## 做法',
  '- 用 UTF-8 BOM 保存',
  MARKER_A,
  '',
  '## 避免',
  '- 直接无 BOM',
  '',
  '## 常见例外',
  '- 无',
  '',
].join('\n')
const SAMPLES_A = [
  { action: '保存为 UTF-8 BOM 并用 CRLF 换行', outcome: 'success' },
  { action: '用 BOM 编码保存 ps1，换行统一 CRLF', outcome: 'success' },
  { action: '直接 UTF-8 无 BOM 保存脚本', outcome: 'failed' },
]

const INTENT_B = '做 PPT 课件封面与目录页'
const TYPE_B = 'PPT / 课件'
const NAME_B = 'PPT 封面页'
const MARKER_B = `B 正文细节标记${'乙'.repeat(120)}`
const BODY_B = [
  '# 何时用',
  '做课件时。',
  '',
  '## 做法',
  '- 封面两行标题',
  MARKER_B,
  '',
  '## 避免',
  '- 封面堆文字',
  '',
  '## 常见例外',
  '- 无',
  '',
].join('\n')
const SAMPLES_B = [
  { action: '封面用主标题 + 副标题两行', outcome: 'success' },
  { action: '目录页给 4 个环节', outcome: 'success' },
  { action: '封面堆满文字', outcome: 'failed' },
]

/** info 形态：纯文本，没有任何 `##` 小节，锚点必然为空。 */
const INFO_INTENT = '校验导出文件名不含空格（纯文本技能）'
const INFO_TYPE = '文件 / 命名'
const INFO_NAME = '导出文件名校验'
const INFO_BODY = '纯文本技能：导出文件名先做 NFKC，再把空格换成下划线；含路径分隔符直接拒绝。\n'
const INFO_SAMPLES = [
  { action: '导出前把文件名空格换成下划线', outcome: 'success' },
  { action: '文件名先 NFKC 再校验路径分隔符', outcome: 'success' },
  { action: '直接把带空格的文件名丢给导出器', outcome: 'failed' },
]

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r8-bb-')), '.exp')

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

/** 临时库 + 工具面（config 直接透给 createTools，形状与生产一致）。 */
function newWorld(config = {}) {
  const dataDir = newDataDir()
  const tools = createTools({ dataDir, autoBind: false, ...config })
  const host = newHost()
  return {
    dataDir,
    tools,
    recall: toolOf(tools, 'engram_recall'),
    feedback: toolOf(tools, 'engram_feedback'),
    host,
  }
}

/** 只造一个假宿主会话（同一 world 可多会话，用来验跨会话不串账）。 */
function newHost() {
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  const sessionId = `iter-r8-bb-${randomUUID()}`
  return { session, sessionId, exec: { agent: { id: sessionId, session } } }
}

/** 用工具入口沉淀一个技能：3 条同族样本 → engram_consolidate → helped × N。 */
function seedSkill(tools, options = {}) {
  const {
    intent = INTENT_A,
    typeName = TYPE_A,
    skillName = NAME_A,
    samples = SAMPLES_A,
    body = BODY_A,
    helped = 3,
    tag = 'r8',
  } = options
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
  const session = host.session !== undefined ? host.session : host
  const at = session.seq
  const nodes = new Set(session.surface.nodes)
  nodes.add(at)
  nodes.add(at + 1)
  session.surface.nodes = [...nodes]
  session.seq = at + 2
}

/** 一次调用后立刻取它写下的最后一条 usage 行（调用前后行数必须恰好 +1）。 */
function callAndRow(world, args) {
  const before = readUsageRows(world.dataDir).length
  const out = world.recall.execute(args, world.host.exec)
  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, before + 1, '每次 engram_recall 命中/失败都只应写 1 条 usage 行')
  return { out, row: rows[rows.length - 1] }
}

/* -------------------------------------------------------------------------- */
/* 1. 两个描述相同的技能：同一 intent 命中稳定 + 每次 usage 与回执一致          */
/* -------------------------------------------------------------------------- */

await check('1 描述相同的两个技能：同一 intent 反复命中稳定同一技能，usage 的 skill/mode/reused 与回执逐项一致', () => {
  const world = newWorld()
  // 同 intent、不同 typeName/技能名：两个技能的描述都由 intent 生成，字面完全相同。
  const slugA = seedSkill(world.tools, { tag: 'r8-c1a' })
  const slugB = seedSkill(world.tools, {
    typeName: TYPE_B,
    skillName: NAME_B,
    samples: SAMPLES_B,
    body: BODY_B,
    tag: 'r8-c1b',
  })
  assert.notEqual(slugA, slugB, '两个技能必须是不同 slug')

  const first = callAndRow(world, { intent: INTENT_A })
  assert.equal(first.out.mode, 'skill', '同 intent 必须命中技能（不能因两库相近而放弃）')
  const winner = first.out.skill.id
  assert.ok(winner === slugA || winner === slugB, '命中者必须是库里的两个技能之一')
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' })
  assert.equal(first.row.skill, winner, 'usage 的 skill 必须就是返回的技能')
  assert.equal(first.row.mode, first.out.mode)
  assert.equal(first.row.reused, 'first')
  assert.equal(first.row.catalogSize, 1, '本会话只命中了一个技能，目录只记 1 条')

  appendResult(world.host)
  const second = callAndRow(world, { intent: INTENT_A })
  assert.equal(second.out.mode, 'skill-reuse', '第二次同 intent 必须复用，不能换技能或重给全文')
  assert.equal(second.out.skill, winner, '同一 intent 反复调用必须稳定命中同一技能')
  assert.ok(JSON.stringify(second.out).length <= 400, '复用回执必须 ≤400 字')
  assert.equal(second.row.skill, winner)
  assert.equal(second.row.mode, 'skill-reuse')
  assert.equal(second.row.reused, 'reuse')

  appendResult(world.host)
  const third = callAndRow(world, { intent: INTENT_A })
  assert.equal(third.out.skill, winner, '第三次仍必须同一技能（不能抖动）')
  assert.equal(third.out.reused.turn, second.out.reused.turn, '连续复用不推进回合号')
  assert.equal(third.out.reused.chars, second.out.reused.chars)
  assert.equal(third.row.skill, winner)
  assert.equal(third.row.reused, 'reuse')

  // 显式入口与 intent 入口必须指向同一个注册表槽位：不重新给全文、turn/chars 不变。
  appendResult(world.host)
  const explicit = callAndRow(world, { skill: winner, intent: INTENT_A })
  assert.equal(explicit.out.mode, 'skill-reuse', '显式 {skill} 入口命中的同一技能也必须复用')
  assert.equal(explicit.out.skill, winner)
  assert.equal(explicit.out.reused.turn, second.out.reused.turn)
  assert.equal(explicit.out.reused.chars, second.out.reused.chars)
  assert.equal(explicit.row.skill, winner)
  assert.equal(explicit.row.reuseReason, 'visible')

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 4)
  assert.deepEqual(rows.map((row) => row.skill), [winner, winner, winner, winner], '四条命中行必须都记同一个被命中的技能')
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill-reuse', 'skill-reuse', 'skill-reuse'])
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse', 'reuse'])
  assert.equal(rows.every((row) => row.catalogSize === 1), true, '描述相近不改变本会话目录条数（仍只有被命中的那一个）')
})

/* -------------------------------------------------------------------------- */
/* 2. engram_feedback 前/后再次 engram_recall：uses 推进、复用回执不漂移              */
/* -------------------------------------------------------------------------- */

await check('2 engram_feedback 前后：复用回执不暴露 uses 且 turn/chars 不变，只有 feedback 推进 uses、load 全文才看得到', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, { tag: 'r8-c2' })

  const first = callAndRow(world, { intent: INTENT_A })
  assert.equal(first.out.give.state, 'first')
  const confFirst = first.out.skill.confidence
  assert.equal(confFirst.uses, 3, '种子已回填 3 次 helped')
  const bodyLength = first.out.skill.body.length

  appendResult(world.host)
  const reuse1 = callAndRow(world, { intent: INTENT_A })
  assert.equal(reuse1.out.mode, 'skill-reuse')
  assert.ok(JSON.stringify(reuse1.out).length <= 400)
  assert.equal(Object.prototype.hasOwnProperty.call(reuse1.out, 'confidence'), false, '复用回执不暴露技能账本（不给 uses）')
  assert.equal(reuse1.out.reused.turn, 1)
  assert.equal(reuse1.out.reused.chars, bodyLength, '复用记录的是首给正文的原始长度')

  // feedback 推进技能账本：uses/helped 各 +1。
  const feedback = world.feedback.execute({ id: `skill:${slug}`, result: 'helped' })
  assert.equal(feedback.action, 'skill-feedback')

  appendResult(world.host)
  const reuse2 = callAndRow(world, { intent: INTENT_A })
  assert.equal(reuse2.out.mode, 'skill-reuse', 'feedback 不得把已给过的技能打回首次')
  assert.equal(reuse2.out.reused.turn, reuse1.out.reused.turn, 'feedback 不得推进「给全文」回合号')
  assert.equal(reuse2.out.reused.chars, reuse1.out.reused.chars, 'feedback 不得改变已给正文长度')
  assert.equal(Object.prototype.hasOwnProperty.call(reuse2.out, 'confidence'), false, '复用回执仍不暴露 uses')
  assert.equal(reuse2.row.reused, 'reuse')

  appendResult(world.host)
  const regive = callAndRow(world, { skill: slug, load: true })
  assert.equal(regive.out.mode, 'skill', 'load:true 必须给全文')
  assert.deepEqual(regive.out.give, { state: 'regive', reason: 'load' })
  assert.equal(regive.out.skill.confidence.uses, confFirst.uses + 1, '只有 engram_feedback 能推进 uses')
  assert.equal(regive.out.skill.confidence.helped, confFirst.helped + 1)
  assert.equal(regive.out.skill.confidence.hurt, confFirst.hurt)
  assert.notEqual(regive.out.skill.confidence.lastUsedAt, confFirst.lastUsedAt, 'engram_feedback 才更新 lastUsedAt')
  assert.equal(regive.out.skill.body.trim(), BODY_A.trim(), 'load 全文必须完整')

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 4)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse', 'regive'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'visible', 'load'])
  assert.equal(rows.every((row) => row.skill === slug), true)
})

/* -------------------------------------------------------------------------- */
/* 3. {skill, load:true} × skillCatalog=false：完全退回 0.20.9 全文            */
/* -------------------------------------------------------------------------- */

await check('3 {skill,load:true} × skillCatalog=false：四种调用都只给全文，不出三态、不写 0.21 usage 键', () => {
  const world = newWorld({ skillCatalog: false })
  const slug = seedSkill(world.tools, { tag: 'r8-c3' })
  const calls = [
    {
      args: { skill: slug, load: true, intent: INTENT_A },
      keys: ['at', 'chars', 'hit', 'intent', 'mode', 'skill', 'tool'],
    },
    {
      args: { skill: slug, intent: INTENT_A },
      keys: ['at', 'chars', 'hit', 'intent', 'mode', 'skill', 'tool'],
    },
    {
      args: { intent: INTENT_A },
      // intent 检索路径在 0.20.9 就带 candidates/marked；关闭总开关只是不出 0.21 的三态/目录键。
      keys: ['at', 'candidates', 'chars', 'hit', 'intent', 'marked', 'mode', 'skill', 'tool'],
    },
    {
      args: { intent: INTENT_A, load: true },
      keys: ['at', 'candidates', 'chars', 'hit', 'intent', 'marked', 'mode', 'skill', 'tool'],
    },
  ]
  for (const [index, call] of calls.entries()) {
    const { out, row } = callAndRow(world, call.args)
    assert.equal(out.mode, 'skill', `第 ${index + 1} 次调用关闭总开关后必须走 0.20.9 的全文形态`)
    assert.equal(Object.prototype.hasOwnProperty.call(out, 'give'), false, `第 ${index + 1} 次不得出现三态判定`)
    assert.equal(out.skill.body.trim(), BODY_A.trim(), `第 ${index + 1} 次必须是完整正文`)
    assert.deepEqual(Object.keys(row).sort(), call.keys, `第 ${index + 1} 次命中行只应保留 0.20.9 的键`)
    assert.equal(row.hit, true)
    assert.equal(row.skill, slug)
  }
  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 4)
})

/* -------------------------------------------------------------------------- */
/* 4. 连续两次 no-such-skill 后正常调用仍首给全文                              */
/* -------------------------------------------------------------------------- */

await check('4 连续两次 no-such-skill 后正常调用仍首给全文：错误不写 usage、不占目录槽位', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, { tag: 'r8-c4' })
  const bad = 'ghost-skill-r8'

  for (let index = 0; index < 2; index += 1) {
    const out = world.recall.execute({ skill: bad }, world.host.exec)
    assert.deepEqual(out, { error: 'no-such-skill', tried: bad }, `第 ${index + 1} 次坏 slug 必须精确报 no-such-skill`)
    assert.equal(out.mode, undefined)
  }
  assert.equal(readUsageRows(world.dataDir).length, 0, '坏 slug 在查找阶段返回，不得写 usage')

  const first = callAndRow(world, { intent: INTENT_A })
  assert.equal(first.out.mode, 'skill', '两次错误后正常调用仍必须命中')
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' }, '两次错误不得把正常技能预标记为已给')
  assert.equal(first.out.skill.id, slug)
  assert.equal(first.out.skill.body.trim(), BODY_A.trim(), '错误后首次正常命中必须给完整正文')
  assert.equal(first.row.reused, 'first')
  assert.equal(first.row.catalogSize, 1, '错误调用不得占目录槽位')

  appendResult(world.host)
  const reuse = callAndRow(world, { skill: slug })
  assert.equal(reuse.out.mode, 'skill-reuse', '正常首给之后的下一次调用才进入复用')
  assert.ok(JSON.stringify(reuse.out).length <= 400)
  assert.equal(reuse.row.reused, 'reuse')
  assert.equal(reuse.row.catalogSize, 1)
})

/* -------------------------------------------------------------------------- */
/* 5. usage.jsonl 逐行 JSON.parse + 键集 / 类型 / 值域                         */
/* -------------------------------------------------------------------------- */

await check('5 usage.jsonl 逐行 JSON.parse 成功；命中行键集固定、session 8 位、bodyHash 16 位、reused 三值、catalog 布尔', () => {
  const world = newWorld()
  const slugA = seedSkill(world.tools, { tag: 'r8-c5a' })
  const slugB = seedSkill(world.tools, {
    intent: INTENT_B,
    typeName: TYPE_B,
    skillName: NAME_B,
    samples: SAMPLES_B,
    body: BODY_B,
    tag: 'r8-c5b',
  })

  const calls = [
    {
      args: { intent: INTENT_A },
      keys: ['at', 'bodyHash', 'candidates', 'catalog', 'catalogSize', 'chars', 'hit', 'intent', 'marked', 'mode', 'reuseReason', 'reused', 'session', 'skill', 'tool'],
    },
    {
      args: { intent: INTENT_A },
      // 复用分支在检索之前就返回，0.20.9 的 candidates/marked 不落进复用行。
      keys: ['at', 'bodyHash', 'catalog', 'catalogSize', 'chars', 'hit', 'intent', 'mode', 'reuseReason', 'reused', 'session', 'skill', 'tool'],
    },
    {
      args: { skill: slugA, load: true, intent: INTENT_A },
      // 显式入口不跑检索，0.20.9 就不带 candidates/marked。
      keys: ['at', 'bodyHash', 'catalog', 'catalogSize', 'chars', 'hit', 'intent', 'mode', 'reuseReason', 'reused', 'session', 'skill', 'tool'],
    },
    {
      args: { intent: INTENT_B },
      keys: ['at', 'bodyHash', 'candidates', 'catalog', 'catalogSize', 'chars', 'hit', 'intent', 'marked', 'mode', 'reuseReason', 'reused', 'session', 'skill', 'tool'],
    },
  ]
  for (const [index, call] of calls.entries()) {
    const { row } = callAndRow(world, call.args)
    assert.deepEqual(Object.keys(row).sort(), call.keys, `第 ${index + 1} 条命中行键集必须完整且无多余键`)
    if (index < calls.length - 1) appendResult(world.host)
  }

  const raw = readUsageText(world.dataDir)
  const lines = raw.split('\n').filter((line) => line.trim() !== '')
  assert.ok(lines.length >= 4, '本场景至少应有 4 条 usage 行')
  for (const [index, line] of lines.entries()) {
    const row = JSON.parse(line)
    assert.equal(typeof row, 'object', `第 ${index + 1} 行必须是 JSON 对象`)
    assert.equal(typeof row.at, 'string', `第 ${index + 1} 行必须有 ISO 时间戳`)
    assert.equal(new Date(row.at).toISOString(), row.at, `第 ${index + 1} 行的 at 必须是合法 ISO 时间`)
    assert.equal(typeof row.tool, 'string')
  }

  const hitRows = readUsageRows(world.dataDir)
  assert.equal(hitRows.length, 4)
  const allowedModes = new Set(['skill', 'skill-trial', 'skill-reuse'])
  const allowedReused = new Set(['first', 'reuse', 'regive'])
  for (const [index, row] of hitRows.entries()) {
    assert.equal(row.hit, true)
    assert.equal(allowedModes.has(row.mode), true, `mode 取值非法：${row.mode}`)
    assert.equal(typeof row.skill, 'string')
    assert.ok([slugA, slugB].includes(row.skill), `skill 必须是真实 slug：${row.skill}`)
    assert.match(row.session, /^[0-9a-f]{8}$/, `session 必须是 8 位小写十六进制：${row.session}`)
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/, `bodyHash 必须是 16 位小写十六进制：${row.bodyHash}`)
    assert.equal(allowedReused.has(row.reused), true, `reused 只能取三值之一：${row.reused}`)
    assert.equal(typeof row.reuseReason, 'string')
    assert.equal(typeof row.catalog, 'boolean', 'catalog 必须是布尔值')
    assert.equal(row.catalog, true)
    assert.ok(Number.isSafeInteger(row.catalogSize) && row.catalogSize >= 1, `catalogSize 必须是正整数：${row.catalogSize}`)
    assert.ok(Number.isSafeInteger(row.chars) && row.chars > 0, `chars 必须是正整数：${row.chars}`)
    assert.equal(typeof row.intent, 'string')
  }
  assert.deepEqual(hitRows.map((row) => row.reused), ['first', 'reuse', 'regive', 'first'])
  assert.ok(!raw.includes(world.host.sessionId), 'usage.jsonl 不得落原始 sessionId')
  assert.ok(!raw.includes('"sessionId"'), 'usage.jsonl 不得有 sessionId 字段')
  assert.ok(!raw.includes(MARKER_A) && !raw.includes(MARKER_B), 'usage.jsonl 不得落技能正文')
})

/* -------------------------------------------------------------------------- */
/* 6. usage 语义独立重算：sha256 对齐、reused 三态全覆盖                        */
/* -------------------------------------------------------------------------- */

await check('6 usage 语义独立重算：session=sha256(sessionId)前8、bodyHash=sha256(正文)前16，reused 三态全覆盖', () => {
  const world = newWorld()
  const slugA = seedSkill(world.tools, { tag: 'r8-c6a' })
  const slugB = seedSkill(world.tools, {
    intent: INTENT_B,
    typeName: TYPE_B,
    skillName: NAME_B,
    samples: SAMPLES_B,
    body: BODY_B,
    tag: 'r8-c6b',
  })
  const exec = world.host.exec

  const firstA = world.recall.execute({ intent: INTENT_A }, exec)
  assert.equal(firstA.give.state, 'first')
  const bodyA = firstA.skill.body
  appendResult(world.host)
  const reuseA = world.recall.execute({ intent: INTENT_A }, exec)
  assert.equal(reuseA.mode, 'skill-reuse')
  appendResult(world.host)
  const regiveA = world.recall.execute({ skill: slugA, load: true }, exec)
  assert.equal(regiveA.give.state, 'regive')
  appendResult(world.host)
  const firstB = world.recall.execute({ intent: INTENT_B }, exec)
  assert.equal(firstB.skill.id, slugB)
  const bodyB = firstB.skill.body

  const expectedSession = sha256Hex(world.host.sessionId).slice(0, 8)
  const expectedBodyA = sha256Hex(bodyA).slice(0, 16)
  const expectedBodyB = sha256Hex(bodyB).slice(0, 16)
  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 4)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'regive', 'first'], '三态必须全部出现且顺序正确')
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'load', 'first'])
  // chars = 该次回执的 JSON 序列化长度（measure 口径），四次调用各自对齐。
  const expectedChars = [firstA, reuseA, regiveA, firstB].map((out) => JSON.stringify(out).length)
  for (const [index, row] of rows.entries()) {
    assert.equal(row.session, expectedSession, `第 ${index + 1} 行 session 必须等于 sha256(sessionId) 前 8 位`)
    const expected = row.skill === slugA ? expectedBodyA : expectedBodyB
    assert.equal(row.bodyHash, expected, `第 ${index + 1} 行 bodyHash 必须等于该技能正文 sha256 前 16 位`)
    assert.equal(row.chars, expectedChars[index], `第 ${index + 1} 行 chars 必须等于该次回执的序列化长度`)
  }
})

/* -------------------------------------------------------------------------- */
/* 7. info / block 两种内容形态：回执与宿主内容块都不丢 reused                  */
/* -------------------------------------------------------------------------- */

await check('7 info（纯文本无小节）与 block（Markdown 小节）两种形态：回执本体与 output.render 内容块都不丢 reused', () => {
  const world = newWorld()
  const slugBlock = seedSkill(world.tools, { tag: 'r8-c7-block' })
  const slugInfo = seedSkill(world.tools, {
    intent: INFO_INTENT,
    typeName: INFO_TYPE,
    skillName: INFO_NAME,
    samples: INFO_SAMPLES,
    body: INFO_BODY,
    tag: 'r8-c7-info',
  })
  const cases = [
    // 同会话连续两次「给全文」，turnCounter 依次为 1、2；复用不推进回合号。
    { label: 'block', slug: slugBlock, intent: INTENT_A, body: BODY_A, marker: MARKER_A, anchorCount: 3, turn: 1 },
    { label: 'info', slug: slugInfo, intent: INFO_INTENT, body: INFO_BODY, marker: INFO_BODY, anchorCount: 0, turn: 2 },
  ]

  for (const item of cases) {
    const first = world.recall.execute({ intent: item.intent }, world.host.exec)
    assert.equal(first.mode, 'skill', `${item.label}: 首给必须是技能全文`)
    assert.deepEqual(first.give, { state: 'first', reason: 'first' })
    assert.equal(first.skill.body.trim(), item.body.trim(), `${item.label}: 首给正文必须完整`)
    const bodyLength = first.skill.body.length

    appendResult(world.host)
    const reuse = world.recall.execute({ intent: item.intent }, world.host.exec)
    assert.equal(reuse.mode, 'skill-reuse', `${item.label}: 第二次必须复用`)
    assert.ok(reuse.reused !== null && typeof reuse.reused === 'object', `${item.label}: 复用回执必须保留 reused 字段`)
    assert.equal(reuse.reused.turn, item.turn, `${item.label}: reused.turn 必须是首给回合`)
    assert.equal(reuse.reused.chars, bodyLength, `${item.label}: reused.chars 必须是已给正文长度`)
    assert.equal(typeof reuse.reused.skillFile, 'string', `${item.label}: reused.skillFile 必须是字符串`)
    assert.equal(Array.isArray(reuse.anchors), true, `${item.label}: anchors 必须是数组`)
    assert.equal(reuse.anchors.length, item.anchorCount, `${item.label}: 锚点数量必须与正文形态一致`)
    assert.ok(!JSON.stringify(reuse).includes(item.marker), `${item.label}: 复用回执不得含正文`)

    // 宿主拿到的内容块：output.render(args, value) 的返回必须仍带 reused，且逐字段一致。
    const rendered = world.recall.output.render({ intent: item.intent }, reuse)
    assert.equal(Array.isArray(rendered), true, `${item.label}: render 必须返回内容块数组`)
    assert.equal(rendered[0].type, 'text', `${item.label}: 当前内容形态是文本块`)
    const parsed = JSON.parse(rendered[0].text)
    assert.deepEqual(parsed, reuse, `${item.label}: render 内容必须与工具返回一致（不丢字段）`)
    assert.deepEqual(parsed.reused, reuse.reused, `${item.label}: 内容块里的 reused 必须逐字段保留`)

    const rows = readUsageRows(world.dataDir).filter((row) => row.skill === item.slug)
    assert.equal(rows.length, 2, `${item.label}: 应有首给 + 复用两条 usage`)
    assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse'])
    assert.match(rows[1].bodyHash, /^[0-9a-f]{16}$/)
  }
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
