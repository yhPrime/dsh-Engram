/**
 * 迭代 0.21.3 · 第 6 轮 · 模拟真实使用（跨轮剧本 + 用户纠正 + 跨会话）
 *
 * 复验 0.21.3 主分类口径与 R1~R5 修复在连续真实回合里的表现
 * （计划书-标签分类与召回治理 v1.2 §0.1 D1~D4 / §14 九项 / §21.1 / §22 / §23 / §24）：
 *   ① 剧本「自动记录落未分类 → 用户说这条分类错了 → 模型补 typeName」：
 *      查库确认仍是单条、类型对、hits 累加、pending 结掉，下一轮回执不再提醒它；
 *   ② 剧本「先记错类型 → 同一条改对」：旧类型计数归零、新类型计数 1，manifest 统计
 *      （byType.visible / tasksByType / 全局 visible）与 `engram_type list` 同口径迁移，合计不变；
 *   ③ 两个窗口（不同 sessionId）先后记同一 intent+action：合并为 1 条、hits=2、类型取后者
 *      （显式给的那个），落盘 sessionId 仍属首记窗口；
 *   ④ 10 轮混合（手动 / 自动 / 两次纠正 / 两次 verdict 回填）：统计可见条数、未分类占比、
 *      pending 是否全部清空（且没有一条是被 TTL 判成 skipped 而“被动清空”）；
 *   ⑤ 设置里关 `autoAssign`（同一工具实例、不重启）→ 自动记录全落未分类、手动不受影响；
 *      改回 true → 下一次自动记录恢复归族；
 *   ⑥ `autoRouteMinScore` 调 0.99 与 0.01，各跑 3 条自动记录：归族率 0/3 vs 3/3，
 *      差异与「门槛只卡 top1 分数」的语义一致（分数先实测再断言，不写魔法数）；
 *   ⑦ （新增角度）跨会话 pending 隔离：A 会话的自动 pending 不出现在 B 会话回执里，
 *      B 会话回填 A 的条被拒（不属于当前会话），A 会话自己回填成功。
 *
 * 纪律：行为只经 engram_record / engram_recall / engram_type 的 execute() 观察；除核对落盘 store
 * （经验行 / 类型表）、manifest（stats / 同做法键索引）、分片记录外，不 import 内核业务函数。
 * 每个用例独立临时库，互不污染；不 commit/push/install/重启，不改已有测试断言、不删用例。
 *
 * Run: node kernel/tests/iter-0213-r6-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readManifest, readStore, readUsage, taskKeyOf, visibleExperiences } from '../store.js'
import { readShardRecordsOfTypes, taskIndexOf } from '../shard-store.js'
import { ENGINE_CONFIG_DEFAULTS, readSavedEngineConfig, settingsFile, writeEngineConfig } from '../settings.js'
import { AUTO_ROUTE_MIN_SCORE, routeCluster } from '../cluster.js'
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r6-simuse-'))
const newHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r6-home-'))
const visibleRows = (dir) => visibleExperiences(readStore(dir))
const typeByName = (dir, name) => readStore(dir).types.find((type) => type.name === name)
const rowOf = (dir, id) => visibleRows(dir).find((row) => row.id === id)
const countOf = (list, name) => Number((list.types.find((type) => type.name === name) || {}).count || 0)
const pendingRowsOf = (dir) => readStore(dir).experiences.filter((row) => row.verdict === 'pending')

/** 包一层工具面：与真实调用一样只通过 execute 入口；exec 用于模拟宿主给出的会话。 */
function agentOf(config = {}) {
  const dir = config.dataDir === undefined ? newDir() : config.dataDir
  const tools = buildTools(defineTool, { ...config, dataDir: dir })
  const call = (name, args, exec) => {
    const tool = tools.find((item) => item.name === name)
    if (tool === undefined) throw new Error(`没有这个工具：${name}`)
    return tool.execute(args, exec)
  }
  return {
    dir,
    tools,
    call,
    record: (args, exec) => call('engram_record', args, exec),
    recall: (args, exec) => call('engram_recall', args, exec),
    type: (args) => call('engram_type', args),
  }
}

/**
 * 复刻 `kernel/plugin.js` 的配置读取：设置页保存的键优先，且**每次读键都重新读盘**。
 * 用临时 DSH_HOME 把 settings.json 隔离出来（不碰真实配置），语义与真实宿主一致。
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
  const call = (name, args, exec) => {
    const tool = tools.find((item) => item.name === name)
    if (tool === undefined) throw new Error(`没有这个工具：${name}`)
    return tool.execute(args, exec)
  }
  return {
    dir: dataDir,
    config,
    tools,
    call,
    record: (args, exec) => call('engram_record', args, exec),
    recall: (args, exec) => call('engram_recall', args, exec),
    type: (args) => call('engram_type', args),
  }
}

/** 真实宿主执行上下文：agent.id 即会话 id（tools.js 的 hostSessionOf 同口径）。 */
const windowOf = (sessionId, cwd = 'C:/work/demo') => ({ agent: { id: sessionId, session: { header: { cwd } } } })

