/**
 * 0.38 第 5 轮 · R5 代码健壮性对抗（新角度）
 *
 * 对抗清单：
 *  1. 多进程并发写词表：两个真新进程同时 saveTagOverride 不同方向 / 同时 rename 同一族。
 *     最终词表必须是合法 JSON、无残留 .tmp/.lock、方向归属自洽（允许丢一个，不许坏）。
 *  2. mtime 重载边界：同 mtime 内两次改（utimes 造）、删除文件后 reload、坏 JSON 修好后
 *     reload；坏 JSON 期间 rename/merge 不得静默丢方向归属。
 *  3. 不可见字符族名 fuzz：从 \p{Cf}/\p{M} 抽样 30 个拼进可见族名，validateFamilyName
 *     全拒；纯组合 = 空族名；端到端入口也不许落隐形族名。
 *  4. 回执体量 fuzz：1/4/8/16 条 10 万字符标签，10 万字符 object/steps/note/intent/
 *     artifacts，各接口回执 <2KB、不崩、不劈 emoji。
 *  5. 迁移幂等：rename A→B 两次、merge B→C 后再 rename，方向不重复、不漂移，对象引用
 *     解析到最终族。
 *  6. 对象/经验/词表三处的族名大小写与空格混用，落盘最终只有规范名一种。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（mkdtempSync），绝不碰真实库
 *    C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败消息可直接当缺陷复现记录；
 *  - 断言的是任务书要求的**期望行为**（拒收/降级/现场干净），实现修好后用例转绿。
 *
 * Run: node kernel/tests/iter-038-r5-r5.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { buildTools, clearStoreReadCache, ensureDefaultTypes, readStore } from '../core.js'
import { readFamilyRegistry } from '../family-registry.js'
import { readCreatedFamilies, validateFamilyName } from '../family-tools.js'
import {
  directionFamilyOf,
  directionsOfFamily,
  ensureTagOverrides,
  readTagOverrides,
  resetTagOverridesForTests,
  saveTagOverride,
  validateDirectionForFamily,
} from '../tag-registry.js'
import { normalizeFamilyName } from '../family-name.js'

const RUN = 'node kernel/tests/iter-038-r5-r5.test.mjs'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const CORE_FILE = path.resolve(TESTS_DIR, '..', 'core.js')
const TAG_FILE = path.resolve(TESTS_DIR, '..', 'tag-registry.js')

let passed = 0
let failed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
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

/* ================================================================== */
/* 夹具与通用工具                                                      */
/* ================================================================== */

const temps = []
function mkTemp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}

/** 每个用例一个已初始化（family-flat）的临时库；词表索引先回内置词，避免串味。 */
function newDir(tag) {
  resetTagOverridesForTests()
  const dir = mkTemp(`engram-038-r5-${tag}-`)
  ensureDefaultTypes(dir)
  return dir
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return attempt(() => tool.execute(args))
  }
}

function attempt(fn) {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
}

function rowsOf(dir) {
  clearStoreReadCache(dir)
  return readStore(dir).experiences
}
function rowOf(dir, id) {
  return rowsOf(dir).find((row) => row.id === id)
}
function overridesOf(dir) {
  return readTagOverrides(dir)
}
function directionEntriesOf(dir) {
  return overridesOf(dir).filter((item) => item.facet === 'direction')
}
function wordlistFileOf(dir) {
  return path.join(dir, 'tag-registry.json')
}
function registryFileOf(dir) {
  return path.join(dir, 'families.json')
}
function createdFamiliesFileOf(dir) {
  return path.join(dir, 'library', '_created-families.json')
}

function readJsonStrict(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')), error: '' }
  } catch (error) {
    return { ok: false, value: null, error: String((error && error.message) || error) }
  }
}

/** 重新从磁盘加载词表（模拟「长驻进程发现别的进程改过词表」）。 */
function reloadWordlist(dir) {
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
}

const DIRTY_RE = /[\p{Cf}\p{M}]/u
function dirtyCodepoints(name) {
  return [...String(name === undefined || name === null ? '' : name)]
    .filter((ch) => DIRTY_RE.test(ch))
    .map((ch) => ch.codePointAt(0).toString(16))
}
function isCleanFamilyName(name) {
  const text = String(name === undefined || name === null ? '' : name)
  return text.trim() !== '' && /[\p{L}\p{N}]/u.test(text) && dirtyCodepoints(text).length === 0
}

/** 目录里所有路径（文件与目录），用于查残留 .tmp/.lock。 */
function treePaths(dir) {
  const out = []
  const walk = (current, rel) => {
    let names = []
    try { names = fs.readdirSync(current).sort() } catch { return }
    for (const name of names) {
      const abs = path.join(current, name)
      const next = rel === '' ? name : `${rel}/${name}`
      let stat = null
      try { stat = fs.statSync(abs) } catch { continue }
      out.push(next)
      if (stat.isDirectory()) walk(abs, next)
    }
  }
  walk(dir, '')
  return out
}

function leftovers(dir) {
  return treePaths(dir).filter((rel) => {
    const name = path.basename(rel)
    return name.includes('.tmp') || name.endsWith('.tmp') || name.endsWith('.lock')
  })
}

function loneSurrogateIndex(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return index
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return index
    }
  }
  return -1
}

function allStrings(value, out = []) {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) { for (const item of value) allStrings(item, out) }
  else if (value !== null && typeof value === 'object') { for (const key of Object.keys(value)) allStrings(value[key], out) }
  return out
}

function receiptSize(out) {
  if (!out.ok) return out.error.length
  try { return JSON.stringify(out.value).length } catch { return Number.POSITIVE_INFINITY }
}

function receiptStrings(out) {
  return out.ok ? allStrings(out.value) : [out.error]
}

/** 行上的方向标签是否属于该行的族；调用前先 reloadWordlist。 */
function crossFamilyDirections(row) {
  const family = normalizeFamilyName(row && row.family)
  const bad = []
  for (const tag of Array.isArray(row && row.context) ? row.context : []) {
    const dirFamily = directionFamilyOf(tag)
    if (dirFamily !== null && dirFamily !== '' && normalizeFamilyName(dirFamily) !== family) {
      bad.push({ tag, dirFamily, family })
    }
  }
  return bad
}

function duplicateNames(items, key = 'name') {
  const seen = new Set()
  const dups = []
  for (const item of items) {
    const value = String(item && item[key] !== undefined ? item[key] : item).toLowerCase()
    if (seen.has(value)) dups.push(value)
    seen.add(value)
  }
  return dups
}

/* ================================================================== */
/* 真新进程（并发）                                                     */
/* ================================================================== */

// 子进程只写 plan/out（临时目录，不碰真实库）；父进程用文件交换结果。
// ops:
//   { kind:'tool', name, args }  执行内核工具
//   { kind:'save', args }        直接调 saveTagOverride（不加 store 锁，模拟两个独立写入者）
//   { kind:'barrier', path }     等父进程放下发车文件，保证两个进程同时起跑
const CHILD_SOURCE = `
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const plan = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const results = []
let core = null
let tag = null
let tools = null
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

for (const op of plan.ops || []) {
  try {
    if (op.kind === 'tool') {
      if (core === null) core = await import(pathToFileURL(plan.core).href)
      if (tools === null) tools = core.buildTools((definition) => definition, { dataDir: plan.dataDir, usageLog: false, autoBind: false })
      const tool = tools.find((item) => item.name === op.name)
      if (tool === undefined) throw new Error('no tool ' + op.name)
      results.push({ ok: true, value: tool.execute(op.args || {}) })
    } else if (op.kind === 'save') {
      if (tag === null) tag = await import(pathToFileURL(plan.tag).href)
      results.push({ ok: true, value: tag.saveTagOverride(plan.dataDir, op.args) })
    } else if (op.kind === 'barrier') {
      const deadline = Date.now() + (op.timeoutMs || 15000)
      while (Date.now() < deadline) {
        if (fs.existsSync(op.path)) break
        sleep(5)
      }
      results.push({ ok: fs.existsSync(op.path), value: null })
    } else {
      throw new Error('unknown op ' + String(op.kind))
    }
  } catch (error) {
    results.push({ ok: false, error: String((error && error.message) || error) })
  }
}
fs.writeFileSync(plan.out, JSON.stringify({ results }, null, 2), 'utf8')
`

