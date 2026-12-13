/**
 * 0.38 第 6 轮 · R6 代码健壮性对抗（第 6 轮新角度）
 *
 * 对抗清单：
 *  1. 指纹/缓存 fuzz：连续 20 次外部改写词表（同 mtime / 删了重建 / 坏 JSON 再修），
 *     每次 ensureTagOverrides 的返回与 directionFamilyOf 都要和磁盘一致。
 *  2. flat 全量写 fuzz：10 族 × 不同 typeId、部分族 0 行、部分族含未分族；全量写后
 *     根 library/_index.json 的 families/total/unfiled 与 manifest + 分片逐字段一致，
 *     无残留 .tmp/.bak。
 *  3. 不可见字符 fuzz：\p{Cf}/\p{Default_Ignorable_Code_Point}/\p{M}/U+2800 各抽 10 个码点
 *     拼进族名，六入口（family create/rename/assign、object create、record、type label）全拒，
 *     文案归一到「空 / 含不可见」两类；合法拉丁组合 e+U+0301 放行。
 *  4. 并发：两子进程同时 rename 同族 / 同时 saveTagOverride 不同方向；最终词表合法 JSON、
 *     无交叉半写、方向归属自洽。
 *  5. 回执 fuzz：10 万字符的 family/object/intent/note/labels/steps/artifacts 打到
 *     record/object/label/recall/rename，回执 <2KB、不崩、不劈 emoji。
 *  6. 迁移幂等：rename A→B 两次、merge B→C 再 rename C→D；方向不重复、不漂移、旧族不复活。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（mkdtempSync），绝不碰真实库
 *    C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败消息可直接当缺陷复现记录；
 *  - 断言的是任务书要求的**期望行为**（拒收/降级/现场干净），实现修好后用例转绿。
 *
 * Run: node kernel/tests/iter-038-r6-r6.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { buildTools, ensureDefaultTypes, readStore } from '../core.js'
import { readFamilyRegistry } from '../family-registry.js'
import { readCreatedFamilies } from '../family-tools.js'
import {
  directionFamilyOf,
  directionsOfFamily,
  ensureTagOverrides,
  readTagOverrides,
  resetTagOverridesForTests,
  saveTagOverride,
} from '../tag-registry.js'
import { normalizeFamilyName } from '../family-name.js'
import {
  FLAT_LAYOUT,
  LIBRARY_DIR,
  UNFILED_FAMILY,
  contentHash,
  familyOf,
  readManifestFile,
  writeFamilyShards,
} from '../shard-store.js'

const RUN = 'node kernel/tests/iter-038-r6-r6.test.mjs'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const CORE_FILE = path.resolve(TESTS_DIR, '..', 'core.js')
const TAG_FILE = path.resolve(TESTS_DIR, '..', 'tag-registry.js')
const WORDLIST_FILE = 'tag-registry.json'
const MANIFEST_FILE = 'manifest.json'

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
  const dir = mkTemp(`engram-038-r6-${tag}-`)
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

function readJsonStrict(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')), error: '' }
  } catch (error) {
    return { ok: false, value: null, error: String((error && error.message) || error) }
  }
}

function rowsOf(dir) {
  return readStore(dir).experiences
}

function wordlistFileOf(dir) {
  return path.join(dir, WORDLIST_FILE)
}

/** 重新从磁盘加载词表（模拟长驻进程发现别的进程改过词表）。 */
function reloadWordlist(dir) {
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
}

/** 目录里所有路径（文件与目录），用于查残留 .tmp/.bak/.lock。 */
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
    return name.includes('.tmp') || name.endsWith('.tmp')
      || name.includes('.bak') || name.endsWith('.bak')
      || name.endsWith('.lock')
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

