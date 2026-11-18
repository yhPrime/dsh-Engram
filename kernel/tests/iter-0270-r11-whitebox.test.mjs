/**
 * 0.27.0 P0 分族存储 —— R11 白盒（新角度）
 *
 * 本轮四个角度，均与 R1~R10 已打过的一侧不重复：
 *   A. **事务提交后 `.bak` 立即删除失败（被占用）**：注入 unlink EPERM，让提交成功后的备份/陈旧片隔离
 *      全留在盘上，然后核对「残留是否影响布局判定 / 目录扫描 / 读manifest / 容量口径」。
 *      R9-D1/D2 打的是「崩溃残留 .bak 无人 GC」，R10 打的是「陈旧片 rename 隔离」；这里打的是
 *      **提交成功后删除失败** 这一侧（残留是新鲜的，cleanupStaleTemps 的 >10 分钟阈值不覆盖它）。
 *   B. **同一分类两族同时改（一个成功一个只读）的回滚完整性**：交替写两个族，其中一个族被搬空
 *      （旧族文件要按陈旧片隔离），另一个族只读，失败后在数据阶段 rollback。
 *      R9-A2 打的是「两个族都还在、后一个只读」，没有覆盖「陈旧片先 rename 隔离」这条路径上
 *      `cleanupStaleTemps` 与回滚的时序；这里专门构造**老 mtime 的陈旧族文件**（rename 保留 mtime）。
 *   C. **`_type.json` 的分类名与另一个分类同名时的事务**：两个 typeId 的显示名完全相同，
 *      写一个分类不得串改另一个分类的目录/`_type.json`，重建与失败回滚都按 typeId 隔离。
 *      （R7/R8 打的是「同名**族**」；这里的同名是**分类名**，目录与索引都按 typeId 定位。）
 *   D. **读路径在「manifest 存在但 `_index` 缺失」下的自愈边界**：
 *      - 纯丢索引（磁盘与 manifest 一致）：读不写盘、不重建，随后局部写把索引补回；
 *      - 外部追加（行数增长）：按已提交增长自愈（预期的宽容侧）；
 *      - 截断（行数变少）/ 同 count 内容替换（hash 不符）：manifest 仍是可信声明、`_index` 却没有
 *        可核对的指纹，必须**拒绝**而不是把残缺/被替换内容当事实写回（R2-14/R5-10 打的是
 *        「manifest 一起丢」的重建；R6-H01 打的是「manifest 在 + `_index` 在」的 hash 核对）。
 *
 * 约定：带 `[缺陷]` 的用例按**应有行为**断言，在 HEAD 上失败即为缺陷证据；
 * 不带标记的用例是回归守卫，必须绿。
 *
 * 安全：所有数据目录都建在 os.tmpdir()，用例结束即删；不碰真实经验库，不改仓库内文件。
 * 故障注入只在本进程内临时替换 fs 方法（或 chmod 只读），finally 一定还原。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readStore, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  familyLayoutPresent,
  familyRelPath,
  hasShardFiles,
  readManifestFile,
  resolveLayout,
  scanFamilyShards,
  shardsMismatch,
  storageBytes,
  storageFileCount,
  storageUsage,
  writeTypeShards,
} from '../shard-store.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r11-${prefix}-`))
}

function row(id, family, extra = {}) {
  return {
    id,
    typeId: 'ty_dev',
    typeName: '开发',
    family,
    intent: `intent-${id}`,
    action: `action-${id}`,
    context: ['R11', family],
    ts: '2026-01-01T00:00:00.000Z',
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

function seed(dir, types, experiences) {
  writeStore(dir, { version: 1, types, experiences }, { layout: FAMILY_LAYOUT })
  return readManifestFile(dir)
}

function indexOf(dir, typeId) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'library', typeId, '_index.json'), 'utf8'))
}

function typeOf(dir, typeId) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'library', typeId, '_type.json'), 'utf8'))
}

/** 递归找 `.tmp` / `.bak` 残留（相对路径）。 */
function leftoverTemps(dir) {
  const found = []
  const walk = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names) {
      const full = path.join(current, name)
      let stat = null
      try { stat = fs.statSync(full) } catch { continue }
      if (stat.isDirectory()) walk(full)
      else if (/\.(?:tmp|bak)$/u.test(name)) found.push(path.relative(dir, full))
    }
  }
  walk(dir)
  return found
}

