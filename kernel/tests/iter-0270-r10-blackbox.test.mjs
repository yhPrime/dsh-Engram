import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { readStore, writeStore } from '../store.js'

/**
 * 0.27.0 P0 分族存储 · R10 黑盒（公开入口的新组合）
 *
 * 只走公开入口：engram_record / engram_type / engram_feedback / engram_recall + 迁移工具 CLI；
 * 断言落在磁盘事实（族文件集合、`_index.json`、manifest）与工具回执上。
 *
 * 五个组合：
 *  1) engram_record 连续改族 5 次（含把唯一行搬空一族再重建）+ 三方对账；
 *  2) engram_type merge 两个分类下的同名族后的 created 状态（空分类标记 / createdAt）；
 *  3) engram_feedback helped/hurt 交替 5 次后的 G、反馈计数与召回证据；
 *  4) 迁移工具在「已分族且被工具改过」的库上 --dry-run 的字节级零写盘；
 *  5) 删 manifest 后 engram_recall 的族归属（文件集合、manifest.buckets、行内 family）。
 *
 * 夹具说明：迁移后先做一次 `writeStore(readStore())` 归一，把旧行的
 * GOutcome/GSource 补齐。否则读路径的归一会在后续全量写时给旧行加字段，
 * 让「只是重建 manifest」也改族文件内容——那是归一化的设计行为，不是缺陷。
 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const SCHEMA = 3
const TS = '2026-11-18T00:00:00.000Z'
const AGENT = { agent: { id: 'blackbox-0270-r10' } }
const OPS_TYPE_ID = 'ty_ops'

/* ---------------------------------------------------------------- 夹具 */

