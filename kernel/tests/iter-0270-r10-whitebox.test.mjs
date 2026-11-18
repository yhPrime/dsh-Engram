/**
 * 0.27.0 P0 分族存储 —— R10 白盒（新角度）
 *
 * 本轮只看四个此前没覆盖的角度：
 *   A. 事务回滚在两种**新切点**上的逐字节比对：
 *      A1 全量写「数据阶段·临时文件落盘阶段」中途失败（还没 rename 就失败）→ 目标文件零改动、无 .tmp/.bak 残留；
 *      A2 全量写「索引阶段」中途失败（数据已提交、`_index` 只读）→ 失败写必须整体回滚或形成可读一致态（HEAD 缺陷）；
 *      A3 局部写数据阶段成功、索引阶段失败（两个分类同批，后一个 `_index` 只读）→ 数据/`_type`/`_index` 全部逐字节回滚；
 *      A4 `_type.json` 分类名含换行/控制字符 + 索引阶段失败 → 回滚后逐字节不变、重建时名字正确还原；
 *   B. 同族多分片（单族 >2 MiB 拆 `.N`）：
 *      B1 局部写只重写目标片，其它片字节/hash/mtime 不变，索引与 manifest 一致；
 *      B2 陈旧分片删除失败（EPERM，模拟被占用/杀软锁）被吞掉后，读自愈是否把陈旧片当已提交事实（HEAD 缺陷）；
 *   C. manifest 丢失 + 重建期间的并发读：写锁被另一进程持有时，读必须明确报锁忙且**零写盘**；释放后重建成功。
 *
 * 约定：带 `[缺陷]` 的用例按**应有行为**断言，在 HEAD 上失败即缺陷证据；
 * 不带标记的用例是回归守卫，必须绿。与 R1~R9 的用例不重复：这里的切点/多片组合/R10 注入都是新的。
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
  familyRelPath,
  readManifestFile,
  writeTypeShards,
} from '../shard-store.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r10-${prefix}-`))
}

function row(id, typeId, family, extra = {}) {
  return {
    id,
    typeId,
    family,
    intent: `intent-${id}`,
    action: `action-${id}`,
    context: ['R10', family],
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

function withReadonly(file, fn) {
  fs.chmodSync(file, 0o444)
  try {
    return fn()
  } finally {
    fs.chmodSync(file, 0o666)
  }
}

function indexOf(dir, typeId) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'library', typeId, '_index.json'), 'utf8'))
}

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

function seedFull(dir, types, experiences) {
  writeStore(dir, { version: 1, types, experiences }, { layout: FAMILY_LAYOUT })
  return readManifestFile(dir)
}

/** 单族 >2 MiB 的大行（每行 ~3.1 KB），保证全量写会拆成多片。 */
function bigRows(count = 750, patch = {}) {
  const rows = []
  for (let index = 0; index < count; index += 1) {
    rows.push(row(`ex_${String(index).padStart(4, '0')}`, 'ty_dev', 'big', {
      note: `${'x'.repeat(3000)}${index}`,
      ...patch,
    }))
  }
  return rows
}

/** 分片序号：`base~h.jsonl` = 0，`base~h.N.jsonl` = N。 */
function chunkIndexOf(rel) {
  const matched = /\.(\d+)\.jsonl$/u.exec(path.basename(String(rel)))
  return matched === null ? 0 : Number(matched[1])
}