function bakFiles(dir) {
  return leftoverTemps(dir).filter((name) => name.endsWith('.bak'))
}

function jsonlNamesOf(dir, typeId) {
  try {
    return fs.readdirSync(path.join(dir, 'library', typeId)).filter((name) => name.endsWith('.jsonl')).sort()
  } catch {
    return []
  }
}

function bytesOfJsonl(dir, typeId) {
  return jsonlNamesOf(dir, typeId)
    .reduce((sum, name) => sum + fs.statSync(path.join(dir, 'library', typeId, name)).size, 0)
}

function readJsonl(dir, typeId) {
  const out = []
  for (const name of jsonlNamesOf(dir, typeId)) {
    const text = fs.readFileSync(path.join(dir, 'library', typeId, name), 'utf8')
    for (const line of text.split('\n')) if (line.trim() !== '') out.push(JSON.parse(line))
  }
  return out
}

function appendRowToFamilyFile(dir, family, extraRow) {
  fs.appendFileSync(path.join(dir, familyRelPath('ty_dev', family)), `${JSON.stringify(extraRow)}\n`, 'utf8')
}

/** 把文件最后一行截掉（模拟外部截断丢行）。 */
function dropLastLine(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  lines.pop()
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
}

const TYPES = [{ id: 'ty_dev', name: '开发' }]

// ─────────────────────────────────────────────────────────────────────────────
// A. 提交成功后 `.bak` 立即删除失败（被占用）→ 残留对布局/扫描/容量/读的影响
// ─────────────────────────────────────────────────────────────────────────────

