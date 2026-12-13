/**
 * 0.39 · W1 白盒测试：族模糊搜 / recall 命中族 / 提示段拆搜写 / 工具描述
 *
 * 覆盖（计划书-0.39 §3 P1–P4）：
 *  1) familyMatchScore 行为（经 manageFamilies list query 观测）：
 *     完全同名高分、近义族有分、无关为 0、英文 query 命中、空 query 不走模糊分支。
 *  2) engram_family list query：≤5、score>0、按 score 降序；不传 query 全量且按 count 降序。
 *     同时走工具层验证（族 id 补全 / 空族登记表 / 重建后排序都在工具层）。
 *  3) engram_recall 回执顶层 routes：候选族集合、≤3、按条数降序、无候选无 routes。
 *  4) renderHintSlim：≤160 字、四关键词、「对象=描述+族+方向」、不再出现「动词+对象」。
 *  5) engram_recall / engram_family 工具描述：怎么搜关键词、无「动词+对象」。
 *
 * 只读代码 + 只写临时目录（fs.mkdtempSync），不触碰真实经验库。
 * Run: node kernel/tests/iter-039-w1.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { manageFamilies } from '../family-tools.js'
import { buildTools } from '../tools.js'
import {
  ensureDefaultTypes,
  readStore,
  renderHint,
  renderHintSlim,
  upsertExperience,
  writeStore,
} from '../store.js'
import { directionsOfFamily, resetTagOverridesForTests, saveTagOverride } from '../tag-registry.js'

const tempDirs = []
function makeTemp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
function cleanup() {
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败不影响断言 */ }
  }
}

let passed = 0
let failed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

/** 只给 manageFamilies 看的极简 store：族名 + 行数，足够算 count。 */
function storeOf(families) {
  return {
    experiences: families.flatMap(([family, count]) => Array.from({ length: count }, (_, index) => ({
      id: `${family}-${index}`,
      family,
      context: [],
    }))),
  }
}

function listQuery(store, query) {
  const args = query === undefined ? {} : { query }
  return manageFamilies(store, 'list', args).result
}

function assertScoreDesc(families, label) {
  for (let index = 1; index < families.length; index += 1) {
    assert.ok(
      Number(families[index - 1].score) >= Number(families[index].score),
      `${label}：第 ${index + 1} 条 score 应不高于前一条，实际 ${JSON.stringify(families.map((item) => [item.family, item.score, item.count]))}`,
    )
  }
}

// 词表是模块级单例：先清空覆盖，再在临时目录登记方向标签（和真实库隔离）。
resetTagOverridesForTests()
const tagDir = makeTemp('exp-039-w1-tags-')
saveTagOverride(tagDir, { name: '契约断言', facet: 'direction', family: '族甲' })

// —————————————————————————————————————————————————————————————
// 1) familyMatchScore：完全同名 / 近义 / 无关 / 英文 / 空 query
// —————————————————————————————————————————————————————————————
const fuzzyStore = storeOf([
  ['跑测试', 3],
  ['跑校验', 2],
  ['git 推送', 2],
  ['git', 10],
  ['做课件', 1],
  ['族甲', 1],
])

check('1) 完全同名=高分：query「跑测试」时「跑测试」排第一且 score≥0.9', () => {
  const result = listQuery(fuzzyStore, '跑测试')
  assert.ok(result.families.length > 0, '应有命中')
  assert.equal(result.families[0].family, '跑测试', `实际 ${JSON.stringify(result.families)}`)
  assert.ok(result.families[0].score >= 0.9, `同名应高分，实际 score=${result.families[0].score}`)
})

check('1) 近义族有分：「跑测试」能带出「跑校验」，且分数低于同名族', () => {
  const result = listQuery(fuzzyStore, '跑测试')
  const exact = result.families.find((item) => item.family === '跑测试')
  const near = result.families.find((item) => item.family === '跑校验')
  assert.ok(near !== undefined, `近义族「跑校验」应命中，实际 ${JSON.stringify(result.families)}`)
  assert.ok(near.score > 0, `近义族分数应 >0，实际 ${near.score}`)
  assert.ok(near.score < exact.score, `近义族分数应低于同名族：${near.score} vs ${exact.score}`)
})

