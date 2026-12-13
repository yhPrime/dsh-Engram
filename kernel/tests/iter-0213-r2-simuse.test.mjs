/**
 * 迭代 0.21.3 · 第 2 轮 · 模拟真实使用（多轮剧本）
 *
 * 本轮验的是「主分类口径」在**连续多个真实回合**里的表现（计划书 v1.2 §0.1 D1~D4 / §14 九项 / §21.1 / §22）：
 *   ① 一个完整回合：自动记录（origin=auto）写一条 → 下一轮换个说法 engram_recall 仍能查到它、类型不是未分类；
 *   ② 用户说「这条分类错了」→ 模型带正确 typeName 覆盖同一条 → updated、类型改对、hits 累加、不留旧条；
 *   ③ 连续 10 轮自动/手动混合写入 → 统计未分类占比与「回执提示覆盖率」（数字见输出）；
 *   ④ 设置页把 autoAssign 关掉（同一工具实例，不重启）→ 自动记录全落未分类；手动行为不变；改回 true 恢复；
 *   ⑤ 设置页把 autoRouteMinScore 调到 0.99 → 自动也不归族；调回 0.08 → 同一意图恢复；
 *   ⑥ 影子开跑 5 次召回 → usage 里 5 行 shadow，overlapAt5 与各自 tagTop/typeTop 手算一致；
 *   ⑦ 提示段（下一轮模型真正看到的那行）带主分类引导，瘦身档仍 ≤160 字符。
 *
 * 与 R1 的区别（同角度不同剧本）：
 *   - 自动记录统一走 `buildAutoRecord`（auto-record.js 的纯函数，宿主 turn-stopping 同款入口）生成入参，
 *     不手工拼 `args.origin`；
 *   - ④⑤ 不再「新起一个工具实例＝重启」，而是复刻 `kernel/plugin.js:35-41` 的 Proxy 配置：
 *     每次读键都重新读 `$DSH_HOME/engram/settings.json`，用 `writeEngineConfig` 改设置，
 *     **同一实例、下一次写入即生效**（真实宿主里用户改设置页后正是这条路径）；
 *   - ① 的下一轮召回想用户换个说法，而不是把原 intent 原样再喂一遍。
 *
 * 每个用例独立临时库，互不污染；不 commit/push/install/重启，不改已有测试断言、不删用例。
 *
 * Run: node kernel/tests/iter-0213-r2-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore, readUsage, renderHint } from '../store.js'
import {
  ENGINE_CONFIG_DEFAULTS,
  readSavedEngineConfig,
  settingsFile,
  writeEngineConfig,
} from '../settings.js'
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r2-simuse-'))
const newHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r2-home-'))

/** 包一层工具面：与真实调用一样只通过 execute 入口。 */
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

/**
 * 复刻 `kernel/plugin.js:35-41` 的配置读取：设置页保存的键优先，且**每次读键都重新读盘**。
 * plugin.js 用默认 env（process.env）；这里显式传 env 只为把临时 DSH_HOME 隔离出来，语义一致。
 */
function settingsAgent({ dataDir, env, rawConfig = {} }) {
  const base = { dataDir, ...rawConfig }
  const config = new Proxy({}, {
    get(_target, key) {
      const overrides = readSavedEngineConfig(env)
      if (Object.prototype.hasOwnProperty.call(overrides, String(key))) return overrides[String(key)]
      return base[key]
    },
  })
  const tools = buildTools(defineTool, config)
  const call = (name, args) => {
    const tool = tools.find((item) => item.name === name)
    if (tool === undefined) throw new Error(`没有这个工具：${name}`)
    return tool.execute(args)
  }
  return { dir: dataDir, config, tools, call, record: (args) => call('engram_record', args), recall: (args) => call('engram_recall', args) }
}

/** 与 auto-record.js 的 turn-stopping 同路径：buildAutoRecord 造 origin='auto' 入参。 */
function autoTurn(intent, file, turn = 2) {
  const args = buildAutoRecord({
    sessionId: 'sess-r2-simuse',
    turn,
    cwd: 'C:/work/demo',
    intent,
    tools: [{ name: 'write', args: { path: file } }],
  })
  assert.ok(args !== null, `buildAutoRecord 应给出一条自动记录入参：${intent}`)
  assert.equal(args.origin, 'auto', 'auto-record 必须带 origin=auto')
  assert.equal(args.typeName, undefined, '自动记录入参不该自带类型（路由是唯一来源）')
  return args
}

