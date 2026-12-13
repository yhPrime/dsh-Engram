/**
 * 0.27.0 P0 · R12 · 模拟真实使用：真实库只读复本上的「迁移 → 12 分类逐一快照 → 200 条真实召回 →
 * 20 条连记 + 5 次改族 → 删 manifest 原地重建逐条相等（含二次重建幂等）→ 真实库 23 文件 sha256 不变」
 *
 * 被测：0.27.0 P0 分族存储（HEAD 8daed43；R1~R11 累计修 79 缺陷；P0 567 项 / 558 过 / 0 失败 / 9 已知限制 skip）。
 * 布局：`library/<typeId 清洗>/<族~sha1前8>[.N].jsonl` + `_type.json` / `_index.json`；
 * manifest schema 3 / layout "family"。
 *
 * 本轮（R12）判据与 R9 / R10 / R11 realuse 的分工（不复用它们的断言写法）：
 *   ① 迁移后 12 分类**逐类独立快照**：每类的族文件集合 = 该分类「行的族键按 familyRelPath 推导」的集合；
 *      每个族文件的 count/bytes/hash/latestTs/family 与 `_index`、manifest 三方对账；行里的 typeId/family
 *      必须与所在文件一致；另外核**族文件名形状**（`<≤40 码点清洗名>~<8 位 hash>[.N].jsonl`，真实库 41 族
 *      全部要满足，这条在 R1~R11 只在单测夹具上验过）；四类元数据（_type/_index/manifest/读库）互相对齐。
 *   ② 200 条真实意图召回（全部 200 条可见意图各 1 次，**每条在两个独立窗口各调一次 + 一次 all:true**）：
 *      两窗口候选顺序全等；候选证据 id 必须在库、在磁盘上**恰好落在一个族文件**里；0 候选必须是 weak；
 *      召回只追加 usage（600 行），manifest / 41 个族文件 / 12 份 _index 逐字节不变。
 *   ③ 连记 20 条 + 改族 5 次（真实 12 分类轮转）：
 *      - 20 条里覆盖「显式族 / 不显式族走动作标签推导 / 空格 / 斜杠 / emoji / 非法字符(:*) / >40 码点长族 /
 *        一次 pending→verdict 回填（全量写路径）」；
 *      - 每步都要求：数据文件只动预期分类、回执 id 的 typeId/family 与落盘一致、`_index` 的 count/bytes/hash
 *        与该族文件当刻内容一致、无关行逐条 JSON 不变、无 .tmp/.bak/.lock 残留；
 *      - 5 次改族：单行族搬走（旧文件消失）/ 双行族搬出一行（旧文件剩 1 行且 hash 更新）/ 搬进既有族
 *        （文件增 1 行）/ 最后一行搬走（文件消失）/ 搬进 >40 码点长族（文件名截 40 码点 + 全名 hash，
 *        `_index` 与行保留全名）。每次 hits +1、非族字段不变、总条数不变。
 *   ④ 删 manifest 原地重建：394 条逐条 JSON 全等；buckets / 类型 id→名称 / stats 计数（含 tasksByType）/
 *      recent / pending / taskIndex（含 dropped/truncated）/ **各分类的簇缓存 signature+stats** 全部相等；
 *      41 个族文件逐字节不变、12 份 `_index` 结构化视图相等；**删第二次重建后再比一遍**（重建幂等）；
 *      长族名重建后仍是全名、落点仍是 `familyRelPath`。
 *   ⑤ 全程真实库只读：23 个数据文件 sha256 前后一致，真实库仍是无 library/ 的 schema 2。
 *
 * 明确不列入判据（文档化的设计口径 / 已知限制，非本轮缺陷）：
 *   - 重建后 `manifest.types` 的 `description` / `createdAt` / `source` 不保证保留（R4/R5/R10 已定口径：
 *     类型事实只认 id→name；description 只在 manifest 里，不落 `_type.json`）；
 *   - 重建后 `manifest.clusters[].description` 同理（簇由类型派生）；重建会补 `typeId` 字段，属于缓存形状；
 *   - `stats.byType[*].topTokens` / `stats.topEntities` 是 3 KiB 预算下可裁剪的提示数组；
 *   - `manifest.types` / `_index.families` 的数组顺序（缓存顺序）；
 *   - 并发读窗口读可能抛错需重试、锁忙降级不校验 hash、_index 双指纹缺失、typeId 含 / 的极端目录反查等
 *     R5~R11 已登记限制。
 *
 * 纪律：
 *   - 不 commit、不改版本号、不改 kernel/ui/client 源码；
 *   - 真实库只读，所有写入都发生在 os.tmpdir() 复本；
 *   - 只用公开入口（readStore / readManifest / readManifestFile / readUsage / visibleExperiences /
 *     familyOf / familyRelPath / familyDirOf / bucketTextOf / contentHash / shardsMismatch /
 *     createTools / 迁移 CLI / engram_record / engram_recall）。
 *
 * Run: node --test kernel/tests/iter-0270-r12-realuse.test.mjs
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
const SESSION_ID = 'sess-0270-r12-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/r12realuse' } } } }

/** 迁移后的已知口径（真实库 374 行 / 41 族 / 12 分类；R5~R11 实测一致）。 */
const MIGRATED_TOTAL = 374
const MIGRATED_BUCKETS = 41
const MIGRATED_TYPES = 12
const REAL_VISIBLE = 200
const REAL_VISIBLE_TYPES = 11
const REAL_DATA_FILES = 23
const RECORD_COUNT = 20
const FAMILY_CHANGE_COUNT = 5
/** 连记用的族名形态：空格 / 斜杠 / emoji / 非法字符（Windows 文件名清洗 + 哈希尾缀）。 */
const RECORD_FAMILIES = ['R12连记族 甲', 'R12连记族/乙', 'R12连记族😀丙', 'R12连记族:丁*', 'R12连记族戊', 'R12连记族己']
/** >40 码点（56 个码点）：文件名必须按码点截 40 + 全名 hash，`_index`/行里保留全名。 */
const LONG_FAMILY = 'R12超长族名'.repeat(8)
const LONG_FAMILY_HEAD_CP = 40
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
]

const tmpDirs = new Set()
const session = {
  dir: null,
  records: [],
  recordCalls: 0,
  familyChecks: [],
  longFamilyCheck: null,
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

function posix(rel) {
  return String(rel).split(path.sep).join('/')
}

/** 目录树快照（相对路径 → sha256），用于「召回/重建没有偷偷改字节」。 */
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
      else out[posix(rel)] = sha256File(path.join(dir, rel))
    }
  }
  walk('')
  return out
}

/** 每个分类「数据文件」快照：typeId → { 文件名: sha256 }。 */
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

/** 每个分类「元数据文件」快照：typeId → { _type.json/_index.json: sha256 }。 */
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
  const dir = newTempDir(`exp0270-r12-${tag}-`)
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
    cwd: 'C:/work/r12realuse',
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

/** 类型事实只认 id→名称（description/createdAt/source 重建后不保证保留，是既定口径）。 */
function typeView(manifest) {
  return manifest.types
    .map((type) => ({ id: String(type.id), name: String(type.name) }))
    .sort((left, right) => left.id.localeCompare(right.id))
}

