/**
 * 迭代 0.21.3 · 第 1 轮 · 模拟真实使用（多轮剧本）
 *
 * 本轮验的是「主分类口径」在真实回合里的表现（计划书 v1.2 §0.1 D1~D4 / §14 九项 / §21.1 / §22）：
 *   ① 一个完整回合：自动记录（origin=auto）写一条 → 下一轮 engram_recall 能查到它、类型不是未分类；
 *   ② 用户说「这条分类错了」→ 模型带正确 typeName 覆盖同一条 → updated、类型改对、hits 累加；
 *   ③ 连续 10 轮自动/手动混合写入 → 统计未分类占比与回执提示覆盖率；
 *   ④ autoAssign=false → 自动记录全落未分类；手动行为不变；改回 true 恢复；
 *   ⑤ autoRouteMinScore 0.99 → 自动也不归族；调回 0.08 → 同一意图恢复；
 *   ⑥ 影子开跑 5 次召回 → usage 里 5 行 shadow，overlapAt5 与各自 tagTop/typeTop 手算一致；
 *   ⑦ 提示段补了主分类引导，瘦身档仍 ≤160 字符；
 *   ⑧ 自动记录未分类回执不冒充「补一次 typeName」，手动未分类仍给该提示。
 *
 * 剧本写法：自动记录走 `buildAutoRecord`（auto-record.js 生成 origin='auto' 的入参）→
 * `engram_record.execute`，与宿主 turn-stopping 钩子同一条路径，不是手工拼 args。
 *
 * Run: node kernel/tests/iter-0213-r1-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore, readUsage, renderHint, writeStore } from '../store.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import { routeCluster, AUTO_ROUTE_MIN_SCORE } from '../cluster.js'
import { buildAutoRecord } from '../auto-record.js'

const defineTool = (definition) => definition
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r1-simuse-'))

function agentOf(config = {}) {
  const dir = config.dataDir === undefined ? newDir() : config.dataDir
  const tools = buildTools(defineTool, { ...config, dataDir: dir })
  const call = (name, args) => {
    const tool = tools.find((item) => item.name === name)
    if (tool === undefined) throw new Error(`没有这个工具：${name}`)
    return tool.execute(args)
  }
  return { dir, tools, call, record: (args) => call('engram_record', args), recall: (args) => call('engram_recall', args) }
}

/** 与 auto-record.js 的 turn-stopping 同路径：buildAutoRecord 造 origin='auto' 入参。 */
function autoTurn(intent, file) {
  const args = buildAutoRecord({
    sessionId: 'sess-r1-simuse',
    turn: 2,
    cwd: 'C:/work/demo',
    intent,
    tools: [{ name: 'write', args: { path: file } }],
  })
  assert.ok(args !== null, `buildAutoRecord 应给出一条自动记录入参：${intent}`)
  return args
}

/** 前置造同族经验：3 条独立任务（不同 taskId，簇计数才不是 1）。 */
function seedFamily(agent, typeName = '测试迭代') {
  const rows = [
    ['黑盒测试第 1 轮：技能复用回执与三态', '只走工具入口调用，逐条断言回执三态'],
    ['黑盒测试第 2 轮：技能复用回执与三态', '只走工具入口调用，核对 usage 契约'],
    ['黑盒测试第 3 轮：技能复用回执与三态', '只走工具入口调用，比对影子字段'],
  ]
  rows.forEach(([intent, action], index) => {
    const out = agent.record({ intent, action, outcome: 'success', typeName, taskId: `task-seed-${index + 1}` })
    assert.equal(out.action, 'added', `前置同族经验应新增：${intent} → ${out.action}`)
  })
}

const visibleRows = (dir) => readStore(dir).experiences.filter((row) => !row.deleted_at && !row.superseded_by && !row.retired_at)

