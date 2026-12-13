/**
 * 迭代 R6 · 黑盒（只走工具入口）：单会话技能目录 V2 的 P0/P1 回执三态、参数矩阵、
 * intent 边界、usage 字段完整性与运行中开关回退。
 *
 * 纪律：
 * - 不 import kernel/skills.js 的内部函数；只用 engine.createTools 建工具，再以
 *   `tool.execute(args, exec)` 调用（造数据也走 engram_record / engram_consolidate / engram_feedback / engram_skill_attach）。
 * - 会话是手搓的假会话（seq + surface.nodes + eventAt），模拟宿主可见面；真实宿主接受度属人工未验。
 * - 判据写死自计划书 §3.4（三态与 ≤400 字）/ §3.5（skill+load 重取入口与 no-such-skill 不静默退回）/
 *   §3.6（只记 usage 行、bodyHash=sha256 前 16 位、不落原始 sessionId）/ §5（skillCatalog 总开关）/
 *   §7.1（黑盒只走工具入口）。
 *
 * 本轮新角度（避开 iter-blackbox.test.mjs 的 8 条与 iter-r2/r3/r4/r5-blackbox 的既有断言）：
 * 1. 参数矩阵 A：{intent} / {intent,load} —— load 在**检索入口**同样强制重给，且不破坏后续复用；
 * 2. 参数矩阵 B：{skill} / {intent,skill} / {skill,load} —— 显式入口与检索入口共用同一注册表槽位
 *    （同一时刻两条路径的回执逐字相同），显式入口不得伪造检索元数据；
 * 3. intent 空串 / 纯空白（含全角空格）/ 4000 字的处置：拒绝 vs 正常降级（本轮走**无 skill**的检索路径）；
 * 4. 同一技能连续 3 次命中：第 2/3 次都是短回执、字数单调不涨（实测逐字相同）；
 * 5. usage 行字段完整性：三态行 / 未命中行各自该有与不该有的键、bodyHash 可复算、session 不泄漏原始 id；
 * 6. skillCatalog 运行中切换：立即回退 0.20.9 行为，回退期不刷新注册表（重开后仍按首给位置复用）；
 * 7. 错误分支不污染注册表：no-such-skill（含前缀式坏 slug）不记账、不占目录槽位、之后仍首次全文。
 *
 * Run: node kernel/tests/iter-r6-blackbox.test.mjs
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
const SLUG_NAME = 'PowerShell 脚本编码'
/** 正文里的长标记：全文回执必须含它，复用回执必须不含它。 */
const MARKER = `正文细节标记${'细'.repeat(300)}`
const NEW_MARKER = `新版正文标记${'新'.repeat(80)}`
/** 复用回执里能认出「正文整段」的句子（锚点标题不在其中）。 */
const BODY_LINE = '- 用 UTF-8 BOM 保存'
const FULL_BODY = bodyWith(MARKER)
/** 4000 字超长 intent（8 字 × 500）。 */
const LONG_INTENT = '超长意图压力测试'.repeat(500)

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r6-bb-')), '.exp')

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

const readUsageRows = (dataDir, toolName = 'engram_recall') => readUsageText(dataDir)
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line))
  .filter((row) => row.tool === toolName)

/** JSON 体量（复用回执 ≤400 字是计划书 §3.4 的硬判据）。 */
const jsonLength = (value) => JSON.stringify(value).length

/** bodyHash 判据（计划书 §3.6）：正文 sha256 前 16 位。 */
const bodyHashOf = (body) => createHash('sha256').update(String(body), 'utf8').digest('hex').slice(0, 16)
/** session 判据（计划书 §6.1）：8 位十六进制短哈希。 */
const isSessionHash = (value) => typeof value === 'string' && /^[0-9a-f]{8}$/u.test(value)
const isBodyHash = (value) => typeof value === 'string' && /^[0-9a-f]{16}$/u.test(value)

/**
 * 用工具入口造一个高确定技能：3 条同族样本（2 正 1 负，显式 taskId 让三条并存）→
 * engram_consolidate 沉淀 → engram_feedback(helped) ×3 养熟。然后返回假宿主会话与 exec。
 */
