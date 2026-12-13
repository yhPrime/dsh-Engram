import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { readStore, writeStore, replayFeedback } from '../store.js'
import { lifecycleMetaOf } from '../retrieval.js'

/**
 * 0.27.0 P0 分族存储 · R12 黑盒（公开入口新组合）
 *
 * 只走公开入口：engram_record / engram_feedback / engram_review / engram_type / engram_recall
 * + 迁移工具 CLI。断言落在磁盘事实（族文件集合、`_index.json`、manifest、
 * 字节/mtime、回执）上。
 *
 * 五组组合：
 *  1) engram_record 复活后接着 engram_feedback 再 retire：G/反馈账本/hits/族文件在
 *     「退休→重记复活→反馈→再退休→再复活」链路里始终同源；
 *  2) engram_type merge 后目标分类 created 与族文件：新建目标有行时无 created、
 *     全空来源合并出 0 行目标时 created:true、目标拿到行后 created 撤销；
 *  3) engram_review stale 后再 engram_record：重记不新开行、hits/outcome/GOutcome 更新、
 *     族文件不换，stale 状态与召回证据一致；复核后重记继续复用同一行；
 *  4) 迁移工具在「迁移后记录过新经验」再 dry-run：统计含新行、字节/mtime 零写盘、
 *     私有临时目录清空、两次输出一致；
 *  5) 删 manifest 后 engram_feedback 首次落盘：回执 G_before/G_after 与落盘/召回同源，
 *     空分类 created、未分族计数、未涉及族文件都不被重建写坏；旧库行（GOutcome 与
 *     outcome 基准不一致）删 manifest 后首次反馈同样一致。
 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const SCHEMA = 3
const TS = '2026-11-18T00:00:00.000Z'
const AGENT = { agent: { id: 'blackbox-0270-r12' } }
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
      { id: 'ex_sib', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '补发标签推送', action: 'git push --tags', context: ['DSH插件', '推送'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.3 },
      { id: 'ex_verify', typeId: 'ty_dev', typeName: '开发', family: '校验', intent: '跑测试校验契约', action: 'npm test', context: ['DSH插件', '校验'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.4 },
      { id: 'ex_office', typeId: 'ty_office', typeName: '办公', family: '编写', intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.2 },
    ],
  }
}

/** 真实库里有 12 条 `outcome=success / GOutcome=1 / 无反馈日志` 的旧行。 */
function legacySeedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }],
    experiences: [
      { id: 'ex_legacy', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], hits: 2, ts: TS, lastSeenAt: TS, outcome: 'success', G: 1, GOutcome: 1 },
    ],
  }
}

