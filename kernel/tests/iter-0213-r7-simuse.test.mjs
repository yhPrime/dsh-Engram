/**
 * 迭代 0.21.3 · 第 7 轮 · 模拟真实使用（跨轮剧本 + 用户纠正 + 跨会话）
 *
 * 复验 0.21.3 主分类口径与 R1~R6 修复在连续真实回合里的表现
 * （计划书-标签分类与召回治理 §0.1 D1~D4 / §14 九项 / §21.1 / §22 / §23 / §24）：
 *   ① 剧本「自动记录落未分类 → 用户说这条分类错了 → 模型补 typeName」：
 *      单条、类型对、hits 累加、pending 结掉；分片与 manifest 统计跟着搬家；下一轮不再提醒；
 *   ② 剧本「先记错类型 → 同一条改对」：旧类型计数归零、新类型 1，`exp_type list`、manifest
 *      统计（byType.visible / tasksByType / 全局 visible）与分片物理位置同口径迁移、合计不变；
 *      改对之后不带 typeName 再记一次 → 回执类型跟着旧条（inherited），不自称未分类；
 *      顺带钉住快路径新建类型时回执报 typeCreated；
 *   ③ 两窗口（不同 sessionId）先后记同一条：合并 1 条、hits=2、类型取后者显式给的那个，
 *      落盘 sessionId 仍属首记窗口（合并就地更新不迁移归属），未分类计数归零；
 *   ④ 10 轮混合（手动/自动/两次纠正/两次 verdict 回填）：条数、未分类占比、pending 全部清空
 *      （且没有一条是被 TTL 判成 skipped 而“被动清空”）；回填当轮的回执不再把已判定的条列进 pending；
 *   ⑤ 设置里关 `autoAssign`（同一工具实例、不重启）→ 自动记录全落未分类、手动不受影响；
 *      改回 true → 下一次自动记录恢复归族；
 *   ⑥ `autoRouteMinScore` 调 0.99 与 0.01，各跑 3 条自动记录：归族率 0/3 vs 3/3
 *      （分数先实测再断言，不写魔法数）；
 *   ⑦ （新增角度）手动路径不归族，但自动记录会命中同一簇：自动路由**不能跨类型改写**
 *      那条手动未分类条（`typeFromRoute`），只能新开一条，旧条类型/hits 原样；
 *   ⑧ （新增角度）真实粘贴的脏输入：500 码点含 emoji 的 intent / 2000 码点含 emoji 的 note
 *      按码点截断不劈 emoji；控制字符-only intent 的空做法键让快路径退慢路径，重记仍合并不分裂。
 *
 * 纪律：行为只经 exp_record / exp_recall / exp_type 的 execute() 观察；除核对落盘 store
 * （经验行 / 类型表）、manifest（stats / 同做法键索引）、分片记录外，不 import 内核业务函数。
 * 每个用例独立临时库，互不污染；不 commit/push/install/重启，不改已有测试断言、不删用例。
 *
 * Run: node kernel/tests/iter-0213-r7-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readManifest, readStore, taskKeyOf, visibleExperiences } from '../store.js'
import { readShardRecordsOfTypes, taskIndexOf } from '../shard-store.js'
import { AUTO_ROUTE_MIN_SCORE, routeCluster } from '../cluster.js'
import { ENGINE_CONFIG_DEFAULTS, readSavedEngineConfig, settingsFile, writeEngineConfig } from '../settings.js'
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r7-simuse-'))
const newHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r7-home-'))
const visibleRows = (dir) => visibleExperiences(readStore(dir))
const typeByName = (dir, name) => readStore(dir).types.find((type) => type.name === name)
const rowOf = (dir, id) => visibleRows(dir).find((row) => row.id === id)
const countOf = (list, name) => Number((list.types.find((type) => type.name === name) || {}).count || 0)
const pendingRowsOf = (dir) => readStore(dir).experiences.filter((row) => row.verdict === 'pending')
const sumCounts = (list) => list.types.reduce((sum, type) => sum + Number(type.count || 0), 0)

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
    record: (args, exec) => call('exp_record', args, exec),
    recall: (args, exec) => call('exp_recall', args, exec),
    type: (args) => call('exp_type', args),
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
    record: (args, exec) => call('exp_record', args, exec),
    recall: (args, exec) => call('exp_recall', args, exec),
    type: (args) => call('exp_type', args),
  }
}

/** 真实宿主执行上下文：agent.id 即会话 id（tools.js 的 hostSessionOf 同口径）。 */
const windowOf = (sessionId, cwd = 'C:/work/demo') => ({ agent: { id: sessionId, session: { header: { cwd } } } })