function duplicateNames(items) {
  const seen = new Set()
  const dups = []
  for (const item of items) {
    const value = String(item === undefined || item === null ? '' : (item.name === undefined ? item : item.name)).toLowerCase()
    if (seen.has(value)) dups.push(value)
    seen.add(value)
  }
  return dups
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* ================================================================== */
/* 1. 指纹 / 缓存 fuzz                                                 */
/* ================================================================== */

function signatureOf(raw) {
  return `${raw.length}:${createHash('sha1').update(raw).digest('hex')}`
}

function readRaw(file) {
  try { return fs.readFileSync(file, 'utf8') } catch { return '' }
}

/** 从磁盘词表读方向归属；文件不存在/坏 JSON 返回空 Map（磁盘语义 = 没有可用词表）。 */
function diskDirections(file) {
  const map = new Map()
  let parsed = null
  try { parsed = JSON.parse(readRaw(file)) } catch { return map }
  const tags = Array.isArray(parsed) ? parsed : (Array.isArray(parsed && parsed.tags) ? parsed.tags : [])
  for (const item of tags) {
    if (item === null || typeof item !== 'object') continue
    if (item.facet !== 'direction') continue
    const name = String(item.name || '').trim()
    if (name === '') continue
    map.set(name, String(item.family || ''))
  }
  return map
}

await check('1 指纹/缓存 fuzz：20 次外部改写（同 mtime/删建/坏 JSON 修复）后 ensureTagOverrides 与 directionFamilyOf 都跟磁盘一致', () => {
  const dir = newDir('cache-fuzz')
  const file = wordlistFileOf(dir)
  const directionNames = ['契约断言', '回归断言']
  const familyPool = ['写断言', '跑测试', '改代码']
  const SAME_MTIME = 1700010000

  const writeValid = (step, mapping) => {
    const tags = []
    for (const name of directionNames) {
      if (mapping[name] === undefined) continue
      tags.push({
        name,
        facet: 'direction',
        family: mapping[name],
        description: `r6 fuzz step ${step}`,
        aliases: [],
        core: false,
      })
    }
    const text = `${JSON.stringify({ version: 1, updatedAt: `2026-11-20T00:00:${String(step).padStart(2, '0')}Z`, tags }, null, 2)}\n`
    fs.writeFileSync(file, text, 'utf8')
    return text
  }
  const writeSameMtime = (step, mapping) => {
    writeValid(step, mapping)
    fs.utimesSync(file, SAME_MTIME, SAME_MTIME)
    assert.equal(fs.statSync(file).mtimeMs, SAME_MTIME * 1000, `测试夹具无法把词表 mtime 钉到整数秒（实际 ${fs.statSync(file).mtimeMs}）`)
  }

  // 20 步：同 mtime、删了重建、坏 JSON、修复；每步内容都不同（description 带步号）。
  const modes = [
    'same', 'rebuild', 'same', 'bad', 'repair', 'delete', 'recreate',
    'same', 'bad', 'repair', 'rebuild', 'same', 'delete', 'recreate',
    'bad', 'repair', 'same', 'same', 'rebuild', 'same',
  ]
  assert.equal(modes.length, 20, '测试夹具应有 20 步')

  const problems = []
  let previousSignature = signatureOf(readRaw(file))
  let validSteps = 0
  let badSteps = 0
  let missingSteps = 0

  for (let step = 0; step < modes.length; step += 1) {
    const mode = modes[step]
    const first = familyPool[step % familyPool.length]
    const second = familyPool[(step + 1) % familyPool.length]
    if (mode === 'same') {
      writeSameMtime(step, { 契约断言: first, 回归断言: second })
      validSteps += 1
    } else if (mode === 'repair') {
      writeValid(step, { 契约断言: first, 回归断言: second })
      validSteps += 1
    } else if (mode === 'rebuild') {
      fs.rmSync(file, { force: true })
      writeValid(step, { 契约断言: first })
      validSteps += 1
    } else if (mode === 'recreate') {
      fs.rmSync(file, { force: true })
      writeValid(step, { 契约断言: first, 回归断言: second })
      fs.utimesSync(file, SAME_MTIME + step, SAME_MTIME + step)
      validSteps += 1
    } else if (mode === 'delete') {
      fs.rmSync(file, { force: true })
      missingSteps += 1
    } else {
      fs.writeFileSync(file, `{ "version": 1, "tags": [ {"name": "契约断言",`, 'utf8')
      badSteps += 1
    }

    const rawNow = readRaw(file)
    const signatureNow = signatureOf(rawNow)
    const expectedReload = signatureNow !== previousSignature
    const reloaded = ensureTagOverrides(dir)
    if (reloaded !== expectedReload) {
      problems.push(`第 ${step} 步（${mode}）ensureTagOverrides 返回 ${reloaded}，期望 ${expectedReload}（磁盘内容相对缓存${expectedReload ? '已变' : '未变'}）`)
    }
    previousSignature = signatureNow

    // 第二次调用必须是缓存命中（内容没再变）。
    const secondCall = ensureTagOverrides(dir)
    if (secondCall !== false) problems.push(`第 ${step} 步（${mode}）连续第二次 ensureTagOverrides 返回 ${secondCall}，期望 false（缓存命中）`)

    const oracle = diskDirections(file)
    for (const name of directionNames) {
      const want = oracle.has(name) ? normalizeFamilyName(oracle.get(name)) : null
      const got = directionFamilyOf(name)
      if (want === null) {
        if (got !== null) problems.push(`第 ${step} 步（${mode}）磁盘没有方向 ${name}，缓存 directionFamilyOf 仍返回 ${JSON.stringify(got)}`)
      } else if (got === null || normalizeFamilyName(got) !== want) {
        problems.push(`第 ${step} 步（${mode}）方向 ${name} 缓存归属 ${JSON.stringify(got)}，磁盘 ${JSON.stringify(want)}`)
      }
    }

    // readTagOverrides 也不能比磁盘多/少。
    const readBack = readTagOverrides(dir)
    const readNames = readBack.filter((item) => item.facet === 'direction').map((item) => item.name)
    if (readNames.length !== oracle.size) {
      problems.push(`第 ${step} 步（${mode}）readTagOverrides 方向数 ${readNames.length}，磁盘 ${oracle.size}`)
    }
  }

  if (validSteps === 0 || badSteps === 0 || missingSteps === 0) {
    problems.push(`测试夹具覆盖不足：valid=${validSteps} bad=${badSteps} missing=${missingSteps}`)
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`词表 fuzz 后残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `20 次外部改写后词表缓存与磁盘不一致：${problems.join('；')}`)
})

/* ================================================================== */
/* 2. flat 全量写 fuzz                                                 */
/* ================================================================== */

function shardFilesOf(dir) {
  let names = []
  try { names = fs.readdirSync(path.join(dir, LIBRARY_DIR)).sort() } catch { names = [] }
  return names.filter((name) => name.toLowerCase().endsWith('.jsonl'))
}

function readShard(file) {
  const text = fs.readFileSync(file, 'utf8')
  const rows = text.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line))
  return { text, rows }
}

function checkFlatLayout(label, dir, store, expectedFamilies, expectedUnfiled) {
  const problems = []
  const indexFile = path.join(dir, LIBRARY_DIR, '_index.json')
  const parsedIndex = readJsonStrict(indexFile)
  if (!parsedIndex.ok) {
    return [`${label} 根 _index.json 不是合法 JSON：${parsedIndex.error}`]
  }
  const index = parsedIndex.value
  const families = Array.isArray(index.families) ? index.families : []
  const files = shardFilesOf(dir)
  const indexByFile = new Map()
  for (const entry of families) {
    if (entry === null || typeof entry !== 'object') { problems.push(`${label} _index.families 含非对象条目：${JSON.stringify(entry)}`); continue }
    const key = path.basename(String(entry.file || ''))
    if (key === '') { problems.push(`${label} _index 条目缺 file：${JSON.stringify(entry)}`); continue }
    if (indexByFile.has(key)) problems.push(`${label} _index 同一文件登记多次：${key}`)
    indexByFile.set(key, entry)
  }
  for (const name of files) {
    if (!indexByFile.has(name)) problems.push(`${label} 分片 ${name} 没登记进根 _index.families`)
  }
  for (const name of indexByFile.keys()) {
    if (!files.includes(name)) problems.push(`${label} _index 登记的 ${name} 在磁盘上不存在`)
  }

  const manifest = readManifestFile(dir)
  if (manifest === null) {
    problems.push(`${label} manifest 读不到`)
    return problems
  }
  if (manifest.layout !== FLAT_LAYOUT) problems.push(`${label} manifest.layout=${JSON.stringify(manifest.layout)}，期望 ${FLAT_LAYOUT}`)
  if (Number(manifest.schema) !== 4) problems.push(`${label} manifest.schema=${JSON.stringify(manifest.schema)}，期望 4`)
  const buckets = Array.isArray(manifest.buckets) ? manifest.buckets : []
  const bucketByFile = new Map()
  for (const bucket of buckets) {
    if (bucket === null || typeof bucket !== 'object') { problems.push(`${label} manifest.buckets 含非对象条目：${JSON.stringify(bucket)}`); continue }
    const key = path.basename(String(bucket.file || ''))
    if (bucketByFile.has(key)) problems.push(`${label} manifest 同一文件登记多次：${key}`)
    bucketByFile.set(key, bucket)
  }
  for (const name of files) {
    if (!bucketByFile.has(name)) problems.push(`${label} 分片 ${name} 没登记进 manifest.buckets`)
  }
  for (const name of bucketByFile.keys()) {
    if (!files.includes(name)) problems.push(`${label} manifest 登记了不存在的分片 ${name}`)
  }

  let indexTotal = Number(index.total)
  let indexUnfiled = Number(index.unfiled)
  let actualTotal = 0
  let actualUnfiled = 0
  let manifestTotal = 0
  const actualFamilyNames = []

  for (const name of files) {
    const file = path.join(dir, LIBRARY_DIR, name)
    const entry = indexByFile.get(name)
    const bucket = bucketByFile.get(name)
    let shard
    try { shard = readShard(file) } catch (error) {
      problems.push(`${label} 分片 ${name} 读不了：${error && error.message ? error.message : error}`)
      continue
    }
    const stat = fs.statSync(file)
    const digest = contentHash(shard.text)
    actualTotal += shard.rows.length
    for (const row of shard.rows) {
      const family = familyOf(row)
      if (family === UNFILED_FAMILY) actualUnfiled += 1
      actualFamilyNames.push(family)
      if (entry !== undefined && family !== entry.family) {
        problems.push(`${label} 分片 ${name} 行 ${row.id} 的族 ${JSON.stringify(family)} 与 _index 声明的 ${JSON.stringify(entry.family)} 不一致`)
      }
    }
    if (entry === undefined) continue
    if (entry.file !== `${LIBRARY_DIR}/${name}` && path.basename(String(entry.file)) !== name) {
      problems.push(`${label} _index 条目 ${name} 的 file 路径不是 ${LIBRARY_DIR}/${name}：${JSON.stringify(entry.file)}`)
    }
    if (Number(entry.count) !== shard.rows.length) problems.push(`${label} ${name} _index.count=${entry.count}，实际行数 ${shard.rows.length}`)
    if (Number(entry.bytes) !== stat.size) problems.push(`${label} ${name} _index.bytes=${entry.bytes}，实际 ${stat.size}`)
    if (String(entry.hash) !== digest) problems.push(`${label} ${name} _index.hash 与文件内容 sha1 不一致`)
    const latest = shard.rows.reduce((latestTs, row) => {
      const ts = String(row.lastSeenAt || row.ts || row.registeredAt || '')
      return ts > latestTs ? ts : latestTs
    }, '')
    if (String(entry.latestTs || '') !== latest) problems.push(`${label} ${name} _index.latestTs=${JSON.stringify(entry.latestTs)}，实际 ${JSON.stringify(latest)}`)
    if (bucket === undefined) continue
    for (const field of ['family', 'count', 'bytes', 'hash', 'latestTs']) {
      const left = field === 'count' || field === 'bytes' ? Number(entry[field]) : String(entry[field] === undefined || entry[field] === null ? '' : entry[field])
      const right = field === 'count' || field === 'bytes' ? Number(bucket[field]) : String(bucket[field] === undefined || bucket[field] === null ? '' : bucket[field])
      if (left !== right) problems.push(`${label} ${name} _index.${field}=${JSON.stringify(entry[field])}，manifest.buckets.${field}=${JSON.stringify(bucket[field])}`)
    }
    if (bucket.typeId === undefined || bucket.typeId === null || String(bucket.typeId) === '') {
      problems.push(`${label} ${name} manifest.bucket 缺 typeId`)
    }
    if (path.basename(String(bucket.file || '')) !== name) problems.push(`${label} ${name} manifest.bucket.file=${JSON.stringify(bucket.file)}`)
    manifestTotal += Number(bucket.count) || 0
  }

  if (indexTotal !== actualTotal) problems.push(`${label} _index.total=${index.total}，实际分片行数 ${actualTotal}`)
  if (indexTotal !== manifestTotal) problems.push(`${label} _index.total=${index.total}，manifest 计数 ${manifestTotal}`)
  if (indexUnfiled !== actualUnfiled) problems.push(`${label} _index.unfiled=${index.unfiled}，实际未分族行数 ${actualUnfiled}`)
  if (actualTotal !== store.experiences.length) problems.push(`${label} 分片总行数 ${actualTotal}，输入 store ${store.experiences.length} 条`)
  if (indexUnfiled !== expectedUnfiled) problems.push(`${label} _index.unfiled=${index.unfiled}，期望 ${expectedUnfiled}`)
  const uniqueIds = new Set(store.experiences.map((row) => String(row.id)))
  if (uniqueIds.size !== store.experiences.length) problems.push(`${label} 输入 store 自身有重复 id`)

  const familySet = new Set(actualFamilyNames)
  const expectedSet = new Set(expectedFamilies)
  for (const family of expectedSet) {
    if (!familySet.has(family)) problems.push(`${label} 缺少应有族 ${JSON.stringify(family)}，实际 ${JSON.stringify([...familySet])}`)
  }
  for (const family of familySet) {
    if (!expectedSet.has(family)) problems.push(`${label} 出现不应有的族 ${JSON.stringify(family)}，期望 ${JSON.stringify([...expectedSet])}`)
  }
  const indexFamilyNames = families.map((entry) => String(entry && entry.family || ''))
  const dupFamilies = duplicateNames(indexFamilyNames.map((family) => ({ name: family })))
  if (dupFamilies.length > 0) problems.push(`${label} _index 出现重复族：${JSON.stringify(dupFamilies)}`)

  // 再去读一遍整库：读侧也应与磁盘一致（不是只信 _index）。
  const readBack = readStore(dir).experiences
  if (readBack.length !== actualTotal) problems.push(`${label} readStore 读到 ${readBack.length} 条，分片 ${actualTotal} 条`)
  const readFamilies = [...new Set(readBack.map((row) => familyOf(row)))].sort()
  const diskFamilies = [...familySet].sort()
  if (JSON.stringify(readFamilies) !== JSON.stringify(diskFamilies)) {
    problems.push(`${label} readStore 族集合 ${JSON.stringify(readFamilies)}，分片族集合 ${JSON.stringify(diskFamilies)}`)
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`${label} 全量写后残留临时文件：${JSON.stringify(leaked)}`)
  return problems
}

await check('2 flat 全量写 fuzz：10 族/不同 typeId/0 行族/未分族，_index 与 manifest+分片逐字段一致、无残留', () => {
  const dir = newDir('flat-write')
  const call = makeTools(dir)
  const madeA = call('engram_family', { action: 'create', family: '空族甲' })
  const madeB = call('engram_family', { action: 'create', family: '空族乙' })
  assert.equal(madeA.ok, true, `空族甲 create 抛错：${madeA.error}`)
  assert.equal(madeB.ok, true, `空族乙 create 抛错：${madeB.error}`)

  const baseTypes = readStore(dir).types
  const types = [
    ...baseTypes,
    { id: 'ty_r6_a', name: 'R6甲' },
    { id: 'ty_r6_b', name: 'R6乙' },
    { id: 'ty_r6_c', name: 'R6丙' },
    { id: 'ty_r6_d', name: 'R6丁' },
  ]
  const typeById = new Map(types.map((type) => [type.id, type.name]))
  const families = ['写断言', '跑测试', '改代码', '改文档', '跑探针', '写脚本', '迁移数据', '分析调研']
  const typedIds = ['ty_dev', 'ty_office', 'ty_content', 'ty_project', 'ty_ops', 'ty_system', 'ty_r6_a', 'ty_r6_b']
  const counts = [2, 1, 3, 1, 2, 1, 2, 1]
  const experiences = []
  let rowSeq = 0
  const addRow = (family, typeId, extra = {}) => {
    rowSeq += 1
    const ts = `2026-11-20T10:00:${String(rowSeq).padStart(2, '0')}Z`
    experiences.push({
      id: `r6-flat-${String(rowSeq).padStart(3, '0')}`,
      intent: `flat 全量写 ${family || UNFILED_FAMILY} ${rowSeq}`,
      action: `按宿主契约写断言并跑绿 flat ${rowSeq}`,
      outcome: 'success',
      family,
      typeId,
      typeName: typeById.get(typeId) || '',
      context: [],
      G: 0.5,
      hits: 1,
      ts,
      lastSeenAt: ts,
      ...extra,
    })
  }
  for (let index = 0; index < families.length; index += 1) {
    for (let n = 0; n < counts[index]; n += 1) addRow(families[index], typedIds[index])
  }
  // 同一族跨两个 typeId（flat 下必须合并成一个族文件，不能拆成两队/只留最后一队）。
  addRow(families[2], 'ty_r6_d')
  // 未分族：空字符串与显式「未分族」都落到未分族。
  addRow('', 'ty_other')
  addRow(UNFILED_FAMILY, 'ty_dev')
  addRow('', 'ty_r6_c')

  const store1 = { version: 1, types, experiences }
  writeFamilyShards(dir, store1, null)
  const expectedFamilies1 = [...families, UNFILED_FAMILY]
  const expectedUnfiled1 = 3
  const phase1 = checkFlatLayout('阶段1', dir, store1, expectedFamilies1, expectedUnfiled1)
  assert.deepEqual(phase1, [], `flat 首次全量写后不一致：${phase1.join('；')}`)

  const manifest1 = readManifestFile(dir)
  const famTypeIds = new Set((manifest1.buckets || []).filter((bucket) => bucket.family !== UNFILED_FAMILY).map((bucket) => String(bucket.typeId)))
  assert.equal(famTypeIds.size, 8, `10 族用例里 8 个有行族应落在 8 个不同 typeId，实际 ${JSON.stringify([...famTypeIds])}`)

  // 阶段2：删掉 2 个族的行（变成 0 行）、改 1 个族名、补未分族与新族；用 previous manifest 全量重写。
  const phase2Store = {
    ...store1,
    experiences: experiences
      .filter((row) => row.family !== families[6] && row.family !== families[7])
      .map((row) => (row.family === families[5] ? { ...row, family: '族六新' } : row)),
  }
  const beforeCount = phase2Store.experiences.length
  const addRow2 = (family, typeId) => {
    rowSeq += 1
    const ts = `2026-11-20T11:00:${String(rowSeq).padStart(2, '0')}Z`
    phase2Store.experiences.push({
      id: `r6-flat-${String(rowSeq).padStart(3, '0')}`,
      intent: `flat 阶段2 ${family || UNFILED_FAMILY} ${rowSeq}`,
      action: `按宿主契约写断言并跑绿 flat2 ${rowSeq}`,
      outcome: 'success',
      family,
      typeId,
      typeName: typeById.get(typeId) || '',
      context: [],
      G: 0.5,
      hits: 1,
      ts,
      lastSeenAt: ts,
    })
  }
  addRow2('补充内容', 'ty_r6_d')
  addRow2('补充内容', 'ty_dev')
  addRow2('', 'ty_other')
  addRow2(UNFILED_FAMILY, 'ty_r6_c')

  const previous = readManifestFile(dir)
  const store2 = phase2Store
  writeFamilyShards(dir, store2, previous)
  // 0 行的族显式登记为空族（可见但 0 条），不应污染 _index 的 families/total/unfiled。
  const madeC = call('engram_family', { action: 'create', family: families[6] })
  const madeD = call('engram_family', { action: 'create', family: families[7] })
  assert.equal(madeC.ok, true, `阶段2 空族 ${families[6]} create 抛错：${madeC.error}`)
  assert.equal(madeD.ok, true, `阶段2 空族 ${families[7]} create 抛错：${madeD.error}`)

  const expectedFamilies2 = [families[0], families[1], families[2], families[3], families[4], '族六新', '补充内容', UNFILED_FAMILY]
  const expectedUnfiled2 = 5
  const phase2 = checkFlatLayout('阶段2', dir, store2, expectedFamilies2, expectedUnfiled2)
  if (phase2Store.experiences.length <= beforeCount) phase2.push('阶段2 用例没有增加行，夹具覆盖不足')
  assert.deepEqual(phase2, [], `flat 二次全量写后不一致：${phase2.join('；')}`)

  const created = readCreatedFamilies(dir)
  for (const name of ['空族甲', '空族乙', families[6], families[7]]) {
    if (!created.includes(name)) phase2.push(`空族登记表缺 ${name}：${JSON.stringify(created)}`)
  }
  const listed = call('engram_family', { action: 'list' })
  if (!listed.ok) phase2.push(`engram_family list 抛错：${listed.error}`)
  else {
    const names = (listed.value.families || []).map((item) => item.family)
    for (const name of [families[6], families[7], '空族甲', '空族乙']) {
      if (!names.includes(name)) phase2.push(`list 缺 0 行族 ${name}：${JSON.stringify(names)}`)
    }
    for (const name of expectedFamilies2) {
      if (name === UNFILED_FAMILY) continue
      if (!names.includes(name)) phase2.push(`list 缺有行族 ${name}：${JSON.stringify(names)}`)
    }
  }
  assert.deepEqual(phase2, [], `flat 全量写后 _index/manifest/分片/空族登记不一致：${phase2.join('；')}`)
})

/* ================================================================== */
/* 3. 不可见字符 fuzz                                                   */
/* ================================================================== */

function sampleCodepoints(re, count) {
  const out = []
  for (let cp = 0; cp <= 0x10ffff && out.length < count; cp += 1) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue
    const ch = String.fromCodePoint(cp)
    if (!re.test(ch)) continue
    out.push({ cp, ch })
  }
  return out
}

function rejectionMessage(out) {
  if (!out.ok) return String(out.error || '')
  const value = out.value
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const pieces = []
  for (const key of ['reason', 'error', 'note', 'suggestion']) {
    if (typeof value[key] === 'string' && value[key] !== '') pieces.push(value[key])
  }
  return pieces.length > 0 ? pieces.join('；') : JSON.stringify(value)
}

function isRejected(out) {
  if (!out.ok) return true
  return out.value !== null && typeof out.value === 'object' && out.value.skipped === true
}

/** 六入口：family create/rename/assign、object create、record、type label。 */
function callSixEntryPoints(call, id, candidate, tagIndex) {
  return [
    ['engram_family create', () => call('engram_family', { action: 'create', family: candidate })],
    ['engram_family rename', () => call('engram_family', { action: 'rename', family: '写断言', newName: candidate })],
    ['engram_family assign', () => call('engram_family', { action: 'assign', ids: [id], family: candidate })],
    ['engram_object create', () => call('engram_object', { action: 'create', object: `隐形对象${tagIndex}`, chain: [{ family: candidate }] })],
    ['engram_record', () => call('engram_record', { intent: `隐形记录${tagIndex}`, action: `按宿主契约写断言并跑绿 隐形${tagIndex}`, outcome: 'success', family: candidate })],
    ['engram_type label', () => call('engram_type', { action: 'label', id, labels: `隐形方向${tagIndex}`, facet: 'direction', family: candidate })],
  ]
}

await check('3a 不可见码点抽样：Cf/Default_Ignorable/M 各 10 个 + U+2800，均确实是「拼进去仍然隐形」', () => {
  const samples = {
    Cf: sampleCodepoints(/\p{Cf}/u, 10),
    Default_Ignorable: sampleCodepoints(/\p{Default_Ignorable_Code_Point}/u, 10),
    M: sampleCodepoints(/\p{M}/u, 10),
  }
  const problems = []
  for (const [label, list] of Object.entries(samples)) {
    if (list.length !== 10) problems.push(`${label} 只抽到 ${list.length} 个码点（要求 10）`)
  }
  const braille = [{ cp: 0x2800, ch: '\u2800' }]
  const all = [
    ...samples.Cf.map((item) => ({ ...item, cls: 'Cf' })),
    ...samples.Default_Ignorable.map((item) => ({ ...item, cls: 'Default_Ignorable' })),
    ...samples.M.map((item) => ({ ...item, cls: 'M' })),
    ...braille.map((item) => ({ ...item, cls: 'U+2800' })),
  ]
  for (const item of all) {
    if (item.cp === 0x2800) continue
    const normalized = `写断言${item.ch}`.normalize('NFKC')
    const stillInvisible = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}\u2800]/u.test(normalized)
      || /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}\u2800]/u.test(`写断言${item.ch}`)
    if (!stillInvisible) problems.push(`样本 U+${item.cp.toString(16).toUpperCase()}（${item.cls}）NFKC 后已不隐形，不能代表隐形同名族`)
  }
  assert.deepEqual(problems, [], `不可见码点抽样夹具不成立：${problems.join('；')}`)
})

await check('3b 31 个不可见码点（Cf/DI/M 各 10 + U+2800）x 六入口：全拒且文案归一到「空 / 含不可见」两类', () => {
  const dir = newDir('invisible-e2e')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '隐形族端到端铺底', action: '按宿主契约写断言并跑绿 隐形铺底', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `铺底记录被拒：${JSON.stringify(seed.value)}`)

  const samples = [
    ...sampleCodepoints(/\p{Cf}/u, 10).map((item) => ({ ...item, cls: 'Cf' })),
    ...sampleCodepoints(/\p{Default_Ignorable_Code_Point}/u, 10).map((item) => ({ ...item, cls: 'Default_Ignorable' })),
    ...sampleCodepoints(/\p{M}/u, 10).map((item) => ({ ...item, cls: 'M' })),
    { cp: 0x2800, ch: '\u2800', cls: 'U+2800' },
  ]
  assert.equal(samples.length, 31, `不可见样本应为 31 个（Cf/DI/M 各 10 + U+2800），实际 ${samples.length}`)

  const problems = []
  let rejectedCount = 0
  for (let index = 0; index < samples.length; index += 1) {
    const { cp, ch, cls } = samples[index]
    const visible = `写断言${ch}`
    const pure = ch
    const pureNormalized = normalizeFamilyName(pure)
    const pureExpectsEmpty = pureNormalized === '' || !/[\p{L}\p{N}]/u.test(pureNormalized)
    const cases = [{ candidate: visible, expect: 'invisible', label: '可见+不可见' }]
    if (pureExpectsEmpty) cases.push({ candidate: pure, expect: 'empty', label: '纯不可见' })

    for (const item of cases) {
      const entries = callSixEntryPoints(call, seed.value.id, item.candidate, index * 10 + (item.expect === 'empty' ? 1 : 0))
      for (const [entryName, fn] of entries) {
        const out = fn()
        if (!isRejected(out)) {
          problems.push(`${entryName} 接受了 U+${cp.toString(16).toUpperCase()}（${cls}，${item.label}）：${JSON.stringify(out.value)}`)
          continue
        }
        rejectedCount += 1
        const message = rejectionMessage(out)
        if (item.expect === 'empty') {
          if (!/空/u.test(message)) problems.push(`${entryName} 对纯不可见 U+${cp.toString(16).toUpperCase()}（${cls}）的拒收文案不是「空」类：${JSON.stringify(message.slice(0, 200))}`)
        } else if (!/不可见/u.test(message)) {
          problems.push(`${entryName} 对 U+${cp.toString(16).toUpperCase()}（${cls}）的拒收文案不是「含不可见」类：${JSON.stringify(message.slice(0, 200))}`)
        }
      }
    }
  }
  if (rejectedCount < 180) problems.push(`六入口拒收次数只有 ${rejectedCount}（少于 31 码点 × 6 入口的 186，减去纯组合不适用项）`)

  reloadWordlist(dir)
  const spellings = [
    ...rowsOf(dir).map((row) => row.family),
    ...readTagOverrides(dir).filter((item) => item.facet === 'direction').map((item) => item.family),
    ...readFamilyRegistry(dir).map((entry) => entry.name),
    ...readCreatedFamilies(dir),
  ]
  for (const name of spellings) {
    if (/[\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}\u2800]/u.test(String(name))) {
      problems.push(`现场落了隐形族名：${JSON.stringify(name)}（码点 ${[...String(name)].filter((ch) => /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}\u2800]/u.test(ch)).map((ch) => ch.codePointAt(0).toString(16)).join(',')}）`)
    }
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`隐形族端到端残留：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `不可见族名从某个入口漏进库或文案未归一：${problems.join('；')}`)
})

