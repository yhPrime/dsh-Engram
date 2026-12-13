/**
 * 迭代 0.21.3 · 第 8 轮 · 模拟真实使用（跨轮剧本 + 用户纠正 + 跨会话）
 *
 * 复验 0.21.3 主分类口径与 R1~R7 修复在连续真实回合里的表现
 * （计划书-标签分类与召回治理 §0.1 D1~D4 / §14 九项 / §21.1 / §22 / §23 / §24）：
 *   ① 剧本「自动记录落未分类 → 用户说这条分类错了 → 模型补 typeName」的新侧面：
 *      用户连改两次分类（两次都只给 typeName、不给 outcome，真实会话里「先改分类、成败后补」），
 *      类型每条都就地对上、hits 1→2→3、待判定仍 pending；最后由下一轮 verdicts 回填结掉，
 *      再查库：单条、类型是最后一次纠正的、分片与 manifest 同口径；全程未分类计数归零；
 *   ② 剧本「先记错类型 → 同一条改对」的新侧面：改类型的动作换成**类型页的改挂**（`engram_type assign`，
 *      而不是重记一次记录），验证旧类型/新类型统计、manifest、分片物理位置、同做法键一起迁移；
 *      对照组（正确的那条）不受影响；改挂后不带 typeName 重记 → 回执跟旧条（inherited）；
 *      「未分类」不能被当改挂目标（口径：合法落点但不能被 assign 进来）；
 *   ③ 两窗口（不同 sessionId）先后记同一条的新侧面：窗口 A 显式给类型、窗口 B **不给类型**
 *      （后者没显式给 → 类型保持 A 的，回执 inherited 而不是自称未分类），窗口 C 再显式给另一个类型
 *      → 类型取最后显式给的那个；全程合并 1 条、hits 1→2→3、落盘 sessionId 仍属首记窗口；
 *   ④ 10 轮混合（自动/手动/两次纠正/一次改挂/一次 verdict 回填）的新侧面：逐轮回执的 pending 序列
 *      与落库一致、最后一次回填当轮不把自己列进 pending；10 轮后条数、未分类占比（0 或可解释的值）、
 *      pending 与 skipped 双双为 0；
 *   ⑤ 设置里关 `autoAssign`（同一工具实例、不重启）→ 自动记录全落未分类、手动不受影响；
 *      **关停期间用户纠正掉其中一条**；改回 true 后：同一 intent 的自动记录合并进已纠正那条，
 *      而仍留在未分类的另一条**不得被自动路由跨类型改写**（只能新开一条，`typeFromRoute`）；
 *   ⑥ `autoRouteMinScore` 在**同一个库、同一个工具实例**里从 0.99 翻到 0.01：同一批 3 条自动记录
 *      由 0/3 变 3/3（分数先实测）；再额外钉住门槛的精确边界（等于实测分数仍然命中、分数 + 0.0001 不命中）；
 *   ⑦ （新增角度）跨窗口回填：窗口 B 拿窗口 A 的 pending id 回填 → 明确拒绝且条仍 pending；
 *      回到窗口 A 回填 → 成功；对照：同一做法在窗口 B **改分类**可以合并（会话隔离只针对判定回填）；
 *   ⑧ （新增角度）带 `verdicts` 的纠正回合（按 tools.js 的门控必然走慢路径）与不带 `verdicts`（快路径）
 *      在共用回执字段、类型页、分片统计上一致；慢路径同轮把被回填的 pending 结掉，且当轮回执不再列它。
 *
 * 纪律：行为只经 engram_record / engram_recall / engram_type 的 execute() 观察；除核对落盘 store
 * （经验行 / 类型表）、manifest（stats / 同做法键索引）、分片记录外，不 import 内核业务函数。
 * 每个用例独立临时库，互不污染；不 commit/push/install/重启，不改已有测试断言、不删用例。
 *
 * Run: node kernel/tests/iter-0213-r8-simuse.test.mjs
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r8-simuse-'))
const newHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r8-home-'))
const visibleRows = (dir) => visibleExperiences(readStore(dir))
const typeByName = (dir, name) => readStore(dir).types.find((type) => type.name === name)
const rowOf = (dir, id) => visibleRows(dir).find((row) => row.id === id)
const countOf = (list, name) => Number((list.types.find((type) => type.name === name) || {}).count || 0)
const pendingRowsOf = (dir) => readStore(dir).experiences.filter((row) => row.verdict === 'pending')
const sumCounts = (list) => list.types.reduce((sum, type) => sum + Number(type.count || 0), 0)
const countTable = (list) => list.types.map((type) => `${type.name}=${Number(type.count || 0)}`).join(' / ')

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
    sessionId: options.sessionId === undefined ? 'sess-r8-simuse' : options.sessionId,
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
      intent: `校验 0.21.3 R8 ${labels[index]}报告：逐条核对证据`,
      action: '逐条核对断言与实测数字',
      outcome: 'success',
      typeName,
      taskId: `task-seed-r8-${index + 1}`,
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

await check('① 自动落未分类 → 用户两次「这条分类错了」只补 typeName → 类型逐次改对、hits 1→2→3、判后回填结掉', () => {
  const agent = settingsAgent({ dataDir: newDir(), env: { DSH_HOME: newHome() } })
  const session = windowOf('sess-r8-case1')
  const args = autoTurn('把客户发来的合同扫描件按客户名重命名后归档', 'docs/r8-case1-a.pdf', { sessionId: 'sess-r8-case1', turn: 21 })

  // 回合 N：自动记录，没有同族簇 → 未分类 + pending（本条 pending 当轮不提醒自己）。
  const auto = agent.record(args, session)
  assert.equal(auto.action, 'added')
  assert.equal(auto.typeName, '未分类', `自动记录应落未分类：${JSON.stringify(auto).slice(0, 200)}`)
  assert.equal(auto.routedCluster, undefined, '无同族时不该有路由结果')
  assert.equal(auto.typeWarning, undefined, '自动记录未分类回执不冒充「补一次 typeName」')
  assert.equal(auto.verdict, 'pending')
  assert.equal(auto.pending, undefined, '本条自己是 pending，但回执的待判定队列不该含它')
  assert.equal(visibleRows(agent.dir).length, 1)
  assert.equal(rowOf(agent.dir, auto.id).sessionId, 'sess-r8-case1', '落盘 sessionId 应等于宿主会话')
  assert.equal(rowOf(agent.dir, auto.id).typeId, 'ty_other', '落盘 typeId 应是未分类')
  assert.equal(rowOf(agent.dir, auto.id).origin, 'auto', '来源应落 auto')

  // 回合 N+1：用户只说「这条分类错了，是办公」——模型**只改类型、不编造成败**（真实会话里成败还没到）。
  const fix1 = agent.record({ intent: args.intent, action: args.action, typeName: '办公', note: '用户纠正：这条分类错了，应归办公' }, session)
  assert.equal(fix1.action, 'updated', `只补 typeName 也应就地更新，实际 action=${fix1.action}`)
  assert.equal(fix1.id, auto.id, '纠正应落在同一条')
  assert.equal(fix1.typeName, '办公')
  assert.equal(fix1.typeWarning, undefined, '纠正成功不该再报未分类')
  assert.equal(fix1.typeCreated, true, '纠正用的「办公」应在本轮按需建出来（回执要说实话）')
  assert.equal(fix1.hits, 2, `hits 应累加到 2：实际 ${fix1.hits}`)
  assert.equal(fix1.verdict, 'pending', '没给 outcome 时不该替用户结掉判定')
  assert.equal(visibleRows(agent.dir).length, 1, '只改类型不该新增条')

  // 回合 N+2：用户又改口「其实这条是系统的事」→ 仍只给类型，再就地改。
  const fix2 = agent.record({ intent: args.intent, action: args.action, typeName: '系统', note: '用户二次纠正：应归系统' }, session)
  assert.equal(fix2.action, 'updated', `二次纠错也应就地更新，实际 action=${fix2.action}`)
  assert.equal(fix2.id, auto.id)
  assert.equal(fix2.typeName, '系统')
  assert.equal(fix2.hits, 3, `hits 应累加到 3：实际 ${fix2.hits}`)
  assert.equal(fix2.verdict, 'pending')
  assert.equal(fix2.typeWarning, undefined)

  // 回合 N+3：这一轮确认做成了 → 用 verdicts 回填（真实使用里是下一轮顺手补判定）。
  const backfill = agent.recall({ intent: '回填上一条纠正后的判定', verdicts: [{ id: auto.id, outcome: 'success' }] }, session)
  assert.deepEqual(backfill.verdicts, { ok: 1 }, `回填应成功一笔：${JSON.stringify(backfill.verdicts)}`)
  assert.equal(backfill.pending, undefined, '刚判定的条不该再列进 pending（R4 修复）')

  // 查库：单条、类型是最后一次纠正的、hits=3、已判定、note 留最后一次用户纠正。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `多次纠正后应仍为 1 条，实际 ${rows.length}`)
  const row = rows[0]
  const systemId = typeByName(agent.dir, '系统').id
  assert.equal(row.id, auto.id)
  assert.equal(row.typeName, '系统')
  assert.equal(row.typeId, systemId, '落盘 typeId 应指回「系统」')
  assert.equal(row.hits, 3)
  assert.equal(row.verdict, 'decided')
  assert.equal(row.outcome, 'success')
  assert.ok(String(row.note || '').includes('二次纠正'), `note 应保留最后一次用户纠正：${row.note}`)

  // 分片物理位置与 manifest 统计跟着最后一次纠正：系统收下、办公/未分类不留、全局仍 1。
  const manifest = readManifest(agent.dir)
  const officeId = typeByName(agent.dir, '办公').id
  assert.equal(shardHas(agent.dir, manifest, systemId, auto.id), true, '「系统」分片应能读到被纠正的条')
  assert.equal(shardHas(agent.dir, manifest, officeId, auto.id), false, '「办公」分片不该还留着这条')
  assert.equal(shardHas(agent.dir, manifest, 'ty_other', auto.id), false, '「未分类」分片不该还留着这条')
  assert.equal(statsTaskCount(manifest, systemId), 1, `manifest 系统任务数应为 1：${statsTaskCount(manifest, systemId)}`)
  assert.equal(statsTaskCount(manifest, officeId), 0, `manifest 办公任务数应归 0：${statsTaskCount(manifest, officeId)}`)
  assert.equal(statsTaskCount(manifest, 'ty_other'), 0)
  assert.equal(globalVisible(manifest), 1)
  assert.equal(taskIndexOf(manifest)[taskKeyOf(args.intent, args.action)], systemId, '同做法键应改指「系统」')

  // 类型页：系统=1 / 办公=0 / 未分类=0，合计等于可见条数。
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '系统'), 1)
  assert.equal(countOf(list, '办公'), 0, `改走之后旧类型应归 0：${countOf(list, '办公')}`)
  assert.equal(countOf(list, '未分类'), 0)
  assert.equal(sumCounts(list), 1)
  assert.equal(pendingRowsOf(agent.dir).length, 0, '落库不应还有 pending 行')
  console.log(`   · N：自动 ${auto.id} 落未分类（pending）；N+1 用户纠错（只给类型）→ 办公 hits=${fix1.hits} 仍 pending；N+2 二次纠错 → 系统 hits=${fix2.hits}；N+3 回填 verdicts=${JSON.stringify(backfill.verdicts)}、回执 pending=${String(backfill.pending)}；可见 1 条、分片 未分类/办公→系统 已搬、manifest 系统=${statsTaskCount(manifest, systemId)} / 办公=${statsTaskCount(manifest, officeId)}、类型页 ${countTable(list)}、落库 pending=${pendingRowsOf(agent.dir).length}`)
})

await check('② 先记错类型 → 用类型页「改挂」改对（不是重记）：统计/分片/索引一起迁移，对照组不受影响，改挂后不带类型重记跟旧条', () => {
  const agent = settingsAgent({ dataDir: newDir(), env: { DSH_HOME: newHome() } })
  const session = windowOf('sess-r8-case2')
  const wrongIntent = '把登录页的文案统一一遍'
  const wrongAction = '逐条替换措辞'
  const rightIntent = '整理接口返回的字段说明'
  const rightAction = '按模块补注释'
  const bareIntent = '把会议录音转成纪要'
  const bareAction = '按议题分段'

  // 用户先在类型页新建两个业务类型（真实 UI 路径：engram_type create），再把三条记录记进来。
  const createdDev = agent.type({ action: 'create', name: '开发', typeDescription: '写代码与修缺陷' })
  assert.equal(createdDev.created, '开发')
  const createdOffice = agent.type({ action: 'create', name: '办公' })
  assert.equal(createdOffice.created, '办公')
  const devId = typeByName(agent.dir, '开发').id
  const officeId = typeByName(agent.dir, '办公').id

  const wrong = agent.record({ intent: wrongIntent, action: wrongAction, outcome: 'success', typeName: '项目' }, session)
  const right = agent.record({ intent: rightIntent, action: rightAction, outcome: 'success', typeName: '项目' }, session)
  const bare = agent.record({ intent: bareIntent, action: bareAction, outcome: 'success' }, session)
  assert.equal(wrong.typeName, '项目')
  assert.equal(right.typeName, '项目')
  assert.equal(bare.typeName, '未分类', '手动记录漏填类型就该落未分类（不归族）')
  assert.equal(bare.typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')

  const projectId = typeByName(agent.dir, '项目').id
  const listBefore = agent.type({ action: 'list' })
  assert.equal(countOf(listBefore, '项目'), 2, `改挂前项目应 2 条：${countOf(listBefore, '项目')}`)
  assert.equal(countOf(listBefore, '开发'), 0)
  assert.equal(countOf(listBefore, '未分类'), 1)
  assert.equal(sumCounts(listBefore), 3)
  const manifestBefore = readManifest(agent.dir)
  assert.equal(statsTaskCount(manifestBefore, projectId), 2)
  assert.equal(globalVisible(manifestBefore), 3)

  // 用户说「那条登录页的记错类了，是开发」→ 走类型页改挂（engram_type assign），不重记。
  const assigned = agent.type({ action: 'assign', id: wrong.id, name: '开发' })
  assert.equal(assigned.action, 'assign')
  assert.equal(assigned.id, wrong.id)
  assert.equal(assigned.from, '项目', `改挂来源应是项目：${JSON.stringify(assigned)}`)
  assert.equal(assigned.to, '开发')
  assert.equal(assigned.typeId, devId)
  assert.equal(assigned.changed, true)

  // 「未分类」是合法落点，但不能被当改挂目标（口径：系统兜底类型不可作为 assign 目标）。
  assert.throws(() => agent.type({ action: 'assign', id: bare.id, name: '未分类' }), /不能作为改挂目标/, '「未分类」不能被当改挂目标')

  // 查库：单条、类型指回开发；对照组（另一条项目）与未分类条原样。
  assert.equal(rowOf(agent.dir, wrong.id).typeName, '开发')
  assert.equal(rowOf(agent.dir, wrong.id).typeId, devId)
  assert.equal(rowOf(agent.dir, wrong.id).hits, 1, '只是改挂分类，不该动 hits')
  assert.equal(rowOf(agent.dir, right.id).typeName, '项目', '对照组不该被连坐')
  assert.equal(rowOf(agent.dir, right.id).hits, 1)
  assert.equal(rowOf(agent.dir, bare.id).typeName, '未分类')

  // 统计迁移：项目 2→1、开发 0→1，合计不变，类型目录不多不少。
  const listAfter = agent.type({ action: 'list' })
  assert.equal(countOf(listAfter, '项目'), 1, `改挂后项目应 1 条：${countOf(listAfter, '项目')}`)
  assert.equal(countOf(listAfter, '开发'), 1, `改挂后开发应 1 条：${countOf(listAfter, '开发')}`)
  assert.equal(countOf(listAfter, '未分类'), 1)
  assert.equal(sumCounts(listAfter), 3, '类型页合计应仍为 3')
  assert.equal(listAfter.types.length, listBefore.types.length, '改挂不该新建类型')

  // manifest 派生统计 + 分片物理位置 + 同做法键同步迁移。
  const manifestAfter = readManifest(agent.dir)
  assert.equal(statsTaskCount(manifestAfter, projectId), 1, `改挂后 manifest 项目应 1：${statsTaskCount(manifestAfter, projectId)}`)
  assert.equal(statsVisibleOf(manifestAfter, projectId), 1)
  assert.equal(statsTaskCount(manifestAfter, devId), 1, `改挂后 manifest 开发应 1：${statsTaskCount(manifestAfter, devId)}`)
  assert.equal(statsVisibleOf(manifestAfter, devId), 1)
  assert.equal(globalVisible(manifestAfter), 3, '全局 visible 应仍为 3')
  assert.equal(shardHas(agent.dir, manifestAfter, devId, wrong.id), true, '「开发」分片应能读到被改挂的条')
  assert.equal(shardHas(agent.dir, manifestAfter, projectId, wrong.id), false, '「项目」分片不该还留着这条')
  assert.equal(taskIndexOf(manifestAfter)[taskKeyOf(wrongIntent, wrongAction)], devId, '同做法键应改指开发')

  // 用户「顺手把那条漏填的也补一下」→ 未分类改挂到办公（合法方向）。
  const assignedBare = agent.type({ action: 'assign', id: bare.id, name: '办公' })
  assert.equal(assignedBare.from, '未分类')
  assert.equal(assignedBare.to, '办公')
  assert.equal(assignedBare.changed, true)
  const listBare = agent.type({ action: 'list' })
  assert.equal(countOf(listBare, '未分类'), 0, `补挂后未分类应归 0：${countOf(listBare, '未分类')}`)
  assert.equal(countOf(listBare, '办公'), 1)
  assert.equal(sumCounts(listBare), 3)

  // 改对之后不带 typeName 再记一次：回执类型要跟着旧条（inherited），不能再自称未分类。
  const inherited = agent.record({ intent: wrongIntent, action: wrongAction, outcome: 'success' }, session)
  assert.equal(inherited.action, 'updated', `不带类型重记应就地更新，实际 ${inherited.action}`)
  assert.equal(inherited.id, wrong.id)
  assert.equal(inherited.typeName, '开发', `回执类型应跟着旧条「开发」，实际 ${inherited.typeName}`)
  assert.equal(inherited.hits, 2, `hits 应累加到 2：实际 ${inherited.hits}`)
  assert.equal(inherited.typeWarning, undefined, '继承到已归属类型时不该报「未分类」提示')
  assert.equal(visibleRows(agent.dir).length, 3, '继承合并不该新增条')
  const listFinal = agent.type({ action: 'list' })
  assert.equal(countOf(listFinal, '开发'), 1)
  assert.equal(countOf(listFinal, '办公'), 1)
  assert.equal(countOf(listFinal, '项目'), 1)
  assert.equal(sumCounts(listFinal), 3)
  console.log(`   · 改挂前 ${countTable(listBefore)} → 改挂后 ${countTable(listAfter)}（'未分类' 不能被 assign 目标）→ 补挂后 ${countTable(listBare)}；manifest 项目 ${statsTaskCount(manifestBefore, projectId)}→${statsTaskCount(manifestAfter, projectId)}、开发 0→${statsTaskCount(manifestAfter, devId)}；分片已迁移；不带类型重记 → 回执「${inherited.typeName}」hits=${inherited.hits}；最终 ${countTable(listFinal)}`)
})

await check('③ 三窗口（不同 sessionId）先后记同一条：合并 1 条、hits 1→2→3；不带类型的窗口跟首记类型，显式给的窗口覆盖', () => {
  const agent = settingsAgent({ dataDir: newDir(), env: { DSH_HOME: newHome() } })
  const intent = '整理知识库里的历史会议记录'
  const action = '按项目主题建两级目录'
  const windowA = windowOf('sess-r8-win-a')
  const windowB = windowOf('sess-r8-win-b')
  const windowC = windowOf('sess-r8-win-c')

  // 窗口 A：模型显式给「系统」。
  const first = agent.record({ intent, action, outcome: 'success', typeName: '系统' }, windowA)
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '系统')
  assert.equal(first.hits, 1)
  assert.equal(rowOf(agent.dir, first.id).sessionId, 'sess-r8-win-a')

  // 窗口 B（另一会话）：同一 intent+action，**没给类型** → 合并、类型跟首记（inherited），不新增、不报未分类。
  const second = agent.record({ intent, action, outcome: 'success' }, windowB)
  assert.equal(second.action, 'updated', `跨会话同做法应合并，实际 action=${second.action}`)
  assert.equal(second.id, first.id, '两个窗口应落到同一条经验')
  assert.equal(second.hits, 2, `hits 应累加到 2：实际 ${second.hits}`)
  assert.equal(second.typeName, '系统', `没显式给类型时该跟首记的类型，实际 ${second.typeName}`)
  assert.equal(second.typeWarning, undefined, '继承到已归属类型时不该报未分类')
  assert.equal(rowOf(agent.dir, second.id).sessionId, 'sess-r8-win-a', '合并就地更新，归属仍属首记窗口')

  // 窗口 C（第三个会话）：显式给「办公」→ 后者显式给的类型覆盖前者。
  const third = agent.record({ intent, action, outcome: 'success', typeName: '办公' }, windowC)
  assert.equal(third.action, 'updated')
  assert.equal(third.id, first.id)
  assert.equal(third.hits, 3, `hits 应累加到 3：实际 ${third.hits}`)
  assert.equal(third.typeName, '办公', `类型应取最后一个显式给的值，实际 ${third.typeName}`)
  assert.equal(third.typeCreated, true, '「办公」在该库是首次出现，应在本轮按需建出来')
  assert.equal(third.typeWarning, undefined)

  // 查库：仍是一条；类型办公；hits=3；sessionId 仍是窗口 A。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `三个窗口记同一做法应只留一条，实际 ${rows.length}`)
  assert.equal(rows[0].hits, 3)
  assert.equal(rows[0].typeName, '办公')
  assert.equal(rows[0].typeId, typeByName(agent.dir, '办公').id)
  assert.equal(rows[0].sessionId, 'sess-r8-win-a', `落盘 sessionId 应是首记窗口：${rows[0].sessionId}`)

  // 类型页：系统 0 / 办公 1 / 未分类 0，合计 1；manifest/分片/索引同口径。
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '系统'), 0, `被覆盖的类型应归 0：${countOf(list, '系统')}`)
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '未分类'), 0)
  assert.equal(sumCounts(list), 1)
  const manifest = readManifest(agent.dir)
  assert.equal(globalVisible(manifest), 1)
  assert.equal(taskIndexOf(manifest)[taskKeyOf(intent, action)], typeByName(agent.dir, '办公').id)
  assert.equal(shardHas(agent.dir, manifest, typeByName(agent.dir, '办公').id, first.id), true)
  assert.equal(shardHas(agent.dir, manifest, typeByName(agent.dir, '系统').id, first.id), false)
  console.log(`   · A 显式「系统」（hits=${first.hits}）→ B 无类型（${second.action}、同 id、类型仍「${second.typeName}」、hits=${second.hits}）→ C 显式「办公」（${third.action}、hits=${third.hits}、类型「${third.typeName}」）；可见 ${rows.length} 条、sessionId=${rows[0].sessionId}；类型页 ${countTable(list)}`)
})

await check('④ 10 轮混合（自动 3 / 手动 4 / 纠正 1 / 改挂 1 / 回填 1）：逐轮 pending 序列自洽，条数 9、未分类 2/9、pending 与 skipped 双双为 0', () => {
  const agent = settingsAgent({ dataDir: newDir(), env: { DSH_HOME: newHome() } })
  seedFamily(agent, 3)
  const session = windowOf('sess-r8-case4')
  const createdSystem = agent.type({ action: 'create', name: '系统' })
  assert.equal(createdSystem.created, '系统')
  const receipts = []

  // 1 自动：与前置簇相近 → 应路由到「开发」，pending。
  const autoA = agent.record(autoTurn('校验 0.21.3 R8 模拟真实报告：逐条核对证据', 'docs/r8-c4-a.md', { sessionId: 'sess-r8-case4', turn: 41 }), session)
  receipts.push(autoA)
  // 2 自动：无同族 → 未分类 pending；回执应提醒第 1 轮那条（证明它真的在 pending）。
  const autoB = agent.record(autoTurn('整理桌面上的发票扫描件到归档目录', 'docs/r8-c4-b.png', { sessionId: 'sess-r8-case4', turn: 42 }), session)
  receipts.push(autoB)
  // 3 手动：给类型（项目）。
  receipts.push(agent.record({ intent: '给导出功能加一个日期筛选', action: '改表格列定义', outcome: 'success', typeName: '项目' }, session))
  // 4 手动：不给类型（落未分类），第 6 轮被纠正。
  receipts.push(agent.record({ intent: '把周会纪要整理成正式文档', action: '统一标题层级', outcome: 'success' }, session))
  // 5 回填：把第 1、2 轮的自动 pending 一次结掉。
  const backfillA = agent.recall({ intent: '顺手回填两条自动记录', verdicts: [{ id: autoA.id, outcome: 'success' }, { id: autoB.id, outcome: 'success' }] }, session)
  receipts.push(backfillA)
  // 6 纠正第 4 轮：未分类 → 办公。
  receipts.push(agent.record({ intent: '把周会纪要整理成正式文档', action: '统一标题层级', outcome: 'success', typeName: '办公', note: '用户纠正：应归办公' }, session))
  // 7 手动：又一条漏填类型（准备用类型页改挂）。
  receipts.push(agent.record({ intent: '把散落的截图按主题归档', action: '建 主题/日期 目录', outcome: 'success' }, session))
  // 8 改挂：第 7 轮那条 未分类 → 系统（类型页单条改挂）。
  const assigned = agent.type({ action: 'assign', id: receipts[6].id, name: '系统' })
  receipts.push(assigned)
  // 9 自动：无同族 → 未分类 pending。
  const autoC = agent.record(autoTurn('规划下周的排期表并通知相关同事', 'docs/r8-c4-c.md', { sessionId: 'sess-r8-case4', turn: 43 }), session)
  receipts.push(autoC)
  // 10 回填：把第 9 轮结掉；当轮回执不能既说 decided 又把它列进 pending。
  const backfillC = agent.recall({ intent: '回填最后一条自动记录', verdicts: [{ id: autoC.id, outcome: 'success' }] }, session)
  receipts.push(backfillC)
  assert.equal(receipts.length, 10, `应跑满 10 轮，实际 ${receipts.length}`)

  // 逐轮：第 1 轮自动归族、第 2 轮未分类且回执提醒第 1 轮、第 4 轮未分类带 D1 提示。
  assert.ok(autoA.routedCluster !== undefined, `第 1 轮自动记录应被真实簇路由：${JSON.stringify(autoA).slice(0, 240)}`)
  assert.equal(autoA.typeName, '开发', `第 1 轮应归「开发」，实际 ${autoA.typeName}`)
  assert.ok(Number(autoA.routedCluster.score) >= AUTO_ROUTE_MIN_SCORE, `路由分数应过默认门槛：${autoA.routedCluster.score}`)
  assert.equal(autoA.verdict, 'pending')
  assert.equal(autoB.typeName, '未分类')
  assert.equal(autoB.typeWarning, undefined, '自动记录未分类不冒充「补一次 typeName」')
  assert.ok(Array.isArray(autoB.pending) && autoB.pending.some((item) => item.id === autoA.id), `第 2 轮回执应提醒第 1 轮 pending：${JSON.stringify(autoB.pending)}`)
  assert.equal(receipts[3].typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')
  assert.equal(receipts[5].action, 'updated')
  assert.equal(receipts[5].id, receipts[3].id, '纠正应落在第 4 轮那条')
  assert.equal(receipts[5].typeName, '办公')
  assert.equal(receipts[5].hits, 2)
  assert.equal(receipts[6].typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')
  assert.equal(assigned.action, 'assign')
  assert.equal(assigned.from, '未分类')
  assert.equal(assigned.to, '系统')
  assert.equal(autoC.typeName, '未分类')
  assert.equal(autoC.verdict, 'pending')
  assert.deepEqual(backfillA.verdicts, { ok: 2 }, `第 5 轮应回填两笔：${JSON.stringify(backfillA.verdicts)}`)
  assert.equal(backfillA.pending, undefined, '第 5 轮回填后不该再有待判定')
  assert.deepEqual(backfillC.verdicts, { ok: 1 }, `第 10 轮应回填一笔：${JSON.stringify(backfillC.verdicts)}`)
  assert.equal(backfillC.pending, undefined, `回填当轮不该再把已判定条列进 pending：${JSON.stringify(backfillC.pending)}`)

  // 条数与未分类占比：前置 3 + 10 轮里新增 6（纠正与改挂不新增）= 9 条；未分类 = 第 2、9 轮两条。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 9, `可见条应为 9，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  const unclassified = rows.filter((row) => row.typeName === '未分类')
  assert.equal(unclassified.length, 2, `未分类应 2 条（两条自动无同族）：${unclassified.map((row) => row.intent).join('；')}`)
  assert.equal((unclassified.length / rows.length).toFixed(4), (2 / 9).toFixed(4), `未分类占比应为 ${(2 / 9 * 100).toFixed(2)}%`)
  assert.equal(rows.filter((row) => row.origin === 'auto').length, 3, '自动来源应 3 条')
  assert.equal(rows.filter((row) => row.origin === 'manual').length, 6, '手动来源应 6 条（含 2 次纠正与 1 条改挂）')

  // pending 是否清空：落库 pending=0、skipped=0（不是被 TTL 判掉而“被动清空”），三条自动条都已 decided。
  assert.equal(pendingRowsOf(agent.dir).length, 0, `10 轮后 pending 应清空：${pendingRowsOf(agent.dir).map((row) => row.id).join('、')}`)
  const skipped = readStore(agent.dir).experiences.filter((row) => row.verdict === 'skipped')
  assert.equal(skipped.length, 0, `不该有 TTL skipped 条：${skipped.map((row) => row.id).join('、')}`)
  for (const receipt of [autoA, autoB, autoC]) {
    assert.equal(rowOf(agent.dir, receipt.id).verdict, 'decided', `自动条 ${receipt.id} 应已 decided`)
    assert.equal(rowOf(agent.dir, receipt.id).outcome, 'success')
  }

  // 类型页与 manifest 自洽：合计 = 可见条数。
  const list = agent.type({ action: 'list' })
  assert.equal(sumCounts(list), rows.length, `类型页合计 ${sumCounts(list)} 应等于可见条 ${rows.length}`)
  assert.equal(countOf(list, '开发'), 4, `开发应 4 条（前置 3 + 自动 A 1）：${countOf(list, '开发')}`)
  assert.equal(countOf(list, '项目'), 1)
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '系统'), 1)
  assert.equal(countOf(list, '未分类'), 2)
  const manifest = readManifest(agent.dir)
  assert.equal(globalVisible(manifest), 9)
  assert.equal(Object.values((manifest.stats || {}).tasksByType || {}).reduce((sum, value) => sum + Number(value || 0), 0), 9, 'manifest 分类任务数合计应等于可见条')
  console.log(`   · 10 轮（自动 3 / 手动 4 / 纠正 1 / 改挂 1 / 回填 2 次）→ 可见 ${rows.length} 条；自动 A 路由「${autoA.typeName}」（score ${autoA.routedCluster.score}）；未分类 ${unclassified.length}/${rows.length}（${(unclassified.length / rows.length * 100).toFixed(2)}%）；落库 pending ${pendingRowsOf(agent.dir).length} / skipped ${skipped.length}；类型页 ${countTable(list)}；第 2/6 轮 D1 提示、第 5 轮回填 ${JSON.stringify(backfillA.verdicts)}、第 10 轮回填 ${JSON.stringify(backfillC.verdicts)}`)
})

await check('⑤ 关 autoAssign（同一实例）→ 自动全落未分类、手动不受影响；关停期间纠正一条；开回来：已纠正条合并、仍未分类那条不被跨类型改写', () => {
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoAssign, true)
  const home = newHome()
  const env = { DSH_HOME: home }
  const dir = newDir()
  const agent = settingsAgent({ dataDir: dir, env })
  seedFamily(agent)
  const session = windowOf('sess-r8-case5')

  // 用户在设置页关掉「自动记录归族」，写 settings.json（下一次读键即生效，不重建工具实例）。
  writeEngineConfig({ autoAssign: false }, env)
  assert.equal(readSavedEngineConfig(env).autoAssign, false)
  assert.ok(fs.existsSync(settingsFile(env)), `设置文件应在：${settingsFile(env)}`)
  assert.ok(settingsFile(env).startsWith(home), `设置必须落在临时 DSH_HOME 内：${settingsFile(env)}`)

  // 关掉归族期间照旧有自动记录（两条 intent 的簇分数够，下面探针证明），但必须落未分类。
  const offIntentA = '校验 0.21.3 R8 模拟真实报告：逐条核对证据'
  const offIntentB = '校验 0.21.3 R8 回归报告：逐条核对证据'
  for (const intent of [offIntentA, offIntentB]) {
    const probe = routeCluster(readStore(dir), intent, { minScore: 0.01 })
    assert.ok(Number(probe.score) >= AUTO_ROUTE_MIN_SCORE, `探针：关掉前的簇分数应够（${intent}）：${probe.score}`)
  }
  const argsA = autoTurn(offIntentA, 'docs/r8-off-a.md', { sessionId: 'sess-r8-case5', turn: 31 })
  const argsB = autoTurn(offIntentB, 'docs/r8-off-b.md', { sessionId: 'sess-r8-case5', turn: 32 })
  const offA = agent.record(argsA, session)
  const offB = agent.record(argsB, session)
  for (const receipt of [offA, offB]) {
    assert.equal(receipt.action, 'added')
    assert.equal(receipt.typeName, '未分类', `autoAssign=false 时自动记录不该归族：${JSON.stringify(receipt).slice(0, 200)}`)
    assert.equal(receipt.routedCluster, undefined, '关掉自动归族时不该有 routedCluster')
    assert.equal(receipt.typeWarning, undefined, '自动记录未分类不冒充「补一次 typeName」')
    assert.equal(receipt.verdict, 'pending')
  }
  assert.equal(rowOf(dir, offA.id).origin, 'auto', '来源仍是 auto')
  assert.equal(rowOf(dir, offA.id).typeId, 'ty_other')

  // 关停期间用户纠正其中一条（办公→不，是开发）：分类是模型的活，跟 autoAssign 无关。
  const corrected = agent.record({ intent: offIntentA, action: argsA.action, outcome: 'success', typeName: '开发', note: '用户纠正：这条该归开发' }, session)
  assert.equal(corrected.action, 'updated', `关停期间纠正也应就地更新，实际 ${corrected.action}`)
  assert.equal(corrected.id, offA.id, '纠正应落在原自动条上')
  assert.equal(corrected.typeName, '开发')
  assert.equal(corrected.hits, 2)
  assert.equal(corrected.typeWarning, undefined)

  // 手动不受影响：给了类型就落类型；没给就未分类 + D1 定稿提示（手动本来也不归族）。
  const manualTyped = agent.record({ intent: '把评审意见整理成一份表格', action: '按模块分栏汇总', outcome: 'success', typeName: '办公' }, session)
  assert.equal(manualTyped.typeName, '办公')
  assert.equal(manualTyped.typeWarning, undefined)
  const manualBare = agent.record({ intent: '快速整理下载目录', action: '按扩展名分组', outcome: 'success' }, session)
  assert.equal(manualBare.typeName, '未分类')
  assert.equal(manualBare.routedCluster, undefined, '手动记录不做引擎路由（D1/D3）')
  assert.equal(manualBare.typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')

  // 把仍 pending 的那条自动条判定掉（真实使用里下一轮顺手回填），免得它被 TTL 判成 skipped 干扰后面的统计。
  const settled = agent.recall({ intent: '顺手回填这条自动记录', verdicts: [{ id: offB.id, outcome: 'success' }] }, session)
  assert.deepEqual(settled.verdicts, { ok: 1 })

  let rows = visibleRows(dir)
  assert.equal(rows.length, 7, `关停期间应 7 条可见（前置 3 + 自动 2 + 手动 2），实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  let list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '开发'), 4, `关停期间自动记录不该再进「开发」（只有被纠正那条）：${countOf(list, '开发')}`)
  assert.equal(countOf(list, '未分类'), 2, `关停期间未分类应 2 条：${countOf(list, '未分类')}`)
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(sumCounts(list), 7)

  // 改回 true：同一个工具实例，下一次读键就恢复归族。
  writeEngineConfig({ autoAssign: true }, env)
  assert.equal(readSavedEngineConfig(env).autoAssign, true)

  // 开回来第一次：同一 intent + 同一份产物（已被用户纠正为开发）→ 路由到开发、同类型 → 合并进那条。
  // （做法动作由 auto-record 从交付动作生成，含文件名；同一份文件再被处理一次才是同一个做法。）
  const backSame = agent.record(autoTurn(offIntentA, 'docs/r8-off-a.md', { sessionId: 'sess-r8-case5', turn: 33 }), session)
  assert.equal(backSame.typeName, '开发', `改回 true 后自动记录应归族，实际 ${backSame.typeName}`)
  assert.ok(backSame.routedCluster !== undefined, '恢复后要带 routedCluster')
  assert.ok(Number(backSame.routedCluster.score) >= AUTO_ROUTE_MIN_SCORE, `路由分数应过默认门槛：${backSame.routedCluster.score}`)
  assert.equal(backSame.action, 'updated', `同一做法（同类型）应合并，实际 ${backSame.action}`)
  assert.equal(backSame.id, offA.id, '应合并进被纠正的那条')
  assert.equal(backSame.hits, 3, `hits 应累加到 3：实际 ${backSame.hits}`)

  // 开回来第二次：另一条仍是未分类（判定已结但分类没补）→ 自动路由不能跨类型改写它，只能新开一条。
  const backOther = agent.record(autoTurn(offIntentB, 'docs/r8-off-b.md', { sessionId: 'sess-r8-case5', turn: 34 }), session)
  assert.equal(backOther.typeName, '开发')
  assert.ok(backOther.routedCluster !== undefined, '这一条也该真的被路由到簇')
  assert.equal(backOther.action, 'added', `跨类型不该改写关停期间的未分类条，实际 ${backOther.action}`)
  assert.notEqual(backOther.id, offB.id, '自动条不该落到那条未分类条的 id 上')
  assert.equal(backOther.verdict, 'pending')
  const offBRow = rowOf(dir, offB.id)
  assert.equal(offBRow.typeName, '未分类', `关停期间的未分类条被改写了：${offBRow.typeName}`)
  assert.equal(offBRow.typeId, 'ty_other')
  assert.equal(offBRow.hits, 1, `未分类条 hits 不该被自动记录累加：${offBRow.hits}`)
  assert.equal(offBRow.verdict, 'decided', '它已回填，判定不该被带跑')

  rows = visibleRows(dir)
  list = agent.type({ action: 'list' })
  assert.equal(rows.length, 8, `恢复后应 8 条可见，实际 ${rows.length}`)
  assert.equal(countOf(list, '开发'), 5, `恢复后开发应 5 条（前置 3 + 纠正 1 + 新自动 1）：${countOf(list, '开发')}`)
  assert.equal(countOf(list, '未分类'), 2, '恢复只影响新记录，老未分类条不该被回头改写')
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(sumCounts(list), 8)
  console.log(`   · 同一实例：settings.autoAssign=false → 自动 2 条落「未分类」（无 routedCluster，探针分数本已过门槛）；关停期间纠正一条 → 开发（hits=${corrected.hits}）、手动「办公」/「未分类」照旧；关停期间可见 ${rows.length - 1} 条、开发 4 / 未分类 2；改回 true → 同 intent 合并进纠正条 hits=${backSame.hits}（score ${backSame.routedCluster.score}）、另一条未分类只新开一条（score ${backOther.routedCluster.score}，${backOther.action}）；恢复后可见 ${rows.length} 条、开发=${countOf(list, '开发')} / 未分类=${countOf(list, '未分类')}`)
})

await check('⑥ 同库同实例门槛 0.99→0.01：同一批 3 条自动记录 0/3 → 3/3；再钉精确边界（=分数命中、+0.0001 不命中）', () => {
  const home = newHome()
  const env = { DSH_HOME: home }
  const agent = settingsAgent({ dataDir: newDir(), env })
  seedFamily(agent)
  const session = windowOf('sess-r8-case6')
  const highIntents = ['模拟真实', '验收', '结项'].map((label) => `校验 0.21.3 R8 ${label}报告：逐条核对证据`)

  // 先实测三条意图的簇分数（不写魔法数）：应落在 (0.01, 0.99)。
  const highScores = highIntents.map((intent) => routeCluster(readStore(agent.dir), intent, { minScore: 0.01 }).score)
  for (const score of highScores) {
    assert.ok(score > 0.01 && score < 0.99, `探针分数应落在 (0.01, 0.99)，实际 ${score}`)
  }

  // 门槛 0.99：三条都落未分类（全部 pending、无 routedCluster），三条是三个独立 id。
  writeEngineConfig({ autoRouteMinScore: 0.99 }, env)
  assert.equal(readSavedEngineConfig(env).autoRouteMinScore, 0.99)
  const high = highIntents.map((intent, index) => agent.record(
    autoTurn(intent, `docs/r8-thr-hi-${index + 1}.md`, { sessionId: 'sess-r8-case6', turn: 60 + index }),
    session,
  ))
  assert.equal(new Set(high.map((receipt) => receipt.id)).size, 3, '高门槛：3 条自动记录应是 3 个独立 id')
  for (const receipt of high) {
    assert.equal(receipt.typeName, '未分类', `0.99 门槛下应落未分类：${JSON.stringify(receipt).slice(0, 200)}`)
    assert.equal(receipt.routedCluster, undefined)
    assert.equal(receipt.typeWarning, undefined, '自动记录未分类不冒充「补一次 typeName」')
    assert.equal(receipt.verdict, 'pending')
  }

  // 同一个库、同一个工具实例，门槛翻到 0.01：另一批 3 条同族意图 3/3 归族（分数先实测）。
  const lowIntents = ['发布', '归档', '盘点'].map((label) => `校验 0.21.3 R8 ${label}报告：逐条核对证据`)
  const lowScores = lowIntents.map((intent) => routeCluster(readStore(agent.dir), intent, { minScore: 0.01 }).score)
  for (const score of lowScores) {
    assert.ok(score > 0.01 && score < 0.99, `探针分数应落在 (0.01, 0.99)，实际 ${score}`)
  }
  writeEngineConfig({ autoRouteMinScore: 0.01 }, env)
  assert.equal(readSavedEngineConfig(env).autoRouteMinScore, 0.01)
  const low = lowIntents.map((intent, index) => agent.record(
    autoTurn(intent, `docs/r8-thr-lo-${index + 1}.md`, { sessionId: 'sess-r8-case6', turn: 70 + index }),
    session,
  ))
  for (const receipt of low) {
    assert.equal(receipt.typeName, '开发', `0.01 门槛下应归「开发」，实际 ${receipt.typeName}`)
    assert.ok(Number(receipt.routedCluster.score) > 0.01, `路由分数应真的过 0.01：${receipt.routedCluster.score}`)
    assert.equal(receipt.typeCreated, undefined, '路由到的类型已存在，不该报新建')
  }

  // 精确边界：门槛 = 实测分数时仍然命中（routeCluster 只在 score < minScore 时回落）。
  const exactIntent = '校验 0.21.3 R8 抽样报告：逐条核对证据'
  const exactScore = routeCluster(readStore(agent.dir), exactIntent, { minScore: 0.01 }).score
  assert.ok(exactScore > 0 && exactScore < 1, `边界探针分数应在 (0,1)：${exactScore}`)
  writeEngineConfig({ autoRouteMinScore: exactScore }, env)
  const exact = agent.record(autoTurn(exactIntent, 'docs/r8-thr-exact.md', { sessionId: 'sess-r8-case6', turn: 80 }), session)
  assert.equal(exact.typeName, '开发', `门槛恰等于分数时仍应命中，实际 ${exact.typeName}`)
  assert.equal(Number(exact.routedCluster.score), exactScore, `命中分数应等于实测值：${exact.routedCluster.score} vs ${exactScore}`)

  // 门槛 = 实测分数 + 0.0001 → 不命中。
  const overIntent = '校验 0.21.3 R8 复核报告：逐条核对证据'
  const overScore = routeCluster(readStore(agent.dir), overIntent, { minScore: 0.01 }).score
  const overThreshold = Number((overScore + 0.0001).toFixed(6))
  assert.ok(overThreshold > 0 && overThreshold <= 1, `构造的门槛应在 (0,1]：${overThreshold}`)
  writeEngineConfig({ autoRouteMinScore: overThreshold }, env)
  const over = agent.record(autoTurn(overIntent, 'docs/r8-thr-over.md', { sessionId: 'sess-r8-case6', turn: 81 }), session)
  assert.equal(over.typeName, '未分类', `门槛高于分数 0.0001 时不该命中，实际 ${over.typeName}（score ${overScore}，门槛 ${overThreshold}）`)
  assert.equal(over.routedCluster, undefined)

  // 库内自洽：归族率 0/3 vs 3/3，类型页合计 = 可见条数。
  const rows = visibleRows(agent.dir)
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '开发'), 3 + 3 + 1, `开发 = 前置 3 + 低门槛 3 + 边界命中 1：${countOf(list, '开发')}`)
  assert.equal(countOf(list, '未分类'), 3 + 1, `未分类 = 高门槛 3 + 门槛过高 1：${countOf(list, '未分类')}`)
  assert.equal(sumCounts(list), rows.length, `类型页合计 ${sumCounts(list)} 应等于可见条 ${rows.length}`)
  console.log(`   · 探针分数 high=[${highScores.join(' / ')}] low=[${lowScores.join(' / ')}]；门槛 0.99 → 归族 0/3（全未分类、全 pending）；同一库翻到 0.01 → 归族 3/3（${low.map((receipt) => receipt.routedCluster.score).join(' / ')}）；边界 =${exactScore} 命中、${overThreshold}（+0.0001）不命中；可见 ${rows.length} 条、${countTable(list)}`)
})

await check('⑦ 跨窗口回填：B 窗口回填 A 窗口的 pending 被明确拒绝；回 A 窗口成功；跨窗口改分类仍可合并（会话隔离只针对判定回填）', () => {
  const agent = settingsAgent({ dataDir: newDir(), env: { DSH_HOME: newHome() } })
  const windowA = windowOf('sess-r8-iso-a')
  const windowB = windowOf('sess-r8-iso-b')
  const args = autoTurn('整理桌面上的发票扫描件到归档目录', 'docs/r8-iso.png', { sessionId: 'sess-r8-iso-a', turn: 21 })

  // 窗口 A：自动记录落未分类 pending。
  const auto = agent.record(args, windowA)
  assert.equal(auto.typeName, '未分类')
  assert.equal(auto.verdict, 'pending')
  assert.equal(rowOf(agent.dir, auto.id).sessionId, 'sess-r8-iso-a')

  // 窗口 B：模型看到刚才的回执，想顺手回填 → 不是本会话的行，必须明确拒绝（不能静默改掉别人的待判定）。
  const cross = agent.recall({ intent: '在另一个窗口顺手回填', verdicts: [{ id: auto.id, outcome: 'success' }] }, windowB)
  assert.equal(cross.verdicts.ok, 0, `跨会话回填应 0 成功：${JSON.stringify(cross.verdicts)}`)
  assert.equal(cross.verdicts.failed.length, 1)
  assert.equal(cross.verdicts.failed[0].id, auto.id)
  assert.ok(String(cross.verdicts.failed[0].error).includes('不属于当前会话'), `拒绝原因应说清会话归属：${cross.verdicts.failed[0].error}`)
  assert.equal(rowOf(agent.dir, auto.id).verdict, 'pending', '被拒绝后该条仍应是 pending')
  assert.equal(pendingRowsOf(agent.dir).length, 1)

  // 但同一做法在窗口 B 改分类是合法的（分类不是会话私有）：合并、类型改对、hits 累加、sessionId 仍属 A。
  const corrected = agent.record({ intent: args.intent, action: args.action, outcome: 'success', typeName: '办公', note: 'B 窗口用户纠正：该归办公' }, windowB)
  assert.equal(corrected.action, 'updated', `跨会话纠正分类应合并，实际 ${corrected.action}`)
  assert.equal(corrected.id, auto.id)
  assert.equal(corrected.typeName, '办公')
  assert.equal(corrected.hits, 2)
  assert.equal(corrected.verdict, 'decided', '带 outcome 的纠正会顺带结掉判定')
  assert.equal(rowOf(agent.dir, auto.id).sessionId, 'sess-r8-iso-a', '合并就地更新，归属仍属首记窗口')

  // 回到窗口 A：自己那条（已 decided）再回填一次不做坏事也不需要；换个真实场景——A 记一条新的自动记录再自己回填。
  const autoA2 = agent.record(autoTurn('把本周的项目周报汇总成一封邮件', 'docs/r8-iso-a2.md', { sessionId: 'sess-r8-iso-a', turn: 22 }), windowA)
  assert.equal(autoA2.verdict, 'pending')
  const same = agent.recall({ intent: '回到原窗口回填', verdicts: [{ id: autoA2.id, outcome: 'success' }] }, windowA)
  assert.deepEqual(same.verdicts, { ok: 1 }, `本会话回填应成功：${JSON.stringify(same.verdicts)}`)
  assert.equal(rowOf(agent.dir, autoA2.id).verdict, 'decided')
  assert.equal(pendingRowsOf(agent.dir).length, 0)

  // 查库：两条，未分类=0（两条都被补了类型/判定）；类型页合计=2。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 2)
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '未分类'), 1, '第二条自动记录仍无归属（只回了判定，没改分类）')
  assert.equal(sumCounts(list), 2)
  console.log(`   · A 自动 ${auto.id}（未分类 pending）→ B 回填被拒 ${JSON.stringify(cross.verdicts.failed)}；B 改分类成功（${corrected.action}、hits=${corrected.hits}、仍属 sess-r8-iso-a）→ A 自己的新条回填 ${JSON.stringify(same.verdicts)}；可见 ${rows.length} 条、${countTable(list)}、落库 pending=${pendingRowsOf(agent.dir).length}`)
})

await check('⑧ 带 verdicts 的纠正回合（慢路径）与不带（快路径）：共用回执字段/类型页/分片统计一致；慢路径同轮结掉 pending 且不再列它', () => {
  const run = (withVerdicts) => {
    const agent = settingsAgent({ dataDir: newDir(), env: { DSH_HOME: newHome() } })
    const session = windowOf('sess-r8-case8')
    const project = agent.record({ intent: '合并三个分支上重复的改动', action: '逐条比对两边的差异记录', outcome: 'success', typeName: '项目' }, session)
    const pending = agent.record(autoTurn('整理桌面上的发票扫描件到归档目录', 'docs/r8-c8-q.png', { sessionId: 'sess-r8-case8', turn: 61 }), session)
    assert.equal(pending.verdict, 'pending')
    // 用户在纠正分类的同一轮，把上一条自动记录的判定顺手回填（真实会话里经常这么合）。
    const fix = agent.record({
      intent: '合并三个分支上重复的改动',
      action: '逐条比对两边的差异记录',
      outcome: 'success',
      typeName: '办公',
      ...(withVerdicts ? { verdicts: [{ id: pending.id, outcome: 'success' }] } : {}),
    }, session)
    const manifest = readManifest(agent.dir)
    return { agent, session, project, pending, fix, list: agent.type({ action: 'list' }), rows: visibleRows(agent.dir), manifest }
  }
  const fast = run(false)
  const slow = run(true)

  // 共用字段一致：动作、同一条、类型、hits、类型新建、判定、未分类提示、活跃条数。
  for (const [label, run1] of [['快路径', fast], ['慢路径', slow]]) {
    assert.equal(run1.fix.action, 'updated', `${label}：纠正应就地更新，实际 ${run1.fix.action}`)
    assert.equal(run1.fix.id, run1.project.id, `${label}：纠正应落在原条上`)
    assert.equal(run1.fix.typeName, '办公')
    assert.equal(run1.fix.hits, 2, `${label}：hits 应累加到 2`)
    assert.equal(run1.fix.typeCreated, true, `${label}：首次用「办公」应报 typeCreated`)
    assert.equal(run1.fix.verdict, 'decided')
    assert.equal(run1.fix.typeWarning, undefined)
    assert.equal(run1.fix.count, 2, `${label}：活跃条数应是 2`)
  }
  assert.deepEqual(
    { action: fast.fix.action, sameId: fast.fix.id === fast.project.id, typeName: fast.fix.typeName, hits: fast.fix.hits, typeCreated: fast.fix.typeCreated, verdict: fast.fix.verdict, count: fast.fix.count },
    { action: slow.fix.action, sameId: slow.fix.id === slow.project.id, typeName: slow.fix.typeName, hits: slow.fix.hits, typeCreated: slow.fix.typeCreated, verdict: slow.fix.verdict, count: slow.fix.count },
    '快/慢两条入口的共用回执字段应一致',
  )

  // 差异只在回填：快路径没回填 → 当轮回执把那条 pending 列出来；慢路径同轮结掉 → verdicts 报 1 笔且不再列它。
  assert.equal(fast.fix.verdicts, undefined)
  assert.ok(Array.isArray(fast.fix.pending) && fast.fix.pending.some((item) => item.id === fast.pending.id), `快路径当轮应提醒那条 pending：${JSON.stringify(fast.fix.pending)}`)
  assert.equal(rowOf(fast.agent.dir, fast.pending.id).verdict, 'pending')
  assert.deepEqual(slow.fix.verdicts, { ok: 1 }, `慢路径应报回填 1 笔：${JSON.stringify(slow.fix.verdicts)}`)
  assert.equal(slow.fix.pending, undefined, `回填当轮不该再把已判定条列进 pending：${JSON.stringify(slow.fix.pending)}`)
  assert.equal(rowOf(slow.agent.dir, slow.pending.id).verdict, 'decided', '慢路径同轮应把那条判定结掉')

  // 类型页与分片统计一致：办公 1 / 项目 0 / 未分类 1，合计 2 = 可见条；分片物理位置与 manifest 同口径。
  assert.deepEqual(countTable(fast.list), countTable(slow.list), `两条路径的类型页应一致：${countTable(fast.list)} vs ${countTable(slow.list)}`)
  assert.equal(countOf(slow.list, '办公'), 1)
  assert.equal(countOf(slow.list, '项目'), 0, `改类型后旧类型应归 0：${countOf(slow.list, '项目')}`)
  assert.equal(countOf(slow.list, '未分类'), 1)
  assert.equal(sumCounts(slow.list), 2)
  assert.equal(globalVisible(fast.manifest), globalVisible(slow.manifest), '全局可见条数应一致')
  assert.equal(globalVisible(slow.manifest), 2)
  assert.equal(slow.rows.length, 2)
  const officeId = typeByName(slow.agent.dir, '办公').id
  const projectId = typeByName(slow.agent.dir, '项目').id
  assert.equal(shardHas(slow.agent.dir, slow.manifest, officeId, slow.project.id), true, '「办公」分片应能读到被纠正的条')
  assert.equal(shardHas(slow.agent.dir, slow.manifest, projectId, slow.project.id), false, '「项目」分片不该还留着这条')
  assert.equal(statsTaskCount(slow.manifest, officeId), 1)
  assert.equal(statsTaskCount(slow.manifest, projectId), 0)
  assert.equal(statsTaskCount(fast.manifest, typeByName(fast.agent.dir, '办公').id), 1, '快路径的 manifest 统计也应迁移到办公')
  console.log(`   · 快路径（无 verdicts）：fix=${fast.fix.action} 同 id、类型 «${fast.fix.typeName}» hits=${fast.fix.hits}、typeCreated=${String(fast.fix.typeCreated)}、pending 提醒 ${fast.fix.pending.length} 条；慢路径（带 verdicts）：同一批共用字段一致 + verdicts=${JSON.stringify(slow.fix.verdicts)}、pending=${String(slow.fix.pending)}、被回填条=${rowOf(slow.agent.dir, slow.pending.id).verdict}；两边类型页 ${countTable(slow.list)}、全局 visible ${globalVisible(fast.manifest)}/${globalVisible(slow.manifest)}、分片已迁移`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
