/**
 * 0.27.0 P0 R6 白盒（新角度：哈希/字节核对边界、族名解析、文件名码点截断、
 * `_index.created` 稳定性、锁回收 3 次上限的确定性）。
 *
 * 被测：0.27.0 P0 分族存储（HEAD d2e11b7；R1~R5 已修 36 缺陷，P0 372 项通过 / 2 项已知限制 skip）
 * 的 `kernel/shard-store.js` + `kernel/store.js`。
 *
 * 与 R1~R5 换观测点，本轮只看：
 *  - 哈希/字节：manifest 有效/缺失两条路径下，「同 count 同字节篡改」「同 count 变字节篡改」
 *    「换序不改内容」「纯空白/CRLF 重排」「BOM（行首/行中/字符串内）」各自由谁核对；
 *    `_index.hash` / `_index.bytes` / manifest.bytes / manifest.hash 四个声明的核对边界；
 *  - familyNameFromFile：`~`（首位/多位/尾随）、`.N`（.0/.007/超大 N/大小写后缀）、
 *    多点族名、`.jsonl` 尾巴的解析表与 familyRelPath 往返；
 *  - safeFamilyFileName（经 familyRelPath 观测）：C0 控制字符、DEL/C1、零宽字符、NBSP、
 *    组合字符、ZWJ 序列在「码点截断 40」下的行为与落盘唯一性；
 *  - `_index.created`：多次全量写/局部写/其他分类写/重建后的字节稳定性，以及局部写给
 *    「未触及但缺索引/缺 _type 的非空分类」补 created 空索引的错误口径；
 *  - 锁：不可验证旧目录 fail closed；死亡 owner 清理失败时每次仅尝试一次并人工清理报错；
 *    下一次恢复后成功；锁路径被普通文件占用时零回收。
 *
 * 带「[缺陷]」的用例是**回归钉死**：在 HEAD d2e11b7 上会失败（详见失败消息与 _tmp 日志），
 * 修复后应转绿；其余用例是既有契约/边界，失败即为回归。
 *
 * 纪律：不 commit、不改版本号、不改 kernel/ui/client 源码、不碰真实经验库
 * （C:\Users\yh\WorkDeepSeek\.exp）；所有数据目录都在 os.tmpdir()，用例结束删除。
 *
 * Run: node --test kernel/tests/iter-0270-r6-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readStore, storeFile, withStoreLock, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  LIBRARY_DIR,
  bucketTextOf,
  familyNameFromFile,
  familyRelPath,
  markFamilyTypeCreated,
  readManifestFile,
  writeTypeShards,
} from '../shard-store.js'

const TYPES_A = [{ id: 'ty_a', name: '甲' }]
const TYPES_AB = [...TYPES_A, { id: 'ty_b', name: '乙' }]

/* ── 夹具 ────────────────────────────────────────────────────────────── */

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r6-${label}-`))
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function makeStore(rows, types = TYPES_A) {
  return { version: 1, types, experiences: rows }
}

function row(id, family, extra = {}, typeId = 'ty_a') {
  return { id, typeId, typeName: typeId === 'ty_b' ? '乙' : '甲', family, intent: `i-${id}`, action: 'a', ...extra }
}

function typeDirOf(dir, typeId = 'ty_a') {
  return path.join(dir, LIBRARY_DIR, typeId)
}

function libraryDir(dir) {
  return path.join(dir, LIBRARY_DIR)
}

/** 分类目录下的族文件（只认小写 .jsonl；测试大小写后缀时另用 walkFiles）。 */
function familyFilesOf(dir, typeId = 'ty_a') {
  const typeDir = typeDirOf(dir, typeId)
  let names = []
  try {
    names = fs.readdirSync(typeDir)
  } catch {
    return []
  }
  return names.filter((name) => name.endsWith('.jsonl')).sort().map((name) => path.join(typeDir, name))
}

function singleFamilyFile(dir, typeId = 'ty_a') {
  const files = familyFilesOf(dir, typeId)
  assert.equal(files.length, 1, `前置：分类 ${typeId} 应恰有 1 个族文件，实际 ${files.length}`)
  return files[0]
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

function rowsOfFile(file) {
  return linesOf(file).map((line) => JSON.parse(line))
}

/** 递归列出 dir 下所有文件（含大写扩展名），返回相对路径。 */
function walkFiles(dir, base = dir) {
  const out = []
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full, base))
    else out.push(path.relative(base, full))
  }
  return out.sort()
}

/** 数据文件快照（rel → mtimeNs:size:base64），忽略锁目录与 .tmp；用于「零写」断言。 */
function snapshotDataFiles(dir) {
  const out = new Map()
  for (const rel of walkFiles(dir)) {
    const full = path.join(dir, rel)
    const name = path.basename(rel)
    if (rel.split(path.sep).some((segment) => segment.endsWith('.lock'))) continue
    if (name.endsWith('.tmp')) continue
    const stat = fs.statSync(full, { bigint: true })
    out.set(rel, `${stat.mtimeNs}:${stat.size}:${fs.readFileSync(full).toString('base64')}`)
  }
  return out
}

function assertSnapshotEqual(before, after, label, problems) {
  const beforeKeys = [...before.keys()].sort()
  const afterKeys = [...after.keys()].sort()
  if (JSON.stringify(beforeKeys) !== JSON.stringify(afterKeys)) {
    problems.push(`${label}：文件集合变化 ${JSON.stringify(beforeKeys)} → ${JSON.stringify(afterKeys)}`)
    return
  }
  for (const key of beforeKeys) {
    if (before.get(key) !== after.get(key)) problems.push(`${label}：${key} 被改写（mtime/内容变化）`)
  }
}

function assertNoResidue(dir, label, problems) {
  for (const rel of walkFiles(dir)) {
    const name = path.basename(rel)
    if (name.endsWith('.lock') || name.endsWith('.tmp')) problems.push(`${label}：残留锁/临时文件 ${rel}`)
  }
}

function tryReadStore(dir) {
  try {
    const store = readStore(dir)
    return { error: null, store, rows: store.experiences, ids: store.experiences.map((item) => item.id) }
  } catch (error) {
    return { error, store: null, rows: [], ids: [] }
  }
}

/** 文件系统是否大小写不敏感（Windows 为 true）。 */
const CASE_INSENSITIVE_FS = (() => {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-0270-r6-case-probe-'))
  try {
    fs.writeFileSync(path.join(probe, 'probe.jsonl'), 'x')
    return fs.existsSync(path.join(probe, 'PROBE.JSONL'))
  } finally {
    cleanup(probe)
  }
})()

/* ── 锁夹具（占用目录 / 只读模拟） ───────────────────────────────────── */

function writeStaleLock(dir, ageMs = 4000) {
  const lockDir = `${storeFile(dir)}.lock`
  fs.mkdirSync(lockDir, { recursive: true })
  const old = new Date(Date.now() - ageMs)
  fs.utimesSync(lockDir, old, old)
  return lockDir
}

/** 子进程把锁目录当 cwd，Windows 上该目录 rmSync 会 EPERM（真实「占用目录」）。 */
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

/* ════════════════════════════════════════════════════════════════════════
 * 一、哈希 / 字节核对边界
 * ════════════════════════════════════════════════════════════════════════ */

test('R6-H01 [缺陷] manifest 有效 + 同 count 同字节篡改：读路径不核对 _index.hash，静默返回篡改内容', () => {
  const dir = tempDir('hash-same-byte')
  try {
    writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const file = singleFamilyFile(dir)
    const indexFile = path.join(typeDirOf(dir), '_index.json')
    const indexBefore = readJson(indexFile)
    const manifestFile = path.join(dir, 'manifest.json')
    const manifestBefore = fs.readFileSync(manifestFile, 'utf8')
    const original = fs.readFileSync(file, 'utf8')
    const lines = original.trimEnd().split('\n')
    const tamperedRow = JSON.parse(lines[0])
    tamperedRow.intent = 'I-a1' // 与 i-a1 同字节数
    const tamperedLine = JSON.stringify(tamperedRow)
    assert.equal(
      Buffer.byteLength(tamperedLine, 'utf8'),
      Buffer.byteLength(lines[0], 'utf8'),
      '前置：篡改前后该行字节数必须相同',
    )
    fs.writeFileSync(file, `${[tamperedLine, ...lines.slice(1)].join('\n')}\n`, 'utf8')

    const read = tryReadStore(dir)
    const declared = indexBefore.families.find((entry) => entry.file.endsWith(path.basename(file)))
    assert.ok(declared !== undefined, '前置：_index 必须登记该族文件')
    const problems = []
    if (read.error === null) {
      const intents = read.rows.map((item) => item.intent)
      if (intents.includes('I-a1')) {
        problems.push(
          '同 count 同字节内容篡改后 readStore 未拒绝，返回 '
          + `${JSON.stringify(intents)}；_index 仍声明旧 hash=${String(declared.hash).slice(0, 8)}…/count=${declared.count}/bytes=${declared.bytes}，`
          + '文件字节数与旧声明一致，但内容已变；正常读路径完全不核对 _index.hash，也不比对内容。',
        )
      }
    } else if (!/hash|哈希|不一致|损坏/u.test(String(read.error.message))) {
      problems.push(`拒绝了，但报错未指出内容/哈希不符：${read.error.message}`)
    }
    if (fs.readFileSync(manifestFile, 'utf8') !== manifestBefore) {
      problems.push('同字节篡改本不该触发自愈，但读路径改写了 manifest')
    }
    assert.deepEqual(problems, [])
  } finally {
    cleanup(dir)
  }
})

test('R6-H02 [缺陷] manifest 有效 + 同 count 变字节篡改：自愈只核 count，把篡改写回 _index/manifest', () => {
  const dir = tempDir('hash-longer')
  try {
    writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const file = singleFamilyFile(dir)
    const indexFile = path.join(typeDirOf(dir), '_index.json')
    const manifestFile = path.join(dir, 'manifest.json')
    const indexBefore = readJson(indexFile)
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
    const tamperedRow = JSON.parse(lines[0])
    tamperedRow.intent = 'TAMPERED-CONTENT' // 比 i-a1 长，必触发 manifest.bytes 不一致
    fs.writeFileSync(file, `${[JSON.stringify(tamperedRow), ...lines.slice(1)].join('\n')}\n`, 'utf8')

    const read = tryReadStore(dir)
    const indexAfter = readJson(indexFile)
    const manifestAfter = readJson(manifestFile)
    const declaredBefore = indexBefore.families.find((entry) => entry.file.endsWith(path.basename(file)))
    const declaredAfter = indexAfter.families.find((entry) => entry.file.endsWith(path.basename(file)))
    const problems = []
    if (read.error === null) {
      const intents = read.rows.map((item) => item.intent)
      if (intents.includes('TAMPERED-CONTENT')) {
        problems.push(
          '同 count 变字节内容篡改后 readStore 未拒绝，返回 '
          + `${JSON.stringify(intents)}；自愈重建只核对 count（仍为 2），`
          + `把 _index.hash 从旧 ${String(declaredBefore && declaredBefore.hash).slice(0, 8)}… 改成新 ${String(declaredAfter && declaredAfter.hash).slice(0, 8)}…，`
          + `manifest.buckets[0].hash 同步被改写。§14.6 要求 _index 的 count/hash 与文件不符时拒绝，不能把篡改写成新声明。`,
        )
      }
    } else if (!/hash|哈希|不一致|损坏/u.test(String(read.error.message))) {
      problems.push(`拒绝了，但报错未指出内容/哈希不符：${read.error.message}`)
    }
    if (read.error === null && declaredAfter !== undefined && declaredBefore !== undefined
      && declaredAfter.hash === declaredBefore.hash && read.ids.includes('a1')) {
      problems.push('读返回了旧行，但 _index.hash 没变，检查夹具是否真的篡改成功')
    }
    if (read.error === null && manifestAfter.buckets.length !== 1) {
      problems.push(`重建后 manifest 应保留 1 个桶，实际 ${manifestAfter.buckets.length}`)
    }
    assert.deepEqual(problems, [])
  } finally {
    cleanup(dir)
  }
})

test('R6-H03 manifest.bytes 是自愈指纹：改坏 bytes 触发重建并修正，行内容不丢', () => {
  const dir = tempDir('manifest-bytes')
  try {
    writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const manifestFile = path.join(dir, 'manifest.json')
    const manifest = readJson(manifestFile)
    manifest.buckets[0].bytes += 1
    fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const read = tryReadStore(dir)
    assert.equal(read.error, null, `改坏 manifest.bytes 应能自愈读回：${read.error && read.error.message}`)
    assert.deepEqual(read.ids.slice().sort(), ['a1', 'a2'])
    const fixed = readJson(manifestFile)
    const index = readJson(path.join(typeDirOf(dir), '_index.json'))
    assert.equal(Number(fixed.buckets[0].bytes), Number(index.families[0].bytes), '重建后 manifest.bytes 必须与 _index 对齐')
    assert.equal(Number(fixed.buckets[0].bytes), fs.statSync(singleFamilyFile(dir)).size, '重建后 manifest.bytes 必须等于族文件实际字节')
    assert.equal(fixed.layout, FAMILY_LAYOUT)
  } finally {
    cleanup(dir)
  }
})

test('R6-H04 _index 核对边界：bytes 单字段不参与核对会被刷新，hash 是硬核对项（manifest 缺失时）', () => {
  const dir = tempDir('index-authority')
  try {
    writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const indexFile = path.join(typeDirOf(dir), '_index.json')
    const manifestFile = path.join(dir, 'manifest.json')
    const file = singleFamilyFile(dir)

    // bytes 单字段改坏：count/hash 仍与内容一致 → 允许重建，bytes 被刷新
    fs.rmSync(manifestFile)
    const bytesIndex = readJson(indexFile)
    bytesIndex.families[0].bytes += 99
    fs.writeFileSync(indexFile, `${JSON.stringify(bytesIndex, null, 2)}\n`, 'utf8')
    const bytesRead = tryReadStore(dir)
    assert.equal(bytesRead.error, null, `_index.bytes 单字段改坏不应阻断重建：${bytesRead.error && bytesRead.error.message}`)
    assert.deepEqual(bytesRead.ids.slice().sort(), ['a1', 'a2'])
    const bytesFixed = readJson(indexFile)
    assert.equal(Number(bytesFixed.families[0].bytes), fs.statSync(file).size, '_index.bytes 应在重建时按实际文件刷新')

    // hash 改坏：即使 count/bytes 一致也必须拒绝，且零写盘
    fs.rmSync(manifestFile, { force: true })
    const hashIndex = readJson(indexFile)
    hashIndex.families[0].hash = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
    fs.writeFileSync(indexFile, `${JSON.stringify(hashIndex, null, 2)}\n`, 'utf8')
    const familyBefore = fs.readFileSync(file)
    const beforeHashRead = snapshotDataFiles(dir)
    const hashRead = tryReadStore(dir)
    const problems = []
    if (hashRead.error === null) {
      problems.push(`_index.hash 与文件不符时 readStore 未拒绝，返回 ${JSON.stringify(hashRead.ids)}`)
    } else {
      const message = String(hashRead.error.message)
      if (!message.includes(path.basename(file))) problems.push(`hash 不符的报错未带文件名：${message}`)
      if (!/hash|哈希|不一致|损坏/u.test(message)) problems.push(`hash 不符的报错未指出原因：${message}`)
    }
    if (fs.existsSync(manifestFile)) problems.push('hash 不符拒绝时不得写 manifest')
    if (!fs.readFileSync(file).equals(familyBefore)) problems.push('hash 不符拒绝时族文件被改写')
    assertSnapshotEqual(beforeHashRead, snapshotDataFiles(dir), 'hash 拒绝后', problems)
    assert.deepEqual(problems, [])
  } finally {
    cleanup(dir)
  }
})

test('R6-H05 [缺陷] 族文件扩展名大小写变化：scanFamilyShards 只认小写，Windows 上 readStore 静默读成空库', () => {
  const dir = tempDir('case-suffix')
  try {
    writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const file = singleFamilyFile(dir)
    const upper = file.replace(/\.jsonl$/u, '.JSONL')
    fs.renameSync(file, upper)
    assert.ok(fs.existsSync(upper), '前置：大写后缀文件必须在')
    const rowsOnDisk = linesOf(upper)
    assert.equal(rowsOnDisk.length, 2, '前置：大写后缀文件里仍有 2 行')

    const read = tryReadStore(dir)
    const manifestFile = path.join(dir, 'manifest.json')
    const manifestBuckets = fs.existsSync(manifestFile) ? readJson(manifestFile).buckets.length : null
    const problems = []
    if (CASE_INSENSITIVE_FS) {
      if (read.error === null && read.ids.length === 0) {
        problems.push(
          'Windows（大小写不敏感文件系统）上只把族文件扩展名从 .jsonl 改成 .JSONL，'
          + `readStore 返回 0 行；磁盘上该文件仍有 ${rowsOnDisk.length} 行，`
          + `_index 仍声明 count=2，manifest.buckets 被改写成 ${manifestBuckets} 个。`
          + 'scanFamilyShards 用 name.endsWith(\'.jsonl\') 区分大小写，但 existsSync 不区分，导致重建把「文件存在」当「0 行」读空。',
        )
      } else if (read.error !== null) {
        if (!/丢失|找不到|不存在|不完整|损坏|count/u.test(String(read.error.message))) {
          problems.push(`报错了但没指出文件/声明问题：${read.error.message}`)
        }
      }
    } else if (read.error === null) {
      problems.push(`大小写敏感文件系统上重命名后应报文件丢失，实际返回 ${JSON.stringify(read.ids)}`)
    }
    if (!fs.existsSync(upper)) problems.push('读路径删除了大写后缀的族文件')
    assert.deepEqual(problems, [])
  } finally {
    cleanup(dir)
  }
})

test('R6-H06 [缺陷] 分类目录仅大小写改名：readStore 抛「分片丢失」前先把族文件删了（数据丢失）', () => {
  const dir = tempDir('case-type-dir')
  try {
    writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const oldDir = typeDirOf(dir)
    const newDir = path.join(libraryDir(dir), 'TY_A')
    fs.renameSync(oldDir, newDir)
    const familyFileAfterRename = fs.readdirSync(newDir).find((name) => name.endsWith('.jsonl'))
    assert.ok(familyFileAfterRename !== undefined, '前置：改名后目录里应有族文件')
    const familyFile = path.join(newDir, familyFileAfterRename)

    const read = tryReadStore(dir)
    const problems = []
    if (!fs.existsSync(familyFile)) {
      problems.push(
        '分类目录仅大小写改名（library/ty_a → library/TY_A）后 readStore 抛错，'
        + `但族文件 ${path.basename(familyFile)} 已被读路径删除；报错=${read.error === null ? '<无>' : read.error.message}。`
        + '读失败不能销毁事实源；根因是清扫按字符串比较目录名（TY_A ≠ ty_a），把刚扫描到的目录当幽灵目录 rmSync 掉。',
      )
    }
    if (read.error === null && read.ids.length !== 2) {
      problems.push(`readStore 未报错但只返回 ${read.ids.length} 行（应为 2）`)
    }
    assert.deepEqual(problems, [])
  } finally {
    cleanup(dir)
  }
})

test('R6-H07 [缺陷] _index.hash 缺失时同 count 篡改：bytes 不兜底，重建把篡改写回新声明', () => {
  const dir = tempDir('index-no-hash')
  try {
    writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const file = singleFamilyFile(dir)
    const indexFile = path.join(typeDirOf(dir), '_index.json')
    fs.rmSync(path.join(dir, 'manifest.json'))
    const index = readJson(indexFile)
    const declaredBytes = Number(index.families[0].bytes)
    delete index.families[0].hash // 索引被外部改坏：只剩 count/bytes 可核对
    fs.writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
    const tamperedRow = JSON.parse(lines[0])
    tamperedRow.intent = 'TAMPERED-NO-HASH'
    fs.writeFileSync(file, `${[JSON.stringify(tamperedRow), ...lines.slice(1)].join('\n')}\n`, 'utf8')
    const actualBytes = Buffer.byteLength(fs.readFileSync(file, 'utf8'), 'utf8')
    assert.notEqual(actualBytes, declaredBytes, '前置：篡改后 bytes 必须与 _index 声明不同')

    const read = tryReadStore(dir)
    const indexAfter = readJson(indexFile)
    const problems = []
    if (read.error === null) {
      const intents = read.rows.map((item) => item.intent)
      if (intents.includes('TAMPERED-NO-HASH')) {
        problems.push(
          '_index.hash 被外部删除后，同 count 内容篡改（bytes '
          + `${declaredBytes} → ${actualBytes}）未被拒绝，readStore 返回 ${JSON.stringify(intents)}；`
          + `重建还写回了新 hash=${String(indexAfter.families[0].hash).slice(0, 8)}…。`
          + 'hash 缺失时应拒绝不可核对的声明，或用 _index.bytes 做兜底核对，不能把篡改当成新事实。',
        )
      }
    } else if (!/hash|哈希|bytes|声明|不一致|损坏/u.test(String(read.error.message))) {
      problems.push(`拒绝了，但报错未指出声明不可核对：${read.error.message}`)
    }
    assert.deepEqual(problems, [])
  } finally {
    cleanup(dir)
  }
})

test('R6-B01 CRLF 重写：内容哈希按解析后的行归一，manifest 不误触发；丢 manifest 后重建归一成 LF', () => {
  const dir = tempDir('crlf')
  try {
    writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const file = singleFamilyFile(dir)
    const indexFile = path.join(typeDirOf(dir), '_index.json')
    const manifestFile = path.join(dir, 'manifest.json')
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = raw.trimEnd().split('\n').map((line) => JSON.parse(line))
    const normalizedBytes = Buffer.byteLength(bucketTextOf(parsed), 'utf8')
    const indexBefore = readJson(indexFile)
    assert.equal(Number(indexBefore.families[0].bytes), normalizedBytes, '前置：_index.bytes 存的是归一化文本字节')
    const crlf = raw.replace(/\n/gu, '\r\n')
    fs.writeFileSync(file, crlf, 'utf8')
    const rawSize = fs.statSync(file).size
    assert.ok(rawSize > normalizedBytes, '前置：CRLF 文件应比归一化文本多出行尾字节')
    const manifestBefore = fs.readFileSync(manifestFile, 'utf8')

    const read = tryReadStore(dir)
    assert.equal(read.error, null, `CRLF 重写只是行尾变化，不应阻断读：${read.error && read.error.message}`)
    assert.deepEqual(read.ids.slice().sort(), ['a1', 'a2'])
    assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, '内容哈希一致时不得因 CRLF 触发 manifest 重写')
    assert.ok(fs.readFileSync(file, 'utf8').includes('\r\n'), '正常读路径不应擅自把 CRLF 改回 LF')
    assert.equal(Number(readJson(indexFile).families[0].bytes), normalizedBytes, '_index.bytes 仍是归一化字节')

    fs.rmSync(manifestFile)
    const rebuilt = tryReadStore(dir)
    assert.equal(rebuilt.error, null, `丢 manifest 后按 CRLF 族文件重建应成功：${rebuilt.error && rebuilt.error.message}`)
    assert.deepEqual(rebuilt.ids.slice().sort(), ['a1', 'a2'])
    assert.equal(fs.readFileSync(file, 'utf8').includes('\r'), false, '重建后的族文件应归一成 LF')
    assert.equal(Number(readJson(indexFile).families[0].bytes), fs.statSync(file).size, '重建后 _index.bytes 必须等于实际字节')
  } finally {
    cleanup(dir)
  }
})

test('R6-B02 BOM 边界：行首/第 2 行 BOM 一律拒绝且零写盘；JSON 字符串内部的 U+FEFF 合法', () => {
  const problems = []
  for (const eol of ['\n', '\r\n']) {
    const dir = tempDir(`bom-${eol === '\n' ? 'lf' : 'crlf'}`)
    try {
      writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
      const file = singleFamilyFile(dir)
      const raw = fs.readFileSync(file, 'utf8').replace(/\n/gu, eol)
      fs.writeFileSync(file, raw, 'utf8')
      const buffer = fs.readFileSync(file)
      const newlineAt = buffer.indexOf(0x0a)
      assert.ok(newlineAt >= 0, '前置：文件里应有换行')
      const bom = Buffer.from([0xef, 0xbb, 0xbf])
      fs.writeFileSync(file, Buffer.concat([buffer.subarray(0, newlineAt + 1), bom, buffer.subarray(newlineAt + 1)]))
      const manifestFile = path.join(dir, 'manifest.json')
      const manifestBefore = fs.readFileSync(manifestFile, 'utf8')
      const before = snapshotDataFiles(dir)
      const read = tryReadStore(dir)
      const label = `${eol === '\n' ? 'LF' : 'CRLF'} 第 2 行 BOM`
      if (read.error === null) {
        problems.push(`${label}：readStore 未拒绝，返回 ${JSON.stringify(read.ids)}`)
      } else {
        const message = String(read.error.message)
        if (!/第 2 行/u.test(message)) problems.push(`${label}：报错未指出第 2 行：${message}`)
        if (!/BOM/u.test(message)) problems.push(`${label}：报错未指出 BOM：${message}`)
      }
      assertSnapshotEqual(before, snapshotDataFiles(dir), label, problems)
      assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, `${label}：拒绝时不得改写 manifest`)
      assertNoResidue(dir, label, problems)
    } finally {
      cleanup(dir)
    }
  }

  // 字符串内部的 U+FEFF 不是 BOM，必须原样读回
  const dir = tempDir('bom-in-string')
  try {
    writeStore(dir, makeStore([row('a1', 'f', { intent: 'A\uFEFFB' })]), { layout: FAMILY_LAYOUT })
    const file = singleFamilyFile(dir)
    assert.equal(fs.readFileSync(file, 'utf8').startsWith('\uFEFF'), false, '前置：U+FEFF 只能在字符串内部，不在行首')
    const read = tryReadStore(dir)
    if (read.error !== null) problems.push(`字符串内部 U+FEFF 不应报 BOM：${read.error.message}`)
    else if (read.rows[0].intent !== 'A\uFEFFB') problems.push(`字符串内部 U+FEFF 被改动：${JSON.stringify(read.rows[0].intent)}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [])
})

