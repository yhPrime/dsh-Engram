/**
 * 迭代 R7 · 黑盒（只走工具入口）：单会话技能目录 V2 的 P0 对外行为。
 *
 * 纪律：
 * - 行为断言只走 `engram_recall` / `engram_record` / `engram_consolidate` / `engram_feedback` / `engram_skill_attach`
 *   这些工具入口（`tool.execute(args, exec)`），不 import `kernel/skills.js` 的内部函数。
 * - 只额外 import 宿主设置页用的 `kernel/settings.js`（`readSavedEngineConfig` / `writeEngineConfig`）：
 *   用例 5 要把「运行中切总开关」走成**真实落盘链路**（设置页保存 → 下一次调用重读），
 *   而不是像 R2–R6 那样改写传给 createTools 的 config 对象。这不是内核内部函数。
 * - 会话是手搓假会话（`seq` + `surface.nodes` + `eventAt`），模拟宿主可见面；真实宿主接受度属人工未验。
 *
 * 与既有黑盒用例的关系：`iter-blackbox`（8 条）与 `iter-r2…r6-blackbox`（各 6–7 条）已把
 * 「五种入口基本形态 / intent 极端值 / 三连击 / usage 字段格式 / config 对象热切换 / 坏 slug」
 * 各写过一遍。本轮 6 条按任务给的六个角度，但每条换新场景与更强的新断言：
 * 1. 入口矩阵 × **未养熟技能**（trial）：两条入口复用、load 重给，并断言 §3.6「复用不动技能账本」；
 * 2. intent 处置：四种空白形态的**失败行键集**（恰 4 键）+ **同一 4019 字 intent 走三条入口**；
 * 3. 三连击 × **48 字长技能名**：回执 ≤400、字数不涨、slug 不截断不乱码（长名预算法）；
 * 4. usage 完整性 + **复用命中不改 uses/lastUsedAt**、bodyHash 同正文全程一致；
 * 5. `skillCatalog` 运行中切换走**真实 settings.json 落盘 + 生产同形 Proxy**（plugin.js:35），不重建工具；
 * 6. 错误分支 × `catalogMaxSkills=1`：错误不占目录槽位、不挤掉已命中技能，槽位只被真正的命中占用。
 *
 * Run: node kernel/tests/iter-r7-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTools } from '../engine.js'
import { readSavedEngineConfig, writeEngineConfig } from '../settings.js'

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

const INTENT = '写 PowerShell 脚本 ps1 编码，避免中文乱码'
const TYPE_NAME = '环境 / 部署'
const SKILL_NAME = 'PowerShell 脚本编码'
/** 正文里的长标记：首给/重给必须含它，复用回执必须不含它。 */
const MARKER = `正文细节标记${'细'.repeat(300)}`
/** 复用回执里能认出「正文整段」的句子（锚点标题不在其中）。 */
const BODY_LINE = '- 用 UTF-8 BOM 保存'
const SAMPLES = [
  { action: '保存为 UTF-8 BOM 并用 CRLF 换行', outcome: 'success' },
  { action: '用 BOM 编码保存 ps1，换行统一 CRLF', outcome: 'success' },
  { action: '直接 UTF-8 无 BOM 保存脚本', outcome: 'failed' },
]
const PPT_INTENT = '做 PPT 课件封面与目录页'
const PPT_SAMPLES = [
  { action: '封面用主标题 + 副标题两行', outcome: 'success' },
  { action: '目录页给 4 个环节', outcome: 'success' },
  { action: '封面堆满文字', outcome: 'failed' },
]

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r7-bb-')), '.exp')

function bodyWith(marker) {
  return [
    '# 何时用',
    '写 ps1 时。',
    '',
    '## 做法',
    BODY_LINE,
    marker,
    '',
    '## 避免',
    '- 直接无 BOM',
    '',
    '## 常见例外',
    '- 无',
    '',
  ].join('\n')
}

const FULL_BODY = bodyWith(MARKER)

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

