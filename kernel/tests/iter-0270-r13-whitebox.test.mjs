/**
 * 0.27.0 P0 分族存储 —— R13 白盒（新角度）
 *
 * 本轮四个角度，与 R1~R12 已打过的一侧不重复：
 *   A. **冲突桶被 `_index` 声明但 bytes 与 hash 只其一一致时的取舍**：
 *      `_index` 是「内容已提交」的证据，hash 是内容指纹、bytes 是长度指纹。R12-C1/C2/C3 只打了
 *      「hash/bytes 都与磁盘一致」与「_index 没登记该族」两端；这里补中间态：
 *      - hash 与磁盘一致、bytes 陈旧 → 按已提交重建（hash 优先）；
 *      - bytes 与磁盘一致、hash 与磁盘不符 → 拒绝且零写盘（长度巧合不能洗白内容替换）。
 *   B. **截断（少行）且该族已从 `_index` 移除**：R11-D1 打的是「`_index` 整个缺失」、R12-C2 打的是
 *      「同 count 替换 + 未登记」；这里打「文件还在但变少 + 索引里没有它」——没有已提交证据时必须拒绝。
 *   C. **同一分类两个冲突桶（一个已提交、一个篡改）混合**：R10/R11 打的是单桶；这里打两个冲突桶
 *      同时存在时，裁决是否依赖 `manifest.buckets` 的遍历顺序（顺序不同、同一份磁盘给出不同结论）。
 *   D. **`.bak`/`.tmp`/隐藏目录在 `readFamilyRecords` 严格检查下的行为**：R12-#4 打的是「`.bak`
 *      同名备份目录被当分类」；这里补反方向——忽略这些目录时，严格检查（目录伪装 `.jsonl` 必须报
 *      EISDIR）不能被 `.bak` 目录里同名目录误触发；同时真实分类里的同名目录仍必须显式报错。
 *   E. **GOutcome 保留与「显式 outcome 变更」同时发生的优先级**：
 *      R11-#4/#5/R12-D1 打的是「读保留」；这里打「保留的折叠基准」与「显式 outcome 的分支极性」同时出现：
 *      - 同号时显式 outcome 必须把基准重置回 outcome 分数（对照守卫）；
 *      - 异号（折叠把基准带过零）时，分支选择必须按**显式 outcome 的符号**，不能被保留的折叠基准带偏。
 *
 * 约定：带 `[缺陷]` 的用例按**应有行为**断言，在 HEAD 上失败即为缺陷证据；
 * 不带标记的用例是回归守卫，必须绿。
 *
 * 安全：所有数据目录都建在 os.tmpdir()，用例结束即删；不碰真实经验库，不改仓库内文件。
 * 不注入故障、不 chmod；只做文件级改写（模拟崩溃窗口/外部篡改）。
 *
 * Run: node --test kernel/tests/iter-0270-r13-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { applyFeedback, readStore, resolveVerdicts, upsertExperience, writeStore } from '../store.js'
import { abstractState } from '../kernel.js'
import { FAMILY_LAYOUT, bucketTextOf, contentHash, familyRelPath } from '../shard-store.js'

const TS = '2026-01-01T00:00:00.000Z'
const TYPE_ID = 'ty_dev'
const TYPES = [{ id: TYPE_ID, name: '开发' }]
const DAY = 24 * 60 * 60 * 1000

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r13-${prefix}-`))
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
    return
  } catch {
    // Windows 上只读文件会挡住 rm；先摘掉只读位再删。
  }
  const walk = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names) {
      const full = path.join(current, name)
      try {
        if (fs.statSync(full).isDirectory()) walk(full)
        else fs.chmodSync(full, 0o666)
      } catch { /* 忽略 */ }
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
    context: ['R13', family],
    ts: TS,
    lastSeenAt: TS,
    hits: 1,
    outcome: 'success',
    G: 0.5,
    ...extra,
  }
}