function seedWorld(config = {}) {
  const dataDir = newDataDir()
  const tools = createTools({ dataDir, autoBind: false, ...config })
  const record = toolOf(tools, 'engram_record')
  const consolidate = toolOf(tools, 'engram_consolidate')
  const feedback = toolOf(tools, 'engram_feedback')
  const samples = [
    { action: '保存为 UTF-8 BOM 并用 CRLF 换行', outcome: 'success' },
    { action: '用 BOM 编码保存 ps1，换行统一 CRLF', outcome: 'success' },
    { action: '直接 UTF-8 无 BOM 保存脚本', outcome: 'failed' },
  ]
  samples.forEach((sample, index) => {
    const out = record.execute({ ...sample, intent: INTENT, typeName: TYPE_NAME, taskId: `iter-r6-bb-seed-${index}` })
    assert.equal(out.action, 'added', `样本 ${index + 1} 必须独立成条（不要互相取代）`)
  })
  const made = consolidate.execute({ intent: INTENT, minSamples: 3, skillName: SLUG_NAME, body: FULL_BODY })
  assert.equal(made.action, 'created', '应当沉淀出技能')
  for (let index = 0; index < 3; index += 1) {
    const out = feedback.execute({ id: `skill:${made.slug}`, result: 'helped' })
    assert.equal(out.action, 'skill-feedback', '技能反馈应记到技能账本')
  }
  const sessionId = `iter-r6-bb-${randomUUID()}`
  // 假宿主：seq 是「下一条事件」，surface.nodes 是当前仍可见的事件 seq。
  // engram_recall 工具结果要落后一条提交，所以首给的 givenAt 就是调用当时的 session.seq。
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  return {
    dataDir,
    tools,
    recall: toolOf(tools, 'engram_recall'),
    attach: toolOf(tools, 'engram_skill_attach'),
    slug: made.slug,
    sessionId,
    session,
    exec: { agent: { id: sessionId, session } },
  }
}

/** 同库里的第二个会话（独立注册表槽位；宿主会话 id 不同）。 */
function secondSession(world, tag = 'second') {
  const sessionId = `iter-r6-bb-${tag}-${randomUUID()}`
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  return { sessionId, session, exec: { agent: { id: sessionId, session } } }
}

/** 模拟宿主把上一条工具结果落进日志：日志前进 2 格，旧结果所在 seq 仍在可见面。 */
const simulateHostAppend = (session, nodes = [20, 21]) => {
  session.seq = nodes[nodes.length - 1] + 1
  session.surface.nodes = [...nodes]
}

/** 断言一组 usage 行的 reused 序列（`undefined` 表示该行没有三态字段）。 */
const reusedSequence = (rows) => rows.map((row) => (Object.prototype.hasOwnProperty.call(row, 'reused') ? row.reused : undefined))

/* -------------------------------------------------------------------------- */
/* 1. 参数矩阵 A：{intent} 首给 → {intent} 复用 → {intent,load} 重给 → 再复用   */
/* -------------------------------------------------------------------------- */

await check('1 参数矩阵 A：{intent} / {intent,load} 的形态差异（load 在检索入口强制重给且不粘滞）', () => {
  const world = seedWorld()
  const first = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(first.mode, 'skill', '{intent} 命中高确定技能应是 skill 模式')
  assert.deepEqual(first.give, { state: 'first', reason: 'first' }, '本会话没给过 → first')
  assert.equal(first.intent, INTENT, '检索入口必须回显 intent')
  assert.ok(Array.isArray(first.candidates), '检索入口应带 candidates 数组')
  assert.equal(typeof first.skill.score, 'number', '检索命中的技能应带匹配分（区分显式入口）')
  assert.ok(first.skill.match && Array.isArray(first.skill.match.matchedTerms), '检索命中应带 matchedTerms 供自查')
  assert.equal(first.skill.body.trim(), FULL_BODY.trim(), '首给必须是完整正文')

  simulateHostAppend(world.session, [20, 21])
  const reuse = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(reuse.mode, 'skill-reuse', '前置：同会话同一技能的第二次应是复用（load 才是变量）')
  assert.ok(jsonLength(reuse) <= 400, `复用回执必须 ≤400 字，实际 ${jsonLength(reuse)}`)

  simulateHostAppend(world.session, [20, 21, 22, 23])
  const forced = world.recall.execute({ intent: INTENT, load: true }, world.exec)
  assert.equal(forced.mode, 'skill', '{intent,load} 必须给全文，不能返回复用回执')
  assert.deepEqual(forced.give, { state: 'regive', reason: 'load' }, '{intent,load} 的三态应是 regive/load')
  assert.equal(forced.skill.body.trim(), FULL_BODY.trim(), 'load 必须给完整正文')
  assert.ok(forced.skill.body.includes(MARKER), 'load 的正文必须含全量内容')
  assert.ok(jsonLength(forced) > 1000, `load 回执应是全文量级，实际 ${jsonLength(forced)} 字`)

  simulateHostAppend(world.session, [20, 21, 22, 23, 24, 25])
  const reuseAgain = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(reuseAgain.mode, 'skill-reuse', '一次 load 之后，普通调用应回到复用态（load 不粘滞）')
  assert.ok(jsonLength(reuseAgain) <= 400, `复归复用仍须 ≤400 字，实际 ${jsonLength(reuseAgain)}`)

  const rows = readUsageRows(world.dataDir)
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill-reuse', 'skill', 'skill-reuse'], 'usage 的 mode 序列应与回执形态一致')
  assert.deepEqual(reusedSequence(rows), ['first', 'reuse', 'regive', 'reuse'], 'usage 的三态序列应为 first/reuse/regive/reuse')
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'load', 'visible'], 'reuseReason 要写明复用/重给的判定原因')
})

