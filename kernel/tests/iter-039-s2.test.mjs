/**
 * 0.39 第二轮模拟真实使用（S39-2）：一条经验从「记录 → 隔天找族 → 归并错族 → 换词重试」的完整流程。
 *
 * 与第一轮（iter-039-s1：族多到列不全时只搜不列全）不同，这一轮走真实使用里的族生命周期：
 *   1) 模型先记一条新经验：动作写具体（「先跑探针统计族搜索命中率…」），engram_record **不显式给 family**，
 *      族按动作推导；再给该族登记方向标签，第二条经验用 context 带上这个方向。
 *   2) 「隔天」换一个工具实例（同一个临时库）模拟模型不记得族名：只用任务描述
 *      `engram_family list query=<描述>` 搜回族，再用搜到的族名 `engram_recall({family})` 取到刚记的经验。
 *   3) 模型记错族（多建了 3 个近义族）后用 merge / rename 并掉，再搜：命中里只剩一个族，
 *      被并族的经验全部还能按族取到，复记旧族名也不会复活出幽灵族。
 *   4) 提示段 + 工具描述要把「怎么搜 / 怎么读」教全：含「不知族名先 list query」「对象=描述+族+方向」
 *      「routes[].family 是本次命中的族名」，且不再出现旧口径「动词+对象」。
 *   5) 搜不到不是 bug：无关 query 返回空（不硬凑、不抛错），换一个同义词命中同一族；文档也明确教「换关键词再搜」。
 *
 * 夹具只用 mkdtemp 造的临时目录（.exp），不读写真实库；被测代码只读，不改 kernel/client。
 * Run: node kernel/tests/iter-039-s2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes, renderHint } from '../core.js'

let passed = 0
let failed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    const detail = error && error.message ? error.message : String(error)
    const stack = error && error.stack ? String(error.stack).split('\n').slice(1, 4).join('\n       ') : ''
    failures.push({ name, detail, stack })
    console.log(`  FAIL ${name}`)
    console.log(`       期望/实际：${detail}`)
    if (stack !== '') console.log(`       ${stack}`)
  }
}

/* -------------------------------------------------------------------------- */
/* 夹具：临时数据目录 + 按插件首次启动的方式初始化（绝不碰真实库）              */
/* -------------------------------------------------------------------------- */

const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')

let base = ''
let dataDir = ''
let tools = null

const call = (name, args = {}) => {
  assert.ok(tools !== null, '夹具未初始化，无法调用工具')
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool !== undefined, `工具不存在：${name}`)
  return tool.execute(args)
}

const rebuildTools = () => {
  // 「隔天」：同一个库、新的一次工具实例（模拟新进程里重新建工具面），不依赖上一实例的内存。
  tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
}

try {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-039-s2-realuse-'))
  dataDir = path.join(base, '.exp')
  ensureDefaultTypes(dataDir) // plugin.js 首次启动干的同一件事
  rebuildTools()
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}

/** 播种阶段的异常不直接抛穿，统一收进 seedProblems，让对应 check 报出来。 */
const seedProblems = []
const attempt = (label, fn) => {
  try {
    return fn()
  } catch (error) {
    seedProblems.push(`${label}：${error && error.message ? error.message : error}`)
    return null
  }
}

const round = (value) => Number(value)
const familiesOf = (receipt) => (Array.isArray(receipt && receipt.families) ? receipt.families : [])
const familyNames = (receipt) => familiesOf(receipt).map((item) => item.family)
const candidateIds = (receipt) => (Array.isArray(receipt && receipt.candidates) ? receipt.candidates : []).map((item) => item.id)
const listShape = (receipt) => familiesOf(receipt).map((item) => ({ family: item.family, count: Number(item.count) }))

/* -------------------------------------------------------------------------- */
/* 步骤 1：记一条新经验（族按动作推导）+ 方向标签                               */
/* -------------------------------------------------------------------------- */

const FAMILY = '跑探针'
const DIRECTION = '命中率基线'
const OLD_A = '命中率探针'
const OLD_B = '统计命中率'
const OLD_C = '跑命中率基线'

