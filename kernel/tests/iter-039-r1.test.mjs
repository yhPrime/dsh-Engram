/**
 * 0.39 R1 健壮性对抗（族模糊搜 / recall routes / 提示段预算 / 并发）
 *
 * 覆盖《计划书-0.39-经验召回与族搜索》判据与任务书对抗清单：
 *  1. engram_family list query 对抗：null/number/数组/对象/超长(10 万字符)/空白/emoji/纯英文/纯标点
 *     —— 不崩、不抛裸 TypeError、不写盘；
 *  2. 模糊搜 fuzz：族名 + 方向标签的完全同名/子串/近义/无关/跨语言组合
 *     —— score ∈ (0,1]、top-5、score>0 过滤、按 score 降序；
 *  3. 空库 / 单族 / 百族：list query 正常，百族耗时 < 500ms 量级；
 *  4. engram_recall routes 对抗：无候选 / 1 族 / 多族 / evidence 缺 family
 *     —— 不崩、≤3；
 *  5. 提示段预算：hintSlimChars 80/160/360/1400 × pending 有/无 × 技能有/无
 *     —— 不超硬 cap、不折行、不劈代理对；
 *  6. 并发：两子进程同时 list query + record，不互相破坏。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（fs.mkdtempSync），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败消息直接可当缺陷复现记录；
 *  - [缺陷] 开头的用例断言的是计划书/任务书口径；失败即代表实现与口径不一致（不是用例写错）。
 *
 * Run: node kernel/tests/iter-039-r1.test.mjs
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
import { resetTagOverridesForTests, saveTagOverride } from '../tag-registry.js'
import { validateFamilyName } from '../family-tools.js'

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
    console.log(`       复现命令：node kernel/tests/iter-039-r1.test.mjs`)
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
    console.log(`       复现命令：node kernel/tests/iter-039-r1.test.mjs`)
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-039-r1-${tag}-`))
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

/* ------------------------------------------------------------------ */
/* 1. engram_family list query 对抗（类型污染 / 超长 / 不写盘）             */
/* ------------------------------------------------------------------ */

const FUZZ_FAMILIES = ['跑测试', '写断言', '改代码', 'git 推送', '写脚本', '定位问题', '核对结果', '跑校验', '改路径', '改设计']

const FUZZ_ROWS = FUZZ_FAMILIES.map((family, index) => ({
  id: `ex_fuzz_${index}`,
  intent: `${family} 的任务描述`,
  action: `${family} 的做法步骤`,
  family,
}))