await check('① 完整回合：自动记录（origin=auto）写一条 → 下一轮召回查到它、类型不是未分类', () => {
  // 默认配置口径（0.21.3 计划书 §22.1）：路由 on / 自动归族开 / 门槛 0.08。
  assert.equal(ENGINE_CONFIG_DEFAULTS.routing, 'on')
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoAssign, true)
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRouteMinScore, 0.08)
  assert.equal(AUTO_ROUTE_MIN_SCORE, 0.08)

  const agent = agentOf()
  seedFamily(agent)
  const probeIntent = '黑盒测试第 4 轮：技能复用回执'
  const before = routeCluster(readStore(agent.dir), probeIntent)
  assert.ok(before.score >= AUTO_ROUTE_MIN_SCORE, `前置同族分数应过 0.08：${before.score}`)

  const auto = autoTurn(probeIntent, 'kernel/tests/round4.mjs')
  assert.equal(auto.origin, 'auto', 'auto-record 必须带 origin=auto')
  assert.equal(auto.typeName, undefined, '自动记录入参不该自带类型（路由是唯一来源）')
  const receipt = agent.record(auto)
  assert.equal(receipt.action, 'added')
  assert.notEqual(receipt.typeName, '未分类', `自动记录应归族：${JSON.stringify(receipt).slice(0, 240)}`)
  assert.ok(receipt.routedCluster !== undefined, '自动记录归族要带 routedCluster')
  assert.ok(receipt.routedCluster.score >= AUTO_ROUTE_MIN_SCORE, `路由分数 ${receipt.routedCluster.score} 应 ≥ 门槛`)

  const recalled = agent.recall({ intent: '黑盒测试：技能复用回执', detail: true, limit: 8 })
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === receipt.id))
  assert.ok(hit !== undefined, `下一轮应召回这条自动记录（${receipt.id}）`)
  assert.notEqual(hit.typeName, '未分类', `召回到的自动记录类型仍是未分类：${hit.typeName}`)
  console.log(`   · 自动记录归族「${receipt.typeName}」（score ${receipt.routedCluster.score}，门槛 ${AUTO_ROUTE_MIN_SCORE}），下一轮召回命中`)
})

await check('② 用户说「这条分类错了」→ 带正确 typeName 覆盖同一条：updated、类型改对、hits 累加', () => {
  const agent = agentOf()
  const first = agent.record({ intent: '把迭代报告归档一下', action: '按日期重命名后移动到 docs', outcome: 'success', typeName: '工作台整理' })
  assert.equal(first.action, 'added')
  const second = agent.record({ intent: '把迭代报告归档一下', action: '按日期重命名后移动到 docs', outcome: 'success', typeName: '内容' })
  const rows = visibleRows(agent.dir)
  console.log(`   · 实际：二次记录 action=${second.action}、id=${second.id}、typeName=${second.typeName}、hits=${second.hits}；原条 ${first.id}（${first.typeName}，hits ${first.hits}）；可见 ${rows.length} 条（${rows.map((row) => row.typeName).join(' / ')}）`)
  assert.equal(
    second.action,
    'updated',
    `实际 action=${second.action}；落盘可见 ${rows.length} 条（${rows.map((row) => row.typeName).join(' / ')}）——用户纠正分类后应原地改类型，不是新开一条`,
  )
  assert.equal(second.id, first.id, '纠正分类应落在同一条经验上')
  assert.equal(second.typeName, '内容')
  assert.equal(second.hits, 2, `hits 应累加：实际 ${second.hits}`)
  assert.equal(rows.length, 1, `纠正后可见条数应仍是 1：${rows.length}`)
})

