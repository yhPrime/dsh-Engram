/**
 * 0.27.0 P0 · R5 · 模拟真实使用：真实库只读复本上的一整天
 *
 * 被测：HEAD 8841f32「P0 分族存储 + R1~R4 缺陷修复收口」。
 * 布局：`.exp/library/<typeId 清洗>/<清洗族名~sha1前8>[.N].jsonl` + `_type.json` / `_index.json`；
 * manifest schema 3 / layout "family"；读路径仍走 manifest.buckets，形状不变。
 *
 * 本文件只做「真实使用」验收，数据全部来自真实库 `C:/Users/yh/WorkDeepSeek/.exp` 的只读复本：
 *   ① 迁移：374 条 / 41 桶 / 12 族 / 未分族 144；重跑 0 差异、族文件字节不变；
 *      四方对账（manifest ↔ library/ ↔ _index.json ↔ 行内族键）+ 存储用量含 library；
 *   ② 迁移后换一个工具实例（模拟重启/另一个窗口）连续 50 条真实意图 engram_recall({all:true})：
 *      不崩、候选证据都在库内、只追加 usage、不写 manifest / 族文件；
 *   ③ 同一个复本连记 5 条真实记账（显式 family / 由动作标签推导 / 无族 / 超长族名 / 含斜杠族名）：
 *      族键精确、文件落对、只重写目标族文件、旧行一条不丢；另一个窗口实例能立刻召回这 5 条；
 *   ④ 删 manifest 重建：逐条（按 id 全字段）相等、类型名/族名完整恢复、族文件字节不变；
 *      再把旧 buckets/ 也删掉重建，结果仍逐条相等；重建后继续记账不坏布局；
 *   ⑤ 全程真实库只读：manifest / buckets / usage / tag-registry sha256 前后一致，真实库不出现 library/。
 *
 * 纪律：
 *   - 不 commit、不改版本号、不改 kernel/ui/client 源码；
 *   - 真实库只读，所有写入都发生在 os.tmpdir() 复本；
 *   - 只用公开入口（readStore / readManifest / readUsage / shardsMismatch / storage* / createTools / 迁移 CLI）。
 *
 * Run: node --test kernel/tests/iter-0270-r5-realuse.test.mjs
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
const SESSION_ID = 'sess-0270-r5-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/realuse' } } } }
const ANOTHER_EXEC = { agent: { id: 'sess-0270-r5-realuse-window2', session: { header: { cwd: 'C:/work/realuse2' } } } }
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

const LONG_FAMILY = '超长族名' + '测'.repeat(70)
const SLASH_FAMILY_RAW = ' 部署/发布 检查 '
const SLASH_FAMILY = '部署/发布 检查'

/**
 * 5 条真实记账用例：显式 / 推导 / 无族 / 超长 / 含斜杠，全部落真实库已有的「开发」分类，
 * 避免新增类型污染对账；每条意图都与库里已有行不同，期望 action=added。
 */
const RECORD_CASES = [
  {
    key: 'explicit',
    intent: '按核对清单逐项确认分族布局迁移后的族分布口径',
    action: '逐项核对迁移输出与族分布',
    outcome: 'success',
    context: ['代码', '提交'],
    family: '校验',
    expectFamily: '校验',
    note: '显式 family=校验，context 里还有动作标签「提交」；显式族必须优先',
  },
  {
    key: 'derived',
    intent: '不显式给族键，按动作标签推导族并落对文件',
    action: '按动作标签推导族记录',
    outcome: 'success',
    context: ['代码', '推送'],
    family: undefined,
    expectFamily: '推送',
    note: '无 family，靠 context 第一个动作面标签推导出「推送」（开发分类下原本没有该族）',
  },
  {
    key: 'unfiled',
    intent: '顺手记一条只有对象标签没有动作标签的临时观察',
    action: '写一条无族观察',
    outcome: 'unknown',
    context: ['代码'],
    family: undefined,
    expectFamily: '未分族',
    note: '无 family 且没有动作标签：不写 family 字段，落未分族',
  },
  {
    key: 'long',
    intent: '把一次超长命名的长期检查过程完整记录下来',
    action: '记录超长命名检查过程',
    outcome: 'success',
    context: ['代码'],
    family: LONG_FAMILY,
    expectFamily: LONG_FAMILY,
    note: '超长族名（74 字）行内与索引要完整保真，文件名侧 40 字 + 哈希兜底',
  },
  {
    key: 'slash',
    intent: '部署到发布环境前检查构建产物与运行配置',
    action: '部署前检查产物与运行配置',
    outcome: 'success',
    context: ['代码'],
    family: SLASH_FAMILY_RAW,
    expectFamily: SLASH_FAMILY,
    note: '族名带斜杠与首尾空格：文件名清洗，行内与索引保留原族名（去掉首尾空格）',
  },
]

