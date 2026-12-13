/**
 * 0.39 B1 黑盒：族模糊搜（top-5）+ engram_recall 回执 routes 命中族 + 搜/写指引。
 *
 * 黑盒口径：只经 buildTools 产出的工具接口（engram_record / engram_type / engram_family / engram_recall）
 * 与对外视图 renderHint（提示段）观察行为；不 import family-tools / tools 的内部函数或常量。
 *
 * 覆盖（计划书-0.39 §3 P1–P4）：
 *   A. engram_family list query：同名 / 近义 / 方向标签 / 英文 / 无关 / top-5 上限 / score 降序 /
 *      空族登记不污染 query / 不传 query 仍全量。
 *   B. engram_recall({intent})：顶层 routes[] 存在、≤3、按候选族条数降序、count 与候选一致、
 *      无候选不硬凑 routes；瘦身档回执也带 routes + evidence[].family。
 *   C. 闭环：按 routes 里的族名回头 engram_family list query / engram_recall({family}) 能取到，
 *      且族召回候选带族名与方向。
 *   D. 工具描述 + 提示段：教「怎么搜 / 怎么读结果 / 搜不到先 list query」，
 *      「族=可复用动作」「对象=描述+族+方向」，不再有「动词+对象」。
 *
 * 写入链路一律用 mkdtemp 临时库，绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 * 运行：node kernel/tests/iter-039-b1.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes, renderHint } from '../core.js'

const RUN = 'node kernel/tests/iter-039-b1.test.mjs'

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
    failures.push({ name, error })
    console.log(`  FAIL ${name}`)
    console.log(`       repro: ${RUN}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

// ---------- 夹具：多族临时库（唯一写入位置） ----------
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-039-b1-'))
ensureDefaultTypes(DIR)
// autoBind:false：黑盒不绑真实会话，避免扫描宿主 sessions 目录，让测试只依赖临时库。
const TOOLS = buildTools((definition) => definition, {
  dataDir: DIR,
  usageLog: false,
  autoBind: false,
  recallLimitDefault: 8,
})

function call(name, args = {}) {
  const tool = TOOLS.find((item) => item.name === name)
  assert.ok(tool, `工具不存在：${name}`)
  return tool.execute(args)
}

/** 10 个族、12 条经验：跑测试 / 跑校验(2) / 跑冒烟 / 跑回归 / 跑基准 / 跑覆盖率 / 写断言(2) / 改代码 / 改文档 / git 推送。 */
const RECORDS = [
  ['跑测试', '套件跑测', '跑测试套件', '先跑测试再提交'],
  ['跑校验', '探针先行', '跑校验检查渲染', '先写探针再跑校验'],
  ['跑校验', '全量校验', '跑全量校验', '跑完整校验套件'],
  ['跑冒烟', '冒烟用例', '跑冒烟用例', '跑冒烟先看主链路'],
  ['跑回归', '旧行为守卫', '跑回归用例', '跑回归守住旧行为'],
  ['跑基准', '基准对比', '跑基准对比', '跑基准记录耗时'],
  ['跑覆盖率', '覆盖率统计', '跑覆盖率统计', '跑覆盖率看缺口'],
  ['写断言', '契约断言', '给插件补契约断言', '先读宿主契约再写断言'],
  ['写断言', '回归断言', '回归跑旧用例', '把旧断言重跑一遍'],
  ['改代码', '小步重构', '重构召回函数', '改代码分小步提交'],
  ['改文档', '同步口径', '更新计划书', '改文档同步口径'],
  ['git 推送', '分支提交', '推送分支', 'git 推送前先 rebase'],
]
const FAMILY_COUNT = 10
const RECORD_COUNT = RECORDS.length

let fixture = null
function needFixture() {
  assert.ok(fixture !== null, '前置准备失败，后续用例无法进行')
  return fixture
}

function familyNames(result) {
  return (Array.isArray(result.families) ? result.families : []).map((item) => item.family)
}

function assertScoreDesc(families, label) {
  for (let index = 1; index < families.length; index += 1) {
    assert.ok(
      Number(families[index - 1].score) >= Number(families[index].score),
      `${label}：第 ${index + 1} 条 score 应不高于前一条，实际 ${JSON.stringify(families.map((item) => [item.family, item.score]))}`,
    )
  }
}