/** 临时库 + 工具面（config 直接透给 createTools，形状与生产一致）。 */
function newWorld(config = {}) {
  const dataDir = newDataDir()
  const tools = createTools({ dataDir, autoBind: false, ...config })
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  const sessionId = `iter-r7-bb-${randomUUID()}`
  return {
    dataDir,
    tools,
    recall: toolOf(tools, 'engram_recall'),
    session,
    sessionId,
    exec: { agent: { id: sessionId, session } },
  }
}

/** 只造一个假宿主会话（同一 world 可多会话，用来验跨会话不串账）。 */
function newHost() {
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  const sessionId = `iter-r7-bb-${randomUUID()}`
  return { session, sessionId, exec: { agent: { id: sessionId, session } } }
}

/** 用工具入口沉淀一个技能：3 条同族样本 → engram_consolidate → helped × N。 */
function seedSkill(tools, options = {}) {
  const {
    intent = INTENT,
    typeName = TYPE_NAME,
    skillName = SKILL_NAME,
    samples = SAMPLES,
    body = FULL_BODY,
    helped = 3,
    tag = 'r7',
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

/* -------------------------------------------------------------------------- */
/* 1. 入口矩阵 × 未养熟（trial）技能：两条入口复用、load 重给、复用不动技能账本  */
/* -------------------------------------------------------------------------- */

await check('1 入口矩阵 × 未养熟技能：trial 首给 → 两条入口复用 → load 重给，且复用不动技能账本', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, { helped: 1, tag: 'r7-c1' })
  const host = newHost()

  const first = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(first.mode, 'skill-trial', '只帮过 1 次的技能必须按试用技能返回（不是 skill）')
  assert.deepEqual(first.give, { state: 'first', reason: 'first' }, '本会话没给过 → first')
  assert.equal(first.skill.id, slug)
  assert.equal(first.skill.body.trim(), FULL_BODY.trim(), '试用技能首给也必须是完整正文')
  assert.equal(first.skill.confidence.uses, 1)
  const confFirst = first.skill.confidence

  appendResult(host)
  const byExplicit = world.recall.execute({ skill: slug }, host.exec)
  assert.equal(byExplicit.mode, 'skill-reuse', '试用技能给过之后，显式入口也必须走复用')
  const explicitText = JSON.stringify(byExplicit)
  assert.ok(explicitText.length <= 400, `复用回执必须 ≤400 字，实际 ${explicitText.length}`)
  assert.equal(typeof byExplicit.skill, 'string', '复用回执只带技能名（字符串）')
  assert.equal(byExplicit.skill, slug)
  assert.ok(Number.isSafeInteger(byExplicit.reused.turn) && byExplicit.reused.turn >= 1)
  assert.ok(byExplicit.reused.chars > 0)
  assert.ok(!explicitText.includes(MARKER), '复用回执不得含正文长标记')
  assert.ok(!explicitText.includes(BODY_LINE), '复用回执不得含正文步骤')
  assert.ok(byExplicit.note.includes('load:true'), '回执要给 load:true 重取指引')

  appendResult(host)
  const byIntent = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(byIntent.mode, 'skill-reuse', '同一注册表槽位：换成检索入口也必须复用，不能重新给全文')
  assert.equal(byIntent.reused.turn, byExplicit.reused.turn, '复用次数不推进「给全文」回合')
  assert.equal(byIntent.reused.chars, byExplicit.reused.chars, '两次复用记录的已给正文长度必须一致')
  assert.deepEqual(byIntent.anchors, byExplicit.anchors, '两条入口的锚点必须一致')

  appendResult(host)
  const forced = world.recall.execute({ skill: slug, load: true }, host.exec)
  assert.equal(forced.mode, 'skill', 'load:true 必须给全文，不能返回复用回执')
  assert.deepEqual(forced.give, { state: 'regive', reason: 'load' })
  assert.equal(forced.skill.body.trim(), FULL_BODY.trim(), 'load:true 必须给完整正文')
  assert.deepEqual(forced.skill.confidence, confFirst, '§3.6：复用命中不得改 uses/helped/hurt/lastUsedAt')

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 4, `本场景应恰有 4 条 engram_recall 命中行，实际 ${rows.length}`)
  assert.deepEqual(rows.map((row) => row.mode), ['skill-trial', 'skill-reuse', 'skill-reuse', 'skill'], '入口形态要如实记账')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse', 'regive'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'visible', 'load'])
  for (const row of rows) {
    assert.equal(row.hit, true)
    assert.equal(row.catalog, true, '总开关开着，每条命中行都要标 catalog:true')
    assert.equal(row.catalogSize, 1, '本会话目录里只有这一个技能')
  }
})

