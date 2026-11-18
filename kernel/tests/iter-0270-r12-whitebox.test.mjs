/**
 * 0.27.0 P0 分族存储 —— R12 白盒（新角度）
 *
 * 本轮四个角度，与 R1~R11 已打过的侧重点不重复：
 *   A. **提交前 GC 的时序与终态**：事务开始时的陈旧 `.bak`（>10 分钟）与新鲜 `.bak`
 *      在「提交成功 / 提交失败」两条路径上的终态。
 *      - 成功路径：陈旧 `.bak` 在隔离前被 GC、新鲜 `.bak` 保留、本次隔离出的 `.bak` 提交后删除；
 *      - 失败路径：新鲜 `.bak` 原样保留、被隔离的族文件逐字节还原、目录回到写前状态。
 *      R9-D1/D2 打的是「有没有 GC 路径」，R11-A1 打的是「提交后删除 `.bak` 失败」，R11-B1 打的是
 *      「陈旧族文件 rename 后继承老 mtime 被提交前 GC 误删」；这里补的是**事务起点已存在的
 *      `.bak`** 在成功/失败两条路径的终态，以及它与本次隔离 `.bak` 的边界。
 *   B. **隔离阶段失败（rename 中途 EPERM）后的逐个回滚**：两个陈旧族同时改，第二个 rename 失败，
 *      第一个已 rename 成 `.bak` 的旧族必须逐个还原；局部写与全量写都做逐字节比对。
 *      R11-B1 的失败点在「数据阶段 rename」，本轮失败点在「隔离阶段 rename」，回滚分支不同。
 *   C. **`_index` 存在但与 manifest 冲突（count 相同 / hash 不同）时的取舍**：
 *      - `_index` 与磁盘一致（内容已提交）→ 按已提交重建（含无关分类 `_index` 缺失时不得连坐）；
 *      - `_index` 与 manifest 一致（磁盘被同 count 替换）→ 拒绝且零写盘；
 *      - `_index` 存在但没有声明该族文件 → 没有「内容已提交」的证据，必须拒绝。
 *   D. **GOutcome 保留策略在「有日志 / 无日志 / 衰减折叠」三种输入下的回执-落盘-再读一致性**：
 *      回执 G_before/G_after 必须等于落盘与再读；折叠出的历史基准必须活过下一次读。
 *
 * 约定：带 `[缺陷]` 的用例按**应有行为**断言，在 HEAD 上失败即为缺陷证据；
 * 不带标记的用例是回归守卫，必须绿。
 *
 * 安全：所有数据目录都建在 os.tmpdir()，用例结束即删；不碰真实经验库，不改仓库内文件。
 * 故障注入只在本进程内临时替换 fs 方法 / chmod 只读，finally 一定还原。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { applyFeedback, readStore, replayFeedback, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  bucketTextOf,
  contentHash,
  familyRelPath,
  readManifestFile,
  writeTypeShards,
} from '../shard-store.js'

const TYPES = [{ id: 'ty_dev', name: '开发' }]
const TYPE_ID = 'ty_dev'
const TS = '2026-01-01T00:00:00.000Z'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r12-${prefix}-`))
}

function row(id, family, extra = {}) {
  return {
    id,
    typeId: TYPE_ID,
    typeName: '开发',
    family,
    intent: `intent-${id}`,
    action: `action-${id}`,
    context: ['R12', family],
    ts: TS,
    lastSeenAt: TS,
    hits: 1,
    outcome: 'success',
    G: 0.5,
    ...extra,
  }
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

function withReadonly(file, fn) {
  fs.chmodSync(file, 0o444)
  try {
    return fn()
  } finally {
    fs.chmodSync(file, 0o666)
  }
}

function seed(dir, experiences) {
  writeStore(dir, { version: 1, types: TYPES, experiences }, { layout: FAMILY_LAYOUT })
  return readManifestFile(dir)
}

function typeDirOf(dir) {
  return path.join(dir, 'library', TYPE_ID)
}

function indexOf(dir, typeId = TYPE_ID) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'library', typeId, '_index.json'), 'utf8'))
}

function writeIndex(dir, index, typeId = TYPE_ID) {
  fs.writeFileSync(path.join(dir, 'library', typeId, '_index.json'), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
}

function jsonlNamesOf(dir, typeId = TYPE_ID) {
  try {
    return fs.readdirSync(path.join(dir, 'library', typeId)).filter((name) => name.toLowerCase().endsWith('.jsonl')).sort()
  } catch {
    return []
  }
}

function bakNames(dir) {
  const found = []
  const walk = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names) {
      const full = path.join(current, name)
      let stat = null
      try { stat = fs.statSync(full) } catch { continue }
      if (stat.isDirectory()) walk(full)
      else if (name.endsWith('.bak')) found.push(path.relative(dir, full))
    }
  }
  walk(dir)
  return found.sort()
}

function tmpNames(dir) {
  const found = []
  const walk = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names) {
      const full = path.join(current, name)
      let stat = null
      try { stat = fs.statSync(full) } catch { continue }
      if (stat.isDirectory()) walk(full)
      else if (name.endsWith('.tmp')) found.push(path.relative(dir, full))
    }
  }
  walk(dir)
  return found.sort()
}

/** 读 library/ 下全部族文件原始行（不经 normalizeStore，保留盘上原样）。 */
function rawRowsOf(dir) {
  const out = []
  const root = path.join(dir, 'library')
  let types = []
  try { types = fs.readdirSync(root) } catch { return out }
  for (const typeId of types) {
    const typeDir = path.join(root, typeId)
    let names = []
    try { names = fs.readdirSync(typeDir).filter((name) => name.toLowerCase().endsWith('.jsonl')) } catch { continue }
    for (const name of names) {
      const text = fs.readFileSync(path.join(typeDir, name), 'utf8')
      for (const line of text.split('\n')) if (line.trim() !== '') out.push(JSON.parse(line))
    }
  }
  return out
}