/** 旧库行 + 40 天前的 hurt、1 天前的 helped：下一次反馈会触发「超窗折叠」。 */
function agedLegacySeedStore() {
  const now = Date.now()
  const iso = (ms) => new Date(ms).toISOString()
  const DAY_MS = 86400000
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }],
    experiences: [
      {
        id: 'ex_aged_legacy', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '补发标签推送', action: 'git push --tags', context: ['DSH插件', '推送'],
        hits: 2, ts: iso(now - 50 * DAY_MS), lastSeenAt: iso(now - DAY_MS),
        outcome: 'success', G: 0.8, GOutcome: 0.8,
        feedback: { helped: 1, hurt: 1, neutral: 0 },
        feedback_log: [
          { at: iso(now - 40 * DAY_MS), result: 'hurt', eta: 0.35 },
          { at: iso(now - 1 * DAY_MS), result: 'helped', eta: 0.35 },
        ],
      },
    ],
  }
}

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r12-${label}-`))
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

/** 不归一的旧库夹具：保留 G/GOutcome 原样，模拟真实旧库首次被 0.27 读写。 */
function unnormalizedFamilyFixture(seed, label) {
  const dir = tempDir(label)
  writeStore(dir, seed)
  const migrated = runMigrate(dir)
  assert.equal(migrated.status, 0, `夹具迁移失败（${migrated.status}）：${migrated.stderr}`)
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

function filesOfType(dir, typeId) {
  try { return fs.readdirSync(path.join(libraryRoot(dir), typeId)).sort() } catch { return [] }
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

function receiptMatchesDisk(dir, receipt, label) {
  const row = rowOf(dir, receipt.id)
  assert.equal(Number(row.hits), Number(receipt.hits), `${label}：回执 hits 与落盘不一致`)
  assert.equal(Number(row.G), Number(receipt.G), `${label}：回执 G 与落盘不一致`)
  assert.equal(String(row.outcome), String(receipt.outcome), `${label}：回执 outcome 与落盘不一致`)
  assert.equal(String(row.typeName), String(receipt.typeName), `${label}：回执 typeName 与落盘不一致`)
  return row
}

function evidenceOf(recallTool, dir, intent, id) {
  const recalled = recallTool.execute({ intent, limit: 8, detail: true, all: true }, AGENT)
  return (recalled.candidates || []).flatMap((candidate) => candidate.evidence || []).find((item) => String(item.id) === String(id))
}

/* ================================================================ 1) 复活 → 反馈 → 退休 */

test('R12-01) engram_record 复活后接着 engram_feedback 再 retire：G/反馈账本/hits/族文件在「退休↔复活」链路里始终同源', () => {
  const dir = familyFixture(seedStore(), 'revive-feedback-retire')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const review = toolOf(tools, 'engram_review')
    const base = { intent: 'R12 复活后反馈', action: 'r12 revive feedback', context: ['DSH插件', '校验'], typeName: '开发', family: '推送', outcome: 'success' }
    const made = record.execute(base, AGENT)
    assert.equal(made.action, 'added')
    assert.equal(Number(made.G), 0.8, '前置：success 基准回报应为 0.8')
    const id = String(made.id)
    assert.equal(familyBucket(dir, 'ty_dev', '推送').count, 3, '前置：推送族应为 2 条种子 + 1 条新记录')
    assert.equal(Number(manifestOf(dir).stats.visible), 5, '前置：可见条数应为 5')
    assert.deepEqual(auditTriple(dir), [], '记录后的四方对账')

    // 第一次反馈：G 0.8 → 0.87，hits 不动。
    const helped1 = feedback.execute({ id, result: 'helped' }, AGENT)
    assert.equal(Number(helped1.G_before), 0.8)
    assert.ok(Math.abs(Number(helped1.G_after) - 0.87) < 1e-9, `helped 后 G=${helped1.G_after}，期望 0.87`)
    assert.equal(Number(rowOf(dir, id).hits), 1, '反馈改了 hits')
    assert.equal(Number(rowOf(dir, id).feedback.helped), 1, '反馈账本未落盘')

    // 人工退休：只改时效字段，G/账本/hits/族原样。
    const retired = review.execute({ action: 'retire', id, note: 'R12 先停用' }, AGENT)
    assert.equal(retired.lifecycle, 'retired')
    const retiredRow = rowOf(dir, id)
    assert.equal(retiredRow.retired_at, retired.retiredAt, '退休回执与落盘不一致')
    assert.equal(Number(retiredRow.G), 0.87, 'retire 改了 G')
    assert.equal(Number(retiredRow.hits), 1, 'retire 改了 hits')
    assert.equal(retiredRow.family, '推送', 'retire 改了族')
    assert.equal(Number(retiredRow.feedback.helped), 1, 'retire 改了反馈账本')
    assert.equal(Number(manifestOf(dir).stats.visible), 4, '退休后 manifest.stats.visible 未减 1')
    assert.deepEqual(auditTriple(dir), [], 'retire 后的四方对账')

    // engram_record 复活：同做法重记，显式换族；G 必须由「新基准 + 旧反馈日志」重放得出。
    const revived = record.execute({ ...base, family: '归档' }, AGENT)
    assert.equal(revived.action, 'revived', '同做法重记应走复活路径')
    assert.equal(String(revived.id), id, '复活应复用原 id')
    assert.equal(Number(revived.hits), 2, '复活应把 hits +1')
    assert.ok(Math.abs(Number(revived.G) - 0.87) < 1e-9, `复活后回执 G=${revived.G}，期望 0.87（基准 0.8 + helped）`)
    const revivedRow = rowOf(dir, id)
    assert.equal(revivedRow.family, '归档', '复活分支未应用显式 family')
    assert.equal(Number(revivedRow.GOutcome), 0.8, '复活后基准应回到本次 outcome 分数')
    assert.equal(Number(revivedRow.feedback.helped), 1, '复活丢了反馈账本')
    assert.equal(Number(revivedRow.feedback.hurt), 0, '复活凭空多出 hurt')
    assert.equal(revivedRow.retired_at, null, '复活后 retired_at 未清')
    assert.equal(familyBucket(dir, 'ty_dev', '推送').count, 2, '旧族应只剩 2 条种子')
    assert.equal(familyBucket(dir, 'ty_dev', '归档').count, 1, '新族应登记 1 条')
    assert.equal(diskCopiesOf(dir, id), 1, '复活后同一 id 在盘上有副本')
    assert.equal(Number(manifestOf(dir).stats.visible), 5, '复活后 manifest.stats.visible 未加 1')
    assert.deepEqual(auditTriple(dir), [], '复活后的四方对账')

    const filesAfterRevive = jsonlFiles(dir)
    // 复活后接着反馈：G_before 必须是复活落盘的 G，账本继续累加。
    const helped2 = feedback.execute({ id, result: 'helped' }, AGENT)
    assert.equal(Number(helped2.G_before), 0.87, '复活后反馈 G_before 与落盘 G 不一致')
    assert.ok(Math.abs(Number(helped2.G_after) - replayFeedback(0.8, [{ result: 'helped', eta: 0.35 }, { result: 'helped', eta: 0.35 }])) < 1e-9, `第二次 helped 后 G=${helped2.G_after}`)
    assert.equal(Number(rowOf(dir, id).feedback.helped), 2, '第二次反馈账本未累加')
    assert.equal(Number(rowOf(dir, id).G), Number(helped2.G_after), '反馈回执与落盘不一致')
    assert.deepEqual(jsonlFiles(dir), filesAfterRevive, '反馈后族文件集合变了')
    assert.deepEqual(auditTriple(dir), [], '复活后反馈的四方对账')

    // 再 hurt：按基准 + 全部事件重放。
    const hurt = feedback.execute({ id, result: 'hurt' }, AGENT)
    const expectedHurt = replayFeedback(0.8, [{ result: 'helped', eta: 0.35 }, { result: 'helped', eta: 0.35 }, { result: 'hurt', eta: 0.35 }])
    assert.ok(Math.abs(Number(hurt.G_after) - expectedHurt) < 1e-9, `hurt 后 G=${hurt.G_after}，期望 ${expectedHurt}`)
    assert.equal(Number(rowOf(dir, id).feedback.hurt), 1, 'hurt 账本未落盘')

    // 再 retire 再复活：G 不得被 retire/revive 重置，历史事件必须完整。
    const retired2 = review.execute({ action: 'retire', id, note: 'R12 再停用' }, AGENT)
    assert.equal(retired2.lifecycle, 'retired')
    assert.equal(Number(rowOf(dir, id).G), Number(hurt.G_after), '第二次 retire 改了 G')
    const revived2 = record.execute({ ...base, family: '归档' }, AGENT)
    assert.equal(revived2.action, 'revived', '第二次重记应继续走复活路径')
    assert.equal(String(revived2.id), id, '第二次复活应复用原 id')
    assert.equal(Number(revived2.hits), 3, '第二次复活应把 hits +1')
    assert.ok(Math.abs(Number(revived2.G) - Number(hurt.G_after)) < 1e-9, `第二次复活后 G=${revived2.G}，期望仍为 ${hurt.G_after}`)
    const neutral = feedback.execute({ id, result: 'neutral' }, AGENT)
    assert.equal(Number(neutral.G_before), Number(hurt.G_after), 'neutral 的 G_before 与落盘不一致')
    assert.equal(Number(neutral.G_after), Number(hurt.G_after), 'neutral 不应改 G')
    assert.equal(Number(rowOf(dir, id).feedback.neutral), 1, 'neutral 账本未落盘')
    const retired3 = review.execute({ action: 'retire', id, note: 'R12 终态停用' }, AGENT)
    assert.equal(retired3.lifecycle, 'retired')
    const finalRow = rowOf(dir, id)
    assert.equal(Number(finalRow.G), Number(hurt.G_after), '最终 retire 改了 G')
    assert.equal(Number(finalRow.hits), 3, '最终 retire 改了 hits')
    assert.deepEqual(finalRow.feedback, { helped: 2, hurt: 1, neutral: 1, lastAt: finalRow.feedback.lastAt, lastResult: 'neutral' }, '最终反馈账本与累计调用不一致')
    const eventTypes = (finalRow.history || []).map((event) => event.type)
    assert.deepEqual(eventTypes.filter((type) => type === 'retired').length, 3, `退休事件次数不对：${JSON.stringify(eventTypes)}`)
    assert.equal(eventTypes.filter((type) => type === 'revived').length, 2, `复活事件次数不对：${JSON.stringify(eventTypes)}`)
    assert.equal(diskCopiesOf(dir, id), 1, '多轮退休/复活后同一 id 在盘上有副本')
    assert.deepEqual(jsonlFiles(dir), filesAfterRevive, '多轮退休/复活后族文件集合变了')
    assert.equal(Number(manifestOf(dir).stats.visible), 4, '终态 manifest.stats.visible 不对')
    assert.deepEqual(auditTriple(dir), [], '终态的四方对账')
    assertNoShardSplit(dir, '复活→反馈→退休')
    assertReadsConverge(dir, '复活→反馈→退休')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 2) merge 后目标分类 created 与族文件 */

test('R12-02) engram_type merge 后目标分类 created 与族文件：有行目标无 created、空来源合并出 created:true 的目标、拿到行后撤销 created', () => {
  const dir = familyFixture(seedStore(), 'merge-created-family')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')
    const beforeRows = new Map(readRows(dir).map((row) => [String(row.id), {
      hits: row.hits, G: row.G, GOutcome: row.GOutcome, outcome: row.outcome, family: row.family, context: row.context,
    }]))
    const beforeHashes = familyFileHashes(dir)
    const pushRel = Object.keys(beforeHashes).find((rel) => rel.startsWith('ty_dev/推送~'))
    assert.ok(pushRel !== undefined, '前置：开发/推送 族文件应在')
    const pushBasename = path.basename(pushRel)

    // 目标分类「研发」不存在 → merge 新建目标，拿到 4 条行。
    const merged = typeTool.execute({ action: 'merge', names: ['开发', '办公'], newName: '研发' }, AGENT)
    assert.equal(merged.action, 'merge')
    assert.equal(merged.target, '研发')
    assert.equal(merged.moved, 4, '合并应搬动 4 条行')
    assert.equal(merged.removed, 2, '合并应删除 2 个来源分类')
    assert.equal(merged.typeCount, 2, '合并后业务分类应为 研发 + 运维')
    const targetId = String(merged.targetId)
    assert.notEqual(targetId, 'ty_dev')
    assert.notEqual(targetId, 'ty_office')
    assert.deepEqual(typeDirNames(dir).sort(), [targetId, OPS_TYPE_ID].sort(), '来源分类目录应在合并后消失')
    assert.deepEqual(jsonlFiles(dir).map((rel) => rel.split('/')[0]).filter((typeId, index, list) => list.indexOf(typeId) === index), [targetId], '族文件应只落在有行的目标分类（空分类没有族文件）')
    for (const [id, snapshot] of beforeRows) {
      const row = rowOf(dir, id)
      assert.equal(String(row.typeId), targetId, `${id} 未改挂到目标分类`)
      assert.equal(row.typeName, '研发', `${id} 的 typeName 未更新`)
      assert.equal(Number(row.hits), Number(snapshot.hits), `${id} 的 hits 被 merge 改了`)
      assert.equal(Number(row.G), Number(snapshot.G), `${id} 的 G 被 merge 改了`)
      assert.equal(Number(row.GOutcome), Number(snapshot.GOutcome), `${id} 的 GOutcome 被 merge 改了`)
      assert.equal(String(row.outcome), String(snapshot.outcome), `${id} 的 outcome 被 merge 改了`)
      assert.equal(row.family, snapshot.family, `${id} 的族被 merge 改了`)
      assert.deepEqual(row.context, snapshot.context, `${id} 的 context 被 merge 改了`)
      assert.equal(diskCopiesOf(dir, id), 1, `${id} 在盘上有副本`)
    }
    // 目标分类有行 → 不允许带 created；族文件名（族键哈希）跨分类保持不变。
    const targetIndex = indexOf(dir, targetId)
    assert.equal(targetIndex.total, 4, '目标分类 total 不对')
    assert.equal(targetIndex.created, undefined, '目标分类已有 4 行，不应带 created:true')
    assert.equal(hasOwn(targetIndex, 'created'), false, '目标分类已有行，_index 仍带 created 标记')
    assert.deepEqual(targetIndex.families.map((item) => `${item.family}:${item.count}`).sort(), ['推送:2', '编写:1', '校验:1'].sort(), '目标分类族清单不对')
    assert.equal(targetIndex.families.find((item) => item.family === '推送').file.endsWith(pushBasename), true, '同名族的文件名（族键哈希）应保持一致')
    assert.equal(typeMetaOf(dir, targetId).name, '研发', '目标分类 _type.json 名字不对')
    assert.equal(manifestOf(dir).types.some((type) => String(type.id) === 'ty_dev' || String(type.id) === 'ty_office'), false, 'manifest.types 仍登记被合并的来源分类')
    assert.equal(manifestOf(dir).types.some((type) => String(type.id) === targetId && type.name === '研发'), true, 'manifest.types 缺目标分类')
    assert.deepEqual(familyMap(dir), { [`${targetId}/推送`]: 2, [`${targetId}/编写`]: 1, [`${targetId}/校验`]: 1 }, 'manifest 族分布不对')
    assert.deepEqual(auditTriple(dir), [], 'merge 到新目标后的四方对账')
    assertNoShardSplit(dir, 'merge 新目标')

    // 已存在的空分类拿到行：created 必须撤销；来源分类目录/族文件不残留。
    const office2 = typeTool.execute({ action: 'create', name: '办公2' }, AGENT)
    assert.equal(office2.created, '办公2')
    record.execute({ intent: 'R12 待合并办公行', action: 'r12 merge office row', context: ['课件', '编写'], typeName: '办公2', family: '编写', outcome: 'success' }, AGENT)
    const target = typeTool.execute({ action: 'create', name: '待合并空柜' }, AGENT)
    const targetTypeId = String(target.typeId)
    assert.equal(indexOf(dir, targetTypeId).created, true, '前置：已存在的空目标应带 created:true')
    const mergedIntoTarget = typeTool.execute({ action: 'merge', names: ['办公2'], newName: '待合并空柜' }, AGENT)
    assert.equal(mergedIntoTarget.targetId, targetTypeId, 'merge 到已存在目标时不应另建类型')
    assert.equal(mergedIntoTarget.moved, 1, '合并应搬动办公2 的 1 条')
    assert.equal(mergedIntoTarget.removed, 1)
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), String(office2.typeId))), false, '来源分类目录应在合并后删除')
    const targetAfterMerge = indexOf(dir, targetTypeId)
    assert.equal(targetAfterMerge.total, 1, '已存在目标拿到行后 total 应为 1')
    assert.equal(hasOwn(targetAfterMerge, 'created'), false, '已存在目标拿到行后仍带 created:true')
    assert.deepEqual(targetAfterMerge.families.map((item) => `${item.family}:${item.count}`), ['编写:1'], '已存在目标的族清单不对')
    assert.equal(familyBucket(dir, targetTypeId, '编写').count, 1, 'manifest 未登记已存在目标的族')
    assert.deepEqual(auditTriple(dir), [], 'merge 到已存在空目标后的四方对账')

    // 全空来源合并出新目标：目标必须 0 行 + created:true + 无族文件。
    const empty = typeTool.execute({ action: 'create', name: '空柜' }, AGENT)
    const emptyId = String(empty.typeId)
    assert.equal(indexOf(dir, emptyId).created, true, '前置：显式空分类应带 created:true')
    const mergedEmpty = typeTool.execute({ action: 'merge', names: ['空柜'], newName: '档案' }, AGENT)
    assert.equal(mergedEmpty.moved, 0, '全空来源合并不应搬动行')
    assert.equal(mergedEmpty.removed, 1)
    const archiveId = String(mergedEmpty.targetId)
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), emptyId)), false, '空来源分类目录应在合并后删除')
    assert.deepEqual(filesOfType(dir, archiveId), ['_index.json', '_type.json'], '全空合出的目标分类不应有族文件')
    const archiveIndex = indexOf(dir, archiveId)
    assert.equal(archiveIndex.total, 0, '空目标分类 total 应为 0')
    assert.equal(archiveIndex.created, true, '0 行目标分类必须带 created:true（重建才能保留）')
    assert.deepEqual(archiveIndex.families, [], '0 行目标分类不应有族清单')
    assert.equal(typeMetaOf(dir, archiveId).name, '档案', '空目标分类 _type.json 名字不对')
    assert.equal(manifestOf(dir).types.some((type) => String(type.id) === archiveId), true, 'manifest.types 缺空目标分类')
    assert.deepEqual(auditTriple(dir), [], '全空 merge 后的四方对账')

    // 目标分类拿到行 → created 必须撤销；族文件出现且内容与行一致。
    const made = record.execute({ intent: 'R12 档案记一条', action: 'r12 archive record', context: ['DSH插件', '校验'], typeName: '档案', family: '校验', outcome: 'success' }, AGENT)
    assert.equal(made.action, 'added')
    const afterRecordIndex = indexOf(dir, archiveId)
    assert.equal(afterRecordIndex.total, 1, '目标分类拿到行后 total 应为 1')
    assert.equal(hasOwn(afterRecordIndex, 'created'), false, '目标分类拿到行后仍带 created:true')
    assert.deepEqual(afterRecordIndex.families.map((item) => `${item.family}:${item.count}`), ['校验:1'], '目标分类族清单不对')
    assert.equal(familyBucket(dir, archiveId, '校验').count, 1, 'manifest 未登记目标分类的族')
    assert.equal(rowsOf(path.join(dir, String(familyBucket(dir, archiveId, '校验').file))).length, 1, '目标分类族文件行数不对')
    assert.deepEqual(auditTriple(dir), [], '目标分类拿到行后的四方对账')
    assertReadsConverge(dir, 'merge 后目标分类 created')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 3) stale 后重记 */

test('R12-03) engram_review stale 后再 engram_record：重记不新开行、hits/outcome/基准更新、族文件不换、状态与召回证据一致', () => {
  const dir = familyFixture(seedStore(), 'stale-then-record')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const review = toolOf(tools, 'engram_review')
    const recall = toolOf(tools, 'engram_recall')
    const base = { intent: 'R12 stale 后重记', action: 'r12 stale record', context: ['DSH插件', '校验'], typeName: '开发', family: '校验', outcome: 'success' }
    const made = record.execute(base, AGENT)
    const id = String(made.id)
    assert.equal(made.action, 'added')
    const rowsBefore = readRows(dir).length
    const filesBefore = jsonlFiles(dir)
    const verifyRel = filesBefore.find((rel) => rel.includes('校验~'))
    const verifyHashBefore = familyFileHashes(dir)[verifyRel]

    const staled = review.execute({ action: 'stale', id, note: 'R12 待复核' }, AGENT)
    assert.equal(staled.action, 'stale')
    assert.equal(staled.lifecycle, 'stale')
    assert.ok(typeof rowOf(dir, id).stale_at === 'string' && rowOf(dir, id).stale_at !== '', 'stale 标记未落盘')
    assert.equal(Number(rowOf(dir, id).hits), 1, 'stale 改了 hits')
    assert.equal(Number(rowOf(dir, id).G), 0.8, 'stale 改了 G')
    assert.equal(rowOf(dir, id).family, '校验', 'stale 改了族')

    // 重记：仍是同一行，不新开；hits +1、outcome/GOutcome 按本次结果重算。
    const again = record.execute({ ...base, outcome: 'accepted' }, AGENT)
    assert.equal(again.action, 'updated', 'stale 后同做法重记应在原行走更新')
    assert.equal(String(again.id), id, 'stale 后重记开了一条新行')
    assert.equal(readRows(dir).length, rowsBefore, 'stale 后重记新增了行')
    assert.equal(Number(again.hits), 2, '重记未累加 hits')
    assert.equal(Number(again.G), 1, 'accepted 的基准回报应为 1')
    assert.equal(Number(rowOf(dir, id).GOutcome), 1, '重记未更新基准')
    assert.equal(rowOf(dir, id).outcome, 'accepted', '重记未更新 outcome')
    assert.equal(rowOf(dir, id).family, '校验', '重记改了族')
    assert.equal(diskCopiesOf(dir, id), 1, '重记后同一 id 在盘上有副本')
    assert.equal(jsonlFiles(dir).includes(verifyRel), true, '重记把族文件换成了新路径')
    assert.equal(familyFileHashes(dir)[verifyRel] === verifyHashBefore, false, '重记的内容变化没有落到原族文件')

    // 状态与召回证据必须同源：候选 lifecycle / 证据 stale 标记要跟落盘 lifecycleMetaOf 一致。
    const stored = rowOf(dir, id)
    const meta = lifecycleMetaOf(stored)
    const recalled = recall.execute({ intent: base.intent, limit: 8, detail: true, all: true }, AGENT)
    const candidate = (recalled.candidates || []).find((item) => (item.evidence || []).some((item2) => String(item2.id) === id))
    assert.ok(candidate !== undefined, 'stale 后重记的条召回不到')
    const evidence = candidate.evidence.find((item) => String(item.id) === id)
    assert.equal(String(candidate.lifecycle), String(meta.lifecycle), '召回候选 lifecycle 与落盘不一致')
    assert.equal(Boolean(evidence.stale), meta.lifecycle === 'stale', '召回证据 stale 标记与落盘不一致')
    if (meta.lifecycle === 'stale') {
      const due = review.execute({ action: 'due', limit: 50 }, AGENT)
      assert.equal(due.rows.some((item) => String(item.id) === id), true, 'stale 行未出现在 due 列表里')
    }

    // 复核通过：解除 stale，但不改 G/hits/outcome/族；之后重记继续复用同一行。
    const verified = review.execute({ action: 'verify', id, note: 'R12 复核通过' }, AGENT)
    assert.equal(verified.lifecycle, 'active')
    assert.equal(rowOf(dir, id).stale_at, null, 'verify 后 stale_at 未清')
    assert.equal(Number(rowOf(dir, id).G), 1, 'verify 改了 G')
    assert.equal(Number(rowOf(dir, id).hits), 2, 'verify 改了 hits')
    assert.equal(rowOf(dir, id).family, '校验', 'verify 改了族')
    const again2 = record.execute({ ...base, outcome: 'success' }, AGENT)
    assert.equal(again2.action, 'updated', '复核后重记仍应在原行走更新')
    assert.equal(String(again2.id), id, '复核后重记开了一条新行')
    assert.equal(readRows(dir).length, rowsBefore, '复核后重记新增了行')
    assert.equal(Number(again2.hits), 3, '复核后重记未累加 hits')
    assert.equal(Number(rowOf(dir, id).GOutcome), 0.8, '复核后重记未把基准改回 success 分数')
    assert.equal(diskCopiesOf(dir, id), 1, '复核后重记留下副本')
    assert.deepEqual(auditTriple(dir), [], 'stale→重记→复核→重记后的四方对账')
    assertNoShardSplit(dir, 'stale 后重记')
    assertReadsConverge(dir, 'stale 后重记')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 4) 迁移后记录过新经验再 dry-run */

test('R12-04) 迁移工具在「迁移后记录过新经验」再 dry-run：统计含新行、字节/mtime 零写盘、临时副本清理、两次输出一致', () => {
  const dir = familyFixture(seedStore(), 'migrate-record-dry')
  let tmpSandbox = ''
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const review = toolOf(tools, 'engram_review')
    const made = record.execute({ intent: 'R12 迁移后新记', action: 'r12 post migrate record', context: ['DSH插件', '验收'], typeName: '开发', family: '验收', outcome: 'success' }, AGENT)
    assert.equal(made.action, 'added')
    assert.equal(familyBucket(dir, 'ty_dev', '验收').count, 1, '迁移后新记录未落到新族')
    feedback.execute({ id: made.id, result: 'helped' }, AGENT)
    review.execute({ action: 'retire', id: made.id, note: 'R12 迁移后退休' }, AGENT)
    // 再写一个空分类与一次合并，确保 dry-run 面对的不只是「刚迁移完」的形态。
    const typeTool = toolOf(tools, 'engram_type')
    typeTool.execute({ action: 'create', name: '迁移后空柜' }, AGENT)
    typeTool.execute({ action: 'merge', names: ['办公'], newName: '研发' }, AGENT)
    const rows = readRows(dir)
    assert.equal(rows.length, 5, '迁移后写操作把行数写坏了')

    tmpSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-0270-r12-drybox-'))
    const childEnv = { ...process.env, TMPDIR: tmpSandbox, TEMP: tmpSandbox, TMP: tmpSandbox }
    const beforeSnapshot = snapshotTree(dir)
    const dry1 = runMigrate(dir, ['--dry-run'], { env: childEnv })
    assert.equal(dry1.status, 0, `dry-run 第一次退出码 ${dry1.status}：${dry1.stderr}`)
    assert.ok(dry1.stdout.includes(`经验 ${rows.length} 条`), `dry-run 统计行数不对（应 ${rows.length}）：${dry1.stdout.trim()}`)
    assert.ok(dry1.stdout.includes('验收'), `dry-run 族分布应包含迁移后记录的新族：${dry1.stdout.trim()}`)
    assert.ok(dry1.stdout.includes('dry-run') && dry1.stdout.includes('不写盘'), 'dry-run 应明确输出只统计不写盘')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), beforeSnapshot), [], '迁移后记录过新经验再 dry-run 写盘了（字节/mtime/目录有变化）')
    assert.deepEqual(fs.readdirSync(tmpSandbox), [], 'dry-run 留下了临时副本目录')
    assert.deepEqual(Object.keys(snapshotTree(dir)).filter((rel) => /\.(tmp|bak)$/i.test(rel)), [], 'dry-run 后留下临时/备份文件')

    const dry2 = runMigrate(dir, ['--dry-run'], { env: childEnv })
    assert.equal(dry2.status, 0, `dry-run 第二次退出码 ${dry2.status}：${dry2.stderr}`)
    assert.equal(dry2.stdout, dry1.stdout, '两次 dry-run 输出不一致（不幂等）')
    assert.deepEqual(fs.readdirSync(tmpSandbox), [], '第二次 dry-run 留下了临时副本目录')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), beforeSnapshot), [], 'dry-run 第二次写盘了')
    assert.deepEqual(readRows(dir).map((row) => String(row.id)).sort(), rows.map((row) => String(row.id)).sort(), 'dry-run 之后经验集合变了')
    assert.equal(manifestOf(dir).layout, LAYOUT, 'dry-run 之后布局退化')
    assert.deepEqual(auditTriple(dir), [], 'dry-run 之后原库的四方对账')
    assertReadsConverge(dir, '迁移后记录再 dry-run')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    if (tmpSandbox !== '') fs.rmSync(tmpSandbox, { recursive: true, force: true })
  }
})

/* ================================================================ 5) 删 manifest 后首次反馈 */

test('R12-05) 删 manifest 后 engram_feedback 首次落盘：回执 G_before/G_after 与落盘/召回同源，created/未分族/未涉及族文件不被重建写坏', () => {
  const dir = familyFixture(seedStore(), 'feedback-after-manifest-loss')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const recall = toolOf(tools, 'engram_recall')
    const typeTool = toolOf(tools, 'engram_type')

    // 造一条未分族行（没有动作标签）用于验证重建时 `未分族` 计数不丢。
    const unfiled = record.execute({ intent: 'R12 无动作标签的旧经验', action: 'r12 unfiled', context: ['DSH插件'], typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(unfiled.action, 'added')
    assert.equal(rowOf(dir, unfiled.id).family, undefined, '前置：无动作标签的行不应带 family')
    assert.equal(indexOf(dir, 'ty_dev').unfiled, 1, '前置：_index.unfiled 应为 1')
    assert.equal(indexOf(dir, OPS_TYPE_ID).created, true, '前置：空分类应带 created:true')
    const hashesBeforeDelete = familyFileHashes(dir)
    const unfiledRel = Object.keys(hashesBeforeDelete).find((rel) => rel.startsWith('ty_dev/未分族~'))
    assert.ok(unfiledRel !== undefined, '前置：未分族族文件应在')

    // 删 manifest：读路径自愈重建 manifest，然后 engram_feedback 写回。
    fs.rmSync(path.join(dir, 'manifest.json'))
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), false)
    const unfiledBefore = rowOf(dir, unfiled.id)
    const receipt = feedback.execute({ id: unfiled.id, result: 'helped' }, AGENT)
    assert.equal(receipt.action, 'feedback')
    assert.equal(Number(receipt.G_before), Number(unfiledBefore.G), '回执 G_before 与删除前落盘 G 不一致')
    assert.ok(Math.abs(Number(receipt.G_after) - replayFeedback(Number(unfiledBefore.GOutcome), [{ result: 'helped', eta: 0.35 }])) < 1e-9, '回执 G_after 与按基准重放的结果不一致')
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), true, '首次反馈后 manifest 没有重建')
    assert.equal(manifestOf(dir).layout, LAYOUT, '重建后的 manifest 布局不是 family')
    const stored = rowOf(dir, unfiled.id)
    assert.equal(Number(stored.G), Number(receipt.G_after), '首次反馈回执 G_after 与落盘不一致')
    assert.equal(Number(stored.GOutcome), Number(unfiledBefore.GOutcome), '首次反馈把历史基准重置了')
    assert.equal(String(stored.outcome), 'success', '首次反馈改了 outcome')
    assert.equal(Number(stored.hits), 1, '首次反馈改了 hits')
    assert.equal(stored.family, undefined, '首次反馈给未分族行硬塞了族')
    assert.equal(Number(stored.feedback.helped), 1, '首次反馈账本未落盘')
    assert.equal(indexOf(dir, 'ty_dev').unfiled, 1, '重建后未分族计数丢失')
    assert.equal(indexOf(dir, OPS_TYPE_ID).created, true, '重建后空分类 created 标记丢失')
    assert.equal(fs.existsSync(path.join(dir, 'library', 'ty_ops', '_index.json')), true, '重建后空分类目录被删')
    const hashesAfter = familyFileHashes(dir)
    for (const rel of Object.keys(hashesBeforeDelete)) {
      if (rel === unfiledRel) continue
      assert.equal(hashesAfter[rel], hashesBeforeDelete[rel], `没被反馈的族文件 ${rel} 被重建/首次写入改写了`)
    }
    assert.equal(hashesAfter[unfiledRel] === hashesBeforeDelete[unfiledRel], false, '反馈没有写进未分族族文件')
    const evidence = evidenceOf(recall, dir, 'R12 无动作标签的旧经验', unfiled.id)
    assert.ok(evidence !== undefined, '删 manifest 后首次反馈的经验召回不到')
    assert.equal(Number(evidence.G), Number(stored.G), '删 manifest 后首次反馈：召回证据 G 与落盘不一致')
    assert.equal(String(evidence.outcome), String(stored.outcome), '删 manifest 后首次反馈：召回证据 outcome 与落盘不一致')
    assert.deepEqual(auditTriple(dir), [], '删 manifest 后首次反馈的四方对账')

    // 第二次反馈：G_before 必须是上一次落盘的 G；只改受影响族的文件。
    const hashesAfterFirst = familyFileHashes(dir)
    const second = feedback.execute({ id: unfiled.id, result: 'hurt' }, AGENT)
    assert.equal(Number(second.G_before), Number(stored.G), '第二次反馈的 G_before 与上一次落盘不一致')
    assert.equal(Number(rowOf(dir, unfiled.id).G), Number(second.G_after), '第二次反馈回执与落盘不一致')
    const hashesAfterSecond = familyFileHashes(dir)
    for (const rel of Object.keys(hashesAfterFirst)) {
      if (rel === unfiledRel) continue
      assert.equal(hashesAfterSecond[rel], hashesAfterFirst[rel], `第二次反馈改写了未涉及的族文件 ${rel}`)
    }
    assert.equal(Number(indexOf(dir, OPS_TYPE_ID).total), 0, '删 manifest 后反馈改坏了空分类 total')
    assert.equal(Number(typeTool.execute({ action: 'list' }, AGENT).types.find((type) => type.name === '运维').count), 0, '删 manifest 后反馈改坏了空分类 list 计数')
    assert.deepEqual(auditTriple(dir), [], '第二次反馈后的四方对账')
    assertReadsConverge(dir, '删 manifest 后反馈')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }

  // 旧库行（GOutcome 与 outcome 基准不一致、无反馈日志）：删 manifest 后首次反馈同样要同源。
  const legacyDir = unnormalizedFamilyFixture(legacySeedStore(), 'legacy-feedback-after-manifest-loss')
  try {
    const tools = makeTools(legacyDir)
    const feedback = toolOf(tools, 'engram_feedback')
    const recall = toolOf(tools, 'engram_recall')
    const before = rowOf(legacyDir, 'ex_legacy')
    assert.equal(Number(before.G), 1, '前置：旧库行迁移后应保持原 G')
    assert.equal(Number(before.GOutcome), 1, '前置：旧库行的基准应是原 G')
    fs.rmSync(path.join(legacyDir, 'manifest.json'))
    const receipt = feedback.execute({ id: 'ex_legacy', result: 'hurt' }, AGENT)
    assert.equal(Number(receipt.G_before), 1, `旧库行删 manifest 后反馈 G_before=${receipt.G_before}，期望 1`)
    assert.ok(Math.abs(Number(receipt.G_after) - replayFeedback(1, [{ result: 'hurt', eta: 0.35 }])) < 1e-9, `旧库行删 manifest 后反馈 G_after=${receipt.G_after}`)
    const stored = rowOf(legacyDir, 'ex_legacy')
    assert.equal(Number(stored.G), Number(receipt.G_after), '旧库行删 manifest 后反馈：回执与落盘 G 不一致')
    assert.equal(Number(stored.GOutcome), 1, '旧库行删 manifest 后反馈把历史基准重置了')
    assert.equal(String(stored.outcome), 'success', '旧库行反馈改了 outcome')
    assert.equal(Number(stored.hits), 2, '旧库行反馈改了 hits')
    const evidence = evidenceOf(recall, legacyDir, '推送发布安装一条龙', 'ex_legacy')
    assert.ok(evidence !== undefined, '旧库行删 manifest 后反馈后召回不到')
    assert.equal(Number(evidence.G), Number(stored.G), '旧库行删 manifest 后反馈：召回证据 G 与落盘不一致')
    assert.deepEqual(auditTriple(legacyDir), [], '旧库行删 manifest 后首次反馈的四方对账')
  } finally {
    fs.rmSync(legacyDir, { recursive: true, force: true })
  }

  // 旧库行 + 超窗反馈事件：删 manifest 后首次反馈仍要按「折叠基准 + 保留事件」重放。
  const agedDir = unnormalizedFamilyFixture(agedLegacySeedStore(), 'aged-feedback-after-manifest-loss')
  try {
    const tools = makeTools(agedDir)
    const feedback = toolOf(tools, 'engram_feedback')
    const recall = toolOf(tools, 'engram_recall')
    const before = rowOf(agedDir, 'ex_aged_legacy')
    assert.ok(Math.abs(Number(before.G) - replayFeedback(0.8, [{ result: 'hurt', eta: 0.35 }, { result: 'helped', eta: 0.35 }])) < 1e-9, '前置：读时不应折叠超窗事件')
    fs.rmSync(path.join(agedDir, 'manifest.json'))
    const receipt = feedback.execute({ id: 'ex_aged_legacy', result: 'helped' }, AGENT)
    const foldedBase = replayFeedback(0.8, [{ result: 'hurt', eta: 0.35 }])
    const expectedAfterFold = replayFeedback(foldedBase, [{ result: 'helped', eta: 0.35 }, { result: 'helped', eta: 0.35 }])
    assert.equal(Number(receipt.G_before), Number(before.G), '旧库折叠行删 manifest 后反馈 G_before 与删前落盘 G 不一致')
    assert.ok(Math.abs(Number(receipt.G_after) - expectedAfterFold) < 1e-9, `旧库折叠行删 manifest 后反馈 G_after=${receipt.G_after}，按折叠基准应为 ${expectedAfterFold}`)
    const stored = rowOf(agedDir, 'ex_aged_legacy')
    assert.equal(Number(stored.G), Number(receipt.G_after), '旧库折叠行删 manifest 后反馈：回执 G_after 与落盘不一致')
    assert.ok(Math.abs(Number(stored.GOutcome) - foldedBase) < 1e-9, `折叠后的历史基准 GOutcome=${stored.GOutcome}，期望 ${foldedBase}`)
    assert.ok(typeof stored.lastDecayedAt === 'string' && stored.lastDecayedAt !== '', '发生折叠却没有 lastDecayedAt')
    assert.equal(stored.feedback_log.length, 2, '折叠后日志应保留 1 天前 + 今天两条')
    assert.equal(Number(stored.feedback.helped), 2, '旧库折叠行反馈 helped 计数不对')
    assert.equal(Number(stored.feedback.hurt), 1, '旧库折叠行反馈 hurt 计数不对')
    const evidence = evidenceOf(recall, agedDir, '补发标签推送', 'ex_aged_legacy')
    assert.ok(evidence !== undefined, '旧库折叠行删 manifest 后反馈后召回不到')
    assert.equal(Number(evidence.G), Number(stored.G), '旧库折叠行删 manifest 后反馈：召回证据 G 与落盘不一致')
    assert.deepEqual(auditTriple(agedDir), [], '旧库折叠行删 manifest 后首次反馈的四方对账')
  } finally {
    fs.rmSync(agedDir, { recursive: true, force: true })
  }
})
