/**
 * 0.27.0 R10 健壮性（分族存储 · 破坏新角度）
 *
 * 与 R1~R9 的分工（避免重复断言）：
 *  - R2 健壮性打过「族文件截断 / 0 字节」；R9 打过「0 字节 + 丢 manifest」。
 *    本轮 A 把族文件整个换成**只读目录**（读拒绝、写不得把目录当 0 行/覆盖，不得删目录内容，恢复后 0 丢行）。
 *  - R6 白盒打过 manifest 重复 file、R9 打过 `_index` 越界；本轮 B 打 `_index.families` 里**同一 file 重复**：
 *    正常库读不受影响、写/自愈按本次提交去重；重复条目把 count 夸大时必须拒绝而不是静默少读。
 *  - R6 白盒打过 `_index` 为 null；本轮 C 打 `manifest.buckets` 里出现 **null 元素**（含整组被 null 替换）：
 *    读不得崩、不得少读，写回必须收敛为真实条目。
 *  - R7 打过 library 下非分类/隐藏**目录**；本轮 D 打 library 下混入**无扩展名文件**（根目录 + 分类目录内）：
 *    不得当经验读、不得删除；并校验「无扩展名文件不能被当成分族布局证据」。
 *  - R9-A1/A2/A4 打过只读族文件 / 只读 `_index` 的数据阶段回滚（局部写为主）。
 *    本轮 E 打三处新边界：①全量写把 `_index/_type` 留在事务之外（索引阶段 EPERM 后数据已提交、库永久不可读）；
 *    ②全量写在「目标族文件只读」时不得执行 stale 族删除，且前一个已 rename 的族必须逐字节回滚；
 *    ③局部写索引阶段失败必须**严格逐字节**回滚（R9-A4 当时只要求「可读或完整提交」）。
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
import { readStore, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  LIBRARY_DIR,
  readManifestFile,
  writeTypeShards,
} from '../shard-store.js'

// ─────────────────────────────────────────────────────────────────────────────
// 夹具与工具
// ─────────────────────────────────────────────────────────────────────────────

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r10-${prefix}-`))
}

function attempt(fn) {
  try {
    return { value: fn(), error: null }
  } catch (error) {
    return { value: null, error }
  }
}

/** Windows 上只读文件会挡住删除；先摘掉只读位再整树删。 */
function cleanup(dir) {
  const unlock = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names) {
      const full = path.join(current, name)
      try {
        if (fs.lstatSync(full).isDirectory()) unlock(full)
        else fs.chmodSync(full, 0o666)
      } catch { /* 忽略 */ }
    }
  }
  try { unlock(dir) } catch { /* 忽略 */ }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

