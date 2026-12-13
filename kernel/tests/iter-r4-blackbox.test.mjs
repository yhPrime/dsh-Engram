/**
 * 迭代 R4 · 黑盒（只走工具入口）：单会话技能目录 V2 的入口边界、三连击回执、
 * usage 记账一致性、配置热切换与错误分支隔离。
 *
 * 纪律：
 * - 只 import `kernel/engine.js` 的 `createTools`，不 import `kernel/skills.js` 内部函数；
 *   造数据全走 engram_record / engram_consolidate / engram_feedback，取正文只走 engram_recall。
 * - 会话是手搓的假会话（seq + surface.nodes + eventAt），模拟宿主可见面；真实宿主接受度属人工未验。
 *
 * 本轮新角度（相对 iter-blackbox 8 条、iter-r2-blackbox 6 条、iter-r3-blackbox 6 条）：
 * 1. 参数组合矩阵的**边界**：显式 skill 的两侧空白要裁掉、`skill:` 前缀等价、load 只认布尔 true
 *    （'true' / 1 不得强制全文）、{intent,skill,load} 三参数同时给时以显式技能 + load 为准；
 *    以及「检索入口带 score/matchedTerms、显式入口不带」的回执形态差异。
 * 2. intent 边界：空串/纯空白/全角空格/0/null/false 一律报错且不记账；4000 字 intent 命中技能时
 *    回执按**原文**回显（不截断），usage 只留 120 字且不落 4000 字原文；同长 intent 再命中复用。
 * 3. 同一技能连续 3 次命中（正文是 3 条 150 字超长二级标题，即已修缺陷的回归场景）：
 *    第 2/3 次都是 ≤400 字短回执、字数单调不涨、锚点 ≤60 字且无截断坏字符；
 *    随后压缩遮罩 → 第 4 次重给全文（reason=shadowed）→ 第 5 次回复用。
 * 4. usage 行与本轮回执**一一对应**：chars 精确等于回执 JSON 长度、reuseReason 覆盖
 *    first/visible/load/shadowed、同一技能 bodyHash 全程一致、不落正文/锚点/绝对路径/note；
 *    非命中行与失败行不带任何新键。
 * 5. skillCatalog 热切换：**关闭期**两次命中都全文且不记账（注册表保持空）→ 运行中开启后
 *    首次仍是 first（不能凭空复用）→ 第二次 reuse；再关又立刻回退；catalogSize 只数开启期命中。
 * 6. 错误分支不污染注册表：{intent,no-such} 必须报错而不是退回普通检索、重复 no-such 不写 usage 行、
 *    之后同会话仍按原条目复用（catalogSize 不被虚增）、新会话仍是 first；空白 skill 视为「没给」。
 *
 * 判据来源：计划书 §3.4（三态与 ≤400 字）/ §3.5（重取入口与 no-such-skill）/ §3.6（usage 计量）/
 * §5（skillCatalog 总开关）/ §7.1（黑盒：只走工具入口）。
 *
 * Run: node kernel/tests/iter-r4-blackbox.test.mjs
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
/* 公共搭建：临时库 + 假宿主会话 + 经工具沉淀高确定技能                         */
/* -------------------------------------------------------------------------- */

const INTENT_A = '写 PowerShell 脚本 ps1 编码，避免中文乱码'
const INTENT_B = '给研学课 PPT 插一页，深蓝配色'
const TYPE_A = '环境 / 部署'
const TYPE_B = '课件 / PPT'
/** 正文里的长标记：全文态必须含它，复用回执必须不含它。 */
const MARKER = `R4 正文细节标记${'细'.repeat(250)}`
/** 复用回执里能认出「正文整段」的句子（锚点标题不在其中）。 */
const BODY_LINE = '- 用 UTF-8 BOM 保存'
const FULL_BODY = bodyWith(MARKER)

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r4-bb-')), '.exp')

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

/** 3 条 150 字的超长二级标题：复用回执必须仍 ≤400 字、单条锚点 ≤60 字（已修缺陷的回归场景）。 */
const longAnchor = (char) => `## ${char.repeat(150)}`
const LONG_ANCHOR_BODY = [
  '# 何时用',
  '写 ps1 时。',
  '',
  longAnchor('甲'),
  BODY_LINE,
  MARKER,
  '',
  longAnchor('乙'),
  '- 第二个步骤',
  '',
  longAnchor('丙'),
  '- 第三个步骤',
  '',
].join('\n')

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

