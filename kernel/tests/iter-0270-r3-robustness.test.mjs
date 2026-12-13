/**
 * 0.27.0 P0 分族存储 —— R3 健壮性（破坏与并发）。
 *
 * 覆盖任务书的破坏面：
 *  一、族文件被外部追加 / 删除 / 改名（读路径不许静默少读，也不许把丢行写成新事实）；
 *  二、library 目录被删一半（类型目录 / 族文件 / 整个 library）；
 *  三、manifest 与 _index.json 同时损坏（自愈后 0 丢行、索引重建、重复读幂等）；
 *  四、10 并发读 + 写（不丢、不重、读不报错、锁与临时文件干净）；
 *  五、迁移中断（在写入族文件/索引的每个切点注入 rename 失败）后重跑，0 丢行；
 *  六、Windows 保留名族（CON/NUL/PRN/COM1/LPT1/AUX）、大小写族名、超长族名、emoji 族名；
 *  七、单族 3 MiB 拆片 + 增量写 + manifest 丢失重建 + 丢一片报错；
 *  八、冷档 / usage 与 library 共存（迁移与记录都不许丢冷档登记；用量口径要覆盖 library）。
 *
 * 约定：
 *  - 所有数据目录建在 os.tmpdir()，测试结束删除；不碰真实经验库，不改仓库内文件。
 *  - 每个断言都带「观测值 + 期望」，失败消息可直接作为缺陷复现记录。
 *  - 期望口径按《计划书-标签接管检索与类型退出路由-2026-11-18》§14.5/§14.6/§14.7/§14.8：
 *      · 读路径不得静默少读；声明（manifest/_index）与磁盘不符应拒绝或修复，不许抹平；
 *      · 迁移中断 → 旧桶完整可读、重跑可补齐；temp+rename、先数据后索引；
 *      · 并发 10 次 engram_record 不丢、不重、锁正常；读路径不得破坏写路径；
 *      · 布局切换标记 schema 3 + layout family 必须持久；冷档结构不变。
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { createTools } from '../engine.js'
import {
  clearStoreReadCache,
  logUsage,
  readColdStore,
  readManifest,
  readStore,
  readUsage,
  withStoreLock,
  writeStore,
} from '../store.js'
import {
  FAMILY_LAYOUT,
  FAMILY_SCHEMA,
  MAX_BUCKET_BYTES,
  UNFILED_FAMILY,
  contentHash,
  familyDirOf,
  familyRelPath,
  scanFamilyShards,
  storageBytes,
  storageFileCount,
  storageUsage,
  writeTypeShards,
} from '../shard-store.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')
const ENGINE_URL = pathToFileURL(path.join(ROOT, 'kernel', 'engine.js')).href
const STORE_URL = pathToFileURL(path.join(ROOT, 'kernel', 'store.js')).href

/* ── 基础设施 ─────────────────────────────────────────────────────────── */

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function manifestFile(dir) {
  return path.join(dir, 'manifest.json')
}

function manifestOf(dir) {
  return JSON.parse(fs.readFileSync(manifestFile(dir), 'utf8'))
}

function manifestText(dir) {
  return fs.readFileSync(manifestFile(dir), 'utf8')
}

function familyFile(dir, typeId, family, index = 0) {
  return path.join(dir, familyRelPath(typeId, family, index))
}

function familyBase(typeId, family, index = 0) {
  return path.basename(familyRelPath(typeId, family, index))
}

function typeDirOf(dir, typeId) {
  return familyDirOf(dir, typeId)
}

function jsonlNames(typeDir) {
  try {
    return fs.readdirSync(typeDir).filter((name) => name.endsWith('.jsonl')).sort()
  } catch {
    return []
  }
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '')
}

function idsOf(store) {
  return store.experiences.map((row) => String(row.id)).sort()
}

function declaredTotal(manifest) {
  return (Array.isArray(manifest.buckets) ? manifest.buckets : [])
    .reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
}

function indexOf(dir, typeId) {
  return JSON.parse(fs.readFileSync(path.join(typeDirOf(dir, typeId), '_index.json'), 'utf8'))
}

function makeTools(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
}

function recordTool(dir) {
  return makeTools(dir).find((tool) => tool.name === 'engram_record')
}

function tryRead(dir, options) {
  try {
    return { store: readStore(dir, options), error: null }
  } catch (error) {
    return { store: null, error }
  }
}

function tryRecord(dir, args) {
  try {
    return { out: recordTool(dir).execute(args, { agent: { id: 's-r3' } }), error: null }
  } catch (error) {
    return { out: null, error }
  }
}

function runMigrate(dir) {
  return execFileSync(process.execPath, [MIGRATE, '--data-dir', dir], { encoding: 'utf8' })
}

function walkFiles(dir, predicate) {
  const out = []
  const walk = (current) => {
    let entries = []
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (predicate(full, entry.name)) out.push(full)
    }
  }
  walk(dir)
  return out
}

function libraryBytes(dir) {
  return walkFiles(path.join(dir, 'library'), (full, name) => name.endsWith('.jsonl'))
    .reduce((sum, file) => sum + fs.statSync(file).size, 0)
}

function libraryFileCount(dir) {
  return walkFiles(path.join(dir, 'library'), (full, name) => name.endsWith('.jsonl')).length
}

function leftoverTemps(dir) {
  return walkFiles(dir, (full, name) => name.endsWith('.tmp')).map((file) => path.relative(dir, file))
}

/** 一行一条经验的种子库；带 typeName（真实记录路径会写这两列）。 */
function seedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }],
    experiences: [
      { id: 'ex_push_a', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布 A', action: 'git push a', context: ['推送'] },
      { id: 'ex_push_b', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布 B', action: 'git push b', context: ['推送'] },
      { id: 'ex_unfiled', typeId: 'ty_dev', typeName: '开发', intent: '没有族键的经验', action: '记一条', context: [] },
    ],
  }
}

/** 两类型 × 三族的种子（半删除/冷档/并发用）。 */
function multiTypeStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }, { id: 'ty_doc', name: '文档' }],
    experiences: [
      { id: 'd1', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '开发一', action: 'a1' },
      { id: 'd2', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '开发二', action: 'a2' },
      { id: 'o1', typeId: 'ty_office', typeName: '办公', family: '编写', intent: '办公一', action: 'b1' },
      { id: 'o2', typeId: 'ty_office', typeName: '办公', family: '整理', intent: '办公二', action: 'b2' },
      { id: 'm1', typeId: 'ty_doc', typeName: '文档', family: '编写', intent: '文档一', action: 'c1' },
    ],
  }
}

