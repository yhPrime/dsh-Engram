/**
 * 迭代 R9 · 黑盒（只走工具入口）：单会话技能目录 V2 的 P0/P1 对外行为。
 *
 * 纪律：
 * - 行为断言只走 `engram_record` / `engram_consolidate` / `engram_feedback` / `engram_recall` 的
 *   `execute(args, exec)`（工具入口）与工具自己声明的 `output.render`（宿主实际拿到的内容形态），
 *   不 import `kernel/skills.js` 的任何内部函数，也不读注册表/回执的内部实现。
 * - 会话是手搓假会话（`seq` + `surface.nodes` + `eventAt`），模拟宿主可见面；真实宿主接受度属人工未验。
 * - 真实宿主接受手搓 `UserMessage`、真实压缩一轮后目录补发、模型是否按锚点重取，均不在黑盒范围。
 *
 * 本轮 7 条按任务单给的 6 个新角度（⑤拆成「行级可解析/类型」与「语义独立重算」两条）。
 * R8 已用「同一 intent 沉淀的两个技能（description 字面相同）」打过 ①；本轮换成
 * **同一主题、只差一个差异词（插页/封面）**的一对技能（描述高度相近但可区分），并额外验证
 * 两技能各自占槽（catalogSize=2）；② 在 R8 的 helped 之外补 hurt（`uses === helped + hurt` 不变量），
 * 并验 load 后回合号推进；③ 在 R8 的四种组合之外补「无 intent 的显式 {skill}」与 `skill:` 前缀；
 * ④ 改为错误**夹在**成功首给之后，且显式入口复用后再开新会话；
 * ⑤/⑥ 换成 4 个二级标题（锚点截 3 条）、双会话短哈希独立复算、chars 逐次对齐序列化长度。
 *
 * Run: node kernel/tests/iter-r9-blackbox.test.mjs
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
const TYPE_AB = '环境 / 部署'
const NAME_A = 'PowerShell 脚本编码 R9'
const MARKER_A = `R9-A 正文细节标记${'甲'.repeat(40)}`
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

/**
 * ① 用的一对「描述相近」技能：同一主题（研学课 PPT、深蓝色调），只差一个差异词。
 * 不能拿「整句相同、只多一个后缀」的两条 intent 造例——`matchSkill` 对分数/长度都接近的
 * 两条技能会按设计返回 null（避免随机选一个），那属于产品既有取舍，不是三态黑盒要验的路径。
 */
const INTENT_PAGE = '给研学课 PPT 插一页（深蓝色调）'
const INTENT_COVER = '给研学课 PPT 做封面（深蓝色调）'
const TYPE_PPT = 'PPT / 课件'
const NAME_PAGE = 'PPT 插页 R9'
const NAME_COVER = 'PPT 封面 R9'
const MARKER_PAGE = `R9-page 正文细节标记${'戊'.repeat(40)}`
const MARKER_COVER = `R9-cover 正文细节标记${'己'.repeat(40)}`
const BODY_PAGE = [
  '# 何时用',
  '给研学课 PPT 插页时。',
  '',
  '## 做法',
  '- 插页先排内容再定版式',
  MARKER_PAGE,
  '',
  '## 避免',
  '- 插页堆表格',
  '',
  '## 常见例外',
  '- 无',
  '',
].join('\n')
const BODY_COVER = [
  '# 何时用',
  '给研学课 PPT 做封面时。',
  '',
  '## 做法',
  '- 封面两行标题',
  MARKER_COVER,
  '',
  '## 避免',
  '- 封面堆满文字',
  '',
  '## 常见例外',
  '- 无',
  '',
].join('\n')
const SAMPLES_PAGE = [
  { action: '插页按环节顺序排', outcome: 'success' },
  { action: '插页标题只占一行', outcome: 'success' },
  { action: '插页塞满表格', outcome: 'failed' },
]
const SAMPLES_COVER = [
  { action: '封面用主标题 + 副标题两行', outcome: 'success' },
  { action: '封面左侧留白', outcome: 'success' },
  { action: '封面堆满文字', outcome: 'failed' },
]