const recallRows = (dataDir) => readUsageRows(dataDir).filter((row) => row.tool === 'engram_recall')
const hitRows = (dataDir) => recallRows(dataDir).filter((row) => row.hit === true)
const failedRows = (dataDir) => recallRows(dataDir).filter((row) => row.ok === false)
const jsonLength = (value) => JSON.stringify(value).length
const sha16 = (text) => createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16)

/** 用工具入口沉淀一个高确定技能：3 条同族样本（2 正 1 负，显式 taskId）→ 沉淀 → helped ×3。 */
function seedSkill(tools, options) {
  const tag = randomUUID().slice(0, 8)
  const record = toolOf(tools, 'engram_record')
  const consolidate = toolOf(tools, 'engram_consolidate')
  const feedback = toolOf(tools, 'engram_feedback')
  const samples = [
    { action: `保存为 UTF-8 BOM 并用 CRLF 换行（${tag}）`, outcome: 'success' },
    { action: `用 BOM 编码保存 ps1，换行统一 CRLF（${tag}）`, outcome: 'success' },
    { action: `直接 UTF-8 无 BOM 保存脚本（${tag}）`, outcome: 'failed' },
  ]
  samples.forEach((sample, index) => {
    const out = record.execute({
      ...sample,
      intent: options.intent,
      typeName: options.typeName,
      taskId: `iter-r4-bb-seed-${tag}-${index}`,
    })
    assert.equal(out.action, 'added', `样本 ${index + 1} 必须独立成条（不要互相取代）`)
  })
  const made = consolidate.execute({
    intent: options.intent,
    minSamples: 3,
    skillName: options.skillName,
    body: options.body,
  })
  assert.equal(made.action, 'created', '应当沉淀出技能')
  for (let index = 0; index < 3; index += 1) {
    const out = feedback.execute({ id: `skill:${made.slug}`, result: 'helped' })
    assert.equal(out.action, 'skill-feedback', '技能反馈应记到技能账本')
    assert.equal(out.slug, made.slug)
  }
  return { slug: made.slug, body: options.body, intent: options.intent }
}

function makeWorld(config = {}) {
  const dataDir = newDataDir()
  const tools = createTools({ dataDir, autoBind: false, ...config })
  const skill = seedSkill(tools, {
    intent: INTENT_A,
    typeName: TYPE_A,
    skillName: 'PowerShell 脚本编码 R4',
    body: FULL_BODY,
  })
  return { dataDir, tools, recall: toolOf(tools, 'engram_recall'), skill }
}

/** 假宿主会话：seq + surface.nodes（可见面）+ eventAt。 */
function newHost(label) {
  const sessionId = `iter-r4-bb-${label}-${randomUUID()}`
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  return { sessionId, session, exec: { agent: { id: sessionId, session } } }
}

/** 模拟宿主把上一条工具结果落进日志：日志前进，给定 seq 仍在可见面。 */
const simulateHostAppend = (host, nodes) => {
  host.session.seq = nodes[nodes.length - 1] + 1
  host.session.surface.nodes = [...nodes]
}

/* -------------------------------------------------------------------------- */
/* 1. 参数组合矩阵的边界（裁剪 / 前缀 / load 类型 / 三参数 / 回执形态差异）      */
/* -------------------------------------------------------------------------- */