check('1) 无关 query=0：查「订机票」不返回任何族', () => {
  const result = listQuery(fuzzyStore, '订机票')
  assert.equal(result.families.length, 0, `无关 query 不该有命中，实际 ${JSON.stringify(result.families)}`)
})

check('1) 英文 query「git push」（含大写）能命中「git 推送」', () => {
  for (const query of ['git push', 'GIT PUSH']) {
    const result = listQuery(fuzzyStore, query)
    const hit = result.families.find((item) => item.family === 'git 推送')
    assert.ok(hit !== undefined, `${query} 应命中 git 推送，实际 ${JSON.stringify(result.families)}`)
    assert.ok(hit.score > 0, `${query} 命中分数应 >0，实际 ${hit.score}`)
  }
})

check('1) 方向标签参与匹配：族名不含 query，但方向含「契约断言」也能命中', () => {
  assert.deepEqual(directionsOfFamily('族甲'), ['契约断言'], '前提：族甲已登记方向「契约断言」')
  const result = listQuery(fuzzyStore, '契约断言')
  const hit = result.families.find((item) => item.family === '族甲')
  assert.ok(hit !== undefined, `应靠方向标签命中族甲，实际 ${JSON.stringify(result.families)}`)
  assert.ok(hit.score > 0, `方向标签命中分数应 >0，实际 ${hit.score}`)
})

check('1) 空 query 不进模糊分支：不传/空串/空白/非字符串都返回全量，且无 score/query', () => {
  for (const [label, args] of [
    ['不传', {}],
    ['空串', { query: '' }],
    ['空白', { query: '   ' }],
    ['非字符串', { query: 123 }],
  ]) {
    const result = manageFamilies(fuzzyStore, 'list', args).result
    assert.equal(result.families.length, 6, `${label} query 应全量列 6 个族，实际 ${result.families.length}`)
    assert.ok(result.families.every((item) => !('score' in item)), `${label} query 不该带 score`)
    assert.ok(!('query' in result), `${label} query 不该走模糊分支（无 query 回执字段）`)
    for (let index = 1; index < result.families.length; index += 1) {
      assert.ok(
        result.families[index - 1].count >= result.families[index].count,
        `${label} 全量列应按 count 降序，实际 ${JSON.stringify(result.families.map((item) => [item.family, item.count]))}`,
      )
    }
  }
})

// —————————————————————————————————————————————————————————————
// 2) list query：top-5 / score>0 / score 降序；score 不被 count 覆盖
// —————————————————————————————————————————————————————————————
const sixStore = storeOf([
  ['跑测试甲', 1],
  ['跑测试乙', 1],
  ['跑测试丙', 1],
  ['跑测试丁', 1],
  ['跑测试戊', 1],
  ['跑测试己', 1],
])

check('2) list query 返回 ≤5 条、每条 score>0、并报总族数', () => {
  const result = listQuery(sixStore, '跑测试')
  assert.equal(result.families.length, 5, `top-5 上限，实际 ${result.families.length}`)
  assert.ok(result.families.every((item) => Number(item.score) > 0), `每条都应 score>0：${JSON.stringify(result.families)}`)
  assert.equal(result.total, 6, `应报总族数 6，实际 ${result.total}`)
})

check('2) list query 按 score 降序（纯逻辑层）', () => {
  const result = listQuery(fuzzyStore, '跑测试')
  assertScoreDesc(result.families, 'manageFamilies query')
})

check('2) 排序主键是 score 不是 count：count 10 的低分族不能压过 count 2 的高分族', () => {
  const inverted = storeOf([
    ['git 推送', 10],
    ['git', 2],
  ])
  const result = listQuery(inverted, 'git')
  assert.deepEqual(result.families.map((item) => item.family), ['git', 'git 推送'], `实际 ${JSON.stringify(result.families)}`)
  assert.ok(result.families[0].score > result.families[1].score, '第一条 score 应更高')
  assert.ok(result.families[0].count < result.families[1].count, '第一条 count 应更低（证明没被 count 覆盖）')
})