/** 前置造同族经验：3 条独立任务（不同 taskId），类型统一「测试迭代」。 */
function seedFamily(agent, typeName = '测试迭代') {
  const rows = [
    ['校验 0.21.3 R1 白盒报告：逐条核对证据', '逐条核对断言与实测数字'],
    ['校验 0.21.3 R2 白盒报告：逐条核对证据', '逐条核对断言与实测数字'],
    ['校验 0.21.3 R3 白盒报告：逐条核对证据', '逐条核对断言与实测数字'],
  ]
  rows.forEach(([intent, action], index) => {
    const out = agent.record({ intent, action, outcome: 'success', typeName, taskId: `task-seed-${index + 1}`, context: ['代码', '校验'] })
    assert.equal(out.action, 'added', `前置同族经验应新增：${intent} → ${out.action}`)
  })
}

const visibleRows = (dir) => readStore(dir).experiences.filter((row) => !row.deleted_at && !row.superseded_by && !row.retired_at)

await check('① 完整回合：自动记录写一条 → 下一轮换个说法召回仍查到它、类型不是未分类', () => {
  // 0.21.3 默认口径（§22.1）：路由 on / 自动归族开 / 自动门槛 0.08。
  assert.equal(ENGINE_CONFIG_DEFAULTS.routing, 'on')
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoAssign, true)
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRouteMinScore, 0.08)
  assert.equal(AUTO_ROUTE_MIN_SCORE, 0.08)

  const agent = agentOf()
  seedFamily(agent)
  const probeIntent = '校验 0.21.3 R4 白盒报告：逐条核对证据'
  const before = routeCluster(readStore(agent.dir), probeIntent, { minScore: AUTO_ROUTE_MIN_SCORE })
  assert.equal(before.fallback, false, `前置同族分数应过 0.08：${before.score}`)
  assert.ok(before.score >= AUTO_ROUTE_MIN_SCORE, `前置同族分数 ${before.score} 应 ≥ 0.08`)

  // 回合 N：自动记录落一条（模型没参与，类型只能来自词面路由）。
  const autoArgs = autoTurn(probeIntent, 'docs/R4-白盒-2026-11-17.md', 4)
  const receipt = agent.record(autoArgs)
  assert.equal(receipt.action, 'added')
  assert.notEqual(receipt.typeName, '未分类', `自动记录应归族：${JSON.stringify(receipt).slice(0, 240)}`)
  assert.ok(receipt.routedCluster !== undefined, '自动记录归族要带 routedCluster')
  assert.ok(receipt.routedCluster.score >= AUTO_ROUTE_MIN_SCORE, `路由分数 ${receipt.routedCluster.score} 应 ≥ 门槛`)
  const stored = visibleRows(agent.dir).find((row) => row.id === receipt.id)
  assert.ok(stored !== undefined, '自动记录应落盘可见')
  assert.equal(stored.origin, 'auto', `落盘来源应是 auto：${stored.origin}`)
  assert.equal(stored.typeName, receipt.typeName, '落盘类型与回执一致')

  // 回合 N+1：用户换个说法问同一件事，模型召回应命中刚才那条且类型已不是未分类。
  const recalled = agent.recall({ intent: '校验白盒报告 逐条核对证据', detail: true, limit: 8 })
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === receipt.id))
  assert.ok(hit !== undefined, `下一轮应召回这条自动记录（${receipt.id}）`)
  assert.notEqual(hit.typeName, '未分类', `召回到的自动记录类型仍是未分类：${hit.typeName}`)
  assert.equal(hit.typeName, receipt.typeName, '召回类型应与落盘一致')
  console.log(`   · 回合 N：自动记录归族「${receipt.typeName}」（score ${receipt.routedCluster.score}，门槛 ${AUTO_ROUTE_MIN_SCORE}）；回合 N+1：换说法「校验白盒报告 逐条核对证据」召回命中，类型「${hit.typeName}」`)
})

