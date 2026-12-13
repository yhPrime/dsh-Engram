/**
 * 0.27.0 R12 健壮性（分族存储 · 破坏新角度）
 *
 * 与 R1~R11 的分工（避免重复断言）：
 *  - R8/R9/R10 打过 rename 阶段目标文件只读（EPERM/EACCES/ENOSPC）与 stale 隔离失败；
 *    本轮 A 换**rename 阶段源临时文件被外部删掉（ENOENT）**：全量与局部写都必须逐字节回滚、
 *    不残留 .tmp/.bak、旧库可读，注入解除后重试 0 丢行。
 *  - R11 A3 打过 stale 隔离第二次 rename 抛 ENOENT 后回滚；本轮 B 换**在 .bak 目标名上放一个
 *    同名目录**：rename 文件 → 既有目录必然失败（Windows EPERM），写必须安全失败、不把占位目录
 *    当隔离文件删掉、不丢行，移除障碍后重试可提交。
 *  - R7-H07 打过「_index 缺 hash 时 bytes>0 兜底」；本轮 C 换 **_index.families[].bytes 为
 *    数值字符串 / 负数 / 非数值文本**：数值字符串必须照样核验，非法值不得误拒有效内容、也不得
 *    抛原生 TypeError（非法值等价「无指纹」，R7-B01 已记录为 fail-open 限制，不重复报缺陷）。
 *  - R6/R7 打过 manifest.buckets 里 file 越界/重复、桶 typeId 指向别的分类；本轮 D 换
 *    **桶 typeId 与文件目录仅大小写不同**：读路径按大小写不敏感认作同一分类（R7-C2 口径），
 *    写路径（engram_record 快路径）也必须同样认作同一分类，不得静默丢该类型已有行。
 *  - R11 B1 打过「同名目录被 stale 清理改名隔离」；本轮 E 换 **library 下存在 .bak 同名备份
 *    目录（`ty_dev.bak` 是 `ty_dev` 的整目录副本）**：.bak 是内部备份标记，备份目录不得被当成
 *    分类目录读取（其行不得复活已删经验、不得并入正式分类），也不得被写路径改名成幽灵分类。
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
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r12-${prefix}-`))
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

function idsWithNotes(store) {
  return (store.experiences || []).map((row) => `${String(row.id)}:${String(row.note || '')}`).sort()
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

/** 目录树快照：`rel/` → 'DIR'，文件 → base64。排除 usage.jsonl 与 sessions/（不是库数据，R9 同口径）。 */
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

