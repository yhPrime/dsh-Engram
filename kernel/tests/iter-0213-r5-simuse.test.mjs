/**
 * 迭代 0.21.3 · 第 5 轮 · 模拟真实使用（多轮真实剧本，每步查库）
 *
 * 复验 0.21.3「主分类口径 + R1/R2 修复」在连续真实回合里的表现
 * （计划书-标签分类与召回治理 v1.2 §0.1 D1~D4 / §14 九项 / §21.1 / §22 / §23）：
 *   ① 剧本「用户说分类错了」：两个类型都是本轮新建的自定义类型，纠正后单条、类型正确、分片与同做法键跟着迁移，
 *      同 action 的邻条留在旧类型不被牵连，再 engram_recall 能命中且回执类型/正文（note）都对；
 *   ② 剧本「先记后补」：自动记录落未分类（pending）→ 下一轮带 typeName 重记 → updated、pending 结掉；
 *      本轮再加一步真实回合——**再下一轮自动记录又来了**：类型保持补好的那个、hits 累加、verdict 不被拉回 pending；
 *   ③ 10 轮手动/自动交错（前置造一个真实簇；4 自动 = 2 条被簇路由 + 2 条落未分类；6 手动 = 含 2 次就地纠正）
 *      → 总条数 / 未分类占比 / 两次纠正是否都就地生效（给数字）；
 *   ④ 同一工作区两个「窗口」（不同 sessionId）先后记同一 intent+action：
 *      A 带自定义类型 → B 显式换类型（就地改、hits 累加）→ C 不给类型（继承 B 的类型、不报未分类）→
 *      D 显式写「未分类」（记录实际行为：回执与落盘都变未分类——与「留空」语义不一致，见报告 §4 观察）；
 *   ⑤ 删掉某个类型（engram_type delete）后：先**召回**旧条（回执类型应为「未分类」、无悬挂 typeId），
 *      再带同名 typeName 重记 → 重建同名类型、旧条就地 updated、计数与分片自洽；
 *   ⑥ engram_recall 命中被纠正过的条（**不 mark**）：回执类型/正文都对，usage 行无异常（hit/marked/markedCount/
 *      route/chars/ids、无 error、无 shadow），retrievals 不涨、hits 不变；
 *   ⑦ （新增角度）自动记录的簇路由不得把手动未分类条改写走（R1 修复的 typeFromRoute 门）：
 *      手动落未分类 → 同做法的自动记录路由到「测试迭代」→ 手动条类型不变，两条并存，同做法键指向路由条；
 *   ⑧ （新增角度）纠正时 outcome 与首记反号（success → corrected）：钉住现状（既有负样本保护 → 新开一条、
 *      旧错分类条留着），供后续轮次复核；是否该对「只改分类」特判待拍板，见报告 §4。
 *
 * 纪律：行为只经 engram_record / engram_recall / engram_type 的 execute() 观察；除核对落盘 store（经验行 / 类型表）、
 * manifest 的同做法键索引、分片记录与 usage.jsonl 外，不 import 内核业务函数。
 * 每个用例独立临时库，互不污染；不 commit/push/install/重启，不改已有测试断言、不删用例。
 *
 * Run: node kernel/tests/iter-0213-r5-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readManifest, readStore, readUsage, taskKeyOf, visibleExperiences } from '../store.js'
import { readShardRecordsOfTypes, taskIndexOf } from '../shard-store.js'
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r5-simuse-'))
const visibleRows = (dir) => visibleExperiences(readStore(dir))
const typeByName = (dir, name) => readStore(dir).types.find((type) => type.name === name)
const rowOf = (dir, id) => visibleRows(dir).find((row) => row.id === id)
const countOf = (list, name) => Number((list.types.find((type) => type.name === name) || {}).count || 0)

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

/** 真实宿主执行上下文：agent.id 即会话 id（tools.js 的 hostSessionOf 同口径）。 */
const windowOf = (sessionId, cwd = 'C:/work/demo') => ({ agent: { id: sessionId, session: { header: { cwd } } } })