const tmpDirs = new Set()
const session = { dir: null, tools: null, receipts: [], recallIntents: [], baseline: null }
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
  const dir = newTempDir(`exp0270-r5-${tag}-`)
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

/** 只快照 library/ 下的族 .jsonl（重建不应该重写它们）。 */
function familyJsonlSnapshot(dir) {
  const out = {}
  for (const file of libraryJsonlFiles(dir)) {
    out[path.relative(dir, file).split(path.sep).join('/')] = sha256File(file)
  }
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

function toolOf(tools, name) {
  const tool = tools.find((candidate) => candidate.name === name)
  assert.ok(tool, `工具面里没有 ${name}`)
  return tool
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

/** 按 id 比较两份行集合里「旧行」是否完全没被改写。 */
function assertRowsUnchangedById(afterStore, beforeStore, label) {
  const afterById = new Map(afterStore.experiences.map((row) => [String(row.id), JSON.stringify(row)]))
  const problems = []
  for (const row of beforeStore.experiences) {
    const id = String(row.id)
    if (!afterById.has(id)) {
      problems.push(`缺行 ${id}`)
      continue
    }
    if (afterById.get(id) !== JSON.stringify(row)) problems.push(`旧行被改写 ${id}`)
  }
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
  console.log(`[r5-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r5-realuse] 真实库快照 ${Object.keys(realHashBefore).length} 个文件，总 digest=${realDigestBefore.slice(0, 16)}…，manifest sha256=${realManifestShaBefore.slice(0, 16)}…`)
})

test('① 真实库只读复本迁移：374 条 / 41 桶 / 12 族 / 未分族 144；重跑 0 差异、族文件字节不变；四方对账 + 存储用量含 library', { timeout: 180000 }, () => {
  const dir = copyRealLibrary('migrate')
  const usageBefore = readUsage(dir, 20000).length
  const bucketTreeBefore = snapshotTree(path.join(dir, 'buckets'))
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
  assert.deepEqual(snapshotTree(path.join(dir, 'buckets')), bucketTreeBefore, '迁移改写了旧 buckets/（应只写 library/ 与 manifest）')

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
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), treeBefore, '迁移重跑重写了族文件（应只重写 manifest）')
  assert.equal(readStore(dir).experiences.length, MIGRATED.total, '重跑后经验条数变了')

  // 存储用量口径（真实使用里控制台要显示「库占多少」）：library/ 必须计入。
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
  session.baseline = { store, manifest }
  console.log(`[r5-realuse] ① 迁移后 ${MIGRATED.total} 条 / ${manifest.buckets.length} 桶 / ${MIGRATED.families} 族（未分族 ${MIGRATED.unfiled}），族分布精确一致：${JSON.stringify([...distribution])}`)
  console.log(`[r5-realuse] ① 迁移重跑 0 差异、族文件 ${Object.keys(treeBefore).length} 个字节不变；library ${libraryFiles} 个文件 / ${libraryBytes} 字节已计入存储用量`)
})

test(`② 迁移后换一个工具实例（模拟重启/另一窗口）连续 ${RECALL_COUNT} 条真实意图 engram_recall({all:true})：不崩、候选全在库内、不写库`, { timeout: 240000 }, () => {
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
  // 重新 createTools：模拟插件重启 / 另一个窗口，读路径从磁盘重建。
  const recallTools = makeToolsFor(dir)
  const recall = toolOf(recallTools, 'engram_recall')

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
  console.log(`[r5-realuse] ② ${RECALL_COUNT} 条真实意图全部不崩（耗时 ${elapsedMs}ms），总候选 ${totalCandidates}，覆盖 ${familySample.length} 个族键：${JSON.stringify(familySample)}`)
  console.log(`[r5-realuse] ② 召回后仍 ${MIGRATED.total} 条、manifest/library 未改写、usage 追加 ${RECALL_COUNT} 行；样本：${JSON.stringify(runs.slice(0, 5))}`)
})