await check('1 参数组合边界：空白裁剪、skill: 前缀、load 只认布尔 true、{intent,skill,load} 三参数、显式/检索回执差异', () => {
  const world = makeWorld()
  const host = newHost('matrix')
  const unrelated = '做红烧肉：选五花肉、炒糖色、慢炖收汁'

  // A. {intent, skill}：skill 两侧空白裁掉；intent 只回显、不参与检索；候选必须为空。
  const a1 = world.recall.execute({ intent: unrelated, skill: `  ${world.skill.slug}  ` }, host.exec)
  assert.equal(a1.mode, 'skill', '带空白的显式 skill 必须能取到（两端空白要裁掉）')
  assert.equal(a1.skill.id, world.skill.slug)
  assert.equal(a1.intent, unrelated, 'intent 原样回显')
  assert.deepEqual(a1.candidates, [], '显式入口不做检索：candidates 必须为空')
  assert.equal(a1.cluster, undefined, '显式入口不应出现簇路由')
  assert.deepEqual(a1.give, { state: 'first', reason: 'first' }, '本会话没给过 → first')
  assert.ok(a1.skill.body.includes(MARKER), '首给必须是完整正文')
  assert.equal(a1.skill.bodyTruncated, undefined, '首给不应截断')
  assert.equal(a1.skill.score, undefined, '显式入口没有检索评分，不应出现 score')
  assert.equal(a1.skill.match, undefined, '显式入口没有命中词自查，不应出现 match')
  simulateHostAppend(host, [20, 21])

  // B. {skill} 带 skill: 前缀：与裸 slug 等价，走复用。
  const b1 = world.recall.execute({ skill: `skill:${world.skill.slug}` }, host.exec)
  assert.equal(b1.mode, 'skill-reuse', 'skill: 前缀与裸 slug 应等价（已给过 → 复用）')
  assert.equal(b1.skill, world.skill.slug, '复用回执的 skill 是裸 slug')
  assert.ok(jsonLength(b1) <= 400, `复用回执必须 ≤400 字，实际 ${jsonLength(b1)}`)
  assert.ok(!JSON.stringify(b1).includes(MARKER), '复用回执不得含正文长标记')

  // C. load 只认布尔 true：字符串 'true' / 数字 1 都不得强制全文。
  const c1 = world.recall.execute({ skill: world.skill.slug, load: 'true' }, host.exec)
  assert.equal(c1.mode, 'skill-reuse', "load:'true'（字符串）不是布尔 true，不得强制全文")
  assert.equal(c1.give, undefined, '复用回执不带 give')
  const c2 = world.recall.execute({ skill: world.skill.slug, load: 1 }, host.exec)
  assert.equal(c2.mode, 'skill-reuse', 'load:1（数字）不是布尔 true，不得强制全文')
  assert.deepEqual(c2.anchors, b1.anchors, '复用回执锚点必须保持不变')
  assert.equal(c2.reused.chars, b1.reused.chars, '复用回执的已给字数必须一致')

  // D. {intent, skill, load:true}：三参数同时给 → 显式技能 + load 生效（全文重给）。
  const d1 = world.recall.execute({ intent: unrelated, skill: world.skill.slug, load: true }, host.exec)
  assert.equal(d1.mode, 'skill', '{intent,skill,load} 必须给全文')
  assert.equal(d1.skill.id, world.skill.slug)
  assert.equal(d1.intent, unrelated)
  assert.deepEqual(d1.give, { state: 'regive', reason: 'load' }, '给过 + load:true → regive/load')
  assert.ok(d1.skill.body.includes(MARKER), '重给必须是完整正文')
  simulateHostAppend(host, [20, 21, 22, 23])

  // E. 重给之后 {intent, load:'true'}：字符串 load 仍不得强制全文，应回到复用。
  const e1 = world.recall.execute({ intent: INTENT_A, load: 'true' }, host.exec)
  assert.equal(e1.mode, 'skill-reuse', "重给后 load:'true' 不得再强制全文")
  assert.equal(e1.give, undefined)
  assert.ok(jsonLength(e1) <= 400)

  // F. 只给 load:true（无 intent 无 skill）：load 不能代替入口，必须明确报错。
  assert.throws(
    () => world.recall.execute({ load: true }, host.exec),
    (error) => /需要 intent/.test(error.message) && /skill/.test(error.message),
    'load:true 单独调用必须报「需要 intent（或用 skill 直接取某个技能）」',
  )

  // G. 检索入口的形态差异：{intent} 命中带检索评分与命中词，显式入口没有。
  const hostP = newHost('matrix-intent')
  const p1 = world.recall.execute({ intent: INTENT_A }, hostP.exec)
  assert.equal(p1.mode, 'skill')
  assert.equal(typeof p1.skill.score, 'number', '检索入口应保留检索评分 score')
  assert.ok(Array.isArray(p1.skill.match.matchedTerms), '检索入口应保留 matchedTerms 供错配自查')
  assert.ok(Array.isArray(p1.candidates), '检索入口应带 candidates 字段（技能与经验候选并列）')
  assert.deepEqual(p1.give, { state: 'first', reason: 'first' })
})

/* -------------------------------------------------------------------------- */
/* 2. intent 边界：空值报错不记账；4000 字命中时回执原文回显、usage 只留 120 字 */
/* -------------------------------------------------------------------------- */

