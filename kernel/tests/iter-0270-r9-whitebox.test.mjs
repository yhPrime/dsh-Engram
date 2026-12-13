/**
 * 0.27.0 P0 分族存储 —— R9 白盒（新角度）
 *
 * 本轮只看四个此前没覆盖的角度：
 *   A. 两阶段写失败回滚的**可见性**：
 *      A1 全量写数据阶段失败（新建族先 rename、只读族后失败）→ 回滚必须删掉本次新建的族文件，
 *         回滚后目录集合 / 文件字节 / `_index` / manifest 与写前逐字节相同；
 *      A2 局部写数据阶段失败 → 已存在族文件逐字节回滚、`_index`/manifest 不动、无 .tmp/.bak 残留；
 *      A3 局部写「先删旧族文件、后写数据」→ 数据阶段失败时删除必须能回滚（否则已提交行丢失）；
 *      A4 数据阶段已提交、`_index` 写失败 → 失败写不得留下只能人工修盘的半状态。
 *   B. manifest 记录 hash，但族文件被换成「同字节不同行序」→ 必须拒绝（hash 顺序敏感）。
 *   C. `_index.created` 在「全量写 ↔ 局部写」交替后的稳定性：created 只随空态出现，
 *      终态 `_index` 与纯全量路径逐字节一致，重建后不漂移。
 *   D. `writeManyAtomicFiles` 残留 `.tmp` / `.bak` 清理：崩溃残留的 .tmp 有 GC、.bak 呢？
 *
 * 约定（与 R8 鲁棒性用例一致）：带 `[缺陷]` 的用例按**应有行为**断言，在 HEAD 上失败即缺陷证据；
 * 不带标记的用例是回归守卫，必须绿。
 *
 * 安全：所有数据目录都建在 os.tmpdir()，用例结束即删；不碰真实经验库，不改仓库内文件。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { readStore, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  familyRelPath,
  readManifestFile,
  scanFamilyShards,
  storageUsage,
  writeFamilyShards,
  writeTypeShards,
} from '../shard-store.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r9-${prefix}-`))
}

function row(id, typeId, family, extra = {}) {
  return {
    id,
    typeId,
    family,
    intent: `intent-${id}`,
    action: `action-${id}`,
    context: ['R9', family],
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

function withReadonly(file, fn) {
  fs.chmodSync(file, 0o444)
  try {
    return fn()
  } finally {
    fs.chmodSync(file, 0o666)
  }
}

function jsonlNames(dir, typeId) {
  try {
    return fs.readdirSync(path.join(dir, 'library', typeId)).filter((name) => name.endsWith('.jsonl')).sort()
  } catch {
    return []
  }
}

/** 递归找出 library/ 下所有包含某段文本的文件（判「行是否还留在盘上」）。 */
function libraryText(dir) {
  const parts = []
  const walk = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names) {
      const full = path.join(current, name)
      try {
        if (fs.statSync(full).isDirectory()) walk(full)
        else parts.push(fs.readFileSync(full, 'utf8'))
      } catch { /* 忽略 */ }
    }
  }
  walk(path.join(dir, 'library'))
  return parts.join('\n')
}

function indexOf(dir, typeId) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'library', typeId, '_index.json'), 'utf8'))
}

function indexBytes(dir, typeId) {
  return fs.readFileSync(path.join(dir, 'library', typeId, '_index.json'))
}

