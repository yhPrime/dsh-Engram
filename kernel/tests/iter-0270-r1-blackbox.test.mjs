/**
 * 0.27.0 P0 分族存储 · 第 1 轮黑盒测试（R1）
 * （独立测试，不改 kernel / ui 源码；不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp，
 *   所有数据目录都在 os.tmpdir()，结束时删除。）
 *
 * 纪律：只走公开入口——
 *  - 写：store.js 的 writeStore(dataDir, store, { layout: 'family' })；
 *  - 读：store.js 的 readStore(dataDir)（返回值即宿主看到的 store 形状）；
 *  - 工具：engine.js 的 createTools(...).find(name) → engram_record / engram_recall / engram_type 的 execute；
 *  - 迁移：tools/migrate-family-layout.mjs 的 CLI（--data-dir / --dry-run），只在临时副本上跑。
 * 不 import familyOf / writeFamilyShards / familyShardsMismatch 等内部实现来「自证」；
 * 唯一例外是纯路径函数 familyRelPath——R1 新命名（清洗名~哈希[.N]）只靠它复现，
 * 族名/条数等语义断言仍从 _index.json / manifest / readStore 这些公开产物取。
 *
 * 覆盖：写盘布局（分类=文件夹、族=文件、行=经验）→ manifest schema3/layout →
 * readStore 深比较（id/字段/family）→ manifest 丢失/损坏/陈旧自愈 → engram_record 落族 →
 * engram_recall 召回 → 迁移 dry-run 不写盘 → 真实迁移 0 差异 → 二次迁移幂等。
 *
 * 回归点：D1 族名文件名碰撞覆盖丢行、D2 整分类消失后旧族文件未清理（readStore 复活旧行）、
 * D3 manifest 丢失自愈丢类型名——R1 修复后这些用例应转绿；再红即回归，不是测试自身问题。
 *
 * Run: node --test kernel/tests/iter-0270-r1-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { familyRelPath } from '../shard-store.js'
import { readStore, writeStore } from '../store.js'

/* ---------------------------------------------------------------- 夹具 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const UNFILED = '未分族'
const AGENT = { agent: { id: 'blackbox-0270-r1' } }

/** 四个族/一条未分族的两类型夹具。 */
function seedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
    experiences: [
      { id: 'ex_push', typeId: 'ty_dev', family: '推送', intent: '推送发布', action: 'git push', context: ['DSH插件', '推送'] },
      { id: 'ex_verify', typeId: 'ty_dev', family: '校验', intent: '跑测试', action: 'npm test', context: ['DSH插件', '校验'] },
      { id: 'ex_unfiled', typeId: 'ty_dev', intent: '无族经验', action: '写文档', context: ['DSH插件'] },
      { id: 'ex_office', typeId: 'ty_office', family: '编写', intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'] },
    ],
  }
}

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r1-${label}-`))
}

function writeFamily(dir, store = seedStore()) {
  writeStore(dir, store, { layout: LAYOUT })
  return store
}

function readRows(dir) {
  return readStore(dir).experiences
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

function libraryRoot(dir) {
  return path.join(dir, 'library')
}

/** library/ 下所有族文件，返回 `<typeId>/<文件名>` 排序数组。 */
function jsonlFiles(dir) {
  const root = libraryRoot(dir)
  const out = []
  if (!fs.existsSync(root)) return out
  for (const typeId of fs.readdirSync(root)) {
    const typeDir = path.join(root, typeId)
    let names = []
    try { names = fs.readdirSync(typeDir) } catch { names = [] }
    for (const name of names) {
      if (name.endsWith('.jsonl')) out.push(`${typeId}/${name}`)
    }
  }
  return out.sort()
}

/** 0.27.0 R1 命名：族文件相对 library/ 的路径（清洗名 + ~哈希[ + .N]）。 */
function relOf(typeId, family, index = 0) {
  return familyRelPath(typeId, family, index).replace(/^library\//, '')
}

/** 族文件绝对路径。 */
function fileOf(dir, typeId, family, index = 0) {
  return path.join(dir, familyRelPath(typeId, family, index))
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

function manifestOf(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
}

function declaredCount(dir) {
  return (manifestOf(dir).buckets || []).reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
}

/** 递归快照：相对路径 → sha256（dry-run 不写盘用）。 */
function snapshotDir(dir) {
  const out = {}
  const walk = (cur, rel) => {
    for (const name of fs.readdirSync(cur).sort()) {
      const full = path.join(cur, name)
      const relPath = rel === '' ? name : `${rel}/${name}`
      if (fs.statSync(full).isDirectory()) walk(full, relPath)
      else out[relPath] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
    }
  }
  walk(dir, '')
  return out
}

function makeTools(dir, config = {}) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions'), usageLog: false, autoBind: false, ...config }, (definition) => definition)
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
    return { status: error.status === undefined ? 1 : error.status, stdout: String(error.stdout || ''), stderr: String(error.stderr || '') }
  }
}

function migrateSeed() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
    experiences: [
      { id: 'ex_a', typeId: 'ty_dev', intent: '推送发布', action: 'git push', context: ['DSH插件', '推送'] },
      { id: 'ex_b', typeId: 'ty_dev', intent: '跑测试', action: 'npm test', context: ['DSH插件', '校验'] },
      { id: 'ex_c', typeId: 'ty_dev', intent: '无动作标签', action: '写点东西', context: ['DSH插件'] },
      { id: 'ex_d', typeId: 'ty_office', family: '编写', intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'] },
      { id: 'ex_e', typeId: 'ty_dev', family: '发布', intent: '显式族优先', action: 'git push', context: ['DSH插件', '推送'] },
    ],
  }
}

/* ---------------------------------------------------------------- 用例：写盘布局 + 读回 */

test('1) 写盘结构：分类=文件夹、族=文件、经验=行；无族键落未分族族文件', () => {
  const dir = tempDir('layout')
  try {
    writeFamily(dir)
    assert.deepEqual(new Set(jsonlFiles(dir)), new Set([
      relOf('ty_dev', '推送'), relOf('ty_dev', '校验'), relOf('ty_dev', '未分族'), relOf('ty_office', '编写'),
    ]))
    for (const rel of jsonlFiles(dir)) {
      assert.equal(linesOf(path.join(libraryRoot(dir), rel)).length, 1, `${rel} 应恰好一行一条经验`)
    }
    const devIndex = JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), 'ty_dev', '_index.json'), 'utf8'))
    assert.equal(devIndex.typeId, 'ty_dev')
    assert.equal(devIndex.unfiled, 1, '未分族计数应可见')
    assert.equal(devIndex.total, 3)
    assert.equal(devIndex.families.length, 3)
    assert.deepEqual(devIndex.families.map((item) => item.family).sort(), ['推送', '校验', '未分族'].sort())
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), 'ty_dev', '_type.json'), 'utf8')), { typeId: 'ty_dev', name: '开发' })
    assert.ok(!fs.existsSync(path.join(dir, 'buckets')), '分族布局不应再生成旧 buckets/')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('2) manifest：schema 3 + layout family + buckets 带 family/count/bytes，声明总数与实际行数一致', () => {
  const dir = tempDir('manifest')
  try {
    writeFamily(dir)
    const manifest = manifestOf(dir)
    assert.equal(manifest.schema, 3)
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(manifest.buckets.length, 4)
    for (const bucket of manifest.buckets) {
      assert.equal(typeof bucket.family, 'string')
      assert.notEqual(bucket.family.trim(), '', 'bucket.family 不应为空')
      assert.match(bucket.file, /^library\/[^/]+\/.+~[0-9a-f]{8}(?:\.\d+)?\.jsonl$/, `bucket 文件名不符合 R1 新命名：${bucket.file}`)
      assert.equal(fs.statSync(path.join(dir, bucket.file)).size, Number(bucket.bytes), `${bucket.file} 的 bytes 应等于磁盘字节`)
      assert.match(String(bucket.hash), /^[0-9a-f]{40}$/)
      assert.equal(linesOf(path.join(dir, bucket.file)).length, Number(bucket.count))
    }
    assert.equal(declaredCount(dir), 4)
    assert.equal(readRows(dir).length, 4)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('3) 读回深比较：id/字段/family 与写入一致，且返回形状与旧分片布局完全相同', () => {
  const root = tempDir('deep')
  const legacyDir = path.join(root, 'legacy')
  const familyDir = path.join(root, 'family')
  try {
    fs.mkdirSync(legacyDir)
    fs.mkdirSync(familyDir)
    const seed = seedStore()
    writeStore(legacyDir, seed) // 旧 buckets 布局
    writeStore(familyDir, seed, { layout: LAYOUT })
    const legacy = readStore(legacyDir)
    const family = readStore(familyDir)
    assert.deepEqual(Object.keys(family).sort(), Object.keys(legacy).sort(), 'readStore 返回形状应变')
    assert.deepEqual(Object.keys(family).sort(), ['clusters', 'experiences', 'types', 'version'])
    assert.deepEqual(family.types, legacy.types)
    const left = byId(legacy.experiences)
    const right = byId(family.experiences)
    assert.deepEqual([...right.keys()].sort(), [...left.keys()].sort())
    for (const [id, row] of right) {
      assert.deepEqual(row, left.get(id), `${id} 读回字段不一致`)
    }
    assert.equal(right.get('ex_push').family, '推送', 'family 字段应原样读回')
    assert.equal(right.get('ex_unfiled').family, undefined, '未写 family 的行不应被读成别的值')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('4) 幂等 + 只重写脏族文件：同内容重写不碰族文件，读回完全一致', async () => {
  const dir = tempDir('idempotent')
  try {
    const seed = writeFamily(dir)
    const beforeMtime = new Map(jsonlFiles(dir).map((rel) => [rel, fs.statSync(path.join(libraryRoot(dir), rel)).mtimeMs]))
    const beforeRows = readRows(dir)
    await new Promise((resolve) => setTimeout(resolve, 60))
    writeStore(dir, seed, { layout: LAYOUT })
    for (const [rel, mtime] of beforeMtime) {
      assert.equal(fs.statSync(path.join(libraryRoot(dir), rel)).mtimeMs, mtime, `${rel} 内容没变却被重写`)
    }
    assert.deepEqual(readRows(dir), beforeRows)
    assert.equal(manifestOf(dir).layout, LAYOUT)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('5) 更新一行：只改所属族文件，其他族字节不动', () => {
  const dir = tempDir('update')
  try {
    const seed = seedStore()
    writeFamily(dir, seed)
    const pushFile = fileOf(dir, 'ty_dev', '推送')
    const verifyFile = fileOf(dir, 'ty_dev', '校验')
    const pushBytes = fs.readFileSync(pushFile)
    const next = { ...seed, experiences: seed.experiences.map((row) => (row.id === 'ex_verify' ? { ...row, intent: '跑测试-改' } : row)) }
    writeStore(dir, next, { layout: LAYOUT })
    assert.deepEqual(fs.readFileSync(pushFile), pushBytes, '未触及的推送族文件不应被重写')
    assert.match(fs.readFileSync(verifyFile, 'utf8'), /跑测试-改/)
    assert.equal(byId(readRows(dir)).get('ex_verify').intent, '跑测试-改')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('6) 空库：manifest 仍是 schema3/layout family，0 条可读，不留族文件', () => {
  const dir = tempDir('empty')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [] }, { layout: LAYOUT })
    const manifest = manifestOf(dir)
    assert.equal(manifest.schema, 3)
    assert.equal(manifest.layout, LAYOUT)
    assert.deepEqual(manifest.buckets, [])
    assert.deepEqual(jsonlFiles(dir), [])
    assert.deepEqual(readStore(dir).experiences, [])
    assert.deepEqual(Object.keys(readStore(dir)).sort(), ['clusters', 'experiences', 'types', 'version'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('7) 族键边界：空白无族→未分族、名字 trim 成文件、非法字符落安全文件名但 family 原值保留', () => {
  const dir = tempDir('family-key')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'ex_trim', typeId: 'ty_dev', family: '  推送  ', intent: '首尾空格', action: 'git push' },
        { id: 'ex_blank', typeId: 'ty_dev', family: '   ', intent: '全空白', action: '写文档' },
        { id: 'ex_slash', typeId: 'ty_dev', family: 'a/b', intent: '非法字符', action: '写文档' },
      ],
    }, { layout: LAYOUT })
    const files = new Set(jsonlFiles(dir))
    assert.ok(files.has(relOf('ty_dev', '推送')), '族名首尾空白应 trim 后成为文件名头部')
    assert.ok(files.has(relOf('ty_dev', '未分族')), '全空白族键应落未分族')
    assert.ok(files.has(relOf('ty_dev', 'a/b')), '非法路径字符应被替换成安全文件名')
    assert.deepEqual(files, new Set([relOf('ty_dev', '推送'), relOf('ty_dev', '未分族'), relOf('ty_dev', 'a/b')]))
    const rows = byId(readRows(dir))
    assert.equal(rows.get('ex_trim').family, '  推送  ')
    assert.equal(rows.get('ex_blank').family, '   ')
    assert.equal(rows.get('ex_slash').family, 'a/b')
    assert.equal(rows.size, 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('8) 多类型多族：每个文件行数 = bucket.count = _index 计数', () => {
  const dir = tempDir('multi')
  try {
    writeFamily(dir)
    const manifest = manifestOf(dir)
    const byType = new Map()
    for (const bucket of manifest.buckets) {
      const list = byType.get(bucket.typeId) || []
      list.push(bucket)
      byType.set(bucket.typeId, list)
    }
    assert.deepEqual([...byType.keys()].sort(), ['ty_dev', 'ty_office'])
    assert.equal(byType.get('ty_dev').length, 3)
    assert.equal(byType.get('ty_office').length, 1)
    for (const typeId of byType.keys()) {
      const index = JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), typeId, '_index.json'), 'utf8'))
      assert.equal(index.total, byType.get(typeId).reduce((sum, bucket) => sum + bucket.count, 0))
      assert.equal(index.families.length, byType.get(typeId).length)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 用例：manifest 自愈 */

test('9) manifest 丢失：readStore 自动从 library/ 重建，条数/id/字段/family 一条不丢', () => {
  const dir = tempDir('rebuild')
  try {
    writeFamily(dir)
    const before = readRows(dir)
    fs.rmSync(path.join(dir, 'manifest.json'))
    const after = readRows(dir)
    assert.equal(after.length, before.length)
    assert.deepEqual(idsOf(after), idsOf(before))
    const left = byId(before)
    for (const row of after) {
      assert.deepEqual(row, left.get(String(row.id)), `${row.id} 重建后字段不一致`)
    }
    const manifest = manifestOf(dir)
    assert.equal(manifest.layout, LAYOUT)
    const declared = new Set(manifest.buckets.map((bucket) => bucket.file))
    assert.deepEqual(declared, new Set(jsonlFiles(dir).map((rel) => `library/${rel}`)))
    assert.equal(manifest.buckets.reduce((sum, bucket) => sum + bucket.count, 0), after.length)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('10) manifest 解析失败：仍从 library/ 自愈出完整数据，并重写合法 manifest', () => {
  const dir = tempDir('broken-manifest')
  try {
    writeFamily(dir)
    const before = idsOf(readRows(dir))
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{ 这不是 JSON')
    const after = idsOf(readRows(dir))
    assert.deepEqual(after, before)
    const manifest = manifestOf(dir)
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(manifest.buckets.reduce((sum, bucket) => sum + bucket.count, 0), after.length)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('11) manifest 陈旧（族文件多了一行）：读路径发现字节不符并自愈计数', () => {
  const dir = tempDir('stale')
  try {
    writeFamily(dir)
    const file = fileOf(dir, 'ty_dev', '校验')
    const extra = { ...seedStore().experiences[1], id: 'ex_extra' }
    fs.appendFileSync(file, `${JSON.stringify(extra)}\n`)
    const rows = readRows(dir)
    assert.equal(rows.length, 5, '新增行应被读回')
    assert.ok(idsOf(rows).includes('ex_extra'))
    assert.equal(declaredCount(dir), 5, 'manifest 应自愈到实际条数')
    assert.equal(manifestOf(dir).layout, LAYOUT)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('12) manifest 丢失后 engram_record 仍写回族文件，不退回 buckets 布局', () => {
  const dir = tempDir('rebuild-record')
  try {
    writeFamily(dir)
    fs.rmSync(path.join(dir, 'manifest.json'))
    const record = toolOf(makeTools(dir), 'engram_record')
    const out = record.execute({ intent: '重建后新记一条推送', action: 'git push', context: ['DSH插件', '推送'] }, AGENT)
    assert.equal(out.action, 'added')
    assert.equal(manifestOf(dir).layout, LAYOUT)
    assert.ok(!fs.existsSync(path.join(dir, 'buckets')))
    const row = byId(readRows(dir)).get(out.id)
    assert.ok(row !== undefined, '新经验应可读回')
    assert.equal(row.family, '推送')
    assert.ok(jsonlFiles(dir).includes(relOf(String(row.typeId), '推送')))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ⚠️ D3：manifest 丢失自愈时没有用 library/<typeId>/_type.json 恢复分类名。
test('13) manifest 丢失重建后类型名不退化（_type.json 可恢复），否则后续 typeName 会重复建类', () => {
  const dir = tempDir('rebuild-types')
  try {
    writeFamily(dir)
    fs.rmSync(path.join(dir, 'manifest.json'))
    const store = readStore(dir)
    const dev = store.types.find((type) => type.id === 'ty_dev')
    const typeMeta = JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), 'ty_dev', '_type.json'), 'utf8'))
    assert.ok(dev !== undefined, 'ty_dev 应被恢复')
    assert.equal(dev.name, typeMeta.name, `重建后类型名退化：types=${JSON.stringify(store.types.map((type) => [type.id, type.name]))}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 用例：删除 / 整分类消失（D2） */

