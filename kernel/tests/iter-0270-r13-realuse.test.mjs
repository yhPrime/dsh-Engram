/**
 * 0.27.0 P0 · R13 · 模拟真实使用（真实库只读复本）
 *
 * 本轮判据与 R12 的分工（R12 已覆盖：迁移前后逐行一致、12 分类五重对账、200 条意图双窗口召回、
 * 20 条连记 + 5 次改族、删 manifest 重建全字段、23 个真实库文件 sha256）：R13 只补 R12 没走到的
 * **真实使用路径**，不重复它的断言写法：
 *
 *   ① 迁移后 12 分类逐一快照之外，新增：
 *      - 迁移**保留旧 buckets**（回退证据）：20 个旧桶文件和迁移前逐字节一致；
 *      - 迁移后 `--dry-run` 整树逐字节不变；
 *      - **重跑迁移幂等**：行、族文件、`_index`/`_type` 字节不变（用户重复执行不损坏）；
 *      - `engram_type list`（只读 manifest 的目录路径）与 `stats.tasksByType`/行重算一致；
 *      - `readStore({cache:true})` 与无缓存读取一致。
 *   ② 200 条真实意图召回：**子进程（全新模块状态）**与当前进程结果逐条全等；随后对 20 条
 *      调用 `mark:true`，验证只有 `retrievals` 变化、增量恰好等于该证据在 20 次结果里的出现次数、
 *      未命中分类的族文件/`_index` 字节不动、usage 精确 +400。
 *   ③ 20 条连记 + 5 次改族 + **真实行分类纠正**：
 *      - 连记覆盖「显式族 / 动作标签推导 / 空格 / 斜杠 / emoji / 非法字符 / >40 码点长族 /
 *        labels-only / 未分族 / 无 typeName（ty_other）/ 新分类随记录创建 / expectedOutcome 预测误差 /
 *        artifacts+dimensions」；
 *      - 每条记录后立即 `all:true` 自召回，必须翻到自己；
 *      - 5 次改族中 3 次改的是**迁移来的真实行**（含未分族搬出、单行族搬空），旧族文件消失/剩行数正确；
 *      - 2 次把同一真实行**改分类**再改回（hits +1、同 id、族键保留、只动两个分类的数据文件）。
 *   ④ 类型管理（真实库已迁移后）：create（空分类 created 目录）→ rename → 删 manifest 重建后
 *      空分类仍存活且名字正确 → assign 两条真实行进空分类 → merge 进既有分类（源目录消失）→
 *      create+delete（目录消失）。每步五类元数据/磁盘/缓存一致。
 *   ⑤ 删 manifest 最终重建：本轮所有写后的 396 条逐行 JSON 全等；**子进程重读**与当前进程全等；
 *      `readStore({cache:true})` 与无缓存一致；被搬空的族文件不复活；合并/删除的分类目录不复活；
 *      新分类/改名分类保留；族数据文件逐字节不变。
 *   ⑥ 全程真实库只读：23 个数据文件 sha256 前后一致，真实库仍 schema 2 / 无 library/。
 *
 * 明确不列入判据（R5~R12 已登记限制 / 设计口径，非本轮缺陷）：
 *   - 并发读窗口可能抛错需重试、锁忙降级不校验 hash、`_index` 双指纹缺失、typeId 含 `/` 的极端目录反查；
 *   - R4-C03 / R3-18 历史边界；事务化后已过时的旧「部分提交」用例；
 *   - 重建后 `manifest.types[].description/createdAt/source` 与 `clusters[].description` 不保证保留；
 *   - `stats.byType[*].topTokens` / `topEntities` 是预算内可裁剪提示；
 *   - `_index.families` / `manifest.types` 数组顺序（缓存顺序）。
 *
 * 纪律：不 commit、不改版本号、不改 kernel/ui/client 源码；真实库只读，所有写入只在 os.tmpdir() 复本。
 *
 * Run: node --test kernel/tests/iter-0270-r13-realuse.test.mjs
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
const SESSION_ID = 'sess-0270-r13-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/r13realuse' } } } }

const REAL_DATA_FILES = 23
const REAL_RECALL_TARGET = 200
const MARK_SAMPLE = 20
const RECORD_COUNT = 20
const FAMILY_CHANGE_COUNT = 5
const RECORD_SHARED_FAMILY = 'R13记录族·共享'
const RECORD_SINGLE_FAMILY = 'R13记录族·甲'
const RECORD_EXISTING_FAMILY = 'R13记录族·戊'
const LONG_FAMILY = 'R13超长族名·'.repeat(8) // 8 × 6 = 48 个码点，必须截 40 + 全名 hash
const LONG_FAMILY_HEAD_CP = 40
const NEW_TYPE_NAME = 'R13探索新分类'
const EMPTY_TYPE_NAME = 'R13空分类·甲'
const EMPTY_TYPE_RENAMED = 'R13空分类·乙'
const TEMP_TYPE_NAME = 'R13待删分类'

const tmpDirs = new Set()
const session = {
  dir: null,
  migratedTotal: 0,
  migratedTypes: 0,
  migratedBuckets: 0,
  realRowsById: new Map(),
  recordIds: [],
  recordFamilies: new Map(),
  familyChecks: [],
  emptiedFiles: new Set(),
  retypedIds: [],
  mergedTypeIds: [],
  deletedTypeIds: [],
  newTypeId: '',
  renamedTypeId: '',
  rebuilt: null,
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

/** 整棵目录树逐文件 sha256（相对路径 → hash），用于「dry-run 一个字节都不该动」。 */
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

/** `_index.json` 的结构化视图（families 按文件名排序，数组顺序不参与比较）。 */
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
        latestTs: String(entry.latestTs || ''),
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