function rawRowOf(dir, id) {
  return rawRowsOf(dir).find((item) => String(item.id) === String(id))
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 提交前 GC 的时序与终态
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 成功路径：事务开始前目录里同时有「陈旧 >10 分钟」和「新鲜」的崩溃 `.bak`，
 * 本次把 aaa 族两行搬去 bbb（旧 aaa 族文件要隔离）。
 * 应有终态：陈旧 `.bak` 被提交前 GC；新鲜 `.bak` 保留；本次隔离出的 `.bak` 提交后删除；无 `.tmp`。
 */
function runGcSuccess(dir, full) {
  const problems = []
  seed(dir, [row('a1', 'aaa'), row('a2', 'aaa'), row('z1', 'zzz')])
  const typeDir = typeDirOf(dir)
  const expiredBak = path.join(typeDir, 'gone~deadbeef.jsonl.1.2.crash.bak')
  const freshBak = path.join(typeDir, 'gone~deadbeef.jsonl.3.4.fresh.bak')
  fs.writeFileSync(expiredBak, '{"id":"expired"}\n', 'utf8')
  fs.writeFileSync(freshBak, '{"id":"fresh"}\n', 'utf8')
  const old = new Date(Date.now() - 20 * 60 * 1000)
  fs.utimesSync(expiredBak, old, old)
  const freshBytes = fs.readFileSync(freshBak)
  const nextRows = [row('a1', 'bbb'), row('a2', 'bbb'), row('z1', 'zzz', { note: 'changed' })]
  try {
    if (full) writeStore(dir, { version: 1, types: TYPES, experiences: nextRows }, { layout: FAMILY_LAYOUT })
    else writeTypeShards(dir, readManifestFile(dir), { types: TYPES, touchedTypeIds: [TYPE_ID], rowsByType: { [TYPE_ID]: nextRows } })
  } catch (error) {
    problems.push(`${full ? '全量写' : '局部写'}成功路径抛错：${error.message}`)
    return problems
  }
  if (fs.existsSync(expiredBak)) problems.push('提交前没有 GC 陈旧 .bak（>10 分钟仍是写前残留）')
  if (!fs.existsSync(freshBak)) problems.push('新鲜 .bak 被提交前 GC 误删（阈值不该被绕过）')
  else if (!fs.readFileSync(freshBak).equals(freshBytes)) problems.push('新鲜 .bak 被改写了字节')
  const baks = bakNames(dir)
  const expectedBaks = [path.relative(dir, freshBak)]
  if (JSON.stringify(baks) !== JSON.stringify(expectedBaks.sort())) {
    problems.push(`提交成功后的 .bak 终态不对：${JSON.stringify(baks)}（期望只留新鲜 .bak）`)
  }
  const tmps = tmpNames(dir)
  if (tmps.length > 0) problems.push(`提交成功后留下 .tmp：${JSON.stringify(tmps)}`)
  if (jsonlNamesOf(dir).some((name) => name.includes('aaa~'))) problems.push('旧 aaa 族文件没有被隔离清理')
  let store = null
  let readError = null
  try { store = readStore(dir) } catch (error) { readError = error }
  if (readError !== null) {
    problems.push(`成功路径后读库抛错：${readError.message}`)
  } else {
    const got = store.experiences.map((item) => [item.id, item.family, item.note]).sort()
    const expected = [['a1', 'bbb', undefined], ['a2', 'bbb', undefined], ['z1', 'zzz', 'changed']].sort()
    if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`读回内容不对：${JSON.stringify(got)}`)
  }
  const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'))
  try { readStore(dir) } catch (error) { problems.push(`第二次读库抛错：${error.message}`) }
  if (!manifestBefore.equals(fs.readFileSync(path.join(dir, 'manifest.json')))) problems.push('已收敛的库被第二次读重写了 manifest')
  return problems
}

