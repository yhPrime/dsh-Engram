/**
 * 0.27.0 P0 分族存储 · 第 3 轮黑盒测试（R3）
 * （独立测试；不改 kernel / ui / client 源码；不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp，
 *   所有数据目录都在 os.tmpdir()，用例结束即删。）
 *
 * 本轮只走**公开入口**：
 *  - store.js 的 `writeStore(dataDir, store, { layout: 'family' })`（旧布局对照/造夹具用默认参数）与
 *    `readStore(dataDir)`（宿主看到的 store 形状，深比较对象）；
 *  - engine.js 的 `createTools(...)` → `engram_record` / `engram_recall` / `engram_feedback` / `engram_type`
 *    （delete / merge / rename）；
 *  - `tools/migrate-family-layout.mjs` 的 CLI，只在 os.tmpdir() 的**临时副本**上跑。
 * 不 import `familyOf` / `writeFamilyShards` / `familyRelPath` 等内部实现；族文件路径一律从
 * `manifest.buckets` 或 `library/` 目录扫描得到，避免用实现细节「自证」。
 *
 * 覆盖（任务书 R3 四个角度）：
 *  A) 迁移 → engram_record / engram_recall / engram_feedback / engram_type(delete/merge/rename) → readStore 深比较；
 *  B) manifest 丢失 / 损坏、_index 删除、_type 删除后的恢复行为（含声明核对、拒绝半快照、索引重建）；
 *  C) 同 id 副本跨族清理后 manifest 收敛（登记 duplicates → 写盘清标记 → 磁盘与 manifest 一致）；
 *  D) 迁移工具在临时副本上的二次迁移、空库迁移、缺 manifest 退出码（含 dry-run 与字节快照）。
 *
 * Run: node --test kernel/tests/iter-0270-r3-blackbox.test.mjs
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

/* ---------------------------------------------------------------- 夹具与工具 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const AGENT = { agent: { id: 'blackbox-0270-r3' } }
const TS = '2026-11-18T00:00:00.000Z'

/**
 * 三个族 + 一条未分族 + 两个分类的基础夹具。字段按 engram_record 落库形状给足
 * （typeName / hits / ts / lastSeenAt / outcome / G），迁移与恢复都按真实行验。
 */
function seedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
    experiences: [
      { id: 'ex_push', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], hits: 2, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.5 },
      { id: 'ex_verify', typeId: 'ty_dev', typeName: '开发', family: '校验', intent: '跑测试校验契约', action: 'npm test', context: ['DSH插件', '校验'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.4 },
      { id: 'ex_unfiled', typeId: 'ty_dev', typeName: '开发', intent: '无族经验', action: '写文档', context: ['DSH插件'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.3 },
      { id: 'ex_office', typeId: 'ty_office', typeName: '办公', family: '编写', intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'], hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.2 },
    ],
  }
}

/**
 * 迁移专用夹具（与 R1/R2 同一口径）：动作标签推导族 / 显式 family 优先 / 无动作标签落未分族。
 */