/* -------------------------------------------------------------------------- */
/* 2. 参数矩阵 B：{skill} / {intent,skill} / {skill,load}                     */
/* -------------------------------------------------------------------------- */

await check('2 参数矩阵 B：两条入口共用同一注册表槽位；显式入口不伪造检索元数据', () => {
  const world = seedWorld()

  // 2a. 全新会话的 {skill} 首访：全文 + 空检索字段。
  const fresh = secondSession(world, 'skill-first')
  const viaSkill = world.recall.execute({ skill: world.slug }, fresh.exec)
  assert.equal(viaSkill.mode, 'skill', '{skill} 首访应是 skill 模式')
  assert.deepEqual(viaSkill.give, { state: 'first', reason: 'first' }, '新会话没给过 → first')
  assert.equal(viaSkill.intent, '', '没传 intent 时应回显空串（不能塞检索文本）')
  assert.deepEqual(viaSkill.candidates, [], '显式入口跳过检索，candidates 必须是空数组')
  assert.equal(viaSkill.skill.score, undefined, '显式入口不参与评分，不应出现 score')
  assert.equal(viaSkill.skill.match, undefined, '显式入口不检索，不应出现 match/matchedTerms')
  assert.equal(viaSkill.brief, undefined, '显式入口不走簇路由，不应出现 brief')
  assert.equal(viaSkill.cluster, undefined, '显式入口不走簇路由，不应出现 cluster')
  assert.equal(viaSkill.skill.body.trim(), FULL_BODY.trim(), '{skill} 首访必须是完整正文')

  // 2b. 同一会话：检索入口先给，随后两条入口都复用，且回执逐字相同。
  const sessionId = `iter-r6-bb-share-${randomUUID()}`
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  const exec = { agent: { id: sessionId, session } }
  const first = world.recall.execute({ intent: INTENT }, exec)
  assert.deepEqual(first.give, { state: 'first', reason: 'first' }, '前置：检索入口首给')
  simulateHostAppend(session, [20, 21])
  const reuseByIntent = world.recall.execute({ intent: INTENT }, exec)
  assert.equal(reuseByIntent.mode, 'skill-reuse', '前置：检索入口此时复用')
  simulateHostAppend(session, [20, 21, 22, 23])
  const reuseBySkill = world.recall.execute({ intent: '完全无关的意图 做红烧肉', skill: world.slug }, exec)
  assert.equal(reuseBySkill.mode, 'skill-reuse', '{intent,skill} 也必须走同一注册表槽位的三态（不是重新给全文）')
  assert.equal(
    JSON.stringify(reuseBySkill),
    JSON.stringify(reuseByIntent),
    '同一时刻两条入口的复用回执必须逐字相同（证明共用同一个槽位，而非两套账）',
  )
  assert.ok(jsonLength(reuseBySkill) <= 400, `复用回执必须 ≤400 字，实际 ${jsonLength(reuseBySkill)}`)
  assert.ok(!JSON.stringify(reuseBySkill).includes(MARKER), '复用回执不得含正文长标记')

  // 2c. {skill,load} 强制全文；之后 {skill} 回到复用。
  simulateHostAppend(session, [20, 21, 22, 23, 24, 25])
  const forced = world.recall.execute({ skill: world.slug, load: true }, exec)
  assert.equal(forced.mode, 'skill', '{skill,load} 必须给全文')
  assert.deepEqual(forced.give, { state: 'regive', reason: 'load' }, '{skill,load} 的三态应是 regive/load')
  assert.equal(forced.intent, '', '{skill,load} 没传 intent 时回显空串')
  assert.equal(forced.skill.body.trim(), FULL_BODY.trim(), '{skill,load} 必须给完整正文')
  simulateHostAppend(session, [20, 21, 22, 23, 24, 25, 26, 27])
  const reuseAgain = world.recall.execute({ skill: world.slug }, exec)
  assert.equal(reuseAgain.mode, 'skill-reuse', 'load 之后 {skill} 应回到复用态')
  assert.ok(jsonLength(reuseAgain) <= 400, `load 后的复用回执仍须 ≤400 字，实际 ${jsonLength(reuseAgain)}`)
  // load 重给了一次全文，reused.turn 记的应是「最后一次给全文」的回合（计划书 §3.4 的 reused:{turn,chars}），
  // 因此回合号 +1、正文长度不变；锚点与 slug 也不能漂移。
  assert.equal(reuseAgain.reused.turn, reuseByIntent.reused.turn + 1, 'load 重给全文后 reused.turn 应前进一格')
  assert.equal(reuseAgain.reused.chars, reuseByIntent.reused.chars, '正文没变，reused.chars 必须保持不变')
  assert.deepEqual(reuseAgain.anchors, reuseByIntent.anchors, '锚点不得因 load 而漂移')
  assert.equal(reuseAgain.skill, reuseByIntent.skill, '复用回执指向的技能不得漂移')
  assert.ok(reuseAgain.note.includes(`第 ${reuseAgain.reused.turn} 回合`), 'note 里的回合号必须与 reused.turn 一致')

  // 2d. 两条入口的 usage 行各自记下自己的 intent，模式序列可区分。
  const rows = readUsageRows(world.dataDir).filter((row) => row.intent === INTENT || row.intent === '完全无关的意图 做红烧肉' || row.intent === '')
  const shareRows = rows.filter((row) => row.skill === world.slug).slice(-5)
  assert.equal(shareRows.length, 5, `共用槽位应有 5 条行（first/reuse/reuse/regive/reuse），实际 ${shareRows.length}`)
  assert.deepEqual(shareRows.map((row) => row.mode), ['skill', 'skill-reuse', 'skill-reuse', 'skill', 'skill-reuse'], '共用槽位的五条行模式')
  assert.deepEqual(shareRows.map((row) => row.intent), [INTENT, INTENT, '完全无关的意图 做红烧肉', '', ''], 'usage.intent 必须原样记录调用方传入的 intent')
  assert.deepEqual(reusedSequence(shareRows), ['first', 'reuse', 'reuse', 'regive', 'reuse'], '共用槽位的三态序列（{intent,skill} 走的是 reuse）')
})

