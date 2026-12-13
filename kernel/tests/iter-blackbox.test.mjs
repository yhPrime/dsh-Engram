/**
 * 迭代 2 · 黑盒（只走工具入口）：单会话技能目录 V2 的 P0 回执三态与 usage 计量。
 *
 * 纪律：
 * - 不 import kernel/skills.js 的任何内部函数；只用 engine.createTools 建工具，再以
 *   `tool.execute(args, exec)` 调用（造数据也走 engram_record / engram_consolidate / engram_feedback / engram_skill_attach）。
 * - 会话是手搓的假会话（seq + surface.nodes + eventAt），模拟宿主可见面；真实宿主接受度属人工未验。
 *
 * 覆盖（计划书 §3.4 三态 / §3.5 重取入口 / §3.6 计量 / §7.1 黑盒 8 条）：
 * 1. 首次 engram_recall({intent}) 命中技能 → 全文 + runtime；
 * 2. 同会话第二次同 intent → 复用短回执（≤400 字、含 reused、无正文）；
 * 3. engram_recall({skill, load:true}) → 强制全文（忽略复用态）；
 * 4. engram_recall({skill:'不存在'}) → {error:'no-such-skill', tried}；
 * 5. engram_recall({}) 无 intent 无 skill → 明确报错；
 * 6. usage.jsonl 命中行含 session(8)/bodyHash(16)/reused 三态，且不含原始 sessionId；
 * 7. skillCatalog=false → 两次都全文、usage 无新键（0.20.9 回退）；
 * 8. 技能正文变化后再命中 → regive 全文。
 *
 * Run: node kernel/tests/iter-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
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
/** 正文里的长标记：首给/重给必须含它，复用回执必须不含它。 */
const MARKER = `正文细节标记${'细'.repeat(300)}`
const NEW_MARKER = `新版正文标记${'新'.repeat(80)}`
/** 复用回执里能认出「正文整段」的句子（锚点标题不在其中）。 */
const BODY_LINE = '- 用 UTF-8 BOM 保存'
const FULL_BODY = bodyWith(MARKER)

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-bb-')), '.exp')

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
    const out = record.execute({ ...sample, intent: INTENT, typeName: TYPE_NAME, taskId: `iter-bb-seed-${index}` })
    assert.equal(out.action, 'added', `样本 ${index + 1} 必须独立成条（不要互相取代）`)
  })
  const made = consolidate.execute({ intent: INTENT, minSamples: 3, skillName: SLUG_NAME, body: FULL_BODY })
  assert.equal(made.action, 'created', '应当沉淀出技能')
  for (let index = 0; index < 3; index += 1) {
    const out = feedback.execute({ id: `skill:${made.slug}`, result: 'helped' })
    assert.equal(out.action, 'skill-feedback', '技能反馈应记到技能账本')
    assert.equal(out.slug, made.slug)
  }
  const sessionId = `iter-bb-${randomUUID()}`
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  return {
    dataDir,
    tools,
    recall: toolOf(tools, 'engram_recall'),
    slug: made.slug,
    sessionId,
    session,
    exec: { agent: { id: sessionId, session } },
  }
}

/** 模拟宿主把上一条工具结果落进日志：日志前进 2 格，旧结果所在 seq 仍在可见面。 */
const simulateHostAppend = (session, nodes = [20, 21]) => {
  session.seq = nodes[nodes.length - 1] + 1
  session.surface.nodes = [...nodes]
}

/* -------------------------------------------------------------------------- */
/* 1. 首次 engram_recall({intent}) 命中技能 → 全文 + runtime                      */
/* -------------------------------------------------------------------------- */

await check('1 首次 engram_recall({intent}) 命中技能：给全文（未截断）+ runtime', () => {
  const world = seedWorld()
  const out = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(out.mode, 'skill', '高确定技能按 intent 命中应是 skill 模式')
  assert.equal(out.skill.id, world.slug)
  assert.deepEqual(out.give, { state: 'first', reason: 'first' }, '本会话没给过 → first')
  assert.equal(out.skill.body.trim(), FULL_BODY.trim(), '首给必须是完整正文（逐字一致，不能截断）')
  assert.ok(out.skill.body.includes(MARKER), '首给必须含正文长标记')
  assert.equal(out.skill.bodyTruncated, undefined, '首给不应截断')
  assert.equal(typeof out.skill.runtime, 'object')
  assert.ok(out.skill.runtime !== null, '首给必须带 runtime')
  assert.equal(typeof out.skill.runtime.skillFile, 'string')
  assert.ok(out.skill.runtime.skillFile.endsWith('SKILL.md'), `runtime.skillFile 应指向 SKILL.md：${out.skill.runtime.skillFile}`)
  assert.ok(fs.existsSync(out.skill.runtime.skillFile), `runtime.skillFile 应真实存在：${out.skill.runtime.skillFile}`)
})

