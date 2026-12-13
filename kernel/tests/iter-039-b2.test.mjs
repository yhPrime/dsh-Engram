/**
 * 0.39 B2 黑盒（第二轮）：工具接口规模 / 近名区分 / 从结果学族名 / 搜不到 / 只读不写。
 *
 * 黑盒口径：只经 buildTools 暴露的 engram_record / engram_family / engram_recall 三个工具接口
 * 观察回执，不 import family-tools / tools 的内部函数或常量。
 *
 * 覆盖（任务书本轮重点 1–5）：
 *   1. 规模模拟：造 200 个动作族，engram_family list query 仍只回 top-5、按 score 降序、
 *      不全量、耗时可控（<1s）、回执带 total。
 *   2. 近名区分：跑测试 / 跑校验、改代码 / 改文档 / 改路径，query 各能把对应族排到第一。
 *   3. 「从结果学族名」闭环：engram_recall({intent}) 的 routes[0].family 回搜
 *      engram_family list query 与 engram_recall({family}) 都能回到该族。
 *   4. 搜不到：无关 query 返回空或极少、不抛错、不硬凑；回执里有 total。
 *   5. 只读不写：list query 前后 library/_created-families.json 不变；create 才变。
 *
 * 写入链路一律用 mkdtemp 临时库，绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 * 运行：node kernel/tests/iter-039-b2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'

const RUN = 'node kernel/tests/iter-039-b2.test.mjs'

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

// ---------- 夹具：200 族临时库（唯一写入位置） ----------
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-039-b2-'))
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

/** 6 个预置类型：把 189 个合成族摊开，避免单类型族文件过多拖慢夹具写入。 */
const SYNTHETIC_TYPES = ['开发', '办公', '内容', '项目', '运维', '系统']

/** 用于让合成 intent 彼此不同（避免重复合并），字面与目标 query 无交集。 */
const SYNTHETIC_CHARS = '林森木火炎水土石金玉山江河海风云雨雪霜雾雷电花草树叶果瓜米麦豆麻丝棉纱线布衣帽袜桌椅床柜门窗墙屋楼台亭阁桥塔寺庙宫殿'

/** 11 个具名族、13 条记录（改文档 3 条，用于闭环时 routes 条数稳定）。 */
const CURATED = [
  ['跑测试', '先跑测试再提交', '跑测试是回归第一道门'],
  ['跑校验', '跑完校验再看结果', '校验全绿才算过'],
  ['跑回归', '跑回归守住旧行为', '回归用例先跑旧行为'],
  ['跑冒烟', '跑冒烟先看主链路', '冒烟只看主链路'],
  ['跑基准', '跑基准记录耗时', '基准对比看耗时'],
  ['跑覆盖率', '跑覆盖率看缺口', '覆盖率统计找缺口'],
  ['改代码', '改代码分小步提交', '小步重构只改一处'],
  ['改文档', '把计划书结论写进正文并复读', '更新计划书同步口径并复查'],
  ['改文档', '同步计划书口径到正文', '把计划书结论同步到正文'],
  ['改文档', '复查计划书结论再改正文', '更新计划书结论并复查正文'],
  ['改路径', '改路径先核对真实路径', '路径归一后再改'],
  ['写断言', '给插件补契约断言', '先读契约再写断言'],
  ['git 推送', 'git 推送前先 rebase', '推送分支前先同步'],
]
const CURATED_FAMILY_COUNT = new Set(CURATED.map(([family]) => family)).size // 11
const SYNTHETIC_FAMILY_COUNT = 189
const FAMILY_COUNT = CURATED_FAMILY_COUNT + SYNTHETIC_FAMILY_COUNT // 200
const RECORD_COUNT = CURATED.length + SYNTHETIC_FAMILY_COUNT // 202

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

