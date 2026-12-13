/**
 * 0.27.0 P0 · R14 · 模拟真实使用（真实库只读复本）
 *
 * 本轮与 R13 的分工：R13 已覆盖「迁移前后逐行一致、12 分类五重对账、200 条意图双进程召回、
 * 20 条连记 + 5 次改族、删 manifest 重建、23 个真实库文件 sha256」。R14 不再重复它的写法，
 * 只走「迁移完成之后，一个真实用户会连续做的事」：
 *
 *   ① 迁移后的 12 个分类逐一快照；旧 buckets 逐字节保留；dry-run 整树零写盘。
 *   ② 200 条真实意图召回（**不 mark**）：只读路径不得写数据/索引/manifest，只追加 usage；
 *      再用 20 条 mark 验证 retrievals 精确增量。子进程先跑 20 条做跨进程结果对拍。
 *   ③ 连续 20 条记录（新分类 / 动作标签推导族 / 未分族 / 无 typeName / 长族 / 斜杠族 /
 *      清洗后同名族 / labels-only / 分步任务 / 预测误差 / artifacts+dimensions）+ 即时自召回；
 *      5 次改族（含真实未分族行、单行长族、斜杠族、共享族留行）；随后**重跑迁移 + dry-run**。
 *   ④ 真实行反馈（helped/hurt/neutral）→ 删 manifest 重建；engram_review stale/verify/retire/revive；
 *      engram_type create/rename/assign/merge（多源合并到新目标）/delete（非空分类）。
 *   ⑤ 另一个进程写一条（跨进程缓存可见）后删 manifest 最终重建：逐行 JSON 全等；族文件字节不变；
 *      被搬空族/合并/删除分类不复活；子进程重读全等。
 *   ⑥ 全程真实库只读：23 个数据文件 sha256 前后一致。
 *
 * 明确不列入判据（R5~R13 已登记限制 / 设计口径，非本轮缺陷）：
 *   - 并发读窗口可能抛错需重试、锁忙降级不校验 hash、_index 双指纹缺失、typeId 含 `/` 的极端目录反查；
 *   - R4-C03 / R3-18 历史边界；事务化后已过时的旧「部分提交」用例；
 *   - 重建后 description/createdAt/source 与 clusters[].description 不保证保留；
 *   - stats.topTokens/topEntities 是预算内可裁剪提示；families 数组顺序（缓存顺序）不参与比较。
 *
 * 纪律：不 commit、不改版本号、不改 kernel/ui/client 源码；真实库只读，所有写入只在 os.tmpdir() 复本。
 *
 * Run: node --test kernel/tests/iter-0270-r14-realuse.test.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createTools } from '../engine.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import { readManifest, readStore, readUsage, scoreOf, visibleExperiences } from '../store.js'
import {
  FAMILY_LAYOUT,
  FAMILY_SCHEMA,
  UNFILED_FAMILY,
  bucketTextOf,
  contentHash,
  familyDirOf,
  familyOf,
  familyRelPath,
  readManifestFile,
  shardsMismatch,
} from '../shard-store.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_DIR = process.env.ENGRAM_REAL_LIB || 'C:/Users/yh/WorkDeepSeek/.exp'
const MIGRATE_TOOL = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')
const SESSION_ID = 'sess-0270-r14-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/r14realuse' } } } }

const REAL_DATA_FILES = 23
const REAL_RECALL_TARGET = 200
const MARK_SAMPLE = 20
const RECORD_COUNT = 20
const FAMILY_CHANGE_COUNT = 5
const RECORD_SHARED_FAMILY = 'R14记录族·共享'
const LONG_FAMILY = 'R14超长族名·'.repeat(8) // 48 个码点，文件侧截 40 + hash
const NEW_RECORD_TYPE = 'R14记录新类'
const NEW_EMPTY_TYPE = 'R14空分类·甲'
const RENAMED_EMPTY_TYPE = 'R14空分类·乙'
const MERGE_SOURCE_A = 'R14待合并·甲'
const MERGE_SOURCE_B = 'R14待合并·乙'
const MERGE_TARGET = 'R14合并目标'

const tmpDirs = new Set()
const session = {
  dir: null,
  migratedTotal: 0,
  migratedTypes: 0,
  realRowsById: new Map(),
  recordIds: [],
  recordFamilies: new Map(),
  familyChecks: [],
  emptiedFiles: new Set(),
  emptyTypeId: '',
  recordTypeId: '',
  mergeSourceIds: [],
  mergeTargetId: '',
  deletedTypeId: '',
  deletedTypeName: '',
  deletedFamilyFiles: [],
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

/** 整棵目录树逐文件 sha256（相对路径 → hash）。 */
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

function treeDigest(dir) {
  const snapshot = snapshotTree(dir)
  return crypto.createHash('sha256').update(Object.entries(snapshot).sort(([left], [right]) => left.localeCompare(right)).map(([name, hash]) => `${name}:${hash}`).join('\n')).digest('hex')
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

/** 每个分类 `_type.json`/`_index.json` 的字节快照。 */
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

/** `_index.json` 的结构化视图（families 按文件名排序；数组顺序不参与比较）。 */
function indexViewOf(dir, typeId) {
  const parsed = readJson(path.join(familyDirOf(dir, typeId), '_index.json'))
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
        hash: String(entry.hash),
      }))
      .sort((left, right) => left.file.localeCompare(right.file)),
  }
}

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
      if (rel === 'sessions' || rel.startsWith(`sessions${path.sep}`)) continue
      if (entry.isDirectory()) {
        if (entry.name.endsWith('.lock') || entry.name.endsWith('.bak') || entry.name.endsWith('.tmp')) out.push(`${posix(rel)}/`)
        else walk(rel)
        continue
      }
      if (/\.(tmp|bak)$/u.test(entry.name)) out.push(posix(rel))
    }
  }
  walk('')
  return out
}