function idsOf(store) {
  return (store.experiences || []).map((row) => String(row.id)).sort()
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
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

/**
 * 库数据快照：`rel/` → 'DIR'，文件 → base64。
 * 排除 engram_record 的副作用日志 usage.jsonl 与 sessions/（不是库数据，R9 同口径）。
 */
function dataSnapshot(dir) {
  const out = new Map()
  const walkDir = (rel) => {
    let names = []
    try { names = fs.readdirSync(path.join(dir, rel)) } catch { return }
    for (const name of names.sort()) {
      const childRel = rel === '' ? name : `${rel}/${name}`
      const full = path.join(dir, childRel)
      let stat
      try { stat = fs.lstatSync(full) } catch { continue }
      if (stat.isDirectory()) {
        out.set(`${childRel}/`, 'DIR')
        walkDir(childRel)
        continue
      }
      if (childRel === 'usage.jsonl' || childRel.startsWith('sessions/')) continue
      out.set(childRel, fs.readFileSync(full).toString('base64'))
    }
  }
  walkDir('')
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

function leftoverTemps(dir) {
  return walk(dir)
    .map((file) => relOf(dir, file))
    .filter((rel) => /\.(?:tmp|bak)$/u.test(rel))
    .sort()
}

function manifestPathOf(dir) {
  return path.join(dir, 'manifest.json')
}

function indexPathOf(dir, typeId = 'ty_dev') {
  return path.join(dir, LIBRARY_DIR, typeId, '_index.json')
}

function typePathOf(dir, typeId = 'ty_dev') {
  return path.join(dir, LIBRARY_DIR, typeId, '_type.json')
}

function withReadonly(file, fn) {
  fs.chmodSync(file, 0o444)
  try {
    return fn()
  } finally {
    fs.chmodSync(file, 0o666)
  }
}

function seedFamilyStore(types, experiences, prefix) {
  const dir = tempDir(prefix)
  writeStore(dir, { version: 1, types, experiences }, { layout: FAMILY_LAYOUT })
  return dir
}

const DEV = [{ id: 'ty_dev', name: '开发' }]

function devRow(id, family, extra = {}) {
  return {
    id,
    typeId: 'ty_dev',
    family,
    intent: `意图-${id}`,
    action: `做法-${id}`,
    context: ['DSH插件', family],
    ...extra,
  }
}

function toolsOf(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
}

function recordOf(dir) {
  const tool = toolsOf(dir).find((item) => item.name === 'engram_record')
  if (tool === undefined) throw new Error('前置失败：找不到 engram_record')
  return (args, sessionId = 'r10-robustness') => tool.execute(args, { agent: { id: sessionId } })
}

function bucketOfFamily(manifest, family) {
  return (manifest.buckets || []).find((bucket) => bucket && bucket.family === family)
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 族文件被替换成只读目录
// ─────────────────────────────────────────────────────────────────────────────

function replaceFamilyFileWithDir(dir, bucket) {
  const target = path.join(dir, bucket.file)
  const original = fs.readFileSync(target, 'utf8')
  fs.rmSync(target)
  fs.mkdirSync(target, { recursive: true })
  fs.writeFileSync(path.join(target, 'inner.jsonl'), '{"id":"ex_evil","typeId":"ty_dev","intent":"不该被读入"}\n', 'utf8')
  fs.writeFileSync(path.join(target, 'note.txt'), '目录里的用户内容\n', 'utf8')
  fs.chmodSync(target, 0o555)
  return { target, original }
}

function restoreFamilyFile(dir, target, original) {
  try { fs.chmodSync(target, 0o755) } catch { /* 忽略 */ }
  fs.rmSync(target, { recursive: true, force: true })
  fs.writeFileSync(target, original, 'utf8')
}

test('A1 族文件被替换成只读目录（manifest 在）：读/写都拒绝、不得当 0 行或覆盖目录，恢复后 0 丢行', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'a1-')
  const problems = []
  let replaced = null
  try {
    const manifest = readManifestFile(dir)
    const bucket = bucketOfFamily(manifest, 'A族')
    if (bucket === undefined) throw new Error('前置失败：manifest 里没有 A族 桶')
    replaced = replaceFamilyFileWithDir(dir, bucket)
    const before = dataSnapshot(dir)
    const manifestBytes = fs.readFileSync(manifestPathOf(dir))
    const indexBytes = fs.readFileSync(indexPathOf(dir))

    const read = attempt(() => readStore(dir))
    if (read.error === null) {
      problems.push(`族文件是目录时读却成功了：ids=${JSON.stringify(idsOf(read.value))}（必须拒绝，不能把目录当 0 行）`)
    } else {
      const message = String(read.error.message || '')
      if (!message.includes(path.basename(bucket.file))) problems.push(`拒绝原因没点出损坏的族路径：${message}`)
      if (!/EISDIR|EPERM|EACCES|读取失败|损坏|目录/u.test(message)) problems.push(`拒绝原因不带底层原因：${message}`)
    }
    const afterRead = dataSnapshot(dir)
    if (JSON.stringify([...before]) !== JSON.stringify([...afterRead])) {
      problems.push(`读拒绝时改写了盘上内容：${JSON.stringify(diffSnapshot(before, afterRead))}`)
    }

    const write = attempt(() => recordOf(dir)({ intent: '新意图', action: '新做法', typeName: '开发', family: 'C族', context: ['DSH插件'] }))
    if (write.error === null) problems.push('族文件是目录时记录却成功了（不得覆盖损坏现场）')
    const afterWrite = dataSnapshot(dir)
    if (JSON.stringify([...before]) !== JSON.stringify([...afterWrite])) {
      problems.push(`记录被拒后改写了盘上内容：${JSON.stringify(diffSnapshot(before, afterWrite))}`)
    }
    if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push('记录被拒后 manifest.json 被改写')
    if (!fs.readFileSync(indexPathOf(dir)).equals(indexBytes)) problems.push('记录被拒后 _index.json 被改写')
    if (!fs.readdirSync(replaced.target).includes('note.txt')) problems.push('记录被拒后目录里的用户内容被删')

    restoreFamilyFile(dir, replaced.target, replaced.original)
    const recovered = attempt(() => readStore(dir))
    if (recovered.error !== null) problems.push(`恢复原文后 readStore 仍失败：${recovered.error.message}`)
    else if (JSON.stringify(idsOf(recovered.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`恢复原文后读回 ids=${JSON.stringify(idsOf(recovered.value))}（应 [ex_a,ex_b]）`)
    }
    const retry = attempt(() => recordOf(dir)({ intent: '新意图', action: '新做法', typeName: '开发', family: 'C族', context: ['DSH插件'] }))
    if (retry.error !== null) problems.push(`恢复后记录仍失败：${retry.error.message}`)
    else {
      const finalIds = idsOf(readStore(dir))
      if (finalIds.length !== 3) problems.push(`恢复后记录读回 ${finalIds.length} 行（应 3）`)
    }
  } finally {
    if (replaced !== null) {
      try { fs.chmodSync(replaced.target, 0o755) } catch { /* 已恢复 */ }
    }
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `A1 族文件被替换成只读目录问题：\n- ${problems.join('\n- ')}`)
})

test('A2 族文件被替换成只读目录（manifest 丢失）：必须拒绝重建，不得写空 manifest；恢复后按 _index 0 丢行重建', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'a2-')
  const problems = []
  let replaced = null
  try {
    const manifest = readManifestFile(dir)
    const bucket = bucketOfFamily(manifest, 'A族')
    if (bucket === undefined) throw new Error('前置失败：manifest 里没有 A族 桶')
    replaced = replaceFamilyFileWithDir(dir, bucket)
    fs.rmSync(manifestPathOf(dir))
    const before = dataSnapshot(dir)
    const indexBytes = fs.readFileSync(indexPathOf(dir))

    const read = attempt(() => readStore(dir))
    if (read.error === null) {
      problems.push(`manifest 丢失 + 族文件是目录时读却成功了：ids=${JSON.stringify(idsOf(read.value))}（不得按 0 行重建）`)
    } else {
      const message = String(read.error.message || '')
      if (!message.includes(path.basename(bucket.file))) problems.push(`拒绝原因没点出损坏的族路径：${message}`)
    }
    if (fs.existsSync(manifestPathOf(dir))) problems.push('拒绝重建时仍写出了 manifest.json')
    const afterRead = dataSnapshot(dir)
    if (JSON.stringify([...before]) !== JSON.stringify([...afterRead])) {
      problems.push(`拒绝重建时改写了盘上内容：${JSON.stringify(diffSnapshot(before, afterRead))}`)
    }
    if (!fs.readFileSync(indexPathOf(dir)).equals(indexBytes)) problems.push('拒绝重建时改写了 _index.json')

    restoreFamilyFile(dir, replaced.target, replaced.original)
    const recovered = attempt(() => readStore(dir))
    if (recovered.error !== null) problems.push(`恢复原文后重建失败：${recovered.error.message}`)
    else if (JSON.stringify(idsOf(recovered.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`恢复原文后读回 ids=${JSON.stringify(idsOf(recovered.value))}（应 [ex_a,ex_b]）`)
    }
    const rebuilt = attempt(() => readManifestFile(dir))
    if (rebuilt.error !== null) problems.push(`恢复后没有重建 manifest：${rebuilt.error.message}`)
    else {
      if (rebuilt.value.layout !== FAMILY_LAYOUT) problems.push(`恢复后 layout=${String(rebuilt.value.layout)}（应 family）`)
      const declared = (rebuilt.value.buckets || []).reduce((sum, item) => sum + (Number(item.count) || 0), 0)
      if (declared !== 2) problems.push(`恢复后 manifest 声明 ${declared} 行（应 2）`)
    }
  } finally {
    if (replaced !== null) {
      try { fs.chmodSync(replaced.target, 0o755) } catch { /* 已恢复 */ }
    }
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `A2 族文件被替换成只读目录（丢 manifest）问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// B. `_index` 的 families 出现重复 file
// ─────────────────────────────────────────────────────────────────────────────

function duplicateFirstFamilyEntry(dir, mutate = null) {
  const file = indexPathOf(dir)
  const index = readJson(file)
  const families = Array.isArray(index.families) ? index.families : []
  if (families.length === 0) throw new Error('前置失败：_index.families 为空')
  const originalFamilies = families.map((item) => ({ ...item }))
  const first = families[0]
  const copy = mutate === null ? { ...first } : mutate({ ...first })
  const next = { ...index, families: [first, copy, ...families.slice(1)] }
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return { index: next, originalIndex: { ...index, families: originalFamilies }, first }
}

test('B1 `_index.families` 同一 file 重复（manifest 在）：读不受影响，写按本次提交去重、0 丢行', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'b1-')
  const problems = []
  try {
    const manifestBytes = fs.readFileSync(manifestPathOf(dir))
    duplicateFirstFamilyEntry(dir)

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`重复 families 条目把正常读带崩：${read.error.message}`)
    else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`重复 families 条目下读回 ids=${JSON.stringify(idsOf(read.value))}（应 [ex_a,ex_b]）`)
    }
    if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push('读路径改写了 manifest')

    const record = attempt(() => recordOf(dir)({ intent: '新意图', action: '新做法', typeName: '开发', family: 'C族', context: ['DSH插件'] }))
    if (record.error !== null) problems.push(`重复 families 条目下记录失败：${record.error.message}`)
    const index = readJson(indexPathOf(dir))
    const files = (index.families || []).map((item) => String(item.file || ''))
    const unique = [...new Set(files)]
    if (files.length !== unique.length) problems.push(`写后 _index.families 仍有重复 file：${JSON.stringify(files)}`)
    if (Number(index.total) !== 3) problems.push(`写后 _index.total=${String(index.total)}（应 3，重复条目不得被重复计数）`)
    const finalIds = idsOf(readStore(dir))
    if (finalIds.length !== 3 || !finalIds.includes('ex_a') || !finalIds.includes('ex_b')) {
      problems.push(`写后读回 ids=${JSON.stringify(finalIds)}（应 ex_a/ex_b + 新行）`)
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `B1 _index 重复 file（manifest 在）问题：\n- ${problems.join('\n- ')}`)
})

test('B2 `_index.families` 同一 file 重复（manifest 丢失）：0 丢行重建、索引去重、第二次读不写盘', { timeout: 120000 }, async () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'b2-')
  const problems = []
  try {
    duplicateFirstFamilyEntry(dir)
    fs.rmSync(manifestPathOf(dir))

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`重复 families 条目 + 丢 manifest 时重建失败：${read.error.message}`)
    else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`重建后读回 ids=${JSON.stringify(idsOf(read.value))}（应 [ex_a,ex_b]，不能因重复条目少读）`)
    }
    const rebuilt = attempt(() => readManifestFile(dir))
    if (rebuilt.error !== null) problems.push(`重建后 manifest 不可解析：${rebuilt.error.message}`)
    else {
      const declared = (rebuilt.value.buckets || []).reduce((sum, item) => sum + (Number(item.count) || 0), 0)
      if (declared !== 2) problems.push(`重建后 manifest 声明 ${declared} 行（应 2，重复条目不得翻倍）`)
    }
    const index = attempt(() => readJson(indexPathOf(dir)))
    if (index.error !== null) problems.push(`重建后 _index 不可解析：${index.error.message}`)
    else {
      const files = (index.value.families || []).map((item) => String(item.file || ''))
      if (files.length !== new Set(files).size) problems.push(`重建后 _index.families 仍有重复 file：${JSON.stringify(files)}`)
      if (Number(index.value.total) !== 2) problems.push(`重建后 _index.total=${String(index.value.total)}（应 2）`)
    }

    const manifestText = fs.readFileSync(manifestPathOf(dir), 'utf8')
    const familyBefore = walk(path.join(dir, LIBRARY_DIR)).map((file) => `${relOf(dir, file)}:${fs.readFileSync(file).toString('base64')}`)
    await new Promise((resolve) => setTimeout(resolve, 40))
    const readAgain = attempt(() => readStore(dir))
    if (readAgain.error !== null) problems.push(`第二次读抛错：${readAgain.error.message}`)
    if (fs.readFileSync(manifestPathOf(dir), 'utf8') !== manifestText) problems.push('第二次读又改写了 manifest（自愈未收敛）')
    const familyAfter = walk(path.join(dir, LIBRARY_DIR)).map((file) => `${relOf(dir, file)}:${fs.readFileSync(file).toString('base64')}`)
    if (JSON.stringify(familyBefore) !== JSON.stringify(familyAfter)) problems.push('第二次读改写了族文件')
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `B2 _index 重复 file（丢 manifest）问题：\n- ${problems.join('\n- ')}`)
})

test('B3 `_index.families` 重复条目把 count 夸大（manifest 丢失）：必须拒绝而不是静默少读，恢复后 0 丢行', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'b3-')
  const problems = []
  try {
    const { originalIndex } = duplicateFirstFamilyEntry(dir, (entry) => ({ ...entry, count: Number(entry.count || 0) + 5 }))
    const tamperedFile = indexPathOf(dir)
    const fixedText = `${JSON.stringify(originalIndex, null, 2)}\n`
    fs.rmSync(manifestPathOf(dir))
    const before = dataSnapshot(dir)

    const read = attempt(() => readStore(dir))
    if (read.error === null) {
      const got = idsOf(read.value)
      if (!got.includes('ex_a') || !got.includes('ex_b')) {
        problems.push(`夸大 count 的重复条目下读静默少读：ids=${JSON.stringify(got)}（应拒绝或读全 2 行）`)
      }
    } else if (fs.existsSync(manifestPathOf(dir))) {
      problems.push('拒绝重建时仍写出了 manifest.json')
    }
    const afterRead = dataSnapshot(dir)
    if (JSON.stringify([...before]) !== JSON.stringify([...afterRead])) {
      problems.push(`拒绝/重建过程中改写了盘上族文件：${JSON.stringify(diffSnapshot(before, afterRead))}`)
    }

    fs.writeFileSync(tamperedFile, fixedText, 'utf8')
    const recovered = attempt(() => readStore(dir))
    if (recovered.error !== null) problems.push(`修好重复条目后重建失败：${recovered.error.message}`)
    else if (JSON.stringify(idsOf(recovered.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`修好后读回 ids=${JSON.stringify(idsOf(recovered.value))}（应 [ex_a,ex_b]）`)
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `B3 _index 重复条目夸大 count 问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// C. manifest.buckets 出现 null 元素
// ─────────────────────────────────────────────────────────────────────────────

test('C1 manifest.buckets 中间出现 null：读不得崩/少读，正常写入后 manifest 收敛为真实条目', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'c1-')
  const problems = []
  try {
    const manifest = readJson(manifestPathOf(dir))
    manifest.buckets = [null, ...manifest.buckets]
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`manifest.buckets 含 null 时读抛错：${read.error.message}`)
    else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`含 null 时读回 ids=${JSON.stringify(idsOf(read.value))}（应 [ex_a,ex_b]）`)
    }

    const record = attempt(() => recordOf(dir)({ intent: '新意图', action: '新做法', typeName: '开发', family: 'C族', context: ['DSH插件'] }))
    if (record.error !== null) problems.push(`含 null 的 manifest 下记录失败：${record.error.message}`)
    const after = attempt(() => readJson(manifestPathOf(dir)))
    if (after.error !== null) problems.push(`写后 manifest 不可解析：${after.error.message}`)
    else {
      if ((after.value.buckets || []).some((bucket) => bucket === null)) problems.push('写后 manifest.buckets 仍含 null')
      const declared = (after.value.buckets || []).reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
      if (declared !== 3) problems.push(`写后 manifest 声明 ${declared} 行（应 3）`)
    }
    const finalIds = idsOf(readStore(dir))
    if (finalIds.length !== 3) problems.push(`写后读回 ${finalIds.length} 行（应 3）`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `C1 manifest.buckets 含 null 问题：\n- ${problems.join('\n- ')}`)
})