/* -------------------------------------------------------------------------- */
/* 3. intent 边界：空串 / 纯空白 / 4000 字（检索路径）                          */
/* -------------------------------------------------------------------------- */

await check('3 intent 边界：空串与纯空白被拒，4000 字降级为普通召回且不回显全量', () => {
  const world = seedWorld()

  for (const blank of ['', '   ', '\n\t \u3000 ']) {
    assert.throws(
      () => world.recall.execute({ intent: blank }, world.exec),
      (error) => /需要 intent/.test(error.message) && /skill/.test(error.message),
      `空白 intent ${JSON.stringify(blank)} 必须明确报错，不能静默召回`,
    )
  }
  const errorRows = readUsageRows(world.dataDir)
  assert.equal(errorRows.length, 3, `三次非法调用应各留 1 行失败账，实际 ${errorRows.length} 行`)
  for (const row of errorRows) {
    assert.equal(row.ok, false, '非法调用必须记 ok:false')
    assert.equal(typeof row.error, 'string', '失败行要带 error 文本')
    assert.ok(row.error.length <= 120, `error 文本应截断到 120 字以内，实际 ${row.error.length}`)
    for (const key of ['hit', 'reused', 'bodyHash', 'session', 'catalog']) {
      assert.equal(Object.prototype.hasOwnProperty.call(row, key), false, `失败行不应出现 ${key}（没命中就不该有三态/计量字段）`)
    }
  }

  const out = world.recall.execute({ intent: LONG_INTENT }, world.exec)
  assert.notEqual(out.mode, 'skill', '4000 字无关 intent 不应命中技能')
  assert.notEqual(out.mode, 'skill-reuse', '更不应给出复用回执')
  assert.equal(Object.prototype.hasOwnProperty.call(out, 'give'), false, '没命中技能就没有三态判定结果')
  assert.equal(Object.prototype.hasOwnProperty.call(out, 'reused'), false, '没命中技能就没有 reused 字段')
  assert.deepEqual(out.candidates, [], '无关超长 intent 应召回 0 条')
  assert.ok(jsonLength(out) < 2000, `超长 intent 不得被整段回显（回执 ${jsonLength(out)} 字）`)
  assert.ok(typeof out.intent === 'string' && out.intent.length < 1000, `回显的 intent 必须收敛，实际 ${out.intent.length}`)
  assert.ok(out.intent.startsWith('超长意图压力测试'), '收敛后的 intent 必须是原文前缀（不能串味）')
  assert.ok(out.intent.endsWith('…'), '收敛后的 intent 应带省略号表明被截断')

  const forced = world.recall.execute({ intent: LONG_INTENT, load: true }, world.exec)
  assert.notEqual(forced.mode, 'skill', 'load 只对命中技能生效，不改变普通召回结果')
  assert.equal(Object.prototype.hasOwnProperty.call(forced, 'give'), false, '未命中时 load 不应凭空造出三态字段')

  const rows = readUsageRows(world.dataDir)
  const longRows = rows.slice(3)
  assert.equal(longRows.length, 2, '两次超长调用应各留 1 行账')
  for (const row of longRows) {
    assert.equal(row.hit, false, '未命中行必须 hit:false')
    assert.equal(row.mode, 'evidence', '未命中走 evidence 模式')
    assert.ok(typeof row.intent === 'string' && row.intent.length <= 120, `usage.intent 应截断到 120 字内，实际 ${row.intent.length}`)
    for (const key of ['reused', 'bodyHash', 'session', 'catalog']) {
      assert.equal(Object.prototype.hasOwnProperty.call(row, key), false, `未命中行不应出现 ${key}`)
    }
  }
  assert.equal(readUsageText(world.dataDir).includes(LONG_INTENT), false, 'usage.jsonl 不得落 4000 字 intent 原文')
})

