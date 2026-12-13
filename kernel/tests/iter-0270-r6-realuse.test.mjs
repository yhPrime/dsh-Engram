/**
 * 0.27.0 P0 · R6 · 模拟真实使用：真实库只读复本上的一整天（新角度）
 *
 * 被测：HEAD d2e11b7「P0 分族存储 + R1~R5 缺陷修复收口」。
 * 布局：`library/<typeId 清洗>/<清洗族名~sha1前8>[.N].jsonl` + `_type.json` / `_index.json`；
 * manifest schema 3 / layout "family"。
 *
 * 与 R1~R5 不重复的角度（本文件只做「真实使用」验收，数据全部来自真实库
 * `C:/Users/yh/WorkDeepSeek/.exp` 的只读复本）：
 *   ① 迁移后不只看全库总量：**12 个分类逐个**做 readStore + engine.snapshot 统计
 *      （分类行数/可见/删除/取代/退休/任务数、_index.total/unfiled、snapshot 存储口径），
 *      并验证 12 次快照全程不写盘；
 *   ② **100 条不同的真实意图**批量召回（limit 1/2/3/5 交错、两个窗口实例轮换），
 *      再追加 20 条同题重复召回验证跨实例确定性；只追加 usage，不改 manifest/library；
 *   ③ **连记 10 条**（含新建分类与新建族）后**立即**删 manifest 原地重建：384 条逐条相等、
 *      buckets/stats/类型名全部恢复、读缓存自动失效；
 *   ④ 对**含 1 行的真实族**做「改族（重新归档）→ 删 manifest → 重建」：旧族文件必须消失、
 *      旧族不得被重建复活、新族计数正确；
 *   ⑤ 真实库**全树 sha256** 前后一致（manifest/buckets/usage/tag-registry/skills/根下备份），
 *      真实库不出现 library/。
 *
 * 纪律：
 *   - 不 commit、不改版本号、不改 kernel/ui/client 源码；
 *   - 真实库只读，所有写入都发生在 os.tmpdir() 复本；
 *   - 只用公开入口（readStore / readManifest / readUsage / shardsMismatch / storage* /
 *     createTools / createEngine / 迁移 CLI）。
 *
 * Run: node --test kernel/tests/iter-0270-r6-realuse.test.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createEngine, createTools } from '../engine.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import {
  FAMILY_LAYOUT,
  FAMILY_SCHEMA,
  familyDirOf,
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
const SESSION_ID = 'sess-0270-r6-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/realuse' } } } }
const ANOTHER_EXEC = { agent: { id: 'sess-0270-r6-realuse-window2', session: { header: { cwd: 'C:/work/realuse2' } } } }
const BASE_COPY_FILES = ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']

/** 迁移后的已知口径（任务书验收值）。 */
const MIGRATED_TOTAL = 374
const MIGRATED_BUCKETS = 41
const MIGRATED_FAMILIES = 12
const MIGRATED_UNFILED = 144

const RECALL_UNIQUE = 100
const RECALL_REPEAT = 20
const RECALL_TOTAL = RECALL_UNIQUE + RECALL_REPEAT
const RECORD_COUNT = 10
const RECALL_LIMITS = [1, 2, 3, 5]
const NEW_TYPE_NAME = 'R6模拟分类'

/**
 * 10 条真实记账：意图彼此足够不同（避免新增条之间互相取代），
 * 覆盖 9 个既有分类 + 1 个新建分类 + 1 个新建族，全部期望 action=added。
 */
const RECORD_CASES = [
  { intent: '核对分族布局迁移后 12 个分类的计数与索引是否一一对应', action: '逐分类核对计数与索引', outcome: 'success', typeName: '开发', context: ['代码', '校验'] },
  { intent: '整理办公文档模板里的页眉页脚与编号样式', action: '整理文档模板页眉页脚', outcome: 'success', typeName: '办公', context: ['文档', '编写'] },
  { intent: '排查运维心跳任务在网络抖动时的重试与降级路径', action: '排查心跳重试与降级', outcome: 'success', typeName: '运维', context: ['运维', '恢复'] },
  { intent: '梳理项目里程碑里尚未完成的三项交付物', action: '梳理里程碑未完成交付物', outcome: 'success', typeName: '项目', context: ['项目', '分类'] },
  { intent: '给系统设置页补一条存储用量口径说明', action: '补设置页存储用量说明', outcome: 'success', typeName: '系统', context: ['系统', '编写'] },
  { intent: '为内容栏目写一段关于器材保养的科普导语', action: '撰写器材保养科普导语', outcome: 'success', typeName: '内容', context: ['内容', '编写'] },
  { intent: '检查网络心跳探测器在断网恢复后的补采行为', action: '检查断网恢复补采行为', outcome: 'success', typeName: '网络 / 心跳', context: ['网络', '校验'] },
  { intent: '把验收判据里的通过标准改写成可机器判定的条目', action: '改写验收判据为可判定条目', outcome: 'success', typeName: '验收 / 判据', context: ['验收', '编写'] },
  { intent: '整理工作台容器目录里散落的临时产物与备份', action: '整理工作台临时产物与备份', outcome: 'success', typeName: '工作台整理', family: 'R6新族', context: ['工作台', '整理'] },
  { intent: '为新一轮测试迭代列出回归范围与准入条件', action: '列出回归范围与准入条件', outcome: 'success', typeName: NEW_TYPE_NAME, context: ['测试', '验收'] },
]

const tmpDirs = new Set()
const session = { dir: null, tools: null, store: null, manifest: null, receipts: [], recall: null }
let realTreeBefore = null
let realManifestShaBefore = null

function newTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.add(dir)
  return dir
}