/** block 形态：4 个二级标题，锚点按 §3.4 只取前 3 条。 */
const BLOCK_MARKER = `R9-block 正文细节${'丙'.repeat(40)}`
const BLOCK_BODY = [
  '# 何时用',
  '写 ps1 时。',
  '',
  '## 做法',
  '- 用 UTF-8 BOM 保存',
  BLOCK_MARKER,
  '',
  '## 避免',
  '- 直接无 BOM',
  '',
  '## 常见例外',
  '- 无',
  '',
  '## 验证',
  '- 重新打开文件确认首行 BOM',
  '',
].join('\n')
const BLOCK_ANCHORS = ['## 做法', '## 避免', '## 常见例外']

/** info 形态：纯文本、没有任何小节标题，锚点必然为空。 */
const INFO_INTENT = '校验导出文件名不含空格（纯文本技能）'
const INFO_TYPE = '文件 / 命名'
const INFO_NAME = '导出文件名校验 R9'
const INFO_BODY = '纯文本技能：导出文件名先做 NFKC，再把空格换成下划线；含路径分隔符直接拒绝。\n'
const INFO_SAMPLES = [
  { action: '导出前把文件名空格换成下划线', outcome: 'success' },
  { action: '文件名先 NFKC 再校验路径分隔符', outcome: 'success' },
  { action: '直接把带空格的文件名丢给导出器', outcome: 'failed' },
]

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r9-bb-')), '.exp')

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

/** 临时库 + 工具面（config 直接透给 createTools，形状与生产一致）。 */
function newWorld(config = {}) {
  const dataDir = newDataDir()
  const tools = createTools({ dataDir, autoBind: false, ...config })
  const host = newHost('r9-bb-main')
  return {
    dataDir,
    tools,
    recall: toolOf(tools, 'engram_recall'),
    feedback: toolOf(tools, 'engram_feedback'),
    host,
  }
}

/** 只造一个假宿主会话（同一 world 可多会话，用来验跨会话不串账）。 */
function newHost(prefix = 'r9-bb') {
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  const sessionId = `${prefix}-${randomUUID()}`
  return { session, sessionId, exec: { agent: { id: sessionId, session } } }
}