await check('2 intent 边界：空串/纯空白/0/null/false 报错；4000 字命中回执原文回显且 usage 截 120 字、再命中复用', () => {
  const world = makeWorld()
  const host = newHost('intent-edge')

  for (const [label, value] of [
    ['空串', ''],
    ['纯空白', '   \t\n  '],
    ['全角空格', '\u3000\u3000\u3000'],
    ['数字 0', 0],
    ['null', null],
    ['布尔 false', false],
  ]) {
    assert.throws(
      () => world.recall.execute({ intent: value }, host.exec),
      (error) => /需要 intent/.test(error.message) && /skill/.test(error.message),
      `${label} intent 必须报「需要 intent（或用 skill 直接取某个技能）」`,
    )
  }
  const rejected = failedRows(world.dataDir)
  assert.equal(rejected.length, 6, `6 次被拒绝的调用应各留 1 行 ok:false 痕迹，实际 ${rejected.length}`)
  for (const row of rejected) {
    assert.match(String(row.error), /需要 intent/, '失败行要写清错误原因')
    for (const key of ['hit', 'reused', 'session', 'bodyHash', 'catalog']) {
      assert.equal(row[key], undefined, `失败行不得带命中字段 ${key}`)
    }
  }
  assert.equal(hitRows(world.dataDir).length, 0, '空 intent 不得虚增命中')

  // 4000 字 intent（长度卡在边界）：命中高确定技能，回执按原文回显，不静默截断。
  const longIntent = `${INTENT_A}${'补充细节'.repeat(2000)}`.slice(0, 4000)
  assert.equal(longIntent.length, 4000, '前置：intent 必须正好 4000 字')
  assert.ok(longIntent.startsWith(INTENT_A), '前置：关键词在最前面')
  const long = world.recall.execute({ intent: longIntent }, host.exec)
  assert.equal(long.mode, 'skill', '4000 字 intent 命中技能时应走 skill 模式')
  assert.deepEqual(long.give, { state: 'first', reason: 'first' }, '首次命中 → first')
  assert.equal(long.intent, longIntent, '命中技能时回执 intent 必须按原文回显（否则模型对不上自己问的）')
  assert.ok(long.skill.body.includes(MARKER), '首给正文必须完整')
  const longRow = hitRows(world.dataDir).at(-1)
  assert.equal(longRow.reused, 'first')
  assert.equal(longRow.intent.length, 120, `usage 里的 intent 必须收敛到 120 字，实际 ${longRow.intent.length}`)
  assert.ok(!readUsageText(world.dataDir).includes(longIntent), 'usage.jsonl 不得落 4000 字 intent 原文')

  simulateHostAppend(host, [20, 21])
  const again = world.recall.execute({ intent: longIntent }, host.exec)
  assert.equal(again.mode, 'skill-reuse', '同一 4000 字 intent 再命中同一技能应走复用')
  assert.ok(jsonLength(again) <= 400, `超长 intent 的复用回执也必须 ≤400 字，实际 ${jsonLength(again)}`)
  assert.ok(!JSON.stringify(again).includes('补充细节'.repeat(3)), '复用回执不得回灌超长 intent 文本')
})

/* -------------------------------------------------------------------------- */
/* 3. 连续 3 次命中（超长二级标题正文）+ 压缩遮罩后重给 + 再复用               */
/* -------------------------------------------------------------------------- */

