/**
 * 迭代 0.21.3 · 第 5 轮 · 黑盒（只走 engram_record / engram_recall 工具入口）
 *
 * 验的是 0.21.3「主分类口径 + R1/R2 缺陷修复」的**纠正闭环**：
 * 计划书-标签分类与召回治理 v1.2 §0.1（D1~D4 定稿）、§14（九项定案）、§21、§22、§23。
 *
 * 本轮角度（任务书要求 ①~⑦ 覆盖，可增不可减）：
 * ① 纠正闭环 A：不给类型记 → 未分类；再带正确 typeName 重记同一 intent+action →
 *    updated、id 不变、hits=2、类型改对；并核对第二记具备分片快路径条件（manifest + 同做法键索引）。
 * ② 纠正闭环 B：先记成错类型（工作台整理）→ 带正确类型（内容）重记 → updated、hits 累加、库里只剩 1 条。
 * ③ 反例：两次都给相同 typeName → 仍是 updated（幂等不许被纠正闭环改坏）。
 * ④ 反例：taskId 不同 / kind 不同 / stepIndex 不同 → 必须新增，不许合并；同 taskId 重记仍 updated。
 * ⑤ 自动记录（origin=auto）不给类型 → 归族后不会误合并/改写手动记录的那条。
 * ⑥ typeName='通用' → 未分类 + §0.1 D1 定稿提示，不新建「通用」类型。
 * ⑦ 类型上限 rejected 后带正确 typeName 重记：回执仍是原因式提示，且旧条不被改坏。
 * ⑧ 增测：纠正后的类型会被**后续不带类型**的同做法重记继承——纠正不是一次性的，hits 继续累加。
 *
 * 与第 4 轮的关系：角度同源，但**全部换用新的临时数据目录、新的业务文本与不同主分类名独立重跑**，
 * 并在 ⑧ 补一条 R4 没覆盖的接缝（纠正后归属继承 + usage 落盘口径）。
 *
 * 黑盒纪律：行为只经工具 execute() 观察；落盘只读 store（类型表 / 经验行）、manifest（分片入口）
 * 与 usage.jsonl 做断言，不 import / 不直接调用 upsertExperience、resolveTypeForRecord 这类
 * 内核内部函数。文案判据从计划书正文取，不复制「我以为的」。
 *
 * Run: node kernel/tests/iter-0213-r5-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildTools } from '../tools.js'
import { readStore, readUsage, visibleExperiences } from '../store.js'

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

const newDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r5-${tag}-`))
const toolsIn = (dir, config = {}) => buildTools(defineTool, { dataDir: dir, ...config })
const recordIn = (tools) => tools.find((tool) => tool.name === 'engram_record')
const rowsOf = (dir) => visibleExperiences(readStore(dir))
const typeNamesOf = (dir) => readStore(dir).types.map((type) => type.name)
const typeIdOf = (dir, name) => {
  const type = readStore(dir).types.find((entry) => entry.name === name)
  return type === undefined ? '' : type.id
}
const rowDetail = (rows) => rows.map((row) => `${row.id}:${row.typeName}:hits=${row.hits}`).join(' | ')
const manifestOf = (dir) => {
  const file = path.join(dir, 'manifest.json')
  if (!fs.existsSync(file)) return null
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

// §0.1 D1 定稿的「缺省回执」原文从计划书取；`typeName` 的反引号是 Markdown 装饰，去掉再比。
const PLAN_PATH = fileURLToPath(new URL('../../归档/计划书-2026-12-11/计划书/计划书-标签分类与召回治理-2026-11-14.md', import.meta.url))
const planText = fs.readFileSync(PLAN_PATH, 'utf8')
const hintLine = planText.split(/\r?\n/).find((line) => line.includes('缺省回执（未命中类型时）'))
const hintMatch = /「([^」]+)」/.exec(hintLine || '')
const D1_WARNING = (hintMatch === null ? '' : hintMatch[1]).replace(/`/g, '').trim()

console.log('计划书 §0.1 定稿缺省回执：')
console.log(`  「${D1_WARNING}」`)
console.log('')

// ① 纠正闭环 A：未分类 → 补正确 typeName 重记同一 intent+action。
// 验收：updated、id 不变、hits=2、类型改对、旧提示消失、库里仍 1 条；
// 另核对第二记具备分片快路径条件（R1 修复的同做法键索引在 manifest 里）。
await check('① 闭环 A：未分类 → 补正确 typeName 重记 → updated + id 不变 + hits=2 + 类型改对', () => {
  assert.ok(D1_WARNING.includes('本条未分类') && D1_WARNING.includes('typeName'), `计划书文案提取失败：${D1_WARNING}`)
  const dir = newDir('loop-a')
  const record = recordIn(toolsIn(dir))
  const intent = 'R5 闭环甲：把一条没有主分类的验收经验补分类'
  const action = '先不给类型记录，再照回执补「测试与验收」重记同一做法'

  const first = record.execute({ intent, action, outcome: 'success' })
  assert.equal(first.action, 'added', `首条应是新增，实际 ${first.action}`)
  assert.equal(first.typeName, '未分类', `首条应未分类，实际 ${first.typeName}`)
  assert.equal(first.typeWarning, D1_WARNING, `首条应给 §0.1 D1 定稿提示：${JSON.stringify(first.typeWarning)}`)
  assert.equal(first.routedCluster, undefined, `手动记录不该带 routedCluster：${JSON.stringify(first.routedCluster)}`)

  // 前置（盘面）：分片入口在，且同做法键索引已写——第二记才会走快路径而不是退回全量。
  const manifest = manifestOf(dir)
  assert.ok(manifest !== null, '首条落盘后应有 manifest.json（分片库入口）')
  assert.ok(manifest.taskIndex !== null && typeof manifest.taskIndex === 'object', `manifest.taskIndex 应已建立，实际 ${JSON.stringify(manifest.taskIndex)}`)
  assert.ok(Object.keys(manifest.taskIndex).length >= 1, `manifest.taskIndex 应至少登记本文 1 个同做法键，实际 ${Object.keys(manifest.taskIndex).length}`)

  const second = record.execute({ intent, action, outcome: 'success', typeName: '测试与验收' })
  assert.equal(second.action, 'updated', `补 typeName 应就地更新（旧 id=${first.id}），实际 action=${second.action}、id=${second.id}`)
  assert.equal(second.id, first.id, `应更新同一条：首条 ${first.id}，本次 ${second.id}`)
  assert.equal(second.hits, 2, `就地更新应累加 hits=2，实际 ${second.hits}`)
  assert.equal(second.typeName, '测试与验收', `类型应改对，实际 ${second.typeName}`)
  assert.equal(second.typeWarning, undefined, `补上类型后不该再提示未分类：${second.typeWarning}`)
  // 新类型是在快路径上建的：slow 路径会报 typeCreated，快路径也必须报（R3 缺陷 2 的回归点）。
  assert.equal(second.typeCreated, true, `快路径新建类型应回执 typeCreated=true，实际 ${second.typeCreated}`)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 1, `闭环后应仍是一条经验，实际 ${rows.length} 条：${rowDetail(rows)}`)
  assert.equal(rows[0].id, first.id, `留下的必须是原来那条：期望 ${first.id}，实际 ${rows[0].id}`)
  assert.notEqual(rows[0].typeId, 'ty_other', `类型 id 应不再是 ty_other，实际 ${rows[0].typeId}`)
  assert.equal(rows[0].typeName, '测试与验收', `唯一那条应挂到「测试与验收」，实际 ${rows[0].typeName}`)
  assert.equal(rows[0].hits, 2, `落盘 hits 也应是 2，实际 ${rows[0].hits}`)
  assert.equal(typeNamesOf(dir).filter((name) => name === '测试与验收').length, 1, `「测试与验收」类型只该建一个：${typeNamesOf(dir).join('、')}`)
})

// ② 纠正闭环 B：先记成错类型（工作台整理）→ 带正确类型（内容）重记。
// 验收：updated、id 不变、hits 累加、库里只剩 1 条；错类型下不再挂这条。
await check('② 闭环 B：工作台整理 → 内容 重记 → updated + id 不变 + hits 累加 + 库里只剩 1 条', () => {
  const dir = newDir('loop-b')
  const record = recordIn(toolsIn(dir))
  const intent = 'R5 闭环乙：把一条归错主分类的整理经验改到内容'
  const action = '先按「工作台整理」记，再带「内容」重记同一 intent+action'

  const wrong = record.execute({ intent, action, outcome: 'success', typeName: '工作台整理' })
  assert.equal(wrong.action, 'added', `首条应是新增，实际 ${wrong.action}`)
  assert.equal(wrong.typeName, '工作台整理', `首条应落到错类型，实际 ${wrong.typeName}`)
  assert.equal(wrong.typeCreated, true, '首条应把「工作台整理」建出来（前置：错类型确实存在过）')
  const wrongTypeId = typeIdOf(dir, '工作台整理')

  const right = record.execute({ intent, action, outcome: 'success', typeName: '内容' })
  assert.equal(right.action, 'updated', `带正确类型重记应就地更新（旧 id=${wrong.id}），实际 action=${right.action}、id=${right.id}`)
  assert.equal(right.id, wrong.id, `应更新同一条：首条 ${wrong.id}，本次 ${right.id}`)
  assert.equal(right.hits, 2, `hits 应累加到 2，实际 ${right.hits}`)
  assert.equal(right.typeName, '内容', `类型应改对，实际 ${right.typeName}`)
  assert.equal(right.typeWarning, undefined, `类型改对后不该有未分类提示：${right.typeWarning}`)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 1, `纠正后库里应只剩 1 条经验，实际 ${rows.length} 条：${rowDetail(rows)}`)
  assert.equal(rows[0].id, wrong.id, `留下的必须是原来那条：期望 ${wrong.id}，实际 ${rows[0].id}`)
  assert.equal(rows[0].typeName, '内容', `那条应挂在「内容」，实际 ${rows[0].typeName}`)
  assert.notEqual(rows[0].typeId, wrongTypeId, '落盘 typeId 应换成「内容」的，而不是还挂在错类型下')
  assert.equal(rows[0].typeId, typeIdOf(dir, '内容'), `落盘 typeId 应是「内容」的类型 id：期望 ${typeIdOf(dir, '内容')}，实际 ${rows[0].typeId}`)
  assert.equal(rows[0].hits, 2, `落盘 hits 也应是 2，实际 ${rows[0].hits}`)
  assert.ok(!rows.some((row) => row.typeName === '工作台整理'), `错类型下不该还留着这条：${rowDetail(rows)}`)
})

// ③ 反例：两次都给相同 typeName → 仍 updated，别为了纠正闭环把幂等改坏。
await check('③ 反例：两次都给相同 typeName → 仍是 updated + hits=2 + 只有 1 条', () => {
  const dir = newDir('idempotent')
  const record = recordIn(toolsIn(dir))
  const intent = 'R5 反例丙：同类型重记应保持幂等'
  const action = '同一 intent+action+typeName 连记两次'

  const first = record.execute({ intent, action, outcome: 'success', typeName: '开发' })
  const second = record.execute({ intent, action, outcome: 'success', typeName: '开发' })
  assert.equal(first.action, 'added', `首条应是新增，实际 ${first.action}`)
  assert.equal(second.action, 'updated', `同类型重记应仍是 updated，实际 ${second.action}`)
  assert.equal(second.id, first.id, `应更新同一条：首条 ${first.id}，本次 ${second.id}`)
  assert.equal(second.hits, 2, `hits 应累加到 2，实际 ${second.hits}`)
  assert.equal(second.typeName, '开发', `类型应保持「开发」，实际 ${second.typeName}`)
  assert.equal(second.typeWarning, undefined, `同类型重记不该出现未分类提示：${second.typeWarning}`)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 1, `幂等重记后应仍 1 条，实际 ${rows.length} 条：${rowDetail(rows)}`)
  assert.equal(rows[0].hits, 2, `落盘 hits 应是 2，实际 ${rows[0].hits}`)
  assert.equal(rows[0].typeName, '开发', `落盘类型应保持「开发」，实际 ${rows[0].typeName}`)
})

// ④ 反例：taskId / kind / stepIndex 任一不同 → 必须新增；同 taskId 重记仍 updated（对照组）。
await check('④ 反例：taskId 不同 / kind 不同 / stepIndex 不同必须新增，同 taskId 仍 updated', () => {
  const dir = newDir('task-shape')
  const record = recordIn(toolsIn(dir))
  const intent = 'R5 反例丁：任务结构不同不许合并'
  const action = '同一 intent+action 换 taskId / kind / stepIndex'

  const a = record.execute({ intent, action, outcome: 'success', typeName: '开发', taskId: 'r5-t1' })
  const b = record.execute({ intent, action, outcome: 'success', typeName: '开发', taskId: 'r5-t2' })
  assert.equal(a.action, 'added', `taskId=r5-t1 应新增，实际 ${a.action}`)
  assert.equal(b.action, 'added', `taskId=r5-t2 应新增，实际 ${b.action}`)
  assert.notEqual(b.id, a.id, `不同 taskId 不许合并：${a.id} vs ${b.id}`)
  assert.equal(a.hits, 1, `r5-t1 的 hits 应保持 1，实际 ${a.hits}`)
  assert.equal(b.hits, 1, `r5-t2 的 hits 应为 1，实际 ${b.hits}`)

  // 对照组：同一 taskId 再记一次必须仍能就地更新（证明不是「把合并整个关了」）。
  const againA = record.execute({ intent, action, outcome: 'success', typeName: '开发', taskId: 'r5-t1' })
  assert.equal(againA.action, 'updated', `同 taskId 重记应 updated，实际 ${againA.action}`)
  assert.equal(againA.id, a.id, `同 taskId 应更新 r5-t1（${a.id}），实际 ${againA.id}`)
  assert.equal(againA.hits, 2, `r5-t1 的 hits 应累加到 2，实际 ${againA.hits}`)

  const step1 = record.execute({ intent, action, outcome: 'success', typeName: '开发', taskId: 'r5-s', kind: 'step', stepIndex: 1, stepTotal: 2 })
  const step2 = record.execute({ intent, action, outcome: 'success', typeName: '开发', taskId: 'r5-s', kind: 'step', stepIndex: 2, stepTotal: 2 })
  assert.equal(step1.action, 'added', `step1 应新增，实际 ${step1.action}`)
  assert.equal(step2.action, 'added', `step2 应新增，实际 ${step2.action}`)
  assert.notEqual(step2.id, step1.id, `stepIndex 不同不许合并：${step1.id} vs ${step2.id}`)
  assert.equal(step1.hits, 1, `step1 的 hits 应保持 1，实际 ${step1.hits}`)
  assert.equal(step2.hits, 1, `step2 的 hits 应为 1，实际 ${step2.hits}`)

  const asTask = record.execute({ intent, action, outcome: 'success', typeName: '开发', taskId: 'r5-s' })
  assert.equal(asTask.action, 'added', `kind 不同（task vs step）应新增，实际 ${asTask.action}`)
  assert.notEqual(asTask.id, step1.id, '整条 task 不许合并进 step1')
  assert.notEqual(asTask.id, step2.id, '整条 task 不许合并进 step2')

  const rows = rowsOf(dir)
  assert.equal(rows.length, 5, `r5-t1 / r5-t2 / step1 / step2 / task 应各一条，实际 ${rows.length} 条：${rowDetail(rows)}`)
  const savedSteps = rows.filter((row) => row.kind === 'step').sort((left, right) => left.stepIndex - right.stepIndex)
  assert.deepEqual(savedSteps.map((row) => row.stepIndex), [1, 2], `两条 step 的 stepIndex 应是 1、2，实际 ${savedSteps.map((row) => row.stepIndex).join(',')}`)
  assert.equal(rows.filter((row) => row.kind !== 'step').length, 3, `应有 3 条整条任务（含 r5-t1 被更新那条），实际 ${rows.filter((row) => row.kind !== 'step').length}`)
})

// ⑤ 自动记录（origin=auto）不给类型 → 引擎归族；归族结果不许改写/吞掉手动记录的那条。
// 两边都走 pending（自动记录的真实形态），排除「成败符号不同」这个不合并的干扰项；
// 手动条的 action 故意与簇内种子不同，避免触发「没给类型时继承同做法归属」。
await check('⑤ 自动记录归族后不许误合并手动记录的那条（手动条类型/命中数都不许被改写）', () => {
  const dir = newDir('auto-never-merge-manual')
  const record = recordIn(toolsIn(dir, { autoRouteMinScore: 0.03 }))
  const seedIntent = 'R5 环境核对：回执三态探针'
  const seedAction = '只走工具入口核对回执'
  for (const index of [1, 2, 3]) {
    const seed = record.execute({ intent: seedIntent, action: seedAction, outcome: 'success', typeName: '测试迭代', context: ['代码', '校验'], taskId: `r5-seed-${index}` })
    assert.equal(seed.typeName, '测试迭代', `种子第 ${index} 条应落「测试迭代」，实际 ${seed.typeName}（warning=${seed.typeWarning}）`)
  }

  const manualAction = '自动记录与手动记录同做法'
  const manual = record.execute({ intent: seedIntent, action: manualAction })
  assert.equal(manual.action, 'added', `手动条应新增，实际 ${manual.action}`)
  assert.equal(manual.typeName, '未分类', `手动不给类型应落未分类，实际 ${manual.typeName}`)
  assert.equal(manual.typeWarning, D1_WARNING, `手动未分类应给 §0.1 D1 定稿提示：${JSON.stringify(manual.typeWarning)}`)
  const before = rowsOf(dir)

  const auto = record.execute({ intent: seedIntent, action: manualAction, origin: 'auto' })
  // 前置：自动记录必须真的归了族（否则「不误合并」是空断言）。
  assert.ok(auto.routedCluster !== undefined, `前置：自动记录应归族并带 routedCluster，实际 ${JSON.stringify(auto)}`)
  assert.notEqual(auto.typeName, '未分类', `前置：自动记录应归到具体类型，实际 ${auto.typeName}`)
  assert.notEqual(auto.routedCluster.name, '未分类', `前置：路由结果不该是未分类簇：${JSON.stringify(auto.routedCluster)}`)
  assert.equal(auto.typeName, auto.routedCluster.name, `回执类型应是路由簇名：typeName=${auto.typeName}、route=${auto.routedCluster.name}`)
  assert.equal(auto.typeCreated, undefined, `路由类型已存在，不该报新建：${auto.typeCreated}`)

  const after = rowsOf(dir)
  const manualAfter = after.find((row) => row.id === manual.id)
  const autoAfter = after.find((row) => row.id === auto.id)
  const problems = []
  if (auto.action !== 'added') problems.push(`自动记录应新增、不得改手动条，实际 action=${auto.action}`)
  if (auto.id === manual.id) problems.push('自动记录复用了手动条 id：两者应是不同两行')
  if (after.length !== before.length + 1) problems.push(`应比自动记录前多 1 条：前 ${before.length}、后 ${after.length}`)
  if (manualAfter === undefined) problems.push('手动条在自动记录后消失了')
  if (manualAfter !== undefined && manualAfter.typeName !== '未分类') problems.push(`手动条类型被改写：应为「未分类」，实际「${manualAfter.typeName}」`)
  if (manualAfter !== undefined && manualAfter.hits !== 1) problems.push(`手动条 hits 被改写：应为 1，实际 ${manualAfter.hits}`)
  if (autoAfter === undefined) problems.push('自动记录那条没有落盘')
  if (autoAfter !== undefined && autoAfter.typeName !== auto.routedCluster.name) problems.push(`自动条落盘类型不是路由簇名：row=${autoAfter.typeName}、route=${auto.routedCluster.name}`)
  if (autoAfter !== undefined && autoAfter.typeId !== auto.routedCluster.clusterId) problems.push(`自动条落盘 typeId 不是路由簇 id：row=${autoAfter.typeId}、route=${auto.routedCluster.clusterId}`)
  assert.deepEqual(problems, [], `自动记录归族后误合并/改写（auto=${auto.id}/${auto.typeName}/${auto.action}，manual=${manual.id}/${manualAfter && manualAfter.typeName}/hits=${manualAfter && manualAfter.hits}）：\n       - ${problems.join('\n       - ')}\n       库内可见行=[${rowDetail(after)}]`)
})

// ⑥ 通用词「通用」→ 未分类 + D1 定稿提示，不新建同名类型（R1 缺陷 3 回归）。
await check("⑥ typeName='通用' → 未分类 + D1 定稿提示，不新建「通用」类型", () => {
  const dir = newDir('generic')
  const record = recordIn(toolsIn(dir))
  const out = record.execute({ intent: 'R5 通用词回归：把类型填成通用', action: 'typeName 填「通用」', outcome: 'success', typeName: '通用' })
  assert.equal(out.typeName, '未分类', `「通用」应归未分类，实际 ${out.typeName}`)
  assert.equal(out.typeWarning, D1_WARNING, `「通用」应给 §0.1 D1 定稿提示：${JSON.stringify(out.typeWarning)}`)
  assert.equal(out.typeCreated, undefined, '「通用」不该新建类型')
  const store = readStore(dir)
  assert.ok(!store.types.some((type) => type.name === '通用'), `类型表里不该出现「通用」：${typeNamesOf(dir).join('、')}`)
  assert.ok(rowsOf(dir).every((row) => row.typeName === '未分类'), `这条应落未分类：${rowDetail(rowsOf(dir))}`)
})

// ⑦ 类型上限 rejected 后带正确 typeName 重记：
// rejected 回执仍是原因式（不是 D1 的「本条未分类」），重记能就地改对，旧条不被改坏。
await check('⑦ 类型上限 rejected → 带正确 typeName 重记 → updated + 类型改对，旧条不被改坏', () => {
  const dir = newDir('max-types')
  const record = recordIn(toolsIn(dir, { maxTypes: 1 }))
  const legal = record.execute({ intent: 'R5 上限回归：先建唯一合法类型', action: '建「数据清洗」', outcome: 'success', typeName: '数据清洗' })
  assert.equal(legal.typeName, '数据清洗', `合法类型应建成，实际 ${legal.typeName}（warning=${legal.typeWarning}）`)

  const intent = 'R5 上限回归：rejected 后补正确类型'
  const action = '先给超限类型，再带已有「数据清洗」重记'
  const rejected = record.execute({ intent, action, outcome: 'success', typeName: '网络排查' })
  const rejectedWarning = String(rejected.typeWarning || '')
  assert.equal(rejected.action, 'added', `首次记录应新增，实际 ${rejected.action}`)
  assert.equal(rejected.typeName, '未分类', `超限类型应落未分类，实际 ${rejected.typeName}`)
  assert.equal(rejected.typeCreated, undefined, '超限时不该建类型')
  assert.ok(rejectedWarning.includes('已归「未分类」'), `rejected 回执应是原因式（含「已归『未分类』」），实际：${JSON.stringify(rejected.typeWarning)}`)
  assert.ok(rejectedWarning.includes('类型上限 1'), `rejected 回执应说明原因（类型上限 1），实际：${JSON.stringify(rejected.typeWarning)}`)
  assert.ok(!rejectedWarning.includes('本条未分类'), `rejected 回执不该混入 D1 的「本条未分类」：${JSON.stringify(rejected.typeWarning)}`)
  assert.ok(!rejectedWarning.includes('能分就再补一次'), `rejected 回执不该混入「能分就再补一次」：${JSON.stringify(rejected.typeWarning)}`)
  assert.ok(!typeNamesOf(dir).includes('网络排查'), `超限类型不该落进类型表：${typeNamesOf(dir).join('、')}`)

  const fixed = record.execute({ intent, action, outcome: 'success', typeName: '数据清洗' })
  assert.equal(fixed.action, 'updated', `带已有正确类型重记应就地更新（旧 id=${rejected.id}），实际 action=${fixed.action}、id=${fixed.id}`)
  assert.equal(fixed.id, rejected.id, `应更新 rejected 那条：${rejected.id} vs ${fixed.id}`)
  assert.equal(fixed.hits, 2, `hits 应累加到 2，实际 ${fixed.hits}`)
  assert.equal(fixed.typeName, '数据清洗', `类型应改对，实际 ${fixed.typeName}`)
  assert.equal(fixed.typeWarning, undefined, `改对后不该再有 rejected 提示：${fixed.typeWarning}`)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 2, `应只有「合法首条 + 纠正后这条」两条经验，实际 ${rows.length} 条：${rowDetail(rows)}`)
  const legalAfter = rows.find((row) => row.id === legal.id)
  assert.ok(legalAfter !== undefined, '合法首条不该被改坏/顶掉')
  assert.equal(legalAfter.typeName, '数据清洗', `合法首条类型被改坏：${legalAfter.typeName}`)
  assert.equal(legalAfter.hits, 1, `合法首条 hits 被改坏：${legalAfter.hits}`)
  assert.equal(rows.filter((row) => row.id === rejected.id).length, 1, 'rejected 那条应还在（被就地纠正，不是新开一条）')
  assert.equal(rows.find((row) => row.id === rejected.id).typeName, '数据清洗', 'rejected 那条应已被就地改到「数据清洗」')
  assert.ok(!typeNamesOf(dir).includes('网络排查'), `类型表不该出现「网络排查」：${typeNamesOf(dir).join('、')}`)
})

// ⑧ 增测：纠正后的类型要被后续「不带类型」的同做法重记继承（纠正不是一次性的）。
// 验的是 effectiveType / 继承归属这条接缝：第二次纠正后，第三次不给 typeName 不能退回未分类，
// 也不能给出「本条未分类」提示；hits 继续累加，usage 行与落盘类型一致。
await check('⑧ 增测：纠正后的类型被后续不带类型重记继承（不回退未分类，hits 继续累加）', () => {
  const dir = newDir('after-fix-inherit')
  const record = recordIn(toolsIn(dir))
  const intent = 'R5 增测：纠正后的归属要留在后续重记里'
  const action = '未分类 → 补「内容」→ 再不带类型重记一次'

  const first = record.execute({ intent, action, outcome: 'success' })
  assert.equal(first.typeName, '未分类', `首次应未分类，实际 ${first.typeName}`)
  assert.equal(first.typeWarning, D1_WARNING, `首次应给 §0.1 D1 定稿提示：${JSON.stringify(first.typeWarning)}`)

  const fixed = record.execute({ intent, action, outcome: 'success', typeName: '内容' })
  assert.equal(fixed.action, 'updated', `补「内容」应就地更新，实际 ${fixed.action}`)
  assert.equal(fixed.id, first.id, `应更新首条：${first.id} vs ${fixed.id}`)
  assert.equal(fixed.hits, 2, `补类型后 hits 应是 2，实际 ${fixed.hits}`)
  assert.equal(fixed.typeName, '内容', `类型应改对，实际 ${fixed.typeName}`)

  const third = record.execute({ intent, action, outcome: 'success' })
  assert.equal(third.action, 'updated', `纠正后不带类型重记应仍就地更新，实际 ${third.action}`)
  assert.equal(third.id, first.id, `应还是同一条：期望 ${first.id}，实际 ${third.id}`)
  assert.equal(third.hits, 3, `hits 应继续累加到 3，实际 ${third.hits}`)
  assert.equal(third.typeName, '内容', `应继承纠正后的「内容」，实际退回 ${third.typeName}`)
  assert.equal(third.typeWarning, undefined, `继承到确立归属后不该再报未分类：${third.typeWarning}`)

  const rows = rowsOf(dir)
  assert.equal(rows.length, 1, `三条记录应始终只 1 条，实际 ${rows.length} 条：${rowDetail(rows)}`)
  assert.equal(rows[0].typeName, '内容', `落盘类型应是「内容」，实际 ${rows[0].typeName}`)
  assert.equal(rows[0].hits, 3, `落盘 hits 应是 3，实际 ${rows[0].hits}`)

  // usage.jsonl 与落盘同口径：最后一行 engram_record 报的就是纠正后的类型/命中数。
  const recordRows = readUsage(dir, 1000).filter((row) => row.tool === 'engram_record')
  const lastUsage = recordRows[recordRows.length - 1]
  assert.ok(lastUsage !== undefined, 'usage.jsonl 应至少有一条 engram_record 行')
  assert.equal(lastUsage.op, 'updated', `最后一条 usage 应是 updated，实际 ${lastUsage.op}`)
  assert.equal(lastUsage.typeName, '内容', `最后一条 usage 的类型应是「内容」，实际 ${lastUsage.typeName}`)
  assert.equal(lastUsage.hits, 3, `最后一条 usage 的 hits 应是 3，实际 ${lastUsage.hits}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