/** 用工具入口沉淀一个技能：3 条同族样本 → engram_consolidate → helped × N。 */
function seedSkill(tools, options = {}) {
  const {
    intent = INTENT_A,
    typeName = TYPE_AB,
    skillName = NAME_A,
    samples = SAMPLES_A,
    body = BODY_A,
    helped = 3,
    tag = 'r9',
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
  assert.equal(rows.length, before + 1, '每次 engram_recall 命中/失败都只应写 1 条 usage 行')
  return { out, row: rows[rows.length - 1] }
}

/* -------------------------------------------------------------------------- */
/* 1. 描述相近的两个技能：同 intent 命中稳定 + 两技能各自占槽 + usage 一致      */
/* -------------------------------------------------------------------------- */

await check('1 描述相近的两个技能：同一 intent 反复命中稳定同一技能；显式入口取另一技能后两槽并存、usage 逐项一致', () => {
  const world = newWorld()
  // 同一主题、同一类型，只有「插页 / 封面」一个差异词 → 描述高度相近但可区分。
  const slugA = seedSkill(world.tools, { intent: INTENT_PAGE, typeName: TYPE_PPT, skillName: NAME_PAGE, samples: SAMPLES_PAGE, body: BODY_PAGE, tag: 'r9-c1a' })
  const slugB = seedSkill(world.tools, { intent: INTENT_COVER, typeName: TYPE_PPT, skillName: NAME_COVER, samples: SAMPLES_COVER, body: BODY_COVER, tag: 'r9-c1b' })
  assert.notEqual(slugA, slugB, '两个技能必须是不同 slug')

  const bodyOf = new Map([[slugA, BODY_PAGE], [slugB, BODY_COVER]])
  const markerOf = new Map([[slugA, MARKER_PAGE], [slugB, MARKER_COVER]])

  const first = callAndRow(world, { intent: INTENT_PAGE })
  assert.equal(first.out.mode, 'skill', '同 intent 必须命中技能（不能因两库描述相近而放弃）')
  assert.deepEqual(first.out.give, { state: 'first', reason: 'first' })
  const winner = first.out.skill.id
  assert.ok(winner === slugA || winner === slugB, '命中者必须是库里的两个技能之一')
  const loser = winner === slugA ? slugB : slugA
  const winnerBody = first.out.skill.body
  assert.equal(winnerBody.trim(), bodyOf.get(winner).trim(), '首给正文必须完整')
  assert.equal(first.row.skill, winner, 'usage 的 skill 必须就是返回的技能')
  assert.equal(first.row.mode, first.out.mode)
  assert.equal(first.row.reused, 'first')
  assert.equal(first.row.catalogSize, 1, '本会话只命中了一个技能，目录只记 1 条')

  appendResult(world.host)
  const second = callAndRow(world, { intent: INTENT_PAGE })
  assert.equal(second.out.mode, 'skill-reuse', '第二次同 intent 必须复用，不能换技能或重给全文')
  assert.equal(second.out.skill, winner, '描述相近不得使同一 intent 抖动到另一技能')
  assert.equal(second.out.reused.turn, 1, '复用回执记首给回合')
  assert.equal(second.out.reused.chars, winnerBody.length, '复用记录首给正文的原始长度')
  assert.ok(jsonLength(second.out) <= 400, '复用回执必须 ≤400 字')
  assert.equal(JSON.stringify(second.out).includes(markerOf.get(winner)), false, '复用回执不得含正文')
  assert.equal(second.row.skill, winner)
  assert.equal(second.row.mode, 'skill-reuse')
  assert.equal(second.row.reused, 'reuse')

  appendResult(world.host)
  const otherFirst = callAndRow(world, { skill: loser })
  assert.equal(otherFirst.out.mode, 'skill', '显式取另一技能应给全文')
  assert.deepEqual(otherFirst.out.give, { state: 'first', reason: 'first' }, '另一技能在本会话尚未给过 → first')
  assert.equal(otherFirst.out.skill.id, loser, '显式入口必须命中指定技能')
  assert.equal(otherFirst.out.skill.body.trim(), bodyOf.get(loser).trim())
  const loserBodyLength = otherFirst.out.skill.body.length
  assert.equal(otherFirst.row.skill, loser)
  assert.equal(otherFirst.row.reused, 'first')
  assert.equal(otherFirst.row.catalogSize, 2, '两个技能都首给过后，本会话目录应是 2 条')

  appendResult(world.host)
  const otherReuse = callAndRow(world, { skill: loser })
  assert.equal(otherReuse.out.mode, 'skill-reuse')
  assert.equal(otherReuse.out.skill, loser, '显式入口的复用槽位必须仍是 loser')
  assert.equal(otherReuse.out.reused.turn, 2, '第二个首给全文的回合号应为 2')
  assert.equal(otherReuse.out.reused.chars, loserBodyLength)
  assert.equal(otherReuse.row.reused, 'reuse')
  assert.equal(otherReuse.row.catalogSize, 2)

  appendResult(world.host)
  const intentOther = callAndRow(world, { intent: INTENT_COVER })
  assert.equal(intentOther.out.mode, 'skill-reuse', '另一技能自己的 intent 也必须命中它并复用')
  assert.equal(intentOther.out.skill, loser, '相近描述下 intent 必须按差异词区分到对应技能')
  assert.equal(intentOther.out.reused.turn, 2)
  assert.equal(intentOther.row.skill, loser)
  assert.equal(intentOther.row.catalogSize, 2)

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map((row) => row.skill), [winner, winner, loser, loser, loser], '五条命中行必须与每次返回的技能逐项一致')
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill-reuse', 'skill', 'skill-reuse', 'skill-reuse'])
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'first', 'reuse', 'reuse'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 2, 2, 2], '目录条数只随真实命中技能数增长')
})

/* -------------------------------------------------------------------------- */
/* 2. engram_feedback 前后：helped + hurt 推进 uses，回执不漂移；load 后回合推进   */
/* -------------------------------------------------------------------------- */