let fuzzFixtureCache = null
function fuzzFixture() {
  if (fuzzFixtureCache !== null) return fuzzFixtureCache
  const dataDir = newDir('fuzz')
  seedExperiences(dataDir, FUZZ_ROWS)
  // 方向标签（0.38 族内场景）也属于模糊搜范围；词表覆盖写在临时目录里。
  saveTagOverride(dataDir, { name: '回归断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dataDir, { name: '契约断言', facet: 'direction', family: '写断言' })
  fuzzFixtureCache = { dataDir, call: makeTools(dataDir) }
  return fuzzFixtureCache
}

function assertFamiliesShape(families, seededFamilies, label) {
  assert.ok(Array.isArray(families), `${label}：返回的 families 不是数组：${typeof families}`)
  assert.ok(families.length <= 5, `${label}：query 模式最多 5 个族，实际 ${families.length}：${JSON.stringify(families)}`)
  const seen = new Set()
  for (const item of families) {
    assert.ok(item !== null && typeof item === 'object', `${label}：族条目不是对象：${JSON.stringify(item)}`)
    assert.equal(typeof item.family, 'string', `${label}：family 应为字符串：${JSON.stringify(item)}`)
    assert.ok(item.family !== '', `${label}：family 不应为空串`)
    assert.ok(seededFamilies.has(item.family), `${label}：命中未种下的族「${item.family}」，种子族 ${JSON.stringify([...seededFamilies])}`)
    assert.ok(!seen.has(item.family), `${label}：族重复出现「${item.family}」：${JSON.stringify(families)}`)
    seen.add(item.family)
    assert.ok(Number.isFinite(Number(item.count)), `${label}：count 不是数字：${JSON.stringify(item)}`)
    assert.ok(Number.isFinite(item.score), `${label}：score 缺失/非数字（应过滤 score=0 的族）：${JSON.stringify(item)}`)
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

check('list query 非字符串（null/number/boolean/数组/对象）不崩，退化为全量列', () => {
  const { call } = fuzzFixture()
  const queries = [null, 0, -1.5, true, ['跑测试'], { family: '跑测试' }, { query: '跑测试' }, new String('跑测试')]
  for (const query of queries) {
    const result = call('engram_family', { action: 'list', query })
    assert.ok(Array.isArray(result.families), `query 类型 ${Object.prototype.toString.call(query)}：families 不是数组`)
    assert.equal(result.families.length, FUZZ_FAMILIES.length, `query=${String(query)} 应退化为全量列（${FUZZ_FAMILIES.length} 族），实际 ${result.families.length}: ${JSON.stringify(result.families)}`)
    assert.equal(result.query, undefined, `query 是非字符串时不应回填 query 字段：${JSON.stringify(result.query)}`)
  }
})

check('list query 空白串（空/空格/制表/换行/全角空格）不崩，等同全量列', () => {
  const { call } = fuzzFixture()
  for (const query of ['', '   ', '\t\n\r ', '\u3000\u3000', ' \t \n ']) {
    const result = call('engram_family', { action: 'list', query })
    assert.ok(Array.isArray(result.families), `空白 query ${JSON.stringify(query)}：families 不是数组`)
    assert.equal(result.families.length, FUZZ_FAMILIES.length, `空白 query ${JSON.stringify(query)} 应等同不传 query（全量列），实际 ${result.families.length}`)
    assert.equal(result.query, undefined, `空白 query ${JSON.stringify(query)} 不应回填 query 字段`)
  }
})

check('list query 短古怪串（emoji/纯标点/纯英文）不崩，命中项全部合法', () => {
  const { call } = fuzzFixture()
  const seeded = new Set(FUZZ_FAMILIES)
  for (const query of ['😀', '😀😀😀', '!!!', '???', '[]{}', '<>', 'git push', 'a']) {
    const result = call('engram_family', { action: 'list', query })
    assert.equal(result.total, FUZZ_FAMILIES.length, `query=${query}：total 应等于全部族数 ${FUZZ_FAMILIES.length}，实际 ${result.total}`)
    assertFamiliesShape(result.families, seeded, `query=${query}`)
  }
})

check('list query 10 万字符（CJK/emoji/ASCII）不崩、不抛裸 TypeError', () => {
  const { call } = fuzzFixture()
  const seeded = new Set(FUZZ_FAMILIES)
  const cases = [
    ['100k CJK', makeBigCjkQuery(100000)],
    ['100k emoji', '😀'.repeat(50000)],
    ['100k ASCII', 'a'.repeat(100000)],
    ['100k 混合', `${makeBigCjkQuery(50000)}${'😀'.repeat(10000)}${'x'.repeat(30000)}`],
  ]
  for (const [label, query] of cases) {
    assert.equal(query.length >= 100000, true, `${label}：夹具长度不足（${query.length}）`)
    const result = call('engram_family', { action: 'list', query })
    assert.ok(Array.isArray(result.families), `${label}：families 不是数组`)
    assert.ok(result.families.length <= 5, `${label}：最多 5 个，实际 ${result.families.length}`)
    assertFamiliesShape(result.families, seeded, label)
  }
})

check('[缺陷] 只读 list query 不写盘（含空族登记表存在时）', () => {
  const dataDir = newDir('no-write')
  const call = makeTools(dataDir)
  seedExperiences(dataDir, FUZZ_ROWS)
  // 有 create 过的空族时 library/_created-families.json 存在——list 不应改写它。
  // （族名不能与夹具里已有行的族重名，否则 create 只回「已存在」、不会落空族登记表。）
  call('engram_family', { action: 'create', family: '迁移数据' })
  clearStoreReadCache(dataDir)
  const rowsBefore = readStore(dataDir).experiences.map((row) => [row.id, row.family, row.verdict])
  const before = snapshotFiles(dataDir)
  for (const query of [null, 42, ['跑测试'], { q: '跑测试' }, '   ', '😀', 'git push', '!!!', '完全无关']) {
    call('engram_family', { action: 'list', query })
  }
  const after = snapshotFiles(dataDir)
  const diffs = diffSnapshots(before, after)
  assert.deepEqual(diffs, [], `只读 list query 不应写盘；实际变化：${diffs.join('；')}`)
  clearStoreReadCache(dataDir)
  const rowsAfter = readStore(dataDir).experiences.map((row) => [row.id, row.family, row.verdict])
  assert.deepEqual(rowsAfter, rowsBefore, 'list query 不应改任何经验行')
})

/* ------------------------------------------------------------------ */
/* 2. 模糊搜 fuzz                                                       */
/* ------------------------------------------------------------------ */

check('模糊搜：完全同名 / 子串 / 方向标签 / 近义都按 score 降序命中', () => {
  const { call } = fuzzFixture()
  const seeded = new Set(FUZZ_FAMILIES)
  const cases = [
    { query: '写断言', expectTop: '写断言', label: '完全同名（含方向标签）' },
    { query: '断言', expectTop: '写断言', label: '子串' },
    { query: '回归断言', expectTop: '写断言', label: '方向标签（族内场景）' },
    { query: '跑用例', expectSome: '跑测试', label: '近义' },
    { query: '跑测试', expectTop: '跑测试', label: '完全同名（无方向标签族）' },
    { query: 'git push', expectSome: 'git 推送', label: '中英混写' },
  ]
  for (const item of cases) {
    const result = call('engram_family', { action: 'list', query: item.query })
    assertFamiliesShape(result.families, seeded, item.label)
    assert.equal(result.total, FUZZ_FAMILIES.length, `${item.label}：total 应保持 ${FUZZ_FAMILIES.length}，实际 ${result.total}`)
    if (item.expectTop !== undefined) {
      assert.ok(result.families.length > 0, `${item.label}：query「${item.query}」应命中，实际空结果`)
      assert.equal(result.families[0].family, item.expectTop, `${item.label}：query「${item.query}」top1 应为「${item.expectTop}」，实际 ${JSON.stringify(result.families)}`)
      assert.ok(result.families[0].score > 0, `${item.label}：top1 score 应 > 0`)
    }
    if (item.expectSome !== undefined) {
      assert.ok(result.families.some((row) => row.family === item.expectSome), `${item.label}：query「${item.query}」应包含「${item.expectSome}」，实际 ${JSON.stringify(result.families)}`)
    }
  }
})

check('模糊搜：无关/跨语言/emoji/纯标点被 score>0 过滤，空结果不崩', () => {
  const { call } = fuzzFixture()
  const seeded = new Set(FUZZ_FAMILIES)
  for (const query of ['做饭', 'run tests', '😀', '!!!', 'zzzzzz', '?!?!']) {
    const result = call('engram_family', { action: 'list', query })
    assertFamiliesShape(result.families, seeded, `query=${query}`)
    if (query === 'run tests' || query === '😀' || query === '!!!' || query === '?!?!' || query === '做饭' || query === 'zzzzzz') {
      assert.equal(result.families.length, 0, `query=${query}：无词面重叠时应被 score>0 过滤掉，实际 ${JSON.stringify(result.families)}`)
    }
  }
})

check('[缺陷] 合法 1 字族名完全同名可被搜到（写/a）', () => {
  const dataDir = newDir('one-char-family')
  const call = makeTools(dataDir)
  // 官方校验入口明确允许 1 字族名（FAMILY_NAME_MAX_CHARS=12、无下限）；先证明它们能建。
  assert.equal(validateFamilyName('写'), '写', '「写」应通过族名校验（1 字合法）')
  assert.equal(validateFamilyName('a'), 'a', '「a」应通过族名校验（1 字合法）')
  // 走官方建族路径（不是只铺 store）：两条 create 都成功，后续仍搜不到才算实现缺陷。
  const createdHan = call('engram_family', { action: 'create', family: '写' })
  const createdLatin = call('engram_family', { action: 'create', family: 'a' })
  assert.equal(createdHan.created, true, `官方 create 应接受「写」：${JSON.stringify(createdHan)}`)
  assert.equal(createdLatin.created, true, `官方 create 应接受「a」：${JSON.stringify(createdLatin)}`)
  seedExperiences(dataDir, [
    { id: 'ex_one_han', intent: '单字族 写 的任务', action: '写 的做法', family: '写' },
    { id: 'ex_one_latin', intent: '单字族 a 的任务', action: 'a 的做法', family: 'a' },
  ])
  for (const name of ['写', 'a']) {
    const result = call('engram_family', { action: 'list', query: name })
    const hit = result.families.find((row) => row.family === name)
    assert.ok(hit, `完全同名 query「${name}」应命中族「${name}」（该名已通过官方校验），实际 ${JSON.stringify(result.families)}`)
    assert.ok(hit.score > 0 && hit.score <= 1, `完全同名「${name}」的 score 应落在 (0,1]，实际 ${hit && hit.score}`)
  }
})

check('query 模式不混入 0 条空族（top-5 且 score>0 过滤不被空族破坏）', () => {
  const dataDir = newDir('query-no-empty-family')
  const call = makeTools(dataDir)
  seedExperiences(dataDir, [
    { id: 'ex_q1', intent: '跑测试 任务', action: '跑测试 做法', family: '跑测试' },
    { id: 'ex_q2', intent: '写断言 任务', action: '写断言 做法', family: '写断言' },
  ])
  call('engram_family', { action: 'create', family: '核对结果' }) // 只有登记、没有任何行
  const result = call('engram_family', { action: 'list', query: '跑测试' })
  assert.ok(Array.isArray(result.families), 'families 不是数组')
  assert.ok(result.families.length <= 5, `top-5 被破坏：${JSON.stringify(result.families)}`)
  for (const item of result.families) {
    assert.ok(Number(item.count) > 0, `query 结果混入 0 条空族：${JSON.stringify(item)}`)
    assert.ok(Number.isFinite(item.score) && item.score > 0, `query 结果混入无 score 的项：${JSON.stringify(item)}`)
  }
})

/* ------------------------------------------------------------------ */
/* 3. 空库 / 单族 / 百族                                                */
/* ------------------------------------------------------------------ */

check('空库：list query（含古怪输入）返回空数组，不崩', () => {
  const dataDir = newDir('empty-lib')
  const call = makeTools(dataDir)
  for (const query of [undefined, null, 42, ['x'], { x: 1 }, '   ', '😀', '!!!', '跑测试', makeBigCjkQuery(10000)]) {
    const args = query === undefined ? { action: 'list' } : { action: 'list', query }
    const result = call('engram_family', args)
    assert.ok(Array.isArray(result.families), `空库 query=${String(query)}：families 不是数组`)
    assert.equal(result.families.length, 0, `空库 query=${String(query)} 应返回 []，实际 ${JSON.stringify(result.families)}`)
  }
})

check('单族：list/全量/query 命中与不命中都正常', () => {
  const dataDir = newDir('single-family')
  const call = makeTools(dataDir)
  seedExperiences(dataDir, [
    { id: 'ex_s1', intent: '跑测试 单族', action: 'npm test', family: '跑测试' },
    { id: 'ex_s2', intent: '跑测试 再跑一次', action: 'npm test -- --runInBand', family: '跑测试' },
  ])
  const all = call('engram_family', { action: 'list' })
  assert.equal(all.families.length, 1, `单族全量应 1 个族，实际 ${JSON.stringify(all.families)}`)
  assert.equal(all.families[0].family, '跑测试')
  assert.equal(all.families[0].count, 2)
  const hit = call('engram_family', { action: 'list', query: '跑测试' })
  assert.equal(hit.families.length, 1, `单族 query 应 1 个命中，实际 ${JSON.stringify(hit.families)}`)
  assert.equal(hit.families[0].family, '跑测试')
  const miss = call('engram_family', { action: 'list', query: '做饭' })
  assert.deepEqual(miss.families, [], `无关 query 应空结果，实际 ${JSON.stringify(miss.families)}`)
})

const HUNDRED_FAMILIES = Array.from({ length: 100 }, (_, index) => `族${String(index).padStart(3, '0')}动作`)
let hundredFixtureCache = null
function hundredFixture() {
  if (hundredFixtureCache !== null) return hundredFixtureCache
  const dataDir = newDir('hundred-families')
  const call = makeTools(dataDir)
  seedExperiences(dataDir, HUNDRED_FAMILIES.map((family, index) => ({
    id: `ex_hundred_${index}`,
    intent: `${family} 的任务描述`,
    action: `${family} 的做法步骤`,
    family,
  })))
  hundredFixtureCache = { dataDir, call }
  return hundredFixtureCache
}

check('百族：list 全量 100、query 正常关键词命中且耗时 <500ms 量级', () => {
  const { call } = hundredFixture()
  const all = timeOf(() => call('engram_family', { action: 'list' }))
  assert.equal(all.value.families.length, HUNDRED_FAMILIES.length, `百族全量应 ${HUNDRED_FAMILIES.length}，实际 ${all.value.families.length}`)
  const hit = timeOf(() => call('engram_family', { action: 'list', query: '族042动作 的任务描述' }))
  assert.ok(hit.value.families.length <= 5, `百族 query 最多 5 个，实际 ${hit.value.families.length}`)
  assert.ok(hit.value.families.some((row) => row.family === '族042动作'), `百族 query 应命中「族042动作」，实际 ${JSON.stringify(hit.value.families)}`)
  assertFamiliesShape(hit.value.families, new Set(HUNDRED_FAMILIES), '百族 query')
  assert.ok(hit.ms < 500, `百族 + 正常 query 应 <500ms，实际 ${hit.ms.toFixed(1)}ms`)
})

check('[缺陷] 百族 + 10 万字符 query 耗时可控（<500ms 量级）', () => {
  const { call } = hundredFixture()
  const query = makeBigCjkQuery(100000)
  const timed = timeOf(() => call('engram_family', { action: 'list', query }))
  // 先确认功能不崩（超长 query 仍须返回合法 top-5）。
  assertFamiliesShape(timed.value.families, new Set(HUNDRED_FAMILIES), '百族 + 100k query')
  assert.ok(
    timed.ms < 500,
    `百族 × 10 万字符 query 应 <500ms 量级，实际 ${timed.ms.toFixed(1)}ms（query 的 tokenize/cjkBigrams 每个族重算一次，族数 × 超长串放大）`,
  )
})

/* ------------------------------------------------------------------ */
/* 4. engram_recall routes 对抗                                            */
/* ------------------------------------------------------------------ */

function routesOf(result, label) {
  const routes = result.routes
  if (routes === undefined) return []
  assert.ok(Array.isArray(routes), `${label}：routes 存在但不是数组：${typeof routes}`)
  assert.ok(routes.length <= 3, `${label}：routes 最多 3 个，实际 ${routes.length}：${JSON.stringify(routes)}`)
  const seen = new Set()
  for (const item of routes) {
    assert.ok(item !== null && typeof item === 'object', `${label}：route 条目不是对象：${JSON.stringify(item)}`)
    assert.equal(typeof item.family, 'string', `${label}：route.family 应为字符串：${JSON.stringify(item)}`)
    assert.ok(item.family !== '', `${label}：route.family 不应为空串`)
    assert.ok(!seen.has(item.family), `${label}：route.family 重复「${item.family}」`)
    seen.add(item.family)
    assert.ok(Number.isFinite(Number(item.count)) && Number(item.count) >= 1, `${label}：route.count 应为 ≥1 的数字：${JSON.stringify(item)}`)
  }
  for (let index = 1; index < routes.length; index += 1) {
    assert.ok(routes[index - 1].count >= routes[index].count, `${label}：routes 未按条数降序：${JSON.stringify(routes)}`)
  }
  return routes
}

check('routes：空库无候选时不崩、不出现空路由', () => {
  const dataDir = newDir('routes-empty')
  const call = makeTools(dataDir)
  const result = call('engram_recall', { intent: '完全无关的做饭任务' })
  assert.equal(Array.isArray(result.candidates) ? result.candidates.length : 0, 0, `空库应无候选，实际 ${JSON.stringify(result.candidates)}`)
  assert.deepEqual(routesOf(result, '空库'), [], `无候选时不应有 routes，实际 ${JSON.stringify(result.routes)}`)
})

check('routes：单一族命中时 routes 只有该族（≤3、去重）', () => {
  const dataDir = newDir('routes-single')
  const call = makeTools(dataDir)
  seedExperiences(dataDir, [
    { id: 'ex_rs1', intent: '跑测试 经验召回', action: 'npm test', family: '跑测试' },
    { id: 'ex_rs2', intent: '跑测试 再验证一次', action: 'npm test -- --watch=false', family: '跑测试' },
    { id: 'ex_rs3', intent: '跑测试 收尾', action: 'npm test -- --coverage', family: '跑测试' },
  ])
  const result = call('engram_recall', { intent: '跑测试 经验召回' })
  const routes = routesOf(result, '单族')
  assert.equal(routes.length, 1, `单族召回 routes 应只有 1 个族，实际 ${JSON.stringify(routes)}`)
  assert.equal(routes[0].family, '跑测试', `单族 routes 应为「跑测试」，实际 ${JSON.stringify(routes)}`)
  assert.ok(routes[0].count >= 1, `单族 routes.count 应 ≥1，实际 ${routes[0].count}`)
})

let multiRoutesFixtureCache = null
function multiRoutesFixture() {
  if (multiRoutesFixtureCache !== null) return multiRoutesFixtureCache
  const dataDir = newDir('routes-multi')
  const call = makeTools(dataDir)
  const rows = []
  const push = (family, count) => {
    for (let index = 0; index < count; index += 1) {
      rows.push({
        id: `ex_rm_${rows.length}`,
        intent: `${family} 族路由第 ${index} 次`,
        action: `${family} 做法 ${index}`,
        family,
      })
    }
  }
  push('跑测试', 3)
  push('写断言', 2)
  push('改代码', 2)
  push('git 推送', 1)
  push('定位问题', 1)
  seedExperiences(dataDir, rows)
  multiRoutesFixtureCache = { dataDir, call, seeded: new Set(['跑测试', '写断言', '改代码', 'git 推送', '定位问题']) }
  return multiRoutesFixtureCache
}

check('routes：多族候选 ≤3、按条数降序、族名都在种子里', () => {
  const { call, seeded } = multiRoutesFixture()
  const result = call('engram_recall', { intent: '跑测试 写断言 改代码 git 推送 族路由' })
  const routes = routesOf(result, '多族')
  assert.ok(routes.length > 0, '多族召回应至少带 1 个 routes')
  for (const route of routes) {
    assert.ok(seeded.has(route.family), `routes 出现未种下的族「${route.family}」：${JSON.stringify(routes)}`)
  }
  const detail = call('engram_recall', { intent: '跑测试 写断言 改代码 git 推送 族路由', detail: true })
  const detailRoutes = routesOf(detail, '多族 detail:true')
  assert.ok(detailRoutes.length <= 3, `detail:true 时 routes 仍应 ≤3，实际 ${detailRoutes.length}`)
})

check('routes：候选 evidence 缺 family / family 非字符串时不崩、≤3', () => {
  const dataDir = newDir('routes-no-family')
  const call = makeTools(dataDir)
  seedExperiences(dataDir, [
    { id: 'ex_rn1', intent: '证据缺族 任务一', action: '证据缺族 做法一', family: 123 },
    { id: 'ex_rn2', intent: '证据缺族 任务二', action: '证据缺族 做法二', family: null },
    { id: 'ex_rn3', intent: '证据缺族 任务三', action: '证据缺族 做法三', family: { name: '跑测试' } },
    { id: 'ex_rn4', intent: '证据缺族 任务四', action: '证据缺族 做法四' },
    { id: 'ex_rn5', intent: '证据缺族 任务五', action: '证据缺族 做法五', family: '跑测试' },
  ])
  for (const args of [{ intent: '证据缺族 任务' }, { intent: '证据缺族 任务', detail: true }]) {
    const result = call('engram_recall', args)
    const routes = routesOf(result, `evidence 缺 family${args.detail === true ? '（detail）' : ''}`)
    for (const route of routes) {
      assert.equal(typeof route.family, 'string', `非字符串 family 不应进 routes：${JSON.stringify(route)}`)
      assert.ok(route.family !== '' && route.family !== '123' && route.family !== '[object Object]', `routes 出现脏族名：${JSON.stringify(route)}`)
    }
  }
})

/* ------------------------------------------------------------------ */
/* 5. 提示段预算                                                        */
/* ------------------------------------------------------------------ */

const HINT_FAMILIES = ['跑测试', '写断言', '改代码', 'git 推送', '写脚本', '定位问题', '核对结果', '跑校验', '改路径', '改设计', '复现缺陷', '迁移数据']

let hintFixtureCache = null
function hintFixture() {
  if (hintFixtureCache !== null) return hintFixtureCache
  const dataDir = newDir('hint-budget')
  seedExperiences(dataDir, HINT_FAMILIES.map((family, index) => ({
    id: `ex_hint_${index}`,
    intent: `${family} 的任务`,
    action: `${family} 的做法`,
    family,
    ts: `2026-11-0${(index % 9) + 1}T00:00:00.000Z`,
  })))
  // 技能组（含 emoji 组名，逼出「按码点截断」的边界）。
  for (const group of ['😀组', 'ai-base-tools', '动画']) {
    const skillDir = path.join(dataDir, 'skills', group, 'skill')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: skill\ndescription: x\n---\nbody\n', 'utf8')
  }
  hintFixtureCache = { dataDir, call: makeTools(dataDir), baseRows: HINT_FAMILIES.length }
  return hintFixtureCache
}

const PENDING_ROW = {
  id: 'ex_hint_pending',
  intent: '修复表情 😀😀 的输出',
  action: '调整 emoji 管道 → 回归验证 😀',
  family: '改代码',
  verdict: 'pending',
  registeredAt: '2026-11-09T00:00:00.000Z',
  ts: '2026-11-09T00:00:00.000Z',
}

function renderHintFor(dataDir, hintSlimChars, hintSkills, maxCharacters = 1400) {
  return renderHintSlim({ dataDir, hintSlimChars, hintSkills }, maxCharacters)
}

check('提示段矩阵（hintSlimChars 80/160/360/1400 × pending 有/无 × 技能有/无）：不超硬 cap、不折行、不劈代理对', () => {
  const { dataDir } = hintFixture()
  const states = [{ pending: false, expectedRows: HINT_FAMILIES.length }, { pending: true, expectedRows: HINT_FAMILIES.length + 1 }]
  for (const state of states) {
    if (state.pending) addExperience(dataDir, PENDING_ROW)
    for (const hintSlimChars of [80, 160, 360, 1400]) {
      for (const hintSkills of [false, true]) {
        const text = renderHintFor(dataDir, hintSlimChars, hintSkills, 1400)
        const label = `pending=${state.pending} hintSlimChars=${hintSlimChars} hintSkills=${hintSkills}`
        assert.equal(loneSurrogateOffsets(text).length, 0, `${label}：提示段出现孤立代理项（位置 ${JSON.stringify(loneSurrogateOffsets(text))}）：${JSON.stringify(text.slice(-12))}`)
        assert.ok(text.length <= 1400, `${label}：超过硬 cap 1400，实际 ${text.length}`)
        assert.equal(text.includes('\r'), false, `${label}：提示段混入 CR`)
        assert.equal(/[\u2028\u2029]/u.test(text), false, `${label}：提示段混入 U+2028/U+2029 折行符`)
        const lines = text.split('\n')
        assert.ok(lines.length <= 4, `${label}：提示段行数应 ≤4（固定/待判定/技能/族），实际 ${lines.length}：${JSON.stringify(lines.map((line) => line.slice(0, 20)))}`)
        assert.equal(text.endsWith('\n'), false, `${label}：提示段不应以换行结尾`)
        for (const line of lines) {
          assert.equal(line.includes('\n'), false)
          if (line.startsWith('技能')) assert.ok([...line].length <= 120, `${label}：技能行应按码点截到 ≤120，实际 ${[...line].length}：${JSON.stringify(line)}`)
          if (line.startsWith('经验族 ')) assert.ok([...line].length <= 120, `${label}：经验族行应按码点截到 ≤120，实际 ${[...line].length}：${JSON.stringify(line)}`)
        }
        assert.ok(lines[0].includes('engram_recall'), `${label}：首行丢了 engram_recall 指引：${JSON.stringify(lines[0])}`)
        assert.ok(lines[0].includes('engram_record'), `${label}：首行丢了 engram_record 指引：${JSON.stringify(lines[0])}`)
        assert.ok(lines[0].includes(`共 ${state.expectedRows} 条`), `${label}：首行条数应为 ${state.expectedRows}，实际 ${JSON.stringify(lines[0])}`)
        assert.equal(text.includes('待判定'), state.pending, `${label}：待判定行应${state.pending ? '' : '不'}存在`)
        // 软预算只作用于索引行：固定指引行不可裁，输出不得超过 max(配置软上限, 固定部分)。
        const pendingLine = lines.find((line) => line.startsWith('待判定'))
        const fixedLength = lines[0].length + (pendingLine === undefined ? 0 : pendingLine.length + 1)
        assert.ok(
          text.length <= Math.max(hintSlimChars + 1, fixedLength),
          `${label}：超软上限（配置 ${hintSlimChars}）：实际 ${text.length}，下限 ${Math.max(hintSlimChars + 1, fixedLength)}`,
        )
        if (hintSlimChars === 80) {
          assert.equal(text.includes('技能：'), false, `${label}：软上限 80 时不应再挤索引行（技能行）`)
          assert.equal(text.includes('经验族 '), false, `${label}：软上限 80 时不应再挤索引行（经验族行）`)
        }
        if (hintSkills === false) assert.equal(text.includes('技能：'), false, `${label}：hintSkills=false 仍出现技能行`)
        if (hintSkills === true && hintSlimChars >= 360) assert.ok(text.includes('技能：'), `${label}：预算足够时应列技能组`)
        if (hintSlimChars >= 360) assert.ok(text.includes('经验族 '), `${label}：预算足够时应列经验族目录`)
      }
    }
    if (state.pending) {
      // 回到无 pending 状态，供下一轮/后续用例使用。
      const store = readStore(dataDir)
      store.experiences = store.experiences.filter((row) => row.id !== PENDING_ROW.id)
      writeStore(dataDir, store)
      clearStoreReadCache(dataDir)
    }
  }
})

check('提示段：pending 有/无行数正确（有且只加一行待判定）', () => {
  const { dataDir } = hintFixture()
  const without = renderHintFor(dataDir, 360, false, 1400)
  assert.equal(without.includes('待判定'), false, `无 pending 时不应有待判定行：${JSON.stringify(without)}`)
  assert.equal(without.split('\n').length, 2, `无 pending 时应为 固定行+族行 两行，实际 ${JSON.stringify(without.split('\n'))}`)
  addExperience(dataDir, PENDING_ROW)
  const withPending = renderHintFor(dataDir, 360, false, 1400)
  assert.ok(withPending.includes('待判定'), `有 pending 时应出现待判定行：${JSON.stringify(withPending)}`)
  assert.ok(withPending.includes(PENDING_ROW.id), `待判定行应带 pending id：${JSON.stringify(withPending)}`)
  assert.equal(withPending.split('\n').filter((line) => line.startsWith('待判定')).length, 1, `待判定行应只有一行：${JSON.stringify(withPending.split('\n'))}`)
  const store = readStore(dataDir)
  store.experiences = store.experiences.filter((row) => row.id !== PENDING_ROW.id)
  writeStore(dataDir, store)
  clearStoreReadCache(dataDir)
})

check('提示段：maxCharacters 很小时不超硬 cap', () => {
  const { dataDir } = hintFixture()
  addExperience(dataDir, PENDING_ROW)
  for (const cap of [80, 100, 120, 174, 200]) {
    const text = renderHintFor(dataDir, 1400, true, cap)
    assert.ok(text.length <= cap, `maxCharacters=${cap} 时提示段 ${text.length} 字符超硬 cap：${JSON.stringify(text.slice(-12))}`)
    assert.equal(loneSurrogateOffsets(text).length, 0, `maxCharacters=${cap}：出现孤立代理项：${JSON.stringify(text)}`)
  }
  const store = readStore(dataDir)
  store.experiences = store.experiences.filter((row) => row.id !== PENDING_ROW.id)
  writeStore(dataDir, store)
  clearStoreReadCache(dataDir)
})

check('[缺陷] 提示段硬 cap 截断不劈代理对（cap 落在 emoji 中间）', () => {
  const { dataDir } = hintFixture()
  addExperience(dataDir, PENDING_ROW)
  const full = renderHintFor(dataDir, 1400, false, 4000)
  const emojiAt = full.indexOf('😀')
  assert.ok(emojiAt > 0, `夹具里应有 emoji 待判定行：${JSON.stringify(full)}`)
  for (const delta of [2, 4]) {
    const cap = emojiAt + delta // cap-1 正好落在 UTF-16 高代理项上
    const text = renderHintFor(dataDir, 1400, false, cap)
    assert.ok(text.length <= cap, `cap=${cap}：输出 ${text.length} 字符超 cap`)
    const lastCode = text.charCodeAt(text.length - 1)
    assert.equal(
      loneSurrogateOffsets(text).length,
      0,
      `硬 cap 截断劈开代理对：cap=${cap}，末位 U+${lastCode.toString(16).toUpperCase()}，结尾 ${JSON.stringify(text.slice(-8))}`,
    )
  }
  const store = readStore(dataDir)
  store.experiences = store.experiences.filter((row) => row.id !== PENDING_ROW.id)
  writeStore(dataDir, store)
  clearStoreReadCache(dataDir)
})

/* ------------------------------------------------------------------ */
/* 6. 并发：两子进程同时 list query + record                            */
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
if (role === 'list') {
  for (let index = 0; index < 10; index += 1) {
    const query = ['跑测试', '写断言', '完全无关', null][index % 4]
    const result = call('engram_family', { action: 'list', query })
    out.push(Array.isArray(result.families) ? result.families.length : -1)
  }
} else {
  for (let index = 0; index < 6; index += 1) {
    const receipt = call('engram_record', {
      intent: '并发记录 r' + round + '-' + index + ' 跑测试',
      action: '跑测试 → 查日志 → 修代码 r' + round + '-' + index,
      outcome: 'success',
      family: '跑测试',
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

await checkAsync('并发：list query + record 两子进程同时跑，不丢不重、不留锁', async () => {
  const dataDir = newDir('concurrent')
  ensureDefaultTypes(dataDir)
  const worker = path.join(dataDir, '_iter-039-r1-worker.mjs')
  fs.writeFileSync(worker, WORKER_SOURCE, 'utf8')
  const toolsUrl = pathToFileURL(path.join(projectRoot, 'kernel', 'tools.js')).href
  const call = makeTools(dataDir)
  const rounds = 2
  for (let round = 0; round < rounds; round += 1) {
    const [listResult, recordResult] = await Promise.all([
      spawnWorker(worker, { ENGRAM_TOOLS_URL: toolsUrl, ENGRAM_DATA: dataDir, ENGRAM_ROLE: 'list', ENGRAM_ROUND: String(round) }),
      spawnWorker(worker, { ENGRAM_TOOLS_URL: toolsUrl, ENGRAM_DATA: dataDir, ENGRAM_ROLE: 'record', ENGRAM_ROUND: String(round) }),
    ])
    assert.equal(listResult.code, 0, `第 ${round + 1} 轮 list 子进程退出码 ${listResult.code}：${listResult.stderr}`)
    assert.equal(recordResult.code, 0, `第 ${round + 1} 轮 record 子进程退出码 ${recordResult.code}：${recordResult.stderr}`)
    assert.equal(listResult.stderr.trim(), '', `第 ${round + 1} 轮 list 子进程 stderr 非空：${listResult.stderr}`)
    assert.equal(recordResult.stderr.trim(), '', `第 ${round + 1} 轮 record 子进程 stderr 非空：${recordResult.stderr}`)
    const payload = JSON.parse(recordResult.stdout.trim().split('\n').pop())
    assert.equal(payload.out.length, 6, `第 ${round + 1} 轮应成功记录 6 条，实际 ${payload.out.length}`)
    const expected = (round + 1) * 6
    clearStoreReadCache(dataDir)
    const rows = readStore(dataDir).experiences
    assert.equal(rows.length, expected, `第 ${round + 1} 轮后应有 ${expected} 条，实际 ${rows.length}（并发丢更新）`)
    assert.equal(new Set(rows.map((row) => row.id)).size, expected, `第 ${round + 1} 轮后出现重复 id：${JSON.stringify(rows.map((row) => row.id))}`)
    for (const row of rows) {
      assert.equal(row.family, '跑测试', `并发记录族被破坏：${JSON.stringify({ id: row.id, family: row.family })}`)
      assert.ok(String(row.intent).includes('并发记录'), `并发记录 intent 被破坏：${JSON.stringify(row.intent)}`)
      assert.ok(String(row.action).includes('跑测试'), `并发记录 action 被破坏：${JSON.stringify(row.action)}`)
    }
    const listed = call('engram_family', { action: 'list', query: '跑测试' })
    const hit = listed.families.find((item) => item.family === '跑测试')
    assert.ok(hit, `第 ${round + 1} 轮后 list query 找不到「跑测试」：${JSON.stringify(listed.families)}`)
    assert.equal(hit.count, expected, `第 ${round + 1} 轮后 list query 条数应为 ${expected}，实际 ${hit.count}`)
    const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'))
    const declared = manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
    assert.equal(declared, expected, `第 ${round + 1} 轮后 manifest 声明 ${declared} 条，应为 ${expected}`)
  }
  assert.equal(fs.existsSync(path.join(dataDir, 'exp-lib.json.lock')), false, '并发结束后残留写锁目录')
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