/* -------------------------------------------------------------------------- */
/* 2. 同会话第二次同 intent → 复用短回执                                      */
/* -------------------------------------------------------------------------- */

await check('2 同会话第二次同 intent：复用短回执（≤400 字、含 reused、无正文）', () => {
  const world = seedWorld()
  const first = world.recall.execute({ intent: INTENT }, world.exec)
  assert.deepEqual(first.give, { state: 'first', reason: 'first' }, '前置：第一次必须是 first')
  simulateHostAppend(world.session, [20, 21])
  const second = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(second.mode, 'skill-reuse', '给过且仍在可见面 → 复用')
  const text = JSON.stringify(second)
  assert.ok(text.length <= 400, `复用回执必须 ≤400 字，实际 ${text.length}`)
  assert.ok(Object.prototype.hasOwnProperty.call(second, 'reused'), '复用回执必须含 reused 字段')
  assert.equal(typeof second.skill, 'string', '复用回执只带技能名（字符串），不带 skill 正文对象')
  assert.ok(Number.isSafeInteger(second.reused.turn) && second.reused.turn >= 1, `reused.turn 应是正整数：${second.reused.turn}`)
  assert.ok(second.reused.chars > 0, 'reused.chars 应是已给正文的字数')
  assert.equal(typeof second.reused.skillFile, 'string')
  assert.ok(second.reused.skillFile.length > 0, '回执要带 skillFile 供定位')
  assert.deepEqual(second.anchors, ['## 做法', '## 避免', '## 常见例外'], '回执必须带 3 条正文二级标题锚点')
  assert.ok(!text.includes(MARKER), '复用回执不得含正文长标记')
  assert.ok(!text.includes(BODY_LINE), '复用回执不得含正文步骤')
  assert.ok(second.note.includes('load:true'), '回执要给 load:true 重取指引')
  assert.ok(second.note.includes(world.slug), '回执要写明用哪个 slug 重取')
})

/* -------------------------------------------------------------------------- */
/* 3. engram_recall({skill, load:true}) → 强制全文                               */
/* -------------------------------------------------------------------------- */

await check('3 engram_recall({skill, load:true})：即便该复用也给全文', () => {
  const world = seedWorld()
  const first = world.recall.execute({ intent: INTENT }, world.exec)
  assert.deepEqual(first.give, { state: 'first', reason: 'first' })
  simulateHostAppend(world.session, [20, 21])
  const reuse = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(reuse.mode, 'skill-reuse', '前置：此时本应走复用态，load:true 才有「忽略复用」可验')
  simulateHostAppend(world.session, [20, 21, 22, 23])
  const forced = world.recall.execute({ skill: world.slug, load: true }, world.exec)
  assert.equal(forced.mode, 'skill', 'load:true 必须给全文，不能返回复用回执')
  assert.deepEqual(forced.give, { state: 'regive', reason: 'load' })
  assert.equal(forced.skill.body.trim(), FULL_BODY.trim(), 'load:true 必须给完整正文')
  assert.ok(forced.skill.body.includes(MARKER), 'load:true 的正文必须含全量内容')
})

/* -------------------------------------------------------------------------- */
/* 4. engram_recall({skill:'不存在'}) → no-such-skill                            */
/* -------------------------------------------------------------------------- */

await check("4 engram_recall({skill:'不存在'})：{error:'no-such-skill', tried}", () => {
  const world = seedWorld()
  const out = world.recall.execute({ skill: 'iter-bb-no-such-skill' }, world.exec)
  assert.deepEqual(out, { error: 'no-such-skill', tried: 'iter-bb-no-such-skill' }, '找不到技能要明确报错，不能静默退回普通召回')
  // 带 skill: 前缀时 tried 原样回显（模型能看清自己传了什么）。
  const prefixed = world.recall.execute({ skill: 'skill:iter-bb-no-such-skill' }, world.exec)
  assert.equal(prefixed.error, 'no-such-skill')
  assert.equal(prefixed.tried, 'skill:iter-bb-no-such-skill')
})

/* -------------------------------------------------------------------------- */
/* 5. engram_recall({}) → 明确报错                                               */
/* -------------------------------------------------------------------------- */

await check('5 engram_recall({})：无 intent 也无 skill → 明确报错', () => {
  const world = seedWorld()
  assert.throws(
    () => world.recall.execute({}, world.exec),
    (error) => /需要 intent/.test(error.message) && /skill/.test(error.message),
    '必须明确说「需要 intent（或用 skill 直接取某个技能）」，不能静默召回',
  )
  // 空白 intent 也按「没给」处理。
  assert.throws(() => world.recall.execute({ intent: '   ' }, world.exec), /需要 intent/)
})