/* -------------------------------------------------------------------------- */
/* 2. intent 处置：四种空白 → 失败行键集；同一 4019 字 intent 走三条入口        */
/* -------------------------------------------------------------------------- */

await check('2 intent 处置：四种空白拒绝（失败行恰 4 键）；4019 字 intent 过三条入口仍有界', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, { tag: 'r7-c2' })
  const host = newHost()
  const MESSAGE = 'engram_recall 需要 intent（或用 skill 直接取某个技能）'

  // ① 空串 / 半角空格 / 制表换行 / 全角空格：一律按「没给 intent」处理，不静默召回。
  for (const intent of ['', '   ', '\t\n  ', '\u3000\u3000']) {
    assert.throws(
      () => world.recall.execute({ intent }, host.exec),
      (error) => error.message === MESSAGE,
      `空白 intent ${JSON.stringify(intent)} 必须报『${MESSAGE}』`,
    )
  }
  const failureRows = readUsageRows(world.dataDir)
  assert.equal(failureRows.length, 4, '四次被拒绝的调用应各留 1 条失败痕迹')
  for (const row of failureRows) {
    assert.deepEqual(Object.keys(row).sort(), ['at', 'error', 'ok', 'tool'], '失败行只应有 {at,tool,ok,error} 四键')
    assert.equal(row.ok, false)
    assert.equal(row.error, MESSAGE)
  }

  // ② 超长 intent（关键词在前部、填充在后部）不抛错，也不因长度丢掉三态与正文。
  const longIntent = `${INTENT}${'补'.repeat(3990)}`
  assert.equal(longIntent.length, 4019)
  const granted = world.recall.execute({ intent: longIntent }, host.exec)
  assert.equal(granted.mode, 'skill', '4019 字 intent 含真实任务关键词时仍应命中技能')
  assert.deepEqual(granted.give, { state: 'first', reason: 'first' })
  assert.equal(granted.intent, longIntent, '回执 intent 应按调用方原文回显（工具层不截断入参）')
  assert.equal(granted.skill.body.trim(), FULL_BODY.trim(), '长 intent 命中时正文仍必须是完整正文')

  appendResult(host)
  const reused = world.recall.execute({ intent: longIntent }, host.exec)
  assert.equal(reused.mode, 'skill-reuse', '同一个 4019 字 intent 第二次命中也必须走复用')
  assert.ok(JSON.stringify(reused).length <= 400, '长 intent 不得把复用回执撑破 400 字')
  assert.ok(!JSON.stringify(reused).includes(MARKER), '复用回执不得含正文长标记')

  appendResult(host)
  const forced = world.recall.execute({ intent: longIntent, load: true }, host.exec)
  assert.equal(forced.mode, 'skill')
  assert.deepEqual(forced.give, { state: 'regive', reason: 'load' })
  assert.equal(forced.intent, longIntent, 'load 重给同样按原文回显 intent')
  assert.equal(forced.skill.body.trim(), FULL_BODY.trim())

  // ③ usage：4 条失败行 + 3 条命中行；长 intent 在日志里被收敛，不落 4000 字原文。
  const allRows = readUsageRows(world.dataDir)
  assert.equal(allRows.length, 7)
  const hitRows = allRows.filter((row) => row.ok !== false)
  assert.equal(hitRows.length, 3)
  for (const row of hitRows) {
    assert.equal(row.hit, true)
    assert.ok(typeof row.intent === 'string' && row.intent.length <= 120, `命中行 intent 应收敛到 ≤120 字：${row.intent && row.intent.length}`)
    assert.ok(longIntent.startsWith(row.intent), '收敛后的 intent 必须仍是原文前缀（不能改写成别的话）')
  }
  assert.ok(!readUsageText(world.dataDir).includes('补'.repeat(100)), 'usage.jsonl 不得落 4000 字原文')
})

