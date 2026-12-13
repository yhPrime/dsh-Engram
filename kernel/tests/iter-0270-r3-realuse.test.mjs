/**
 * 0.27.0 P0 · R3 · 模拟真实使用：真实库只读复本上的「迁移 → 连续召回 → 继续记账 → 丢 manifest 重建」全程
 *
 * 被测：HEAD 83b7993「P0 分族存储 + R1/R2 缺陷修复」。
 * 布局：`.exp/library/<typeId 清洗>/<清洗族名~sha1前8>[.N].jsonl` + `_type.json` / `_index.json`；
 * manifest schema 3 / layout "family"；读路径仍走 manifest.buckets 列表，形状不变。
 *
 * 本文件只从「真实使用」角度验收，不写合成经验库当被测对象：
 *   ① 真实库复制到 os.tmpdir() 后迁移：374 条 / 41 桶 / 12 族（未分族 144），
 *      族分布精确对账；族文件 ↔ `_index.json` ↔ manifest ↔ 行内族键四方一致；迁移不改 usage；
 *   ② 迁移后连续 50 条真实意图的 engram_recall({all:true})：不崩、候选证据都在库内、
 *      召回只追加 50 行 usage，不改条数、不改 manifest、不重写任何族文件；
 *   ③ 迁移后连记 5 条不同族的经验（2 个既有族、2 个新族、1 条无族）：
 *      379 条 / 43 桶 / 14 族，族分布与 manifest 一致、未触碰族文件字节不变；
 *   ④ 删掉 manifest 后从 library/ 重建：仍 379 条、行内容与族名逐条精确一致、类型名完整恢复；
 *   ⑤ 全程真实库只读：C:/Users/yh/WorkDeepSeek/.exp 的 manifest/buckets/usage/tag-registry
 *      sha256 前后一致，真实库里没有出现迁移产物 library/。
 *
 * 纪律：
 *   - 不 commit、不改版本号、不改 kernel/ui/client 源码；
 *   - 真实库只读，所有写入都发生在 os.tmpdir() 复本；
 *   - 只用公开入口（readStore / readManifest / readUsage / shardsMismatch / createTools / 迁移 CLI），
 *     不 import 迁移工具内部函数替代真实调用。
 *
 * Run: node --test kernel/tests/iter-0270-r3-realuse.test.mjs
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
import { FAMILY_LAYOUT, FAMILY_SCHEMA, familyOf, familyRelPath, shardsMismatch } from '../shard-store.js'
import { readManifest, readStore, readUsage, visibleExperiences } from '../store.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_DIR = process.env.ENGRAM_REAL_LIB || 'C:/Users/yh/WorkDeepSeek/.exp'
const MIGRATE_TOOL = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')
const LIMIT = 3
const RECALL_COUNT = 50
const RECORD_COUNT = 5
const SESSION_ID = 'sess-0270-r3-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/realuse' } } } }
const BASE_COPY_FILES = ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']

/** 真实库迁移后的已知口径（任务书验收值）。 */
const MIGRATED = { total: 374, buckets: 41, families: 12, unfiled: 144 }
/** 迁移后再记 5 条（2 既有族 + 2 新族 + 1 无族）后的口径。 */
const AFTER_RECORDS = { total: 379, buckets: 43, families: 14, unfiled: 145 }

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

/** 5 条新记录落盘后的精确分布：既有族 +1、新族各 1、未分族 +1。 */
const AFTER_DISTRIBUTION = Object.freeze({
  未分族: 145,
  校验: 120,
  验收: 69,
  提交: 9,
  分类: 8,
  编写: 6,
  恢复: 5,
  注册: 4,
  推送: 4,
  技能沉淀: 3,
  缺陷修复: 2,
  修复: 2,
  沉淀: 1,
  清理: 1,
})