/* -------------------------------------------------------------------------- */
/* 4. 同一技能连续 3 次命中：第 2/3 次短回执且字数单调不涨                       */
/* -------------------------------------------------------------------------- */

await check('4 连续 3 次命中：第 2/3 次都是短回执，字数单调不涨且内容一致', () => {
  const world = seedWorld()
  const first = world.recall.execute({ intent: INTENT }, world.exec)
  assert.deepEqual(first.give, { state: 'first', reason: 'first' }, '前置：第 1 次首给全文')
  assert.equal(first.skill.body.trim(), FULL_BODY.trim(), '前置：第 1 次是完整正文')

  simulateHostAppend(world.session, [20, 21])
  const second = world.recall.execute({ intent: INTENT }, world.exec)
  simulateHostAppend(world.session, [20, 21, 22, 23])
  const third = world.recall.execute({ intent: INTENT }, world.exec)

  const lenSecond = jsonLength(second)
  const lenThird = jsonLength(third)
  assert.equal(second.mode, 'skill-reuse', '第 2 次应是复用短回执')
  assert.equal(third.mode, 'skill-reuse', '第 3 次应是复用短回执')
  assert.ok(lenSecond <= 400, `第 2 次复用回执必须 ≤400 字，实际 ${lenSecond}`)
  assert.ok(lenThird <= 400, `第 3 次复用回执必须 ≤400 字，实际 ${lenThird}`)
  assert.ok(lenThird <= lenSecond, `第 3 次字数不得比第 2 次多（单调不涨）：${lenSecond} → ${lenThird}`)
  assert.equal(JSON.stringify(third), JSON.stringify(second), '两次复用回执必须逐字一致（turn/chars/anchors 不随复用次数漂移）')
  assert.equal(second.reused.chars, FULL_BODY.length, `reused.chars 应记已给正文的原始长度 ${FULL_BODY.length}，实际 ${second.reused.chars}`)
  assert.equal(third.reused.chars, second.reused.chars, '连续复用的 reused.chars 必须稳定')
  assert.equal(third.reused.turn, second.reused.turn, '连续复用的 reused.turn 必须稳定（不随复用次数 +1）')
  assert.deepEqual(second.anchors, ['## 做法', '## 避免'], '回执必须带正文二级标题锚点原文')
  assert.deepEqual(third.anchors, second.anchors, '两次复用的锚点必须一致')
  assert.ok(!JSON.stringify(second).includes(MARKER), '第 2 次复用回执不得含正文长标记')
  assert.ok(!JSON.stringify(third).includes(MARKER), '第 3 次复用回执不得含正文长标记')
  assert.ok(!JSON.stringify(third).includes(BODY_LINE), '第 3 次复用回执不得含正文步骤')
  assert.ok(second.note.includes(`skill:'${world.slug}'`), '复用回执必须写明用哪个 slug 重取')
  assert.ok(second.note.includes('load:true'), '复用回执必须给 load:true 重取指引')
  assert.ok(second.reused.skillFile.endsWith('SKILL.md'), `reused.skillFile 应指向 SKILL.md：${second.reused.skillFile}`)

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 3, `三次命中应留 3 行账，实际 ${rows.length}`)
  assert.deepEqual(reusedSequence(rows), ['first', 'reuse', 'reuse'], 'usage 三态序列应为 first/reuse/reuse')
  assert.equal(rows[1].chars, lenSecond, '复用行的 chars 应等于回执长度')
  assert.equal(rows[2].chars, lenThird, '第 3 次复用行的 chars 应等于回执长度')
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 1], '目录条数不得因复用而重复计数')
  assert.equal(rows[0].chars > 1000, true, '首给行的 chars 应是全文量级')
})

/* -------------------------------------------------------------------------- */
/* 5. usage 行字段完整性：三态行 / 未命中行                                    */
/* -------------------------------------------------------------------------- */

