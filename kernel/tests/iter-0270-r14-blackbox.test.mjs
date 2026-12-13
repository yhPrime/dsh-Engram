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
 * 0.27.0 P0 分族存储 · R14 黑盒（公开入口新组合）
 *
 * 只走公开入口：engram_record / engram_feedback / engram_type / engram_recall
 * + 迁移工具 CLI。断言落在磁盘事实（族文件集合、`_index.json`、`_type.json`、
 * manifest、字节/mtime、回执）上。所有数据目录都在 os.tmpdir()，用例结束即删。
 *
 * 本轮五组组合（与 R1~R13 已打过的组合不重复）：
 *  1) engram_record 对同一条经验连续改族 8 次，中途把族搬空再重新落回同一族：
 *     族文件「删掉→同名重建」、hits 逐次 +1、G/GOutcome 纹丝不动、每次只有一份副本；
 *  2) engram_feedback 与 engram_record（改族、不改 outcome）交替：G 始终等于
 *     「GOutcome + feedback_log 重放」，账本计数与事件数一致，族归属随 record 迁移而
 *     feedback 不搬族；
 *  3) engram_type assign 后 source/target 的 created 标记：搬空源分类必须带 created:true，
 *     拿到行的目标必须撤掉 created；同一行再搬回、再搬走仍按此规则，删 manifest 后保持；
 *  4) 迁移前在旧布局（buckets）上连续 3 次 dry-run（原库零写盘、不建 library/、
 *     不落临时副本、三次输出一致），再真正迁移；迁移后连续 3 次 dry-run 同样零写盘、
 *     三次输出一致；
 *  5) 删 manifest 后**直接** engram_recall（不先跑 engram_type list）：命中证据逐条对应磁盘
 *     族文件与 typeName、同名族仍分归各分类、重族行与未分族行的归属不变、空分类
 *     created 不丢；第二次删 manifest 再召回仍一致，且 manifest 已就绪时召回是只读。
 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const SCHEMA = 3
const TS = '2026-11-18T00:00:00.000Z'
const AGENT = { agent: { id: 'blackbox-0270-r14' } }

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