await check('2 engram_feedback（helped + hurt）前后：uses===helped+hurt 只在 load 全文可见，复用回执 turn/chars 不变；load 后回合号推进', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, { tag: 'r9-c2' })

  const first = callAndRow(world, { intent: INTENT_A })
  assert.equal(first.out.give.state, 'first')
  const confFirst = first.out.skill.confidence
  assert.equal(confFirst.uses, 3, '种子已回填 3 次 helped')
  assert.equal(confFirst.helped, 3)
  assert.equal(confFirst.hurt, 0)
  assert.equal(confFirst.uses, confFirst.helped + confFirst.hurt, '不变量：uses === helped + hurt')
  const bodyLength = first.out.skill.body.length

  appendResult(world.host)
  const reuse1 = callAndRow(world, { intent: INTENT_A })
  assert.equal(reuse1.out.mode, 'skill-reuse')
  assert.ok(jsonLength(reuse1.out) <= 400)
  assert.equal(Object.prototype.hasOwnProperty.call(reuse1.out, 'confidence'), false, '复用回执不暴露技能账本（不给 uses）')
  assert.equal(reuse1.out.reused.turn, 1)
  assert.equal(reuse1.out.reused.chars, bodyLength)
  assert.deepEqual(reuse1.out.anchors, ['## 做法', '## 避免', '## 常见例外'], '复用回执必须带 3 条二级标题锚点')

  // feedback 推进技能账本：helped +1、hurt +1 → uses 必须等于两者之和。
  assert.equal(world.feedback.execute({ id: `skill:${slug}`, result: 'helped' }).action, 'skill-feedback')
  assert.equal(world.feedback.execute({ id: `skill:${slug}`, result: 'hurt' }).action, 'skill-feedback')

  appendResult(world.host)
  const reuse2 = callAndRow(world, { intent: INTENT_A })
  assert.equal(reuse2.out.mode, 'skill-reuse', 'feedback 不得把已给过的技能打回首次')
  assert.equal(reuse2.out.reused.turn, reuse1.out.reused.turn, 'feedback 不得推进「给全文」回合号')
  assert.equal(reuse2.out.reused.chars, reuse1.out.reused.chars, 'feedback 不得改变已给正文长度')
  assert.deepEqual(reuse2.out.anchors, reuse1.out.anchors)
  assert.equal(Object.prototype.hasOwnProperty.call(reuse2.out, 'confidence'), false, '复用回执仍不暴露 uses')
  assert.equal(reuse2.row.reused, 'reuse')

  const regive = world.recall.execute({ skill: slug, load: true }, world.host.exec)
  assert.equal(regive.mode, 'skill', 'load:true 必须给全文')
  assert.deepEqual(regive.give, { state: 'regive', reason: 'load' })
  const conf = regive.skill.confidence
  assert.equal(conf.uses, 5, '1 次 helped + 1 次 hurt 后 uses=5')
  assert.equal(conf.helped, 4)
  assert.equal(conf.hurt, 1)
  assert.equal(conf.uses, conf.helped + conf.hurt, 'hurt 也推进 uses，不变量不得破')
  assert.notEqual(conf.lastUsedAt, confFirst.lastUsedAt, 'engram_feedback 才更新 lastUsedAt')
  assert.equal(regive.skill.body.trim(), BODY_A.trim(), 'load 全文必须完整')

  appendResult(world.host)
  const reuse3 = callAndRow(world, { intent: INTENT_A })
  assert.equal(reuse3.out.mode, 'skill-reuse')
  assert.equal(reuse3.out.reused.turn, 2, 'load 重给全文后，新的首给回合号应为 2')
  assert.equal(reuse3.out.reused.chars, bodyLength, '重给后正文长度不变')
  assert.equal(reuse3.row.reused, 'reuse')

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse', 'regive', 'reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'visible', 'load', 'visible'])
  assert.equal(rows.every((row) => row.skill === slug), true)
})

/* -------------------------------------------------------------------------- */
/* 3. {skill, load:true} × skillCatalog=false：完全退回 0.20.9 全文            */
/* -------------------------------------------------------------------------- */