/** 真实库 → os.tmpdir() 复本（manifest + tag-registry + usage + buckets）。真实库一个字节都不写。 */
function copyRealLibrary(tag) {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在或缺 manifest.json：${REAL_DIR}`)
  const dir = newTempDir(`exp0270-r6-${tag}-`)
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

/**
 * 真实库全树 sha256（相对路径 → 摘要）。只排除 VCS/缓存/锁目录：
 * `.git` 是版本库内部、`.cache` 是派生缓存、`.locks` 是瞬时锁；其余数据（manifest、buckets、
 * usage、tag-registry、skills、根下备份/legacy 文件）全部计入。
 */
function snapshotRealLibrary() {
  const skipDirs = new Set(['.git', '.cache', '.locks'])
  const out = {}
  const walk = (relative) => {
    let entries = []
    try {
      entries = fs.readdirSync(path.join(REAL_DIR, relative), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const rel = relative === '' ? entry.name : path.join(relative, entry.name)
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue
        walk(rel)
        continue
      }
      out[rel.split(path.sep).join('/')] = sha256File(path.join(REAL_DIR, rel))
    }
  }
  walk('')
  const text = Object.entries(out)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, hash]) => `${name}:${hash}`)
    .join('\n')
  return {
    files: Object.keys(out).length,
    digest: crypto.createHash('sha256').update(text).digest('hex'),
    map: out,
  }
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
    cwd: 'C:/work/realuse',
  }, (definition) => definition)
}

function makeEngineFor(dataDir) {
  return createEngine({
    dataDir,
    config: {
      ...ENGINE_CONFIG_DEFAULTS,
      dataDir,
      sessionsRoot: path.join(dataDir, 'sessions'),
      cwd: 'C:/work/realuse',
    },
  })
}

function toolOf(tools, name) {
  const tool = tools.find((candidate) => candidate.name === name)
  assert.ok(tool, `工具面里没有 ${name}`)
  return tool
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

/** 按 id 比较「旧行」是否完全没被改写。 */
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

/** manifest.buckets 归一化（只保留可比较的声明字段，按文件排序）。 */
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

/**
 * 挑 100 条真实意图：先按分类轮转各取一条，再按原顺序补足；同一 intent 只取一次。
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
    picks.push({ id: String(row.id), intent, typeId: String(row.typeId || ''), family: familyOf(row) })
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

/**
 * 从「迁移后真实 374 条」的 1 行族里挑一个可重新归档的候选：
 * 只在基线 manifest 声明 count=1 的 (typeId, family) 里找，排除新造的 R6 族，
 * 要求行是 manual/decided/task/自持 taskId/正回报，且同类型还有别的族可作目标。
 * 注意统计的是**族文件总行数**（含 deleted/superseded/retired 墓碑），不是可见行数。
 */
function pickOneRowFamily(store, baselineManifest) {
  const baselineOneRows = new Set(
    baselineManifest.buckets
      .filter((bucket) => Number(bucket.count) === 1)
      .map((bucket) => `${String(bucket.typeId)}\u0000${String(bucket.family)}`),
  )
  const allGroups = new Map()
  for (const row of store.experiences) {
    if (!row || typeof row !== 'object') continue
    const key = `${String(row.typeId || 'ty_other')}\u0000${familyOf(row)}`
    if (!allGroups.has(key)) allGroups.set(key, [])
    allGroups.get(key).push(row)
  }
  const candidates = []
  for (const [key, rows] of allGroups) {
    if (!baselineOneRows.has(key) || rows.length !== 1) continue
    const [typeId, family] = key.split('\u0000')
    if (typeId === 'ty_other' || family.startsWith('R6')) continue
    const row = rows[0]
    if (row.deleted_at || row.superseded_by || row.retired_at) continue
    if (row.origin !== 'manual' || row.verdict !== 'decided') continue
    if ((row.kind || 'task') !== 'task') continue
    if (String(row.taskId || '') !== String(row.id || '')) continue
    if (row.outcome !== 'success' && row.outcome !== 'accepted') continue
    if (typeof row.action !== 'string' || row.action.length < 2 || row.action.length > 300) continue
    candidates.push({ key, typeId, family, row })
  }
  candidates.sort((left, right) => left.key.localeCompare(right.key))
  const candidate = candidates[0]
  assert.ok(candidate !== undefined, '真实库里找不到可做「改族」的 1 行族候选')
  const typeFamilies = [...allGroups.entries()]
    .filter(([key]) => key.startsWith(`${candidate.typeId}\u0000`))
    .map(([key, rows]) => ({ family: key.split('\u0000')[1], count: rows.length }))
  assert.ok(typeFamilies.length >= 2, `候选类型 ${candidate.typeId} 只有一个族，无法改族`)
  return { ...candidate, typeFamilies }
}

before(() => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, `前置：真实库应还没迁移（不该有 library/）：${REAL_DIR}`)
  const realManifest = JSON.parse(fs.readFileSync(path.join(REAL_DIR, 'manifest.json'), 'utf8'))
  assert.equal(Number(realManifest.schema), 2, `前置：真实库 schema 应为 2，实际 ${realManifest.schema}`)
  assert.equal(realManifest.layout, undefined, `前置：真实库不应有 layout，实际 ${realManifest.layout}`)
  realManifestShaBefore = sha256File(path.join(REAL_DIR, 'manifest.json'))
  realTreeBefore = snapshotRealLibrary()
  console.log(`[r6-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r6-realuse] 真实库全树快照 ${realTreeBefore.files} 个文件，digest=${realTreeBefore.digest.slice(0, 16)}…，manifest sha256=${realManifestShaBefore.slice(0, 16)}…`)
})

test('① 迁移后 12 个分类逐个 readStore+snapshot 统计一致；12 次快照全程不写盘', { timeout: 180000 }, () => {
  const dir = copyRealLibrary('migrate')
  const result = runMigrate(dir)
  assert.equal(result.status, 0, `迁移退出码 ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
  assert.match(result.stdout, /一致性校验通过（0 差异）/, `迁移一致性校验没通过：\n${result.stdout}\n${result.stderr}`)

  const manifest = readManifest(dir)
  const store = readStore(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL, `迁移后应为 ${MIGRATED_TOTAL} 条，实际 ${store.experiences.length}`)
  assert.equal(manifest.buckets.length, MIGRATED_BUCKETS, `迁移后应为 ${MIGRATED_BUCKETS} 桶，实际 ${manifest.buckets.length}`)
  assert.equal(manifest.layout, FAMILY_LAYOUT, `迁移后 layout 应为 family，实际 ${manifest.layout}`)
  assert.equal(manifest.schema, FAMILY_SCHEMA, `迁移后 schema 应为 ${FAMILY_SCHEMA}，实际 ${manifest.schema}`)
  assert.equal(manifest.types.length, MIGRATED_FAMILIES, `迁移后应是 ${MIGRATED_FAMILIES} 个分类，实际 ${manifest.types.length}`)
  const unfiled = manifest.buckets.filter((bucket) => String(bucket.family) === '未分族').reduce((sum, bucket) => sum + Number(bucket.count || 0), 0)
  assert.equal(unfiled, MIGRATED_UNFILED, `迁移后未分族应为 ${MIGRATED_UNFILED}，实际 ${unfiled}`)

  const knownTypeIds = new Set(manifest.types.map((type) => String(type.id)))
  for (const row of store.experiences) {
    assert.ok(knownTypeIds.has(String(row.typeId || 'ty_other')), `经验行落在未声明的分类：${row.id} / ${row.typeId}`)
  }

  const engine = makeEngineFor(dir)
  const manifestFile = path.join(dir, 'manifest.json')
  const manifestShaBefore = sha256File(manifestFile)
  const libraryTreeBefore = snapshotTree(path.join(dir, 'library'))
  const usageCountBefore = readUsage(dir, 20000).length
  const summary = []
  const countByType = new Map()

  for (const type of manifest.types) {
    const typeId = String(type.id)
    const typeName = String(type.name)
    const rows = store.experiences.filter((row) => String(row.typeId || 'ty_other') === typeId)
    countByType.set(typeId, rows.length)
    const visibleRows = rows.filter((row) => row && !row.deleted_at && !row.superseded_by && !row.retired_at)
    const deletedRows = rows.filter((row) => row && row.deleted_at)
    const supersededRows = rows.filter((row) => row && row.superseded_by)
    const retiredRows = rows.filter((row) => row && row.retired_at)
    const tasks = new Set(visibleRows.map((row) => String(row.taskId || row.id || '')))

    const statsEntry = manifest.stats.byType[typeId]
    assert.ok(statsEntry !== undefined, `${typeId}（${typeName}）在 manifest.stats.byType 里没有统计项`)
    assert.equal(Number(statsEntry.count), rows.length, `${typeId}（${typeName}）stats.count=${statsEntry.count}，实际 ${rows.length} 行`)
    assert.equal(Number(statsEntry.visible), visibleRows.length, `${typeId}（${typeName}）stats.visible=${statsEntry.visible}，实际 ${visibleRows.length}`)
    assert.equal(Number(statsEntry.deleted), deletedRows.length, `${typeId}（${typeName}）stats.deleted=${statsEntry.deleted}，实际 ${deletedRows.length}`)
    assert.equal(Number(statsEntry.superseded), supersededRows.length, `${typeId}（${typeName}）stats.superseded=${statsEntry.superseded}，实际 ${supersededRows.length}`)
    assert.equal(Number(statsEntry.retired), retiredRows.length, `${typeId}（${typeName}）stats.retired=${statsEntry.retired}，实际 ${retiredRows.length}`)
    assert.equal(Number(manifest.stats.tasksByType[typeId] || 0), tasks.size, `${typeId}（${typeName}）tasksByType=${manifest.stats.tasksByType[typeId]}，实际任务数 ${tasks.size}`)

    const typeBuckets = manifest.buckets.filter((bucket) => String(bucket.typeId) === typeId)
    const bucketRows = typeBuckets.reduce((sum, bucket) => sum + Number(bucket.count || 0), 0)
    assert.equal(bucketRows, rows.length, `${typeId}（${typeName}）manifest 分桶合计 ${bucketRows}，实际 ${rows.length} 行`)

    const typeDir = familyDirOf(dir, typeId)
    const index = JSON.parse(fs.readFileSync(path.join(typeDir, '_index.json'), 'utf8'))
    assert.equal(Number(index.total), rows.length, `${typeId}（${typeName}）_index.total=${index.total}，实际 ${rows.length}`)
    assert.equal(
      Number(index.unfiled),
      rows.filter((row) => familyOf(row) === '未分族').length,
      `${typeId}（${typeName}）_index.unfiled 与实际未分族行数不一致`,
    )
    assert.equal(Number(index.families.length), typeBuckets.length, `${typeId}（${typeName}）_index 族条数与 manifest 分桶数不一致`)

    // 每个分类单独做一次 engine.snapshot：计数、manifest 与存储口径都必须是全库口径的一部分。
    const snap = engine.snapshot()
    assert.equal(snap.exists, true, `${typeId}（${typeName}）snapshot.exists 为 false`)
    assert.equal(snap.corrupt, false, `${typeId}（${typeName}）snapshot.corrupt 为 true：${snap.parseError}`)
    assert.equal(snap.parseError, '', `${typeId}（${typeName}）snapshot 有解析错误：${snap.parseError}`)
    assert.equal(snap.file, manifestFile, `${typeId}（${typeName}）snapshot.file 不是 manifest.json：${snap.file}`)
    assert.equal(snap.manifest.layout, FAMILY_LAYOUT, `${typeId}（${typeName}）snapshot.manifest.layout 不是 family`)
    assert.equal(snap.manifest.buckets.length, manifest.buckets.length, `${typeId}（${typeName}）snapshot 桶数与 readManifest 不一致`)
    assert.deepEqual(snap.manifest.stats.byType[typeId], statsEntry, `${typeId}（${typeName}）snapshot 统计项与 readManifest 不一致`)
    assert.equal(snap.bytes, snap.storage.totalBytes, `${typeId}（${typeName}）snapshot.bytes 与 storage.totalBytes 不一致`)

    const usage = storageUsage(dir)
    for (const key of ['manifestBytes', 'bucketBytes', 'bucketFiles', 'coldBytes', 'coldFiles', 'fileCount', 'totalBytes']) {
      assert.equal(Number(snap.storage[key]), Number(usage[key]), `${typeId}（${typeName}）snapshot.storage.${key}=${snap.storage[key]}，storageUsage=${usage[key]}`)
    }
    assert.deepEqual(snap.storage.legacy, usage.legacy, `${typeId}（${typeName}）snapshot.storage.legacy 与 storageUsage 不一致`)
    assert.equal(snap.updatedAt, usage.updatedAt, `${typeId}（${typeName}）snapshot.updatedAt 与 storageUsage 不一致`)
    assert.equal(Number(snap.storage.fileCount), storageFileCount(dir), `${typeId}（${typeName}）snapshot.storage.fileCount 与 storageFileCount 不一致`)
    assert.equal(Number(snap.storage.totalBytes), storageBytes(dir), `${typeId}（${typeName}）snapshot.storage.totalBytes 与 storageBytes 不一致`)

    summary.push({ typeId, typeName, rows: rows.length, visible: visibleRows.length, families: typeBuckets.length })
  }

  assert.equal(summary.length, MIGRATED_FAMILIES, `逐个统计的分类数应为 ${MIGRATED_FAMILIES}，实际 ${summary.length}`)
  assert.equal([...countByType.values()].reduce((sum, value) => sum + value, 0), MIGRATED_TOTAL, '分类行数合计不是 374')
  assert.equal(libraryJsonlFiles(dir).length, MIGRATED_BUCKETS, `library/ 族文件数应为 ${MIGRATED_BUCKETS}`)

  // 12 次 snapshot 都是只读的：manifest / library / usage 一个字节都不该变。
  assert.equal(sha256File(manifestFile), manifestShaBefore, '逐个 snapshot 改写了 manifest.json')
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), libraryTreeBefore, '逐个 snapshot 改写了 library/')
  assert.equal(readUsage(dir, 20000).length, usageCountBefore, '逐个 snapshot 追加了 usage')

  session.dir = dir
  session.tools = makeToolsFor(dir)
  session.store = store
  session.manifest = manifest
  const perType = summary.map((item) => `${item.typeName}:${item.rows}行/${item.visible}可见/${item.families}族`).join('；')
  console.log(`[r6-realuse] ① 迁移后 ${store.experiences.length} 条 / ${manifest.buckets.length} 桶 / ${manifest.types.length} 分类（未分族 ${unfiled}）；${perType}`)
  console.log(`[r6-realuse] ① 12 个分类逐个 readStore+snapshot：统计项、_index、存储口径一致；12 次快照后 manifest/library/usage 未变（${realTreeBefore.files} 文件真实库仍未动）`)
})

