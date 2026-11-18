/**
 * 0.27.0 P0 R3 白盒：分族存储的「布局裁决 / 行数统计 / 指纹 / 锁 / 写盘阈值」边界。
 *
 * 被测：0.27.0 P0（HEAD 83b7993，R1/R2 已修 15 个缺陷）的 kernel/shard-store.js + kernel/store.js。
 * 与 R1/R2 白盒换观测点，本轮只看：
 *  - resolveLayout 全分支：manifest.layout=family/legacy 优先、layout 缺失/空串回退行数、
 *    只有一套、两套同在（相等/多/少）、空库（空目录与 0 字节族文件）、半迁移；
 *  - countBucketRows / countFamilyRows（模块私有，从 resolveLayout 反观测）的边界：
 *    空行/空白行/CRLF/坏 JSON/末行无换行/0 字节文件；
 *  - storageFingerprint 对 library/ 的敏感度：加/删/改名族文件、非 .jsonl 文件不参与、
 *    同尺寸改内容、以及 **mtimeNs 亚毫秒精度**（只看 mtimeMs 的实现会在同一毫秒内漏判）；
 *  - withStoreLock 的 EPERM/EACCES 重试路径：瞬时成功、非竞争错误立即抛、
 *    持续 EPERM/EACCES（只读目录模拟）必须按 waitMs 超时——本文件会钉住当前实现是否真的会返回；
 *  - writeFamilyShards：空库、全未分族、多族 _index 的 total/unfiled、2 MiB 边界的拆片
 *    （恰好 MAX 不拆、MAX+1 拆）、未变不重写；
 *  - writeTypeShards / recordShardWrite 在分族布局下的局部性与「跳过压缩」。
 *
 * 纪律：不 commit、不改版本号、不改 kernel/ui/client 源码、不碰真实经验库；
 * 所有数据目录都在 os.tmpdir()，用例结束删除。
 *
 * Run: node --test kernel/tests/iter-0270-r3-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

import { readManifest, readStore, storeFile, withStoreLock, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  FAMILY_SCHEMA,
  LIBRARY_DIR,
  MAX_BUCKET_BYTES,
  UNFILED_FAMILY,
  familyRelPath,
  readManifestFile,
  recordShardWrite,
  resolveLayout,
  storageFingerprint,
  writeFamilyShards,
  writeTypeShards,
} from '../shard-store.js'

/* ── 夹具 ────────────────────────────────────────────────────────────── */

