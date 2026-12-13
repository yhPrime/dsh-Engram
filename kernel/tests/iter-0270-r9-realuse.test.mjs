/**
 * 0.27.0 P0 · R9 · 模拟真实使用：真实库只读复本上的「迁移 → 逐柜快照 → 真实召回 → 连记/改族 → 类型整理」
 *
 * 被测：0.27.0 P0 分族存储（HEAD d01f76f；R1~R8 累计修 59 缺陷）。
 * 布局：`library/<typeId 清洗>/<族~sha1前8>[.N].jsonl` + `_type.json` / `_index.json`；
 * manifest schema 3 / layout "family"。
 *
 * 与 R8 realuse（12 分类只读快照 / 300 条 all:true 召回 / 30 条连记 / 5 个自造族改族 / 23 文件哈希）
 * **不重复的角度**：
 *   ① 迁移后 12 个分类逐一快照，并在每个分类里**各写 1 条新经验（新族）**：
 *      每轮要求「只动本轮分类」——其余 11 个分类目录（含 _type/_index）逐字节不变；
 *      12 轮后 12 条逐条落对族文件，manifest/_index/stats 与磁盘一致。
 *      （R8 ① 只读；这里测的是真实「每天往某个档案柜加一条」的写局部性。）
 *   ② 200 条**真实意图的默认召回**（不传 all，两个窗口实例，limit 1/2/3/5/8 交错）：
 *      候选证据必须在库且可见、同结果不重复、覆盖全部 11 个可见分类；
 *      只追加 200 行 usage，manifest/library 一字节不变。
 *      （R8 ② 用的是 all:true 全库检索；这里测模型真实会走的默认路由。）
 *   ③ 连续 15 条记录（真实 12 分类 + 新族）+ 3 次改族（两个「该族最后一行搬走」+ 一个「族还有余行」）
 *      + 删 manifest 原地重建：401 条逐条 JSON 全等；并把「改族后立刻看盘」的
 *      manifest↔磁盘一致性作为硬断言——这是 R8 改族用例没有覆盖的「清空族」路径。
 *   ④ 真实使用里的类型整理：rename / create 空分类 / merge / delete 后删 manifest 重建，
 *      行 id 集合不丢、空分类仍保留、被并/被删目录消失。
 *   ⑤ 真实使用里的外来目录：`library/` 下用户自己的目录（如「我的笔记」）在 engram_type rename 后
 *      必须还在（R7-D1 口径：非分类目录不读也不删；这里从**写路径**复核）。
 *   ⑥ 全程真实库只读：23 个数据文件 sha256 前后一致，真实库仍是无 library/ 的 schema 2。
 *
 * 纪律：
 *   - 不 commit、不改版本号、不改 kernel/ui/client 源码；
 *   - 真实库只读，所有写入都发生在 os.tmpdir() 复本；
 *   - 只用公开入口（readStore / readManifest / readManifestFile / readUsage /
 *     readShardRecordsOfTypes / shardsMismatch / storage* / familyOf / familyRelPath /
 *     familyDirOf / createTools / 迁移 CLI / engram_record / engram_recall / engram_type）。
 *
 * Run: node --test kernel/tests/iter-0270-r9-realuse.test.mjs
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
const SESSION_ID = 'sess-0270-r9-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/r9realuse' } } } }
const ANOTHER_EXEC = { agent: { id: 'sess-0270-r9-realuse-window2', session: { header: { cwd: 'C:/work/r9realuse2' } } } }
const BASE_COPY_FILES = ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']

/** 迁移后的已知口径（真实库 374 行；R7/R8/R9 实测一致）。 */
const MIGRATED_TOTAL = 374
const MIGRATED_BUCKETS = 41
const MIGRATED_TYPES = 12
const RECALL_COUNT = 200
const RECALL_LIMITS = [1, 2, 3, 5, 8]
const RECORD_COUNT = 15

/**
 * ③ 的 15 条连续记录：覆盖真实 12 个分类，意图/做法互不相同（避免被 upsert 合并/取代）。
 * 第 12 条显式 `typeName: '未分类'`：真实模型分不出主分类时也会这样写，走 ty_other。
 */
const RECORD_CASES = [
  { typeName: '开发', intent: 'R9 在开发档案柜核对两阶段写入失败时的临时文件回滚路径', action: 'R9DevTwoPhaseRollback', family: 'R9连记族1' },
  { typeName: '办公', intent: 'R9 把办公分类里的交叉表导出结果做成一份验收样例', action: 'R9OfficeCrossTableExport', family: 'R9连记族2' },
  { typeName: '项目', intent: 'R9 给项目分类记录一次依赖顺序调整后的提交核对', action: 'R9ProjectDependencyOrder', family: 'R9连记族3' },
  { typeName: '运维', intent: 'R9 给运维分类补一条磁盘告警恢复后的回归步骤', action: 'R9OpsDiskAlertRecovery', family: 'R9连记族4' },
  { typeName: '系统', intent: 'R9 在系统分类记录一次锁文件清理后的读写验证', action: 'R9SystemLockCleanup', family: 'R9连记族1' },
  { typeName: '内容', intent: 'R9 给内容分类记录一次长文分节后的目录校验', action: 'R9ContentSectionToc', family: 'R9连记族2' },
  { typeName: '网络 / 心跳', intent: 'R9 在网络心跳分类记录一次断线重连后的健康检查', action: 'R9NetworkReconnectHealth', family: 'R9连记族3' },
  { typeName: '验收 / 判据', intent: 'R9 给验收判据分类记录一次边界用例的补充', action: 'R9AcceptanceBoundaryCase', family: 'R9连记族4' },
  { typeName: '工作台整理', intent: 'R9 在工作台整理分类记录一次交接清单更新', action: 'R9WorkbenchHandoffList', family: 'R9连记族1' },
  { typeName: '测试迭代', intent: 'R9 在测试迭代分类记录一次回归轮次排序', action: 'R9IterationRoundOrder', family: 'R9连记族2' },
  { typeName: '测试与验收', intent: 'R9 在测试与验收分类记录一次抽样复核', action: 'R9TestSampleReview', family: 'R9连记族3' },
  { typeName: '未分类', intent: 'R9 记录一条暂时分不出主分类的经验待后续归档', action: 'R9UnfiledPendingArchive', family: 'R9连记族4' },
  { typeName: '开发', intent: 'R9 在开发分类记录一次依赖升级后的兼容性检查', action: 'R9DevDependencyCompat', family: 'R9连记族1' },
  { typeName: '办公', intent: 'R9 在办公分类记录一次演示文稿母版替换', action: 'R9OfficeSlideMasterSwap', family: 'R9连记族2' },
  { typeName: '项目', intent: 'R9 在项目分类记录一次里程碑偏差复盘', action: 'R9ProjectMilestoneReview', family: 'R9连记族3' },
]