test(`② ${RECALL_UNIQUE} 条不同真实意图 + ${RECALL_REPEAT} 条重复召回（两个窗口实例）：跨实例确定、只追加 usage`, { timeout: 300000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const store = readStore(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL)

  const intents = pickRealIntents(store, RECALL_UNIQUE)
  assert.equal(intents.length, RECALL_UNIQUE, `真实意图没取够 ${RECALL_UNIQUE} 条：${intents.length}`)
  assert.equal(new Set(intents.map((item) => item.intent)).size, RECALL_UNIQUE, `${RECALL_UNIQUE} 条真实意图有重复`)
  session.recall = { intents, results: [] }

  const storeIds = new Set(store.experiences.map((row) => String(row.id)))
  const visibleIds = new Set(visibleExperiences(store).filter((row) => row.verdict !== 'skipped').map((row) => String(row.id)))
  const rowById = new Map(store.experiences.map((row) => [String(row.id), row]))

  const windowA = makeToolsFor(dir)
  const windowB = makeToolsFor(dir)
  const recallA = toolOf(windowA, 'engram_recall')
  const recallB = toolOf(windowB, 'engram_recall')

  const manifestFile = path.join(dir, 'manifest.json')
  const manifestBefore = fs.readFileSync(manifestFile, 'utf8')
  const treeBefore = snapshotTree(path.join(dir, 'library'))
  const usageBefore = readUsage(dir, 20000).length

  const firstResults = new Map()
  const typeCoverage = new Set()
  const familyCoverage = new Set()
  let totalCandidates = 0
  const startedAt = Date.now()

  const runOne = (item, limit, tool, exec, label) => {
    let out
    try {
      out = tool.execute({ intent: item.intent, limit, all: true }, exec)
    } catch (error) {
      assert.fail(`engram_recall 崩溃（${label}，意图 ${item.id}「${item.intent.slice(0, 40)}」）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `召回没有返回对象：${label}`)
    assert.ok(Array.isArray(out.candidates), `召回 candidates 不是数组：${label}`)
    assert.ok(out.candidates.length >= 1, `真实意图召回 0 条：${label}「${item.intent.slice(0, 60)}」`)
    assert.ok(out.candidates.length <= limit, `召回候选超过 limit=${limit}：${label} 返回 ${out.candidates.length}`)
    const evidenceIds = []
    for (const candidate of out.candidates) {
      assert.ok(Array.isArray(candidate.evidence) && candidate.evidence.length > 0, `候选缺 evidence：${label}`)
      const evidenceId = String((candidate.evidence[0] || {}).id || '')
      assert.ok(evidenceId !== '', `候选 evidence[0].id 为空：${label}`)
      assert.ok(storeIds.has(evidenceId), `候选证据 id 不在库里：${evidenceId}（${label}）`)
      assert.ok(visibleIds.has(evidenceId), `候选证据 id 不在可见经验里：${evidenceId}（${label}）`)
      assert.equal(typeof candidate.action, 'string', `候选缺 action：${evidenceId}`)
      assert.equal(typeof candidate.advantage, 'number', `候选 advantage 不是数字：${evidenceId}`)
      assert.equal(typeof candidate.support, 'number', `候选 support 不是数字：${evidenceId}`)
      evidenceIds.push(evidenceId)
      const row = rowById.get(evidenceId)
      if (row !== undefined) {
        typeCoverage.add(String(row.typeId || 'ty_other'))
        familyCoverage.add(familyOf(row))
      }
    }
    assert.equal(new Set(evidenceIds).size, evidenceIds.length, `同一次召回出现重复证据 id：${evidenceIds.join(', ')}（${label}）`)
    totalCandidates += out.candidates.length
    return {
      ids: evidenceIds,
      advantages: out.candidates.map((candidate) => candidate.advantage),
      limit,
    }
  }

  for (let i = 0; i < RECALL_UNIQUE; i += 1) {
    const item = intents[i]
    const limit = RECALL_LIMITS[i % RECALL_LIMITS.length]
    const tool = i % 2 === 0 ? recallA : recallB
    const exec = i % 2 === 0 ? EXEC : ANOTHER_EXEC
    firstResults.set(i, runOne(item, limit, tool, exec, `第 ${i + 1} 条不同意图`))
  }
  const visibleTypeIds = new Set(
    store.experiences
      .filter((row) => visibleIds.has(String(row.id)))
      .map((row) => String(row.typeId || 'ty_other')),
  )
  assert.deepEqual(
    [...typeCoverage].sort(),
    [...visibleTypeIds].sort(),
    `100 条召回命中的分类面应覆盖全部有可见经验的分类 ${visibleTypeIds.size} 个，实际 ${typeCoverage.size} 个：${[...typeCoverage].join(', ')}`,
  )
  assert.ok(familyCoverage.size >= 6, `100 条召回命中的族面过少：${[...familyCoverage].join(', ')}`)

  // 同题重复：换另一个窗口实例再用同一 limit 查一次，候选顺序与优势值必须完全一致。
  for (let j = 0; j < RECALL_REPEAT; j += 1) {
    const item = intents[j]
    const expected = firstResults.get(j)
    const tool = j % 2 === 0 ? recallB : recallA
    const exec = j % 2 === 0 ? ANOTHER_EXEC : EXEC
    const actual = runOne(item, expected.limit, tool, exec, `第 ${RECALL_UNIQUE + j + 1} 条重复意图`)
    assert.deepEqual(actual.ids, expected.ids, `同一意图在不同窗口实例召回顺序不一致：${item.intent.slice(0, 40)}\nA=${expected.ids.join(',')}\nB=${actual.ids.join(',')}`)
    assert.deepEqual(actual.advantages, expected.advantages, `同一意图在不同窗口实例的优势值不一致：${item.intent.slice(0, 40)}`)
  }
  const elapsedMs = Date.now() - startedAt
  assert.ok(totalCandidates >= RECALL_TOTAL, `${RECALL_TOTAL} 次召回总候选过少：${totalCandidates}`)

  // 召回只追加 usage；不重写经验库（manifest 与 library/ 一个字节都不变）。
  const usageAfter = readUsage(dir, 20000)
  assert.equal(usageAfter.length - usageBefore, RECALL_TOTAL, `${RECALL_TOTAL} 次召回应追加 ${RECALL_TOTAL} 行 usage，实际 ${usageAfter.length - usageBefore}`)
  for (const row of usageAfter.slice(usageBefore)) {
    assert.equal(row.tool, 'engram_recall', `usage 行不是 engram_recall：${JSON.stringify(row).slice(0, 200)}`)
  }
  assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, '召回改写了 manifest.json')
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), treeBefore, '召回重写了 library/ 下的文件')
  assert.equal(readStore(dir).experiences.length, MIGRATED_TOTAL, '召回后经验条数变了')
  assert.equal(shardsMismatch(dir, readManifest(dir)), false, '召回后 manifest 与 library/ 磁盘不一致')

  console.log(`[r6-realuse] ② ${RECALL_UNIQUE} 条不同 + ${RECALL_REPEAT} 条重复 = ${RECALL_TOTAL} 次召回全部不崩（${elapsedMs}ms），总候选 ${totalCandidates}；覆盖 ${typeCoverage.size} 个分类、${familyCoverage.size} 个族键`)
  console.log(`[r6-realuse] ② 重复召回跨两个窗口实例候选顺序/优势值完全一致；manifest/library 未改写、usage 追加 ${RECALL_TOTAL} 行`)
})

test(`③ 连记 ${RECORD_COUNT} 条（含新建分类/新建族）后立即删 manifest 原地重建：384 条逐条相等、stats/类型名恢复、读缓存失效`, { timeout: 240000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const before = readStore(dir)
  assert.equal(before.experiences.length, MIGRATED_TOTAL)
  const expectedTotal = MIGRATED_TOTAL + RECORD_COUNT
  const usageBefore = readUsage(dir, 20000).length
  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const receipts = []
  for (const item of RECORD_CASES) {
    const args = {
      intent: item.intent,
      action: item.action,
      outcome: item.outcome,
      typeName: item.typeName,
      context: item.context,
      ...(item.family === undefined ? {} : { family: item.family }),
    }
    const out = record.execute(args, EXEC)
    assert.ok(out !== null && typeof out === 'object', `engram_record 没返回回执：${item.intent}`)
    assert.ok(typeof out.id === 'string' && out.id !== '', `engram_record 回执缺 id：${JSON.stringify(out).slice(0, 200)}`)
    assert.equal(out.action, 'added', `新意图应新增而不是合并/取代：${item.intent} → ${out.action}`)
    assert.equal(String(out.typeName), item.typeName, `记录落到别的分类：${out.typeName}，期望 ${item.typeName}`)
    receipts.push({ ...out, case: item })
  }
  assert.equal(new Set(receipts.map((item) => String(item.id))).size, RECORD_COUNT, `${RECORD_COUNT} 条记录拿到了重复 id`)
  session.receipts = receipts
  assert.equal(readUsage(dir, 20000).length - usageBefore, RECORD_COUNT, `记账应追加 ${RECORD_COUNT} 行 usage`)

  const afterRecords = readStore(dir)
  assert.equal(afterRecords.experiences.length, expectedTotal, `记账后应为 ${expectedTotal} 条，实际 ${afterRecords.experiences.length}`)
  assertRowsUnchangedById(afterRecords, before, '记账后旧的 374 条被改写')
  const afterById = new Map(afterRecords.experiences.map((row) => [String(row.id), row]))
  for (const receipt of receipts) {
    const row = afterById.get(String(receipt.id))
    assert.ok(row !== undefined, `读回缺少刚记录的 id：${receipt.id}`)
    assert.equal(row.intent, receipt.case.intent, `新记录 intent 被改写：${row.intent}`)
    assert.equal(row.action, receipt.case.action, `新记录 action 被改写：${row.action}`)
    if (receipt.case.family !== undefined) {
      assert.equal(row.family, receipt.case.family, `显式族没有落对：${JSON.stringify(row.family)}，期望 ${receipt.case.family}`)
    }
  }

  const preDeletion = readStore(dir)
  const preManifest = readManifest(dir)
  assert.equal(preManifest.types.length, MIGRATED_FAMILIES + 1, `记账后应多 1 个分类，实际 ${preManifest.types.length}`)
  const newType = preManifest.types.find((type) => String(type.name) === NEW_TYPE_NAME)
  assert.ok(newType !== undefined, `新建分类「${NEW_TYPE_NAME}」没有出现在 manifest.types 里`)
  const newTypeId = String(newType.id)
  const newTypeDir = familyDirOf(dir, newTypeId)
  assert.ok(fs.existsSync(path.join(newTypeDir, '_type.json')), `新建分类目录缺 _type.json：${newTypeDir}`)
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(newTypeDir, '_type.json'), 'utf8')),
    { typeId: newTypeId, name: NEW_TYPE_NAME },
    '新建分类 _type.json 内容不对',
  )
  const explicitReceipt = receipts.find((item) => item.case.family === 'R6新族')
  assert.ok(explicitReceipt !== undefined, '前置：缺少显式新建族的记账用例')
  const explicitRow = afterById.get(String(explicitReceipt.id))
  const explicitFile = path.join(dir, familyRelPath(explicitRow.typeId, 'R6新族'))
  assert.ok(fs.existsSync(explicitFile), `显式新建族文件不存在：${explicitFile}`)
  assert.ok(idsInFile(explicitFile).includes(String(explicitReceipt.id)), '显式新建族文件里没有新记录')

  // 读缓存：先两次 readHot 命中，再删 manifest，缓存指纹必须失效并自动重建。
  const engine = makeEngineFor(dir)
  const prime = engine.readHot()
  assert.equal(prime.experiences.length, expectedTotal, `readHot 预热条数不对：${prime.experiences.length}`)
  const cached = engine.readHot()
  assert.equal(cached, prime, 'readHot 第二次没有命中同一份缓存对象')
  fs.rmSync(path.join(dir, 'manifest.json'))
  const afterDeleteHot = engine.readHot()
  assert.equal(afterDeleteHot.experiences.length, expectedTotal, `删 manifest 后 readHot 没有自动重建：${afterDeleteHot.experiences.length}`)
  assert.notEqual(afterDeleteHot, prime, '删 manifest 后 readHot 仍返回删前的缓存对象')
  assertRowsEqualById(afterDeleteHot, preDeletion, '删 manifest 后缓存视图与删前逐条比较')

  const rebuilt = readStore(dir)
  const rebuiltManifest = readManifest(dir)
  assert.equal(rebuilt.experiences.length, expectedTotal, `立即重建后应为 ${expectedTotal} 条，实际 ${rebuilt.experiences.length}`)
  assertRowsEqualById(rebuilt, preDeletion, '连记 10 条后立即删 manifest 重建')
  assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT, '重建后 layout 不是 family')
  assert.equal(rebuiltManifest.schema, FAMILY_SCHEMA, `重建后 schema 不是 ${FAMILY_SCHEMA}`)
  assert.deepEqual(normalizeBuckets(rebuiltManifest), normalizeBuckets(preManifest), '重建后的 buckets 声明与删前不一致')
  assert.deepEqual(typeNameMap(rebuiltManifest), typeNameMap(preManifest), '重建后的类型 id→名称与删前不一致')
  assert.deepEqual(rebuiltManifest.stats, preManifest.stats, '重建后的 stats 与删前不一致')
  assert.equal(shardsMismatch(dir, rebuiltManifest), false, '重建后 manifest 与 library/ 磁盘不一致')
  const rebuiltSignNames = rebuiltManifest.types.filter((type) => String(type.name) === NEW_TYPE_NAME)
  assert.equal(rebuiltSignNames.length, 1, `重建后新建分类没有完整恢复：${JSON.stringify(rebuiltManifest.types.filter((type) => type.name === NEW_TYPE_NAME))}`)
  const rebuiltNewRow = rebuilt.experiences.find((row) => String(row.id) === String(explicitReceipt.id))
  assert.equal(rebuiltNewRow.family, 'R6新族', '重建后显式新建族的族键没保住')
  assert.ok(idsInFile(explicitFile).includes(String(explicitReceipt.id)), '重建后显式新建族文件里记录丢了')
  assert.equal(engine.readHot().experiences.length, expectedTotal, '重建后 readHot 条数不对')

  console.log(`[r6-realuse] ③ 连记 ${RECORD_COUNT} 条 → ${expectedTotal} 条 / ${preManifest.buckets.length} 桶 / ${preManifest.types.length} 分类；新建分类「${NEW_TYPE_NAME}」与新建族「R6新族」都已落盘`)
  console.log(`[r6-realuse] ③ 立即删 manifest：readHot 缓存自动失效，${expectedTotal} 条逐条相等；buckets/stats/类型名全部恢复，manifest/library 重新一致`)
})

test('④ 含 1 行的真实族「改族→删 manifest→重建」：旧族文件消失、旧族不复活、新族计数正确', { timeout: 240000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  assert.equal(session.receipts.length, RECORD_COUNT, '前置：③ 没有完成 10 条记录')
  const dir = session.dir
  const before = readStore(dir)
  assert.equal(before.experiences.length, MIGRATED_TOTAL + RECORD_COUNT)

  const candidate = pickOneRowFamily(before, session.manifest)
  const { typeId, family: oldFamily, row, typeFamilies } = candidate
  const oldFile = path.join(dir, familyRelPath(typeId, oldFamily))
  const oldIds = idsInFile(oldFile)
  assert.equal(oldIds.length, 1, `候选族文件应只有 1 行：${oldFile} 实际 ${oldIds.length}`)
  assert.equal(oldIds[0], String(row.id), `候选族文件里不是目标行：${oldIds[0]} / ${row.id}`)
  const manifestBefore = readManifest(dir)
  const oldBucket = manifestBefore.buckets.find((bucket) => String(bucket.typeId) === typeId && String(bucket.family) === oldFamily)
  assert.ok(oldBucket !== undefined, `manifest 里没有候选 1 行族：${typeId}/${oldFamily}`)
  assert.equal(Number(oldBucket.count), 1, `候选族 manifest 计数不是 1：${oldBucket.count}`)

  const targets = typeFamilies
    .filter((item) => item.family !== oldFamily && item.count > 0)
    .filter((item) => item.family !== '未分族')
  assert.ok(targets.length > 0, `候选类型 ${typeId} 没有可改的其它族：${JSON.stringify(typeFamilies)}`)
  targets.sort((left, right) => right.count - left.count || left.family.localeCompare(right.family))
  const target = targets[0]
  const targetFile = path.join(dir, familyRelPath(typeId, target.family))
  const targetIdsBefore = idsInFile(targetFile)
  assert.equal(targetIdsBefore.length, target.count, `目标族文件行数 ${targetIdsBefore.length} 与统计 ${target.count} 不一致`)

  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const receipt = record.execute({
    intent: row.intent,
    action: row.action,
    outcome: row.outcome,
    typeName: row.typeName,
    family: target.family,
  }, EXEC)
  assert.equal(receipt.action, 'updated', `同做法重记应就地更新（改族），实际 ${receipt.action}`)
  assert.equal(String(receipt.id), String(row.id), `改族后 id 变了：${receipt.id}`)
  assert.equal(receipt.hits, Number(row.hits || 1) + 1, `改族后 hits 应为 ${Number(row.hits || 1) + 1}，实际 ${receipt.hits}`)

  const changed = readStore(dir)
  assert.equal(changed.experiences.length, MIGRATED_TOTAL + RECORD_COUNT, '改族不应改变总条数')
  const changedRow = changed.experiences.find((item) => String(item.id) === String(row.id))
  assert.ok(changedRow !== undefined, '改族后读不到目标行')
  assert.equal(changedRow.family, target.family, `改族后族键应为「${target.family}」，实际「${changedRow.family}」`)
  assert.equal(fs.existsSync(oldFile), false, `改族后旧族文件仍存在：${oldFile}`)
  assert.equal(idsInFile(oldFile).length, 0, '改族后旧族文件里仍有行')
  assert.ok(fs.existsSync(targetFile), `改族后目标族文件不存在：${targetFile}`)
  assert.equal(idsInFile(targetFile).length, target.count + 1, `改族后目标族文件应有 ${target.count + 1} 行，实际 ${idsInFile(targetFile).length}`)
  assert.ok(idsInFile(targetFile).includes(String(row.id)), '改族后目标族文件里没有目标行')

  const afterChangeManifest = readManifest(dir)
  const oldBucketAfter = afterChangeManifest.buckets.find((bucket) => String(bucket.typeId) === typeId && String(bucket.family) === oldFamily)
  assert.equal(oldBucketAfter, undefined, `改族后 manifest 仍登记旧族：${typeId}/${oldFamily}`)
  const targetBucketAfter = afterChangeManifest.buckets.find((bucket) => String(bucket.typeId) === typeId && String(bucket.family) === target.family)
  assert.ok(targetBucketAfter !== undefined, `改族后 manifest 没有目标族：${typeId}/${target.family}`)
  assert.equal(Number(targetBucketAfter.count), target.count + 1, `改族后目标族 manifest 计数应为 ${target.count + 1}，实际 ${targetBucketAfter.count}`)
  assert.equal(shardsMismatch(dir, afterChangeManifest), false, '改族后 manifest 与 library/ 不一致')

  const changedIndex = JSON.parse(fs.readFileSync(path.join(familyDirOf(dir, typeId), '_index.json'), 'utf8'))
  assert.equal(changedIndex.families.some((item) => item.family === oldFamily), false, `改族后 _index 仍登记旧族「${oldFamily}」`)
  const targetIndexEntry = changedIndex.families.find((item) => item.family === target.family)
  assert.ok(targetIndexEntry !== undefined, `改族后 _index 没有目标族「${target.family}」`)
  assert.equal(Number(targetIndexEntry.count), target.count + 1, `改族后 _index 目标族计数应为 ${target.count + 1}，实际 ${targetIndexEntry.count}`)

  // 删 manifest + 原地重建：旧 1 行族绝不能从 _index 兜底名或遗留文件被「复活」。
  const beforeDelete = readStore(dir)
  const manifestForCompare = readManifest(dir)
  fs.rmSync(path.join(dir, 'manifest.json'))
  const rebuilt = readStore(dir)
  const rebuiltManifest = readManifest(dir)
  assert.equal(rebuilt.experiences.length, MIGRATED_TOTAL + RECORD_COUNT, `重建后条数变了：${rebuilt.experiences.length}`)
  assertRowsEqualById(rebuilt, beforeDelete, '1 行族改族后删 manifest 重建')
  assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT, '改族重建后 layout 不是 family')
  assert.equal(rebuiltManifest.schema, FAMILY_SCHEMA, `改族重建后 schema 不是 ${FAMILY_SCHEMA}`)
  assert.deepEqual(normalizeBuckets(rebuiltManifest), normalizeBuckets(manifestForCompare), '改族重建后的 buckets 与删前不一致')
  assert.deepEqual(typeNameMap(rebuiltManifest), typeNameMap(manifestForCompare), '改族重建后的类型名与删前不一致')
  const resurrected = rebuiltManifest.buckets.find((bucket) => String(bucket.typeId) === typeId && String(bucket.family) === oldFamily)
  assert.equal(resurrected, undefined, `重建把已不存在的旧族「${oldFamily}」复活了`)
  assert.equal(fs.existsSync(oldFile), false, `重建把旧族文件写回来了：${oldFile}`)
  const rebuiltTargetBucket = rebuiltManifest.buckets.find((bucket) => String(bucket.typeId) === typeId && String(bucket.family) === target.family)
  assert.ok(rebuiltTargetBucket !== undefined, '重建后目标族桶丢失')
  assert.equal(Number(rebuiltTargetBucket.count), target.count + 1, `重建后目标族计数应为 ${target.count + 1}，实际 ${rebuiltTargetBucket.count}`)
  assert.equal(idsInFile(targetFile).length, target.count + 1, `重建后目标族文件行数应为 ${target.count + 1}，实际 ${idsInFile(targetFile).length}`)
  const rebuiltRow = rebuilt.experiences.find((item) => String(item.id) === String(row.id))
  assert.equal(rebuiltRow.family, target.family, '重建后改族结果丢失')
  assert.equal(rebuiltRow.hits, changedRow.hits, '重建后 hits 被改写')
  assert.equal(shardsMismatch(dir, rebuiltManifest), false, '改族重建后 manifest 与 library/ 不一致')

  console.log(`[r6-realuse] ④ 1 行族「${typeId}/${oldFamily}」（${row.id}）改为「${target.family}」：旧文件删除、旧桶消失，目标族 ${target.count}→${target.count + 1} 行`)
  console.log(`[r6-realuse] ④ 立即删 manifest 重建：${rebuilt.experiences.length} 条逐条相等，旧族未被复活，buckets/类型名与删前一致`)
})

test('⑤ 全程真实库只读：全树 sha256 前后一致，真实库未出现 library/', () => {
  const realTreeAfter = snapshotRealLibrary()
  const realManifestShaAfter = sha256File(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(realManifestShaAfter, realManifestShaBefore, '真实库 manifest.json 被改动了')
  assert.equal(realTreeAfter.files, realTreeBefore.files, `真实库文件数变了：${realTreeBefore.files} → ${realTreeAfter.files}`)
  assert.equal(realTreeAfter.digest, realTreeBefore.digest, '真实库全树 sha256 摘要变了')
  assert.deepEqual(realTreeAfter.map, realTreeBefore.map, '真实库有文件内容被改动')
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, '真实库里出现了迁移产物 library/')
  console.log(`[r6-realuse] ⑤ 真实库 ${realTreeAfter.files} 个文件全树 sha256 前后一致；digest=${realTreeAfter.digest.slice(0, 16)}…；manifest=${realManifestShaAfter.slice(0, 16)}…；无 library/`)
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