/* -------------------------------------------------------------------------- */
/* 3. 三连击 × 48 字长技能名：≤400、字数不涨、slug 原样、不乱码                */
/* -------------------------------------------------------------------------- */

await check('3 三连击 × 长技能名（48 字 slug）：第 2/3 次 ≤400 字且字数不涨、slug 不截断不乱码', () => {
  const world = newWorld()
  const longName = `超长技能名${'长'.repeat(60)}PowerShell`
  const slug = seedSkill(world.tools, { skillName: longName, tag: 'r7-c3' })
  assert.ok(slug.length >= 40, `长技能名应生成不短的 slug（实际 ${slug.length} 字）`)
  const host = newHost()

  const first = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(first.mode, 'skill')
  assert.deepEqual(first.give, { state: 'first', reason: 'first' })
  assert.equal(first.skill.body.trim(), FULL_BODY.trim())
  const firstLen = JSON.stringify(first).length

  appendResult(host)
  const second = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(second.mode, 'skill-reuse')
  const secondText = JSON.stringify(second)
  assert.ok(secondText.length <= 400, `复用回执必须 ≤400 字，实际 ${secondText.length}`)
  assert.ok(secondText.length < firstLen, '复用回执必须明显短于首次全文')
  assert.equal(second.skill, slug, '长 slug 在预算内必须原样给出、不能被截断')
  assert.deepEqual(second.anchors, ['## 做法', '## 避免', '## 常见例外'], '正文 3 条二级标题要全部保留')
  assert.ok(second.note.includes(slug), '重取指引里要能看清完整 slug')
  assert.ok(second.note.includes('load:true'))
  assert.ok(!secondText.includes(MARKER), '复用回执不得含正文长标记')
  assert.ok(!secondText.includes(BODY_LINE), '复用回执不得含正文步骤')
  assert.ok(!secondText.includes('\uFFFD'), '长中文名称不得在回执里出现替换字符（代理对安全）')
  assert.ok(second.reused.skillFile.endsWith('SKILL.md'), '回执要能定位到真实 SKILL.md')
  // 长 slug 下绝对路径超 400 字预算：回执里的 skillFile 可能被截成「… + 尾部」。
  // 无论全路径还是尾部，都必须能对上首给时给出的真实路径（不能编一个不存在的目录）。
  const realSkillFile = first.skill.runtime.skillFile
  assert.ok(fs.existsSync(realSkillFile), '首给回执里的 runtime.skillFile 必须真实存在')
  const skillFileTail = second.reused.skillFile.replace(/^…/u, '')
  assert.ok(
    second.reused.skillFile === realSkillFile || (second.reused.skillFile.startsWith('…') && realSkillFile.endsWith(skillFileTail)),
    `复用回执的 skillFile 必须是真实路径或它的可读尾部：${second.reused.skillFile}`,
  )
  assert.equal(second.reused.chars, FULL_BODY.length, '复用记录的是已给正文的原始长度')
  assert.equal(second.reused.turn, 1, '本会话只给过一次全文')

  appendResult(host)
  const third = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(third.mode, 'skill-reuse')
  const thirdText = JSON.stringify(third)
  assert.ok(thirdText.length <= 400, `第 3 次复用回执必须 ≤400 字，实际 ${thirdText.length}`)
  assert.ok(thirdText.length <= secondText.length, '第 3 次字数不得比第 2 次涨')
  assert.equal(third.reused.turn, second.reused.turn, '连续复用不推进回合号')
  assert.equal(third.reused.chars, second.reused.chars)
  assert.deepEqual(third.anchors, second.anchors)
  assert.ok(!thirdText.includes('\uFFFD'))

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 3)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse'])
  for (const row of rows.slice(1)) {
    assert.ok(row.chars <= 400, `复用行 chars 必须 ≤400：${row.chars}`)
    assert.match(row.session, /^[0-9a-f]{8}$/)
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
  }
})

