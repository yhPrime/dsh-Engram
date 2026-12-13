/**
 * 迭代 R5 · 黑盒（只走工具入口）：单会话技能目录 V2 的第六组入口判据。
 *
 * 纪律：
 * - 只 import `kernel/engine.js` 的 `createTools`，不 import `kernel/skills.js` 内部函数；
 *   造数据全走 engram_record / engram_consolidate / engram_feedback，取正文只走 engram_recall。
 * - 会话是手搓的假会话（seq + surface.nodes + eventAt），模拟宿主可见面；真实宿主接受度属人工未验。
 *
 * 本轮新角度（相对 iter-blackbox 8 条、iter-r2/r3/r4-blackbox 各 6 条；不重跑既有断言）：
 * 1. 参数组合矩阵的**新维度**：显式 skill 压过「会命中另一个高确定技能」的 intent；context 情境
 *    不匹配让 intent 检索落空、匹配则命中，而显式 skill 不受 context 门控；cluster 是检索专属参数
 *    （intent 带不存在的簇要报错，显式 skill 带它必须忽略）；load:true 在无旧版本的全新会话仍是 first；
 *    未养熟的技能走 {intent} 时回执形态是 skill-trial 且同样带三态。
 * 2. intent 边界的新组合：显式 skill + 空 intent + load:true 仍是 first；**4000 字纯全角空格**依旧
 *    按「没给」拒绝并只留失败行；显式 skill + 4000 字 intent 按原文回显、usage 只留 120 字；
 *    同会话换一个 4000 字 intent 再取同一技能仍是复用（注册表按 skill 记，不按 intent）。
 * 3. 连续 3 次命中的两种新正文：①**无可用锚点**（只有 `## Resources` 被跳过）时复用回执 anchors=[]、
 *    仍 ≤400、仍带 load:true 重取指引；②正文 4 万字超过默认 30000 上限时首给 bodyTruncated，
 *    复用回执的 reused.chars 必须是**原始正文长度**而不是裁剪后长度。
 * 4. usage 行字段完整性：无宿主会话（headless）时没有可哈希的 sessionId → 不写 session 键，但仍写
 *    bodyHash/reused/catalog/catalogSize，且两次都判 first（无会话可记）；catalogSize 受
 *    catalogMaxSkills 硬上限约束，被挤掉的技能再命中回到 first。
 * 5. skillCatalog 热切换的新断言：关闭期的调用**不得刷新注册表 givenAt**（关闭期间首给结果被压缩
 *    遮罩，重新开启后必须判 shadowed 重给，而不是复用）；关闭 + load:true 也不得绕过总开关。
 * 6. 错误分支不污染注册表的新断言：路径式/嵌套/只有前缀的坏 slug 只返回 no-such-skill（不抛错、
 *    不落盘、不越界读文件）；已命中两个技能的会话里连续报错后两条都仍可复用、catalogSize 不虚增；
 *    错误分支同样不得刷新 givenAt（错误期间的压缩遮罩要在下一次命中时体现为 shadowed）。
 *
 * 判据来源：计划书 §3.4（三态与 ≤400 字）/ §3.5（重取入口与 no-such-skill）/ §3.6（usage 计量）/
 * §5（skillCatalog 总开关与 catalogMaxSkills）/ §7.1（黑盒：只走工具入口）。
 *
 * Run: node kernel/tests/iter-r5-blackbox.test.mjs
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
/* 公共搭建：临时库 + 假宿主会话 + 经工具沉淀技能                               */
/* -------------------------------------------------------------------------- */

const INTENT_A = '写 PowerShell 脚本 ps1 编码，避免中文乱码'
const INTENT_B = '给研学课 PPT 插一页，深蓝配色，带页码'
const INTENT_C = '做红烧肉：选五花肉、炒糖色、慢炖收汁'
const MARK_A = `R5-A 正文细节标记${'甲'.repeat(160)}`
const MARK_B = `R5-B 正文细节标记${'乙'.repeat(160)}`
const MARK_C = `R5-C 正文细节标记${'丙'.repeat(160)}`
const BODY_STEP = '- 用 UTF-8 BOM 保存'

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r5-bb-')), '.exp')