/** 与 auto-record.js 的 turn-stopping 同路径：buildAutoRecord 造 origin='auto' 入参。 */
function autoTurn(intent, file, options = {}) {
  const args = buildAutoRecord({
    sessionId: options.sessionId === undefined ? 'sess-r7-simuse' : options.sessionId,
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

/** 前置造同族经验：n 条独立任务（不同 taskId），类型统一「开发」，动作同一句。 */
function seedFamily(agent, count = 3, typeName = '开发') {
  const labels = ['白盒', '黑盒', '健壮', '回归']
  for (let index = 0; index < count; index += 1) {
    const out = agent.record({
      intent: `校验 0.21.3 R7 ${labels[index]}报告：逐条核对证据`,
      action: '逐条核对断言与实测数字',
      outcome: 'success',
      typeName,
      taskId: `task-seed-r7-${index + 1}`,
    })
    assert.equal(out.action, 'added', `前置同族经验应新增：${out.action}`)
  }
}

/** 某类型分片里是否收着某个 id（分片物理位置，而不是只查 manifest 索引）。 */
function shardHas(dir, manifest, typeId, id) {
  return readShardRecordsOfTypes(dir, manifest, [typeId]).records.some((row) => String(row.id) === String(id))
}

const statsTaskCount = (manifest, typeId) => Number((((manifest.stats || {}).tasksByType || {})[typeId]) || 0)
const statsVisibleOf = (manifest, typeId) => Number((((((manifest.stats || {}).byType) || {})[typeId]) || {}).visible || 0)
const globalVisible = (manifest) => Number(((manifest.stats || {}).visible) || 0)

await check('① 自动落未分类 → 用户说「这条分类错了」→ 模型补 typeName：单条、类型对、hits=2、分片/统计跟着搬家', () => {
  const agent = agentOf()
  const session = windowOf('sess-r7-case1')
  const args = autoTurn('把客户发来的合同扫描件重命名后归档', 'docs/r7-case1-a.pdf', { sessionId: 'sess-r7-case1', turn: 21 })

  // 回合 N：自动记录，没有同族簇 → 未分类 + pending（本条 pending 当轮不提醒自己）。
  const auto = agent.record(args, session)
  assert.equal(auto.action, 'added')
  assert.equal(auto.typeName, '未分类', `自动记录应落未分类：${JSON.stringify(auto).slice(0, 200)}`)
  assert.equal(auto.routedCluster, undefined, '无同族时不该有路由结果')
  assert.equal(auto.typeWarning, undefined, '自动记录未分类回执不冒充「补一次 typeName」')
  assert.equal(auto.verdict, 'pending')
  assert.equal(auto.pending, undefined, '本条自己是 pending，但回执的待判定队列不该含它')
  assert.equal(visibleRows(agent.dir).length, 1)
  assert.equal(rowOf(agent.dir, auto.id).sessionId, 'sess-r7-case1', '落盘 sessionId 应等于宿主会话')
  assert.equal(rowOf(agent.dir, auto.id).typeId, 'ty_other', '落盘 typeId 应是未分类')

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
  assert.equal(fixed.typeCreated, true, '纠正用的「办公」应在本轮按需建出来（回执要说实话）')

  // 查库：仍是单条，类型指回「办公」，hits=2，note 保留用户纠正。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `纠正后应仍为 1 条，实际 ${rows.length}`)
  const row = rows[0]
  assert.equal(row.id, auto.id)
  assert.equal(row.typeName, '办公')
  assert.equal(row.typeId, typeByName(agent.dir, '办公').id, '落盘 typeId 应指回「办公」')
  assert.equal(row.hits, 2)
  assert.equal(row.verdict, 'decided')
  assert.ok(String(row.note || '').includes('用户纠正'), `note 应保留用户纠正：${row.note}`)

  // 分片物理位置与 manifest 统计一起搬家：办公分片收下、未分类分片不留、全局计数仍 1。
  const manifest = readManifest(agent.dir)
  const officeId = typeByName(agent.dir, '办公').id
  assert.equal(shardHas(agent.dir, manifest, officeId, auto.id), true, '「办公」分片应能读到被纠正的条')
  assert.equal(shardHas(agent.dir, manifest, 'ty_other', auto.id), false, '「未分类」分片不该还留着这条')
  assert.equal(statsTaskCount(manifest, officeId), 1, `manifest 办公任务数应为 1：${statsTaskCount(manifest, officeId)}`)
  assert.equal(statsTaskCount(manifest, 'ty_other'), 0, `manifest 未分类任务数应归 0：${statsTaskCount(manifest, 'ty_other')}`)
  assert.equal(globalVisible(manifest), 1, '全局 visible 应仍为 1')
  assert.equal(taskIndexOf(manifest)[taskKeyOf(args.intent, args.action)], officeId, '同做法键应改指「办公」')

  // 类型页：办公=1 / 未分类=0，合计等于可见条数。
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '未分类'), 0)
  assert.equal(sumCounts(list), 1)

  // 回合 N+2：再记一件小事，回执不应再拿这条 pending 提醒（已被判掉）。
  const next = agent.record({ intent: '把本周的项目周报汇总成一封邮件', action: '按项目分段写', outcome: 'success' }, session)
  assert.equal(next.pending, undefined, `已判定的条不该再进 pending：${JSON.stringify(next.pending)}`)
  assert.equal(pendingRowsOf(agent.dir).length, 0, '落库不应还有 pending 行')
  console.log(`   · N：自动 ${auto.id} 落未分类（pending）；N+1：用户说分类错 → 模型补 办公 → ${fixed.action}、同 id、hits=${fixed.hits}、decided；可见 1 条；分片 未分类→办公 已搬、manifest 未分类任务 ${statsTaskCount(manifest, 'ty_other')}→办公 ${statsTaskCount(manifest, officeId)}、全局 visible=${globalVisible(manifest)}；类型页 办公=1 / 未分类=0；N+2 回执无 pending、落库 pending=${pendingRowsOf(agent.dir).length}`)
})

await check('② 先记错类型 → 同一条改对：类型页/manifest/分片计数同步迁移、合计不变；改对后不带类型重记跟旧条；快路径建类型报 typeCreated', () => {
  const agent = agentOf()
  const intent = '合并三个分支上重复的改动'
  const action = '逐条比对两边的差异记录'

  const first = agent.record({ intent, action, outcome: 'success', typeName: '项目' })
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '项目')
  assert.equal(first.typeCreated, true, '新库首次用「项目」应按需建类型（回执要说实话）')
  const projectId = typeByName(agent.dir, '项目').id
  assert.equal(visibleRows(agent.dir).length, 1)

  const listBefore = agent.type({ action: 'list' })
  assert.equal(countOf(listBefore, '项目'), 1)
  assert.equal(countOf(listBefore, '开发'), 0)
  const namesBefore = listBefore.types.map((type) => type.name).sort()
  const manifestBefore = readManifest(agent.dir)
  assert.equal(statsTaskCount(manifestBefore, projectId), 1, '改前 manifest 项目任务数应为 1')
  assert.equal(statsVisibleOf(manifestBefore, projectId), 1, '改前 manifest 项目可见行应为 1')
  assert.equal(globalVisible(manifestBefore), 1)

  // 用户说「分错了，这是开发的事」→ 同一 intent+action 显式换成「开发」。
  const fixed = agent.record({ intent, action, outcome: 'success', typeName: '开发', note: '用户纠正：分类应是开发' })
  assert.equal(fixed.action, 'updated', `显式换类型应就地更新，实际 action=${fixed.action}`)
  assert.equal(fixed.id, first.id, '应落在同一条')
  assert.equal(fixed.typeName, '开发')
  assert.equal(fixed.typeCreated, true, '「开发」在该库是首次出现，应在本轮按需建出来')
  assert.equal(fixed.hits, 2, `hits 应累加到 2：实际 ${fixed.hits}`)
  assert.equal(fixed.typeRecoveredFromNote, undefined, '这是显式 typeName，不该走 note 恢复')
  const devId = typeByName(agent.dir, '开发').id

  // 查库：单条、类型「开发」，旧类型不残留。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `纠正后应仍为 1 条，实际 ${rows.length}`)
  assert.equal(rowOf(agent.dir, first.id).typeName, '开发')
  assert.equal(rowOf(agent.dir, first.id).typeId, devId)

  // 统计迁移：类型页旧 0 / 新 1、旧类型目录不删、新类型只按需新增、合计不变。
  const listAfter = agent.type({ action: 'list' })
  assert.equal(countOf(listAfter, '项目'), 0, `旧类型「项目」应归 0：${JSON.stringify(listAfter.types.filter((type) => type.count > 0))}`)
  assert.equal(countOf(listAfter, '开发'), 1, `新类型「开发」应为 1：${countOf(listAfter, '开发')}`)
  assert.deepEqual(listAfter.types.map((type) => type.name).sort(), [...namesBefore, '开发'].sort(), `类型目录应只多出纠正用的「开发」：前 ${JSON.stringify(namesBefore)} 后 ${JSON.stringify(listAfter.types.map((type) => type.name).sort())}`)
  assert.equal(sumCounts(listAfter), 1, '类型页计数合计应仍为 1')

  // manifest 派生统计 + 分片物理位置同步迁移。
  const manifestAfter = readManifest(agent.dir)
  assert.equal(statsTaskCount(manifestAfter, projectId), 0, `改后 manifest 项目任务数应归 0：${statsTaskCount(manifestAfter, projectId)}`)
  assert.equal(statsVisibleOf(manifestAfter, projectId), 0, `改后 manifest 项目可见行应归 0：${statsVisibleOf(manifestAfter, projectId)}`)
  assert.equal(statsTaskCount(manifestAfter, devId), 1, `改后 manifest 开发任务数应为 1：${statsTaskCount(manifestAfter, devId)}`)
  assert.equal(statsVisibleOf(manifestAfter, devId), 1, `改后 manifest 开发可见行应为 1：${statsVisibleOf(manifestAfter, devId)}`)
  assert.equal(globalVisible(manifestAfter), 1, '全局 visible 应仍为 1')
  assert.equal(shardHas(agent.dir, manifestAfter, devId, first.id), true, '「开发」分片应能读到被纠正的条')
  assert.equal(shardHas(agent.dir, manifestAfter, projectId, first.id), false, '「项目」分片不该还留着这条')

  // 改对之后不带 typeName 再记一次：回执类型要跟着旧条（inherited），不能再自称「未分类」。
  const inherited = agent.record({ intent, action, outcome: 'success' })
  assert.equal(inherited.action, 'updated', `不带类型重记应就地更新，实际 ${inherited.action}`)
  assert.equal(inherited.id, first.id)
  assert.equal(inherited.typeName, '开发', `回执类型应跟着旧条「开发」，实际 ${inherited.typeName}（落库 ${rowOf(agent.dir, first.id).typeName}）`)
  assert.equal(inherited.hits, 3, `hits 应累加到 3：实际 ${inherited.hits}`)
  assert.equal(inherited.typeWarning, undefined, '继承到已归属类型时不该报「未分类」提示')
  assert.equal(visibleRows(agent.dir).length, 1, '继承合并不该新增条')

  // 用户接着说「另有一类事以后单独归档：资料归档」→ 新类型首次落库（快路径），回执要报 typeCreated。
  const fresh = agent.record({ intent: '把历年的资料按年份归档', action: '建 年份/类别 两级目录', outcome: 'success', typeName: '资料归档' })
  assert.equal(fresh.action, 'added')
  assert.equal(fresh.typeName, '资料归档')
  assert.equal(fresh.typeCreated, true, `快路径新建类型时回执应报 typeCreated=true，实际 ${String(fresh.typeCreated)}`)
  assert.equal(fresh.typeMergedInto, undefined, '不该被近似类型吞掉')
  const listFinal = agent.type({ action: 'list' })
  assert.equal(countOf(listFinal, '资料归档'), 1)
  assert.equal(countOf(listFinal, '开发'), 1)
  assert.equal(countOf(listFinal, '项目'), 0)
  assert.equal(sumCounts(listFinal), 2, '类型页合计应等于可见条数 2')
  assert.equal(visibleRows(agent.dir).length, 2)
  console.log(`   · ${first.id}：项目 → 开发（${fixed.action}、同 id、hits=${fixed.hits}）；类型页 项目 ${countOf(listBefore, '项目')}→${countOf(listAfter, '项目')}、开发 ${countOf(listBefore, '开发')}→${countOf(listAfter, '开发')}、目录名数 ${namesBefore.length}→${listAfter.types.length}；manifest 项目 ${statsTaskCount(manifestBefore, projectId)}→${statsTaskCount(manifestAfter, projectId)}、开发 ${statsTaskCount(manifestBefore, devId)}→${statsTaskCount(manifestAfter, devId)}；分片已迁移；不带类型重记 → 回执「${inherited.typeName}」hits=${inherited.hits}；新类型「资料归档」typeCreated=${String(fresh.typeCreated)}、类型页合计 ${sumCounts(listFinal)}`)
})

