/**
 * 0.27.0 P0 · R8 · 模拟真实使用：真实库只读复本上的「迁移 → 召回 → 连记 → 改族」
 *
 * 被测：0.27.0 P0 分族存储（HEAD b9b2ed4；R1~R7 累计修 55 缺陷）。
 * 布局：`library/<typeId 清洗>/<清洗族名~sha1前8>[.N].jsonl` + `_type.json` / `_index.json`；
 * manifest schema 3 / layout "family"。
 *
 * 与 R7 realuse 不重复的角度（R7 已覆盖 12 分类逐类读、200 条召回、20 条连记、1 行族改族、23 文件哈希）：
 *   ① 迁移后 **12 个分类逐一快照**：先给每个分类目录做「相对路径→sha256」快照，再按 12 个分类
 *      各做一轮 `readStore` + `readShardRecordsOfTypes(该分类)` + `engine.snapshot`；
 *      每轮都要求 **12 个分类目录（含 _type.json/_index.json）全部与基线逐字节相等**，
 *      即「读一个分类不写自己、也不写别的分类」；12 轮后 manifest/usage 也不变。
 *   ② **300 条真实意图召回**（`all:true`，limit 1/2/3/5/8 交错，两个窗口实例轮换）：
 *      真实库 200 条可见意图循环取 300 次；候选 evidence 必须在库且可见、同结果不重复，
 *      召回面覆盖全部 11 个可见分类；只追加 300 行 usage，manifest/library 一字节不变。
 *   ③ **连续 30 条记录**（显式族 12 / 动作标签推导族 10 / 无族 7 / 不填 typeName 慢路径 1）：
 *      - 前 29 条全走局部写：4 个未触及分类目录逐文件 sha256 不变；
 *      - 第 30 条不填 typeName 走全量写：4 个未触及分类的族文件/_type.json 仍不变，
 *        `_index` 语义不变；
 *      - 每条按 receipt 落对分类/族文件；磁盘上 id 唯一、行数与读库相等；
 *      - 删 manifest 原地重建：404 条逐条 JSON 全等，buckets/stats/类型名/_index/族文件内容全部恢复。
 *   ④ **5 个族各改一次族再重建**（合并到既有族 2 / 搬到全新族 2 / 两行族搬走一行 1 /
 *      未分族首次指定族 1）：每轮校验旧族文件与桶（清空即删、未清空则剩正确行数）、
 *      目标族 +1、磁盘 id 唯一；随后删 manifest 重建，旧族不复活、行内容逐条相等。
 *   ⑤ 真实库 **23 个数据文件**（manifest + tag-registry + usage + 20 个 buckets 分片）sha256
 *      前后一致；真实库不出现 library/，manifest 仍是未迁移的 schema 2。
 *
 * 纪律：
 *   - 不 commit、不改版本号、不改 kernel/ui/client 源码；
 *   - 真实库只读，所有写入都发生在 os.tmpdir() 复本；
 *   - 只用公开入口（readStore / readManifest / readUsage / readShardRecordsOfTypes /
 *     shardsMismatch / storage* / familyOf / familyRelPath / familyDirOf / createTools /
 *     createEngine / 迁移 CLI / engram_record / engram_recall）。
 *
 * Run: node --test kernel/tests/iter-0270-r8-realuse.test.mjs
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
  bucketTextOf,
  contentHash,
  familyDirOf,
  familyOf,
  familyRelPath,
  readShardRecordsOfTypes,
  shardsMismatch,
  storageBytes,
  storageFileCount,
  storageUsage,
} from '../shard-store.js'
import { readManifest, readStore, readUsage, visibleExperiences } from '../store.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_DIR = process.env.ENGRAM_REAL_LIB || 'C:/Users/yh/WorkDeepSeek/.exp'
const MIGRATE_TOOL = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')
const SESSION_ID = 'sess-0270-r8-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/r8realuse' } } } }
const ANOTHER_EXEC = { agent: { id: 'sess-0270-r8-realuse-window2', session: { header: { cwd: 'C:/work/r8realuse2' } } } }
const BASE_COPY_FILES = ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']

/** 迁移后的已知口径（真实库 374 行；R7/R8 实测相同）。 */
const MIGRATED_TOTAL = 374
const MIGRATED_BUCKETS = 41
const MIGRATED_TYPES = 12
const MIGRATED_UNFILED = 144
const MIGRATED_VISIBLE_INTENTS = 200
const MIGRATED_VISIBLE_TYPES = 11

const RECALL_COUNT = 300
const RECALL_LIMITS = [1, 2, 3, 5, 8]
const RECORD_COUNT = 30
const NEW_TYPE_NAME = 'R8模拟分类'

/** 4 个不参与记录的既有分类：用来验证局部写/慢路径都不碰未触及分类。 */
const UNTOUCHED_TYPE_NAMES = ['内容', '网络 / 心跳', '工作台整理', '测试与验收']

/**
 * 30 条连续记录：
 *   - 显式族 12（含新建分类 R8模拟分类、同族两行、显式族覆盖动作标签）；
 *   - 动作标签推导族 10（只给 typeName，族键取 context 里第一个动作面标签）；
 *   - 无族 7（只有对象/主题标签，落「未分族」）；
 *   - 不填 typeName 1（慢路径，真实模型习惯落未分类）。
 * 全部意图互不相同（同做法键逐字比较），因此每条都应 `action=added`。
 */