/** 与 auto-record.js 的 turn-stopping 同路径：buildAutoRecord 造 origin='auto' 入参。 */
function autoTurn(intent, file, options = {}) {
  const args = buildAutoRecord({
    sessionId: options.sessionId === undefined ? 'sess-r5-simuse' : options.sessionId,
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

/** 某类型分片里是否收着某个 id（分片物理位置，而不是只查 manifest 索引）。 */
function shardHas(dir, manifest, typeId, id) {
  return readShardRecordsOfTypes(dir, manifest, [typeId]).records.some((row) => String(row.id) === String(id))
}

await check('① 无分类错了（自定义类型纠正）：管线→校验 单条 hits=2，邻条留旧类型，同做法键/分片迁移，再召回命中新类型', () => {
  const agent = agentOf()
  const intent = '核对两张表的行数'
  const action = '跑对比脚本'

  // 邻条：同 action、同「数据管线」、不同意图——纠正本任务时绝不能被它吸走。
  const neighbor = agent.record({ intent: '把管道配置写成文档', action, outcome: 'success', typeName: '数据管线' })
  assert.equal(neighbor.action, 'added')
  assert.equal(neighbor.typeName, '数据管线')
  assert.equal(neighbor.typeCreated, true, '「数据管线」应在本轮新建')

  // 回合 N：模型先归「数据管线」（自定义类型，快路径会同轮建出来）。
  const first = agent.record({ intent, action, outcome: 'success', typeName: '数据管线' })
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '数据管线')
  assert.equal(visibleRows(agent.dir).length, 2, '回合 N 应落 2 条（邻条 + 本任务）')

  // 回合 N+1：用户说「分类错了，是数据校验」→ 模型补 typeName（另一个本轮新类型）。
  const fixed = agent.record({ intent, action, outcome: 'success', typeName: '数据校验', note: '用户纠正：不是管线，是校验' })
  assert.equal(fixed.action, 'updated', `纠正应就地更新，实际 action=${fixed.action}`)
  assert.equal(fixed.id, first.id, '纠正应落在同一条')
  assert.equal(fixed.typeName, '数据校验')
  assert.equal(fixed.hits, 2)
  assert.equal(fixed.typeCreated, true, '「数据校验」应在纠正这一轮新建（快路径也要报 typeCreated）')
  assert.equal(fixed.typeWarning, undefined, '纠正成功不该再报未分类')

  // 查库：仍两条；本任务只有一条、类型「数据校验」；邻条留在「数据管线」不被牵连。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 2, `纠正后应仍为 2 条，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  const main = rows.find((row) => row.id === first.id)
  const pipeType = typeByName(agent.dir, '数据管线')
  const checkType = typeByName(agent.dir, '数据校验')
  assert.equal(main.typeName, '数据校验')
  assert.equal(main.typeId, checkType.id, '落盘 typeId 应指回「数据校验」')
  assert.equal(main.hits, 2)
  const neighborRow = rows.find((row) => row.id === neighbor.id)
  assert.equal(neighborRow.typeName, '数据管线')
  assert.equal(neighborRow.hits, 1, `邻条 hits 不该被累加：${neighborRow.hits}`)
  assert.ok(!rows.some((row) => row.intent === intent && row.typeName === '数据管线'), '旧类型下不该还留本任务残条')

  // 同做法键索引与分片物理迁移：旧分片不再收这条，新分片收下；邻条仍留在旧分片。
  const manifest = readManifest(agent.dir)
  const key = taskKeyOf(intent, action)
  assert.equal(taskIndexOf(manifest)[key], checkType.id, `同做法键应改指「数据校验」${checkType.id}：${taskIndexOf(manifest)[key]}`)
  assert.equal(shardHas(agent.dir, manifest, checkType.id, first.id), true, '「数据校验」分片应能读到被纠正的条')
  assert.equal(shardHas(agent.dir, manifest, pipeType.id, first.id), false, '「数据管线」分片不该还留着本任务（会读出旧类型条）')
  assert.equal(shardHas(agent.dir, manifest, pipeType.id, neighbor.id), true, '邻条仍应留在「数据管线」分片里')

  // 类型页：两个自定义类型各 1 条，合计 = 可见条数。
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '数据管线'), 1, `类型页「数据管线」应为 1：${JSON.stringify(list.types.filter((type) => type.count > 0))}`)
  assert.equal(countOf(list, '数据校验'), 1)
  assert.equal(list.types.reduce((sum, type) => sum + Number(type.count || 0), 0), 2)

  // 回合 N+2：再召回同一件事，命中的是纠正后的类型与正文。
  const recalled = agent.recall({ intent, detail: true, limit: 8 })
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === first.id))
  assert.ok(hit !== undefined, `纠正后的条应能被召回（${first.id}）`)
  assert.equal(hit.typeName, '数据校验', `召回候选类型不对：${hit.typeName}`)
  const evidence = hit.evidence.find((item) => item.id === first.id)
  assert.equal(evidence.typeName, '数据校验')
  assert.equal(evidence.intent, intent)
  assert.equal(evidence.action, action)
  assert.ok(String(evidence.note || '').includes('用户纠正'), `召回回执 note 应是最新一条：${evidence.note}`)
  assert.equal(rowOf(agent.dir, first.id).hits, 2, '召回不该改 hits')
  console.log(`   · ${first.id}：数据管线 → 数据校验（${fixed.action}、同 id、hits=${fixed.hits}、typeCreated=${String(fixed.typeCreated)}）；可见 2 条（邻条 ${neighbor.id} 仍「数据管线」hits=1）；同做法键→数据校验、分片已迁移；类型页 数据管线=1 / 数据校验=1；召回候选类型「${hit.typeName}」`)
})

