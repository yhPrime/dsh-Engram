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
 * 0.27.0 P0 分族存储 · R11 黑盒（公开入口的新组合）
 *
 * 只走公开入口：engram_record / engram_feedback / engram_review / engram_type / engram_recall
 * + 迁移工具 CLI；断言落在磁盘事实（族文件集合、`_index.json`、manifest、字节/mtime）
 * 与工具回执上。
 *
 * 七组组合：
 *  1) engram_record 连续 10 次同 intent 不同 outcome：hits / G / 族文件 / 三方对账；
 *  2) engram_feedback 与 engram_review retire/revive/stale/verify 交替：G 不被时效字段改动、族文件不换；
 *  3) 旧库行（G 与 outcome 基准不一致、尚无信号反馈）首次 engram_feedback：回执与落盘/召回同源；
 *  4) 反馈衰减折叠后的基准：下一次读不得被 outcome 基准重置（回执与落盘同源）；
 *  5) engram_type assign 跨分类 + 同名族 + created 标记 + 命中/回报字段零改动；
 *  6) 迁移工具在「迁移后立即再 dry-run」的字节级零写盘与临时副本清理；
 *  7) 删 manifest 后 engram_type list 的类型名/计数恢复（rename + merge + 空分类）；
 *  8) engram_review retire 后再 engram_record 复活：显式 family / dimensions / artifacts 必须生效。
 *
 * 夹具说明：迁移后先 `writeStore(readStore())` 归一，把旧行缺的 GOutcome/GSource
 * 补齐。否则读路径归一会在后续写时给旧行加字段，让「只是重建 manifest」也改族文件内容——
 * 那是归一化的设计行为，不是缺陷。第 3/4 组故意保留「旧库行」的原始基准形态。
 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const SCHEMA = 3
const TS = '2026-11-18T00:00:00.000Z'
const DAY_MS = 86400000
const AGENT = { agent: { id: 'blackbox-0270-r11' } }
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

/** 老库行：outcome 与 G/GOutcome 基准不一致（真实 `C:\...\.exp` 里就有 12 条 GOutcome=1 的 success 行）。 */
function legacySeedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }],
    experiences: [
      { id: 'ex_legacy', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], hits: 2, ts: TS, lastSeenAt: TS, outcome: 'success', G: 1, GOutcome: 1 },
    ],
  }
}

