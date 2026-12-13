/**
 * 迭代 R3 · 黑盒（只走工具入口）：单会话技能目录 V2 的入口矩阵互操作、intent 极端值、
 * 复用连续性、usage 字段语义、配置热切换与错误分支隔离。
 *
 * 纪律：
 * - 只 import `kernel/engine.js` 的 `createTools`，不 import `kernel/skills.js` 内部函数；
 *   工具用 `tool.execute(args, exec)` 调用，造数据全走 engram_record / engram_consolidate / engram_feedback。
 * - 会话是手搓的假会话（seq + surface.nodes + eventAt），模拟宿主可见面；真实宿主接受度属人工未验。
 *
 * 本轮新角度（相对既有 `iter-blackbox.test.mjs` 8 条与 `iter-r2-blackbox.test.mjs` 6 条）：
 * 1. 参数组合矩阵的**互操作**：{intent} 首给后 {skill} 走复用（同一注册表跨入口）、
 *    {skill,load} 强制全文后不带 load 又恢复复用、{intent,skill} 显式技能压过无关 intent、
 *    {intent,load} 同样能强制全文；并钉住复用回执的字段集合。
 * 2. intent 空串/纯空白/4000 字：4000 字超长回执有界且显式截断（payload ≤240 字带 …、
 *    usage ≤120 字），超长但关键词在**尾部**仍能命中技能；显式 skill 时空 intent 合法。
 * 3. 同一技能连续 3 次命中：第 2/3 次跨入口（{skill} / {intent}）短回执且**逐字节相同**、
 *    字数不涨；随后 load:true 重给全文，再命中又回到复用（load 不污染注册表状态）。
 * 4. usage 行字段语义：session 同会话稳定/跨会话不同、bodyHash 等于返回正文的 sha256 前 16 位
 *    （独立复算）、同正文跨会话同指纹、catalogSize 随本会话目录条目数变化。
 * 5. skillCatalog=false 运行中热切换立即回退（0.20.9 形态、usage 无新键），切回后复用恢复；
 *    再切 reuseReceipt=false → regive/receipt-disabled（目录仍开）。
 * 6. 错误分支不污染注册表：已复用过的技能在 no-such-skill / 前缀残缺后仍复用；
 *    no-such 不写命中行，抛错只留一行 ok:false 且不带命中字段。
 *
 * Run: node kernel/tests/iter-r3-blackbox.test.mjs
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

const INTENT = '写 PowerShell 脚本 ps1 编码，避免中文乱码'
const INTENT2 = '给研学课 PPT 插一页，深蓝配色'
const TYPE_NAME = '环境 / 部署'
const TYPE_NAME2 = '课件 / PPT'
/** 正文里的长标记：首给/重给必须含它，复用回执必须不含它。 */
const MARKER = `R3 正文细节标记${'细'.repeat(250)}`
const MARKER2 = `R3 另一技能标记${'粗'.repeat(250)}`
/** 复用回执里能认出「正文整段」的句子（锚点标题不在其中）。 */
const BODY_LINE = '- 用 UTF-8 BOM 保存'
const FULL_BODY = bodyWith(MARKER)
const FULL_BODY2 = bodyWith(MARKER2)

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r3-bb-')), '.exp')

