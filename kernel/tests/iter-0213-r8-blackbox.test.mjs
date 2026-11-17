/**
 * 迭代 0.21.3 · 第 8 轮 · 黑盒（只走 exp_record / exp_recall / exp_type 工具入口）
 *
 * 验的是 0.21.3「主分类口径 + R1~R5 修复」在**用户可见语义**上的自洽：
 * 计划书-标签分类与召回治理 v1.2 §0.1（D1~D4 定稿）、§14（九项定案）、§21、§22、§23、§24。
 *
 * 本轮角度（任务书要求 ①~⑦ 覆盖，可增不可减；⑧ 是 ⑦ 在 usage 日志层的新角度）：
 * ① 自动记录不该改手动条：先手动记（未分类）→ 自动记录同 intent+action →
 *    added、行数 +1、手动条原样；并换到**统计/召回层**复核（exp_type list 计数、
 *    exp_recall 的 recent 里两条都在），证明归族没有把这行吞掉。
 * ② 纠正闭环再验：未分类 → 补 typeName → updated、id 不变、hits=2、库里 1 条；
 *    追加「错类型改对」分支（办公 → 测试迭代）并核对类型统计：旧类型计数归零、新类型计数 1。
 * ③ 回执自洽：旧条已归属、这次不给类型 → typeName 与库里一致、**无**「本条未分类」提示；
 *    快路径与删 manifest 后的慢路径各验一次（同一口径）。
 * ④ typeCreated：`exp_type create` 预建的类型（再用它记录）必须报 undefined（且回执无该键）；
 *    同库新类型快路径 true、删 manifest 后新类型慢路径 true；已存在类型复用 undefined。
 * ⑤ 控制字符-only intent：不带类型记两次 → 合并 1 行 hits=2；带类型记两次同样合并
 *    （空键让快路径退慢路径，R5 缺陷 8 的回归点）；按原意图 `exp_recall` 召回不到（只进 recent），
 *    `exp_type list` 的计数被它影响且与库内行数一致。
 * ⑥ 500 码点 emoji intent 记两次（同做法）→ 合并 1 条、hits=2、库里 intent 原样不丢；
 *    并把同一口径扩到 action 的 2000 码点边界：恰好 2000 原样、2001 截到 2000 且不劈代理项，
 *    截断前后同做法键同源（再记一次仍合并）。
 * ⑦ usage 行：record/recall/exp_type 逐行 JSON.parse、字段类型正确、ids 与回执一致、
 *    无坏行被静默跳过，且日志文本按约定有界（≤120）。
 * ⑧（新角度）超长 emoji intent 的 usage 行：截断后不得留下孤立代理码元（半个 emoji）。
 *
 * 黑盒纪律：行为只经工具 execute() 观察；落盘只读 store（类型表 / 经验行）、manifest（分片入口）
 * 与 usage.jsonl 做断言，不 import / 不直接调用 upsertExperience、taskKeyOf、resolveTypeForRecord
 * 这类内核内部函数。文案判据从计划书正文取，不复制「我以为的」。
 *
 * Run: node kernel/tests/iter-0213-r8-blackbox.test.mjs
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

const newDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r8-${tag}-`))
const toolsIn = (dir, config = {}) => buildTools(defineTool, { dataDir: dir, ...config })
const toolIn = (tools, name) => tools.find((tool) => tool.name === name)
const rowsOf = (dir) => visibleExperiences(readStore(dir))
const typeNamesOf = (dir) => readStore(dir).types.map((type) => type.name)
const typeIdOf = (dir, name) => {
  const type = readStore(dir).types.find((entry) => entry.name === name)
  return type === undefined ? '' : type.id
}
const typeEntryOf = (listed, name) => (Array.isArray(listed.types) ? listed.types : []).find((type) => type.name === name)
const rowDetail = (rows) => rows.map((row) => `${row.id}:${row.typeName}:hits=${row.hits}:v=${row.verdict}`).join(' | ')
const manifestOf = (dir) => {
  const file = path.join(dir, 'manifest.json')
  if (!fs.existsSync(file)) return null
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
/** 手动条「原样」的判据：业务字段逐一比对（pending 提醒计数是回执机制的写，不算改写业务）。 */
const BUSINESS_FIELDS = ['id', 'intent', 'action', 'typeId', 'typeName', 'hits', 'verdict', 'outcome', 'G', 'origin', 'taskId']
const pickBusiness = (row) => Object.fromEntries(BUSINESS_FIELDS.map((field) => [field, row === undefined ? undefined : row[field]]))
const rawUsageLines = (dir) => {
  const file = path.join(dir, USAGE_FILE_NAME)
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}
const pendingIdsOf = (receipt) => (Array.isArray(receipt.pending) ? receipt.pending : []).map((item) => item && item.id)
/** 孤立代理码元：代理对必须成对出现（切在 emoji 中间时会命中）。 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u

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
// 种子带 taskId（否则同意图不同做法会被「近似替换」隐掉，前置不干净）；手动条故意不给 outcome（pending），
// 让自动记录的快路径经 manifest.pending 把它载入内存——`typeFromRoute` 仍不许跨类型改写它（R3 缺陷 3 回归点）。
await check('① 自动记录不改手动条：手动未分类 + 自动同 intent+action → added、行数 +1、手动条原样（统计/召回层复核）', () => {
  const dir = newDir('auto-never-touch-manual')
  const tools = toolsIn(dir)
  const record = toolIn(tools, 'exp_record')
  const seedIntent = 'R8 路由核对：把归档的经验柜对齐'
  for (const index of [1, 2, 3]) {
    const seed = record.execute({ intent: seedIntent, action: '只走工具入口核对归档', outcome: 'success', typeName: '内容', taskId: `r8-seed-${index}` })
    assert.equal(seed.typeName, '内容', `种子第 ${index} 条应落「内容」，实际 ${seed.typeName}`)
    assert.equal(seed.action, 'added', `种子第 ${index} 条应新增，实际 ${seed.action}`)
    assert.equal(seed.hits, 1, `种子第 ${index} 条应是独立一行（hits=1），实际 ${seed.hits}`)
    if (index === 1) assert.equal(seed.typeCreated, true, '第一条种子应把「内容」建出来（前置：有可路由的簇）')
  }

  const manualAction = '自动记录不许改写手动条'
  const manual = record.execute({ intent: seedIntent, action: manualAction })
  assert.equal(manual.action, 'added', `手动条应新增，实际 ${manual.action}`)
  assert.equal(manual.typeName, '未分类', `手动不给类型应落未分类，实际 ${manual.typeName}`)
  assert.equal(manual.typeWarning, D1_WARNING, `手动未分类应给 §0.1 D1 定稿提示：${JSON.stringify(manual.typeWarning)}`)
  assert.equal(manual.routedCluster, undefined, `手动记录不该归族：${JSON.stringify(manual.routedCluster)}`)
  assert.equal(manual.count, 4, `手动条落库后应有 4 条可见经验，实际 ${manual.count}`)
  const before = rowsOf(dir)
  const manualBefore = before.find((row) => row.id === manual.id)
  assert.ok(manualBefore !== undefined, '手动条应已落盘')

  const auto = record.execute({ intent: seedIntent, action: manualAction, origin: 'auto' })
  // 前置：自动记录必须真的归了具体类型（否则「不误合并」是空断言）。
  assert.ok(auto.routedCluster !== undefined, `前置：自动记录应归族并带 routedCluster，实际 ${JSON.stringify(auto)}`)
  assert.notEqual(auto.typeName, '未分类', `前置：自动记录应归到具体类型，实际 ${auto.typeName}`)
  assert.equal(auto.routedCluster.name, '内容', `前置：路由簇名应是「内容」：${JSON.stringify(auto.routedCluster)}`)
  assert.equal(auto.typeName, auto.routedCluster.name, `回执类型应是路由簇名：typeName=${auto.typeName}、route=${auto.routedCluster.name}`)
  assert.equal(auto.typeWarning, undefined, `自动记录已归族，不该冒「本条未分类」：${JSON.stringify(auto.typeWarning)}`)
  assert.equal(auto.typeCreated, undefined, `路由到已有类型，不该报新建：${auto.typeCreated}`)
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
  assert.equal(manualAfter.origin, 'manual', `手动条来源被改写：${manualAfter.origin}`)
  assert.equal(autoAfter.typeName, auto.routedCluster.name, `自动条落盘类型不是路由簇名：row=${autoAfter.typeName}、route=${auto.routedCluster.name}`)
  assert.equal(autoAfter.typeId, auto.routedCluster.clusterId, `自动条落盘 typeId 不是路由簇 id：row=${autoAfter.typeId}、route=${auto.routedCluster.clusterId}`)
  assert.equal(autoAfter.typeId, typeIdOf(dir, '内容'), `自动条 typeId 应是「内容」：row=${autoAfter.typeId}、类型表=${typeIdOf(dir, '内容')}`)
  assert.equal(autoAfter.origin, 'auto', `自动条来源应是 auto，实际 ${autoAfter.origin}`)

  // 统计层复核：归族没有把手动条从计数里吞掉（内容 3 种子 + 1 自动 = 4，未分类 1）。
  const listed = toolIn(tools, 'exp_type').execute({ action: 'list' })
  assert.equal(listed.typeCount, 1, `除未分类外应只有 1 个业务类型，实际 ${listed.typeCount}`)
  for (const [name, expected] of [['内容', 4], ['未分类', 1]]) {
    const entry = typeEntryOf(listed, name)
    assert.ok(entry !== undefined, `exp_type list 应含「${name}」：${JSON.stringify(listed.types)}`)
    assert.equal(entry.count, expected, `「${name}」计数应为 ${expected}，实际 ${entry.count}`)
  }
  // 召回层复核：两条都还看得见（手动条只在 recent 里，自动条可进候选）。
  const recalled = toolIn(tools, 'exp_recall').execute({ intent: seedIntent, all: true })
  const recentIds = (Array.isArray(recalled.recent) ? recalled.recent : []).map((item) => item && item.id)
  assert.ok(recentIds.includes(manual.id), `手动条应仍在 recent 里可见：recent=${JSON.stringify(recentIds)}`)
  assert.ok(recentIds.includes(auto.id), `自动条应仍在 recent 里可见：recent=${JSON.stringify(recentIds)}`)
})

// ② 纠正闭环再验：未分类 → 补正确 typeName 重记同一 intent+action。
// 验收：updated、id 不变、hits=2、类型改对、旧提示消失、库里仍 1 条、类型统计跟着搬。
// 追加「错类型改对」：办公 → 测试迭代，旧类型计数归零、新类型计数 1。
await check('② 纠正闭环再验：未分类 → 补 typeName（updated/id 不变/hits=2/1 条）+ 错类型改对后统计跟搬', () => {
  const dir = newDir('correction-loop')
  const tools = toolsIn(dir)
  const record = toolIn(tools, 'exp_record')
  const intent = 'R8 闭环再验：把一条未分类的归档经验补到验收·判据'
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

  // 错类型改对：显式 typeName 重记同一 intent+action，旧条就地搬类型（R1 缺陷 1 的跨类型分支）。
  const wrongIntent = 'R8 闭环再验：把一条错分类的经验改对'
  const wrongAction = '先落「办公」再改「测试迭代」'
  const wrong = record.execute({ intent: wrongIntent, action: wrongAction, outcome: 'success', typeName: '办公' })
  assert.equal(wrong.action, 'added', `错类型首条应新增，实际 ${wrong.action}`)
  assert.equal(wrong.typeName, '办公', `错类型首条应落「办公」，实际 ${wrong.typeName}`)
  const fixed = record.execute({ intent: wrongIntent, action: wrongAction, outcome: 'success', typeName: '测试迭代' })
  assert.equal(fixed.action, 'updated', `改类型应就地更新，实际 ${fixed.action}`)
  assert.equal(fixed.id, wrong.id, `改类型应更新同一条：期望 ${wrong.id}，实际 ${fixed.id}`)
  assert.equal(fixed.hits, 2, `改类型后 hits 应为 2，实际 ${fixed.hits}`)
  assert.equal(fixed.typeName, '测试迭代', `类型应改成「测试迭代」，实际 ${fixed.typeName}`)

  const rowsAfter = rowsOf(dir)
  assert.equal(rowsAfter.length, 2, `应共 2 条经验（闭环 1 + 改类型 1），实际 ${rowsAfter.length} 条：${rowDetail(rowsAfter)}`)
  assert.equal(rowsAfter.find((row) => row.id === wrong.id).typeName, '测试迭代', `落盘类型应已改成「测试迭代」：${rowsAfter.find((row) => row.id === wrong.id).typeName}`)
  assert.equal(rowsAfter.find((row) => row.id === wrong.id).hits, 2, `改类型那条落盘 hits 应为 2：${rowsAfter.find((row) => row.id === wrong.id).hits}`)
  assert.equal(typeNamesOf(dir).filter((name) => name === '验收·判据').length, 1, `「验收·判据」类型只该建一个：${typeNamesOf(dir).join('、')}`)

  const listed = toolIn(tools, 'exp_type').execute({ action: 'list' })
  // 3 = 验收·判据 + 测试迭代 + 改挂后空置的「办公」（类型本身还在，只是计数归零）。
  assert.equal(listed.typeCount, 3, `非系统类型应有 3 个（验收·判据 / 测试迭代 / 空置的办公），实际 ${listed.typeCount}`)
  assert.equal(typeEntryOf(listed, '验收·判据').count, 1, `「验收·判据」计数应为 1，实际 ${typeEntryOf(listed, '验收·判据').count}`)
  assert.equal(typeEntryOf(listed, '测试迭代').count, 1, `「测试迭代」计数应为 1，实际 ${typeEntryOf(listed, '测试迭代').count}`)
  assert.equal(typeEntryOf(listed, '办公').count, 0, `旧类型「办公」改挂后计数应为 0，实际 ${typeEntryOf(listed, '办公').count}`)
  assert.equal(typeEntryOf(listed, '未分类').count, 0, `「未分类」计数应为 0，实际 ${typeEntryOf(listed, '未分类').count}`)

  // usage 层证据：两次纠正都按 updated 记账，类型跟着实际落库走。
  const recordRows = rawUsageLines(dir).map((line) => JSON.parse(line)).filter((row) => row.tool === 'exp_record')
  assert.deepEqual(recordRows.map((row) => row.op), ['added', 'updated', 'added', 'updated'], `四次记录应是 added/updated/added/updated，实际 ${JSON.stringify(recordRows.map((row) => row.op))}`)
  assert.deepEqual(recordRows.map((row) => row.typeName), ['未分类', '验收·判据', '办公', '测试迭代'], `usage 类型应跟实际落库走：${JSON.stringify(recordRows.map((row) => row.typeName))}`)
})

// ③ 回执自洽：旧条已归属、这次不给类型 → 回执 typeName 与库里一致，且**不应**出现「本条未分类」。
// R3 缺陷 1 的回归点：继承分支必须返回 reason='inherited'，不能把落库的旧类型报成未分类。
// 快路径与删 manifest 后的慢路径各验一次（回执口径不许分叉）。
await check('③ 回执自洽：旧条已归属、这次不给类型 → typeName 与库里一致 + 无「本条未分类」（快/慢路径各一次）', () => {
  const dir = newDir('inherited-receipt')
  const tools = toolsIn(dir)
  const record = toolIn(tools, 'exp_record')

  const checkInherited = (label, intent, action, typeName, first) => {
    const second = record.execute({ intent, action, outcome: 'success' })
    assert.equal(second.action, 'updated', `${label}：不带类型重记应就地更新，实际 ${second.action}`)
    assert.equal(second.id, first.id, `${label}：应更新同一条：首条 ${first.id}，本次 ${second.id}`)
    assert.equal(second.hits, 2, `${label}：hits 应累加到 2，实际 ${second.hits}`)
    assert.equal(second.typeName, typeName, `${label}：回执类型应是继承来的「${typeName}」，实际 ${second.typeName}`)
    assert.equal(second.typeWarning, undefined, `${label}：继承到归属后不该再给未分类提示：${JSON.stringify(second.typeWarning)}`)
    assert.equal(second.typeCreated, undefined, `${label}：继承已有类型不该报新建：${second.typeCreated}`)
    assert.ok(!('typeCreated' in JSON.parse(JSON.stringify(second))), `${label}：回执对象里不该有 typeCreated 键：${JSON.stringify(second)}`)
    assert.ok(!JSON.stringify(second).includes('本条未分类'), `${label}：回执里不该出现「本条未分类」：${JSON.stringify(second)}`)
    const stored = rowsOf(dir).find((row) => row.id === first.id)
    assert.ok(stored !== undefined, `${label}：旧条应仍在库里`)
    assert.equal(stored.typeName, typeName, `${label}：库里类型应保持「${typeName}」，实际 ${stored.typeName}`)
    assert.equal(second.typeName, stored.typeName, `${label}：回执类型必须与库里一致：回执 ${second.typeName}、库里 ${stored.typeName}`)
    assert.equal(stored.hits, 2, `${label}：落盘 hits 应为 2，实际 ${stored.hits}`)
    return stored
  }

  // 快路径：首条落盘后 manifest 已在，第二次不带类型仍要正确继承（不得退回「未分类」回执）。
  const fastIntent = 'R8 继承回执：快路径'
  const fastAction = '先带「网络·心跳」记，再不带类型重记'
  const fastFirst = record.execute({ intent: fastIntent, action: fastAction, outcome: 'success', typeName: '网络·心跳' })
  assert.equal(fastFirst.action, 'added', `快路径首条应新增，实际 ${fastFirst.action}`)
  assert.equal(fastFirst.typeCreated, true, '快路径首条应把「网络·心跳」建出来（前置：旧条确实已归属）')
  checkInherited('快路径', fastIntent, fastAction, '网络·心跳', fastFirst)

  // 慢路径：删 manifest 模拟老库，另一条已归属的旧条同样口径。
  fs.rmSync(path.join(dir, 'manifest.json'))
  assert.equal(manifestOf(dir), null, '前置：老库模拟应无 manifest')
  const slowIntent = 'R8 继承回执：慢路径'
  const slowAction = '先带「工作台整理」记，再不带类型重记'
  const slowFirst = record.execute({ intent: slowIntent, action: slowAction, outcome: 'success', typeName: '工作台整理' })
  assert.equal(slowFirst.action, 'added', `慢路径首条应新增，实际 ${slowFirst.action}`)
  assert.equal(slowFirst.typeCreated, true, '慢路径首条应把「工作台整理」建出来（前置：旧条确实已归属）')
  checkInherited('慢路径', slowIntent, slowAction, '工作台整理', slowFirst)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 2, `应共 2 条经验，实际 ${rows.length} 条：${rowDetail(rows)}`)
  assert.equal(rows.filter((row) => row.typeName === '未分类').length, 0, `不该有未分类行：${rowDetail(rows)}`)
})

// ④ 类型新建回执：`exp_type create` 预建的类型（记录用它）必须报 undefined；同一库的快路径新类型、
// 删 manifest 后的慢路径新类型都必须报 true；已存在类型复用 undefined。快/慢两条入口口径一致。
await check('④ typeCreated：预建类型 undefined、快路径新类型 true、慢路径新类型 true、已存在类型 undefined', () => {
  const dir = newDir('type-created')
  const tools = toolsIn(dir)
  const record = toolIn(tools, 'exp_record')
  const typeTool = toolIn(tools, 'exp_type')

  // 前置：用 exp_type 显式建一个空类型，再拿它记录——这次不该报「新建」。
  const created = typeTool.execute({ action: 'create', name: '证据归档' })
  assert.equal(created.action, 'create', `exp_type create 应成功，实际 ${created.action}`)
  assert.equal(created.created, '证据归档', `exp_type create 应报出类型名，实际 ${created.created}`)
  const pre = record.execute({ intent: 'R8 类型新建：用预建类型记录', action: '复用 exp_type 建好的类型', outcome: 'success', typeName: '证据归档' })
  assert.equal(pre.action, 'added', `用预建类型记录应新增，实际 ${pre.action}`)
  assert.equal(pre.typeName, '证据归档', `应落「证据归档」，实际 ${pre.typeName}`)
  assert.equal(pre.typeCreated, undefined, `类型已由 exp_type 建好，不该报 typeCreated，实际 ${pre.typeCreated}`)
  assert.ok(!('typeCreated' in JSON.parse(JSON.stringify(pre))), `预建类型回执里不该有 typeCreated 键：${JSON.stringify(pre)}`)

  // 快路径：manifest 已在，新建另一个类型必须报 true（R3 缺陷 2 回归点）。
  assert.ok(manifestOf(dir) !== null, '前置：已有 manifest（快路径入口）')
  const fast = record.execute({ intent: 'R8 类型新建：快路径新类型', action: '快路径建「检索调优」', outcome: 'success', typeName: '检索调优' })
  assert.equal(fast.action, 'added', `快路径新类型应新增，实际 ${fast.action}`)
  assert.equal(fast.typeName, '检索调优', `快路径应落「检索调优」，实际 ${fast.typeName}`)
  assert.equal(fast.typeCreated, true, `快路径新建类型应回执 typeCreated=true，实际 ${fast.typeCreated}`)

  // 慢路径：删 manifest 模拟老库，再建一个新类型同样要报 true。
  fs.rmSync(path.join(dir, 'manifest.json'))
  assert.equal(manifestOf(dir), null, '前置：慢路径模拟应无 manifest')
  const slow = record.execute({ intent: 'R8 类型新建：慢路径新类型', action: '慢路径建「语料治理」', outcome: 'success', typeName: '语料治理' })
  assert.equal(slow.action, 'added', `慢路径新类型应新增，实际 ${slow.action}`)
  assert.equal(slow.typeName, '语料治理', `慢路径应落「语料治理」，实际 ${slow.typeName}`)
  assert.equal(slow.typeCreated, true, `慢路径新建类型应回执 typeCreated=true，实际 ${slow.typeCreated}`)

  // 已存在类型复用：一律 undefined（快/慢两条入口同一口径）。
  const existing = record.execute({ intent: 'R8 类型新建：复用已有类型', action: '复用「检索调优」', outcome: 'success', typeName: '检索调优' })
  assert.equal(existing.action, 'added', `复用已有类型记录应新增，实际 ${existing.action}`)
  assert.equal(existing.typeCreated, undefined, `已存在类型不该报 typeCreated，实际 ${existing.typeCreated}`)
  assert.ok(!('typeCreated' in JSON.parse(JSON.stringify(existing))), `已存在类型的回执对象里不该有 typeCreated 键：${JSON.stringify(existing)}`)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 4, `应共 4 条经验，实际 ${rows.length} 条：${rowDetail(rows)}`)
  const listed = toolIn(tools, 'exp_type').execute({ action: 'list' })
  assert.equal(listed.typeCount, 3, `业务类型应有 3 个（证据归档 / 检索调优 / 语料治理），实际 ${listed.typeCount}`)
  for (const [name, expected] of [['证据归档', 1], ['检索调优', 2], ['语料治理', 1]]) {
    const entry = typeEntryOf(listed, name)
    assert.ok(entry !== undefined, `exp_type list 应含「${name}」：${JSON.stringify(listed.types)}`)
    assert.equal(entry.count, expected, `「${name}」计数应为 ${expected}，实际 ${entry.count}`)
  }
  assert.equal(typeNamesOf(dir).filter((name) => name === '检索调优').length, 1, `「检索调优」类型只该建一个：${typeNamesOf(dir).join('、')}`)
})

// ⑤ 控制字符-only intent：R4 只把「键/索引」半边归一为空键，写侧仍落 1 行（§24 已知局限）。
// 本用例验用户可见语义：不抛错；不带类型记两次合并成 1 行 hits=2；带类型记两次也合并
// （空键 → 快路径退慢路径，R5 缺陷 8 回归点）；按原意图召回不到，exp_type list 统计被它影响且与行数一致。
await check('⑤ 控制字符-only intent：不带类型/带类型各记两次都合并 1 行 hits=2 + 召回不到 + exp_type 统计一致', () => {
  const dir = newDir('control-only-intent')
  const tools = toolsIn(dir)
  const record = toolIn(tools, 'exp_record')
  const recall = toolIn(tools, 'exp_recall')
  const typeTool = toolIn(tools, 'exp_type')
  const ctrlIntent = '\u0001\u0002\u0007'

  const first = record.execute({ intent: ctrlIntent, action: '控制字符残渣探针' })
  assert.equal(first.action, 'added', `控制字符-only intent 仍应可记录（既有契约），实际 ${first.action}`)
  assert.equal(first.typeName, '未分类', `不给类型应落未分类，实际 ${first.typeName}`)
  assert.equal(first.typeWarning, D1_WARNING, `未分类应给 D1 提示：${JSON.stringify(first.typeWarning)}`)
  const second = record.execute({ intent: ctrlIntent, action: '控制字符残渣探针' })
  assert.equal(second.action, 'updated', `同做法再记应合并（不得因空键新开一条），实际 ${second.action}`)
  assert.equal(second.id, first.id, `应合并到同一条：首条 ${first.id}，本次 ${second.id}`)
  assert.equal(second.hits, 2, `合并后 hits 应为 2，实际 ${second.hits}`)

  // 带显式类型：快路径的空键 gate 必须退回慢路径，否则会新开一条（R5 缺陷 8）。
  const typedFirst = record.execute({ intent: ctrlIntent, action: '控制字符带类型探针', typeName: '办公' })
  assert.equal(typedFirst.action, 'added', `带类型首条应新增，实际 ${typedFirst.action}`)
  assert.equal(typedFirst.typeName, '办公', `带类型首条应落「办公」，实际 ${typedFirst.typeName}`)
  const typedSecond = record.execute({ intent: ctrlIntent, action: '控制字符带类型探针', typeName: '办公' })
  assert.equal(typedSecond.action, 'updated', `空键时显式类型重记也必须合并（快路径应退慢路径），实际 ${typedSecond.action}`)
  assert.equal(typedSecond.id, typedFirst.id, `应合并到同一条：${typedFirst.id} vs ${typedSecond.id}`)
  assert.equal(typedSecond.hits, 2, `合并后 hits 应为 2，实际 ${typedSecond.hits}`)

  const rows = rowsOf(dir)
  // §24 已知局限：写侧仍会落 1 行不可见数据（拒绝写会破坏「不抛错」契约）。
  assert.equal(rows.length, 2, `应有 2 行（未分类 1 + 办公 1），实际 ${rows.length} 行：${rowDetail(rows)}`)
  for (const [label, id, typeName, hits] of [['未分类', first.id, '未分类', 2], ['办公', typedFirst.id, '办公', 2]]) {
    const row = rows.find((item) => item.id === id)
    assert.ok(row !== undefined, `${label}行应已落盘`)
    assert.equal(row.intent, ctrlIntent, `${label}行落库 intent 应与入参一致（只有控制字符），实际 ${JSON.stringify(row.intent)}`)
    assert.equal(row.typeName, typeName, `${label}行应落「${typeName}」，实际 ${row.typeName}`)
    assert.equal(row.hits, hits, `${label}行 hits 应为 ${hits}，实际 ${row.hits}`)
  }

  // 用同一串控制字符当查询意图：全库检索也不该把它当候选（它只在 recent 里可见）。
  const recalled = recall.execute({ intent: ctrlIntent, all: true })
  const candidates = Array.isArray(recalled.candidates) ? recalled.candidates : []
  assert.equal(candidates.length, 0, `按原意图召回不该有候选，实际 ${candidates.length} 条：${JSON.stringify(candidates)}`)
  const recentIds = (Array.isArray(recalled.recent) ? recalled.recent : []).map((item) => item && item.id)
  assert.ok(recentIds.includes(first.id), `未分类行应只在 recent 里可见：recent=${JSON.stringify(recentIds)}`)
  assert.ok(recentIds.includes(typedFirst.id), `办公行应只在 recent 里可见：recent=${JSON.stringify(recentIds)}`)
  // 回执 pending 只提醒本会话最近 2 条、且提醒次数超 TTL 的会转 skipped（§13 既有机制）：
  // 这里钉住「最新那条 pending 一定看得到」，较早的残渣行至少要在 recent 里可见（上面已断言）。
  const pendingIds = pendingIdsOf(recalled)
  assert.ok(pendingIds.includes(typedFirst.id), `办公行是 pending，应出现在回执 pending 里：${JSON.stringify(recalled.pending)}`)
  const defaultRecall = recall.execute({ intent: ctrlIntent })
  assert.equal((defaultRecall.candidates || []).length, 0, `默认召回同样不该给候选，实际 ${JSON.stringify(defaultRecall.candidates)}`)

  // exp_type list 的统计口径：计数含这些残渣行，且与库内同类型行数一致。
  const listed = typeTool.execute({ action: 'list' })
  assert.equal(listed.typeCount, 1, `除未分类外应有 1 个业务类型，实际 ${listed.typeCount}`)
  for (const name of ['未分类', '办公']) {
    const entry = typeEntryOf(listed, name)
    const expected = rows.filter((row) => row.typeName === name).length
    assert.ok(entry !== undefined, `exp_type list 应含「${name}」：${JSON.stringify(listed.types)}`)
    assert.equal(typeof entry.count, 'number', `「${name}」count 应是数字，实际 ${typeof entry.count}`)
    assert.equal(entry.count, expected, `「${name}」count 与库内行数不一致：count=${entry.count}、库内=${expected}`)
  }
  assert.equal(typeEntryOf(listed, '未分类').count, 1, `按 §24 已知局限未分类会计入统计：期望 1，实际 ${typeEntryOf(listed, '未分类').count}`)
})

// ⑥ 500 码点含 emoji 的 intent：写侧按码点截断（R5 缺陷 7 回归点），恰好 500 码点必须原样保留；
// 同做法重记两次合并为 1 条、hits=2。同一口径扩到 action 的 2000 码点边界：恰好 2000 原样、
// 2001 截到 2000 且收在字符边界（不劈代理项），截断前后同做法键同源（再记一次仍合并）。
await check('⑥ 500 码点 emoji intent 两次合并 1 条 hits=2 + 原样；action 2000/2001 码点边界不劈代理项', () => {
  const dir = newDir('emoji-boundaries')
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
  const row = rows.find((item) => item.id === first.id)
  assert.equal(row.hits, 2, `落盘 hits 应为 2，实际 ${row.hits}`)
  assert.equal(Array.from(row.intent).length, 500, `落库 intent 应保持 500 码点，实际 ${Array.from(row.intent).length}`)
  assert.equal(row.intent, emojiIntent, '落库 intent 必须与入参逐字符一致（不得截断/改写）')
  assert.equal(row.intent.split('😀').length - 1, 250, `500 码点里 250 个 emoji 应全部完好，实际 ${row.intent.split('😀').length - 1}`)
  assert.ok(!row.intent.includes('…'), '500 码点恰好未超上限，不该出现截断省略号「…」')

  // action 恰好 2000 码点（emoji）：必须原样，不得被多截一码点。
  const action2000 = mixedAt(2000)
  const exactIntent = 'R8 action 上限：恰好 2000 码点'
  const exact = record.execute({ intent: exactIntent, action: action2000 })
  assert.equal(exact.action, 'added', `2000 码点 action 首条应新增，实际 ${exact.action}`)
  const exactAgain = record.execute({ intent: exactIntent, action: action2000 })
  assert.equal(exactAgain.action, 'updated', `2000 码点 action 同做法重记应合并，实际 ${exactAgain.action}`)
  assert.equal(exactAgain.hits, 2, `2000 码点合并后 hits 应为 2，实际 ${exactAgain.hits}`)
  const exactRow = rowsOf(dir).find((item) => item.id === exact.id)
  assert.ok(exactRow !== undefined, '2000 码点那条应已落盘')
  assert.equal(Array.from(exactRow.action).length, 2000, `action 恰好 2000 码点应原样，实际 ${Array.from(exactRow.action).length}`)
  assert.equal(exactRow.action, action2000, 'action 恰好 2000 码点必须与入参逐字符一致')
  assert.ok(!exactRow.action.includes('…'), '恰好 2000 码点不该出现截断省略号「…」')

  // action 溢出 1 码点：按码点截到 2000（末尾「…」），不得劈出孤立代理项；同做法键同源，再记仍合并。
  const action2001 = mixedAt(2001)
  const overIntent = 'R8 action 上限：溢出 1 码点'
  const over = record.execute({ intent: overIntent, action: action2001 })
  assert.equal(over.action, 'added', `2001 码点 action 首条应新增，实际 ${over.action}`)
  const overRow = rowsOf(dir).find((item) => item.id === over.id)
  assert.ok(overRow !== undefined, '2001 码点那条应已落盘')
  assert.equal(Array.from(overRow.action).length, 2000, `按码点截断后应是 2000 码点，实际 ${Array.from(overRow.action).length}`)
  assert.ok(overRow.action.endsWith('…'), `截断应保留省略号结尾：${JSON.stringify(overRow.action.slice(-4))}`)
  assert.ok(!LONE_SURROGATE.test(overRow.action), `截断不得留下孤立代理项：${JSON.stringify(overRow.action.slice(-4))}`)
  const overAgain = record.execute({ intent: overIntent, action: action2001 })
  assert.equal(overAgain.action, 'updated', `2001 码点同做法重记应合并（键与落库同源），实际 ${overAgain.action}`)
  assert.equal(overAgain.id, over.id, `应合并到同一条：${over.id} vs ${overAgain.id}`)
  assert.equal(overAgain.hits, 2, `合并后 hits 应为 2，实际 ${overAgain.hits}`)
  assert.equal(rowsOf(dir).length, 3, `应共 3 行（500 intent 1 + 2000 action 1 + 2001 action 1），实际 ${rowsOf(dir).length}：${rowDetail(rowsOf(dir))}`)
})

// ⑦ usage 行：exp_record / exp_recall / exp_type 的每一行都必须能 JSON.parse，字段类型正确，
// 且 readUsage（会静默跳过坏行）读到的行数与原始行数一致——证明没有坏行被吞掉。
await check('⑦ usage 行：record/recall/exp_type 逐行 JSON.parse + 字段类型正确 + ids 与回执一致 + 日志文本有界', () => {
  const dir = newDir('usage-rows')
  const tools = toolsIn(dir)
  const record = toolIn(tools, 'exp_record')
  const recall = toolIn(tools, 'exp_recall')
  const typeTool = toolIn(tools, 'exp_type')
  const firstIntent = 'R8 usage 行探针：核对记录与召回的字段类型'
  const secondIntent = 'R8 usage 行探针：再记一条不同做法'

  const first = record.execute({ intent: firstIntent, action: '记录一条并召回', outcome: 'success', typeName: '测试迭代' })
  assert.equal(first.action, 'added', `第一条应新增，实际 ${first.action}`)
  const second = record.execute({ intent: secondIntent, action: '再记录一条不同做法' })
  assert.equal(second.action, 'added', `第二条应新增，实际 ${second.action}`)
  const recalled = recall.execute({ intent: firstIntent, limit: 3 })
  assert.ok(Array.isArray(recalled.candidates) && recalled.candidates.length >= 1, `前置：召回应至少有 1 条候选，实际 ${JSON.stringify(recalled.candidates)}`)
  const listed = typeTool.execute({ action: 'list' })
  assert.ok(Array.isArray(listed.types), `前置：exp_type list 应返回类型列表，实际 ${JSON.stringify(listed)}`)

  const lines = rawUsageLines(dir)
  assert.equal(lines.length, 4, `应有 4 行 usage（2 条 record + 1 条 recall + 1 条 exp_type），实际 ${lines.length}`)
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
    // exp_type 行不带 intent（只有 record/recall 带）；带了的必须是有界字符串。
    if (row.intent !== undefined) {
      assert.ok(isString(row.intent), `${label}.intent 应是字符串，实际 ${JSON.stringify(row.intent)}`)
      assert.ok(Array.from(row.intent).length <= 120, `${label}.intent 是有界日志文本（≤120 码点），实际 ${Array.from(row.intent).length}`)
    }
  }
  const times = rows.map((row) => Date.parse(row.at))
  assert.deepEqual(times, [...times].sort((left, right) => left - right), `usage 行应按写入顺序排列（时间非递减），实际 ${JSON.stringify(times)}`)

  const recordRows = rows.filter((row) => row.tool === 'exp_record')
  assert.equal(recordRows.length, 2, `exp_record 应有 2 行 usage，实际 ${recordRows.length}`)
  assert.deepEqual(recordRows.map((row) => row.op), ['added', 'added'], `两次记录都应是 added，实际 ${JSON.stringify(recordRows.map((row) => row.op))}`)
  for (const [index, row] of recordRows.entries()) {
    const label = `exp_record usage 第 ${index + 1} 行`
    assert.ok(isString(row.id) && row.id !== '', `${label}.id 应是非空字符串，实际 ${JSON.stringify(row.id)}`)
    assert.ok(isString(row.intent) && row.intent !== '', `${label}.intent 应是非空字符串，实际 ${JSON.stringify(row.intent)}`)
    assert.ok(isString(row.action), `${label}.action 应是字符串，实际 ${JSON.stringify(row.action)}`)
    assert.ok(isString(row.outcome), `${label}.outcome 应是字符串，实际 ${JSON.stringify(row.outcome)}`)
    assert.ok(isString(row.verdict), `${label}.verdict 应是字符串，实际 ${JSON.stringify(row.verdict)}`)
    assert.ok(isString(row.typeName), `${label}.typeName 应是字符串，实际 ${JSON.stringify(row.typeName)}`)
    assert.ok(isNumber(row.hits) && Number.isInteger(row.hits), `${label}.hits 应是整数，实际 ${JSON.stringify(row.hits)}`)
    assert.ok(isNumber(row.chars) && row.chars > 0, `${label}.chars 应是正数，实际 ${JSON.stringify(row.chars)}`)
  }
  assert.deepEqual(recordRows.map((row) => row.typeName), ['测试迭代', '未分类'], `usage 里的类型应是实际落库类型：${JSON.stringify(recordRows.map((row) => row.typeName))}`)
  assert.deepEqual(recordRows.map((row) => row.id), [first.id, second.id], 'usage 行应逐条对应回执 id')
  assert.deepEqual(recordRows.map((row) => row.hits), [first.hits, second.hits], 'usage 行 hits 应与回执一致')

  const recallRows = rows.filter((row) => row.tool === 'exp_recall')
  assert.equal(recallRows.length, 1, `exp_recall 应有 1 行 usage，实际 ${recallRows.length}`)
  const recallRow = recallRows[0]
  assert.ok(isString(recallRow.intent) && recallRow.intent !== '', `exp_recall usage.intent 应是非空字符串，实际 ${JSON.stringify(recallRow.intent)}`)
  assert.ok(isNumber(recallRow.candidates), `exp_recall usage.candidates 应是数字，实际 ${JSON.stringify(recallRow.candidates)}`)
  assert.equal(recallRow.candidates, recalled.candidates.length, `usage.candidates 应与回执候选数一致：usage=${recallRow.candidates}、回执=${recalled.candidates.length}`)
  assert.ok(isNumber(recallRow.neighbors), `exp_recall usage.neighbors 应是数字，实际 ${JSON.stringify(recallRow.neighbors)}`)
  assert.ok(isBoolean(recallRow.hit), `exp_recall usage.hit 应是布尔，实际 ${JSON.stringify(recallRow.hit)}`)
  assert.equal(recallRow.hit, recalled.candidates.length > 0, `usage.hit 应与是否真有候选一致：usage=${recallRow.hit}、回执=${recalled.candidates.length}`)
  assert.ok(isString(recallRow.mode), `exp_recall usage.mode 应是字符串，实际 ${JSON.stringify(recallRow.mode)}`)
  assert.ok(isBoolean(recallRow.cold), `exp_recall usage.cold 应是布尔，实际 ${JSON.stringify(recallRow.cold)}`)
  assert.ok(isString(recallRow.route) && recallRow.route !== '', `exp_recall usage.route 应是非空字符串，实际 ${JSON.stringify(recallRow.route)}`)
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
  assert.ok(isNumber(recallRow.chars) && recallRow.chars > 0, `exp_recall usage.chars 应是正数，实际 ${JSON.stringify(recallRow.chars)}`)

  const typeRows = rows.filter((row) => row.tool === 'exp_type')
  assert.equal(typeRows.length, 1, `exp_type 应有 1 行 usage，实际 ${typeRows.length}`)
  assert.equal(typeRows[0].op, 'list', `exp_type usage.op 应是 list，实际 ${JSON.stringify(typeRows[0].op)}`)
  assert.ok(isString(typeRows[0].target), `exp_type usage.target 应是字符串，实际 ${JSON.stringify(typeRows[0].target)}`)
})

// ⑧（新角度）usage 日志的 intent 也属于「落盘文本」：按约定有界（≤120）时，截断点必须收在字符边界，
// 不得留下孤立代理码元（半个 emoji）——库内字段、brief、note、技能元数据都已按码点收口，日志层同一口径。
await check('⑧ usage 超长 emoji intent 截断：≤120 且有界，不得劈出孤立代理码元', () => {
  const dir = newDir('usage-emoji-cut')
  const record = toolIn(toolsIn(dir), 'exp_record')
  const intent = `a${'😀'.repeat(300)}`
  assert.equal(Array.from(intent).length, 301, '前置：构造的意图应是 301 码点（1 ASCII + 300 emoji）')
  assert.equal(intent.length, 601, '前置：UTF-16 码元数应是 601（emoji 占 2 单元）')

  const receipt = record.execute({ intent, action: 'usage 截断探针' })
  assert.equal(receipt.action, 'added', `首条应新增，实际 ${receipt.action}`)
  const lines = rawUsageLines(dir)
  assert.equal(lines.length, 1, `应有 1 行 usage，实际 ${lines.length}`)
  const parsed = JSON.parse(lines[0])
  assert.equal(typeof parsed.intent, 'string', `usage.intent 应是字符串，实际 ${typeof parsed.intent}`)
  assert.ok(Array.from(parsed.intent).length <= 120, `usage.intent 应有界（≤120 码点），实际 ${Array.from(parsed.intent).length}`)
  assert.ok(intent.startsWith(parsed.intent), 'usage.intent 应是原意图的前缀（只截不改写）')
  assert.ok(!LONE_SURROGATE.test(parsed.intent), `usage.intent 截断不得留下孤立代理码元（半个 emoji）：尾部码点 ${JSON.stringify(Array.from(parsed.intent).slice(-4))}（码点 ${Array.from(parsed.intent).length} / UTF-16 ${parsed.intent.length}）`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