await check('3 三连击（3 条 150 字超长标题）：第 2/3 次 ≤400 且字数不涨、锚点 ≤60；压缩后重给全文、再命中回复用', () => {
  const dataDir = newDataDir()
  const tools = createTools({ dataDir, autoBind: false })
  const recall = toolOf(tools, 'engram_recall')
  const seeded = seedSkill(tools, {
    intent: INTENT_A,
    typeName: TYPE_A,
    skillName: '长锚点 PowerShell R4',
    body: LONG_ANCHOR_BODY,
  })
  const host = newHost('three-hit')

  const first = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(first.mode, 'skill')
  assert.ok(jsonLength(first) > 400, '首给全文必须明显超过 400 字')
  simulateHostAppend(host, [20, 21])

  const second = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(second.mode, 'skill-reuse', '第 2 次应命中复用态')
  assert.ok(jsonLength(second) <= 400, `第 2 次短回执必须 ≤400 字，实际 ${jsonLength(second)}`)
  assert.equal(second.anchors.length, 3, '超长标题也必须保留 3 条锚点（条数优先）')
  for (const anchor of second.anchors) {
    assert.ok(anchor.startsWith('## '), `锚点必须带二级标题前缀：${anchor}`)
    assert.ok(anchor.length <= 60, `单条锚点必须收敛到 ≤60 字，实际 ${anchor.length}`)
    assert.ok(anchor.endsWith('…'), '超长锚点必须显式截断（以省略号结尾）')
    assert.ok(!anchor.includes('\n') && !anchor.includes('\r'), '锚点必须是单行')
  }
  assert.ok(!JSON.stringify(second).includes(MARKER), '复用回执不得含正文长标记')
  assert.ok(!JSON.stringify(second).includes(BODY_LINE), '复用回执不得含正文步骤')
  assert.ok(second.note.includes('load:true'), '复用回执必须保留 load:true 重取指引')
  assert.ok(second.note.includes(seeded.slug), '复用回执必须写明重取用的 slug')

  // 第 3 次：同一入口连续命中；字数单调不涨，锚点/已给字数/回合不变。
  const third = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(third.mode, 'skill-reuse', '第 3 次仍应命中复用态')
  assert.ok(jsonLength(third) <= 400, `第 3 次短回执必须 ≤400 字，实际 ${jsonLength(third)}`)
  assert.ok(jsonLength(third) <= jsonLength(second), `字数必须单调不涨：第 3 次 ${jsonLength(third)} ≤ 第 2 次 ${jsonLength(second)}`)
  assert.deepEqual(third.anchors, second.anchors, '第 2/3 次锚点必须一致')
  assert.equal(third.reused.turn, second.reused.turn, '同一给全文回合内 turn 不得变化')
  assert.equal(third.reused.chars, second.reused.chars, '已给字数不得变化')
  assert.equal(third.reused.skillFile, second.reused.skillFile, 'skillFile 不得变化')
  assert.ok(!JSON.stringify(second).includes('\ufffd') && !JSON.stringify(third).includes('\ufffd'), '回执不得出现截断坏字符 U+FFFD')

  // 压缩遮罩：把首给结果所在 seq 移出可见面（日志里仍在）→ 第 4 次必须重给全文。
  host.session.surface.nodes = host.session.surface.nodes.filter((seq) => seq !== 20)
  const regiven = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(regiven.mode, 'skill', '被压缩遮罩后必须重给全文')
  assert.deepEqual(regiven.give, { state: 'regive', reason: 'shadowed' }, '遮罩重给理由必须是 shadowed')
  assert.ok(regiven.skill.body.includes(MARKER), '重给必须是完整正文')
  assert.ok(String(regiven.regiveNote).includes('压缩'), '遮罩重给必须提示上文版本可能已被压缩')
  simulateHostAppend(host, [20, 21, 22, 23, 24, 25])

  // 第 5 次：刚重给过且可见 → 回到复用。
  const afterShadow = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(afterShadow.mode, 'skill-reuse', '遮罩重给之后再命中应回到复用')
  assert.ok(jsonLength(afterShadow) <= 400)

  const rows = hitRows(dataDir)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse', 'regive', 'reuse'], '五连击必须按 first→reuse→reuse→regive→reuse 记账')
  assert.deepEqual(
    rows.map((row) => row.reuseReason),
    ['first', 'visible', 'visible', 'shadowed', 'visible'],
    'reuseReason 必须与三态判定一致',
  )
  assert.ok(rows.slice(1, 3).every((row) => row.chars <= 400), '复用行 chars 必须 ≤400')
  assert.ok(rows[0].chars > 400 && rows[3].chars > 400, '首给/重给行 chars 必须 >400')
})

/* -------------------------------------------------------------------------- */
/* 4. usage 行与本轮回执一一对应 + 不泄漏正文/锚点/路径 + 非命中/失败行豁免     */
/* -------------------------------------------------------------------------- */

