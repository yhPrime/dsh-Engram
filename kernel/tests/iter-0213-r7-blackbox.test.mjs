/**
 * 迭代 0.21.3 · 第 7 轮 · 黑盒（只走 exp_record / exp_recall / exp_type 工具入口）
 *
 * 验的是 0.21.3「主分类口径 + R1~R5 修复」在**用户可见语义**上的自洽：
 * 计划书-标签分类与召回治理 v1.2 §0.1（D1~D4 定稿）、§14（九项定案）、§21、§22、§23、§24。
 *
 * 本轮角度（任务书要求 ①~⑦ 覆盖，可增不可减；⑧ 为「快/慢路径回执一致」补角）：
 * ① 自动记录不该改手动条：手动记（未分类，pending）→ 自动记录同 intent+action →
 *    自动条 added、行数 +1、手动条业务字段原样；自动条真的归了具体类型（不是未分类）。
 * ② 纠正闭环再验：未分类 → 补 typeName → updated、id 不变、hits=2、库里 1 条。
 * ③ 回执自洽：旧条已归属、这次不给类型 → typeName 与库里一致、**无**「本条未分类」提示。
 * ④ typeCreated：同一库首条（无 manifest → 慢路径）与第二条新类型（有 manifest → 快路径）
 *    都报 true；已存在类型报 undefined（快/慢两条入口口径一致）。
 * ⑤ 控制字符-only intent：落库后按原意图 exp_recall 召回不到（只进 recent/pending），
 *    exp_type list 的统计确实被它影响（未分类 count 含这行）——§24 已列为已知局限，本用例钉现状。
 * ⑥ 500 码点含 emoji 的 intent 记两次（同做法）→ 合并 1 条、hits=2、库里 intent 原样不丢；
 *    溢出 1 码点时按码点截断到 500 且不劈代理项（R5 缺陷 7 的回归点）。
 * ⑦ usage 行：record/recall 逐行 JSON.parse、字段类型正确、ids 与回执一致、无坏行被静默跳过。
 * ⑧ 回执不得自相矛盾（R4 缺陷 5）：同一回执既不报 decided 又把该条列进 pending；慢路径（模拟老库）
 *    与快路径各验一次，且 pending 里另有待判定条（证明快照窗口非空、过滤不是空断言）。
 *
 * 黑盒纪律：行为只经工具 execute() 观察；落盘只读 store（类型表 / 经验行）、manifest（分片入口）
 * 与 usage.jsonl 做断言，不 import / 不直接调用 upsertExperience、taskKeyOf、resolveTypeForRecord
 * 这类内核内部函数。文案判据从计划书正文取，不复制「我以为的」。
 *
 * Run: node kernel/tests/iter-0213-r7-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildTools } from '../tools.js'
import { readStore, readUsage, visibleExperiences, USAGE_FILE_NAME } from '../store.js'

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

const newDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r7-${tag}-`))
const toolsIn = (dir, config = {}) => buildTools(defineTool, { dataDir: dir, ...config })
const toolIn = (tools, name) => tools.find((tool) => tool.name === name)
const rowsOf = (dir) => visibleExperiences(readStore(dir))
const typeNamesOf = (dir) => readStore(dir).types.map((type) => type.name)
const typeIdOf = (dir, name) => {
  const type = readStore(dir).types.find((entry) => entry.name === name)
  return type === undefined ? '' : type.id
}
const rowDetail = (rows) => rows.map((row) => `${row.id}:${row.typeName}:hits=${row.hits}:v=${row.verdict}`).join(' | ')
const manifestOf = (dir) => {
  const file = path.join(dir, 'manifest.json')
  if (!fs.existsSync(file)) return null
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
/** 手动条「原样」的判据：业务字段逐一比对（pending 提醒计数是回执机制的写，不算改写业务）。 */
const BUSINESS_FIELDS = ['id', 'intent', 'action', 'typeName', 'typeId', 'hits', 'verdict', 'outcome', 'G']
const pickBusiness = (row) => Object.fromEntries(BUSINESS_FIELDS.map((field) => [field, row === undefined ? undefined : row[field]]))
const rawUsageLines = (dir) => {
  const file = path.join(dir, USAGE_FILE_NAME)
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}
const pendingIdsOf = (receipt) => (Array.isArray(receipt.pending) ? receipt.pending : []).map((item) => item && item.id)