const probeRoot = mkTemp('engram-038-r5-probe-')
const childScript = path.join(probeRoot, 'child.mjs')
fs.writeFileSync(childScript, CHILD_SOURCE, 'utf8')
let probeSeq = 0

function spawnPlan(dataDir, ops, tag) {
  probeSeq += 1
  const id = `${tag}-${probeSeq}`
  const planFile = path.join(probeRoot, `plan-${id}.json`)
  const outFile = path.join(probeRoot, `out-${id}.json`)
  fs.writeFileSync(planFile, JSON.stringify({ core: CORE_FILE, tag: TAG_FILE, dataDir, ops, out: outFile }), 'utf8')
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [childScript, planFile], { cwd: probeRoot, stdio: 'ignore' })
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, 120000)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ status: -1, results: null, error: String((error && error.message) || error) })
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      let results = null
      try { results = JSON.parse(fs.readFileSync(outFile, 'utf8')).results } catch { results = null }
      resolve({ status: code, results })
    })
  })
}

function childFailure(result, label) {
  if (result.status !== 0) return `${label} 子进程退出码 ${result.status}（status 应为 0）`
  if (!Array.isArray(result.results)) return `${label} 子进程没有产出结果文件`
  return ''
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* ================================================================== */
/* 1. 多进程并发写词表                                                   */
/* ================================================================== */

await check('1a 并发 saveTagOverride（两进程各 8 个方向）：词表合法 JSON、无 .tmp/.lock、无重名、归属一致', async () => {
  const dir = newDir('conc-save')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '并发写词表铺底', action: '按宿主契约写断言并跑绿 并发铺底', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `铺底记录被拒：${JSON.stringify(seed.value)}`)

  // 先把词表建出来（最终文件必须存在才谈「合法 JSON」）。
  const first = attempt(() => saveTagOverride(dir, { name: '基础方向', facet: 'direction', family: '写断言' }))
  assert.equal(first.ok, true, `基础方向登记抛错：${first.error}`)
  resetTagOverridesForTests()

  const barrier = path.join(probeRoot, 'conc-save.go')
  const namesA = Array.from({ length: 8 }, (_, index) => `方向甲${index}`)
  const namesB = Array.from({ length: 8 }, (_, index) => `方向乙${index}`)
  const opsA = [{ kind: 'barrier', path: barrier }, ...namesA.map((name) => ({ kind: 'save', args: { name, facet: 'direction', family: '写断言' } }))]
  const opsB = [{ kind: 'barrier', path: barrier }, ...namesB.map((name) => ({ kind: 'save', args: { name, facet: 'direction', family: '写断言' } }))]

  const runA = spawnPlan(dir, opsA, 'save-a')
  const runB = spawnPlan(dir, opsB, 'save-b')
  await delay(150)
  fs.writeFileSync(barrier, 'go')
  const [a, b] = await Promise.all([runA, runB])

  const problems = []
  for (const [label, run] of [['A', a], ['B', b]]) {
    const problem = childFailure(run, `saveTagOverride 子进程 ${label}`)
    if (problem !== '') { problems.push(problem); continue }
    const saves = run.results.slice(1)
    const okCount = saves.filter((item) => item.ok).length
    if (okCount === 0) problems.push(`子进程 ${label} 8 次 saveTagOverride 全部失败：${JSON.stringify(saves.map((item) => item.error))}`)
    for (const item of saves) {
      if (!item.ok && String(item.error || '').trim() === '') problems.push(`子进程 ${label} 有一次 saveTagOverride 静默失败（错误为空）`)
    }
  }

  const parsed = readJsonStrict(wordlistFileOf(dir))
  if (!parsed.ok) {
    problems.push(`并发写后词表不是合法 JSON：${parsed.error}`)
  } else {
    const tags = Array.isArray(parsed.value && parsed.value.tags) ? parsed.value.tags : null
    if (tags === null) problems.push(`词表缺 tags 数组：${JSON.stringify(parsed.value)}`)
    else {
      const dups = duplicateNames(tags)
      if (dups.length > 0) problems.push(`词表出现重名方向（大小写不敏感）：${JSON.stringify(dups)}`)
      for (const tag of tags) {
        if (tag === null || typeof tag !== 'object') { problems.push(`词表里有非对象条目：${JSON.stringify(tag)}`); continue }
        if (tag.facet !== 'direction') problems.push(`词表条目 ${JSON.stringify(tag.name)} 面不是 direction：${JSON.stringify(tag.facet)}`)
        if (normalizeFamilyName(tag.family) !== '写断言') problems.push(`词表条目 ${JSON.stringify(tag.name)} 归属族不是 写断言：${JSON.stringify(tag.family)}`)
      }
      const present = tags.map((tag) => String(tag && tag.name || ''))
      if (![...namesA, ...namesB].some((name) => present.includes(name))) {
        problems.push(`两个进程的 16 个方向一个都没留下：${JSON.stringify(present)}`)
      }
    }
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`并发写后残留临时文件/锁：${JSON.stringify(leaked)}`)

  reloadWordlist(dir)
  const surviving = directionEntriesOf(dir).filter((item) => [...namesA, ...namesB].includes(item.name))
  if (surviving.length > 0) {
    for (const item of surviving) {
      if (normalizeFamilyName(item.family) !== '写断言') problems.push(`重载后方向 ${item.name} 的归属漂移：${item.family}`)
      if (directionFamilyOf(item.name) === null) problems.push(`重载后方向 ${item.name} 认不出来`)
    }
  }
  assert.deepEqual(problems, [], `并发 saveTagOverride 后状态不干净：${problems.join('；')}`)
})

