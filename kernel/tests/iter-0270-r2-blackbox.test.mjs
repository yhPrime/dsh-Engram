/**
 * 0.27.0 P0 分族存储 · 第 2 轮黑盒测试（R2）
 * （独立测试，不改 kernel / ui / client 源码；不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp，
 *   所有数据目录都在 os.tmpdir()，结束时删除。）
 *
 * 本轮只看**公开入口**：
 *  - 写：store.js 的 writeStore(dataDir, store, { layout: 'family' })（旧布局对照用默认 writeStore）；
 *  - 读：store.js 的 readStore(dataDir)（返回值即宿主看到的 store 形状）；
 *  - 工具：engine.js 的 createTools(...) → engram_record / engram_recall / engram_feedback / engram_type；
 *  - 迁移：tools/migrate-family-layout.mjs 的 CLI（--data-dir / --dry-run），只在 os.tmpdir() 副本上跑。
 * 不 import familyOf / writeFamilyShards / familyRelPath 等内部实现；族文件路径一律从
 * manifest.buckets 或 library/ 目录扫描得到，避免用实现细节「自证」。
 *
 * 覆盖：
 *  1) writeStore(family) → readStore 深比较（与旧分片布局逐字段一致）；
 *  2) 追加 / 更新 / 删除一行 / 删除整类型后的读回（不丢、不复活）；
 *  3) engram_record 落族 → engram_recall 命中；
 *  4) engram_feedback 写回（行数/id 不变、目标行 G 与账本更新、已删经验反馈不得复活）；
 *  5) engram_type delete / merge（行改挂、旧分类不复活、无重复行）；
 *  6) manifest 丢失 / 损坏 / 缺失 _index 后的重建（条数/类型名/族名/schema3）；
 *  7) 重建后继续 engram_record（旧行不丢、新行落族、不退回 buckets 布局）；
 *  8) 迁移工具 dry-run 不写盘、真迁移 0 差异（临时副本）、二次迁移幂等、
 *     已分族库 dry-run 安全、缺 manifest 退出码 2、空库迁移；
 *  9) 迁移后继续 engram_record（旧 buckets 不复活）。
 *
 * Run: node --test kernel/tests/iter-0270-r2-blackbox.test.mjs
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

/* ---------------------------------------------------------------- 夹具 */

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const LAYOUT = 'family'
const AGENT = { agent: { id: 'blackbox-0270-r2' } }

/** 两个类型、三个族 + 一条未分族的基础夹具。 */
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