test('R6-B03 纯空白重排：哈希按解析后的行核对，manifest 有效时零写；丢 manifest 后重建去掉行尾空白', () => {
  const dir = tempDir('whitespace')
  try {
    writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const file = singleFamilyFile(dir)
    const manifestFile = path.join(dir, 'manifest.json')
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = raw.trimEnd().split('\n').map((line) => JSON.parse(line))
    const normalizedBytes = Buffer.byteLength(bucketTextOf(parsed), 'utf8')
    const spaced = raw.split('\n').map((line) => (line === '' ? line : `${line}   `)).join('\n')
    fs.writeFileSync(file, spaced, 'utf8')
    assert.ok(fs.statSync(file).size > normalizedBytes, '前置：行尾空白会让原始字节变大')
    const manifestBefore = fs.readFileSync(manifestFile, 'utf8')

    const read = tryReadStore(dir)
    assert.equal(read.error, null, `纯空白重排不应阻断读：${read.error && read.error.message}`)
    assert.deepEqual(read.ids.slice().sort(), ['a1', 'a2'])
    assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, '归一化字节一致时不得因行尾空白触发 manifest 重写')
    assert.ok(fs.readFileSync(file, 'utf8').includes('   '), '正常读路径不应擅自改写空白')

    fs.rmSync(manifestFile)
    const rebuilt = tryReadStore(dir)
    assert.equal(rebuilt.error, null, `丢 manifest 后重建应成功：${rebuilt.error && rebuilt.error.message}`)
    assert.equal(fs.readFileSync(file, 'utf8').includes('   '), false, '重建后族文件应写成归一化文本（无行尾空白）')
    assert.equal(Number(readJson(path.join(typeDirOf(dir), '_index.json')).families[0].bytes), fs.statSync(file).size)
  } finally {
    cleanup(dir)
  }
})