function seedStore() {
  return {
    version: 1,
    types: [
      { id: 'ty_dev', name: '开发', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'ty_office', name: '办公' },
      { id: OPS_TYPE_ID, name: '运维' },
    ],
    experiences: [
      { id: 'ex_push', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], hits: 2, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.5 },
      { id: 'ex_sibling', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '补发标签推送', action: 'git push --tags', context: ['DSH插件', '推送'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.3 },
      { id: 'ex_verify', typeId: 'ty_dev', typeName: '开发', family: '校验', intent: '跑测试校验契约', action: 'npm test', context: ['DSH插件', '校验'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.4 },
      { id: 'ex_office', typeId: 'ty_office', typeName: '办公', family: '编写', intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.2 },
    ],
  }
}

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r10-${label}-`))
}

function makeTools(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions'), usageLog: false, autoBind: false }, (definition) => definition)
}

function toolOf(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool !== undefined, `${name} 未注册`)
  return tool
}

function runMigrate(dataDir, extra = []) {
  try {
    const stdout = execFileSync(process.execPath, [MIGRATE_TOOL, '--data-dir', dataDir, ...extra], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, stdout: String(stdout), stderr: '' }
  } catch (error) {
    return {
      status: error.status === undefined ? 1 : error.status,
      stdout: String(error.stdout || ''),
      stderr: String(error.stderr || ''),
    }
  }
}

/** 迁移到分族布局并做一次归一（补齐旧行 GOutcome/GSource，避免「重建 manifest」被归一化干扰判据）。 */
function familyFixture(seed, label) {
  const dir = tempDir(label)
  writeStore(dir, seed)
  const migrated = runMigrate(dir)
  assert.equal(migrated.status, 0, `夹具迁移失败（${migrated.status}）：${migrated.stderr}`)
  writeStore(dir, readStore(dir))
  return dir
}

function canonicalFamilyStore(label) {
  const dir = familyFixture(seedStore(), label)
  assert.equal(readStore(dir).experiences.length, 4, '夹具行数不对')
  const opsIndex = readJson(path.join(libraryRoot(dir), OPS_TYPE_ID, '_index.json'))
  assert.equal(opsIndex.created, true, '夹具：显式空分类应带 created:true')
  assert.equal(opsIndex.total, 0, '夹具：显式空分类初始应为 0 行')
  return dir
}

/* ---------------------------------------------------------------- 落盘事实读取 */

const libraryRoot = (dir) => path.join(dir, 'library')
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const linesOf = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
const rowsOf = (file) => linesOf(file).map((line) => JSON.parse(line))
const indexOf = (dir, typeDir) => readJson(path.join(libraryRoot(dir), typeDir, '_index.json'))
const typeMetaOf = (dir, typeDir) => readJson(path.join(libraryRoot(dir), typeDir, '_type.json'))
const manifestOf = (dir) => readJson(path.join(dir, 'manifest.json'))
const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex')
const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')
const bytesOf = (text) => Buffer.byteLength(text, 'utf8')
const readRows = (dir) => readStore(dir).experiences
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

/** 分类目录只认「有 _type/_index 或目录名像 ty_*」的可见目录（foreign/hidden 不参与对账）。 */
function typeDirNames(dir) {
  const root = libraryRoot(dir)
  if (!fs.existsSync(root)) return []
  return fs.readdirSync(root).filter((name) => {
    if (name.startsWith('.')) return false
    const full = path.join(root, name)
    try { if (!fs.statSync(full).isDirectory()) return false } catch { return false }
    try {
      if (fs.existsSync(path.join(full, '_index.json')) || fs.existsSync(path.join(full, '_type.json'))) return true
    } catch { return false }
    return /^ty_/i.test(name)
  }).sort()
}

function jsonlFiles(dir) {
  const out = []
  for (const typeDir of typeDirNames(dir)) {
    let names = []
    try { names = fs.readdirSync(path.join(libraryRoot(dir), typeDir)) } catch { names = [] }
    for (const name of names) if (name.toLowerCase().endsWith('.jsonl')) out.push(`${typeDir}/${name}`)
  }
  return out.sort()
}

function familyBucket(dir, typeId, family) {
  return manifestOf(dir).buckets.find((bucket) => String(bucket.typeId) === String(typeId) && String(bucket.family) === String(family))
}

function diskCopiesOf(dir, id) {
  let count = 0
  for (const rel of jsonlFiles(dir)) {
    for (const row of rowsOf(path.join(libraryRoot(dir), rel))) if (String(row.id) === String(id)) count += 1
  }
  return count
}

function familyMap(dir) {
  const out = {}
  for (const bucket of manifestOf(dir).buckets) out[`${String(bucket.typeId)}/${String(bucket.family)}`] = Number(bucket.count)
  return out
}

function familyFileHashes(dir) {
  const out = {}
  for (const rel of jsonlFiles(dir)) out[rel] = sha256(fs.readFileSync(path.join(libraryRoot(dir), rel)))
  return out
}

/**
 * manifest / `_index.json` / `_type.json` / 族文件四方对账 + 分类目录终态。
 * 返回问题列表，调用方一次列出全部问题。
 */
function auditTriple(dir) {
  const problems = []
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) return ['manifest.json 不存在']
  const manifest = manifestOf(dir)
  if (manifest.layout !== LAYOUT) problems.push(`manifest.layout=${String(manifest.layout)}，期望 ${LAYOUT}`)
  if (Number(manifest.schema) !== SCHEMA) problems.push(`manifest.schema=${String(manifest.schema)}，期望 ${SCHEMA}`)
  const typeIds = (manifest.types || []).map((type) => String(type.id))
  if (new Set(typeIds).size !== typeIds.length) problems.push(`manifest.types 出现重复 id：${JSON.stringify(typeIds)}`)
  const typeNameById = new Map((manifest.types || []).map((type) => [String(type.id), String(type.name || '')]))

  const declaredFiles = (manifest.buckets || []).map((bucket) => String(bucket.file).replace(/^library\//, '')).sort()
  const diskFiles = jsonlFiles(dir)
  if (JSON.stringify(declaredFiles) !== JSON.stringify(diskFiles)) {
    problems.push(`manifest.buckets 与实际族文件不一致：声明=${JSON.stringify(declaredFiles)} 磁盘=${JSON.stringify(diskFiles)}`)
  }

  const idsOnDisk = []
  for (const bucket of manifest.buckets || []) {
    const rel = String(bucket.file)
    const file = path.join(dir, rel)
    if (!fs.existsSync(file)) { problems.push(`manifest 登记的族文件不存在：${rel}`); continue }
    const text = fs.readFileSync(file, 'utf8')
    const rows = rowsOf(file)
    if (rows.length !== Number(bucket.count)) problems.push(`${rel} 行数 ${rows.length} ≠ bucket.count ${String(bucket.count)}`)
    if (bytesOf(text) !== Number(bucket.bytes)) problems.push(`${rel} 字节 ${bytesOf(text)} ≠ bucket.bytes ${String(bucket.bytes)}`)
    if (sha1(text) !== String(bucket.hash)) problems.push(`${rel} 文件 sha1 ≠ bucket.hash`)
    const families = [...new Set(rows.map((row) => (typeof row.family === 'string' && row.family.trim() !== '' ? row.family.trim() : '未分族')))]
    if (families.length !== 1 || families[0] !== String(bucket.family)) problems.push(`${rel} 行内 family=${JSON.stringify(families)} ≠ bucket.family=${String(bucket.family)}`)
    for (const row of rows) idsOnDisk.push(String(row.id))
    const typeDir = rel.split('/')[1]
    if (!typeNameById.has(typeDir)) problems.push(`${rel} 的目录 ${typeDir} 不在 manifest.types 里`)
    else if (typeMetaOf(dir, typeDir).name !== typeNameById.get(typeDir)) problems.push(`${typeDir}/_type.json 名字与 manifest.types 不符`)
    const index = indexOf(dir, typeDir)
    const entry = (Array.isArray(index.families) ? index.families : []).find((item) => path.basename(String(item.file)) === path.basename(rel))
    if (entry === undefined) problems.push(`${typeDir}/_index.json 缺 ${path.basename(rel)} 的登记`)
    else {
      if (Number(entry.count) !== rows.length) problems.push(`${rel} _index.count=${String(entry.count)} ≠ 行数 ${rows.length}`)
      if (Number(entry.bytes) !== Number(bucket.bytes)) problems.push(`${rel} _index.bytes=${String(entry.bytes)} ≠ bucket.bytes=${String(bucket.bytes)}`)
      if (String(entry.hash) !== String(bucket.hash)) problems.push(`${rel} _index.hash ≠ bucket.hash`)
      if (String(entry.family) !== String(bucket.family)) problems.push(`${rel} _index.family=${String(entry.family)} ≠ bucket.family=${String(bucket.family)}`)
    }
  }

  // 分类目录终态：声明过的业务分类必须有目录与 _type/_index；目录里的分类也必须在 manifest.types 里；
  // created 标记只随「0 行」的分类，拿到行就撤掉（R7-C01）。
  for (const typeDir of typeDirNames(dir)) {
    const diskRows = jsonlFiles(dir).filter((rel) => rel.startsWith(`${typeDir}/`)).reduce((sum, rel) => sum + linesOf(path.join(libraryRoot(dir), rel)).length, 0)
    const index = indexOf(dir, typeDir)
    if (!fs.existsSync(path.join(libraryRoot(dir), typeDir, '_type.json'))) problems.push(`${typeDir} 缺 _type.json`)
    if (Number(index.total) !== diskRows) problems.push(`${typeDir}/_index.json total=${String(index.total)} ≠ 该分类实际行数 ${diskRows}`)
    const families = Array.isArray(index.families) ? index.families : []
    if (families.reduce((sum, item) => sum + (Number(item.count) || 0), 0) !== diskRows) problems.push(`${typeDir}/_index.json families 合计 ≠ 该分类实际行数`)
    const unfiled = families.filter((item) => item.family === '未分族').reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    if (Number(index.unfiled) !== unfiled) problems.push(`${typeDir}/_index.json unfiled=${String(index.unfiled)} ≠ ${unfiled}`)
    if (diskRows === 0) {
      if (index.created !== true) problems.push(`${typeDir} 是 0 行分类，却缺 created:true`)
    } else if (hasOwn(index, 'created')) {
      problems.push(`${typeDir} 已有 ${diskRows} 行，仍带 created 标记`)
    }
  }
  for (const type of manifest.types || []) {
    const typeId = String(type.id)
    if (typeId === 'ty_other') continue
    if (!typeDirNames(dir).includes(typeId)) problems.push(`manifest.types 声明了 ${typeId}，磁盘缺分类目录`)
  }

  const declaredTotal = (manifest.buckets || []).reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  if (declaredTotal !== idsOnDisk.length) problems.push(`manifest 声明总数 ${declaredTotal} ≠ 登记族文件里的行数 ${idsOnDisk.length}`)
  if (new Set(idsOnDisk).size !== idsOnDisk.length) problems.push('manifest 登记的族文件里出现重复 id')

  const stats = manifest.stats !== null && typeof manifest.stats === 'object' ? manifest.stats : {}
  const byType = stats.byType !== null && typeof stats.byType === 'object' ? stats.byType : {}
  for (const typeDir of typeDirNames(dir)) {
    const lines = jsonlFiles(dir).filter((rel) => rel.startsWith(`${typeDir}/`)).reduce((sum, rel) => sum + linesOf(path.join(libraryRoot(dir), rel)).length, 0)
    const entry = byType[typeDir]
    if (lines > 0 && entry === undefined) problems.push(`manifest.stats.byType 缺 ${typeDir}（磁盘 ${lines} 行）`)
    else if (entry !== undefined && Number(entry.count) !== lines) problems.push(`manifest.stats.byType.${typeDir}.count=${String(entry.count)} ≠ 磁盘 ${lines} 行`)
  }
  return problems
}

function assertNoShardSplit(dir, label) {
  assert.equal(jsonlFiles(dir).filter((rel) => /\.\d+\.jsonl$/i.test(rel)).length, 0, `${label} 不应拆出 .N 分片`)
}

/**
 * 递归快照：文件 `sha256:size:mtimeNs`，目录单独一条 `d:mtimeNs`。
 * dry-run 判据用 mtimeNs：只重写同内容也会被抓到。
 */
function snapshotTree(dir) {
  const out = {}
  const walk = (current, rel) => {
    for (const name of fs.readdirSync(current).sort()) {
      const full = path.join(current, name)
      const relPath = rel === '' ? name : `${rel}/${name}`
      const stat = fs.statSync(full, { bigint: true })
      if (stat.isDirectory()) {
        out[`d:${relPath}`] = String(stat.mtimeNs)
        walk(full, relPath)
      } else {
        out[relPath] = `${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')}:${String(stat.size)}:${String(stat.mtimeNs)}`
      }
    }
  }
  walk(dir, '')
  return out
}