await check('5 usage 字段完整性：三态行与未命中行各自的键集、bodyHash 可复算、不泄漏原始 sessionId', () => {
  const world = seedWorld()
  const first = world.recall.execute({ intent: INTENT }, world.exec)
  assert.deepEqual(first.give, { state: 'first', reason: 'first' })
  const bodyFirst = first.skill.body
  simulateHostAppend(world.session, [20, 21])
  const reuse = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(reuse.mode, 'skill-reuse', '前置：第 2 次复用')

  // 经工具入口改正文，再命中 → 重给全文（bodyHash 必须跟着变）。
  const attached = world.attach.execute({ slug: world.slug, body: bodyWith(NEW_MARKER) })
  assert.equal(attached.action, 'attached')
  assert.equal(attached.bodyUpdated, true, '正文应已更新')

  simulateHostAppend(world.session, [20, 21, 22, 23])
  const regive = world.recall.execute({ intent: INTENT }, world.exec)
  assert.deepEqual(regive.give, { state: 'regive', reason: 'body-changed' }, '正文变化后重给全文')
  const bodyRegive = regive.skill.body
  assert.ok(bodyRegive.includes(NEW_MARKER), '重给的应是新正文')

  const miss = world.recall.execute({ intent: '完全无关的意图 红烧肉菜谱 川菜' }, world.exec)
  assert.equal(miss.mode, 'evidence', '无关 intent 应走普通召回')
  assert.equal(Object.prototype.hasOwnProperty.call(miss, 'give'), false, '未命中技能不应有三态字段')

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 4, `本场景应只有 4 条 engram_recall 行（first/reuse/regive/miss），实际 ${rows.length}`)
  const [rowFirst, rowReuse, rowRegive, rowMiss] = rows

  // 三态行：共有字段必须齐全且形态正确。
  for (const [label, row] of [['首给', rowFirst], ['复用', rowReuse], ['重给', rowRegive]]) {
    assert.equal(row.hit, true, `${label}行必须 hit:true`)
    assert.equal(row.skill, world.slug, `${label}行必须记 skill slug`)
    assert.ok(['first', 'reuse', 'regive'].includes(row.reused), `${label}行 reused 只能是三态之一：${row.reused}`)
    assert.equal(isBodyHash(row.bodyHash), true, `${label}行 bodyHash 应是 16 位十六进制：${row.bodyHash}`)
    assert.equal(isSessionHash(row.session), true, `${label}行 session 应是 8 位十六进制短哈希：${row.session}`)
    assert.equal(row.catalog, true, `${label}行 catalog 应为 true`)
    assert.equal(row.catalogSize, 1, `${label}行 catalogSize 应为 1（本会话只命中 1 个技能）`)
    assert.ok(Number(row.chars) > 0, `${label}行必须有 chars`)
    assert.equal(typeof row.at, 'string', `${label}行必须有时间戳`)
  }
  assert.equal(rowReuse.reused, 'reuse', '复用行的 reused 必须是 reuse')
  assert.equal(rowRegive.reused, 'regive', '重给行的 reused 必须是 regive')

  // 回执形态差异要能在行上区分：复用行没有 candidates（短回执不给候选），全文行有。
  assert.equal(Object.prototype.hasOwnProperty.call(rowReuse, 'candidates'), false, '复用行不应带 candidates（短回执没有候选）')
  assert.equal(Object.prototype.hasOwnProperty.call(rowFirst, 'candidates'), true, '首给行应带 candidates 计数')
  assert.equal(Object.prototype.hasOwnProperty.call(rowRegive, 'candidates'), true, '重给行应带 candidates 计数')
  assert.ok(rowReuse.chars <= 400, `复用行 chars 应是短回执量级，实际 ${rowReuse.chars}`)
  assert.ok(rowFirst.chars > 1000, `首给行 chars 应是全文量级，实际 ${rowFirst.chars}`)

  // bodyHash 可复算（计划书 §3.6：正文 sha256 前 16 位）。
  assert.equal(rowFirst.bodyHash, bodyHashOf(bodyFirst), '首给行的 bodyHash 必须等于回执正文的 sha256 前 16 位')
  assert.equal(rowReuse.bodyHash, rowFirst.bodyHash, '正文未变时复用行必须沿用同一个 bodyHash')
  assert.equal(rowRegive.bodyHash, bodyHashOf(bodyRegive), '重给行的 bodyHash 必须等于新正文的 sha256 前 16 位')
  assert.notEqual(rowRegive.bodyHash, rowFirst.bodyHash, '正文变了 bodyHash 必须变')

  // session：同一会话三行一致；不落原始 id（连 9 位以上的前缀都不许出现）。
  assert.equal(rowReuse.session, rowFirst.session, '同一会话的 session 短哈希必须稳定')
  assert.equal(rowRegive.session, rowFirst.session, '同一会话的 session 短哈希必须稳定')
  assert.notEqual(rowFirst.session, world.sessionId.slice(0, 8), 'session 必须是哈希，不能是原始 sessionId 的截断')

  // 未命中行：不该有任何计量新键。
  assert.equal(rowMiss.hit, false, '未命中行 hit 必须是 false')
  assert.equal(rowMiss.mode, 'evidence', '未命中行走 evidence 模式')
  assert.equal(rowMiss.candidates, 0, '未命中行 candidates 应为 0')
  for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
    assert.equal(Object.prototype.hasOwnProperty.call(rowMiss, key), false, `未命中行不应出现 ${key}`)
  }

  // 另一个会话：session 短哈希必须不同（不能把两个会话混成一个桶）。
  const other = secondSession(world, 'usage-other')
  world.recall.execute({ skill: world.slug }, other.exec)
  const afterRows = readUsageRows(world.dataDir)
  assert.equal(afterRows.length, 5, '第二个会话的命中应新增 1 行')
  const rowOther = afterRows[4]
  assert.equal(isSessionHash(rowOther.session), true, '第二个会话的 session 也应是 8 位短哈希')
  assert.notEqual(rowOther.session, rowFirst.session, '不同会话必须得到不同 session 短哈希')
  assert.equal(Object.prototype.hasOwnProperty.call(rowOther, 'catalogSize'), true, '显式入口命中行也要有 catalogSize')

  // 全文件不泄漏原始 sessionId（两种形态都查）。
  const raw = readUsageText(world.dataDir)
  assert.equal(raw.includes(world.sessionId), false, 'usage.jsonl 不得落原始 sessionId')
  assert.equal(raw.includes(world.sessionId.slice(0, 12)), false, 'usage.jsonl 不得落原始 sessionId 的前 12 位')
  assert.equal(raw.includes(other.sessionId), false, 'usage.jsonl 不得落第二个会话的原始 sessionId')
  assert.equal(raw.includes('"sessionId"'), false, 'usage.jsonl 不得有 sessionId 字段')
})

