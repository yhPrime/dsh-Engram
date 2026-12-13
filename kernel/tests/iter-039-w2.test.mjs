/**
 * 0.39 · W2 白盒测试（第二轮）：复验 round1 修的六处，并往边上再挖洞。
 *
 * 覆盖：
 *  1) familyMatchScore 精确同名短接：1 字族名（写/a）、归一化别名（git push→git 推送、
 *     npm test→跑测试、npm i→安装依赖、全角/制表/大小写）；score 恰为 1；无关族不得被短接成 1。
 *  2) queryStateOf 截断 200 码点：10 万字符 query 不炸；第 200/201 码点边界；emoji 边界不劈代理对；
 *     query 摘要只算一次（2000 族 10 万 query 与短 query 同量级）；
 *     [缺陷] 每族各带 1 个方向标签时，耗时仍应随族数线性（directionsOfFamily 当前每族全表扫词表）。
 *  3) renderHintSlim 硬 cap：按码元截断、不劈代理对、.length ≤ cap（含 emoji 待判定行全 cap 扫描）。
 *  4) engram_family list（只读）不写盘：_created-families.json mtime/内容/文件快照都不变；create 才写。
 *     [缺陷] 未初始化 dataDir（无 library/）时 create 返回「已登记」却不落盘，第二次 create 仍返回 created:true。
 *  5) slimEvidence 保留 family：默认回执每条 evidence（含同候选第 2 条）都带所属族，与描述承诺一致。
 *  6) 方向标签参与匹配：族名无关、方向命中也能进候选；族名/方向都不沾的族不进；方向命中不冒充 score=1。
 *
 * 只读代码 + 只写 fs.mkdtempSync 临时目录，不触碰真实经验库。
 * Run: node kernel/tests/iter-039-w2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

import { manageFamilies } from '../family-tools.js'
import { buildTools } from '../tools.js'
import {
  ensureDefaultTypes,
  readStore,
  renderHintSlim,
  upsertExperience,
  writeStore,
} from '../store.js'
import {
  directionsOfFamily,
  ensureTagOverrides,
  resetTagOverridesForTests,
  saveTagOverride,
} from '../tag-registry.js'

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
let defectOpen = 0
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

/**
 * 已知缺陷探针：断言的是「应该怎样」。当前实现没做到时打 DEFECT 并保留证据，
 * 不计入 FAIL（不阻塞本文件绿跑），但会出现在本轮报告的 DEFECTS 清单里；
 * 修好后同一断言会转成 ok，不需要改测试。
 */