function bodyWith(marker) {
  return [
    '# 何时用',
    '写 ps1 时。',
    '',
    '## 做法',
    BODY_STEP,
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

const recallRows = (dataDir) => readUsageRows(dataDir).filter((row) => row.tool === 'engram_recall')
const hitRows = (dataDir) => recallRows(dataDir).filter((row) => row.hit === true)
const jsonLength = (value) => JSON.stringify(value).length
const sha16 = (text) => createHash('sha256').update(String(text || ''), 'utf8').digest('hex').slice(0, 16)

/** 用工具入口沉淀一个技能：3 条同族样本（2 正 1 负）→ 沉淀 → helped ×N（N=0 时就是未养熟的 trial 技能）。 */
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
      taskId: `iter-r5-bb-seed-${tag}-${index}`,
    })
    assert.equal(out.action, 'added', `样本 ${index + 1} 必须独立成条`)
  })
  const made = consolidate.execute({
    intent: options.intent,
    minSamples: 3,
    skillName: options.skillName,
    body: options.body,
    ...(Array.isArray(options.context) ? { context: options.context } : {}),
  })
  assert.equal(made.action, 'created', '应当沉淀出技能')
  for (let index = 0; index < (options.feedback ?? 3); index += 1) {
    const out = feedback.execute({ id: `skill:${made.slug}`, result: 'helped' })
    assert.equal(out.action, 'skill-feedback', '技能反馈应记到技能账本')
    assert.equal(out.slug, made.slug)
  }
  return made.slug
}

function makeWorld(config = {}) {
  const dataDir = newDataDir()
  const tools = createTools({ dataDir, autoBind: false, ...config })
  const slug = seedSkill(tools, {
    intent: INTENT_A,
    typeName: '环境 / 部署',
    skillName: 'PowerShell 脚本编码 R5',
    body: bodyWith(MARK_A),
  })
  return { dataDir, tools, recall: toolOf(tools, 'engram_recall'), slug }
}

/** 假宿主会话：seq + surface.nodes（可见面）+ eventAt。 */
function newHost(label) {
  const sessionId = `iter-r5-bb-${label}-${randomUUID()}`
  const session = { seq: 20, surface: { nodes: [20] }, eventAt: () => undefined }
  return { sessionId, session, exec: { agent: { id: sessionId, session } } }
}

/** 模拟宿主把上一条工具结果落进日志：日志前进，给定 seq 仍在可见面。 */
const simulateHostAppend = (host, nodes) => {
  host.session.seq = nodes[nodes.length - 1] + 1
  host.session.surface.nodes = [...nodes]
}

/* -------------------------------------------------------------------------- */
/* 1. 参数组合矩阵的新维度                                                     */
/* -------------------------------------------------------------------------- */

