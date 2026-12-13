/**
 * 0.27.0 P0 · R4 · 模拟真实使用：真实库只读复本上的一次「完整一天」
 *
 * 被测：HEAD 722fd0f「P0 分族存储 + R1/R2/R3 缺陷修复」。
 * 布局：`.exp/library/<typeId 清洗>/<清洗族名~sha1前8>[.N].jsonl` + `_type.json` / `_index.json`；
 * manifest schema 3 / layout "family"；读路径仍走 manifest.buckets，形状不变。
 *
 * 本文件只从「真实使用」角度验收，全部数据来自真实库 `C:/Users/yh/WorkDeepSeek/.exp` 的只读复本：
 *   ① 迁移：374 条 / 41 桶 / 12 族 / 未分族 144；迁移幂等（重跑 0 差异、族文件字节不变）；
 *      族文件 ↔ `_index.json` ↔ manifest ↔ 行内族键四方对账；存储用量把 library/ 算进去；
 *   ② 迁移后同一个工具实例连续 50 条真实意图 engram_recall({all:true})：不崩、候选证据都在库内、
 *      召回只追加 usage，不写 manifest / 族文件；
 *   ③ 同一个复本连记 5 条（显式 family；含显式族与动作标签冲突、带斜杠/空格的族名、
 *      超长族名、无族）：显式族优先、文件落对、只重写目标族文件；删 manifest 后逐条相等重建，
 *      再删掉旧 buckets/ 也能独立重建；
 *   ④ 真实使用中的「重新归档」：同一意图重记时显式给新族，期望族键跟着改（当前实现静默忽略）；
 *   ⑤ 真实使用中的「超长族名」：两个只在第 61 字不同的显式族名不得被静默并成同一族；
 *   ⑥ 全程真实库只读：manifest/buckets/usage/tag-registry sha256 前后一致，真实库里没有 library/。
 *
 * 纪律：
 *   - 不 commit、不改版本号、不改 kernel/ui/client 源码；
 *   - 真实库只读，所有写入都发生在 os.tmpdir() 复本；
 *   - 只用公开入口（readStore / readManifest / readUsage / shardsMismatch / storage* / createTools / 迁移 CLI）。
 *
 * Run: node --test kernel/tests/iter-0270-r4-realuse.test.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createTools } from '../engine.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import {
  FAMILY_LAYOUT,
  FAMILY_SCHEMA,
  familyOf,
  familyRelPath,
  shardsMismatch,
  storageBytes,
  storageFileCount,
  storageUsage,
} from '../shard-store.js'
import { readManifest, readStore, readUsage, visibleExperiences } from '../store.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_DIR = process.env.ENGRAM_REAL_LIB || 'C:/Users/yh/WorkDeepSeek/.exp'
const MIGRATE_TOOL = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')
const LIMIT = 3
const RECALL_COUNT = 50
const RECORD_COUNT = 5
const SESSION_ID = 'sess-0270-r4-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/realuse' } } } }
const BASE_COPY_FILES = ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']

/** 真实库迁移后的已知口径（任务书验收值）。 */
const MIGRATED = { total: 374, buckets: 41, families: 12, unfiled: 144 }

/** 迁移后按族名汇总的精确分布（真实库 374 条的确定值）。 */
const MIGRATED_DISTRIBUTION = Object.freeze({
  未分族: 144,
  校验: 119,
  验收: 68,
  提交: 9,
  分类: 8,
  编写: 6,
  恢复: 5,
  注册: 4,
  推送: 4,
  技能沉淀: 3,
  缺陷修复: 2,
  修复: 2,
})

/** 真实使用里很容易出现的一种“长族名”：4 段完整流程描述，第 61 字之后才出现区分位。 */
const LONG_PREFIX = '版本发布前的完整校验流程与回归检查环节'.repeat(4)
/** 超长族名（>60 字），用于验证落行时的长度上限与重建保真。 */
const LONG_FAMILY = '超长族名' + '测'.repeat(70)
// R4-D2 修复后：行内族名不再截 60 字（文件名侧有 40 码点 + 哈希兜底），应完整保留。
const LONG_FAMILY_STORED = LONG_FAMILY

/** 5 条真实记账用例：全部落「开发」分类，避免新增类型干扰对账。 */
const RECORD_CASES = [
  {
    key: 'explicit-over-tag',
    intent: '按核对清单逐项确认迁移工具的族分布口径',
    action: '逐项核对迁移输出与族分布',
    outcome: 'success',
    context: ['代码', '提交'],
    family: '校验',
    expectFamily: '校验',
    note: '显式族优先于动作标签「提交」（真实库「开发」下已有「校验」族）',
  },
  {
    key: 'new-family',
    intent: '发布前把发布产物清单与版本说明逐条对照',
    action: '对照发布产物与版本说明',
    outcome: 'success',
    context: ['代码'],
    family: '发布核对',
    expectFamily: '发布核对',
    note: '显式新族（真实库里没有）',
  },
  {
    key: 'sanitized-family',
    intent: '部署到发布环境前检查构建产物与运行配置',
    action: '部署前检查产物与运行配置',
    outcome: 'success',
    context: ['代码'],
    family: ' 部署/发布 检查 ',
    expectFamily: '部署/发布 检查',
    note: '族名带斜杠与空格：文件名要清洗，行内与索引要保留原族名',
  },
  {
    key: 'long-family',
    intent: '把一次超长命名的长期检查过程完整记录下来',
    action: '记录超长命名检查过程',
    outcome: 'success',
    context: ['代码'],
    family: LONG_FAMILY,
    expectFamily: LONG_FAMILY_STORED,
    note: '超长族名按 60 字落行；重建要保真',
  },
  {
    key: 'unfiled',
    intent: '顺手记一条没打任何动作标签的临时观察',
    action: '写一条无族观察',
    outcome: 'unknown',
    context: ['代码'],
    family: undefined,
    expectFamily: '未分族',
    note: '无族（不写 family 字段）',
  },
]

const tmpDirs = new Set()
const session = { dir: null, tools: null, receipts: [], recallIntents: [] }
let realHashBefore = null
let realDigestBefore = null
let realManifestShaBefore = null

function newTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.add(dir)
  return dir
}