/* -------------------------------------------------------------------------- */
/* 4. usage 完整性 + §3.6 硬不变量：复用只记账、不动 uses/lastUsedAt            */
/* -------------------------------------------------------------------------- */

await check('4 usage 完整性：session 8 位 / bodyHash 16 位 / reused 三值 / 无原始 sessionId，且复用不改技能账本', () => {
  const world = newWorld()
  const slug = seedSkill(world.tools, { tag: 'r7-c4' })
  const host = newHost()

  const first = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(first.give.state, 'first')
  const confFirst = first.skill.confidence
  assert.equal(confFirst.uses, 3, '种子已回填 3 次 helped')
  assert.equal(confFirst.helped, 3)
  assert.equal(confFirst.hurt, 0)

  appendResult(host)
  const reuse = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(reuse.mode, 'skill-reuse')
  assert.ok(JSON.stringify(reuse).length <= 400)

  // 复用之后用 load 再读一次技能元数据：必须与首给时逐字段相同（复用命中只记 usage 行）。
  appendResult(host)
  const regive = world.recall.execute({ skill: slug, load: true }, host.exec)
  assert.deepEqual(regive.skill.confidence, confFirst, '§3.6：复用命中不得改 uses/helped/hurt/lastUsedAt')

  // 真正记账走 engram_feedback：uses/helped 各 +1，hurt 不变。
  const feedback = toolOf(world.tools, 'engram_feedback').execute({ id: `skill:${slug}`, result: 'helped' })
  assert.equal(feedback.action, 'skill-feedback')
  appendResult(host)
  const afterFeedback = world.recall.execute({ skill: slug, load: true }, host.exec)
  assert.equal(afterFeedback.skill.confidence.uses, confFirst.uses + 1, '只有 engram_feedback 能推进 uses')
  assert.equal(afterFeedback.skill.confidence.helped, confFirst.helped + 1)
  assert.equal(afterFeedback.skill.confidence.hurt, confFirst.hurt)
  assert.notEqual(afterFeedback.skill.confidence.lastUsedAt, confFirst.lastUsedAt, 'engram_feedback 才更新 lastUsedAt')

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 4, `4 次 engram_recall 调用应恰留 4 行，实际 ${rows.length}`)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'regive', 'regive'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'load', 'load'])
  const sessionHashes = new Set()
  const bodyHashes = new Set()
  for (const row of rows) {
    assert.equal(row.hit, true)
    assert.match(row.session, /^[0-9a-f]{8}$/, `session 应是 8 位小写十六进制：${row.session}`)
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/, `bodyHash 应是正文 sha256 前 16 位：${row.bodyHash}`)
    assert.ok(['first', 'reuse', 'regive'].includes(row.reused), `reused 只能取三值之一：${row.reused}`)
    assert.equal(row.catalog, true)
    assert.equal(row.catalogSize, 1)
    sessionHashes.add(row.session)
    bodyHashes.add(row.bodyHash)
  }
  assert.equal(sessionHashes.size, 1, '同一会话的多行必须是同一个 8 位短哈希')
  assert.equal(bodyHashes.size, 1, '正文没变，bodyHash 必须全程一致')
  assert.equal(rows[0].chars > rows[1].chars, true, '首给行 chars 应大于复用行')

  const raw = readUsageText(world.dataDir)
  assert.ok(!raw.includes(host.sessionId), 'usage.jsonl 不得落原始 sessionId')
  assert.ok(!raw.includes('"sessionId"'), 'usage.jsonl 不得有 sessionId 字段')
  assert.ok(!raw.includes(MARKER), 'usage.jsonl 不得落正文')
})