await check('③ 两个窗口（不同 sessionId）先后记同一条：合并 1 条、hits=2、类型取后者显式给的，落盘 sessionId 仍属首记窗口', () => {
  const agent = agentOf()
  const intent = '整理知识库里的历史会议记录'
  const action = '按项目主题建两级目录'
  const windowA = windowOf('sess-r7-window-a')
  const windowB = windowOf('sess-r7-window-b')

  // 窗口 A：模型漏了分类 → 落未分类。
  const first = agent.record({ intent, action, outcome: 'success' }, windowA)
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '未分类')
  assert.equal(first.typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')
  assert.equal(first.hits, 1)
  assert.equal(rowOf(agent.dir, first.id).sessionId, 'sess-r7-window-a')

  // 窗口 B（另一会话）：同一 intent+action，模型显式补「项目」→ 就地合并、改类型、累加 hits。
  const second = agent.record({ intent, action, outcome: 'success', typeName: '项目' }, windowB)
  assert.equal(second.action, 'updated', `跨会话同做法应合并，实际 action=${second.action}`)
  assert.equal(second.id, first.id, '两个窗口应落到同一条经验')
  assert.equal(second.hits, 2, `hits 应累加到 2：实际 ${second.hits}`)
  assert.equal(second.typeName, '项目', `类型应取后者显式给的值，实际 ${second.typeName}`)
  assert.equal(second.typeWarning, undefined, '补上类型后不该再报未分类')

  // 查库：仍是一条；sessionId 仍属首记窗口（合并就地更新，不迁移归属）。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `两个窗口记同一做法应只留一条，实际 ${rows.length}`)
  assert.equal(rows[0].hits, 2)
  assert.equal(rows[0].typeName, '项目')
  assert.equal(rows[0].typeId, typeByName(agent.dir, '项目').id)
  assert.equal(rows[0].sessionId, 'sess-r7-window-a', `落盘 sessionId 应是首记窗口：${rows[0].sessionId}`)

  // 类型页：未分类 0 / 项目 1，合计 1；同做法键指向「项目」。
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '未分类'), 0, `改类型后「未分类」应为 0：${countOf(list, '未分类')}`)
  assert.equal(countOf(list, '项目'), 1)
  assert.equal(sumCounts(list), 1)
  assert.equal(taskIndexOf(readManifest(agent.dir))[taskKeyOf(intent, action)], typeByName(agent.dir, '项目').id)
  console.log(`   · A（未分类，hits=${first.hits}）→ B（显式 项目，${second.action}、同 id、hits=${second.hits}）；可见 ${rows.length} 条、sessionId=${rows[0].sessionId}；类型页 未分类=${countOf(list, '未分类')} / 项目=${countOf(list, '项目')}；同做法键→项目`)
})