/** 真实库 → os.tmpdir() 复本（manifest + tag-registry + usage + buckets）。真实库一个字节都不写。 */
function copyRealLibrary(tag) {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在或缺 manifest.json：${REAL_DIR}`)
  const dir = newTempDir(`exp0270-r4-${tag}-`)
  for (const name of BASE_COPY_FILES) {
    const source = path.join(REAL_DIR, name)
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dir, name))
  }
  fs.cpSync(path.join(REAL_DIR, 'buckets'), path.join(dir, 'buckets'), { recursive: true })
  assert.ok(
    !path.resolve(dir).startsWith(`${path.resolve(REAL_DIR)}${path.sep}`),
    `复本落在真实库里面了：${dir}`,
  )
  return dir
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function sha1Text(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex')
}

/** 目录树快照（相对路径 → sha256），用于检查「没写盘 / 只写了预期的文件」。 */
function snapshotTree(dir) {
  const out = {}
  const walk = (relative) => {
    let entries = []
    try {
      entries = fs.readdirSync(path.join(dir, relative), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const rel = relative === '' ? entry.name : path.join(relative, entry.name)
      if (entry.isDirectory()) walk(rel)
      else out[rel] = sha256File(path.join(dir, rel))
    }
  }
  walk('')
  return out
}

/** 真实库需要保持只读的文件：manifest + buckets + usage + tag-registry。 */
function realLibraryHash() {
  const out = {}
  for (const name of ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']) {
    const file = path.join(REAL_DIR, name)
    if (fs.existsSync(file)) out[name] = sha256File(file)
  }
  for (const name of fs.readdirSync(path.join(REAL_DIR, 'buckets')).sort()) {
    if (name.endsWith('.jsonl')) out[`buckets/${name}`] = sha256File(path.join(REAL_DIR, 'buckets', name))
  }
  return out
}

function digestOf(map) {
  const text = Object.entries(map)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, hash]) => `${name}:${hash}`)
    .join('\n')
  return crypto.createHash('sha256').update(text).digest('hex')
}

/** 跑迁移 CLI；返回 {status, stdout, stderr}。 */
function runMigrate(dir, extra = []) {
  return spawnSync(process.execPath, [MIGRATE_TOOL, '--data-dir', dir, ...extra], {
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  })
}

function assertMigrateOk(result, label) {
  assert.equal(result.status, 0, `${label} 退出码 ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
}

/** 从迁移 stdout 里取「族分布」行：[["未分族",144], ...]。 */
function parseDistribution(stdout) {
  const match = stdout.match(/族分布：(\[[^\n]*\])/)
  assert.ok(match !== null, `迁移输出里找不到族分布：\n${stdout}`)
  return new Map(JSON.parse(match[1]))
}

/** 从迁移 stdout 里取最后那段 JSON 报告。 */
function parseMigrateReport(stdout) {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  assert.ok(start >= 0 && end > start, `迁移输出里找不到 JSON 报告：\n${stdout}`)
  try {
    return JSON.parse(stdout.slice(start, end + 1))
  } catch (error) {
    assert.fail(`迁移 JSON 报告解析失败：${error.message}\n${stdout}`)
  }
}

function makeToolsFor(dataDir) {
  return createTools({
    ...ENGINE_CONFIG_DEFAULTS,
    dataDir,
    sessionsRoot: path.join(dataDir, 'sessions'),
    cwd: 'C:/work/realuse',
  }, (definition) => definition)
}

/** manifest.buckets 按族名汇总（唯一事实源：manifest 声明）。 */
function distributionOfManifest(manifest) {
  const out = new Map()
  for (const bucket of manifest.buckets) {
    const family = String(bucket.family || '')
    out.set(family, (out.get(family) || 0) + (Number(bucket.count) || 0))
  }
  return out
}

/** 经验行按族名汇总（未分族用 familyOf 归一）。 */
function distributionOfStore(store) {
  const out = new Map()
  for (const row of store.experiences) {
    const family = familyOf(row)
    out.set(family, (out.get(family) || 0) + 1)
  }
  return out
}

function asSortedEntries(map) {
  return [...map.entries()]
    .map(([family, count]) => [String(family), Number(count)])
    .sort((left, right) => String(left[0]).localeCompare(String(right[0])))
}

function assertDistribution(actual, expected, label) {
  const expectedMap = expected instanceof Map ? expected : new Map(Object.entries(expected))
  assert.deepEqual(asSortedEntries(actual), asSortedEntries(expectedMap), `${label} 族分布不一致：实际 ${JSON.stringify([...actual])}`)
}

