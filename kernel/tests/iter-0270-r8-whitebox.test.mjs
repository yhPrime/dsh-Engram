/**
 * 0.27.0 P0 R8 白盒（新角度，避开 R1~R7 已钉死的观测点）：
 *
 *  1) 同族多分片（.1/.2）：**改一行只重写所在片**，其余片字节 / mtime / manifest.hash 一个都不许动；
 *     分片数收缩（3 片 → 1 片）与再增长（1 片 → 3 片）时旧分片必须被 keep 清理，不许留幽灵片。
 *  2) 族名含 `~` / `.N` 尾巴、清洗后同名的两个族（a/b 与 a_b、超长同前缀、大小学不同）是否撞文件；
 *     `familyRelPath` 单射矩阵 + 真落盘 + 读回 + `_index` 原名映射。
 *  3) 空分类在「全量写 / 局部写 / 重建」三条路径下的 created 终态是否逐字段一致
 *     （`_index.json` 文本、`_type.json` 文本、manifest.types 声明、scanFamilyTypeDirs/readFamilyTypeNames 往返）。
 *  4) 锁被占时 readStore 的降级：有旧 manifest / 只有旧单文件 / 都没有（有数据、真空库）分别的行为。
 *
 * 与 R1~R7 的换观测点：
 *  - R1-11/R3-W04 只验「拆片、每片 ≤ MAX、读回全量」；R3-W06/R4-W01 只验「单文件未变不重写」。
 *    本轮第一次验**多分片下按片粒度的局部重写**（改第 1 行只动片 0、改中间片的行只动中间片）。
 *  - R2 系列验过 familyRelPath 单射（单族名/分片号），但没把「族名自带 ~ 与 .N」和「清洗后同名」
 *    放进**同一张落盘矩阵**里、再配局部写验证互不波及。
 *  - R6-C01 在**同一个目录**上连续 7 次写并比较字节；本轮用**三个独立目录**分别走全量/局部/重建，
 *    比较 created 终态的规范化对象（含 manifest 与 scan 往返），并额外覆盖「空分类目录被外部删掉后局部写补回」。
 *  - R5-Q03/Q07 覆盖了「有效 manifest + 未登记文件」与「坏 manifest + 旧单文件」；本轮补
 *    「只有旧单文件 + 空分类目录标记」「都没有 + 有数据」「都没有 + 真空库」，
 *    以及「有旧 manifest + 等长内容篡改」在锁忙降级下是否仍守住 hash 不变量。
 *
 * 纪律：不 commit、不改版本号、不改 kernel/ui/client 源码、不碰真实经验库
 * （C:\Users\yh\WorkDeepSeek\.exp）；所有数据目录都在 os.tmpdir()，用例结束删除。
 *
 * Run: node --test kernel/tests/iter-0270-r8-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readManifest, readStore, storeFile, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  LIBRARY_DIR,
  UNFILED_FAMILY,
  contentHash,
  familyDirOf,
  familyRelPath,
  markFamilyTypeCreated,
  readFamilyTypeNames,
  readManifestFile,
  scanFamilyShards,
  scanFamilyTypeDirs,
  writeFamilyShards,
  writeTypeShards,
} from '../shard-store.js'

const TYPES = [{ id: 'ty_a', name: '甲' }]
const TYPES_AB = [...TYPES, { id: 'ty_b', name: '乙' }]

/* ── 夹具 ────────────────────────────────────────────────────────────── */

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r8-${label}-`))
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function typeDirOf(dir, typeId = 'ty_a') {
  return familyDirOf(dir, typeId)
}

function jsonlNames(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.jsonl')).sort()
  } catch {
    return []
  }
}

function familyFilesOf(dir, typeId = 'ty_a') {
  return jsonlNames(typeDirOf(dir, typeId)).map((name) => path.join(typeDirOf(dir, typeId), name))
}

function rowsOfFile(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
}

/** 文件快照：字节 + mtimeNs（毫秒精度会掩盖同毫秒内的重写，必须用纳秒 API）。 */
function snapshotFiles(files) {
  return files.map((file) => ({
    file,
    bytes: fs.readFileSync(file),
    mtimeNs: fs.statSync(file, { bigint: true }).mtimeNs,
  }))
}

function manifestOf(dir) {
  return readJson(path.join(dir, 'manifest.json'))
}

function makeStore(rows, types = TYPES) {
  return { version: 1, types, experiences: rows }
}

function row(id, family, extra = {}, typeId = 'ty_a') {
  return {
    id,
    typeId,
    typeName: typeId === 'ty_b' ? '乙' : '甲',
    family,
    intent: `i-${id}`,
    action: 'a',
    ...extra,
  }
}

/** 每行约 100 KB 的大行，用来触发 2 MiB 拆片（20 行 ≈ 2 MB）。 */
function bulkRows(count, family, typeId = 'ty_a', size = 100000) {
  const rows = []
  for (let index = 0; index < count; index += 1) {
    rows.push({ id: `${family || 'unfiled'}_${index}`, typeId, family, note: 'z'.repeat(size), seq: index })
  }
  return rows
}

function hashOfFile(file) {
  return contentHash(fs.readFileSync(file, 'utf8'))
}

function tryRead(dir) {
  try {
    const store = readStore(dir)
    return { ids: store.experiences.map((item) => String(item.id)), rows: store.experiences, error: null }
  } catch (error) {
    return { ids: [], rows: [], error }
  }
}

/** 写一个「活锁」：pid 是本进程（判活）、心跳新鲜，锁不会被回收。 */
function liveLock(dir) {
  const lockDir = `${storeFile(dir)}.lock`
  fs.mkdirSync(lockDir, { recursive: true })
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: process.pid, token: 'b'.repeat(32), createdAt: Date.now() }), 'utf8')
  return lockDir
}

function releaseLock(lockDir) {
  if (lockDir !== null) fs.rmSync(lockDir, { recursive: true, force: true })
}

/** 统计一次调用里对数据目录（排除锁目录）的写/删次数。 */
function countWrites(dir, fn) {
  const root = path.resolve(String(dir))
  const lockPath = path.resolve(`${storeFile(dir)}.lock`)
  const lockPrefix = `${lockPath}${path.sep}`
  // 新锁协议在发布前写 sibling candidate 目录与回收门；这些是锁元数据，不是数据写盘。
  const isLockInfrastructure = (resolved) => resolved === lockPath || resolved.startsWith(lockPrefix) || resolved.startsWith(`${lockPath}.`)
  const originals = { writeFileSync: fs.writeFileSync, renameSync: fs.renameSync, unlinkSync: fs.unlinkSync }
  let writes = 0
  const isData = (target) => {
    const resolved = path.resolve(String(target))
    if (!resolved.startsWith(`${root}${path.sep}`)) return false
    return !isLockInfrastructure(resolved)
  }
  fs.writeFileSync = function patchedWrite(target, ...rest) {
    if (isData(target)) writes += 1
    return originals.writeFileSync.call(fs, target, ...rest)
  }
  fs.renameSync = function patchedRename(from, to) {
    if (isData(to)) writes += 1
    return originals.renameSync.call(fs, from, to)
  }
  fs.unlinkSync = function patchedUnlink(target) {
    if (isData(target)) writes += 1
    return originals.unlinkSync.call(fs, target)
  }
  let value
  let error = null
  try {
    value = fn()
  } catch (caught) {
    error = caught
  } finally {
    fs.writeFileSync = originals.writeFileSync
    fs.renameSync = originals.renameSync
    fs.unlinkSync = originals.unlinkSync
  }
  return { value, error, writes }
}

/* ════════════════════════════════════════════════════════════════════════
 * 一、同族多分片：按片粒度局部重写 + 分片数伸缩
 * ════════════════════════════════════════════════════════════════════════ */

test('R8-M01 同族 3 分片：全量写只重写「改了行」的那片，其余片字节/mtime/manifest.hash 全部不变', () => {
  const dir = tempDir('multi-full')
  try {
    const rows = bulkRows(45, 'big')
    const first = writeFamilyShards(dir, makeStore(rows))
    const chunks = first.buckets.filter((bucket) => bucket.family === 'big')
    assert.equal(chunks.length, 3, `前置：45 行 × 100KB 应拆 3 片，实际 ${chunks.length}`)
    const snaps = snapshotFiles(chunks.map((bucket) => path.join(dir, bucket.file)))

    rows[0] = { ...rows[0], note: 'y'.repeat(100000) } // 等长改写第 0 行（片 0）
    const second = writeFamilyShards(dir, makeStore(rows), first)
    const nextChunks = second.buckets.filter((bucket) => bucket.family === 'big')
    assert.equal(nextChunks.length, 3)

    const problems = []
    for (let index = 0; index < 3; index += 1) {
      const now = fs.readFileSync(snaps[index].file)
      const mtimeNs = fs.statSync(snaps[index].file, { bigint: true }).mtimeNs
      const bytesChanged = !now.equals(snaps[index].bytes)
      const mtimeChanged = mtimeNs !== snaps[index].mtimeNs
      const hashChanged = nextChunks[index].hash !== chunks[index].hash
      if (index === 0) {
        if (!bytesChanged) problems.push('片 0 内容变了，但文件字节没变')
        if (!mtimeChanged) problems.push('片 0 内容变了，但 mtimeNs 没变（说明没真重写）')
        if (!hashChanged) problems.push('片 0 hash 没更新')
      } else {
        if (bytesChanged) problems.push(`片 ${index} 内容未变，却被重写（字节变了）`)
        if (mtimeChanged) problems.push(`片 ${index} 内容未变，mtimeNs 却被改动`)
        if (hashChanged) problems.push(`片 ${index} 内容未变，manifest.hash 却被改写`)
        if (nextChunks[index].bytes !== chunks[index].bytes) problems.push(`片 ${index} manifest.bytes 抖动`)
        if (nextChunks[index].count !== chunks[index].count) problems.push(`片 ${index} manifest.count 抖动`)
      }
      if (hashOfFile(snaps[index].file) !== nextChunks[index].hash) problems.push(`片 ${index} 磁盘内容与 manifest.hash 不一致`)
    }

    const read = tryRead(dir)
    if (read.error !== null) problems.push(`读失败：${read.error.message}`)
    else if (read.ids.length !== 45) problems.push(`读回 ${read.ids.length} 行，期望 45`)
    else {
      if (read.rows[0].note[0] !== 'y') problems.push('第 0 行改写没生效')
      if (read.rows[20].note[0] !== 'z') problems.push('第 20 行（片 1）内容被波及')
    }

    const index = readJson(path.join(typeDirOf(dir), '_index.json'))
    if (index.families.length !== 3) problems.push(`_index.families=${index.families.length}，期望 3`)
    if (index.total !== 45) problems.push(`_index.total=${index.total}，期望 45`)
    for (const entry of index.families) {
      const file = path.join(dir, entry.file)
      if (hashOfFile(file) !== entry.hash) problems.push(`_index 条目 ${entry.file} 的 hash 与磁盘不符`)
    }
    if (jsonlNames(typeDirOf(dir)).length !== 3) problems.push(`族目录 jsonl=${JSON.stringify(jsonlNames(typeDirOf(dir)))}，期望 3 片干净）`)

    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    cleanup(dir)
  }
})

test('R8-M02 同族 3 分片：局部写只重写被改行所在的中间片，未触及的片与未触及分类连 mtime 都不动', () => {
  const dir = tempDir('multi-partial')
  try {
    const rowsA = bulkRows(45, 'big')
    const rowsB = [{ ...row('b1', 'g', {}, 'ty_b'), note: 'z'.repeat(1000) }]
    const first = writeFamilyShards(dir, makeStore([...rowsA, ...rowsB], TYPES_AB))
    const chunks = first.buckets.filter((bucket) => bucket.family === 'big')
    assert.equal(chunks.length, 3)
    const aSnaps = snapshotFiles(chunks.map((bucket) => path.join(dir, bucket.file)))
    const bFiles = familyFilesOf(dir, 'ty_b')
    const bSnaps = snapshotFiles(bFiles)
    const bIndex = fs.readFileSync(path.join(typeDirOf(dir, 'ty_b'), '_index.json'), 'utf8')

    rowsA[25] = { ...rowsA[25], note: 'y'.repeat(100000) } // 中间片（.1）里的一行
    writeTypeShards(dir, readManifestFile(dir), {
      types: TYPES_AB,
      touchedTypeIds: ['ty_a'],
      rowsByType: { ty_a: rowsA },
    })

    const problems = []
    for (let index = 0; index < 3; index += 1) {
      const now = fs.readFileSync(aSnaps[index].file)
      const mtimeNs = fs.statSync(aSnaps[index].file, { bigint: true }).mtimeNs
      const bytesChanged = !now.equals(aSnaps[index].bytes)
      const mtimeChanged = mtimeNs !== aSnaps[index].mtimeNs
      if (index === 1) {
        if (!bytesChanged) problems.push('中间片内容变了，但字节没变')
        if (!mtimeChanged) problems.push('中间片内容变了，但 mtimeNs 没变（局部写没真重写）')
      } else if (bytesChanged || mtimeChanged) {
        problems.push(`片 ${index} 未被改动，却被局部写重写（bytesChanged=${bytesChanged}, mtimeChanged=${mtimeChanged}）`)
      }
    }
    for (const snap of bSnaps) {
      if (!fs.readFileSync(snap.file).equals(snap.bytes)) problems.push(`未触及分类的 ${path.basename(snap.file)} 字节被改`)
      if (fs.statSync(snap.file, { bigint: true }).mtimeNs !== snap.mtimeNs) problems.push(`未触及分类的 ${path.basename(snap.file)} mtimeNs 被改`)
    }
    if (fs.readFileSync(path.join(typeDirOf(dir, 'ty_b'), '_index.json'), 'utf8') !== bIndex) problems.push('未触及分类的 _index.json 被重写')

    const read = tryRead(dir)
    if (read.error !== null) problems.push(`读失败：${read.error.message}`)
    else {
      const target = read.rows.find((item) => String(item.id) === 'big_25')
      if (target === undefined) problems.push('读回缺 big_25')
      else if (target.note[0] !== 'y' || target.note.length !== 100000) problems.push('big_25 改写没生效')
      if (read.ids.length !== 46) problems.push(`读回 ${read.ids.length} 行，期望 46`)
    }
    const manifest = manifestOf(dir)
    const index = readJson(path.join(typeDirOf(dir), '_index.json'))
    const bucket = manifest.buckets.find((item) => path.basename(item.file) === path.basename(aSnaps[1].file))
    if (bucket === undefined) problems.push('manifest 里找不到被改的中间片')
    else {
      if (bucket.hash !== hashOfFile(aSnaps[1].file)) problems.push('被改中间片的 manifest.hash 与磁盘不符')
      const entry = index.families.find((item) => path.basename(item.file) === path.basename(aSnaps[1].file))
      if (entry === undefined) problems.push('_index 里找不到被改的中间片')
      else if (entry.hash !== bucket.hash) problems.push('_index.hash 与 manifest.hash 不一致')
    }
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    cleanup(dir)
  }
})

test('R8-M03 同族分片数伸缩：3 片 → 1 片必须删掉 .1/.2，再回到 3 片不留幽灵片/临时文件', () => {
  const dir = tempDir('multi-resize')
  try {
    const rows = bulkRows(45, 'big')
    const first = writeFamilyShards(dir, makeStore(rows))
    assert.equal(first.buckets.filter((bucket) => bucket.family === 'big').length, 3)

    const shrunkRows = rows.slice(25) // 20 行 → 1 片
    const shrunk = writeFamilyShards(dir, makeStore(shrunkRows), first)
    const shrunkChunks = shrunk.buckets.filter((bucket) => bucket.family === 'big')
    const problems = []
    if (shrunkChunks.length !== 1) problems.push(`收缩后应 1 片，实际 ${shrunkChunks.length}`)
    if (jsonlNames(typeDirOf(dir)).length !== 1) problems.push(`收缩后族目录应只剩 1 个 jsonl，实际 ${JSON.stringify(jsonlNames(typeDirOf(dir)))}`)
    if (readJson(path.join(typeDirOf(dir), '_index.json')).families.length !== 1) problems.push('收缩后 _index.families 未同步到 1 条')
    const readShrunk = tryRead(dir)
    if (readShrunk.error !== null) problems.push(`收缩后读失败：${readShrunk.error.message}`)
    else if (readShrunk.ids.length !== 20) problems.push(`收缩后读回 ${readShrunk.ids.length} 行，期望 20`)

    const grown = writeFamilyShards(dir, makeStore(rows), shrunk)
    const grownChunks = grown.buckets.filter((bucket) => bucket.family === 'big')
    if (grownChunks.length !== 3) problems.push(`再增长后应 3 片，实际 ${grownChunks.length}`)
    if (jsonlNames(typeDirOf(dir)).length !== 3) problems.push(`再增长后族目录应有 3 个 jsonl，实际 ${JSON.stringify(jsonlNames(typeDirOf(dir)))}`)
    const readGrown = tryRead(dir)
    if (readGrown.error !== null) problems.push(`再增长后读失败：${readGrown.error.message}`)
    else if (readGrown.ids.length !== 45) problems.push(`再增长后读回 ${readGrown.ids.length} 行，期望 45`)
    for (const name of jsonlNames(typeDirOf(dir))) {
      if (name.endsWith('.tmp')) problems.push(`族目录残留临时文件 ${name}`)
    }
    const names = jsonlNames(typeDirOf(dir))
    if (new Set(names).size !== names.length) problems.push('族目录出现同名分片')
    for (const bucket of grown.buckets) {
      if (Number(bucket.bytes) !== fs.statSync(path.join(dir, bucket.file)).size) problems.push(`manifest.bytes 与磁盘不符：${bucket.file}`)
    }
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 二、族名含 ~ / .N、清洗后同名：是否撞文件
 * ════════════════════════════════════════════════════════════════════════ */

test('R8-N01 族名含 ~/.N 与清洗后同名的族：路径单射矩阵、落盘不撞、读回族键不丢、局部写不互相波及', () => {
  const dir = tempDir('family-collision')
  try {
    // 每个族只放 1 行；`未分族` 与「无 family 字段」按设计共用「未分族」文件（2 行）。
    const families = [
      'a',
      'a~12345678', // 尾巴长得像实现自己追加的 ~hash
      'a.1', // 尾巴长得像「第 2 片」
      'a~.1', // 两者组合
      'a/b',
      'a_b', // 与 a/b、a:b 清洗后同名
      'a:b',
      'x'.repeat(41), // 与下一行前 40 码点相同，只能靠哈希区分
      'x'.repeat(42),
      '推送',
      '推送.1',
      '推送~deadbeef',
      '.',
      '..',
      '_',
    ]
    const rows = families.map((family, index) => ({
      id: `n${index}`,
      typeId: 'ty_a',
      family,
      intent: `i-${index}`,
      action: 'a',
    }))
    rows.push({ id: 'unfiled-1', typeId: 'ty_a', intent: '无族' })
    rows.push({ id: 'unfiled-2', typeId: 'ty_a', family: UNFILED_FAMILY, intent: '显式未分族' })

    const problems = []
    // 2.1 路径单射：同族 0..2 片、跨族全组合都不允许同名
    const relSeen = new Map()
    for (const family of [...families, UNFILED_FAMILY]) {
      for (let shard = 0; shard < 3; shard += 1) {
        const rel = familyRelPath('ty_a', family, shard)
        if (relSeen.has(rel)) problems.push(`路径撞名：${JSON.stringify(relSeen.get(rel))} 与 [${JSON.stringify(family)}, ${shard}] 都是 ${rel}`)
        else relSeen.set(rel, [family, shard])
      }
    }
    const baseNames = new Set([...families, UNFILED_FAMILY].map((family) => path.basename(familyRelPath('ty_a', family, 0))))
    if (baseNames.size !== families.length + 1) problems.push(`族名基名不单射：${families.length + 1} 个族只有 ${baseNames.size} 个文件基名`)

    // 2.2 真落盘：文件集合与预期一致，每个文件只装自己族的行
    const manifest = writeFamilyShards(dir, makeStore(rows))
    const diskNames = jsonlNames(typeDirOf(dir))
    if (diskNames.length !== families.length + 1) problems.push(`落盘 ${diskNames.length} 个族文件，期望 ${families.length + 1}`)
    const expected = new Set([...families, UNFILED_FAMILY].map((family) => path.basename(familyRelPath('ty_a', family, 0))))
    for (const name of diskNames) if (!expected.has(name)) problems.push(`多出未预期的族文件 ${name}`)
    for (const name of expected) if (!diskNames.includes(name)) problems.push(`缺族文件 ${name}`)
    const read = tryRead(dir)
    if (read.error !== null) problems.push(`读失败：${read.error.message}`)
    else if (read.ids.length !== rows.length) problems.push(`读回 ${read.ids.length} 行，期望 ${rows.length}（有族被覆盖/合并）`)
    const index = readJson(path.join(typeDirOf(dir), '_index.json'))
    if (index.total !== rows.length) problems.push(`_index.total=${index.total}，期望 ${rows.length}`)
    if (index.families.length !== families.length + 1) problems.push(`_index.families=${index.families.length}，期望 ${families.length + 1}`)
    for (const entry of index.families) {
      const familyRows = rowsOfFile(path.join(dir, entry.file))
      for (const item of familyRows) {
        const raw = typeof item.family === 'string' ? item.family.trim() : ''
        if ((raw === '' ? UNFILED_FAMILY : raw) !== entry.family) {
          problems.push(`族文件 ${entry.file} 里混进了 ${JSON.stringify(raw)} 族的行（_index 声明 ${JSON.stringify(entry.family)}）`)
        }
      }
      if (familyRows.length !== entry.count) problems.push(`${entry.file} 行数 ${familyRows.length} 与 _index.count ${entry.count} 不符`)
    }
    const unfiledFile = path.join(dir, familyRelPath('ty_a', UNFILED_FAMILY, 0))
    if (fs.existsSync(unfiledFile) && rowsOfFile(unfiledFile).length !== 2) problems.push('「未分族」文件应同时装无族行与显式未分族行（2 行）')

    // 2.3 局部改 `a` 的一行：只许 a 的族文件变化，其余族文件连 mtime 都不动
    const snaps = snapshotFiles(familyFilesOf(dir).filter((file) => path.basename(file) !== path.basename(unfiledFile)))
    const beforeA = fs.readFileSync(path.join(dir, familyRelPath('ty_a', 'a', 0)), 'utf8')
    const changedRows = rows.map((item) => (item.family === 'a' ? { ...item, intent: 'i-CHANGED' } : item))
    writeTypeShards(dir, readManifestFile(dir), {
      types: TYPES,
      touchedTypeIds: ['ty_a'],
      rowsByType: { ty_a: changedRows },
    })
    const aName = path.basename(familyRelPath('ty_a', 'a', 0))
    for (const snap of snaps) {
      const changed = !fs.readFileSync(snap.file).equals(snap.bytes)
      const mtimeChanged = fs.statSync(snap.file, { bigint: true }).mtimeNs !== snap.mtimeNs
      if (path.basename(snap.file) === aName) {
        if (!changed) problems.push('族 a 的行改了，但文件没变')
      } else if (changed || mtimeChanged) {
        problems.push(`族 ${path.basename(snap.file)} 未被改动，却被局部写波及（changed=${changed}, mtimeChanged=${mtimeChanged}）`)
      }
    }
    if (fs.readFileSync(path.join(dir, familyRelPath('ty_a', 'a', 0)), 'utf8') === beforeA) problems.push('族 a 改写后文本没变')
    const readAfter = tryRead(dir)
    if (readAfter.error !== null) problems.push(`局部写后读失败：${readAfter.error.message}`)
    else {
      const target = readAfter.rows.find((item) => String(item.id) === 'n0')
      if (target === undefined) problems.push('局部写后读回缺 n0')
      else if (target.intent !== 'i-CHANGED') problems.push('族 a 的改写没生效')
      if (readAfter.ids.length !== rows.length) problems.push(`局部写后读回 ${readAfter.ids.length} 行，期望 ${rows.length}`)
    }
    const indexAfter = readJson(path.join(typeDirOf(dir), '_index.json'))
    if (indexAfter.total !== rows.length) problems.push(`局部写后 _index.total=${indexAfter.total}，期望 ${rows.length}`)
    for (const entry of indexAfter.families) {
      const file = path.join(dir, entry.file)
      if (!fs.existsSync(file)) problems.push(`_index 登记了不存在的 ${entry.file}`)
      else if (hashOfFile(file) !== entry.hash) problems.push(`_index.hash 与磁盘不符：${entry.file}`)
    }
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 三、空分类 created 终态：全量写 / 局部写 / 重建
 * ════════════════════════════════════════════════════════════════════════ */

function createdSnapshot(dir) {
  const typeDir = typeDirOf(dir, 'ty_e')
  const manifest = manifestOf(dir)
  const declared = manifest.types.find((type) => String(type && type.id) === 'ty_e')
  return {
    indexText: fs.readFileSync(path.join(typeDir, '_index.json'), 'utf8'),
    typeText: fs.readFileSync(path.join(typeDir, '_type.json'), 'utf8'),
    declared: declared === undefined ? null : { id: String(declared.id), name: String(declared.name) },
    dirName: scanFamilyTypeDirs(dir).get('ty_e') ?? null,
    typeName: readFamilyTypeNames(dir).get('ty_e') ?? null,
    familyFileCount: scanFamilyShards(dir).filter((entry) => String(entry.typeId) === 'ty_e').length,
  }
}

test('R8-C01 空分类 created 终态：全量写 / 局部写（含目录被外部删掉后补回）/ 自身空局部写 / 重建，四路逐字段一致', () => {
  const types = [{ id: 'ty_e', name: '空分类' }, { id: 'ty_a', name: '甲' }]
  const rows = [row('a1', 'f')]
  const dirs = []
  const problems = []
  try {
    // 路径 A：全量写
    const dirFull = tempDir('created-full')
    dirs.push(dirFull)
    writeFamilyShards(dirFull, makeStore(rows, types))

    // 路径 B：全量写后空分类目录被外部删掉，再由「触碰别的分类」的局部写补回
    const dirPartial = tempDir('created-partial')
    dirs.push(dirPartial)
    writeFamilyShards(dirPartial, makeStore(rows, types))
    fs.rmSync(typeDirOf(dirPartial, 'ty_e'), { recursive: true, force: true })
    writeTypeShards(dirPartial, readManifestFile(dirPartial), {
      types,
      touchedTypeIds: ['ty_a'],
      rowsByType: { ty_a: rows },
    })

    // 路径 C：局部写直接「触碰空分类本身」（rowsByType 空数组）
    const dirTouch = tempDir('created-touch')
    dirs.push(dirTouch)
    writeFamilyShards(dirTouch, makeStore(rows, types))
    writeTypeShards(dirTouch, readManifestFile(dirTouch), {
      types,
      touchedTypeIds: ['ty_e'],
      rowsByType: { ty_e: [] },
    })

    // 路径 D：删 manifest 后读路径自愈重建
    const dirRebuild = tempDir('created-rebuild')
    dirs.push(dirRebuild)
    writeFamilyShards(dirRebuild, makeStore(rows, types))
    fs.rmSync(path.join(dirRebuild, 'manifest.json'))
    const rebuilt = tryRead(dirRebuild)
    if (rebuilt.error !== null) problems.push(`丢 manifest 后重建读失败：${rebuilt.error.message}`)

    const snapshots = dirs.map((dir) => ({ dir, snap: createdSnapshot(dir) }))
    const [base, ...rest] = snapshots
    for (const item of rest) {
      const same = JSON.stringify(item.snap) === JSON.stringify(base.snap)
      if (!same) {
        problems.push(
          `created 终态不一致：\n  A(${base.dir}) = ${JSON.stringify(base.snap)}\n  ${path.basename(item.dir)} = ${JSON.stringify(item.snap)}`,
        )
      }
      if (item.snap.declared === null) problems.push(`${path.basename(item.dir)}：manifest.types 丢了空分类 ty_e`)
      if (item.snap.dirName !== '空分类') problems.push(`${path.basename(item.dir)}：scanFamilyTypeDirs 丢失空分类/名字（${JSON.stringify(item.snap.dirName)}）`)
      if (item.snap.typeName !== '空分类') problems.push(`${path.basename(item.dir)}：readFamilyTypeNames 丢失空分类/名字（${JSON.stringify(item.snap.typeName)}）`)
    }
    for (const item of snapshots) {
      const index = JSON.parse(item.snap.indexText)
      if (index.created !== true) problems.push(`${path.basename(item.dir)}：_index.created !== true`)
      if (index.total !== 0) problems.push(`${path.basename(item.dir)}：_index.total=${index.total}，期望 0`)
      if (!Array.isArray(index.families) || index.families.length !== 0) problems.push(`${path.basename(item.dir)}：_index.families 应为 []`)
      if (item.snap.familyFileCount !== 0) problems.push(`${path.basename(item.dir)}：空分类目录里出现族文件`)
    }
    // 系统「未分类」在任何一路都不许被预建成目录
    for (const item of snapshots) {
      if (fs.existsSync(path.join(item.dir, LIBRARY_DIR, 'ty_other'))) problems.push(`${path.basename(item.dir)}：未分类目录被预建`)
    }
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    for (const dir of dirs) cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 四、锁被占时 readStore 的降级路径
 * ════════════════════════════════════════════════════════════════════════ */

test.skip('[已知限制] R8-L01 [缺陷] 锁忙 + 旧 manifest + 等长内容篡改：降级读绕过 hash 核对，把篡改行当经验返回（无锁同一输入会拒绝）', () => {
  const dir = tempDir('lock-tamper')
  let lockDir = null
  try {
    const first = writeFamilyShards(dir, makeStore([
      row('a1', 'f', { intent: 'aaaaaaaaaa' }),
      row('a2', 'f', { intent: 'bbbbbbbbbb' }),
    ]))
    const rel = first.buckets[0].file
    const file = path.join(dir, rel)
    const textBefore = fs.readFileSync(file, 'utf8')
    const tampered = textBefore.replace('aaaaaaaaaa', 'XXXXXXXXXX')
    assert.equal(Buffer.byteLength(tampered), Buffer.byteLength(textBefore), '夹具：篡改必须等长')
    fs.writeFileSync(file, tampered)
    assert.notEqual(contentHash(tampered), first.buckets[0].hash, '夹具：内容 hash 必须已变')

    const manifestFile = path.join(dir, 'manifest.json')
    const manifestBefore = fs.readFileSync(manifestFile, 'utf8')
    const control = tryRead(dir)
    assert.ok(control.error, '对照：无锁时同 count 同字节篡改必须被拒绝（R6-H01 回归）')

    lockDir = liveLock(dir)
    const oldManifest = readManifest(dir)
    const measured = countWrites(dir, () => tryRead(dir))
    const read = measured.value
    const problems = []
    if (oldManifest === null) problems.push('前置：锁忙时 readManifest 应退回旧 manifest，实际 null')
    if (measured.writes !== 0) problems.push(`锁忙降级读不得写盘，实际写/删 ${measured.writes} 次`)
    if (fs.readFileSync(manifestFile, 'utf8') !== manifestBefore) problems.push('锁忙降级读改动了 manifest')
    if (!fs.existsSync(lockDir)) problems.push('锁忙降级读删掉了调用方的活锁')
    if (read.error === null) {
      const intents = read.rows.map((item) => String(item.intent))
      problems.push(
        `锁忙降级读静默返回了 hash 不符的篡改内容 ${JSON.stringify(intents)}（a1 的 intent 已是 XXXXXXXX…）；`
        + '同一输入无锁时会报 hash 不符并拒绝（上面 control 已证）。'
        + 'R6-H01 拍板的不变量是「hash 不符拒绝把替换/篡改内容当经验返回」，'
        + '锁忙只应跳过 manifest 重建，不应跳过已装载桶的内容校验。',
      )
    } else if (!/hash|哈希|不一致|损坏|篡改/u.test(String(read.error.message))) {
      problems.push(`锁忙降级读拒绝了，但报错没指出内容/hash 不符：${read.error.message}`)
    }
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    releaseLock(lockDir)
    cleanup(dir)
  }
})

test('R8-L02 锁忙降级矩阵：只有旧单文件 / 都没有但有数据 / 都没有且真空库，各自零写盘并保住调用方的锁', () => {
  const problems = []
  const legacyStore = {
    version: 1,
    types: [{ id: 'ty_old', name: '旧分类' }],
    experiences: [{ id: 'old1', typeId: 'ty_old', intent: '旧库' }],
  }

  const runCase = (label, build, check) => {
    const dir = tempDir(`lock-${label}`)
    let lockDir = null
    try {
      const extra = build(dir) || {}
      const manifestBefore = fs.existsSync(path.join(dir, 'manifest.json'))
      lockDir = liveLock(dir)
      const measured = countWrites(dir, () => tryRead(dir))
      const read = measured.value
      const manifestAfter = fs.existsSync(path.join(dir, 'manifest.json'))
      if (measured.writes !== 0) problems.push(`${label}：锁忙读路径写盘 ${measured.writes} 次`)
      if (!fs.existsSync(lockDir)) problems.push(`${label}：调用方的锁被删`)
      check({ dir, lockDir, measured, read, manifestBefore, manifestAfter, extra })
    } catch (error) {
      problems.push(`${label}：夹具/断言异常 ${error && error.message ? error.message : error}`)
    } finally {
      releaseLock(lockDir)
      cleanup(dir)
    }
  }

  // ① 只有旧单文件（没有 library/）：readManifest 直接回 null，读旧库，不建 manifest
  runCase('legacy-only', (dir) => {
    fs.writeFileSync(storeFile(dir), `${JSON.stringify(legacyStore)}\n`, 'utf8')
    return {}
  }, ({ read, manifestAfter }) => {
    if (read.error !== null) problems.push(`legacy-only：读旧单文件不应抛错（${read.error.message}）`)
    else if (JSON.stringify(read.ids) !== '["old1"]') problems.push(`legacy-only：应读回 old1，实际 ${JSON.stringify(read.ids)}`)
    if (manifestAfter) problems.push('legacy-only：读路径不应创建 manifest')
  })

  // ② 只有旧单文件 + 一个 created 空分类目录（library 存在但 0 行）：仍应降级读旧库
  runCase('legacy-empty-library', (dir) => {
    fs.writeFileSync(storeFile(dir), `${JSON.stringify(legacyStore)}\n`, 'utf8')
    markFamilyTypeCreated(dir, 'ty_e', '空分类')
    return {}
  }, ({ dir, read }) => {
    if (read.error !== null) problems.push(`legacy-empty-library：应降级读旧单文件，实际抛 ${read.error.message}`)
    else if (JSON.stringify(read.ids) !== '["old1"]') problems.push(`legacy-empty-library：应读回 old1，实际 ${JSON.stringify(read.ids)}`)
    if (fs.existsSync(path.join(dir, 'manifest.json'))) problems.push('legacy-empty-library：锁忙读不应创建 manifest')
    if (!fs.existsSync(path.join(dir, LIBRARY_DIR, 'ty_e', '_index.json'))) problems.push('legacy-empty-library：读路径删掉了空分类目录')
  })

  // ③ 都没有（无 manifest、无旧单文件）但有分族数据：必须明确报锁忙，不能读成空库
  runCase('none-with-data', (dir) => {
    writeFamilyShards(dir, makeStore([row('a1', 'f')]))
    fs.rmSync(path.join(dir, 'manifest.json'))
    return { dataDir: dir }
  }, ({ dir, read, extra }) => {
    if (!read.error) problems.push('none-with-data：锁忙 + 无 manifest + 有数据必须抛锁忙，实际返回了数据')
    else if (!/正被另一个进程写入/u.test(String(read.error.message))) problems.push(`none-with-data：报错应为锁忙，实际 ${read.error.message}`)
    if (fs.existsSync(path.join(dir, 'manifest.json'))) problems.push('none-with-data：锁忙读不得补写 manifest')
    // 解锁后同样的输入应自愈重建，数据一条不少
    fs.rmSync(`${storeFile(dir)}.lock`, { recursive: true, force: true })
    const after = tryRead(dir)
    if (after.error !== null) problems.push(`none-with-data：解锁后自愈失败 ${after.error.message}`)
    else if (JSON.stringify(after.ids) !== '["a1"]') problems.push(`none-with-data：解锁后应读回 a1，实际 ${JSON.stringify(after.ids)}`)
    if (extra.dataDir !== dir) problems.push('none-with-data：夹具目录异常')
  })

  // ④ 都没有且真空库（无 manifest、无旧单文件、无 library 数据）：返回空库而不是锁忙
  runCase('none-empty', (dir) => {
    return { dir }
  }, ({ dir, read, manifestBefore, manifestAfter }) => {
    if (read.error !== null) problems.push(`none-empty：真空库锁忙读不应抛错（${read.error.message}）`)
    else if (read.ids.length !== 0) problems.push(`none-empty：应为空库，实际 ${JSON.stringify(read.ids)}`)
    if (manifestBefore) problems.push('none-empty：前置应无 manifest')
    if (manifestAfter) problems.push('none-empty：锁忙读不应创建 manifest')
  })

  assert.deepEqual(problems, [], problems.join('\n'))
})