function assertTop5Shape(result, label) {
  assert.ok(Array.isArray(result.families), `${label}：回执应有 families[]，实际 ${JSON.stringify(Object.keys(result || {}))}`)
  assert.ok(result.families.length <= 5, `${label}：query 最多回 top-5，实际 ${result.families.length}`)
  assert.ok(result.families.every((item) => Number(item.score) > 0), `${label}：命中族 score 都应 >0，实际 ${JSON.stringify(result.families)}`)
  assertScoreDesc(result.families, label)
  const names = familyNames(result)
  assert.equal(new Set(names).size, names.length, `${label}：families 不应出现重复族，实际 ${JSON.stringify(names)}`)
  for (const item of result.families) {
    assert.equal(typeof item.family, 'string', `${label}：family 应是字符串，实际 ${JSON.stringify(item)}`)
    assert.ok(Number.isFinite(Number(item.count)), `${label}：count 应是有限数字，实际 ${JSON.stringify(item)}`)
    assert.ok(Number.isFinite(Number(item.score)), `${label}：score 应是有限数字，实际 ${JSON.stringify(item)}`)
  }
}

/** 近名区分：query 应把 expected 排第一；若近名族也命中，其分数必须更低。 */
function assertQueryLeads(query, expected, peers, label) {
  const out = call('engram_family', { action: 'list', query })
  assertTop5Shape(out, label)
  assert.ok(out.families.length >= 1, `${label}：query「${query}」应命中至少一个族`)
  assert.equal(out.families[0].family, expected, `${label}：query「${query}」应把「${expected}」排第一，实际 ${JSON.stringify(out.families)}`)
  assert.equal(out.total, FAMILY_COUNT, `${label}：无关规模下 total 应为 ${FAMILY_COUNT}，实际 ${out.total}`)
  assert.equal(out.query, query, `${label}：回执应回显 query，实际 ${JSON.stringify(out.query)}`)
  for (const peer of peers) {
    const row = out.families.find((item) => item.family === peer)
    if (row !== undefined) {
      assert.ok(Number(row.score) < Number(out.families[0].score), `${label}：近名族「${peer}」分数应低于「${expected}」，实际 ${JSON.stringify(out.families)}`)
    }
  }
  return out
}

function timed(fn) {
  const started = performance.now()
  const value = fn()
  return { value, ms: performance.now() - started }
}

const CREATED_FAMILIES_FILE = path.join(DIR, 'library', '_created-families.json')

function createdFamiliesSnapshot() {
  try {
    return { exists: true, text: fs.readFileSync(CREATED_FAMILIES_FILE, 'utf8') }
  } catch {
    return { exists: false, text: '' }
  }
}

let fixture = null
function needFixture() {
  assert.ok(fixture !== null, '前置准备失败，后续用例无法进行')
  return fixture
}

// ---------- 前置：造 200 族（189 合成 + 11 具名） ----------
check(`前置：engram_record 写入 ${RECORD_COUNT} 条记录、覆盖 ${FAMILY_COUNT} 个动作族`, () => {
  const familiesSeen = new Set()
  for (let index = 0; index < SYNTHETIC_FAMILY_COUNT; index += 1) {
    const serial = String(index + 1).padStart(3, '0')
    const charA = SYNTHETIC_CHARS[index % SYNTHETIC_CHARS.length]
    const charB = SYNTHETIC_CHARS[(index * 7 + 3) % SYNTHETIC_CHARS.length]
    const family = `批量任务${serial}`
    const out = call('engram_record', {
      intent: `合成批次${serial}号处理${charA}${charB}`,
      action: `${charA}${charB}批次按序归档`,
      outcome: 'success',
      typeName: SYNTHETIC_TYPES[index % SYNTHETIC_TYPES.length],
      family,
      taskId: `fixture-syn-${serial}`,
    })
    assert.equal(out.skipped, undefined, `记录被拒记（${family}）：${JSON.stringify(out)}`)
    assert.equal(typeof out.id, 'string', `记录没拿到 id（${family}）：${JSON.stringify(out)}`)
    familiesSeen.add(family)
  }
  for (const [family, action, intent] of CURATED) {
    const out = call('engram_record', {
      intent,
      action,
      outcome: 'success',
      typeName: '开发',
      family,
      taskId: `fixture-cur-${family}-${intent}`,
    })
    assert.equal(out.skipped, undefined, `记录被拒记（${family}/${intent}）：${JSON.stringify(out)}`)
    assert.equal(typeof out.id, 'string', `记录没拿到 id（${family}/${intent}）：${JSON.stringify(out)}`)
    familiesSeen.add(family)
  }
  assert.equal(familiesSeen.size, FAMILY_COUNT, `夹具应覆盖 ${FAMILY_COUNT} 个族，实际 ${familiesSeen.size}`)

  // 全量列（不传 query）是控制台/调试口径：用它确认夹具规模，后续 query 断言都以 200 为基线。
  const all = call('engram_family', { action: 'list' })
  assert.equal(all.families.length, FAMILY_COUNT, `全量列应有 ${FAMILY_COUNT} 个族，实际 ${all.families.length}`)
  assert.equal(all.families.reduce((sum, item) => sum + Number(item.count || 0), 0), RECORD_COUNT, `各族 count 之和应等于记录数 ${RECORD_COUNT}`)
  assert.equal(all.families.find((item) => item.family === '改文档').count, 3, '改文档 应有 3 条记录（闭环夹具）')

  fixture = { recordCount: RECORD_COUNT, familyCount: FAMILY_COUNT }
})

