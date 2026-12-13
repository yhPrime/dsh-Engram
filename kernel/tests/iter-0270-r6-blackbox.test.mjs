/**
 * 0.27.0 P0 分族存储 · 第 6 轮黑盒验收（R6）
 *
 * 定位：R1~R5 已覆盖布局/读写/自愈/锁/迁移主链。R6 只挑**公开入口的新组合**，
 * 每条用例都从真实公开入口把库推到某个「迁移中」的中间态，再只断言最终落盘事实：
 *
 *  A) 同一分类内族名迁移：记录时按动作标签推导 → 显式 family 改写 → 显式改回推导值；
 *     以及「更新时省略 family」的边界（R4 口径：更新不覆盖显式族）。
 *  B) 跨分类 assign：源分类同名族仍有兄弟行、目标分类已有同名族时，族文件归属与清理。
 *  C) engram_review retire / revive：退休与复活必须写回原族文件（路径/计数不变、兄弟族不动）。
 *  D) engram_type merge：源分类与目标分类存在同名族（校验 / 未分族）时，目标族名保留、行合并去重、
 *     源目录清理。
 *  E) 迁移工具：已分族库 --dry-run 必须 0 写盘（含「提交态陈旧」与「遗留 .tmp」两种真实中间态）；
 *     缺 manifest / manifest 损坏时退出码 2 且不写盘。
 *
 * 约束：不改 kernel/ui/client 源码；不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp；
 * 所有数据目录在 os.tmpdir()，用例结束即删。族文件路径一律从 manifest.buckets 或 library/ 扫描得到，
 * 不 import familyOf / familyRelPath 等内部实现。
 *
 * Run: node --test kernel/tests/iter-0270-r6-blackbox.test.mjs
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
const AGENT = { agent: { id: 'blackbox-0270-r6' } }

/** 旧布局种子：两个业务分类、三个族；迁移后才成为「已分族库」。 */
function seedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
    experiences: [
      { id: 'ex_push', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], hits: 2, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.5 },
      { id: 'ex_verify', typeId: 'ty_dev', typeName: '开发', family: '校验', intent: '跑测试校验契约', action: 'npm test', context: ['DSH插件', '校验'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.4 },
      { id: 'ex_office', typeId: 'ty_office', typeName: '办公', family: '编写', intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.2 },
    ],
  }
}

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r6-${label}-`))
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

function migrateReport(stdout) {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  assert.ok(start >= 0 && end > start, `迁移输出里没有一致性报告 JSON：${String(stdout).slice(0, 200)}`)
  return JSON.parse(stdout.slice(start, end + 1))
}

/**
 * 真实用户路径的「已分族库」：先按旧布局落库，再跑一次真迁移。
 * 迁移会把行规整成写路径的 canonical 形状（GOutcome/GSource 等派生字段落盘），
 * 这样后续局部写/全量写的字节稳定性断言才是在测布局行为，而不是在测夹具。
 */
function canonicalFamilyStore(label) {
  const dir = tempDir(label)
  writeStore(dir, seedStore())
  const result = runMigrate(dir)
  assert.equal(result.status, 0, `夹具迁移失败（${result.status}）：${result.stderr}`)
  const report = migrateReport(result.stdout)
  assert.equal(report.problemsCount, 0, `夹具迁移一致性校验有差异：${JSON.stringify(report.problems)}`)
  assert.equal(readStore(dir).experiences.length, 3, '夹具迁移后行数不对')
  return dir
}

/* ---------------------------------------------------------------- 落盘事实读取 */

function libraryRoot(dir) {
  return path.join(dir, 'library')
}

function manifestPathOf(dir) {
  return path.join(dir, 'manifest.json')
}

function manifestOf(dir) {
  return JSON.parse(fs.readFileSync(manifestPathOf(dir), 'utf8'))
}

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
    for (const name of names) if (name.endsWith('.jsonl')) out.push(`${typeDir}/${name}`)
  }
  return out.sort()
}

function linesOfFile(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

function rowsOfFile(file) {
  return linesOfFile(file).map((line) => JSON.parse(line))
}

function indexOf(dir, typeDir) {
  return JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), typeDir, '_index.json'), 'utf8'))
}

function typeMetaOf(dir, typeDir) {
  return JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), typeDir, '_type.json'), 'utf8'))
}

/** 从 manifest.buckets 取某个 (typeId, family) 的族文件绝对路径；不猜文件名。 */
function familyBucket(dir, typeId, family) {
  return manifestOf(dir).buckets.find((bucket) => String(bucket.typeId) === String(typeId) && String(bucket.family) === String(family))
}

function familyFile(dir, typeId, family) {
  const bucket = familyBucket(dir, typeId, family)
  assert.ok(bucket !== undefined, `manifest.buckets 里没有 ${typeId}/${family}`)
  return path.join(dir, String(bucket.file))
}

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex')
}

function byId(rows) {
  return new Map(rows.map((row) => [String(row.id), row]))
}

/** 递归字节快照：相对路径 → sha256。 */
function snapshotTree(dir) {
  const out = {}
  const walk = (current, rel) => {
    for (const name of fs.readdirSync(current).sort()) {
      const full = path.join(current, name)
      const relPath = rel === '' ? name : `${rel}/${name}`
      if (fs.statSync(full).isDirectory()) walk(full, relPath)
      else out[relPath] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
    }
  }
  walk(dir, '')
  return out
}

function snapshotDiff(actual, expected) {
  const keys = [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort()
  return keys.filter((key) => actual[key] !== expected[key])
}

function assertSnapshotsEqual(actual, expected, label = '') {
  const changed = snapshotDiff(actual, expected)
  assert.deepEqual(changed, [], `${label} 文件集合/字节变化：${changed.join(', ')}`)
}

/**
 * 分族终态自洽：manifest.buckets ↔ 实际族文件 ↔ 各分类 _index/_type 四处对齐。
 * 与 R1~R5 的同类断言不同的是：这里额外核对「族文件行数 = 该分类实际行数」，
 * 以及 unfiled 计数，专门服务 assign / merge / 复核 后族文件归属的验收。
 */
function assertLayoutConsistent(dir, label = '') {
  const manifest = manifestOf(dir)
  assert.equal(manifest.layout, LAYOUT, `${label} manifest.layout 不是 family`)
  assert.equal(manifest.schema, SCHEMA, `${label} manifest.schema 不是 ${SCHEMA}`)
  const declaredFiles = manifest.buckets.map((bucket) => String(bucket.file).replace(/^library\//, '')).sort()
  assert.deepEqual(declaredFiles, jsonlFiles(dir), `${label} manifest.buckets 与 library/ 实际族文件不一致`)
  const typeNameById = new Map((manifest.types || []).map((type) => [String(type.id), String(type.name || '')]))
  let total = 0
  for (const bucket of manifest.buckets) {
    const file = path.join(dir, String(bucket.file))
    const text = fs.readFileSync(file, 'utf8')
    const lines = linesOfFile(file)
    assert.equal(lines.length, Number(bucket.count), `${label} ${bucket.file} 行数 ≠ bucket.count`)
    assert.equal(Buffer.byteLength(text, 'utf8'), Number(bucket.bytes), `${label} ${bucket.file} 字节 ≠ bucket.bytes`)
    assert.equal(sha1(text), String(bucket.hash), `${label} ${bucket.file} hash ≠ 实际文件 sha1`)
    total += lines.length
    const typeDir = String(bucket.file).split('/')[1]
    assert.ok(typeNameById.has(typeDir), `${label} ${bucket.file} 的目录 ${typeDir} 不在 manifest.types 里`)
    assert.equal(typeMetaOf(dir, typeDir).name, typeNameById.get(typeDir), `${label} ${typeDir}/_type.json 名字与 manifest.types 不符`)
    const index = indexOf(dir, typeDir)
    const entry = (Array.isArray(index.families) ? index.families : [])
      .find((item) => path.basename(String(item.file)) === path.basename(String(bucket.file)))
    assert.ok(entry !== undefined, `${label} ${typeDir}/_index.json 缺 ${bucket.file} 的登记`)
    assert.equal(Number(entry.count), lines.length, `${label} ${typeDir}/_index.json 中 ${path.basename(String(bucket.file))} count 不符`)
    assert.equal(String(entry.hash), String(bucket.hash), `${label} ${typeDir}/_index.json 中 ${path.basename(String(bucket.file))} hash 不符`)
  }
  assert.equal(
    manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0),
    total,
    `${label} manifest.buckets 声明总数 ≠ 实际行数`,
  )
  for (const typeDir of typeDirNames(dir)) {
    assert.ok(typeNameById.has(typeDir), `${label} library/${typeDir} 是 manifest.types 之外的幽灵目录`)
    const typeLineCount = jsonlFiles(dir)
      .filter((rel) => rel.startsWith(`${typeDir}/`))
      .reduce((sum, rel) => sum + linesOfFile(path.join(dir, 'library', rel)).length, 0)
    const index = indexOf(dir, typeDir)
    assert.equal(Number(index.total), typeLineCount, `${label} ${typeDir}/_index.json total ≠ 该分类行数`)
    const families = Array.isArray(index.families) ? index.families : []
    assert.equal(families.reduce((sum, item) => sum + (Number(item.count) || 0), 0), typeLineCount, `${label} ${typeDir}/_index.json families 合计 ≠ 该分类行数`)
    const unfiled = families.filter((item) => item.family === '未分族').reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    assert.equal(Number(index.unfiled), unfiled, `${label} ${typeDir}/_index.json unfiled 不符`)
  }
}

function recallEvidenceIds(recallOut) {
  const ids = new Set()
  for (const candidate of recallOut.candidates || []) {
    for (const evidence of candidate.evidence || []) ids.add(String(evidence.id))
  }
  return ids
}

/* ================================================================ A) 同分类族名迁移 */

test('R6-01) 同分类族名往返：动作标签推导 → 显式族 → 显式改回推导值，族文件随之迁移且旧文件清理', () => {
  const dir = canonicalFamilyStore('family-roundtrip')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')

    // 第一跳：不给 family，族由 context 里的动作标签「推送」推导。
    const first = record.execute({ intent: '族名往返任务', action: '往返做法', context: ['DSH插件', '推送'], typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(first.action, 'added')
    const afterFirst = byId(readStore(dir).experiences)
    assert.equal(afterFirst.get(first.id).family, '推送', '动作标签推导族未落盘')
    assert.ok(rowsOfFile(familyFile(dir, 'ty_dev', '推送')).some((row) => row.id === first.id), '推导族文件里没有新行')

    // 第二跳：显式 family 覆盖推导值，行搬到「发布」族文件。
    const second = record.execute({ intent: '族名往返任务', action: '往返做法', context: ['DSH插件', '推送'], family: '发布', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(second.action, 'updated')
    assert.equal(second.id, first.id, '同做法重记不应新开行')
    assert.equal(byId(readStore(dir).experiences).get(first.id).family, '发布', '显式 family 未覆盖推导族')
    const publishedPath = familyFile(dir, 'ty_dev', '发布')
    assert.ok(rowsOfFile(publishedPath).some((row) => row.id === first.id), '显式族文件里没有改族后的行')
    assert.equal(rowsOfFile(familyFile(dir, 'ty_dev', '推送')).some((row) => row.id === first.id), false, '旧推导族文件里仍留着该行')

    // 第三跳：显式给回「推导值」——公开入口下唯一能“改回”推导族的方式（空 family 被视为省略）。
    const third = record.execute({ intent: '族名往返任务', action: '往返做法', context: ['DSH插件', '推送'], family: '推送', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(third.action, 'updated')
    assert.equal(third.id, first.id)
    const afterThird = byId(readStore(dir).experiences).get(first.id)
    assert.equal(afterThird.family, '推送', '显式改回推导值后族名不对')
    assert.equal(afterThird.hits, 3, '三次重记后 hits 应为 3')
    assert.equal(fs.existsSync(publishedPath), false, '改回后旧「发布」族文件应被清理')
    assert.equal(familyBucket(dir, 'ty_dev', '发布'), undefined, 'manifest 仍登记已清空的「发布」族')
    const pushRows = rowsOfFile(familyFile(dir, 'ty_dev', '推送'))
    assert.deepEqual(pushRows.map((row) => row.id).sort(), ['ex_push', first.id].sort(), '改回后「推送」族文件行集合不对')
    assert.equal(new Set(pushRows.map((row) => row.id)).size, 2, '改回后「推送」族文件出现重复行')

    // 边界：更新时省略 family 不会把行再改回按新动作标签推导（R4 口径：更新不覆盖显式族）。
    const fourth = record.execute({ intent: '族名往返任务', action: '往返做法', context: ['DSH插件', '校验'], typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(fourth.action, 'updated')
    const afterFourth = byId(readStore(dir).experiences).get(first.id)
    assert.equal(afterFourth.family, '推送', '更新时省略 family 不应重推导覆盖已有族')
    assert.deepEqual(afterFourth.context, ['DSH插件', '校验'], '更新时 context 应按入参替换')
    assert.equal(afterFourth.hits, 4)
    assert.equal(familyBucket(dir, 'ty_dev', '校验').count, 1, '省略 family 不应把行拆到「校验」族')
    assert.equal(familyBucket(dir, 'ty_dev', '推送').count, 2, '省略 family 后行应仍在原族文件')
    assertLayoutConsistent(dir, '族名往返')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ B) 跨分类 assign */

test('R6-02) 跨分类 assign：源分类同名族保留兄弟行、目标分类同名族合并，清空后才删文件/目录不残留', () => {
  const dir = canonicalFamilyStore('assign-ownership')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')

    const opsType = typeTool.execute({ action: 'create', name: '运维' }, AGENT)
    assert.equal(opsType.action, 'create')
    const opsTypeId = String(opsType.typeId)
    // 源分类「开发/推送」的第二个兄弟行：assign 走掉一条后，族文件必须保留、计数减一。
    const sibling = record.execute({ intent: '第二条推送做法', action: 'git push --tags', context: ['DSH插件', '推送'], family: '推送', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(sibling.action, 'added')
    // 目标分类已有同名「校验」族：assign 进来的行不能污染/重写它。
    const opsVerify = record.execute({ intent: '运维校验做法', action: 'run check', context: ['运维', '校验'], family: '校验', typeName: '运维', outcome: 'success' }, AGENT)
    assert.equal(opsVerify.action, 'added')

    const devVerifyPath = familyFile(dir, 'ty_dev', '校验')
    const devPushPath = familyFile(dir, 'ty_dev', '推送')
    const opsVerifyPath = familyFile(dir, opsTypeId, '校验')
    const officeWritePath = familyFile(dir, 'ty_office', '编写')
    const devVerifyBytes = fs.readFileSync(devVerifyPath)
    const opsVerifyBytes = fs.readFileSync(opsVerifyPath)
    const officeWriteBytes = fs.readFileSync(officeWritePath)

    const first = typeTool.execute({ action: 'assign', id: 'ex_push', name: '运维' }, AGENT)
    assert.equal(first.changed, true)
    assert.equal(first.from, '开发')
    assert.equal(first.to, '运维')
    const afterFirst = byId(readStore(dir).experiences)
    assert.equal(afterFirst.get('ex_push').typeId, String(opsType.typeId), 'assign 后 typeId 未改挂')
    assert.equal(afterFirst.get('ex_push').family, '推送', 'assign 不应改族名')
    const devPush = familyBucket(dir, 'ty_dev', '推送')
    assert.ok(devPush !== undefined, '源分类「推送」族仍有兄弟行，族文件/登记不应消失')
    assert.equal(Number(devPush.count), 1, '源分类「推送」族计数应为 1（兄弟行）')
    assert.deepEqual(rowsOfFile(familyFile(dir, 'ty_dev', '推送')).map((row) => row.id), [sibling.id], '源分类「推送」族里剩的行不对')
    assert.equal(Number(familyBucket(dir, opsTypeId, '推送').count), 1, '目标分类应新建「推送」族文件并登记 1 行')
    assert.deepEqual(rowsOfFile(familyFile(dir, opsTypeId, '推送')).map((row) => row.id), ['ex_push'])
    assert.deepEqual(fs.readFileSync(devVerifyPath), devVerifyBytes, 'assign 不应改动源分类的其他族文件')
    assert.deepEqual(fs.readFileSync(opsVerifyPath), opsVerifyBytes, 'assign 不应改写目标分类里同名但无关的族文件')
    assert.deepEqual(fs.readFileSync(officeWritePath), officeWriteBytes, 'assign 不应触碰其他分类')
    assertLayoutConsistent(dir, 'assign 第一条后')

    // 第二条也走掉：源分类「推送」族文件清空 → 文件与 _index 登记一并清理，但分类目录保留（还有校验族）。
    const second = typeTool.execute({ action: 'assign', id: sibling.id, name: '运维' }, AGENT)
    assert.equal(second.changed, true)
    assert.equal(familyBucket(dir, 'ty_dev', '推送'), undefined, '源分类「推送」族清空后 manifest 仍登记')
    assert.deepEqual(
      jsonlFiles(dir).filter((rel) => rel.startsWith('ty_dev/')),
      [`ty_dev/${path.basename(devVerifyPath)}`],
      '源分类「推送」族清空后应只剩「校验」族文件',
    )
    assert.equal(fs.existsSync(devPushPath), false, '源分类清空的族文件未删除')
    assert.equal(typeDirNames(dir).includes('ty_dev'), true, '源分类仍有校验族，目录不应被删')
    assert.equal(Number(familyBucket(dir, opsTypeId, '推送').count), 2, '目标分类「推送」族应有两条')
    const targetRows = rowsOfFile(familyFile(dir, opsTypeId, '推送')).map((row) => row.id).sort()
    assert.deepEqual(targetRows, ['ex_push', sibling.id].sort(), '目标族文件行集合不对')
    assert.equal(new Set(targetRows).size, 2, '目标族文件出现重复行')
    assert.deepEqual(fs.readFileSync(opsVerifyPath), opsVerifyBytes, '第二次 assign 仍不应改写目标分类的「校验」族')
    assertLayoutConsistent(dir, 'assign 两条后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ C) 复核与族文件 */

test('R6-03) engram_review retire/revive：写回原族文件、族路径与计数不变、兄弟族字节不动、退休行不出现在召回/due', () => {
  const dir = canonicalFamilyStore('review-family')
  try {
    const tools = makeTools(dir)
    const review = toolOf(tools, 'engram_review')
    const recall = toolOf(tools, 'engram_recall')

    const pushPath = familyFile(dir, 'ty_dev', '推送')
    const verifyPath = familyFile(dir, 'ty_dev', '校验')
    const verifyBytes = fs.readFileSync(verifyPath)
    const pushBucketBefore = familyBucket(dir, 'ty_dev', '推送')
    const familyFilesBefore = jsonlFiles(dir)

    const retired = review.execute({ action: 'retire', id: 'ex_push', note: 'R6 退休' }, AGENT)
    assert.equal(retired.lifecycle, 'retired')
    assert.equal(familyFile(dir, 'ty_dev', '推送'), pushPath, '退休后族文件路径不应变化（族键没变）')
    assert.deepEqual(jsonlFiles(dir), familyFilesBefore, '退休不应新增/删除族文件')
    const pushBucketAfter = familyBucket(dir, 'ty_dev', '推送')
    assert.equal(Number(pushBucketAfter.count), Number(pushBucketBefore.count), '退休不应改变族文件行数')
    assert.equal(sha1(fs.readFileSync(pushPath, 'utf8')), String(pushBucketAfter.hash), '退休后 manifest hash 未对齐族文件')
    const retiredRowInFile = rowsOfFile(pushPath).find((row) => row.id === 'ex_push')
    assert.ok(retiredRowInFile !== undefined, '退休行不应从族文件里消失')
    assert.ok(typeof retiredRowInFile.retired_at === 'string' && retiredRowInFile.retired_at !== '', '退休状态未写回族文件')
    assert.equal(retiredRowInFile.family, '推送', '退休不应改族名')
    assert.deepEqual(fs.readFileSync(verifyPath), verifyBytes, '退休一个族不应改写兄弟族文件字节')
    assert.equal(recallEvidenceIds(recall.execute({ intent: '推送发布安装一条龙', limit: 8, all: true }, AGENT)).has('ex_push'), false, '退休行不应再被召回')
    const dueAfterRetire = review.execute({ action: 'due', limit: 50 }, AGENT)
    assert.equal((dueAfterRetire.rows || []).some((row) => String(row.id) === 'ex_push'), false, '退休行不应出现在 due 清单')
    assertLayoutConsistent(dir, '退休后')

    const revived = review.execute({ action: 'revive', id: 'ex_push', note: 'R6 复活' }, AGENT)
    assert.equal(revived.lifecycle, 'active')
    assert.equal(familyFile(dir, 'ty_dev', '推送'), pushPath, '复活后族文件路径不应变化')
    assert.equal(Number(familyBucket(dir, 'ty_dev', '推送').count), Number(pushBucketBefore.count), '复活不应改变族文件行数')
    const revivedRow = byId(readStore(dir).experiences).get('ex_push')
    assert.equal(revivedRow.retired_at, null, '复活后 retired_at 未清')
    assert.equal(revivedRow.family, '推送', '复活不应改族名')
    assert.ok(Array.isArray(revivedRow.history) && revivedRow.history.some((item) => item.type === 'retired'), '复活历史缺 retired 记录')
    assert.ok(revivedRow.history.some((item) => item.type === 'revived'), '复活历史缺 revived 记录')
    assert.deepEqual(fs.readFileSync(verifyPath), verifyBytes, '复活也不应改写兄弟族文件字节')
    assertLayoutConsistent(dir, '复活后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ D) 合并与族名 */

test('R6-04) engram_type merge：源/目标存在同名族（校验、未分族）时目标族名保留、行合并去重、源目录清理', () => {
  const dir = canonicalFamilyStore('merge-same-family')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')

    const opsType = typeTool.execute({ action: 'create', name: '运维' }, AGENT)
    assert.equal(opsType.action, 'create')
    const opsTypeId = String(opsType.typeId)
    // 目标分类已有「校验」「未分族」；源分类也造同名族，专测同名合并。
    const devUnfiled = record.execute({ intent: '开发无族做法', action: '做开发无族', context: ['DSH插件'], typeName: '开发', outcome: 'success' }, AGENT)
    const opsVerify = record.execute({ intent: '运维校验做法', action: 'run check', context: ['运维', '校验'], family: '校验', typeName: '运维', outcome: 'success' }, AGENT)
    const opsWrite = record.execute({ intent: '运维编写做法', action: 'write runbook', context: ['运维', '编写'], family: '编写', typeName: '运维', outcome: 'success' }, AGENT)
    const opsUnfiled = record.execute({ intent: '运维无族做法', action: '做运维无族', context: ['运维'], typeName: '运维', outcome: 'success' }, AGENT)

    const devPushPath = familyFile(dir, 'ty_dev', '推送')
    const devPushBytes = fs.readFileSync(devPushPath)

    const merged = typeTool.execute({ action: 'merge', names: ['运维'], newName: '开发' }, AGENT)
    assert.equal(merged.action, 'merge')
    assert.equal(merged.moved, 3, '源分类 3 条经验应全部改挂目标')
    assert.equal(merged.removed, 1)
    assert.equal(typeDirNames(dir).includes(opsTypeId), false, '被合并的源分类目录未清理')
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), opsTypeId)), false, '源分类目录仍残留在磁盘')
    assert.deepEqual(fs.readFileSync(devPushPath), devPushBytes, '合并不应改写目标分类里未被触及的「推送」族文件')

    const after = readStore(dir)
    assert.equal(after.experiences.length, 7, '合并后总行数不对（3 种子 + 4 新记录）')
    assert.equal(new Set(after.experiences.map((row) => String(row.id))).size, 7, '合并后出现重复行')
    assert.ok(after.experiences.every((row) => String(row.typeId) === 'ty_dev' || String(row.typeId) === 'ty_office'), '合并后仍有行挂在源分类')
    assert.equal(after.experiences.some((row) => String(row.typeId) === opsTypeId), false, '合并后仍有行挂在源分类')
    assert.equal(after.types.some((type) => String(type.id) === opsTypeId), false, '合并后源分类仍在类型表里')
    const terminalFamilies = new Map(after.experiences.map((row) => [String(row.id), row.family]))
    assert.equal(terminalFamilies.get('ex_verify'), '校验')
    assert.equal(terminalFamilies.get(opsVerify.id), '校验', '同名族合并后族名被改掉')
    assert.equal(terminalFamilies.get(opsWrite.id), '编写')
    assert.equal(terminalFamilies.get(devUnfiled.id), undefined, '未分族行被硬塞了族')
    assert.equal(terminalFamilies.get(opsUnfiled.id), undefined, '源分类未分族行被硬塞了族')

    const buckets = manifestOf(dir).buckets.map((bucket) => `${bucket.typeId}/${bucket.family}:${bucket.count}`).sort()
    assert.deepEqual(buckets, ['ty_dev/推送:1', 'ty_dev/校验:2', 'ty_dev/编写:1', 'ty_dev/未分族:2', 'ty_office/编写:1'].sort(), '合并后族文件分布不对')
    const verifyIds = rowsOfFile(familyFile(dir, 'ty_dev', '校验')).map((row) => row.id).sort()
    assert.deepEqual(verifyIds, ['ex_verify', opsVerify.id].sort(), '目标「校验」族文件行集合不对')
    assert.equal(new Set(verifyIds).size, 2, '目标「校验」族文件出现重复行')
    const unfiledIds = rowsOfFile(familyFile(dir, 'ty_dev', '未分族')).map((row) => row.id).sort()
    assert.deepEqual(unfiledIds, [devUnfiled.id, opsUnfiled.id].sort(), '目标「未分族」族文件行集合不对')
    assert.deepEqual(rowsOfFile(familyFile(dir, 'ty_dev', '编写')).map((row) => row.id), [opsWrite.id], '源分类独有族未落到目标分类目录')
    assert.equal(typeMetaOf(dir, 'ty_dev').name, '开发', '_type.json 名字不对')
    assertLayoutConsistent(dir, '同名族合并后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ E) 迁移工具 dry-run / 退出码 */

test('R6-05) 迁移 dry-run：已分族库提交态陈旧（族文件被外部追加一行）时仍必须 0 写盘', () => {
  const dir = canonicalFamilyStore('dryrun-stale-manifest')
  try {
    // 对照：同一库未被扰动时 dry-run 确实不写盘（证明快照与调用方式本身没问题）。
    const clean = snapshotTree(dir)
    const control = runMigrate(dir, ['--dry-run'])
    assert.equal(control.status, 0, `对照 dry-run 退出码 ${control.status}：${control.stderr}`)
    assertSnapshotsEqual(snapshotTree(dir), clean, '对照 dry-run')

    // 真实中间态：别的写者/旧版本把一行追加进了族文件，但 manifest/_index 还停留在已提交的计数。
    const pushBucket = familyBucket(dir, 'ty_dev', '推送')
    const pushFile = path.join(dir, String(pushBucket.file))
    fs.appendFileSync(pushFile, `${JSON.stringify({ id: 'ex_external', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '外部追加行', action: 'external write', context: ['DSH插件', '推送'], ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.1 })}\n`)
    const before = snapshotTree(dir)
    const result = runMigrate(dir, ['--dry-run'])
    assert.equal(result.status, 0, `dry-run 退出码 ${result.status}：${result.stderr}`)
    const after = snapshotTree(dir)
    const changed = snapshotDiff(after, before)
    const manifestDelta = `buckets=${JSON.stringify(manifestOf(dir).buckets.map((bucket) => `${bucket.typeId}/${bucket.family}:${bucket.count}`).sort())}`
    assert.deepEqual(
      changed,
      [],
      `dry-run 在「族文件已追加、提交态计数陈旧」的已分族库上写盘了：${changed.join(', ')}；${manifestDelta}`,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('R6-06) 迁移 dry-run：不得删除上次中断遗留的 .tmp（dry-run 应只统计、不写盘）', () => {
  const dir = canonicalFamilyStore('dryrun-stale-tmp')
  try {
    const tmpFile = path.join(libraryRoot(dir), 'ty_dev', '上次中断遗留.tmp')
    fs.writeFileSync(tmpFile, '{"半截":')
    const before = snapshotTree(dir)
    const result = runMigrate(dir, ['--dry-run'])
    assert.equal(result.status, 0, `dry-run 退出码 ${result.status}：${result.stderr}`)
    const after = snapshotTree(dir)
    const changed = snapshotDiff(after, before)
    assert.deepEqual(
      changed,
      [],
      `dry-run 删除了遗留临时文件（dry-run 写盘）：${changed.join(', ')}；tmp 仍存在=${fs.existsSync(tmpFile)}`,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('R6-07) 迁移缺 manifest：已分族库（含遗留 .tmp）退出 2，且不写盘、不动遗留文件', () => {
  const dir = canonicalFamilyStore('migrate-no-manifest')
  try {
    const tmpFile = path.join(libraryRoot(dir), 'ty_dev', '上次中断遗留.tmp')
    fs.writeFileSync(tmpFile, '{"半截":')
    fs.rmSync(manifestPathOf(dir), { force: true })
    const before = snapshotTree(dir)
    const result = runMigrate(dir, ['--dry-run'])
    assert.equal(result.status, 2, `缺 manifest 的 dry-run 必须退出 2，实际 ${result.status}`)
    assert.match(result.stderr, /manifest/i, `错误信息没点明 manifest：${result.stderr}`)
    assertSnapshotsEqual(snapshotTree(dir), before, '缺 manifest 的 dry-run')
    assert.equal(fs.existsSync(tmpFile), true, '缺 manifest 提前退出时不应清理遗留 .tmp')
    assert.equal(fs.existsSync(manifestPathOf(dir)), false, '拒绝迁移时不应凭空写 manifest')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('R6-08) 迁移 manifest 损坏：dry-run 退出 2 且不写盘（不得经读路径自愈落盘）', () => {
  const dir = canonicalFamilyStore('migrate-corrupt-manifest')
  try {
    const tmpFile = path.join(libraryRoot(dir), 'ty_dev', '上次中断遗留.tmp')
    fs.writeFileSync(tmpFile, '{"半截":')
    fs.writeFileSync(manifestPathOf(dir), '{"schema": 3, "buckets": [')
    const before = snapshotTree(dir)
    const result = runMigrate(dir, ['--dry-run'])
    assert.equal(result.status, 2, `manifest 损坏的 dry-run 必须退出 2，实际 ${result.status}`)
    assert.match(result.stderr, /manifest/i, `错误信息没点明 manifest：${result.stderr}`)
    assertSnapshotsEqual(snapshotTree(dir), before, 'manifest 损坏的 dry-run')
    assert.equal(fs.readFileSync(manifestPathOf(dir), 'utf8'), '{"schema": 3, "buckets": [', 'dry-run 不应重写损坏的 manifest')
    assert.equal(fs.existsSync(tmpFile), true, 'dry-run 不应清理遗留 .tmp')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
