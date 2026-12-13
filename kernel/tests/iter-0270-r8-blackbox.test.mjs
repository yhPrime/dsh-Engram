/**
 * 0.27.0 P0 分族存储 · 第 8 轮黑盒验收（R8）
 *
 * 定位：R1~R7 已覆盖布局/读写/自愈/锁/迁移主链与大量组合；R8 只做**公开入口的新组合**，
 * 每条用例先经真实迁移得到「已分族库」，再只断言最终落盘事实与公开回执：
 *
 *  A) engram_record 同一 intent 连续三次不同 outcome（success→failed→partial）：
 *     族文件不分裂（不出现 .1 分片/新族文件）、行集合收敛（正条就地合并、负条另开并被退休），
 *     manifest / `_index` / 族文件三方逐项一致，`engram_type list` 的可见条数与读路径一致，
 *     连读两次不写盘。
 *  B) engram_feedback 把 G 从正推到负（hurt 两次）：**不换族文件**——路径/行数/行 id 全不变，
 *     家族字段保真、manifest/_index 按新字节重算，召回味 G 为负且 outcome/hits 不动。
 *  C) engram_type assign 跨分类且源/目标已有同名族（同一族名、不同目录）：只搬指定一行，
 *     源族文件保留兄弟行、不残留副本，目标族合并，两个分类 `_index` 都按磁盘重建，
 *     读后归属不漂移、连读不写盘。
 *  D) engram_review stale 后退回召回：生命周期标 stale、族文件与行内 `family` 字段都不变，
 *     manifest/_index 一致，召回仍能返回该证据并带 stale 标记；连读不写盘。
 *  E) 迁移工具在「已分族库 + 外部追加一行」上的 dry-run 幂等：连跑两次都退出码 0、
 *     原库文件集合/内容/mtime 0 差异（含「不写盘」），统计必须真的读到追加行。
 *
 * 纪律：不改 kernel/ui/client 源码；不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp；
 * 所有数据目录在 os.tmpdir()，用例结束即删。族文件路径一律从 manifest.buckets 或 library/ 扫描得到，
 * 不 import familyOf / familyRelPath 等内部实现。
 *
 * Run: node --test kernel/tests/iter-0270-r8-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { readStore, writeStore } from '../store.js'

/* ---------------------------------------------------------------- 常量与基础夹具 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const SCHEMA = 3
const TS = '2026-11-18T00:00:00.000Z'
const AGENT = { agent: { id: 'blackbox-0270-r8' } }
/** 预置的「运维」分类：显式空分类，用来在迁移后仍保有档案柜目录。 */
const OPS_TYPE_ID = 'ty_zzzzzzzz'

