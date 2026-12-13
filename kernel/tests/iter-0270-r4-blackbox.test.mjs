/**
 * 0.27.0 P0 分族存储 · 第 4 轮黑盒测试（R4）
 *
 * 目标：**只走公开入口**做全链路回归，覆盖任务书 R4 的四个角度：
 *  A) 迁移（CLI）→ engram_record（含显式 family）→ engram_recall → engram_feedback →
 *     engram_type rename/merge/delete/assign → 删 manifest 重建 → 再记录 → 迁移工具幂等；
 *  B) engram_type create 空分类 → 删 manifest → 仍可读（含「只剩空分类、没有任何经验行」的边界）；
 *  C) manifest / _index / _type 三件套的丢失组合（单丢、双丢、全丢、损坏、声明截断/缺文件）；
 *  D) 迁移工具幂等、dry-run 不写盘、缺 manifest 退出码。
 *
 * 约束：不改 kernel/ui/client 源码；不碰真实经验库；所有数据目录均在 os.tmpdir()，用例结束即删。
 * 不 import familyOf / writeFamilyShards / familyRelPath 等内部实现：族文件路径一律从
 * `manifest.buckets` 或 `library/` 目录扫描得到，避免用实现细节「自证」。
 *
 * Run: node --test kernel/tests/iter-0270-r4-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createEngine, createTools } from '../engine.js'
import { readStore, writeStore } from '../store.js'

/* ---------------------------------------------------------------- 常量与基础夹具 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const SCHEMA = 3
const AGENT = { agent: { id: 'blackbox-0270-r4' } }
const TS = '2026-11-18T00:00:00.000Z'

/** 基础夹具：两个分类、三个族、一条未分族（字段按 readStore 归一后的形状给足）。 */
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