function assertNoLeftovers(dir, label) {
  const leftovers = leftoverWorkFiles(dir)
  assert.deepEqual(leftovers.slice(0, 10), [], `${label}：写盘留下 .tmp/.bak/.lock：${leftovers.slice(0, 10).join(', ')}`)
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

/** 真实库 → os.tmpdir() 只读复本（只复制库数据，不复制 .git/skills/备份/日志/锁）。 */
function copyRealLibrary(tag) {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在或缺 manifest.json：${REAL_DIR}`)
  const dir = newTempDir(`exp0270-r14-${tag}-`)
  for (const name of ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']) {
    const source = path.join(REAL_DIR, name)
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dir, name))
  }
  fs.cpSync(path.join(REAL_DIR, 'buckets'), path.join(dir, 'buckets'), { recursive: true })
  assert.ok(!path.resolve(dir).startsWith(`${path.resolve(REAL_DIR)}${path.sep}`), `复本落在真实库里面了：${dir}`)
  return dir
}

function runMigrate(dir, extra = []) {
  return spawnSync(process.execPath, [MIGRATE_TOOL, '--data-dir', dir, ...extra], {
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
    cwd: 'C:/work/r14realuse',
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

function typeView(manifest) {
  return manifest.types
    .map((type) => ({ id: String(type.id), name: String(type.name) }))
    .sort((left, right) => left.id.localeCompare(right.id))
}

/** 扫描 library/ 下所有分类族文件里的行（不信任 manifest）。 */
function scanLibraryRows(dir) {
  const out = []
  const root = path.join(dir, 'library')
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

/**
 * 一个分类目录的完整对账：`_index` ↔ manifest.bucket ↔ 磁盘文件（count/bytes/hash）↔ 文件行 ↔
 * 读库行；磁盘族文件集合必须等于「该分类行的族键按 familyRelPath 推导」的集合。
 */
function assertTypeSnapshot(dir, manifest, store, typeId, label) {
  const type = manifest.types.find((candidate) => String(candidate.id) === String(typeId))
  assert.ok(type !== undefined, `${label}：manifest 里没有分类 ${typeId}`)
  const typeDir = familyDirOf(dir, typeId)
  assert.ok(fs.existsSync(typeDir), `${label}：分类目录不存在 ${typeId}`)
  const indexFile = path.join(typeDir, '_index.json')
  assert.ok(fs.existsSync(indexFile), `${label}：分类缺 _index.json ${typeId}`)
  const index = readJson(indexFile)
  const rows = rowsOfType(store, typeId)
  assert.equal(String(index.typeId), String(typeId), `${label}：_index.typeId 不一致`)
  assert.equal(Number(index.total), rows.length, `${label}：${typeId} _index.total=${index.total}，行数=${rows.length}`)
  assert.equal(Number(index.unfiled), rows.filter((row) => familyOf(row) === UNFILED_FAMILY).length, `${label}：${typeId} _index.unfiled 与行不一致`)
  const entries = Array.isArray(index.families) ? index.families : []
  assert.equal(entries.reduce((sum, entry) => sum + (Number(entry.count) || 0), 0), Number(index.total), `${label}：${typeId} _index.total ≠ Σcount`)
  if (rows.length > 0) assert.notEqual(index.created, true, `${label}：${typeId} 非空分类仍带 created:true`)
  const buckets = manifest.buckets.filter((bucket) => String(bucket.typeId) === String(typeId))
  assert.equal(entries.length, buckets.length, `${label}：${typeId} _index.families 与 manifest 分桶数不一致`)
  const indexByBase = new Map(entries.map((entry) => [path.basename(String(entry.file || '')), entry]))
  const diskNames = fs.readdirSync(typeDir).filter((name) => name.toLowerCase().endsWith('.jsonl')).sort()
  const expectedNames = [...new Set(rows.map((row) => path.basename(familyRelPath(typeId, familyOf(row)))))].sort()
  assert.deepEqual(diskNames, expectedNames, `${label}：${typeId} 磁盘族文件与「行的族键推导」不一致`)
  assert.deepEqual([...indexByBase.keys()].sort(), diskNames, `${label}：${typeId} 磁盘族文件与 _index 声明不一致`)
  const diskIds = new Set()
  for (const bucket of buckets) {
    const rel = String(bucket.file || '')
    const base = path.basename(rel)
    const entry = indexByBase.get(base)
    assert.ok(entry !== undefined, `${label}：${typeId} _index 缺 ${rel}`)
    assert.equal(String(entry.family), String(bucket.family), `${label}：${typeId}/${base} family 不一致`)
    assert.equal(Number(entry.count), Number(bucket.count), `${label}：${typeId}/${base} count 不一致`)
    assert.equal(Number(entry.bytes), Number(bucket.bytes), `${label}：${typeId}/${base} bytes 不一致`)
    assert.equal(String(entry.hash), String(bucket.hash), `${label}：${typeId}/${base} hash 不一致`)
    assert.equal(posix(path.dirname(rel)), `library/${path.basename(typeDir)}`, `${label}：${rel} 不在分类目录`)
    const file = path.join(dir, rel)
    assert.ok(fs.existsSync(file), `${label}：族文件不存在 ${rel}`)
    const diskRows = readRows(file)
    assert.equal(diskRows.length, Number(entry.count), `${label}：${rel} 行数与 _index 不一致`)
    const text = bucketTextOf(diskRows)
    assert.equal(Buffer.byteLength(text, 'utf8'), Number(entry.bytes), `${label}：${rel} bytes 不一致`)
    assert.equal(contentHash(text), String(entry.hash), `${label}：${rel} 内容 hash 不一致`)
    for (const row of diskRows) {
      diskIds.add(String(row.id))
      assert.equal(String(row.typeId || 'ty_other'), String(typeId), `${label}：${rel} 混进别的分类行 ${row.id}`)
      assert.equal(familyOf(row), String(entry.family), `${label}：${rel} 行族键与声明不一致 ${row.id}`)
    }
  }
  const storeIds = new Set(rows.map((row) => String(row.id)))
  assert.deepEqual([...storeIds].filter((id) => !diskIds.has(id)).slice(0, 10), [], `${label}：${typeId} 读库行没落盘`)
  assert.deepEqual([...diskIds].filter((id) => !storeIds.has(id)).slice(0, 10), [], `${label}：${typeId} 磁盘行不在读库`)
  const typeMeta = readJson(path.join(typeDir, '_type.json'))
  assert.equal(String(typeMeta.typeId), String(typeId), `${label}：${typeId} _type.json typeId 不一致`)
  assert.equal(String(typeMeta.name), String(type.name), `${label}：${typeId} _type.json 名字不一致`)
  return { index, rows }
}

/** 磁盘 ↔ 读库全局对账：id 唯一、每行恰好落一个族文件、每个分类逐一快照。 */
function assertDiskMatchesStore(dir, manifest, store, label) {
  const scanned = scanLibraryRows(dir)
  assert.equal(scanned.length, store.experiences.length, `${label}：磁盘 ${scanned.length} 行，读库 ${store.experiences.length} 行`)
  const byId = new Map()
  for (const { rel, row } of scanned) {
    const id = String(row.id)
    if (!byId.has(id)) byId.set(id, [])
    byId.get(id).push(rel)
  }
  const duplicated = [...byId.entries()].filter(([, files]) => files.length > 1)
  assert.deepEqual(duplicated.slice(0, 10).map(([id, files]) => `${id}→${files.join(',')}`), [], `${label}：同一 id 出现在多个族文件`)
  const storeIds = new Set(store.experiences.map((row) => String(row.id)))
  assert.deepEqual([...storeIds].filter((id) => !byId.has(id)).slice(0, 10), [], `${label}：读库有但磁盘没有`)
  assert.deepEqual([...byId.keys()].filter((id) => !storeIds.has(id)).slice(0, 10), [], `${label}：磁盘有但读库没有`)
  const manifestByRel = new Map(manifest.buckets.map((bucket) => [String(bucket.file), bucket]))
  const declaredDirOfType = new Map(manifest.types.map((type) => [String(type.id), path.basename(familyDirOf(dir, String(type.id)))]))
  for (const { rel, row } of scanned) {
    const bucket = manifestByRel.get(rel)
    assert.ok(bucket !== undefined, `${label}：磁盘族文件不在 manifest：${rel}`)
    const typeId = String(row.typeId || 'ty_other')
    assert.equal(typeId, String(bucket.typeId), `${label}：${rel} 行 typeId 与 manifest 不一致`)
    assert.equal(familyOf(row), String(bucket.family), `${label}：${rel} 行族键与 manifest 不一致`)
    assert.equal(path.basename(path.dirname(rel)), declaredDirOfType.get(typeId), `${label}：${rel} 目录不是该分类目录`)
  }
  for (const type of manifest.types) assertTypeSnapshot(dir, manifest, store, String(type.id), label)
}

/** stats 计数 + 任务数与行重算一致（visible 行、taskId 去重）。 */
function assertStatsMatchRows(manifest, store, label) {
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const rows = rowsOfType(store, typeId)
    const visible = rows.filter((row) => row && !row.deleted_at && !row.superseded_by && !row.retired_at)
    const tasks = new Set(visible.map((row) => String(row.taskId || row.id || ''))).size
    const entry = manifest.stats && manifest.stats.byType ? manifest.stats.byType[typeId] : undefined
    if (rows.length === 0) continue
    assert.ok(entry !== undefined, `${label}：${typeId} 缺 stats.byType`)
    assert.equal(Number(entry.count), rows.length, `${label}：${typeId} stats.count 不一致`)
    assert.equal(Number(entry.visible), visible.length, `${label}：${typeId} stats.visible 不一致`)
    assert.equal(Number(manifest.stats.tasksByType[typeId] || 0), tasks, `${label}：${typeId} tasksByType 不一致`)
  }
}

/** `engram_type list` 走只读 manifest 的目录路径，count 必须等于 stats.tasksByType。 */
function assertTypeListCounts(dir, manifest, label) {
  const list = toolOf(makeToolsFor(dir), 'engram_type').execute({ action: 'list' }, EXEC)
  assert.ok(Array.isArray(list.types), `${label}：engram_type list 没有 types`)
  const expected = new Map(manifest.types.map((type) => [String(type.id), Number((manifest.stats && manifest.stats.tasksByType && manifest.stats.tasksByType[type.id]) || 0)]))
  for (const item of list.types) {
    assert.equal(Number(item.count), expected.get(String(item.id)) ?? 0, `${label}：engram_type list 的 ${item.name} count 与 stats.tasksByType 不一致`)
  }
}

function assertCacheFresh(dir, label) {
  const uncached = readStore(dir)
  const cached = readStore(dir, { cache: true })
  assert.deepEqual(
    cached.experiences.map((row) => JSON.stringify(row)),
    uncached.experiences.map((row) => JSON.stringify(row)),
    `${label}：readStore({cache:true}) 与无缓存读的行不一致（缓存未失效）`,
  )
  assert.deepEqual(typeView({ types: cached.types }), typeView({ types: uncached.types }), `${label}：缓存读的类型不一致`)
}

/** 全套对账：行/磁盘/manifest/_index/_type/stats/缓存。 */
function assertAllConsistent(dir, label) {
  const store = readStore(dir)
  const manifest = readManifest(dir)
  assert.equal(manifest.layout, FAMILY_LAYOUT, `${label}：layout 不是 family`)
  assert.equal(manifest.schema, FAMILY_SCHEMA, `${label}：schema 不是 ${FAMILY_SCHEMA}`)
  assertDiskMatchesStore(dir, manifest, store, label)
  assertStatsMatchRows(manifest, store, label)
  assertTypeListCounts(dir, manifest, label)
  assertCacheFresh(dir, label)
  assertNoLeftovers(dir, label)
  assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, `${label}：manifest 与磁盘不一致`)
  assert.equal(readManifestFile(dir).duplicates, undefined, `${label}：不应登记重复 id`)
  return { store, manifest }
}

function assertRowsEqualById(actualStore, expectedStore, label) {
  const expectedById = new Map(expectedStore.experiences.map((row) => [String(row.id), JSON.stringify(row)]))
  const problems = []
  if (expectedById.size !== actualStore.experiences.length) problems.push(`条数不一致：期望 ${expectedById.size}，实际 ${actualStore.experiences.length}`)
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

function changedFieldNames(before, after) {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})])
  const out = []
  for (const key of keys) if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) out.push(key)
  return out.sort()
}

/* ---------------------------------------------------------------- 子进程助手 */

/**
 * 跑一个**全新 Node 进程**：
 *   mode=recall：按给定 intents/limits 召回（不 mark），返回每条候选的 evidence[].id；
 *   mode=read：返回 readStore 的 experiences 与 manifest 的 types/buckets 摘要；
 *   mode=record：写一条记录，返回 id/action。
 */
function runChild(dir, mode, payload = {}) {
  const helperDir = newTempDir('exp0270-r14-child-')
  const helper = path.join(helperDir, 'child.mjs')
  const engineUrl = pathToFileURL(path.join(ROOT, 'kernel', 'engine.js')).href
  const settingsUrl = pathToFileURL(path.join(ROOT, 'kernel', 'settings.js')).href
  const storeUrl = pathToFileURL(path.join(ROOT, 'kernel', 'store.js')).href
  const script = `
import { createTools } from ${JSON.stringify(engineUrl)}
import { ENGINE_CONFIG_DEFAULTS } from ${JSON.stringify(settingsUrl)}
import { readManifest, readStore } from ${JSON.stringify(storeUrl)}
const dir = ${JSON.stringify(dir)}
if (${JSON.stringify(mode)} === 'read') {
  const store = readStore(dir)
  const manifest = readManifest(dir)
  process.stdout.write(JSON.stringify({
    experiences: store.experiences,
    types: manifest.types.map((type) => ({ id: String(type.id), name: String(type.name) })),
    buckets: manifest.buckets.map((bucket) => ({ file: String(bucket.file), typeId: String(bucket.typeId), family: String(bucket.family), count: Number(bucket.count), hash: String(bucket.hash) })),
  }))
} else if (${JSON.stringify(mode)} === 'record') {
  const tools = createTools({ ...ENGINE_CONFIG_DEFAULTS, dataDir: dir, sessionsRoot: dir + '/sessions', cwd: 'C:/work/r14realuse', autoBind: false }, (definition) => definition)
  const record = tools.find((tool) => tool.name === 'engram_record')
  const out = record.execute(${JSON.stringify(payload.args)}, { agent: { id: 'sess-0270-r14-child-record' } })
  process.stdout.write(JSON.stringify({ id: out.id, action: out.action }))
} else {
  const intents = ${JSON.stringify(payload.intents || [])}
  const limits = ${JSON.stringify(payload.limits || [])}
  const tools = createTools({ ...ENGINE_CONFIG_DEFAULTS, dataDir: dir, sessionsRoot: dir + '/sessions', cwd: 'C:/work/r14realuse', autoBind: false }, (definition) => definition)
  const recall = tools.find((tool) => tool.name === 'engram_recall')
  const results = []
  for (let i = 0; i < intents.length; i += 1) {
    const out = recall.execute({ intent: intents[i], limit: limits[i] }, { agent: { id: 'sess-0270-r14-child' } })
    results.push((out.candidates || []).map((candidate) => {
      const evidence = candidate && Array.isArray(candidate.evidence) ? candidate.evidence : []
      return evidence.map((item) => (item && typeof item.id === 'string' ? item.id : null)).filter(Boolean)
    }))
  }
  process.stdout.write(JSON.stringify(results))
}
`
  fs.writeFileSync(helper, script)
  const child = spawnSync(process.execPath, [helper, mode], {
    encoding: 'utf8',
    cwd: ROOT,
    timeout: 600000,
    maxBuffer: 64 * 1024 * 1024,
  })
  assert.equal(child.status, 0, `子进程 ${mode} 失败：status=${child.status}\nstderr:\n${String(child.stderr || '').slice(0, 2000)}`)
  try {
    return JSON.parse(child.stdout)
  } catch (error) {
    assert.fail(`子进程 ${mode} 输出不是 JSON：${String(child.stdout || '').slice(0, 500)}`)
  }
}

/* ---------------------------------------------------------------- 前置 */

before(() => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, `前置：真实库应还没迁移（不该有 library/）：${REAL_DIR}`)
  const realManifest = readJson(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(Number(realManifest.schema), 2, `前置：真实库 schema 应为 2，实际 ${realManifest.schema}`)
  assert.equal(realManifest.layout, undefined, `前置：真实库不应有 layout，实际 ${realManifest.layout}`)
  realDataBefore = snapshotRealData()
  assert.equal(realDataBefore.count, REAL_DATA_FILES, `前置：真实库数据文件应为 ${REAL_DATA_FILES} 个，实际 ${realDataBefore.count}`)
  console.log(`[r14-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r14-realuse] 真实库数据文件 ${realDataBefore.count} 个，digest=${realDataBefore.digest.slice(0, 16)}…`)
})

/* ---------------------------------------------------------------- ① */

test('① 迁移后 12 分类逐一快照：索引/磁盘/manifest/stats 一致，旧 buckets 逐字节保留，dry-run 整树零写盘', { timeout: 900000 }, () => {
  const dir = copyRealLibrary('catalog')
  const beforeStore = readStore(dir)
  const beforeRows = beforeStore.experiences.length
  assert.ok(beforeRows > 0, '迁移前真实库为空')
  const legacyNames = fs.readdirSync(path.join(dir, 'buckets')).filter((name) => name.endsWith('.jsonl')).sort()
  const legacyHashes = new Map(legacyNames.map((name) => [name, sha256File(path.join(dir, 'buckets', name))]))

  const result = runMigrate(dir)
  assert.equal(result.status, 0, `迁移退出码 ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.match(result.stdout, /一致性校验通过（0 差异）/, `迁移一致性校验没通过：\n${result.stdout}\n${result.stderr}`)

  const store = readStore(dir)
  const manifest = readManifest(dir)
  assert.equal(store.experiences.length, beforeRows, `迁移后条数变了：${beforeRows} → ${store.experiences.length}`)
  assert.equal(manifest.layout, FAMILY_LAYOUT, `迁移后 layout 应为 family，实际 ${manifest.layout}`)
  assert.equal(manifest.schema, FAMILY_SCHEMA, `迁移后 schema 应为 ${FAMILY_SCHEMA}，实际 ${manifest.schema}`)
  assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, '迁移后 manifest 与 library/ 不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '迁移后不应登记重复 id')

  // 迁移语义：id 集合不变、除 family 外逐字段相等。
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
  assert.deepEqual(strippedProblems.slice(0, 10), [], `迁移改动了 family 以外的字段：\n- ${strippedProblems.slice(0, 10).join('\n- ')}`)

  // 12 分类逐一独立快照。
  assert.equal(manifest.types.length, 12, `真实库应有 12 个分类，实际 ${manifest.types.length}`)
  const summary = []
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const rows = rowsOfType(store, typeId)
    assert.ok(rows.length > 0, `迁移后分类 ${typeId}（${type.name}）应非空（真实库 12 类都有行）`)
    const { index } = assertTypeSnapshot(dir, manifest, store, typeId, '① 迁移后')
    summary.push(`${type.name}:${rows.length}行/${index.families.length}族`)
  }
  assertStatsMatchRows(manifest, store, '① 迁移后')
  assertDiskMatchesStore(dir, manifest, store, '① 迁移后')
  assertTypeListCounts(dir, manifest, '① 迁移后')
  assertCacheFresh(dir, '① 迁移后')
  assertNoLeftovers(dir, '① 迁移后')

  // 迁移必须保留旧 buckets（回退证据）：文件集合和字节都不变。
  const legacyAfter = fs.readdirSync(path.join(dir, 'buckets')).filter((name) => name.endsWith('.jsonl')).sort()
  assert.deepEqual(legacyAfter, legacyNames, '① 迁移删除了旧 buckets 文件（回退证据丢失）')
  for (const name of legacyNames) assert.equal(sha256File(path.join(dir, 'buckets', name)), legacyHashes.get(name), `① 迁移改写了旧桶 ${name}`)

  // dry-run：整树逐字节不变（迁移后第一次）。
  const treeBeforeDry = treeDigest(dir)
  const dry = runMigrate(dir, ['--dry-run'])
  assert.equal(dry.status, 0, `dry-run 退出码 ${dry.status}：${dry.stderr}`)
  assert.equal(treeDigest(dir), treeBeforeDry, '① --dry-run 改动了库（读路径自愈写盘）')

  session.dir = dir
  session.migratedTotal = store.experiences.length
  session.migratedTypes = manifest.types.length
  session.legacyNames = legacyNames
  session.legacyHashes = legacyHashes
  for (const row of beforeStore.experiences) session.realRowsById.set(String(row.id), row)
  console.log(`[r14-realuse] ① 迁移后 ${store.experiences.length} 条 / ${manifest.buckets.length} 族 / ${manifest.types.length} 分类；12 分类快照：${summary.join('；')}`)
  console.log(`[r14-realuse] ① 旧 buckets ${legacyNames.length} 个逐字节保留；dry-run 整树不变`)
})