// §0.1 D1 定稿的「缺省回执」原文从计划书取；`typeName` 的反引号是 Markdown 装饰，去掉再比。
const PLAN_PATH = fileURLToPath(new URL('../../docs/计划书/计划书-标签分类与召回治理-2026-11-14.md', import.meta.url))
const planText = fs.readFileSync(PLAN_PATH, 'utf8')
const hintLine = planText.split(/\r?\n/).find((line) => line.includes('缺省回执（未命中类型时）'))
const hintMatch = /「([^」]+)」/.exec(hintLine || '')
const D1_WARNING = (hintMatch === null ? '' : hintMatch[1]).replace(/`/g, '').trim()

console.log('计划书 §0.1 定稿缺省回执：')
console.log(`  「${D1_WARNING}」`)
console.log('')

// ① 自动记录（origin=auto）不给类型 → 引擎归族；归族结果不许吞掉/改写同一 intent+action 的手动条。
// 手动条故意不给 outcome（pending），让自动记录的快路径经 manifest.pending 把它载入内存——
// 这样 upsert 真的「看得见」手动条，`typeFromRoute` 仍不许跨类型改写它（R3 缺陷 3 的回归点）。
await check('① 自动记录不改手动条：手动未分类 + 自动同 intent+action → added、行数 +1、手动条原样', () => {
  const dir = newDir('auto-never-touch-manual')
  const tools = toolsIn(dir, { autoRouteMinScore: 0.03 })
  const record = toolIn(tools, 'exp_record')
  const seedIntent = 'R7 归档核对：把经验柜对齐'
  for (const index of [1, 2, 3]) {
    const seed = record.execute({ intent: seedIntent, action: '只走工具入口核对归档', outcome: 'success', typeName: '工作台整理', context: ['代码', '校验'], taskId: `r7-seed-${index}` })
    assert.equal(seed.typeName, '工作台整理', `种子第 ${index} 条应落「工作台整理」，实际 ${seed.typeName}（warning=${seed.typeWarning}）`)
    assert.equal(seed.hits, 1, `种子第 ${index} 条应是独立一行（hits=1），实际 ${seed.hits}`)
    if (index === 1) assert.equal(seed.typeCreated, true, '第一条种子应把「工作台整理」建出来')
    else assert.equal(seed.typeCreated, undefined, `第 ${index} 条种子复用了已有类型，不该报 typeCreated：${seed.typeCreated}`)
  }

  const manualAction = '自动记录不许改写手动条'
  const manual = record.execute({ intent: seedIntent, action: manualAction })
  assert.equal(manual.action, 'added', `手动条应新增，实际 ${manual.action}`)
  assert.equal(manual.typeName, '未分类', `手动不给类型应落未分类，实际 ${manual.typeName}`)
  assert.equal(manual.typeWarning, D1_WARNING, `手动未分类应给 §0.1 D1 定稿提示：${JSON.stringify(manual.typeWarning)}`)
  assert.equal(manual.routedCluster, undefined, `手动记录不该归族：${JSON.stringify(manual.routedCluster)}`)
  const before = rowsOf(dir)
  const manualBefore = before.find((row) => row.id === manual.id)
  assert.ok(manualBefore !== undefined, '手动条应已落盘')

  const auto = record.execute({ intent: seedIntent, action: manualAction, origin: 'auto' })
  // 前置：自动记录必须真的归了具体类型（否则「不误合并」是空断言）。
  assert.ok(auto.routedCluster !== undefined, `前置：自动记录应归族并带 routedCluster，实际 ${JSON.stringify(auto)}`)
  assert.notEqual(auto.typeName, '未分类', `前置：自动记录应归到具体类型，实际 ${auto.typeName}`)
  assert.equal(auto.routedCluster.name, '工作台整理', `前置：路由簇名应是「工作台整理」：${JSON.stringify(auto.routedCluster)}`)
  assert.equal(auto.typeName, auto.routedCluster.name, `回执类型应是路由簇名：typeName=${auto.typeName}、route=${auto.routedCluster.name}`)
  assert.equal(auto.typeWarning, undefined, `自动记录已归族，不该冒「本条未分类」：${JSON.stringify(auto.typeWarning)}`)
  assert.equal(auto.typeCreated, undefined, `路由类型已存在，不该报新建：${auto.typeCreated}`)
  // 前置（回归点非空）：手动条是 pending，自动记录的快路径会按 manifest.pending 把 ty_other 分片载入内存；
  // 回执 pending 里能看到手动条，说明 upsert 确实「看得见」它——`typeFromRoute` 保护才有意义。
  assert.ok(pendingIdsOf(auto).includes(manual.id), `前置：自动记录回执的 pending 应包含手动条（证明快路径载入了 ty_other 分片）：${JSON.stringify(auto.pending)}`)

  const after = rowsOf(dir)
  const manualAfter = after.find((row) => row.id === manual.id)
  const autoAfter = after.find((row) => row.id === auto.id)
  const problems = []
  if (auto.action !== 'added') problems.push(`自动记录应新增、不得改手动条，实际 action=${auto.action}`)
  if (auto.id === manual.id) problems.push('自动记录复用了手动条 id：两者应是不同两行')
  if (after.length !== before.length + 1) problems.push(`应比自动记录前多 1 条：前 ${before.length}、后 ${after.length}`)
  if (manualAfter === undefined) problems.push('手动条在自动记录后消失了')
  if (autoAfter === undefined) problems.push('自动记录那条没有落盘')
  assert.deepEqual(problems, [], `自动记录归族后误合并/改写（auto=${auto.id}/${auto.typeName}/${auto.action}，manual=${manual.id}/${manualAfter && manualAfter.typeName}/hits=${manualAfter && manualAfter.hits}）：\n       - ${problems.join('\n       - ')}\n       库内可见行=[${rowDetail(after)}]`)
  assert.equal(auto.count, after.length, `回执 count 应与库内可见行数一致：count=${auto.count}、库内=${after.length}`)

  assert.deepEqual(pickBusiness(manualAfter), pickBusiness(manualBefore), `手动条业务字段被改写：前 ${JSON.stringify(pickBusiness(manualBefore))}、后 ${JSON.stringify(pickBusiness(manualAfter))}`)
  assert.equal(manualAfter.typeName, '未分类', `手动条类型被改写：${manualAfter.typeName}`)
  assert.equal(manualAfter.typeId, 'ty_other', `手动条 typeId 应仍是 ty_other，实际 ${manualAfter.typeId}`)
  assert.equal(manualAfter.hits, 1, `手动条 hits 被改写：${manualAfter.hits}`)
  assert.equal(manualAfter.verdict, 'pending', `手动条判定被改写：${manualAfter.verdict}`)
  assert.equal(autoAfter.typeName, auto.routedCluster.name, `自动条落盘类型不是路由簇名：row=${autoAfter.typeName}、route=${auto.routedCluster.name}`)
  assert.equal(autoAfter.typeId, auto.routedCluster.clusterId, `自动条落盘 typeId 不是路由簇 id：row=${autoAfter.typeId}、route=${auto.routedCluster.clusterId}`)
  assert.equal(autoAfter.typeId, typeIdOf(dir, '工作台整理'), `自动条 typeId 应是「工作台整理」：row=${autoAfter.typeId}、类型表=${typeIdOf(dir, '工作台整理')}`)
})

// ② 纠正闭环再验：未分类 → 补正确 typeName 重记同一 intent+action。
// 验收：updated、id 不变、hits=2、类型改对、旧提示消失、库里仍 1 条、类型只建一个。
await check('② 纠正闭环再验：未分类 → 补 typeName → updated + id 不变 + hits=2 + 库内 1 条', () => {
  const dir = newDir('correction-loop')
  const record = toolIn(toolsIn(dir), 'exp_record')
  const intent = 'R7 闭环再验：把一条未分类的归档经验补到验收·判据'
  const action = '先不给类型记录，再照回执补「验收·判据」重记同一做法'

  const first = record.execute({ intent, action, outcome: 'success' })
  assert.equal(first.action, 'added', `首条应是新增，实际 ${first.action}`)
  assert.equal(first.typeName, '未分类', `首条应未分类，实际 ${first.typeName}`)
  assert.equal(first.typeWarning, D1_WARNING, `首条应给 §0.1 D1 定稿提示：${JSON.stringify(first.typeWarning)}`)
  assert.equal(first.routedCluster, undefined, `手动记录不该带 routedCluster：${JSON.stringify(first.routedCluster)}`)

  const second = record.execute({ intent, action, outcome: 'success', typeName: '验收·判据' })
  assert.equal(second.action, 'updated', `补 typeName 应就地更新（旧 id=${first.id}），实际 action=${second.action}、id=${second.id}`)
  assert.equal(second.id, first.id, `应更新同一条：首条 ${first.id}，本次 ${second.id}`)
  assert.equal(second.hits, 2, `就地更新应累加 hits=2，实际 ${second.hits}`)
  assert.equal(second.typeName, '验收·判据', `类型应改对，实际 ${second.typeName}`)
  assert.equal(second.typeWarning, undefined, `补上类型后不该再提示未分类：${second.typeWarning}`)
  assert.equal(second.typeCreated, true, `补上的「验收·判据」是新类型，应回执 typeCreated=true，实际 ${second.typeCreated}`)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 1, `闭环后应仍是一条经验，实际 ${rows.length} 条：${rowDetail(rows)}`)
  assert.equal(rows[0].id, first.id, `留下的必须是原来那条：期望 ${first.id}，实际 ${rows[0].id}`)
  assert.equal(rows[0].typeName, '验收·判据', `唯一那条应挂到「验收·判据」，实际 ${rows[0].typeName}`)
  assert.equal(rows[0].typeId, typeIdOf(dir, '验收·判据'), `落盘 typeId 应是「验收·判据」的：期望 ${typeIdOf(dir, '验收·判据')}，实际 ${rows[0].typeId}`)
  assert.equal(rows[0].hits, 2, `落盘 hits 也应是 2，实际 ${rows[0].hits}`)
  assert.equal(rows[0].intent, intent, '纠正不该改写意图正文')
  assert.equal(typeNamesOf(dir).filter((name) => name === '验收·判据').length, 1, `「验收·判据」类型只该建一个：${typeNamesOf(dir).join('、')}`)
})

// ③ 回执自洽：旧条已归属、这次不给类型 → 回执 typeName 与库里一致，且**不应**出现「本条未分类」。
// R3 缺陷 1 的回归点：继承分支必须返回 reason='inherited'，不能把落库的旧类型报成未分类。
await check('③ 回执自洽：旧条已归属、这次不给类型 → typeName 与库里一致 + 无「本条未分类」提示', () => {
  const dir = newDir('inherited-receipt')
  const record = toolIn(toolsIn(dir), 'exp_record')
  const intent = 'R7 回执自洽：已归属的旧条不带类型重记'
  const action = '先带「网络·心跳」记，再不带类型重记同一做法'

  const first = record.execute({ intent, action, outcome: 'success', typeName: '网络·心跳' })
  assert.equal(first.action, 'added', `首条应是新增，实际 ${first.action}`)
  assert.equal(first.typeName, '网络·心跳', `首条应落「网络·心跳」，实际 ${first.typeName}`)
  assert.equal(first.typeCreated, true, '首条应把「网络·心跳」建出来（前置：旧条确实已归属）')

  const second = record.execute({ intent, action, outcome: 'success' })
  assert.equal(second.action, 'updated', `不带类型重记应就地更新，实际 ${second.action}`)
  assert.equal(second.id, first.id, `应更新同一条：首条 ${first.id}，本次 ${second.id}`)
  assert.equal(second.hits, 2, `hits 应累加到 2，实际 ${second.hits}`)
  assert.equal(second.typeCreated, undefined, `继承已有类型不该报新建：${second.typeCreated}`)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 1, `应仍只有 1 条，实际 ${rows.length} 条：${rowDetail(rows)}`)
  assert.equal(rows[0].typeName, '网络·心跳', `落盘类型应保持「网络·心跳」，实际 ${rows[0].typeName}`)
  assert.equal(second.typeName, rows[0].typeName, `回执类型必须与库里一致：回执 ${second.typeName}、库里 ${rows[0].typeName}`)
  assert.equal(second.typeName, '网络·心跳', `回执类型应是继承来的「网络·心跳」，实际 ${second.typeName}`)
  assert.equal(second.typeWarning, undefined, `继承到归属后不该再给未分类提示：${JSON.stringify(second.typeWarning)}`)
  assert.ok(!JSON.stringify(second).includes('本条未分类'), `回执里不该出现「本条未分类」：${JSON.stringify(second)}`)
  assert.equal(second.typeName, '网络·心跳', '继承来的类型不得被回执说成未分类（R3 缺陷 1）')
})

// ④ 类型新建回执：同一库首条（无 manifest → 慢路径）与第二条新类型（有 manifest/taskIndex → 快路径）
// 都必须报 typeCreated=true；用已存在类型必须报 undefined（快/慢两条入口回执一致，R3 缺陷 2 的回归点）。
await check('④ typeCreated：首条慢路径 true、第二条新类型快路径 true、已存在类型 undefined', () => {
  const dir = newDir('type-created')
  const record = toolIn(toolsIn(dir), 'exp_record')

  assert.equal(manifestOf(dir), null, '前置：全新库不应有 manifest（首条必走慢路径）')
  const slow = record.execute({ intent: 'R7 类型新建：首条走慢路径', action: '首次建「证据归档」', outcome: 'success', typeName: '证据归档' })
  assert.equal(slow.action, 'added', `首条应新增，实际 ${slow.action}`)
  assert.equal(slow.typeName, '证据归档', `首条应落「证据归档」，实际 ${slow.typeName}`)
  assert.equal(slow.typeCreated, true, `首条（慢路径）新建类型应回执 typeCreated=true，实际 ${slow.typeCreated}`)
  // 前置（快路径条件）：首条落盘后应有 manifest 与同做法键索引。
  const manifest = manifestOf(dir)
  assert.ok(manifest !== null, '首条落盘后应有 manifest.json')
  assert.ok(manifest.taskIndex !== null && typeof manifest.taskIndex === 'object', `manifest.taskIndex 应已建立，实际 ${JSON.stringify(manifest.taskIndex)}`)
  assert.ok(Object.keys(manifest.taskIndex).length >= 1, `manifest.taskIndex 应至少登记 1 个键，实际 ${Object.keys(manifest.taskIndex).length}`)

  const fast = record.execute({ intent: 'R7 类型新建：第二条走快路径', action: '再建「检索调优」', outcome: 'success', typeName: '检索调优' })
  assert.equal(fast.action, 'added', `第二条应新增，实际 ${fast.action}`)
  assert.equal(fast.typeName, '检索调优', `第二条应落「检索调优」，实际 ${fast.typeName}`)
  assert.equal(fast.typeCreated, true, `第二条（快路径）新建类型也应回执 typeCreated=true，实际 ${fast.typeCreated}`)

  const existing = record.execute({ intent: 'R7 类型新建：第三条复用已有类型', action: '复用「证据归档」', outcome: 'success', typeName: '证据归档' })
  assert.equal(existing.action, 'added', `第三条应新增，实际 ${existing.action}`)
  assert.equal(existing.typeName, '证据归档', `第三条应落「证据归档」，实际 ${existing.typeName}`)
  assert.equal(existing.typeCreated, undefined, `已存在类型不该报 typeCreated，实际 ${existing.typeCreated}`)
  assert.ok(!('typeCreated' in JSON.parse(JSON.stringify(existing))), `已存在类型的回执对象里不该有 typeCreated 键：${JSON.stringify(existing)}`)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 3, `应共 3 条经验，实际 ${rows.length} 条：${rowDetail(rows)}`)
  assert.equal(rows.filter((row) => row.typeName === '证据归档').length, 2, `「证据归档」下应有 2 条，实际 ${rows.filter((row) => row.typeName === '证据归档').length}`)
  assert.equal(rows.filter((row) => row.typeName === '检索调优').length, 1, `「检索调优」下应有 1 条，实际 ${rows.filter((row) => row.typeName === '检索调优').length}`)
  assert.equal(typeNamesOf(dir).filter((name) => name === '证据归档').length, 1, `「证据归档」类型只该建一个：${typeNamesOf(dir).join('、')}`)
  assert.equal(typeNamesOf(dir).filter((name) => name === '检索调优').length, 1, `「检索调优」类型只该建一个：${typeNamesOf(dir).join('、')}`)

  const listed = toolIn(toolsIn(dir), 'exp_type').execute({ action: 'list' })
  assert.equal(listed.typeCount, 2, `exp_type list 应报 2 个业务类型，实际 ${listed.typeCount}`)
  for (const [name, expected] of [['证据归档', 2], ['检索调优', 1]]) {
    const entry = listed.types.find((type) => type.name === name)
    assert.ok(entry !== undefined, `exp_type list 应含「${name}」：${JSON.stringify(listed.types)}`)
    assert.equal(entry.count, expected, `「${name}」计数应为 ${expected}，实际 ${entry.count}`)
  }
})

// ⑤ 控制字符-only intent：R4 只把「键/索引」半边归一为空键，写侧仍落 1 行（§24 已知局限）。
// 本用例验用户可见语义：不抛错、落 1 行、按原意图召回不到（不候选，只进 recent/pending）、
// exp_type list 的未分类统计确实把它算进去（已知局限的可见后果），且不污染业务类型的计数。
await check('⑤ 控制字符-only intent：落 1 行、按原意图召回不到、exp_type list 统计被它影响且只影响未分类', () => {
  const dir = newDir('control-only-intent')
  const tools = toolsIn(dir)
  const record = toolIn(tools, 'exp_record')
  const recall = toolIn(tools, 'exp_recall')
  const typeTool = toolIn(tools, 'exp_type')
  const ctrlIntent = '\u0001\u0002\u0007'

  const out = record.execute({ intent: ctrlIntent, action: '控制字符残渣探针' })
  assert.equal(out.action, 'added', `控制字符-only intent 仍应可记录（既有契约），实际 ${out.action}`)
  assert.equal(out.count, 1, `记录后计数应为 1，实际 ${out.count}`)
  assert.equal(out.typeName, '未分类', `不给类型应落未分类，实际 ${out.typeName}`)
  assert.equal(out.typeWarning, D1_WARNING, `未分类应给 D1 提示：${JSON.stringify(out.typeWarning)}`)
  // 同一库再记一条正常业务行：用来证明控制字符行只影响未分类，不影响业务类型。
  const normal = record.execute({ intent: 'R7 控制字符探针：正常业务行', action: '正常记录', outcome: 'success', typeName: '办公' })
  assert.equal(normal.action, 'added', `正常行应新增，实际 ${normal.action}`)
  assert.equal(normal.typeName, '办公', `正常行应落「办公」，实际 ${normal.typeName}`)

  const rows = rowsOf(dir)
  // §24 已知局限：写侧仍会落 1 行不可见数据（拒绝写会破坏「不抛错」契约）。
  assert.equal(rows.length, 2, `应有 2 行（控制字符 1 + 正常 1），实际 ${rows.length} 行：${rowDetail(rows)}`)
  const ctrlRow = rows.find((row) => row.id === out.id)
  assert.ok(ctrlRow !== undefined, '控制字符行应已落盘')
  assert.equal(ctrlRow.intent, ctrlIntent, `落库 intent 应与入参一致（只有控制字符），实际 ${JSON.stringify(ctrlRow.intent)}`)
  assert.equal(ctrlRow.typeName, '未分类', `这行应落未分类，实际 ${ctrlRow.typeName}`)

  // 用同一串控制字符当查询意图：全库检索也不该把它当候选（它只在 recent 里可见）。
  const recalled = recall.execute({ intent: ctrlIntent, all: true })
  const candidates = Array.isArray(recalled.candidates) ? recalled.candidates : []
  assert.equal(candidates.length, 0, `按原意图召回不该有候选，实际 ${candidates.length} 条：${JSON.stringify(candidates)}`)
  assert.ok(!candidates.some((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === ctrlRow.id)), '控制字符行不该出现在 candidates 里')
  const recentIds = (Array.isArray(recalled.recent) ? recalled.recent : []).map((item) => item && item.id)
  assert.ok(recentIds.includes(ctrlRow.id), `按原意图召回时它只该在 recent 里可见：recent=${JSON.stringify(recentIds)}`)
  assert.ok(pendingIdsOf(recalled).includes(ctrlRow.id), `这行是 pending，应出现在回执 pending 里：${JSON.stringify(recalled.pending)}`)
  const defaultRecall = recall.execute({ intent: ctrlIntent })
  assert.equal((defaultRecall.candidates || []).length, 0, `默认召回同样不该给候选，实际 ${JSON.stringify(defaultRecall.candidates)}`)

  // exp_type list 的统计口径：未分类 count 含这行（§24 已知局限的可见后果），业务类型不受影响。
  const listed = typeTool.execute({ action: 'list' })
  const other = listed.types.find((type) => type.name === '未分类')
  assert.ok(other !== undefined, `exp_type list 应包含未分类：${JSON.stringify(listed.types)}`)
  assert.equal(typeof other.count, 'number', `未分类 count 应是数字，实际 ${typeof other.count}`)
  assert.equal(other.count, rows.filter((row) => row.typeName === '未分类').length, `未分类 count 与库内行数不一致：count=${other.count}、库内=${rows.filter((row) => row.typeName === '未分类').length}`)
  assert.equal(other.count, 1, `按 §24 已知局限控制字符行会计入统计：期望 1，实际 ${other.count}`)
  const office = listed.types.find((type) => type.name === '办公')
  assert.ok(office !== undefined, `exp_type list 应含「办公」：${JSON.stringify(listed.types)}`)
  assert.equal(office.count, 1, `正常业务行计数应为 1，实际 ${office.count}`)
  assert.equal(listed.typeCount, 1, `除未分类外应有 1 个业务类型，实际 ${listed.typeCount}`)
})

// ⑥ 500 码点含 emoji 的 intent：写侧按码点截断（R5 缺陷 7 的回归点），恰好 500 码点必须原样保留；
// 同做法重记两次应合并为 1 条、hits=2（同做法键对 emoji 也要同源）。溢出 1 码点时截到 500（含「…」）且不劈代理项。
await check('⑥ 500 码点 emoji intent 记两次 → 合并 1 条 + hits=2 + 原样；501 码点截到 500 不劈代理项', () => {
  const dir = newDir('emoji-500')
  const record = toolIn(toolsIn(dir), 'exp_record')
  const mixedAt = (points) => {
    let out = ''
    for (let index = 0; index < points; index += 1) out += index % 2 === 0 ? '😀' : '核'
    return out
  }
  const emojiIntent = mixedAt(500)
  const action = '同做法重记（emoji 上限）'
  assert.equal(Array.from(emojiIntent).length, 500, '前置：构造的意图应恰好 500 码点')
  assert.ok(emojiIntent.length > 500, '前置：含 emoji 时 UTF-16 码元数应大于码点数（这正是 R5 缺陷 7 的场景）')

  const first = record.execute({ intent: emojiIntent, action })
  assert.equal(first.action, 'added', `首条应新增，实际 ${first.action}`)
  assert.equal(first.typeName, '未分类', `不给类型应落未分类，实际 ${first.typeName}`)

  const second = record.execute({ intent: emojiIntent, action })
  assert.equal(second.action, 'updated', `同做法重记应合并，实际 ${second.action}`)
  assert.equal(second.id, first.id, `应合并到同一条：首条 ${first.id}，本次 ${second.id}`)
  assert.equal(second.hits, 2, `合并后 hits 应为 2，实际 ${second.hits}`)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 1, `应只有 1 条，实际 ${rows.length} 条：${rowDetail(rows)}`)
  assert.equal(rows[0].id, first.id, `留下的应是首条：期望 ${first.id}，实际 ${rows[0].id}`)
  assert.equal(rows[0].hits, 2, `落盘 hits 应为 2，实际 ${rows[0].hits}`)
  assert.equal(Array.from(rows[0].intent).length, 500, `落库 intent 应保持 500 码点，实际 ${Array.from(rows[0].intent).length}`)
  assert.equal(rows[0].intent, emojiIntent, '落库 intent 必须与入参逐字符一致（不得截断/改写）')
  assert.equal(rows[0].intent.split('😀').length - 1, 250, `500 码点里 250 个 emoji 应全部完好，实际 ${rows[0].intent.split('😀').length - 1}`)
  assert.ok(!rows[0].intent.includes('…'), '500 码点恰好未超上限，不该出现截断省略号「…」')

  // 溢出 1 码点：按码点截到 500（末尾「…」），不得劈出孤立代理项；同做法再记一次仍合并。
  const overIntent = mixedAt(501)
  assert.equal(Array.from(overIntent).length, 501, '前置：溢出用例应恰好 501 码点')
  const cutRecord = record.execute({ intent: overIntent, action: '超过上限一码点' })
  assert.equal(cutRecord.action, 'added', `501 码点首条应新增，实际 ${cutRecord.action}`)
  const cutRow = rowsOf(dir).find((row) => row.id === cutRecord.id)
  assert.ok(cutRow !== undefined, '501 码点那条应已落盘')
  const cutPoints = Array.from(cutRow.intent)
  assert.equal(cutPoints.length, 500, `按码点截断后应是 500 码点，实际 ${cutPoints.length}`)
  assert.ok(cutRow.intent.endsWith('…'), `截断应保留省略号结尾：${JSON.stringify(cutRow.intent.slice(-4))}`)
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cutRow.intent), '截断不得留下孤立的高位代理项')
  assert.ok(!/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(cutRow.intent), '截断不得留下孤立的低位代理项')
  const cutAgain = record.execute({ intent: overIntent, action: '超过上限一码点' })
  assert.equal(cutAgain.action, 'updated', `501 码点同做法重记应合并，实际 ${cutAgain.action}`)
  assert.equal(cutAgain.id, cutRecord.id, `应合并到同一条：${cutRecord.id} vs ${cutAgain.id}`)
  assert.equal(cutAgain.hits, 2, `合并后 hits 应为 2，实际 ${cutAgain.hits}`)
  const rowsAfter = rowsOf(dir)
  assert.equal(rowsAfter.length, 2, `应共 2 行（500 码点 1 + 501 码点 1），实际 ${rowsAfter.length}：${rowDetail(rowsAfter)}`)
  assert.equal(rowsAfter.find((row) => row.id === first.id).intent, emojiIntent, '后面的 501 码点记录不该影响已有 500 码点那条的正文')
})

// ⑦ usage 行：exp_record / exp_recall 的每一行都必须能 JSON.parse，字段类型正确，
// 且 readUsage（会静默跳过坏行）读到的行数与原始行数一致——证明没有坏行被吞掉。
await check('⑦ usage 行：record/recall 逐行 JSON.parse + 字段类型正确 + ids 与回执一致 + 无坏行被静默跳过', () => {
  const dir = newDir('usage-rows')
  const tools = toolsIn(dir)
  const record = toolIn(tools, 'exp_record')
  const recall = toolIn(tools, 'exp_recall')
  const firstIntent = 'R7 usage 行探针：核对记录与召回的字段类型'
  const secondIntent = 'R7 usage 行探针：再记一条不同做法'

  const first = record.execute({ intent: firstIntent, action: '记录一条并召回', outcome: 'success', typeName: '测试迭代' })
  assert.equal(first.action, 'added', `第一条应新增，实际 ${first.action}`)
  const second = record.execute({ intent: secondIntent, action: '再记录一条不同做法' })
  assert.equal(second.action, 'added', `第二条应新增，实际 ${second.action}`)
  const recalled = recall.execute({ intent: firstIntent, limit: 3 })
  assert.ok(Array.isArray(recalled.candidates) && recalled.candidates.length >= 1, `前置：召回应至少有 1 条候选，实际 ${JSON.stringify(recalled.candidates)}`)

  const lines = rawUsageLines(dir)
  assert.equal(lines.length, 3, `应有 3 行 usage（2 条 record + 1 条 recall），实际 ${lines.length}`)
  // 逐行 JSON.parse：任一行坏掉这里就会抛错，测试直接 FAIL。
  const rows = lines.map((line, index) => {
    let parsed = null
    assert.doesNotThrow(() => { parsed = JSON.parse(line) }, `第 ${index + 1} 行 usage 不是合法 JSON：${line.slice(0, 120)}`)
    assert.ok(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed), `第 ${index + 1} 行应是 JSON 对象，实际 ${typeof parsed}`)
    return parsed
  })
  assert.equal(readUsage(dir, 100).length, lines.length, `readUsage 读到的行数应与原始行数一致（坏行会被静默跳过）：readUsage=${readUsage(dir, 100).length}、原始=${lines.length}`)

  const isString = (value) => typeof value === 'string'
  const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)
  const isBoolean = (value) => typeof value === 'boolean'
  for (const [index, row] of rows.entries()) {
    const label = `usage 第 ${index + 1} 行`
    assert.ok(isString(row.at) && !Number.isNaN(Date.parse(row.at)), `${label}.at 应是可解析的 ISO 时间串，实际 ${JSON.stringify(row.at)}`)
    assert.ok(isString(row.tool), `${label}.tool 应是字符串，实际 ${JSON.stringify(row.tool)}`)
    assert.ok(isString(row.intent), `${label}.intent 应是字符串，实际 ${JSON.stringify(row.intent)}`)
    assert.ok(isNumber(row.chars), `${label}.chars 应是有限数字，实际 ${JSON.stringify(row.chars)}`)
  }
  const times = rows.map((row) => Date.parse(row.at))
  assert.deepEqual(times, [...times].sort((left, right) => left - right), `usage 行应按写入顺序排列（时间非递减），实际 ${JSON.stringify(times)}`)

  const recordRows = rows.filter((row) => row.tool === 'exp_record')
  assert.equal(recordRows.length, 2, `exp_record 应有 2 行 usage，实际 ${recordRows.length}`)
  assert.deepEqual(recordRows.map((row) => row.op), ['added', 'added'], `两次记录都应是 added，实际 ${JSON.stringify(recordRows.map((row) => row.op))}`)
  for (const [index, row] of recordRows.entries()) {
    const label = `exp_record usage 第 ${index + 1} 行`
    assert.ok(isString(row.id) && row.id !== '', `${label}.id 应是非空字符串，实际 ${JSON.stringify(row.id)}`)
    assert.ok(isString(row.action), `${label}.action 应是字符串，实际 ${JSON.stringify(row.action)}`)
    assert.ok(isString(row.outcome), `${label}.outcome 应是字符串，实际 ${JSON.stringify(row.outcome)}`)
    assert.ok(isString(row.verdict), `${label}.verdict 应是字符串，实际 ${JSON.stringify(row.verdict)}`)
    assert.ok(isString(row.typeName), `${label}.typeName 应是字符串，实际 ${JSON.stringify(row.typeName)}`)
    assert.ok(isNumber(row.hits) && Number.isInteger(row.hits), `${label}.hits 应是整数，实际 ${JSON.stringify(row.hits)}`)
  }
  assert.deepEqual(recordRows.map((row) => row.typeName), ['测试迭代', '未分类'], `usage 里的类型应是实际落库类型：${JSON.stringify(recordRows.map((row) => row.typeName))}`)
  assert.deepEqual(recordRows.map((row) => row.id), [first.id, second.id], 'usage 行应逐条对应回执 id')
  assert.deepEqual(recordRows.map((row) => row.hits), [first.hits, second.hits], 'usage 行 hits 应与回执一致')

  const recallRows = rows.filter((row) => row.tool === 'exp_recall')
  assert.equal(recallRows.length, 1, `exp_recall 应有 1 行 usage，实际 ${recallRows.length}`)
  const recallRow = recallRows[0]
  assert.ok(isNumber(recallRow.candidates), `exp_recall usage.candidates 应是数字，实际 ${JSON.stringify(recallRow.candidates)}`)
  assert.equal(recallRow.candidates, recalled.candidates.length, `usage.candidates 应与回执候选数一致：usage=${recallRow.candidates}、回执=${recalled.candidates.length}`)
  assert.ok(isNumber(recallRow.neighbors), `exp_recall usage.neighbors 应是数字，实际 ${JSON.stringify(recallRow.neighbors)}`)
  assert.ok(isBoolean(recallRow.hit), `exp_recall usage.hit 应是布尔，实际 ${JSON.stringify(recallRow.hit)}`)
  assert.equal(recallRow.hit, recalled.candidates.length > 0, `usage.hit 应与是否真有候选一致：usage=${recallRow.hit}、回执=${recalled.candidates.length}`)
  assert.ok(isString(recallRow.mode), `exp_recall usage.mode 应是字符串，实际 ${JSON.stringify(recallRow.mode)}`)
  assert.ok(isBoolean(recallRow.cold), `exp_recall usage.cold 应是布尔，实际 ${JSON.stringify(recallRow.cold)}`)
  assert.ok(isString(recallRow.route), `exp_recall usage.route 应是字符串，实际 ${JSON.stringify(recallRow.route)}`)
  assert.ok(recallRow.route_score === null || isNumber(recallRow.route_score), `exp_recall usage.route_score 应是数字或 null，实际 ${JSON.stringify(recallRow.route_score)}`)
  assert.ok(isNumber(recallRow.limit), `exp_recall usage.limit 应是数字，实际 ${JSON.stringify(recallRow.limit)}`)
  assert.equal(recallRow.limit, 3, `usage.limit 应记本次实际 limit=3，实际 ${recallRow.limit}`)
  assert.ok(Array.isArray(recallRow.ids), `exp_recall usage.ids 应是数组，实际 ${JSON.stringify(recallRow.ids)}`)
  assert.ok(recallRow.ids.every((id) => typeof id === 'string' && id !== ''), `exp_recall usage.ids 应全是非空字符串，实际 ${JSON.stringify(recallRow.ids)}`)
  const expectedIds = recalled.candidates.slice(0, 3).map((candidate) => ((candidate.evidence || [])[0] || {}).id).filter(Boolean)
  assert.deepEqual(recallRow.ids, expectedIds, `usage.ids 应与回执候选的证据 id 一致：usage=${JSON.stringify(recallRow.ids)}、回执=${JSON.stringify(expectedIds)}`)
  assert.ok(isBoolean(recallRow.induction), `exp_recall usage.induction 应是布尔，实际 ${JSON.stringify(recallRow.induction)}`)
  assert.ok(isBoolean(recallRow.marked), `exp_recall usage.marked 应是布尔，实际 ${JSON.stringify(recallRow.marked)}`)
  assert.ok(isNumber(recallRow.markedCount), `exp_recall usage.markedCount 应是数字，实际 ${JSON.stringify(recallRow.markedCount)}`)
})

// ⑧ 回执自洽（R4 缺陷 5 的回归点）：同一份回执不能既报 decided 又把这一条列进 pending。
// 慢路径：删掉 manifest 模拟老库（无分片入口 → 全量读—改—写），再把一条待判定补成 success。
// 快路径：manifest 重建后，同样补一条待判定，验证两条入口口径一致。
// pending 里另有真正待判定的行（非空断言），证明「过滤」不是把所有 pending 都丢掉。
await check('⑧ 回执不得自相矛盾：decided 的那条不许再出现在同一回执的 pending（慢/快路径各一次）', () => {
  const dir = newDir('pending-consistency')
  const tools = toolsIn(dir)
  const record = toolIn(tools, 'exp_record')
  const intentA = 'R7 快慢路径一致的 pending 甲：待判定'
  const intentC = 'R7 快慢路径一致的 pending 乙：另一条待判定'

  const first = record.execute({ intent: intentA, action: '记录不给判定' })
  assert.equal(first.action, 'added', `A 应新增，实际 ${first.action}`)
  assert.equal(first.verdict, 'pending', `A 应是待判定，实际 ${first.verdict}`)
  const other = record.execute({ intent: intentC, action: '记录不给判定' })
  assert.equal(other.action, 'added', `C 应新增，实际 ${other.action}`)
  assert.equal(other.verdict, 'pending', `C 应是待判定，实际 ${other.verdict}`)
  assert.ok(manifestOf(dir) !== null, '前置：两条记录后应有 manifest（快路径入口）')

  // 慢路径：删 manifest 模拟老库。
  fs.rmSync(path.join(dir, 'manifest.json'))
  assert.equal(manifestOf(dir), null, '前置：老库模拟应无 manifest')
  const slowUpdate = record.execute({ intent: intentA, action: '记录不给判定', outcome: 'success' })
  assert.equal(slowUpdate.action, 'updated', `慢路径补判定应就地更新，实际 ${slowUpdate.action}`)
  assert.equal(slowUpdate.id, first.id, `慢路径应更新同一条：期望 ${first.id}，实际 ${slowUpdate.id}`)
  assert.equal(slowUpdate.verdict, 'decided', `补判定后应 decided，实际 ${slowUpdate.verdict}`)
  assert.equal(slowUpdate.hits, 2, `hits 应累加到 2，实际 ${slowUpdate.hits}`)
  const slowPending = pendingIdsOf(slowUpdate)
  assert.ok(slowPending.includes(other.id), `慢路径回执应仍提醒另一条待判定（非空断言）：${JSON.stringify(slowUpdate.pending)}`)
  assert.ok(!slowPending.includes(slowUpdate.id), `慢路径回执把本轮已 decided 的这条又列进 pending 了：${JSON.stringify(slowUpdate.pending)}`)
  assert.ok(manifestOf(dir) !== null, '慢路径写盘后应重建 manifest（下一步快路径的前置）')

  // 快路径：manifest/taskIndex 已在，补另一条待判定的判定。
  const fastBase = record.execute({ intent: 'R7 快慢路径一致的 pending 丙：待判定', action: '快路径记录不给判定' })
  assert.equal(fastBase.action, 'added', `D 应新增，实际 ${fastBase.action}`)
  assert.equal(fastBase.verdict, 'pending', `D 应是待判定，实际 ${fastBase.verdict}`)
  const fastUpdate = record.execute({ intent: 'R7 快慢路径一致的 pending 丙：待判定', action: '快路径记录不给判定', outcome: 'success' })
  assert.equal(fastUpdate.action, 'updated', `快路径补判定应就地更新，实际 ${fastUpdate.action}`)
  assert.equal(fastUpdate.id, fastBase.id, `快路径应更新同一条：期望 ${fastBase.id}，实际 ${fastUpdate.id}`)
  assert.equal(fastUpdate.verdict, 'decided', `快路径补判定后应 decided，实际 ${fastUpdate.verdict}`)
  assert.equal(fastUpdate.hits, 2, `快路径 hits 应累加到 2，实际 ${fastUpdate.hits}`)
  const fastPending = pendingIdsOf(fastUpdate)
  assert.ok(fastPending.includes(other.id), `快路径回执应仍提醒真正待判定的那条（非空断言）：${JSON.stringify(fastUpdate.pending)}`)
  assert.ok(!fastPending.includes(fastUpdate.id), `快路径回执把本轮已 decided 的这条又列进 pending 了：${JSON.stringify(fastUpdate.pending)}`)
  assert.ok(!fastPending.includes(first.id), `已 decided 的旧条也不该再出现在 pending：${JSON.stringify(fastUpdate.pending)}`)
  assert.equal(JSON.stringify(slowUpdate.verdict), JSON.stringify(fastUpdate.verdict), '快/慢路径对同一步的 verdict 口径应一致')
  assert.deepEqual(slowPending, fastPending, '快/慢路径的 pending 过滤口径应一致（同一批待判定行）')

  const rows = rowsOf(dir)
  assert.equal(rows.length, 3, `应共 3 行，实际 ${rows.length} 行：${rowDetail(rows)}`)
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, `不该出现重复 id：${rowDetail(rows)}`)
  assert.equal(rows.filter((row) => row.verdict === 'pending').length, 1, `只应剩 1 条待判定，实际 ${rows.filter((row) => row.verdict === 'pending').length}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