await check('4 usage：chars 精确等于回执长度、reuseReason 覆盖四态、bodyHash 全程一致、不落正文/锚点/路径，豁免非命中与失败行', () => {
  const world = makeWorld()
  const hostS = newHost('usage-s')
  const timeline = []
  const record = (out, label) => {
    timeline.push({ out, label })
    return out
  }

  record(world.recall.execute({ intent: INTENT_A }, hostS.exec), 'first')
  simulateHostAppend(hostS, [20, 21])
  record(world.recall.execute({ intent: INTENT_A }, hostS.exec), 'reuse')
  simulateHostAppend(hostS, [20, 21, 22, 23])
  record(world.recall.execute({ intent: INTENT_A, load: true }, hostS.exec), 'regive-load')
  simulateHostAppend(hostS, [20, 21, 22, 23, 24, 25])
  // 压缩遮罩「最近一次给全文」的 seq（load 重给发生在 seq=24）→ shadowed 重给；随后再命中回复用。
  hostS.session.surface.nodes = hostS.session.surface.nodes.filter((seq) => seq !== 24)
  record(world.recall.execute({ intent: INTENT_A }, hostS.exec), 'regive-shadowed')
  simulateHostAppend(hostS, [20, 21, 22, 23, 24, 25, 26, 27])
  record(world.recall.execute({ intent: INTENT_A }, hostS.exec), 'reuse-after-shadow')

  // 第二个宿主会话：同库同技能，仍是它自己的 first（会话短哈希必须可区分）。
  const hostT = newHost('usage-t')
  record(world.recall.execute({ skill: world.skill.slug }, hostT.exec), 'other-session-first')

  // 普通检索（未命中技能）行与失败行：不得带任何 V2 新键。
  const hostU = newHost('usage-u')
  const normal = world.recall.execute({ intent: '做红烧肉：选五花肉、炒糖色、慢炖收汁' }, hostU.exec)
  assert.equal(normal.error, undefined, '无关 intent 的普通检索不能报错')
  assert.equal(normal.skill, undefined, '无关 intent 不应命中技能')
  assert.throws(() => world.recall.execute({ intent: '' }, hostU.exec), /需要 intent/)

  const allRows = recallRows(world.dataDir)
  assert.equal(allRows.length, 8, `本场景应有 8 条 engram_recall 行（6 命中 + 1 非命中 + 1 失败），实际 ${allRows.length}`)
  const six = allRows.slice(0, 6)
  const expectedBodies = timeline.map((item) => item.out.skill && typeof item.out.skill === 'object' ? item.out.skill.body : '')
  const expectedHash = sha16(expectedBodies[0])
  for (const [index, row] of six.entries()) {
    assert.equal(row.hit, true, `第 ${index + 1} 条必须是命中行`)
    assert.match(row.session, /^[0-9a-f]{8}$/, `session 必须是 8 位小写十六进制：${row.session}`)
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/, `bodyHash 必须是 16 位小写十六进制：${row.bodyHash}`)
    assert.equal(row.bodyHash, expectedHash, '同一技能同一正文的 bodyHash 必须全程一致')
    assert.equal(row.catalog, true, '目录开启时命中行必须记 catalog:true')
    assert.equal(row.catalogSize, 1, '本会话只命中一个技能，catalogSize 必须是 1')
    assert.equal(
      row.chars,
      jsonLength(timeline[index].out),
      `usage.chars 必须精确等于本次回执 JSON 长度：行 ${row.chars} vs 回执 ${jsonLength(timeline[index].out)}（${timeline[index].label}）`,
    )
  }
  assert.deepEqual(
    six.map((row) => row.reused),
    ['first', 'reuse', 'regive', 'regive', 'reuse', 'first'],
    '三态必须与调用顺序一一对应',
  )
  assert.deepEqual(
    six.map((row) => row.reuseReason),
    ['first', 'visible', 'load', 'shadowed', 'visible', 'first'],
    'reuseReason 必须精确映射三态原因',
  )
  assert.ok(six[1].chars <= 400 && six[4].chars <= 400, '复用行 chars 必须 ≤400')
  assert.ok(six[0].chars > 400 && six[2].chars > 400 && six[3].chars > 400, '首给/重给行 chars 必须 >400')
  assert.equal(six[0].intent, INTENT_A, '命中行 intent 应保留（120 字内）原文')
  assert.equal(six[1].session, six[0].session, '同一会话的短哈希必须稳定')
  assert.equal(six[4].session, six[0].session, '同一会话的短哈希必须稳定')
  assert.notEqual(six[5].session, six[0].session, '不同会话的短哈希必须可区分')
  assert.notEqual(six[5].session, hostS.sessionId)

  const normalRow = allRows[6]
  assert.equal(normalRow.hit, false, '普通检索未命中 → hit:false')
  for (const key of ['session', 'bodyHash', 'reused', 'reuseReason', 'catalog', 'catalogSize']) {
    assert.equal(normalRow[key], undefined, `非命中行不得带 V2 新键 ${key}`)
  }

  const failedRow = allRows[7]
  assert.equal(failedRow.ok, false, '失败调用必须留 ok:false 痕迹')
  assert.match(String(failedRow.error), /需要 intent/)
  for (const key of ['hit', 'session', 'bodyHash', 'reused', 'reuseReason', 'catalog', 'catalogSize']) {
    assert.equal(failedRow[key], undefined, `失败行不得带命中字段 ${key}`)
  }

  // 泄漏面：usage.jsonl 只记结论性字段，不落正文/锚点/skillFile 路径/note。
  const raw = readUsageText(world.dataDir)
  for (const [label, needle] of [
    ['正文长标记', MARKER],
    ['正文步骤', BODY_LINE],
    ['数据目录绝对路径', world.dataDir],
    ['SKILL.md 路径', 'SKILL.md'],
    ['锚点', '## 做法'],
    ['anchors 字段', '"anchors"'],
    ['note 字段', '"note"'],
  ]) {
    assert.ok(!raw.includes(needle), `usage.jsonl 不得泄漏${label}`)
  }
  assert.ok(!raw.includes(hostS.sessionId), 'usage.jsonl 不得落会话 S 的原始 sessionId')
  assert.ok(!raw.includes(hostT.sessionId), 'usage.jsonl 不得落会话 T 的原始 sessionId')
  assert.ok(!raw.includes('"sessionId"'), 'usage.jsonl 不得有 sessionId 字段')
})

