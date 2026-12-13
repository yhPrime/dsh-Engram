/**
 * 迭代 0.21.3 · 第 3 轮 · 模拟真实使用（多轮真实剧本，每步查库）
 *
 * 验 0.21.3「主分类口径 + R1/R2 修复」在连续真实回合里的表现
 * （计划书-标签分类与召回治理 v1.2 §0.1 D1~D4 / §14 九项 / §21.1 / §22 / §23）：
 *   ① 用户说「分类错了」：按错类型记一条 → 用户纠正 → 模型补 typeName → 查库单条且类型正确 → 再召回能命中；
 *   ② 先记后补：自动记录落未分类 → 下一轮模型带 typeName 重记 → updated；分片快路径的同做法键索引跟着换类型；
 *   ③ 10 轮手动/自动交错（含 2 次纠正）→ 总条数 / 未分类占比 / 两次纠正是否都就地生效（数字见输出）；
 *   ④ 同一工作区两个窗口（不同 sessionId）先后记同一 intent+action → 合并为一条、hits 累加、类型不被改坏；
 *   ⑤ 删掉某个类型后再带同名重记 → 新建同名类型、旧条不悬挂、就地 updated；
 *   ⑥ 召回被纠正过的条：回执类型与正文都对，usage 行无异常、召回不改 hits/retrievals；
 *   ⑦ （R1 黑盒遗留观察的补测）快路径新建类型时回执是否报 typeCreated。
 *
 * 纪律：行为只经 engram_record / engram_recall / engram_type 的 execute() 观察；除核对外落盘的
 * store（经验行 / 类型表）、manifest 的同做法键索引与 usage.jsonl 外，不 import 内核业务函数。
 * 每个用例独立临时库，互不污染；不 commit/push/install/重启，不改已有测试断言、不删用例。
 *
 * Run: node kernel/tests/iter-0213-r3-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readManifest, readStore, readUsage, taskKeyOf, visibleExperiences } from '../store.js'
import { taskIndexOf } from '../shard-store.js'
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r3-simuse-'))
const visibleRows = (dir) => visibleExperiences(readStore(dir))
const typeByName = (dir, name) => readStore(dir).types.find((type) => type.name === name)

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
    sessionId: options.sessionId === undefined ? 'sess-r3-simuse' : options.sessionId,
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

await check('① 用户说「分类错了」：记录 → 纠正 → 补 typeName → 单条且类型正确 → 再召回命中', () => {
  const agent = agentOf()
  const intent = '把发布流程的回滚步骤补上'
  const action = '先备份再改流程文档'

  // 回合 N：模型按「内容」记了一条（事后看是错的）。
  const first = agent.record({ intent, action, outcome: 'success', typeName: '内容', note: '先按内容记' })
  assert.equal(first.action, 'added')
  assert.equal(first.typeName, '内容')
  assert.equal(visibleRows(agent.dir).length, 1, '回合 N 应只落一条')

  // 回合 N+1：用户说「这条分类错了，是运维的事」→ 模型补 typeName 重记同一 intent+action。
  const fixed = agent.record({ intent, action, outcome: 'success', typeName: '运维', note: '用户纠正：这是运维的事' })
  assert.equal(fixed.action, 'updated', `补 typeName 应就地纠正，实际 action=${fixed.action}`)
  assert.equal(fixed.id, first.id, `纠正应落在同一条：原 ${first.id}，本次 ${fixed.id}`)
  assert.equal(fixed.typeName, '运维')
  assert.equal(fixed.hits, 2, `纠正后 hits 应累加：实际 ${fixed.hits}`)

  // 查库：单条、类型正确、没有留下旧错类型的残条。
  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `纠正后可见条应仍为 1，实际 ${rows.length}：${rows.map((row) => `${row.typeName}｜${row.intent}`).join('；')}`)
  const row = rows[0]
  const opsType = typeByName(agent.dir, '运维')
  assert.ok(opsType !== undefined, '库里应有「运维」类型')
  assert.equal(row.typeId, opsType.id, '落盘 typeId 应指向「运维」')
  assert.equal(row.typeName, '运维')
  assert.ok(String(row.note || '').includes('用户纠正'), `落盘 note 应保留纠正说明：${row.note}`)
  assert.ok(!rows.some((item) => item.typeName === '内容'), '不该留下「内容」旧条')

  // 回合 N+2：同一件事再召回，应命中这条且回执类型已是纠正后的。
  const recalled = agent.recall({ intent, detail: true, limit: 8 })
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === fixed.id))
  assert.ok(hit !== undefined, `纠正后的条应能被召回（${fixed.id}）`)
  assert.equal(hit.typeName, '运维', `召回回执类型不对：${hit.typeName}`)
  const evidence = hit.evidence.find((item) => item.id === fixed.id)
  assert.equal(evidence.typeName, '运维')
  assert.equal(evidence.intent, intent)
  assert.equal(evidence.action, action)
  assert.equal(visibleRows(agent.dir).find((item) => item.id === fixed.id).hits, 2, '召回不该改 hits')
  console.log(`   · 回合 N：按「内容」记 ${first.id}；回合 N+1：用户纠正后补 typeName=运维 → action=${fixed.action}、同 id、类型「${fixed.typeName}」、hits=${fixed.hits}、可见 ${rows.length} 条；回合 N+2：召回命中，回执类型「${hit.typeName}」`)
})

await check('② 先记后补：自动记录落未分类 → 下一轮带 typeName 重记 → updated，同做法键索引跟着换类型', () => {
  const agent = agentOf()
  const args = autoTurn('整理桌面的截图文件到归档目录', 'docs/shots-先记后补.png', { turn: 9 })

  // 回合 N：自动记录（模型没参与）——没有同族可路由，落未分类 + pending。
  const auto = agent.record(args)
  assert.equal(auto.action, 'added')
  assert.equal(auto.typeName, '未分类', `自动记录应落未分类：${JSON.stringify(auto).slice(0, 200)}`)
  assert.equal(auto.routedCluster, undefined)
  assert.equal(auto.typeWarning, undefined, `自动未分类回执不该冒充「补一次 typeName」：${JSON.stringify(auto.typeWarning)}`)
  assert.equal(auto.verdict, 'pending')
  const before = visibleRows(agent.dir)
  assert.equal(before.length, 1)
  assert.equal(before[0].origin, 'auto', `落盘来源应为 auto：${before[0].origin}`)

  // 快路径定位旧条的前提：同做法键索引必须指向旧条所在类型（未分类）。
  const key = taskKeyOf(args.intent, args.action)
  assert.equal(taskIndexOf(readManifest(agent.dir))[key], 'ty_other', `同做法键索引应指向旧条类型 ty_other：${taskIndexOf(readManifest(agent.dir))[key]}`)

  // 回合 N+1：下一轮模型带 typeName 重记同一 intent+action。
  const fixed = agent.record({ intent: args.intent, action: args.action, outcome: 'success', typeName: '办公' })
  assert.equal(fixed.action, 'updated', `补 typeName 应就地更新，实际 action=${fixed.action}`)
  assert.equal(fixed.id, auto.id, '应更新自动记录那一条')
  assert.equal(fixed.typeName, '办公')
  assert.equal(fixed.hits, 2, `hits 应累加：实际 ${fixed.hits}`)

  const after = visibleRows(agent.dir)
  assert.equal(after.length, 1, `补类型后应仍是一条，实际 ${after.length}`)
  assert.equal(after[0].typeName, '办公')
  assert.equal(after[0].verdict, 'decided', '手工补的类型应把 pending 结掉')
  assert.equal(taskIndexOf(readManifest(agent.dir))[key], after[0].typeId, `补类型后索引应指向新类型 ${after[0].typeId}：${taskIndexOf(readManifest(agent.dir))[key]}`)
  console.log(`   · 回合 N：自动记录落「未分类」${auto.id}（pending）；回合 N+1：带 typeName=办公 重记 → action=${fixed.action}、同 id、hits=${fixed.hits}；同做法键索引 ${key.slice(0, 8)}… 从 ty_other 换成「办公」类型`)
})

await check('③ 10 轮手动/自动交错（含 2 次纠正）：总条数、未分类占比、纠正全部就地生效', () => {
  const agent = agentOf()
  // correctionOf：这一轮纠正第 N 轮（从 1 起）那条的同一 intent+action。
  const plan = [
    { kind: 'manual', intent: '给控制台加一列导出按钮', action: '改表格列定义', typeName: '开发' },
    { kind: 'auto', intent: '整理桌面的截图文件', file: 'docs/r3-a.png' },
    { kind: 'manual', intent: '把会议纪要排版成正式文档', action: '统一标题层级与字号' },
    { kind: 'manual', intent: '把会议纪要排版成正式文档', action: '统一标题层级与字号', typeName: '内容', correctionOf: 3 },
    { kind: 'auto', intent: '规划下个月的排期表', file: 'docs/r3-b.md' },
    { kind: 'manual', intent: '清理旧日志目录', action: '按大小排序后归档', typeName: '运维' },
    { kind: 'manual', intent: '清理旧日志目录', action: '按大小排序后归档', typeName: '系统', correctionOf: 6 },
    { kind: 'manual', intent: '给控制台加导出按钮并补说明', action: '改列定义并补文档', typeName: '开发' },
    { kind: 'auto', intent: '写一封给合作方的周报邮件', file: 'docs/r3-c.md' },
    { kind: 'manual', intent: '对比两份离线包的体积差异', action: '逐项列出差异' },
  ]
  const receipts = plan.map((round, index) => {
    if (round.kind === 'auto') return agent.record(autoTurn(round.intent, round.file, { turn: 20 + index }))
    return agent.record({
      intent: round.intent,
      action: round.action,
      outcome: 'success',
      ...(round.typeName === undefined ? {} : { typeName: round.typeName }),
    })
  })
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
  const autoUnclassified = autoRows.filter((row) => row.typeName === '未分类')
  const manualUnclassified = manualRows.filter((row) => row.typeName === '未分类')
  const ratio = unclassified.length / rows.length
  assert.equal(autoRows.length, 3, `剧本应含 3 轮自动记录，实际落盘 ${autoRows.length}`)
  assert.equal(manualRows.length, 5, `剧本应含 5 条手动经验，实际 ${manualRows.length}`)
  assert.equal(autoUnclassified.length, 3, `无同族的自动记录应全落未分类：${autoUnclassified.length}/3`)
  assert.equal(manualUnclassified.length, 1, `手动未分类应只剩第 10 轮那 1 条：${manualUnclassified.length}`)
  assert.equal(unclassified.length, 4)
  assert.equal(ratio, 0.5, `未分类占比应为 50%，实际 ${(ratio * 100).toFixed(1)}%`)
  // D3 回执口径：自动未分类不冒充「补一次 typeName」；手动未分类（第 10 轮）仍该给 D1 提示。
  const autoReceipts = receipts.filter((_receipt, index) => plan[index].kind === 'auto')
  assert.equal(autoReceipts.length, 3)
  assert.ok(autoReceipts.every((receipt) => receipt.typeName === '未分类'), '无同族的自动记录应全落未分类')
  assert.ok(
    autoReceipts.every((receipt) => !String(receipt.typeWarning || '').includes('能分就再补一次')),
    `自动未分类回执不该教模型补 typeName：${autoReceipts.map((receipt) => JSON.stringify(receipt.typeWarning)).join(' / ')}`,
  )
  const manualBare = receipts[9]
  assert.ok(String(manualBare.typeWarning || '').includes('本条未分类'), `手动未分类仍应给 D1 提示：${JSON.stringify(manualBare.typeWarning)}`)

  // 纠正后的任务各只剩一条、类型对，旧类型没有残条。
  const corrected = [
    { intent: '把会议纪要排版成正式文档', typeName: '内容' },
    { intent: '清理旧日志目录', typeName: '系统' },
  ]
  for (const item of corrected) {
    const matched = rows.filter((row) => row.intent === item.intent)
    assert.equal(matched.length, 1, `纠正后的任务应只剩一条：${item.intent} → ${matched.length}`)
    assert.equal(matched[0].typeName, item.typeName)
    assert.equal(matched[0].hits, 2)
  }
  assert.ok(!rows.some((row) => row.typeName === '运维'), '被纠正掉的「运维」不该还留在可见条上')
  console.log(`   · 10 轮（自动 3 / 手动 7，含 2 次纠正）→ 可见 ${rows.length} 条；未分类 ${unclassified.length}/${rows.length}（${(ratio * 100).toFixed(0)}%）＝自动 ${autoUnclassified.length}/3 + 手动 ${manualUnclassified.length}/5；两次纠正均 updated、同 id、hits=2（2/2 就地生效，未新增条）`)
})

await check('④ 同一工作区两个窗口（不同 sessionId）先后记同一 intent+action：合并为一条、hits=2、类型不变', () => {
  const agent = agentOf()
  const intent = '整理知识库的目录结构'
  const action = '按主题建两级目录'
  const windowA = windowOf('sess-r3-window-a')
  const windowB = windowOf('sess-r3-window-b')

  const first = agent.record({ intent, action, outcome: 'success', typeName: '办公' }, windowA)
  assert.equal(first.action, 'added')
  assert.equal(visibleRows(agent.dir).length, 1)

  // 另一个窗口（同工作区、不同 sessionId）做了同一件事。
  const second = agent.record({ intent, action, outcome: 'success', typeName: '办公' }, windowB)
  assert.equal(second.action, 'updated', `同做法应合并，实际 action=${second.action}`)
  assert.equal(second.id, first.id, '两个窗口应落到同一条经验')
  assert.equal(second.hits, 2, `hits 应累加：实际 ${second.hits}`)
  assert.equal(second.typeName, '办公')

  const rows = visibleRows(agent.dir)
  assert.equal(rows.length, 1, `两个窗口记同一做法应只留一条，实际 ${rows.length}`)
  assert.equal(rows[0].hits, 2)
  assert.equal(rows[0].typeName, '办公')
  assert.equal(typeByName(agent.dir, '办公') !== undefined, true, '类型表应仍有「办公」')

  // 窗口 B 自己召回也能看到这条（不因 sessionId 不同被遮住）。
  const recalled = agent.recall({ intent, detail: true, limit: 8 }, windowB)
  const hit = (recalled.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === first.id))
  assert.ok(hit !== undefined, `窗口 B 应能召回两个窗口共同记下的这条（${first.id}）`)
  assert.equal(hit.typeName, '办公')
  console.log(`   · 窗口 A（sess-r3-window-a）记 ${first.id}；窗口 B（sess-r3-window-b）同 intent+action 再记 → action=${second.action}、同 id、hits=${second.hits}、可见 ${rows.length} 条、类型「${rows[0].typeName}」、落盘 session=${rows[0].sessionId}（首记窗口，未被改写）；窗口 B 召回命中`)
})

await check('⑤ 删掉类型后再带同名重记：新建同名类型、旧条不悬挂、就地 updated', () => {
  const agent = agentOf()
  const typeName = '归档实验'
  const intent = '把迭代报告归档到文档目录'
  const action = '按日期重命名后移动'

  const first = agent.record({ intent, action, outcome: 'success', typeName })
  assert.equal(first.action, 'added')
  assert.equal(first.typeCreated, true, '第一次使用该名字应新建类型')
  agent.record({ intent: '把设计稿归档到文档目录', action: '按项目建子目录', outcome: 'success', typeName })
  const beforeDelete = visibleRows(agent.dir)
  assert.equal(beforeDelete.length, 2)
  assert.ok(beforeDelete.every((row) => row.typeName === typeName))

  // 用户/模型删掉这个类型：经验按设计归「未分类」。
  const deleted = agent.type({ action: 'delete', name: typeName })
  assert.equal(deleted.action, 'delete')
  assert.equal(deleted.deleted, typeName)
  assert.equal(deleted.moved, 2, `删除类型应把 2 条经验归未分类，实际 moved=${deleted.moved}`)
  const afterDelete = readStore(agent.dir)
  assert.ok(!afterDelete.types.some((type) => type.name === typeName), '删除后类型表不该还有同名类型')
  const movedRows = visibleRows(agent.dir)
  assert.equal(movedRows.length, 2)
  assert.ok(movedRows.every((row) => row.typeName === '未分类'), `删除后经验应归未分类：${movedRows.map((row) => row.typeName).join('、')}`)
  assert.ok(movedRows.every((row) => afterDelete.types.some((type) => type.id === row.typeId)), '删除后不该有悬挂 typeId')

  // 下一轮模型按习惯带同名 typeName 重记同一条：类型应被重建，旧条就地挂回去。
  const back = agent.record({ intent, action, outcome: 'success', typeName })
  assert.equal(back.action, 'updated', `带同名重记应就地更新，实际 action=${back.action}`)
  assert.equal(back.id, first.id, '应更新删除前那条同一 intent+action')
  assert.equal(back.typeName, typeName)
  assert.equal(back.hits, 2, `hits 应累加：实际 ${back.hits}`)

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
  assert.ok(list.types.some((type) => type.name === typeName && type.count === 1), `类型目录应显示重建后的 1 条：${JSON.stringify(list.types.filter((type) => type.name === typeName))}`)
  console.log(`   · 删除前 2 条「${typeName}」；delete → moved=${deleted.moved}、两行归未分类且无悬挂；带同名重记 → action=${back.action}、同 id、hits=${back.hits}、类型表恰 1 个「${typeName}」（count 1）；回执 typeCreated=${String(back.typeCreated)}（快路径回执口径见 ⑦）`)
})

await check('⑥ 召回被纠正过的条：回执类型/正文都对，usage 行无异常且无副作用', () => {
  const agent = agentOf()
  const intent = '给召回面板加一列统计'
  const action = '在表尾插入汇总行'
  const first = agent.record({ intent, action, outcome: 'success', typeName: '开发' })
  const fixed = agent.record({ intent, action, outcome: 'success', typeName: '内容', note: '用户纠正：应归内容' })
  assert.equal(fixed.action, 'updated')
  assert.equal(fixed.id, first.id)

  const recalled = agent.recall({ intent, detail: true, limit: 8 })
  const candidate = (recalled.candidates || []).find((item) => (item.evidence || []).some((evidence) => evidence.id === fixed.id))
  assert.ok(candidate !== undefined, `应召回被纠正过的条（${fixed.id}）`)
  assert.equal(candidate.typeName, '内容', `候选类型不对：${candidate.typeName}`)
  const evidence = candidate.evidence.find((item) => item.id === fixed.id)
  assert.equal(evidence.typeName, '内容', `证据类型不对：${evidence.typeName}`)
  assert.equal(evidence.intent, intent, '回执正文 intent 应是被纠正后那条的')
  assert.equal(evidence.action, action, '回执正文 action 应是被纠正后那条的')
  assert.ok(String(evidence.note || '').includes('用户纠正'), `回执 note 应保留纠正说明：${evidence.note}`)

  // usage 行：字段完整可解析，无损坏行，shadow 关闭时不出现，且召回不记主动提取。
  const usageRows = readUsage(agent.dir, 1000)
  const recallRow = usageRows.filter((row) => row.tool === 'engram_recall').at(-1)
  assert.ok(recallRow !== undefined, '应有一条 engram_recall usage 行')
  assert.equal(recallRow.hit, true)
  assert.ok(Array.isArray(recallRow.ids) && recallRow.ids.includes(fixed.id), `usage.ids 应含被召回的 id：${JSON.stringify(recallRow.ids)}`)
  assert.equal(typeof recallRow.chars, 'number')
  assert.ok(recallRow.chars > 0, `usage.chars 应 > 0：${recallRow.chars}`)
  assert.equal(typeof recallRow.route, 'string', `usage.route 应是字符串：${JSON.stringify(recallRow.route)}`)
  assert.equal(recallRow.shadow, undefined, `未开 tagShadow 时 usage 行不该有 shadow：${JSON.stringify(recallRow.shadow)}`)
  assert.equal(recallRow.marked, false)
  assert.equal(recallRow.markedCount, 0)
  assert.equal('error' in recallRow, false, '正常召回不该在 usage 行写 error')

  const rawLines = fs.readFileSync(path.join(agent.dir, 'usage.jsonl'), 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '')
  const parsed = rawLines.map((line, index) => {
    try {
      return JSON.parse(line)
    } catch (error) {
      throw new Error(`第 ${index + 1} 行 usage JSON.parse 失败：${String(error && error.message)}｜${line.slice(0, 160)}`)
    }
  })
  assert.equal(parsed.length, usageRows.length, 'readUsage 不应跳过损坏行（行数应与原文一致）')

  // 召回只读：hits 不变、没有主动提取计数。
  const after = visibleRows(agent.dir).find((row) => row.id === fixed.id)
  assert.equal(after.hits, 2, `召回后 hits 应仍是 2，实际 ${after.hits}`)
  assert.equal(after.retrievals, undefined, `未 mark 时不该记 retrievals：${after.retrievals}`)
  console.log(`   · 纠正后（开发 → 内容，同 id、hits=2）召回：候选类型「${candidate.typeName}」、证据 note 含「用户纠正」；usage 行 hit=${recallRow.hit}、ids=[${recallRow.ids.join(',')}]、chars=${recallRow.chars}、route=${recallRow.route}、shadow=${String(recallRow.shadow)}，${parsed.length} 行 usage 全部可解析；hits 仍 ${after.hits}、retrievals=${String(after.retrievals)}`)
})

await check('⑦ 快路径新建类型：类型实际建成时回执也应报 typeCreated（R1 黑盒遗留观察补测）', () => {
  const agent = agentOf()
  // 慢路径对照：全新库第一条建类型 → 回执报 typeCreated。
  const slow = agent.record({ intent: '慢路径建类型：给发布脚本补版本号', action: '改脚本后跑一次', outcome: 'success', typeName: '甲类型' })
  assert.equal(slow.action, 'added')
  assert.equal(slow.typeCreated, true, `慢路径首条应报 typeCreated=true：${JSON.stringify(slow).slice(0, 200)}`)
  assert.ok(typeByName(agent.dir, '甲类型') !== undefined, '慢路径应把「甲类型」建出来')

  // 快路径：manifest 已存在（同做法键索引也有），第二条换一个新类型名 → 类型仍会新建。
  const fast = agent.record({ intent: '快路径建类型：整理下载目录里的安装包', action: '按系统分子目录归档', outcome: 'success', typeName: '乙类型' })
  assert.equal(fast.action, 'added')
  assert.equal(fast.typeName, '乙类型')
  assert.ok(typeByName(agent.dir, '乙类型') !== undefined, '快路径应把「乙类型」建出来（类型表里要有）')
  assert.equal(
    fast.typeCreated,
    true,
    `快路径新建类型时回执应报 typeCreated=true，实际 ${String(fast.typeCreated)}：类型已建成（类型表有「乙类型」），回执却漏报`,
  )
  console.log(`   · 慢路径建「甲类型」：typeCreated=${String(slow.typeCreated)}；快路径建「乙类型」：类型表有=是、回执 typeCreated=${String(fast.typeCreated)}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