test('R6-B04 换序不改内容：manifest 有效/缺失都按 hash 拒绝（数据安全优先口径，2026-11-19 拍板）', () => {
  // 缺 manifest：顺序变了 → hash 不符 → 拒绝且零写
  const missingDir = tempDir('reorder-no-manifest')
  try {
    writeStore(missingDir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const file = singleFamilyFile(missingDir)
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
    const reversed = `${[lines[1], lines[0]].join('\n')}\n`
    assert.equal(Buffer.byteLength(reversed), Buffer.byteLength(`${lines.join('\n')}\n`), '前置：换序不改变总字节数')
    fs.writeFileSync(file, reversed, 'utf8')
    const indexBefore = fs.readFileSync(path.join(typeDirOf(missingDir), '_index.json'), 'utf8')
    fs.rmSync(path.join(missingDir, 'manifest.json'))
    const read = tryReadStore(missingDir)
    const problems = []
    if (read.error === null) problems.push(`缺 manifest 时换序应被 hash 核对拒绝，实际返回 ${JSON.stringify(read.ids)}`)
    else if (!/hash|哈希|不一致|损坏/u.test(String(read.error.message))) problems.push(`换序拒绝的报错未指出 hash/不一致：${read.error.message}`)
    if (fs.existsSync(path.join(missingDir, 'manifest.json'))) problems.push('换序拒绝时不得写 manifest')
    if (fs.readFileSync(file, 'utf8') !== reversed) problems.push('换序拒绝时族文件被改写')
    if (fs.readFileSync(path.join(typeDirOf(missingDir), '_index.json'), 'utf8') !== indexBefore) problems.push('换序拒绝时 _index 被改写')
    assert.deepEqual(problems, [])
  } finally {
    cleanup(missingDir)
  }

  // manifest 有效：hash 是顺序敏感的，换序同样按「内容与声明不一致」拒绝（与 H01 同口径，数据安全优先）。
  const validDir = tempDir('reorder-valid-manifest')
  try {
    writeStore(validDir, makeStore([row('a1', 'f'), row('a2', 'f')]), { layout: FAMILY_LAYOUT })
    const file = singleFamilyFile(validDir)
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
    fs.writeFileSync(file, `${[lines[1], lines[0]].join('\n')}\n`, 'utf8')
    const manifestFile = path.join(validDir, 'manifest.json')
    const manifestBefore = fs.readFileSync(manifestFile, 'utf8')
    const read = tryReadStore(validDir)
    assert.ok(read.error !== null, '同字节换序也必须按 hash 拒绝（口径与 H01 一致：宁可拒绝，不静默接受改写）')
    assert.match(String(read.error.message), /hash|哈希|不一致|损坏/u)
    assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, '拒绝时不得改写 manifest')
  } finally {
    cleanup(validDir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 二、familyNameFromFile 解析表
 * ════════════════════════════════════════════════════════════════════════ */

test('R6-N01 familyNameFromFile：大小写后缀 / .0/.007/超大 N / 多点 / 首位与连续 ~ 的解析表', () => {
  const cases = [
    ['推送~3a52ce78.jsonl', '推送'],
    ['推送~3a52ce78.JSONL', '推送'],
    ['x~deadbeef.1.JsonL', 'x'],
    ['x~deadbeef.1.JsOnL', 'x'],
    ['a~b~c~deadbeef.12.JSONL', 'a~b~c'],
    ['a.b.c~deadbeef.3.jsonl', 'a.b.c'],
    ['a.b.c~deadbeef.jsonl', 'a.b.c'],
    ['x.007~deadbeef.2.jsonl', 'x.007'],
    ['x.9~deadbeef.9.jsonl', 'x.9'],
    ['x.9~deadbeef.0.jsonl', 'x.9'],
    ['x.9.jsonl', 'x'],
    ['x.9~deadbeef.999999999999999999999.jsonl', 'x.9'],
    ['x~deadbeef.999999999999999999999.jsonl', 'x'],
    ['~~deadbeef.1.jsonl', '~'],
    ['~deadbeef.jsonl', '~deadbeef'],
    ['a~.jsonl', 'a'],
    ['a.jsonl.2.jsonl', 'a.jsonl'],
    ['x~deadbeef..jsonl', 'x'],
    ['x~deadbeef.abc.jsonl', 'x'],
    ['legacy.jsonl', 'legacy'],
    ['.jsonl', ''],
    ['', ''],
  ]
  for (const [name, expected] of cases) {
    assert.equal(familyNameFromFile(name), expected, `${JSON.stringify(name)} 应还原为 ${JSON.stringify(expected)}`)
  }
  assert.equal(familyNameFromFile(undefined), '', 'undefined 应按空名处理')
  assert.equal(familyNameFromFile(null), '', 'null 应按空名处理')
})

test('R6-N02 familyRelPath → familyNameFromFile 往返：多点/大小写尾巴/.N 族名与 40 码点上限', () => {
  const families = [
    '推送', 'x.1', 'x.1.2', 'v1.9', 'a~b', '~', '~x', 'a.jsonl', 'a.JSONL', 'a_b',
    'x'.repeat(40), '族'.repeat(40),
  ]
  for (const family of families) {
    for (const index of [0, 1, 10, 999]) {
      const base = path.basename(familyRelPath('ty_a', family, index))
      assert.equal(familyNameFromFile(base), family, `族 ${JSON.stringify(family)} 第 ${index} 片的文件名兜底应还原原名，实际文件名 ${base}`)
    }
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 三、safeFamilyFileName：码点截断与字符清洗
 * ════════════════════════════════════════════════════════════════════════ */

function headOfFamilyFile(family) {
  const base = path.basename(familyRelPath('ty_a', family, 0))
  const cut = base.lastIndexOf('~')
  assert.ok(cut > 0, `族文件名必须含 ~hash 尾缀：${base}`)
  assert.match(base.slice(cut), /^~[0-9a-f]{8}\.jsonl$/u, `族文件名尾缀必须是 ~8 位十六进制.hash：${base}`)
  return base.slice(0, cut)
}

const LONE_SURROGATE = /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF]))|(?:(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/u

test('R6-S01 码点截断 40：CJK/emoji/组合符/ZWJ 按码点计数、不劈代理对（组合边界见消息）', () => {
  // 41 个 CJK → 恰好 40 个
  const cjk = headOfFamilyFile('族'.repeat(41))
  assert.equal([...cjk].length, 40, `41 个 CJK 应截成 40 码点，实际 ${[...cjk].length}`)
  assert.equal(cjk, '族'.repeat(40))

  // 41 个 emoji：40 码点、无孤立代理项
  const emoji = headOfFamilyFile('😀'.repeat(41))
  assert.equal([...emoji].length, 40)
  assert.equal(LONE_SURROGATE.test(emoji), false, `截断后不得出现孤立代理项：${JSON.stringify(emoji)}`)

  // 42 码点 = 21 个 e+combining：截在第 40 个码点（组合符保留在末尾）
  const combining = headOfFamilyFile('e\u0301'.repeat(21))
  assert.equal([...combining].length, 40)
  assert.ok(combining.endsWith('\u0301'), '42 码点截断后第 40 个码点是组合符，允许保留')

  // 41 码点 = 40 个 e + combining：组合符被截掉（按码点截断会劈开 grapheme）
  const splitGrapheme = headOfFamilyFile(`${'e'.repeat(40)}\u0301`)
  assert.equal([...splitGrapheme].length, 40)
  assert.equal(splitGrapheme, 'e'.repeat(40), '按码点截断允许丢掉第 41 个组合符')

  // ZWJ 家庭 emoji：42+ 码点截断后可能以悬空 ZWJ 结尾
  const zwjFamily = `x${'👨‍👩‍👧‍👦'.repeat(6)}`
  const zwj = headOfFamilyFile(zwjFamily)
  assert.equal([...zwj].length, 40)
  assert.ok(zwj.endsWith('\u200d'), '按码点截断允许在 ZWJ 处断开（文件名仍合法且唯一）')
  assert.equal(LONE_SURROGATE.test(zwj), false)

  // 所有名字 ≤ 40 码点 + ~ + 8 hex + .jsonl
  for (const family of ['族'.repeat(200), '😀'.repeat(60), `${'x'.repeat(39)}😀`, '👨‍👩‍👧‍👦'.repeat(30)]) {
    const base = path.basename(familyRelPath('ty_a', family, 0))
    assert.match(base, /^[\s\S]+~[0-9a-f]{8}\.jsonl$/u)
    assert.ok([...base].length <= 55, `文件名总长不得超过 40+1+8+6=55 码点：${[...base].length}`)
  }
})

test('R6-S02 字符清洗：C0→_、NBSP 折叠、零宽/DEL/C1 保留（边界）、落盘唯一且 _index 保留原名', () => {
  const cases = [
    ['a\u0000b', 'a_b'],
    ['a\u0001b', 'a_b'],
    ['a\tb', 'a_b'],
    ['a\nb', 'a_b'],
    ['a\rb', 'a_b'],
    ['a\u001fb', 'a_b'],
    ['a/b\\c:d*e?f"g<h>i|j', 'a_b_c_d_e_f_g_h_i_j'],
    ['a\u00a0b', 'a b'],
    ['\u00a0\u00a0', '_'],
    ['a\u2028b', 'a b'],
    ['a\u2029b', 'a b'],
    ['a\uFEFFb', 'a b'],
    ['  spaced   out  ', 'spaced out'],
    ['a\u200bb', 'a\u200bb'],
    ['a\u200cb', 'a\u200cb'],
    ['a\u200db', 'a\u200db'],
    ['a\u007fb', 'a\u007fb'],
    ['a\u0085b', 'a\u0085b'],
    ['.', '_'],
    ['..', '_'],
    ['...', '...'],
  ]
  for (const [family, expectedHead] of cases) {
    assert.equal(headOfFamilyFile(family), expectedHead, `族 ${JSON.stringify(family)} 的文件名头部不符`)
  }

  // 清洗后同头也必须靠哈希区分
  const pairs = [
    ['a\u0000b', 'a_b'],
    ['a\u00a0b', 'a b'],
    ['a\u200bb', 'ab'],
    ['a\u007fb', 'a_b'],
  ]
  for (const [left, right] of pairs) {
    assert.notEqual(
      path.basename(familyRelPath('ty_a', left, 0)),
      path.basename(familyRelPath('ty_a', right, 0)),
      `${JSON.stringify(left)} 与 ${JSON.stringify(right)} 不得共用文件`,
    )
  }

  // 落盘：控制符/零宽/NBSP/组合符/ZWJ/超长都必须各自成文件，读回与 _index 保留原名
  const dir = tempDir('safe-names-disk')
  try {
    const families = [
      'a\u0000b',
      'a\u00a0b',
      'a\u200bb',
      'a\u007fb',
      `${'e'.repeat(40)}\u0301`,
      '👨‍👩‍👧‍👦'.repeat(6),
      '族'.repeat(41),
    ]
    writeStore(dir, makeStore(families.map((family, index) => row(`n${index}`, family))), { layout: FAMILY_LAYOUT })
    const typeDir = typeDirOf(dir)
    const files = fs.readdirSync(typeDir).filter((name) => name.endsWith('.jsonl'))
    assert.equal(files.length, families.length, `每个族必须各自成文件：${files.join(', ')}`)
    for (const name of files) {
      assert.equal(name.includes('/'), false)
      assert.equal(name.includes('\\'), false)
      assert.match(name, /~[0-9a-f]{8}\.jsonl$/u)
    }
    const read = tryReadStore(dir)
    assert.equal(read.error, null, `特殊族名落盘后应可读：${read.error && read.error.message}`)
    assert.equal(read.rows.length, families.length)
    assert.deepEqual(read.rows.map((item) => item.family).sort(), [...families].sort(), '读回必须保留族名原名')
    assert.deepEqual(
      readJson(path.join(typeDir, '_index.json')).families.map((entry) => entry.family).sort(),
      [...families].sort(),
      '_index 必须记录原族名（不是清洗后的文件名）',
    )
    fs.rmSync(path.join(dir, 'manifest.json'))
    const rebuilt = tryReadStore(dir)
    assert.equal(rebuilt.error, null, `丢 manifest 后按行内 family 重建应成功：${rebuilt.error && rebuilt.error.message}`)
    assert.deepEqual(rebuilt.rows.map((item) => item.family).sort(), [...families].sort(), '重建后必须从行内 family 恢复原名')
    assert.deepEqual(
      readJson(path.join(typeDir, '_index.json')).families.map((entry) => entry.family).sort(),
      [...families].sort(),
      '重建后 _index 必须写回原名',
    )
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 四、_index.created 稳定性
 * ════════════════════════════════════════════════════════════════════════ */

test('R6-C01 created 空分类：多次全量写/其他分类局部写/自身空局部写/丢 manifest 重建后，_index/_type 字节稳定', () => {
  const dir = tempDir('created-stability')
  try {
    markFamilyTypeCreated(dir, 'ty_a', '甲')
    const indexFile = path.join(typeDirOf(dir), '_index.json')
    const typeFile = path.join(typeDirOf(dir), '_type.json')
    const index0 = fs.readFileSync(indexFile, 'utf8')
    const type0 = fs.readFileSync(typeFile, 'utf8')
    const snapshots = [index0]
    const record = () => {
      snapshots.push(fs.readFileSync(indexFile, 'utf8'))
      assert.equal(fs.readFileSync(typeFile, 'utf8'), type0, '每次写后 _type.json 文本应保持稳定')
    }

    writeStore(dir, makeStore([], TYPES_AB), { layout: FAMILY_LAYOUT })
    record()
    writeStore(dir, makeStore([], TYPES_AB), { layout: FAMILY_LAYOUT })
    record()
    writeStore(dir, makeStore([row('b1', 'g', {}, 'ty_b')], TYPES_AB), { layout: FAMILY_LAYOUT })
    record()
    writeTypeShards(dir, readManifestFile(dir), {
      types: TYPES_AB,
      touchedTypeIds: ['ty_b'],
      rowsByType: { ty_b: [row('b2', 'g', {}, 'ty_b')] },
    })
    record()
    writeTypeShards(dir, readManifestFile(dir), {
      types: TYPES_AB,
      touchedTypeIds: ['ty_a'],
      rowsByType: { ty_a: [] },
    })
    record()
    writeStore(dir, makeStore([], TYPES_AB), { layout: FAMILY_LAYOUT })
    record()
    fs.rmSync(path.join(dir, 'manifest.json'))
    const rebuilt = tryReadStore(dir)
    assert.equal(rebuilt.error, null, `创建型空分类应能参与重建：${rebuilt.error && rebuilt.error.message}`)
    record()

    assert.equal(new Set(snapshots).size, 1, `created 空分类的 _index.json 在 7 次写/重建后必须字节稳定，实际出现 ${new Set(snapshots).size} 种文本`)
    const index = readJson(indexFile)
    assert.equal(index.created, true)
    assert.equal(index.total, 0)
    assert.deepEqual(index.families, [])
  } finally {
    cleanup(dir)
  }
})

test('R6-C02 created 口径：非空分类不带 created；声明空分类带 created；未声明的 created 目录被全量写清掉', () => {
  const dir = tempDir('created-semantics')
  try {
    const store = makeStore([row('a1', 'f')], TYPES_AB)
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    const aIndex = readJson(path.join(typeDirOf(dir), '_index.json'))
    const bIndex = readJson(path.join(typeDirOf(dir, 'ty_b'), '_index.json'))
    assert.equal(aIndex.created, undefined, '有行的分类不得带 created:true')
    assert.equal(bIndex.created, true, '声明但 0 行的空分类必须带 created:true')
    assert.equal(bIndex.total, 0)
    assert.ok(fs.existsSync(typeDirOf(dir, 'ty_b')), '声明空分类目录必须存在')
    assert.equal(fs.existsSync(typeDirOf(dir, 'ty_other')), false, '系统未分类 0 行不预建目录')

    markFamilyTypeCreated(dir, 'ty_c', '丙')
    assert.ok(fs.existsSync(typeDirOf(dir, 'ty_c')), '前置：手工创建的档案柜目录存在')
    writeStore(dir, store, { layout: FAMILY_LAYOUT })
    assert.equal(fs.existsSync(typeDirOf(dir, 'ty_c')), false, '未在 store.types 声明的 created 目录应被全量写清理')
    assert.ok(fs.existsSync(typeDirOf(dir, 'ty_b')), '声明空分类在全量写后必须保留')
  } finally {
    cleanup(dir)
  }
})

test('R6-C03 [缺陷] 局部写给未触及的非空分类补 created 空索引：total/families 与磁盘行数不符', () => {
  const problems = []
  // 变体 A：非空分类的 _index.json 丢失，局部写另一分类
  const dirA = tempDir('created-partial-index')
  try {
    writeStore(dirA, makeStore([row('a1', 'f')], TYPES_AB), { layout: FAMILY_LAYOUT })
    const aDir = typeDirOf(dirA)
    const diskRows = linesOf(singleFamilyFile(dirA)).length
    fs.rmSync(path.join(aDir, '_index.json'))
    writeTypeShards(dirA, readManifestFile(dirA), {
      types: TYPES_AB,
      touchedTypeIds: ['ty_b'],
      rowsByType: { ty_b: [row('b1', 'g', {}, 'ty_b')] },
    })
    const index = readJson(path.join(aDir, '_index.json'))
    if (Number(index.total) !== diskRows || (index.families || []).length === 0) {
      problems.push(
        `非空分类 ty_a 的 _index.json 丢失后，局部写 ty_b 把它补成 `
        + `families=${JSON.stringify(index.families)}/total=${index.total}/created=${String(index.created)}；`
        + `磁盘 ty_a 实际仍有 ${diskRows} 行。局部写应只碰 touched，不能把未触及的非空分类声明成空的档案柜。`,
      )
    }
  } finally {
    cleanup(dirA)
  }

  // 变体 B：非空分类的 _type.json 丢失，局部写另一分类
  const dirB = tempDir('created-partial-type')
  try {
    writeStore(dirB, makeStore([row('a1', 'f')], TYPES_AB), { layout: FAMILY_LAYOUT })
    const aDir = typeDirOf(dirB)
    const diskRows = linesOf(singleFamilyFile(dirB)).length
    fs.rmSync(path.join(aDir, '_type.json'))
    writeTypeShards(dirB, readManifestFile(dirB), {
      types: TYPES_AB,
      touchedTypeIds: ['ty_b'],
      rowsByType: { ty_b: [row('b1', 'g', {}, 'ty_b')] },
    })
    const index = readJson(path.join(aDir, '_index.json'))
    if (Number(index.total) !== diskRows || (index.families || []).length === 0) {
      problems.push(
        `非空分类 ty_a 的 _type.json 丢失后，局部写 ty_b 把它的 _index 覆盖成 `
        + `families=${JSON.stringify(index.families)}/total=${index.total}/created=${String(index.created)}；`
        + `磁盘 ty_a 实际仍有 ${diskRows} 行。重建 _type 时不得顺手清空已有的 _index 族清单。`,
      )
    }
  } finally {
    cleanup(dirB)
  }
  assert.deepEqual(problems, [])
})

/* ════════════════════════════════════════════════════════════════════════
 * 五、锁回收 3 次上限的确定性
 * ════════════════════════════════════════════════════════════════════════ */

test('R6-L01 不可验证的旧目录锁：fail closed 人工清理、零回收删除；显式移除后可加锁', async () => {
  const dir = tempDir('lock-occupied-repeat')
  let child = null
  try {
    const lockDir = writeStaleLock(dir, 5000)
    child = await holdDirAsCwd(lockDir)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let calls = 0
      const measured = countLockRemovals(lockDir, () => withStoreLock(dir, () => {
        calls += 1
        return 'never'
      }, { waitMs: 0 }))
      assert.ok(measured.error, `第 ${attempt + 1} 次应抛锁忙`)
      assert.equal(measured.error.code, 'STORE_LOCK_MANUAL_CLEANUP')
      assert.match(String(measured.error.message), /人工清理/u)
      assert.equal(measured.calls, 0, '不可验证的锁不得尝试删除')
      assert.equal(calls, 0, '锁忙时不得执行锁内函数')
      assert.equal(fs.existsSync(lockDir), true, '锁目录必须保留')
    }
    await releaseDirHolder(child)
    child = null
    assert.throws(() => withStoreLock(dir, () => 'unsafe'), (e) => e.code === 'STORE_LOCK_MANUAL_CLEANUP')
    fs.rmSync(lockDir, { recursive: true, force: true })
    const acquired = withStoreLock(dir, () => 'after-explicit-cleanup', { waitMs: 0 })
    assert.equal(acquired, 'after-explicit-cleanup')
    assert.equal(fs.existsSync(lockDir), false, '持锁结束必须清理锁目录')
  } finally {
    await releaseDirHolder(child)
    fs.rmSync(`${storeFile(dir)}.lock`, { recursive: true, force: true })
    cleanup(dir)
  }
})

test('R6-L02 死亡 owner + rmSync EPERM：每次调用只尝试一次回收并人工清理报错，不进入临界区；恢复后可回收', () => {
  const dir = tempDir('lock-readonly-repeat')
  const lockDir = `${storeFile(dir)}.lock`
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true })
  assert.equal(dead.status, 0)
  fs.mkdirSync(lockDir, { recursive: true })
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: dead.pid, token: 'e'.repeat(32), createdAt: Date.now() }), 'utf8')
  const original = fs.rmSync
  let attempts = 0
  fs.rmSync = function patchedRm(targetPath, options) {
    if (path.resolve(String(targetPath)) === path.resolve(lockDir)) {
      attempts += 1
      const error = new Error('EPERM: simulated read-only directory')
      error.code = 'EPERM'
      throw error
    }
    return original.call(fs, targetPath, options)
  }
  try {
    for (let round = 0; round < 3; round += 1) {
      let calls = 0
      assert.throws(() => withStoreLock(dir, () => { calls += 1 }, { waitMs: 0 }), (e) => e.code === 'STORE_LOCK_MANUAL_CLEANUP' && /清理旧锁目录失败/u.test(e.message))
      assert.equal(calls, 0)
      assert.equal(fs.existsSync(lockDir), true)
    }
    assert.equal(attempts, 3, '每次调用只尝试一次回收；不会用重复 rm 硬抢')
  } finally {
    fs.rmSync = original
  }
  try {
    const value = withStoreLock(dir, () => 'recovered', { waitMs: 0 })
    assert.equal(value, 'recovered', '只读解除后死亡 owner 应能回收并加锁')
    assert.equal(fs.existsSync(lockDir), false)
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true })
    cleanup(dir)
  }
})

test('R6-L03 死亡 owner 清理短暂 EPERM：本次 fail closed，下一次恢复后可回收，函数恰好执行一次', () => {
  const dir = tempDir('lock-third-success')
  const lockDir = `${storeFile(dir)}.lock`
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true })
  assert.equal(dead.status, 0)
  fs.mkdirSync(lockDir, { recursive: true })
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: dead.pid, token: 'f'.repeat(32), createdAt: Date.now() }), 'utf8')
  const original = fs.rmSync
  let attempts = 0
  fs.rmSync = function patchedRm(targetPath, options) {
    if (path.resolve(String(targetPath)) === path.resolve(lockDir)) {
      attempts += 1
      if (attempts <= 1) {
        const error = new Error('EPERM: simulated read-only directory')
        error.code = 'EPERM'
        throw error
      }
    }
    return original.call(fs, targetPath, options)
  }
  try {
    assert.throws(() => withStoreLock(dir, () => 'not-entered', { waitMs: 0 }), (e) => e.code === 'STORE_LOCK_MANUAL_CLEANUP')
    let calls = 0
    const value = withStoreLock(dir, () => {
      calls += 1
      return 'ok'
    }, { waitMs: 0 })
    assert.equal(value, 'ok')
    assert.equal(calls, 1, '锁内函数只能执行一次')
    assert.equal(attempts, 3, '失败一次，下一次回收一次，释放一次；无失败后的重复 rm')
    assert.equal(fs.existsSync(lockDir), false, '持锁结束必须清理锁目录')
  } finally {
    fs.rmSync = original
    cleanup(dir)
  }
})