await check('3c 合法拉丁组合 e+U+0301（NFKC=café）：六入口放行、落盘是合成后的规范名', () => {
  const problems = []
  const legalDirs = []
  const candidate = 'cafe\u0301'
  const normalized = candidate.normalize('NFKC')
  assert.equal(normalized, 'café', `测试夹具 e+U+0301 归一后应为 café，实际 ${JSON.stringify(normalized)}`)
  const noMarks = (name) => !/[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u.test(String(name))

  // create
  {
    const dir = newDir('legal-create')
    legalDirs.push(dir)
    const call = makeTools(dir)
    const out = call('engram_family', { action: 'create', family: candidate })
    if (!out.ok) problems.push(`engram_family create 拒绝了合法组合：${out.error}`)
    else if (out.value.family !== normalized) problems.push(`engram_family create 返回族名 ${JSON.stringify(out.value.family)}，期望 ${normalized}`)
  }
  // rename
  {
    const dir = newDir('legal-rename')
    legalDirs.push(dir)
    const call = makeTools(dir)
    const seed = call('engram_record', { intent: '合法组合改名铺底', action: '按宿主契约写断言并跑绿 合法改名', outcome: 'success', family: '写断言' })
    if (!seed.ok || seed.value.skipped === true) problems.push(`合法组合 rename 铺底失败：${seed.error || JSON.stringify(seed.value)}`)
    const out = call('engram_family', { action: 'rename', family: '写断言', newName: candidate })
    if (!out.ok) problems.push(`engram_family rename 拒绝了合法组合：${out.error}`)
    else if (out.value.target !== normalized) problems.push(`engram_family rename target=${JSON.stringify(out.value.target)}，期望 ${normalized}`)
  }
  // assign
  {
    const dir = newDir('legal-assign')
    legalDirs.push(dir)
    const call = makeTools(dir)
    const seed = call('engram_record', { intent: '合法组合指派铺底', action: '按宿主契约写断言并跑绿 合法指派', outcome: 'success', family: '写断言' })
    if (!seed.ok || seed.value.skipped === true) problems.push(`合法组合 assign 铺底失败：${seed.error || JSON.stringify(seed.value)}`)
    const out = call('engram_family', { action: 'assign', ids: [seed.value.id], family: candidate })
    if (!out.ok) problems.push(`engram_family assign 拒绝了合法组合：${out.error}`)
    else {
      const row = rowsOf(dir).find((item) => item.id === seed.value.id)
      if (!row) problems.push('合法组合 assign 后行丢了')
      else if (row.family !== normalized) problems.push(`assign 后行族 ${JSON.stringify(row.family)}，期望 ${normalized}`)
      else if (!noMarks(row.family)) problems.push(`assign 落盘族名仍带组合标记：${JSON.stringify(row.family)}`)
    }
  }
  // object create
  {
    const dir = newDir('legal-object')
    legalDirs.push(dir)
    const call = makeTools(dir)
    const seed = call('engram_record', { intent: '合法组合对象铺底', action: '按宿主契约写断言并跑绿 合法对象', outcome: 'success', family: '写断言' })
    if (!seed.ok || seed.value.skipped === true) problems.push(`合法组合 object 铺底失败：${seed.error || JSON.stringify(seed.value)}`)
    const out = call('engram_object', { action: 'create', object: '合法组合对象', chain: [{ family: candidate }] })
    if (!out.ok) problems.push(`engram_object create 拒绝了合法组合：${out.error}`)
    else {
      const shown = call('engram_object', { action: 'show', object: '合法组合对象' })
      const stepFamily = shown.ok ? shown.value.chains?.[0]?.steps?.[0]?.family : undefined
      if (stepFamily !== normalized) problems.push(`object 步族名 ${JSON.stringify(stepFamily)}，期望 ${normalized}`)
      else if (!noMarks(stepFamily)) problems.push(`object 落盘族名仍带组合标记：${JSON.stringify(stepFamily)}`)
    }
  }
  // record
  {
    const dir = newDir('legal-record')
    legalDirs.push(dir)
    const call = makeTools(dir)
    const out = call('engram_record', { intent: '合法组合记录', action: '按宿主契约写断言并跑绿 合法记录', outcome: 'success', family: candidate })
    if (!out.ok) problems.push(`engram_record 抛错拒绝了合法组合：${out.error}`)
    else if (out.value.skipped === true) problems.push(`engram_record 把合法组合当非法族拒了：${JSON.stringify(out.value)}`)
    else {
      const row = rowsOf(dir).find((item) => item.id === out.value.id)
      if (!row) problems.push('合法组合 record 后行丢了')
      else if (row.family !== normalized) problems.push(`record 落盘族名 ${JSON.stringify(row.family)}，期望 ${normalized}`)
      else if (!noMarks(row.family)) problems.push(`record 落盘族名仍带组合标记：${JSON.stringify(row.family)}`)
    }
  }
  // type label（方向归属族）
  {
    const dir = newDir('legal-label')
    legalDirs.push(dir)
    const call = makeTools(dir)
    const seed = call('engram_record', { intent: '合法组合方向铺底', action: '按宿主契约写断言并跑绿 合法方向', outcome: 'success', family: candidate })
    if (!seed.ok || seed.value.skipped === true) problems.push(`合法组合 label 铺底失败：${seed.error || JSON.stringify(seed.value)}`)
    const out = call('engram_type', { action: 'label', id: seed.value.id, labels: '合法方向', facet: 'direction', family: candidate })
    if (!out.ok) problems.push(`engram_type label 拒绝了合法组合：${out.error}`)
    else {
      reloadWordlist(dir)
      const family = directionFamilyOf('合法方向')
      if (family === null) problems.push('合法组合 direction 未登记进词表')
      else if (normalizeFamilyName(family) !== normalized) problems.push(`方向归属族 ${JSON.stringify(family)}，期望 ${normalized}`)
      else if (!noMarks(family)) problems.push(`方向落盘族名仍带组合标记：${JSON.stringify(family)}`)
    }
  }
  for (const dir of legalDirs) {
    const leaked = leftovers(dir)
    if (leaked.length > 0) problems.push(`合法组合用例残留：${JSON.stringify(leaked)}`)
  }
  assert.deepEqual(problems, [], `合法拉丁组合被误拒/落盘非规范：${problems.join('；')}`)
})

/* ================================================================== */
/* 4. 并发（真子进程）                                                 */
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

const probeRoot = mkTemp('engram-038-r6-probe-')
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

const LOCK_ERROR_RE = /正被另一个进程写入|另一个进程|锁|超时|busy|EBUSY|EPERM|EACCES/ui

await check('4a 两子进程同时 rename 同族：最终词表合法 JSON、无交叉半写、方向只归新族', async () => {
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
    if (action === undefined) { problems.push(`rename 子进程 ${label} 没有第 2 个结果`); continue }
    if (action.ok) successes += 1
    else if (!LOCK_ERROR_RE.test(String(action.error || ''))) problems.push(`子进程 ${label} rename 抛出非竞争错误：${action.error}`)
  }
  if (successes === 0) problems.push('两个并发 rename 都失败（至少一方应成功）')

  reloadWordlist(dir)
  const rows = rowsOf(dir)
  if (rows.length !== 2) problems.push(`并发 rename 后行数应为 2，实际 ${rows.length}：${JSON.stringify(rows.map((row) => ({ id: row.id, family: row.family })))}`)
  for (const row of rows) {
    if (row.family !== '写断言新') problems.push(`行 ${row.id} 的族不是 写断言新：${JSON.stringify(row.family)}`)
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      const dirFamily = directionFamilyOf(tag)
      if (dirFamily !== null && dirFamily !== '' && normalizeFamilyName(dirFamily) !== '写断言新') {
        problems.push(`行 ${row.id} 有跨族方向：${JSON.stringify({ tag, dirFamily, family: row.family })}`)
      }
    }
  }
  const entries = readTagOverrides(dir).filter((item) => item.facet === 'direction')
  if (entries.length !== 1) problems.push(`并发 rename 后方向应恰好 1 条，实际 ${entries.length}：${JSON.stringify(entries)}`)
  for (const item of entries) {
    if (item.family !== '写断言新') problems.push(`方向 ${item.name} 的归属不是 写断言新：${JSON.stringify(item.family)}`)
  }
  if (directionsOfFamily('写断言').length > 0) problems.push(`旧族仍持有方向：${JSON.stringify(directionsOfFamily('写断言'))}`)
  if (!directionsOfFamily('写断言新').includes('契约断言')) problems.push(`新族下看不到方向 契约断言：${JSON.stringify(directionsOfFamily('写断言新'))}`)

  const wordlist = readJsonStrict(wordlistFileOf(dir))
  if (!wordlist.ok) problems.push(`并发 rename 后词表不是合法 JSON：${wordlist.error}`)
  else {
    const tags = Array.isArray(wordlist.value && wordlist.value.tags) ? wordlist.value.tags : []
    const dups = duplicateNames(tags)
    if (dups.length > 0) problems.push(`并发 rename 后词表方向重复：${JSON.stringify(dups)}`)
    for (const tag of tags) {
      if (tag.facet !== 'direction') continue
      if (normalizeFamilyName(tag.family) !== '写断言新') problems.push(`词表方向 ${tag.name} 归属漂移：${JSON.stringify(tag.family)}`)
    }
  }
  const registry = readFamilyRegistry(dir)
  const names = registry.map((entry) => entry.name)
  if (names.includes('写断言')) problems.push(`families.json 仍留旧族 写断言：${JSON.stringify(names)}`)
  if (!names.includes('写断言新')) problems.push(`families.json 缺新族 写断言新：${JSON.stringify(names)}`)
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`并发 rename 后残留临时文件/锁：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `并发 rename 同族后状态不一致：${problems.join('；')}`)
})

await check('4b 两子进程同时 saveTagOverride 不同方向：最终词表合法 JSON、无交叉半写、归属自洽', async () => {
  const dir = newDir('conc-save')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '并发写词表铺底', action: '按宿主契约写断言并跑绿 并发铺底', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `并发写词表铺底抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `并发写词表铺底被拒：${JSON.stringify(seed.value)}`)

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
  let successCount = 0
  for (const [label, run] of [['A', a], ['B', b]]) {
    const problem = childFailure(run, `saveTagOverride 子进程 ${label}`)
    if (problem !== '') { problems.push(problem); continue }
    const saves = run.results.slice(1)
    for (const item of saves) {
      if (item.ok) successCount += 1
      else if (String(item.error || '').trim() === '') problems.push(`子进程 ${label} 有一次 saveTagOverride 静默失败（错误为空）`)
    }
  }
  if (successCount === 0) problems.push('两个子进程的 16 次 saveTagOverride 全部失败')

  const parsed = readJsonStrict(wordlistFileOf(dir))
  if (!parsed.ok) {
    problems.push(`并发写后词表不是合法 JSON：${parsed.error}`)
  } else {
    const tags = Array.isArray(parsed.value && parsed.value.tags) ? parsed.value.tags : null
    if (tags === null) problems.push(`词表缺 tags 数组：${JSON.stringify(parsed.value)}`)
    else {
      const dups = duplicateNames(tags)
      if (dups.length > 0) problems.push(`词表出现重名方向（大小写不敏感）：${JSON.stringify(dups)}`)
      const present = tags.map((tag) => String(tag && tag.name || ''))
      for (const tag of tags) {
        if (tag === null || typeof tag !== 'object') { problems.push(`词表里有非对象条目：${JSON.stringify(tag)}`); continue }
        if (tag.facet !== 'direction') problems.push(`词表条目 ${JSON.stringify(tag.name)} 面不是 direction：${JSON.stringify(tag.facet)}`)
        if (normalizeFamilyName(tag.family) !== '写断言') problems.push(`词表条目 ${JSON.stringify(tag.name)} 归属族不是 写断言：${JSON.stringify(tag.family)}`)
        if (![...namesA, ...namesB, '基础方向'].includes(String(tag.name))) problems.push(`词表出现半写/串味的条目名：${JSON.stringify(tag.name)}`)
      }
      if (![...namesA, ...namesB].some((name) => present.includes(name))) problems.push(`两个进程的 16 个方向一个都没留下：${JSON.stringify(present)}`)
    }
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`并发写后残留临时文件/锁：${JSON.stringify(leaked)}`)

  reloadWordlist(dir)
  const entries = readTagOverrides(dir).filter((item) => item.facet === 'direction')
  for (const item of entries) {
    if (normalizeFamilyName(item.family) !== '写断言') problems.push(`重载后方向 ${item.name} 的归属漂移：${JSON.stringify(item.family)}`)
    if (directionFamilyOf(item.name) === null) problems.push(`重载后方向 ${item.name} 认不出来`)
  }
  if (entries.length < 1) problems.push('重载后词表一个方向都没有')
  assert.deepEqual(problems, [], `并发 saveTagOverride 后状态不干净：${problems.join('；')}`)
})