const ROOT = path.resolve(import.meta.dirname, '..', '..')

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r3-${label}-`))
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function cleanupAll(dirs) {
  for (const dir of dirs) cleanup(dir)
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function rowsText(count, tag = 'r') {
  let text = ''
  for (let index = 0; index < count; index += 1) text += `${JSON.stringify({ id: `${tag}${index}` })}\n`
  return text
}

function jsonlNames(dir) {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort()
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

function lineBytes(row) {
  return Buffer.byteLength(JSON.stringify(row), 'utf8') + 1
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function typeDirOf(dir, typeId) {
  return path.join(dir, LIBRARY_DIR, typeId)
}

function familyFileName(typeId, family, index = 0) {
  return path.basename(familyRelPath(typeId, family, index))
}

/**
 * 造一个只用于 resolveLayout 的库：buckets/ 与 library/ 的行数由入参原样给出。
 * `bucketText`/`familyText` 是**原始文件内容**（用来测空行/CRLF/坏 JSON）。
 */
function layoutDir({ bucketText = null, familyText = null, ensureBuckets = false, ensureLibrary = true } = {}) {
  const dir = tempDir('layout')
  if (ensureBuckets || bucketText !== null) {
    fs.mkdirSync(path.join(dir, 'buckets'), { recursive: true })
    if (bucketText !== null) fs.writeFileSync(path.join(dir, 'buckets', 'b.0.jsonl'), bucketText, 'utf8')
  }
  if (ensureLibrary || familyText !== null) {
    fs.mkdirSync(path.join(dir, LIBRARY_DIR, 'ty_a'), { recursive: true })
    if (familyText !== null) fs.writeFileSync(path.join(dir, LIBRARY_DIR, 'ty_a', 'f~12345678.jsonl'), familyText, 'utf8')
  }
  return dir
}

function familyStore(rows, types = [{ id: 'ty_a', name: '甲' }]) {
  return { version: 1, types, experiences: rows }
}

/* ════════════════════════════════════════════════════════════════════════
 * 一、resolveLayout 全分支
 * ════════════════════════════════════════════════════════════════════════ */

test('R3-L01 layout 优先：manifest.layout=family/legacy 压过磁盘行数；layout 缺失/空串才回退计数', () => {
  const dirs = []
  try {
    // manifest.layout=family，但磁盘上只有旧 buckets（连 library/ 都没有）
    const onlyBuckets = layoutDir({ bucketText: rowsText(5), ensureLibrary: false })
    dirs.push(onlyBuckets)
    assert.equal(
      resolveLayout(onlyBuckets, { layout: FAMILY_LAYOUT }),
      'family',
      'manifest.layout=family 必须优先，不能因为磁盘上暂时只有 buckets/ 就改判 legacy',
    )

    // manifest.layout=legacy，但磁盘上 library/ 行更多
    const onlyFamily = layoutDir({ familyText: rowsText(5), ensureBuckets: false })
    dirs.push(onlyFamily)
    assert.equal(
      resolveLayout(onlyFamily, { layout: 'legacy' }),
      'legacy',
      'manifest.layout=legacy 必须优先，不能因为 library/ 行多就改判 family',
    )

    // layout 为空串 = 不可用 → 回退行数（library 2 vs buckets 1 → family）
    const emptyLayout = layoutDir({ bucketText: rowsText(1), familyText: rowsText(2) })
    dirs.push(emptyLayout)
    assert.equal(resolveLayout(emptyLayout, { layout: '' }), 'family', '空串 layout 视为缺失，按行数裁决')

    // 根本没有 layout 字段 → 按行数（buckets 2 vs family 0）
    const noLayout = layoutDir({ bucketText: rowsText(2), familyText: null, ensureLibrary: false })
    dirs.push(noLayout)
    assert.equal(resolveLayout(noLayout, {}), 'legacy', '无 layout 字段时回退到行数（只有 buckets → legacy）')
  } finally {
    cleanupAll(dirs)
  }
})

test('R3-L02 只有一套布局：manifest 不可用时分别判 family / legacy', () => {
  const dirs = []
  try {
    const familyOnly = layoutDir({ familyText: rowsText(4), ensureBuckets: false })
    dirs.push(familyOnly)
    assert.equal(resolveLayout(familyOnly, null), 'family', 'library/ 有行、buckets/ 没有 → family')

    const bucketsOnly = layoutDir({ bucketText: rowsText(4), ensureLibrary: false })
    dirs.push(bucketsOnly)
    assert.equal(resolveLayout(bucketsOnly, null), 'legacy', 'buckets/ 有行、library/ 没有 → legacy')
  } finally {
    cleanupAll(dirs)
  }
})

test('R3-L03 两套同在：family 行数 ≥ buckets → family；buckets 更多（半迁移）→ legacy', () => {
  const dirs = []
  try {
    const moreFamily = layoutDir({ bucketText: rowsText(2), familyText: rowsText(3) })
    dirs.push(moreFamily)
    assert.equal(resolveLayout(moreFamily, null), 'family', 'family 3 > buckets 2 → family')

    const equal = layoutDir({ bucketText: rowsText(2), familyText: rowsText(2) })
    dirs.push(equal)
    assert.equal(resolveLayout(equal, null), 'family', '行数相等按口径「library ≥ buckets」判 family')

    const halfMigrated = layoutDir({ bucketText: rowsText(3), familyText: rowsText(2) })
    dirs.push(halfMigrated)
    assert.equal(
      resolveLayout(halfMigrated, null),
      'legacy',
      '半迁移（library 只有一部分）必须走旧 buckets，避免把未迁完的库当事实源读空',
    )
  } finally {
    cleanupAll(dirs)
  }
})

test('R3-L04 空库：空 library/ 目录（含 0 字节族文件）保持 family；连目录都没有才是 legacy', () => {
  const dirs = []
  try {
    const emptyLibrary = layoutDir({ ensureLibrary: true, ensureBuckets: false })
    dirs.push(emptyLibrary)
    assert.equal(resolveLayout(emptyLibrary, null), 'family', '只有 library/ 目录、0 行 → 保持 family（写盘不能退回 schema 2）')

    const nothing = layoutDir({ ensureLibrary: false, ensureBuckets: false })
    dirs.push(nothing)
    assert.equal(resolveLayout(nothing, null), 'legacy', '目录都没有 → legacy（还没迁移过的老库/空库）')

    const zeroByte = layoutDir({ bucketText: '', familyText: '', ensureBuckets: true })
    dirs.push(zeroByte)
    assert.equal(resolveLayout(zeroByte, null), 'family', '两套各有一个 0 字节文件 → 有效行 0，library 存在 → family')
  } finally {
    cleanupAll(dirs)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 二、行数统计边界（countBucketRows / countFamilyRows 的观测面）
 * ════════════════════════════════════════════════════════════════════════ */

test('R3-C01 空行/纯空白行不计入行数（否则空行多的 buckets 会误判 legacy）', () => {
  const dirs = []
  try {
    const dir = layoutDir({
      bucketText: '{"id":"b0"}\n{"id":"b1"}\n\n   \n\t\n',
      familyText: rowsText(3),
    })
    dirs.push(dir)
    assert.equal(
      resolveLayout(dir, null),
      'family',
      'buckets 只有 2 条有效行（另有 3 个空/空白行），family 3 条 → 必须判 family；若把空行算进去会变成 5 ≥ 3 的 legacy',
    )
  } finally {
    cleanupAll(dirs)
  }
})

test('R3-C02 CRLF：buckets 与 family 两侧都按「非空行」正确计数', () => {
  const dirs = []
  try {
    const bucketCrlf = layoutDir({
      bucketText: '{"id":"b0"}\r\n{"id":"b1"}\r\n{"id":"b2"}\r\n',
      familyText: rowsText(2),
    })
    dirs.push(bucketCrlf)
    assert.equal(resolveLayout(bucketCrlf, null), 'legacy', 'buckets 3 行 CRLF > family 2 → legacy（CRLF 不能被吞成 0 行）')

    const familyCrlf = layoutDir({
      bucketText: rowsText(2),
      familyText: '{"id":"f0"}\r\n{"id":"f1"}\r\n{"id":"f2"}\r\n',
    })
    dirs.push(familyCrlf)
    assert.equal(resolveLayout(familyCrlf, null), 'family', 'family 3 行 CRLF > buckets 2 → family')
  } finally {
    cleanupAll(dirs)
  }
})

test('R3-C03 坏 JSON 行按「非空行」计数（布局裁决不做 JSON 校验）', () => {
  const dirs = []
  try {
    const badFamily = layoutDir({
      bucketText: rowsText(2),
      familyText: 'not json\n{"id":"f1"}\n{"id":"f2"}\n',
    })
    dirs.push(badFamily)
    assert.equal(resolveLayout(badFamily, null), 'family', 'family 3 个非空行（含 1 行坏 JSON）> buckets 2 → family')

    const badBucket = layoutDir({
      bucketText: 'oops\n{"id":"b1"}\n{"id":"b2"}\n',
      familyText: rowsText(2),
    })
    dirs.push(badBucket)
    assert.equal(
      resolveLayout(badBucket, null),
      'legacy',
      'buckets 3 个非空行（含 1 行坏 JSON）> family 2 → legacy（坏行也算行，不能把半迁移误判成 family）',
    )
  } finally {
    cleanupAll(dirs)
  }
})

test('R3-C04 末行无换行仍计数；纯 CR / 0 字节文件按 0 行', () => {
  const dirs = []
  try {
    const noTrailing = layoutDir({
      bucketText: '{"id":"b0"}\n{"id":"b1"}',
      familyText: rowsText(1),
    })
    dirs.push(noTrailing)
    assert.equal(resolveLayout(noTrailing, null), 'legacy', '末行没有 \\n 也必须算 1 行（buckets 2 > family 1）')

    const pureCr = layoutDir({ bucketText: '\r\n\r\n', familyText: '' })
    dirs.push(pureCr)
    assert.equal(resolveLayout(pureCr, null), 'family', '纯 CR/空行 → 两套 0 行，library 存在 → family')

    const noTrailingFamily = layoutDir({ bucketText: '', familyText: '{"id":"f0"}' })
    dirs.push(noTrailingFamily)
    assert.equal(resolveLayout(noTrailingFamily, null), 'family', 'family 末行无换行也计数（1 > 0）')
  } finally {
    cleanupAll(dirs)
  }
})

test('R3-C05 manifest 传 null 与 undefined 同义（都进入行数裁决）', () => {
  const dirs = []
  try {
    const dir = layoutDir({ familyText: rowsText(1), ensureBuckets: false })
    dirs.push(dir)
    assert.equal(resolveLayout(dir, null), 'family')
    assert.equal(resolveLayout(dir, undefined), 'family', 'undefined 与 null 必须走同一条「manifest 不可用」分支')
  } finally {
    cleanupAll(dirs)
  }
})

test('R3-L05 半迁移整链路：manifest 丢失 → 读旧 buckets 全量、写回仍 legacy、不并 library 残行', () => {
  const dir = tempDir('half-migrated')
  try {
    fs.mkdirSync(path.join(dir, 'buckets'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'buckets', 'ty_a.0.jsonl'), rowsText(2, 'b'), 'utf8')
    fs.writeFileSync(path.join(dir, 'buckets', 'ty_a.1.jsonl'), rowsText(1, 'c'), 'utf8')
    fs.mkdirSync(path.join(dir, LIBRARY_DIR, 'ty_a'), { recursive: true })
    const familyFile = path.join(dir, LIBRARY_DIR, 'ty_a', 'f~12345678.jsonl')
    fs.writeFileSync(familyFile, rowsText(1, 'f'), 'utf8')

    const store = readStore(dir)
    assert.deepEqual(
      store.experiences.map((row) => String(row.id)).sort(),
      ['b0', 'b1', 'c0'],
      '半迁移 + manifest 丢失：必须读旧 buckets 的 3 行，不能只读 library 的 1 行',
    )

    const healed = readManifest(dir)
    assert.notEqual(healed.layout, FAMILY_LAYOUT, '半迁移自愈出的 manifest 不能标成 family')
    assert.equal(healed.buckets.length, 2, '自愈后 manifest 仍登记 2 个 buckets 分片')

    writeStore(dir, store)
    assert.equal(readStore(dir).experiences.length, 3, '写回后 3 行不丢')
    assert.equal(linesOf(familyFile).length, 1, '旧布局写盘不得动 library/ 的残留族文件')
    assert.equal(resolveLayout(dir, readManifestFile(dir)), 'legacy', '写回后仍是 legacy，不能静默切布局')
  } finally {
    cleanup(dir)
  }
})

test('R3-L06 两套都完整且行数相等：manifest 丢失后按 family 读（≥ 的等号分支）', () => {
  const dir = tempDir('both-complete')
  try {
    fs.mkdirSync(path.join(dir, 'buckets'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'buckets', 'ty_a.0.jsonl'), rowsText(3, 'b'), 'utf8')
    fs.mkdirSync(path.join(dir, LIBRARY_DIR, 'ty_a'), { recursive: true })
    fs.writeFileSync(path.join(dir, LIBRARY_DIR, 'ty_a', 'f~12345678.jsonl'), rowsText(3, 'f'), 'utf8')

    const store = readStore(dir)
    assert.deepEqual(
      store.experiences.map((row) => String(row.id)).sort(),
      ['f0', 'f1', 'f2'],
      '两套各 3 行（相等）→ 按「library ≥ buckets」选 family，读 family 的 3 行',
    )
    const manifest = readManifest(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT, '自愈后的 manifest 必须是 family')
    assert.equal(manifest.schema, FAMILY_SCHEMA, '自愈后的 manifest 必须升到 schema 3')
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 三、storageFingerprint 对 library/ 的敏感度
 * ════════════════════════════════════════════════════════════════════════ */

test('R3-F01 指纹覆盖 library/：空库形状稳定；族文件登记为 f/<type>/<file>:mtimeNs:size:ino', () => {
  const dir = tempDir('fingerprint-base')
  try {
    assert.equal(storageFingerprint(dir), 'm:-|l:-', '空目录只有 manifest 缺失 + legacy 缺失两段')

    writeFamilyShards(dir, familyStore([{ id: 'a1', typeId: 'ty_a', family: '推送' }]))
    const name = familyFileName('ty_a', '推送')
    const first = storageFingerprint(dir)
    assert.ok(first.startsWith('m:'), `指纹必须以 manifest 段开头：${first}`)
    assert.ok(first.includes('|l:-'), `没有旧单文件时必须有 l:- 段：${first}`)
    assert.ok(first.includes(`f/ty_a/${name}:`), `library/ 下的族文件必须进入指纹：${first}`)

    const part = first.split('|').find((item) => item.startsWith('f/'))
    assert.ok(part !== undefined, '应能找到 f/ 段')
    const fields = part.split(':')
    assert.equal(fields.length, 4, `f/ 段必须是 label:mtimeNs:size:ino：${part}`)
    assert.ok(/^\d+$/u.test(fields[1]), `mtimeNs 必须是整数纳秒：${part}`)
    assert.ok(/^\d+$/u.test(fields[2]) && /^\d+$/u.test(fields[3]), `size/ino 必须是整数：${part}`)

    assert.equal(storageFingerprint(dir), first, '同一磁盘状态连续取值必须完全一致（不能抖动）')
  } finally {
    cleanup(dir)
  }
})

test('R3-F02 加/删/改名族文件都改变指纹；_index/_type/txt/空目录不参与', () => {
  const dir = tempDir('fingerprint-delta')
  try {
    writeFamilyShards(dir, familyStore([{ id: 'a1', typeId: 'ty_a', family: '推送' }]))
    const typeDir = typeDirOf(dir, 'ty_a')
    const base = storageFingerprint(dir)

    // 非数据文件与空分类目录：不进指纹（readStore 也不读它们）
    fs.writeFileSync(path.join(typeDir, 'notes.txt'), 'x', 'utf8')
    fs.mkdirSync(path.join(dir, LIBRARY_DIR, 'ty_empty'), { recursive: true })
    fs.writeFileSync(path.join(dir, LIBRARY_DIR, 'ty_empty', '_type.json'), '{}\n', 'utf8')
    assert.equal(storageFingerprint(dir), base, 'notes.txt / _type.json / 没有 .jsonl 的空分类目录不得改变指纹')

    const addedName = familyFileName('ty_a', '新增')
    fs.writeFileSync(path.join(typeDir, addedName), '{"id":"n1"}\n', 'utf8')
    const added = storageFingerprint(dir)
    assert.notEqual(added, base, '新增族文件必须让指纹变化（缓存要失效）')
    assert.ok(added.includes(`f/ty_a/${addedName}:`), '新增文件必须出现在指纹里')

    const renamedName = familyFileName('ty_a', '改名')
    fs.renameSync(path.join(typeDir, addedName), path.join(typeDir, renamedName))
    const renamed = storageFingerprint(dir)
    assert.notEqual(renamed, added, '改名（内容、大小、mtime 都可能不变）必须靠文件名让指纹变化')
    assert.ok(renamed.includes(`f/ty_a/${renamedName}:`), '改名后的文件必须出现在指纹里')
    assert.equal(renamed.includes(`f/ty_a/${addedName}:`), false, '旧文件名必须从指纹里消失')

    fs.rmSync(path.join(typeDir, renamedName))
    assert.equal(storageFingerprint(dir), base, '删掉新增文件后指纹必须回到基线（被忽略的文件确实不参与）')
  } finally {
    cleanup(dir)
  }
})

test('R3-F03 指纹用 mtimeNs 亚毫秒精度：同一毫秒内不同的纳秒时间必须区分', () => {
  const dir = tempDir('fingerprint-ns')
  try {
    writeFamilyShards(dir, familyStore([{ id: 'a1', typeId: 'ty_a', family: '推送' }]))
    const typeDir = typeDirOf(dir, 'ty_a')
    const file = path.join(typeDir, jsonlNames(typeDir)[0])
    const sizeBefore = fs.statSync(file).size

    // 0.0002s 与 0.0009s 落在同一毫秒（mtimeMs 相同），但 mtimeNs 不同。
    // 只用 mtimeMs 的指纹会把这两种状态当成同一个缓存命中。
    fs.utimesSync(file, 1700000000.0002, 1700000000.0002)
    const first = storageFingerprint(dir)
    fs.utimesSync(file, 1700000000.0009, 1700000000.0009)
    const second = storageFingerprint(dir)

    assert.notEqual(first, second, '同一毫秒内的 mtimeNs 差异必须让指纹变化（否则缓存会返回旧数据）')
    const partOf = (fingerprint) => fingerprint.split('|').find((item) => item.startsWith('f/'))
    const one = partOf(first).split(':')
    const two = partOf(second).split(':')
    assert.equal(one[0], two[0], '文件名段不变')
    assert.equal(one[2], two[2], 'size 不变')
    assert.equal(one[3], two[3], 'ino 不变')
    assert.notEqual(one[1], two[1], 'mtimeNs 段必须不同')
    assert.equal(
      BigInt(one[1]) / 1000000n,
      BigInt(two[1]) / 1000000n,
      '两次 mtime 必须落在同一毫秒，才能证明指纹真的用了纳秒精度而不是毫秒',
    )
    assert.equal(fs.statSync(file).size, sizeBefore, '前提：改 mtime 不改文件大小')
  } finally {
    cleanup(dir)
  }
})

test('R3-F04 同尺寸改内容：指纹变化（mtimeNs/size 组合可感知）', () => {
  const dir = tempDir('fingerprint-content')
  try {
    const row = { id: 'a1', typeId: 'ty_a', family: '推送', note: 'x'.repeat(32) }
    writeFamilyShards(dir, familyStore([row]))
    const typeDir = typeDirOf(dir, 'ty_a')
    const file = path.join(typeDir, jsonlNames(typeDir)[0])
    const sizeBefore = fs.statSync(file).size
    const before = storageFingerprint(dir)

    sleepSync(5)
    fs.writeFileSync(file, `${JSON.stringify({ ...row, note: 'y'.repeat(32) })}\n`, 'utf8')
    assert.equal(fs.statSync(file).size, sizeBefore, '前提：改内容但字节数完全相同')
    const after = storageFingerprint(dir)
    assert.notEqual(after, before, '同尺寸改内容必须让指纹变化（否则读缓存返回旧行）')
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 四、withStoreLock 的 EPERM/EACCES 重试路径
 * ════════════════════════════════════════════════════════════════════════ */

test('R3-K01 瞬时 EPERM ×3：按竞争重试并成功，函数只执行一次，锁目录清理干净', () => {
  const dir = tempDir('lock-eperm')
  const realMkdir = fs.mkdirSync
  let hits = 0
  let calls = 0
  try {
    fs.mkdirSync = function patchedMkdir(target, options) {
      if (String(target).endsWith('exp-lib.json.lock') && hits < 3) {
        hits += 1
        const error = new Error('模拟 Windows 锁目录删除/创建中间态 EPERM')
        error.code = 'EPERM'
        throw error
      }
      return realMkdir.call(fs, target, options)
    }

    const value = withStoreLock(dir, () => {
      calls += 1
      return 42
    }, { waitMs: 3000 })

    assert.equal(value, 42, '重试后必须拿到函数返回值')
    assert.equal(calls, 1, '锁内函数只能执行一次（重试只重试 mkdir，不重跑函数）')
    assert.equal(hits, 3, '前 3 次 EPERM 都应被当作竞争重试')
    assert.equal(fs.existsSync(`${storeFile(dir)}.lock`), false, '成功释放后锁目录必须清掉')

    // 释放后还能再次加锁（heldLocks 没被污染）
    assert.equal(withStoreLock(dir, () => 'again', { waitMs: 3000 }), 'again')
  } finally {
    fs.mkdirSync = realMkdir
    cleanup(dir)
  }
})

test('R3-K02 瞬时 EACCES：同样按竞争重试并成功', () => {
  const dir = tempDir('lock-eacces')
  const realMkdir = fs.mkdirSync
  let hits = 0
  try {
    fs.mkdirSync = function patchedMkdir(target, options) {
      if (String(target).endsWith('exp-lib.json.lock') && hits < 1) {
        hits += 1
        const error = new Error('模拟只读目录 EACCES')
        error.code = 'EACCES'
        throw error
      }
      return realMkdir.call(fs, target, options)
    }
    assert.equal(withStoreLock(dir, () => 'ok', { waitMs: 3000 }), 'ok')
    assert.equal(hits, 1, 'EACCES 必须被重试')
  } finally {
    fs.mkdirSync = realMkdir
    cleanup(dir)
  }
})

test('R3-K03 非竞争错误（ENOSPC）立即抛出，不重试、不吞错', () => {
  const dir = tempDir('lock-enospc')
  const realMkdir = fs.mkdirSync
  let hits = 0
  try {
    fs.mkdirSync = function patchedMkdir(target, options) {
      if (String(target).endsWith('exp-lib.json.lock')) {
        hits += 1
        const error = new Error('模拟磁盘空间不足')
        error.code = 'ENOSPC'
        throw error
      }
      return realMkdir.call(fs, target, options)
    }
    const started = Date.now()
    assert.throws(
      () => withStoreLock(dir, () => 'never', { waitMs: 3000 }),
      (error) => error && error.code === 'ENOSPC',
      '非 EEXIST/EPERM/EACCES 必须原样抛出',
    )
    assert.equal(hits, 1, '非竞争错误不得重试')
    assert.ok(Date.now() - started < 1000, '非竞争错误必须立即失败，不能等满 waitMs')
  } finally {
    fs.mkdirSync = realMkdir
    cleanup(dir)
  }
})

test('R3-K04 真占用按 waitMs 超时；同进程重入不互锁', () => {
  const dir = tempDir('lock-live')
  const liveLock = `${storeFile(dir)}.lock`
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.mkdirSync(liveLock)
    fs.writeFileSync(path.join(liveLock, 'pid'), String(process.pid), 'utf8')
    fs.writeFileSync(path.join(liveLock, 'heartbeat'), JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8')

    const started = Date.now()
    assert.throws(
      () => withStoreLock(dir, () => 'never', { waitMs: 200 }),
      /正被另一个进程写入/u,
      '活进程 + 新鲜心跳的锁必须等到 waitMs 后明确报错，不能抢锁',
    )
    const elapsed = Date.now() - started
    assert.ok(elapsed >= 150, `必须真的等过 waitMs（实际 ${elapsed}ms）`)
    assert.equal(fs.existsSync(liveLock), true, '活进程的锁不能被误删')
  } finally {
    if (fs.existsSync(liveLock)) cleanup(liveLock)
  }

  const nestedDir = tempDir('lock-reentrant')
  try {
    const value = withStoreLock(nestedDir, () => withStoreLock(nestedDir, () => 'inner'))
    assert.equal(value, 'inner', '同进程重入必须直接放行（writeStore 在锁内调用）')
    assert.equal(fs.existsSync(`${storeFile(nestedDir)}.lock`), false, '重入结束后锁也必须清理')
  } finally {
    cleanup(nestedDir)
  }
})

test('R3-K05 [缺陷] 持续 EPERM/EACCES（只读目录模拟）必须按 waitMs 超时，不得无限忙循环', () => {
  const workDir = tempDir('lock-persistent')
  const dataDir = tempDir('lock-persistent-data')
  try {
    const scriptFile = path.join(workDir, 'lock-child.mjs')
    const storeUrl = pathToFileURL(path.join(ROOT, 'kernel', 'store.js')).href
    fs.writeFileSync(scriptFile, `
