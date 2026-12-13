/**
 * 0.27.0 P0 · R10 · 模拟真实使用：真实库只读复本上的「迁移→12 分类逐一快照→200 条真实召回→
 * 20 条连记 + 5 次改族→删 manifest 原地重建→逐条相等」
 *
 * 被测：0.27.0 P0 分族存储（HEAD 423f604；R1~R9 累计修 69 缺陷；R9 全量 507 项 / 500 过 / 0 失败）。
 * 布局：`library/<typeId 清洗>/<族~sha1前8>[.N].jsonl` + `_type.json` / `_index.json`；
 * manifest schema 3 / layout "family"。
 *
 * 与 R9 realuse（12 分类「各写 1 条」快照 / 独立复本 200 条召回 / 15 条连记 + 3 次改族 / 类型整理 /
 * 外来目录 / 23 文件哈希）**不重复的角度**：
 *   ① 迁移后**先逐分类做逐族逐行对账**（manifest 分桶 ↔ `_index` ↔ 磁盘 ↔ 读库，count/bytes/hash/
 *      family/typeId 五重一致），并把迁移前后 374 条按 id 比到「除 family 外逐字段相等」，
 *      且 family 必须是「显式值 / 首个动作面标签 / 未分族」这套真实推导结果——不是只看条数。
 *   ② 200 条真实召回用「同一批 100 条真实意图 × 两次调用」做**确定性配对**（两套窗口实例），
 *      并且 100 条意图按分类轮转抽满 11 个可见分类；召回前后按 12 个分类目录**逐一快照**，
 *      确认只追加 usage、manifest 与任何分类目录一个字节都不动。
 *   ③ 同一个库上连续 20 条记录（覆盖真实 12 分类、含跨分类同名族/带空格/斜杠/emoji 族名），
 *      每条都断言「只动本轮分类目录」；再 5 次改族（清空族、并入既有族、全新族、跨分类改挂
 *      + 新族、把被清空的族名用另一行重建），每次断言回执后（任何读之前）manifest 与磁盘一致、
 *      旧族文件「最后一行搬走即删」、目标族文件就位，且只动预期的 1~2 个分类目录。
 *   ④ 删 manifest 原地重建：394 条**逐条 JSON 全等**；分桶、类型 id→名称、stats 计数口径、
 *      recent、pending、同做法键索引都相等；12 个分类目录逐字节不变；重建后 20 条新意图与
 *      5 条改族行仍能被召回（改族行用 all:true 强制全库检索取证）。
 *   ⑤ 全程真实库只读：23 个数据文件 sha256 前后一致，真实库仍是无 library/ 的 schema 2。
 *
 * 明确不列入判据（设计口径，非本轮缺陷）：
 *   - `stats.byType[*].topTokens` / `stats.topEntities` 是 3 KiB 预算下可裁剪的提示数组，
 *     全量重建会降采样、增量写不降采样（R9 报告已按此口径记录），只比计数口径；
 *   - 删 manifest 重建后 `manifest.types` 会按行/目录顺序重排、类型 description 不保证保留
 *     （R4/R5 黑盒用例已按「id→name 才是事实」记录），本轮按 id→名称比、不按顺序比。
 *
 * 纪律：
 *   - 不 commit、不改版本号、不改 kernel/ui/client 源码；
 *   - 真实库只读，所有写入都发生在 os.tmpdir() 复本；
 *   - 只用公开入口（readStore / readManifest / readManifestFile / readUsage /
 *     visibleExperiences / familyOf / familyRelPath / familyDirOf / bucketTextOf / contentHash /
 *     shardsMismatch / createTools / 迁移 CLI / engram_record / engram_recall）。
 *
 * Run: node --test kernel/tests/iter-0270-r10-realuse.test.mjs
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
import { ensureTagOverrides, facetOf } from '../tag-registry.js'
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
const SESSION_ID = 'sess-0270-r10-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/r10realuse' } } } }

/** 迁移后的已知口径（真实库 374 行 / 41 桶 / 12 分类；R7/R8/R9/R10 实测一致）。 */
const MIGRATED_TOTAL = 374
const MIGRATED_BUCKETS = 41
const MIGRATED_TYPES = 12
const REAL_VISIBLE = 200
const REAL_VISIBLE_TYPES = 11
const REAL_DATA_FILES = 23
const RECORD_COUNT = 20
const FAMILY_CHANGE_COUNT = 5

/**
 * ③ 的 20 条连续记录：真实 12 分类轮转覆盖两次，族名故意用真实使用里会出现的形态
 * （带空格、斜杠、emoji、跨分类同名族），意图/做法互不相同（避免被 upsert 合并）。
 */
const RECORD_FAMILIES = ['R10连记族 甲', 'R10连记族/乙', 'R10连记族😀丙', 'R10连记族丁']

/** 20 条记录的意图主题：刻意互不相同，避免两条新记录因「意图相似 + 同分类」触发近似取代。 */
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
  typeSnapshots: null,
  records: [],
  receipts: [],
  familyChanges: [],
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