/** 迁移专用夹具：动作标签推导族 / 显式 family 优先 / 无动作标签落未分族。 */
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

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r2-${label}-`))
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

/** 按 id 对齐后逐字段深比较（重建后读顺序会变，不能直接比数组顺序）。 */
function assertRowsDeep(actual, expected, label = '') {
  const left = byId(expected)
  const right = byId(actual)
  assert.deepEqual([...right.keys()].sort(), [...left.keys()].sort(), `${label} id 集合不一致`)
  for (const [id, row] of right) {
    assert.deepEqual(row, left.get(id), `${label} ${id} 字段不一致`)
  }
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
    let names = []
    try { names = fs.readdirSync(path.join(root, typeId)) } catch { names = [] }
    for (const name of names) {
      if (name.endsWith('.jsonl')) out.push(`${typeId}/${name}`)
    }
  }
  return out.sort()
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

/** 从 manifest 找 (typeId, family) 对应的 bucket；找不到直接断言失败。 */
function bucketOf(dir, typeId, family) {
  const bucket = (manifestOf(dir).buckets || []).find((item) => item.typeId === typeId && item.family === family)
  assert.ok(bucket !== undefined, `manifest 没有 ${typeId}/${family} 的族桶：${JSON.stringify(manifestOf(dir).buckets.map((item) => [item.typeId, item.family]))}`)
  return bucket
}

/** bucket 指向的族文件绝对路径。 */
function fileOfBucket(dir, bucket) {
  return path.join(dir, bucket.file)
}

/** 某个分类目录下的 _index.json。 */
function indexOf(dir, typeId) {
  return JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), typeId, '_index.json'), 'utf8'))
}

/** 递归快照：相对路径 → sha256（dry-run/幂等不写盘用）。 */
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
    return {
      status: error.status === undefined ? 1 : error.status,
      stdout: String(error.stdout || ''),
      stderr: String(error.stderr || ''),
    }
  }
}

/** 迁移前的旧布局临时副本：src 一份、copy 一份（测试只动 copy）。 */
function legacyCopy(label, seed = migrateSeed()) {
  const base = tempDir(label)
  const src = path.join(base, 'src')
  const copy = path.join(base, 'copy')
  fs.mkdirSync(src)
  writeStore(src, seed)
  fs.cpSync(src, copy, { recursive: true })
  return { base, src, copy }
}

/* ---------------------------------------------------------------- 用例：writeStore(family) → readStore 深比较 */

test('1) 分族写 → 读：readStore 与旧分片布局逐字段完全一致（整棵 store 深比较）', () => {
  const root = tempDir('deep')
  const legacyDir = path.join(root, 'legacy')
  const familyDir = path.join(root, 'family')
  try {
    fs.mkdirSync(legacyDir)
    fs.mkdirSync(familyDir)
    const seed = seedStore()
    writeStore(legacyDir, seed)
    writeStore(familyDir, seed, { layout: LAYOUT })
    const legacy = readStore(legacyDir)
    const family = readStore(familyDir)
    assert.deepEqual(family, legacy, '分族布局读回与旧布局不一致')
    assert.equal(family.experiences.length, 4)
    assert.equal(byId(family.experiences).get('ex_push').family, '推送', 'family 字段应原样读回')
    assert.equal(byId(family.experiences).get('ex_unfiled').family, undefined, '未写 family 的行不应被读成别的值')
    // 布局：分类=目录、族=文件、经验=行；manifest 登记与实际文件一一对应。
    const familyManifest = manifestOf(familyDir)
    assert.equal(familyManifest.buckets.length, 4)
    assert.deepEqual(
      new Set(familyManifest.buckets.map((bucket) => bucket.file.replace(/^library\//, ''))),
      new Set(jsonlFiles(familyDir)),
      'manifest 登记的族文件与磁盘不一致',
    )
    for (const bucket of familyManifest.buckets) {
      assert.equal(linesOf(fileOfBucket(familyDir, bucket)).length, 1, `${bucket.file} 应恰好一行一条经验`)
    }
    assert.equal(fs.existsSync(path.join(familyDir, 'buckets')), false, '分族布局不应再生成旧 buckets/')
    assert.equal(indexOf(familyDir, 'ty_dev').total, 3)
    assert.equal(indexOf(familyDir, 'ty_dev').unfiled, 1)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(libraryRoot(familyDir), 'ty_dev', '_type.json'), 'utf8')), { typeId: 'ty_dev', name: '开发' })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('2) 同内容重写：族文件字节与 mtime 不变，readStore 深比较一致', async () => {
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
    assertRowsDeep(readRows(dir), beforeRows)
    assert.equal(manifestOf(dir).layout, LAYOUT)
    assert.equal(manifestOf(dir).schema, 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('3) 更新一条：只重写所属族文件，其他族字节不动，读回为更新值', () => {
  const dir = tempDir('update')
  try {
    const seed = writeFamily(dir)
    const beforeFiles = new Map(jsonlFiles(dir).map((rel) => [rel, fs.readFileSync(path.join(libraryRoot(dir), rel))]))
    const verifyRel = bucketOf(dir, 'ty_dev', '校验').file.replace(/^library\//, '')
    const next = {
      ...seed,
      experiences: seed.experiences.map((row) => (row.id === 'ex_verify' ? { ...row, intent: '跑测试-改' } : row)),
    }
    writeStore(dir, next, { layout: LAYOUT })
    for (const [rel, bytes] of beforeFiles) {
      if (rel === verifyRel) {
        assert.notDeepEqual(fs.readFileSync(path.join(libraryRoot(dir), rel)), bytes, `${rel} 应被更新`)
      } else {
        assert.deepEqual(fs.readFileSync(path.join(libraryRoot(dir), rel)), bytes, `${rel} 未触及却被重写`)
      }
    }
    const rows = byId(readRows(dir))
    assert.equal(rows.get('ex_verify').intent, '跑测试-改')
    assert.equal(rows.size, 4)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('4) 删除一行：族文件/manifest/_index 同步清理，读回不复活', () => {
  const dir = tempDir('delete-row')
  try {
    const seed = writeFamily(dir)
    const verifyFile = fileOfBucket(dir, bucketOf(dir, 'ty_dev', '校验'))
    writeStore(dir, {
      version: 1,
      types: seed.types,
      experiences: seed.experiences.filter((row) => row.id !== 'ex_verify'),
    }, { layout: LAYOUT })
    const rows = readRows(dir)
    assert.deepEqual(idsOf(rows), ['ex_office', 'ex_push', 'ex_unfiled'], '删除后读回复活了旧行')
    assert.equal(fs.existsSync(verifyFile), false, '删除后旧族文件应被清理')
    assert.equal(manifestOf(dir).buckets.some((item) => item.family === '校验'), false, 'manifest 不应再登记已删除族')
    assert.equal(declaredCount(dir), 3)
    assert.equal(indexOf(dir, 'ty_dev').total, 2)
    assert.deepEqual(indexOf(dir, 'ty_dev').families.map((item) => item.family).sort(), ['推送', '未分族'].sort())
    // 再删 manifest 强制从 library/ 重建：已删除的行不得从残留文件复活。
    fs.rmSync(path.join(dir, 'manifest.json'))
    assert.deepEqual(idsOf(readRows(dir)), ['ex_office', 'ex_push', 'ex_unfiled'], '重建后已删除的行复活了')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('5) 删除整个类型的最后一条：旧类型目录/族文件清理，读回无旧行/旧类型', () => {
  const dir = tempDir('delete-type')
  try {
    const seed = writeFamily(dir)
    writeStore(dir, {
      version: 1,
      types: seed.types.filter((type) => type.id !== 'ty_office'),
      experiences: seed.experiences.filter((row) => row.typeId !== 'ty_office'),
    }, { layout: LAYOUT })
    const store = readStore(dir)
    assert.deepEqual(idsOf(store.experiences), ['ex_push', 'ex_unfiled', 'ex_verify'], '删除整类型后旧行被复活')
    assert.equal(store.types.some((type) => type.id === 'ty_office' || type.name === '办公'), false, '已删除类型又被读回')
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), 'ty_office')), false, '旧类型目录应被清理')
    assert.equal(manifestOf(dir).buckets.some((item) => item.typeId === 'ty_office'), false)
    assert.equal(declaredCount(dir), 3)
    // 再删 manifest 强制从 library/ 重建：整类型删除不得被残留目录复活。
    fs.rmSync(path.join(dir, 'manifest.json'))
    const rebuilt = readStore(dir)
    assert.deepEqual(idsOf(rebuilt.experiences), ['ex_push', 'ex_unfiled', 'ex_verify'], '重建后整类型删除的行复活了')
    assert.equal(rebuilt.types.some((type) => type.id === 'ty_office' || type.name === '办公'), false, '重建后被删类型复活了')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('6) 族名边界：首尾空白 / 路径字符 / Unicode / 无族键都不丢，family 原值读回', () => {
  const root = tempDir('family-key')
  const legacyDir = path.join(root, 'legacy')
  const familyDir = path.join(root, 'family')
  try {
    fs.mkdirSync(legacyDir)
    fs.mkdirSync(familyDir)
    const special = {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'ex_trim', typeId: 'ty_dev', family: '  推送  ', intent: '首尾空格', action: 'git push' },
        { id: 'ex_slash', typeId: 'ty_dev', family: 'a/b', intent: '路径字符', action: '写文档' },
        { id: 'ex_uni', typeId: 'ty_dev', family: '发布✓', intent: 'Unicode 族名', action: '写文档' },
        { id: 'ex_none', typeId: 'ty_dev', intent: '无族键', action: '写文档' },
      ],
    }
    writeStore(legacyDir, special)
    writeStore(familyDir, special, { layout: LAYOUT })
    const familyRows = readStore(familyDir).experiences
    assertRowsDeep(familyRows, readStore(legacyDir).experiences)
    const rows = byId(familyRows)
    assert.equal(rows.get('ex_trim').family, '  推送  ', '行上的 family 原值应保留')
    assert.equal(rows.get('ex_slash').family, 'a/b')
    assert.equal(rows.get('ex_uni').family, '发布✓')
    assert.equal(rows.get('ex_none').family, undefined)
    assert.equal(rows.size, 4)
    assert.equal(jsonlFiles(familyDir).length, 4, '四个族键（含未分族）应各落一个文件')
    const families = new Set(manifestOf(familyDir).buckets.map((item) => item.family))
    assert.deepEqual(families, new Set(['推送', 'a/b', '发布✓', '未分族']))
    for (const bucket of manifestOf(familyDir).buckets) {
      assert.equal(linesOf(fileOfBucket(familyDir, bucket)).length, Number(bucket.count))
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 用例：engram_record / engram_recall */

test('7) engram_record 全流程：落 library/<typeId>/<族文件>、manifest 登记、读回深比较', () => {
  const dir = tempDir('record')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: LAYOUT })
    const tools = makeTools(dir)
    const record = toolOf(tools, 'engram_record')
    const push1 = record.execute({ intent: '推送发布安装一条龙', action: 'git push origin main', context: ['DSH插件', '推送'], typeName: '开发' }, AGENT)
    const push2 = record.execute({ intent: '推送回滚', action: 'git push --force', context: ['DSH插件', '推送'], typeName: '开发' }, AGENT)
    const office = record.execute({ intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'], typeName: '办公' }, AGENT)
    assert.equal(push1.action, 'added')
    assert.equal(push2.action, 'added')
    assert.equal(office.action, 'added')
    const store = readStore(dir)
    assert.equal(store.experiences.length, 3)
    assert.deepEqual(idsOf(store.experiences), [push1.id, push2.id, office.id].sort())
    const rows = byId(store.experiences)
    const dev = store.types.find((type) => type.name === '开发')
    const officeType = store.types.find((type) => type.name === '办公')
    assert.ok(dev !== undefined && officeType !== undefined, '新类型应被创建')
    assert.equal(rows.get(push1.id).family, '推送')
    assert.equal(rows.get(push2.id).family, '推送')
    assert.equal(rows.get(office.id).family, '编写')
    assert.equal(String(rows.get(push1.id).typeId), String(dev.id))
    assert.equal(String(rows.get(office.id).typeId), String(officeType.id))
    // 族文件：两个推送同族同文件 2 行，编写 1 行。
    assert.equal(linesOf(fileOfBucket(dir, bucketOf(dir, String(dev.id), '推送'))).length, 2)
    assert.equal(linesOf(fileOfBucket(dir, bucketOf(dir, String(officeType.id), '编写'))).length, 1)
    assert.equal(declaredCount(dir), 3)
    assert.equal(indexOf(dir, String(dev.id)).total, 2)
    assert.equal(indexOf(dir, String(dev.id)).families.length, 1)
    assert.equal(indexOf(dir, String(officeType.id)).total, 1)
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), false)
    assert.equal(manifestOf(dir).layout, LAYOUT)
    assert.equal(manifestOf(dir).schema, 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('8) engram_recall：分族布局下按意图分别命中对应族文件里的经验', () => {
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
    // 召回后读回仍只有两条，不因检索产生副本。
    assert.equal(readRows(dir).length, 2)
    assert.equal(new Set(idsOf(readRows(dir))).size, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 用例：engram_feedback */

test('9) engram_feedback 写回：行数/id 不变、目标行 G 与账本更新、其他行与 family 不动', () => {
  const dir = tempDir('feedback')
  try {
    writeFamily(dir)
    const before = readRows(dir)
    const tools = makeTools(dir)
    const out = toolOf(tools, 'engram_feedback').execute({ id: 'ex_push', result: 'helped', note: 'R2 黑盒' }, AGENT)
    assert.equal(out.action, 'feedback')
    assert.equal(out.id, 'ex_push')
    assert.notEqual(out.G_before, out.G_after, 'helped 应改变 G')
    const after = readRows(dir)
    assert.equal(after.length, before.length, '反馈不应增删行')
    assert.equal(new Set(idsOf(after)).size, 4, '反馈不应产生重复 id')
    assert.deepEqual(idsOf(after), idsOf(before))
    const rows = byId(after)
    const previous = byId(before)
    assert.equal(rows.get('ex_push').family, '推送', '反馈写回后 family 丢失')
    assert.equal(rows.get('ex_push').G, out.G_after)
    assert.equal(rows.get('ex_push').feedback.helped, 1)
    assert.equal(rows.get('ex_push').feedback.lastResult, 'helped')
    for (const id of ['ex_verify', 'ex_unfiled', 'ex_office']) {
      assert.deepEqual(rows.get(id), previous.get(id), `${id} 不应被反馈改动`)
    }
    assert.equal(manifestOf(dir).layout, LAYOUT)
    assert.equal(manifestOf(dir).schema, 3)
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), false)
    assert.equal(jsonlFiles(dir).length, 4, '反馈后仍应是四个族文件，不应拆出新族')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('10) engram_feedback 对已删除经验：报错且不复活、不新增行', () => {
  const dir = tempDir('feedback-deleted')
  try {
    const seed = writeFamily(dir)
    writeStore(dir, {
      version: 1,
      types: seed.types,
      experiences: seed.experiences.filter((row) => row.id !== 'ex_verify'),
    }, { layout: LAYOUT })
    const feedback = toolOf(makeTools(dir), 'engram_feedback')
    assert.throws(
      () => feedback.execute({ id: 'ex_verify', result: 'hurt' }, AGENT),
      /没有这条经验/,
      '对已删除经验反馈不应静默成功',
    )
    const rows = readRows(dir)
    assert.deepEqual(idsOf(rows), ['ex_office', 'ex_push', 'ex_unfiled'], '反馈把已删除经验复活了')
    assert.equal(declaredCount(dir), 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 用例：engram_type delete / merge */

test('11) engram_type delete：经验改挂未分类、旧分类不复活、总条数不变', () => {
  const dir = tempDir('type-delete')
  try {
    writeFamily(dir)
    const out = toolOf(makeTools(dir), 'engram_type').execute({ action: 'delete', name: '办公' }, AGENT)
    assert.equal(out.action, 'delete')
    assert.equal(out.moved, 1)
    const store = readStore(dir)
    assert.equal(store.types.some((type) => type.id === 'ty_office' || type.name === '办公'), false, '被删分类又复活了')
    assert.equal(store.experiences.length, 4)
    assert.equal(new Set(idsOf(store.experiences)).size, 4, '删除分类后行不应重复')
    const office = byId(store.experiences).get('ex_office')
    const system = store.types.find((type) => type.name === '未分类')
    assert.ok(system !== undefined)
    assert.equal(String(office.typeId), String(system.id), '经验应改挂未分类')
    assert.equal(office.typeName, '未分类')
    assert.equal(office.family, '编写', '改挂后 family 不应丢失')
    assert.equal(fs.existsSync(path.join(libraryRoot(dir), 'ty_office')), false, '旧分类目录应被清理')
    assert.deepEqual(fs.readdirSync(libraryRoot(dir)).sort(), ['ty_dev', 'ty_other'].sort(), 'library/ 下不应残留旧分类目录')
    assert.equal(manifestOf(dir).buckets.some((item) => item.typeId === 'ty_office'), false, 'manifest 仍登记旧分类桶')
    const bucket = bucketOf(dir, String(system.id), '编写')
    assert.equal(linesOf(fileOfBucket(dir, bucket)).length, 1)
    assert.equal(declaredCount(dir), 4)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('12) engram_type merge：全部改挂目标分类、族名保留、旧目录不残留、无重复行', () => {
  const dir = tempDir('type-merge')
  try {
    writeFamily(dir)
    const out = toolOf(makeTools(dir), 'engram_type').execute({ action: 'merge', names: ['开发', '办公'], newName: '统一' }, AGENT)
    assert.equal(out.action, 'merge')
    assert.equal(out.moved, 4)
    assert.equal(out.removed, 2)
    const store = readStore(dir)
    assert.equal(store.experiences.length, 4)
    assert.equal(new Set(idsOf(store.experiences)).size, 4, '合并后行重复')
    for (const row of store.experiences) assert.equal(String(row.typeId), String(out.targetId), '合并后还有行挂在旧分类')
    const families = new Map(store.experiences.map((row) => [row.id, row.family]))
    assert.equal(families.get('ex_push'), '推送')
    assert.equal(families.get('ex_verify'), '校验')
    assert.equal(families.get('ex_unfiled'), undefined)
    assert.equal(families.get('ex_office'), '编写')
    assert.equal(store.types.some((type) => type.name === '开发' || type.name === '办公'), false, '被合并分类又复活了')
    const target = store.types.find((type) => type.id === String(out.targetId))
    assert.ok(target !== undefined)
    assert.equal(target.name, '统一')
    // 旧分类目录不得残留族文件。
    assert.deepEqual(fs.readdirSync(libraryRoot(dir)).sort(), [String(out.targetId)].sort(), '合并后 library/ 只剩目标分类目录')
    for (const typeId of fs.readdirSync(libraryRoot(dir))) {
      if (typeId === String(out.targetId)) continue
      const stale = fs.readdirSync(path.join(libraryRoot(dir), typeId)).filter((name) => name.endsWith('.jsonl'))
      assert.deepEqual(stale, [], `合并后旧分类目录仍残留族文件：${typeId}/${stale.join(',')}`)
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(libraryRoot(dir), String(out.targetId), '_type.json'), 'utf8')), { typeId: String(out.targetId), name: '统一' })
    const manifest = manifestOf(dir)
    assert.ok(manifest.buckets.every((bucket) => bucket.typeId === String(out.targetId)), 'manifest 仍登记旧分类桶')
    assert.equal(declaredCount(dir), 4)
    assert.equal(bucketOf(dir, String(out.targetId), '推送').count, 1)
    assert.equal(bucketOf(dir, String(out.targetId), '编写').count, 1)
    // 再删 manifest 强制从 library/ 重建：被合并的类型/行不得复活。
    fs.rmSync(path.join(dir, 'manifest.json'))
    const rebuilt = readStore(dir)
    assert.equal(rebuilt.experiences.length, 4)
    assert.equal(new Set(idsOf(rebuilt.experiences)).size, 4, '重建后合并出现重复行')
    assert.ok(rebuilt.experiences.every((row) => String(row.typeId) === String(out.targetId)), '重建后旧分类又复活了')
    assert.equal(rebuilt.types.some((type) => type.name === '开发' || type.name === '办公'), false, '重建后被合并分类复活了')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 用例：manifest 丢失/损坏重建 */

test('13) manifest 丢失重建：条数/id/字段/族名/类型名/schema3 全部恢复', () => {
  const dir = tempDir('rebuild')
  try {
    writeFamily(dir)
    const before = readRows(dir)
    const beforeManifest = manifestOf(dir)
    const expectedFamilies = new Map()
    for (const bucket of beforeManifest.buckets) {
      const set = expectedFamilies.get(bucket.typeId) || new Set()
      set.add(bucket.family)
      expectedFamilies.set(bucket.typeId, set)
    }
    fs.rmSync(path.join(dir, 'manifest.json'))
    const after = readStore(dir)
    assert.equal(after.experiences.length, 4, '重建后条数不一致')
    assertRowsDeep(after.experiences, before, '重建后')
    assert.equal(after.types.find((type) => type.id === 'ty_dev').name, '开发', '重建后类型名退化')
    assert.equal(after.types.find((type) => type.id === 'ty_office').name, '办公', '重建后类型名退化')
    const manifest = manifestOf(dir)
    assert.equal(manifest.schema, 3, '重建后 schema 未写 3')
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(declaredCount(dir), 4)
    assert.deepEqual(
      new Set(manifest.buckets.map((bucket) => bucket.file.replace(/^library\//, ''))),
      new Set(jsonlFiles(dir)),
      '重建出的 bucket 文件清单与磁盘不一致',
    )
    for (const [typeId, families] of expectedFamilies) {
      assert.deepEqual(new Set(manifest.buckets.filter((bucket) => bucket.typeId === typeId).map((bucket) => bucket.family)), families, `${typeId} 的族名未恢复`)
    }
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('14) manifest 丢失且 _index.json 缺失：族名从文件名兜底恢复，条数不丢', () => {
  const dir = tempDir('rebuild-no-index')
  try {
    writeFamily(dir)
    const before = readRows(dir)
    fs.rmSync(path.join(dir, 'manifest.json'))
    fs.rmSync(path.join(libraryRoot(dir), 'ty_dev', '_index.json'))
    const after = readStore(dir)
    assert.equal(after.experiences.length, 4)
    assertRowsDeep(after.experiences, before)
    const manifest = manifestOf(dir)
    assert.equal(manifest.schema, 3)
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(declaredCount(dir), 4)
    assert.deepEqual(
      new Set(manifest.buckets.filter((bucket) => bucket.typeId === 'ty_dev').map((bucket) => bucket.family)),
      new Set(['推送', '校验', '未分族']),
      '_index 缺失时族名应能按文件名兜底恢复',
    )
    assert.deepEqual(
      new Set(manifest.buckets.filter((bucket) => bucket.typeId === 'ty_office').map((bucket) => bucket.family)),
      new Set(['编写']),
    )
    assert.equal(after.types.find((type) => type.id === 'ty_dev').name, '开发', '类型名应从 _type.json 恢复')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('15) manifest 损坏（非法 JSON）重建：数据完整、schema3、类型名恢复、不生成 buckets/', () => {
  const dir = tempDir('broken-manifest')
  try {
    writeFamily(dir)
    const before = readRows(dir)
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{ 这不是 JSON')
    const after = readStore(dir)
    assert.equal(after.experiences.length, 4)
    assertRowsDeep(after.experiences, before)
    const manifest = manifestOf(dir)
    assert.equal(manifest.schema, 3)
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(declaredCount(dir), 4)
    assert.equal(after.types.find((type) => type.id === 'ty_office').name, '办公')
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('16) manifest 丢失重建后 engram_record：旧数据不丢、新行落族、不退回 buckets 布局', () => {
  const dir = tempDir('rebuild-record')
  try {
    writeFamily(dir)
    const before = readRows(dir)
    fs.rmSync(path.join(dir, 'manifest.json'))
    const record = toolOf(makeTools(dir), 'engram_record')
    const out = record.execute({ intent: '重建后新记一条推送', action: 'git push', context: ['DSH插件', '推送'], typeName: '开发' }, AGENT)
    assert.equal(out.action, 'added')
    const after = readRows(dir)
    assert.equal(after.length, 5, '重建后追加不应丢旧行')
    assertRowsDeep(after.filter((row) => row.id !== out.id), before, '重建后追加')
    const row = byId(after).get(out.id)
    assert.ok(row !== undefined, '新经验应可读回')
    assert.equal(row.family, '推送')
    const dev = readStore(dir).types.find((type) => type.name === '开发')
    assert.equal(String(row.typeId), String(dev.id), '应复用重建出来的旧分类而不是新建')
    const bucket = bucketOf(dir, String(row.typeId), '推送')
    assert.equal(bucket.count, 2)
    assert.equal(linesOf(fileOfBucket(dir, bucket)).length, 2)
    assert.equal(manifestOf(dir).schema, 3)
    assert.equal(manifestOf(dir).layout, LAYOUT)
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), false, '重建后追加不应退回 buckets 布局')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ---------------------------------------------------------------- 用例：迁移工具（临时副本） */

test('17) 迁移 --dry-run：退出 0、输出族分布、磁盘文件集合与字节完全不变', () => {
  const { base, copy } = legacyCopy('migrate-dry')
  try {
    const before = snapshotDir(copy)
    const result = runMigrate(copy, ['--dry-run'])
    assert.equal(result.status, 0, `dry-run 非零退出：${result.stderr}`)
    assert.match(result.stdout, /经验 5 条/)
    assert.match(result.stdout, /族分布/)
    assert.match(result.stdout, /dry-run：只统计，不写盘/)
    assert.deepEqual(snapshotDir(copy), before, 'dry-run 改动了磁盘')
    assert.equal(fs.existsSync(path.join(copy, 'library')), false, 'dry-run 不应创建 library/')
    assert.equal(fs.existsSync(path.join(copy, 'buckets')), true)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('18) 真迁移（临时副本）：layout family/schema3、族文件落位、除 family 外 0 差异、旧 buckets 保留', () => {
  const { base, copy } = legacyCopy('migrate-real')
  try {
    const before = readStore(copy)
    const result = runMigrate(copy)
    assert.equal(result.status, 0, `迁移非零退出：${result.stderr}\n${result.stdout}`)
    assert.match(result.stdout, /一致性校验通过（0 差异）/)
    assert.match(result.stdout, /"problemsCount": 0/)
    const manifest = manifestOf(copy)
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(manifest.schema, 3)
    assert.equal(declaredCount(copy), 5)
    assert.ok(manifest.buckets.every((bucket) => typeof bucket.family === 'string' && bucket.family !== ''))
    assert.deepEqual(
      new Set(manifest.buckets.map((bucket) => bucket.file.replace(/^library\//, ''))),
      new Set(jsonlFiles(copy)),
    )
    for (const bucket of manifest.buckets) {
      assert.equal(linesOf(fileOfBucket(copy, bucket)).length, Number(bucket.count))
      assert.equal(fs.statSync(fileOfBucket(copy, bucket)).size, Number(bucket.bytes))
    }
    assert.deepEqual(
      new Set(manifest.buckets.filter((bucket) => bucket.typeId === 'ty_dev').map((bucket) => bucket.family)),
      new Set(['推送', '校验', '未分族', '发布']),
    )
    assert.deepEqual(
      new Set(manifest.buckets.filter((bucket) => bucket.typeId === 'ty_office').map((bucket) => bucket.family)),
      new Set(['编写']),
    )
    // 计划 §14.9：旧 buckets/ 保留一个版本周期（回滚用），读路径只认 manifest。
    assert.equal(fs.existsSync(path.join(copy, 'buckets')), true)
    const after = readStore(copy)
    assert.deepEqual(idsOf(after.experiences), idsOf(before.experiences))
    const left = byId(before.experiences)
    for (const row of after.experiences) {
      assert.deepEqual(stripFamily(row), stripFamily(left.get(String(row.id))), `${row.id} 迁移后除 family 外字段不一致`)
    }
    const families = new Map(after.experiences.map((row) => [row.id, row.family]))
    assert.equal(families.get('ex_a'), '推送', '动作标签应推导出族')
    assert.equal(families.get('ex_b'), '校验')
    assert.equal(families.get('ex_c'), undefined, '无动作标签应留空（落未分族）')
    assert.equal(families.get('ex_d'), '编写')
    assert.equal(families.get('ex_e'), '发布', '显式 family 应优先于动作标签')
    assert.equal(declaredCount(copy), 5)
    const devType = JSON.parse(fs.readFileSync(path.join(libraryRoot(copy), 'ty_dev', '_type.json'), 'utf8'))
    assert.equal(devType.name, '开发')
    assert.equal(after.types.find((type) => type.id === 'ty_office').name, '办公')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('19) 二次迁移幂等 + 已分族库 dry-run 不写盘：族文件字节不变、读回一致', () => {
  const base = tempDir('migrate-again')
  const dir = path.join(base, 'exp')
  try {
    fs.mkdirSync(dir)
    writeStore(dir, migrateSeed())
    const first = runMigrate(dir)
    assert.equal(first.status, 0, `首次迁移失败：${first.stderr}\n${first.stdout}`)
    const beforeRows = readRows(dir)
    const beforeSnapshot = snapshotDir(dir)
    const beforeManifest = manifestOf(dir)
    // 已分族库上再 dry-run：不写盘、仍能统计。
    const dry = runMigrate(dir, ['--dry-run'])
    assert.equal(dry.status, 0, `已分族库 dry-run 非零退出：${dry.stderr}`)
    assert.match(dry.stdout, /经验 5 条/)
    assert.deepEqual(snapshotDir(dir), beforeSnapshot, '已分族库 dry-run 改动了磁盘')
    // 二次真迁移：族文件字节不变，读回一致。
    const second = runMigrate(dir)
    assert.equal(second.status, 0, `二次迁移非零退出：${second.stderr}\n${second.stdout}`)
    assert.match(second.stdout, /一致性校验通过（0 差异）/)
    const afterSnapshot = snapshotDir(dir)
    for (const rel of Object.keys(beforeSnapshot).filter((item) => item.startsWith('library/') && item.endsWith('.jsonl'))) {
      assert.equal(afterSnapshot[rel], beforeSnapshot[rel], `${rel} 在幂等迁移中被改写`)
    }
    assertRowsDeep(readRows(dir), beforeRows, '二次迁移后')
    assert.equal(declaredCount(dir), 5)
    assert.deepEqual(
      new Set(manifestOf(dir).buckets.map((bucket) => `${bucket.typeId}/${bucket.family}/${bucket.count}`)),
      new Set(beforeManifest.buckets.map((bucket) => `${bucket.typeId}/${bucket.family}/${bucket.count}`)),
    )
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('20) 迁移 CLI 错误契约：分族库缺 manifest.json 时退出码 2、报错且不写盘', () => {
  const dir = tempDir('migrate-missing')
  try {
    writeFamily(dir)
    fs.rmSync(path.join(dir, 'manifest.json'))
    const before = snapshotDir(dir)
    const result = runMigrate(dir)
    assert.equal(result.status, 2, `缺 manifest 应退出 2，实际 ${result.status}`)
    assert.match(result.stderr, /不是经验库目录（缺 manifest\.json）/)
    assert.deepEqual(snapshotDir(dir), before, '失败时不应建任何文件')
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), false, '失败时不应重建 manifest')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('21) 空库迁移：退出 0、0 条、schema3/layout family、分类名保留', () => {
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
    assert.ok(manifest.types.some((type) => type.name === '开发'), '空库迁移不应丢分类名')
    assert.deepEqual(readStore(dir).experiences, [])
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('22) 迁移后 engram_record 追加：旧行不丢、新行落对应族、旧 buckets 不复活', () => {
  const base = tempDir('migrate-record')
  const dir = path.join(base, 'exp')
  try {
    fs.mkdirSync(dir)
    writeStore(dir, migrateSeed())
    assert.equal(runMigrate(dir).status, 0)
    const before = readRows(dir)
    const record = toolOf(makeTools(dir), 'engram_record')
    const out = record.execute({ intent: '迁移后补一条推送', action: 'git push', context: ['DSH插件', '推送'], typeName: '开发' }, AGENT)
    assert.equal(out.action, 'added')
    const after = readRows(dir)
    assert.equal(after.length, before.length + 1)
    assert.equal(new Set(idsOf(after)).size, before.length + 1, '迁移后追加出现重复行（旧 buckets 复活）')
    for (const row of before) {
      assert.deepEqual(byId(after).get(String(row.id)), row, `${row.id} 迁移后追加被改动`)
    }
    const row = byId(after).get(out.id)
    assert.equal(row.family, '推送')
    const dev = readStore(dir).types.find((type) => type.name === '开发')
    assert.equal(String(row.typeId), String(dev.id), '应复用迁移后的分类')
    assert.equal(bucketOf(dir, String(dev.id), '推送').count, 2)
    assert.equal(manifestOf(dir).layout, LAYOUT)
    assert.equal(manifestOf(dir).schema, 3)
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), true, '迁移保留的旧 buckets/ 不应被删除（回滚周期）')
    assert.equal(new Set(after.map((item) => String(item.id))).size, 6)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('23) manifest 丢失重建：安全文件名撞头的族名（a/b 与 a:b）必须靠 _index.json 恢复原值', () => {
  const dir = tempDir('rebuild-collide')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'ex_slash', typeId: 'ty_dev', family: 'a/b', intent: '斜杠族', action: '写' },
        { id: 'ex_colon', typeId: 'ty_dev', family: 'a:b', intent: '冒号族', action: '写' },
        { id: 'ex_trim', typeId: 'ty_dev', family: '  推送  ', intent: '空白族', action: '写' },
      ],
    }, { layout: LAYOUT })
    const before = readRows(dir)
    const beforeFamilies = manifestOf(dir).buckets.map((bucket) => bucket.family).sort()
    assert.equal(jsonlFiles(dir).length, 3, '清洗后撞头的族名应各自落独立文件，不能覆盖')
    assert.deepEqual(beforeFamilies, ['a/b', 'a:b', '推送'].sort())
    fs.rmSync(path.join(dir, 'manifest.json'))
    const after = readStore(dir)
    assertRowsDeep(after.experiences, before, '撞头族名重建后')
    const rows = byId(after.experiences)
    assert.equal(rows.get('ex_slash').family, 'a/b', '重建后 a/b 的 family 丢了')
    assert.equal(rows.get('ex_colon').family, 'a:b', '重建后 a:b 的 family 丢了')
    assert.equal(rows.get('ex_trim').family, '  推送  ', '行上的 family 原值应保留')
    const manifest = manifestOf(dir)
    assert.equal(manifest.schema, 3)
    assert.equal(manifest.layout, LAYOUT)
    assert.equal(declaredCount(dir), 3)
    // _index.json 的 file→family 映射必须优先于“去掉 ~hash 从文件名反推”：
    // 文件名兜底会把 a/b 与 a:b 都读成 a_b，两个族名就分不清了。
    assert.deepEqual(
      new Set(manifest.buckets.map((bucket) => bucket.family)),
      new Set(['a/b', 'a:b', '推送']),
      `重建后的族名被文件名兜底污染：${JSON.stringify(manifest.buckets.map((bucket) => bucket.family))}`,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('24) 迁移后删 manifest：重建只认 library/、旧 buckets/ 不参与，family 不丢不重复', () => {
  const base = tempDir('migrate-rebuild')
  const dir = path.join(base, 'exp')
  try {
    fs.mkdirSync(dir)
    writeStore(dir, migrateSeed())
    assert.equal(runMigrate(dir).status, 0)
    const migrated = readRows(dir)
    assert.equal(migrated.length, 5)
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), true)
    fs.rmSync(path.join(dir, 'manifest.json'))
    const rebuilt = readStore(dir)
    assert.equal(rebuilt.experiences.length, 5, '迁移后重建条数不一致')
    assertRowsDeep(rebuilt.experiences, migrated, '迁移后重建')
    assert.equal(new Set(idsOf(rebuilt.experiences)).size, 5, '迁移后重建出现重复行（读到了旧 buckets/）')
    const families = new Map(rebuilt.experiences.map((row) => [row.id, row.family]))
    assert.equal(families.get('ex_a'), '推送', '重建后 family 丢失（可能读了旧 buckets/）')
    assert.equal(families.get('ex_b'), '校验')
    assert.equal(families.get('ex_c'), undefined)
    assert.equal(families.get('ex_d'), '编写')
    assert.equal(families.get('ex_e'), '发布')
    assert.equal(rebuilt.types.find((type) => type.id === 'ty_dev').name, '开发', '重建后类型名未从 _type.json 恢复')
    assert.equal(rebuilt.types.find((type) => type.id === 'ty_office').name, '办公')
    const manifest = manifestOf(dir)
    assert.equal(manifest.schema, 3)
    assert.equal(manifest.layout, LAYOUT)
    assert.deepEqual(
      new Set(manifest.buckets.filter((bucket) => bucket.typeId === 'ty_dev').map((bucket) => bucket.family)),
      new Set(['推送', '校验', '未分族', '发布']),
    )
    assert.equal(declaredCount(dir), 5)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})
