/**
 * 0.27.0 P0 R5 白盒（终态回归）：分族存储的「重建整段持锁 / 空分类与未分类目录策略 /
 * 扫除×created / 锁回收上限×waitMs / storage 三函数混合布局 / 迁移工具 DRY 边界」。
 *
 * 被测：0.27.0 P0 分族存储（HEAD 8841f32；R1~R4 共修 35+ 缺陷，P0 304 过 1 skip）的
 * `kernel/shard-store.js` + `kernel/store.js` + `tools/migrate-family-layout.mjs`。
 * 与 R4 白盒换观测点，本轮只看：
 *  - 重建整段持锁的行为矩阵：manifest 缺失/损坏 + 活锁（锁忙→null）时读路径到底返回什么、
 *    是否零写盘；有效 manifest 与磁盘不符 + 活锁是否降级读旧快照且解锁后重建；已登记族文件
 *    缺失时是否拒绝降级；重建的扫描/读族/写族/写 manifest 是否全程在锁内；
 *  - 空分类/未分类目录策略：系统「未分类」0 行不预建；声明空分类建档案柜（created:true）；
 *    未分类有行落 ty_other；空分类目录被外部删除后全量写重建；created 空分类长出第一行；
 *  - 扫除×created：丢 manifest 重建时类型名/created 恢复、同 id 去重、索引刷新；损坏族文件
 *    拒绝重建且不写 manifest；坏 `_index` 不丢数据；`_index` 档案柜 vs 只有 `_type` 的幽灵；
 *  - withStoreLock：残留锁回收次数上限（≤3）与 waitMs=0/150 的组合；活锁不回收；
 *    活 pid + 心跳过期仍不得回收（同步锁阻塞事件循环，心跳暂停不等于持有者死亡）；
 *  - storageBytes / storageUsage / storageFileCount 在混合布局（library+旧 buckets+cold+
 *    legacy+未迁移单文件+created 空目录+杂项/.tmp）下逐项数值自洽，以及删 manifest/冷档、
 *    重建之后的账目变化；
 *  - 迁移工具 `--dry-run` 的 DRY 边界：健康旧布局 / 坏 manifest / 空 manifest / 缺 manifest /
 *    空库 manifest 是否零写盘；坏 manifest 的非 dry-run 迁移是否仍能完成。
 *
 * 带「[缺陷]」的用例是**回归钉死**：在 HEAD 8841f32 上会失败（详见测试消息与 _tmp 日志），
 * 修复后应全绿；其余用例是既有契约，失败即为回归。
 *
 * 纪律：不 commit、不改版本号、不改 kernel/ui/client 源码、不碰真实经验库；
 * 所有数据目录都在 os.tmpdir()，用例结束删除。
 *
 * Run: node --test kernel/tests/iter-0270-r5-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SYSTEM_TYPE, readManifest, readStore, storeFile, withStoreLock, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  FAMILY_SCHEMA,
  LIBRARY_DIR,
  UNFILED_FAMILY,
  markFamilyTypeCreated,
  readManifestFile,
  storageBytes,
  storageFileCount,
  storageUsage,
  writeFamilyShards,
} from '../shard-store.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(REPO_ROOT, 'tools', 'migrate-family-layout.mjs')
const TS = '2026-11-19T00:00:00.000Z'

/* ── 夹具 ────────────────────────────────────────────────────────────── */

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r5-${label}-`))
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function makeStore(rows, types) {
  return { version: 1, types, experiences: rows }
}

function typeDirOf(dir, typeId) {
  return path.join(dir, LIBRARY_DIR, typeId)
}

function libraryDirNames(dir) {
  try {
    return fs.readdirSync(path.join(dir, LIBRARY_DIR)).sort()
  } catch {
    return []
  }
}

function jsonlNames(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).sort()
  } catch {
    return []
  }
}

/** library/<type>/ 下全部族文件（只认 .jsonl）。 */
function familyFiles(dir) {
  const root = path.join(dir, LIBRARY_DIR)
  const out = []
  let types = []
  try {
    types = fs.readdirSync(root)
  } catch {
    return out
  }
  for (const typeId of types) {
    let names = []
    try {
      names = fs.readdirSync(path.join(root, typeId))
    } catch {
      names = []
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const file = path.join(root, typeId, name)
      out.push({ file, rel: `${LIBRARY_DIR}/${typeId}/${name}`, size: fs.statSync(file).size })
    }
  }
  return out.sort((left, right) => (left.rel < right.rel ? -1 : left.rel > right.rel ? 1 : 0))
}

function subJsonlFiles(dir, sub) {
  const out = []
  let names = []
  try {
    names = fs.readdirSync(path.join(dir, sub))
  } catch {
    return out
  }
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue
    const file = path.join(dir, sub, name)
    out.push({ file, rel: `${sub}/${name}`, size: fs.statSync(file).size })
  }
  return out.sort((left, right) => (left.rel < right.rel ? -1 : left.rel > right.rel ? 1 : 0))
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

/** 写一个「活锁」：当前进程 pid + 新协议 owner.json。 */
function writeLiveLock(dir) {
  const lockDir = `${storeFile(dir)}.lock`
  fs.mkdirSync(lockDir, { recursive: true })
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: process.pid, token: 'a'.repeat(32), createdAt: Date.now() }), 'utf8')
  return lockDir
}

/** 写一个可验证死亡 owner 的残留锁。 */
function writeStaleLock(dir) {
  const exited = spawnSync(process.execPath, ['-e', ''], { windowsHide: true })
  assert.equal(exited.status, 0)
  const lockDir = `${storeFile(dir)}.lock`
  fs.mkdirSync(lockDir, { recursive: true })
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: exited.pid, token: 'b'.repeat(32), createdAt: Date.now() }), 'utf8')
  return lockDir
}

/**
 * 用「子进程把锁目录当作 cwd」制造 Windows 上删不掉的目录（EPERM），
 * 用来确定性地测「回收次数上限」：rmSync 每次都失败，实现最多重试 3 次。
 */
async function holdDirAsCwd(dirPath) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { cwd: dirPath, stdio: 'ignore' })
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  return child
}

async function releaseDirHolder(child) {
  if (child === null || child === undefined) return
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGKILL')
  await exited
}

/** 统计 withStoreLock 期间「对锁目录的 rmSync 尝试次数」，其余 rmSync 原样放行。 */
function countLockRemovals(lockDir, fn) {
  const original = fs.rmSync
  const target = path.resolve(lockDir)
  let calls = 0
  fs.rmSync = function patchedRm(targetPath, options) {
    if (path.resolve(String(targetPath)) === target) calls += 1
    return original.call(fs, targetPath, options)
  }
  let value
  let error = null
  try {
    value = fn()
  } catch (caught) {
    error = caught
  } finally {
    fs.rmSync = original
  }
  return { value, error, calls }
}

/** 统计一次读/写期间对数据目录（不含锁目录）的写盘次数。 */
function countDataWrites(dir, fn) {
  const root = path.resolve(String(dir))
  const lockPath = path.resolve(`${storeFile(dir)}.lock`)
  const lockPrefix = `${lockPath}${path.sep}`
  const originals = { writeFileSync: fs.writeFileSync, renameSync: fs.renameSync }
  let writes = 0
  const isData = (target) => {
    const resolved = path.resolve(String(target))
    if (!resolved.startsWith(`${root}${path.sep}`)) return false
    return resolved !== lockPath && !resolved.startsWith(lockPrefix) && !resolved.startsWith(`${lockPath}.`)
  }
  fs.writeFileSync = function patchedWrite(target, ...rest) {
    if (isData(target)) writes += 1
    return originals.writeFileSync.call(fs, target, ...rest)
  }
  fs.renameSync = function patchedRename(from, to) {
    if (isData(to)) writes += 1
    return originals.renameSync.call(fs, from, to)
  }
  let result
  let error = null
  try {
    result = fn()
  } catch (caught) {
    error = caught
  } finally {
    fs.writeFileSync = originals.writeFileSync
    fs.renameSync = originals.renameSync
  }
  return { value: result, error, writes }
}

/**
 * 观测「重建期间锁是否一直在」：记录 library/ 的扫描、族文件读取、族文件/索引/manifest 写入
 * 发生瞬间锁目录是否存在。读取路径里的前置 mismatch 检查会在锁外，记录的第一批为 false 属正常；
 * 一旦进入重建（第一次 true），之后所有观测都必须仍为 true。
 */
function observeRebuildLock(dir, fn) {
  const lockDir = `${storeFile(dir)}.lock`
  const library = path.resolve(path.join(dir, LIBRARY_DIR))
  const manifestFile = path.resolve(path.join(dir, 'manifest.json'))
  const observations = []
  const originals = {
    readdirSync: fs.readdirSync,
    readFileSync: fs.readFileSync,
    writeFileSync: fs.writeFileSync,
    renameSync: fs.renameSync,
  }
  const underLibrary = (target) => {
    const resolved = path.resolve(String(target))
    return resolved === library || resolved.startsWith(`${library}${path.sep}`)
  }
  const push = (op, target) => observations.push({ op, rel: path.relative(dir, String(target)), lock: fs.existsSync(lockDir) })
  fs.readdirSync = function patchedReaddir(target, options) {
    if (underLibrary(target)) push('scan', target)
    return originals.readdirSync.call(fs, target, options)
  }
  fs.readFileSync = function patchedRead(target, options) {
    if (underLibrary(target) && String(target).endsWith('.jsonl')) push('read-family', target)
    return originals.readFileSync.call(fs, target, options)
  }
  fs.writeFileSync = function patchedWrite(target, ...rest) {
    if (underLibrary(target)) {
      const name = path.basename(String(target))
      if (String(target).endsWith('.jsonl')) push('write-family', target)
      else if (name === '_index.json' || name === '_type.json') push('write-index', target)
    }
    return originals.writeFileSync.call(fs, target, ...rest)
  }
  fs.renameSync = function patchedRename(from, to) {
    if (underLibrary(to)) {
      const name = path.basename(String(to))
      if (String(to).endsWith('.jsonl')) push('write-family', to)
      else if (name === '_index.json' || name === '_type.json') push('write-index', to)
    }
    if (path.resolve(String(to)) === manifestFile) push('write-manifest', to)
    return originals.renameSync.call(fs, from, to)
  }
  let value
  let error = null
  try {
    value = fn()
  } catch (caught) {
    error = caught
  } finally {
    fs.readdirSync = originals.readdirSync
    fs.readFileSync = originals.readFileSync
    fs.writeFileSync = originals.writeFileSync
    fs.renameSync = originals.renameSync
  }
  return { value, error, observations }
}

/* ════════════════════════════════════════════════════════════════════════
 * 一、重建整段持锁：锁忙→null→读旧快照 的行为矩阵
 * ════════════════════════════════════════════════════════════════════════ */

test('R5-Q01 [缺陷] manifest 缺失 + 活锁：读路径不得把有数据的库静默读成空库', () => {
  const dir = tempDir('rebuild-missing-live')
  let lockDir = null
  try {
    writeFamilyShards(dir, makeStore(
      [{ id: 'a1', typeId: 'ty_a', family: 'f', intent: 'x' }],
      [{ id: 'ty_a', name: '甲' }],
    ))
    fs.rmSync(path.join(dir, 'manifest.json'))
    lockDir = writeLiveLock(dir)

    const measured = countDataWrites(dir, () => {
      try {
        return { rows: readStore(dir).experiences.map((row) => row.id) }
      } catch (error) {
        return { error: String((error && error.message) || error) }
      }
    })
    const outcome = measured.value
    assert.equal(measured.error, null, 'readStore 不应抛出非锁忙异常')
    const busy = typeof outcome.error === 'string' && /正被另一个进程写入/u.test(outcome.error)
    const kept = Array.isArray(outcome.rows) && outcome.rows.length === 1 && outcome.rows[0] === 'a1'

    const problems = []
    if (!busy && !kept) {
      problems.push(
        `manifest 缺失 + 活锁：readStore 既没抛「正被另一个进程写入」，也没返回磁盘上存在的 1 行（a1），`
        + `而是 ${typeof outcome.error === 'string' ? `抛错 ${outcome.error}` : `返回 ${JSON.stringify(outcome.rows)} 行`}；`
        + '锁忙只是读路径，磁盘事实源（library/）明明有数据，读成空库会让调用方看到经验全消失。',
      )
    }
    if (measured.writes !== 0) problems.push(`锁忙时 readStore 不得写盘，实际写 ${measured.writes} 次`)
    if (fs.existsSync(path.join(dir, 'manifest.json'))) problems.push('锁忙时不得顺手创建 manifest.json')
    if (!fs.existsSync(lockDir)) problems.push('调用方的活锁不得被读路径删掉')
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    if (lockDir !== null) fs.rmSync(lockDir, { recursive: true, force: true })
    cleanup(dir)
  }
})

test('R5-Q02 [缺陷] manifest 损坏 + 活锁：不得静默空库；坏 manifest 必须原样保留', () => {
  const dir = tempDir('rebuild-broken-live')
  let lockDir = null
  try {
    writeFamilyShards(dir, makeStore(
      [{ id: 'a1', typeId: 'ty_a', family: 'f' }],
      [{ id: 'ty_a', name: '甲' }],
    ))
    const broken = '{这不是合法 JSON\n'
    fs.writeFileSync(path.join(dir, 'manifest.json'), broken, 'utf8')
    lockDir = writeLiveLock(dir)

    const measured = countDataWrites(dir, () => {
      try {
        return { rows: readStore(dir).experiences.map((row) => row.id) }
      } catch (error) {
        return { error: String((error && error.message) || error) }
      }
    })
    const outcome = measured.value
    assert.equal(measured.error, null, 'readStore 不应抛出非锁忙异常')
    const busy = typeof outcome.error === 'string' && /正被另一个进程写入/u.test(outcome.error)
    const kept = Array.isArray(outcome.rows) && outcome.rows.length === 1 && outcome.rows[0] === 'a1'

    const problems = []
    if (!busy && !kept) {
      problems.push(
        `manifest 损坏 + 活锁：readStore 既没抛「正被另一个进程写入」，也没返回磁盘上的 1 行（a1），`
        + `而是 ${typeof outcome.error === 'string' ? `抛错 ${outcome.error}` : `返回 ${JSON.stringify(outcome.rows)} 行`}；`
        + 'readManifest 的注释承诺自愈「不会把库读空」，这里却静默返回空库。',
      )
    }
    if (measured.writes !== 0) problems.push(`锁忙时 readStore 不得写盘，实际写 ${measured.writes} 次`)
    assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), broken, '锁忙时不得覆盖/修复坏 manifest（那是另一进程的写盘职责）')
    if (!fs.existsSync(lockDir)) problems.push('调用方的活锁不得被读路径删掉')
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    if (lockDir !== null) fs.rmSync(lockDir, { recursive: true, force: true })
    cleanup(dir)
  }
})

test('R5-Q03 有效 manifest 与磁盘不符 + 活锁：零写盘降级读旧快照，解锁后再重建', () => {
  const dir = tempDir('rebuild-mismatch-live')
  let lockDir = null
  try {
    const store = makeStore([{ id: 'a1', typeId: 'ty_a', family: 'f' }], [{ id: 'ty_a', name: '甲' }])
    writeFamilyShards(dir, store)
    const typeDir = typeDirOf(dir, 'ty_a')
    fs.writeFileSync(path.join(typeDir, 'extra~deadbeef.jsonl'), '{"id":"x1","typeId":"ty_a","family":"extra"}\n', 'utf8')

    const manifestFile = path.join(dir, 'manifest.json')
    const beforeBytes = fs.readFileSync(manifestFile, 'utf8')
    const beforeMtime = fs.statSync(manifestFile, { bigint: true }).mtimeNs
    const beforeManifest = readManifestFile(dir)
    lockDir = writeLiveLock(dir)

    const measured = countDataWrites(dir, () => readStore(dir))
    assert.equal(measured.error, null, `锁忙读旧快照不应抛错：${measured.error && measured.error.message}`)
    assert.equal(measured.writes, 0, '锁忙时读路径必须零写盘（重建交给下一个能拿到锁的读）')
    assert.deepEqual(
      measured.value.experiences.map((row) => row.id),
      ['a1'],
      '锁忙时应按旧 manifest 读已登记的族文件，未登记的 extra 行不得凭空出现',
    )
    assert.equal(fs.readFileSync(manifestFile, 'utf8'), beforeBytes, '锁忙时 manifest 字节不得变化')
    assert.equal(fs.statSync(manifestFile, { bigint: true }).mtimeNs, beforeMtime, '锁忙时 manifest 不得被重写')
    assert.equal(fs.existsSync(lockDir), true, '调用方的活锁不得被删')
    assert.deepEqual(readManifest(dir).buckets.map((bucket) => bucket.file), beforeManifest.buckets.map((bucket) => bucket.file), 'readManifest 必须退回旧 manifest，不得返回 null')

    // 解锁后同样的输入应触发重建：extra 行被登记，manifest 更新，锁由本次重建清理。
    fs.rmSync(lockDir, { recursive: true, force: true })
    lockDir = null
    const rebuilt = readStore(dir)
    assert.deepEqual(rebuilt.experiences.map((row) => row.id).sort(), ['a1', 'x1'])
    assert.notEqual(fs.readFileSync(manifestFile, 'utf8'), beforeBytes, '解锁后必须真的重建 manifest')
    assert.equal(fs.existsSync(`${storeFile(dir)}.lock`), false, '重建结束必须释放锁目录')
  } finally {
    if (lockDir !== null) fs.rmSync(lockDir, { recursive: true, force: true })
    cleanup(dir)
  }
})

test('R5-Q04 已登记的族文件被删 + 活锁：必须抛错，不得返回少行快照', () => {
  const dir = tempDir('rebuild-declared-missing')
  let lockDir = null
  try {
    writeFamilyShards(dir, makeStore(
      [{ id: 'a1', typeId: 'ty_a', family: 'f' }, { id: 'a2', typeId: 'ty_a', family: 'f' }],
      [{ id: 'ty_a', name: '甲' }],
    ))
    const manifest = readManifestFile(dir)
    const rel = manifest.buckets[0].file
    fs.rmSync(path.join(dir, rel))
    const manifestFile = path.join(dir, 'manifest.json')
    const beforeBytes = fs.readFileSync(manifestFile, 'utf8')
    lockDir = writeLiveLock(dir)

    const measured = countDataWrites(dir, () => readStore(dir))
    assert.ok(measured.error, '已登记族文件缺失时 readStore 必须抛错（不能按少行快照继续）')
    assert.match(String(measured.error.message), /分片丢失|族文件/u, `错误必须点名缺失的分片/族文件：${measured.error.message}`)
    assert.equal(measured.writes, 0, '错误路径不得写盘')
    assert.equal(fs.readFileSync(manifestFile, 'utf8'), beforeBytes, '错误路径不得改 manifest')
    assert.equal(fs.existsSync(lockDir), true, '错误路径不得删调用方的锁')
    assert.equal(fs.existsSync(path.join(dir, rel)), false, '读路径不得悄悄补写缺失的族文件')
  } finally {
    if (lockDir !== null) fs.rmSync(lockDir, { recursive: true, force: true })
    cleanup(dir)
  }
})

test('R5-Q05 重建整段持锁：扫描/读族/写族/写索引/写 manifest 全在锁内，结束后锁清理', () => {
  const dir = tempDir('rebuild-hold-lock')
  try {
    const store = makeStore(
      [
        { id: 'a1', typeId: 'ty_a', family: '推送', intent: 'x' },
        { id: 'a2', typeId: 'ty_a', intent: 'y' },
        { id: 'b1', typeId: 'ty_b', family: '编写', intent: 'z' },
      ],
      [{ id: 'ty_a', name: '甲' }, { id: 'ty_b', name: '乙' }],
    )
    writeFamilyShards(dir, store)
    fs.rmSync(path.join(dir, 'manifest.json'))

    const observed = observeRebuildLock(dir, () => readStore(dir))
    assert.equal(observed.error, null, `重建不应抛错：${observed.error && observed.error.message}`)
    assert.deepEqual(observed.value.experiences.map((row) => row.id).sort(), ['a1', 'a2', 'b1'], '重建必须读回全部行')
    const firstLocked = observed.observations.findIndex((item) => item.lock === true)
    assert.ok(firstLocked >= 0, `重建期间必须能观测到锁；实际观测=${JSON.stringify(observed.observations.slice(0, 8))}`)
    const commitIndex = observed.observations.findIndex((item) => item.op === 'write-manifest')
    assert.ok(commitIndex >= 0, '重建必须写 manifest（观测缺失）')
    assert.ok(firstLocked <= commitIndex, '锁必须在 manifest 写盘之前拿到，并覆盖整个重建段')

    // 重建段 = 第一次观测到锁 → manifest 落盘。段内必须全程持锁；落盘之后的正常读路径不再需要锁。
    const rebuildSegment = observed.observations.slice(firstLocked, commitIndex + 1)
    const unlockedInSegment = rebuildSegment.filter((item) => item.lock !== true)
    assert.deepEqual(
      unlockedInSegment,
      [],
      `锁一旦拿到，扫描+去重+重写必须全程持有，不得中途释放；违反的观测=${JSON.stringify(unlockedInSegment.slice(0, 6))}`,
    )
    assert.equal(fs.existsSync(`${storeFile(dir)}.lock`), false, '重建结束必须删除锁目录')

    const writeOps = observed.observations.filter((item) => item.op === 'write-family' || item.op === 'write-index' || item.op === 'write-manifest')
    const unlockedWrites = writeOps.filter((item) => item.lock !== true)
    assert.deepEqual(unlockedWrites, [], `所有重建写盘必须在锁内：${JSON.stringify(unlockedWrites.slice(0, 6))}`)
    const lockedOps = new Set(rebuildSegment.map((item) => item.op))
    for (const required of ['scan', 'read-family', 'write-family', 'write-index', 'write-manifest']) {
      assert.equal(lockedOps.has(required), true, `重建缺少在锁内发生的 ${required} 观测（实际=${JSON.stringify([...lockedOps])}）`)
    }
  } finally {
    cleanup(dir)
  }
})

test('R5-Q06 [缺陷] 旧布局（buckets）重建必须同样持锁：活锁时不得写 manifest', () => {
  const dir = tempDir('rebuild-legacy-lock')
  let lockDir = null
  try {
    writeStore(dir, makeStore([{ id: 'a1', typeId: 'ty_a', intent: 'x' }], [{ id: 'ty_a', name: '甲' }]))
    const manifest = readManifestFile(dir)
    assert.notEqual(manifest.layout, FAMILY_LAYOUT, '前置：必须是旧布局（buckets）')
    fs.rmSync(path.join(dir, 'manifest.json'))
    lockDir = writeLiveLock(dir)

    const measured = countDataWrites(dir, () => {
      try {
        return { rows: readStore(dir).experiences.map((row) => row.id) }
      } catch (error) {
        return { error: String((error && error.message) || error) }
      }
    })
    assert.equal(measured.error, null, 'readStore 不应抛出非锁忙异常')
    const outcome = measured.value
    const busy = typeof outcome.error === 'string' && /正被另一个进程写入/u.test(outcome.error)
    const problems = []
    if (!busy && measured.writes > 0) {
      problems.push(
        `旧布局 manifest 缺失 + 活锁：readStore 仍写盘 ${measured.writes} 次并返回 ${JSON.stringify(outcome.rows)}；`
        + 'R4 的「扫描+去重+重写整体持 withStoreLock」只包了分族分支，旧 buckets 重建依旧无锁，可能覆盖并发写者的 manifest。',
      )
    }
    if (!busy && fs.existsSync(path.join(dir, 'manifest.json'))) {
      problems.push('旧布局重建在锁忙时创建了 manifest.json（应跳过写盘：锁忙→null→读旧快照/抛锁忙）')
    }
    if (!fs.existsSync(lockDir)) problems.push('调用方的活锁不得被旧布局重建删掉')
    assert.deepEqual(problems, [], problems.join('\n'))
  } finally {
    if (lockDir !== null) fs.rmSync(lockDir, { recursive: true, force: true })
    cleanup(dir)
  }
})

test('R5-Q07 损坏 manifest + 活锁 + 未迁移单文件：降级读 exp-lib.json 旧快照，且零写盘', () => {
  const dir = tempDir('rebuild-broken-live-legacy')
  let lockDir = null
  try {
    writeFamilyShards(dir, makeStore([{ id: 'new1', typeId: 'ty_a', family: 'f' }], [{ id: 'ty_a', name: '甲' }]))
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{bad\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'exp-lib.json'), `${JSON.stringify(makeStore(
      [{ id: 'old1', typeId: 'ty_old', intent: '旧库' }],
      [{ id: 'ty_old', name: '旧分类' }],
    ))}\n`, 'utf8')
    lockDir = writeLiveLock(dir)

    const measured = countDataWrites(dir, () => readStore(dir))
    assert.equal(measured.error, null)
    assert.deepEqual(measured.value.experiences.map((row) => row.id), ['old1'], 'manifest 不可用且锁忙时必须退回 exp-lib.json 旧快照')
    assert.equal(measured.writes, 0, '锁忙时不得写盘')
    assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), '{bad\n', '坏 manifest 必须原样保留')
    assert.equal(fs.existsSync(lockDir), true)
  } finally {
    if (lockDir !== null) fs.rmSync(lockDir, { recursive: true, force: true })
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 二、空分类 / 未分类目录策略
 * ════════════════════════════════════════════════════════════════════════ */

test('R5-E01 未分类不预建：只有系统类型且 0 行时，library/ 里没有 ty_other 目录', () => {
  const dir = tempDir('unfiled-no-prebuild')
  try {
    const manifest = writeFamilyShards(dir, makeStore([], [{ ...SYSTEM_TYPE }]))
    assert.equal(fs.existsSync(path.join(dir, LIBRARY_DIR)), true, '分族布局标记必须落盘（library/ 根）')
    assert.deepEqual(libraryDirNames(dir), [], '系统「未分类」0 行时不得预建目录')
    assert.deepEqual(manifest.buckets, [])
    assert.deepEqual(manifest.types.map((type) => type.id), [SYSTEM_TYPE.id])
    const store = readStore(dir)
    assert.deepEqual(store.experiences, [])
    assert.deepEqual(store.types.map((type) => type.id), [SYSTEM_TYPE.id])
  } finally {
    cleanup(dir)
  }
})

test('R5-E02 声明空分类建档案柜：目录 + _type/_index.created，系统类型仍不预建', () => {
  const dir = tempDir('declared-empty-cabinet')
  try {
    const store = makeStore([], [{ id: 'ty_a', name: '甲' }, { ...SYSTEM_TYPE }])
    const manifest = writeFamilyShards(dir, store)
    assert.deepEqual(libraryDirNames(dir), ['ty_a'], '声明的空分类必须保留目录；系统未分类不得预建')
    const typeDir = typeDirOf(dir, 'ty_a')
    assert.deepEqual(jsonlNames(typeDir), [], '空分类目录里不得有族文件')
    assert.equal(readJson(path.join(typeDir, '_type.json')).name, '甲', '_type.json 名字必须写入')
    const index = readJson(path.join(typeDir, '_index.json'))
    assert.deepEqual(index.families, [], '_index.families 必须为空')
    assert.equal(index.created, true, '空分类必须带 created:true（重建/清扫据此保留档案柜）')
    assert.deepEqual(manifest.types.map((type) => type.id).sort(), ['ty_a', 'ty_other'], 'manifest.types 必须保留声明的空分类')
    assert.deepEqual(readStore(dir).types.map((type) => type.id).sort(), ['ty_a', 'ty_other'])
  } finally {
    cleanup(dir)
  }
})

test('R5-E03 未分类有行：落 ty_other 目录、行不丢；空族落「未分族」', () => {
  const dir = tempDir('unfiled-with-rows')
  try {
    const store = makeStore(
      [
        { id: 'u1', typeId: 'ty_other', family: '推送' },
        { id: 'u2', typeId: '', family: '' },
        { id: 'u3', typeId: 'ty_ghost', family: '编写' },
      ],
      [{ ...SYSTEM_TYPE }],
    )
    const manifest = writeFamilyShards(dir, store)
    assert.deepEqual(libraryDirNames(dir), ['ty_other'], '未分类/未知类型的行必须有落点：ty_other 目录')
    assert.equal(jsonlNames(typeDirOf(dir, 'ty_other')).length, 3, '三个族（推送/未分族/编写）各一个族文件')
    assert.deepEqual(manifest.buckets.map((bucket) => bucket.typeId), ['ty_other', 'ty_other', 'ty_other'], '未知类型必须归 ty_other')
    assert.deepEqual(manifest.buckets.map((bucket) => bucket.family).sort(), ['编写', '推送', UNFILED_FAMILY].sort())
    const store2 = readStore(dir)
    assert.deepEqual(store2.experiences.map((row) => row.id).sort(), ['u1', 'u2', 'u3'])
    for (const row of store2.experiences) {
      assert.equal(row.typeId, 'ty_other', `读回的行 typeId 必须归一为 ty_other：${row.id}`)
    }
    assert.equal(fs.existsSync(typeDirOf(dir, 'ty_ghost')), false, '未知类型不得凭空建目录')
  } finally {
    cleanup(dir)
  }
})

test('R5-E04 空分类目录被外部删除：下一次全量写必须重建目录，created 标记与 manifest.types 不丢', () => {
  const dir = tempDir('empty-cabinet-recreate')
  try {
    const store = makeStore([], [{ id: 'ty_a', name: '甲' }])
    const first = writeFamilyShards(dir, store)
    markFamilyTypeCreated(dir, 'ty_a', '甲')
    fs.rmSync(typeDirOf(dir, 'ty_a'), { recursive: true, force: true })
    assert.deepEqual(libraryDirNames(dir), [], '前置：目录已被外部删除')

    const second = writeFamilyShards(dir, store, first)
    const typeDir = typeDirOf(dir, 'ty_a')
    assert.equal(fs.existsSync(typeDir), true, '全量写必须重建空分类目录（否则 manifest 与磁盘分叉）')
    assert.equal(readJson(path.join(typeDir, '_index.json')).created, true, '重建后的空分类仍须带 created:true')
    assert.deepEqual(second.types.map((type) => type.id), ['ty_a'], 'manifest.types 不得丢空分类')
    assert.equal(readStore(dir).types.some((type) => type.id === 'ty_a'), true)
  } finally {
    cleanup(dir)
  }
})

test('R5-E05 created 空分类长出第一行再清空：族清单刷新、目录与 created 保留、行可读', () => {
  const dir = tempDir('created-grow-shrink')
  try {
    const emptyStore = makeStore([], [{ id: 'ty_a', name: '甲' }])
    writeFamilyShards(dir, emptyStore)
    markFamilyTypeCreated(dir, 'ty_a', '甲')
    const typeDir = typeDirOf(dir, 'ty_a')

    const withRow = makeStore([{ id: 'a1', typeId: 'ty_a', family: '推送' }], [{ id: 'ty_a', name: '甲' }])
    const grown = writeFamilyShards(dir, withRow, readManifestFile(dir))
    const grownIndex = readJson(path.join(typeDir, '_index.json'))
    assert.equal(grownIndex.families.length, 1, '长出第一行后 _index 必须登记真实族')
    assert.equal(grownIndex.families[0].family, '推送')
    assert.equal(grownIndex.families[0].count, 1)
    // 0.27 终口径（R7-C01）：非空分类不写 created；清空后再回到空分类时才恢复 created:true。
    assert.equal(grownIndex.created, undefined, '非空分类不得保留 created 标记（索引不随历史漂移）')
    assert.equal(grown.buckets.length, 1)
    assert.deepEqual(readStore(dir).experiences.map((row) => row.id), ['a1'], '第一行必须可读')

    const emptied = writeFamilyShards(dir, emptyStore, readManifestFile(dir))
    const emptiedIndex = readJson(path.join(typeDir, '_index.json'))
    assert.equal(fs.existsSync(typeDir), true, '清空后仍声明该分类 → 目录必须保留')
    assert.deepEqual(emptiedIndex.families, [], '清空后族清单必须刷新为空')
    assert.equal(emptiedIndex.created, true)
    assert.deepEqual(emptied.buckets, [])
    assert.deepEqual(readStore(dir).experiences, [])
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 三、扫除 × created：丢 manifest 重建
 * ════════════════════════════════════════════════════════════════════════ */

test('R5-S01 丢 manifest 重建：类型名/created 恢复、同 id 去重、_index 刷新、schema3', () => {
  const dir = tempDir('rebuild-restore')
  try {
    const typeA = typeDirOf(dir, 'ty_a')
    fs.mkdirSync(typeA, { recursive: true })
    fs.writeFileSync(path.join(typeA, 'f1~aaaa1111.jsonl'), '{"id":"d1","typeId":"ty_a","family":"f1","hits":1}\n{"id":"d2","typeId":"ty_a","family":"f1"}\n', 'utf8')
    fs.writeFileSync(path.join(typeA, 'f2~bbbb2222.jsonl'), '{"id":"d1","typeId":"ty_a","family":"f2","hits":9}\n', 'utf8')
    fs.writeFileSync(path.join(typeA, '_type.json'), '{"typeId":"ty_a","name":"甲"}\n', 'utf8')
    fs.writeFileSync(path.join(typeA, '_index.json'), `${JSON.stringify({
      typeId: 'ty_a',
      families: [
        { file: 'library/ty_a/f1~aaaa1111.jsonl', family: 'f1', count: 2 },
        { file: 'library/ty_a/f2~bbbb2222.jsonl', family: 'f2', count: 1 },
      ],
      unfiled: 0,
      total: 3,
    })}\n`, 'utf8')

    const emptyType = typeDirOf(dir, 'ty_empty')
    fs.mkdirSync(emptyType, { recursive: true })
    fs.writeFileSync(path.join(emptyType, '_type.json'), '{"typeId":"ty_empty","name":"空分类"}\n', 'utf8')
    fs.writeFileSync(path.join(emptyType, '_index.json'), '{"typeId":"ty_empty","families":[],"unfiled":0,"total":0,"created":true}\n', 'utf8')
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), false, '前置：manifest 已丢')

    const store = readStore(dir)
    const manifest = readManifestFile(dir)
    assert.notEqual(manifest, null, '丢 manifest 后必须重建')
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    assert.equal(manifest.duplicates, 1, '重建必须登记看过 1 个重复副本')
    assert.deepEqual(store.experiences.map((row) => [row.id, row.hits]).sort(), [['d1', 9], ['d2', undefined]].sort(), '同 id 去重必须留较强副本')
    assert.deepEqual(store.types.map((type) => [type.id, type.name]).sort(), [['ty_a', '甲'], ['ty_empty', '空分类'], ['ty_other', '未分类']].sort(), '类型名必须从 _type.json 恢复，created 空分类不得丢')

    const files = jsonlNames(typeA)
    const physicalIds = files.flatMap((name) => linesOf(path.join(typeA, name)).map((line) => JSON.parse(line).id))
    assert.equal(physicalIds.length, 2, `去重后的物理行数必须为 2（否则下一次读又看到重复）：files=${JSON.stringify(files)}`)
    assert.deepEqual([...physicalIds].sort(), ['d1', 'd2'])
    const index = readJson(path.join(typeA, '_index.json'))
    assert.equal(index.families.length, files.length, '_index 族条目必须与族文件一一对应')
    assert.equal(index.families.reduce((sum, item) => sum + item.count, 0), 2, '_index total 必须等于实际行数')
    assert.equal(index.created, undefined, '有行的分类不得带 created 标记')
    assert.equal(readJson(path.join(emptyType, '_index.json')).created, true, 'created 空分类重建后仍须带 created:true')
    assert.equal(fs.existsSync(`${storeFile(dir)}.lock`), false, '重建结束锁必须释放')
  } finally {
    cleanup(dir)
  }
})

test('R5-S02 损坏族文件 + 丢 manifest：拒绝重建、不写 manifest、文件不动、锁释放', () => {
  const dir = tempDir('rebuild-corrupt-family')
  try {
    writeFamilyShards(dir, makeStore(
      [{ id: 'a1', typeId: 'ty_a', family: 'f' }, { id: 'a2', typeId: 'ty_a', family: 'f' }],
      [{ id: 'ty_a', name: '甲' }],
    ))
    const typeDir = typeDirOf(dir, 'ty_a')
    const rel = jsonlNames(typeDir)[0]
    const file = path.join(typeDir, rel)
    const corrupt = '{"id":"a1","typeId":"ty_a","family":"f"}\nnot-json\n'
    fs.writeFileSync(file, corrupt, 'utf8')
    fs.rmSync(path.join(dir, 'manifest.json'))

    assert.throws(
      () => readStore(dir),
      (error) => {
        const message = String((error && error.message) || '')
        assert.match(message, /第 2 行不是合法 JSON/u, `必须以行号抛错：${message}`)
        assert.ok(message.includes(rel), `错误必须点名文件：${message}`)
        return true
      },
    )
    assert.equal(fs.existsSync(path.join(dir, 'manifest.json')), false, '重建失败不得写 manifest（不得把少行快照当事实）')
    assert.equal(fs.readFileSync(file, 'utf8'), corrupt, '读路径不得改动族文件')
    assert.equal(fs.existsSync(`${storeFile(dir)}.lock`), false, '异常路径必须释放锁')
  } finally {
    cleanup(dir)
  }
})

test('R5-S03 坏 _index.json：重建不得丢数据，重建后 _index 必须写回有效 JSON', () => {
  const dir = tempDir('rebuild-corrupt-index')
  try {
    const typeDir = typeDirOf(dir, 'ty_a')
    fs.mkdirSync(typeDir, { recursive: true })
    fs.writeFileSync(path.join(typeDir, '推送~aaaa1111.jsonl'), '{"id":"a1","typeId":"ty_a","family":"推送"}\n', 'utf8')
    fs.writeFileSync(path.join(typeDir, '_type.json'), '{"typeId":"ty_a","name":"甲"}\n', 'utf8')
    fs.writeFileSync(path.join(typeDir, '_index.json'), '{broken\n', 'utf8')

    const store = readStore(dir)
    assert.deepEqual(store.experiences.map((row) => row.id), ['a1'], '坏 _index 只是派生索引，不得丢数据')
    const index = readJson(path.join(typeDir, '_index.json'))
    assert.equal(index.families.length, 1, '重建后 _index 必须是有效 JSON 且登记真实族')
    assert.equal(index.families[0].family, '推送', '族名应能从行字段/文件名恢复')
    assert.equal(index.total, 1)
    assert.deepEqual(store.types.map((type) => [type.id, type.name]).sort(), [['ty_a', '甲'], ['ty_other', '未分类']].sort())
  } finally {
    cleanup(dir)
  }
})

test('R5-S04 重建认 _index 档案柜、拒绝只有 _type.json 的幽灵目录', () => {
  const dir = tempDir('rebuild-cabinet-vs-ghost')
  try {
    const typeA = typeDirOf(dir, 'ty_a')
    fs.mkdirSync(typeA, { recursive: true })
    fs.writeFileSync(path.join(typeA, 'f~11111111.jsonl'), '{"id":"a1","typeId":"ty_a","family":"f"}\n', 'utf8')
    fs.writeFileSync(path.join(typeA, '_type.json'), '{"typeId":"ty_a","name":"甲"}\n', 'utf8')
    fs.writeFileSync(path.join(typeA, '_index.json'), `${JSON.stringify({ typeId: 'ty_a', families: [], unfiled: 0, total: 0 })}\n`, 'utf8')

    // 有 _index.json（即使没有 created:true、没有 _type.json）→ 视为合法档案柜。
    const cabinet = typeDirOf(dir, 'ty_cabinet')
    fs.mkdirSync(cabinet, { recursive: true })
    fs.writeFileSync(path.join(cabinet, '_index.json'), '{"typeId":"ty_cabinet","families":[],"unfiled":0,"total":0}\n', 'utf8')

    // 只有 _type.json → 幽灵目录，不得建类。
    const ghost = typeDirOf(dir, 'ty_ghost')
    fs.mkdirSync(ghost, { recursive: true })
    fs.writeFileSync(path.join(ghost, '_type.json'), '{"typeId":"ty_ghost","name":"幽灵"}\n', 'utf8')

    const store = readStore(dir)
    const types = store.types.map((type) => type.id)
    assert.equal(types.includes('ty_cabinet'), true, '有 _index.json 的空目录必须按档案柜恢复')
    assert.equal(types.includes('ty_ghost'), false, '只有 _type.json 的幽灵目录不得建类')
    assert.deepEqual(libraryDirNames(dir).sort(), ['ty_a', 'ty_cabinet'], '幽灵目录必须被重建清扫掉')
    assert.equal(readJson(path.join(cabinet, '_index.json')).created, true, '恢复空档案柜时必须补 created:true')
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 四、锁回收上限（≤3 次）× waitMs 组合
 * ════════════════════════════════════════════════════════════════════════ */

test('R5-K01 可验证死亡 owner 残留 + waitMs=0：回收一次、执行一次、释放干净；无 owner 旧目录 fail closed', () => {
  const dir = tempDir('lock-stale-zero')
  try {
    const lockDir = writeStaleLock(dir)
    let calls = 0
    const value = withStoreLock(dir, () => { calls += 1; return 'ok' }, { waitMs: 0 })
    assert.equal(value, 'ok')
    assert.equal(calls, 1)
    assert.equal(fs.existsSync(lockDir), false)
    assert.equal(withStoreLock(dir, () => 'again', { waitMs: 0 }), 'again')
    const legacy = tempDir('lock-legacy-fail-closed')
    try {
      const old = `${storeFile(legacy)}.lock`
      fs.mkdirSync(old, { recursive: true })
      fs.writeFileSync(path.join(old, 'pid'), String(process.pid), 'utf8')
      assert.throws(() => withStoreLock(legacy, () => 'unsafe', { waitMs: 0 }), (error) => error.code === 'STORE_LOCK_MANUAL_CLEANUP')
      assert.equal(fs.existsSync(old), true)
    } finally { fs.rmSync(`${storeFile(legacy)}.lock`, { recursive: true, force: true }); fs.rmSync(legacy, { recursive: true, force: true }) }
  } finally { cleanup(dir) }
})

test('R5-K02 死亡 owner + 目录被占用 + waitMs=0：只尝试一次、明确人工清理、不执行函数', async () => {
  const dir = tempDir('lock-reclaim-limit-zero')
  let child = null
  try {
    const lockDir = writeStaleLock(dir)
    child = await holdDirAsCwd(lockDir)
    let calls = 0
    const measured = countLockRemovals(lockDir, () => withStoreLock(dir, () => { calls += 1; return 'never' }, { waitMs: 0 }))
    assert.ok(measured.error, '目录删不掉且 owner 死亡时必须抛错')
    assert.equal(measured.error.code, 'STORE_LOCK_MANUAL_CLEANUP')
    assert.match(String(measured.error.message), /清理旧锁目录失败/u)
    assert.equal(calls, 0)
    assert.equal(measured.calls, 1, '等待预算为零时只尝试一次，不重复 rm 硬抢')
    assert.equal(fs.existsSync(lockDir), true)
  } finally {
    await releaseDirHolder(child)
    fs.rmSync(`${storeFile(dir)}.lock`, { recursive: true, force: true })
    cleanup(dir)
  }
})

test('R5-K03 死亡 owner + 持续占用 + waitMs=150：在预算内重试但始终不进入、到期人工清理且不空转', async () => {
  const dir = tempDir('lock-reclaim-limit-wait')
  let child = null
  try {
    const lockDir = writeStaleLock(dir)
    child = await holdDirAsCwd(lockDir)
    let calls = 0
    const started = Date.now()
    const measured = countLockRemovals(lockDir, () => withStoreLock(dir, () => { calls += 1; return 'never' }, { waitMs: 150 }))
    const elapsed = Date.now() - started
    assert.ok(measured.error, '目录删不掉时必须在 waitMs 后抛锁忙')
    assert.equal(measured.error.code, 'STORE_LOCK_MANUAL_CLEANUP')
    assert.match(String(measured.error.message), /清理旧锁目录失败/u)
    assert.equal(calls, 0)
    assert.ok(measured.calls >= 1 && measured.calls <= 10, `有界重试（实际 ${measured.calls} 次）`)
    assert.ok(elapsed >= 140, `不得早于等待预算失败（实际 ${elapsed}ms）`)
    assert.ok(elapsed < 2500, `不得长时间空转（实际 ${elapsed}ms）`)
    assert.equal(fs.existsSync(lockDir), true)
  } finally {
    await releaseDirHolder(child)
    fs.rmSync(`${storeFile(dir)}.lock`, { recursive: true, force: true })
    cleanup(dir)
  }
})

test('R5-K04 活锁 + waitMs=30：不做任何回收尝试、锁原样、函数不执行', () => {
  const dir = tempDir('lock-live-no-reclaim')
  let lockDir = null
  try {
    lockDir = writeLiveLock(dir)
    const ownerBefore = fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8')
    let calls = 0
    const measured = countLockRemovals(lockDir, () => withStoreLock(dir, () => { calls += 1; return 'never' }, { waitMs: 30 }))
    assert.ok(measured.error, '活锁必须抛锁忙')
    assert.match(String(measured.error.message), /正被另一个进程写入/u)
    assert.equal(measured.calls, 0, '活 owner 的锁不得被当成残留回收')
    assert.equal(calls, 0)
    assert.equal(fs.existsSync(lockDir), true)
    assert.equal(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8'), ownerBefore, '活锁的 owner.json 不得被改写')
  } finally {
    if (lockDir !== null) fs.rmSync(lockDir, { recursive: true, force: true })
    cleanup(dir)
  }
})

test('R5-K05 活 pid + 很旧 createdAt：不得回收（waitMs=0 也必须报占用）', () => {
  const dir = tempDir('lock-heartbeat-stale')
  try {
    const lockDir = `${storeFile(dir)}.lock`
    fs.mkdirSync(lockDir, { recursive: true })
    fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: process.pid, token: 'c'.repeat(32), createdAt: Date.now() - 110000 }), 'utf8')
    const ownerBefore = fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8')
    let calls = 0
    assert.throws(() => withStoreLock(dir, () => { calls += 1; return 'reclaimed' }, { waitMs: 0 }), /正被另一个进程写入/u)
    assert.equal(calls, 0, '活 pid 的锁内函数不得被第二个持有者执行')
    assert.equal(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8'), ownerBefore, '失败等待不得改写原拥有者元数据')
  } finally { cleanup(dir) }
})

/* ════════════════════════════════════════════════════════════════════════
 * 五、storageBytes / storageUsage / storageFileCount 混合布局
 * ════════════════════════════════════════════════════════════════════════ */

function expectedStorage(dir) {
  const manifestFile = path.join(dir, 'manifest.json')
  const manifestExists = fs.existsSync(manifestFile)
  const families = familyFiles(dir)
  const buckets = subJsonlFiles(dir, 'buckets')
  const cold = subJsonlFiles(dir, 'cold')
  const legacyFile = path.join(dir, 'exp-lib.legacy.json')
  const legacyExists = fs.existsSync(legacyFile)
  const expLibExists = fs.existsSync(path.join(dir, 'exp-lib.json'))
  const sum = (list) => list.reduce((total, item) => total + item.size, 0)
  const manifestBytes = manifestExists ? fs.statSync(manifestFile).size : 0
  const familyBytes = sum(families)
  const bucketBytes = sum(buckets)
  const coldBytes = sum(cold)
  const legacyBytes = legacyExists ? fs.statSync(legacyFile).size : 0
  const fileCount = (manifestExists ? 1 : 0) + families.length + buckets.length + cold.length + (legacyExists ? 1 : 0)
  return {
    manifestBytes,
    familyBytes,
    familyCount: families.length,
    bucketBytes,
    bucketCount: buckets.length,
    coldBytes,
    coldCount: cold.length,
    legacyBytes,
    legacyExists,
    expLibExists,
    fileCount,
    bucketBytesTotal: familyBytes + bucketBytes,
    bucketCountTotal: families.length + buckets.length,
    totalBytes: manifestBytes + familyBytes + bucketBytes + coldBytes + legacyBytes,
    storageBytes: manifestBytes + familyBytes + bucketBytes + coldBytes,
    storageFileCount: (manifestExists ? 1 : 0) + families.length + buckets.length + cold.length + (legacyExists ? 1 : 0) + (expLibExists ? 1 : 0),
  }
}

function assertStorage(dir, label) {
  const expected = expectedStorage(dir)
  const usage = storageUsage(dir)
  const bytes = storageBytes(dir)
  const files = storageFileCount(dir)

  assert.equal(usage.manifestBytes, expected.manifestBytes, `${label}：manifestBytes 必须等于 manifest 实际大小`)
  assert.equal(usage.bucketBytes, expected.bucketBytesTotal, `${label}：bucketBytes = library/ 族文件 + 旧 buckets 残留`)
  assert.equal(usage.bucketFiles, expected.bucketCountTotal, `${label}：bucketFiles = 族文件数 + 旧 buckets 文件数`)
  assert.equal(usage.coldBytes, expected.coldBytes, `${label}：coldBytes 必须等于 cold/ 的 .jsonl 字节和`)
  assert.equal(usage.coldFiles, expected.coldCount, `${label}：coldFiles 必须等于 cold/ 的文件数`)
  assert.deepEqual(usage.legacy, { exists: expected.legacyExists, bytes: expected.legacyBytes }, `${label}：legacy 只登记 exp-lib.legacy.json`)
  assert.equal(usage.updatedAt, null, `${label}：updatedAt 恒为 null`)
  assert.equal(usage.fileCount, expected.fileCount, `${label}：usage.fileCount = manifest + 分片 + 冷档 + legacy（不含 exp-lib.json）`)
  assert.equal(usage.totalBytes, expected.totalBytes, `${label}：totalBytes = manifest + 热档 + 冷档 + legacy`)
  assert.equal(bytes, expected.storageBytes, `${label}：storageBytes = manifest + 热档 + 冷档（不含 legacy）`)
  assert.equal(files, expected.storageFileCount, `${label}：storageFileCount = usage.fileCount + exp-lib.json`)
  assert.equal(bytes, usage.totalBytes - expected.legacyBytes, `${label}：storageBytes = totalBytes - legacy.bytes`)
  assert.equal(files, usage.fileCount + (expected.expLibExists ? 1 : 0), `${label}：两套文件数只差未迁移的 exp-lib.json`)
  return { usage, bytes, files, expected }
}

test('R5-T01 混合布局三函数逐项自洽：created 空目录/旧 buckets/cold/legacy/单文件/杂项/.tmp 各有口径', () => {
  const dir = tempDir('storage-mixed-exact')
  try {
    writeStore(dir, makeStore(
      [
        { id: 'a1', typeId: 'ty_a', family: '推送', intent: 'x' },
        { id: 'b1', typeId: 'ty_b', family: '编写', intent: 'y' },
      ],
      [{ id: 'ty_a', name: '甲' }, { id: 'ty_b', name: '乙' }],
    ), { layout: FAMILY_LAYOUT })

    // 族文件分片 .N 也计入；未登记进 manifest 的族文件按磁盘残留计入 usage。
    const typeA = typeDirOf(dir, 'ty_a')
    fs.writeFileSync(path.join(typeA, '推送~deadbeef.1.jsonl'), '{"id":"a2","typeId":"ty_a","family":"推送"}\n', 'utf8')
    fs.writeFileSync(path.join(typeA, 'notes.txt'), '不计入\n', 'utf8')
    fs.writeFileSync(path.join(typeA, 'stale.tmp'), '不计入\n', 'utf8')

    // created 空分类：目录 + _type/_index，但没有 .jsonl，不计入三函数。
    markFamilyTypeCreated(dir, 'ty_empty', '空分类')

    // 旧布局残留 buckets + 冷档 + 迁移遗留单文件 + legacy。
    fs.mkdirSync(path.join(dir, 'buckets'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'buckets', 'ty_old.0.jsonl'), '{"id":"old1","typeId":"ty_old"}\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'buckets', 'notes.txt'), '不计入\n', 'utf8')
    fs.mkdirSync(path.join(dir, 'cold'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'cold', '2025.jsonl'), '{"id":"c1"}\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'cold', 'notes.txt'), '不计入\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'exp-lib.legacy.json'), '{"legacy":true}\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'exp-lib.json'), '{"unmigrated":true}\n', 'utf8')

    const measured = assertStorage(dir, '混合布局')
    assert.equal(measured.expected.familyCount, 3, '前置：family 文件应为 3 个（含 .1 分片）')
    assert.equal(measured.expected.bucketCount, 1, '前置：旧 buckets 残留 1 个')
    assert.equal(measured.expected.coldCount, 1)
    assert.equal(measured.usage.bucketFiles, 4, 'bucketFiles 只算 .jsonl（族 3 + 旧桶 1）')
    assert.equal(
      measured.usage.bucketBytes,
      measured.expected.familyBytes + measured.expected.bucketBytes,
      'bucketBytes 必须同时算上未登记进 manifest 的旧 buckets 残留',
    )
    assert.equal(measured.expected.storageFileCount, measured.expected.fileCount + 1, 'storageFileCount 比 usage.fileCount 多一个 exp-lib.json')
    assert.equal(measured.files, 8, '文件数 = manifest 1 + 族 3 + 旧桶 1 + 冷档 1 + legacy 1 + exp-lib 1')
  } finally {
    cleanup(dir)
  }
})

test('R5-T02 删 manifest/冷档与重建前后的账目变化：三函数始终按磁盘，重建后与 manifest 对账', () => {
  const dir = tempDir('storage-rebuild-ledger')
  try {
    writeFamilyShards(dir, makeStore(
      [{ id: 'a1', typeId: 'ty_a', family: '推送' }],
      [{ id: 'ty_a', name: '甲' }],
    ))
    // 未登记族文件：storage 按磁盘算；readStore 会因 mismatch 重建并把它登记进来。
    fs.writeFileSync(path.join(typeDirOf(dir, 'ty_a'), '额外~deadbeef.jsonl'), '{"id":"x1","typeId":"ty_a","family":"额外"}\n', 'utf8')
    fs.mkdirSync(path.join(dir, 'cold'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'cold', '2025.jsonl'), '{"id":"c1"}\n', 'utf8')

    fs.rmSync(path.join(dir, 'manifest.json'))
    const before = assertStorage(dir, '丢 manifest 后')
    assert.equal(before.usage.manifestBytes, 0, 'manifest 缺失时 manifestBytes 必须为 0')
    assert.equal(before.usage.fileCount, before.expected.familyCount + 1, 'manifest 缺失时 fileCount = 族文件 + 冷档')
    assert.equal(before.bytes, before.expected.familyBytes + before.expected.coldBytes, 'storageBytes 按磁盘算：族文件 + 冷档')

    // 删掉冷档：三函数必须立即按磁盘缩账，不依赖 manifest。
    fs.rmSync(path.join(dir, 'cold', '2025.jsonl'))
    const shrunk = assertStorage(dir, '删冷档后')
    assert.equal(shrunk.usage.coldBytes, 0)
    assert.equal(shrunk.usage.coldFiles, 0)
    assert.equal(shrunk.bytes, before.bytes - before.usage.coldBytes)

    const rebuilt = readStore(dir)
    assert.deepEqual(rebuilt.experiences.map((row) => row.id).sort(), ['a1', 'x1'], '重建必须把未登记族文件纳入事实源')
    const manifest = readManifestFile(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    const after = assertStorage(dir, '重建后')
    assert.ok(after.usage.manifestBytes > 0, '重建后 manifest 必须计入')
    assert.equal(after.files, after.usage.fileCount, '无 exp-lib.json 时 storageFileCount 必须等于 usage.fileCount')
    assert.equal(
      manifest.buckets.reduce((sum, bucket) => sum + Number(bucket.bytes || 0), 0),
      after.expected.familyBytes,
      'manifest.buckets[].bytes 之和必须等于 library/ 族文件实际字节和',
    )
    for (const bucket of manifest.buckets) {
      assert.equal(bucket.file.startsWith(`${LIBRARY_DIR}/`), true, `混合残留下 manifest 只登记 library/：${bucket.file}`)
    }
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 六、迁移工具 DRY 边界
 * ════════════════════════════════════════════════════════════════════════ */

function runMigrate(dir, extra = []) {
  try {
    const stdout = execFileSync(process.execPath, [MIGRATE_TOOL, '--data-dir', dir, ...extra], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, stdout: String(stdout), stderr: '' }
  } catch (error) {
    return {
      status: error.status === undefined || error.status === null ? 1 : error.status,
      stdout: String(error.stdout || ''),
      stderr: String(error.stderr || ''),
    }
  }
}

function snapshotTree(dir) {
  const out = {}
  const walk = (current, rel) => {
    let names = []
    try {
      names = fs.readdirSync(current).sort()
    } catch {
      return
    }
    for (const name of names) {
      const full = path.join(current, name)
      const key = rel === '' ? name : `${rel}/${name}`
      const stat = fs.statSync(full)
      if (stat.isDirectory()) {
        out[`${key}/`] = 'dir'
        walk(full, key)
      } else {
        const hash = createHash('sha1').update(fs.readFileSync(full)).digest('hex').slice(0, 16)
        out[key] = `${stat.size}:${stat.mtimeMs}:${hash}`
      }
    }
  }
  walk(dir, '')
  return out
}

function snapshotDiff(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...keys].filter((key) => before[key] !== after[key]).sort()
}

function assertNoWrites(label, before, after, detail = '') {
  const changed = snapshotDiff(before, after)
  assert.deepEqual(
    changed,
    [],
    `${label}：--dry-run 必须零写盘，实际变化=${JSON.stringify(changed.slice(0, 8))}${detail === '' ? '' : `（${detail}）`}`,
  )
}

test('R5-M01 健康旧布局 --dry-run：退出 0、输出预演提示、全树快照一个字节都不变', () => {
  const dir = tempDir('migrate-dry-healthy')
  try {
    writeStore(dir, makeStore([{ id: 'a1', typeId: 'ty_a', intent: 'x' }], [{ id: 'ty_a', name: '甲' }]))
    const before = snapshotTree(dir)
    const result = runMigrate(dir, ['--dry-run'])
    assert.equal(result.status, 0, `dry-run 应退出 0：${result.stderr}`)
    assert.ok(result.stdout.includes('dry-run'), `dry-run 应输出预演提示：${result.stdout}`)
    assertNoWrites('健康旧布局', before, snapshotTree(dir))
    assert.equal(fs.existsSync(path.join(dir, LIBRARY_DIR)), false, 'dry-run 不得创建 library/')
  } finally {
    cleanup(dir)
  }
})

test('R5-M02 [缺陷] 坏/空 manifest 下 --dry-run 不得写盘（旧布局与分族库）', () => {
  const base = tempDir('migrate-dry-broken')
  try {
    const problems = []
    const variants = []

    // 变体 1：旧布局 + manifest 是坏 JSON。
    const badLegacy = path.join(base, 'bad-legacy')
    fs.mkdirSync(badLegacy)
    writeStore(badLegacy, makeStore([{ id: 'a1', typeId: 'ty_a' }], [{ id: 'ty_a', name: '甲' }]))
    fs.writeFileSync(path.join(badLegacy, 'manifest.json'), '{bad\n', 'utf8')
    variants.push(['旧布局+坏 manifest', badLegacy])

    // 变体 2：旧布局 + manifest 是 0 字节。
    const emptyLegacy = path.join(base, 'empty-legacy')
    fs.mkdirSync(emptyLegacy)
    writeStore(emptyLegacy, makeStore([{ id: 'a1', typeId: 'ty_a' }], [{ id: 'ty_a', name: '甲' }]))
    fs.writeFileSync(path.join(emptyLegacy, 'manifest.json'), '', 'utf8')
    variants.push(['旧布局+空 manifest', emptyLegacy])

    // 变体 3：分族库 + manifest 是坏 JSON（0.27.0 主路径）。
    const badFamily = path.join(base, 'bad-family')
    fs.mkdirSync(badFamily)
    writeStore(badFamily, makeStore([{ id: 'a1', typeId: 'ty_a', family: 'f' }], [{ id: 'ty_a', name: '甲' }]), { layout: FAMILY_LAYOUT })
    fs.writeFileSync(path.join(badFamily, 'manifest.json'), '{bad\n', 'utf8')
    variants.push(['分族库+坏 manifest', badFamily])

    for (const [label, dir] of variants) {
      const before = snapshotTree(dir)
      const result = runMigrate(dir, ['--dry-run'])
      const changed = snapshotDiff(before, snapshotTree(dir))
      if (changed.length > 0) {
        problems.push(
          `${label}：--dry-run 仍写盘 ${changed.length} 个路径=${JSON.stringify(changed.slice(0, 8))}；`
          + `工具退出码=${result.status}，输出=${result.stdout.trim().split('\n').slice(-1)[0]}`,
        )
      }
    }
    assert.deepEqual(
      problems,
      [],
      `${problems.join('\n')}\n根因：工具第 35-36 行先 readStore（坏/空 manifest 会触发 readManifest 自愈重建并写盘），之后才判 --dry-run。`,
    )
  } finally {
    cleanup(base)
  }
})

test('R5-M03 缺 manifest：退出 2、零写盘（空目录 / 不存在目录 / 分族库删 manifest）', () => {
  const base = tempDir('migrate-dry-missing')
  try {
    const empty = path.join(base, 'empty')
    fs.mkdirSync(empty)
    const emptyBefore = snapshotTree(empty)
    const r1 = runMigrate(empty, ['--dry-run'])
    assert.equal(r1.status, 2, `缺 manifest 应退出 2（实际 ${r1.status}）`)
    assert.ok(`${r1.stdout}${r1.stderr}`.includes('manifest.json'), '报错必须点名 manifest.json')
    assertNoWrites('空目录缺 manifest', emptyBefore, snapshotTree(empty))

    const absent = path.join(base, 'absent')
    const r2 = runMigrate(absent, ['--dry-run'])
    assert.equal(r2.status, 2, `不存在目录应退出 2（实际 ${r2.status}）`)
    assert.equal(fs.existsSync(absent), false, '失败时不得创建目录')

    const family = path.join(base, 'family')
    fs.mkdirSync(family)
    writeStore(family, makeStore([{ id: 'a1', typeId: 'ty_a', family: 'f' }], [{ id: 'ty_a', name: '甲' }]), { layout: FAMILY_LAYOUT })
    fs.rmSync(path.join(family, 'manifest.json'))
    const familyBefore = snapshotTree(family)
    const r3 = runMigrate(family, ['--dry-run'])
    assert.equal(r3.status, 2, `分族库缺 manifest 应退出 2（实际 ${r3.status}）`)
    assertNoWrites('分族库缺 manifest', familyBefore, snapshotTree(family))
  } finally {
    cleanup(base)
  }
})

test('R5-M04 空库 manifest --dry-run 零写；真迁移生成空分族库（layout/schema/created 空分类都在），可重复', () => {
  const dir = tempDir('migrate-empty-store')
  try {
    writeStore(dir, makeStore([], [{ id: 'ty_a', name: '甲' }]))
    const before = snapshotTree(dir)
    const dry = runMigrate(dir, ['--dry-run'])
    assert.equal(dry.status, 0, `dry-run 应退出 0：${dry.stderr}`)
    assertNoWrites('空库 dry-run', before, snapshotTree(dir))
    assert.equal(fs.existsSync(path.join(dir, LIBRARY_DIR)), false, 'dry-run 不得建 library/')

    const real = runMigrate(dir)
    assert.equal(real.status, 0, `真迁移应退出 0：${real.stderr}`)
    assert.ok(real.stdout.includes('一致性校验通过'), `真迁移应通过一致性校验：${real.stdout}`)
    const manifest = readManifestFile(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    assert.deepEqual(manifest.buckets, [], '空库迁移不得造出族文件')
    assert.deepEqual(libraryDirNames(dir), ['ty_a'], '声明的空分类应保留档案柜目录')
    assert.equal(readJson(path.join(typeDirOf(dir, 'ty_a'), '_index.json')).created, true)
    assert.deepEqual(readStore(dir).experiences, [])
    assert.deepEqual(readStore(dir).types.map((type) => type.id).sort(), ['ty_a', 'ty_other'])

    const afterReal = snapshotTree(dir)
    const again = runMigrate(dir, ['--dry-run'])
    assert.equal(again.status, 0)
    assertNoWrites('迁移后再次 dry-run', afterReal, snapshotTree(dir))
  } finally {
    cleanup(dir)
  }
})

test('R5-M05 坏 manifest + 非 dry-run：迁移仍能完成、数据不丢、落到 family/schema3', () => {
  const dir = tempDir('migrate-real-broken')
  try {
    writeStore(dir, makeStore(
      [
        { id: 'a1', typeId: 'ty_a', intent: 'x' },
        { id: 'a2', typeId: 'ty_a', family: 'f', intent: 'y' },
      ],
      [{ id: 'ty_a', name: '甲' }],
    ))
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{bad\n', 'utf8')
    const result = runMigrate(dir)
    assert.equal(result.status, 0, `坏 manifest 的真迁移应能完成：stderr=${result.stderr}`)
    assert.ok(result.stdout.includes('一致性校验通过'), `一致性校验不得报差异：${result.stdout}`)
    const manifest = readManifestFile(dir)
    assert.equal(manifest.layout, FAMILY_LAYOUT)
    assert.equal(manifest.schema, FAMILY_SCHEMA)
    const store = readStore(dir)
    assert.deepEqual(store.experiences.map((row) => row.id).sort(), ['a1', 'a2'], '迁移不得丢行')
    assert.deepEqual(store.types.map((type) => type.id).sort(), ['ty_a', 'ty_other'])
    assert.ok(familyFiles(dir).length > 0, '迁移后必须有 library/ 族文件')
  } finally {
    cleanup(dir)
  }
})