await check('② 先记后补后再来一轮自动记录：自动落未分类 → 补 typeName 就地 updated（pending 结掉）→ 下一轮自动条类型/hits 稳定', () => {
  const agent = agentOf()
  const args = autoTurn('整理桌面的截图文件到归档目录', 'docs/r5-shots.png', { turn: 11 })

  // 回合 N：自动记录（模型没参与）——没有同族可路由，落未分类 + pending。
  const auto = agent.record(args)
  assert.equal(auto.action, 'added')
  assert.equal(auto.typeName, '未分类', `自动记录应落未分类：${JSON.stringify(auto).slice(0, 200)}`)
  assert.equal(auto.routedCluster, undefined, '无同族时不该有路由结果')
  assert.equal(auto.typeWarning, undefined, '自动未分类回执不该冒充「补一次 typeName」')
  assert.equal(auto.verdict, 'pending')
  assert.equal(auto.pending, undefined, '本条自己是 pending，但回执的待判定队列不该含它（下一轮才提醒）')
  assert.equal(visibleRows(agent.dir).length, 1)

  // 回合 N+1：下一轮模型带 typeName 重记同一 intent+action → 就地补上，pending 结掉。
  const fixed = agent.record({ intent: args.intent, action: args.action, outcome: 'success', typeName: '办公' })
  assert.equal(fixed.action, 'updated', `补 typeName 应就地更新，实际 action=${fixed.action}`)
  assert.equal(fixed.id, auto.id, '应更新自动记录那一条')
  assert.equal(fixed.typeName, '办公')
  assert.equal(fixed.hits, 2)
  assert.equal(fixed.typeCreated, true, '「办公」应在本轮建出来')
  assert.equal(fixed.verdict, 'decided', '手工补的类型应把 pending 结掉')
  assert.equal(fixed.pending, undefined, '同一份回执里已 decided 的条不该再列进 pending（R4 缺陷 1 的约束）')
  const officeType = typeByName(agent.dir, '办公')
  const key = taskKeyOf(args.intent, args.action)
  assert.equal(taskIndexOf(readManifest(agent.dir))[key], officeType.id, '同做法键索引应换成「办公」')
  assert.equal(visibleRows(agent.dir).length, 1, `补类型后应仍是一条，实际 ${visibleRows(agent.dir).length}`)

  // 回合 N+2：真实使用里自动记录还会再来一次——类型不能被拉回未分类，hits 要累加、判定不回退。
  const again = agent.record(autoTurn(args.intent, 'docs/r5-shots.png', { turn: 12 }))
  assert.equal(again.action, 'updated', `同一做法再自动记录应就地更新，实际 action=${again.action}`)
  assert.equal(again.id, auto.id)
  assert.equal(again.typeName, '办公', `自动记录不该把已补好的类型拉回未分类，实际 ${again.typeName}`)
  assert.equal(again.hits, 3, `hits 应累加到 3：实际 ${again.hits}`)
  assert.equal(again.verdict, 'decided', '已判定的行不该被自动记录拉回 pending')
  assert.equal(again.typeWarning, undefined, '继承了已有类型就不该再报未分类')

  // 查库：单条、类型「办公」、hits=3、verdict decided、来源仍是 auto（未被改写）。
  const row = visibleRows(agent.dir)[0]
  assert.equal(row.typeName, '办公')
  assert.equal(row.typeId, officeType.id)
  assert.equal(row.hits, 3)
  assert.equal(row.verdict, 'decided')
  assert.equal(row.origin, 'auto', `落盘来源应保持 auto：${row.origin}`)
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '未分类'), 0)

  // 召回：命中且报「办公」。
  const recalled = agent.recall({ intent: args.intent, detail: true, limit: 8 })
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === again.id))
  assert.ok(hit !== undefined, `补类型后的条应能被召回（${again.id}）`)
  assert.equal(hit.typeName, '办公', `召回候选类型不对：${hit.typeName}`)
  console.log(`   · 回合 N：自动 ${auto.id} 落未分类（pending、无补类型提示）；N+1：带 办公 → ${fixed.action}、同 id、hits=${fixed.hits}、decided、回执 pending 已过滤；N+2：自动记录再来 → ${again.action}、类型仍「${again.typeName}」、hits=${again.hits}、verdict=${again.verdict}、origin=${row.origin}；类型页 办公=1 / 未分类=0；召回命中「${hit.typeName}」`)
})