/**
 * 5 条真实记账用例（都落「开发」分类，避免新增类型干扰族分布对账）：
 *   - 校验/验收：真实库里已有的族；
 *   - 沉淀：已登记的内建动作标签，但在真实库里还没形成族（新族）；
 *   - 清理：未登记的新动作标签，写入时自动登记 → 新族（真实使用的自动登记路径）；
 *   - 无族：不传 context/labels，族键应为空 → 未分族。
 */
const RECORD_CASES = [
  {
    intent: '核对迁移工具 dry-run 的条数与族分布口径',
    action: '跑迁移 dry-run 核对条数与族分布',
    outcome: 'success',
    context: ['代码', '校验'],
    family: '校验',
    existing: true,
  },
  {
    intent: '发布前核对插件版本号与 README 说明是否一致',
    action: '对照版本号与说明文档',
    outcome: 'success',
    context: ['DSH插件', '验收'],
    family: '验收',
    existing: true,
  },
  {
    intent: '把本轮真实使用测试的结论固化成一条沉淀记录',
    action: '整理测试结论写入沉淀记录',
    outcome: 'success',
    context: ['代码', '沉淀'],
    family: '沉淀',
    existing: false,
  },
  {
    intent: '清理临时目录里迁移复本留下的残留文件',
    action: '清理临时目录残留复本',
    outcome: 'success',
    context: ['代码', '清理'],
    family: '清理',
    existing: false,
    autoRegisterTag: '清理',
  },
  {
    intent: '记录一条没打任何标签的临时观察',
    action: '写一条无标签观察',
    outcome: 'unknown',
    family: '未分族',
    existing: true,
    noTags: true,
  },
]

const tmpDirs = new Set()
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
  const dir = newTempDir(`exp0270-r3-${tag}-`)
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