/* -------------------------------------------------------------------------- */
/* 6. skillCatalog 运行中切换：立即回退，回退期不刷新注册表                     */
/* -------------------------------------------------------------------------- */

await check('6 skillCatalog 运行中切换：立即回退 0.20.9，重开后仍按首给位置复用', () => {
  const dataDir = newDataDir()
  // 宿主给的是同一个 config 对象：运行中改键必须对下一次调用立即生效（不重建工具实例）。
  const liveConfig = { dataDir, autoBind: false, skillCatalog: true }
  const tools = createTools(liveConfig)
  const record = toolOf(tools, 'engram_record')
  const consolidate = toolOf(tools, 'engram_consolidate')
  const feedback = toolOf(tools, 'engram_feedback')
  const samples = [
    { action: '保存为 UTF-8 BOM 并用 CRLF 换行', outcome: 'success' },
    { action: '用 BOM 编码保存 ps1，换行统一 CRLF', outcome: 'success' },
    { action: '直接 UTF-8 无 BOM 保存脚本', outcome: 'failed' },
  ]
  samples.forEach((sample, index) => {
    record.execute({ ...sample, intent: INTENT, typeName: TYPE_NAME, taskId: `iter-r6-bb-toggle-${index}` })
  })
  const made = consolidate.execute({ intent: INTENT, minSamples: 3, skillName: SLUG_NAME, body: FULL_BODY })
  for (let index = 0; index < 3; index += 1) feedback.execute({ id: `skill:${made.slug}`, result: 'helped' })

  const sessionId = `iter-r6-bb-toggle-${randomUUID()}`
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  const exec = { agent: { id: sessionId, session } }
  const recall = toolOf(tools, 'engram_recall')

  const onFirst = recall.execute({ intent: INTENT }, exec)
  assert.equal(onFirst.mode, 'skill', '开着：首次命中给全文')
  assert.deepEqual(onFirst.give, { state: 'first', reason: 'first' })
  const onRow = readUsageRows(dataDir).at(-1)
  assert.equal(onRow.reused, 'first', '开着时的首给应记 reused=first')
  assert.equal(onRow.catalog, true, '开着时首给行 catalog 应为 true')

  simulateHostAppend(session, [20, 21])
  liveConfig.skillCatalog = false
  const offFirst = recall.execute({ intent: INTENT }, exec)
  assert.equal(offFirst.mode, 'skill', '关掉总开关后命中只能给全文（0.20.9 行为）')
  assert.equal(Object.prototype.hasOwnProperty.call(offFirst, 'give'), false, '关掉后不应有三态判定结果')
  assert.equal(offFirst.skill.body.trim(), FULL_BODY.trim(), '关掉后必须给完整正文')
  assert.equal(Object.prototype.hasOwnProperty.call(offFirst, 'reused'), false, '关掉后回执不应出现 reused')

  simulateHostAppend(session, [20, 21, 22, 23])
  const offSecond = recall.execute({ intent: INTENT }, exec)
  assert.equal(offSecond.mode, 'skill', '关闭期内第二次命中仍是全文（不因「给过」而变短）')
  assert.equal(offSecond.skill.body.trim(), FULL_BODY.trim(), '关闭期内第二次仍给完整正文')
  assert.ok(jsonLength(offSecond) > 1000, `关闭期内回执应是全文量级，实际 ${jsonLength(offSecond)}`)

  liveConfig.skillCatalog = true
  simulateHostAppend(session, [20, 21, 22, 23, 24, 25])
  const onAgain = recall.execute({ intent: INTENT }, exec)
  assert.equal(onAgain.mode, 'skill-reuse', '重开后应立刻恢复复用态（注册表没被关闭期清空）')
  assert.ok(jsonLength(onAgain) <= 400, `重开后的复用回执必须 ≤400 字，实际 ${jsonLength(onAgain)}`)
  assert.equal(onAgain.reused.chars, FULL_BODY.length, '复用回执仍指向首给的正文长度')
  assert.ok(onAgain.reused.turn >= 1, '复用回执要带回合号')

  const rows = readUsageRows(dataDir)
  assert.equal(rows.length, 4, `本场景应只有 4 条 engram_recall 行，实际 ${rows.length}`)
  assert.deepEqual(reusedSequence(rows), ['first', undefined, undefined, 'reuse'], '关闭期两行不得出现三态字段，重开后恢复 reuse')
  for (const [index, row] of rows.entries()) {
    if (index === 1 || index === 2) {
      for (const key of ['bodyHash', 'session', 'catalog', 'catalogSize', 'reuseReason']) {
        assert.equal(Object.prototype.hasOwnProperty.call(row, key), false, `关闭期行不应出现 ${key}（退回 0.20.9 计量）`)
      }
      assert.equal(row.hit, true, '关闭期仍是命中行（只是不做三态记账）')
      assert.ok(Number(row.chars) > 1000, '关闭期行 chars 应是全文量级')
    }
  }
  assert.equal(isSessionHash(rows[3].session), true, '重开后的复用行必须记 session 短哈希')
  assert.equal(rows[3].catalog, true, '重开后的复用行 catalog 应为 true')
  assert.equal(rows[3].chars, jsonLength(onAgain), '复用行 chars 应等于回执长度')
})