await check('③ 10 轮手动/自动交错（前置造簇；4 自动 = 2 路由 + 2 未分类；6 手动含 2 次纠正）：总条数 / 未分类占比 / 纠正 2/2 就地生效', () => {
  const agent = agentOf()

  // 前置（不计入 10 轮）：造一个真实簇——同类型 3 条同做法经验（不写魔法阈值）。
  const seedAction = '只走工具入口断言回执'
  for (const index of [1, 2, 3]) {
    agent.record({ intent: `黑盒测试第 ${index} 轮：回执账本`, action: seedAction, outcome: 'success', typeName: '测试迭代' })
  }
  const seedRow = visibleRows(agent.dir)[0]
  assert.equal(visibleRows(agent.dir).length, 1, '造簇的 3 条应合并成 1 条')
  assert.equal(seedRow.hits, 3)
  assert.equal(seedRow.typeName, '测试迭代')

  const plan = [
    { kind: 'manual', intent: '给控制台加导出按钮', action: '改表格列定义', typeName: '开发' },
    { kind: 'auto', intent: '黑盒测试：回执账本核对', file: 'docs/r5-a.md', turn: 31 },
    { kind: 'manual', intent: '把会议纪要排版成文档', action: '统一标题层级' },
    { kind: 'manual', intent: '把会议纪要排版成文档', action: '统一标题层级', typeName: '办公', correctionOf: 3 },
    { kind: 'auto', intent: '规划下周的排期表', file: 'docs/r5-b.md', turn: 32 },
    { kind: 'manual', intent: '清理旧日志目录', action: '按大小排序后归档', typeName: '运维' },
    { kind: 'manual', intent: '清理旧日志目录', action: '按大小排序后归档', typeName: '系统', correctionOf: 6 },
    { kind: 'auto', intent: '写一封给合作方的周报邮件', file: 'docs/r5-c.md', turn: 33 },
    { kind: 'manual', intent: '对比两份离线包的体积差异', action: '逐项列出差异', typeName: '内容' },
    { kind: 'auto', intent: '黑盒测试：回执账本抽查', file: 'docs/r5-d.md', turn: 34 },
  ]
  const receipts = plan.map((round) => (round.kind === 'auto'
    ? agent.record(autoTurn(round.intent, round.file, { turn: round.turn }))
    : agent.record({
      intent: round.intent,
      action: round.action,
      outcome: 'success',
      ...(round.typeName === undefined ? {} : { typeName: round.typeName }),
    })))
  assert.equal(receipts.length, 10)

  // 4 条自动记录：2 条被真实簇路由到「测试迭代」，2 条无同族落未分类。
  const autoReceipts = receipts.filter((_receipt, index) => plan[index].kind === 'auto')
  assert.equal(autoReceipts.length, 4)
  assert.equal(autoReceipts.filter((receipt) => receipt.routedCluster !== undefined).length, 2, `应有 2 条自动记录被簇路由：${autoReceipts.map((receipt) => JSON.stringify(receipt.routedCluster)).join(' / ')}`)
  assert.equal(autoReceipts.filter((receipt) => receipt.typeName === '未分类').length, 2)
  for (const receipt of autoReceipts.filter((item) => item.routedCluster !== undefined)) {
    assert.equal(receipt.typeName, '测试迭代', `路由命中应归「测试迭代」：${receipt.typeName}`)
    assert.ok(Number(receipt.routedCluster.score) >= 0.08, `路由分数应过默认门槛 0.08：${receipt.routedCluster.score}`)
  }

  // 两次纠正：必须都是 updated、同 id、hits=2、类型改为目标类型。
  const corrections = plan
    .map((round, index) => ({ round, index, receipt: receipts[index] }))
    .filter((item) => item.round.correctionOf !== undefined)
  assert.equal(corrections.length, 2)
  for (const item of corrections) {
    const target = receipts[item.round.correctionOf - 1]
    assert.equal(target.action, 'added', `第 ${item.round.correctionOf} 轮应先新增`)
    assert.equal(item.receipt.action, 'updated', `第 ${item.index + 1} 轮是纠正，应 updated，实际 ${item.receipt.action}`)
    assert.equal(item.receipt.id, target.id, `第 ${item.index + 1} 轮应落在第 ${item.round.correctionOf} 轮同一条上`)
    assert.equal(item.receipt.hits, 2, `第 ${item.index + 1} 轮纠正后 hits 应为 2，实际 ${item.receipt.hits}`)
    assert.equal(item.receipt.typeName, item.round.typeName)
  }

  // 统计：10 轮 2 次就地纠正 → 手动 4 条；自动 4 条；加前置造簇 1 条 = 可见 9 条。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 9, `可见条应为 9（前置 1 + 手动 4 + 自动 4），实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  const manualRows = rows.filter((row) => row.origin !== 'auto')
  const autoRows = rows.filter((row) => row.origin === 'auto')
  assert.equal(manualRows.length, 5, `手动可见应 5 条（前置造簇 1 + 6 轮手动里 2 次合并），实际 ${manualRows.length}`)
  assert.equal(autoRows.length, 4, `自动可见应 4 条，实际 ${autoRows.length}`)
  const unclassified = rows.filter((row) => row.typeName === '未分类')
  const ratio = unclassified.length / rows.length
  assert.equal(unclassified.length, 2, `未分类应为 2 条（全部来自无同族的自动记录）：实际 ${unclassified.length}`)
  assert.equal(autoRows.filter((row) => row.typeName === '未分类').length, 2)
  assert.equal(rows.filter((row) => row.origin !== 'auto' && row.typeName === '未分类').length, 0, '手动那条未分类已被纠正成「办公」，不该留在未分类')
  assert.equal(ratio, 2 / 9, `未分类占比应为 2/9≈22.2%，实际 ${(ratio * 100).toFixed(1)}%`)
  // 路由来的自动条类型分布：2 条测试迭代 + 2 条未分类。
  assert.equal(autoRows.filter((row) => row.typeName === '测试迭代').length, 2)
  for (const item of [{ intent: '把会议纪要排版成文档', typeName: '办公' }, { intent: '清理旧日志目录', typeName: '系统' }]) {
    const matched = rows.filter((row) => row.intent === item.intent)
    assert.equal(matched.length, 1, `纠正后的任务应只剩一条：${item.intent} → ${matched.length}`)
    assert.equal(matched[0].typeName, item.typeName)
    assert.equal(matched[0].hits, 2)
  }
  assert.ok(!rows.some((row) => row.typeName === '运维'), '被纠正掉的「运维」不该还留在可见条上')

  // 回执口径：只有第 3 轮那条手动未分类给 D1 提示；自动未分类与两次纠正都不带提示。
  const warned = receipts.filter((receipt) => String(receipt.typeWarning || '').includes('本条未分类'))
  assert.equal(warned.length, 1, `应只有 1 条回执带 D1 未分类提示，实际 ${warned.length}：${warned.map((receipt) => JSON.stringify(receipt.typeWarning)).join(' / ')}`)
  assert.equal(receipts[2].typeName, '未分类')
  assert.equal(receipts[2].typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')

  // 类型页计数自洽（分片/分组/统计都靠主分类）：合计 = 可见条数。
  const list = agent.type({ action: 'list' })
  assert.equal(list.types.reduce((sum, type) => sum + Number(type.count || 0), 0), rows.length, '类型页计数合计应等于可见条数')
  assert.equal(countOf(list, '测试迭代'), 3, `测试迭代应 3 条（前置造簇 1 + 路由 2）：${countOf(list, '测试迭代')}`)
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '系统'), 1)
  assert.equal(countOf(list, '开发'), 1)
  assert.equal(countOf(list, '内容'), 1)
  assert.equal(countOf(list, '未分类'), 2)
  console.log(`   · 10 轮（自动 4 = 路由 2 + 未分类 2；手动 6 = 含 2 次纠正）+ 前置造簇 1 → 可见 ${rows.length} 条（手动 5 / 自动 4）；未分类 ${unclassified.length}/${rows.length}（${(ratio * 100).toFixed(1)}%）；两次纠正均 updated、同 id、hits=2（2/2 就地生效）；路由分数 ${autoReceipts.filter((receipt) => receipt.routedCluster !== undefined).map((receipt) => receipt.routedCluster.score).join(' / ')}；类型页 测试迭代=3 / 办公=1 / 系统=1 / 开发=1 / 内容=1 / 未分类=2，合计 ${list.types.reduce((sum, type) => sum + Number(type.count || 0), 0)}`)
})

