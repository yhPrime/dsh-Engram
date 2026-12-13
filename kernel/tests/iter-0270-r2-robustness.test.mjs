/**
 * 0.27.0 P0 分族存储 —— R2 健壮性（边界与破坏）。
 *
 * 覆盖任务书的破坏面：族文件截断/损坏/删除（重建不得静默丢行）、library 半删除、
 * manifest 损坏 JSON、10 并发 engram_record、迁移中断后重跑、大族 >2MiB 拆片与重建、
 * 空库/只有未分族、schema 2 旧库只读、族名含 emoji/超长/斜杠的全量写。
 *
 * 约定：
 *  - 所有数据目录都建在 os.tmpdir()，测试结束删除；不碰真实经验库，不改仓库内文件。
 *  - 每个断言都带「观测值 + 期望」，失败消息直接可当缺陷复现记录。
 *  - 期望口径按《计划书-标签接管检索与类型退出路由-2026-11-18》§14.5/§14.6/§14.7/§14.8：
 *      · 读路径不得静默少读（D3 口径）；`_index.json` 计数/哈希与文件不符应拒绝；
 *      · 迁移中断 → 旧桶完整可读、重跑迁移可补齐；
 *      · 并发 10 次 engram_record 不丢、不重、锁正常；
 *      · 布局切换标记 schema 3 + layout family 必须持久。
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { createTools } from '../engine.js'
import { clearStoreReadCache, readStore, writeStore } from '../store.js'
import { FAMILY_LAYOUT, familyRelPath } from '../shard-store.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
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

function familyFile(dir, typeId, family) {
  return path.join(dir, familyRelPath(typeId, family))
}

function familyBase(typeId, family) {
  return path.basename(familyRelPath(typeId, family))
}

function typeDirOf(dir, typeId) {
  return path.join(dir, 'library', typeId)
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
    return { out: recordTool(dir).execute(args, { agent: { id: 's-r2' } }), error: null }
  } catch (error) {
    return { out: null, error }
  }
}

function runMigrate(dir, extra = []) {
  return execFileSync(process.execPath, [MIGRATE, '--data-dir', dir, ...extra], { encoding: 'utf8' })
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

function emptyFamilyStore() {
  return { version: 1, types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], experiences: [] }
}

/* ════════════════════════════════════════════════════════════════════════
 * 一、族文件截断 / 损坏（manifest 仍在 → 读必须拒绝，不许半截快照）
 * ════════════════════════════════════════════════════════════════════════ */