function bodyWith(marker) {
  return [
    '# 何时用',
    '写脚本或插页时。',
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

/** 本轮的命中行（失败行由工具守卫另写，命中行才带 hit/reused）。 */
const hitRows = (dataDir) => readUsageRows(dataDir)
  .filter((row) => row.tool === 'engram_recall' && row.hit === true)

const failedRows = (dataDir) => readUsageRows(dataDir)
  .filter((row) => row.tool === 'engram_recall' && row.ok === false)

const sha16 = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16)

/**
 * 用工具入口造一个高确定技能：3 条同族样本（2 正 1 负，显式 taskId 让三条并存）→
 * engram_consolidate 沉淀 → engram_feedback(helped) ×3 养熟。
 */
function seedSkill(tools, options = {}) {
  const tag = randomUUID().slice(0, 8)
  const record = toolOf(tools, 'engram_record')
  const consolidate = toolOf(tools, 'engram_consolidate')
  const feedback = toolOf(tools, 'engram_feedback')
  const samples = [
    { action: '保存为 UTF-8 BOM 并用 CRLF 换行', outcome: 'success' },
    { action: '用 BOM 编码保存 ps1，换行统一 CRLF', outcome: 'success' },
    { action: '直接 UTF-8 无 BOM 保存脚本', outcome: 'failed' },
  ]
  samples.forEach((sample, index) => {
    const out = record.execute({
      ...sample,
      intent: options.intent,
      typeName: options.typeName,
      taskId: `iter-r3-seed-${tag}-${index}`,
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
    intent: INTENT,
    typeName: TYPE_NAME,
    skillName: 'PowerShell 脚本编码 R3',
    body: FULL_BODY,
  })
  return { dataDir, tools, recall: toolOf(tools, 'engram_recall'), skill }
}

/** 假宿主会话：seq + surface.nodes（可见面）+ eventAt。 */
function newHost(label) {
  const sessionId = `iter-r3-bb-${label}-${randomUUID()}`
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  return { sessionId, session, exec: { agent: { id: sessionId, session } } }
}

/** 模拟宿主把上一条工具结果落进日志：日志前进，给定 seq 仍在可见面。 */
const simulateHostAppend = (host, nodes) => {
  host.session.seq = nodes[nodes.length - 1] + 1
  host.session.surface.nodes = [...nodes]
}

const receiptText = (out) => JSON.stringify(out)

/** 复用回执的完整字段集合：正文（skill 对象）、give、matches 一律不得出现。 */
const REUSE_KEYS = ['anchors', 'mode', 'note', 'reused', 'skill']

/* -------------------------------------------------------------------------- */
/* 1. 参数组合矩阵的互操作                                                     */
/* -------------------------------------------------------------------------- */

await check('1 参数组合矩阵：5 种入口的回执形态与跨入口复用/强制全文互操作', () => {
  const world = makeWorld()

  // A. {intent} 首给全文 → 同会话换 {skill} 入口应走复用（按 slug 共享同一注册表）。
  const hostA = newHost('matrix-a')
  const a1 = world.recall.execute({ intent: INTENT }, hostA.exec)
  assert.equal(a1.mode, 'skill', '{intent} 高确定命中 → skill')
  assert.deepEqual(a1.give, { state: 'first', reason: 'first' }, '{intent} 首给')
  assert.equal(typeof a1.skill, 'object')
  assert.equal(a1.skill.id, world.skill.slug)
  assert.ok(a1.skill.body.includes(MARKER), '{intent} 首给必须含完整正文标记')
  assert.equal(typeof a1.skill.runtime, 'object')
  assert.ok(fs.existsSync(a1.skill.runtime.skillFile), '首给 runtime.skillFile 应真实存在')
  simulateHostAppend(hostA, [20, 21])
  const a2 = world.recall.execute({ skill: world.skill.slug }, hostA.exec)
  assert.equal(a2.mode, 'skill-reuse', '同一技能换 {skill} 入口：注册表按 slug 共享，仍走复用')
  assert.equal(typeof a2.skill, 'string', '复用只带技能名')
  assert.deepEqual(Object.keys(a2).sort(), REUSE_KEYS, '复用回执字段集合必须固定（无正文对象/give）')
  assert.ok(receiptText(a2).length <= 400, `复用回执 ≤400 字，实际 ${receiptText(a2).length}`)
  assert.ok(!receiptText(a2).includes(MARKER), '复用回执不得含正文长标记')
  assert.deepEqual(a2.anchors, ['## 做法', '## 避免', '## 常见例外'], '复用回执带 3 条二级标题锚点')

  // B. {skill} 首次：跳过检索给全文，未给 intent 时回执 intent 为空串。
  const hostB = newHost('matrix-b')
  const b1 = world.recall.execute({ skill: world.skill.slug }, hostB.exec)
  assert.equal(b1.mode, 'skill')
  assert.deepEqual(b1.give, { state: 'first', reason: 'first' })
  assert.equal(b1.intent, '', '未给 intent 时回执 intent 应为空串，不能沿用别的调用')
  assert.ok(b1.skill.body.includes(MARKER), '{skill} 首给必须给完整正文')
  assert.equal(b1.skill.bodyTruncated, undefined)
  assert.ok(fs.existsSync(b1.skill.runtime.skillFile))

  // C. {skill,load} 首给后强制全文；去掉 load 又恢复复用（load 不粘住状态）。
  const hostC = newHost('matrix-c')
  const c1 = world.recall.execute({ skill: world.skill.slug, load: true }, hostC.exec)
  assert.deepEqual(c1.give, { state: 'first', reason: 'first' }, '首次 load:true 没有旧版本，仍是 first')
  simulateHostAppend(hostC, [20, 21])
  const c2 = world.recall.execute({ skill: world.skill.slug, load: true }, hostC.exec)
  assert.equal(c2.mode, 'skill')
  assert.deepEqual(c2.give, { state: 'regive', reason: 'load' }, '给过后 load:true 必须强制全文')
  assert.ok(c2.skill.body.includes(MARKER))
  simulateHostAppend(hostC, [20, 21, 22, 23])
  const c3 = world.recall.execute({ skill: world.skill.slug }, hostC.exec)
  assert.equal(c3.mode, 'skill-reuse', '去掉 load 后应恢复复用，load 不能粘住状态')

  // D. {intent,skill}：显式技能压过完全无关的 intent，且不做普通检索。
  const hostD = newHost('matrix-d')
  const unrelatedIntent = '做红烧肉：选五花肉、炒糖色、慢炖收汁'
  const d1 = world.recall.execute({ intent: unrelatedIntent, skill: world.skill.slug }, hostD.exec)
  assert.equal(d1.mode, 'skill', '显式 skill 优先于 intent')
  assert.equal(d1.intent, unrelatedIntent, 'intent 原样回显（不因显式技能被丢弃）')
  assert.deepEqual(d1.give, { state: 'first', reason: 'first' })
  assert.deepEqual(d1.candidates, [], '显式 skill 跳过检索：candidates 必须为空')
  assert.equal(d1.cluster, undefined, '显式 skill 跳过检索：不应出现簇路由')
  assert.deepEqual(d1.skill.id, world.skill.slug)
  assert.ok(d1.skill.body.includes(MARKER))

  // E. {intent,load}：load 同样能对 intent 命中的技能强制全文。
  const hostE = newHost('matrix-e')
  const e1 = world.recall.execute({ intent: INTENT, load: true }, hostE.exec)
  assert.equal(e1.mode, 'skill')
  assert.deepEqual(e1.give, { state: 'first', reason: 'first' })
  simulateHostAppend(hostE, [20, 21])
  const e2 = world.recall.execute({ intent: INTENT, load: true }, hostE.exec)
  assert.equal(e2.mode, 'skill')
  assert.deepEqual(e2.give, { state: 'regive', reason: 'load' }, '{intent,load} 也必须强制全文')
  assert.ok(e2.skill.body.includes(MARKER))
})

/* -------------------------------------------------------------------------- */
/* 2. intent 空串 / 纯空白 / 4000 字                                          */
/* -------------------------------------------------------------------------- */

await check('2 intent 空串/纯空白报错、4000 字有界且显式截断、显式 skill 时空 intent 合法', () => {
  const world = makeWorld()
  const host = newHost('intent-edge')

  for (const [label, value] of [['空串', ''], ['纯空白', '   \t\n  '], ['全角空格', '\u3000\u3000']]) {
    assert.throws(
      () => world.recall.execute({ intent: value }, host.exec),
      (error) => /需要 intent/.test(error.message) && /skill/.test(error.message),
      `${label} intent 必须报「需要 intent（或用 skill 直接取某个技能）」`,
    )
  }

  // 超长 intent：不抛错、回执有界、payload 与 usage 两层都显式截断，且不虚增命中。
  const longIntent = '意图'.repeat(2000)
  const long = world.recall.execute({ intent: longIntent }, host.exec)
  assert.equal(long.mode, 'evidence', '无相似经验的超长 intent 应走 evidence 降级')
  assert.equal(long.degenerate, true, '应标注 degenerate')
  assert.equal(long.weak, true, '应标注 weak')
  assert.deepEqual(long.candidates, [])
  assert.equal(long.skill, undefined, '超长无关 intent 不得误命中技能')
  assert.ok(receiptText(long).length < 2000, `超长 intent 回执必须有界，实际 ${receiptText(long).length}`)
  assert.ok(long.intent.length <= 240, `payload.intent 应截断到 ≤240 字，实际 ${long.intent.length}`)
  assert.ok(long.intent.endsWith('…'), 'payload.intent 截断必须带省略号')
  assert.ok(long.intent.startsWith('意图'), '截断必须保留前缀')

  const longRow = readUsageRows(world.dataDir).filter((row) => row.tool === 'engram_recall').at(-1)
  assert.equal(longRow.hit, false, '超长 intent 未命中，usage 不得写 hit:true')
  assert.ok(longRow.intent.length <= 120, `usage.intent 应截断到 ≤120 字，实际 ${longRow.intent.length}`)
  assert.equal(longRow.reused, undefined, '未命中行不得出现 reused')
  assert.equal(longRow.bodyHash, undefined, '未命中行不得出现 bodyHash')
  assert.equal(longRow.session, undefined, '未命中行不得出现 session')

  // 关键词在 4000 字尾部：检索按完整 intent 走，仍应命中；长回执不阻断命中。
  const keywordsAtTail = `${'无关填充'.repeat(990)}${INTENT}`
  const tail = world.recall.execute({ intent: keywordsAtTail }, host.exec)
  assert.equal(tail.mode, 'skill', '关键词在超长 intent 尾部仍应命中技能')
  assert.deepEqual(tail.give, { state: 'first', reason: 'first' })
  assert.ok(tail.skill.body.includes(MARKER))

  // 显式 skill 时 intent 不是必需：空 intent 合法（用全新会话，避免受上面尾部命中影响）。
  const explicitHost = newHost('intent-empty-skill')
  const explicit = world.recall.execute({ intent: '', skill: world.skill.slug }, explicitHost.exec)
  assert.equal(explicit.mode, 'skill', '显式 skill 时空 intent 必须合法')
  assert.deepEqual(explicit.give, { state: 'first', reason: 'first' }, '新会话首次仍应给全文')
  assert.equal(explicit.intent, '')
  assert.ok(explicit.skill.body.includes(MARKER))
})

/* -------------------------------------------------------------------------- */
/* 3. 同一技能连续 3 次命中 + load 后恢复复用                                  */
/* -------------------------------------------------------------------------- */

await check('3 连续 3 次命中：第 2/3 次跨入口短回执逐字节相同，load 后仍能回到复用', () => {
  const world = makeWorld()
  const host = newHost('three-hit')
  const first = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(first.mode, 'skill')
  assert.ok(receiptText(first).length > 400, '首给全文必须明显超过短回执上限')
  simulateHostAppend(host, [20, 21])

  const second = world.recall.execute({ skill: world.skill.slug }, host.exec)
  const third = world.recall.execute({ intent: INTENT }, host.exec)
  for (const [label, out] of [['第 2 次', second], ['第 3 次', third]]) {
    assert.equal(out.mode, 'skill-reuse', `${label}应是复用短回执`)
    assert.ok(receiptText(out).length <= 400, `${label}必须 ≤400 字，实际 ${receiptText(out).length}`)
    assert.ok(!receiptText(out).includes(MARKER), `${label}不得含正文长标记`)
    assert.ok(!receiptText(out).includes(BODY_LINE), `${label}不得含正文步骤`)
    assert.deepEqual(out.anchors, ['## 做法', '## 避免', '## 常见例外'], `${label}锚点必须一致`)
  }
  assert.ok(receiptText(third).length <= receiptText(second).length, '第 3 次字数不得比第 2 次涨')
  assert.equal(receiptText(third), receiptText(second), '跨入口（{skill} / {intent}）的复用回执应逐字节相同')

  // load:true 重给全文后，注册表应更新为「刚给过」，下一次不带 load 又回到复用。
  const regiven = world.recall.execute({ skill: world.skill.slug, load: true }, host.exec)
  assert.equal(regiven.mode, 'skill')
  assert.deepEqual(regiven.give, { state: 'regive', reason: 'load' })
  assert.ok(receiptText(regiven).length > 400)
  simulateHostAppend(host, [20, 21, 22, 23])
  const afterLoad = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(afterLoad.mode, 'skill-reuse', 'load 重给之后，不带 load 的命中应恢复复用')
  assert.ok(receiptText(afterLoad).length <= 400)

  const rows = hitRows(world.dataDir)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse', 'regive', 'reuse'])
  assert.ok(rows[1].chars <= 400 && rows[2].chars <= 400, '复用行 chars 必须 ≤400')
  assert.ok(rows[0].chars > 400, '首给行 chars 必须 >400')
})

/* -------------------------------------------------------------------------- */
/* 4. usage 行字段语义（两个技能、两个会话）                                   */
/* -------------------------------------------------------------------------- */

await check('4 usage 字段语义：session 稳定/跨会话不同、bodyHash 独立复算、catalogSize 随目录数', () => {
  const world = makeWorld()
  const second = seedSkill(world.tools, {
    intent: INTENT2,
    typeName: TYPE_NAME2,
    skillName: 'PPT 插页 R3',
    body: FULL_BODY2,
  })
  assert.notEqual(second.slug, world.skill.slug)

  const hostS = newHost('usage-s')
  const r1 = world.recall.execute({ intent: INTENT }, hostS.exec)
  simulateHostAppend(hostS, [20, 21])
  const r2 = world.recall.execute({ intent: INTENT2 }, hostS.exec)
  simulateHostAppend(hostS, [20, 21, 22, 23])
  const r3 = world.recall.execute({ skill: world.skill.slug }, hostS.exec)
  const hostT = newHost('usage-t')
  const r4 = world.recall.execute({ skill: second.slug }, hostT.exec)
  for (const [label, out] of [['r1', r1], ['r2', r2], ['r4', r4]]) {
    assert.equal(out.mode, 'skill', `${label} 首次命中应给全文`)
    assert.deepEqual(out.give, { state: 'first', reason: 'first' }, `${label} 首给`)
  }
  assert.equal(r3.mode, 'skill-reuse', 'r3 同会话同技能应复用')

  const rows = hitRows(world.dataDir)
  assert.equal(rows.length, 4, `应有 4 条命中行，实际 ${rows.length}`)
  for (const [index, row] of rows.entries()) {
    assert.equal(row.tool, 'engram_recall')
    assert.equal(row.hit, true, `第 ${index + 1} 行必须是命中行`)
    assert.match(row.session, /^[0-9a-f]{8}$/, `session 应是 8 位短哈希：${row.session}`)
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/, `bodyHash 应是 16 位：${row.bodyHash}`)
    assert.ok(['first', 'reuse', 'regive'].includes(row.reused), `reused 只能三态之一：${row.reused}`)
    assert.equal(typeof row.reuseReason, 'string')
    assert.ok(row.reuseReason.length > 0, '命中行必须带 reuseReason')
    assert.equal(row.catalog, true, '本会话目录开启时 catalog 必须为 true')
    assert.ok(Number.isSafeInteger(row.catalogSize), `catalogSize 应是整数：${row.catalogSize}`)
    assert.ok(row.catalogSize >= 1 && row.catalogSize <= 5, `catalogSize 应在 1..5：${row.catalogSize}`)
    assert.ok(Number.isFinite(row.chars) && row.chars > 0, 'chars 必须是正数')
  }
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'reuse', 'first'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 2, 1], 'catalogSize 必须随本会话已命中技能数变化，且不跨会话累计')

  // bodyHash 语义：等于「本次返回正文」的 sha256 前 16 位（计划书 §3.6）。
  assert.equal(rows[0].bodyHash, sha16(r1.skill.body), 'bodyHash 应是首给正文的 sha256 前 16 位')
  assert.equal(rows[1].bodyHash, sha16(r2.skill.body), 'bodyHash 应是第二个技能正文的 sha256 前 16 位')
  assert.equal(rows[3].bodyHash, sha16(r4.skill.body), 'bodyHash 与正文绑定，跨会话对同一正文应一致')
  assert.equal(rows[0].bodyHash, rows[2].bodyHash, '同一技能复用行的 bodyHash 必须与首给一致')
  assert.equal(rows[1].bodyHash, rows[3].bodyHash, '同一正文跨会话 bodyHash 必须一致')
  assert.notEqual(rows[0].bodyHash, rows[1].bodyHash, '不同正文的 bodyHash 必须不同')

  // 会话标识语义：同会话稳定、跨会话不同；原始 sessionId 不得落盘。
  assert.equal(rows[0].session, rows[1].session)
  assert.equal(rows[1].session, rows[2].session)
  assert.notEqual(rows[2].session, rows[3].session, '不同会话的短哈希必须不同')
  const raw = readUsageText(world.dataDir)
  assert.ok(!raw.includes(hostS.sessionId), 'usage.jsonl 不得落会话 S 的原始 sessionId')
  assert.ok(!raw.includes(hostT.sessionId), 'usage.jsonl 不得落会话 T 的原始 sessionId')
  assert.ok(!raw.includes('"sessionId"'), 'usage.jsonl 不得有 sessionId 字段')
})