await check('④ 同一工作区两个窗口：A 自定义类型 → B 显式换类型（就地改、hits=2）→ C 不给类型继承 → D 显式「未分类」（钉现状）', () => {
  const agent = agentOf()
  const intent = '整理知识库的目录结构'
  const action = '按主题建两级目录'
  const windowA = windowOf('sess-r5-window-a')
  const windowB = windowOf('sess-r5-window-b')
  const windowC = windowOf('sess-r5-window-c')
  const windowD = windowOf('sess-r5-window-d')

  // 窗口 A：模型给了自定义类型「数据管线」。
  const first = agent.record({ intent, action, outcome: 'success', typeName: '数据管线' }, windowA)
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '数据管线')
  assert.equal(first.typeCreated, true)
  assert.equal(visibleRows(agent.dir).length, 1)

  // 窗口 B：同一做法，另一轮模型显式给了「数据校验」→ 按 R1 契约就地改类型，不是新增。
  const second = agent.record({ intent, action, outcome: 'success', typeName: '数据校验' }, windowB)
  assert.equal(second.action, 'updated', `显式换类型应就地更新，实际 action=${second.action}`)
  assert.equal(second.id, first.id, '两个窗口应落到同一条经验')
  assert.equal(second.hits, 2, `hits 应累加：实际 ${second.hits}`)
  assert.equal(second.typeName, '数据校验')
  assert.equal(second.typeCreated, true, '「数据校验」应在本轮新建')

  // 窗口 C：同一个做法，这轮模型没给类型 → 必须继承已有归属，而不是新开一条未分类。
  const third = agent.record({ intent, action, outcome: 'success' }, windowC)
  assert.equal(third.action, 'updated', `同做法应合并，实际 action=${third.action}`)
  assert.equal(third.id, first.id)
  assert.equal(third.hits, 3, `hits 应累加到 3：实际 ${third.hits}`)
  assert.equal(third.typeName, '数据校验', `不给类型时应继承已有归属「数据校验」，实际 ${third.typeName}`)
  assert.equal(third.typeWarning, undefined, `继承了类型就不该报未分类：${JSON.stringify(third.typeWarning)}`)

  // 窗口 D：模型显式写「未分类」（不是留空）——记录实际行为：按显式 typeName 就地改写为「未分类」。
  // 注意这与「留空 → 继承」的语义不一致（D1 只规定了「留空」），本用例钉现状，判定见报告 §4。
  const fourth = agent.record({ intent, action, outcome: 'success', typeName: '未分类' }, windowD)
  assert.equal(fourth.action, 'updated', `显式「未分类」也是显式 typeName，会就地改写，实际 action=${fourth.action}`)
  assert.equal(fourth.id, first.id)
  assert.equal(fourth.hits, 4, `hits 应累加到 4：实际 ${fourth.hits}`)
  assert.equal(fourth.typeName, '未分类', `现状：显式「未分类」把既有类型改写为未分类，实际 ${fourth.typeName}`)
  assert.equal(fourth.typeWarning, '本条未分类——能分就再补一次 typeName，分不出来就保持原样。')

  // 查库：仍是一条、首记窗口的 sessionId 不被改写、hits=4。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `四个窗口记同一做法应只留一条，实际 ${rows.length}`)
  assert.equal(rows[0].hits, 4)
  assert.equal(rows[0].typeName, '未分类')
  assert.equal(rows[0].sessionId, 'sess-r5-window-a', `落盘 sessionId 应是首记窗口：${rows[0].sessionId}`)
  const systemType = typeByName(agent.dir, '未分类')
  assert.equal(rows[0].typeId, systemType.id)

  // 类型页：四条记录最终只算「未分类」1 条；两个自定义类型降为 0。
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '未分类'), 1)
  assert.equal(countOf(list, '数据管线'), 0, `改写后「数据管线」应 0 条：${countOf(list, '数据管线')}`)
  assert.equal(countOf(list, '数据校验'), 0, `改写后「数据校验」应 0 条：${countOf(list, '数据校验')}`)
  assert.equal(list.types.reduce((sum, type) => sum + Number(type.count || 0), 0), 1)

  // 窗口 D 自己召回也能看到这条（不同 sessionId 不遮），回执类型为未分类。
  const recalled = agent.recall({ intent, detail: true, limit: 8 }, windowD)
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === first.id))
  assert.ok(hit !== undefined, `窗口 D 应能召回共同记下的这条（${first.id}）`)
  assert.equal(hit.typeName, '未分类')
  console.log(`   · A（数据管线）→ B（显式数据校验，${second.action}、同 id、hits=${second.hits}）→ C（不带，继承「${third.typeName}」，hits=${third.hits}、无提示）→ D（显式「未分类」，${fourth.action}、hits=${fourth.hits}、类型被改写为「${fourth.typeName}」）；可见 ${rows.length} 条、session=${rows[0].sessionId}；类型页 未分类=1 / 数据管线=0 / 数据校验=0；窗口 D 召回命中，候选类型「${hit.typeName}」`)
})