function candidateFamilyOf(candidate) {
  const evidence = Array.isArray(candidate && candidate.evidence) ? candidate.evidence : []
  return String((evidence[0] && evidence[0].family) || candidate.family || '')
}

/** 候选族 → [{family,count}]，与回执 routes 同口径（按 evidence[0].family 计）。 */
function routesFromCandidates(candidates) {
  const counts = new Map()
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const family = candidateFamilyOf(candidate)
    if (family !== '') counts.set(family, (counts.get(family) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([family, count]) => ({ family, count }))
    .sort((left, right) => (right.count - left.count) || left.family.localeCompare(right.family, 'zh'))
    .slice(0, 3)
}

// ---------- 前置：建多族临时库 + 登记方向 ----------
check('前置：engram_record 建 10 族 12 条经验，engram_type label 登记各族方向', () => {
  const recorded = []
  for (const [family, direction, intent, action] of RECORDS) {
    const out = call('engram_record', {
      intent,
      action,
      outcome: 'success',
      typeName: '开发',
      family,
      context: [direction],
    })
    assert.equal(out.skipped, undefined, `记录被拒记（${family}）：${JSON.stringify(out)}`)
    assert.equal(typeof out.id, 'string', `记录没拿到 id（${family}）：${JSON.stringify(out)}`)
    const labelled = call('engram_type', {
      action: 'label',
      id: out.id,
      labels: [direction],
      facet: 'direction',
      family,
    })
    assert.ok((labelled.labels || []).includes(direction), `方向没挂上（${family}/${direction}）：${JSON.stringify(labelled)}`)
    recorded.push({ id: out.id, family, direction })
  }
  fixture = { recorded }
})

// ---------- A. engram_family list query：模糊搜族 ----------
check('A1 不传 query：全量列 10 个真实族、按 count 降序、不带 score/query', () => {
  needFixture()
  const out = call('engram_family', { action: 'list' })
  assert.equal(out.families.length, FAMILY_COUNT, `应全量列 ${FAMILY_COUNT} 个族，实际 ${JSON.stringify(familyNames(out))}`)
  assert.equal(out.families.reduce((sum, item) => sum + Number(item.count || 0), 0), RECORD_COUNT, '各族 count 之和应等于记录数')
  for (const [family, expected] of [['写断言', 2], ['跑校验', 2], ['git 推送', 1]]) {
    const row = out.families.find((item) => item.family === family)
    assert.ok(row, `全量列缺族「${family}」：${JSON.stringify(familyNames(out))}`)
    assert.equal(row.count, expected, `族「${family}」count 应为 ${expected}：${JSON.stringify(row)}`)
    assert.equal('score' in row, false, `全量列不该带 score：${JSON.stringify(row)}`)
  }
  assert.equal('query' in out, false, '不传 query 不该走模糊分支')
  for (let index = 1; index < out.families.length; index += 1) {
    assert.ok(out.families[index - 1].count >= out.families[index].count, `全量列应按 count 降序：${JSON.stringify(out.families)}`)
  }
})

check('A2 同名 query：写断言 进 top-5 且排第一，count/score 正确，回执回显 query 与总族数', () => {
  needFixture()
  const out = call('engram_family', { action: 'list', query: '写断言' })
  assert.ok(out.families.length > 0, `同名 query 应命中，实际 ${JSON.stringify(out)}`)
  assert.ok(out.families.length <= 5, `query 结果应 ≤5，实际 ${out.families.length}`)
  assert.equal(out.families[0].family, '写断言', `同名族应排第一，实际 ${JSON.stringify(out.families)}`)
  assert.equal(out.families[0].count, 2, `写断言 count 应为 2，实际 ${JSON.stringify(out.families[0])}`)
  assert.ok(Number(out.families[0].score) > 0, `命中族 score 应 >0，实际 ${JSON.stringify(out.families[0])}`)
  assert.equal(out.query, '写断言', '回执应回显 query')
  assert.equal(out.total, FAMILY_COUNT, `回执应报总族数 ${FAMILY_COUNT}，实际 ${out.total}`)
})

check('A3 近义 query：跑校验 排第一，并带出近义族 跑测试（分数更低）', () => {
  needFixture()
  const out = call('engram_family', { action: 'list', query: '跑校验' })
  assert.equal(out.families[0] && out.families[0].family, '跑校验', `近义 query 应把 跑校验 排第一：${JSON.stringify(out.families)}`)
  const near = out.families.find((item) => item.family === '跑测试')
  assert.ok(near, `近义族 跑测试 应命中：${JSON.stringify(out.families)}`)
  assert.ok(Number(near.score) > 0, `近义族 score 应 >0：${JSON.stringify(near)}`)
  assert.ok(Number(near.score) < Number(out.families[0].score), `近义族分数应低于同名族：${JSON.stringify(out.families)}`)
})

check('A4 方向标签参与匹配：query 回归 能带出靠方向「回归断言」命中的 写断言 和族名 跑回归', () => {
  needFixture()
  const out = call('engram_family', { action: 'list', query: '回归' })
  const names = familyNames(out)
  assert.ok(names.includes('跑回归'), `族名含「回归」的 跑回归 应命中：${JSON.stringify(out.families)}`)
  assert.ok(names.includes('写断言'), `靠方向「回归断言」命中的 写断言 应命中：${JSON.stringify(out.families)}`)
  for (const row of out.families) assert.ok(Number(row.score) > 0, `命中族 score 应 >0：${JSON.stringify(row)}`)
})

check('A5 英文 query：git push / GIT PUSH 都能命中中文族 git 推送', () => {
  needFixture()
  for (const query of ['git push', 'GIT PUSH']) {
    const out = call('engram_family', { action: 'list', query })
    assert.equal(out.families[0] && out.families[0].family, 'git 推送', `${query} 应命中 git 推送：${JSON.stringify(out.families)}`)
    assert.ok(Number(out.families[0].score) > 0, `${query} 命中分数应 >0：${JSON.stringify(out.families[0])}`)
  }
})

check('A6 无关 query：烘焙蛋糕菜谱 不硬凑，families 为空但仍报总族数', () => {
  needFixture()
  const out = call('engram_family', { action: 'list', query: '烘焙蛋糕菜谱' })
  assert.equal(out.families.length, 0, `无关 query 不该有命中：${JSON.stringify(out.families)}`)
  assert.equal(out.total, FAMILY_COUNT, `无关 query 仍应报总族数 ${FAMILY_COUNT}，实际 ${out.total}`)
})

check('A7 top-5 上限：query 跑 命中 6 个族时只回 5 条，且按 score 降序', () => {
  needFixture()
  const out = call('engram_family', { action: 'list', query: '跑' })
  assert.equal(out.families.length, 5, `6 个命中族应截到 top-5，实际 ${JSON.stringify(out.families)}`)
  assert.ok(out.families.every((item) => Number(item.score) > 0), `每条都应 score>0：${JSON.stringify(out.families)}`)
  assertScoreDesc(out.families, 'query 跑')
  assert.ok(out.families.some((item) => item.family.startsWith('跑')), `命中族应是 跑*：${JSON.stringify(out.families)}`)
})

check('A8 空族登记不污染 query：create 空族后 query 结果仍 ≤5、无 score=0 的空族；全量列才含 0 条族', () => {
  needFixture()
  const created = call('engram_family', { action: 'create', family: '整理笔记' })
  assert.equal(created.created, true, `空族应登记成功：${JSON.stringify(created)}`)
  const queryOut = call('engram_family', { action: 'list', query: '跑' })
  assert.ok(queryOut.families.length <= 5, `query 结果应 ≤5，实际 ${queryOut.families.length}`)
  assert.equal(familyNames(queryOut).includes('整理笔记'), false, `query 不该混进未命中的空族：${JSON.stringify(queryOut.families)}`)
  assert.ok(queryOut.families.every((item) => Number(item.score) > 0), `query 每条都应 score>0：${JSON.stringify(queryOut.families)}`)
  const all = call('engram_family', { action: 'list' })
  const emptyRow = all.families.find((item) => item.family === '整理笔记')
  assert.ok(emptyRow, `全量列应看到刚登记的空族：${JSON.stringify(familyNames(all))}`)
  assert.equal(emptyRow.count, 0, `空族 count 应为 0：${JSON.stringify(emptyRow)}`)
  assert.equal(all.families.length, FAMILY_COUNT + 1, `全量族数应为 ${FAMILY_COUNT + 1}，实际 ${all.families.length}`)
})

check('A9 query 首尾空白被裁剪：回执 query 是裁剪后的词', () => {
  needFixture()
  const out = call('engram_family', { action: 'list', query: '  写断言  ' })
  assert.equal(out.query, '写断言', `回执 query 应裁剪空白，实际 ${JSON.stringify(out.query)}`)
  assert.ok(familyNames(out).includes('写断言'), `裁剪后应命中写断言：${JSON.stringify(out.families)}`)
})

check('A10 空 query 回退全量列：不报 score、不带 query 字段', () => {
  needFixture()
  for (const args of [{ action: 'list', query: '' }, { action: 'list', query: '   ' }]) {
    const out = call('engram_family', args)
    assert.equal(out.families.length, FAMILY_COUNT + 1, `空 query 应全量列 ${FAMILY_COUNT + 1} 族，实际 ${out.families.length}`)
    assert.ok(out.families.every((item) => !('score' in item)), `空 query 不该带 score：${JSON.stringify(out.families[0])}`)
    assert.equal('query' in out, false, '空 query 不该走模糊分支')
  }
})

// ---------- B. engram_recall routes：回执顶层带命中族 ----------
check('B1 routes 反映候选族：命中 写断言(2)+改代码(1)，≤3、按条数降序、count 与候选一致', () => {
  needFixture()
  const out = call('engram_recall', { intent: '给插件补契约断言', limit: 8, detail: true })
  assert.ok(Array.isArray(out.candidates) && out.candidates.length > 0, `应召回候选：${JSON.stringify(out).slice(0, 300)}`)
  assert.ok(Array.isArray(out.routes), `回执顶层应有 routes[]：${JSON.stringify(Object.keys(out))}`)
  assert.ok(out.routes.length >= 1 && out.routes.length <= 3, `routes 应为 1..3 条：${JSON.stringify(out.routes)}`)
  assert.equal(out.routes[0].family, '写断言', `最相关候选族应是 写断言：${JSON.stringify(out.routes)}`)
  assert.deepEqual(out.routes, routesFromCandidates(out.candidates), 'routes 应与候选族/条数同口径')
  for (let index = 1; index < out.routes.length; index += 1) {
    assert.ok(out.routes[index - 1].count >= out.routes[index].count, `routes 应按条数降序：${JSON.stringify(out.routes)}`)
  }
  const candidateFamilies = new Set(out.candidates.map(candidateFamilyOf))
  for (const route of out.routes) {
    assert.ok(candidateFamilies.has(route.family), `routes 只能来自候选族：${JSON.stringify(out.routes)} vs ${JSON.stringify([...candidateFamilies])}`)
    assert.equal(route.count, out.candidates.filter((candidate) => candidateFamilyOf(candidate) === route.family).length, `route ${route.family} 的 count 应等于候选条数`)
  }
})

check('B2 routes ≤3：候选跨 5 个族时只取条数最多的 3 个族', () => {
  needFixture()
  const intent = '跑测试 跑校验 跑冒烟 跑回归 跑基准 跑覆盖率 写断言 改代码 改文档 git 推送'
  const out = call('engram_recall', { intent, limit: 8, detail: true })
  const distinct = new Set((out.candidates || []).map(candidateFamilyOf))
  assert.ok(distinct.size >= 4, `前提：候选应跨至少 4 个族，实际 ${JSON.stringify([...distinct])}`)
  assert.equal(out.routes.length, 3, `routes 上限 3，实际 ${JSON.stringify(out.routes)}`)
  assert.deepEqual(out.routes, routesFromCandidates(out.candidates), '跨族时 routes 仍应是候选族条数前 3')
  for (const route of out.routes) assert.ok(distinct.has(route.family), `routes 里出现候选外族：${route.family}`)
})

check('B3 无关 intent：没有候选就不硬凑 routes', () => {
  needFixture()
  const out = call('engram_recall', { intent: '烘焙蛋糕', limit: 8 })
  assert.equal((out.candidates || []).length, 0, `无关 intent 不应召回：${JSON.stringify(out).slice(0, 300)}`)
  const routes = out.routes
  assert.ok(routes === undefined || (Array.isArray(routes) && routes.length === 0), `无候选不该有 routes：${JSON.stringify(routes)}`)
})

check('B4 瘦身档回执：routes 仍在，evidence[].family 逐条带出（模型按描述能读到族名）', () => {
  needFixture()
  const detail = call('engram_recall', { intent: '给插件补契约断言', limit: 8, detail: true })
  const slim = call('engram_recall', { intent: '给插件补契约断言', limit: 8 })
  assert.ok(Array.isArray(slim.routes) && slim.routes.length > 0, `瘦身档也应带 routes：${JSON.stringify(slim.routes)}`)
  assert.deepEqual(slim.routes, detail.routes, '瘦身档 routes 应与 detail 一致')
  assert.ok(Array.isArray(slim.candidates) && slim.candidates.length > 0, '瘦身档应有候选')
  for (const candidate of slim.candidates) {
    assert.ok(Array.isArray(candidate.evidence) && candidate.evidence.length > 0, `候选应有 evidence：${JSON.stringify(candidate)}`)
    assert.equal(typeof candidate.evidence[0].family, 'string', `evidence[0].family 应是字符串：${JSON.stringify(candidate.evidence[0])}`)
    assert.ok(candidate.evidence[0].family !== '', `evidence[0].family 不该为空：${JSON.stringify(candidate.evidence[0])}`)
  }
  assert.deepEqual(slim.routes, routesFromCandidates(slim.candidates), '瘦身档 routes 也应按候选 evidence 族名计数')
})

// ---------- C. 闭环：按 routes 里的族名回头搜/取 ----------
let routesFixture = null
function needFixtureRoutes() {
  needFixture()
  if (routesFixture === null) {
    routesFixture = call('engram_recall', { intent: '给插件补契约断言', limit: 8, detail: true })
    assert.ok(Array.isArray(routesFixture.routes) && routesFixture.routes.length > 0, '前提：该 intent 应有 routes')
  }
  return { detail: routesFixture }
}

check('C1 从 routes 学族名：按 routes[].family 去 engram_family list query 能取到同名族', () => {
  const { detail } = needFixtureRoutes()
  for (const route of detail.routes) {
    const listed = call('engram_family', { action: 'list', query: route.family })
    assert.ok(familyNames(listed).includes(route.family), `按 routes 族名「${route.family}」搜不到同名族：${JSON.stringify(listed.families)}`)
    const hit = listed.families.find((item) => item.family === route.family)
    assert.ok(Number(hit.score) > 0, `回搜「${route.family}」score 应 >0：${JSON.stringify(hit)}`)
  }
})

check('C2 从 routes 学族名：按 routes[].family 去 engram_recall({family}) 能取到该族经验，候选带族名与方向', () => {
  const { detail } = needFixtureRoutes()
  for (const route of detail.routes) {
    const out = call('engram_recall', { family: route.family })
    assert.equal(out.mode, 'family', `按族取应走 family 模式：${JSON.stringify(out).slice(0, 200)}`)
    assert.equal(out.family, route.family, `回执族名应与请求一致：${JSON.stringify(out.family)}`)
    assert.ok(Number(out.count) > 0, `族「${route.family}」应有经验：${out.count}`)
    assert.ok(Array.isArray(out.candidates) && out.candidates.length > 0, `族「${route.family}」应取到候选`)
    for (const candidate of out.candidates) {
      assert.equal(candidate.family, route.family, `族召回候选应带该族名：${JSON.stringify(candidate)}`)
    }
    const directions = new Set()
    for (const candidate of out.candidates) {
      for (const tag of Array.isArray(candidate.context) ? candidate.context : (Array.isArray(candidate.tags) ? candidate.tags : [])) directions.add(tag)
    }
    assert.ok(directions.size > 0, `族召回候选应带方向（对象=描述+族+方向）：${JSON.stringify(out.candidates)}`)
  }
})

check('C3 跨族 routes 的族名同样可回搜：list query 与 family 召回对每个 route 都成立', () => {
  needFixture()
  const intent = '跑测试 跑校验 跑冒烟 跑回归 跑基准 跑覆盖率 写断言 改代码 改文档 git 推送'
  const out = call('engram_recall', { intent, limit: 8, detail: true })
  for (const route of out.routes) {
    assert.ok(familyNames(call('engram_family', { action: 'list', query: route.family })).includes(route.family), `跨族 routes 的「${route.family}」list 回搜失败`)
    const familyRecall = call('engram_recall', { family: route.family })
    assert.ok(familyRecall.candidates.length > 0, `跨族 routes 的「${route.family}」族召回为空`)
  }
})

// ---------- D. 工具描述 + 提示段：怎么搜 / 怎么读 / 新口径 ----------
check('D1 engram_recall 描述教「怎么搜 / 怎么读结果 / 搜不到先 list query / 已知族用 family」', () => {
  needFixture()
  const tool = TOOLS.find((item) => item.name === 'engram_recall')
  assert.ok(tool && tool.description, 'engram_recall 工具不存在或缺描述')
  const desc = tool.description
  for (const word of ['【怎么搜】', '【怎么读结果】', 'routes[].family', 'engram_family list query', '搜不到', 'family=<族名>']) {
    assert.ok(desc.includes(word), `engram_recall 描述缺「${word}」：${desc}`)
  }
  assert.ok(tool.parameters && tool.parameters.intent && tool.parameters.intent.description.includes('对象+任务+关键约束'), 'intent 参数应教「对象+任务+关键约束」')
})

check('D2 engram_family 描述点明 list 的 query 模糊搜族 top-5、先搜再建族', () => {
  needFixture()
  const tool = TOOLS.find((item) => item.name === 'engram_family')
  assert.ok(tool && tool.description, 'engram_family 工具不存在或缺描述')
  const desc = tool.description
  for (const word of ['query', '关键词', '模糊搜族', 'top 5', '族=可复用动作']) {
    assert.ok(desc.includes(word), `engram_family 描述缺「${word}」：${desc}`)
  }
  assert.ok(/建族前先[^。]*list/u.test(desc), `engram_family 描述应教「建族前先 list/搜」：${desc}`)
  assert.ok(tool.parameters && tool.parameters.query, 'engram_family 参数声明缺 query')
  assert.ok(tool.parameters.query.description.includes('top 5'), `query 参数说明应写 top 5：${tool.parameters.query.description}`)
})

check('D3 engram_record 描述用「族=可复用动作 / 方向=族内场景」，不再把对象混进族', () => {
  needFixture()
  const tool = TOOLS.find((item) => item.name === 'engram_record')
  assert.ok(tool && tool.description, 'engram_record 工具不存在')
  const desc = tool.description
  assert.ok(desc.includes('族=可复用动作'), `engram_record 描述缺「族=可复用动作」：${desc}`)
  assert.ok(desc.includes('方向标签=族内场景'), `engram_record 描述缺「方向标签=族内场景」：${desc}`)
})

check('D4 所有工具的 description 都不再出现「动词+对象」', () => {
  needFixture()
  for (const tool of TOOLS) {
    const desc = String(tool.description || '')
    assert.equal(desc.includes('动词+对象'), false, `工具 ${tool.name} 的描述仍有「动词+对象」：${desc}`)
  }
})

check('D5 提示段：含「族=可复用动作」「对象=描述+族+方向」「不知族名先 engram_family list query」，不含「动词+对象」', () => {
  needFixture()
  const hint = renderHint({ dataDir: DIR })
  assert.ok(hint.includes('engram_recall'), `提示段应教召回：${hint}`)
  assert.ok(hint.includes('族=可复用动作'), `提示段缺「族=可复用动作」：${hint}`)
  assert.ok(hint.includes('对象=描述+族+方向'), `提示段缺「对象=描述+族+方向」：${hint}`)
  assert.ok(hint.includes('engram_family list query'), `提示段缺「不知族名先 engram_family list query」：${hint}`)
  assert.ok(hint.includes('不知族名先'), `提示段应说「不知族名先」：${hint}`)
  assert.equal(hint.includes('动词+对象'), false, `提示段仍有「动词+对象」：${hint}`)
})

// ---------- 收尾 ----------
try { fs.rmSync(DIR, { recursive: true, force: true }) } catch { /* 清理失败不影响结果 */ }

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String(item.error && item.error.message || item.error)}`)
  }
}
process.exit(failed === 0 ? 0 : 1)
