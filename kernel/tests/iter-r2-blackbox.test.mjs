/**
 * 迭代 R2 · 黑盒（只走工具入口）：单会话技能目录 V2 的入口参数矩阵、三态连续性、
 * usage 字段完整性、配置热切换与错误分支隔离。
 *
 * 纪律：
 * - 只 import `createTools`（引擎入口），不 import kernel/skills.js 的任何内部函数；
 *   会话是手搓的假会话（seq + surface.nodes + eventAt），模拟宿主可见面；真实宿主接受度属人工未验。
 * - 造数据全走 engram_record / engram_consolidate / engram_feedback。
 *
 * 本轮新角度（相对既有 iter-blackbox 8 条，见 docs/计划书/迭代-R2-黑盒-2026-11-16.md）：
 * 1. 参数组合矩阵：{intent}、{skill}、{skill,load}、{intent,skill}、{intent,load} 五种入口的回执形态；
 * 2. intent 空串 / 纯空白 / 4000 字的处置（报错不虚增命中、超长不抛错且 usage 截断）；
 * 3. 同一技能连续 3 次命中：第 2/3 次都是短回执，且字数单调不涨；
 * 4. usage 行字段完整性（session 8 位、bodyHash=sha256 前 16 位、reused 三值、跨会话可区分、无原始 sessionId 泄漏）；
 * 5. skillCatalog=false 运行中热切换后立即回退，切回后三态判定恢复；
 * 6. 错误分支不污染注册表（no-such-skill / 空白 skill 后，正常调用仍是首次全文、失败行不记命中）。
 *
 * Run: node kernel/tests/iter-r2-blackbox.test.mjs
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
/* 公共搭建：临时库 + 假宿主会话 + 经工具沉淀一个高确定技能                     */
/* -------------------------------------------------------------------------- */

const INTENT = '写 PowerShell 脚本 ps1 编码，避免中文乱码'
const TYPE_NAME = '环境 / 部署'
const SLUG_NAME = 'PowerShell 脚本编码 R2'
/** 正文里的长标记：首给/重给必须含它，复用回执必须不含它。 */
const MARKER = `R2 正文细节标记${'细'.repeat(250)}`
/** 复用回执里能认出「正文整段」的句子（锚点标题不在其中）。 */
const BODY_LINE = '- 用 UTF-8 BOM 保存'
const FULL_BODY = bodyWith(MARKER)

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r2-bb-')), '.exp')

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

const toolOf = (tools, name) => {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool, `工具缺失：${name}`)
  return tool
}

const readUsageText = (dataDir) => {
  const file = path.join(dataDir, 'usage.jsonl')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

const readUsageRows = (dataDir) => readUsageText(dataDir)
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line))

const recallRowsOf = (dataDir) => readUsageRows(dataDir).filter((row) => row.tool === 'engram_recall')

/** 不依赖 kernel 内部函数，按计划书 §3.6 的定义独立复算：sha256 前 16 位。 */
const sha256Prefix16 = (text) => createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16)

/**
 * 造一个高确定技能：3 条同族样本（2 正 1 负，显式 taskId 让三条并存）→
 * engram_consolidate 沉淀 → engram_feedback(helped) ×3 养熟。
 *
 * 返回的 `config` 就是传给 createTools 的那个对象本身——第 5 条用例要在运行中改它。
 */