const RECORD_CASES = [
  // —— 显式族 12 ——
  {
    intent: 'R8 把开发分类的一条经验按显式族落盘并核对族文件路径',
    action: 'R8落盘开发显式族',
    outcome: 'success',
    typeName: '开发',
    context: ['代码', '校验'],
    family: 'R8甲族',
    expectFamily: 'R8甲族',
  },
  {
    intent: 'R8 把办公分类的一条经验按显式族落盘并核对族文件路径',
    action: 'R8落盘办公显式族',
    outcome: 'success',
    typeName: '办公',
    context: ['Word', '编写'],
    family: 'R8乙族',
    expectFamily: 'R8乙族',
  },
  {
    intent: 'R8 为项目分类登记一条显式族经验用于改族复验',
    action: 'R8登记项目显式族甲行',
    outcome: 'success',
    typeName: '项目',
    context: ['项目', '提交'],
    family: 'R8丙族',
    expectFamily: 'R8丙族',
  },
  {
    intent: 'R8 再为项目分类的同一个显式族登记第二条经验',
    action: 'R8登记项目显式族乙行',
    outcome: 'partial',
    typeName: '项目',
    context: ['项目', '分类'],
    family: 'R8丙族',
    expectFamily: 'R8丙族',
  },
  {
    intent: 'R8 为运维分类登记一条单行显式族经验',
    action: 'R8登记运维显式族',
    outcome: 'success',
    typeName: '运维',
    context: ['运维', '恢复'],
    family: 'R8丁族',
    expectFamily: 'R8丁族',
  },
  {
    intent: 'R8 为系统分类登记一条显式族经验',
    action: 'R8登记系统显式族',
    outcome: 'success',
    typeName: '系统',
    context: ['系统', '修复'],
    family: 'R8戊族',
    expectFamily: 'R8戊族',
  },
  {
    intent: 'R8 为测试迭代分类登记一条显式族经验',
    action: 'R8登记测试迭代显式族',
    outcome: 'success',
    typeName: '测试迭代',
    context: ['测试', '校验'],
    family: 'R8己族',
    expectFamily: 'R8己族',
  },
  {
    intent: 'R8 在开发分类再建一个显式族并核对族文件',
    action: 'R8开发再建显式族',
    outcome: 'success',
    typeName: '开发',
    context: ['代码', '分类'],
    family: 'R8庚族',
    expectFamily: 'R8庚族',
  },
  {
    intent: 'R8 在测试迭代分类再建一个显式族并核对索引',
    action: 'R8测试迭代再建显式族',
    outcome: 'success',
    typeName: '测试迭代',
    context: ['测试', '编写'],
    family: 'R8辛族',
    expectFamily: 'R8辛族',
  },
  {
    intent: 'R8 为验收判据分类登记一条显式族经验',
    action: 'R8登记验收判据显式族',
    outcome: 'accepted',
    typeName: '验收 / 判据',
    context: ['验收'],
    family: 'R8壬族',
    expectFamily: 'R8壬族',
  },
  {
    intent: 'R8 为新建的模拟分类登记第一条带新族的经验行',
    action: 'R8登记新分类第一行',
    outcome: 'success',
    typeName: NEW_TYPE_NAME,
    context: ['测试', '分类'],
    family: 'R8新分类族',
    expectFamily: 'R8新分类族',
  },
  {
    intent: 'R8 为新建的模拟分类登记第二条同族经验行',
    action: 'R8登记新分类第二行',
    outcome: 'partial',
    typeName: NEW_TYPE_NAME,
    context: ['测试', '验收'],
    family: 'R8新分类族',
    expectFamily: 'R8新分类族',
  },
  // —— 动作标签推导族 10（不给 family）——
  {
    intent: 'R8 顺着上下文里的校验动作标签验证开发分类的族推导',
    action: 'R8验证开发动作标签推导族',
    outcome: 'success',
    typeName: '开发',
    context: ['代码', '校验'],
    expectFamily: '校验',
  },
  {
    intent: 'R8 用 Word 上下文里的编写动作标签确认办公分类的族归属',
    action: 'R8确认办公编写动作族归属',
    outcome: 'success',
    typeName: '办公',
    context: ['Word', '编写'],
    expectFamily: '编写',
  },
  {
    intent: 'R8 按提交动作标签检查项目分类的族推导',
    action: 'R8检查项目提交动作族',
    outcome: 'success',
    typeName: '项目',
    context: ['项目', '提交'],
    expectFamily: '提交',
  },
  {
    intent: 'R8 按恢复动作标签检查运维分类的族推导是否取第一个动作面',
    action: 'R8检查运维恢复动作族',
    outcome: 'success',
    typeName: '运维',
    context: ['运维', '恢复'],
    expectFamily: '恢复',
  },
  {
    intent: 'R8 按修复动作标签验证系统分类的族推导',
    action: 'R8验证系统修复动作族',
    outcome: 'success',
    typeName: '系统',
    context: ['系统', '修复'],
    expectFamily: '修复',
  },
  {
    intent: 'R8 在测试迭代分类里用校验动作标签覆盖既有校验族',
    action: 'R8覆盖测试迭代校验动作族',
    outcome: 'success',
    typeName: '测试迭代',
    context: ['测试', '校验'],
    expectFamily: '校验',
  },
  {
    intent: 'R8 在验收判据分类里用验收动作标签推导族键',
    action: 'R8推导验收判据验收动作族',
    outcome: 'success',
    typeName: '验收 / 判据',
    context: ['验收'],
    expectFamily: '验收',
  },
  {
    intent: 'R8 在开发分类里用分类动作标签推导族键',
    action: 'R8推导开发分类动作族',
    outcome: 'success',
    typeName: '开发',
    context: ['代码', '分类'],
    expectFamily: '分类',
  },
  {
    intent: 'R8 在开发分类里用注册动作标签推导族键',
    action: 'R8推导开发注册动作族',
    outcome: 'success',
    typeName: '开发',
    context: ['代码', '注册'],
    expectFamily: '注册',
  },
  {
    intent: 'R8 在办公分类里用提交动作标签推导族键',
    action: 'R8推导办公提交动作族',
    outcome: 'success',
    typeName: '办公',
    context: ['Word', '提交'],
    expectFamily: '提交',
  },
  // —— 无族 7（只有对象/主题标签）——
  {
    intent: 'R8 记录一条只有代码对象标签、没有动作标签的开发无族经验',
    action: 'R8记录开发无族经验',
    outcome: 'success',
    typeName: '开发',
    context: ['代码'],
    expectFamily: null,
  },
  {
    intent: 'R8 记录一条只有 Word 对象标签的办公无族经验',
    action: 'R8记录办公无族经验',
    outcome: 'success',
    typeName: '办公',
    context: ['Word'],
    expectFamily: null,
  },
  {
    intent: 'R8 记录一条只有项目主题标签的项目无族经验',
    action: 'R8记录项目无族经验',
    outcome: 'success',
    typeName: '项目',
    context: ['项目'],
    expectFamily: null,
  },
  {
    intent: 'R8 记录一条只有运维主题标签的运维无族经验',
    action: 'R8记录运维无族经验',
    outcome: 'success',
    typeName: '运维',
    context: ['运维'],
    expectFamily: null,
  },
  {
    intent: 'R8 记录一条只有测试主题标签的测试迭代无族经验',
    action: 'R8记录测试迭代无族经验',
    outcome: 'failed',
    typeName: '测试迭代',
    context: ['测试'],
    expectFamily: null,
  },
  {
    intent: 'R8 记录一条只有系统主题标签的系统无族经验',
    action: 'R8记录系统无族经验',
    outcome: 'success',
    typeName: '系统',
    context: ['系统'],
    expectFamily: null,
  },
  {
    intent: 'R8 记录一条只有 DSH插件对象标签的开发无族学习',
    action: 'R8记录插件开发无族学习',
    outcome: 'success',
    typeName: '开发',
    context: ['DSH插件'],
    expectFamily: null,
  },
  // —— 不填 typeName：按真实模型习惯落未分类；这条走慢路径（全量写）——
  {
    intent: '不指定分类、只凭代码对象标签记录一条未分类经验',
    action: '记录未分类无族经验',
    outcome: 'success',
    typeName: undefined,
    context: ['代码'],
    expectFamily: null,
    expectTypeName: '未分类',
  },
]

/**
 * 5 个「改族」轮次：每轮挑一个族里的一行，用 engram_record 同做法重记并指定新族。
 *   - 合并到既有族：目标族本来就有行，改完 +1；
 *   - 搬到全新族：目标族本来不存在，改完新建 1 行族文件；
 *   - 两行族搬走一行：旧族文件保留 1 行，不能整族删除；
 *   - 未分族首次指定族：旧行没有 family 字段，写后旧族文件少一行。
 * 旧族名（除「未分族」）都刻意取全库唯一名，避免与其他分类同名族文件的清理保护互相干扰。
 */
const FAMILY_ROUNDS = [
  {
    label: '开发分类「R8甲族」整族并入既有「校验」族',
    typeName: '开发',
    oldFamily: 'R8甲族',
    targetFamily: '校验',
    targetKind: 'existing',
    expectedOldRows: 1,
  },
  {
    label: '办公分类「R8乙族」整族搬到全新族「R8新族二」',
    typeName: '办公',
    oldFamily: 'R8乙族',
    targetFamily: 'R8新族二',
    targetKind: 'new',
    expectedOldRows: 1,
  },
  {
    label: '项目分类两行族「R8丙族」搬走一行，旧族留 1 行',
    typeName: '项目',
    oldFamily: 'R8丙族',
    targetFamily: '提交',
    targetKind: 'existing',
    expectedOldRows: 2,
  },
  {
    label: '运维分类「R8丁族」整族并入既有「恢复」族',
    typeName: '运维',
    oldFamily: 'R8丁族',
    targetFamily: '恢复',
    targetKind: 'existing',
    expectedOldRows: 1,
  },
  {
    label: '系统分类未分族行首次指定族「R8新族五」',
    typeName: '系统',
    oldFamily: '未分族',
    targetFamily: 'R8新族五',
    targetKind: 'new',
    expectedOldRows: 5,
  },
]