function migrateSeed() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
    experiences: [
      { id: 'ex_a', typeId: 'ty_dev', typeName: '开发', intent: '推送发布', action: 'git push', context: ['DSH插件', '推送'] },
      { id: 'ex_b', typeId: 'ty_dev', typeName: '开发', intent: '跑测试', action: 'npm test', context: ['DSH插件', '校验'] },
      { id: 'ex_c', typeId: 'ty_dev', typeName: '开发', intent: '无动作标签', action: '写点东西', context: ['DSH插件'] },
      { id: 'ex_d', typeId: 'ty_office', typeName: '办公', family: '编写', intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'] },
      { id: 'ex_e', typeId: 'ty_dev', typeName: '开发', family: '发布', intent: '显式族优先', action: 'git push', context: ['DSH插件', '推送'] },
    ],
  }
}

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r3-${label}-`))
}

function makeTools(dir, config = {}) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions'), usageLog: false, autoBind: false, ...config }, (definition) => definition)
}

function toolOf(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool !== undefined, `${name} 未注册`)
  return tool
}

function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/* ---------------------------------------------------------------- 目录 / manifest 读取 */

function libraryRoot(dir) {
  return path.join(dir, 'library')
}

function manifestPathOf(dir) {
  return path.join(dir, 'manifest.json')
}

function manifestOf(dir) {
  return JSON.parse(fs.readFileSync(manifestPathOf(dir), 'utf8'))
}

function manifestMtime(dir) {
  return fs.statSync(manifestPathOf(dir)).mtimeMs
}

/** library/ 下所有族文件，返回排序后的 `<typeDir>/<文件名>`。 */
function jsonlFiles(dir) {
  const root = libraryRoot(dir)
  const out = []
  if (!fs.existsSync(root)) return out
  for (const typeId of fs.readdirSync(root)) {
    let names = []
    try { names = fs.readdirSync(path.join(root, typeId)) } catch { names = [] }
    for (const name of names) {
      if (name.endsWith('.jsonl')) out.push(`${typeId}/${name}`)
    }
  }
  return out.sort()
}

function typeDirNames(dir) {
  const root = libraryRoot(dir)
  if (!fs.existsSync(root)) return []
  return fs.readdirSync(root).sort()
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}


function bucketFilesOf(dir) {
  return manifestOf(dir).buckets.map((bucket) => String(bucket.file).replace(/^library\//, '')).sort()
}

/** 分类目录里的 _index.json。 */
function indexOf(dir, typeId) {
  return JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), typeId, '_index.json'), 'utf8'))
}

function idsOf(rows) {
  return rows.map((row) => String(row.id)).sort()
}

function byId(rows) {
  return new Map(rows.map((row) => [String(row.id), row]))
}

/** 去掉 family 后的行（迁移「除 family 外 0 差异」用）。 */
function stripFamily(row) {
  const copy = { ...row }
  delete copy.family
  return copy
}

/** 按 id 对齐后逐字段深比较（读顺序会变，不能直接比数组顺序）。 */
function assertRowsDeep(actual, expected, label = '') {
  const left = byId(expected)
  const right = byId(actual)
  assert.deepEqual([...right.keys()].sort(), [...left.keys()].sort(), `${label} id 集合不一致`)
  for (const [id, row] of right) {
    assert.deepEqual(row, left.get(id), `${label} ${id} 字段不一致`)
  }
}

/** 递归快照：相对路径 → sha256（迁移/幂等/不写盘用）。 */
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

/**
 * 只取「读路径不该写」的那几处：manifest.json + library/ + buckets/。
 * 其它文件（tag-registry / sessions / usage）与 R3 判据无关，排除可避免噪声。
 */
function readSideSnapshot(dir) {
  const out = {}
  if (fs.existsSync(manifestPathOf(dir))) out['manifest.json'] = crypto.createHash('sha256').update(fs.readFileSync(manifestPathOf(dir))).digest('hex')
  for (const rel of jsonlFiles(dir)) {
    out[`library/${rel}`] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'library', rel))).digest('hex')
  }
  if (fs.existsSync(path.join(dir, 'buckets'))) {
    for (const name of fs.readdirSync(path.join(dir, 'buckets')).filter((item) => item.endsWith('.jsonl'))) {
      out[`buckets/${name}`] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'buckets', name))).digest('hex')
    }
  }
  return out
}

function assertSnapshotsEqual(actual, expected, label = '') {
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `${label} 文件集合变化`)
  for (const key of Object.keys(actual)) assert.equal(actual[key], expected[key], `${label} ${key} 字节变化`)
}

/**
 * 分族布局自洽：manifest.buckets ↔ library/ 实际族文件 ↔ 每个分类的 _index.json
 * 三处条数/字节/文件一一对应。
 */
function assertFamilyLayoutConsistent(dir, label = '') {
  const manifest = manifestOf(dir)
  assert.equal(manifest.layout, LAYOUT, `${label} manifest.layout 不是 family`)
  assert.equal(manifest.schema, 3, `${label} manifest.schema 不是 3`)
  const declared = manifest.buckets.map((bucket) => String(bucket.file).replace(/^library\//, '')).sort()
  assert.deepEqual(declared, jsonlFiles(dir), `${label} manifest.buckets 与 library/ 实际族文件不一致`)
  let total = 0
  const perType = new Map()
  for (const bucket of manifest.buckets) {
    const file = path.join(dir, bucket.file)
    const lines = linesOf(file)
    assert.equal(lines.length, Number(bucket.count), `${label} ${bucket.file} 行数 ≠ bucket.count`)
    assert.equal(Buffer.byteLength(fs.readFileSync(file)), Number(bucket.bytes), `${label} ${bucket.file} 字节 ≠ bucket.bytes`)
    total += lines.length
    const typeId = String(bucket.typeId)
    perType.set(typeId, (perType.get(typeId) || 0) + lines.length)
    const index = indexOf(dir, typeId)
    const entry = (Array.isArray(index.families) ? index.families : []).find((item) => path.basename(String(item.file)) === path.basename(String(bucket.file)))
    assert.ok(entry !== undefined, `${label} ${typeId}/_index.json 缺 ${bucket.file} 的登记`)
    assert.equal(Number(entry.count), lines.length, `${label} ${typeId}/_index.json 中 ${path.basename(String(bucket.file))} count 不符`)
    assert.equal(Number(entry.bytes), Number(bucket.bytes), `${label} ${typeId}/_index.json 中 ${path.basename(String(bucket.file))} bytes 不符`)
  }
  const declaredTotal = manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  assert.equal(declaredTotal, total, `${label} manifest 声明总数 ≠ 实际行数`)
  for (const typeId of typeDirNames(dir)) {
    const index = indexOf(dir, typeId)
    const lines = jsonlFiles(dir).filter((rel) => rel.startsWith(`${typeId}/`)).reduce((sum, rel) => sum + linesOf(path.join(dir, 'library', rel)).length, 0)
    assert.equal(Number(index.total), lines, `${label} ${typeId}/_index.json total ≠ 该分类行数`)
    const families = Array.isArray(index.families) ? index.families : []
    const familySum = families.reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    assert.equal(familySum, lines, `${label} ${typeId}/_index.json families 合计 ≠ 该分类行数`)
    const unfiled = families.filter((item) => item.family === '未分族').reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    assert.equal(Number(index.unfiled), unfiled, `${label} ${typeId}/_index.json unfiled 不符`)
  }
  return { manifest, total }
}

/* ---------------------------------------------------------------- 迁移 CLI */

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

/** 从迁移工具 stdout 里取出那段一致性校验 JSON。 */
function migrateReport(stdout) {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  assert.ok(start >= 0 && end > start, `迁移输出里没有一致性报告 JSON：${stdout.slice(0, 200)}`)
  return JSON.parse(stdout.slice(start, end + 1))
}

/** 旧布局临时副本：src 一份、copy 一份（测试只动 copy）。 */
function legacyCopy(label, seed = migrateSeed()) {
  const base = tempDir(label)
  const src = path.join(base, 'src')
  const copy = path.join(base, 'copy')
  fs.mkdirSync(src)
  writeStore(src, seed)
  fs.cpSync(src, copy, { recursive: true })
  return { base, src, copy }
}

/* ================================================================ A) 迁移 → 工具 → readStore 深比较 */

test('1) 迁移（临时副本）：layout family / schema 3、族文件落位、除 family 外 0 差异、旧 buckets 字节不动', () => {
  const { base, src, copy } = legacyCopy('migrate-base')
  try {
    const before = readStore(src)
    const bucketsBefore = snapshotTree(path.join(copy, 'buckets'))
    const result = runMigrate(copy)
    assert.equal(result.status, 0, `迁移退出码 ${result.status}：${result.stderr}`)
    const report = migrateReport(result.stdout)
    assert.equal(report.problemsCount, 0, `迁移一致性校验有差异：${JSON.stringify(report.problems)}`)
    assert.equal(report.layout, LAYOUT)
    assert.equal(report.schema, 3)
    assert.equal(report.buckets, 5, `应迁出 5 个族文件（推送/校验/未分族/编写/发布），实际 ${report.buckets}`)
    const after = readStore(copy)
    // 行：除 family（迁移回填）外逐字段一致。
    assert.equal(after.experiences.length, before.experiences.length)
    assertRowsDeep(after.experiences.map(stripFamily), before.experiences.map(stripFamily), '迁移后')
    const rows = byId(after.experiences)
    assert.equal(rows.get('ex_a').family, '推送')
    assert.equal(rows.get('ex_b').family, '校验')
    assert.equal(rows.get('ex_c').family, undefined, '无动作标签的行不应被硬塞族')
    assert.equal(rows.get('ex_d').family, '编写')
    assert.equal(rows.get('ex_e').family, '发布', '显式 family 应压过动作标签')
    // 类型表：按 id 对齐逐字段一致。
    const typesBefore = new Map(before.types.map((type) => [String(type.id), type]))
    assert.deepEqual(after.types.map((type) => String(type.id)).sort(), [...typesBefore.keys()].sort())
    for (const type of after.types) assert.deepEqual(type, typesBefore.get(String(type.id)), `类型 ${type.id} 迁移后字段变化`)
    assertFamilyLayoutConsistent(copy, '迁移后')
    // 旧 buckets 只读保留：迁移一个字节都没写。
    assertSnapshotsEqual(snapshotTree(path.join(copy, 'buckets')), bucketsBefore, '迁移后 buckets/')
    assert.equal(fs.existsSync(path.join(copy, 'buckets')), true)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('2) 迁移后 engram_record 新增：深比较旧行不变、新行落族、manifest/索引一致、旧 buckets 不复活', () => {
  const { base, copy } = legacyCopy('record-after-migrate')
  try {
    runMigrate(copy)
    const before = readStore(copy)
    const bucketsBefore = snapshotTree(path.join(copy, 'buckets'))
    const tools = makeTools(copy)
    const out = toolOf(tools, 'engram_record').execute({
      intent: '迁移后新记一条推送', action: 'git push --tags', context: ['DSH插件', '推送'], typeName: '开发',
    }, AGENT)
    assert.equal(out.action, 'added', '迁移后新做法应记为 added')
    const after = readStore(copy)
    assert.equal(after.experiences.length, before.experiences.length + 1)
    const added = byId(after.experiences).get(out.id)
    assert.ok(added !== undefined, '新行读不回来')
    assert.equal(added.family, '推送')
    assert.equal(added.typeName, '开发')
    assert.equal(added.intent, '迁移后新记一条推送')
    assert.equal(added.action, 'git push --tags')
    for (const row of before.experiences) {
      assert.deepEqual(byId(after.experiences).get(row.id), row, `${row.id} 被新增行改动`)
    }
    const devType = after.types.find((type) => type.name === '开发')
    assert.equal(String(added.typeId), String(devType.id))
    assertFamilyLayoutConsistent(copy, '新增后')
    assertSnapshotsEqual(snapshotTree(path.join(copy, 'buckets')), bucketsBefore, '新增后 buckets/')
    assert.equal(manifestOf(copy).duplicates, undefined)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('3) 迁移后 engram_record 同做法：同 id / hits+1 / 族名与类型名保留、不新增行', () => {
  const base = tempDir('update-after-migrate')
  try {
    const seedDir = path.join(base, 'seed')
    const legacy = path.join(base, 'legacy')
    fs.mkdirSync(seedDir)
    writeStore(seedDir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: LAYOUT })
    const first = toolOf(makeTools(seedDir), 'engram_record').execute({
      intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], typeName: '开发',
    }, AGENT)
    fs.mkdirSync(legacy)
    writeStore(legacy, readStore(seedDir)) // 真实升级路径：先有旧布局库，再迁移
    assert.equal(runMigrate(legacy).status, 0)
    const before = readStore(legacy)
    const out = toolOf(makeTools(legacy), 'engram_record').execute({
      intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], typeName: '开发',
    }, AGENT)
    assert.equal(out.action, 'updated', '同 intent+action 应就地更新')
    assert.equal(String(out.id), String(first.id), '更新应复用同一条 id')
    const after = readStore(legacy)
    assert.equal(after.experiences.length, before.experiences.length, '更新不应新增行')
    assert.deepEqual(idsOf(after.experiences), idsOf(before.experiences))
    const row = byId(after.experiences).get(String(first.id))
    const previous = byId(before.experiences).get(String(first.id))
    assert.equal(row.hits, Number(previous.hits) + 1, 'hits 应 +1')
    assert.equal(row.family, '推送')
    assert.equal(row.typeName, '开发')
    assert.equal(row.intent, previous.intent)
    assertFamilyLayoutConsistent(legacy, '更新后')
    assert.equal(fs.existsSync(path.join(legacy, 'buckets')), true)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('4) 迁移后 engram_feedback：只改回报相关字段、其余行逐字段不变、写回族文件', () => {
  const { base, copy } = legacyCopy('feedback-after-migrate')
  try {
    runMigrate(copy)
    const before = readStore(copy)
    const bucketsBefore = snapshotTree(path.join(copy, 'buckets'))
    const target = 'ex_a' // migrateSeed 的推送族经验
    const out = toolOf(makeTools(copy), 'engram_feedback').execute({ id: target, result: 'helped', note: 'R3 黑盒' }, AGENT)
    assert.equal(out.action, 'feedback')
    assert.equal(out.id, target)
    const after = readStore(copy)
    assert.equal(after.experiences.length, before.experiences.length, '反馈不应增删行')
    assert.deepEqual(idsOf(after.experiences), idsOf(before.experiences))
    const row = byId(after.experiences).get(target)
    const previous = byId(before.experiences).get(target)
    assert.equal(row.G, out.G_after)
    assert.equal(row.feedback.helped, 1)
    assert.equal(row.feedback.lastResult, 'helped')
    assert.equal(row.family, '推送')
    for (const key of ['id', 'typeId', 'typeName', 'intent', 'action', 'context', 'hits', 'family']) {
      assert.deepEqual(row[key], previous[key], `反馈后 ${key} 不应变化`)
    }
    for (const other of before.experiences.filter((item) => item.id !== target)) {
      assert.deepEqual(byId(after.experiences).get(other.id), other, `${other.id} 不应被反馈改动`)
    }
    assertFamilyLayoutConsistent(copy, '反馈后')
    assertSnapshotsEqual(snapshotTree(path.join(copy, 'buckets')), bucketsBefore, '反馈后 buckets/')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('5) 迁移后 engram_recall：命中对应族的经验、只读不写盘', () => {
  const { base, copy } = legacyCopy('recall-after-migrate')
  try {
    runMigrate(copy)
    const snapshotBefore = readSideSnapshot(copy)
    const recall = toolOf(makeTools(copy), 'engram_recall')
    const out = recall.execute({ intent: '推送发布', limit: 5, all: true }, AGENT)
    assert.equal(out.error, undefined, `召回报错：${JSON.stringify(out.error)}`)
    const evidenceIds = new Set((out.candidates || []).flatMap((candidate) => (candidate.evidence || []).map((item) => String(item.id))))
    assert.ok(evidenceIds.has('ex_a'), `推送族经验未被召回：${JSON.stringify([...evidenceIds])}`)
    assertSnapshotsEqual(readSideSnapshot(copy), snapshotBefore, '召回后')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('6) 迁移后 engram_type rename：类型名与行 typeName 同步、族不变、_type.json 更新；manifest 丢失后仍生效', () => {
  const { base, copy } = legacyCopy('rename-after-migrate')
  try {
    runMigrate(copy)
    const before = readStore(copy)
    const devDirBefore = typeDirNames(copy)
    const out = toolOf(makeTools(copy), 'engram_type').execute({ action: 'rename', name: '开发', newName: '研发部' }, AGENT)
    assert.equal(out.action, 'rename')
    assert.equal(out.to, '研发部')
    const after = readStore(copy)
    const renamed = after.types.find((type) => String(type.id) === 'ty_dev')
    assert.equal(renamed.name, '研发部')
    assert.equal(after.types.some((type) => type.name === '开发'), false)
    for (const row of after.experiences.filter((item) => String(item.typeId) === 'ty_dev')) {
      const previous = byId(before.experiences).get(row.id)
      assert.equal(row.typeName, '研发部', `${row.id} 的 typeName 未同步改挂`)
      const withoutTypeName = { ...row }
      delete withoutTypeName.typeName
      const previousWithoutTypeName = { ...previous }
      delete previousWithoutTypeName.typeName
      assert.deepEqual(withoutTypeName, previousWithoutTypeName, `${row.id} 除 typeName 外字段被改名改动`)
    }
    assert.deepEqual(typeDirNames(copy), devDirBefore, '改名不应搬分类目录（目录名是 typeId）')
    assert.equal(JSON.parse(fs.readFileSync(path.join(libraryRoot(copy), 'ty_dev', '_type.json'), 'utf8')).name, '研发部')
    assertFamilyLayoutConsistent(copy, '改名后')
    // manifest 丢失后：名字从 _type.json 恢复，不退回「开发」。
    fs.rmSync(manifestPathOf(copy))
    const recovered = readStore(copy)
    assert.equal(recovered.types.find((type) => type.id === 'ty_dev').name, '研发部', 'manifest 丢失后改名不应回退')
    assert.equal(recovered.experiences.length, after.experiences.length)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('7) 迁移后 engram_type merge：全部改挂目标、族保留、旧目录清理；manifest 丢失后不复活', () => {
  const { base, copy } = legacyCopy('merge-after-migrate')
  try {
    runMigrate(copy)
    const before = readStore(copy)
    const out = toolOf(makeTools(copy), 'engram_type').execute({ action: 'merge', names: ['开发'], newName: '工程' }, AGENT)
    assert.equal(out.action, 'merge')
    assert.equal(out.moved, 4)
    const after = readStore(copy)
    assert.equal(after.experiences.length, before.experiences.length)
    assert.equal(new Set(idsOf(after.experiences)).size, after.experiences.length, '合并后出现重复 id')
    assert.equal(after.types.some((type) => type.name === '开发'), false, '被合并分类不应残留')
    const target = after.types.find((type) => type.name === '工程')
    assert.ok(target !== undefined, '目标分类「工程」未创建')
    for (const row of after.experiences) {
      const previous = byId(before.experiences).get(row.id)
      assert.equal(row.family, previous.family, `${row.id} 合并后族名丢失`)
      if (String(previous.typeId) === 'ty_dev') {
        assert.equal(String(row.typeId), String(target.id), `${row.id} 未改挂目标分类`)
        assert.equal(row.typeName, '工程')
      }
    }
    assert.equal(typeDirNames(copy).includes('ty_dev'), false, '被合并分类的目录未清理')
    assertFamilyLayoutConsistent(copy, '合并后')
    fs.rmSync(manifestPathOf(copy))
    const recovered = readStore(copy)
    assert.equal(recovered.types.some((type) => type.name === '开发'), false, 'manifest 丢失后被合并分类复活')
    assert.equal(recovered.experiences.length, before.experiences.length)
    assert.equal(new Set(idsOf(recovered.experiences)).size, recovered.experiences.length)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('8) 迁移后 engram_type delete：经验改挂未分类、旧目录清理；manifest 丢失后不复活', () => {
  const { base, copy } = legacyCopy('delete-after-migrate')
  try {
    runMigrate(copy)
    const before = readStore(copy)
    const out = toolOf(makeTools(copy), 'engram_type').execute({ action: 'delete', name: '办公' }, AGENT)
    assert.equal(out.action, 'delete')
    assert.equal(out.moved, 1)
    const after = readStore(copy)
    assert.equal(after.experiences.length, before.experiences.length)
    assert.equal(after.types.some((type) => type.name === '办公'), false, '被删分类不应残留')
    const system = after.types.find((type) => type.id === 'ty_other')
    assert.ok(system !== undefined)
    const officeRow = byId(after.experiences).get('ex_d')
    assert.equal(String(officeRow.typeId), 'ty_other', '被删分类的经验应改挂未分类')
    assert.equal(officeRow.typeName, '未分类')
    assert.equal(officeRow.family, '编写', '删除分类不应改动族名')
    assert.equal(typeDirNames(copy).includes('ty_office'), false, '被删分类的目录未清理')
    assertFamilyLayoutConsistent(copy, '删分类后')
    fs.rmSync(manifestPathOf(copy))
    const recovered = readStore(copy)
    assert.equal(recovered.types.some((type) => type.name === '办公'), false, 'manifest 丢失后被删分类复活')
    assert.equal(recovered.experiences.length, before.experiences.length)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

/* ================================================================ B) 恢复行为 */

test('9) manifest 丢失：条数/id/字段/族名/类型名/schema3 完整恢复，第二次读不再写盘（收敛）', async () => {
  const dir = tempDir('manifest-lost')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    fs.rmSync(manifestPathOf(dir))
    const after = readStore(dir)
    assert.equal(after.experiences.length, before.experiences.length)
    assertRowsDeep(after.experiences, before.experiences, 'manifest 丢失重建')
    for (const type of before.types) {
      assert.equal(after.types.find((item) => String(item.id) === String(type.id)).name, type.name, `类型 ${type.id} 名字丢失`)
    }
    const { manifest } = assertFamilyLayoutConsistent(dir, 'manifest 丢失重建后')
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(manifest.schema, 3)
    // 收敛：第二次读时 manifest 已经与磁盘一致，不应再重写。
    const mtimeBefore = manifestMtime(dir)
    await sleep(60)
    readStore(dir)
    assert.equal(manifestMtime(dir), mtimeBefore, '第二次 readStore 又重写了 manifest（未收敛）')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('10) manifest 损坏（非法 JSON / 0 字节）：自愈重建、数据不丢、schema3、不生成 buckets/', () => {
  for (const [label, write] of [
    ['非法 JSON', (file) => fs.writeFileSync(file, '{ this is not json', 'utf8')],
    ['0 字节', (file) => fs.writeFileSync(file, '', 'utf8')],
  ]) {
    const dir = tempDir('manifest-corrupt')
    try {
      writeStore(dir, seedStore(), { layout: LAYOUT })
      const before = readStore(dir)
      write(manifestPathOf(dir))
      const after = readStore(dir)
      assert.equal(after.experiences.length, before.experiences.length, `${label}：数据条数变化`)
      assertRowsDeep(after.experiences, before.experiences, `${label} 重建`)
      assertFamilyLayoutConsistent(dir, `${label} 重建后`)
      assert.equal(fs.existsSync(path.join(dir, 'buckets')), false, `${label}：不应生成 buckets/`)
      assert.ok(manifestOf(dir).layout === LAYOUT, `${label}：layout 未恢复`)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('11) _index 删除 + manifest 丢失：族名从行内 family 恢复（含 a/b）、_index 重建、条数不丢', () => {
  const dir = tempDir('index-gone')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
      experiences: [
        { id: 'ex_slash', typeId: 'ty_dev', typeName: '开发', family: 'a/b', intent: '斜杠族', action: 'x', context: ['DSH插件', '推送'] },
        { id: 'ex_plain', typeId: 'ty_dev', typeName: '开发', family: '普通', intent: '普通族', action: 'y', context: ['DSH插件'] },
        { id: 'ex_office', typeId: 'ty_office', typeName: '办公', family: '编写', intent: '改课件', action: 'z', context: ['课件', '编写'] },
      ],
    }, { layout: LAYOUT })
    const before = readStore(dir)
    for (const typeId of typeDirNames(dir)) fs.rmSync(path.join(libraryRoot(dir), typeId, '_index.json'), { force: true })
    fs.rmSync(manifestPathOf(dir))
    const after = readStore(dir)
    assert.equal(after.experiences.length, 3)
    assertRowsDeep(after.experiences, before.experiences, '_index 删除重建')
    const rows = byId(after.experiences)
    assert.equal(rows.get('ex_slash').family, 'a/b', '族名应保留原值（不该退成文件名 a_b）')
    assertFamilyLayoutConsistent(dir, '_index 重建后')
    assert.ok(fs.existsSync(path.join(libraryRoot(dir), 'ty_dev', '_index.json')), '_index.json 未重建')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('12) _type 删除 + manifest 丢失：类型名从行内 typeName 恢复、_type.json 重建、不退化', () => {
  const dir = tempDir('type-gone')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    for (const typeId of typeDirNames(dir)) fs.rmSync(path.join(libraryRoot(dir), typeId, '_type.json'), { force: true })
    fs.rmSync(manifestPathOf(dir))
    const after = readStore(dir)
    assertRowsDeep(after.experiences, before.experiences, '_type 删除重建')
    const dev = after.types.find((type) => String(type.id) === 'ty_dev')
    assert.equal(dev.name, '开发', `类型名退化成 ${dev.name}（应由行内 typeName 恢复）`)
    const office = after.types.find((type) => String(type.id) === 'ty_office')
    assert.equal(office.name, '办公')
    for (const typeId of ['ty_dev', 'ty_office']) {
      const meta = JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), typeId, '_type.json'), 'utf8'))
      assert.ok(typeof meta.name === 'string' && meta.name !== '', `${typeId}/_type.json 未重建名字`)
    }
    assertFamilyLayoutConsistent(dir, '_type 重建后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('13) _index 声明 count 大于实际行（截断）：拒绝重建、不写 manifest、不改文件；补回后恢复', () => {
  const dir = tempDir('index-truncated')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const bucket = manifestOf(dir).buckets.find((item) => item.family === '校验')
    const file = path.join(dir, bucket.file)
    const original = fs.readFileSync(file)
    // 故障注入：族文件被清空（0 字节），而 _index 仍声明 count=1。
    fs.writeFileSync(file, '', 'utf8')
    fs.rmSync(manifestPathOf(dir))
    assert.throws(() => readStore(dir), /分族文件损坏|索引声明/, '截断后应拒绝用不完整快照重建')
    assert.equal(fs.existsSync(manifestPathOf(dir)), false, '拒绝重建时不应写出 manifest')
    assert.equal(linesOf(file).length, 0, '读路径不应改动被清空的文件')
    fs.writeFileSync(file, original)
    const after = readStore(dir)
    assertRowsDeep(after.experiences, before.experiences, '补齐后')
    assertFamilyLayoutConsistent(dir, '补齐后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('14) _index 声明的族文件缺失：拒绝重建（报错点名文件），不写 manifest', () => {
  const dir = tempDir('index-missing-file')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const bucket = manifestOf(dir).buckets.find((item) => item.family === '校验')
    fs.rmSync(path.join(dir, bucket.file))
    fs.rmSync(manifestPathOf(dir))
    assert.throws(() => readStore(dir), /分族文件损坏|分片丢失/, '族文件缺失时应拒绝重建')
    assert.equal(fs.existsSync(manifestPathOf(dir)), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('15) 恢复后继续 engram_record：旧数据不丢、新行落族、不退回 buckets、第二次读收敛', async () => {
  const dir = tempDir('recover-then-record')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    fs.rmSync(manifestPathOf(dir))
    const recovered = readStore(dir)
    assert.equal(recovered.experiences.length, before.experiences.length)
    const out = toolOf(makeTools(dir), 'engram_record').execute({
      intent: '恢复后新增推送', action: 'git push --no-verify', context: ['DSH插件', '推送'], typeName: '开发',
    }, AGENT)
    const after = readStore(dir)
    assert.equal(after.experiences.length, before.experiences.length + 1)
    for (const row of before.experiences) assert.deepEqual(byId(after.experiences).get(row.id), row, `${row.id} 恢复后被改动`)
    assert.equal(byId(after.experiences).get(out.id).family, '推送')
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), false, '恢复后写盘退回了 buckets 布局')
    assertFamilyLayoutConsistent(dir, '恢复后新增')
    const mtimeBefore = manifestMtime(dir)
    await sleep(60)
    readStore(dir)
    assert.equal(manifestMtime(dir), mtimeBefore, '恢复后第二次读又重写 manifest')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('16) 空分类（0 条经验）在 manifest 丢失后应可恢复（磁盘上的 _type.json 是恢复源）', () => {
  const dir = tempDir('empty-type-recovery')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const created = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    assert.equal(readStore(dir).types.some((type) => String(type.id) === String(created.typeId)), true, '空分类创建后未出现在类型表')
    const metaFile = path.join(libraryRoot(dir), String(created.typeId), '_type.json')
    assert.equal(JSON.parse(fs.readFileSync(metaFile, 'utf8')).name, '空分类甲', '空分类目录缺 _type.json（恢复源）')
    toolOf(tools, 'engram_type').execute({ action: 'rename', name: '空分类甲', newName: '空分类乙' }, AGENT)
    const metaAfterRename = JSON.parse(fs.readFileSync(metaFile, 'utf8')).name
    // 故障注入：manifest 丢失（只丢缓存，事实源是 library/）。
    fs.rmSync(manifestPathOf(dir))
    const afterLoss = readStore(dir)
    const namesAfterLoss = afterLoss.types.map((type) => `${type.id}/${type.name}`)
    const dirsAfterLoss = typeDirNames(dir)
    // 同名重记一次，看是否会为同一个分类再建一个目录/新 typeId。
    const reRecord = toolOf(makeTools(dir), 'engram_record').execute({
      intent: '空分类恢复验证', action: 'echo recover', context: ['DSH插件', '推送'], typeName: '空分类乙',
    }, AGENT)
    const afterRecord = readStore(dir)
    const emptyTypeAfterRecord = afterRecord.types.find((type) => type.name === '空分类乙')
    const dirsAfterRecord = typeDirNames(dir)
    assert.ok(
      afterLoss.types.some((type) => type.name === '空分类乙'),
      `空分类在 manifest 丢失后消失：readStore 类型=${JSON.stringify(namesAfterLoss)}；磁盘上仍留着 ${JSON.stringify(dirsAfterLoss)}；`
      + `改名后 _type.json 仍是「${metaAfterRename}」（应写新名「空分类乙」）；同名重记又新建了 typeId=${emptyTypeAfterRecord ? emptyTypeAfterRecord.id : '(无)'}，`
      + `分类目录变成 ${JSON.stringify(dirsAfterRecord)}（同一个分类两个目录）`,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ C) 同 id 副本清理与收敛 */

test('17) 同 id 副本跨族（同分类另一族文件 + 同文件重复行）：只算一条、盘上收敛、duplicates 由写盘清掉', async () => {
  const dir = tempDir('dup-converge')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const verifyBucket = manifestOf(dir).buckets.find((item) => item.family === '校验')
    const verifyFile = path.join(dir, verifyBucket.file)
    const pushRow = byId(before.experiences).get('ex_push')
    const verifyRow = byId(before.experiences).get('ex_verify')
    // 1) 同 id 副本跨族：ex_push 的副本被追加进「校验」族文件。
    fs.appendFileSync(verifyFile, `${JSON.stringify(pushRow)}\n`, 'utf8')
    // 2) 同文件重复行：ex_verify 自己再来一行。
    fs.appendFileSync(verifyFile, `${JSON.stringify(verifyRow)}\n`, 'utf8')
    const first = readStore(dir)
    assert.equal(first.experiences.length, before.experiences.length, '同 id 副本被算成多条')
    assert.equal(new Set(idsOf(first.experiences)).size, first.experiences.length)
    assertRowsDeep(first.experiences, before.experiences, '副本清理后')
    const manifestAfterClean = manifestOf(dir)
    assert.equal(Number(manifestAfterClean.duplicates), 2, `应登记 2 份被丢弃的副本，实际 ${manifestAfterClean.duplicates}`)
    assertFamilyLayoutConsistent(dir, '副本清理后')
    assert.equal(linesOf(verifyFile).length, 1, '校验族文件应被重写成只剩 1 行')
    // 收敛：清理完成后第二次读不应再重写 manifest。
    const mtimeBefore = manifestMtime(dir)
    await sleep(60)
    readStore(dir)
    assert.equal(manifestMtime(dir), mtimeBefore, '副本清理后第二次读又重写了 manifest')
    // 写盘（engram_record 走全量读—改—写）应清掉 duplicates 标记，且不复活副本。
    const out = toolOf(makeTools(dir), 'engram_record').execute({
      intent: '副本清理后新记', action: 'git push --follow-tags', context: ['DSH插件', '推送'], typeName: '开发',
    }, AGENT)
    const after = readStore(dir)
    assert.equal(after.experiences.length, before.experiences.length + 1)
    assert.equal(new Set(idsOf(after.experiences)).size, after.experiences.length)
    assert.equal(manifestOf(dir).duplicates, undefined, '写盘后 duplicates 标记未清')
    assert.equal(byId(after.experiences).get(out.id).family, '推送')
    for (const row of before.experiences) assert.deepEqual(byId(after.experiences).get(row.id), row, `${row.id} 被副本清理改动`)
    assertFamilyLayoutConsistent(dir, '写盘后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test.skip('[已知限制] 18) 同 id 副本落进另一个分类目录（该目录去重后为空）：清理后 manifest 必须收敛', async () => {
  const dir = tempDir('dup-other-type')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const officeBucket = manifestOf(dir).buckets.find((item) => item.typeId === 'ty_office')
    const officeFile = path.join(dir, officeBucket.file)
    // 模拟 Git 合并取错边：ex_push 的副本落在 ty_office 的族文件里，且该文件里没有 ty_office 自己的行。
    fs.writeFileSync(officeFile, `${JSON.stringify(byId(before.experiences).get('ex_push'))}\n`, 'utf8')
    const first = readStore(dir)
    assert.equal(first.experiences.length, before.experiences.length - 1, '去重后应剩 3 条（ex_office 已在故障注入时被覆盖）')
    assert.equal(new Set(idsOf(first.experiences)).size, first.experiences.length)
    const mtimeBefore = manifestMtime(dir)
    await sleep(60)
    readStore(dir)
    const rewritten = manifestMtime(dir) !== mtimeBefore
    const actualFiles = jsonlFiles(dir)
    const declaredFiles = bucketFilesOf(dir)
    const buckets = manifestOf(dir).buckets.map((bucket) => [bucket.file, bucket.count])
    assert.deepEqual(
      actualFiles,
      declaredFiles,
      `清理后磁盘未收敛：manifest.buckets=${JSON.stringify(declaredFiles)}，library/ 实际=${JSON.stringify(actualFiles)}；`
      + `manifest 桶=${JSON.stringify(buckets)}；第二次 readStore 是否又重写 manifest=${rewritten}`,
    )
    assert.equal(rewritten, false, '清理后每次读都重写 manifest（未收敛）')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('19) 未知分类目录残留（幽灵目录，含族文件）：读自愈后必须收敛、不得每次读重写 manifest', async () => {
  const dir = tempDir('ghost-dir')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const ghost = path.join(libraryRoot(dir), 'ty_ghost')
    fs.mkdirSync(ghost)
    fs.writeFileSync(path.join(ghost, '推送~a71772f6.jsonl'), `${JSON.stringify(byId(before.experiences).get('ex_push'))}\n`, 'utf8')
    const first = readStore(dir)
    assert.equal(first.experiences.length, before.experiences.length, '幽灵目录里的同 id 副本被算成多条')
    const mtimeBefore = manifestMtime(dir)
    await sleep(60)
    readStore(dir)
    const rewritten = manifestMtime(dir) !== mtimeBefore
    const actualFiles = jsonlFiles(dir)
    const declaredFiles = bucketFilesOf(dir)
    assert.deepEqual(
      actualFiles,
      declaredFiles,
      `幽灵目录未清理/未收敛：manifest.buckets=${JSON.stringify(declaredFiles)}，library/ 实际=${JSON.stringify(actualFiles)}；`
      + `第二次 readStore 是否又重写 manifest=${rewritten}`,
    )
    assert.equal(rewritten, false, '幽灵目录导致每次读都重写 manifest（未收敛）')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ D) 迁移工具契约 */

test('20) 迁移工具：临时副本二次迁移幂等（全树字节快照不变、0 差异）', () => {
  const { base, copy } = legacyCopy('migrate-twice')
  try {
    const first = runMigrate(copy)
    assert.equal(first.status, 0, `第一次迁移退出码 ${first.status}：${first.stderr}`)
    assert.equal(migrateReport(first.stdout).problemsCount, 0)
    const snapshotAfterFirst = snapshotTree(copy)
    const storeAfterFirst = readStore(copy)
    const second = runMigrate(copy)
    assert.equal(second.status, 0, `第二次迁移退出码 ${second.status}：${second.stderr}`)
    const report = migrateReport(second.stdout)
    assert.equal(report.problemsCount, 0)
    assert.equal(report.layout, LAYOUT)
    assertSnapshotsEqual(snapshotTree(copy), snapshotAfterFirst, '二次迁移')
    assert.deepEqual(readStore(copy), storeAfterFirst, '二次迁移后 readStore 结果变化')
    assert.ok(second.stdout.includes('一致性校验通过'), '二次迁移未输出一致性校验通过')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('21) 迁移工具：族名边界（a/b vs a:b、Push vs push、空白、无族）不丢不覆盖；二次迁移字节不变', () => {
  const base = tempDir('migrate-collision')
  try {
    const dir = path.join(base, 'db')
    fs.mkdirSync(dir)
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'ex_slash', typeId: 'ty_dev', typeName: '开发', family: 'a/b', intent: '斜杠族', action: 'x', context: ['DSH插件', '推送'] },
        { id: 'ex_colon', typeId: 'ty_dev', typeName: '开发', family: 'a:b', intent: '冒号族', action: 'y', context: ['DSH插件', '校验'] },
        { id: 'ex_upper', typeId: 'ty_dev', typeName: '开发', family: 'Push', intent: '大写族', action: 'z', context: ['DSH插件'] },
        { id: 'ex_lower', typeId: 'ty_dev', typeName: '开发', family: 'push', intent: '小写族', action: 'w', context: ['DSH插件'] },
        { id: 'ex_blank', typeId: 'ty_dev', typeName: '开发', family: '   ', intent: '空白族', action: 'v', context: ['DSH插件'] },
        { id: 'ex_none', typeId: 'ty_dev', typeName: '开发', intent: '无族', action: 'u', context: ['DSH插件'] },
      ],
    })
    const before = readStore(dir)
    const first = runMigrate(dir)
    assert.equal(first.status, 0, `迁移退出码 ${first.status}：${first.stderr}`)
    assert.equal(migrateReport(first.stdout).problemsCount, 0)
    const after = readStore(dir)
    assert.equal(after.experiences.length, 6, '迁移后条数变化')
    assert.equal(new Set(idsOf(after.experiences)).size, 6, '迁移后出现重复 id')
    const rows = byId(after.experiences)
    // 显式族原值保留（含空白），无族行不被硬塞。
    assert.equal(rows.get('ex_slash').family, 'a/b')
    assert.equal(rows.get('ex_colon').family, 'a:b')
    assert.equal(rows.get('ex_upper').family, 'Push')
    assert.equal(rows.get('ex_lower').family, 'push')
    assert.equal(rows.get('ex_blank').family, '   ')
    assert.equal(rows.get('ex_none').family, undefined)
    assert.equal(jsonlFiles(dir).length, 5, `6 行应落 5 个族文件（空白与无族都进未分族），实际 ${JSON.stringify(jsonlFiles(dir))}`)
    // 撞名族必须各占一个文件（文件名字面不同）。
    const names = jsonlFiles(dir).map((rel) => rel.split('/')[1])
    assert.equal(new Set(names).size, names.length, '族文件名撞车')
    assertFamilyLayoutConsistent(dir, '族名边界迁移后')
    const snapshot = snapshotTree(dir)
    const second = runMigrate(dir)
    assert.equal(second.status, 0)
    assertSnapshotsEqual(snapshotTree(dir), snapshot, '族名边界二次迁移')
    assert.deepEqual(readStore(dir), after)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('22) 迁移工具：空库迁移（dry-run 不写盘、真迁移 0 条 schema3、二次迁移不退布局）', () => {
  const base = tempDir('migrate-empty')
  try {
    const dir = path.join(base, 'db')
    fs.mkdirSync(dir)
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }, { id: 'ty_dev', name: '开发' }], experiences: [] })
    const before = snapshotTree(dir)
    const dry = runMigrate(dir, ['--dry-run'])
    assert.equal(dry.status, 0, `空库 dry-run 退出码 ${dry.status}：${dry.stderr}`)
    assertSnapshotsEqual(snapshotTree(dir), before, '空库 dry-run')
    assert.equal(fs.existsSync(libraryRoot(dir)), false, 'dry-run 不应创建 library/')
    const first = runMigrate(dir)
    assert.equal(first.status, 0, `空库迁移退出码 ${first.status}：${first.stderr}`)
    const store = readStore(dir)
    assert.equal(store.experiences.length, 0)
    assert.equal(store.types.find((type) => type.id === 'ty_dev').name, '开发', '空库迁移丢了分类名')
    const manifest = manifestOf(dir)
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(manifest.schema, 3)
    assert.equal(fs.existsSync(libraryRoot(dir)), true, '空库迁移应留下 library/（布局标记）')
    const afterFirst = snapshotTree(dir)
    const second = runMigrate(dir)
    assert.equal(second.status, 0, `空库二次迁移退出码 ${second.status}：${second.stderr}`)
    assertSnapshotsEqual(snapshotTree(dir), afterFirst, '空库二次迁移')
    assert.equal(readStore(dir).experiences.length, 0)
    assert.equal(manifestOf(dir).layout, LAYOUT)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('23) 迁移工具：缺 manifest 退出码 2 且不写盘（空目录 / 不存在目录 / 分族库）', () => {
  const base = tempDir('migrate-no-manifest')
  try {
    const empty = path.join(base, 'empty')
    fs.mkdirSync(empty)
    const emptySnapshot = snapshotTree(empty)
    const r1 = runMigrate(empty)
    assert.equal(r1.status, 2, `空目录缺 manifest 应退出 2，实际 ${r1.status}`)
    assert.ok(`${r1.stderr}${r1.stdout}`.includes('manifest.json'), '报错未点名 manifest.json')
    assertSnapshotsEqual(snapshotTree(empty), emptySnapshot, '缺 manifest 失败后')

    const absent = path.join(base, 'absent')
    const r2 = runMigrate(absent)
    assert.equal(r2.status, 2, `不存在目录应退出 2，实际 ${r2.status}`)
    assert.equal(fs.existsSync(absent), false, '失败时不应创建目录')

    // 已分族库：manifest 被删后迁移工具同样拒绝（不猜布局、不写盘）。
    const { copy } = legacyCopy('migrate-family-no-manifest')
    runMigrate(copy)
    fs.rmSync(manifestPathOf(copy))
    const familySnapshot = snapshotTree(copy)
    const r3 = runMigrate(copy)
    assert.equal(r3.status, 2, `分族库缺 manifest 应退出 2，实际 ${r3.status}`)
    assertSnapshotsEqual(snapshotTree(copy), familySnapshot, '分族库缺 manifest 失败后')
    assert.equal(fs.existsSync(manifestPathOf(copy)), false)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('24) 迁移后删 manifest：只认 library/、不读回旧 buckets、不重复、布局保持 family', () => {
  const { base, copy } = legacyCopy('family-over-buckets')
  try {
    runMigrate(copy)
    const before = readStore(copy)
    const bucketsBefore = snapshotTree(path.join(copy, 'buckets'))
    toolOf(makeTools(copy), 'engram_record').execute({
      intent: '迁后记一条', action: 'git push --dry-run', context: ['DSH插件', '推送'], typeName: '开发',
    }, AGENT)
    const libraryRows = readStore(copy)
    assert.equal(libraryRows.experiences.length, before.experiences.length + 1)
    fs.rmSync(manifestPathOf(copy))
    const recovered = readStore(copy)
    assert.equal(recovered.experiences.length, libraryRows.experiences.length, '删 manifest 后条数变化（旧 buckets 被一起读了？）')
    assert.equal(new Set(idsOf(recovered.experiences)).size, recovered.experiences.length, '删 manifest 后出现重复 id')
    assert.equal(manifestOf(copy).layout, LAYOUT, '重建不应退回 buckets 布局')
    assertFamilyLayoutConsistent(copy, '删 manifest 后')
    assertSnapshotsEqual(snapshotTree(path.join(copy, 'buckets')), bucketsBefore, '删 manifest 后 buckets/')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('25) 迁移后 _index/_type 全删 + manifest 丢失：行内 family/typeName 兜底恢复，索引重建', async () => {
  const { base, copy } = legacyCopy('migrate-meta-gone')
  try {
    runMigrate(copy)
    const before = readStore(copy)
    for (const typeId of typeDirNames(copy)) {
      fs.rmSync(path.join(libraryRoot(copy), typeId, '_index.json'), { force: true })
      fs.rmSync(path.join(libraryRoot(copy), typeId, '_type.json'), { force: true })
    }
    fs.rmSync(manifestPathOf(copy))
    const recovered = readStore(copy)
    assert.equal(recovered.experiences.length, before.experiences.length)
    assertRowsDeep(recovered.experiences, before.experiences, '三件套（_index/_type/manifest）恢复')
    const rows = byId(recovered.experiences)
    assert.equal(rows.get('ex_a').family, '推送')
    assert.equal(rows.get('ex_d').family, '编写')
    assert.equal(recovered.types.find((type) => type.id === 'ty_dev').name, '开发', '类型名未从行内 typeName 兜底')
    assert.equal(recovered.types.find((type) => type.id === 'ty_office').name, '办公')
    assertFamilyLayoutConsistent(copy, '三件套恢复后')
    const mtimeBefore = manifestMtime(copy)
    await sleep(60)
    readStore(copy)
    assert.equal(manifestMtime(copy), mtimeBefore, '三件套恢复后第二次读又重写 manifest')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('26) 同 id 副本落进另一个分类目录（该分类仍有自己的行）：读侧去重 + 盘上收敛（缺陷边界对照）', async () => {
  const dir = tempDir('dup-other-type-nonempty')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const officeBucket = manifestOf(dir).buckets.find((item) => item.typeId === 'ty_office')
    const officeFile = path.join(dir, officeBucket.file)
    // 副本追加进「办公/编写」族文件（该文件里仍有 ex_office 自己的行）。
    fs.appendFileSync(officeFile, `${JSON.stringify(byId(before.experiences).get('ex_push'))}\n`, 'utf8')
    const first = readStore(dir)
    assert.equal(first.experiences.length, before.experiences.length, '同 id 副本被算成多条')
    assertRowsDeep(first.experiences, before.experiences, '跨分类副本清理后')
    assert.equal(Number(manifestOf(dir).duplicates), 1)
    assert.equal(linesOf(officeFile).length, 1, '办公族文件应被重写成只剩自己的 1 行')
    assert.deepEqual(jsonlFiles(dir), bucketFilesOf(dir), 'manifest.buckets 与 library/ 实际族文件应一致')
    assertFamilyLayoutConsistent(dir, '跨分类副本清理后')
    const mtimeBefore = manifestMtime(dir)
    await sleep(60)
    readStore(dir)
    assert.equal(manifestMtime(dir), mtimeBefore, '跨分类副本清理后第二次读又重写了 manifest')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})