// ---------- 1. 规模模拟：200 族下 query 仍只回 top-5、不全量、<1s ----------
check('1-1 200 族下 query「批量任务」命中 189 族：只回 top-5、不全量、total=200、score 降序', () => {
  needFixture()
  const { value, ms } = timed(() => call('engram_family', { action: 'list', query: '批量任务' }))
  assertTop5Shape(value, 'query 批量任务')
  assert.equal(value.families.length, 5, `189 个命中族应截到 top-5，实际 ${value.families.length}`)
  assert.ok(value.families.every((item) => item.family.startsWith('批量任务')), `命中族都应属于批量任务族：${JSON.stringify(familyNames(value))}`)
  assert.equal(value.total, FAMILY_COUNT, `total 应报 ${FAMILY_COUNT}，实际 ${value.total}`)
  assert.ok(ms < 1000, `200 族下 query 耗时应 <1s，实际 ${ms.toFixed(1)}ms`)
  console.log(`       （实测 ${ms.toFixed(1)}ms / ${FAMILY_COUNT} 族）`)
})

check('1-2 200 族下 query「跑」命中 6 族：只回 top-5、每条 score>0 且 score 降序', () => {
  needFixture()
  const out = call('engram_family', { action: 'list', query: '跑' })
  assertTop5Shape(out, 'query 跑')
  assert.equal(out.families.length, 5, `6 个命中族应截到 top-5，实际 ${JSON.stringify(familyNames(out))}`)
  assert.ok(out.families.every((item) => item.family.startsWith('跑')), `命中族都应属于跑*族：${JSON.stringify(familyNames(out))}`)
  assert.equal(out.total, FAMILY_COUNT, `total 应报 ${FAMILY_COUNT}，实际 ${out.total}`)
  assert.ok(out.families.length < out.total, 'query 不应全量返回族目录')
})

check('1-3 重复 3 次同样的 query：结果稳定，且每次耗时都 <1s', () => {
  needFixture()
  const runs = []
  const timings = []
  for (let index = 0; index < 3; index += 1) {
    const { value, ms } = timed(() => call('engram_family', { action: 'list', query: '批量任务' }))
    runs.push(familyNames(value))
    timings.push(ms)
  }
  assert.deepEqual(runs[1], runs[0], `第 2 次 query 结果应与第 1 次一致：${JSON.stringify(runs)}`)
  assert.deepEqual(runs[2], runs[0], `第 3 次 query 结果应与第 1 次一致：${JSON.stringify(runs)}`)
  for (const ms of timings) assert.ok(ms < 1000, `每次 query 都应 <1s，实际 ${timings.map((item) => item.toFixed(1)).join(' / ')}ms`)
  console.log(`       （3 次实测 ${timings.map((item) => item.toFixed(1)).join(' / ')}ms）`)
})

// ---------- 2. 族名相像时的区分 ----------
check('2-1 query「跑测试」：排第一的是 跑测试，近名族 跑校验 分数更低', () => {
  needFixture()
  assertQueryLeads('跑测试', '跑测试', ['跑校验', '跑回归', '跑冒烟', '跑基准', '跑覆盖率'], '跑测试')
})