/**
 * ③ 的 3 次改族：
 *   - 内容「未分族」只有 1 行：搬走后旧族文件必须删除（清空族）；
 *   - 验收 / 判据「未分族」只有 1 行：搬进既有「验收」族，旧族文件必须删除（清空族）；
 *   - 开发「校验」还有多行：搬走 1 行，旧族文件保留剩余行。
 * 前两个是「清空族」，正是 R8 ④ 没覆盖的路径（R8 的未分族轮次留了 4 行）。
 */
const FAMILY_CHANGES = [
  { label: '内容：未分族最后一行搬进全新族', typeName: '内容', oldFamily: '未分族', targetFamily: 'R9内容族' },
  { label: '验收 / 判据：未分族最后一行并入既有「验收」族', typeName: '验收 / 判据', oldFamily: '未分族', targetFamily: '验收' },
  { label: '开发：从多行「校验」族搬走一行到全新族', typeName: '开发', oldFamily: '校验', targetFamily: 'R9开发族' },
]

const tmpDirs = new Set()
const session = { dir: null, rows: 0 }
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

/** 真实库的 23 个数据文件：manifest + tag-registry + usage(.1) + buckets/*.jsonl。 */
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

/** 真实库 → os.tmpdir() 只读复本（只复制库数据，不复制 skills/备份/日志）。 */
function copyRealLibrary(tag) {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在或缺 manifest.json：${REAL_DIR}`)
  const dir = newTempDir(`exp0270-r9-${tag}-`)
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

function runMigrate(dir) {
  return spawnSync(process.execPath, [MIGRATE_TOOL, '--data-dir', dir], {
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  })
}

function makeToolsFor(dataDir) {
  return createTools({
    ...ENGINE_CONFIG_DEFAULTS,
    dataDir,
    sessionsRoot: path.join(dataDir, 'sessions'),
    cwd: 'C:/work/r9realuse',
    autoBind: false,
  }, (definition) => definition)
}

function toolOf(tools, name) {
  const tool = tools.find((candidate) => candidate.name === name)
  assert.ok(tool, `工具面里没有 ${name}`)
  return tool
}

function migrateFresh(tag) {
  const dir = copyRealLibrary(tag)
  const result = runMigrate(dir)
  assert.equal(result.status, 0, `迁移退出码 ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.match(result.stdout, /一致性校验通过（0 差异）/, `迁移一致性校验没通过：\n${result.stdout}\n${result.stderr}`)
  return dir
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

function idTypeIdMap(store) {
  return new Map(store.experiences.map((row) => [String(row.id), String(row.typeId || 'ty_other')]))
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

/** 校验一个分类的 `_index.json` 与 manifest 分桶、磁盘族文件逐个一致（count/bytes/hash）。 */
function assertFamilyIndexMatchesDisk(dataDir, manifest, typeId, rowsOfThisType, label) {
  const typeDir = familyDirOf(dataDir, typeId)
  const indexFile = path.join(typeDir, '_index.json')
  assert.ok(fs.existsSync(indexFile), `${label}：${typeId} 缺 _index.json`)
  const index = readJson(indexFile)
  assert.equal(Number(index.total), rowsOfThisType.length, `${label}：${typeId} _index.total=${index.total}，实际 ${rowsOfThisType.length}`)
  assert.equal(
    Number(index.unfiled),
    rowsOfThisType.filter((row) => familyOf(row) === '未分族').length,
    `${label}：${typeId} _index.unfiled 与实际未分族行数不一致`,
  )
  const buckets = manifest.buckets.filter((bucket) => String(bucket.typeId) === String(typeId))
  assert.equal(index.families.length, buckets.length, `${label}：${typeId} _index.families=${index.families.length}，manifest 分桶 ${buckets.length}`)
  const indexByFile = new Map(index.families.map((entry) => [path.basename(String(entry.file || '')), entry]))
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
  }
  const diskNames = fs.readdirSync(typeDir).filter((name) => name.toLowerCase().endsWith('.jsonl')).sort()
  assert.deepEqual(diskNames, [...indexByFile.keys()].sort(), `${label}：${typeId} 磁盘族文件与 _index 声明不一致`)
  const typeMeta = readJson(path.join(typeDir, '_type.json'))
  assert.equal(String(typeMeta.typeId), String(typeId), `${label}：${typeId} _type.json typeId 不一致`)
  const expectedName = typeNameMap(manifest).get(String(typeId))
  assert.equal(String(typeMeta.name), String(expectedName), `${label}：${typeId} _type.json 名字与 manifest 不一致`)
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

/** 12 个分类目录逐一快照（相对路径 → sha256）。 */
function snapshotTypeDirs(dataDir, manifest) {
  return new Map(manifest.types.map((type) => [String(type.id), snapshotTree(familyDirOf(dataDir, String(type.id)))]))
}

function changedTypeDirs(before, now) {
  const changed = []
  for (const [typeId, snapshot] of before) {
    if (JSON.stringify(now.get(typeId)) !== JSON.stringify(snapshot)) changed.push(typeId)
  }
  return changed
}

/** stats 的计数口径（topTokens/topEntities 是预算可裁剪的提示数组，另算）。 */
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
    topEntities: stats.topEntities,
  }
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

/* ---------------------------------------------------------------- 前置 */

before(() => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, `前置：真实库应还没迁移（不该有 library/）：${REAL_DIR}`)
  const realManifest = readJson(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(Number(realManifest.schema), 2, `前置：真实库 schema 应为 2，实际 ${realManifest.schema}`)
  assert.equal(realManifest.layout, undefined, `前置：真实库不应有 layout，实际 ${realManifest.layout}`)
  realDataBefore = snapshotRealData()
  assert.equal(realDataBefore.count, 23, `前置：真实库数据文件应为 23 个，实际 ${realDataBefore.count}：${Object.keys(realDataBefore.files).join(', ')}`)
  console.log(`[r9-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r9-realuse] 真实库数据文件 ${realDataBefore.count} 个，digest=${realDataBefore.digest.slice(0, 16)}…`)
})