/** 历史库里已有的 5 个族：只当背景，让「族多到不是一眼看全」成立。 */
const DECOYS = [
  ['备份数据', '备份经验库再动结构', '打包到备份目录后校验条数'],
  ['解析 asar', '解析宿主 asar 里的入口', '按偏移读入口再核对模块'],
  ['改 provider', '改记忆提供者的设置', '先读映射再改数据目录'],
  ['部署插件', '把插件装到桌面 profile', '先打包再装到目标 profile'],
  ['整理笔记', '整理会议笔记成纪要', '按结论与待办重排'],
]
const DECOY_FAMILIES = DECOYS.map((item) => item[0])
for (const [family, intent, action] of DECOYS) {
  attempt(`预置族「${family}」`, () => call('engram_record', {
    intent,
    action,
    outcome: 'success',
    typeName: '开发',
    family,
  }))
}

// 第一条：不显式给 family，族由「具体动作」推导（动作里有「探针」）。
const FIRST_INTENT = '评估族搜索命中率（真实使用样本 20 条）'
const FIRST_ACTION = '先跑探针统计族搜索命中率，再按缺口补 query 词'
const r1 = attempt('第一条新经验', () => call('engram_record', {
  intent: FIRST_INTENT,
  action: FIRST_ACTION,
  outcome: 'success',
  typeName: '开发',
}))
const listAfterFirst = attempt('第一次记录后的族列表', () => call('engram_family', { action: 'list' }))

// 方向标签先登记到该族（新方向必须带已登记的族），再在第二条经验里使用。
const dirReceipt = attempt('登记族内方向', () => call('engram_type', {
  action: 'label',
  id: r1 && r1.id,
  labels: [DIRECTION],
  facet: 'direction',
  family: FAMILY,
  tagDescription: '0.39 S39-2 真实使用模拟：族搜索命中率的基线方向',
}))

// 第二条：具体动作 + 方向标签，仍不给 family（继续按动作推导）。
const SECOND_INTENT = '给族搜索补一次命中率基线探针'
const SECOND_ACTION = '先用 20 条真实意图跑探针取命中率基线，再决定改 query 还是改评分'
const r2 = attempt('第二条新经验', () => call('engram_record', {
  intent: SECOND_INTENT,
  action: SECOND_ACTION,
  outcome: 'success',
  typeName: '开发',
  context: [DIRECTION],
}))
const listAfterSecond = attempt('第二次记录后的族列表', () => call('engram_family', { action: 'list' }))