/** 目录树快照（相对路径 → sha256），用于检查「某操作没写盘 / 只写了预期的文件」。 */
function snapshotTree(dir) {
  const out = {}
  const walk = (relative) => {
    for (const entry of fs.readdirSync(path.join(dir, relative), { withFileTypes: true })) {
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

function assertDistribution(actual, expected, label) {
  assert.deepEqual(
    [...actual.entries()].sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
    [...Object.entries(expected)].sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
    `${label} 族分布不一致：实际 ${JSON.stringify([...actual])}`,
  )
}

function readLines(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

/**
 * 分族布局四方对账（真实使用的核心断言）：
 *   1) manifest.buckets 的命名/目录/字节/行数/hash 与实际文件一致（R1 命名：族名~hash[.N]）；
 *   2) library/ 下的 .jsonl 集合与 manifest 登记集合完全一致（没有孤儿族文件）；
 *   3) 每个分类目录的 `_type.json` / `_index.json` 与 manifest 的该类型桶逐项一致；
 *   4) 行内族键（familyOf）分组计数与 manifest 的 (typeId, family) 汇总一致，未分族条数吻合。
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
    // 命名契约：library/<typeId>/<清洗族名~sha1前8>[.N].jsonl。
    assert.equal(bucket.file, familyRelPath(typeId, family, chunkIndex), `bucket 文件名不符合分族命名：${bucket.file}`)
    const parts = String(bucket.file).split('/')
    assert.deepEqual(parts.slice(0, 2), ['library', typeId], `bucket 路径不在对应分类目录：${bucket.file}`)

    const file = path.join(dir, bucket.file)
    assert.ok(fs.existsSync(file), `manifest 登记的族文件不存在：${bucket.file}`)
    const text = fs.readFileSync(file, 'utf8')
    assert.equal(fs.statSync(file).size, Number(bucket.bytes), `族文件字节数与 manifest 不一致：${bucket.file}`)
    const lines = readLines(file)
    assert.equal(lines.length, Number(bucket.count), `族文件行数与 manifest 不一致：${bucket.file}`)
    assert.equal(sha1Text(text), bucket.hash, `族文件 hash 与 manifest 不一致：${bucket.file}`)
    // 文件里每一行的族键都必须是这个桶的族（防止「族文件串味」）。
    for (const line of lines) {
      const row = JSON.parse(line)
      assert.equal(familyOf(row), family, `族文件里混入了别的族的行：${bucket.file}`)
    }
    assert.equal(declared.has(bucket.file), false, `manifest 重复登记同一文件：${bucket.file}`)
    declared.set(bucket.file, bucket)
    declaredTotal += Number(bucket.count) || 0
  }
  assert.equal(declaredTotal, expected.total, `manifest 声明总条数应为 ${expected.total}，实际 ${declaredTotal}`)

  // library/ 实际文件集合必须与 manifest 完全一致（没有未登记的孤儿族文件）。
  const actualFiles = []
  for (const entry of fs.readdirSync(library, { withFileTypes: true })) {
    assert.ok(entry.isDirectory(), `library/ 下出现了非目录项：${entry.name}`)
    for (const name of fs.readdirSync(path.join(library, entry.name))) {
      if (name.endsWith('.jsonl')) actualFiles.push(`library/${entry.name}/${name}`)
    }
  }
  assert.deepEqual(actualFiles.sort(), [...declared.keys()].sort(), 'library/ 下的族文件集合与 manifest 登记不一致')

  // 类型目录与 manifest.types 一一对应；每个目录的 _type/_index 与 manifest 对账。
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

  // 行内族键 vs manifest 分桶：按 (typeId, family) 计数必须一致。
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
  assert.deepEqual(
    [...rowCounts.entries()].sort(),
    [...declaredCounts.entries()].sort(),
    '行内族键分组计数与 manifest 分桶不一致',
  )
  assert.equal(unfiledRows, expected.unfiled, `未分族行数应为 ${expected.unfiled}，实际 ${unfiledRows}`)
  // family 是族名（跨分类可能重名），这里按**族名去重**数，不是 (typeId, family) 组数。
  const familyKeyCount = new Set(manifest.buckets.map((bucket) => String(bucket.family))).size
  assert.equal(familyKeyCount, expected.families, `族键个数应为 ${expected.families}，实际 ${familyKeyCount}`)
  assert.equal(rowsWithFamily, expected.total - expected.unfiled, `带 family 字段的行数应为 ${expected.total - expected.unfiled}，实际 ${rowsWithFamily}`)

  return { manifest, store }
}

/**
 * 挑 50 条真实意图：先按分类轮转各取一条，再按原顺序补足；
 * 同一 intent 只取一次（真实库 203 条唯一意图，够 50 条不重复）。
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
    picks.push({ id: String(row.id), intent, family: row.family || '未分族', typeId: String(row.typeId || '') })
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
  console.log(`[r3-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r3-realuse] 真实库快照 ${Object.keys(realHashBefore).length} 个文件，总 digest=${realDigestBefore.slice(0, 16)}…，manifest sha256=${realManifestShaBefore.slice(0, 16)}…`)
})

test('① 真实库只读复本迁移：374 条 / 41 桶 / 12 族 / 未分族 144，族分布精确 + 四方对账', () => {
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

  // 迁移不改 usage（只改布局）。
  assert.equal(readUsage(dir, 20000).length, usageBefore, '迁移改动了 usage.jsonl')

  console.log(`[r3-realuse] ① 迁移后 ${MIGRATED.total} 条 / ${manifest.buckets.length} 桶 / ${MIGRATED.families} 族（未分族 ${MIGRATED.unfiled}），族分布精确一致：${JSON.stringify([...distribution])}`)
})

test(`② 迁移后连续 ${RECALL_COUNT} 条真实意图 engram_recall({all:true})：不崩、候选全在库内、usage 恰好 +${RECALL_COUNT} 行`, { timeout: 240000 }, () => {
  const dir = copyRealLibrary('recall')
  const migrated = runMigrate(dir)
  assertMigrateOk(migrated, '迁移')

  const store = readStore(dir)
  assert.equal(store.experiences.length, MIGRATED.total)
  const intents = pickRealIntents(store, RECALL_COUNT)
  assert.equal(intents.length, RECALL_COUNT, `真实意图没取够 ${RECALL_COUNT} 条：${intents.length}`)
  assert.equal(new Set(intents.map((item) => item.intent)).size, RECALL_COUNT, `${RECALL_COUNT} 条真实意图有重复`)

  const storeIds = new Set(store.experiences.map((row) => String(row.id)))
  const visibleIds = new Set(
    visibleExperiences(store)
      .filter((row) => row.verdict !== 'skipped')
      .map((row) => String(row.id)),
  )
  const recall = makeToolsFor(dir).find((tool) => tool.name === 'engram_recall')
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

  const storeAfter = readStore(dir)
  assert.equal(storeAfter.experiences.length, MIGRATED.total, '召回后经验条数变了')
  assert.deepEqual(
    new Set(storeAfter.experiences.map((row) => String(row.id))),
    storeIds,
    '召回后经验 id 集合变了',
  )
  const manifest = readManifest(dir)
  assert.equal(shardsMismatch(dir, manifest), false, '召回后 manifest 与 library/ 磁盘不一致')

  const zero = runs.filter((run) => run.candidates === 0)
  assert.equal(zero.length, 0, `有 ${zero.length} 条真实意图召回 0 条：${JSON.stringify(zero.slice(0, 5))}`)
  const familySample = [...new Set(runs.map((run) => run.family))]
  console.log(`[r3-realuse] ② ${RECALL_COUNT} 条真实意图全部不崩（耗时 ${elapsedMs}ms），总候选 ${totalCandidates}，覆盖 ${familySample.length} 个族键：${JSON.stringify(familySample)}`)
  console.log(`[r3-realuse] ② 召回后仍 ${storeAfter.experiences.length} 条、manifest/library 未改写、usage 追加 ${RECALL_COUNT} 行`)
  console.log(`[r3-realuse] ② 召回样本：${JSON.stringify(runs.slice(0, 5))}`)
})

test(`③ 迁移后连记 ${RECORD_COUNT} 条不同族（既有族/新族/无族）：379 条 / 43 桶 / 14 族，未触碰族文件字节不变`, { timeout: 240000 }, () => {
  const dir = copyRealLibrary('record')
  const migrated = runMigrate(dir)
  assertMigrateOk(migrated, '迁移')

  const before = readStore(dir)
  assert.equal(before.experiences.length, MIGRATED.total)
  const manifestBefore = readManifest(dir)
  const devType = manifestBefore.types.find((type) => String(type.name) === '开发')
  assert.ok(devType !== undefined, '真实库里找不到「开发」分类，无法验证继续记账')
  const devTypeId = String(devType.id)
  const devBefore = manifestBefore.buckets.filter((bucket) => String(bucket.typeId) === devTypeId)
  const devTotalBefore = devBefore.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  const devUnfiledBefore = devBefore
    .filter((bucket) => bucket.family === '未分族')
    .reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  assertDistribution(distributionOfManifest(manifestBefore), MIGRATED_DISTRIBUTION, '记账前 manifest')

  const record = makeToolsFor(dir).find((tool) => tool.name === 'engram_record')
  assert.ok(record, '工具面里没有 engram_record')
  const treeBefore = snapshotTree(path.join(dir, 'library'))

  const receipts = []
  for (const item of RECORD_CASES) {
    const args = {
      intent: item.intent,
      action: item.action,
      outcome: item.outcome,
      typeName: '开发',
      ...(item.noTags === true ? {} : { context: item.context }),
    }
    const out = record.execute(args, EXEC)
    assert.ok(out !== null && typeof out === 'object', `engram_record 没返回回执：${item.intent}`)
    assert.ok(typeof out.id === 'string' && out.id !== '', `engram_record 回执缺 id：${JSON.stringify(out).slice(0, 200)}`)
    assert.equal(out.action, 'added', `新意图应新增而不是合并/取代：${item.intent} → ${out.action}`)
    assert.equal(String(out.typeName), '开发', `记录落到别的分类：${out.typeName}`)
    if (item.noTags !== true) {
      assert.ok(Array.isArray(out.tags) && out.tags.includes(item.family), `回执标签里没有族键对应的动作标签「${item.family}」：${JSON.stringify(out.tags)}`)
    }
    receipts.push({ ...out, case: item })
  }
  assert.equal(new Set(receipts.map((item) => String(item.id))).size, RECORD_COUNT, `${RECORD_COUNT} 条记录拿到了重复 id`)

  // 自动登记路径：新动作标签「清理」写进 tag-registry，且面为 action（否则族键不会取它）。
  const registry = JSON.parse(fs.readFileSync(path.join(dir, 'tag-registry.json'), 'utf8'))
  const autoTag = registry.tags.find((tag) => tag.name === '清理')
  assert.ok(autoTag !== undefined, '新动作标签「清理」没有自动登记到 tag-registry.json')
  assert.equal(autoTag.facet, 'action', `「清理」登记的面应为 action，实际 ${autoTag.facet}`)

  // 不丢：379 条，5 条新行都在，族键 = 首个动作标签（无标签 → 未分族），文件落对。
  const after = readStore(dir)
  assert.equal(after.experiences.length, MIGRATED.total + RECORD_COUNT, `记账后应为 ${MIGRATED.total + RECORD_COUNT} 条，实际 ${after.experiences.length}`)
  const afterById = new Map(after.experiences.map((row) => [String(row.id), row]))
  for (const receipt of receipts) {
    const row = afterById.get(String(receipt.id))
    assert.ok(row !== undefined, `读回缺少刚记录的 id：${receipt.id}`)
    assert.equal(String(row.typeId), devTypeId, `新记录 typeId 不对：${row.typeId}`)
    assert.equal(familyOf(row), receipt.case.family, `族键应取「${receipt.case.family}」，实际 ${familyOf(row)}`)
    if (receipt.case.family === '未分族') {
      assert.equal(Object.hasOwn(row, 'family'), false, `无族记录不应写 family 字段：${JSON.stringify(row.family)}`)
    }
    assert.equal(row.intent, receipt.case.intent, `新记录 intent 被改写：${row.intent}`)
    const rel = familyRelPath(devTypeId, receipt.case.family)
    const file = path.join(dir, rel)
    assert.ok(fs.existsSync(file), `族文件没有生成：${rel}`)
    const idsInFile = readLines(file).map((line) => String(JSON.parse(line).id))
    assert.ok(idsInFile.includes(String(receipt.id)), `新记录没有落进族文件 ${rel}`)
  }

  // 布局与 manifest/_index 在写入后仍然对账（43 桶 / 14 族键 / 未分族 145）。
  const { manifest } = assertFamilyLayoutConsistent(dir, AFTER_RECORDS)
  assert.equal(shardsMismatch(dir, manifest), false, '记账后 manifest 与 library/ 磁盘不一致')
  assertDistribution(distributionOfManifest(manifest), AFTER_DISTRIBUTION, '记账后 manifest')
  assertDistribution(distributionOfStore(after), AFTER_DISTRIBUTION, '记账后经验行')

  // 「开发」目录的 _index 精确反映了 5 条新增（总数 +5、未分族 +1、两个新族各 1）。
  const devIndex = JSON.parse(fs.readFileSync(path.join(dir, 'library', devTypeId, '_index.json'), 'utf8'))
  assert.equal(Number(devIndex.total), devTotalBefore + RECORD_COUNT, '开发分类索引 total 没有增加 5')
  assert.equal(Number(devIndex.unfiled), devUnfiledBefore + 1, '开发分类索引 unfiled 没有增加 1')
  for (const family of ['沉淀', '清理']) {
    const entry = devIndex.families.find((item) => item.family === family)
    assert.ok(entry !== undefined, `开发分类索引里没有新族「${family}」`)
    assert.equal(Number(entry.count), 1, `新族「${family}」索引条数应为 1，实际 ${entry.count}`)
  }

  // 只写该写的：新增「沉淀」「清理」两个族文件、更新「开发」的 _index 与 3 个既有族文件；其余族文件一个字节不变。
  const treeAfter = snapshotTree(path.join(dir, 'library'))
  const added = Object.keys(treeAfter).filter((key) => treeBefore[key] === undefined)
  const removed = Object.keys(treeBefore).filter((key) => treeAfter[key] === undefined)
  const changed = Object.keys(treeAfter).filter((key) => treeBefore[key] !== undefined && treeBefore[key] !== treeAfter[key])
  const allowedChanged = new Set([
    path.join(devTypeId, '_index.json'),
    ...['校验', '验收', '未分族'].map((family) => path.join(devTypeId, path.basename(familyRelPath(devTypeId, family)))),
  ])
  const expectedAdded = ['沉淀', '清理']
    .map((family) => path.join(devTypeId, path.basename(familyRelPath(devTypeId, family))))
    .sort()
  assert.deepEqual(removed, [], `记账删掉了族文件：${removed.join(', ')}`)
  assert.deepEqual(added.sort(), expectedAdded, `新增文件应只有「沉淀」「清理」族文件，实际：${added.join(', ')}`)
  for (const key of changed) {
    assert.ok(allowedChanged.has(key), `未触碰的族文件被重写了：${key}`)
  }

  // 删 manifest 重建：379 条不丢，行内容、族名、类型名逐条精确一致。
  const reloadDir = newTempDir('exp0270-r3-reload-')
  fs.cpSync(dir, reloadDir, { recursive: true })
  fs.rmSync(path.join(reloadDir, 'manifest.json'))
  const reloaded = readStore(reloadDir)
  assert.equal(reloaded.experiences.length, MIGRATED.total + RECORD_COUNT, `manifest 丢失重建后应为 ${MIGRATED.total + RECORD_COUNT} 条，实际 ${reloaded.experiences.length}`)
  assert.deepEqual(
    new Set(reloaded.experiences.map((row) => String(row.id))),
    new Set(after.experiences.map((row) => String(row.id))),
    'manifest 丢失重建后 id 集合变了',
  )
  assertDistribution(distributionOfStore(reloaded), AFTER_DISTRIBUTION, '重建后经验行')
  const rebuiltManifest = readManifest(reloadDir)
  assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT, '重建后 layout 不是 family')
  assert.equal(rebuiltManifest.schema, FAMILY_SCHEMA, '重建后 schema 不是 3')
  assert.equal(rebuiltManifest.buckets.length, AFTER_RECORDS.buckets, `重建后 buckets 应为 ${AFTER_RECORDS.buckets}，实际 ${rebuiltManifest.buckets.length}`)
  assertDistribution(distributionOfManifest(rebuiltManifest), AFTER_DISTRIBUTION, '重建后 manifest')
  assert.deepEqual(
    new Set(rebuiltManifest.buckets.map((bucket) => String(bucket.family))),
    new Set(manifest.buckets.map((bucket) => String(bucket.family))),
    '重建后族名集合与重建前不一致（族名不精确）',
  )
  assert.equal(shardsMismatch(reloadDir, rebuiltManifest), false, '重建后 manifest 与 library/ 不一致')

  // 类型名从 _type.json 恢复，逐一与重建前 manifest 相同；目录里的 _type.json 也一致。
  const rebuiltTypes = new Map(rebuiltManifest.types.map((type) => [String(type.id), String(type.name)]))
  const expectedTypes = new Map(manifestBefore.types.map((type) => [String(type.id), String(type.name)]))
  assert.deepEqual(rebuiltTypes, expectedTypes, '重建后类型名与重建前不一致')
  assert.equal(rebuiltTypes.size, 12, `重建后类型数应为 12，实际 ${rebuiltTypes.size}`)
  for (const [typeId, name] of rebuiltTypes) {
    const typeMeta = JSON.parse(fs.readFileSync(path.join(reloadDir, 'library', typeId, '_type.json'), 'utf8'))
    assert.equal(String(typeMeta.name), name, `${typeId} 的 _type.json 名称与恢复后的类型名不一致`)
  }

  // 逐条精确：379 行 JSON 完全一致（不只是条数/族名）。
  const reloadedById = new Map(reloaded.experiences.map((row) => [String(row.id), JSON.stringify(row)]))
  let rowDiff = 0
  for (const row of after.experiences) {
    if (reloadedById.get(String(row.id)) !== JSON.stringify(row)) rowDiff += 1
  }
  assert.equal(rowDiff, 0, `重建后有 ${rowDiff} 条经验内容与重建前不一致`)

  // 刚记的经验能被真实召回取到（不是只写盘、检索看不见）。
  const recall = makeToolsFor(dir).find((tool) => tool.name === 'engram_recall')
  for (const receipt of receipts) {
    const out = recall.execute({ intent: receipt.case.intent, limit: 5, all: true }, EXEC)
    assert.ok(Array.isArray(out.candidates) && out.candidates.length > 0, `新记录召回 0 条：${receipt.case.intent}`)
    const ids = out.candidates.map((candidate) => String((candidate.evidence[0] || {}).id || ''))
    assert.ok(ids.includes(String(receipt.id)), `新记录没被自己意图的召回取到：${receipt.id} / [${ids.join(', ')}]`)
  }

  console.log(`[r3-realuse] ③ 记账后 ${after.experiences.length} 条 / ${manifest.buckets.length} 桶 / ${AFTER_RECORDS.families} 族；新增族文件 ${added.join(', ')}；未触碰族文件 ${Object.keys(treeAfter).length - added.length - changed.length} 个字节不变`)
  console.log(`[r3-realuse] ③ ${RECORD_COUNT} 条新记录：${JSON.stringify(receipts.map((item) => ({ id: item.id, family: item.case.family, intent: item.case.intent.slice(0, 20) })))}`)
  console.log(`[r3-realuse] ③ manifest 丢失后重建 ${reloaded.experiences.length} 条、${rebuiltManifest.buckets.length} 桶、${rebuiltTypes.size} 个类型名精确恢复，新记录 ${RECORD_COUNT}/${RECORD_COUNT} 可召回`)
})

test('④ 全程真实库只读：manifest/buckets/usage/tag-registry sha256 前后一致，真实库未出现 library/', () => {
  const realManifestShaAfter = sha256File(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(realManifestShaAfter, realManifestShaBefore, '真实库 manifest.json 被改动了')
  assert.deepEqual(realLibraryHash(), realHashBefore, '真实库的 manifest/buckets/usage/tag-registry 被改动了')
  const realDigestAfter = digestOf(realLibraryHash())
  assert.equal(realDigestAfter, realDigestBefore, '真实库整树摘要变了')
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, '真实库里出现了迁移产物 library/')

  // 真实库仍是迁移前的旧布局（schema 2、无 layout），说明测试没有偷偷迁移真实库。
  const realManifest = JSON.parse(fs.readFileSync(path.join(REAL_DIR, 'manifest.json'), 'utf8'))
  assert.equal(Number(realManifest.schema), 2, `真实库 schema 被改成 ${realManifest.schema}`)
  assert.equal(realManifest.layout, undefined, `真实库 layout 被改成 ${realManifest.layout}`)

  console.log(`[r3-realuse] ④ 真实库 ${Object.keys(realHashBefore).length} 个文件 sha256 前后一致；digest=${realDigestAfter.slice(0, 16)}…；manifest=${realManifestShaAfter.slice(0, 16)}…；schema=2、无 library/`)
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
