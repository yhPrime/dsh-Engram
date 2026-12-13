/**
 * 0.27.0 R13 健壮性（分族存储 · 破坏新角度）
 *
 * 与 R1~R12 的分工（不重复旧断言；计划书 §22 的已知限制不再重测）：
 *  - A 换「族文件/分类目录被替换成符号链接」：
 *      A1 已声明的族文件位置换成指向库外目录的链接 → 读必须以损坏拒绝、库外零改写、恢复普通文件后可读；
 *      A2 分类目录整体换成指向库外目录的链接 → 读不得把库外行并入库、写不得穿透链接改写/删除库外文件；
 *      A3 未声明的多余链接族文件 → 读忽略、写不删不改名、库外不动。
 *    注：Windows 创建**文件**符号链接需要特权（本机 EPERM）；junction 与文件符号链接在
 *    「lstat().isFile() === false、不是普通文件」这一关键语义上一致，故用 junction 覆盖该角度。
 *  - B 换「_index.families[].file 只含 basename（无目录）」：
 *      B1 manifest 丢失、族文件完好 → 读不得因声明解析到库根而误判「0 行」、整库不可读；
 *      B2 声明指向库根同名文件 / 另一分类同名族文件 → 冲突桶的核对不得被冒充，同 count 篡改不得被静默写回。
 *  - C 换「manifest.buckets[].file 带 ./library/ 前缀」：读 0 丢行、manifest 自愈成规范路径、
 *    二次读不再写盘、写入后仍可读。
 *  - D 换「library 下有 .tmp 目录」：不得读其行、不得算分类、重建忽略、写/局部写不删不改。
 *  - E 换「迁移源 buckets 中混入目录名（形如 ty_*.N.jsonl 的目录）」：
 *      E1 未登记的目录不是分片 → 库必须仍可读、旧 buckets→分族迁移可完成、目录原样保留；
 *      E2 已在 manifest 登记的 bucket 被同名目录占位 → 必须拒绝（不得少读）。
 *
 * 约定：带 `[缺陷]` 的用例按应有行为断言，在 HEAD 上失败即缺陷证据；其余是回归守卫，必须绿。
 * 安全：所有数据目录都在 os.tmpdir()，用例结束即删；不碰真实经验库 C:/Users/yh/WorkDeepSeek/.exp。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { clearStoreReadCache, migrateStore, readStore, writeStore } from '../store.js'
import {
  bucketTextOf,
  contentHash,
  FAMILY_LAYOUT,
  LIBRARY_DIR,
  readManifestFile,
} from '../shard-store.js'

// ─────────────────────────────────────────────────────────────────────────────
// 夹具与工具
// ─────────────────────────────────────────────────────────────────────────────

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r13-${prefix}-`))
}

function attempt(fn) {
  try {
    return { value: fn(), error: null }
  } catch (error) {
    return { value: null, error }
  }
}

function errorText(error) {
  return String((error && error.message) || error || '')
}

/** Windows 上只读文件会挡住删除；junction 先摘掉链接本身再删目录（绝不顺着链接删目标）。 */
function cleanup(dir) {
  const unlock = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names) {
      const full = path.join(current, name)
      let stat
      try { stat = fs.lstatSync(full) } catch { continue }
      if (stat.isSymbolicLink()) {
        try { fs.rmSync(full, { force: true }) } catch { try { fs.unlinkSync(full) } catch { /* 忽略 */ } }
        continue
      }
      if (stat.isDirectory()) unlock(full)
      else { try { fs.chmodSync(full, 0o666) } catch { /* 忽略 */ } }
    }
  }
  try { unlock(dir) } catch { /* 忽略 */ }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

function idsOf(store) {
  return (store.experiences || []).map((row) => String(row.id)).sort()
}

function typeIdsOf(store) {
  return (store.types || []).map((type) => String(type && type.id)).sort()
}