/** 真实库 → os.tmpdir() 只读复本（只复制库数据，不复制 skills/备份/日志/锁）。 */
function copyRealLibrary(tag) {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在或缺 manifest.json：${REAL_DIR}`)
  const dir = newTempDir(`exp0270-r13-${tag}-`)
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
    cwd: 'C:/work/r13realuse',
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

/** 磁盘 ↔ 读库全局对账：id 唯一、每行恰好落一个族文件、全部 12/13 分类逐一快照。 */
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

/** stats 计数 + 任务数与行重算一致（口径按 typeStatsOfRows：visible 行、taskId 去重）。 */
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
  const tools = makeToolsFor(dir)
  const list = toolOf(tools, 'engram_type').execute({ action: 'list' }, EXEC)
  assert.ok(Array.isArray(list.types), `${label}：engram_type list 没有 types`)
  const expected = new Map(manifest.types.map((type) => [String(type.id), Number((manifest.stats && manifest.stats.tasksByType && manifest.stats.tasksByType[type.id]) || 0)]))
  for (const item of list.types) {
    assert.equal(Number(item.count), expected.get(String(item.id)) ?? 0, `${label}：engram_type list 的 ${item.name} count 与 stats.tasksByType 不一致`)
  }
}

/** 有缓存读与无缓存读必须一致（真实控制台走 cache:true）。 */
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

/** 记录/改族会合法改动的字段（其余字段必须一个不变）。 */
const RECORD_MUTABLE_FIELDS = new Set([
  'hits', 'lastSeenAt', 'outcome', 'G', 'GOutcome', 'step_rewards', 'verdict', 'verdictAt', 'decidedBy',
  'family', 'history', 'feedback', 'feedback_log', 'expectedG', 'predictionError', 'retired_at', 'retired_reason',
  'revived_at', 'deleted_at', 'superseded_by', 'supersedes',
])

/* ---------------------------------------------------------------- 子进程助手 */

/**
 * 跑一个**全新 Node 进程**读同一份复本：
 *   mode=recall：按给定 intents/limits 召回，返回每条候选的 evidence[0].id；
 *   mode=read：返回 readStore 的 experiences 与 manifest 的 types/buckets 摘要。
 * 用来验证「重启/另一个会话进程」读到的结果与当前进程全等，排除模块级缓存的错觉。
 */
function runChild(dir, mode, payload) {
  const helperDir = newTempDir('exp0270-r13-child-')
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
} else {
  const intents = ${JSON.stringify(payload.intents)}
  const limits = ${JSON.stringify(payload.limits)}
  const tools = createTools({ ...ENGINE_CONFIG_DEFAULTS, dataDir: dir, sessionsRoot: dir + '/sessions', cwd: 'C:/work/r13realuse', autoBind: false }, (definition) => definition)
  const recall = tools.find((tool) => tool.name === 'engram_recall')
  const results = []
  for (let i = 0; i < intents.length; i += 1) {
    const out = recall.execute({ intent: intents[i], limit: limits[i] }, { agent: { id: 'sess-0270-r13-child', session: { header: { cwd: 'C:/work/r13realuse' } } } })
    results.push((out.candidates || []).map((candidate) => {
      const evidence = candidate && Array.isArray(candidate.evidence) ? candidate.evidence[0] : null
      return evidence && typeof evidence.id === 'string' ? evidence.id : null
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
  console.log(`[r13-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r13-realuse] 真实库数据文件 ${realDataBefore.count} 个，digest=${realDataBefore.digest.slice(0, 16)}…`)
})

/* ---------------------------------------------------------------- ① */

test('① 迁移后 12 分类逐一快照 + 旧桶保留 + dry-run 零写盘 + 重跑迁移幂等 + 只读目录/缓存一致', { timeout: 900000 }, () => {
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

  // 12 分类逐一独立快照 + 只读目录路径 + 缓存。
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

  // dry-run：整树逐字节不变。
  const digestBeforeDry = treeDigest(dir)
  const dry = runMigrate(dir, ['--dry-run'])
  assert.equal(dry.status, 0, `dry-run 退出码 ${dry.status}：${dry.stderr}`)
  assert.equal(treeDigest(dir), digestBeforeDry, '① --dry-run 改动了库（读路径自愈写盘）')

  // 重跑迁移：行与族文件/索引元数据字节不变（幂等）。
  const rowsBeforeRerun = new Map(store.experiences.map((row) => [String(row.id), JSON.stringify(row)]))
  const dataBeforeRerun = snapshotFamilyData(dir, manifest)
  const indexBeforeRerun = new Map(manifest.types.map((type) => [String(type.id), indexViewOf(dir, String(type.id))]))
  const rerun = runMigrate(dir)
  assert.equal(rerun.status, 0, `重跑迁移退出码 ${rerun.status}：${rerun.stderr}`)
  assert.match(rerun.stdout, /一致性校验通过（0 差异）/, '重跑迁移一致性校验没通过')
  const storeRerun = readStore(dir)
  const manifestRerun = readManifest(dir)
  assert.equal(storeRerun.experiences.length, rowsBeforeRerun.size, '重跑迁移后条数变了')
  for (const row of storeRerun.experiences) {
    assert.equal(JSON.stringify(row), rowsBeforeRerun.get(String(row.id)), `重跑迁移改写了行 ${row.id}`)
  }
  assert.deepEqual(snapshotFamilyData(dir, manifestRerun), dataBeforeRerun, '重跑迁移改写了族数据文件')
  for (const type of manifestRerun.types) {
    assert.deepEqual(indexViewOf(dir, String(type.id)), indexBeforeRerun.get(String(type.id)), `重跑迁移改写了 _index ${type.id}`)
  }
  assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, '重跑迁移后 manifest 与磁盘不一致')

  session.dir = dir
  session.migratedTotal = store.experiences.length
  session.migratedTypes = manifest.types.length
  session.migratedBuckets = manifest.buckets.length
  session.afterMigrate = { store, manifest }
  for (const row of beforeStore.experiences) session.realRowsById.set(String(row.id), row)
  console.log(`[r13-realuse] ① 迁移后 ${session.migratedTotal} 条 / ${session.migratedBuckets} 族 / ${manifest.types.length} 分类；12 分类快照：${summary.join('；')}`)
  console.log(`[r13-realuse] ① 旧 buckets ${legacyNames.length} 个逐字节保留；dry-run 整树不变；重跑迁移行/族文件/_index 全等；engram_type list 与缓存读一致`)
})

/* ---------------------------------------------------------------- ② */

test(`② ${REAL_RECALL_TARGET} 条真实意图：子进程与当前进程结果全等；mark 只加 retrievals 且增量精确`, { timeout: 900000 }, () => {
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

  // 子进程先在干净库上跑 200 条（只追加 usage）。
  const usageBefore = readUsage(dir, 50000).length
  const dataBefore = snapshotFamilyData(dir, manifest)
  const childResults = runChild(dir, 'recall', { intents, limits })
  assert.equal(childResults.length, REAL_RECALL_TARGET, `子进程返回 ${childResults.length} 条结果，应为 ${REAL_RECALL_TARGET}`)
  assert.equal(readUsage(dir, 50000).length - usageBefore, REAL_RECALL_TARGET, `子进程 ${REAL_RECALL_TARGET} 次召回应追加 ${REAL_RECALL_TARGET} 行 usage`)
  // 子进程只写 usage：族数据、manifest、_index 都不得动。
  assert.deepEqual(snapshotFamilyData(dir, readManifest(dir)), dataBefore, '子进程召回改写了族数据文件')
  assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, '子进程召回后 manifest 与磁盘不一致')

  // 当前进程用 mark:true 跑同一批：候选顺序必须与子进程全等，同时记 retrievals。
  const tools = makeToolsFor(dir)
  const recall = toolOf(tools, 'engram_recall')
  const mutatedBefore = new Map(readStore(dir).experiences.map((row) => [String(row.id), JSON.parse(JSON.stringify(row))]))
  const dataBeforeMark = snapshotFamilyData(dir, readManifest(dir))
  const metaBeforeMark = snapshotTypeMeta(dir, readManifest(dir))
  const indexBeforeMark = new Map(readManifest(dir).types.map((type) => [String(type.id), indexViewOf(dir, String(type.id))]))
  const usageBeforeMark = readUsage(dir, 50000).length
  const localResults = []
  const occurrences = new Map()
  let markedTotal = 0
  const emptyCalls = []
  for (let i = 0; i < REAL_RECALL_TARGET; i += 1) {
    let out
    try {
      out = recall.execute({ intent: intents[i], limit: limits[i], mark: true }, EXEC)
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
    const distinct = new Set(ids)
    assert.equal(Number(out.marked || 0), distinct.size, `第 ${i + 1} 条 marked=${out.marked} 与去重证据数 ${distinct.size} 不一致`)
    markedTotal += Number(out.marked || 0)
    for (const id of distinct) occurrences.set(id, (occurrences.get(id) || 0) + 1)
  }
  const sequenceMismatch = localResults
    .map((ids, index) => (JSON.stringify(ids) === JSON.stringify(childResults[index]) ? null : `第 ${index + 1} 条：${ids.join(',')} ≠ ${childResults[index].join(',')}`))
    .filter(Boolean)
  assert.deepEqual(sequenceMismatch.slice(0, 10), [], `子进程与当前进程的召回结果不一致（${sequenceMismatch.length} 条）：\n- ${sequenceMismatch.slice(0, 10).join('\n- ')}`)
  assert.ok(markedTotal > 0, '200 条召回一条证据都没标到（mark:true 没生效）')
  assert.ok(occurrences.size > 0, '预期 retrievals 命中集合为空')

  // 只有 retrievals 变化，且增量 = 该证据在 200 次结果里出现的次数。
  const mutatedAfter = readStore(dir)
  assert.equal(mutatedAfter.experiences.length, mutatedBefore.size, 'mark 后条数变了')
  const changedProblems = []
  const markedTypes = new Set()
  for (const row of mutatedAfter.experiences) {
    const before = mutatedBefore.get(String(row.id))
    assert.ok(before !== undefined, `mark 后出现新行 ${row.id}`)
    const changed = changedFieldNames(before, row)
    const expected = occurrences.get(String(row.id)) || 0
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

  // 只允许命中分类的族数据变化；未命中分类族文件与全部 _index/_type 字节不变。
  // 命中分类的 _index 允许 families 数组顺序变化（局部写按族名排序），但结构化视图必须不变。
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
    if (markedTypes.has(typeId)) {
      // 命中分类的族文件内容变了 → _index 的 hash/bytes 必须跟着更新；只要求布局/计数不变。
      assert.deepEqual(layoutViewOf(indexViewOf(dir, typeId)), layoutViewOf(indexBeforeMark.get(typeId)), `mark 改了命中分类 ${typeId} 的 _index 布局/计数`)
    } else {
      assert.deepEqual(metaAfterMark.get(typeId), metaBeforeMark.get(typeId), `mark 改写了未命中分类 ${typeId} 的 _index/_type`)
    }
  }
  assert.equal(readUsage(dir, 50000).length - usageBeforeMark, REAL_RECALL_TARGET, `mark 的 ${REAL_RECALL_TARGET} 次召回应追加 ${REAL_RECALL_TARGET} 行 usage`)
  assert.equal(readStore(dir).experiences.length, session.migratedTotal, '② 召回后总条数变了')
  assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, '② mark 后 manifest 与磁盘不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '② mark 后不应登记重复 id')
  assertNoLeftovers(dir, '② mark 后')
  assertCacheFresh(dir, '② mark 后')
  assertStatsMatchRows(readManifest(dir), readStore(dir), '② mark 后')

  console.log(`[r13-realuse] ② ${REAL_RECALL_TARGET} 条：子进程/当前进程候选顺序全等；0 候选 ${emptyCalls.length} 次；mark 命中 ${occurrences.size} 条证据（${markedTypes.size} 个分类），总 marked=${markedTotal}`)
  console.log('[r13-realuse] ② 只有 retrievals 变化且增量精确；未命中分类族文件/全部 _index/_type 字节不变；usage 精确 +400')
})

/* ---------------------------------------------------------------- ③ */

test(`③ 连记 ${RECORD_COUNT} 条 + ${FAMILY_CHANGE_COUNT} 次改族（含真实行/未分族/单行族）+ 真实行分类纠正`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const before = readStore(dir)
  const beforeManifest = readManifest(dir)
  assert.equal(before.experiences.length, session.migratedTotal, '③ 前置条数不对')
  const existingTypes = beforeManifest.types.filter((type) => String(type.id) !== 'ty_other')
  const otherType = beforeManifest.types.find((type) => String(type.id) === 'ty_other')
  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const usageBefore = readUsage(dir, 50000).length
  const ourIds = new Set()
  let dataBaseline = snapshotFamilyData(dir, beforeManifest)

  /* ---- 20 条连续记录的形态计划（索引一旦变化，下面「只动预期分类」的判据会立刻抓到） ---- */
  const RECORD_PLAN = Array.from({ length: RECORD_COUNT }, (_, i) => {
    if (i === 0) return { family: RECORD_SINGLE_FAMILY }
    if (i <= 3) return { family: `R13记录族·单${i}` }
    if ([4, 5, 10, 15].includes(i)) return { family: RECORD_SHARED_FAMILY }
    if (i === 6) return { family: LONG_FAMILY, longFamily: true }
    if (i === 7) return { derived: true }
    if (i === 8) return { unfiled: true }
    if (i === 9) return { newType: true, family: 'R13记录族·新类' }
    if (i === 11) return { labelsOnly: true }
    if (i === 12) return { family: 'R13记录族·预测', partial: true }
    if (i === 13) return { family: 'R13记录族·器物', artifacts: true }
    if (i === 14) return { noType: true, family: 'R13记录族·无类' }
    return { family: RECORD_EXISTING_FAMILY }
  })

  /* ---- 20 条连续记录 ---- */
  for (let i = 0; i < RECORD_COUNT; i += 1) {
    const plan = RECORD_PLAN[i]
    const type = existingTypes[i % existingTypes.length]
    const useNewType = plan.newType === true
    const noType = plan.noType === true
    const typeName = useNewType ? NEW_TYPE_NAME : (noType ? undefined : String(type.name))
    const derivedFamily = plan.derived === true
    const labelsOnly = plan.labelsOnly === true
    const unfiled = plan.unfiled === true
    const explicitFamily = plan.family
    const expectedFamily = derivedFamily || labelsOnly ? '校验' : (unfiled ? UNFILED_FAMILY : explicitFamily)
    const args = {
      intent: `R13 连记第 ${i + 1} 条：${typeName || '未分类'} 的真实用途记录 ${i}`,
      action: `R13连记动作${i}`,
      outcome: plan.partial ? 'partial' : 'success',
      context: unfiled ? undefined : ['代码', '校验'],
    }
    if (labelsOnly) {
      args.labels = ['代码', '校验']
      delete args.context
    }
    if (typeName !== undefined) args.typeName = typeName
    if (explicitFamily !== undefined) args.family = explicitFamily
    if (plan.partial) args.expectedOutcome = 'success'
    if (plan.artifacts) {
      args.artifacts = ['kernel/engine.js']
      args.dimensions = ['布局']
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
    ourIds.add(String(out.id))
    if (useNewType) {
      assert.equal(out.typeCreated, true, `第 ${i + 1} 条应按需创建新分类`)
      session.newTypeId = String(readStore(dir).experiences.find((row) => String(row.id) === String(out.id)).typeId)
    }
    if (noType) assert.match(String(out.typeWarning || ''), /未分类/u, `第 ${i + 1} 条无 typeName 应提示未分类，实际 ${out.typeWarning}`)

    const current = readStore(dir)
    const currentManifest = readManifest(dir)
    const row = current.experiences.find((candidate) => String(candidate.id) === String(out.id))
    assert.ok(row !== undefined, `第 ${i + 1} 条读回缺行`)
    const expectedTypeId = noType ? String(otherType.id) : (useNewType ? session.newTypeId : String(type.id))
    assert.equal(String(row.typeId), expectedTypeId, `第 ${i + 1} 条 typeId 落错`)
    assert.equal(familyOf(row), expectedFamily, `第 ${i + 1} 条族键落错：${familyOf(row)} ≠ ${expectedFamily}`)
    if (i === 12) {
      assert.equal(Number(row.expectedG), scoreOf('success'), '第 13 条 expectedG 应为 success 的基准回报')
      assert.ok(Number(row.predictionError) < 0, `第 13 条预测误差应为负，实际 ${row.predictionError}`)
    }
    if (i === 13) {
      assert.deepEqual(row.artifacts, ['kernel/engine.js'], '第 14 条 artifacts 没落盘')
      assert.deepEqual(row.dimensions, ['布局'], '第 14 条 dimensions 没落盘')
    }
    // 每条记录后立即 all:true 自召回，必须翻到自己（记录 → 召回的真实闭环）。
    const hit = toolOf(makeToolsFor(dir), 'engram_recall').execute({ intent: String(row.intent), all: true, limit: 8 }, EXEC)
    assert.ok((hit.candidates || []).some((candidate) => (candidate.evidence || [])[0] && String(candidate.evidence[0].id) === String(row.id)), `第 ${i + 1} 条记录后 all:true 召回翻不到自己`)
    assert.equal(readUsage(dir, 50000).length - usageBefore, (i + 1) * 2, `第 ${i + 1} 条记录 + 自召回应各追加 1 行 usage`)
    const currentManifest2 = readManifest(dir)
    const changed = changedMapKeys(dataBaseline, snapshotFamilyData(dir, currentManifest2))
    assert.deepEqual(changed, [expectedTypeId], `第 ${i + 1} 条改了无关分类的族文件：${changed.join(',')}（预期 ${expectedTypeId}）`)
    assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, `第 ${i + 1} 条后 manifest 与磁盘不一致`)
    assert.equal(readManifestFile(dir).duplicates, undefined, `第 ${i + 1} 条后不应登记重复 id`)
    session.recordFamilies.set(String(row.id), expectedFamily)
    dataBaseline = snapshotFamilyData(dir, currentManifest2)
  }
  session.recordIds = [...ourIds]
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
    assert.equal(familyOf(rowNow), family, `${label}：族键应为 ${family}，实际 ${familyOf(rowNow)}`)
    assert.equal(Number(rowNow.hits), Number(beforeRow.hits) + 1, `${label}：hits 应 +1`)
    const allowed = new Set(RECORD_MUTABLE_FIELDS)
    const unexpected = changedFieldNames(beforeRow, rowNow).filter((field) => !allowed.has(field))
    assert.deepEqual(unexpected, [], `${label}：改族改动了非预期字段 ${unexpected.join(',')}`)
    assert.deepEqual(changedMapKeys(dataBefore, snapshotFamilyData(dir, currentManifest)), [typeId], `${label}：动了别的分类数据文件`)
    const remaining = current.experiences.filter((row) => String(row.typeId) === typeId && familyOf(row) === oldFamily).length
    if (oldCount === 1 && family !== oldFamily) {
      assert.equal(fs.existsSync(path.join(dir, oldRel)), false, `${label}：旧族搬空但文件还在 ${oldRel}`)
      session.emptiedFiles.add(oldRel)
    } else if (family !== oldFamily) {
      assert.ok(fs.existsSync(path.join(dir, oldRel)), `${label}：旧族还有行但文件不见了 ${oldRel}`)
      assert.equal(readRows(path.join(dir, oldRel)).length, remaining, `${label}：旧族文件行数应为 ${remaining}`)
    }
    const newCountAfter = current.experiences.filter((row) => String(row.typeId) === typeId && familyOf(row) === family).length
    assert.equal(newCountAfter, newCountBefore + (family === oldFamily ? 0 : 1), `${label}：新族行数不对`)
    assert.ok(fs.existsSync(path.join(dir, newRel)), `${label}：新族文件不存在 ${newRel}`)
    assert.ok(readRows(path.join(dir, newRel)).some((row) => String(row.id) === String(rowId)), `${label}：行不在新族文件`)
    if (oldFamily === UNFILED_FAMILY || family === UNFILED_FAMILY) {
      const afterIndex = readJson(path.join(familyDirOf(dir, typeId), '_index.json'))
      const expectedUnfiled = current.experiences.filter((row) => String(row.typeId) === typeId && familyOf(row) === UNFILED_FAMILY).length
      assert.equal(Number(afterIndex.unfiled), expectedUnfiled, `${label}：_index.unfiled 与行不一致`)
      if (family !== oldFamily) assert.equal(Number(afterIndex.unfiled), Number(beforeIndex.unfiled) + (family === UNFILED_FAMILY ? 1 : -1), `${label}：_index.unfiled 变化不对`)
    }
    assertTypeSnapshot(dir, currentManifest, current, typeId, label)
    assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, `${label}：manifest 与磁盘不一致`)
    session.familyChecks.push({ id: String(rowId), typeId, oldFamily, newFamily: family, oldRel, label })
    return current
  }

  let pre = readStore(dir)
  // ①② 本轮新行：共享族搬出两条（先留 2 行；一条搬进既有族）。
  changeFamily(session.recordIds[4], 'R13改族·甲', '新行共享族搬走')
  changeFamily(session.recordIds[5], RECORD_EXISTING_FAMILY, '新行搬进既有族')
  // ③④⑤ 真实迁移行：命名族 → 新族；未分族 → 新族；单行族搬空。
  const usedIds = new Set([...session.recordIds.slice(4, 6)])
  pre = readStore(dir)
  const realNamed = pre.experiences.find((row) => !row.deleted_at && !row.superseded_by && !row.retired_at
    && String(row.intent || '').trim() !== '' && !ourIds.has(String(row.id)) && !usedIds.has(String(row.id))
    && familyOf(row) !== UNFILED_FAMILY
    && pre.experiences.filter((other) => String(other.typeId) === String(row.typeId) && familyOf(other) === familyOf(row)).length > 1)
  assert.ok(realNamed !== undefined, '③ 找不到「真实行 + 多行族」目标')
  changeFamily(realNamed.id, 'R13改族·乙', '真实行命名族搬走')
  usedIds.add(String(realNamed.id))
  pre = readStore(dir)
  const realUnfiled = pre.experiences.find((row) => !row.deleted_at && !row.superseded_by && !row.retired_at
    && String(row.intent || '').trim() !== '' && !ourIds.has(String(row.id)) && !usedIds.has(String(row.id))
    && familyOf(row) === UNFILED_FAMILY
    && pre.experiences.filter((other) => String(other.typeId) === String(row.typeId) && familyOf(other) === UNFILED_FAMILY).length > 1)
  assert.ok(realUnfiled !== undefined, '③ 找不到「真实未分族行」目标')
  changeFamily(realUnfiled.id, 'R13改族·丙', '真实未分族行搬出')
  usedIds.add(String(realUnfiled.id))
  pre = readStore(dir)
  const realSingle = pre.experiences.find((row) => !row.deleted_at && !row.superseded_by && !row.retired_at
    && String(row.intent || '').trim() !== '' && !ourIds.has(String(row.id)) && !usedIds.has(String(row.id))
    && familyOf(row) !== UNFILED_FAMILY
    && pre.experiences.filter((other) => String(other.typeId) === String(row.typeId) && familyOf(other) === familyOf(row)).length === 1)
  const lastTarget = realSingle !== undefined ? realSingle : pre.experiences.find((row) => String(row.id) === String(session.recordIds[0]))
  assert.ok(lastTarget !== undefined, '③ 找不到「真实单行族」目标（且没有本轮新行可兜底）')
  changeFamily(lastTarget.id, 'R13改族·丁', '单行族搬空')
  usedIds.add(String(lastTarget.id))
  assert.equal(session.familyChecks.length, FAMILY_CHANGE_COUNT, `③ 改族次数应为 ${FAMILY_CHANGE_COUNT}，实际 ${session.familyChecks.length}`)
  assert.ok(session.familyChecks.some((check) => check.oldFamily === UNFILED_FAMILY), '③ 5 次改族必须覆盖「未分族搬出」')

  /* ---- 真实行分类纠正：同 intent/action 换 typeName，应就地改类型 ---- */
  const retype = (rowId, targetTypeName, label) => {
    const preStore = readStore(dir)
    const preManifest = readManifest(dir)
    const beforeRow = preStore.experiences.find((row) => String(row.id) === String(rowId))
    assert.ok(beforeRow !== undefined, `${label}：找不到行`)
    const oldTypeId = String(beforeRow.typeId)
    const targetType = preManifest.types.find((type) => String(type.name) === String(targetTypeName))
    assert.ok(targetType !== undefined, `${label}：目标分类不存在 ${targetTypeName}`)
    assert.notEqual(String(targetType.id), oldTypeId, `${label}：目标分类与原来相同`)
    const oldFamily = familyOf(beforeRow)
    const dataBefore = snapshotFamilyData(dir, preManifest)
    const out = toolOf(makeToolsFor(dir), 'engram_record').execute({
      intent: beforeRow.intent,
      action: beforeRow.action,
      outcome: beforeRow.outcome || 'success',
      typeName: targetTypeName,
    }, EXEC)
    assert.equal(out.action, 'updated', `${label}：应就地改类型，实际 ${out.action}`)
    assert.equal(String(out.id), String(rowId), `${label}：改类型落到了另一条`)
    const current = readStore(dir)
    const currentManifest = readManifest(dir)
    const rowNow = current.experiences.find((row) => String(row.id) === String(rowId))
    assert.equal(String(rowNow.typeId), String(targetType.id), `${label}：typeId 没改成目标分类`)
    assert.equal(String(rowNow.typeName), String(targetType.name), `${label}：typeName 没改`)
    assert.equal(familyOf(rowNow), oldFamily, `${label}：分类纠正不应改族键`)
    assert.equal(Number(rowNow.hits), Number(beforeRow.hits) + 1, `${label}：hits 应 +1`)
    const allowed = new Set([...RECORD_MUTABLE_FIELDS, 'typeId', 'typeName'])
    const unexpected = changedFieldNames(beforeRow, rowNow).filter((field) => !allowed.has(field))
    assert.deepEqual(unexpected, [], `${label}：改类型改动了非预期字段 ${unexpected.join(',')}`)
    assert.deepEqual(changedMapKeys(dataBefore, snapshotFamilyData(dir, currentManifest)).sort(), [oldTypeId, String(targetType.id)].sort(), `${label}：应只动新旧两个分类的数据文件`)
    assert.equal(current.experiences.length, preStore.experiences.length, `${label}：改类型不应增删条数`)
    assertTypeSnapshot(dir, currentManifest, current, String(targetType.id), label)
    assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, `${label}：manifest 与磁盘不一致`)
    return { rowNow, oldTypeId, targetTypeId: String(targetType.id), oldFamily }
  }

  pre = readStore(dir)
  const retypeTarget = pre.experiences.find((row) => !row.deleted_at && !row.superseded_by && !row.retired_at
    && String(row.intent || '').trim() !== '' && !usedIds.has(String(row.id)) && !ourIds.has(String(row.id))
    && (row.kind || 'task') === 'task' && (row.taskId === undefined || row.taskId === null || row.taskId === '' || row.taskId === row.id)
    && String(row.typeId) !== 'ty_other'
    && (Number(row.GOutcome) >= 0 || ['accepted', 'success', 'partial'].includes(String(row.outcome))))
  assert.ok(retypeTarget !== undefined, '③ 找不到可做分类纠正的真实行')
  const otherBusiness = pre.types.find((type) => String(type.id) !== String(retypeTarget.typeId) && String(type.id) !== 'ty_other')
  assert.ok(otherBusiness !== undefined, '③ 找不到第二个业务分类')
  retype(retypeTarget.id, otherBusiness.name, '真实行分类纠正·去')
  session.retypedIds.push(String(retypeTarget.id))
  retype(retypeTarget.id, retypeTarget.typeName, '真实行分类纠正·回')
  const finalStore = readStore(dir)
  const finalManifest = readManifest(dir)
  assert.equal(finalStore.experiences.length, session.migratedTotal + RECORD_COUNT, '③ 分类纠正不应改变总条数')
  assertStatsMatchRows(finalManifest, finalStore, '③ 收尾')
  assertDiskMatchesStore(dir, finalManifest, finalStore, '③ 收尾')
  assertTypeListCounts(dir, finalManifest, '③ 收尾')
  assertCacheFresh(dir, '③ 收尾')
  assertNoLeftovers(dir, '③ 收尾')
  assert.deepEqual(finalManifest.types.filter((type) => String(type.name) === NEW_TYPE_NAME).map((type) => String(type.id)), [session.newTypeId], '③ 新分类没有写进 manifest')

  console.log(`[r13-realuse] ③ 连记 ${RECORD_COUNT} 条（新分类/推导族/labels-only/未分族/无 typeName/长族/预测误差/artifacts+dimensions）+ ${FAMILY_CHANGE_COUNT} 次改族（含 3 条真实行、1 次未分族搬出、1 次单行族搬空）+ 真实行分类纠正往返：${finalStore.experiences.length} 条 / ${finalManifest.types.length} 分类 / ${finalManifest.buckets.length} 族`)
})

/* ---------------------------------------------------------------- ④ */

test('④ 迁移后的真实库做类型管理：create/rename/assign/merge/delete + 中途删 manifest 重建不丢空分类', { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const type = toolOf(makeToolsFor(dir), 'engram_type')
  const before = readStore(dir)
  const beforeManifest = readManifest(dir)

  // create：空分类目录 + created:true + manifest 声明。
  const created = type.execute({ action: 'create', name: EMPTY_TYPE_NAME }, EXEC)
  assert.equal(created.action, 'create')
  session.renamedTypeId = String(created.typeId)
  const afterCreateStore = readStore(dir)
  const afterCreateManifest = readManifest(dir)
  assert.equal(afterCreateManifest.types.length, beforeManifest.types.length + 1, '④ create 后分类数应 +1')
  assert.equal(rowsOfType(afterCreateStore, session.renamedTypeId).length, 0, '④ 新分类应为空')
  const createdDir = familyDirOf(dir, session.renamedTypeId)
  assert.ok(fs.existsSync(createdDir), '④ 新分类目录不存在')
  const createdIndex = readJson(path.join(createdDir, '_index.json'))
  assert.equal(createdIndex.created, true, '④ 空分类 _index 应带 created:true')
  assert.equal(Number(createdIndex.total), 0, '④ 空分类 total 应为 0')
  assert.deepEqual(fs.readdirSync(createdDir).filter((name) => name.toLowerCase().endsWith('.jsonl')), [], '④ 空分类不应有族文件')
  assertTypeSnapshot(dir, afterCreateManifest, afterCreateStore, session.renamedTypeId, '④ create')

  // rename：目录不搬，_type.json/manifest 名字更新。
  const renamed = type.execute({ action: 'rename', name: EMPTY_TYPE_NAME, newName: EMPTY_TYPE_RENAMED }, EXEC)
  assert.equal(renamed.action, 'rename')
  assert.equal(String(renamed.to), EMPTY_TYPE_RENAMED)
  const renamedManifest = readManifest(dir)
  assert.equal(String(renamedManifest.types.find((item) => String(item.id) === session.renamedTypeId).name), EMPTY_TYPE_RENAMED, '④ rename 后 manifest 名字没更新')
  assert.equal(String(readJson(path.join(createdDir, '_type.json')).name), EMPTY_TYPE_RENAMED, '④ rename 后 _type.json 名字没更新')
  assert.ok(fs.existsSync(createdDir), '④ rename 不应搬动 typeId 目录')
  assertCacheFresh(dir, '④ rename')

  // 中途删 manifest 重建：空分类必须靠 created 目录存活。
  const preRebuild = readStore(dir)
  fs.rmSync(path.join(dir, 'manifest.json'))
  const rebuilt = readStore(dir)
  const rebuiltManifest = readManifest(dir)
  assertRowsEqualById(rebuilt, preRebuild, '④ 删 manifest 重建（空分类）')
  const emptyAfterRebuild = rebuiltManifest.types.find((item) => String(item.id) === session.renamedTypeId)
  assert.ok(emptyAfterRebuild !== undefined, '④ 重建后显式创建的空分类丢失了')
  assert.equal(String(emptyAfterRebuild.name), EMPTY_TYPE_RENAMED, '④ 重建后空分类名字丢了')
  assert.equal(readJson(path.join(createdDir, '_index.json')).created, true, '④ 重建后空分类 created 标记丢了')
  assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, '④ 空分类重建后 manifest 与磁盘不一致')

  // assign 两条真实行进入空分类：created 撤掉、族文件落盘。
  // 选行时避开 merge 目标分类（否则目标行数先 -1 再 +2，计数判据会变成 +1，与 assign→merge 的净效果不符）。
  const targetName = '办公'
  const targetType = rebuiltManifest.types.find((item) => String(item.name) === targetName)
  assert.ok(targetType !== undefined, '④ merge 目标分类不存在')
  const assignRows = readStore(dir).experiences
    .filter((row) => !row.deleted_at && !row.superseded_by && !row.retired_at
      && String(row.id) !== '' && String(row.typeId) !== session.renamedTypeId && String(row.typeId) !== 'ty_other'
      && String(row.typeId) !== String(targetType.id) && String(row.typeId) !== String(session.newTypeId))
    .slice(0, 2)
  assert.equal(assignRows.length, 2, '④ 找不到两条可 assign 的真实行')
  for (const row of assignRows) {
    const out = type.execute({ action: 'assign', name: EMPTY_TYPE_RENAMED, id: row.id }, EXEC)
    assert.equal(out.action, 'assign')
    assert.equal(out.changed, true, `④ assign ${row.id} 没生效`)
  }
  const afterAssignStore = readStore(dir)
  const afterAssignManifest = readManifest(dir)
  assert.equal(rowsOfType(afterAssignStore, session.renamedTypeId).length, 2, '④ assign 后应有 2 行')
  assert.notEqual(readJson(path.join(createdDir, '_index.json')).created, true, '④ 非空分类仍带 created:true')
  assert.equal(Number(readJson(path.join(createdDir, '_index.json')).total), 2, '④ assign 后 _index.total 应为 2')
  assertTypeSnapshot(dir, afterAssignManifest, afterAssignStore, session.renamedTypeId, '④ assign')
  assert.equal(afterAssignStore.experiences.length, before.experiences.length, '④ assign 不应改变总条数')

  // merge 进既有分类：源目录消失、行改挂目标。
  const targetCountBefore = rowsOfType(afterAssignStore, targetType.id).length
  const merged = type.execute({ action: 'merge', names: [EMPTY_TYPE_RENAMED], newName: targetName }, EXEC)
  assert.equal(merged.action, 'merge')
  assert.equal(Number(merged.moved), 2, '④ merge 应搬 2 行')
  const afterMergeStore = readStore(dir)
  const afterMergeManifest = readManifest(dir)
  assert.equal(fs.existsSync(createdDir), false, '④ merge 后源分类目录没删')
  assert.equal(afterMergeManifest.types.some((item) => String(item.id) === session.renamedTypeId), false, '④ merge 后源分类仍在 manifest')
  assert.equal(rowsOfType(afterMergeStore, targetType.id).length, targetCountBefore + 2, '④ merge 后目标分类行数不对')
  assert.equal(afterMergeStore.experiences.length, before.experiences.length, '④ merge 不应改变总条数')
  assertTypeSnapshot(dir, afterMergeManifest, afterMergeStore, String(targetType.id), '④ merge 目标')
  assertStatsMatchRows(afterMergeManifest, afterMergeStore, '④ merge')
  session.mergedTypeIds.push(session.renamedTypeId)

  // create + delete：空分类目录必须消失。
  const temp = type.execute({ action: 'create', name: TEMP_TYPE_NAME }, EXEC)
  const tempId = String(temp.typeId)
  assert.ok(fs.existsSync(familyDirOf(dir, tempId)), '④ 待删分类目录没建')
  const deleted = type.execute({ action: 'delete', name: TEMP_TYPE_NAME }, EXEC)
  assert.equal(deleted.action, 'delete')
  const afterDeleteManifest = readManifest(dir)
  assert.equal(afterDeleteManifest.types.some((item) => String(item.id) === tempId), false, '④ delete 后分类仍在 manifest')
  assert.equal(fs.existsSync(familyDirOf(dir, tempId)), false, '④ delete 后分类目录没删')
  assert.equal(readStore(dir).experiences.length, before.experiences.length, '④ delete 不应改变总条数')
  session.deletedTypeIds.push(tempId)
  assertTypeListCounts(dir, afterDeleteManifest, '④ delete')
  assertCacheFresh(dir, '④ delete')
  assertNoLeftovers(dir, '④ delete')

  // library 下不应出现幽灵分类目录（manifest 声明的分类之外）。
  const expectedDirs = new Set(afterDeleteManifest.types.map((item) => path.basename(familyDirOf(dir, String(item.id))).toLowerCase()))
  const actualDirs = fs.readdirSync(path.join(dir, 'library')).filter((name) => !name.startsWith('.') && fs.statSync(path.join(dir, 'library', name)).isDirectory())
  const ghosts = actualDirs.filter((name) => !expectedDirs.has(name.toLowerCase()))
  assert.deepEqual(ghosts, [], `④ library 下有幽灵分类目录：${ghosts.join(',')}`)

  console.log(`[r13-realuse] ④ create/rename/assign/merge/delete 全过：空分类经删 manifest 重建仍存活（created 目录），assign 后 created 撤掉，merge 源目录消失，delete 目录消失；分类数 ${beforeManifest.types.length} → ${afterDeleteManifest.types.length}`)
})

/* ---------------------------------------------------------------- ⑤ */

test('⑤ 删 manifest 最终重建：本轮写后逐行全等、子进程/缓存读一致、被搬空族与合并分类不复活', { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const preDeletion = readStore(dir)
  const preManifest = readManifest(dir)
  const expectedTotal = session.migratedTotal + RECORD_COUNT
  assert.equal(preDeletion.experiences.length, expectedTotal, `⑤ 前置条数不对：${preDeletion.experiences.length}`)
  const preData = snapshotFamilyData(dir, preManifest)
  const preTypes = typeView(preManifest)
  const preIndexViews = new Map(preManifest.types.map((type) => [String(type.id), readJson(path.join(familyDirOf(dir, String(type.id)), '_index.json'))]))
  const preRelById = new Map()
  for (const row of preDeletion.experiences) {
    const rel = familyRelPath(String(row.typeId || 'ty_other'), familyOf(row))
    const diskRows = readRows(path.join(dir, rel))
    assert.ok(diskRows.some((item) => String(item.id) === String(row.id)), `⑤ 前置：${row.id} 不在族键推导文件 ${rel}`)
    preRelById.set(String(row.id), rel)
  }
  // 被搬空且未复用的旧族文件：重建后不能复活。
  const emptiedStillGone = [...session.emptiedFiles].filter((rel) => !fs.existsSync(path.join(dir, rel)))
  assert.ok(emptiedStillGone.length > 0, '⑤ 夹具：应至少有一个被搬空的旧族文件')
  const usageBefore = readUsage(dir, 50000).length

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

  // 族数据文件逐字节不变；`_index` 视图结构不变（families 顺序不比）。
  assert.deepEqual(snapshotFamilyData(dir, rebuiltManifest), preData, '⑤ 重建改写了族数据文件')
  for (const type of rebuiltManifest.types) {
    const view = readJson(path.join(familyDirOf(dir, String(type.id)), '_index.json'))
    const pre = preIndexViews.get(String(type.id))
    assert.equal(Number(view.total), Number(pre.total), `⑤ ${type.id} 重建后 _index.total 变了`)
    assert.equal(Number(view.unfiled), Number(pre.unfiled), `⑤ ${type.id} 重建后 _index.unfiled 变了`)
    assert.deepEqual(
      (view.families || []).map((entry) => ({ file: String(entry.file), count: Number(entry.count), hash: String(entry.hash) })).sort((left, right) => left.file.localeCompare(right.file)),
      (pre.families || []).map((entry) => ({ file: String(entry.file), count: Number(entry.count), hash: String(entry.hash) })).sort((left, right) => left.file.localeCompare(right.file)),
      `⑤ ${type.id} 重建后 _index.families 变了`,
    )
  }

  // 被搬空的族文件不复活；合并/删除的分类目录不复活。
  for (const rel of emptiedStillGone) assert.equal(fs.existsSync(path.join(dir, rel)), false, `⑤ 重建后已搬空的旧族文件复活：${rel}`)
  for (const typeId of [...session.mergedTypeIds, ...session.deletedTypeIds]) {
    assert.equal(fs.existsSync(familyDirOf(dir, typeId)), false, `⑤ 重建后已合并/删除的分类目录复活：${typeId}`)
    assert.equal(rebuiltManifest.types.some((type) => String(type.id) === typeId), false, `⑤ 重建后已合并/删除的分类写回 manifest：${typeId}`)
  }
  // 新分类/改名分类/空分类链：新分类保留；assign 后已 merge 的空分类不复活；id→name 与重建前一致。
  const newType = rebuiltManifest.types.find((type) => String(type.id) === session.newTypeId)
  assert.ok(newType !== undefined, '⑤ 重建后随记录创建的新分类丢了')
  assert.equal(String(newType.name), NEW_TYPE_NAME, '⑤ 重建后新分类名字变了')
  assert.deepEqual(typeView(rebuiltManifest), preTypes, '⑤ 重建后类型目录变了')

  // 全部行重建后落点不变。
  for (const row of rebuilt.experiences) {
    assert.equal(preRelById.get(String(row.id)), familyRelPath(String(row.typeId || 'ty_other'), familyOf(row)), `⑤ 重建后 ${row.id} 落点变了`)
  }
  // 本轮记录/改族/分类纠正的关键行在重建后保持最终状态。
  for (const id of session.recordIds) {
    const row = rebuilt.experiences.find((candidate) => String(candidate.id) === id)
    assert.ok(row !== undefined, `⑤ 重建后缺本轮记录 ${id}`)
    const expectedFamily = session.familyChecks.filter((check) => check.id === id).slice(-1)[0]?.newFamily || session.recordFamilies.get(id)
    if (expectedFamily !== undefined) assert.equal(familyOf(row), expectedFamily, `⑤ 重建后 ${id} 族键变了`)
  }
  const retyped = rebuilt.experiences.find((row) => String(row.id) === String(session.retypedIds[0]))
  assert.ok(retyped !== undefined, '⑤ 重建后缺分类纠正行')
  assert.equal(String(retyped.typeId), String(preDeletion.experiences.find((row) => String(row.id) === String(session.retypedIds[0])).typeId), '⑤ 重建后分类纠正行 typeId 变了')

  // 子进程重读与当前进程全等（全新进程，排除缓存/模块状态）。
  const childRead = runChild(dir, 'read', {})
  assert.equal(childRead.experiences.length, rebuilt.experiences.length, `⑤ 子进程读到 ${childRead.experiences.length} 行，应为 ${rebuilt.experiences.length}`)
  const childById = new Map(childRead.experiences.map((row) => [String(row.id), JSON.stringify(row)]))
  const readProblems = []
  for (const row of rebuilt.experiences) {
    if (childById.get(String(row.id)) !== JSON.stringify(row)) readProblems.push(String(row.id))
  }
  assert.deepEqual(readProblems.slice(0, 10), [], `⑤ 子进程重读的内容与当前进程不一致：${readProblems.slice(0, 10).join(',')}`)
  assert.deepEqual(childRead.types.map((type) => `${type.id}:${type.name}`).sort(), preTypes.map((type) => `${type.id}:${type.name}`).sort(), '⑤ 子进程读到的类型目录不一致')
  assert.equal(childRead.buckets.length, rebuiltManifest.buckets.length, '⑤ 子进程读到的族文件数不一致')

  session.rebuilt = { store: rebuilt, manifest: rebuiltManifest }
  console.log(`[r13-realuse] ⑤ 删 manifest 重建：${expectedTotal} 条逐行 JSON 全等；${rebuiltManifest.buckets.length} 族、${rebuiltManifest.types.length} 分类、stats/任务数一致；子进程重读与当前进程全等、缓存读一致；${emptiedStillGone.length} 个被搬空族文件不复活；合并/删除分类目录不复活`)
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
  console.log(`[r13-realuse] ⑥ 真实库 ${realDataAfter.count} 个数据文件 sha256 前后一致；digest=${realDataAfter.digest.slice(0, 16)}…；无 library/，manifest 仍是 schema 2`)
})

/* ---------------------------------------------------------------- ⑦ */

test('⑦ 重记「从未反馈」的行不应凭空写 feedback_log: []（R9 只修了 feedback 对象，空日志仍被无条件落盘）', { timeout: 300000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const beforeStore = readStore(dir)
  const target = beforeStore.experiences.find((row) => !row.deleted_at && !row.superseded_by && !row.retired_at
    && !Object.hasOwn(row, 'feedback_log')
    && session.realRowsById.has(String(row.id))
    && (row.kind || 'task') === 'task'
    && (row.taskId === undefined || row.taskId === null || row.taskId === '' || row.taskId === row.id)
    && String(row.intent || '').trim() !== '')
  assert.ok(target !== undefined, '⑦ 找不到「从未反馈」的真实迁移行（夹具异常）')
  const beforeJson = JSON.stringify(target)
  const out = toolOf(makeToolsFor(dir), 'engram_record').execute({
    intent: target.intent,
    action: target.action,
    outcome: target.outcome || 'success',
    typeName: target.typeName,
  }, EXEC)
  assert.equal(out.action, 'updated', `⑦ 重记应就地更新，实际 ${out.action}`)
  const after = readStore(dir).experiences.find((row) => String(row.id) === String(target.id))
  assert.ok(after !== undefined, '⑦ 重记后读不到该行')
  assert.equal(Number(after.hits), Number(target.hits) + 1, '⑦ 重记应 hits +1')
  assert.equal(Object.hasOwn(after, 'feedback'), false, '⑦ 重记给从未反馈的行凭空造了 feedback 对象（R9 已修，不应回退）')
  assert.equal(
    Object.hasOwn(after, 'feedback_log'),
    false,
    `⑦ 重记给从未反馈的行凭空写了 feedback_log=${JSON.stringify(after.feedback_log)}（R9 只修了 feedback，syncDerivedFeedback 仍无条件写空数组）\n- 重记前：${beforeJson.slice(0, 400)}\n- 重记后：${JSON.stringify(after).slice(0, 400)}`,
  )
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