function readLines(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

function idsInFile(file) {
  if (!fs.existsSync(file)) return []
  return readLines(file).map((line) => String(JSON.parse(line).id))
}

function libraryJsonlFiles(dir) {
  const out = []
  const root = path.join(dir, 'library')
  let types = []
  try {
    types = fs.readdirSync(root)
  } catch {
    return out
  }
  for (const typeId of types) {
    let names = []
    try {
      names = fs.readdirSync(path.join(root, typeId))
    } catch {
      names = []
    }
    for (const name of names) if (name.endsWith('.jsonl')) out.push(path.join(root, typeId, name))
  }
  return out
}

function libraryBytesOf(dir) {
  return libraryJsonlFiles(dir).reduce((sum, file) => sum + fs.statSync(file).size, 0)
}

/** 旧布局 buckets/ 的字节数与文件数（迁移后仍然保留，做核对时不能把它算成 0）。 */
function bucketStatsOf(dir) {
  let bytes = 0
  let files = 0
  let names = []
  try {
    names = fs.readdirSync(path.join(dir, 'buckets')).filter((name) => name.endsWith('.jsonl'))
  } catch {
    names = []
  }
  for (const name of names) {
    bytes += fs.statSync(path.join(dir, 'buckets', name)).size
    files += 1
  }
  return { bytes, files }
}

/**
 * 分族布局四方对账（真实使用的核心断言）：
 *   1) manifest.buckets 的命名/目录/字节/行数/hash 与实际文件一致；
 *   2) library/ 下的 .jsonl 集合与 manifest 登记集合完全一致（没有孤儿族文件）；
 *   3) 每个分类目录的 `_type.json` / `_index.json` 与 manifest 的该类型桶逐项一致；
 *   4) 行内族键分组计数与 manifest 的 (typeId, family) 汇总一致，未分族条数吻合。
 */
function assertFamilyLayoutConsistent(dir, expected) {
  const manifest = readManifest(dir)
  assert.equal(manifest.layout, FAMILY_LAYOUT, `layout 应为 family，实际 ${manifest.layout}`)
  assert.equal(manifest.schema, FAMILY_SCHEMA, `schema 应为 ${FAMILY_SCHEMA}，实际 ${manifest.schema}`)
  assert.equal(manifest.buckets.length, expected.buckets, `buckets 应为 ${expected.buckets}，实际 ${manifest.buckets.length}`)

  const library = path.join(dir, 'library')
  assert.ok(fs.existsSync(library), `迁移后应存在 library/：${library}`)

  const chunkCounters = new Map()
  const declared = new Map()
  let declaredTotal = 0
  for (const bucket of manifest.buckets) {
    const typeId = String(bucket.typeId || '')
    const family = String(bucket.family || '')
    assert.ok(typeId !== '', `bucket 缺 typeId：${JSON.stringify(bucket)}`)
    assert.ok(family !== '', `bucket 缺 family：${JSON.stringify(bucket)}`)
    const chunkKey = `${typeId}\u0000${family}`
    const chunkIndex = chunkCounters.get(chunkKey) || 0
    chunkCounters.set(chunkKey, chunkIndex + 1)
    assert.equal(bucket.file, familyRelPath(typeId, family, chunkIndex), `bucket 文件名不符合分族命名：${bucket.file}`)
    assert.deepEqual(String(bucket.file).split('/').slice(0, 2), ['library', typeId], `bucket 路径不在对应分类目录：${bucket.file}`)

    const file = path.join(dir, bucket.file)
    assert.ok(fs.existsSync(file), `manifest 登记的族文件不存在：${bucket.file}`)
    const text = fs.readFileSync(file, 'utf8')
    assert.equal(fs.statSync(file).size, Number(bucket.bytes), `族文件字节数与 manifest 不一致：${bucket.file}`)
    const lines = readLines(file)
    assert.equal(lines.length, Number(bucket.count), `族文件行数与 manifest 不一致：${bucket.file}`)
    assert.equal(sha1Text(text), bucket.hash, `族文件 hash 与 manifest 不一致：${bucket.file}`)
    for (const line of lines) {
      assert.equal(familyOf(JSON.parse(line)), family, `族文件里混入了别的族的行：${bucket.file}`)
    }
    assert.equal(declared.has(bucket.file), false, `manifest 重复登记同一文件：${bucket.file}`)
    declared.set(bucket.file, bucket)
    declaredTotal += Number(bucket.count) || 0
  }
  assert.equal(declaredTotal, expected.total, `manifest 声明总条数应为 ${expected.total}，实际 ${declaredTotal}`)

  const actualFiles = libraryJsonlFiles(dir)
    .map((file) => path.relative(dir, file).split(path.sep).join('/'))
    .sort()
  assert.deepEqual(actualFiles, [...declared.keys()].sort(), 'library/ 下的族文件集合与 manifest 登记不一致')

  const typeIds = manifest.types.map((type) => String(type.id)).sort()
  assert.deepEqual(fs.readdirSync(library).sort(), typeIds, 'library/ 分类目录与 manifest.types 不一致')
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const typeDir = path.join(library, typeId)
    const typeBuckets = manifest.buckets.filter((bucket) => String(bucket.typeId) === typeId)
    const names = fs.readdirSync(typeDir).sort()
    assert.equal(names.filter((name) => name.endsWith('.tmp')).length, 0, `${typeId} 目录残留临时文件：${names.join(', ')}`)
    assert.ok(names.includes('_type.json'), `${typeId} 缺 _type.json`)
    assert.ok(names.includes('_index.json'), `${typeId} 缺 _index.json`)
    const expectedNames = ['_index.json', '_type.json', ...typeBuckets.map((bucket) => path.basename(bucket.file))].sort()
    assert.deepEqual(names, expectedNames, `${typeId} 目录出现未登记的文件或缺少族文件`)

    const typeMeta = JSON.parse(fs.readFileSync(path.join(typeDir, '_type.json'), 'utf8'))
    assert.equal(String(typeMeta.typeId), typeId, `${typeId} 的 _type.json typeId 不一致`)
    assert.equal(String(typeMeta.name), String(type.name), `${typeId} 的 _type.json 名称不一致`)

    const index = JSON.parse(fs.readFileSync(path.join(typeDir, '_index.json'), 'utf8'))
    assert.equal(String(index.typeId), typeId, `${typeId} 的 _index.json typeId 不一致`)
    assert.equal(Number(index.total), typeBuckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), `${typeId} 索引 total 不一致`)
    assert.equal(
      Number(index.unfiled),
      typeBuckets.filter((bucket) => bucket.family === '未分族').reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0),
      `${typeId} 索引 unfiled 不一致`,
    )
    assert.equal(index.families.length, typeBuckets.length, `${typeId} 索引族条数与 manifest 不一致`)
    for (const item of index.families) {
      const bucket = typeBuckets.find((candidate) => candidate.file === item.file)
      assert.ok(bucket !== undefined, `${typeId} 索引里有 manifest 没有的文件：${item.file}`)
      assert.equal(item.family, bucket.family, `${item.file} 索引族名与 manifest 不一致`)
      assert.equal(Number(item.count), Number(bucket.count), `${item.file} 索引条数与 manifest 不一致`)
      assert.equal(Number(item.bytes), Number(bucket.bytes), `${item.file} 索引字节数与 manifest 不一致`)
      assert.equal(item.hash, bucket.hash, `${item.file} 索引 hash 与 manifest 不一致`)
    }
  }

  const store = readStore(dir)
  assert.equal(store.experiences.length, expected.total, `readStore 条数应为 ${expected.total}，实际 ${store.experiences.length}`)
  const rowCounts = new Map()
  const declaredCounts = new Map()
  let unfiledRows = 0
  let rowsWithFamily = 0
  for (const row of store.experiences) {
    const family = familyOf(row)
    const key = `${String(row.typeId)}\u0000${family}`
    rowCounts.set(key, (rowCounts.get(key) || 0) + 1)
    if (family === '未分族') unfiledRows += 1
    if (Object.hasOwn(row, 'family')) rowsWithFamily += 1
  }
  for (const bucket of manifest.buckets) {
    const key = `${String(bucket.typeId)}\u0000${String(bucket.family)}`
    declaredCounts.set(key, (declaredCounts.get(key) || 0) + (Number(bucket.count) || 0))
  }
  assert.deepEqual([...rowCounts.entries()].sort(), [...declaredCounts.entries()].sort(), '行内族键分组计数与 manifest 分桶不一致')
  assert.equal(unfiledRows, expected.unfiled, `未分族行数应为 ${expected.unfiled}，实际 ${unfiledRows}`)
  const familyKeyCount = new Set(manifest.buckets.map((bucket) => String(bucket.family))).size
  assert.equal(familyKeyCount, expected.families, `族键个数应为 ${expected.families}，实际 ${familyKeyCount}`)
  assert.equal(rowsWithFamily, expected.total - expected.unfiled, `带 family 字段的行数应为 ${expected.total - expected.unfiled}，实际 ${rowsWithFamily}`)

  return { manifest, store }
}

/** 行级精确相等（按 id 比 JSON 全串，不只是条数/族名）。 */
function assertRowsEqualById(actualStore, expectedStore, label) {
  const expectedById = new Map(expectedStore.experiences.map((row) => [String(row.id), JSON.stringify(row)]))
  const problems = []
  if (expectedById.size !== actualStore.experiences.length) {
    problems.push(`条数不一致：期望 ${expectedById.size}，实际 ${actualStore.experiences.length}`)
  }
  const seen = new Set()
  for (const row of actualStore.experiences) {
    const id = String(row.id)
    if (!expectedById.has(id)) {
      problems.push(`多出 ${id}`)
      continue
    }
    seen.add(id)
    if (JSON.stringify(row) !== expectedById.get(id)) problems.push(`内容不一致 ${id}`)
  }
  for (const id of expectedById.keys()) if (!seen.has(id)) problems.push(`缺少 ${id}`)
  assert.deepEqual(problems, [], `${label}：\n- ${problems.slice(0, 15).join('\n- ')}`)
}

/**
 * 挑 50 条真实意图：先按分类轮转各取一条，再按原顺序补足；同一 intent 只取一次。
 */