// ⚠️ D2：整类型/整库清空后，旧分类目录与族文件没被清理；readStore 的 shardsMismatch 自愈
// 把 library/ 下的旧文件重新读回，于是删掉的行复活。
test('14) writeStore 删除整类型最后一条：readStore 不得复活旧行', () => {
  const dir = tempDir('delete-type')
  try {
    const seed = seedStore()
    writeFamily(dir, seed)
    writeStore(dir, { version: 1, types: seed.types, experiences: [seed.experiences[0]] }, { layout: LAYOUT })
    const rows = readRows(dir)
    const manifest = manifestOf(dir)
    assert.deepEqual(idsOf(rows), ['ex_push'], `删除整类型后旧行被复活：rows=${JSON.stringify(idsOf(rows))}；library=${JSON.stringify(jsonlFiles(dir))}；buckets=${JSON.stringify(manifest.buckets.map((bucket) => [bucket.file, bucket.count]))}`)
    assert.deepEqual(jsonlFiles(dir), [relOf('ty_dev', '推送')])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ⚠️ D2：engram_type delete 把行改挂 ty_other 后，旧 ty_office 的族文件若仍在原处，重读时分类会复活。
test('15) engram_type delete 分类：被删分类不得复活、行不得多份', () => {
  const dir = tempDir('exp-type-delete')
  try {
    writeFamily(dir)
    const out = toolOf(makeTools(dir), 'engram_type').execute({ action: 'delete', name: '办公' }, AGENT)
    assert.equal(out.moved, 1)
    const store = readStore(dir)
    const office = store.types.find((type) => type.id === 'ty_office' || type.name === '办公')
    assert.equal(office, undefined, `删除分类后它又被读回来：types=${JSON.stringify(store.types.map((type) => [type.id, type.name]))}；library=${JSON.stringify(jsonlFiles(dir))}`)
    assert.equal(store.experiences.filter((row) => row.id === 'ex_office').length, 1, '同一 id 不应出现多份')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ⚠️ D2：engram_type merge 后旧分类目录的空壳（_type/_index）可能留下，但不得残留族文件、
// 也不得在 manifest/读回里复活旧分类；核心语义是「不多出旧桶、不多份行」。
test('16) engram_type merge 分类：被合并分类不得复活、旧族文件/旧桶不得残留', () => {
  const dir = tempDir('exp-type-merge')
  try {
    writeFamily(dir)
    const out = toolOf(makeTools(dir), 'engram_type').execute({ action: 'merge', names: ['开发', '办公'], newName: '统一' }, AGENT)
    const dirs = fs.readdirSync(libraryRoot(dir)).sort()
    const manifest = manifestOf(dir)
    const staleFamilyFiles = []
    for (const typeId of dirs) {
      if (typeId === String(out.targetId)) continue
      const names = fs.readdirSync(path.join(libraryRoot(dir), typeId)).filter((name) => name.endsWith('.jsonl'))
      staleFamilyFiles.push(...names.map((name) => `${typeId}/${name}`))
    }
    assert.deepEqual(staleFamilyFiles, [], `合并后旧分类目录仍残留族文件：${JSON.stringify(staleFamilyFiles)}；buckets=${JSON.stringify(manifest.buckets.map((bucket) => [bucket.file, bucket.count]))}`)
    assert.ok(manifest.buckets.every((bucket) => bucket.typeId === String(out.targetId)), `manifest 仍登记了旧分类桶：${JSON.stringify(manifest.buckets.map((bucket) => [bucket.typeId, bucket.file]))}`)
    assert.equal(manifest.buckets.length, new Set(manifest.buckets.map((bucket) => bucket.file)).size)
    const store = readStore(dir)
    assert.equal(store.types.some((type) => type.id === 'ty_dev' || type.id === 'ty_office' || type.name === '开发' || type.name === '办公'), false, `被合并分类又复活了：${JSON.stringify(store.types.map((type) => [type.id, type.name]))}`)
    assert.equal(store.experiences.length, 4)
    assert.equal(new Set(store.experiences.map((row) => String(row.id))).size, 4, '合并后行不得重复')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 用例：族名碰撞（D1） */

// ⚠️ D1：safeFamilyFileName 只做字符替换、不做唯一性消歧；两个不同族名落到同一文件，后写覆盖前写。
test('17) 不同族名不得因文件名规范化互相覆盖（a/b 与 a:b）', () => {
  const dir = tempDir('collide')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'ex_slash', typeId: 'ty_dev', family: 'a/b', intent: '斜杠族', action: '写' },
        { id: 'ex_colon', typeId: 'ty_dev', family: 'a:b', intent: '冒号族', action: '写' },
      ],
    }, { layout: LAYOUT })
    const rows = readRows(dir)
    assert.deepEqual(idsOf(rows), ['ex_colon', 'ex_slash'], `族名规范化撞车导致丢行：rows=${JSON.stringify(idsOf(rows))}；files=${JSON.stringify(jsonlFiles(dir))}；manifest=${JSON.stringify(manifestOf(dir).buckets.map((bucket) => [bucket.file, bucket.count]))}`)
    assert.equal(jsonlFiles(dir).length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ⚠️ D1（Windows）：NTFS 大小写不敏感，Push/push 两个族写同一文件，后写覆盖前写。
test('18) Windows 上仅大小写不同的族名不得互相覆盖（Push 与 push）', { skip: process.platform !== 'win32' ? '仅 Windows 文件系统大小写不敏感时复现' : false }, () => {
  const dir = tempDir('collide-case')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'ex_upper', typeId: 'ty_dev', family: 'Push', intent: '大写族', action: '写' },
        { id: 'ex_lower', typeId: 'ty_dev', family: 'push', intent: '小写族', action: '写' },
      ],
    }, { layout: LAYOUT })
    const rows = readRows(dir)
    assert.deepEqual(idsOf(rows), ['ex_lower', 'ex_upper'], `大小写族名撞车导致丢行：rows=${JSON.stringify(idsOf(rows))}；files=${JSON.stringify(jsonlFiles(dir))}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 用例：engram_record → 落族 → engram_recall */

test('19) engram_record 自动按动作标签推导族键：落 library/<typeId>/推送族文件并可读回', () => {
  const dir = tempDir('record-family')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: LAYOUT })
    const out = toolOf(makeTools(dir), 'engram_record').execute({ intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], typeName: '开发' }, AGENT)
    assert.equal(out.action, 'added')
    const row = byId(readRows(dir)).get(out.id)
    assert.ok(row !== undefined)
    assert.equal(row.family, '推送')
    assert.equal(manifestOf(dir).layout, LAYOUT)
    assert.ok(fs.existsSync(fileOf(dir, String(row.typeId), '推送')))
    const bucket = manifestOf(dir).buckets.find((item) => item.typeId === row.typeId && item.family === '推送')
    assert.ok(bucket !== undefined, 'manifest 应登记推送族桶')
    assert.equal(linesOf(path.join(dir, bucket.file)).length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('20) 同族追加到同一文件、跨类型分目录，且全程不生成 buckets/', () => {
  const dir = tempDir('record-append')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: LAYOUT })
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const first = record.execute({ intent: '推送第一版', action: 'git push', context: ['DSH插件', '推送'], typeName: '开发' }, AGENT)
    const second = record.execute({ intent: '推送第二版', action: 'git push', context: ['DSH插件', '推送'], typeName: '开发' }, AGENT)
    const other = record.execute({ intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'], typeName: '办公' }, AGENT)
    const store = readStore(dir)
    const typeDev = byId(store.experiences).get(first.id).typeId
    const typeOffice = byId(store.experiences).get(other.id).typeId
    assert.notEqual(typeDev, typeOffice, '两个分类应分开建目录')
    assert.equal(linesOf(fileOf(dir, typeDev, '推送')).length, 2)
    assert.equal(linesOf(fileOf(dir, typeOffice, '编写')).length, 1)
    assert.ok(idsOf(store.experiences).includes(second.id))
    assert.ok(!fs.existsSync(path.join(dir, 'buckets')))
    assert.equal(manifestOf(dir).layout, LAYOUT)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('21) 族键优先级：显式 family 压过动作标签；未显式时取第一个动作标签', () => {
  const dir = tempDir('record-priority')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: LAYOUT })
    const record = toolOf(makeTools(dir), 'engram_record')
    const explicit = record.execute({ intent: '显式族', action: 'git push', context: ['DSH插件', '校验'], family: '发布', typeName: '开发' }, AGENT)
    const derived = record.execute({ intent: '两个动作标签', action: 'git push', context: ['DSH插件', '推送', '校验'], typeName: '开发' }, AGENT)
    const rows = byId(readRows(dir))
    assert.equal(rows.get(explicit.id).family, '发布')
    assert.equal(rows.get(derived.id).family, '推送', '应取第一个动作面标签')
    const files = new Set(jsonlFiles(dir))
    assert.ok(files.has(relOf(String(rows.get(explicit.id).typeId), '发布')))
    assert.ok(files.has(relOf(String(rows.get(derived.id).typeId), '推送')))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('22) engram_record 局部写只动被触及族文件；分族布局跳过压缩（无 cold/、无 buckets/）', () => {
  const dir = tempDir('record-partial')
  try {
    const seed = seedStore()
    writeFamily(dir, seed)
    const pushFile = fileOf(dir, 'ty_dev', '推送')
    const pushMtime = fs.statSync(pushFile).mtimeMs
    const pushBytes = fs.readFileSync(pushFile)
    // 极小压缩阈值：若走旧压缩逻辑，会立刻产生 cold/ 或拆桶；分族布局应直接跳过。
    const record = toolOf(makeTools(dir, { compactShard: { maxBucketBytes: 1, hotMaxBytes: 1, nMax: 1, maxRounds: 8 } }), 'engram_record')
    const out = record.execute({ intent: '再跑一次测试', action: 'npm test', context: ['DSH插件', '校验'], typeName: '开发' }, AGENT)
    assert.equal(out.action, 'added')
    assert.equal(byId(readRows(dir)).get(out.id).typeId, 'ty_dev', '应复用已存在分类')
    assert.equal(fs.statSync(pushFile).mtimeMs, pushMtime, '未触及的族文件不应重写')
    assert.deepEqual(fs.readFileSync(pushFile), pushBytes)
    assert.equal(linesOf(fileOf(dir, 'ty_dev', '校验')).length, 2)
    assert.ok(!fs.existsSync(path.join(dir, 'cold')), '分族布局不应产生冷档')
    assert.ok(!fs.existsSync(path.join(dir, 'buckets')))
    assert.equal(manifestOf(dir).layout, LAYOUT)
    assert.equal(manifestOf(dir).buckets.length, 4, '登记 4 个族桶（推送/校验/未分族/编写）')
    assert.equal(readRows(dir).length, 5, '原有 4 条 + 新增 1 条')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('23) engram_recall：分别按两个族的意图召回，都能命中对应族文件里的经验', () => {
  const dir = tempDir('recall')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: LAYOUT })
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const recall = toolOf(tools, 'engram_recall')
    const push = record.execute({ intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], typeName: '开发' }, AGENT)
    const verify = record.execute({ intent: '跑测试校验契约', action: 'npm test', context: ['DSH插件', '校验'], typeName: '开发' }, AGENT)
    const recallIds = (intent) => {
      const out = recall.execute({ intent, limit: 5, all: true }, AGENT)
      return new Set((out.candidates || []).flatMap((candidate) => (candidate.evidence || []).map((item) => item.id)))
    }
    assert.ok(recallIds('推送发布安装').has(push.id), '推送族经验未被召回')
    assert.ok(recallIds('跑测试校验契约').has(verify.id), '校验族经验未被召回')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('24) manifest 丢失后 engram_recall 仍能召回（读路径自愈 + 族文件遍历）', () => {
  const dir = tempDir('recall-rebuild')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: LAYOUT })
    const tools = makeTools(dir)
    const out = toolOf(tools, 'engram_record').execute({ intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], typeName: '开发' }, AGENT)
    fs.rmSync(path.join(dir, 'manifest.json'))
    const hit = toolOf(tools, 'engram_recall').execute({ intent: '推送发布安装', limit: 5, all: true }, AGENT)
    const found = (hit.candidates || []).flatMap((candidate) => (candidate.evidence || []).map((item) => item.id))
    assert.ok(found.includes(out.id), 'manifest 丢失后召回不应丢经验')
    assert.equal(manifestOf(dir).layout, LAYOUT)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 用例：迁移工具 */

test('25) 迁移 --dry-run：退出 0、输出族分布，磁盘文件集合与字节完全不变（不建 library/）', () => {
  const base = tempDir('migrate-dry')
  const src = path.join(base, 'src')
  const copy = path.join(base, 'copy')
  try {
    fs.mkdirSync(src)
    writeStore(src, migrateSeed())
    fs.cpSync(src, copy, { recursive: true })
    const before = snapshotDir(copy)
    const result = runMigrate(copy, ['--dry-run'])
    assert.equal(result.status, 0, `dry-run 非零退出：${result.stderr}`)
    assert.match(result.stdout, /dry-run：只统计，不写盘/)
    assert.match(result.stdout, /经验 5 条/)
    assert.match(result.stdout, /族分布/)
    assert.deepEqual(snapshotDir(copy), before, 'dry-run 改动了磁盘')
    assert.ok(!fs.existsSync(path.join(copy, 'library')), 'dry-run 不应创建 library/')
    assert.equal(fs.existsSync(path.join(copy, 'buckets')), true)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('26) 真实迁移（临时副本）：layout family/schema3 落位，新旧 readStore 除 family 外 0 差异', () => {
  const base = tempDir('migrate-real')
  const src = path.join(base, 'src')
  const copy = path.join(base, 'copy')
  try {
    fs.mkdirSync(src)
    writeStore(src, migrateSeed())
    fs.cpSync(src, copy, { recursive: true })
    const before = readStore(copy)
    const result = runMigrate(copy)
    assert.equal(result.status, 0, `迁移非零退出：${result.stderr}\n${result.stdout}`)
    assert.match(result.stdout, /一致性校验通过（0 差异）/)
    assert.match(result.stdout, /"problemsCount": 0/)
    const manifest = manifestOf(copy)
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(manifest.schema, 3)
    assert.deepEqual(new Set(jsonlFiles(copy)), new Set([
      relOf('ty_dev', '发布'), relOf('ty_dev', '推送'), relOf('ty_dev', '校验'), relOf('ty_dev', '未分族'), relOf('ty_office', '编写'),
    ]))
    assert.equal(manifest.buckets.length, 5)
    assert.ok(manifest.buckets.every((bucket) => typeof bucket.family === 'string' && bucket.family !== ''))
    // 计划 §14.9：旧 buckets/ 保留一个版本周期（回滚用），读路径只认 manifest。
    assert.equal(fs.existsSync(path.join(copy, 'buckets')), true)
    const after = readStore(copy)
    assert.deepEqual(idsOf(after.experiences), idsOf(before.experiences))
    const left = byId(before.experiences)
    for (const row of after.experiences) {
      assert.deepEqual(stripFamily(row), stripFamily(left.get(String(row.id))), `${row.id} 迁移后除 family 外字段不一致`)
    }
    const families = new Map(after.experiences.map((row) => [row.id, row.family]))
    assert.equal(families.get('ex_a'), '推送')
    assert.equal(families.get('ex_b'), '校验')
    assert.equal(families.get('ex_c'), undefined, '无动作标签应留空（落未分族）')
    assert.equal(families.get('ex_d'), '编写')
    assert.equal(families.get('ex_e'), '发布', '显式 family 应优先于动作标签')
    assert.equal(manifest.buckets.filter((bucket) => bucket.family === UNFILED).reduce((sum, bucket) => sum + bucket.count, 0), 1)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('27) 二次迁移幂等：再跑一次不改族文件字节，读回结果一致', () => {
  const base = tempDir('migrate-again')
  const dir = path.join(base, 'exp')
  try {
    fs.mkdirSync(dir)
    writeStore(dir, migrateSeed())
    assert.equal(runMigrate(dir).status, 0)
    const hashes = new Map(jsonlFiles(dir).map((rel) => [rel, crypto.createHash('sha256').update(fs.readFileSync(path.join(libraryRoot(dir), rel))).digest('hex')]))
    const first = readStore(dir)
    const second = runMigrate(dir)
    assert.equal(second.status, 0, `二次迁移非零退出：${second.stderr}\n${second.stdout}`)
    assert.match(second.stdout, /一致性校验通过（0 差异）/)
    for (const [rel, hash] of hashes) {
      assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(libraryRoot(dir), rel))).digest('hex'), hash, `${rel} 在幂等迁移中被改写`)
    }
    const after = readStore(dir)
    assert.deepEqual(idsOf(after.experiences), idsOf(first.experiences))
    for (const row of after.experiences) {
      assert.deepEqual(row, byId(first.experiences).get(String(row.id)))
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('28) 空库迁移：退出 0，layout family / schema3 / 0 条，分类名不丢', () => {
  const base = tempDir('migrate-empty')
  const dir = path.join(base, 'exp')
  try {
    fs.mkdirSync(dir)
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [] })
    const result = runMigrate(dir)
    assert.equal(result.status, 0, `空库迁移非零退出：${result.stderr}\n${result.stdout}`)
    assert.match(result.stdout, /经验 0 条/)
    const manifest = manifestOf(dir)
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(manifest.schema, 3)
    assert.deepEqual(manifest.buckets, [])
    assert.ok(manifest.types.some((type) => type.name === '开发'))
    assert.deepEqual(readStore(dir).experiences, [])
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('29) 迁移 CLI 错误契约：目标目录没有 manifest.json 时退出码 2 且不建任何文件', () => {
  const base = tempDir('migrate-missing')
  const dir = path.join(base, 'not-a-store')
  try {
    fs.mkdirSync(dir)
    const result = runMigrate(dir)
    assert.equal(result.status, 2)
    assert.match(result.stderr, /不是经验库目录（缺 manifest\.json）/)
    assert.deepEqual(fs.readdirSync(dir), [])
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

// ⚠️ D4：从 library/ 重建走 buildManifest 时没带 schema: FAMILY_SCHEMA，
// layout 仍是 family，但 schema 退回旧分片布局默认值 2。
test('30) manifest 丢失自愈后仍应写 schema 3（layout family 的版本标记不得被降级）', () => {
  const dir = tempDir('rebuild-schema')
  try {
    writeFamily(dir)
    fs.rmSync(path.join(dir, 'manifest.json'))
    readRows(dir)
    const manifest = manifestOf(dir)
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(manifest.schema, 3, `manifest 丢失自愈后 schema 退化：${JSON.stringify({ schema: manifest.schema, layout: manifest.layout, buckets: manifest.buckets.length })}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

