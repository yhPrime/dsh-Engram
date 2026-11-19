/**
 * 0.27.0 P0 分族存储 —— R14 白盒（新角度）
 *
 * 本轮四个角度，与 R1~R13 已打过的一侧不重复：
 *   A. **冲突桶「按 file 锚定之后」count/hash/bytes 的三向交叉**：
 *      R12-C1/C2/C3 打的是「冲突桶的 _index 声明一致 / 未登记」两端；R13-A1 打的是
 *      「hash 一致而 bytes 陈旧 / bytes 巧合一致而 hash 不符」；这里补三个「只其一相同」的交叉：
 *      - 只 count 同：索引声明了另一份同 count 内容（manifest 与磁盘一致时读不得跟着索引跑；
 *        磁盘就是索引内容时必须按已提交重建）；
 *      - 只 bytes 同：等长内容替换（hash 变、长度不变）——已提交则接受，未提交必须拒绝；
 *      - 只 hash 同：hash 证明内容，bytes/count 只是可重算的元数据——bytes 陈旧不得拒读/拒自愈。
 *   B. **混合冲突里「增长 + 缩族 + 篡改」三类桶并存**：
 *      - B1 三桶同分类/跨分类、manifest.buckets 顺序三种排列：无已提交证据的篡改桶必须拒绝、零写盘，
 *        且不得因「先碰到缩族」就跳过篡改桶；
 *      - B2 三桶都已提交（增长已落 _index 前缀 / 缩族已提交 / 同 count 替换已提交）：接受并收敛；
 *      - B3 [缺陷] 合法增长（manifest 前缀 hash 已证明）撞上别的分类的已提交替换时，增长桶被
 *        整文件 hash 误判为冲突桶；它自己的分类 `_index` 缺失（R11-D2 已明确「外部追加按已提交增长
 *        自愈」）就让整库拒绝自愈——与 R11-D2 / R12-C1 的口径矛盾。
 *   C. **junction 分类目录的写路径 + manifest 在位/丢失组合**：
 *      R13-A2 只打了「manifest 有桶 → 读自愈先把链接清掉再写」；这里补两个缺口：
 *      - C1 空分类目录被换成指向库外的 junction、manifest 在位但没有该分类的桶（读侧不会触发重建）
 *        → 写路径没有做「分类目录必须是库内真实目录」的核对，会穿透链接把数据写进库外，随后读不回；
 *      - C2 manifest 丢失时同一条链接必须只被「清理链接」、绝不写穿库外，且写后可读。
 *   D. **折叠与显式 outcome 的同号/异号矩阵**：
 *      - D1 [缺陷] 显式 outcome 的另一条入口（verdict 回填）没有「先折叠超窗事件、再换基准」：
 *        过期的 hurt/helped 仍留在 feedback_log，并被叠加到新基准上，回执/落盘/再读一起错；
 *      - D2 重记侧矩阵（折叠后基准与 outcome 同号/异号）与「新鲜日志」对照：回执-落盘-再读一致。
 *
 * 约定：带 `[缺陷]` 的用例按**应有行为**断言，在 HEAD 上失败即为缺陷证据；
 * 不带标记的用例是回归守卫，必须绿。
 *
 * 安全：所有数据目录都建在 os.tmpdir()，用例结束即删；不碰真实经验库，不改仓库内文件。
 * 不注入故障、不 chmod；只做文件级改写与目录链接（模拟外部篡改 / 用户的 junction 存储配置）。
 *
 * Run: node --test kernel/tests/iter-0270-r14-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  applyFeedback,
  readStore,
  resolveVerdicts,
  upsertExperience,
  writeStore,
} from '../store.js'
import { abstractState } from '../kernel.js'
import { FAMILY_LAYOUT, bucketTextOf, contentHash, familyRelPath } from '../shard-store.js'

const TS = '2026-01-01T00:00:00.000Z'
const TYPE_ID = 'ty_dev'
const TYPES = [{ id: TYPE_ID, name: '开发' }]
const DAY = 24 * 60 * 60 * 1000

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r14-${prefix}-`))
}

/** 删目录：遇到的链接只摘链接本身，绝不顺着链接删目标（测试里的 junction 可能指向库外）。 */
function removeDir(dir) {
  const walk = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names) {
      const full = path.join(current, name)
      let stat = null
      try { stat = fs.lstatSync(full) } catch { continue }
      if (stat.isSymbolicLink()) {
        try { fs.rmSync(full, { force: true }) } catch { try { fs.unlinkSync(full) } catch { /* 忽略 */ } }
        continue
      }
      if (stat.isDirectory()) walk(full)
      else { try { fs.chmodSync(full, 0o666) } catch { /* 忽略 */ } }
    }
  }
  try { walk(dir) } catch { /* 忽略 */ }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

function row(id, family, extra = {}) {
  const intent = extra.intent === undefined ? `intent-${id}` : extra.intent
  const action = extra.action === undefined ? `action-${id}` : extra.action
  return {
    id,
    typeId: TYPE_ID,
    typeName: '开发',
    family,
    intent,
    action,
    state: abstractState(intent, action),
    context: ['R14', family],
    ts: TS,
    lastSeenAt: TS,
    hits: 1,
    outcome: 'success',
    G: 0.5,
    ...extra,
  }
}

function typedRow(id, typeId, family, extra = {}) {
  return row(id, family, { typeId, typeName: typeId, ...extra })
}

/** 目录树逐字节快照：`rel/` → 'DIR'，`rel@` → 'LINK:<target>'，普通文件 → base64(字节)。 */
function snapshot(dir) {
  const out = new Map()
  const walk = (rel) => {
    const full = path.join(dir, rel)
    let names = []
    try { names = fs.readdirSync(full).sort() } catch { return }
    for (const name of names) {
      const childRel = rel === '' ? name : `${rel}/${name}`
      const child = path.join(dir, childRel)
      let stat = null
      try { stat = fs.lstatSync(child) } catch { out.set(childRel, 'UNREADABLE'); continue }
      if (stat.isSymbolicLink()) {
        let target = ''
        try { target = fs.readlinkSync(child) } catch { target = '?' }
        out.set(`${childRel}@`, `LINK:${target}`)
        continue
      }
      if (stat.isDirectory()) {
        out.set(`${childRel}/`, 'DIR')
        walk(childRel)
      } else {
        out.set(childRel, fs.readFileSync(child).toString('base64'))
      }
    }
  }
  walk('')
  return out
}