/* ---------------------------------------------------------------- ② */

test(`② ${REAL_RECALL_TARGET} 条真实召回不 mark：只追加 usage、不改数据/索引/manifest；${MARK_SAMPLE} 条 mark 的 retrievals 精确`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const store = readStore(dir)
  const manifest = readManifest(dir)
  const visible = visibleExperiences(store).filter((row) => row.verdict !== 'skipped' && String(row.intent || '').trim() !== '')
  assert.ok(visible.length >= REAL_RECALL_TARGET, `真实可见意图不足 ${REAL_RECALL_TARGET} 条：${visible.length}`)
  const sample = visible.slice(0, REAL_RECALL_TARGET)
  const intents = sample.map((row) => String(row.intent))
  const limits = sample.map((row, index) => [1, 2, 3, 5, 8][index % 5])
  const visibleIds = new Set(visible.map((row) => String(row.id)))

  /* ---- 子进程先跑前 20 条（不 mark），与当前进程结果对拍 ---- */
  const childResults = runChild(dir, 'recall', { intents: intents.slice(0, MARK_SAMPLE), limits: limits.slice(0, MARK_SAMPLE) })
  assert.equal(childResults.length, MARK_SAMPLE, `子进程返回 ${childResults.length} 条结果`)

  /* ---- 200 条只读召回 ---- */
  const usageBefore = readUsage(dir, 50000).length
  const manifestHashBefore = sha256File(path.join(dir, 'manifest.json'))
  const dataBefore = snapshotFamilyData(dir, manifest)
  const metaBefore = snapshotTypeMeta(dir, manifest)
  const retrievalsBefore = new Map(store.experiences.map((row) => [String(row.id), Number(row.retrievals) || 0]))
  const recall = toolOf(makeToolsFor(dir), 'engram_recall')
  const localResults = []
  const emptyCalls = []
  for (let i = 0; i < REAL_RECALL_TARGET; i += 1) {
    let out
    try {
      out = recall.execute({ intent: intents[i], limit: limits[i] }, EXEC)
    } catch (error) {
      assert.fail(`第 ${i + 1} 条召回崩溃：「${intents[i].slice(0, 50)}」：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `第 ${i + 1} 条召回没有返回对象`)
    assert.ok(Array.isArray(out.candidates), `第 ${i + 1} 条召回 candidates 不是数组`)
    assert.ok(out.candidates.length <= limits[i], `第 ${i + 1} 条候选超过 limit=${limits[i]}`)
    const ids = out.candidates.map((candidate) => {
      const evidence = candidate && Array.isArray(candidate.evidence) ? candidate.evidence[0] : null
      assert.ok(evidence && typeof evidence.id === 'string' && evidence.id !== '', `第 ${i + 1} 条候选缺 evidence[0].id`)
      assert.ok(visibleIds.has(evidence.id), `第 ${i + 1} 条候选证据不在库/不可见：${evidence.id}`)
      return evidence.id
    })
    assert.equal(new Set(ids).size, ids.length, `第 ${i + 1} 条同一次召回出现重复证据 id`)
    localResults.push(ids)
    if (ids.length === 0) emptyCalls.push(i + 1)
    assert.ok(out.marked === undefined || Number(out.marked) === 0, `第 ${i + 1} 条未 mark 却报告 marked=${out.marked}`)
  }
  // 子进程/当前进程对拍（前 20 条）。
  const childMismatch = localResults.slice(0, MARK_SAMPLE)
    .map((ids, index) => (JSON.stringify(ids) === JSON.stringify(childResults[index].map((entry) => entry[0])) ? null : `第 ${index + 1} 条：${ids.join(',')} ≠ ${childResults[index].map((entry) => entry[0]).join(',')}`))
    .filter(Boolean)
  assert.deepEqual(childMismatch.slice(0, 10), [], `子进程与当前进程的召回结果不一致（${childMismatch.length} 条）：\n- ${childMismatch.slice(0, 10).join('\n- ')}`)
  // 未 mark：数据/索引/manifest 一个字节都不许动，只追加 usage。
  assert.equal(sha256File(path.join(dir, 'manifest.json')), manifestHashBefore, '② 未 mark 的召回改写了 manifest')
  assert.deepEqual(snapshotFamilyData(dir, readManifest(dir)), dataBefore, '② 未 mark 的召回改写了族数据文件')
  assert.deepEqual(snapshotTypeMeta(dir, readManifest(dir)), metaBefore, '② 未 mark 的召回改写了 _index/_type')
  const afterRead = readStore(dir)
  const changedRetrievals = afterRead.experiences.filter((row) => (Number(row.retrievals) || 0) !== (retrievalsBefore.get(String(row.id)) || 0)).map((row) => row.id)
  assert.deepEqual(changedRetrievals.slice(0, 10), [], '② 未 mark 的召回改写了 retrievals')
  assert.equal(readUsage(dir, 50000).length - usageBefore, REAL_RECALL_TARGET, `② ${REAL_RECALL_TARGET} 次未 mark 召回应追加 ${REAL_RECALL_TARGET} 行 usage`)

  /* ---- 20 条 mark：唯一变化是 retrievals，且增量精确 ---- */
  const markedBefore = new Map(readStore(dir).experiences.map((row) => [String(row.id), JSON.parse(JSON.stringify(row))]))
  const dataBeforeMark = snapshotFamilyData(dir, readManifest(dir))
  const metaBeforeMark = snapshotTypeMeta(dir, readManifest(dir))
  const indexBeforeMark = new Map(readManifest(dir).types.map((type) => [String(type.id), indexViewOf(dir, String(type.id))]))
  const usageBeforeMark = readUsage(dir, 50000).length
  const occurrences = new Map()
  const markedTypes = new Set()
  let markedTotal = 0
  for (let i = 0; i < MARK_SAMPLE; i += 1) {
    const out = recall.execute({ intent: intents[i], limit: limits[i], mark: true }, EXEC)
    assert.ok(Array.isArray(out.candidates), `mark 第 ${i + 1} 条 candidates 不是数组`)
    const evidenceIds = []
    for (const candidate of out.candidates) {
      for (const evidence of Array.isArray(candidate.evidence) ? candidate.evidence : []) {
        if (evidence && typeof evidence.id === 'string' && evidence.id !== '') evidenceIds.push(evidence.id)
      }
    }
    const distinct = new Set(evidenceIds)
    assert.equal(Number(out.marked || 0), distinct.size, `mark 第 ${i + 1} 条 marked=${out.marked} 与去重证据数 ${distinct.size} 不一致`)
    markedTotal += Number(out.marked || 0)
    for (const id of distinct) occurrences.set(id, (occurrences.get(id) || 0) + 1)
  }
  assert.ok(markedTotal > 0, '② 20 条 mark 一条证据都没标到')
  const markedAfter = readStore(dir)
  const changedProblems = []
  for (const row of markedAfter.experiences) {
    const before = markedBefore.get(String(row.id))
    assert.ok(before !== undefined, `mark 后出现新行 ${row.id}`)
    const expected = occurrences.get(String(row.id)) || 0
    const changed = changedFieldNames(before, row)
    if (expected > 0) {
      markedTypes.add(String(row.typeId || 'ty_other'))
      if (JSON.stringify(changed) !== JSON.stringify(['retrievals'])) changedProblems.push(`${row.id} 改动字段=${changed.join(',')}`)
      const delta = Number(row.retrievals) - Number(before.retrievals || 0)
      if (delta !== expected) changedProblems.push(`${row.id} retrievals +${delta}，应为 +${expected}`)
    } else if (changed.length > 0) {
      changedProblems.push(`${row.id} 未命中却改了 ${changed.join(',')}`)
    }
  }
  assert.deepEqual(changedProblems.slice(0, 10), [], `mark 改动了 retrievals 之外的字段/增量不对（${changedProblems.length} 条）：\n- ${changedProblems.slice(0, 10).join('\n- ')}`)
  // 只有命中分类的族数据允许变；未命中分类族文件、全部 _type 字节、命中分类 _index 的结构视图不变。
  const dataAfterMark = snapshotFamilyData(dir, readManifest(dir))
  const changedDataTypes = changedMapKeys(dataBeforeMark, dataAfterMark)
  assert.deepEqual(changedDataTypes.slice().sort(), [...markedTypes].sort(), `mark 改写了未命中分类的族文件：${changedDataTypes.join(',')}（命中分类 ${[...markedTypes].join(',')}）`)
  const metaAfterMark = snapshotTypeMeta(dir, readManifest(dir))
  const layoutViewOf = (view) => ({
    typeId: view.typeId,
    total: view.total,
    unfiled: view.unfiled,
    created: view.created,
    families: view.families.map((entry) => ({ file: entry.file, family: entry.family, count: entry.count })),
  })
  for (const type of readManifest(dir).types) {
    const typeId = String(type.id)
    assert.equal(metaAfterMark.get(typeId)?.['_type.json'], metaBeforeMark.get(typeId)?.['_type.json'], `mark 改写了 ${typeId} 的 _type.json`)
    if (markedTypes.has(typeId)) {
      // 命中分类的族文件内容变了 → _index 的 hash/bytes 必须跟着更新；只要求布局/计数不变。
      assert.deepEqual(layoutViewOf(indexViewOf(dir, typeId)), layoutViewOf(indexBeforeMark.get(typeId)), `mark 改了命中分类 ${typeId} 的 _index 布局/计数`)
    } else {
      assert.deepEqual(metaAfterMark.get(typeId), metaBeforeMark.get(typeId), `mark 改写了未命中分类 ${typeId} 的 _index`)
    }
  }
  assert.equal(readUsage(dir, 50000).length - usageBeforeMark, MARK_SAMPLE, `mark 的 ${MARK_SAMPLE} 次召回应追加 ${MARK_SAMPLE} 行 usage`)
  assert.equal(readStore(dir).experiences.length, session.migratedTotal, '② 召回后总条数变了')
  assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, '② mark 后 manifest 与磁盘不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '② mark 后不应登记重复 id')
  assertNoLeftovers(dir, '② mark 后')
  assertCacheFresh(dir, '② mark 后')
  assertStatsMatchRows(readManifest(dir), readStore(dir), '② mark 后')

  console.log(`[r14-realuse] ② ${REAL_RECALL_TARGET} 条不 mark：manifest/族数据/_index/_type/retrievals 零改动，只 +${REAL_RECALL_TARGET + MARK_SAMPLE} 行 usage；子进程前 ${MARK_SAMPLE} 条结果全等；0 候选 ${emptyCalls.length} 次`)
  console.log(`[r14-realuse] ② ${MARK_SAMPLE} 条 mark：只改 retrievals，命中 ${occurrences.size} 条证据（${markedTypes.size} 个分类），总 marked=${markedTotal}`)
})

/* ---------------------------------------------------------------- ③ */

test(`③ 连记 ${RECORD_COUNT} 条 + ${FAMILY_CHANGE_COUNT} 次改族（真实未分族/长族/斜杠族/共享族）+ 重跑迁移幂等`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const before = readStore(dir)
  const beforeManifest = readManifest(dir)
  assert.equal(before.experiences.length, session.migratedTotal, '③ 前置条数不对')
  const existingTypes = beforeManifest.types.filter((type) => String(type.id) !== 'ty_other' && type.system !== true)
  const otherType = beforeManifest.types.find((type) => String(type.id) === 'ty_other')
  assert.ok(otherType !== undefined, '③ 真实库缺 ty_other')
  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const usageBefore = readUsage(dir, 50000).length
  const ownIds = new Set()
  let dataBaseline = snapshotFamilyData(dir, beforeManifest)

  /* ---- 20 条连续记录：意图/做法两两不同，避免被误判成「近似替换」 ---- */
  const RECORD_TOPICS = [
    '迁移后的经验库首次读取', '新旧布局切换时的缓存', '真实库只读复本的一致性', '召回候选的可见性',
    '反馈账本与 G 基准', '复核到期的处理', '分类改名后的目录名', '族文件搬空后的清理',
    '发布前的全量回归', '并发会话的锁等待', '分片拆分的边界', '未分族行的长期去处',
    '统计任务数的口径', '重建索引的幂等', '类型合并的目标选择', '步骤经验的归档',
    '标签写入的校验', '关系图节点的可见性', '冷档与热档的边界', '控制台设置切换',
  ]
  const RECORD_PLAN = Array.from({ length: RECORD_COUNT }, (_, i) => {
    if (i === 0) return { family: 'R14记录族·独' }
    if ([1, 2, 3, 15].includes(i)) return { family: RECORD_SHARED_FAMILY }
    if (i === 4) return { derived: true }
    if (i === 5) return { unfiled: true }
    if (i === 6) return { family: LONG_FAMILY, longFamily: true }
    if (i === 7) return { family: 'R14/斜杠' }
    if (i === 8) return { family: 'R14_斜杠' }
    if (i === 9) return { newType: true, family: 'R14记录族·新类' }
    if (i === 10) return { labelsOnly: true }
    if (i === 11) return { family: 'R14族🚀' }
    if (i === 12) return { noType: true, family: 'R14记录族·无类' }
    if (i === 13) return { family: 'R14记录族·预测', partial: true }
    if (i === 14) return { family: 'R14记录族·器物', artifacts: true }
    if (i === 16) return { step: true, family: 'R14步骤族' }
    if (i === 17) return { step: true, family: 'R14步骤族' }
    if (i === 18) return { family: 'R14族空格  ' }
    return { family: '校验' }
  })

  /* ---- 20 条连续记录 ---- */
  for (let i = 0; i < RECORD_COUNT; i += 1) {
    const plan = RECORD_PLAN[i]
    const type = existingTypes[i % existingTypes.length]
    const useNewType = plan.newType === true
    const noType = plan.noType === true
    const typeName = useNewType ? NEW_RECORD_TYPE : (noType ? undefined : String(type.name))
    const labelsOnly = plan.labelsOnly === true
    const unfiled = plan.unfiled === true
    const expectedFamily = plan.derived === true || labelsOnly ? '校验' : (unfiled ? UNFILED_FAMILY : familyOf({ family: plan.family }))
    const args = {
      intent: `R14 连记第 ${i + 1} 条：${RECORD_TOPICS[i]}`,
      action: `R14 第 ${i + 1} 号做法：${RECORD_TOPICS[(i + 7) % RECORD_COUNT]}`,
      outcome: plan.partial ? 'partial' : 'success',
      context: unfiled ? ['代码'] : ['代码', '校验'],
    }
    if (labelsOnly) {
      args.labels = ['代码', '校验']
      delete args.context
    }
    if (typeName !== undefined) args.typeName = typeName
    if (plan.family !== undefined) args.family = plan.family
    if (plan.partial) args.expectedOutcome = 'success'
    if (plan.artifacts) {
      args.artifacts = ['kernel/engine.js']
      args.dimensions = ['布局']
    }
    if (plan.step) {
      args.taskId = 'r14-step-task'
      args.kind = 'step'
      args.stepIndex = i === 16 ? 1 : 2
      args.stepTotal = 2
    }
    let out
    try {
      out = record.execute(args, EXEC)
    } catch (error) {
      assert.fail(`engram_record 崩溃（第 ${i + 1} 条）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `第 ${i + 1} 条没有回执`)
    assert.equal(out.action, 'added', `第 ${i + 1} 条应新增，实际 ${out.action}`)
    assert.ok(typeof out.id === 'string' && out.id !== '', `第 ${i + 1} 条回执缺 id`)
    ownIds.add(String(out.id))
    if (useNewType) {
      assert.equal(out.typeCreated, true, `第 ${i + 1} 条应按需创建新分类`)
      const created = readStore(dir).experiences.find((row) => String(row.id) === String(out.id))
      session.recordTypeId = String(created.typeId)
    }
    if (noType) assert.match(String(out.typeWarning || ''), /未分类/u, `第 ${i + 1} 条无 typeName 应提示未分类，实际 ${out.typeWarning}`)

    const current = readStore(dir)
    const currentManifest = readManifest(dir)
    const row = current.experiences.find((candidate) => String(candidate.id) === String(out.id))
    assert.ok(row !== undefined, `第 ${i + 1} 条读回缺行`)
    const expectedTypeId = noType ? String(otherType.id) : (useNewType ? session.recordTypeId : String(type.id))
    assert.equal(String(row.typeId), expectedTypeId, `第 ${i + 1} 条 typeId 落错`)
    assert.equal(familyOf(row), expectedFamily, `第 ${i + 1} 条族键落错：${familyOf(row)} ≠ ${expectedFamily}`)
    if (i === 13) {
      assert.equal(Number(row.expectedG), scoreOf('success'), '第 14 条 expectedG 应为 success 的基准回报')
      assert.ok(Number(row.predictionError) < 0, `第 14 条预测误差应为负，实际 ${row.predictionError}`)
    }
    if (i === 14) {
      assert.deepEqual(row.artifacts, ['kernel/engine.js'], '第 15 条 artifacts 没落盘')
      assert.deepEqual(row.dimensions, ['布局'], '第 15 条 dimensions 没落盘')
    }
    // 每条记录后立即 all:true 自召回，必须翻到自己。
    const hit = toolOf(makeToolsFor(dir), 'engram_recall').execute({ intent: String(row.intent), all: true, limit: 8 }, EXEC)
    assert.ok((hit.candidates || []).some((candidate) => (candidate.evidence || [])[0] && String(candidate.evidence[0].id) === String(row.id)), `第 ${i + 1} 条记录后 all:true 召回翻不到自己`)
    const usageNow = readUsage(dir, 50000).length - usageBefore
    assert.ok(usageNow >= (i + 1) * 2, `第 ${i + 1} 条记录 + 自召回至少追加 ${(i + 1) * 2} 行 usage，实际 ${usageNow}`)
    const currentManifest2 = readManifest(dir)
    const changed = changedMapKeys(dataBaseline, snapshotFamilyData(dir, currentManifest2))
    assert.deepEqual(changed, [expectedTypeId], `第 ${i + 1} 条改了无关分类的族文件：${changed.join(',')}（预期 ${expectedTypeId}）`)
    assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, `第 ${i + 1} 条后 manifest 与磁盘不一致`)
    assert.equal(readManifestFile(dir).duplicates, undefined, `第 ${i + 1} 条后不应登记重复 id`)
    session.recordFamilies.set(String(row.id), expectedFamily)
    dataBaseline = snapshotFamilyData(dir, currentManifest2)
  }
  session.recordIds = [...ownIds]
  const afterRecords = readStore(dir)
  assert.equal(afterRecords.experiences.length, session.migratedTotal + RECORD_COUNT, '③ 连记后条数不对')
  assertStatsMatchRows(readManifest(dir), afterRecords, '③ 连记后')
  assertDiskMatchesStore(dir, readManifest(dir), afterRecords, '③ 连记后')
  assertTypeListCounts(dir, readManifest(dir), '③ 连记后')
  assertCacheFresh(dir, '③ 连记后')

  /* ---- 5 次改族 ---- */
  const changeFamily = (rowId, family, label) => {
    const pre = readStore(dir)
    const preManifest = readManifest(dir)
    const beforeRow = pre.experiences.find((row) => String(row.id) === String(rowId))
    assert.ok(beforeRow !== undefined, `${label}：找不到行 ${rowId}`)
    const typeId = String(beforeRow.typeId)
    const oldFamily = familyOf(beforeRow)
    const oldRel = familyRelPath(typeId, oldFamily)
    const newRel = familyRelPath(typeId, family)
    const oldCount = pre.experiences.filter((row) => String(row.typeId) === typeId && familyOf(row) === oldFamily).length
    const newCountBefore = pre.experiences.filter((row) => String(row.typeId) === typeId && familyOf(row) === family).length
    const dataBefore = snapshotFamilyData(dir, preManifest)
    const usageCount = readUsage(dir, 50000).length
    const beforeIndex = readJson(path.join(familyDirOf(dir, typeId), '_index.json'))
    const out = toolOf(makeToolsFor(dir), 'engram_record').execute({
      intent: beforeRow.intent,
      action: beforeRow.action,
      outcome: beforeRow.outcome || 'success',
      typeName: beforeRow.typeName,
      family,
    }, EXEC)
    assert.equal(out.action, 'updated', `${label}：应就地更新，实际 ${out.action}`)
    assert.equal(String(out.id), String(rowId), `${label}：改族落到了另一条`)
    assert.equal(readUsage(dir, 50000).length - usageCount, 1, `${label}：应追加 1 行 usage`)
    const current = readStore(dir)
    const currentManifest = readManifest(dir)
    const rowNow = current.experiences.find((row) => String(row.id) === String(rowId))
    assert.ok(rowNow !== undefined, `${label}：改族后读不到行`)
    assert.equal(String(rowNow.typeId), typeId, `${label}：改族把分类改掉了`)
    assert.equal(familyOf(rowNow), familyOf({ family }), `${label}：族键应为 ${family}，实际 ${familyOf(rowNow)}`)
    assert.equal(Number(rowNow.hits), Number(beforeRow.hits) + 1, `${label}：hits 应 +1`)
    assert.equal(String(rowNow.intent), String(beforeRow.intent), `${label}：改族改了 intent`)
    assert.equal(String(rowNow.action), String(beforeRow.action), `${label}：改族改了 action`)
    assert.deepEqual(changedMapKeys(dataBefore, snapshotFamilyData(dir, currentManifest)), [typeId], `${label}：动了别的分类数据文件`)
    const remaining = current.experiences.filter((row) => String(row.typeId) === typeId && familyOf(row) === oldFamily).length
    if (oldCount === 1 && familyOf({ family }) !== oldFamily) {
      assert.equal(fs.existsSync(path.join(dir, oldRel)), false, `${label}：旧族搬空但文件还在 ${oldRel}`)
      session.emptiedFiles.add(oldRel)
    } else if (familyOf({ family }) !== oldFamily) {
      assert.ok(fs.existsSync(path.join(dir, oldRel)), `${label}：旧族还有行但文件不见了 ${oldRel}`)
      assert.equal(readRows(path.join(dir, oldRel)).length, remaining, `${label}：旧族文件行数应为 ${remaining}`)
    }
    const newCountAfter = current.experiences.filter((row) => String(row.typeId) === typeId && familyOf(row) === familyOf({ family })).length
    assert.equal(newCountAfter, newCountBefore + (familyOf({ family }) === oldFamily ? 0 : 1), `${label}：新族行数不对`)
    assert.ok(fs.existsSync(path.join(dir, newRel)), `${label}：新族文件不存在 ${newRel}`)
    assert.ok(readRows(path.join(dir, newRel)).some((row) => String(row.id) === String(rowId)), `${label}：行不在新族文件`)
    if (oldFamily === UNFILED_FAMILY || familyOf({ family }) === UNFILED_FAMILY) {
      const afterIndex = readJson(path.join(familyDirOf(dir, typeId), '_index.json'))
      const expectedUnfiled = current.experiences.filter((row) => String(row.typeId) === typeId && familyOf(row) === UNFILED_FAMILY).length
      assert.equal(Number(afterIndex.unfiled), expectedUnfiled, `${label}：_index.unfiled 与行不一致`)
      if (familyOf({ family }) !== oldFamily) assert.equal(Number(afterIndex.unfiled), Number(beforeIndex.unfiled) + (familyOf({ family }) === UNFILED_FAMILY ? 1 : -1), `${label}：_index.unfiled 变化不对`)
    }
    assertTypeSnapshot(dir, currentManifest, current, typeId, label)
    assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, `${label}：manifest 与磁盘不一致`)
    session.familyChecks.push({ id: String(rowId), typeId, oldFamily, newFamily: familyOf({ family }), oldRel, label })
    return current
  }

  let pre = readStore(dir)
  // ①② 本轮新行：共享族搬走一条（留 2 行）；单行长族搬空。
  changeFamily(session.recordIds[1], 'R14改族·共享甲', '新行共享族搬走')
  changeFamily(session.recordIds[6], 'R14改族·长', '单行长族搬空')
  // ③ 斜杠族单行搬空；④ 下划线清洗同名族单行搬空。
  changeFamily(session.recordIds[7], 'R14改族·斜杠', '斜杠族搬空')
  changeFamily(session.recordIds[8], 'R14改族·下划线', '清洗同名族搬空')
  // ⑤ 真实迁移行：未分族 → 命名族（同类型还有别的未分族行，旧文件应剩行）。
  const usedIds = new Set()
  pre = readStore(dir)
  const realUnfiled = pre.experiences.find((row) => !row.deleted_at && !row.superseded_by && !row.retired_at
    && String(row.intent || '').trim() !== '' && !ownIds.has(String(row.id))
    && familyOf(row) === UNFILED_FAMILY
    && pre.experiences.filter((other) => String(other.typeId) === String(row.typeId) && familyOf(other) === UNFILED_FAMILY).length > 1)
  assert.ok(realUnfiled !== undefined, '③ 找不到「真实未分族行」目标')
  changeFamily(realUnfiled.id, 'R14改族·真实未分', '真实未分族行搬出')
  usedIds.add(String(realUnfiled.id))
  assert.equal(session.familyChecks.length, FAMILY_CHANGE_COUNT, `③ 改族次数应为 ${FAMILY_CHANGE_COUNT}，实际 ${session.familyChecks.length}`)
  assert.ok(session.familyChecks.some((check) => check.oldFamily === UNFILED_FAMILY), '③ 5 次改族必须覆盖「未分族搬出」')

  // 连记 + 改族后的全套对账。
  const afterChanges = readStore(dir)
  const afterChangesManifest = readManifest(dir)
  assertStatsMatchRows(afterChangesManifest, afterChanges, '③ 改族后')
  assertDiskMatchesStore(dir, afterChangesManifest, afterChanges, '③ 改族后')
  assertTypeListCounts(dir, afterChangesManifest, '③ 改族后')
  assertCacheFresh(dir, '③ 改族后')
  assertNoLeftovers(dir, '③ 改族后')

  /* ---- 重跑迁移：真实用户「不放心再跑一次」不得损坏新数据；dry-run 零写盘 ---- */
  const rowsBeforeRerun = new Map(afterChanges.experiences.map((row) => [String(row.id), JSON.stringify(row)]))
  const dataBeforeRerun = snapshotFamilyData(dir, afterChangesManifest)
  const indexBeforeRerun = new Map(afterChangesManifest.types.map((type) => [String(type.id), indexViewOf(dir, String(type.id))]))
  const legacyBeforeRerun = new Map(session.legacyNames.map((name) => [name, sha256File(path.join(dir, 'buckets', name))]))
  const treeBeforeDry2 = treeDigest(dir)
  const dry2 = runMigrate(dir, ['--dry-run'])
  assert.equal(dry2.status, 0, `③ 真实使用后 dry-run 退出码 ${dry2.status}：${dry2.stderr}`)
  assert.equal(treeDigest(dir), treeBeforeDry2, '③ 真实使用后 --dry-run 改动了库')
  const rerun = runMigrate(dir)
  assert.equal(rerun.status, 0, `③ 重跑迁移退出码 ${rerun.status}：${rerun.stderr}`)
  assert.match(rerun.stdout, /一致性校验通过（0 差异）/, '③ 重跑迁移一致性校验没通过')
  const storeRerun = readStore(dir)
  const manifestRerun = readManifest(dir)
  assert.equal(storeRerun.experiences.length, rowsBeforeRerun.size, '③ 重跑迁移后条数变了')
  for (const row of storeRerun.experiences) assert.equal(JSON.stringify(row), rowsBeforeRerun.get(String(row.id)), `③ 重跑迁移改写了行 ${row.id}`)
  assert.deepEqual(snapshotFamilyData(dir, manifestRerun), dataBeforeRerun, '③ 重跑迁移改写了族数据文件')
  for (const type of manifestRerun.types) assert.deepEqual(indexViewOf(dir, String(type.id)), indexBeforeRerun.get(String(type.id)), `③ 重跑迁移改写了 _index ${type.id}`)
  for (const name of session.legacyNames) assert.equal(sha256File(path.join(dir, 'buckets', name)), legacyBeforeRerun.get(name), `③ 重跑迁移改写了旧桶 ${name}`)
  assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, '③ 重跑迁移后 manifest 与磁盘不一致')

  console.log(`[r14-realuse] ③ 连记 ${RECORD_COUNT} 条（新分类/推导族/未分族/无 typeName/长族/斜杠族/清洗同名族/labels-only/分步/预测误差/artifacts）+ ${FAMILY_CHANGE_COUNT} 次改族（含真实未分族行）：${storeRerun.experiences.length} 条 / ${manifestRerun.types.length} 分类 / ${manifestRerun.buckets.length} 族`)
  console.log('[r14-realuse] ③ 真实使用后重跑迁移：行/族数据/_index 视图/旧桶全等；dry-run 整树不变')
})