function pickRealIntents(store, count) {
  const visible = visibleExperiences(store).filter((row) => String(row.intent || '').trim() !== '' && row.verdict !== 'skipped')
  const groups = new Map()
  for (const row of visible) {
    const typeId = String(row.typeId || '')
    const list = groups.get(typeId) || []
    list.push(row)
    groups.set(typeId, list)
  }
  const picks = []
  const seen = new Set()
  const add = (row) => {
    if (row === undefined) return false
    const intent = String(row.intent).trim()
    if (intent === '' || seen.has(intent)) return false
    seen.add(intent)
    picks.push({ id: String(row.id), intent, family: familyOf(row), typeId: String(row.typeId || '') })
    return true
  }
  let progressed = true
  while (picks.length < count && progressed) {
    progressed = false
    for (const rows of groups.values()) {
      if (picks.length >= count) break
      if (add(rows.shift())) progressed = true
    }
  }
  for (const row of visible) {
    if (picks.length >= count) break
    add(row)
  }
  return picks
}

before(() => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, `前置：真实库应还没迁移（不该有 library/）：${REAL_DIR}`)
  const realManifest = JSON.parse(fs.readFileSync(path.join(REAL_DIR, 'manifest.json'), 'utf8'))
  assert.equal(Number(realManifest.schema), 2, `前置：真实库 schema 应为 2，实际 ${realManifest.schema}`)
  assert.equal(realManifest.layout, undefined, `前置：真实库不应有 layout，实际 ${realManifest.layout}`)
  realHashBefore = realLibraryHash()
  realDigestBefore = digestOf(realHashBefore)
  realManifestShaBefore = sha256File(path.join(REAL_DIR, 'manifest.json'))
  console.log(`[r4-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r4-realuse] 真实库快照 ${Object.keys(realHashBefore).length} 个文件，总 digest=${realDigestBefore.slice(0, 16)}…，manifest sha256=${realManifestShaBefore.slice(0, 16)}…`)
})

test('① 真实库只读复本迁移：374 条 / 41 桶 / 12 族 / 未分族 144；重跑 0 差异、族文件字节不变；四方对账 + 存储用量含 library', { timeout: 180000 }, () => {
  const dir = copyRealLibrary('migrate')
  const usageBefore = readUsage(dir, 20000).length
  const result = runMigrate(dir)
  assertMigrateOk(result, '迁移')
  assert.match(result.stdout, /一致性校验通过（0 差异）/, `迁移一致性校验没通过：\n${result.stdout}\n${result.stderr}`)

  const report = parseMigrateReport(result.stdout)
  assert.equal(report.layout, FAMILY_LAYOUT, `迁移后 layout 不对：${JSON.stringify(report)}`)
  assert.equal(report.schema, FAMILY_SCHEMA, `迁移后 schema 不对：${JSON.stringify(report)}`)
  assert.equal(report.buckets, MIGRATED.buckets, `迁移后 buckets 数不对：${JSON.stringify(report)}`)
  assert.equal(report.families, MIGRATED.families, `迁移后 family 键数不对：${JSON.stringify(report)}`)
  assert.equal(report.unfiled, MIGRATED.unfiled, `迁移后未分族数不对：${JSON.stringify(report)}`)
  assert.equal(report.problemsCount, 0, `迁移报告里有差异：${JSON.stringify(report.problems)}`)

  const distribution = parseDistribution(result.stdout)
  assert.equal([...distribution.values()].reduce((sum, value) => sum + value, 0), MIGRATED.total, `族分布合计不是 ${MIGRATED.total}`)
  assertDistribution(distribution, MIGRATED_DISTRIBUTION, '迁移输出')

  const { manifest, store } = assertFamilyLayoutConsistent(dir, MIGRATED)
  assert.equal(manifest.types.length, 12, `manifest.types 应为 12 个，实际 ${manifest.types.length}`)
  assert.equal(shardsMismatch(dir, manifest), false, '迁移后 manifest 与 library/ 磁盘不一致')
  assertDistribution(distributionOfManifest(manifest), MIGRATED_DISTRIBUTION, '迁移后 manifest')
  assertDistribution(distributionOfStore(store), MIGRATED_DISTRIBUTION, '迁移后经验行')
  assert.equal(readUsage(dir, 20000).length, usageBefore, '迁移改动了 usage.jsonl')

  // 真实使用会重复执行迁移脚本（不确定有没有迁过）：第二次必须 0 差异、且不动任何族文件。
  const treeBefore = snapshotTree(path.join(dir, 'library'))
  const again = runMigrate(dir)
  assertMigrateOk(again, '迁移重跑')
  assert.match(again.stdout, /一致性校验通过（0 差异）/, `迁移重跑一致性校验没通过：\n${again.stdout}`)
  const againReport = parseMigrateReport(again.stdout)
  assert.equal(againReport.buckets, MIGRATED.buckets, `重跑后 buckets 变了：${JSON.stringify(againReport)}`)
  assert.equal(againReport.families, MIGRATED.families, `重跑后 family 键数变了：${JSON.stringify(againReport)}`)
  assert.equal(againReport.unfiled, MIGRATED.unfiled, `重跑后未分族数变了：${JSON.stringify(againReport)}`)
  assert.equal(againReport.problemsCount, 0, `重跑出现差异：${JSON.stringify(againReport.problems)}`)
  const treeAfter = snapshotTree(path.join(dir, 'library'))
  assert.deepEqual(treeAfter, treeBefore, '迁移重跑重写了族文件（应只重写 manifest）')
  assert.equal(readStore(dir).experiences.length, MIGRATED.total, '重跑后经验条数变了')

  // 存储用量口径（真实使用里控制台要显示「库占多少」）：library/ 必须计入。
  // 迁移后旧 buckets/ 仍保留（只读回退一个版本周期），所以 bucketBytes = 旧分片 + 新族文件。
  const libraryBytes = libraryBytesOf(dir)
  const libraryFiles = libraryJsonlFiles(dir).length
  const legacyBuckets = bucketStatsOf(dir)
  const usage = storageUsage(dir)
  assert.ok(libraryBytes > 0, '前置：迁移后 library 下应有族文件')
  assert.equal(
    Number(usage.bucketBytes),
    legacyBuckets.bytes + libraryBytes,
    `storageUsage.bucketBytes=${usage.bucketBytes}，应为旧分片 ${legacyBuckets.bytes} + library ${libraryBytes}（族文件是否计入）`,
  )
  assert.equal(
    Number(usage.bucketFiles),
    legacyBuckets.files + libraryFiles,
    `storageUsage.bucketFiles=${usage.bucketFiles}，应为旧分片 ${legacyBuckets.files} + library ${libraryFiles}`,
  )
  assert.ok(Number(usage.fileCount) >= 1 + legacyBuckets.files + libraryFiles, `storageUsage.fileCount=${usage.fileCount}，至少应为 manifest 1 + 旧分片 ${legacyBuckets.files} + 族文件 ${libraryFiles}`)
  assert.ok(storageBytes(dir) >= legacyBuckets.bytes + libraryBytes, `storageBytes=${storageBytes(dir)}，至少应覆盖旧分片 + library 的 ${legacyBuckets.bytes + libraryBytes}`)
  assert.ok(storageFileCount(dir) >= 1 + legacyBuckets.files + libraryFiles, `storageFileCount=${storageFileCount(dir)}，至少应为 1 + ${legacyBuckets.files + libraryFiles}`)

  session.dir = dir
  session.tools = makeToolsFor(dir)
  console.log(`[r4-realuse] ① 迁移后 ${MIGRATED.total} 条 / ${manifest.buckets.length} 桶 / ${MIGRATED.families} 族（未分族 ${MIGRATED.unfiled}），族分布精确一致：${JSON.stringify([...distribution])}`)
  console.log(`[r4-realuse] ① 迁移重跑 0 差异、族文件 ${Object.keys(treeBefore).length} 个字节不变；library ${libraryFiles} 个文件 / ${libraryBytes} 字节已计入存储用量`)
})