test('R12-A1 成功路径的 GC 终态：陈旧 .bak 提交前清、新鲜 .bak 保留、本次隔离 .bak 提交后删（局部写 + 全量写）', () => {
  const dirLocal = tempDir('a1-local')
  const dirFull = tempDir('a1-full')
  const problems = []
  try {
    for (const problem of runGcSuccess(dirLocal, false)) problems.push(`[局部写] ${problem}`)
    for (const problem of runGcSuccess(dirFull, true)) problems.push(`[全量写] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirLocal)
    removeDir(dirFull)
  }
})

/**
 * 失败路径：新鲜崩溃 `.bak` + 把 aaa 族搬去 bbb，同时 zzz 族文件只读让数据阶段失败。
 * 应有终态：隔离出的 `.bak` 逐字节还原、新鲜 `.bak` 原样保留、整个目录与写前逐字节一致。
 * `withExpired=true` 时另加一个陈旧 `.bak`：它属于 GC 的合法删除对象，终态 = 写前 - 该陈旧 `.bak`。
 */
function runGcFailure(dir, full, withExpired) {
  const problems = []
  seed(dir, [row('a1', 'aaa'), row('a2', 'aaa'), row('z1', 'zzz')])
  const typeDir = typeDirOf(dir)
  const freshBak = path.join(typeDir, 'gone~deadbeef.jsonl.3.4.fresh.bak')
  fs.writeFileSync(freshBak, '{"id":"fresh"}\n', 'utf8')
  let expiredRel = null
  if (withExpired) {
    const expiredBak = path.join(typeDir, 'gone~deadbeef.jsonl.1.2.crash.bak')
    fs.writeFileSync(expiredBak, '{"id":"expired"}\n', 'utf8')
    const old = new Date(Date.now() - 20 * 60 * 1000)
    fs.utimesSync(expiredBak, old, old)
    expiredRel = path.relative(dir, expiredBak)
  }
  const before = snapshot(dir)
  const zzzFile = path.join(dir, familyRelPath(TYPE_ID, 'zzz'))
  let writeError = null
  try {
    withReadonly(zzzFile, () => {
      const nextRows = [row('a1', 'bbb'), row('a2', 'bbb'), row('z1', 'zzz', { note: 'changed' })]
      if (full) writeStore(dir, { version: 1, types: TYPES, experiences: nextRows }, { layout: FAMILY_LAYOUT })
      else writeTypeShards(dir, readManifestFile(dir), { types: TYPES, touchedTypeIds: [TYPE_ID], rowsByType: { [TYPE_ID]: nextRows } })
    })
  } catch (error) {
    writeError = error
  }
  if (writeError === null) {
    problems.push('注入未生效：只读族文件没有让本次写失败')
    return problems
  }
  const after = snapshot(dir)
  if (withExpired) {
    // snapshot 的键统一用正斜杠；path.relative 在 Windows 上给反斜杠。
    before.delete(expiredRel.split(path.sep).join('/'))
    if (fs.existsSync(path.join(dir, expiredRel))) problems.push('失败路径没有 GC 陈旧 .bak（事务起点已存在的垃圾应清掉）')
  }
  if (!sameSnapshot(before, after)) {
    problems.push(`失败写之后目录没有逐字节回到应然状态：${describeDiff(before, after)}`)
  }
  if (!fs.existsSync(freshBak)) problems.push('失败路径把新鲜 .bak 删掉了')
  if (bakNames(dir).length > 1) problems.push(`失败路径留下多余 .bak：${JSON.stringify(bakNames(dir))}`)
  if (tmpNames(dir).length > 0) problems.push(`失败路径留下 .tmp：${JSON.stringify(tmpNames(dir))}`)
  let store = null
  let readError = null
  try { store = readStore(dir) } catch (error) { readError = error }
  if (readError !== null) {
    problems.push(`失败路径后读库抛错：${readError.message}`)
  } else {
    const got = store.experiences.map((item) => [item.id, item.family]).sort()
    const expected = [['a1', 'aaa'], ['a2', 'aaa'], ['z1', 'zzz']].sort()
    if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`失败路径后读回内容不对：${JSON.stringify(got)}`)
  }
  return problems
}

test('R12-A2 失败路径的 GC 终态：新鲜 .bak 保留、隔离的旧族逐字节还原、目录与写前一致（局部写 + 全量写）', () => {
  const dirLocal = tempDir('a2-local')
  const dirFull = tempDir('a2-full')
  const problems = []
  try {
    for (const problem of runGcFailure(dirLocal, false, false)) problems.push(`[局部写] ${problem}`)
    for (const problem of runGcFailure(dirFull, true, false)) problems.push(`[全量写] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirLocal)
    removeDir(dirFull)
  }
})