function knownDefect(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    defectOpen += 1
    console.log(`  DEFECT ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

/** 只给 manageFamilies 看的极简 store：族名 + 行数。 */
function storeOf(pairs) {
  const experiences = []
  for (const [family, count] of pairs) {
    for (let index = 0; index < count; index += 1) {
      experiences.push({ id: `${family}-${index}`, family, context: [] })
    }
  }
  return { experiences }
}

function listQuery(store, query) {
  return manageFamilies(store, 'list', query === undefined ? {} : { query }).result
}

function familyNames(result) {
  return (result.families || []).map((item) => item.family)
}

function assertScoreDesc(families, label) {
  for (let index = 1; index < families.length; index += 1) {
    assert.ok(
      Number(families[index - 1].score) >= Number(families[index].score),
      `${label}：第 ${index + 1} 条 score 应不高于前一条，实际 ${JSON.stringify(families.map((item) => [item.family, item.score]))}`,
    )
  }
}

function toolbox(dir) {
  const tools = buildTools((definition) => definition, { dataDir: dir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return tool.execute(args)
  }
}

function seedStore(dir, rows) {
  ensureDefaultTypes(dir)
  const store = readStore(dir)
  for (const row of rows) {
    upsertExperience(store, { outcome: 'success', type: '开发', ...row }, {
      mergeThreshold: 1.1,
      replaceThreshold: 1.1,
    })
  }
  writeStore(dir, store)
}

/** 直接铺 tag-registry.json（临时目录）并让模块级词表索引加载它。 */
function writeDirectionTags(dir, entries) {
  const tags = entries.map((entry) => ({
    name: entry.name,
    facet: 'direction',
    family: entry.family,
    aliases: Array.isArray(entry.aliases) ? entry.aliases : [],
    description: '',
  }))
  fs.writeFileSync(path.join(dir, 'tag-registry.json'), `${JSON.stringify({ version: 1, tags }, null, 2)}\n`, 'utf8')
  ensureTagOverrides(dir)
}

function minDuration(fn, runs = 3) {
  fn() // 预热
  let best = Number.POSITIVE_INFINITY
  for (let index = 0; index < runs; index += 1) {
    const started = performance.now()
    fn()
    const elapsed = performance.now() - started
    if (elapsed < best) best = elapsed
  }
  return best
}

function loneSurrogateOffsets(text) {
  const value = String(text)
  const out = []
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) { index += 1; continue }
      out.push(index)
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out.push(index)
    }
  }
  return out
}

function snapshotFiles(root) {
  const out = new Map()
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      const stat = fs.statSync(full)
      out.set(path.relative(root, full).split(path.sep).join('/'), `${stat.size}:${stat.mtimeMs}`)
    }
  }
  if (fs.existsSync(root)) walk(root)
  return out
}

function diffSnapshots(before, after) {
  const diffs = []
  for (const [key, value] of before) {
    if (after.get(key) !== value) diffs.push(`${key}（前 ${value} → 后 ${after.get(key) === undefined ? '缺失' : after.get(key)}）`)
  }
  for (const key of after.keys()) {
    if (!before.has(key)) diffs.push(`${key}（新增：${after.get(key)}）`)
  }
  return diffs
}

resetTagOverridesForTests()

// —————————————————————————————————————————————————————————————
// 1) 精确同名短接：1 字 / 归一化别名 / 不得误伤
// —————————————————————————————————————————————————————————————
const exactStore = storeOf([
  ['写', 2],
  ['改代码', 3],
  ['做课件', 1],
  ['a', 1],
  ['b', 1],
  ['git 推送', 2],
  ['git', 5],
  ['跑测试', 1],
  ['跑测试甲', 40],
  ['跑校验', 1],
])

check('1) 1 字族名「写」精确同名：只有「写」得 1，无关族不出现（不被短接成 1）', () => {
  const result = listQuery(exactStore, '写')
  assert.deepEqual(familyNames(result), ['写'], `query「写」只应命中同名族，实际 ${JSON.stringify(result.families)}`)
  assert.equal(result.families[0].score, 1, `同名应恰为 1，实际 ${result.families[0].score}`)
  const ones = result.families.filter((item) => item.score === 1)
  assert.equal(ones.length, 1, `score=1 的族应恰好 1 个，实际 ${JSON.stringify(ones)}`)
})

check('1) 1 字拉丁族名「a」：大小写/前后空白归一后同名，仅「a」得 1', () => {
  for (const query of ['a', 'A', ' a ', '\ta\t', '\u3000a\u3000']) {
    const result = listQuery(exactStore, query)
    assert.deepEqual(familyNames(result), ['a'], `query ${JSON.stringify(query)} 只应命中「a」，实际 ${JSON.stringify(result.families)}`)
    assert.equal(result.families[0].score, 1, `query ${JSON.stringify(query)} 同名应恰为 1`)
  }
})

check('1) 归一化别名短接：git push/npm test/npm i、全角/制表/多空格都命中规范族名且 score=1', () => {
  const cases = [
    ['git push', 'git 推送'],
    ['GIT  PUSH', 'git 推送'],
    ['git\tpush', 'git 推送'],
    ['ＧＩＴ ＰＵＳＨ', 'git 推送'],
    ['git 推送', 'git 推送'],
    ['npm test', '跑测试'],
    ['npm  test', '跑测试'],
    ['npm i', '安装依赖'],
  ]
  const store = storeOf([['git 推送', 1], ['git', 3], ['跑测试', 1], ['安装依赖', 1], ['跑校验', 1]])
  for (const [query, expected] of cases) {
    const result = listQuery(store, query)
    const hit = result.families.find((item) => item.family === expected)
    assert.ok(hit !== undefined, `query ${JSON.stringify(query)} 应命中「${expected}」，实际 ${JSON.stringify(result.families)}`)
    assert.equal(hit.score, 1, `query ${JSON.stringify(query)} 对「${expected}」应恰为 1，实际 ${hit.score}`)
    const ones = result.families.filter((item) => item.score === 1)
    assert.equal(ones.length, 1, `query ${JSON.stringify(query)}：score=1 的族应恰好 1 个，实际 ${JSON.stringify(ones)}`)
  }
})

check('1) 无关 query 零命中；非同名族严格 <1；近义族 >0', () => {
  for (const query of ['订机票', 'zzzzzz', '😀😀']) {
    const result = listQuery(exactStore, query)
    assert.equal(result.families.length, 0, `query ${JSON.stringify(query)} 应零命中，实际 ${JSON.stringify(result.families)}`)
  }
  const near = listQuery(exactStore, '跑测试')
  const alias = near.families.find((item) => item.family === '跑校验')
  assert.ok(alias !== undefined && alias.score > 0, `近义族「跑校验」应 >0：${JSON.stringify(near.families)}`)
  assert.ok(alias.score < 1, `近义族「跑校验」不应被短接成 1：${alias.score}`)
  const push = listQuery(exactStore, 'git push')
  const git = push.families.find((item) => item.family === 'git')
  assert.ok(git !== undefined && git.score > 0 && git.score < 1, `族「git」只是部分重叠，应 0<score<1：${JSON.stringify(push.families)}`)
})

check('1) 同名短接不被 count 压过：count=1 的「跑测试」压过 count=40 的「跑测试甲」', () => {
  const result = listQuery(exactStore, '跑测试')
  assert.equal(result.families[0].family, '跑测试', `同名族应排第一，实际 ${JSON.stringify(result.families)}`)
  assert.equal(result.families[0].score, 1)
  assert.equal(result.families[0].count, 1)
  const other = result.families.find((item) => item.family === '跑测试甲')
  assert.ok(other !== undefined && other.count === 40, '前提：跑测试甲 count=40')
  assert.ok(other.score < 1, `非同名族必须 <1，实际 ${other.score}`)
})

check('1) 空 query 不进模糊分支：不传/空串/空白/非字符串都全量、无 score、无 query、count 降序', () => {
  for (const [label, args] of [
    ['不传', {}],
    ['空串', { query: '' }],
    ['空白', { query: '   \t\n' }],
    ['非字符串', { query: 123 }],
    ['null', { query: null }],
  ]) {
    const result = manageFamilies(exactStore, 'list', args).result
    assert.equal(result.families.length, 10, `${label}：应全量列 10 个族，实际 ${result.families.length}`)
    assert.ok(result.families.every((item) => !('score' in item)), `${label}：全量列不该带 score`)
    assert.ok(!('query' in result), `${label}：不该走模糊分支（无 query 回执字段）`)
    for (let index = 1; index < result.families.length; index += 1) {
      assert.ok(result.families[index - 1].count >= result.families[index].count, `${label}：应按 count 降序`)
    }
  }
})

// —————————————————————————————————————————————————————————————
// 2) queryStateOf 200 码点截断 / 代理对 / 摘要只算一次 / 线性
// —————————————————————————————————————————————————————————————
const truncStore = storeOf([['甲', 1], ['乙', 1], ['丙甲丁', 1]])
const longCjkQuery = `跑测试拦截${'甲乙丙丁戊己庚辛'.repeat(12500)}`

check('2) 10 万字符 query 不炸：返回合法 top-5、score 有限、total 不变', () => {
  assert.ok(longCjkQuery.length >= 100000, `夹具长度不足：${longCjkQuery.length}`)
  const result = listQuery(truncStore, longCjkQuery)
  assert.ok(Array.isArray(result.families), 'families 不是数组')
  assert.ok(result.families.length <= 5, `应 ≤5，实际 ${result.families.length}`)
  assert.equal(result.total, 3, `total 应保持 3，实际 ${result.total}`)
  for (const item of result.families) {
    assert.ok(Number.isFinite(Number(item.score)) && Number(item.score) > 0, `score 应有限且 >0：${JSON.stringify(item)}`)
  }
  assert.ok(Array.from(result.query).length <= 200, `回执 query 应截到 200 码点，实际 ${Array.from(result.query).length}`)
  assert.deepEqual(loneSurrogateOffsets(result.query), [], '回执 query 截断不得留下孤立代理项')
})

check('2) 200 码点边界：第 200 个码点仍参与匹配，第 201 个被截掉', () => {
  const qEndsAt200 = `${'甲'.repeat(199)}乙` // 199 甲 + 乙 = 200 码点，乙应能匹配
  const q201 = `${'甲'.repeat(200)}乙` // 乙 在第 201 码点，应被截掉
  assert.equal(Array.from(qEndsAt200).length, 200)
  assert.equal(Array.from(q201).length, 201)
  const names200 = familyNames(listQuery(truncStore, qEndsAt200))
  const names201 = familyNames(listQuery(truncStore, q201))
  assert.ok(names200.includes('乙'), `第 200 码点的「乙」应命中，实际 ${JSON.stringify(names200)}`)
  assert.ok(!names201.includes('乙'), `第 201 码点的「乙」应被截断，实际 ${JSON.stringify(names201)}`)
  assert.ok(names201.includes('甲'), '截断后仍应命中「甲」')
})

check('2) 截断按码点不劈代理对：199 emoji + 第 200 码点「甲」仍能命中', () => {
  // 若按码元 slice(0,200) 会只剩 100 个 emoji，「甲」被丢掉；按码点则保留到「甲」。
  const query = `${'😀'.repeat(199)}甲${'x'.repeat(200)}`
  const result = listQuery(truncStore, query)
  assert.ok(familyNames(result).includes('甲'), `199 emoji 后第 200 码点的「甲」应命中（按码点截断），实际 ${JSON.stringify(result.families)}`)
  assert.deepEqual(loneSurrogateOffsets(String(result.query)), [], '回执 query 不应有孤立代理项')
})

check('2) 5 万 emoji（10 万码元）query 不崩，回执 query ≤200 码点且无孤立代理项', () => {
  const query = '😀'.repeat(50000)
  assert.equal(query.length, 100000)
  const result = listQuery(truncStore, query)
  assert.ok(Array.isArray(result.families), 'families 不是数组')
  assert.equal(result.families.length, 0, `纯 emoji 无词面信号，应零命中，实际 ${JSON.stringify(result.families)}`)
  assert.ok(Array.from(result.query).length <= 200, `回执 query 应 ≤200 码点，实际 ${Array.from(result.query).length}`)
  assert.deepEqual(loneSurrogateOffsets(result.query), [], '回执 query 不应有孤立代理项')
})

check('2) query 摘要只算一次：2000 族下 10 万 query 与短 query 同量级', () => {
  const families = Array.from({ length: 2000 }, (_, index) => [`动作族${index}`, 1])
  const store = storeOf(families)
  const longMin = minDuration(() => manageFamilies(store, 'list', { query: longCjkQuery }), 3)
  const shortMin = minDuration(() => manageFamilies(store, 'list', { query: '跑测试' }), 3)
  const result = manageFamilies(store, 'list', { query: longCjkQuery }).result
  assert.ok(result.families.length <= 5, `应 ≤5，实际 ${result.families.length}`)
  assert.equal(result.total, 2000, `total 应为 2000，实际 ${result.total}`)
  assert.ok(longMin < 1500, `2000 族 × 10 万 query 应 <1500ms，实际 ${longMin.toFixed(1)}ms（query 摘要疑似每族重算）`)
  assert.ok(
    longMin <= shortMin * 20 + 300,
    `10 万 query 与短 query 应同量级（摘要只算一次）：短 ${shortMin.toFixed(1)}ms，长 ${longMin.toFixed(1)}ms`,
  )
})

knownDefect('[缺陷] 每族各带 1 个方向时，耗时仍应随族数线性（当前 directionsOfFamily 每族全表扫词表）', () => {
  const query = '动作族42 的做法'
  const linearTolerance = 8 // 200→800 族（4×），线性实现应 ≤4× 上下；当前两次 directionsOfFamily 全表扫 → 平方级

  resetTagOverridesForTests()
  const tagDir200 = makeTemp('exp-039-w2-tags200-')
  writeDirectionTags(tagDir200, Array.from({ length: 200 }, (_, index) => ({
    name: `W200方向${index}`, family: `动作族${index}`,
  })))
  const store200 = storeOf(Array.from({ length: 200 }, (_, index) => [`动作族${index}`, 1]))
  const withDirections200 = minDuration(() => manageFamilies(store200, 'list', { query }), 3)

  resetTagOverridesForTests()
  const tagDir800 = makeTemp('exp-039-w2-tags800-')
  writeDirectionTags(tagDir800, Array.from({ length: 800 }, (_, index) => ({
    name: `W800方向${index}`, family: `动作族${index}`,
  })))
  const store800 = storeOf(Array.from({ length: 800 }, (_, index) => [`动作族${index}`, 1]))
  const withDirections800 = minDuration(() => manageFamilies(store800, 'list', { query }), 3)
  const result = manageFamilies(store800, 'list', { query }).result
  assert.equal(result.families[0].family, '动作族42', `功能性前提：应命中「动作族42」，实际 ${JSON.stringify(result.families)}`)

  assert.ok(
    withDirections800 < 500,
    `800 族（各 1 方向）× 短 query 用时 ${withDirections800.toFixed(1)}ms，超 500ms；`
      + '预期 directionsOfFamily 只算一次/每族 O(1) 取，而不是每族扫全词表',
  )
  assert.ok(
    withDirections800 <= withDirections200 * linearTolerance,
    `200→800 族（各 1 方向）耗时 ${withDirections200.toFixed(1)}ms → ${withDirections800.toFixed(1)}ms`
      + `（${(withDirections800 / withDirections200).toFixed(1)}×，超线性容差 ${linearTolerance}×）；`
      + '族数翻倍时方向标签也翻倍，当前实现是 O(族数×方向数)',
  )
})

check('2-对照) 无方向标签时同样规模仍线性且 <300ms（证明平方项来自每族扫方向词表）', () => {
  resetTagOverridesForTests()
  const query = '动作族42 的做法'
  const store200 = storeOf(Array.from({ length: 200 }, (_, index) => [`动作族${index}`, 1]))
  const store800 = storeOf(Array.from({ length: 800 }, (_, index) => [`动作族${index}`, 1]))
  const plain200 = minDuration(() => manageFamilies(store200, 'list', { query }), 3)
  const plain800 = minDuration(() => manageFamilies(store800, 'list', { query }), 3)
  assert.ok(plain800 < 300, `800 族无方向应 <300ms，实际 ${plain800.toFixed(1)}ms`)
  assert.ok(plain800 <= plain200 * 8, `200→800 族无方向应线性（≤8×）：${plain200.toFixed(1)}ms → ${plain800.toFixed(1)}ms`)
})

// —————————————————————————————————————————————————————————————
// 3) renderHintSlim 硬 cap：码元截断 / 不劈代理对 / ≤cap
// —————————————————————————————————————————————————————————————
const hintDir = makeTemp('exp-039-w2-hint-')
ensureDefaultTypes(hintDir)
{
  const store = readStore(hintDir)
  const type = store.types.find((item) => item.system !== true) || store.types[0]
  const emojiRun = '😀🎉🧪'.repeat(12)
  store.experiences.push(
    {
      id: 'pend_a', taskId: 'pend_a', intent: `先做甲任务 ${emojiRun}`, action: 'npm test 全量回归',
      outcome: 'success', G: 0.8, verdict: 'pending', typeId: type.id, typeName: type.name, context: [],
      ts: '2026-01-01T00:00:00.000Z', registeredAt: '2026-01-01T00:00:00.000Z', family: '跑测试',
    },
    {
      id: 'pend_b', taskId: 'pend_b', intent: `再做乙任务 ${emojiRun}`, action: 'git push 发布分支',
      outcome: 'success', G: 0.8, verdict: 'pending', typeId: type.id, typeName: type.name, context: [],
      ts: '2026-01-02T00:00:00.000Z', registeredAt: '2026-01-02T00:00:00.000Z', family: 'git 推送',
    },
  )
  writeStore(hintDir, store)
}

const fullHint = renderHintSlim({ dataDir: hintDir }, 1400)

check('3) 夹具前提：提示段含 2 条待判定行且带 emoji', () => {
  assert.ok(fullHint.includes('待判定 2 条'), `提示段缺待判定行：${JSON.stringify(fullHint)}`)
  assert.ok(fullHint.includes('😀'), `提示段缺 emoji：${JSON.stringify(fullHint)}`)
  assert.ok(loneSurrogateOffsets(fullHint).length === 0, `完整提示段不应有孤立代理项：${JSON.stringify(loneSurrogateOffsets(fullHint))}`)
})

{
  const nl1 = fullHint.indexOf('\n')
  const nl2 = nl1 === -1 ? -1 : fullHint.indexOf('\n', nl1 + 1)
  const pendingEnd = nl2 === -1 ? fullHint.length : nl2 // guide + 待判定 行结束位置（稳定前缀边界）
  const sweepEnd = Math.min(pendingEnd - 1, 360)
  const highCuts = []
  for (let cut = 81; cut <= sweepEnd; cut += 1) {
    const code = fullHint.charCodeAt(cut - 1)
    if (code >= 0xd800 && code <= 0xdbff) highCuts.push(cut)
  }

  check('3) 全 cap 扫描（80..稳定前缀末）：.length ≤ cap、是完整提示段前缀、无孤立代理项', () => {
    assert.ok(highCuts.length > 0, `夹具里应在 cap 扫描区间内出现高代理项，实际 pendingEnd=${pendingEnd}`)
    for (let cap = 80; cap <= sweepEnd; cap += 1) {
      const text = renderHintSlim({ dataDir: hintDir }, cap)
      assert.ok(text.length <= cap, `cap=${cap}：.length=${text.length} 超过硬 cap`)
      assert.ok(fullHint.startsWith(text), `cap=${cap}：截断结果应是完整提示段的前缀，实际末尾 ${JSON.stringify(text.slice(-12))}`)
      assert.deepEqual(loneSurrogateOffsets(text), [], `cap=${cap}：出现孤立代理项（截断劈开代理对）：${JSON.stringify(text.slice(-12))}`)
      assert.ok(text.length >= cap - 1, `cap=${cap}：只允许因代理对退让 1 个码元，实际长度 ${text.length}`)
    }
  })

  check('3) cap 正好落在 emoji 高代理项后：退一格，长度 cap-1 且等于前缀切片', () => {
    const cap = highCuts[0]
    const text = renderHintSlim({ dataDir: hintDir }, cap)
    assert.equal(text.length, cap - 1, `cap=${cap} 落在高代理项上应退一格，实际长度 ${text.length}`)
    assert.equal(text, fullHint.slice(0, cap - 1), '退格后应等于完整提示段的前缀切片')
    assert.deepEqual(loneSurrogateOffsets(text), [], '退格后不应有孤立代理项')
    // 下一个码元边界（cap+1，落在低代理项后=完整 emoji）正常截断
    const next = renderHintSlim({ dataDir: hintDir }, cap + 1)
    assert.ok(next.length <= cap + 1, `cap=${cap + 1}：.length 超 cap`)
    assert.deepEqual(loneSurrogateOffsets(next), [], '完整 emoji 截断不应产生孤立代理项')
    assert.ok(next.length >= cap, '完整 emoji 后截断不应额外退让')
  })

  check('3) 稳定前缀之后的 cap（族目录行被裁剪区）仍满足 .length ≤ cap 且不劈代理对', () => {
    for (let cap = Math.max(80, pendingEnd); cap < fullHint.length; cap += 1) {
      const text = renderHintSlim({ dataDir: hintDir }, cap)
      assert.ok(text.length <= cap, `cap=${cap}：.length=${text.length} 超过硬 cap`)
      assert.deepEqual(loneSurrogateOffsets(text), [], `cap=${cap}：出现孤立代理项`)
      assert.ok(!/\r|\u2028|\u2029/u.test(text), `cap=${cap}：提示段被折行（出现行分隔符）`)
    }
  })

  check('3) cap 足够大时不截断：返回完整提示段', () => {
    const text = renderHintSlim({ dataDir: hintDir }, Math.max(400, fullHint.length + 50))
    assert.equal(text, fullHint, 'cap 足够大时应原样返回完整提示段')
  })
}

check('3) 空库提示段在 cap=80/100/160/1400 下都不超硬 cap、无孤立代理项', () => {
  const emptyDir = makeTemp('exp-039-w2-hint-empty-')
  for (const cap of [80, 100, 160, 1400]) {
    const text = renderHintSlim({ dataDir: emptyDir }, cap)
    assert.ok(text.length <= cap, `cap=${cap}：.length=${text.length} 超过硬 cap`)
    assert.deepEqual(loneSurrogateOffsets(text), [], `cap=${cap}：出现孤立代理项`)
  }
})

// —————————————————————————————————————————————————————————————
// 4) engram_family list（只读）不写盘；create 才写
// —————————————————————————————————————————————————————————————
const roDir = makeTemp('exp-039-w2-ro-')
seedStore(roDir, [
  { intent: '跑回归测试 甲', action: 'npm test 全量回归', family: '跑测试' },
  { intent: '发布分支 乙', action: 'git push 发布分支', family: 'git 推送' },
])
const roCall = toolbox(roDir)
const createdForRo = roCall('engram_family', { action: 'create', family: '空族甲' })
const recFile = path.join(roDir, 'library', '_created-families.json')
const PAST_MTIME_MS = 1600000000000
const PAST_MTIME = new Date(PAST_MTIME_MS)

check('4) 前提：create 写过空族登记表（create 才写）', () => {
  assert.equal(createdForRo.created, true, `create 应成功：${JSON.stringify(createdForRo)}`)
  assert.ok(fs.existsSync(recFile), `create 后应有 _created-families.json：${JSON.stringify(fs.readdirSync(path.join(roDir, 'library'), { recursive: true }))}`)
  const parsed = JSON.parse(fs.readFileSync(recFile, 'utf8'))
  assert.deepEqual(parsed.created, ['空族甲'], `登记表应含「空族甲」：${JSON.stringify(parsed)}`)
})

check('4) 只读 list（全量/query/空串/长 query/无关 query）不改 _created-families.json 的 mtime/内容，也不改任何文件', () => {
  fs.utimesSync(recFile, PAST_MTIME, PAST_MTIME)
  const recBefore = fs.readFileSync(recFile, 'utf8')
  const rowsBefore = readStore(roDir).experiences.map((row) => [row.id, row.family, row.verdict])
  const snapshotBefore = snapshotFiles(roDir)
  const calls = [
    { action: 'list' },
    { action: 'list', query: '跑测试' },
    { action: 'list', query: '' },
    { action: 'list', query: '   ' },
    { action: 'list', query: '完全无关' },
    { action: 'list', query: 'x'.repeat(100000) },
  ]
  for (const args of calls) {
    const out = roCall('engram_family', args)
    assert.ok(Array.isArray(out.families), `list 应返回 families：${JSON.stringify(out).slice(0, 200)}`)
  }
  assert.equal(fs.statSync(recFile).mtimeMs, PAST_MTIME_MS, `只读 list 改写了 _created-families.json 的 mtime：${fs.statSync(recFile).mtimeMs}`)
  assert.equal(fs.readFileSync(recFile, 'utf8'), recBefore, '只读 list 改写了 _created-families.json 内容')
  assert.deepEqual(diffSnapshots(snapshotBefore, snapshotFiles(roDir)), [], '只读 list 不应改任何文件（含 mtime）')
  assert.deepEqual(readStore(roDir).experiences.map((row) => [row.id, row.family, row.verdict]), rowsBefore, '只读 list 不应改经验行')
})

check('4) create 写登记表：新增空族落盘、重复 create 返回 created:false 且不重复登记', () => {
  const first = roCall('engram_family', { action: 'create', family: '空族乙' })
  assert.equal(first.created, true, `新建空族应 created:true：${JSON.stringify(first)}`)
  assert.notEqual(fs.statSync(recFile).mtimeMs, PAST_MTIME_MS, 'create 应改写登记表（mtime 变化）')
  const parsed = JSON.parse(fs.readFileSync(recFile, 'utf8'))
  assert.deepEqual([...parsed.created].sort(), ['空族甲', '空族乙'].sort(), `登记表应含两个空族：${JSON.stringify(parsed)}`)
  const again = roCall('engram_family', { action: 'create', family: '空族乙' })
  assert.equal(again.created, false, `第二次 create 同一空族应 created:false：${JSON.stringify(again)}`)
  const parsedAgain = JSON.parse(fs.readFileSync(recFile, 'utf8'))
  assert.equal(parsedAgain.created.filter((name) => name === '空族乙').length, 1, '重复 create 不应重复登记')
})

check('4) 未初始化 dateDir 上 list 不写盘：不创建 library/ 或 _created-families.json', () => {
  const freshDir = makeTemp('exp-039-w2-fresh-list-')
  const call = toolbox(freshDir)
  const plain = call('engram_family', { action: 'list' })
  const fuzzy = call('engram_family', { action: 'list', query: '跑测试' })
  assert.deepEqual(plain.families, [], `空目录全量列应为空：${JSON.stringify(plain)}`)
  assert.deepEqual(fuzzy.families, [], `空目录 query 应为空：${JSON.stringify(fuzzy)}`)
  assert.equal(fs.existsSync(path.join(freshDir, 'library', '_created-families.json')), false, 'list 不应创建 _created-families.json')
  assert.deepEqual(fs.readdirSync(freshDir, { recursive: true }), [], `list 不应写任何文件，实际 ${JSON.stringify(fs.readdirSync(freshDir, { recursive: true }))}`)
})

knownDefect('[缺陷] 未初始化 dataDir（无 library/）时 create 必须把空族登记落盘，第二次 create 应 created:false', () => {
  const freshDir = makeTemp('exp-039-w2-fresh-create-')
  const call = toolbox(freshDir)
  const first = call('engram_family', { action: 'create', family: '空族甲' })
  assert.equal(first.created, true, `首次 create 应返回 created:true：${JSON.stringify(first)}`)
  const file = path.join(freshDir, 'library', '_created-families.json')
  const files = fs.readdirSync(freshDir, { recursive: true })
  assert.ok(
    fs.existsSync(file),
    `create 回执称「已登记」（${JSON.stringify(first.note || '')}），但空族登记表没落盘；`
      + `dataDir 无 library/ 时 writeCreatedFamilies 静默 return。目录文件：${JSON.stringify(files)}`,
  )
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).created.includes('空族甲'), '登记表应含「空族甲」')
  const second = call('engram_family', { action: 'create', family: '空族甲' })
  assert.equal(second.created, false, `第二次 create 同一空族应 created:false（契约见 family-tools syncCreatedFamilies），实际 ${JSON.stringify(second)}`)
})

// —————————————————————————————————————————————————————————————
// 5) slimEvidence 保留 family（默认回执、每条证据）
// —————————————————————————————————————————————————————————————
const evDir = makeTemp('exp-039-w2-ev-')
seedStore(evDir, [
  { intent: '给插件跑回归测试 甲组', action: 'npm test 全量回归 断言覆盖', family: '跑测试' },
  { intent: '给插件跑回归测试 乙组', action: 'npm test 全量回归 断言覆盖', family: '改设计' },
])
const evCall = toolbox(evDir)
const defaultRecall = evCall('engram_recall', { intent: '给插件跑回归测试', limit: 5 })

check('5) 默认回执每条 evidence（含同候选第 2 条）都带 family，且等于该行所属族', () => {
  const candidates = Array.isArray(defaultRecall.candidates) ? defaultRecall.candidates : []
  const candidate = candidates.find((item) => Array.isArray(item.evidence) && item.evidence.length >= 2)
  assert.ok(candidate !== undefined, `前提：应有 1 个候选带 2 条证据（同 action 不同族），实际 ${JSON.stringify(candidates)}`)
  const rows = readStore(evDir).experiences
  const byId = new Map(rows.map((row) => [row.id, row]))
  for (const evidence of candidate.evidence) {
    assert.equal(typeof evidence.family, 'string', `evidence.family 应是字符串：${JSON.stringify(evidence)}`)
    assert.ok(evidence.family !== '', `evidence.family 不该为空：${JSON.stringify(evidence)}`)
    const row = byId.get(evidence.id)
    assert.ok(row !== undefined, `evidence.id 应能回原始行：${evidence.id}`)
    assert.equal(evidence.family, row.family, `evidence ${evidence.id} 的 family 应为「${row.family}」，实际「${evidence.family}」`)
  }
  const seen = new Set(candidate.evidence.map((evidence) => evidence.family))
  assert.deepEqual([...seen].sort(), ['改设计', '跑测试'].sort(), `同一候选的两条证据应分别带出两个族，实际 ${JSON.stringify([...seen])}`)
})

check('5) 默认回执与 detail:true 的 evidence.id/family 一致；routes 与 evidence[0].family 计数一致', () => {
  const detail = evCall('engram_recall', { intent: '给插件跑回归测试', limit: 5, detail: true })
  const slimCandidate = (defaultRecall.candidates || [])[0]
  const detailCandidate = (detail.candidates || []).find((item) => item.action === slimCandidate.action)
  assert.ok(detailCandidate !== undefined, `detail 回执应有同 action 的候选：${slimCandidate.action}`)
  const slimPairs = slimCandidate.evidence.map((evidence) => `${evidence.id}\u0000${evidence.family}`).sort()
  const detailPairs = detailCandidate.evidence.map((evidence) => `${evidence.id}\u0000${evidence.family}`).sort()
  assert.deepEqual(slimPairs, detailPairs, '默认瘦身档与 detail 的 evidence id/family 应一致')
  assert.deepEqual(defaultRecall.routes, detail.routes, '默认回执 routes 应与 detail 一致')
  const counts = new Map()
  for (const evidence of slimCandidate.evidence) counts.set(evidence.family, (counts.get(evidence.family) || 0) + 1)
  for (const route of defaultRecall.routes || []) {
    assert.equal(route.count, counts.get(route.family), `route ${route.family} 的 count 应按 evidence[0]/候选族计`)
  }
  const recallDescription = buildTools((definition) => definition, { dataDir: evDir, usageLog: false, autoBind: false })
    .find((tool) => tool.name === 'engram_recall').description
  assert.ok(recallDescription.includes('candidates[].evidence[].family'), `engram_recall 描述应承诺 evidence[].family：${recallDescription}`)
})

// —————————————————————————————————————————————————————————————
// 6) 方向标签参与匹配：族名无关也能命中；不沾的族不进；方向不冒充 1
// —————————————————————————————————————————————————————————————
resetTagOverridesForTests()
const directionTagDir = makeTemp('exp-039-w2-direction-')
writeDirectionTags(directionTagDir, [
  { name: '契约断言X', family: '族甲' },
  { name: '烘焙步骤Z', family: '族乙' },
])
const directionStore = storeOf([['族甲', 2], ['族乙', 3], ['族丙', 1], ['族丁', 1], ['族戊', 1], ['族己', 1]])

check('6) 族名无关、方向命中也能进候选：query=方向名/方向名+额外词 都命中族甲', () => {
  assert.deepEqual(directionsOfFamily('族甲'), ['契约断言X'], `前提：族甲方向应为「契约断言X」，实际 ${JSON.stringify(directionsOfFamily('族甲'))}`)
  for (const query of ['契约断言X', '契约断言X 补一版']) {
    const result = listQuery(directionStore, query)
    const hit = result.families.find((item) => item.family === '族甲')
    assert.ok(hit !== undefined, `query ${JSON.stringify(query)} 应靠方向标签命中族甲，实际 ${JSON.stringify(result.families)}`)
    assert.ok(hit.score > 0, `方向命中分数应 >0，实际 ${hit.score}`)
    assert.ok(hit.score < 1, `方向命中不是同名，不应被短接成 1，实际 ${hit.score}`)
    assert.ok(
      result.families.every((item) => item.family === '族甲'),
      `族丙/丁/戊/己 与 query 无词面/方向重叠，不应进候选，实际 ${JSON.stringify(result.families)}`,
    )
  }
})

check('6) 方向归属按族隔离：query=族乙的方向名只命中族乙，不命中族甲', () => {
  const result = listQuery(directionStore, '烘焙步骤Z')
  assert.deepEqual(familyNames(result), ['族乙'], `query「烘焙步骤Z」应只命中族乙，实际 ${JSON.stringify(result.families)}`)
  assert.ok(result.families[0].score > 0 && result.families[0].score < 1, `方向命中分数应 0<score<1，实际 ${result.families[0].score}`)
})

check('6) 工具层同样吃方向标签（ensureTagOverrides 生效，不只纯函数）', () => {
  const dir = makeTemp('exp-039-w2-direction-tool-')
  seedStore(dir, ['族甲', '族乙', '族丙', '族丁'].map((family) => ({
    intent: `${family} 的常规任务`, action: `${family} 的做法`, family,
  })))
  writeDirectionTags(dir, [{ name: '工具契约断言Y', family: '族甲' }])
  const call = toolbox(dir)
  const out = call('engram_family', { action: 'list', query: '工具契约断言Y' })
  const hit = out.families.find((item) => item.family === '族甲')
  assert.ok(hit !== undefined, `工具层 query 应靠方向标签命中族甲，实际 ${JSON.stringify(out.families)}`)
  assert.ok(hit.score > 0 && hit.score < 1, `工具层方向命中应 0<score<1，实际 ${hit.score}`)
  assert.ok(out.families.every((item) => item.family === '族甲'), `不应带出族名无关且方向不沾的族：${JSON.stringify(out.families)}`)
})

check('6) 方向归属族名按别名归一：方向挂在「git push」下，也能命中存储族「git 推送」', () => {
  resetTagOverridesForTests()
  const dir = makeTemp('exp-039-w2-direction-alias-')
  writeDirectionTags(dir, [{ name: '别名方向W', family: 'git push' }])
  const store = storeOf([['git 推送', 1], ['跑测试', 1]])
  assert.ok(directionsOfFamily('git 推送').includes('别名方向W'), `方向族名应按 normalizeFamilyName 归一，实际 ${JSON.stringify(directionsOfFamily('git 推送'))}`)
  const result = listQuery(store, '别名方向W')
  const names = familyNames(result)
  assert.deepEqual(names, ['git 推送'], `应靠方向命中「git 推送」，实际 ${JSON.stringify(result.families)}`)
})
resetTagOverridesForTests()

// —————————————————————————————————————————————————————————————
// 7) 回归边界：top-5 / 空族登记 / query 不混入空族 / 工具层同名优先
// —————————————————————————————————————————————————————————————
check('7) list query 返回 ≤5、每条 score>0、total=总族数、score 降序', () => {
  const store = storeOf(Array.from({ length: 6 }, (_, index) => [`跑测试${'甲乙丙丁戊己'[index]}`, 1]))
  const result = listQuery(store, '跑测试')
  assert.equal(result.families.length, 5, `top-5 上限，实际 ${result.families.length}`)
  assert.equal(result.total, 6, `total 应为 6，实际 ${result.total}`)
  assert.ok(result.families.every((item) => Number(item.score) > 0), `每条 score 应 >0：${JSON.stringify(result.families)}`)
  assertScoreDesc(result.families, 'list query')
})

check('7) 工具层全量 list：已登记空族以 count=0 出现，并按 count 降序', () => {
  const out = roCall('engram_family', { action: 'list' })
  const names = familyNames(out)
  for (const created of ['空族甲', '空族乙']) {
    const item = out.families.find((row) => row.family === created)
    assert.ok(item !== undefined, `全量 list 应带出已登记空族「${created}」，实际 ${JSON.stringify(names)}`)
    assert.equal(item.count, 0, `空族「${created}」count 应为 0`)
  }
  for (let index = 1; index < out.families.length; index += 1) {
    assert.ok(out.families[index - 1].count >= out.families[index].count, `全量 list 应按 count 降序，实际 ${JSON.stringify(out.families.map((item) => [item.family, item.count]))}`)
  }
  assert.ok(out.families.every((item) => !('score' in item)), '全量 list 不应带 score')
})

check('7) 工具层 query 模式不混入 0 条空族：结果每条 score>0', () => {
  const out = roCall('engram_family', { action: 'list', query: '空族' })
  assert.ok(out.families.every((item) => typeof item.score === 'number' && item.score > 0), `query 结果每条都应 score>0，实际 ${JSON.stringify(out.families)}`)
  assert.ok(!familyNames(out).includes('空族甲'), `0 条空族不应混进 query 结果：${JSON.stringify(out.families)}`)
  assert.ok(out.families.length <= 5, `query 结果应 ≤5，实际 ${out.families.length}`)
})

check('7) 工具层同名短接优先于 count：count=1 的「跑测试」压过 count=10 的「跑测试甲」', () => {
  const dir = makeTemp('exp-039-w2-tool-exact-')
  seedStore(dir, [
    { intent: '跑回归 唯一一条', action: 'npm test 全量回归', family: '跑测试' },
    ...Array.from({ length: 10 }, (_, index) => ({
      intent: `跑测试甲 第 ${index} 条`, action: `npm test 甲方法 ${index}`, family: '跑测试甲',
    })),
  ])
  const call = toolbox(dir)
  const out = call('engram_family', { action: 'list', query: '跑测试' })
  assert.equal(out.families[0].family, '跑测试', `同名族应排第一，实际 ${JSON.stringify(out.families)}`)
  assert.equal(out.families[0].score, 1, `同名应恰为 1，实际 ${out.families[0].score}`)
  const near = out.families.find((item) => item.family === '跑测试甲')
  assert.ok(near !== undefined && near.score < 1, `近名族应 <1，实际 ${JSON.stringify(near)}`)
})

// —————————————————————————————————————————————————————————————
cleanup()
resetTagOverridesForTests()
console.log(`\n${passed} passed, ${failed} failed, ${defectOpen} known-defect probe(s) open`)
if (failed > 0) process.exit(1)