/* -------------------------------------------------------------------------- */
/* 5. 运行中热切换 skillCatalog / reuseReceipt                                 */
/* -------------------------------------------------------------------------- */

await check('5 运行中热切换：skillCatalog=false 下一次立即回退，切回恢复；reuseReceipt=false 得 receipt-disabled', () => {
  const settings = { skillCatalog: true, reuseReceipt: true }
  const config = new Proxy({ autoBind: false }, {
    get(target, key, receiver) {
      if (Object.prototype.hasOwnProperty.call(settings, key)) return settings[key]
      return Reflect.get(target, key, receiver)
    },
  })
  const dataDir = newDataDir()
  config.dataDir = dataDir
  const tools = createTools(config)
  const seed = seedSkill(tools, {
    intent: INTENT,
    typeName: TYPE_NAME,
    skillName: 'PowerShell 热切换 R3',
    body: FULL_BODY,
  })
  const recall = toolOf(tools, 'engram_recall')
  const host = newHost('switch')

  const s1 = recall.execute({ intent: INTENT }, host.exec)
  assert.equal(s1.mode, 'skill')
  simulateHostAppend(host, [20, 21])
  const s2 = recall.execute({ intent: INTENT }, host.exec)
  assert.equal(s2.mode, 'skill-reuse', '前置：热切换前应已是复用态')

  // 运行中关掉总开关：下一次调用立即回到 0.20.9 形态（全文、无 give、usage 无新键）。
  settings.skillCatalog = false
  const off1 = recall.execute({ intent: INTENT }, host.exec)
  assert.equal(off1.mode, 'skill', 'skillCatalog=false 后下一次立即给全文')
  assert.equal(off1.give, undefined, 'skillCatalog=false 时不得出现三态判定结果')
  assert.ok(off1.skill.body.includes(MARKER), 'skillCatalog=false 时必须给完整正文')
  const off2 = recall.execute({ skill: seed.slug }, host.exec)
  assert.equal(off2.mode, 'skill', 'skillCatalog=false 时显式 skill 也给全文')
  assert.equal(off2.give, undefined)
  assert.ok(off2.skill.body.includes(MARKER))
  for (const row of hitRows(dataDir).slice(-2)) {
    for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
      assert.equal(row[key], undefined, `skillCatalog=false 时 usage 不应出现 ${key}`)
    }
  }

  // 切回：注册表还在（纯内存），三态判定应立即恢复。
  settings.skillCatalog = true
  const back = recall.execute({ skill: seed.slug }, host.exec)
  assert.equal(back.mode, 'skill-reuse', '切回 skillCatalog=true 后复用应立即恢复')
  const backRow = hitRows(dataDir).at(-1)
  assert.equal(backRow.reused, 'reuse')
  assert.equal(backRow.catalog, true)

  // 再关复用回执：目录仍开，但每次命中都要全文，理由必须可解释。
  settings.reuseReceipt = false
  const noReceipt = recall.execute({ intent: INTENT }, host.exec)
  assert.equal(noReceipt.mode, 'skill', 'reuseReceipt=false 时不得返回短回执')
  assert.deepEqual(noReceipt.give, { state: 'regive', reason: 'receipt-disabled' }, '必须明确说明是回执被关掉')
  assert.ok(noReceipt.skill.body.includes(MARKER))
  const noReceiptRow = hitRows(dataDir).at(-1)
  assert.equal(noReceiptRow.reused, 'regive')
  assert.equal(noReceiptRow.reuseReason, 'receipt-disabled')
  assert.equal(noReceiptRow.catalog, true, 'reuseReceipt 关闭不影响目录开关')
  assert.match(noReceiptRow.bodyHash, /^[0-9a-f]{16}$/)

  // 恢复复用回执：append 让刚给过的全文仍在可见面，应回到复用。
  settings.reuseReceipt = true
  simulateHostAppend(host, [20, 21, 22, 23, 24, 25])
  const restored = recall.execute({ skill: seed.slug }, host.exec)
  assert.equal(restored.mode, 'skill-reuse', 'reuseReceipt 恢复后应回到复用')
  assert.ok(receiptText(restored).length <= 400)
})