await check('④ 10 轮混合（手动/自动/两次纠正/两次 verdict 回填）：条数、未分类占比、pending 全部清空（无 TTL skipped）', () => {
  const agent = agentOf()
  seedFamily(agent, 4)
  const session = windowOf('sess-r7-case4')
  const receipts = []

  // 1 手动：给类型（项目）——第 8 轮会被纠正。
  receipts.push(agent.record({ intent: '给导出功能加一个筛选条件', action: '改表格列定义', outcome: 'success', typeName: '项目' }, session))
  // 2 手动：不给类型（落未分类），第 5 轮由用户纠正。
  receipts.push(agent.record({ intent: '把周会纪要整理成正式文档', action: '统一标题层级', outcome: 'success' }, session))
  // 3 自动：与前置簇相近 → 应路由到「开发」。
  const autoA = agent.record(autoTurn('校验 0.21.3 R7 模拟真实报告：逐条核对证据', 'docs/r7-c4-a.md', { sessionId: 'sess-r7-case4', turn: 41 }), session)
  receipts.push(autoA)
  // 4 自动：无同族 → 未分类 pending；回执应提醒第 3 轮那条 pending。
  const autoB = agent.record(autoTurn('整理桌面上的发票扫描件到归档目录', 'docs/r7-c4-b.png', { sessionId: 'sess-r7-case4', turn: 42 }), session)
  receipts.push(autoB)
  // 5 纠正第 2 轮：未分类 → 办公。
  receipts.push(agent.record({ intent: '把周会纪要整理成正式文档', action: '统一标题层级', outcome: 'success', typeName: '办公', note: '用户纠正：应归办公' }, session))
  // 6 手动：给类型（系统）。
  receipts.push(agent.record({ intent: '给会话注入加一个去重标识', action: '改写 header 字段', outcome: 'success', typeName: '系统' }, session))
  // 7 回填 verdict：把第 3、4 轮的自动 pending 一次结掉（真实使用里是下一轮顺手回填）。
  const backfill = agent.recall({
    intent: '核对这两轮自动记录的结果',
    verdicts: [{ id: autoA.id, outcome: 'success' }, { id: autoB.id, outcome: 'success' }],
  }, session)
  receipts.push(backfill)
  // 8 纠正第 1 轮：项目 → 内容。
  receipts.push(agent.record({ intent: '给导出功能加一个筛选条件', action: '改表格列定义', outcome: 'success', typeName: '内容', note: '用户纠正：应归内容' }, session))
  // 9 自动：无同族 → 未分类 pending。
  const autoC = agent.record(autoTurn('规划下周的排期表并通知相关同事', 'docs/r7-c4-c.md', { sessionId: 'sess-r7-case4', turn: 43 }), session)
  receipts.push(autoC)
  // 10 手动 + 顺手回填第 9 轮的 pending（回执不能同时说 decided 又列进 pending）。
  receipts.push(agent.record({
    intent: '清理旧日志目录并留一份清单',
    action: '按大小排序后归档',
    outcome: 'success',
    typeName: '运维',
    verdicts: [{ id: autoC.id, outcome: 'success' }],
  }, session))

  assert.equal(receipts.length, 10, `应跑满 10 轮，实际 ${receipts.length}`)

  // 自动记录的类型分布：A 归族，B/C 未分类。
  assert.ok(autoA.routedCluster !== undefined, `第 3 轮自动记录应被真实簇路由：${JSON.stringify(autoA).slice(0, 240)}`)
  assert.equal(autoA.typeName, '开发', `第 3 轮应归「开发」，实际 ${autoA.typeName}`)
  assert.ok(Number(autoA.routedCluster.score) >= AUTO_ROUTE_MIN_SCORE, `路由分数应过默认门槛：${autoA.routedCluster.score}`)
  assert.equal(autoB.typeName, '未分类')
  assert.equal(autoC.typeName, '未分类')

  // pending 流程：第 4 轮回执应真的提醒过第 3 轮那条（证明它确实处于 pending，而不是被 TTL 提前判掉）。
  assert.ok(Array.isArray(receipts[3].pending) && receipts[3].pending.some((item) => item.id === autoA.id), `第 4 轮回执应提醒第 3 轮的 pending：${JSON.stringify(receipts[3].pending)}`)
  // 第 7 轮集中回填两笔；第 10 轮回填第三笔，且当轮回执不再把它列进 pending（R4 修复：快照后按真实 verdict 过滤）。
  assert.deepEqual(backfill.verdicts, { ok: 2 }, `第 7 轮应回填两笔：${JSON.stringify(backfill.verdicts)}`)
  assert.deepEqual(receipts[9].verdicts, { ok: 1 }, `第 10 轮应回填一笔：${JSON.stringify(receipts[9].verdicts)}`)
  assert.equal(receipts[9].pending, undefined, `回填当轮不该再把已判定的条列进 pending：${JSON.stringify(receipts[9].pending)}`)

  // 两次纠正：都是 updated、同 id、hits=2、类型改成目标。
  for (const item of [
    { from: receipts[1], fix: receipts[4], typeName: '办公' },
    { from: receipts[0], fix: receipts[7], typeName: '内容' },
  ]) {
    assert.equal(item.from.action, 'added')
    assert.equal(item.fix.action, 'updated', `纠正应就地更新：${item.fix.action}`)
    assert.equal(item.fix.id, item.from.id, '纠正应落在原条上')
    assert.equal(item.fix.hits, 2, `纠正后 hits 应为 2：${item.fix.hits}`)
    assert.equal(item.fix.typeName, item.typeName)
    assert.equal(item.fix.typeWarning, undefined, '纠正成功不该再报未分类')
  }

  // 统计：前置造簇 4 条 + 10 轮里的 7 条记录（两次纠正不新增、两次回填不新增）= 11 条可见。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 11, `可见条应为 11，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  const unclassified = rows.filter((row) => row.typeName === '未分类')
  assert.equal(unclassified.length, 2, `未分类应 2 条（B/C 两条自动记录）：${unclassified.map((row) => row.intent).join('；')}`)
  const ratio = unclassified.length / rows.length
  assert.equal(ratio.toFixed(4), (2 / 11).toFixed(4), `未分类占比应为 ${(2 / 11 * 100).toFixed(2)}%，实际 ${(ratio * 100).toFixed(2)}%`)
  assert.equal(rows.filter((row) => row.origin === 'auto').length, 3, '自动来源应 3 条')
  assert.equal(rows.filter((row) => row.origin === 'auto' && row.typeName === '未分类').length, 2)
  assert.equal(rows.filter((row) => row.origin === 'auto' && row.typeName === '开发').length, 1)

  // pending 是否清空：落库 pending=0、skipped=0（不是被 TTL 判掉而“被动清空”），三笔自动条都已 decided。
  assert.equal(pendingRowsOf(agent.dir).length, 0, `10 轮后 pending 应清空：${pendingRowsOf(agent.dir).map((row) => row.id).join('、')}`)
  const skipped = readStore(agent.dir).experiences.filter((row) => row.verdict === 'skipped')
  assert.equal(skipped.length, 0, `不该有 TTL skipped 条：${skipped.map((row) => row.id).join('、')}`)
  for (const receipt of [autoA, autoB, autoC]) {
    assert.equal(rowOf(agent.dir, receipt.id).verdict, 'decided', `自动条 ${receipt.id} 应已 decided`)
  }
  assert.equal(rowOf(agent.dir, autoA.id).outcome, 'success')
  assert.equal(rowOf(agent.dir, autoB.id).outcome, 'success')
  assert.equal(rowOf(agent.dir, autoC.id).outcome, 'success')

  // 类型页计数自洽（分片/分组/统计都靠主分类）：合计 = 可见条数。
  const list = agent.type({ action: 'list' })
  assert.equal(sumCounts(list), rows.length, `类型页合计 ${sumCounts(list)} 应等于可见条 ${rows.length}`)
  assert.equal(countOf(list, '开发'), 5, `开发应 5 条（前置 4 + 自动 A 1）：${countOf(list, '开发')}`)
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '内容'), 1)
  assert.equal(countOf(list, '系统'), 1)
  assert.equal(countOf(list, '运维'), 1)
  assert.equal(countOf(list, '项目'), 0, `第 1 轮已从项目纠正到内容：${countOf(list, '项目')}`)
  assert.equal(countOf(list, '未分类'), 2)
  console.log(`   · 10 轮（手动 6 含 2 次纠正 + 自动 3 + 回填 2 次）+ 前置造簇 4 → 可见 ${rows.length} 条（自动 ${rows.filter((row) => row.origin === 'auto').length}）；自动 A 路由「${autoA.typeName}」（score ${autoA.routedCluster.score}）；未分类 ${unclassified.length}/${rows.length}（${(ratio * 100).toFixed(2)}%）；pending 落库 ${pendingRowsOf(agent.dir).length} / skipped ${skipped.length}；两次纠正均 updated、同 id、hits=2；类型页 开发=${countOf(list, '开发')} / 办公=${countOf(list, '办公')} / 内容=${countOf(list, '内容')} / 系统=${countOf(list, '系统')} / 运维=${countOf(list, '运维')} / 未分类=${countOf(list, '未分类')}`)
})