/* ---------------------------------------------------------------- ① */

test('① 迁移后 12 个分类逐一快照：每个分类各记 1 条新族经验，只动本轮分类，其余 11 个目录逐字节不变', { timeout: 600000 }, () => {
  const dir = migrateFresh('catalog')
  const store = readStore(dir)
  const manifest = readManifest(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL, `迁移后应为 ${MIGRATED_TOTAL} 条，实际 ${store.experiences.length}`)
  assert.equal(manifest.buckets.length, MIGRATED_BUCKETS, `迁移后应为 ${MIGRATED_BUCKETS} 桶，实际 ${manifest.buckets.length}`)
  assert.equal(manifest.layout, FAMILY_LAYOUT, `迁移后 layout 应为 family，实际 ${manifest.layout}`)
  assert.equal(manifest.schema, FAMILY_SCHEMA, `迁移后 schema 应为 ${FAMILY_SCHEMA}，实际 ${manifest.schema}`)
  assert.equal(manifest.types.length, MIGRATED_TYPES, `迁移后应是 ${MIGRATED_TYPES} 个分类，实际 ${manifest.types.length}`)
  for (const type of manifest.types) {
    assert.ok(rowsOfType(store, type.id).length > 0, `迁移后分类 ${type.id}（${type.name}）应是非空分类（真实库 12 类都有行）`)
  }

  // 12 个分类目录逐一快照（含 _type.json/_index.json），作为「只动本轮分类」的基线。
  let baseline = snapshotTypeDirs(dir, manifest)
  assert.equal(baseline.size, MIGRATED_TYPES, '快照的分类数不对')
  const touchedDirChanged = []
  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const usageBefore = readUsage(dir, 20000).length
  const newIds = []
  const summary = []

  let round = 0
  for (const type of manifest.types) {
    round += 1
    const typeId = String(type.id)
    const typeName = String(type.name)
    const family = `R9巡检族${round}`
    let out
    try {
      out = record.execute({
        intent: `R9 巡检第 ${round} 个档案柜：在 ${typeName} 分类写一条新族经验并核对柜门边界`,
        action: `R9巡检落盘${round}`,
        outcome: 'success',
        typeName,
        context: ['代码', '校验'],
        family,
      }, EXEC)
    } catch (error) {
      assert.fail(`engram_record 崩溃（第 ${round} 个分类「${typeName}」）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `engram_record 没返回回执（${typeName}）`)
    assert.equal(out.action, 'added', `全新意图应新增（${typeName}）：${out.action}`)
    assert.equal(String(out.typeName), typeName, `记录落到别的分类（${typeName} → ${out.typeName}）`)
    assert.ok(typeof out.id === 'string' && out.id !== '', `回执缺 id（${typeName}）`)
    newIds.push(String(out.id))

    const current = readStore(dir)
    const row = current.experiences.find((candidate) => String(candidate.id) === String(out.id))
    assert.ok(row !== undefined, `读回缺少刚记录的 id：${out.id}`)
    assert.equal(String(row.typeId), typeId, `新记录 typeId 落错：${row.typeId} ≠ ${typeId}（${typeName}）`)
    assert.equal(familyOf(row), family, `新记录族键落错：${familyOf(row)} ≠ ${family}（${typeName}）`)
    const rel = familyRelPath(typeId, family)
    assert.ok(fs.existsSync(path.join(dir, rel)), `族文件不存在：${rel}（${typeName}）`)
    assert.ok(readRows(path.join(dir, rel)).some((diskRow) => String(diskRow.id) === String(out.id)), `族文件里没有新记录：${rel}`)
    assertFamilyIndexMatchesDisk(dir, readManifest(dir), typeId, rowsOfType(current, typeId), `① 第 ${round} 轮（${typeName}）`)
    const raw = readManifestFile(dir)
    assert.equal(shardsMismatch(dir, raw), false, `① 第 ${round} 轮（${typeName}）记录后 manifest 与磁盘不一致`)
    assert.equal(raw.duplicates, undefined, `① 第 ${round} 轮（${typeName}）不应登记重复 id`)

    // 本轮只允许动本轮分类：其余 11 个分类目录逐字节不变。
    const now = snapshotTypeDirs(dir, readManifest(dir))
    const changed = changedTypeDirs(baseline, now)
    assert.deepEqual(changed, [typeId], `① 第 ${round} 轮（${typeName}）写到了别的分类：${changed.join(', ')}；只应动 ${typeId}`)
    touchedDirChanged.push(typeName)
    baseline = now
    summary.push(`${typeName}:${rowsOfType(current, typeId).length}行`)
  }

  assert.deepEqual(touchedDirChanged.sort(), manifest.types.map((type) => String(type.name)).sort(), '12 个分类应各被本轮记录触及一次')
  assert.equal(newIds.length, 12, `应产生 12 条巡检记录，实际 ${newIds.length}`)
  assert.equal(new Set(newIds).size, 12, '12 条巡检记录的 id 不唯一')
  const after = readStore(dir)
  const afterManifest = readManifest(dir)
  assert.equal(after.experiences.length, MIGRATED_TOTAL + 12, `12 条后应为 ${MIGRATED_TOTAL + 12} 条，实际 ${after.experiences.length}`)
  assert.equal(afterManifest.buckets.length, MIGRATED_BUCKETS + 12, `12 条后应为 ${MIGRATED_BUCKETS + 12} 桶，实际 ${afterManifest.buckets.length}`)
  assertRowsUnchangedById(after, store, '① 12 条巡检记录改写了旧行', new Set(newIds))
  assert.equal(readUsage(dir, 20000).length - usageBefore, 12, '12 条巡检记录应追加 12 行 usage')
  assert.equal(shardsMismatch(dir, afterManifest), false, '① 12 条后 manifest 与 library/ 不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '① 12 条后不应登记重复 id')
  for (const type of afterManifest.types) {
    assertFamilyIndexMatchesDisk(dir, afterManifest, String(type.id), rowsOfType(after, String(type.id)), '① 12 条后')
  }
  assertStatsMatchRows(afterManifest, after, '① 12 条后')
  assertDiskMatchesStore(dir, after, '① 12 条后')

  // 只读一次不应触发自愈：manifest 字节不变。
  const manifestSha = sha256File(path.join(dir, 'manifest.json'))
  readStore(dir)
  readManifest(dir)
  assert.equal(sha256File(path.join(dir, 'manifest.json')), manifestSha, '① 读一次改写了 manifest.json（写路径留下了不自洽状态）')

  session.dir = dir
  session.rows = after.experiences.length
  console.log(`[r9-realuse] ① 迁移后 ${MIGRATED_TOTAL} 条 / ${MIGRATED_BUCKETS} 桶 / ${manifest.types.length} 分类`)
  console.log(`[r9-realuse] ① 12 分类逐一快照 + 各写 1 条新族：${summary.join('；')}`)
  console.log('[r9-realuse] ① 每轮只动本轮分类，其余 11 个目录（含 _type/_index）逐字节不变；12 条后 manifest/library/_index/stats 一致')
})

/* ---------------------------------------------------------------- ② */

test(`② ${RECALL_COUNT} 条真实意图默认召回（不传 all，两个窗口）：候选合法、覆盖 11 个可见分类、只追加 usage`, { timeout: 900000 }, () => {
  // 用独立复本：召回要在「刚迁移、尚未被本文件前面用例写过」的真实库口径上跑，
  // 这样期望的 200 条可见意图 / 11 个可见分类来自真实库本身，不被巡检记录污染。
  const dir = migrateFresh('recall')
  const store = readStore(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL, `② 前置条数不对：${store.experiences.length}，应为 ${MIGRATED_TOTAL}`)
  const visible = visibleExperiences(store).filter((row) => row.verdict !== 'skipped' && String(row.intent || '').trim() !== '')
  assert.equal(visible.length, 200, `真实可见意图应为 200 条，实际 ${visible.length}`)
  const storeIds = new Set(store.experiences.map((row) => String(row.id)))
  const visibleIds = new Set(visible.map((row) => String(row.id)))
  const rowById = new Map(store.experiences.map((row) => [String(row.id), row]))
  const expectedTypes = new Set(visible.map((row) => String(row.typeId || 'ty_other')))
  assert.equal(expectedTypes.size, 11, `真实可见分类应为 11 个，实际 ${expectedTypes.size}`)

  const windowA = makeToolsFor(dir)
  const windowB = makeToolsFor(dir)
  const recallA = toolOf(windowA, 'engram_recall')
  const recallB = toolOf(windowB, 'engram_recall')
  const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
  const treeBefore = snapshotTree(path.join(dir, 'library'))
  const usageBefore = readUsage(dir, 20000).length
  const typeCoverage = new Set()
  let totalCandidates = 0
  const startedAt = Date.now()

  for (let i = 0; i < RECALL_COUNT; i += 1) {
    const source = visible[i % visible.length]
    const intent = String(source.intent)
    const limit = RECALL_LIMITS[i % RECALL_LIMITS.length]
    const tool = i % 2 === 0 ? recallA : recallB
    const exec = i % 2 === 0 ? EXEC : ANOTHER_EXEC
    let out
    try {
      out = tool.execute({ intent, limit }, exec)
    } catch (error) {
      assert.fail(`engram_recall 崩溃（第 ${i + 1} 条「${intent.slice(0, 50)}」）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `召回没有返回对象（第 ${i + 1} 条）`)
    assert.ok(Array.isArray(out.candidates), `召回 candidates 不是数组（第 ${i + 1} 条）`)
    assert.ok(out.candidates.length >= 1, `真实意图默认召回 0 条（第 ${i + 1} 条「${intent.slice(0, 60)}」）`)
    assert.ok(out.candidates.length <= limit, `召回候选超过 limit=${limit}（第 ${i + 1} 条）：${out.candidates.length}`)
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
    totalCandidates += out.candidates.length
  }

  assert.deepEqual(
    [...typeCoverage].sort(),
    [...expectedTypes].sort(),
    `${RECALL_COUNT} 条召回命中的分类面应覆盖全部 ${expectedTypes.size} 个可见分类，实际 ${typeCoverage.size} 个：${[...typeCoverage].join(', ')}`,
  )
  assert.ok(totalCandidates >= RECALL_COUNT, `${RECALL_COUNT} 次召回总候选过少：${totalCandidates}`)

  const usageAfter = readUsage(dir, 20000)
  assert.equal(usageAfter.length - usageBefore, RECALL_COUNT, `${RECALL_COUNT} 次默认召回应追加 ${RECALL_COUNT} 行 usage，实际 ${usageAfter.length - usageBefore}`)
  for (const row of usageAfter.slice(usageBefore)) {
    assert.equal(row.tool, 'engram_recall', `usage 行不是 engram_recall：${JSON.stringify(row).slice(0, 200)}`)
  }
  assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore, '召回改写了 manifest.json')
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), treeBefore, '召回重写了 library/')
  assert.equal(readStore(dir).experiences.length, MIGRATED_TOTAL, '召回后经验条数变了')
  assert.equal(shardsMismatch(dir, readManifest(dir)), false, '召回后 manifest 与 library/ 不一致')

  console.log(`[r9-realuse] ② ${RECALL_COUNT} 条真实意图默认召回（${Date.now() - startedAt}ms），总候选 ${totalCandidates}；覆盖 ${typeCoverage.size} 个可见分类`)
  console.log(`[r9-realuse] ② manifest/library 未改写，usage 只追加 ${RECALL_COUNT} 行`)
})