/* ================================================================== */
/* 5. 回执体量 fuzz                                                     */
/* ================================================================== */

const BIG = 100000
const HAN_BIG = '写'.repeat(BIG)
const EMOJI_BIG = '😀'.repeat(BIG / 2)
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

await check('5a 10 万字符 family/object/intent/note/labels/steps/artifacts 打到 record/object/label/recall/rename：回执 <2KB、不劈 emoji', () => {
  const dir = newDir('receipt-fuzz')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '回执 fuzz 铺底', action: '按宿主契约写断言并跑绿 回执铺底', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `铺底记录被拒：${JSON.stringify(seed.value)}`)
  const labeled = call('engram_type', { action: 'label', id: seed.value.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  assert.equal(labeled.ok, true, `回执 fuzz 方向登记失败：${labeled.error}`)
  const baseObj = call('engram_object', { action: 'create', object: '大字段基座', chain: [{ family: '写断言' }] })
  assert.equal(baseObj.ok, true, `回执 fuzz 基座对象创建失败：${baseObj.error}`)

  const cases = []
  const push = (label, fn) => cases.push([label, fn])
  // record：family / intent / note / labels / artifacts
  push('record family=100k HAN', () => call('engram_record', { intent: '大族名', action: '按宿主契约写断言并跑绿 大族名', outcome: 'success', family: HAN_BIG }))
  push('record family=100k EMOJI', () => call('engram_record', { intent: '大族名2', action: '按宿主契约写断言并跑绿 大族名2', outcome: 'success', family: EMOJI_BIG }))
  push('record intent=100k HAN', () => call('engram_record', { intent: HAN_BIG, action: '按宿主契约写断言并跑绿 大意图', outcome: 'success', family: '写断言' }))
  push('record intent=100k EMOJI', () => call('engram_record', { intent: EMOJI_BIG, action: '按宿主契约写断言并跑绿 大意图2', outcome: 'success', family: '写断言' }))
  push('record note=100k HAN', () => call('engram_record', { intent: '大备注', action: '按宿主契约写断言并跑绿 大备注', outcome: 'success', family: '写断言', note: HAN_BIG }))
  push('record note=100k EMOJI', () => call('engram_record', { intent: '大备注2', action: '按宿主契约写断言并跑绿 大备注2', outcome: 'success', family: '写断言', note: EMOJI_BIG }))
  push('record labels=8x100k HAN', () => call('engram_record', { intent: '大标签', action: '按宿主契约写断言并跑绿 大标签', outcome: 'success', family: '写断言', labels: Array.from({ length: 8 }, (_, index) => `${HAN_LABEL}${index}`) }))
  push('record labels=8x100k EMOJI', () => call('engram_record', { intent: '大标签2', action: '按宿主契约写断言并跑绿 大标签2', outcome: 'success', family: '写断言', labels: Array.from({ length: 8 }, (_, index) => `${EMOJI_LABEL}${index}`) }))
  push('record artifacts=8x100k HAN', () => call('engram_record', { intent: '大路径', action: '按宿主契约写断言并跑绿 大路径', outcome: 'success', family: '写断言', artifacts: Array.from({ length: 8 }, (_, index) => `${HAN_BIG}${index}`) }))
  push('record artifacts=8x100k EMOJI', () => call('engram_record', { intent: '大路径2', action: '按宿主契约写断言并跑绿 大路径2', outcome: 'success', family: '写断言', artifacts: Array.from({ length: 8 }, (_, index) => `${EMOJI_BIG}${index}`) }))
  // object：object / note / steps
  push('object object=100k HAN', () => call('engram_object', { action: 'create', object: HAN_BIG, chain: [{ family: '写断言' }] }))
  push('object object=100k EMOJI', () => call('engram_object', { action: 'create', object: EMOJI_BIG, chain: [{ family: '写断言' }] }))
  push('object note=100k HAN', () => call('engram_object', { action: 'create', object: '大note对象', note: HAN_BIG, chain: [{ family: '写断言', note: HAN_BIG }] }))
  push('object note=100k EMOJI', () => call('engram_object', { action: 'create', object: '大note对象2', note: EMOJI_BIG, chain: [{ family: '写断言', note: EMOJI_BIG }] }))
  push('object steps=8x100k note HAN', () => call('engram_object', { action: 'create', object: '大steps对象', chain: Array.from({ length: 8 }, (_, index) => ({ family: '写断言', note: `${HAN_BIG}${index}` })) }))
  push('object steps=8x100k note EMOJI', () => call('engram_object', { action: 'create', object: '大steps对象2', chain: Array.from({ length: 8 }, (_, index) => ({ family: '写断言', note: `${EMOJI_BIG}${index}` })) }))
  push('object append steps=8x100k note HAN', () => call('engram_object', { action: 'append', object: '大字段基座', chain: Array.from({ length: 8 }, (_, index) => ({ family: '写断言', note: `${HAN_BIG}${index}` })) }))
  // label
  push('label labels=8x100k HAN', () => call('engram_type', { action: 'label', id: seed.value.id, labels: Array.from({ length: 8 }, (_, index) => `${HAN_LABEL}${index}`), facet: 'action' }))
  push('label labels=8x100k EMOJI', () => call('engram_type', { action: 'label', id: seed.value.id, labels: Array.from({ length: 8 }, (_, index) => `${EMOJI_LABEL}${index}`), facet: 'action' }))
  // recall
  push('recall intent=100k HAN', () => call('engram_recall', { intent: HAN_BIG, limit: 2 }))
  push('recall intent=100k EMOJI', () => call('engram_recall', { intent: EMOJI_BIG, limit: 2 }))
  push('recall family=100k HAN', () => call('engram_recall', { family: HAN_BIG }))
  // rename
  push('family rename newName=100k HAN', () => call('engram_family', { action: 'rename', family: '写断言', newName: HAN_BIG }))
  push('family rename newName=100k EMOJI', () => call('engram_family', { action: 'rename', family: '写断言', newName: EMOJI_BIG }))

  const problems = []
  // 这些是「应当明确拒收/降级」的输入；其余应当正常完成（不能因为超长字段整条崩掉）。
  const rejectLabels = new Set([
    'record family=100k HAN',
    'record family=100k EMOJI',
    'object object=100k HAN',
    'object object=100k EMOJI',
    'label labels=8x100k HAN',
    'label labels=8x100k EMOJI',
    'recall family=100k HAN',
    'family rename newName=100k HAN',
    'family rename newName=100k EMOJI',
  ])
  for (const [label, fn] of cases) {
    const out = fn()
    inspectReceipt(label, out, problems)
    if (rejectLabels.has(label)) {
      if (out.ok && !(out.value !== null && typeof out.value === 'object' && out.value.skipped === true)) {
        problems.push(`${label} 应明确拒收/降级，实际整条成功：${JSON.stringify(out.value)}`)
      }
    } else if (!out.ok) {
      problems.push(`${label} 因超长字段整条抛错（应降级/截断后完成）：${out.error}`)
    } else if (out.value !== null && typeof out.value === 'object' && out.value.skipped === true) {
      problems.push(`${label} 被记录门槛/族校验误拒：${JSON.stringify(out.value)}`)
    }
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`回执 fuzz 残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `10 万字符字段使回执超限/劈 emoji/崩溃：${problems.join('；')}`)
})

/* ================================================================== */
/* 6. 迁移幂等                                                         */
/* ================================================================== */

await check('6 rename A→B 两次、merge B→C 再 rename C→D：方向不重复/不漂移、旧族不复活', () => {
  const dir = newDir('idem-chain')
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
  assert.equal(rename1.ok, true, `第一次 rename 抛错：${rename1.error}`)
  assert.equal(rename1.value.target, '写断言新', `第一次 rename 目标不对：${JSON.stringify(rename1.value)}`)
  reloadWordlist(dir)
  const idsAfterFirst = readFamilyRegistry(dir).filter((entry) => entry.name === '写断言新').map((entry) => entry.id)

  const rename2 = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' })
  assert.equal(rename2.ok, true, `第二次 rename（幂等调用）抛错：${rename2.error}`)
  const problems = []
  if (rename2.value.changed !== 0) problems.push(`第二次 rename 应为空操作（changed=0），实际 ${JSON.stringify(rename2.value)}`)

  const merge = call('engram_family', { action: 'merge', names: ['写断言新'], newName: '合并族' })
  assert.equal(merge.ok, true, `merge B→C 抛错：${merge.error}`)
  const rename3 = call('engram_family', { action: 'rename', family: '合并族', newName: '最终族' })
  assert.equal(rename3.ok, true, `rename C→D 抛错：${rename3.error}`)

  reloadWordlist(dir)
  const rows = rowsOf(dir)
  if (rows.length !== 2) problems.push(`迁移链后行数应为 2，实际 ${rows.length}`)
  for (const row of rows) {
    if (row.family !== '最终族') problems.push(`行 ${row.id} 的族不是 最终族：${JSON.stringify(row.family)}`)
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      const dirFamily = directionFamilyOf(tag)
      if (dirFamily !== null && dirFamily !== '' && normalizeFamilyName(dirFamily) !== '最终族') {
        problems.push(`行 ${row.id} 有跨族方向：${JSON.stringify({ tag, dirFamily, family: row.family })}`)
      }
    }
  }
  const entries = readTagOverrides(dir).filter((item) => item.facet === 'direction')
  if (entries.length !== 2) problems.push(`迁移链后方向应恰好 2 条，实际 ${entries.length}：${JSON.stringify(entries)}`)
  for (const item of entries) {
    if (normalizeFamilyName(item.family) !== '最终族') problems.push(`方向 ${item.name} 归属漂移：${JSON.stringify(item.family)}`)
  }
  for (const oldName of ['写断言', '写断言新', '合并族']) {
    if (directionsOfFamily(oldName).length > 0) problems.push(`旧族 ${oldName} 仍持有方向：${JSON.stringify(directionsOfFamily(oldName))}`)
  }
  if (directionsOfFamily('最终族').length !== 2) problems.push(`最终族下方向数应为 2，实际 ${JSON.stringify(directionsOfFamily('最终族'))}`)

  const wordlist = readJsonStrict(wordlistFileOf(dir))
  if (!wordlist.ok) problems.push(`迁移链后词表不是合法 JSON：${wordlist.error}`)
  else {
    const tags = Array.isArray(wordlist.value && wordlist.value.tags) ? wordlist.value.tags : []
    const dups = duplicateNames(tags)
    if (dups.length > 0) problems.push(`迁移链后词表方向重复：${JSON.stringify(dups)}`)
    for (const tag of tags) {
      if (tag.facet !== 'direction') continue
      if (normalizeFamilyName(tag.family) !== '最终族') problems.push(`词表方向 ${tag.name} 归属漂移：${JSON.stringify(tag.family)}`)
    }
  }
  const registry = readFamilyRegistry(dir)
  const names = registry.map((entry) => entry.name)
  for (const oldName of ['写断言', '写断言新', '合并族']) {
    if (names.includes(oldName)) problems.push(`families.json 仍留旧族 ${oldName}：${JSON.stringify(names)}`)
  }
  if (!names.includes('最终族')) problems.push(`families.json 缺最终族：${JSON.stringify(names)}`)
  if (names.filter((name) => name === '最终族').length !== 1) problems.push(`families.json 最终族重复：${JSON.stringify(names)}`)
  const finalEntry = registry.find((entry) => entry.name === '最终族')
  if (finalEntry !== undefined && idsAfterFirst.length === 1 && !finalEntry.aliases.includes(idsAfterFirst[0])) {
    problems.push(`merge/rename 后最终族没保留旧族 id 别名：旧 id ${JSON.stringify(idsAfterFirst[0])}，最终族 ${JSON.stringify(finalEntry)}（对象链会解析不到）`)
  }
  const created = readCreatedFamilies(dir)
  for (const oldName of ['写断言', '写断言新', '合并族']) {
    if (created.includes(oldName)) problems.push(`空族登记表仍留旧族 ${oldName}：${JSON.stringify(created)}`)
  }
  if (!created.includes('最终族')) problems.push(`空族登记表缺最终族：${JSON.stringify(created)}`)
  if (created.filter((name) => name === '最终族').length !== 1) problems.push(`空族登记表最终族重复：${JSON.stringify(created)}`)

  const listed = call('engram_family', { action: 'list' })
  if (!listed.ok) problems.push(`迁移链后 engram_family list 抛错：${listed.error}`)
  else {
    const listedNames = (listed.value.families || []).map((item) => item.family)
    for (const oldName of ['写断言', '写断言新', '合并族']) {
      if (listedNames.includes(oldName)) problems.push(`list 仍列旧族 ${oldName}：${JSON.stringify(listedNames)}`)
    }
    if (!listedNames.includes('最终族')) problems.push(`list 缺最终族：${JSON.stringify(listedNames)}`)
  }

  const shown = call('engram_object', { action: 'show', object: '迁移链对象' })
  if (!shown.ok) problems.push(`迁移链对象读回失败：${shown.error}`)
  else {
    const step = shown.value.chains[0].steps[0]
    if (step.family !== '最终族') problems.push(`对象步族名未解析到最终族：${JSON.stringify(step)}`)
    if (step.direction !== '契约断言') problems.push(`对象步方向被漂移：${JSON.stringify(step)}`)
  }
  for (const name of ['写断言', '写断言新', '合并族']) {
    const hits = rowsOf(dir).filter((row) => row.family === name)
    if (hits.length > 0) problems.push(`旧族 ${name} 复活：${JSON.stringify(hits.map((row) => row.id))}`)
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`迁移链后残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `merge/rename 迁移不幂等或方向漂移：${problems.join('；')}`)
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