/** 与 auto-record.js 的 turn-stopping 同路径：buildAutoRecord 造 origin='auto' 入参。 */
function autoTurn(intent, file, options = {}) {
  const args = buildAutoRecord({
    sessionId: options.sessionId === undefined ? 'sess-r6-simuse' : options.sessionId,
    turn: options.turn === undefined ? 3 : options.turn,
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
    ['校验 0.21.3 R6 白盒报告：逐条核对证据', '逐条核对断言与实测数字'],
    ['校验 0.21.3 R6 黑盒报告：逐条核对证据', '逐条核对断言与实测数字'],
    ['校验 0.21.3 R6 健壮报告：逐条核对证据', '逐条核对断言与实测数字'],
  ]
  rows.forEach(([intent, action], index) => {
    const out = agent.record({ intent, action, outcome: 'success', typeName, taskId: `task-seed-r6-${index + 1}` })
    assert.equal(out.action, 'added', `前置同族经验应新增：${intent} → ${out.action}`)
  })
}

/** 某类型分片里是否收着某个 id（分片物理位置，而不是只查 manifest 索引）。 */
function shardHas(dir, manifest, typeId, id) {
  return readShardRecordsOfTypes(dir, manifest, [typeId]).records.some((row) => String(row.id) === String(id))
}

const statsTaskCount = (manifest, typeId) => Number((((manifest.stats || {}).tasksByType || {})[typeId]) || 0)
const statsVisibleOf = (manifest, typeId) => Number(((((manifest.stats || {}).byType || {})[typeId]) || {}).visible || 0)

await check('① 自动落未分类 → 用户说「这条分类错了」→ 模型补 typeName：单条、类型对、hits=2、pending 结掉', () => {
  const agent = agentOf()
  const session = windowOf('sess-r6-case1')
  const args = autoTurn('整理桌面的录屏文件到归档目录', 'docs/r6-case1-a.mov', { sessionId: 'sess-r6-case1', turn: 21 })

  // 回合 N：自动记录，模型没参与也没有同族 → 未分类 + pending（该条 pending 当轮不提醒自己）。
  const auto = agent.record(args, session)
  assert.equal(auto.action, 'added')
  assert.equal(auto.typeName, '未分类', `自动记录应落未分类：${JSON.stringify(auto).slice(0, 200)}`)
  assert.equal(auto.routedCluster, undefined, '无同族时不该有路由结果')
  assert.equal(auto.typeWarning, undefined, '自动记录未分类回执不冒充「补一次 typeName」')
  assert.equal(auto.verdict, 'pending')
  assert.equal(auto.pending, undefined, '本条自己是 pending，但回执的待判定队列不该含它（下一轮才提醒）')
  assert.equal(visibleRows(agent.dir).length, 1)

  const before = rowOf(agent.dir, auto.id)
  assert.equal(before.sessionId, 'sess-r6-case1', `落盘 sessionId 应等于宿主会话：${before.sessionId}`)

  // 回合 N+1：用户在会话里说「这条分类错了，是办公」→ 模型带 typeName 重记同一 intent+action。
  const fixed = agent.record({
    intent: args.intent,
    action: args.action,
    outcome: 'success',
    typeName: '办公',
    note: '用户纠正：这条分类错了，应归办公',
  }, session)
  assert.equal(fixed.action, 'updated', `补 typeName 应就地更新，实际 action=${fixed.action}`)
  assert.equal(fixed.id, auto.id, '纠正应落在同一条')
  assert.equal(fixed.typeName, '办公')
  assert.equal(fixed.hits, 2, `hits 应累加到 2：实际 ${fixed.hits}`)
  assert.equal(fixed.verdict, 'decided', '模型补了类型与 outcome，pending 应结掉')
  assert.equal(fixed.typeWarning, undefined, '纠正成功不该再报未分类')

  // 查库：仍是单条，类型指回「办公」，hits=2，正文 note 是用户纠正那条。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `纠正后应仍为 1 条，实际 ${rows.length}`)
  const officeType = typeByName(agent.dir, '办公')
  const row = rows[0]
  assert.equal(row.id, auto.id)
  assert.equal(row.typeName, '办公')
  assert.equal(row.typeId, officeType.id, '落盘 typeId 应指回「办公」')
  assert.equal(row.hits, 2)
  assert.equal(row.verdict, 'decided')
  assert.ok(String(row.note || '').includes('用户纠正'), `note 应保留用户纠正：${row.note}`)
  assert.equal(taskIndexOf(readManifest(agent.dir))[taskKeyOf(args.intent, args.action)], officeType.id, '同做法键应改指「办公」')

  // 类型页：办公=1 / 未分类=0，合计等于可见条数。
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '未分类'), 0)
  assert.equal(list.types.reduce((sum, type) => sum + Number(type.count || 0), 0), 1)

  // 回合 N+2：再记一件小事，回执不应再拿这条 pending 提醒（已被判掉）。
  const next = agent.record({ intent: '把下载目录里的安装包按天分组', action: '写个归类脚本', outcome: 'success' }, session)
  assert.equal(next.pending, undefined, `已判定的条不该再进 pending：${JSON.stringify(next.pending)}`)
  assert.equal(pendingRowsOf(agent.dir).length, 0, '落库不应还有 pending 行')
  console.log(`   · 回合 N：自动 ${auto.id} 落未分类（pending）；N+1：用户说分类错了 → 模型补 办公 → ${fixed.action}、同 id、hits=${fixed.hits}、decided；可见 1 条；类型页 办公=1 / 未分类=0；N+2 回执无 pending 提醒、落库 pending 行=${pendingRowsOf(agent.dir).length}`)
})