function assertIndexMatchesDisk(dir, typeId, label) {
  const index = indexOf(dir, typeId)
  const names = new Set(jsonlNames(typeDirOf(dir, typeId)))
  const problems = []
  if (index.families.length !== names.size) {
    problems.push(`${label}：_index 登记 ${index.families.length} 个文件，磁盘 ${names.size} 个（${[...names].join(', ')}）`)
  }
  const seen = new Set()
  for (const entry of index.families) {
    if (seen.has(entry.file)) problems.push(`${label}：_index 重复登记 ${entry.file}`)
    seen.add(entry.file)
    const file = path.join(dir, entry.file)
    if (!fs.existsSync(file)) {
      problems.push(`${label}：_index 登记的 ${entry.file} 不存在`)
      continue
    }
    const text = fs.readFileSync(file, 'utf8')
    const rows = text.split('\n').filter((line) => line !== '').length
    if (Number(entry.count) !== rows) problems.push(`${label}：${entry.file} 声明 count=${entry.count}，磁盘 ${rows} 行`)
    if (Number(entry.bytes) !== Buffer.byteLength(text, 'utf8')) problems.push(`${label}：${entry.file} 声明 bytes=${entry.bytes}，磁盘 ${Buffer.byteLength(text, 'utf8')}`)
    if (entry.hash !== contentHash(text)) problems.push(`${label}：${entry.file} 哈希与磁盘内容不符`)
  }
  if (Number(index.total) !== index.families.reduce((sum, entry) => sum + (Number(entry.count) || 0), 0)) {
    problems.push(`${label}：_index.total=${index.total} 与 Σcount 不符`)
  }
  assert.deepEqual(problems, [], problems.join('；'))
}

/* ════════════════════════════════════════════════════════════════════════
 * 一、族文件被外部追加 / 删除 / 改名
 * ════════════════════════════════════════════════════════════════════════ */

test('外部追加合法行 → 读必须包含新行并自愈 manifest/_index（计数=磁盘），重复读不再改写', () => {
  const dir = tempDir('engram-0270-r3-append-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const file = familyFile(dir, 'ty_dev', '推送')
    assert.equal(linesOf(file).length, 2, '前置：推送族应有 2 行')
    const appended = { id: 'ex_ext', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '外部追加的经验', action: 'ext push' }
    fs.appendFileSync(file, `${JSON.stringify(appended)}\n`, 'utf8')

    const read = tryRead(dir)
    assert.equal(read.error, null, `外部追加合法行后 readStore 不应报错：${read.error && read.error.message}`)
    assert.deepEqual(idsOf(read.store), ['ex_ext', 'ex_push_a', 'ex_push_b', 'ex_unfiled'], '追加的行不能丢，原有行也不能丢')
    assert.equal(read.store.experiences.find((row) => row.id === 'ex_ext').intent, '外部追加的经验', '追加行内容必须原样读回')

    const manifest = manifestOf(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    assert.equal(declaredTotal(manifest), 4, `自愈后 manifest 声明总数应为 4，实际 ${declaredTotal(manifest)}`)
    const pushBucket = manifest.buckets.find((bucket) => bucket.family === '推送')
    assert.equal(pushBucket.count, 3, `推送族声明应为 3 行，实际 ${pushBucket && pushBucket.count}`)
    assert.equal(linesOf(file).length, 3, '推送族文件应有 3 行')
    assertIndexMatchesDisk(dir, 'ty_dev', '追加后 ty_dev')

    // 第二次读：manifest / 族文件都不该再被改写（自愈收敛一次）
    const manifestAfterFirst = manifestText(dir)
    const fileAfterFirst = fs.readFileSync(file, 'utf8')
    const second = tryRead(dir)
    assert.equal(second.error, null, `第二次读不应报错：${second.error && second.error.message}`)
    assert.deepEqual(idsOf(second.store), ['ex_ext', 'ex_push_a', 'ex_push_b', 'ex_unfiled'])
    assert.equal(manifestText(dir), manifestAfterFirst, '第二次读不得再次重写 manifest（自愈必须收敛）')
    assert.equal(fs.readFileSync(file, 'utf8'), fileAfterFirst, '第二次读不得再次重写族文件')
  } finally {
    cleanup(dir)
  }
})

test('外部追加非法 JSON 行 → 读/记录必须报错并带文件与行号，manifest 与族文件不得被改写', () => {
  const dir = tempDir('engram-0270-r3-append-bad-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const file = familyFile(dir, 'ty_dev', '推送')
    fs.appendFileSync(file, '{"broken": ', 'utf8')
    const manifestBefore = manifestText(dir)
    const fileBefore = fs.readFileSync(file, 'utf8')

    const read = tryRead(dir)
    assert.ok(
      read.error !== null,
      `族文件尾部有非法 JSON 时 readStore 未报错：返回 ${read.store === null ? '-' : idsOf(read.store).join(', ')}；`
      + '损坏行不能被静默跳过，否则整族会被当成缺行继续运行。',
    )
    const message = String(read.error.message)
    assert.match(message, /损坏|非法|JSON|UTF-8/, `报错应说明损坏原因，实际：${message}`)
    assert.ok(message.includes(familyBase('ty_dev', '推送')), `报错应带出文件路径，实际：${message}`)
    assert.match(message, /第 \d+ 行/, `报错应带出行号，实际：${message}`)
    assert.equal(manifestText(dir), manifestBefore, '拒绝时不得改写 manifest')
    assert.equal(fs.readFileSync(file, 'utf8'), fileBefore, '拒绝时不得改写/修复族文件')

    const rec = tryRecord(dir, { intent: '坏行后补记', action: 'git push c', context: ['推送'], typeName: '开发' })
    assert.ok(rec.error !== null, '族文件损坏时 engram_record 不得继续写入')
    assert.equal(manifestText(dir), manifestBefore, 'engram_record 失败后 manifest 不得被改写')
    assert.equal(fs.readFileSync(file, 'utf8'), fileBefore, 'engram_record 失败后族文件不得被改写')
    assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), false, '失败后锁目录必须清理')
  } finally {
    cleanup(dir)
  }
})

test('外部删除：删族文件 / 删分片 / 删掉一半 library → 读与记录必须拒绝，恢复后必须可读', () => {
  const dir = tempDir('engram-0270-r3-halfdel-')
  const backup = tempDir('engram-0270-r3-halfdel-backup-')
  try {
    writeStore(dir, multiTypeStore(), { layout: FAMILY_LAYOUT })
    const manifestBefore = manifestText(dir)
    fs.cpSync(path.join(dir, 'library'), path.join(backup, 'library'), { recursive: true })

    // 删掉一个类型目录（写死在 library 下的一半）+ 另一个类型里的一个族文件
    fs.rmSync(typeDirOf(dir, 'ty_office'), { recursive: true, force: true })
    fs.rmSync(familyFile(dir, 'ty_doc', '编写'))
    assert.ok(jsonlNames(typeDirOf(dir, 'ty_dev')).length > 0, '未删除的类型目录应保留')

    const read = tryRead(dir)
    assert.ok(
      read.error !== null,
      `library 被删掉一半（ty_office 目录 + ty_doc/编写 族文件）后 readStore 未报错：`
      + `返回 ${read.store === null ? '-' : idsOf(read.store).join(', ')}；`
      + '缺类型目录/缺族文件都属于事实源不完整，必须拒绝（否则下一次写盘会把丢行写死）。',
    )
    assert.match(String(read.error.message), /损坏|声明|count|丢失|拒绝/, `报错应指出声明与磁盘不符，实际：${read.error.message}`)
    assert.equal(manifestText(dir), manifestBefore, '拒绝时不得改写 manifest')

    const rec = tryRecord(dir, { intent: '半删后补记', action: 'git push x', context: ['推送'], typeName: '开发' })
    assert.ok(rec.error !== null, 'library 不完整时 engram_record 必须失败，不得用不完整快照覆盖')
    assert.equal(manifestText(dir), manifestBefore, 'engram_record 失败后 manifest 不得被改写')
    assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), false, '失败后锁目录必须清理')

    // 从备份恢复（模拟回滚）→ 必须完整读回
    fs.rmSync(path.join(dir, 'library'), { recursive: true, force: true })
    fs.cpSync(path.join(backup, 'library'), path.join(dir, 'library'), { recursive: true })
    const restored = tryRead(dir)
    assert.equal(restored.error, null, `恢复 library 后读库应成功：${restored.error && restored.error.message}`)
    assert.deepEqual(idsOf(restored.store), ['d1', 'd2', 'm1', 'o1', 'o2'], '恢复后必须读回全部 5 行')
  } finally {
    cleanup(dir)
    cleanup(backup)
  }
})