const tmpDirs = new Set()
const session = {
  dir: null,
  store: null,
  manifest: null,
  baselineTypeSnapshot: {},
  baselineIndexes: {},
  receipts: [],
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
  const dir = newTempDir(`exp0270-r8-${tag}-`)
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
    cwd: 'C:/work/r8realuse',
  }, (definition) => definition)
}

function makeEngineFor(dataDir) {
  return createEngine({
    dataDir,
    config: {
      ...ENGINE_CONFIG_DEFAULTS,
      dataDir,
      sessionsRoot: path.join(dataDir, 'sessions'),
      cwd: 'C:/work/r8realuse',
    },
  })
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

/** `_index.json` 的语义归一（families 顺序不作为契约，按文件排序后比较）。 */
function normalizeIndex(parsed) {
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

function normalizeIndexFile(file) {
  return normalizeIndex(readJson(file))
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
    // 与读路径同口径：只认带 _type/_index 的分类目录，或 ty_* 目录；foreign/hidden 目录不是经验。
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

/** 12 个分类目录逐一快照（相对路径 → sha256）。 */
function snapshotTypeDirs(dataDir, manifest) {
  return new Map(manifest.types.map((type) => [String(type.id), snapshotTree(familyDirOf(dataDir, String(type.id)))]))
}

function assertTypeSnapshotsEqual(actual, expected, label) {
  const problems = []
  for (const [typeId, snapshot] of expected) {
    const now = actual.get(typeId)
    if (JSON.stringify(now) !== JSON.stringify(snapshot)) {
      const keys = new Set([...Object.keys(snapshot || {}), ...Object.keys(now || {})])
      const changed = [...keys].filter((key) => (snapshot || {})[key] !== (now || {})[key])
      problems.push(`${typeId}: ${changed.slice(0, 6).join(', ')}`)
    }
  }
  assert.deepEqual(problems, [], `${label}：\n- ${problems.slice(0, 8).join('\n- ')}`)
}

/** 磁盘上的文件快照去掉 `_index.json`（未触及分类的 `_index` 允许被全量写按同一事实重排）。 */
function stripIndexSnapshot(snapshot) {
  return Object.fromEntries(Object.entries(snapshot).filter(([name]) => name !== '_index.json'))
}

before(() => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, `前置：真实库应还没迁移（不该有 library/）：${REAL_DIR}`)
  const realManifest = readJson(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(Number(realManifest.schema), 2, `前置：真实库 schema 应为 2，实际 ${realManifest.schema}`)
  assert.equal(realManifest.layout, undefined, `前置：真实库不应有 layout，实际 ${realManifest.layout}`)
  realDataBefore = snapshotRealData()
  assert.equal(realDataBefore.count, 23, `前置：真实库数据文件应为 23 个，实际 ${realDataBefore.count}：${Object.keys(realDataBefore.files).join(', ')}`)
  console.log(`[r8-realuse] 真实库：${REAL_DIR}`)
  console.log(`[r8-realuse] 真实库数据文件 ${realDataBefore.count} 个，digest=${realDataBefore.digest.slice(0, 16)}…`)
})

/* ---------------------------------------------------------------- ① */

test('① 迁移后 12 个分类逐一快照：12 轮读全库/按类读分片/snapshot 后每个分类目录一字节不变', { timeout: 600000 }, () => {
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
  assert.equal(manifest.types.length, MIGRATED_TYPES, `迁移后应是 ${MIGRATED_TYPES} 个分类，实际 ${manifest.types.length}`)
  const unfiled = manifest.buckets.filter((bucket) => String(bucket.family) === '未分族').reduce((sum, bucket) => sum + Number(bucket.count || 0), 0)
  assert.equal(unfiled, MIGRATED_UNFILED, `迁移后未分族应为 ${MIGRATED_UNFILED}，实际 ${unfiled}`)

  // 12 个分类目录逐一快照（含 _type.json/_index.json）。
  const baselineSnapshot = snapshotTypeDirs(dir, manifest)
  assert.equal(baselineSnapshot.size, MIGRATED_TYPES, '快照的分类数不对')
  for (const type of manifest.types) {
    const typeId = String(type.id)
    const typeName = String(type.name)
    const rows = rowsOfType(store, typeId)
    assert.ok(rows.length > 0, `迁移后分类 ${typeId}（${typeName}）应是非空分类（真实库 12 类都有行）`)
    const index = normalizeIndexFile(path.join(familyDirOf(dir, typeId), '_index.json'))
    assert.equal(index.created, false, `迁移后非空分类 ${typeId}（${typeName}）不应带 created:true`)
    assert.equal(index.total, rows.length, `迁移后 ${typeId}（${typeName}）_index.total 与行数不一致`)
    assertFamilyIndexMatchesDisk(dir, manifest, typeId, rows, '① 迁移后基线')
  }

  const engine = makeEngineFor(dir)
  const manifestFile = path.join(dir, 'manifest.json')
  const manifestShaBefore = sha256File(manifestFile)
  const usageBefore = readUsage(dir, 20000).length
  const summary = []

  for (const type of manifest.types) {
    const typeId = String(type.id)
    const typeName = String(type.name)

    // 每轮都重新 readStore：真实使用里每次打开分类页都会读一次全库。
    const currentStore = readStore(dir)
    const rows = rowsOfType(currentStore, typeId)
    const baselineRows = rowsOfType(store, typeId)
    assert.deepEqual(
      rows.map((row) => String(row.id)).sort(),
      baselineRows.map((row) => String(row.id)).sort(),
      `${typeId}（${typeName}）两次 readStore 行集合不一致`,
    )

    // 按类读分片：只读该类型在 manifest 里声明的桶，行集合必须与全库读一致。
    const byType = readShardRecordsOfTypes(dir, manifest, [typeId])
    assert.deepEqual(
      byType.records.map((row) => String(row.id)).sort(),
      rows.map((row) => String(row.id)).sort(),
      `${typeId}（${typeName}）按类读分片与全库读不一致`,
    )
    for (const row of rows) {
      assert.equal(String(row.typeId || 'ty_other'), typeId, `${typeId}（${typeName}）混入别的分类的行：${row.id}`)
    }

    assertFamilyIndexMatchesDisk(dir, manifest, typeId, rows, '① 逐一快照读取中')

    // 读这个分类：全部 12 个分类目录（不只是当前分类）都必须与基线逐字节一致。
    const nowSnapshot = snapshotTypeDirs(dir, manifest)
    assertTypeSnapshotsEqual(nowSnapshot, baselineSnapshot, `① 读取分类 ${typeId}（${typeName}）后目录被改动`)

    // engine.snapshot：存储口径必须是全库的一部分。
    const snap = engine.snapshot()
    assert.equal(snap.exists, true, `${typeId}（${typeName}）snapshot.exists 为 false`)
    assert.equal(snap.corrupt, false, `${typeId}（${typeName}）snapshot.corrupt 为 true：${snap.parseError}`)
    assert.equal(snap.parseError, '', `${typeId}（${typeName}）snapshot 有解析错误：${snap.parseError}`)
    assert.equal(snap.file, manifestFile, `${typeId}（${typeName}）snapshot.file 不是 manifest.json：${snap.file}`)
    assert.equal(snap.manifest.layout, FAMILY_LAYOUT, `${typeId}（${typeName}）snapshot.manifest.layout 不是 family`)
    assert.equal(snap.manifest.buckets.length, manifest.buckets.length, `${typeId}（${typeName}）snapshot 桶数与 readManifest 不一致`)
    assert.deepEqual(snap.manifest.stats.byType[typeId], manifest.stats.byType[typeId], `${typeId}（${typeName}）snapshot 统计项与 readManifest 不一致`)
    assert.equal(snap.bytes, snap.storage.totalBytes, `${typeId}（${typeName}）snapshot.bytes 与 storage.totalBytes 不一致`)
    const usage = storageUsage(dir)
    for (const key of ['manifestBytes', 'bucketBytes', 'bucketFiles', 'coldBytes', 'coldFiles', 'fileCount', 'totalBytes']) {
      assert.equal(Number(snap.storage[key]), Number(usage[key]), `${typeId}（${typeName}）snapshot.storage.${key}=${snap.storage[key]}，storageUsage=${usage[key]}`)
    }
    assert.equal(Number(snap.storage.fileCount), storageFileCount(dir), `${typeId}（${typeName}）snapshot.storage.fileCount 与 storageFileCount 不一致`)
    assert.equal(Number(snap.storage.totalBytes), storageBytes(dir), `${typeId}（${typeName}）snapshot.storage.totalBytes 与 storageBytes 不一致`)

    summary.push({ typeId, typeName, rows: rows.length, visible: visibleRows(rows).length, families: manifest.buckets.filter((bucket) => String(bucket.typeId) === typeId).length })
  }

  // 12 轮读 + 12 次 snapshot 都是只读的：manifest / library / usage 一个字节都不该变。
  assert.equal(sha256File(manifestFile), manifestShaBefore, '12 轮逐一读取改写了 manifest.json')
  assertTypeSnapshotsEqual(snapshotTypeDirs(dir, manifest), baselineSnapshot, '12 轮逐一读取后分类目录被改动')
  assert.equal(readUsage(dir, 20000).length, usageBefore, '12 轮逐一读取追加了 usage')

  session.dir = dir
  session.store = store
  session.manifest = manifest
  session.baselineTypeSnapshot = Object.fromEntries(baselineSnapshot)
  session.baselineIndexes = {}
  for (const type of manifest.types) {
    const typeId = String(type.id)
    session.baselineIndexes[typeId] = normalizeIndexFile(path.join(familyDirOf(dir, typeId), '_index.json'))
  }
  const perType = summary.map((item) => `${item.typeName}:${item.rows}行/${item.visible}可见/${item.families}族`).join('；')
  console.log(`[r8-realuse] ① 迁移后 ${store.experiences.length} 条 / ${manifest.buckets.length} 桶 / ${manifest.types.length} 分类（未分族 ${unfiled}）`)
  console.log(`[r8-realuse] ① 12 分类逐一快照：${perType}`)
  console.log('[r8-realuse] ① 12 轮 readStore + 按类读分片 + engine.snapshot：每轮后 12 个分类目录（含 _type/_index）逐字节不变；manifest/usage 未变')
})

/* ---------------------------------------------------------------- ② */

test(`② ${RECALL_COUNT} 条真实意图召回（all:true，两个窗口实例）：候选合法、覆盖 ${MIGRATED_VISIBLE_TYPES} 个可见分类、只追加 usage`, { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const store = readStore(dir)
  assert.equal(store.experiences.length, MIGRATED_TOTAL)

  const visible = visibleExperiences(store).filter((row) => row.verdict !== 'skipped' && String(row.intent || '').trim() !== '')
  assert.equal(visible.length, MIGRATED_VISIBLE_INTENTS, `真实可见意图应为 ${MIGRATED_VISIBLE_INTENTS} 条，实际 ${visible.length}`)
  const uniqueIntents = new Set(visible.map((row) => String(row.intent).trim()))
  assert.equal(uniqueIntents.size, MIGRATED_VISIBLE_INTENTS - 2, `真实库唯一意图数应为 ${MIGRATED_VISIBLE_INTENTS - 2}（2 条重复），实际 ${uniqueIntents.size}`)

  const storeIds = new Set(store.experiences.map((row) => String(row.id)))
  const visibleIds = new Set(visible.map((row) => String(row.id)))
  const rowById = new Map(store.experiences.map((row) => [String(row.id), row]))
  const expectedTypes = new Set(visible.map((row) => String(row.typeId || 'ty_other')))
  assert.equal(expectedTypes.size, MIGRATED_VISIBLE_TYPES, `真实可见分类应为 ${MIGRATED_VISIBLE_TYPES} 个，实际 ${expectedTypes.size}`)

  const windowA = makeToolsFor(dir)
  const windowB = makeToolsFor(dir)
  const recallA = toolOf(windowA, 'engram_recall')
  const recallB = toolOf(windowB, 'engram_recall')

  const manifestFile = path.join(dir, 'manifest.json')
  const manifestBefore = fs.readFileSync(manifestFile, 'utf8')
  const treeBefore = snapshotTree(path.join(dir, 'library'))
  const usageBefore = readUsage(dir, 20000).length

  const typeCoverage = new Set()
  let totalCandidates = 0
  const startedAt = Date.now()

  for (let i = 0; i < RECALL_COUNT; i += 1) {
    // 300 次查询循环使用真实库 200 个可见意图（模拟一天里反复问相近问题）。
    const source = visible[i % visible.length]
    const intent = String(source.intent)
    const limit = RECALL_LIMITS[i % RECALL_LIMITS.length]
    const tool = i % 2 === 0 ? recallA : recallB
    const exec = i % 2 === 0 ? EXEC : ANOTHER_EXEC
    let out
    try {
      out = tool.execute({ intent, limit, all: true }, exec)
    } catch (error) {
      assert.fail(`engram_recall 崩溃（第 ${i + 1} 条「${intent.slice(0, 50)}」）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `召回没有返回对象（第 ${i + 1} 条）`)
    assert.ok(Array.isArray(out.candidates), `召回 candidates 不是数组（第 ${i + 1} 条）`)
    assert.ok(out.candidates.length >= 1, `真实意图召回 0 条（第 ${i + 1} 条「${intent.slice(0, 60)}」）`)
    assert.ok(out.candidates.length <= limit, `召回候选超过 limit=${limit}（第 ${i + 1} 条）：${out.candidates.length}`)
    const evidenceIds = []
    for (const candidate of out.candidates) {
      assert.ok(Array.isArray(candidate.evidence) && candidate.evidence.length > 0, `候选缺 evidence（第 ${i + 1} 条）`)
      const evidenceId = String((candidate.evidence[0] || {}).id || '')
      assert.ok(evidenceId !== '', `候选 evidence[0].id 为空（第 ${i + 1} 条）`)
      assert.ok(storeIds.has(evidenceId), `候选证据 id 不在库里：${evidenceId}（第 ${i + 1} 条）`)
      assert.ok(visibleIds.has(evidenceId), `候选证据 id 不可见（已删除/被取代/退休/跳过）：${evidenceId}（第 ${i + 1} 条）`)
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
    `${RECALL_COUNT} 条召回命中的分类面应覆盖全部可见分类 ${expectedTypes.size} 个，实际 ${typeCoverage.size} 个：${[...typeCoverage].join(', ')}`,
  )
  assert.ok(totalCandidates >= RECALL_COUNT, `${RECALL_COUNT} 次召回总候选过少：${totalCandidates}`)

  // 召回只追加 usage；不重写经验库（manifest 与 library/ 一个字节都不变）。
  const usageAfter = readUsage(dir, 20000)
  assert.equal(usageAfter.length - usageBefore, RECALL_COUNT, `${RECALL_COUNT} 次召回应追加 ${RECALL_COUNT} 行 usage，实际 ${usageAfter.length - usageBefore}`)
  for (const row of usageAfter.slice(usageBefore)) {
    assert.equal(row.tool, 'engram_recall', `usage 行不是 engram_recall：${JSON.stringify(row).slice(0, 200)}`)
  }
  assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, '召回改写了 manifest.json')
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), treeBefore, '召回重写了 library/')
  assert.equal(readStore(dir).experiences.length, MIGRATED_TOTAL, '召回后经验条数变了')
  assert.equal(shardsMismatch(dir, readManifest(dir)), false, '召回后 manifest 与 library/ 不一致')

  const elapsedMs = Date.now() - startedAt
  console.log(`[r8-realuse] ② ${RECALL_COUNT} 条真实意图（${uniqueIntents.size} 个唯一 + 2 条重复循环）全部召回成功（${elapsedMs}ms），总候选 ${totalCandidates}；覆盖 ${typeCoverage.size} 个可见分类`)
  console.log(`[r8-realuse] ② manifest/library 未改写，usage 只追加 ${RECALL_COUNT} 行`)
})

/* ---------------------------------------------------------------- ③ */

test(`③ 连续 ${RECORD_COUNT} 条记录后删 manifest 原地重建：${MIGRATED_TOTAL + RECORD_COUNT} 条逐条相等，30 条归属逐条落对`, { timeout: 600000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  const dir = session.dir
  const before = readStore(dir)
  assert.equal(before.experiences.length, MIGRATED_TOTAL)
  const beforeManifest = readManifest(dir)
  const typeIdByName = new Map(beforeManifest.types.map((type) => [String(type.name), String(type.id)]))

  const untouchedTypeIds = UNTOUCHED_TYPE_NAMES.map((name) => {
    const typeId = typeIdByName.get(name)
    assert.ok(typeId !== undefined, `真实库缺分类「${name}」`)
    return typeId
  })
  assert.equal(untouchedTypeIds.length, 4, '应有 4 个未触及分类')
  const untouchedSnapshotBefore = new Map(untouchedTypeIds.map((typeId) => [typeId, snapshotTree(familyDirOf(dir, typeId))]))
  const untouchedIndexBefore = new Map(untouchedTypeIds.map((typeId) => [typeId, normalizeIndexFile(path.join(familyDirOf(dir, typeId), '_index.json'))]))

  const phaseATypeIds = new Set(RECORD_CASES.slice(0, RECORD_COUNT - 1).map((item) => typeIdByName.get(item.typeName)).filter(Boolean))
  assert.equal(phaseATypeIds.size, 7, `前 29 条应触及 7 个既有分类（另 2 条落在新建分类），实际 ${phaseATypeIds.size}`)

  const usageBefore = readUsage(dir, 20000).length
  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const receipts = []

  const runRecord = (item, index) => {
    const args = {
      intent: item.intent,
      action: item.action,
      outcome: item.outcome,
      context: item.context,
      ...(item.typeName === undefined ? {} : { typeName: item.typeName }),
      ...(item.family === undefined ? {} : { family: item.family }),
    }
    let out
    try {
      out = record.execute(args, EXEC)
    } catch (error) {
      assert.fail(`engram_record 崩溃（第 ${index + 1} 条「${item.intent.slice(0, 40)}」）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `engram_record 没返回回执（第 ${index + 1} 条）`)
    assert.ok(typeof out.id === 'string' && out.id !== '', `engram_record 回执缺 id（第 ${index + 1} 条）：${JSON.stringify(out).slice(0, 200)}`)
    assert.equal(out.action, 'added', `全新意图应新增而不是合并/取代（第 ${index + 1} 条）：${out.action}`)
    const expectedTypeName = item.expectTypeName || item.typeName
    assert.equal(String(out.typeName), String(expectedTypeName), `记录落到别的分类（第 ${index + 1} 条）：${out.typeName}，期望 ${expectedTypeName}`)
    receipts.push({ out, item })
  }

  // 阶段 A：前 29 条全部走分族局部写（不填 typeName 的慢路径用例被放在阶段 B）。
  for (let i = 0; i < RECORD_COUNT - 1; i += 1) runRecord(RECORD_CASES[i], i)

  // 局部写只动 touched：4 个未触及分类目录逐文件 sha256 必须不变。
  for (const typeId of untouchedTypeIds) {
    assert.deepEqual(
      snapshotTree(familyDirOf(dir, typeId)),
      untouchedSnapshotBefore.get(typeId),
      `局部写碰了未触及分类 ${typeId}（${typeNameMap(beforeManifest).get(typeId)}）`,
    )
  }
  // 触及的分类必须真的变了（否则说明记录没落盘）。
  for (const typeId of phaseATypeIds) {
    assert.notDeepEqual(
      snapshotTree(familyDirOf(dir, typeId)),
      session.baselineTypeSnapshot[typeId],
      `记录后触及分类 ${typeId}（${typeNameMap(beforeManifest).get(typeId)}）目录一个字节都没变`,
    )
  }

  // 阶段 B：不填 typeName 的第 30 条会让工具退回全量写。
  runRecord(RECORD_CASES[RECORD_COUNT - 1], RECORD_COUNT - 1)

  assert.equal(receipts.length, RECORD_COUNT)
  assert.equal(new Set(receipts.map(({ out }) => String(out.id))).size, RECORD_COUNT, `${RECORD_COUNT} 条记录拿到了重复 id`)
  session.receipts = receipts
  assert.equal(readUsage(dir, 20000).length - usageBefore, RECORD_COUNT, `记账应追加 ${RECORD_COUNT} 行 usage`)

  const after = readStore(dir)
  const expectedTotal = MIGRATED_TOTAL + RECORD_COUNT
  assert.equal(after.experiences.length, expectedTotal, `记账后应为 ${expectedTotal} 条，实际 ${after.experiences.length}`)
  assertRowsUnchangedById(after, before, `连续 ${RECORD_COUNT} 条记录后旧 ${MIGRATED_TOTAL} 条被改写`)

  const afterManifest = readManifest(dir)
  assert.equal(afterManifest.layout, FAMILY_LAYOUT, '记账后 layout 不是 family')
  assert.equal(afterManifest.schema, FAMILY_SCHEMA, `记账后 schema 不是 ${FAMILY_SCHEMA}`)
  assert.equal(afterManifest.types.length, MIGRATED_TYPES + 1, `记账后应多 1 个分类，实际 ${afterManifest.types.length}`)
  const newType = afterManifest.types.find((type) => String(type.name) === NEW_TYPE_NAME)
  assert.ok(newType !== undefined, `新建分类「${NEW_TYPE_NAME}」没有出现在 manifest.types 里`)
  const newTypeId = String(newType.id)
  assert.ok(fs.existsSync(path.join(familyDirOf(dir, newTypeId), '_type.json')), '新建分类目录缺 _type.json')
  assert.equal(readJson(path.join(familyDirOf(dir, newTypeId), '_type.json')).name, NEW_TYPE_NAME, '新建分类 _type.json 名字不对')

  // 每条新行：分类、族键、族文件、可见性都要与用例期望一致；磁盘上只能出现在一个族文件里。
  const afterById = new Map(after.experiences.map((row) => [String(row.id), row]))
  const diskById = assertDiskMatchesStore(dir, after, `③ ${RECORD_COUNT} 条记录后`)
  for (const { out, item } of receipts) {
    const id = String(out.id)
    const row = afterById.get(id)
    assert.ok(row !== undefined, `读回缺少刚记录的 id：${id}`)
    assert.equal(row.intent, item.intent, `新记录 intent 被改写：${id}`)
    assert.equal(row.action, item.action, `新记录 action 被改写：${id}`)
    assert.equal(row.outcome, item.outcome, `新记录 outcome 被改写：${id}`)
    const expectedTypeName = item.expectTypeName || item.typeName
    assert.equal(String(row.typeName), String(expectedTypeName), `新记录分类名不对：${id}`)
    if (item.expectFamily === null) {
      assert.equal(row.family, undefined, `无族记录不应写 family 字段：${id} → ${JSON.stringify(row.family)}`)
      assert.equal(familyOf(row), '未分族', `无族记录应落未分族：${id}`)
    } else {
      assert.equal(row.family, item.expectFamily, `族键没落对：${id} → ${JSON.stringify(row.family)}，期望 ${JSON.stringify(item.expectFamily)}`)
    }
    const expectedRel = familyRelPath(row.typeId, familyOf(row))
    assert.ok(fs.existsSync(path.join(dir, expectedRel)), `族文件不存在：${expectedRel}（${id}）`)
    assert.ok(diskById.get(id) !== undefined, `磁盘上找不到新记录：${id}`)
    assert.deepEqual(diskById.get(id), [expectedRel], `新记录应只出现在一个族文件：${id} → ${diskById.get(id).join(', ')}，期望 ${expectedRel}`)
    assert.ok(readRows(path.join(dir, expectedRel)).some((diskRow) => String(diskRow.id) === id), `族文件里没有新记录：${expectedRel}`)
  }

  const newTypeRows = rowsOfType(after, newTypeId)
  assert.equal(newTypeRows.length, 2, `新建分类应有 2 条，实际 ${newTypeRows.length}`)
  for (const row of newTypeRows) assert.equal(familyOf(row), 'R8新分类族', '新建分类的族键不是「R8新分类族」')
  assert.ok(fs.existsSync(path.join(dir, familyRelPath(newTypeId, 'R8新分类族'))), '新建分类的新族文件不存在')

  // 每个分类的 _index（含未触及的 4 个）、分桶、stats 全部与磁盘一致。
  const distinctBuckets = new Set(after.experiences.map((row) => `${String(row.typeId || 'ty_other')}\u0000${familyOf(row)}`))
  assert.equal(afterManifest.buckets.length, distinctBuckets.size, `记账后桶数应等于 (分类,族) 组合数 ${distinctBuckets.size}，实际 ${afterManifest.buckets.length}`)
  for (const type of afterManifest.types) {
    const typeId = String(type.id)
    assertFamilyIndexMatchesDisk(dir, afterManifest, typeId, rowsOfType(after, typeId), '③ 30 条记录后')
  }
  assertStatsMatchRows(afterManifest, after, '③ 30 条记录后')
  assert.equal(Number(afterManifest.stats.all), expectedTotal, `记账后 stats.all 应为 ${expectedTotal}，实际 ${afterManifest.stats.all}`)
  assert.equal(shardsMismatch(dir, afterManifest), false, '记账后 manifest 与 library/ 不一致')

  // 未触及分类在整轮（含全量写慢路径）之后：族文件/_type.json 内容仍不变；_index.json
  // 允许被全量写按同一事实重排（families 顺序不是契约），但 total/unfiled/count/bytes/hash 必须等价。
  for (const typeId of untouchedTypeIds) {
    const afterSnapshot = snapshotTree(familyDirOf(dir, typeId))
    const beforeSnapshot = untouchedSnapshotBefore.get(typeId)
    assert.deepEqual(stripIndexSnapshot(afterSnapshot), stripIndexSnapshot(beforeSnapshot), `整轮记录后未触及分类 ${typeId} 的族文件/_type.json 变了`)
    assert.deepEqual(
      normalizeIndexFile(path.join(familyDirOf(dir, typeId), '_index.json')),
      untouchedIndexBefore.get(typeId),
      `整轮记录后未触及分类 ${typeId} 的 _index 语义变了`,
    )
  }

  // 记录完立即删 manifest 原地重建：逐条 JSON 全等。
  const preDeletion = readStore(dir)
  const preManifest = readManifest(dir)
  const preLibrarySnapshot = snapshotTree(path.join(dir, 'library'))
  const preFamilyRelById = new Map()
  for (const type of preManifest.types) {
    const typeId = String(type.id)
    for (const bucket of preManifest.buckets.filter((item) => String(item.typeId) === typeId)) {
      for (const row of readRows(path.join(dir, String(bucket.file)))) preFamilyRelById.set(String(row.id), String(bucket.file))
    }
  }

  fs.rmSync(path.join(dir, 'manifest.json'))

  const rebuilt = readStore(dir)
  const rebuiltManifest = readManifest(dir)
  assert.equal(rebuilt.experiences.length, expectedTotal, `重建后应为 ${expectedTotal} 条，实际 ${rebuilt.experiences.length}`)
  assertRowsEqualById(rebuilt, preDeletion, '删 manifest 后原地重建')
  assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT, '重建后 layout 不是 family')
  assert.equal(rebuiltManifest.schema, FAMILY_SCHEMA, `重建后 schema 不是 ${FAMILY_SCHEMA}`)
  assert.deepEqual(normalizeBuckets(rebuiltManifest), normalizeBuckets(preManifest), '重建后的 buckets 声明与删前不一致')
  assert.deepEqual(typeNameMap(rebuiltManifest), typeNameMap(preManifest), '重建后的类型 id→名称与删前不一致')
  // 计数口径必须完全一致；topTokens 的预算降采样是既有行为（R7 已记观察项），这里只核计数。
  assert.deepEqual(statsCountView(rebuiltManifest.stats), statsCountView(preManifest.stats), '重建后的 stats 计数口径与删前不一致')
  assert.equal(shardsMismatch(dir, rebuiltManifest), false, '重建后 manifest 与 library/ 磁盘不一致')
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), preLibrarySnapshot, '重建后 library/ 的内容与删前不一致（丢行/改族/多文件/少文件）')
  for (const type of rebuiltManifest.types) {
    const typeId = String(type.id)
    assertFamilyIndexMatchesDisk(dir, rebuiltManifest, typeId, rowsOfType(rebuilt, typeId), '③ 删 manifest 重建后')
  }
  assertStatsMatchRows(rebuiltManifest, rebuilt, '③ 删 manifest 重建后')
  assertDiskMatchesStore(dir, rebuilt, '③ 删 manifest 重建后')

  // 每条新行的族归属逐条不漂移。
  for (const { out, item } of receipts) {
    const id = String(out.id)
    const row = rebuilt.experiences.find((candidate) => String(candidate.id) === id)
    assert.ok(row !== undefined, `重建后缺少刚记录的 id：${id}`)
    assert.equal(preFamilyRelById.get(id), familyRelPath(row.typeId, familyOf(row)), `重建后族文件归属变了：${id}`)
    if (item.expectFamily === null) {
      assert.equal(row.family, undefined, `重建后无族记录被补了 family：${id} → ${JSON.stringify(row.family)}`)
    } else {
      assert.equal(row.family, item.expectFamily, `重建后族键漂移：${id} → ${JSON.stringify(row.family)}`)
    }
  }

  const rebuiltDirs = fs.readdirSync(path.join(dir, 'library')).sort()
  const expectedDirs = rebuiltManifest.types.map((type) => String(type.id)).sort()
  assert.deepEqual(rebuiltDirs, expectedDirs, '重建后 library/ 分类目录与 manifest.types 不一致')

  const snap = makeEngineFor(dir).snapshot()
  assert.equal(snap.corrupt, false, `重建后 engine.snapshot 报损坏：${snap.parseError}`)
  assert.equal(Number(snap.manifest.stats.all), expectedTotal, `重建后 snapshot 总条数不是 ${expectedTotal}`)

  const familyOrigin = receipts.map(({ item }) => (item.expectFamily === null ? '无族' : (item.family === undefined ? `推导:${item.expectFamily}` : `显式:${item.expectFamily}`)))
  console.log(`[r8-realuse] ③ 连记 ${RECORD_COUNT} 条 → ${expectedTotal} 条 / ${afterManifest.buckets.length} 桶 / ${afterManifest.types.length} 分类`)
  console.log(`[r8-realuse] ③ 归属：${familyOrigin.join('；')}`)
  console.log(`[r8-realuse] ③ 前 29 条只动 7 个既有分类 + 1 个新建分类，4 个未触及分类目录逐文件 sha256 不变；慢路径全量写后 4 个未触及分类族文件仍不变`)
  console.log(`[r8-realuse] ③ 删 manifest 原地重建：${expectedTotal} 条逐条 JSON 全等；buckets/stats/类型名/_index/族文件内容全部恢复；30 条族归属逐条不漂移`)
})