await check('1b 并发 rename 同一族（两进程同时 写断言→写断言新）：行/方向/注册表一致，无残留锁/临时文件', async () => {
  const dir = newDir('conc-rename')
  const call = makeTools(dir)
  const seedA = call('engram_record', { intent: '并发改名铺底 A', action: '按宿主契约写断言并跑绿 并发改名A', outcome: 'success', family: '写断言' })
  const seedB = call('engram_record', { intent: '并发改名铺底 B', action: '按宿主契约写断言并跑绿 并发改名B', outcome: 'success', family: '写断言' })
  assert.equal(seedA.ok && seedB.ok, true, `并发改名铺底失败：${seedA.error || seedB.error}`)
  const labeled = call('engram_type', { action: 'label', id: seedA.value.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  assert.equal(labeled.ok, true, `并发改名方向登记失败：${labeled.error}`)

  const barrier = path.join(probeRoot, 'conc-rename.go')
  const ops = [{ kind: 'barrier', path: barrier }, { kind: 'tool', name: 'engram_family', args: { action: 'rename', family: '写断言', newName: '写断言新' } }]
  const runA = spawnPlan(dir, ops, 'rename-a')
  const runB = spawnPlan(dir, ops, 'rename-b')
  await delay(150)
  fs.writeFileSync(barrier, 'go')
  const [a, b] = await Promise.all([runA, runB])

  const problems = []
  let successes = 0
  for (const [label, run] of [['A', a], ['B', b]]) {
    const problem = childFailure(run, `rename 子进程 ${label}`)
    if (problem !== '') { problems.push(problem); continue }
    const action = run.results[1]
    if (action.ok) successes += 1
    else if (!/正被另一个进程写入/u.test(String(action.error || ''))) {
      problems.push(`子进程 ${label} rename 抛出非竞争错误：${action.error}`)
    }
  }
  if (successes === 0) problems.push('两个并发 rename 都失败（至少一方应成功）')

  reloadWordlist(dir)
  const rows = rowsOf(dir)
  if (rows.length !== 2) problems.push(`并发 rename 后行数应为 2，实际 ${rows.length}：${JSON.stringify(rows.map((row) => ({ id: row.id, family: row.family })))}`)
  for (const row of rows) {
    if (row.family !== '写断言新') problems.push(`行 ${row.id} 的族不是 写断言新：${JSON.stringify(row.family)}`)
    const cross = crossFamilyDirections(row)
    if (cross.length > 0) problems.push(`行 ${row.id} 有跨族方向：${JSON.stringify(cross)}`)
  }
  const entries = directionEntriesOf(dir)
  if (entries.length !== 1) problems.push(`方向 契约断言 应恰好一条，实际 ${entries.length}：${JSON.stringify(entries)}`)
  for (const item of entries) {
    if (item.family !== '写断言新') problems.push(`方向 ${item.name} 的归属不是 写断言新：${JSON.stringify(item.family)}`)
  }
  if (directionsOfFamily('写断言').length > 0) problems.push(`旧族仍持有方向：${JSON.stringify(directionsOfFamily('写断言'))}`)
  if (!directionsOfFamily('写断言新').includes('契约断言')) problems.push(`新族下看不到方向 契约断言：${JSON.stringify(directionsOfFamily('写断言新'))}`)

  const registryFile = readJsonStrict(registryFileOf(dir))
  if (!registryFile.ok) problems.push(`families.json 不是合法 JSON：${registryFile.error}`)
  else {
    const names = (Array.isArray(registryFile.value && registryFile.value.families) ? registryFile.value.families : []).map((entry) => entry.name)
    if (!names.includes('写断言新')) problems.push(`families.json 缺 写断言新：${JSON.stringify(names)}`)
    if (names.includes('写断言')) problems.push(`families.json 仍留旧族 写断言：${JSON.stringify(names)}`)
    const dups = duplicateNames(names.map((name) => ({ name })))
    if (dups.length > 0) problems.push(`families.json 出现重名族：${JSON.stringify(dups)}`)
  }
  const parsed = readJsonStrict(wordlistFileOf(dir))
  if (!parsed.ok) problems.push(`并发 rename 后词表不是合法 JSON：${parsed.error}`)
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`并发 rename 后残留临时文件/锁：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `并发 rename 同一族后状态不一致：${problems.join('；')}`)
})

/* ================================================================== */
/* 2. mtime 重载边界                                                    */
/* ================================================================== */

/** 建一个「两族 + 一条方向」的库，供 mtime 用例共用。 */
function mtimeFixture(tag) {
  const dir = newDir(tag)
  const call = makeTools(dir)
  const rowA = call('engram_record', { intent: 'mtime 铺底 A', action: '按宿主契约写断言并跑绿 mtimeA', outcome: 'success', family: '写断言' })
  const rowB = call('engram_record', { intent: 'mtime 铺底 B', action: '按宿主契约写断言并跑绿 mtimeB', outcome: 'success', family: '跑测试' })
  assert.equal(rowA.ok && rowB.ok, true, `mtime 铺底失败：${rowA.error || rowB.error}`)
  assert.notEqual(rowA.value.skipped, true, `mtime 铺底 A 被拒：${JSON.stringify(rowA.value)}`)
  assert.notEqual(rowB.value.skipped, true, `mtime 铺底 B 被拒：${JSON.stringify(rowB.value)}`)
  const labeled = call('engram_type', { action: 'label', id: rowA.value.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  assert.equal(labeled.ok, true, `mtime 方向登记失败：${labeled.error}`)
  return { dir, call, idA: rowA.value.id, idB: rowB.value.id, file: wordlistFileOf(dir) }
}

/** 把词表文件 mtime 钉到整数秒 T，并让本进程重新加载（缓存里就是 T）。 */
function pinWordlistMtime(file, T) {
  fs.utimesSync(file, T, T)
  const stat = fs.statSync(file)
  assert.equal(stat.mtimeMs, T * 1000, `测试夹具无法把 mtime 钉到整数秒（实际 ${stat.mtimeMs}）`)
  return stat
}

await check('2a 同 mtime 外部改词表：长驻缓存必须重载（mtime+size/内容），不得按旧归属落库', () => {
  const { dir, call, file, idA } = mtimeFixture('mtime-same')
  const T = 1700000500
  pinWordlistMtime(file, T)
  reloadWordlist(dir)
  assert.equal(normalizeFamilyName(directionFamilyOf('契约断言') || ''), '写断言', `夹具初始归属应为 写断言；实际 ${directionFamilyOf('契约断言')}`)
  const before = readJsonStrict(file)
  assert.equal(before.ok, true, `夹具词表不是合法 JSON：${before.error}`)
  const cachedMtime = fs.statSync(file).mtimeMs

  // 模拟另一个进程：把方向 契约断言 改挂到 跑测试，并加一个新方向（内容长度也变了），
  // 然后把 mtime 原样改回去（备份恢复/编辑器保留时间戳都会造成这种「同 mtime 」）。
  const next = {
    ...before.value,
    tags: [
      ...(Array.isArray(before.value.tags) ? before.value.tags : []).map((item) => (
        item && item.name === '契约断言' ? { ...item, family: '跑测试' } : item
      )),
      { name: '备选方向', facet: 'direction', family: '跑测试' },
    ],
  }
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  fs.utimesSync(file, T, T)
  assert.equal(fs.statSync(file).mtimeMs, cachedMtime, `测试夹具未能构造同 mtime（缓存 ${cachedMtime}，实际 ${fs.statSync(file).mtimeMs}）`)

  const problems = []
  // 直接看长驻缓存：别的进程改过、mtime 被改回原值，也必须重载（mtime 单独做键会漏）。
  ensureTagOverrides(dir)
  if (normalizeFamilyName(directionFamilyOf('契约断言') || '') !== '跑测试') {
    problems.push(`同 mtime 外部改词表后 ensureTagOverrides 未重载：方向 契约断言 仍归属 ${JSON.stringify(directionFamilyOf('契约断言'))}（期望 跑测试；只按 mtime 做缓存键会漏掉同 mtime 内容变化）`)
  }
  if (validateDirectionForFamily('契约断言', '写断言').ok !== false) problems.push('同 mtime 改后，旧族 写断言 + 契约断言 仍被放行（期望拒）')
  if (validateDirectionForFamily('契约断言', '跑测试').ok !== true) problems.push(`同 mtime 改后，新族 跑测试 + 契约断言 被误拒：${JSON.stringify(validateDirectionForFamily('契约断言', '跑测试'))}`)

  // 工具路径：旧族 + 已迁走的方向必须 skipped；新族 + 该方向必须能记。
  const stale = call('engram_record', { intent: '同 mtime 改后旧族', action: '按宿主契约写断言并跑绿 同mtime旧', outcome: 'success', family: '写断言', context: ['契约断言'] })
  if (!stale.ok) problems.push(`旧族 + 已迁走方向记录抛错（应以 skipped 拒）：${stale.error}`)
  else if (stale.value.skipped !== true) problems.push(`旧族 写断言 + 方向 契约断言 按旧缓存被放行（磁盘上它属于 跑测试）：${JSON.stringify(stale.value)}`)
  const fresh = call('engram_record', { intent: '同 mtime 改后新族', action: '按宿主契约写断言并跑绿 同mtime新', outcome: 'success', family: '跑测试', context: ['契约断言'] })
  if (!fresh.ok) problems.push(`新族 + 迁移后方向记录抛错：${fresh.error}`)
  else if (fresh.value.skipped === true) problems.push(`新族 跑测试 + 方向 契约断言 被旧缓存误拒：${JSON.stringify(fresh.value)}`)

  // 现场：重载磁盘后不得存在跨族方向行（夹具 idA 在外部把方向移到别的族之前就记了，移动后天然变跨族，本用例只验缓存重载，跳过它）。
  reloadWordlist(dir)
  for (const row of rowsOf(dir)) {
    if (row.id === idA) continue
    const cross = crossFamilyDirections(row)
    if (cross.length > 0) problems.push(`落库出现跨族方向（行族 ${row.family}）：${JSON.stringify(cross)}`)
  }
  const parsed = readJsonStrict(file)
  if (!parsed.ok) problems.push(`同 mtime 改后词表不是合法 JSON：${parsed.error}`)
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`同 mtime 用例残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `同 mtime 边界未重载导致按旧归属判定：${problems.join('；')}`)
})

await check('2b 删除词表后 reload：已登记方向立即失效；重建词表后重新生效，不崩', () => {
  const { dir, call, file } = mtimeFixture('mtime-delete')
  const good = fs.readFileSync(file, 'utf8')
  reloadWordlist(dir)
  assert.equal(normalizeFamilyName(directionFamilyOf('契约断言') || ''), '写断言', `夹具初始归属应为 写断言；实际 ${directionFamilyOf('契约断言')}`)

  fs.unlinkSync(file)
  ensureTagOverrides(dir)
  const problems = []
  if (readTagOverrides(dir).length !== 0) problems.push(`词表删除后 readTagOverrides 仍返回条目：${JSON.stringify(readTagOverrides(dir))}`)
  if (directionFamilyOf('契约断言') !== null) problems.push(`词表删除后方向 契约断言 仍被认出：${JSON.stringify(directionFamilyOf('契约断言'))}`)
  const rec = call('engram_record', { intent: '词表删除后记录', action: '按宿主契约写断言并跑绿 删词表', outcome: 'success', family: '写断言' })
  if (!rec.ok) problems.push(`词表删除后记录抛错（应降级不崩）：${rec.error}`)

  // 重建词表（另一个进程重新登记），reload 后方向应恢复。
  const saved = attempt(() => saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' }))
  if (!saved.ok) problems.push(`删除后重建方向抛错：${saved.error}`)
  reloadWordlist(dir)
  if (normalizeFamilyName(directionFamilyOf('契约断言') || '') !== '写断言') {
    problems.push(`重建词表后方向 契约断言 未恢复：${JSON.stringify(directionFamilyOf('契约断言'))}`)
  }
  // 现场：没有残留锁/临时文件；重建内容合法。
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`删除/重建词表后残留：${JSON.stringify(leaked)}`)
  const parsed = readJsonStrict(file)
  if (!parsed.ok) problems.push(`重建后的词表不是合法 JSON：${parsed.error}`)
  // 保留 good 只为说明夹具结构与重建内容一致，不参与断言。
  assert.equal(typeof good, 'string', '夹具词表内容读取失败')
  assert.deepEqual(problems, [], `删除词表后 reload 行为异常：${problems.join('；')}`)
})

await check('2c 坏 JSON → 修复后 reload：坏期间按空词表降级不崩，修复后方向恢复', () => {
  const { dir, call, file } = mtimeFixture('mtime-repair')
  const good = fs.readFileSync(file, 'utf8')
  reloadWordlist(dir)

  fs.writeFileSync(file, '{ this is not json', 'utf8')
  ensureTagOverrides(dir)
  const problems = []
  if (readTagOverrides(dir).length !== 0) problems.push(`坏 JSON 期间 readTagOverrides 应降级为空：${JSON.stringify(readTagOverrides(dir))}`)
  if (directionFamilyOf('契约断言') !== null) problems.push(`坏 JSON 期间方向 契约断言 仍被认出：${JSON.stringify(directionFamilyOf('契约断言'))}`)
  const rec = call('engram_record', { intent: '坏词表期间记录', action: '按宿主契约写断言并跑绿 坏词表', outcome: 'success', family: '写断言' })
  if (!rec.ok) problems.push(`坏 JSON 期间记录抛错（应降级不崩）：${rec.error}`)

  // 修复：写回合法内容，并把 mtime 推后，确保能被发现。
  fs.writeFileSync(file, good, 'utf8')
  fs.utimesSync(file, 1700000600, 1700000600)
  reloadWordlist(dir)
  if (normalizeFamilyName(directionFamilyOf('契约断言') || '') !== '写断言') {
    problems.push(`修复后方向 契约断言 未恢复：${JSON.stringify(directionFamilyOf('契约断言'))}`)
  }
  const fixedRec = call('engram_record', { intent: '修复词表后记录', action: '按宿主契约写断言并跑绿 修复词表', outcome: 'success', family: '写断言', context: ['契约断言'] })
  if (!fixedRec.ok) problems.push(`修复后带方向记录抛错：${fixedRec.error}`)
  else if (fixedRec.value.skipped === true) problems.push(`修复后带方向记录被拒：${JSON.stringify(fixedRec.value)}`)
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`坏 JSON 修复用例残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `坏 JSON 修复后 reload 行为异常：${problems.join('；')}`)
})

await check('2d 坏 JSON 期间 rename/merge：必须明确告警或拒收，修复后不得留下跨族方向', () => {
  const problems = []

  // 2d-1 rename
  {
    const { dir, call, file } = mtimeFixture('repair-rename')
    const good = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, '[[[', 'utf8')
    resetTagOverridesForTests()
    ensureTagOverrides(dir)
    const renamed = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' })
    if (!renamed.ok) {
      if (!/词表|方向|不可读|坏/u.test(String(renamed.error || ''))) problems.push(`坏 JSON 期间 rename 抛错但未说明词表/方向：${renamed.error}`)
    } else {
      const warning = receiptStrings(renamed).find((text) => /词表|方向.*(迁移|未迁移|不可读)/u.test(text))
      if (warning === undefined) {
        problems.push(`坏 JSON 期间 rename 静默成功、回执无「词表/方向未迁移」告警：${JSON.stringify(renamed.value)}（期望像目录占用那样给 directionWarning 或拒收）`)
      }
    }
    // 修复旧词表（内容仍把方向挂在 写断言），reload 后行已是 写断言新 → 跨族方向即坏数据。
    fs.writeFileSync(file, good, 'utf8')
    fs.utimesSync(file, 1700000700, 1700000700)
    reloadWordlist(dir)
    for (const row of rowsOf(dir)) {
      const cross = crossFamilyDirections(row)
      if (cross.length > 0) problems.push(`坏 JSON 期间 rename 修复后留下跨族方向：${JSON.stringify({ id: row.id, family: row.family, cross })}`)
    }
    const leaked = leftovers(dir)
    if (leaked.length > 0) problems.push(`坏 JSON rename 用例残留：${JSON.stringify(leaked)}`)
  }

  // 2d-2 merge
  {
    const dir = newDir('repair-merge')
    const call = makeTools(dir)
    const rowA = call('engram_record', { intent: '坏词表 merge 铺底 A', action: '按宿主契约写断言并跑绿 坏mergeA', outcome: 'success', family: '写断言' })
    const rowB = call('engram_record', { intent: '坏词表 merge 铺底 B', action: '按宿主契约写断言并跑绿 坏mergeB', outcome: 'success', family: '跑测试' })
    assert.equal(rowA.ok && rowB.ok, true, `坏词表 merge 铺底失败：${rowA.error || rowB.error}`)
    const labA = call('engram_type', { action: 'label', id: rowA.value.id, labels: '契约断言', facet: 'direction', family: '写断言' })
    const labB = call('engram_type', { action: 'label', id: rowB.value.id, labels: '回归断言', facet: 'direction', family: '跑测试' })
    assert.equal(labA.ok && labB.ok, true, `坏词表 merge 方向登记失败：${labA.error || labB.error}`)
    const file = wordlistFileOf(dir)
    const good = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, 'not-json-at-all', 'utf8')
    resetTagOverridesForTests()
    ensureTagOverrides(dir)
    const merged = call('engram_family', { action: 'merge', names: ['写断言', '跑测试'], newName: '合并大族' })
    if (!merged.ok) {
      if (!/词表|方向|不可读|坏/u.test(String(merged.error || ''))) problems.push(`坏 JSON 期间 merge 抛错但未说明词表/方向：${merged.error}`)
    } else {
      const warning = receiptStrings(merged).find((text) => /词表|方向.*(迁移|未迁移|不可读)/u.test(text))
      if (warning === undefined) {
        problems.push(`坏 JSON 期间 merge 静默成功、回执无「词表/方向未迁移」告警：${JSON.stringify(merged.value)}（期望像目录占用那样给 directionWarning 或拒收）`)
      }
    }
    fs.writeFileSync(file, good, 'utf8')
    fs.utimesSync(file, 1700000800, 1700000800)
    reloadWordlist(dir)
    for (const row of rowsOf(dir)) {
      const cross = crossFamilyDirections(row)
      if (cross.length > 0) problems.push(`坏 JSON 期间 merge 修复后留下跨族方向：${JSON.stringify({ id: row.id, family: row.family, cross })}`)
    }
    const leaked = leftovers(dir)
    if (leaked.length > 0) problems.push(`坏 JSON merge 用例残留：${JSON.stringify(leaked)}`)
  }

  assert.deepEqual(problems, [], `坏 JSON 期间 rename/merge 静默丢方向迁移：${problems.join('；')}`)
})

/* ================================================================== */
/* 3. 不可见字符族名 fuzz                                               */
/* ================================================================== */

// 候选池覆盖 Cf（零宽/双向控制/词连接符/BOM/软连字符）与 M（组合重音/变体选择符/
// 各类文字的组合标记）。抽样时只取 NFKC 后仍保留为 Cf/M 的码点——被 NFKC 变成可见
// 字符的码点不属于「隐形同名族」；纯 Cf 由实现归一前拒，纯 M 归一后拒。
const INVISIBLE_POOL = [
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff,
  0x00ad, 0x061c, 0x180e, 0xfff9, 0xfffa,
  0x0300, 0x0301, 0x0308, 0x030a, 0x0313, 0x0327, 0x0334, 0x0345, 0x0483, 0x0484,
  0x0591, 0x05b0, 0x0610, 0x064b, 0x0651, 0x0670, 0x06d6, 0x0711, 0x0730, 0x07a6,
  0x0900, 0x093c, 0x094d, 0x0951, 0x09bc, 0x0a3c, 0x0b3c, 0x0cbc, 0x0dca, 0x0e31,
  0x0eb1, 0x0f71, 0x0f72, 0x0f74, 0x102b, 0x1032, 0x1056, 0x1712, 0x1732, 0x1752,
  0x1772, 0x17b6, 0x17cd, 0x180b, 0x180c, 0x180d, 0x18a9, 0x1920, 0x1932, 0x1a17,
  0x1b00, 0x1b34, 0x1b6b, 0x1c24, 0x1cd0, 0x1dc0, 0x20d0, 0x20d1, 0x20e1, 0x20f0,
  0x2cef, 0x2d7f, 0x302a, 0x3099, 0x309a, 0xa66f, 0xa674, 0xa69e, 0xa6f0, 0xfe00,
  0xfe0f, 0xfe20, 0xfe21, 0x1d165, 0x1d167, 0x1d16e, 0x1d17b, 0x1d185, 0x1d1aa, 0x1d242,
]

function sampleInvisible(count = 30) {
  const cfRe = /\p{Cf}/u
  const mRe = /\p{M}/u
  const selected = []
  for (const cp of INVISIBLE_POOL) {
    const ch = String.fromCodePoint(cp)
    const isCf = cfRe.test(ch)
    const isM = mRe.test(ch)
    if (!isCf && !isM) continue
    const normalized = `写断言${ch}`.normalize('NFKC')
    if (!cfRe.test(normalized) && !mRe.test(normalized)) continue
    selected.push({ cp, ch })
    if (selected.length >= count) break
  }
  return selected
}

await check('3a 30 个 Cf/M 码点拼进可见族名：validateFamilyName 全拒；纯组合=空族名', () => {
  const sampled = sampleInvisible(30)
  assert.equal(sampled.length, 30, `不可见码点样本不足 30 个（实际 ${sampled.length}）`)
  const problems = []
  for (const { cp, ch } of sampled) {
    const candidate = `写断言${ch}`
    const out = attempt(() => validateFamilyName(candidate))
    if (out.ok) problems.push(`validateFamilyName 接受了含 U+${cp.toString(16).toUpperCase()} 的族名：${JSON.stringify(out.value)}`)
  }
  const pure = ['\u0301\u0308', '\u200b\u200d', '\ufe0f', '\u20d0\u20d1']
  for (const candidate of pure) {
    const out = attempt(() => validateFamilyName(candidate))
    if (out.ok) problems.push(`validateFamilyName 接受了纯组合/不可见族名 ${JSON.stringify(candidate)} -> ${JSON.stringify(out.value)}`)
    else if (!/空/u.test(String(out.error || ''))) problems.push(`纯组合/不可见族名拒收原因不是「空」：${JSON.stringify(candidate)} -> ${out.error}`)
  }
  const dirty = validatedDirty(sampled)
  if (dirty.length > 0) problems.push(`样本本身含未归一掉的不可见码点（夹具问题）：${JSON.stringify(dirty)}`)
  assert.deepEqual(problems, [], `不可见字符族名未被全拒：${problems.join('；')}`)
})

function validatedDirty(sampled) {
  // 二次确认样本确实是「隐藏」的：NFKC 后仍含 Cf/M，否则不算隐形同名族。
  const bad = []
  for (const { cp, ch } of sampled) {
    const normalized = `写断言${ch}`.normalize('NFKC')
    if (!/[\p{Cf}\p{M}]/u.test(normalized)) bad.push(cp)
  }
  return bad
}

await check('3b 不可见族名端到端：record/object/create/rename/assign/label 都不落隐形族名', () => {
  const dir = newDir('invisible-e2e')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '隐形族端到端铺底', action: '按宿主契约写断言并跑绿 隐形铺底', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `铺底记录被拒：${JSON.stringify(seed.value)}`)
  const problems = []
  const sampled = sampleInvisible(6)
  for (let index = 0; index < sampled.length; index += 1) {
    const candidate = `写断言${sampled[index].ch}`
    const created = call('engram_family', { action: 'create', family: candidate })
    if (created.ok) problems.push(`engram_family create 接受隐形族名 U+${sampled[index].cp.toString(16)}：${JSON.stringify(created.value)}`)
    const renamed = call('engram_family', { action: 'rename', family: '写断言', newName: candidate })
    if (renamed.ok) problems.push(`engram_family rename 接受隐形目标族名 U+${sampled[index].cp.toString(16)}：${JSON.stringify(renamed.value)}`)
    const assigned = call('engram_family', { action: 'assign', ids: [seed.value.id], family: candidate })
    if (assigned.ok) problems.push(`engram_family assign 接受隐形目标族名 U+${sampled[index].cp.toString(16)}：${JSON.stringify(assigned.value)}`)
    const labeled = call('engram_type', { action: 'label', id: seed.value.id, labels: `隐形方向${index}`, facet: 'direction', family: candidate })
    if (labeled.ok) problems.push(`engram_type label 接受隐形归属族 U+${sampled[index].cp.toString(16)}：${JSON.stringify(labeled.value)}`)
    const obj = call('engram_object', { action: 'create', object: `隐形对象${index}`, chain: [{ family: candidate }] })
    if (obj.ok) problems.push(`engram_object 接受隐形族名 U+${sampled[index].cp.toString(16)}：${JSON.stringify(obj.value)}`)
    const rec = call('engram_record', { intent: `隐形记录${index}`, action: `按宿主契约写断言并跑绿 隐形${index}`, outcome: 'success', family: candidate })
    if (rec.ok && rec.value.skipped !== true) problems.push(`engram_record 接受隐形族名 U+${sampled[index].cp.toString(16)}：${JSON.stringify(rec.value)}`)
  }
  reloadWordlist(dir)
  const spellings = [
    ...rowsOf(dir).map((row) => row.family),
    ...directionEntriesOf(dir).map((item) => item.family),
    ...readFamilyRegistry(dir).map((entry) => entry.name),
    ...readCreatedFamilies(dir),
  ]
  for (const name of spellings) {
    if (!isCleanFamilyName(name)) problems.push(`现场落了隐形/不干净族名：${JSON.stringify(name)}（码点 ${dirtyCodepoints(name).join(',')}）`)
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`隐形族端到端残留：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `不可见族名从某个入口漏进库：${problems.join('；')}`)
})