await check('⑤ 设置里关 autoAssign（同一实例、不重启）：自动全落未分类、手动不受影响；改回 true 恢复', () => {
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoAssign, true)
  const home = newHome()
  const env = { DSH_HOME: home }
  const dir = newDir()
  const agent = settingsAgent({ dataDir: dir, env })
  seedFamily(agent)
  const session = windowOf('sess-r7-case5')

  // 用户在设置页关掉「自动记录归族」，写 settings.json（下一次读键即生效，不重建工具实例）。
  writeEngineConfig({ autoAssign: false }, env)
  assert.equal(readSavedEngineConfig(env).autoAssign, false)
  assert.ok(fs.existsSync(settingsFile(env)), `设置文件应在：${settingsFile(env)}`)
  assert.ok(settingsFile(env).startsWith(home), `设置必须落在临时 DSH_HOME 内：${settingsFile(env)}`)

  // 关掉归族期间照旧有自动记录；两条用的 intent 在簇里分数够（下面先探针证明），关掉后仍必须落未分类。
  const offIntents = ['校验 0.21.3 R7 白盒报告：逐条核对证据', '校验 0.21.3 R7 黑盒报告：逐条核对证据']
  for (const intent of offIntents) {
    const probe = routeCluster(readStore(dir), intent, { minScore: 0.01 })
    assert.ok(Number(probe.score) >= AUTO_ROUTE_MIN_SCORE, `探针：关掉前的簇分数应够（${intent}）：${probe.score}`)
  }
  const autoOff = offIntents.map((intent, index) => agent.record(
    autoTurn(intent, `docs/r7-off-${index + 1}.md`, { sessionId: 'sess-r7-case5', turn: 41 + index }),
    session,
  ))
  for (const receipt of autoOff) {
    assert.equal(receipt.action, 'added')
    assert.equal(receipt.typeName, '未分类', `autoAssign=false 时自动记录不该归族：${JSON.stringify(receipt).slice(0, 200)}`)
    assert.equal(receipt.routedCluster, undefined, '关掉自动归族时不该有 routedCluster')
    assert.equal(receipt.typeWarning, undefined, '自动记录未分类不冒充「补一次 typeName」')
    assert.equal(receipt.verdict, 'pending')
  }

  // 手动不受影响：给了类型就落类型；没给就未分类 + D1 定稿提示（手动本来也不归族）。
  const manualTyped = agent.record({ intent: '把评审意见整理成一份表格', action: '按模块分栏汇总', outcome: 'success', typeName: '办公' }, session)
  assert.equal(manualTyped.typeName, '办公')
  assert.equal(manualTyped.typeWarning, undefined)
  const manualBare = agent.record({ intent: '快速整理下载目录', action: '按扩展名分组', outcome: 'success' }, session)
  assert.equal(manualBare.typeName, '未分类')
  assert.equal(manualBare.routedCluster, undefined, '手动记录不做引擎路由（D1/D3）')
  assert.equal(manualBare.typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')

  // 关掉期间：前置 3 + 自动 2 + 手动 2 = 7 条；未分类 = 自动 2 + 手动留下的 1 = 3。
  let rows = visibleRows(agent.dir)
  assert.equal(rows.length, 7, `关掉期间应 7 条可见，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  let list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '开发'), 3, '关掉期间自动记录不该再进「开发」')
  assert.equal(countOf(list, '未分类'), 3, `关掉期间未分类应 3 条：${countOf(list, '未分类')}`)
  assert.equal(countOf(list, '办公'), 1)

  // 改回 true：同一个工具实例，下一次自动记录就恢复归族。
  writeEngineConfig({ autoAssign: true }, env)
  assert.equal(readSavedEngineConfig(env).autoAssign, true)
  const autoOn = [44, 45].map((turn, index) => agent.record(
    autoTurn(`校验 0.21.3 R7 ${['健壮', '模拟真实'][index]}报告：逐条核对证据`, `docs/r7-on-${index + 1}.md`, { sessionId: 'sess-r7-case5', turn }),
    session,
  ))
  for (const receipt of autoOn) {
    assert.equal(receipt.typeName, '开发', `改回 true 后自动记录应归族，实际 ${receipt.typeName}`)
    assert.ok(receipt.routedCluster !== undefined, '恢复后要带 routedCluster')
    assert.ok(Number(receipt.routedCluster.score) >= AUTO_ROUTE_MIN_SCORE, `路由分数应过默认门槛：${receipt.routedCluster.score}`)
  }

  rows = visibleRows(agent.dir)
  list = agent.type({ action: 'list' })
  assert.equal(rows.length, 9, `恢复后应 9 条可见，实际 ${rows.length}`)
  assert.equal(countOf(list, '开发'), 5, `恢复后开发应 5 条（前置 3 + 恢复后 2）：${countOf(list, '开发')}`)
  assert.equal(countOf(list, '未分类'), 3, '恢复只影响新记录，老未分类条不该被回头改写')
  assert.equal(countOf(list, '办公'), 1)
  console.log(`   · 同一实例：settings.autoAssign=false → 自动 2 条落「未分类」（无 routedCluster，探针分数本已过门槛）、手动给类型仍「办公」、手动留空仍「未分类」+定稿提示；改回 true → 自动 2 条归族「${autoOn[0].typeName}」（score ${autoOn[0].routedCluster.score} / ${autoOn[1].routedCluster.score}）；可见 7→${rows.length} 条、开发 3→${countOf(list, '开发')}、未分类 ${countOf(list, '未分类')}`)
})

await check('⑥ autoRouteMinScore=0.99 vs 0.01 各跑 3 条自动记录：归族率 0/3 vs 3/3（分数先实测）', () => {
  const cases = [
    { label: '高门槛 0.99', env: { DSH_HOME: newHome() }, dir: newDir(), threshold: 0.99 },
    { label: '低门槛 0.01', env: { DSH_HOME: newHome() }, dir: newDir(), threshold: 0.01 },
  ]
  const labels = ['白盒', '黑盒', '健壮']
  const intents = labels.map((label) => `校验 0.21.3 R7 ${label}报告：逐条核对证据`)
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
      autoTurn(intent, `docs/r7-thr-${index + 1}.md`, { sessionId: 'sess-r7-case6', turn: 60 + index }),
      windowOf('sess-r7-case6'),
    ))
    const routed = receipts.filter((receipt) => receipt.routedCluster !== undefined)
    assert.equal(new Set(receipts.map((receipt) => receipt.id)).size, 3, `${item.label}：3 条自动记录应是 3 个独立 id`)
    outcomes.push({ ...item, scores, receipts, routed, list: agent.type({ action: 'list' }), rows: visibleRows(item.dir).length })
  }

  const [high, low] = outcomes
  assert.equal(high.routed.length, 0, `0.99 门槛下应 0/3 归族，实际 ${high.routed.length}/3：${high.receipts.map((receipt) => `${receipt.typeName}@${receipt.routedCluster ? receipt.routedCluster.score : '-'}`).join(' / ')}`)
  assert.equal(low.routed.length, 3, `0.01 门槛下应 3/3 归族，实际 ${low.routed.length}/3：${low.receipts.map((receipt) => `${receipt.typeName}@${receipt.routedCluster ? receipt.routedCluster.score : '-'}`).join(' / ')}`)
  for (const receipt of high.receipts) {
    assert.equal(receipt.typeName, '未分类', `0.99 门槛下应落未分类：${JSON.stringify(receipt).slice(0, 200)}`)
    assert.equal(receipt.typeWarning, undefined, '自动记录未分类不冒充「补一次 typeName」')
  }
  for (const receipt of low.receipts) {
    assert.equal(receipt.typeName, '开发', `0.01 门槛下应归「开发」，实际 ${receipt.typeName}`)
    assert.ok(Number(receipt.routedCluster.score) > 0.01, `路由分数应真的过 0.01：${receipt.routedCluster.score}`)
    assert.equal(receipt.typeCreated, undefined, '路由到的类型已存在，不该报新建')
  }

  // 查库：两边都是 3 前置 + 3 自动 = 6 条，但类型分布相反。
  const highList = high.list
  const lowList = low.list
  assert.equal(high.rows, 6, `高门槛库应 6 条，实际 ${high.rows}`)
  assert.equal(low.rows, 6, `低门槛库应 6 条，实际 ${low.rows}`)
  assert.equal(countOf(highList, '未分类'), 3, `高门槛库未分类应 3：${countOf(highList, '未分类')}`)
  assert.equal(countOf(highList, '开发'), 3, `高门槛库开发应仍是前置 3：${countOf(highList, '开发')}`)
  assert.equal(countOf(lowList, '未分类'), 0, `低门槛库未分类应 0：${countOf(lowList, '未分类')}`)
  assert.equal(countOf(lowList, '开发'), 6, `低门槛库开发应 6（前置 3 + 归族 3）：${countOf(lowList, '开发')}`)
  console.log(`   · 探针分数 [${high.scores.join(' / ')}]；门槛 0.99 → 归族 ${high.routed.length}/3（全部未分类，全部 pending）；门槛 0.01 → 归族 ${low.routed.length}/3（${low.routed.map((receipt) => receipt.routedCluster.score).join(' / ')}）；两库各 ${high.rows} / ${low.rows} 条，未分类 ${countOf(highList, '未分类')} vs ${countOf(lowList, '未分类')}`)
})

await check('⑦ 手动漏填的未分类条不被自动路由跨类型改写：自动只能新开一条（typeFromRoute），旧条类型/hits 原样', () => {
  const agent = agentOf()
  seedFamily(agent)
  const session = windowOf('sess-r7-case7')
  const intent = '校验 0.21.3 R7 直播报告：逐条核对证据'
  const autoArgs = autoTurn(intent, 'docs/r7-case7-a.md', { sessionId: 'sess-r7-case7', turn: 71 })

  // 探针：这条 intent 在簇里分数够高（自动记录会命中），手动记录却必须不归族。
  const probe = routeCluster(readStore(agent.dir), intent, { minScore: 0.01 })
  assert.equal(probe.fallback, false, `探针应命中簇：${JSON.stringify(probe)}`)
  assert.ok(Number(probe.score) >= AUTO_ROUTE_MIN_SCORE, `探针分数应过自动门槛：${probe.score}`)

  // 回合 N：模型手动记了一条，但漏填分类 → 未分类（动作与自动钩子同口径，模拟同一回合的两次记录）。
  const manual = agent.record({ intent, action: autoArgs.action, outcome: 'success' }, session)
  assert.equal(manual.action, 'added')
  assert.equal(manual.typeName, '未分类', `手动记录不得自动归族：${JSON.stringify(manual).slice(0, 240)}`)
  assert.equal(manual.routedCluster, undefined, '手动路径不该有 routedCluster（D3）')
  assert.equal(manual.typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')
  assert.equal(manual.hits, 1)

  // 回合 N+1：自动钩子记同一 intent+action，路由命中「开发」——不能把上面那条手动条改写成开发。
  const auto = agent.record(autoArgs, session)
  assert.equal(auto.action, 'added', `自动记录应新开一条而不是改写手动条，实际 ${auto.action}`)
  assert.notEqual(auto.id, manual.id, '自动记录不该落到手动条的 id 上')
  assert.equal(auto.typeName, '开发', `自动记录应归路由簇「开发」，实际 ${auto.typeName}`)
  assert.ok(auto.routedCluster !== undefined, '自动记录应带 routedCluster')
  assert.equal(auto.verdict, 'pending')

  // 手动条原样：类型仍未分类、hits 仍 1、判定不被自动记录带跑。
  const manualRow = rowOf(agent.dir, manual.id)
  assert.equal(manualRow.typeName, '未分类', `手动未分类条被改写了：${manualRow.typeName}`)
  assert.equal(manualRow.typeId, 'ty_other')
  assert.equal(manualRow.hits, 1, `手动条 hits 不该被自动记录累加：${manualRow.hits}`)
  assert.equal(manualRow.verdict, 'decided')
  assert.equal(rowOf(agent.dir, auto.id).typeName, '开发')

  // 两条并存：开发 4（前置 3 + 自动 1）/ 未分类 1。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 5, `应 5 条可见（前置 3 + 手动 1 + 自动 1），实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '开发'), 4, `开发应 4 条：${countOf(list, '开发')}`)
  assert.equal(countOf(list, '未分类'), 1, `未分类应仍是手动 1 条：${countOf(list, '未分类')}`)
  assert.equal(sumCounts(list), 5)

  // 同做法键现在指向两个类型（旧条未分类 + 新条开发），证明确实是两条、索引没被覆盖成一条。
  const listed = String(taskIndexOf(readManifest(agent.dir))[taskKeyOf(intent, autoArgs.action)] || '')
  const typeIds = listed.split(',').filter(Boolean).sort()
  const devId = typeByName(agent.dir, '开发').id
  assert.deepEqual(typeIds, ['ty_other', devId].sort(), `同做法键应登记两个类型（未分类 + 开发 ${devId}）：${listed}`)
  assert.equal(rowOf(agent.dir, auto.id).typeId, devId, '自动条应落在「开发」类型下')
  console.log(`   · 探针 ${probe.score}（手动不归族 → 未分类 + 提示）；自动 ${auto.id} 路由「开发」（score ${auto.routedCluster.score}）${auto.action} 新条；手动 ${manual.id} 仍 未分类/hits=${manualRow.hits}/decided；可见 ${rows.length} 条、开发=${countOf(list, '开发')} / 未分类=${countOf(list, '未分类')}；同做法键=${listed}`)
})