function seedFull(dir, types, experiences) {
  writeStore(dir, { version: 1, types, experiences }, { layout: FAMILY_LAYOUT })
  return readManifestFile(dir)
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 两阶段写失败回滚的可见性
// ─────────────────────────────────────────────────────────────────────────────

test('R9-A1 [缺陷] 全量写数据阶段失败：回滚必须删掉本次新建的族文件（目录集合/字节与写前一致），未提交行不得被读自愈提交', () => {
  const dir = tempDir('a1')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    const manifest = seedFull(dir, types, [row('ex_base', 'ty_dev', 'base'), row('ex_z', 'ty_dev', 'zzz')])
    const before = snapshot(dir)
    const zFile = path.join(dir, familyRelPath('ty_dev', 'zzz'))
    // 行顺序决定写顺序：新族 aaa 排第一 → 先 rename 成功；只读族 zzz 排第三 → rename 失败。
    let writeError = null
    try {
      withReadonly(zFile, () => writeFamilyShards(dir, {
        version: 1,
        types,
        experiences: [
          row('ex_new', 'ty_dev', 'aaa'),
          row('ex_base', 'ty_dev', 'base'),
          row('ex_z', 'ty_dev', 'zzz', { note: 'changed' }),
        ],
      }, manifest))
    } catch (error) {
      writeError = error
    }
    if (writeError === null) problems.push('注入未生效：只读族文件 zzz 应让本次全量写失败（无法证明回滚语义）')
    const after = snapshot(dir)
    const diff = diffSnapshot(before, after)
    if (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) {
      problems.push(
        `回滚后与写前不逐字节相同：新增=${JSON.stringify(diff.added)} 删除=${JSON.stringify(diff.removed)} 改动=${JSON.stringify(diff.changed)}`
        + '（writeManyAtomicFiles 只回滚有 .bak 的旧文件，本次新建的族文件没有 .bak，回滚时被漏掉）',
      )
    }
    // 失败写不得把未提交的行变成「事实」：读自愈若看到残留族文件，会把它写进 manifest（幽灵提交）。
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) {
      problems.push(`失败写之后读库抛错（期望读回写前两行）：${readError.message}`)
    } else {
      const ids = readBack.experiences.map((item) => item.id).sort()
      if (ids.includes('ex_new')) {
        problems.push(`失败写的新族文件被读自愈当成已提交事实：读回 ${JSON.stringify(ids)}（未提交的 ex_new 可见了）`)
      }
      if (ids.length !== 2) problems.push(`失败写之后读回 ${ids.length} 行（期望 2 行）：${JSON.stringify(ids)}`)
    }
    const manifestAfterRead = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    if (manifestAfterRead.buckets.some((bucket) => /aaa~/u.test(String(bucket.file)))) {
      problems.push(`读自愈把未提交的 aaa 族写进了 manifest（幽灵行被永久提交）：${JSON.stringify(manifestAfterRead.buckets.map((b) => path.basename(String(b.file))))}`)
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

test('R9-A2 局部写数据阶段失败：已存在族文件逐字节回滚、`_index`/manifest 不动、无 .tmp/.bak 残留、读回旧值', () => {
  const dir = tempDir('a2')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    seedFull(dir, types, [row('ex_a', 'ty_dev', 'aaa'), row('ex_z', 'ty_dev', 'zzz')])
    const manifest = readManifestFile(dir)
    const before = snapshot(dir)
    const zFile = path.join(dir, familyRelPath('ty_dev', 'zzz'))
    let writeError = null
    try {
      withReadonly(zFile, () => writeTypeShards(dir, manifest, {
        types,
        touchedTypeIds: ['ty_dev'],
        rowsByType: {
          // 族名排序 aaa < zzz：aaa 先 rename 成功（有 .bak），zzz 后失败 → 必须把 aaa 的字节回滚。
          ty_dev: [row('ex_a', 'ty_dev', 'aaa', { note: 'changed' }), row('ex_z', 'ty_dev', 'zzz', { note: 'changed' })],
        },
      }))
    } catch (error) {
      writeError = error
    }
    if (writeError === null) problems.push('注入未生效：只读族文件 zzz 应让本次局部写失败')
    const diff = diffSnapshot(before, snapshot(dir))
    if (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) {
      problems.push(`回滚后与写前不逐字节相同：新增=${JSON.stringify(diff.added)} 删除=${JSON.stringify(diff.removed)} 改动=${JSON.stringify(diff.changed)}`)
    }
    const leftovers = fs.readdirSync(path.join(dir, 'library', 'ty_dev')).filter((name) => /\.(?:tmp|bak)$/u.test(name))
    if (leftovers.length > 0) problems.push(`失败写残留临时/备份文件：${JSON.stringify(leftovers)}`)
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) {
      problems.push(`回滚后读库抛错：${readError.message}`)
    } else {
      const byId = new Map(readBack.experiences.map((item) => [item.id, item]))
      if (byId.get('ex_a')?.note !== undefined || byId.get('ex_z')?.note !== undefined) {
        problems.push('回滚后读到的仍是新内容（旧字节没恢复）')
      }
      if (byId.size !== 2) problems.push(`回滚后读回 ${byId.size} 行（期望 2）`)
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

test('R9-A3 [缺陷] 局部写「先删旧族文件、后写数据」：数据阶段失败时旧族文件与行必须可回滚，不得丢行/永久不可读', () => {
  const dir = tempDir('a3')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    seedFull(dir, types, [row('ex_old', 'ty_dev', 'old')])
    const manifest = readManifestFile(dir)
    const oldFile = path.join(dir, familyRelPath('ty_dev', 'old'))
    const newFile = path.join(dir, familyRelPath('ty_dev', 'new'))
    // 故障注入：本次要新建的族文件路径被目录占住（rename 阶段 copyFileSync/rename 必失败）。
    // 这条路径就是 engram_record「显式 family 重归档」走的局部写：旧族文件会先被当成 stale 删掉。
    fs.mkdirSync(newFile, { recursive: true })
    let writeError = null
    try {
      writeTypeShards(dir, manifest, {
        types,
        touchedTypeIds: ['ty_dev'],
        rowsByType: { ty_dev: [row('ex_old', 'ty_dev', 'new')] },
      })
    } catch (error) {
      writeError = error
    }
    fs.rmdirSync(newFile)
    if (writeError === null) problems.push('注入未生效：新族文件路径被目录占住，本次局部写应失败')
    if (!fs.existsSync(oldFile)) {
      problems.push('旧族文件 old 在失败写之后已消失（stale 删除发生在写数据之前，且回滚不恢复被删文件）')
    }
    if (!libraryText(dir).includes('ex_old')) {
      problems.push('已提交行 ex_old 在失败写之后从 library/ 彻底消失（数据丢失）')
    }
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) {
      problems.push(`失败写把库留在 readStore 永久拒绝的状态（恢复注入物后仍不可读）：${readError.message}`)
    } else if (!readBack.experiences.some((item) => item.id === 'ex_old')) {
      problems.push(`失败写之后读回 ${JSON.stringify(readBack.experiences.map((item) => item.id))}，丢了已提交行 ex_old`)
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

test('R9-A4 [缺陷] 数据阶段已提交而 `_index` 写失败：失败写不得留下不可读半状态；恢复写权限后必须能回滚或自愈', () => {
  const dir = tempDir('a4')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    seedFull(dir, types, [row('ex_old', 'ty_dev', 'old')])
    const manifest = readManifestFile(dir)
    const before = snapshot(dir)
    const indexFile = path.join(dir, 'library', 'ty_dev', '_index.json')
    let writeError = null
    try {
      withReadonly(indexFile, () => writeTypeShards(dir, manifest, {
        types,
        touchedTypeIds: ['ty_dev'],
        rowsByType: { ty_dev: [row('ex_old', 'ty_dev', 'new')] },
      }))
    } catch (error) {
      writeError = error
    }
    if (writeError === null) problems.push('注入未生效：只读 `_index.json` 应让本次局部写在索引阶段失败')
    const diff = diffSnapshot(before, snapshot(dir))
    // 失败写要么整体回滚（与写前逐字节相同），要么完整提交（`_index`/manifest 与磁盘一致且可读）。
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) {
      problems.push(`恢复写权限后 readStore 仍永久拒绝（无回滚、无自愈路径，只能人工修盘）：${readError.message}`)
    }
    if (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) {
      const manifestNow = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
      const indexNow = indexOf(dir, 'ty_dev')
      const missingDeclared = [
        ...manifestNow.buckets.map((bucket) => path.basename(String(bucket.file))),
        ...(Array.isArray(indexNow.families) ? indexNow.families : []).map((item) => path.basename(String(item.file))),
      ].filter((name) => !fs.existsSync(path.join(dir, 'library', 'ty_dev', name)))
      problems.push(
        `失败写不是整体回滚也不是完整提交：新增=${JSON.stringify(diff.added)} 删除=${JSON.stringify(diff.removed)} 改动=${JSON.stringify(diff.changed)}`
        + `；manifest/_index 仍声明已不存在的族文件 ${JSON.stringify([...new Set(missingDeclared)])}`,
      )
    }
    if (readError === null && readBack !== null && !readBack.experiences.some((item) => item.id === 'ex_old')) {
      problems.push(`恢复后读回 ${JSON.stringify(readBack.experiences.map((item) => item.id))}，丢了行 ex_old`)
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// B. manifest hash 与「同字节不同行序」
// ─────────────────────────────────────────────────────────────────────────────

test('R9-B1 manifest 记录 hash、族文件被换成同字节不同行序：必须拒绝且不改写盘；恢复原字节后可正常读', () => {
  const dir = tempDir('b1')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    seedFull(dir, types, [
      row('ex_a', 'ty_dev', '甲', { note: 'aaaaaaaa' }),
      row('ex_b', 'ty_dev', '甲', { note: 'bbbb' }),
    ])
    const file = path.join(dir, familyRelPath('ty_dev', '甲'))
    const original = fs.readFileSync(file)
    const lines = original.toString('utf8').split('\n').filter((line) => line !== '')
    if (lines.length !== 2) problems.push(`前置失败：族文件应有 2 行，实际 ${lines.length}`)
    const reordered = Buffer.from(`${[lines[1], lines[0]].join('\n')}\n`, 'utf8')
    if (original.length !== reordered.length) problems.push('前置失败：行序交换后字节数应保持不变')
    if (original.equals(reordered)) problems.push('前置失败：行序交换后内容应变化')
    fs.writeFileSync(file, reordered)
    // manifest 的 hash 是「按行序重算文本」的指纹；bytes 只能证明长度，顺序靠 hash。
    const manifest = readManifestFile(dir)
    const declared = manifest.buckets.find((bucket) => path.basename(String(bucket.file)) === path.basename(file))
    if (declared === undefined) problems.push('前置失败：manifest 没登记该族文件')
    const scanned = scanFamilyShards(dir).find((entry) => path.basename(entry.file) === path.basename(file))
    if (scanned === undefined) problems.push('前置失败：scanFamilyShards 没扫到该族文件')
    if (declared !== undefined && scanned !== undefined) {
      if (Number(scanned.bytes) !== Number(declared.bytes)) problems.push('前置失败：同字节替换后 bytes 应仍相等')
      if (String(scanned.hash) === String(declared.hash)) problems.push('前置失败：行序不同时 hash 应不同（hash 必须顺序敏感）')
    }
    const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'))
    let readError = null
    try { readStore(dir) } catch (error) { readError = error }
    if (readError === null) {
      problems.push('同字节不同行序的族文件被当成经验读出来了（未拒绝）')
    } else if (!/hash|声明不一致/u.test(String(readError.message))) {
      problems.push(`拒绝理由不是 hash/声明不符：${readError.message}`)
    }
    if (!fs.readFileSync(path.join(dir, 'manifest.json')).equals(manifestBefore)) {
      problems.push('被拒绝的读改写了 manifest（拒绝路径不得写盘）')
    }
    if (!fs.readFileSync(file).equals(reordered)) problems.push('被拒绝的读改写了族文件')
    // 还原原字节：应当恢复正常（证明拒绝不是因为别的原因把库读坏）。
    fs.writeFileSync(file, original)
    let readBack = null
    let restoreError = null
    try { readBack = readStore(dir) } catch (error) { restoreError = error }
    if (restoreError !== null) problems.push(`还原原字节后读库仍失败：${restoreError.message}`)
    else if (readBack.experiences.length !== 2) problems.push(`还原原字节后读回 ${readBack.experiences.length} 行（期望 2）`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// C. `_index.created` 在「全量写 ↔ 局部写」交替后的稳定性
// ─────────────────────────────────────────────────────────────────────────────

test('R9-C1 `_index.created` 交替写稳定性：created 只随空态出现、终态 `_index` 与纯全量路径逐字节一致、重建不漂移', () => {
  const dir = tempDir('c1')
  const baselineDir = tempDir('c1-base')
  const problems = []
  try {
    const types = [{ id: 'ty_e', name: '空分类' }, { id: 'ty_a', name: '甲' }]
    const stable = [row('a1', 'ty_a', 'f')]
    const checkIndex = (label) => {
      const index = indexOf(dir, 'ty_e')
      const diskNames = jsonlNames(dir, 'ty_e')
      const familyNames = (Array.isArray(index.families) ? index.families : []).map((item) => path.basename(String(item.file))).sort()
      if (JSON.stringify(familyNames) !== JSON.stringify(diskNames)) {
        problems.push(`${label}：_index.families=${JSON.stringify(familyNames)} 与磁盘族文件 ${JSON.stringify(diskNames)} 不一致`)
      }
      const total = Number(index.total) || 0
      const sum = (Array.isArray(index.families) ? index.families : []).reduce((acc, item) => acc + (Number(item.count) || 0), 0)
      if (total !== sum) problems.push(`${label}：_index.total=${total} 与 families 合计 ${sum} 不一致`)
      if (total === 0 && index.created !== true) problems.push(`${label}：空分类 _index.created 应为 true，实际 ${JSON.stringify(index.created)}`)
      if (total > 0 && Object.hasOwn(index, 'created')) problems.push(`${label}：已有行仍在 _index 里带 created=true（历史漂移）`)
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
      if (!manifest.types.some((type) => type.id === 'ty_e')) problems.push(`${label}：manifest.types 丢了空分类 ty_e`)
      return index
    }
    writeStore(dir, { version: 1, types, experiences: stable }, { layout: FAMILY_LAYOUT })
    writeStore(baselineDir, { version: 1, types, experiences: stable }, { layout: FAMILY_LAYOUT })
    checkIndex('① 全量写（空分类）')
    // ② 局部写给空分类加行：created 必须撤掉。
    let manifest = readManifestFile(dir)
    writeTypeShards(dir, manifest, {
      types, touchedTypeIds: ['ty_e'], rowsByType: { ty_e: [row('e1', 'ty_e', 'g')] },
    })
    const afterRows = checkIndex('② 局部写加行')
    if (afterRows.created === true) problems.push('② 局部写加行后 _index.created 仍为 true（一旦有行必须撤掉）')
    // ③ 局部写只碰别的分类：空/非空分类的 _index 必须一个字节都不动。
    const eIndexBefore = indexBytes(dir, 'ty_e')
    manifest = readManifestFile(dir)
    writeTypeShards(dir, manifest, {
      types, touchedTypeIds: ['ty_a'], rowsByType: { ty_a: [row('a1', 'ty_a', 'f', { note: 'x' })] },
    })
    if (!indexBytes(dir, 'ty_e').equals(eIndexBefore)) problems.push('③ 碰别的分类的局部写改动了 ty_e 的 _index（未触及分类必须不动）')
    checkIndex('③ 局部写别的分类')
    // ④ 局部写把该分类清空：created 必须回来，且族文件/索引条目一起清掉。
    manifest = readManifestFile(dir)
    writeTypeShards(dir, manifest, { types, touchedTypeIds: ['ty_e'], rowsByType: { ty_e: [] } })
    checkIndex('④ 局部写清空')
    // ⑤ 再全量写（空分类）+ ⑥ 删 manifest 重建：终态必须与纯全量路径逐字节一致。
    writeStore(dir, { version: 1, types, experiences: stable }, { layout: FAMILY_LAYOUT })
    checkIndex('⑤ 再次全量写')
    if (!indexBytes(dir, 'ty_e').equals(indexBytes(baselineDir, 'ty_e'))) {
      problems.push(`⑤ 交替写终态 _index 与纯全量路径不是逐字节一致：\n  交替=${indexBytes(dir, 'ty_e').toString('utf8')}\n  基线=${indexBytes(baselineDir, 'ty_e').toString('utf8')}`)
    }
    const baselineTypeBytes = indexBytes(baselineDir, 'ty_e')
    fs.rmSync(path.join(dir, 'manifest.json'))
    let rebuilt = null
    let rebuildError = null
    try { rebuilt = readStore(dir) } catch (error) { rebuildError = error }
    if (rebuildError !== null) problems.push(`⑥ 删 manifest 后重建读失败：${rebuildError.message}`)
    else {
      checkIndex('⑥ 删 manifest 重建')
      if (!indexBytes(dir, 'ty_e').equals(baselineTypeBytes)) problems.push('⑥ 重建后的 _index 与纯全量路径不一致（created/族清单漂移）')
      const ids = rebuilt.experiences.map((item) => item.id)
      if (!ids.includes('a1') || ids.length !== 1) problems.push(`⑥ 重建后读回 ${JSON.stringify(ids)}（期望只有 a1）`)
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
    removeDir(baselineDir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// D. `writeManyAtomicFiles` 残留 `.tmp` / `.bak` 清理
// ─────────────────────────────────────────────────────────────────────────────

test('R9-D1 崩溃残留 .tmp（>10 分钟）被写盘清理：局部写清本分类、写 manifest 清根目录；新鲜 .tmp 不被误删、不被当成族文件读', () => {
  const dir = tempDir('d1')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    seedFull(dir, types, [row('ex_a', 'ty_dev', 'base')])
    const typeDir = path.join(dir, 'library', 'ty_dev')
    const staleTmp = path.join(typeDir, 'base~deadbeef.jsonl.1.2.3.tmp')
    const freshTmp = path.join(typeDir, 'base~deadbeef.jsonl.4.5.6.tmp')
    const rootTmp = path.join(dir, 'manifest.json.7.8.9.tmp')
    for (const file of [staleTmp, freshTmp, rootTmp]) fs.writeFileSync(file, '{"partial":')
    const old = new Date(Date.now() - 20 * 60 * 1000)
    fs.utimesSync(staleTmp, old, old)
    fs.utimesSync(rootTmp, old, old)
    writeTypeShards(dir, readManifestFile(dir), {
      types, touchedTypeIds: ['ty_dev'], rowsByType: { ty_dev: [row('ex_a', 'ty_dev', 'base', { note: 'x' })] },
    })
    if (fs.existsSync(staleTmp)) problems.push('局部写后本分类的陈旧 .tmp 仍在（cleanupStaleTemps 应清掉 >10 分钟的 .tmp）')
    if (fs.existsSync(rootTmp)) problems.push('写 manifest 后根目录的陈旧 .tmp 仍在（writeFileAtomic 应清掉 manifest.json.*.tmp）')
    if (!fs.existsSync(freshTmp)) problems.push('新鲜的 .tmp（未超过 10 分钟）被误删（阈值不该被绕过）')
    const scanned = scanFamilyShards(dir).map((entry) => path.basename(entry.file))
    if (scanned.some((name) => /\.(?:tmp|bak)$/u.test(name))) problems.push(`scanFamilyShards 把临时/备份文件当成族文件：${JSON.stringify(scanned)}`)
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) problems.push(`存在 .tmp/.bak 残留时读库抛错：${readError.message}`)
    else if (readBack.experiences.length !== 1) problems.push(`存在残留时读回 ${readBack.experiences.length} 行（期望 1）`)
    const manifest = readManifestFile(dir)
    if (manifest.buckets.some((bucket) => /\.(?:tmp|bak)$/u.test(String(bucket.file)))) {
      problems.push('manifest 把临时/备份文件登记成了分片')
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

test('R9-D2 [缺陷] 崩溃残留 .bak 无任何清理路径：局部写/全量写之后仍在，且不计入 storageUsage（容量闸看不见）', () => {
  const dir = tempDir('d2')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    seedFull(dir, types, [row('ex_a', 'ty_dev', 'base')])
    const typeDir = path.join(dir, 'library', 'ty_dev')
    const staleBak = path.join(typeDir, `${path.basename(familyRelPath('ty_dev', 'base'))}.1234.5678.crash.bak`)
    // 模拟 writeManyAtomicFiles 在 copyFileSync 之后、renameSync 之前被强杀留下的备份。
    fs.writeFileSync(staleBak, '{"id":"ex_ghost","family":"base","intent":"ghost"}\n', 'utf8')
    const old = new Date(Date.now() - 20 * 60 * 1000)
    fs.utimesSync(staleBak, old, old)
    const bakBytes = fs.statSync(staleBak).size
    writeTypeShards(dir, readManifestFile(dir), {
      types, touchedTypeIds: ['ty_dev'], rowsByType: { ty_dev: [row('ex_a', 'ty_dev', 'base', { note: 'x' })] },
    })
    if (fs.existsSync(staleBak)) problems.push('局部写（已清理陈旧 .tmp）之后崩溃残留的 .bak 仍在：writeManyAtomicFiles 只回滚不改写 .bak，也没有任何 .bak 的 GC 路径')
    writeStore(dir, { version: 1, types, experiences: [row('ex_a', 'ty_dev', 'base', { note: 'y' })] }, { layout: FAMILY_LAYOUT })
    if (fs.existsSync(staleBak)) problems.push('全量写之后崩溃残留的 .bak 仍在（flush/重写族文件都不会顺手清 .bak）')
    const usage = storageUsage(dir)
    const jsonlBytes = fs.readdirSync(typeDir)
      .filter((name) => name.endsWith('.jsonl'))
      .reduce((sum, name) => sum + fs.statSync(path.join(typeDir, name)).size, 0)
    const jsonlCount = jsonlNames(dir, 'ty_dev').length
    if (Number(usage.bucketBytes) !== jsonlBytes) {
      problems.push(`storageUsage.bucketBytes=${usage.bucketBytes} 与族文件字节合计 ${jsonlBytes} 不一致`)
    }
    if (fs.existsSync(staleBak) && Number(usage.totalBytes) === usage.manifestBytes + jsonlBytes) {
      problems.push(`残留 .bak（${bakBytes}B）不计入 storageUsage.totalBytes（=${usage.totalBytes}）：容量闸/用量面板看不见这份泄漏`)
    }
    if (Number(usage.fileCount) !== 1 + jsonlCount) {
      problems.push(`storageUsage.fileCount=${usage.fileCount}，期望 manifest 1 + 族文件 ${jsonlCount}`)
    }
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) problems.push(`.bak 残留时读库抛错：${readError.message}`)
    else if (readBack.experiences.length !== 1) problems.push(`.bak 残留时读回 ${readBack.experiences.length} 行（期望 1；.bak 不得被当族文件读）`)
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})