test('C2 manifest.buckets 整组被 null 替换：必须按磁盘自愈 0 丢行，manifest 收敛、第二次读不写盘', { timeout: 120000 }, async () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'c2-')
  const problems = []
  try {
    const manifest = readJson(manifestPathOf(dir))
    const originalCount = (manifest.buckets || []).length
    if (originalCount !== 2) throw new Error(`前置失败：应 2 个桶，实际 ${originalCount}`)
    manifest.buckets = [null]
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`buckets 被 null 替换时读抛错（应按磁盘自愈）：${read.error.message}`)
    else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`自愈后读回 ids=${JSON.stringify(idsOf(read.value))}（应 [ex_a,ex_b]）`)
    }
    const healed = attempt(() => readJson(manifestPathOf(dir)))
    if (healed.error !== null) problems.push(`自愈后 manifest 不可解析：${healed.error.message}`)
    else {
      if ((healed.value.buckets || []).some((bucket) => bucket === null)) problems.push('自愈后 manifest.buckets 仍含 null')
      if ((healed.value.buckets || []).length !== 2) problems.push(`自愈后 manifest 有 ${(healed.value.buckets || []).length} 个桶（应 2）`)
      const declared = (healed.value.buckets || []).reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
      if (declared !== 2) problems.push(`自愈后 manifest 声明 ${declared} 行（应 2）`)
    }
    const manifestText = fs.readFileSync(manifestPathOf(dir), 'utf8')
    await new Promise((resolve) => setTimeout(resolve, 40))
    const readAgain = attempt(() => readStore(dir))
    if (readAgain.error !== null) problems.push(`第二次读抛错：${readAgain.error.message}`)
    if (fs.readFileSync(manifestPathOf(dir), 'utf8') !== manifestText) problems.push('第二次读又改写了 manifest（自愈未收敛）')
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `C2 manifest.buckets 全 null 问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// D. library 下混入无扩展名文件
// ─────────────────────────────────────────────────────────────────────────────

test('D1 library 下混入无扩展名文件（正常分族库）：不读、不报错、不得删除；manifest 缺失时也不影响重建', { timeout: 120000 }, () => {
  const problems = []
  const cases = []
  for (const missingManifest of [false, true]) {
    const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], missingManifest ? 'd1b-' : 'd1a-')
    cases.push(dir)
    try {
      const junk = [
        { file: path.join(dir, LIBRARY_DIR, 'README'), text: '这是库说明，不是经验\n' },
        { file: path.join(dir, LIBRARY_DIR, 'ty_dev', 'NOTES'), text: '分类里的无扩展名笔记\n' },
        { file: path.join(dir, LIBRARY_DIR, 'ty_dev', 'notes.txt'), text: '带扩展名但不是 jsonl\n' },
      ]
      for (const item of junk) fs.writeFileSync(item.file, item.text, 'utf8')
      if (missingManifest) fs.rmSync(manifestPathOf(dir))
      const label = missingManifest ? '丢 manifest' : 'manifest 在'

      const read = attempt(() => readStore(dir))
      if (read.error !== null) problems.push(`[${label}] 无扩展名文件让读抛错：${read.error.message}`)
      else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`[${label}] 读回 ids=${JSON.stringify(idsOf(read.value))}（应 [ex_a,ex_b]，无扩展名文件不得被当经验）`)
      }

      const record = attempt(() => recordOf(dir)({ intent: '新意图', action: '新做法', typeName: '开发', family: 'C族', context: ['DSH插件'] }))
      if (record.error !== null) problems.push(`[${label}] 写入失败：${record.error.message}`)
      for (const item of junk) {
        if (!fs.existsSync(item.file)) problems.push(`[${label}] 写入删掉了无扩展名文件 ${relOf(dir, item.file)}`)
        else if (fs.readFileSync(item.file, 'utf8') !== item.text) problems.push(`[${label}] 写入改写了无扩展名文件 ${relOf(dir, item.file)}`)
      }
      const finalIds = idsOf(readStore(dir))
      if (finalIds.length !== 3) problems.push(`[${label}] 写后读回 ${finalIds.length} 行（应 3）`)
    } finally {
      cleanup(dir)
    }
  }
  assert.deepEqual(problems, [], `D1 无扩展名文件混入正常分族库问题：\n- ${problems.join('\n- ')}`)
})

test('D2 [缺陷] 未迁移单文件库 + library 下混入无扩展名文件：无扩展名文件不得被当成「有分族布局」证据', { timeout: 120000 }, () => {
  const dir = tempDir('d2-')
  const problems = []
  try {
    fs.writeFileSync(path.join(dir, 'exp-lib.json'), JSON.stringify({
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }],
      experiences: [{ id: 'ex_legacy', typeId: 'ty_dev', intent: '旧意图', action: '旧做法', context: ['DSH插件'] }],
    }, null, 2), 'utf8')
    fs.mkdirSync(path.join(dir, LIBRARY_DIR), { recursive: true })
    fs.writeFileSync(path.join(dir, LIBRARY_DIR, 'README'), '只是用户放的说明文件，不是经验，也不是分类目录\n', 'utf8')

    const read = attempt(() => readStore(dir))
    if (read.error !== null) {
      problems.push(`未迁移单文件库 + library/README 时读抛错：${read.error.message}`)
    } else {
      const got = idsOf(read.value)
      if (!got.includes('ex_legacy')) {
        problems.push(`读路径跳过了未迁移的单文件库：ids=${JSON.stringify(got)}（应仍读 exp-lib.json 的 ex_legacy）`)
      }
    }
    if (fs.existsSync(manifestPathOf(dir))) {
      problems.push('读路径把 library/README 当成分族布局证据，写出了 manifest.json（应保持未迁移状态、零写盘）')
      const created = readJson(manifestPathOf(dir))
      const declared = (created.buckets || []).reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
      problems.push(`证据：新写出的 manifest layout=${String(created.layout)}、声明 ${declared} 行（旧库 1 行被跳过）`)
    }

    const record = attempt(() => recordOf(dir)({ intent: '新意图', action: '新做法', typeName: '开发', family: 'C族', context: ['DSH插件'] }))
    if (record.error !== null) problems.push(`记录失败：${record.error.message}`)
    const after = idsOf(readStore(dir))
    if (!after.includes('ex_legacy')) {
      problems.push(`写入后旧行 ex_legacy 从读视图消失（ids=${JSON.stringify(after)}）；exp-lib.json 仍在盘上=${String(fs.existsSync(path.join(dir, 'exp-lib.json')))}`)
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `D2 无扩展名文件被当分族布局证据问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// E. 写事务 rename 阶段 EPERM（只读目标）后的回滚完整性
// ─────────────────────────────────────────────────────────────────────────────

