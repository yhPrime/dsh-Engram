/**
 * 0.27.0 P0 · R11 · 模拟真实使用：真实库只读复本上的「迁移 → 12 分类逐一快照 → 200 条真实召回 →
 * 25 条连记（含 pending→verdict 回填的全量写）+ 6 次改族（含逐行抽干整族）→ 删 manifest 原地重建逐条相等
 * → 真实库 23 文件 sha256 不变」
 *
 * 被测：0.27.0 P0 分族存储（HEAD b83a7e4；R1~R10 累计修 72 缺陷；R10 全量 536 项 / 527 过 / 0 失败）。
 * 布局：`library/<typeId 清洗>/<族~sha1前8>[.N].jsonl` + `_type.json` / `_index.json`；
 * manifest schema 3 / layout "family"。
 *
 * 与 R9 / R10 realuse 的**分工**（不重复它们的判据）：
 *   ① 迁移后 12 分类只在「结构」层面核对：`_index.families[].file` 与 manifest.bucket.file 用**完整相对路径**
 *      对账（R9/R10 只比 basename）、每个分类的族文件集合 = 该分类行的族键按 familyRelPath 推导的集合
 *      （不信任 manifest）、`_index.created` 在非空分类必须缺席、`total === Σcount`；
 *      迁移语义只做「id 集合 + 去掉 family 后 JSON 全等」一条（族键推导已在 R1/R5/R10 单测）。
 *   ② 200 条真实召回（**全部 200 条可见意图各 1 次，不是抽样**）：默认召回在窗口 A/B 上确定；
 *      另外要求「同一意图 all:true 全库检索时**必须召回到它自己**」——这是真实使用里
 *      「查我记过的那件事能不能翻到」的硬判据（R7/R8/R9/R10 都没断言自命中）。
 *   ③ 连记 25 条覆盖真实 12 分类，其中第 7 条**不带 outcome（落 pending）**、第 8 条带 `verdicts`
 *      回填——这条走的是**全量写**路径（writeStore），realuse 里第一次把「部分写 + 全量写」混在
 *      同一个连续记账序列里；每步都要求「数据文件只动本轮分类」，全量写那步允许 `_index` 全量重写
 *      （全量写的定义如此），但数据文件仍必须只动 2 个分类。随后 6 次改族：清空单行族 / 并入既有族 /
 *      搬到全新族 / 跨分类改挂 / 用另一行重建被清空的族名 / **把一个真实族逐行抽干**（每次旧族文件缩
 *      1 行、最后一次必须消失）。抽干是 R9/R10 单次搬行没有覆盖的路径。
 *   ④ 删 manifest 原地重建：399 条逐条 JSON 全等；buckets / 类型 id→名称 / stats 计数口径 /
 *      recent / pending / taskIndex / 每个分类 `_index` 的结构化视图全部相等；**族文件（.jsonl）
 *      逐字节不变**（`_index.json` 的 families 顺序是缓存顺序，重建后允许按扫描顺序重排，
 *      因此按结构化视图比、不按文本比——这不是数据判据）。
 *   ⑤ 全程真实库只读：23 个数据文件 sha256 前后一致，真实库仍是无 library/ 的 schema 2。
 *
 * 明确不列入判据（设计口径 / 既有已知限制，非本轮缺陷）：
 *   - `stats.byType[*].topTokens` / `stats.topEntities` 是 3 KiB 预算下可裁剪的提示数组（R9 口径）；
 *   - 重建后 `manifest.types` 的顺序、`_index.families` 的顺序（缓存顺序）；
 *   - 并发读窗口、锁忙降级、`_index` 双指纹缺失、typeId 含 `/` 的极端目录反查等 R5~R10 已知限制。
 *
 * 纪律：
 *   - 不 commit、不改版本号、不改 kernel/ui/client 源码；
 *   - 真实库只读，所有写入都发生在 os.tmpdir() 复本；
 *   - 只用公开入口（readStore / readManifest / readManifestFile / readUsage / visibleExperiences /
 *     familyOf / familyRelPath / familyDirOf / bucketTextOf / contentHash / shardsMismatch /
 *     createTools / 迁移 CLI / engram_record / engram_recall）。
 *
 * Run: node --test kernel/tests/iter-0270-r11-realuse.test.mjs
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
  bucketTextOf,
  contentHash,
  familyDirOf,
  familyOf,
  familyRelPath,
  readManifestFile,
  shardsMismatch,
} from '../shard-store.js'
import { readManifest, readStore, readUsage, visibleExperiences } from '../store.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_DIR = process.env.ENGRAM_REAL_LIB || 'C:/Users/yh/WorkDeepSeek/.exp'
const MIGRATE_TOOL = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')
const SESSION_ID = 'sess-0270-r11-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/r11realuse' } } } }

/** 迁移后的已知口径（真实库 374 行 / 41 桶 / 12 分类；R5~R10 实测一致）。 */
const MIGRATED_TOTAL = 374
const MIGRATED_BUCKETS = 41
const MIGRATED_TYPES = 12
const REAL_VISIBLE = 200
const REAL_VISIBLE_TYPES = 11
const REAL_DATA_FILES = 23
const RECORD_COUNT = 25
const FAMILY_CHANGE_COUNT = 6

/**
 * 25 条连记：真实 12 分类轮转两轮，族名用真实使用里会出现的形态（空格 / 斜杠 / emoji / 中文），
 * 意图互不相同（避免被 upsert 的近似取代合并成一条）。
 * 第 7 条不带 outcome（落 pending）、第 8 条带 verdicts 回填（走全量写路径）。
 */
const RECORD_FAMILIES = ['R11连记族 甲', 'R11连记族/乙', 'R11连记族😀丙', 'R11连记族丁', 'R11连记族戊', 'R11连记族己']
const PENDING_INDEX = 6
const VERDICT_INDEX = 7
const RECORD_TOPICS = [
  '把交叉表导出结果做成一份验收样例',
  '给依赖顺序调整后的提交补一次核对',
  '补一条磁盘告警恢复后的回归步骤',
  '记录一次断线重连后的健康检查',
  '把长文分节后做一次目录校验',
  '整理一次交接清单的签字页',
  '记录一次回归轮次的排序调整',
  '做一次抽样复核并登记偏差',
  '记录一次依赖升级后的兼容性检查',
  '替换演示文稿母版后复核占位符',
  '做一次里程碑偏差复盘',
  '整理一次工单分类的人工纠正',
  '记录一次锁文件清理后的读写验证',
  '把调研笔记归并成一页摘要',
  '记录一次同步失败后的补发',
  '复核一次发布清单的检查项',
  '记录一次权限变更后的回归',
  '整理一次会议结论的行动项',
  '做一次旧数据归档前的抽样',
  '记录一次总线重启后的连通性验证',
  '记录一次镜像同步后的比对',
  '整理一次缺陷复现的最小步骤',
  '做一次脚本参数变更后的复跑',
  '记录一次容量水位告警',
  '复核一次跨平台渲染的差异',
]

const tmpDirs = new Set()
const session = {
  dir: null,
  typeSnapshots: null,
  records: [],
  recordCalls: 0,
  changedRows: [],
  familyChecks: [],
}

let realDataBefore = null

/* ---------------------------------------------------------------- 通用工具 */

function newTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.add(dir)
  return dir
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function readRows(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
}

/** 目录树快照（相对路径 → sha256）。 */
function snapshotTree(dir) {
  const out = {}
  const walk = (relative) => {
    let entries = []
    try {
      entries = fs.readdirSync(path.join(dir, relative), { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))
    } catch {
      return
    }
    for (const entry of entries) {
      const rel = relative === '' ? entry.name : path.join(relative, entry.name)
      if (entry.isDirectory()) walk(rel)
      else out[rel.split(path.sep).join('/')] = sha256File(path.join(dir, rel))
    }
  }
  walk('')
  return out
}

/** 一个分类目录里「数据文件」的快照（只看 .jsonl）：判断「数据是否只写到了预期分类」。 */
function snapshotFamilyData(dir, manifest) {
  const out = new Map()
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const typeDir = familyDirOf(dir, typeId)
    const files = {}
    let names = []
    try {
      names = fs.readdirSync(typeDir).sort()
    } catch {
      names = []
    }
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.jsonl')) continue
      files[name] = sha256File(path.join(typeDir, name))
    }
    out.set(typeId, files)
  }
  return out
}

/** 一个分类目录里「元数据文件」的快照（_type.json / _index.json）。 */
function snapshotTypeMeta(dir, manifest) {
  const out = new Map()
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const typeDir = familyDirOf(dir, typeId)
    const files = {}
    for (const name of ['_type.json', '_index.json']) {
      const file = path.join(typeDir, name)
      if (fs.existsSync(file)) files[name] = sha256File(file)
    }
    out.set(typeId, files)
  }
  return out
}

function changedMapKeys(before, after) {
  const changed = []
  for (const [key, value] of before) if (JSON.stringify(after.get(key)) !== JSON.stringify(value)) changed.push(key)
  for (const key of after.keys()) if (!before.has(key)) changed.push(key)
  return changed.sort()
}

/** 真实库的 23 个数据文件：manifest + tag-registry + usage + buckets/*.jsonl。 */
function snapshotRealData() {
  const files = {}
  const add = (file, label) => {
    if (fs.existsSync(file)) files[label] = sha256File(file)
  }
  add(path.join(REAL_DIR, 'manifest.json'), 'manifest.json')
  add(path.join(REAL_DIR, 'tag-registry.json'), 'tag-registry.json')
  add(path.join(REAL_DIR, 'usage.jsonl'), 'usage.jsonl')
  add(path.join(REAL_DIR, 'usage.jsonl.1'), 'usage.jsonl.1')
  let names = []
  try {
    names = fs.readdirSync(path.join(REAL_DIR, 'buckets')).filter((name) => name.endsWith('.jsonl')).sort()
  } catch {
    names = []
  }
  for (const name of names) add(path.join(REAL_DIR, 'buckets', name), `buckets/${name}`)
  const text = Object.entries(files).sort(([left], [right]) => left.localeCompare(right)).map(([name, hash]) => `${name}:${hash}`).join('\n')
  return {
    files,
    count: Object.keys(files).length,
    digest: crypto.createHash('sha256').update(text).digest('hex'),
  }
}