test(`③ 连记 ${RECORD_COUNT} 条真实记账（显式/推导/无族/超长/含斜杠）：族键精确、只重写目标族文件、旧行一条不丢、另一窗口立刻可见`, { timeout: 240000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const before = readStore(dir)
  assert.equal(before.experiences.length, MIGRATED.total)
  const manifestBefore = readManifest(dir)
  const baselineDistribution = distributionOfManifest(manifestBefore)
  assertDistribution(baselineDistribution, MIGRATED_DISTRIBUTION, '记账前 manifest')

  const devType = manifestBefore.types.find((type) => String(type.name) === '开发')
  assert.ok(devType !== undefined, '真实库里找不到「开发」分类，无法验证继续记账')
  const devTypeId = String(devType.id)
  const devBucketsBefore = manifestBefore.buckets.filter((bucket) => String(bucket.typeId) === devTypeId)
  const devFamilyCountBefore = new Map(devBucketsBefore.map((bucket) => [String(bucket.family), Number(bucket.count) || 0]))
  const devTotalBefore = devBucketsBefore.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  const devUnfiledBefore = devFamilyCountBefore.get('未分族') || 0
  assert.ok(devFamilyCountBefore.has('校验'), '前置：真实「开发」分类下应有「校验」族，才能验证显式族优先于动作标签')
  assert.ok(devFamilyCountBefore.has('未分族'), '前置：真实「开发」分类下应有「未分族」')
  assert.equal(devFamilyCountBefore.has('推送'), false, '前置：「开发」分类下原本不应有「推送」族，才能验证推导族会新建族文件')
  const devIndexBefore = JSON.parse(fs.readFileSync(path.join(dir, 'library', devTypeId, '_index.json'), 'utf8'))
  assert.equal(Number(devIndexBefore.total), devTotalBefore, '前置：开发分类 _index.total 与 manifest 不一致')
  assert.equal(Number(devIndexBefore.unfiled), devUnfiledBefore, '前置：开发分类 _index.unfiled 与 manifest 不一致')

  // 期望：5 条新行、开发分类下 3 个新族文件（推送 / 超长 / 斜杠），全局新增 2 个族名。
  const expectedDistribution = new Map(baselineDistribution)
  for (const item of RECORD_CASES) expectedDistribution.set(item.expectFamily, (expectedDistribution.get(item.expectFamily) || 0) + 1)
  const newDevFamilies = RECORD_CASES
    .map((item) => item.expectFamily)
    .filter((family) => family !== '未分族' && !devFamilyCountBefore.has(family))
  assert.equal(newDevFamilies.length, 3, `预期开发分类新增 3 个族（推送 / 超长 / 斜杠），实际 ${JSON.stringify(newDevFamilies)}`)
  const newGlobalFamilies = newDevFamilies.filter((family) => !baselineDistribution.has(family))
  const expectedTotal = MIGRATED.total + RECORD_COUNT
  const expectedBuckets = MIGRATED.buckets + newDevFamilies.length
  const expectedFamilies = MIGRATED.families + newGlobalFamilies.length
  const expectedUnfiled = MIGRATED.unfiled + 1
  const expectedAfter = { total: expectedTotal, buckets: expectedBuckets, families: expectedFamilies, unfiled: expectedUnfiled }

  const record = toolOf(session.tools, 'engram_record')
  const treeBefore = snapshotTree(path.join(dir, 'library'))
  const bucketTreeBefore = snapshotTree(path.join(dir, 'buckets'))
  const usageBefore = readUsage(dir, 20000).length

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
  assert.equal(readUsage(dir, 20000).length - usageBefore, RECORD_COUNT, `记账应追加 ${RECORD_COUNT} 行 usage`)

  // 不丢：379 条；旧 374 条一条都没被改写；5 条新行按显式/推导/无族精确落族。
  const after = readStore(dir)
  assert.equal(after.experiences.length, expectedTotal, `记账后应为 ${expectedTotal} 条，实际 ${after.experiences.length}`)
  assertRowsUnchangedById(after, before, '记账后旧经验被改写')
  const afterById = new Map(after.experiences.map((row) => [String(row.id), row]))
  for (const receipt of receipts) {
    const row = afterById.get(String(receipt.id))
    assert.ok(row !== undefined, `读回缺少刚记录的 id：${receipt.id}`)
    assert.equal(String(row.typeId), devTypeId, `新记录 typeId 不对：${row.typeId}`)
    assert.equal(familyOf(row), receipt.case.expectFamily, `${receipt.case.note}：族键应取「${receipt.case.expectFamily}」，实际「${familyOf(row)}」`)
    if (receipt.case.expectFamily === '未分族') {
      assert.equal(Object.hasOwn(row, 'family'), false, `无族记录不应写 family 字段：${JSON.stringify(row.family)}`)
    } else {
      assert.equal(row.family, receipt.case.expectFamily, `行内 family 应精确保留「${receipt.case.expectFamily}」，实际 ${JSON.stringify(row.family)}`)
    }
    assert.equal(row.intent, receipt.case.intent, `新记录 intent 被改写：${row.intent}`)
    assert.equal(row.action, receipt.case.action, `新记录 action 被改写：${row.action}`)

    const rel = familyRelPath(devTypeId, receipt.case.expectFamily)
    const file = path.join(dir, rel)
    assert.ok(fs.existsSync(file), `族文件没有生成：${rel}`)
    assert.ok(idsInFile(file).includes(String(receipt.id)), `新记录没有落进族文件 ${rel}`)
    // 族名里的斜杠只能清洗文件名，不能变成子目录。
    const basename = path.basename(rel)
    assert.ok(!basename.includes('/') && !basename.includes('\\'), `族文件名里还有路径分隔符：${basename}`)
    assert.equal(path.dirname(file), path.join(dir, 'library', devTypeId), `族文件落到了意外的子目录：${rel}`)
  }
  // 显式族优先于动作标签：第 1 条 context 里有「提交」，但族必须是「校验」，且不在「提交」族文件里。
  const first = afterById.get(String(receipts[0].id))
  assert.equal(familyOf(first), '校验', '显式 family 没有压过 context 里的动作标签「提交」')
  assert.ok(!idsInFile(path.join(dir, familyRelPath(devTypeId, '提交'))).includes(String(first.id)), '按显式族记录却落进了动作标签族文件')
  // 推导族必须真的来自动作标签「推送」。
  const derived = afterById.get(String(receipts[1].id))
  assert.deepEqual(derived.context, ['代码', '推送'], `推导用例的 context 被改写：${JSON.stringify(derived.context)}`)
  assert.equal(familyOf(derived), '推送', '动作标签「推送」没有推导成族键')
  // 斜杠族：行内保留原族名，文件名清洗成下划线。
  assert.equal(afterById.get(String(receipts[4].id)).family, SLASH_FAMILY, '斜杠族名没有保留原样')
  const slashBasename = path.basename(familyRelPath(devTypeId, SLASH_FAMILY))
  assert.ok(slashBasename.includes('_'), `斜杠没有清洗进文件名：${slashBasename}`)
  assert.ok(!slashBasename.includes('/'), `文件名里残留斜杠：${slashBasename}`)

  // 布局与 manifest/_index 在写入后仍然对账（44 桶 / 14 族键 / 未分族 145）。
  const { manifest: manifestAfter } = assertFamilyLayoutConsistent(dir, expectedAfter)
  assert.equal(shardsMismatch(dir, manifestAfter), false, '记账后 manifest 与 library/ 磁盘不一致')
  assertDistribution(distributionOfManifest(manifestAfter), expectedDistribution, '记账后 manifest')
  assertDistribution(distributionOfStore(after), expectedDistribution, '记账后经验行')

  const devIndexAfter = JSON.parse(fs.readFileSync(path.join(dir, 'library', devTypeId, '_index.json'), 'utf8'))
  assert.equal(Number(devIndexAfter.total), devTotalBefore + RECORD_COUNT, '开发分类索引 total 没有增加 5')
  assert.equal(Number(devIndexAfter.unfiled), devUnfiledBefore + 1, '开发分类索引 unfiled 没有增加 1')
  for (const family of newDevFamilies) {
    const entry = devIndexAfter.families.find((item) => item.family === family)
    assert.ok(entry !== undefined, `开发分类索引里没有新族「${family}」`)
    assert.equal(Number(entry.count), 1, `新族「${family}」索引条数应为 1，实际 ${entry.count}`)
    assert.ok(fs.existsSync(path.join(dir, entry.file)), `索引登记的新族文件不存在：${entry.file}`)
  }
  assert.equal(devIndexAfter.families.length, devBucketsBefore.length + newDevFamilies.length, '开发分类索引族条数不对')

  // 只写该写的：新增 3 个族文件；更新「开发」_index 与「校验」「未分族」两个既有族文件；其余字节不变。
  const treeAfter = snapshotTree(path.join(dir, 'library'))
  const added = Object.keys(treeAfter).filter((key) => treeBefore[key] === undefined)
  const removed = Object.keys(treeBefore).filter((key) => treeAfter[key] === undefined)
  const changed = Object.keys(treeAfter).filter((key) => treeBefore[key] !== undefined && treeBefore[key] !== treeAfter[key])
  const newFileKeys = newDevFamilies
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
  assert.deepEqual(snapshotTree(path.join(dir, 'buckets')), bucketTreeBefore, '记账改写了旧 buckets/（应只写 library/ 与 manifest）')

  // 存储用量：library 变大，旧分片不变。
  const libraryBytes = libraryBytesOf(dir)
  const libraryFiles = libraryJsonlFiles(dir).length
  const legacyBuckets = bucketStatsOf(dir)
  const usage = storageUsage(dir)
  assert.equal(Number(usage.bucketBytes), legacyBuckets.bytes + libraryBytes, '记账后 storageUsage.bucketBytes 没把 library 计入（或旧分片被改了）')
  assert.equal(Number(usage.bucketFiles), legacyBuckets.files + libraryFiles, '记账后 storageUsage.bucketFiles 不对')
  assert.ok(storageBytes(dir) >= legacyBuckets.bytes + libraryBytes, '记账后 storageBytes 小于旧分片 + library')

  // 另一个窗口实例（重新 createTools）立刻能召回这 5 条：不是只写盘、检索看不见。
  const window2 = makeToolsFor(dir)
  const recall2 = toolOf(window2, 'engram_recall')
  const manifestBeforeRecall = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
  const treeBeforeRecall = snapshotTree(path.join(dir, 'library'))
  for (const receipt of receipts) {
    const out = recall2.execute({ intent: receipt.case.intent, limit: 8, all: true }, ANOTHER_EXEC)
    assert.ok(Array.isArray(out.candidates) && out.candidates.length > 0, `另一个窗口召回 0 条：${receipt.case.intent}`)
    const ids = out.candidates.map((candidate) => String((candidate.evidence[0] || {}).id || ''))
    assert.ok(ids.includes(String(receipt.id)), `另一个窗口没召回刚记的经验：${receipt.id} / [${ids.join(', ')}]`)
  }
  assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBeforeRecall, '另一窗口召回改写了 manifest')
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), treeBeforeRecall, '另一窗口召回改写了 library/')

  console.log(`[r5-realuse] ③ 记账后 ${after.experiences.length} 条 / ${manifestAfter.buckets.length} 桶 / ${expectedFamilies} 族；新增族文件 ${added.join('、')}`)
  console.log(`[r5-realuse] ③ ${RECORD_COUNT} 条新记录：${JSON.stringify(receipts.map((item) => ({ id: item.id, family: item.case.expectFamily, intent: item.case.intent.slice(0, 18) })))}`)
  console.log(`[r5-realuse] ③ 未触碰族文件 ${Object.keys(treeAfter).length - added.length - changed.length} 个字节不变；旧 ${MIGRATED.total} 行逐条未改写；另一窗口实例召回 5 条全部命中`)
})

