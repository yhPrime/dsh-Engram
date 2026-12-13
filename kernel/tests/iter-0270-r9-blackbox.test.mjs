import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { readStore, writeStore } from '../store.js'

/* ---------------------------------------------------------------- 常量与夹具 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const SCHEMA = 3
const TS = '2026-11-18T00:00:00.000Z'
const AGENT = { agent: { id: 'blackbox-0270-r9' } }
const OPS_TYPE_ID = 'ty_zzzzzzzz'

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

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r9-${label}-`))
}

function makeTools(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions'), usageLog: false, autoBind: false }, (definition) => definition)
}

function toolOf(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool !== undefined, `${name} 未注册`)
  return tool
}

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

function canonicalFamilyStore(label) {
  const dir = tempDir(label)
  writeStore(dir, seedStore())
  const migrated = runMigrate(dir)
  assert.equal(migrated.status, 0, `夹具迁移失败（${migrated.status}）：${migrated.stderr}`)
  assert.equal(readStore(dir).experiences.length, 4, '夹具迁移后行数不对')
  const opsIndex = readJson(path.join(dir, 'library', OPS_TYPE_ID, '_index.json'))
  assert.equal(opsIndex.created, true, '夹具：显式空分类应带 created:true')
  assert.equal(opsIndex.total, 0, '夹具：显式空分类初始应为 0 行')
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
const bytesOf = (text) => Buffer.byteLength(text, 'utf8')

function typeDirNames(dir) {
  const root = libraryRoot(dir)
  if (!fs.existsSync(root)) return []
  return fs.readdirSync(root).filter((name) => {
    try { return fs.statSync(path.join(root, name)).isDirectory() } catch { return false }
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

/**
 * manifest / `_index.json` / `_type.json` / 族文件四方对账。
 * 返回问题列表，调用方一次列出全部问题。
 */