/** 真实库 → os.tmpdir() 只读复本（只复制库数据，不复制 skills/备份/日志/锁）。 */
function copyRealLibrary(tag) {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在或缺 manifest.json：${REAL_DIR}`)
  const dir = newTempDir(`exp0270-r11-${tag}-`)
  for (const name of ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']) {
    const source = path.join(REAL_DIR, name)
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dir, name))
  }
  fs.cpSync(path.join(REAL_DIR, 'buckets'), path.join(dir, 'buckets'), { recursive: true })
  assert.ok(!path.resolve(dir).startsWith(`${path.resolve(REAL_DIR)}${path.sep}`), `复本落在真实库里面了：${dir}`)
  return dir
}

function runMigrate(dir) {
  return spawnSync(process.execPath, [MIGRATE_TOOL, '--data-dir', dir], {
    encoding: 'utf8',
    timeout: 180000,
    maxBuffer: 32 * 1024 * 1024,
  })
}

function makeToolsFor(dataDir) {
  return createTools({
    ...ENGINE_CONFIG_DEFAULTS,
    dataDir,
    sessionsRoot: path.join(dataDir, 'sessions'),
    cwd: 'C:/work/r11realuse',
    autoBind: false,
  }, (definition) => definition)
}

function toolOf(tools, name) {
  const tool = tools.find((candidate) => candidate.name === name)
  assert.ok(tool, `工具面里没有 ${name}`)
  return tool
}

function rowsOfType(store, typeId) {
  return store.experiences.filter((row) => String(row.typeId || 'ty_other') === String(typeId))
}

function normalizeBuckets(manifest) {
  return manifest.buckets
    .map((bucket) => ({
      file: String(bucket.file),
      typeId: String(bucket.typeId),
      family: String(bucket.family),
      count: Number(bucket.count),
      bytes: Number(bucket.bytes),
      latestTs: String(bucket.latestTs || ''),
      hash: String(bucket.hash),
    }))
    .sort((left, right) => left.file.localeCompare(right.file))
}

function typeNameMap(manifest) {
  return new Map(manifest.types.map((type) => [String(type.id), String(type.name)]))
}

/** 按 id 比较两份 store 的每一行 JSON。 */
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

/** 旧行逐条 JSON 不变（用于「记录/改族不重写无关行」）。 */
function assertRowsUnchangedById(afterStore, beforeStore, label, ignoreIds = new Set()) {
  const afterById = new Map(afterStore.experiences.map((row) => [String(row.id), JSON.stringify(row)]))
  const problems = []
  for (const row of beforeStore.experiences) {
    const id = String(row.id)
    if (ignoreIds.has(id)) continue
    if (!afterById.has(id)) {
      problems.push(`缺行 ${id}`)
      continue
    }
    if (afterById.get(id) !== JSON.stringify(row)) problems.push(`旧行被改写 ${id}`)
  }
  assert.deepEqual(problems, [], `${label}：\n- ${problems.slice(0, 15).join('\n- ')}`)
}

/** 扫描 library/ 下所有分类族文件里的行（不信任 manifest）。 */
function scanLibraryRows(dataDir) {
  const out = []
  const root = path.join(dataDir, 'library')
  let typeDirNames = []
  try {
    typeDirNames = fs.readdirSync(root).sort()
  } catch {
    typeDirNames = []
  }
  for (const typeDirName of typeDirNames) {
    if (typeDirName.startsWith('.')) continue
    const typeDir = path.join(root, typeDirName)
    let isDir = false
    try {
      isDir = fs.statSync(typeDir).isDirectory()
    } catch {
      isDir = false
    }
    if (!isDir) continue
    const isClassDir = fs.existsSync(path.join(typeDir, '_index.json'))
      || fs.existsSync(path.join(typeDir, '_type.json'))
      || /^ty_/i.test(typeDirName)
    if (!isClassDir) continue
    const names = fs.readdirSync(typeDir).filter((name) => name.toLowerCase().endsWith('.jsonl')).sort()
    for (const name of names) {
      const rel = `library/${typeDirName}/${name}`
      for (const row of readRows(path.join(typeDir, name))) out.push({ rel, row })
    }
  }
  return out
}

/** 磁盘 ↔ 读库逐行对账（不多不少、id 全局唯一）。 */
function assertDiskMatchesStore(dataDir, store, label) {
  const scanned = scanLibraryRows(dataDir)
  assert.equal(scanned.length, store.experiences.length, `${label}：磁盘 ${scanned.length} 行，读库 ${store.experiences.length} 行`)
  const byId = new Map()
  for (const { rel, row } of scanned) {
    const id = String(row.id)
    if (!byId.has(id)) byId.set(id, [])
    byId.get(id).push(rel)
  }
  const duplicated = [...byId.entries()].filter(([, files]) => files.length > 1)
  assert.deepEqual(duplicated.slice(0, 10).map(([id, files]) => `${id}→${files.join(',')}`), [], `${label}：磁盘上同一 id 出现在多个族文件`)
  const storeIds = new Set(store.experiences.map((row) => String(row.id)))
  assert.deepEqual([...storeIds].filter((id) => !byId.has(id)).slice(0, 10), [], `${label}：读库有但磁盘没有的行`)
  assert.deepEqual([...byId.keys()].filter((id) => !storeIds.has(id)).slice(0, 10), [], `${label}：磁盘有但读库没有的行`)
}

/**
 * 一个分类目录的结构化对账：
 * `_index.families[].file`（完整相对路径）↔ manifest.bucket.file ↔ 磁盘文件（count/bytes/hash/latestTs）↔
 * 文件里的行（family/typeId）↔ 读库；另外核 `total === Σcount`、`unfiled`、非空分类无 `created`。
 */
function assertTypeDirMatchesManifest(dataDir, manifest, typeId, rowsOfThisType, label) {
  const typeDir = familyDirOf(dataDir, typeId)
  assert.ok(fs.existsSync(typeDir), `${label}：${typeId} 分类目录不存在`)
  const indexFile = path.join(typeDir, '_index.json')
  assert.ok(fs.existsSync(indexFile), `${label}：${typeId} 缺 _index.json`)
  const index = readJson(indexFile)
  assert.equal(String(index.typeId), String(typeId), `${label}：${typeId} _index.typeId 不一致`)
  assert.equal(Number(index.total), rowsOfThisType.length, `${label}：${typeId} _index.total=${index.total}，实际 ${rowsOfThisType.length}`)
  assert.equal(
    Number(index.unfiled),
    rowsOfThisType.filter((row) => familyOf(row) === '未分族').length,
    `${label}：${typeId} _index.unfiled 与实际未分族行数不一致`,
  )
  const entries = Array.isArray(index.families) ? index.families : []
  assert.equal(entries.reduce((sum, entry) => sum + (Number(entry.count) || 0), 0), Number(index.total), `${label}：${typeId} _index.total ≠ Σ(count)`)
  if (rowsOfThisType.length > 0) assert.equal(index.created, undefined, `${label}：${typeId} 非空分类仍带 created:true`)
  const buckets = manifest.buckets.filter((bucket) => String(bucket.typeId) === String(typeId))
  assert.equal(entries.length, buckets.length, `${label}：${typeId} _index.families=${entries.length}，manifest 分桶 ${buckets.length}`)
  const indexByFile = new Map(entries.map((entry) => [String(entry.file || ''), entry]))
  const diskIds = new Set()
  for (const bucket of buckets) {
    const rel = String(bucket.file || '')
    const entry = indexByFile.get(rel)
    assert.ok(entry !== undefined, `${label}：${typeId} _index 缺族文件 ${rel}（完整相对路径对账）`)
    assert.equal(String(entry.family), String(bucket.family), `${label}：${typeId}/${rel} _index.family 与 manifest 不一致`)
    assert.equal(Number(entry.count), Number(bucket.count), `${label}：${typeId}/${rel} _index.count 与 manifest 不一致`)
    assert.equal(Number(entry.bytes), Number(bucket.bytes), `${label}：${typeId}/${rel} _index.bytes 与 manifest 不一致`)
    assert.equal(String(entry.latestTs || ''), String(bucket.latestTs || ''), `${label}：${typeId}/${rel} _index.latestTs 与 manifest 不一致`)
    assert.equal(String(entry.hash), String(bucket.hash), `${label}：${typeId}/${rel} _index.hash 与 manifest 不一致`)
    assert.equal(path.dirname(rel), path.join('library', path.basename(typeDir)).split(path.sep).join('/'), `${label}：${rel} 的目录与 typeId 目录不符`)
    const file = path.join(dataDir, rel)
    assert.ok(fs.existsSync(file), `${label}：${typeId}/${rel} 族文件不存在`)
    const rows = readRows(file)
    assert.equal(rows.length, Number(entry.count), `${label}：${typeId}/${rel} 实际 ${rows.length} 行，索引 ${entry.count}`)
    const text = bucketTextOf(rows)
    assert.equal(Buffer.byteLength(text, 'utf8'), Number(entry.bytes), `${label}：${typeId}/${rel} bytes 与索引不一致`)
    assert.equal(contentHash(text), String(entry.hash), `${label}：${typeId}/${rel} 内容 hash 与索引不一致`)
    for (const row of rows) {
      diskIds.add(String(row.id))
      assert.equal(String(row.typeId || 'ty_other'), String(typeId), `${label}：${typeId}/${rel} 里混进了别的分类的行：${row.id}`)
      assert.equal(familyOf(row), String(entry.family), `${label}：${typeId}/${rel} 里行的族键与声明不一致：${row.id}（${familyOf(row)} ≠ ${entry.family}）`)
    }
  }
  // 磁盘族文件集合 = `_index` 声明 = 该分类所有行按 familyRelPath 推导出的集合（不信任 manifest/_index 任一方）。
  const expectedFromRows = [...new Set(rowsOfThisType.map((row) => familyRelPath(typeId, familyOf(row), 0)))]
    .map((rel) => path.basename(rel))
    .sort()
  const diskNames = fs.readdirSync(typeDir).filter((name) => name.toLowerCase().endsWith('.jsonl')).sort()
    .map((name) => name)
  assert.deepEqual(diskNames, [...indexByFile.keys()].map((rel) => path.basename(rel)).sort(), `${label}：${typeId} 磁盘族文件与 _index 声明不一致`)
  assert.deepEqual(diskNames, expectedFromRows, `${label}：${typeId} 磁盘族文件与「行的族键推导」不一致`)
  const storeIds = new Set(rowsOfThisType.map((row) => String(row.id)))
  assert.deepEqual([...storeIds].filter((id) => !diskIds.has(id)).slice(0, 10), [], `${label}：${typeId} 读库行没落盘`)
  assert.deepEqual([...diskIds].filter((id) => !storeIds.has(id)).slice(0, 10), [], `${label}：${typeId} 磁盘行不在读库`)
  const typeMeta = readJson(path.join(typeDir, '_type.json'))
  assert.equal(String(typeMeta.typeId), String(typeId), `${label}：${typeId} _type.json typeId 不一致`)
  assert.equal(String(typeMeta.name), String(typeNameMap(manifest).get(String(typeId))), `${label}：${typeId} _type.json 名字与 manifest 不一致`)
  return index
}

/** 每个分类的状态计数与行重算一致。 */
function assertStatsMatchRows(manifest, store, label) {
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const rows = rowsOfType(store, typeId)
    const visible = rows.filter((row) => row && !row.deleted_at && !row.superseded_by && !row.retired_at)
    const deleted = rows.filter((row) => row && row.deleted_at).length
    const superseded = rows.filter((row) => row && row.superseded_by).length
    const retired = rows.filter((row) => row && row.retired_at).length
    const tasks = new Set(visible.map((row) => String(row.taskId || row.id || ''))).size
    const entry = manifest.stats.byType[typeId]
    if (rows.length === 0) continue // 零行分类没有 stats 项（statsEntries 只按行分组，口径如此）
    assert.ok(entry !== undefined, `${label}：${typeId} 缺 stats.byType 项`)
    assert.equal(Number(entry.count), rows.length, `${label}：${typeId} stats.count=${entry.count}，实际 ${rows.length}`)
    assert.equal(Number(entry.visible), visible.length, `${label}：${typeId} stats.visible=${entry.visible}，实际 ${visible.length}`)
    assert.equal(Number(entry.deleted), deleted, `${label}：${typeId} stats.deleted=${entry.deleted}，实际 ${deleted}`)
    assert.equal(Number(entry.superseded), superseded, `${label}：${typeId} stats.superseded=${entry.superseded}，实际 ${superseded}`)
    assert.equal(Number(entry.retired), retired, `${label}：${typeId} stats.retired=${entry.retired}，实际 ${retired}`)
    assert.equal(Number(manifest.stats.tasksByType[typeId] || 0), tasks, `${label}：${typeId} tasksByType=${manifest.stats.tasksByType[typeId]}，实际 ${tasks}`)
  }
}

/** stats 的计数口径（topTokens/topEntities 是预算可裁剪的提示数组，不比）。 */
function statsCountView(stats) {
  return {
    all: Number(stats.all),
    visible: Number(stats.visible),
    deleted: Number(stats.deleted),
    superseded: Number(stats.superseded),
    retired: Number(stats.retired),
    tasksByType: { ...stats.tasksByType },
    byType: Object.fromEntries(Object.entries(stats.byType).map(([typeId, entry]) => [typeId, {
      count: Number(entry.count),
      visible: Number(entry.visible),
      deleted: Number(entry.deleted),
      superseded: Number(entry.superseded),
      retired: Number(entry.retired),
    }])),
  }
}

/** `_index` 的结构化视图（families 按完整相对路径排序，顺序不参与比较）。 */
function indexView(dataDir, typeId) {
  const parsed = readJson(path.join(familyDirOf(dataDir, typeId), '_index.json'))
  return {
    typeId: String(parsed.typeId),
    total: Number(parsed.total),
    unfiled: Number(parsed.unfiled),
    created: parsed.created === true,
    families: (Array.isArray(parsed.families) ? parsed.families : [])
      .map((entry) => ({
        file: String(entry.file),
        family: String(entry.family),
        count: Number(entry.count),
        bytes: Number(entry.bytes),
        latestTs: String(entry.latestTs || ''),
        hash: String(entry.hash),
      }))
      .sort((left, right) => left.file.localeCompare(right.file)),
  }
}

function canonicalTaskIndex(manifest) {
  const index = manifest.taskIndex !== null && manifest.taskIndex !== undefined && typeof manifest.taskIndex === 'object' && !Array.isArray(manifest.taskIndex)
    ? manifest.taskIndex
    : {}
  const out = {}
  for (const key of Object.keys(index).sort()) {
    out[key] = String(index[key] === undefined || index[key] === null ? '' : index[key])
      .split(',')
      .map((typeId) => typeId.trim())
      .filter((typeId) => typeId !== '')
      .sort()
      .join(',')
  }
  return out
}

function recentView(manifest) {
  return (Array.isArray(manifest.recent) ? manifest.recent : []).map((entry) => ({
    sessionId: String(entry.sessionId || ''),
    id: String(entry.id || ''),
    typeId: String(entry.typeId || ''),
    intent: String(entry.intent || ''),
    at: String(entry.at || ''),
  }))
}

function pendingView(manifest) {
  return (Array.isArray(manifest.pending) ? manifest.pending : []).map((entry) => ({
    id: String(entry.id || ''),
    typeId: String(entry.typeId || ''),
    intent: String(entry.intent || ''),
  }))
}

/** 整库磁盘快照：不允许留下 `.tmp` / `.bak` / `.lock`（真实使用里会污染 Git 工作区）。 */
function leftoverWorkFiles(dir) {
  const out = []
  const walk = (relative) => {
    let entries = []
    try {
      entries = fs.readdirSync(path.join(dir, relative), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const rel = relative === '' ? entry.name : path.join(relative, entry.name)
      const posix = rel.split(path.sep).join('/')
      if (posix === 'sessions' || posix.startsWith('sessions/')) continue
      if (entry.isDirectory()) {
        if (entry.name.endsWith('.lock')) {
          out.push(`${posix}/（锁目录残留）`)
          continue
        }
        walk(rel)
      } else if (/\.(tmp|bak)$/u.test(entry.name)) {
        out.push(posix)
      }
    }
  }
  walk('')
  return out
}

/** 连续记账里「一次写入只动预期分类的数据文件」的判据。 */
function changedFamilyDataTypes(before, after) {
  return changedMapKeys(before, after)
}

/* ---------------------------------------------------------------- 前置 */

before(() => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, `前置：真实库应还没迁移（不该有 library/）：${REAL_DIR}`)
  const realManifest = readJson(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(Number(realManifest.schema), 2, `前置：真实库 schema 应为 2，实际 ${realManifest.schema}`)
  assert.equal(realManifest.layout, undefined, `前置：真实库不应有 layout，实际 ${realManifest.layout}`)
  realDataBefore = snapshotRealData()
  assert.equal(realDataBefore.count, REAL_DATA_FILES, `前置：真实库数据文件应为 ${REAL_DATA_FILES} 个，实际 ${realDataBefore.count}：${Object.keys(realDataBefore.files).join(', ')}`)
  console.log(`[r11-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r11-realuse] 真实库数据文件 ${realDataBefore.count} 个，digest=${realDataBefore.digest.slice(0, 16)}…`)
})

/* ---------------------------------------------------------------- ① */

test('① 迁移后 12 个分类逐一结构化对账：完整相对路径 + 族文件集合由行推导；每类快照作为后续基线', { timeout: 600000 }, () => {
  const dir = copyRealLibrary('catalog')
  const beforeStore = readStore(dir)
  assert.equal(beforeStore.experiences.length, MIGRATED_TOTAL, `迁移前应为 ${MIGRATED_TOTAL} 条，实际 ${beforeStore.experiences.length}`)
  const result = runMigrate(dir)
  assert.equal(result.status, 0, `迁移退出码 ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.match(result.stdout, /一致性校验通过（0 差异）/, `迁移一致性校验没通过：\n${result.stdout}\n${result.stderr}`)

  const store = readStore(dir)
  const manifest = readManifest(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL, `迁移后应为 ${MIGRATED_TOTAL} 条，实际 ${store.experiences.length}`)
  assert.equal(manifest.buckets.length, MIGRATED_BUCKETS, `迁移后应为 ${MIGRATED_BUCKETS} 桶，实际 ${manifest.buckets.length}`)
  assert.equal(manifest.layout, FAMILY_LAYOUT, `迁移后 layout 应为 family，实际 ${manifest.layout}`)
  assert.equal(manifest.schema, FAMILY_SCHEMA, `迁移后 schema 应为 ${FAMILY_SCHEMA}，实际 ${manifest.schema}`)
  assert.equal(manifest.types.length, MIGRATED_TYPES, `迁移后应是 ${MIGRATED_TYPES} 个分类，实际 ${manifest.types.length}`)
  assert.equal(shardsMismatch(dir, manifest), false, '迁移后 manifest 与 library/ 不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '迁移后不应登记重复 id')

  // 迁移语义只核对两条：id 集合不变、除 family 外逐字段相等（族键推导已有 R1/R5/R10 覆盖）。
  const beforeById = new Map(beforeStore.experiences.map((row) => [String(row.id), row]))
  const strippedProblems = []
  for (const row of store.experiences) {
    const before = beforeById.get(String(row.id))
    if (before === undefined) {
      strippedProblems.push(`多出 ${row.id}`)
      continue
    }
    const left = { ...before }
    const right = { ...row }
    delete left.family
    delete right.family
    if (JSON.stringify(left) !== JSON.stringify(right)) strippedProblems.push(`family 之外字段不一致 ${row.id}`)
  }
  for (const id of beforeById.keys()) if (!store.experiences.some((row) => String(row.id) === id)) strippedProblems.push(`缺少 ${id}`)
  assert.deepEqual(strippedProblems.slice(0, 10), [], `迁移改动了 family 以外的字段：\n- ${strippedProblems.slice(0, 10).join('\n- ')}`)

  // 12 个分类逐一结构化对账。
  const summary = []
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const rows = rowsOfType(store, typeId)
    assert.ok(rows.length > 0, `迁移后分类 ${typeId}（${type.name}）应是非空分类（真实库 12 类都有行）`)
    const index = assertTypeDirMatchesManifest(dir, manifest, typeId, rows, '① 迁移后')
    const rels = new Set(index.families.map((entry) => String(entry.file)))
    for (const rel of rels) assert.match(rel, /^library\/[^/]+\/[^/]+\.jsonl$/, `① 族文件相对路径形状不对：${rel}`)
    summary.push(`${type.name}:${rows.length}行/${index.families.length}族`)
  }
  assert.equal(summary.length, MIGRATED_TYPES, '12 个分类应逐一核对')
  assertStatsMatchRows(manifest, store, '① 迁移后')
  assertDiskMatchesStore(dir, store, '① 迁移后')
  // 迁移后每一行都带族键（未分族也算落族），不允许空字符串族键。
  const emptyFamily = store.experiences.filter((row) => typeof row.family === 'string' && row.family.trim() === '')
  assert.deepEqual(emptyFamily.slice(0, 5).map((row) => row.id), [], '① 迁移后不应存在空字符串族键的行')

  // library/ 下只应有 12 个分类目录（无幽灵/外来目录）。
  const typeDirNames = fs.readdirSync(path.join(dir, 'library')).filter((name) => !name.startsWith('.')).sort()
  assert.equal(typeDirNames.length, MIGRATED_TYPES, `library/ 下分类目录应为 ${MIGRATED_TYPES} 个，实际 ${typeDirNames.length}：${typeDirNames.join(', ')}`)

  session.dir = dir
  session.typeSnapshots = snapshotFamilyData(dir, manifest)
  assert.equal(session.typeSnapshots.size, MIGRATED_TYPES, '分类快照数不对')
  console.log(`[r11-realuse] ① 迁移后 ${MIGRATED_TOTAL} 条 / ${MIGRATED_BUCKETS} 桶 / ${manifest.types.length} 分类；族文件完整路径对账通过`)
  console.log(`[r11-realuse] ① 12 分类：${summary.join('；')}`)
})