check('2-2 query「跑校验」：排第一的是 跑校验，近名族 跑测试 分数更低', () => {
  needFixture()
  assertQueryLeads('跑校验', '跑校验', ['跑测试', '跑回归', '跑冒烟', '跑基准', '跑覆盖率'], '跑校验')
})

check('2-3 query「改代码」：排第一的是 改代码，近名族 改文档 / 改路径 分数更低', () => {
  needFixture()
  assertQueryLeads('改代码', '改代码', ['改文档', '改路径'], '改代码')
})

check('2-4 query「改文档」：排第一的是 改文档，近名族 改代码 / 改路径 分数更低', () => {
  needFixture()
  assertQueryLeads('改文档', '改文档', ['改代码', '改路径'], '改文档')
})

check('2-5 query「改路径」：排第一的是 改路径，近名族 改代码 / 改文档 分数更低', () => {
  needFixture()
  assertQueryLeads('改路径', '改路径', ['改代码', '改文档'], '改路径')
})

// ---------- 3. 「从结果学族名」闭环 ----------
let routesFixture = null
function needRoutes() {
  needFixture()
  if (routesFixture === null) {
    routesFixture = call('engram_recall', { intent: '更新计划书同步口径', limit: 8 })
  }
  return routesFixture
}

check('3-1 engram_recall({intent}) 回执带 routes（1..3 条），最相关族是 改文档 且 count=3', () => {
  needFixture()
  const out = needRoutes()
  assert.ok(Array.isArray(out.candidates) && out.candidates.length > 0, `该 intent 应召回候选：${JSON.stringify(out).slice(0, 300)}`)
  assert.ok(Array.isArray(out.routes), `回执顶层应有 routes[]：${JSON.stringify(Object.keys(out || {}))}`)
  assert.ok(out.routes.length >= 1 && out.routes.length <= 3, `routes 应为 1..3 条，实际 ${JSON.stringify(out.routes)}`)
  assert.equal(out.routes[0].family, '改文档', `最相关候选族应是 改文档：${JSON.stringify(out.routes)}`)
  assert.equal(out.routes[0].count, 3, `改文档 的 routes.count 应为 3：${JSON.stringify(out.routes[0])}`)
  for (let index = 1; index < out.routes.length; index += 1) {
    assert.ok(out.routes[index - 1].count >= out.routes[index].count, `routes 应按条数降序：${JSON.stringify(out.routes)}`)
  }
  const candidateFamilies = out.candidates.map((candidate) => {
    const evidence = Array.isArray(candidate && candidate.evidence) ? candidate.evidence : []
    return String((evidence[0] && evidence[0].family) || candidate.family || '')
  })
  assert.ok(candidateFamilies.includes('改文档'), `候选 evidence 应能读到族名 改文档：${JSON.stringify(candidateFamilies)}`)
})

check('3-2 按 routes[0].family 回搜 engram_family list query：第一仍是该族且 total=200', () => {
  needFixture()
  const routes = needRoutes().routes
  assert.ok(routes.length > 0, '前置：需要 routes')
  const family = routes[0].family
  const out = call('engram_family', { action: 'list', query: family })
  assertTop5Shape(out, `回搜 ${family}`)
  assert.equal(out.families[0] && out.families[0].family, family, `按 routes 族名「${family}」回搜应排第一：${JSON.stringify(out.families)}`)
  assert.ok(Number(out.families[0].score) > 0, `回搜「${family}」score 应 >0：${JSON.stringify(out.families[0])}`)
  assert.equal(out.total, FAMILY_COUNT, `total 应报 ${FAMILY_COUNT}，实际 ${out.total}`)
})

check('3-3 按 routes[0].family 取 engram_recall({family})：回到该族，候选都带该族名', () => {
  needFixture()
  const routes = needRoutes().routes
  assert.ok(routes.length > 0, '前置：需要 routes')
  const family = routes[0].family
  const out = call('engram_recall', { family })
  assert.equal(out.mode, 'family', `按族取应走 family 模式：${JSON.stringify(out).slice(0, 200)}`)
  assert.equal(out.family, family, `回执族名应与 routes 一致：${JSON.stringify(out.family)}`)
  assert.ok(Number(out.count) >= 1, `族「${family}」应有经验：${out.count}`)
  assert.ok(Array.isArray(out.candidates) && out.candidates.length > 0, `族「${family}」应取到候选`)
  for (const candidate of out.candidates) {
    assert.equal(candidate.family, family, `族召回候选应带族名「${family}」：${JSON.stringify(candidate)}`)
  }
})