/** 按 id 比较两份 store 的每一行 JSON（全等）。 */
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

/** 磁盘 ↔ 读库逐行对账（不多不少、id 全局唯一、类型/族键与所在文件一致）。 */
function assertDiskMatchesStore(dataDir, manifest, store, label) {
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
  // 每个族文件里的行必须与文件所在分类/族键一致。
  const manifestByRel = new Map(manifest.buckets.map((bucket) => [String(bucket.file), bucket]))
  const declaredDirOfType = new Map(manifest.types.map((type) => [String(type.id), path.basename(familyDirOf(dataDir, String(type.id)))]))
  for (const { rel, row } of scanned) {
    const bucket = manifestByRel.get(rel)
    assert.ok(bucket !== undefined, `${label}：磁盘族文件不在 manifest 里：${rel}`)
    const typeId = String(row.typeId || 'ty_other')
    assert.equal(typeId, String(bucket.typeId), `${label}：${rel} 里行的 typeId 与 manifest 不一致：${row.id}`)
    assert.equal(familyOf(row), String(bucket.family), `${label}：${rel} 里行的族键与 manifest 声明不一致：${row.id}（${familyOf(row)}）`)
    assert.equal(path.basename(path.dirname(rel)), declaredDirOfType.get(typeId), `${label}：${rel} 的目录不是该分类的目录`)
  }
}

/**
 * 一个分类目录的完整对账（四类元数据 + 行 + 文件名形状）：
 * `_index.families`（完整相对路径）↔ manifest.bucket ↔ 磁盘文件（count/bytes/hash/latestTs/family）↔ 文件里的行 ↔ 读库。
 * 返回 `_index` 解析结果。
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
  const indexByBase = new Map(entries.map((entry) => [path.basename(String(entry.file || '')), entry]))
  const diskIds = new Set()
  for (const bucket of buckets) {
    const rel = String(bucket.file || '')
    const base = path.basename(rel)
    const entry = indexByBase.get(base)
    assert.ok(entry !== undefined, `${label}：${typeId} _index 缺族文件 ${rel}`)
    assert.equal(String(entry.family), String(bucket.family), `${label}：${typeId}/${base} _index.family 与 manifest 不一致`)
    assert.equal(Number(entry.count), Number(bucket.count), `${label}：${typeId}/${base} _index.count 与 manifest 不一致`)
    assert.equal(Number(entry.bytes), Number(bucket.bytes), `${label}：${typeId}/${base} _index.bytes 与 manifest 不一致`)
    assert.equal(String(entry.latestTs || ''), String(bucket.latestTs || ''), `${label}：${typeId}/${base} _index.latestTs 与 manifest 不一致`)
    assert.equal(String(entry.hash), String(bucket.hash), `${label}：${typeId}/${base} _index.hash 与 manifest 不一致`)
    assert.equal(posix(path.dirname(rel)), `library/${path.basename(typeDir)}`, `${label}：${rel} 的目录与 typeId 目录不符`)
    const file = path.join(dataDir, rel)
    assert.ok(fs.existsSync(file), `${label}：${typeId}/${base} 族文件不存在`)
    const rows = readRows(file)
    assert.equal(rows.length, Number(entry.count), `${label}：${typeId}/${base} 实际 ${rows.length} 行，索引 ${entry.count}`)
    const text = bucketTextOf(rows)
    assert.equal(Buffer.byteLength(text, 'utf8'), Number(entry.bytes), `${label}：${typeId}/${base} bytes 与索引不一致`)
    assert.equal(contentHash(text), String(entry.hash), `${label}：${typeId}/${base} 内容 hash 与索引不一致`)
    // 族文件名形状：`<≤40 码点清洗名>~<族名 sha1 前 8 位>[.N].jsonl`（R1 的单射命名契约，真实族名也要满足）。
    const stem = base.replace(/\.jsonl$/i, '')
    assert.match(stem, /~[0-9a-f]{8}(\.\d+)?$/, `${label}：${base} 文件名不是「清洗名~hash」形状`)
    const head = stem.slice(0, stem.lastIndexOf('~'))
    assert.ok([...head].length <= 40, `${label}：${base} 文件名清洗名超过 40 码点（${[...head].length}）`)
    if (String(entry.family) !== '未分族') {
      assert.equal(contentHash(String(entry.family)).slice(0, 8), stem.slice(stem.lastIndexOf('~') + 1).replace(/\.\d+$/, ''), `${label}：${base} 文件名 hash 尾缀与族名不一致`)
    }
    for (const row of rows) {
      diskIds.add(String(row.id))
      assert.equal(String(row.typeId || 'ty_other'), String(typeId), `${label}：${typeId}/${base} 里混进了别的分类的行：${row.id}`)
      assert.equal(familyOf(row), String(entry.family), `${label}：${typeId}/${base} 里行的族键与声明不一致：${row.id}（${familyOf(row)} ≠ ${entry.family}）`)
    }
  }
  // 磁盘族文件集合 = `_index` 声明 = 该分类所有行按 familyRelPath 推导出的集合（不信任 manifest/_index 任一方）。
  const expectedFromRows = [...new Set(rowsOfThisType.map((row) => path.basename(familyRelPath(typeId, familyOf(row), 0))))].sort()
  const diskNames = fs.readdirSync(typeDir).filter((name) => name.toLowerCase().endsWith('.jsonl')).sort()
  assert.deepEqual(diskNames, [...indexByBase.keys()].sort(), `${label}：${typeId} 磁盘族文件与 _index 声明不一致`)
  assert.deepEqual(diskNames, expectedFromRows, `${label}：${typeId} 磁盘族文件与「行的族键推导」不一致`)
  const storeIds = new Set(rowsOfThisType.map((row) => String(row.id)))
  assert.deepEqual([...storeIds].filter((id) => !diskIds.has(id)).slice(0, 10), [], `${label}：${typeId} 读库行没落盘`)
  assert.deepEqual([...diskIds].filter((id) => !storeIds.has(id)).slice(0, 10), [], `${label}：${typeId} 磁盘行不在读库`)
  const typeMeta = readJson(path.join(typeDir, '_type.json'))
  assert.equal(String(typeMeta.typeId), String(typeId), `${label}：${typeId} _type.json typeId 不一致`)
  assert.equal(String(typeMeta.name), String(typeNameMap(manifest).get(String(typeId))), `${label}：${typeId} _type.json 名字与 manifest 不一致`)
  return index
}

/** 全部分类逐一结构化对账。 */
function assertAllTypeDirs(dataDir, manifest, store, label) {
  for (const type of manifest.types) {
    const typeId = String(type.id)
    assertTypeDirMatchesManifest(dataDir, manifest, typeId, rowsOfType(store, typeId), label)
  }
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

/** stats 计数口径（topTokens/topEntities 是预算可裁剪的提示数组，不比）。 */
function statsCountView(stats) {
  const sortedEntries = (object) => Object.fromEntries(Object.entries(object || {}).sort(([left], [right]) => left.localeCompare(right)))
  return {
    all: Number(stats.all),
    visible: Number(stats.visible),
    deleted: Number(stats.deleted),
    superseded: Number(stats.superseded),
    retired: Number(stats.retired),
    tasksByType: sortedEntries(stats.tasksByType),
    byType: sortedEntries(Object.fromEntries(Object.entries(stats.byType || {}).map(([typeId, entry]) => [typeId, {
      count: Number(entry.count),
      visible: Number(entry.visible),
      deleted: Number(entry.deleted),
      superseded: Number(entry.superseded),
      retired: Number(entry.retired),
    }]))),
  }
}

/** `_index` 的结构化视图（families 按完整相对路径排序，数组顺序不参与比较）。 */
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

/**
 * 簇缓存视图：只比「路由真的会用到」的字段（id/name/system/version/signature/stats）。
 * description 是类型派生的展示字段，重建后按口径不保证保留（不列入判据）。
 */
function clusterView(manifest) {
  return (Array.isArray(manifest.clusters) ? manifest.clusters : [])
    .map((cluster) => ({
      id: String(cluster.id || cluster.typeId || ''),
      name: String(cluster.name || ''),
      system: String(cluster.system || ''),
      version: cluster.version === undefined || cluster.version === null ? null : Number(cluster.version),
      signature: cluster.signature || {},
      stats: cluster.stats || {},
    }))
    .sort((left, right) => left.id.localeCompare(right.id))
}

function taskIndexView(manifest) {
  const raw = manifest.taskIndex
  return {
    index: raw === null || raw === undefined ? null : Object.fromEntries(Object.entries(raw).sort(([left], [right]) => left.localeCompare(right))),
    dropped: Array.isArray(manifest.taskIndexDropped) ? [...manifest.taskIndexDropped].sort() : null,
    truncated: manifest.taskIndexTruncated === true,
  }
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

/** 库里不该留下写盘垃圾：根/各分类目录的 .tmp/.bak，或 .lock 目录。 */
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
      const name = entry.name
      if (rel === 'sessions' || rel.startsWith(`sessions${path.sep}`)) continue
      if (entry.isDirectory()) {
        if (name.endsWith('.lock')) {
          out.push(`${posix(rel)}/（锁目录残留）`)
          continue
        }
        walk(rel)
        continue
      }
      if (/\.(tmp|bak)$/u.test(name)) out.push(posix(rel))
    }
  }
  walk('')
  return out
}