/* -------------------------------------------------------------------------- */
/* 5. skillCatalog 运行中切换：真实 settings.json 落盘 + 生产同形 Proxy          */
/* -------------------------------------------------------------------------- */

await check('5 运行中切 skillCatalog（真实 settings.json 落盘）：下一次立即回退，切回恢复且注册表未被清', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r7-home-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    assert.deepEqual(readSavedEngineConfig(), {}, '前置：临时 DSH_HOME 下还没有保存过的内核参数')
    // 与 plugin.js:35 同形的 config：每次读键都重读磁盘设置，没存的键回落插件行配置。
    const raw = { dataDir: newDataDir(), autoBind: false }
    const config = new Proxy({}, {
      get(_target, key) {
        const overrides = readSavedEngineConfig()
        if (Object.prototype.hasOwnProperty.call(overrides, String(key))) return overrides[String(key)]
        return raw[key]
      },
    })
    const tools = createTools(config)
    const recall = toolOf(tools, 'engram_recall')
    const slug = seedSkill(tools, { tag: 'r7-c5' })
    const host = newHost()

    const first = recall.execute({ intent: INTENT }, host.exec)
    assert.equal(first.mode, 'skill')
    assert.deepEqual(first.give, { state: 'first', reason: 'first' })
    appendResult(host)
    const reuse = recall.execute({ intent: INTENT }, host.exec)
    assert.equal(reuse.mode, 'skill-reuse', '前置：开关开着时应走复用')
    const reuseTurn = reuse.reused.turn
    const reuseChars = reuse.reused.chars

    // 用户在设置页关掉总开关（真实落盘，不重建工具面）。
    writeEngineConfig({ skillCatalog: false })
    assert.equal(readSavedEngineConfig().skillCatalog, false, '设置必须已落盘')
    appendResult(host)
    const offIntent = recall.execute({ intent: INTENT }, host.exec)
    assert.equal(offIntent.mode, 'skill', '关掉总开关后下一次调用必须立即退回 0.20.9：给全文')
    assert.equal(Object.prototype.hasOwnProperty.call(offIntent, 'give'), false, '回退期不应出现三态判定结果')
    assert.equal(offIntent.skill.body.trim(), FULL_BODY.trim(), '回退期必须给完整正文')

    appendResult(host)
    const offExplicit = recall.execute({ skill: slug }, host.exec)
    assert.equal(offExplicit.mode, 'skill', '显式入口在回退期同样只给全文')
    assert.equal(offExplicit.give, undefined)
    assert.equal(offExplicit.skill.body.trim(), FULL_BODY.trim())

    let rows = readUsageRows(raw.dataDir)
    assert.equal(rows.length, 4)
    for (const row of rows.slice(2)) {
      assert.equal(row.hit, true, '回退期的命中仍要记账（只记 0.20.9 的键）')
      for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
        assert.equal(row[key], undefined, `回退期 usage 不应出现 ${key}`)
      }
    }

    // 用户又把总开关打开：下一次调用立刻恢复三态，注册表没被关闭期清空、givenAt 也没被刷新。
    writeEngineConfig({ skillCatalog: true })
    assert.equal(readSavedEngineConfig().skillCatalog, true)
    appendResult(host)
    const back = recall.execute({ intent: INTENT }, host.exec)
    assert.equal(back.mode, 'skill-reuse', '重新打开后下一次调用必须立刻恢复复用')
    assert.ok(JSON.stringify(back).length <= 400)
    assert.equal(back.reused.turn, reuseTurn, '关闭期不得刷新 givenAt（回合号不变）')
    assert.equal(back.reused.chars, reuseChars, '关闭期不得改变已给正文长度')
    assert.ok(!JSON.stringify(back).includes(MARKER))

    rows = readUsageRows(raw.dataDir)
    assert.equal(rows.length, 5)
    const last = rows.at(-1)
    assert.equal(last.reused, 'reuse')
    assert.equal(last.reuseReason, 'visible')
    assert.equal(last.catalog, true)
    assert.equal(last.catalogSize, 1)
    assert.match(last.session, /^[0-9a-f]{8}$/)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
})