/** 旧布局种子：两个业务分类 + 一个显式空分类；迁移后才是「已分族库」。 */
function seedStore() {
  return {
    version: 1,
    types: [
      { id: 'ty_dev', name: '开发' },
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
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r8-${label}-`))
}

function makeTools(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions'), usageLog: false, autoBind: false }, (definition) => definition)
}

function toolOf(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool !== undefined, `${name} 未注册`)
  return tool
}

/* ---------------------------------------------------------------- 迁移 CLI 与「已分族库」夹具 */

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

/**
 * 真实用户路径的「已分族库」：先按旧布局落库，再跑一次真迁移。
 * 迁移会把行规整成写路径的 canonical 形状（GOutcome/GSource 等派生字段落盘），
 * 这样后续对账的是布局行为，而不是夹具。
 */
function canonicalFamilyStore(label) {
  const dir = tempDir(label)
  writeStore(dir, seedStore())
  const result = runMigrate(dir)
  assert.equal(result.status, 0, `夹具迁移失败（${result.status}）：${result.stderr}`)
  assert.equal(readStore(dir).experiences.length, 4, '夹具迁移后行数不对')
  assert.equal(indexOf(dir, OPS_TYPE_ID).created, true, '夹具：显式空分类应带 created:true')
  assert.equal(indexOf(dir, OPS_TYPE_ID).total, 0, '夹具：显式空分类初始应为 0 行')
  return dir
}

/* ---------------------------------------------------------------- 落盘事实读取 */

const libraryRoot = (dir) => path.join(dir, 'library')
const manifestPathOf = (dir) => path.join(dir, 'manifest.json')
const manifestOf = (dir) => JSON.parse(fs.readFileSync(manifestPathOf(dir), 'utf8'))

function typeDirNames(dir) {
  const root = libraryRoot(dir)
  if (!fs.existsSync(root)) return []
  return fs.readdirSync(root).filter((name) => {
    try { return fs.statSync(path.join(root, name)).isDirectory() } catch { return false }
  }).sort()
}

/** library/ 下所有族文件，返回排序后的 `<typeDir>/<文件名>`。 */
function jsonlFiles(dir) {
  const out = []
  for (const typeDir of typeDirNames(dir)) {
    let names = []
    try { names = fs.readdirSync(path.join(libraryRoot(dir), typeDir)) } catch { names = [] }
    for (const name of names) if (name.toLowerCase().endsWith('.jsonl')) out.push(`${typeDir}/${name}`)
  }
  return out.sort()
}

const linesOfFile = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
const rowsOfFile = (file) => linesOfFile(file).map((line) => JSON.parse(line))
const indexOf = (dir, typeDir) => JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), typeDir, '_index.json'), 'utf8'))
const typeMetaOf = (dir, typeDir) => JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), typeDir, '_type.json'), 'utf8'))

/** 从 manifest.buckets 取某个 (typeId, family) 的族文件绝对路径；不猜文件名。 */
function familyBucket(dir, typeId, family) {
  return manifestOf(dir).buckets.find((bucket) => String(bucket.typeId) === String(typeId) && String(bucket.family) === String(family))
}

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex')
const byteLength = (text) => Buffer.byteLength(text, 'utf8')

/** 全库落盘行（含未登记文件）：用于「盘上到底有几份」的断言。 */
function allDiskRows(dir) {
  const rows = []
  for (const rel of jsonlFiles(dir)) {
    for (const row of rowsOfFile(path.join(libraryRoot(dir), rel))) rows.push({ rel, row })
  }
  return rows
}

/**
 * 递归快照：相对路径 → `sha256:size:mtimeNs`。
 * dry-run / 收敛判据用 mtimeNs：仅仅重写同内容也要被抓到（0 写盘不能只看内容）。
 */
function snapshotTree(dir) {
  const out = {}
  const walk = (current, rel) => {
    for (const name of fs.readdirSync(current).sort()) {
      const full = path.join(current, name)
      const relPath = rel === '' ? name : `${rel}/${name}`
      const stat = fs.statSync(full, { bigint: true })
      if (stat.isDirectory()) walk(full, relPath)
      else {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
        out[relPath] = `${hash}:${stat.size}:${stat.mtimeNs}`
      }
    }
  }
  walk(dir, '')
  return out
}

function snapshotDiff(actual, expected) {
  const keys = [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort()
  return keys.filter((key) => actual[key] !== expected[key])
}

/**
 * manifest / `_index.json` / 族文件三方逐项对账。
 * 返回问题列表（而不是直接抛），失败时一次把四处不一致都列出来。
 */
function auditTriple(dir) {
  const problems = []
  if (!fs.existsSync(manifestPathOf(dir))) return ['manifest.json 不存在']
  const manifest = manifestOf(dir)
  if (manifest.layout !== LAYOUT) problems.push(`manifest.layout=${String(manifest.layout)}，期望 ${LAYOUT}`)
  if (Number(manifest.schema) !== SCHEMA) problems.push(`manifest.schema=${String(manifest.schema)}，期望 ${SCHEMA}`)

  const declaredFiles = manifest.buckets.map((bucket) => String(bucket.file).replace(/^library\//, '')).sort()
  const diskFiles = jsonlFiles(dir)
  if (JSON.stringify(declaredFiles) !== JSON.stringify(diskFiles)) {
    problems.push(`manifest.buckets 与 library/ 实际族文件不一致：声明=${JSON.stringify(declaredFiles)} 磁盘=${JSON.stringify(diskFiles)}`)
  }

  const typeNameById = new Map((manifest.types || []).map((type) => [String(type.id), String(type.name || '')]))
  const idsOnDisk = []
  for (const bucket of manifest.buckets) {
    const rel = String(bucket.file)
    const file = path.join(dir, rel)
    if (!fs.existsSync(file)) { problems.push(`manifest 登记的族文件不存在：${rel}`); continue }
    const text = fs.readFileSync(file, 'utf8')
    const rows = rowsOfFile(file)
    if (rows.length !== Number(bucket.count)) problems.push(`${rel} 行数 ${rows.length} ≠ bucket.count ${String(bucket.count)}`)
    if (byteLength(text) !== Number(bucket.bytes)) problems.push(`${rel} 字节 ${byteLength(text)} ≠ bucket.bytes ${String(bucket.bytes)}`)
    if (sha1(text) !== String(bucket.hash)) problems.push(`${rel} 文件 sha1 ≠ bucket.hash`)
    const families = [...new Set(rows.map((row) => (typeof row.family === 'string' && row.family.trim() !== '' ? row.family.trim() : '未分族')))]
    if (families.length !== 1 || families[0] !== String(bucket.family)) problems.push(`${rel} 行内 family=${JSON.stringify(families)} ≠ bucket.family=${String(bucket.family)}`)
    for (const row of rows) idsOnDisk.push(String(row.id))

    const typeDir = rel.split('/')[1]
    if (!typeNameById.has(typeDir)) problems.push(`${rel} 的目录 ${typeDir} 不在 manifest.types 里`)
    else if (typeMetaOf(dir, typeDir).name !== typeNameById.get(typeDir)) problems.push(`${typeDir}/_type.json 名字与 manifest.types 不符`)
    const index = indexOf(dir, typeDir)
    const entry = (Array.isArray(index.families) ? index.families : [])
      .find((item) => path.basename(String(item.file)) === path.basename(rel))
    if (entry === undefined) problems.push(`${typeDir}/_index.json 缺 ${path.basename(rel)} 的登记`)
    else {
      if (Number(entry.count) !== rows.length) problems.push(`${rel} _index.count=${String(entry.count)} ≠ 行数 ${rows.length}`)
      if (Number(entry.bytes) !== Number(bucket.bytes)) problems.push(`${rel} _index.bytes=${String(entry.bytes)} ≠ bucket.bytes=${String(bucket.bytes)}`)
      if (String(entry.hash) !== String(bucket.hash)) problems.push(`${rel} _index.hash ≠ bucket.hash`)
      if (String(entry.family) !== String(bucket.family)) problems.push(`${rel} _index.family=${String(entry.family)} ≠ bucket.family=${String(bucket.family)}`)
    }
  }

  for (const typeDir of typeDirNames(dir)) {
    const diskTypeRows = jsonlFiles(dir)
      .filter((rel) => rel.startsWith(`${typeDir}/`))
      .reduce((sum, rel) => sum + linesOfFile(path.join(libraryRoot(dir), rel)).length, 0)
    const index = indexOf(dir, typeDir)
    if (Number(index.total) !== diskTypeRows) problems.push(`${typeDir}/_index.json total=${String(index.total)} ≠ 该分类实际行数 ${diskTypeRows}`)
    const families = Array.isArray(index.families) ? index.families : []
    if (families.reduce((sum, item) => sum + (Number(item.count) || 0), 0) !== diskTypeRows) problems.push(`${typeDir}/_index.json families 合计 ≠ 该分类实际行数`)
    const unfiled = families.filter((item) => item.family === '未分族').reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    if (Number(index.unfiled) !== unfiled) problems.push(`${typeDir}/_index.json unfiled=${String(index.unfiled)} ≠ ${unfiled}`)
  }

  const declaredRowTotal = manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  if (declaredRowTotal !== idsOnDisk.length) problems.push(`manifest 声明总数 ${declaredRowTotal} ≠ manifest 登记族文件里的行数 ${idsOnDisk.length}`)
  if (new Set(idsOnDisk).size !== idsOnDisk.length) problems.push('manifest 登记的族文件里出现重复 id')
  const stats = manifest.stats !== null && typeof manifest.stats === 'object' ? manifest.stats : {}
  const byType = stats.byType !== null && typeof stats.byType === 'object' ? stats.byType : {}
  for (const typeDir of typeDirNames(dir)) {
    const lines = jsonlFiles(dir).filter((rel) => rel.startsWith(`${typeDir}/`))
      .reduce((sum, rel) => sum + linesOfFile(path.join(libraryRoot(dir), rel)).length, 0)
    const entry = byType[typeDir]
    if (lines > 0 && entry === undefined) problems.push(`manifest.stats.byType 缺 ${typeDir}（磁盘 ${lines} 行）`)
    else if (entry !== undefined && Number(entry.count) !== lines) problems.push(`manifest.stats.byType.${typeDir}.count=${String(entry.count)} ≠ 磁盘 ${lines} 行`)
  }
  return problems
}

/** 同一行 id 在盘上出现几次（含 manifest 未登记的幽灵文件）。 */
function diskCopiesOf(dir, id) {
  let count = 0
  for (const { row } of allDiskRows(dir)) if (String(row.id) === String(id)) count += 1
  return count
}

/** 读一次库，返回记录数组（读路径自带自愈，可能写盘——需要观察收敛时另行比较 mtime）。 */
const readRows = (dir) => readStore(dir).experiences

/** 收尾断言：连读两次不改变文件集合/内容/mtime（读路径收敛）。 */
function assertReadsConverge(dir, label) {
  const settled = snapshotTree(dir)
  readRows(dir)
  readRows(dir)
  const drift = snapshotDiff(snapshotTree(dir), settled)
  assert.deepEqual(drift, [], `${label}之后连读两次仍写盘（读路径不收敛）：${drift.join(', ')}`)
}

/* ================================================================ A) 同 intent 三连不同 outcome */

test('R8-01) engram_record 同 intent 连续三次不同 outcome：族文件不分裂、正条就地合并+负条退休、三方一致、连读不写盘', () => {
  const dir = canonicalFamilyStore('three-outcomes')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const typeTool = toolOf(tools, 'engram_type')
    const INTENT = 'R8 三连不同结果'
    const ACTION = 'r8 three outcomes'
    const base = { intent: INTENT, action: ACTION, context: ['DSH插件', '推送'], typeName: '开发' }
    const filesBefore = jsonlFiles(dir)

    // 第一次：成功，落开发/推送族文件。
    const first = record.execute({ ...base, outcome: 'success' }, AGENT)
    assert.equal(first.action, 'added', '首次记录应新增')
    const bucketAfterFirst = familyBucket(dir, 'ty_dev', '推送')
    assert.ok(bucketAfterFirst !== undefined, '前置：首次记录应落开发/推送族')
    const familyFileRel = String(bucketAfterFirst.file)
    assert.equal(linesOfFile(path.join(dir, familyFileRel)).length, 3, '前置：开发/推送 应为 2 条种子 + 1 条新记录')

    // 第二次：失败（正负翻转必须另开负样本，不能覆盖成功条）。
    const second = record.execute({ ...base, outcome: 'failed' }, AGENT)
    assert.equal(second.action, 'added', '正负翻转应另开一条负样本')
    assert.notEqual(second.id, first.id, '负样本不得复用成功条 id')

    // 第三次：部分完成（正号，应就地更新第一条并把负样本退休）。
    const third = record.execute({ ...base, outcome: 'partial' }, AGENT)
    assert.equal(third.action, 'updated', '同做法同符号重记应就地更新')
    assert.equal(third.id, first.id, '同做法重记必须命中同一 id')
    assert.equal(third.hits, 2, '就地更新后 hits 应为 2')
    assert.ok(Array.isArray(third.retired) && third.retired.includes(second.id), '第三次成功/部分成功应把负样本退休')

    // 族文件收敛：本轮没有新增/改名/拆片，仍只有原来的族文件集合。
    assert.deepEqual(jsonlFiles(dir), filesBefore, '三次记录不应新增或删除任何族文件（族文件收敛）')
    const bucketAfterThird = familyBucket(dir, 'ty_dev', '推送')
    assert.equal(String(bucketAfterThird.file), familyFileRel, '同一 intent 的三次记录不得换族文件')
    assert.equal(Number(bucketAfterThird.count), 4, '开发/推送 应收敛为 4 行（2 种子 + 正条 + 负样本）')
    assert.equal(jsonlFiles(dir).filter((rel) => rel.endsWith('.1.jsonl')).length, 0, '小数据量不应拆出 .1 分片')

    const rows = rowsOfFile(path.join(dir, familyFileRel))
    assert.deepEqual(rows.map((row) => String(row.id)).sort(), ['ex_push', 'ex_sibling', String(first.id), String(second.id)].sort(), '族文件行集合不对')
    const positive = rows.find((row) => String(row.id) === String(first.id))
    assert.equal(positive.outcome, 'partial', '正条 outcome 未更新为最后一次结果')
    assert.equal(positive.hits, 2, '正条 hits 未累加')
    assert.equal(positive.family, '推送', '正条族键丢失')
    assert.ok(!positive.retired_at, '正条不应被退休')
    const negative = rows.find((row) => String(row.id) === String(second.id))
    assert.equal(negative.outcome, 'failed', '负样本 outcome 不应被覆盖')
    assert.ok(negative.retired_at, '负样本应被退休（但保留行）')
    assert.equal(negative.retired_reason, 'superseded-by-success', '负样本退休原因不对')
    assert.equal(negative.family, '推送', '负样本族键丢失')

    // 三方对账 + 公开计数。
    assert.deepEqual(auditTriple(dir), [], '三连记录后的三方对账')
    const devIndex = indexOf(dir, 'ty_dev')
    const pushEntry = (devIndex.families || []).find((item) => path.basename(String(item.file)) === path.basename(familyFileRel))
    assert.ok(pushEntry !== undefined, '开发/_index 缺推送族登记')
    assert.equal(Number(pushEntry.count), 4)
    assert.equal(Number(pushEntry.bytes), Number(bucketAfterThird.bytes))
    assert.equal(String(pushEntry.hash), String(bucketAfterThird.hash))
    assert.equal(Number(devIndex.unfiled), 0, '开发分类不应有未分族行')
    assert.equal(Number(devIndex.total), 5, '开发分类磁盘行数应为 5（3 种子 + 正条 + 负样本）')
    const listed = new Map(typeTool.execute({ action: 'list' }, AGENT).types.map((type) => [type.name, type.count]))
    assert.equal(listed.get('开发'), 4, 'engram_type list 的可见条数应为 4（退休负样本不计入可见）')
    const devStats = manifestOf(dir).stats.byType.ty_dev
    assert.equal(Number(devStats.count), 5, 'manifest.stats.byType.ty_dev.count 应为 5（含退休行）')
    assert.equal(Number(devStats.visible), 4, 'manifest.stats.byType.ty_dev.visible 应为 4')
    assert.equal(Number(devStats.retired), 1, 'manifest.stats.byType.ty_dev.retired 应为 1')
    assert.equal(diskCopiesOf(dir, first.id), 1, '正条在盘上不得有副本')
    assert.equal(diskCopiesOf(dir, second.id), 1, '负样本在盘上不得有副本')

    // 读路径：6 行（含退休行）都能读到，且 id 不重复；连读两次不写盘。
    const afterRead = readRows(dir)
    assert.equal(afterRead.length, 6, `全库应保留 6 行（4 种子 + 2 条记录），实际 ${afterRead.length}`)
    assert.equal(new Set(afterRead.map((row) => String(row.id))).size, 6, '读回出现重复 id')
    assert.equal(afterRead.filter((row) => String(row.id) === String(first.id)).length, 1, '正条读回多于 1 份')
    assert.ok(afterRead.find((row) => String(row.id) === String(second.id)).retired_at, '退休负样本读回后退休标记丢失')
    assertReadsConverge(dir, '三连记录')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ B) feedback 后 G 变号不换族文件 */

test('R8-02) engram_feedback 把 G 推到负号：不换族文件（路径/行数/家族字段不变），manifest/_index 重算，召回证据 G 为负', () => {
  const dir = canonicalFamilyStore('feedback-sign-flip')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const feedback = toolOf(tools, 'engram_feedback')
    const recall = toolOf(tools, 'engram_recall')
    const INTENT = 'R8 反馈换号推送'
    const ACTION = 'r8 feedback push'

    const recorded = record.execute({ intent: INTENT, action: ACTION, context: ['DSH插件', '推送'], typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(recorded.action, 'added')
    assert.equal(recorded.G, 0.8, '前置：success 的基准回报应为 0.8')
    const bucketBefore = familyBucket(dir, 'ty_dev', '推送')
    const fileBefore = String(bucketBefore.file)
    const idsBefore = rowsOfFile(path.join(dir, fileBefore)).map((row) => String(row.id)).sort()
    const filesBefore = jsonlFiles(dir)
    assert.equal(idsBefore.length, 3, '前置：开发/推送 应为 2 种子 + 1 条新记录')

    // 第一次 hurt：G 仍为正（0.8 → 0.17），族文件不换。
    const firstFeedback = feedback.execute({ id: recorded.id, result: 'hurt' }, AGENT)
    assert.equal(firstFeedback.G_before, 0.8, '首次反馈前 G 应为 0.8')
    assert.ok(firstFeedback.G_after > 0, `第一次 hurt 后 G 应仍为正，实际 ${firstFeedback.G_after}`)
    let stored = readRows(dir).find((row) => String(row.id) === String(recorded.id))
    assert.equal(stored.G, firstFeedback.G_after, '首次反馈的 G_after 与落盘 G 不一致')
    assert.equal(stored.family, '推送', '首次反馈后族键丢失')
    assert.equal(familyBucket(dir, 'ty_dev', '推送').file, fileBefore, '首次反馈后族文件路径变了')

    // 第二次 hurt：G 越过 0（0.17 → 负值）。
    const secondFeedback = feedback.execute({ id: recorded.id, result: 'hurt' }, AGENT)
    assert.equal(secondFeedback.G_before, stored.G, '第二次反馈前 G 应为上次落盘值')
    assert.ok(secondFeedback.G_after < 0, `第二次 hurt 后 G 应翻成负值，实际 ${secondFeedback.G_after}`)
    stored = readRows(dir).find((row) => String(row.id) === String(recorded.id))
    assert.equal(stored.G, secondFeedback.G_after, 'G 变号后的落盘值与回执不一致')
    assert.equal(stored.GSource, 'feedback', 'G 变号后 GSource 应为 feedback')
    assert.equal(stored.outcome, 'success', 'feedback 不得改写 outcome')
    assert.equal(stored.hits, 1, 'feedback 不得改 hits')
    assert.equal(stored.family, '推送', 'G 变号后族键丢失')
    assert.equal(Number(stored.feedback.hurt), 2, 'feedback 计数应为 hurt×2')

    // 不换族文件：文件集合、路径、行 id 都不变；三方对账按新字节重算。
    assert.deepEqual(jsonlFiles(dir), filesBefore, 'feedback 后族文件集合变了')
    assert.equal(familyBucket(dir, 'ty_dev', '推送').file, fileBefore, 'G 变号后族文件被换/改名')
    assert.deepEqual(rowsOfFile(path.join(dir, fileBefore)).map((row) => String(row.id)).sort(), idsBefore, 'feedback 后族文件行集合变了')
    assert.deepEqual(auditTriple(dir), [], 'G 变号后的三方对账')

    // 召回证据按新 G 返回（公开读端能看见变号）。
    const recalled = recall.execute({ intent: INTENT, limit: 8, detail: true }, AGENT)
    const evidence = (recalled.candidates || []).flatMap((candidate) => candidate.evidence || []).find((item) => String(item.id) === String(recorded.id))
    assert.ok(evidence !== undefined, '召回证据里找不到刚反馈的行')
    assert.ok(Number(evidence.G) < 0, `召回证据 G 应为负，实际 ${evidence.G}`)
    assert.equal(evidence.outcome, 'success', '召回证据的 outcome 不得被 feedback 改写')

    assertReadsConverge(dir, 'feedback 变号')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ C) 跨分类 assign + 同名族 */

test('R8-03) engram_type assign 跨分类且源/目标已有同名族：只搬一行、源族保留兄弟行、无双副本、双分类索引与读后归属正确', () => {
  const dir = canonicalFamilyStore('assign-same-name-partial')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const typeTool = toolOf(tools, 'engram_type')

    // 运维分类也建「推送」族（与开发/推送 同名、不同目录），两条行用来验证「只搬一行」。
    const opsA = record.execute({ intent: '运维甲推送', action: 'ops push a', context: ['运维', '推送'], family: '推送', typeName: '运维', outcome: 'success' }, AGENT)
    const opsB = record.execute({ intent: '运维乙推送', action: 'ops push b', context: ['运维', '推送'], family: '推送', typeName: '运维', outcome: 'success' }, AGENT)
    assert.equal(opsA.action, 'added')
    assert.equal(opsB.action, 'added')
    const opsBucketBefore = familyBucket(dir, OPS_TYPE_ID, '推送')
    const devBucketBefore = familyBucket(dir, 'ty_dev', '推送')
    assert.ok(opsBucketBefore !== undefined && devBucketBefore !== undefined, '前置：源/目标都应有同名「推送」族')
    assert.equal(Number(opsBucketBefore.count), 2, '前置：运维/推送 应有 2 行')
    assert.equal(Number(devBucketBefore.count), 2, '前置：开发/推送 应有 2 条种子行')
    assert.equal(path.basename(String(opsBucketBefore.file)), path.basename(String(devBucketBefore.file)), '前置：同名族应使用同一文件名（不同分类目录）')
    const filesBefore = jsonlFiles(dir)

    const assigned = typeTool.execute({ action: 'assign', id: opsA.id, name: '开发' }, AGENT)
    assert.equal(assigned.changed, true, 'assign 应改挂成功')
    assert.equal(assigned.to, '开发')
    assert.equal(String(assigned.typeId), 'ty_dev')

    // 盘上事实：源族文件保留、只剩兄弟行；目标族文件合并；指定 id 只有一份。
    assert.deepEqual(jsonlFiles(dir), filesBefore, 'assign 一行不应新增/删除族文件')
    const opsBucketAfter = familyBucket(dir, OPS_TYPE_ID, '推送')
    const devBucketAfter = familyBucket(dir, 'ty_dev', '推送')
    assert.ok(opsBucketAfter !== undefined, '源分类的「推送」族文件被误删（兄弟行还在）')
    assert.equal(String(opsBucketAfter.file), String(opsBucketBefore.file), '源族文件名不应变化')
    assert.equal(Number(opsBucketAfter.count), 1, '源族应只剩被搬走后留下的兄弟行')
    assert.deepEqual(rowsOfFile(path.join(dir, String(opsBucketAfter.file))).map((row) => String(row.id)), [String(opsB.id)], '源族残留了被搬走的行')
    assert.equal(Number(devBucketAfter.count), 3, '目标族应合并成 3 行（2 条种子 + 搬来 1 条）')
    assert.deepEqual(rowsOfFile(path.join(dir, String(devBucketAfter.file))).map((row) => String(row.id)).sort(), ['ex_push', 'ex_sibling', String(opsA.id)].sort(), '目标族行集合不对')
    assert.equal(diskCopiesOf(dir, opsA.id), 1, '被 assign 的行在盘上出现多份（移动不是复制）')
    assert.equal(diskCopiesOf(dir, opsB.id), 1, '兄弟行在盘上出现多份')
    assert.equal(allDiskRows(dir).length, 6, 'assign 是移动，全库行数应保持 6（4 种子 + 2 运维记录）')

    // 两个分类的 `_index` / manifest / 文件三方一致。
    assert.deepEqual(auditTriple(dir), [], '跨分类 assign 后的三方对账')
    for (const [typeId, expectedRows] of [['ty_dev', 4], [OPS_TYPE_ID, 1]]) {
      const index = indexOf(dir, typeId)
      assert.equal(Number(index.total), expectedRows, `${typeId}/_index total 不对`)
      assert.equal(Number(index.unfiled), 0, `${typeId}/_index unfiled 应为 0`)
      assert.equal((index.families || []).reduce((sum, item) => sum + (Number(item.count) || 0), 0), expectedRows, `${typeId}/_index families 合计不对`)
      const bucket = manifestOf(dir).buckets.find((item) => String(item.typeId) === String(typeId) && String(item.family) === '推送')
      const entry = (index.families || []).find((item) => path.basename(String(item.file)) === path.basename(String(bucket.file)))
      assert.ok(entry !== undefined, `${typeId}/_index 缺推送族登记`)
      assert.equal(String(entry.hash), String(bucket.hash), `${typeId} 推送族 _index.hash 与 manifest 不一致`)
      assert.equal(Number(entry.bytes), Number(bucket.bytes), `${typeId} 推送族 _index.bytes 与 manifest 不一致`)
    }

    // 公开计数：开发 4 条可见、运维 1 条可见。
    const listed = new Map(typeTool.execute({ action: 'list' }, AGENT).types.map((type) => [type.name, type.count]))
    assert.equal(listed.get('开发'), 4, 'engram_type list 开发条数不对')
    assert.equal(listed.get('运维'), 1, 'engram_type list 运维条数不对')

    // 读后归属不漂移、不出现重复 id；连读两次不写盘。
    const owner = readRows(dir).find((row) => String(row.id) === String(opsA.id))
    assert.equal(String(owner.typeId), 'ty_dev', `读后归属漂移：${String(owner.typeId)}`)
    assert.equal(owner.family, '推送', '读后族键丢失')
    const afterRead = readRows(dir)
    assert.equal(new Set(afterRead.map((row) => String(row.id))).size, afterRead.length, '读回出现重复 id')
    assertReadsConverge(dir, '跨分类 assign')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ D) engram_review stale 后退回召回 */

test('R8-04) engram_review stale 后召回：生命周期标 stale、族文件与行内 family 不变、三方一致、连读不写盘', () => {
  const dir = canonicalFamilyStore('review-stale-recall')
  try {
    const tools = makeTools(dir)
    const review = toolOf(tools, 'engram_review')
    const recall = toolOf(tools, 'engram_recall')
    const bucketBefore = familyBucket(dir, 'ty_dev', '推送')
    const fileBefore = String(bucketBefore.file)
    const idsBefore = rowsOfFile(path.join(dir, fileBefore)).map((row) => String(row.id)).sort()

    const reviewed = review.execute({ action: 'stale', id: 'ex_push', reason: 'review-due', note: 'R8 复核：口径可能过时' }, AGENT)
    assert.equal(reviewed.action, 'stale')
    assert.equal(reviewed.lifecycle, 'stale', 'review stale 回执的生命周期应为 stale')
    assert.ok(typeof reviewed.staleAt === 'string' && reviewed.staleAt !== '', 'review stale 回执应带 staleAt')

    // 落盘：族文件与族键不变，只加时效字段；G/outcome/hits 不动。
    assert.equal(String(familyBucket(dir, 'ty_dev', '推送').file), fileBefore, 'stale 后族文件被换/改名')
    assert.deepEqual(rowsOfFile(path.join(dir, fileBefore)).map((row) => String(row.id)).sort(), idsBefore, 'stale 后族文件行集合变了')
    const stored = readRows(dir).find((row) => String(row.id) === 'ex_push')
    assert.equal(stored.family, '推送', 'stale 后行内 family 字段丢失')
    assert.ok(typeof stored.stale_at === 'string' && stored.stale_at !== '', 'stale 标记未落库')
    assert.equal(stored.outcome, 'success', 'review 不得改 outcome')
    assert.equal(stored.hits, 2, 'review 不得改 hits')
    assert.equal(stored.G, 0.5, 'review 不得改 G')
    assert.deepEqual(auditTriple(dir), [], 'review stale 后的三方对账')

    // 召回：该证据仍能被召回，并带 stale 生命周期标记（族文件/族键不因 stale 丢失）。
    const recalled = recall.execute({ intent: '推送发布安装一条龙', limit: 8, detail: true }, AGENT)
    const candidate = (recalled.candidates || []).find((item) => (item.evidence || []).some((evidence) => String(evidence.id) === 'ex_push'))
    assert.ok(candidate !== undefined, 'stale 后该经验无法被召回')
    const evidence = candidate.evidence.find((item) => String(item.id) === 'ex_push')
    assert.equal(evidence.stale, true, '召回证据未标记 stale')
    assert.equal(candidate.lifecycle, 'stale', '召回候选生命周期不是 stale')
    assert.ok(typeof candidate.lifecycle_note === 'string' && candidate.lifecycle_note !== '', 'stale 候选应带过时提示语')
    assert.equal(stored.family, '推送', '召回后行内 family 字段不再保真')

    assertReadsConverge(dir, 'review stale')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ E) 迁移 dry-run 幂等 */

test('R8-05) 迁移工具对「已分族 + 外部追加一行」dry-run 幂等：两次 0 写盘（含 mtime）、退出码 0、统计读到追加行', () => {
  const dir = canonicalFamilyStore('migrate-dry-idempotent')
  try {
    const bucket = familyBucket(dir, 'ty_dev', '推送')
    const file = path.join(dir, String(bucket.file))
    const extra = {
      id: 'ex_ext_r8', typeId: 'ty_dev', typeName: '开发', family: '推送',
      intent: 'R8 外部追加一行', action: 'external append one row', context: ['DSH插件', '推送'],
      hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.1,
    }
    fs.appendFileSync(file, `${JSON.stringify(extra)}\n`)
    const appendedContent = fs.readFileSync(file, 'utf8')
    assert.equal(linesOfFile(file).length, 3, '前置：开发/推送 应为 2 条种子 + 1 条外部追加')
    assert.ok(appendedContent.includes('ex_ext_r8'), '前置：外部追加行未写入')

    const before = snapshotTree(dir)
    const firstRun = runMigrate(dir, ['--dry-run'])
    assert.equal(firstRun.status, 0, `dry-run 第一次退出码 ${firstRun.status}：${firstRun.stderr}`)
    assert.ok(firstRun.stdout.includes('经验 5 条'), `dry-run 统计行数不对（应读到外部追加行）：${firstRun.stdout.trim()}`)
    assert.ok(firstRun.stdout.includes('"推送",3'), `dry-run 族分布未体现追加后的推送族：${firstRun.stdout.trim()}`)
    assert.ok(firstRun.stdout.includes('dry-run') && firstRun.stdout.includes('不写盘'), 'dry-run 应明确输出只统计不写盘')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), before), [], 'dry-run 第一次在「已分族 + 外部追加一行」上写盘了')
    assert.equal(fs.readFileSync(file, 'utf8'), appendedContent, 'dry-run 第一次改写了原族文件内容')

    // 幂等：第二次 dry-run 输出与第一次完全一致，仍然 0 写盘。
    const secondRun = runMigrate(dir, ['--dry-run'])
    assert.equal(secondRun.status, 0, `dry-run 第二次退出码 ${secondRun.status}：${secondRun.stderr}`)
    assert.equal(secondRun.stdout, firstRun.stdout, '两次 dry-run 输出不一致（不幂等）')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), before), [], 'dry-run 第二次在「已分族 + 外部追加一行」上写盘了')
    assert.equal(fs.readFileSync(file, 'utf8'), appendedContent, 'dry-run 第二次改写了原族文件内容')

    // 原库仍是「已分族」且没有临时文件残留；追加行留在原文件里等用户决定何时真迁移。
    assert.equal(fs.existsSync(manifestPathOf(dir)), true, 'dry-run 删掉了 manifest')
    assert.equal(manifestOf(dir).layout, LAYOUT, 'dry-run 后布局退化')
    assert.deepEqual(Object.keys(snapshotTree(dir)).filter((rel) => rel.toLowerCase().endsWith('.tmp')), [], 'dry-run 后留下临时文件')
    assert.equal(fs.readFileSync(file, 'utf8').includes('ex_ext_r8'), true, 'dry-run 后外部追加行消失')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
