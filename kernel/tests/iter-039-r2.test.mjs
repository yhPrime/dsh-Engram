/**
 * 0.39 R2 健壮性对抗（族模糊搜边界 / 精确同名短接 / 性能 / 提示段 cap / 并发 / slimEvidence）
 *
 * 第二轮健壮性（对 round1 修复点复验 + 挖新洞），覆盖任务书对抗清单：
 *  1. query 边界：null/undefined/number/bool/数组/对象/函数/空白/超长(10 万)/emoji/纯标点/
 *     代理对切开/零宽/BOM/控制符 → 不崩、不写盘、不抛裸 TypeError；
 *  2. 精确同名短接不被滥用：query='a' 只有族 'a' 得 1；归一化后为空（纯空白/不可见）不得短接；
 *  3. 性能：200 族 × 10 万字符 query < 1s；200 族 × 正常 query < 200ms；
 *  4. 提示段 cap 80/187/200/1400 + 含 emoji 的族/技能名 → `.length ≤ cap`、不劈代理对、不折行；
 *  5. 并发：两子进程同时 list query + create/record，_created-families.json 不坏；
 *  6. slimEvidence family：family 缺失/非字符串时 evidence 不带 family、不崩。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（fs.mkdtempSync），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败消息可直接当缺陷复现记录；
 *  - [缺陷] 开头的用例断言的是任务书/计划书口径；失败即代表实现与口径不一致。
 *
 * Run: node kernel/tests/iter-039-r2.test.mjs
 * 退出码 0 = 全过。
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildTools } from '../tools.js'
import {
  clearStoreReadCache,
  ensureDefaultTypes,
  readStore,
  renderHintSlim,
  writeStore,
} from '../store.js'
import { manageFamilies } from '../family-tools.js'
import { resetTagOverridesForTests, saveTagOverride } from '../tag-registry.js'
import { slimRecall } from '../token-budget.js'
import { normalizeFamilyName } from '../family-name.js'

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
    console.log(`       复现命令：node kernel/tests/iter-039-r2.test.mjs`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       复现命令：node kernel/tests/iter-039-r2.test.mjs`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

/* ------------------------------------------------------------------ */
/* 夹具与工具                                                          */
/* ------------------------------------------------------------------ */

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const temps = []