await check('1 参数组合：显式 skill 压过命中另一技能的 intent；context/cluster 只作用于检索；load 首访仍 first；trial 形态', () => {
  const dataDir = newDataDir()
  const tools = createTools({ dataDir, autoBind: false })
  const recall = toolOf(tools, 'engram_recall')
  const slugA = seedSkill(tools, {
    intent: INTENT_A,
    typeName: '环境 / 部署',
    skillName: 'PowerShell 编码 R5',
    body: bodyWith(MARK_A),
    context: ['环境/部署'],
  })
  const slugB = seedSkill(tools, {
    intent: INTENT_B,
    typeName: '课件 / PPT',
    skillName: 'PPT 插页 R5',
    body: bodyWith(MARK_B),
    context: ['课件/PPT'],
  })
  const slugC = seedSkill(tools, {
    intent: INTENT_C,
    typeName: '烹饪 / 家常菜',
    skillName: '红烧肉 R5',
    body: bodyWith(MARK_C),
    feedback: 0,
  })

  // A. {intent} 命中高确定技能：首给全文。
  const hostA = newHost('matrix-intent')
  const a1 = recall.execute({ intent: INTENT_A }, hostA.exec)
  assert.equal(a1.mode, 'skill')
  assert.equal(a1.skill.id, slugA)
  assert.deepEqual(a1.give, { state: 'first', reason: 'first' })
  assert.ok(a1.skill.body.includes(MARK_A))

  // B. {skill} 首访：给全文，未给 intent 时回执 intent 是空串。
  const hostB = newHost('matrix-skill')
  const b1 = recall.execute({ skill: slugB }, hostB.exec)
  assert.equal(b1.mode, 'skill')
  assert.equal(b1.skill.id, slugB)
  assert.equal(b1.intent, '')
  assert.deepEqual(b1.give, { state: 'first', reason: 'first' })
  assert.deepEqual(b1.candidates, [], '显式入口不做检索')

  // C. {intent, skill}：intent 会命中 A，但显式给的是 B → 必须取 B，且不返回检索候选。
  const hostC = newHost('matrix-precedence')
  const c1 = recall.execute({ intent: INTENT_A, skill: slugB }, hostC.exec)
  assert.equal(c1.mode, 'skill', '显式 skill 必须压过会命中的 intent（否则就是检索赢了）')
  assert.equal(c1.skill.id, slugB, '取到的必须是显式指定的 B，不是 intent 命中的 A')
  assert.deepEqual(c1.give, { state: 'first', reason: 'first' })
  assert.equal(c1.intent, INTENT_A, 'intent 仍要原样回显')
  assert.deepEqual(c1.candidates, [], '显式入口必须跳过检索（candidates 为空）')
  assert.ok(c1.skill.body.includes(MARK_B) && !c1.skill.body.includes(MARK_A), '正文必须来自 B')

  // D. context 情境门控：intent 检索在不匹配情境下不给这个技能，匹配时命中；显式 skill 不受门控。
  const hostD = newHost('matrix-context-miss')
  const d1 = recall.execute({ intent: INTENT_B, context: ['环境/部署'] }, hostD.exec)
  assert.equal(d1.skill, undefined, 'context 明确不匹配时不得把 B 当技能命中')
  assert.equal(d1.give, undefined, '没有技能命中就不该有三态判定')
  assert.ok(!['skill', 'skill-reuse', 'skill-trial'].includes(d1.mode), `不给技能时的 mode 不能是技能态：${d1.mode}`)
  const hostD2 = newHost('matrix-context-hit')
  const d2 = recall.execute({ intent: INTENT_B, context: ['课件/PPT'] }, hostD2.exec)
  assert.equal(d2.mode, 'skill', 'context 匹配时 {intent} 应命中技能')
  assert.equal(d2.skill.id, slugB)
  assert.deepEqual(d2.give, { state: 'first', reason: 'first' })
  const hostD3 = newHost('matrix-context-explicit')
  const d3 = recall.execute({ skill: slugB, context: ['环境/部署'] }, hostD3.exec)
  assert.equal(d3.mode, 'skill', '显式 skill 是直接取正文，不受 context 门控')
  assert.equal(d3.skill.id, slugB)
  assert.deepEqual(d3.give, { state: 'first', reason: 'first' })

  // E. cluster 是检索专属参数：显式 skill 必须忽略它；intent 检索带不存在的簇要明确报错。
  const hostE = newHost('matrix-cluster-explicit')
  const e1 = recall.execute({ skill: slugB, cluster: '不存在的簇' }, hostE.exec)
  assert.equal(e1.mode, 'skill', '显式 skill 跳过检索，cluster 不能让它报错')
  assert.equal(e1.skill.id, slugB)
  assert.deepEqual(e1.give, { state: 'first', reason: 'first' })
  assert.throws(
    () => recall.execute({ intent: INTENT_A, cluster: '不存在的簇' }, newHost('matrix-cluster-intent').exec),
    /没有这个簇/,
    'intent 检索路径必须校验 cluster（与显式入口形成对照）',
  )

  // F. load:true 在没有旧版本的全新会话仍是 first（load 不能凭空造出 regive）。
  const hostF = newHost('matrix-load-skill')
  const f1 = recall.execute({ skill: slugB, load: true }, hostF.exec)
  assert.deepEqual(f1.give, { state: 'first', reason: 'first' }, '{skill,load} 首访没有旧版本 → first')
  assert.ok(f1.skill.body.includes(MARK_B))
  const hostF2 = newHost('matrix-load-intent')
  const f2 = recall.execute({ intent: INTENT_A, load: true }, hostF2.exec)
  assert.deepEqual(f2.give, { state: 'first', reason: 'first' }, '{intent,load} 首访没有旧版本 → first')

  // G. 未养熟的技能经 {intent} 命中：回执形态是 skill-trial，但三态/正文与正式技能同构。
  const hostG = newHost('matrix-trial')
  const g1 = recall.execute({ intent: INTENT_C }, hostG.exec)
  assert.equal(g1.mode, 'skill-trial', '未养熟技能应按试用形态返回')
  assert.equal(g1.skill.id, slugC)
  assert.deepEqual(g1.give, { state: 'first', reason: 'first' }, 'trial 技能同样要带三态判定')
  assert.ok(g1.skill.body.includes(MARK_C))
  assert.ok(Number.isFinite(Number(g1.skill.score)), '试用命中来自检索，应带 score')
})