/** 目录树快照（相对路径 → sha256），用来判断「一个字节都没写」。 */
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
  const dir = newTempDir(`exp0270-r10-${tag}-`)
  for (const name of ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']) {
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
    cwd: 'C:/work/r10realuse',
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

function visibleRows(rows) {
  return rows.filter((row) => row && !row.deleted_at && !row.superseded_by && !row.retired_at)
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

/** 迁移的族键推导（tools/migrate-family-layout.mjs 公开口径）：显式 family 优先，否则首个动作面标签。 */
function expectedFamilyOf(row) {
  if (typeof row.family === 'string' && row.family.trim() !== '') return row.family.trim()
  const tags = Array.isArray(row.context) ? row.context : []
  for (const tag of tags) {
    if (facetOf(tag) === 'action') return String(tag).trim()
  }
  return '未分族'
}

/** 按 id 比较两份 store 的每一行 JSON（不只是条数/族名）。 */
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

/** 磁盘 ↔ 读库逐行对账：行数相等、id 全局唯一、不多不少。返回 id → 所在族文件列表。 */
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
  assert.deepEqual(
    duplicated.slice(0, 10).map(([id, files]) => `${id}→${files.join(',')}`),
    [],
    `${label}：磁盘上同一 id 出现在多个族文件`,
  )
  const storeIds = new Set(store.experiences.map((row) => String(row.id)))
  const missing = [...storeIds].filter((id) => !byId.has(id))
  const extra = [...byId.keys()].filter((id) => !storeIds.has(id))
  assert.deepEqual(missing.slice(0, 10), [], `${label}：读库有但磁盘没有的行：${missing.slice(0, 10).join(', ')}`)
  assert.deepEqual(extra.slice(0, 10), [], `${label}：磁盘有但读库没有的行：${extra.slice(0, 10).join(', ')}`)
  return byId
}

/**
 * 一个分类目录的逐族逐行对账（五重一致）：
 * manifest 分桶 ↔ `_index.json` ↔ 磁盘族文件（count/bytes/hash）↔ 文件里的行（family/typeId）↔ 读库。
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
  const buckets = manifest.buckets.filter((bucket) => String(bucket.typeId) === String(typeId))
  assert.equal(index.families.length, buckets.length, `${label}：${typeId} _index.families=${index.families.length}，manifest 分桶 ${buckets.length}`)
  const indexByFile = new Map(index.families.map((entry) => [path.basename(String(entry.file || '')), entry]))
  const diskIds = new Set()
  for (const bucket of buckets) {
    const name = path.basename(String(bucket.file))
    const entry = indexByFile.get(name)
    assert.ok(entry !== undefined, `${label}：${typeId} _index 缺族文件 ${name}`)
    assert.equal(String(entry.family), String(bucket.family), `${label}：${typeId}/${name} _index.family 与 manifest 不一致`)
    assert.equal(Number(entry.count), Number(bucket.count), `${label}：${typeId}/${name} _index.count 与 manifest 不一致`)
    assert.equal(Number(entry.bytes), Number(bucket.bytes), `${label}：${typeId}/${name} _index.bytes 与 manifest 不一致`)
    assert.equal(String(entry.hash), String(bucket.hash), `${label}：${typeId}/${name} _index.hash 与 manifest 不一致`)
    const file = path.join(dataDir, String(bucket.file))
    assert.ok(fs.existsSync(file), `${label}：${typeId}/${name} 族文件不存在`)
    const rows = readRows(file)
    assert.equal(rows.length, Number(entry.count), `${label}：${typeId}/${name} 实际 ${rows.length} 行，索引 ${entry.count}`)
    const text = bucketTextOf(rows)
    assert.equal(Buffer.byteLength(text, 'utf8'), Number(entry.bytes), `${label}：${typeId}/${name} bytes 与索引不一致`)
    assert.equal(contentHash(text), String(entry.hash), `${label}：${typeId}/${name} 内容 hash 与索引不一致`)
    for (const row of rows) {
      diskIds.add(String(row.id))
      assert.equal(String(row.typeId || 'ty_other'), String(typeId), `${label}：${typeId}/${name} 里混进了别的分类的行：${row.id}`)
      assert.equal(familyOf(row), String(entry.family), `${label}：${typeId}/${name} 里行的族键与声明不一致：${row.id}（${familyOf(row)} ≠ ${entry.family}）`)
    }
  }
  const diskNames = fs.readdirSync(typeDir).filter((name) => name.toLowerCase().endsWith('.jsonl')).sort()
  assert.deepEqual(diskNames, [...indexByFile.keys()].sort(), `${label}：${typeId} 磁盘族文件与 _index 声明不一致`)
  const storeIds = new Set(rowsOfThisType.map((row) => String(row.id)))
  assert.deepEqual([...storeIds].filter((id) => !diskIds.has(id)).slice(0, 10), [], `${label}：${typeId} 读库行没落盘`)
  assert.deepEqual([...diskIds].filter((id) => !storeIds.has(id)).slice(0, 10), [], `${label}：${typeId} 磁盘行不在读库`)
  const typeMeta = readJson(path.join(typeDir, '_type.json'))
  assert.equal(String(typeMeta.typeId), String(typeId), `${label}：${typeId} _type.json typeId 不一致`)
  assert.equal(String(typeMeta.name), String(typeNameMap(manifest).get(String(typeId))), `${label}：${typeId} _type.json 名字与 manifest 不一致`)
}

/** 每个分类的 stats 与行重算一致（可见/删除/取代/退休/任务数）。 */
function assertStatsMatchRows(manifest, store, label) {
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const rows = rowsOfType(store, typeId)
    const visible = visibleRows(rows)
    const deleted = rows.filter((row) => row && row.deleted_at).length
    const superseded = rows.filter((row) => row && row.superseded_by).length
    const retired = rows.filter((row) => row && row.retired_at).length
    const tasks = new Set(visible.map((row) => String(row.taskId || row.id || ''))).size
    const entry = manifest.stats.byType[typeId]
    assert.ok(entry !== undefined, `${label}：${typeId} 缺 stats.byType 项`)
    assert.equal(Number(entry.count), rows.length, `${label}：${typeId} stats.count=${entry.count}，实际 ${rows.length}`)
    assert.equal(Number(entry.visible), visible.length, `${label}：${typeId} stats.visible=${entry.visible}，实际 ${visible.length}`)
    assert.equal(Number(entry.deleted), deleted, `${label}：${typeId} stats.deleted=${entry.deleted}，实际 ${deleted}`)
    assert.equal(Number(entry.superseded), superseded, `${label}：${typeId} stats.superseded=${entry.superseded}，实际 ${superseded}`)
    assert.equal(Number(entry.retired), retired, `${label}：${typeId} stats.retired=${entry.retired}，实际 ${retired}`)
    assert.equal(Number(manifest.stats.tasksByType[typeId] || 0), tasks, `${label}：${typeId} tasksByType=${manifest.stats.tasksByType[typeId]}，实际 ${tasks}`)
  }
}

/**
 * stats 的计数口径。topTokens/topEntities 是 3 KiB 预算可裁剪的提示数组：
 * 全量重建会降采样、增量写不降采样（R9 已记录的口径），不属于「逐条相等」判据。
 */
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

/** 12 个分类目录逐一快照（相对路径 → sha256）。 */
function snapshotTypeDirs(dataDir, manifest) {
  return new Map(manifest.types.map((type) => [String(type.id), snapshotTree(familyDirOf(dataDir, String(type.id)))]))
}

function changedTypeDirs(before, now) {
  const changed = []
  for (const [typeId, snapshot] of before) {
    if (JSON.stringify(now.get(typeId)) !== JSON.stringify(snapshot)) changed.push(typeId)
  }
  return changed.sort()
}

function normalizeIndexFile(file) {
  const parsed = readJson(file)
  return {
    typeId: String(parsed.typeId),
    total: Number(parsed.total),
    unfiled: Number(parsed.unfiled),
    created: parsed.created === true,
    families: (Array.isArray(parsed.families) ? parsed.families : [])
      .map((entry) => ({
        file: path.basename(String(entry.file || '')),
        family: String(entry.family),
        count: Number(entry.count),
        bytes: Number(entry.bytes),
        latestTs: String(entry.latestTs || ''),
        hash: String(entry.hash),
      }))
      .sort((left, right) => left.file.localeCompare(right.file)),
  }
}

/** 同做法键索引的规范化视图（键→排序后的 typeId 列表），顺序不参与比较。 */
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

/** recent 的规范化视图（只保留序列化后参与比较的字段）。 */
function recentView(manifest) {
  return (Array.isArray(manifest.recent) ? manifest.recent : []).map((entry) => ({
    sessionId: String(entry.sessionId || ''),
    id: String(entry.id || ''),
    typeId: String(entry.typeId || ''),
    intent: String(entry.intent || ''),
    at: String(entry.at || ''),
  }))
}

/** pending 的规范化视图。 */
function pendingView(manifest) {
  return (Array.isArray(manifest.pending) ? manifest.pending : []).map((entry) => ({
    id: String(entry.id || ''),
    typeId: String(entry.typeId || ''),
    intent: String(entry.intent || ''),
  }))
}

function copyTreeSnapshot(dir) {
  return snapshotTree(dir)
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
  console.log(`[r10-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r10-realuse] 真实库数据文件 ${realDataBefore.count} 个，digest=${realDataBefore.digest.slice(0, 16)}…`)
})