await check('② 先记错类型 → 同一条改对：旧类型计数归零、新类型 1，manifest 统计与 engram_type list 同步迁移、合计不变', () => {
  const agent = agentOf()
  const intent = '核对两份报价单的金额差异'
  const action = '逐条比对明细'

  const first = agent.record({ intent, action, outcome: 'success', typeName: '开发' })
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '开发')
  assert.equal(first.typeCreated, true, '新库首次记「开发」会按需建类型')
  assert.equal(visibleRows(agent.dir).length, 1)
  const devType = typeByName(agent.dir, '开发')

  const listBefore = agent.type({ action: 'list' })
  assert.equal(countOf(listBefore, '开发'), 1)
  assert.equal(countOf(listBefore, '运维'), 0)
  const namesBefore = listBefore.types.map((type) => type.name).sort()
  const manifestBefore = readManifest(agent.dir)
  assert.equal(statsTaskCount(manifestBefore, devType.id), 1, '改前 manifest 开发任务数应为 1')
  assert.equal(statsVisibleOf(manifestBefore, devType.id), 1, '改前 manifest 开发可见行应为 1')
  assert.equal(Number(((manifestBefore.stats || {}).visible) || 0), 1)

  // 用户说「分错了，这是运维的事」→ 同一 intent+action 显式换成「运维」（本轮新建该类型）。
  const fixed = agent.record({ intent, action, outcome: 'success', typeName: '运维', note: '用户纠正：分类应是运维' })
  assert.equal(fixed.action, 'updated', `显式换类型应就地更新，实际 action=${fixed.action}`)
  assert.equal(fixed.id, first.id, '应落在同一条')
  assert.equal(fixed.typeName, '运维')
  assert.equal(fixed.typeCreated, true, '纠正用的「运维」应在本轮新建')
  assert.equal(fixed.hits, 2, `hits 应累加到 2：实际 ${fixed.hits}`)
  assert.equal(fixed.typeRecoveredFromNote, undefined, '这是显式 typeName，不该走 note 恢复')
  const opsType = typeByName(agent.dir, '运维')
  assert.ok(opsType !== undefined, '纠正后类型表应有「运维」')

  // 查库：单条、类型「运维」，旧类型不残留。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `纠正后应仍为 1 条，实际 ${rows.length}`)
  assert.equal(rowOf(agent.dir, first.id).typeName, '运维')
  assert.equal(rowOf(agent.dir, first.id).typeId, opsType.id)

  // 统计迁移：engram_type list 旧类型 0 / 新类型 1，旧类型目录不删、新类型只按需新增，合计不变。
  const listAfter = agent.type({ action: 'list' })
  assert.equal(countOf(listAfter, '开发'), 0, `旧类型「开发」应归 0：${JSON.stringify(listAfter.types.filter((type) => type.count > 0))}`)
  assert.equal(countOf(listAfter, '运维'), 1, `新类型「运维」应为 1：${countOf(listAfter, '运维')}`)
  const namesAfter = listAfter.types.map((type) => type.name).sort()
  assert.deepEqual(namesAfter, [...namesBefore, '运维'].sort(), `类型目录应只多出纠正用的「运维」：前 ${JSON.stringify(namesBefore)} 后 ${JSON.stringify(namesAfter)}`)
  assert.equal(listAfter.types.reduce((sum, type) => sum + Number(type.count || 0), 0), 1, '类型页计数合计应仍为 1')

  // manifest 派生统计同步迁移（控制台概览只看这里）：旧 0、新 1、全局 visible 仍 1。
  const manifestAfter = readManifest(agent.dir)
  assert.equal(statsTaskCount(manifestAfter, devType.id), 0, `改后 manifest 开发任务数应归 0：${statsTaskCount(manifestAfter, devType.id)}`)
  assert.equal(statsVisibleOf(manifestAfter, devType.id), 0, `改后 manifest 开发可见行应归 0：${statsVisibleOf(manifestAfter, devType.id)}`)
  assert.equal(statsTaskCount(manifestAfter, opsType.id), 1, `改后 manifest 运维任务数应为 1：${statsTaskCount(manifestAfter, opsType.id)}`)
  assert.equal(statsVisibleOf(manifestAfter, opsType.id), 1, `改后 manifest 运维可见行应为 1：${statsVisibleOf(manifestAfter, opsType.id)}`)
  assert.equal(Number(((manifestAfter.stats || {}).visible) || 0), 1, '全局 visible 应仍为 1')

  // 分片物理迁移：旧分片不再收这条，新分片收下。
  assert.equal(shardHas(agent.dir, manifestAfter, opsType.id, first.id), true, '「运维」分片应能读到被纠正的条')
  assert.equal(shardHas(agent.dir, manifestAfter, devType.id, first.id), false, '「开发」分片不该还留着这条')
  console.log(`   · ${first.id}：开发 → 运维（${fixed.action}、同 id、hits=${fixed.hits}）；engram_type list 开发 ${countOf(listBefore, '开发')}→${countOf(listAfter, '开发')}、运维 ${countOf(listBefore, '运维')}→${countOf(listAfter, '运维')}，类型目录只多出纠正用的「运维」、合计 ${listAfter.types.reduce((sum, type) => sum + Number(type.count || 0), 0)}；manifest 开发 ${statsTaskCount(manifestBefore, devType.id)}→${statsTaskCount(manifestAfter, devType.id)}、运维 ${statsTaskCount(manifestBefore, opsType.id)}→${statsTaskCount(manifestAfter, opsType.id)}、全局 visible=${Number(((manifestAfter.stats || {}).visible) || 0)}；分片已迁移`)
})