await check('⑤ 删类型后先召回（旧条报未分类、无悬挂）→ 带同名重记：重建同名类型、旧条就地 updated、计数/分片自洽', () => {
  const agent = agentOf()
  const typeName = '归档实验'
  const intent = '把迭代报告归档到文档目录'
  const action = '按日期重命名后移动'

  const first = agent.record({ intent, action, outcome: 'success', typeName })
  assert.equal(first.action, 'added')
  assert.equal(first.typeCreated, true)
  const second = agent.record({ intent: '把设计稿归档到文档目录', action: '按项目建子目录', outcome: 'success', typeName })
  assert.equal(second.action, 'added')
  assert.equal(visibleRows(agent.dir).length, 2)
  const oldTypeId = typeByName(agent.dir, typeName).id

  // 用户/模型删掉这个类型：经验按设计归「未分类」。
  const deleted = agent.type({ action: 'delete', name: typeName })
  assert.equal(deleted.action, 'delete')
  assert.equal(deleted.deleted, typeName)
  assert.equal(deleted.moved, 2, `删除类型应把 2 条经验归未分类，实际 moved=${deleted.moved}`)
  const afterDelete = readStore(agent.dir)
  assert.ok(!afterDelete.types.some((type) => type.name === typeName), '删除后类型表不该还有同名类型')
  assert.ok(visibleRows(agent.dir).every((row) => row.typeName === '未分类'), '删除后经验应归未分类')
  const danglingAfterDelete = visibleRows(agent.dir).filter((row) => !afterDelete.types.some((type) => type.id === row.typeId))
  assert.equal(danglingAfterDelete.length, 0, `删除后不该有悬挂 typeId：${danglingAfterDelete.map((row) => `${row.id}:${row.typeId}`).join('、')}`)
  const manifestAfterDelete = readManifest(agent.dir)
  assert.equal(manifestAfterDelete.buckets.some((bucket) => String(bucket.typeId) === String(oldTypeId)), false, '已删类型的分片不该还被 manifest 登记')
  assert.equal(readShardRecordsOfTypes(agent.dir, manifestAfterDelete, [oldTypeId]).records.length, 0, '已删类型的旧分片不该还能读出条（否则删类型只删了索引）')

  // 这一轮用户先问「之前那条归档经验呢」→ 召回旧条：回执类型应为未分类，正文仍是那条。
  const recalled = agent.recall({ intent, detail: true, limit: 8 })
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === first.id))
  assert.ok(hit !== undefined, `删类型后旧条仍应能召回（${first.id}）`)
  assert.equal(hit.typeName, '未分类', `删类型后召回候选类型应为「未分类」，实际 ${hit.typeName}`)
  const evidence = hit.evidence.find((item) => item.id === first.id)
  assert.equal(evidence.typeName, '未分类')
  assert.equal(evidence.intent, intent)
  assert.equal(evidence.action, action)

  // 下一轮：用户说「还是归归档实验」→ 带同名重记，类型应重建、旧条挂回去、hits 累加。
  const back = agent.record({ intent, action, outcome: 'success', typeName })
  assert.equal(back.action, 'updated', `带同名重记应就地更新，实际 action=${back.action}`)
  assert.equal(back.id, first.id, '应更新删除前那条同一 intent+action')
  assert.equal(back.typeName, typeName)
  assert.equal(back.hits, 2, `hits 应累加到 2：实际 ${back.hits}`)
  assert.equal(back.typeCreated, true, '同名类型应被重建（回执要报 typeCreated）')

  const store = readStore(agent.dir)
  const rebuilt = store.types.filter((type) => type.name === typeName)
  assert.equal(rebuilt.length, 1, `同名类型应恰有一个：${rebuilt.length}`)
  const rows = visibleRows(agent.dir)
  const retyped = rows.filter((row) => row.typeName === typeName)
  assert.equal(retyped.length, 1, '被重记的那一条应挂回新类型')
  assert.equal(retyped[0].id, first.id)
  assert.equal(retyped[0].typeId, rebuilt[0].id)
  assert.equal(rows.filter((row) => row.typeName === '未分类').length, 1, '另一条没重记的旧条应留在未分类')
  const dangling = rows.filter((row) => !store.types.some((type) => type.id === row.typeId))
  assert.equal(dangling.length, 0, `不该有悬挂 typeId：${dangling.map((row) => `${row.id}:${row.typeId}`).join('、')}`)
  // 分片与同做法键跟着走。注意类型 id 按名字派生：重建后的 id 与旧 id 可能相同（本轮实测相同），
  // 那种情况下「旧分片」就是新类型分片，不能再用旧 id 判断「还留着旧条」——所以只在 id 确实换了时才查旧分片。
  const manifest = readManifest(agent.dir)
  assert.equal(taskIndexOf(manifest)[taskKeyOf(intent, action)], rebuilt[0].id, '同做法键应指向重建后的类型')
  assert.equal(shardHas(agent.dir, manifest, rebuilt[0].id, first.id), true, '重建后的类型分片应能读到这条')
  if (String(rebuilt[0].id) !== String(oldTypeId)) {
    assert.equal(shardHas(agent.dir, manifest, oldTypeId, first.id), false, '已删类型的旧分片不该还留着它')
  }
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, typeName), 1, `类型目录应显示重建后的 1 条：${JSON.stringify(list.types.filter((type) => type.name === typeName))}`)
  assert.equal(countOf(list, '未分类'), 1)
  assert.equal(list.types.reduce((sum, type) => sum + Number(type.count || 0), 0), rows.length)
  console.log(`   · 删前 2 条「${typeName}」（旧类型 id ${oldTypeId}）；delete → moved=${deleted.moved}；删后召回：候选类型「${hit.typeName}」、正文对得上、0 悬挂；带同名重记 → ${back.action}、同 id、hits=${back.hits}、typeCreated=${String(back.typeCreated)}；重建类型 id ${rebuilt[0].id}（与旧 id ${oldTypeId === rebuilt[0].id === true ? '相同（按名字派生）' : '不同'}）；类型页 ${typeName}=1 / 未分类=1，合计 ${list.types.reduce((sum, type) => sum + Number(type.count || 0), 0)}；同做法键与分片均指回重建类型`)
})

