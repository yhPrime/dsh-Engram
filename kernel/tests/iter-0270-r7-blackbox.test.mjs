/**
 * 0.27.0 P0 分族存储 · 第 7 轮黑盒验收（R7）
 *
 * 定位：R1~R6 已覆盖布局/读写/自愈/锁/迁移主链与大量组合；R7 只做**公开入口的新组合**，
 * 每条用例先把库推到某个「迁移中 / 刚改建」的中间态，再只断言最终落盘事实：
 *
 *  A) 跨分类移动同 id 行（engram_type assign）：源分类同名族被抽空、目标分类同名族已有行时，
 *     manifest / `_index.json` / 族文件三方逐项对账（文件集合、行数、字节、hash、family），
 *     且「移走」必须在盘上真的只留一份——源分类不得残留同名的空族文件；
 *     随后连读两次：行归属不得漂移回旧分类，且第二次读不得再写盘（收敛）。
 *  B) engram_record 一次重记里同时改族 + 改分类（新分类由重记就地创建）+ 改标签：
 *     同一 id 只更新 hits/字段、旧类型只摘行、目标新类型建目录/族文件/索引，
 *     taskIndex / stats / engram_type list 三方同步，读后不漂移。
 *  C) engram_type merge：源/目标存在同名族，且两类族的同名族文件里被外部追加了「同 id 行副本」时，
 *     读路径先去重、merge 再把行合并；合并后 count / bytes / hash 与 _index、manifest 三方一致，
 *     非类型字段一条不改，源目录不残留、无重复行。
 *  D) 迁移工具在「已分族库 + 外部追加行」上的 dry-run 必须 0 写盘：两处已登记族文件各追加一行，
 *     再放一个 manifest 没登记的新族文件——原库内容/大小/mtime 一个都不许变，退出码 0，
 *     且统计必须真的读到追加行（不是空跑）。
 *  E) 删 manifest 后连读 3 次字节收敛：外部追加行 + 未登记新族文件都必须在第一次读重建时归位，
 *     之后两次读文件集合、内容、mtime 全部不变；无 .tmp、无重复行、布局不退化。
 *
 * 纪律：不改 kernel/ui/client 源码；不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp；
 * 所有数据目录在 os.tmpdir()，用例结束即删。族文件路径一律从 manifest.buckets 或 library/ 扫描得到，
 * 不 import familyOf / familyRelPath 等内部实现。
 *
 * Run: node --test kernel/tests/iter-0270-r7-blackbox.test.mjs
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
const AGENT = { agent: { id: 'blackbox-0270-r7' } }
/** 预置的「运维」分类：id 故意排在 ty_dev 之后，用来暴露「自愈扫描顺序决定行归属」的问题。 */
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
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r7-${label}-`))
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
  // 显式空分类「运维」在迁移后应有 created:true 的档案柜目录。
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

function familyFile(dir, typeId, family) {
  const bucket = familyBucket(dir, typeId, family)
  assert.ok(bucket !== undefined, `manifest.buckets 里没有 ${typeId}/${family}`)
  return path.join(dir, String(bucket.file))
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

/* ================================================================ A) 跨分类 assign 三方对账 */

test('R7-01 [缺陷] 跨分类 assign 抽空源分类同名族：源分类不得残留同名的空族文件，读后归属不得回退/反复写盘', () => {
  const dir = canonicalFamilyStore('assign-same-family')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')

    // 目标分类「运维」也有一条同族名（推送）的行，制造「源/目标同名族」。
    const targetRow = record.execute({ intent: '运维自己的推送发布', action: 'ops push', context: ['运维', '推送'], family: '推送', typeName: '运维', outcome: 'success' }, AGENT)
    assert.equal(targetRow.action, 'added')
    assert.ok(familyBucket(dir, OPS_TYPE_ID, '推送') !== undefined, '前置：目标分类应有同名的「推送」族文件')

    const totalBefore = allDiskRows(dir).length
    assert.equal(totalBefore, 5, '前置：4 条种子 + 1 条目标分类行')

    // 把开发/推送 的两条行都 assign 到运维：源分类的「推送」族被抽空。
    for (const id of ['ex_push', 'ex_sibling']) {
      const assigned = typeTool.execute({ action: 'assign', id, name: '运维' }, AGENT)
      assert.equal(assigned.changed, true, `${id} 应改挂成功`)
      assert.equal(assigned.to, '运维')
    }

    // 立刻看盘（不读库，避免读路径自愈掩盖写路径的问题）。
    const problems = auditTriple(dir)
    const devPushBucket = familyBucket(dir, 'ty_dev', '推送')
    if (devPushBucket !== undefined && Number(devPushBucket.count) === 0) problems.push('manifest 仍登记 0 行的 ty_dev/推送 族')
    // 源分类里凡是 manifest 没登记、却有行的族文件 = 幽灵文件（旧族文件没清掉）。
    const declaredFiles = new Set(manifestOf(dir).buckets.map((bucket) => String(bucket.file).replace(/^library\//, '')))
    for (const rel of jsonlFiles(dir)) {
      if (declaredFiles.has(rel)) continue
      const rows = rowsOfFile(path.join(libraryRoot(dir), rel))
      if (rows.length > 0) problems.push(`library/${rel} 是 manifest 未登记却仍有 ${rows.length} 行的幽灵族文件（${rows.map((row) => row.id).join(',')}）`)
    }
    for (const id of ['ex_push', 'ex_sibling']) {
      const copies = diskCopiesOf(dir, id)
      if (copies !== 1) problems.push(`${id} 在盘上有 ${copies} 份（assign 是移动，不是复制）`)
      const inTarget = allDiskRows(dir).some(({ rel, row }) => String(row.id) === id && rel.startsWith(`${OPS_TYPE_ID}/`))
      if (!inTarget) problems.push(`${id} 没有落在目标分类的族文件里`)
    }
    if (allDiskRows(dir).length !== totalBefore) problems.push(`assign 后盘上行数 ${allDiskRows(dir).length} ≠ 移动前 ${totalBefore}`)

    // 读一次：行归属必须是新分类（扫描顺序不得把旧副本当真相）。
    const afterRead = readRows(dir)
    const owner = new Map(afterRead.map((row) => [String(row.id), String(row.typeId)]))
    for (const id of ['ex_push', 'ex_sibling']) {
      if (owner.get(id) !== OPS_TYPE_ID) problems.push(`读一次后 ${id} 归 ${String(owner.get(id))}，期望 ${OPS_TYPE_ID}（被旧副本抢走了归属）`)
    }
    if (new Set(afterRead.map((row) => String(row.id))).size !== afterRead.length) problems.push('读回出现重复 id')
    for (const problem of auditTriple(dir)) problems.push(`读一次后：${problem}`)

    // 收敛：第二次、第三次读不得再写盘（manifest / 族文件 mtime 不变）。
    const settled = snapshotTree(dir)
    readRows(dir)
    readRows(dir)
    const drift = snapshotDiff(snapshotTree(dir), settled)
    if (drift.length > 0) problems.push(`assign 之后连读两次仍写盘（读路径不收敛）：${drift.join(', ')}`)

    assert.deepEqual(problems, [], 'assign 抽空源分类同名族后的三方对账 / 盘上单一副本 / 读后归属')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ B) 重记组合 */

test('R7-02) engram_record 一次重记同时改族+改分类（新分类就地创建）+改标签：同 id 单行、三方同步、读后不漂移', () => {
  const dir = canonicalFamilyStore('record-combo')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')
    const INTENT = '组合重记改族改类'
    const ACTION = 'r7 combo action'

    const first = record.execute({ intent: INTENT, action: ACTION, context: ['DSH插件', '推送'], typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(first.action, 'added')
    const id = first.id
    const devPushBefore = rowsOfFile(familyFile(dir, 'ty_dev', '推送')).map((row) => row.id).sort()
    assert.ok(devPushBefore.includes(id), '前置：首记应落在开发/推送族文件')

    // 一次重记里同时：改族（推送→发布）、改分类（开发→新分类「资料整理」）、改标签（context + labels）。
    const second = record.execute({
      intent: INTENT,
      action: ACTION,
      context: ['DSH插件', '校验'],
      labels: ['验收'],
      family: '发布',
      typeName: '资料整理',
      outcome: 'success',
    }, AGENT)
    assert.equal(second.action, 'updated', '同一做法重记必须就地更新，不得新开一条')
    assert.equal(second.id, id, '重记必须命中同一 id')
    assert.equal(second.typeCreated, true, '重记时新建分类应在回执里标明')
    assert.equal(second.hits, 2, '重记后 hits 应为 2')

    const store = readRows(dir)
    assert.equal(store.length, 5, `全库应仍是 5 条（4 种子 + 1 本条），实际 ${store.length}`)
    const row = store.find((item) => String(item.id) === String(id))
    assert.ok(row !== undefined, '重记后的行不见了')
    assert.equal(row.hits, 2)
    assert.equal(row.family, '发布', '显式族未覆盖')
    assert.equal(row.typeName, '资料整理', '分类未改挂到新分类')
    assert.notEqual(String(row.typeId), 'ty_dev', '行仍挂在旧分类')
    assert.deepEqual(row.context, ['DSH插件', '校验', '验收'], 'context 应替换、labels 应追加且去重')

    // 旧分类的族文件只摘行（兄弟行保留），新分类建目录 + 族文件 + 索引。
    const devPushAfter = rowsOfFile(familyFile(dir, 'ty_dev', '推送')).map((row) => row.id).sort()
    assert.equal(devPushAfter.includes(id), false, '旧分类的族文件里仍留着被移走的行')
    assert.deepEqual(devPushAfter, ['ex_push', 'ex_sibling'], '旧分类的兄弟行不应被这次重记改动')
    assert.equal(jsonlFiles(dir).filter((rel) => rel.startsWith(`${String(row.typeId)}/`)).length, 1, '新分类应只有 1 个族文件')
    assert.equal(rowsOfFile(familyFile(dir, String(row.typeId), '发布')).map((item) => item.id).join(','), String(id))
    assert.equal(indexOf(dir, String(row.typeId)).created, undefined, '有行的新分类不得带 created:true')

    // taskIndex：同一「同做法键」只能挂新分类（旧分类不得残留映射）。
    const manifest = manifestOf(dir)
    const newTypeId = String(row.typeId)
    const keyOf = (row) => {
      const action = String(row.action || '').trim().toLowerCase()
      return crypto.createHash('sha1').update(`${String(row.intent)}\u0000${action}`).digest('hex').slice(0, 16)
    }
    const key = keyOf(row)
    assert.equal(String(manifest.taskIndex[key] || ''), newTypeId, `taskIndex 里该键应只挂新分类，实际 ${String(manifest.taskIndex[key])}`)
    // stats / list：旧分类减一、新分类加一（开发 3 条：ex_push/ex_sibling/ex_verify）。
    assert.equal(Number(manifest.stats.byType.ty_dev.count), 3, '旧分类 stats.count 未减一')
    assert.equal(Number(manifest.stats.byType[newTypeId].count), 1, '新分类 stats.count 未加一')
    const list = typeTool.execute({ action: 'list' }, AGENT)
    const listed = new Map(list.types.map((type) => [type.name, type.count]))
    assert.equal(listed.get('开发'), 3, 'engram_type list 的开发条数不对')
    assert.equal(listed.get('资料整理'), 1, 'engram_type list 的新分类条数不对')

    assert.deepEqual(auditTriple(dir), [], '重记组合后的三方对账')
    assert.equal(diskCopiesOf(dir, id), 1, '被移走的行在盘上不得有第二份')
    const settled = snapshotTree(dir)
    readRows(dir)
    assert.deepEqual(snapshotDiff(snapshotTree(dir), settled), [], '重记之后读一次不应再写盘')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ C) merge 同名族 + 同 id 副本 */

test('R7-03) engram_type merge 同名族：同名族文件里的同 id 行副本先去重，合并后 count/bytes/hash 三方一致、字段保真', () => {
  const dir = canonicalFamilyStore('merge-same-family-dups')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')

    // 目标分类（开发）与源分类（运维）各造同名族「校验」「未分族」「编写」的行。
    const opsVerify = record.execute({ intent: '运维巡检校验', action: 'run check', context: ['运维', '校验'], family: '校验', typeName: '运维', outcome: 'success' }, AGENT)
    const opsWrite = record.execute({ intent: '运维写手册', action: 'write runbook', context: ['运维', '编写'], family: '编写', typeName: '运维', outcome: 'success' }, AGENT)
    const opsUnfiled = record.execute({ intent: '运维无族做法', action: '做运维无族', context: ['运维'], typeName: '运维', outcome: 'success' }, AGENT)
    const devVerify = record.execute({ intent: '开发校验加严', action: 'npm test --strict', context: ['DSH插件', '校验'], family: '校验', typeName: '开发', outcome: 'success' }, AGENT)

    // 外部追加：把两条行分别复制进另一个分类的同名族文件（同 id 副本，模拟 Git 合并取错一边 / 手改复制）。
    const devVerifyFile = familyFile(dir, 'ty_dev', '校验')
    const opsVerifyFile = familyFile(dir, OPS_TYPE_ID, '校验')
    const devVerifyRow = rowsOfFile(devVerifyFile).find((row) => row.id === devVerify.id)
    const opsVerifyRow = rowsOfFile(opsVerifyFile).find((row) => row.id === opsVerify.id)
    fs.appendFileSync(opsVerifyFile, `${JSON.stringify(devVerifyRow)}\n`)
    fs.appendFileSync(devVerifyFile, `${JSON.stringify(opsVerifyRow)}\n`)
    assert.equal(linesOfFile(devVerifyFile).length, 3, '前置：开发/校验 被追加了一份同 id 副本')
    assert.equal(linesOfFile(opsVerifyFile).length, 2, '前置：运维/校验 被追加了一份同 id 副本')

    // 读一次：同 id 只算一条，盘上收敛（追加副本按归属淘汰）。
    const healed = readRows(dir)
    assert.equal(healed.length, 8, `去重后应 8 条（4 种子 + 4 新记录），实际 ${healed.length}`)
    assert.equal(new Set(healed.map((row) => String(row.id))).size, 8, '去重后仍有重复 id')
    assert.equal(linesOfFile(devVerifyFile).length, 2, '读自愈后开发/校验 应只剩 2 行')
    assert.equal(linesOfFile(opsVerifyFile).length, 1, '读自愈后运维/校验 应只剩 1 行')

    // 合并前快照：非类型字段必须一条不改（family 也不该被 merge 改）。
    const stripType = (row) => {
      const copy = { ...row }
      delete copy.typeId
      delete copy.typeName
      return JSON.stringify(copy)
    }
    const beforeById = new Map(healed.map((row) => [String(row.id), stripType(row)]))

    const merged = typeTool.execute({ action: 'merge', names: ['运维'], newName: '开发' }, AGENT)
    assert.equal(merged.action, 'merge')
    assert.equal(merged.moved, 3, '源分类 3 条经验应全部改挂目标')
    assert.equal(merged.removed, 1)
    assert.equal(typeDirNames(dir).includes(OPS_TYPE_ID), false, '被合并的源分类目录未清理')

    // 三方对账：合并后的 count/bytes/hash 必须与文件实际字节一致。
    assert.deepEqual(auditTriple(dir), [], '同名族合并后的三方对账')
    const verifyBucket = familyBucket(dir, 'ty_dev', '校验')
    assert.equal(Number(verifyBucket.count), 3, '目标「校验」族应有 3 行（ex_verify + devVerify + opsVerify）')
    const verifyRows = rowsOfFile(path.join(dir, String(verifyBucket.file)))
    assert.deepEqual(verifyRows.map((row) => row.id).sort(), ['ex_verify', devVerify.id, opsVerify.id].sort(), '目标「校验」族行集合不对')
    assert.equal(new Set(verifyRows.map((row) => row.id)).size, 3, '目标「校验」族出现重复行')
    assert.equal(sha1(fs.readFileSync(path.join(dir, String(verifyBucket.file)), 'utf8')), String(verifyBucket.hash), '目标「校验」族 hash 未按合并后的内容重算')
    const verifyIndexEntry = indexOf(dir, 'ty_dev').families.find((item) => path.basename(String(item.file)) === path.basename(String(verifyBucket.file)))
    assert.ok(verifyIndexEntry !== undefined, '_index 缺目标「校验」族登记')
    assert.equal(Number(verifyIndexEntry.count), 3)
    assert.equal(Number(verifyIndexEntry.bytes), Number(verifyBucket.bytes))
    assert.equal(String(verifyIndexEntry.hash), String(verifyBucket.hash))

    // 其他同名族：未分族 1 行、编写 1 行（源分类独有族落到目标目录）；总行数不变、无重复。
    assert.equal(Number(familyBucket(dir, 'ty_dev', '未分族').count), 1, '「未分族」族合并后行数不对')
    assert.equal(Number(familyBucket(dir, 'ty_dev', '编写').count), 1, '源分类独有族未落到目标分类')
    const after = readRows(dir)
    assert.equal(after.length, 8, '合并后总行数变化')
    assert.equal(new Set(after.map((row) => String(row.id))).size, 8, '合并后出现重复 id')
    assert.equal(after.some((row) => String(row.typeId) === OPS_TYPE_ID), false, '合并后仍有行挂在源分类')
    for (const row of after) {
      assert.equal(beforeById.get(String(row.id)), stripType(row), `合并改动了 ${row.id} 的非类型字段`)
    }
    assert.equal(allDiskRows(dir).length, 8, '盘上行数 ≠ 8（幽灵文件/重复行）')
    assert.deepEqual(auditTriple(dir), [], '连读后的三方对账')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ D) 迁移 dry-run 0 写盘 */

test('R7-04) 迁移 dry-run：已分族库 + 两处外部追加行 + 一个未登记新族文件，必须 0 写盘且统计含追加行', () => {
  const dir = canonicalFamilyStore('dryrun-append-multi')
  try {
    const extra = (id, typeId, typeName, family, intent) => ({
      id, typeId, typeName, family, intent, action: '外部追加', context: ['DSH插件'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.1,
    })
    // 1) 两处已登记族文件各追加一行（manifest 计数/hash 全部变陈旧）。
    fs.appendFileSync(familyFile(dir, 'ty_dev', '推送'), `${JSON.stringify(extra('ex_ext_push', 'ty_dev', '开发', '推送', '外部追加推送'))}\n`)
    fs.appendFileSync(familyFile(dir, 'ty_office', '编写'), `${JSON.stringify(extra('ex_ext_office', 'ty_office', '办公', '编写', '外部追加编写'))}\n`)
    // 2) 放一个 manifest 完全没登记的新族文件。
    const newFamilyFile = path.join(libraryRoot(dir), 'ty_office', '外部追加~deadbeef.jsonl')
    fs.writeFileSync(newFamilyFile, `${JSON.stringify(extra('ex_ext_new', 'ty_office', '办公', '外部追加', '外部追加新族'))}\n`)

    const before = snapshotTree(dir)
    const result = runMigrate(dir, ['--dry-run'])
    assert.equal(result.status, 0, `dry-run 退出码 ${result.status}：${result.stderr}`)
    const changed = snapshotDiff(snapshotTree(dir), before)
    assert.deepEqual(changed, [], `dry-run 在「已分族库 + 外部追加行」上写盘了：${changed.join(', ')}`)
    assert.equal(fs.existsSync(newFamilyFile), true, 'dry-run 删掉了未登记的新族文件')
    assert.equal(fs.readFileSync(newFamilyFile, 'utf8'), `${JSON.stringify(extra('ex_ext_new', 'ty_office', '办公', '外部追加', '外部追加新族'))}\n`, 'dry-run 改写了未登记的新族文件')

    // dry-run 必须真的读到追加行（7 条），而不是因为读失败退化成空跑。
    assert.ok(result.stdout.includes('经验 7 条'), `dry-run 统计行数不对：${result.stdout.trim()}`)
    assert.ok(result.stdout.includes('外部追加'), `dry-run 族分布里没有新族「外部追加」：${result.stdout.trim()}`)
    assert.ok(result.stdout.includes('dry-run'), 'dry-run 应明确输出只统计不写盘')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ E) 删 manifest 连读 3 次收敛 */

test('R7-05) 删 manifest 后连读 3 次：外部追加行与未登记新族文件归位，文件集合/内容/mtime 逐次收敛', () => {
  const dir = canonicalFamilyStore('manifest-deleted-converge')
  try {
    const extra = (id, typeId, typeName, family, intent) => ({
      id, typeId, typeName, family, intent, action: '外部追加', context: ['DSH插件'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.1,
    })
    fs.appendFileSync(familyFile(dir, 'ty_dev', '推送'), `${JSON.stringify(extra('ex_ext_push', 'ty_dev', '开发', '推送', '外部追加推送'))}\n`)
    fs.appendFileSync(familyFile(dir, 'ty_office', '编写'), `${JSON.stringify(extra('ex_ext_office', 'ty_office', '办公', '编写', '外部追加编写'))}\n`)
    const unregistered = path.join(libraryRoot(dir), 'ty_office', '外部追加~deadbeef.jsonl')
    fs.writeFileSync(unregistered, `${JSON.stringify(extra('ex_ext_new', 'ty_office', '办公', '外部追加', '外部追加新族'))}\n`)
    fs.rmSync(manifestPathOf(dir), { force: true })

    const reads = []
    for (let index = 0; index < 3; index += 1) {
      const rows = readRows(dir)
      reads.push({ ids: rows.map((row) => String(row.id)).sort(), snap: snapshotTree(dir) })
    }

    // 三次读到的行必须一致，且包含外部追加的三条（一条不丢、不重复）。
    const expected = ['ex_ext_new', 'ex_ext_office', 'ex_ext_push', 'ex_office', 'ex_push', 'ex_sibling', 'ex_verify'].sort()
    for (const [index, read] of reads.entries()) {
      assert.deepEqual(read.ids, expected, `第 ${index + 1} 次读到的行集合不对`)
    }
    // 第一次读重建归位后，第二次/第三次读不得再改动任何文件（含 manifest 与未登记族文件的改名/删除）。
    assert.deepEqual(snapshotDiff(reads[1].snap, reads[0].snap), [], '第二次读仍在写盘（文件集合/内容/mtime 有变化）')
    assert.deepEqual(snapshotDiff(reads[2].snap, reads[1].snap), [], '第三次读仍在写盘（文件集合/内容/mtime 有变化）')

    assert.equal(fs.existsSync(manifestPathOf(dir)), true, '第一次读应重建 manifest')
    const manifest = manifestOf(dir)
    assert.equal(manifest.layout, LAYOUT, '重建后布局退化')
    assert.equal(Number(manifest.schema), SCHEMA, '重建后 schema 退化')
    assert.deepEqual(auditTriple(dir), [], '重建后的三方对账')
    // 未登记的新族文件必须按行内 family 归位成规范文件名，旧名字不得残留。
    assert.equal(fs.existsSync(unregistered), false, '未登记的新族文件未归位（旧文件名仍在）')
    assert.ok(familyBucket(dir, 'ty_office', '外部追加') !== undefined, '新族「外部追加」未被 manifest 登记')
    const tmpLeft = Object.keys(snapshotTree(dir)).filter((rel) => rel.toLowerCase().endsWith('.tmp'))
    assert.deepEqual(tmpLeft, [], `读重建后残留临时文件：${tmpLeft.join(', ')}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ F) created 标记口径 */