test('R11-A1 事务提交后 `.bak` 删除失败（EPERM 注入）：残留不得影响布局判定/扫描/读 manifest/容量口径，且到期后写路径 GC', () => {
  const dir = tempDir('a1')
  const problems = []
  const originalUnlink = fs.unlinkSync
  try {
    seed(dir, TYPES, [row('ex_a', 'aaa'), row('ex_z', 'zzz')])
    const typeDir = path.join(dir, 'library', 'ty_dev')
    // 提交成功后「删除备份」全部被占用：让所有 .bak 的 unlink 抛 EPERM。
    let blocked = 0
    fs.unlinkSync = function patchedUnlink(target) {
      if (String(target).endsWith('.bak')) {
        blocked += 1
        const error = new Error('EPERM: bak in use (R11 注入)')
        error.code = 'EPERM'
        throw error
      }
      return originalUnlink.call(fs, target)
    }
    let writeError = null
    try {
      // 改族（aaa → bbb，旧族 aaa 要 rename 成 .bak 隔离）+ 内容改动（备份 zzz/_index/_type）。
      writeTypeShards(dir, readManifestFile(dir), {
        types: TYPES,
        touchedTypeIds: ['ty_dev'],
        rowsByType: { ty_dev: [row('ex_a', 'bbb'), row('ex_z', 'zzz', { note: 'changed' })] },
      })
    } catch (error) {
      writeError = error
    } finally {
      fs.unlinkSync = originalUnlink
    }
    if (writeError !== null) problems.push(`删除 .bak 失败不应让已提交的事务失败：${writeError.message}`)
    if (blocked === 0) problems.push('注入未生效：本次事务没有产生需要删除的 .bak（无法覆盖“提交后删除失败”这一侧）')
    const residues = bakFiles(dir)
    if (residues.length === 0) problems.push('注入未生效：提交后没有留下任何 .bak 残留')
    const manifest = readManifestFile(dir)
    const declaredNames = manifest.buckets.map((bucket) => path.basename(String(bucket.file))).sort()
    // 读路径与布局判定不得被 .bak 残留干扰。
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) {
      problems.push(`存在提交后残留 .bak 时读库抛错：${readError.message}`)
    } else {
      const rows = readBack.experiences.map((item) => [item.id, item.family, item.note])
      const expected = [['ex_a', 'bbb', undefined], ['ex_z', 'zzz', 'changed']]
      if (JSON.stringify([...rows].sort()) !== JSON.stringify([...expected].sort())) {
        problems.push(`读回内容不对：${JSON.stringify(rows)}（期望 ${JSON.stringify(expected)}）`)
      }
    }
    if (scanFamilyShards(dir).map((entry) => path.basename(entry.file)).sort().join(',') !== declaredNames.join(',')) {
      problems.push(`scanFamilyShards 被 .bak 污染：${JSON.stringify(scanFamilyShards(dir).map((entry) => path.basename(entry.file)))}`)
    }
    if (!familyLayoutPresent(dir)) problems.push('familyLayoutPresent 在只有数据文件 + .bak 的分类目录上返回 false')
    if (!hasShardFiles(dir)) problems.push('hasShardFiles 在分族布局（class 目录存在）上返回 false')
    if (resolveLayout(dir, manifest) !== 'family') problems.push('resolveLayout(manifest) 不是 family')
    if (resolveLayout(dir, null) !== 'family') problems.push('resolveLayout(无 manifest) 不是 family')
    if (shardsMismatch(dir, manifest)) problems.push('shardsMismatch 把 .bak 残留当成分片集合/字节不符（读路径会每读一次自愈重写）')
    // 读是零写盘：manifest / _index / 族文件一个字节都不该变（.bak 残留不触发重建）。
    const beforeRead = snapshot(dir)
    try { readStore(dir) } catch (error) { problems.push(`第二次读库抛错：${error.message}`) }
    if (!sameSnapshot(beforeRead, snapshot(dir))) {
      problems.push(`存在 .bak 残留时读路径写盘了：${describeDiff(beforeRead, snapshot(dir))}`)
    }
    // 容量口径（storageUsage 契约：manifest + 分片/族文件 + 冷档 + legacy，不含 .tmp/.bak）。
    const usage = storageUsage(dir)
    const jsonlNames = jsonlNamesOf(dir, 'ty_dev')
    const jsonlBytes = bytesOfJsonl(dir, 'ty_dev')
    if (Number(usage.bucketFiles) !== jsonlNames.length) problems.push(`storageUsage.bucketFiles=${usage.bucketFiles}，族文件 ${jsonlNames.length} 个`)
    if (Number(usage.bucketBytes) !== jsonlBytes) problems.push(`storageUsage.bucketBytes=${usage.bucketBytes}，族文件字节 ${jsonlBytes}`)
    if (Number(usage.fileCount) !== 1 + jsonlNames.length) problems.push(`storageUsage.fileCount=${usage.fileCount}，期望 manifest 1 + 族文件 ${jsonlNames.length}`)
    if (Number(storageFileCount(dir)) !== 1 + jsonlNames.length) problems.push(`storageFileCount=${storageFileCount(dir)}，期望 ${1 + jsonlNames.length}`)
    if (Number(storageBytes(dir)) !== usage.manifestBytes + jsonlBytes) problems.push(`storageBytes=${storageBytes(dir)}，期望 manifest+族文件 ${usage.manifestBytes + jsonlBytes}`)
    // 到期（>10 分钟）后由写路径 GC：新鲜残留保护的是“可能还要回滚的备份”，不是永久豁免。
    const stale = new Date(Date.now() - 20 * 60 * 1000)
    for (const rel of residues) fs.utimesSync(path.join(dir, rel), stale, stale)
    writeTypeShards(dir, readManifestFile(dir), {
      types: TYPES,
      touchedTypeIds: ['ty_dev'],
      rowsByType: { ty_dev: [row('ex_a', 'bbb', { note: 'again' }), row('ex_z', 'zzz', { note: 'again' })] },
    })
    const leftAfterGc = bakFiles(dir)
    if (leftAfterGc.length > 0) problems.push(`到期 .bak 未被写路径 GC：${JSON.stringify(leftAfterGc)}`)
    let finalStore = null
    try { finalStore = readStore(dir) } catch (error) { problems.push(`GC 后读库抛错：${error.message}`) }
    if (finalStore !== null) {
      const byId = new Map(finalStore.experiences.map((item) => [item.id, item]))
      if (byId.size !== 2 || byId.get('ex_a')?.note !== 'again' || byId.get('ex_z')?.note !== 'again') {
        problems.push(`GC 后读回内容不对：${JSON.stringify([...byId.values()].map((item) => [item.id, item.note]))}`)
      }
    }
    assert.deepEqual(problems, [])
  } finally {
    fs.unlinkSync = originalUnlink
    removeDir(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// B. 同一分类两族同时改（一个成功一个只读）→ 陈旧族隔离与回滚的时序
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 构造「两族同时改」的失败回滚：
 *  - aaa 族两行被搬到 bbb（旧族 aaa 属于陈旧片，要先 rename 成 .bak 隔离）；
 *  - zzz 族内容改动，但族文件只读（数据阶段 rename 成功后失败，触发整体回滚）。
 * `ageStaleFile=true` 时把 aaa 族文件 mtime 调到 30 分钟前（rename 保留 mtime，
 * 于是 cleanupStaleTemps 的 >10 分钟阈值会命中这个刚生成的 .bak）。
 */
function runTwoFamilyRollback(dir, { full, ageStaleFile }) {
  const problems = []
  seed(dir, TYPES, [row('ex_a1', 'aaa'), row('ex_a2', 'aaa'), row('ex_z', 'zzz')])
  const aaaFile = path.join(dir, familyRelPath('ty_dev', 'aaa'))
  const zzzFile = path.join(dir, familyRelPath('ty_dev', 'zzz'))
  if (ageStaleFile) {
    const old = new Date(Date.now() - 30 * 60 * 1000)
    fs.utimesSync(aaaFile, old, old)
  }
  const before = snapshot(dir)
  const nextRows = [row('ex_a1', 'bbb'), row('ex_a2', 'bbb'), row('ex_z', 'zzz', { note: 'changed' })]
  let writeError = null
  try {
    withReadonly(zzzFile, () => {
      if (full) writeStore(dir, { version: 1, types: TYPES, experiences: nextRows }, { layout: FAMILY_LAYOUT })
      else {
        writeTypeShards(dir, readManifestFile(dir), {
          types: TYPES,
          touchedTypeIds: ['ty_dev'],
          rowsByType: { ty_dev: nextRows },
        })
      }
    })
  } catch (error) {
    writeError = error
  }
  if (writeError === null) problems.push('注入未生效：只读族文件 zzz 没有让本次写失败')
  const after = snapshot(dir)
  if (!sameSnapshot(before, after)) {
    problems.push(`失败写之后没有逐字节回到写前状态：${describeDiff(before, after)}`)
  }
  let readBack = null
  let readError = null
  try { readBack = readStore(dir) } catch (error) { readError = error }
  if (readError !== null) {
    problems.push(`回滚后读库抛错（事务说失败，盘却已成不可读半状态）：${readError.message}`)
  } else {
    const rows = readBack.experiences.map((item) => [item.id, item.family, item.note])
    const expected = [['ex_a1', 'aaa', undefined], ['ex_a2', 'aaa', undefined], ['ex_z', 'zzz', undefined]]
    if (JSON.stringify([...rows].sort()) !== JSON.stringify([...expected].sort())) {
      problems.push(`回滚后读回内容不对：${JSON.stringify([...rows].sort())}（期望 ${JSON.stringify([...expected].sort())}）`)
    }
  }
  return problems
}

test('R11-B1 [缺陷] 同一分类两族同时改、一个只读失败：旧族文件 >10 分钟时先被 cleanupStaleTemps 删掉 .bak，回滚无法还原 → 丢行且整库永久不可读（局部写 + 全量写）', () => {
  const dirLocal = tempDir('b1-local')
  const dirFull = tempDir('b1-full')
  const dirControl = tempDir('b1-control')
  const problems = []
  try {
    const localProblems = runTwoFamilyRollback(dirLocal, { full: false, ageStaleFile: true })
    for (const problem of localProblems) problems.push(`[局部写] ${problem}`)
    const fullProblems = runTwoFamilyRollback(dirFull, { full: true, ageStaleFile: true })
    for (const problem of fullProblems) problems.push(`[全量写] ${problem}`)
    // 对照组：同一个剧本、但旧族文件是新鲜的（<10 分钟）。此时 .bak 不被 cleanup 命中，
    // 回滚应当逐字节完整——用来证明缺陷触发点是「rename 保留旧 mtime + 提交前 GC」，
    // 而不是「陈旧片隔离」本身。
    const controlProblems = runTwoFamilyRollback(dirControl, { full: false, ageStaleFile: false })
    for (const problem of controlProblems) problems.push(`[对照·新鲜 mtime] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    for (const dir of [dirLocal, dirFull, dirControl]) removeDir(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// C. `_type.json` 的分类名与另一个分类同名时的事务
// ─────────────────────────────────────────────────────────────────────────────

test('R11-C1 两个分类的 `_type.json` 显示名完全相同：写一个分类不得串改另一个分类的目录/索引，重建与失败回滚都按 typeId 隔离', () => {
  const dir = tempDir('c1')
  const problems = []
  const types = [{ id: 'ty_a', name: '同名分类' }, { id: 'ty_b', name: '同名分类' }]
  const mk = (id, typeId, family, extra = {}) => row(id, family, { typeId, typeName: '同名分类', ...extra })
  try {
    seed(dir, types, [mk('a1', 'ty_a', 'fan'), mk('b1', 'ty_b', 'fan')])
    for (const typeId of ['ty_a', 'ty_b']) {
      const meta = typeOf(dir, typeId)
      if (meta.typeId !== typeId || meta.name !== '同名分类') {
        problems.push(`前置失败：${typeId}/_type.json=${JSON.stringify(meta)}`)
      }
    }
    // 1) 只写 ty_a：ty_b 目录（含 _type/_index/族文件）必须一个字节都不动。
    const before = snapshot(dir)
    writeTypeShards(dir, readManifestFile(dir), {
      types,
      touchedTypeIds: ['ty_a'],
      rowsByType: { ty_a: [mk('a1', 'ty_a', 'fan', { note: 'changed-a' })] },
    })
    const after = snapshot(dir)
    const diff = diffSnapshot(before, after)
    const changedInB = [...diff.added, ...diff.removed, ...diff.changed].filter((key) => key === 'library/ty_b/' || key.startsWith('library/ty_b/'))
    if (changedInB.length > 0) problems.push(`同名分类的局部写串改了另一个分类目录：${JSON.stringify(changedInB)}`)
    let store = null
    let readError = null
    try { store = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) {
      problems.push(`同名分类局部写后读库抛错：${readError.message}`)
    } else {
      for (const typeId of ['ty_a', 'ty_b']) {
        const found = store.types.find((type) => type.id === typeId)
        if (found === undefined || found.name !== '同名分类') problems.push(`读回的 ${typeId} 名字不是“同名分类”：${JSON.stringify(found)}`)
      }
      const byId = new Map(store.experiences.map((item) => [item.id, item]))
      if (byId.get('a1')?.typeId !== 'ty_a' || byId.get('b1')?.typeId !== 'ty_b') {
        problems.push(`同名分类的行被串了 typeId：${JSON.stringify([...byId.values()].map((item) => [item.id, item.typeId]))}`)
      }
    }
    // 2) 两个分类同批写、后一个分类 `_index` 只读：回滚必须逐字节还原两边（含两份同名 `_type.json`）。
    const beforeRollback = snapshot(dir)
    const indexB = path.join(dir, 'library', 'ty_b', '_index.json')
    let writeError = null
    try {
      withReadonly(indexB, () => writeTypeShards(dir, readManifestFile(dir), {
        types,
        touchedTypeIds: ['ty_a', 'ty_b'],
        rowsByType: {
          ty_a: [mk('a1', 'ty_a', 'fan', { note: 'rollback-a' })],
          ty_b: [mk('b1', 'ty_b', 'fan', { note: 'rollback-b' })],
        },
      }))
    } catch (error) {
      writeError = error
    }
    if (writeError === null) problems.push('注入未生效：ty_b 只读 `_index.json` 应让同批写失败')
    if (!sameSnapshot(beforeRollback, snapshot(dir))) {
      problems.push(`同名分类的回滚不彻底：${describeDiff(beforeRollback, snapshot(dir))}`)
    }
    for (const typeId of ['ty_a', 'ty_b']) {
      const meta = typeOf(dir, typeId)
      if (meta.typeId !== typeId || meta.name !== '同名分类') problems.push(`回滚后 ${typeId}/_type.json 被串改：${JSON.stringify(meta)}`)
    }
    // 3) manifest 丢失 → 从两个同名分类目录各自恢复，不得合并/丢一个。
    fs.rmSync(path.join(dir, 'manifest.json'))
    let rebuilt = null
    let rebuildError = null
    try { rebuilt = readStore(dir) } catch (error) { rebuildError = error }
    if (rebuildError !== null) {
      problems.push(`同名分类重建抛错：${rebuildError.message}`)
    } else {
      const ids = rebuilt.types.map((type) => type.id).filter((id) => id === 'ty_a' || id === 'ty_b').sort()
      if (JSON.stringify(ids) !== JSON.stringify(['ty_a', 'ty_b'])) problems.push(`重建后同名分类丢了：${JSON.stringify(ids)}`)
      if (!rebuilt.types.filter((type) => type.id === 'ty_a' || type.id === 'ty_b').every((type) => type.name === '同名分类')) {
        problems.push(`重建后同名分类名字漂移：${JSON.stringify(rebuilt.types.filter((type) => type.id === 'ty_a' || type.id === 'ty_b'))}`)
      }
      const rowIds = rebuilt.experiences.map((item) => item.id).sort()
      if (JSON.stringify(rowIds) !== JSON.stringify(['a1', 'b1'])) problems.push(`重建后行集合不对：${JSON.stringify(rowIds)}`)
    }
    for (const typeId of ['ty_a', 'ty_b']) {
      if (!fs.existsSync(path.join(dir, 'library', typeId, '_index.json'))) problems.push(`重建后 ${typeId}/_index.json 缺失`)
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// D. manifest 存在但 `_index` 缺失时的自愈边界
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `_index` 缺失 + manifest 声明与实际不符（截断 / 同 count 替换）：
 * manifest 仍是可信声明（有 count/hash），但 `_index` 没有可核对的指纹。
 * 应有行为：拒绝读、零写盘（不能把残缺/被替换的内容当事实写回）。
 */
function runIndexMissingManifestConflict(dir, kind) {
  const problems = []
  seed(dir, TYPES, [row('ex_a1', 'fan'), row('ex_a2', 'fan'), row('ex_b1', 'other')])
  const indexFile = path.join(dir, 'library', 'ty_dev', '_index.json')
  const fanFile = path.join(dir, familyRelPath('ty_dev', 'fan'))
  fs.rmSync(indexFile)
  if (kind === 'truncate') {
    dropLastLine(fanFile)
  } else {
    // 同 count 内容替换：行数不变、hash 变（R6-H01 在 `_index` 存在时会被拒）。
    const lines = fs.readFileSync(fanFile, 'utf8').split('\n').filter((line) => line.trim() !== '')
    const tampered = lines.map((line) => {
      const rowJson = JSON.parse(line)
      return JSON.stringify({ ...rowJson, intent: 'TAMPERED' })
    })
    fs.writeFileSync(fanFile, `${tampered.join('\n')}\n`, 'utf8')
  }
  const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'))
  const diskBefore = snapshot(dir)
  let readBack = null
  let readError = null
  try { readBack = readStore(dir) } catch (error) { readError = error }
  if (readError === null) {
    const rows = readBack.experiences.map((item) => [item.id, item.intent])
    problems.push(
      `[${kind}] 声明冲突被静默接受：读回 ${JSON.stringify(rows)}；`
      + `manifest 声明已写回为 ${JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).buckets.map((bucket) => [path.basename(String(bucket.file)), bucket.count]))}`,
    )
  } else if (!/声明|count|hash|不一致|损坏|拒绝/u.test(String(readError.message))) {
    problems.push(`[${kind}] 拒绝了但报错没有点名声明冲突：${readError.message}`)
  }
  if (!fs.readFileSync(path.join(dir, 'manifest.json')).equals(manifestBefore)) {
    problems.push(`[${kind}] 读路径改写了 manifest（声明不符时不得把少行/篡改内容写成事实）`)
  }
  if (fs.existsSync(indexFile)) problems.push(`[${kind}] 读路径自行补回了 _index.json（声明冲突未裁决前不得提交索引）`)
  if (!sameSnapshot(diskBefore, snapshot(dir))) {
    problems.push(`[${kind}] 拒绝/接受路径改动了磁盘：${describeDiff(diskBefore, snapshot(dir))}`)
  }
  return problems
}

test('R11-D1 [缺陷] manifest 存在但 `_index` 缺失：族文件被截断或同 count 替换时声明核对失败被静默接受，读自愈把残缺/篡改内容写回 manifest', () => {
  const dirTruncate = tempDir('d1-truncate')
  const dirTamper = tempDir('d1-tamper')
  const problems = []
  try {
    for (const problem of runIndexMissingManifestConflict(dirTruncate, 'truncate')) problems.push(`[截断] ${problem}`)
    for (const problem of runIndexMissingManifestConflict(dirTamper, 'tamper')) problems.push(`[替换] ${problem}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirTruncate)
    removeDir(dirTamper)
  }
})

test('R11-D2 `_index` 缺失的宽容侧：纯丢索引（磁盘与 manifest 一致）读零写盘不重建；随后局部写补回索引；外部追加按已提交增长自愈且收敛', () => {
  const dirPure = tempDir('d2-pure')
  const dirGrow = tempDir('d2-grow')
  const problems = []
  try {
    // 1) 纯丢索引：读不重建、不写盘；随后写另一个分类时把缺失索引补回。
    const types = [{ id: 'ty_a', name: '甲' }, { id: 'ty_b', name: '乙' }]
    const mk = (id, typeId, family, extra = {}) => row(id, family, { typeId, typeName: typeId === 'ty_a' ? '甲' : '乙', ...extra })
    seed(dirPure, types, [mk('a1', 'ty_a', 'fan'), mk('b1', 'ty_b', 'fan')])
    const typeADir = path.join(dirPure, 'library', 'ty_a')
    const typeAIndex = path.join(typeADir, '_index.json')
    const typeAFile = path.join(dirPure, familyRelPath('ty_a', 'fan'))
    const fileABefore = fs.readFileSync(typeAFile)
    fs.rmSync(typeAIndex)
    const beforeRead = snapshot(dirPure)
    let first = null
    let firstError = null
    try { first = readStore(dirPure) } catch (error) { firstError = error }
    if (firstError !== null) {
      problems.push(`纯丢索引时读库抛错：${firstError.message}`)
    } else {
      const ids = first.experiences.map((item) => item.id).sort()
      if (JSON.stringify(ids) !== JSON.stringify(['a1', 'b1'])) problems.push(`纯丢索引读回 ${JSON.stringify(ids)}（期望 a1/b1）`)
    }
    if (!sameSnapshot(beforeRead, snapshot(dirPure))) {
      problems.push(`纯丢索引的读路径写盘了（读自愈不应在 manifest 一致时重建）：${describeDiff(beforeRead, snapshot(dirPure))}`)
    }
    if (fs.existsSync(typeAIndex)) problems.push('纯丢索引的只读路径自行补回了 _index.json（应等下一次写路径补）')
    // 局部写 ty_b：ty_a 的索引由「按磁盘文件重建」补回，且与 manifest 声明逐项一致。
    writeTypeShards(dirPure, readManifestFile(dirPure), {
      types,
      touchedTypeIds: ['ty_b'],
      rowsByType: { ty_b: [mk('b1', 'ty_b', 'fan', { note: 'changed' })] },
    })
    if (!fs.existsSync(typeAIndex)) {
      problems.push('局部写之后 ty_a 的 _index.json 仍未补回')
    } else {
      const index = indexOf(dirPure, 'ty_a')
      const manifest = readManifestFile(dirPure)
      const buckets = manifest.buckets.filter((bucket) => String(bucket.typeId) === 'ty_a')
      if (index.families.length !== buckets.length) {
        problems.push(`补回的 _index.families=${index.families.length} 与 manifest 桶 ${buckets.length} 不一致`)
      }
      for (const bucket of buckets) {
        const name = path.basename(String(bucket.file))
        const entry = (index.families || []).find((item) => path.basename(String(item.file)) === name)
        if (entry === undefined) {
          problems.push(`补回的 _index 缺 ${name}`)
          continue
        }
        for (const key of ['count', 'bytes', 'hash', 'family']) {
          if (String(entry[key]) !== String(bucket[key])) problems.push(`补回的 _index.${key}（${name}）与 manifest 不一致：${String(entry[key])} ≠ ${String(bucket[key])}`)
        }
      }
      if (!fs.readFileSync(typeAFile).equals(fileABefore)) problems.push('补索引时改写了 ty_a 的族文件字节（应从磁盘重建、不动数据）')
      if (typeOf(dirPure, 'ty_a').name !== '甲') problems.push(`补索引后 ty_a/_type.json 名字不对：${JSON.stringify(typeOf(dirPure, 'ty_a'))}`)
    }
    let afterWrite = null
    try { afterWrite = readStore(dirPure) } catch (error) { problems.push(`补索引后读库抛错：${error.message}`) }
    if (afterWrite !== null) {
      const byId = new Map(afterWrite.experiences.map((item) => [item.id, item]))
      if (byId.size !== 2 || byId.get('b1')?.note !== 'changed') problems.push(`补索引后读回内容不对：${JSON.stringify([...byId.values()].map((item) => [item.id, item.note]))}`)
    }
    const convergedBefore = fs.readFileSync(path.join(dirPure, 'manifest.json'))
    readStore(dirPure)
    if (!convergedBefore.equals(fs.readFileSync(path.join(dirPure, 'manifest.json')))) problems.push('补索引后的下一次读仍在重写 manifest（未收敛）')

    // 2) 外部追加（行数增长）+ `_index` 缺失：按已提交增长自愈，随后收敛。
    seed(dirGrow, TYPES, [row('ex_a1', 'fan')])
    const growFile = path.join(dirGrow, familyRelPath('ty_dev', 'fan'))
    fs.rmSync(path.join(dirGrow, 'library', 'ty_dev', '_index.json'))
    appendRowToFamilyFile(dirGrow, 'fan', row('ex_a2', 'fan'))
    let growStore = null
    let growError = null
    try { growStore = readStore(dirGrow) } catch (error) { growError = error }
    if (growError !== null) {
      problems.push(`外部追加 + _index 缺失时读库抛错（增长应被接受并自愈）：${growError.message}`)
    } else {
      const ids = growStore.experiences.map((item) => item.id).sort()
      if (JSON.stringify(ids) !== JSON.stringify(['ex_a1', 'ex_a2'])) problems.push(`外部追加后读回 ${JSON.stringify(ids)}（期望 ex_a1/ex_a2）`)
    }
    const growManifest = readManifestFile(dirGrow)
    if (growManifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0) !== 2) {
      problems.push('外部追加自愈后 manifest 声明条数不是 2')
    }
    if (!fs.existsSync(path.join(dirGrow, 'library', 'ty_dev', '_index.json'))) problems.push('外部追加自愈后没有补回 _index.json')
    else if (Number(indexOf(dirGrow, 'ty_dev').total) !== 2) problems.push(`外部追加自愈后 _index.total=${indexOf(dirGrow, 'ty_dev').total}（期望 2）`)
    const growConverged = fs.readFileSync(path.join(dirGrow, 'manifest.json'))
    readStore(dirGrow)
    if (!growConverged.equals(fs.readFileSync(path.join(dirGrow, 'manifest.json')))) problems.push('外部追加自愈后的下一次读仍在重写 manifest（未收敛）')
    if (fs.readFileSync(growFile, 'utf8').trim().split('\n').filter((line) => line.trim() !== '').length !== 2) {
      problems.push('外部追加自愈改写了族文件行数（读路径不得删行）')
    }
    // 读回的行必须全部来自磁盘（含外部追加行）。
    const diskIds = readJsonl(dirGrow, 'ty_dev').map((item) => item.id).sort()
    if (JSON.stringify(diskIds) !== JSON.stringify(['ex_a1', 'ex_a2'])) problems.push(`外部追加后磁盘行=${JSON.stringify(diskIds)}`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dirPure)
    removeDir(dirGrow)
  }
})