await check('3 {skill,load:true} × skillCatalog=false：六种入口都只给全文，不出三态、不写 0.21 usage 键', () => {
  const world = newWorld({ skillCatalog: false })
  const slug = seedSkill(world.tools, { tag: 'r9-c3' })
  const explicitKeys = ['at', 'chars', 'hit', 'intent', 'mode', 'skill', 'tool']
  const retrievalKeys = ['at', 'candidates', 'chars', 'hit', 'intent', 'marked', 'mode', 'skill', 'tool']
  const calls = [
    { args: { skill: slug, load: true, intent: INTENT_A }, keys: explicitKeys },
    { args: { skill: slug }, keys: explicitKeys },
    { args: { intent: INTENT_A }, keys: retrievalKeys },
    { args: { intent: INTENT_A, load: true }, keys: retrievalKeys },
    { args: { skill: slug, load: false, intent: '后续步骤' }, keys: explicitKeys },
    { args: { skill: `skill:${slug}` }, keys: explicitKeys },
  ]
  for (const [index, call] of calls.entries()) {
    const { out, row } = callAndRow(world, call.args)
    assert.equal(out.mode, 'skill', `第 ${index + 1} 次调用关闭总开关后必须走 0.20.9 的全文形态`)
    assert.equal(Object.prototype.hasOwnProperty.call(out, 'give'), false, `第 ${index + 1} 次不得出现三态判定`)
    assert.equal(Object.prototype.hasOwnProperty.call(out, 'reused'), false)
    assert.equal(out.skill.body.trim(), BODY_A.trim(), `第 ${index + 1} 次必须是完整正文`)
    assert.deepEqual(Object.keys(row).sort(), call.keys, `第 ${index + 1} 次命中行只应保留 0.20.9 的键`)
    for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
      assert.equal(Object.prototype.hasOwnProperty.call(row, key), false, `第 ${index + 1} 行不得出现 0.21 键 ${key}`)
    }
    assert.equal(row.hit, true)
    assert.equal(row.skill, slug)
    assert.ok(Number.isSafeInteger(row.chars) && row.chars > 0)
  }
  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 6, '六次调用各写一行')
  assert.equal(rows.every((row) => row.mode === 'skill'), true, '关闭总开关后每次都是全文（不复用）')
})

/* -------------------------------------------------------------------------- */
/* 4. 两次 no-such-skill 夹在成功首给前后：错误不写行、不占槽，正常调用仍首给   */
/* -------------------------------------------------------------------------- */

await check('4 no-such-skill 夹在首给前后：错误精确返回且不写 usage、不占槽；首给仍全文、显式入口复用、新会话仍 first', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, { tag: 'r9-c4' })
  const badBare = 'ghost-r9-absolutely'
  const badPrefixed = 'skill:ghost-r9-prefixed'

  // 首给之前的两次错误：一次带 load:true，一次带 skill: 前缀。
  const errors = [
    { args: { skill: badBare, load: true }, tried: badBare },
    { args: { skill: badPrefixed }, tried: badPrefixed },
  ]
  for (const [index, item] of errors.entries()) {
    const out = world.recall.execute(item.args, world.host.exec)
    assert.deepEqual(out, { error: 'no-such-skill', tried: item.tried }, `第 ${index + 1} 次坏 slug 必须精确报 no-such-skill`)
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
  const bodyLength = first.out.skill.body.length

  // 首给之后的两次错误：不得刷新 givenAt，也不得把复用打回首次。
  for (const item of errors) {
    const out = world.recall.execute(item.args, world.host.exec)
    assert.deepEqual(out, { error: 'no-such-skill', tried: item.tried })
  }
  assert.equal(readUsageRows(world.dataDir).length, 1, '首给后的两次错误同样不得写 usage')

  appendResult(world.host)
  const reuse = callAndRow(world, { skill: slug })
  assert.equal(reuse.out.mode, 'skill-reuse', '正常首给之后的下一次调用才进入复用')
  assert.equal(reuse.out.reused.turn, 1)
  assert.equal(reuse.out.reused.chars, bodyLength)
  assert.ok(jsonLength(reuse.out) <= 400)
  assert.equal(reuse.row.reused, 'reuse')
  assert.equal(reuse.row.catalogSize, 1, '错误调用不得占目录槽位')

  const other = newHost('r9-c4-other')
  const otherFirst = callAndRow(world, { intent: INTENT_A }, other.exec)
  assert.equal(otherFirst.out.mode, 'skill', '新会话没有本会话注册表，必须重新给全文')
  assert.deepEqual(otherFirst.out.give, { state: 'first', reason: 'first' })
  assert.equal(otherFirst.out.skill.id, slug)
  assert.equal(otherFirst.row.session === first.row.session, false, '两个会话的 usage 短哈希必须不同')

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 3, '两次错误不写行：首给 + 复用 + 新会话首给共 3 行')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'first'])
})

/* -------------------------------------------------------------------------- */
/* 5. usage.jsonl 逐行 JSON.parse + 键集 / 类型 / 值域                         */
/* -------------------------------------------------------------------------- */