await check('③ 两个窗口（不同 sessionId）先后记同一条：合并 1 条、hits=2、类型取后者（显式给的）', () => {
  const agent = agentOf()
  const intent = '整理知识库的目录结构'
  const action = '按主题建两级目录'
  const windowA = windowOf('sess-r6-window-a')
  const windowB = windowOf('sess-r6-window-b')

  // 窗口 A：模型先归「项目」。
  const first = agent.record({ intent, action, outcome: 'success', typeName: '项目' }, windowA)
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '项目')
  assert.equal(first.hits, 1)

  // 窗口 B（另一会话）：同一 intent+action，模型显式改归「办公」→ 就地改类型并累加 hits。
  const second = agent.record({ intent, action, outcome: 'success', typeName: '办公' }, windowB)
  assert.equal(second.action, 'updated', `跨会话同做法应合并，实际 action=${second.action}`)
  assert.equal(second.id, first.id, '两个窗口应落到同一条经验')
  assert.equal(second.hits, 2, `hits 应累加到 2：实际 ${second.hits}`)
  assert.equal(second.typeName, '办公', `类型应取后者显式给的值，实际 ${second.typeName}`)

  // 查库：仍是一条；sessionId 仍属首记窗口（合并就地更新，不迁移归属）。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `两个窗口记同一做法应只留一条，实际 ${rows.length}`)
  assert.equal(rows[0].hits, 2)
  assert.equal(rows[0].typeName, '办公')
  assert.equal(rows[0].sessionId, 'sess-r6-window-a', `落盘 sessionId 应是首记窗口：${rows[0].sessionId}`)
  assert.equal(rows[0].typeId, typeByName(agent.dir, '办公').id)

  // 类型页：项目 0 / 办公 1，合计 1；同做法键指向「办公」。
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '项目'), 0, `改类型后「项目」应为 0：${countOf(list, '项目')}`)
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(list.types.reduce((sum, type) => sum + Number(type.count || 0), 0), 1)
  assert.equal(taskIndexOf(readManifest(agent.dir))[taskKeyOf(intent, action)], typeByName(agent.dir, '办公').id)
  console.log(`   · A（${first.typeName}，hits=${first.hits}）→ B（显式 ${second.typeName}，${second.action}、同 id、hits=${second.hits}）；可见 ${rows.length} 条、sessionId=${rows[0].sessionId}；类型页 项目=${countOf(list, '项目')} / 办公=${countOf(list, '办公')}；同做法键→办公`)
})