/* ---------------------------------------------------------------- ④ */

test('④ 真实行反馈 + 复核 + 类型维护（create/rename/assign/merge 多源/delete 非空）每步对账，删 manifest 重建', { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const beforeStore = readStore(dir)
  const beforeManifest = readManifest(dir)
  const feedbackTool = toolOf(makeToolsFor(dir), 'engram_feedback')
  const reviewTool = toolOf(makeToolsFor(dir), 'engram_review')
  const typeTool = toolOf(makeToolsFor(dir), 'engram_type')

  /* ---- 真实行反馈：每个分类取一条可见行，helped/hurt/neutral 轮换 ---- */
  const feedbackTargets = []
  for (const type of beforeManifest.types) {
    if (String(type.id) === session.recordTypeId) continue
    const row = beforeStore.experiences.find((candidate) => String(candidate.typeId) === String(type.id)
      && !candidate.deleted_at && !candidate.superseded_by && !candidate.retired_at
      && String(candidate.intent || '').trim() !== '')
    if (row !== undefined) feedbackTargets.push(row)
  }
  assert.ok(feedbackTargets.length >= 6, `④ 可反馈的真实行不足：${feedbackTargets.length}`)
  const feedbackResults = ['helped', 'hurt', 'neutral', 'helped', 'hurt', 'neutral']
  const feedbackDataBefore = snapshotFamilyData(dir, readManifest(dir))
  const feedbackTypeHits = new Set()
  for (let i = 0; i < Math.min(feedbackTargets.length, 6); i += 1) {
    const target = feedbackTargets[i]
    const result = feedbackResults[i]
    const before = JSON.parse(JSON.stringify(readStore(dir).experiences.find((row) => String(row.id) === String(target.id))))
    const out = feedbackTool.execute({ id: String(target.id), result, note: `R14 真实使用反馈 ${result}` }, EXEC)
    assert.equal(String(out.id), String(target.id), `④ 反馈落到了别的行`)
    assert.equal(String(out.action), 'feedback', `④ 反馈回执 action=${out.action}`)
    assert.equal(Number(out.G_before), Number(before.G) || 0, `④ 反馈 G_before 与落盘不一致`)
    const after = readStore(dir).experiences.find((row) => String(row.id) === String(target.id))
    assert.ok(after !== undefined, `④ 反馈后读不到行`)
    assert.equal(Number(out.G_after), Number(after.G), `④ 反馈 G_after 与落盘不一致`)
    assert.equal(String(after.typeId), String(before.typeId), `④ 反馈改了分类`)
    assert.equal(familyOf(after), familyOf(before), `④ 反馈改了族键`)
    const allowed = new Set(['G', 'GOutcome', 'GSource', 'feedback', 'feedback_log', 'lastFeedbackAt', 'lastDecayedAt'])
    const unexpected = changedFieldNames(before, after).filter((field) => !allowed.has(field))
    assert.deepEqual(unexpected, [], `④ 反馈改动了非预期字段 ${unexpected.join(',')}`)
    assert.equal(Number(after.feedback[result]) >= 1, true, `④ 反馈账本没记 ${result}`)
    assert.equal((Array.isArray(after.feedback_log) ? after.feedback_log.length : 0), (Array.isArray(before.feedback_log) ? before.feedback_log.length : 0) + 1, `④ feedback_log 未追加`)
    feedbackTypeHits.add(String(after.typeId))
  }
  assert.deepEqual(changedMapKeys(feedbackDataBefore, snapshotFamilyData(dir, readManifest(dir))).sort(), [...feedbackTypeHits].sort(), '④ 反馈改写了未触及分类的族文件')
  assert.equal(readUsage(dir, 50000).length > 0, true)
  // 反馈后删 manifest 重建：逐行全等（反馈账本/基准不丢）。
  const afterFeedback = readStore(dir)
  const dataAfterFeedback = snapshotFamilyData(dir, readManifest(dir))
  fs.rmSync(path.join(dir, 'manifest.json'))
  const rebuiltFeedback = readStore(dir)
  assertRowsEqualById(rebuiltFeedback, afterFeedback, '④ 反馈后删 manifest 重建')
  assert.deepEqual(snapshotFamilyData(dir, readManifest(dir)), dataAfterFeedback, '④ 反馈后重建改写了族数据文件')
  assertAllConsistent(dir, '④ 反馈重建后')

  /* ---- 复核：stale → verify → retire → revive ---- */
  const reviewStore = readStore(dir)
  const reviewTarget = reviewStore.experiences.find((row) => !row.deleted_at && !row.superseded_by && !row.retired_at
    && String(row.intent || '').trim() !== '' && row.typeId !== 'ty_other'
    && reviewStore.experiences.filter((other) => String(other.typeId) === String(row.typeId) && familyOf(other) === familyOf(row)).length > 1)
  assert.ok(reviewTarget !== undefined, '④ 找不到可复核的真实行')
  const reviewTypeId = String(reviewTarget.typeId)
  const reviewFamily = familyOf(reviewTarget)
  const reviewRel = familyRelPath(reviewTypeId, reviewFamily)
  const reviewBytesBefore = sha256File(path.join(dir, reviewRel))
  const typeMetaBefore = sha256File(path.join(familyDirOf(dir, reviewTypeId), '_type.json'))
  const stale = reviewTool.execute({ action: 'stale', id: String(reviewTarget.id), reason: 'manual', note: 'R14 待复核' }, EXEC)
  assert.equal(stale.lifecycle, 'stale', `④ stale 后 lifecycle=${stale.lifecycle}`)
  assert.ok(String(readStore(dir).experiences.find((row) => String(row.id) === String(reviewTarget.id)).stale_at || '') !== '', '④ stale_at 未落盘')
  const verified = reviewTool.execute({ action: 'verify', id: String(reviewTarget.id), volatility: 'stable', note: 'R14 复核通过' }, EXEC)
  assert.equal(verified.lifecycle, 'active', `④ verify 后 lifecycle=${verified.lifecycle}`)
  const retired = reviewTool.execute({ action: 'retire', id: String(reviewTarget.id), note: 'R14 退休' }, EXEC)
  assert.equal(retired.lifecycle, 'retired', `④ retire 后 lifecycle=${retired.lifecycle}`)
  assert.ok(String(readStore(dir).experiences.find((row) => String(row.id) === String(reviewTarget.id)).retired_at || '') !== '', '④ retired_at 未落盘')
  // 退休后召回不再返回该 id。
  const hitRetired = toolOf(makeToolsFor(dir), 'engram_recall').execute({ intent: String(reviewTarget.intent), all: true, limit: 8 }, EXEC)
  assert.equal((hitRetired.candidates || []).some((candidate) => (candidate.evidence || []).some((item) => String(item && item.id) === String(reviewTarget.id))), false, '④ 退休行仍出现在召回里')
  const revived = reviewTool.execute({ action: 'revive', id: String(reviewTarget.id), note: 'R14 恢复使用', volatility: 'semi' }, EXEC)
  assert.equal(revived.lifecycle, 'active', `④ revive 后 lifecycle=${revived.lifecycle}`)
  const revivedRow = readStore(dir).experiences.find((row) => String(row.id) === String(reviewTarget.id))
  assert.equal(revivedRow.retired_at, null, '④ revive 后 retired_at 未清')
  assert.equal(familyOf(revivedRow), reviewFamily, '④ 复核改了族键')
  assert.equal(String(revivedRow.typeId), reviewTypeId, '④ 复核改了分类')
  assert.equal(sha256File(path.join(familyDirOf(dir, reviewTypeId), '_type.json')), typeMetaBefore, '④ 复核改写了 _type.json')
  assert.notEqual(sha256File(path.join(dir, reviewRel)), reviewBytesBefore, '④ 复核目标族文件应随行内容更新（stale/retire/revive 字段）')
  const reviewAfter = readStore(dir)
  const reviewData = snapshotFamilyData(dir, readManifest(dir))
  fs.rmSync(path.join(dir, 'manifest.json'))
  const reviewRebuilt = readStore(dir)
  assertRowsEqualById(reviewRebuilt, reviewAfter, '④ 复核后删 manifest 重建')
  assert.deepEqual(snapshotFamilyData(dir, readManifest(dir)), reviewData, '④ 复核后重建改写了族数据文件')
  assertAllConsistent(dir, '④ 复核重建后')

  /* ---- 类型维护 ---- */
  // create → rename（先不重建），删 manifest 后空分类仍存活且用新名字。
  const created = typeTool.execute({ action: 'create', name: NEW_EMPTY_TYPE, typeDescription: 'R14 空分类' }, EXEC)
  assert.equal(created.action, 'create')
  session.emptyTypeId = String(created.typeId)
  const createdDir = familyDirOf(dir, session.emptyTypeId)
  assert.ok(fs.existsSync(createdDir), '④ create 后空分类目录不存在')
  assert.equal(readJson(path.join(createdDir, '_index.json')).created, true, '④ 空分类 _index 应带 created:true')
  assert.deepEqual(fs.readdirSync(createdDir).filter((name) => name.toLowerCase().endsWith('.jsonl')), [], '④ 空分类不应有族文件')
  const renamed = typeTool.execute({ action: 'rename', name: NEW_EMPTY_TYPE, newName: RENAMED_EMPTY_TYPE }, EXEC)
  assert.equal(renamed.action, 'rename')
  assert.equal(String(readJson(path.join(createdDir, '_type.json')).name), RENAMED_EMPTY_TYPE, '④ rename 后 _type.json 名字没更新')
  session.emptyTypeId = String(renamed.typeId || session.emptyTypeId)
  fs.rmSync(path.join(dir, 'manifest.json'))
  const emptyRebuilt = readStore(dir)
  const emptyType = readManifest(dir).types.find((type) => String(type.id) === session.emptyTypeId)
  assert.ok(emptyType !== undefined, '④ 删 manifest 重建后显式创建的空分类丢失')
  assert.equal(String(emptyType.name), RENAMED_EMPTY_TYPE, '④ 删 manifest 重建后空分类名字丢了')
  assert.equal(readJson(path.join(familyDirOf(dir, session.emptyTypeId), '_index.json')).created, true, '④ 重建后空分类 created 标记丢了')
  assertAllConsistent(dir, '④ 空分类重建后')

  // 两个待合并分类各 assign 一条真实行；多源合并到**新目标**。
  const assignPool = readStore(dir).experiences.filter((row) => !row.deleted_at && !row.superseded_by && !row.retired_at
    && String(row.intent || '').trim() !== '' && row.typeId !== 'ty_other'
    && String(row.typeId) !== session.emptyTypeId && String(row.typeId) !== session.recordTypeId
    && !feedbackTargets.some((item) => String(item.id) === String(row.id))
    && String(row.id) !== String(reviewTarget.id))
  assert.ok(assignPool.length >= 2, '④ 可 assign 的真实行不足')
  const mergeSourceNames = [MERGE_SOURCE_A, MERGE_SOURCE_B]
  const assignedRows = []
  for (let i = 0; i < mergeSourceNames.length; i += 1) {
    const made = typeTool.execute({ action: 'create', name: mergeSourceNames[i] }, EXEC)
    const sourceId = String(made.typeId)
    assert.ok(fs.existsSync(familyDirOf(dir, sourceId)), `④ 合并源分类目录没建：${sourceId}`)
    const row = assignPool[i]
    const out = typeTool.execute({ action: 'assign', name: mergeSourceNames[i], id: String(row.id) }, EXEC)
    assert.equal(out.changed, true, `④ assign ${row.id} 没生效`)
    assignedRows.push(String(row.id))
    assert.equal(readStore(dir).experiences.filter((candidate) => String(candidate.id) === String(row.id))[0].typeId, sourceId, `④ assign 后 typeId 不对`)
    assert.notEqual(readJson(path.join(familyDirOf(dir, sourceId), '_index.json')).created, true, `④ assign 后分类仍带 created:true`)
  }
  const mids = readManifest(dir).types.filter((type) => mergeSourceNames.includes(String(type.name))).map((type) => String(type.id))
  assert.equal(mids.length, 2, '④ 找不到两个待合并分类')
  const merged = typeTool.execute({ action: 'merge', names: mergeSourceNames, newName: MERGE_TARGET }, EXEC)
  assert.equal(String(merged.target), MERGE_TARGET, '④ merge 目标名不对')
  assert.equal(Number(merged.moved), 2, `④ merge 应搬 2 行，实际 ${merged.moved}`)
  const mergedStore = readStore(dir)
  const mergedManifest = readManifest(dir)
  const mergeTargetType = mergedManifest.types.find((type) => String(type.name) === MERGE_TARGET)
  assert.ok(mergeTargetType !== undefined, '④ merge 目标分类不在 manifest')
  session.mergeTargetId = String(mergeTargetType.id)
  for (const mid of mids) {
    assert.equal(fs.existsSync(familyDirOf(dir, mid)), false, `④ merge 后源分类目录没删：${mid}`)
    assert.equal(mergedManifest.types.some((type) => String(type.id) === mid), false, `④ merge 后源分类仍在 manifest：${mid}`)
  }
  for (const id of assignedRows) {
    const row = mergedStore.experiences.find((candidate) => String(candidate.id) === id)
    assert.equal(String(row.typeId), session.mergeTargetId, `④ merge 后行没改挂目标：${id}`)
  }
  assert.equal(mergedStore.experiences.length, beforeStore.experiences.length, '④ merge 不应改变总条数')
  session.mergeSourceIds = [...mids]
  assertAllConsistent(dir, '④ merge 后')
  fs.rmSync(path.join(dir, 'manifest.json'))
  const mergeRebuilt = readStore(dir)
  assertRowsEqualById(mergeRebuilt, mergedStore, '④ merge 后删 manifest 重建')
  for (const mid of mids) assert.equal(fs.existsSync(familyDirOf(dir, mid)), false, `④ 重建后已合并分类目录复活：${mid}`)
  for (const mid of mids) assert.equal(readManifest(dir).types.some((type) => String(type.id) === mid), false, `④ 重建后已合并分类写回 manifest：${mid}`)
  assertAllConsistent(dir, '④ merge 重建后')

  // delete 非空分类：行改挂 ty_other、旧目录消失、总条数不变、重建不复活。
  const deletable = readManifest(dir).types
    .filter((type) => String(type.id) !== 'ty_other' && type.system !== true
      && ![session.emptyTypeId, session.recordTypeId, session.mergeTargetId].includes(String(type.id)))
    .map((type) => ({ type, rows: rowsOfType(readStore(dir), type.id), visible: rowsOfType(readStore(dir), type.id).filter((row) => !row.deleted_at && !row.superseded_by && !row.retired_at).length }))
    .filter((item) => item.visible >= 1)
    .sort((left, right) => left.rows.length - right.rows.length)
  assert.ok(deletable.length > 0, '④ 找不到可删除的非空分类')
  const victim = deletable[0]
  session.deletedTypeId = String(victim.type.id)
  session.deletedTypeName = String(victim.type.name)
  session.deletedFamilyFiles = fs.readdirSync(familyDirOf(dir, session.deletedTypeId)).filter((name) => name.toLowerCase().endsWith('.jsonl'))
  const totalBeforeDelete = readStore(dir).experiences.length
  const del = typeTool.execute({ action: 'delete', name: session.deletedTypeName }, EXEC)
  assert.equal(Number(del.moved), victim.rows.length, `④ delete 应搬 ${victim.rows.length} 行，实际 ${del.moved}`)
  const deletedStore = readStore(dir)
  const deletedManifest = readManifest(dir)
  assert.equal(deletedStore.experiences.length, totalBeforeDelete, '④ delete 不应改变总条数')
  assert.equal(deletedManifest.types.some((type) => String(type.id) === session.deletedTypeId), false, '④ delete 后分类仍在 manifest')
  assert.equal(fs.existsSync(familyDirOf(dir, session.deletedTypeId)), false, '④ delete 后旧分类目录没删')
  assert.ok(fs.existsSync(familyDirOf(dir, 'ty_other')), '④ delete 后 ty_other 目录没建')
  for (const row of victim.rows) {
    const movedRow = deletedStore.experiences.find((candidate) => String(candidate.id) === String(row.id))
    assert.equal(String(movedRow.typeId), 'ty_other', `④ delete 后行没改挂 ty_other：${row.id}`)
  }
  assertAllConsistent(dir, '④ delete 后')
  fs.rmSync(path.join(dir, 'manifest.json'))
  const deleteRebuilt = readStore(dir)
  assertRowsEqualById(deleteRebuilt, deletedStore, '④ delete 后删 manifest 重建')
  assert.equal(readManifest(dir).types.some((type) => String(type.id) === session.deletedTypeId), false, '④ 重建后被删分类复活')
  assert.equal(fs.existsSync(familyDirOf(dir, session.deletedTypeId)), false, '④ 重建后被删分类目录复活')
  assertAllConsistent(dir, '④ delete 重建后')

  session.afterTypeOps = { store: deleteRebuilt, manifest: readManifest(dir) }
  console.log(`[r14-realuse] ④ 真实行反馈 ${Math.min(feedbackTargets.length, 6)} 条 → 重建；复核 stale/verify/retire/revive → 重建；空分类 create/rename 经重建存活；多源 merge（2 行→新目标）；delete 非空分类「${session.deletedTypeName}」：${deleteRebuilt.experiences.length} 条 / ${readManifest(dir).types.length} 分类`)
})