test('R7-06 [缺陷] created 只属于「没有族文件的显式空分类」：写入第一行后必须摘掉，重新抽空后才恢复', () => {
  const dir = canonicalFamilyStore('created-flag')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')
    const indexFile = path.join(libraryRoot(dir), OPS_TYPE_ID, '_index.json')
    assert.equal(JSON.parse(fs.readFileSync(indexFile, 'utf8')).created, true, '前置：运维是显式空分类，带 created:true')

    const createdRow = record.execute({ intent: '运维首条做法', action: 'first ops action', context: ['运维', '推送'], family: '推送', typeName: '运维', outcome: 'success' }, AGENT)
    assert.equal(createdRow.action, 'added')
    const filled = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
    assert.equal(filled.total, 1, '前置：运维分类应有 1 行')
    assert.equal(filled.created, undefined, '分类已经有行，_index.created 必须摘掉（否则与「空分类」语义矛盾）')

    // 把这一行再改挂回开发：运维重新变空，此时才应该恢复 created:true（档案柜）。
    const moved = typeTool.execute({ action: 'assign', id: createdRow.id, name: '开发' }, AGENT)
    assert.equal(moved.changed, true)
    const emptied = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
    assert.equal(emptied.total, 0, '运维分类应回到 0 行')
    assert.deepEqual(emptied.families, [], '空分类的 families 应为空')
    assert.equal(emptied.created, true, '被抽空的显式分类应恢复 created:true（档案柜）')
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), OPS_TYPE_ID)), true, '档案柜目录不得被删')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
