/**
 * 迭代 0.21.3 · 第 4 轮 · 模拟真实使用（多轮真实剧本，每步查库）
 *
 * 复验 0.21.3「主分类口径 + R1/R2/R3 修复」在连续真实回合里的表现
 * （计划书-标签分类与召回治理 v1.2 §0.1 D1~D4 / §14 九项 / §21.1 / §22 / §23）：
 *   ① 剧本「用户说分类错了」：先按错类型记 → 用户纠正 → 模型补 typeName → 查库单条且类型正确 → 再召回能命中；
 *      本轮换到前几轮没打的一侧：**折返纠正**（内容→运维→内容，hits=3）且**同 action 不同 intent 的邻条不得被牵连**；
 *   ② 剧本「先记后补」：自动记录落未分类 → 下一轮带 typeName 重记 → updated；
 *      本轮加验**分片物理迁移**（未分类分片不再含该条、目标类型分片收下它），不只验 manifest 索引；
 *   ③ 10 轮手动/自动交错（4 自动 + 6 手动，含 2 次纠正）→ 总条数 / 未分类占比 / 两次纠正是否都就地生效（给数字）；
 *   ④ 同一工作区两个窗口（不同 sessionId）先后记同一 intent+action：
 *      本轮换到**继承与改类型**（A 显式类型 → B 不给类型必须继承 A 的类型且不报「未分类」→ C 显式新类型就地改 → D 再不给类型继承新类型）；
 *   ⑤ 删掉某个类型（engram_type delete）后再记同一做法：**不带类型名 → 落未分类、不复活已删类型**；
 *      带同名 → 新建同名类型、旧条不悬挂、就地 updated；
 *   ⑥ 召回被纠正过的条 + 显式 mark：回执类型/正文都对，usage 行 marked/markedCount 正常，retrievals 只加一次、召回本身不改 hits；
 *   ⑦ （新增角度）自动记录被真实簇路由命中 → 用户纠正到别的类型 → 就地改类型，
 *      同做法键索引与分片跟着走，再召回命中新类型（D3 路由与 R1 allowRetype 的交界）。
 *
 * 纪律：行为只经 engram_record / engram_recall / engram_type 的 execute() 观察；除核对落盘 store（经验行 / 类型表）、
 * manifest 的同做法键索引、分片记录与 usage.jsonl 外，不 import 内核业务函数。
 * 每个用例独立临时库，互不污染；不 commit/push/install/重启，不改已有测试断言、不删用例。
 *
 * Run: node kernel/tests/iter-0213-r4-simuse.test.mjs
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r4-simuse-'))
const visibleRows = (dir) => visibleExperiences(readStore(dir))
const typeByName = (dir, name) => readStore(dir).types.find((type) => type.name === name)
const rowOf = (dir, id) => visibleRows(dir).find((row) => row.id === id)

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
    sessionId: options.sessionId === undefined ? 'sess-r4-simuse' : options.sessionId,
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

await check('① 分类错了（折返纠正）：内容→运维→内容 单条 hits=3，同 action 的邻条不被牵连，再召回命中', () => {
  const agent = agentOf()
  const action = '改列定义'
  const neighborIntent = '给列表加筛选'
  const intent = '给控制台加导出'

  // 邻条：同一动作、不同意图、同一类型——纠正本任务时绝不能被它吸走。
  const neighbor = agent.record({ intent: neighborIntent, action, outcome: 'success', typeName: '内容' })
  assert.equal(neighbor.action, 'added')

  // 回合 N：模型先归「内容」。
  const first = agent.record({ intent, action, outcome: 'success', typeName: '内容' })
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '内容')
  assert.equal(visibleRows(agent.dir).length, 2, '回合 N 应落 2 条（邻条 + 本任务）')

  // 回合 N+1：用户说「分类错了，是运维」→ 补 typeName。
  const second = agent.record({ intent, action, outcome: 'success', typeName: '运维', note: '用户纠正：不是内容' })
  assert.equal(second.action, 'updated', `第一次纠正应就地更新，实际 action=${second.action}`)
  assert.equal(second.id, first.id, '第一次纠正应落在同一条')
  assert.equal(second.typeName, '运维')
  assert.equal(second.hits, 2)

  // 回合 N+2：用户又说「还是归内容」→ 折返纠正；不得并进邻条、不得新增。
  const third = agent.record({ intent, action, outcome: 'success', typeName: '内容', note: '用户第二次纠正：还是内容，但别并到邻条' })
  assert.equal(third.action, 'updated', `折返纠正也应就地更新，实际 action=${third.action}`)
  assert.equal(third.id, first.id, `折返纠正应落在同一条：原 ${first.id}，本次 ${third.id}`)
  assert.equal(third.typeName, '内容')
  assert.equal(third.hits, 3, `三次记录应 hits=3：实际 ${third.hits}`)

  // 查库：仍两条；本任务一条类型「内容」hits=3；邻条 hits=1 没被搅进来。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 2, `折返纠正后应仍为 2 条，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  const main = rows.find((row) => row.id === first.id)
  assert.equal(main.typeName, '内容')
  assert.equal(main.hits, 3)
  assert.ok(String(main.note || '').includes('用户第二次纠正'), `落盘 note 应是最新纠正说明：${main.note}`)
  const neighborRow = rows.find((row) => row.id === neighbor.id)
  assert.equal(neighborRow.hits, 1, `邻条 hits 不该被累加：${neighborRow.hits}`)
  assert.equal(neighborRow.intent, neighborIntent)
  assert.equal(neighborRow.typeName, '内容')
  const contentType = typeByName(agent.dir, '内容')
  assert.equal(contentType.id, main.typeId, '落盘 typeId 应指回「内容」类型')
  assert.ok(!rows.some((row) => row.typeName === '运维'), '被折返纠正掉的「运维」不该还留残条')

  // 回合 N+3：再召回同一件事，命中这条且回执已是纠正后的类型/正文。
  const recalled = agent.recall({ intent, detail: true, limit: 8 })
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === first.id))
  assert.ok(hit !== undefined, `纠正后的条应能被召回（${first.id}）`)
  assert.equal(hit.typeName, '内容', `召回候选类型不对：${hit.typeName}`)
  const evidence = hit.evidence.find((item) => item.id === first.id)
  assert.equal(evidence.typeName, '内容')
  assert.equal(evidence.intent, intent)
  assert.equal(evidence.action, action)
  assert.ok(String(evidence.note || '').includes('用户第二次纠正'), `召回回执 note 应是最新一条：${evidence.note}`)
  assert.equal(rowOf(agent.dir, first.id).hits, 3, '召回不该改 hits')
  console.log(`   · 邻条 ${neighbor.id}（hits 1，未动）；本任务 ${first.id}：内容→运维(hits=2)→内容(hits=3)，两次纠正均 updated 同 id、可见仍 2 条；召回候选类型「${hit.typeName}」、note 对得上`)
})

await check('② 先记后补：自动记录落未分类 → 带 typeName 重记 → updated，且分片物理迁移（未分类分片不再含它）', () => {
  const agent = agentOf()
  const args = autoTurn('整理桌面的截图文件到归档目录', 'docs/r4-shots.png', { turn: 11 })

  // 回合 N：自动记录（模型没参与）——没有同族可路由，落未分类 + pending。
  const auto = agent.record(args)
  assert.equal(auto.action, 'added')
  assert.equal(auto.typeName, '未分类', `自动记录应落未分类：${JSON.stringify(auto).slice(0, 200)}`)
  assert.equal(auto.routedCluster, undefined)
  assert.equal(auto.typeWarning, undefined, `自动未分类回执不该冒充「补一次 typeName」：${JSON.stringify(auto.typeWarning)}`)
  assert.equal(auto.verdict, 'pending')

  const key = taskKeyOf(args.intent, args.action)
  const before = readManifest(agent.dir)
  const otherType = readStore(agent.dir).types.find((type) => type.name === '未分类')
  assert.equal(taskIndexOf(before)[key], otherType.id, '同做法键索引应先指向未分类')
  assert.equal(shardHas(agent.dir, before, otherType.id, auto.id), true, '未分类分片里应能读到这条')
  assert.equal(before.buckets.some((bucket) => String(bucket.typeId) === String(otherType.id)), true)

  // 回合 N+1：下一轮模型带 typeName 重记同一 intent+action。
  const fixed = agent.record({ intent: args.intent, action: args.action, outcome: 'success', typeName: '办公' })
  assert.equal(fixed.action, 'updated', `补 typeName 应就地更新，实际 action=${fixed.action}`)
  assert.equal(fixed.id, auto.id, '应更新自动记录那一条')
  assert.equal(fixed.typeName, '办公')
  assert.equal(fixed.hits, 2, `hits 应累加：实际 ${fixed.hits}`)
  assert.equal(fixed.typeCreated, true, '「办公」应在本轮建出来（快路径也要报 typeCreated）')

  // 查库：单条、类型正确、pending 结掉；注意这里要查**分片**而不只是内存里的 store。
  const afterStore = readStore(agent.dir)
  const afterManifest = readManifest(agent.dir)
  const officeType = afterStore.types.find((type) => type.name === '办公')
  assert.ok(officeType !== undefined, '库里应有「办公」类型')
  const rows = visibleExperiences(afterStore)
  assert.equal(rows.length, 1, `补类型后应仍是一条，实际 ${rows.length}`)
  assert.equal(rows[0].typeId, officeType.id)
  assert.equal(rows[0].verdict, 'decided', '手工补的类型应把 pending 结掉')
  assert.equal(taskIndexOf(afterManifest)[key], officeType.id, `同做法键索引应换成「办公」${officeType.id}：${taskIndexOf(afterManifest)[key]}`)

  // 分片物理迁移：旧（未分类）分片不再收这条，新（办公）分片收下——避免「索引改了、分片里还留一份」。
  assert.equal(shardHas(agent.dir, afterManifest, otherType.id, auto.id), false, '迁移后未分类分片不该还留着这条（会读出重复/旧类型条）')
  assert.equal(shardHas(agent.dir, afterManifest, officeType.id, auto.id), true, '迁移后「办公」分片应能读到这条')
  assert.equal(afterManifest.buckets.some((bucket) => String(bucket.typeId) === String(otherType.id)), false, '未分类分片不该再被 manifest 登记（空桶不落文件）')

  // 回合 N+2：再召回，应命中且类型为「办公」。
  const recalled = agent.recall({ intent: args.intent, detail: true, limit: 8 })
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === fixed.id))
  assert.ok(hit !== undefined, `补类型后的条应能被召回（${fixed.id}）`)
  assert.equal(hit.typeName, '办公', `召回候选类型不对：${hit.typeName}`)
  console.log(`   · 回合 N：自动记录 ${auto.id} 落「未分类」（pending，无补类型提示）；回合 N+1：带 typeName=办公 → action=${fixed.action}、同 id、hits=${fixed.hits}、typeCreated=${String(fixed.typeCreated)}；分片：未分类分片已不含它、办公分片已收下、manifest 不再登记未分类桶；回合 N+2：召回命中，回执类型「${hit.typeName}」`)
})

await check('③ 10 轮手动/自动交错（4 自动 + 6 手动，含 2 次纠正）：总条数、未分类占比、两次纠正全部就地生效', () => {
  const agent = agentOf()
  const plan = [
    { kind: 'manual', intent: '给控制台加一列导出按钮', action: '改表格列定义', typeName: '开发' },
    { kind: 'auto', args: autoTurn('整理桌面的截图文件', 'docs/r4-a.png', { turn: 31 }) },
    { kind: 'manual', intent: '把会议纪要排版成正式文档', action: '统一标题层级与字号' },
    { kind: 'manual', intent: '把会议纪要排版成正式文档', action: '统一标题层级与字号', typeName: '办公', correctionOf: 3 },
    { kind: 'auto', args: autoTurn('规划下个月的排期表', 'docs/r4-b.md', { turn: 32 }) },
    { kind: 'manual', intent: '清理旧日志目录', action: '按大小排序后归档', typeName: '运维' },
    { kind: 'manual', intent: '清理旧日志目录', action: '按大小排序后归档', typeName: '系统', correctionOf: 6 },
    { kind: 'manual', intent: '对比两份离线包的体积差异', action: '逐项列出差异', typeName: '内容' },
    { kind: 'auto', args: autoTurn('写一封给合作方的周报邮件', 'docs/r4-c.md', { turn: 33 }) },
    { kind: 'auto', args: autoTurn('备份手机里的照片到移动硬盘', 'docs/r4-d.png', { turn: 34 }) },
  ]
  const receipts = plan.map((round) => (round.kind === 'auto'
    ? agent.record(round.args)
    : agent.record({
      intent: round.intent,
      action: round.action,
      outcome: 'success',
      ...(round.typeName === undefined ? {} : { typeName: round.typeName }),
    })))
  assert.equal(receipts.length, 10)

  // 两次纠正：必须都是 updated、同 id、hits=2、类型改为目标类型。
  const corrections = plan
    .map((round, index) => ({ round, index, receipt: receipts[index] }))
    .filter((item) => item.round.correctionOf !== undefined)
  assert.equal(corrections.length, 2)
  for (const item of corrections) {
    const targetIndex = item.round.correctionOf - 1
    const target = receipts[targetIndex]
    assert.equal(target.action, 'added', `第 ${targetIndex + 1} 轮应先新增`)
    assert.equal(item.receipt.action, 'updated', `第 ${item.index + 1} 轮是纠正，应 updated，实际 ${item.receipt.action}`)
    assert.equal(item.receipt.id, target.id, `第 ${item.index + 1} 轮应落在第 ${targetIndex + 1} 轮同一条上`)
    assert.equal(item.receipt.hits, 2, `第 ${item.index + 1} 轮纠正后 hits 应为 2，实际 ${item.receipt.hits}`)
    assert.equal(item.receipt.typeName, item.round.typeName)
  }

  // 10 轮里 2 轮是就地纠正 → 可见条应是 8 条，不是 10 条。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 8, `10 轮含 2 次就地纠正，可见条应为 8，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  const unclassified = rows.filter((row) => row.typeName === '未分类')
  const autoRows = rows.filter((row) => row.origin === 'auto')
  const manualRows = rows.filter((row) => row.origin !== 'auto')
  const ratio = unclassified.length / rows.length
  assert.equal(autoRows.length, 4, `剧本应含 4 轮自动记录，实际落盘 ${autoRows.length}`)
  assert.equal(manualRows.length, 4, `6 条手动经验里 2 条是就地纠正，应剩 4 条，实际 ${manualRows.length}`)
  assert.equal(unclassified.length, 4, `未分类应为 4 条（全部来自自动记录）：实际 ${unclassified.length}`)
  assert.equal(autoRows.filter((row) => row.typeName === '未分类').length, 4, '无同族的 4 条自动记录应全落未分类')
  assert.equal(manualRows.filter((row) => row.typeName === '未分类').length, 0, '手动那条未分类已被纠正成「办公」，不该留在未分类')
  assert.equal(ratio, 4 / 8, `未分类占比应为 50%，实际 ${(ratio * 100).toFixed(1)}%`)
  // 第一次纠正的起点是「未分类」（不是先记错类型）：回执必须先报未分类、纠正后结掉。
  assert.equal(receipts[2].typeName, '未分类', `第 3 轮应先落未分类：${receipts[2].typeName}`)
  assert.ok(String(receipts[2].typeWarning || '').includes('本条未分类'), `第 3 轮应给 D1 提示：${JSON.stringify(receipts[2].typeWarning)}`)
  assert.equal(receipts[3].action, 'updated', '第 4 轮纠正未分类那条应就地更新')
  assert.equal(receipts[3].hits, 2)
  assert.equal(receipts[3].typeName, '办公')

  // 回执口径：只有第 3 轮那条手动未分类给 D1 提示；自动未分类与两次纠正都不带提示。
  const warned = receipts.filter((receipt) => receipt.typeWarning !== undefined)
  assert.equal(warned.length, 1, `应只有 1 条回执带 typeWarning，实际 ${warned.length}：${warned.map((receipt) => JSON.stringify(receipt.typeWarning)).join(' / ')}`)
  assert.ok(String(receipts[2].typeWarning || '').includes('本条未分类'), `第 3 轮手动未分类应给 D1 提示：${JSON.stringify(receipts[2].typeWarning)}`)
  assert.ok(!String(receipts[3].typeWarning || '').includes('本条未分类'), '第 4 轮纠正后不该再报未分类')
  assert.ok(receipts.filter((_receipt, index) => plan[index].kind === 'auto').every((receipt) => !String(receipt.typeWarning || '').includes('能分就再补一次')), '自动未分类回执不该教模型补 typeName')

  // 类型页统计（分片/分组/统计都靠主分类，数字必须自洽）：计数合计 = 可见条数。
  const list = agent.type({ action: 'list' })
  const counted = list.types.reduce((sum, type) => sum + Number(type.count || 0), 0)
  assert.equal(counted, rows.length, `类型页计数合计应等于可见条数：${counted} vs ${rows.length}`)
  const countOf = (name) => Number((list.types.find((type) => type.name === name) || {}).count || 0)
  assert.equal(countOf('开发'), 1)
  assert.equal(countOf('办公'), 1, '第 3 轮那条从「未分类」纠正来的应记在「办公」下')
  assert.equal(countOf('内容'), 1)
  assert.equal(countOf('系统'), 1)
  assert.equal(countOf('未分类'), 4)

  // 纠正后的任务各只剩一条、类型对，旧类型没有残条。
  for (const item of [{ intent: '把会议纪要排版成正式文档', typeName: '办公' }, { intent: '清理旧日志目录', typeName: '系统' }]) {
    const matched = rows.filter((row) => row.intent === item.intent)
    assert.equal(matched.length, 1, `纠正后的任务应只剩一条：${item.intent} → ${matched.length}`)
    assert.equal(matched[0].typeName, item.typeName)
    assert.equal(matched[0].hits, 2)
  }
  assert.ok(!rows.some((row) => row.typeName === '运维'), '被纠正掉的「运维」不该还留在可见条上')
  console.log(`   · 10 轮（自动 4 / 手动 6，含 2 次纠正，其中 1 次从「未分类」纠正）→ 可见 ${rows.length} 条；未分类 ${unclassified.length}/${rows.length}（${(ratio * 100).toFixed(0)}%）＝自动 ${autoRows.filter((row) => row.typeName === '未分类').length}/4 + 手动 0/4；两次纠正均 updated、同 id、hits=2（2/2 就地生效，未新增条）；类型页计数：开发 ${countOf('开发')} / 办公 ${countOf('办公')} / 内容 ${countOf('内容')} / 系统 ${countOf('系统')} / 未分类 ${countOf('未分类')}，合计 ${counted}`)
})

await check('④ 同一工作区两窗口：A 显式类型 → B 不给类型自动继承 → C 改类型 → D 再回继承（hits / 类型 / 会话不被改坏）', () => {
  const agent = agentOf()
  const intent = '整理知识库的目录结构'
  const action = '按主题建两级目录'
  const windowA = windowOf('sess-r4-window-a')
  const windowB = windowOf('sess-r4-window-b')
  const windowC = windowOf('sess-r4-window-c')
  const windowD = windowOf('sess-r4-window-d')

  // 窗口 A：模型给了「办公」。
  const first = agent.record({ intent, action, outcome: 'success', typeName: '办公' }, windowA)
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '办公')
  assert.equal(visibleRows(agent.dir).length, 1)

  // 窗口 B：同一个做法，但模型这轮没给类型 → 必须继承 A 的类型，而不是新开一条未分类。
  const second = agent.record({ intent, action, outcome: 'success' }, windowB)
  assert.equal(second.action, 'updated', `同做法应合并，实际 action=${second.action}`)
  assert.equal(second.id, first.id, '两个窗口应落到同一条经验')
  assert.equal(second.hits, 2, `hits 应累加：实际 ${second.hits}`)
  assert.equal(second.typeName, '办公', `不给类型时应继承已有归属「办公」，实际 ${second.typeName}`)
  assert.equal(second.typeWarning, undefined, `继承了类型就不该报未分类：${JSON.stringify(second.typeWarning)}`)

  // 窗口 C：另一轮模型显式给了「开发」→ 按 R1 契约就地改类型（不是新增，也不是并到别的条）。
  const third = agent.record({ intent, action, outcome: 'success', typeName: '开发' }, windowC)
  assert.equal(third.action, 'updated', `显式改类型应就地更新，实际 action=${third.action}`)
  assert.equal(third.id, first.id, '改类型应落在同一条')
  assert.equal(third.hits, 3, `hits 应累加到 3：实际 ${third.hits}`)
  assert.equal(third.typeName, '开发')
  assert.equal(visibleRows(agent.dir).length, 1, '三个窗口记同一做法应只留一条')

  // 窗口 D：之后又不给类型 → 继承当前归属「开发」。
  const fourth = agent.record({ intent, action, outcome: 'success' }, windowD)
  assert.equal(fourth.action, 'updated')
  assert.equal(fourth.id, first.id)
  assert.equal(fourth.hits, 4, `hits 应累加到 4：实际 ${fourth.hits}`)
  assert.equal(fourth.typeName, '开发', `应继承最新归属「开发」，实际 ${fourth.typeName}`)

  // 查库：单条、类型「开发」、hits=4；首记窗口的 sessionId 不被改写。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].hits, 4)
  assert.equal(rows[0].typeName, '开发')
  assert.equal(rows[0].sessionId, 'sess-r4-window-a', `落盘 sessionId 应是首记窗口：${rows[0].sessionId}`)
  const devType = typeByName(agent.dir, '开发')
  assert.equal(rows[0].typeId, devType.id)
  const list = agent.type({ action: 'list' })
  assert.equal(Number(list.types.find((type) => type.name === '开发').count), 1, '类型页「开发」应只有 1 条')
  assert.equal(Number(list.types.find((type) => type.name === '未分类').count), 0, '未分类应为 0 条')

  // 窗口 B/D 自己召回也能看到这条（不同 sessionId 不遮）。
  const recalled = agent.recall({ intent, detail: true, limit: 8 }, windowD)
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === first.id))
  assert.ok(hit !== undefined, `窗口 D 应能召回四窗口共同记下的这条（${first.id}）`)
  assert.equal(hit.typeName, '开发')
  console.log(`   · A（带办公）→ B（不带，继承「办公」，hits=2，无未分类提示）→ C（显式「开发」，就地改，hits=3）→ D（不带，继承「开发」，hits=4）；可见 ${rows.length} 条、session=${rows[0].sessionId}（首记窗口未被改写）、类型页 开发=1 / 未分类=0；窗口 D 召回命中，候选类型「${hit.typeName}」`)
})

await check('⑤ 删类型后再记同一做法：不带类型名 → 落未分类且不复活已删类型；带同名 → 重建同名类型、旧条不悬挂', () => {
  const agent = agentOf()
  const typeName = '归档实验'
  const intent = '把迭代报告归档到文档目录'
  const action = '按日期重命名后移动'

  const first = agent.record({ intent, action, outcome: 'success', typeName })
  assert.equal(first.action, 'added')
  assert.equal(first.typeCreated, true, '第一次使用该名字应新建类型')
  const oldTypeId = typeByName(agent.dir, typeName).id
  agent.record({ intent: '把设计稿归档到文档目录', action: '按项目建子目录', outcome: 'success', typeName })
  assert.equal(visibleRows(agent.dir).length, 2)

  // 用户/模型删掉这个类型：经验按设计归「未分类」。
  const deleted = agent.type({ action: 'delete', name: typeName })
  assert.equal(deleted.action, 'delete')
  assert.equal(deleted.deleted, typeName)
  assert.equal(deleted.moved, 2, `删除类型应把 2 条经验归未分类，实际 moved=${deleted.moved}`)
  const afterDelete = readStore(agent.dir)
  assert.ok(!afterDelete.types.some((type) => type.name === typeName), '删除后类型表不该还有同名类型')
  assert.ok(visibleRows(agent.dir).every((row) => row.typeName === '未分类'), '删除后经验应归未分类')

  // 下一轮：模型这轮没给类型（以为删类型不影响）→ 必须落未分类，不能把已删类型「复活」出来。
  const withoutType = agent.record({ intent, action, outcome: 'success' })
  assert.equal(withoutType.action, 'updated', `不带类型重记同一做法应就地更新，实际 action=${withoutType.action}`)
  assert.equal(withoutType.id, first.id)
  assert.equal(withoutType.typeName, '未分类', `不带类型重记应落未分类，实际 ${withoutType.typeName}`)
  assert.ok(String(withoutType.typeWarning || '').includes('本条未分类'), `不带类型重记应给 D1 提示：${JSON.stringify(withoutType.typeWarning)}`)
  assert.equal(withoutType.hits, 2)
  const afterBare = readStore(agent.dir)
  assert.ok(!afterBare.types.some((type) => type.name === typeName), `不带类型重记不该复活已删类型「${typeName}」：${afterBare.types.map((type) => type.name).join('、')}`)
  assert.deepEqual(afterBare.types.map((type) => type.name).sort(), ['未分类'], '此时类型表应只有「未分类」')

  // 再下一轮：用户说「还是归归档实验」→ 带同名重记，类型应重建、旧条挂回去。
  const back = agent.record({ intent, action, outcome: 'success', typeName })
  assert.equal(back.action, 'updated', `带同名重记应就地更新，实际 action=${back.action}`)
  assert.equal(back.id, first.id, '应更新删除前那条同一 intent+action')
  assert.equal(back.typeName, typeName)
  assert.equal(back.hits, 3, `hits 应累加到 3：实际 ${back.hits}`)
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
  const list = agent.type({ action: 'list' })
  assert.equal(Number(list.types.find((type) => type.name === typeName).count), 1, `类型目录应显示重建后的 1 条：${JSON.stringify(list.types.filter((type) => type.name === typeName))}`)
  assert.equal(Number(list.types.find((type) => type.name === '未分类').count), 1)
  console.log(`   · 删前 2 条「${typeName}」（旧类型 id ${oldTypeId}）；delete → moved=${deleted.moved}；不带类型重记 → action=${withoutType.action}、同 id、落「未分类」hits=${withoutType.hits}、类型表未复活该名；带同名重记 → action=${back.action}、同 id、hits=${back.hits}、typeCreated=${String(back.typeCreated)}，类型表恰 1 个「${typeName}」（id ${rebuilt[0].id}）、1 条未分类、0 悬挂`)
})

await check('⑥ 召回被纠正过的条（mark：true）：类型/正文都对，usage marked/markedCount 正常，retrievals 只加一次', () => {
  const agent = agentOf()
  const intent = '给召回面板加一列统计'
  const action = '在表尾插入汇总行'
  const first = agent.record({ intent, action, outcome: 'success', typeName: '开发' })
  const fixed = agent.record({ intent, action, outcome: 'success', typeName: '内容', note: '用户纠正：应归内容' })
  assert.equal(fixed.action, 'updated')
  assert.equal(fixed.id, first.id)
  assert.equal(fixed.hits, 2)

  // 主动提取：mark=true 的召回。
  const recalled = agent.recall({ intent, detail: true, limit: 8, mark: true })
  const candidate = (recalled.candidates || []).find((item) => (item.evidence || []).some((evidence) => evidence.id === fixed.id))
  assert.ok(candidate !== undefined, `应召回被纠正过的条（${fixed.id}）`)
  assert.equal(candidate.typeName, '内容', `候选类型不对：${candidate.typeName}`)
  const evidence = candidate.evidence.find((item) => item.id === fixed.id)
  assert.equal(evidence.typeName, '内容', `证据类型不对：${evidence.typeName}`)
  assert.equal(evidence.intent, intent, '回执正文 intent 应是被纠正后那条的')
  assert.equal(evidence.action, action, '回执正文 action 应是被纠正后那条的')
  assert.ok(String(evidence.note || '').includes('用户纠正'), `回执 note 应保留纠正说明：${evidence.note}`)
  assert.equal(recalled.marked, 1, `mark=true 应标记 1 条：${JSON.stringify(recalled.marked)}`)

  // usage 行：召回回执可解析、hit/ids/chars 正常，marked/markedCount 与 mark 一致。
  const usageRows = readUsage(agent.dir, 1000)
  const markedRow = usageRows.filter((row) => row.tool === 'engram_recall').at(-1)
  assert.ok(markedRow !== undefined, '应有一条 engram_recall usage 行')
  assert.equal(markedRow.hit, true)
  assert.ok(Array.isArray(markedRow.ids) && markedRow.ids.includes(fixed.id), `usage.ids 应含被召回的 id：${JSON.stringify(markedRow.ids)}`)
  assert.equal(typeof markedRow.chars, 'number')
  assert.ok(markedRow.chars > 0, `usage.chars 应 > 0：${markedRow.chars}`)
  assert.equal(typeof markedRow.route, 'string', `usage.route 应是字符串：${JSON.stringify(markedRow.route)}`)
  assert.equal(markedRow.shadow, undefined, `未开 tagShadow 时 usage 行不该有 shadow：${JSON.stringify(markedRow.shadow)}`)
  assert.equal(markedRow.marked, true, 'mark=true 的 usage 行应记 marked=true')
  assert.equal(markedRow.markedCount, 1, `markedCount 应为 1：${markedRow.markedCount}`)
  assert.equal('error' in markedRow, false, '正常召回不该在 usage 行写 error')

  const rawLines = fs.readFileSync(path.join(agent.dir, 'usage.jsonl'), 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '')
  const parsed = rawLines.map((line, index) => {
    try {
      return JSON.parse(line)
    } catch (error) {
      throw new Error(`第 ${index + 1} 行 usage JSON.parse 失败：${String(error && error.message)}｜${line.slice(0, 160)}`)
    }
  })
  assert.equal(parsed.length, usageRows.length, 'readUsage 不应跳过损坏行（行数应与原文一致）')

  // 召回只读：hits 不变；retrievals 只 +1（主动提取一次）。
  const after = rowOf(agent.dir, fixed.id)
  assert.equal(after.hits, 2, `召回后 hits 应仍是 2，实际 ${after.hits}`)
  assert.equal(after.retrievals, 1, `mark 一次后 retrievals 应为 1，实际 ${after.retrievals}`)

  // 第二次召回不 mark：retrievals 不得再涨，usage 行 marked=false / markedCount=0。
  const recalledAgain = agent.recall({ intent, detail: true, limit: 8 })
  assert.equal(recalledAgain.marked, undefined, '不 mark 的召回回执不该带 marked')
  const plainRow = readUsage(agent.dir, 1000).filter((row) => row.tool === 'engram_recall').at(-1)
  assert.equal(plainRow.marked, false, '不 mark 的 usage 行 marked 应为 false')
  assert.equal(plainRow.markedCount, 0, `不 mark 的 usage 行 markedCount 应为 0：${plainRow.markedCount}`)
  assert.equal(plainRow.hit, true)
  assert.equal(rowOf(agent.dir, fixed.id).retrievals, 1, '不 mark 的召回不得累加 retrievals')
  console.log(`   · 纠正后（开发 → 内容，同 id、hits=2）；mark=true 召回：候选类型「${candidate.typeName}」、回执 marked=${recalled.marked}、usage marked=${markedRow.marked}/markedCount=${markedRow.markedCount}、ids=[${markedRow.ids.join(',')}]、route=${markedRow.route}；${parsed.length} 行 usage 全部可解析；retrievals=${after.retrievals}、hits 仍 ${after.hits}；第二次不 mark → retrievals 仍 ${rowOf(agent.dir, fixed.id).retrievals}、usage markedCount=${plainRow.markedCount}`)
})

await check('⑦ 自动记录被簇路由命中 → 用户纠正 → 就地改类型，同做法键索引与分片跟着走，再召回命中新类型', () => {
  const agent = agentOf()
  // 先造一个真实簇：同类型 3 条同做法经验（按既有用例同口径，不写魔法阈值）。
  const seedIntent = '黑盒测试第 1 轮：技能复用回执账本'
  const seedAction = '只走工具入口调用，断言回执三态与 usage 契约'
  for (const index of [1, 2, 3]) {
    agent.record({ intent: `黑盒测试第 ${index} 轮：技能复用回执账本`, action: seedAction, outcome: 'success', typeName: '测试迭代' })
  }
  const seedRow = visibleRows(agent.dir)[0]
  assert.equal(seedRow.hits, 3, '造簇的 3 条应合并成 1 条（hits=3）')
  assert.equal(seedRow.typeName, '测试迭代')

  // 自动记录：意图与簇相近 → 按 autoRouteMinScore（默认 0.08）应归族。
  const args = autoTurn('黑盒测试：技能复用回执账本核对', 'docs/r4-route.md', { sessionId: 'sess-r4-route', turn: 41 })
  const auto = agent.record(args)
  assert.equal(auto.action, 'added')
  assert.ok(auto.routedCluster !== undefined, `自动记录应带 routedCluster：${JSON.stringify(auto).slice(0, 240)}`)
  assert.equal(auto.typeName, '测试迭代', `自动记录应归到簇「测试迭代」，实际 ${auto.typeName}`)
  assert.ok(Number(auto.routedCluster.score) >= 0.08, `路由分数应过默认门槛 0.08：${auto.routedCluster.score}`)
  const autoRow = visibleRows(agent.dir).find((row) => row.id === auto.id)
  assert.equal(autoRow.origin, 'auto', `落盘来源应为 auto：${autoRow.origin}`)
  assert.equal(autoRow.typeName, '测试迭代')

  // 用户说「这条分类错了，是开发的事」→ 模型带 typeName 重记同一 intent+action。
  const fixed = agent.record({ intent: args.intent, action: args.action, outcome: 'success', typeName: '开发', note: '用户纠正：应归开发' })
  assert.equal(fixed.action, 'updated', `纠正自动记录应就地更新，实际 action=${fixed.action}`)
  assert.equal(fixed.id, auto.id, '纠正应落在自动记录那一条上')
  assert.equal(fixed.typeName, '开发')
  assert.equal(fixed.hits, 2, `hits 应累加：实际 ${fixed.hits}`)

  // 索引与分片：同做法键改指「开发」，未分类/旧簇分片里不该再留这条。
  const manifest = readManifest(agent.dir)
  const key = taskKeyOf(args.intent, args.action)
  const devType = typeByName(agent.dir, '开发')
  const testType = typeByName(agent.dir, '测试迭代')
  assert.equal(taskIndexOf(manifest)[key], devType.id, `同做法键索引应换成「开发」${devType.id}：${taskIndexOf(manifest)[key]}`)
  assert.equal(shardHas(agent.dir, manifest, devType.id, auto.id), true, '「开发」分片应能读到被纠正的自动条')
  assert.equal(shardHas(agent.dir, manifest, testType.id, auto.id), false, '「测试迭代」分片不该还留着这条（会读出重复/旧类型条）')
  assert.equal(shardHas(agent.dir, manifest, testType.id, seedRow.id), true, '造簇那条仍应在「测试迭代」分片里')

  // 造簇的那条不受影响；被纠正的自动条再召回应报「开发」。
  assert.equal(rowOf(agent.dir, seedRow.id).hits, 3, '纠正别的条不该改造簇条的 hits')
  assert.equal(rowOf(agent.dir, seedRow.id).typeName, '测试迭代')
  const recalled = agent.recall({ intent: args.intent, detail: true, limit: 8 })
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === fixed.id))
  assert.ok(hit !== undefined, `纠正后的自动条应能被召回（${fixed.id}）`)
  assert.equal(hit.typeName, '开发', `召回候选类型应为「开发」，实际 ${hit.typeName}`)
  console.log(`   · 造簇 1 条（测试迭代，hits=3）；自动记录 ${auto.id} 路由命中「${auto.routedCluster.name}」（score ${auto.routedCluster.score}）→ 用户纠正为「开发」→ action=${fixed.action}、同 id、hits=${fixed.hits}；同做法键索引 → 开发；开发分片收下、测试迭代分片不再含它；造簇条 hits 仍 3；召回候选类型「${hit.typeName}」`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