/** 目录树逐字节快照：`rel/` → 'DIR'，普通文件 → base64(字节)。 */
function snapshot(dir) {
  const out = new Map()
  const walk = (rel) => {
    const full = path.join(dir, rel)
    for (const name of fs.readdirSync(full).sort()) {
      const childRel = rel === '' ? name : `${rel}/${name}`
      const stat = fs.statSync(path.join(dir, childRel))
      if (stat.isDirectory()) {
        out.set(`${childRel}/`, 'DIR')
        walk(childRel)
      } else {
        out.set(childRel, fs.readFileSync(path.join(dir, childRel)).toString('base64'))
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

function sameSnapshot(before, after) {
  const diff = diffSnapshot(before, after)
  return diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0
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

function removeFamilyEntry(dir, family, typeId = TYPE_ID) {
  const index = indexOf(dir, typeId)
  const base = path.basename(familyRelPath(typeId, family))
  index.families = (index.families || []).filter((item) => path.basename(String(item.file || '')) !== base)
  index.total = index.families.reduce((sum, item) => sum + (Number(item.count) || 0), 0)
  index.unfiled = index.families
    .filter((item) => String(item.family || '') === '未分族')
    .reduce((sum, item) => sum + (Number(item.count) || 0), 0)
  writeIndexOf(dir, index, typeId)
}

function rowsOfDiskFile(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
}

function manifestBucketOf(dir, family, typeId = TYPE_ID) {
  const base = path.basename(familyRelPath(typeId, family))
  return readManifestJson(dir).buckets.find((bucket) => path.basename(String(bucket.file || '')) === base)
}

function countLines(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').length
}

function summaryOf(store) {
  return (store && Array.isArray(store.experiences) ? store.experiences : [])
    .map((item) => `${item.id}:${item.intent}`)
    .sort()
}

function readOrError(dir) {
  try {
    return { store: readStore(dir), error: null }
  } catch (error) {
    return { store: null, error }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 冲突桶被 _index 声明，但 bytes 与 hash 只其一一致
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 模拟「同 count 内容替换已提交、manifest 未写」的崩溃窗口，故意只同步其中一个指纹：
 *  - `hash-only`  ：`_index.hash` 与磁盘一致，`bytes` 留旧值（长度不符）→ hash 是内容指纹，应接受；
 *  - `bytes-only` ：`_index.bytes` 与磁盘一致，`hash` 留旧值（长度巧合）→ 应拒绝、零写盘。
 * R12-C1/C2/C3 只打了两端（指纹全一致 / 没登记），这里打「只其一一致」的裁决优先级。
 */
function runFingerprintPrecedence(dir, variant) {
  const problems = []
  seed(dir, [row('a1', 'fa'), row('a2', 'fa')])
  const file = familyFileOf(dir, 'fa')
  const oldEntry = familyEntryOf(dir, 'fa')
  if (oldEntry === undefined) {
    problems.push('前置失败：_index 没有登记 fa 族')
    return problems
  }
  const oldHash = String(oldEntry.hash)
  const rows = rowsOfDiskFile(file)
  // hash-only 用变长改写（bytes 必然陈旧）；bytes-only 用等长改写（bytes 与磁盘长度天然一致）。
  const changed = variant === 'hash-only'
    ? rows.map((item) => ({ ...item, intent: `${item.intent}-COMMITTED` }))
    : rows.map((item) => ({ ...item, intent: item.intent.replace(/^intent/, 'tamper') }))
  const newText = bucketTextOf(changed)
  fs.writeFileSync(file, newText, 'utf8')
  patchFamilyEntry(dir, 'fa', (entry) => {
    if (variant === 'hash-only') {
      entry.hash = contentHash(newText) // bytes 保持旧值：与磁盘不符
    } else {
      entry.bytes = Buffer.byteLength(newText, 'utf8') // 与磁盘长度一致（等长改写）
      entry.hash = oldHash // 内容指纹仍是旧内容：与磁盘不符
    }
  })
  const before = snapshot(dir)
  const { store, error } = readOrError(dir)
  if (variant === 'hash-only') {
    if (error !== null) {
      problems.push(`hash 与磁盘一致、bytes 陈旧时应按已提交重建，实际拒绝：${error.message}`)
      return problems
    }
    const got = summaryOf(store)
    const expected = ['a1:intent-a1-COMMITTED', 'a2:intent-a2-COMMITTED']
    if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`读回 ${JSON.stringify(got)}，期望 ${JSON.stringify(expected)}`)
    const diskText = fs.readFileSync(file, 'utf8')
    const diskHash = contentHash(diskText)
    const bucket = manifestBucketOf(dir, 'fa')
    if (bucket === undefined || String(bucket.hash) !== diskHash) {
      problems.push(`自愈后 manifest 的 fa hash 没有收敛到磁盘实际内容（${bucket && bucket.hash} ≠ ${diskHash}）`)
    }
    const entry = familyEntryOf(dir, 'fa')
    if (entry === undefined || String(entry.hash) !== diskHash) problems.push('自愈后 _index 的 fa hash 没有收敛到磁盘实际内容')
    if (entry !== undefined && Number(entry.bytes) !== Buffer.byteLength(diskText, 'utf8')) {
      problems.push('自愈后 _index 的 fa bytes 没有收敛到磁盘实际长度')
    }
    const stable = snapshot(dir)
    const second = readOrError(dir)
    if (second.error !== null) problems.push(`收敛后第二次读抛错：${second.error.message}`)
    if (!sameSnapshot(stable, snapshot(dir))) problems.push(`已收敛的库被第二次读重写：${describeDiff(stable, snapshot(dir))}`)
  } else {
    if (error === null) {
      problems.push(
        `bytes 与磁盘一致、hash 与磁盘不符时被静默接受：读回 ${JSON.stringify(summaryOf(store))}；`
        + '等长改写会让 bytes 巧合一致，不能因此把内容替换当已提交写回',
      )
    } else {
      if (!/hash|声明|不一致|损坏|拒绝/u.test(String(error.message))) {
        problems.push(`拒绝了但报错没有点名 hash/声明冲突：${error.message}`)
      }
      if (!sameSnapshot(before, snapshot(dir))) problems.push(`拒绝路径改动了磁盘：${describeDiff(before, snapshot(dir))}`)
    }
  }
  return problems
}

test('R13-A1 冲突桶被 _index 声明但 bytes/hash 只其一一致：hash 为准（一致→按已提交重建；bytes 巧合一致而 hash 不符→拒绝零写盘）', () => {
  const dirHash = tempDir('a1-hash-only')
  const dirBytes = tempDir('a1-bytes-only')
  const problems = []
  try {
    for (const problem of runFingerprintPrecedence(dirHash, 'hash-only')) problems.push(`[hash-only] ${problem}`)
    for (const problem of runFingerprintPrecedence(dirBytes, 'bytes-only')) problems.push(`[bytes-only] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirHash)
    removeDir(dirBytes)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// B. 截断（少行）且该族已从 _index 移除
// ─────────────────────────────────────────────────────────────────────────────

/**
 * fa 族 3 行被外部截成 1 行；同一分类的 `_index` 仍可用、但已不再登记 fa（只登记 fz）。
 * 这是「manifest 仍声明 fa=3、`_index` 没有该族内容已提交的证据」的冲突桶：
 * 按 R7-#2 / R11-#2（少行必须 `_index` 一致才允许重建），必须拒绝、零写盘；
 * 不能把少行当成已提交事实写回 manifest/_index（那会把丢行抹平成「事实」）。
 */
function runTruncateUndeclared(dir) {
  const problems = []
  seed(dir, [row('a1', 'fa'), row('a2', 'fa'), row('a3', 'fa'), row('z1', 'fz')])
  const file = familyFileOf(dir, 'fa')
  const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
  fs.writeFileSync(file, `${lines.slice(0, 1).join('\n')}\n`, 'utf8')
  removeFamilyEntry(dir, 'fa')
  const manifestBefore = fs.readFileSync(manifestPathOf(dir))
  const before = snapshot(dir)
  const { store, error } = readOrError(dir)
  if (error === null) {
    const manifestAfter = readManifestJson(dir)
    const indexAfter = indexOf(dir)
    problems.push(
      `截断（3→1 行）+ _index 未登记该族被静默接受：读回 ${JSON.stringify(summaryOf(store))}；`
      + `manifest 写回 ${JSON.stringify(manifestAfter.buckets.map((bucket) => [path.basename(String(bucket.file)), bucket.count]))}，`
      + `_index.families=${JSON.stringify((indexAfter.families || []).map((item) => [path.basename(String(item.file)), item.count]))}；`
      + '旧 manifest 声明 fa=3 且该族在 _index 里没有任何「已提交」证据，少行不能被当成事实写回',
    )
    if (fs.readFileSync(manifestPathOf(dir)).equals(manifestBefore)) problems.push('读路径接受了少行却没有重写 manifest（口径不一致）')
    if (!fs.existsSync(file) || countLines(file) !== 1) problems.push('读数与磁盘行数不一致')
  } else {
    if (!/声明|count|不一致|损坏|拒绝/u.test(String(error.message))) {
      problems.push(`拒绝了但报错没有点名声明冲突：${error.message}`)
    }
    if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBefore)) problems.push('拒绝路径改写了 manifest')
    if (!sameSnapshot(before, snapshot(dir))) problems.push(`拒绝路径改动了磁盘：${describeDiff(before, snapshot(dir))}`)
  }
  return problems
}

test('R13-B1 [缺陷] 截断（少行）且该族已从 _index 移除：没有已提交证据时必须拒绝，不得把少行静默写回 manifest/_index', () => {
  const dir = tempDir('b1-truncate-undeclared')
  const problems = []
  try {
    for (const problem of runTruncateUndeclared(dir)) problems.push(problem)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// C. 同一分类两个冲突桶（一个已提交、一个篡改）混合
// ─────────────────────────────────────────────────────────────────────────────

const COMMITTED_FAMILY = 'aaa'
const TAMPERED_FAMILY = 'zzz'

/** 合法的「已提交缩族」：文件少一行、`_index` 同步成新 count/hash/bytes（模拟崩溃在 manifest 之前）。 */
function applyCommittedShrink(dir, family) {
  const file = familyFileOf(dir, family)
  const kept = rowsOfDiskFile(file).slice(0, 1)
  const text = bucketTextOf(kept)
  fs.writeFileSync(file, text, 'utf8')
  patchFamilyEntry(dir, family, (entry) => {
    entry.count = kept.length
    entry.hash = contentHash(text)
    entry.bytes = Buffer.byteLength(text, 'utf8')
    entry.latestTs = TS
  })
  return text
}

/** 同 count 内容替换 + 把该族从 `_index` 删除（没有「已提交」证据的篡改桶）。 */
function applyTamperedUndeclared(dir, family) {
  const file = familyFileOf(dir, family)
  const rows = rowsOfDiskFile(file)
  const text = bucketTextOf(rows.map((item) => ({ ...item, intent: `TAMPERED-${item.id}` })))
  fs.writeFileSync(file, text, 'utf8')
  removeFamilyEntry(dir, family)
  return text
}

function runMixedConflict(dir, tamperedFirst) {
  const label = tamperedFirst ? '篡改桶在 manifest 前' : '已提交桶在 manifest 前'
  const problems = []
  const experiences = tamperedFirst
    ? [row('z1', TAMPERED_FAMILY), row('z2', TAMPERED_FAMILY), row('a1', COMMITTED_FAMILY), row('a2', COMMITTED_FAMILY)]
    : [row('a1', COMMITTED_FAMILY), row('a2', COMMITTED_FAMILY), row('z1', TAMPERED_FAMILY), row('z2', TAMPERED_FAMILY)]
  seed(dir, experiences)
  const oldManifest = fs.readFileSync(manifestPathOf(dir))
  applyCommittedShrink(dir, COMMITTED_FAMILY)
  applyTamperedUndeclared(dir, TAMPERED_FAMILY)
  fs.writeFileSync(manifestPathOf(dir), oldManifest) // 崩溃窗口：数据 + _index 已提交，manifest 仍是旧声明
  const before = snapshot(dir)
  const { store, error } = readOrError(dir)
  if (error === null) {
    const manifestAfter = readManifestJson(dir)
    problems.push(
      `[${label}] 同一分类两个冲突桶（一个已提交缩族、一个索引未登记的同 count 篡改）被静默接受：`
      + `读回 ${JSON.stringify(summaryOf(store))}；manifest 写回 `
      + `${JSON.stringify(manifestAfter.buckets.map((bucket) => [path.basename(String(bucket.file)), bucket.count]))}；`
      + '篡改桶没有任何「内容已提交」的证据，不能因为另一个桶先抛出 count 少行就跳过冲突桶的声明核对',
    )
    const tamperedVisible = (store.experiences || []).some((item) => String(item.family) === TAMPERED_FAMILY
      && String(item.intent).startsWith('TAMPERED-'))
    if (!tamperedVisible) problems.push(`[${label}] 篡改内容没有进入读结果（夹具失效）`)
  } else {
    if (!/hash|声明|count|不一致|损坏|拒绝/u.test(String(error.message))) {
      problems.push(`[${label}] 拒绝了但报错没有点名声明冲突：${error.message}`)
    }
    if (!sameSnapshot(before, snapshot(dir))) problems.push(`[${label}] 拒绝路径改动了磁盘：${describeDiff(before, snapshot(dir))}`)
  }
  return problems
}

/** 对照：只有一个「已提交缩族」冲突桶（没有篡改桶）时，崩溃窗口必须能自愈（R5 口径）。 */
function runCommittedShrinkOnly(dir) {
  const problems = []
  seed(dir, [row('a1', COMMITTED_FAMILY), row('a2', COMMITTED_FAMILY), row('k1', 'keep')])
  const oldManifest = fs.readFileSync(manifestPathOf(dir))
  applyCommittedShrink(dir, COMMITTED_FAMILY)
  fs.writeFileSync(manifestPathOf(dir), oldManifest)
  const { store, error } = readOrError(dir)
  if (error !== null) {
    problems.push(`前置失败：仅「已提交缩族」的崩溃窗口没有自愈：${error.message}`)
    return problems
  }
  const got = summaryOf(store)
  if (JSON.stringify(got) !== JSON.stringify(['a1:intent-a1', 'k1:intent-k1'])) {
    problems.push(`已提交缩族自愈后读回 ${JSON.stringify(got)}，期望 ["a1:intent-a1","k1:intent-k1"]`)
  }
  return problems
}

test('R13-C1 [缺陷] 同一分类两个冲突桶混合：已提交缩族在前时篡改桶被静默接受、镜像顺序却拒绝（裁决依赖 manifest.buckets 顺序）', () => {
  const dirCommittedFirst = tempDir('c1-committed-first')
  const dirTamperedFirst = tempDir('c1-tampered-first')
  const dirControl = tempDir('c1-control')
  const problems = []
  try {
    for (const problem of runCommittedShrinkOnly(dirControl)) problems.push(`[对照] ${problem}`)
    for (const problem of runMixedConflict(dirCommittedFirst, false)) problems.push(problem)
    for (const problem of runMixedConflict(dirTamperedFirst, true)) problems.push(problem)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirCommittedFirst)
    removeDir(dirTamperedFirst)
    removeDir(dirControl)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// D. .bak/.tmp/隐藏目录 vs readFamilyRecords 严格检查
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 在 `library/` 下放三类「不是分类」的目录，并在里面放能被误解成族文件的东西：
 *  - `ty_dev.bak/`：完整分类备份（_index/_type + 真实族文件 + 幽灵族）且含一个名为 `x.jsonl` 的目录；
 *  - `ty_dev.tmp/`：临时目录 + 幽灵族文件；
 *  - `.trash/`：隐藏目录 + 幽灵族文件。
 * 再删掉 manifest 强制走重建：这些目录必须被忽略（不读、不报 EISDIR、不生成幽灵分类/复活经验），
 * 且不能动它们的内容。对照组：真实分类目录里出现名为 `x.jsonl` 的目录时，严格检查仍必须显式报错。
 */
function runBakDirsIgnored(dir) {
  const problems = []
  seed(dir, [row('a1', 'fa'), row('a2', 'fa')])
  const library = path.join(dir, 'library')
  const liveDir = typeDirOf(dir)
  const bakDir = path.join(library, `${TYPE_ID}.bak`)
  const tmpDir = path.join(library, `${TYPE_ID}.tmp`)
  const hiddenDir = path.join(library, '.trash')
  fs.cpSync(liveDir, bakDir, { recursive: true })
  fs.mkdirSync(path.join(bakDir, 'x.jsonl'), { recursive: true }) // 目录伪装 .jsonl：在 .bak 里不得触发 EISDIR
  const ghostRow = row('ghost1', 'ghost')
  const ghostText = bucketTextOf([ghostRow])
  const ghostEntry = {
    file: `library/${TYPE_ID}.bak/ghost~deadbeef.jsonl`,
    family: 'ghost',
    count: 1,
    bytes: Buffer.byteLength(ghostText, 'utf8'),
    latestTs: TS,
    hash: contentHash(ghostText),
  }
  fs.writeFileSync(path.join(bakDir, 'ghost~deadbeef.jsonl'), ghostText, 'utf8')
  const bakIndex = JSON.parse(fs.readFileSync(path.join(bakDir, '_index.json'), 'utf8'))
  bakIndex.families = [...(bakIndex.families || []), ghostEntry]
  bakIndex.total = bakIndex.families.reduce((sum, item) => sum + (Number(item.count) || 0), 0)
  fs.writeFileSync(path.join(bakDir, '_index.json'), `${JSON.stringify(bakIndex, null, 2)}\n`, 'utf8')

  fs.mkdirSync(tmpDir, { recursive: true })
  fs.writeFileSync(path.join(tmpDir, '_index.json'), JSON.stringify({ typeId: TYPE_ID, families: [ghostEntry], unfiled: 0, total: 1 }, null, 2))
  fs.writeFileSync(path.join(tmpDir, 'ghost~deadbeef.jsonl'), ghostText, 'utf8')

  fs.mkdirSync(hiddenDir, { recursive: true })
  fs.writeFileSync(path.join(hiddenDir, 'ghost~deadbeef.jsonl'), ghostText, 'utf8')

  // 崩溃残留的隔离 .bak 文件（名字不以 .jsonl 结尾）：也不得被当族文件读取。
  fs.writeFileSync(path.join(liveDir, 'gone~deadbeef.jsonl.1.2.crash.bak'), ghostText, 'utf8')

  fs.rmSync(manifestPathOf(dir))
  const bakBefore = snapshot(bakDir)
  const { store, error } = readOrError(dir)
  if (error !== null) {
    problems.push(`library 下的 .bak/.tmp/.隐藏目录让重建报错：${error.message}`)
    return problems
  }
  const got = summaryOf(store)
  if (JSON.stringify(got) !== JSON.stringify(['a1:intent-a1', 'a2:intent-a2'])) {
    problems.push(`读回 ${JSON.stringify(got)}，期望 ["a1:intent-a1","a2:intent-a2"]（.bak/.tmp/.隐藏目录必须被忽略）`)
  }
  const typeIds = (store.types || []).map((type) => String(type.id)).sort()
  if (JSON.stringify(typeIds) !== JSON.stringify(['ty_dev', 'ty_other'])) {
    problems.push(`类型目录 ${JSON.stringify(typeIds)}，期望 ["ty_dev","ty_other"]（.bak/.tmp 不得生成幽灵分类）`)
  }
  const manifest = readManifestJson(dir)
  const badBuckets = manifest.buckets.filter((bucket) => /\.bak|\.tmp|\.trash|ghost/iu.test(String(bucket.file)))
  if (badBuckets.length > 0) problems.push(`重建后的 manifest 登记了非分类目录/幽灵族：${JSON.stringify(badBuckets.map((bucket) => bucket.file))}`)
  if (!sameSnapshot(bakBefore, snapshot(bakDir))) problems.push(`读路径改动了 .bak 备份目录：${describeDiff(bakBefore, snapshot(bakDir))}`)
  if (fs.existsSync(path.join(bakDir, 'x.jsonl'))) {
    // 目录应原样保留（不是族文件，不该被删）
  } else {
    problems.push('读路径删掉了 .bak 里的同名目录 x.jsonl')
  }
  if (!fs.existsSync(path.join(tmpDir, 'ghost~deadbeef.jsonl'))) problems.push('读路径删掉了 .tmp 目录里的文件')
  return problems
}

function runRealCategoryBadFile(dir) {
  const problems = []
  seed(dir, [row('a1', 'fa')])
  fs.mkdirSync(path.join(typeDirOf(dir), 'x.jsonl'), { recursive: true })
  fs.rmSync(manifestPathOf(dir))
  const { error } = readOrError(dir)
  if (error === null) problems.push('真实分类目录里名为 x.jsonl 的目录没有被严格检查拦下（会静默少读）')
  else if (!/EISDIR|不是普通文件|族文件读取失败/u.test(String(error.message))) {
    problems.push(`严格检查报错没有点名目录伪装：${error.message}`)
  }
  return problems
}

test('R13-D1 .bak/.tmp/隐藏目录在 readFamilyRecords 严格检查下被忽略（含名为 *.jsonl 的目录），真实分类里的同类目录仍须报 EISDIR', () => {
  const dirBak = tempDir('d1-bak-dirs')
  const dirReal = tempDir('d1-real-bad')
  const problems = []
  try {
    for (const problem of runBakDirsIgnored(dirBak)) problems.push(`[忽略侧] ${problem}`)
    for (const problem of runRealCategoryBadFile(dirReal)) problems.push(`[严格侧] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirBak)
    removeDir(dirReal)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// E. GOutcome 保留 × 显式 outcome 变更的优先级
// ─────────────────────────────────────────────────────────────────────────────

const PRIORITY_INTENT = 'R13 优先级：同一做法重记'
const PRIORITY_ACTION = 'R13 同一动作族'

function seedFamilyStore(dir) {
  writeStore(dir, { version: 1, types: TYPES, experiences: [] }, { layout: FAMILY_LAYOUT })
}

/** 首次记录一条经验并落盘，返回 id。 */
function recordOnce(dir, outcome) {
  const store = readStore(dir)
  const receipt = upsertExperience(store, { intent: PRIORITY_INTENT, action: PRIORITY_ACTION, type: '开发', outcome })
  writeStore(dir, store)
  return receipt.experience.id
}

/** 用旧时间戳注入反馈再写一条 neutral 触发折叠，把基准带到目标极性（times 条超窗信号）。 */
function foldBase(dir, id, result, times = 2) {
  const now = Date.now()
  const store = readStore(dir)
  for (let index = 0; index < times; index += 1) {
    applyFeedback(store, id, { result }, { now: new Date(now - 40 * DAY + index * 4 * DAY) })
  }
  applyFeedback(store, id, { result: 'neutral' }, { now: new Date(now) })
  writeStore(dir, store)
  const target = readStore(dir).experiences.find((item) => String(item.id) === String(id))
  return target === undefined ? NaN : Number(target.GOutcome)
}

/**
 * 对照：折叠后的基准仍与 outcome 同号时，显式 outcome 重记必须就地更新（hits+1）并把基准重置回
 * outcome 分数——「显式 outcome 变更」优先于「保留的折叠基准」。
 */
function runExplicitSameSign(dir) {
  const problems = []
  seedFamilyStore(dir)
  const id = recordOnce(dir, 'success')
  const base = foldBase(dir, id, 'hurt', 1) // 0.8 → 0.17（一次 hurt 后仍为正）
  if (!(base > 0)) problems.push(`前置失败：一次 hurt 折叠后基准应为正，实际 ${base}`)
  if (problems.length > 0) return problems
  const store = readStore(dir)
  const receipt = upsertExperience(store, { intent: PRIORITY_INTENT, action: PRIORITY_ACTION, type: '开发', outcome: 'success' })
  writeStore(dir, store)
  const after = readStore(dir)
  const same = after.experiences.filter((item) => item.intent === PRIORITY_INTENT && item.action === PRIORITY_ACTION)
  if (receipt.action !== 'updated') problems.push(`同 outcome 重记应就地更新，action=${receipt.action}`)
  if (same.length !== 1) problems.push(`同做法应只有 1 条，实际 ${same.length} 条：${JSON.stringify(summaryOf(after))}`)
  if (same.length === 1) {
    if (Number(same[0].hits) !== 2) problems.push(`重记后 hits=${same[0].hits}，期望 2`)
    if (Number(same[0].GOutcome) !== 0.8) problems.push(`显式 outcome 应把基准重置为 0.8，实际 ${same[0].GOutcome}`)
  }
  return problems
}

/** 对照：verdict 回填是显式 outcome 变更，必须压过保留的折叠基准。 */
function runVerdictPrecedence(dir) {
  const problems = []
  seedFamilyStore(dir)
  const store = readStore(dir)
  const receipt = upsertExperience(store, { intent: PRIORITY_INTENT, action: PRIORITY_ACTION, type: '开发' })
  const id = receipt.experience.id
  const target = store.experiences.find((item) => String(item.id) === String(id))
  target.GOutcome = 0.5 // 模拟已浓缩的历史基准（与 outcome=unknown 的 0 不同）
  target.G = 0.5
  writeStore(dir, store)
  const pendingStore = readStore(dir)
  const results = resolveVerdicts(pendingStore, [{ id, outcome: 'failed' }])
  writeStore(dir, pendingStore)
  const after = readStore(dir).experiences.find((item) => String(item.id) === String(id))
  if (results.length !== 1 || results[0].ok !== true) problems.push(`verdict 回填失败：${JSON.stringify(results)}`)
  if (after === undefined) problems.push('verdict 回填后读不到该行')
  else {
    if (after.outcome !== 'failed') problems.push(`verdict 回填后 outcome=${after.outcome}，期望 failed`)
    if (Number(after.GOutcome) !== -0.6) problems.push(`verdict 回填是显式 outcome 变更，GOutcome 应重置为 -0.6，实际 ${after.GOutcome}`)
    if (Number(after.G) !== -0.6) problems.push(`verdict 回填后 G=${after.G}，期望 -0.6（按新基准重算）`)
  }
  return problems
}

test('R13-E0 显式 outcome 变更与保留基准同号时：基准重置回 outcome 分数（重记 + verdict 回填两条写路径）', () => {
  const dirRewrite = tempDir('e0-rewrite')
  const dirVerdict = tempDir('e0-verdict')
  const problems = []
  try {
    for (const problem of runExplicitSameSign(dirRewrite)) problems.push(`[重记] ${problem}`)
    for (const problem of runVerdictPrecedence(dirVerdict)) problems.push(`[verdict] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirRewrite)
    removeDir(dirVerdict)
  }
})

/**
 * 缺陷侧：折叠把基准带过零（success 行折两次 hurt → 基准为负；failed 行折两次 helped → 基准为正），
 * 再显式重记**同一个 outcome**。
 *
 * 分支极性必须按显式 outcome 的符号（store.js 注释写明「基准回报（outcome 的符号）」），
 * 不能被保留的折叠基准带偏：应就地更新（hits+1、基准重置回 outcome 分数），而不是新开一条
 * （success 侧还会把原条标成 `retired/superseded-by-success`，把同一做法的 hits 与历史断掉）。
 */
function runFoldedPolaritySplit(dir, kind) {
  const problems = []
  seedFamilyStore(dir)
  const isSuccess = kind === 'success-folded-negative'
  const outcome = isSuccess ? 'success' : 'failed'
  const feedbackResult = isSuccess ? 'hurt' : 'helped'
  const expectedBase = isSuccess ? 0.8 : -0.6
  const id = recordOnce(dir, outcome)
  const base = foldBase(dir, id, feedbackResult)
  if (isSuccess && !(base < 0)) {
    problems.push(`前置失败：success 行折两次 hurt 后基准应为负，实际 ${base}`)
    return problems
  }
  if (!isSuccess && !(base > 0)) {
    problems.push(`前置失败：failed 行折两次 helped 后基准应为正，实际 ${base}`)
    return problems
  }
  const store = readStore(dir)
  const receipt = upsertExperience(store, { intent: PRIORITY_INTENT, action: PRIORITY_ACTION, type: '开发', outcome })
  writeStore(dir, store)
  const after = readStore(dir)
  const same = after.experiences.filter((item) => item.intent === PRIORITY_INTENT && item.action === PRIORITY_ACTION)
  if (receipt.action !== 'updated') {
    problems.push(`[${kind}] 折后基准=${base}、显式 outcome=${outcome} 同号，重记却 action=${receipt.action}（应就地更新）`)
  }
  if (same.length !== 1) {
    problems.push(`[${kind}] 同一做法出现 ${same.length} 条：${JSON.stringify(summaryOf(after))}（应 1 条、hits 累计到 2）`)
  }
  const kept = same.find((item) => String(item.id) === String(id))
  if (kept === undefined) {
    problems.push(`[${kind}] 原条目被新条目取代，同一做法的 hits/历史没有累计`)
  } else {
    if (kept.retired_at) problems.push(`[${kind}] 原条目被标成 retired（${kept.retired_reason}），显式同 outcome 重记不该当负样本退休`)
    if (Number(kept.hits) !== 2) problems.push(`[${kind}] 原条目 hits=${kept.hits}，期望 2`)
    if (Number(kept.GOutcome) !== expectedBase) problems.push(`[${kind}] 显式 outcome 应把基准重置为 ${expectedBase}，实际 ${kept.GOutcome}`)
  }
  return problems
}

test('R13-E1 [缺陷] 保留的折叠基准把符号带过零后，显式同 outcome 重记被分裂（success 还会退休原条）/失败样本重复', () => {
  const dirSuccess = tempDir('e1-success-negative')
  const dirFailed = tempDir('e1-failed-positive')
  const problems = []
  try {
    for (const problem of runFoldedPolaritySplit(dirSuccess, 'success-folded-negative')) problems.push(problem)
    for (const problem of runFoldedPolaritySplit(dirFailed, 'failed-folded-positive')) problems.push(problem)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirSuccess)
    removeDir(dirFailed)
  }
})