test('R12-A3 失败路径 + 事务起点存在陈旧 .bak：陈旧者按 GC 口径删除，其余逐字节还原（局部写 + 全量写）', () => {
  const dirLocal = tempDir('a3-local')
  const dirFull = tempDir('a3-full')
  const problems = []
  try {
    for (const problem of runGcFailure(dirLocal, false, true)) problems.push(`[局部写] ${problem}`)
    for (const problem of runGcFailure(dirFull, true, true)) problems.push(`[全量写] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirLocal)
    removeDir(dirFull)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// B. 隔离阶段失败后的逐个回滚（逐字节）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 两个陈旧族 aaa/ddd 都要被隔离（本次两族行全部搬去 ccc），在隔离第二个时 rename 抛 EPERM。
 * 第一个已经 rename 成 `.bak` 的旧族必须被逐个还原；目录与写前逐字节一致；
 * 随后不注入重试必须成功（回滚后的事务可重入）。
 */
function runIsolationFailure(dir, full) {
  const problems = []
  seed(dir, [row('a1', 'aaa'), row('a2', 'aaa'), row('z1', 'zzz'), row('d1', 'ddd')])
  const typeDir = typeDirOf(dir)
  const freshBak = path.join(typeDir, 'gone~deadbeef.jsonl.9.9.fresh.bak')
  fs.writeFileSync(freshBak, '{"id":"fresh"}\n', 'utf8')
  const before = snapshot(dir)
  const staleNames = jsonlNamesOf(dir).filter((name) => !name.startsWith('ccc~') && !name.startsWith('zzz~')).sort()
  if (staleNames.length < 2) {
    problems.push(`前置失败：需要两个陈旧族，实际 ${JSON.stringify(staleNames)}`)
    return problems
  }
  const failOn = path.join(typeDir, staleNames[1])
  const originalRename = fs.renameSync
  fs.renameSync = function patchedRename(from, to) {
    if (String(from) === failOn) {
      const error = new Error('EPERM: isolation rename injected (R12)')
      error.code = 'EPERM'
      throw error
    }
    return originalRename.call(fs, from, to)
  }
  let writeError = null
  try {
    const nextRows = [row('a1', 'ccc'), row('a2', 'ccc'), row('d1', 'ccc'), row('z1', 'zzz')]
    if (full) writeStore(dir, { version: 1, types: TYPES, experiences: nextRows }, { layout: FAMILY_LAYOUT })
    else writeTypeShards(dir, readManifestFile(dir), { types: TYPES, touchedTypeIds: [TYPE_ID], rowsByType: { [TYPE_ID]: nextRows } })
  } catch (error) {
    writeError = error
  } finally {
    fs.renameSync = originalRename
  }
  if (writeError === null) problems.push('注入未生效：隔离阶段的 rename 应让本次写失败')
  else if (!/EPERM|injected|rename/i.test(String(writeError.message))) problems.push(`失败原因不是注入的 rename：${writeError.message}`)
  if (!sameSnapshot(before, snapshot(dir))) {
    problems.push(`隔离失败回滚后目录没有逐字节还原：${describeDiff(before, snapshot(dir))}`)
  }
  if (!fs.existsSync(freshBak)) problems.push('隔离失败回滚把新鲜 .bak 删掉了')
  if (bakNames(dir).length > 1) problems.push(`隔离失败回滚留下多余 .bak：${JSON.stringify(bakNames(dir))}`)
  if (tmpNames(dir).length > 0) problems.push(`隔离失败回滚留下 .tmp：${JSON.stringify(tmpNames(dir))}`)
  let store = null
  let readError = null
  try { store = readStore(dir) } catch (error) { readError = error }
  if (readError !== null) {
    problems.push(`隔离失败后读库抛错：${readError.message}`)
  } else {
    const got = store.experiences.map((item) => [item.id, item.family]).sort()
    const expected = [['a1', 'aaa'], ['a2', 'aaa'], ['d1', 'ddd'], ['z1', 'zzz']].sort()
    if (JSON.stringify(got) !== JSON.stringify(expected)) problems.push(`隔离失败后读回内容不对：${JSON.stringify(got)}`)
  }
  // 回滚之后重试：同一笔写必须能成功，且不再有隔离残留。
  try {
    const nextRows = [row('a1', 'ccc'), row('a2', 'ccc'), row('d1', 'ccc'), row('z1', 'zzz')]
    if (full) writeStore(dir, { version: 1, types: TYPES, experiences: nextRows }, { layout: FAMILY_LAYOUT })
    else writeTypeShards(dir, readManifestFile(dir), { types: TYPES, touchedTypeIds: [TYPE_ID], rowsByType: { [TYPE_ID]: nextRows } })
  } catch (error) {
    problems.push(`回滚后重试仍然失败：${error.message}`)
    return problems
  }
  const retryStore = readStore(dir)
  const retryGot = retryStore.experiences.map((item) => [item.id, item.family]).sort()
  const retryExpected = [['a1', 'ccc'], ['a2', 'ccc'], ['d1', 'ccc'], ['z1', 'zzz']].sort()
  if (JSON.stringify(retryGot) !== JSON.stringify(retryExpected)) problems.push(`重试后读回内容不对：${JSON.stringify(retryGot)}`)
  if (bakNames(dir).length > 1) problems.push(`重试成功后留下多余 .bak：${JSON.stringify(bakNames(dir))}`)
  return problems
}

test('R12-B1 隔离阶段第二个 rename 失败：已隔离的旧族逐个回滚，目录逐字节还原，重试可成功（局部写 + 全量写）', () => {
  const dirLocal = tempDir('b1-local')
  const dirFull = tempDir('b1-full')
  const problems = []
  try {
    for (const problem of runIsolationFailure(dirLocal, false)) problems.push(`[局部写] ${problem}`)
    for (const problem of runIsolationFailure(dirFull, true)) problems.push(`[全量写] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirLocal)
    removeDir(dirFull)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// C. `_index` 存在但与 manifest 冲突（count 相同 / hash 不同）
// ─────────────────────────────────────────────────────────────────────────────

const TWO_TYPES = [{ id: 'ty_a', name: '甲' }, { id: 'ty_b', name: '乙' }]

function typedRow(id, typeId, family, extra = {}) {
  return {
    id,
    typeId,
    typeName: typeId === 'ty_a' ? '甲' : '乙',
    family,
    intent: `intent-${id}`,
    action: `action-${id}`,
    context: ['R12', family],
    ts: TS,
    lastSeenAt: TS,
    hits: 1,
    outcome: 'success',
    G: 0.5,
    ...extra,
  }
}

function seedTwoTypes(dir) {
  writeStore(dir, {
    version: 1,
    types: TWO_TYPES,
    experiences: [
      typedRow('a1', 'ty_a', 'fa'),
      typedRow('a2', 'ty_a', 'fa'),
      typedRow('b1', 'ty_b', 'fb'),
    ],
  }, { layout: FAMILY_LAYOUT })
}

/**
 * 模拟「同 count 内容替换已提交、manifest 尚未写」的崩溃窗口：
 * 族文件改成同数量新内容，并把该分类的 `_index.json` 同步改成磁盘事实。
 * @returns {{rel:string, text:string, hash:string}}
 */
function commitSameCountReplacement(dir) {
  const rel = familyRelPath('ty_a', 'fa')
  const file = path.join(dir, 'library', 'ty_a', path.basename(rel))
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
  const changed = rows.map((item) => ({ ...item, intent: 'COMMITTED-CHANGE' }))
  const text = bucketTextOf(changed)
  fs.writeFileSync(file, text, 'utf8')
  const index = indexOf(dir, 'ty_a')
  const entry = (index.families || []).find((item) => path.basename(String(item.file)) === path.basename(rel))
  if (entry === undefined) throw new Error('前置失败：ty_a/_index.json 没有登记 fa 族')
  entry.hash = contentHash(text)
  entry.bytes = Buffer.byteLength(text, 'utf8')
  writeIndex(dir, index, 'ty_a')
  return { rel, text, hash: contentHash(text) }
}

function manifestBucketOf(dir, rel) {
  return readManifestFile(dir).buckets.find((bucket) => path.basename(String(bucket.file)) === path.basename(rel))
}

/**
 * C1：A 分类的同 count 内容替换已提交（`_index` 与磁盘一致）；
 * B 分类文件与 manifest 一致，只是 `_index.json` 丢了（R11-D2 已证明「纯丢索引」本身可读）。
 * 应有行为：按 A 的 `_index` 证明内容已提交，从磁盘重建 manifest/_index；
 * 不应因为 B（与本次冲突无关）的索引缺失而拒绝整个库。
 */
function runCommittedAcrossTypes(dir, breakB) {
  const problems = []
  seedTwoTypes(dir)
  const { rel } = commitSameCountReplacement(dir)
  breakB(dir)
  let store = null
  let readError = null
  try { store = readStore(dir) } catch (error) { readError = error }
  if (readError !== null) {
    problems.push(
      `已提交的同 count 替换被拒绝（${readError.message}）；`
      + '此时冲突分类 ty_a 的 _index 与磁盘逐项一致（count/hash 都能证明内容已提交），'
      + 'ty_b 只是索引缺失、文件与 manifest 声明一致，不应连坐',
    )
    return problems
  }
  const got = store.experiences.map((item) => [item.id, item.intent]).sort()
  if (!got.some(([id, intent]) => id === 'a1' && intent === 'COMMITTED-CHANGE')) {
    problems.push(`已提交的内容没有生效：${JSON.stringify(got)}`)
  }
  // 自愈会把行归一化后重写，hash 要按**自愈后的磁盘事实**比，而不是写前那份文本。
  const diskText = fs.readFileSync(path.join(dir, 'library', 'ty_a', path.basename(rel)), 'utf8')
  const diskHash = contentHash(diskText)
  const bucket = manifestBucketOf(dir, rel)
  if (bucket === undefined || String(bucket.hash) !== diskHash) {
    problems.push(`自愈后 manifest 的 fa 族 hash 不等于磁盘实际内容（${bucket && bucket.hash} ≠ ${diskHash}）`)
  }
  const entry = (indexOf(dir, 'ty_a').families || []).find((item) => path.basename(String(item.file)) === path.basename(rel))
  if (entry === undefined || String(entry.hash) !== diskHash) {
    problems.push('自愈后 ty_a 的 _index 没有与 manifest/磁盘同步到同一份内容')
  }
  const index = indexOf(dir, 'ty_b')
  if (!Array.isArray(index.families) || index.families.length !== 1) {
    problems.push(`自愈后 ty_b 的 _index 没有补回（families=${JSON.stringify(index.families)}）`)
  }
  const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'))
  try { readStore(dir) } catch (error) { problems.push(`第二次读库抛错：${error.message}`) }
  if (!manifestBefore.equals(fs.readFileSync(path.join(dir, 'manifest.json')))) problems.push('自愈后第二次读仍在重写 manifest（未收敛）')
  return problems
}

test('R12-C1 [缺陷] 同 count/hash 不同且 `_index` 证明已提交：无关分类的 `_index` 缺失不得让整个库拒绝自愈（索引损坏却可自愈，口径不一致）', () => {
  const dirMissing = tempDir('c1-missing-index')
  const dirCorrupt = tempDir('c1-corrupt-index')
  const problems = []
  try {
    for (const problem of runCommittedAcrossTypes(dirMissing, (dir) => fs.rmSync(path.join(dir, 'library', 'ty_b', '_index.json')))) {
      problems.push(`[ty_b 索引缺失] ${problem}`)
    }
    // 对照：B 的索引存在但坏了（无法核对）时读路径反而能自愈。
    for (const problem of runCommittedAcrossTypes(dirCorrupt, (dir) => {
      fs.writeFileSync(path.join(dir, 'library', 'ty_b', '_index.json'), '{not valid json', 'utf8')
    })) {
      problems.push(`[ty_b 索引损坏] ${problem}`)
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirMissing)
    removeDir(dirCorrupt)
  }
})

/**
 * C2：同 count 内容替换 + `_index.json` 存在，但**没有登记这个族文件**。
 * 没有「该族内容已提交」的证据时，按读口径必须拒绝（同 R11-D1 的 _index 缺失侧），
 * 不能把被替换的内容当事实写回 manifest/_index。
 */
function runIndexWithoutEntry(dir, kind) {
  const problems = []
  seedTwoTypes(dir)
  const rel = familyRelPath('ty_a', 'fa')
  const file = path.join(dir, 'library', 'ty_a', path.basename(rel))
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
  const changed = rows.map((item) => ({ ...item, intent: 'TAMPERED' }))
  fs.writeFileSync(file, bucketTextOf(changed), 'utf8')
  const index = indexOf(dir, 'ty_a')
  if (kind === 'empty') {
    index.families = []
    index.total = 0
    index.unfiled = 0
  } else {
    index.families = (index.families || []).filter((item) => path.basename(String(item.file)) !== path.basename(rel))
    index.total = (index.families || []).reduce((sum, item) => sum + (Number(item.count) || 0), 0)
  }
  writeIndex(dir, index, 'ty_a')
  const before = snapshot(dir)
  let store = null
  let readError = null
  try { store = readStore(dir) } catch (error) { readError = error }
  if (readError === null) {
    const got = store.experiences.map((item) => [item.id, item.intent]).sort()
    const bucket = manifestBucketOf(dir, rel)
    const indexAfter = indexOf(dir, 'ty_a')
    problems.push(
      `[${kind}] 同 count 内容替换被静默接受：读回 ${JSON.stringify(got)}；`
      + `manifest 的 fa 族已写回为 hash=${bucket && bucket.hash}，`
      + `_index.families=${JSON.stringify((indexAfter.families || []).map((item) => `${path.basename(String(item.file))}:${item.count}`))}；`
      + '该分类的 _index 从未登记这个族文件，没有任何「内容已提交」的证据',
    )
  } else if (!/hash|声明|不一致|损坏|拒绝|count/u.test(String(readError.message))) {
    problems.push(`[${kind}] 拒绝了但报错没有点名声明冲突：${readError.message}`)
  }
  if (readError !== null && !sameSnapshot(before, snapshot(dir))) {
    problems.push(`[${kind}] 拒绝路径改动了磁盘：${describeDiff(before, snapshot(dir))}`)
  }
  return problems
}

test('R12-C2 [缺陷] 同 count/hash 不同且 `_index` 存在但未登记该族：没有已提交证据时被静默接受并写回 manifest', () => {
  const dirOmit = tempDir('c2-omit')
  const dirEmpty = tempDir('c2-empty')
  const problems = []
  try {
    for (const problem of runIndexWithoutEntry(dirOmit, 'omit')) problems.push(problem)
    for (const problem of runIndexWithoutEntry(dirEmpty, 'empty')) problems.push(problem)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirOmit)
    removeDir(dirEmpty)
  }
})

/**
 * C3 守卫：
 *  1) 只有「已提交的同 count 替换」（所有分类 _index 都在）→ 接受、收敛；
 *  2) 磁盘同 count 被替换，但 `_index` 与 manifest 一致（旧 hash）→ 拒绝、零写盘；
 *  3) `_index` 与 manifest、磁盘都不一致 → 拒绝、零写盘。
 */
function runConflictGuards(dir, kind) {
  const problems = []
  seedTwoTypes(dir)
  const rel = familyRelPath('ty_a', 'fa')
  const file = path.join(dir, 'library', 'ty_a', path.basename(rel))
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
  const changed = rows.map((item) => ({ ...item, intent: 'REPLACED' }))
  const text = bucketTextOf(changed)
  fs.writeFileSync(file, text, 'utf8')
  if (kind === 'committed') {
    const index = indexOf(dir, 'ty_a')
    const entry = (index.families || []).find((item) => path.basename(String(item.file)) === path.basename(rel))
    entry.hash = contentHash(text)
    entry.bytes = Buffer.byteLength(text, 'utf8')
    writeIndex(dir, index, 'ty_a')
    let store = null
    let readError = null
    try { store = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) {
      problems.push(`[已提交] 读库抛错：${readError.message}`)
      return problems
    }
    const got = store.experiences.map((item) => item.intent)
    if (!got.includes('REPLACED')) problems.push(`[已提交] 已提交内容没有生效：${JSON.stringify(got)}`)
    const diskHash = contentHash(fs.readFileSync(file, 'utf8'))
    const bucket = manifestBucketOf(dir, rel)
    if (bucket === undefined || String(bucket.hash) !== diskHash) problems.push('[已提交] manifest hash 未收敛到磁盘实际内容')
    const indexEntry = (indexOf(dir, 'ty_a').families || []).find((item) => path.basename(String(item.file)) === path.basename(rel))
    if (indexEntry === undefined || String(indexEntry.hash) !== diskHash) problems.push('[已提交] _index hash 未与 manifest/磁盘同步')
    const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'))
    try { readStore(dir) } catch (error) { problems.push(`[已提交] 第二次读抛错：${error.message}`) }
    if (!manifestBefore.equals(fs.readFileSync(path.join(dir, 'manifest.json')))) problems.push('[已提交] 第二次读仍在重写 manifest')
    return problems
  }
  if (kind === 'index-old') {
    // _index 保持与 manifest 一致（旧 hash），磁盘已被同 count 替换。
  } else {
    const index = indexOf(dir, 'ty_a')
    const entry = (index.families || []).find((item) => path.basename(String(item.file)) === path.basename(rel))
    entry.hash = contentHash('neither-manifest-nor-disk')
    writeIndex(dir, index, 'ty_a')
  }
  const before = snapshot(dir)
  let readError = null
  try { readStore(dir) } catch (error) { readError = error }
  if (readError === null) {
    problems.push(`[${kind}] 同 count 替换未被拒绝（读路径把替换内容当事实）`)
  } else if (!/hash|声明|不一致|损坏|拒绝/u.test(String(readError.message))) {
    problems.push(`[${kind}] 报错没有点名 hash/声明冲突：${readError.message}`)
  }
  if (!sameSnapshot(before, snapshot(dir))) {
    problems.push(`[${kind}] 拒绝路径改动了磁盘：${describeDiff(before, snapshot(dir))}`)
  }
  return problems
}

test('R12-C3 冲突守卫：已提交的同 count 替换接受并收敛；`_index` 与 manifest 一致（或两者都不一致）时拒绝且零写盘', () => {
  const dirCommitted = tempDir('c3-committed')
  const dirOld = tempDir('c3-index-old')
  const dirOther = tempDir('c3-index-other')
  const problems = []
  try {
    for (const problem of runConflictGuards(dirCommitted, 'committed')) problems.push(problem)
    for (const problem of runConflictGuards(dirOld, 'index-old')) problems.push(problem)
    for (const problem of runConflictGuards(dirOther, 'index-other')) problems.push(problem)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirCommitted)
    removeDir(dirOld)
    removeDir(dirOther)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// D. GOutcome 保留策略：有日志 / 无日志 / 衰减折叠
// ─────────────────────────────────────────────────────────────────────────────

const NOW = new Date('2026-02-01T00:00:00.000Z')
const OLD_AT = '2025-12-15T00:00:00.000Z'
const RECENT_AT = '2026-01-31T00:00:00.000Z'

function gRow(id, extra) {
  return {
    id,
    typeId: TYPE_ID,
    typeName: '开发',
    family: 'f',
    intent: `intent-${id}`,
    action: `action-${id}`,
    context: ['R12'],
    ts: TS,
    lastSeenAt: TS,
    hits: 1,
    outcome: 'success',
    ...extra,
  }
}

function makeFixture(dir, fixture) {
  writeStore(dir, { version: 1, types: TYPES, experiences: [fixture] }, { layout: FAMILY_LAYOUT })
}

function checkFeedbackRoundTrip(label, dir, id, options = {}) {
  const problems = []
  const before = readStore(dir).experiences.find((item) => item.id === id)
  if (before === undefined) {
    problems.push(`[${label}] 前置失败：读不到 ${id}`)
    return problems
  }
  const store = readStore(dir)
  let receipt = null
  try {
    receipt = applyFeedback(store, id, { result: 'helped' }, { now: NOW })
    writeStore(dir, store)
  } catch (error) {
    problems.push(`[${label}] 反馈写盘抛错：${error.message}`)
    return problems
  }
  const raw = rawRowOf(dir, id)
  if (raw === undefined) {
    problems.push(`[${label}] 落盘找不到该行`)
    return problems
  }
  const after = readStore(dir).experiences.find((item) => item.id === id)
  if (Number(receipt.G_before) !== Number(before.G)) {
    problems.push(`[${label}] 回执 G_before=${receipt.G_before}，读前 G=${before.G}`)
  }
  if (Number(receipt.G_after) !== Number(raw.G)) {
    problems.push(`[${label}] 回执 G_after=${receipt.G_after}，落盘 G=${raw.G}`)
  }
  if (Number(after.G) !== Number(raw.G)) {
    problems.push(`[${label}] 再读 G=${after.G}，落盘 G=${raw.G}（G 被读归一重置）`)
  }
  if (Number(after.GOutcome) !== Number(raw.GOutcome)) {
    problems.push(`[${label}] 再读 GOutcome=${after.GOutcome}，落盘 GOutcome=${raw.GOutcome}`)
  }
  if (Number(after.GOutcome) !== Number(options.expectedBase)) {
    problems.push(`[${label}] 落盘/再读 GOutcome=${after.GOutcome}，期望保留基准 ${options.expectedBase}`)
  }
  if (options.expectDecayed === true && typeof raw.lastDecayedAt !== 'string') {
    problems.push(`[${label}] 发生衰减折叠却没有 lastDecayedAt`)
  }
  if (options.expectDecayed !== true && raw.lastDecayedAt !== undefined) {
    problems.push(`[${label}] 没有超窗事件却写了 lastDecayedAt=${raw.lastDecayedAt}`)
  }
  if (Number((raw.feedback_log || []).length) !== Number(options.expectedLogLength)) {
    problems.push(`[${label}] 落盘 feedback_log=${(raw.feedback_log || []).length} 条，期望 ${options.expectedLogLength}`)
  }
  // 回执里的 G 与再次反馈的 G_before 必须是同一份事实。
  const second = applyFeedback(readStore(dir), id, { result: 'neutral' }, { now: NOW })
  if (Number(second.G_before) !== Number(after.G)) {
    problems.push(`[${label}] 第二次反馈 G_before=${second.G_before}，上次落盘/再读 G=${after.G}`)
  }
  const stable = snapshot(dir)
  try { readStore(dir) } catch (error) { problems.push(`[${label}] 收敛后读库抛错：${error.message}`) }
  if (!sameSnapshot(stable, snapshot(dir))) problems.push(`[${label}] 收敛后的再读写盘了：${describeDiff(stable, snapshot(dir))}`)
  return problems
}

test('R12-D1 GOutcome 三输入的回执-落盘-再读一致：有日志保留浓缩基准、无日志保留基准、衰减折叠基准活过下一次读', () => {
  const dirWithLog = tempDir('d1-with-log')
  const dirNoLog = tempDir('d1-no-log')
  const dirFold = tempDir('d1-fold')
  const problems = []
  try {
    // 1) 有信号日志：历史基准 0.5（outcome 分数是 0.8），日志里一条 hurt。
    const withLog = [
      { at: '2026-01-20T00:00:00.000Z', result: 'hurt', eta: 0.35 },
    ]
    makeFixture(dirWithLog, gRow('e1', {
      GOutcome: 0.5,
      G: replayFeedback(0.5, withLog),
      GSource: 'feedback',
      feedback_log: withLog,
      feedback: { helped: 0, hurt: 1, neutral: 0, lastAt: withLog[0].at, lastResult: 'hurt' },
    }))
    for (const problem of checkFeedbackRoundTrip('有日志', dirWithLog, 'e1', {
      // 日志里的事件没有超窗，折叠不发生：GOutcome 必须保持历史基准 0.5，而不是被 outcome 的 0.8 重置。
      expectedBase: 0.5,
      expectedLogLength: 2,
      expectDecayed: false,
    })) problems.push(problem)
    const withLogExpectedG = replayFeedback(0.5, [...withLog, { result: 'helped', eta: 0.35 }])
    const withLogG = Number(rawRowOf(dirWithLog, 'e1').G)
    if (withLogG !== withLogExpectedG) problems.push(`[有日志] 落盘 G=${withLogG}，按基准+日志应为 ${withLogExpectedG}`)

    // 2) 无日志：历史基准 0.5，首次反馈必须从 0.5 起算，不能重置成 outcome 的 0.8。
    makeFixture(dirNoLog, gRow('e2', { GOutcome: 0.5, G: 0.5, GSource: 'outcome' }))
    for (const problem of checkFeedbackRoundTrip('无日志', dirNoLog, 'e2', {
      expectedBase: 0.5,
      expectedLogLength: 1,
      expectDecayed: false,
    })) problems.push(problem)

    // 3) 衰减折叠：0.5 基准 + 40 天前 hurt + 1 天前 helped；反馈时折叠超窗事件。
    const foldLog = [
      { at: OLD_AT, result: 'hurt', eta: 0.35 },
      { at: RECENT_AT, result: 'helped', eta: 0.35 },
    ]
    makeFixture(dirFold, gRow('e3', {
      GOutcome: 0.5,
      G: replayFeedback(0.5, foldLog),
      GSource: 'feedback',
      feedback_log: foldLog,
      feedback: { helped: 1, hurt: 1, neutral: 0, lastAt: RECENT_AT, lastResult: 'helped' },
    }))
    const foldedBase = replayFeedback(0.5, [foldLog[0]])
    for (const problem of checkFeedbackRoundTrip('衰减折叠', dirFold, 'e3', {
      expectedBase: foldedBase,
      expectedLogLength: 2,
      expectDecayed: true,
    })) problems.push(problem)

    // 折叠后的基准必须等于「旧 hurt 浓缩进 GOutcome」后的值。
    const foldRaw = rawRowOf(dirFold, 'e3')
    if (Number(foldRaw.GOutcome) !== Number(foldedBase)) {
      problems.push(`[衰减折叠] GOutcome=${foldRaw.GOutcome}，期望折叠基准 ${foldedBase}`)
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirWithLog)
    removeDir(dirNoLog)
    removeDir(dirFold)
  }
})

/**
 * 衰减折叠 + 历史只有 neutral（没有 feedback 终身计数对象）：
 * 折叠把旧事件从 feedback_log 移除，但既有口径是「折叠后的事件从日志移除，但终身计数保留」
 * （feedback-decay.test.mjs「终身计数不因折叠丢失」）。此时回执/落盘的 feedback 计数
 * 必须仍然数到被折叠的 neutral，而不是从剩余日志重新数成 0。
 */
test('R12-D2 [缺陷] 衰减折叠在「历史只有 neutral、尚无 feedback 计数对象」时丢失终身计数（回执/落盘 neutral=0）', () => {
  const dir = tempDir('d2-neutral-fold')
  const problems = []
  try {
    makeFixture(dir, gRow('e4', {
      GOutcome: 0.5,
      G: 0.5,
      GSource: 'outcome',
      feedback_log: [{ at: OLD_AT, result: 'neutral', eta: 0.35 }],
    }))
    const before = readStore(dir).experiences.find((item) => item.id === 'e4')
    if (before === undefined) {
      problems.push('前置失败：读不到 e4')
      assert.deepEqual(problems, [])
      return
    }
    if ((before.feedback_log || []).length !== 1) problems.push(`前置失败：读前日志应为 1 条，实际 ${(before.feedback_log || []).length}`)
    const store = readStore(dir)
    const receipt = applyFeedback(store, 'e4', { result: 'helped' }, { now: NOW })
    writeStore(dir, store)
    const raw = rawRowOf(dir, 'e4')
    const after = readStore(dir).experiences.find((item) => item.id === 'e4')
    if (raw === undefined || after === undefined) {
      problems.push('落盘/再读找不到 e4')
      assert.deepEqual(problems, [])
      return
    }
    if (typeof raw.lastDecayedAt !== 'string') problems.push('前置失败：旧 neutral 事件没有被折叠（没有 lastDecayedAt）')
    if ((raw.feedback_log || []).length !== 1) problems.push(`折叠后日志应为今天这条 helped，实际 ${(raw.feedback_log || []).length} 条`)
    const rawCounts = raw.feedback || {}
    if (Number(rawCounts.neutral) !== 1) {
      problems.push(`落盘的 lifetime feedback.neutral=${rawCounts.neutral}，期望 1（40 天前那条 neutral 不应因折叠而失去计数）`)
    }
    if (Number(rawCounts.helped) !== 1) problems.push(`落盘的 lifetime feedback.helped=${rawCounts.helped}，期望 1`)
    if (Number(receipt.feedback && receipt.feedback.neutral) !== 1) {
      problems.push(`回执 feedback.neutral=${receipt.feedback && receipt.feedback.neutral}，期望 1（回执与落盘应同源）`)
    }
    if (Number(after.feedback && after.feedback.neutral) !== 1) {
      problems.push(`再读 feedback.neutral=${after.feedback && after.feedback.neutral}，期望 1（读归一不得丢失折叠计数）`)
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})