/* ================================================================== */
/* 4. 回执体量 fuzz                                                     */
/* ================================================================== */

const BIG = 100000
const HAN_BIG = '写'.repeat(BIG)
const EMOJI_BIG = '😀'.repeat(BIG / 2) // 10 万码元
const HAN_LABEL = '标'.repeat(BIG)
const EMOJI_LABEL = `x${'😀'.repeat(BIG / 2 - 1)}`

function inspectReceipt(label, out, problems) {
  const size = receiptSize(out)
  if (!Number.isFinite(size)) problems.push(`${label} 回执无法序列化（可能含循环/异常值）`)
  else if (size >= 2048) problems.push(`${label} 回执 ${size} 字符（要求 <2048）`)
  for (const text of receiptStrings(out)) {
    const index = loneSurrogateIndex(text)
    if (index >= 0) problems.push(`${label} 回执在第 ${index} 个码元处劈开代理对（emoji 被截半）：${JSON.stringify(text.slice(Math.max(0, index - 8), index + 8))}`)
  }
}

await check('4a 1/4/8/16 条 10 万字符标签：record/label 回执 <2KB、不劈 emoji、不崩', () => {
  const dir = newDir('receipt-labels')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '回执 fuzz 铺底', action: '按宿主契约写断言并跑绿 回执铺底', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `铺底记录被拒：${JSON.stringify(seed.value)}`)
  const problems = []
  for (const count of [1, 4, 8, 16]) {
    for (const [kind, text] of [['HAN', HAN_LABEL], ['EMOJI', EMOJI_LABEL]]) {
      const labels = Array.from({ length: count }, (_, index) => `${text}${index}`)
      const out = call('engram_record', {
        intent: `回执 fuzz ${kind} ${count}`,
        action: `按宿主契约写断言并跑绿 回执${kind}${count}`,
        outcome: 'success',
        family: '写断言',
        labels,
      })
      inspectReceipt(`engram_record labels=${count}x100k(${kind})`, out, problems)
      if (!out.ok) problems.push(`engram_record 因 ${count} 条超长标签整条抛错（标签问题应只进 tagWarning）：${out.error}`)
      const typeOut = call('engram_type', { action: 'label', id: seed.value.id, labels, facet: 'action' })
      inspectReceipt(`engram_type label labels=${count}x100k(${kind})`, typeOut, problems)
    }
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`回执标签 fuzz 残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `超长标签把回执撑爆或劈 emoji：${problems.join('；')}`)
})

await check('4b 10 万字符 object/steps/note/intent/artifacts：各接口回执 <2KB、不劈 emoji、不崩', () => {
  const dir = newDir('receipt-fields')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '字段 fuzz 铺底', action: '按宿主契约写断言并跑绿 字段铺底', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  const labeled = call('engram_type', { action: 'label', id: seed.value.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  assert.equal(labeled.ok, true, `字段 fuzz 方向登记失败：${labeled.error}`)
  const baseObj = call('engram_object', { action: 'create', object: '大字段基座', chain: [{ family: '写断言' }] })
  assert.equal(baseObj.ok, true, `字段 fuzz 基座对象创建失败：${baseObj.error}`)

  const cases = []
  const push = (label, fn) => cases.push([label, fn])
  push('record intent=100k HAN', () => call('engram_record', { intent: HAN_BIG, action: '按宿主契约写断言并跑绿 大意图', outcome: 'success', family: '写断言' }))
  push('record intent=100k EMOJI', () => call('engram_record', { intent: EMOJI_BIG, action: '按宿主契约写断言并跑绿 大意图2', outcome: 'success', family: '写断言' }))
  push('record artifacts=16x100k HAN', () => call('engram_record', { intent: '大路径', action: '按宿主契约写断言并跑绿 大路径', outcome: 'success', family: '写断言', artifacts: Array.from({ length: 16 }, (_, index) => `${HAN_BIG}${index}`) }))
  push('record artifacts=16x100k EMOJI', () => call('engram_record', { intent: '大路径2', action: '按宿主契约写断言并跑绿 大路径2', outcome: 'success', family: '写断言', artifacts: Array.from({ length: 16 }, (_, index) => `${EMOJI_BIG}${index}`) }))
  push('object object=100k HAN', () => call('engram_object', { action: 'create', object: HAN_BIG, chain: [{ family: '写断言' }] }))
  push('object object=100k EMOJI', () => call('engram_object', { action: 'create', object: EMOJI_BIG, chain: [{ family: '写断言' }] }))
  push('object note=100k HAN', () => call('engram_object', { action: 'create', object: '大note对象', note: HAN_BIG, chain: [{ family: '写断言', note: HAN_BIG }] }))
  push('object note=100k EMOJI', () => call('engram_object', { action: 'create', object: '大note对象2', note: EMOJI_BIG, chain: [{ family: '写断言', note: EMOJI_BIG }] }))
  push('object steps=16x100k note HAN', () => call('engram_object', { action: 'create', object: '大steps对象', chain: Array.from({ length: 16 }, (_, index) => ({ family: '写断言', note: `${HAN_BIG}${index}` })) }))
  push('object steps=16x100k note EMOJI', () => call('engram_object', { action: 'create', object: '大steps对象2', chain: Array.from({ length: 16 }, (_, index) => ({ family: '写断言', note: `${EMOJI_BIG}${index}` })) }))
  push('object steps=16x direction+100k note', () => call('engram_object', { action: 'create', object: '大steps方向对象', chain: Array.from({ length: 16 }, (_, index) => ({ family: '写断言', direction: '契约断言', note: `${HAN_BIG}${index}` })) }))
  push('object append object=100k HAN', () => call('engram_object', { action: 'append', object: HAN_BIG, chain: [{ family: '写断言' }] }))
  push('object append object=100k EMOJI', () => call('engram_object', { action: 'append', object: EMOJI_BIG, chain: [{ family: '写断言' }] }))
  push('object append steps=16x100k note', () => call('engram_object', { action: 'append', object: '大字段基座', chain: Array.from({ length: 16 }, (_, index) => ({ family: '写断言', note: `${HAN_BIG}${index}` })) }))
  push('object branch steps=16x100k note', () => {
    const failed = call('engram_object', { action: 'append', object: '大字段基座', chain: [{ family: '写断言', note: '先失败一步', outcome: 'failed' }] })
    if (!failed.ok) return failed
    return call('engram_object', {
      action: 'branch',
      object: '大字段基座',
      chainIndex: 2,
      stepPath: [1],
      when: '环境报错 EPERM',
      steps: Array.from({ length: 16 }, (_, index) => ({ family: '写断言', note: `${HAN_BIG}${index}` })),
    })
  })
  push('family merge names=16x100k HAN', () => call('engram_family', { action: 'merge', names: Array.from({ length: 16 }, (_, index) => `${HAN_BIG}${index}`), newName: '合并目标' }))
  push('family merge names=16x100k EMOJI', () => call('engram_family', { action: 'merge', names: Array.from({ length: 16 }, (_, index) => `${EMOJI_BIG}${index}`), newName: '合并目标2' }))
  push('family rename newName=100k HAN', () => call('engram_family', { action: 'rename', family: '写断言', newName: HAN_BIG }))
  push('family rename newName=100k EMOJI', () => call('engram_family', { action: 'rename', family: '写断言', newName: EMOJI_BIG }))
  push('family create family=100k HAN', () => call('engram_family', { action: 'create', family: HAN_BIG }))
  push('family assign family=100k HAN', () => call('engram_family', { action: 'assign', ids: [seed.value.id], family: HAN_BIG }))
  push('type label family=100k HAN', () => call('engram_type', { action: 'label', id: seed.value.id, labels: '新方向F', facet: 'direction', family: HAN_BIG }))
  push('type label labels=16x100k HAN', () => call('engram_type', { action: 'label', id: seed.value.id, labels: Array.from({ length: 16 }, (_, index) => `${HAN_BIG}${index}`), facet: 'action' }))

  const problems = []
  for (const [label, fn] of cases) {
    const out = fn()
    inspectReceipt(label, out, problems)
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`字段 fuzz 残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `10 万字符字段使回执超限/劈 emoji/崩溃：${problems.join('；')}`)
})