/* -------------------------------------------------------------------------- */
/* 7. 错误分支不污染注册表                                                     */
/* -------------------------------------------------------------------------- */

await check('7 错误分支：no-such-skill（含前缀式坏 slug）不记账、不占槽位，之后仍首次全文', () => {
  const world = seedWorld()
  assert.equal(readUsageRows(world.dataDir).length, 0, '前置：本次会话还没有任何 engram_recall 行')

  const notFound = world.recall.execute({ skill: 'iter-r6-bb-no-such-skill' }, world.exec)
  assert.deepEqual(notFound, { error: 'no-such-skill', tried: 'iter-r6-bb-no-such-skill' }, '找不到技能要明确报错，不能静默退回普通召回')
  assert.equal(jsonLength(notFound) <= 200, true, `错误回执必须很小（不枚举可用技能），实际 ${jsonLength(notFound)} 字`)
  assert.equal(Object.prototype.hasOwnProperty.call(notFound, 'skills'), false, '错误回执不得列出可用技能')
  assert.equal(Object.prototype.hasOwnProperty.call(notFound, 'mode'), false, '错误回执不得假装有召回结果')

  // 前缀式坏 slug：不能误解析成真技能（也不许退回 intent 检索）。
  const prefixBad = world.recall.execute({ intent: INTENT, skill: `${world.slug}-x` }, world.exec)
  assert.equal(prefixBad.error, 'no-such-skill', '真 slug 加后缀的坏 slug 必须报 no-such-skill，不能模糊匹配')
  assert.equal(prefixBad.tried, `${world.slug}-x`, 'tried 必须原样回显调用方传的串')
  assert.equal(Object.prototype.hasOwnProperty.call(prefixBad, 'skill'), false, '错误回执不得带技能正文')

  assert.equal(readUsageRows(world.dataDir).length, 0, '两次错误都必须不记账（错误分支在查找阶段就返回）')
  assert.equal(readUsageText(world.dataDir).includes('no-such-skill'), false, '错误回执不得写进 usage.jsonl')

  // 错误之后正常调用：仍是首次全文，且目录里只有 1 条（错误没占槽位）。
  const afterError = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(afterError.mode, 'skill', '错误之后正常调用应命中技能')
  assert.deepEqual(afterError.give, { state: 'first', reason: 'first' }, '错误分支不得让注册表以为「已经给过」')
  assert.equal(afterError.skill.body.trim(), FULL_BODY.trim(), '错误之后仍必须首次给完整正文')

  simulateHostAppend(world.session, [20, 21])
  const second = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(second.mode, 'skill-reuse', '第二次正常调用应复用（注册表里只该有一条真条目）')
  assert.ok(jsonLength(second) <= 400, `复用回执必须 ≤400 字，实际 ${jsonLength(second)}`)

  const rows = readUsageRows(world.dataDir)
  assert.equal(rows.length, 2, `错误之后只应留 2 条命中行，实际 ${rows.length}`)
  assert.deepEqual(reusedSequence(rows), ['first', 'reuse'], '注册表槽位只被真条目占用：first → reuse')
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1], '目录条数应为 1（错误分支不占槽位）')
  assert.equal(rows.map((row) => row.skill).every((slug) => slug === world.slug), true, 'usage 里只能出现真技能 slug')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