/* -------------------------------------------------------------------------- */
/* 6. 错误分支 × catalogMaxSkills=1：错误不占目录槽位                          */
/* -------------------------------------------------------------------------- */

await check('6 错误分支不污染注册表：no-such-skill 不记账、不占目录槽位，槽位只被真实命中占用', () => {
  const world = newWorld({ catalogMaxSkills: 1 })
  const slugA = seedSkill(world.tools, { tag: 'r7-c6a' })
  const host = newHost()

  const firstA = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(firstA.mode, 'skill')
  assert.deepEqual(firstA.give, { state: 'first', reason: 'first' })
  assert.equal(readUsageRows(world.dataDir).length, 1)

  // 三种坏 slug：只返回明确错误，不静默退回普通召回。
  for (const bad of ['no-such-x', '../escape', 'skill:']) {
    const out = world.recall.execute({ skill: bad }, host.exec)
    assert.deepEqual(out, { error: 'no-such-skill', tried: bad }, `坏 slug ${bad} 必须精确报 no-such-skill`)
    assert.ok(JSON.stringify(out).length <= 200, '错误回执要小，不能变成技能清单')
    assert.equal(out.mode, undefined)
  }
  const rowsAfterErrors = readUsageRows(world.dataDir)
  assert.equal(rowsAfterErrors.length, 1, '错误在查找阶段返回，不得写 usage 行')
  assert.equal(rowsAfterErrors.filter((row) => row.ok === false).length, 0, '不应有 ok:false 行')

  // 错误之后：同一技能仍复用，目录计数没有被错误虚增。
  appendResult(host)
  const reuseA = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(reuseA.mode, 'skill-reuse', '错误分支不得把已给过的技能变成首次')
  assert.ok(JSON.stringify(reuseA).length <= 400)
  let rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 2)
  assert.equal(rows.at(-1).catalogSize, 1, '错误调用不得占目录槽位')

  // 容量上限 1：命中第二个技能后，只由真实命中把 A 挤出（不是错误）。
  const slugB = seedSkill(world.tools, {
    intent: PPT_INTENT,
    typeName: 'PPT / 课件',
    skillName: 'PPT 封面',
    samples: PPT_SAMPLES,
    tag: 'r7-c6b',
  })
  appendResult(host)
  const firstB = world.recall.execute({ intent: PPT_INTENT }, host.exec)
  assert.equal(firstB.mode, 'skill')
  assert.deepEqual(firstB.give, { state: 'first', reason: 'first' })
  assert.equal(readUsageRows(world.dataDir).at(-1).catalogSize, 1, 'catalogMaxSkills=1 时目录只能记 1 条')

  appendResult(host)
  const evictedA = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(evictedA.mode, 'skill', '被容量上限挤掉的技能再命中必须从首给开始')
  assert.deepEqual(evictedA.give, { state: 'first', reason: 'first' })
  assert.equal(evictedA.skill.body.trim(), FULL_BODY.trim())

  rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 4)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'first', 'first'])
  assert.deepEqual(rows.map((row) => row.skill), [slugA, slugA, slugB, slugA], 'usage 的 skill 必须是裸 slug，不是坏 slug')
  assert.equal(rows.every((row) => row.catalogSize === 1), true, '整个场景目录条数不得超过上限 1')
  const raw = readUsageText(world.dataDir)
  for (const bad of ['no-such-x', '../escape']) {
    assert.ok(!raw.includes(bad), `usage.jsonl 不得出现坏 slug：${bad}`)
  }
  assert.ok(!raw.includes('"ok":false'), '错误调用不得在 usage 里留 ok:false 行')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