/* -------------------------------------------------------------------------- */
/* 6. 错误分支不污染注册表                                                     */
/* -------------------------------------------------------------------------- */

await check('6 错误分支不污染注册表：已复用技能保持复用，no-such 不写命中行', () => {
  const world = makeWorld()
  const host = newHost('error')
  const first = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(first.mode, 'skill')
  simulateHostAppend(host, [20, 21])
  const reuse = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(reuse.mode, 'skill-reuse', '前置：已进入复用态')

  const noSuch = `iter-r3-bb-no-such-${randomUUID()}`
  assert.deepEqual(
    world.recall.execute({ skill: noSuch }, host.exec),
    { error: 'no-such-skill', tried: noSuch },
    '找不到技能要明确报错，不能静默退回普通召回',
  )
  assert.deepEqual(
    world.recall.execute({ skill: 'skill:' }, host.exec),
    { error: 'no-such-skill', tried: 'skill:' },
    '只有 skill: 前缀、没有名字时也应明确 no-such-skill',
  )
  assert.throws(
    () => world.recall.execute({ skill: '   ' }, host.exec),
    /需要 intent/,
    '空白 skill 不是合法显式入口，应退回「需要 intent」错误',
  )

  // 错误分支全在查找阶段返回/抛出，不得改写已有注册表条目。
  simulateHostAppend(host, [20, 21, 22, 23])
  const afterErrors = world.recall.execute({ intent: INTENT }, host.exec)
  assert.equal(afterErrors.mode, 'skill-reuse', 'no-such-skill 之后，已给过的技能仍应是复用')
  assert.equal(typeof afterErrors.skill, 'string')
  assert.ok(receiptText(afterErrors).length <= 400)

  const rows = hitRows(world.dataDir)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse'], '错误分支不得写命中行')
  assert.equal(rows.length, 3)
  const errors = failedRows(world.dataDir)
  assert.equal(errors.length, 1, '只有抛错的空白 skill 调用留 ok:false 痕迹')
  assert.ok(String(errors[0].error).includes('需要 intent'))
  for (const row of errors) {
    for (const key of ['hit', 'reused', 'bodyHash', 'session', 'catalog']) {
      assert.equal(row[key], undefined, `失败行不得带命中字段 ${key}`)
    }
  }

  // 全新会话：错误分支没有在全局留下「已给过」的假状态。
  const fresh = newHost('error-fresh')
  const freshFirst = world.recall.execute({ skill: world.skill.slug }, fresh.exec)
  assert.deepEqual(freshFirst.give, { state: 'first', reason: 'first' }, '新会话首次命中仍必须是 first')
  assert.ok(freshFirst.skill.body.includes(MARKER))
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