check('步骤0 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep),
    `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

check('步骤1-a 新经验用具体动作记录，族按动作推导（engram_record 未显式给 family）', () => {
  assert.equal(seedProblems.length, 0, seedProblems.join('；'))
  assert.ok(r1 !== null, '第一条经验没有回执')
  assert.equal(r1.action, 'added', `第一条经验应新增：${JSON.stringify(r1)}`)
  assert.ok(String(r1.id || '').startsWith('ex_'), `第一条经验没有 id：${JSON.stringify(r1)}`)
  const fam = familiesOf(listAfterFirst).find((item) => item.family === FAMILY)
  assert.ok(fam, `按动作「${FIRST_ACTION}」应推导出族「${FAMILY}」：${JSON.stringify(familyNames(listAfterFirst))}`)
  assert.equal(Number(fam.count), 1, `族「${FAMILY}」应有 1 条：${JSON.stringify(fam)}`)
  assert.equal(familiesOf(listAfterFirst).length, DECOYS.length + 1,
    `族总数应为历史族 ${DECOYS.length} + 推导族 1：${JSON.stringify(familyNames(listAfterFirst))}`)
  assert.equal(familyNames(listAfterFirst).includes('未分族'), false,
    `族按动作推导失败，落到了未分族：${JSON.stringify(familyNames(listAfterFirst))}`)
})

check('步骤1-b 方向标签登记成功（engram_type label facet=direction + family）', () => {
  assert.ok(dirReceipt !== null, '方向登记没有回执')
  assert.equal(dirReceipt.action, 'label', `方向登记回执不对：${JSON.stringify(dirReceipt)}`)
  assert.ok((Array.isArray(dirReceipt.labels) ? dirReceipt.labels : []).includes(DIRECTION),
    `方向「${DIRECTION}」没挂到经验上：${JSON.stringify(dirReceipt)}`)
})

check('步骤1-c 第二条经验带方向标签落库，仍是同一个动作族', () => {
  assert.ok(r2 !== null, '第二条经验没有回执')
  assert.equal(r2.action, 'added', `第二条经验应新增：${JSON.stringify(r2)}`)
  assert.ok((Array.isArray(r2.tags) ? r2.tags : []).includes(DIRECTION),
    `第二条经验没带上方向「${DIRECTION}」：${JSON.stringify(r2)}`)
  const fam = familiesOf(listAfterSecond).find((item) => item.family === FAMILY)
  assert.ok(fam, `族「${FAMILY}」消失了：${JSON.stringify(familyNames(listAfterSecond))}`)
  assert.equal(Number(fam.count), 2, `族「${FAMILY}」应有 2 条：${JSON.stringify(fam)}`)
  assert.equal(familiesOf(listAfterSecond).length, DECOYS.length + 1,
    `带方向记录不该造出新族：${JSON.stringify(familyNames(listAfterSecond))}`)
})

check('步骤1-d 方向不冒充族名：族目录里没有把「命中率基线」当成一个族', () => {
  assert.equal(familyNames(listAfterSecond).includes(DIRECTION), false,
    `方向标签被当成族名了：${JSON.stringify(familyNames(listAfterSecond))}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 2：隔天不记得族名 → list query 按任务描述搜回，再按族名取经验          */
/* -------------------------------------------------------------------------- */

rebuildTools() // 换一个工具实例模拟「隔天」；数据仍来自同一个临时库

// 模型只记得任务描述，不知道族名；描述里刻意不含「跑探针」「探针」。
const SEARCH_QUERY = '评估族搜索命中率并改进 query'
const searchOut = attempt('按任务描述搜族', () => call('engram_family', { action: 'list', query: SEARCH_QUERY }))
const searchedFamily = searchOut !== null && familiesOf(searchOut)[0] !== undefined
  ? familiesOf(searchOut)[0].family
  : ''
const familyRecall = attempt('按搜到的族名取经验', () => call('engram_recall', { family: searchedFamily, limit: 8 }))
const intentRecall = attempt('按任务意图取（读 routes）', () => call('engram_recall', { intent: SEARCH_QUERY, limit: 5 }))

check('步骤2-a 用任务描述 list query 能搜回该族，且它排在最前（top-5 内、带 score）', () => {
  assert.equal(seedProblems.length, 0, seedProblems.join('；'))
  assert.ok(searchOut !== null, '搜族没有回执')
  assert.ok(familiesOf(searchOut).length > 0, `按描述「${SEARCH_QUERY}」一个族都没搜到：${JSON.stringify(searchOut)}`)
  assert.ok(familiesOf(searchOut).length <= 5, `搜族结果应 ≤5：${JSON.stringify(familyNames(searchOut))}`)
  assert.equal(familiesOf(searchOut)[0].family, FAMILY,
    `最像的族应是「${FAMILY}」：${JSON.stringify(familiesOf(searchOut))}`)
  assert.ok(round(familiesOf(searchOut)[0].score) > 0, `命中族 score 应 >0：${JSON.stringify(familiesOf(searchOut)[0])}`)
  assert.equal(searchOut.query, SEARCH_QUERY, `回执应回显 query：${JSON.stringify(searchOut.query)}`)
  assert.equal(Number(searchOut.total), DECOYS.length + 1,
    `回执应报总族数 ${DECOYS.length + 1}：${JSON.stringify(searchOut.total)}`)
})

check('步骤2-b 描述里没有族名「跑探针」也能命中：靠的是该族的方向标签', () => {
  assert.equal(SEARCH_QUERY.includes(FAMILY), false, `前提：query 不该包含族名「${FAMILY}」`)
  assert.equal(SEARCH_QUERY.includes('探针'), false, '前提：query 不该包含族名的组成词「探针」')
  assert.equal(familyNames(searchOut).includes(FAMILY), true,
    `不含族名的描述没靠方向「${DIRECTION}」命中：${JSON.stringify(familyNames(searchOut))}`)
})

check('步骤2-c 只搜不列全：搜到的族少于全库族数，不是把族目录全倒出来', () => {
  assert.ok(familiesOf(searchOut).length < Number(searchOut.total),
    `搜族返回了全量 ${familiesOf(searchOut).length}/${Number(searchOut.total)}：${JSON.stringify(familyNames(searchOut))}`)
})

check('步骤2-d 用搜到的族名 engram_recall({family}) 能取到刚记的两条经验（带方向）', () => {
  assert.ok(familyRecall !== null, '按族取经验没有回执')
  assert.equal(familyRecall.mode, 'family', `按族取应走 family 模式：${JSON.stringify(familyRecall.mode)}`)
  assert.equal(familyRecall.family, searchedFamily, `回执族名应与问的一致：${JSON.stringify(familyRecall.family)}`)
  assert.equal(Number(familyRecall.count), 2, `族内应有 2 条：${JSON.stringify(familyRecall.count)}`)
  const ids = candidateIds(familyRecall)
  assert.ok(ids.includes(r1.id), `没有取到第一条经验「${r1.id}」：${JSON.stringify(ids)}`)
  assert.ok(ids.includes(r2.id), `没有取到第二条经验「${r2.id}」：${JSON.stringify(ids)}`)
  for (const candidate of familyRecall.candidates) {
    assert.equal(candidate.family, FAMILY, `候选没带族名：${JSON.stringify(candidate)}`)
  }
  const second = familyRecall.candidates.find((candidate) => candidate.id === r2.id)
  assert.ok(second !== undefined, '第二条经验不在候选里')
  const tags = Array.isArray(second.context) ? second.context : (Array.isArray(second.tags) ? second.tags : [])
  assert.ok(tags.includes(DIRECTION), `候选丢了方向（对象=描述+族+方向）：${JSON.stringify(second)}`)
})

check('步骤2-e routes[].family 就是族名：直接给 intent 也能从回执读到命中族', () => {
  assert.ok(intentRecall !== null, '按 intent 取经验没有回执')
  assert.ok(Array.isArray(intentRecall.routes), `回执没有 routes[]：${JSON.stringify(intentRecall).slice(0, 300)}`)
  assert.ok(intentRecall.routes.length > 0 && intentRecall.routes.length <= 3,
    `routes 应为 1..3 条：${JSON.stringify(intentRecall.routes)}`)
  assert.ok(intentRecall.routes.some((route) => route.family === FAMILY),
    `routes 里没有命中族「${FAMILY}」：${JSON.stringify(intentRecall.routes)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 3：记错族 → merge / rename 并掉近义族 → 再搜只剩一个族、经验都在       */
/* -------------------------------------------------------------------------- */

const wrongA = attempt('记错族 A', () => call('engram_record', {
  intent: '把命中率探针的样本再扩到 50 条',
  action: '先用 50 条意图跑命中率探针，记录分族命中率',
  outcome: 'success',
  typeName: '开发',
  family: OLD_A,
}))
const wrongB = attempt('记错族 B', () => call('engram_record', {
  intent: '统计命中率的族分布',
  action: '先按族统计命中率，再挑低命中族补 query',
  outcome: 'success',
  typeName: '开发',
  family: OLD_B,
}))
const wrongC = attempt('记错族 C', () => call('engram_record', {
  intent: '跑命中率基线对照',
  action: '先跑命中率基线对照两版评分',
  outcome: 'success',
  typeName: '开发',
  family: OLD_C,
}))
const listBeforeMerge = attempt('并族前的族列表', () => call('engram_family', { action: 'list' }))
const mergeReceipt = attempt('并掉近义族', () => call('engram_family', { action: 'merge', names: [OLD_A, OLD_B], newName: FAMILY }))
const renameReceipt = attempt('把近义族改名并过来', () => call('engram_family', { action: 'rename', family: OLD_C, newName: FAMILY }))
const listAfterMerge = attempt('并族后的族列表', () => call('engram_family', { action: 'list' }))
const searchAfterMerge = attempt('并族后按「命中率」搜', () => call('engram_family', { action: 'list', query: '命中率' }))
const oldNameSearch = attempt('并族后按旧族名搜', () => call('engram_family', { action: 'list', query: OLD_A }))
const familyRecallAfterMerge = attempt('并族后按族取经验', () => call('engram_recall', { family: FAMILY, limit: 8 }))
const reRecord = attempt('并族后用旧族名复记', () => call('engram_record', {
  intent: '命中率探针的样本复核（并族后复记）',
  action: '先复核命中率探针的分族样本，再登记缺口',
  outcome: 'success',
  typeName: '开发',
  family: OLD_A,
}))
const listAfterReRecord = attempt('复记后的族列表', () => call('engram_family', { action: 'list' }))
const familyRecallFinal = attempt('复记后按族取经验', () => call('engram_recall', { family: FAMILY, limit: 8 }))

check('步骤3-a 记错族是真实存在的：库里先多出 3 个近义族（各 1 条）', () => {
  assert.equal(seedProblems.length, 0, seedProblems.join('；'))
  assert.ok(wrongA && wrongA.id && wrongB && wrongB.id && wrongC && wrongC.id, '3 条记错族的经验没有全部落库')
  assert.equal(familiesOf(listBeforeMerge).length, DECOYS.length + 1 + 3,
    `并族前应有历史族 + 目标族 + 3 个错族：${JSON.stringify(familyNames(listBeforeMerge))}`)
  for (const name of [OLD_A, OLD_B, OLD_C]) {
    const row = familiesOf(listBeforeMerge).find((item) => item.family === name)
    assert.ok(row, `记错的族「${name}」不在库里：${JSON.stringify(familyNames(listBeforeMerge))}`)
    assert.equal(Number(row.count), 1, `错族「${name}」应有 1 条：${JSON.stringify(row)}`)
  }
})

check('步骤3-b engram_family merge：两个近义族并进目标族，回执给出 changed/merged', () => {
  assert.ok(mergeReceipt !== null, 'merge 没有回执')
  assert.equal(mergeReceipt.action, 'merge', `merge 回执 action 不对：${JSON.stringify(mergeReceipt)}`)
  assert.equal(mergeReceipt.target, FAMILY, `merge 目标族应为「${FAMILY}」：${JSON.stringify(mergeReceipt.target)}`)
  assert.equal(Number(mergeReceipt.changed), 2, `应搬走 2 条：${JSON.stringify(mergeReceipt.changed)}`)
  assert.equal(mergeReceipt.merged, true, `目标族已存在应标 merged:true：${JSON.stringify(mergeReceipt)}`)
  const sources = Array.isArray(mergeReceipt.sources) ? mergeReceipt.sources : []
  for (const name of [OLD_A, OLD_B]) assert.ok(sources.includes(name), `merge 回执缺来源族「${name}」：${JSON.stringify(sources)}`)
})

check('步骤3-c engram_family rename：第三个近义族也在撞名时并入目标族', () => {
  assert.ok(renameReceipt !== null, 'rename 没有回执')
  assert.equal(renameReceipt.action, 'rename', `rename 回执 action 不对：${JSON.stringify(renameReceipt)}`)
  assert.equal(renameReceipt.target, FAMILY, `rename 目标族应为「${FAMILY}」：${JSON.stringify(renameReceipt.target)}`)
  assert.equal(Number(renameReceipt.changed), 1, `应搬走 1 条：${JSON.stringify(renameReceipt.changed)}`)
  assert.equal(renameReceipt.merged, true, `改名撞上已有族应标 merged:true：${JSON.stringify(renameReceipt)}`)
})

check('步骤3-d 并族后族目录只剩一个目标族（5 条），旧族名不再作为族存在', () => {
  assert.ok(listAfterMerge !== null, '并族后族列表没有回执')
  assert.equal(familiesOf(listAfterMerge).length, DECOYS.length + 1,
    `并族后应只剩历史族 + 目标族：${JSON.stringify(familyNames(listAfterMerge))}`)
  const target = familiesOf(listAfterMerge).find((item) => item.family === FAMILY)
  assert.ok(target, `目标族「${FAMILY}」不见了：${JSON.stringify(familyNames(listAfterMerge))}`)
  assert.equal(Number(target.count), 5, `目标族应聚合 5 条（2+3）：${JSON.stringify(target)}`)
  for (const name of [OLD_A, OLD_B, OLD_C]) {
    assert.equal(familyNames(listAfterMerge).includes(name), false,
      `旧族名「${name}」还作为族存在：${JSON.stringify(familyNames(listAfterMerge))}`)
  }
})

check('步骤3-e 并族后再搜「命中率」：命中里只剩一个族，没有旧族名', () => {
  assert.ok(searchAfterMerge !== null, '并族后搜族没有回执')
  assert.equal(familiesOf(searchAfterMerge).length, 1,
    `命中里应只剩一个族：${JSON.stringify(familyNames(searchAfterMerge))}`)
  assert.equal(familiesOf(searchAfterMerge)[0].family, FAMILY,
    `剩下的族应是「${FAMILY}」：${JSON.stringify(familiesOf(searchAfterMerge)[0])}`)
  assert.ok(round(familiesOf(searchAfterMerge)[0].score) > 0, `命中族 score 应 >0：${JSON.stringify(familiesOf(searchAfterMerge)[0])}`)
  assert.equal(Number(searchAfterMerge.total), DECOYS.length + 1,
    `总族数应回到 ${DECOYS.length + 1}：${JSON.stringify(searchAfterMerge.total)}`)
  for (const name of [OLD_A, OLD_B, OLD_C]) {
    assert.equal(familyNames(searchAfterMerge).includes(name), false,
      `搜索结果还出现旧族名「${name}」：${JSON.stringify(familyNames(searchAfterMerge))}`)
  }
})

check('步骤3-f 用旧族名搜也不会复活：只落到现族，不出现幽灵族', () => {
  assert.ok(oldNameSearch !== null, '旧族名搜族没有回执')
  assert.equal(familiesOf(oldNameSearch).length, 1,
    `旧族名只该落到现族：${JSON.stringify(familyNames(oldNameSearch))}`)
  assert.equal(familiesOf(oldNameSearch)[0].family, FAMILY,
    `旧族名「${OLD_A}」没落到「${FAMILY}」：${JSON.stringify(familiesOf(oldNameSearch))}`)
})

check('步骤3-g 被并族的经验都还能取到：按族召回 5 条，id 一个不少', () => {
  assert.ok(familyRecallAfterMerge !== null, '并族后按族取经验没有回执')
  assert.equal(Number(familyRecallAfterMerge.count), 5, `族内应有 5 条：${JSON.stringify(familyRecallAfterMerge.count)}`)
  const ids = candidateIds(familyRecallAfterMerge)
  for (const expected of [r1.id, r2.id, wrongA.id, wrongB.id, wrongC.id]) {
    assert.ok(ids.includes(expected), `按族取经验漏了「${expected}」：${JSON.stringify(ids)}`)
  }
  for (const candidate of familyRecallAfterMerge.candidates) {
    assert.equal(candidate.family, FAMILY, `并族后候选族名不对：${JSON.stringify(candidate)}`)
  }
  const hasDirection = familyRecallAfterMerge.candidates.some((candidate) => (
    Array.isArray(candidate.context) ? candidate.context : (Array.isArray(candidate.tags) ? candidate.tags : [])
  ).includes(DIRECTION))
  assert.ok(hasDirection, `并族后候选丢了方向「${DIRECTION}」：${JSON.stringify(familyRecallAfterMerge.candidates)}`)
})

check('步骤3-h 用旧族名复记不会造新族：落到目标族，计数 5 → 6', () => {
  assert.ok(reRecord !== null, '旧族名复记没有回执')
  assert.equal(reRecord.action, 'added', `复记应新增：${JSON.stringify(reRecord)}`)
  assert.ok(String(reRecord.id || '').startsWith('ex_'), `复记没有 id：${JSON.stringify(reRecord)}`)
  assert.equal(familiesOf(listAfterReRecord).length, DECOYS.length + 1,
    `复记后族数不该增加：${JSON.stringify(familyNames(listAfterReRecord))}`)
  const target = familiesOf(listAfterReRecord).find((item) => item.family === FAMILY)
  assert.ok(target, `复记后目标族不见了：${JSON.stringify(familyNames(listAfterReRecord))}`)
  assert.equal(Number(target.count), 6, `复记后目标族应有 6 条：${JSON.stringify(target)}`)
  assert.equal(familyNames(listAfterReRecord).includes(OLD_A), false,
    `复记旧族名复活出幽灵族：${JSON.stringify(familyNames(listAfterReRecord))}`)
  assert.equal(Number(familyRecallFinal.count), 6, `复记后按族应取到 6 条：${JSON.stringify(familyRecallFinal.count)}`)
  assert.ok(candidateIds(familyRecallFinal).includes(reRecord.id), '复记的经验没进族召回')
})

/* -------------------------------------------------------------------------- */
/* 步骤 4：提示段 / 工具描述把「怎么搜、怎么读」教全                            */
/* -------------------------------------------------------------------------- */

const hint = renderHint({ dataDir })
const toolByName = (name) => tools.find((item) => item.name === name) || {}
const recallDescription = String(toolByName('engram_recall').description || '')
const familyDescription = String(toolByName('engram_family').description || '')

check('步骤4-a 提示段含「不知族名先 list query」「族=可复用动作」「对象=描述+族+方向」，不含「动词+对象」', () => {
  assert.ok(hint.length > 0, '提示段是空的')
  assert.match(hint, /不知族名先[^。\n]*engram_family list query/u,
    `提示段没教「不知族名先 list query」：${hint}`)
  assert.match(hint, /族=可复用动作/u, `提示段没写「族=可复用动作」：${hint}`)
  assert.ok(hint.includes('对象=描述+族+方向'), `提示段没写「对象=描述+族+方向」：${hint}`)
  assert.equal(hint.includes('动词+对象'), false, `提示段还在用旧口径「动词+对象」：${hint}`)
})

check('步骤4-b engram_recall 描述含「不知族名先 list query」「routes[].family 是族名」「搜不到换关键词再搜」', () => {
  assert.match(recallDescription, /不知道族名先[^。\n]*engram_family list query/u,
    `engram_recall 描述没教「不知道族名先 engram_family list query」：${recallDescription}`)
  assert.match(recallDescription, /routes\[\]\.family[^。\n]*族名/u,
    `engram_recall 描述没写「routes[].family 是本次命中的族名」：${recallDescription}`)
  assert.match(recallDescription, /搜不到[^。\n]*换关键词再搜/u,
    `engram_recall 描述没教「搜不到换关键词再搜」：${recallDescription}`)
  assert.match(recallDescription, /不要凭空造族名/u,
    `engram_recall 描述没教「不要凭空造族名」：${recallDescription}`)
  assert.equal(recallDescription.includes('动词+对象'), false, `engram_recall 描述还有「动词+对象」：${recallDescription}`)
})

check('步骤4-c engram_family 描述点明 list query 模糊搜族 top 5、建族前先搜', () => {
  for (const word of ['query', '模糊搜族', 'top 5', '族=可复用动作']) {
    assert.ok(familyDescription.includes(word), `engram_family 描述缺「${word}」：${familyDescription}`)
  }
  assert.match(familyDescription, /建族前先[^。]*list/u, `engram_family 描述没教「建族前先 list」：${familyDescription}`)
  assert.equal(familyDescription.includes('动词+对象'), false, `engram_family 描述还有「动词+对象」：${familyDescription}`)
})

check('步骤4-d 所有工具描述都不含旧口径「动词+对象」', () => {
  const offenders = tools
    .filter((tool) => String(tool.description || '').includes('动词+对象'))
    .map((tool) => tool.name)
  assert.deepEqual(offenders, [], `这些工具描述还在用「动词+对象」：${offenders.join('、')}`)
})

check('步骤4-e 提示段仍在 360 字软上限内，并给出族目录（能看到「跑探针」）', () => {
  assert.ok(hint.length <= 360, `提示段 ${hint.length} 字，超过 360 字软上限：${hint}`)
  assert.ok(hint.includes(FAMILY), `提示段的族目录里看不到「${FAMILY}」：${hint}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 5：搜不到不是 bug——无关词返回空，换词命中同一族，可重试               */
/* -------------------------------------------------------------------------- */

const UNRELATED_QUERY = '给咖啡机写采购单'
const RETRY_QUERY = '族搜索命中率探针'
const listBeforeRetry = attempt('重试前的族列表', () => call('engram_family', { action: 'list' }))
const emptySearch = attempt('无关词搜族', () => call('engram_family', { action: 'list', query: UNRELATED_QUERY }))
const retrySearch = attempt('换词重搜', () => call('engram_family', { action: 'list', query: RETRY_QUERY }))
const listAfterRetry = attempt('重试后的族列表', () => call('engram_family', { action: 'list' }))

check('步骤5-a 第一次无关词返回空结果：不抛错、不硬凑、仍报总族数', () => {
  assert.equal(seedProblems.length, 0, seedProblems.join('；'))
  assert.ok(emptySearch !== null, '无关词搜族没有回执（可能抛错了）')
  assert.deepEqual(familiesOf(emptySearch), [], `无关词硬凑了族：${JSON.stringify(familyNames(emptySearch))}`)
  assert.equal(Number(emptySearch.total), DECOYS.length + 1,
    `无关词也要报总族数 ${DECOYS.length + 1}：${JSON.stringify(emptySearch.total)}`)
  assert.equal(emptySearch.query, UNRELATED_QUERY, `回执应回显 query：${JSON.stringify(emptySearch.query)}`)
})

check('步骤5-b 换一个词重搜命中同一族：这是可重试，不是「族不存在」的 bug', () => {
  assert.ok(retrySearch !== null, '换词重搜没有回执')
  assert.equal(familiesOf(retrySearch).length, 1, `换词后应只命中一个族：${JSON.stringify(familyNames(retrySearch))}`)
  assert.equal(familiesOf(retrySearch)[0].family, FAMILY,
    `换词后没命中「${FAMILY}」：${JSON.stringify(familiesOf(retrySearch))}`)
  assert.ok(round(familiesOf(retrySearch)[0].score) > 0, `命中族 score 应 >0：${JSON.stringify(familiesOf(retrySearch)[0])}`)
  assert.equal(Number(retrySearch.total), DECOYS.length + 1,
    `换词后总族数应与第一次一致：${JSON.stringify(retrySearch.total)}`)
})

check('步骤5-c 文档明确教「换关键词再搜 / 不要凭空造族名」，空结果不等于 bug', () => {
  assert.match(recallDescription, /搜不到[^。\n]*换关键词再搜/u,
    `文档没教搜不到可以换词重试：${recallDescription}`)
  assert.match(recallDescription, /不要凭空造族名/u,
    `文档没教搜不到不要造族名：${recallDescription}`)
  assert.match(hint, /不知族名先[^。\n]*engram_family list query/u,
    `提示段没教先搜再判断：${hint}`)
})

check('步骤5-d 两次搜索都是只读的：空结果与重试前后族目录完全不变', () => {
  assert.ok(listBeforeRetry !== null && listAfterRetry !== null, '族列表读取失败')
  assert.deepEqual(listShape(listAfterRetry), listShape(listBeforeRetry),
    `搜索改动了库（这才会被误判成 bug）：${JSON.stringify(listShape(listBeforeRetry))} → ${JSON.stringify(listShape(listAfterRetry))}`)
})

/* -------------------------------------------------------------------------- */

try { fs.rmSync(base, { recursive: true, force: true }) } catch { /* 清理失败不影响结果 */ }

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('')
  console.log('失败详情：')
  for (const item of failures) {
    console.log(`- ${item.name}`)
    console.log(`  ${item.detail}`)
  }
  console.log('')
  console.log('复现命令：node kernel/tests/iter-039-s2.test.mjs')
  process.exit(1)
}
