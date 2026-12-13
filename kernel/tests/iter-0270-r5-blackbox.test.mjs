/**
 * 0.27.0 P0 分族存储 · 第 5 轮黑盒验收（R5）
 *
 * 定位：R1~R4 已把公开入口逐段回归过；R5 只做**终态验收**——每条用例都从真实公开入口
 * （迁移 CLI / engram_* 工具 / createEngine 门面 / 只读 store 入口）把库推到某个终态，然后只断言
 * 「最终落盘的事实」：行、族、分类目录、manifest/_index/_type 三件套、旧 buckets 与冷档、收敛性。
 *
 * 覆盖任务书 R5 的六块：
 *  A) 迁移 → 记录（显式 family / 动作标签推导 / 无族）→ 召回 → 反馈；
 *  B) engram_type 全生命周期（create / rename / merge / assign / delete / 空分类）；
 *  C) engram_review 生命周期在分族布局下的终态（retire / stale / revive）+ manifest 丢失；
 *  D) manifest 各种丢失（单丢 / 双丢 / 全丢 / 损坏 / 声明少行 / 截断 / 文件缺失）→ 重建 → 收敛；
 *  E) 迁移工具终态幂等、dry-run 不写盘、缺 manifest 退出码、删 manifest 后的恢复链；
 *  F) 只读 API 不写盘（含 `readStore({cache:true})` / engine.snapshot / coldList）。
 *
 * 约束：不改 kernel/ui/client 源码；不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp；
 * 所有数据目录都在 os.tmpdir()，用例结束即删。不 import familyOf / familyRelPath 等内部实现：
 * 族文件路径一律从 `manifest.buckets` 或 `library/` 目录扫描得到，避免用实现细节「自证」。
 *
 * Run: node --test kernel/tests/iter-0270-r5-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createEngine, createTools } from '../engine.js'
import { readColdStore, readManifest, readStore, writeStore } from '../store.js'

/* ---------------------------------------------------------------- 常量与基础夹具 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const SCHEMA = 3
const AGENT = { agent: { id: 'blackbox-0270-r5' } }
const TS = '2026-11-18T00:00:00.000Z'

/** 基础终态夹具：两个业务分类 + 一个分族 + 一个未分族行。 */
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