/* ---------------------------------------------------------------- ⑤ */

test('⑤ 跨进程写后缓存可见；删 manifest 最终重建逐行全等、族文件字节不变、被搬空族/合并删除分类不复活', { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir

  /* ---- 另一个会话进程写一条：当前进程 cached read 必须看见（跨进程缓存失效） ---- */
  const beforeChild = readStore(dir, { cache: true })
  assert.ok(Array.isArray(beforeChild.experiences))
  const childRecord = runChild(dir, 'record', {
    args: {
      intent: 'R14 跨进程记录：另一个会话写的一条真实经验',
      action: '子进程 engram_record',
      outcome: 'success',
      typeName: '开发',
      family: 'R14跨进程族',
      context: ['代码', '校验'],
    },
  })
  assert.equal(childRecord.action, 'added', `⑤ 子进程记录 action=${childRecord.action}`)
  const cachedAfterChild = readStore(dir, { cache: true })
  assert.ok(cachedAfterChild.experiences.some((row) => String(row.id) === String(childRecord.id)), '⑤ 另一个进程写入后，当前进程 cached read 看不到新行（缓存未失效）')
  const uncachedAfterChild = readStore(dir)
  assert.equal(uncachedAfterChild.experiences.length, beforeChild.experiences.length + 1, '⑤ 子进程记录后条数不对')
  assert.deepEqual(
    cachedAfterChild.experiences.map((row) => JSON.stringify(row)),
    uncachedAfterChild.experiences.map((row) => JSON.stringify(row)),
    '⑤ 跨进程写后 cached/uncached 读不一致',
  )

  /* ---- 删 manifest 最终重建 ---- */
  const preDeletion = readStore(dir)
  const preManifest = readManifest(dir)
  const expectedTotal = session.migratedTotal + RECORD_COUNT + 1
  assert.equal(preDeletion.experiences.length, expectedTotal, `⑤ 前置条数不对：${preDeletion.experiences.length}，期望 ${expectedTotal}`)
  const preData = snapshotFamilyData(dir, preManifest)
  const preTypes = typeView(preManifest)
  const preIndexViews = new Map(preManifest.types.map((type) => [String(type.id), indexViewOf(dir, String(type.id))]))
  const preRelById = new Map()
  for (const row of preDeletion.experiences) {
    const rel = familyRelPath(String(row.typeId || 'ty_other'), familyOf(row))
    const diskRows = readRows(path.join(dir, rel))
    assert.ok(diskRows.some((item) => String(item.id) === String(row.id)), `⑤ 前置：${row.id} 不在族键推导文件 ${rel}`)
    preRelById.set(String(row.id), rel)
  }
  const emptiedStillGone = [...session.emptiedFiles].filter((rel) => !fs.existsSync(path.join(dir, rel)))
  assert.ok(emptiedStillGone.length > 0, '⑤ 夹具：应至少有一个被搬空的旧族文件')
  const usageBefore = readUsage(dir, 50000).length
  const legacyHashes = new Map(session.legacyNames.map((name) => [name, sha256File(path.join(dir, 'buckets', name))]))

  fs.rmSync(path.join(dir, 'manifest.json'))
  const rebuilt = readStore(dir)
  const rebuiltManifest = readManifest(dir)
  assert.equal(rebuilt.experiences.length, expectedTotal, `⑤ 重建后应为 ${expectedTotal} 条，实际 ${rebuilt.experiences.length}`)
  assertRowsEqualById(rebuilt, preDeletion, '⑤ 删 manifest 后原地重建')
  assert.equal(readUsage(dir, 50000).length, usageBefore, '⑤ 重建读取不应写 usage')
  assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT, '⑤ 重建后 layout 不是 family')
  assert.equal(rebuiltManifest.schema, FAMILY_SCHEMA, `⑤ 重建后 schema 不是 ${FAMILY_SCHEMA}`)
  assert.deepEqual(typeView(rebuiltManifest), preTypes, '⑤ 重建后类型 id→名称变了')
  assert.equal(rebuiltManifest.buckets.length, preManifest.buckets.length, '⑤ 重建后族文件数变了')
  assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, '⑤ 重建后 manifest 与磁盘不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '⑤ 重建后不应登记重复 id')
  assertStatsMatchRows(rebuiltManifest, rebuilt, '⑤ 重建后')
  assertDiskMatchesStore(dir, rebuiltManifest, rebuilt, '⑤ 重建后')
  assertTypeListCounts(dir, rebuiltManifest, '⑤ 重建后')
  assertCacheFresh(dir, '⑤ 重建后')
  assertNoLeftovers(dir, '⑤ 重建后')

  // 族数据文件逐字节不变；`_index` 视图结构不变。
  assert.deepEqual(snapshotFamilyData(dir, rebuiltManifest), preData, '⑤ 重建改写了族数据文件')
  for (const type of rebuiltManifest.types) {
    const view = indexViewOf(dir, String(type.id))
    assert.deepEqual(view, preIndexViews.get(String(type.id)), `⑤ ${type.id} 重建后 _index 视图变了`)
  }

  // 被搬空的族文件不复活；合并/删除的分类目录不复活；新分类/改名空分类保留。
  for (const rel of emptiedStillGone) assert.equal(fs.existsSync(path.join(dir, rel)), false, `⑤ 重建后已搬空的旧族文件复活：${rel}`)
  const retypeSource = [...session.mergeSourceIds]
  for (const typeId of [...retypeSource, session.deletedTypeId]) {
    assert.equal(fs.existsSync(familyDirOf(dir, typeId)), false, `⑤ 重建后已合并/删除的分类目录复活：${typeId}`)
    assert.equal(rebuiltManifest.types.some((type) => String(type.id) === typeId), false, `⑤ 重建后已合并/删除的分类写回 manifest：${typeId}`)
  }
  const newType = rebuiltManifest.types.find((type) => String(type.id) === session.recordTypeId)
  assert.ok(newType !== undefined, '⑤ 重建后随记录创建的新分类丢了')
  assert.equal(String(newType.name), NEW_RECORD_TYPE, '⑤ 重建后新分类名字变了')
  const emptyType = rebuiltManifest.types.find((type) => String(type.id) === session.emptyTypeId)
  assert.ok(emptyType !== undefined, '⑤ 重建后改名空分类丢了')
  assert.equal(String(emptyType.name), RENAMED_EMPTY_TYPE, '⑤ 重建后改名空分类名字变了')

  // 全部行重建后落点不变。
  for (const row of rebuilt.experiences) {
    assert.equal(preRelById.get(String(row.id)), familyRelPath(String(row.typeId || 'ty_other'), familyOf(row)), `⑤ 重建后 ${row.id} 落点变了`)
  }
  // 本轮记录/改族的关键行在重建后保持最终状态。
  for (const id of session.recordIds) {
    const row = rebuilt.experiences.find((candidate) => String(candidate.id) === id)
    assert.ok(row !== undefined, `⑤ 重建后缺本轮记录 ${id}`)
    const expectedFamily = session.familyChecks.filter((check) => check.id === id).slice(-1)[0]?.newFamily || session.recordFamilies.get(id)
    if (expectedFamily !== undefined) assert.equal(familyOf(row), expectedFamily, `⑤ 重建后 ${id} 族键变了`)
  }
  // 旧 buckets 不被最终重建触碰。
  for (const name of session.legacyNames) assert.equal(sha256File(path.join(dir, 'buckets', name)), legacyHashes.get(name), `⑤ 最终重建改写了旧桶 ${name}`)

  // 子进程重读与当前进程全等。
  const childRead = runChild(dir, 'read', {})
  assert.equal(childRead.experiences.length, rebuilt.experiences.length, `⑤ 子进程读到 ${childRead.experiences.length} 行，应为 ${rebuilt.experiences.length}`)
  const childById = new Map(childRead.experiences.map((row) => [String(row.id), JSON.stringify(row)]))
  const readProblems = []
  for (const row of rebuilt.experiences) if (childById.get(String(row.id)) !== JSON.stringify(row)) readProblems.push(String(row.id))
  assert.deepEqual(readProblems.slice(0, 10), [], `⑤ 子进程重读的内容与当前进程不一致：${readProblems.slice(0, 10).join(',')}`)
  assert.deepEqual(childRead.types.map((type) => `${type.id}:${type.name}`).sort(), preTypes.map((type) => `${type.id}:${type.name}`).sort(), '⑤ 子进程读到的类型目录不一致')
  assert.equal(childRead.buckets.length, rebuiltManifest.buckets.length, '⑤ 子进程读到的族文件数不一致')

  session.rebuilt = { store: rebuilt, manifest: rebuiltManifest }
  console.log(`[r14-realuse] ⑤ 子进程写 1 条后 cached read 可见；删 manifest 重建：${expectedTotal} 条逐行 JSON 全等；${rebuiltManifest.buckets.length} 族、${rebuiltManifest.types.length} 分类；${emptiedStillGone.length} 个被搬空族文件不复活；合并/删除分类目录不复活；子进程重读全等；旧 ${session.legacyNames.length} 桶逐字节不变`)
})

/* ---------------------------------------------------------------- ⑥ */

test('⑥ 全程真实库只读：23 个数据文件 sha256 前后一致，真实库仍 schema 2 / 无 library/', () => {
  const realDataAfter = snapshotRealData()
  assert.equal(realDataAfter.count, realDataBefore.count, `真实库数据文件数变了：${realDataBefore.count} → ${realDataAfter.count}`)
  assert.equal(realDataAfter.digest, realDataBefore.digest, '真实库 23 个数据文件的 sha256 摘要变了')
  assert.deepEqual(realDataAfter.files, realDataBefore.files, '真实库有数据文件内容被改动')
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, '真实库里出现了迁移产物 library/')
  const realManifest = readJson(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(Number(realManifest.schema), 2, '真实库 manifest 被迁移成了 schema 3')
  assert.equal(realManifest.layout, undefined, '真实库 manifest 出现了 layout:family')
  console.log(`[r14-realuse] ⑥ 真实库 ${realDataAfter.count} 个数据文件 sha256 前后一致；digest=${realDataAfter.digest.slice(0, 16)}…；无 library/，manifest 仍是 schema 2`)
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