function walk(dir) {
  const out = []
  let names = []
  try { names = fs.readdirSync(dir) } catch { return out }
  for (const name of names) {
    const full = path.join(dir, name)
    let stat
    try { stat = fs.lstatSync(full) } catch { continue }
    if (stat.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

function relOf(dir, file) {
  return path.relative(dir, file).split(path.sep).join('/')
}

/** 目录树快照：`rel/` → 'DIR'，`rel@` → 'LINK'，普通文件 → base64。用于「库外必须零改动」的逐字节比较。 */
function snapshotTree(dir) {
  const out = new Map()
  const walkDir = (rel) => {
    let names = []
    try { names = fs.readdirSync(path.join(dir, rel)) } catch { return }
    for (const name of names.sort()) {
      const childRel = rel === '' ? name : `${rel}/${name}`
      const full = path.join(dir, childRel)
      let stat
      try { stat = fs.lstatSync(full) } catch { continue }
      if (stat.isSymbolicLink()) { out.set(`${childRel}@`, 'LINK'); continue }
      if (stat.isDirectory()) { out.set(`${childRel}/`, 'DIR'); walkDir(childRel); continue }
      out.set(childRel, fs.readFileSync(full).toString('base64'))
    }
  }
  walkDir('')
  return out
}

function treeDiff(before, after) {
  const added = []
  const removed = []
  const changed = []
  for (const [key, value] of after) {
    if (!before.has(key)) added.push(key)
    else if (before.get(key) !== value) changed.push(key)
  }
  for (const key of before.keys()) if (!after.has(key)) removed.push(key)
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort() }
}

function hasTreeDiff(diff) {
  return diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0
}

/** 全树 .tmp/.bak 残留（文件或目录都算）。 */
function leftoverEntries(dir) {
  const out = []
  const walkAll = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names.sort()) {
      const full = path.join(current, name)
      let stat
      try { stat = fs.lstatSync(full) } catch { continue }
      if (name.endsWith('.tmp') || name.endsWith('.bak')) out.push({ rel: relOf(dir, full), isDirectory: stat.isDirectory() })
      if (stat.isDirectory() && !stat.isSymbolicLink()) walkAll(full)
    }
  }
  walkAll(dir)
  return out
}

function manifestPathOf(dir) {
  return path.join(dir, 'manifest.json')
}

function indexPathOf(dir, typeId = 'ty_dev') {
  return path.join(dir, LIBRARY_DIR, typeId, '_index.json')
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function readJsonOrNull(file) {
  try { return fs.readFileSync(file) } catch { return null }
}

function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
}

/** 创建指向目录的链接（Windows junction / POSIX dir 链接）；环境不支持时返回 false。 */
function makeDirLink(target, link) {
  try {
    fs.symlinkSync(path.resolve(target), link, 'junction')
    return true
  } catch (error) {
    if (error && (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'ENOSYS' || error.code === 'EINVAL')) return false
    throw error
  }
}

function removeLink(link) {
  try { fs.rmSync(link, { force: true }) } catch { try { fs.unlinkSync(link) } catch { try { fs.rmdirSync(link) } catch { /* 忽略 */ } } }
}

const DEV = [{ id: 'ty_dev', name: '开发' }]
const DEV_OPS = [
  { id: 'ty_dev', name: '开发' },
  { id: 'ty_ops', name: '运维' },
]

function rowOf(typeId, id, family, extra = {}) {
  return {
    id,
    typeId,
    family,
    intent: `意图-${id}`,
    action: `做法-${id}`,
    context: ['DSH插件'],
    ...extra,
  }
}

function devRow(id, family, extra = {}) {
  return rowOf('ty_dev', id, family, extra)
}

function seedFamilyStore(types, experiences, prefix) {
  const dir = tempDir(prefix)
  writeStore(dir, { version: 1, types, experiences }, { layout: FAMILY_LAYOUT })
  return dir
}

/** 旧布局（buckets/）夹具：旧单文件 → migrateStore → buckets 分片 + 老 manifest。 */
function seedLegacyShards(experiences, prefix) {
  const dir = tempDir(prefix)
  fs.writeFileSync(path.join(dir, 'exp-lib.json'), `${JSON.stringify({ version: 1, types: DEV, experiences }, null, 2)}\n`, 'utf8')
  const migrated = attempt(() => migrateStore(dir))
  if (migrated.error !== null) throw new Error(`前置失败：旧布局迁移失败：${errorText(migrated.error)}`)
  return dir
}

function toolsOf(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
}

function recordOf(dir) {
  const tool = toolsOf(dir).find((item) => item.name === 'engram_record')
  if (tool === undefined) throw new Error('前置失败：找不到 engram_record')
  return (args, sessionId = 'r13-robustness') => tool.execute(args, { agent: { id: sessionId } })
}

function bucketOfFamily(manifest, family) {
  return (manifest.buckets || []).find((bucket) => bucket && bucket.family === family)
}