// ---------- 4. 搜不到：空/极少、不抛错、有 total ----------
check('4-1 无关 query「烘焙蛋糕菜谱」：families 为空、不抛错、total 仍是 200', () => {
  needFixture()
  const out = call('engram_family', { action: 'list', query: '烘焙蛋糕菜谱' })
  assert.deepEqual(out.families, [], `无关 query 不该硬凑命中：${JSON.stringify(out.families)}`)
  assert.equal(out.total, FAMILY_COUNT, `无关 query 仍应报 total=${FAMILY_COUNT}，实际 ${out.total}`)
  assert.equal(out.query, '烘焙蛋糕菜谱', '回执应回显 query')
})

check('4-2 另一个无关 query「摄影构图布光技巧」：至多 2 个族、命中族 score>0、有 total', () => {
  needFixture()
  const out = call('engram_family', { action: 'list', query: '摄影构图布光技巧' })
  assert.ok(out.families.length <= 2, `无关 query 至多极少数命中，实际 ${JSON.stringify(out.families)}`)
  assert.ok(out.families.every((item) => Number(item.score) > 0), `命中族 score 都应 >0：${JSON.stringify(out.families)}`)
  assert.equal(out.total, FAMILY_COUNT, `无关 query 仍应报 total=${FAMILY_COUNT}，实际 ${out.total}`)
})

// ---------- 5. 只读不写：_created-families.json ----------
check('5-1 记录链路 + list query 不写「空族登记表」：查询前后文件都不存在', () => {
  needFixture()
  const before = createdFamiliesSnapshot()
  assert.equal(before.exists, false, `engram_record / list query 不该写 library/_created-families.json：${JSON.stringify(before)}`)
  for (const query of ['跑测试', '批量任务', '改文档', '烘焙蛋糕菜谱']) {
    call('engram_family', { action: 'list', query })
  }
  const after = createdFamiliesSnapshot()
  assert.deepEqual(after, before, `list query 前后 library/_created-families.json 应不变，实际 before=${JSON.stringify(before)} after=${JSON.stringify(after)}`)
})

check('5-2 engram_family create 才写「空族登记表」：文件出现且登记了该族', () => {
  needFixture()
  const created = call('engram_family', { action: 'create', family: '整理笔记' })
  assert.equal(created.created, true, `空族应登记成功：${JSON.stringify(created)}`)
  const snapshot = createdFamiliesSnapshot()
  assert.equal(snapshot.exists, true, 'create 后应写出 library/_created-families.json')
  let parsed = null
  assert.doesNotThrow(() => { parsed = JSON.parse(snapshot.text) }, `登记表应是合法 JSON：${snapshot.text}`)
  assert.ok(Array.isArray(parsed.created), `登记表应有 created[]：${snapshot.text}`)
  assert.ok(parsed.created.includes('整理笔记'), `登记表应包含 整理笔记：${snapshot.text}`)
})

check('5-3 create 之后再 list query：登记表字节不变，query 仍只回 top-5', () => {
  needFixture()
  const before = createdFamiliesSnapshot()
  assert.equal(before.exists, true, '前置：5-2 已写出登记表')
  for (const query of ['跑测试', '整理笔记', '批量任务']) {
    call('engram_family', { action: 'list', query })
  }
  const after = createdFamiliesSnapshot()
  assert.deepEqual(after, before, `create 后的 list query 不该改写登记表，实际 before=${JSON.stringify(before)} after=${JSON.stringify(after)}`)
  const out = call('engram_family', { action: 'list', query: '批量任务' })
  assertTop5Shape(out, 'create 后 query 批量任务')
  assert.equal(out.families.length, 5, `create 后 query 仍应只回 top-5，实际 ${out.families.length}`)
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