/* ---------------------------------------------------------------- ② */

test(`② ${REAL_VISIBLE} 条真实意图默认召回：窗口 A/B 结果确定、候选合法、覆盖 ${REAL_VISIBLE_TYPES} 类；另有 all:true 全库自命中`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const store = readStore(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL, `② 前置条数不对：${store.experiences.length}`)
  const visible = visibleExperiences(store).filter((row) => row.verdict !== 'skipped' && String(row.intent || '').trim() !== '')
  assert.equal(visible.length, REAL_VISIBLE, `真实可见意图应为 ${REAL_VISIBLE} 条，实际 ${visible.length}`)
  const visibleIds = new Set(visible.map((row) => String(row.id)))
  const visibleById = new Map(visible.map((row) => [String(row.id), row]))
  const expectedTypes = new Set(visible.map((row) => String(row.typeId || 'ty_other')))
  assert.equal(expectedTypes.size, REAL_VISIBLE_TYPES, `真实可见分类应为 ${REAL_VISIBLE_TYPES} 个，实际 ${expectedTypes.size}`)

  const windowA = makeToolsFor(dir)
  const windowB = makeToolsFor(dir)
  const recallA = toolOf(windowA, 'engram_recall')
  const recallB = toolOf(windowB, 'engram_recall')
  const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
  const dataBefore = snapshotFamilyData(dir, readManifest(dir))
  const typeDirsBefore = snapshotTypeMeta(dir, readManifest(dir))
  const usageBefore = readUsage(dir, 50000).length
  const limits = [1, 2, 3, 5, 8]
  const pairMismatch = []
  const selfMiss = []
  const typeCoverage = new Set()
  let totalCandidates = 0
  let emptyCalls = 0
  let weakEmptyCalls = 0

  const assertCandidates = (out, intent, limit, label) => {
    assert.ok(out !== null && typeof out === 'object', `${label}：召回没有返回对象（「${intent.slice(0, 40)}」）`)
    assert.ok(Array.isArray(out.candidates), `${label}：召回 candidates 不是数组（「${intent.slice(0, 40)}」）`)
    assert.ok(out.candidates.length <= limit, `${label}：候选超过 limit=${limit}：${out.candidates.length}`)
    const ids = []
    for (const candidate of out.candidates) {
      assert.ok(Array.isArray(candidate.evidence) && candidate.evidence.length > 0, `${label}：候选缺 evidence`)
      const evidenceId = String((candidate.evidence[0] || {}).id || '')
      assert.ok(evidenceId !== '', `${label}：候选 evidence[0].id 为空`)
      assert.ok(visibleIds.has(evidenceId), `${label}：候选证据 id 不可见/不在库：${evidenceId}`)
      assert.equal(typeof candidate.action, 'string', `${label}：候选缺 action：${evidenceId}`)
      assert.equal(typeof candidate.advantage, 'number', `${label}：候选 advantage 不是数字：${evidenceId}`)
      assert.equal(typeof candidate.support, 'number', `${label}：候选 support 不是数字：${evidenceId}`)
      ids.push(evidenceId)
    }
    assert.equal(new Set(ids).size, ids.length, `${label}：同一次召回出现重复证据 id：${ids.join(', ')}`)
    return ids
  }

  for (let i = 0; i < visible.length; i += 1) {
    const source = visible[i]
    const intent = String(source.intent)
    const limit = limits[i % limits.length]
    let first
    let second
    try {
      first = recallA.execute({ intent, limit }, EXEC)
      second = recallB.execute({ intent, limit, detail: i % 3 === 0 }, EXEC)
    } catch (error) {
      assert.fail(`engram_recall 崩溃（第 ${i + 1} 条「${intent.slice(0, 50)}」）：${error && error.stack}`)
    }
    const firstIds = assertCandidates(first, intent, limit, `第 ${i + 1} 条 窗口 A`)
    assertCandidates(second, intent, limit, `第 ${i + 1} 条 窗口 B`)
    const secondIds = second.candidates.map((candidate) => String((candidate.evidence[0] || {}).id || ''))
    if (JSON.stringify(firstIds) !== JSON.stringify(secondIds)) {
      pairMismatch.push(`第 ${i + 1} 条 limit=${limit}：${firstIds.join(',')} ≠ ${secondIds.join(',')}`)
    }
    if (first.candidates.length === 0) {
      emptyCalls += 1
      // 真实库有弱相关意图：limit=1 时 rankExperiences 会按「topSimilarity<0.2 且 weak」清空候选。
      // 这是设计内的弱相关降噪，但 0 候选必须带 weak 标记。
      if (first.weak === true) weakEmptyCalls += 1
      assert.equal(first.weak, true, `召回 0 候选但不是 weak 弱相关清空（第 ${i + 1} 条「${intent.slice(0, 60)}」/limit=${limit}）`)
    }
    for (const id of firstIds) {
      totalCandidates += 1
      const row = visibleById.get(id)
      if (row !== undefined) typeCoverage.add(String(row.typeId || 'ty_other'))
    }
    // 同一意图 all:true 全库检索：必须能翻到它自己（真实使用里「查我记过的那件事」）。
    const allOut = recallA.execute({ intent, all: true, limit: 8 }, EXEC)
    const allIds = assertCandidates(allOut, intent, 8, `第 ${i + 1} 条 all:true`)
    if (!allIds.includes(String(source.id))) {
      selfMiss.push(`${String(source.id)}（首候选 ${allIds[0] || '无'}）「${intent.slice(0, 40)}」`)
    }
  }

  assert.deepEqual(pairMismatch.slice(0, 10), [], `同一意图默认召回在 A/B 两个窗口上不一致（${pairMismatch.length} 对）：\n- ${pairMismatch.slice(0, 10).join('\n- ')}`)
  assert.deepEqual(selfMiss.slice(0, 10), [], `all:true 全库检索召不到自己（${selfMiss.length} 条）：\n- ${selfMiss.slice(0, 10).join('\n- ')}`)
  assert.deepEqual([...typeCoverage].sort(), [...expectedTypes].sort(), `${REAL_VISIBLE} 条召回命中的分类面应覆盖全部 ${expectedTypes.size} 个可见分类，实际 ${typeCoverage.size}：${[...typeCoverage].join(', ')}`)
  assert.ok(totalCandidates >= REAL_VISIBLE, `200 条默认召回的候选总数过少：${totalCandidates}`)

  const usageAfter = readUsage(dir, 50000)
  // 每条意图 3 次调用：默认窗口 A、默认窗口 B、all:true 窗口 A。
  assert.equal(usageAfter.length - usageBefore, REAL_VISIBLE * 3, `${REAL_VISIBLE} 条意图各 3 次调用应追加 ${REAL_VISIBLE * 3} 行 usage，实际 ${usageAfter.length - usageBefore}`)
  for (const row of usageAfter.slice(usageBefore)) assert.equal(row.tool, 'engram_recall', `usage 行不是 engram_recall：${JSON.stringify(row).slice(0, 160)}`)
  assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore, '召回改写了 manifest.json')
  assert.deepEqual(snapshotFamilyData(dir, readManifest(dir)), dataBefore, '召回改写了族数据文件')
  assert.deepEqual(snapshotTypeMeta(dir, readManifest(dir)), typeDirsBefore, '召回改写了 _type/_index')
  assert.equal(readStore(dir).experiences.length, MIGRATED_TOTAL, '召回后经验条数变了')
  assert.equal(shardsMismatch(dir, readManifest(dir)), false, '召回后 manifest 与 library/ 不一致')

  console.log(`[r11-realuse] ② ${REAL_VISIBLE} 条意图 × （默认 A/B + all:true）：A/B 全等，全部自命中，覆盖 ${typeCoverage.size} 个可见分类，总候选 ${totalCandidates}；0 候选 ${emptyCalls} 次（weak ${weakEmptyCalls}/${emptyCalls}）`)
  console.log('[r11-realuse] ② manifest / 族数据 / _index 均未改写，usage 只追加 600 行')
})