/* -------------------------------------------------------------------------- */
/* 2. intent 空串 / 纯空格 / 4000 字的新组合                                   */
/* -------------------------------------------------------------------------- */

await check('2 intent 边界组合：空 intent+skill+load 仍 first；4000 全角空格拒绝；4000 字显式回显/usage 截 120/换 intent 仍复用', () => {
  const world = makeWorld()

  // A. 显式 skill + 空 intent + load:true：空 intent 合法，load 在首访不得造 regive。
  const hostA = newHost('intent-empty')
  const a1 = world.recall.execute({ intent: '', skill: world.slug, load: true }, hostA.exec)
  assert.equal(a1.mode, 'skill')
  assert.equal(a1.intent, '')
  assert.deepEqual(a1.give, { state: 'first', reason: 'first' }, '首访即使 load:true 也仍是 first')

  // B. 4000 字纯全角空格：trim 后为空 → 按「没给 intent」拒绝，只留失败行。
  const beforeRows = recallRows(world.dataDir).length
  assert.throws(
    () => world.recall.execute({ intent: '\u3000'.repeat(4000) }, newHost('intent-4000-space').exec),
    (error) => /需要 intent/.test(error.message) && /skill/.test(error.message),
    '4000 字全角空格仍是空 intent，必须报错',
  )
  const afterRows = recallRows(world.dataDir)
  assert.equal(afterRows.length, beforeRows + 1, '被拒绝的调用应留 1 条失败痕迹')
  const rejected = afterRows.at(-1)
  assert.equal(rejected.ok, false)
  assert.match(String(rejected.error), /需要 intent/)
  for (const key of ['hit', 'reused', 'session', 'bodyHash', 'catalog']) {
    assert.equal(rejected[key], undefined, `失败行不得带命中字段 ${key}`)
  }

  // C. 显式 skill + 4000 字 intent：回执按原文回显，usage 只留 120 字且不落全文。
  const longIntent = '补充'.repeat(2000)
  assert.equal(longIntent.length, 4000, '前置：intent 正好 4000 字')
  const hostC = newHost('intent-4000-explicit')
  const c1 = world.recall.execute({ intent: longIntent, skill: world.slug }, hostC.exec)
  assert.equal(c1.mode, 'skill')
  assert.equal(c1.intent, longIntent, '显式入口也必须按原文回显 intent（模型要对得上自己问的）')
  assert.equal(c1.intent.length, 4000)
  assert.deepEqual(c1.give, { state: 'first', reason: 'first' })
  assert.ok(c1.skill.body.includes(MARK_A))
  const longRow = hitRows(world.dataDir).at(-1)
  assert.equal(longRow.reused, 'first')
  assert.equal(longRow.session.length, 8)
  assert.equal(longRow.intent.length, 120, `usage.intent 必须收敛到 120 字，实际 ${longRow.intent.length}`)
  assert.ok(!readUsageText(world.dataDir).includes(longIntent), 'usage.jsonl 不得落 4000 字 intent 原文')

  // D. 同会话换一个 4000 字 intent 再取同一技能：注册表按 skill 记，仍必须是复用且回执不涨。
  simulateHostAppend(hostC, [20, 21])
  const otherLongIntent = `另一个${'补充'.repeat(2000)}`.slice(0, 4000)
  assert.equal(otherLongIntent.length, 4000)
  assert.notEqual(otherLongIntent, longIntent)
  const c2 = world.recall.execute({ intent: otherLongIntent, skill: world.slug }, hostC.exec)
  assert.equal(c2.mode, 'skill-reuse', '注册表按技能记，不受 intent 文本变化影响')
  assert.ok(jsonLength(c2) <= 400, `复用回执必须 ≤400 字，实际 ${jsonLength(c2)}`)
  const c2Text = JSON.stringify(c2)
  assert.ok(!c2Text.includes(MARK_A), '复用回执不得含正文标记')
  assert.ok(!c2Text.includes('另一个'), '复用回执不得回灌新的 4000 字 intent 文本')
  assert.ok(c2.note.includes('load:true') && c2.note.includes(world.slug), '复用回执仍要带重取指引与 slug')
  assert.deepEqual(hitRows(world.dataDir).at(-1).reused, 'reuse')
})

/* -------------------------------------------------------------------------- */
/* 3. 连续 3 次命中的两种新正文（无锚点 / 超上限正文）                         */
/* -------------------------------------------------------------------------- */