test(`② 迁移后同一工具实例连续 ${RECALL_COUNT} 条真实意图 engram_recall({all:true})：不崩、候选全在库内、不写库`, { timeout: 240000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const store = readStore(dir)
  assert.equal(store.experiences.length, MIGRATED.total)
  const intents = pickRealIntents(store, RECALL_COUNT)
  assert.equal(intents.length, RECALL_COUNT, `真实意图没取够 ${RECALL_COUNT} 条：${intents.length}`)
  assert.equal(new Set(intents.map((item) => item.intent)).size, RECALL_COUNT, `${RECALL_COUNT} 条真实意图有重复`)
  session.recallIntents = intents

  const storeIds = new Set(store.experiences.map((row) => String(row.id)))
  const visibleIds = new Set(
    visibleExperiences(store)
      .filter((row) => row.verdict !== 'skipped')
      .map((row) => String(row.id)),
  )
  const recall = session.tools.find((tool) => tool.name === 'engram_recall')
  assert.ok(recall, '工具面里没有 engram_recall')

  const manifestFile = path.join(dir, 'manifest.json')
  const manifestBefore = fs.readFileSync(manifestFile, 'utf8')
  const treeBefore = snapshotTree(path.join(dir, 'library'))
  const usageBefore = readUsage(dir, 20000).length

  const runs = []
  let totalCandidates = 0
  const startedAt = Date.now()
  for (const item of intents) {
    let out
    try {
      out = recall.execute({ intent: item.intent, limit: LIMIT, all: true }, EXEC)
    } catch (error) {
      assert.fail(`engram_recall 崩溃（第 ${runs.length + 1} 条，意图 ${item.id}「${item.intent.slice(0, 40)}」）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `召回没有返回对象：${item.id}`)
    assert.ok(Array.isArray(out.candidates), `召回 candidates 不是数组：${item.id}`)
    assert.ok(out.candidates.length <= LIMIT, `召回候选超过 limit：${item.id} 返回 ${out.candidates.length}`)
    assert.ok(out.candidates.length >= 1, `真实意图召回 0 条：${item.id}「${item.intent.slice(0, 40)}」`)
    for (const candidate of out.candidates) {
      assert.ok(Array.isArray(candidate.evidence) && candidate.evidence.length > 0, `候选缺 evidence：${item.id}`)
      const evidenceId = String((candidate.evidence[0] || {}).id || '')
      assert.ok(evidenceId !== '', `候选 evidence[0].id 为空：${item.id}`)
      assert.ok(storeIds.has(evidenceId), `候选证据 id 不在库里：${evidenceId}（查询 ${item.id}）`)
      assert.ok(visibleIds.has(evidenceId), `候选证据 id 不在可见经验里：${evidenceId}（查询 ${item.id}）`)
      assert.equal(typeof candidate.action, 'string', `候选缺 action：${evidenceId}`)
      assert.equal(typeof candidate.advantage, 'number', `候选 advantage 不是数字：${evidenceId}`)
      assert.equal(typeof candidate.support, 'number', `候选 support 不是数字：${evidenceId}`)
    }
    totalCandidates += out.candidates.length
    runs.push({ id: item.id, family: item.family, candidates: out.candidates.length })
  }
  const elapsedMs = Date.now() - startedAt
  assert.ok(totalCandidates >= RECALL_COUNT, `${RECALL_COUNT} 次召回总候选过少：${totalCandidates}`)

  // 召回只追加 usage；不重写经验库（manifest 与 library/ 一个字节都不变）。
  const usageAfter = readUsage(dir, 20000)
  assert.equal(usageAfter.length - usageBefore, RECALL_COUNT, `${RECALL_COUNT} 次召回应追加 ${RECALL_COUNT} 行 usage，实际 ${usageAfter.length - usageBefore}`)
  for (const row of usageAfter.slice(usageBefore)) {
    assert.equal(row.tool, 'engram_recall', `usage 行不是 engram_recall：${JSON.stringify(row).slice(0, 200)}`)
  }
  assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, '召回改写了 manifest.json')
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), treeBefore, '召回重写了 library/ 下的文件')
  assert.equal(readStore(dir).experiences.length, MIGRATED.total, '召回后经验条数变了')
  assert.equal(shardsMismatch(dir, readManifest(dir)), false, '召回后 manifest 与 library/ 磁盘不一致')

  const zero = runs.filter((run) => run.candidates === 0)
  assert.equal(zero.length, 0, `有 ${zero.length} 条真实意图召回 0 条：${JSON.stringify(zero.slice(0, 5))}`)
  const familySample = [...new Set(runs.map((run) => run.family))]
  console.log(`[r4-realuse] ② ${RECALL_COUNT} 条真实意图全部不崩（耗时 ${elapsedMs}ms），总候选 ${totalCandidates}，覆盖 ${familySample.length} 个族键：${JSON.stringify(familySample)}`)
  console.log(`[r4-realuse] ② 召回后仍 ${MIGRATED.total} 条、manifest/library 未改写、usage 追加 ${RECALL_COUNT} 行；样本：${JSON.stringify(runs.slice(0, 5))}`)
})

test(`③ 连记 ${RECORD_COUNT} 条（含显式 family）：显式族优先、只重写目标族文件、删 manifest 后逐条相等重建`, { timeout: 240000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const before = readStore(dir)
  assert.equal(before.experiences.length, MIGRATED.total)
  const manifestBefore = readManifest(dir)
  const devType = manifestBefore.types.find((type) => String(type.name) === '开发')
  assert.ok(devType !== undefined, '真实库里找不到「开发」分类，无法验证继续记账')
  const devTypeId = String(devType.id)
  const devBucketsBefore = manifestBefore.buckets.filter((bucket) => String(bucket.typeId) === devTypeId)
  const devFamilyCountBefore = new Map(devBucketsBefore.map((bucket) => [String(bucket.family), Number(bucket.count) || 0]))
  const devTotalBefore = devBucketsBefore.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  const devUnfiledBefore = devFamilyCountBefore.get('未分族') || 0
  assertDistribution(distributionOfManifest(manifestBefore), MIGRATED_DISTRIBUTION, '记账前 manifest')
  assert.ok(devFamilyCountBefore.has('校验'), '前置：真实「开发」分类下应有「校验」族，才能验证「显式族 vs 动作标签」')
  assert.ok(devFamilyCountBefore.has('未分族'), '前置：真实「开发」分类下应有「未分族」')

  // 5 条记录里 3 个新族（两个显式族名真实库里没有 + 超长族名），先确认没猜错。
  const newFamilies = RECORD_CASES
    .map((item) => item.expectFamily)
    .filter((family) => family !== '未分族' && !devFamilyCountBefore.has(family))
  assert.equal(newFamilies.length, 3, `预期 3 个新族（发布核对 / 部署/发布 检查 / 超长族名），实际 ${JSON.stringify(newFamilies)}`)
  const expectedBuckets = MIGRATED.buckets + newFamilies.length
  const expectedFamilies = MIGRATED.families + newFamilies.length
  const expectedTotal = MIGRATED.total + RECORD_COUNT
  const expectedUnfiled = MIGRATED.unfiled + 1
  const expectedDistribution = new Map(Object.entries(MIGRATED_DISTRIBUTION))
  for (const item of RECORD_CASES) {
    expectedDistribution.set(item.expectFamily, (expectedDistribution.get(item.expectFamily) || 0) + 1)
  }

  const record = session.tools.find((tool) => tool.name === 'engram_record')
  assert.ok(record, '工具面里没有 engram_record')
  const treeBefore = snapshotTree(path.join(dir, 'library'))

  const receipts = []
  for (const item of RECORD_CASES) {
    const args = {
      intent: item.intent,
      action: item.action,
      outcome: item.outcome,
      typeName: '开发',
      context: item.context,
      ...(item.family === undefined ? {} : { family: item.family }),
    }
    const out = record.execute(args, EXEC)
    assert.ok(out !== null && typeof out === 'object', `engram_record 没返回回执：${item.intent}`)
    assert.ok(typeof out.id === 'string' && out.id !== '', `engram_record 回执缺 id：${JSON.stringify(out).slice(0, 200)}`)
    assert.equal(out.action, 'added', `新意图应新增而不是合并/取代：${item.intent} → ${out.action}`)
    assert.equal(String(out.typeName), '开发', `记录落到别的分类：${out.typeName}`)
    receipts.push({ ...out, case: item })
  }
  assert.equal(new Set(receipts.map((item) => String(item.id))).size, RECORD_COUNT, `${RECORD_COUNT} 条记录拿到了重复 id`)
  session.receipts = receipts

  // 不丢：379 条；5 条新行都在；族键按显式 family（无族才落未分族）。
  const after = readStore(dir)
  assert.equal(after.experiences.length, expectedTotal, `记账后应为 ${expectedTotal} 条，实际 ${after.experiences.length}`)
  const afterById = new Map(after.experiences.map((row) => [String(row.id), row]))
  for (const receipt of receipts) {
    const row = afterById.get(String(receipt.id))
    assert.ok(row !== undefined, `读回缺少刚记录的 id：${receipt.id}`)
    assert.equal(String(row.typeId), devTypeId, `新记录 typeId 不对：${row.typeId}`)
    assert.equal(familyOf(row), receipt.case.expectFamily, `${receipt.case.note}：族键应取「${receipt.case.expectFamily}」，实际 ${familyOf(row)}`)
    if (receipt.case.expectFamily === '未分族') {
      assert.equal(Object.hasOwn(row, 'family'), false, `无族记录不应写 family 字段：${JSON.stringify(row.family)}`)
    } else {
      assert.equal(row.family, receipt.case.expectFamily, `行内 family 应精确保留「${receipt.case.expectFamily}」，实际 ${JSON.stringify(row.family)}`)
    }
    assert.equal(row.intent, receipt.case.intent, `新记录 intent 被改写：${row.intent}`)
    const rel = familyRelPath(devTypeId, receipt.case.expectFamily)
    const file = path.join(dir, rel)
    assert.ok(fs.existsSync(file), `族文件没有生成：${rel}`)
    assert.ok(idsInFile(file).includes(String(receipt.id)), `新记录没有落进族文件 ${rel}`)
  }
  // 显式族优先于动作标签：第 1 条 context 里有动作标签「提交」，但族必须是「校验」。
  const first = afterById.get(String(receipts[0].id))
  assert.equal(familyOf(first), '校验', '显式 family 没有压过 context 里的动作标签「提交」')
  assert.ok(!idsInFile(path.join(dir, familyRelPath(devTypeId, '提交'))).includes(String(first.id)), '按显式族记录却落进了动作标签族文件')

  // 布局与 manifest/_index 在写入后仍然对账（44 桶 / 15 族键 / 未分族 145）。
  const afterExpected = { total: expectedTotal, buckets: expectedBuckets, families: expectedFamilies, unfiled: expectedUnfiled }
  const { manifest: manifestAfter } = assertFamilyLayoutConsistent(dir, afterExpected)
  assert.equal(shardsMismatch(dir, manifestAfter), false, '记账后 manifest 与 library/ 磁盘不一致')
  assertDistribution(distributionOfManifest(manifestAfter), expectedDistribution, '记账后 manifest')
  assertDistribution(distributionOfStore(after), expectedDistribution, '记账后经验行')

  const devIndex = JSON.parse(fs.readFileSync(path.join(dir, 'library', devTypeId, '_index.json'), 'utf8'))
  assert.equal(Number(devIndex.total), devTotalBefore + RECORD_COUNT, '开发分类索引 total 没有增加 5')
  assert.equal(Number(devIndex.unfiled), devUnfiledBefore + 1, '开发分类索引 unfiled 没有增加 1')
  for (const family of newFamilies) {
    const entry = devIndex.families.find((item) => item.family === family)
    assert.ok(entry !== undefined, `开发分类索引里没有新族「${family}」`)
    assert.equal(Number(entry.count), 1, `新族「${family}」索引条数应为 1，实际 ${entry.count}`)
    assert.ok(fs.existsSync(path.join(dir, entry.file)), `索引登记的新族文件不存在：${entry.file}`)
  }
  assert.equal(devIndex.families.length, devBucketsBefore.length + newFamilies.length, '开发分类索引族条数不对')

  // 只写该写的：新增 3 个族文件、更新「开发」_index 与「校验」「未分族」两个既有族文件；其余族文件一个字节不变。
  const treeAfter = snapshotTree(path.join(dir, 'library'))
  const added = Object.keys(treeAfter).filter((key) => treeBefore[key] === undefined)
  const removed = Object.keys(treeBefore).filter((key) => treeAfter[key] === undefined)
  const changed = Object.keys(treeAfter).filter((key) => treeBefore[key] !== undefined && treeBefore[key] !== treeAfter[key])
  const newFileKeys = newFamilies
    .map((family) => path.join(devTypeId, path.basename(familyRelPath(devTypeId, family))))
    .sort()
  const allowedChanged = new Set([
    path.join(devTypeId, '_index.json'),
    path.join(devTypeId, path.basename(familyRelPath(devTypeId, '校验'))),
    path.join(devTypeId, path.basename(familyRelPath(devTypeId, '未分族'))),
  ])
  assert.deepEqual(removed, [], `记账删掉了族文件：${removed.join(', ')}`)
  assert.deepEqual(added.sort(), newFileKeys, `新增文件应只有 3 个新族文件，实际：${added.join(', ')}`)
  for (const key of changed) {
    assert.ok(allowedChanged.has(key), `未触碰的族文件被重写了：${key}`)
  }

  // 删 manifest 重建（真实使用里 Git 合并最容易丢 manifest）：逐条相等，族名/类型名完整恢复。
  const reloadA = newTempDir('exp0270-r4-reload-manifest-')
  fs.cpSync(dir, reloadA, { recursive: true })
  fs.rmSync(path.join(reloadA, 'manifest.json'))
  const reloadedA = readStore(reloadA)
  assert.equal(reloadedA.experiences.length, expectedTotal, `删 manifest 重建后应为 ${expectedTotal} 条，实际 ${reloadedA.experiences.length}`)
  assertRowsEqualById(reloadedA, after, '删 manifest 重建')
  const rebuiltA = readManifest(reloadA)
  assert.equal(rebuiltA.layout, FAMILY_LAYOUT, '重建后 layout 不是 family')
  assert.equal(rebuiltA.schema, FAMILY_SCHEMA, '重建后 schema 不是 3')
  assert.equal(rebuiltA.buckets.length, expectedBuckets, `重建后 buckets 应为 ${expectedBuckets}，实际 ${rebuiltA.buckets.length}`)
  assertDistribution(distributionOfManifest(rebuiltA), expectedDistribution, '重建后 manifest')
  assert.deepEqual(
    new Set(rebuiltA.buckets.map((bucket) => String(bucket.family))),
    new Set(manifestAfter.buckets.map((bucket) => String(bucket.family))),
    '重建后族名集合与重建前不一致（族名不精确）',
  )
  assert.equal(shardsMismatch(reloadA, rebuiltA), false, '重建后 manifest 与 library/ 不一致')
  const rebuiltTypeNames = new Map(rebuiltA.types.map((type) => [String(type.id), String(type.name)]))
  const expectedTypeNames = new Map(manifestBefore.types.map((type) => [String(type.id), String(type.name)]))
  assert.deepEqual(rebuiltTypeNames, expectedTypeNames, '重建后类型名与重建前不一致')
  assert.equal(rebuiltTypeNames.size, 12, `重建后类型数应为 12，实际 ${rebuiltTypeNames.size}`)
  // 超长族名/带斜杠族名在重建后必须逐字保真（不能退化成文件名里的清洗名）。
  const rebuiltById = new Map(reloadedA.experiences.map((row) => [String(row.id), row]))
  for (const receipt of receipts) {
    assert.equal(
      familyOf(rebuiltById.get(String(receipt.id))),
      receipt.case.expectFamily,
      `重建后新记录「${receipt.case.key}」的族名不保真：期望「${receipt.case.expectFamily}」，实际「${familyOf(rebuiltById.get(String(receipt.id)))}」`,
    )
  }

  // 旧 buckets/ 被清理后再重建：分族布局自己就是事实源。
  const reloadB = newTempDir('exp0270-r4-reload-buckets-')
  fs.cpSync(dir, reloadB, { recursive: true })
  fs.rmSync(path.join(reloadB, 'manifest.json'))
  fs.rmSync(path.join(reloadB, 'buckets'), { recursive: true, force: true })
  const reloadedB = readStore(reloadB)
  assert.equal(reloadedB.experiences.length, expectedTotal, `删 manifest + buckets 重建后应为 ${expectedTotal} 条，实际 ${reloadedB.experiences.length}`)
  assertRowsEqualById(reloadedB, after, '删 manifest + buckets 重建')
  const rebuiltB = readManifest(reloadB)
  assert.equal(rebuiltB.layout, FAMILY_LAYOUT, '删 buckets 重建后 layout 不是 family')
  assert.equal(rebuiltB.buckets.length, expectedBuckets, `删 buckets 重建后 buckets 应为 ${expectedBuckets}，实际 ${rebuiltB.buckets.length}`)
  assert.equal(shardsMismatch(reloadB, rebuiltB), false, '删 buckets 重建后 manifest 与 library/ 不一致')

  // 刚记的经验能被真实召回取到（不是只写盘、检索看不见）。
  const recall = session.tools.find((tool) => tool.name === 'engram_recall')
  for (const receipt of receipts) {
    const out = recall.execute({ intent: receipt.case.intent, limit: 8, all: true }, EXEC)
    assert.ok(Array.isArray(out.candidates) && out.candidates.length > 0, `新记录召回 0 条：${receipt.case.intent}`)
    const ids = out.candidates.map((candidate) => String((candidate.evidence[0] || {}).id || ''))
    assert.ok(ids.includes(String(receipt.id)), `新记录没被自己意图的召回取到：${receipt.id} / [${ids.join(', ')}]`)
  }

  console.log(`[r4-realuse] ③ 记账后 ${after.experiences.length} 条 / ${manifestAfter.buckets.length} 桶 / ${expectedFamilies} 族；新增族文件 ${added.join('、')}`)
  console.log(`[r4-realuse] ③ ${RECORD_COUNT} 条新记录：${JSON.stringify(receipts.map((item) => ({ id: item.id, family: item.case.expectFamily, intent: item.case.intent.slice(0, 18) })))}`)
  console.log(`[r4-realuse] ③ 未触碰族文件 ${Object.keys(treeAfter).length - added.length - changed.length} 个字节不变；删 manifest / 删 manifest+buckets 两次重建均 ${expectedTotal} 条逐条相等`)
})

test('④ 真实使用的「重新归档」：同一意图重记时显式给新族，族键应跟着改（当前实现静默忽略 → 缺陷 R4-D1）', { timeout: 120000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  assert.equal(session.receipts.length, RECORD_COUNT, '前置：③ 没有完成 5 条记录')
  const dir = session.dir
  const target = session.receipts[0]
  const nextFamily = '归档'
  const manifestBefore = readManifest(dir)
  const devType = manifestBefore.types.find((type) => String(type.name) === '开发')
  const devTypeId = String(devType.id)
  const countOf = (family) => manifestBefore.buckets
    .filter((bucket) => String(bucket.typeId) === devTypeId && String(bucket.family) === family)
    .reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  const oldFamilyCountBefore = countOf(target.case.expectFamily)
  assert.ok(!manifestBefore.buckets.some((bucket) => String(bucket.typeId) === devTypeId && String(bucket.family) === nextFamily), '前置：新族名「归档」在开发分类下已存在，换一个')

  const record = session.tools.find((tool) => tool.name === 'engram_record')
  const out = record.execute({
    intent: target.case.intent,
    action: target.case.action,
    outcome: 'success',
    typeName: '开发',
    context: target.case.context,
    family: nextFamily,
  }, EXEC)

  const problems = []
  if (out.action !== 'updated') problems.push(`同一意图重记应就地更新（updated），实际 action=${out.action}`)
  if (String(out.id) !== String(target.id)) problems.push(`重记应命中同一 id，实际 ${out.id} ≠ ${target.id}`)
  const after = readStore(dir)
  const row = after.experiences.find((item) => String(item.id) === String(target.id))
  if (row === undefined) {
    problems.push('重记后读回不到原 id')
  } else {
    const actualFamily = familyOf(row)
    if (actualFamily !== nextFamily) {
      problems.push(`显式 family=「${nextFamily}」被忽略：行内族键仍是「${actualFamily}」（重记前的族「${target.case.expectFamily}」）`)
    }
    if (Object.hasOwn(row, 'family') && row.family !== nextFamily) {
      problems.push(`行内 family 字段仍是「${row.family}」，不是显式给的「${nextFamily}」`)
    }
  }
  const targetFile = path.join(dir, familyRelPath(devTypeId, nextFamily))
  if (!fs.existsSync(targetFile)) problems.push(`新族文件没有生成：${familyRelPath(devTypeId, nextFamily)}`)
  if (!idsInFile(targetFile).includes(String(target.id))) problems.push(`原经验没有移动到「${nextFamily}」族文件里`)
  if (idsInFile(path.join(dir, familyRelPath(devTypeId, target.case.expectFamily))).includes(String(target.id))) {
    problems.push(`原经验仍留在旧族「${target.case.expectFamily}」的文件里（没有搬走）`)
  }
  const manifestAfter = readManifest(dir)
  const newFamilyCount = manifestAfter.buckets
    .filter((bucket) => String(bucket.typeId) === devTypeId && String(bucket.family) === nextFamily)
    .reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  const oldFamilyCountAfter = manifestAfter.buckets
    .filter((bucket) => String(bucket.typeId) === devTypeId && String(bucket.family) === target.case.expectFamily)
    .reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  if (newFamilyCount !== 1) problems.push(`manifest 里「${nextFamily}」族计数应为 1，实际 ${newFamilyCount}`)
  if (oldFamilyCountAfter !== oldFamilyCountBefore - 1) {
    problems.push(`manifest 里旧族「${target.case.expectFamily}」计数应 ${oldFamilyCountBefore - 1}，实际 ${oldFamilyCountAfter}（没有搬走）`)
  }
  assert.deepEqual(problems, [], `重新归档失败（显式 family 在就地更新路径被忽略）：\n- ${problems.join('\n- ')}`)

  console.log(`[r4-realuse] ④ 重新归档成功：${target.id} 从「${target.case.expectFamily}」迁到「${nextFamily}」`)
})

test('⑤ 真实使用的超长族名：两个只在第 61 字不同的显式族名不得被静默并成同一族（当前实现截断 → 缺陷 R4-D2）', { timeout: 120000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const familyA = `${LONG_PREFIX}甲`
  const familyB = `${LONG_PREFIX}乙`
  assert.ok(familyA.length > 60 && familyB.length > 60, '前置：两个族名必须都超过 60 字')
  assert.notEqual(familyA, familyB)
  assert.equal(familyA.slice(0, 60), familyB.slice(0, 60), '前置：两个族名应只在第 61 字不同')

  const record = session.tools.find((tool) => tool.name === 'engram_record')
  let receiptA = null
  let receiptB = null
  let errorA = null
  let errorB = null
  try {
    receiptA = record.execute({ intent: '用超长族名记录发布流程第一轮检查', action: '记录第一轮超长族检查', outcome: 'success', typeName: '开发', family: familyA }, EXEC)
  } catch (error) {
    errorA = error
  }
  try {
    receiptB = record.execute({ intent: '用超长族名记录发布流程第二轮检查', action: '记录第二轮超长族检查', outcome: 'success', typeName: '开发', family: familyB }, EXEC)
  } catch (error) {
    errorB = error
  }

  // 显式拒绝（报错说清「族名太长」）是可接受的；静默截断/合并不可接受。
  if (errorA !== null || errorB !== null) {
    const problems = []
    for (const [label, error] of [['第一条', errorA], ['第二条', errorB]]) {
      if (error === null) {
        problems.push(`${label}记录被接受、另一条被拒绝：同一族名规则下行为不一致（拒绝必须两条都拒绝）`)
        continue
      }
      const message = String(error && error.message ? error.message : error)
      if (!/族|family|长度|字符|60/i.test(message)) problems.push(`${label}被拒绝但报错说不清原因：${message}`)
    }
    assert.deepEqual(problems, [], `超长族名被拒绝时没有给出可理解的提示：\n- ${problems.join('\n- ')}`)
    console.log(`[r4-realuse] ⑤ 超长显式族名被明确拒绝（${String((errorA || errorB).message).slice(0, 80)}），未静默合并`)
    return
  }

  const store = readStore(dir)
  const rowA = store.experiences.find((row) => String(row.id) === String(receiptA.id))
  const rowB = store.experiences.find((row) => String(row.id) === String(receiptB.id))
  assert.ok(rowA !== undefined && rowB !== undefined, '读回不到两条超长族名记录')

  const problems = []
  if (rowA.family !== familyA) problems.push(`第一条记录的行内族名被改写成「${rowA.family}」（应为完整「${familyA}」，长度 ${familyA.length}）`)
  if (rowB.family !== familyB) problems.push(`第二条记录的行内族名被改写成「${rowB.family}」（应为完整「${familyB}」，长度 ${familyB.length}）`)
  if (familyOf(rowA) === familyOf(rowB)) problems.push(`两个不同的显式族名被并成同一族「${familyOf(rowA)}」（第 61 字之后的信息丢失）`)
  const manifest = readManifest(dir)
  const devTypeId = String(manifest.types.find((type) => String(type.name) === '开发').id)
  const families = manifest.buckets.filter((bucket) => String(bucket.typeId) === devTypeId).map((bucket) => String(bucket.family))
  if (!families.includes(familyA)) problems.push(`manifest 里找不到族「${familyA}」`)
  if (!families.includes(familyB)) problems.push(`manifest 里找不到族「${familyB}」`)
  assert.deepEqual(problems, [], `超长显式族名被静默截断/合并：\n- ${problems.join('\n- ')}`)

  console.log(`[r4-realuse] ⑤ 两个超长族名各自成族：${familyA.length} 字 / ${familyB.length} 字`)
})

test('⑥ 全程真实库只读：manifest/buckets/usage/tag-registry sha256 前后一致，真实库未出现 library/', () => {
  const realManifestShaAfter = sha256File(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(realManifestShaAfter, realManifestShaBefore, '真实库 manifest.json 被改动了')
  assert.deepEqual(realLibraryHash(), realHashBefore, '真实库的 manifest/buckets/usage/tag-registry 被改动了')
  const realDigestAfter = digestOf(realLibraryHash())
  assert.equal(realDigestAfter, realDigestBefore, '真实库整树摘要变了')
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, '真实库里出现了迁移产物 library/')

  const realManifest = JSON.parse(fs.readFileSync(path.join(REAL_DIR, 'manifest.json'), 'utf8'))
  assert.equal(Number(realManifest.schema), 2, `真实库 schema 被改成 ${realManifest.schema}`)
  assert.equal(realManifest.layout, undefined, `真实库 layout 被改成 ${realManifest.layout}`)

  console.log(`[r4-realuse] ⑥ 真实库 ${Object.keys(realHashBefore).length} 个文件 sha256 前后一致；digest=${realDigestAfter.slice(0, 16)}…；manifest=${realManifestShaAfter.slice(0, 16)}…；schema=2、无 library/`)
})

after(() => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 临时目录清不掉不影响结论
    }
  }
})