/* ---------------------------------------------------------------- ③ */

test(`③ 连续 ${RECORD_COUNT} 条记录（含 pending→verdict 全量写）+ ${FAMILY_CHANGE_COUNT} 次改族（含逐行抽干整族）：只动预期分类，清空族即删文件`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const before = readStore(dir)
  const beforeManifest = readManifest(dir)
  assert.equal(before.experiences.length, MIGRATED_TOTAL, `③ 前置条数不对：${before.experiences.length}`)
  const typeIdByName = new Map(beforeManifest.types.map((type) => [String(type.name), String(type.id)]))
  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const usageBefore = readUsage(dir, 50000).length
  let dataBaseline = snapshotFamilyData(dir, readManifest(dir))
  let calls = 0

  /* ---- 25 条连续记录 ---- */
  const receipts = []
  let pendingReceiptId = ''
  let metaBaseline = snapshotTypeMeta(dir, beforeManifest)
  for (let i = 0; i < RECORD_COUNT; i += 1) {
    const type = beforeManifest.types[i % beforeManifest.types.length]
    const typeId = String(type.id)
    const typeName = String(type.name)
    const family = RECORD_FAMILIES[i % RECORD_FAMILIES.length]
    const args = {
      intent: `R11 连记第 ${i + 1} 条：${RECORD_TOPICS[i]}（${typeName}；族 ${family}）`,
      action: `R11落盘动作${i}`,
      outcome: i === PENDING_INDEX ? undefined : 'success',
      typeName,
      context: ['代码', '校验'],
      family,
    }
    if (i === VERDICT_INDEX) {
      assert.notEqual(pendingReceiptId, '', '第 8 条必须有前一条 pending 可回填')
      args.verdicts = [{ id: pendingReceiptId, outcome: 'accepted' }]
    }
    let out
    try {
      out = record.execute(args, EXEC)
      calls += 1
    } catch (error) {
      assert.fail(`engram_record 崩溃（第 ${i + 1} 条「${args.intent.slice(0, 40)}」）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `engram_record 没返回回执（第 ${i + 1} 条）`)
    assert.equal(out.action, 'added', `全新意图应新增（第 ${i + 1} 条）：${out.action}`)
    assert.equal(String(out.typeName), typeName, `记录落到别的分类（第 ${i + 1} 条）：${out.typeName}`)
    assert.ok(typeof out.id === 'string' && out.id !== '', `回执缺 id（第 ${i + 1} 条）`)
    if (i === PENDING_INDEX) {
      assert.equal(out.verdict, 'pending', `第 ${i + 1} 条不带 outcome 应落 pending，实际 ${out.verdict}`)
      pendingReceiptId = String(out.id)
    }
    if (i === VERDICT_INDEX) {
      assert.equal(out.verdicts && Number(out.verdicts.ok), 1, `第 ${i + 1} 条 pending 回填失败：${JSON.stringify(out.verdicts)}`)
      const pendingRow = readStore(dir).experiences.find((row) => String(row.id) === pendingReceiptId)
      assert.ok(pendingRow !== undefined, '回填后找不到 pending 行')
      assert.equal(pendingRow.verdict, 'decided', `回填后 pending 行仍是 ${pendingRow.verdict}`)
    }
    receipts.push({ id: String(out.id), typeId, typeName, family, step: i + 1 })

    // 第 8 条带 verdicts → 慢路径全量写：数据文件只应变 2 个分类（pending 行所在族 + 本条所在族），
    // 而 `_index` 会被全量写按行序重排（全量写的定义），因此那一步只对数据文件做「只动预期分类」判据。
    const expectedTypes = i === VERDICT_INDEX
      ? [typeId, String(beforeManifest.types[PENDING_INDEX % beforeManifest.types.length].id)]
      : [typeId]
    const current = readStore(dir)
    const currentManifest = readManifest(dir)
    const row = current.experiences.find((candidate) => String(candidate.id) === String(out.id))
    assert.ok(row !== undefined, `读回缺少刚记录的 id：${out.id}（第 ${i + 1} 条）`)
    assert.equal(String(row.typeId), typeId, `新记录 typeId 落错：${row.typeId} ≠ ${typeId}（第 ${i + 1} 条）`)
    assert.equal(familyOf(row), family, `新记录族键落错：${familyOf(row)} ≠ ${family}（第 ${i + 1} 条）`)
    const rel = familyRelPath(typeId, family)
    assert.ok(fs.existsSync(path.join(dir, rel)), `族文件不存在：${rel}（第 ${i + 1} 条）`)
    assert.ok(readRows(path.join(dir, rel)).some((diskRow) => String(diskRow.id) === String(out.id)), `族文件里没有新记录：${rel}`)
    const nowData = snapshotFamilyData(dir, currentManifest)
    const changedData = changedFamilyDataTypes(dataBaseline, nowData)
    assert.deepEqual(changedData, [...expectedTypes].sort(), `③ 第 ${i + 1} 条数据文件只应动 ${expectedTypes.sort().join(', ')}，实际 ${changedData.join(', ')}`)
    if (i !== VERDICT_INDEX) {
      const metaChanged = changedMapKeys(metaBaseline, snapshotTypeMeta(dir, currentManifest))
      assert.deepEqual(metaChanged, [String(typeId)], `③ 第 ${i + 1} 条 _type/_index 只应动 ${typeId}，实际 ${metaChanged.join(', ')}`)
    }
    assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, `③ 第 ${i + 1} 条记录后 manifest 与磁盘不一致`)
    assert.equal(readManifestFile(dir).duplicates, undefined, `③ 第 ${i + 1} 条不应登记重复 id`)
    for (const changedType of expectedTypes) {
      assertTypeDirMatchesManifest(dir, currentManifest, changedType, rowsOfType(current, changedType), `③ 第 ${i + 1} 条（${typeName}）`)
    }
    dataBaseline = nowData
    metaBaseline = snapshotTypeMeta(dir, currentManifest)
  }
  assert.equal(new Set(receipts.map((item) => item.id)).size, RECORD_COUNT, `${RECORD_COUNT} 条记录拿到了重复 id`)
  const afterRecords = readStore(dir)
  const afterRecordsManifest = readManifest(dir)
  const expectedTotal = MIGRATED_TOTAL + RECORD_COUNT
  assert.equal(afterRecords.experiences.length, expectedTotal, `${RECORD_COUNT} 条后应为 ${expectedTotal} 条，实际 ${afterRecords.experiences.length}`)
  // 新增分桶数 = 25 条里不同的 (typeId, family) 组合数（都在新族名上，与迁移出的 41 桶不相交）。
  const newPairs = new Set(receipts.map((item) => `${item.typeId}\u0000${item.family}`))
  const migratedPairs = new Set(before.experiences.map((row) => `${String(row.typeId)}\u0000${familyOf(row)}`))
  const trulyNew = [...newPairs].filter((pair) => !migratedPairs.has(pair))
  assert.equal(afterRecordsManifest.buckets.length, MIGRATED_BUCKETS + trulyNew.length, `${RECORD_COUNT} 条后应新增 ${trulyNew.length} 桶，实际 ${afterRecordsManifest.buckets.length - MIGRATED_BUCKETS}`)
  assertRowsUnchangedById(afterRecords, before, `③ ${RECORD_COUNT} 条记录改写了旧行`, new Set(receipts.map((item) => item.id)))
  assert.equal(readUsage(dir, 50000).length - usageBefore, calls, `${calls} 次记录应追加 ${calls} 行 usage，实际 ${readUsage(dir, 50000).length - usageBefore}`)
  assertStatsMatchRows(afterRecordsManifest, afterRecords, `③ ${RECORD_COUNT} 条后`)
  for (const type of afterRecordsManifest.types) {
    assertTypeDirMatchesManifest(dir, afterRecordsManifest, String(type.id), rowsOfType(afterRecords, String(type.id)), `③ ${RECORD_COUNT} 条后`)
  }
  assertDiskMatchesStore(dir, afterRecords, `③ ${RECORD_COUNT} 条后`)
  session.records = receipts
  session.recordCalls = calls

  /* ---- 6 次改族：选行全部基于真实库迁移出来的行（排除本轮 25 条），确定性可复现 ---- */
  const receiptIdSet = new Set(receipts.map((item) => item.id))
  /** 候选行：可见、非 pending/skipped、intent 非空、且 (intent, action) 在活跃行里全局唯一（保证重记命中它自己）。 */
  const keyCount = new Map()
  for (const row of afterRecords.experiences) {
    if (!row || row.deleted_at || row.superseded_by || row.retired_at) continue
    const key = `${row.intent}\u0000${row.action}`
    keyCount.set(key, (keyCount.get(key) || 0) + 1)
  }
  const candidateRows = afterRecords.experiences.filter((row) => {
    if (receiptIdSet.has(String(row.id))) return false
    if (!row || row.deleted_at || row.superseded_by || row.retired_at) return false
    if (row.verdict === 'pending' || row.verdict === 'skipped') return false
    if (String(row.intent || '').trim() === '') return false
    if (typeof row.outcome !== 'string' || row.outcome.trim() === '') return false
    return keyCount.get(`${row.intent}\u0000${row.action}`) === 1
  }).sort((left, right) => (String(left.typeId) < String(right.typeId) ? -1
    : String(left.typeId) > String(right.typeId) ? 1
      : (String(left.id) < String(right.id) ? -1 : 1)))
  const byTypeFamily = new Map()
  for (const row of candidateRows) {
    const key = `${String(row.typeId)}\u0000${familyOf(row)}`
    if (!byTypeFamily.has(key)) byTypeFamily.set(key, [])
    byTypeFamily.get(key).push(row)
  }
  const familiesOfType = (typeId) => new Map([...byTypeFamily.entries()]
    .filter(([key]) => key.split('\u0000')[0] === String(typeId))
    .map(([key, rows]) => [key.split('\u0000')[1], rows]))
  const allFamilyRows = new Map()
  for (const row of afterRecords.experiences) {
    if (receiptIdSet.has(String(row.id))) continue
    if (!row || row.deleted_at || row.superseded_by || row.retired_at) continue
    const key = `${String(row.typeId)}\u0000${familyOf(row)}`
    if (!allFamilyRows.has(key)) allFamilyRows.set(key, [])
    allFamilyRows.get(key).push(row)
  }
  const countFamily = (typeId, family) => (allFamilyRows.get(`${String(typeId)}\u0000${family}`) || []).length

  // 选一个「族多、单行族也有得多」的分类做主战场（确定性：按 manifest.types 顺序，取得分最高的）。
  let mainType = null
  let mainScore = -1
  for (const type of afterRecordsManifest.types) {
    const typeId = String(type.id)
    const families = [...familiesOfType(typeId).entries()]
    const multi = families.filter(([family]) => countFamily(typeId, family) >= 2)
    const singles = families.filter(([family]) => countFamily(typeId, family) === 1 && family !== '未分族')
    const score = families.length + singles.length * 2 + multi.length
    if (families.length >= 3 && singles.length >= 1 && multi.length >= 3 && score > mainScore) {
      mainScore = score
      mainType = { type: typeId, name: String(type.name) }
    }
  }
  assert.ok(mainType !== null, '③ 找不到「族数 ≥3、有单行族、有 ≥3 个多行族」的分类来做改族用例')
  const mainTypeId = mainType.type
  const mainFamilies = familiesOfType(mainTypeId)
  const familiesWithRows = (predicate) => [...mainFamilies.entries()]
    .filter(([family, rows]) => predicate(family, rows, countFamily(mainTypeId, family)))
    .sort(([left], [right]) => (left < right ? -1 : 1))
  const singleFamily = familiesWithRows((family, rows, total) => total === 1 && family !== '未分族')[0]
  assert.ok(singleFamily !== undefined, '③ 主分类里没有单行族')
  const multiFamilies = familiesWithRows((family, rows, total) => total >= 2)
  assert.ok(multiFamilies.length >= 3, `③ 主分类里多行族不足 3 个：${multiFamilies.length}`)

  const usedIds = new Set()
  const takeRow = (family, rows) => rows.find((row) => !usedIds.has(String(row.id)))
  // (1) 清空族：单行族唯一一行搬进全新族 → 旧族文件必须删。
  const clearRow = singleFamily[1][0]
  usedIds.add(String(clearRow.id))
  const changes = [{
    label: `清空族：${mainType.name}「${singleFamily[0]}」最后一行搬进 R11清空后新族`,
    row: clearRow,
    typeName: mainType.name,
    family: 'R11清空后新族',
    expectChangedTypes: [mainTypeId],
  }]
  // (2) 并入既有族：多行族 A 的一行并入多行族 B（A 还剩 ≥1 行）。
  const mergeSource = multiFamilies[0]
  const mergeTarget = multiFamilies[1]
  const mergeRow = takeRow(mergeSource[0], mergeSource[1])
  assert.ok(mergeRow !== undefined, '③ 找不到并入既有族的行')
  usedIds.add(String(mergeRow.id))
  changes.push({
    label: `并入既有族：「${mergeSource[0]}」一行并入「${mergeTarget[0]}」`,
    row: mergeRow,
    typeName: mainType.name,
    family: mergeTarget[0],
    expectChangedTypes: [mainTypeId],
  })
  // (3) 搬到全新族：另一个多行族的一行搬到 R11全新族。
  const newFamilyRow = takeRow(mergeTarget[0], mergeTarget[1])
  assert.ok(newFamilyRow !== undefined, '③ 找不到搬到全新族的行')
  usedIds.add(String(newFamilyRow.id))
  changes.push({
    label: `搬到全新族：「${mergeTarget[0]}」一行搬到「R11全新族」`,
    row: newFamilyRow,
    typeName: mainType.name,
    family: 'R11全新族',
    expectChangedTypes: [mainTypeId],
  })
  // (4) 跨分类改挂：另一个分类的单行族，搬到主分类的全新族。
  let crossCase = null
  const otherTypes = afterRecordsManifest.types.filter((type) => String(type.id) !== mainTypeId && String(type.id) !== 'ty_other')
  for (const type of otherTypes) {
    for (const [family, rows] of familiesOfType(type.id)) {
      if (countFamily(type.id, family) !== 1) continue
      const row = rows[0]
      if (usedIds.has(String(row.id))) continue
      crossCase = { typeId: String(type.id), typeName: String(type.name), family, row }
      break
    }
    if (crossCase !== null) break
  }
  assert.ok(crossCase !== null, '③ 找不到可跨分类改挂的单行族真实行')
  usedIds.add(String(crossCase.row.id))
  changes.push({
    label: `跨分类改挂：${crossCase.typeName}「${crossCase.family}」一行搬到「${mainType.name}」R11跨类族`,
    row: crossCase.row,
    typeName: mainType.name,
    family: 'R11跨类族',
    expectChangedTypes: [crossCase.typeId, mainTypeId],
  })
  // (5) 重建被清空的族名：同分类另一行搬回 (1) 清空掉的族名。
  const recreatePool = familiesWithRows((family, rows, total) => total >= 1)
    .flatMap(([family, rows]) => rows.map((row) => ({ family, row })))
    .filter((item) => !usedIds.has(String(item.row.id)))
  assert.ok(recreatePool.length > 0, '③ 找不到用于重建被清空族名的行')
  const recreatePick = recreatePool[0]
  usedIds.add(String(recreatePick.row.id))
  changes.push({
    label: `重建被清空的族名：另一行搬回「${singleFamily[0]}」`,
    row: recreatePick.row,
    typeName: mainType.name,
    family: singleFamily[0],
    expectChangedTypes: [mainTypeId],
  })
  // (6) 逐行抽干：主分类里一个 2 行族（两行都还没被用）逐条搬到 R11抽干目标族。
  let drainFamily = null
  const drainCandidates = [...mainFamilies.entries()]
    .filter(([family, rows]) => rows.length >= 2
      && rows.length === countFamily(mainTypeId, family)
      && rows.every((row) => !usedIds.has(String(row.id))))
    .sort((left, right) => left[1].length - right[1].length)
  if (drainCandidates.length > 0) drainFamily = { family: drainCandidates[0][0], rows: drainCandidates[0][1] }
  assert.ok(drainFamily !== null, '③ 主分类里找不到「整族行都能搬」的多元族来构造逐行抽干')

  const assertFamilyChange = (change, label) => {
    const pre = readStore(dir)
    const preManifest = readManifest(dir)
    const row = change.row
    const preRow = pre.experiences.find((candidate) => String(candidate.id) === String(row.id))
    assert.ok(preRow !== undefined, `${label}：改族前找不到目标行 ${row.id}`)
    const oldFamily = familyOf(preRow)
    const oldTypeId = String(preRow.typeId)
    const oldRel = familyRelPath(oldTypeId, oldFamily)
    assert.ok(fs.existsSync(path.join(dir, oldRel)), `${label}：改族前旧族文件不存在：${oldRel}`)
    const oldFamilyRows = readRows(path.join(dir, oldRel)).filter((item) => familyOf(item) === oldFamily)
    const lastOfFamily = oldFamilyRows.length === 1
    const hitsBefore = Number(preRow.hits || 1)
    const totalBefore = pre.experiences.length
    const dataBefore = snapshotFamilyData(dir, preManifest)
    let out
    try {
      out = record.execute({
        intent: preRow.intent,
        action: preRow.action,
        outcome: preRow.outcome,
        typeName: change.typeName,
        family: change.family,
      }, EXEC)
      calls += 1
    } catch (error) {
      assert.fail(`${label}：engram_record 改族崩溃：${error && error.stack}`)
    }
    assert.equal(out.action, 'updated', `${label}：同做法重记应就地更新，实际 ${out.action}`)
    assert.equal(String(out.id), String(preRow.id), `${label}：改族后 id 变了`)
    assert.equal(Number(out.hits), hitsBefore + 1, `${label}：改族后 hits 应为 ${hitsBefore + 1}，实际 ${out.hits}`)

    // 关键：回执之后、任何读之前看磁盘——写路径必须自洽。
    const rawAfter = readManifestFile(dir)
    assert.equal(shardsMismatch(dir, rawAfter), false, `${label}：回执后 manifest 与磁盘不一致（下一次读会自愈全量写）`)
    assert.equal(rawAfter.duplicates, undefined, `${label}：改族不应登记重复 id`)

    const changedStore = readStore(dir)
    const changedManifest = readManifest(dir)
    const changedRow = changedStore.experiences.find((item) => String(item.id) === String(row.id))
    assert.ok(changedRow !== undefined, `${label}：改族后读不到目标行`)
    const newTypeId = String(changedRow.typeId)
    const newFamily = familyOf(changedRow)
    assert.equal(newTypeId, String(typeIdByName.get(change.typeName)), `${label}：改族后分类应为「${change.typeName}」`)
    assert.equal(newFamily, change.family, `${label}：改族后族键应为「${change.family}」，实际「${newFamily}」`)
    assert.equal(changedStore.experiences.length, totalBefore, `${label}：改族不应改变总条数`)
    const targetRel = familyRelPath(newTypeId, change.family)
    assert.ok(fs.existsSync(path.join(dir, targetRel)), `${label}：目标族文件不存在：${targetRel}`)
    assert.ok(readRows(path.join(dir, targetRel)).some((item) => String(item.id) === String(row.id)), `${label}：目标族文件里没有改过去的行`)
    if (lastOfFamily) {
      assert.equal(fs.existsSync(path.join(dir, oldRel)), false, `${label}：旧族最后一行搬走，旧族文件必须已删：${oldRel}`)
    } else {
      const left = readRows(path.join(dir, oldRel)).filter((item) => familyOf(item) === oldFamily)
      assert.equal(left.length, oldFamilyRows.length - 1, `${label}：旧族应剩 ${oldFamilyRows.length - 1} 行，实际 ${left.length}`)
    }
    // 数据文件只动预期的 1~2 个分类。
    const nowData = snapshotFamilyData(dir, changedManifest)
    const changedDataTypes = changedFamilyDataTypes(dataBefore, nowData)
    assert.deepEqual(changedDataTypes, [...change.expectChangedTypes].sort(), `${label}：数据文件动了预期之外的分类：${changedDataTypes.join(', ')}；只应动 ${[...change.expectChangedTypes].sort().join(', ')}`)
    // 被重记行之外的旧行不得被改写（retireNegatives 的合法副作用按回执 retired 放行）。
    const retiredIds = Array.isArray(out.retired) ? out.retired.map(String) : []
    assertRowsUnchangedById(changedStore, pre, `${label}：改族改写了无关行`, new Set([String(row.id), ...retiredIds]))
    for (const retiredId of retiredIds) {
      const retiredRow = changedStore.experiences.find((item) => String(item.id) === retiredId)
      assert.ok(retiredRow !== undefined && retiredRow.retired_at, `${label}：回执说退休了 ${retiredId}，但读回不是退休态`)
    }
    for (const typeId of new Set([oldTypeId, newTypeId, ...retiredIds.map((id) => String((changedStore.experiences.find((item) => String(item.id) === id) || {}).typeId))])) {
      if (typeId === 'undefined') continue
      assertTypeDirMatchesManifest(dir, changedManifest, typeId, rowsOfType(changedStore, typeId), label)
    }
    assertStatsMatchRows(changedManifest, changedStore, label)
    assert.equal(shardsMismatch(dir, changedManifest), false, `${label} 后 manifest 与磁盘不一致`)
    dataBaseline = nowData
    metaBaseline = snapshotTypeMeta(dir, changedManifest)
    session.familyChecks.push({
      label,
      id: String(row.id),
      oldTypeId,
      newTypeId,
      oldFamily,
      newFamily,
      targetFamily: change.family,
      lastOfFamily,
      oldRel,
      targetRel,
      retiredIds,
    })
    return { out, lastOfFamily, oldRel }
  }

  for (const change of changes) {
    const { lastOfFamily } = assertFamilyChange(change, `③ ${change.label}`)
    console.log(`[r11-realuse] ③ 改族：${change.label}；旧族最后一行=${lastOfFamily}`)
  }
  // (6) 逐行抽干：先搬 1 行（旧族应剩 1 行），再搬最后 1 行（旧族文件必须消失）。
  const drainRel = familyRelPath(mainTypeId, drainFamily.family)
  const drainOriginal = readRows(path.join(dir, drainRel)).length
  assert.ok(drainOriginal >= 2, '③ 抽干族应至少有 2 行')
  const drainChecks = []
  for (let index = 0; index < drainFamily.rows.length; index += 1) {
    const row = drainFamily.rows[index]
    const remaining = drainOriginal - index - 1
    const pre = readStore(dir)
    const preManifest = readManifest(dir)
    const hitsBefore = Number((pre.experiences.find((item) => String(item.id) === String(row.id)) || {}).hits || 1)
    const dataBefore = snapshotFamilyData(dir, preManifest)
    const out = record.execute({ intent: row.intent, action: row.action, outcome: row.outcome, typeName: mainType.name, family: 'R11抽干目标族' }, EXEC)
    calls += 1
    assert.equal(out.action, 'updated', `③ 抽干第 ${index + 1} 行应 updated，实际 ${out.action}`)
    assert.equal(Number(out.hits), hitsBefore + 1, `③ 抽干第 ${index + 1} 行 hits 不对`)
    const changedStore = readStore(dir)
    const changedManifest = readManifest(dir)
    if (remaining > 0) {
      assert.ok(fs.existsSync(path.join(dir, drainRel)), `③ 抽干第 ${index + 1} 行后旧族文件应还剩 ${remaining} 行，但文件已消失`)
      assert.equal(readRows(path.join(dir, drainRel)).length, remaining, `③ 抽干第 ${index + 1} 行后旧族应剩 ${remaining} 行，实际 ${readRows(path.join(dir, drainRel)).length}`)
    } else {
      assert.equal(fs.existsSync(path.join(dir, drainRel)), false, `③ 抽干最后一行后旧族文件必须已删：${drainRel}`)
    }
    const targetRel = familyRelPath(mainTypeId, 'R11抽干目标族')
    assert.ok(readRows(path.join(dir, targetRel)).some((item) => String(item.id) === String(row.id)), `③ 抽干第 ${index + 1} 行不在目标族文件里`)
    const changedDataTypes = changedFamilyDataTypes(dataBefore, snapshotFamilyData(dir, changedManifest))
    assert.deepEqual(changedDataTypes, [mainTypeId], `③ 抽干第 ${index + 1} 行动了别的分类：${changedDataTypes.join(', ')}`)
    assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, `③ 抽干第 ${index + 1} 行后 manifest 与磁盘不一致`)
    assert.equal(readManifestFile(dir).duplicates, undefined, `③ 抽干第 ${index + 1} 行不应登记重复 id`)
    assertRowsUnchangedById(changedStore, pre, '③ 抽干改写了无关行', new Set([String(row.id), ...(Array.isArray(out.retired) ? out.retired.map(String) : [])]))
    assertTypeDirMatchesManifest(dir, changedManifest, mainTypeId, rowsOfType(changedStore, mainTypeId), `③ 抽干第 ${index + 1} 行`)
    assertStatsMatchRows(changedManifest, changedStore, `③ 抽干第 ${index + 1} 行`)
    drainChecks.push({ id: String(row.id), remaining })
    dataBaseline = snapshotFamilyData(dir, changedManifest)
    metaBaseline = snapshotTypeMeta(dir, changedManifest)
  }
  assert.equal(drainChecks.length, drainFamily.rows.length, '③ 抽干步数不对')
  session.familyChecks.push({
    label: `逐行抽干：「${drainFamily.family}」${drainFamily.rows.length} 行逐条搬到 R11抽干目标族`,
    ids: drainFamily.rows.map((row) => String(row.id)),
    typeId: mainTypeId,
    oldRel: drainRel,
  })

  const finalStore = readStore(dir)
  const finalManifest = readManifest(dir)
  const expectedCalls = RECORD_COUNT + changes.length + drainFamily.rows.length
  assert.equal(calls, expectedCalls, `③ 记录调用次数不对：${calls} ≠ ${expectedCalls}`)
  assert.equal(finalStore.experiences.length, MIGRATED_TOTAL + RECORD_COUNT, `③ 改族后总条数应为 ${MIGRATED_TOTAL + RECORD_COUNT}，实际 ${finalStore.experiences.length}`)
  assert.equal(readUsage(dir, 50000).length - usageBefore, calls, `③ 应追加 ${calls} 行 usage，实际 ${readUsage(dir, 50000).length - usageBefore}`)
  assertStatsMatchRows(finalManifest, finalStore, '③ 6 次改族后')
  for (const type of finalManifest.types) {
    assertTypeDirMatchesManifest(dir, finalManifest, String(type.id), rowsOfType(finalStore, String(type.id)), '③ 6 次改族后')
  }
  assertDiskMatchesStore(dir, finalStore, '③ 6 次改族后')
  assert.equal(shardsMismatch(dir, finalManifest), false, '③ 6 次改族后 manifest 与磁盘不一致')
  // 改族不会新增/减少行；把 25 条记录 + 6 次改族涉及的行都记进 session，④ 用它们验证「重建后仍可召回」。
  session.changedRows = [
    ...session.familyChecks.filter((check) => typeof check.id === 'string').map((check) => ({ id: check.id, label: check.label })),
    ...drainFamily.rows.map((row) => ({ id: String(row.id), label: '抽干行' })),
  ]
  // 真实使用里不该在库里留下 .tmp/.bak/.lock 垃圾。
  const leftovers = leftoverWorkFiles(dir)
  assert.deepEqual(leftovers.slice(0, 10), [], `③ 写盘在库里留下临时文件/锁：${leftovers.slice(0, 10).join(', ')}`)
  console.log(`[r11-realuse] ③ 连记 ${RECORD_COUNT} 条（第 8 条走全量写回填 pending）+ 改族 ${FAMILY_CHANGE_COUNT} 次（含抽干 ${drainFamily.rows.length} 行）：${finalStore.experiences.length} 条，${finalManifest.buckets.length} 桶，无 .tmp/.bak/.lock 残留`)
})

/* ---------------------------------------------------------------- ④ */

test(`④ 删 manifest 原地重建：${MIGRATED_TOTAL + RECORD_COUNT} 条逐条 JSON 全等，buckets/stats 计数/recent/pending/taskIndex/各分类 _index 视图相等，族文件逐字节不变`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const preDeletion = readStore(dir)
  const preManifest = readManifest(dir)
  const expectedTotal = MIGRATED_TOTAL + RECORD_COUNT
  assert.equal(preDeletion.experiences.length, expectedTotal, `④ 前置条数不对：${preDeletion.experiences.length}`)
  const preFamilyData = snapshotFamilyData(dir, preManifest)
  const preIndexViews = new Map(preManifest.types.map((type) => [String(type.id), indexView(dir, String(type.id))]))
  const preTypeNames = [...typeNameMap(preManifest).entries()].sort()
  const preTaskIndex = canonicalTaskIndex(preManifest)
  const preRecent = recentView(preManifest)
  const prePending = pendingView(preManifest)
  const preRelById = new Map()
  for (const type of preManifest.types) {
    for (const bucket of preManifest.buckets.filter((item) => String(item.typeId) === String(type.id))) {
      for (const row of readRows(path.join(dir, String(bucket.file)))) preRelById.set(String(row.id), String(bucket.file))
    }
  }
  const preUsage = readUsage(dir, 50000).length

  fs.rmSync(path.join(dir, 'manifest.json'))
  const rebuilt = readStore(dir)
  const rebuiltManifest = readManifest(dir)
  assert.equal(rebuilt.experiences.length, expectedTotal, `④ 重建后应为 ${expectedTotal} 条，实际 ${rebuilt.experiences.length}`)
  assertRowsEqualById(rebuilt, preDeletion, '④ 删 manifest 后原地重建')
  assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT, '④ 重建后 layout 不是 family')
  assert.equal(rebuiltManifest.schema, FAMILY_SCHEMA, `④ 重建后 schema 不是 ${FAMILY_SCHEMA}`)
  assert.deepEqual(normalizeBuckets(rebuiltManifest), normalizeBuckets(preManifest), '④ 重建后的 buckets 声明与删前不一致')
  assert.deepEqual([...typeNameMap(rebuiltManifest).entries()].sort(), preTypeNames, '④ 重建后的类型 id→名称与删前不一致')
  assert.deepEqual(statsCountView(rebuiltManifest.stats), statsCountView(preManifest.stats), '④ 重建后的 stats 计数口径与删前不一致')
  assert.deepEqual(canonicalTaskIndex(rebuiltManifest), preTaskIndex, '④ 重建后的同做法键索引与删前不一致')
  assert.deepEqual(recentView(rebuiltManifest), preRecent, '④ 重建后的 recent 与删前不一致')
  assert.deepEqual(pendingView(rebuiltManifest), prePending, '④ 重建后的 pending 与删前不一致')
  assert.equal(shardsMismatch(dir, rebuiltManifest), false, '④ 重建后 manifest 与 library/ 不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '④ 重建后不应登记重复 id')
  // 族数据文件（.jsonl）逐字节不变；`_index` 按结构化视图比（families 顺序是缓存顺序）。
  assert.deepEqual(snapshotFamilyData(dir, rebuiltManifest), preFamilyData, '④ 重建改写了族数据文件（丢行/改族/多文件/少文件）')
  for (const type of preManifest.types) {
    const typeId = String(type.id)
    assert.deepEqual(indexView(dir, typeId), preIndexViews.get(typeId), `④ 重建后 ${typeId} 的 _index 视图与删前不一致`)
  }
  for (const type of rebuiltManifest.types) {
    assertTypeDirMatchesManifest(dir, rebuiltManifest, String(type.id), rowsOfType(rebuilt, String(type.id)), '④ 删 manifest 重建后')
  }
  assertStatsMatchRows(rebuiltManifest, rebuilt, '④ 删 manifest 重建后')
  assertDiskMatchesStore(dir, rebuilt, '④ 删 manifest 重建后')

  // 25 条新记录 / 6 次改族涉及的行：重建后分类、族键、所在族文件都不变。
  for (const item of session.records) {
    const row = rebuilt.experiences.find((candidate) => String(candidate.id) === item.id)
    assert.ok(row !== undefined, `④ 重建后缺少本轮记录的 id：${item.id}`)
    assert.equal(String(row.typeId), item.typeId, `④ 重建后本轮记录的分类变了：${item.id}`)
    assert.equal(familyOf(row), item.family, `④ 重建后本轮记录的族键变了：${item.id} → ${familyOf(row)}`)
    assert.equal(preRelById.get(item.id), familyRelPath(item.typeId, item.family), `④ 重建后本轮记录落到了别的族文件：${item.id}`)
  }
  // 改族后「旧族最后一行搬走 → 文件已删」的检查：只有在这次改族之后**没有**再把手里的行搬回同一族名时才成立
  // （本用例第 5 次改族就是故意把 (1) 清空的族名重建回来）。
  const recreatedFamilies = new Set()
  for (const check of session.familyChecks) {
    if (typeof check.newFamily === 'string' && typeof check.newTypeId === 'string') recreatedFamilies.add(`${check.newTypeId}\u0000${check.newFamily}`)
  }
  for (const check of session.familyChecks) {
    const ids = Array.isArray(check.ids) ? check.ids : [check.id]
    for (const id of ids) {
      const row = rebuilt.experiences.find((candidate) => String(candidate.id) === id)
      assert.ok(row !== undefined, `④ 重建后缺少改族行：${id}（${check.label}）`)
      assert.equal(preRelById.get(id), familyRelPath(String(row.typeId), familyOf(row)), `④ 重建后改族行落到了别的族文件：${check.label}`)
    }
    if (typeof check.oldRel === 'string' && check.lastOfFamily === true) {
      const recreated = recreatedFamilies.has(`${check.oldTypeId}\u0000${check.oldFamily}`)
      if (!recreated) {
        assert.equal(fs.existsSync(path.join(dir, check.oldRel)), false, `④ 重建后已清空的旧族文件复活了：${check.oldRel}`)
      }
    }
  }
  assert.equal(readUsage(dir, 50000).length, preUsage, '④ 重建读取不应写 usage')

  // 重建后仍可召回本次写入的每一行（all:true 全库检索取证据）。
  const recall = toolOf(makeToolsFor(dir), 'engram_recall')
  const manifestBeforeRecall = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
  const dataBeforeRecall = snapshotFamilyData(dir, readManifest(dir))
  const usageBefore = readUsage(dir, 50000).length
  const recalls = []
  const preIntentById = new Map(rebuilt.experiences.map((row) => [String(row.id), String(row.intent || '')]))
  for (const item of session.records) {
    const out = recall.execute({ intent: preIntentById.get(item.id) || '', all: true, limit: 8 }, EXEC)
    const ids = (out.candidates || []).map((candidate) => String((candidate.evidence[0] || {}).id || ''))
    recalls.push({ label: `连记 ${item.id}`, hit: ids.includes(item.id) })
  }
  for (const item of session.changedRows) {
    const out = recall.execute({ intent: preIntentById.get(item.id) || '', all: true, limit: 8 }, EXEC)
    const ids = (out.candidates || []).map((candidate) => String((candidate.evidence[0] || {}).id || ''))
    recalls.push({ label: `${item.label} ${item.id}`, hit: ids.includes(item.id) })
  }
  const missed = recalls.filter((item) => item.hit !== true).map((item) => item.label)
  assert.deepEqual(missed, [], `④ 重建后召回不到本次写入/改族的行：\n- ${missed.join('\n- ')}`)
  assert.equal(readUsage(dir, 50000).length - usageBefore, recalls.length, '④ 重建后召回应追加与调用次数相等的 usage 行')
  assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBeforeRecall, '④ 重建后的召回改写了 manifest.json')
  assert.deepEqual(snapshotFamilyData(dir, readManifest(dir)), dataBeforeRecall, '④ 重建后的召回改写了族数据文件')

  console.log(`[r11-realuse] ④ 删 manifest 重建：${expectedTotal} 条逐条 JSON 全等；buckets ${preManifest.buckets.length} 桶、类型 ${preTypeNames.length} 个、stats 计数、recent ${preRecent.length} 条、pending ${prePending.length} 条、taskIndex ${Object.keys(preTaskIndex).length} 键全部相等`)
  console.log(`[r11-realuse] ④ 族数据文件逐字节不变；重建后 ${recalls.length} 次 all:true 召回全部命中本次写入/改族的行`)
})

/* ---------------------------------------------------------------- ⑤ */

test('⑤ 全程真实库只读：23 个数据文件 sha256 前后一致，真实库仍是无 library/ 的 schema 2', () => {
  const realDataAfter = snapshotRealData()
  assert.equal(realDataAfter.count, realDataBefore.count, `真实库数据文件数变了：${realDataBefore.count} → ${realDataAfter.count}`)
  assert.equal(realDataAfter.digest, realDataBefore.digest, '真实库 23 个数据文件的 sha256 摘要变了')
  assert.deepEqual(realDataAfter.files, realDataBefore.files, '真实库有数据文件内容被改动')
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, '真实库里出现了迁移产物 library/')
  const realManifest = readJson(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(Number(realManifest.schema), 2, '真实库 manifest 被迁移成了 schema 3')
  assert.equal(realManifest.layout, undefined, '真实库 manifest 出现了 layout:family')
  console.log(`[r11-realuse] ⑤ 真实库 ${realDataAfter.count} 个数据文件 sha256 前后一致；digest=${realDataAfter.digest.slice(0, 16)}…；无 library/，manifest 仍是 schema 2`)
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