function newDir(tag) {
  // 词表覆盖是进程级单例：每个夹具先回到内建词，避免上一个夹具的方向标签串味。
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-039-r2-${tag}-`))
  temps.push(dir)
  return dir
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return tool.execute(args)
  }
}

const ROW_DEFAULTS = Object.freeze({
  intent: '',
  action: '',
  outcome: 'success',
  G: 0.5,
  ts: '2026-11-01T00:00:00.000Z',
  typeId: 'ty_dev',
  typeName: '开发',
  verdict: 'decided',
  hits: 1,
})

/** 直接铺 store（绕过写路径校验，专测读侧），只落在临时目录。 */
function seedExperiences(dataDir, rows) {
  ensureDefaultTypes(dataDir)
  const store = readStore(dataDir)
  for (const [index, row] of rows.entries()) {
    store.experiences.push({ ...ROW_DEFAULTS, id: `ex_seed_${index}`, ...row })
  }
  writeStore(dataDir, store)
  clearStoreReadCache(dataDir)
}

function addExperience(dataDir, row) {
  const store = readStore(dataDir)
  store.experiences.push({ ...ROW_DEFAULTS, ...row })
  writeStore(dataDir, store)
  clearStoreReadCache(dataDir)
}

/** 递归快照：相对路径 → `size:mtimeMs:sha1`。用来验「只读查询不写盘」。 */
function snapshotFiles(root) {
  const out = new Map()
  const walk = (dir, base) => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const rel = base === '' ? entry.name : `${base}/${entry.name}`
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full, rel); continue }
      try {
        const stat = fs.statSync(full)
        const hash = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex')
        out.set(rel, `${stat.size}:${stat.mtimeMs}:${hash}`)
      } catch { /* 读不到的瞬态文件不算 */ }
    }
  }
  walk(root, '')
  return out
}

function diffSnapshots(before, after) {
  const diffs = []
  for (const [rel, signature] of before) {
    if (!after.has(rel)) diffs.push(`删除 ${rel}`)
    else if (after.get(rel) !== signature) diffs.push(`改动 ${rel}`)
  }
  for (const rel of after.keys()) if (!before.has(rel)) diffs.push(`新增 ${rel}`)
  return diffs.sort()
}

/** 孤立代理项位置（不折行、不劈代理对的硬判据）。 */
function loneSurrogateOffsets(text) {
  const value = String(text)
  const offsets = []
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
      else offsets.push(index)
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      offsets.push(index)
    }
  }
  return offsets
}

function timeOf(fn) {
  const started = process.hrtime.bigint()
  const value = fn()
  return { value, ms: Number(process.hrtime.bigint() - started) / 1e6 }
}

function makeBigCjkQuery(length = 100000) {
  const unit = Array.from({ length: 20000 }, (_, index) => String.fromCharCode(0x4e00 + index)).join('')
  return unit.repeat(Math.ceil(length / unit.length)).slice(0, length)
}

/** 查询模式结果形状：≤5、score∈(0,1]、族名合法、按 score 降序。 */
function assertQueryFamiliesShape(families, seededFamilies, label) {
  assert.ok(Array.isArray(families), `${label}：返回的 families 不是数组：${typeof families}`)
  assert.ok(families.length <= 5, `${label}：query 模式最多 5 个族，实际 ${families.length}：${JSON.stringify(families)}`)
  const seen = new Set()
  for (const item of families) {
    assert.ok(item !== null && typeof item === 'object', `${label}：族条目不是对象：${JSON.stringify(item)}`)
    assert.equal(typeof item.family, 'string', `${label}：family 应为字符串：${JSON.stringify(item)}`)
    assert.ok(item.family !== '', `${label}：family 不应为空串`)
    assert.ok(seededFamilies.has(item.family), `${label}：命中未种下的族「${item.family}」，种子族 ${JSON.stringify([...seededFamilies])}`)
    assert.ok(!seen.has(item.family), `${label}：族重复出现「${item.family}」`)
    seen.add(item.family)
    assert.ok(Number.isFinite(Number(item.count)) && Number(item.count) >= 1, `${label}：count 应为 ≥1 的数字：${JSON.stringify(item)}`)
    assert.ok(Number.isFinite(item.score), `${label}：score 缺失/非数字：${JSON.stringify(item)}`)
    assert.ok(item.score > 0 && item.score <= 1, `${label}：score 必须落在 (0,1]，实际 ${item.score}（family=${item.family}）`)
  }
  for (let index = 1; index < families.length; index += 1) {
    const left = families[index - 1]
    const right = families[index]
    assert.ok(left.score >= right.score, `${label}：未按 score 降序：${left.family}(${left.score}) 在 ${right.family}(${right.score}) 之前`)
    if (left.score === right.score) {
      assert.ok(left.count >= right.count, `${label}：同分未按 count 降序：${left.family}(${left.count}) 在 ${right.family}(${right.count}) 之前`)
    }
  }
}

/** 执行一次调用，任何抛错都算失败（并区分裸 TypeError）。 */
function callNoCrash(call, args, label) {
  try {
    return call('engram_family', args)
  } catch (error) {
    const name = error && error.name ? error.name : typeof error
    throw new Error(`${label}：抛错（${name}）：${error && error.message ? error.message : error}`)
  }
}

/* ------------------------------------------------------------------ */
/* 1. query 边界（类型污染 / 超长 / 古怪串 / 不写盘）                    */
/* ------------------------------------------------------------------ */

const BOUNDARY_FAMILIES = ['a', 'ab', 'ba', 'a 文档', '写', '写断言', '跑测试', 'git 推送', '改代码']
const EMPTY_CREATED_FAMILY = '迁移数据'

let boundaryFixtureCache = null
function boundaryFixture() {
  if (boundaryFixtureCache !== null) return boundaryFixtureCache
  const dataDir = newDir('boundary')
  const call = makeTools(dataDir)
  seedExperiences(dataDir, BOUNDARY_FAMILIES.map((family, index) => ({
    id: `ex_boundary_${index}`,
    intent: `${family} 的任务描述`,
    action: `${family} 的做法步骤`,
    family,
  })))
  const created = call('engram_family', { action: 'create', family: EMPTY_CREATED_FAMILY })
  assert.equal(created.created, true, `夹具创建空族失败：${JSON.stringify(created)}`)
  boundaryFixtureCache = {
    dataDir,
    call,
    queryTotal: BOUNDARY_FAMILIES.length, // query 模式不并入空族
    fullTotal: BOUNDARY_FAMILIES.length + 1, // 全量列并入空族
  }
  return boundaryFixtureCache
}

check('query 非字符串（null/undefined/number/bool/数组/对象/函数/Symbol/BigInt/包装串）不崩、退化为全量列', () => {
  const { call, fullTotal } = boundaryFixture()
  const queries = [
    null, undefined, 0, -1.5, Number.NaN, true, false,
    ['跑测试'], [], { family: '跑测试' }, { query: '跑测试' },
    () => '跑测试', Symbol('跑测试'), 10n, new String('跑测试'), new Date(0),
  ]
  for (const query of queries) {
    const label = Object.prototype.toString.call(query)
    const result = callNoCrash(call, query === undefined ? { action: 'list' } : { action: 'list', query }, `query=${label}`)
    assert.ok(Array.isArray(result.families), `${label}：families 不是数组：${typeof result.families}`)
    assert.equal(result.families.length, fullTotal, `${label}：应退化为全量列（${fullTotal} 族），实际 ${result.families.length}：${JSON.stringify(result.families)}`)
    assert.equal(result.query, undefined, `${label}：非字符串 query 不应回填 query 字段：${JSON.stringify(result.query)}`)
    assert.equal(result.total, undefined, `${label}：全量列不应带 total：${JSON.stringify(result.total)}`)
    for (const item of result.families) {
      assert.equal(typeof item.family, 'string', `${label}：全量列条目 family 应为字符串：${JSON.stringify(item)}`)
    }
  }
})

check('query 空白串（空/空格/制表/换行/全角/NBSP/CRLF）不崩，等同全量列', () => {
  const { call, fullTotal } = boundaryFixture()
  for (const query of ['', ' ', '   ', '\t\n\r ', '\u3000\u3000', '\u00a0', '\r\n', ' \t \n \u3000 ']) {
    const result = callNoCrash(call, { action: 'list', query }, `空白 query ${JSON.stringify(query)}`)
    assert.ok(Array.isArray(result.families), `${JSON.stringify(query)}：families 不是数组`)
    assert.equal(result.families.length, fullTotal, `${JSON.stringify(query)}：应等同不传 query（全量 ${fullTotal} 族），实际 ${result.families.length}`)
    assert.equal(result.query, undefined, `${JSON.stringify(query)}：空白 query 不应回填 query 字段`)
  }
})

check('query 古怪短串（emoji/纯标点/零宽/BOM/代理对切开/控制符）不崩，命中项全部合法', () => {
  const { call, queryTotal } = boundaryFixture()
  const seeded = new Set(BOUNDARY_FAMILIES)
  const cases = [
    ['😀', '单 emoji'],
    ['😀😀😀', '多 emoji'],
    ['!!!', '纯标点'],
    ['???', '纯问号'],
    ['[]{}', '括号'],
    ['\ud83d', '孤立高代理（代理对切开）'],
    ['\ude00', '孤立低代理（代理对切开）'],
    ['\ud83d\ude00'.slice(0, 1), 'slice 切开代理对'],
    ['\u200b', '零宽空格'],
    ['\u200d\u200d', '零宽连接符'],
    ['\ufeff', 'BOM'],
    ['\ufeff跑测试', 'BOM+族名'],
    ['\u0000', 'NUL'],
    ['\u0007', 'BEL'],
    ['\u0085', 'NEL'],
    ['\u2028', 'LS'],
    ['\u2029', 'PS'],
    ['\u00ad', '软连字符'],
    ['\u2060', '词连接符'],
    ['\u2800', '盲文空白'],
  ]
  for (const [query, label] of cases) {
    const result = callNoCrash(call, { action: 'list', query }, label)
    assert.ok(Array.isArray(result.families), `${label}：families 不是数组`)
    if (result.query === undefined) {
      // trim 后为空（纯空白/BOM）走全量列：不带 score。
      assert.equal(result.families.length, new Set(BOUNDARY_FAMILIES).size + 1, `${label}：应走全量列，实际 ${result.families.length}`)
      for (const item of result.families) assert.equal(item.score, undefined, `${label}：全量列条目不应有 score：${JSON.stringify(item)}`)
      continue
    }
    assert.equal(result.total, queryTotal, `${label}：total 应等于有行的族数 ${queryTotal}，实际 ${result.total}`)
    assertQueryFamiliesShape(result.families, seeded, label)
  }
})

check('query 10 万字符（CJK/emoji/ASCII/混合/空白）不崩、不抛裸 TypeError', () => {
  const { call, queryTotal } = boundaryFixture()
  const seeded = new Set(BOUNDARY_FAMILIES)
  const cases = [
    ['100k CJK', makeBigCjkQuery(100000)],
    ['100k emoji', '😀'.repeat(50000)],
    ['100k ASCII', 'a'.repeat(100000)],
    ['100k 混合', `${makeBigCjkQuery(50000)}${'😀'.repeat(10000)}${'x'.repeat(30000)}`],
    ['100k 空白', ' '.repeat(100000)],
    ['100k 零宽', '\u200b'.repeat(100000)],
  ]
  for (const [label, query] of cases) {
    if (label !== '100k 空白') assert.ok(query.length >= 100000, `${label}：夹具长度不足（${query.length}）`)
    const result = callNoCrash(call, { action: 'list', query }, label)
    assert.ok(Array.isArray(result.families), `${label}：families 不是数组`)
    if (label === '100k 空白') {
      assert.equal(result.query, undefined, `${label}：纯空白应等价于不传 query`)
      assert.equal(result.families.length, seeded.size + 1, `${label}：应走全量列，实际 ${result.families.length}`)
      continue
    }
    assert.equal(result.total, queryTotal, `${label}：total 应保持 ${queryTotal}，实际 ${result.total}`)
    assertQueryFamiliesShape(result.families, seeded, label)
  }
})

check('[缺陷] 10 万字符 query 不得原样回显进回执（内部摘要界 200 码点 / 整包 <2KB）', () => {
  const { call } = boundaryFixture()
  const query = makeBigCjkQuery(100000)
  const result = callNoCrash(call, { action: 'list', query }, '100k 回显')
  const echoed = String(result.query === undefined ? '' : result.query)
  const echoedChars = Array.from(echoed).length
  const receiptChars = JSON.stringify(result).length
  assert.ok(
    echoedChars <= 200,
    `list query 把 10 万字符查询原样回显：result.query ${echoedChars} 码点（回执 JSON ${receiptChars} 字符）；预期回执 query 截断到内部 queryState 的 200 码点界`,
  )
  assert.ok(
    receiptChars <= 2000,
    `list query 回执 ${receiptChars} 字符，超过 0.38 拍板的整包 <2KB；预期超长 query 只回显截断后的摘要`,
  )
})

check('只读 list query 不写盘（覆盖类型污染 + 古怪串 + 10 万字符）', () => {
  const { dataDir, call } = boundaryFixture()
  const rowsBefore = readStore(dataDir).experiences.map((row) => [row.id, row.family, row.verdict])
  const before = snapshotFiles(dataDir)
  const queries = [
    null, 42, true, ['跑测试'], { q: '跑测试' }, () => 'x', Symbol('x'), 10n,
    '', '   ', '\u3000', '\u200b', '\ufeff', '😀', '😀\ud83d', '!!!', '[]{}', '\u0007', '\u0085',
    '完全无关', 'git push', 'a', makeBigCjkQuery(100000),
  ]
  for (const query of queries) {
    callNoCrash(call, query === undefined ? { action: 'list' } : { action: 'list', query }, '只读 list')
  }
  const after = snapshotFiles(dataDir)
  const diffs = diffSnapshots(before, after)
  assert.deepEqual(diffs, [], `只读 list query 不应写盘；实际变化：${diffs.join('；')}`)
  clearStoreReadCache(dataDir)
  const rowsAfter = readStore(dataDir).experiences.map((row) => [row.id, row.family, row.verdict])
  assert.deepEqual(rowsAfter, rowsBefore, 'list query 不应改任何经验行')
})

/* ------------------------------------------------------------------ */
/* 2. 精确同名短接不被滥用                                              */
/* ------------------------------------------------------------------ */

check("query='a'（含大小写/前后空白）只有族 'a' 得 1，其它族不被短接成 1", () => {
  const { call } = boundaryFixture()
  const seeded = new Set(BOUNDARY_FAMILIES)
  for (const query of ['a', 'A', ' a ', '  A  ']) {
    const result = callNoCrash(call, { action: 'list', query }, `query=${JSON.stringify(query)}`)
    assertQueryFamiliesShape(result.families, seeded, `query=${JSON.stringify(query)}`)
    const ones = result.families.filter((item) => item.score === 1)
    assert.equal(ones.length, 1, `query=${JSON.stringify(query)}：score=1 的族应恰好 1 个（族 'a'），实际 ${JSON.stringify(ones)}；全部结果 ${JSON.stringify(result.families)}`)
    assert.equal(ones[0].family, 'a', `query=${JSON.stringify(query)}：得 1 的应是族 'a'，实际 ${ones[0].family}`)
    for (const item of result.families) {
      if (item.family === 'a') continue
      assert.ok(item.score < 1, `query=${JSON.stringify(query)}：族「${item.family}」被短接成 1（含字母 a 但不是同名族）：${JSON.stringify(item)}`)
    }
  }
})

check("query='写' 只有族 '写' 得 1，'写断言' 不被短接成 1", () => {
  const { call } = boundaryFixture()
  const result = callNoCrash(call, { action: 'list', query: '写' }, "query='写'")
  assertQueryFamiliesShape(result.families, new Set(BOUNDARY_FAMILIES), "query='写'")
  const ones = result.families.filter((item) => item.score === 1)
  assert.equal(ones.length, 1, `query='写'：score=1 的族应恰好 1 个（族 '写'），实际 ${JSON.stringify(ones)}`)
  assert.equal(ones[0].family, '写', `query='写'：得 1 的应是族 '写'，实际 ${ones[0].family}`)
  const near = result.families.find((item) => item.family === '写断言')
  assert.ok(near === undefined || near.score < 1, `query='写'：族「写断言」不应得 1：${JSON.stringify(near)}`)
})

check('归一化后为空（纯空白/不可见）的 query 不得短接出 score=1', () => {
  const { call, queryTotal, fullTotal } = boundaryFixture()
  const queries = ['   ', '\t\n', '\u3000\u3000', '\ufeff', '\ufeff\ufeff', '\u200b', '\u200b\u200b', '\u2060', '\u2800', '\u00ad', '\u200b \ufeff']
  for (const query of queries) {
    const result = callNoCrash(call, { action: 'list', query }, `不可见 query ${JSON.stringify(query)}`)
    if (result.query === undefined) {
      assert.equal(result.families.length, fullTotal, `${JSON.stringify(query)}：应走全量列 ${fullTotal}，实际 ${result.families.length}`)
      for (const item of result.families) assert.equal(item.score, undefined, `${JSON.stringify(query)}：全量列条目不应有 score`)
      continue
    }
    assert.equal(result.total, queryTotal, `${JSON.stringify(query)}：total 应保持 ${queryTotal}，实际 ${result.total}`)
    assertQueryFamiliesShape(result.families, new Set(BOUNDARY_FAMILIES), `不可见 query ${JSON.stringify(query)}`)
    const ones = result.families.filter((item) => item.score === 1)
    assert.deepEqual(ones, [], `${JSON.stringify(query)}：纯不可见 query 不得短接出 score=1，实际 ${JSON.stringify(ones)}`)
  }
})

/* ------------------------------------------------------------------ */
/* 3. 性能                                                             */
/* ------------------------------------------------------------------ */

const PERF_FAMILIES = Array.from({ length: 200 }, (_, index) => `族${String(index).padStart(3, '0')}项`)

let perfFixtureCache = null
function perfFixture() {
  if (perfFixtureCache !== null) return perfFixtureCache
  const dataDir = newDir('perf-200')
  const call = makeTools(dataDir)
  const rows = []
  for (const [index, family] of PERF_FAMILIES.entries()) {
    for (let round = 0; round < 2; round += 1) {
      rows.push({
        id: `ex_perf_${index}_${round}`,
        intent: `${family} 第${round}次任务`,
        action: `${family} 做法 ${round}`,
        family,
      })
    }
    // 0.38 起族内方向是常态：每族登记一个方向，让模糊搜也覆盖「族名 + 方向标签」的真实成本。
    saveTagOverride(dataDir, { name: `方向${index}`, facet: 'direction', family })
  }
  seedExperiences(dataDir, rows)
  perfFixtureCache = { dataDir, call, seeded: new Set(PERF_FAMILIES) }
  return perfFixtureCache
}

/** 200 族 × 50 行（10,000 条）的成熟库：测工具端到端，验证族搜是否会随行数/分片数放大。 */
let perfScaleFixtureCache = null
function perfScaleFixture() {
  if (perfScaleFixtureCache !== null) return perfScaleFixtureCache
  const dataDir = newDir('perf-200x50')
  const call = makeTools(dataDir)
  const rows = []
  for (const [index, family] of PERF_FAMILIES.entries()) {
    for (let round = 0; round < 50; round += 1) {
      rows.push({
        id: `ex_perf50_${index}_${round}`,
        intent: `${family} 第${round}次任务`,
        action: `${family} 做法 ${round}`,
        family,
      })
    }
    saveTagOverride(dataDir, { name: `方向${index}`, facet: 'direction', family })
  }
  seedExperiences(dataDir, rows)
  perfScaleFixtureCache = { dataDir, call, seeded: new Set(PERF_FAMILIES) }
  return perfScaleFixtureCache
}

check('200 族 × 10 万字符 CJK query < 1s，结果仍是合法 top-5', () => {
  const { call, seeded } = perfFixture()
  const query = makeBigCjkQuery(100000)
  const timed = timeOf(() => call('engram_family', { action: 'list', query }))
  assertQueryFamiliesShape(timed.value.families, seeded, '200 族 + 100k CJK')
  assert.ok(timed.ms < 1000, `200 族 × 10 万字符 CJK query 应 <1s，实际 ${timed.ms.toFixed(1)}ms`)
})

check('200 族 × 10 万字符 emoji query < 1s，不崩、不劈代理对', () => {
  const { call, seeded } = perfFixture()
  const query = '😀'.repeat(50000)
  const timed = timeOf(() => call('engram_family', { action: 'list', query }))
  assertQueryFamiliesShape(timed.value.families, seeded, '200 族 + 100k emoji')
  assert.equal(loneSurrogateOffsets(String(timed.value.query)).length, 0, '10 万 emoji query 回显出现孤立代理项')
  assert.ok(timed.ms < 1000, `200 族 × 10 万字符 emoji query 应 <1s，实际 ${timed.ms.toFixed(1)}ms`)
})

check('200 族 × 正常 query < 200ms（族模糊搜纯计算，200 族各带方向标签）', () => {
  const { dataDir, seeded } = perfFixture()
  // 判据针对「族模糊搜」本身（计划书 §4：对族名的内存计算），单独计时不受整库读分片的磁盘噪声影响；
  // 工具端到端另见下一条 [缺陷] 用例。
  const store = readStore(dataDir)
  const query = '族042项 的做法'
  const runs = []
  let last = null
  for (let index = 0; index < 3; index += 1) {
    const timed = timeOf(() => manageFamilies(store, 'list', { query }))
    runs.push(timed.ms)
    last = timed.value.result
  }
  assertQueryFamiliesShape(last.families, seeded, '200 族 + 正常 query（纯计算）')
  const sorted = [...runs].sort((left, right) => left - right)
  const median = sorted[1]
  assert.ok(
    median < 200,
    `200 族 × 正常 query 的族模糊搜用时 ${runs.map((ms) => `${ms.toFixed(1)}ms`).join(' / ')}（中位 ${median.toFixed(1)}ms），超 200ms；`
      + '预期 <200ms（200 族 × 族名 + 方向标签的 bigram/Jaccard）',
  )
})

check('[缺陷] 200 族 × 正常 query（工具端到端，200 族 × 50 行）< 200ms', () => {
  const { call, seeded } = perfScaleFixture()
  const query = '族042项 的做法'
  call('engram_family', { action: 'list', query }) // 预热（模块/文件系统），不计时
  const runs = []
  let last = null
  for (let index = 0; index < 3; index += 1) {
    const timed = timeOf(() => call('engram_family', { action: 'list', query }))
    runs.push(timed.ms)
    last = timed.value
  }
  assertQueryFamiliesShape(last.families, seeded, '200 族 × 50 行 + 正常 query')
  const sorted = [...runs].sort((left, right) => left - right)
  const median = sorted[1]
  assert.ok(
    median < 200,
    `200 族 × 50 行（10,000 条）正常 query 工具端到端用时 ${runs.map((ms) => `${ms.toFixed(1)}ms`).join(' / ')}（中位 ${median.toFixed(1)}ms），超 200ms；`
      + '预期 <200ms（计划书 §4：族模糊搜只对族名 + 方向标签做内存计算、不读分片；当前每次 list query 都 readStore 全部分片，成本随行数/族分片数放大）',
  )
})

/* ------------------------------------------------------------------ */
/* 4. 提示段 cap + 含 emoji 的族/技能名                                */
/* ------------------------------------------------------------------ */

const HINT_FAMILY_COUNTS = [
  ['😀族一', 5],
  ['😀族二', 4],
  ['😀族三', 3],
  ['😀族四', 2],
  ['😀族五', 1],
  ['跑测试', 6],
  ['写断言', 1],
]

let hintFixtureCache = null
function hintFixture() {
  if (hintFixtureCache !== null) return hintFixtureCache
  const dataDir = newDir('hint-emoji')
  const rows = []
  let total = 0
  for (const [family, count] of HINT_FAMILY_COUNTS) {
    for (let index = 0; index < count; index += 1) {
      rows.push({
        id: `ex_hint_${family}_${index}`,
        intent: `${family} 的任务 ${index}`,
        action: `${family} 的做法 ${index}`,
        family,
        ts: `2026-11-0${(index % 9) + 1}T00:00:00.000Z`,
      })
    }
    total += count
  }
  seedExperiences(dataDir, rows)
  // 技能组名也带 emoji（逼出「按码点截断 / 不劈代理对」的边界）。
  for (const [group, count] of [['😀组', 1], ['动画', 1], ['ai-base-tools', 1]]) {
    for (let index = 0; index < count; index += 1) {
      const skillDir = path.join(dataDir, 'skills', group, `skill${index}`)
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(path.join(skillDir, 'SKILL.md'), `---\nname: skill${index}\ndescription: x\n---\nbody\n`, 'utf8')
    }
  }
  const pendingRow = {
    id: 'ex_hint_pending',
    intent: '修复表情 😀😀 的输出',
    action: '调整 emoji 管道 → 回归验证 😀',
    family: '改代码',
    verdict: 'pending',
    registeredAt: '2026-11-09T00:00:00.000Z',
    ts: '2026-11-09T00:00:00.000Z',
  }
  addExperience(dataDir, pendingRow)
  total += 1 // pending 行也计入「共 N 条」
  hintFixtureCache = { dataDir, call: makeTools(dataDir), total, pendingRow }
  return hintFixtureCache
}

function renderHintFor(dataDir, hintSlimChars, hintSkills, maxCharacters = 1400) {
  return renderHintSlim({ dataDir, hintSlimChars, hintSkills }, maxCharacters)
}

check('提示段矩阵（cap 80/187/200/1400 × hintSlimChars × hintSkills，含 emoji 族/技能名）：≤cap、不劈代理对、不折行', () => {
  const { dataDir, total } = hintFixture()
  for (const cap of [80, 187, 200, 1400]) {
    for (const hintSlimChars of [80, 187, 360, 1400]) {
      for (const hintSkills of [false, true]) {
        const text = renderHintFor(dataDir, hintSlimChars, hintSkills, cap)
        const label = `cap=${cap} hintSlimChars=${hintSlimChars} hintSkills=${hintSkills}`
        assert.equal(typeof text, 'string', `${label}：提示段不是字符串`)
        assert.ok(text.length <= cap, `${label}：提示段 ${text.length} 字符超硬 cap ${cap}：${JSON.stringify(text.slice(-12))}`)
        assert.equal(loneSurrogateOffsets(text).length, 0, `${label}：出现孤立代理项（位置 ${JSON.stringify(loneSurrogateOffsets(text))}）：${JSON.stringify(text.slice(-12))}`)
        assert.equal(text.includes('\r'), false, `${label}：提示段混入 CR`)
        assert.equal(/[\u2028\u2029]/u.test(text), false, `${label}：提示段混入 U+2028/U+2029 折行符`)
        assert.equal(text.includes('\u0085'), false, `${label}：提示段混入 U+0085（NEL）折行符`)
        const lines = text.split('\n')
        assert.ok(lines.length <= 4, `${label}：提示段行数应 ≤4（固定/待判定/技能/族），实际 ${lines.length}：${JSON.stringify(lines.map((line) => line.slice(0, 20)))}`)
        assert.equal(text.endsWith('\n'), false, `${label}：提示段不应以换行结尾`)
        // cap=80 会把固定指引行本身截断，内容断言只在固定行放得下时做。
        if (cap >= 160) {
          assert.ok(lines[0].includes('engram_recall'), `${label}：首行丢了 engram_recall 指引：${JSON.stringify(lines[0])}`)
          assert.ok(lines[0].includes('engram_record'), `${label}：首行丢了 engram_record 指引：${JSON.stringify(lines[0])}`)
          assert.ok(lines[0].includes(`共 ${total} 条`), `${label}：首行条数应为 ${total}，实际 ${JSON.stringify(lines[0])}`)
          assert.equal(text.includes('待判定'), true, `${label}：有 pending 时应出现待判定行`)
        }
        if (hintSkills === false) assert.equal(text.includes('技能：'), false, `${label}：hintSkills=false 仍出现技能行`)
        if (cap >= 187 && hintSlimChars >= 360) {
          assert.ok(text.includes('😀'), `${label}：含 emoji 的族名被整体丢掉（应保留 emoji，只是按码点截断）`)
        }
        if (cap === 1400 && hintSlimChars === 360) assert.ok(text.includes('经验族 '), `${label}：预算足够时应列经验族目录`)
        for (const line of lines) {
          if (line.startsWith('技能')) assert.ok([...line].length <= 120, `${label}：技能行应按码点截到 ≤120，实际 ${[...line].length}`)
          if (line.startsWith('经验族 ')) assert.ok([...line].length <= 120, `${label}：经验族行应按码点截到 ≤120，实际 ${[...line].length}`)
        }
      }
    }
  }
})

check('[缺陷] 硬 cap 截断不劈代理对（cap 落在 emoji 中间，复验 round1 修复）', () => {
  const { dataDir } = hintFixture()
  const full = renderHintFor(dataDir, 1400, false, 4000)
  const emojiAt = full.indexOf('😀')
  assert.ok(emojiAt > 0, `夹具里应有 emoji 待判定行：${JSON.stringify(full)}`)
  for (const delta of [1, 2, 3, 4]) {
    const cap = emojiAt + delta
    const text = renderHintFor(dataDir, 1400, false, cap)
    assert.ok(text.length <= cap, `cap=${cap}：输出 ${text.length} 字符超 cap`)
    const offsets = loneSurrogateOffsets(text)
    assert.equal(offsets.length, 0, `硬 cap 截断劈开代理对：cap=${cap}，末位 U+${text.charCodeAt(text.length - 1).toString(16).toUpperCase()}，结尾 ${JSON.stringify(text.slice(-8))}`)
  }
})

check('族名校验拒绝 C0/C1 控制符：含 NEL(U+0085) 的族名直接拒记，不落库、提示段不折行', () => {
  const dataDir = newDir('nel-family')
  ensureDefaultTypes(dataDir)
  const call = makeTools(dataDir)
  const family = '跑\u0085测试'
  const receipt = call('engram_record', {
    intent: 'NEL 族任务',
    action: 'NEL 族 → 跑测试 → 收尾',
    outcome: 'success',
    family,
    force: true,
  })
  // 0.39 修复：族名含 \p{Cc} 控制符（如 U+0085）直接拒记——不会落库，也就不会把提示段折行。
  assert.equal(receipt.skipped, true, `含 U+0085 的族名应被拒记：${JSON.stringify(receipt)}`)
  assert.equal(readStore(dataDir).experiences.length, 0, '含控制符的族名不应落库')
  const text = renderHintFor(dataDir, 1400, false, 1400)
  assert.equal(text.includes('\u0085'), false, `提示段不得混入 U+0085（NEL）：${JSON.stringify(text)}`)
  const logicalLines = text.split(/\r\n|\r|\n|\u0085|\u2028|\u2029/u)
  assert.ok(logicalLines.length <= 2, `提示段被折成 ${logicalLines.length} 行：${JSON.stringify(logicalLines)}`)
})

check('[缺陷] 技能组名含 U+2028 时提示段被折行（技能组名来自磁盘、无族名校验）', () => {
  const dataDir = newDir('ls-skill-group')
  const group = '组\u2028名'
  const skillDir = path.join(dataDir, 'skills', group, 'skill')
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: skill\ndescription: x\n---\nbody\n', 'utf8')
  const text = renderHintFor(dataDir, 1400, true, 1400)
  assert.ok(text.includes('技能：'), `夹具未出现技能行：${JSON.stringify(text)}`)
  assert.equal(
    /[\u2028\u2029]/u.test(text),
    false,
    `提示段混入 U+2028/U+2029 折行符：${JSON.stringify(text)}；预期按码点截断/消毒组名，输出只按 \\n 分行`,
  )
  assert.ok(text.split('\n').length <= 2, `提示段行数异常（U+2028 把一行折成两行）：${JSON.stringify(text)}`)
})

/* ------------------------------------------------------------------ */
/* 5. 并发：两子进程同时 list query + create/record                     */
/* ------------------------------------------------------------------ */

const WORKER_SOURCE = `
import path from 'node:path'
const { buildTools } = await import(process.env.ENGRAM_TOOLS_URL)
const dataDir = process.env.ENGRAM_DATA
const role = process.env.ENGRAM_ROLE
const round = Number(process.env.ENGRAM_ROUND || '0')
const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
const call = (name, args = {}) => {
  const tool = tools.find((item) => item.name === name)
  if (tool === undefined) throw new Error('missing tool ' + name)
  return tool.execute(args)
}
const out = []
if (role === 'creates') {
  for (let index = 0; index < 6; index += 1) {
    const family = '并存族A' + round + index
    const receipt = call('engram_family', { action: 'create', family })
    if (receipt === null || typeof receipt !== 'object' || typeof receipt.family !== 'string') {
      throw new Error('create failed: ' + JSON.stringify(receipt))
    }
    out.push(receipt.family)
    const query = ['跑测试', '并存族', '完全无关', null][index % 4]
    const listed = call('engram_family', { action: 'list', query })
    if (!Array.isArray(listed.families)) throw new Error('list failed: ' + JSON.stringify(listed))
  }
} else {
  for (let index = 0; index < 6; index += 1) {
    const family = '并存族B' + round + index
    const created = call('engram_family', { action: 'create', family })
    if (created === null || typeof created !== 'object' || typeof created.family !== 'string') {
      throw new Error('create failed: ' + JSON.stringify(created))
    }
    const receipt = call('engram_record', {
      intent: '并发记录 r' + round + '-' + index + ' 跑测试',
      action: '并发记录 → 跑测试 → 收尾 r' + round + '-' + index,
      outcome: 'success',
      family: '并发记录族',
      force: true,
    })
    if (receipt === null || typeof receipt !== 'object' || receipt.skipped || typeof receipt.id !== 'string' || receipt.id === '') {
      throw new Error('record failed: ' + JSON.stringify(receipt))
    }
    out.push(receipt.id)
  }
}
console.log(JSON.stringify({ role, round, out }))
`

function spawnWorker(worker, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [worker], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => resolve({ code: -1, stdout, stderr: `${stderr}${error && error.message ? error.message : error}` }))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

await checkAsync('并发：list query / create / record 两子进程同时跑两轮，_created-families.json 不坏、不丢不重', async () => {
  const dataDir = newDir('concurrent')
  ensureDefaultTypes(dataDir)
  const worker = path.join(dataDir, '_iter-039-r2-worker.mjs')
  fs.writeFileSync(worker, WORKER_SOURCE, 'utf8')
  const toolsUrl = pathToFileURL(path.join(projectRoot, 'kernel', 'tools.js')).href
  const call = makeTools(dataDir)
  const expectedCreated = new Set()
  const rounds = 2
  for (let round = 0; round < rounds; round += 1) {
    const [createsResult, recordsResult] = await Promise.all([
      spawnWorker(worker, { ENGRAM_TOOLS_URL: toolsUrl, ENGRAM_DATA: dataDir, ENGRAM_ROLE: 'creates', ENGRAM_ROUND: String(round) }),
      spawnWorker(worker, { ENGRAM_TOOLS_URL: toolsUrl, ENGRAM_DATA: dataDir, ENGRAM_ROLE: 'records', ENGRAM_ROUND: String(round) }),
    ])
    assert.equal(createsResult.code, 0, `第 ${round + 1} 轮 create/list 子进程退出码 ${createsResult.code}：${createsResult.stderr}`)
    assert.equal(recordsResult.code, 0, `第 ${round + 1} 轮 create/record 子进程退出码 ${recordsResult.code}：${recordsResult.stderr}`)
    assert.equal(createsResult.stderr.trim(), '', `第 ${round + 1} 轮 create/list 子进程 stderr 非空：${createsResult.stderr}`)
    assert.equal(recordsResult.stderr.trim(), '', `第 ${round + 1} 轮 create/record 子进程 stderr 非空：${recordsResult.stderr}`)
    const createsPayload = JSON.parse(createsResult.stdout.trim().split('\n').pop())
    const recordsPayload = JSON.parse(recordsResult.stdout.trim().split('\n').pop())
    assert.equal(createsPayload.out.length, 6, `第 ${round + 1} 轮应成功 create 6 族，实际 ${createsPayload.out.length}`)
    assert.equal(recordsPayload.out.length, 6, `第 ${round + 1} 轮应成功 record 6 条，实际 ${recordsPayload.out.length}`)
    for (let index = 0; index < 6; index += 1) {
      expectedCreated.add(normalizeFamilyName(`并存族A${round}${index}`))
      expectedCreated.add(normalizeFamilyName(`并存族B${round}${index}`))
    }
    const expectedRows = (round + 1) * 6
    clearStoreReadCache(dataDir)
    const rows = readStore(dataDir).experiences
    assert.equal(rows.length, expectedRows, `第 ${round + 1} 轮后应有 ${expectedRows} 条，实际 ${rows.length}（并发丢更新）`)
    assert.equal(new Set(rows.map((row) => row.id)).size, expectedRows, `第 ${round + 1} 轮后出现重复 id：${JSON.stringify(rows.map((row) => row.id))}`)
    for (const row of rows) {
      assert.equal(row.family, '并发记录族', `并发记录族被破坏：${JSON.stringify({ id: row.id, family: row.family })}`)
      assert.ok(String(row.intent).includes('并发记录'), `并发记录 intent 被破坏：${JSON.stringify(row.intent)}`)
    }
    // _created-families.json：必须始终是合法 JSON，且两个子进程登记的空族都在（不互相覆盖）。
    const createdFile = path.join(dataDir, 'library', '_created-families.json')
    assert.ok(fs.existsSync(createdFile), `第 ${round + 1} 轮后 _created-families.json 不存在`)
    let parsedCreated = null
    try {
      parsedCreated = JSON.parse(fs.readFileSync(createdFile, 'utf8'))
    } catch (error) {
      throw new Error(`_created-families.json 被并发写坏（JSON 解析失败）：${error && error.message ? error.message : error}`)
    }
    assert.ok(Array.isArray(parsedCreated && parsedCreated.created), `_created-families.json 结构被写坏：${JSON.stringify(parsedCreated)}`)
    const createdNames = parsedCreated.created
    for (const name of createdNames) {
      assert.equal(typeof name, 'string', `_created-families.json 混入非字符串：${JSON.stringify(name)}`)
      assert.ok(name !== '', '_created-families.json 混入空串')
    }
    for (const name of expectedCreated) {
      assert.ok(createdNames.includes(name), `第 ${round + 1} 轮后 _created-families.json 丢了并发登记的空族「${name}」：${JSON.stringify(createdNames)}`)
    }
    assert.equal(new Set(createdNames).size, createdNames.length, `_created-families.json 出现重复族名：${JSON.stringify(createdNames)}`)
    // 全量列：空族以 count=0 出现，且不重复；有行的族条数正确。
    const listed = call('engram_family', { action: 'list' })
    const familyNames = listed.families.map((item) => item.family)
    assert.equal(new Set(familyNames).size, familyNames.length, `全量列出现重复族：${JSON.stringify(familyNames)}`)
    const rowFamily = listed.families.find((item) => item.family === '并发记录族')
    assert.ok(rowFamily, `全量列找不到「并发记录族」：${JSON.stringify(listed.families)}`)
    assert.equal(rowFamily.count, expectedRows, `「并发记录族」条数应为 ${expectedRows}，实际 ${rowFamily.count}`)
    for (const name of expectedCreated) {
      const item = listed.families.find((entry) => entry.family === name)
      assert.ok(item, `全量列找不到并发登记的空族「${name}」：${JSON.stringify(listed.families)}`)
      assert.equal(item.count, 0, `空族「${name}」count 应为 0，实际 ${item.count}`)
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'))
    const declared = manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
    assert.equal(declared, expectedRows, `第 ${round + 1} 轮后 manifest 声明 ${declared} 条，应为 ${expectedRows}`)
  }
  assert.equal(fs.existsSync(path.join(dataDir, 'exp-lib.json.lock')), false, '并发结束后残留写锁目录')
  assert.equal(fs.existsSync(path.join(dataDir, 'tag-registry.json.lock')), false, '并发结束后残留词表写锁')
})

/* ------------------------------------------------------------------ */
/* 6. slimEvidence family                                              */
/* ------------------------------------------------------------------ */

check('slimRecall：evidence.family 缺失/非字符串时不带 family、不崩', () => {
  const variants = [
    ['缺失', undefined],
    ['null', null],
    ['number', 123],
    ['boolean', true],
    ['object', { name: '跑测试' }],
    ['array', ['跑测试']],
    ['String 对象', new String('跑测试')],
    ['空串', ''],
  ]
  for (const [label, family] of variants) {
    const evidence = { id: 'ex_family_case', outcome: 'success', G: 0.5, similarity: 0.5 }
    if (label !== '缺失') evidence.family = family
    const payload = { mode: 'advantage', candidates: [{ action: 'x', support: 1, evidence: [evidence] }] }
    let slim = null
    try {
      slim = slimRecall(payload, { limit: 1 })
    } catch (error) {
      throw new Error(`family=${label} 时 slimRecall 抛错：${error && error.message ? error.message : error}`)
    }
    const out = slim.candidates[0].evidence[0]
    assert.equal(Object.hasOwn(out, 'family'), false, `family=${label}：evidence 不应带 family，实际 ${JSON.stringify(out)}`)
  }
})

check('slimRecall：evidence.family 为合法非空字符串时原样带出', () => {
  const payload = { mode: 'advantage', candidates: [{ action: 'x', support: 1, evidence: [{ id: 'e1', outcome: 'success', G: 0.5, similarity: 0.5, family: '跑测试' }] }] }
  const out = slimRecall(payload, { limit: 1 }).candidates[0].evidence[0]
  assert.equal(out.family, '跑测试', `合法 family 应原样带出，实际 ${JSON.stringify(out)}`)
})

check('engram_recall 工具：非字符串/缺失 family 不进 evidence，合法族值带出', () => {
  const dataDir = newDir('recall-family')
  const call = makeTools(dataDir)
  seedExperiences(dataDir, [
    { id: 'ex_rn1', intent: '证据缺族 任务一', action: '证据缺族 做法一', family: 123 },
    { id: 'ex_rn2', intent: '证据缺族 任务二', action: '证据缺族 做法二', family: null },
    { id: 'ex_rn3', intent: '证据缺族 任务三', action: '证据缺族 做法三', family: { name: '跑测试' } },
    { id: 'ex_rn4', intent: '证据缺族 任务四', action: '证据缺族 做法四' },
    { id: 'ex_rn5', intent: '证据缺族 任务五', action: '证据缺族 做法五', family: '跑测试' },
  ])
  for (const args of [{ intent: '证据缺族 任务', limit: 8 }, { intent: '证据缺族 任务', limit: 8, detail: true }]) {
    const result = call('engram_recall', args)
    assert.ok(Array.isArray(result.candidates), `engram_recall 未返回 candidates：${JSON.stringify(result)}`)
    let sawLegit = false
    for (const candidate of result.candidates) {
      for (const evidence of Array.isArray(candidate.evidence) ? candidate.evidence : []) {
        if (Object.hasOwn(evidence, 'family')) {
          assert.equal(typeof evidence.family, 'string', `非法 family 进了 evidence：${JSON.stringify(evidence)}`)
          assert.ok(evidence.family !== '', `空 family 进了 evidence：${JSON.stringify(evidence)}`)
          if (evidence.family === '跑测试') sawLegit = true
        }
        assert.notEqual(evidence.family, '123', `number family 被强转成字符串进了 evidence：${JSON.stringify(evidence)}`)
        assert.notEqual(evidence.family, '[object Object]', `对象 family 被强转成字符串进了 evidence：${JSON.stringify(evidence)}`)
      }
    }
    assert.ok(sawLegit, `合法族「跑测试」的 evidence 没带上 family：${JSON.stringify(result.candidates)}`)
  }
})

check('[缺陷] slimRecall：10 万字符 evidence.family 原样回执（回执瘦身未覆盖 family）', () => {
  const longFamily = `f${'x'.repeat(99999)}`
  const payload = {
    mode: 'advantage',
    candidates: [{ action: 'x', support: 1, evidence: [{ id: 'e1', outcome: 'success', G: 0.5, similarity: 0.5, family: longFamily }] }],
  }
  const slim = slimRecall(payload, { limit: 1 })
  const receipt = JSON.stringify(slim)
  const familyChars = [...String(slim.candidates[0].evidence[0].family)].length
  assert.ok(
    receipt.length <= 2000,
    `slimRecall 对 10 万字符 family 未截断：回执 ${receipt.length} 字符、evidence.family ${familyChars} 码点；`
      + '预期 family 与其它字段一样走 cut()（整包 <2KB，0.38 拍板口径）',
  )
  assert.equal(payload.candidates[0].evidence[0].family.length, 100000, 'slimRecall 不应改写入参 family')
})

/* ------------------------------------------------------------------ */
/* 收尾                                                                */
/* ------------------------------------------------------------------ */

for (const dir of temps) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清不掉不影响结论 */ }
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