/* ---------------------------------------------------------------- ③ */

test(`③ 连续 ${RECORD_COUNT} 条记录 + 3 次改族（含 2 次清空族）→ 删 manifest 重建：${MIGRATED_TOTAL + 12 + RECORD_COUNT} 条逐条相等`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const before = readStore(dir)
  const beforeManifest = readManifest(dir)
  const expectedTotal = MIGRATED_TOTAL + 12 + RECORD_COUNT
  assert.equal(before.experiences.length, expectedTotal - RECORD_COUNT, `③ 前置条数不对：${before.experiences.length}`)
  const typeIdByName = new Map(beforeManifest.types.map((type) => [String(type.name), String(type.id)]))
  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const usageBefore = readUsage(dir, 20000).length

  // 15 条连续记录：真实 12 分类 + 新族，显式 typeName，走分族局部写。
  const receipts = []
  for (let i = 0; i < RECORD_COUNT; i += 1) {
    const item = RECORD_CASES[i]
    let out
    try {
      out = record.execute({
        intent: item.intent,
        action: item.action,
        outcome: 'success',
        typeName: item.typeName,
        context: ['代码', '校验'],
        family: item.family,
      }, EXEC)
    } catch (error) {
      assert.fail(`engram_record 崩溃（第 ${i + 1} 条「${item.intent.slice(0, 40)}」）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `engram_record 没返回回执（第 ${i + 1} 条）`)
    assert.equal(out.action, 'added', `全新意图应新增（第 ${i + 1} 条）：${out.action}`)
    assert.equal(String(out.typeName), String(item.typeName), `记录落到别的分类（第 ${i + 1} 条）：${out.typeName}`)
    receipts.push(String(out.id))
  }
  assert.equal(new Set(receipts).size, RECORD_COUNT, `${RECORD_COUNT} 条记录拿到了重复 id`)
  const afterRecords = readStore(dir)
  assert.equal(afterRecords.experiences.length, expectedTotal, `${RECORD_COUNT} 条后应为 ${expectedTotal} 条，实际 ${afterRecords.experiences.length}`)
  assertRowsUnchangedById(afterRecords, before, `③ ${RECORD_COUNT} 条记录改写了旧行`, new Set(receipts))
  assert.equal(readUsage(dir, 20000).length - usageBefore, RECORD_COUNT, `${RECORD_COUNT} 条记录应追加 ${RECORD_COUNT} 行 usage`)
  assert.equal(shardsMismatch(dir, readManifestFile(dir)), false, `③ ${RECORD_COUNT} 条记录后 manifest 与磁盘不一致`)

  // 3 次改族：前两个是「该族最后一行搬走」，第三个族还有余行。
  // 记录「改族回执之后、任何读之前」的磁盘状态——写路径必须自洽；若不自洽，下一次读会自愈。
  const familyChecks = []
  for (const change of FAMILY_CHANGES) {
    const pre = readStore(dir)
    const preManifest = readManifest(dir)
    const typeId = typeIdByName.get(change.typeName)
    assert.ok(typeId !== undefined, `③ 找不到分类「${change.typeName}」`)
    const typeRows = rowsOfType(pre, typeId)
    const oldRows = typeRows.filter((row) => familyOf(row) === change.oldFamily)
    assert.ok(oldRows.length > 0, `③ 「${change.typeName}」没有「${change.oldFamily}」族的行`)
    const row = oldRows[0]
    const oldRel = familyRelPath(typeId, change.oldFamily)
    assert.ok(fs.existsSync(path.join(dir, oldRel)), `③ 改族前旧族文件不存在：${oldRel}`)
    const oldRowsOnDisk = readRows(path.join(dir, oldRel))
    assert.equal(oldRowsOnDisk.length, oldRows.length, `③ 改族前旧族文件行数与读库不一致：${oldRel}`)
    const lastOfFamily = oldRows.length === 1
    const hitsBefore = Number(row.hits || 1)
    const totalBefore = pre.experiences.length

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

    // 关键断言素材：回执之后、任何读之前，旧族文件该不该在、manifest 是否与磁盘一致。
    const rawAfter = readManifestFile(dir)
    const ghostExists = fs.existsSync(path.join(dir, oldRel))
    const rawMismatch = shardsMismatch(dir, rawAfter)
    const observed = { ...change, id: String(row.id), lastOfFamily, oldRel, ghostExists, rawMismatch, duplicatesAfterSelfHeal: undefined }

    const changed = readStore(dir)
    const changedManifest = readManifest(dir)
    observed.duplicatesAfterSelfHeal = readManifestFile(dir).duplicates
    assert.equal(changed.experiences.length, totalBefore, `③ ${change.label}：改族不应改变总条数`)
    const changedRow = changed.experiences.find((item) => String(item.id) === String(row.id))
    assert.ok(changedRow !== undefined, `③ ${change.label}：改族后读不到目标行`)
    assert.equal(changedRow.family, change.targetFamily, `③ ${change.label}：改族后族键应为「${change.targetFamily}」，实际「${changedRow.family}」`)
    assert.equal(shardsMismatch(dir, changedManifest), false, `③ ${change.label}：读后 manifest 与磁盘仍不一致`)
    assertFamilyIndexMatchesDisk(dir, changedManifest, typeId, rowsOfType(changed, typeId), `③ ${change.label} 改族后`)
    const targetRel = familyRelPath(typeId, change.targetFamily)
    assert.ok(fs.existsSync(path.join(dir, targetRel)), `③ ${change.label}：目标族文件不存在：${targetRel}`)
    assert.ok(readRows(path.join(dir, targetRel)).some((item) => String(item.id) === String(row.id)), `③ ${change.label}：目标族文件里没有改过去的行`)
    if (lastOfFamily) {
      assert.equal(fs.existsSync(path.join(dir, oldRel)), false, `③ ${change.label}：旧族已搬空，读后文件仍在：${oldRel}`)
    } else {
      const leftOnDisk = readRows(path.join(dir, oldRel))
      assert.equal(leftOnDisk.length, oldRows.length - 1, `③ ${change.label}：旧族应剩 ${oldRows.length - 1} 行，实际 ${leftOnDisk.length}`)
    }
    familyChecks.push(observed)
  }

  const afterChanges = readStore(dir)
  assert.equal(afterChanges.experiences.length, expectedTotal, `③ 3 次改族后总条数应为 ${expectedTotal}，实际 ${afterChanges.experiences.length}`)

  // 删 manifest 原地重建：逐条 JSON 全等（含 15 条新记录和 3 次改族）。
  const preDeletion = readStore(dir)
  const preManifest = readManifest(dir)
  const preLibrarySnapshot = snapshotTree(path.join(dir, 'library'))
  const preFamilyRelById = new Map()
  for (const type of preManifest.types) {
    for (const bucket of preManifest.buckets.filter((item) => String(item.typeId) === String(type.id))) {
      for (const row of readRows(path.join(dir, String(bucket.file)))) preFamilyRelById.set(String(row.id), String(bucket.file))
    }
  }
  fs.rmSync(path.join(dir, 'manifest.json'))
  const rebuilt = readStore(dir)
  const rebuiltManifest = readManifest(dir)
  assert.equal(rebuilt.experiences.length, expectedTotal, `重建后应为 ${expectedTotal} 条，实际 ${rebuilt.experiences.length}`)
  assertRowsEqualById(rebuilt, preDeletion, '③ 删 manifest 后原地重建')
  assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT, '③ 重建后 layout 不是 family')
  assert.equal(rebuiltManifest.schema, FAMILY_SCHEMA, `③ 重建后 schema 不是 ${FAMILY_SCHEMA}`)
  assert.deepEqual(normalizeBuckets(rebuiltManifest), normalizeBuckets(preManifest), '③ 重建后的 buckets 声明与删前不一致')
  assert.deepEqual(typeNameMap(rebuiltManifest), typeNameMap(preManifest), '③ 重建后的类型 id→名称与删前不一致')
  assert.deepEqual(statsCountView(rebuiltManifest.stats), statsCountView(preManifest.stats), '③ 重建后的 stats 计数口径与删前不一致')
  assert.equal(shardsMismatch(dir, rebuiltManifest), false, '③ 重建后 manifest 与 library/ 不一致')
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), preLibrarySnapshot, '③ 重建后 library/ 内容与删前不一致（丢行/改族/多文件/少文件）')
  assert.equal(readManifestFile(dir).duplicates, undefined, '③ 重建后不应登记重复 id')
  for (const type of rebuiltManifest.types) {
    assertFamilyIndexMatchesDisk(dir, rebuiltManifest, String(type.id), rowsOfType(rebuilt, String(type.id)), '③ 删 manifest 重建后')
  }
  assertStatsMatchRows(rebuiltManifest, rebuilt, '③ 删 manifest 重建后')
  assertDiskMatchesStore(dir, rebuilt, '③ 删 manifest 重建后')
  for (const receiptId of receipts) {
    assert.ok(rebuilt.experiences.some((row) => String(row.id) === receiptId), `③ 重建后缺少刚记录的 id：${receiptId}`)
  }
  for (const change of FAMILY_CHANGES) {
    const typeId = typeIdByName.get(change.typeName)
    const observed = familyChecks.find((item) => item.label === change.label)
    const row = rebuilt.experiences.find((item) => String(item.id) === observed.id)
    assert.ok(row !== undefined, `③ 重建后缺少改族行：${observed.id}（${change.label}）`)
    assert.equal(String(row.typeId), String(typeId), `③ 重建后改族行的分类变了：${change.label}`)
    assert.equal(familyOf(row), change.targetFamily, `③ 重建后改族行的族键变了：${change.label} → ${familyOf(row)}`)
    assert.equal(preFamilyRelById.get(String(row.id)), familyRelPath(typeId, change.targetFamily), `③ 重建后改族行落到了别的族文件：${change.label}`)
  }
  session.rows = rebuilt.experiences.length

  // 写路径自洽性（R8 改族用例没覆盖「清空族」）：该族最后一行搬走后，回执返回时旧文件必须已删、
  // manifest 必须仍与磁盘一致；否则下一次读会偷偷自愈（写一次全量），并在 manifest 记下 duplicates。
  const broken = familyChecks
    .filter((item) => item.lastOfFamily && (item.ghostExists || item.rawMismatch))
    .map((item) => `${item.label}：旧族文件 ${item.oldRel} ${item.ghostExists ? '仍存在（幽灵副本）' : '已删'}；回执后 shardsMismatch=${item.rawMismatch}；读后自愈登记 duplicates=${item.duplicatesAfterSelfHeal}`)
  assert.deepEqual(broken, [], `③ 改族清空族后写路径不自洽（下一次读会触发自愈全量写）：\n- ${broken.join('\n- ')}`)

  console.log(`[r9-realuse] ③ 连记 ${RECORD_COUNT} 条 + 3 次改族 → ${expectedTotal} 条；删 manifest 重建后逐条 JSON 全等`)
  console.log(`[r9-realuse] ③ 改族观察：${familyChecks.map((item) => `${item.typeName}「${item.oldFamily}」→「${item.targetFamily}」${item.lastOfFamily ? '（清空族）' : '（族有余行）'}`).join('；')}`)
})

/* ---------------------------------------------------------------- ④ */

test('④ 真实使用里的类型整理：rename / create 空分类 / merge / delete 后删 manifest 重建，行 id 不丢、空分类保留', { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const typeTool = toolOf(makeToolsFor(dir), 'engram_type')
  const before = readStore(dir)
  const beforeManifest = readManifest(dir)
  const beforeIds = new Set(before.experiences.map((row) => String(row.id)))
  const totalBefore = before.experiences.length
  const visibleBefore = visibleRows(before.experiences).length
  const renamedType = beforeManifest.types.find((type) => String(type.name) === '测试与验收')
  assert.ok(renamedType !== undefined, '④ 真实库缺分类「测试与验收」')
  const renamedId = String(renamedType.id)
  const renamedRows = rowsOfType(before, renamedId)

  // 1) rename
  const renamed = typeTool.execute({ action: 'rename', name: '测试与验收', newName: 'R9测试复盘' }, EXEC)
  assert.equal(renamed.to, 'R9测试复盘', `④ rename 目标名不对：${renamed.to}`)
  let store = readStore(dir)
  let manifest = readManifest(dir)
  assert.equal(store.experiences.length, totalBefore, '④ rename 不应改变总条数')
  assert.equal(new Set(store.experiences.map((row) => String(row.id))).size, beforeIds.size, '④ rename 丢行/多行')
  assert.deepEqual([...store.experiences.map((row) => String(row.id))].sort(), [...beforeIds].sort(), '④ rename 行 id 集合变了')
  assert.equal(String(manifest.types.find((type) => String(type.id) === renamedId)?.name), 'R9测试复盘', '④ rename 后 manifest 类型名没同步')
  assert.equal(readJson(path.join(familyDirOf(dir, renamedId), '_type.json')).name, 'R9测试复盘', '④ rename 后 _type.json 名字没同步')
  assert.equal(rowsOfType(store, renamedId).length, renamedRows.length, '④ rename 后该分类行数变了')
  for (const row of rowsOfType(store, renamedId)) assert.equal(row.typeName, 'R9测试复盘', `④ rename 后旧行 typeName 没同步：${row.id}`)
  assert.equal(shardsMismatch(dir, manifest), false, '④ rename 后 manifest 与磁盘不一致')
  const afterRename = store
  console.log('[r9-realuse] ④ rename：类型名/_type.json/行 typeName 同步，行 id 集合不变')

  // 2) create 空分类 → 删 manifest 重建后仍保留
  const created = typeTool.execute({ action: 'create', name: 'R9空分类' }, EXEC)
  const emptyId = String(created.typeId)
  assert.ok(emptyId !== '', '④ create 没返回 typeId')
  store = readStore(dir)
  manifest = readManifest(dir)
  assert.equal(store.experiences.length, totalBefore, '④ create 空分类不应改变总条数')
  assert.ok(manifest.types.some((type) => String(type.id) === emptyId && String(type.name) === 'R9空分类'), '④ create 后 manifest 没有空分类')
  const emptyDir = familyDirOf(dir, emptyId)
  assert.ok(fs.existsSync(path.join(emptyDir, '_type.json')), '④ 空分类缺 _type.json')
  const emptyIndex = normalizeIndexFile(path.join(emptyDir, '_index.json'))
  assert.equal(emptyIndex.created, true, '④ 空分类 _index.json 应带 created:true')
  assert.equal(emptyIndex.total, 0, '④ 空分类 _index.total 应为 0')
  fs.rmSync(path.join(dir, 'manifest.json'))
  store = readStore(dir)
  manifest = readManifest(dir)
  assertRowsEqualById(store, afterRename, '④ 空分类删 manifest 重建后行内容')
  assert.ok(manifest.types.some((type) => String(type.id) === emptyId && String(type.name) === 'R9空分类'), '④ 删 manifest 重建后空分类丢了')
  assert.equal(normalizeIndexFile(path.join(emptyDir, '_index.json')).created, true, '④ 重建后空分类 created 标记丢了')
  console.log('[r9-realuse] ④ create 空分类：目录/_type/_index(created:true) 建立，删 manifest 重建后仍保留')

  // 3) merge
  const mergeSources = ['内容', '网络 / 心跳']
  const sourceIds = mergeSources.map((name) => String(manifest.types.find((type) => String(type.name) === name).id))
  const expectedMoved = sourceIds.reduce((sum, typeId) => sum + rowsOfType(readStore(dir), typeId).length, 0)
  const merged = typeTool.execute({ action: 'merge', names: mergeSources, newName: 'R9合并类' }, EXEC)
  assert.equal(Number(merged.moved), expectedMoved, `④ merge 移动行数不对：${merged.moved}，期望 ${expectedMoved}`)
  store = readStore(dir)
  manifest = readManifest(dir)
  const mergedType = manifest.types.find((type) => String(type.name) === 'R9合并类')
  assert.ok(mergedType !== undefined, '④ merge 后 manifest 没有目标分类')
  assert.equal(store.experiences.length, totalBefore, '④ merge 不应改变总条数')
  assert.deepEqual([...store.experiences.map((row) => String(row.id))].sort(), [...beforeIds].sort(), '④ merge 行 id 集合变了')
  for (const sourceId of sourceIds) {
    assert.equal(manifest.types.some((type) => String(type.id) === sourceId), false, `④ merge 后源分类仍在 manifest：${sourceId}`)
    assert.equal(fs.existsSync(familyDirOf(dir, sourceId)), false, `④ merge 后源分类目录仍在：${sourceId}`)
  }
  assert.equal(rowsOfType(store, mergedType.id).length, expectedMoved, '④ merge 目标分类行数不对')
  for (const row of rowsOfType(store, mergedType.id)) assert.equal(row.typeName, 'R9合并类', `④ merge 后行 typeName 没同步：${row.id}`)
  assert.equal(shardsMismatch(dir, manifest), false, '④ merge 后 manifest 与磁盘不一致')
  console.log(`[r9-realuse] ④ merge：${mergeSources.join(' + ')} → R9合并类（${expectedMoved} 行），源目录删除，行 id 不变`)

  // 4) delete：行并入未分类
  const deleteType = manifest.types.find((type) => String(type.name) === '验收 / 判据')
  assert.ok(deleteType !== undefined, '④ 找不到要删除的分类')
  const deleteId = String(deleteType.id)
  const deleteCount = rowsOfType(store, deleteId).length
  const deleted = typeTool.execute({ action: 'delete', name: '验收 / 判据' }, EXEC)
  assert.equal(Number(deleted.moved), deleteCount, `④ delete 移动行数不对：${deleted.moved}，期望 ${deleteCount}`)
  store = readStore(dir)
  manifest = readManifest(dir)
  assert.equal(store.experiences.length, totalBefore, '④ delete 不应改变总条数')
  assert.deepEqual([...store.experiences.map((row) => String(row.id))].sort(), [...beforeIds].sort(), '④ delete 行 id 集合变了')
  assert.equal(manifest.types.some((type) => String(type.id) === deleteId), false, '④ delete 后被删分类仍在 manifest')
  assert.equal(fs.existsSync(familyDirOf(dir, deleteId)), false, '④ delete 后被删分类目录仍在')
  assert.equal(store.experiences.filter((row) => String(row.typeId) === deleteId).length, 0, '④ delete 后仍有用被删分类的行')
  assert.equal(shardsMismatch(dir, manifest), false, '④ delete 后 manifest 与磁盘不一致')

  // 最终删 manifest 重建：id 集合、总条数、可见条数都不变。
  fs.rmSync(path.join(dir, 'manifest.json'))
  const rebuilt = readStore(dir)
  const rebuiltManifest = readManifest(dir)
  assert.equal(rebuilt.experiences.length, totalBefore, '④ 最终重建后总条数变了')
  assert.deepEqual([...rebuilt.experiences.map((row) => String(row.id))].sort(), [...beforeIds].sort(), '④ 最终重建后行 id 集合变了')
  assert.equal(visibleRows(rebuilt.experiences).length, visibleBefore, '④ 最终重建后可见条数变了')
  assert.ok(rebuiltManifest.types.some((type) => String(type.id) === emptyId && String(type.name) === 'R9空分类'), '④ 最终重建后空分类丢了')
  assert.ok(rebuiltManifest.types.some((type) => String(type.name) === 'R9合并类'), '④ 最终重建后合并分类丢了')
  assert.equal(shardsMismatch(dir, rebuiltManifest), false, '④ 最终重建后 manifest 与磁盘不一致')
  assert.equal(readManifestFile(dir).duplicates, undefined, '④ 最终重建后不应登记重复 id')
  assertDiskMatchesStore(dir, rebuilt, '④ 最终重建后')
  session.rows = rebuilt.experiences.length
  console.log(`[r9-realuse] ④ delete：验收 / 判据 ${deleteCount} 行并入未分类，目录删除；最终删 manifest 重建：${totalBefore} 条 id 集合/可见数不变`)
})

/* ---------------------------------------------------------------- ⑤ */

test('⑤ 真实使用里的外来目录：engram_type rename 后 library/ 下用户自己的目录不得被删（R7-D1 写路径复核）', { timeout: 600000 }, () => {
  const dir = migrateFresh('foreign')
  const library = path.join(dir, 'library')
  const foreignDir = path.join(library, '我的笔记')
  const hiddenDir = path.join(library, '.cache')
  const plainFile = path.join(library, 'notes.txt')
  fs.mkdirSync(foreignDir, { recursive: true })
  fs.writeFileSync(path.join(foreignDir, 'note.txt'), '用户自己的东西\n', 'utf8')
  fs.mkdirSync(hiddenDir, { recursive: true })
  fs.writeFileSync(path.join(hiddenDir, 'private.txt'), '隐藏事务\n', 'utf8')
  fs.writeFileSync(plainFile, '根级普通文件\n', 'utf8')

  // 读路径先确认这些外来内容不被吞进经验库、也不被试读删除。
  const storeBefore = readStore(dir)
  assert.equal(storeBefore.experiences.length, MIGRATED_TOTAL, '⑤ 外来目录让读库条数变了')
  assert.ok(fs.existsSync(path.join(foreignDir, 'note.txt')), '⑤ 读路径删了外来目录')
  assert.ok(fs.existsSync(path.join(hiddenDir, 'private.txt')), '⑤ 读路径删了隐藏目录')

  const typeTool = toolOf(makeToolsFor(dir), 'engram_type')
  const renamed = typeTool.execute({ action: 'rename', name: '测试与验收', newName: 'R9测试复盘' }, EXEC)
  assert.equal(renamed.to, 'R9测试复盘', '⑤ 前置 rename 未生效')

  const problems = []
  if (!fs.existsSync(foreignDir)) problems.push('library/我的笔记 整个目录被删')
  if (!fs.existsSync(path.join(foreignDir, 'note.txt'))) problems.push('library/我的笔记/note.txt 被删')
  if (!fs.existsSync(hiddenDir)) problems.push('library/.cache 整个目录被删')
  if (!fs.existsSync(path.join(hiddenDir, 'private.txt'))) problems.push('library/.cache/private.txt 被删')
  if (!fs.existsSync(plainFile)) problems.push('library/notes.txt 被删')
  const storeAfter = readStore(dir)
  if (storeAfter.experiences.length !== MIGRATED_TOTAL) problems.push(`rename 后读库条数变了：${storeAfter.experiences.length}`)
  if (shardsMismatch(dir, readManifest(dir)) !== false) problems.push('rename 后 manifest 与磁盘不一致')
  assert.deepEqual(problems, [], `⑤ engram_type rename（reconcileFamilyTypeDirs）删了 library/ 下的外来目录/文件：\n- ${problems.join('\n- ')}`)
  console.log('[r9-realuse] ⑤ engram_type rename 后 library/我的笔记、.cache、notes.txt 均保留')
})

/* ---------------------------------------------------------------- ⑥ */

test('⑥ 全程真实库只读：23 个数据文件 sha256 前后一致，真实库仍是无 library/ 的 schema 2', () => {
  const realDataAfter = snapshotRealData()
  assert.equal(realDataAfter.count, realDataBefore.count, `真实库数据文件数变了：${realDataBefore.count} → ${realDataAfter.count}`)
  assert.equal(realDataAfter.digest, realDataBefore.digest, '真实库 23 个数据文件的 sha256 摘要变了')
  assert.deepEqual(realDataAfter.files, realDataBefore.files, '真实库有数据文件内容被改动')
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, '真实库里出现了迁移产物 library/')
  const realManifest = readJson(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(Number(realManifest.schema), 2, '真实库 manifest 被迁移成了 schema 3')
  assert.equal(realManifest.layout, undefined, '真实库 manifest 出现了 layout:family')
  console.log(`[r9-realuse] ⑥ 真实库 ${realDataAfter.count} 个数据文件 sha256 前后一致；digest=${realDataAfter.digest.slice(0, 16)}…；无 library/，manifest 仍是 schema 2`)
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