await check('③ 连续 10 轮自动/手动混合写入：未分类占比与回执提示覆盖率（数字见输出）', () => {
  const agent = agentOf()
  seedFamily(agent)
  const plan = [
    { kind: 'auto', intent: '黑盒测试第 11 轮：技能复用回执', file: 'kernel/tests/round11.mjs' },
    { kind: 'manual', intent: '给控制台加一列导出按钮', action: '改表格列定义', typeName: '开发' },
    { kind: 'auto', intent: '整理桌面的截图文件', file: 'docs/shots.md' },
    { kind: 'manual', intent: '把会议纪要排版成正式文档', action: '统一标题层级与字号' },
    { kind: 'auto', intent: '规划下个月的排期表', file: 'docs/plan.md' },
    { kind: 'manual', intent: '清理旧日志目录', action: '按大小排序后归档', typeName: '运维' },
    { kind: 'auto', intent: '黑盒测试第 12 轮：影子字段核对', file: 'kernel/tests/round12.mjs' },
    { kind: 'manual', intent: '解释召回排序的打分原理', action: '按相似度与 G 分层说明' },
    { kind: 'auto', intent: '写一封给合作方的周报邮件', file: 'docs/mail.md' },
    { kind: 'manual', intent: '对比两份离线包的体积差异', action: '逐项列出差异' },
  ]
  const rounds = plan.map((round, index) => {
    const receipt = round.kind === 'auto'
      ? agent.record(autoTurn(round.intent, round.file))
      : agent.record({
        intent: round.intent,
        action: round.action,
        outcome: 'success',
        ...(round.typeName === undefined ? {} : { typeName: round.typeName }),
      })
    return { round: index + 1, kind: round.kind, intent: round.intent, receipt }
  })
  assert.equal(rounds.length, 10)
  // 10 轮都应是独立可见条（同意图近似做法会被合并/取代，统计就不可信）。
  const stored = visibleRows(agent.dir)
  assert.equal(stored.length, 13, `前置 3 条 + 10 轮应可见 13 条，实际 ${stored.length}：${stored.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)

  const autoRounds = rounds.filter((item) => item.kind === 'auto')
  const manualRounds = rounds.filter((item) => item.kind === 'manual')
  const unclassified = rounds.filter((item) => item.receipt.typeName === '未分类')
  const manualUnclassified = unclassified.filter((item) => item.kind === 'manual')
  const autoUnclassified = unclassified.filter((item) => item.kind === 'auto')
  const manualWarned = manualUnclassified.filter((item) => String(item.receipt.typeWarning || '').includes('本条未分类'))
  const autoWithManualWording = autoUnclassified.filter((item) => String(item.receipt.typeWarning || '').includes('能分就再补一次'))
  const autoRouted = autoRounds.filter((item) => item.receipt.typeName !== '未分类')
  const ratio = unclassified.length / rounds.length
  const hintCoverage = manualUnclassified.length === 0 ? 0 : manualWarned.length / manualUnclassified.length
  console.log(`   · 10 轮：自动 ${autoRounds.length} / 手动 ${manualRounds.length}；自动归族 ${autoRouted.length}/${autoRounds.length}`)
  console.log(`   · 未分类 ${unclassified.length}/10（${(ratio * 100).toFixed(0)}%）；手动未分类回执提示 ${manualWarned.length}/${manualUnclassified.length}（覆盖率 ${(hintCoverage * 100).toFixed(0)}%）`)
  console.log(`   · 自动未分类 ${autoUnclassified.length} 条，出现「补一次 typeName」措辞的 ${autoWithManualWording.length} 条（应为 0）`)

  // 统计口径要能自证：手动未分类必须 100% 有提示；自动未分类不冒充人工提示。
  assert.ok(manualUnclassified.length >= 1, '剧本应包含手动未分类回合')
  assert.equal(manualWarned.length, manualUnclassified.length, '手动未分类回合应 100% 带回执提示')
  assert.equal(autoWithManualWording.length, 0, '自动未分类回执不该教模型补 typeName')
  assert.ok(autoRouted.length >= 1, '剧本应至少有一轮自动记录成功归族（否则测不到 D3 归族）')
  assert.ok(ratio > 0 && ratio < 1, `未分类占比应在 (0,1) 内：${ratio}`)
})

await check('④ autoAssign=false：自动记录全落未分类，手动行为不变；改回 true 恢复', () => {
  const dir = newDir()
  const off = agentOf({ dataDir: dir, autoAssign: false })
  seedFamily(off)
  const autoOff = off.record(autoTurn('黑盒测试第 21 轮：技能复用回执', 'kernel/tests/r21.mjs'))
  assert.equal(autoOff.typeName, '未分类', `autoAssign=false 时自动记录不该归族：${JSON.stringify(autoOff).slice(0, 200)}`)
  assert.equal(autoOff.routedCluster, undefined, '关掉自动归族时不该有 routedCluster')

  // 手动行为不变：给了类型就落类型，没给就未分类 + 回执提示。
  const manualTyped = off.record({ intent: '给召回面板加一行统计', action: '在表尾插入汇总行', outcome: 'success', typeName: '开发' })
  assert.equal(manualTyped.typeName, '开发')
  const manualBare = off.record({ intent: '快速整理下载目录', action: '按扩展名分组', outcome: 'success' })
  assert.equal(manualBare.typeName, '未分类')
  assert.ok(String(manualBare.typeWarning || '').includes('本条未分类'), `手动未分类仍应提示：${manualBare.typeWarning}`)

  // 改回 true（同一份库，新工具实例＝重启插件后的配置）：自动记录恢复归族。
  const on = agentOf({ dataDir: dir, autoAssign: true })
  const autoOn = on.record(autoTurn('黑盒测试第 22 轮：技能复用回执', 'kernel/tests/r22.mjs'))
  assert.notEqual(autoOn.typeName, '未分类', `改回 true 后自动记录应归族：${JSON.stringify(autoOn).slice(0, 200)}`)
  assert.ok(autoOn.routedCluster !== undefined, '恢复后要带 routedCluster')
  console.log(`   · autoAssign=false → 自动落「未分类」；手动给类型仍落「开发」；改回 true → 自动归族「${autoOn.typeName}」`)
})

await check('⑤ autoRouteMinScore 0.99 → 自动也不归族；调回 0.08 → 同一意图恢复', () => {
  const dir = newDir()
  const high = agentOf({ dataDir: dir, autoRouteMinScore: 0.99 })
  seedFamily(high)
  const intent = '黑盒测试：技能复用回执'
  const score = routeCluster(readStore(dir), intent).score
  assert.ok(score >= AUTO_ROUTE_MIN_SCORE && score < 0.99, `同一意图的分数应落在 [0.08, 0.99)：${score}`)

  const blocked = high.record(autoTurn(intent, 'kernel/tests/thr-high.mjs'))
  assert.equal(blocked.typeName, '未分类', `门槛 0.99 时自动记录不该归族（分数 ${score}）：${JSON.stringify(blocked).slice(0, 200)}`)
  assert.equal(blocked.routedCluster, undefined)

  const low = agentOf({ dataDir: dir, autoRouteMinScore: 0.08 })
  const allowed = low.record(autoTurn(intent, 'kernel/tests/thr-low.mjs'))
  assert.notEqual(allowed.typeName, '未分类', `门槛调回 0.08 后同一意图应归族：${JSON.stringify(allowed).slice(0, 200)}`)
  assert.ok(allowed.routedCluster !== undefined)
  assert.ok(allowed.routedCluster.score >= AUTO_ROUTE_MIN_SCORE)

  // 两次写入都保留：门槛变化只影响「这一次」，不回头改老条。
  const rows = visibleRows(dir)
  assert.ok(rows.some((row) => row.id === blocked.id && row.typeName === '未分类'), '门槛卡住的那条应保持未分类')
  assert.ok(rows.some((row) => row.id === allowed.id && row.typeName !== '未分类'), '恢复后的那条应是归族类型')
  console.log(`   · 同一意图分数 ${score}：门槛 0.99 → 未分类；门槛 0.08 → 「${allowed.typeName}」（score ${allowed.routedCluster.score}）`)
})

await check('⑥ 影子开跑 5 次召回：usage 5 行 shadow，overlapAt5 与各自 tagTop/typeTop 手算一致', () => {
  const agent = agentOf()
  const base = { intent: '提交并校验 PPT 课件', outcome: 'success', typeName: 'PPT / 课件', kind: 'step', taskId: 'task-shadow-r1', stepTotal: 3 }
  agent.record({ ...base, stepIndex: 1, action: '甲：先提交再校验', context: ['提交', 'PPT'] })
  agent.record({ ...base, stepIndex: 2, action: '乙：只校验', context: ['校验'] })
  agent.record({ ...base, stepIndex: 3, action: '丙：写课件', context: ['课件'] })

  for (let index = 0; index < 5; index += 1) {
    agent.recall({ intent: '提交并校验 PPT 课件', tagShadow: true })
  }
  const rows = readUsage(agent.dir, 100).filter((row) => row.tool === 'engram_recall')
  assert.equal(rows.length, 5, `应有 5 行 engram_recall usage，实际 ${rows.length}`)
  rows.forEach((row, index) => {
    assert.ok(row.shadow !== undefined, `第 ${index + 1} 行 usage 缺 shadow：${JSON.stringify(row).slice(0, 160)}`)
    assert.equal('tagShadow' in row, false, '落盘字段叫 shadow，不叫 tagShadow')
    const shadow = row.shadow
    assert.ok(Array.isArray(shadow.tagTop) && shadow.tagTop.length <= 5, 'tagTop 只存 top5')
    assert.ok(Array.isArray(shadow.typeTop) && shadow.typeTop.length <= 5, 'typeTop 只存 top5')
    assert.ok(shadow.tagTop.every((id) => typeof id === 'string' && id !== ''), 'tagTop 只存 id')
    const manual = shadow.tagTop.filter((id) => shadow.typeTop.includes(id)).length
    assert.equal(shadow.overlapAt5, manual, `第 ${index + 1} 行 overlapAt5=${shadow.overlapAt5} 与手算 ${manual} 不一致`)
  })
  assert.ok(rows.every((row) => row.shadow.tagTop.length > 0), '带标签的剧本下 5 行 tagTop 都不该为空')
  assert.ok(rows[0].shadow.overlapAt5 > 0, '该剧本下标签 top5 与旧路由 top5 应有重合')
  console.log(`   · 5 行 shadow 全部对齐手算；首行 overlapAt5=${rows[0].shadow.overlapAt5}（tagTop ${rows[0].shadow.tagTop.length} / typeTop ${rows[0].shadow.typeTop.length}）`)
})

await check('⑦ 提示段补了主分类引导，瘦身档仍 ≤160 字符', () => {
  const agent = agentOf()
  seedFamily(agent)
  const hint = renderHint({ dataDir: agent.dir, hintMode: 'slim', hintSkills: false }, 1400)
  assert.ok(hint.includes('主分类'), `提示段缺主分类引导：${hint}`)
  assert.ok(hint.includes('分不出才留空'), `提示段缺 D1 定稿措辞：${hint}`)
  assert.ok(hint.length <= 160, `瘦身档（无 pending）实际 ${hint.length} 字符：${hint}`)

  // 有 pending 时守 320 上限，引导句不能被 pending 行挤掉。
  const store = readStore(agent.dir)
  store.experiences.push({
    id: 'ex_pending_r1',
    intent: '待判定样例：补一个主分类',
    action: '先记待判定',
    outcome: 'unknown',
    G: 0,
    ts: '2026-11-17T00:00:00.000Z',
    typeId: 'ty_other',
    typeName: '未分类',
    verdict: 'pending',
    registeredAt: '2026-11-17T00:00:00.000Z',
    hits: 1,
  })
  writeStore(agent.dir, store)
  const withPending = renderHint({ dataDir: agent.dir, hintMode: 'slim', hintSkills: false }, 1400)
  assert.ok(withPending.includes('分不出才留空'), '有 pending 时主分类引导也要在')
  assert.ok(withPending.length <= 320, `瘦身档（有 pending）实际 ${withPending.length} 字符：${withPending}`)
  console.log(`   · 瘦身档长度：无 pending ${hint.length} / 有 pending ${withPending.length}（预算 160 / 320）`)
})

await check('⑧ 自动记录未分类回执不冒充「补一次 typeName」；手动未分类仍给该提示', () => {
  const agent = agentOf()
  seedFamily(agent)
  const autoReceipt = agent.record(autoTurn('整理桌面的截图文件', 'docs/shots-later.md'))
  assert.equal(autoReceipt.typeName, '未分类')
  assert.equal(autoReceipt.routedCluster, undefined)
  assert.equal(
    String(autoReceipt.typeWarning || '').includes('能分就再补一次'),
    false,
    `自动记录回执不该教模型补 typeName：${autoReceipt.typeWarning}`,
  )

  const manualReceipt = agent.record({ intent: '把会议纪要排版成正式文档', action: '统一标题层级', outcome: 'success' })
  assert.equal(manualReceipt.typeName, '未分类')
  assert.ok(String(manualReceipt.typeWarning || '').includes('本条未分类'), `手动未分类要给 D1 提示：${manualReceipt.typeWarning}`)
  assert.ok(String(manualReceipt.typeWarning || '').includes('typeName'))
  console.log(`   · 自动回执 typeWarning=${JSON.stringify(autoReceipt.typeWarning)}；手动回执含 D1 提示`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