/** 连续记账里「一次写入只动预期分类的数据文件」的判据。 */
function changedFamilyDataTypes(before, after) {
  return changedMapKeys(before, after)
}

/** 按类型分族：Map<family, rows[]>（只用于挑改族目标）。 */
function familyGroupsOfType(store, typeId) {
  const groups = new Map()
  for (const row of rowsOfType(store, typeId)) {
    const family = familyOf(row)
    if (!groups.has(family)) groups.set(family, [])
    groups.get(family).push(row)
  }
  return groups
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
  console.log(`[r12-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r12-realuse] 真实库数据文件 ${realDataBefore.count} 个，digest=${realDataBefore.digest.slice(0, 16)}…`)
})

/* ---------------------------------------------------------------- ① */

test('① 迁移后 12 分类逐一独立快照：族文件集合由行推导、文件名形状合法、四类元数据五重对齐', { timeout: 600000 }, () => {
  const dir = copyRealLibrary('catalog')
  const beforeStore = readStore(dir)
  assert.equal(beforeStore.experiences.length, MIGRATED_TOTAL, `迁移前应为 ${MIGRATED_TOTAL} 条，实际 ${beforeStore.experiences.length}`)
  const result = runMigrate(dir)
  assert.equal(result.status, 0, `迁移退出码 ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.match(result.stdout, /一致性校验通过（0 差异）/, `迁移一致性校验没通过：\n${result.stdout}\n${result.stderr}`)

  const store = readStore(dir)
  const manifest = readManifest(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL, `迁移后应为 ${MIGRATED_TOTAL} 条，实际 ${store.experiences.length}`)
  assert.equal(manifest.buckets.length, MIGRATED_BUCKETS, `迁移后应为 ${MIGRATED_BUCKETS} 族，实际 ${manifest.buckets.length}`)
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

  // 12 个分类逐一独立快照（结构与文件名形状）。
  const summary = []
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const rows = rowsOfType(store, typeId)
    assert.ok(rows.length > 0, `迁移后分类 ${typeId}（${type.name}）应是非空分类（真实库 12 类都有行）`)
    const index = assertTypeDirMatchesManifest(dir, manifest, typeId, rows, '① 迁移后')
    summary.push(`${type.name}:${rows.length}行/${index.families.length}族`)
  }
  assert.equal(summary.length, MIGRATED_TYPES, '12 个分类应逐一核对')
  assertStatsMatchRows(manifest, store, '① 迁移后')
  assertDiskMatchesStore(dir, manifest, store, '① 迁移后')
  assert.deepEqual(store.experiences.filter((row) => typeof row.family === 'string' && row.family.trim() === '').slice(0, 5).map((row) => row.id), [], '① 迁移后不应存在空字符串族键的行')

  // library/ 下只应有 12 个分类目录（无幽灵/外来目录），且没有写盘垃圾。
  const typeDirNames = fs.readdirSync(path.join(dir, 'library')).filter((name) => !name.startsWith('.')).sort()
  assert.equal(typeDirNames.length, MIGRATED_TYPES, `library/ 下分类目录应为 ${MIGRATED_TYPES} 个，实际 ${typeDirNames.length}：${typeDirNames.join(', ')}`)
  assert.deepEqual(leftoverWorkFiles(dir).slice(0, 10), [], `① 迁移在库里留下临时文件/锁：${leftoverWorkFiles(dir).slice(0, 10).join(', ')}`)
  // 文件名里的清洗名必须是「全名按码点前 40」——真实族名都短，但规则要能落到每个真实文件上。
  for (const bucket of manifest.buckets) {
    const base = path.basename(String(bucket.file))
    const stem = base.replace(/\.jsonl$/i, '')
    const head = stem.slice(0, stem.lastIndexOf('~'))
    assert.ok([...head].length <= LONG_FAMILY_HEAD_CP, `① 族文件名清洗名超长：${base}`)
  }

  session.dir = dir
  console.log(`[r12-realuse] ① 迁移后 ${MIGRATED_TOTAL} 条 / ${MIGRATED_BUCKETS} 族 / ${manifest.types.length} 分类；41 个族文件名均为「≤40 码点~8 位 hash」形状`)
  console.log(`[r12-realuse] ① 12 分类快照：${summary.join('；')}`)
})

/* ---------------------------------------------------------------- ② */

test(`② ${REAL_VISIBLE} 条真实意图召回：两个独立窗口顺序全等、证据恰好落在一个族文件、0 候选必带 weak；只追加 usage`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const store = readStore(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL, `② 前置条数不对：${store.experiences.length}`)
  const visible = visibleExperiences(store).filter((row) => row.verdict !== 'skipped' && String(row.intent || '').trim() !== '')
  assert.equal(visible.length, REAL_VISIBLE, `真实可见意图应为 ${REAL_VISIBLE} 条，实际 ${visible.length}`)
  const visibleIds = new Set(visible.map((row) => String(row.id)))
  const expectedTypes = new Set(visible.map((row) => String(row.typeId || 'ty_other')))
  assert.equal(expectedTypes.size, REAL_VISIBLE_TYPES, `真实可见分类应为 ${REAL_VISIBLE_TYPES} 个，实际 ${expectedTypes.size}`)

  // 证据 id → 磁盘落点：只从 library/ 扫一次（不信任 manifest），用来校验候选证据真的「在库里且只在一个族文件里」。
  const diskPlacement = new Map()
  for (const { rel, row } of scanLibraryRows(dir)) {
    const id = String(row.id)
    if (!diskPlacement.has(id)) diskPlacement.set(id, [])
    diskPlacement.get(id).push(rel)
  }
  const rowById = new Map(store.experiences.map((row) => [String(row.id), row]))

  const windowA = makeToolsFor(dir)
  const windowB = makeToolsFor(dir)
  const recallA = toolOf(windowA, 'engram_recall')
  const recallB = toolOf(windowB, 'engram_recall')
  const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
  const dataBefore = snapshotFamilyData(dir, readManifest(dir))
  const metaBefore = snapshotTypeMeta(dir, readManifest(dir))
  const usageBefore = readUsage(dir, 50000).length
  const limits = [1, 2, 3, 5, 8]
  const pairMismatch = []
  const selfMiss = []
  const placementProblems = []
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
      second = recallB.execute({ intent, limit }, EXEC)
    } catch (error) {
      assert.fail(`engram_recall 崩溃（第 ${i + 1} 条「${intent.slice(0, 50)}」）：${error && error.stack}`)
    }
    const firstIds = assertCandidates(first, intent, limit, `第 ${i + 1} 条 窗口 A`)
    const secondIds = assertCandidates(second, intent, limit, `第 ${i + 1} 条 窗口 B`)
    if (JSON.stringify(firstIds) !== JSON.stringify(secondIds)) {
      pairMismatch.push(`第 ${i + 1} 条 limit=${limit}：${firstIds.join(',')} ≠ ${secondIds.join(',')}`)
    }
    if (first.candidates.length === 0) {
      emptyCalls += 1
      // 真实库有弱相关意图：limit 小 / 弱相关时 rankExperiences 会清空候选，但必须带 weak 标记。
      if (first.weak === true) weakEmptyCalls += 1
      assert.equal(first.weak, true, `召回 0 候选但不是 weak 弱相关清空（第 ${i + 1} 条「${intent.slice(0, 60)}」/limit=${limit}）`)
    }
    for (const id of firstIds) {
      totalCandidates += 1
      const row = rowById.get(id)
      if (row !== undefined) typeCoverage.add(String(row.typeId || 'ty_other'))
      const placements = diskPlacement.get(id) || []
      if (placements.length !== 1) placementProblems.push(`${id}→${placements.length} 个落点`)
      else {
        const row = rowById.get(id)
        const expectedRel = familyRelPath(String(row.typeId || 'ty_other'), familyOf(row))
        if (posix(placements[0]) !== expectedRel) placementProblems.push(`${id} 落在 ${placements[0]}，族键推导应为 ${expectedRel}`)
      }
    }
    // 同一意图 all:true 全库检索：真实使用里「查我记过的那件事」必须能翻到它自己。
    const allOut = recallA.execute({ intent, all: true, limit: 8 }, EXEC)
    const allIds = assertCandidates(allOut, intent, 8, `第 ${i + 1} 条 all:true`)
    if (!allIds.includes(String(source.id))) {
      selfMiss.push(`${String(source.id)}（首候选 ${allIds[0] || '无'}）「${intent.slice(0, 40)}」`)
    }
  }

  assert.deepEqual(pairMismatch.slice(0, 10), [], `同一意图在两个独立窗口上召回不一致（${pairMismatch.length} 对）：\n- ${pairMismatch.slice(0, 10).join('\n- ')}`)
  assert.deepEqual(selfMiss.slice(0, 10), [], `all:true 全库检索召不到自己（${selfMiss.length} 条）：\n- ${selfMiss.slice(0, 10).join('\n- ')}`)
  assert.deepEqual(placementProblems.slice(0, 10), [], `候选证据在磁盘上不是恰好落在一个族文件（${placementProblems.length} 条）：\n- ${placementProblems.slice(0, 10).join('\n- ')}`)
  assert.deepEqual([...typeCoverage].sort(), [...expectedTypes].sort(), `${REAL_VISIBLE} 条召回命中的分类面应覆盖全部 ${expectedTypes.size} 个可见分类，实际 ${typeCoverage.size}：${[...typeCoverage].join(', ')}`)
  assert.ok(totalCandidates >= REAL_VISIBLE, `${REAL_VISIBLE} 条默认召回的候选总数过少：${totalCandidates}`)

  const usageAfter = readUsage(dir, 50000)
  // 每条意图 3 次调用：默认窗口 A、默认窗口 B、all:true 窗口 A。
  assert.equal(usageAfter.length - usageBefore, REAL_VISIBLE * 3, `${REAL_VISIBLE} 条意图各 3 次调用应追加 ${REAL_VISIBLE * 3} 行 usage，实际 ${usageAfter.length - usageBefore}`)
  for (const row of usageAfter.slice(usageBefore)) assert.equal(row.tool, 'engram_recall', `usage 行不是 engram_recall：${JSON.stringify(row).slice(0, 160)}`)
  assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore, '召回改写了 manifest.json')
  assert.deepEqual(snapshotFamilyData(dir, readManifest(dir)), dataBefore, '召回改写了族数据文件')
  assert.deepEqual(snapshotTypeMeta(dir, readManifest(dir)), metaBefore, '召回改写了 _type/_index')
  assert.equal(readStore(dir).experiences.length, MIGRATED_TOTAL, '召回后经验条数变了')
  assert.equal(shardsMismatch(dir, readManifest(dir)), false, '召回后 manifest 与 library/ 不一致')

  console.log(`[r12-realuse] ② ${REAL_VISIBLE} 条意图 × （默认 A/B + all:true）：A/B 全等、全部自命中、覆盖 ${typeCoverage.size} 个可见分类、总候选 ${totalCandidates}；0 候选 ${emptyCalls} 次（weak ${weakEmptyCalls}/${emptyCalls}）`)
  console.log('[r12-realuse] ② 候选证据在磁盘上「恰好一个族文件 + 与族键推导一致」；manifest / 族数据 / _index 逐字节未改，usage 只追加 600 行')
})

/* ---------------------------------------------------------------- ③ */

test(`③ 连记 ${RECORD_COUNT} 条（显式/推导/长族/非法字符/pending 回填）+ ${FAMILY_CHANGE_COUNT} 次改族：只动预期分类，旧族搬空即删`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const before = readStore(dir)
  const beforeManifest = readManifest(dir)
  assert.equal(before.experiences.length, MIGRATED_TOTAL, `③ 前置条数不对：${before.experiences.length}`)
  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const usageBefore = readUsage(dir, 50000).length
  let dataBaseline = snapshotFamilyData(dir, readManifest(dir))
  let metaBaseline = snapshotTypeMeta(dir, readManifest(dir))
  let calls = 0
  let pendingReceiptId = ''
  const receipts = []

  /* ---- 20 条连续记录 ---- */
  for (let i = 0; i < RECORD_COUNT; i += 1) {
    const type = beforeManifest.types[i % beforeManifest.types.length]
    const typeId = String(type.id)
    const typeName = String(type.name)
    const derivedFamily = i % 4 === 0 && i !== 12
    const family = i === 12 ? LONG_FAMILY : RECORD_FAMILIES[i % RECORD_FAMILIES.length]
    const expectedFamily = derivedFamily ? '校验' : family
    const args = {
      intent: `R12 连记第 ${i + 1} 条：${RECORD_TOPICS[i]}（${typeName}；${derivedFamily ? '动作标签推导族' : `族 ${family}`}）`,
      action: `R12连记动作${i}`,
      outcome: i === PENDING_INDEX ? undefined : 'success',
      typeName,
      context: ['代码', '校验'],
    }
    if (!derivedFamily) args.family = family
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
    receipts.push({ id: String(out.id), typeId, typeName, family: expectedFamily, step: i + 1, i })

    // 第 8 条带 verdicts → 慢路径全量写：数据文件只应变 2 个分类（pending 行所在分类 + 本条所在分类），
    // 而 `_index` 会被全量写按行序重排（全量写的定义），因此那一步只对数据文件做「只动预期分类」判据。
    const expectedTypes = i === VERDICT_INDEX
      ? [typeId, String(beforeManifest.types[PENDING_INDEX % beforeManifest.types.length].id)]
      : [typeId]
    const current = readStore(dir)
    const currentManifest = readManifest(dir)
    const changedDataTypes = changedFamilyDataTypes(dataBaseline, snapshotFamilyData(dir, currentManifest))
    assert.deepEqual(changedDataTypes, expectedTypes.slice().sort(), `③ 第 ${i + 1} 条改了别的分类的数据文件：${changedDataTypes.join(', ')}（预期 ${expectedTypes.slice().sort().join(', ')}）`)
    const row = current.experiences.find((candidate) => String(candidate.id) === String(out.id))
    assert.ok(row !== undefined, `读回缺少刚记录的 id：${out.id}（第 ${i + 1} 条）`)
    assert.equal(String(row.typeId), typeId, `新记录 typeId 落错：${row.typeId} ≠ ${typeId}（第 ${i + 1} 条）`)
    assert.equal(familyOf(row), expectedFamily, `新记录族键落错：${familyOf(row)} ≠ ${expectedFamily}（第 ${i + 1} 条）`)
    const rel = familyRelPath(typeId, expectedFamily)
    assert.ok(readRows(path.join(dir, rel)).some((item) => String(item.id) === String(row.id)), `第 ${i + 1} 条新记录不在 ${rel}`)
    // 全量写那一步会重写所有 _index；其余步只应动本条分类的 _index/_type。
    const changedMetaTypes = changedMapKeys(metaBaseline, snapshotTypeMeta(dir, currentManifest))
    if (i !== VERDICT_INDEX && !changedMetaTypes.includes(typeId)) {
      assert.fail(`③ 第 ${i + 1} 条没有更新自己分类的 _index：${changedMetaTypes.join(', ')}`)
    }
    assert.equal(shardsMismatch(dir, currentManifest), false, `③ 第 ${i + 1} 条写后 manifest 与磁盘不一致`)
    assert.equal(readManifestFile(dir).duplicates, undefined, `③ 第 ${i + 1} 条不应登记重复 id`)
    assertRowsUnchangedById(current, before, '③ 记录改写了无关行', new Set([String(out.id)]))
    assertTypeDirMatchesManifest(dir, currentManifest, typeId, rowsOfType(current, typeId), `③ 第 ${i + 1} 条`)
    assertStatsMatchRows(currentManifest, current, `③ 第 ${i + 1} 条`)
    dataBaseline = snapshotFamilyData(dir, currentManifest)
    metaBaseline = snapshotTypeMeta(dir, currentManifest)
  }

  const afterRecords = readStore(dir)
  assert.equal(afterRecords.experiences.length, MIGRATED_TOTAL + RECORD_COUNT, `③ 连记后应为 ${MIGRATED_TOTAL + RECORD_COUNT} 条，实际 ${afterRecords.experiences.length}`)

  /* ---- 5 次改族 ---- */
  const ourIds = new Set(receipts.map((item) => item.id))

  // 目标挑选全部从当刻 store 动态算（夹具不依赖固定族分布）；前 4 次尽量用不同行，第 5 次是同一行再搬。
  const usedIds = new Set()
  const ourRowsOf = (store) => store.experiences.filter((row) => ourIds.has(String(row.id)))
  const findSingleRowFamily = (store, excludeIds, label) => {
    for (const row of ourRowsOf(store)) {
      if (excludeIds.has(String(row.id))) continue
      const groups = familyGroupsOfType(store, String(row.typeId))
      if ((groups.get(familyOf(row)) || []).length === 1) return { row, groups }
    }
    assert.fail(`③ 找不到「单行族」目标：${label}`)
  }
  const findPairRow = (store, excludeIds) => {
    for (const row of ourRowsOf(store)) {
      if (excludeIds.has(String(row.id))) continue
      const groups = familyGroupsOfType(store, String(row.typeId))
      if ((groups.get(familyOf(row)) || []).length === 2) return { row, groups }
    }
    assert.fail('③ 找不到「双行族」目标（20 条连记的族分布不足以测「搬出一半」）')
  }

  let pre = readStore(dir)
  const changes = []
  const changeRow = (row, family, label) => {
    const expectedTypeId = String(row.typeId)
    const beforeRow = pre.experiences.find((candidate) => String(candidate.id) === String(row.id))
    assert.ok(beforeRow !== undefined, `③ 改族前找不到行：${row.id}`)
    const oldFamily = familyOf(beforeRow)
    const oldRel = familyRelPath(expectedTypeId, oldFamily)
    const oldCount = (familyGroupsOfType(pre, expectedTypeId).get(oldFamily) || []).length
    const dataBefore = snapshotFamilyData(dir, readManifest(dir))
    const usageCount = readUsage(dir, 50000).length
    const out = record.execute({ intent: beforeRow.intent, action: beforeRow.action, outcome: 'success', typeName: beforeRow.typeName, context: ['代码', '校验'], family }, EXEC)
    calls += 1
    assert.equal(out.action, 'updated', `③「${label}」应就地更新族键（action=updated），实际 ${out.action}`)
    assert.equal(String(out.id), String(row.id), `③「${label}」改族落到了另一条：${out.id}`)
    assert.equal(readUsage(dir, 50000).length - usageCount, 1, `③「${label}」应追加 1 行 usage`)
    const current = readStore(dir)
    const currentManifest = readManifest(dir)
    const changedDataTypes = changedFamilyDataTypes(dataBefore, snapshotFamilyData(dir, currentManifest))
    assert.deepEqual(changedDataTypes, [expectedTypeId], `③「${label}」动了别的分类的数据文件：${changedDataTypes.join(', ')}`)
    const rowNow = current.experiences.find((candidate) => String(candidate.id) === String(row.id))
    assert.ok(rowNow !== undefined, `③「${label}」改族后读不到该行`)
    assert.equal(String(rowNow.typeId), expectedTypeId, `③「${label}」改族把分类改掉了`)
    assert.equal(familyOf(rowNow), family, `③「${label}」族键应为 ${family}，实际 ${familyOf(rowNow)}`)
    assert.equal(Number(rowNow.hits), Number(beforeRow.hits) + 1, `③「${label}」重记同一做法 hits 应 +1（${beforeRow.hits}→${rowNow.hits}）`)
    const newRel = familyRelPath(expectedTypeId, family)
    const newRows = readRows(path.join(dir, newRel))
    assert.ok(newRows.some((item) => String(item.id) === String(row.id)), `③「${label}」行不在新族文件 ${newRel}`)
    // 旧族文件：还有同族行就必须留下（内容按当刻行重算），没有就消失。
    const remaining = (familyGroupsOfType(current, expectedTypeId).get(oldFamily) || []).length
    if (remaining === 0) assert.equal(fs.existsSync(path.join(dir, oldRel)), false, `③「${label}」旧族已搬空但文件还在：${oldRel}`)
    else {
      assert.ok(fs.existsSync(path.join(dir, oldRel)), `③「${label}」旧族还有 ${remaining} 行但文件不见了：${oldRel}`)
      assert.equal(readRows(path.join(dir, oldRel)).length, remaining, `③「${label}」旧族文件行数应为 ${remaining}`)
    }
    const familyGroupAfter = familyGroupsOfType(current, expectedTypeId).get(family) || []
    if (family === oldFamily) assert.equal(familyGroupAfter.length, oldCount, `③「${label}」同族重记不应改族内行数`)
    else assert.equal(familyGroupAfter.length, (familyGroupsOfType(pre, expectedTypeId).get(family) || []).length + 1, `③「${label}」新族行数应 +1`)
    assert.equal(shardsMismatch(dir, currentManifest), false, `③「${label}」写后 manifest 与磁盘不一致`)
    assert.equal(readManifestFile(dir).duplicates, undefined, `③「${label}」不应登记重复 id`)
    assertRowsUnchangedById(current, pre, `③「${label}」改族改写了无关行`, new Set([String(row.id)]))
    assertTypeDirMatchesManifest(dir, currentManifest, expectedTypeId, rowsOfType(current, expectedTypeId), `③「${label}」`)
    assertStatsMatchRows(currentManifest, current, `③「${label}」`)
    // 族文件里的族的 latestTs 用行重算的间接检查：改族后该族文件的 hash/bytes 与 _index 一致已由上面覆盖。
    const check = { id: String(row.id), label, typeId: expectedTypeId, oldFamily, oldRel, newFamily: family, oldCount, lastOfFamily: remaining === 0 }
    changes.push(check)
    session.familyChecks.push(check)
    pre = current
  }

  // ① 单行族 → 全新族（旧文件必消失）
  const single1 = findSingleRowFamily(pre, new Set(), '第一次改族')
  changeRow(single1.row, 'R12改族·甲', '单行族搬走')
  usedIds.add(String(single1.row.id))
  const multi = findPairRow(pre, usedIds)
  changeRow(multi.row, 'R12改族·乙', '双行族搬出一行')
  usedIds.add(String(multi.row.id))
  // ③ 搬进既有族：挑一条单行族的行，搬到同分类下另一个「已有行」的族。
  let movedInto = null
  for (const candidate of ourRowsOf(pre)) {
    if (usedIds.has(String(candidate.id))) continue
    const groups = familyGroupsOfType(pre, String(candidate.typeId))
    if ((groups.get(familyOf(candidate)) || []).length !== 1) continue
    const targetFamily = [...groups.keys()].find((family) => family !== familyOf(candidate) && (groups.get(family) || []).length > 0 && family !== '未分族')
    if (targetFamily === undefined) continue
    movedInto = { row: candidate, targetFamily }
    break
  }
  assert.ok(movedInto !== null, '③ 找不到「搬进既有族」的目标（同分类没有另一个非空族）')
  changeRow(movedInto.row, movedInto.targetFamily, '搬进既有族')
  usedIds.add(String(movedInto.row.id))
  // ④ 最后一行搬走 → 旧族文件消失；⑤ 同一行再搬进 >40 码点长族（丙族随即搬空）。
  const lastRow = findSingleRowFamily(pre, usedIds, '最后一行搬走')
  changeRow(lastRow.row, 'R12改族·丙', '最后一行搬走')
  changeRow(lastRow.row, LONG_FAMILY, '搬进 >40 码点长族')
  usedIds.add(String(lastRow.row.id))
  session.longFamilyCheck = {
    id: String(lastRow.row.id),
    typeId: String(lastRow.row.typeId),
    family: LONG_FAMILY,
    rel: familyRelPath(String(lastRow.row.typeId), LONG_FAMILY),
  }

  assert.equal(changes.length, FAMILY_CHANGE_COUNT, `③ 改族次数应为 ${FAMILY_CHANGE_COUNT}，实际 ${changes.length}`)
  assert.equal(changes.filter((item) => item.lastOfFamily).length, 4, '③ 「旧族搬空→删文件」应发生 4 次（单行族 / 搬进既有族后 / 丙族两次搬走）')

  /* ---- 收尾自洽 ---- */
  const finalStore = readStore(dir)
  const finalManifest = readManifest(dir)
  assert.equal(finalStore.experiences.length, MIGRATED_TOTAL + RECORD_COUNT, `③ 改族后总条数应为 ${MIGRATED_TOTAL + RECORD_COUNT}，实际 ${finalStore.experiences.length}`)
  assert.equal(calls, RECORD_COUNT + FAMILY_CHANGE_COUNT, `③ 写调用次数不对：${calls} ≠ ${RECORD_COUNT + FAMILY_CHANGE_COUNT}`)
  assert.equal(readUsage(dir, 50000).length - usageBefore, calls, `③ 应追加 ${calls} 行 usage，实际 ${readUsage(dir, 50000).length - usageBefore}`)
  assertStatsMatchRows(finalManifest, finalStore, '③ 5 次改族后')
  assertAllTypeDirs(dir, finalManifest, finalStore, '③ 5 次改族后')
  assertDiskMatchesStore(dir, finalManifest, finalStore, '③ 5 次改族后')
  assert.equal(shardsMismatch(dir, finalManifest), false, '③ 5 次改族后 manifest 与磁盘不一致')
  assert.deepEqual(leftoverWorkFiles(dir).slice(0, 10), [], `③ 写盘在库里留下临时文件/锁：${leftoverWorkFiles(dir).slice(0, 10).join(', ')}`)

  // 长族名：文件名截 40 码点 + 全名 hash；行里/`_index` 里保留全名。
  const longBase = path.basename(session.longFamilyCheck.rel)
  const longStem = longBase.replace(/\.jsonl$/i, '')
  const longHead = longStem.slice(0, longStem.lastIndexOf('~'))
  assert.equal([...longHead].length, LONG_FAMILY_HEAD_CP, `③ 长族文件名清洗名应截到 ${LONG_FAMILY_HEAD_CP} 码点，实际 ${[...longHead].length}`)
  assert.equal(longStem.slice(longStem.lastIndexOf('~') + 1), contentHash(LONG_FAMILY).slice(0, 8), '③ 长族文件名 hash 尾缀应取全名 hash')
  const longRow = finalStore.experiences.find((row) => String(row.id) === session.longFamilyCheck.id)
  assert.equal(familyOf(longRow), LONG_FAMILY, '③ 长族行里的族键应是全名（不能是截断名）')
  const longIndex = indexView(dir, session.longFamilyCheck.typeId)
  const longEntry = longIndex.families.find((entry) => entry.file === session.longFamilyCheck.rel)
  assert.ok(longEntry !== undefined, '③ `_index` 缺长族文件')
  assert.equal(longEntry.family, LONG_FAMILY, '③ `_index` 里长族的族名应是全名')

  // 记录回执里 family 与落盘一致（20 条全部）。
  for (const item of receipts) {
    const row = finalStore.experiences.find((candidate) => String(candidate.id) === item.id)
    assert.ok(row !== undefined, `③ 收尾缺第 ${item.step} 条记录：${item.id}`)
    if (item.step - 1 === PENDING_INDEX) assert.equal(row.verdict, 'decided', '③ pending 行应已由第 8 条回填为 decided')
    if (changes.some((check) => check.id === item.id)) continue // 改族过的行在 changes 里单独核过
    assert.equal(familyOf(row), item.family, `③ 第 ${item.step} 条收尾族键变了：${familyOf(row)}`)
    assert.equal(String(row.typeId), item.typeId, `③ 第 ${item.step} 条收尾分类变了`)
  }
  session.records = receipts
  session.recordCalls = calls

  console.log(`[r12-realuse] ③ 连记 ${RECORD_COUNT} 条（含第 7 条 pending / 第 8 条 verdict 全量写 / 长族 / 非法字符族 / 动作标签推导族）+ 改族 ${FAMILY_CHANGE_COUNT} 次：${finalStore.experiences.length} 条，${finalManifest.buckets.length} 族，4 次旧族搬空即删文件，无 .tmp/.bak/.lock 残留`)
})

/* ---------------------------------------------------------------- ④ */

test(`④ 删 manifest 原地重建：${MIGRATED_TOTAL + RECORD_COUNT} 条逐条 JSON 全等，buckets/stats/recent/pending/taskIndex/簇缓存相等，二次重建幂等`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const preDeletion = readStore(dir)
  const preManifest = readManifest(dir)
  const expectedTotal = MIGRATED_TOTAL + RECORD_COUNT
  assert.equal(preDeletion.experiences.length, expectedTotal, `④ 前置条数不对：${preDeletion.experiences.length}`)
  const preFamilyData = snapshotFamilyData(dir, preManifest)
  const preIndexViews = new Map(preManifest.types.map((type) => [String(type.id), indexView(dir, String(type.id))]))
  const preTypes = typeView(preManifest)
  const preStats = statsCountView(preManifest.stats)
  const preRecent = recentView(preManifest)
  const prePending = pendingView(preManifest)
  const preTaskIndex = taskIndexView(preManifest)
  const preClusters = clusterView(preManifest)
  const preUsage = readUsage(dir, 50000).length
  const preRelById = new Map()
  for (const row of preDeletion.experiences) {
    const rel = familyRelPath(String(row.typeId || 'ty_other'), familyOf(row))
    const onDisk = readRows(path.join(dir, rel))
    assert.ok(onDisk.some((item) => String(item.id) === String(row.id)), `④ 前置：${row.id} 不在族键推导出的文件 ${rel}`)
    preRelById.set(String(row.id), rel)
  }

  fs.rmSync(path.join(dir, 'manifest.json'))
  const rebuilt = readStore(dir)
  const rebuiltManifest = readManifest(dir)
  assert.equal(rebuilt.experiences.length, expectedTotal, `④ 重建后应为 ${expectedTotal} 条，实际 ${rebuilt.experiences.length}`)
  assertRowsEqualById(rebuilt, preDeletion, '④ 删 manifest 后原地重建')
  assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT, '④ 重建后 layout 不是 family')
  assert.equal(rebuiltManifest.schema, FAMILY_SCHEMA, `④ 重建后 schema 不是 ${FAMILY_SCHEMA}`)
  assert.deepEqual(normalizeBuckets(rebuiltManifest), normalizeBuckets(preManifest), '④ 重建后的 buckets 声明与删前不一致')
  assert.deepEqual(typeView(rebuiltManifest), preTypes, '④ 重建后的类型 id→名称与删前不一致')
  assert.deepEqual(statsCountView(rebuiltManifest.stats), preStats, '④ 重建后的 stats 计数口径与删前不一致')
  assert.deepEqual(recentView(rebuiltManifest), preRecent, '④ 重建后的 recent 与删前不一致')
  assert.deepEqual(pendingView(rebuiltManifest), prePending, '④ 重建后的 pending 与删前不一致')
  assert.deepEqual(taskIndexView(rebuiltManifest), preTaskIndex, '④ 重建后的同做法键索引与删前不一致')
  assert.deepEqual(clusterView(rebuiltManifest), preClusters, '④ 重建后的簇缓存（签名/统计）与删前不一致')
  assert.equal(shardsMismatch(dir, rebuiltManifest), false, '④ 重建后 manifest 与 library/ 不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '④ 重建后不应登记重复 id')
  // 族数据文件（.jsonl）逐字节不变；`_index` 按结构化视图比（families 顺序是缓存顺序）。
  assert.deepEqual(snapshotFamilyData(dir, rebuiltManifest), preFamilyData, '④ 重建改写了族数据文件（丢行/改族/多文件/少文件）')
  for (const type of preManifest.types) {
    const typeId = String(type.id)
    assert.deepEqual(indexView(dir, typeId), preIndexViews.get(typeId), `④ 重建后 ${typeId} 的 _index 视图与删前不一致`)
  }
  assertStatsMatchRows(rebuiltManifest, rebuilt, '④ 删 manifest 重建后')
  assertAllTypeDirs(dir, rebuiltManifest, rebuilt, '④ 删 manifest 重建后')
  assertDiskMatchesStore(dir, rebuiltManifest, rebuilt, '④ 删 manifest 重建后')
  assert.equal(readUsage(dir, 50000).length, preUsage, '④ 重建读取不应写 usage')

  // 20 条连记 / 5 次改族涉及的行：重建后分类、族键、落点都不变。
  for (const item of session.records) {
    const row = rebuilt.experiences.find((candidate) => String(candidate.id) === item.id)
    assert.ok(row !== undefined, `④ 重建后缺少本轮记录的 id：${item.id}`)
    assert.equal(preRelById.get(item.id), familyRelPath(String(row.typeId), familyOf(row)), `④ 重建后本轮记录落到了别的族文件：${item.id}`)
  }
  // 同一行可能被连续改族两次（最后一行搬走 → 再搬长族）：只认最后一次的族键。
  const lastCheckById = new Map()
  for (const check of session.familyChecks) lastCheckById.set(check.id, check)
  for (const check of lastCheckById.values()) {
    const row = rebuilt.experiences.find((candidate) => String(candidate.id) === check.id)
    assert.ok(row !== undefined, `④ 重建后缺少改族行：${check.id}（${check.label}）`)
    assert.equal(String(row.typeId), check.typeId, `④ 重建后改族行的分类变了：${check.id}`)
    assert.equal(familyOf(row), check.newFamily, `④ 重建后改族行的族键变了：${check.id} → ${familyOf(row)}`)
    assert.equal(preRelById.get(check.id), familyRelPath(String(row.typeId), familyOf(row)), `④ 重建后改族行落到了别的族文件：${check.id}`)
  }
  // 被搬空（最后一行搬走）且之后**没有更晚的改族再使用该族名**的旧族文件，不得在重建时复活。
  const neverReused = session.familyChecks.filter((check, index) => check.lastOfFamily === true
    && !session.familyChecks.some((other, otherIndex) => otherIndex > index && other.typeId === check.typeId && other.newFamily === check.oldFamily))
  assert.ok(neverReused.length > 0, '④ 应至少有一个「搬空且不再使用」的旧族可核（夹具异常）')
  for (const check of neverReused) assert.equal(fs.existsSync(path.join(dir, check.oldRel)), false, `④ 重建后已清空的旧族文件复活了：${check.oldRel}`)

  // 长族重建后仍保留全名，落点仍是 familyRelPath。
  const longCheck = session.longFamilyCheck
  const longRow = rebuilt.experiences.find((candidate) => String(candidate.id) === longCheck.id)
  assert.equal(familyOf(longRow), longCheck.family, '④ 重建后长族族名被截断/改写')
  assert.ok(fs.existsSync(path.join(dir, longCheck.rel)), `④ 重建后长族文件不在 ${longCheck.rel}`)
  const longBase = path.basename(longCheck.rel)
  const longStem = longBase.replace(/\.jsonl$/i, '')
  assert.equal([...longStem.slice(0, longStem.lastIndexOf('~'))].length, LONG_FAMILY_HEAD_CP, '④ 重建后长族文件名清洗名不是 40 码点')

  // 二次重建（再删一次 manifest）：manifest 的结构化视图与第一次重建相等、族文件逐字节不变 → 重建幂等。
  const firstRebuildViews = {
    buckets: normalizeBuckets(rebuiltManifest),
    types: typeView(rebuiltManifest),
    stats: statsCountView(rebuiltManifest.stats),
    recent: recentView(rebuiltManifest),
    pending: pendingView(rebuiltManifest),
    taskIndex: taskIndexView(rebuiltManifest),
    clusters: clusterView(rebuiltManifest),
    indexViews: new Map(rebuiltManifest.types.map((type) => [String(type.id), indexView(dir, String(type.id))])),
    familyData: snapshotFamilyData(dir, rebuiltManifest),
  }
  const firstRebuildStore = readStore(dir)
  fs.rmSync(path.join(dir, 'manifest.json'))
  const rebuilt2 = readStore(dir)
  const rebuiltManifest2 = readManifest(dir)
  assertRowsEqualById(rebuilt2, firstRebuildStore, '④ 第二次删 manifest 重建')
  assert.deepEqual(normalizeBuckets(rebuiltManifest2), firstRebuildViews.buckets, '④ 二次重建的 buckets 与首次重建不一致')
  assert.deepEqual(typeView(rebuiltManifest2), firstRebuildViews.types, '④ 二次重建的类型视图与首次重建不一致')
  assert.deepEqual(statsCountView(rebuiltManifest2.stats), firstRebuildViews.stats, '④ 二次重建的 stats 与首次重建不一致')
  assert.deepEqual(recentView(rebuiltManifest2), firstRebuildViews.recent, '④ 二次重建的 recent 与首次重建不一致')
  assert.deepEqual(pendingView(rebuiltManifest2), firstRebuildViews.pending, '④ 二次重建的 pending 与首次重建不一致')
  assert.deepEqual(taskIndexView(rebuiltManifest2), firstRebuildViews.taskIndex, '④ 二次重建的 taskIndex 与首次重建不一致')
  assert.deepEqual(clusterView(rebuiltManifest2), firstRebuildViews.clusters, '④ 二次重建的簇缓存与首次重建不一致')
  assert.deepEqual(snapshotFamilyData(dir, rebuiltManifest2), firstRebuildViews.familyData, '④ 二次重建改写了族数据文件')
  for (const type of rebuiltManifest2.types) {
    assert.deepEqual(indexView(dir, String(type.id)), firstRebuildViews.indexViews.get(String(type.id)), `④ 二次重建后 ${type.id} 的 _index 视图变了`)
  }
  assert.equal(shardsMismatch(dir, rebuiltManifest2), false, '④ 二次重建后 manifest 与 library/ 不一致')
  assert.equal(readUsage(dir, 50000).length, preUsage, '④ 二次重建读取不应写 usage')

  console.log(`[r12-realuse] ④ 删 manifest 重建：${expectedTotal} 条逐条 JSON 全等；buckets ${preManifest.buckets.length} 族、类型 ${preTypes.length} 个、stats 计数、recent ${preRecent.length} 条、pending ${prePending.length} 条、taskIndex ${preTaskIndex.index === null ? 0 : Object.keys(preTaskIndex.index).length} 键、簇缓存 ${preClusters.length} 个全部相等`)
  console.log(`[r12-realuse] ④ 41 个族文件逐字节不变；二次删 manifest 重建与首次重建的结构化视图全等（幂等），长族名全名保留`)
})

/* ---------------------------------------------------------------- ⑤ */

test('⑤ 全程真实库只读：23 个数据文件 sha256 前后一致，真实库仍是 schema 2 / 无 library/', () => {
  const realDataAfter = snapshotRealData()
  assert.equal(realDataAfter.count, realDataBefore.count, `真实库数据文件数变了：${realDataBefore.count} → ${realDataAfter.count}`)
  assert.equal(realDataAfter.digest, realDataBefore.digest, '真实库 23 个数据文件的 sha256 摘要变了')
  assert.deepEqual(realDataAfter.files, realDataBefore.files, '真实库有数据文件内容被改动')
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, '真实库里出现了迁移产物 library/')
  const realManifest = readJson(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(Number(realManifest.schema), 2, '真实库 manifest 被迁移成了 schema 3')
  assert.equal(realManifest.layout, undefined, '真实库 manifest 出现了 layout:family')
  console.log(`[r12-realuse] ⑤ 真实库 ${realDataAfter.count} 个数据文件 sha256 前后一致；digest=${realDataAfter.digest.slice(0, 16)}…；无 library/，manifest 仍是 schema 2`)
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