/* -------------------------------------------------------------------------- */
/* 5. 运行中热切换 skillCatalog：关闭期不记账，开启后首次仍是 first              */
/* -------------------------------------------------------------------------- */

await check('5 热切换：关闭期两次全文且不记账（注册表空）→ 开启后首次 first、第二次 reuse；再关立即回退；catalogSize 只数开启期命中', () => {
  const dataDir = newDataDir()
  const config = { dataDir, autoBind: false, skillCatalog: false }
  const tools = createTools(config)
  const recall = toolOf(tools, 'engram_recall')
  const world = { dataDir }
  const skillA = seedSkill(tools, {
    intent: INTENT_A,
    typeName: TYPE_A,
    skillName: '热切换 PowerShell R4',
    body: FULL_BODY,
  })
  const skillB = seedSkill(tools, {
    intent: INTENT_B,
    typeName: TYPE_B,
    skillName: '热切换 PPT R4',
    body: bodyWith(`R4 另一技能正文${'粗'.repeat(250)}`),
  })
  const host = newHost('switch')

  // 关闭期：两次都全文、无 give、usage 不带任何新键。
  const offA = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(offA.mode, 'skill', 'skillCatalog=false 时仍按普通技能命中给全文')
  assert.equal(offA.give, undefined, '关闭时不得出现三态判定结果')
  assert.ok(offA.skill.body.includes(MARKER), '关闭时必须给完整正文')
  const offB = recall.execute({ skill: skillB.slug }, host.exec)
  assert.equal(offB.mode, 'skill')
  assert.equal(offB.give, undefined)
  for (const row of recallRows(world.dataDir).slice(0, 2)) {
    for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
      assert.equal(row[key], undefined, `skillCatalog=false 时 usage 不应出现 ${key}`)
    }
  }

  // 运行中开启：关闭期没记过账 → 第一次必须仍是 first（不能凭空复用）。
  config.skillCatalog = true
  const onA1 = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(onA1.mode, 'skill', '开启后第一次应是给全文')
  assert.deepEqual(onA1.give, { state: 'first', reason: 'first' }, '关闭期不记账，开启后第一次必须是 first')
  assert.ok(onA1.skill.body.includes(MARKER))
  const onB1 = recall.execute({ skill: skillB.slug }, host.exec)
  assert.deepEqual(onB1.give, { state: 'first', reason: 'first' }, '第二个技能开启后第一次也是 first')

  const onRows = hitRows(world.dataDir).slice(2)
  assert.deepEqual(onRows.map((row) => row.reused), ['first', 'first'], '开启后的两行都应是 first')
  assert.deepEqual(onRows.map((row) => row.catalogSize), [1, 2], 'catalogSize 只数开启期命中（1 → 2）')

  // 开启期第二次命中 → 复用。
  simulateHostAppend(host, [20, 21])
  const onA2 = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(onA2.mode, 'skill-reuse', '开启期第二次命中应走复用')
  assert.ok(jsonLength(onA2) <= 400)

  // 再关：下一次立即回退全文，且不记新键。
  config.skillCatalog = false
  const offAgain = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(offAgain.mode, 'skill', '再次关闭后下一次立即给全文')
  assert.equal(offAgain.give, undefined)
  const offAgainRow = recallRows(world.dataDir).at(-1)
  for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
    assert.equal(offAgainRow[key], undefined, `再次关闭后 usage 不应出现 ${key}`)
  }

  // 再开：注册表仍在（纯内存），复用立即恢复；目录只数两条已命中。
  config.skillCatalog = true
  simulateHostAppend(host, [20, 21, 22, 23])
  const back = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(back.mode, 'skill-reuse', '重新开启后复用应立即恢复（注册表未被关闭清除）')
  assert.ok(jsonLength(back) <= 400)
  const backRow = hitRows(world.dataDir).at(-1)
  assert.equal(backRow.catalog, true)
  assert.equal(backRow.catalogSize, 2, '重新开启后 catalogSize 仍应是两条已命中技能')
})

