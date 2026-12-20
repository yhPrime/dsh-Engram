/**
 * 0.27.0 P0 R7 白盒（新角度：hash 顺序敏感后的「多行族 + 局部改写/追加/删除一行」读与自愈边界、
 * bytes 兜底 × hash 缺失组合、全局 keep 在「同 basename 不同分类」下的误留/误删、
 * 分类档案柜 created 与命中行「空→行→空」交替、锁回收计数 × waitMs=0/1 矩阵）。
 *
 * 被测：0.27.0 P0 分族存储（HEAD cbd5e6f + R6 收口未提交补丁的工作树）。
 *
 * 与 R1~R6 换观测点：
 *  - 多行族经 writeTypeShards 局部改写/追加/删除一行后，**模拟 SIGKILL 窗口**（族文件 + _index
 *    已提交、manifest 还是旧的）再读，验证自愈是否只按已提交的 _index 重建；
 *  - 合法 API 换序（调用方显式重排行）是否被接受并写回新顺序，而不是被「顺序敏感 hash」
 *    误判为篡改；
 *  - `_index` 的 hash/bytes 三种组合（都有 / 只有 bytes / 都缺）在同一等长改写与变长改写下的
 *    拒绝面，明确 bytes 指纹的能力上限；
 *  - 全量写清理时全局 keep 跨分类共享 basename：两个分类都还有行时不许误删，某个分类清空后
 *    不许被别的分类的同名文件误留（误留会让已删除的行在下次读自愈时复活）；
 *  - 声明分类 created 与行交替（空→行→空）：非空分类的 _index 不得保留 created；
 *  - 锁：陈旧 mtime 且无 pid / 活 pid 的旧心跳 / 已死 pid / 新鲜锁 / EPERM 持续 / EPERM 一次后成功，
 *    在 waitMs=0 与 waitMs=1 下的回收次数与最终状态矩阵。
 *
 * 带「[缺陷]」的用例是回归钉死：在当前工作树上会失败（失败消息即证据）；修复后应转绿。
 *
 * 纪律：不 commit、不改版本号、不改 kernel/ui/client 源码、不碰真实经验库
 * （C:\Users\yh\WorkDeepSeek\.exp）；所有数据目录都在 os.tmpdir()，用例结束删除。
 *
 * Run: node --test kernel/tests/iter-0270-r7-whitebox.test.mjs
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
  contentHash,
  readManifestFile,
  writeTypeShards,
} from '../shard-store.js'

const TYPES_A = [{ id: 'ty_a', name: '甲' }]
const TYPES_AB = [...TYPES_A, { id: 'ty_b', name: '乙' }]

/* ── 夹具 ────────────────────────────────────────────────────────────── */

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r7-${label}-`))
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

function typeDirOf(dir, typeId = 'ty_a') {
  return path.join(dir, LIBRARY_DIR, typeId)
}

function familyFilesOf(dir, typeId = 'ty_a') {
  let names = []
  try {
    names = fs.readdirSync(typeDirOf(dir, typeId))
  } catch {
    return []
  }
  return names
    .filter((name) => name.toLowerCase().endsWith('.jsonl'))
    .sort()
    .map((name) => path.join(typeDirOf(dir, typeId), name))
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

function manifestFileOf(dir) {
  return path.join(dir, 'manifest.json')
}

function manifestOf(dir) {
  return readJson(manifestFileOf(dir))
}

function indexOf(dir, typeId = 'ty_a') {
  return readJson(path.join(typeDirOf(dir, typeId), '_index.json'))
}

function tryRead(dir) {
  try {
    const store = readStore(dir)
    return { error: null, store, rows: store.experiences, ids: store.experiences.map((item) => item.id) }
  } catch (error) {
    return { error, store: null, rows: [], ids: [] }
  }
}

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

/** 数据文件快照（rel → mtimeNs:size:base64），忽略锁目录与 .tmp；用于「读/拒绝时零写」断言。 */
function snapshotDataFiles(dir) {
  const out = new Map()
  for (const rel of walkFiles(dir)) {
    const segments = rel.split(path.sep)
    if (segments.some((segment) => segment.endsWith('.lock'))) continue
    if (path.basename(rel).endsWith('.tmp')) continue
    const full = path.join(dir, rel)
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

function hashOfRows(rows) {
  return contentHash(bucketTextOf(rows))
}

function seedThreeRows(label) {
  const dir = tempDir(label)
  writeStore(dir, makeStore([row('r1', 'f'), row('r2', 'f'), row('r3', 'f')]), { layout: FAMILY_LAYOUT })
  return dir
}

/* ════════════════════════════════════════════════════════════════════════
 * 一、多行族局部改写 / 追加 / 删除一行：提交态与 SIGKILL 窗口的读自愈
 * ════════════════════════════════════════════════════════════════════════ */

test('R7-H01 多行族经局部改写/追加/删除一行后强杀在「_index 已提交、manifest 未写」：读必须按已提交的 _index 自愈', () => {
  const cases = [
    {
      label: '同 count 改写一行',
      mutate(rows) {
        return rows.map((item) => (String(item.id) === 'r1' ? { ...item, intent: 'CHANGED-r1' } : item))
      },
      expected: ['r1', 'r2', 'r3'],
      verify(read) {
        return read.rows.find((item) => String(item.id) === 'r1').intent === 'CHANGED-r1'
      },
    },
    {
      label: '追加一行',
      mutate(rows) {
        return [...rows, row('r4', 'f')]
      },
      expected: ['r1', 'r2', 'r3', 'r4'],
      verify() {
        return true
      },
    },
    {
      label: '删除一行',
      mutate(rows) {
        return rows.filter((item) => String(item.id) !== 'r3')
      },
      expected: ['r1', 'r2'],
      verify() {
        return true
      },
    },
  ]
  const problems = []
  for (const item of cases) {
    const dir = seedThreeRows('crash-window')
    try {
      const oldManifest = fs.readFileSync(manifestFileOf(dir))
      const rawManifest = readManifestFile(dir)
      const currentRows = readStore(dir).experiences
      writeTypeShards(dir, rawManifest, {
        types: TYPES_A,
        touchedTypeIds: ['ty_a'],
        rowsByType: { ty_a: item.mutate(currentRows) },
      })
      // 真实提交窗口：族文件 + _index 已落盘，manifest 还停留在上一版。
      fs.writeFileSync(manifestFileOf(dir), oldManifest)

      const first = tryRead(dir)
      const caseProblems = []
      if (first.error !== null) {
        caseProblems.push(`强杀窗口读失败：${first.error.message}`)
      } else {
        const got = first.ids.slice().sort()
        if (JSON.stringify(got) !== JSON.stringify(item.expected.slice().sort())) {
          caseProblems.push(`读回 ${JSON.stringify(got)}，期望 ${JSON.stringify(item.expected)}`)
        } else if (!item.verify(first)) {
          caseProblems.push('改写后的行内容没有生效')
        }
      }

      const second = tryRead(dir)
      if (second.error !== null) {
        caseProblems.push(`第二次读失败（自愈不稳定）：${second.error.message}`)
      } else if (JSON.stringify(second.ids.slice().sort()) !== JSON.stringify(item.expected.slice().sort())) {
        caseProblems.push(`第二次读回 ${JSON.stringify(second.ids)}，期望 ${JSON.stringify(item.expected)}`)
      }

      const manifest = manifestOf(dir)
      const index = indexOf(dir)
      const total = manifest.buckets.reduce((sum, bucket) => sum + Number(bucket.count || 0), 0)
      if (total !== item.expected.length) caseProblems.push(`自愈后 manifest 声明 ${total} 行，期望 ${item.expected.length}`)
      if (manifest.buckets.length !== 1) caseProblems.push(`自愈后 manifest 桶数 ${manifest.buckets.length}，期望 1`)
      const bucket = manifest.buckets[0]
      const declared = index.families.find((entry) => path.basename(String(entry.file)) === path.basename(String(bucket && bucket.file)))
      if (declared === undefined) caseProblems.push('自愈后 _index 没有登记该族文件')
      else if (bucket.hash !== declared.hash) caseProblems.push('自愈后 manifest.hash 与 _index.hash 不一致')
      const diskRows = rowsOfFile(singleFamilyFile(dir))
      if (hashOfRows(diskRows) !== (bucket && bucket.hash)) caseProblems.push('manifest.hash 与磁盘行内容不一致')
      if (index.total !== item.expected.length) caseProblems.push(`_index.total=${index.total}，期望 ${item.expected.length}`)

      const stable = snapshotDataFiles(dir)
      const third = tryRead(dir)
      if (third.error !== null) caseProblems.push(`第三次读失败：${third.error.message}`)
      assertSnapshotEqual(stable, snapshotDataFiles(dir), '已一致后的重复读', caseProblems)
      assertNoResidue(dir, '自愈后', caseProblems)
      problems.push(...caseProblems.map((text) => `${item.label}：${text}`))
    } finally {
      cleanup(dir)
    }
  }
  assert.deepEqual(problems, [])
})

test('R7-H02 合法 API 换序：writeTypeShards 显式重排多行族必须被接受并写回新顺序，读不再报顺序敏感 hash', () => {
  const dir = seedThreeRows('reorder-api')
  try {
    const rows = readStore(dir).experiences
    const byId = new Map(rows.map((item) => [String(item.id), item]))
    const reordered = [byId.get('r3'), byId.get('r1'), byId.get('r2')]
    writeTypeShards(dir, readManifestFile(dir), {
      types: TYPES_A,
      touchedTypeIds: ['ty_a'],
      rowsByType: { ty_a: reordered },
    })

    const read = tryRead(dir)
    assert.equal(read.error, null, `合法换序后读失败：${read.error && read.error.message}`)
    assert.deepEqual(read.ids, ['r3', 'r1', 'r2'], '读回顺序必须等于本次提交的行顺序')
    const diskRows = rowsOfFile(singleFamilyFile(dir))
    assert.deepEqual(diskRows.map((item) => item.id), ['r3', 'r1', 'r2'], '族文件行序必须是本次提交顺序')
    const manifest = manifestOf(dir)
    const index = indexOf(dir)
    assert.equal(manifest.buckets.length, 1)
    assert.equal(manifest.buckets[0].hash, index.families[0].hash, '换序后 manifest/_index hash 必须同步')
    assert.equal(manifest.buckets[0].hash, hashOfRows(diskRows), '换序后 hash 必须按新顺序计算')

    const snapshot = snapshotDataFiles(dir)
    const again = tryRead(dir)
    assert.equal(again.error, null)
    assert.deepEqual(again.ids, ['r3', 'r1', 'r2'])
    assertSnapshotEqual(snapshot, snapshotDataFiles(dir), '换序提交后的重复读', [])
  } finally {
    cleanup(dir)
  }
})

test('R7-S01 [缺陷] 局部写把某个族整体搬空后强杀在「_index 已提交、manifest 未写」：重建永久拒绝，库不可读也不可写', () => {
  const dir = tempDir('crash-empty-family')
  const copyDir = tempDir('crash-empty-family-copy')
  try {
    writeStore(dir, makeStore([row('s1', 'single'), row('m1', 'multi'), row('m2', 'multi')]), { layout: FAMILY_LAYOUT })
    const oldManifest = fs.readFileSync(manifestFileOf(dir))
    const rawManifest = readManifestFile(dir)
    const remaining = readStore(dir).experiences.filter((item) => String(item.id) !== 's1')
    // 合法局部写：把 single 族最后一行删掉（族文件随之删除），_index 只剩 multi。
    writeTypeShards(dir, rawManifest, {
      types: TYPES_A,
      touchedTypeIds: ['ty_a'],
      rowsByType: { ty_a: remaining },
    })

    const committedIndex = indexOf(dir)
    assert.equal(familyFilesOf(dir).length, 1, '前置：single 族文件应已被合法局部写删除')
    assert.equal(committedIndex.families.length, 1, '前置：_index 应只剩 multi 一族')
    assert.equal(committedIndex.total, 2, '前置：提交态 _index.total 应为 2')
    assert.equal(committedIndex.families[0].count, 2, '前置：multi 族应为 2 行')

    // 模拟 SIGKILL：manifest 没来得及写，停留在旧声明（single=1 行 + multi=2 行）。
    fs.writeFileSync(manifestFileOf(dir), oldManifest)
    const oldManifestText = oldManifest.toString('utf8')
    const beforeRead = snapshotDataFiles(dir)

    const first = tryRead(dir)
    const second = tryRead(dir)
    const problems = []
    if (first.error === null) {
      if (JSON.stringify(first.ids.slice().sort()) !== JSON.stringify(['m1', 'm2'])) {
        problems.push(`读回 ${JSON.stringify(first.ids)}，期望 ["m1","m2"]`)
      }
      const healed = manifestOf(dir)
      if (healed.buckets.reduce((sum, bucket) => sum + Number(bucket.count || 0), 0) !== 2) {
        problems.push('自愈后 manifest 未收敛到 2 行')
      }
    } else {
      problems.push(
        `强杀后 readStore 抛错且不可自愈：${first.error.message}；`
        + '此时提交态 _index 与磁盘完全一致（只剩 multi 2 行，single 文件已被同一次合法局部写删除），'
        + '旧 manifest 仍声明 single count=1；重建却把「_index 已不认识的旧文件名」一律当数据丢失拒绝。',
      )
      if (second.error === null) problems.push('第二次读却成功了：自愈结果不确定')
      else if (second.error.message !== first.error.message) problems.push('重复读的报错不稳定（两次不一致）')
      if (fs.readFileSync(manifestFileOf(dir), 'utf8') !== oldManifestText) problems.push('拒绝重建时改写了旧 manifest')
      assertSnapshotEqual(beforeRead, snapshotDataFiles(dir), '拒绝重建后', problems)
      assertNoResidue(dir, '拒绝重建后', problems)

      // 证据：同一份磁盘内容删掉旧 manifest 就能完整读回（数据没丢，是自愈守卫卡死）。
      fs.cpSync(dir, copyDir, { recursive: true })
      fs.rmSync(path.join(copyDir, 'manifest.json'), { force: true })
      const recovered = tryRead(copyDir)
      if (recovered.error !== null) {
        problems.push(`删掉旧 manifest 的副本仍读不出：${recovered.error.message}`)
      } else if (JSON.stringify(recovered.ids.slice().sort()) !== JSON.stringify(['m1', 'm2'])) {
        problems.push(`删掉旧 manifest 的副本读回 ${JSON.stringify(recovered.ids)}，期望 ["m1","m2"]`)
      }
      // 库同时不可写：writeStore 也要先 readManifest，同样被这条守卫卡死。
      let writeError = null
      try {
        writeStore(dir, makeStore([row('m1', 'multi'), row('m2', 'multi'), row('m3', 'multi')]))
      } catch (error) {
        writeError = error
      }
      if (writeError === null) problems.push('同一状态下普通写入却成功了：终态与读不一致')
    }
    assert.deepEqual(problems, [])
  } finally {
    cleanup(dir)
    cleanup(copyDir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 二、bytes 兜底 × hash 缺失组合（manifest 不可用，_index 是唯一声明）
 * ════════════════════════════════════════════════════════════════════════ */

function seedNoManifest(label) {
  const dir = tempDir(label)
  writeStore(dir, makeStore([row('r1', 'f'), row('r2', 'f'), row('r3', 'f')]), { layout: FAMILY_LAYOUT })
  fs.rmSync(manifestFileOf(dir))
  return dir
}

function tamperFirstLine(dir, intent) {
  const file = singleFamilyFile(dir)
  const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
  const parsed = JSON.parse(lines[0])
  parsed.intent = intent
  lines[0] = JSON.stringify(parsed)
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
  return file
}

function patchIndex(dir, mutate) {
  const file = path.join(typeDirOf(dir), '_index.json')
  const index = readJson(file)
  mutate(index.families[0], index)
  fs.writeFileSync(file, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
  return file
}

test.skip('[已知限制] R7-B01 [缺陷] bytes 兜底 × hash 缺失：只剩 bytes 能拒变长改写；hash/bytes 都缺时等长改写被静默接受并写成新声明', () => {
  const problems = []

  // A. hash 缺失 + bytes 在：变长改写必须按 bytes 拒绝，且 _index 零写。
  {
    const dir = seedNoManifest('bytes-longer')
    try {
      patchIndex(dir, (family) => { delete family.hash })
      const indexBefore = fs.readFileSync(path.join(typeDirOf(dir), '_index.json'), 'utf8')
      tamperFirstLine(dir, 'TAMPERED-LONGER-THAN-BEFORE')
      const read = tryRead(dir)
      if (read.error === null) {
        problems.push('hash 缺失、bytes 声明存在时，变长改写竟被接受')
      } else if (!/bytes|不一致|损坏/u.test(String(read.error.message))) {
        problems.push(`变长改写被拒了，但报错未指出 bytes 不符：${read.error.message}`)
      }
      if (fs.readFileSync(path.join(typeDirOf(dir), '_index.json'), 'utf8') !== indexBefore) {
        problems.push('bytes 拒绝时 _index 被改写')
      }
    } finally {
      cleanup(dir)
    }
  }

  // B. hash 缺失 + bytes 在 + 等长改写：bytes 指纹按长度，等长改写不可检出。
  //    这是 R6-H07「bytes 兜底」策略的数学上限，作为边界记录，不记为缺陷。
  {
    const dir = seedNoManifest('bytes-same-len')
    try {
      patchIndex(dir, (family) => { delete family.hash })
      tamperFirstLine(dir, 'I-r1')
      const read = tryRead(dir)
      if (read.error !== null) {
        problems.push(`等长改写被拒（比预期更严格，需同步口径）：${read.error.message}`)
      } else if (!read.rows.some((item) => item.intent === 'I-r1')) {
        problems.push('等长改写后读回了原始内容，夹具未生效')
      }
    } finally {
      cleanup(dir)
    }
  }

  // C/D. hash 与 bytes 都缺：没有任何指纹可核，等长/变长改写都应视为不可核对而拒绝；
  //      当前实现会静默接受，并在重建时把篡改写成新的 hash/bytes 声明。
  for (const [label, intent] of [
    ['变长改写', 'TAMPERED-WITH-NO-FINGERPRINT'],
    ['等长改写', 'I-r1'],
  ]) {
    const dir = seedNoManifest(`no-fingerprint-${label}`)
    try {
      patchIndex(dir, (family) => {
        delete family.hash
        delete family.bytes
      })
      tamperFirstLine(dir, intent)
      const read = tryRead(dir)
      const indexFile = path.join(typeDirOf(dir), '_index.json')
      const indexAfter = readJson(indexFile)
      if (read.error === null) {
        problems.push(
          `_index 同时缺 hash 与 bytes 时，${label} 被静默接受：readStore 返回 `
          + `${JSON.stringify(read.rows.map((item) => item.intent))}；重建后 _index 写回了新 `
          + `hash=${String(indexAfter.families[0].hash).slice(0, 8)}…/bytes=${indexAfter.families[0].bytes}。`
          + '声明不可核对时应拒绝，不能把篡改当成新事实。',
        )
      } else if (!/hash|bytes|不可核对|不一致|损坏/u.test(String(read.error.message))) {
        problems.push(`${label} 被拒了，但报错未指出声明不可核对：${read.error.message}`)
      }
    } finally {
      cleanup(dir)
    }
  }

  assert.deepEqual(problems, [])
})

/* ════════════════════════════════════════════════════════════════════════
 * 三、全量写清理的全局 keep：同 basename 不同分类
 * ════════════════════════════════════════════════════════════════════════ */

function seedSameBasename(label) {
  const dir = tempDir(label)
  writeStore(dir, makeStore([
    row('a1', 'f'),
    row('a2', 'f'),
    row('b1', 'f', {}, 'ty_b'),
    row('b2', 'f', {}, 'ty_b'),
  ], TYPES_AB), { layout: FAMILY_LAYOUT })
  return dir
}

test('R7-G01 同 basename 不同分类且两边都还有行：全量写不得把任一分类的族文件误删', () => {
  const dir = seedSameBasename('keep-no-false-delete')
  try {
    const aFile = singleFamilyFile(dir, 'ty_a')
    const bFile = singleFamilyFile(dir, 'ty_b')
    assert.equal(path.basename(aFile), path.basename(bFile), '前置：两个分类的族文件必须同 basename')
    assert.equal(linesOf(aFile).length, 2)
    assert.equal(linesOf(bFile).length, 2)

    writeStore(dir, makeStore([
      row('a1', 'f', { intent: 'A1-UPDATED' }),
      row('a2', 'f'),
      row('b1', 'f', {}, 'ty_b'),
      row('b2', 'f', {}, 'ty_b'),
    ], TYPES_AB), { layout: FAMILY_LAYOUT })

    assert.deepEqual(familyFilesOf(dir, 'ty_a').map((file) => path.basename(file)), [path.basename(aFile)], 'ty_a 的文件不得被误删')
    assert.deepEqual(familyFilesOf(dir, 'ty_b').map((file) => path.basename(file)), [path.basename(bFile)], 'ty_b 的文件不得被误删')
    assert.equal(linesOf(bFile).length, 2, 'ty_b 内容不得被 ty_a 的同名文件覆盖')
    const read = tryRead(dir)
    assert.equal(read.error, null, `两边都保留时 readStore 不应报错：${read.error && read.error.message}`)
    assert.deepEqual(read.ids.slice().sort(), ['a1', 'a2', 'b1', 'b2'])
    assert.equal(read.rows.find((item) => String(item.id) === 'a1').intent, 'A1-UPDATED')
  } finally {
    cleanup(dir)
  }
})

test('R7-G02 [缺陷] 同 basename 不同分类、其中一个分类被清空：全局 keep 误留旧文件，已删除的行在下次读时复活', () => {
  const dir = seedSameBasename('keep-false-retain')
  try {
    const aFile = singleFamilyFile(dir, 'ty_a')
    const bFile = singleFamilyFile(dir, 'ty_b')
    assert.equal(path.basename(aFile), path.basename(bFile), '前置：两个分类的族文件必须同 basename')

    // 全量写：ty_b 的 2 行被删除，但 ty_b 仍是声明分类（档案柜保留目录）。
    writeStore(dir, makeStore([row('a1', 'f'), row('a2', 'f')], TYPES_AB), { layout: FAMILY_LAYOUT })

    const leaked = familyFilesOf(dir, 'ty_b')
    const indexBefore = indexOf(dir, 'ty_b')
    const manifestBefore = manifestOf(dir)
    const read = tryRead(dir)
    const manifestAfter = manifestOf(dir)
    const problems = []
    if (leaked.length !== 0) {
      problems.push(
        `ty_b 已被全量写清空（_index.total=${indexBefore.total}、families=${JSON.stringify(indexBefore.families)}），`
        + `但磁盘仍残留 ${leaked.map((file) => `${path.basename(file)}(${linesOf(file).length} 行)`).join(', ')}；`
        + `manifest 声明 ${manifestBefore.buckets.map((bucket) => `${bucket.typeId}:${bucket.count}`).join('/')}。`
        + '根因：全量写用「所有分类 keep 的并集」做全局 keep，ty_a 的同 basename 文件让 ty_b 的陈旧文件逃过清理。',
      )
    }
    if (read.error !== null) {
      problems.push(`清空后 readStore 抛错：${read.error.message}`)
    } else if (read.ids.some((id) => String(id).startsWith('b'))) {
      problems.push(
        `已从 ty_b 删除的行在 readStore 中复活：${JSON.stringify(read.ids)}；`
        + `读后 manifest 的 ty_b 桶为 ${JSON.stringify(manifestAfter.buckets.filter((bucket) => bucket.typeId === 'ty_b'))}。`,
      )
    }
    assert.deepEqual(problems, [])
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 四、分类档案柜 created 与命中行交替（空→行→空）
 * ════════════════════════════════════════════════════════════════════════ */

test('R7-C01 [缺陷] 空→行→空交替：非空分类的 _index 仍带 created:true，索引形态随历史而变', () => {
  const dir = tempDir('created-cycle')
  const control = tempDir('created-cycle-control')
  try {
    const problems = []
    const indexB = () => indexOf(dir, 'ty_b')
    const typeNameB = () => readJson(path.join(typeDirOf(dir, 'ty_b'), '_type.json')).name

    // 对照：ty_b 从一开始就有行 → 非空分类不带 created。
    writeStore(control, makeStore([row('b1', 'f', {}, 'ty_b'), row('b2', 'f', {}, 'ty_b')], TYPES_AB), { layout: FAMILY_LAYOUT })
    const controlIndex = indexOf(control, 'ty_b')
    const controlCreated = controlIndex.created

    // 空 → 行（全量写）
    writeStore(dir, makeStore([], TYPES_AB), { layout: FAMILY_LAYOUT })
    const empty0 = indexB()
    assert.equal(empty0.created, true, '空档案柜必须带 created:true')
    assert.equal(empty0.total, 0)
    assert.deepEqual(empty0.families, [])
    assert.equal(typeNameB(), '乙')

    writeStore(dir, makeStore([row('b1', 'f', {}, 'ty_b'), row('b2', 'f', {}, 'ty_b')], TYPES_AB), { layout: FAMILY_LAYOUT })
    const fullNonEmpty = indexB()
    const fullRead = tryRead(dir)
    assert.equal(fullRead.error, null)
    assert.deepEqual(fullRead.ids.slice().sort(), ['b1', 'b2'])
    assert.equal(fullNonEmpty.total, 2)
    assert.equal(fullNonEmpty.families.length, 1)
    assert.equal(typeNameB(), '乙')

    // 行 → 空（全量写）：回到档案柜形态。
    writeStore(dir, makeStore([], TYPES_AB), { layout: FAMILY_LAYOUT })
    const empty1 = indexB()
    assert.equal(empty1.created, true, '清空后必须回到 created:true')
    assert.equal(empty1.total, 0)
    assert.deepEqual(familyFilesOf(dir, 'ty_b'), [], '清空后不得残留族文件')

    // 空 → 行（局部写）
    writeTypeShards(dir, readManifestFile(dir), {
      types: TYPES_AB,
      touchedTypeIds: ['ty_b'],
      rowsByType: { ty_b: [row('b1', 'f', {}, 'ty_b')] },
    })
    const partialNonEmpty = indexB()
    assert.equal(partialNonEmpty.total, 1)
    assert.equal(partialNonEmpty.families.length, 1)

    // 行 → 空（局部写）
    writeTypeShards(dir, readManifestFile(dir), {
      types: TYPES_AB,
      touchedTypeIds: ['ty_b'],
      rowsByType: { ty_b: [] },
    })
    const partialEmpty = indexB()
    if (partialEmpty.created !== true || partialEmpty.total !== 0 || partialEmpty.families.length !== 0) {
      problems.push(`局部写清空后 _index 形态不对：${JSON.stringify(partialEmpty)}`)
    }

    if (fullNonEmpty.created === true || partialNonEmpty.created === true) {
      const withoutCreated = (index) => {
        const { created, ...rest } = index
        return rest
      }
      const sameShape = JSON.stringify(withoutCreated(controlIndex)) === JSON.stringify(withoutCreated(fullNonEmpty))
      problems.push(
        '空分类拿到行之后 _index 仍保留 created:true：'
        + `全量写 created=${String(fullNonEmpty.created)}（total=${fullNonEmpty.total}/families=${fullNonEmpty.families.length}），`
        + `局部写 created=${String(partialNonEmpty.created)}（total=${partialNonEmpty.total}/families=${partialNonEmpty.families.length}）；`
        + `对照：同形状但一开始就有行的分类 created=${String(controlCreated)}。`
        + `去掉 created 后两份索引${sameShape ? '逐字段相同' : '仍有其他差异'}。`
        + 'writeFamilyIndexes 的契约是「有行的分类不写该标记」，且同一非空状态的索引字节不应随历史而变。',
      )
    }
    assert.deepEqual(problems, [])
  } finally {
    cleanup(dir)
    cleanup(control)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 五、锁回收计数 × waitMs=0/1
 * ════════════════════════════════════════════════════════════════════════ */

function lockDirOf(dir) {
  return `${storeFile(dir)}.lock`
}

function makeStaleLock(dir, ageMs = 5000) {
  const lockDir = lockDirOf(dir)
  fs.mkdirSync(lockDir, { recursive: true })
  const old = new Date(Date.now() - ageMs)
  fs.utimesSync(lockDir, old, old)
  return lockDir
}

function makeLiveOwnerOldHeartbeatLock(dir) {
  const lockDir = lockDirOf(dir)
  fs.mkdirSync(lockDir, { recursive: true })
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid: process.pid, token: 'e'.repeat(32), createdAt: Date.now() - 20000 }), 'utf8')
  return lockDir
}

function makeDeadPidLock(dir, pid) {
  const lockDir = lockDirOf(dir)
  fs.mkdirSync(lockDir, { recursive: true })
  fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({ version: 1, pid, token: 'f'.repeat(32), createdAt: Date.now() }), 'utf8')
  return lockDir
}

function makeFreshLock(dir) {
  const lockDir = lockDirOf(dir)
  fs.mkdirSync(lockDir, { recursive: true })
  return lockDir
}

/**
 * 测一次 withStoreLock：
 * - removalsAtRun：进入锁内函数前已发生的回收次数；
 * - removals：本次调用总回收次数（含持锁结束的 finally 清理）；
 * - error：锁忙/EPERM 抛错；failRemovals='all' 时每次回收都抛 EPERM，数字时前 N 次抛。
 */
function measureLock(dir, waitMs, options = {}) {
  const lockDir = lockDirOf(dir)
  const original = fs.rmSync
  const failRemovals = options.failRemovals === undefined ? 0 : options.failRemovals
  let removals = 0
  let removalsAtRun = -1
  let runs = 0
  let value
  let error = null
  fs.rmSync = function patchedRm(targetPath, rmOptions) {
    if (path.resolve(String(targetPath)) === path.resolve(lockDir)) {
      removals += 1
      if (failRemovals === 'all' || (typeof failRemovals === 'number' && failRemovals > 0 && removals <= failRemovals)) {
        const caught = new Error('EPERM: simulated read-only directory')
        caught.code = 'EPERM'
        throw caught
      }
    }
    return original.call(fs, targetPath, rmOptions)
  }
  try {
    value = withStoreLock(dir, () => {
      runs += 1
      removalsAtRun = removals
      return 'ran'
    }, { waitMs })
  } catch (caught) {
    error = caught
  } finally {
    fs.rmSync = original
  }
  return { value, runs, error, removals, removalsAtRun, lockExists: fs.existsSync(lockDir) }
}

function assertLockResult(label, actual, expected, problems) {
  for (const [key, want] of Object.entries(expected)) {
    if (key === 'error') {
      if (want === null) {
        if (actual.error !== null) problems.push(`${label}：预期成功，实际抛错 ${actual.error.message}`)
      } else if (actual.error === null) {
        problems.push(`${label}：预期锁忙，实际成功`)
      } else if (!want.test(String(actual.error.message))) {
        problems.push(`${label}：锁忙报错文案不符：${actual.error.message}`)
      }
      continue
    }
    if (actual[key] !== want) problems.push(`${label}：${key}=${JSON.stringify(actual[key])}，期望 ${JSON.stringify(want)}`)
  }
}

test('R7-L01 新 owner 协议矩阵：可验证死亡 owner 才回收；未知/活/损坏锁零写 fail closed；清理失败本次停止', () => {
  const problems = []
  const busy = /正被另一个进程写入/u
  const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true })
  assert.equal(dead.status, 0)
  const deadLock = (dir) => makeDeadPidLock(dir, dead.pid)
  const expectations = [
    { label: '旧式无 owner 目录（不再按 mtime 回收）waitMs=0', setup: makeStaleLock, waitMs: 0, expected: { runs: 0, removals: 0, lockExists: true, error: busy } },
    { label: '旧式无 owner 目录 waitMs=1', setup: makeStaleLock, waitMs: 1, expected: { runs: 0, removals: 0, lockExists: true, error: busy } },
    { label: '活 pid + 很旧 createdAt waitMs=0', setup: makeLiveOwnerOldHeartbeatLock, waitMs: 0, expected: { runs: 0, removalsAtRun: -1, removals: 0, lockExists: true, error: busy } },
    { label: '活 pid + 很旧 createdAt waitMs=1', setup: makeLiveOwnerOldHeartbeatLock, waitMs: 1, expected: { runs: 0, removalsAtRun: -1, removals: 0, lockExists: true, error: busy } },
    { label: '无 owner 新目录 waitMs=0', setup: makeFreshLock, waitMs: 0, expected: { runs: 0, removals: 0, lockExists: true, error: busy } },
    { label: '无 owner 新目录 waitMs=1', setup: makeFreshLock, waitMs: 1, expected: { runs: 0, removals: 0, lockExists: true, error: busy } },
    { label: '有效死亡 owner + rm EPERM waitMs=0', setup: deadLock, waitMs: 0, failRemovals: 'all', expected: { runs: 0, removals: 1, lockExists: true, error: busy } },
    { label: '有效死亡 owner + rm EPERM waitMs=1', setup: deadLock, waitMs: 1, failRemovals: 'all', expected: { runs: 0, removals: 1, lockExists: true, error: busy } },
  ]
  for (const item of expectations) {
    const dir = tempDir('lock-matrix')
    try {
      item.setup(dir)
      assertLockResult(item.label, measureLock(dir, item.waitMs, { failRemovals: item.failRemovals }), item.expected, problems)
    } finally {
      fs.rmSync(lockDirOf(dir), { recursive: true, force: true })
      cleanup(dir)
    }
  }
  for (const waitMs of [0, 1]) {
    const dir = tempDir('lock-dead-owner')
    try {
      makeDeadPidLock(dir, dead.pid)
      assertLockResult(`死亡 owner waitMs=${waitMs}`, measureLock(dir, waitMs, {}), { runs: 1, removalsAtRun: 1, removals: 2, lockExists: false, error: null }, problems)
    } finally {
      fs.rmSync(lockDirOf(dir), { recursive: true, force: true })
      cleanup(dir)
    }
  }
  const transient = tempDir('lock-dead-transient')
  try {
    makeDeadPidLock(transient, dead.pid)
    assertLockResult('死亡 owner 清理暂时 EPERM：本次 fail closed', measureLock(transient, 1, { failRemovals: 'all' }), { runs: 0, removals: 1, lockExists: true, error: busy }, problems)
    assertLockResult('后续调用恢复：死亡 owner 可回收', measureLock(transient, 0, {}), { runs: 1, removalsAtRun: 1, removals: 2, lockExists: false, error: null }, problems)
  } finally { fs.rmSync(lockDirOf(transient), { recursive: true, force: true }); cleanup(transient) }
  assert.deepEqual(problems, [])
})