/* ---------------------------------------------------------------- ① */

test('① 迁移后 12 个分类逐一快照：manifest ↔ _index ↔ 磁盘 ↔ 读库五重一致；374 条除 family 外逐字段相等且族键按真实口径推导', { timeout: 600000 }, () => {
  // 先在复本上读迁移前（schema 2）的库，再跑迁移 CLI：迁移前后按 id 逐条对账。
  const dir = copyRealLibrary('catalog')
  const beforeStore = readStore(dir)
  assert.equal(beforeStore.experiences.length, MIGRATED_TOTAL, `迁移前应为 ${MIGRATED_TOTAL} 条，实际 ${beforeStore.experiences.length}`)
  const result = runMigrate(dir)
  assert.equal(result.status, 0, `迁移退出码 ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.match(result.stdout, /一致性校验通过（0 差异）/, `迁移一致性校验没通过：\n${result.stdout}\n${result.stderr}`)
  // 迁移 CLI 会先 ensureTagOverrides(workDir) 再推导动作面标签；父进程要按同一份词表复算，
  // 否则真实库里「修复 / 缺陷修复」这类覆盖标签会被当成未知词面（口径不一致）。
  ensureTagOverrides(dir)

  const store = readStore(dir)
  const manifest = readManifest(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL, `迁移后应为 ${MIGRATED_TOTAL} 条，实际 ${store.experiences.length}`)
  assert.equal(manifest.buckets.length, MIGRATED_BUCKETS, `迁移后应为 ${MIGRATED_BUCKETS} 桶，实际 ${manifest.buckets.length}`)
  assert.equal(manifest.layout, FAMILY_LAYOUT, `迁移后 layout 应为 family，实际 ${manifest.layout}`)
  assert.equal(manifest.schema, FAMILY_SCHEMA, `迁移后 schema 应为 ${FAMILY_SCHEMA}，实际 ${manifest.schema}`)
  assert.equal(manifest.types.length, MIGRATED_TYPES, `迁移后应是 ${MIGRATED_TYPES} 个分类，实际 ${manifest.types.length}`)
  assert.equal(shardsMismatch(dir, manifest), false, '迁移后 manifest 与 library/ 不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '迁移后不应登记重复 id')

  // 迁移语义：除 family 外逐字段相等；family = 显式值 / 首个动作面标签 / 未分族。
  const beforeById = new Map(beforeStore.experiences.map((row) => [String(row.id), row]))
  const strippedProblems = []
  const familyProblems = []
  for (const row of store.experiences) {
    const before = beforeById.get(String(row.id))
    if (before === undefined) { strippedProblems.push(`多出 ${row.id}`); continue }
    const left = { ...before }
    const right = { ...row }
    delete left.family
    delete right.family
    if (JSON.stringify(left) !== JSON.stringify(right)) strippedProblems.push(`字段不一致 ${row.id}`)
    const expected = expectedFamilyOf(before)
    if (familyOf(row) !== expected) familyProblems.push(`${row.id}：${familyOf(row)} ≠ ${expected}`)
  }
  for (const id of beforeById.keys()) if (!store.experiences.some((row) => String(row.id) === id)) strippedProblems.push(`缺少 ${id}`)
  assert.deepEqual(strippedProblems.slice(0, 10), [], `迁移改动了 family 以外的字段：\n- ${strippedProblems.slice(0, 10).join('\n- ')}`)
  assert.deepEqual(familyProblems.slice(0, 10), [], `迁移族键不符合公开口径：\n- ${familyProblems.slice(0, 10).join('\n- ')}`)
  const familyCounts = new Map()
  for (const row of store.experiences) {
    const family = familyOf(row)
    familyCounts.set(family, (familyCounts.get(family) || 0) + 1)
  }
  assert.equal(familyCounts.get('未分族'), 144, `真实库迁移后「未分族」应为 144 条，实际 ${familyCounts.get('未分族')}`)

  // 12 个分类目录逐一快照 + 五重对账。
  const summary = []
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const rows = rowsOfType(store, typeId)
    assert.ok(rows.length > 0, `迁移后分类 ${typeId}（${type.name}）应是非空分类（真实库 12 类都有行）`)
    assertTypeDirMatchesManifest(dir, manifest, typeId, rows, '① 迁移后')
    summary.push(`${type.name}:${rows.length}行/${manifest.buckets.filter((bucket) => String(bucket.typeId) === typeId).length}族`)
  }
  assert.equal(summary.length, MIGRATED_TYPES, '12 个分类应逐一核对')
  assertStatsMatchRows(manifest, store, '① 迁移后')
  assertDiskMatchesStore(dir, store, '① 迁移后')

  // library/ 下只应有 12 个分类目录（无幽灵/外来目录）。
  const typeDirNames = fs.readdirSync(path.join(dir, 'library')).filter((name) => !name.startsWith('.')).sort()
  assert.equal(typeDirNames.length, MIGRATED_TYPES, `library/ 下分类目录应为 ${MIGRATED_TYPES} 个，实际 ${typeDirNames.length}：${typeDirNames.join(', ')}`)

  session.dir = dir
  session.typeSnapshots = snapshotTypeDirs(dir, manifest)
  assert.equal(session.typeSnapshots.size, MIGRATED_TYPES, '分类快照数不对')
  console.log(`[r10-realuse] ① 迁移后 ${MIGRATED_TOTAL} 条 / ${MIGRATED_BUCKETS} 桶 / ${manifest.types.length} 分类`)
  console.log(`[r10-realuse] ① 12 分类逐一快照 + 五重对账：${summary.join('；')}`)
  console.log('[r10-realuse] ① 374 条除 family 外逐字段相等；族键按「显式值 / 首个动作面标签 / 未分族」推导；未分族 144 条')
})

/* ---------------------------------------------------------------- ② */

test(`② ${REAL_VISIBLE} 条真实召回（100 条意图 × 两次调用）：结果确定、覆盖 ${REAL_VISIBLE_TYPES} 个可见分类、只追加 usage、12 个分类目录逐字节不变`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const store = readStore(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL, `② 前置条数不对：${store.experiences.length}，应为 ${MIGRATED_TOTAL}`)
  const visible = visibleExperiences(store).filter((row) => row.verdict !== 'skipped' && String(row.intent || '').trim() !== '')
  assert.equal(visible.length, REAL_VISIBLE, `真实可见意图应为 ${REAL_VISIBLE} 条，实际 ${visible.length}`)
  const storeIds = new Set(store.experiences.map((row) => String(row.id)))
  const visibleIds = new Set(visible.map((row) => String(row.id)))
  const rowById = new Map(store.experiences.map((row) => [String(row.id), row]))
  const expectedTypes = new Set(visible.map((row) => String(row.typeId || 'ty_other')))
  assert.equal(expectedTypes.size, REAL_VISIBLE_TYPES, `真实可见分类应为 ${REAL_VISIBLE_TYPES} 个，实际 ${expectedTypes.size}`)

  // 按分类轮转抽 100 条意图，保证 11 个可见分类每个都被抽到（真实使用里不会只查大分类）。
  const queues = new Map()
  for (const row of visible) {
    const typeId = String(row.typeId || 'ty_other')
    if (!queues.has(typeId)) queues.set(typeId, [])
    queues.get(typeId).push(row)
  }
  const picked = []
  while (picked.length < 100) {
    let advanced = false
    for (const typeId of [...queues.keys()].sort()) {
      const queue = queues.get(typeId)
      if (queue.length === 0) continue
      picked.push(queue.shift())
      advanced = true
      if (picked.length >= 100) break
    }
    if (!advanced) break
  }
  assert.equal(picked.length, 100, `应抽取 100 条真实意图，实际 ${picked.length}`)
  const pickedTypes = new Set(picked.map((row) => String(row.typeId || 'ty_other')))
  assert.equal(pickedTypes.size, REAL_VISIBLE_TYPES, `100 条抽样意图应覆盖全部 ${REAL_VISIBLE_TYPES} 个可见分类，实际 ${pickedTypes.size}`)

  const windowA = makeToolsFor(dir)
  const windowB = makeToolsFor(dir)
  const recallA = toolOf(windowA, 'engram_recall')
  const recallB = toolOf(windowB, 'engram_recall')
  const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
  const treeBefore = snapshotTree(path.join(dir, 'library'))
  const usageBefore = readUsage(dir, 50000).length
  const limits = [1, 2, 3, 5, 8]
  const pairMismatch = []
  const typeCoverage = new Set()
  let totalCandidates = 0
  let emptyCalls = 0
  let weakEmptyCalls = 0
  const startedAt = Date.now()

  for (let i = 0; i < picked.length; i += 1) {
    const source = picked[i]
    const intent = String(source.intent)
    const limit = limits[i % limits.length]
    const detail = i % 2 === 0
    let first
    let second
    try {
      first = recallA.execute({ intent, limit, detail }, EXEC)
      second = recallB.execute({ intent, limit, detail }, EXEC)
    } catch (error) {
      assert.fail(`engram_recall 崩溃（第 ${i + 1} 条「${intent.slice(0, 50)}」）：${error && error.stack}`)
    }
    for (const [round, out] of [[1, first], [2, second]]) {
      assert.ok(out !== null && typeof out === 'object', `召回没有返回对象（第 ${i + 1} 条/第 ${round} 次）`)
      assert.ok(Array.isArray(out.candidates), `召回 candidates 不是数组（第 ${i + 1} 条/第 ${round} 次）`)
      assert.ok(out.candidates.length <= limit, `召回候选超过 limit=${limit}（第 ${i + 1} 条）：${out.candidates.length}`)
      if (out.candidates.length === 0) {
        // 真实库有弱相关意图：limit=1 时 rankExperiences 会按「topSimilarity<0.2 且 weak」清空候选。
        // 这是设计内的弱相关降噪，但**必须**带 weak 标记；0 候选不允许出现在非 weak 结果里。
        emptyCalls += 1
        if (out.weak === true) weakEmptyCalls += 1
        assert.equal(out.weak, true, `召回 0 候选但不是 weak 弱相关清空（第 ${i + 1} 条「${intent.slice(0, 60)}」/limit=${limit}）`)
      }
      const evidenceIds = []
      for (const candidate of out.candidates) {
        assert.ok(Array.isArray(candidate.evidence) && candidate.evidence.length > 0, `候选缺 evidence（第 ${i + 1} 条）`)
        const evidenceId = String((candidate.evidence[0] || {}).id || '')
        assert.ok(evidenceId !== '', `候选 evidence[0].id 为空（第 ${i + 1} 条）`)
        assert.ok(storeIds.has(evidenceId), `候选证据 id 不在库里：${evidenceId}（第 ${i + 1} 条）`)
        assert.ok(visibleIds.has(evidenceId), `候选证据 id 不可见：${evidenceId}（第 ${i + 1} 条）`)
        assert.equal(typeof candidate.action, 'string', `候选缺 action：${evidenceId}`)
        assert.equal(typeof candidate.advantage, 'number', `候选 advantage 不是数字：${evidenceId}`)
        assert.equal(typeof candidate.support, 'number', `候选 support 不是数字：${evidenceId}`)
        evidenceIds.push(evidenceId)
        const row = rowById.get(evidenceId)
        if (row !== undefined) typeCoverage.add(String(row.typeId || 'ty_other'))
      }
      assert.equal(new Set(evidenceIds).size, evidenceIds.length, `同一次召回出现重复证据 id：${evidenceIds.join(', ')}（第 ${i + 1} 条）`)
    }
    const firstIds = first.candidates.map((candidate) => String((candidate.evidence[0] || {}).id || ''))
    const secondIds = second.candidates.map((candidate) => String((candidate.evidence[0] || {}).id || ''))
    if (JSON.stringify(firstIds) !== JSON.stringify(secondIds)) {
      pairMismatch.push(`第 ${i + 1} 条 limit=${limit}：${firstIds.join(',')} ≠ ${secondIds.join(',')}`)
    }
    totalCandidates += first.candidates.length
  }

  assert.deepEqual(pairMismatch.slice(0, 10), [], `同一意图两次召回结果不一致（100 对里 ${pairMismatch.length} 对不同）：\n- ${pairMismatch.slice(0, 10).join('\n- ')}`)
  assert.deepEqual(
    [...typeCoverage].sort(),
    [...expectedTypes].sort(),
    `${REAL_VISIBLE} 条召回命中的分类面应覆盖全部 ${expectedTypes.size} 个可见分类，实际 ${typeCoverage.size} 个：${[...typeCoverage].join(', ')}`,
  )
  assert.ok(totalCandidates >= 100, `100 条意图的召回总候选过少：${totalCandidates}`)

  const usageAfter = readUsage(dir, 50000)
  assert.equal(usageAfter.length - usageBefore, 200, `200 次默认召回应追加 200 行 usage，实际 ${usageAfter.length - usageBefore}`)
  for (const row of usageAfter.slice(usageBefore)) {
    assert.equal(row.tool, 'engram_recall', `usage 行不是 engram_recall：${JSON.stringify(row).slice(0, 200)}`)
  }
  assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore, '召回改写了 manifest.json')
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), treeBefore, '召回重写了 library/')
  // 再按 12 个分类目录逐一比对 ① 的基线：每个分类目录（含 _type/_index）都一字节不动。
  const nowSnapshots = snapshotTypeDirs(dir, readManifest(dir))
  const changed = changedTypeDirs(session.typeSnapshots, nowSnapshots)
  assert.deepEqual(changed, [], `200 条召回动了分类目录：${changed.join(', ')}`)
  assert.equal(readStore(dir).experiences.length, MIGRATED_TOTAL, '召回后经验条数变了')
  assert.equal(shardsMismatch(dir, readManifest(dir)), false, '召回后 manifest 与 library/ 不一致')

  console.log(`[r10-realuse] ② 100 条真实意图 × 2 次召回（${Date.now() - startedAt}ms）：100 对结果全等，覆盖 ${typeCoverage.size} 个可见分类，总候选 ${totalCandidates}；0 候选 ${emptyCalls} 次（全部 weak 标记 ${weakEmptyCalls}/${emptyCalls}）`)
  console.log('[r10-realuse] ② manifest/library 未改写，usage 只追加 200 行；12 个分类目录逐字节不变')
})

/* ---------------------------------------------------------------- ③ */

test(`③ 连续 ${RECORD_COUNT} 条记录 + ${FAMILY_CHANGE_COUNT} 次改族：每条/每次只动预期分类目录，回执后 manifest 与磁盘自洽，清空族即删旧族文件`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const before = readStore(dir)
  const beforeManifest = readManifest(dir)
  const expectedTotal = MIGRATED_TOTAL + RECORD_COUNT
  assert.equal(before.experiences.length, MIGRATED_TOTAL, `③ 前置条数不对：${before.experiences.length}`)
  const typeIdByName = new Map(beforeManifest.types.map((type) => [String(type.name), String(type.id)]))
  const typeNameById = new Map(beforeManifest.types.map((type) => [String(type.id), String(type.name)]))
  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const usageBefore = readUsage(dir, 50000).length
  let baseline = session.typeSnapshots
  assert.ok(baseline !== null, '前置：① 没有留下分类快照')

  // 20 条连续记录：真实 12 分类轮转两轮，族名带空格/斜杠/emoji/中文。
  const receipts = []
  for (let i = 0; i < RECORD_COUNT; i += 1) {
    const type = beforeManifest.types[i % beforeManifest.types.length]
    const typeId = String(type.id)
    const typeName = String(type.name)
    const family = RECORD_FAMILIES[i % RECORD_FAMILIES.length]
    const item = {
      typeName,
      typeId,
      family,
      intent: `R10 连记第 ${i + 1} 条：${RECORD_TOPICS[i]}（${typeName}；族 ${family}）`,
      action: `R10落盘动作${i}`,
    }
    let out
    try {
      out = record.execute({
        intent: item.intent,
        action: item.action,
        outcome: 'success',
        typeName,
        context: ['代码', '校验'],
        family,
      }, EXEC)
    } catch (error) {
      assert.fail(`engram_record 崩溃（第 ${i + 1} 条「${item.intent.slice(0, 40)}」）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `engram_record 没返回回执（第 ${i + 1} 条）`)
    assert.equal(out.action, 'added', `全新意图应新增（第 ${i + 1} 条）：${out.action}`)
    assert.equal(String(out.typeName), typeName, `记录落到别的分类（第 ${i + 1} 条）：${out.typeName}`)
    assert.ok(typeof out.id === 'string' && out.id !== '', `回执缺 id（第 ${i + 1} 条）`)
    receipts.push({ id: String(out.id), ...item })

    const current = readStore(dir)
    const row = current.experiences.find((candidate) => String(candidate.id) === String(out.id))
    assert.ok(row !== undefined, `读回缺少刚记录的 id：${out.id}`)
    assert.equal(String(row.typeId), typeId, `新记录 typeId 落错：${row.typeId} ≠ ${typeId}（第 ${i + 1} 条）`)
    assert.equal(familyOf(row), family, `新记录族键落错：${familyOf(row)} ≠ ${family}（第 ${i + 1} 条）`)
    const rel = familyRelPath(typeId, family)
    assert.ok(fs.existsSync(path.join(dir, rel)), `族文件不存在：${rel}（第 ${i + 1} 条）`)
    assert.ok(readRows(path.join(dir, rel)).some((diskRow) => String(diskRow.id) === String(out.id)), `族文件里没有新记录：${rel}`)
    assertTypeDirMatchesManifest(dir, readManifest(dir), typeId, rowsOfType(current, typeId), `③ 第 ${i + 1} 条（${typeName}）`)
    assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, `③ 第 ${i + 1} 条记录后 manifest 与磁盘不一致`)
    assert.equal(readManifestFile(dir).duplicates, undefined, `③ 第 ${i + 1} 条不应登记重复 id`)

    const now = snapshotTypeDirs(dir, readManifest(dir))
    const changed = changedTypeDirs(baseline, now)
    assert.deepEqual(changed, [typeId], `③ 第 ${i + 1} 条（${typeName}）写到了别的分类：${changed.join(', ')}；只应动 ${typeId}`)
    baseline = now
  }
  assert.equal(new Set(receipts.map((item) => item.id)).size, RECORD_COUNT, `${RECORD_COUNT} 条记录拿到了重复 id`)
  const afterRecords = readStore(dir)
  const afterManifest = readManifest(dir)
  assert.equal(afterRecords.experiences.length, expectedTotal, `${RECORD_COUNT} 条后应为 ${expectedTotal} 条，实际 ${afterRecords.experiences.length}`)
  const expectedNewBuckets = new Set(receipts.map((item) => `${item.typeId}\u0000${item.family}`))
  assert.equal(
    afterManifest.buckets.length,
    MIGRATED_BUCKETS + expectedNewBuckets.size,
    `${RECORD_COUNT} 条后分桶数应增加 ${expectedNewBuckets.size}，实际 ${afterManifest.buckets.length - MIGRATED_BUCKETS}`,
  )
  assertRowsUnchangedById(afterRecords, before, `③ ${RECORD_COUNT} 条记录改写了旧行`, new Set(receipts.map((item) => item.id)))
  assert.equal(readUsage(dir, 50000).length - usageBefore, RECORD_COUNT, `${RECORD_COUNT} 条记录应追加 ${RECORD_COUNT} 行 usage`)
  assert.equal(shardsMismatch(dir, afterManifest), false, `③ ${RECORD_COUNT} 条记录后 manifest 与磁盘不一致`)
  assertStatsMatchRows(afterManifest, afterRecords, `③ ${RECORD_COUNT} 条后`)
  for (const type of afterManifest.types) assertTypeDirMatchesManifest(dir, afterManifest, String(type.id), rowsOfType(afterRecords, String(type.id)), `③ ${RECORD_COUNT} 条后`)
  assertDiskMatchesStore(dir, afterRecords, `③ ${RECORD_COUNT} 条后`)
  session.records = receipts
  session.receipts = receipts.map((item) => item.id)

  /* ---- 5 次改族：选行全部基于真实库迁移出来的行（排除本轮 20 条新记录），确定性可复现。 ---- */
  const receiptIdSet = new Set(receipts.map((item) => item.id))
  const byTypeFamily = new Map()
  for (const row of afterRecords.experiences) {
    if (receiptIdSet.has(String(row.id))) continue // 不改本轮新记录：④ 要逐条核对它们仍在原族
    if (row.deleted_at || row.superseded_by || row.retired_at) continue
    if (String(row.intent || '').trim() === '') continue
    const key = `${String(row.typeId)}\u0000${familyOf(row)}`
    if (!byTypeFamily.has(key)) byTypeFamily.set(key, [])
    byTypeFamily.get(key).push(row)
  }
  const groupOf = (typeId, family) => byTypeFamily.get(`${String(typeId)}\u0000${family}`) || []
  const familiesOfType = (typeId) => {
    const set = new Map()
    for (const [key, rows] of byTypeFamily) {
      const [rowTypeId, family] = key.split('\u0000')
      if (rowTypeId !== String(typeId)) continue
      set.set(family, rows)
    }
    return set
  }
  // (1) 找一个「族里只有一行」的真实行做清空族；优先非「未分族」。
  let clearCase = null
  for (const type of afterManifest.types) {
    for (const [family, rows] of familiesOfType(type.id)) {
      if (family === '未分族' || rows.length !== 1) continue
      clearCase = { typeId: String(type.id), typeName: String(type.name), family, row: rows[0] }
      break
    }
    if (clearCase !== null) break
  }
  assert.ok(clearCase !== null, '③ 找不到「族里只有一行」的真实行，无法构造清空族')

  // (2) 并入既有族：同分类里另一个 ≥2 行的族（挑「校验」优先），从另一族搬一行进去。
  const sameTypeEntries = [...familiesOfType(clearCase.typeId).entries()].filter(([family]) => family !== clearCase.family)
  assert.ok(sameTypeEntries.length >= 2, '③ 同分类的族太少，无法构造并入既有族 + 搬到全新族')
  const mergeTargetFamily = (sameTypeEntries.find(([family, rows]) => family === '校验' && rows.length >= 2)
    || sameTypeEntries.find(([, rows]) => rows.length >= 2) || sameTypeEntries[0])[0]
  const mergeSource = sameTypeEntries.find(([family, rows]) => family !== mergeTargetFamily && rows.length >= 2)
    || sameTypeEntries.find(([family, rows]) => family !== mergeTargetFamily && rows.some((row) => row.id !== clearCase.row.id))
  assert.ok(mergeSource !== undefined, '③ 找不到可并入既有族的来源族')
  const mergeRow = mergeSource[1].find((row) => row.id !== clearCase.row.id)
  assert.ok(mergeRow !== undefined, '③ 找不到可并入既有族的行')

  // (3) 全新族：同一分类里第三个族的行。
  const newSource = sameTypeEntries.find(([family, rows]) => family !== mergeSource[0] && rows.length >= 2
    && rows.some((row) => row.id !== clearCase.row.id && row.id !== mergeRow.id))
    || sameTypeEntries.find(([family, rows]) => family !== mergeSource[0]
      && rows.some((row) => row.id !== clearCase.row.id && row.id !== mergeRow.id))
  assert.ok(newSource !== undefined, '③ 同分类没有第三个族可用于搬到全新族')
  const newFamilyRow = newSource[1].find((row) => row.id !== clearCase.row.id && row.id !== mergeRow.id)
  assert.ok(newFamilyRow !== undefined, '③ 找不到可搬到全新族的行')

  // (4) 跨分类改挂：另找一个「族里只有一行」的真实行（不同分类），搬到另一个分类的全新族。
  let crossCase = null
  for (const type of afterManifest.types) {
    if (String(type.id) === clearCase.typeId) continue
    for (const [family, rows] of familiesOfType(type.id)) {
      if (rows.length !== 1) continue
      const targetType = afterManifest.types.find((candidate) => String(candidate.id) !== String(type.id) && String(candidate.id) !== 'ty_other')
      if (targetType === undefined) continue
      crossCase = {
        typeId: String(type.id),
        typeName: String(type.name),
        family,
        row: rows[0],
        targetTypeId: String(targetType.id),
        targetTypeName: String(targetType.name),
      }
      break
    }
    if (crossCase !== null) break
  }
  assert.ok(crossCase !== null, '③ 找不到可跨分类改挂的「单行族」真实行')

  // (5) 用同一分类的另一行重建 (1) 清空掉的族名。
  const usedIds = new Set([String(clearCase.row.id), String(mergeRow.id), String(newFamilyRow.id)])
  const recreatePool = sameTypeEntries.flatMap(([family, rows]) => rows
    .filter((row) => !usedIds.has(String(row.id)))
    .map((row) => ({ family, row })))
  assert.ok(recreatePool.length > 0, '③ 找不到可用于重建被清空族名的行')
  const recreatePick = recreatePool.find((item) => groupOf(clearCase.typeId, item.family).length >= 2) || recreatePool[0]
  const recreateRow = recreatePick.row
  assert.ok(recreateRow !== undefined, '③ 找不到可用于重建被清空族名的行')

  const familyChanges = [
    {
      label: `清空族：${clearCase.typeName}「${clearCase.family}」最后一行搬进全新族`,
      row: clearCase.row,
      typeName: clearCase.typeName,
      targetTypeName: clearCase.typeName,
      targetFamily: 'R10清空后新族',
      lastOfFamily: true,
      expectedChangedTypes: [clearCase.typeId],
    },
    {
      label: `并入既有族：${clearCase.typeName}「${mergeSource[0]}」一行并入「${mergeTargetFamily}」`,
      row: mergeRow,
      typeName: clearCase.typeName,
      targetTypeName: clearCase.typeName,
      targetFamily: mergeTargetFamily,
      lastOfFamily: mergeSource[1].length === 1,
      expectedChangedTypes: [clearCase.typeId],
    },
    {
      label: `搬到全新族：${clearCase.typeName}「${familyOf(newFamilyRow)}」一行搬到「R10全新族」`,
      row: newFamilyRow,
      typeName: clearCase.typeName,
      targetTypeName: clearCase.typeName,
      targetFamily: 'R10全新族',
      lastOfFamily: groupOf(clearCase.typeId, familyOf(newFamilyRow)).length === 1,
      expectedChangedTypes: [clearCase.typeId],
    },
    {
      label: `跨分类改挂：${crossCase.typeName}「${crossCase.family}」一行搬到「${crossCase.targetTypeName}」新族`,
      row: crossCase.row,
      typeName: crossCase.targetTypeName,
      targetTypeName: crossCase.targetTypeName,
      targetFamily: 'R10跨类族',
      lastOfFamily: true,
      expectedChangedTypes: [crossCase.typeId, crossCase.targetTypeId].sort(),
    },
    {
      label: `重建被清空的族名：${clearCase.typeName} 另一行搬回「${clearCase.family}」`,
      row: recreateRow,
      typeName: clearCase.typeName,
      targetTypeName: clearCase.typeName,
      targetFamily: clearCase.family,
      lastOfFamily: groupOf(clearCase.typeId, familyOf(recreateRow)).length === 1,
      expectedChangedTypes: [clearCase.typeId],
    },
  ]

  const familyChecks = []
  for (const change of familyChanges) {
    const pre = readStore(dir)
    const preManifest = readManifest(dir)
    const row = change.row
    const oldFamily = familyOf(row)
    const oldTypeId = String(row.typeId)
    const oldRel = familyRelPath(oldTypeId, oldFamily)
    assert.ok(fs.existsSync(path.join(dir, oldRel)), `③ ${change.label}：改族前旧族文件不存在：${oldRel}`)
    const oldRowsOnDisk = readRows(path.join(dir, oldRel))
    const oldFamilyOnDisk = oldRowsOnDisk.filter((item) => familyOf(item) === oldFamily)
    const lastOfFamily = oldFamilyOnDisk.length === 1
    const hitsBefore = Number(row.hits || 1)
    const totalBefore = pre.experiences.length
    const baselineBefore = snapshotTypeDirs(dir, preManifest)

    let out
    try {
      out = record.execute({
        intent: row.intent,
        action: row.action,
        outcome: row.outcome,
        typeName: change.typeName,
        family: change.targetFamily,
      }, EXEC)
    } catch (error) {
      assert.fail(`③ ${change.label}：engram_record 改族崩溃：${error && error.stack}`)
    }
    assert.equal(out.action, 'updated', `③ ${change.label}：同做法重记应就地更新，实际 ${out.action}`)
    assert.equal(String(out.id), String(row.id), `③ ${change.label}：改族后 id 变了`)
    assert.equal(Number(out.hits), hitsBefore + 1, `③ ${change.label}：改族后 hits 应为 ${hitsBefore + 1}，实际 ${out.hits}`)

    // 关键：回执之后、任何读之前看磁盘——写路径必须自洽（否则下一次读会偷偷自愈全量写）。
    const rawAfter = readManifestFile(dir)
    const ghostExists = fs.existsSync(path.join(dir, oldRel))
    const rawMismatch = shardsMismatch(dir, rawAfter)

    const changedStore = readStore(dir)
    const changedManifest = readManifest(dir)
    const changedRow = changedStore.experiences.find((item) => String(item.id) === String(row.id))
    assert.ok(changedRow !== undefined, `③ ${change.label}：改族后读不到目标行`)
    const newTypeId = String(changedRow.typeId)
    const newFamily = familyOf(changedRow)
    assert.equal(newTypeId, String(typeIdByName.get(change.targetTypeName)), `③ ${change.label}：改族后分类应为「${change.targetTypeName}」`)
    assert.equal(newFamily, change.targetFamily, `③ ${change.label}：改族后族键应为「${change.targetFamily}」，实际「${newFamily}」`)
    assert.equal(changedStore.experiences.length, totalBefore, `③ ${change.label}：改族不应改变总条数`)
    assert.equal(rawMismatch, false, `③ ${change.label}：回执后 manifest 与磁盘不一致（下一次读会自愈全量写）`)
    assert.equal(shardsMismatch(dir, changedManifest), false, `③ ${change.label}：读后 manifest 与磁盘仍不一致`)
    assert.equal(readManifestFile(dir).duplicates, undefined, `③ ${change.label}：改族不应登记重复 id`)

    const targetRel = familyRelPath(newTypeId, change.targetFamily)
    assert.ok(fs.existsSync(path.join(dir, targetRel)), `③ ${change.label}：目标族文件不存在：${targetRel}`)
    assert.ok(readRows(path.join(dir, targetRel)).some((item) => String(item.id) === String(row.id)), `③ ${change.label}：目标族文件里没有改过去的行`)
    if (lastOfFamily && oldTypeId === newTypeId) {
      assert.equal(ghostExists, false, `③ ${change.label}：旧族最后一行搬走，旧族文件必须已删：${oldRel}`)
    }
    if (lastOfFamily && oldTypeId !== newTypeId) {
      assert.equal(ghostExists, false, `③ ${change.label}：跨分类搬走最后一行，旧族文件必须已删：${oldRel}`)
    }
    if (!lastOfFamily) {
      const leftOnDisk = readRows(path.join(dir, oldRel))
      assert.equal(leftOnDisk.length, oldFamilyOnDisk.length - 1, `③ ${change.label}：旧族应剩 ${oldFamilyOnDisk.length - 1} 行，实际 ${leftOnDisk.length}`)
    }
    // 只动预期的 1~2 个分类目录。
    const nowSnapshots = snapshotTypeDirs(dir, changedManifest)
    const changedTypes = changedTypeDirs(baselineBefore, nowSnapshots)
    assert.deepEqual(changedTypes, change.expectedChangedTypes, `③ ${change.label}：动了预期之外的分类目录：${changedTypes.join(', ')}；只应动 ${change.expectedChangedTypes.join(', ')}`)
    // 目标/旧分类的五重对账，以及全局 stats/磁盘对账。
    for (const typeId of new Set([oldTypeId, newTypeId])) {
      assertTypeDirMatchesManifest(dir, changedManifest, typeId, rowsOfType(changedStore, typeId), `③ ${change.label}`)
    }
    assertStatsMatchRows(changedManifest, changedStore, `③ ${change.label}`)
    assert.equal(shardsMismatch(dir, changedManifest), false, `③ ${change.label} 后 manifest 与磁盘不一致`)

    familyChecks.push({
      label: change.label,
      id: String(row.id),
      oldTypeId,
      newTypeId,
      oldFamily,
      newFamily,
      targetFamily: change.targetFamily,
      lastOfFamily,
      oldRel,
      targetRel,
      ghostExists,
      rawMismatch,
    })
  }

  const afterChanges = readStore(dir)
  const afterChangesManifest = readManifest(dir)
  assert.equal(afterChanges.experiences.length, expectedTotal, `③ 5 次改族后总条数应为 ${expectedTotal}，实际 ${afterChanges.experiences.length}`)
  assert.equal(readUsage(dir, 50000).length - usageBefore, RECORD_COUNT + FAMILY_CHANGE_COUNT, `③ 应追加 ${RECORD_COUNT + FAMILY_CHANGE_COUNT} 行 usage，实际 ${readUsage(dir, 50000).length - usageBefore}`)
  assertRowsUnchangedById(afterChanges, afterRecords, '③ 5 次改族改写了其它行', new Set(familyChecks.map((item) => item.id)))
  assert.equal(shardsMismatch(dir, afterChangesManifest), false, '③ 5 次改族后 manifest 与磁盘不一致')
  for (const type of afterChangesManifest.types) assertTypeDirMatchesManifest(dir, afterChangesManifest, String(type.id), rowsOfType(afterChanges, String(type.id)), '③ 5 次改族后')
  assertStatsMatchRows(afterChangesManifest, afterChanges, '③ 5 次改族后')
  assertDiskMatchesStore(dir, afterChanges, '③ 5 次改族后')

  session.familyChanges = familyChanges.map((change) => ({
    label: change.label,
    id: String(change.row.id),
    targetFamily: change.targetFamily,
    targetTypeName: change.targetTypeName,
    lastOfFamily: change.lastOfFamily,
  }))
  session.familyChecks = familyChecks
  session.typeSnapshots = snapshotTypeDirs(dir, afterChangesManifest)
  assert.equal(session.typeSnapshots.size, MIGRATED_TYPES, '改族后分类快照数不对')

  console.log(`[r10-realuse] ③ 连记 ${RECORD_COUNT} 条：每条只动本轮分类，${expectedNewBuckets.size} 个新族文件`)
  for (const check of familyChecks) {
    console.log(`[r10-realuse] ③ 改族：${check.label}；回执后 ghost=${check.ghostExists} rawMismatch=${check.rawMismatch}；旧族最后一行=${check.lastOfFamily}`)
  }
  console.log(`[r10-realuse] ③ 5 次改族后 ${expectedTotal} 条；12 分类 _index/stats/磁盘一致`)
})

