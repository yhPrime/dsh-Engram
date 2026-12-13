/**
 * 0.27.0 P0 · R1 · 模拟真实使用：分族布局迁移 + 真实库只读复本召回
 *
 * 被测：HEAD 89da997「P0 分族存储」（`.exp/library/<typeId>/<清洗族名>~<sha1前8>[.N].jsonl` + `_type/_index`，
 * manifest schema 3 / layout "family"，读路径形状不变，迁移工具 tools/migrate-family-layout.mjs）。
 *
 * 本文件只做「真实使用」这一角度，不造合成经验：
 *   ① 真实库复制到 os.tmpdir()，迁移工具 --dry-run 只统计不写盘（374 条 / 12 族 / 未分族 144）；
 *   ② 真迁移：manifest schema 3 + layout family、buckets 带 family、41 个族文件、
 *      `_type.json`/`_index.json` 与 manifest 对账；再跑一次迁移不重写族文件（幂等）；
 *   ③ 迁移前/后 readStore 按 id 深比较：除新增 family 外 0 差异；族键 = family 优先、
 *      否则第一个动作标签，仍为空的行不写 family 字段、落「未分族」；
 *   ④ 迁移后库上跑 20 条真实意图的 engram_recall({all:true})：不崩、候选证据 id 都在库里、
 *      召回后仍 374 条且 manifest 与磁盘一致；
 *   ⑤ 迁移后 manifest 丢失：从 library/ 重建，374 条 0 丢行、布局仍 family；
 *   ⑥ 全程真实库只读：manifest/桶/tag-registry/usage 的 sha256 前后一致，真实库里不出现 library/。
 *
 * 纪律：
 *   - 不 commit、不改版本号、不改 kernel/ui/client 源码；
 *   - 真实库 C:/Users/yh/WorkDeepSeek/.exp 只读，所有写入都发生在 os.tmpdir() 复本；
 *   - 只用公开入口（readStore / readManifest / shardsMismatch / createTools / CLI 迁移工具），
 *     不 import 迁移工具内部函数替代真实调用。
 *
 * Run: node --test kernel/tests/iter-0270-r1-realuse.test.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createTools } from '../engine.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import { familyRelPath, shardsMismatch } from '../shard-store.js'
import { readManifest, readStore, readUsage, visibleExperiences } from '../store.js'
import { ensureTagOverrides, facetOf } from '../tag-registry.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_DIR = process.env.ENGRAM_REAL_LIB || 'C:/Users/yh/WorkDeepSeek/.exp'
const MIGRATE_TOOL = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')
const LIMIT = 3
const SESSION_ID = 'sess-0270-realuse'
const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/realuse' } } } }
const BASE_COPY_FILES = ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']

const tmpDirs = new Set()
let realHashBefore = null
let realManifestHashBefore = null

function newTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.add(dir)
  return dir
}

/** 真实库 → os.tmpdir() 复本（manifest + tag-registry + usage + buckets）。真实库一个字节都不写。 */
function copyRealLibrary(tag) {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在或缺 manifest.json：${REAL_DIR}`)
  const dir = newTempDir(`exp0270-realuse-${tag}-`)
  for (const name of BASE_COPY_FILES) {
    const source = path.join(REAL_DIR, name)
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dir, name))
  }
  fs.cpSync(path.join(REAL_DIR, 'buckets'), path.join(dir, 'buckets'), { recursive: true })
  assert.ok(
    !path.resolve(dir).startsWith(`${path.resolve(REAL_DIR)}${path.sep}`),
    `复本落在真实库里面了：${dir}`,
  )
  return dir
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function sha1Text(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex')
}

/** 目录树快照（相对路径 → sha256），用于检查「某操作没写盘」。 */
function snapshotTree(dir) {
  const out = {}
  const walk = (relative) => {
    for (const entry of fs.readdirSync(path.join(dir, relative), { withFileTypes: true })) {
      const rel = relative === '' ? entry.name : path.join(relative, entry.name)
      if (entry.isDirectory()) {
        walk(rel)
      } else {
        out[rel] = sha256File(path.join(dir, rel))
      }
    }
  }
  walk('')
  return out
}

/** 真实库需要保持只读的文件：manifest + buckets + tag-registry + usage。 */
function realLibraryHash() {
  const out = {}
  out['manifest.json'] = sha256File(path.join(REAL_DIR, 'manifest.json'))
  const bucketDir = path.join(REAL_DIR, 'buckets')
  for (const name of fs.readdirSync(bucketDir).sort()) {
    if (name.endsWith('.jsonl')) out[`buckets/${name}`] = sha256File(path.join(bucketDir, name))
  }
  for (const name of ['tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']) {
    const file = path.join(REAL_DIR, name)
    if (fs.existsSync(file)) out[name] = sha256File(file)
  }
  return out
}

/** 跑迁移 CLI；返回 {status, stdout, stderr}。 */
function runMigrate(dir, extra = []) {
  return spawnSync(process.execPath, [MIGRATE_TOOL, '--data-dir', dir, ...extra], {
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  })
}

function assertMigrateOk(result, label) {
  assert.equal(result.status, 0, `${label} 退出码 ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`)
}

/** 从迁移 stdout 里取「族分布」行：[["未分族",144], ...]。 */
function parseDistribution(stdout) {
  const match = stdout.match(/族分布：(\[[^\n]*\])/)
  assert.ok(match !== null, `迁移输出里找不到族分布：\n${stdout}`)
  return new Map(JSON.parse(match[1]))
}

/** 从迁移 stdout 里取最后那段 JSON 报告。 */
function parseMigrateReport(stdout) {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  assert.ok(start >= 0 && end > start, `迁移输出里找不到 JSON 报告：\n${stdout}`)
  try {
    return JSON.parse(stdout.slice(start, end + 1))
  } catch (error) {
    assert.fail(`迁移 JSON 报告解析失败：${error.message}\n${stdout}`)
  }
}

function stripFamily(row) {
  const copy = { ...row }
  delete copy.family
  return copy
}

/** 迁移规则：family 字段优先；没有就取第一个动作标签（facetOf === 'action'）。 */
function expectedFamily(row) {
  if (typeof row.family === 'string' && row.family.trim() !== '') return row.family.trim()
  const tags = Array.isArray(row.context) ? row.context : []
  for (const tag of tags) {
    if (facetOf(tag) === 'action') return String(tag)
  }
  return ''
}

function makeToolsFor(dataDir) {
  return createTools({
    ...ENGINE_CONFIG_DEFAULTS,
    dataDir,
    sessionsRoot: path.join(dataDir, 'sessions'),
    cwd: 'C:/work/realuse',
  }, (definition) => definition)
}

/** 20 条真实意图：先每类型各取一条可见且非 skipped 的经验，再按固定步长铺满 20 条。 */
function pickRealIntents(store) {
  const visible = visibleExperiences(store).filter((row) => String(row.intent || '').trim() !== '' && row.verdict !== 'skipped')
  const picks = []
  const seenIntent = new Set()
  const add = (row) => {
    const intent = String(row.intent).trim()
    if (seenIntent.has(intent)) return false
    seenIntent.add(intent)
    picks.push({ id: String(row.id), intent, family: row.family || '未分族', typeId: String(row.typeId || '') })
    return true
  }
  const byType = new Map()
  for (const row of visible) if (!byType.has(row.typeId)) byType.set(row.typeId, row)
  for (const row of byType.values()) add(row)
  const stride = Math.max(1, Math.floor(visible.length / 20))
  for (let i = 0; picks.length < 20 && i < visible.length * 2; i += 1) {
    add(visible[(i * stride) % visible.length])
  }
  for (const row of visible) {
    if (picks.length >= 20) break
    add(row)
  }
  return picks
}

before(() => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  realHashBefore = realLibraryHash()
  realManifestHashBefore = sha256File(path.join(REAL_DIR, 'manifest.json'))
  console.log(`[realuse] 真实库：${REAL_DIR}`)
  console.log(`[realuse] 真实库文件 ${Object.keys(realHashBefore).length} 个，manifest sha256=${realManifestHashBefore.slice(0, 16)}…`)
})

test('① 迁移 dry-run：只统计 374 条 / 12 族 / 未分族 144，不写盘', () => {
  const dir = copyRealLibrary('dryrun')
  const beforeHash = snapshotTree(dir)
  const result = runMigrate(dir, ['--dry-run'])
  assertMigrateOk(result, 'dry-run')

  assert.match(result.stdout, /\[migrate\] 经验 374 条/, `dry-run 条数不对：\n${result.stdout}`)
  assert.match(result.stdout, /dry-run：只统计，不写盘/, `dry-run 没有声明不写盘：\n${result.stdout}`)
  assert.match(result.stderr, /^$/, `dry-run 不该有 stderr：\n${result.stderr}`)

  const distribution = parseDistribution(result.stdout)
  const total = [...distribution.values()].reduce((sum, count) => sum + count, 0)
  assert.equal(total, 374, `族分布合计不是 374：${JSON.stringify([...distribution])}`)
  assert.equal(distribution.get('未分族'), 144, `未分族条数不对：${JSON.stringify([...distribution])}`)
  const nonEmpty = [...distribution.keys()].filter((family) => family !== '未分族')
  assert.equal(nonEmpty.length, 11, `非空族应有 11 个，实际 ${nonEmpty.length}：${JSON.stringify(nonEmpty)}`)
  assert.equal(distribution.size, 12, `含未分族应共 12 个族键：${JSON.stringify([...distribution.keys()])}`)

  // dry-run 必须一个字节都不写：目录树快照与 library 目录都保持原样。
  assert.deepEqual(snapshotTree(dir), beforeHash, 'dry-run 改动了复本里的文件')
  assert.equal(fs.existsSync(path.join(dir, 'library')), false, 'dry-run 不该创建 library/')
  console.log(`[realuse] ① dry-run 族分布：${JSON.stringify([...distribution])}`)
})

test('② 真迁移：schema3+layout family、41 个族文件、条数/族分布/manifest 索引全部对账，二次迁移幂等', () => {
  const dir = copyRealLibrary('migrate')
  const result = runMigrate(dir)
  assertMigrateOk(result, '迁移')
  assert.match(result.stdout, /一致性校验通过（0 差异）/, `迁移一致性校验没通过：\n${result.stdout}\n${result.stderr}`)

  const report = parseMigrateReport(result.stdout)
  assert.equal(report.layout, 'family', `迁移后 layout 不对：${JSON.stringify(report)}`)
  assert.equal(report.schema, 3, `迁移后 schema 不对：${JSON.stringify(report)}`)
  assert.equal(report.buckets, 41, `迁移后 buckets 数不对：${JSON.stringify(report)}`)
  assert.equal(report.families, 12, `迁移后 family 数不对：${JSON.stringify(report)}`)
  assert.equal(report.unfiled, 144, `迁移后未分族数不对：${JSON.stringify(report)}`)
  assert.equal(report.problemsCount, 0, `迁移报告里有差异：${JSON.stringify(report.problems)}`)

  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.schema, 3, 'manifest.schema 应为 3')
  assert.equal(manifest.layout, 'family', 'manifest.layout 应为 family')
  assert.equal(manifest.buckets.length, 41, 'manifest.buckets 应有 41 条')
  const declaredCount = manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  assert.equal(declaredCount, 374, `manifest 声明条数不是 374：${declaredCount}`)
  for (const bucket of manifest.buckets) {
    assert.ok(typeof bucket.family === 'string' && bucket.family.trim() !== '', `bucket 缺 family：${JSON.stringify(bucket)}`)
    assert.ok(String(bucket.file || '').startsWith('library/'), `bucket 不在 library/ 下：${JSON.stringify(bucket)}`)
  }

  // 族分布（按 manifest 计数）与 dry-run 口径一致。
  const familyCounts = new Map()
  for (const bucket of manifest.buckets) {
    familyCounts.set(bucket.family, (familyCounts.get(bucket.family) || 0) + Number(bucket.count || 0))
  }
  assert.equal(familyCounts.get('未分族'), 144, `manifest 未分族不是 144：${JSON.stringify([...familyCounts])}`)
  assert.equal(familyCounts.size, 12, `manifest 族键不是 12 个：${JSON.stringify([...familyCounts])}`)
  assert.equal([...familyCounts.keys()].filter((family) => family !== '未分族').length, 11, 'manifest 非空族不是 11 个')

  // 每个 bucket：文件存在、字节数/行数/hash 与 manifest 登记一致（文件名按 R1 新命名 = 清洗名~哈希[.N]）。
  const chunkCounters = new Map()
  for (const bucket of manifest.buckets) {
    const chunkKey = `${bucket.typeId}\u0000${bucket.family}`
    const chunkIndex = chunkCounters.get(chunkKey) || 0
    chunkCounters.set(chunkKey, chunkIndex + 1)
    assert.equal(bucket.file, familyRelPath(bucket.typeId, bucket.family, chunkIndex), `bucket 文件名不符合 R1 新命名：${bucket.file}`)
    const file = path.join(dir, bucket.file)
    assert.ok(fs.existsSync(file), `bucket 文件不存在：${bucket.file}`)
    const text = fs.readFileSync(file, 'utf8')
    const bytes = fs.statSync(file).size
    const lines = text.split('\n').filter((line) => line.trim() !== '').length
    assert.equal(bytes, Number(bucket.bytes), `bucket 字节数不一致：${bucket.file}`)
    assert.equal(lines, Number(bucket.count), `bucket 行数不一致：${bucket.file}`)
    assert.equal(sha1Text(text), bucket.hash, `bucket hash 不一致：${bucket.file}`)
    assert.equal(path.basename(path.dirname(bucket.file)), bucket.typeId, `bucket 目录与 typeId 不一致：${bucket.file}`)
  }

  // 分类目录、_type.json、_index.json 与 manifest 对账。
  const libraryRoot = path.join(dir, 'library')
  const typeDirs = fs.readdirSync(libraryRoot).sort()
  const typeIds = manifest.types.map((type) => String(type.id)).sort()
  assert.deepEqual(typeDirs, typeIds, 'library/ 下的分类目录与 manifest.types 不一致')
  assert.equal(typeDirs.length, 12, `分类目录应是 12 个，实际 ${typeDirs.length}`)

  for (const type of manifest.types) {
    const typeDir = path.join(libraryRoot, String(type.id))
    assert.ok(fs.existsSync(path.join(typeDir, '_type.json')), `${type.id} 缺 _type.json`)
    assert.ok(fs.existsSync(path.join(typeDir, '_index.json')), `${type.id} 缺 _index.json`)
    const typeMeta = JSON.parse(fs.readFileSync(path.join(typeDir, '_type.json'), 'utf8'))
    assert.equal(typeMeta.typeId, String(type.id))
    assert.equal(typeMeta.name, String(type.name), `${type.id} 的 _type.json 名称不一致`)

    const index = JSON.parse(fs.readFileSync(path.join(typeDir, '_index.json'), 'utf8'))
    const buckets = manifest.buckets.filter((bucket) => bucket.typeId === String(type.id))
    assert.equal(index.typeId, String(type.id))
    assert.equal(index.total, buckets.reduce((sum, bucket) => sum + Number(bucket.count || 0), 0), `${type.id} 索引 total 不一致`)
    assert.equal(index.unfiled, buckets.filter((bucket) => bucket.family === '未分族').reduce((sum, bucket) => sum + Number(bucket.count || 0), 0), `${type.id} 索引 unfiled 不一致`)
    assert.deepEqual(new Set(index.families.map((entry) => entry.file)), new Set(buckets.map((bucket) => bucket.file)), `${type.id} 索引族清单与 manifest 不一致`)
    for (const entry of index.families) {
      const bucket = buckets.find((item) => item.file === entry.file)
      assert.ok(bucket !== undefined, `${type.id} 索引里有 manifest 没有的文件：${entry.file}`)
      assert.equal(entry.family, bucket.family)
      assert.equal(Number(entry.count), Number(bucket.count))
      assert.equal(Number(entry.bytes), Number(bucket.bytes))
      assert.equal(entry.hash, bucket.hash)
    }
  }

  // readStore 形状不变，条数 374。
  const store = readStore(dir)
  assert.equal(store.experiences.length, 374)
  assert.equal(new Set(store.experiences.map((row) => String(row.id))).size, 374, '迁移后 id 不唯一')

  // 再跑一次迁移：应当幂等（0 差异、族文件一字不改），避免误重跑把库写坏。
  const libraryBefore = snapshotTree(path.join(dir, 'library'))
  const second = runMigrate(dir)
  assertMigrateOk(second, '二次迁移')
  const secondReport = parseMigrateReport(second.stdout)
  assert.equal(secondReport.problemsCount, 0, `二次迁移出现差异：${JSON.stringify(secondReport.problems)}`)
  assert.equal(secondReport.unfiled, 144)
  assert.deepEqual(snapshotTree(path.join(dir, 'library')), libraryBefore, '二次迁移重写了未变化的族文件')
  assert.equal(readStore(dir).experiences.length, 374)

  console.log(`[realuse] ② 迁移后：schema=${manifest.schema} layout=${manifest.layout} buckets=${manifest.buckets.length} 族=${familyCounts.size}（未分族 ${familyCounts.get('未分族')}）`)
})

test('③ 迁移前/后 readStore 按 id 深比较：除 family 外 0 差异，族键符合「family 优先→第一个动作标签」', () => {
  const oldDir = copyRealLibrary('diff-old')
  const newDir = copyRealLibrary('diff-new')
  const migrated = runMigrate(newDir)
  assertMigrateOk(migrated, '迁移')
  ensureTagOverrides(newDir)

  const oldStore = readStore(oldDir)
  const newStore = readStore(newDir)
  assert.equal(oldStore.experiences.length, 374)
  assert.equal(newStore.experiences.length, 374)

  const oldById = new Map(oldStore.experiences.map((row) => [String(row.id), row]))
  const newById = new Map(newStore.experiences.map((row) => [String(row.id), row]))
  assert.deepEqual(new Set(newById.keys()), new Set(oldById.keys()), '迁移前后 id 集合不一致')

  let withFamily = 0
  for (const [id, newRow] of newById) {
    const oldRow = oldById.get(id)
    assert.ok(oldRow !== undefined, `迁移后多出 id：${id}`)
    assert.deepEqual(stripFamily(newRow), oldRow, `除 family 外字段有差异：${id}`)
    const expected = expectedFamily(newRow)
    if (expected === '') {
      assert.equal(Object.hasOwn(newRow, 'family'), false, `无族键的行不该写 family：${id}`)
    } else {
      assert.equal(newRow.family, expected, `族键不符合规则：${id}`)
      withFamily += 1
    }
  }
  assert.equal(withFamily, 230, `有族键的行应是 230 条，实际 ${withFamily}`)
  assert.equal(374 - withFamily, 144, '未分族应有 144 条')
  assert.ok(oldStore.experiences.every((row) => Object.hasOwn(row, 'family') === false), '迁移前的旧库不该已经有 family 字段')

  // 类型元数据不变；readStore 返回形状不变（version/types/experiences/clusters 都在）。
  assert.deepEqual(newStore.types, oldStore.types, '迁移前后 types 不一致')
  for (const key of ['version', 'types', 'experiences', 'clusters']) {
    assert.ok(Object.hasOwn(newStore, key), `readStore 少了字段：${key}`)
  }
  console.log(`[realuse] ③ 374 条逐字段深比较通过；带族键 ${withFamily} 条、未分族 ${374 - withFamily} 条`)
})

test('④ 迁移后 20 条真实意图 engram_recall({all:true}) 不崩，候选自洽、库不丢行、manifest 与磁盘一致', () => {
  const dir = copyRealLibrary('recall')
  const migrated = runMigrate(dir)
  assertMigrateOk(migrated, '迁移')

  const store = readStore(dir)
  const intents = pickRealIntents(store)
  assert.equal(intents.length, 20, `真实意图没取够 20 条：${intents.length}`)
  assert.equal(new Set(intents.map((item) => item.intent)).size, 20, '20 条真实意图有重复')

  const visibleIds = new Set(
    visibleExperiences(store)
      .filter((row) => row.verdict !== 'skipped')
      .map((row) => String(row.id)),
  )
  const recall = makeToolsFor(dir).find((tool) => tool.name === 'engram_recall')
  assert.ok(recall, '工具面里没有 engram_recall')

  const usageBefore = readUsage(dir, 5000).length
  const runs = []
  let totalCandidates = 0
  for (const item of intents) {
    let out
    try {
      out = recall.execute({ intent: item.intent, limit: LIMIT, all: true }, EXEC)
    } catch (error) {
      assert.fail(`engram_recall 崩溃（意图 ${item.id}「${item.intent.slice(0, 40)}」）：${error && error.stack}`)
    }
    assert.ok(out !== null && typeof out === 'object', `召回没有返回对象：${item.id}`)
    assert.ok(Array.isArray(out.candidates), `召回 candidates 不是数组：${item.id}`)
    assert.ok(out.candidates.length <= LIMIT, `召回候选超过 limit：${item.id} 返回 ${out.candidates.length}`)
    assert.ok(out.candidates.length >= 1, `真实意图召回 0 条：${item.id}「${item.intent.slice(0, 40)}」`)
    for (const candidate of out.candidates) {
      assert.ok(Array.isArray(candidate.evidence) && candidate.evidence.length > 0, `候选缺 evidence：${item.id}`)
      const evidenceId = String((candidate.evidence[0] || {}).id || '')
      assert.ok(evidenceId !== '', `候选 evidence[0].id 为空：${item.id}`)
      assert.ok(visibleIds.has(evidenceId), `候选证据 id 不在可见经验里：${evidenceId}（查询 ${item.id}）`)
      // 默认瘦身回执（slimRecall）刻意不带 rank_score；可判读的排序/证据字段必须还在。
      assert.equal(typeof candidate.action, 'string', `候选缺 action：${evidenceId}`)
      assert.equal(typeof candidate.advantage, 'number', `候选 advantage 不是数字：${evidenceId}`)
      assert.equal(typeof candidate.support, 'number', `候选 support 不是数字：${evidenceId}`)
    }
    totalCandidates += out.candidates.length
    runs.push({ id: item.id, family: item.family, intent: item.intent.slice(0, 32), candidates: out.candidates.length })
  }
  assert.ok(totalCandidates >= 20, `20 次召回总候选过少：${totalCandidates}`)

  // 召回只追加 usage，不改经验条数；manifest 仍自洽（分族分支比对文件集合 + 字节）。
  const usageAfter = readUsage(dir, 5000)
  assert.equal(usageAfter.length - usageBefore, 20, `20 次召回应追加 20 行 usage，实际 ${usageAfter.length - usageBefore}`)
  for (const row of usageAfter.slice(usageBefore)) {
    assert.equal(row.tool, 'engram_recall', `usage 行不是 engram_recall：${JSON.stringify(row).slice(0, 200)}`)
  }

  const storeAfter = readStore(dir)
  assert.equal(storeAfter.experiences.length, 374, '召回后经验条数变了')
  assert.deepEqual(new Set(storeAfter.experiences.map((row) => String(row.id))), new Set(store.experiences.map((row) => String(row.id))), '召回后经验 id 集合变了')

  const manifest = readManifest(dir)
  assert.equal(manifest.layout, 'family', '召回后 layout 不是 family')
  assert.equal(manifest.schema, 3, '召回后 schema 不是 3')
  assert.equal(manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), 374, '召回后 manifest 声明条数不是 374')
  assert.equal(shardsMismatch(dir, manifest), false, '召回后 manifest 与 library/ 磁盘不一致')

  console.log(`[realuse] ④ 20 条真实意图全部不崩，总候选 ${totalCandidates} 条：${JSON.stringify(runs)}`)
})

test('⑤ 迁移后 manifest 丢失：从 library/ 重建 374 条 0 丢行、布局仍 family、schema 保持 3', () => {
  const dir = copyRealLibrary('rebuild')
  const migrated = runMigrate(dir)
  assertMigrateOk(migrated, '迁移')

  const beforeRows = readStore(dir).experiences
  assert.equal(beforeRows.length, 374)
  const beforeById = new Map(beforeRows.map((row) => [String(row.id), row]))

  fs.rmSync(path.join(dir, 'manifest.json'))
  const afterRows = readStore(dir).experiences
  assert.equal(afterRows.length, 374, 'manifest 丢失后重建丢了行')
  for (const row of afterRows) {
    const before = beforeById.get(String(row.id))
    assert.ok(before !== undefined, `重建后多出 id：${row.id}`)
    assert.deepEqual(row, before, `重建后行内容变了：${row.id}`)
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.layout, 'family', '重建后 layout 不是 family')
  assert.equal(manifest.buckets.length, 41, `重建后 buckets 不是 41：${manifest.buckets.length}`)
  assert.equal(manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), 374, '重建后 manifest 声明条数不是 374')
  assert.equal(shardsMismatch(dir, manifest), false, '重建后的 manifest 与 library/ 不一致')
  assert.ok(fs.existsSync(path.join(dir, 'library', 'ty_1448e81c', '_index.json')), '重建不该破坏 _index.json')

  // 契约：分族布局的 manifest 是 schema 3（0.27.0 P0）。重建路径若退回 schema 2，
  // 读方会拿到「layout=family 但 schema 还是旧版」的自相矛盾缓存，直到下一次全量写才修好。
  assert.equal(manifest.schema, 3, `manifest 丢失重建后 schema 退回了 ${manifest.schema}，分族布局应保持 schema 3`)
  console.log(`[realuse] ⑤ manifest 丢失重建：374 条 0 丢行，layout=${manifest.layout} schema=${manifest.schema}`)
})

test('⑥ 全程真实库只读：manifest sha256 前后一致，真实库不出现 library/', () => {
  const realManifestHashAfter = sha256File(path.join(REAL_DIR, 'manifest.json'))
  assert.equal(realManifestHashAfter, realManifestHashBefore, '真实库 manifest.json 被改动了')
  assert.deepEqual(realLibraryHash(), realHashBefore, '真实库的 manifest/buckets/tag-registry/usage 被改动了')
  assert.equal(fs.existsSync(path.join(REAL_DIR, 'library')), false, '真实库里出现了迁移产物 library/')
  console.log(`[realuse] ⑥ 真实库 ${Object.keys(realHashBefore).length} 个文件 sha256 前后一致；manifest=${realManifestHashAfter.slice(0, 16)}…`)
})

after(() => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 临时目录清不掉不影响结论
    }
  }
})