test('整个 library 目录被删除（manifest 仍声明 family）→ 读必须拒绝，不得当成空库', () => {
  const dir = tempDir('engram-0270-r3-nolib-')
  try {
    writeStore(dir, multiTypeStore(), { layout: FAMILY_LAYOUT })
    const manifestBefore = manifestText(dir)
    fs.rmSync(path.join(dir, 'library'), { recursive: true, force: true })
    const read = tryRead(dir)
    assert.ok(
      read.error !== null,
      `整个 library 删除后 readStore 未报错：返回 ${read.store === null ? '-' : idsOf(read.store).join(', ')} 条；`
      + `manifest 仍声明 ${declaredTotal(JSON.parse(manifestBefore))} 行。必须拒绝，不能读成空库。`,
    )
    assert.equal(manifestText(dir), manifestBefore, '拒绝时不得改写 manifest')
  } finally {
    cleanup(dir)
  }
})

test('外部改名（内容不变、文件名变了）→ 读必须显式拒绝并带出缺失文件，不得静默少读或改写现场', () => {
  const dir = tempDir('engram-0270-r3-rename-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const file = familyFile(dir, 'ty_dev', '推送')
    const renamed = path.join(path.dirname(file), 'renamed~deadbeef.jsonl')
    fs.renameSync(file, renamed)
    const manifestBefore = manifestText(dir)

    const read = tryRead(dir)
    assert.ok(
      read.error !== null,
      `族文件被改名后 readStore 未报错：返回 ${read.store === null ? '-' : idsOf(read.store).join(', ')}；`
      + 'manifest 声明的文件已不在，必须拒绝，不能把“少了一个文件”当成事实。',
    )
    assert.ok(String(read.error.message).includes(familyBase('ty_dev', '推送')), `报错应带出原声明的文件名，实际：${read.error.message}`)
    assert.match(String(read.error.message), /损坏|声明|count|丢失|拒绝/, `报错应指出声明与磁盘不符，实际：${read.error.message}`)
    assert.equal(manifestText(dir), manifestBefore, '拒绝时不得改写 manifest')
    assert.equal(fs.existsSync(renamed), true, '改名后的文件必须保留（不许被读路径清理）')

    // 原文件名恢复 → 立即可读
    fs.renameSync(renamed, file)
    assert.deepEqual(idsOf(readStore(dir)), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '恢复文件名后必须读回全部行')

    // manifest 丢失 + 改名：_index 仍声明旧文件 → 必须拒绝并带出旧声明
    fs.renameSync(file, renamed)
    fs.rmSync(manifestFile(dir))
    const readNoManifest = tryRead(dir)
    assert.ok(
      readNoManifest.error !== null,
      `manifest 丢失 + 族文件改名后 readStore 未报错：返回 ${readNoManifest.store === null ? '-' : idsOf(readNoManifest.store).join(', ')}；`
      + '_index.json 仍声明旧文件，必须拒绝。',
    )
    assert.ok(String(readNoManifest.error.message).includes(familyBase('ty_dev', '推送')), `报错应带出 _index 声明的旧文件名，实际：${readNoManifest.error.message}`)
    assert.equal(fs.existsSync(renamed), true, '改名后的文件必须保留')
    assert.equal(fs.existsSync(manifestFile(dir)), false, '拒绝时不得凭空写 manifest')
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 二、manifest 与 _index.json 同时损坏
 * ════════════════════════════════════════════════════════════════════════ */

test('manifest + _index.json 同时损坏（族文件完整）→ 自愈 0 丢行、索引重建、类型名保留、重复读幂等', () => {
  const dir = tempDir('engram-0270-r3-bothbad-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'ex_push_a', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送 A' },
        { id: 'ex_push_b', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送 B' },
        { id: 'ex_slash', typeId: 'ty_dev', typeName: '开发', family: 'A/B', intent: '斜杠族' },
        { id: 'ex_unfiled', typeId: 'ty_dev', typeName: '开发', intent: '未分族' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const validIndex = indexOf(dir, 'ty_dev')
    fs.writeFileSync(manifestFile(dir), '{"schema": 3, "lay', 'utf8')
    fs.writeFileSync(path.join(typeDirOf(dir, 'ty_dev'), '_index.json'), '{"families": [', 'utf8')

    const read = tryRead(dir)
    assert.equal(read.error, null, `manifest 与 _index 同时损坏但族文件完整时不应读失败：${read.error && read.error.message}`)
    assert.deepEqual(idsOf(read.store), ['ex_push_a', 'ex_push_b', 'ex_slash', 'ex_unfiled'], '自愈不得丢行')

    const manifest = manifestOf(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT, '自愈后必须回到 family 布局')
    assert.equal(manifest.schema, FAMILY_SCHEMA, '自愈后 schema 必须写回 3')
    assert.equal(declaredTotal(manifest), 4, `manifest 声明总数应为 4，实际 ${declaredTotal(manifest)}`)
    assert.equal(manifest.types.find((type) => type.id === 'ty_dev').name, '开发', '类型名应从 _type.json 恢复')

    assertIndexMatchesDisk(dir, 'ty_dev', '双损坏自愈后')
    const rebuiltIndex = indexOf(dir, 'ty_dev')
    const families = rebuiltIndex.families.map((entry) => entry.family).sort()
    assert.deepEqual(families, ['A/B', '推送', UNFILED_FAMILY].sort(), `_index 族名应保留原名（含斜杠族），实际 ${JSON.stringify(families)}`)
    assert.equal(rebuiltIndex.total, 4)
    assert.deepEqual(validIndex.families.map((entry) => entry.family).sort(), families, '自愈前后 _index 的族名集合应一致')

    // 第二次读：不得再次自愈写盘
    const manifestAfterFirst = manifestText(dir)
    const filesAfterFirst = new Map()
    for (const name of jsonlNames(typeDirOf(dir, 'ty_dev'))) {
      filesAfterFirst.set(name, fs.readFileSync(path.join(typeDirOf(dir, 'ty_dev'), name), 'utf8'))
    }
    const second = tryRead(dir)
    assert.equal(second.error, null, `第二次读不应报错：${second.error && second.error.message}`)
    assert.equal(manifestText(dir), manifestAfterFirst, '第二次读不得再次重写 manifest（自愈必须收敛）')
    for (const [name, text] of filesAfterFirst) {
      assert.equal(fs.readFileSync(path.join(typeDirOf(dir, 'ty_dev'), name), 'utf8'), text, `第二次读不得重写族文件 ${name}`)
    }
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 三、10 并发读 + 写
 * ════════════════════════════════════════════════════════════════════════ */

test('10 并发读+写（5 写 × 3 条 / 5 读 × 80 次）→ 写不丢、读不报错、快照不重、锁与临时文件干净', { timeout: 180000 }, async () => {
  const dir = tempDir('engram-0270-r3-concurrent-')
  const childDir = tempDir('engram-0270-r3-concurrent-child-')
  try {
    const seed = {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
      experiences: [],
    }
    const families = ['推送', '提交', '校验', '验收']
    for (let typeIndex = 0; typeIndex < 2; typeIndex += 1) {
      for (let familyIndex = 0; familyIndex < families.length; familyIndex += 1) {
        for (let rowIndex = 0; rowIndex < 12; rowIndex += 1) {
          seed.experiences.push({
            id: `seed_${typeIndex}_${familyIndex}_${rowIndex}`,
            typeId: typeIndex === 0 ? 'ty_dev' : 'ty_office',
            typeName: typeIndex === 0 ? '开发' : '办公',
            family: families[familyIndex],
            intent: `种子 ${typeIndex}-${familyIndex}-${rowIndex}`,
            action: 'seed',
          })
        }
      }
    }
    writeStore(dir, seed, { layout: FAMILY_LAYOUT })
    const seedIds = idsOf(readStore(dir))
    assert.equal(seedIds.length, 96, '前置：种子应有 96 行')

    const child = path.join(childDir, 'rw.mjs')
    fs.writeFileSync(child, `
import { createTools } from ${JSON.stringify(ENGINE_URL)}
import { readStore } from ${JSON.stringify(STORE_URL)}
const [dataDir, mode, index] = process.argv.slice(2)
const i = Number(index)
if (mode === 'w') {
  const tools = createTools({ dataDir, sessionsRoot: dataDir + '/sessions' }, (definition) => definition)
  const record = tools.find((tool) => tool.name === 'engram_record')
  const receipts = []
  for (let n = 0; n < 3; n += 1) {
    const typeName = (i + n) % 2 === 0 ? '开发' : '办公'
    const word = ['推送', '提交', '校验', '验收'][(i + n) % 4]
    try {
      const out = record.execute({ intent: 'R3 并发 ' + i + '-' + n, action: 'act ' + i + '-' + n, context: [word], typeName }, { agent: { id: 's' + i } })
      receipts.push(String(out.id))
    } catch (error) {
      console.log(JSON.stringify({ ok: false, error: String(error && error.message), receipts }))
      process.exit(3)
    }
  }
  console.log(JSON.stringify({ ok: true, receipts }))
} else {
  const useCache = i % 2 === 0
  let reads = 0
  const errors = []
  const counts = new Set()
  for (let n = 0; n < 80; n += 1) {
    try {
      const store = useCache ? readStore(dataDir, { cache: true }) : readStore(dataDir)
      reads += 1
      const ids = store.experiences.map((row) => String(row.id))
      if (new Set(ids).size !== ids.length) errors.push('第 ' + n + ' 次读到重复 id')
      counts.add(ids.length)
    } catch (error) {
      errors.push('第 ' + n + ' 次读失败：' + String(error && error.message))
    }
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  console.log(JSON.stringify({ ok: errors.length === 0, reads, counts: [...counts].sort((a, b) => a - b), errors: errors.slice(0, 5) }))
}
`, 'utf8')

    const runs = []
    for (let index = 0; index < 10; index += 1) {
      const mode = index < 5 ? 'w' : 'r'
      runs.push(new Promise((resolve) => {
        const childProcess = spawn(process.execPath, [child, dir, mode, String(index)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        let stdout = ''
        let stderr = ''
        childProcess.stdout.on('data', (chunk) => { stdout += chunk })
        childProcess.stderr.on('data', (chunk) => { stderr += chunk })
        childProcess.on('close', (code) => resolve({ mode, index, code, stdout: stdout.trim(), stderr: stderr.trim().slice(0, 400) }))
      }))
    }
    const results = await Promise.all(runs)

    const problems = []
    const parsed = results.map((item) => {
      const lastLine = item.stdout.split('\n').filter((line) => line.trim() !== '').pop()
      let body = null
      try { body = lastLine === undefined ? null : JSON.parse(lastLine) } catch { body = null }
      return { ...item, body }
    })
    for (const item of parsed) {
      if (item.code !== 0) problems.push(`${item.mode}#${item.index} 退出码 ${item.code}：${item.stderr || item.stdout}`)
      if (item.body === null) problems.push(`${item.mode}#${item.index} 输出无法解析：${item.stdout || item.stderr}`)
    }
    const writers = parsed.filter((item) => item.mode === 'w')
    const readers = parsed.filter((item) => item.mode === 'r')
    for (const writer of writers) {
      if (writer.body !== null && writer.body.ok !== true) problems.push(`写进程 #${writer.index} 失败：${writer.body.error}`)
    }
    for (const reader of readers) {
      if (reader.body !== null && reader.body.ok !== true) {
        problems.push(`读进程 #${reader.index} 出错（${(reader.body.errors || []).join(' / ')}）`)
      }
    }
    const receipts = writers.flatMap((writer) => (writer.body && Array.isArray(writer.body.receipts) ? writer.body.receipts : [])).map(String)
    if (receipts.length !== 15) problems.push(`写回执应为 15 条，实际 ${receipts.length}`)
    if (new Set(receipts).size !== receipts.length) problems.push('写回执里出现重复 id')

    const finalStore = readStore(dir)
    const finalIds = idsOf(finalStore)
    const expectedIds = [...seedIds, ...receipts].sort()
    const missing = expectedIds.filter((id) => !finalIds.includes(id))
    if (missing.length > 0) problems.push(`最终库缺 ${missing.length} 条：${missing.slice(0, 5).join(', ')}`)
    const extra = finalIds.filter((id) => !expectedIds.includes(id))
    if (extra.length > 0) problems.push(`最终库多出 ${extra.length} 条：${extra.slice(0, 5).join(', ')}`)
    const manifest = manifestOf(dir)
    if (manifest.layout !== FAMILY_LAYOUT) problems.push(`并发后 layout=${String(manifest.layout)}，期望 ${FAMILY_LAYOUT}`)
    if (manifest.schema !== FAMILY_SCHEMA) problems.push(`并发后 schema=${String(manifest.schema)}，期望 ${FAMILY_SCHEMA}`)
    if (declaredTotal(manifest) !== finalIds.length) problems.push(`manifest 声明 ${declaredTotal(manifest)} 行，实际读到 ${finalIds.length} 行`)

    for (const typeId of fs.readdirSync(path.join(dir, 'library'))) {
      try {
        assertIndexMatchesDisk(dir, typeId, `并发后 ${typeId}`)
      } catch (error) {
        problems.push(String(error.message))
      }
    }
    if (fs.existsSync(path.join(dir, 'exp-lib.json.lock'))) problems.push('写锁目录未清理')
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`残留临时文件：${temps.join(', ')}`)

    assert.deepEqual(problems, [], `10 并发读+写出现异常：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
    cleanup(childDir)
  }
})

test('读路径自愈不得在另一个进程持锁期间写盘（只读调用必须尊重 withStoreLock）', () => {
  const dir = tempDir('engram-0270-r3-readlock-')
  const childDir = tempDir('engram-0270-r3-readlock-child-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const file = familyFile(dir, 'ty_dev', '推送')
    const appended = { id: 'ex_ext', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '外部追加', action: 'ext' }
    fs.appendFileSync(file, `${JSON.stringify(appended)}\n`, 'utf8')
    const manifestBefore = manifestText(dir)

    const reader = path.join(childDir, 'read.mjs')
    fs.writeFileSync(reader, `
import { readStore } from ${JSON.stringify(STORE_URL)}
const dir = process.argv[2]
try {
  const store = readStore(dir)
  console.log(JSON.stringify({ ok: true, rows: store.experiences.length }))
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: String(error && error.message) }))
}
`, 'utf8')

    let childOut = null
    let childCode = null
    withStoreLock(dir, () => {
      assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), true, '前置：父进程应持有写锁')
      clearStoreReadCache()
      const run = spawnSync(process.execPath, [reader, dir], { encoding: 'utf8', windowsHide: true })
      childCode = run.status
      try { childOut = JSON.parse(run.stdout.trim().split('\n').filter(Boolean).pop()) } catch { childOut = null }
      assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), true, '前置：子进程读期间写锁应仍由父进程持有')
    }, { waitMs: 5000 })

    const problems = []
    if (childCode !== 0) problems.push(`只读子进程退出码 ${childCode}`)
    if (childOut === null || childOut.ok !== true) problems.push(`只读子进程没有正常读回：${JSON.stringify(childOut)}`)
    else if (![3, 4].includes(childOut.rows)) problems.push(`只读子进程读到 ${childOut.rows} 行，期望 3（旧快照）或 4（含外部追加行）`)
    const manifestAfter = manifestText(dir)
    if (manifestAfter !== manifestBefore) {
      problems.push(
        `manifest 在父进程持锁期间被只读子进程重写（${Buffer.byteLength(manifestBefore)}B → ${Buffer.byteLength(manifestAfter)}B）；`
        + '读路径自愈（readManifest/rebuildManifest → writeFamilyShards）没有拿 withStoreLock，'
        + '会与持锁写入者的族文件/manifest 写盘互相覆盖（并发读+写测试里已观测到 engram_record 因“声明条数与实际行数不符”失败并丢记录）。',
      )
    }
    assert.deepEqual(problems, [], `只读调用在别的进程持锁期间改写了事实源：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
    cleanup(childDir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 四、迁移中断重跑（逐切点注入 rename 失败）
 * ════════════════════════════════════════════════════════════════════════ */

test('迁移中断（族文件/索引每个切点注入失败）→ 旧桶完整可读、manifest 不动；重跑 0 丢行并清干净', { timeout: 180000 }, () => {
  const base = tempDir('engram-0270-r3-migrate-base-')
  const childDir = tempDir('engram-0270-r3-migrate-child-')
  try {
    const seed = { version: 1, types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], experiences: [] }
    for (let typeIndex = 0; typeIndex < 2; typeIndex += 1) {
      for (let familyIndex = 0; familyIndex < 3; familyIndex += 1) {
        for (let rowIndex = 0; rowIndex < 3; rowIndex += 1) {
          seed.experiences.push({
            id: `ex_${typeIndex}_${familyIndex}_${rowIndex}`,
            typeId: typeIndex === 0 ? 'ty_dev' : 'ty_office',
            typeName: typeIndex === 0 ? '开发' : '办公',
            family: ['推送', '提交', '校验'][familyIndex],
            intent: `迁移 ${typeIndex}-${familyIndex}-${rowIndex}`,
            action: 'act',
          })
        }
      }
    }
    writeStore(base, seed)
    const baseManifest = manifestText(base)
    assert.equal(JSON.parse(baseManifest).layout, undefined, '前置：seed 应是旧布局（无 layout）')
    const expectedIds = idsOf(readStore(base))
    assert.equal(expectedIds.length, 18)

    const child = path.join(childDir, 'inject.mjs')
    fs.writeFileSync(child, `
import fs from 'node:fs'
const cut = Number(process.env.CUT || '0')
let count = 0
const real = fs.renameSync
fs.renameSync = function (from, to) {
  if (String(to).includes('library')) {
    count += 1
    if (count > cut) {
      const error = new Error('injected rename failure at ' + count)
      error.code = 'EIO'
      throw error
    }
  }
  return real.call(fs, from, to)
}
try {
  await import(${JSON.stringify(pathToFileURL(MIGRATE).href)})
} catch (error) {
  console.error('INJECTED:' + (error && error.message))
  process.exit(9)
}
`, 'utf8')

    const problems = []
    let interrupted = 0
    let completed = 0
    for (let cut = 0; cut <= 12; cut += 1) {
      const dir = tempDir(`engram-0270-r3-migrate-${cut}-`)
      try {
        fs.cpSync(base, dir, { recursive: true })
        const run = spawnSync(process.execPath, [child, '--data-dir', dir], {
          env: { ...process.env, CUT: String(cut) },
          encoding: 'utf8',
          windowsHide: true,
        })
        const half = tryRead(dir)
        if (half.error !== null) problems.push(`cut=${cut}：中断后读库失败：${half.error.message}`)
        else if (JSON.stringify(idsOf(half.store)) !== JSON.stringify(expectedIds)) problems.push(`cut=${cut}：中断后应读旧桶 18 行，实际 ${idsOf(half.store).length} 行`)
        if (fs.existsSync(path.join(dir, 'exp-lib.json.lock'))) problems.push(`cut=${cut}：中断后残留写锁目录`)

        if (run.status === 0) {
          completed += 1
          const manifest = manifestOf(dir)
          if (manifest.layout !== FAMILY_LAYOUT) problems.push(`cut=${cut}：迁移已完成但 layout=${String(manifest.layout)}`)
          if (manifest.schema !== FAMILY_SCHEMA) problems.push(`cut=${cut}：迁移已完成但 schema=${String(manifest.schema)}`)
          if (declaredTotal(manifest) !== 18) problems.push(`cut=${cut}：迁移完成但 manifest 声明 ${declaredTotal(manifest)} 行`)
        } else {
          interrupted += 1
          // 主约束：中断绝不能改 manifest（先数据后索引，manifest 最后写）
          if (manifestText(dir) !== baseManifest) problems.push(`cut=${cut}：中断后 manifest 被改写（迁移必须“先数据后索引”，manifest 最后写）`)
          if (cut >= 1 && cut <= 9) {
            // 0.27 两阶段写：注入点可能还没进入 rename 提交（0 个族文件）或只提交了一部分；
            // 只要残留文件都是完整 JSONL，就算可接受（不允许半写行）。
            const partialFiles = walkFiles(path.join(dir, 'library'), (full, name) => name.endsWith('.jsonl'))
            for (const file of partialFiles) {
              try {
                for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
                  if (line.trim() !== '') JSON.parse(line)
                }
              } catch { problems.push(`cut=${cut}：中断残留半写族文件 ${file}`) }
            }
          }
          const rerun = runMigrate(dir)
          if (!/一致性校验通过/.test(rerun)) problems.push(`cut=${cut}：重跑迁移未通过一致性校验：${rerun.slice(0, 300)}`)
          const after = tryRead(dir)
          if (after.error !== null) problems.push(`cut=${cut}：重跑后读库失败：${after.error.message}`)
          else if (JSON.stringify(idsOf(after.store)) !== JSON.stringify(expectedIds)) problems.push(`cut=${cut}：重跑后丢行：${idsOf(after.store).length}/18`)
          const manifest = manifestOf(dir)
          if (manifest.layout !== FAMILY_LAYOUT) problems.push(`cut=${cut}：重跑后 layout=${String(manifest.layout)}`)
          if (manifest.schema !== FAMILY_SCHEMA) problems.push(`cut=${cut}：重跑后 schema=${String(manifest.schema)}`)
          if (declaredTotal(manifest) !== 18) problems.push(`cut=${cut}：重跑后 manifest 声明 ${declaredTotal(manifest)} 行，期望 18`)
          for (const typeId of fs.readdirSync(path.join(dir, 'library'))) {
            try {
              assertIndexMatchesDisk(dir, typeId, `cut=${cut} 重跑后 ${typeId}`)
            } catch (error) {
              problems.push(String(error.message))
            }
          }
          const temps = leftoverTemps(dir)
          if (temps.length > 0) problems.push(`cut=${cut}：重跑后残留临时文件 ${temps.join(', ')}`)
          const buckets = fs.readdirSync(path.join(dir, 'buckets')).filter((name) => name.endsWith('.jsonl'))
          if (buckets.length === 0) problems.push(`cut=${cut}：旧 buckets 应保留作回退，实际被清空`)
        }
      } finally {
        cleanup(dir)
      }
    }
    if (interrupted === 0) problems.push('注入矩阵没有命中任何中断切点（测试前置失效）')
    if (completed === 0) problems.push('注入矩阵没有覆盖“迁移完成”的切点（cut 上限太小）')
    assert.deepEqual(problems, [], `迁移中断重跑发现问题：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(base)
    cleanup(childDir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 五、Windows 保留名 / 大小写 / 超长 / emoji 族名
 * ════════════════════════════════════════════════════════════════════════ */

test('Windows 保留名族（CON/NUL/PRN/COM1/LPT1/AUX）+ 大小写族名 + 超长/emoji 族名：文件唯一、全量读回、重建保留族名', () => {
  const dir = tempDir('engram-0270-r3-names-')
  try {
    const families = [
      'CON', 'NUL', 'PRN', 'COM1', 'LPT1', 'AUX', 'CON.', 'NUL.',
      'Push', 'push', 'PUSH',
      'x'.repeat(200),
      '🚀发布🔥',
      '族'.repeat(60),
    ]
    const rows = families.map((family, index) => ({
      id: `ex_name_${index}`,
      typeId: 'ty_dev',
      typeName: '开发',
      family,
      intent: `族名 ${index}`,
      action: `a${index}`,
    }))
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })

    const typeDir = typeDirOf(dir, 'ty_dev')
    const names = jsonlNames(typeDir)
    assert.equal(names.length, families.length, `每个族名必须落一个文件：期望 ${families.length} 个，实际 ${names.length} 个（${names.join(', ')}）`)
    assert.equal(new Set(names).size, names.length, `族文件名不得重复：${names.join(', ')}`)
    for (const name of names) {
      assert.ok(name.includes('~'), `族文件名必须带哈希尾缀（避免保留名/大小写/截断撞名）：${name}`)
    }
    assert.equal(names.some((name) => /^CON\.?\.jsonl$/i.test(name)), false, '不得生成裸 CON 设备名文件')
    const longName = names.find((name) => name.startsWith('x'))
    assert.ok(longName !== undefined, '超长族名应有文件')
    assert.ok([...longName.slice(0, longName.lastIndexOf('~'))].length <= 40, `超长族名文件名主体应截到 40 码点：${longName}`)
    assert.ok(names.some((name) => name.startsWith('🚀发布🔥~')), 'emoji 族名文件应保留 emoji 原名主体')

    const read = tryRead(dir)
    assert.equal(read.error, null, `特殊族名写盘后读库不应报错：${read.error && read.error.message}`)
    assert.deepEqual(idsOf(read.store), rows.map((row) => row.id).sort(), '特殊族名不得丢行')

    const manifest = manifestOf(dir)
    assert.equal(declaredTotal(manifest), families.length)
    assert.deepEqual(
      [...new Set(manifest.buckets.map((bucket) => bucket.family))].sort(),
      [...families].sort(),
      'manifest 必须保留原始族名（不是清洗后的文件名主体）',
    )
    const index = indexOf(dir, 'ty_dev')
    assert.deepEqual(index.families.map((entry) => entry.family).sort(), [...families].sort(), '_index 必须保留原始族名')

    // 大小写不敏文件系统上 Push/push/PUSH 必须仍是 3 个文件
    const probe = path.join(dir, 'CaseProbe')
    fs.writeFileSync(probe, 'x')
    const caseInsensitive = fs.existsSync(path.join(dir, 'caseprobe'))
    fs.rmSync(probe)
    if (caseInsensitive) {
      for (const family of ['Push', 'push', 'PUSH']) {
        assert.ok(names.includes(path.basename(familyRelPath('ty_dev', family))), `大小写族名 ${family} 缺文件：${names.join(', ')}`)
      }
    }

    // manifest 丢失 → 仅凭族文件重建，族名（来自行内 family）与全部行都要回来
    fs.rmSync(manifestFile(dir))
    const rebuilt = tryRead(dir)
    assert.equal(rebuilt.error, null, `特殊族名库丢 manifest 后重建不应失败：${rebuilt.error && rebuilt.error.message}`)
    assert.deepEqual(idsOf(rebuilt.store), rows.map((row) => row.id).sort(), '重建不得丢行')
    const rebuiltManifest = manifestOf(dir)
    assert.equal(rebuiltManifest.layout, FAMILY_LAYOUT)
    assert.equal(declaredTotal(rebuiltManifest), families.length)
    assert.deepEqual(
      [...new Set(rebuiltManifest.buckets.map((bucket) => bucket.family))].sort(),
      [...families].sort(),
      '重建后 manifest 的族名集合必须与原始族名一致（来自行内 family）',
    )
    assertIndexMatchesDisk(dir, 'ty_dev', '特殊族名重建后')
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 六、单族 3 MiB 拆片 + 增量写 + 重建
 * ════════════════════════════════════════════════════════════════════════ */

test('单族 3 MiB：拆片不超 2 MiB、增量写仍拆、manifest 丢失可重建、丢一片必须报错', { timeout: 120000 }, () => {
  const dir = tempDir('engram-0270-r3-3mib-')
  try {
    const rows = []
    for (let index = 0; index < 34; index += 1) {
      rows.push({
        id: `ex_big_${index}`,
        typeId: 'ty_dev',
        typeName: '开发',
        family: '大族',
        intent: `大族第 ${index} 条`,
        action: `big ${index}`,
        note: 'n'.repeat(98000),
      })
    }
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    const names = jsonlNames(typeDir)
    assert.ok(names.length >= 2, `3 MiB 单族必须拆片，实际 ${names.length} 个文件：${names.join(', ')}`)
    assert.ok(
      names.every((name) => /^大族~[0-9a-f]{8}(\.\d+)?\.jsonl$/.test(name)),
      `分片命名应为 大族~hash[.N].jsonl，实际：${names.join(', ')}`,
    )
    for (let index = 0; index < names.length; index += 1) {
      assert.ok(names.includes(familyBase('ty_dev', '大族', index)), `缺少第 ${index} 片 ${familyBase('ty_dev', '大族', index)}：${names.join(', ')}`)
    }
    let totalBytes = 0
    for (const name of names) {
      const bytes = fs.statSync(path.join(typeDir, name)).size
      totalBytes += bytes
      assert.ok(bytes <= MAX_BUCKET_BYTES, `分片 ${name} 为 ${bytes} 字节，超过 2 MiB 上限`)
    }
    assert.ok(totalBytes > 3 * 1024 * 1024, `前置：总字节应 >3 MiB，实际 ${totalBytes}`)
    const manifest0 = manifestOf(dir)
    assert.equal(declaredTotal(manifest0), 34)
    assert.equal(manifest0.buckets.filter((bucket) => bucket.family === '大族').length, names.length, 'manifest 应登记全部 3 MiB 分片')
    assert.equal(readStore(dir).experiences.length, 34, '读路径必须跨片拼回 34 行')
    assertIndexMatchesDisk(dir, 'ty_dev', '3 MiB 初始')

    // 增量写：走 writeTypeShards 分族分支再加一行，仍须按 2 MiB 拆片
    const before = readManifest(dir)
    const extra = { id: 'ex_big_extra', typeId: 'ty_dev', typeName: '开发', family: '大族', intent: '增量一条', action: 'big extra', note: 'n'.repeat(98000) }
    const next = writeTypeShards(dir, before, {
      touchedTypeIds: ['ty_dev'],
      rowsByType: { ty_dev: [...readStore(dir).experiences, extra] },
    })
    assert.equal(next.layout, FAMILY_LAYOUT)
    assert.equal(declaredTotal(next), 35)
    const incrementalNames = jsonlNames(typeDir)
    assert.ok(incrementalNames.length >= 2, `增量写后仍应拆片，实际 ${incrementalNames.length} 个`)
    for (const name of incrementalNames) {
      assert.ok(fs.statSync(path.join(typeDir, name)).size <= MAX_BUCKET_BYTES, `增量写后分片 ${name} 超过 2 MiB`)
    }
    assert.equal(readStore(dir).experiences.length, 35, '增量写后应读到 35 行')
    assertIndexMatchesDisk(dir, 'ty_dev', '3 MiB 增量写后')

    // manifest 丢失 → 重建 35 行且族名仍是 大族
    fs.rmSync(manifestFile(dir))
    const rebuilt = tryRead(dir)
    assert.equal(rebuilt.error, null, `3 MiB 族丢 manifest 后重建失败：${rebuilt.error && rebuilt.error.message}`)
    assert.equal(rebuilt.store.experiences.length, 35, '重建不得少行')
    assert.ok(manifestOf(dir).buckets.every((bucket) => bucket.family === '大族'), '重建后族名必须仍是 大族')
    assert.equal(manifestOf(dir).buckets.length, jsonlNames(typeDir).length, '重建后 manifest 必须登记所有分片')

    // 删掉一个分片 → 必须报错；放回 → 完整
    const victim = jsonlNames(typeDir).find((name) => /\.\d+\.jsonl$/.test(name))
    assert.ok(victim !== undefined, '前置：应存在 .N 分片')
    const victimBytes = fs.readFileSync(path.join(typeDir, victim))
    fs.rmSync(path.join(typeDir, victim))
    const broken = tryRead(dir)
    assert.ok(
      broken.error !== null,
      `删掉 3 MiB 族的分片 ${victim} 后 readStore 未报错：返回 ${broken.store === null ? '-' : broken.store.experiences.length} 条；必须拒绝不完整快照。`,
    )
    fs.writeFileSync(path.join(typeDir, victim), victimBytes)
    assert.equal(readStore(dir).experiences.length, 35, '分片恢复后应完整读回 35 行')
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 七、冷档 / usage 与 library 共存
 * ════════════════════════════════════════════════════════════════════════ */

function seedLegacyWithCold(dir) {
  writeStore(dir, seedStore())
  fs.mkdirSync(path.join(dir, 'cold'), { recursive: true })
  const coldText = `${JSON.stringify({ id: 'ex_cold_1', typeId: 'ty_dev', typeName: '开发', intent: '冷档一', action: 'cold a' })}\n`
    + `${JSON.stringify({ id: 'ex_cold_2', typeId: 'ty_dev', typeName: '开发', intent: '冷档二', action: 'cold b' })}\n`
  fs.writeFileSync(path.join(dir, 'cold', '2020-a.jsonl'), coldText, 'utf8')
  const manifest = manifestOf(dir)
  manifest.cold = {
    years: [{
      year: 2020,
      count: 2,
      bytes: Buffer.byteLength(coldText, 'utf8'),
      files: [{ file: 'cold/2020-a.jsonl', count: 2, bytes: Buffer.byteLength(coldText, 'utf8') }],
    }],
  }
  fs.writeFileSync(manifestFile(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return coldText
}

test('冷档 + usage 与 library 共存：迁移与记录都不丢冷档登记、不删冷档文件，usage 可继续追加读取', () => {
  const dir = tempDir('engram-0270-r3-cold-')
  try {
    const coldText = seedLegacyWithCold(dir)
    logUsage(dir, { tool: 'engram_recall', intent: '冷档共存用法一' }, { now: new Date('2026-01-01T00:00:00Z') })
    logUsage(dir, { tool: 'engram_recall', intent: '冷档共存用法二' }, { now: new Date('2026-01-02T00:00:00Z') })

    const hotBefore = idsOf(readStore(dir))
    const coldBefore = idsOf(readColdStore(dir))
    const usageBefore = readUsage(dir, 100).length
    assert.deepEqual(coldBefore, ['ex_cold_1', 'ex_cold_2'], '前置：冷档应可读 2 条')
    assert.equal(usageBefore, 2, '前置：usage 应有 2 行')

    const migrateOut = runMigrate(dir)
    assert.match(migrateOut, /一致性校验通过/, '迁移应通过一致性校验')
    const manifest = manifestOf(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    assert.equal(manifest.cold.years.length, 1, '迁移后 manifest.cold 必须保留')
    assert.equal(manifest.cold.years[0].count, 2, '迁移后冷档条数必须保留')
    assert.equal(fs.readFileSync(path.join(dir, 'cold', '2020-a.jsonl'), 'utf8'), coldText, '迁移不得改写/删除冷档文件')
    assert.deepEqual(idsOf(readStore(dir)), hotBefore, '迁移后热档 0 丢行')
    assert.deepEqual(idsOf(readColdStore(dir)), coldBefore, '迁移后冷档仍可读 2 条')
    assert.equal(readUsage(dir, 100).length, usageBefore, '迁移不得改写 usage.jsonl')

    const rec = tryRecord(dir, { intent: '冷档共存新增', action: 'act-new', context: ['推送'], typeName: '开发' })
    assert.equal(rec.error, null, `冷档共存库记录失败：${rec.error && rec.error.message}`)
    const manifestAfter = manifestOf(dir)
    assert.equal(manifestAfter.cold.years.length, 1, 'engram_record 后 manifest.cold 必须保留')
    assert.equal(manifestAfter.cold.years[0].count, 2, 'engram_record 后冷档登记条数必须保留')
    assert.equal(fs.readFileSync(path.join(dir, 'cold', '2020-a.jsonl'), 'utf8'), coldText, 'engram_record 不得改写冷档文件')
    assert.equal(readStore(dir).experiences.length, hotBefore.length + 1, '热档应新增 1 行')
    assert.deepEqual(idsOf(readColdStore(dir)), coldBefore, 'engram_record 后冷档仍可读 2 条')
    const usageAfter = readUsage(dir, 100)
    assert.ok(usageAfter.length >= usageBefore, `记录后 usage 不应变少：迁移前 ${usageBefore} 行，现 ${usageAfter.length} 行`)
    assert.ok(usageAfter.some((row) => row && row.tool === 'engram_recall'), 'usage 里原有召回日志应保留')
  } finally {
    cleanup(dir)
  }
})

test('冷档库丢 manifest 重建：不得清空 manifest.cold（否则 cold:true 静默返回 0 条）', () => {
  const dir = tempDir('engram-0270-r3-coldlost-')
  try {
    seedLegacyWithCold(dir)
    runMigrate(dir)
    assert.deepEqual(idsOf(readColdStore(dir)), ['ex_cold_1', 'ex_cold_2'], '前置：迁移后冷档可读')

    fs.rmSync(manifestFile(dir))
    const rebuilt = tryRead(dir)
    assert.equal(rebuilt.error, null, `冷档库丢 manifest 后热档重建不应失败：${rebuilt.error && rebuilt.error.message}`)
    assert.deepEqual(idsOf(rebuilt.store), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '热档重建不得丢行')

    const manifest = manifestOf(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    const coldDirFiles = fs.readdirSync(path.join(dir, 'cold'))
    let coldAfter = []
    let coldError = null
    try {
      coldAfter = idsOf(readColdStore(dir))
    } catch (error) {
      coldError = error
    }
    const problems = []
    if (!Array.isArray(manifest.cold.years) || manifest.cold.years.length !== 1 || Number(manifest.cold.years[0].count) !== 2) {
      problems.push(
        `manifest 重建后 cold=${JSON.stringify(manifest.cold)}，期望仍登记 2020 年 2 条；`
        + `cold/ 目录仍有文件 ${coldDirFiles.join(', ')}（重建不扫描 cold，冷档登记被清空）。`,
      )
    }
    if (coldError !== null) problems.push(`重建后 readColdStore 抛错：${coldError.message}`)
    else if (JSON.stringify(coldAfter) !== JSON.stringify(['ex_cold_1', 'ex_cold_2'])) {
      problems.push(`重建后 readColdStore 返回 [${coldAfter.join(', ')}]，期望 [ex_cold_1, ex_cold_2]（冷档记录仍在盘上，不能静默读空）。`)
    }
    assert.deepEqual(problems, [], `冷档库重建后冷档不可见：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 八、存储用量口径（usage 与 library 共存）
 * ════════════════════════════════════════════════════════════════════════ */

test('存储用量必须覆盖 library/（storageUsage/storageFileCount/storageBytes 不得把族文件当成 0）', () => {
  const dir = tempDir('engram-0270-r3-storage-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const actualBytes = libraryBytes(dir)
    const actualFiles = libraryFileCount(dir)
    assert.ok(actualBytes > 0, '前置：library 下应有族文件')
    const usage = storageUsage(dir)
    const fileCount = storageFileCount(dir)
    const hotBytes = storageBytes(dir)
    const problems = []
    if (Number(usage.bucketBytes) !== actualBytes) {
      problems.push(`storageUsage.bucketBytes=${usage.bucketBytes}，library 实际 ${actualBytes} 字节（族文件未计入）`)
    }
    if (Number(usage.bucketFiles) !== actualFiles) {
      problems.push(`storageUsage.bucketFiles=${usage.bucketFiles}，library 实际 ${actualFiles} 个 .jsonl（族文件未计入）`)
    }
    const expectedTotal = Number(usage.manifestBytes) + actualBytes
    if (Number(usage.totalBytes) < expectedTotal) {
      problems.push(`storageUsage.totalBytes=${usage.totalBytes}，至少应为 manifest ${usage.manifestBytes} + library ${actualBytes} = ${expectedTotal}`)
    }
    if (Number(usage.fileCount) < 1 + actualFiles) {
      problems.push(`storageUsage.fileCount=${usage.fileCount}，至少应为 manifest 1 + 族文件 ${actualFiles} = ${1 + actualFiles}`)
    }
    if (Number(fileCount) < 1 + actualFiles) {
      problems.push(`storageFileCount=${fileCount}，至少应为 manifest 1 + 族文件 ${actualFiles} = ${1 + actualFiles}`)
    }
    if (Number(hotBytes) < actualBytes) {
      problems.push(`storageBytes=${hotBytes}，至少应覆盖 library 的 ${actualBytes} 字节`)
    }
    assert.deepEqual(problems, [], `library/ 未纳入存储用量：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 九、附带契约：engram_record 的显式 family 参数
 * ════════════════════════════════════════════════════════════════════════ */

test('engram_record 应对外声明 family 参数（代码已读 args.family，但工具参数表没有它）', () => {
  const dir = tempDir('engram-0270-r3-familyparam-')
  try {
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [] }, { layout: FAMILY_LAYOUT })
    const record = recordTool(dir)
    const parameterNames = Object.keys(record.parameters || {})
    const out = record.execute({ intent: '显式族参数', action: 'act', family: '自定义族', typeName: '开发' }, { agent: { id: 's-r3' } })
    const row = readStore(dir).experiences.find((item) => item.id === out.id)
    const problems = []
    if (!parameterNames.includes('family')) {
      problems.push(
        `engram_record 参数表缺 family（实际参数：${parameterNames.join(', ')}）；`
        + '代码在 kernel/tools.js 读取 args.family，但 JSON Schema 不声明它，'
        + '模型/严格 provider 无法传值，族键只能靠动作标签推断（计划书 §14.4.2 要求 family 可选字段）。',
      )
    }
    if (row === undefined || row.family !== '自定义族') {
      problems.push(`直接传 family 后行内 family=${row && row.family}，期望 自定义族（执行路径本身应已支持）`)
    } else if (!fs.existsSync(familyFile(dir, 'ty_dev', '自定义族'))) {
      problems.push('传 family 后没有落到对应族文件')
    }
    assert.deepEqual(problems, [], `engram_record 的显式族参数契约不完整：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})