await check('④ 10 轮混合（手动/自动/两次纠正/两次 verdict 回填）：条数、未分类占比、pending 全部清空（无 TTL skipped）', () => {
  const agent = agentOf()
  seedFamily(agent)
  const session = windowOf('sess-r6-case4')
  const receipts = []

  // 1 手动：给类型（开发）。
  receipts.push(agent.record({ intent: '给控制台加导出按钮', action: '改表格列定义', outcome: 'success', typeName: '开发' }, session))
  // 2 手动：不给类型（落未分类），下一轮由用户纠正。
  receipts.push(agent.record({ intent: '把会议纪要排版成文档', action: '统一标题层级', outcome: 'success' }, session))
  // 3 自动：无同族 → 未分类 pending。
  const autoA = agent.record(autoTurn('整理桌面的截图文件到归档目录', 'docs/r6-c4-a.png', { sessionId: 'sess-r6-case4', turn: 41 }), session)
  receipts.push(autoA)
  // 4 纠正第 2 轮：未分类 → 办公。
  receipts.push(agent.record({ intent: '把会议纪要排版成文档', action: '统一标题层级', outcome: 'success', typeName: '办公', note: '用户纠正：应归办公' }, session))
  // 5 自动：与前置簇相近 → 应路由到「测试迭代」。
  const autoB = agent.record(autoTurn('校验 0.21.3 R6 直播报告：逐条核对证据', 'docs/r6-c4-b.md', { sessionId: 'sess-r6-case4', turn: 42 }), session)
  receipts.push(autoB)
  // 6 手动：给类型（运维）。
  receipts.push(agent.record({ intent: '清理旧日志目录', action: '按大小排序后归档', outcome: 'success', typeName: '运维' }, session))
  // 7 回填 verdict：把 3、5 轮的自动 pending 一次结掉（真实使用里是下一轮顺手回填）。
  const backfill = agent.recall({
    intent: '核对这两轮自动记录的结果',
    verdicts: [{ id: autoA.id, outcome: 'success' }, { id: autoB.id, outcome: 'success' }],
  }, session)
  receipts.push(backfill)
  // 8 纠正第 1 轮：开发 → 内容。
  receipts.push(agent.record({ intent: '给控制台加导出按钮', action: '改表格列定义', outcome: 'success', typeName: '内容', note: '用户纠正：应归内容' }, session))
  // 9 自动：无同族 → 未分类 pending。
  const autoC = agent.record(autoTurn('规划下周的排期表', 'docs/r6-c4-c.md', { sessionId: 'sess-r6-case4', turn: 43 }), session)
  receipts.push(autoC)
  // 10 手动 + 顺手回填第 9 轮的 pending。
  receipts.push(agent.record({
    intent: '写一封给合作方的周报邮件',
    action: '按三段式起草',
    outcome: 'success',
    typeName: '系统',
    verdicts: [{ id: autoC.id, outcome: 'success' }],
  }, session))

  assert.equal(receipts.length, 10, `应跑满 10 轮，实际 ${receipts.length}`)

  // 自动记录的类型分布：B 归族，A/C 未分类。
  assert.ok(autoB.routedCluster !== undefined, `第 5 轮自动记录应被真实簇路由：${JSON.stringify(autoB).slice(0, 240)}`)
  assert.equal(autoB.typeName, '测试迭代', `第 5 轮应归「测试迭代」，实际 ${autoB.typeName}`)
  assert.equal(autoA.typeName, '未分类')
  assert.equal(autoC.typeName, '未分类')

  // pending 流程：第 4 轮回执应真的提醒过 A（证明它确实处于 pending，而不是被 TTL 提前判掉）。
  assert.ok(Array.isArray(receipts[3].pending) && receipts[3].pending.some((item) => item.id === autoA.id), `第 4 轮回执应提醒第 3 轮的 pending：${JSON.stringify(receipts[3].pending)}`)
  // 第 7 轮集中回填两笔，第 10 轮回填第三笔。
  assert.deepEqual(backfill.verdicts, { ok: 2 }, `第 7 轮应回填两笔：${JSON.stringify(backfill.verdicts)}`)
  assert.deepEqual(receipts[9].verdicts, { ok: 1 }, `第 10 轮应回填一笔：${JSON.stringify(receipts[9].verdicts)}`)

  // 两次纠正：都是 updated、同 id、hits=2、类型改成目标。
  for (const item of [
    { from: receipts[1], fix: receipts[3], typeName: '办公' },
    { from: receipts[0], fix: receipts[7], typeName: '内容' },
  ]) {
    assert.equal(item.from.action, 'added')
    assert.equal(item.fix.action, 'updated', `纠正应就地更新：${item.fix.action}`)
    assert.equal(item.fix.id, item.from.id, '纠正应落在原条上')
    assert.equal(item.fix.hits, 2, `纠正后 hits 应为 2：${item.fix.hits}`)
    assert.equal(item.fix.typeName, item.typeName)
  }

  // 统计：前置造簇 3 条 + 10 轮里的 7 条记录（两次纠正不新增、第 7 轮是召回）= 10 条可见。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 10, `可见条应为 10，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  const unclassified = rows.filter((row) => row.typeName === '未分类')
  assert.equal(unclassified.length, 2, `未分类应 2 条（A/C 两条自动记录）：${unclassified.map((row) => row.intent).join('；')}`)
  assert.equal(unclassified.length / rows.length, 0.2, `未分类占比应为 20%，实际 ${(unclassified.length / rows.length * 100).toFixed(1)}%`)
  assert.equal(rows.filter((row) => row.origin === 'auto').length, 3, '自动来源应 3 条')
  assert.equal(rows.filter((row) => row.origin === 'auto' && row.typeName === '未分类').length, 2)
  assert.equal(rows.filter((row) => row.origin === 'auto' && row.typeName === '测试迭代').length, 1)

  // pending 是否清空：落库 pending=0、skipped=0（不是被 TTL 判掉而“被动清空”），三笔自动条都已 decided。
  assert.equal(pendingRowsOf(agent.dir).length, 0, `10 轮后 pending 应清空：${pendingRowsOf(agent.dir).map((row) => row.id).join('、')}`)
  const skipped = readStore(agent.dir).experiences.filter((row) => row.verdict === 'skipped')
  assert.equal(skipped.length, 0, `不该有 TTL skipped 条：${skipped.map((row) => row.id).join('、')}`)
  for (const receipt of [autoA, autoB, autoC]) {
    assert.equal(rowOf(agent.dir, receipt.id).verdict, 'decided', `自动条 ${receipt.id} 应已 decided`)
  }
  assert.equal(rowOf(agent.dir, autoA.id).outcome, 'success')
  assert.equal(rowOf(agent.dir, autoC.id).outcome, 'success')
  assert.equal(receipts[9].pending, undefined, '第 10 轮已把所有 pending 结掉，回执不该再提醒')

  // 类型页计数自洽（分片/分组/统计都靠主分类）：合计 = 可见条数。
  const list = agent.type({ action: 'list' })
  assert.equal(list.types.reduce((sum, type) => sum + Number(type.count || 0), 0), rows.length)
  assert.equal(countOf(list, '测试迭代'), 4, `测试迭代应 4 条（前置 3 + 自动 B 1）：${countOf(list, '测试迭代')}`)
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '内容'), 1)
  assert.equal(countOf(list, '系统'), 1)
  assert.equal(countOf(list, '运维'), 1)
  assert.equal(countOf(list, '未分类'), 2)
  console.log(`   · 10 轮（手动 6 含 2 次纠正 + 自动 3 + 回填 2 次）+ 前置造簇 3 → 可见 ${rows.length} 条（自动 ${rows.filter((row) => row.origin === 'auto').length}）；未分类 ${unclassified.length}/${rows.length}（${(unclassified.length / rows.length * 100).toFixed(1)}%）；pending 落库 ${pendingRowsOf(agent.dir).length} / skipped ${skipped.length}；两次纠正均 updated、同 id、hits=2；类型页 测试迭代=${countOf(list, '测试迭代')} / 办公=${countOf(list, '办公')} / 内容=${countOf(list, '内容')} / 系统=${countOf(list, '系统')} / 运维=${countOf(list, '运维')} / 未分类=${countOf(list, '未分类')}`)
})