/* ---------------------------------------------------------------- ④ */

test(`④ 删 manifest 原地重建：${MIGRATED_TOTAL + RECORD_COUNT} 条逐条 JSON 全等，分桶/stats 计数/recent/pending/同做法键索引与 12 个分类目录逐字节不变`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const preDeletion = readStore(dir)
  const preManifest = readManifest(dir)
  const expectedTotal = MIGRATED_TOTAL + RECORD_COUNT
  assert.equal(preDeletion.experiences.length, expectedTotal, `④ 前置条数不对：${preDeletion.experiences.length}`)
  const preLibrarySnapshot = copyTreeSnapshot(path.join(dir, 'library'))
  const preTypeSnapshots = snapshotTypeDirs(dir, preManifest)
  const preTaskIndex = canonicalTaskIndex(preManifest)
  const preRecent = recentView(preManifest)
  const prePending = pendingView(preManifest)
  const preFamilyRelById = new Map()
  for (const type of preManifest.types) {
    for (const bucket of preManifest.buckets.filter((item) => String(item.typeId) === String(type.id))) {
      for (const row of readRows(path.join(dir, String(bucket.file)))) preFamilyRelById.set(String(row.id), String(bucket.file))
    }
  }

  fs.rmSync(path.join(dir, 'manifest.json'))
  const rebuilt = readStore(dir)
  const rebuiltManifest = readManifest(dir)
  assert.equal(rebuilt.experiences.length, expectedTotal, `④ 重建后应为 ${expectedTotal} 条，实际 ${rebuilt.experiences.length}`)
  assertRowsEqualById(rebuilt, preDeletion, '④ 删 manifest 后原地重建')
  assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT, '④ 重建后 layout 不是 family')
  assert.equal(rebuiltManifest.schema, FAMILY_SCHEMA, `④ 重建后 schema 不是 ${FAMILY_SCHEMA}`)
  assert.deepEqual(normalizeBuckets(rebuiltManifest), normalizeBuckets(preManifest), '④ 重建后的 buckets 声明与删前不一致')
  assert.deepEqual([...typeNameMap(rebuiltManifest).entries()].sort(), [...typeNameMap(preManifest).entries()].sort(), '④ 重建后的类型 id→名称与删前不一致')
  assert.deepEqual(statsCountView(rebuiltManifest.stats), statsCountView(preManifest.stats), '④ 重建后的 stats 计数口径与删前不一致')
  assert.deepEqual(canonicalTaskIndex(rebuiltManifest), preTaskIndex, '④ 重建后的同做法键索引与删前不一致')
  assert.deepEqual(recentView(rebuiltManifest), preRecent, '④ 重建后的 recent 与删前不一致')
  assert.deepEqual(pendingView(rebuiltManifest), prePending, '④ 重建后的 pending 与删前不一致')
  assert.equal(shardsMismatch(dir, rebuiltManifest), false, '④ 重建后 manifest 与 library/ 不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '④ 重建后不应登记重复 id')
  // 12 个分类目录逐字节不变（重建只写 manifest，不重写族文件/索引内容）。
  const rebuiltSnapshots = snapshotTypeDirs(dir, rebuiltManifest)
  assert.deepEqual(changedTypeDirs(preTypeSnapshots, rebuiltSnapshots), [], '④ 重建改写了分类目录')
  assert.deepEqual(copyTreeSnapshot(path.join(dir, 'library')), preLibrarySnapshot, '④ 重建后 library/ 内容与删前不一致（丢行/改族/多文件/少文件）')
  for (const type of rebuiltManifest.types) {
    assertTypeDirMatchesManifest(dir, rebuiltManifest, String(type.id), rowsOfType(rebuilt, String(type.id)), '④ 删 manifest 重建后')
  }
  assertStatsMatchRows(rebuiltManifest, rebuilt, '④ 删 manifest 重建后')
  assertDiskMatchesStore(dir, rebuilt, '④ 删 manifest 重建后')

  // 20 条新记录 + 5 条改族行在重建后仍按原分类/族落在原文件。
  for (const item of session.records) {
    const row = rebuilt.experiences.find((candidate) => String(candidate.id) === item.id)
    assert.ok(row !== undefined, `④ 重建后缺少刚记录的 id：${item.id}`)
    assert.equal(String(row.typeId), item.typeId, `④ 重建后新记录分类变了：${item.id}`)
    assert.equal(familyOf(row), item.family, `④ 重建后新记录族键变了：${item.id} → ${familyOf(row)}`)
    assert.equal(preFamilyRelById.get(item.id), familyRelPath(item.typeId, item.family), `④ 重建后新记录落到了别的族文件：${item.id}`)
  }
  for (const check of session.familyChecks) {
    const row = rebuilt.experiences.find((candidate) => String(candidate.id) === check.id)
    assert.ok(row !== undefined, `④ 重建后缺少改族行：${check.id}（${check.label}）`)
    assert.equal(String(row.typeId), check.newTypeId, `④ 重建后改族行的分类变了：${check.label}`)
    assert.equal(familyOf(row), check.newFamily, `④ 重建后改族行的族键变了：${check.label} → ${familyOf(row)}`)
    assert.equal(preFamilyRelById.get(check.id), familyRelPath(check.newTypeId, check.newFamily), `④ 重建后改族行落到了别的族文件：${check.label}`)
  }

  // 重建后仍可召回：20 条新意图用默认召回取自己；5 条改族行用 all:true 强制全库检索取证。
  const recall = toolOf(makeToolsFor(dir), 'engram_recall')
  const manifestBeforeRecall = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
  const treeBeforeRecall = snapshotTree(path.join(dir, 'library'))
  const usageBefore = readUsage(dir, 50000).length
  const recalls = []
  for (const item of session.records) {
    // 用 all:true 强制全库检索：这里验的是「重建后行还在且可被召回」，不是路由质量（路由已在 ② 单测）。
    // limit=8 避免弱相关降噪把「候选不足」当成 0 条（判据是“本次写入的行能被取到”，不是弱相关策略）。
    const out = recall.execute({ intent: item.intent, all: true, limit: 8 }, EXEC)
    const ids = (out.candidates || []).map((candidate) => String((candidate.evidence[0] || {}).id || ''))
    recalls.push({ label: `新记录 ${item.id}`, hit: ids.includes(item.id) })
  }
  for (const check of session.familyChecks) {
    const row = rebuilt.experiences.find((candidate) => String(candidate.id) === check.id)
    const out = recall.execute({ intent: String(row.intent), all: true, limit: 8 }, EXEC)
    const ids = (out.candidates || []).map((candidate) => String((candidate.evidence[0] || {}).id || ''))
    recalls.push({ label: `改族行 ${check.id}`, hit: ids.includes(check.id) })
  }
  const missed = recalls.filter((item) => item.hit !== true).map((item) => item.label)
  assert.deepEqual(missed, [], `④ 重建后召回不到本次写入的行：\n- ${missed.join('\n- ')}`)
  assert.equal(readUsage(dir, 50000).length - usageBefore, session.records.length + session.familyChecks.length, '④ 重建后召回应追加与调用次数相等的 usage 行')
  assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBeforeRecall, '④ 重建后的召回改写了 manifest.json')
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), treeBeforeRecall, '④ 重建后的召回改写了 library/')

  console.log(`[r10-realuse] ④ 删 manifest 重建：${expectedTotal} 条逐条 JSON 全等；buckets/${preManifest.buckets.length} 桶、类型 id→名称、stats 计数、recent ${preRecent.length} 条、taskIndex ${Object.keys(preTaskIndex).length} 键全部相等`)
  console.log(`[r10-realuse] ④ 12 个分类目录逐字节不变；重建后 ${recalls.length} 次召回全部命中本次写入的行`)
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
  console.log(`[r10-realuse] ⑤ 真实库 ${realDataAfter.count} 个数据文件 sha256 前后一致；digest=${realDataAfter.digest.slice(0, 16)}…；无 library/，manifest 仍是 schema 2`)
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
