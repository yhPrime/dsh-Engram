import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { readStore, writeStore, replayFeedback } from '../store.js'

/**
 * 0.27.0 P0 分族存储 · R13 黑盒（公开入口新组合）
 *
 * 只走公开入口：engram_record / engram_feedback / engram_review / engram_type / engram_recall
 * + 迁移工具 CLI。断言落在磁盘事实（族文件集合、`_index.json`、`_type.json`、
 * manifest、字节/mtime、回执）上。所有数据目录都在 os.tmpdir()，用例结束即删。
 *
 * 本轮五组组合（与 R1~R12 已打过的组合不重复）：
 *  1) engram_record 改族 → feedback → retire → revive（再改族）→ feedback → retire
 *     → revive（再改族）长链路：族文件随改族迁移、空族文件消失、G/账本/hits
 *     始终同源；
 *  2) engram_type rename 与族 `_type.json` 名字同步：已改名分类再记录、已显式创建
 *     的空分类改名、改回原名、删 manifest 后重建仍从 `_type.json` 取回名字；
 *  3) 迁移后（再做过记录/反馈/退休/复活/建空分类/改名/合并）连续 3 次 dry-run：
 *     统计含新族、字节与 mtime 零写盘、私有临时目录清空、三次输出完全一致；
 *  4) 删 manifest 后 engram_type list + engram_recall 的 family 归属：分类目录按 `_index`
 *     重建、同名族仍分别归各分类、未分族计数与空分类 created 不丢、召回证据与
 *     磁盘族文件一一对应；
 *  5) 跨分类同名族在 merge 后的 created 与计数：新建目标 / 并入已有来源目标 /
 *     并入已有空目标三种目标形态下族文件只有一份、计数为合计、有行即不带
 *     created；合并后新增行、再删 manifest 重建仍保持。
 *
 * 另有一条 `[缺陷]` 用例（R13-06）：带「超窗未折叠反馈日志」的旧行，在 retire 后
 * 用 engram_record 复活（或直接改族重记）时，实现先把基准换成新 outcome 再折叠，
 * 导致超窗事件被叠加到新基准上：GOutcome 不再等于 outcome 分数、G 与后续反馈
 * 基准偏低。feedback-decay.test.mjs 的既定口径是「重记时先折叠旧事件再换新基准
 * （旧教训不无限期压着）」，故按应有行为断言；在 HEAD 上失败即为缺陷证据。
 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const SCHEMA = 3
const TS = '2026-11-18T00:00:00.000Z'
const AGENT = { agent: { id: 'blackbox-0270-r13' } }
const DAY_MS = 86400000

/* ---------------------------------------------------------------- 夹具 */