function seedWorld(overrides = {}) {
  const dataDir = newDataDir()
  const config = { dataDir, autoBind: false, ...overrides }
  const tools = createTools(config)
  const record = toolOf(tools, 'engram_record')
  const consolidate = toolOf(tools, 'engram_consolidate')
  const feedback = toolOf(tools, 'engram_feedback')
  const samples = [
    { action: '保存为 UTF-8 BOM 并用 CRLF 换行', outcome: 'success' },
    { action: '用 BOM 编码保存 ps1，换行统一 CRLF', outcome: 'success' },
    { action: '直接 UTF-8 无 BOM 保存脚本', outcome: 'failed' },
  ]
  samples.forEach((sample, index) => {
    const out = record.execute({ ...sample, intent: INTENT, typeName: TYPE_NAME, taskId: `iter-r2-bb-seed-${index}` })
    assert.equal(out.action, 'added', `样本 ${index + 1} 必须独立成条`)
  })
  const made = consolidate.execute({ intent: INTENT, minSamples: 3, skillName: SLUG_NAME, body: FULL_BODY })
  assert.equal(made.action, 'created', '应当沉淀出技能')
  for (let index = 0; index < 3; index += 1) {
    const out = feedback.execute({ id: `skill:${made.slug}`, result: 'helped' })
    assert.equal(out.action, 'skill-feedback', '技能反馈应记到技能账本')
  }
  const sessionId = `r2-bb-${randomUUID()}`
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  return {
    dataDir,
    tools,
    config,
    recall: toolOf(tools, 'engram_recall'),
    slug: made.slug,
    sessionId,
    session,
    exec: { agent: { id: sessionId, session } },
  }
}

/** 另开一个宿主会话（同库不同 sessionId），验证 usage 会话短哈希可区分。 */
function otherExec(prefix = 'r2-bb-other') {
  const sessionId = `${prefix}-${randomUUID()}`
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  return { sessionId, session, exec: { agent: { id: sessionId, session } } }
}

/** 模拟宿主把上一条工具结果落进日志：日志前进，旧结果所在 seq 仍在可见面。 */
const simulateHostAppend = (session, nodes) => {
  session.seq = nodes[nodes.length - 1] + 1
  session.surface.nodes = [...nodes]
}

const jsonLength = (value) => JSON.stringify(value).length

/* -------------------------------------------------------------------------- */
/* 1. 参数组合矩阵（5 种入口）                                                  */
/* -------------------------------------------------------------------------- */