// —————————————————————————————————————————————————————————————
// 2b) 工具层：engram_family list 的 query 排序 / 空族污染 / 全量 count 降序
// —————————————————————————————————————————————————————————————
function seedStore(dir, rows) {
  ensureDefaultTypes(dir)
  const store = readStore(dir)
  for (const [intent, action, family] of rows) {
    upsertExperience(store, { intent, action, outcome: 'success', family, type: '开发' }, {
      mergeThreshold: 1.1,
      replaceThreshold: 1.1,
    })
  }
  writeStore(dir, store)
}

function toolboxFor(dir) {
  const tools = buildTools((definition) => definition, { dataDir: dir })
  return (name, args) => tools.find((tool) => tool.name === name).execute(args)
}

check('2b) 工具层 engram_family list query 按 score 降序（不能被工具层 count 排序覆盖）', () => {
  const dir = makeTemp('exp-039-w1-family-order-')
  seedStore(dir, [
    ...Array.from({ length: 10 }, (_, index) => [`推送发布第 ${index} 次`, `git push 发布分支 ${index}`, 'git 推送']),
    ...Array.from({ length: 2 }, (_, index) => [`仓库查看第 ${index} 次`, `git 查看状态 ${index}`, 'git']),
  ])
  const call = toolboxFor(dir)
  const out = call('engram_family', { action: 'list', query: 'git' })
  assert.equal(out.families.length, 2, `两个族都应命中，实际 ${JSON.stringify(out.families)}`)
  assert.deepEqual(
    out.families.map((item) => item.family),
    ['git', 'git 推送'],
    `query 结果应按 score 降序（git 同名 1.0 > git 推送 0.75），实际 ${JSON.stringify(out.families)}`,
  )
  assert.ok(out.families[0].score >= out.families[1].score, '工具层回执也必须 score 降序')
})

check('2b) 工具层 engram_family list query 每条都应 score>0（空族登记不能混进结果）', () => {
  const dir = makeTemp('exp-039-w1-family-created-')
  seedStore(dir, [
    ['跑测试第 1 次', 'npm test 断言覆盖', '跑测试'],
    ['跑测试第 2 次', 'npm test 全量回归', '跑测试'],
  ])
  const call = toolboxFor(dir)
  const created = call('engram_family', { action: 'create', family: '空族甲' })
  assert.equal(created.created, true, `前提：空族甲已登记，实际 ${JSON.stringify(created)}`)
  const out = call('engram_family', { action: 'list', query: '跑测试' })
  assert.ok(
    out.families.every((item) => typeof item.score === 'number' && item.score > 0),
    `query 结果每条都应 score>0，实际 ${JSON.stringify(out.families)}`,
  )
  assert.ok(out.families.length <= 5, `query 结果应 ≤5，实际 ${out.families.length}`)
})

check('2b) 工具层 engram_family list 不传 query：全量且按 count 降序', () => {
  const dir = makeTemp('exp-039-w1-family-all-')
  seedStore(dir, [
    ...Array.from({ length: 10 }, (_, index) => [`推送发布第 ${index} 次`, `git push 发布分支 ${index}`, 'git 推送']),
    ...Array.from({ length: 2 }, (_, index) => [`仓库查看第 ${index} 次`, `git 查看状态 ${index}`, 'git']),
  ])
  const call = toolboxFor(dir)
  const out = call('engram_family', { action: 'list' })
  assert.deepEqual(out.families.map((item) => item.family), ['git 推送', 'git'], `实际 ${JSON.stringify(out.families)}`)
  assert.ok(out.families.every((item) => !('score' in item)), '全量列不该带 score')
})

// —————————————————————————————————————————————————————————————
// 3) engram_recall routes：候选族集合 / ≤3 / count 降序 / 无候选无 routes
// —————————————————————————————————————————————————————————————
function recallToolbox() {
  const dir = makeTemp('exp-039-w1-recall-')
  ensureDefaultTypes(dir)
  const call = toolboxFor(dir)
  return { dir, call }
}

function recordRows(call, rows) {
  for (const [intent, action, family] of rows) {
    const out = call('engram_record', { intent, action, outcome: 'success', family, type: '开发', force: true })
    assert.ok(typeof out.id === 'string' && out.id !== '', `记录失败：${JSON.stringify(out)}`)
  }
}