/** 老库行 + 40 天前的 hurt、1 天前的 helped：下一次反馈会触发「超窗折叠」。 */
function agedFeedbackSeedStore() {
  const now = Date.now()
  const iso = (ms) => new Date(ms).toISOString()
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }],
    experiences: [
      {
        id: 'ex_aged', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'],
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
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r11-${label}-`))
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

/** 不归一的旧库夹具：保留「G 与 outcome 基准不一致 / 旧反馈日志」原样。 */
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
 * 零写盘判据用 mtimeNs：只重写同内容也能被抓到。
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

/* ================================================================ 1) 连续 10 次同 intent 不同 outcome */

test('R11-01) engram_record 连续 10 次同 intent 不同 outcome：hits 累加、正负分条、G 按基准收敛、族文件与四方对账稳定', () => {
  const dir = familyFixture(seedStore(), 'ten-records')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const base = { intent: 'R11 十次重记验收', action: 'r11 ten records', context: ['DSH插件', '校验'], typeName: '开发', family: '推送' }
    const outcomes = ['success', 'failed', 'accepted', 'partial', 'success', 'corrected', 'failed', 'success', 'aborted', 'success']
    const expectActions = ['added', 'added', 'updated', 'updated', 'updated', 'revived', 'updated', 'updated', 'revived', 'updated']
    const expectHits = [1, 1, 2, 3, 4, 2, 3, 5, 4, 6]
    const expectG = [0.8, -0.6, 1, 0.3, 0.8, -0.8, -0.6, 0.8, -1, 0.8]
    const ids = []
    let positiveId = ''
    let negativeId = ''
    for (const [index, outcome] of outcomes.entries()) {
      const receipt = record.execute({ ...base, outcome }, AGENT)
      assert.equal(receipt.action, expectActions[index], `第 ${index + 1} 次重记的 action 不对`)
      assert.equal(Number(receipt.hits), expectHits[index], `第 ${index + 1} 次重记的 hits 不对`)
      assert.ok(Math.abs(Number(receipt.G) - expectG[index]) < 1e-9, `第 ${index + 1} 次重记的 G=${receipt.G}，期望 ${expectG[index]}`)
      assert.equal(receipt.verdict, 'decided', `第 ${index + 1} 次重记应为已判定`)
      // 正回报落一条、负回报落另一条；同号重记必须复用旧条。
      if (index === 0) positiveId = String(receipt.id)
      if (index === 1) negativeId = String(receipt.id)
      if (index >= 2) {
        const expectedId = [0, 0, 0, 1, 1, 0, 1, 0][index - 2] === 0 ? positiveId : negativeId
        assert.equal(String(receipt.id), expectedId, `第 ${index + 1} 次重记没有复用同号旧条`)
      }
      ids.push(String(receipt.id))
      receiptMatchesDisk(dir, receipt, `第 ${index + 1} 次重记`)
      assert.equal(diskCopiesOf(dir, receipt.id), 1, `第 ${index + 1} 次重记后同一 id 在盘上有副本`)
      assert.deepEqual(auditTriple(dir), [], `第 ${index + 1} 次重记后的四方对账`)
      assert.deepEqual(familyMap(dir), { 'ty_dev/推送': Math.min(2 + index + 1, 4), 'ty_dev/校验': 1, 'ty_office/编写': 1 }, `第 ${index + 1} 次重记后的族分布不对`)
    }

    // 终态：正条 6 次、负条 4 次；负条被正条退休（历史保留）；同 id 只一份。
    const positive = rowOf(dir, positiveId)
    const negative = rowOf(dir, negativeId)
    assert.equal(Number(positive.hits), 6, '正条最终 hits 不对')
    assert.equal(Number(positive.G), 0.8, '正条最终 G 不对')
    assert.equal(Number(positive.GOutcome), 0.8, '正条 GOutcome 应等于 outcome 基准')
    assert.equal(positive.outcome, 'success', '正条 outcome 不对')
    assert.equal(positive.family, '推送', '正条族不对')
    assert.equal(positive.retired_at, undefined, '正条不应退休')
    assert.equal(Number(negative.hits), 4, '负条最终 hits 不对')
    assert.equal(Number(negative.G), -1, '负条最终 G 不对')
    assert.equal(negative.outcome, 'aborted', '负条 outcome 不对')
    assert.equal(negative.family, '推送', '负条族不对')
    assert.ok(typeof negative.retired_at === 'string' && negative.retired_at !== '', '负条应被最后一次成功记录退休')
    assert.equal(Number(positive.hits) + Number(negative.hits), outcomes.length, '同一做法的 hits 合计应等于记录次数（不能丢也不能多算）')
    assert.equal(new Set(ids).size, 2, '10 次重记不应产生两个以上的行')

    // 族文件：只新增这两条到「开发/推送」，其它族文件一个字节不动；行数与 manifest 对账。
    assert.deepEqual(familyMap(dir), { 'ty_dev/推送': 4, 'ty_dev/校验': 1, 'ty_office/编写': 1 }, '10 次重记后的族分布不对')
    assert.equal(jsonlFiles(dir).length, 3, '10 次重记后不应新增族文件')
    assert.equal(familyBucket(dir, 'ty_dev', '推送').count, 4, '「推送」族应含 2 条种子 + 正负两条')
    assert.equal(Number(manifestOf(dir).stats.visible), 5, '可见条数应为 4 条种子 + 1 条正条')
    assert.equal(hasOwn(indexOf(dir, 'ty_dev'), 'created'), false, '有行的开发分类不应带 created')
    assert.equal(indexOf(dir, OPS_TYPE_ID).created, true, '空分类 created 标记丢失')
    assert.deepEqual(auditTriple(dir), [], '10 次重记后的四方对账')
    assertNoShardSplit(dir, '10 次重记')
    assertReadsConverge(dir, '10 次重记')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 2) feedback 与 review 交替 */

test('R11-02) engram_feedback 与 engram_review retire/revive/stale/verify 交替：时效字段独立、G 与反馈账本不动、族文件不换', () => {
  const dir = familyFixture(seedStore(), 'feedback-review-alternate')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const review = toolOf(tools, 'engram_review')
    const made = record.execute({ intent: 'R11 反馈复核交替', action: 'r11 feedback review', context: ['DSH插件', '校验'], typeName: '开发', family: '推送', outcome: 'success' }, AGENT)
    const id = String(made.id)
    assert.equal(made.action, 'added')
    assert.equal(Number(made.G), 0.8, '前置：success 的基准回报应为 0.8')
    const filesBefore = jsonlFiles(dir)
    assert.equal(familyBucket(dir, 'ty_dev', '推送').count, 3, '前置：推送族应为 2 条种子 + 1 条新记录')

    // helped：G 0.8 → 0.87；hits 不动。
    const helped = feedback.execute({ id, result: 'helped' }, AGENT)
    assert.equal(helped.action, 'feedback')
    assert.ok(Math.abs(helped.G_after - 0.87) < 1e-9, `helped 后 G=${helped.G_after}，期望 0.87`)
    assert.deepEqual(jsonlFiles(dir), filesBefore, '反馈后族文件集合变了')
    assert.deepEqual(auditTriple(dir), [], 'helped 后的四方对账')

    // retire：只改时效字段；G/hits/outcome/反馈账本/族都必须原样。
    const retired = review.execute({ action: 'retire', id, note: 'R11 先停用' }, AGENT)
    assert.equal(retired.action, 'retire')
    assert.equal(retired.lifecycle, 'retired')
    assert.ok(typeof retired.retiredAt === 'string' && retired.retiredAt !== '', '退休回执应带 retiredAt')
    const retiredRow = rowOf(dir, id)
    assert.equal(retiredRow.retired_at, retired.retiredAt, '退休回执与落盘 retired_at 不一致')
    assert.equal(retiredRow.retired_reason, 'manual-review', '退休原因默认应为 manual-review（未显式给 reason）')
    assert.equal(Number(retiredRow.G), 0.87, 'retire 不得改 G')
    assert.equal(Number(retiredRow.GOutcome), 0.8, 'retire 不得改 GOutcome')
    assert.equal(Number(retiredRow.hits), 1, 'retire 不得改 hits')
    assert.equal(retiredRow.outcome, 'success', 'retire 不得改 outcome')
    assert.equal(Number(retiredRow.feedback.helped), 1, 'retire 不得改反馈账本')
    assert.equal(Number(retiredRow.feedback.hurt), 0, 'retire 不得改反馈账本')
    assert.equal(retiredRow.feedback.lastResult, 'helped', 'retire 不得改反馈账本')
    assert.equal(retiredRow.family, '推送', 'retire 不得改族')
    assert.deepEqual(auditTriple(dir), [], 'retire 后的四方对账')

    // 已退休：feedback 与 verify/stale 都要明确拒绝，且不写盘、不复活。
    assert.throws(() => feedback.execute({ id, result: 'helped' }, AGENT), /已退休/u, '对已退休经验反馈应明确拒绝')
    assert.throws(() => review.execute({ action: 'verify', id }, AGENT), /先 revive/u, '对已退休经验 verify 应要求先 revive')
    assert.throws(() => review.execute({ action: 'stale', id }, AGENT), /先 revive/u, '对已退休经验 stale 应要求先 revive')
    const stillRetired = rowOf(dir, id)
    assert.equal(stillRetired.retired_at, retired.retiredAt, '被拒绝的调用改动了退休状态')
    assert.equal(Number(stillRetired.G), 0.87, '被拒绝的调用改动了 G')
    assert.equal(diskCopiesOf(dir, id), 1, '被拒绝的调用留下了副本')

    // revive 必须带理由；复活后 G 仍是 0.87，反馈可继续。
    assert.throws(() => review.execute({ action: 'revive', id }, AGENT), /note/u, 'revive 缺理由应拒绝')
    const revived = review.execute({ action: 'revive', id, note: 'R11 恢复使用' }, AGENT)
    assert.equal(revived.lifecycle, 'active')
    assert.equal(revived.retiredAt, null, 'revive 回执的 retiredAt 应为 null')
    assert.ok(typeof revived.lastVerifiedAt === 'string' && revived.lastVerifiedAt !== '', 'revive 后应刷新 lastVerifiedAt')
    const revivedRow = rowOf(dir, id)
    assert.equal(revivedRow.retired_at, null, 'revive 后 retired_at 未清')
    assert.equal(revivedRow.retired_reason, null, 'revive 后 retired_reason 未清')
    assert.equal(Number(revivedRow.G), 0.87, 'revive 不得改 G')
    assert.equal(Number(revivedRow.hits), 1, 'revive 不得改 hits')

    // 再 hurt：G = replay(0.8, [helped, hurt])；反馈计数继续累加。
    const hurt = feedback.execute({ id, result: 'hurt' }, AGENT)
    const expected = replayFeedback(0.8, [{ result: 'helped', eta: 0.35 }, { result: 'hurt', eta: 0.35 }])
    assert.ok(Math.abs(hurt.G_after - expected) < 1e-9, `hurt 后 G=${hurt.G_after}，期望 ${expected}`)
    assert.equal(Number(hurt.feedback.helped), 1)
    assert.equal(Number(hurt.feedback.hurt), 1)
    assert.equal(hurt.outcome, 'success', '反馈不得改 outcome')
    assert.equal(Number(rowOf(dir, id).G), hurt.G_after, 'hurt 回执与落盘不一致')

    // retire/revive 交替 3 轮：时效字段来回、G/反馈账本/族/单副本稳定。
    for (let round = 0; round < 3; round += 1) {
      review.execute({ action: 'retire', id, note: `R11 停用 ${round}` }, AGENT)
      const retiredAgain = rowOf(dir, id)
      assert.equal(Number(retiredAgain.G), hurt.G_after, `第 ${round + 1} 轮 retire 改了 G`)
      assert.equal(Number(retiredAgain.hits), 1, `第 ${round + 1} 轮 retire 改了 hits`)
      assert.equal(retiredAgain.feedback.hurt, 1, `第 ${round + 1} 轮 retire 改了反馈账本`)
      assert.equal(retiredAgain.family, '推送', `第 ${round + 1} 轮 retire 改了族`)
      const back = review.execute({ action: 'revive', id, note: `R11 复活 ${round}` }, AGENT)
      assert.equal(back.lifecycle, 'active', `第 ${round + 1} 轮 revive 后不是 active`)
      assert.equal(Number(rowOf(dir, id).G), hurt.G_after, `第 ${round + 1} 轮 revive 改了 G`)
      assert.equal(diskCopiesOf(dir, id), 1, `第 ${round + 1} 轮交替后同一 id 有副本`)
      assert.deepEqual(auditTriple(dir), [], `第 ${round + 1} 轮交替后的四方对账`)
    }
    assert.deepEqual(jsonlFiles(dir), filesBefore, '交替后族文件集合变了')

    // stale → verify：解除待复核，且不动 G。
    const stale = review.execute({ action: 'stale', id, note: 'R11 待复核' }, AGENT)
    assert.equal(stale.lifecycle, 'stale')
    const verified = review.execute({ action: 'verify', id, note: 'R11 复核通过' }, AGENT)
    assert.equal(verified.lifecycle, 'active')
    assert.equal(verified.staleAt, null, 'verify 后 staleAt 应为 null')
    assert.equal(Number(rowOf(dir, id).G), hurt.G_after, 'verify 改了 G')

    // due 只列到期/待复核，且不含该条；复核历史必须完整。
    const due = review.execute({ action: 'due', limit: 50 }, AGENT)
    assert.equal(due.rows.some((item) => String(item.id) === id), false, '刚复核过的条不应出现在 due 里')
    const finalRow = rowOf(dir, id)
    const eventTypes = (finalRow.history || []).map((event) => event.type)
    for (const want of ['retired', 'revived', 'stale', 'verified']) assert.ok(eventTypes.includes(want), `复核历史缺 ${want} 事件：${JSON.stringify(eventTypes)}`)
    assert.equal(lifecycleMetaOf(finalRow).lifecycle, 'active')
    assertReadsConverge(dir, '反馈复核交替')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 3) 旧库行首次反馈 */

test('R11-03) 旧库行（G 与 outcome 基准不一致、无反馈日志）首次 engram_feedback：回执 G_after 必须等于落盘与召回证据的 G', () => {
  // 真实 .exp 里有 12 条 `outcome=success / GOutcome=1 / 无 feedback_log` 的行；
  // 迁移不会改 G，所以「首次反馈」是它们进入 0.27 后的必经路径。
  const dir = unnormalizedFamilyFixture(legacySeedStore(), 'legacy-first-feedback')
  try {
    const tools = makeTools(dir)
    const feedback = toolOf(tools, 'engram_feedback')
    const recall = toolOf(tools, 'engram_recall')
    const before = rowOf(dir, 'ex_legacy')
    assert.equal(Number(before.G), 1, '前置：旧库行迁移后应保持原 G')
    assert.equal(Number(before.GOutcome), 1, '前置：旧库行的基准应是原 G（不是 outcome 分数）')

    const receipt = feedback.execute({ id: 'ex_legacy', result: 'helped' }, AGENT)
    const problems = []
    if (Number(receipt.G_before) !== 1) problems.push(`回执 G_before=${receipt.G_before}，期望 1`)
    if (!(Math.abs(Number(receipt.G_after) - 0.87) < 1e-9 || Math.abs(Number(receipt.G_after) - 1) < 1e-9)) {
      problems.push(`回执 G_after=${receipt.G_after}，只可能是 0.87（按 outcome 基准）或 1（沿用原基准）`)
    }
    // 单一真相：回执写什么，落盘与召回就必须是什么。
    const after = rowOf(dir, 'ex_legacy')
    if (Number(after.G) !== Number(receipt.G_after)) problems.push(`回执 G_after=${receipt.G_after}，落盘 G=${after.G}`)
    if (receipt.changed === false && Number(after.G) !== Number(receipt.G_before)) {
      problems.push(`回执 changed=false（G 不变 ${receipt.G_before}），落盘却变成 ${after.G}`)
    }
    if (Number(after.hits) !== Number(before.hits)) problems.push(`反馈改了 hits：${before.hits} → ${after.hits}`)
    if (String(after.outcome) !== 'success') problems.push(`反馈改了 outcome：${after.outcome}`)
    if (Number(after.feedback.helped) !== 1) problems.push(`反馈计数 helped=${after.feedback.helped}，期望 1`)
    // 召回证据与落盘同源。
    const recalled = recall.execute({ intent: '推送发布安装一条龙', limit: 8, detail: true, all: true }, AGENT)
    const evidence = (recalled.candidates || []).flatMap((candidate) => candidate.evidence || []).find((item) => String(item.id) === 'ex_legacy')
    if (evidence === undefined) problems.push('反馈后召回找不到该经验')
    else if (Number(evidence.G) !== Number(after.G)) problems.push(`召回证据 G=${evidence.G}，落盘 G=${after.G}`)

    // 第二次反馈的 G_before 必须等于上一次落盘的 G（不能凭空跳变）。
    const persistedAfterFirst = rowOf(dir, 'ex_legacy').G
    const second = feedback.execute({ id: 'ex_legacy', result: 'helped' }, AGENT)
    if (Number(second.G_before) !== Number(persistedAfterFirst)) {
      problems.push(`第二次反馈 G_before=${second.G_before}，上一次落盘 G=${persistedAfterFirst}`)
    }
    if (Number(rowOf(dir, 'ex_legacy').G) !== Number(second.G_after)) {
      problems.push(`第二次反馈回执 G_after=${second.G_after}，落盘 G=${rowOf(dir, 'ex_legacy').G}`)
    }
    assert.deepEqual(problems, [], `旧库行首次反馈的回执/落盘/召回不是同一份事实：\n- ${problems.join('\n- ')}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 4) 衰减折叠基准 */

test('R11-04) 反馈衰减折叠出的基准必须活过下一次读：engram_feedback 回执 G_after = 落盘 G，GOutcome 保持折叠后的历史基准', () => {
  const dir = unnormalizedFamilyFixture(agedFeedbackSeedStore(), 'aged-feedback-fold')
  try {
    const tools = makeTools(dir)
    const feedback = toolOf(tools, 'engram_feedback')
    const before = rowOf(dir, 'ex_aged')
    // 读时 G = replay(0.8, [hurt, helped])，不折叠。
    assert.ok(Math.abs(Number(before.G) - replayFeedback(0.8, [{ result: 'hurt', eta: 0.35 }, { result: 'helped', eta: 0.35 }])) < 1e-9, '前置：读时不应折叠超窗事件')

    const receipt = feedback.execute({ id: 'ex_aged', result: 'helped' }, AGENT)
    const folded = replayFeedback(0.8, [{ result: 'hurt', eta: 0.35 }])
    const expectedAfterFold = replayFeedback(folded, [{ result: 'helped', eta: 0.35 }, { result: 'helped', eta: 0.35 }])
    const after = rowOf(dir, 'ex_aged')
    const problems = []
    if (Math.abs(Number(receipt.G_after) - expectedAfterFold) > 1e-9) problems.push(`回执 G_after=${receipt.G_after}，按折叠基准应为 ${expectedAfterFold}`)
    if (Number(after.G) !== Number(receipt.G_after)) problems.push(`回执 G_after=${receipt.G_after}，落盘 G=${after.G}`)
    if (!after.lastDecayedAt) problems.push('发生折叠却没有 lastDecayedAt')
    if (Math.abs(Number(after.GOutcome) - folded) > 1e-9) problems.push(`折叠后的历史基准 GOutcome=${after.GOutcome}，读一次后应仍为 ${folded}（被 outcome 分数 ${0.8} 覆盖）`)
    if (after.feedback_log.length !== 2) problems.push(`折叠后日志应保留 1 天前 + 今天两条，实际 ${after.feedback_log.length} 条`)
    assert.deepEqual(problems, [], `衰减折叠的基准没有活过读/写：\n- ${problems.join('\n- ')}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 5) assign 跨分类 */

test('R11-05) engram_type assign 跨分类：同名族合并、created 随 0 行、命中/回报字段与未涉及族文件零改动', () => {
  const dir = familyFixture(seedStore(), 'assign-cross-type')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    assert.deepEqual(typeDirNames(dir).sort(), ['ty_dev', OPS_TYPE_ID, 'ty_office'].sort(), '前置：三个分类目录')
    assert.deepEqual(familyMap(dir), { 'ty_dev/推送': 2, 'ty_dev/校验': 1, 'ty_office/编写': 1 }, '前置：族分布')
    assert.equal(indexOf(dir, OPS_TYPE_ID).created, true, '前置：显式空分类应带 created:true')
    const beforeRows = new Map(readRows(dir).map((row) => [String(row.id), { hits: row.hits, G: row.G, GOutcome: row.GOutcome, outcome: row.outcome, family: row.family, context: row.context }]))
    const hashesBefore = familyFileHashes(dir)
    const verifyRel = Object.keys(hashesBefore).find((rel) => rel.startsWith('ty_dev/校验~'))
    assert.ok(verifyRel !== undefined, '前置：ty_dev/校验 族文件应在')
    const devVerifyHash = hashesBefore[verifyRel]

    const s1 = typeTool.execute({ action: 'assign', id: 'ex_sibling', name: '办公' }, AGENT)
    assert.equal(s1.action, 'assign')
    assert.equal(s1.from, '开发')
    assert.equal(s1.to, '办公')
    assert.equal(s1.typeId, 'ty_office')
    assert.equal(s1.changed, true)
    assert.equal(rowOf(dir, 'ex_sibling').typeName, '办公')
    assert.equal(rowOf(dir, 'ex_sibling').family, '推送', 'assign 不得改族')
    // 同名族：两个分类下各有一份同名族文件，文件名（族键哈希）完全一致。
    const pushFiles = jsonlFiles(dir).filter((rel) => rel.includes('推送~'))
    assert.equal(pushFiles.length, 2, '同名族应各分类一份文件')
    assert.equal(path.basename(pushFiles[0]), path.basename(pushFiles[1]), '同名族的文件名不一致（族键哈希应相同）')
    assert.deepEqual(familyMap(dir), { 'ty_dev/推送': 1, 'ty_dev/校验': 1, 'ty_office/推送': 1, 'ty_office/编写': 1 }, 'assign 后的族分布不对')
    assert.equal(indexOf(dir, 'ty_office').total, 2, '办公分类 total 不对')
    assert.equal(indexOf(dir, 'ty_office').families.length, 2, '办公分类应有 2 个族')
    assert.equal(hasOwn(indexOf(dir, 'ty_office'), 'created'), false, '拿到行的办公分类仍带 created')
    assert.equal(indexOf(dir, 'ty_dev').total, 2, '开发分类 total 不对')
    // 未涉及的族文件一字节不动（写局部性）。
    assert.equal(familyFileHashes(dir)[verifyRel], devVerifyHash, 'assign 改写了未涉及的族文件')

    // 把开发清空 → created:true、无族文件；运维拿到行 → created 撤掉。
    typeTool.execute({ action: 'assign', id: 'ex_verify', name: '运维' }, AGENT)
    typeTool.execute({ action: 'assign', id: 'ex_push', name: '运维' }, AGENT)
    assert.deepEqual(typeDirNames(dir).sort(), ['ty_dev', OPS_TYPE_ID, 'ty_office'].sort(), '清空后分类目录不应消失（档案柜口径）')
    assert.equal(jsonlFiles(dir).some((rel) => rel.startsWith('ty_dev/')), false, '清空的开发分类仍剩族文件')
    const devIndex = indexOf(dir, 'ty_dev')
    assert.equal(devIndex.total, 0)
    assert.equal(devIndex.created, true, '清空后的分类应带 created:true')
    assert.deepEqual(devIndex.families, [], '清空后的分类族清单应为空')
    const opsIndex = indexOf(dir, OPS_TYPE_ID)
    assert.equal(opsIndex.total, 2)
    assert.equal(hasOwn(opsIndex, 'created'), false, '拿到行的空分类仍保留 created:true')
    assert.deepEqual(opsIndex.families.map((item) => `${item.family}:${item.count}`).sort(), ['推送:1', '校验:1'], '运维分类的族分布不对')

    // 再搬：办公/编写 → 运维；办公只剩推送族，随后把最后一条搬走 → 办公 created。
    typeTool.execute({ action: 'assign', id: 'ex_office', name: '运维' }, AGENT)
    assert.equal(indexOf(dir, 'ty_office').total, 1, '办公应只剩推送族一条')
    assert.deepEqual(indexOf(dir, OPS_TYPE_ID).families.map((item) => `${item.family}:${item.count}`).sort(), ['推送:1', '校验:1', '编写:1'], '运维应有三个族')
    typeTool.execute({ action: 'assign', id: 'ex_sibling', name: '开发' }, AGENT)
    const officeIndex = indexOf(dir, 'ty_office')
    assert.equal(officeIndex.total, 0, '办公应被清空')
    assert.equal(officeIndex.created, true, '清空的办公分类应带 created:true')
    assert.equal(jsonlFiles(dir).some((rel) => rel.startsWith('ty_office/')), false, '清空的办公分类仍剩族文件')
    const devAfter = indexOf(dir, 'ty_dev')
    assert.equal(devAfter.total, 1, '开发应重新拿到一条')
    assert.equal(hasOwn(devAfter, 'created'), false, '重新拿到行的开发分类仍带 created:true')

    // 所有被搬过的行：hits / G / GOutcome / outcome / family / context 必须零改动。
    for (const [id, snapshot] of beforeRows) {
      const row = rowOf(dir, id)
      assert.equal(Number(row.hits), Number(snapshot.hits), `${id} 的 hits 被 assign 改了`)
      assert.equal(Number(row.G), Number(snapshot.G), `${id} 的 G 被 assign 改了`)
      assert.equal(Number(row.GOutcome), Number(snapshot.GOutcome), `${id} 的 GOutcome 被 assign 改了`)
      assert.equal(String(row.outcome), String(snapshot.outcome), `${id} 的 outcome 被 assign 改了`)
      assert.equal(row.family, snapshot.family, `${id} 的族被 assign 改了`)
      assert.deepEqual(row.context, snapshot.context, `${id} 的 context 被 assign 改了`)
      assert.equal(diskCopiesOf(dir, id), 1, `${id} 在盘上有副本`)
    }
    // 列表计数与实地数据一致；分类名保持。
    const listing = typeTool.execute({ action: 'list' }, AGENT).types
    const byName = new Map(listing.map((type) => [type.name, Number(type.count)]))
    assert.equal(byName.get('开发'), 1)
    assert.equal(byName.get('运维'), 3)
    assert.equal(byName.get('办公'), 0)
    assert.deepEqual(familyMap(dir), { 'ty_dev/推送': 1, 'ty_ops/推送': 1, 'ty_ops/校验': 1, 'ty_ops/编写': 1 }, 'assign 终态的族分布不对')
    assert.deepEqual(auditTriple(dir), [], 'assign 终态的四方对账')
    assertNoShardSplit(dir, 'assign 跨分类')
    assertReadsConverge(dir, 'assign 跨分类')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 6) 迁移后立即 dry-run */

test('R11-06) 迁移工具在「迁移后立即再 dry-run」：字节/mtime 级零写盘、临时副本清理、两次输出一致', () => {
  const dir = tempDir('migrate-then-dry')
  let tmpSandbox = ''
  try {
    writeStore(dir, seedStore())
    const beforeMigrate = readStore(dir)
    const beforeRows = new Map(beforeMigrate.experiences.map((row) => [String(row.id), { ...row }]))
    const migrated = runMigrate(dir)
    assert.equal(migrated.status, 0, `迁移退出码 ${migrated.status}：${migrated.stderr}`)
    assert.ok(migrated.stdout.includes('一致性校验通过（0 差异）'), `迁移输出缺一致性结论：${migrated.stdout.trim()}`)
    const manifestAfterMigrate = manifestOf(dir)
    assert.equal(manifestAfterMigrate.layout, LAYOUT, '迁移后布局不是 family')
    assert.equal(Number(manifestAfterMigrate.schema), SCHEMA, '迁移后 schema 不是 3')
    assert.ok(fs.existsSync(libraryRoot(dir)), '迁移后没有 library/')
    const afterRows = new Map(readRows(dir).map((row) => [String(row.id), row]))
    assert.deepEqual([...afterRows.keys()].sort(), [...beforeRows.keys()].sort(), '迁移前后 id 集合不一致')
    for (const [id, before] of beforeRows) {
      const after = afterRows.get(id)
      const left = { ...before }
      const right = { ...after }
      delete left.family
      delete right.family
      assert.deepEqual(right, left, `迁移改了 ${id} 的除 family 外的字段`)
      assert.equal(Number(after.hits), Number(before.hits), `迁移改了 ${id} 的 hits`)
      assert.equal(Number(after.G), Number(before.G), `迁移改了 ${id} 的 G`)
    }

    // 迁移后立即 dry-run：快照（含 mtimeNs）必须零差异；子进程的临时目录指向本用例私有沙箱，
    // 既避免与并发用例互相干扰，也能证明 dry-run 的临时副本被清理。
    tmpSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-0270-r11-drybox-'))
    const childEnv = { ...process.env, TMPDIR: tmpSandbox, TEMP: tmpSandbox, TMP: tmpSandbox }
    const beforeSnapshot = snapshotTree(dir)
    const dry1 = runMigrate(dir, ['--dry-run'], { env: childEnv })
    assert.equal(dry1.status, 0, `dry-run 第一次退出码 ${dry1.status}：${dry1.stderr}`)
    assert.ok(dry1.stdout.includes(`经验 ${afterRows.size} 条`), `dry-run 统计行数不对（应 ${afterRows.size}）：${dry1.stdout.trim()}`)
    assert.ok(dry1.stdout.includes('族分布'), 'dry-run 应输出族分布')
    assert.ok(dry1.stdout.includes('dry-run') && dry1.stdout.includes('不写盘'), 'dry-run 应明确输出只统计不写盘')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), beforeSnapshot), [], '迁移后立即 dry-run 写盘了（字节/mtime/目录有变化）')
    assert.deepEqual(fs.readdirSync(tmpSandbox), [], 'dry-run 留下了临时副本目录')
    assert.deepEqual(Object.keys(snapshotTree(dir)).filter((rel) => /\.(tmp|bak)$/i.test(rel)), [], 'dry-run 后留下临时/备份文件')

    // 第二次 dry-run：输出完全一致、仍然零写盘、原库仍可读。
    const dry2 = runMigrate(dir, ['--dry-run'], { env: childEnv })
    assert.equal(dry2.status, 0, `dry-run 第二次退出码 ${dry2.status}：${dry2.stderr}`)
    assert.equal(dry2.stdout, dry1.stdout, '两次 dry-run 输出不一致（不幂等）')
    assert.deepEqual(fs.readdirSync(tmpSandbox), [], '第二次 dry-run 留下了临时副本目录')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), beforeSnapshot), [], 'dry-run 第二次写盘了')
    assert.deepEqual(readRows(dir).map((row) => String(row.id)).sort(), [...beforeRows.keys()].sort(), 'dry-run 之后经验集合变了')
    assert.equal(manifestOf(dir).layout, LAYOUT, 'dry-run 之后布局退化')
    assert.deepEqual(auditTriple(dir), [], 'dry-run 之后原库的四方对账')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    if (tmpSandbox !== '') fs.rmSync(tmpSandbox, { recursive: true, force: true })
  }
})

/* ================================================================ 7) 删 manifest 后 list 类型名 */

test('R11-07) 删 manifest 后 engram_type list：rename/merge/空分类的类型名与计数恢复、族文件零改写、二次删除幂等', () => {
  const dir = familyFixture(seedStore(), 'list-after-manifest')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')
    const created = typeTool.execute({ action: 'create', name: '空柜' }, AGENT)
    const emptyTypeId = String(created.typeId)
    const renamed = typeTool.execute({ action: 'rename', name: '开发', newName: '研发' }, AGENT)
    assert.equal(renamed.action, 'rename')
    const merged = typeTool.execute({ action: 'merge', names: ['办公'], newName: '研发' }, AGENT)
    assert.equal(merged.action, 'merge')
    assert.equal(merged.moved, 1, '合并应搬动办公的 1 条')
    record.execute({ intent: 'R11 删 manifest 后列表', action: 'r11 type list', context: ['DSH插件', '校验'], typeName: '研发', family: '归档', outcome: 'success' }, AGENT)
    assert.equal(indexOf(dir, emptyTypeId).created, true, '前置：空分类应带 created:true')

    const listBefore = typeTool.execute({ action: 'list' }, AGENT).types.map((type) => ({ id: String(type.id), name: type.name, count: Number(type.count), system: type.system === true }))
    const namesBefore = typeTool.execute({ action: 'list' }, AGENT).types.map((type) => type.name).sort()
    assert.deepEqual(namesBefore, ['研发', '空柜', '未分类', '运维'].sort(), '前置：分类名集合不对')
    assert.equal(listBefore.some((type) => type.name === '研发' && type.count === 5), true, '前置：研发分类应含 3 条原开发 + 1 条办公 + 1 条新记录')
    const typeMetaBefore = new Map(typeDirNames(dir).map((typeDir) => [typeDir, typeMetaOf(dir, typeDir).name]))
    const hashesBefore = familyFileHashes(dir)
    const rowsBefore = readRows(dir).map((row) => ({ id: String(row.id), typeName: row.typeName, typeId: String(row.typeId), family: row.family === undefined ? null : row.family, hits: row.hits, G: row.G, outcome: row.outcome })).sort((left, right) => left.id.localeCompare(right.id))
    const bucketsBefore = manifestOf(dir).buckets.map((bucket) => `${bucket.typeId}/${bucket.family}/${path.basename(bucket.file)}:${bucket.count}:${bucket.bytes}:${bucket.hash}`).sort()

    fs.rmSync(path.join(dir, 'manifest.json'))
    const listAfter = typeTool.execute({ action: 'list' }, AGENT).types.map((type) => ({ id: String(type.id), name: type.name, count: Number(type.count), system: type.system === true }))
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), true, '删 manifest 后 list 没有重建 manifest')
    assert.deepEqual(listAfter, listBefore, '删 manifest 重建后 engram_type list 的 id/名称/计数/系统标记与删除前不一致')
    const namesAfter = listAfter.map((type) => type.name).sort()
    assert.deepEqual(namesAfter, namesBefore, '类型名没有恢复')
    for (const [typeDir, name] of typeMetaBefore) {
      assert.equal(typeMetaOf(dir, typeDir).name, name, `${typeDir}/_type.json 名字变了`)
    }
    assert.equal(indexOf(dir, emptyTypeId).created, true, '重建后空分类 created 丢失')
    assert.equal(indexOf(dir, emptyTypeId).total, 0, '空分类 total 应为 0')
    assert.deepEqual(familyFileHashes(dir), hashesBefore, '重建 manifest 改写了族文件内容')
    assert.deepEqual(readRows(dir).map((row) => ({ id: String(row.id), typeName: row.typeName, typeId: String(row.typeId), family: row.family === undefined ? null : row.family, hits: row.hits, G: row.G, outcome: row.outcome })).sort((left, right) => left.id.localeCompare(right.id)), rowsBefore, '重建后行的归属/回报字段变了')
    assert.deepEqual(manifestOf(dir).buckets.map((bucket) => `${bucket.typeId}/${bucket.family}/${path.basename(bucket.file)}:${bucket.count}:${bucket.bytes}:${bucket.hash}`).sort(), bucketsBefore, '重建后 manifest.buckets 与删除前不一致')
    assert.deepEqual(auditTriple(dir), [], '删 manifest 重建后的四方对账')
    assert.equal(rowsBefore.some((row) => row.typeName === '开发' || row.typeName === '办公'), false, '重建后仍有行挂着已合并/改名的旧分类名')

    // 再删一次：list 仍一致，且不写族文件。
    fs.rmSync(path.join(dir, 'manifest.json'))
    const listAgain = typeTool.execute({ action: 'list' }, AGENT).types.map((type) => ({ id: String(type.id), name: type.name, count: Number(type.count), system: type.system === true }))
    assert.deepEqual(listAgain, listBefore, '第二次删 manifest 后 list 与第一次不一致')
    assert.deepEqual(familyFileHashes(dir), hashesBefore, '第二次重建改写了族文件')
    assert.deepEqual(auditTriple(dir), [], '第二次重建后的四方对账')
    assertReadsConverge(dir, '删 manifest 重建')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 8) 复活分支的字段应用 */

test('R11-08) engram_review retire 后 engram_record 同做法复活：显式 family / dimensions / artifacts 必须生效（重记语义）', () => {
  const dir = familyFixture(seedStore(), 'revive-field-apply')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const review = toolOf(tools, 'engram_review')
    const base = { intent: 'R11 复活字段验收', action: 'r11 revive fields', context: ['DSH插件', '校验'], typeName: '开发', outcome: 'success' }
    const made = record.execute({ ...base, family: '推送', dimensions: ['旧维度'], artifacts: ['old.md'] }, AGENT)
    const id = String(made.id)
    assert.equal(made.action, 'added')
    const created = rowOf(dir, id)
    assert.equal(created.family, '推送', '前置：首次记录应落「推送」族')
    assert.deepEqual(created.dimensions, ['旧维度'], '前置：首次记录应保存 dimensions')
    assert.deepEqual(created.artifacts, ['old.md'], '前置：首次记录应保存 artifacts')
    assert.equal(familyBucket(dir, 'ty_dev', '推送').count, 3, '前置：推送族应为 2 条种子 + 1 条')

    // 人工退休，再用同做法重记（engram_record 的复活路径），显式给新的族/维度/产物。
    review.execute({ action: 'retire', id, note: 'R11 先停用' }, AGENT)
    const revived = record.execute({ ...base, family: '归档', dimensions: ['新维度'], artifacts: ['new.md'] }, AGENT)
    assert.equal(revived.action, 'revived', '同一做法同号重记应走复活路径')
    assert.equal(String(revived.id), id, '复活应复用原 id')

    // 重记语义（R4 已修 duplicate 分支）：显式 family 与可写字段必须在复活分支同样生效。
    const row = rowOf(dir, id)
    const problems = []
    if (row.family !== '归档') problems.push(`显式 family=归档 未生效：落盘 family=${row.family}（行仍留在旧族文件里）`)
    if (JSON.stringify(row.dimensions) !== JSON.stringify(['新维度'])) problems.push(`dimensions 未生效：落盘 ${JSON.stringify(row.dimensions)}，期望 ["新维度"]（旧值 ["旧维度"]）`)
    if (JSON.stringify(row.artifacts) !== JSON.stringify(['new.md'])) problems.push(`artifacts 未生效：落盘 ${JSON.stringify(row.artifacts)}，期望 ["new.md"]（旧值 ["old.md"]）`)
    if (familyBucket(dir, 'ty_dev', '推送') !== undefined && familyBucket(dir, 'ty_dev', '推送').count !== 2) problems.push(`旧族「推送」应只剩 2 条种子，实际 ${familyBucket(dir, 'ty_dev', '推送').count}`)
    if (familyBucket(dir, 'ty_dev', '归档') === undefined) problems.push('新族「归档」没有在 manifest 里登记')
    else if (Number(familyBucket(dir, 'ty_dev', '归档').count) !== 1) problems.push(`新族「归档」行数应为 1，实际 ${familyBucket(dir, 'ty_dev', '归档').count}`)
    assert.deepEqual(problems, [], `复活分支漏应用重记字段：\n- ${problems.join('\n- ')}`)
    assert.equal(diskCopiesOf(dir, id), 1, '复活后同一 id 在盘上有副本')
    assert.deepEqual(auditTriple(dir), [], '复活后的四方对账')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