/* ---------------------------------------------------------------- ④ */

test('④ 5 个族各改一次族再重建：旧族文件/桶按行数收敛，目标族 +1，删 manifest 后逐条相等且旧族不复活', { timeout: 900000 }, () => {
  assert.ok(session.dir !== null, '前置：① 没有完成迁移')
  assert.equal(session.receipts.length, RECORD_COUNT, `前置：③ 没有完成 ${RECORD_COUNT} 条记录`)
  const dir = session.dir
  const record = toolOf(makeToolsFor(dir), 'engram_record')
  const results = []

  for (let roundIndex = 0; roundIndex < FAMILY_ROUNDS.length; roundIndex += 1) {
    const round = FAMILY_ROUNDS[roundIndex]
    const label = `④ 第 ${roundIndex + 1} 次改族（${round.label}）`
    const pre = readStore(dir)
    const preManifest = readManifest(dir)
    const totalBefore = pre.experiences.length
    const type = preManifest.types.find((item) => String(item.name) === round.typeName)
    assert.ok(type !== undefined, `${label}：找不到分类「${round.typeName}」`)
    const typeId = String(type.id)
    const typeRows = rowsOfType(pre, typeId)
    const oldRows = typeRows.filter((row) => familyOf(row) === round.oldFamily)
    assert.equal(oldRows.length, round.expectedOldRows, `${label}：旧族「${round.oldFamily}」应有 ${round.expectedOldRows} 行，实际 ${oldRows.length}`)
    // 未分族轮次挑没有 family 字段的那一行；其它轮次取第一行。
    const row = round.oldFamily === '未分族' ? oldRows.find((item) => item.family === undefined) : oldRows[0]
    assert.ok(row !== undefined, `${label}：旧族里挑不到可改族的行`)
    if (round.oldFamily === '未分族') assert.equal(row.family, undefined, `${label}：未分族行不应有 family 字段`)

    const oldRel = familyRelPath(typeId, round.oldFamily)
    assert.ok(fs.existsSync(path.join(dir, oldRel)), `${label}：旧族文件不存在：${oldRel}`)
    const oldRowsOnDiskBefore = readRows(path.join(dir, oldRel))
    assert.equal(oldRowsOnDiskBefore.length, oldRows.length, `${label}：旧族文件行数与读库不一致`)

    const targetBucketBefore = preManifest.buckets.find((bucket) => String(bucket.typeId) === typeId && String(bucket.family) === round.targetFamily)
    const targetCountBefore = targetBucketBefore === undefined ? 0 : Number(targetBucketBefore.count)
    if (round.targetKind === 'existing') {
      assert.ok(targetCountBefore > 0, `${label}：目标族「${round.targetFamily}」本应已存在，实际桶为空`)
    } else {
      assert.equal(targetCountBefore, 0, `${label}：目标族「${round.targetFamily}」本应不存在，实际已有 ${targetCountBefore} 行`)
    }

    const hitsBefore = Number(row.hits || 1)
    const usageBefore = readUsage(dir, 20000).length
    let receipt
    try {
      receipt = record.execute({
        intent: row.intent,
        action: row.action,
        outcome: row.outcome,
        typeName: round.typeName,
        family: round.targetFamily,
      }, EXEC)
    } catch (error) {
      assert.fail(`${label}：engram_record 改族崩溃：${error && error.stack}`)
    }
    assert.equal(receipt.action, 'updated', `${label}：同做法重记应就地更新（改族），实际 ${receipt.action}`)
    assert.equal(String(receipt.id), String(row.id), `${label}：改族后 id 变了`)
    assert.equal(Number(receipt.hits), hitsBefore + 1, `${label}：改族后 hits 应为 ${hitsBefore + 1}，实际 ${receipt.hits}`)
    assert.equal(readUsage(dir, 20000).length - usageBefore, 1, `${label}：改族应只追加 1 行 usage`)

    const changed = readStore(dir)
    const changedManifest = readManifest(dir)
    assert.equal(changed.experiences.length, totalBefore, `${label}：改族不应改变总条数`)
    assertRowsUnchangedById(changed, pre, `${label}：改族重写了无关行`, new Set([String(row.id)]))

    const changedRow = changed.experiences.find((item) => String(item.id) === String(row.id))
    assert.ok(changedRow !== undefined, `${label}：改族后读不到目标行`)
    assert.equal(changedRow.family, round.targetFamily, `${label}：改族后族键应为「${round.targetFamily}」，实际「${changedRow.family}」`)
    assert.equal(familyOf(changedRow), round.targetFamily, `${label}：改族后 familyOf 仍是「${familyOf(changedRow)}」`)

    // 旧族文件：搬空即删除；没搬空则剩正确行数、其余行内容不变。
    const leftRows = oldRows.filter((item) => String(item.id) !== String(row.id))
    const oldFile = path.join(dir, oldRel)
    if (leftRows.length === 0) {
      assert.equal(fs.existsSync(oldFile), false, `${label}：旧族被搬空后文件仍存在：${oldRel}`)
    } else {
      assert.ok(fs.existsSync(oldFile), `${label}：旧族未搬空，文件却不见了：${oldRel}`)
      const leftOnDisk = readRows(oldFile)
      assert.equal(leftOnDisk.length, leftRows.length, `${label}：旧族文件应剩 ${leftRows.length} 行，实际 ${leftOnDisk.length}`)
      assert.deepEqual(
        leftOnDisk.map((item) => String(item.id)).sort(),
        leftRows.map((item) => String(item.id)).sort(),
        `${label}：旧族文件剩下的行不对`,
      )
    }

    // 目标族文件：+1 行且包含目标行。
    const targetRel = familyRelPath(typeId, round.targetFamily)
    assert.ok(fs.existsSync(path.join(dir, targetRel)), `${label}：目标族文件不存在：${targetRel}`)
    const targetRowsOnDisk = readRows(path.join(dir, targetRel))
    assert.equal(targetRowsOnDisk.length, targetCountBefore + 1, `${label}：目标族应有 ${targetCountBefore + 1} 行，实际 ${targetRowsOnDisk.length}`)
    assert.ok(targetRowsOnDisk.some((item) => String(item.id) === String(row.id)), `${label}：目标族文件里没有改过去的行`)

    // manifest 桶：旧族清空则消失，否则 -1；目标族 +1。
    const oldBucketAfter = changedManifest.buckets.find((bucket) => String(bucket.typeId) === typeId && String(bucket.family) === round.oldFamily)
    if (leftRows.length === 0) {
      assert.equal(oldBucketAfter, undefined, `${label}：改族后 manifest 仍登记旧族「${round.oldFamily}」`)
    } else {
      assert.ok(oldBucketAfter !== undefined, `${label}：改族后 manifest 丢了旧族「${round.oldFamily}」`)
      assert.equal(Number(oldBucketAfter.count), leftRows.length, `${label}：旧族 manifest 计数应为 ${leftRows.length}，实际 ${oldBucketAfter.count}`)
    }
    const targetBucketAfter = changedManifest.buckets.find((bucket) => String(bucket.typeId) === typeId && String(bucket.family) === round.targetFamily)
    assert.ok(targetBucketAfter !== undefined, `${label}：改族后 manifest 没有目标族「${round.targetFamily}」`)
    assert.equal(Number(targetBucketAfter.count), targetCountBefore + 1, `${label}：目标族 manifest 计数应为 ${targetCountBefore + 1}，实际 ${targetBucketAfter.count}`)
    assert.equal(shardsMismatch(dir, changedManifest), false, `${label}：改族后 manifest 与 library/ 不一致`)
    assertFamilyIndexMatchesDisk(dir, changedManifest, typeId, rowsOfType(changed, typeId), `${label} 改族后`)
    assertStatsMatchRows(changedManifest, changed, `${label} 改族后`)
    const changedDiskById = assertDiskMatchesStore(dir, changed, `${label} 改族后`)
    assert.deepEqual(changedDiskById.get(String(row.id)), [targetRel], `${label}：改过去的行应只出现在目标族文件里`)

    // 立即删 manifest 原地重建：行逐条相等、旧族不复活、library 内容与删前一致。
    const preDeleteSnapshot = snapshotTree(path.join(dir, 'library'))
    fs.rmSync(path.join(dir, 'manifest.json'))
    const rebuilt = readStore(dir)
    const rebuiltManifest = readManifest(dir)
    assert.equal(rebuilt.experiences.length, totalBefore, `${label}：重建后条数变了：${rebuilt.experiences.length}`)
    assertRowsEqualById(rebuilt, changed, `${label}：删 manifest 重建`)
    assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT, `${label}：重建后 layout 不是 family`)
    assert.equal(rebuiltManifest.schema, FAMILY_SCHEMA, `${label}：重建后 schema 不是 ${FAMILY_SCHEMA}`)
    assert.deepEqual(normalizeBuckets(rebuiltManifest), normalizeBuckets(changedManifest), `${label}：重建后的 buckets 与删前不一致`)
    assert.deepEqual(typeNameMap(rebuiltManifest), typeNameMap(changedManifest), `${label}：重建后的类型名与删前不一致`)
    assert.deepEqual(statsCountView(rebuiltManifest.stats), statsCountView(changedManifest.stats), `${label}：重建后的 stats 计数口径与删前不一致`)
    assert.equal(shardsMismatch(dir, rebuiltManifest), false, `${label}：重建后 manifest 与 library/ 不一致`)
    assert.deepEqual(snapshotTree(path.join(dir, 'library')), preDeleteSnapshot, `${label}：重建后 library/ 内容与删前不一致`)
    assertFamilyIndexMatchesDisk(dir, rebuiltManifest, typeId, rowsOfType(rebuilt, typeId), `${label} 重建后`)
    assertStatsMatchRows(rebuiltManifest, rebuilt, `${label} 重建后`)
    const rebuiltDiskById = assertDiskMatchesStore(dir, rebuilt, `${label} 重建后`)
    assert.deepEqual(rebuiltDiskById.get(String(row.id)), [targetRel], `${label}：重建后改过去的行跑到了别的族文件`)

    const rebuiltRow = rebuilt.experiences.find((item) => String(item.id) === String(row.id))
    assert.equal(rebuiltRow.family, round.targetFamily, `${label}：重建后改族结果丢失`)
    assert.equal(rebuiltRow.hits, changedRow.hits, `${label}：重建后 hits 被改写`)
    const resurrected = rebuiltManifest.buckets.find((bucket) => String(bucket.typeId) === typeId && String(bucket.family) === round.oldFamily)
    if (leftRows.length === 0) {
      assert.equal(resurrected, undefined, `${label}：重建把已不存在的旧族「${round.oldFamily}」复活了`)
      assert.equal(fs.existsSync(oldFile), false, `${label}：重建把旧族文件写回来了：${oldRel}`)
    } else {
      assert.equal(Number(resurrected.count), leftRows.length, `${label}：重建后旧族计数应为 ${leftRows.length}，实际 ${resurrected.count}`)
    }
    const rebuiltTargetBucket = rebuiltManifest.buckets.find((bucket) => String(bucket.typeId) === typeId && String(bucket.family) === round.targetFamily)
    assert.ok(rebuiltTargetBucket !== undefined, `${label}：重建后目标族桶丢失`)
    assert.equal(Number(rebuiltTargetBucket.count), targetCountBefore + 1, `${label}：重建后目标族计数应为 ${targetCountBefore + 1}，实际 ${rebuiltTargetBucket.count}`)

    results.push({ label, typeId, oldFamily: round.oldFamily, targetFamily: round.targetFamily, left: leftRows.length, targetCount: targetCountBefore + 1 })
    console.log(`[r8-realuse] ${label}：旧族「${round.oldFamily}」${leftRows.length === 0 ? '整族搬空、文件删除' : `剩 ${leftRows.length} 行`}；目标族「${round.targetFamily}」${targetCountBefore}→${targetCountBefore + 1} 行；删 manifest 重建后逐条相等、旧族未复活`)
  }

  assert.equal(results.length, FAMILY_ROUNDS.length, `应完成 ${FAMILY_ROUNDS.length} 次改族，实际 ${results.length}`)
  assert.equal(readStore(dir).experiences.length, MIGRATED_TOTAL + RECORD_COUNT, '5 次改族后总条数变了')
  console.log(`[r8-realuse] ④ 5 个族各改一次族并各重建一次：合并既有族 2、搬到全新族 2、两行族留 1 行 1、未分族首次指定族 1；全程总条数保持 ${MIGRATED_TOTAL + RECORD_COUNT}`)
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
  console.log(`[r8-realuse] ⑤ 真实库 ${realDataAfter.count} 个数据文件 sha256 前后一致；digest=${realDataAfter.digest.slice(0, 16)}…；无 library/，manifest 仍是 schema 2`)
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