await check('3 三连击：无可用锚点时 anchors=[] 且仍 ≤400 带重取指引；4 万字正文复用 chars 记原始长度', () => {
  // A. 无可用锚点：正文只有一个被跳过的 `## Resources` + 一个 h3，复用回执必须仍是合法短回执。
  const dataDirA = newDataDir()
  const toolsA = createTools({ dataDir: dataDirA, autoBind: false })
  const recallA = toolOf(toolsA, 'engram_recall')
  const noAnchorBody = [
    '# 何时用',
    '处理 CSV 导出编码。',
    '',
    '### 步骤',
    '- 先读表头',
    MARK_A,
    '',
    '## Resources',
    '- 无',
    '',
  ].join('\n')
  const noAnchorIntent = '处理 CSV 导出编码，避免 Excel 打开乱码'
  seedSkill(toolsA, {
    intent: noAnchorIntent,
    typeName: '数据 / 导出',
    skillName: 'CSV 编码 R5',
    body: noAnchorBody,
  })
  const hostA = newHost('three-no-anchor')
  const a1 = recallA.execute({ intent: noAnchorIntent }, hostA.exec)
  assert.equal(a1.mode, 'skill')
  assert.deepEqual(a1.give, { state: 'first', reason: 'first' })
  assert.ok(jsonLength(a1) > 400, '首给全文必须明显超过短回执上限')
  simulateHostAppend(hostA, [20, 21])
  const a2 = recallA.execute({ intent: noAnchorIntent }, hostA.exec)
  assert.equal(a2.mode, 'skill-reuse')
  assert.deepEqual(a2.anchors, [], '`## Resources` 属收尾节要被跳过；没有其他二级标题 → anchors 必须为空')
  assert.ok(jsonLength(a2) <= 400, `无锚点复用回执仍必须 ≤400 字，实际 ${jsonLength(a2)}`)
  assert.ok(a2.note.includes('load:true'), '无锚点也必须给 load:true 重取指引')
  assert.ok(a2.note.includes(a2.skill), '重取指引必须写明技能 slug')
  assert.ok(!JSON.stringify(a2).includes('先读表头'), '复用回执不得含正文步骤')
  const a3 = recallA.execute({ intent: noAnchorIntent }, hostA.exec)
  assert.equal(a3.mode, 'skill-reuse')
  assert.deepEqual(a3.anchors, [])
  assert.ok(jsonLength(a3) <= 400)
  assert.ok(jsonLength(a3) <= jsonLength(a2), '第 3 次字数不得比第 2 次涨')

  // B. 4 万字正文：首给按 30000 上限裁剪并标 bodyTruncated；复用回执的 reused.chars 记原始长度。
  const dataDirB = newDataDir()
  const toolsB = createTools({ dataDir: dataDirB, autoBind: false })
  const recallB = toolOf(toolsB, 'engram_recall')
  const hugeBody = [
    '# 何时用',
    '写超长脚本时。',
    '',
    '## 做法',
    '- 一步',
    '巨'.repeat(40000),
    '',
    '## 避免',
    '- 无',
    '',
    '## 常见例外',
    '- 无',
    '',
  ].join('\n')
  const hugeIntent = '超长正文技能：写大脚本时如何分段执行'
  seedSkill(toolsB, {
    intent: hugeIntent,
    typeName: '环境 / 部署',
    skillName: '超大正文 R5',
    body: hugeBody,
  })
  const hostB = newHost('three-huge')
  const b1 = recallB.execute({ intent: hugeIntent }, hostB.exec)
  assert.equal(b1.mode, 'skill')
  assert.equal(b1.skill.bodyTruncated, true, '4 万字正文超过默认 30000 上限，首给必须标记截断')
  assert.equal(b1.skill.bodyChars, hugeBody.length, `bodyChars 必须报原始正文长度：${b1.skill.bodyChars} vs ${hugeBody.length}`)
  assert.ok(b1.skill.body.length < b1.skill.bodyChars, '裁剪后的正文必须短于原始长度')
  simulateHostAppend(hostB, [20, 21])
  const b2 = recallB.execute({ intent: hugeIntent }, hostB.exec)
  assert.equal(b2.mode, 'skill-reuse')
  assert.ok(jsonLength(b2) <= 400, `复用回执必须 ≤400 字，实际 ${jsonLength(b2)}`)
  assert.equal(b2.reused.chars, hugeBody.length, '复用回执的已给字数必须记原始正文长度（不是裁剪后长度）')
  const b3 = recallB.execute({ intent: hugeIntent }, hostB.exec)
  assert.equal(b3.mode, 'skill-reuse')
  assert.ok(jsonLength(b3) <= jsonLength(b2), '第 3 次字数不得比第 2 次涨')
  assert.equal(b3.reused.chars, b2.reused.chars)
  const hugeRows = hitRows(dataDirB)
  assert.deepEqual(hugeRows.map((row) => row.reused), ['first', 'reuse', 'reuse'])
  assert.ok(hugeRows[0].chars > 400, '首给行 chars 应是大回执')
  assert.ok(hugeRows[1].chars <= 400 && hugeRows[2].chars <= 400, '复用行 chars 必须 ≤400')
})