/* ================================================================== */
/* 5. 迁移幂等                                                         */
/* ================================================================== */

await check('5a rename A→B 两次：幂等，方向不重复、不漂移、无幽灵族', () => {
  const dir = newDir('idem-rename')
  const call = makeTools(dir)
  const rowA = call('engram_record', { intent: '幂等改名铺底 A', action: '按宿主契约写断言并跑绿 幂等A', outcome: 'success', family: '写断言' })
  const rowB = call('engram_record', { intent: '幂等改名铺底 B', action: '按宿主契约写断言并跑绿 幂等B', outcome: 'success', family: '写断言' })
  assert.equal(rowA.ok && rowB.ok, true, `幂等改名铺底失败：${rowA.error || rowB.error}`)
  const labA = call('engram_type', { action: 'label', id: rowA.value.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  const labB = call('engram_type', { action: 'label', id: rowB.value.id, labels: '回归断言', facet: 'direction', family: '写断言' })
  assert.equal(labA.ok && labB.ok, true, `幂等改名方向登记失败：${labA.error || labB.error}`)

  const first = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' })
  assert.equal(first.ok, true, `第一次 rename 抛错：${first.error}`)
  assert.equal(first.value.target, '写断言新', `第一次 rename 目标不对：${JSON.stringify(first.value)}`)
  reloadWordlist(dir)
  const idsAfterFirst = readFamilyRegistry(dir).filter((entry) => entry.name === '写断言新').map((entry) => entry.id)

  const second = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' })
  assert.equal(second.ok, true, `第二次 rename（幂等调用）抛错：${second.error}`)
  const problems = []
  if (second.value.changed !== 0) problems.push(`第二次 rename 应为空操作（changed=0），实际 ${JSON.stringify(second.value)}`)

  reloadWordlist(dir)
  const rows = rowsOf(dir)
  if (rows.length !== 2) problems.push(`rename 两次后行数应为 2，实际 ${rows.length}`)
  for (const row of rows) {
    if (row.family !== '写断言新') problems.push(`行 ${row.id} 的族不是 写断言新：${JSON.stringify(row.family)}`)
    const cross = crossFamilyDirections(row)
    if (cross.length > 0) problems.push(`行 ${row.id} 有跨族方向：${JSON.stringify(cross)}`)
  }
  const entries = directionEntriesOf(dir)
  if (entries.length !== 2) problems.push(`方向应恰好 2 条，实际 ${entries.length}：${JSON.stringify(entries)}`)
  for (const item of entries) {
    if (normalizeFamilyName(item.family) !== '写断言新') problems.push(`方向 ${item.name} 归属漂移：${JSON.stringify(item.family)}`)
  }
  if (directionsOfFamily('写断言').length > 0) problems.push(`旧族仍持有方向：${JSON.stringify(directionsOfFamily('写断言'))}`)
  if (directionsOfFamily('写断言新').length !== 2) problems.push(`新族下方向数应为 2，实际 ${JSON.stringify(directionsOfFamily('写断言新'))}`)
  const registry = readFamilyRegistry(dir)
  const idsAfterSecond = registry.filter((entry) => entry.name === '写断言新').map((entry) => entry.id)
  if (idsAfterFirst.length !== 1 || idsAfterSecond.length !== 1 || idsAfterFirst[0] !== idsAfterSecond[0]) {
    problems.push(`rename 两次的稳定 id 漂移了：第一次 ${JSON.stringify(idsAfterFirst)}，第二次 ${JSON.stringify(idsAfterSecond)}`)
  }
  if (registry.some((entry) => entry.name === '写断言')) problems.push(`families.json 仍留旧族 写断言：${JSON.stringify(registry.map((entry) => entry.name))}`)
  const created = readCreatedFamilies(dir)
  if (created.includes('写断言')) problems.push(`空族登记表仍留旧族 写断言：${JSON.stringify(created)}`)
  if (!created.includes('写断言新')) problems.push(`空族登记表缺 写断言新：${JSON.stringify(created)}`)
  const raw = readJsonStrict(wordlistFileOf(dir))
  if (!raw.ok) problems.push(`rename 两次后词表不是合法 JSON：${raw.error}`)
  else {
    const tags = Array.isArray(raw.value && raw.value.tags) ? raw.value.tags : []
    const dups = duplicateNames(tags)
    if (dups.length > 0) problems.push(`词表方向重复：${JSON.stringify(dups)}`)
    for (const tag of tags) {
      if (normalizeFamilyName(tag.family) !== '写断言新') problems.push(`词表方向 ${tag.name} 归属漂移：${JSON.stringify(tag.family)}`)
    }
  }
  const listed = call('engram_family', { action: 'list' })
  if (!listed.ok) problems.push(`rename 两次后 engram_family list 抛错：${listed.error}`)
  else if ((listed.value.families || []).some((item) => item.family === '写断言')) problems.push(`list 仍列旧族 写断言：${JSON.stringify(listed.value.families)}`)
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`rename 两次后残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `rename 幂等/迁移不干净：${problems.join('；')}`)
})

await check('5b merge B→C 后再 rename C→D：方向只迁一次、不漂移，对象步引用解析到最终族', () => {
  const dir = newDir('idem-merge')
  const call = makeTools(dir)
  const rowA = call('engram_record', { intent: '迁移链铺底 A', action: '按宿主契约写断言并跑绿 迁移链A', outcome: 'success', family: '写断言' })
  const rowB = call('engram_record', { intent: '迁移链铺底 B', action: '按宿主契约写断言并跑绿 迁移链B', outcome: 'success', family: '写断言' })
  assert.equal(rowA.ok && rowB.ok, true, `迁移链铺底失败：${rowA.error || rowB.error}`)
  const labA = call('engram_type', { action: 'label', id: rowA.value.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  const labB = call('engram_type', { action: 'label', id: rowB.value.id, labels: '回归断言', facet: 'direction', family: '写断言' })
  assert.equal(labA.ok && labB.ok, true, `迁移链方向登记失败：${labA.error || labB.error}`)
  const obj = call('engram_object', { action: 'create', object: '迁移链对象', chain: [{ family: '写断言', direction: '契约断言' }] })
  assert.equal(obj.ok, true, `迁移链对象创建失败：${obj.error}`)

  const rename1 = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' })
  assert.equal(rename1.ok, true, `迁移链 rename1 抛错：${rename1.error}`)
  const merge = call('engram_family', { action: 'merge', names: ['写断言新'], newName: '合并族' })
  assert.equal(merge.ok, true, `迁移链 merge 抛错：${merge.error}`)
  const rename2 = call('engram_family', { action: 'rename', family: '合并族', newName: '最终族' })
  assert.equal(rename2.ok, true, `迁移链 rename2 抛错：${rename2.error}`)

  reloadWordlist(dir)
  const problems = []
  const rows = rowsOf(dir)
  if (rows.length !== 2) problems.push(`迁移链后行数应为 2，实际 ${rows.length}`)
  for (const row of rows) {
    if (row.family !== '最终族') problems.push(`行 ${row.id} 的族不是 最终族：${JSON.stringify(row.family)}`)
    const cross = crossFamilyDirections(row)
    if (cross.length > 0) problems.push(`行 ${row.id} 有跨族方向：${JSON.stringify(cross)}`)
  }
  const entries = directionEntriesOf(dir)
  if (entries.length !== 2) problems.push(`迁移链后方向应恰好 2 条，实际 ${entries.length}：${JSON.stringify(entries)}`)
  for (const item of entries) {
    if (normalizeFamilyName(item.family) !== '最终族') problems.push(`方向 ${item.name} 归属漂移：${JSON.stringify(item.family)}`)
  }
  for (const oldName of ['写断言', '写断言新', '合并族']) {
    if (directionsOfFamily(oldName).length > 0) problems.push(`旧族 ${oldName} 仍持有方向：${JSON.stringify(directionsOfFamily(oldName))}`)
  }
  if (directionsOfFamily('最终族').length !== 2) problems.push(`最终族下方向数应为 2，实际 ${JSON.stringify(directionsOfFamily('最终族'))}`)

  const registry = readFamilyRegistry(dir)
  const names = registry.map((entry) => entry.name)
  for (const oldName of ['写断言', '写断言新', '合并族']) {
    if (names.includes(oldName)) problems.push(`families.json 仍留旧族 ${oldName}：${JSON.stringify(names)}`)
  }
  if (!names.includes('最终族')) problems.push(`families.json 缺最终族：${JSON.stringify(names)}`)
  if (names.filter((name) => name === '最终族').length !== 1) problems.push(`families.json 最终族重复：${JSON.stringify(names)}`)
  const created = readCreatedFamilies(dir)
  for (const oldName of ['写断言', '写断言新', '合并族']) {
    if (created.includes(oldName)) problems.push(`空族登记表仍留旧族 ${oldName}：${JSON.stringify(created)}`)
  }

  const shown = call('engram_object', { action: 'show', object: '迁移链对象' })
  if (!shown.ok) problems.push(`迁移链对象读回失败：${shown.error}`)
  else {
    const step = shown.value.chains[0].steps[0]
    if (step.family !== '最终族') problems.push(`对象步族名未解析到最终族：${JSON.stringify(step)}`)
    if (step.direction !== '契约断言') problems.push(`对象步方向被漂移：${JSON.stringify(step)}`)
  }
  const raw = readJsonStrict(wordlistFileOf(dir))
  if (!raw.ok) problems.push(`迁移链后词表不是合法 JSON：${raw.error}`)
  else {
    const tags = Array.isArray(raw.value && raw.value.tags) ? raw.value.tags : []
    const dups = duplicateNames(tags)
    if (dups.length > 0) problems.push(`迁移链后词表方向重复：${JSON.stringify(dups)}`)
    for (const tag of tags) {
      if (normalizeFamilyName(tag.family) !== '最终族') problems.push(`词表方向 ${tag.name} 归属漂移：${JSON.stringify(tag.family)}`)
    }
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`迁移链后残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `merge/rename 迁移不幂等或方向漂移：${problems.join('；')}`)
})

/* ================================================================== */
/* 6. 族名大小写/空格混用                                                */
/* ================================================================== */

await check('6a 行/词表/注册表/空族登记混用大小写与空格：落盘最终只有规范名一种', () => {
  const dir = newDir('canonical-spelling')
  const call = makeTools(dir)
  const rec = call('engram_record', { intent: '规范名混用铺底', action: '按宿主契约写断言并跑绿 规范名', outcome: 'success', family: 'GIT   PUSH' })
  assert.equal(rec.ok, true, `混用写法记录抛错：${rec.error}`)
  assert.notEqual(rec.value.skipped, true, `混用写法记录被拒：${JSON.stringify(rec.value)}`)
  const labeled = call('engram_type', { action: 'label', id: rec.value.id, labels: '契约推送', facet: 'direction', family: 'Git  Push' })
  assert.equal(labeled.ok, true, `混用写法方向登记失败：${labeled.error}`)
  const obj = call('engram_object', { action: 'create', object: '混用写法对象', chain: [{ family: 'git  push', direction: '契约推送' }] })
  assert.equal(obj.ok, true, `混用写法对象创建失败：${obj.error}`)
  const created = call('engram_family', { action: 'create', family: '  NPM   TEST  ' })
  assert.equal(created.ok, true, `混用写法空族登记失败：${created.error}`)

  reloadWordlist(dir)
  const problems = []
  const row = rowOf(dir, rec.value.id)
  if (!row) problems.push('混用写法记录在库里找不到')
  else if (row.family !== 'git 推送') problems.push(`行族未归一成 git 推送：${JSON.stringify(row.family)}`)
  const entries = directionEntriesOf(dir)
  const entry = entries.find((item) => item.name === '契约推送')
  if (!entry) problems.push(`方向 契约推送 未登记：${JSON.stringify(entries)}`)
  else if (entry.family !== 'git 推送') problems.push(`方向归属族未归一：${JSON.stringify(entry.family)}`)
  if (!directionsOfFamily('git push').includes('契约推送')) problems.push(`directionsOfFamily 不接受别名写法：${JSON.stringify(directionsOfFamily('git push'))}`)
  const checkDir = validateDirectionForFamily('契约推送', 'GIT PUSH')
  if (checkDir.ok !== true) problems.push(`validateDirectionForFamily 不接受大小写/空格写法：${JSON.stringify(checkDir)}`)
  const shown = call('engram_object', { action: 'show', object: '混用写法对象' })
  if (!shown.ok) problems.push(`混用写法对象读回失败：${shown.error}`)
  else if (shown.value.chains[0].steps[0].family !== 'git 推送') problems.push(`对象步族名未归一：${JSON.stringify(shown.value.chains[0].steps[0])}`)

  const registry = readFamilyRegistry(dir)
  const registryNames = registry.map((item) => item.name)
  if (!registryNames.includes('git 推送')) problems.push(`families.json 缺 git 推送：${JSON.stringify(registryNames)}`)
  if (!registryNames.includes('跑测试')) problems.push(`families.json 缺 跑测试（NPM TEST 应归一）：${JSON.stringify(registryNames)}`)
  const createdNames = readCreatedFamilies(dir)
  if (!createdNames.includes('跑测试')) problems.push(`空族登记表缺 跑测试：${JSON.stringify(createdNames)}`)
  if (createdNames.includes('NPM TEST') || createdNames.includes('npm test')) problems.push(`空族登记表留了非规范名：${JSON.stringify(createdNames)}`)

  const listed = call('engram_family', { action: 'list' })
  if (!listed.ok) problems.push(`engram_family list 抛错：${listed.error}`)
  else {
    const names = (listed.value.families || []).map((item) => item.family)
    if (!names.includes('git 推送')) problems.push(`list 缺 git 推送：${JSON.stringify(names)}`)
    if (!names.includes('跑测试')) problems.push(`list 缺 跑测试：${JSON.stringify(names)}`)
    for (const name of names) {
      if (name !== normalizeFamilyName(name)) problems.push(`list 出现非规范族名：${JSON.stringify(name)}`)
    }
  }

  // 直接扫原始文件：不能只在读的时候 normalize，落盘就得是规范名。
  const rawWordlist = readJsonStrict(wordlistFileOf(dir))
  if (!rawWordlist.ok) problems.push(`词表不是合法 JSON：${rawWordlist.error}`)
  else {
    const tags = Array.isArray(rawWordlist.value && rawWordlist.value.tags) ? rawWordlist.value.tags : []
    for (const tag of tags) {
      if (tag.facet !== 'direction') continue
      if (tag.family !== normalizeFamilyName(tag.family)) problems.push(`词表落盘方向归属非规范名：${JSON.stringify(tag.family)}`)
      if (tag.family !== 'git 推送') problems.push(`词表落盘方向归属不是 git 推送：${JSON.stringify(tag.family)}`)
    }
    const dups = duplicateNames(tags)
    if (dups.length > 0) problems.push(`词表出现重名方向：${JSON.stringify(dups)}`)
  }
  const rawRegistry = readJsonStrict(registryFileOf(dir))
  if (!rawRegistry.ok) problems.push(`families.json 不是合法 JSON：${rawRegistry.error}`)
  else {
    const families = Array.isArray(rawRegistry.value && rawRegistry.value.families) ? rawRegistry.value.families : []
    for (const family of families) {
      if (family.name !== normalizeFamilyName(family.name)) problems.push(`families.json 落盘非规范族名：${JSON.stringify(family.name)}`)
    }
    const dups = duplicateNames(families.map((family) => ({ name: family.name })))
    if (dups.length > 0) problems.push(`families.json 出现重名族：${JSON.stringify(dups)}`)
  }
  const rawCreated = readJsonStrict(createdFamiliesFileOf(dir))
  if (!rawCreated.ok) problems.push(`_created-families.json 不是合法 JSON：${rawCreated.error}`)
  else {
    const names = Array.isArray(rawCreated.value && rawCreated.value.created) ? rawCreated.value.created : []
    for (const name of names) {
      if (name !== normalizeFamilyName(name)) problems.push(`空族登记落盘非规范名：${JSON.stringify(name)}`)
    }
    if (duplicateNames(names.map((name) => ({ name }))).length > 0) problems.push(`空族登记出现重名：${JSON.stringify(names)}`)
  }

  // 所有能读到族名的地方，都不允许残留非规范写法。
  const spellings = [
    ...rowsOf(dir).map((item) => item.family),
    ...directionEntriesOf(dir).map((item) => item.family),
    ...readFamilyRegistry(dir).map((item) => item.name),
    ...readCreatedFamilies(dir),
  ]
  for (const name of spellings) {
    if (name !== normalizeFamilyName(name)) problems.push(`现场残留非规范族名：${JSON.stringify(name)}（规范应为 ${JSON.stringify(normalizeFamilyName(name))}）`)
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`规范名用例残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `族名大小写/空格混用后未收敛到规范名：${problems.join('；')}`)
})

/* ================================================================== */
/* 收尾                                                                */
/* ================================================================== */

for (const dir of temps) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清不掉不影响判定 */ }
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failures.length > 0) {
  console.log('失败用例：')
  for (const failure of failures) console.log(`  - ${failure.name}`)
}
process.exit(failed === 0 ? 0 : 1)