test('R6-L04 锁路径被普通文件占用：不做任何回收、原文件不动、按 waitMs 抛锁忙', () => {
  const dir = tempDir('lock-path-file')
  const lockPath = `${storeFile(dir)}.lock`
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  fs.writeFileSync(lockPath, 'foreign lock file', 'utf8')
  const original = fs.rmSync
  let attempts = 0
  fs.rmSync = function patchedRm(targetPath, options) {
    if (path.resolve(String(targetPath)) === path.resolve(lockPath)) attempts += 1
    return original.call(fs, targetPath, options)
  }
  try {
    let calls = 0
    let error = null
    try {
      withStoreLock(dir, () => {
        calls += 1
        return 'never'
      }, { waitMs: 0 })
    } catch (caught) {
      error = caught
    }
    assert.ok(error !== null, '锁路径是普通文件时应抛锁忙')
    assert.match(String(error.message), /正被另一个进程写入/u)
    assert.equal(attempts, 0, '普通文件锁不是目录，不得尝试回收/删除')
    assert.equal(calls, 0)
    assert.equal(fs.readFileSync(lockPath, 'utf8'), 'foreign lock file', '不得改写/删除外来锁文件')
  } finally {
    fs.rmSync = original
    fs.rmSync(lockPath, { force: true })
    cleanup(dir)
  }
})