function snapshotDiff(actual, expected) {
  return [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort().filter((key) => actual[key] !== expected[key])
}

function assertReadsConverge(dir, label) {
  const settled = snapshotTree(dir)
  readRows(dir)
  readRows(dir)
  assert.deepEqual(snapshotDiff(snapshotTree(dir), settled), [], `${label}之后连读两次仍写盘（读路径不收敛）`)
}

function rowOf(dir, id) {
  const row = readRows(dir).find((item) => String(item.id) === String(id))
  assert.ok(row !== undefined, `读不到经验 ${id}`)
  return row
}

/* ================================================================ 1) 连续改族 */

test('R10-01) engram_record 连续改族 5 次（含搬空一族再重建）：族文件集合、_index 与 manifest 逐次对账', () => {
  const dir = canonicalFamilyStore('family-cycle-5')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const base = { intent: 'R10 连续改族验收', action: 'r10 family cycle', context: ['DSH插件', '校验'], typeName: '开发', outcome: 'success' }

    // 预设：开发=推送2/校验1，办公=编写1，运维=0（created）。
    const steps = [
      { family: '推送', expect: { 'ty_dev/推送': 3, 'ty_dev/校验': 1, 'ty_office/编写': 1 } },
      { family: '校验', expect: { 'ty_dev/推送': 2, 'ty_dev/校验': 2, 'ty_office/编写': 1 } },
      { family: '编写', expect: { 'ty_dev/推送': 2, 'ty_dev/校验': 1, 'ty_dev/编写': 1, 'ty_office/编写': 1 } },
      { family: '推送', expect: { 'ty_dev/推送': 3, 'ty_dev/校验': 1, 'ty_office/编写': 1 } },
      { family: '归档', expect: { 'ty_dev/推送': 2, 'ty_dev/校验': 1, 'ty_dev/归档': 1, 'ty_office/编写': 1 } },
    ]
    let id = ''
    for (const [index, step] of steps.entries()) {
      const result = record.execute({ ...base, family: step.family }, AGENT)
      if (index === 0) id = String(result.id)
      assert.equal(String(result.id), id, `第 ${index + 1} 次改族换了 id`)
      assert.equal(result.action, index === 0 ? 'added' : 'updated', `第 ${index + 1} 次改族 action 不对`)
      assert.equal(result.hits, index + 1, `第 ${index + 1} 次改族 hits 不对`)
      assert.equal(rowOf(dir, id).family, step.family, `第 ${index + 1} 次改族后行内 family 不对`)
      assert.equal(diskCopiesOf(dir, id), 1, `第 ${index + 1} 次改族后同一 id 在盘上有副本`)
      assert.deepEqual(auditTriple(dir), [], `第 ${index + 1} 次改族后的四方对账`)
      assert.deepEqual(familyMap(dir), step.expect, `第 ${index + 1} 次改族后的族分布不对`)
      assert.equal(indexOf(dir, 'ty_dev').total, 4, `第 ${index + 1} 次改族后开发分类 total 不对`)
      assert.equal(hasOwn(indexOf(dir, 'ty_dev'), 'created'), false, `第 ${index + 1} 次改族后开发分类不应带 created`)
      assert.equal(indexOf(dir, OPS_TYPE_ID).created, true, `第 ${index + 1} 次改族后空分类 created 标记丢失`)
    }
    assert.equal(familyBucket(dir, 'ty_dev', '推送').count, 2, '改回推送后应保留种子的两行，不应带进本行')
    assertNoShardSplit(dir, '连续改族')

    // 清空：把该族唯一一行搬到「未分族」，旧族文件必须消失、unfiled 计数必须可见；
    // 重建：再搬回归档族，未分族文件与计数都要撤掉，族文件按新内容重建。
    const cleared = record.execute({ ...base, family: '未分族' }, AGENT)
    assert.equal(cleared.action, 'updated')
    assert.equal(familyBucket(dir, 'ty_dev', '归档'), undefined, '清空后「归档」族仍登记在 manifest')
    assert.deepEqual(familyMap(dir), { 'ty_dev/推送': 2, 'ty_dev/校验': 1, 'ty_dev/未分族': 1, 'ty_office/编写': 1 }, '清空后的族分布不对')
    assert.equal(indexOf(dir, 'ty_dev').unfiled, 1, '清空到未分族后 _index.unfiled 不对')
    assert.deepEqual(auditTriple(dir), [], '清空唯一族之后的四方对账')
    assert.equal(diskCopiesOf(dir, id), 1, '清空后同一 id 在盘上有副本')

    const rebuilt = record.execute({ ...base, family: '归档' }, AGENT)
    assert.equal(rebuilt.action, 'updated')
    assert.equal(String(rebuilt.id), id)
    assert.equal(familyBucket(dir, 'ty_dev', '归档').count, 1, '重建的族文件行数不对')
    assert.equal(familyBucket(dir, 'ty_dev', '未分族'), undefined, '重建后未分族文件仍登记在 manifest')
    assert.equal(indexOf(dir, 'ty_dev').unfiled, 0, '重建后 _index.unfiled 未归零')
    assert.equal(diskCopiesOf(dir, id), 1, '重建后同一 id 在盘上有副本')
    assert.equal(rowOf(dir, id).hits, 7, '7 次重记后的 hits 不对')
    assert.deepEqual(auditTriple(dir), [], '清空/重建之后的四方对账')
    assertReadsConverge(dir, '连续改族')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 2) merge 同名族 + created */

test('R10-02) engram_type merge 两个分类下的同名族：目标行合并、created 只随空分类、createdAt 保留', () => {
  const seed = seedStore()
  // 办公分类也造一条「推送」族：与开发/推送同名，专测跨分类同名族合并。
  seed.experiences.push({ id: 'ex_office_push', typeId: 'ty_office', typeName: '办公', family: '推送', intent: '办公推送一条龙', action: 'office push', context: ['课件', '推送'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.2 })
  const dir = familyFixture(seed, 'merge-same-family-created')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    assert.equal(jsonlFiles(dir).length, 4, '前置：开发/推送、开发/校验、办公/推送、办公/编写 共 4 个族文件')
    assert.deepEqual(familyMap(dir), { 'ty_dev/推送': 2, 'ty_dev/校验': 1, 'ty_office/推送': 1, 'ty_office/编写': 1 })

    const first = typeTool.execute({ action: 'merge', names: ['开发', '办公'], newName: '研发' }, AGENT)
    assert.equal(first.action, 'merge')
    assert.equal(first.moved, 5, '合并应把所有 5 条改挂新分类')
    assert.equal(first.removed, 2)
    const targetId = String(first.targetId)
    assert.notEqual(targetId, '')
    assert.deepEqual(typeDirNames(dir).sort(), [OPS_TYPE_ID, targetId].sort(), '合并后只应剩目标分类与空分类目录')

    // 同名族合并：目标每个族只一份文件、行数相加，族名保持。
    assert.deepEqual(familyMap(dir), { [`${targetId}/推送`]: 3, [`${targetId}/校验`]: 1, [`${targetId}/编写`]: 1 }, '同名族合并后的族分布不对')
    assert.equal(jsonlFiles(dir).length, 3, '同名族合并后不应残留源分类族文件')
    assertNoShardSplit(dir, '合并同名族')
    const rows = readRows(dir)
    assert.equal(rows.length, 5, '合并后总行数不对')
    assert.equal(new Set(rows.map((row) => String(row.id))).size, 5, '合并后出现重复行')
    assert.ok(rows.every((row) => String(row.typeId) === targetId && row.typeName === '研发'), '合并后有行未改挂目标分类')
    for (const id of ['ex_push', 'ex_sibling', 'ex_verify', 'ex_office', 'ex_office_push']) {
      assert.equal(diskCopiesOf(dir, id), 1, `合并后 ${id} 在盘上不是唯一副本`)
    }
    const familyById = new Map(rows.map((row) => [String(row.id), row.family]))
    assert.equal(familyById.get('ex_office_push'), '推送', '合并不得改写行的族名')

    // created 状态：目标已有行 → 不带 created；仍空的运维分类 created:true。
    const targetIndex = indexOf(dir, targetId)
    assert.equal(targetIndex.total, 5, '目标分类 _index.total 不对')
    assert.equal(hasOwn(targetIndex, 'created'), false, '有行的目标分类仍带 created:true')
    assert.equal(indexOf(dir, OPS_TYPE_ID).created, true, '空分类的 created:true 被合并清掉')
    assert.equal(jsonlFiles(dir).some((rel) => rel.startsWith(`${OPS_TYPE_ID}/`)), false, '空分类不应凭空出现族文件')

    // manifest.types：源分类消失，目标带 createdAt；_type.json 同步。
    const typesAfterFirst = manifestOf(dir).types
    const targetType = typesAfterFirst.find((type) => String(type.id) === targetId)
    assert.ok(targetType !== undefined, 'manifest.types 缺合并目标')
    assert.equal(targetType.name, '研发')
    assert.ok(typeof targetType.createdAt === 'string' && targetType.createdAt !== '', '新建的合并目标丢了 createdAt')
    assert.equal(typesAfterFirst.some((type) => String(type.id) === 'ty_dev' || String(type.id) === 'ty_office'), false, '合并后源分类仍在 manifest.types')
    assert.equal(typeMetaOf(dir, targetId).name, '研发', '目标 _type.json 名字不对')
    assert.deepEqual(auditTriple(dir), [], '同名族合并后的四方对账')

    const listedAfterFirst = new Map(typeTool.execute({ action: 'list' }, AGENT).types.map((type) => [type.name, type.count]))
    assert.equal(listedAfterFirst.get('研发'), 5, 'engram_type list 的目标计数不对')
    assert.equal(listedAfterFirst.get('运维'), 0, 'engram_type list 的空分类计数不对')
    assert.equal(listedAfterFirst.has('开发'), false, 'engram_type list 仍有被合并的源分类')
    assert.equal(listedAfterFirst.has('办公'), false, 'engram_type list 仍有被合并的源分类')

    // 合并进一个「显式创建的空分类」：created:true 必须撤掉，createdAt 不能丢。
    const emptyCreated = typeTool.execute({ action: 'create', name: '空柜' }, AGENT)
    const emptyIndexBefore = indexOf(dir, String(emptyCreated.typeId))
    assert.equal(emptyIndexBefore.created, true, '显式创建的空分类应带 created:true')
    const emptyMeta = manifestOf(dir).types.find((type) => String(type.id) === String(emptyCreated.typeId))
    assert.ok(typeof emptyMeta.createdAt === 'string' && emptyMeta.createdAt !== '', '显式创建的空分类缺 createdAt')

    const second = typeTool.execute({ action: 'merge', names: ['研发'], newName: '空柜' }, AGENT)
    assert.equal(second.targetId, emptyCreated.typeId, 'merge 未命中已存在的同名目标分类')
    assert.equal(second.moved, 5)
    assert.deepEqual(typeDirNames(dir).sort(), [String(emptyCreated.typeId), OPS_TYPE_ID].sort(), '第二次合并后分类目录集合不对')
    const filledIndex = indexOf(dir, String(emptyCreated.typeId))
    assert.equal(filledIndex.total, 5, '合并进空分类后 _index.total 不对')
    assert.equal(filledIndex.families.length, 3, '合并进空分类后族条目数不对')
    assert.equal(hasOwn(filledIndex, 'created'), false, '空分类拿到行后仍保留 created:true')
    const filledMeta = manifestOf(dir).types.find((type) => String(type.id) === String(emptyCreated.typeId))
    assert.equal(filledMeta.createdAt, emptyMeta.createdAt, '合并进空分类后 createdAt 被改写/丢失')
    assert.equal(indexOf(dir, OPS_TYPE_ID).created, true, '合并后另一个空分类的 created:true 丢失')
    assert.ok(readRows(dir).every((row) => String(row.typeId) === String(emptyCreated.typeId) && row.typeName === '空柜'), '第二次合并后有行未改挂目标')
    assert.deepEqual(auditTriple(dir), [], '合并进空分类后的四方对账')
    assertReadsConverge(dir, '合并同名族')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 3) feedback 交替 */

test('R10-03) engram_feedback helped/hurt 交替 5 次：G 与反馈计数按重放收敛、召回证据同源、族文件不换', () => {
  const dir = canonicalFamilyStore('feedback-alternate')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const recall = toolOf(tools, 'engram_recall')
    const INTENT = 'R10 反馈交替验收'
    const ACTION = 'r10 feedback alternate'
    const made = record.execute({ intent: INTENT, action: ACTION, context: ['DSH插件', '校验'], typeName: '开发', family: '推送', outcome: 'success' }, AGENT)
    assert.equal(made.action, 'added')
    assert.equal(made.G, 0.8, '前置：success 的基准回报应为 0.8')
    const id = String(made.id)
    assert.equal(familyBucket(dir, 'ty_dev', '推送').count, 3, '前置：推送族应为 2 条种子 + 1 条新记录')

    const filesBefore = jsonlFiles(dir)
    const otherHashesBefore = familyFileHashes(dir)
    // helped/hurt 交替的 EMA 期望值（η=0.35，基准 0.8）。
    const results = ['helped', 'hurt', 'helped', 'hurt', 'helped']
    const expected = [0.87, 0.2155, 0.4901, -0.0314, 0.3296]
    let previousG = 0.8
    for (const [index, result] of results.entries()) {
      const receipt = feedback.execute({ id, result, intent: INTENT }, AGENT)
      assert.equal(receipt.result, result)
      assert.equal(receipt.outcome, 'success', '反馈不得改写 outcome')
      assert.equal(receipt.G_before, previousG, `第 ${index + 1} 次反馈的 G_before 不等于上次落盘 G`)
      assert.ok(Math.abs(receipt.G_after - expected[index]) < 1e-9, `第 ${index + 1} 次反馈的 G_after=${receipt.G_after}，期望 ${expected[index]}`)
      assert.equal(receipt.changed, true, `第 ${index + 1} 次反馈未改变 G`)
      const helped = results.slice(0, index + 1).filter((item) => item === 'helped').length
      const hurt = results.slice(0, index + 1).filter((item) => item === 'hurt').length
      assert.equal(Number(receipt.feedback.helped), helped, `第 ${index + 1} 次反馈 helped 计数不对`)
      assert.equal(Number(receipt.feedback.hurt), hurt, `第 ${index + 1} 次反馈 hurt 计数不对`)
      assert.equal(Number(receipt.feedback.neutral), 0, `第 ${index + 1} 次反馈 neutral 计数不对`)
      assert.equal(receipt.feedback.lastResult, result, `第 ${index + 1} 次反馈 lastResult 不对`)
      previousG = receipt.G_after

      assert.deepEqual(jsonlFiles(dir), filesBefore, `第 ${index + 1} 次反馈后族文件集合变了`)
      assert.deepEqual(auditTriple(dir), [], `第 ${index + 1} 次反馈后的四方对账`)
      const row = rowOf(dir, id)
      assert.equal(row.G, previousG, `第 ${index + 1} 次反馈落盘 G 与回执不一致`)
      assert.equal(row.hits, 1, '反馈不得改 hits')
      assert.equal(row.outcome, 'success', '反馈不得改 outcome')
      assert.equal(row.family, '推送', '反馈不得改族')
      assert.equal(row.GSource, 'feedback', '反馈后的 GSource 应为 feedback')
      assert.equal(row.GOutcome, 0.8, '反馈后的 GOutcome 应保持首次结果基准')
      assert.equal(row.feedback_log.length, index + 1, `第 ${index + 1} 次反馈的日志长度不对`)
      assert.equal(row.feedback_log[row.feedback_log.length - 1].result, result, '反馈日志最后一条结果不对')
    }

    // 不相关的族文件（开发/校验、办公/编写）内容必须一个字节都没变：反馈只重写本行所属族文件。
    const otherHashesAfter = familyFileHashes(dir)
    const changedOtherFiles = Object.keys(otherHashesBefore)
      .filter((rel) => rel !== 'ty_dev/推送~a71772f6.jsonl' && otherHashesBefore[rel] !== otherHashesAfter[rel])
    assert.deepEqual(changedOtherFiles, [], `反馈改写了非本族的族文件：${changedOtherFiles.join(', ')}`)
    assert.equal(hasOwn(familyBucket(dir, 'ty_dev', '推送'), 'created'), false)

    // 召回证据与落盘同源：G、反馈计数、outcome 一致；window 是参与 G 重放的最近事件数。
    const recalled = recall.execute({ intent: INTENT, limit: 8, detail: true, all: true }, AGENT)
    const evidence = (recalled.candidates || []).flatMap((candidate) => candidate.evidence || []).find((item) => String(item.id) === id)
    assert.ok(evidence !== undefined, '反馈交替后召回找不到该经验')
    const row = rowOf(dir, id)
    assert.equal(evidence.G, row.G, '召回证据的 G 与落盘不一致')
    assert.equal(evidence.outcome, 'success', '召回证据的 outcome 被反馈改写')
    assert.deepEqual(evidence.feedback, { helped: 3, hurt: 2, neutral: 0, window: 5 }, '召回证据的反馈计数/window 不对')
    assert.equal(evidence.typeName, '开发')
    assert.equal(row.feedbackTrimmed, undefined, '5 次反馈不应触发 20 条窗口裁剪')
    assertReadsConverge(dir, '反馈交替')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 4) 迁移 dry-run 零写盘 */

test('R10-04) 迁移工具在「已被改族/合并/反馈改动过」的已分族库上 --dry-run：字节级零写盘、两次输出一致', () => {
  const dir = canonicalFamilyStore('migrate-dry-after-mutations')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const typeTool = toolOf(tools, 'engram_type')

    // 让库处于「工具写过」的真实终态：改族、反馈（G/日志落盘）、merge（分类目录增删）。
    const made = record.execute({ intent: 'R10 dry-run 已分族库', action: 'r10 dry mutate', context: ['DSH插件', '推送'], typeName: '办公', family: '推送', outcome: 'success' }, AGENT)
    feedback.execute({ id: made.id, result: 'helped' }, AGENT)
    feedback.execute({ id: made.id, result: 'hurt' }, AGENT)
    record.execute({ intent: 'R10 dry-run 已分族库', action: 'r10 dry mutate', context: ['DSH插件', '推送'], typeName: '办公', family: '归档', outcome: 'success' }, AGENT)
    typeTool.execute({ action: 'merge', names: ['办公'], newName: '运维' }, AGENT)
    assert.deepEqual(auditTriple(dir), [], '前置：工具写盘后的四方对账')

    // 用户自建目录与外置文件：dry-run 也不能碰。
    fs.mkdirSync(path.join(libraryRoot(dir), 'notes'), { recursive: true })
    fs.writeFileSync(path.join(libraryRoot(dir), 'notes', 'keep.txt'), '用户自己的笔记，不是经验', 'utf8')
    fs.mkdirSync(path.join(libraryRoot(dir), '.cache'), { recursive: true })
    fs.writeFileSync(path.join(libraryRoot(dir), '.cache', 'keep.txt'), '隐藏目录里的用户文件', 'utf8')
    fs.writeFileSync(path.join(dir, 'tag-registry.json'), '{"labels":{}}\n', 'utf8')

    const expectedRows = readRows(dir).length
    const before = snapshotTree(dir)
    const firstRun = runMigrate(dir, ['--dry-run'])
    assert.equal(firstRun.status, 0, `dry-run 第一次退出码 ${firstRun.status}：${firstRun.stderr}`)
    assert.ok(firstRun.stdout.includes(`经验 ${expectedRows} 条`), `dry-run 统计行数不对（应读到 ${expectedRows} 条）：${firstRun.stdout.trim()}`)
    assert.ok(firstRun.stdout.includes('"推送",2'), `dry-run 族分布未体现改族/合并后的推送族：${firstRun.stdout.trim()}`)
    assert.ok(firstRun.stdout.includes('dry-run') && firstRun.stdout.includes('不写盘'), 'dry-run 应明确输出只统计不写盘')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), before), [], 'dry-run 第一次在已分族库上写盘了（字节/mtime/目录有变化）')
    assert.equal(fs.readFileSync(path.join(libraryRoot(dir), 'notes', 'keep.txt'), 'utf8'), '用户自己的笔记，不是经验', 'dry-run 动了 foreign 目录')
    assert.equal(fs.readFileSync(path.join(libraryRoot(dir), '.cache', 'keep.txt'), 'utf8'), '隐藏目录里的用户文件', 'dry-run 动了 hidden 目录')
    assert.deepEqual(Object.keys(snapshotTree(dir)).filter((rel) => rel.toLowerCase().endsWith('.tmp')), [], 'dry-run 后留下临时文件')
    assert.equal(manifestOf(dir).layout, LAYOUT, 'dry-run 后布局退化')
    assert.deepEqual(auditTriple(dir), [], 'dry-run 后原库的四方对账（原库不应被重建）')

    const secondRun = runMigrate(dir, ['--dry-run'])
    assert.equal(secondRun.status, 0, `dry-run 第二次退出码 ${secondRun.status}：${secondRun.stderr}`)
    assert.equal(secondRun.stdout, firstRun.stdout, '两次 dry-run 输出不一致（不幂等）')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), before), [], 'dry-run 第二次在已分族库上写盘了（字节/mtime/目录有变化）')
    assert.equal(fs.readFileSync(path.join(dir, 'tag-registry.json'), 'utf8'), '{"labels":{}}\n', 'dry-run 改写了 tag-registry.json')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 5) 删 manifest 后族归属 */