await check('1 参数组合矩阵：{intent}/{skill}/{skill,load}/{intent,skill}/{intent,load} 的回执形态', () => {
  // (1) {intent}：检索命中 → 首次全文 + give.first
  {
    const world = seedWorld()
    const out = world.recall.execute({ intent: INTENT }, world.exec)
    assert.equal(out.mode, 'skill', '{intent} 命中技能应是 skill 模式')
    assert.equal(out.skill.id, world.slug)
    assert.deepEqual(out.give, { state: 'first', reason: 'first' }, '{intent} 首次命中 → first/first')
    assert.equal(out.skill.body.trim(), FULL_BODY.trim(), '{intent} 首给必须完整正文')
    assert.equal(out.intent, INTENT, '回执回显调用方 intent')
    assert.ok(Array.isArray(out.candidates), '检索入口应保留经验候选字段（技能与候选并列返回）')
  }
  // (2) {skill}：跳过检索 → 首次全文；未给 intent 时回执 intent 为空串
  {
    const world = seedWorld()
    const out = world.recall.execute({ skill: world.slug }, world.exec)
    assert.equal(out.mode, 'skill', '{skill} 应直接给正文')
    assert.equal(out.skill.id, world.slug)
    assert.deepEqual(out.give, { state: 'first', reason: 'first' }, '{skill} 本会话没给过 → first')
    assert.equal(out.skill.body.trim(), FULL_BODY.trim(), '{skill} 首给必须完整正文')
    assert.equal(out.intent, '', '只给 skill 时回执 intent 为空串')
  }
  // (3) {skill, load:true}：同一技能先复用、再 load 强制全文
  {
    const world = seedWorld()
    const first = world.recall.execute({ skill: world.slug }, world.exec)
    assert.deepEqual(first.give, { state: 'first', reason: 'first' })
    simulateHostAppend(world.session, [20, 21])
    const reuse = world.recall.execute({ skill: world.slug }, world.exec)
    assert.equal(reuse.mode, 'skill-reuse', '{skill} 第二次应是复用短回执（load 才有对照组）')
    simulateHostAppend(world.session, [20, 21, 22, 23])
    const forced = world.recall.execute({ skill: world.slug, load: true }, world.exec)
    assert.equal(forced.mode, 'skill', '{skill,load} 必须给全文')
    assert.deepEqual(forced.give, { state: 'regive', reason: 'load' }, '{skill,load} → regive/load')
    assert.ok(forced.skill.body.includes(MARKER), '{skill,load} 的正文必须全量')
  }
  // (4) {intent, skill}：显式 skill 优先，intent 只回显、不参与检索
  {
    const world = seedWorld()
    const unrelated = '做红烧肉，先焯水再炒糖色'
    const out = world.recall.execute({ intent: unrelated, skill: world.slug }, world.exec)
    assert.equal(out.mode, 'skill', '{intent,skill} 应走显式取值，不是检索')
    assert.equal(out.skill.id, world.slug, '显式 skill 优先于 intent')
    assert.equal(out.intent, unrelated, 'intent 原样回显')
    assert.deepEqual(out.give, { state: 'first', reason: 'first' }, '显式取值与 intent 无关，仍是首次')
    assert.equal(out.skill.body.trim(), FULL_BODY.trim())
    assert.deepEqual(out.candidates, [], '显式取值不返回经验候选')
  }
  // (5) {intent, load:true}：检索入口上 load 同样强制全文
  {
    const world = seedWorld()
    const first = world.recall.execute({ intent: INTENT }, world.exec)
    assert.deepEqual(first.give, { state: 'first', reason: 'first' })
    simulateHostAppend(world.session, [20, 21])
    const forced = world.recall.execute({ intent: INTENT, load: true }, world.exec)
    assert.equal(forced.mode, 'skill', '{intent,load} 必须给全文')
    assert.deepEqual(forced.give, { state: 'regive', reason: 'load' }, '{intent,load} → regive/load')
    assert.ok(forced.skill.body.includes(MARKER), '{intent,load} 的正文必须全量')
  }
})

/* -------------------------------------------------------------------------- */
/* 2. intent：空串 / 纯空白 / 4000 字                                           */
/* -------------------------------------------------------------------------- */

await check('2 intent 空串/纯空白报错且不虚增命中；4000 字不抛错、usage 截到 120 字', () => {
  const world = seedWorld()
  assert.throws(
    () => world.recall.execute({ intent: '' }, world.exec),
    (error) => /需要 intent/.test(error.message),
    '空串 intent 必须明确报错',
  )
  assert.throws(
    () => world.recall.execute({ intent: '   \t\n  ' }, world.exec),
    (error) => /需要 intent/.test(error.message),
    '纯空白 intent 必须明确报错',
  )
  assert.throws(
    () => world.recall.execute({ intent: '\u3000\u3000' }, world.exec),
    (error) => /需要 intent/.test(error.message),
    '全角空格也是空白，必须报错',
  )
  // 失败调用按设计留痕（tools.js 末尾兜异常：ok:false + error），但**不能**记成命中。
  const rejected = recallRowsOf(world.dataDir)
  assert.equal(rejected.length, 3, '3 次被拒绝的调用应各留 1 行失败痕迹')
  for (const row of rejected) {
    assert.equal(row.ok, false, '被拒绝的调用必须标 ok:false')
    assert.match(String(row.error), /需要 intent/, '失败行要写清错误原因')
    assert.equal(row.hit, undefined, '失败行不得标成命中')
    assert.equal(row.reused, undefined, '失败行不得有三态字段')
    assert.equal(row.bodyHash, undefined, '失败行不得有 bodyHash')
    assert.equal(row.session, undefined, '失败行不得有会话字段')
  }

  const longIntent = 'x'.repeat(4000)
  const out = world.recall.execute({ intent: longIntent }, world.exec)
  assert.ok(out !== null && typeof out === 'object', '超长 intent 必须返回对象，不能抛错')
  assert.equal(out.error, undefined, '超长 intent 不是错误分支')
  assert.ok(Array.isArray(out.candidates), '超长 intent 仍走普通召回并返回 candidates')
  const rows = recallRowsOf(world.dataDir)
  assert.equal(rows.length, 4, '超长 intent 只新增 1 条 usage 行')
  const longRow = rows.at(-1)
  assert.equal(longRow.ok, undefined, '成功行不带 ok:false')
  assert.equal(typeof longRow.intent, 'string')
  assert.equal(longRow.intent.length, 120, 'usage 里 intent 按 120 字截断')
  assert.equal(longRow.intent, 'x'.repeat(120), '截断保留前缀')
  assert.ok(!readUsageText(world.dataDir).includes(longIntent), 'usage.jsonl 不得落 4000 字原文')
})