await check('5 usage.jsonl 逐行 JSON.parse 成功；命中行键集按入口固定、session 8 位、bodyHash 16 位、reused 三值、catalogSize 随槽位', () => {
  const world = newWorld()
  const slugA = seedSkill(world.tools, { intent: INTENT_A, typeName: TYPE_AB, skillName: NAME_A, samples: SAMPLES_A, body: BODY_A, tag: 'r9-c5a' })
  const slugB = seedSkill(world.tools, { intent: INTENT_COVER, typeName: TYPE_PPT, skillName: NAME_COVER, samples: SAMPLES_COVER, body: BODY_COVER, tag: 'r9-c5b' })
  const firstKeys = ['at', 'bodyHash', 'candidates', 'catalog', 'catalogSize', 'chars', 'hit', 'intent', 'marked', 'mode', 'reuseReason', 'reused', 'session', 'skill', 'tool']
  const receiptKeys = ['at', 'bodyHash', 'catalog', 'catalogSize', 'chars', 'hit', 'intent', 'mode', 'reuseReason', 'reused', 'session', 'skill', 'tool']
  const calls = [
    { args: { intent: INTENT_A }, keys: firstKeys },
    { args: { intent: INTENT_A }, keys: receiptKeys },
    { args: { skill: slugA, load: true }, keys: receiptKeys },
    { args: { intent: INTENT_COVER }, keys: firstKeys },
  ]
  const outputs = []
  for (const [index, call] of calls.entries()) {
    const { out, row } = callAndRow(world, call.args)
    outputs.push(out)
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
    assert.equal(row.chars, jsonLength(outputs[index]), `第 ${index + 1} 行 chars 必须等于该次回执的序列化长度`)
  }
  assert.deepEqual(hitRows.map((row) => row.reused), ['first', 'reuse', 'regive', 'first'])
  assert.deepEqual(hitRows.map((row) => row.catalogSize), [1, 1, 1, 2], '第二技能首给后目录槽位才变成 2')
  assert.ok(!raw.includes(world.host.sessionId), 'usage.jsonl 不得落原始 sessionId')
  assert.ok(!raw.includes('"sessionId"'), 'usage.jsonl 不得有 sessionId 字段')
  assert.ok(!raw.includes(MARKER_A) && !raw.includes(MARKER_COVER), 'usage.jsonl 不得落技能正文')
})

/* -------------------------------------------------------------------------- */
/* 6. usage 语义独立重算：双会话短哈希独立、sha256 对齐、chars/三态全覆盖       */
/* -------------------------------------------------------------------------- */

await check('6 usage 语义独立重算：两个会话的 session 短哈希各自独立且稳定，bodyHash/chars 逐行与 sha256/序列化长度对齐、reused 三态全覆盖', () => {
  const world = newWorld()
  const slugA = seedSkill(world.tools, { intent: INTENT_A, typeName: TYPE_AB, skillName: NAME_A, samples: SAMPLES_A, body: BODY_A, tag: 'r9-c6a' })
  const slugB = seedSkill(world.tools, { intent: INTENT_COVER, typeName: TYPE_PPT, skillName: NAME_COVER, samples: SAMPLES_COVER, body: BODY_COVER, tag: 'r9-c6b' })
  const hostB = newHost('r9-c6-b')

  const firstA = world.recall.execute({ intent: INTENT_A }, world.host.exec)
  assert.deepEqual(firstA.give, { state: 'first', reason: 'first' })
  const bodyA = firstA.skill.body
  assert.equal(firstA.skill.id, slugA)
  appendResult(world.host)
  const reuseA = world.recall.execute({ intent: INTENT_A }, world.host.exec)
  assert.equal(reuseA.mode, 'skill-reuse')
  appendResult(world.host)
  const regiveA = world.recall.execute({ skill: slugA, load: true }, world.host.exec)
  assert.deepEqual(regiveA.give, { state: 'regive', reason: 'load' })
  assert.equal(regiveA.skill.body.trim(), bodyA.trim(), 'load 重给的正文必须与首给一致')
  const firstB = world.recall.execute({ intent: INTENT_COVER }, hostB.exec)
  assert.deepEqual(firstB.give, { state: 'first', reason: 'first' })
  assert.equal(firstB.skill.id, slugB)
  const bodyB = firstB.skill.body

  const expectedSessionA = sha256Hex(world.host.sessionId).slice(0, 8)
  const expectedSessionB = sha256Hex(hostB.sessionId).slice(0, 8)
  assert.notEqual(expectedSessionA, expectedSessionB, '两个会话的短哈希必须不同')
  const expectedBodyA = sha256Hex(bodyA).slice(0, 16)
  const expectedBodyB = sha256Hex(bodyB).slice(0, 16)
  assert.notEqual(expectedBodyA, expectedBodyB, '两个技能的正文哈希必须不同（正文不同）')

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 4)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'regive', 'first'], '三态必须全部出现')
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'load', 'first'])
  assert.deepEqual(rows.map((row) => row.session), [expectedSessionA, expectedSessionA, expectedSessionA, expectedSessionB], 'session 短哈希按会话独立且会话内稳定')
  assert.deepEqual(rows.map((row) => row.bodyHash), [expectedBodyA, expectedBodyA, expectedBodyA, expectedBodyB])
  const expectedChars = [firstA, reuseA, regiveA, firstB].map((out) => jsonLength(out))
  assert.deepEqual(rows.map((row) => row.chars), expectedChars, 'chars 逐行等于该次回执序列化长度')
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 1, 1], '两个会话各自只有 1 条目录槽位（不串账）')
})