function diffSnapshot(before, after) {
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

function hasDiff(before, after) {
  const diff = diffSnapshot(before, after)
  return diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0
}

function describeDiff(before, after) {
  const diff = diffSnapshot(before, after)
  return `新增=${JSON.stringify(diff.added)} 删除=${JSON.stringify(diff.removed)} 改动=${JSON.stringify(diff.changed)}`
}

function seed(dir, experiences, types = TYPES) {
  writeStore(dir, { version: 1, types, experiences }, { layout: FAMILY_LAYOUT })
}

function manifestPathOf(dir) {
  return path.join(dir, 'manifest.json')
}

function readManifestJson(dir) {
  return JSON.parse(fs.readFileSync(manifestPathOf(dir), 'utf8'))
}

function typeDirOf(dir, typeId = TYPE_ID) {
  return path.join(dir, 'library', typeId)
}

function indexOf(dir, typeId = TYPE_ID) {
  return JSON.parse(fs.readFileSync(path.join(typeDirOf(dir, typeId), '_index.json'), 'utf8'))
}

function writeIndexOf(dir, index, typeId = TYPE_ID) {
  fs.writeFileSync(path.join(typeDirOf(dir, typeId), '_index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
}

function familyFileOf(dir, family, typeId = TYPE_ID) {
  return path.join(dir, familyRelPath(typeId, family))
}

function familyEntryOf(dir, family, typeId = TYPE_ID) {
  const base = path.basename(familyRelPath(typeId, family))
  return (indexOf(dir, typeId).families || []).find((item) => path.basename(String(item.file || '')) === base)
}

function patchFamilyEntry(dir, family, mutate, typeId = TYPE_ID) {
  const index = indexOf(dir, typeId)
  const base = path.basename(familyRelPath(typeId, family))
  const entry = (index.families || []).find((item) => path.basename(String(item.file || '')) === base)
  if (entry === undefined) throw new Error(`前置失败：${typeId}/_index.json 没有登记族 ${family}`)
  mutate(entry, index)
  writeIndexOf(dir, index, typeId)
}

function rowsOfDiskFile(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
}

function countLines(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').length
}

function summaryOf(store) {
  return (store && Array.isArray(store.experiences) ? store.experiences : [])
    .map((item) => `${item.id}:${item.intent}`)
    .sort()
}

function idsOf(store) {
  return (store && Array.isArray(store.experiences) ? store.experiences : [])
    .map((item) => String(item.id)).sort()
}

function readOrError(dir) {
  try {
    return { store: readStore(dir), error: null }
  } catch (error) {
    return { store: null, error }
  }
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

/** 建目录链接（Windows junction / POSIX dir link）；环境不支持时返回 false，由用例 skip。 */
function makeDirLink(target, link) {
  for (const type of ['junction', 'dir']) {
    try {
      fs.symlinkSync(path.resolve(target), link, type)
      return true
    } catch {
      // 换下一种类型
    }
  }
  return false
}

/** 从落盘的 library/ 里按 id 找原始行（不跟随链接目录，避免读库外）。 */
function rawRowOf(dir, id) {
  const root = path.join(dir, 'library')
  let types = []
  try { types = fs.readdirSync(root) } catch { return undefined }
  for (const typeId of types) {
    const typeDir = path.join(root, typeId)
    let stat = null
    try { stat = fs.lstatSync(typeDir) } catch { continue }
    if (!stat.isDirectory()) continue
    let names = []
    try { names = fs.readdirSync(typeDir) } catch { continue }
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.jsonl')) continue
      const file = path.join(typeDir, name)
      let fileStat = null
      try { fileStat = fs.lstatSync(file) } catch { continue }
      if (!fileStat.isFile()) continue
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (line.trim() === '') continue
        let item = null
        try { item = JSON.parse(line) } catch { continue }
        if (item !== null && typeof item === 'object' && String(item.id) === String(id)) return item
      }
    }
  }
  return undefined
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 冲突桶按 file 锚定后的 count/hash/bytes 三向交叉
// ─────────────────────────────────────────────────────────────────────────────

/** 只 count 同（索引声明另一份同 count 内容，磁盘仍与 manifest 一致）：索引只是陈旧证据，读不得跟着跑/写盘。 */
function runOnlyCountSameStaleIndex(dir) {
  const problems = []
  seed(dir, [row('a1', 'fa'), row('a2', 'fa')])
  const file = familyFileOf(dir, 'fa')
  const other = bucketTextOf(rowsOfDiskFile(file).map((item) => ({ ...item, intent: `OTHER-${item.id}` })))
  patchFamilyEntry(dir, 'fa', (entry) => {
    entry.hash = contentHash(other)
    entry.bytes = Buffer.byteLength(other, 'utf8')
  })
  const before = snapshot(dir)
  const { store, error } = readOrError(dir)
  if (error !== null) {
    problems.push(`manifest 与磁盘一致、只有 _index 声明了另一份同 count 内容时读库抛错：${error.message}`)
  } else {
    const got = summaryOf(store)
    const expected = ['a1:intent-a1', 'a2:intent-a2']
    if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`读回 ${JSON.stringify(got)}，期望 ${JSON.stringify(expected)}（陈旧索引不得改写读结果）`)
  }
  if (!sameSnapshotOrFalse(before, dir)) problems.push(`陈旧索引被读路径写盘/自愈：${describeDiff(before, snapshot(dir))}`)
  return problems
}

/** 只 count 同（磁盘就是索引内容）：内容已提交，必须接受并收敛。 */
function runOnlyCountSameCommitted(dir) {
  const problems = []
  seed(dir, [row('a1', 'fa'), row('a2', 'fa')])
  const file = familyFileOf(dir, 'fa')
  const text = bucketTextOf(rowsOfDiskFile(file).map((item) => ({ ...item, intent: `COMMITTED-${item.id}` })))
  fs.writeFileSync(file, text, 'utf8')
  patchFamilyEntry(dir, 'fa', (entry) => {
    entry.hash = contentHash(text)
    entry.bytes = Buffer.byteLength(text, 'utf8')
  })
  return checkCommittedConvergence(dir, 'fa', text, ['a1:COMMITTED-a1', 'a2:COMMITTED-a2'], problems)
}

/** 只 bytes 同（等长内容替换 + 索引已提交）：长度巧合不是问题，hash 证明内容即可。 */
function runOnlyBytesSameCommitted(dir) {
  const problems = []
  seed(dir, [row('a1', 'fa'), row('a2', 'fa')])
  const file = familyFileOf(dir, 'fa')
  const original = fs.readFileSync(file, 'utf8')
  const text = bucketTextOf(rowsOfDiskFile(file).map((item) => ({ ...item, intent: item.intent.replace(/^intent-a/u, 'intent-b') })))
  if (Buffer.byteLength(text, 'utf8') !== Buffer.byteLength(original, 'utf8')) {
    problems.push('前置失败：等长改写夹具没有保持字节长度')
    return problems
  }
  fs.writeFileSync(file, text, 'utf8')
  patchFamilyEntry(dir, 'fa', (entry) => {
    entry.hash = contentHash(text)
    entry.bytes = Buffer.byteLength(text, 'utf8')
  })
  return checkCommittedConvergence(dir, 'fa', text, ['a1:intent-b1', 'a2:intent-b2'], problems)
}

/** 只 bytes 同（等长内容替换 + 索引仍旧）：长度巧合不能洗白同 count 篡改，必须拒绝、零写盘。 */
function runOnlyBytesSameUncommitted(dir) {
  const problems = []
  seed(dir, [row('a1', 'fa'), row('a2', 'fa')])
  const file = familyFileOf(dir, 'fa')
  const original = fs.readFileSync(file, 'utf8')
  const text = bucketTextOf(rowsOfDiskFile(file).map((item) => ({ ...item, intent: item.intent.replace(/^intent-a/u, 'intent-b') })))
  if (Buffer.byteLength(text, 'utf8') !== Buffer.byteLength(original, 'utf8')) {
    problems.push('前置失败：等长改写夹具没有保持字节长度')
    return problems
  }
  fs.writeFileSync(file, text, 'utf8')
  const before = snapshot(dir)
  const { store, error } = readOrError(dir)
  if (error === null) {
    problems.push(`等长内容替换（_index 仍是旧 hash、bytes 恰好相等）被接受：读回 ${JSON.stringify(summaryOf(store))}`)
  } else if (!/hash|声明|不一致|损坏|拒绝/u.test(errorText(error))) {
    problems.push(`拒绝了但报错没有点名 hash/声明冲突：${error.message}`)
  }
  if (!sameSnapshotOrFalse(before, dir)) problems.push(`拒绝路径改动了磁盘：${describeDiff(before, snapshot(dir))}`)
  return problems
}

/** 只 hash 同（manifest 的 bytes 陈旧/写坏，hash 与磁盘一致）：bytes 是可重算元数据，必须接受并收敛。 */
function runOnlyHashSameManifestBytesCorrupt(dir) {
  const problems = []
  seed(dir, [row('a1', 'fa'), row('a2', 'fa')])
  const manifest = readManifestJson(dir)
  manifest.buckets[0].bytes = 999999
  fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  const { store, error } = readOrError(dir)
  if (error !== null) {
    problems.push(`hash 与磁盘一致、只有 manifest.bytes 陈旧时拒绝自愈：${error.message}`)
    return problems
  }
  if (JSON.stringify(summaryOf(store)) !== JSON.stringify(['a1:intent-a1', 'a2:intent-a2'])) {
    problems.push(`读回 ${JSON.stringify(summaryOf(store))}（应 a1/a2）`)
  }
  // 自愈会把行归一化后重写，bytes 必须按**自愈后的磁盘事实**比。
  const diskText = fs.readFileSync(familyFileOf(dir, 'fa'), 'utf8')
  const diskBytes = Buffer.byteLength(diskText, 'utf8')
  const diskHash = contentHash(diskText)
  const bucket = readManifestJson(dir).buckets[0]
  if (Number(bucket.bytes) !== diskBytes) problems.push(`自愈后 manifest.bytes=${bucket.bytes}，期望 ${diskBytes}`)
  if (String(bucket.hash) !== diskHash) problems.push('自愈后 manifest.hash 与磁盘不一致')
  const entry = familyEntryOf(dir, 'fa')
  if (entry === undefined || Number(entry.bytes) !== diskBytes || String(entry.hash) !== diskHash) {
    problems.push('自愈后 _index 没有与磁盘同步')
  }
  const stable = snapshot(dir)
  try { readStore(dir) } catch (error2) { problems.push(`收敛后第二次读抛错：${error2.message}`) }
  if (!sameSnapshotOrFalse(stable, dir)) problems.push(`收敛后第二次读又写盘：${describeDiff(stable, snapshot(dir))}`)
  return problems
}

/** 只 hash 同（_index.bytes 写坏，manifest 与磁盘一致）：只读路径不得为了索引元数据写盘。 */
function runOnlyHashSameIndexBytesCorrupt(dir) {
  const problems = []
  seed(dir, [row('a1', 'fa'), row('a2', 'fa')])
  patchFamilyEntry(dir, 'fa', (entry) => { entry.bytes = 999999 })
  const before = snapshot(dir)
  const { store, error } = readOrError(dir)
  if (error !== null) problems.push(`_index.bytes 写坏（hash 正确）让读失败：${error.message}`)
  else if (JSON.stringify(summaryOf(store)) !== JSON.stringify(['a1:intent-a1', 'a2:intent-a2'])) {
    problems.push(`读回 ${JSON.stringify(summaryOf(store))}（应 a1/a2）`)
  }
  if (!sameSnapshotOrFalse(before, dir)) problems.push(`只读路径为索引元数据写盘：${describeDiff(before, snapshot(dir))}`)
  return problems
}

function sameSnapshotOrFalse(before, dir) {
  try {
    return !hasDiff(before, snapshot(dir))
  } catch {
    return false
  }
}

/** 已提交内容的自愈终态：读回、manifest/_index 三方向量一致、再读零写盘。 */
function checkCommittedConvergence(dir, family, text, expectedSummary, problems) {
  const { store, error } = readOrError(dir)
  if (error !== null) {
    problems.push(`已提交内容被拒绝：${error.message}`)
    return problems
  }
  const got = summaryOf(store)
  if (JSON.stringify(got) !== JSON.stringify(expectedSummary)) problems.push(`读回 ${JSON.stringify(got)}，期望 ${JSON.stringify(expectedSummary)}`)
  const diskText = fs.readFileSync(familyFileOf(dir, family), 'utf8')
  const diskHash = contentHash(diskText)
  const diskBytes = Buffer.byteLength(diskText, 'utf8')
  const bucket = readManifestJson(dir).buckets.find((item) => path.basename(String(item.file)) === path.basename(familyRelPath(TYPE_ID, family)))
  if (bucket === undefined || String(bucket.hash) !== diskHash || Number(bucket.bytes) !== diskBytes) {
    problems.push(`自愈后 manifest 没有收敛到磁盘实际内容（${bucket && bucket.hash} / ${bucket && bucket.bytes}）`)
  }
  const entry = familyEntryOf(dir, family)
  if (entry === undefined || String(entry.hash) !== diskHash || Number(entry.bytes) !== diskBytes || Number(entry.count) !== countLines(familyFileOf(dir, family))) {
    problems.push(`自愈后 _index 没有收敛到磁盘实际内容：${JSON.stringify(entry)}`)
  }
  if (diskText !== text && bucket !== undefined && String(bucket.hash) !== diskHash) problems.push('磁盘内容在自愈中被改写')
  const stable = snapshot(dir)
  const second = readOrError(dir)
  if (second.error !== null) problems.push(`收敛后第二次读抛错：${second.error.message}`)
  if (!sameSnapshotOrFalse(stable, dir)) problems.push(`收敛后第二次读仍在写盘：${describeDiff(stable, snapshot(dir))}`)
  return problems
}

test('R14-A1 冲突桶按 file 锚定后的 count/hash/bytes 三向交叉：只 count 同 / 只 bytes 同 / 只 hash 同的接受与拒绝边界', () => {
  const cases = [
    ['只count同-索引陈旧', 'a-count-stale', runOnlyCountSameStaleIndex],
    ['只count同-已提交', 'a-count-committed', runOnlyCountSameCommitted],
    ['只bytes同-已提交', 'a-bytes-committed', runOnlyBytesSameCommitted],
    ['只bytes同-未提交', 'a-bytes-uncommitted', runOnlyBytesSameUncommitted],
    ['只hash同-manifest-bytes坏', 'a-hash-manifest-bytes', runOnlyHashSameManifestBytesCorrupt],
    ['只hash同-索引bytes坏', 'a-hash-index-bytes', runOnlyHashSameIndexBytesCorrupt],
  ]
  const problems = []
  for (const [label, tag, run] of cases) {
    const dir = tempDir(tag)
    try {
      for (const problem of run(dir)) problems.push(`[${label}] ${problem}`)
    } finally {
      removeDir(dir)
    }
  }
  assert.deepEqual(problems, [])
})

// ─────────────────────────────────────────────────────────────────────────────
// B. 混合冲突：增长 + 缩族 + 篡改
// ─────────────────────────────────────────────────────────────────────────────

const THREE_TYPES = [
  { id: 'ty_a', name: '甲' },
  { id: 'ty_b', name: '乙' },
  { id: 'ty_c', name: '丙' },
]

function appendRow(dir, typeId, family, item) {
  const file = familyFileOf(dir, family, typeId)
  const rows = rowsOfDiskFile(file)
  rows.push(item)
  fs.writeFileSync(file, bucketTextOf(rows), 'utf8')
}

/** 合法已提交缩族：文件少一行，并把该族从 _index 同步成新 count/hash/bytes（模拟崩溃在 manifest 之前）。 */
function commitShrink(dir, typeId, family) {
  const file = familyFileOf(dir, family, typeId)
  const kept = rowsOfDiskFile(file).slice(0, 1)
  const text = bucketTextOf(kept)
  fs.writeFileSync(file, text, 'utf8')
  patchFamilyEntry(dir, family, (entry) => {
    entry.count = kept.length
    entry.hash = contentHash(text)
    entry.bytes = Buffer.byteLength(text, 'utf8')
  }, typeId)
  return text
}

/** 同 count 内容替换：`committed=false` 时同时把该族从 _index 删除（没有已提交证据）。 */
function replaceSameCount(dir, typeId, family, prefix, committed) {
  const file = familyFileOf(dir, family, typeId)
  const text = bucketTextOf(rowsOfDiskFile(file).map((item) => ({ ...item, intent: `${prefix}${item.id}` })))
  fs.writeFileSync(file, text, 'utf8')
  const base = path.basename(familyRelPath(typeId, family))
  if (committed) {
    patchFamilyEntry(dir, family, (entry) => {
      entry.hash = contentHash(text)
      entry.bytes = Buffer.byteLength(text, 'utf8')
    }, typeId)
  } else {
    const index = indexOf(dir, typeId)
    index.families = (index.families || []).filter((item) => path.basename(String(item.file || '')) !== base)
    index.total = index.families.reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    writeIndexOf(dir, index, typeId)
  }
  return text
}

function reorderBuckets(dir, order) {
  const manifest = readManifestJson(dir)
  manifest.buckets = [...manifest.buckets].sort((left, right) => (
    order.indexOf(path.basename(String(left.file))) - order.indexOf(path.basename(String(right.file)))
  ))
  fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

/** 三桶同分类、篡改桶未提交：三种 manifest 顺序都必须拒绝、零写盘。 */
function runThreeBucketsUndeclaredSameType(dir) {
  const problems = []
  seed(dir, [
    row('g1', 'fg'), row('g2', 'fg'),
    row('s1', 'fs'), row('s2', 'fs'),
    row('t1', 'ft'), row('t2', 'ft'),
  ])
  appendRow(dir, TYPE_ID, 'fg', row('g3', 'fg'))
  commitShrink(dir, TYPE_ID, 'fs')
  replaceSameCount(dir, TYPE_ID, 'ft', 'TAMPERED-', false)
  const names = ['fg', 'fs', 'ft'].map((family) => path.basename(familyRelPath(TYPE_ID, family)))
  const orders = [
    ['原序', names],
    ['逆序', [...names].reverse()],
    ['篡改在前', [names[2], names[0], names[1]]],
  ]
  for (const [label, order] of orders) {
    reorderBuckets(dir, order)
    const before = snapshot(dir)
    const { error } = readOrError(dir)
    if (error === null) {
      problems.push(`[${label}] 同分类三桶（增长+已提交缩族+未提交篡改）被静默接受`)
    } else if (!/hash|声明|count|不一致|损坏|拒绝/u.test(errorText(error))) {
      problems.push(`[${label}] 拒绝了但报错没有点名声明冲突：${error.message}`)
    }
    if (!sameSnapshotOrFalse(before, dir)) problems.push(`[${label}] 拒绝路径改动了磁盘：${describeDiff(before, snapshot(dir))}`)
  }
  return problems
}

/** 三桶跨分类、篡改桶未提交：同样必须拒绝、零写盘。 */
function runThreeBucketsUndeclaredAcrossTypes(dir) {
  const problems = []
  seed(dir, [
    typedRow('g1', 'ty_a', 'fg'), typedRow('g2', 'ty_a', 'fg'),
    typedRow('s1', 'ty_b', 'fs'), typedRow('s2', 'ty_b', 'fs'),
    typedRow('t1', 'ty_c', 'ft'), typedRow('t2', 'ty_c', 'ft'),
  ], THREE_TYPES)
  appendRow(dir, 'ty_a', 'fg', typedRow('g3', 'ty_a', 'fg'))
  commitShrink(dir, 'ty_b', 'fs')
  replaceSameCount(dir, 'ty_c', 'ft', 'TAMPERED-', false)
  const before = snapshot(dir)
  const { error } = readOrError(dir)
  if (error === null) {
    problems.push('跨分类三桶（增长+已提交缩族+未提交篡改）被静默接受')
  } else if (!/hash|声明|count|不一致|损坏|拒绝/u.test(errorText(error))) {
    problems.push(`拒绝了但报错没有点名声明冲突：${error.message}`)
  }
  if (!sameSnapshotOrFalse(before, dir)) problems.push(`拒绝路径改动了磁盘：${describeDiff(before, snapshot(dir))}`)
  return problems
}

test('R14-B1 混合冲突（增长+缩族+篡改）里未提交的篡改桶：同分类/跨分类、manifest 三种顺序都必须拒绝且零写盘', () => {
  const dirSame = tempDir('b1-same-type')
  const dirMulti = tempDir('b1-multi-type')
  const problems = []
  try {
    for (const problem of runThreeBucketsUndeclaredSameType(dirSame)) problems.push(problem)
    for (const problem of runThreeBucketsUndeclaredAcrossTypes(dirMulti)) problems.push(`[跨分类] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirSame)
    removeDir(dirMulti)
  }
})

/** 三桶全部已提交（增长已落前缀、缩族已提交、同 count 替换已提交）：接受并收敛。 */
function runThreeBucketsAllCommitted(dir) {
  const problems = []
  seed(dir, [
    row('g1', 'fg'), row('g2', 'fg'),
    row('s1', 'fs'), row('s2', 'fs'),
    row('t1', 'ft'), row('t2', 'ft'),
  ])
  appendRow(dir, TYPE_ID, 'fg', row('g3', 'fg'))
  commitShrink(dir, TYPE_ID, 'fs')
  replaceSameCount(dir, TYPE_ID, 'ft', 'COMMITTED-', true)
  const { store, error } = readOrError(dir)
  if (error !== null) {
    problems.push(`三桶都已提交时读库抛错：${error.message}`)
    return problems
  }
  const got = summaryOf(store)
  const expected = ['g1:intent-g1', 'g2:intent-g2', 'g3:intent-g3', 's1:intent-s1', 't1:COMMITTED-t1', 't2:COMMITTED-t2']
  if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`读回 ${JSON.stringify(got)}，期望 ${JSON.stringify(expected)}`)
  const counts = readManifestJson(dir).buckets
    .map((bucket) => [path.basename(String(bucket.file)), Number(bucket.count)])
    .sort()
  const expectedCounts = ['fg', 'fs', 'ft'].map((family) => [path.basename(familyRelPath(TYPE_ID, family)), family === 'fg' ? 3 : family === 'fs' ? 1 : 2]).sort()
  if (JSON.stringify(counts) !== JSON.stringify(expectedCounts)) problems.push(`自愈后 manifest 计数 ${JSON.stringify(counts)}，期望 ${JSON.stringify(expectedCounts)}`)
  const stable = snapshot(dir)
  const second = readOrError(dir)
  if (second.error !== null) problems.push(`收敛后第二次读抛错：${second.error.message}`)
  if (!sameSnapshotOrFalse(stable, dir)) problems.push(`收敛后第二次读仍在写盘：${describeDiff(stable, snapshot(dir))}`)
  return problems
}

test('R14-B2 混合冲突（增长+缩族+同 count 替换）三桶都已提交：接受、计数正确、二次读零写盘', () => {
  const dir = tempDir('b2-all-committed')
  const problems = []
  try {
    for (const problem of runThreeBucketsAllCommitted(dir)) problems.push(problem)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

/**
 * [缺陷] 合法增长（manifest 前缀 hash 与磁盘前 declared 行一致、只是尾部多了外部追加行）落在 ty_a；
 * 同时 ty_c 有一个「同 count 内容替换已提交」（_index 已同步）。ty_a 的 `_index.json` 缺失。
 *
 * 口径（R11-D2）：外部追加 + `_index` 缺失按已提交增长自愈；R12-C1：冲突桶只核对「实际 hash 与
 * manifest 不符」的分类，无关分类缺 `_index` 不得连坐。这里 ty_a 的增长由 manifest 自己的前缀 hash
 * 证明（assertFamilyBucketsIntact 已核对过），不应再要求它的 `_index`；整库必须能读、且读回追加行。
 * HEAD 把「整文件 hash 与 manifest 不同」的增长桶也塞进 offenders，于是缺 `_index` 就整体拒绝。
 */
function runGrowthMissingIndexBlocked(dir) {
  const problems = []
  seed(dir, [
    typedRow('g1', 'ty_a', 'fg'), typedRow('g2', 'ty_a', 'fg'),
    typedRow('c1', 'ty_c', 'fc'), typedRow('c2', 'ty_c', 'fc'),
  ], THREE_TYPES)
  appendRow(dir, 'ty_a', 'fg', typedRow('g3', 'ty_a', 'fg'))
  replaceSameCount(dir, 'ty_c', 'fc', 'COMMITTED-', true)
  const indexFile = path.join(typeDirOf(dir, 'ty_a'), '_index.json')
  const savedIndex = fs.readFileSync(indexFile)
  fs.rmSync(indexFile)
  const before = snapshot(dir)
  const { store, error } = readOrError(dir)
  const expected = ['c1:COMMITTED-c1', 'c2:COMMITTED-c2', 'g1:intent-g1', 'g2:intent-g2', 'g3:intent-g3']
  if (error !== null) {
    problems.push(
      `合法增长（manifest 前缀 hash 一致，尾部外部追加 1 行）只因 ty_a 的 _index.json 缺失，就被当成冲突桶、`
      + `整库拒绝自愈：${error.message}；同一份磁盘在其它分类没有冲突时（R11-D2）可读，`
      + '而这里另一个分类的「已提交替换」本应只核对它自己的 _index（R12-C1）',
    )
    if (!sameSnapshotOrFalse(before, dir)) problems.push(`拒绝路径改动了磁盘：${describeDiff(before, snapshot(dir))}`)
    // 证据：把索引放回去，同一份磁盘立刻可读——说明拒绝只是「增长桶 + 缺索引」的连坐。
    fs.writeFileSync(indexFile, savedIndex)
    const retry = readOrError(dir)
    if (retry.error === null) {
      problems.push(`（证据）恢复 ty_a/_index.json 后同一份磁盘可读回 ${JSON.stringify(summaryOf(retry.store))}；拒绝不是内容损坏导致的`)
    } else {
      problems.push(`（补充）恢复 ty_a/_index.json 后仍失败：${retry.error.message}`)
    }
    return problems
  }
  const got = summaryOf(store)
  if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`读回 ${JSON.stringify(got)}，期望 ${JSON.stringify(expected)}`)
  const stable = snapshot(dir)
  const second = readOrError(dir)
  if (second.error !== null) problems.push(`收敛后第二次读抛错：${second.error.message}`)
  if (!sameSnapshotOrFalse(stable, dir)) problems.push(`收敛后第二次读仍在写盘：${describeDiff(stable, snapshot(dir))}`)
  return problems
}

test('R14-B3 [缺陷] 合法增长撞上别的分类的已提交替换：增长桶不得因本分类 `_index` 缺失被当成冲突桶连坐拒绝整库', () => {
  const dir = tempDir('b3-growth-missing-index')
  const problems = []
  try {
    for (const problem of runGrowthMissingIndexBlocked(dir)) problems.push(problem)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// C. junction 分类目录的写路径 × manifest 在位/丢失
// ─────────────────────────────────────────────────────────────────────────────

/**
 * [缺陷] 空分类目录被换成指向库外的 junction，manifest 在位且没有该分类的桶（正常空库形态）：
 * readManifest 认为「manifest 与磁盘一致」（扫描跳过库外链接），于是写路径直接进入 writeFamilyShards，
 * 而 writeFamilyShards 不做「分类目录必须是库内真实目录」的核对，把族文件/_index/_type 写进库外；
 * 随后任何一次读都看不到这条记录（读侧跳过链接），manifest 被清空、链接被摘掉。
 *
 * 应有行为（R13-A2 同口径）：写要么明确拒绝且库外零改动，要么成功且写进去的记录必须读得回来；
 * 不允许「报成功、写库外、读不回」。
 */
function runEmptyTypeJunctionWriteThrough(dir, outside) {
  const problems = []
  seed(dir, [])
  const typeDir = typeDirOf(dir)
  if (!fs.existsSync(typeDir)) {
    problems.push('前置失败：空分类目录没有被创建（档案柜口径）')
    return problems
  }
  fs.rmSync(typeDir, { recursive: true, force: true })
  if (!makeDirLink(outside, typeDir)) return { skipped: true, problems }
  const outsideBefore = snapshot(outside)
  const write = attempt(() => writeStore(dir, { version: 1, types: TYPES, experiences: [row('n1', 'fa')] }))
  if (write.error !== null) {
    // 显式拒绝是允许的；但库外必须零改动。
    if (!sameSnapshotOrFalse(outsideBefore, outside)) {
      problems.push(`写失败路径改动了库外目录：${describeDiff(outsideBefore, snapshot(outside))}`)
    }
    return problems
  }
  if (!sameSnapshotOrFalse(outsideBefore, outside)) {
    problems.push(
      `写路径穿透「空分类目录 → 库外 junction」，把记录写进了库外：${describeDiff(outsideBefore, snapshot(outside))}；`
      + '分类目录必须是库内真实目录（R13 口径），写不得改动库外文件',
    )
  }
  const read = readOrError(dir)
  if (read.error !== null) {
    problems.push(`写返回成功但紧随其后的读抛错：${read.error.message}`)
  } else if (!idsOf(read.store).includes('n1')) {
    problems.push(`写返回成功但读不回刚写的 n1（写后 ids=${JSON.stringify(idsOf(read.store))}）—— 静默丢行`)
  }
  return problems
}

/** manifest 丢失 + junction 分类目录：链接会被读自愈清掉，写必须落在库内、库外零改动、写后可读。 */
function runJunctionWithManifestLost(dir, outside, label) {
  const problems = []
  seed(dir, [])
  const typeDir = typeDirOf(dir)
  fs.rmSync(typeDir, { recursive: true, force: true })
  if (!makeDirLink(outside, typeDir)) return { skipped: true, problems }
  fs.rmSync(manifestPathOf(dir))
  const outsideBefore = snapshot(outside)
  const write = attempt(() => writeStore(dir, { version: 1, types: TYPES, experiences: [row('n1', 'fa')] }))
  if (write.error !== null) {
    problems.push(`[${label}] manifest 丢失时写库抛错：${write.error.message}`)
    return problems
  }
  if (!sameSnapshotOrFalse(outsideBefore, outside)) {
    problems.push(`[${label}] manifest 丢失时写路径改动了库外目录：${describeDiff(outsideBefore, snapshot(outside))}`)
  }
  const read = readOrError(dir)
  if (read.error !== null) problems.push(`[${label}] 写后读抛错：${read.error.message}`)
  else if (JSON.stringify(idsOf(read.store)) !== JSON.stringify(['n1'])) {
    problems.push(`[${label}] 写后读回 ids=${JSON.stringify(idsOf(read.store))}（应 n1）`)
  }
  let typeStat = null
  try { typeStat = fs.lstatSync(typeDir) } catch { typeStat = null }
  if (typeStat === null || !typeStat.isDirectory() || typeStat.isSymbolicLink()) {
    problems.push(`[${label}] 写后分类目录不是库内真实目录（lstat: ${typeStat === null ? 'missing' : `isDir=${typeStat.isDirectory()} isLink=${typeStat.isSymbolicLink()}`}）`)
  }
  return problems
}

function makeOutsideCategoryCopy(family = 'fa') {
  const src = tempDir('c2-src')
  const outside = tempDir('c2-outside')
  try {
    seed(src, [row('x1', family), row('x2', family)])
    fs.cpSync(typeDirOf(src), outside, { recursive: true })
  } finally {
    removeDir(src)
  }
  return outside
}

test('R14-C1 [缺陷] 空分类目录被换成指向库外的 junction 且 manifest 在位：写路径穿透链接写库外、随后读不回刚写的记录', (t) => {
  const dir = tempDir('c1-empty-junction')
  const outside = tempDir('c1-outside')
  const problems = []
  try {
    const result = runEmptyTypeJunctionWriteThrough(dir, outside)
    if (result && result.skipped) {
      t.skip('当前环境不允许创建目录链接/junction')
      return
    }
    if (result) for (const problem of result.problems || result) problems.push(problem)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
    removeDir(outside)
  }
})

test('R14-C2 junction 分类目录 + manifest 丢失：只清链接、不写穿库外，写后可读（空/非空库外两种）', (t) => {
  const dirEmpty = tempDir('c2-manifest-lost-empty')
  const outsideEmpty = tempDir('c2-outside-empty')
  const dirFilled = tempDir('c2-manifest-lost-filled')
  const outsideFilled = makeOutsideCategoryCopy()
  const problems = []
  try {
    const emptyResult = runJunctionWithManifestLost(dirEmpty, outsideEmpty, '库外为空')
    if (emptyResult.skipped) {
      t.skip('当前环境不允许创建目录链接/junction')
      return
    }
    for (const problem of emptyResult.problems || emptyResult) problems.push(problem)
    const filledResult = runJunctionWithManifestLost(dirFilled, outsideFilled, '库外已有分类副本')
    if (filledResult.skipped) {
      t.skip('当前环境不允许创建目录链接/junction')
      return
    }
    for (const problem of filledResult.problems || filledResult) problems.push(problem)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirEmpty)
    removeDir(outsideEmpty)
    removeDir(dirFilled)
    removeDir(outsideFilled)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// D. 折叠 × 显式 outcome 的同号/异号矩阵
// ─────────────────────────────────────────────────────────────────────────────

const MATRIX_INTENT = 'R14 矩阵：折叠与显式 outcome 同号异号'
const MATRIX_ACTION = 'R14 同一动作族'

function seedFamilyStore(dir) {
  writeStore(dir, { version: 1, types: TYPES, experiences: [] }, { layout: FAMILY_LAYOUT })
}

function recordOnce(dir, outcome) {
  const store = readStore(dir)
  const receipt = upsertExperience(store, { intent: MATRIX_INTENT, action: MATRIX_ACTION, type: '开发', outcome })
  writeStore(dir, store)
  return receipt.experience.id
}

/**
 * 用 40/36 天前的反馈事件造「日志里全是超窗事件」的状态：
 * 每次 applyFeedback 都按当时的 now 折叠（当时都还没超窗），所以今天读回来日志里仍是两条过期事件。
 */
function backdatedFeedback(dir, id, result, times = 2) {
  const now = Date.now()
  for (let index = 0; index < times; index += 1) {
    const store = readStore(dir)
    applyFeedback(store, id, { result }, { now: new Date(now - 40 * DAY + index * 4 * DAY) })
    writeStore(dir, store)
  }
  return readStore(dir).experiences.find((item) => String(item.id) === String(id))
}

function explainG(row) {
  return JSON.stringify({
    G: row && row.G,
    GOutcome: row && row.GOutcome,
    GSource: row && row.GSource,
    log: Array.isArray(row && row.feedback_log) ? row.feedback_log.length : null,
    lastDecayedAt: row && row.lastDecayedAt,
    feedback: row && row.feedback,
  })
}

/**
 * [缺陷] verdict 回填是「显式 outcome 变更」的第二条写入口，必须和 upsert 重记一样
 * 「先折叠超窗事件、再换基准」（feedback-decay.test / R13 的修复口径）。
 * HEAD 的 resolveVerdicts 直接把 GOutcome 改成 scoreOf(outcome)，超窗事件既不移除也不折叠，
 * syncDerivedFeedback 又把它们重放到新基准上：同号时 G 回不到 outcome 分数，异号时被拖得更远。
 */
function runVerdictStaleFeedback(dir, outcome) {
  const problems = []
  seedFamilyStore(dir)
  const id = recordOnce(dir, 'success')
  const before = backdatedFeedback(dir, id, 'hurt')
  if (!before || (before.feedback_log || []).length !== 2) {
    problems.push('前置失败：没有造出「日志里有 2 条超窗 hurt」')
    return problems
  }
  const expectedBase = outcome === 'success' ? 0.8 : -0.6
  const store = readStore(dir)
  const results = resolveVerdicts(store, [{ id, outcome }])
  writeStore(dir, store)
  const raw = rawRowOf(dir, id)
  const reread = readStore(dir).experiences.find((item) => String(item.id) === String(id))
  if (raw === undefined || reread === undefined) {
    problems.push('落盘/再读找不到该行')
    return problems
  }
  if (results.length !== 1 || results[0].ok !== true) problems.push(`verdict 回填失败：${JSON.stringify(results)}`)
  if (typeof raw.lastDecayedAt !== 'string') {
    problems.push(`显式 outcome 换基准前没有折叠超窗事件（落盘缺 lastDecayedAt）`)
  }
  if ((raw.feedback_log || []).length !== 0) {
    problems.push(`超窗事件仍留在 feedback_log（${(raw.feedback_log || []).length} 条），会被叠加到新基准上`)
  }
  if (Number(raw.GOutcome) !== expectedBase) problems.push(`落盘 GOutcome=${raw.GOutcome}，期望 ${expectedBase}`)
  if (Number(raw.G) !== expectedBase) {
    problems.push(`落盘 G=${raw.G}，期望 ${expectedBase}（超窗事件折叠后不应再参与重放；实际 ${explainG(raw)}）`)
  }
  if (String(raw.GSource) !== 'outcome') problems.push(`落盘 GSource=${raw.GSource}，期望 outcome（只剩下已折叠的历史基准）`)
  if (Number(raw.feedback && raw.feedback.hurt) !== 2) {
    problems.push(`折叠丢了终身计数：feedback.hurt=${raw.feedback && raw.feedback.hurt}，期望 2`)
  }
  if (Number(results[0] && results[0].G) !== Number(raw.G)) {
    problems.push(`回执 G=${results[0] && results[0].G} 与落盘 G=${raw.G} 不一致`)
  }
  if (Number(reread.G) !== Number(raw.G) || Number(reread.GOutcome) !== Number(raw.GOutcome)) {
    problems.push(`再读与落盘不一致：再读 ${explainG(reread)}`)
  }
  return problems
}

test('R14-D1 [缺陷] 显式 outcome 回填（verdict）未先折叠超窗反馈：同号回不到 outcome 分、异号被过期事件拖更远，回执/落盘/再读一起错', () => {
  const dirSame = tempDir('d1-verdict-same-sign')
  const dirOpp = tempDir('d1-verdict-opposite-sign')
  const problems = []
  try {
    for (const problem of runVerdictStaleFeedback(dirSame, 'success')) problems.push(`[同号 success] ${problem}`)
    for (const problem of runVerdictStaleFeedback(dirOpp, 'failed')) problems.push(`[异号 failed] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirSame)
    removeDir(dirOpp)
  }
})

/** D2a：failed 行 + 两条超窗 hurt（折叠后基准仍为负 -0.831）+ 显式 failed（同号）→ 就地更新、基准 -0.6、日志折叠空。 */
function runRewriteFoldedNegativeSameOutcome(dir) {
  const problems = []
  seedFamilyStore(dir)
  const id = recordOnce(dir, 'failed')
  const before = backdatedFeedback(dir, id, 'hurt')
  if (!before || !(Number(before.GOutcome) === -0.6 && Number(before.G) < -0.6)) {
    problems.push(`前置失败：折叠前状态不对（${explainG(before)}）`)
    return problems
  }
  const store = readStore(dir)
  const receipt = upsertExperience(store, { intent: MATRIX_INTENT, action: MATRIX_ACTION, type: '开发', outcome: 'failed' })
  writeStore(dir, store)
  const raw = rawRowOf(dir, id)
  const reread = readStore(dir).experiences.find((item) => String(item.id) === String(id))
  if (receipt.action !== 'updated') problems.push(`同号重记应就地更新，action=${receipt.action}`)
  if (!raw) { problems.push('落盘找不到该行'); return problems }
  if (Number(raw.hits) !== 2) problems.push(`hits=${raw.hits}，期望 2`)
  if (Number(raw.GOutcome) !== -0.6) problems.push(`GOutcome=${raw.GOutcome}，期望 -0.6`)
  if (Number(raw.G) !== -0.6) problems.push(`G=${raw.G}，期望 -0.6（超窗 hurt 已折叠、不再重放）`)
  if ((raw.feedback_log || []).length !== 0) problems.push(`feedback_log=${(raw.feedback_log || []).length} 条，期望 0`)
  if (typeof raw.lastDecayedAt !== 'string') problems.push('折叠发生却没有 lastDecayedAt')
  if (Number(raw.feedback && raw.feedback.hurt) !== 2) problems.push(`终身计数 feedback.hurt=${raw.feedback && raw.feedback.hurt}，期望 2`)
  if (!sameFeedbackReceipt(raw, reread, receipt)) problems.push(`回执/落盘/再读不一致：${explainG(raw)}`)
  return problems
}

/** D2b：success 行折成负基准后，显式失败（与 outcome 反号）必须新开一条，原条保持原样（不退休）。 */
function runRewriteFoldedNegativeToFailed(dir) {
  const problems = []
  seedFamilyStore(dir)
  const id = recordOnce(dir, 'success')
  const before = backdatedFeedback(dir, id, 'hurt')
  if (!before || !(Number(before.G) < 0)) {
    problems.push(`前置失败：success 行两次 hurt 后基准应为负（${explainG(before)}）`)
    return problems
  }
  const oldRawBefore = rawRowOf(dir, id)
  const store = readStore(dir)
  const receipt = upsertExperience(store, { intent: MATRIX_INTENT, action: MATRIX_ACTION, type: '开发', outcome: 'failed' })
  writeStore(dir, store)
  const oldRaw = rawRowOf(dir, id)
  const all = readStore(dir).experiences
  if (receipt.action !== 'added') problems.push(`显式 outcome 与旧 outcome 反号时应新开一条，action=${receipt.action}`)
  if (all.length !== 2) problems.push(`应 2 条（旧 success + 新 failed），实际 ${all.length}：${JSON.stringify(summaryOf({ experiences: all }))}`)
  if (!oldRaw) problems.push('旧行落盘丢失')
  else {
    if (oldRaw.retired_at) problems.push(`旧 success 行被退休（${oldRaw.retired_reason}），显式失败不应动它`)
    if (Number(oldRaw.GOutcome) !== Number(oldRawBefore.GOutcome) || Number(oldRaw.G) !== Number(oldRawBefore.G)) {
      problems.push(`旧行被改写：写前 ${explainG(oldRawBefore)}，写后 ${explainG(oldRaw)}`)
    }
  }
  const fresh = all.find((item) => String(item.outcome) === 'failed')
  if (fresh === undefined) problems.push('找不到新 failed 行')
  else {
    if (Number(fresh.GOutcome) !== -0.6 || Number(fresh.G) !== -0.6) problems.push(`新行基准不是 -0.6：${explainG(fresh)}`)
    if ((fresh.feedback_log || []).length !== 0) problems.push('新行不该继承旧行的反馈日志')
  }
  if (!sameFeedbackReceipt(fresh && rawRowOf(dir, fresh.id), all.find((item) => fresh && String(item.id) === String(fresh.id)), receipt)) {
    problems.push('新行的回执/落盘/再读不一致')
  }
  return problems
}

/** D2c：failed 行折成正基准后，显式成功（与 outcome 反号）→ 新条 + 按负样本退休旧条。 */
function runRewriteFoldedPositiveToSuccess(dir) {
  const problems = []
  seedFamilyStore(dir)
  const id = recordOnce(dir, 'failed')
  const before = backdatedFeedback(dir, id, 'helped')
  if (!before || !(Number(before.G) > 0)) {
    problems.push(`前置失败：failed 行两次 helped 后基准应为正（${explainG(before)}）`)
    return problems
  }
  const store = readStore(dir)
  const receipt = upsertExperience(store, { intent: MATRIX_INTENT, action: MATRIX_ACTION, type: '开发', outcome: 'success' })
  writeStore(dir, store)
  const oldRaw = rawRowOf(dir, id)
  const all = readStore(dir).experiences
  if (receipt.action !== 'added') problems.push(`显式 outcome 与旧 outcome 反号时应新开一条，action=${receipt.action}`)
  if (!Array.isArray(receipt.retired) || !receipt.retired.map(String).includes(String(id))) {
    problems.push(`失败样本未按 superseded-by-success 退休：retired=${JSON.stringify(receipt.retired)}`)
  }
  if (!oldRaw) problems.push('旧 failed 行落盘丢失')
  else {
    if (!oldRaw.retired_at) problems.push('旧 failed 行没有 retired_at')
    if (String(oldRaw.retired_reason) !== 'superseded-by-success') problems.push(`旧 failed 行 retired_reason=${oldRaw.retired_reason}`)
    if (Number(oldRaw.GOutcome) !== -0.6) problems.push(`旧行 GOutcome=${oldRaw.GOutcome}，期望 -0.6（显式成功不该改旧条基准）`)
  }
  const fresh = all.find((item) => String(item.outcome) === 'success')
  if (fresh === undefined) problems.push('找不到新 success 行')
  else if (Number(fresh.GOutcome) !== 0.8 || Number(fresh.G) !== 0.8) problems.push(`新行基准不是 0.8：${explainG(fresh)}`)
  if (all.length !== 2) problems.push(`应 2 条（旧 failed + 新 success），实际 ${all.length}`)
  return problems
}

/** D2d 对照：日志里只有「新鲜」事件时，verdict 换基准后新鲜事件继续生效（不该被折叠掉）。 */
function runVerdictFreshFeedback(dir) {
  const problems = []
  seedFamilyStore(dir)
  const id = recordOnce(dir, 'success')
  const store = readStore(dir)
  applyFeedback(store, id, { result: 'hurt' }, { now: new Date(Date.now() - 1 * DAY) })
  writeStore(dir, store)
  const expectedG = -0.74 // replay(-0.6, [hurt])
  const verdictStore = readStore(dir)
  const results = resolveVerdicts(verdictStore, [{ id, outcome: 'failed' }])
  writeStore(dir, verdictStore)
  const raw = rawRowOf(dir, id)
  const reread = readStore(dir).experiences.find((item) => String(item.id) === String(id))
  if (!raw) { problems.push('落盘找不到该行'); return problems }
  if (Number(raw.GOutcome) !== -0.6) problems.push(`GOutcome=${raw.GOutcome}，期望 -0.6`)
  if (Number(raw.G) !== expectedG) problems.push(`G=${raw.G}，期望 ${expectedG}（新鲜 hurt 应继续重放）`)
  if ((raw.feedback_log || []).length !== 1) problems.push(`feedback_log=${(raw.feedback_log || []).length} 条，期望 1（新鲜事件不得被折叠）`)
  if (raw.lastDecayedAt !== undefined) problems.push(`没有超窗事件却写了 lastDecayedAt=${raw.lastDecayedAt}`)
  if (String(raw.GSource) !== 'feedback') problems.push(`GSource=${raw.GSource}，期望 feedback`)
  if (Number(results[0] && results[0].G) !== Number(raw.G)) problems.push(`回执 G=${results[0] && results[0].G} 与落盘 G=${raw.G} 不一致`)
  if (Number(reread && reread.G) !== Number(raw.G)) problems.push(`再读 G=${reread && reread.G} 与落盘 G=${raw.G} 不一致`)
  return problems
}

function sameFeedbackReceipt(raw, reread, receipt) {
  if (!raw || !reread) return false
  if (Number(raw.G) !== Number(reread.G)) return false
  if (Number(raw.GOutcome) !== Number(reread.GOutcome)) return false
  if (Number(raw.hits) !== Number(reread.hits)) return false
  if (receipt && receipt.experience && String(receipt.experience.id) === String(raw.id)) {
    if (Number(receipt.experience.G) !== Number(raw.G)) return false
    if (Number(receipt.experience.GOutcome) !== Number(raw.GOutcome)) return false
  }
  return true
}

test('R14-D2 折叠 × 显式 outcome 矩阵（重记侧）：同号就地更新/反号新开（成功退休负样本）/新鲜日志继续重放，回执-落盘-再读一致', () => {
  const cases = [
    ['同号负基准-failed', 'd2-same-negative', runRewriteFoldedNegativeSameOutcome],
    ['折叠负基准-显式failed', 'd2-cross-sf', runRewriteFoldedNegativeToFailed],
    ['折叠正基准-显式success', 'd2-cross-fs', runRewriteFoldedPositiveToSuccess],
    ['verdict-新鲜日志对照', 'd2-verdict-fresh', runVerdictFreshFeedback],
  ]
  const problems = []
  for (const [label, tag, run] of cases) {
    const dir = tempDir(tag)
    try {
      for (const problem of run(dir)) problems.push(`[${label}] ${problem}`)
    } finally {
      removeDir(dir)
    }
  }
  assert.deepEqual(problems, [])
})