await check('⑥ 召回被纠正过的条（不 mark）：类型/正文都对，usage 行无异常，retrievals 不涨、hits 不变', () => {
  const agent = agentOf()
  const intent = '给召回面板加一列统计'
  const action = '在表尾插入汇总行'
  const first = agent.record({ intent, action, outcome: 'success', typeName: '开发' })
  const fixed = agent.record({ intent, action, outcome: 'success', typeName: '内容', note: '用户纠正：应归内容' })
  assert.equal(fixed.action, 'updated')
  assert.equal(fixed.id, first.id)
  assert.equal(fixed.hits, 2)

  // 普通召回（不 mark）：用户只是问「上次那条呢」。
  const recalled = agent.recall({ intent, detail: true, limit: 8 })
  assert.equal(recalled.marked, undefined, '不 mark 的召回回执不该带 marked')
  const candidate = (recalled.candidates || []).find((item) => (item.evidence || []).some((evidence) => evidence.id === fixed.id))
  assert.ok(candidate !== undefined, `应召回被纠正过的条（${fixed.id}）`)
  assert.equal(candidate.typeName, '内容', `候选类型不对：${candidate.typeName}`)
  const evidence = candidate.evidence.find((item) => item.id === fixed.id)
  assert.equal(evidence.typeName, '内容', `证据类型不对：${evidence.typeName}`)
  assert.equal(evidence.intent, intent, '回执正文 intent 应是被纠正后那条的')
  assert.equal(evidence.action, action, '回执正文 action 应是被纠正后那条的')
  assert.ok(String(evidence.note || '').includes('用户纠正'), `回执 note 应保留纠正说明：${evidence.note}`)

  // usage 行：可解析、hit/ids/chars/route 正常，marked=false、markedCount=0，无 error、无 shadow。
  const usageRows = readUsage(agent.dir, 1000)
  const usageRow = usageRows.filter((row) => row.tool === 'engram_recall').at(-1)
  assert.ok(usageRow !== undefined, '应有一条 engram_recall usage 行')
  assert.equal(usageRow.hit, true)
  assert.ok(Array.isArray(usageRow.ids) && usageRow.ids.includes(fixed.id), `usage.ids 应含被召回的 id：${JSON.stringify(usageRow.ids)}`)
  assert.equal(typeof usageRow.chars, 'number')
  assert.ok(usageRow.chars > 0, `usage.chars 应 > 0：${usageRow.chars}`)
  assert.equal(typeof usageRow.route, 'string', `usage.route 应是字符串：${JSON.stringify(usageRow.route)}`)
  assert.equal(usageRow.marked, false, '不 mark 的 usage 行 marked 应为 false')
  assert.equal(usageRow.markedCount, 0, `不 mark 的 usage 行 markedCount 应为 0：${usageRow.markedCount}`)
  assert.equal(usageRow.shadow, undefined, `未开 tagShadow 时 usage 行不该有 shadow：${JSON.stringify(usageRow.shadow)}`)
  assert.equal('error' in usageRow, false, `正常召回不该在 usage 行写 error：${JSON.stringify(usageRow.error)}`)
  const rawLines = fs.readFileSync(path.join(agent.dir, 'usage.jsonl'), 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '')
  const parsed = rawLines.map((line, index) => {
    try {
      return JSON.parse(line)
    } catch (error) {
      throw new Error(`第 ${index + 1} 行 usage JSON.parse 失败：${String(error && error.message)}｜${line.slice(0, 160)}`)
    }
  })
  assert.equal(parsed.length, usageRows.length, 'readUsage 不应跳过损坏行（行数应与原文一致）')

  // 召回只读：hits 不变、retrievals 不涨（普通召回不是主动提取）。
  const after = rowOf(agent.dir, fixed.id)
  assert.equal(after.typeName, '内容')
  assert.equal(after.hits, 2, `召回后 hits 应仍是 2，实际 ${after.hits}`)
  assert.equal(Number(after.retrievals || 0), 0, `不 mark 的召回不该累加 retrievals：${after.retrievals}`)
  console.log(`   · 纠正后（开发 → 内容，同 id、hits=2）；不 mark 召回：候选类型「${candidate.typeName}」、正文/ note 对得上；usage hit=${usageRow.hit}、marked=${usageRow.marked}/markedCount=${usageRow.markedCount}、route=${usageRow.route}、chars=${usageRow.chars}、无 error/shadow；${parsed.length} 行 usage 全部可解析；hits 仍 ${after.hits}、retrievals=${Number(after.retrievals || 0)}`)
})