function auditTriple(dir) {
  const problems = []
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) return ['manifest.json 不存在']
  const manifest = manifestOf(dir)
  if (manifest.layout !== LAYOUT) problems.push(`manifest.layout=${String(manifest.layout)}，期望 ${LAYOUT}`)
  if (Number(manifest.schema) !== SCHEMA) problems.push(`manifest.schema=${String(manifest.schema)}，期望 ${SCHEMA}`)
  const declaredFiles = (manifest.buckets || []).map((bucket) => String(bucket.file).replace(/^library\//, '')).sort()
  const diskFiles = jsonlFiles(dir)
  if (JSON.stringify(declaredFiles) !== JSON.stringify(diskFiles)) {
    problems.push(`manifest.buckets 与实际族文件不一致：声明=${JSON.stringify(declaredFiles)} 磁盘=${JSON.stringify(diskFiles)}`)
  }
  const typeNameById = new Map((manifest.types || []).map((type) => [String(type.id), String(type.name || '')]))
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
  for (const typeDir of typeDirNames(dir)) {
    const diskRows = jsonlFiles(dir).filter((rel) => rel.startsWith(`${typeDir}/`)).reduce((sum, rel) => sum + linesOf(path.join(libraryRoot(dir), rel)).length, 0)
    const index = indexOf(dir, typeDir)
    if (Number(index.total) !== diskRows) problems.push(`${typeDir}/_index.json total=${String(index.total)} ≠ 该分类实际行数 ${diskRows}`)
    const families = Array.isArray(index.families) ? index.families : []
    if (families.reduce((sum, item) => sum + (Number(item.count) || 0), 0) !== diskRows) problems.push(`${typeDir}/_index.json families 合计 ≠ 该分类实际行数`)
    const unfiled = families.filter((item) => item.family === '未分族').reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    if (Number(index.unfiled) !== unfiled) problems.push(`${typeDir}/_index.json unfiled=${String(index.unfiled)} ≠ ${unfiled}`)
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

/**
 * 递归快照：文件 `sha256:size:mtimeNs`，目录单独一条 `d:mtimeNs`。
 * dry-run / 读收敛判据用 mtimeNs：只重写同内容也会被抓到。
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
        out[relPath] = `${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')}:${String(stat.size)}:${String(stat.mtimeNs)}`
      }
    }
  }
  walk(dir, '')
  return out
}

function snapshotDiff(actual, expected) {
  return [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort().filter((key) => actual[key] !== expected[key])
}

const readRows = (dir) => readStore(dir).experiences

function assertReadsConverge(dir, label) {
  const settled = snapshotTree(dir)
  readRows(dir)
  readRows(dir)
  assert.deepEqual(snapshotDiff(snapshotTree(dir), settled), [], `${label}之后连读两次仍写盘（读路径不收敛）`)
}

function assertNoShardSplit(dir, label) {
  assert.equal(jsonlFiles(dir).filter((rel) => /\.\d+\.jsonl$/i.test(rel)).length, 0, `${label} 不应拆出 .N 分片`)
}

/* ================================================================ A) rename 语义 */

test('R9-01) engram_type rename：族文件归属不变、`_type` 与 manifest.types 名字同步、读回 typeName 更新、三方一致且读不写盘', () => {
  const dir = canonicalFamilyStore('rename-semantics')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const recall = toolOf(tools, 'engram_recall')
    const filesBefore = jsonlFiles(dir)
    const bucketsBefore = manifestOf(dir).buckets.map((bucket) => `${String(bucket.typeId)}/${String(bucket.family)}/${String(bucket.file)}`).sort()
    const pushBucketBefore = familyBucket(dir, 'ty_dev', '推送')

    const renamed = typeTool.execute({ action: 'rename', name: '开发', newName: '研发' }, AGENT)
    assert.equal(renamed.action, 'rename')
    assert.equal(renamed.from, '开发')
    assert.equal(renamed.to, '研发')

    // 族文件归属：目录（typeId）与文件名（族键）都不因改名而搬动。
    assert.deepEqual(jsonlFiles(dir), filesBefore, 'rename 后族文件集合/路径变化了（应保持按 typeId 目录 + 族文件名）')
    const bucketsAfter = manifestOf(dir).buckets.map((bucket) => `${String(bucket.typeId)}/${String(bucket.family)}/${String(bucket.file)}`).sort()
    assert.deepEqual(bucketsAfter, bucketsBefore, 'rename 后 manifest 的族归属变化了')
    assert.equal(String(familyBucket(dir, 'ty_dev', '推送').file), String(pushBucketBefore.file), 'rename 后推送族文件名变了')
    assertNoShardSplit(dir, 'rename')

    // `_type` / `_index` / manifest.types / 行内 typeName 同步。
    assert.equal(typeMetaOf(dir, 'ty_dev').name, '研发', 'ty_dev/_type.json 名字未随 rename 更新')
    const manifestTypes = new Map(manifestOf(dir).types.map((type) => [String(type.id), String(type.name)]))
    assert.equal(manifestTypes.get('ty_dev'), '研发', 'manifest.types 名字未随 rename 更新')
    assert.equal(manifestTypes.get(OPS_TYPE_ID), '运维', 'rename 不应改其它分类名字')
    const rows = readRows(dir).filter((row) => String(row.typeId) === 'ty_dev')
    assert.equal(rows.length, 3, 'rename 后开发分类行数不对')
    assert.deepEqual([...new Set(rows.map((row) => String(row.typeName)))], ['研发'], 'rename 后行内 typeName 未全部更新')
    assert.deepEqual([...new Set(rows.map((row) => String(row.family)))].sort(), ['推送', '校验'], 'rename 不应改族键')
    assert.equal(indexOf(dir, 'ty_dev').total, 3, 'rename 后 _index.total 不对')

    // 公开读端：召回证据带新类名。
    const recalled = recall.execute({ intent: '推送发布安装一条龙', limit: 8, detail: true, all: true }, AGENT)
    const evidence = (recalled.candidates || []).flatMap((candidate) => candidate.evidence || []).find((item) => String(item.id) === 'ex_push')
    assert.ok(evidence !== undefined, 'rename 后召回找不到 ex_push')
    assert.equal(evidence.typeName, '研发', 'rename 后召回证据的 typeName 仍是旧名')

    assert.deepEqual(auditTriple(dir), [], 'rename 后的三方对账')
    assertReadsConverge(dir, 'rename')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('R9-02) engram_type rename 不应删除 library/ 下用户自建目录（foreign/hidden 不读不删）', () => {
  const dir = canonicalFamilyStore('rename-foreign-dir')
  try {
    const tools = makeTools(dir)
    const typeTool = toolOf(tools, 'engram_type')
    const foreignDir = path.join(libraryRoot(dir), 'notes')
    const foreignFile = path.join(foreignDir, 'keep.txt')
    const hiddenDir = path.join(libraryRoot(dir), '.cache')
    const hiddenFile = path.join(hiddenDir, 'keep.txt')
    fs.mkdirSync(foreignDir, { recursive: true })
    fs.writeFileSync(foreignFile, '用户自己的笔记，不是经验', 'utf8')
    fs.mkdirSync(hiddenDir, { recursive: true })
    fs.writeFileSync(hiddenFile, '隐藏目录里的用户文件', 'utf8')
    assert.equal(fs.readFileSync(foreignFile, 'utf8'), '用户自己的笔记，不是经验')

    const renamed = typeTool.execute({ action: 'rename', name: '开发', newName: '研发' }, AGENT)
    assert.equal(renamed.to, '研发')

    // 契约：rename 只动 store.types 声明的分类目录；非分类目录不读也不删。
    assert.equal(fs.existsSync(foreignDir), true, 'engram_type rename 删除了 library/ 下的非分类目录 notes（foreign 目录不删）')
    assert.equal(fs.readFileSync(foreignFile, 'utf8'), '用户自己的笔记，不是经验', 'engram_type rename 改写了 foreign 目录里的用户文件')
    assert.equal(fs.existsSync(hiddenDir), true, 'engram_type rename 删除了 library/ 下的隐藏目录 .cache（hidden 目录不删）')
    assert.equal(fs.readFileSync(hiddenFile, 'utf8'), '隐藏目录里的用户文件', 'engram_type rename 改写了 hidden 目录里的用户文件')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ B) 慢/快路径交替 */

test('R9-03) engram_record 慢路径（不填 typeName）与快路径交替：同一 id 收敛、族文件/索引/manifest/统计一致、连读不写盘', () => {
  const dir = canonicalFamilyStore('slow-fast-alternate')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const typeTool = toolOf(tools, 'engram_type')
    const INTENT = 'R9 快慢路径交替'
    const ACTION = 'r9 alternate slow fast'
    const base = { intent: INTENT, action: ACTION, context: ['DSH插件', '校验'] }
    const steps = [
      { family: '临时族', outcome: 'success' }, // 慢路径：无 typeName → ty_other
      { typeName: '开发', family: '校验', outcome: 'success' }, // 快路径：从 ty_other 改挂
      { family: '推送', outcome: 'success' }, // 慢路径：继承开发，换族
      { typeName: '办公', family: '编写', outcome: 'success' }, // 快路径：跨分类改挂
      { family: '推送', outcome: 'success' }, // 慢路径：继承办公，换族
      { typeName: '开发', outcome: 'success' }, // 快路径：跨分类改挂，族不变
      { outcome: 'success' }, // 慢路径：继承开发
    ]
    let id = ''
    for (const [index, step] of steps.entries()) {
      const result = record.execute({ ...base, ...step }, AGENT)
      if (index === 0) id = String(result.id)
      assert.equal(String(result.id), id, `第 ${index + 1} 次交替记录换了 id（应始终命中同一做法）`)
      assert.equal(result.action, index === 0 ? 'added' : 'updated', `第 ${index + 1} 次交替记录 action 不对`)
      assert.equal(result.hits, index + 1, `第 ${index + 1} 次交替记录 hits 不对`)
      assert.deepEqual(auditTriple(dir), [], `第 ${index + 1} 次交替记录后的三方对账`)
    }

    const rows = readRows(dir).filter((row) => String(row.intent) === INTENT && String(row.action) === ACTION)
    assert.equal(rows.length, 1, `交替记录后同一做法出现 ${rows.length} 行（应收敛为 1 行）`)
    assert.equal(String(rows[0].id), id)
    assert.equal(String(rows[0].typeId), 'ty_dev', '最终归属类型不对')
    assert.equal(String(rows[0].typeName), '开发', '最终归属类型名不对')
    assert.equal(String(rows[0].family), '推送', '最终族键不对')
    assert.equal(Number(rows[0].hits), steps.length, '最终 hits 不对')
    assert.equal(diskCopiesOf(dir, id), 1, '交替记录后同一 id 在盘上有副本')
    assert.deepEqual(jsonlFiles(dir), ['ty_dev/推送~a71772f6.jsonl', 'ty_dev/校验~20feecea.jsonl', 'ty_office/编写~637b71a9.jsonl'].sort(), '交替记录后族文件集合不对')
    assertNoShardSplit(dir, '交替记录')

    const listed = new Map(typeTool.execute({ action: 'list' }, AGENT).types.map((type) => [type.name, type.count]))
    assert.equal(listed.get('开发'), 4, '交替记录后 engram_type list 的开发条数不对')
    assert.equal(listed.get('办公'), 1, '交替记录后 engram_type list 的办公条数不对')
    assert.equal(readRows(dir).length, 5, '交替记录后全库行数不对（4 条种子 + 1 条记录）')
    assert.deepEqual(auditTriple(dir), [], '交替记录后的三方对账')
    assertReadsConverge(dir, '交替记录')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ C) 族变更后的召回证据 */

test('R9-04) 族变更后召回证据：没有预期就不应凭空出现 expectedG/predictionError', () => {
  const dir = canonicalFamilyStore('family-change-expected')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const recall = toolOf(tools, 'engram_recall')
    const INTENT = 'R9 族变更证据字段'
    const ACTION = 'r9 family change evidence'
    const base = { intent: INTENT, action: ACTION, context: ['DSH插件', '校验'], typeName: '开发' }
    const first = record.execute({ ...base, family: '推送', outcome: 'success' }, AGENT)
    assert.equal(first.action, 'added')
    const second = record.execute({ ...base, family: '校验', outcome: 'success' }, AGENT)
    assert.equal(second.action, 'updated')
    assert.equal(String(second.id), String(first.id), '族变更重记应命中同一行')
    assert.equal(familyBucket(dir, 'ty_dev', '校验').count, 2, '族变更后目标族应有 2 行')

    const recalled = recall.execute({ intent: INTENT, limit: 8, detail: true, all: true }, AGENT)
    const evidence = (recalled.candidates || []).flatMap((candidate) => candidate.evidence || []).find((item) => String(item.id) === String(first.id))
    assert.ok(evidence !== undefined, '族变更后召回找不到该经验')

    const row = readRows(dir).find((item) => String(item.id) === String(first.id))
    assert.equal(row.family, '校验', '族变更后行内 family 未更新')
    const problems = []
    if (row.expectedG !== null) problems.push(`行 expectedG=${JSON.stringify(row.expectedG)}`)
    if (row.predictionError !== null) problems.push(`行 predictionError=${JSON.stringify(row.predictionError)}`)
    if ('expectedG' in evidence) problems.push(`证据 expectedG=${JSON.stringify(evidence.expectedG)}`)
    if ('predictionError' in evidence) problems.push(`证据 predictionError=${JSON.stringify(evidence.predictionError)}`)
    assert.deepEqual(problems, [], `没有给预期时不应凭空产生预期字段（重记后）：${problems.join('；')}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('R9-05) 族变更后召回证据：从未反馈过就不应出现 feedback 零计数对象', () => {
  const dir = canonicalFamilyStore('family-change-feedback')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const recall = toolOf(tools, 'engram_recall')
    const INTENT = 'R9 族变更反馈字段'
    const ACTION = 'r9 family change feedback'
    const base = { intent: INTENT, action: ACTION, context: ['DSH插件', '校验'], typeName: '开发' }
    const first = record.execute({ ...base, family: '推送', outcome: 'success' }, AGENT)
    const second = record.execute({ ...base, family: '校验', outcome: 'success' }, AGENT)
    assert.equal(String(second.id), String(first.id))
    const row = readRows(dir).find((item) => String(item.id) === String(first.id))
    const recalled = recall.execute({ intent: INTENT, limit: 8, detail: true, all: true }, AGENT)
    const evidence = (recalled.candidates || []).flatMap((candidate) => candidate.evidence || []).find((item) => String(item.id) === String(first.id))
    assert.ok(evidence !== undefined, '族变更后召回找不到该经验')
    // 行内 feedback 是内部形态；公开契约是「没有反馈时证据不占 feedback 字段」。
    const problems = []
    if ('feedback' in evidence) problems.push(`证据 feedback=${JSON.stringify(evidence.feedback)}（行内 ${JSON.stringify(row.feedback)}）`)
    assert.deepEqual(problems, [], `从未反馈过时不应出现 feedback 字段（重记后）：${problems.join('；')}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ D) review revive */

test('R9-06) engram_review revive 后：族文件归属/路径不变、created 历史与类型 createdAt 保留、空分类 created 标记不被破坏、三方一致', () => {
  const dir = canonicalFamilyStore('review-revive')
  try {
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const review = toolOf(tools, 'engram_review')
    const made = record.execute({ intent: '补发标签推送', action: 'git push --tags origin main', context: ['DSH插件', '推送'], typeName: '开发', family: '推送', outcome: 'success' }, AGENT)
    assert.equal(made.action, 'superseded', '前置：新做法应取代旧的近似做法')
    const before = readRows(dir).find((row) => String(row.id) === String(made.id))
    assert.deepEqual((before.history || []).map((event) => event.type), ['created'], '前置：新行应带 created 历史事件')
    const filesBefore = jsonlFiles(dir)
    const pushFileBefore = String(familyBucket(dir, 'ty_dev', '推送').file)
    assert.equal(indexOf(dir, OPS_TYPE_ID).created, true)

    const retired = review.execute({ action: 'retire', id: made.id, note: 'R9 复核：旧做法退休' }, AGENT)
    assert.equal(retired.lifecycle, 'retired', 'retire 后生命周期应为 retired')
    assert.deepEqual(jsonlFiles(dir), filesBefore, 'retire 不应改族文件集合')
    assert.equal(String(familyBucket(dir, 'ty_dev', '推送').file), pushFileBefore, 'retire 不应改族文件路径')

    const revived = review.execute({ action: 'revive', id: made.id, note: 'R9 复核：新环境仍适用' }, AGENT)
    assert.equal(revived.lifecycle, 'active', 'revive 后生命周期应为 active')
    assert.equal(revived.retiredAt, null, 'revive 回执的 retiredAt 应为 null')
    assert.deepEqual(jsonlFiles(dir), filesBefore, 'revive 不应改族文件集合')
    assert.equal(String(familyBucket(dir, 'ty_dev', '推送').file), pushFileBefore, 'revive 不应改族文件路径')
    assertNoShardSplit(dir, 'review revive')

    const row = readRows(dir).find((item) => String(item.id) === String(made.id))
    assert.equal(row.family, '推送', 'revive 后行内 family 丢失')
    assert.equal(row.retired_at, null, 'revive 后 retired_at 未清空')
    assert.equal(row.stale_at, null, 'revive 后 stale_at 未清空')
    assert.ok(typeof row.revived_at === 'string' && row.revived_at !== '', 'revive 后缺 revived_at')
    assert.deepEqual((row.history || []).map((event) => event.type), ['created', 'retired', 'revived'], 'revive 后 created/retired/revived 历史事件应完整保留')

    // created 语义：非空分类不带 created:true；显式空分类继续保留 created:true；类型 createdAt 不丢。
    const devIndex = indexOf(dir, 'ty_dev')
    assert.equal(Object.prototype.hasOwnProperty.call(devIndex, 'created'), false, `非空分类不应带 created 标记：${JSON.stringify(devIndex.created)}`)
    assert.equal(indexOf(dir, OPS_TYPE_ID).created, true, 'review 全量写不应清掉显式空分类的 created:true')
    const devType = manifestOf(dir).types.find((type) => String(type.id) === 'ty_dev')
    assert.equal(devType.createdAt, '2026-01-01T00:00:00.000Z', 'review 全量写不应丢类型 createdAt')
    assert.equal(typeMetaOf(dir, 'ty_dev').name, '开发', 'review 后 _type.json 名字不应变化')

    assert.deepEqual(auditTriple(dir), [], 'review revive 后的三方对账')
    assertReadsConverge(dir, 'review revive')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ================================================================ E) 迁移 dry-run */

test('R9-07) 迁移工具对已分族库 --dry-run：字节级零写盘（含 mtime/目录）、两次输出一致、foreign/hidden 目录不受影响', () => {
  const dir = canonicalFamilyStore('migrate-dry-bytes')
  try {
    const bucket = familyBucket(dir, 'ty_dev', '推送')
    const file = path.join(dir, String(bucket.file))
    const extra = {
      id: 'ex_ext_r9', typeId: 'ty_dev', typeName: '开发', family: '推送',
      intent: 'R9 迁移 dry-run 外部追加', action: 'external append one row', context: ['DSH插件', '推送'],
      hits: 1, ts: TS, lastSeenAt: TS, outcome: 'success', G: 0.1,
    }
    fs.appendFileSync(file, `${JSON.stringify(extra)}\n`)
    const appendedContent = fs.readFileSync(file, 'utf8')
    assert.equal(linesOf(file).length, 3, '前置：开发/推送 应为 2 条种子 + 1 条外部追加')
    fs.mkdirSync(path.join(libraryRoot(dir), 'notes'), { recursive: true })
    fs.writeFileSync(path.join(libraryRoot(dir), 'notes', 'keep.txt'), 'foreign 文件', 'utf8')
    fs.mkdirSync(path.join(libraryRoot(dir), '.cache'), { recursive: true })
    fs.writeFileSync(path.join(libraryRoot(dir), '.cache', 'keep.txt'), 'hidden 文件', 'utf8')
    fs.writeFileSync(path.join(dir, 'tag-registry.json'), '{"labels":{}}\n', 'utf8')

    const before = snapshotTree(dir)
    const firstRun = runMigrate(dir, ['--dry-run'])
    assert.equal(firstRun.status, 0, `dry-run 第一次退出码 ${firstRun.status}：${firstRun.stderr}`)
    assert.ok(firstRun.stdout.includes('经验 5 条'), `dry-run 统计行数不对（应读到外部追加行）：${firstRun.stdout.trim()}`)
    assert.ok(firstRun.stdout.includes('"推送",3'), `dry-run 族分布未体现追加后的推送族：${firstRun.stdout.trim()}`)
    assert.ok(firstRun.stdout.includes('dry-run') && firstRun.stdout.includes('不写盘'), 'dry-run 应明确输出只统计不写盘')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), before), [], 'dry-run 第一次在已分族库上写盘了（字节/mtime/目录有变化）')
    assert.equal(fs.readFileSync(file, 'utf8'), appendedContent, 'dry-run 第一次改写了原族文件内容')
    assert.equal(fs.readFileSync(path.join(libraryRoot(dir), 'notes', 'keep.txt'), 'utf8'), 'foreign 文件', 'dry-run 动了 foreign 目录')
    assert.equal(fs.readFileSync(path.join(libraryRoot(dir), '.cache', 'keep.txt'), 'utf8'), 'hidden 文件', 'dry-run 动了 hidden 目录')

    const secondRun = runMigrate(dir, ['--dry-run'])
    assert.equal(secondRun.status, 0, `dry-run 第二次退出码 ${secondRun.status}：${secondRun.stderr}`)
    assert.equal(secondRun.stdout, firstRun.stdout, '两次 dry-run 输出不一致（不幂等）')
    assert.deepEqual(snapshotDiff(snapshotTree(dir), before), [], 'dry-run 第二次在已分族库上写盘了（字节/mtime/目录有变化）')
    assert.equal(fs.readFileSync(file, 'utf8'), appendedContent, 'dry-run 第二次改写了原族文件内容')
    assert.equal(manifestOf(dir).layout, LAYOUT, 'dry-run 后布局退化')
    assert.deepEqual(Object.keys(snapshotTree(dir)).filter((rel) => rel.toLowerCase().endsWith('.tmp')), [], 'dry-run 后留下临时文件')
    assert.equal(fs.readFileSync(file, 'utf8').includes('ex_ext_r9'), true, 'dry-run 后外部追加行消失')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