await check('⑤ 设置里关 autoAssign（同一实例、不重启）：自动全落未分类、手动不受影响；改回 true 恢复', () => {
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoAssign, true)
  const home = newHome()
  const env = { DSH_HOME: home }
  const dir = newDir()
  const agent = settingsAgent({ dataDir: dir, env })
  seedFamily(agent)
  const session = windowOf('sess-r6-case5')

  // 用户在设置页关掉「自动记录归族」，写 settings.json（下一次读键即生效，不重建工具实例）。
  writeEngineConfig({ autoAssign: false }, env)
  assert.equal(readSavedEngineConfig(env).autoAssign, false)
  assert.ok(fs.existsSync(settingsFile(env)), `设置文件应在：${settingsFile(env)}`)
  assert.ok(settingsFile(env).startsWith(home), `设置必须落在临时 DSH_HOME 内：${settingsFile(env)}`)

  const autoOffA = agent.record(autoTurn('校验 0.21.3 R6 白盒报告：逐条核对证据', 'docs/r6-off-a.md', { sessionId: 'sess-r6-case5', turn: 51 }), session)
  const autoOffB = agent.record(autoTurn('校验 0.21.3 R6 黑盒报告：逐条核对证据', 'docs/r6-off-b.md', { sessionId: 'sess-r6-case5', turn: 52 }), session)
  for (const receipt of [autoOffA, autoOffB]) {
    assert.equal(receipt.typeName, '未分类', `autoAssign=false 时自动记录不该归族：${JSON.stringify(receipt).slice(0, 200)}`)
    assert.equal(receipt.routedCluster, undefined, '关掉自动归族时不该有 routedCluster')
    assert.equal(receipt.typeWarning, undefined, '自动记录未分类不冒充「补一次 typeName」')
  }

  // 手动不受影响：给了类型就落类型；没给就未分类 + D1 提示。
  const manualTyped = agent.record({ intent: '给召回面板加一行统计', action: '在表尾插入汇总行', outcome: 'success', typeName: '开发' }, session)
  assert.equal(manualTyped.typeName, '开发')
  const manualBare = agent.record({ intent: '快速整理下载目录', action: '按扩展名分组', outcome: 'success' }, session)
  assert.equal(manualBare.typeName, '未分类')
  assert.equal(manualBare.typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')

  // 关掉期间：自动 2 条 + 手动 2 条 + 前置 3 条 = 7 条；未分类 = 自动 2 + 手动 1 = 3。
  let rows = visibleRows(agent.dir)
  assert.equal(rows.length, 7, `关掉期间应 7 条可见，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  let list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '测试迭代'), 3, '关掉期间自动记录不该再进「测试迭代」')
  assert.equal(countOf(list, '未分类'), 3, `关掉期间未分类应 3 条：${countOf(list, '未分类')}`)
  assert.equal(countOf(list, '开发'), 1)

  // 改回 true：同一个工具实例，下一次自动记录就恢复归族。
  writeEngineConfig({ autoAssign: true }, env)
  assert.equal(readSavedEngineConfig(env).autoAssign, true)
  const autoOn = agent.record(autoTurn('校验 0.21.3 R6 健壮报告：逐条核对证据', 'docs/r6-on-a.md', { sessionId: 'sess-r6-case5', turn: 53 }), session)
  assert.equal(autoOn.typeName, '测试迭代', `改回 true 后自动记录应归族，实际 ${autoOn.typeName}`)
  assert.ok(autoOn.routedCluster !== undefined, '恢复后要带 routedCluster')
  assert.ok(Number(autoOn.routedCluster.score) >= AUTO_ROUTE_MIN_SCORE, `路由分数应过默认门槛：${autoOn.routedCluster.score}`)

  rows = visibleRows(agent.dir)
  list = agent.type({ action: 'list' })
  assert.equal(rows.length, 8, `恢复后应 8 条可见，实际 ${rows.length}`)
  assert.equal(countOf(list, '测试迭代'), 4, `恢复后测试迭代应 4 条：${countOf(list, '测试迭代')}`)
  assert.equal(countOf(list, '未分类'), 3, '恢复只影响新记录，老未分类条不该被回头改写')
  console.log(`   · 同一实例：settings.autoAssign=false → 自动 2 条落「未分类」（无 routedCluster）；手动给类型仍「开发」、手动留空仍「未分类」+定稿提示；改回 true → 自动归族「${autoOn.typeName}」（score ${autoOn.routedCluster.score}）；可见 7→8 条、测试迭代 3→${countOf(list, '测试迭代')}、未分类 ${countOf(list, '未分类')}`)
})

await check('⑥ autoRouteMinScore=0.99 vs 0.01 各跑 3 条自动记录：归族率 0/3 vs 3/3（分数先实测）', () => {
  const cases = [
    { label: '高门槛 0.99', env: { DSH_HOME: newHome() }, dir: newDir(), threshold: 0.99 },
    { label: '低门槛 0.01', env: { DSH_HOME: newHome() }, dir: newDir(), threshold: 0.01 },
  ]
  const intents = [
    '校验 0.21.3 R6 白盒报告：逐条核对证据',
    '校验 0.21.3 R6 黑盒报告：逐条核对证据',
    '校验 0.21.3 R6 健壮报告：逐条核对证据',
  ]
  const outcomes = []
  for (const item of cases) {
    const agent = settingsAgent({ dataDir: item.dir, env: item.env })
    seedFamily(agent)
    // 先实测三条意图的簇分数（不写魔法数）：应落在 (0.01, 0.99)。
    const scores = intents.map((intent) => routeCluster(readStore(item.dir), intent, { minScore: 0.01 }).score)
    for (const score of scores) {
      assert.ok(score > 0.01 && score < 0.99, `${item.label}：探针分数应落在 (0.01, 0.99)，实际 ${score}`)
    }
    writeEngineConfig({ autoRouteMinScore: item.threshold }, item.env)
    assert.equal(readSavedEngineConfig(item.env).autoRouteMinScore, item.threshold)
    const receipts = intents.map((intent, index) => agent.record(
      autoTurn(intent, `docs/r6-thr-${index + 1}.md`, { sessionId: 'sess-r6-case6', turn: 60 + index }),
      windowOf('sess-r6-case6'),
    ))
    const routed = receipts.filter((receipt) => receipt.routedCluster !== undefined)
    // 3 条都应是独立新条（不同 intent/action/文件名），不是合并。
    assert.equal(new Set(receipts.map((receipt) => receipt.id)).size, 3, `${item.label}：3 条自动记录应是 3 个独立 id`)
    outcomes.push({ ...item, scores, receipts, routed, list: agent.type({ action: 'list' }) })
  }

  const [high, low] = outcomes
  assert.equal(high.routed.length, 0, `0.99 门槛下应 0/3 归族，实际 ${high.routed.length}/3：${high.receipts.map((receipt) => `${receipt.typeName}@${receipt.routedCluster ? receipt.routedCluster.score : '-'}`).join(' / ')}`)
  assert.equal(low.routed.length, 3, `0.01 门槛下应 3/3 归族，实际 ${low.routed.length}/3：${low.receipts.map((receipt) => `${receipt.typeName}@${receipt.routedCluster ? receipt.routedCluster.score : '-'}`).join(' / ')}`)
  for (const receipt of high.receipts) {
    assert.equal(receipt.typeName, '未分类', `0.99 门槛下应落未分类：${JSON.stringify(receipt).slice(0, 200)}`)
    assert.equal(receipt.typeWarning, undefined, '自动记录未分类不冒充「补一次 typeName」')
  }
  for (const receipt of low.receipts) {
    assert.equal(receipt.typeName, '测试迭代', `0.01 门槛下应归「测试迭代」，实际 ${receipt.typeName}`)
    assert.ok(Number(receipt.routedCluster.score) > 0.01, `路由分数应真的过 0.01：${receipt.routedCluster.score}`)
  }

  // 查库：两边都是 3 前置 + 3 自动 = 6 条，但类型分布相反。
  const highList = high.list
  const lowList = low.list
  assert.equal(visibleRows(high.dir).length, 6, `高门槛库应 6 条，实际 ${visibleRows(high.dir).length}`)
  assert.equal(visibleRows(low.dir).length, 6, `低门槛库应 6 条，实际 ${visibleRows(low.dir).length}`)
  assert.equal(countOf(highList, '未分类'), 3, `高门槛库未分类应 3：${countOf(highList, '未分类')}`)
  assert.equal(countOf(highList, '测试迭代'), 3, `高门槛库测试迭代应仍是前置 3：${countOf(highList, '测试迭代')}`)
  assert.equal(countOf(lowList, '未分类'), 0, `低门槛库未分类应 0：${countOf(lowList, '未分类')}`)
  assert.equal(countOf(lowList, '测试迭代'), 6, `低门槛库测试迭代应 6（前置 3 + 归族 3）：${countOf(lowList, '测试迭代')}`)
  console.log(`   · 探针分数 [${high.scores.join(' / ')}]；门槛 0.99 → 归族 ${high.routed.length}/3（全部未分类）；门槛 0.01 → 归族 ${low.routed.length}/3（${low.routed.map((receipt) => receipt.routedCluster.score).join(' / ')}）；两库各 6 条，未分类 ${countOf(highList, '未分类')} vs ${countOf(lowList, '未分类')}`)
})

await check('⑦ 跨会话 pending 隔离：A 的自动 pending 不进 B 回执，B 回填被拒，A 自己回填成功', () => {
  const agent = agentOf()
  const sessionA = windowOf('sess-r6-pend-a')
  const sessionB = windowOf('sess-r6-pend-b')
  const args = autoTurn('整理桌面的截图到归档目录', 'docs/r6-pend-a.png', { sessionId: 'sess-r6-pend-a', turn: 71 })

  const auto = agent.record(args, sessionA)
  assert.equal(auto.typeName, '未分类')
  assert.equal(auto.verdict, 'pending')
  assert.equal(auto.sessionId, undefined, '自动记录回执不带 sessionId（落盘才有）')
  assert.equal(rowOf(agent.dir, auto.id).sessionId, 'sess-r6-pend-a')

  // A 会话下一轮：回执应提醒自己这条 pending。
  const nextA = agent.record({ intent: '记一条 A 会话的小事', action: '顺手记录', outcome: 'success' }, sessionA)
  assert.ok(Array.isArray(nextA.pending) && nextA.pending.some((item) => item.id === auto.id), `A 会话应看到自己的 pending：${JSON.stringify(nextA.pending)}`)

  // B 会话：同一轮记一件小事，回执不得出现 A 的 pending。
  const nextB = agent.record({ intent: '记一条 B 会话的小事', action: '顺手记录', outcome: 'success' }, sessionB)
  assert.equal(nextB.pending, undefined, `B 会话不该看到 A 的 pending：${JSON.stringify(nextB.pending)}`)

  // B 尝试回填 A 的条：被拒（不属于当前会话），A 的条仍是 pending。
  const recallB = agent.recall({ intent: '整理桌面的截图到归档目录', verdicts: [{ id: auto.id, outcome: 'success' }] }, sessionB)
  assert.equal(recallB.verdicts.ok, 0, `B 会话回填 A 的条应被拒：${JSON.stringify(recallB.verdicts)}`)
  assert.ok(Array.isArray(recallB.verdicts.failed) && recallB.verdicts.failed.some((item) => item.id === auto.id && String(item.error).includes('不属于当前会话')), `拒绝原因应写明不属于当前会话：${JSON.stringify(recallB.verdicts)}`)
  assert.equal(rowOf(agent.dir, auto.id).verdict, 'pending', '被拒后 A 的条应仍是 pending')

  // A 自己回填：成功，条变 decided。
  const recallA = agent.recall({ intent: '整理桌面的截图到归档目录', verdicts: [{ id: auto.id, outcome: 'success' }] }, sessionA)
  assert.deepEqual(recallA.verdicts, { ok: 1 }, `A 会话回填应成功：${JSON.stringify(recallA.verdicts)}`)
  const row = rowOf(agent.dir, auto.id)
  assert.equal(row.verdict, 'decided')
  assert.equal(row.outcome, 'success')
  assert.equal(pendingRowsOf(agent.dir).length, 0, '回填后不应还有 pending')
  console.log(`   · A 自动 ${auto.id} 落未分类 pending（session=${rowOf(agent.dir, auto.id).sessionId}）；A 下一轮回执提醒它，B 会话回执无它；B 回填 → ${JSON.stringify(recallB.verdicts)}、仍 pending；A 回填 → ${JSON.stringify(recallA.verdicts)}、decided/success；pending 行=${pendingRowsOf(agent.dir).length}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