/* -------------------------------------------------------------------------- */
/* 3. 同一技能连续 3 次命中：第 2/3 次短回执且字数单调不涨                      */
/* -------------------------------------------------------------------------- */

await check('3 连续 3 次命中：第 2/3 次都是 ≤400 字短回执，字数单调不涨且不带正文', () => {
  const world = seedWorld()
  const first = world.recall.execute({ intent: INTENT }, world.exec)
  assert.deepEqual(first.give, { state: 'first', reason: 'first' }, '前置：第 1 次首次全文')
  const firstLength = jsonLength(first)
  simulateHostAppend(world.session, [20, 21])
  const second = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(second.mode, 'skill-reuse', '第 2 次应命中复用态')
  const secondLength = jsonLength(second)
  assert.ok(secondLength <= 400, `第 2 次短回执必须 ≤400 字，实际 ${secondLength}`)
  simulateHostAppend(world.session, [20, 21, 22, 23])
  const third = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(third.mode, 'skill-reuse', '第 3 次仍应命中复用态')
  const thirdLength = jsonLength(third)
  assert.ok(thirdLength <= 400, `第 3 次短回执必须 ≤400 字，实际 ${thirdLength}`)
  assert.ok(thirdLength <= secondLength, `字数必须单调不涨：第 3 次 ${thirdLength} ≤ 第 2 次 ${secondLength}`)
  assert.ok(thirdLength < firstLength, '短回执必须显著小于首次全文')
  // 第 2/3 次是同一条回执语义：同一技能、同一回合、同一正文长度、同一 skillFile。
  assert.equal(third.skill, second.skill, '两次复用指向同一技能')
  assert.deepEqual(third.anchors, second.anchors, '两次复用锚点一致')
  assert.equal(third.reused.turn, second.reused.turn)
  assert.equal(third.reused.chars, second.reused.chars)
  assert.equal(third.reused.skillFile, second.reused.skillFile)
  for (const [label, receipt] of [['第 2 次', second], ['第 3 次', third]]) {
    const text = JSON.stringify(receipt)
    assert.ok(!text.includes(MARKER), `${label}不得含正文长标记`)
    assert.ok(!text.includes(BODY_LINE), `${label}不得含正文步骤`)
    assert.ok(receipt.note.includes('load:true'), `${label}要保留 load:true 重取指引`)
  }
  assert.deepEqual(
    recallRowsOf(world.dataDir).map((row) => row.reused),
    ['first', 'reuse', 'reuse'],
    'usage 三行必须按 first → reuse → reuse 记账',
  )
})

/* -------------------------------------------------------------------------- */
/* 4. usage 行字段完整性（session 8 / bodyHash 定义 / 跨会话 / 无原始 id）       */
/* -------------------------------------------------------------------------- */