/* -------------------------------------------------------------------------- */
/* 4. usage 行字段完整性：headless 无 session、catalogSize 受上限约束            */
/* -------------------------------------------------------------------------- */

await check('4 usage：无宿主会话不写 session 但仍带 bodyHash/reused/catalog；catalogSize 受 catalogMaxSkills 上限约束', () => {
  // A. headless：没有 agent/session 可哈希 → 不写 session 键，但结论字段齐全，且两次都判 first。
  const world = makeWorld()
  const h1 = world.recall.execute({ skill: world.slug })
  assert.equal(h1.mode, 'skill')
  assert.equal(h1.intent, '')
  assert.deepEqual(h1.give, { state: 'first', reason: 'no-session' }, '没有会话可记 → first/no-session')
  const h2 = world.recall.execute({ skill: world.slug })
  assert.equal(h2.mode, 'skill')
  assert.deepEqual(h2.give, { state: 'first', reason: 'no-session' }, '没有会话就记不住，第二次仍是 first')
  const headlessRows = hitRows(world.dataDir)
  assert.equal(headlessRows.length, 2)
  for (const row of headlessRows) {
    assert.equal(row.session, undefined, 'headless 没有 sessionId 可哈希：不得写 session 键')
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/, `bodyHash 仍必须是 16 位：${row.bodyHash}`)
    assert.equal(row.reused, 'first')
    assert.equal(row.reuseReason, 'no-session')
    assert.equal(row.catalog, true, '目录开关开着时 headless 行仍记 catalog:true')
    assert.equal(row.catalogSize, 0, '没有会话就没有目录条目')
    assert.equal(row.chars, jsonLength(row === headlessRows[0] ? h1 : h2), 'usage.chars 必须等于回执长度')
  }
  assert.ok(!readUsageText(world.dataDir).includes('"sessionId"'), 'usage 不得出现 sessionId 字段')

  // B. 正常宿主：session 是 8 位短哈希且等于 sha256(sessionId) 前 8 位；bodyHash = sha256(正文) 前 16 位。
  const host = newHost('usage-normal')
  const n1 = world.recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(n1.mode, 'skill')
  const normalRow = hitRows(world.dataDir).at(-1)
  assert.match(normalRow.session, /^[0-9a-f]{8}$/)
  assert.equal(normalRow.session, createHash('sha256').update(host.sessionId, 'utf8').digest('hex').slice(0, 8), 'session 必须是 sessionId 的 8 位短哈希')
  assert.equal(normalRow.bodyHash, sha16(n1.skill.body), 'bodyHash 必须是正文 sha256 前 16 位')
  assert.ok(!readUsageText(world.dataDir).includes(host.sessionId), 'usage 不得落原始 sessionId')

  // C. catalogSize 上限：catalogMaxSkills=1 时同时命中的两个技能只能留一个，被挤掉的再命中回到 first。
  const dataDirC = newDataDir()
  const toolsC = createTools({ dataDir: dataDirC, autoBind: false, catalogMaxSkills: 1 })
  const recallC = toolOf(toolsC, 'engram_recall')
  const slugC1 = seedSkill(toolsC, { intent: INTENT_A, typeName: '环境 / 部署', skillName: '上限 A R5', body: bodyWith(MARK_A) })
  const slugC2 = seedSkill(toolsC, { intent: INTENT_B, typeName: '课件 / PPT', skillName: '上限 B R5', body: bodyWith(MARK_B) })
  const hostC = newHost('usage-cap')
  const c1 = recallC.execute({ intent: INTENT_A }, hostC.exec)
  const c2 = recallC.execute({ intent: INTENT_B }, hostC.exec)
  assert.deepEqual(c1.give, { state: 'first', reason: 'first' })
  assert.deepEqual(c2.give, { state: 'first', reason: 'first' })
  const rowsC = hitRows(dataDirC)
  assert.equal(rowsC.length, 2)
  for (const row of rowsC) {
    assert.equal(row.catalogSize, 1, `catalogMaxSkills=1 时 catalogSize 必须恒为 1，实际 ${row.catalogSize}`)
    assert.equal(row.catalog, true)
  }
  const c3 = recallC.execute({ intent: INTENT_A }, hostC.exec)
  assert.equal(c3.mode, 'skill', '被挤出注册表的技能再次命中必须重给全文')
  assert.deepEqual(c3.give, { state: 'first', reason: 'first' }, 'LRU 挤掉后没有旧版本 → first')
  assert.equal(c3.skill.id, slugC1)
  const rowC3 = hitRows(dataDirC).at(-1)
  assert.equal(rowC3.catalogSize, 1)
  assert.equal(rowC3.reused, 'first')
  assert.notEqual(slugC1, slugC2)
})