/* -------------------------------------------------------------------------- */
/* 6. usage.jsonl：session(8) / bodyHash(16) / reused 三态 / 不含原始 sessionId */
/* -------------------------------------------------------------------------- */

await check('6 usage.jsonl：命中行含 session(8)/bodyHash(16)/reused 三态，不含原始 sessionId', () => {
  const world = seedWorld()
  world.recall.execute({ intent: INTENT }, world.exec)
  simulateHostAppend(world.session, [20, 21])
  world.recall.execute({ intent: INTENT }, world.exec)
  simulateHostAppend(world.session, [20, 21, 22, 23])
  world.recall.execute({ skill: world.slug, load: true }, world.exec)
  const rows = readUsageRows(world.dataDir).filter((row) => row.tool === 'engram_recall')
  assert.equal(rows.length, 3, `本场景应只有 3 条 engram_recall 命中行，实际 ${rows.length}`)
  for (const row of rows) {
    assert.equal(row.hit, true, '场景内每行都是命中行')
    assert.match(row.session, /^[0-9a-f]{8}$/, `session 应是 8 位短哈希：${row.session}`)
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/, `bodyHash 应是 16 位：${row.bodyHash}`)
    assert.ok(['first', 'reuse', 'regive'].includes(row.reused), `reused 只能是三态之一：${row.reused}`)
  }
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'regive'], '三态必须都出现在 usage 里')
  const raw = readUsageText(world.dataDir)
  assert.ok(!raw.includes(world.sessionId), 'usage.jsonl 不得落原始 sessionId')
  assert.ok(!raw.includes('"sessionId"'), 'usage.jsonl 不得有 sessionId 字段')
})

/* -------------------------------------------------------------------------- */
/* 7. skillCatalog=false → 0.20.9 回退（两次全文、usage 无新键）               */
/* -------------------------------------------------------------------------- */

await check('7 skillCatalog=false：两次都全文，usage 无 session/bodyHash/reused 新键', () => {
  const world = seedWorld({ skillCatalog: false })
  const first = world.recall.execute({ intent: INTENT }, world.exec)
  simulateHostAppend(world.session, [20, 21])
  const second = world.recall.execute({ intent: INTENT }, world.exec)
  for (const [index, out] of [first, second].entries()) {
    assert.equal(out.mode, 'skill', `第 ${index + 1} 次应是 skill 模式（总开关关闭不发复用回执）`)
    assert.equal(out.give, undefined, `第 ${index + 1} 次不应出现三态判定结果`)
    assert.equal(out.skill.body.trim(), FULL_BODY.trim(), `第 ${index + 1} 次都必须给完整正文（0.20.9 行为）`)
  }
  const rows = readUsageRows(world.dataDir).filter((row) => row.tool === 'engram_recall')
  assert.equal(rows.length, 2)
  for (const row of rows) {
    assert.equal(row.hit, true)
    for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
      assert.equal(row[key], undefined, `skillCatalog=false 时 usage 不应出现 ${key}`)
    }
  }
})

/* -------------------------------------------------------------------------- */
/* 8. 正文变化后再命中 → regive 全文                                          */
/* -------------------------------------------------------------------------- */

await check('8 技能正文变化后再命中：regive 全文（reason=body-changed）', () => {
  const world = seedWorld()
  const first = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(first.give.state, 'first')
  const firstHash = readUsageRows(world.dataDir).filter((row) => row.tool === 'engram_recall').at(-1).bodyHash
  simulateHostAppend(world.session, [20, 21])
  const reuse = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(reuse.mode, 'skill-reuse', '前置：正文未变时应走复用态')
  // 经工具入口改正文：engram_skill_attach 的 body 会并进 SKILL.md。
  const attach = toolOf(world.tools, 'engram_skill_attach')
  const changed = attach.execute({ slug: world.slug, body: bodyWith(NEW_MARKER) })
  assert.equal(changed.action, 'attached')
  assert.equal(changed.bodyUpdated, true, '正文应已更新')
  simulateHostAppend(world.session, [20, 21, 22, 23])
  const regiven = world.recall.execute({ intent: INTENT }, world.exec)
  assert.equal(regiven.mode, 'skill', '正文变了就不能再发复用回执')
  assert.deepEqual(regiven.give, { state: 'regive', reason: 'body-changed' })
  assert.ok(regiven.skill.body.includes(NEW_MARKER), '重给必须是新正文')
  assert.ok(!regiven.skill.body.includes(MARKER), '重给不应再是旧正文')
  const rows = readUsageRows(world.dataDir).filter((row) => row.tool === 'engram_recall')
  const last = rows.at(-1)
  assert.equal(last.reused, 'regive')
  assert.match(last.bodyHash, /^[0-9a-f]{16}$/)
  assert.notEqual(last.bodyHash, firstHash, 'bodyHash 必须随正文变化')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