/* -------------------------------------------------------------------------- */
/* 7. info / block 两种内容形态：锚点截 3 条、回执与宿主内容块都不丢 reused     */
/* -------------------------------------------------------------------------- */

await check('7 info（无小节标题）与 block（4 个二级标题）两种形态：锚点按上限截 3 / 为 0，回执与 output.render 都不丢 reused', () => {
  const world = newWorld()
  const slugBlock = seedSkill(world.tools, { intent: INTENT_A, typeName: TYPE_AB, skillName: NAME_A, samples: SAMPLES_A, body: BLOCK_BODY, tag: 'r9-c7-block' })
  const slugInfo = seedSkill(world.tools, {
    intent: INFO_INTENT,
    typeName: INFO_TYPE,
    skillName: INFO_NAME,
    samples: INFO_SAMPLES,
    body: INFO_BODY,
    tag: 'r9-c7-info',
  })
  const blockLines = BLOCK_BODY.split('\n')
  assert.equal(blockLines.filter((line) => line.startsWith('## ')).length, 4, 'block 正文必须真有 4 个二级标题')
  assert.equal(INFO_BODY.split('\n').some((line) => line.startsWith('## ')), false, 'info 正文不得含二级标题')

  const cases = [
    // 同会话连续两次「给全文」，turnCounter 依次为 1、2；复用不推进回合号。
    { label: 'block', slug: slugBlock, intent: INTENT_A, body: BLOCK_BODY, marker: BLOCK_MARKER, anchors: BLOCK_ANCHORS, turn: 1 },
    { label: 'info', slug: slugInfo, intent: INFO_INTENT, body: INFO_BODY, marker: INFO_BODY.trim(), anchors: [], turn: 2 },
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
    assert.ok(reuse.reused.skillFile.endsWith('SKILL.md'), `${item.label}: reused.skillFile 必须指向 SKILL.md`)
    assert.equal(fs.existsSync(reuse.reused.skillFile), true, `${item.label}: reused.skillFile 必须真实存在（路径可用）`)
    assert.deepEqual(reuse.anchors, item.anchors, `${item.label}: 锚点必须按正文二级标题截到 §3.4 的 3 条上限 / info 为 0 条`)
    assert.ok(jsonLength(reuse) <= 400, `${item.label}: 复用回执必须 ≤400 字`)
    assert.ok(!JSON.stringify(reuse).includes(item.marker), `${item.label}: 复用回执不得含正文`)

    // 宿主拿到的内容块：output.render(args, value) 的返回必须仍带 reused，且逐字段一致。
    const rendered = world.recall.output.render({ intent: item.intent }, reuse)
    assert.equal(Array.isArray(rendered), true, `${item.label}: render 必须返回内容块数组`)
    assert.equal(rendered[0].type, 'text', `${item.label}: 当前内容形态是文本块`)
    const parsed = JSON.parse(rendered[0].text)
    assert.deepEqual(parsed, reuse, `${item.label}: render 内容必须与工具返回一致（不丢字段）`)
    assert.deepEqual(parsed.reused, reuse.reused, `${item.label}: 内容块里的 reused 必须逐字段保留`)
    assert.deepEqual(parsed.anchors, item.anchors, `${item.label}: 内容块里的 anchors 不得丢`)

    const rows = readUsageRows(world.dataDir).filter((row) => row.skill === item.slug)
    assert.equal(rows.length, 2, `${item.label}: 应有首给 + 复用两条 usage`)
    assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse'])
    assert.match(rows[1].bodyHash, /^[0-9a-f]{16}$/)
  }
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