function seedStore() {
  return {
    version: 1,
    types: [
      { id: 'ty_dev', name: '开发', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'ty_office', name: '办公' },
      { id: 'ty_ops', name: '运维' },
    ],
    experiences: [
      { id: 'ex_push', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], hits: 2, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.5 },
      { id: 'ex_sib', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '补发标签推送', action: 'git push --tags', context: ['DSH插件', '推送'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.3 },
      { id: 'ex_verify', typeId: 'ty_dev', typeName: '开发', family: '校验', intent: '跑测试校验契约', action: 'npm test', context: ['DSH插件', '校验'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.4 },
      { id: 'ex_office', typeId: 'ty_office', typeName: '办公', family: '编写', intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.2 },
    ],
  }
}

/** 两个分类里都有同名族「推送」，用于「跨分类同名族」组合。 */
function sameFamilySeed() {
  return {
    version: 1,
    types: [
      { id: 'ty_a', name: '开发' },
      { id: 'ty_b', name: '办公' },
    ],
    experiences: [
      { id: 'ex_a1', typeId: 'ty_a', typeName: '开发', family: '推送', intent: '开发推送一', action: 'git push a1', context: ['DSH插件', '推送'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.5 },
      { id: 'ex_a2', typeId: 'ty_a', typeName: '开发', family: '推送', intent: '开发推送二', action: 'git push a2', context: ['DSH插件', '推送'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.5 },
      { id: 'ex_b1', typeId: 'ty_b', typeName: '办公', family: '推送', intent: '办公推送一', action: 'git push b1', context: ['课件', '推送'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.5 },
      { id: 'ex_b2', typeId: 'ty_b', typeName: '办公', family: '推送', intent: '办公推送二', action: 'git push b2', context: ['课件', '推送'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.5 },
    ],
  }
}

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r13-${label}-`))
}

function makeTools(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions'), usageLog: false, autoBind: false }, (definition) => definition)
}

function toolOf(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool !== undefined, `${name} 未注册`)
  return tool
}

function runMigrate(dataDir, extra = [], options = {}) {
  try {
    const stdout = execFileSync(process.execPath, [MIGRATE_TOOL, '--data-dir', dataDir, ...extra], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(options.env === undefined ? {} : { env: options.env }),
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

/** 迁移到分族布局并做一次归一（补齐旧行 GOutcome/GSource）。 */
function familyFixture(seed, label) {
  const dir = tempDir(label)
  writeStore(dir, seed)
  const migrated = runMigrate(dir)
  assert.equal(migrated.status, 0, `夹具迁移失败（${migrated.status}）：${migrated.stderr}`)
  writeStore(dir, readStore(dir))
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

/** 分类目录只认「有 _type/_index 或目录名像 ty_*」的可见目录（.bak/.tmp/隐藏目录不算）。 */
function typeDirNames(dir) {
  const root = libraryRoot(dir)
  if (!fs.existsSync(root)) return []
  return fs.readdirSync(root).filter((name) => {
    if (name.startsWith('.') || /\.(bak|tmp)$/i.test(name)) return false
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

function filesOfType(dir, typeId) {
  try { return fs.readdirSync(path.join(libraryRoot(dir), typeId)).sort() } catch { return [] }
}

function familyBucket(dir, typeId, family) {
  return manifestOf(dir).buckets.find((bucket) => String(bucket.typeId) === String(typeId) && String(bucket.family) === String(family))
}

function diskCopiesOf(dir, id) {
  let count = 0
  for (const rel of jsonlFiles(dir)) {
    for (const row of rowsOf(path.join(libraryRoot(dir), rel))) {
      if (String(row.id) === String(id)) count += 1
    }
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
    for (const row of rows) {
      idsOnDisk.push(String(row.id))
      const rowTypeName = typeNameById.get(String(row.typeId))
      if (rowTypeName !== undefined && String(row.typeName || '') !== rowTypeName) problems.push(`行 ${row.id} typeName=${String(row.typeName)} ≠ manifest ${rowTypeName}`)
    }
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

  // 分类目录终态：声明的业务分类必须有目录与 _type/_index；created 只随「0 行」的分类。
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
    } else if (hasOwn(index, 'created')) problems.push(`${typeDir} 已有 ${diskRows} 行，仍带 created 标记`)
  }
  for (const type of manifest.types || []) {
    if (String(type.id) === 'ty_other') continue
    if (!typeDirNames(dir).includes(String(type.id))) problems.push(`manifest.types 声明了 ${type.id}，磁盘缺分类目录`)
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
  const visible = readRows(dir).filter((row) => !row.deleted_at && !row.superseded_by && !row.retired_at).length
  if (Number(stats.visible) !== visible) problems.push(`manifest.stats.visible=${String(stats.visible)} ≠ 实际可见 ${visible}`)
  return problems
}

function assertNoShardSplit(dir, label) {
  assert.equal(jsonlFiles(dir).filter((rel) => /\.\d+\.jsonl$/i.test(rel)).length, 0, `${label} 不应拆出 .N 分片`)
}

/** 递归快照：文件 `sha256:size:mtimeNs`，目录单独一条 `d:mtimeNs`。 */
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
        out[relPath] = `${sha256(fs.readFileSync(full))}:${String(stat.size)}:${String(stat.mtimeNs)}`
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

function evidenceOf(recallTool, intent, id) {
  const recalled = recallTool.execute({ intent, limit: 8, detail: true, all: true }, AGENT)
  return (recalled.candidates || []).flatMap((candidate) => candidate.evidence || []).find((item) => String(item.id) === String(id))
}

/** 行的「磁盘族归属」：id → 族文件相对路径。 */
function familyAttribution(dir) {
  const map = new Map()
  for (const rel of jsonlFiles(dir)) for (const row of rowsOf(path.join(libraryRoot(dir), rel))) map.set(String(row.id), rel)
  return map
}

/* ================================================================ 1) 改族 → 反馈 → 退休 → 复活 长链路 */

test('R13-01) engram_record 改族→feedback→retire→revive（再改族）长链路：族文件随改族迁移、空族消失、G/账本/hits 始终同源', () => {
  const dir = familyFixture(seedStore(), 'family-long-chain')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const review = toolOf(tools, 'engram_review')
    const base = { intent: 'R13 长链改族', action: 'r13 long chain', context: ['DSH插件', '校验'], typeName: '开发', family: '推送', outcome: 'success' }

    const made = record.execute(base, AGENT)
    assert.equal(made.action, 'added')
    assert.equal(Number(made.G), 0.8, '前置：success 基准回报应为 0.8')
    const id = String(made.id)
    assert.equal(familyBucket(dir, 'ty_dev', '推送').count, 3, '前置：推送族应为 2 条种子 + 1 条新记录')
    assert.deepEqual(auditTriple(dir), [], '记录后的四方对账')

    // 第一次改族：推送 → 归档。原族文件只减 1 行，新族文件创建。
    const moved1 = record.execute({ ...base, family: '归档' }, AGENT)
    assert.equal(moved1.action, 'updated', '同做法重记应就地更新')
    assert.equal(String(moved1.id), id, '改族不应新开 id')
    assert.equal(Number(moved1.hits), 2, '改族重记应把 hits +1')
    assert.equal(rowOf(dir, id).family, '归档', '重记的显式 family 未生效')
    assert.equal(familyBucket(dir, 'ty_dev', '推送').count, 2, '旧族应只剩 2 条种子')
    assert.equal(familyBucket(dir, 'ty_dev', '归档').count, 1, '新族应登记 1 条')
    assert.equal(jsonlFiles(dir).some((rel) => rel.startsWith('ty_dev/归档~')), true, '新族文件未落盘')
    assert.equal(diskCopiesOf(dir, id), 1, '改族后同一 id 在盘上有副本')
    assert.deepEqual(auditTriple(dir), [], '第一次改族后的四方对账')

    // 反馈：G 由 0.8 + helped 推出。
    const helped1 = feedback.execute({ id, result: 'helped' }, AGENT)
    assert.equal(Number(helped1.G_before), 0.8, '改族后反馈 G_before 与落盘不一致')
    assert.ok(Math.abs(Number(helped1.G_after) - 0.87) < 1e-9, `helped 后 G=${helped1.G_after}，期望 0.87`)

    // 退休 → 复活并再改族：归档 → 验收，空掉的归档族文件必须消失。
    const retired1 = review.execute({ action: 'retire', id, note: 'R13 先停用' }, AGENT)
    assert.equal(retired1.lifecycle, 'retired')
    const revived1 = record.execute({ ...base, family: '验收' }, AGENT)
    assert.equal(revived1.action, 'revived', '同做法重记应走复活路径')
    assert.equal(String(revived1.id), id, '复活应复用原 id')
    assert.equal(Number(revived1.hits), 3, '复活应把 hits +1')
    assert.ok(Math.abs(Number(revived1.G) - 0.87) < 1e-9, `复活后 G=${revived1.G}，期望 0.87（基准 0.8 + helped）`)
    assert.equal(rowOf(dir, id).family, '验收', '复活分支未应用显式 family')
    assert.equal(rowOf(dir, id).retired_at, null, '复活后 retired_at 未清')
    assert.equal(familyBucket(dir, 'ty_dev', '归档'), undefined, '归档族已被搬空，manifest 不应再登记')
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), 'ty_dev')), true)
    assert.deepEqual(jsonlFiles(dir).filter((rel) => rel.startsWith('ty_dev/归档~')), [], '归档族搬空后旧族文件仍残留')
    assert.equal(familyBucket(dir, 'ty_dev', '验收').count, 1, '验收族应登记 1 条')
    assert.equal(diskCopiesOf(dir, id), 1, '复活后同一 id 在盘上有副本')
    assert.deepEqual(auditTriple(dir), [], '复活并改族后的四方对账')

    // 复活后再反馈 → 再改族（验收 → 发布）→ 再退休 → 再复活（发布 → 归档）。
    const hurt = feedback.execute({ id, result: 'hurt' }, AGENT)
    const expectedHurt = replayFeedback(0.8, [{ result: 'helped', eta: 0.35 }, { result: 'hurt', eta: 0.35 }])
    assert.ok(Math.abs(Number(hurt.G_after) - expectedHurt) < 1e-9, `hurt 后 G=${hurt.G_after}，期望 ${expectedHurt}`)
    const moved2 = record.execute({ ...base, family: '发布' }, AGENT)
    assert.equal(moved2.action, 'updated', '复活后再改族应就地更新')
    assert.equal(String(moved2.id), id, '复活后再改族开了一条新行')
    assert.equal(Number(moved2.hits), 4, '再改族后 hits 应为 4')
    assert.equal(familyBucket(dir, 'ty_dev', '验收'), undefined, '验收族搬空后仍被 manifest 登记')
    assert.equal(familyBucket(dir, 'ty_dev', '发布').count, 1, '发布族应登记 1 条')
    assert.equal(diskCopiesOf(dir, id), 1, '再改族后同一 id 在盘上有副本')
    assert.deepEqual(auditTriple(dir), [], '再改族后的四方对账')

    const helped2 = feedback.execute({ id, result: 'helped' }, AGENT)
    assert.equal(Number(helped2.G_before), Number(hurt.G_after), '再改族后反馈 G_before 与落盘不一致')
    const retired2 = review.execute({ action: 'retire', id, note: 'R13 再停用' }, AGENT)
    assert.equal(retired2.lifecycle, 'retired')
    const revived2 = record.execute({ ...base, family: '归档' }, AGENT)
    assert.equal(revived2.action, 'revived', '第二次重记应继续走复活路径')
    assert.equal(String(revived2.id), id, '第二次复活应复用原 id')
    assert.equal(Number(revived2.hits), 5, '第二次复活后 hits 应为 5')
    assert.equal(rowOf(dir, id).family, '归档', '第二次复活未应用显式 family')
    assert.equal(familyBucket(dir, 'ty_dev', '发布'), undefined, '发布族搬空后仍被 manifest 登记')
    assert.equal(familyBucket(dir, 'ty_dev', '归档').count, 1, '归档族应重新登记 1 条')

    const neutral = feedback.execute({ id, result: 'neutral' }, AGENT)
    assert.equal(Number(neutral.G_before), Number(revived2.G), 'neutral 的 G_before 与落盘不一致')
    assert.equal(Number(neutral.G_after), Number(revived2.G), 'neutral 不应改 G')

    const finalRow = rowOf(dir, id)
    const expectedG = replayFeedback(0.8, [
      { result: 'helped', eta: 0.35 },
      { result: 'hurt', eta: 0.35 },
      { result: 'helped', eta: 0.35 },
      { result: 'neutral', eta: 0.35 },
    ])
    assert.ok(Math.abs(Number(finalRow.G) - expectedG) < 1e-9, `终态 G=${finalRow.G}，按基准+全部事件应为 ${expectedG}`)
    assert.equal(Number(finalRow.GOutcome), 0.8, '终态基准应仍是本次 outcome 分数 0.8')
    assert.deepEqual(finalRow.feedback, { helped: 2, hurt: 1, neutral: 1, lastAt: finalRow.feedback.lastAt, lastResult: 'neutral' }, '终态反馈账本与累计调用不一致')
    assert.equal(Number(finalRow.hits), 5, '终态 hits 不对')
    assert.equal(Number(finalRow.GOutcome), 0.8)
    const eventTypes = (finalRow.history || []).map((event) => event.type)
    assert.equal(eventTypes.filter((type) => type === 'retired').length, 2, `退休事件次数不对：${JSON.stringify(eventTypes)}`)
    assert.equal(eventTypes.filter((type) => type === 'revived').length, 2, `复活事件次数不对：${JSON.stringify(eventTypes)}`)
    assert.equal(diskCopiesOf(dir, id), 1, '多轮改族/退休/复活后同一 id 在盘上有副本')
    assert.deepEqual(jsonlFiles(dir), [
      'ty_dev/归档~ddfde75b.jsonl',
      'ty_dev/推送~a71772f6.jsonl',
      'ty_dev/校验~20feecea.jsonl',
      'ty_office/编写~637b71a9.jsonl',
    ], '终态族文件集合与改族历史不符')
    assert.deepEqual(familyMap(dir), { 'ty_dev/归档': 1, 'ty_dev/推送': 2, 'ty_dev/校验': 1, 'ty_office/编写': 1 }, '终态 manifest 族分布不对')
    assert.equal(Number(manifestOf(dir).stats.visible), 5, '终态 manifest.stats.visible 不对')
    assert.equal(indexOf(dir, 'ty_dev').unfiled, 0, '改族链路不应产生未分族行')
    assert.deepEqual(auditTriple(dir), [], '终态的四方对账')
    assertNoShardSplit(dir, '改族长链路')
    assertReadsConverge(dir, '改族长链路')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 2) rename 与族 _type 名字同步 */

test('R13-02) engram_type rename 与族 _type 名字同步：已改名分类再记录、空分类改名、改回原名、删 manifest 后仍从 _type 取回名字', () => {
  const dir = familyFixture(seedStore(), 'rename-sync')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')
    const baseFiles = jsonlFiles(dir)
    const pushBasename = path.basename(baseFiles.find((rel) => rel.startsWith('ty_dev/推送~')))
    const empty = typeTool.execute({ action: 'create', name: '空柜' }, AGENT)
    assert.equal(indexOf(dir, String(empty.typeId)).created, true, '前置：空分类应带 created:true')

    // 改名：有行分类 开发→研发；空分类 空柜→档案。族文件名按族键哈希，不随类型名变化。
    const renamed = typeTool.execute({ action: 'rename', name: '开发', newName: '研发' }, AGENT)
    assert.equal(renamed.to, '研发')
    const renamedEmpty = typeTool.execute({ action: 'rename', name: '空柜', newName: '档案' }, AGENT)
    assert.equal(renamedEmpty.to, '档案')
    assert.deepEqual(jsonlFiles(dir), baseFiles, 'rename 不应改族文件集合/路径（类型目录不变）')
    assert.equal(typeMetaOf(dir, 'ty_dev').name, '研发', 'ty_dev/_type.json 名字未随 rename 同步')
    assert.equal(typeMetaOf(dir, String(empty.typeId)).name, '档案', '空分类 _type.json 名字未随 rename 同步')
    assert.equal(manifestOf(dir).types.find((type) => type.id === 'ty_dev').name, '研发', 'manifest.types 名字未随 rename 同步')
    assert.equal(manifestOf(dir).types.find((type) => type.id === String(empty.typeId)).name, '档案', 'manifest.types 空分类名字未同步')
    for (const row of readRows(dir).filter((item) => item.typeId === 'ty_dev')) assert.equal(row.typeName, '研发', `行 ${row.id} 的 typeName 未随 rename 更新`)
    assert.equal(indexOf(dir, 'ty_dev').families.length, 2, 'rename 不应改变族清单条数')
    assert.equal(path.basename(familyBucket(dir, 'ty_dev', '推送').file), pushBasename, 'rename 改了同名族文件名')
    assert.equal(indexOf(dir, String(empty.typeId)).created, true, '空分类 rename 后 created 标记丢失')
    assert.deepEqual(auditTriple(dir), [], 'rename 后的四方对账')

    // 改名后的分类继续记录：新族落在同一分类目录，旧族文件不动。
    const rec = record.execute({ intent: 'R13 改名后记录', action: 'r13 rename record', context: ['DSH插件', '发布'], typeName: '研发', family: '发布', outcome: 'success' }, AGENT)
    assert.equal(rec.action, 'added')
    assert.equal(rec.typeName, '研发', '新记录未落到改名后的分类')
    assert.equal(familyBucket(dir, 'ty_dev', '发布').count, 1, '改名后新族未登记')
    assert.equal(typeMetaOf(dir, 'ty_dev').name, '研发', '新记录把 _type.json 名字写回旧名')
    assert.deepEqual(auditTriple(dir), [], '改名后记录后的四方对账')

    // 改回原名：_type/manifest/行 typeName 三方同步。
    const back = typeTool.execute({ action: 'rename', name: '研发', newName: '开发' }, AGENT)
    assert.equal(back.to, '开发')
    assert.equal(typeMetaOf(dir, 'ty_dev').name, '开发')
    assert.equal(manifestOf(dir).types.find((type) => type.id === 'ty_dev').name, '开发')
    for (const row of readRows(dir).filter((item) => item.typeId === 'ty_dev')) assert.equal(row.typeName, '开发', `改回原名后行 ${row.id} 的 typeName 不同步`)
    assert.deepEqual(auditTriple(dir), [], '改回原名后的四方对账')

    // 删 manifest：重建仍从 _type.json 取回名字（包括空分类），list 计数与磁盘一致。
    fs.rmSync(path.join(dir, 'manifest.json'))
    const list = typeTool.execute({ action: 'list' }, AGENT)
    const businessTypes = list.types.filter((type) => type.system !== true)
    const byName = new Map(businessTypes.map((type) => [type.name, type]))
    assert.deepEqual([...byName.keys()].sort(), ['办公', '开发', '档案', '运维'].sort(), `删 manifest 后分类名不对：${JSON.stringify([...byName.keys()])}`)
    assert.equal(byName.get('开发').count, 4, '删 manifest 后开发分类计数不对')
    assert.equal(byName.get('办公').count, 1, '删 manifest 后办公分类计数不对')
    assert.equal(byName.get('档案').count, 0, '删 manifest 后空分类计数不对')
    assert.equal(typeMetaOf(dir, 'ty_dev').name, '开发', '重建后 _type.json 名字漂移')
    assert.equal(typeMetaOf(dir, String(empty.typeId)).name, '档案', '重建后空分类 _type.json 名字漂移')
    assert.equal(indexOf(dir, String(empty.typeId)).created, true, '重建后空分类 created 丢失')
    assert.deepEqual(auditTriple(dir), [], '删 manifest 重建后的四方对账')
    assertNoShardSplit(dir, 'rename 同步')
    assertReadsConverge(dir, 'rename 同步')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 3) 迁移后连续 3 次 dry-run */

test('R13-03) 迁移后再做过记录/反馈/退休/复活/建空分类/改名/合并，连续 3 次 dry-run：统计含新族、零写盘、临时副本清理、三次输出一致', () => {
  const dir = familyFixture(sameFamilySeed(), 'migrate-dry3')
  let tmpSandbox = ''
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const review = toolOf(tools, 'engram_review')
    const typeTool = toolOf(tools, 'engram_type')

    const made = record.execute({ intent: 'R13 迁移后新记', action: 'r13 post migrate', context: ['DSH插件', '验收'], typeName: '开发', family: '验收', outcome: 'success' }, AGENT)
    assert.equal(made.action, 'added')
    assert.equal(familyBucket(dir, 'ty_a', '验收').count, 1, '迁移后新记录未落到新族')
    feedback.execute({ id: made.id, result: 'helped' }, AGENT)
    review.execute({ action: 'retire', id: made.id, note: 'R13 迁移后退休' }, AGENT)
    const revived = record.execute({ intent: 'R13 迁移后新记', action: 'r13 post migrate', context: ['DSH插件', '验收'], typeName: '开发', family: '归档', outcome: 'success' }, AGENT)
    assert.equal(revived.action, 'revived')
    assert.equal(rowOf(dir, made.id).family, '归档', '复活改族未生效')
    typeTool.execute({ action: 'create', name: '空柜' }, AGENT)
    typeTool.execute({ action: 'rename', name: '办公', newName: '文案' }, AGENT)
    typeTool.execute({ action: 'merge', names: ['文案'], newName: '研发' }, AGENT)
    const rows = readRows(dir)
    assert.equal(rows.length, 5, '迁移后写操作把行数写坏了')
    assert.deepEqual(auditTriple(dir), [], 'dry-run 之前的四方对账')

    tmpSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-0270-r13-drybox-'))
    const childEnv = { ...process.env, TMPDIR: tmpSandbox, TEMP: tmpSandbox, TMP: tmpSandbox }
    const beforeSnapshot = snapshotTree(dir)
    const outputs = []
    for (let round = 1; round <= 3; round += 1) {
      const dry = runMigrate(dir, ['--dry-run'], { env: childEnv })
      assert.equal(dry.status, 0, `第 ${round} 次 dry-run 退出码 ${dry.status}：${dry.stderr}`)
      assert.ok(dry.stdout.includes(`经验 ${rows.length} 条`), `第 ${round} 次 dry-run 统计行数不对（应 ${rows.length}）：${dry.stdout.trim()}`)
      assert.ok(dry.stdout.includes('归档') && dry.stdout.includes('推送'), `第 ${round} 次 dry-run 族分布应包含复活改族后的新族与同名族：${dry.stdout.trim()}`)
      assert.ok(dry.stdout.includes('dry-run') && dry.stdout.includes('不写盘'), `第 ${round} 次 dry-run 应明确输出只统计不写盘`)
      assert.deepEqual(snapshotDiff(snapshotTree(dir), beforeSnapshot), [], `第 ${round} 次 dry-run 写盘了（字节/mtime/目录有变化）`)
      assert.deepEqual(fs.readdirSync(tmpSandbox), [], `第 ${round} 次 dry-run 留下了临时副本目录`)
      assert.deepEqual(Object.keys(snapshotTree(dir)).filter((rel) => /\.(tmp|bak)$/i.test(rel)), [], `第 ${round} 次 dry-run 后留下临时/备份文件`)
      outputs.push(dry.stdout)
    }
    assert.equal(outputs[1], outputs[0], '第二次 dry-run 输出与第一次不一致（不幂等）')
    assert.equal(outputs[2], outputs[0], '第三次 dry-run 输出与第一次不一致（不幂等）')
    assert.deepEqual(readRows(dir).map((row) => String(row.id)).sort(), rows.map((row) => String(row.id)).sort(), '三次 dry-run 之后经验集合变了')
    assert.equal(manifestOf(dir).layout, LAYOUT, '三次 dry-run 之后布局退化')
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), true, '三次 dry-run 之后 manifest 丢失')
    assert.deepEqual(auditTriple(dir), [], '三次 dry-run 之后原库的四方对账')
    assertReadsConverge(dir, '迁移后三次 dry-run')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    if (tmpSandbox !== '') fs.rmSync(tmpSandbox, { recursive: true, force: true })
  }
})

/* ================================================================ 4) 删 manifest 后 list + recall 的 family 归属 */

test('R13-04) 删 manifest 后 engram_type list + engram_recall 的 family 归属：同名族仍分归各分类、未分族与 created 不丢、召回证据与磁盘族文件一一对应', () => {
  const dir = familyFixture(sameFamilySeed(), 'manifest-loss-list-recall')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')
    const recall = toolOf(tools, 'engram_recall')

    // 造一条未分族行（没有动作标签），再建一个 0 行空分类。
    const unfiled = record.execute({ intent: 'R13 无动作标签的旧经验', action: 'r13 unfiled action', context: ['DSH插件'], typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(unfiled.action, 'added')
    assert.equal(rowOf(dir, unfiled.id).family, undefined, '前置：无动作标签的行不应带 family')
    assert.equal(indexOf(dir, 'ty_a').unfiled, 1, '前置：_index.unfiled 应为 1')
    const empty = typeTool.execute({ action: 'create', name: '空柜' }, AGENT)
    const emptyId = String(empty.typeId)
    assert.equal(indexOf(dir, emptyId).created, true, '前置：空分类应带 created:true')
    const attributionBefore = familyAttribution(dir)
    const filesBefore = jsonlFiles(dir)
    assert.deepEqual(filesBefore.filter((rel) => rel.endsWith('推送~a71772f6.jsonl')), ['ty_a/推送~a71772f6.jsonl', 'ty_b/推送~a71772f6.jsonl'], '前置：两个分类应各有一个同名族文件')
    assert.deepEqual(auditTriple(dir), [], '删 manifest 之前的四方对账')

    // 删 manifest → engram_type list 触发自愈重建。
    fs.rmSync(path.join(dir, 'manifest.json'))
    const list = typeTool.execute({ action: 'list' }, AGENT)
    const byName = new Map(list.types.map((type) => [type.name, type]))
    assert.equal(byName.get('开发').count, 3, `删 manifest 后开发计数不对：${JSON.stringify(list.types)}`)
    assert.equal(byName.get('办公').count, 2, '删 manifest 后办公计数不对')
    assert.equal(byName.get('空柜').count, 0, '删 manifest 后空分类计数不对')
    assert.equal(list.typeCount, 3, '删 manifest 后业务分类数不对')
    assert.equal(manifestOf(dir).layout, LAYOUT, '重建后布局不是 family')

    // family 归属：同名族仍分别落在两个分类目录，未分族计数与 created 不丢。
    assert.deepEqual(jsonlFiles(dir), filesBefore, '重建后族文件集合/路径变了')
    assert.deepEqual(familyAttribution(dir), attributionBefore, '重建后行的族归属变了')
    assert.deepEqual(manifestOf(dir).buckets.map((bucket) => `${bucket.typeId}/${bucket.family}:${bucket.count}`).sort(), ['ty_a/未分族:1', 'ty_a/推送:2', 'ty_b/推送:2'].sort(), '重建后 manifest 族归属/计数不对')
    assert.equal(indexOf(dir, 'ty_a').unfiled, 1, '重建后未分族计数丢失')
    assert.equal(indexOf(dir, emptyId).created, true, '重建后空分类 created 标记丢失')
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), emptyId, '_index.json')), true, '重建后空分类目录被删')
    assert.deepEqual(filesOfType(dir, emptyId), ['_index.json', '_type.json'], '重建后空分类不应有族文件')
    assert.equal(typeMetaOf(dir, emptyId).name, '空柜', '重建后空分类名字丢失')
    assert.deepEqual(auditTriple(dir), [], '删 manifest 后 list 重建的四方对账')

    // list 之后再 list：manifest 已一致，不应再写盘。
    const settled = snapshotTree(dir)
    typeTool.execute({ action: 'list' }, AGENT)
    assert.deepEqual(snapshotDiff(snapshotTree(dir), settled), [], 'manifest 已一致时 engram_type list 仍写盘')

    // recall：每个证据 id 的 typeName 与磁盘族归属一致，召回后不写盘。
    const settledAfterList = snapshotTree(dir)
    for (const query of ['开发推送一', '开发推送二', '办公推送一', '办公推送二', 'R13 无动作标签的旧经验']) {
      const recalled = recall.execute({ intent: query, limit: 8, detail: true, all: true }, AGENT)
      const evidence = (recalled.candidates || []).flatMap((candidate) => candidate.evidence || [])
      assert.ok(evidence.length > 0, `删 manifest 后召回「${query}」没有证据`)
      for (const item of evidence) {
        const rel = familyAttribution(dir).get(String(item.id))
        assert.ok(rel !== undefined, `召回证据 ${item.id} 不在任何族文件里`)
        const diskRow = rowOf(dir, item.id)
        assert.equal(String(item.typeName), String(diskRow.typeName), `召回证据 ${item.id} 的 typeName 与磁盘不一致`)
      }
      assert.ok(evidence.some((item) => String(item.id) === String(unfiled.id)) || query !== 'R13 无动作标签的旧经验', '未分族行删 manifest 后召回不到')
    }
    assert.equal(familyAttribution(dir).get(String(unfiled.id)), 'ty_a/未分族~644130c9.jsonl', '未分族行的族归属被重建改坏')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), settledAfterList), [], '删 manifest 后的 engram_recall 写盘了（应只读）')
    assert.deepEqual(auditTriple(dir), [], '删 manifest 后 recall 的四方对账')
    assertReadsConverge(dir, '删 manifest 后 list + recall')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 5) 跨分类同名族 merge 后的 created 与计数 */

test('R13-05) 跨分类同名族在 merge 后：新建目标/并入来源目标/并入已有空目标三种形态下只留一份族文件、计数为合计、有行即无 created', () => {
  // (a) 合并到新目标：同名族 2 + 2 合成 4。
  const dirA = familyFixture(sameFamilySeed(), 'merge-same-family-new-target')
  try {
    const tools = makeTools(dirA)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')
    const pushBasenames = new Set(jsonlFiles(dirA).filter((rel) => rel.includes('/推送~')).map((rel) => path.basename(rel)))
    assert.equal(pushBasenames.size, 1, '前置：两个分类的同名族应使用同一个族键文件名')
    const merged = typeTool.execute({ action: 'merge', names: ['开发', '办公'], newName: '研发' }, AGENT)
    assert.equal(merged.target, '研发')
    assert.equal(merged.moved, 4, '同名族跨分类合并应搬动 4 条')
    assert.equal(merged.removed, 2)
    const targetId = String(merged.targetId)
    assert.deepEqual(typeDirNames(dirA), [targetId], '合并后应只剩目标分类目录')
    assert.deepEqual(jsonlFiles(dirA), [`${targetId}/推送~a71772f6.jsonl`], '同名族合并后应只有一个族文件')
    const targetIndex = indexOf(dirA, targetId)
    assert.equal(targetIndex.total, 4, '目标分类 total 应为合计 4')
    assert.equal(hasOwn(targetIndex, 'created'), false, '目标分类有 4 行，不应带 created')
    assert.deepEqual(targetIndex.families.map((item) => `${item.family}:${item.count}`), ['推送:4'], '目标分类族计数不对')
    assert.equal(targetIndex.families[0].file.endsWith([...pushBasenames][0]), true, '同名族合并后文件名（族键哈希）变了')
    assert.deepEqual(familyMap(dirA), { [`${targetId}/推送`]: 4 }, 'manifest 同名族计数不对')
    assert.equal(Number(manifestOf(dirA).stats.byType[targetId].count), 4, 'manifest.stats.byType 合计不对')
    assert.equal(typeTool.execute({ action: 'list' }, AGENT).types.find((type) => type.id === targetId).count, 4, 'engram_type list 计数不对')
    for (const id of ['ex_a1', 'ex_a2', 'ex_b1', 'ex_b2']) {
      const row = rowOf(dirA, id)
      assert.equal(String(row.typeId), targetId, `${id} 未改挂到目标分类`)
      assert.equal(row.typeName, '研发', `${id} 的 typeName 未更新`)
      assert.equal(String(row.family), '推送', `${id} 的族被 merge 改了`)
      assert.equal(diskCopiesOf(dirA, id), 1, `${id} 在盘上有副本`)
    }
    assert.deepEqual(auditTriple(dirA), [], '合并到新目标后的四方对账')
    assertNoShardSplit(dirA, '同名族合并到新目标')

    // 合并后向同名族追加：计数 5，created 仍无；删 manifest 重建后保持。
    const added = record.execute({ intent: 'R13 合并后追加', action: 'r13 merge append', context: ['DSH插件', '推送'], typeName: '研发', family: '推送', outcome: 'success' }, AGENT)
    assert.equal(added.action, 'added')
    assert.equal(indexOf(dirA, targetId).total, 5, '合并后追加未累加目标分类 total')
    assert.equal(indexOf(dirA, targetId).created, undefined, '合并后追加仍带 created')
    assert.equal(familyBucket(dirA, targetId, '推送').count, 5, '合并后追加未累加族计数')
    assert.equal(typeTool.execute({ action: 'list' }, AGENT).types.find((type) => type.id === targetId).count, 5, '合并后追加 list 计数不对')
    fs.rmSync(path.join(dirA, 'manifest.json'))
    const list = typeTool.execute({ action: 'list' }, AGENT)
    assert.equal(list.types.find((type) => type.id === targetId).count, 5, '删 manifest 重建后同名族计数不对')
    assert.equal(indexOf(dirA, targetId).created, undefined, '删 manifest 重建后给有行目标加了 created')
    assert.equal(familyBucket(dirA, targetId, '推送').count, 5, '删 manifest 重建后同名族计数丢失')
    assert.deepEqual(auditTriple(dirA), [], '合并后追加再删 manifest 的四方对账')
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true })
  }

  // (b) 并入已有来源目标（target 就是来源之一）：另一来源同名族并入，计数 4，源目录消失。
  const dirB = familyFixture(sameFamilySeed(), 'merge-same-family-source-target')
  try {
    const tools = makeTools(dirB)
    const typeTool = toolOf(tools, 'engram_type')
    const merged = typeTool.execute({ action: 'merge', names: ['开发', '办公'], newName: '开发' }, AGENT)
    assert.equal(String(merged.targetId), 'ty_a', '并入已有来源目标时不应另建类型')
    assert.equal(merged.moved, 2, '只有另一个来源的 2 条需要改挂')
    assert.equal(merged.removed, 1)
    assert.deepEqual(typeDirNames(dirB), ['ty_a'], '来源分类目录应在合并后消失')
    assert.deepEqual(jsonlFiles(dirB), ['ty_a/推送~a71772f6.jsonl'], '同名族应合并成一个族文件')
    assert.equal(indexOf(dirB, 'ty_a').total, 4, '来源目标合并后 total 应为 4')
    assert.equal(hasOwn(indexOf(dirB, 'ty_a'), 'created'), false, '来源目标有行时不应带 created')
    assert.deepEqual(indexOf(dirB, 'ty_a').families.map((item) => `${item.family}:${item.count}`), ['推送:4'], '来源目标族计数不对')
    assert.deepEqual(familyMap(dirB), { 'ty_a/推送': 4 }, 'manifest 同名族计数不对')
    assert.equal(typeTool.execute({ action: 'list' }, AGENT).types.find((type) => type.id === 'ty_a').count, 4, 'list 计数不对')
    for (const id of ['ex_a1', 'ex_a2', 'ex_b1', 'ex_b2']) assert.equal(diskCopiesOf(dirB, id), 1, `${id} 在盘上有副本`)
    assert.deepEqual(auditTriple(dirB), [], '并入已有来源目标后的四方对账')
  } finally {
    fs.rmSync(dirB, { recursive: true, force: true })
  }

  // (c) 并入已有空目标：created 必须撤销，同名族计数为合计。
  const dirC = familyFixture(sameFamilySeed(), 'merge-same-family-empty-target')
  try {
    const tools = makeTools(dirC)
    const typeTool = toolOf(tools, 'engram_type')
    const target = typeTool.execute({ action: 'create', name: '空柜' }, AGENT)
    const targetId = String(target.typeId)
    assert.equal(indexOf(dirC, targetId).created, true, '前置：已存在空目标应带 created:true')
    const merged = typeTool.execute({ action: 'merge', names: ['开发', '办公'], newName: '空柜' }, AGENT)
    assert.equal(String(merged.targetId), targetId, '并入已有空目标时不应另建类型')
    assert.equal(merged.moved, 4)
    assert.equal(merged.removed, 2)
    assert.deepEqual(typeDirNames(dirC), [targetId], '来源分类目录应在合并后消失')
    assert.deepEqual(jsonlFiles(dirC), [`${targetId}/推送~a71772f6.jsonl`], '同名族应合并成一个族文件')
    assert.equal(indexOf(dirC, targetId).total, 4, '已有空目标拿到行后 total 应为 4')
    assert.equal(hasOwn(indexOf(dirC, targetId), 'created'), false, '已有空目标拿到行后仍带 created:true')
    assert.deepEqual(indexOf(dirC, targetId).families.map((item) => `${item.family}:${item.count}`), ['推送:4'], '已有空目标族计数不对')
    assert.deepEqual(familyMap(dirC), { [`${targetId}/推送`]: 4 }, 'manifest 同名族计数不对')
    assert.equal(typeTool.execute({ action: 'list' }, AGENT).types.find((type) => type.id === targetId).count, 4, 'list 计数不对')
    assert.deepEqual(auditTriple(dirC), [], '并入已有空目标后的四方对账')
    assertNoShardSplit(dirC, '同名族合并')
  } finally {
    fs.rmSync(dirC, { recursive: true, force: true })
  }
})

/* ================================================================ 6) [缺陷] 超窗未折叠事件 × 显式 outcome 重记/复活 */

test('R13-06 [缺陷] 超窗未折叠反馈 × 显式 outcome 重记/复活：实现先换基准后折叠，超窗事件被叠加到新基准上，GOutcome 不再等于 outcome 分数、G 与后续反馈基准偏低', () => {
  // 既定口径（feedback-decay.test.mjs 文件头）：「重记时先折叠旧事件再换新基准（旧教训不无限期压着）」。
  // 也就是说：折叠移除超窗事件后，基准必须重置为本次显式 outcome 的分数；次次都应如此。
  const problems = []

  /** 建一个已迁移的分族库，用公开 engram_record 造一条有 state 的行，再把磁盘行改写成「老库」形态：
   *  40 天前的 hurt 与 1 天前的 helped 仍在 feedback_log 里（读路径不折叠，只有写时才折叠）。 */
  function agedFixture(label) {
    const dir = familyFixture(seedStore(), label)
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const made = record.execute({ intent: 'R13 老日志重记', action: 'r13 aged record', context: ['DSH插件', '推送'], typeName: '开发', family: '推送', outcome: 'success' }, AGENT)
    const now = Date.now()
    const store = readStore(dir)
    const row = store.experiences.find((item) => String(item.id) === String(made.id))
    row.feedback = { helped: 1, hurt: 1, neutral: 0 }
    row.feedback_log = [
      { at: new Date(now - 40 * DAY_MS).toISOString(), result: 'hurt', eta: 0.35 },
      { at: new Date(now - 1 * DAY_MS).toISOString(), result: 'helped', eta: 0.35 },
    ]
    row.GOutcome = 0.8
    row.G = replayFeedback(0.8, row.feedback_log)
    writeStore(dir, store)
    const before = rowOf(dir, made.id)
    assert.equal(Number(before.GOutcome), 0.8, '前置：老库行的基准应为 0.8')
    assert.equal(before.feedback_log.length, 2, '前置：老库行应有 2 条未折叠事件')
    assert.ok(Math.abs(Number(before.G) - replayFeedback(0.8, [{ result: 'hurt', eta: 0.35 }, { result: 'helped', eta: 0.35 }])) < 1e-9, '前置：读时不应折叠超窗事件')
    return { dir, tools, id: String(made.id), record: toolOf(tools, 'engram_record'), feedback: toolOf(tools, 'engram_feedback'), review: toolOf(tools, 'engram_review') }
  }

  const expectedAfterRecord = replayFeedback(0.8, [{ result: 'helped', eta: 0.35 }])
  const expectedAfterSecond = replayFeedback(0.8, [{ result: 'helped', eta: 0.35 }, { result: 'helped', eta: 0.35 }])

  // A) 不退休、直接改族重记（updated 路径）：折叠应发生在换基准之前。
  {
    const { dir, record, feedback, id } = agedFixture('aged-re-record')
    try {
      const receipt = record.execute({ intent: 'R13 老日志重记', action: 'r13 aged record', context: ['DSH插件', '推送'], typeName: '开发', family: '归档', outcome: 'success' }, AGENT)
      const after = rowOf(dir, id)
      if (receipt.action !== 'updated') problems.push(`A 改族重记应就地更新，实际 action=${receipt.action}`)
      if (Number(after.hits) !== 2) problems.push(`A 改族重记后 hits=${after.hits}，期望 2`)
      if (after.family !== '归档') problems.push(`A 改族重记后 family=${String(after.family)}，期望 归档`)
      if (Number(after.GOutcome) !== 0.8) problems.push(`A 显式 outcome 应把 GOutcome 重置为 0.8，实际 ${after.GOutcome}（超窗 hurt 被叠加到新基准上）`)
      if (after.feedback_log.length !== 1) problems.push(`A 折叠后日志应只剩 1 天前 1 条，实际 ${after.feedback_log.length} 条`)
      if (Math.abs(Number(after.G) - expectedAfterRecord) > 1e-9) problems.push(`A 折叠后 G 应为 ${expectedAfterRecord}（基准 0.8 + 保留 helped），实际 ${after.G}`)
      if (typeof after.lastDecayedAt !== 'string' || after.lastDecayedAt === '') problems.push('A 发生折叠却没有 lastDecayedAt')
      const again = feedback.execute({ id, result: 'helped' }, AGENT)
      if (Math.abs(Number(again.G_before) - expectedAfterRecord) > 1e-9) problems.push(`A 后续反馈 G_before=${again.G_before}，期望 ${expectedAfterRecord}（不应继承被超窗事件污染的基准）`)
      if (Math.abs(Number(again.G_after) - expectedAfterSecond) > 1e-9) problems.push(`A 后续反馈 G_after=${again.G_after}，期望 ${expectedAfterSecond}`)
      if (after.family === '归档') {
        const bucket = familyBucket(dir, 'ty_dev', '归档')
        if (bucket === undefined || Number(bucket.count) !== 1) problems.push('A 改族后的族归属没有落盘（归档族应为 1 条）')
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  // B) 退休后复活（revived 路径）并改族：同一口径，复活后基准必须等于本次 outcome 分数。
  {
    const { dir, record, feedback, review, id } = agedFixture('aged-revive')
    try {
      const retired = review.execute({ action: 'retire', id, note: 'R13 老日志退休' }, AGENT)
      if (retired.lifecycle !== 'retired') problems.push(`B 前置退休失败：${JSON.stringify(retired)}`)
      const receipt = record.execute({ intent: 'R13 老日志重记', action: 'r13 aged record', context: ['DSH插件', '推送'], typeName: '开发', family: '验收', outcome: 'success' }, AGENT)
      const after = rowOf(dir, id)
      if (receipt.action !== 'revived') problems.push(`B 退休后同做法重记应走复活路径，实际 action=${receipt.action}`)
      if (Number(after.hits) !== 2) problems.push(`B 复活后 hits=${after.hits}，期望 2`)
      if (after.family !== '验收') problems.push(`B 复活后 family=${String(after.family)}，期望 验收`)
      if (after.retired_at !== null) problems.push('B 复活后 retired_at 未清')
      if (Number(after.GOutcome) !== 0.8) problems.push(`B 显式 outcome 应把 GOutcome 重置为 0.8，实际 ${after.GOutcome}（超窗 hurt 被叠加到新基准上）`)
      if (after.feedback_log.length !== 1) problems.push(`B 折叠后日志应只剩 1 天前 1 条，实际 ${after.feedback_log.length} 条`)
      if (Math.abs(Number(after.G) - expectedAfterRecord) > 1e-9) problems.push(`B 复活后 G 应为 ${expectedAfterRecord}（基准 0.8 + 保留 helped），实际 ${after.G}`)
      const again = feedback.execute({ id, result: 'helped' }, AGENT)
      if (Math.abs(Number(again.G_before) - expectedAfterRecord) > 1e-9) problems.push(`B 复活后反馈 G_before=${again.G_before}，期望 ${expectedAfterRecord}`)
      if (Math.abs(Number(again.G_after) - expectedAfterSecond) > 1e-9) problems.push(`B 复活后反馈 G_after=${again.G_after}，期望 ${expectedAfterSecond}`)
      const reRecorded = record.execute({ intent: 'R13 老日志重记', action: 'r13 aged record', context: ['DSH插件', '推送'], typeName: '开发', family: '发布', outcome: 'success' }, AGENT)
      const finalRow = rowOf(dir, id)
      if (reRecorded.action !== 'updated') problems.push(`B 再改族应就地更新，实际 action=${reRecorded.action}`)
      if (finalRow.family !== '发布') problems.push(`B 再改族后 family=${String(finalRow.family)}，期望 发布`)
      if (Number(finalRow.GOutcome) !== 0.8) problems.push(`B 再改族后 GOutcome=${finalRow.GOutcome}，期望 0.8`)
      if (Math.abs(Number(finalRow.G) - expectedAfterSecond) > 1e-9) problems.push(`B 再改族后 G=${finalRow.G}，期望 ${expectedAfterSecond}`)
      if (familyBucket(dir, 'ty_dev', '验收') !== undefined) problems.push('B 验收族搬空后仍被 manifest 登记')
      if (familyBucket(dir, 'ty_dev', '发布') === undefined) problems.push('B 发布族未登记')
      if (diskCopiesOf(dir, id) !== 1) problems.push('B 老日志复活链路同一 id 在盘上有副本')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  assert.deepEqual(problems, [], `超窗未折叠事件与显式 outcome 重记/复活的优先级不对（应先折叠旧事件再换新基准）：\n- ${problems.join('\n- ')}`)
})