function hasDiff(diff) {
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
      if (stat.isDirectory()) walkAll(full)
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

function toolsOf(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
}

function recordOf(dir) {
  const tool = toolsOf(dir).find((item) => item.name === 'engram_record')
  if (tool === undefined) throw new Error('前置失败：找不到 engram_record')
  return (args, sessionId = 'r12-robustness') => tool.execute(args, { agent: { id: sessionId } })
}

function bucketOfFamily(manifest, family) {
  return (manifest.buckets || []).find((bucket) => bucket && bucket.family === family)
}

/**
 * 给 fs 的某个同步方法挂一次「注入器」。predicate 返回 true 时计数并抛带 code 的错误；
 * predicate 里也可以做副作用（模拟「源临时文件在这一刻被删」/「.bak 名被目录占位」）。
 */
function patchFs(method, predicate, code, message) {
  const original = fs[method]
  let injected = 0
  fs[method] = function patched(...args) {
    if (predicate(...args)) {
      injected += 1
      const error = new Error(`${code}: simulated（${message}）`)
      error.code = code
      throw error
    }
    return original.apply(fs, args)
  }
  return {
    restore() { fs[method] = original },
    get injected() { return injected },
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function familyRowIdsOf(file) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return [] }
  return text.split('\n').filter((line) => line.trim() !== '').map((line) => String(JSON.parse(line).id))
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 事务 rename 阶段源临时文件被外部删除（ENOENT）
// ─────────────────────────────────────────────────────────────────────────────

test('A1 全量写 rename 阶段源临时文件被删（ENOENT）：已提交分类逐字节回滚、manifest 不动、无 .tmp/.bak，重试 0 丢行', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV_OPS, [
    rowOf('ty_dev', 'ex_a', 'A族', { note: 'A-old' }),
    rowOf('ty_dev', 'ex_b', 'B族', { note: 'B-old' }),
    rowOf('ty_ops', 'ex_c', 'C族', { note: 'C-old' }),
  ], 'a1-')
  const problems = []
  try {
    const manifest = readManifestFile(dir)
    const cBucket = bucketOfFamily(manifest, 'C族')
    if (cBucket === undefined) throw new Error('前置失败：manifest 里没有 C族 桶')
    const cFile = path.join(dir, cBucket.file)
    const before = dataSnapshot(dir)
    const manifestBytes = fs.readFileSync(manifestPathOf(dir))
    const next = {
      version: 1,
      types: DEV_OPS,
      experiences: [
        rowOf('ty_dev', 'ex_a', 'A族', { note: 'A-new' }),
        rowOf('ty_dev', 'ex_b', 'B族', { note: 'B-new' }),
        rowOf('ty_ops', 'ex_c', 'C族', { note: 'C-new' }),
      ],
    }
    // 提交到 C族 时，它的源临时文件刚好被外部删掉 → rename ENOENT（此前 A/B 已 rename 提交）。
    const hook = patchFs('renameSync', (from, to) => {
      if (path.resolve(String(to)) !== path.resolve(cFile)) return false
      if (!String(from).endsWith('.tmp')) return false
      try { fs.unlinkSync(String(from)) } catch { /* 模拟已被删 */ }
      return true
    }, 'ENOENT', '模拟 rename 时源临时文件被删')
    const write = attempt(() => writeStore(dir, next))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 C族 的 rename')
    if (write.error === null) problems.push('源临时文件被删时全量写却成功了（应失败）')
    else if (!/ENOENT/u.test(errorText(write.error))) problems.push(`失败原因不像 ENOENT：${errorText(write.error)}`)

    const diff = diffSnapshot(before, dataSnapshot(dir))
    if (hasDiff(diff)) problems.push(`失败的全量写不是逐字节回滚：${JSON.stringify(diff)}`)
    if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push('失败的全量写改写了 manifest.json')
    const leftovers = leftoverEntries(dir)
    if (leftovers.length > 0) problems.push(`失败写残留 .tmp/.bak：${JSON.stringify(leftovers)}`)

    const readBroken = attempt(() => readStore(dir))
    if (readBroken.error !== null) problems.push(`回滚后 readStore 抛错：${errorText(readBroken.error)}`)
    else if (JSON.stringify(idsWithNotes(readBroken.value)) !== JSON.stringify(['ex_a:A-old', 'ex_b:B-old', 'ex_c:C-old'])) {
      problems.push(`回滚后读回 ${JSON.stringify(idsWithNotes(readBroken.value))}（应 3 行旧内容）`)
    }

    const retry = attempt(() => writeStore(dir, next))
    if (retry.error !== null) problems.push(`注入解除后重试仍失败：${errorText(retry.error)}`)
    else if (JSON.stringify(idsWithNotes(readStore(dir))) !== JSON.stringify(['ex_a:A-new', 'ex_b:B-new', 'ex_c:C-new'])) {
      problems.push(`重试后读回 ${JSON.stringify(idsWithNotes(readStore(dir)))}（应 3 行新内容）`)
    }
    if (leftoverEntries(dir).length > 0) problems.push(`重试成功后仍残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `A1 源临时文件被删的全量写回滚问题：\n- ${problems.join('\n- ')}`)
})

test('A2 局部写 rename 阶段 _index 的源临时文件被删（ENOENT）：数据+索引整体回滚，旧库可读，重试成功', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [
    devRow('ex_a', 'A族', { note: 'A-old' }),
    devRow('ex_b', 'B族', { note: 'B-old' }),
  ], 'a2-')
  const problems = []
  try {
    const indexPath = indexPathOf(dir)
    const before = dataSnapshot(dir)
    const manifestBytes = fs.readFileSync(manifestPathOf(dir))
    const hook = patchFs('renameSync', (from, to) => {
      if (path.resolve(String(to)) !== path.resolve(indexPath)) return false
      if (!String(from).endsWith('.tmp')) return false
      try { fs.unlinkSync(String(from)) } catch { /* 模拟已被删 */ }
      return true
    }, 'ENOENT', '模拟 _index 临时文件被删')
    const write = attempt(() => writeTypeShards(dir, readManifestFile(dir), {
      types: DEV,
      touchedTypeIds: ['ty_dev'],
      rowsByType: { ty_dev: [devRow('ex_a', 'A族', { note: 'A-new' })] },
    }))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 _index.json 的 rename')
    if (write.error === null) problems.push('_index 源临时文件被删时局部写却成功了（应失败）')
    const diff = diffSnapshot(before, dataSnapshot(dir))
    if (hasDiff(diff)) problems.push(`失败的局部写不是整体回滚：${JSON.stringify(diff)}`)
    if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push('失败的局部写改写了 manifest.json')
    const leftovers = leftoverEntries(dir)
    if (leftovers.length > 0) problems.push(`失败写残留 .tmp/.bak：${JSON.stringify(leftovers)}`)

    const readBroken = attempt(() => readStore(dir))
    if (readBroken.error !== null) problems.push(`回滚后 readStore 抛错：${errorText(readBroken.error)}`)
    else if (JSON.stringify(idsWithNotes(readBroken.value)) !== JSON.stringify(['ex_a:A-old', 'ex_b:B-old'])) {
      problems.push(`回滚后读回 ${JSON.stringify(idsWithNotes(readBroken.value))}（应旧 2 行）`)
    }

    const retry = attempt(() => writeTypeShards(dir, readManifestFile(dir), {
      types: DEV,
      touchedTypeIds: ['ty_dev'],
      rowsByType: { ty_dev: [devRow('ex_a', 'A族', { note: 'A-new' })] },
    }))
    if (retry.error !== null) problems.push(`注入解除后重试仍失败：${errorText(retry.error)}`)
    else if (JSON.stringify(idsWithNotes(readStore(dir))) !== JSON.stringify(['ex_a:A-new'])) {
      problems.push(`重试后读回 ${JSON.stringify(idsWithNotes(readStore(dir)))}（应只剩 ex_a 新内容）`)
    }
    if (leftoverEntries(dir).length > 0) problems.push(`重试成功后仍残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `A2 _index 源临时文件被删的回滚问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// B. 隔离阶段 .bak 目标名被同名目录占位
// ─────────────────────────────────────────────────────────────────────────────

test('B1 隔离阶段 .bak 目标名被同名目录占位：写安全失败、占位目录不被当隔离文件删掉、不丢行，移除障碍后重试成功', { timeout: 180000 }, () => {
  const problems = []
  const cases = [
    {
      label: '全量写',
      run: (dir) => writeStore(dir, { version: 1, types: DEV, experiences: [devRow('ex_a', 'A族')] }),
    },
    {
      label: '局部写',
      run: (dir) => writeTypeShards(dir, readManifestFile(dir), {
        types: DEV,
        touchedTypeIds: ['ty_dev'],
        rowsByType: { ty_dev: [devRow('ex_a', 'A族')] },
      }),
    },
  ]
  for (const item of cases) {
    const dir = seedFamilyStore(DEV, [
      devRow('ex_a', 'A族'),
      devRow('ex_b', 'B族'),
      devRow('ex_c', 'C族'),
    ], `b1-${item.label === '全量写' ? 'full' : 'local'}-`)
    try {
      const before = dataSnapshot(dir)
      const manifestBytes = fs.readFileSync(manifestPathOf(dir))
      const original = fs.renameSync
      const planted = []
      let staleRenames = 0
      fs.renameSync = function patched(from, to) {
        const source = String(from)
        const target = String(to)
        if (source.toLowerCase().endsWith('.jsonl') && target.endsWith('.bak')) {
          staleRenames += 1
          // 第二个 stale 文件的 .bak 目标名先放一个同名目录，再让真正的 rename 去撞它。
          if (staleRenames === 2) {
            fs.mkdirSync(target)
            planted.push(target)
          }
        }
        return original.apply(fs, arguments)
      }
      const write = attempt(() => item.run(dir))
      fs.renameSync = original

      if (staleRenames < 2) problems.push(`[${item.label}] 前置失效：只拦到 ${staleRenames} 次 stale rename（应 ≥2）`)
      if (write.error === null) problems.push(`[${item.label}] .bak 目标名被目录占位时写却成功了（应失败）`)
      else if (!/EPERM|EACCES|ENOTEMPTY|EISDIR|EEXIST/u.test(errorText(write.error))) {
        problems.push(`[${item.label}] 失败原因不是「目标名被目录占位」类错误：${errorText(write.error)}`)
      }
      for (const target of planted) {
        if (!fs.existsSync(target)) problems.push(`[${item.label}] 占位目录被写路径删掉了：${relOf(dir, target)}`)
        else {
          let isDir = false
          try { isDir = fs.lstatSync(target).isDirectory() } catch { /* 忽略 */ }
          if (!isDir) problems.push(`[${item.label}] 占位目录被换成了非目录：${relOf(dir, target)}`)
        }
      }
      // 占位目录是测试自己放的，不计入残留/半状态；除它之外的 .tmp/.bak 一个都不许有。
      const leftovers = leftoverEntries(dir).filter((entry) => !planted.some((target) => `${relOf(dir, target)}` === entry.rel))
      if (leftovers.length > 0) problems.push(`[${item.label}] 失败写残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
      const afterSnapshot = dataSnapshot(dir)
      for (const target of planted) {
        const targetRel = relOf(dir, target)
        for (const key of [...afterSnapshot.keys()]) {
          if (key === `${targetRel}/` || key.startsWith(`${targetRel}/`)) afterSnapshot.delete(key)
        }
      }
      const diff = diffSnapshot(before, afterSnapshot)
      if (hasDiff(diff)) problems.push(`[${item.label}] 失败写留下半状态：${JSON.stringify(diff)}`)
      if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push(`[${item.label}] 失败写改写了 manifest.json`)

      const readBack = attempt(() => readStore(dir))
      if (readBack.error !== null) problems.push(`[${item.label}] 失败写之后旧快照读不出来：${errorText(readBack.error)}`)
      else if (JSON.stringify(idsOf(readBack.value)) !== JSON.stringify(['ex_a', 'ex_b', 'ex_c'])) {
        problems.push(`[${item.label}] 失败写之后读回 ids=${JSON.stringify(idsOf(readBack.value))}（应 3 行）`)
      }

      for (const target of planted) { try { fs.rmdirSync(target) } catch { /* 忽略 */ } }
      const retry = attempt(() => item.run(dir))
      if (retry.error !== null) problems.push(`[${item.label}] 移除占位目录后重试仍失败：${errorText(retry.error)}`)
      else {
        const after = attempt(() => readStore(dir))
        if (after.error !== null) problems.push(`[${item.label}] 重试后读库抛错：${errorText(after.error)}`)
        else if (JSON.stringify(idsOf(after.value)) !== JSON.stringify(['ex_a'])) {
          problems.push(`[${item.label}] 重试后读回 ids=${JSON.stringify(idsOf(after.value))}（应只剩 ex_a）`)
        }
      }
      if (leftoverEntries(dir).length > 0) problems.push(`[${item.label}] 重试成功后仍残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
    } finally {
      cleanup(dir)
    }
  }
  assert.deepEqual(problems, [], `B1 .bak 目标名被目录占位问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// C. _index.families[].bytes 为数值字符串 / 负数 / 非数值文本
// ─────────────────────────────────────────────────────────────────────────────

test('C1 _index.families[].bytes 为字符串时照常核验；负数/非数值文本不得误拒有效内容或抛原生 TypeError', { timeout: 120000 }, () => {
  const problems = []
  const cases = [
    {
      label: '数值字符串+内容未变',
      bytes: (realBytes) => String(realBytes),
      tamper: false,
    },
    {
      label: '数值字符串+同 count 篡改',
      bytes: (realBytes) => String(realBytes),
      tamper: true,
      expectReject: true,
    },
    {
      label: '负数+内容未变',
      bytes: () => -5,
      tamper: false,
    },
    {
      label: '非数值文本+同 count 篡改',
      bytes: () => 'unknown',
      tamper: true,
      // 非法 bytes 等价「没有可核对的指纹」，按 R7-B01 是已知 fail-open 限制；
      // 这里只守「不得抛原生 TypeError」的最低底线，不把 fail-open 当新缺陷。
      expectReject: false,
    },
  ]
  for (const item of cases) {
    const dir = seedFamilyStore(DEV, [
      devRow('ex_a', 'A族', { note: 'A-old' }),
      devRow('ex_b', 'A族', { note: 'B-old' }),
    ], `c1-${item.label.includes('负数') ? 'neg' : item.label.includes('文本') ? 'text' : item.tamper ? 'tamper' : 'valid'}-`)
    try {
      const typeDir = path.join(dir, LIBRARY_DIR, 'ty_dev')
      const index = readJson(indexPathOf(dir))
      const family = index.families[0]
      if (family === undefined) throw new Error('前置失败：_index 没有 families')
      const familyFile = path.join(dir, family.file)
      const originalText = fs.readFileSync(familyFile, 'utf8')
      const realBytes = Buffer.byteLength(originalText, 'utf8')
      if (item.tamper) {
        const rows = originalText.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
        rows[0].note = 'TAMPERED-CONTENT'
        fs.writeFileSync(familyFile, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8')
      }
      // hash 去掉，只留 bytes 作为指纹。
      family.hash = ''
      family.bytes = item.bytes(realBytes)
      index.families = [family]
      fs.writeFileSync(indexPathOf(dir), `${JSON.stringify(index, null, 2)}\n`, 'utf8')
      fs.rmSync(manifestPathOf(dir))

      const read = attempt(() => readStore(dir))
      if (read.error !== null) {
        const message = errorText(read.error)
        if (/TypeError|Cannot read|of undefined|of null/u.test(message)) {
          problems.push(`[${item.label}] 抛了原生 TypeError：${message}`)
        } else if (item.tamper && item.expectReject && !/bytes|损坏|不一致/u.test(message)) {
          problems.push(`[${item.label}] 篡改被拒绝但原因不含 bytes/损坏：${message}`)
        } else if (!item.tamper) {
          // 内容未变：按 bytes 声明接受，或把非法 bytes 明确判为索引损坏（两者都可接受）；
          // 只有「误拒且说不清原因」或原生错误才算问题。
          if (!/经验库|分族|bytes|损坏|不一致/u.test(message)) {
            problems.push(`[${item.label}] 内容未变却被无理由拒绝：${message}`)
          }
        }
      } else if (item.tamper && item.expectReject) {
        problems.push(`[${item.label}] 同 count 篡改未被 bytes 拦住（读成功）`)
      } else if (!item.tamper && JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`[${item.label}] 读回 ids=${JSON.stringify(idsOf(read.value))}（应 2 行）`)
      }
    } finally {
      cleanup(dir)
    }
  }
  assert.deepEqual(problems, [], `C1 _index bytes 非法值问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// D. manifest.buckets[].typeId 与文件目录仅大小写不同
// ─────────────────────────────────────────────────────────────────────────────

test('D1 [缺陷] 桶 typeId 与文件目录仅大小写不同：engram_record 不得静默丢掉该类型已有行（认作同一分类或明确拒绝）', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [
    devRow('ex_a', 'A族', { note: 'old-a' }),
    devRow('ex_b', 'A族', { note: 'old-b' }),
  ], 'd1-')
  const problems = []
  try {
    const seeded = attempt(() => readStore(dir))
    if (seeded.error !== null || JSON.stringify(idsOf(seeded.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      throw new Error(`前置失败：种库读回异常：${seeded.error ? errorText(seeded.error) : JSON.stringify(idsOf(seeded.value))}`)
    }
    const manifest = readJson(manifestPathOf(dir))
    if (!Array.isArray(manifest.buckets) || manifest.buckets.length !== 1) {
      throw new Error(`前置失败：期望 1 个族桶，实际 ${JSON.stringify(manifest.buckets)}`)
    }
    const fileDir = path.dirname(String(manifest.buckets[0].file))
    if (!fileDir.toLowerCase().endsWith('/ty_dev')) throw new Error(`前置失败：族文件不在 ty_dev 目录：${manifest.buckets[0].file}`)
    // 只改大小写：`ty_dev` → `TY_DEV`，文件仍在小写目录（Windows 上是同一个目录）。
    manifest.buckets = manifest.buckets.map((bucket) => ({ ...bucket, typeId: String(bucket.typeId).toUpperCase() }))
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    // 读路径按大小写不敏感（familyShardsMismatch 已小写化比较）。允许两种安全处置：
    // ①认作同一分类并完整读出；②明确判这份 manifest 不可信而拒绝。不允许静默少读。
    const readBefore = attempt(() => readStore(dir))
    if (readBefore.error !== null) {
      const message = errorText(readBefore.error)
      if (/TypeError|Cannot read|of undefined|of null/u.test(message)) problems.push(`读路径拒绝时抛了原生 TypeError：${message}`)
      else if (!/经验库|分族|manifest|损坏|不一致/u.test(message)) problems.push(`读路径拒绝原因不带底层语义：${message}`)
    } else if (JSON.stringify(idsOf(readBefore.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`读路径在大小写不同的桶 typeId 下少读：ids=${JSON.stringify(idsOf(readBefore.value))}（应 2 行）`)
    }

    const familyFileIds = () => {
      const typeDir = path.join(dir, LIBRARY_DIR, 'ty_dev')
      const out = []
      for (const name of fs.readdirSync(typeDir).filter((entry) => entry.toLowerCase().endsWith('.jsonl'))) {
        out.push(...familyRowIdsOf(path.join(typeDir, name)))
      }
      return out.sort()
    }
    const diskIdsBefore = familyFileIds()
    if (JSON.stringify(diskIdsBefore) !== JSON.stringify(['ex_a', 'ex_b'])) {
      throw new Error(`前置失败：盘上族文件 ids=${JSON.stringify(diskIdsBefore)}（应 ex_a/ex_b）`)
    }

    const recorded = attempt(() => recordOf(dir)({
      intent: 'R12 大小写桶 typeId 下的新意图',
      action: 'R12 大小写桶 typeId 下的新做法',
      outcome: 'success',
      typeName: '开发',
      family: 'A族',
      context: ['DSH插件'],
    }))
    // 不论写回执成功还是明确拒绝，盘上原有两条经验都不许被半写覆盖掉。
    const diskIdsAfter = familyFileIds()
    for (const id of ['ex_a', 'ex_b']) {
      if (!diskIdsAfter.includes(id)) problems.push(`engram_record 后盘上族文件丢掉了 ${id}（ids=${JSON.stringify(diskIdsAfter)}）`)
    }
    if (recorded.error !== null) {
      // 明确拒绝（例如把这份 manifest 判为损坏）是可接受的安全处置；盘上旧行已在上面核对。
      if (diskIdsAfter.length > diskIdsBefore.length) problems.push(`engram_record 报错却已半写新行：ids=${JSON.stringify(diskIdsAfter)}`)
    } else {
      const firstRead = attempt(() => readStore(dir))
      if (firstRead.error !== null) problems.push(`engram_record 报成功但 readStore 抛错：${errorText(firstRead.error)}`)
      else {
        const ids = idsOf(firstRead.value)
        for (const id of ['ex_a', 'ex_b']) if (!ids.includes(id)) problems.push(`engram_record 成功后 ${id} 从读视图消失（ids=${JSON.stringify(ids)}）`)
        if (recorded.value && recorded.value.id && !ids.includes(String(recorded.value.id))) {
          problems.push(`新记录 ${String(recorded.value.id)} 不在读视图里（ids=${JSON.stringify(ids)}）`)
        }
        const byId = new Map((firstRead.value.experiences || []).map((row) => [String(row.id), row]))
        if (String((byId.get('ex_a') || {}).note || '') !== 'old-a') problems.push('ex_a 的内容被改写或丢失')
        if (String((byId.get('ex_b') || {}).note || '') !== 'old-b') problems.push('ex_b 的内容被改写或丢失')
      }
      // 再读一次：自愈若把旧行写回/把新行冲掉，也必须在第二次读暴露出来。
      const secondRead = attempt(() => readStore(dir))
      if (secondRead.error !== null) problems.push(`第二次 readStore 抛错：${errorText(secondRead.error)}`)
      else for (const id of ['ex_a', 'ex_b']) {
        if (!idsOf(secondRead.value).includes(id)) problems.push(`第二次读 ${id} 仍不在（已被静默丢掉）`)
      }
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `D1 桶 typeId 大小写不同导致局部写丢行：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// E. library 下存在 .bak 同名备份目录
// ─────────────────────────────────────────────────────────────────────────────

test('E1 [缺陷] library 下的 .bak 同名备份目录不是分类目录：不得读取其行（已删经验不得复活）、不得生成幽灵分类', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [
    devRow('ex_a', 'A族', { note: 'a' }),
    devRow('ex_b', 'A族', { note: 'b' }),
    devRow('ex_c', 'A族', { note: 'c' }),
  ], 'e1-')
  const problems = []
  try {
    const typeDir = path.join(dir, LIBRARY_DIR, 'ty_dev')
    const backupDir = path.join(dir, LIBRARY_DIR, 'ty_dev.bak')
    // 用户把整个分类目录备份成同名 .bak 目录（备份里还留着 ex_b）。
    fs.cpSync(typeDir, backupDir, { recursive: true })
    if (!fs.existsSync(backupDir)) throw new Error('前置失败：备份目录没有建出来')
    const backupFamilyFile = walk(backupDir).find((file) => file.toLowerCase().endsWith('.jsonl'))
    if (backupFamilyFile === undefined) throw new Error('前置失败：备份目录里没有族文件')
    const backupBytes = fs.readFileSync(backupFamilyFile)

    // 正式库删除 ex_b（全量写，提交成功）。
    const removed = attempt(() => writeStore(dir, {
      version: 1,
      types: DEV,
      experiences: [devRow('ex_a', 'A族', { note: 'a' }), devRow('ex_c', 'A族', { note: 'c' })],
    }))
    if (removed.error !== null) problems.push(`删除 ex_b 的全量写失败：${errorText(removed.error)}`)

    const firstRead = attempt(() => readStore(dir))
    if (firstRead.error !== null) problems.push(`备份目录在场时 readStore 抛错：${errorText(firstRead.error)}`)
    else if (JSON.stringify(idsOf(firstRead.value)) !== JSON.stringify(['ex_a', 'ex_c'])) {
      problems.push(`读路径采信了 .bak 备份目录里的行：ids=${JSON.stringify(idsOf(firstRead.value))}（应 ex_a/ex_c，ex_b 已删）`)
    }
    const secondRead = attempt(() => readStore(dir))
    if (secondRead.error !== null) problems.push(`第二次 readStore 抛错：${errorText(secondRead.error)}`)
    else if (JSON.stringify(idsOf(secondRead.value)) !== JSON.stringify(['ex_a', 'ex_c'])) {
      problems.push(`第二次读仍采信 .bak 备份目录：ids=${JSON.stringify(idsOf(secondRead.value))}（应 ex_a/ex_c）`)
    }

    const canonicalFiles = fs.readdirSync(typeDir).filter((name) => name.toLowerCase().endsWith('.jsonl'))
    const canonicalIds = canonicalFiles.length === 0 ? [] : familyRowIdsOf(path.join(typeDir, canonicalFiles[0]))
    if (JSON.stringify(canonicalIds) !== JSON.stringify(['ex_a', 'ex_c'])) {
      problems.push(`正式分类族文件被备份行污染：ids=${JSON.stringify(canonicalIds)}（应 ex_a/ex_c）`)
    }

    // .bak 目录不得被写路径当成分类目录，改名成 `ty_dev_bak` 之类的幽灵分类。
    const libraryDirs = fs.readdirSync(path.join(dir, LIBRARY_DIR)).filter((name) => {
      try { return fs.statSync(path.join(dir, LIBRARY_DIR, name)).isDirectory() } catch { return false }
    }).sort()
    const unexpectedDirs = libraryDirs.filter((name) => name !== 'ty_dev' && name !== 'ty_dev.bak')
    if (unexpectedDirs.length > 0) problems.push(`写/读路径把 .bak 备份当分类目录，生成了目录：${JSON.stringify(unexpectedDirs)}`)
    const types = Array.isArray(readJson(manifestPathOf(dir)).types) ? readJson(manifestPathOf(dir)).types : []
    const ghostTypes = types.map((type) => String(type && type.id)).filter((id) => /\.bak$|_bak$/u.test(id))
    if (ghostTypes.length > 0) problems.push(`manifest.types 出现 .bak 幽灵分类：${JSON.stringify(ghostTypes)}`)

    // 备份目录自己的内容不得被读取/写路径改写或并入正式分类。
    if (!fs.existsSync(backupFamilyFile)) problems.push(`备份目录里的族文件被删掉了：${relOf(dir, backupFamilyFile)}`)
    else if (!fs.readFileSync(backupFamilyFile).equals(backupBytes)) problems.push('备份目录里的族文件内容被写路径改写了')
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `E1 .bak 同名备份目录被当分类问题：\n- ${problems.join('\n- ')}`)
})