await check('② 用户说「这条分类错了」→ 带正确 typeName 覆盖同一条：updated、类型改对、hits 累加、不留旧条', () => {
  const agent = agentOf()
  seedFamily(agent)
  const autoArgs = autoTurn('校验 0.21.3 R4 白盒报告：逐条核对证据', 'docs/R4-白盒.md', 4)
  const auto = agent.record(autoArgs)
  assert.notEqual(auto.typeName, '未分类', '前置：自动记录应先归到某个类型')
  const wrongType = auto.typeName

  // 回合 N+1：用户说「这条分类错了，应该归内容」→ 模型带正确 typeName 重记同一条。
  const fixed = agent.record({
    intent: autoArgs.intent,
    action: autoArgs.action,
    outcome: 'corrected',
    typeName: '内容',
  })
  assert.equal(fixed.action, 'updated', `纠正分类应原地更新，实际 action=${fixed.action}`)
  assert.equal(fixed.id, auto.id, '纠正分类应落在同一条经验上')
  assert.equal(fixed.typeName, '内容')
  assert.equal(fixed.hits, 2, `hits 应累加：实际 ${fixed.hits}`)
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 4, `前置 3 条 + 1 条，纠正后仍应是 4 条：实际 ${rows.length}（${rows.map((row) => row.typeName).join(' / ')}）`)
  const corrected = rows.find((row) => row.id === auto.id)
  assert.equal(corrected.typeName, '内容', `落盘类型应改对：${corrected.typeName}`)
  assert.equal(corrected.hits, 2)
  assert.ok(!rows.some((row) => row.id !== auto.id && row.typeName === '内容' && row.intent === auto.intent), '不该新开一条「内容」')
  console.log(`   · 原分类「${wrongType}」→ 带 typeName 重记：action=${fixed.action}、同一 id ${fixed.id}、类型「${fixed.typeName}」、hits=${fixed.hits}、可见 ${rows.length} 条`)
})