/* -------------------------------------------------------------------------- */
/* 5. skillCatalog 热切换：关闭期不得刷新 givenAt；关闭 + load 不得绕过总开关   */
/* -------------------------------------------------------------------------- */

await check('5 热切换：关闭期不刷新 givenAt（关闭期被压缩 → 重开后 shadowed 重给）；关闭 + load 不绕过开关', () => {
  const dataDir = newDataDir()
  const config = { dataDir, autoBind: false }
  const tools = createTools(config)
  const recall = toolOf(tools, 'engram_recall')
  seedSkill(tools, { intent: INTENT_A, typeName: '环境 / 部署', skillName: '热切换 R5', body: bodyWith(MARK_A) })
  const host = newHost('toggle')
  const first = recall.execute({ intent: INTENT_A }, host.exec)
  assert.deepEqual(first.give, { state: 'first', reason: 'first' })
  simulateHostAppend(host, [20, 21])

  // 关闭总开关：立即回退全文；load:true 也不得绕过总开关造出三态。
  config.skillCatalog = false
  const offLoad = recall.execute({ intent: INTENT_A, load: true }, host.exec)
  assert.equal(offLoad.mode, 'skill', 'skillCatalog=false 时 load:true 仍只是普通全文')
  assert.equal(offLoad.give, undefined, '关闭时不得出现三态判定（load 也不能绕过总开关）')
  assert.ok(offLoad.skill.body.includes(MARK_A), '关闭时必须给完整正文')
  const offRow = recallRows(dataDir).at(-1)
  for (const key of ['reused', 'reuseReason', 'bodyHash', 'session', 'catalog', 'catalogSize']) {
    assert.equal(offRow[key], undefined, `skillCatalog=false 时 usage 不应出现 ${key}`)
  }

  // 关闭期间首给结果被压缩遮罩（seq 20 移出可见面）：重新开启后必须判 shadowed，而不是复用。
  host.session.surface.nodes = host.session.surface.nodes.filter((seq) => seq !== 20)
  config.skillCatalog = true
  const regenerated = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(regenerated.mode, 'skill', '关闭期的调用不得刷新注册表：重开后旧全文不可见 → 重给')
  assert.deepEqual(regenerated.give, { state: 'regive', reason: 'shadowed' }, '关闭期没有刷新 givenAt，重开后必须按 shadowed 重给')
  assert.ok(String(regenerated.regiveNote).includes('压缩'), 'shadowed 重给必须提示上文可能被压缩')
  assert.ok(regenerated.skill.body.includes(MARK_A))
  const regenRow = hitRows(dataDir).at(-1)
  assert.equal(regenRow.reused, 'regive')
  assert.equal(regenRow.reuseReason, 'shadowed')
  assert.equal(regenRow.catalog, true)
  assert.equal(regenRow.catalogSize, 1)

  // 重给之后恢复常态：再命中（可见）就是复用。
  simulateHostAppend(host, [21, 22, 23])
  const back = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(back.mode, 'skill-reuse', '重开并重给后应恢复复用')
  assert.ok(jsonLength(back) <= 400)
  assert.equal(hitRows(dataDir).at(-1).reused, 'reuse')
})

/* -------------------------------------------------------------------------- */
/* 6. 错误分支不污染注册表（新断言：坏 slug 形态 / 双技能不挤掉 / 不刷新 givenAt） */
/* -------------------------------------------------------------------------- */