await check('⑦ 自动记录的簇路由不得改写手动未分类条（typeFromRoute 门）：两条并存、手动条类型不变、同做法键指向路由条', () => {
  const agent = agentOf()
  const seedAction = '只走工具入口断言回执'
  // 先造一个真实簇：同类型 3 条同做法经验（按既有用例同口径，不写魔法阈值）。
  for (const index of [1, 2, 3]) {
    agent.record({ intent: `黑盒测试第 ${index} 轮：回执账本`, action: seedAction, outcome: 'success', typeName: '测试迭代' })
  }
  const seedRow = visibleRows(agent.dir)[0]
  assert.equal(seedRow.hits, 3)
  assert.equal(seedRow.typeName, '测试迭代')

  // 用户自己记的那条：模型这轮分不出来 → 留空，落未分类（不给类型）。
  const manual = agent.record({ intent: '黑盒测试：回执账本核对', action: seedAction, outcome: 'success' })
  assert.equal(manual.action, 'added')
  assert.equal(manual.typeName, '未分类', `模型没给类型应落未分类：${manual.typeName}`)
  assert.ok(String(manual.typeWarning || '').includes('本条未分类'), `手动未分类应给 D1 提示：${JSON.stringify(manual.typeWarning)}`)

  // 同一回合的自动记录（模型没参与）：意图与簇相近 → 按 autoRouteMinScore 归族到「测试迭代」。
  const args = autoTurn('黑盒测试：回执账本核对', 'docs/r5-route.md', { sessionId: 'sess-r5-route', turn: 41 })
  const auto = agent.record(args)
  assert.equal(auto.action, 'added', `自动记录不该并进手动未分类条（类型不同）：action=${auto.action}`)
  assert.ok(auto.routedCluster !== undefined, `自动记录应带 routedCluster：${JSON.stringify(auto).slice(0, 240)}`)
  assert.equal(auto.typeName, '测试迭代', `自动记录应归到簇「测试迭代」，实际 ${auto.typeName}`)
  assert.ok(Number(auto.routedCluster.score) >= 0.08, `路由分数应过默认门槛 0.08：${auto.routedCluster.score}`)

  // 关键：手动那条的归属不得被路由改写（R1 修复的 typeFromRoute 门）。
  const systemType = typeByName(agent.dir, '未分类')
  const testType = typeByName(agent.dir, '测试迭代')
  const manualRow = rowOf(agent.dir, manual.id)
  assert.equal(manualRow.typeName, '未分类', `手动未分类条的类型被自动路由改写了：${manualRow.typeName}`)
  assert.equal(manualRow.typeId, systemType.id)
  assert.equal(manualRow.hits, 1, `手动条 hits 不该被自动记录累加：${manualRow.hits}`)
  const autoRow = rowOf(agent.dir, auto.id)
  assert.equal(autoRow.origin, 'auto', `自动条来源应为 auto：${autoRow.origin}`)
  assert.equal(autoRow.typeName, '测试迭代')

  // 查库：3 条并存（前置造簇 / 手动未分类 / 自动路由）；同做法键指向路由条那条。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 3, `应 3 条并存，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  assert.equal(rows.filter((row) => row.intent === '黑盒测试：回执账本核对').length, 2, '同一做法留下两条（手动未分类 + 自动路由），这是 typeFromRoute 门的代价')
  assert.equal(taskIndexOf(readManifest(agent.dir))[taskKeyOf(args.intent, args.action)], testType.id, '同做法键应指向自动路由条所在的「测试迭代」')
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '测试迭代'), 2, `测试迭代应 2 条（造簇 1 + 自动 1）：${countOf(list, '测试迭代')}`)
  assert.equal(countOf(list, '未分类'), 1, `未分类应仍是 1 条（手动条没被改写）：${countOf(list, '未分类')}`)
  assert.equal(list.types.reduce((sum, type) => sum + Number(type.count || 0), 0), 3)

  // 召回：两条都在（一条未分类、一条测试迭代），不会被静默吞掉一条。
  const recalled = agent.recall({ intent: '黑盒测试：回执账本核对', detail: true, limit: 8 })
  const evidenceTypes = new Map(
    (recalled.candidates || []).flatMap((candidate) => (candidate.evidence || [])
      .filter((evidence) => evidence.id === manual.id || evidence.id === auto.id)
      .map((evidence) => [evidence.id, evidence.typeName])),
  )
  assert.equal(evidenceTypes.get(manual.id), '未分类', `召回回执里手动条类型应为未分类：${JSON.stringify([...evidenceTypes])}`)
  assert.equal(evidenceTypes.get(auto.id), '测试迭代', `召回回执里自动条类型应为测试迭代：${JSON.stringify([...evidenceTypes])}`)
  console.log(`   · 造簇条 ${seedRow.id}（测试迭代，hits=3）；手动 ${manual.id} 落未分类（hits=1，带 D1 提示）；同做法自动记录 ${auto.id} 路由「${auto.routedCluster.name}」（score ${auto.routedCluster.score}）→ ${auto.action}，手动条类型仍「${manualRow.typeName}」、hits 仍 ${manualRow.hits}；可见 3 条（同做法 2 条并存）；同做法键→测试迭代；类型页 测试迭代=2 / 未分类=1；召回两条类型分别为 未分类 / 测试迭代`)
})

await check('⑧ 纠正时 outcome 反号（success → corrected）：钉住现状——新开一条、旧错分类条留着、召回同时给出两个类型', () => {
  const agent = agentOf()
  const intent = '核对报价单'
  const action = '逐条比对'

  const first = agent.record({ intent, action, outcome: 'success', typeName: '办公' })
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '办公')
  assert.equal(first.hits, 1)

  // 用户说「分类错了」，模型这轮把 outcome 记成 corrected（负样本保护与「只改分类」在现实现里不可兼得）。
  const second = agent.record({ intent, action, outcome: 'corrected', typeName: '内容', note: '用户说分类错了' })
  assert.equal(second.action, 'added', `现状：outcome 反号会新开一条，实际 action=${second.action}`)
  assert.notEqual(second.id, first.id, '现状：新开一条，不改旧条')
  assert.equal(second.hits, 1)
  assert.equal(second.typeName, '内容')
  assert.equal(second.supersededId, undefined, '旧条不该被 superseded（负样本保护）')

  // 查库：旧条仍在「办公」、仍是 success；新条在「内容」、outcome=corrected。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 2, `现状应 2 条并存，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.outcome}`).join('；')}`)
  const oldRow = rowOf(agent.dir, first.id)
  assert.equal(oldRow.typeName, '办公', '旧错分类条还留在原类型（这就是「补一次 typeName」落空的地方）')
  assert.equal(oldRow.outcome, 'success')
  assert.equal(oldRow.hits, 1)
  assert.equal(rowOf(agent.dir, second.id).outcome, 'corrected')
  const list = agent.type({ action: 'list' })
  assert.equal(countOf(list, '办公'), 1)
  assert.equal(countOf(list, '内容'), 1)
  assert.equal(list.types.reduce((sum, type) => sum + Number(type.count || 0), 0), 2)

  // 召回：同一条任务同时给出「办公 / content」两套类型，用户/模型会看到互相矛盾的归属。
  const recalled = agent.recall({ intent, detail: true, limit: 8 })
  const evidenceTypes = (recalled.candidates || [])
    .flatMap((candidate) => (candidate.evidence || []))
    .filter((evidence) => evidence.intent === intent)
    .map((evidence) => evidence.typeName)
  assert.deepEqual(evidenceTypes.sort(), ['内容', '办公'], `同一条任务应召回两套类型：${JSON.stringify(evidenceTypes)}`)
  console.log(`   · ${first.id}（办公/success/hits=1）与 ${second.id}（内容/corrected/hits=1）并存，${second.action} 新建、无 superseded；类型页 办公=1 / 内容=1；召回同一条任务给出 [${evidenceTypes.join('、')}] 两套类型（是否特判「只改分类」见报告 §4）`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