function routesFromCandidates(candidates) {
  const counts = new Map()
  for (const candidate of candidates) {
    const family = String(candidate.family || '')
    if (family !== '') counts.set(family, (counts.get(family) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([family, count]) => ({ family, count }))
    .sort((left, right) => (right.count - left.count) || left.family.localeCompare(right.family, 'zh'))
    .slice(0, 3)
}

check('3) routes 列出候选命中的全部族（两个族时精确等于候选族集合），count 与候选条数一致', () => {
  const { call } = recallToolbox()
  recordRows(call, [
    ['给插件跑回归测试 场景甲', 'npm test 甲 断言覆盖', '跑测试'],
    ['给插件跑回归测试 场景乙', 'npm test 乙 全量回归', '跑测试'],
    ['给插件跑回归测试 场景丙', 'git push 发布分支', 'git 推送'],
  ])
  const out = call('engram_recall', { intent: '给插件跑回归测试', limit: 5, detail: true })
  assert.equal(out.candidates.length, 3, `应召回 3 个候选，实际 ${out.candidates.length}`)
  assert.deepEqual(out.routes, [{ family: '跑测试', count: 2 }, { family: 'git 推送', count: 1 }])
  assert.deepEqual(out.routes, routesFromCandidates(out.candidates))
})

check('3) routes ≤3：四个族五个候选时只取条数最多的 3 个族，且按条数降序', () => {
  const { call } = recallToolbox()
  recordRows(call, [
    ['给插件跑回归测试 场景甲', 'npm test 甲 断言覆盖', '跑测试'],
    ['给插件跑回归测试 场景乙', 'npm test 乙 全量回归', '跑测试'],
    ['给插件跑回归测试 场景丙', 'git push 发布分支', 'git 推送'],
    ['给插件跑回归测试 场景丁', '写契约断言校验宿主', '写断言'],
    ['给插件跑回归测试 场景戊', '改测试设计去重', '改设计'],
  ])
  const out = call('engram_recall', { intent: '给插件跑回归测试', limit: 5, detail: true })
  assert.equal(out.candidates.length, 5, `应召回 5 个候选，实际 ${out.candidates.length}`)
  assert.ok(Array.isArray(out.routes), `应有 routes，实际 ${JSON.stringify(out.routes)}`)
  assert.equal(out.routes.length, 3, `routes 上限 3，实际 ${JSON.stringify(out.routes)}`)
  assert.deepEqual(out.routes[0], { family: '跑测试', count: 2 }, `条数最多的族应排第一，实际 ${JSON.stringify(out.routes)}`)
  for (let index = 1; index < out.routes.length; index += 1) {
    assert.ok(out.routes[index - 1].count >= out.routes[index].count, `routes 应按条数降序，实际 ${JSON.stringify(out.routes)}`)
  }
  const candidateFamilies = new Set(out.candidates.map((candidate) => candidate.family))
  assert.ok(out.routes.every((route) => candidateFamilies.has(route.family)), `routes 只能来自候选族，实际 ${JSON.stringify(out.routes)}`)
  assert.equal(new Set(out.routes.map((route) => route.family)).size, out.routes.length, 'routes 族名不应重复')
  for (const route of out.routes) {
    const expected = out.candidates.filter((candidate) => candidate.family === route.family).length
    assert.equal(route.count, expected, `route ${route.family} 的 count 应等于候选条数 ${expected}`)
  }
})

check('3) 无候选时回执不带 routes（有关联库但 query 不沾边）', () => {
  const { call } = recallToolbox()
  recordRows(call, [
    ['给插件跑回归测试 场景甲', 'npm test 甲 断言覆盖', '跑测试'],
  ])
  const out = call('engram_recall', { intent: '帮我订一张机票', limit: 5 })
  assert.equal((out.candidates || []).length, 0, `无关 intent 不应召回，实际 ${(out.candidates || []).length}`)
  assert.equal('routes' in out, false, `无候选不该有 routes，实际 ${JSON.stringify(out.routes)}`)
})

check('3) 空库无候选时回执不带 routes', () => {
  const { call } = recallToolbox()
  const out = call('engram_recall', { intent: '随便什么任务', limit: 5 })
  assert.equal((out.candidates || []).length, 0, '空库不应有候选')
  assert.equal('routes' in out, false, `空库不该有 routes，实际 ${JSON.stringify(out.routes)}`)
})

// —————————————————————————————————————————————————————————————
// 4) 提示段瘦身档：预算 / 四关键词 / 新口径 / 不再出现「动词+对象」
// —————————————————————————————————————————————————————————————
const hintDir = makeTemp('exp-039-w1-hint-')
const hint = renderHintSlim({ dataDir: hintDir }, 160)

check('4) renderHintSlim 指引行 ≤160 字，且含 engram_recall/verdicts/不必每轮/流水账', () => {
  const guide = hint.split('\n').find((line) => line.includes('engram_recall'))
  assert.ok(guide !== undefined, `提示段应含 engram_recall，实际 ${JSON.stringify(hint)}`)
  assert.ok([...guide].length <= 160, `指引行应 ≤160 字，实际 ${[...guide].length}`)
  for (const word of ['engram_recall', 'verdicts', '不必每轮', '流水账']) {
    assert.ok(guide.includes(word), `提示段应含「${word}」，实际 ${JSON.stringify(guide)}`)
  }
  assert.ok([...hint].length <= 160, `空库提示段应 ≤160 字，实际 ${[...hint].length}`)
})

check('4) 提示段含「族=可复用动作」「对象=描述+族+方向」，且不再出现「动词+对象」', () => {
  assert.ok(hint.includes('族=可复用动作'), `缺「族=可复用动作」：${JSON.stringify(hint)}`)
  assert.ok(hint.includes('对象=描述+族+方向'), `缺「对象=描述+族+方向」：${JSON.stringify(hint)}`)
  assert.ok(!hint.includes('动词+对象'), `提示段不该再出现「动词+对象」：${JSON.stringify(hint)}`)
})

check('4) renderHint 默认走瘦身档，同样不超标', () => {
  const out = renderHint({ dataDir: hintDir })
  assert.ok([...out].length <= 160, `默认提示段应 ≤160 字，实际 ${[...out].length}`)
  assert.ok(out.includes('engram_recall') && out.includes('verdicts'), `默认提示段缺关键词：${JSON.stringify(out)}`)
})

// —————————————————————————————————————————————————————————————
// 5) 工具描述：engram_recall / engram_family 教怎么搜，且无「动词+对象」
// —————————————————————————————————————————————————————————————
const descDir = makeTemp('exp-039-w1-desc-')
const descTools = buildTools((definition) => definition, { dataDir: descDir })
const recallDesc = descTools.find((tool) => tool.name === 'engram_recall').description
const familyDesc = descTools.find((tool) => tool.name === 'engram_family').description

check('5) engram_recall 描述含「怎么搜」「怎么读结果」「搜不到怎么办」', () => {
  assert.ok(recallDesc.includes('【怎么搜】'), `缺【怎么搜】：${recallDesc}`)
  assert.ok(recallDesc.includes('【怎么读结果】'), `缺【怎么读结果】：${recallDesc}`)
  assert.ok(recallDesc.includes('搜不到'), `缺「搜不到怎么办」：${recallDesc}`)
  assert.ok(recallDesc.includes('engram_family list query'), `缺「先搜族」引导：${recallDesc}`)
})

check('5) engram_family 描述含 query/关键词模糊搜族，且两个工具都不再出现「动词+对象」', () => {
  assert.ok(familyDesc.includes('query'), `缺 query 说明：${familyDesc}`)
  assert.ok(familyDesc.includes('关键词'), `缺关键词说明：${familyDesc}`)
  assert.ok(/query[^。]*关键词|关键词[^。]*query/u.test(familyDesc), `query 与关键词应在同一句：${familyDesc}`)
  assert.ok(!recallDesc.includes('动词+对象'), `engram_recall 仍有「动词+对象」：${recallDesc}`)
  assert.ok(!familyDesc.includes('动词+对象'), `engram_family 仍有「动词+对象」：${familyDesc}`)
  assert.ok(recallDesc.includes('routes[].family'), `engram_recall 应讲怎么读 routes：${recallDesc}`)
})

// —————————————————————————————————————————————————————————————
cleanup()
resetTagOverridesForTests()
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