await check('6 错误分支：路径式/嵌套/空前缀坏 slug 只报 no-such；双技能不被挤掉；错误不刷新 givenAt', () => {
  const dataDir = newDataDir()
  const tools = createTools({ dataDir, autoBind: false })
  const recall = toolOf(tools, 'engram_recall')
  const slugA = seedSkill(tools, { intent: INTENT_A, typeName: '环境 / 部署', skillName: '错误 A R5', body: bodyWith(MARK_A) })
  const slugB = seedSkill(tools, { intent: INTENT_B, typeName: '课件 / PPT', skillName: '错误 B R5', body: bodyWith(MARK_B) })
  const host = newHost('error')
  const a1 = recall.execute({ intent: INTENT_A }, host.exec)
  assert.deepEqual(a1.give, { state: 'first', reason: 'first' })
  simulateHostAppend(host, [20, 21])
  const b1 = recall.execute({ intent: INTENT_B }, host.exec)
  assert.deepEqual(b1.give, { state: 'first', reason: 'first' })
  simulateHostAppend(host, [20, 21, 22, 23])
  const rowsBefore = recallRows(dataDir).length

  // A. 坏 slug 各种形态：路径式 / 嵌套 / 只有前缀 → 一律 no-such-skill，不抛错、不越界读文件。
  for (const tried of ['../escape', 'a/b', 'skill:', '不存在的技能']) {
    let out
    assert.doesNotThrow(() => { out = recall.execute({ skill: tried }, host.exec) }, `坏 slug 不得抛错：${tried}`)
    assert.deepEqual(out, { error: 'no-such-skill', tried }, `坏 slug 必须明确 no-such-skill：${tried}`)
  }
  // 带 intent 的坏 skill：同样在查找阶段返回，不得退回 intent 检索。
  assert.deepEqual(
    recall.execute({ intent: INTENT_A, skill: 'skill:no-such-r5' }, host.exec),
    { error: 'no-such-skill', tried: 'skill:no-such-r5' },
  )
  assert.equal(recallRows(dataDir).length, rowsBefore, '错误分支全在查找阶段返回，不得写 usage 行')

  // B. 已命中两个技能的会话：错误之后两条都仍是复用，catalogSize 不虚增、不被挤掉。
  const afterErrors = recall.execute({ intent: INTENT_A }, host.exec)
  const afterErrors2 = recall.execute({ intent: INTENT_B }, host.exec)
  for (const [label, out] of [['A', afterErrors], ['B', afterErrors2]]) {
    assert.equal(out.mode, 'skill-reuse', `错误之后技能 ${label} 必须仍是复用`)
    assert.ok(jsonLength(out) <= 400)
  }
  const rows = hitRows(dataDir)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'reuse', 'reuse'], '错误分支不得写命中行')
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 2, 2], '错误分支不得让 catalogSize 虚增或挤掉已命中技能')
  assert.ok(rows.every((row) => String(row.skill) !== '../escape'), 'usage 不得记录被查找的坏 slug')

  // C. 错误分支不刷新 givenAt：错误期间首给结果被压缩遮罩，下一次命中必须 shadowed 重给。
  host.session.surface.nodes = host.session.surface.nodes.filter((seq) => seq !== 20)
  const shadowed = recall.execute({ intent: INTENT_A }, host.exec)
  assert.equal(shadowed.mode, 'skill', '错误期间没刷新 givenAt：旧全文不可见 → 重给')
  assert.deepEqual(shadowed.give, { state: 'regive', reason: 'shadowed' })
  assert.ok(shadowed.skill.body.includes(MARK_A))
  assert.equal(hitRows(dataDir).at(-1).reuseReason, 'shadowed')

  // D. 全新会话先报错再正常取：仍是 first，catalogSize 从 0 起算不被错误虚增。
  const fresh = newHost('error-fresh')
  assert.deepEqual(recall.execute({ skill: '../escape' }, fresh.exec), { error: 'no-such-skill', tried: '../escape' })
  const freshFirst = recall.execute({ skill: slugB }, fresh.exec)
  assert.deepEqual(freshFirst.give, { state: 'first', reason: 'first' }, '错误分支不得在全局留下已给过的假状态')
  assert.ok(freshFirst.skill.body.includes(MARK_B))
  assert.equal(hitRows(dataDir).at(-1).catalogSize, 1, '新会话错误后首次命中 catalogSize 必须是 1')
  assert.ok(!readUsageText(dataDir).includes('"error":"no-such-skill"'), 'no-such-skill 在查找阶段返回，不得落 usage')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