await check('4 usage 行：session 8 位短哈希、bodyHash=sha256 前 16 位、reused 三值、跨会话可区分、无原始 id', () => {
  const world = seedWorld()
  const first = world.recall.execute({ intent: INTENT }, world.exec)
  const givenBody = first.skill.body
  assert.equal(givenBody.trim(), FULL_BODY.trim(), '前置：首给正文完整，才能按它复算 bodyHash')
  simulateHostAppend(world.session, [20, 21])
  world.recall.execute({ intent: INTENT }, world.exec)
  simulateHostAppend(world.session, [20, 21, 22, 23])
  world.recall.execute({ skill: world.slug, load: true }, world.exec)

  // 另一个宿主会话：同库、同技能，仍应是它自己的 first。
  const other = otherExec()
  const otherFirst = world.recall.execute({ intent: INTENT }, other.exec)
  assert.deepEqual(otherFirst.give, { state: 'first', reason: 'first' }, '新会话不得沿用别会话的复用态')

  const rows = recallRowsOf(world.dataDir)
  assert.equal(rows.length, 4, `本场景应有 4 条 engram_recall 行，实际 ${rows.length}`)
  const expectedBodyHash = sha256Prefix16(givenBody)
  for (const row of rows) {
    assert.equal(row.hit, true, '四条都是命中行')
    assert.match(row.session, /^[0-9a-f]{8}$/, `session 必须是 8 位小写十六进制：${row.session}`)
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/, `bodyHash 必须是 16 位小写十六进制：${row.bodyHash}`)
    assert.equal(row.bodyHash, expectedBodyHash, 'bodyHash 必须等于正文 sha256 前 16 位（按定义复算）')
    assert.ok(['first', 'reuse', 'regive'].includes(row.reused), `reused 只能是三值之一：${row.reused}`)
    assert.equal(row.catalog, true, '总开关开着时 usage 要记 catalog:true')
    assert.ok(Number.isSafeInteger(row.catalogSize) && row.catalogSize >= 1, `catalogSize 应是正整数：${row.catalogSize}`)
  }
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'regive', 'first'], '三态顺序必须可读')
  assert.equal(rows[0].session, rows[1].session, '同一会话的短哈希必须稳定')
  assert.equal(rows[1].session, rows[2].session, '同一会话的短哈希必须稳定')
  assert.equal(rows[3].catalogSize, 1, '新会话目录只记本会话命中（1 条）')
  assert.notEqual(rows[0].session, rows[3].session, '不同会话的短哈希必须可区分')
  // 不泄漏原始 sessionId：两个会话的原始 id 都不能出现在 usage 文件里，也不能多出 id 字段。
  const raw = readUsageText(world.dataDir)
  assert.ok(!raw.includes(world.sessionId), 'usage.jsonl 不得落原始 sessionId')
  assert.ok(!raw.includes(other.sessionId), 'usage.jsonl 不得落其他会话的原始 sessionId')
  assert.ok(!raw.includes('"sessionId"'), 'usage.jsonl 不得有 sessionId 字段')
  assert.ok(!raw.includes('"agentId"'), 'usage.jsonl 不得有 agentId 字段')
})

/* -------------------------------------------------------------------------- */
/* 5. skillCatalog=false 运行中热切换                                          */
/* -------------------------------------------------------------------------- */