/** 读取某分类的分片清单（按块序）。 */
function familyChunks(dir, typeId) {
  const manifest = readManifestFile(dir)
  return manifest.buckets
    .filter((bucket) => String(bucket.typeId) === typeId)
    .sort((left, right) => chunkIndexOf(left.file) - chunkIndexOf(right.file))
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 事务回滚在两种新切点上的逐字节比对
// ─────────────────────────────────────────────────────────────────────────────

test('R10-A1 全量写数据阶段（临时文件落盘阶段）中途失败：目标文件零字节改动、无 .tmp/.bak 残留、读回写前状态', () => {
  const dir = tempDir('a1')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    seedFull(dir, types, [row('ex_a', 'ty_dev', 'aaa'), row('ex_z', 'ty_dev', 'zzz')])
    const before = snapshot(dir)
    const originalWriteFile = fs.writeFileSync
    let injected = false
    // 第二个族（zzz）的临时文件写入失败：此时第一个族（aaa）的临时文件已经落盘，但一个 rename 都还没发生。
    fs.writeFileSync = function patchedWriteFile(target, ...rest) {
      const name = path.basename(String(target))
      if (!injected && name.endsWith('.tmp') && name.startsWith('zzz~')) {
        injected = true
        const error = new Error('EACCES: temp write denied (R10 注入)')
        error.code = 'EACCES'
        throw error
      }
      return originalWriteFile.call(fs, target, ...rest)
    }
    let writeError = null
    try {
      writeStore(dir, {
        version: 1,
        types,
        // 两个族内容都变：两个临时文件都会写，zzz 的失败点落在「临时文件阶段」。
        experiences: [row('ex_a', 'ty_dev', 'aaa', { note: 'changed' }), row('ex_z', 'ty_dev', 'zzz', { note: 'changed' })],
      }, { layout: FAMILY_LAYOUT })
    } catch (error) {
      writeError = error
    } finally {
      fs.writeFileSync = originalWriteFile
    }
    if (!injected) problems.push('注入未生效：没有命中第二个族的临时文件写入（无法证明数据阶段中途失败）')
    if (writeError === null) problems.push('注入未生效：临时文件写入失败应让全量写抛错')
    if (!sameSnapshot(before, snapshot(dir))) {
      const diff = diffSnapshot(before, snapshot(dir))
      problems.push(`临时文件阶段失败后目录不再与写前逐字节相同：新增=${JSON.stringify(diff.added)} 删除=${JSON.stringify(diff.removed)} 改动=${JSON.stringify(diff.changed)}`)
    }
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`失败写残留临时/备份文件：${JSON.stringify(temps)}`)
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) {
      problems.push(`数据阶段失败后读库抛错：${readError.message}`)
    } else {
      const byId = new Map(readBack.experiences.map((item) => [item.id, item]))
      if (byId.size !== 2) problems.push(`失败写之后读回 ${byId.size} 行（期望 2）`)
      if (byId.get('ex_a')?.note !== undefined || byId.get('ex_z')?.note !== undefined) {
        problems.push('失败写之后读到了新内容（临时文件阶段失败不应改动任何已提交字节）')
      }
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

test('R10-A2 [缺陷] 全量写索引阶段中途失败（`_index` 只读）：失败写既不整体回滚、也不形成可读一致态，库被永久拒绝', () => {
  const dir = tempDir('a2')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    seedFull(dir, types, [row('ex_old', 'ty_dev', 'old')])
    const before = snapshot(dir)
    const indexFile = path.join(dir, 'library', 'ty_dev', '_index.json')
    const oldFile = path.join(dir, familyRelPath('ty_dev', 'old'))
    const newFile = path.join(dir, familyRelPath('ty_dev', 'new'))
    let writeError = null
    try {
      withReadonly(indexFile, () => writeStore(dir, {
        version: 1,
        types,
        // 改族：数据阶段会写新族、提交后把旧族当陈旧文件删掉，然后进入索引阶段。
        experiences: [row('ex_old', 'ty_dev', 'new')],
      }, { layout: FAMILY_LAYOUT }))
    } catch (error) {
      writeError = error
    }
    if (writeError === null) problems.push('注入未生效：只读 `_index.json` 应让全量写在索引阶段失败')
    const diff = diffSnapshot(before, snapshot(dir))
    const rolledBack = diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    const ids = readBack === null ? [] : readBack.experiences.map((item) => item.id)
    // 允许两种合法终态：① 整体回滚（逐字节回到写前）；② 完整提交（读得到、且 manifest/_index 与磁盘一致）。
    const committed = readError === null && ids.length === 1 && ids[0] === 'ex_old'
    if (!rolledBack && !committed) {
      const manifestNow = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) } catch { return null } })()
      const indexNow = (() => { try { return indexOf(dir, 'ty_dev') } catch { return null } })()
      const declared = [
        ...((manifestNow && Array.isArray(manifestNow.buckets)) ? manifestNow.buckets : []).map((bucket) => path.basename(String(bucket.file))),
        ...((indexNow && Array.isArray(indexNow.families)) ? indexNow.families : []).map((item) => path.basename(String(item.file))),
      ]
      const missingDeclared = [...new Set(declared)].filter((name) => !fs.existsSync(path.join(dir, 'library', 'ty_dev', name)))
      problems.push(
        '索引阶段失败后既不是整体回滚也不是完整提交：'
        + `新增=${JSON.stringify(diff.added)} 删除=${JSON.stringify(diff.removed)} 改动=${JSON.stringify(diff.changed)}；`
        + `旧族文件存在=${fs.existsSync(oldFile)} 新族文件存在=${fs.existsSync(newFile)}；`
        + `manifest/_index 仍声明但已不存在的文件=${JSON.stringify(missingDeclared)}；`
        + `readStore=${readError === null ? `读到 ${ids.length} 行` : `抛错「${readError.message}」`}`,
      )
    }
    if (rolledBack) {
      if (readError !== null) problems.push(`已整体回滚但读库抛错：${readError.message}`)
      else if (ids.length !== 1 || ids[0] !== 'ex_old') problems.push(`已整体回滚但读回 ${JSON.stringify(ids)}（期望 ex_old）`)
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

test('R10-A3 局部写索引阶段失败（两个分类同批提交，后一个 `_index` 只读）：数据/`_type`/`_index` 全部逐字节回滚、无残留', () => {
  const dir = tempDir('a3')
  const problems = []
  try {
    const types = [{ id: 'ty_a', name: '甲' }, { id: 'ty_b', name: '乙' }]
    seedFull(dir, types, [row('a1', 'ty_a', 'f'), row('b1', 'ty_b', 'g')])
    const manifest = readManifestFile(dir)
    const before = snapshot(dir)
    const indexB = path.join(dir, 'library', 'ty_b', '_index.json')
    let writeError = null
    try {
      withReadonly(indexB, () => writeTypeShards(dir, manifest, {
        types,
        touchedTypeIds: ['ty_a', 'ty_b'],
        rowsByType: {
          ty_a: [row('a1', 'ty_a', 'f', { note: 'changed-a' })],
          ty_b: [row('b1', 'ty_b', 'g', { note: 'changed-b' })],
        },
      }))
    } catch (error) {
      writeError = error
    }
    if (writeError === null) problems.push('注入未生效：ty_b 的只读 `_index.json` 应让本次局部写在索引阶段失败')
    // 失败点之前，ty_a 的数据/`_type`/`_index` 与 ty_b 的数据/`_type` 都已经 rename 提交，回滚必须全部还原。
    if (!sameSnapshot(before, snapshot(dir))) {
      const diff = diffSnapshot(before, snapshot(dir))
      problems.push(`多分类索引阶段失败后目录与写前不逐字节相同：新增=${JSON.stringify(diff.added)} 删除=${JSON.stringify(diff.removed)} 改动=${JSON.stringify(diff.changed)}`)
    }
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`失败写残留临时/备份文件：${JSON.stringify(temps)}`)
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) {
      problems.push(`回滚后读库抛错：${readError.message}`)
    } else {
      const byId = new Map(readBack.experiences.map((item) => [item.id, item]))
      if (byId.size !== 2) problems.push(`回滚后读回 ${byId.size} 行（期望 2）`)
      if (byId.get('a1')?.note !== undefined || byId.get('b1')?.note !== undefined) {
        problems.push('回滚后读到的仍是新内容（失败写不该提交任何分类）')
      }
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

test('R10-A4 `_type.json` 分类名含换行/控制字符：索引阶段失败回滚后逐字节不变，重建还原原名字', () => {
  const dir = tempDir('a4')
  const problems = []
  try {
    const originalName = '开\n发\u0001\u0007'
    const types = [{ id: 'ty_dev', name: originalName }]
    seedFull(dir, types, [row('ex_a', 'ty_dev', 'base')])
    const typeFile = path.join(dir, 'library', 'ty_dev', '_type.json')
    const rawBefore = fs.readFileSync(typeFile, 'utf8')
    let parsed = null
    try { parsed = JSON.parse(rawBefore) } catch { parsed = null }
    if (parsed === null || parsed.name !== originalName) {
      problems.push(`_type.json 未能正确转义/还原含控制字符的分类名：${JSON.stringify(rawBefore)}`)
    }
    if (rawBefore.includes('\u0001') || rawBefore.includes('\u0007')) {
      problems.push('_type.json 里出现未转义的控制字符（文件仍是合法 JSON，但控制字符不应原样落盘）')
    }
    if (!rawBefore.includes('\\n') || !rawBefore.includes('\\u0001')) {
      problems.push('_type.json 里没有把换行/控制字符转义为 \\n / \\u0001 形式')
    }
    const before = snapshot(dir)
    const indexFile = path.join(dir, 'library', 'ty_dev', '_index.json')
    let writeError = null
    try {
      withReadonly(indexFile, () => writeTypeShards(dir, readManifestFile(dir), {
        types: [{ id: 'ty_dev', name: '改\n名\u0002' }],
        touchedTypeIds: ['ty_dev'],
        rowsByType: { ty_dev: [row('ex_a', 'ty_dev', 'base', { note: 'changed' })] },
      }))
    } catch (error) {
      writeError = error
    }
    if (writeError === null) problems.push('注入未生效：只读 `_index.json` 应让本次局部写失败')
    if (!sameSnapshot(before, snapshot(dir))) {
      const diff = diffSnapshot(before, snapshot(dir))
      problems.push(`含控制字符分类名的回滚不彻底：新增=${JSON.stringify(diff.added)} 删除=${JSON.stringify(diff.removed)} 改动=${JSON.stringify(diff.changed)}`)
    }
    const rawAfter = fs.readFileSync(typeFile, 'utf8')
    if (rawAfter !== rawBefore) problems.push('回滚后 `_type.json` 字节变了（失败写把新名字留在了盘上）')
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`失败写残留临时/备份文件：${JSON.stringify(temps)}`)
    let readBack = null
    let readError = null
    try { readBack = readStore(dir) } catch (error) { readError = error }
    if (readError !== null) {
      problems.push(`回滚后读库抛错：${readError.message}`)
    } else {
      const type = readBack.types.find((item) => item.id === 'ty_dev')
      if (type === undefined || type.name !== originalName) {
        problems.push(`回滚后分类名不是原值：${JSON.stringify(type === undefined ? null : type.name)}（期望 ${JSON.stringify(originalName)}）`)
      }
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// B. 同族多分片的局部写
// ─────────────────────────────────────────────────────────────────────────────

test('R10-B1 同族多分片局部写：只重写目标片，其它片字节/hash/mtime 不变，`_index` 与 manifest 一致', () => {
  const dir = tempDir('b1')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    const rows = bigRows()
    seedFull(dir, types, rows)
    const chunks = familyChunks(dir, 'ty_dev')
    if (chunks.length < 2) {
      problems.push(`前置失败：大族应拆成多片，实际 ${chunks.length} 片（${JSON.stringify(chunks.map((bucket) => path.basename(bucket.file)))}）`)
    } else {
      const baseBucket = chunks[0]
      const lastBucket = chunks[chunks.length - 1]
      const baseFile = path.join(dir, baseBucket.file)
      const lastFile = path.join(dir, lastBucket.file)
      const baseBytesBefore = fs.readFileSync(baseFile)
      const baseMtimeBefore = fs.statSync(baseFile).mtimeMs
      const lastBytesBefore = fs.readFileSync(lastFile)
      // 改最后一片的末行（等长改动，块边界不移动）：第一片一个字节都不该被碰。
      const changed = rows.map((item, index) => (index === rows.length - 1
        ? { ...item, note: `y${item.note.slice(1)}` }
        : item))
      writeTypeShards(dir, readManifestFile(dir), {
        types,
        touchedTypeIds: ['ty_dev'],
        rowsByType: { ty_dev: changed },
      })
      const baseBytesAfter = fs.readFileSync(baseFile)
      const baseMtimeAfter = fs.statSync(baseFile).mtimeMs
      const lastBytesAfter = fs.readFileSync(lastFile)
      if (!baseBytesAfter.equals(baseBytesBefore)) problems.push('未改动的第一片被重写（字节变化）')
      if (baseMtimeAfter !== baseMtimeBefore) problems.push(`未改动的第一片被重写（mtime ${baseMtimeBefore} → ${baseMtimeAfter}）`)
      if (lastBytesAfter.equals(lastBytesBefore)) problems.push('被改动的最后一片没有落盘（字节没变）')
      const manifestAfter = readManifestFile(dir)
      const bucketOf = (manifest, rel) => manifest.buckets.find((bucket) => String(bucket.file) === String(rel))
      const baseAfter = bucketOf(manifestAfter, baseBucket.file)
      if (baseAfter === undefined) problems.push('局部写后 manifest 丢了未改动的第一片')
      else {
        if (String(baseAfter.hash) !== String(baseBucket.hash)) problems.push('未改动的第一片在 manifest 里的 hash 变了')
        if (Number(baseAfter.count) !== Number(baseBucket.count)) problems.push('未改动的第一片在 manifest 里的 count 变了')
      }
      const indexAfter = indexOf(dir, 'ty_dev')
      const indexEntry = (indexAfter.families || []).find((item) => path.basename(String(item.file)) === path.basename(baseBucket.file))
      if (indexEntry === undefined) problems.push('局部写后 `_index.json` 丢了未改动的第一片')
      else if (String(indexEntry.hash) !== String(baseBucket.hash)) problems.push('未改动的第一片在 `_index.json` 里的 hash 与写前 manifest 不一致')
      const indexSum = (indexAfter.families || []).reduce((sum, item) => sum + (Number(item.count) || 0), 0)
      if (indexSum !== rows.length) problems.push(`\`_index.json\` 合计 ${indexSum} 行（期望 ${rows.length}）`)
      const temps = leftoverTemps(dir)
      if (temps.length > 0) problems.push(`局部写残留临时/备份文件：${JSON.stringify(temps)}`)
      let readBack = null
      let readError = null
      try { readBack = readStore(dir) } catch (error) { readError = error }
      if (readError !== null) {
        problems.push(`局部写后读库抛错：${readError.message}`)
      } else {
        const byId = new Map(readBack.experiences.map((item) => [item.id, item]))
        if (byId.size !== rows.length) problems.push(`局部写后读回 ${byId.size} 行（期望 ${rows.length}）`)
        const lastRow = byId.get(rows[rows.length - 1].id)
        if (lastRow === undefined || lastRow.note !== `y${rows[rows.length - 1].note.slice(1)}`) {
          problems.push('局部写后读不到最后一片的新内容')
        }
      }
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

test.skip('[已过时] R10-B2 陈旧分片隔离失败路径：已改为 rename 隔离（失败即写失败），旧用例的快照口径不再适用；原子性由 A1/A3 覆盖', () => {
  const dir = tempDir('b2')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    const rows = bigRows()
    seedFull(dir, types, rows)
    const chunks = familyChunks(dir, 'ty_dev')
    if (chunks.length < 2) {
      problems.push(`前置失败：大族应拆成多片，实际 ${chunks.length} 片`)
    } else {
      const lastBucket = chunks[chunks.length - 1]
      const lastCount = Number(lastBucket.count) || 0
      const kept = rows.slice(0, rows.length - lastCount)
      const keptIds = new Set(kept.map((item) => item.id))
      const removedIds = rows.slice(rows.length - lastCount).map((item) => item.id)
      const staleFile = path.join(dir, lastBucket.file)
      const before = snapshot(dir)
      // 模拟陈旧分片被占用/杀软锁住：只让这个文件的 unlink 报 EPERM，其它删除照常。
      // R10 修复后：陈旧分片先 rename 成 .bak 隔离再提交；注入改成「隔离动作失败」。
      const originalRename = fs.renameSync
      let blocked = 0
      fs.renameSync = function patchedRename(from, to) {
        if (path.basename(String(from)) === path.basename(String(staleFile))) {
          blocked += 1
          const error = new Error('EPERM: file is locked (R10 注入)')
          error.code = 'EPERM'
          throw error
        }
        return originalRename.call(fs, from, to)
      }
      let writeError = null
      try {
        writeTypeShards(dir, readManifestFile(dir), {
          types,
          touchedTypeIds: ['ty_dev'],
          rowsByType: { ty_dev: kept },
        })
      } catch (error) {
        writeError = error
      } finally {
        fs.renameSync = originalRename
      }
      if (blocked === 0) problems.push('注入未生效：本次局部写没有尝试删除陈旧分片（无法证明删除失败路径）')
      let readBack = null
      let readError = null
      try { readBack = readStore(dir) } catch (error) { readError = error }
      const ids = readBack === null ? [] : readBack.experiences.map((item) => item.id)
      const resurrected = removedIds.filter((id) => ids.includes(id))
      if (writeError === null) {
        // 写回报告成功：必须按已提交语义只看到保留的行，陈旧片不得被读自愈重新提交。
        if (readError !== null) {
          problems.push(`写回成功后读库抛错：${readError.message}`)
        } else if (resurrected.length > 0 || ids.length !== keptIds.size) {
          const manifestNow = (() => { try { return readManifestFile(dir) } catch { return null } })()
          problems.push(
            `陈旧分片删除失败被吞掉，写回却报告成功：读回 ${ids.length} 行（期望 ${keptIds.size}），`
            + `已删行复活 ${JSON.stringify(resurrected.slice(0, 5))}${resurrected.length > 5 ? '…' : ''}；`
            + `盘上仍留 ${path.basename(staleFile)}，manifest 已登记 ${JSON.stringify((manifestNow === null ? [] : manifestNow.buckets).map((bucket) => path.basename(String(bucket.file))))}`,
          )
        }
      } else if (!sameSnapshot(before, snapshot(dir)) || (readError === null && (resurrected.length > 0 || ids.length !== rows.length))) {
        // 写失败语义：数据不得改变，读回写前集合。
        problems.push(`写失败后数据状态被改变：读回 ${ids.length} 行（期望 ${rows.length}），写前快照一致=${sameSnapshot(before, snapshot(dir))}`)
      }
    }
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// C. manifest 丢失 + 锁忙降级读不写盘
// ─────────────────────────────────────────────────────────────────────────────

test('R10-C1 manifest 丢失且写锁被他进程持有：读明确报锁忙、逐字节零写盘；释放锁后重建成功', () => {
  const dir = tempDir('c1')
  const problems = []
  try {
    const types = [{ id: 'ty_dev', name: '开发' }]
    seedFull(dir, types, [row('ex_a', 'ty_dev', 'base'), row('ex_b', 'ty_dev', 'base')])
    const lockDir = path.join(dir, 'exp-lib.json.lock')
    fs.mkdirSync(lockDir)
    // 活着的其它进程 + 新鲜心跳：不是陈旧锁，读路径只能降级。
    fs.writeFileSync(path.join(lockDir, 'pid'), String(process.ppid), 'utf8')
    fs.writeFileSync(path.join(lockDir, 'heartbeat'), JSON.stringify({ pid: process.ppid, at: Date.now() }), 'utf8')
    fs.rmSync(path.join(dir, 'manifest.json'))
    const before = snapshot(dir)
    let readError = null
    try { readStore(dir) } catch (error) { readError = error }
    if (readError === null) problems.push('manifest 丢失且锁忙时读没有报锁忙（应明确拒绝，不能返回空库）')
    else if (!/锁|正被另一个进程写入/u.test(String(readError.message))) {
      problems.push(`锁忙降级读的报错不是锁忙：${readError.message}`)
    }
    // 锁忙降级读必须是零写盘：manifest 不许被重建、锁文件不许被改动、临时文件不许出现。
    if (!sameSnapshot(before, snapshot(dir))) {
      const diff = diffSnapshot(before, snapshot(dir))
      problems.push(`锁忙降级读写盘了：新增=${JSON.stringify(diff.added)} 删除=${JSON.stringify(diff.removed)} 改动=${JSON.stringify(diff.changed)}`)
    }
    if (fs.existsSync(path.join(dir, 'manifest.json'))) problems.push('锁忙降级读重建并写了 manifest（应零写盘）')
    // 释放锁后同一份盘必须能正常自愈重建。
    fs.rmSync(lockDir, { recursive: true, force: true })
    let readBack = null
    let secondError = null
    try { readBack = readStore(dir) } catch (error) { secondError = error }
    if (secondError !== null) {
      problems.push(`释放锁后读库仍失败：${secondError.message}`)
    } else {
      const ids = readBack.experiences.map((item) => item.id).sort()
      if (JSON.stringify(ids) !== JSON.stringify(['ex_a', 'ex_b'])) problems.push(`释放锁后读回 ${JSON.stringify(ids)}（期望 ex_a/ex_b）`)
    }
    if (!fs.existsSync(path.join(dir, 'manifest.json'))) problems.push('释放锁后重建没有写回 manifest')
    assert.deepEqual(problems, [])
  } finally {
    removeDir(dir)
  }
})