/** 迁移夹具：动作标签推导族 / 显式 family 优先 / 无动作标签落未分族。 */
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
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r5-${label}-`))
}

function makeTools(dir, config = {}) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions'), usageLog: false, autoBind: false, ...config }, (definition) => definition)
}

function toolOf(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool !== undefined, `${name} 未注册`)
  return tool
}

function makeEngine(dir) {
  return createEngine({ dataDir: dir, defineTool: (definition) => definition, config: { usageLog: false, autoBind: false, sessionsRoot: path.join(dir, 'sessions') } })
}

function sleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function libraryRoot(dir) {
  return path.join(dir, 'library')
}

function manifestPathOf(dir) {
  return path.join(dir, 'manifest.json')
}

function manifestOf(dir) {
  return JSON.parse(fs.readFileSync(manifestPathOf(dir), 'utf8'))
}

function manifestText(dir) {
  return fs.readFileSync(manifestPathOf(dir), 'utf8')
}

function manifestMtime(dir) {
  return fs.statSync(manifestPathOf(dir)).mtimeMs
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
  for (const typeId of typeDirNames(dir)) {
    let names = []
    try { names = fs.readdirSync(path.join(libraryRoot(dir), typeId)) } catch { names = [] }
    for (const name of names) if (name.endsWith('.jsonl')) out.push(`${typeId}/${name}`)
  }
  return out.sort()
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

function indexOf(dir, typeDir) {
  return JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), typeDir, '_index.json'), 'utf8'))
}

function typeMetaOf(dir, typeDir) {
  return JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), typeDir, '_type.json'), 'utf8'))
}

function byId(rows) {
  return new Map(rows.map((row) => [String(row.id), row]))
}

function idsOf(rows) {
  return rows.map((row) => String(row.id)).sort()
}

/** 按 id 对齐后逐字段深比较（读顺序会变，不能直接比数组顺序）。 */
function assertRowsDeep(actual, expected, label = '') {
  const left = byId(expected)
  const right = byId(actual)
  assert.deepEqual([...right.keys()].sort(), [...left.keys()].sort(), `${label} id 集合不一致`)
  for (const [id, row] of right) assert.deepEqual(row, left.get(id), `${label} ${id} 字段不一致`)
}

/** 类型断言只认 id→name（重建后 description/source 等不保证保留，名字才是事实）。 */
function assertTypeNames(store, expected, label = '') {
  const actual = new Map((store.types || []).map((type) => [String(type.id), String(type.name)]))
  for (const item of expected) {
    const id = String(item.id)
    assert.ok(actual.has(id), `${label} 缺类型 ${id}（当前 ${JSON.stringify([...actual.keys()])}）`)
    assert.equal(actual.get(id), String(item.name), `${label} 类型 ${id} 名字不一致`)
  }
  for (const item of expected) {
    assert.ok([...actual.values()].includes(String(item.name)), `${label} 名字 ${item.name} 丢失`)
  }
}

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex')
}

/** 递归字节快照：相对路径 → sha256（幂等 / 只读不写盘用）。 */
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

function assertSnapshotsEqual(actual, expected, label = '') {
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), `${label} 文件集合变化`)
  for (const key of Object.keys(actual)) assert.equal(actual[key], expected[key], `${label} ${key} 字节变化`)
}

function deleteManifest(dir) {
  fs.rmSync(manifestPathOf(dir), { force: true })
}

function removeMetaFiles(dir, which = { index: true, type: true }) {
  for (const typeDir of typeDirNames(dir)) {
    if (which.index) fs.rmSync(path.join(libraryRoot(dir), typeDir, '_index.json'), { force: true })
    if (which.type) fs.rmSync(path.join(libraryRoot(dir), typeDir, '_type.json'), { force: true })
  }
}

/** 召回结果里所有候选证据的 id 集合。 */
function recallEvidenceIds(recallOut) {
  const ids = new Set()
  for (const candidate of recallOut.candidates || []) {
    for (const evidence of candidate.evidence || []) ids.add(String(evidence.id))
  }
  return ids
}

function stripFamily(row) {
  const copy = { ...row }
  delete copy.family
  return copy
}

/**
 * 分族终态自洽（三件套 + 族文件 + manifest 四处对齐）：
 *  - manifest.buckets ↔ library/ 实际族文件；count/bytes/hash 与实际一致；
 *  - 每个分类目录的 _index.json：families 合计 = total = 实际行数，unfiled 相符；
 *  - 每个分类目录有 _type.json，名字与 manifest.types 一致；
 *  - library/ 下不得有 manifest.types 之外的幽灵目录；
 *  - expectEmptyTypes：显式空分类目录在、_index.created=true、total=0。
 */
function assertLayoutConsistent(dir, label = '', options = {}) {
  const { expectEmptyTypes = [], expectNoBuckets = false } = options
  const manifest = manifestOf(dir)
  assert.equal(manifest.layout, LAYOUT, `${label} manifest.layout 不是 family`)
  assert.equal(manifest.schema, SCHEMA, `${label} manifest.schema 不是 ${SCHEMA}`)
  if (expectNoBuckets) assert.equal(fs.existsSync(path.join(dir, 'buckets')), false, `${label} 不应生成 buckets/`)
  const declaredFiles = manifest.buckets.map((bucket) => String(bucket.file).replace(/^library\//, '')).sort()
  assert.deepEqual(declaredFiles, jsonlFiles(dir), `${label} manifest.buckets 与 library/ 实际族文件不一致`)
  const typeNameById = new Map((manifest.types || []).map((type) => [String(type.id), String(type.name || '')]))
  let total = 0
  for (const bucket of manifest.buckets) {
    const file = path.join(dir, String(bucket.file))
    const text = fs.readFileSync(file, 'utf8')
    const lines = text.split('\n').filter((line) => line.trim() !== '')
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
    assert.equal(Number(entry.bytes), Number(bucket.bytes), `${label} ${typeDir}/_index.json 中 ${path.basename(String(bucket.file))} bytes 不符`)
    assert.equal(String(entry.hash), String(bucket.hash), `${label} ${typeDir}/_index.json 中 ${path.basename(String(bucket.file))} hash 不符`)
  }
  assert.equal(
    manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0),
    total,
    `${label} manifest.buckets 声明总数 ≠ 实际行数`,
  )
  for (const typeDir of typeDirNames(dir)) {
    assert.ok(typeNameById.has(typeDir), `${label} library/${typeDir} 是 manifest.types 之外的幽灵目录`)
    const typeLines = jsonlFiles(dir)
      .filter((rel) => rel.startsWith(`${typeDir}/`))
      .reduce((sum, rel) => sum + linesOf(path.join(dir, 'library', rel)).length, 0)
    const index = indexOf(dir, typeDir)
    assert.equal(Number(index.total), typeLines, `${label} ${typeDir}/_index.json total ≠ 该分类行数`)
    const families = Array.isArray(index.families) ? index.families : []
    assert.equal(
      families.reduce((sum, item) => sum + (Number(item.count) || 0), 0),
      typeLines,
      `${label} ${typeDir}/_index.json families 合计 ≠ 该分类行数`,
    )
    const unfiled = families.filter((item) => item.family === '未分族').reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    assert.equal(Number(index.unfiled), unfiled, `${label} ${typeDir}/_index.json unfiled 不符`)
  }
  for (const item of expectEmptyTypes) {
    const typeDir = String(item.dir)
    assert.ok(fs.existsSync(path.join(libraryRoot(dir), typeDir)), `${label} 显式空分类目录不存在：${typeDir}`)
    const index = indexOf(dir, typeDir)
    assert.equal(index.created, true, `${label} ${typeDir}/_index.json 缺 created:true`)
    assert.equal(Number(index.total) || 0, 0, `${label} ${typeDir}/_index.json total 应为 0`)
    if (item.name !== undefined) assert.equal(typeMetaOf(dir, typeDir).name, item.name, `${label} ${typeDir}/_type.json 名字不符`)
  }
  return { manifest, total }
}

/** 读自愈收敛：第一次读之后 manifest 已与磁盘一致，第二次读不得再重写。 */
async function assertConverged(dir, label = '') {
  const before = manifestMtime(dir)
  await sleep(60)
  readStore(dir)
  assert.equal(manifestMtime(dir), before, `${label} 第二次 readStore 又重写了 manifest（未收敛）`)
}

/** 某族名对应的族文件绝对路径（从 manifest.buckets 取，不用内部实现）。 */
function familyFile(dir, family) {
  const manifest = manifestOf(dir)
  const bucket = manifest.buckets.find((item) => String(item.family) === String(family))
  assert.ok(bucket !== undefined, `manifest.buckets 里没有族 ${family}`)
  return path.join(dir, String(bucket.file))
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

/** 迁移并断言校验通过，返回 copy 目录与迁移后（family 已回填）的基线 store。 */
function migratedCopy(label, seed = migrateSeed()) {
  const { base, src, copy } = legacyCopy(label, seed)
  const result = runMigrate(copy)
  assert.equal(result.status, 0, `迁移退出码 ${result.status}：${result.stderr}`)
  const report = migrateReport(result.stdout)
  assert.equal(report.problemsCount, 0, `迁移一致性校验有差异：${JSON.stringify(report.problems)}`)
  assert.equal(report.layout, LAYOUT)
  assert.equal(report.schema, SCHEMA)
  const before = readStore(copy)
  assert.equal(readStore(src).experiences.length, before.experiences.length, '迁移前后条数不一致（夹具级）')
  return { base, copy, before, report }
}

/* ================================================================ A) 终态主链 */

test('01) 迁移终态：layout family / schema3 / 三件套对齐 / 旧 buckets 字节不动 / 除 family 外 0 差异', () => {
  const { base, src, copy } = legacyCopy('migrate-terminal')
  try {
    const bucketsBefore = snapshotTree(path.join(copy, 'buckets'))
    const beforeRows = byId(readStore(copy).experiences)
    const result = runMigrate(copy)
    assert.equal(result.status, 0, `迁移退出码 ${result.status}：${result.stderr}`)
    const report = migrateReport(result.stdout)
    assert.equal(report.problemsCount, 0, `迁移一致性问题：${JSON.stringify(report.problems)}`)
    assert.equal(report.layout, LAYOUT)
    assert.equal(report.schema, SCHEMA)
    assert.equal(report.buckets, 5, `迁移后应有 5 个族文件（推送/校验/未分族/编写/发布），实际 ${report.buckets}`)
    const terminalFamilies = manifestOf(copy).buckets.map((bucket) => `${bucket.typeId}/${bucket.family}`).sort()
    assert.deepEqual(
      terminalFamilies,
      ['ty_dev/推送', 'ty_dev/校验', 'ty_dev/未分族', 'ty_dev/发布', 'ty_office/编写'].sort(),
      `迁移终态族文件集合不对：${JSON.stringify(terminalFamilies)}`,
    )

    const after = readStore(copy)
    assert.equal(after.experiences.length, beforeRows.size)
    for (const [id, row] of byId(after.experiences)) {
      assert.deepEqual(stripFamily(row), stripFamily(beforeRows.get(id)), `${id} 除 family 外字段被迁移改动`)
    }
    assert.equal(byId(after.experiences).get('ex_a').family, '推送', '动作标签推导族失败')
    assert.equal(byId(after.experiences).get('ex_c').family, undefined, '无动作标签不应被硬塞族')
    assert.equal(byId(after.experiences).get('ex_e').family, '发布', '显式 family 应优先')
    assertTypeNames(after, [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], '迁移终态')
    assertLayoutConsistent(copy, '迁移终态')
    assert.equal(fs.existsSync(path.join(copy, 'library')), true, '迁移后应有 library/')
    assertSnapshotsEqual(snapshotTree(path.join(copy, 'buckets')), bucketsBefore, '迁移后旧 buckets/')
    assert.equal(readStore(src).experiences.length, after.experiences.length, '迁移前后条数不一致')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('02) 迁移后记录三态终态：显式族 / 动作标签推导族 / 无族，族文件集合与旧行不变', () => {
  const { base, copy, before } = migratedCopy('record-three-ways')
  try {
    const tools = makeTools(copy)
    const record = toolOf(tools, 'engram_record')
    const explicit = record.execute({ intent: '终态显式族发布', action: 'git push --tags', context: ['DSH插件', '推送'], family: '发布', typeName: '开发', outcome: 'success' }, AGENT)
    const derived = record.execute({ intent: '终态按标签成族', action: 'npm run verify', context: ['DSH插件', '校验'], typeName: '开发', outcome: 'success' }, AGENT)
    const unfiled = record.execute({ intent: '终态无动作标签', action: '写一段说明', context: ['DSH插件'], typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(explicit.action, 'added')
    assert.equal(derived.action, 'added')
    assert.equal(unfiled.action, 'added')

    const after = readStore(copy)
    assert.equal(after.experiences.length, before.experiences.length + 3)
    const rows = byId(after.experiences)
    assert.equal(rows.get(explicit.id).family, '发布', '显式 family 应压过动作标签「推送」')
    assert.equal(rows.get(derived.id).family, '校验', '未显式给族时应取第一个动作标签')
    assert.equal(rows.get(unfiled.id).family, undefined, '没有族键的行不应被硬塞族')
    for (const row of before.experiences) assert.deepEqual(rows.get(row.id), row, `${row.id} 被新记录改动`)

    const families = manifestOf(copy).buckets.map((bucket) => `${bucket.typeId}/${bucket.family}`).sort()
    assert.deepEqual(families, ['ty_dev/发布', 'ty_dev/推送', 'ty_dev/校验', 'ty_dev/未分族', 'ty_office/编写'].sort(), '终态族文件集合不对')
    assertLayoutConsistent(copy, '三态记录终态')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('03) 同做法重记改族终态：无族→显式族→另一族，行只一条、hits+1、旧族文件清理', () => {
  const dir = tempDir('refamily-terminal')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const first = record.execute({ intent: '重记改族任务', action: '重记改族做法', context: ['DSH插件'], typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(first.action, 'added')
    const afterFirst = readStore(dir)
    assert.equal(afterFirst.experiences.length, 5)
    assert.equal(byId(afterFirst.experiences).get(first.id).family, undefined, '无动作标签时不应有族')

    const second = record.execute({ intent: '重记改族任务', action: '重记改族做法', context: ['DSH插件'], family: '显式族', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(second.action, 'updated')
    assert.equal(second.id, first.id, '同做法重记不应新开一条')
    const afterSecond = readStore(dir)
    assert.equal(afterSecond.experiences.length, 5)
    assert.equal(byId(afterSecond.experiences).get(first.id).family, '显式族')
    assert.equal(byId(afterSecond.experiences).get(first.id).hits, 2)
    assert.ok(jsonlFiles(dir).includes(`ty_dev/${path.basename(familyFile(dir, '显式族'))}`), '显式族文件未生成')
    // 种子里的 ex_unfiled 仍在未分族族文件里；被改族的那条必须已经离开。
    const unfiledRows = linesOf(familyFile(dir, '未分族')).map((line) => JSON.parse(line))
    assert.deepEqual(unfiledRows.map((row) => row.id), ['ex_unfiled'], '该行离开未分族后未分族族文件应只剩种子行')

    const third = record.execute({ intent: '重记改族任务', action: '重记改族做法', context: ['DSH插件'], family: '推送', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(third.action, 'updated')
    assert.equal(third.id, first.id)
    const afterThird = readStore(dir)
    assert.equal(afterThird.experiences.length, 5)
    assert.equal(byId(afterThird.experiences).get(first.id).family, '推送')
    assert.equal(manifestOf(dir).buckets.some((bucket) => bucket.family === '显式族'), false, '改族后旧族文件应清理')
    assert.equal(linesOf(familyFile(dir, '推送')).length, 2, '推送族应有种子行 + 改族后的行')
    assertLayoutConsistent(dir, '重记改族终态')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('04) 召回终态：三族各自命中、迁移旧族命中，召回后整树字节不变（只读）', () => {
  const { base, copy } = migratedCopy('recall-terminal')
  try {
    const tools = makeTools(copy)
    const record = toolOf(tools, 'engram_record')
    const explicit = record.execute({ intent: '终态召回显式族发布', action: 'git push --follow-tags', context: ['DSH插件', '推送'], family: '发布', typeName: '开发', outcome: 'success' }, AGENT)
    const derived = record.execute({ intent: '终态召回标签成族', action: 'npm run verify:all', context: ['DSH插件', '校验'], typeName: '开发', outcome: 'success' }, AGENT)
    const unfiled = record.execute({ intent: '终态召回无族兜底', action: '随便写点', context: ['DSH插件'], typeName: '开发', outcome: 'success' }, AGENT)
    const before = snapshotTree(copy)

    const recall = toolOf(tools, 'engram_recall')
    const cases = [
      ['终态召回显式族发布', explicit.id],
      ['终态召回标签成族', derived.id],
      ['终态召回无族兜底', unfiled.id],
      ['推送发布', 'ex_a'],
      ['显式族优先', 'ex_e'],
    ]
    for (const [query, id] of cases) {
      const out = recall.execute({ intent: query, limit: 8, all: true }, AGENT)
      const ids = recallEvidenceIds(out)
      assert.ok(ids.has(String(id)), `${query} 未命中 ${id}（实际 ${JSON.stringify([...ids])}）`)
    }
    assertSnapshotsEqual(snapshotTree(copy), before, '召回调用后')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('05) 反馈终态：只改目标行 G/账本，其他行逐字段不变，非所属族文件字节不动', () => {
  const { base, copy } = migratedCopy('feedback-terminal')
  try {
    const tools = makeTools(copy)
    const verifyFile = familyFile(copy, '校验')
    const verifyBytesBefore = fs.readFileSync(verifyFile)
    const before = readStore(copy)

    const fb = toolOf(tools, 'engram_feedback').execute({ id: 'ex_a', result: 'helped', note: 'R5 黑盒终态' }, AGENT)
    assert.equal(fb.action, 'feedback')
    assert.equal(fb.id, 'ex_a')
    const after = readStore(copy)
    const changed = byId(after.experiences)
    assert.equal(changed.get('ex_a').G, fb.G_after, '反馈后 G 未落盘')
    assert.equal(changed.get('ex_a').feedback.helped, 1)
    assert.equal(changed.get('ex_a').family, '推送', '反馈不应改族')
    for (const row of before.experiences.filter((item) => item.id !== 'ex_a')) {
      assert.deepEqual(changed.get(row.id), row, `${row.id} 不应被反馈改动`)
    }
    assert.deepEqual(fs.readFileSync(verifyFile), verifyBytesBefore, '非所属族文件被反馈写盘抖动')
    assertLayoutConsistent(copy, '反馈终态')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

/* ================================================================ B) engram_type 全生命周期 */

test('06) 类型全生命周期终态：create/rename/记录/assign/merge/delete 后磁盘与 manifest 完全一致', () => {
  const dir = tempDir('type-lifecycle')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const record = toolOf(tools, 'engram_record')

    const a = typeTool.execute({ action: 'create', name: '空甲' }, AGENT)
    const b = typeTool.execute({ action: 'create', name: '空乙' }, AGENT)
    assert.equal(a.action, 'create')
    assert.equal(b.action, 'create')
    const renamed = typeTool.execute({ action: 'rename', name: '空甲', newName: '空丙' }, AGENT)
    assert.equal(renamed.to, '空丙')
    assert.equal(typeDirNames(dir).includes(String(a.typeId)), true, '改名不应搬分类目录（目录名是 typeId）')
    assert.equal(typeMetaOf(dir, a.typeId).name, '空丙', '改名后 _type.json 未同步')
    const rec = record.execute({ intent: '空丙的第一条', action: '写空丙', context: ['DSH插件', '校验'], family: '校验', typeName: '空丙', outcome: 'success' }, AGENT)
    assert.equal(rec.typeName, '空丙')
    const d = typeTool.execute({ action: 'create', name: '空丁' }, AGENT)
    const assigned = typeTool.execute({ action: 'assign', id: 'ex_push', name: '空丁' }, AGENT)
    assert.equal(assigned.changed, true)
    const merged = typeTool.execute({ action: 'merge', names: ['空丙', '空乙'], newName: '研发' }, AGENT)
    assert.equal(merged.action, 'merge')
    assert.equal(merged.moved, 1)
    assert.equal(merged.removed, 2)
    const deleted = typeTool.execute({ action: 'delete', name: '空丁' }, AGENT)
    assert.equal(deleted.action, 'delete')
    assert.equal(deleted.moved, 1)

    const terminal = readStore(dir)
    const names = terminal.types.map((type) => type.name).sort()
    assert.deepEqual(names, ['办公', '开发', '未分类', '研发'].sort(), `终态类型集合不对：${JSON.stringify(names)}`)
    for (const gone of ['空甲', '空乙', '空丙', '空丁']) {
      assert.equal(terminal.types.some((type) => type.name === gone), false, `${gone} 应已被改名/合并/删除`)
    }
    const rows = byId(terminal.experiences)
    assert.equal(rows.get(rec.id).typeName, '研发', '被合并分类的经验未改挂目标')
    assert.equal(rows.get(rec.id).family, '校验', '合并不应改族名')
    assert.equal(rows.get('ex_push').typeName, '未分类', '被删分类的经验应挂未分类')
    assert.equal(rows.get('ex_push').family, '推送', '删除分类不应改族名')
    assert.equal(typeDirNames(dir).includes(String(a.typeId)), false, '被合并的源分类目录未清理')
    assert.equal(typeDirNames(dir).includes(String(merged.targetId)), true, '合并目标分类目录不存在')
    assert.equal(typeDirNames(dir).includes(String(d.typeId)), false, '被删分类目录未清理')
    assert.equal(typeDirNames(dir).includes(String(b.typeId)), false, '被合并分类目录未清理')
    assertLayoutConsistent(dir, '类型生命周期终态')

    const beforeLoss = readStore(dir)
    deleteManifest(dir)
    const rebuilt = readStore(dir)
    assertRowsDeep(rebuilt.experiences, beforeLoss.experiences, '类型生命周期 + 删 manifest')
    assertTypeNames(rebuilt, [
      { id: 'ty_dev', name: '开发' },
      { id: 'ty_office', name: '办公' },
      { id: 'ty_other', name: '未分类' },
      { id: String(merged.targetId), name: '研发' },
    ], '类型生命周期 + 删 manifest')
    assert.equal(rebuilt.types.some((type) => ['空甲', '空乙', '空丙', '空丁'].includes(type.name)), false, '删 manifest 后被删分类复活')
    assertLayoutConsistent(dir, '类型生命周期 + 删 manifest')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('07) engram_review 生命周期终态：retire/stale 在 manifest 丢失后保留，召回隐藏、due 只列 stale，revive 可复活', () => {
  const dir = tempDir('review-lifecycle')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const review = toolOf(tools, 'engram_review')
    const retired = review.execute({ action: 'retire', id: 'ex_push', note: '终态退休' }, AGENT)
    assert.equal(retired.lifecycle, 'retired')
    const staled = review.execute({ action: 'stale', id: 'ex_verify', note: '终态过时' }, AGENT)
    assert.equal(staled.lifecycle, 'stale')

    // 退休行不再出现在召回里。
    const recallIds = recallEvidenceIds(toolOf(tools, 'engram_recall').execute({ intent: '推送发布安装一条龙', limit: 8, all: true }, AGENT))
    assert.equal(recallIds.has('ex_push'), false, '退休经验仍被召回')

    deleteManifest(dir)
    const rebuilt = readStore(dir)
    const push = byId(rebuilt.experiences).get('ex_push')
    const verify = byId(rebuilt.experiences).get('ex_verify')
    assert.ok(typeof push.retired_at === 'string' && push.retired_at !== '', '退休状态在重建后丢失')
    assert.equal(push.family, '推送', '退休行的族在重建后丢失')
    assert.ok(typeof verify.stale_at === 'string' && verify.stale_at !== '', '过时状态在重建后丢失')
    assert.equal(verify.family, '校验')

    const due = review.execute({ action: 'due', limit: 50 }, AGENT)
    const dueIds = (due.rows || []).map((row) => String(row.id))
    assert.deepEqual(dueIds.sort(), ['ex_verify'], `due 清单不对：${JSON.stringify(dueIds)}`)

    const revived = review.execute({ action: 'revive', id: 'ex_push', note: '终态复活' }, AGENT)
    assert.equal(revived.lifecycle, 'active')
    deleteManifest(dir)
    const afterRevive = readStore(dir)
    const push2 = byId(afterRevive.experiences).get('ex_push')
    assert.equal(push2.retired_at, null, '复活后 retired_at 未清')
    assert.ok(Array.isArray(push2.history) && push2.history.some((item) => item.type === 'revived'), '复活历史在重建后丢失')
    assertLayoutConsistent(dir, '复核生命周期 + 删 manifest')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('08) createEngine 门面终态：record→recall→feedback→types→snapshot（storage 含 library）→删 manifest 自愈收敛', async () => {
  const dir = tempDir('engine-terminal')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const engine = makeEngine(dir)
    const rec = engine.record({ intent: '引擎终态显式族', action: '做引擎终态', context: ['DSH插件', '校验'], family: '引擎族', typeName: '开发', outcome: 'success' })
    assert.equal(rec.action, 'added')
    assert.equal(rec.typeName, '开发')
    assert.ok(recallEvidenceIds(engine.recall({ intent: '引擎终态显式族', limit: 5, all: true })).has(rec.id), '引擎门面记录未被召回')
    assert.equal(engine.feedback({ id: rec.id, result: 'helped' }).action, 'feedback')
    assert.ok(engine.types({ action: 'list' }).types.some((type) => type.name === '开发'))
    assert.equal(byId(readStore(dir).experiences).get(rec.id).family, '引擎族')

    const snap = engine.snapshot()
    assert.equal(snap.exists, true)
    assert.equal(snap.manifest.layout, LAYOUT)
    assert.equal(snap.manifest.schema, SCHEMA)
    assert.equal(snap.storage.bucketFiles, jsonlFiles(dir).length, 'snapshot.storage.bucketFiles 应等于 library/ 族文件数')
    assert.ok(snap.storage.bucketBytes > 0, 'snapshot.storage.bucketBytes 未统计 library/')
    assert.ok(snap.storage.totalBytes >= snap.storage.bucketBytes)

    const beforeLoss = engine.readHot()
    deleteManifest(dir)
    const afterLoss = engine.snapshot()
    assert.equal(afterLoss.exists, true)
    assert.equal(afterLoss.manifest.layout, LAYOUT, '删 manifest 后 snapshot 未自愈为分族布局')
    assert.equal(afterLoss.manifest.schema, SCHEMA)
    const hot = engine.readHot()
    assert.equal(hot.experiences.length, beforeLoss.experiences.length)
    assertRowsDeep(hot.experiences, beforeLoss.experiences, 'engine snapshot 自愈后 readHot')
    assertLayoutConsistent(dir, '引擎门面自愈终态')
    await assertConverged(dir, '引擎门面自愈')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ C) manifest 丢失 → 重建 → 收敛 */

test('09) 终态后删 manifest：行/族/名字/空分类完整恢复，三件套对齐且第二次读不再写盘', async () => {
  const dir = tempDir('manifest-lost-terminal')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const empty = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    toolOf(tools, 'engram_record').execute({ intent: '删 manifest 前最后一条', action: '写最后一条', context: ['DSH插件', '校验'], family: '校验', typeName: '开发', outcome: 'success' }, AGENT)
    const before = readStore(dir)
    deleteManifest(dir)
    const after = readStore(dir)
    assert.equal(after.experiences.length, before.experiences.length)
    assertRowsDeep(after.experiences, before.experiences, '删 manifest 后')
    assertTypeNames(after, [
      { id: 'ty_dev', name: '开发' },
      { id: 'ty_office', name: '办公' },
      { id: empty.typeId, name: '空分类甲' },
    ], '删 manifest 后')
    assertLayoutConsistent(dir, '删 manifest 后', { expectEmptyTypes: [{ dir: empty.typeId, name: '空分类甲' }] })
    assert.equal(manifestOf(dir).schema, SCHEMA, '重建后 schema 不是 3')
    await assertConverged(dir, '删 manifest 后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('10) 删 manifest + _index：族名从行内 family 恢复（含 a/b、a:b），索引重建、收敛', async () => {
  const dir = tempDir('manifest-index-lost')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'ex_slash', typeId: 'ty_dev', typeName: '开发', family: 'a/b', intent: '斜杠族', action: 'x', context: ['DSH插件', '推送'], outcome: 'success' },
        { id: 'ex_colon', typeId: 'ty_dev', typeName: '开发', family: 'a:b', intent: '冒号族', action: 'y', context: ['DSH插件', '校验'], outcome: 'success' },
        { id: 'ex_plain', typeId: 'ty_dev', typeName: '开发', family: '普通', intent: '普通族', action: 'z', context: ['DSH插件', '编写'], outcome: 'success' },
      ],
    }, { layout: LAYOUT })
    const before = readStore(dir)
    removeMetaFiles(dir, { index: true, type: false })
    deleteManifest(dir)
    const after = readStore(dir)
    assert.equal(after.experiences.length, 3)
    assert.equal(byId(after.experiences).get('ex_slash').family, 'a/b')
    assert.equal(byId(after.experiences).get('ex_colon').family, 'a:b')
    assert.equal(byId(after.experiences).get('ex_plain').family, '普通')
    assertRowsDeep(after.experiences, before.experiences, '删 manifest+_index 后')
    assertTypeNames(after, [{ id: 'ty_dev', name: '开发' }], '删 manifest+_index 后')
    for (const typeDir of typeDirNames(dir)) {
      assert.ok(fs.existsSync(path.join(libraryRoot(dir), typeDir, '_index.json')), `${typeDir}/_index.json 未重建`)
    }
    assertLayoutConsistent(dir, '删 manifest+_index 后')
    await assertConverged(dir, '删 manifest+_index')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('11) 删 manifest + _type：分类名从 _index 声明的目录恢复，显式空分类不丢（名字可退化为 id）', async () => {
  const dir = tempDir('manifest-type-lost')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const empty = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    const before = readStore(dir)
    removeMetaFiles(dir, { index: false, type: true })
    deleteManifest(dir)
    const after = readStore(dir)
    assertRowsDeep(after.experiences, before.experiences, '删 manifest+_type 后')
    assertTypeNames(after, [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], '删 manifest+_type 后')
    const emptyType = after.types.find((type) => String(type.id) === String(empty.typeId))
    assert.ok(emptyType !== undefined, '显式空分类在 _type 丢失后消失（_index 声明仍应保留它）')
    assert.ok(typeof emptyType.name === 'string' && emptyType.name !== '', '空分类名字为空')
    assertTypeNames(after, [{ id: empty.typeId, name: emptyType.name }], '空分类')
    assert.equal(typeMetaOf(dir, empty.typeId).name, emptyType.name, '重建的 _type.json 与内存类型名不一致')
    assertLayoutConsistent(dir, '删 manifest+_type 后', { expectEmptyTypes: [{ dir: empty.typeId, name: emptyType.name }] })
    await assertConverged(dir, '删 manifest+_type')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('12) manifest 损坏（非法 JSON）+ 元数据全丢：数据完整、不生成 buckets、布局仍是 family、收敛', async () => {
  const dir = tempDir('corrupt-all-lost')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    removeMetaFiles(dir)
    fs.writeFileSync(manifestPathOf(dir), '{ this is not json', 'utf8')
    const after = readStore(dir)
    assertRowsDeep(after.experiences, before.experiences, '损坏 manifest + 元数据全丢')
    assertTypeNames(after, [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], '损坏 manifest + 元数据全丢')
    assertLayoutConsistent(dir, '损坏 manifest + 元数据全丢', { expectNoBuckets: true })
    assert.equal(manifestOf(dir).schema, SCHEMA)
    await assertConverged(dir, '损坏 manifest + 元数据全丢')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('13) 删 manifest + _index 声明 count 偏小（外部追加）：不丢行，按实际行数重建', () => {
  const dir = tempDir('declared-smaller')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const index = indexOf(dir, 'ty_dev')
    const verify = index.families.find((item) => item.family === '校验')
    assert.ok(verify !== undefined)
    verify.count = 0
    fs.writeFileSync(path.join(libraryRoot(dir), 'ty_dev', '_index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
    deleteManifest(dir)
    const after = readStore(dir)
    assert.equal(after.experiences.length, before.experiences.length, '声明偏小不应丢行')
    assertRowsDeep(after.experiences, before.experiences, '声明偏小重建')
    assertLayoutConsistent(dir, '声明偏小重建')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('14) 删 manifest + 族文件被清空（声明 count 偏大）：拒绝重建、不写 manifest、不改文件；补回后恢复', () => {
  const dir = tempDir('declared-larger')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const file = familyFile(dir, '校验')
    const original = fs.readFileSync(file)
    fs.writeFileSync(file, '', 'utf8')
    deleteManifest(dir)
    assert.throws(() => readStore(dir), /分族文件损坏|索引声明/, '截断后应拒绝用不完整快照重建')
    assert.equal(fs.existsSync(manifestPathOf(dir)), false, '拒绝重建时不应写出 manifest')
    assert.equal(linesOf(file).length, 0, '读路径不应改动被清空的文件')
    fs.writeFileSync(file, original)
    const after = readStore(dir)
    assertRowsDeep(after.experiences, before.experiences, '补回后')
    assertLayoutConsistent(dir, '补回后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('15) 删 manifest + 声明的族文件缺失：拒绝重建（报错点名文件）、不写 manifest；补回后恢复', () => {
  const dir = tempDir('declared-missing')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const file = familyFile(dir, '校验')
    const original = fs.readFileSync(file)
    fs.rmSync(file)
    deleteManifest(dir)
    assert.throws(() => readStore(dir), /分族文件损坏|分片丢失|族文件读取失败/, '族文件缺失时应拒绝重建')
    assert.equal(fs.existsSync(manifestPathOf(dir)), false, '拒绝重建时不应写出 manifest')
    fs.writeFileSync(file, original)
    const after = readStore(dir)
    assertRowsDeep(after.experiences, before.experiences, '补回缺失族文件后')
    assertLayoutConsistent(dir, '补回缺失族文件后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('16) 只有空分类的库删 manifest：空分类保留、manifest 重建、第二次读稳定', async () => {
  const dir = tempDir('only-empty-types')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: LAYOUT })
    const tools = makeTools(dir)
    const a = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    const b = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类乙' }, AGENT)
    deleteManifest(dir)
    const recovered = readStore(dir)
    assertTypeNames(recovered, [{ id: a.typeId, name: '空分类甲' }, { id: b.typeId, name: '空分类乙' }], '只有空分类')
    assert.equal(fs.existsSync(manifestPathOf(dir)), true, '只有空分类的库删 manifest 后未重建 manifest')
    assertLayoutConsistent(dir, '只有空分类的库', {
      expectEmptyTypes: [{ dir: a.typeId, name: '空分类甲' }, { dir: b.typeId, name: '空分类乙' }],
    })
    assert.equal(readStore(dir).types.map((type) => type.name).includes('空分类甲'), true)
    await assertConverged(dir, '只有空分类的库')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('17) 同一库连续丢三次 manifest：每次终态字节稳定、行/族/目录无漂移（收敛）', async () => {
  const dir = tempDir('repeat-loss')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    toolOf(tools, 'engram_record').execute({ intent: '连续丢失前记录', action: '写记录', context: ['DSH插件', '校验'], family: '校验', typeName: '开发', outcome: 'success' }, AGENT)
    const expected = readStore(dir)
    const expectedDirs = typeDirNames(dir)
    deleteManifest(dir)
    readStore(dir)
    const stableSnapshot = snapshotTree(dir)
    const stableManifest = manifestText(dir)
    for (let round = 2; round <= 3; round += 1) {
      const beforeRound = readStore(dir)
      assertRowsDeep(beforeRound.experiences, expected.experiences, `第 ${round} 次丢失前`)
      deleteManifest(dir)
      const afterRound = readStore(dir)
      assertRowsDeep(afterRound.experiences, expected.experiences, `第 ${round} 次重建`)
      assert.deepEqual(typeDirNames(dir), expectedDirs, `第 ${round} 次重建后分类目录漂移`)
      assert.equal(manifestText(dir), stableManifest, `第 ${round} 次重建的 manifest 与首次不一致（未收敛）`)
      assertSnapshotsEqual(snapshotTree(dir), stableSnapshot, `第 ${round} 次重建后整树字节`)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ D) 迁移工具终态契约 */

test('18) 迁移工具终态幂等：迁移后记录/改名/合并/建空分类，再迁两次 0 差异、字节一致、布局不退', () => {
  const { base, copy, before } = migratedCopy('migrate-idempotent')
  try {
    const bucketsBefore = snapshotTree(path.join(copy, 'buckets'))
    const tools = makeTools(copy)
    const record = toolOf(tools, 'engram_record')
    const typeTool = toolOf(tools, 'engram_type')
    const rec = record.execute({ intent: '迁移后终态记录', action: '终态做法', context: ['DSH插件', '校验'], family: '校验', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(rec.action, 'added')
    assert.equal(typeTool.execute({ action: 'rename', name: '办公', newName: '办公事务' }, AGENT).to, '办公事务')
    assert.equal(typeTool.execute({ action: 'merge', names: ['办公事务'], newName: '研发' }, AGENT).moved, 1)
    const empty = typeTool.execute({ action: 'create', name: '空分类甲' }, AGENT)
    assert.equal(empty.action, 'create')
    assert.equal(readStore(copy).experiences.length, before.experiences.length + 1)

    const first = runMigrate(copy)
    assert.equal(first.status, 0, `迁移退出码 ${first.status}：${first.stderr}`)
    const report = migrateReport(first.stdout)
    assert.equal(report.problemsCount, 0, `一致性差异：${JSON.stringify(report.problems)}`)
    assert.equal(report.layout, LAYOUT)
    assert.equal(report.schema, SCHEMA)
    const afterFirst = snapshotTree(copy)
    const second = runMigrate(copy)
    assert.equal(second.status, 0)
    assert.equal(migrateReport(second.stdout).problemsCount, 0)
    assertSnapshotsEqual(snapshotTree(copy), afterFirst, '迁移工具二次幂等')
    assert.equal(manifestOf(copy).layout, LAYOUT)
    assert.equal(manifestOf(copy).schema, SCHEMA)
    assert.equal(readStore(copy).experiences.length, before.experiences.length + 1)
    assertLayoutConsistent(copy, '迁移幂等终态', { expectEmptyTypes: [{ dir: empty.typeId, name: '空分类甲' }] })
    assertSnapshotsEqual(snapshotTree(path.join(copy, 'buckets')), bucketsBefore, '迁移幂等后旧 buckets/')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('19) 迁移工具 dry-run 终态：分族库不写盘（整树字节不变）、输出族分布、真迁移仍幂等', () => {
  const { base, copy } = migratedCopy('dry-run-terminal')
  try {
    const before = snapshotTree(copy)
    const dry = runMigrate(copy, ['--dry-run'])
    assert.equal(dry.status, 0, `dry-run 退出码 ${dry.status}：${dry.stderr}`)
    assert.ok(/dry-run：只统计，不写盘/.test(dry.stdout), 'dry-run 未声明不写盘')
    assert.ok(/\[migrate\] 经验 \d+ 条/.test(dry.stdout), 'dry-run 未输出经验条数')
    assertSnapshotsEqual(snapshotTree(copy), before, 'dry-run')
    assert.equal(manifestOf(copy).layout, LAYOUT, 'dry-run 后布局退回')
    const real = runMigrate(copy)
    assert.equal(real.status, 0)
    assert.equal(migrateReport(real.stdout).problemsCount, 0)
    const afterFirst = snapshotTree(copy)
    const again = runMigrate(copy)
    assert.equal(again.status, 0)
    assertSnapshotsEqual(snapshotTree(copy), afterFirst, 'dry-run 后真迁移幂等')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('20) 迁移工具缺 manifest：空目录 / 不存在目录 / 分族库均退出 2 且不写盘', () => {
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

    const { base: familyBase, copy } = migratedCopy('no-manifest-family')
    try {
      deleteManifest(copy)
      const familySnapshot = snapshotTree(copy)
      const r3 = runMigrate(copy)
      assert.equal(r3.status, 2, `分族库缺 manifest 应退出 2，实际 ${r3.status}`)
      assertSnapshotsEqual(snapshotTree(copy), familySnapshot, '分族库缺 manifest 失败后')
      assert.equal(fs.existsSync(manifestPathOf(copy)), false)
    } finally {
      fs.rmSync(familyBase, { recursive: true, force: true })
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('21) 终态恢复链：删 manifest → 迁移工具拒绝(2) → readStore 自愈 → 迁移工具成功且二次幂等', () => {
  const { base, copy } = migratedCopy('recovery-chain')
  try {
    const expected = readStore(copy)
    const bucketsBefore = snapshotTree(path.join(copy, 'buckets'))
    deleteManifest(copy)
    const missingSnapshot = snapshotTree(copy)
    const refused = runMigrate(copy)
    assert.equal(refused.status, 2, `缺 manifest 时应拒绝迁移，实际 ${refused.status}`)
    assertSnapshotsEqual(snapshotTree(copy), missingSnapshot, '拒绝迁移后不应写盘')

    // 客户端的读入口负责自愈：readStore 从 library/ 重建 manifest。
    const healed = readStore(copy)
    assertRowsDeep(healed.experiences, expected.experiences, '读自愈后')
    assert.equal(fs.existsSync(manifestPathOf(copy)), true, '读自愈未写出 manifest')

    const migrated = runMigrate(copy)
    assert.equal(migrated.status, 0, `自愈后迁移退出码 ${migrated.status}：${migrated.stderr}`)
    assert.equal(migrateReport(migrated.stdout).problemsCount, 0)
    const afterFirst = snapshotTree(copy)
    const again = runMigrate(copy)
    assert.equal(again.status, 0)
    assertSnapshotsEqual(snapshotTree(copy), afterFirst, '恢复链二次迁移幂等')
    assertSnapshotsEqual(snapshotTree(path.join(copy, 'buckets')), bucketsBefore, '恢复链后旧 buckets/')
    assertLayoutConsistent(copy, '恢复链终态')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('22) 冷档终态保留：迁移 / 记录 / 删 manifest 重建后冷档登记与冷档行都还在', () => {
  const { base, src } = legacyCopy('cold-preserved')
  const copy = path.join(base, 'copy')
  try {
    const coldRow = { id: 'ex_cold', typeId: 'ty_dev', typeName: '开发', family: '旧族', intent: '冷档旧记录', action: 'old', lastSeenAt: '2025-03-01T00:00:00.000Z', outcome: 'success' }
    fs.mkdirSync(path.join(copy, 'cold'), { recursive: true })
    const coldText = `${JSON.stringify(coldRow)}\n`
    fs.writeFileSync(path.join(copy, 'cold', '2025-a.jsonl'), coldText, 'utf8')
    const manifest = manifestOf(copy)
    manifest.cold = {
      years: [{ year: 2025, count: 1, bytes: Buffer.byteLength(coldText), files: [{ file: 'cold/2025-a.jsonl', count: 1, bytes: Buffer.byteLength(coldText) }] }],
    }
    fs.writeFileSync(manifestPathOf(copy), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    assert.equal(readColdStore(copy).experiences.length, 1, '夹具冷档未生效')

    const result = runMigrate(copy)
    assert.equal(result.status, 0, `迁移退出码 ${result.status}：${result.stderr}`)
    assert.equal(migrateReport(result.stdout).problemsCount, 0)
    assert.equal(readColdStore(copy).experiences.length, 1, '迁移后冷档行丢失')
    assert.equal(manifestOf(copy).cold.years[0].files[0].file, 'cold/2025-a.jsonl', '迁移后冷档登记丢失')

    const tools = makeTools(copy)
    toolOf(tools, 'engram_record').execute({ intent: '冷档存在时记录', action: '写热档', context: ['DSH插件', '校验'], family: '校验', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(readColdStore(copy).experiences.length, 1, '记录后冷档行丢失')

    deleteManifest(copy)
    const rebuilt = readStore(copy)
    assert.equal(rebuilt.experiences.length, readStore(src).experiences.length + 1)
    assert.equal(readColdStore(copy).experiences.length, 1, '删 manifest 重建后冷档行丢失')
    assert.equal(manifestOf(copy).cold.years.length, 1, '删 manifest 重建后冷档登记丢失')
    assert.equal(manifestOf(copy).layout, LAYOUT)
    assertLayoutConsistent(copy, '冷档终态')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('23) 陈旧锁回收：手工留下 2 分钟前的锁目录，engram_record 应回收并成功落族', () => {
  const dir = tempDir('stale-lock')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const lockDir = `${path.join(dir, 'exp-lib.json')}.lock`
    fs.mkdirSync(lockDir)
    const old = new Date(Date.now() - 120000)
    fs.utimesSync(lockDir, old, old)

    const tools = makeTools(dir)
    const before = readStore(dir).experiences.length
    const rec = toolOf(tools, 'engram_record').execute({ intent: '陈旧锁后记录', action: '写一条', context: ['DSH插件', '校验'], family: '校验', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(rec.action, 'added', '陈旧锁未回收，记录失败')
    assert.equal(fs.existsSync(lockDir), false, '写完后锁目录未清理')
    const after = readStore(dir)
    assert.equal(after.experiences.length, before + 1)
    assert.equal(byId(after.experiences).get(rec.id).family, '校验')
    assertLayoutConsistent(dir, '陈旧锁回收终态')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ E) 只读 API 不写盘 */

test('24) 只读 API 终态不写盘：readStore/readManifest/recall/type list+labels/due/snapshot/coldList 后整树字节不变', () => {
  const { base, copy } = migratedCopy('readonly-api')
  try {
    const tools = makeTools(copy)
    toolOf(tools, 'engram_record').execute({ intent: '只读前记录', action: '写一条', context: ['DSH插件', '校验'], family: '校验', typeName: '开发', outcome: 'success' }, AGENT)
    toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    const engine = makeEngine(copy)
    const before = snapshotTree(copy)
    const mtime = manifestMtime(copy)

    readStore(copy)
    readManifest(copy)
    toolOf(tools, 'engram_recall').execute({ intent: '推送发布', limit: 8, all: true }, AGENT)
    toolOf(tools, 'engram_type').execute({ action: 'list' }, AGENT)
    toolOf(tools, 'engram_type').execute({ action: 'labels' }, AGENT)
    toolOf(tools, 'engram_review').execute({ action: 'due', limit: 20 }, AGENT)
    engine.snapshot()
    engine.readHot()
    engine.coldList()

    assertSnapshotsEqual(snapshotTree(copy), before, '只读 API 调用后')
    assert.equal(manifestMtime(copy), mtime, '只读 API 改写了 manifest')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('25) 只读缓存入口（readStore({cache:true}) / engine.readHot）：结果一致且不写盘', () => {
  const { base, copy } = migratedCopy('readonly-cache')
  try {
    writeStore(copy, readStore(copy), { layout: LAYOUT })
    const before = snapshotTree(copy)
    const first = readStore(copy, { cache: true })
    const second = readStore(copy, { cache: true })
    assert.deepEqual(idsOf(first.experiences), idsOf(second.experiences), '两次缓存读 id 集合不一致')
    const engine = makeEngine(copy)
    const hot = engine.readHot()
    assert.deepEqual(idsOf(hot.experiences), idsOf(first.experiences), 'engine.readHot 与 readStore 不一致')
    assertSnapshotsEqual(snapshotTree(copy), before, '只读缓存入口调用后')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

/* ================================================================ F) 档案柜与去重终态 */

test('26) 档案柜终态：assign 抽空的已声明分类保留目录；未分类不预建；删 manifest 后空分类仍在', () => {
  const dir = tempDir('cabinet-terminal')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    assert.equal(typeDirNames(dir).includes('ty_other'), false, '没有未分类行时不应预建「未分类」目录')
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const created = typeTool.execute({ action: 'create', name: '工程' }, AGENT)
    assert.equal(created.action, 'create')
    const assigned = typeTool.execute({ action: 'assign', id: 'ex_office', name: '工程' }, AGENT)
    assert.equal(assigned.changed, true)

    const afterAssign = readStore(dir)
    assert.equal(afterAssign.types.some((type) => type.name === '办公'), true, '被抽空的已声明分类应从 types 消失')
    assert.equal(byId(afterAssign.experiences).get('ex_office').typeName, '工程')
    assert.equal(byId(afterAssign.experiences).get('ex_office').family, '编写', 'assign 不应改族名')
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), 'ty_office')), true, '被抽空的已声明分类目录被删了')
    assert.equal(indexOf(dir, 'ty_office').total || 0, 0, '被抽空分类的 _index.total 应为 0')
    assert.equal(typeDirNames(dir).includes('ty_other'), false, '仍没有未分类行时不应出现「未分类」目录')
    assert.equal(manifestOf(dir).buckets.some((bucket) => bucket.typeId === 'ty_office'), false, '抽空分类不应再有族文件登记')
    assertLayoutConsistent(dir, 'assign 抽空终态', { expectEmptyTypes: [{ dir: 'ty_office', name: '办公' }] })

    deleteManifest(dir)
    const rebuilt = readStore(dir)
    assert.equal(rebuilt.types.some((type) => type.name === '办公'), true, '删 manifest 后被抽空的分类永久丢失')
    assertTypeNames(rebuilt, [{ id: String(created.typeId), name: '工程' }, { id: 'ty_office', name: '办公' }], '删 manifest 后档案柜')
    assert.equal(byId(rebuilt.experiences).get('ex_office').typeName, '工程')
    assert.equal(byId(rebuilt.experiences).get('ex_office').family, '编写')
    assertLayoutConsistent(dir, 'assign 抽空 + 删 manifest', { expectEmptyTypes: [{ dir: 'ty_office', name: '办公' }] })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('27) 同 id 去重终态：族文件里多一份副本，读一次即去重、盘上收敛、duplicates 由下一次写盘清掉', () => {
  const dir = tempDir('dedupe-terminal')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const pushFile = familyFile(dir, '推送')
    const verifyFile = familyFile(dir, '校验')
    const pushLine = linesOf(pushFile)[0]
    fs.appendFileSync(verifyFile, `${pushLine}\n`, 'utf8')
    assert.equal(linesOf(verifyFile).length, 2, '夹具：校验族文件里应有 1 条真行 + 1 条副本')

    const healed = readStore(dir)
    assert.equal(healed.experiences.length, before.experiences.length, '同 id 副本不应多算一条')
    assert.deepEqual(idsOf(healed.experiences), idsOf(before.experiences))
    assert.equal(manifestOf(dir).duplicates, 1, '自愈重建未登记发现的重复副本数')
    let copies = 0
    for (const rel of jsonlFiles(dir)) {
      for (const line of linesOf(path.join(dir, 'library', rel))) if (JSON.parse(line).id === 'ex_push') copies += 1
    }
    assert.equal(copies, 1, '读自愈后盘上的同 id 副本应只剩 1 份')
    assert.equal(linesOf(verifyFile).length, 1, '被污染族文件应恢复为 1 行')
    assertLayoutConsistent(dir, '去重自愈终态')

    const once = manifestText(dir)
    readStore(dir)
    assert.equal(manifestText(dir), once, '去重后第二次读又重写 manifest（未收敛）')

    const rec = toolOf(makeTools(dir), 'engram_record').execute({ intent: '去重后新记录', action: '写一条', context: ['DSH插件', '校验'], family: '校验', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(rec.action, 'added')
    const terminal = readStore(dir)
    assert.equal(terminal.experiences.length, before.experiences.length + 1)
    assert.equal(manifestOf(dir).duplicates, undefined, '下一次写盘应清掉 duplicates 标记')
    assertLayoutConsistent(dir, '去重后写盘终态')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