await check('5 运行中把 skillCatalog 切 false：下一次立即全文且不记新键；切回后三态恢复', () => {
  const world = seedWorld()
  const first = world.recall.execute({ intent: INTENT }, world.exec)
  assert.deepEqual(first.give, { state: 'first', reason: 'first' })
  simulateHostAppend(world.session, [20, 21])
  const reuse = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(reuse.mode, 'skill-reuse', '前置：开着时应走复用')

  // 热切换：同一个 config 对象，运行中置 false。
  world.config.skillCatalog = false
  simulateHostAppend(world.session, [20, 21, 22, 23])
  const offFirst = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(offFirst.mode, 'skill', '切换后第一次调用必须立即退回全文')
  assert.equal(offFirst.give, undefined, '切换后不得再出现三态判定结果')
  assert.equal(offFirst.skill.body.trim(), FULL_BODY.trim(), '切换后给完整正文')
  simulateHostAppend(world.session, [20, 21, 22, 23, 24, 25])
  const offSecond = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(offSecond.mode, 'skill', '切换后第二次仍是全文（0.20.9 行为）')
  assert.equal(offSecond.give, undefined)
  assert.equal(offSecond.skill.body.trim(), FULL_BODY.trim())

  const offRows = recallRowsOf(world.dataDir).slice(-2)
  assert.equal(offRows.length, 2)
  for (const row of offRows) {
    for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
      assert.equal(row[key], undefined, `切换后 usage 不应出现 ${key}`)
    }
  }

  // 切回 true：下一次三态判定应恢复（这里注册表里原来那条仍可见 → 复用）。
  world.config.skillCatalog = true
  simulateHostAppend(world.session, [20, 21, 22, 23, 24, 25, 26, 27])
  const back = world.recall.execute({ intent: INTENT }, world.exec)
  assert.ok(back.mode === 'skill-reuse' || back.give !== undefined, '切回后三态判定必须重新生效')
  const backRow = recallRowsOf(world.dataDir).at(-1)
  assert.equal(backRow.catalog, true, '切回后 usage 重新记 catalog:true')
  assert.ok(['first', 'reuse', 'regive'].includes(backRow.reused), '切回后 usage 重新记 reused 三值')
})

/* -------------------------------------------------------------------------- */
/* 6. 错误分支不污染注册表                                                     */
/* -------------------------------------------------------------------------- */

await check('6 no-such-skill / 空白 skill 后：正常调用仍是首次全文，失败行不记命中', () => {
  // 6a. 不存在的技能：明确报错、不记账、随后正常召回仍是 first（registry 没被写过）。
  {
    const world = seedWorld()
    const bad = world.recall.execute({ skill: 'r2-bb-no-such-skill' }, world.exec)
    assert.deepEqual(bad, { error: 'no-such-skill', tried: 'r2-bb-no-such-skill' }, '找不到技能要明确报错')
    assert.equal(recallRowsOf(world.dataDir).length, 0, '错误分支不得写 usage 命中行')
    const ok = world.recall.execute({ intent: INTENT }, world.exec)
    assert.equal(ok.mode, 'skill', '错误之后正常调用仍应命中技能')
    assert.deepEqual(ok.give, { state: 'first', reason: 'first' }, '错误分支不得把技能写进注册表（否则会误判复用）')
    assert.equal(ok.skill.body.trim(), FULL_BODY.trim(), '错误之后第一次仍给全文')
    assert.equal(recallRowsOf(world.dataDir).length, 1, '只有成功那次记账')
  }
  // 6b. 纯空白 skill：单独调用按「没给」报错；带 intent 时退回普通检索，不产生 no-such-skill。
  {
    const world = seedWorld()
    assert.throws(
      () => world.recall.execute({ skill: '   ' }, world.exec),
      (error) => /需要 intent/.test(error.message),
      '空白 skill 单独调用必须报「需要 intent」，不能报 no-such-skill',
    )
    const rejected = recallRowsOf(world.dataDir)
    assert.equal(rejected.length, 1, '报错调用只留 1 行失败痕迹')
    assert.equal(rejected[0].ok, false)
    assert.match(String(rejected[0].error), /需要 intent/)
    assert.equal(rejected[0].hit, undefined, '空白 skill 的报错不得记成命中')
    const ok = world.recall.execute({ skill: '   ', intent: INTENT }, world.exec)
    assert.equal(ok.error, undefined, '空白 skill + intent 不应报 no-such-skill')
    assert.equal(ok.mode, 'skill', '空白 skill 退回普通检索并命中技能')
    assert.equal(ok.skill.id, world.slug)
    assert.deepEqual(ok.give, { state: 'first', reason: 'first' }, '退回检索后仍是首次全文')
  }
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