test('R10-05) 删 manifest 后 engram_recall（路由 / 全库两条路）：族文件与行归属不丢、manifest.buckets 按已提交事实重建', () => {
  const dir = canonicalFamilyStore('recall-after-manifest-delete')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const recall = toolOf(tools, 'engram_recall')

    // 让「归属」有意义：同一个做法先落到归档族，再清空/重建一次，最后加反馈（内容不是种子原样）。
    const base = { intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], typeName: '开发', outcome: 'success' }
    const made = record.execute({ ...base, family: '归档' }, AGENT)
    const changedId = String(made.id)
    record.execute({ ...base, family: '收尾' }, AGENT)
    record.execute({ ...base, family: '归档' }, AGENT)
    feedback.execute({ id: changedId, result: 'helped' }, AGENT)
    feedback.execute({ id: changedId, result: 'hurt' }, AGENT)
    assert.equal(rowOf(dir, changedId).G, 0.2155, '前置：反馈交替后的 G 不对')
    assert.deepEqual(auditTriple(dir), [], '前置：删除 manifest 前的四方对账')

    const filesBefore = jsonlFiles(dir)
    const hashesBefore = familyFileHashes(dir)
    const bucketsBefore = manifestOf(dir).buckets.map((bucket) => `${String(bucket.typeId)}/${String(bucket.family)}/${path.basename(String(bucket.file))}:${String(bucket.count)}:${String(bucket.bytes)}:${String(bucket.hash)}`).sort()
    const rowsBefore = readRows(dir).map((row) => ({ id: String(row.id), family: row.family === undefined ? null : row.family, typeName: row.typeName }))
    const opsCreatedBefore = indexOf(dir, OPS_TYPE_ID).created
    assert.equal(filesBefore.some((rel) => rel.startsWith('ty_dev/归档')), true, '前置：改族后的归档族文件不存在')

    // 第一次删 manifest：走「路由」召回（不传 all），读路径必须自愈重建 manifest。
    fs.rmSync(path.join(dir, 'manifest.json'))
    const routed = recall.execute({ intent: '推送发布安装一条龙', limit: 8, detail: true }, AGENT)
    const routedEvidence = (routed.candidates || []).flatMap((candidate) => candidate.evidence || [])
    const routedHit = routedEvidence.find((item) => String(item.id) === changedId)
    assert.ok(routedHit !== undefined, `删 manifest 后路由召回找不到改族后的经验，证据=${JSON.stringify(routedEvidence.map((item) => item.id))}`)
    assert.equal(routedHit.typeName, '开发', '删 manifest 后路由召回的 typeName 不对')
    assert.equal(routedHit.G, 0.2155, '删 manifest 后路由召回的 G 不对')
    assert.equal(routedEvidence.some((item) => String(item.id) === 'ex_push'), true, '删 manifest 后路由召回丢了同族的种子行')

    // 重建后：文件集合/内容、manifest.buckets、行归属、空分类 created 都必须与删前一致。
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), true, '删 manifest 后召回没有重建 manifest')
    assert.deepEqual(jsonlFiles(dir), filesBefore, '删 manifest 重建后族文件集合变了')
    assert.deepEqual(familyFileHashes(dir), hashesBefore, '删 manifest 重建后族文件内容变了（在已归一库上不应改字节）')
    const bucketsAfterRouted = manifestOf(dir).buckets.map((bucket) => `${String(bucket.typeId)}/${String(bucket.family)}/${path.basename(String(bucket.file))}:${String(bucket.count)}:${String(bucket.bytes)}:${String(bucket.hash)}`).sort()
    assert.deepEqual(bucketsAfterRouted, bucketsBefore, '删 manifest 重建后的 manifest.buckets 与删除前不一致（族归属漂移）')
    const rowsAfterRouted = readRows(dir).map((row) => ({ id: String(row.id), family: row.family === undefined ? null : row.family, typeName: row.typeName }))
    assert.deepEqual(rowsAfterRouted, rowsBefore, '删 manifest 重建后行的 id/族/类型名归属变了')
    assert.equal(indexOf(dir, OPS_TYPE_ID).created, opsCreatedBefore, '删 manifest 重建后空分类 created 标记变了')
    assert.deepEqual(auditTriple(dir), [], '删 manifest 重建后的四方对账')
    assertNoShardSplit(dir, '删 manifest 重建')

    // 第二次删 manifest：走 all:true 全库召回，证据与落盘仍同源。
    fs.rmSync(path.join(dir, 'manifest.json'))
    const all = recall.execute({ intent: '推送发布安装一条龙', limit: 8, detail: true, all: true }, AGENT)
    const allEvidence = (all.candidates || []).flatMap((candidate) => candidate.evidence || [])
    const allHit = allEvidence.find((item) => String(item.id) === changedId)
    assert.ok(allHit !== undefined, '删 manifest 后全库召回找不到改族后的经验')
    assert.equal(allHit.G, 0.2155, '删 manifest 后全库召回的 G 不对')
    assert.equal(allHit.feedback.window, 2, '删 manifest 后全库召回的反馈窗口不对')
    assert.deepEqual(jsonlFiles(dir), filesBefore, '第二次重建后族文件集合变了')
    assert.deepEqual(familyFileHashes(dir), hashesBefore, '第二次重建后族文件内容变了')
    assert.deepEqual(readRows(dir).map((row) => ({ id: String(row.id), family: row.family === undefined ? null : row.family, typeName: row.typeName })), rowsBefore, '第二次重建后行归属变了')
    assert.deepEqual(auditTriple(dir), [], '第二次重建后的四方对账')
    assertReadsConverge(dir, '删 manifest 重建')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