await check('③ 连续 10 轮自动/手动混合写入：未分类占比与回执提示覆盖率（数字见输出）', () => {
  const agent = agentOf()
  seedFamily(agent)
  const plan = [
    { kind: 'auto', intent: '校验 0.21.3 R5 白盒报告：逐条核对证据', file: 'docs/R5.md' },
    { kind: 'manual', intent: '给控制台加一列导出按钮', action: '改表格列定义后跑一次测试', typeName: '开发' },
    { kind: 'auto', intent: '整理桌面的截图文件到文档目录', file: 'docs/shots.md' },
    { kind: 'manual', intent: '把会议纪要排版成正式文档', action: '统一标题层级与字号' },
    { kind: 'auto', intent: '规划下个月的排期表', file: 'docs/plan.md' },
    { kind: 'manual', intent: '清理旧日志目录', action: '按大小排序后归档', typeName: '运维' },
    { kind: 'auto', intent: '写一封给合作方的周报邮件', file: 'docs/mail.md' },
    { kind: 'manual', intent: '解释召回排序的打分原理', action: '按相似度与 G 分层说明' },
    { kind: 'auto', intent: '对比两份离线包的体积差异', file: 'docs/diff.md' },
    { kind: 'manual', intent: '翻译一份英文的产品说明书', action: '逐段翻译并校对人名' },
  ]
  const rounds = plan.map((round, index) => {
    const receipt = round.kind === 'auto'
      ? agent.record(autoTurn(round.intent, round.file, 10 + index))
      : agent.record({
        intent: round.intent,
        action: round.action,
        outcome: 'success',
        ...(round.typeName === undefined ? {} : { typeName: round.typeName }),
      })
    return { round: index + 1, kind: round.kind, intent: round.intent, receipt }
  })
  assert.equal(rounds.length, 10)
  const stored = visibleRows(agent.dir)
  assert.equal(stored.length, 13, `前置 3 条 + 10 轮应可见 13 条，实际 ${stored.length}：${stored.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)

  const autoRounds = rounds.filter((item) => item.kind === 'auto')
  const manualRounds = rounds.filter((item) => item.kind === 'manual')
  const unclassified = rounds.filter((item) => item.receipt.typeName === '未分类')
  const manualUnclassified = unclassified.filter((item) => item.kind === 'manual')
  const autoUnclassified = unclassified.filter((item) => item.kind === 'auto')
  const manualWarned = manualUnclassified.filter((item) => String(item.receipt.typeWarning || '').includes('本条未分类'))
  const autoUnclassifiedWarned = autoUnclassified.filter((item) => typeof item.receipt.typeWarning === 'string' && item.receipt.typeWarning !== '')
  const autoWithManualWording = autoUnclassified.filter((item) => String(item.receipt.typeWarning || '').includes('能分就再补一次'))
  const autoRouted = autoRounds.filter((item) => item.receipt.typeName !== '未分类')
  const ratio = unclassified.length / rounds.length
  const manualCoverage = manualUnclassified.length === 0 ? 0 : manualWarned.length / manualUnclassified.length
  const overallCoverage = unclassified.length === 0 ? 0 : (manualWarned.length + autoUnclassifiedWarned.length) / unclassified.length
  console.log(`   · 10 轮：自动 ${autoRounds.length} / 手动 ${manualRounds.length}；自动归族 ${autoRouted.length}/${autoRounds.length}`)
  console.log(`   · 未分类 ${unclassified.length}/10（${(ratio * 100).toFixed(0)}%）；手动未分类回执提示 ${manualWarned.length}/${manualUnclassified.length}（覆盖率 ${(manualCoverage * 100).toFixed(0)}%）；整体未分类含提示 ${manualWarned.length + autoUnclassifiedWarned.length}/${unclassified.length}（${(overallCoverage * 100).toFixed(0)}%）`)
  console.log(`   · 自动未分类 ${autoUnclassified.length} 条，出现「补一次 typeName」措辞的 ${autoWithManualWording.length} 条（应为 0）`)

  // 统计口径要能自证：手动未分类必须 100% 有提示；自动未分类不冒充人工提示。
  assert.ok(manualUnclassified.length >= 2, `剧本应包含多条手动未分类回合：${manualUnclassified.length}`)
  assert.equal(manualWarned.length, manualUnclassified.length, '手动未分类回合应 100% 带回执提示')
  assert.equal(autoWithManualWording.length, 0, '自动未分类回执不该教模型补 typeName')
  assert.ok(autoRouted.length >= 1, '剧本应至少有一轮自动记录成功归族（否则测不到 D3 归族）')
  assert.ok(autoUnclassified.length >= 1, '剧本应至少有一轮自动记录落未分类（否则测不到不归族）')
  assert.ok(ratio > 0 && ratio < 1, `未分类占比应在 (0,1) 内：${ratio}`)
})

await check('④ 设置页关 autoAssign（同一实例、不重启）→ 自动全落未分类；手动不变；改回 true 恢复', () => {
  const home = newHome()
  const env = { DSH_HOME: home }
  const dir = newDir()
  const agent = settingsAgent({ dataDir: dir, env })
  seedFamily(agent)

  // 用户在设置页关掉「自动记录归族」：写 settings.json（plugin.js 的 Proxy 下一次读键即生效）。
  writeEngineConfig({ autoAssign: false }, env)
  assert.equal(readSavedEngineConfig(env).autoAssign, false)
  assert.ok(fs.existsSync(settingsFile(env)), `设置文件应在：${settingsFile(env)}`)
  assert.ok(settingsFile(env).startsWith(home), `设置必须落在临时 DSH_HOME 内：${settingsFile(env)}`)

  const autoOff = agent.record(autoTurn('校验 0.21.3 R5 白盒报告：逐条核对证据', 'docs/R5-off.md', 5))
  assert.equal(autoOff.typeName, '未分类', `autoAssign=false 时自动记录不该归族：${JSON.stringify(autoOff).slice(0, 200)}`)
  assert.equal(autoOff.routedCluster, undefined, '关掉自动归族时不该有 routedCluster')

  // 手动行为不变：给了类型就落类型，没给就未分类 + 定稿提示。
  const manualTyped = agent.record({ intent: '给召回面板加一行统计', action: '在表尾插入汇总行', outcome: 'success', typeName: '开发' })
  assert.equal(manualTyped.typeName, '开发')
  const manualBare = agent.record({ intent: '快速整理下载目录', action: '按扩展名分组', outcome: 'success' })
  assert.equal(manualBare.typeName, '未分类')
  assert.ok(String(manualBare.typeWarning || '').includes('本条未分类'), `手动未分类仍应提示：${manualBare.typeWarning}`)

  // 用户改回 true：还是同一个工具实例，下一次自动记录就恢复归族。
  writeEngineConfig({ autoAssign: true }, env)
  assert.equal(readSavedEngineConfig(env).autoAssign, true)
  const autoOn = agent.record(autoTurn('校验 0.21.3 R6 白盒报告：逐条核对证据', 'docs/R6-on.md', 6))
  assert.notEqual(autoOn.typeName, '未分类', `改回 true 后自动记录应归族：${JSON.stringify(autoOn).slice(0, 200)}`)
  assert.ok(autoOn.routedCluster !== undefined, '恢复后要带 routedCluster')
  // 全部写入必须落在这个临时库里（证明上面的设置只影响临时 DSH_HOME，不碰真实库）。
  assert.equal(visibleRows(dir).length, 7, `本库应可见 3 前置 + 4 条记录 = 7 条，实际 ${visibleRows(dir).length}`)
  console.log(`   · 同一实例：settings.autoAssign=false → 自动落「未分类」；手动给类型仍落「开发」；settings.autoAssign=true → 下一条自动记录归族「${autoOn.typeName}」（无需重启）`)
})

await check('⑤ 设置页把 autoRouteMinScore 调到 0.99 → 自动也不归族；调回 0.08 → 同一意图恢复', () => {
  const home = newHome()
  const env = { DSH_HOME: home }
  const dir = newDir()
  const agent = settingsAgent({ dataDir: dir, env })
  seedFamily(agent)
  const intent = '校验 0.21.3 R4 白盒报告：逐条核对证据'
  const score = routeCluster(readStore(dir), intent, { minScore: AUTO_ROUTE_MIN_SCORE }).score
  assert.ok(score >= AUTO_ROUTE_MIN_SCORE && score < 0.99, `同一意图的分数应落在 [0.08, 0.99)：${score}`)

  writeEngineConfig({ autoRouteMinScore: 0.99 }, env)
  assert.equal(readSavedEngineConfig(env).autoRouteMinScore, 0.99)
  const blocked = agent.record(autoTurn(intent, 'docs/thr-high.md', 7))
  assert.equal(blocked.typeName, '未分类', `门槛 0.99 时自动记录不该归族（分数 ${score}）：${JSON.stringify(blocked).slice(0, 200)}`)
  assert.equal(blocked.routedCluster, undefined)

  writeEngineConfig({ autoRouteMinScore: 0.08 }, env)
  assert.equal(readSavedEngineConfig(env).autoRouteMinScore, 0.08)
  const allowed = agent.record(autoTurn(intent, 'docs/thr-low.md', 8))
  assert.notEqual(allowed.typeName, '未分类', `门槛调回 0.08 后同一意图应归族：${JSON.stringify(allowed).slice(0, 200)}`)
  assert.ok(allowed.routedCluster !== undefined)
  assert.ok(allowed.routedCluster.score >= AUTO_ROUTE_MIN_SCORE)

  // 门槛变化只影响「这一次」，不回头改老条。
  const rows = visibleRows(dir)
  assert.equal(rows.length, 5, `本库应可见 3 前置 + 2 条自动记录 = 5 条，实际 ${rows.length}`)
  assert.ok(rows.some((row) => row.id === blocked.id && row.typeName === '未分类'), '门槛卡住的那条应保持未分类')
  assert.ok(rows.some((row) => row.id === allowed.id && row.typeName !== '未分类'), '恢复后的那条应是归族类型')
  console.log(`   · 同一意图分数 ${score}：settings.autoRouteMinScore=0.99 → 未分类；settings.autoRouteMinScore=0.08 → 「${allowed.typeName}」（score ${allowed.routedCluster.score}）`)
})

await check('⑥ 影子开跑 5 次召回：usage 5 行 shadow，overlapAt5 与各自 tagTop/typeTop 手算一致', () => {
  const agent = agentOf()
  const seeds = [
    { intent: '提交并校验 PPT 课件的排版', action: '先提交再校验', context: ['提交', 'PPT'] },
    { intent: '提交并校验 PPT 课件的字体', action: '只校验字体嵌入', context: ['校验'] },
    { intent: '提交并校验 PPT 课件的插图', action: '写课件时补插图', context: ['课件'] },
  ]
  for (const seed of seeds) {
    const out = agent.record({ ...seed, outcome: 'success', typeName: 'PPT / 课件' })
    assert.equal(out.action, 'added')
  }

  for (let index = 0; index < 5; index += 1) {
    agent.recall({ intent: `提交并校验 PPT 课件的第 ${index + 1} 页`, tagShadow: true })
  }
  const recallRows = () => readUsage(agent.dir, 100).filter((row) => row.tool === 'engram_recall')
  const rows = recallRows()
  assert.equal(rows.length, 5, `应有 5 行 engram_recall usage，实际 ${rows.length}`)
  rows.forEach((row, index) => {
    assert.ok(row.shadow !== undefined, `第 ${index + 1} 行 usage 缺 shadow：${JSON.stringify(row).slice(0, 160)}`)
    assert.equal('tagShadow' in row, false, '落盘字段叫 shadow，不叫 tagShadow')
    const shadow = row.shadow
    assert.deepEqual(Object.keys(shadow).sort(), ['overlapAt5', 'tagTop', 'typeTop'], `shadow 只存三项：${Object.keys(shadow).join(',')}`)
    assert.ok(Array.isArray(shadow.tagTop) && shadow.tagTop.length > 0 && shadow.tagTop.length <= 5, `第 ${index + 1} 行 tagTop 应非空且 ≤5：${JSON.stringify(shadow.tagTop)}`)
    assert.ok(Array.isArray(shadow.typeTop) && shadow.typeTop.length > 0 && shadow.typeTop.length <= 5, `第 ${index + 1} 行 typeTop 应非空且 ≤5：${JSON.stringify(shadow.typeTop)}`)
    assert.ok(shadow.tagTop.every((id) => typeof id === 'string' && /^ex_/u.test(id)), 'tagTop 只存经验 id')
    assert.ok(shadow.typeTop.every((id) => typeof id === 'string' && /^ex_/u.test(id)), 'typeTop 只存经验 id')
    const manual = shadow.tagTop.filter((id) => shadow.typeTop.includes(id)).length
    assert.equal(shadow.overlapAt5, manual, `第 ${index + 1} 行 overlapAt5=${shadow.overlapAt5} 与手算 ${manual} 不一致（tagTop ${shadow.tagTop.length} / typeTop ${shadow.typeTop.length}）`)
    console.log(`   · 第 ${index + 1} 行 shadow：overlapAt5=${shadow.overlapAt5}（手算 ${manual}），tagTop ${shadow.tagTop.length} / typeTop ${shadow.typeTop.length}`)
  })
  assert.ok(rows.some((row) => row.shadow.overlapAt5 > 0), '该剧本下标签 top5 与旧路由 top5 应有重合')

  // 关掉 tagShadow 的那一次不写 shadow：证明是可选落盘，不是常量字段。
  agent.recall({ intent: '提交并校验 PPT 课件的第 6 页' })
  const after = recallRows()
  assert.equal(after.length, 6)
  assert.equal(after[5].shadow, undefined, '未开 tagShadow 时不该有 shadow 字段')
  assert.equal(after.filter((row) => row.shadow !== undefined).length, 5, '整个库应恰好 5 行带 shadow')
  console.log(`   · 第 6 次（未开 tagShadow）不写 shadow；全库带 shadow 的 usage 恰为 5 行`)
})

await check('⑦ 提示段带主分类引导（下一轮模型真正看到的那行），瘦身档仍 ≤160 字符', () => {
  const agent = agentOf()
  seedFamily(agent)
  const hint = renderHint({ dataDir: agent.dir, hintMode: 'slim', hintSkills: false }, 1400)
  assert.ok(hint.includes('主分类'), `提示段缺主分类引导：${hint}`)
  assert.ok(hint.includes('分不出才留空'), `提示段缺 D1 定稿措辞：${hint}`)
  assert.ok(hint.includes('engram_record'), '提示段应说明 engram_record 顺手给主分类')
  assert.ok(hint.length <= 160, `瘦身档（无 pending）实际 ${hint.length} 字符：${hint}`)

  // 自动记录会留下 pending（默认 pending 路径），下一轮提示段多一行但引导句不能被挤掉。
  agent.record(autoTurn('整理桌面的截图文件到文档目录', 'docs/shots-hint.md', 11))
  const withPending = renderHint({ dataDir: agent.dir, hintMode: 'slim', hintSkills: false }, 1400)
  assert.ok(withPending.includes('分不出才留空'), '有 pending 时主分类引导也要在')
  assert.ok(withPending.includes('待判定'), '自动记录的 pending 应出现在下一轮提示段')
  assert.ok(withPending.length <= 320, `瘦身档（有 pending）实际 ${withPending.length} 字符：${withPending}`)
  console.log(`   · 瘦身档长度：无 pending ${hint.length} / 有 pending ${withPending.length}（预算 160 / 320）`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