/** 迁移专用夹具：动作标签推导族 / 显式 family 优先 / 无动作标签落未分族。 */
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
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r4-${label}-`))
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

/**
 * 类型断言只认 id→name（重建后 description/source 等不保证保留，名字才是事实）。
 * 允许系统兜底类型与显式空分类作为「额外类型」存在；要断言某分类不复活请单独断言。
 */
function assertTypeNames(store, expected, label = '') {
  const actual = new Map((store.types || []).map((type) => [String(type.id), String(type.name)]))
  for (const item of expected) {
    const id = String(item.id)
    assert.ok(actual.has(id), `${label} 缺类型 ${id}（当前 ${JSON.stringify([...actual.keys()])}）`)
    assert.equal(actual.get(id), String(item.name), `${label} 类型 ${id} 名字不一致`)
  }
}

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex')
}

/** 递归字节快照：相对路径 → sha256（迁移幂等 / 只读不写盘用）。 */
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

/**
 * 分族布局自洽（三件套 + 文件 + manifest 四处对齐）：
 *  - manifest.buckets ↔ library/ 实际族文件；count/bytes/hash 与实际文件一致；
 *  - 每个分类目录的 _index.json：families 合计 = total = 实际行数，unfiled 相符；
 *  - 每个有行的分类目录有 _type.json，名字与 manifest.types 一致；
 *  - library/ 下不得有 manifest.types 之外的分类目录（幽灵目录）；
 *  - expectEmptyTypes 里的显式空分类：目录在、_index.created=true、total=0（可按需校验名字）。
 */
function assertFamilyLayoutConsistent(dir, label = '', options = {}) {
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
    const meta = typeMetaOf(dir, typeDir)
    assert.equal(meta.name, typeNameById.get(typeDir), `${label} ${typeDir}/_type.json 名字与 manifest.types 不符`)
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
    if (item.name !== undefined) {
      assert.equal(typeMetaOf(dir, typeDir).name, item.name, `${label} ${typeDir}/_type.json 名字不符`)
    }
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
  const before = readStore(copy)
  assert.equal(readStore(src).experiences.length, before.experiences.length, '迁移前后条数不一致（夹具级）')
  return { base, copy, before, report }
}

/* ================================================================ A) 迁移 → 全链路 */

test('01) 迁移 → 记录（显式 family / 动作标签 / 无族）→ 召回 → 反馈：三件套一致、旧 buckets 字节不动', () => {
  const { base, copy, before } = migratedCopy('chain-base')
  try {
    const bucketsBefore = snapshotTree(path.join(copy, 'buckets'))
    const tools = makeTools(copy)
    const record = toolOf(tools, 'engram_record')
    const explicit = record.execute({ intent: '迁移后显式族发布', action: 'git push --tags', context: ['DSH插件', '推送'], family: '发布', typeName: '开发', outcome: 'success' }, AGENT)
    const byTag = record.execute({ intent: '迁移后按标签成族', action: 'npm run verify', context: ['DSH插件', '校验'], typeName: '开发', outcome: 'success' }, AGENT)
    const noTag = record.execute({ intent: '迁移后无动作标签', action: '写一段说明', context: ['DSH插件'], typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(explicit.action, 'added')
    assert.equal(byTag.action, 'added')
    assert.equal(noTag.action, 'added')

    const after = readStore(copy)
    assert.equal(after.experiences.length, before.experiences.length + 3)
    const rows = byId(after.experiences)
    assert.equal(rows.get(explicit.id).family, '发布', '显式 family 应压过动作标签「推送」')
    assert.equal(rows.get(byTag.id).family, '校验', '未显式给族时应取第一个动作标签')
    assert.equal(rows.get(noTag.id).family, undefined, '没有族键的行不应被硬塞族')
    for (const row of before.experiences) {
      assert.deepEqual(rows.get(row.id), row, `${row.id} 被新记录改动`)
    }

    const recall = toolOf(tools, 'engram_recall').execute({ intent: '迁移后显式族发布', limit: 8, all: true }, AGENT)
    const hitIds = recallEvidenceIds(recall)
    assert.ok(hitIds.has(explicit.id), `显式族新记录未被召回：${JSON.stringify([...hitIds])}`)
    assert.ok(hitIds.has('ex_e') || hitIds.has('ex_a'), '迁移而来的推送族经验未被召回')

    const fb = toolOf(tools, 'engram_feedback').execute({ id: 'ex_a', result: 'helped', note: 'R4 黑盒' }, AGENT)
    assert.equal(fb.action, 'feedback')
    assert.equal(fb.id, 'ex_a')
    const afterFeedback = readStore(copy)
    const changed = byId(afterFeedback.experiences)
    assert.equal(changed.get('ex_a').G, fb.G_after, '反馈后 G 未落盘')
    assert.equal(changed.get('ex_a').feedback.helped, 1)
    assert.equal(changed.get('ex_a').family, '推送')
    for (const row of after.experiences.filter((item) => item.id !== 'ex_a')) {
      assert.deepEqual(changed.get(row.id), row, `${row.id} 不应被反馈改动`)
    }

    assertFamilyLayoutConsistent(copy, '全链路后')
    assertSnapshotsEqual(snapshotTree(path.join(copy, 'buckets')), bucketsBefore, '全链路后 buckets/')
    assert.equal(fs.existsSync(path.join(copy, 'buckets')), true, '迁移后旧 buckets/ 应只读保留')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('02) 迁移后 create 空分类 → 记录进其中一个 → 删 manifest：空分类、新行、族全部可读且收敛', async () => {
  const { base, copy } = migratedCopy('create-empty')
  try {
    const tools = makeTools(copy)
    const typeTool = toolOf(tools, 'engram_type')
    const filled = typeTool.execute({ action: 'create', name: '空分类甲' }, AGENT)
    const keptEmpty = typeTool.execute({ action: 'create', name: '空分类乙' }, AGENT)
    assert.equal(filled.action, 'create')
    assert.equal(keptEmpty.action, 'create')

    const rec = toolOf(tools, 'engram_record').execute({ intent: '空分类甲的第一条', action: '写进空分类', context: ['DSH插件', '校验'], family: '校验', typeName: '空分类甲', outcome: 'success' }, AGENT)
    const recall = toolOf(tools, 'engram_recall').execute({ intent: '空分类甲的第一条', limit: 5, all: true }, AGENT)
    assert.ok(recallEvidenceIds(recall).has(rec.id), '写进空分类的记录未被召回')
    const fb = toolOf(tools, 'engram_feedback').execute({ id: rec.id, result: 'helped' }, AGENT)
    assert.equal(fb.action, 'feedback')

    const before = readStore(copy)
    assert.equal(byId(before.experiences).get(rec.id).family, '校验')
    deleteManifest(copy)
    const recovered = readStore(copy)
    assert.equal(recovered.experiences.length, before.experiences.length)
    assertRowsDeep(recovered.experiences, before.experiences, '删 manifest 后')
    assertTypeNames(recovered, [{ id: filled.typeId, name: '空分类甲' }, { id: keptEmpty.typeId, name: '空分类乙' }], '删 manifest 后')
    assertFamilyLayoutConsistent(copy, '删 manifest 后', {
      expectEmptyTypes: [{ dir: keptEmpty.typeId, name: '空分类乙' }],
    })
    await assertConverged(copy, '空分类+行')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('03) 迁移后 rename → 记录新名 → 召回 → 反馈 → 删 manifest：名字/行/族恢复，目录不搬', () => {
  const { base, copy, before } = migratedCopy('rename')
  try {
    const tools = makeTools(copy)
    const renamed = toolOf(tools, 'engram_type').execute({ action: 'rename', name: '开发', newName: '研发部' }, AGENT)
    assert.equal(renamed.action, 'rename')
    assert.equal(renamed.to, '研发部')
    const rec = toolOf(tools, 'engram_record').execute({ intent: '研发部的新记录', action: '改名后记录', context: ['DSH插件', '推送'], family: '发布', typeName: '研发部', outcome: 'success' }, AGENT)
    assert.ok(recallEvidenceIds(toolOf(tools, 'engram_recall').execute({ intent: '研发部的新记录', limit: 5, all: true }, AGENT)).has(rec.id), '改名后的新记录未被召回')
    toolOf(tools, 'engram_feedback').execute({ id: rec.id, result: 'helped' }, AGENT)

    const after = readStore(copy)
    const dev = after.types.find((type) => String(type.id) === 'ty_dev')
    assert.equal(dev.name, '研发部')
    for (const row of after.experiences.filter((item) => String(item.typeId) === 'ty_dev')) {
      assert.equal(row.typeName, '研发部', `${row.id} 的 typeName 未同步改挂`)
    }
    assert.equal(typeDirNames(copy).includes('ty_dev'), true, '改名不应搬分类目录（目录名是 typeId）')
    assert.equal(typeMetaOf(copy, 'ty_dev').name, '研发部')

    deleteManifest(copy)
    const recovered = readStore(copy)
    assert.equal(recovered.experiences.length, after.experiences.length)
    assertRowsDeep(recovered.experiences, after.experiences, '改名后删 manifest')
    assert.equal(recovered.types.find((type) => String(type.id) === 'ty_dev').name, '研发部', '删 manifest 后名字回退了')
    assert.equal(recovered.types.some((type) => type.name === '开发'), false, '删 manifest 后旧名字复活')
    assertFamilyLayoutConsistent(copy, '改名后删 manifest')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('04) 迁移后 merge（非空分类）→ 记录 → 召回 → 删 manifest：源分类不复活、目标在、族保留', () => {
  const { base, copy } = migratedCopy('merge')
  try {
    const tools = makeTools(copy)
    const merged = toolOf(tools, 'engram_type').execute({ action: 'merge', names: ['办公'], newName: '开发' }, AGENT)
    assert.equal(merged.action, 'merge')
    assert.equal(merged.moved, 1)
    assert.equal(merged.removed, 1)
    const afterMerge = readStore(copy)
    assert.equal(afterMerge.types.some((type) => type.name === '办公'), false)
    const mergedRow = byId(afterMerge.experiences).get('ex_d')
    assert.equal(String(mergedRow.typeId), 'ty_dev', '被合并分类的经验未改挂目标')
    assert.equal(mergedRow.typeName, '开发')
    assert.equal(mergedRow.family, '编写', '合并不应改族名')
    assert.equal(typeDirNames(copy).includes('ty_office'), false, '被合并分类的目录未清理')

    const rec = toolOf(tools, 'engram_record').execute({ intent: '合并后新记录', action: '合并后做法', context: ['DSH插件', '编写'], family: '编写', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(byId(readStore(copy).experiences).get(rec.id).family, '编写')
    assert.ok(recallEvidenceIds(toolOf(tools, 'engram_recall').execute({ intent: '合并后新记录', limit: 5, all: true }, AGENT)).has(rec.id), '合并后新记录未被召回')

    deleteManifest(copy)
    const recovered = readStore(copy)
    assert.equal(recovered.types.some((type) => type.name === '办公'), false, '删 manifest 后被合并分类复活')
    assert.equal(recovered.experiences.length, afterMerge.experiences.length + 1)
    assert.equal(byId(recovered.experiences).get('ex_d').family, '编写')
    assertFamilyLayoutConsistent(copy, '合并后删 manifest')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('05) 迁移后 delete（非空分类）→ 行挂未分类、族保留 → 记录/召回 → 删 manifest：不复活', () => {
  const { base, copy } = migratedCopy('delete')
  try {
    const tools = makeTools(copy)
    const deleted = toolOf(tools, 'engram_type').execute({ action: 'delete', name: '办公' }, AGENT)
    assert.equal(deleted.action, 'delete')
    assert.equal(deleted.moved, 1)
    const afterDelete = readStore(copy)
    assert.equal(afterDelete.types.some((type) => type.name === '办公'), false)
    const officeRow = byId(afterDelete.experiences).get('ex_d')
    assert.equal(String(officeRow.typeId), 'ty_other', '被删分类的经验应改挂未分类')
    assert.equal(officeRow.typeName, '未分类')
    assert.equal(officeRow.family, '编写', '删除分类不应改族名')
    assert.equal(typeDirNames(copy).includes('ty_office'), false, '被删分类的目录未清理')

    const rec = toolOf(tools, 'engram_record').execute({ intent: '删分类后新记录', action: '删后做法', context: ['DSH插件'], family: '校验', outcome: 'success' }, AGENT)
    assert.ok(recallEvidenceIds(toolOf(tools, 'engram_recall').execute({ intent: '删分类后新记录', limit: 5, all: true }, AGENT)).has(rec.id), '删分类后新记录未被召回')

    deleteManifest(copy)
    const recovered = readStore(copy)
    assert.equal(recovered.types.some((type) => type.name === '办公'), false, '删 manifest 后被删分类复活')
    assert.equal(recovered.experiences.length, afterDelete.experiences.length + 1)
    assert.equal(byId(recovered.experiences).get('ex_d').family, '编写')
    assertFamilyLayoutConsistent(copy, '删分类后删 manifest')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('06) 迁移后 assign 跨分类 → 族保留、源分类变空分类 → 删 manifest：改挂与空分类都保留', () => {
  const { base, copy } = migratedCopy('assign')
  try {
    const tools = makeTools(copy)
    const created = toolOf(tools, 'engram_type').execute({ action: 'create', name: '工程' }, AGENT)
    const assigned = toolOf(tools, 'engram_type').execute({ action: 'assign', id: 'ex_d', name: '工程' }, AGENT)
    assert.equal(assigned.action, 'assign')
    assert.equal(assigned.changed, true)
    const after = readStore(copy)
    const row = byId(after.experiences).get('ex_d')
    assert.equal(String(row.typeId), String(created.typeId))
    assert.equal(row.typeName, '工程')
    assert.equal(row.family, '编写', 'assign 不应改族名')
    // 源分类「办公」只剩空壳（assign 不改分类目录），但它是合法分类，删 manifest 后仍应存在。
    assert.equal(after.types.some((type) => String(type.id) === 'ty_office'), true)

    deleteManifest(copy)
    const recovered = readStore(copy)
    assert.equal(byId(recovered.experiences).get('ex_d').typeName, '工程')
    assert.equal(byId(recovered.experiences).get('ex_d').family, '编写')
    assert.equal(recovered.types.some((type) => String(type.id) === 'ty_office' && type.name === '办公'), true, '空掉的源分类在删 manifest 后丢失')
    assertFamilyLayoutConsistent(copy, 'assign 后删 manifest', {
      expectEmptyTypes: [{ dir: 'ty_office', name: '办公' }],
    })
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('07) 全链路：记录→反馈→改名→合并→删除→删 manifest 重建→再记录→迁移工具二次幂等', () => {
  const { base, copy } = migratedCopy('full-chain')
  try {
    const bucketsBefore = snapshotTree(path.join(copy, 'buckets'))
    const tools = makeTools(copy)
    const rec = toolOf(tools, 'engram_record').execute({ intent: '全链路显式族发布', action: 'git push --follow-tags', context: ['DSH插件', '推送'], family: '发布', typeName: '开发', outcome: 'success', note: 'r4' }, AGENT)
    const recall = toolOf(tools, 'engram_recall').execute({ intent: '全链路显式族发布', limit: 8, all: true }, AGENT)
    assert.ok(recallEvidenceIds(recall).has(rec.id))
    const fb = toolOf(tools, 'engram_feedback').execute({ id: rec.id, result: 'helped' }, AGENT)
    assert.equal(fb.action, 'feedback')

    assert.equal(toolOf(tools, 'engram_type').execute({ action: 'rename', name: '开发', newName: '研发' }, AGENT).to, '研发')
    const merged = toolOf(tools, 'engram_type').execute({ action: 'merge', names: ['办公'], newName: '研发' }, AGENT)
    assert.equal(merged.moved, 1)
    const deleted = toolOf(tools, 'engram_type').execute({ action: 'delete', name: '研发' }, AGENT)
    assert.equal(deleted.moved, 6)

    const beforeRebuild = readStore(copy)
    assert.deepEqual(beforeRebuild.types.map((type) => type.name), ['未分类'])
    assert.equal(beforeRebuild.experiences.length, 6)
    assert.deepEqual(idsOf(beforeRebuild.experiences), idsOf(migrateSeed().experiences.concat([{ id: rec.id }])), '全链路后行集合不对')
    deleteManifest(copy)
    const rebuilt = readStore(copy)
    assert.equal(rebuilt.experiences.length, 6)
    assertRowsDeep(rebuilt.experiences, beforeRebuild.experiences, '全链路重建后')
    assertTypeNames(rebuilt, [{ id: 'ty_other', name: '未分类' }], '全链路重建后')
    assertFamilyLayoutConsistent(copy, '全链路重建后')

    const rec2 = toolOf(tools, 'engram_record').execute({ intent: '重建后新记录', action: '重建后做法', context: ['DSH插件', '校验'], family: '校验', outcome: 'success' }, AGENT)
    assert.equal(rec2.action, 'added')
    const afterRec2 = readStore(copy)
    assert.equal(afterRec2.experiences.length, 7)
    assert.equal(byId(afterRec2.experiences).get(rec2.id).family, '校验')
    assert.equal(fs.existsSync(path.join(copy, 'buckets')), true, '迁移后旧 buckets/ 应保留')
    assertSnapshotsEqual(snapshotTree(path.join(copy, 'buckets')), bucketsBefore, '全链路写入后 buckets/')

    const firstMigrate = runMigrate(copy)
    assert.equal(firstMigrate.status, 0, `二次迁移退出码 ${firstMigrate.status}：${firstMigrate.stderr}`)
    const report = migrateReport(firstMigrate.stdout)
    assert.equal(report.problemsCount, 0)
    assert.equal(report.layout, LAYOUT)
    const snapshotAfterFirst = snapshotTree(copy)
    const secondMigrate = runMigrate(copy)
    assert.equal(secondMigrate.status, 0)
    assert.equal(migrateReport(secondMigrate.stdout).problemsCount, 0)
    assertSnapshotsEqual(snapshotTree(copy), snapshotAfterFirst, '迁移工具二次幂等')
    assert.equal(manifestOf(copy).layout, LAYOUT)
    assert.equal(manifestOf(copy).schema, SCHEMA)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('08) createEngine 门面：record（显式 family）→ recall → types → snapshot（layout/mini 统计含 library）→ 删 manifest 自愈', async () => {
  const dir = tempDir('engine')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const engine = createEngine({ dataDir: dir, defineTool: (definition) => definition, config: { usageLog: false, autoBind: false, sessionsRoot: path.join(dir, 'sessions') } })
    const rec = engine.record({ intent: '引擎门面显式族', action: '做引擎门面', context: ['DSH插件', '校验'], family: '引擎族', typeName: '开发', outcome: 'success' })
    assert.equal(rec.action, 'added')
    assert.equal(rec.typeName, '开发')
    assert.ok(recallEvidenceIds(engine.recall({ intent: '引擎门面显式族', limit: 5, all: true })).has(rec.id), '引擎门面记录未被召回')
    const fb = engine.feedback({ id: rec.id, result: 'helped' })
    assert.equal(fb.action, 'feedback')
    const listed = engine.types({ action: 'list' })
    assert.ok(listed.types.some((type) => type.name === '开发'))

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
    assertRowsDeep(hot.experiences, beforeLoss.experiences, 'snapshot 自愈后 readHot')
    await assertConverged(dir, 'engine snapshot 自愈')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ B) 空分类与三件套组合 */

test('09) 仅 manifest 丢失（含显式空分类）：行/族/名字完整恢复、空分类保留、收敛', async () => {
  const dir = tempDir('manifest-lost')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const empty = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    const before = readStore(dir)
    deleteManifest(dir)
    const after = readStore(dir)
    assert.equal(after.experiences.length, before.experiences.length)
    assertRowsDeep(after.experiences, before.experiences, 'manifest 丢失重建')
    assertTypeNames(after, [
      { id: 'ty_dev', name: '开发' },
      { id: 'ty_office', name: '办公' },
      { id: empty.typeId, name: '空分类甲' },
    ], 'manifest 丢失重建')
    assertFamilyLayoutConsistent(dir, 'manifest 丢失重建', { expectEmptyTypes: [{ dir: empty.typeId, name: '空分类甲' }] })
    await assertConverged(dir, 'manifest 丢失')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('10) manifest 丢失 + _index 丢失（_type 在）：行/族/类型名恢复、_index 重建、收敛', async () => {
  const dir = tempDir('manifest-index-lost')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    removeMetaFiles(dir, { index: true, type: false })
    deleteManifest(dir)
    const after = readStore(dir)
    assert.equal(after.experiences.length, before.experiences.length)
    assertRowsDeep(after.experiences, before.experiences, 'manifest+_index 丢失重建')
    assertTypeNames(after, [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], 'manifest+_index 丢失重建')
    assertFamilyLayoutConsistent(dir, 'manifest+_index 丢失重建')
    for (const typeDir of typeDirNames(dir)) {
      assert.ok(fs.existsSync(path.join(libraryRoot(dir), typeDir, '_index.json')), `${typeDir}/_index.json 未重建`)
    }
    await assertConverged(dir, 'manifest+_index 丢失')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('11) manifest 丢失 + _type 丢失（_index 在）：行/族恢复、名字从行内 typeName、空分类仍保留', async () => {
  const dir = tempDir('manifest-type-lost')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const empty = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    const before = readStore(dir)
    removeMetaFiles(dir, { index: false, type: true })
    deleteManifest(dir)
    const after = readStore(dir)
    assert.equal(after.experiences.length, before.experiences.length)
    assertRowsDeep(after.experiences, before.experiences, 'manifest+_type 丢失重建')
    assertTypeNames(after, [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], 'manifest+_type 丢失重建')
    const emptyType = after.types.find((type) => String(type.id) === String(empty.typeId))
    assert.ok(emptyType !== undefined, '显式空分类在 _type 丢失后消失（_index.created 仍应保留它）')
    assert.ok(typeof emptyType.name === 'string' && emptyType.name !== '', '空分类名字为空')
    assertFamilyLayoutConsistent(dir, 'manifest+_type 丢失重建', { expectEmptyTypes: [{ dir: empty.typeId }] })
    for (const typeDir of typeDirNames(dir).filter((name) => jsonlFiles(dir).some((rel) => rel.startsWith(`${name}/`)))) {
      assert.ok(fs.existsSync(path.join(libraryRoot(dir), typeDir, '_type.json')), `${typeDir}/_type.json 未重建`)
    }
    await assertConverged(dir, 'manifest+_type 丢失')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('12) manifest + _index + _type 全丢：行/族/名字从行内恢复、索引重建、收敛', async () => {
  const dir = tempDir('all-meta-lost')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    removeMetaFiles(dir)
    deleteManifest(dir)
    const after = readStore(dir)
    assert.equal(after.experiences.length, before.experiences.length)
    assertRowsDeep(after.experiences, before.experiences, '三件套全丢重建')
    assertTypeNames(after, [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], '三件套全丢重建')
    assertFamilyLayoutConsistent(dir, '三件套全丢重建')
    await assertConverged(dir, '三件套全丢')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('13) manifest 损坏 + _index/_type 全丢：数据不丢、不生成 buckets/、布局恢复为 family、收敛', async () => {
  const dir = tempDir('corrupt-manifest-all-lost')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    removeMetaFiles(dir)
    fs.writeFileSync(manifestPathOf(dir), '{ this is not json', 'utf8')
    const after = readStore(dir)
    assert.equal(after.experiences.length, before.experiences.length)
    assertRowsDeep(after.experiences, before.experiences, '损坏 manifest + 元数据全丢重建')
    assertTypeNames(after, [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], '损坏 manifest + 元数据全丢重建')
    assertFamilyLayoutConsistent(dir, '损坏 manifest + 元数据全丢重建', { expectNoBuckets: true })
    await assertConverged(dir, '损坏 manifest + 元数据全丢')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('14) manifest 丢失 + _index/_type 损坏（非法 JSON）：从行内族名恢复，a/b 与 a:b 不混、索引重建', async () => {
  const dir = tempDir('corrupt-index-type')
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
    const before = byId(readStore(dir).experiences)
    removeMetaFiles(dir)
    fs.rmSync(path.join(libraryRoot(dir), 'ty_dev', '_index.json'), { force: true })
    fs.writeFileSync(path.join(libraryRoot(dir), 'ty_dev', '_index.json'), '{bad', 'utf8')
    fs.writeFileSync(path.join(libraryRoot(dir), 'ty_dev', '_type.json'), '{bad', 'utf8')
    deleteManifest(dir)
    const after = readStore(dir)
    assert.equal(after.experiences.length, 3)
    assert.equal(byId(after.experiences).get('ex_slash').family, 'a/b')
    assert.equal(byId(after.experiences).get('ex_colon').family, 'a:b')
    assert.equal(byId(after.experiences).get('ex_plain').family, '普通')
    for (const row of before.values()) assert.deepEqual(byId(after.experiences).get(row.id), row, `${row.id} 字段变化`)
    assertFamilyLayoutConsistent(dir, '损坏元数据重建')
    await assertConverged(dir, '损坏元数据')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('15) manifest 丢失 + _index 声明 count 小于实际（外部追加）：不丢行，重建按实际行数', () => {
  const dir = tempDir('index-count-smaller')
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
    assertFamilyLayoutConsistent(dir, '声明偏小重建')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('16) manifest 丢失 + _index 声明 count 大于实际（截断）：拒绝重建、不写 manifest、文件不动；补回后恢复', () => {
  const dir = tempDir('index-count-larger')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const bucket = manifestOf(dir).buckets.find((item) => item.family === '校验')
    const file = path.join(dir, bucket.file)
    const original = fs.readFileSync(file)
    fs.writeFileSync(file, '', 'utf8')
    deleteManifest(dir)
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

test('17) manifest 丢失 + _index 声明的族文件缺失：拒绝重建（点名文件）、不写 manifest；补回后恢复', () => {
  const dir = tempDir('index-missing-file')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    const bucket = manifestOf(dir).buckets.find((item) => item.family === '校验')
    const file = path.join(dir, bucket.file)
    const original = fs.readFileSync(file)
    fs.rmSync(file)
    deleteManifest(dir)
    assert.throws(() => readStore(dir), /分族文件损坏|分片丢失/, '族文件缺失时应拒绝重建')
    assert.equal(fs.existsSync(manifestPathOf(dir)), false, '拒绝重建时不应写出 manifest')
    fs.writeFileSync(file, original)
    const after = readStore(dir)
    assertRowsDeep(after.experiences, before.experiences, '补回缺失族文件后')
    assertFamilyLayoutConsistent(dir, '补回缺失族文件后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('18) manifest 在 + _index 丢失：读正常；engram_record 后该类型 _index/_type 恢复；删 manifest 仍可重建', async () => {
  const dir = tempDir('index-lost-manifest-present')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    removeMetaFiles(dir, { index: true, type: false })
    const readBack = readStore(dir)
    assertRowsDeep(readBack.experiences, before.experiences, '_index 丢失后读')
    assertTypeNames(readBack, [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], '_index 丢失后读')

    const tools = makeTools(dir)
    const rec = toolOf(tools, 'engram_record').execute({ intent: '_index 丢失后新增', action: '写一条', context: ['DSH插件', '校验'], family: '新族', typeName: '开发', outcome: 'success' }, AGENT)
    const touchedDir = String(readStore(dir).experiences.find((row) => row.id === rec.id).typeId)
    assert.ok(fs.existsSync(path.join(libraryRoot(dir), touchedDir, '_index.json')), '被触及类型的 _index.json 未恢复')
    assert.ok(fs.existsSync(path.join(libraryRoot(dir), touchedDir, '_type.json')), '被触及类型的 _type.json 未恢复')
    const afterRecord = readStore(dir)
    assert.equal(byId(afterRecord.experiences).get(rec.id).family, '新族')

    deleteManifest(dir)
    const rebuilt = readStore(dir)
    assertRowsDeep(rebuilt.experiences, afterRecord.experiences, '_index 丢失+删 manifest 重建')
    assertFamilyLayoutConsistent(dir, '_index 丢失+删 manifest 重建')
    await assertConverged(dir, '_index 丢失+写后重建')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('19) manifest 在 + _type 丢失：读正常（名字来自 manifest）；engram_record 后 _type 恢复；删 manifest 名字不退化', () => {
  const dir = tempDir('type-lost-manifest-present')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const before = readStore(dir)
    removeMetaFiles(dir, { index: false, type: true })
    const readBack = readStore(dir)
    assertRowsDeep(readBack.experiences, before.experiences, '_type 丢失后读')
    assertTypeNames(readBack, [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], '_type 丢失后读')

    const tools = makeTools(dir)
    const rec = toolOf(tools, 'engram_record').execute({ intent: '_type 丢失后新增', action: '再写一条', context: ['DSH插件', '推送'], family: '推送', typeName: '开发', outcome: 'success' }, AGENT)
    const touchedDir = String(readStore(dir).experiences.find((row) => row.id === rec.id).typeId)
    assert.equal(typeMetaOf(dir, touchedDir).name, '开发', '被触及类型的 _type.json 名字未恢复')

    const afterRecord = readStore(dir)
    deleteManifest(dir)
    const rebuilt = readStore(dir)
    assertRowsDeep(rebuilt.experiences, afterRecord.experiences, '_type 丢失+删 manifest 重建')
    assertTypeNames(rebuilt, [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], '_type 丢失+删 manifest 重建')
    assertFamilyLayoutConsistent(dir, '_type 丢失+删 manifest 重建')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('20) manifest 在 + _index/_type 全丢：读正常；空分类仍可见；全量写后空分类目录/元数据必须保留（否则删 manifest 即永久丢失）', async () => {
  const dir = tempDir('meta-lost-manifest-present')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const empty = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    removeMetaFiles(dir)
    const readBack = readStore(dir)
    assert.ok(readBack.types.some((type) => String(type.id) === String(empty.typeId) && type.name === '空分类甲'), 'manifest 在时空分类应可读')

    writeStore(dir, readStore(dir))
    assert.ok(fs.existsSync(path.join(libraryRoot(dir), empty.typeId)), '全量写后 manifest 声明的空分类目录被删了（磁盘与 manifest 不一致）')
    assert.equal(indexOf(dir, empty.typeId).created, true, '全量写后空分类 _index.created 丢失')
    const afterWrite = readStore(dir)
    assert.ok(afterWrite.types.some((type) => String(type.id) === String(empty.typeId) && type.name === '空分类甲'))
    assertFamilyLayoutConsistent(dir, '全量写后', { expectEmptyTypes: [{ dir: empty.typeId, name: '空分类甲' }] })

    deleteManifest(dir)
    const rebuilt = readStore(dir)
    assert.ok(rebuilt.types.some((type) => String(type.id) === String(empty.typeId) && type.name === '空分类甲'), '删 manifest 后空分类永久丢失')
    await assertConverged(dir, '全量写后删 manifest')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('21) 读只读入口（engram_recall / engram_type list）不写盘：分族库整树字节不变', () => {
  const dir = tempDir('readonly')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const before = snapshotTree(dir)
    toolOf(tools, 'engram_recall').execute({ intent: '推送发布', limit: 5, all: true }, AGENT)
    toolOf(tools, 'engram_type').execute({ action: 'list' }, AGENT)
    toolOf(tools, 'engram_type').execute({ action: 'labels' }, AGENT)
    assertSnapshotsEqual(snapshotTree(dir), before, '只读入口调用后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('22) engram_record 族名边界（a/b、a:b、空白）：族文件不撞、可召回；删 manifest 后 family 原值保留', () => {
  const dir = tempDir('special-family')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: LAYOUT })
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const slash = record.execute({ intent: '斜杠族任务', action: '做斜杠', context: ['DSH插件', '推送'], family: 'a/b', typeName: '开发', outcome: 'success' }, AGENT)
    const colon = record.execute({ intent: '冒号族任务', action: '做冒号', context: ['DSH插件', '校验'], family: 'a:b', typeName: '开发', outcome: 'success' }, AGENT)
    const blank = record.execute({ intent: '空白族任务', action: '做空白', context: ['DSH插件'], family: '   ', typeName: '开发', outcome: 'success' }, AGENT)
    assert.equal(readStore(dir).experiences.find((row) => row.id === blank.id).family, undefined, '空白族名应落未分族（不写 family）')
    const buckets = manifestOf(dir).buckets
    const families = buckets.map((bucket) => bucket.family).sort()
    assert.deepEqual(families, ['a/b', 'a:b', '未分族'].sort(), `族文件集合不对：${JSON.stringify(families)}`)
    const names = jsonlFiles(dir).map((rel) => rel.split('/')[1])
    assert.equal(new Set(names).size, names.length, '族文件名撞车')
    for (const [query, id] of [['斜杠族任务', slash.id], ['冒号族任务', colon.id], ['空白族任务', blank.id]]) {
      assert.ok(recallEvidenceIds(toolOf(tools, 'engram_recall').execute({ intent: query, limit: 5, all: true }, AGENT)).has(id), `${query} 未被召回`)
    }
    const before = byId(readStore(dir).experiences)
    deleteManifest(dir)
    const after = byId(readStore(dir).experiences)
    assert.equal(after.get(slash.id).family, 'a/b')
    assert.equal(after.get(colon.id).family, 'a:b')
    assert.equal(after.get(blank.id).family, undefined)
    for (const row of before.values()) assert.deepEqual(after.get(row.id), row, `${row.id} 删 manifest 后字段变化`)
    assertFamilyLayoutConsistent(dir, '族名边界删 manifest 后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ C) 迁移工具契约 */

test('23) 迁移工具：迁移后记录/改名/合并，再迁两次字节一致、0 差异（幂等）', () => {
  const base = tempDir('migrate-idem')
  try {
    const dir = path.join(base, 'db')
    fs.mkdirSync(dir)
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
      experiences: [{ id: 'ex_a', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布', action: 'git push', context: ['DSH插件', '推送'], outcome: 'success' }],
    })
    const first = runMigrate(dir)
    assert.equal(first.status, 0)
    assert.equal(migrateReport(first.stdout).problemsCount, 0)
    const tools = makeTools(dir)
    toolOf(tools, 'engram_record').execute({ intent: '迁移后记录', action: '新做法', context: ['DSH插件', '校验'], family: '校验', typeName: '开发', outcome: 'success' }, AGENT)
    toolOf(tools, 'engram_type').execute({ action: 'rename', name: '办公', newName: '办公事务' }, AGENT)
    toolOf(tools, 'engram_type').execute({ action: 'merge', names: ['办公事务'], newName: '研发' }, AGENT)

    const migrateOnce = runMigrate(dir)
    assert.equal(migrateOnce.status, 0, `迁移退出码 ${migrateOnce.status}：${migrateOnce.stderr}`)
    const report = migrateReport(migrateOnce.stdout)
    assert.equal(report.problemsCount, 0)
    assert.equal(report.layout, LAYOUT)
    assert.equal(report.schema, SCHEMA)
    const snapshotAfterFirst = snapshotTree(dir)
    const migrateTwice = runMigrate(dir)
    assert.equal(migrateTwice.status, 0)
    assert.equal(migrateReport(migrateTwice.stdout).problemsCount, 0)
    assertSnapshotsEqual(snapshotTree(dir), snapshotAfterFirst, '迁移二次幂等')
    assert.equal(manifestOf(dir).layout, LAYOUT)
    assert.equal(manifestOf(dir).schema, SCHEMA)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('24) 迁移工具：分族库 --dry-run 不写盘；真迁移仍幂等', () => {
  const { base, copy } = migratedCopy('dry-run')
  try {
    const before = snapshotTree(copy)
    const dry = runMigrate(copy, ['--dry-run'])
    assert.equal(dry.status, 0, `dry-run 退出码 ${dry.status}：${dry.stderr}`)
    assert.ok(dry.stdout.includes('dry-run'), 'dry-run 未输出预演提示')
    assertSnapshotsEqual(snapshotTree(copy), before, 'dry-run')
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

test('25) 迁移工具：缺 manifest 退出 2 且不写盘（空目录 / 不存在目录 / 删了 manifest 的分族库）', () => {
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

/* ================================================================ D) 空分类生命周期（R4 新边界） */

test('26) 空分类 delete 后目录必须清理（不得留幽灵目录）', () => {
  const dir = tempDir('empty-delete-dir')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const empty = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    const deleted = toolOf(tools, 'engram_type').execute({ action: 'delete', name: '空分类甲' }, AGENT)
    assert.equal(deleted.action, 'delete')
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), empty.typeId)), false, `删除空分类后目录仍残留：library/${empty.typeId}`)
    assert.equal(readStore(dir).types.some((type) => String(type.id) === String(empty.typeId)), false)
    assertFamilyLayoutConsistent(dir, '删除空分类后')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('27) 空分类 delete 后删 manifest：已删除的分类不得复活', () => {
  const dir = tempDir('empty-delete-resurrect')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const empty = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    toolOf(tools, 'engram_type').execute({ action: 'delete', name: '空分类甲' }, AGENT)
    deleteManifest(dir)
    const recovered = readStore(dir)
    assert.equal(
      recovered.types.some((type) => String(type.id) === String(empty.typeId) || type.name === '空分类甲'),
      false,
      '删 manifest 后被删除的空分类复活了',
    )
    assertFamilyLayoutConsistent(dir, '删除空分类后删 manifest')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('28) 空分类 merge 后删 manifest：源分类不得复活、目标分类保留', () => {
  const dir = tempDir('empty-merge-resurrect')
  try {
    writeStore(dir, seedStore(), { layout: LAYOUT })
    const tools = makeTools(dir)
    const source = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    const merged = toolOf(tools, 'engram_type').execute({ action: 'merge', names: ['空分类甲'], newName: '空分类丙' }, AGENT)
    assert.equal(merged.action, 'merge')
    assert.equal(merged.removed, 1)
    deleteManifest(dir)
    const recovered = readStore(dir)
    assert.equal(
      recovered.types.some((type) => String(type.id) === String(source.typeId) || type.name === '空分类甲'),
      false,
      '删 manifest 后被合并的源空分类复活了',
    )
    assert.ok(recovered.types.some((type) => type.name === '空分类丙'), '合并目标空分类在删 manifest 后丢失')
    assertFamilyLayoutConsistent(dir, '合并空分类后删 manifest', {
      expectEmptyTypes: [{ dir: String(merged.targetId), name: '空分类丙' }],
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('29) 只有空分类（没有任何经验行）的库：删 manifest 后空分类仍可读、manifest 重建', () => {
  const dir = tempDir('only-empty-types')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: LAYOUT })
    const tools = makeTools(dir)
    const a = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类甲' }, AGENT)
    const b = toolOf(tools, 'engram_type').execute({ action: 'create', name: '空分类乙' }, AGENT)
    deleteManifest(dir)
    const recovered = readStore(dir)
    const names = (recovered.types || []).map((type) => type.name)
    assert.ok(names.includes('空分类甲'), `空分类甲 在删 manifest 后丢失（当前类型=${JSON.stringify(names)}；磁盘上仍有 ${JSON.stringify(typeDirNames(dir))}）`)
    assert.ok(names.includes('空分类乙'), `空分类乙 在删 manifest 后丢失（当前类型=${JSON.stringify(names)}）`)
    assert.equal(fs.existsSync(manifestPathOf(dir)), true, '只有空分类的库删 manifest 后未重建 manifest')
    assertFamilyLayoutConsistent(dir, '只有空分类的库删 manifest 后', {
      expectEmptyTypes: [{ dir: a.typeId, name: '空分类甲' }, { dir: b.typeId, name: '空分类乙' }],
    })
    // 第二次读仍应可读（不能只在第一次读时碰巧恢复）。
    assert.ok(readStore(dir).types.map((type) => type.name).includes('空分类甲'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