test('E1 局部写索引阶段 EPERM（只读 _index.json）：失败写必须严格逐字节回滚，无 .tmp/.bak，重试成功', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'e1-')
  const problems = []
  try {
    const manifest = readManifestFile(dir)
    const rows = readStore(dir).experiences.map((row) => ({ ...row, note: `E1-${row.id}` }))
    const before = dataSnapshot(dir)

    const write = attempt(() => withReadonly(indexPathOf(dir), () => writeTypeShards(dir, manifest, {
      types: DEV,
      touchedTypeIds: ['ty_dev'],
      rowsByType: { ty_dev: rows },
    })))
    if (write.error === null) problems.push('前置失效：只读 _index.json 没有阻止本次局部写')
    else if (!/EPERM|EACCES|占用|rename/u.test(String(write.error.message || ''))) {
      problems.push(`失败原因不像 rename 被拒：${write.error.message}`)
    }

    const after = dataSnapshot(dir)
    const diff = diffSnapshot(before, after)
    if (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) {
      problems.push(`局部写索引阶段失败后盘上不逐字节相同：${JSON.stringify(diff)}`)
    }
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`失败写残留 .tmp/.bak：${JSON.stringify(temps)}`)

    const readBack = attempt(() => readStore(dir))
    if (readBack.error !== null) problems.push(`回滚后 readStore 抛错：${readBack.error.message}`)
    else if (readBack.value.experiences.some((row) => row.note !== undefined)) {
      problems.push('回滚后读到的仍是新内容（旧字节没恢复）')
    }

    const retry = attempt(() => writeTypeShards(dir, readManifestFile(dir), {
      types: DEV,
      touchedTypeIds: ['ty_dev'],
      rowsByType: { ty_dev: rows },
    }))
    if (retry.error !== null) problems.push(`解除只读后重试仍失败：${retry.error.message}`)
    else {
      const finalRows = readStore(dir).experiences
      if (finalRows.length !== 2) problems.push(`重试后读回 ${finalRows.length} 行（应 2）`)
      for (const row of finalRows) if (!String(row.note || '').startsWith('E1-')) problems.push(`重试后 ${row.id} 的新内容未落盘`)
    }
    const tempsAfter = leftoverTemps(dir)
    if (tempsAfter.length > 0) problems.push(`重试成功后仍残留 .tmp/.bak：${JSON.stringify(tempsAfter)}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `E1 局部写索引阶段 EPERM 回滚问题：\n- ${problems.join('\n- ')}`)
})

test('E2 全量写第二个族 rename EPERM（只读族文件）：前一个已 rename 的族必须回滚，stale 族删除不得执行，重试成功', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [
    devRow('ex_a', 'A族'),
    devRow('ex_b', 'B族'),
    devRow('ex_c', 'C族'),
  ], 'e2-')
  const problems = []
  try {
    const manifest = readManifestFile(dir)
    const bBucket = bucketOfFamily(manifest, 'B族')
    const cBucket = bucketOfFamily(manifest, 'C族')
    if (bBucket === undefined || cBucket === undefined) throw new Error('前置失败：缺少 B族/C族 桶')
    const bFile = path.join(dir, bBucket.file)
    const cFile = path.join(dir, cBucket.file)

    // 新快照：A、B 都改内容，C 整个消失（c 文件应在提交后被 stale 清理）。
    const next = {
      version: 1,
      types: DEV,
      experiences: [
        devRow('ex_a', 'A族', { note: 'E2-A' }),
        devRow('ex_b', 'B族', { note: 'E2-B' }),
      ],
    }
    const before = dataSnapshot(dir)

    const write = attempt(() => withReadonly(bFile, () => writeStore(dir, next)))
    if (write.error === null) problems.push('前置失效：只读族文件 B族 没有阻止本次全量写')
    else if (!/EPERM|EACCES|占用|rename/u.test(String(write.error.message || ''))) {
      problems.push(`失败原因不像 rename 被拒：${write.error.message}`)
    }
    const after = dataSnapshot(dir)
    const diff = diffSnapshot(before, after)
    if (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) {
      problems.push(`全量写失败后盘上不逐字节相同：${JSON.stringify(diff)}（A族应回滚、C族不得被 stale 删除）`)
    }
    if (!fs.existsSync(cFile)) problems.push('失败写的 stale 清理已经删掉了 C族 文件（删除必须后置到提交之后）')
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`失败写残留 .tmp/.bak：${JSON.stringify(temps)}`)
    if (fs.existsSync(path.join(dir, 'exp-lib.json.lock'))) problems.push('失败写残留写锁目录')

    const readBack = attempt(() => readStore(dir))
    if (readBack.error !== null) problems.push(`回滚后 readStore 抛错：${readBack.error.message}`)
    else if (JSON.stringify(idsOf(readBack.value)) !== JSON.stringify(['ex_a', 'ex_b', 'ex_c'])) {
      problems.push(`回滚后读回 ids=${JSON.stringify(idsOf(readBack.value))}（应 3 行）`)
    }

    const retry = attempt(() => writeStore(dir, next))
    if (retry.error !== null) problems.push(`解除只读后重试仍失败：${retry.error.message}`)
    else {
      const finalIds = idsOf(readStore(dir))
      if (JSON.stringify(finalIds) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`重试后读回 ids=${JSON.stringify(finalIds)}（应 ex_a/ex_b）`)
      }
      if (fs.existsSync(cFile)) problems.push('重试提交后 C族 文件仍在（stale 清理没有执行）')
      const rows = readStore(dir).experiences
      for (const row of rows) if (!String(row.note || '').startsWith('E2-')) problems.push(`重试后 ${row.id} 的新内容未落盘`)
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `E2 全量写只读族文件回滚问题：\n- ${problems.join('\n- ')}`)
})

test('E3 [缺陷] 全量写在 `_type/_index` 阶段 EPERM（只读目标）：数据已提交而索引/manifest 停在旧快照，恢复权限后整库仍永久不可读', { timeout: 180000 }, () => {
  const problems = []
  for (const targetName of ['_index.json', '_type.json']) {
    const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], `e3-${targetName.replace(/[^a-z]/gu, '')}-`)
    try {
      const manifest = readManifestFile(dir)
      if ((manifest.buckets || []).length !== 2) throw new Error('前置失败：应 2 个族文件')
      const next = {
        version: 1,
        types: DEV,
        experiences: readStore(dir).experiences.map((row) => ({ ...row, note: `E3-${targetName}-${row.id}` })),
      }
      const targetFile = targetName === '_index.json' ? indexPathOf(dir) : typePathOf(dir)
      const before = dataSnapshot(dir)
      const manifestBytes = fs.readFileSync(manifestPathOf(dir))
      const indexBytes = fs.readFileSync(indexPathOf(dir))

      const write = attempt(() => withReadonly(targetFile, () => writeStore(dir, next)))
      if (write.error === null) {
        problems.push(`[${targetName}] 前置失效：只读 ${targetName} 没有阻止本次全量写`)
        continue
      }

      const after = dataSnapshot(dir)
      const diff = diffSnapshot(before, after)
      // 正确行为：失败写整体回滚；至少也必须是「完整提交且可读」。二者都不是就是缺陷。
      const rolledBack = diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0
      const readAfter = attempt(() => readStore(dir))
      const readable = readAfter.error === null && JSON.stringify(idsOf(readAfter.value)) === JSON.stringify(['ex_a', 'ex_b'])
      if (!rolledBack && !readable) {
        problems.push(
          `[${targetName}] 失败的全量写既没有回滚也没有保持可读：盘上改动=${JSON.stringify(diff)}；`
          + `manifest 是否改动=${String(!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes))}；`
          + `_index 是否改动=${String(!fs.readFileSync(indexPathOf(dir)).equals(indexBytes))}；`
          + `恢复权限后 readStore 错误=${readAfter.error === null ? '无' : String(readAfter.error.message).slice(0, 160)}`,
        )
      }
      if (leftoverTemps(dir).length > 0) problems.push(`[${targetName}] 失败写残留 .tmp/.bak：${JSON.stringify(leftoverTemps(dir))}`)

      // 再写一次（权限已恢复）：若读都过不去，写同样过不去——没有应用层自愈路径。
      const retry = attempt(() => writeStore(dir, next))
      if (!readable && retry.error !== null) {
        problems.push(`[${targetName}] 解除只读后重试写入仍失败（只能人工修盘）：${String(retry.error.message).slice(0, 160)}`)
      }

      // 数据本身还在：删掉旧 _index 后读路径能自愈出新数据（证明不是物理丢行，而是索引/manifest 半状态）。
      try { fs.rmSync(indexPathOf(dir), { force: true }) } catch { /* 忽略 */ }
      const salvaged = attempt(() => readStore(dir))
      if (salvaged.error !== null) {
        problems.push(`[${targetName}] 人工删掉旧 _index 后仍读不回来：${String(salvaged.error.message).slice(0, 160)}`)
      } else {
        const rows = salvaged.value.experiences
        const notes = rows.map((row) => String(row.note || ''))
        if (rows.length !== 2 || notes.some((note) => !note.startsWith(`E3-${targetName}-`))) {
          problems.push(`[${targetName}] 人工修盘后读到的不是已提交的新内容：rows=${JSON.stringify(rows.map((row) => [row.id, row.note]))}`)
        }
      }
    } finally {
      cleanup(dir)
    }
  }
  assert.deepEqual(problems, [], `E3 全量写索引阶段 EPERM 的事务完整性问题：\n- ${problems.join('\n- ')}`)
})