await check('⑧ 真实脏输入：500 码点含 emoji 的 intent / 2000 码点的 note 按码点不劈 emoji；控制字符-only intent 空键退慢路径、重记仍合并不分裂', () => {
  const agent = agentOf()
  const session = windowOf('sess-r7-case8')

  // 用户从聊天里粘贴的超长标题：恰好 500 个码点，其中 488 个是 emoji（UTF-16 长度 988 > 500）。
  const longIntent = `盘点二〇二五年的归档截图${'😀'.repeat(488)}`
  assert.equal(Array.from(longIntent).length, 500, '构造：intent 应恰好 500 码点')
  assert.ok(longIntent.length > 500, `构造：UTF-16 长度应超 500，实际 ${longIntent.length}`)
  const longNote = `归档说明${'📦'.repeat(1996)}`
  assert.equal(Array.from(longNote).length, 2000, '构造：note 应恰好 2000 码点')

  const long = agent.record({ intent: longIntent, action: '按年份建归档目录', outcome: 'success', typeName: '办公', note: longNote }, session)
  assert.equal(long.action, 'added')
  const longRow = rowOf(agent.dir, long.id)
  assert.equal(longRow.intent, longIntent, '恰好 500 码点不该被截断')
  assert.equal(Array.from(longRow.intent).length, 500, `落库 intent 应是 500 码点：${Array.from(longRow.intent).length}`)
  assert.equal(longRow.intent.includes('…'), false, '没超码点上限不该补省略号')
  assert.equal(longRow.intent.endsWith('😀'), true, '结尾 emoji 不能被劈成半个代理对')
  assert.equal(longRow.note, longNote, '恰好 2000 码点的 note 不该被截断')
  assert.equal(Array.from(longRow.note).length, 2000)
  assert.equal(longRow.note.endsWith('📦'), true, 'note 结尾 emoji 也要完整')

  // 用户又从终端复制了一段只有控制字符的「标题」：写侧不拒收（已知局限：仍落 1 行），
  // 但做法键必须为空 → 快路径退回慢路径，同一句再记一次要合并，而不是再裂一条。
  const dirtyIntent = '\u0001\u0002\u0003\u0004\u0005'
  assert.equal(taskKeyOf(dirtyIntent, '整理目录'), '', '控制字符-only intent 应算出空做法键')
  const dirtyFirst = agent.record({ intent: dirtyIntent, action: '整理目录', outcome: 'success' }, session)
  assert.equal(dirtyFirst.action, 'added')
  assert.equal(dirtyFirst.typeName, '未分类')
  assert.equal(dirtyFirst.typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')
  assert.equal(rowOf(agent.dir, dirtyFirst.id).intent, dirtyIntent, '写侧保持原样（控制字符不被静默改写）')

  const dirtyAgain = agent.record({ intent: dirtyIntent, action: '整理目录', outcome: 'success' }, session)
  assert.equal(dirtyAgain.action, 'updated', `空键重记应合并而不是新增，实际 ${dirtyAgain.action}`)
  assert.equal(dirtyAgain.id, dirtyFirst.id, '空键重记应落在同一条')
  assert.equal(dirtyAgain.hits, 2, `空键重记 hits 应累加到 2：${dirtyAgain.hits}`)

  // 总账：超长条 + 控制字符条 = 2 条；空键不进同做法键索引。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 2, `应只有 2 条可见（超长 1 + 控制字符 1），实际 ${rows.length}`)
  const index = taskIndexOf(readManifest(agent.dir))
  assert.equal(Object.prototype.hasOwnProperty.call(index, ''), false, '空做法键不该进 taskIndex')
  for (const [key, value] of Object.entries(index)) {
    assert.ok(key.length > 0 && String(value).length > 0, `taskIndex 存在空键/空值：${key}=${value}`)
  }
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '未分类'), 1)
  assert.equal(sumCounts(list), 2)
  console.log(`   · intent ${Array.from(longRow.intent).length} 码点 / UTF-16 ${longRow.intent.length}、无省略号、结尾 ${longRow.intent.slice(-2)}；note ${Array.from(longRow.note).length} 码点完整；控制字符-only 键='${taskKeyOf(dirtyIntent, '整理目录')}'，首记 ${dirtyFirst.action}、重记 ${dirtyAgain.action}、同 id、hits=${dirtyAgain.hits}，可见 ${rows.length} 条，taskIndex 无空键`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