function familyJsonlFiles(dir) {
  return walk(path.join(dir, LIBRARY_DIR))
    .filter((file) => file.toLowerCase().endsWith('.jsonl'))
    .map((file) => relOf(dir, file))
    .sort()
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 族文件 / 分类目录被替换成符号链接（指向库外）
// ─────────────────────────────────────────────────────────────────────────────

test('A1 已声明的族文件被换成指向库外目录的链接：读以损坏拒绝、库外零改写、恢复普通文件后 0 丢行', { timeout: 120000 }, (t) => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'a1-')
  const outside = tempDir('a1-out-')
  const saved = tempDir('a1-save-')
  const problems = []
  try {
    const manifest = readManifestFile(dir)
    const bucket = bucketOfFamily(manifest, 'A族')
    if (bucket === undefined) throw new Error('前置失败：manifest 里没有 A族 桶')
    const familyPath = path.join(dir, bucket.file)
    const original = fs.readFileSync(familyPath)
    // 库外目录里放一份「诱饵族文件」：只要读路径跟随链接，就会把 ex_outside 当经验读入。
    fs.writeFileSync(path.join(outside, path.basename(familyPath)), bucketTextOf([devRow('ex_outside', 'A族')]))
    fs.writeFileSync(path.join(saved, 'original.jsonl'), original)
    fs.renameSync(familyPath, path.join(saved, 'moved.jsonl'))
    if (!makeDirLink(outside, familyPath)) { t.skip('当前环境不允许创建目录符号链接/junction'); return }
    clearStoreReadCache()

    const outsideBefore = snapshotTree(outside)
    const manifestBefore = readJsonOrNull(manifestPathOf(dir))
    const read = attempt(() => readStore(dir))
    if (read.error === null) {
      const ids = idsOf(read.value)
      if (ids.includes('ex_outside')) problems.push(`读把库外目录里的行当经验读入：${JSON.stringify(ids)}`)
      problems.push('族文件位置是指向目录的链接时读却成功了（应明确拒绝，不能跟随链接）')
    } else if (!/EISDIR|不是普通文件|分片|族文件/u.test(errorText(read.error))) {
      problems.push(`拒绝原因不像「不是普通文件」：${errorText(read.error)}`)
    }

    const write = attempt(() => writeStore(dir, { version: 1, types: DEV, experiences: [devRow('ex_a', 'A族')] }))
    const outsideDiff = treeDiff(outsideBefore, snapshotTree(outside))
    if (hasTreeDiff(outsideDiff)) problems.push(`读/写尝试改动了库外目录：${JSON.stringify(outsideDiff)}`)
    if (read.error !== null && write.error !== null) {
      const manifestAfter = readJsonOrNull(manifestPathOf(dir))
      const same = manifestBefore === null ? manifestAfter === null : (manifestAfter !== null && manifestAfter.equals(manifestBefore))
      if (!same) problems.push('失败的读/写改写了 manifest.json')
    }
    const leftovers = leftoverEntries(dir)
    if (leftovers.length > 0) problems.push(`失败读写残留 .tmp/.bak：${JSON.stringify(leftovers)}`)

    // 恢复成普通文件后必须回到原状（链接不落任何半状态）。
    removeLink(familyPath)
    fs.copyFileSync(path.join(saved, 'original.jsonl'), familyPath)
    clearStoreReadCache()
    const restored = attempt(() => readStore(dir))
    if (restored.error !== null) problems.push(`恢复普通文件后读失败：${errorText(restored.error)}`)
    else if (JSON.stringify(idsOf(restored.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`恢复普通文件后读回 ids=${JSON.stringify(idsOf(restored.value))}（应 ex_a/ex_b）`)
    }
  } finally {
    cleanup(dir)
    cleanup(outside)
    cleanup(saved)
  }
  assert.deepEqual(problems, [], `A1 族文件链接（库外目录）问题：\n- ${problems.join('\n- ')}`)
})