/* -------------------------------------------------------------------------- */
/* 6. 错误分支不污染注册表                                                     */
/* -------------------------------------------------------------------------- */

await check('6 错误分支不污染注册表：{intent,no-such} 不退回检索、no-such 不写行、同会话仍复用、新会话仍 first', () => {
  const world = makeWorld()
  const host = newHost('error')
  const first = world.recall.execute({ intent: INTENT_A }, host.exec)
  assert.deepEqual(first.give, { state: 'first', reason: 'first' })
  simulateHostAppend(host, [20, 21])

  // A. {intent, skill} 里 skill 不存在：必须报 no-such-skill，不能退回 intent 检索。
  const combo = world.recall.execute({ intent: INTENT_A, skill: 'r4-bb-no-such' }, host.exec)
  assert.deepEqual(combo, { error: 'no-such-skill', tried: 'r4-bb-no-such' }, '显式 skill 不存在时必须明确报错，不退回普通检索')
  assert.equal(recallRows(world.dataDir).length, 1, 'no-such-skill 在查找阶段返回，不得写 usage 行')

  // B. 连续重复 no-such + 两端空白的 no-such：仍不写行，tried 回显裁剪后的值。
  for (let index = 0; index < 3; index += 1) {
    assert.deepEqual(world.recall.execute({ skill: 'r4-bb-no-such' }, host.exec), { error: 'no-such-skill', tried: 'r4-bb-no-such' })
  }
  assert.deepEqual(
    world.recall.execute({ skill: '   r4-bb-no-such   ' }, host.exec),
    { error: 'no-such-skill', tried: 'r4-bb-no-such' },
    'tried 应回显裁剪后的值（模型能看清实际查找键）',
  )
  assert.equal(recallRows(world.dataDir).length, 1, '重复 no-such 不得写任何 usage 行')

  // C. 纯空白 skill 视为「没给」：带无关 intent 时退回普通检索，不产生 no-such-skill。
  const blank = world.recall.execute({ skill: '   ', intent: '做红烧肉：选五花肉、炒糖色、慢炖收汁' }, host.exec)
  assert.equal(blank.error, undefined, '空白 skill 不是合法查找键，不能报 no-such-skill')
  assert.equal(blank.skill, undefined, '无关 intent 不应命中技能')
  assert.equal(recallRows(world.dataDir).length, 2, '空白 skill 退回普通检索后应记一条普通召回行')

  // D. 错误之后同会话再命中：原条目仍在，必须还是复用；catalogSize 未被错误分支虚增。
  simulateHostAppend(host, [20, 21, 22, 23])
  const afterErrors = world.recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(afterErrors.mode, 'skill-reuse', 'no-such 之后已给过的技能仍应是复用')
  assert.ok(jsonLength(afterErrors) <= 400)
  const afterRow = hitRows(world.dataDir).at(-1)
  assert.equal(afterRow.catalogSize, 1, '错误分支不得让 catalogSize 虚增')
  assert.equal(recallRows(world.dataDir).filter((row) => row.tool === 'engram_recall').length, 3)

  // E. 全新会话：错误分支没有在全局留下「已给过」的假状态。
  const fresh = newHost('error-fresh')
  assert.deepEqual(world.recall.execute({ skill: 'r4-bb-no-such' }, fresh.exec), { error: 'no-such-skill', tried: 'r4-bb-no-such' })
  const freshFirst = world.recall.execute({ intent: INTENT_A }, fresh.exec)
  assert.deepEqual(freshFirst.give, { state: 'first', reason: 'first' }, '新会话首次命中仍必须是 first')
  assert.ok(freshFirst.skill.body.includes(MARKER))

  // F. 错误分支全在查找阶段返回：usage 里不得出现被查找的坏 slug，行数只含成功调用。
  const rows = recallRows(world.dataDir)
  assert.equal(rows.length, 4, `本场景应有 4 条 engram_recall 行（3 成功 + 1 非命中），实际 ${rows.length}`)
  assert.ok(rows.every((row) => row.skill !== 'r4-bb-no-such'), 'usage 不得记录 no-such 的 skill')
  assert.ok(rows.every((row) => row.ok !== false), '本场景没有抛错调用，不应有 ok:false 行')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