test('族文件被截断（manifest 仍在）→ 读与记录都必须报错，且不改写 manifest/族文件', () => {
  const dir = tempDir('engram-0270-r2-truncate-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const file = familyFile(dir, 'ty_dev', '推送')
    const before = linesOf(file)
    assert.equal(before.length, 2, '前置：推送族应有 2 行')
    fs.writeFileSync(file, `${before[0]}\n`, 'utf8')
    const manifestBefore = manifestText(dir)

    const read = tryRead(dir)
    assert.ok(
      read.error !== null,
      `截断族文件后 readStore 未报错：返回 ${read.store === null ? '-' : idsOf(read.store).join(', ')} 条；`
      + `manifest 的 推送 桶 count 仍声明 ${manifestBefore.includes('推送') ? '2' : '?'}。`
      + '必须按 D3 口径拒绝不完整快照。',
    )
    assert.match(String(read.error.message), /损坏|声明|count|丢失|拒绝/, `报错应指出分片损坏/少行，实际：${read.error.message}`)
    assert.equal(manifestText(dir), manifestBefore, '拒绝时不得改写 manifest')
    assert.equal(linesOf(file).length, 1, '拒绝时不得“修复”族文件（现场必须保留）')

    const rec = tryRecord(dir, { intent: '截断后补记', action: 'git push c', context: ['推送'], typeName: '开发' })
    assert.ok(rec.error !== null, '族文件截断后 engram_record 不得继续写入（否则丢行会被新快照覆盖）')
    assert.equal(manifestText(dir), manifestBefore, 'engram_record 失败后 manifest 不得被改写')
    assert.equal(linesOf(file).length, 1, 'engram_record 失败后族文件不得被改写')
    assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), false, '失败后锁目录必须清理')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('族文件损坏（非法 JSON / 非法 UTF-8 字节）→ 报错必须带文件与行号，不静默跳过', () => {
  const cases = [
    { prefix: 'engram-0270-r2-badjson-', label: '非法 JSON', corrupt: (file) => fs.appendFileSync(file, '{"broken": ', 'utf8') },
    { prefix: 'engram-0270-r2-badutf8-', label: '非法 UTF-8', corrupt: (file) => fs.appendFileSync(file, Buffer.from([0x7b, 0xff, 0xfe, 0x0a])) },
  ]
  for (const item of cases) {
    const dir = tempDir(item.prefix)
    try {
      writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
      const file = familyFile(dir, 'ty_dev', '推送')
      item.corrupt(file)
      const manifestBefore = manifestText(dir)
      const read = tryRead(dir)
      const rows = read.store === null ? [] : idsOf(read.store)
      assert.ok(
        read.error !== null,
        `${item.label}损坏后 readStore 未报错：返回 ${rows.length} 条 [${rows.join(', ')}]；`
        + '损坏分片必须报错（带文件+行号），不能把整族当成不存在继续运行。',
      )
      const message = String(read.error.message)
      assert.match(message, /损坏|非法|UTF-8|JSON/, `${item.label}：报错应说明损坏原因，实际：${message}`)
      assert.ok(message.includes(familyBase('ty_dev', '推送')), `${item.label}：报错应带出文件路径，实际：${message}`)
      assert.match(message, /第 \d+ 行/, `${item.label}：报错应带出行号，实际：${message}`)
      assert.equal(manifestText(dir), manifestBefore, `${item.label}：拒绝时不得改写 manifest`)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 二、library 半删除（数据文件被删必须拒绝；只删索引元数据应可读）
 * ════════════════════════════════════════════════════════════════════════ */

test('library 半删除：删族文件 / 删整个分类目录 → 读必须拒绝，随后记录不得覆盖现场', () => {
  const dirA = tempDir('engram-0270-r2-halfA-')
  const dirB = tempDir('engram-0270-r2-halfB-')
  try {
    writeStore(dirA, seedStore(), { layout: FAMILY_LAYOUT })
    const beforeA = manifestText(dirA)
    fs.rmSync(familyFile(dirA, 'ty_dev', '推送'))
    const readA = tryRead(dirA)
    assert.ok(
      readA.error !== null,
      `删掉 推送 族文件后 readStore 未报错：返回 ${readA.store === null ? '-' : idsOf(readA.store).join(', ')} 条。`
      + '登记存在但文件不在，必须拒绝（否则下一次写盘会把丢行写死）。',
    )
    assert.equal(manifestText(dirA), beforeA, '拒绝时不得改写 manifest')

    const recA = tryRecord(dirA, { intent: '半删后补记 A', action: 'git push x', context: ['推送'], typeName: '开发' })
    assert.ok(recA.error !== null, '族文件缺失时 engram_record 必须失败，不得用不完整快照覆盖')
    assert.equal(manifestText(dirA), beforeA, 'engram_record 失败后 manifest 不得被改写')
    assert.equal(fs.existsSync(path.join(dirA, 'exp-lib.json.lock')), false, '失败后锁目录必须清理')

    // 整个分类目录被删（连同 _index/_type）同样必须拒绝
    writeStore(dirB, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
      experiences: [
        ...seedStore().experiences,
        { id: 'ex_office', typeId: 'ty_office', typeName: '办公', family: '编写', intent: '办公经验', action: '写文档' },
      ],
    }, { layout: FAMILY_LAYOUT })
    const beforeB = manifestText(dirB)
    fs.rmSync(typeDirOf(dirB, 'ty_office'), { recursive: true, force: true })
    const readB = tryRead(dirB)
    assert.ok(
      readB.error !== null,
      `删掉整个 library/ty_office 目录后 readStore 未报错：返回 ${readB.store === null ? '-' : idsOf(readB.store).join(', ')} 条；`
      + '整个分类目录缺失也必须拒绝，不能只读剩下的类型。',
    )
    assert.equal(manifestText(dirB), beforeB, '拒绝时不得改写 manifest')
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true })
    fs.rmSync(dirB, { recursive: true, force: true })
  }
})

test('library 只丢索引元数据（_index.json / _type.json 删除）→ 读仍然完整，不算数据损坏', () => {
  const dir = tempDir('engram-0270-r2-metaonly-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    fs.rmSync(path.join(typeDirOf(dir, 'ty_dev'), '_index.json'))
    fs.rmSync(path.join(typeDirOf(dir, 'ty_dev'), '_type.json'))
    const read = tryRead(dir)
    assert.equal(read.error, null, `只删索引元数据不应让读库失败：${read.error && read.error.message}`)
    assert.deepEqual(idsOf(read.store), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '族文件完整时行不得少读')
    assert.equal(fs.existsSync(path.join(dir, 'library', 'ty_dev', '_index.json')), false, '只读路径不应擅自重建索引文件')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 三、manifest 损坏 JSON / 丢失（重建的“声明核对”是硬约束）
 * ════════════════════════════════════════════════════════════════════════ */

test('manifest 损坏 JSON（族文件完整）→ 自愈成 schema 3 + family，0 丢行，类型名从 _type.json 恢复', () => {
  const dir = tempDir('engram-0270-r2-corruptmanifest-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    fs.writeFileSync(manifestFile(dir), '{"schema": 3, "layout": "fam', 'utf8')
    const read = tryRead(dir)
    assert.equal(read.error, null, `manifest 损坏但族文件完整时不应读空：${read.error && read.error.message}`)
    assert.deepEqual(idsOf(read.store), ['ex_push_a', 'ex_push_b', 'ex_unfiled'])
    const rebuilt = manifestOf(dir)
    assert.equal(rebuilt.schema, 3)
    assert.equal(rebuilt.layout, FAMILY_LAYOUT)
    assert.equal(declaredTotal(rebuilt), 3)
    assert.equal(rebuilt.types.find((type) => type.id === 'ty_dev').name, '开发', '类型名应从 _type.json 恢复')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('manifest 损坏 JSON + 族文件被删 → 必须拒绝重建，不得静默丢行（_index.json 仍声明该族）', () => {
  const dir = tempDir('engram-0270-r2-corruptmanifest-lost-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const indexBefore = indexOf(dir, 'ty_dev')
    const pushEntry = indexBefore.families.find((entry) => entry.family === '推送')
    assert.equal(pushEntry.count, 2, '前置：_index.json 声明 推送 族 2 行')
    fs.rmSync(familyFile(dir, 'ty_dev', '推送'))
    fs.writeFileSync(manifestFile(dir), '{"schema": 3, "layout": "fam', 'utf8')

    const read = tryRead(dir)
    const rows = read.store === null ? [] : idsOf(read.store)
    // 拒绝重建后 manifest 可能是原来的坏文件、也可能不存在：只做容错读取，不假设它可解析。
    let after = null
    try { after = manifestOf(dir) } catch { after = null }
    assert.ok(
      read.error !== null,
      `manifest 损坏 + 族文件缺失后 readStore 未报错：返回 ${rows.length} 条 [${rows.join(', ')}]；`
      + `_index.json 仍声明 推送 族 count=${pushEntry.count}（bytes=${pushEntry.bytes}）。`
      + `重建后的 manifest 桶=${JSON.stringify(after === null ? null : after.buckets.map((bucket) => [path.basename(bucket.file), bucket.count]))}。`
      + '族文件缺失必须像旧布局 D3 一样拒绝（或用 _index 声明核对），不能把丢行写成新事实。',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('manifest 丢失 + 族文件被截断（合法 JSON 少一行）→ 重建不得把丢行当成事实（_index 声明 count=2）', () => {
  const dir = tempDir('engram-0270-r2-truncate-rebuild-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const file = familyFile(dir, 'ty_dev', '推送')
    const lines = linesOf(file)
    fs.writeFileSync(file, `${lines[0]}\n`, 'utf8')
    const indexBefore = indexOf(dir, 'ty_dev')
    const pushEntry = indexBefore.families.find((entry) => entry.family === '推送')
    assert.equal(pushEntry.count, 2, '前置：_index.json 声明 推送 族 2 行')
    fs.rmSync(manifestFile(dir))

    const read = tryRead(dir)
    const rows = read.store === null ? [] : idsOf(read.store)
    // 拒绝重建后 manifest 已被删除、不会重新生成：容错读取，不能假设它存在。
    let after = null
    try { after = manifestOf(dir) } catch { after = null }
    const pushAfter = after === null ? undefined : after.buckets.find((bucket) => bucket.family === '推送')
    assert.ok(
      read.error !== null || rows.length === 3,
      `manifest 丢失后读到了不完整快照：返回 ${rows.length} 条 [${rows.join(', ')}]（原 3 条）；`
      + `_index.json 声明 推送 族 count=${pushEntry.count}，实际文件 ${linesOf(file).length} 行；`
      + `新 manifest 里 推送 桶 count=${pushAfter === undefined ? '整桶消失' : pushAfter.count}。`
      + '重建必须核对 _index.json 声明，少行要报错，不能把丢行写成新事实。',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('manifest 丢失 + 族文件里一行非法 JSON → 整族不得被静默跳过', () => {
  const dir = tempDir('engram-0270-r2-corrupt-rebuild-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const file = familyFile(dir, 'ty_dev', '推送')
    fs.appendFileSync(file, '{"broken": ', 'utf8')
    fs.rmSync(manifestFile(dir))

    const read = tryRead(dir)
    const rows = read.store === null ? [] : idsOf(read.store)
    // 拒绝重建后 manifest 已被删除、不会重新生成：容错读取。
    let after = null
    try { after = manifestOf(dir) } catch { after = null }
    const families = after === null ? [] : after.buckets.map((bucket) => bucket.family)
    assert.ok(
      read.error !== null,
      `manifest 丢失 + 族文件损坏后 readStore 静默返回 ${rows.length} 条 [${rows.join(', ')}]（原 3 条）；`
      + `新 manifest 只剩族 [${families.join(', ')}]，损坏的 推送 族整族消失（文件仍在：${fs.existsSync(file)}）。`
      + '扫描族文件时的读取错误必须抛出（带文件+行号），不能 catch 后 continue。',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('旧库 + 迁移残留 library（空壳 / 半份）+ manifest 损坏 → 不得把完整 buckets 判丢', () => {
  const emptyShell = tempDir('engram-0270-r2-branch-empty-')
  const halfCopy = tempDir('engram-0270-r2-branch-half-')
  const migrated = tempDir('engram-0270-r2-branch-src-')
  try {
    // A：schema 2 旧库 + 一个空的 library/ty_dev 目录（迁移中断/手工清理的残留）+ manifest 损坏
    writeStore(emptyShell, seedStore())
    const bucketFiles = fs.readdirSync(path.join(emptyShell, 'buckets')).filter((name) => name.endsWith('.jsonl'))
    assert.ok(bucketFiles.length > 0, '前置：旧布局应有 buckets/*.jsonl')
    fs.mkdirSync(path.join(emptyShell, 'library', 'ty_dev'), { recursive: true })
    fs.writeFileSync(manifestFile(emptyShell), '{"schema": 2, "buck', 'utf8')

    const problems = []
    const readA = tryRead(emptyShell)
    const rowsA = readA.store === null ? [] : idsOf(readA.store)
    const manifestA = readA.error === null ? manifestOf(emptyShell) : null
    if (!(readA.error !== null || rowsA.length === 3)) {
      problems.push(
        `空 library 壳：旧 buckets 里明明有 3 行（${bucketFiles.join(', ')}），readStore 却返回 ${rowsA.length} 条 [${rowsA.join(', ')}]，`
        + `并把 manifest 重写成 schema=${manifestA === null ? '未写' : manifestA.schema}/layout=${manifestA === null ? '-' : manifestA.layout}。`,
      )
    }

    // B：schema 2 旧库 + 半份 library（只拷了 未分族 族文件）+ manifest 损坏
    writeStore(halfCopy, seedStore())
    writeStore(migrated, seedStore())
    runMigrate(migrated)
    fs.mkdirSync(path.join(halfCopy, 'library', 'ty_dev'), { recursive: true })
    fs.copyFileSync(
      familyFile(migrated, 'ty_dev', '未分族'),
      familyFile(halfCopy, 'ty_dev', '未分族'),
    )
    fs.writeFileSync(manifestFile(halfCopy), '{"schema": 2, "buck', 'utf8')

    const readB = tryRead(halfCopy)
    const rowsB = readB.store === null ? [] : idsOf(readB.store)
    const manifestB = readB.error === null ? manifestOf(halfCopy) : null
    if (!(readB.error !== null || rowsB.length === 3)) {
      problems.push(
        `半迁移（只拷了 未分族）：readStore 返回 ${rowsB.length} 条 [${rowsB.join(', ')}]（旧库 3 条），`
        + `manifest 被重写成 schema=${manifestB === null ? '未写' : manifestB.schema}/layout=${manifestB === null ? '-' : manifestB.layout}，`
        + `旧 buckets 仍在（${fs.readdirSync(path.join(halfCopy, 'buckets')).filter((name) => name.endsWith('.jsonl')).join(', ')}）。`,
      )
    }
    assert.deepEqual(
      problems,
      [],
      `迁移残留 library + manifest 损坏时不得把完整 buckets 判丢：\n- ${problems.join('\n- ')}`
      + '\n布局判定不能按“library 目录存在”就丢掉完整 buckets（应核对旧 buckets 声明或拒绝重建）。',
    )
  } finally {
    fs.rmSync(emptyShell, { recursive: true, force: true })
    fs.rmSync(halfCopy, { recursive: true, force: true })
    fs.rmSync(migrated, { recursive: true, force: true })
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 四、读缓存与重复 id（外部改动 / 合并事故）
 * ════════════════════════════════════════════════════════════════════════ */

test('读缓存：族文件被外部删除 / 追加后，readStore({cache:true}) 必须与无缓存路径一致', () => {
  const deleted = tempDir('engram-0270-r2-cache-del-')
  const appended = tempDir('engram-0270-r2-cache-add-')
  try {
    writeStore(deleted, seedStore(), { layout: FAMILY_LAYOUT })
    clearStoreReadCache(deleted)
    const warm = readStore(deleted, { cache: true })
    assert.deepEqual(idsOf(warm), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '前置：预热缓存读到 3 行')
    const problems = []
    fs.rmSync(familyFile(deleted, 'ty_dev', '推送'))
    const cachedAfterDelete = tryRead(deleted, { cache: true })
    const uncachedAfterDelete = tryRead(deleted)
    if (cachedAfterDelete.error === null) {
      problems.push(
        `族文件被外部删除后，readStore({cache:true}) 仍返回 ${cachedAfterDelete.store.experiences.length} 条旧数据`
        + `（无缓存路径：${uncachedAfterDelete.error === null ? '未报错' : '报错'}）。`,
      )
    }

    writeStore(appended, seedStore(), { layout: FAMILY_LAYOUT })
    clearStoreReadCache(appended)
    readStore(appended, { cache: true })
    fs.appendFileSync(
      familyFile(appended, 'ty_dev', '推送'),
      `${JSON.stringify({ id: 'ex_external', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '外部追加' })}\n`,
      'utf8',
    )
    const cachedAfterAppend = readStore(appended, { cache: true })
    if (cachedAfterAppend.experiences.length !== 4) {
      problems.push(
        `族文件外部追加一行后，readStore({cache:true}) 仍返回 ${cachedAfterAppend.experiences.length} 条旧数据（应 4 条）。`,
      )
    }
    assert.deepEqual(
      problems,
      [],
      `缓存指纹漏了 library/ 下的族文件，外部删除/追加都不会让缓存失效：\n- ${problems.join('\n- ')}`
      + '\n旧布局的 buckets/ 是在 storageFingerprint 里的，分族布局的 library/ 也必须纳入。',
    )
    clearStoreReadCache()
  } finally {
    fs.rmSync(deleted, { recursive: true, force: true })
    fs.rmSync(appended, { recursive: true, force: true })
  }
})

test('同 id 副本（跨族文件）→ 读只算一条，但不得每次读都自愈重写 manifest', async () => {
  const dir = tempDir('engram-0270-r2-dup-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const pushFile = familyFile(dir, 'ty_dev', '推送')
    const firstRow = JSON.parse(linesOf(pushFile)[0])
    fs.writeFileSync(
      familyFile(dir, 'ty_dev', '提交'),
      `${JSON.stringify({ ...firstRow, family: '提交' })}\n`,
      'utf8',
    )
    const read1 = tryRead(dir)
    assert.equal(read1.error, null, `同 id 副本不应让读库失败：${read1.error && read1.error.message}`)
    assert.equal(
      read1.store.experiences.length,
      3,
      `同 id 副本应只算一条（读回 ${read1.store.experiences.length} 条，应为 3）`,
    )

    const manifest = manifestFile(dir)
    const mtime1 = fs.statSync(manifest).mtimeMs
    await new Promise((resolve) => setTimeout(resolve, 40))
    const read2 = tryRead(dir)
    assert.equal(read2.error, null)
    const mtime2 = fs.statSync(manifest).mtimeMs
    const after = manifestOf(dir)
    const problems = []
    if (mtime2 !== mtime1) {
      problems.push(
        `第二次读又把 manifest 重写了一遍（mtime ${mtime1} → ${mtime2}）；本次读到 ${read2.store.experiences.length} 条，`
        + `manifest 声明 ${declaredTotal(after)} 行、duplicates=${String(after.duplicates)}。`
        + '声明数与去重后条数永远对不上 → 每次读都触发自愈写盘（只读盘会报错、提示段缓存永远失效）。',
      )
    }
    if (!(Number(after.duplicates) > 0)) {
      problems.push(
        `重建时看到同 id 多份，但 family 重建没写 duplicates 标记（实际 ${String(after.duplicates)}）；`
        + 'R6-D2 的“退慢路径收敛副本”因此不会生效。',
      )
    }
    assert.deepEqual(problems, [], `同 id 副本导致读路径反复自愈：\n- ${problems.join('\n- ')}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 五、并发 / 迁移中断
 * ════════════════════════════════════════════════════════════════════════ */

test('并发 10 进程 engram_record（跨 2 类型 × 3 族）→ 不丢、不重、锁清理、索引与 manifest 一致', { timeout: 180000 }, async () => {
  const dir = tempDir('engram-0270-r2-concurrent-')
  const childDir = tempDir('engram-0270-r2-concurrent-child-')
  try {
    writeStore(dir, emptyFamilyStore(), { layout: FAMILY_LAYOUT })
    const engineUrl = pathToFileURL(path.join(ROOT, 'kernel', 'engine.js')).href
    const child = path.join(childDir, 'record.mjs')
    fs.writeFileSync(child, `
import { createTools } from ${JSON.stringify(engineUrl)}
const [dataDir, index] = process.argv.slice(2)
const tools = createTools({ dataDir, sessionsRoot: dataDir + '/sessions' }, (definition) => definition)
const record = tools.find((tool) => tool.name === 'engram_record')
const typeName = Number(index) % 2 === 0 ? '开发' : '办公'
const action = ['git push', '提交代码', '校验构建'][Number(index) % 3]
try {
  const out = record.execute({ intent: 'R2 并发第' + index + '条', action, context: [action], typeName }, { agent: { id: 's' + index } })
  console.log(JSON.stringify({ ok: true, id: String(out.id), typeName }))
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: String(error && error.message) }))
}
`, 'utf8')

    const runs = []
    for (let index = 0; index < 10; index += 1) {
      runs.push(new Promise((resolve) => {
        const childProcess = spawn(process.execPath, [child, dir, String(index)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        let out = ''
        let err = ''
        childProcess.stdout.on('data', (chunk) => { out += chunk })
        childProcess.stderr.on('data', (chunk) => { err += chunk })
        childProcess.on('close', (code) => resolve({ code, out: out.trim(), err: err.trim().slice(0, 300) }))
      }))
    }
    const results = await Promise.all(runs)
    const badExit = results.filter((item) => item.code !== 0)
    assert.deepEqual(badExit, [], `并发进程异常退出：${JSON.stringify(badExit)}`)
    const receipts = results.map((item) => JSON.parse(item.out))
    assert.ok(receipts.every((item) => item.ok === true), `并发 engram_record 有失败：${JSON.stringify(receipts.filter((item) => item.ok !== true))}`)
    const receiptIds = receipts.map((item) => String(item.id))
    assert.equal(new Set(receiptIds).size, 10, '每条记录应拿到不同 id')

    const store = readStore(dir)
    assert.deepEqual(idsOf(store), [...receiptIds].sort(), '读回的行集合必须与 10 个回执一一对应（不丢不重）')
    const manifest = manifestOf(dir)
    assert.equal(manifest.schema, 3)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(declaredTotal(manifest), 10, `manifest 声明总数应为 10，实际 ${declaredTotal(manifest)}`)

    // 每个分类的 _index 计数必须与族文件实际行数一致
    for (const typeId of fs.readdirSync(path.join(dir, 'library'))) {
      const typeDir = typeDirOf(dir, typeId)
      const index = indexOf(dir, typeId)
      const entries = index.families
      const sum = entries.reduce((total, entry) => total + (Number(entry.count) || 0), 0)
      assert.equal(sum, index.total, `${typeId}/_index.json 的 families 计数和 ${sum} 与 total ${index.total} 不一致`)
      for (const entry of entries) {
        const file = path.join(dir, entry.file)
        assert.ok(fs.existsSync(file), `${typeId}/_index.json 登记的 ${entry.file} 不存在`)
        assert.equal(linesOf(file).length, Number(entry.count), `${entry.file} 行数与 _index 声明不一致`)
      }
      assert.equal(
        jsonlNames(typeDir).length,
        entries.length,
        `${typeId} 目录里的族文件数 ${jsonlNames(typeDir).length} 与 _index 登记数 ${entries.length} 不一致`,
      )
    }
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), false, '分族布局写入不得生成 buckets/')
    assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), false, '锁目录应在写完后清掉')
    const leftovers = []
    for (const typeId of fs.readdirSync(path.join(dir, 'library'))) {
      for (const name of fs.readdirSync(typeDirOf(dir, typeId))) {
        if (name.endsWith('.tmp')) leftovers.push(`${typeId}/${name}`)
      }
    }
    assert.deepEqual(leftovers, [], `并发后不应残留 *.tmp：${leftovers.join(', ')}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(childDir, { recursive: true, force: true })
  }
})

test('迁移中断（旧 manifest + 半份 library + 陈旧族文件/临时文件）→ 旧桶完整可读，重跑迁移补齐并清理', () => {
  const dir = tempDir('engram-0270-r2-migrate-interrupt-')
  const migrated = tempDir('engram-0270-r2-migrate-src-')
  try {
    writeStore(dir, seedStore())
    const oldManifest = manifestText(dir)
    writeStore(migrated, seedStore())
    runMigrate(migrated)

    // 模拟 kill：library 只拷进去半份（缺 推送 族），并留下一个不属于任何行的陈旧族文件与陈旧 tmp
    const dst = typeDirOf(dir, 'ty_dev')
    fs.mkdirSync(dst, { recursive: true })
    fs.copyFileSync(familyFile(migrated, 'ty_dev', '未分族'), familyFile(dir, 'ty_dev', '未分族'))
    fs.writeFileSync(path.join(dst, '陈旧族~deadbeef.jsonl'), `${JSON.stringify({ id: 'ex_stale', typeId: 'ty_dev', family: '陈旧族' })}\n`, 'utf8')
    const staleTemp = path.join(dst, `${familyBase('ty_dev', '推送')}.deadbeef.tmp`)
    fs.writeFileSync(staleTemp, '{"partial":', 'utf8')
    const old = new Date(Date.now() - 20 * 60 * 1000)
    fs.utimesSync(staleTemp, old, old)
    fs.writeFileSync(manifestFile(dir), oldManifest, 'utf8')

    const half = tryRead(dir)
    assert.equal(half.error, null, `半迁移状态（旧 manifest 仍在）读库不应报错：${half.error && half.error.message}`)
    assert.deepEqual(idsOf(half.store), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '旧 manifest 完整时应读旧 buckets 全部 3 行')

    const output = runMigrate(dir)
    assert.match(output, /一致性校验通过/, '重跑迁移应通过一致性校验')
    const after = readStore(dir)
    assert.deepEqual(idsOf(after), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '重跑迁移后必须 0 丢行')
    const manifest = manifestOf(dir)
    assert.equal(manifest.schema, 3)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(declaredTotal(manifest), 3)
    const names = jsonlNames(dst)
    assert.deepEqual(
      names,
      [familyBase('ty_dev', '推送'), familyBase('ty_dev', '未分族')].sort(),
      `重跑迁移应补齐 推送 族并清掉陈旧族文件，实际文件：${names.join(', ')}`,
    )
    assert.equal(fs.existsSync(staleTemp), false, '重跑迁移应清掉崩溃残留的 *.tmp')
    assert.equal(fs.existsSync(path.join(dst, '陈旧族~deadbeef.jsonl')), false, '不属于任何行的陈旧族文件应被清掉')
    const index = indexOf(dir, 'ty_dev')
    assert.equal(index.families.reduce((sum, entry) => sum + entry.count, 0), 3, '_index 计数应为 3')
    assert.equal(index.unfiled, 1, '_index 的 unfiled 应为 1')

    // 旧 buckets 按计划书 §14.7 保留（回退用），迁移不删
    const buckets = fs.readdirSync(path.join(dir, 'buckets')).filter((name) => name.endsWith('.jsonl'))
    assert.ok(buckets.length > 0, '旧 buckets 应保留一个版本周期')

    // 再次迁移幂等：族文件字节不变
    const bytesBefore = new Map(names.map((name) => [name, fs.readFileSync(path.join(dst, name)).toString('base64')]))
    runMigrate(dir)
    for (const name of names) {
      assert.equal(fs.readFileSync(path.join(dst, name)).toString('base64'), bytesBefore.get(name), `二次迁移不应改写 ${name}`)
    }
    assert.equal(readStore(dir).experiences.length, 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(migrated, { recursive: true, force: true })
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 六、大族拆片（> 2 MiB）与重建
 * ════════════════════════════════════════════════════════════════════════ */

test('大族 > 2 MiB：拆片、manifest/_index 丢失重建、丢一片必须报错、缩族清理陈旧分片', () => {
  const dir = tempDir('engram-0270-r2-bigfamily-')
  try {
    const rows = []
    for (let index = 0; index < 30; index += 1) {
      rows.push({ id: `ex_big_${index}`, typeId: 'ty_dev', typeName: '开发', family: '大族', intent: `大族第 ${index} 条`, note: 'x'.repeat(90000) })
    }
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    const initialNames = jsonlNames(typeDir)
    assert.ok(initialNames.length >= 2, `前置：单族 > 2 MiB 应拆片，实际 ${initialNames.length} 个文件`)
    assert.ok(
      initialNames.every((name) => name.startsWith('大族~') && /^大族~[0-9a-f]{8}(\.\d+)?\.jsonl$/.test(name)),
      `分片命名应为 大族~hash[.N].jsonl，实际：${initialNames.join(', ')}`,
    )
    const manifest0 = manifestOf(dir)
    assert.equal(declaredTotal(manifest0), rows.length)
    assert.ok(manifest0.buckets.every((bucket) => bucket.family === '大族'), '拆片桶的 family 必须是 大族')
    const index0 = indexOf(dir, 'ty_dev')
    assert.equal(index0.families.length, initialNames.length, '_index 应登记全部分片')
    assert.equal(index0.families.reduce((sum, entry) => sum + entry.count, 0), rows.length)

    // manifest 丢失 → 从 library/ 重建，族名与总数不变
    fs.rmSync(manifestFile(dir))
    const rebuilt = readStore(dir)
    assert.equal(rebuilt.experiences.length, rows.length, 'manifest 丢失后重建不能少行')
    const manifest1 = manifestOf(dir)
    assert.equal(declaredTotal(manifest1), rows.length)
    assert.ok(
      manifest1.buckets.every((bucket) => bucket.family === '大族'),
      `重建后分片桶的 family 被写成 ${JSON.stringify(manifest1.buckets.map((bucket) => bucket.family))}（行内 family 仍是 大族）`,
    )

    // 缩族到 3 条 → 陈旧 .1 分片必须删掉
    const keep = rows.slice(0, 3)
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: keep }, { layout: FAMILY_LAYOUT })
    const shrunkNames = jsonlNames(typeDir)
    assert.deepEqual(shrunkNames, [familyBase('ty_dev', '大族')], `缩族后应只剩 1 个分片，实际：${shrunkNames.join(', ')}`)
    assert.equal(readStore(dir).experiences.length, 3)
    assert.equal(declaredTotal(manifestOf(dir)), 3)

    // 再写回 30 条 → 重新拆 2 片；删掉第 2 片 → 读必须报错，恢复该片后必须完整
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const splitNames = jsonlNames(typeDir)
    assert.ok(splitNames.length >= 2, '恢复 30 条后应重新拆片')
    const secondShard = splitNames.find((name) => /\.\d+\.jsonl$/.test(name))
    assert.ok(secondShard !== undefined, `前置：应存在 .N 分片，实际：${splitNames.join(', ')}`)
    const shardBytes = fs.readFileSync(path.join(typeDir, secondShard))
    fs.rmSync(path.join(typeDir, secondShard))
    const broken = tryRead(dir)
    assert.ok(
      broken.error !== null,
      `删掉大族分片（${secondShard}）后 readStore 未报错：返回 ${broken.store === null ? '-' : broken.store.experiences.length} 条；必须拒绝不完整快照。`,
    )

    // 把分片放回去（模拟从备份恢复）→ 读必须重新完整
    fs.writeFileSync(path.join(typeDir, secondShard), shardBytes)
    assert.equal(readStore(dir).experiences.length, rows.length, '恢复分片后应能完整读回 30 条')
    // 再丢 _index + manifest → 仅靠文件名也要重建出 大族 与 30 行
    fs.rmSync(path.join(typeDir, '_index.json'))
    fs.rmSync(manifestFile(dir))
    const noIndex = readStore(dir)
    assert.equal(noIndex.experiences.length, rows.length)
    assert.ok(
      manifestOf(dir).buckets.every((bucket) => bucket.family === '大族'),
      '没有 _index.json 时，分片族名仍应从文件名反推为 大族（剥掉 ~hash 与 .N）',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 七、空库 / 只有未分族
 * ════════════════════════════════════════════════════════════════════════ */

test('空库 / 只有未分族：空库可读写；仅未分族库丢 manifest 后仍可读并继续写', () => {
  const empty = tempDir('engram-0270-r2-empty-')
  const unfiled = tempDir('engram-0270-r2-unfiled-')
  try {
    writeStore(empty, emptyFamilyStore(), { layout: FAMILY_LAYOUT })
    const emptyManifest = manifestOf(empty)
    assert.equal(emptyManifest.schema, 3)
    assert.equal(emptyManifest.layout, FAMILY_LAYOUT)
    assert.equal(emptyManifest.buckets.length, 0)
    // 修复后：空分族库也保留 library/ 根作为布局标记（否则丢 manifest 后退回 schema 2），但不得建类型目录。
    assert.equal(fs.existsSync(path.join(empty, 'library')), true, '空分族库应保留 library/ 作为布局标记')
    // 0.27 档案柜口径：types 里声明的分类可有空目录，但不得有族文件。
    for (const typeId of fs.readdirSync(path.join(empty, 'library'))) {
      assert.deepEqual(fs.readdirSync(path.join(empty, 'library', typeId)).filter((name) => name.endsWith('.jsonl')), [], '空库不得有族文件')
    }
    assert.equal(readStore(empty).experiences.length, 0)

    const emptyRec = tryRecord(empty, { intent: '空库第一条', action: 'git push empty', context: ['推送'], typeName: '开发' })
    assert.equal(emptyRec.error, null, `空库记录失败：${emptyRec.error && emptyRec.error.message}`)
    assert.equal(readStore(empty).experiences.length, 1)
    const recordedType = readStore(empty).types.find((type) => type.name === '开发')
    assert.ok(recordedType !== undefined, '记录后应创建「开发」类型')
    assert.ok(fs.existsSync(familyFile(empty, recordedType.id, '推送')), '空库记录后应落分族文件')

    // 只有未分族：3 行全部无族键
    writeStore(unfiled, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [
        { id: 'ex_u1', typeId: 'ty_dev', typeName: '开发', intent: '无动作标签一', action: '写文档', context: [] },
        { id: 'ex_u2', typeId: 'ty_dev', typeName: '开发', intent: '无动作标签二', action: '整理资料', context: [] },
        { id: 'ex_u3', typeId: 'ty_dev', typeName: '开发', intent: '无动作标签三', action: '做记录', context: [] },
      ],
    }, { layout: FAMILY_LAYOUT })
    assert.deepEqual(jsonlNames(typeDirOf(unfiled, 'ty_dev')), [familyBase('ty_dev', '未分族')])
    assert.equal(indexOf(unfiled, 'ty_dev').unfiled, 3)
    fs.rmSync(manifestFile(unfiled))
    const back = readStore(unfiled)
    assert.deepEqual(idsOf(back), ['ex_u1', 'ex_u2', 'ex_u3'], '仅未分族库丢 manifest 后重建不得少行')
    assert.equal(manifestOf(unfiled).layout, FAMILY_LAYOUT)
    const appended = tryRecord(unfiled, { intent: '未分族追加一条', action: '记一条', context: [], typeName: '开发' })
    assert.equal(appended.error, null, `仅未分族库追加记录失败：${appended.error && appended.error.message}`)
    assert.equal(readStore(unfiled).experiences.length, 4)
    assert.deepEqual(jsonlNames(typeDirOf(unfiled, 'ty_dev')), [familyBase('ty_dev', '未分族')])
    assert.equal(linesOf(familyFile(unfiled, 'ty_dev', '未分族')).length, 4)
  } finally {
    fs.rmSync(empty, { recursive: true, force: true })
    fs.rmSync(unfiled, { recursive: true, force: true })
  }
})

test('空库丢 manifest 后再记录 → 布局不得从 family/schema3 静默退回 schema 2', () => {
  const dir = tempDir('engram-0270-r2-empty-lostman-')
  try {
    writeStore(dir, emptyFamilyStore(), { layout: FAMILY_LAYOUT })
    assert.equal(manifestOf(dir).layout, FAMILY_LAYOUT, '前置：空库已切到 family')
    fs.rmSync(manifestFile(dir))
    assert.equal(readStore(dir).experiences.length, 0)

    const rec = tryRecord(dir, { intent: '空库丢 manifest 后第一条', action: 'git push x', context: ['推送'], typeName: '开发' })
    assert.equal(rec.error, null, `空库丢 manifest 后记录失败：${rec.error && rec.error.message}`)
    assert.equal(readStore(dir).experiences.length, 1, '记录本身不得丢')
    const manifest = manifestOf(dir)
    assert.equal(
      manifest.layout,
      FAMILY_LAYOUT,
      `空库 manifest 丢失后记录把布局退回 schema=${manifest.schema}/layout=${String(manifest.layout)}，`
      + `并生成 buckets/=${fs.existsSync(path.join(dir, 'buckets'))}、library/=${fs.existsSync(path.join(dir, 'library'))}；`
      + 'schema 3 + layout family 是 0.27 的切换标记，丢失 manifest 时空库应保持该布局（或持久化布局标记）。',
    )
    assert.equal(manifest.schema, 3)
    // 空库丢 manifest 后类型元数据（只在 manifest 里）会丢，记录按 typeName 新建类型；
    // 这里只要求布局不退回旧桶：library/ 下必须有类型目录和族文件，且没有 buckets/。
    const libraryRoot = path.join(dir, 'library')
    assert.ok(fs.existsSync(libraryRoot), '应继续写 library/ 分族布局')
    const typeDirs = fs.readdirSync(libraryRoot).filter((name) => fs.statSync(path.join(libraryRoot, name)).isDirectory())
    assert.ok(typeDirs.length >= 1, `记录后 library/ 下应有类型目录，实际：${JSON.stringify(typeDirs)}`)
    const familyFiles = typeDirs.flatMap((typeId) => jsonlNames(path.join(libraryRoot, typeId)))
    assert.equal(familyFiles.length, 1, '新记录应落进族文件')
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), false, '不得退回 buckets/ 旧布局')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 八、schema 2 旧库只读
 * ════════════════════════════════════════════════════════════════════════ */

test('schema 2 旧库只读：读/缓存/记录都不切布局、不改旧 manifest 与 buckets；丢 manifest 仍重建为旧布局', () => {
  const dir = tempDir('engram-0270-r2-schema2-')
  try {
    writeStore(dir, seedStore())
    const before = manifestOf(dir)
    assert.equal(before.schema, 2, '前置：未迁移旧库应是 schema 2')
    assert.equal(before.layout, undefined)
    const manifestBytes = manifestText(dir)
    const bucketDir = path.join(dir, 'buckets')
    const bucketBytes = new Map(fs.readdirSync(bucketDir).filter((name) => name.endsWith('.jsonl')).map((name) => [name, fs.readFileSync(path.join(bucketDir, name)).toString('base64')]))

    assert.deepEqual(idsOf(readStore(dir)), ['ex_push_a', 'ex_push_b', 'ex_unfiled'])
    clearStoreReadCache(dir)
    assert.deepEqual(idsOf(readStore(dir, { cache: true })), ['ex_push_a', 'ex_push_b', 'ex_unfiled'])
    clearStoreReadCache(dir)

    assert.equal(manifestText(dir), manifestBytes, '只读路径不得改写旧 manifest')
    for (const [name, base64] of bucketBytes) {
      assert.equal(fs.readFileSync(path.join(bucketDir, name)).toString('base64'), base64, `只读路径不得改写旧分片 ${name}`)
    }
    assert.equal(fs.existsSync(path.join(dir, 'library')), false, '未迁移旧库不应凭空出现 library/')

    const rec = tryRecord(dir, { intent: '旧库新增一条推送', action: 'git push legacy', context: ['推送'], typeName: '开发' })
    assert.equal(rec.error, null, `旧库记录失败：${rec.error && rec.error.message}`)
    assert.equal(manifestOf(dir).schema, 2, '旧库记录后不得自动切到 schema 3（布局切换只由迁移显式触发）')
    assert.equal(fs.existsSync(path.join(dir, 'library')), false, '旧库记录不得写 library/')

    // manifest 丢失：重建应保持旧布局（buckets），而不是趁重建切到 family
    fs.rmSync(manifestFile(dir))
    const rebuilt = readStore(dir)
    assert.equal(rebuilt.experiences.length, 4, '旧库 manifest 丢失后应从 buckets 重建全部 4 行')
    assert.equal(manifestOf(dir).schema, 2, '旧布局重建应保持 schema 2')
    assert.equal(manifestOf(dir).layout, undefined, '旧布局重建不应写入 layout=family')
    assert.equal(fs.existsSync(path.join(dir, 'library')), false, '旧布局重建不得创建 library/')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 九、族名边界（emoji / 超长 / 斜杠）全量写
 * ════════════════════════════════════════════════════════════════════════ */

test('族名 emoji / 超长 / 斜杠 / 波浪号 / 点号全量写：文件名唯一、全量读回、_index 记原名、幂等、删族清文件', () => {
  const dir = tempDir('engram-0270-r2-names-')
  try {
    const longFamily = '族'.repeat(100)
    const families = ['推送🚀', '👨‍👩‍👧‍👦家庭', longFamily, 'a/b:c*?"<>|', 'x~y', '.1', '.', '..', '   ', 'Push', 'push', 'v1.2']
    const rows = families.map((family, index) => ({
      id: `ex_f${index}`,
      typeId: 'ty_dev',
      typeName: '开发',
      family,
      intent: `族名边界 ${index}`,
    }))
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir, 'ty_dev')
    const names = jsonlNames(typeDir)
    const normalized = new Set(rows.map((row) => (row.family.trim() === '' ? '未分族' : row.family)))
    assert.equal(names.length, normalized.size, `不同族必须落不同文件：期望 ${normalized.size} 个，实际 ${names.length} 个 [${names.join(', ')}]`)
    for (const name of names) {
      assert.ok(Buffer.byteLength(name, 'utf8') <= 240, `族文件名过长（Windows 单段上限 255 字节）：${name}`)
      assert.match(name, /~[0-9a-f]{8}(\.\d+)?\.jsonl$/, `族文件名应带原名哈希尾缀：${name}`)
    }
    const back = readStore(dir)
    assert.deepEqual(idsOf(back), rows.map((row) => row.id).sort(), '所有族名行都必须完整读回')
    const byId = new Map(back.experiences.map((row) => [String(row.id), row]))
    assert.equal(byId.get('ex_f3').family, 'a/b:c*?"<>|', '非法字符族名应保留原始 family')
    assert.equal(byId.get('ex_f2').family, longFamily, '超长族名应保留原始 family')

    const index = indexOf(dir, 'ty_dev')
    assert.equal(index.families.length, names.length)
    assert.deepEqual(
      index.families.map((entry) => entry.family).sort(),
      rows.map((row) => (row.family.trim() === '' ? '未分族' : row.family)).sort(),
      '_index.json 的 family 必须记录原族名',
    )

    // 幂等：同内容再全量写，.jsonl 一个字节都不该动（mtime 不变）
    const mtimes = new Map(names.map((name) => [name, fs.statSync(path.join(typeDir, name)).mtimeMs]))
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows }, { layout: FAMILY_LAYOUT })
    for (const name of names) {
      assert.equal(fs.statSync(path.join(typeDir, name)).mtimeMs, mtimes.get(name), `未变化的族文件被重写：${name}`)
    }

    // 记录路径也可以用带 emoji / 斜杠的显式族名
    for (const family of ['推送🚀', '新/族']) {
      const rec = tryRecord(dir, { intent: `记录路径族名 ${family}`, action: 'git push', context: ['推送'], family, typeName: '开发' })
      assert.equal(rec.error, null, `显式族名 ${family} 记录失败：${rec.error && rec.error.message}`)
    }
    assert.ok(fs.existsSync(familyFile(dir, 'ty_dev', '推送🚀')), '记录路径应写入 推送🚀 族文件')
    assert.ok(fs.existsSync(familyFile(dir, 'ty_dev', '新/族')), '记录路径应写入 新/族 的清洗文件名')
    assert.equal(familyFile(dir, 'ty_dev', '新/族').includes(path.join('ty_dev', '新_族')), true, '斜杠族名不得在 library 下建子目录')
    const afterRecord = readStore(dir)
    assert.equal(afterRecord.experiences.length, rows.length + 2)

    // 删族：全量写时去掉一个族，对应族文件必须删除
    const withoutSlash = rows.filter((row) => row.family !== 'a/b:c*?"<>|')
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: withoutSlash }, { layout: FAMILY_LAYOUT })
    assert.equal(fs.existsSync(familyFile(dir, 'ty_dev', 'a/b:c*?"<>|')), false, '被删除的族文件必须清掉')
    assert.ok(fs.existsSync(familyFile(dir, 'ty_dev', longFamily)), '其它族文件不得被误删')

    // manifest 丢失后靠 _index 恢复原族名（含 emoji / 超长）
    fs.rmSync(manifestFile(dir))
    const rebuilt = readStore(dir)
    assert.equal(rebuilt.experiences.length, withoutSlash.length, '全量写后再重建，行数必须与最后一次全量写一致')
    const rebuiltIndex = indexOf(dir, 'ty_dev')
    assert.ok(
      rebuiltIndex.families.some((entry) => entry.family === '推送🚀'),
      `重建后 _index 应保留 emoji 族名，实际：${rebuiltIndex.families.map((entry) => entry.family).join(', ')}`,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 十、索引元数据损坏 / 重建一致性 / 类型名恢复
 * ════════════════════════════════════════════════════════════════════════ */

test('_index.json / _type.json 是非法 JSON（manifest 仍在）→ 读不受影响，不静默丢行', () => {
  const dir = tempDir('engram-0270-r2-metacorrupt-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    fs.writeFileSync(path.join(typeDirOf(dir, 'ty_dev'), '_index.json'), '{"families": [ {"file": "x",', 'utf8')
    let read = tryRead(dir)
    assert.equal(read.error, null, `_index.json 损坏不应影响读库：${read.error && read.error.message}`)
    assert.deepEqual(idsOf(read.store), ['ex_push_a', 'ex_push_b', 'ex_unfiled'])

    fs.writeFileSync(path.join(typeDirOf(dir, 'ty_dev'), '_type.json'), '{"typeId": "ty_dev", "name":', 'utf8')
    read = tryRead(dir)
    assert.equal(read.error, null, `_type.json 损坏不应影响读库：${read.error && read.error.message}`)
    assert.deepEqual(idsOf(read.store), ['ex_push_a', 'ex_push_b', 'ex_unfiled'])

    // manifest 丢失 + 两个索引都坏：行必须完整；类型名退化可接受（会在消息里暴露）
    fs.rmSync(manifestFile(dir))
    const rebuilt = tryRead(dir)
    assert.equal(rebuilt.error, null, `索引都坏 + manifest 丢失时不应读空：${rebuilt.error && rebuilt.error.message}`)
    assert.deepEqual(idsOf(rebuilt.store), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '族文件完整时重建不得少行')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('manifest 里分片路径越界（../）→ 拒绝读取，不得读库外文件', () => {
  const dir = tempDir('engram-0270-r2-traversal-')
  const outside = `${dir}-outside-secret.jsonl`
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    fs.writeFileSync(outside, `${JSON.stringify({ id: 'ex_outside', typeId: 'ty_dev', family: '推送', intent: '库外秘密' })}\n`, 'utf8')
    const manifest = manifestOf(dir)
    manifest.buckets[0].file = '../' + path.basename(outside)
    fs.writeFileSync(manifestFile(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const read = tryRead(dir)
    const rows = read.store === null ? [] : idsOf(read.store)
    assert.ok(read.error !== null, `manifest 指向库外文件时 readStore 未报错：返回 [${rows.join(', ')}]`)
    assert.match(String(read.error.message), /越界|损坏|丢失|拒绝/, `报错应说明路径越界/损坏，实际：${read.error.message}`)
    assert.equal(rows.includes('ex_outside'), false, '不得把库外文件读进经验库')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(outside, { force: true })
  }
})

test('重建后 _index.json 必须与族文件实际一致（外部追加一行 + manifest 丢失）', () => {
  const dir = tempDir('engram-0270-r2-index-refresh-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    const file = familyFile(dir, 'ty_dev', '推送')
    fs.appendFileSync(file, `${JSON.stringify({ id: 'ex_external', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '外部追加' })}\n`, 'utf8')
    const fileLines = linesOf(file).length
    assert.equal(fileLines, 3, '前置：外部追加后 推送 族文件 3 行')
    fs.rmSync(manifestFile(dir))
    const read = readStore(dir)
    assert.equal(read.experiences.length, 4, '重建应包含外部追加的行')
    const index = indexOf(dir, 'ty_dev')
    const entry = index.families.find((item) => item.family === '推送')
    const actual = linesOf(file).length
    assert.equal(
      entry.count,
      actual,
      `重建后 _index.json 仍声明 推送 族 count=${entry.count}（bytes=${entry.bytes}），`
      + `实际文件 ${actual} 行/${fs.statSync(file).size} 字节；_index 的 count/hash/bytes 必须随重建刷新（计划书 §14.6/§14.8）。`,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('manifest 与 _type.json 同时丢失 → 类型名从行内 typeName 恢复，不退化 typeId、不另建同名类型', () => {
  const dir = tempDir('engram-0270-r2-typenames-')
  try {
    writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
    fs.rmSync(manifestFile(dir))
    fs.rmSync(path.join(typeDirOf(dir, 'ty_dev'), '_type.json'))
    const rebuilt = readStore(dir)
    assert.deepEqual(idsOf(rebuilt), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '前置：重建后行不得少')
    const rebuiltManifest = manifestOf(dir)
    // 修复后：_type.json 缺失时回退到行内 typeName（seedStore 的行都带 typeName=开发）。
    assert.equal(rebuiltManifest.types.find((type) => type.id === 'ty_dev').name, '开发', '类型名应从行内 typeName 恢复为 开发')

    const rec = tryRecord(dir, { intent: '元数据丢失后按原类型名记录', action: 'git push new', context: ['推送'], typeName: '开发' })
    assert.equal(rec.error, null, `重建后记录失败：${rec.error && rec.error.message}`)
    const types = manifestOf(dir).types
    const devType = types.find((type) => type.id === 'ty_dev')
    assert.notEqual(devType, undefined, 'ty_dev 类型必须仍存在（老行都在它下面）')
    assert.equal(
      devType.name,
      '开发',
      `manifest + _type.json 同时丢失后，重建后的类型名不是 开发（ty_dev.name=${JSON.stringify(devType.name)}），`
      + `随后按原类型名记录可能又新建同名类型：${JSON.stringify(types.map((type) => [type.id, type.name]))}。`
      + '行内 typeName 是现成的事实源，family 重建必须回退到它。',
    )
    const moved = readStore(dir).experiences.filter((row) => row.typeId !== 'ty_dev' && row.intent === '元数据丢失后按原类型名记录')
    assert.deepEqual(moved, [], '新记录应落回 ty_dev，而不是另建同名类型')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