test('A2 [缺陷] 分类目录被换成指向库外目录的链接：读不得并入库外行、写不得穿透链接改写/删除库外文件', { timeout: 180000 }, (t) => {
  const cases = [
    { label: 'manifest 在', dropManifest: false },
    { label: 'manifest 已删', dropManifest: true },
  ]
  const problems = []
  for (const item of cases) {
    const tag = item.dropManifest ? 'nom' : 'man'
    const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], `a2-${tag}-`)
    const outside = tempDir(`a2-out-${tag}-`)
    try {
      const manifest = readManifestFile(dir)
      const typeDir = path.join(dir, LIBRARY_DIR, 'ty_dev')
      fs.cpSync(typeDir, outside, { recursive: true })
      const familyBucket = bucketOfFamily(manifest, 'A族')
      if (familyBucket === undefined) throw new Error('前置失败：manifest 里没有 A族 桶')
      const outsideFamily = path.join(outside, path.basename(familyBucket.file))
      // 库外目录里多一行：它是「只存在于库外」的诱饵数据。
      const rows = readJsonl(outsideFamily)
      rows.push(devRow('ex_outside', 'A族'))
      const text = bucketTextOf(rows)
      fs.writeFileSync(outsideFamily, text)
      // 库外 _index 与库外内容保持一致：这样「跟随链接」的读/写会把它当成已提交事实。
      const outsideIndexPath = path.join(outside, '_index.json')
      const outsideIndex = readJson(outsideIndexPath)
      const entry = (Array.isArray(outsideIndex.families) ? outsideIndex.families : [])
        .find((family) => path.basename(String(family.file || '')) === path.basename(outsideFamily))
      if (entry === undefined) throw new Error('前置失败：库外 _index 里没有 A族 条目')
      entry.file = `${LIBRARY_DIR}/ty_dev/${path.basename(outsideFamily)}`
      entry.count = rows.length
      entry.bytes = Buffer.byteLength(text, 'utf8')
      entry.hash = contentHash(text)
      fs.writeFileSync(outsideIndexPath, `${JSON.stringify(outsideIndex, null, 2)}\n`)
      fs.rmSync(typeDir, { recursive: true, force: true })
      if (!makeDirLink(outside, typeDir)) { t.skip('当前环境不允许创建目录符号链接/junction'); return }
      if (item.dropManifest) fs.unlinkSync(manifestPathOf(dir))
      clearStoreReadCache()

      const outsideBefore = snapshotTree(outside)
      const manifestBefore = readJsonOrNull(manifestPathOf(dir))
      const read = attempt(() => readStore(dir))
      if (read.error === null) {
        const ids = idsOf(read.value)
        if (ids.includes('ex_outside')) {
          problems.push(`[${item.label}] 读把库外目录里的行 ex_outside 并入了经验库：${JSON.stringify(ids)}`)
        }
      }

      const write = attempt(() => writeStore(dir, { version: 1, types: DEV, experiences: [devRow('ex_a', 'A族')] }))
      const outsideDiff = treeDiff(outsideBefore, snapshotTree(outside))
      if (hasTreeDiff(outsideDiff)) {
        problems.push(`[${item.label}] 写穿透链接改动了库外目录（库边界失效）：${JSON.stringify(outsideDiff)}`)
      }
      if (read.error !== null && write.error !== null) {
        const manifestAfter = readJsonOrNull(manifestPathOf(dir))
        const same = manifestBefore === null ? manifestAfter === null : (manifestAfter !== null && manifestAfter.equals(manifestBefore))
        if (!same) problems.push(`[${item.label}] 失败读写改写了 manifest.json`)
      }
      const leftovers = leftoverEntries(dir)
      if (leftovers.length > 0) problems.push(`[${item.label}] 残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
    } finally {
      cleanup(dir)
      cleanup(outside)
    }
  }
  assert.deepEqual(problems, [], `A2 分类目录链接（库外目录）穿透问题：\n- ${problems.join('\n- ')}`)
})

test('A3 未声明的多余链接族文件：读忽略、写不删不改名、库外不动', { timeout: 120000 }, (t) => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'a3-')
  const outside = tempDir('a3-out-')
  const problems = []
  try {
    fs.writeFileSync(path.join(outside, 'x.jsonl'), `${JSON.stringify(devRow('ex_x', 'A族'))}\n`)
    const ghost = path.join(dir, LIBRARY_DIR, 'ty_dev', 'ghost~00000000.jsonl')
    if (!makeDirLink(outside, ghost)) { t.skip('当前环境不允许创建目录符号链接/junction'); return }
    clearStoreReadCache()

    const outsideBefore = snapshotTree(outside)
    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`未声明的链接族文件让读失败：${errorText(read.error)}`)
    else {
      if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`读回 ids=${JSON.stringify(idsOf(read.value))}（应 ex_a/ex_b，链接里的行不得读入）`)
      }
      if (idsOf(read.value).includes('ex_x')) problems.push('读把未声明链接里的行 ex_x 当经验读入')
    }

    const write = attempt(() => writeStore(dir, { version: 1, types: DEV, experiences: [devRow('ex_a', 'A族')] }))
    if (write.error !== null) problems.push(`未声明的链接族文件让写失败：${errorText(write.error)}`)
    else {
      const after = attempt(() => readStore(dir))
      if (after.error !== null) problems.push(`写后读失败：${errorText(after.error)}`)
      else if (JSON.stringify(idsOf(after.value)) !== JSON.stringify(['ex_a'])) {
        problems.push(`写后读回 ids=${JSON.stringify(idsOf(after.value))}（应只剩 ex_a）`)
      }
    }
    if (!fs.existsSync(ghost)) problems.push('写路径把未声明的链接族文件删掉了')
    else {
      let stat = null
      try { stat = fs.lstatSync(ghost) } catch { stat = null }
      if (stat === null || !stat.isSymbolicLink()) problems.push('写路径把未声明的链接族文件换成了别的东西')
    }
    const outsideDiff = treeDiff(outsideBefore, snapshotTree(outside))
    if (hasTreeDiff(outsideDiff)) problems.push(`写路径改动了库外目录：${JSON.stringify(outsideDiff)}`)
    const leftovers = leftoverEntries(dir)
    if (leftovers.length > 0) problems.push(`残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
  } finally {
    cleanup(dir)
    cleanup(outside)
  }
  assert.deepEqual(problems, [], `A3 未声明链接族文件问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// B. _index.families[].file 只含 basename（无目录）
// ─────────────────────────────────────────────────────────────────────────────

test('B1 [缺陷] _index.families[].file 为 basename（族文件完好）：manifest 丢失后不得把有效内容判成「0 行」', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'A族')], 'b1-')
  const problems = []
  try {
    const manifest = readManifestFile(dir)
    const bucket = bucketOfFamily(manifest, 'A族')
    if (bucket === undefined) throw new Error('前置失败：manifest 里没有 A族 桶')
    const familyPath = path.join(dir, bucket.file)
    const index = readJson(indexPathOf(dir))
    if (!Array.isArray(index.families) || index.families.length !== 1) throw new Error('前置失败：_index.families 不是 1 条')
    index.families[0].file = path.basename(String(index.families[0].file))
    fs.writeFileSync(indexPathOf(dir), `${JSON.stringify(index, null, 2)}\n`)
    // manifest 丢失（Git 冲突/崩溃/外部删除）：只能靠 _index 声明核对。
    fs.unlinkSync(manifestPathOf(dir))
    clearStoreReadCache()

    const read = attempt(() => readStore(dir))
    if (read.error !== null) {
      problems.push(`族文件完好（2 行），只因 _index 用 basename 声明就被判损坏、整库不可读：${errorText(read.error)}`)
    } else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`读回 ids=${JSON.stringify(idsOf(read.value))}（应 ex_a/ex_b，不得丢行）`)
    }
    const rowsOnDisk = attempt(() => readJsonl(familyPath))
    if (rowsOnDisk.error !== null) problems.push(`族文件被改写坏了：${errorText(rowsOnDisk.error)}`)
    else if (rowsOnDisk.value.length !== 2) problems.push(`族文件行数变成 ${rowsOnDisk.value.length}（应 2）`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `B1 basename 声明误拒问题：\n- ${problems.join('\n- ')}`)
})

test('B2 [缺陷] _index.families[].file 指向别处同名文件：冲突桶的核对不得被冒充，同 count 篡改不得被静默写回', { timeout: 180000 }, () => {
  const cases = [
    {
      label: '库根同名文件（basename 声明）',
      place: ({ dir, familyName, originalText, index }) => {
        fs.writeFileSync(path.join(dir, familyName), originalText)
        index.families[0].file = familyName
      },
    },
    {
      label: '另一分类同名族文件（完整相对路径）',
      place: ({ dir, familyName, originalText, index }) => {
        const otherDir = path.join(dir, LIBRARY_DIR, 'ty_ops')
        fs.mkdirSync(otherDir, { recursive: true })
        fs.writeFileSync(path.join(otherDir, familyName), originalText)
        index.families[0].file = `${LIBRARY_DIR}/ty_ops/${familyName}`
      },
    },
  ]
  const problems = []
  for (const item of cases) {
    const dir = seedFamilyStore(DEV_OPS, [devRow('ex_a', 'A族', { note: 'v1' }), devRow('ex_b', 'A族')], `b2-${item.label.startsWith('库根') ? 'root' : 'cross'}-`)
    try {
      const manifest = readManifestFile(dir)
      const bucket = bucketOfFamily(manifest, 'A族')
      if (bucket === undefined) throw new Error('前置失败：manifest 里没有 A族 桶')
      const manifestHashBefore = String(bucket.hash || '')
      const familyPath = path.join(dir, bucket.file)
      const familyName = path.basename(familyPath)
      const originalText = fs.readFileSync(familyPath, 'utf8')
      // 同 count 篡改：内容被改、行数不变，只有 hash 能发现。
      const tamperedRows = originalText.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
      tamperedRows[0].note = 'v2-tampered'
      const tamperedText = bucketTextOf(tamperedRows)
      fs.writeFileSync(familyPath, tamperedText)

      const index = readJson(indexPathOf(dir))
      if (!Array.isArray(index.families) || index.families.length !== 1) throw new Error('前置失败：_index.families 不是 1 条')
      item.place({ dir, familyName, originalText, index })
      fs.writeFileSync(indexPathOf(dir), `${JSON.stringify(index, null, 2)}\n`)
      clearStoreReadCache()

      const read = attempt(() => readStore(dir))
      if (read.error === null) {
        const rowA = (read.value.experiences || []).find((row) => String(row.id) === 'ex_a')
        if (rowA !== undefined && String(rowA.note) === 'v2-tampered') {
          problems.push(`[${item.label}] 同 count 篡改被静默接受：读回 ex_a.note=v2-tampered`)
        }
        if (idsOf(read.value).length !== 2) problems.push(`[${item.label}] 读回 ${idsOf(read.value).length} 行（应 2）`)
      }
      const manifestAfter = attempt(() => readJson(manifestPathOf(dir)))
      if (manifestAfter.error === null) {
        const bucketAfter = bucketOfFamily(manifestAfter.value, 'A族')
        if (bucketAfter !== undefined && String(bucketAfter.hash || '') !== manifestHashBefore) {
          problems.push(`[${item.label}] 篡改内容被当成已提交事实写回 manifest（hash 从 ${manifestHashBefore.slice(0, 8)} 变成 ${String(bucketAfter.hash || '').slice(0, 8)}）`)
        }
      }
    } finally {
      cleanup(dir)
    }
  }
  assert.deepEqual(problems, [], `B2 声明冒充核对问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// C. manifest.buckets[].file 带 ./library/ 前缀
// ─────────────────────────────────────────────────────────────────────────────

test('C1 manifest.buckets[].file 带 ./library/ 前缀：读 0 丢行、自愈成规范路径、二次读不写盘、写入后仍可读', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'c1-')
  const problems = []
  try {
    const manifest = readJson(manifestPathOf(dir))
    if (!Array.isArray(manifest.buckets) || manifest.buckets.length === 0) throw new Error('前置失败：manifest 没有 buckets')
    for (const bucket of manifest.buckets) bucket.file = `./${bucket.file}`
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`)
    clearStoreReadCache()

    const first = attempt(() => readStore(dir))
    if (first.error !== null) problems.push(`./library/ 前缀让读失败：${errorText(first.error)}`)
    else if (JSON.stringify(idsOf(first.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`读回 ids=${JSON.stringify(idsOf(first.value))}（应 ex_a/ex_b）`)
    }

    const healed = attempt(() => readJson(manifestPathOf(dir)))
    if (healed.error !== null) problems.push(`自愈后 manifest 不可解析：${errorText(healed.error)}`)
    else {
      for (const bucket of healed.value.buckets || []) {
        const rel = String(bucket.file || '')
        if (!rel.startsWith(`${LIBRARY_DIR}/`) || rel.includes('./') || rel.includes('..')) {
          problems.push(`manifest 未自愈成规范相对路径：${rel}`)
        }
      }
    }

    const manifestBytes = readJsonOrNull(manifestPathOf(dir))
    const second = attempt(() => readStore(dir))
    if (second.error !== null) problems.push(`第二次读失败：${errorText(second.error)}`)
    else if (JSON.stringify(idsOf(second.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`第二次读回 ids=${JSON.stringify(idsOf(second.value))}（应 ex_a/ex_b）`)
    }
    const manifestBytesAfter = readJsonOrNull(manifestPathOf(dir))
    if (manifestBytes === null || manifestBytesAfter === null || !manifestBytes.equals(manifestBytesAfter)) {
      problems.push('第二次读又重写了 manifest（/./ 前缀没有被收敛，读一次写一次）')
    }

    const write = attempt(() => writeStore(dir, { version: 1, types: DEV, experiences: [devRow('ex_a', 'A族')] }))
    if (write.error !== null) problems.push(`写失败：${errorText(write.error)}`)
    else {
      const after = attempt(() => readStore(dir))
      if (after.error !== null) problems.push(`写后读失败：${errorText(after.error)}`)
      else if (JSON.stringify(idsOf(after.value)) !== JSON.stringify(['ex_a'])) {
        problems.push(`写后读回 ids=${JSON.stringify(idsOf(after.value))}（应只剩 ex_a）`)
      }
    }
    const leftovers = leftoverEntries(dir)
    if (leftovers.length > 0) problems.push(`残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `C1 ./library/ 前缀问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// D. library 下存在 .tmp 目录
// ─────────────────────────────────────────────────────────────────────────────

test('D1 library 下的 .tmp 目录：不读其行、不算分类、重建忽略、写与局部写都不删不改', { timeout: 180000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'd1-')
  const junkDir = path.join(dir, LIBRARY_DIR, 'ty_old.tmp')
  const problems = []
  try {
    fs.mkdirSync(junkDir, { recursive: true })
    const junkRows = [rowOf('ty_old', 'ex_junk', '假族')]
    const junkText = bucketTextOf(junkRows)
    fs.writeFileSync(path.join(junkDir, 'fake~deadbeef.jsonl'), junkText)
    fs.writeFileSync(path.join(junkDir, '_index.json'), `${JSON.stringify({
      typeId: 'ty_old',
      families: [{
        file: `${LIBRARY_DIR}/ty_old.tmp/fake~deadbeef.jsonl`,
        family: '假族',
        count: junkRows.length,
        bytes: Buffer.byteLength(junkText, 'utf8'),
        latestTs: '',
        hash: contentHash(junkText),
      }],
      unfiled: 0,
      total: junkRows.length,
    }, null, 2)}\n`)
    fs.writeFileSync(path.join(junkDir, '_type.json'), `${JSON.stringify({ typeId: 'ty_old', name: '旧' }, null, 2)}\n`)
    const junkBefore = snapshotTree(junkDir)
    clearStoreReadCache()

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`.tmp 目录让读失败：${errorText(read.error)}`)
    else {
      if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`读回 ids=${JSON.stringify(idsOf(read.value))}（应 ex_a/ex_b，不得读 .tmp 里的 ex_junk）`)
      }
      if (typeIdsOf(read.value).includes('ty_old')) problems.push(`.tmp 目录被当成分类：types=${JSON.stringify(typeIdsOf(read.value))}`)
    }

    // manifest 丢失 → 重建也不能把 .tmp 里的行/分类捡回来。
    fs.unlinkSync(manifestPathOf(dir))
    clearStoreReadCache()
    const rebuilt = attempt(() => readStore(dir))
    if (rebuilt.error !== null) problems.push(`manifest 丢失后重建读失败：${errorText(rebuilt.error)}`)
    else {
      if (JSON.stringify(idsOf(rebuilt.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`重建后读回 ids=${JSON.stringify(idsOf(rebuilt.value))}（应 ex_a/ex_b）`)
      }
      if (typeIdsOf(rebuilt.value).includes('ty_old')) problems.push(`重建把 .tmp 目录恢复成幽灵分类 ty_old`)
    }

    // 全量写 + 局部写（engram_record）都不得动 .tmp 目录。
    const fullWrite = attempt(() => writeStore(dir, { version: 1, types: DEV, experiences: [devRow('ex_a', 'A族')] }))
    if (fullWrite.error !== null) problems.push(`全量写失败：${errorText(fullWrite.error)}`)
    const record = recordOf(dir)
    const recorded = attempt(() => record({ intent: '新意图', action: '新做法', typeName: '开发' }))
    if (recorded.error !== null) problems.push(`engram_record 失败：${errorText(recorded.error)}`)
    const after = attempt(() => readStore(dir))
    if (after.error !== null) problems.push(`写后读失败：${errorText(after.error)}`)
    else {
      const ids = idsOf(after.value)
      if (ids.length !== 2 || !ids.includes('ex_a') || ids.includes('ex_b')) {
        problems.push(`写后读回 ids=${JSON.stringify(ids)}（应 ex_a + 一条新记录，ex_b 已被全量写删除）`)
      }
      if (typeIdsOf(after.value).includes('ty_old')) problems.push(`写后 .tmp 目录被登记成分类 ty_old`)
    }
    if (!fs.existsSync(junkDir)) problems.push('写路径把 .tmp 目录删掉了')
    else if (hasTreeDiff(treeDiff(junkBefore, snapshotTree(junkDir)))) {
      problems.push(`写路径改写了 .tmp 目录内容：${JSON.stringify(treeDiff(junkBefore, snapshotTree(junkDir)))}`)
    }
    const leftovers = leftoverEntries(dir).filter((entry) => entry.rel !== `${LIBRARY_DIR}/ty_old.tmp`)
    if (leftovers.length > 0) problems.push(`残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `D1 .tmp 目录问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// E. 迁移源 buckets 中混入目录名
// ─────────────────────────────────────────────────────────────────────────────

test('E1 [缺陷] 迁移源 buckets 混入形如 ty_*.N.jsonl 的目录：非普通文件不是分片，库必须仍可读、迁移可完成、目录原样', { timeout: 180000 }, () => {
  const dir = seedLegacyShards([devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'e1-')
  const problems = []
  try {
    const buckets = path.join(dir, 'buckets')
    const strayDir = path.join(buckets, 'ty_dev.9.jsonl')
    fs.mkdirSync(strayDir, { recursive: true })
    fs.writeFileSync(path.join(strayDir, 'inner.jsonl'), `${JSON.stringify(devRow('ex_junk', 'A族'))}\n`)
    const strayBefore = snapshotTree(strayDir)
    clearStoreReadCache()

    const read = attempt(() => readStore(dir))
    if (read.error !== null) {
      problems.push(`buckets 下一个未登记的目录名让整库读失败（非普通文件不是分片，应跳过）：${errorText(read.error)}`)
      // 迁移的第一步也是「读旧桶」：同一个目录会把旧 buckets→分族迁移一起卡死。
      const next = { version: 1, types: DEV, experiences: [devRow('ex_a', 'A族'), devRow('ex_b', 'A族')] }
      const blocked = attempt(() => writeStore(dir, next, { layout: FAMILY_LAYOUT }))
      if (blocked.error !== null) problems.push(`旧 buckets→分族迁移被同一个目录卡死：${errorText(blocked.error)}`)
      const manifestAfterAttempt = attempt(() => readJson(manifestPathOf(dir)))
      if (manifestAfterAttempt.error === null && manifestAfterAttempt.value.layout === FAMILY_LAYOUT) {
        problems.push('失败的迁移把 manifest.layout 切到了 family')
      }
    } else {
      if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`读回 ids=${JSON.stringify(idsOf(read.value))}（应 ex_a/ex_b，目录里的行不得读入）`)
      }
      // 旧 buckets → 分族迁移（R11 同口径：读旧布局 → 写 layout:family）
      const base = read.value
      const next = { ...base, experiences: base.experiences.map((row) => ({ ...row, family: 'A族' })) }
      const migrated = attempt(() => writeStore(dir, next, { layout: FAMILY_LAYOUT }))
      if (migrated.error !== null) problems.push(`旧 buckets→分族迁移失败：${errorText(migrated.error)}`)
      else {
        const manifest = attempt(() => readJson(manifestPathOf(dir)))
        if (manifest.error !== null) problems.push(`迁移后 manifest 不可解析：${errorText(manifest.error)}`)
        else if (manifest.value.layout !== FAMILY_LAYOUT) problems.push(`迁移后 manifest.layout=${String(manifest.value.layout)}（应 family）`)
        const readFinal = attempt(() => readStore(dir))
        if (readFinal.error !== null) problems.push(`迁移成功后读失败：${errorText(readFinal.error)}`)
        else if (JSON.stringify(idsOf(readFinal.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
          problems.push(`迁移后读回 ids=${JSON.stringify(idsOf(readFinal.value))}（应 ex_a/ex_b）`)
        }
        const familyFiles = familyJsonlFiles(dir)
        if (familyFiles.length !== 1) problems.push(`迁移后 library 族文件=${JSON.stringify(familyFiles)}（应 1 个）`)
      }
    }

    if (!fs.existsSync(strayDir)) problems.push('未登记的目录被当成陈旧分片删掉了')
    else {
      let stat = null
      try { stat = fs.lstatSync(strayDir) } catch { stat = null }
      if (stat === null || !stat.isDirectory()) problems.push('未登记的目录被改名/替换了')
      else {
        const strayDiff = treeDiff(strayBefore, snapshotTree(strayDir))
        if (hasTreeDiff(strayDiff)) problems.push(`未登记的目录内容被改写：${JSON.stringify(strayDiff)}`)
      }
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `E1 迁移源 buckets 混入目录名问题：\n- ${problems.join('\n- ')}`)
})

test('E2 manifest 登记的 bucket 被同名目录占位：必须拒绝，不得少读', { timeout: 120000 }, () => {
  const dir = seedLegacyShards([devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'e2-')
  const problems = []
  try {
    const manifest = readJson(manifestPathOf(dir))
    if (!Array.isArray(manifest.buckets) || manifest.buckets.length === 0) throw new Error('前置失败：manifest 没有 buckets')
    const rel = String(manifest.buckets[0].file)
    const bucketPath = path.join(dir, rel)
    fs.rmSync(bucketPath, { force: true })
    fs.mkdirSync(bucketPath, { recursive: true })
    fs.writeFileSync(path.join(bucketPath, 'inner.jsonl'), `${JSON.stringify(devRow('ex_junk', 'A族'))}\n`)
    clearStoreReadCache()

    const read = attempt(() => readStore(dir))
    if (read.error === null) {
      problems.push(`登记的分片被目录占位时读却成功了（应拒绝）：ids=${JSON.stringify(idsOf(read.value))}`)
      if (idsOf(read.value).length !== 2) problems.push(`读少行了：${JSON.stringify(idsOf(read.value))}（应 2 行）`)
    } else if (!/EISDIR|读取失败|不是普通文件|分片/u.test(errorText(read.error))) {
      problems.push(`拒绝原因不像「登记的分片不可读」：${errorText(read.error)}`)
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `E2 已登记 bucket 被目录占位问题：\n- ${problems.join('\n- ')}`)
})