import fs from 'node:fs'
import path from 'node:path'
import { withStoreLock } from ${JSON.stringify(storeUrl)}

const dataDir = process.argv[2]
const simCode = process.argv[3] || 'EPERM'
const realMkdir = fs.mkdirSync
fs.mkdirSync = function patchedMkdir(target, options) {
  if (String(target).endsWith('exp-lib.json.lock')) {
    const error = new Error('simulated ' + simCode)
    error.code = simCode
    throw error
  }
  return realMkdir.call(fs, target, options)
}
const started = Date.now()
try {
  withStoreLock(dataDir, () => {}, { waitMs: 150 })
  console.log(JSON.stringify({ outcome: 'resolved', elapsed: Date.now() - started }))
} catch (error) {
  console.log(JSON.stringify({
    outcome: 'threw',
    code: String(error && error.code),
    message: String(error && error.message),
    elapsed: Date.now() - started,
  }))
}
`, 'utf8')

    const problems = []
    for (const code of ['EPERM', 'EACCES']) {
      const result = spawnSync(process.execPath, [scriptFile, dataDir, code], {
        // 并行跑全量时 node 启动可能 >1.5s（Windows 冷启动），超时放宽到 15s，只防死循环不防慢机器。
        timeout: 15000,
        encoding: 'utf8',
        windowsHide: true,
      })
      if (result.error && result.error.code === 'ETIMEDOUT') {
        problems.push(
          `${code}：子进程在 15000ms 内没有返回（waitMs=150 完全没生效），被超时杀掉；`
          + '说明 withStoreLock 在「锁目录不存在 + mkdir 持续 EPERM/EACCES」时陷入无限忙循环'
          + '（catch 后 lockIsStale 为真 → continue，跳过 deadline 检查与 sleep）。'
          + `stdout=${JSON.stringify(result.stdout)} stderr=${JSON.stringify(result.stderr)}`,
        )
        continue
      }
      if (result.status !== 0) {
        problems.push(`${code}：子进程异常退出 status=${String(result.status)} signal=${String(result.signal)} stderr=${JSON.stringify(result.stderr)}`)
        continue
      }
      let parsed = null
      try { parsed = JSON.parse(String(result.stdout).trim().split('\n').pop()) } catch { parsed = null }
      if (parsed === null || parsed.outcome !== 'threw') {
        problems.push(`${code}：期望按 waitMs 抛「正被另一个进程写入」，实际 ${JSON.stringify(result.stdout)}`)
        continue
      }
      if (!/正被另一个进程写入/u.test(String(parsed.message))) {
        problems.push(`${code}：抛错信息不是锁竞争提示：${JSON.stringify(parsed.message)}`)
      }
      if (!(Number(parsed.elapsed) < 8000)) {
        problems.push(`${code}：抛错用了 ${parsed.elapsed}ms，远超 waitMs=150 的合理范围`)
      }
    }

    assert.deepEqual(
      problems,
      [],
      `只读/无权限目录下 withStoreLock 必须返回（抛超时）而不是挂死：\n- ${problems.join('\n- ')}`,
    )
  } finally {
    cleanup(dataDir)
    cleanup(workDir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 五、writeFamilyShards：空库 / 全未分族 / 2 MiB 阈值 / _index total·unfiled
 * ════════════════════════════════════════════════════════════════════════ */

test('R3-W01 空库：建出 library/、manifest 3+family+buckets[]；丢 manifest 后仍判 family，再写不退回 schema 2', () => {
  const dir = tempDir('family-empty')
  try {
    const manifest = writeFamilyShards(dir, familyStore([]))
    assert.equal(manifest.layout, FAMILY_LAYOUT, '空库写盘也必须标 layout=family')
    assert.equal(manifest.schema, FAMILY_SCHEMA, '空库写盘必须 schema 3')
    assert.deepEqual(manifest.buckets, [], '空库 manifest.buckets 必须是空数组')
    assert.equal(fs.existsSync(path.join(dir, LIBRARY_DIR)), true, '即使 0 行也要建 library/（布局标记要能从磁盘看出来）')
    assert.equal(readManifestFile(dir).layout, FAMILY_LAYOUT)

    fs.rmSync(path.join(dir, 'manifest.json'))
    assert.equal(resolveLayout(dir, null), 'family', '空分族库丢 manifest 后必须仍判 family')

    const store = readStore(dir)
    writeStore(dir, store)
    const again = readManifestFile(dir)
    assert.equal(again.layout, FAMILY_LAYOUT, '空分族库再次写盘不得退回 legacy')
    assert.equal(again.schema, FAMILY_SCHEMA, '空分族库再次写盘不得退回 schema 2')
    assert.deepEqual(again.buckets, [])
  } finally {
    cleanup(dir)
  }
})

test('R3-W02 全未分族：缺省/空串/空白/null/数字/数组全部落 未分族；_index total=unfiled=N', () => {
  const dir = tempDir('family-unfiled')
  try {
    const rows = [
      { id: 'u1', typeId: 'ty_a' },
      { id: 'u2', typeId: 'ty_a', family: '' },
      { id: 'u3', typeId: 'ty_a', family: '   ' },
      { id: 'u4', typeId: 'ty_a', family: null },
      { id: 'u5', typeId: 'ty_a', family: 42 },
      { id: 'u6', typeId: 'ty_a', family: ['x'] },
    ]
    const manifest = writeFamilyShards(dir, familyStore(rows))
    const typeDir = typeDirOf(dir, 'ty_a')
    assert.equal(jsonlNames(typeDir).length, 1, '六种「没有有效族键」的行必须落同一个未分族文件')
    assert.equal(manifest.buckets.length, 1)
    assert.equal(manifest.buckets[0].family, UNFILED_FAMILY)
    assert.equal(manifest.buckets[0].count, 6)

    const index = readJson(path.join(typeDir, '_index.json'))
    assert.equal(index.total, 6, '_index.total 必须等于 6')
    assert.equal(index.unfiled, 6, '_index.unfiled 必须等于 6')
    assert.equal(index.families.length, 1, '只有一个未分族条目')
    assert.equal(index.families[0].family, UNFILED_FAMILY)
    assert.equal(index.families[0].count, 6)
    assert.equal(readStore(dir).experiences.length, 6, '6 行必须全部读回，不能丢')
  } finally {
    cleanup(dir)
  }
})

test('R3-W03 多族 + 未分族：_index.total=Σcount、unfiled 只算未分族，且逐类型独立', () => {
  const dir = tempDir('family-index')
  try {
    const rows = [
      { id: 'a1', typeId: 'ty_a', family: '推送' },
      { id: 'a2', typeId: 'ty_a', family: '推送' },
      { id: 'b1', typeId: 'ty_a', family: '校验' },
      { id: 'u1', typeId: 'ty_a' },
      { id: 'u2', typeId: 'ty_a', family: '  ' },
      { id: 'u3', typeId: 'ty_a', family: '' },
      { id: 'o1', typeId: 'ty_office', family: '编写' },
    ]
    const manifest = writeFamilyShards(dir, familyStore(rows, [
      { id: 'ty_a', name: '甲' },
      { id: 'ty_office', name: '乙' },
    ]))
    assert.equal(manifest.buckets.length, 4, 'ty_a 三族（含未分族）+ ty_office 一族 = 4 个文件')

    const indexA = readJson(path.join(typeDirOf(dir, 'ty_a'), '_index.json'))
    assert.equal(indexA.total, 6, 'ty_a 的 total 必须是 6')
    assert.equal(indexA.unfiled, 3, 'ty_a 的 unfiled 只算未分族的 3 行')
    assert.deepEqual(
      Object.fromEntries(indexA.families.map((entry) => [entry.family, entry.count])),
      { 推送: 2, 校验: 1, [UNFILED_FAMILY]: 3 },
      '_index.families 必须逐族登记 count，未分族单独一条',
    )
    const sumA = indexA.families.reduce((sum, entry) => sum + entry.count, 0)
    assert.equal(sumA, indexA.total, 'Σfamilies[].count 必须等于 total')
    assert.equal(readJson(path.join(typeDirOf(dir, 'ty_a'), '_type.json')).name, '甲')

    const indexB = readJson(path.join(typeDirOf(dir, 'ty_office'), '_index.json'))
    assert.equal(indexB.total, 1)
    assert.equal(indexB.unfiled, 0, 'ty_office 没有未分族行，unfiled 必须是 0（不能把别类型的行算进来）')
    assert.deepEqual(indexB.families.map((entry) => [entry.family, entry.count]), [['编写', 1]])
    assert.equal(readJson(path.join(typeDirOf(dir, 'ty_office'), '_type.json')).name, '乙')

    for (const entry of [...indexA.families, ...indexB.families]) {
      assert.ok(fs.existsSync(path.join(dir, entry.file)), `_index 登记的文件必须存在：${entry.file}`)
      assert.equal(linesOf(path.join(dir, entry.file)).length, entry.count, `_index.count 与文件行数必须一致：${entry.file}`)
    }
  } finally {
    cleanup(dir)
  }
})

test('R3-W04 2 MiB 边界：恰好 MAX 不拆；MAX+1 拆成 .1 两片，且每片 ≤ MAX', () => {
  const exactDir = tempDir('family-max-exact')
  const overDir = tempDir('family-max-over')
  try {
    const family = '边界'
    const first = { id: 'r1', typeId: 'ty_a', family, note: 'a'.repeat(900000) }
    const secondBase = { id: 'r2', typeId: 'ty_a', family, note: '' }
    const need = MAX_BUCKET_BYTES - lineBytes(first) - lineBytes(secondBase)
    assert.ok(need > 0, '夹具前提：第二条 note 长度为正')

    const exactRows = [first, { ...secondBase, note: 'b'.repeat(need) }]
    assert.equal(exactRows.reduce((sum, row) => sum + lineBytes(row), 0), MAX_BUCKET_BYTES, '夹具必须恰好 MAX')

    const exactManifest = writeFamilyShards(exactDir, familyStore(exactRows))
    assert.equal(exactManifest.buckets.length, 1, '恰好 2 MiB 只能有一个族文件（上限是 > MAX 才拆）')
    assert.equal(exactManifest.buckets[0].bytes, MAX_BUCKET_BYTES)
    assert.equal(jsonlNames(typeDirOf(exactDir, 'ty_a')).length, 1)
    assert.equal(readStore(exactDir).experiences.length, 2, '恰好 MAX 的 2 行必须全部读回')

    const overRows = [first, { ...secondBase, note: 'b'.repeat(need + 1) }]
    assert.equal(overRows.reduce((sum, row) => sum + lineBytes(row), 0), MAX_BUCKET_BYTES + 1)

    const overManifest = writeFamilyShards(overDir, familyStore(overRows))
    assert.equal(overManifest.buckets.length, 2, 'MAX+1 必须拆成两片')
    assert.equal(overManifest.buckets[0].file, familyRelPath('ty_a', family, 0))
    assert.equal(overManifest.buckets[1].file, familyRelPath('ty_a', family, 1))
    assert.ok(overManifest.buckets[1].file.endsWith('.1.jsonl'), '第 2 片必须带 .1 后缀')
    for (const bucket of overManifest.buckets) {
      assert.ok(bucket.bytes <= MAX_BUCKET_BYTES, `每片都必须 ≤ MAX_BUCKET_BYTES：${bucket.bytes}`)
      assert.ok(fs.existsSync(path.join(overDir, bucket.file)), `分片必须存在：${bucket.file}`)
    }
    assert.equal(
      overManifest.buckets.reduce((sum, bucket) => sum + bucket.bytes, 0),
      MAX_BUCKET_BYTES + 1,
      '两片字节之和必须等于原总字节',
    )
    assert.equal(readStore(overDir).experiences.length, 2, '拆片后 2 行必须全部读回')
  } finally {
    cleanup(exactDir)
    cleanup(overDir)
  }
})

test('R3-W05 未分族跨片：_index.total/unfiled 跨片累加，families 每条与文件行数一致', () => {
  const dir = tempDir('family-unfiled-split')
  try {
    const rows = [
      { id: 'u1', typeId: 'ty_a', note: 'z'.repeat(1200000) },
      { id: 'u2', typeId: 'ty_a', note: 'z'.repeat(1200000) },
    ]
    const manifest = writeFamilyShards(dir, familyStore(rows))
    const typeDir = typeDirOf(dir, 'ty_a')
    assert.equal(manifest.buckets.length, 2, '两条各约 1.2 MB 的未分族行必须拆两片')
    assert.deepEqual(manifest.buckets.map((bucket) => bucket.family), [UNFILED_FAMILY, UNFILED_FAMILY])

    const index = readJson(path.join(typeDir, '_index.json'))
    assert.equal(index.total, 2, 'total 必须跨片累加为 2')
    assert.equal(index.unfiled, 2, 'unfiled 必须跨片累加为 2')
    assert.equal(index.families.length, 2, '两个分片各登记一条 families 条目')
    assert.equal(index.families.reduce((sum, entry) => sum + entry.count, 0), 2)
    for (const entry of index.families) {
      assert.equal(entry.family, UNFILED_FAMILY)
      assert.equal(linesOf(path.join(dir, entry.file)).length, entry.count)
    }
  } finally {
    cleanup(dir)
  }
})

test('R3-W06 未变不重写：同 store 二次写族文件 mtimeNs 不变；等长改内容则重写', () => {
  const dir = tempDir('family-incremental')
  try {
    const rows = [
      { id: 'a1', typeId: 'ty_a', family: '推送', intent: 'aaaa' },
      { id: 'b1', typeId: 'ty_a', family: '校验', intent: 'bbbb' },
      { id: 'u1', typeId: 'ty_a', intent: 'cccc' },
    ]
    const store = familyStore(rows)
    const first = writeFamilyShards(dir, store)
    const typeDir = typeDirOf(dir, 'ty_a')
    const before = new Map(jsonlNames(typeDir).map((name) => [name, fs.statSync(path.join(typeDir, name), { bigint: true }).mtimeNs]))

    sleepSync(5)
    const second = writeFamilyShards(dir, store, first)
    assert.equal(second.buckets.length, first.buckets.length)
    for (const [name, mtimeNs] of before) {
      assert.equal(
        fs.statSync(path.join(typeDir, name), { bigint: true }).mtimeNs,
        mtimeNs,
        `内容未变的族文件不得重写（mtimeNs 应不变）：${name}`,
      )
    }

    // 等长改内容：hash 变 → 只重写这一族
    const pushName = familyFileName('ty_a', '推送')
    const changedStore = familyStore(rows.map((row) => (row.id === 'a1' ? { ...row, intent: 'zzzz' } : row)))
    sleepSync(5)
    writeFamilyShards(dir, changedStore, second)
    assert.notEqual(
      fs.statSync(path.join(typeDir, pushName), { bigint: true }).mtimeNs,
      before.get(pushName),
      '内容变化的族文件必须被重写',
    )
    assert.equal(linesOf(path.join(typeDir, pushName))[0].includes('"zzzz"'), true, '重写后必须是新内容')
    assert.equal(
      fs.statSync(path.join(typeDir, familyFileName('ty_a', '校验')), { bigint: true }).mtimeNs,
      before.get(familyFileName('ty_a', '校验')),
      '只改了推送族，校验族不得被顺带重写',
    )
  } finally {
    cleanup(dir)
  }
})

test('R3-W07 [缺陷] 「未变不重写」不得跳过已删除的族文件：previousManifest hash 命中但文件缺失时必须补写', () => {
  const dir = tempDir('family-missing-file')
  try {
    const store = familyStore([{ id: 'a1', typeId: 'ty_a', family: '推送' }])
    const first = writeFamilyShards(dir, store)
    const file = path.join(dir, first.buckets[0].file)
    assert.equal(fs.existsSync(file), true, '前置：首次写盘后族文件必须存在')

    // 外部删除族文件（同步工具/Git 合并/手工清理），previousManifest 仍在手里。
    fs.rmSync(file)
    const second = writeFamilyShards(dir, store, first)
    assert.equal(
      fs.existsSync(path.join(dir, second.buckets[0].file)),
      true,
      'previousManifest 的 hash 与本次内容相同，但文件已经不在磁盘上；「未变不重写」必须核实文件存在，'
      + '否则会把缺失文件重新登记进 manifest，下一次 readStore 直接抛「分片损坏」',
    )
    assert.equal(readStore(dir).experiences.length, 1, '补写后必须能正常读回 1 行')
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 六、分族布局的局部写与压缩跳过
 * ════════════════════════════════════════════════════════════════════════ */

test('R3-T01 writeTypeShards 分族布局：只碰 touched 类型，untouched 文件与 _index 的 mtime 不变', () => {
  const dir = tempDir('family-type-shards')
  try {
    writeStore(dir, familyStore([
      { id: 'a1', typeId: 'ty_a', family: 'f1' },
      { id: 'a2', typeId: 'ty_a', family: 'f2' },
      { id: 'b1', typeId: 'ty_b', family: 'g1' },
    ], [
      { id: 'ty_a', name: '甲' },
      { id: 'ty_b', name: '乙' },
    ]), { layout: FAMILY_LAYOUT })

    const manifest = readManifest(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT, '前置：manifest 必须是分族布局')
    const typeA = typeDirOf(dir, 'ty_a')
    const typeB = typeDirOf(dir, 'ty_b')
    const aFiles = jsonlNames(typeA)
    const aMtimes = new Map(aFiles.map((name) => [name, fs.statSync(path.join(typeA, name), { bigint: true }).mtimeNs]))
    const aIndexMtime = fs.statSync(path.join(typeA, '_index.json'), { bigint: true }).mtimeNs
    const bFirst = jsonlNames(typeB)[0]

    const next = writeTypeShards(dir, manifest, {
      touchedTypeIds: ['ty_b'],
      rowsByType: {
        ty_b: [
          { id: 'b1', typeId: 'ty_b', family: 'g1' },
          { id: 'b2', typeId: 'ty_b', family: 'g2' },
        ],
      },
    })

    assert.equal(next.layout, FAMILY_LAYOUT)
    for (const name of aFiles) {
      assert.equal(
        fs.statSync(path.join(typeA, name), { bigint: true }).mtimeNs,
        aMtimes.get(name),
        `未触及类型 ty_a 的族文件不得重写：${name}`,
      )
    }
    assert.equal(
      fs.statSync(path.join(typeA, '_index.json'), { bigint: true }).mtimeNs,
      aIndexMtime,
      '未触及类型的 _index.json 不得重写',
    )
    assert.ok(fs.existsSync(path.join(typeB, bFirst)), 'touched 类型里内容未变的族文件应保留')
    assert.ok(fs.existsSync(path.join(typeB, familyFileName('ty_b', 'g2'))), 'touched 类型的新族文件必须写出')

    const indexB = readJson(path.join(typeB, '_index.json'))
    assert.equal(indexB.total, 2, 'touched 类型的 _index.total 必须更新为 2')
    assert.equal(indexB.unfiled, 0)
    const indexA = readJson(path.join(typeA, '_index.json'))
    assert.equal(indexA.total, 2, 'untouched 类型的 _index 保持自洽')

    assert.deepEqual(
      readStore(dir).experiences.map((row) => String(row.id)).sort(),
      ['a1', 'a2', 'b1', 'b2'],
      '局部写后 4 行都要读回',
    )
  } finally {
    cleanup(dir)
  }
})

test('R3-T02 recordShardWrite 分族布局：跳过分族压缩（极小容量闸也不建 cold、不删行）', () => {
  const dir = tempDir('family-record')
  try {
    writeStore(dir, familyStore([
      { id: 'a1', typeId: 'ty_a', family: 'f1', note: 'x'.repeat(1000) },
      { id: 'a2', typeId: 'ty_a', family: 'f2', note: 'y'.repeat(1000) },
    ]), { layout: FAMILY_LAYOUT })
    const manifest = readManifest(dir)
    const store = readStore(dir)

    const next = recordShardWrite(dir, manifest, {
      touchedTypeIds: ['ty_a'],
      rowsByType: { ty_a: store.experiences.filter((row) => String(row.typeId) === 'ty_a') },
      compact: { maxBucketBytes: 1, hotMaxBytes: 1, nMax: 1, compactRatio: 0.1, maxRounds: 4 },
    })

    assert.equal(next.layout, FAMILY_LAYOUT, 'recordShardWrite 后布局必须保持 family')
    assert.equal(fs.existsSync(path.join(dir, 'cold')), false, '分族布局暂不做压缩下沉，不得建 cold/')
    assert.equal(fs.existsSync(path.join(dir, '.locks')), false, '分族布局不应进入 compactBucket 的备份路径')
    assert.equal(readStore(dir).experiences.length, 2, '容量闸设为 1 也不得删行/下沉')
    for (const bucket of next.buckets) {
      assert.ok(fs.existsSync(path.join(dir, bucket.file)), `manifest 登记的文件必须存在：${bucket.file}`)
    }
  } finally {
    cleanup(dir)
  }
})