/** 两个分类里都有同名族「推送」，用于删 manifest 后召回的同名族归属检查。 */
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
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r14-${label}-`))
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
      const declared = String(entry.file || '').replace(/\\/g, '/')
      if (declared.includes('/') && !declared.startsWith(`${'library'}/${typeDir}/`)) problems.push(`${rel} _index.file 未锚定本分类目录：${declared}`)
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

/** 行的「磁盘族归属」：id → 族文件相对路径。 */
function familyAttribution(dir) {
  const map = new Map()
  for (const rel of jsonlFiles(dir)) for (const row of rowsOf(path.join(libraryRoot(dir), rel))) map.set(String(row.id), rel)
  return map
}

function ledgerOf(row) {
  const feedback = row.feedback !== null && typeof row.feedback === 'object' ? row.feedback : {}
  return { helped: Number(feedback.helped) || 0, hurt: Number(feedback.hurt) || 0, neutral: Number(feedback.neutral) || 0, lastResult: feedback.lastResult }
}

/* ================================================================ 1) 连续改族 8 次（含搬空重族） */

test('R14-01) engram_record 连续改族 8 次含搬空重族：族文件删掉后同名重建、hits 逐次 +1、G/GOutcome 不变、每步只有一份副本', () => {
  const dir = familyFixture(seedStore(), 'family-cycle8')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const base = { intent: 'R14 连续改族', action: 'r14 family cycle', context: ['DSH插件', '校验'], typeName: '开发', outcome: 'success' }
    const made = record.execute({ ...base, family: '推送' }, AGENT)
    assert.equal(made.action, 'added')
    assert.equal(Number(made.G), 0.8, '前置：success 基准回报应为 0.8')
    const id = String(made.id)
    assert.deepEqual(familyMap(dir), { 'ty_dev/推送': 3, 'ty_dev/校验': 1, 'ty_office/编写': 1 }, '前置：新行应落在推送族')
    assert.deepEqual(auditTriple(dir), [], '前置记录后的四方对账')
    assert.equal(hasOwn(rowOf(dir, id), 'feedback_log'), false, '前置：从未反馈的行不应带 feedback_log')

    // 族名 → 该族文件的 basename（首次出现时记录；搬空后 manifest 不再登记）。
    const basenameByFamily = new Map([['推送', path.basename(familyBucket(dir, 'ty_dev', '推送').file)]])
    const counts = { 'ty_dev/推送': 3, 'ty_dev/校验': 1, 'ty_office/编写': 1 }

    // 8 次改族：中途 3 次把「归档」搬空再落回，1 次把「验收」搬空，1 次把「发布」搬空。
    const moves = ['归档', '  验收  ', '归档', '发布', '归档', '校验', '归档', '推送']
    moves.forEach((rawFamily, index) => {
      const family = rawFamily.trim()
      const previousFamily = index === 0 ? '推送' : moves[index - 1].trim()
      const step = index + 1
      const receipt = record.execute({ ...base, family: rawFamily }, AGENT)
      assert.equal(receipt.action, 'updated', `第 ${step} 次改族应就地更新，实际 ${receipt.action}`)
      assert.equal(String(receipt.id), id, `第 ${step} 次改族不应新开 id`)
      assert.equal(Number(receipt.hits), step + 1, `第 ${step} 次改族 hits 应为 ${step + 1}`)
      assert.equal(Number(receipt.G), 0.8, `第 ${step} 次改族后回执 G 变了`)
      const row = rowOf(dir, id)
      assert.equal(String(row.family), family, `第 ${step} 次改族的显式 family 未生效（含 trim）`)
      assert.equal(Number(row.hits), step + 1, `第 ${step} 次改族磁盘 hits 不对`)
      assert.equal(Number(row.G), 0.8, `第 ${step} 次改族磁盘 G 变了（改族不应动回报）`)
      assert.equal(Number(row.GOutcome), 0.8, `第 ${step} 次改族磁盘 GOutcome 变了`)
      assert.equal(row.GSource, 'outcome', `第 ${step} 次改族 GSource 变了`)
      assert.equal(hasOwn(row, 'feedback_log'), false, `第 ${step} 次改族凭空写了 feedback_log`)

      // 族计数：旧族减 1（空则登记消失），新族加 1；本行始终只有一份磁盘副本。
      counts[`ty_dev/${previousFamily}`] -= 1
      if (counts[`ty_dev/${previousFamily}`] === 0) delete counts[`ty_dev/${previousFamily}`]
      counts[`ty_dev/${family}`] = (counts[`ty_dev/${family}`] || 0) + 1
      assert.deepEqual(familyMap(dir), counts, `第 ${step} 次改族后的 manifest 族分布不对`)
      assert.equal(familyBucket(dir, 'ty_dev', family).count, counts[`ty_dev/${family}`], `第 ${step} 次改族后新族计数不对`)
      assert.equal(diskCopiesOf(dir, id), 1, `第 ${step} 次改族后同一 id 在盘上有副本`)

      // 族文件名（族键哈希）稳定：搬空后重建必须是同一个 basename；搬空后文件必须消失。
      if (!basenameByFamily.has(family)) {
        const bucket = familyBucket(dir, 'ty_dev', family)
        assert.ok(bucket !== undefined, `第 ${step} 次改族后新族未登记`)
        basenameByFamily.set(family, path.basename(String(bucket.file)))
        assert.equal(String(bucket.file).startsWith('library/ty_dev/'), true, `第 ${step} 次改族的新族文件不在 ty_dev 目录`)
      }
      assert.equal(path.basename(String(familyBucket(dir, 'ty_dev', family).file)), basenameByFamily.get(family), `第 ${step} 次重建族「${family}」的文件名（族键哈希）变了`)
      if (counts[`ty_dev/${previousFamily}`] === undefined) {
        assert.equal(jsonlFiles(dir).some((rel) => rel.startsWith(`ty_dev/${basenameByFamily.get(previousFamily)}`)), false, `第 ${step} 次搬空的族「${previousFamily}」文件仍残留`)
      } else {
        assert.equal(jsonlFiles(dir).some((rel) => rel.startsWith(`ty_dev/${basenameByFamily.get(previousFamily)}`)), true, `第 ${step} 次旧族「${previousFamily}」文件不应消失`)
      }
      assert.equal(indexOf(dir, 'ty_dev').total, 4, `第 ${step} 次改族后开发分类 total 应恒为 4`)
      assert.equal(indexOf(dir, 'ty_dev').unfiled, 0, `第 ${step} 次改族不应产生未分族行`)
      assert.deepEqual(auditTriple(dir), [], `第 ${step} 次改族后的四方对账`)
    })

    // 终态：hits = 1 + 8，回到推送族（2 条种子 + 本行），被搬空的族文件全部不残留。
    const finalRow = rowOf(dir, id)
    assert.equal(Number(finalRow.hits), 9, '8 次改族后 hits 应为 9')
    assert.equal(String(finalRow.family), '推送', '终态族键不对')
    assert.equal(Number(finalRow.G), 0.8, '终态 G 变了')
    assert.equal(Number(finalRow.GOutcome), 0.8, '终态 GOutcome 变了')
    assert.deepEqual(familyMap(dir), { 'ty_dev/推送': 3, 'ty_dev/校验': 1, 'ty_office/编写': 1 }, '终态 manifest 族分布不对')
    assert.deepEqual(jsonlFiles(dir), [
      'ty_dev/推送~a71772f6.jsonl',
      'ty_dev/校验~20feecea.jsonl',
      'ty_office/编写~637b71a9.jsonl',
    ], '终态族文件集合与改族历史不符')
    assert.equal(Number(manifestOf(dir).stats.visible), 5, '终态 manifest.stats.visible 不对')
    assert.deepEqual(auditTriple(dir), [], '终态的四方对账')
    assertNoShardSplit(dir, '连续改族 8 次')
    assertReadsConverge(dir, '连续改族 8 次')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 2) feedback 与 record 交替 */

test('R14-02) engram_feedback 与 engram_record（只改族不换 outcome）交替：G 恒等于 GOutcome+日志重放，账本与事件数一致，族随 record 迁移而 feedback 不搬族', () => {
  const dir = familyFixture(seedStore(), 'feedback-record-alternate')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const recall = toolOf(tools, 'engram_recall')
    const base = { intent: 'R14 反馈改族交替', action: 'r14 feedback record alternate', context: ['DSH插件', '校验'], typeName: '开发' }
    const made = record.execute({ ...base, family: '校验', outcome: 'success' }, AGENT)
    assert.equal(made.action, 'added')
    const id = String(made.id)
    assert.equal(Number(made.G), 0.8, '前置：success 基准回报应为 0.8')
    assert.deepEqual(auditTriple(dir), [], '前置记录后的四方对账')

    const events = []
    let expectedFamily = '校验'
    let expectedHits = 1
    const applyFeedback = (result) => {
      const beforeG = Number(rowOf(dir, id).G)
      const receipt = feedback.execute({ id, result }, AGENT)
      events.push({ result, eta: 0.35 })
      const row = rowOf(dir, id)
      assert.equal(Number(receipt.G_before), beforeG, `反馈 ${result} 的 G_before 与调用前落盘不一致`)
      assert.equal(String(row.family), expectedFamily, `反馈 ${result} 不应搬族（期望 ${expectedFamily}）`)
      assert.equal(Number(row.hits), expectedHits, `反馈 ${result} 不应改 hits`)
      assert.equal(String(row.outcome), 'success', `反馈 ${result} 不应改 outcome`)
      assert.equal(receipt.changed, result !== 'neutral', `反馈 ${result} 的 changed 标记不对（neutral 不改变 G）`)
      const expected = replayFeedback(0.8, events)
      assert.ok(Math.abs(Number(receipt.G_after) - expected) < 1e-9, `反馈 ${result} 后回执 G=${receipt.G_after}，期望 ${expected}`)
      assert.ok(Math.abs(Number(row.G) - expected) < 1e-9, `反馈 ${result} 后磁盘 G=${row.G}，期望 ${expected}`)
      assert.ok(Math.abs(Number(row.GOutcome) - 0.8) < 1e-9, `反馈 ${result} 不应改基准 GOutcome`)
      assert.equal(row.GSource, 'feedback', `反馈 ${result} 后 GSource 应为 feedback`)
      assert.equal(Array.isArray(row.feedback_log) ? row.feedback_log.length : 0, events.length, `反馈 ${result} 后 feedback_log 条数不对`)
      const ledger = ledgerOf(row)
      const expectedLedger = { helped: 0, hurt: 0, neutral: 0 }
      for (const event of events) expectedLedger[event.result] += 1
      assert.deepEqual({ helped: ledger.helped, hurt: ledger.hurt, neutral: ledger.neutral }, expectedLedger, `反馈 ${result} 后账本计数与事件数不一致`)
      assert.equal(ledger.lastResult, result, `反馈 ${result} 后 lastResult 不对`)
      assert.deepEqual(auditTriple(dir), [], `反馈 ${result} 后的四方对账`)
      return receipt
    }
    const applyRecord = (family, label) => {
      const receipt = record.execute({ ...base, family }, AGENT)
      expectedHits += 1
      expectedFamily = family
      const row = rowOf(dir, id)
      assert.equal(receipt.action, 'updated', `${label} 应就地更新，实际 ${receipt.action}`)
      assert.equal(Number(receipt.hits), expectedHits, `${label} 回执 hits 不对`)
      assert.equal(Number(receipt.G), replayFeedback(0.8, events), `${label} 回执 G 与日志重放不一致`)
      assert.equal(String(row.family), family, `${label} 的显式 family 未生效`)
      assert.equal(String(row.outcome), 'success', `${label}（未带 outcome）不应改 outcome`)
      assert.equal(row.verdict, 'decided', `${label}（未带 outcome）把已判定的行改回了 pending`)
      assert.ok(Math.abs(Number(row.G) - replayFeedback(0.8, events)) < 1e-9, `${label} 后磁盘 G 与日志重放不一致`)
      assert.ok(Math.abs(Number(row.GOutcome) - 0.8) < 1e-9, `${label} 不应改基准 GOutcome`)
      assert.equal(row.GSource, events.length > 0 ? 'feedback' : 'outcome', `${label} 后 GSource 不对`)
      assert.equal(Array.isArray(row.feedback_log) ? row.feedback_log.length : 0, events.length, `${label} 把反馈日志写坏了`)
      assert.equal(diskCopiesOf(dir, id), 1, `${label} 后同一 id 在盘上有副本`)
      assert.deepEqual(auditTriple(dir), [], `${label} 后的四方对账`)
      return receipt
    }

    applyFeedback('helped')
    applyRecord('归档', '反馈后改族到归档')
    applyFeedback('hurt')
    applyRecord('推送', 'feedback 后再改族到推送')
    applyFeedback('neutral')
    applyRecord('校验', 'neutral 后再改族回校验')
    applyFeedback('helped')
    applyRecord('归档', '再次改族到归档')

    // 终态：G = 0.8 + 4 条事件重放；账本 2 helped / 1 hurt / 1 neutral；族=归档，hits=5。
    const finalRow = rowOf(dir, id)
    assert.ok(Math.abs(Number(finalRow.G) - replayFeedback(0.8, events)) < 1e-9, `终态 G=${finalRow.G} 与日志重放不一致`)
    assert.ok(Math.abs(Number(finalRow.GOutcome) - 0.8) < 1e-9, '终态 GOutcome 应仍为 0.8')
    assert.deepEqual(
      { helped: ledgerOf(finalRow).helped, hurt: ledgerOf(finalRow).hurt, neutral: ledgerOf(finalRow).neutral },
      { helped: 2, hurt: 1, neutral: 1 },
      '终态账本计数不对',
    )
    assert.equal(finalRow.feedback_log.length, 4, '终态 feedback_log 条数不对')
    assert.equal(Number(finalRow.hits), 5, '终态 hits 不对')
    assert.equal(String(finalRow.family), '归档', '终态族键不对')
    assert.deepEqual(familyMap(dir), { 'ty_dev/归档': 1, 'ty_dev/推送': 2, 'ty_dev/校验': 1, 'ty_office/编写': 1 }, '终态 manifest 族分布不对')
    assert.deepEqual(jsonlFiles(dir).sort(), [
      'ty_dev/归档~ddfde75b.jsonl',
      'ty_dev/推送~a71772f6.jsonl',
      'ty_dev/校验~20feecea.jsonl',
      'ty_office/编写~637b71a9.jsonl',
    ], '终态族文件集合不对')
    assert.deepEqual(auditTriple(dir), [], '终态的四方对账')
    // 交替之后的召回：证据仍指向同一行、G 为终态 G、族归属就是归档族文件。
    const recalled = recall.execute({ intent: base.intent, limit: 8, detail: true, all: true }, AGENT)
    const evidence = (recalled.candidates || []).flatMap((candidate) => candidate.evidence || []).find((item) => String(item.id) === id)
    assert.ok(evidence !== undefined, '交替后召回不到这条经验')
    assert.ok(Math.abs(Number(evidence.G) - Number(finalRow.G)) < 1e-9, `召回证据 G=${evidence.G} 与终态 G=${finalRow.G} 不一致`)
    assert.equal(String(evidence.typeName), '开发', '召回证据 typeName 与磁盘不一致')
    assert.equal(familyAttribution(dir).get(id), 'ty_dev/归档~ddfde75b.jsonl', '召回证据的行不在终态归档族文件里')
    assertNoShardSplit(dir, 'feedback 与 record 交替')
    assertReadsConverge(dir, 'feedback 与 record 交替')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 3) assign 后 source/target created */

test('R14-03) engram_type assign 后 source created 与 target created：搬空源分类带 created:true、拿到行的目标撤掉 created，来回搬仍按此规则且删 manifest 后保持', () => {
  const dir = familyFixture(seedStore(), 'assign-created')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')

    // 前置：单行分类（有 1 行）与空柜（0 行、显式创建）。
    const single = typeTool.execute({ action: 'create', name: '单行' }, AGENT)
    const singleId = String(single.typeId)
    const one = record.execute({ intent: 'R14 单行分类', action: 'r14 single row', context: ['DSH插件', '校验'], typeName: '单行', family: '独族', outcome: 'success' }, AGENT)
    assert.equal(one.action, 'added')
    assert.equal(indexOf(dir, singleId).total, 1, '前置：单行分类应有 1 行')
    assert.equal(hasOwn(indexOf(dir, singleId), 'created'), false, '前置：拿到行的分类不应带 created')
    const empty = typeTool.execute({ action: 'create', name: '空柜' }, AGENT)
    const emptyId = String(empty.typeId)
    assert.equal(indexOf(dir, emptyId).created, true, '前置：空柜应带 created:true')
    assert.deepEqual(auditTriple(dir), [], '前置的四方对账')

    // 1) 单行（唯一一行）→ 空柜：源搬空带 created，目标撤掉 created。
    const a1 = typeTool.execute({ action: 'assign', id: one.id, name: '空柜' }, AGENT)
    assert.equal(a1.action, 'assign')
    assert.equal(a1.changed, true)
    assert.equal(a1.from, '单行')
    assert.equal(a1.to, '空柜')
    assert.equal(String(a1.typeId), emptyId)
    const sourceIndex = indexOf(dir, singleId)
    assert.deepEqual(sourceIndex.families, [], '搬空的源分类不应残留族登记')
    assert.equal(Number(sourceIndex.total), 0, '搬空的源分类 total 应为 0')
    assert.equal(Number(sourceIndex.unfiled), 0, '搬空的源分类 unfiled 应为 0')
    assert.equal(sourceIndex.created, true, '搬空的源分类必须带 created:true（否则重建后被删）')
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), singleId, '_type.json')), true, '搬空的源分类目录/_type.json 被删')
    assert.deepEqual(filesOfType(dir, singleId), ['_index.json', '_type.json'], '搬空的源分类不应再有族文件')
    assert.equal(manifestOf(dir).types.some((type) => String(type.id) === singleId), true, '搬空的源分类被从 manifest.types 移除')
    assert.equal(familyBucket(dir, singleId, '独族'), undefined, '搬空的源分类族仍被 manifest 登记')

    const targetIndex = indexOf(dir, emptyId)
    assert.equal(hasOwn(targetIndex, 'created'), false, '拿到行的目标分类仍带 created:true')
    assert.equal(Number(targetIndex.total), 1, '目标分类 total 应为 1')
    assert.deepEqual(targetIndex.families.map((item) => `${item.family}:${item.count}`), ['独族:1'], '目标分类族登记不对')
    assert.equal(familyBucket(dir, emptyId, '独族').count, 1, '目标分类 manifest 族计数不对')
    const moved = rowOf(dir, one.id)
    assert.equal(String(moved.typeId), emptyId, 'assign 后行 typeId 未改')
    assert.equal(moved.typeName, '空柜', 'assign 后行 typeName 未改')
    assert.equal(Number(moved.hits), Number(one.hits), 'assign 不应改 hits')
    assert.equal(Number(moved.G), Number(one.G), 'assign 不应改 G')
    assert.equal(String(moved.family), '独族', 'assign 不应改族键')
    assert.equal(diskCopiesOf(dir, one.id), 1, 'assign 后同一 id 在盘上有副本')
    assert.deepEqual(auditTriple(dir), [], '单行→空柜后的四方对账')

    // 2) 开发里有 3 行，搬走 1 行后仍非空：源不得带 created。
    const a2 = typeTool.execute({ action: 'assign', id: 'ex_verify', name: '办公' }, AGENT)
    assert.equal(a2.from, '开发')
    assert.equal(a2.to, '办公')
    assert.equal(indexOf(dir, 'ty_dev').total, 2, '开发分类应剩 2 行')
    assert.equal(hasOwn(indexOf(dir, 'ty_dev'), 'created'), false, '仍有行的开发分类被写了 created')
    assert.deepEqual(indexOf(dir, 'ty_dev').families.map((item) => `${item.family}:${item.count}`), ['推送:2'], '开发分类族登记不对')
    assert.equal(indexOf(dir, 'ty_office').total, 2, '办公分类应 2 行')
    assert.equal(hasOwn(indexOf(dir, 'ty_office'), 'created'), false, '办公分类不应带 created')
    assert.deepEqual(indexOf(dir, 'ty_office').families.map((item) => `${item.family}:${item.count}`).sort(), ['校验:1', '编写:1'].sort(), '办公分类族登记不对')
    assert.equal(Number(rowOf(dir, 'ex_verify').hits), 1, 'assign 不应改种子行 hits')
    assert.equal(String(rowOf(dir, 'ex_verify').family), '校验', 'assign 不应改种子行族键')
    assert.deepEqual(auditTriple(dir), [], '单行行→办公后的四方对账')

    // 3) 再搬回空了的「单行」：目标撤掉 created，办公只剩编写。
    const a3 = typeTool.execute({ action: 'assign', id: 'ex_verify', name: '单行' }, AGENT)
    assert.equal(a3.to, '单行')
    assert.equal(indexOf(dir, singleId).total, 1, '单行分类应重新拿到 1 行')
    assert.equal(hasOwn(indexOf(dir, singleId), 'created'), false, '有行的单行分类仍带 created')
    assert.deepEqual(indexOf(dir, singleId).families.map((item) => `${item.family}:${item.count}`), ['校验:1'], '单行分类族登记不对')
    assert.equal(indexOf(dir, 'ty_office').total, 1, '办公分类应剩 1 行')
    assert.equal(hasOwn(indexOf(dir, 'ty_office'), 'created'), false, '仍有行的办公分类不应带 created')
    assert.deepEqual(indexOf(dir, 'ty_office').families.map((item) => `${item.family}:${item.count}`), ['编写:1'], '办公分类族登记不对')
    assert.deepEqual(auditTriple(dir), [], '办公→单行后的四方对账')

    // 4) 两行同时落在空柜的不同族：空柜有行即无 created。
    typeTool.execute({ action: 'assign', id: 'ex_verify', name: '空柜' }, AGENT)
    assert.equal(indexOf(dir, emptyId).total, 2, '空柜应有 2 行')
    assert.equal(hasOwn(indexOf(dir, emptyId), 'created'), false, '有行的空柜仍带 created')
    assert.deepEqual(indexOf(dir, emptyId).families.map((item) => `${item.family}:${item.count}`).sort(), ['校验:1', '独族:1'].sort(), '空柜族登记不对')
    assert.equal(indexOf(dir, singleId).created, true, '被再次搬空的单行分类必须带 created:true')
    assert.deepEqual(filesOfType(dir, singleId), ['_index.json', '_type.json'], '被再次搬空的单行分类仍有族文件')

    // 5) list 计数：空分类 0、有行分类 1/2，分类数正确。
    const list = typeTool.execute({ action: 'list' }, AGENT)
    const byName = new Map(list.types.map((type) => [type.name, type]))
    assert.equal(byName.get('单行').count, 0, 'list：单行计数应为 0')
    assert.equal(byName.get('空柜').count, 2, 'list：空柜计数应为 2')
    assert.equal(byName.get('开发').count, 2, 'list：开发计数应为 2')
    assert.equal(byName.get('办公').count, 1, 'list：办公计数应为 1')
    assert.equal(list.typeCount, 5, 'list：业务分类数不对')
    assert.deepEqual(auditTriple(dir), [], '多次 assign 后的四方对账')

    // 6) 删 manifest：搬空分类的 created / 有行目标的“无 created”都要重建出来。
    fs.rmSync(path.join(dir, 'manifest.json'))
    const rebuilt = typeTool.execute({ action: 'list' }, AGENT)
    const rebuiltByName = new Map(rebuilt.types.map((type) => [type.name, type]))
    assert.equal(rebuiltByName.get('单行').count, 0, '删 manifest 后单行计数丢失')
    assert.equal(rebuiltByName.get('空柜').count, 2, '删 manifest 后空柜计数丢失')
    assert.equal(rebuiltByName.get('开发').count, 2, '删 manifest 后开发计数丢失')
    assert.equal(rebuiltByName.get('办公').count, 1, '删 manifest 后办公计数丢失')
    assert.equal(indexOf(dir, singleId).created, true, '删 manifest 后搬空分类 created 标记丢失')
    assert.equal(hasOwn(indexOf(dir, emptyId), 'created'), false, '删 manifest 后给有行分类加了 created')
    assert.deepEqual(indexOf(dir, emptyId).families.map((item) => `${item.family}:${item.count}`).sort(), ['校验:1', '独族:1'].sort(), '删 manifest 后空柜族登记不对')
    assert.equal(typeMetaOf(dir, singleId).name, '单行', '删 manifest 后空分类名字丢失')
    assert.equal(typeMetaOf(dir, emptyId).name, '空柜', '删 manifest 后目标分类名字丢失')
    assert.deepEqual(auditTriple(dir), [], '删 manifest 重建后的四方对账')
    assertNoShardSplit(dir, 'assign 后 source/target created')
    assertReadsConverge(dir, 'assign 后 created 标记')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ 4) 迁移前/后各 3 次 dry-run */

test('R14-04) 迁移前旧布局 3 次 dry-run（原库零写盘、不建 library/、不落临时副本、输出一致）再真迁移；迁移后 3 次 dry-run 同样零写盘且输出一致', () => {
  const seed = seedStore()
  seed.experiences.push({ id: 'ex_unfiled', typeId: 'ty_dev', typeName: '开发', intent: '没有动作标签的一条', action: 'r14 unfiled action', context: ['DSH插件'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.6 })
  const dir = tempDir('migrate-dry3-both')
  let tmpSandbox = ''
  try {
    writeStore(dir, seed)
    const legacyManifest = manifestOf(dir)
    assert.equal(legacyManifest.layout, undefined, '夹具：迁移前应是旧布局（manifest 无 layout）')
    assert.equal(fs.existsSync(libraryRoot(dir)), false, '夹具：旧布局不应有 library/')
    assert.equal(jsonlFiles(dir).length, 0, '夹具：旧布局不应有分族文件')
    const legacyFiles = new Set(fs.readdirSync(path.join(dir, 'buckets')))
    assert.ok(legacyFiles.size > 0, '夹具：旧布局 buckets/ 应有分片')

    tmpSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-0270-r14-drybox-'))
    const childEnv = { ...process.env, TMPDIR: tmpSandbox, TEMP: tmpSandbox, TMP: tmpSandbox }

    // A) 迁移前 3 次 dry-run：旧库一个字节都不碰，也不提前建 library/。
    const legacySnapshot = snapshotTree(dir)
    const legacyOutputs = []
    for (let round = 1; round <= 3; round += 1) {
      const dry = runMigrate(dir, ['--dry-run'], { env: childEnv })
      assert.equal(dry.status, 0, `迁移前第 ${round} 次 dry-run 退出码 ${dry.status}：${dry.stderr}`)
      assert.ok(dry.stdout.includes('经验 5 条'), `迁移前第 ${round} 次 dry-run 统计行数不对（应 5）：${dry.stdout.trim()}`)
      assert.ok(dry.stdout.includes('推送') && dry.stdout.includes('校验') && dry.stdout.includes('编写'), `迁移前第 ${round} 次 dry-run 族分布缺种子族：${dry.stdout.trim()}`)
      assert.ok(dry.stdout.includes('未分族'), `迁移前第 ${round} 次 dry-run 族分布缺未分族：${dry.stdout.trim()}`)
      assert.ok(dry.stdout.includes('dry-run') && dry.stdout.includes('不写盘'), `迁移前第 ${round} 次 dry-run 应明确只统计不写盘`)
      assert.deepEqual(snapshotDiff(snapshotTree(dir), legacySnapshot), [], `迁移前第 ${round} 次 dry-run 写盘了（旧库字节/mtime/目录有变化）`)
      assert.deepEqual(fs.readdirSync(tmpSandbox), [], `迁移前第 ${round} 次 dry-run 留下了临时副本目录`)
      assert.equal(fs.existsSync(libraryRoot(dir)), false, `迁移前第 ${round} 次 dry-run 提前建了 library/`)
      legacyOutputs.push(dry.stdout)
    }
    assert.equal(legacyOutputs[1], legacyOutputs[0], '迁移前第二次 dry-run 输出与第一次不一致（不幂等）')
    assert.equal(legacyOutputs[2], legacyOutputs[0], '迁移前第三次 dry-run 输出与第一次不一致（不幂等）')

    // B) 真迁移：布局切换成功，一致性校验通过。
    const migrated = runMigrate(dir)
    assert.equal(migrated.status, 0, `真迁移退出码 ${migrated.status}：${migrated.stderr}`)
    assert.ok(migrated.stdout.includes('一致性校验通过'), `真迁移未输出一致性校验通过：${migrated.stdout.trim()}`)
    assert.ok(migrated.stdout.includes('"problemsCount": 0'), `真迁移 reports 了 problems：${migrated.stdout.trim()}`)
    assert.equal(manifestOf(dir).layout, LAYOUT, '迁移后 layout 不是 family')
    assert.equal(Number(manifestOf(dir).schema), SCHEMA, `迁移后 schema 不是 ${SCHEMA}`)
    assert.deepEqual(auditTriple(dir), [], '迁移后的四方对账')
    const postRows = readRows(dir)
    assert.equal(postRows.length, 5, '迁移后行数不对')

    // C1) 迁移后再建一个 0 行空分类，之后 3 次 dry-run：零写盘、空档案柜不被删/改。
    const tools = makeTools(dir)
    const empty = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空柜' }, AGENT)
    const emptyId = String(empty.typeId)
    assert.equal(indexOf(dir, emptyId).created, true, '迁移后创建的空分类应带 created:true')
    assert.deepEqual(auditTriple(dir), [], '迁移后新建空分类的四方对账')

    // C) 迁移后 3 次 dry-run：零写盘、临时副本清理、三次输出一致，且统计含被迁移的族。
    const postSnapshot = snapshotTree(dir)
    const postOutputs = []
    for (let round = 1; round <= 3; round += 1) {
      const dry = runMigrate(dir, ['--dry-run'], { env: childEnv })
      assert.equal(dry.status, 0, `迁移后第 ${round} 次 dry-run 退出码 ${dry.status}：${dry.stderr}`)
      assert.ok(dry.stdout.includes('经验 5 条'), `迁移后第 ${round} 次 dry-run 统计行数不对（应 5）：${dry.stdout.trim()}`)
      assert.ok(dry.stdout.includes('推送') && dry.stdout.includes('校验') && dry.stdout.includes('编写'), `迁移后第 ${round} 次 dry-run 族分布缺已迁移族：${dry.stdout.trim()}`)
      assert.ok(dry.stdout.includes('未分族'), `迁移后第 ${round} 次 dry-run 族分布缺未分族：${dry.stdout.trim()}`)
      assert.deepEqual(snapshotDiff(snapshotTree(dir), postSnapshot), [], `迁移后第 ${round} 次 dry-run 写盘了（字节/mtime/目录有变化）`)
      assert.deepEqual(fs.readdirSync(tmpSandbox), [], `迁移后第 ${round} 次 dry-run 留下了临时副本目录`)
      assert.equal(manifestOf(dir).layout, LAYOUT, `迁移后第 ${round} 次 dry-run 把布局改回去了`)
      assert.equal(indexOf(dir, emptyId).created, true, `迁移后第 ${round} 次 dry-run 改坏了空分类 created 标记`)
      assert.deepEqual(filesOfType(dir, emptyId), ['_index.json', '_type.json'], `迁移后第 ${round} 次 dry-run 往空分类里写了文件`)
      assert.deepEqual(Object.keys(snapshotTree(dir)).filter((rel) => /\.(tmp|bak)$/i.test(rel)), [], `迁移后第 ${round} 次 dry-run 后留下临时/备份文件`)
      postOutputs.push(dry.stdout)
    }
    assert.equal(postOutputs[1], postOutputs[0], '迁移后第二次 dry-run 输出与第一次不一致（不幂等）')
    assert.equal(postOutputs[2], postOutputs[0], '迁移后第三次 dry-run 输出与第一次不一致（不幂等）')
    assert.deepEqual(readRows(dir).map((row) => String(row.id)).sort(), postRows.map((row) => String(row.id)).sort(), '三次 dry-run 之后经验集合变了')
    assert.equal(typeMetaOf(dir, emptyId).name, '空柜', '三次 dry-run 之后空分类名字丢了')
    assert.deepEqual(auditTriple(dir), [], '三次 dry-run 之后原库的四方对账')
    assertReadsConverge(dir, '迁移前后各三次 dry-run')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    if (tmpSandbox !== '') fs.rmSync(tmpSandbox, { recursive: true, force: true })
  }
})

/* ================================================================ 5) 删 manifest 后直接 recall */

test('R14-05) 删 manifest 后直接 engram_recall：命中证据逐条对应磁盘族文件与 typeName，同名族分归各分类、重族行与未分族行归属不变、空分类 created 不丢，二次删除重建一致', () => {
  const dir = familyFixture(sameFamilySeed(), 'manifest-loss-recall-direct')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const typeTool = toolOf(tools, 'engram_type')
    const recall = toolOf(tools, 'engram_recall')
    const base = { intent: 'R14 重族召回行', action: 'r14 re-form family', context: ['DSH插件', '推送'], typeName: '开发' }

    // 造一条「归档」行 → 反馈 → 搬到推送（归档搬空）→ 再搬回归档（同名重建）。
    const made = record.execute({ ...base, family: '归档', outcome: 'success' }, AGENT)
    assert.equal(made.action, 'added')
    const id = String(made.id)
    const helped = feedback.execute({ id, result: 'helped' }, AGENT)
    assert.ok(Math.abs(Number(helped.G_after) - 0.87) < 1e-9, `前置：helped 后 G=${helped.G_after}，期望 0.87`)
    assert.equal(familyBucket(dir, 'ty_a', '归档').count, 1, '前置：归档族应有 1 条')
    const away = record.execute({ ...base, family: '推送' }, AGENT)
    assert.equal(away.action, 'updated')
    assert.equal(familyBucket(dir, 'ty_a', '归档'), undefined, '前置：归档搬空后仍被 manifest 登记')
    const back = record.execute({ ...base, family: '归档' }, AGENT)
    assert.equal(back.action, 'updated')
    assert.equal(familyBucket(dir, 'ty_a', '归档').count, 1, '前置：归档重族后未登记')
    assert.equal(familyBucket(dir, 'ty_a', '推送').count, 2, '前置：推送族应回到 2 条（两条种子）')
    // 再造一条无动作标签的未分族行（删 manifest 后召回也要能命中并保持归属）。
    const unfiled = record.execute({ intent: 'R14 未分族召回行', action: 'r14 unfiled recall', context: ['DSH插件'], typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(unfiled.action, 'added')
    assert.equal(hasOwn(rowOf(dir, unfiled.id), 'family'), false, '前置：无动作标签的行不应带 family')
    assert.equal(indexOf(dir, 'ty_a').unfiled, 1, '前置：开发分类 _index.unfiled 应为 1')
    const empty = typeTool.execute({ action: 'create', name: '空柜' }, AGENT)
    const emptyId = String(empty.typeId)
    assert.equal(indexOf(dir, emptyId).created, true, '前置：空柜应带 created:true')
    assert.deepEqual(auditTriple(dir), [], '删 manifest 之前的四方对账')

    const filesBefore = jsonlFiles(dir)
    const attributionBefore = familyAttribution(dir)
    const hashesBefore = familyFileHashes(dir)
    const indexViewsBefore = new Map(typeDirNames(dir).map((typeDir) => [typeDir, readJson(path.join(libraryRoot(dir), typeDir, '_index.json'))]))
    assert.deepEqual(filesBefore.filter((rel) => rel.endsWith('推送~a71772f6.jsonl')), ['ty_a/推送~a71772f6.jsonl', 'ty_b/推送~a71772f6.jsonl'], '前置：两个分类应各有一个同名族文件')

    const checkRecall = (label) => {
      const queries = [
        { intent: '开发推送一', expect: 'ex_a1' },
        { intent: '办公推送一', expect: 'ex_b1' },
        { intent: 'R14 重族召回行', expect: id },
        { intent: 'R14 未分族召回行', expect: unfiled.id },
      ]
      for (const query of queries) {
        const recalled = recall.execute({ intent: query.intent, limit: 8, detail: true, all: true }, AGENT)
        const evidence = (recalled.candidates || []).flatMap((candidate) => candidate.evidence || [])
        assert.ok(evidence.length > 0, `${label}：召回「${query.intent}」没有证据`)
        assert.ok(evidence.some((item) => String(item.id) === String(query.expect)), `${label}：召回「${query.intent}」未命中 ${query.expect}`)
        for (const item of evidence) {
          const rel = familyAttribution(dir).get(String(item.id))
          assert.ok(rel !== undefined, `${label}：召回证据 ${item.id} 不在任何族文件里`)
          const diskRow = rowOf(dir, item.id)
          assert.equal(String(item.typeName), String(diskRow.typeName), `${label}：召回证据 ${item.id} 的 typeName 与磁盘不一致`)
        }
      }
      // 同名族归属与重族后的行归属：重建前后 id→族文件 映射不变。
      assert.deepEqual(familyAttribution(dir), attributionBefore, `${label}：重建后行的族归属变了`)
      assert.deepEqual(jsonlFiles(dir), filesBefore, `${label}：重建后族文件集合/路径变了`)
      assert.deepEqual(familyFileHashes(dir), hashesBefore, `${label}：重建改写了族数据文件`)
    }

    // 删 manifest → 不跑 engram_type list，直接召回，由召回触发重建。
    fs.rmSync(path.join(dir, 'manifest.json'))
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), false, '前置：manifest 应已删除')
    checkRecall('第一次删 manifest 后直接召回')

    // 重建后的 manifest 事实：族计数、同名族分归各分类、空分类 created。
    const rebuiltManifest = manifestOf(dir)
    assert.equal(rebuiltManifest.layout, LAYOUT, '重建后布局不是 family')
    assert.equal(Number(rebuiltManifest.schema), SCHEMA, `重建后 schema 不是 ${SCHEMA}`)
    assert.deepEqual(rebuiltManifest.buckets.map((bucket) => `${bucket.typeId}/${bucket.family}:${bucket.count}`).sort(), [
      'ty_a/推送:2',
      'ty_a/归档:1',
      'ty_a/未分族:1',
      'ty_b/推送:2',
    ].sort(), '重建后 manifest 族归属/计数不对')
    const typeNames = new Map(rebuiltManifest.types.map((type) => [String(type.id), String(type.name)]))
    assert.equal(typeNames.get('ty_a'), '开发', '重建后 ty_a 名字丢失')
    assert.equal(typeNames.get('ty_b'), '办公', '重建后 ty_b 名字丢失')
    assert.equal(typeNames.get(emptyId), '空柜', '重建后空分类名字丢失')
    assert.equal(indexOf(dir, emptyId).created, true, '重建后空分类 created 丢失')
    assert.deepEqual(filesOfType(dir, emptyId), ['_index.json', '_type.json'], '重建后空分类不应有族文件')
    assert.equal(indexOf(dir, 'ty_a').total, 4, '重建后 ty_a total 不对')
    assert.equal(indexOf(dir, 'ty_b').total, 2, '重建后 ty_b total 不对')
    assert.equal(indexOf(dir, 'ty_a').unfiled, 1, '重建后 ty_a 未分族计数不对')
    assert.equal(familyAttribution(dir).get(String(unfiled.id)), 'ty_a/未分族~644130c9.jsonl', '重建后未分族行的族归属被改坏')
    for (const typeDir of typeDirNames(dir)) {
      for (const entry of Array.isArray(indexOf(dir, typeDir).families) ? indexOf(dir, typeDir).families : []) {
        assert.equal(String(entry.file).replace(/\\/g, '/').startsWith(`library/${typeDir}/`), true, `重建后 _index 族文件未锚定 ${typeDir}：${entry.file}`)
      }
    }
    assert.deepEqual(auditTriple(dir), [], '第一次删 manifest 重建后的四方对账')
    for (const typeDir of typeDirNames(dir)) {
      assert.deepEqual(
        (indexOf(dir, typeDir).families || []).map((entry) => ({ file: String(entry.file), count: Number(entry.count), hash: String(entry.hash) })).sort((left, right) => left.file.localeCompare(right.file)),
        (indexViewsBefore.get(typeDir).families || []).map((entry) => ({ file: String(entry.file), count: Number(entry.count), hash: String(entry.hash) })).sort((left, right) => left.file.localeCompare(right.file)),
        `重建后 ${typeDir} 的 _index.families 视图变了`,
      )
    }

    // manifest 已就绪时召回只读：文件/目录的快照不变。
    const settled = snapshotTree(dir)
    const again = recall.execute({ intent: '开发推送一', limit: 8, detail: true, all: true }, AGENT)
    assert.ok((again.candidates || []).flatMap((candidate) => candidate.evidence || []).length > 0, 'manifest 就绪后召回没有证据')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), settled), [], 'manifest 已就绪时 engram_recall 仍写盘')

    // 第二次删 manifest（此时族已重族、含反馈字节）→ 直接召回：命中与归属仍一致。
    fs.rmSync(path.join(dir, 'manifest.json'))
    checkRecall('第二次删 manifest 后直接召回')
    assert.deepEqual(auditTriple(dir), [], '第二次删 manifest 重建后的四方对账')
    assert.equal(indexOf(dir, emptyId).created, true, '第二次重建后空分类 created 丢失')
    assert.equal(diskCopiesOf(dir, id), 1, '两次删除重建后重族行在盘上有副本')
    assertNoShardSplit(dir, '删 manifest 后直接召回')
    assertReadsConverge(dir, '删 manifest 后直接召回')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