test('④ 删 manifest 重建（含再删旧 buckets）：逐条相等、类型名/族名完整恢复、族文件字节不变；重建后继续记账不坏布局', { timeout: 240000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  assert.equal(session.receipts.length, RECORD_COUNT, '前置：③ 没有完成 5 条记录')
  const dir = session.dir
  const after = readStore(dir)
  const expectedTotal = MIGRATED.total + RECORD_COUNT
  assert.equal(after.experiences.length, expectedTotal)
  const manifestAfter = readManifest(dir)
  const expectedAfter = {
    total: expectedTotal,
    buckets: manifestAfter.buckets.length,
    families: new Set(manifestAfter.buckets.map((bucket) => String(bucket.family))).size,
    unfiled: MIGRATED.unfiled + 1,
  }
  const expectedDistribution = distributionOfStore(after)
  const expectedTypeNames = new Map(manifestAfter.types.map((type) => [String(type.id), String(type.name)]))

  // 真实使用里 Git 合并最容易丢 manifest：删掉后必须从 library/ + _index 逐条重建。
  const reloadA = newTempDir('exp0270-r5-reload-manifest-')
  fs.cpSync(dir, reloadA, { recursive: true })
  assert.deepEqual(fs.readdirSync(reloadA).includes('manifest.json'), true, '前置：复本里应有 manifest')
  fs.rmSync(path.join(reloadA, 'manifest.json'))
  const familyJsonlBefore = familyJsonlSnapshot(reloadA)
  const reloadedA = readStore(reloadA)
  assert.equal(reloadedA.experiences.length, expectedTotal, `删 manifest 重建后应为 ${expectedTotal} 条，实际 ${reloadedA.experiences.length}`)
  assertRowsEqualById(reloadedA, after, '删 manifest 重建')
  assert.deepEqual(familyJsonlSnapshot(reloadA), familyJsonlBefore, '删 manifest 重建重写了族文件（应只重建 manifest / _index）')

  const rebuiltA = readManifest(reloadA)
  assert.equal(rebuiltA.layout, FAMILY_LAYOUT, '重建后 layout 不是 family')
  assert.equal(rebuiltA.schema, FAMILY_SCHEMA, '重建后 schema 不是 3')
  assert.equal(rebuiltA.buckets.length, expectedAfter.buckets, `重建后 buckets 应为 ${expectedAfter.buckets}，实际 ${rebuiltA.buckets.length}`)
  assertDistribution(distributionOfManifest(rebuiltA), expectedDistribution, '重建后 manifest')
  assert.deepEqual(
    new Set(rebuiltA.buckets.map((bucket) => String(bucket.family))),
    new Set(manifestAfter.buckets.map((bucket) => String(bucket.family))),
    '重建后族名集合与重建前不一致（族名不精确）',
  )
  const rebuiltTypeNames = new Map(rebuiltA.types.map((type) => [String(type.id), String(type.name)]))
  assert.deepEqual(rebuiltTypeNames, expectedTypeNames, '重建后类型名与重建前不一致')
  assert.equal(rebuiltTypeNames.size, 12, `重建后类型数应为 12，实际 ${rebuiltTypeNames.size}`)
  assert.equal(shardsMismatch(reloadA, rebuiltA), false, '重建后 manifest 与 library/ 不一致')
  assertFamilyLayoutConsistent(reloadA, expectedAfter)

  // 超长族名/带斜杠族名在重建后必须逐字保真（不能退化成文件名里的清洗名）。
  const rebuiltById = new Map(reloadedA.experiences.map((row) => [String(row.id), row]))
  for (const receipt of session.receipts) {
    assert.equal(
      familyOf(rebuiltById.get(String(receipt.id))),
      receipt.case.expectFamily,
      `重建后新记录「${receipt.case.key}」的族名不保真：期望「${receipt.case.expectFamily}」，实际「${familyOf(rebuiltById.get(String(receipt.id)))}」`,
    )
  }

  // 旧 buckets/ 被清理后再重建：分族布局自己就是事实源。
  const reloadB = newTempDir('exp0270-r5-reload-buckets-')
  fs.cpSync(dir, reloadB, { recursive: true })
  fs.rmSync(path.join(reloadB, 'manifest.json'))
  fs.rmSync(path.join(reloadB, 'buckets'), { recursive: true, force: true })
  const reloadedB = readStore(reloadB)
  assert.equal(reloadedB.experiences.length, expectedTotal, `删 manifest + buckets 重建后应为 ${expectedTotal} 条，实际 ${reloadedB.experiences.length}`)
  assertRowsEqualById(reloadedB, after, '删 manifest + buckets 重建')
  const rebuiltB = readManifest(reloadB)
  assert.equal(rebuiltB.layout, FAMILY_LAYOUT, '删 buckets 重建后 layout 不是 family')
  assert.equal(rebuiltB.schema, FAMILY_SCHEMA, '删 buckets 重建后 schema 不是 3')
  assert.equal(rebuiltB.buckets.length, expectedAfter.buckets, `删 buckets 重建后 buckets 应为 ${expectedAfter.buckets}，实际 ${rebuiltB.buckets.length}`)
  assertDistribution(distributionOfManifest(rebuiltB), expectedDistribution, '删 buckets 重建后 manifest')
  assert.equal(shardsMismatch(reloadB, rebuiltB), false, '删 buckets 重建后 manifest 与 library/ 不一致')
  assertFamilyLayoutConsistent(reloadB, expectedAfter)

  // 真实使用：重建之后继续工作——再记一条，不能坏布局、不能丢旧行。
  const recoveredTools = makeToolsFor(reloadA)
  const record = toolOf(recoveredTools, 'engram_record')
  const extra = record.execute({
    intent: '重建 manifest 后继续记录一条恢复检查',
    action: '重建后继续记录恢复检查',
    outcome: 'success',
    typeName: '开发',
    context: ['代码', '恢复'],
  }, EXEC)
  assert.equal(extra.action, 'added', `重建后继续记账应新增：${JSON.stringify(extra).slice(0, 200)}`)
  const reloadedC = readStore(reloadA)
  assert.equal(reloadedC.experiences.length, expectedTotal + 1, `重建后继续记账应为 ${expectedTotal + 1} 条，实际 ${reloadedC.experiences.length}`)
  const extraRow = reloadedC.experiences.find((row) => String(row.id) === String(extra.id))
  assert.ok(extraRow !== undefined, '重建后继续记账的行读回不到')
  assert.equal(familyOf(extraRow), '恢复', '重建后继续记账的族键不对')
  assertRowsUnchangedById(reloadedC, after, '重建后继续记账改写了旧行')
  const manifestC = readManifest(reloadA)
  assert.equal(shardsMismatch(reloadA, manifestC), false, '重建后继续记账导致 manifest 与 library/ 不一致')
  assertFamilyLayoutConsistent(reloadA, { ...expectedAfter, total: expectedTotal + 1, unfiled: expectedAfter.unfiled })

  console.log(`[r5-realuse] ④ 删 manifest 重建：${expectedTotal} 条逐条相等，${rebuiltA.buckets.length} 桶 / ${expectedTypeNames.size} 个类型名全部恢复，${Object.keys(familyJsonlBefore).length} 个族文件字节不变`)
  console.log(`[r5-realuse] ④ 删 manifest + 旧 buckets 重建：仍 ${reloadedB.experiences.length} 条逐条相等；重建后继续记账 +1 → ${reloadedC.experiences.length} 条，布局一致`)
})

test('⑤ 全程真实库只读：manifest/buckets/usage/tag-registry sha256 前后一致，真实库未出现 library/', () => {
  const realManifestShaAfter = sha256File(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(realManifestShaAfter, realManifestShaBefore, '真实库 manifest.json 被改动了')
  assert.deepEqual(realLibraryHash(), realHashBefore, '真实库的 manifest/buckets/usage/tag-registry 被改动了')
  const realDigestAfter = digestOf(realLibraryHash())
  assert.equal(realDigestAfter, realDigestBefore, '真实库整树摘要变了')
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, '真实库里出现了迁移产物 library/')

  const realManifest = JSON.parse(fs.readFileSync(path.join(REAL_DIR, 'manifest.json'), 'utf8'))
  assert.equal(Number(realManifest.schema), 2, `真实库 schema 被改成 ${realManifest.schema}`)
  assert.equal(realManifest.layout, undefined, `真实库 layout 被改成 ${realManifest.layout}`)

  console.log(`[r5-realuse] ⑤ 真实库 ${Object.keys(realHashBefore).length} 个文件 sha256 前后一致；digest=${realDigestAfter.slice(0, 16)}…；manifest=${realManifestShaAfter.slice(0, 16)}…；schema=2、无 library/`)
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
