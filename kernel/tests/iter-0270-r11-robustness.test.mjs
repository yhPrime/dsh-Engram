/**
 * 0.27.0 R11 健壮性（分族存储 · 破坏新角度）
 *
 * 与 R1~R10 的分工（避免重复断言）：
 *  - R10 A1/A2 打过「族文件被替换成只读目录」且族仍被保留（读写都拒绝、不删目录内容）。
 *    本轮 B 换**可写**的同名目录 + 该族从新快照里**消失**：此时 stale 清理会把目录当族文件改名隔离。
 *  - R10 E2 打过「rename 阶段第二个族文件只读 EPERM」后回滚。本轮 A 换**rename 阶段目标分类目录被删（ENOENT）**：
 *    ①全量提交阶段某个分类目录在 rename 前被删 → 已提交的其它分类必须逐字节回滚，读拒绝而不是少读；
 *    ②stale 隔离阶段（提交前）第二次 rename 失败 → 已隔离的第一个族文件必须回滚（本轮缺陷 A3）。
 *  - R6 打过 manifest.buckets 里 file 越界/重复；本轮 C 专打 **file 为绝对路径**：
 *    库内绝对路径必须可读并自愈成相对路径；库外/非 library 的绝对路径不得把外部文件当经验读入。
 *  - R9 打过只读族文件/_index 的 EACCES 回滚；本轮 D 打 **library 根只读**（新分类目录 mkdir EACCES）：
 *    局部/全量写都必须零改动失败、旧库可读、解除后重试 0 丢行。
 *  - R7/R9 打过迁移 SIGKILL / 迁移目标 buckets 被文件占位；本轮 E 打 **迁移目标磁盘只读（EACCES）**：
 *    旧单文件→buckets、旧 buckets→family 两个阶段各自失败后，旧库必须仍可读、重试可完成迁移。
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
import { migrateStore, readStore, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  LIBRARY_DIR,
  contentHash,
  readManifestFile,
  writeFamilyShards,
  writeTypeShards,
} from '../shard-store.js'

// ─────────────────────────────────────────────────────────────────────────────
// 夹具与工具
// ─────────────────────────────────────────────────────────────────────────────

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r11-${prefix}-`))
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

/** 只取 library/ 下的文件：rel → base64（写事务的盘面证据）。 */
function librarySnapshot(dir) {
  const out = new Map()
  const root = path.join(dir, LIBRARY_DIR)
  for (const file of walk(root)) out.set(relOf(dir, file), fs.readFileSync(file).toString('base64'))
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

function snapshotEqual(left, right) {
  return JSON.stringify([...left]) === JSON.stringify([...right])
}

/** 全树 .tmp/.bak 残留（文件或目录都算；stale 目录被改名后就是目录形态）。 */
function leftoverEntries(dir) {
  const out = []
  const walkAll = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names.sort()) {
      const full = path.join(current, name)
      let stat
      try { stat = fs.lstatSync(full) } catch { continue }
      const rel = relOf(dir, full)
      if (name.endsWith('.tmp') || name.endsWith('.bak')) out.push({ rel, isDirectory: stat.isDirectory() })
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

function familyJsonlFiles(dir) {
  const root = path.join(dir, LIBRARY_DIR)
  return walk(root)
    .filter((file) => file.toLowerCase().endsWith('.jsonl'))
    .map((file) => relOf(dir, file))
    .sort()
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

function seedLegacyShards(experiences, prefix) {
  const dir = tempDir(prefix)
  fs.writeFileSync(path.join(dir, 'exp-lib.json'), `${JSON.stringify({ version: 1, types: DEV, experiences }, null, 2)}\n`, 'utf8')
  const migrated = attempt(() => migrateStore(dir))
  if (migrated.error !== null) throw new Error(`前置失败：旧布局迁移失败：${migrated.error.message}`)
  return dir
}

function toolsOf(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
}

function recordOf(dir) {
  const tool = toolsOf(dir).find((item) => item.name === 'engram_record')
  if (tool === undefined) throw new Error('前置失败：找不到 engram_record')
  return (args, sessionId = 'r11-robustness') => tool.execute(args, { agent: { id: sessionId } })
}

function bucketOfFamily(manifest, family) {
  return (manifest.buckets || []).find((bucket) => bucket && bucket.family === family)
}

/**
 * 给 fs 的某个同步方法挂一次「注入器」。predicate 返回 true 时计数并抛带 code 的错误；
 * predicate 里也可以做副作用（模拟「目标目录在这一刻被删」）。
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

function errorText(error) {
  return String((error && error.message) || error || '')
}

/** 保存某目录下所有文件（含子目录），用于「目录被外部删掉」后恢复现场。 */
function saveTree(root) {
  const files = []
  for (const file of walk(root)) files.push({ rel: path.relative(root, file), bytes: fs.readFileSync(file) })
  return files
}

function restoreTree(root, files) {
  for (const item of files) {
    const target = path.join(root, item.rel)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, item.bytes)
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 事务 rename 阶段目标目录被删（ENOENT）
// ─────────────────────────────────────────────────────────────────────────────

test('A1 全量写 rename 阶段某分类目录被删（ENOENT）：已提交的其它分类逐字节回滚、无临时残留、读拒绝而非少读，恢复目录后重试 0 丢行', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV_OPS, [
    rowOf('ty_dev', 'ex_a', 'A族'),
    rowOf('ty_dev', 'ex_b', 'B族'),
    rowOf('ty_ops', 'ex_c', 'C族'),
  ], 'a1-')
  const problems = []
  try {
    const manifest = readManifestFile(dir)
    const cBucket = bucketOfFamily(manifest, 'C族')
    if (cBucket === undefined) throw new Error('前置失败：manifest 里没有 C族 桶')
    const cFile = path.join(dir, cBucket.file)
    const cTypeDir = path.dirname(cFile)
    if (path.basename(cTypeDir) !== 'ty_ops') throw new Error(`前置失败：C族 不在独立分类目录：${cTypeDir}`)
    const devDir = path.join(dir, LIBRARY_DIR, 'ty_dev')
    const devBefore = new Map(saveTree(devDir).map((item) => [item.rel, item.bytes]))
    const cSaved = saveTree(cTypeDir)
    const manifestBytes = fs.readFileSync(manifestPathOf(dir))

    // 提交阶段：C族 数据 rename 时，其分类目录刚好被外部删掉 → rename ENOENT。
    const hook = patchFs('renameSync', (from, to) => {
      if (path.resolve(String(to)) !== path.resolve(cFile)) return false
      fs.rmSync(cTypeDir, { recursive: true, force: true })
      return true
    }, 'ENOENT', '模拟 rename 时目标分类目录被删')
    const next = {
      version: 1,
      types: DEV_OPS,
      experiences: [
        rowOf('ty_dev', 'ex_a', 'A族', { note: 'A1-A' }),
        rowOf('ty_dev', 'ex_b', 'B族', { note: 'A1-B' }),
        rowOf('ty_ops', 'ex_c', 'C族', { note: 'A1-C' }),
      ],
    }
    const write = attempt(() => writeStore(dir, next))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 C族 的 rename')
    if (write.error === null) problems.push('目标分类目录被删时全量写却成功了（应失败）')
    else if (!/ENOENT/u.test(errorText(write.error))) problems.push(`失败原因不像 ENOENT：${errorText(write.error)}`)

    // 已 rename 的 A/B 必须逐字节回滚；目录里的临时文件必须清掉。
    const devAfter = new Map(saveTree(devDir).map((item) => [item.rel, item.bytes]))
    if (devAfter.size !== devBefore.size) {
      problems.push(`回滚后 dev 分类文件数 ${devAfter.size}（应 ${devBefore.size}）：${JSON.stringify([...devAfter.keys()])}`)
    } else {
      for (const [rel, bytes] of devBefore) {
        const after = devAfter.get(rel)
        if (after === undefined || !after.equals(bytes)) problems.push(`回滚后 ${rel} 不是逐字节原样`)
      }
    }
    if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push('失败的全量写改写了 manifest.json')
    const leftovers = leftoverEntries(dir)
    if (leftovers.length > 0) problems.push(`失败写残留 .tmp/.bak：${JSON.stringify(leftovers)}`)

    // 被外部删掉的分类不在盘上，读必须明确拒绝，不能静默返回少读的 2 行。
    const readBroken = attempt(() => readStore(dir))
    if (readBroken.error === null) {
      problems.push(`分类目录被删后读却成功了：ids=${JSON.stringify(idsOf(readBroken.value))}（不得静默少读）`)
    } else {
      const message = errorText(readBroken.error)
      if (!message.includes(path.basename(cFile))) problems.push(`读拒绝原因没点出丢失的族文件：${message}`)
      if (!/损坏|丢失|缺失|分族/u.test(message)) problems.push(`读拒绝原因不带底层语义：${message}`)
    }

    // 恢复被外部删掉的目录后重试：应完整提交，A/B 的新内容落盘、C 原行不丢。
    restoreTree(cTypeDir, cSaved)
    const retry = attempt(() => writeStore(dir, next))
    if (retry.error !== null) problems.push(`恢复目录后重试仍失败：${errorText(retry.error)}`)
    else {
      const rows = readStore(dir).experiences
      if (JSON.stringify(idsOf({ experiences: rows })) !== JSON.stringify(['ex_a', 'ex_b', 'ex_c'])) {
        problems.push(`重试后读回 ids=${JSON.stringify(idsOf({ experiences: rows }))}（应 ex_a/ex_b/ex_c）`)
      }
      const byId = new Map(rows.map((row) => [String(row.id), row]))
      for (const [id, note] of [['ex_a', 'A1-A'], ['ex_b', 'A1-B'], ['ex_c', 'A1-C']]) {
        if (String((byId.get(id) || {}).note || '') !== note) problems.push(`重试后 ${id} 的新内容未落盘`)
      }
    }
    if (leftoverEntries(dir).length > 0) problems.push(`重试成功后仍残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `A1 rename 阶段分类目录被删问题：\n- ${problems.join('\n- ')}`)
})

test('A2 全量写 rename 阶段第二次 rename 抛 ENOENT（未删任何数据）：盘面必须逐字节回到写前、无 .tmp/.bak，重试成功', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [
    devRow('ex_a', 'A族'),
    devRow('ex_b', 'B族'),
    devRow('ex_c', 'C族'),
  ], 'a2-')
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
      types: DEV,
      experiences: [
        devRow('ex_a', 'A族', { note: 'A2-A' }),
        devRow('ex_b', 'B族', { note: 'A2-B' }),
        devRow('ex_c', 'C族', { note: 'A2-C' }),
      ],
    }
    // rename 已提交 A/B 之后，C 的 rename 抛 ENOENT（只模拟竞态，不删任何真实文件）。
    const hook = patchFs('renameSync', (_from, to) => path.resolve(String(to)) === path.resolve(cFile), 'ENOENT', '模拟 rename 竞态')
    const write = attempt(() => writeStore(dir, next))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 C族 的 rename')
    if (write.error === null) problems.push('rename 抛 ENOENT 时全量写却成功了（应失败）')
    const after = dataSnapshot(dir)
    const diff = diffSnapshot(before, after)
    if (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) {
      problems.push(`失败的全量写不是零改动：${JSON.stringify(diff)}`)
    }
    if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push('失败的全量写改写了 manifest.json')
    const leftovers = leftoverEntries(dir)
    if (leftovers.length > 0) problems.push(`失败写残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
    const readBack = attempt(() => readStore(dir))
    if (readBack.error !== null) problems.push(`回滚后 readStore 抛错：${errorText(readBack.error)}`)
    else if (JSON.stringify(idsOf(readBack.value)) !== JSON.stringify(['ex_a', 'ex_b', 'ex_c'])) {
      problems.push(`回滚后读回 ids=${JSON.stringify(idsOf(readBack.value))}（应 3 行）`)
    }

    const retry = attempt(() => writeStore(dir, next))
    if (retry.error !== null) problems.push(`解除注入后重试仍失败：${errorText(retry.error)}`)
    else {
      const rows = readStore(dir).experiences
      for (const row of rows) {
        if (String(row.note || '') !== `A2-${String(row.id).slice(-1).toUpperCase()}`) {
          problems.push(`重试后 ${row.id} 的新内容未落盘：note=${String(row.note)}`)
        }
      }
    }
    if (leftoverEntries(dir).length > 0) problems.push(`重试成功后仍残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `A2 rename 阶段 ENOENT 回滚问题：\n- ${problems.join('\n- ')}`)
})

test('A3 [缺陷] stale 隔离阶段第二次 rename 失败（ENOENT）：已隔离的第一个族文件必须回滚，失败写后旧快照仍可读、重试可继续', { timeout: 180000 }, () => {
  const problems = []
  const cases = [
    { label: '全量写', run: (dir) => writeStore(dir, { version: 1, types: DEV, experiences: [devRow('ex_b', 'B族')] }) },
    {
      label: '局部写',
      run: (dir) => writeTypeShards(dir, readManifestFile(dir), {
        types: DEV,
        touchedTypeIds: ['ty_dev'],
        rowsByType: { ty_dev: [devRow('ex_b', 'B族')] },
      }),
    },
  ]
  for (const item of cases) {
    const dir = seedFamilyStore(DEV, [
      devRow('ex_a', 'A族'),
      devRow('ex_b', 'B族'),
      devRow('ex_c', 'C族'),
    ], `a3-${item.label === '全量写' ? 'full' : 'local'}-`)
    try {
      const before = dataSnapshot(dir)
      const manifestBytes = fs.readFileSync(manifestPathOf(dir))
      let staleRenames = 0
      const hook = patchFs('renameSync', (from, to) => {
        const target = String(to)
        if (!target.endsWith('.bak')) return false
        if (!String(from).toLowerCase().endsWith('.jsonl')) return false
        staleRenames += 1
        return staleRenames === 2
      }, 'ENOENT', '模拟 stale 隔离时目录被删')
      const write = attempt(() => item.run(dir))
      hook.restore()

      if (hook.injected === 0) problems.push(`[${item.label}] 前置失效：没有拦到第二个 stale rename（实际 ${staleRenames} 次）`)
      if (write.error === null) problems.push(`[${item.label}] stale 隔离失败时写却成功了（应失败）`)

      const leftovers = leftoverEntries(dir)
      if (leftovers.length > 0) {
        problems.push(`[${item.label}] 失败写把已隔离的族文件留成 .bak（未回滚）：${JSON.stringify(leftovers)}`)
      }
      const diff = diffSnapshot(before, dataSnapshot(dir))
      if (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) {
        problems.push(`[${item.label}] 失败写留下半状态：${JSON.stringify(diff)}`)
      }
      const readBack = attempt(() => readStore(dir))
      if (readBack.error !== null) {
        problems.push(`[${item.label}] 失败写之后旧快照读不出来：${errorText(readBack.error)}`)
      } else if (JSON.stringify(idsOf(readBack.value)) !== JSON.stringify(['ex_a', 'ex_b', 'ex_c'])) {
        problems.push(`[${item.label}] 失败写之后读回 ids=${JSON.stringify(idsOf(readBack.value))}（应 3 行）`)
      }
      if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push(`[${item.label}] 失败写改写了 manifest.json`)

      // 注入解除后，普通的新记录必须能继续；旧 3 行 + 新 1 行。
      const retry = attempt(() => recordOf(dir)({ intent: 'R11 重试记录', action: '重试写入', typeName: '开发', family: 'B族', context: ['DSH插件'] }))
      if (retry.error !== null) problems.push(`[${item.label}] 注入解除后新记录仍失败（只能人工修盘）：${errorText(retry.error)}`)
      else {
        const afterIds = idsOf(attempt(() => readStore(dir)).value || { experiences: [] })
        if (afterIds.length !== 4) problems.push(`[${item.label}] 重试后读回 ${afterIds.length} 行（应 4：旧 3 + 新 1）`)
      }
    } finally {
      cleanup(dir)
    }
  }
  assert.deepEqual(problems, [], `A3 stale 隔离中途失败未回滚问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// B. 族文件被替换成同名目录（可写），且该族从新快照里消失
// ─────────────────────────────────────────────────────────────────────────────

test('B1 [缺陷] 同名目录不得被当成 stale 族文件改名隔离：写失败或忽略都可以，但用户目录必须留在原路径、不得出现 .bak 目录', { timeout: 180000 }, () => {
  const problems = []
  const cases = [
    {
      label: '局部写',
      run: (dir, manifest) => writeTypeShards(dir, manifest, {
        types: DEV,
        touchedTypeIds: ['ty_dev'],
        rowsByType: { ty_dev: [devRow('ex_b', 'B族')] },
      }),
    },
    {
      label: '全量写',
      run: (dir, manifest) => writeFamilyShards(dir, { version: 1, types: DEV, experiences: [devRow('ex_b', 'B族')] }, manifest),
    },
  ]
  for (const item of cases) {
    const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], `b1-${item.label === '全量写' ? 'full' : 'local'}-`)
    try {
      const manifest = readManifestFile(dir)
      const aBucket = bucketOfFamily(manifest, 'A族')
      if (aBucket === undefined) throw new Error('前置失败：manifest 里没有 A族 桶')
      const aPath = path.join(dir, aBucket.file)
      fs.rmSync(aPath)
      fs.mkdirSync(aPath)
      fs.writeFileSync(path.join(aPath, 'user-note.txt'), '用户自己的目录内容\n', 'utf8')

      const write = attempt(() => item.run(dir, manifest))
      const stillDir = (() => { try { return fs.statSync(aPath).isDirectory() } catch { return false } })()
      const note = (() => { try { return fs.readFileSync(path.join(aPath, 'user-note.txt'), 'utf8') } catch { return '' } })()
      const baks = leftoverEntries(dir)
      if (!stillDir) problems.push(`[${item.label}] 与族文件同名的用户目录被写路径移走/删掉了（原路径不是目录）`)
      if (note === '') problems.push(`[${item.label}] 用户目录内容不在原路径（被改名隔离）`)
      if (baks.length > 0) problems.push(`[${item.label}] 写后留下 .tmp/.bak（目录形态的残留无法被 GC 清掉）：${JSON.stringify(baks)}`)
      if (write.error === null) {
        // 允许「忽略这个非族文件、照常提交」，但读视图必须只包含本次快照。
        const ids = attempt(() => idsOf(readStore(dir)))
        if (ids.error !== null) problems.push(`[${item.label}] 写成功但读失败：${errorText(ids.error)}`)
        else if (JSON.stringify(ids.value) !== JSON.stringify(['ex_b'])) problems.push(`[${item.label}] 写成功但读回 ${JSON.stringify(ids.value)}（应只含 ex_b）`)
      }
    } finally {
      cleanup(dir)
    }
  }
  assert.deepEqual(problems, [], `B1 同名目录被当 stale 族文件问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// C. manifest.buckets 中 file 为绝对路径
// ─────────────────────────────────────────────────────────────────────────────

test('C1 buckets.file 是库内绝对路径：读 0 丢行，manifest 自愈回相对路径，第二次读不写盘', { timeout: 120000 }, async () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'c1-')
  const problems = []
  try {
    const manifest = readJson(manifestPathOf(dir))
    const originalFiles = manifest.buckets.map((bucket) => bucket.file)
    manifest.buckets = manifest.buckets.map((bucket, index) => (
      index === 0 ? { ...bucket, file: path.resolve(dir, bucket.file) } : bucket
    ))
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    if (!path.isAbsolute(manifest.buckets[0].file)) problems.push('前置失效：构造出来的不是绝对路径')

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`库内绝对路径让读抛错：${errorText(read.error)}`)
    else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`库内绝对路径读回 ids=${JSON.stringify(idsOf(read.value))}（应 ex_a/ex_b）`)
    }
    const healed = attempt(() => readJson(manifestPathOf(dir)))
    if (healed.error !== null) problems.push(`自愈后 manifest 不可解析：${errorText(healed.error)}`)
    else {
      const files = healed.value.buckets.map((bucket) => String(bucket.file || ''))
      if (files.some((file) => path.isAbsolute(file))) problems.push(`自愈后 manifest.buckets 仍是绝对路径：${JSON.stringify(files)}`)
      const normalized = files.map((file) => file.split(path.sep).join('/')).sort()
      if (JSON.stringify(normalized) !== JSON.stringify([...originalFiles].sort())) {
        problems.push(`自愈后分片登记变了：${JSON.stringify(normalized)}（应 ${JSON.stringify(originalFiles)}）`)
      }
    }
    const manifestBytes = fs.readFileSync(manifestPathOf(dir))
    const familyBefore = librarySnapshot(dir)
    await new Promise((resolve) => setTimeout(resolve, 40))
    const readAgain = attempt(() => readStore(dir))
    if (readAgain.error !== null) problems.push(`第二次读抛错：${errorText(readAgain.error)}`)
    if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push('第二次读又改写了 manifest（自愈未收敛）')
    if (!snapshotEqual(librarySnapshot(dir), familyBefore)) problems.push('第二次读改写了族文件')
    if (leftoverEntries(dir).length > 0) problems.push(`读自愈残留：${JSON.stringify(leftoverEntries(dir))}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `C1 库内绝对路径问题：\n- ${problems.join('\n- ')}`)
})

test('C2 buckets.file 是库外绝对路径：必须拒绝（越界）、不得把库外文件当经验读入或改写，盘面零改动', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'c2-')
  const outside = tempDir('c2-outside-')
  const problems = []
  try {
    const decoyFile = path.join(outside, 'evil.jsonl')
    const decoyText = `${JSON.stringify(rowOf('ty_dev', 'ex_evil', 'A族', { intent: '库外不该被读', action: '库外不该被读' }))}\n`
    fs.writeFileSync(decoyFile, decoyText, 'utf8')
    const manifest = readJson(manifestPathOf(dir))
    manifest.buckets = manifest.buckets.map((bucket, index) => (
      index === 0
        ? { ...bucket, file: decoyFile, count: 1, bytes: Buffer.byteLength(decoyText, 'utf8'), hash: contentHash(decoyText) }
        : bucket
    ))
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    const before = dataSnapshot(dir)

    const read = attempt(() => readStore(dir))
    if (read.error === null) {
      problems.push(`库外绝对路径没被拒绝：ids=${JSON.stringify(idsOf(read.value))}（不得把库外文件当经验读入）`)
    } else {
      const message = errorText(read.error)
      if (!/越界/u.test(message)) problems.push(`拒绝原因不是路径越界：${message}`)
      if (!message.includes(decoyFile)) problems.push(`拒绝原因没点出越界路径：${message}`)
    }
    if (fs.readFileSync(decoyFile, 'utf8') !== decoyText) problems.push('读失败时改写了库外文件')
    const diff = diffSnapshot(before, dataSnapshot(dir))
    if (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) {
      problems.push(`拒绝越界时仍改写了库内盘面：${JSON.stringify(diff)}`)
    }
    if (leftoverEntries(dir).length > 0) problems.push(`拒绝越界时残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
  } finally {
    cleanup(outside)
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `C2 库外绝对路径问题：\n- ${problems.join('\n- ')}`)
})

test('C3 buckets.file 是库内但非 library 的绝对路径（sessions/ 诱饵）：不得把诱饵行当经验，manifest 收敛到 library 实际内容', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'c3-')
  const problems = []
  try {
    const decoyDir = path.join(dir, 'sessions')
    fs.mkdirSync(decoyDir, { recursive: true })
    const decoyFile = path.join(decoyDir, 'decoy.jsonl')
    const decoyText = `${JSON.stringify(rowOf('ty_dev', 'ex_decoy', 'A族', { intent: '诱饵', action: '诱饵' }))}\n`
    fs.writeFileSync(decoyFile, decoyText, 'utf8')
    const manifest = readJson(manifestPathOf(dir))
    manifest.buckets = manifest.buckets.map((bucket, index) => (
      index === 0
        ? { ...bucket, file: decoyFile, count: 1, bytes: Buffer.byteLength(decoyText, 'utf8'), hash: contentHash(decoyText) }
        : bucket
    ))
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`库内非 library 绝对路径让读抛错（应只读 library）：${errorText(read.error)}`)
    else {
      const got = idsOf(read.value)
      if (got.includes('ex_decoy')) problems.push(`诱饵行被当经验读入：ids=${JSON.stringify(got)}`)
      if (JSON.stringify(got) !== JSON.stringify(['ex_a', 'ex_b'])) problems.push(`读回 ids=${JSON.stringify(got)}（应只有 library 的 ex_a/ex_b）`)
    }
    if (fs.readFileSync(decoyFile, 'utf8') !== decoyText) problems.push('读路径改写了 sessions 下的诱饵文件')
    const healed = attempt(() => readJson(manifestPathOf(dir)))
    if (healed.error === null) {
      const files = healed.value.buckets.map((bucket) => String(bucket.file || ''))
      if (files.some((file) => path.isAbsolute(file) || !file.startsWith(`${LIBRARY_DIR}/`))) {
        problems.push(`自愈后仍登记非 library 路径：${JSON.stringify(files)}`)
      }
    }
    if (leftoverEntries(dir).length > 0) problems.push(`读自愈残留：${JSON.stringify(leftoverEntries(dir))}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `C3 库内非 library 绝对路径问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// D. library 根只读（写 EACCES）
// ─────────────────────────────────────────────────────────────────────────────

function readonlyLibraryRootHook(dir) {
  const libraryRoot = path.resolve(path.join(dir, LIBRARY_DIR))
  return patchFs('mkdirSync', (target) => {
    const full = path.resolve(String(target))
    return full.startsWith(`${libraryRoot}${path.sep}`) && !fs.existsSync(full)
  }, 'EACCES', '模拟 library 根只读（不能新建分类目录）')
}

test('D1 library 根只读（局部写新建分类目录 EACCES）：写零改动失败、旧库可读、无锁残留，解除后重试 0 丢行', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族')], 'd1-')
  const problems = []
  try {
    const libraryRoot = path.join(dir, LIBRARY_DIR)
    const beforeLib = librarySnapshot(dir)
    const beforeManifest = fs.readFileSync(manifestPathOf(dir))
    const beforeTypes = readStore(dir).types.map((type) => String(type.name)).sort()
    const record = recordOf(dir)

    const hook = readonlyLibraryRootHook(dir)
    const write = attempt(() => record({ intent: '只读根首次记录', action: '记录一条', typeName: '只读分类', family: 'A族', context: ['DSH插件'] }))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 library 根下的 mkdir')
    if (write.error === null) problems.push('library 根只读时局部写却成功了（应失败）')
    else if (!/EACCES/u.test(errorText(write.error))) problems.push(`失败原因不像 EACCES：${errorText(write.error)}`)
    if (!snapshotEqual(librarySnapshot(dir), beforeLib)) problems.push(`失败写改动了 library：${JSON.stringify(diffSnapshot(beforeLib, librarySnapshot(dir)))}`)
    if (!fs.readFileSync(manifestPathOf(dir)).equals(beforeManifest)) problems.push('失败写改写了 manifest.json')
    if (JSON.stringify(fs.readdirSync(libraryRoot).sort()) !== JSON.stringify(['ty_dev'])) {
      problems.push(`失败写留下了新分类目录：${JSON.stringify(fs.readdirSync(libraryRoot))}`)
    }
    if (fs.existsSync(path.join(dir, 'exp-lib.json.lock'))) problems.push('失败写残留写锁目录')
    const readBack = attempt(() => readStore(dir))
    if (readBack.error !== null) problems.push(`失败写之后 readStore 抛错：${errorText(readBack.error)}`)
    else {
      if (JSON.stringify(idsOf(readBack.value)) !== JSON.stringify(['ex_a'])) problems.push(`失败写之后读回 ids=${JSON.stringify(idsOf(readBack.value))}`)
      const types = readBack.value.types.map((type) => String(type.name)).sort()
      if (JSON.stringify(types) !== JSON.stringify(beforeTypes)) problems.push(`失败写之后类型变了：${JSON.stringify(types)}（应 ${JSON.stringify(beforeTypes)}）`)
    }

    const retry = attempt(() => record({ intent: '只读根首次记录', action: '记录一条', typeName: '只读分类', family: 'A族', context: ['DSH插件'] }))
    if (retry.error !== null) problems.push(`解除只读后重试仍失败：${errorText(retry.error)}`)
    else {
      const store = readStore(dir)
      if (store.experiences.length !== 2) problems.push(`重试后读回 ${store.experiences.length} 行（应 2）`)
      const type = store.types.find((item) => String(item.name) === '只读分类')
      if (type === undefined) problems.push('重试后新分类没有登记')
      else if (!fs.existsSync(path.join(libraryRoot, String(type.id)))) problems.push('重试后新分类目录没有创建')
    }
    if (leftoverEntries(dir).length > 0) problems.push(`重试后残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `D1 library 根只读（局部写）问题：\n- ${problems.join('\n- ')}`)
})

test('D2 library 根只读（全量写新建分类目录 EACCES）：写零改动失败、manifest 不动、旧库可读，解除后重试 0 丢行', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族')], 'd2-')
  const problems = []
  try {
    const libraryRoot = path.join(dir, LIBRARY_DIR)
    const before = dataSnapshot(dir)
    const beforeManifest = fs.readFileSync(manifestPathOf(dir))
    const next = {
      version: 1,
      types: [...DEV, { id: 'ty_ro', name: '只读分类' }],
      experiences: [devRow('ex_a', 'A族'), rowOf('ty_ro', 'ex_ro', 'A族', { note: 'D2' })],
    }

    const hook = readonlyLibraryRootHook(dir)
    const write = attempt(() => writeStore(dir, next))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 library 根下的 mkdir')
    if (write.error === null) problems.push('library 根只读时全量写却成功了（应失败）')
    else if (!/EACCES/u.test(errorText(write.error))) problems.push(`失败原因不像 EACCES：${errorText(write.error)}`)
    const diff = diffSnapshot(before, dataSnapshot(dir))
    if (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) {
      problems.push(`失败的全量写不是零改动：${JSON.stringify(diff)}`)
    }
    if (!fs.readFileSync(manifestPathOf(dir)).equals(beforeManifest)) problems.push('失败的全量写改写了 manifest.json')
    if (JSON.stringify(fs.readdirSync(libraryRoot).sort()) !== JSON.stringify(['ty_dev'])) {
      problems.push(`失败写留下了新分类目录：${JSON.stringify(fs.readdirSync(libraryRoot))}`)
    }
    const readBack = attempt(() => readStore(dir))
    if (readBack.error !== null) problems.push(`失败写之后 readStore 抛错：${errorText(readBack.error)}`)
    else if (JSON.stringify(idsOf(readBack.value)) !== JSON.stringify(['ex_a'])) {
      problems.push(`失败写之后读回 ids=${JSON.stringify(idsOf(readBack.value))}（应 ex_a）`)
    }

    const retry = attempt(() => writeStore(dir, next))
    if (retry.error !== null) problems.push(`解除只读后重试仍失败：${errorText(retry.error)}`)
    else {
      const ids = idsOf(readStore(dir))
      if (JSON.stringify(ids) !== JSON.stringify(['ex_a', 'ex_ro'])) problems.push(`重试后读回 ids=${JSON.stringify(ids)}（应 ex_a/ex_ro）`)
      if (!fs.existsSync(path.join(libraryRoot, 'ty_ro'))) problems.push('重试后新分类目录没有创建')
    }
    if (leftoverEntries(dir).length > 0) problems.push(`重试后残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `D2 library 根只读（全量写）问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// E. 迁移时目标磁盘只读（EACCES）后的旧库可读性
// ─────────────────────────────────────────────────────────────────────────────

function legacyPayload() {
  return { version: 1, types: DEV, experiences: [devRow('ex_1', 'A族'), devRow('ex_2', 'B族')] }
}

test('E1 旧单文件 → buckets 迁移，分片临时文件写 EACCES：旧库逐字节原样且可读，无 manifest/分片残留，重试可完成', { timeout: 120000 }, () => {
  const dir = tempDir('e1-')
  const problems = []
  try {
    const payload = legacyPayload()
    const legacyText = `${JSON.stringify(payload, null, 2)}\n`
    fs.writeFileSync(path.join(dir, 'exp-lib.json'), legacyText, 'utf8')
    const before = readStore(dir)
    if (JSON.stringify(idsOf(before)) !== JSON.stringify(['ex_1', 'ex_2'])) throw new Error('前置失败：旧单文件库读不出来')

    const bucketsRoot = path.resolve(path.join(dir, 'buckets'))
    const hook = patchFs('writeFileSync', (target) => {
      const full = path.resolve(String(target))
      return full.startsWith(`${bucketsRoot}${path.sep}`) && full.endsWith('.tmp')
    }, 'EACCES', '模拟迁移目标磁盘只读')
    const migrated = attempt(() => migrateStore(dir))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 buckets 下的 .tmp 写入')
    if (migrated.error === null) problems.push('目标磁盘只读时迁移却成功了（应失败）')
    else if (!/EACCES/u.test(errorText(migrated.error))) problems.push(`失败原因不像 EACCES：${errorText(migrated.error)}`)
    if (fs.readFileSync(path.join(dir, 'exp-lib.json'), 'utf8') !== legacyText) problems.push('失败迁移改写了旧单文件库')
    if (fs.existsSync(manifestPathOf(dir))) problems.push('失败迁移写出了 manifest.json')
    if (familyJsonlFiles(dir).length > 0) problems.push(`失败迁移在 library 留下族文件：${JSON.stringify(familyJsonlFiles(dir))}`)
    if (leftoverEntries(dir).length > 0) problems.push(`失败迁移残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
    let bucketsJsonl = []
    try { bucketsJsonl = fs.readdirSync(path.join(dir, 'buckets')).filter((name) => name.endsWith('.jsonl')) } catch { bucketsJsonl = [] }
    if (bucketsJsonl.length > 0) problems.push(`失败迁移残留 buckets 分片：${JSON.stringify(bucketsJsonl)}`)
    const readAfter = attempt(() => readStore(dir))
    if (readAfter.error !== null) problems.push(`失败迁移后旧库读不出来：${errorText(readAfter.error)}`)
    else if (JSON.stringify(idsOf(readAfter.value)) !== JSON.stringify(['ex_1', 'ex_2'])) {
      problems.push(`失败迁移后读回 ids=${JSON.stringify(idsOf(readAfter.value))}（应 ex_1/ex_2）`)
    }

    const retry = attempt(() => migrateStore(dir))
    if (retry.error !== null) problems.push(`解除只读后重试迁移仍失败：${errorText(retry.error)}`)
    else {
      if (retry.value.migrated !== true) problems.push('重试迁移没有标记 migrated=true')
      const readFinal = attempt(() => readStore(dir))
      if (readFinal.error !== null) problems.push(`迁移成功后读失败：${errorText(readFinal.error)}`)
      else if (JSON.stringify(idsOf(readFinal.value)) !== JSON.stringify(['ex_1', 'ex_2'])) {
        problems.push(`迁移成功后读回 ids=${JSON.stringify(idsOf(readFinal.value))}`)
      }
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `E1 单文件→buckets 迁移 EACCES 问题：\n- ${problems.join('\n- ')}`)
})

test('E2 旧 buckets → 分族迁移，_index rename EACCES：已提交族文件整体回滚、旧布局仍可读，重试可完成迁移', { timeout: 120000 }, () => {
  const dir = seedLegacyShards([devRow('ex_1', 'A族'), devRow('ex_2', 'B族')], 'e2-')
  const problems = []
  try {
    const base = readStore(dir)
    const next = { ...base, experiences: base.experiences.map((row) => ({ ...row, family: 'A族' })) }
    const oldIds = idsOf(base)
    const hook = patchFs('renameSync', (_from, to) => path.basename(String(to)) === '_index.json', 'EACCES', '模拟迁移目标磁盘只读')
    const migrated = attempt(() => writeStore(dir, next, { layout: FAMILY_LAYOUT }))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 _index.json 的 rename')
    if (migrated.error === null) problems.push('目标磁盘只读时迁移却成功了（应失败）')
    else if (!/EACCES|占用|rename/u.test(errorText(migrated.error))) problems.push(`失败原因不像写入被拒：${errorText(migrated.error)}`)
    const familyFiles = familyJsonlFiles(dir)
    if (familyFiles.length !== 0) problems.push(`失败迁移没有回滚已提交的族文件：${JSON.stringify(familyFiles)}`)
    if (leftoverEntries(dir).length > 0) problems.push(`失败迁移残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
    const manifestAfter = attempt(() => readJson(manifestPathOf(dir)))
    if (manifestAfter.error !== null) problems.push(`失败迁移后 manifest 不可解析：${errorText(manifestAfter.error)}`)
    else if (manifestAfter.value.layout === FAMILY_LAYOUT) problems.push('失败迁移切换了 manifest.layout=family')
    const readAfter = attempt(() => readStore(dir))
    if (readAfter.error !== null) problems.push(`失败迁移后旧布局读不出来：${errorText(readAfter.error)}`)
    else if (JSON.stringify(idsOf(readAfter.value)) !== JSON.stringify(oldIds)) {
      problems.push(`失败迁移后读回 ids=${JSON.stringify(idsOf(readAfter.value))}（应 ${JSON.stringify(oldIds)}）`)
    }

    const retry = attempt(() => writeStore(dir, next, { layout: FAMILY_LAYOUT }))
    if (retry.error !== null) problems.push(`解除只读后重试迁移仍失败：${errorText(retry.error)}`)
    else {
      const manifest = readJson(manifestPathOf(dir))
      if (manifest.layout !== FAMILY_LAYOUT) problems.push(`重试后 layout=${String(manifest.layout)}（应 family）`)
      const readFinal = attempt(() => readStore(dir))
      if (readFinal.error !== null) problems.push(`迁移成功后读失败：${errorText(readFinal.error)}`)
      else if (JSON.stringify(idsOf(readFinal.value)) !== JSON.stringify(oldIds)) {
        problems.push(`迁移成功后读回 ids=${JSON.stringify(idsOf(readFinal.value))}`)
      }
      const families = [...new Set((manifest.buckets || []).map((bucket) => String(bucket.family || '')))]
      if (JSON.stringify(families) !== JSON.stringify(['A族'])) problems.push(`迁移后族分布=${JSON.stringify(families)}（应 ['A族']）`)
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `E2 buckets→分族迁移 EACCES 问题：\n- ${problems.join('\n- ')}`)
})

test('E3 旧 buckets → 分族迁移，manifest 写 EACCES：旧布局仍可读，重试可收敛到分族且 0 丢行', { timeout: 120000 }, () => {
  const dir = seedLegacyShards([devRow('ex_1', 'A族'), devRow('ex_2', 'B族')], 'e3-')
  const problems = []
  try {
    const base = readStore(dir)
    const next = { ...base, experiences: base.experiences.map((row) => ({ ...row, family: 'A族' })) }
    const oldIds = idsOf(base)
    const hook = patchFs('writeFileSync', (target) => {
      const baseName = path.basename(String(target))
      return baseName.startsWith('manifest.json.') && baseName.endsWith('.tmp')
    }, 'EACCES', '模拟迁移目标磁盘只读')
    const migrated = attempt(() => writeStore(dir, next, { layout: FAMILY_LAYOUT }))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 manifest.json 的 .tmp 写入')
    if (migrated.error === null) problems.push('manifest 写不进去时迁移却成功了（应失败）')
    const manifestAfter = attempt(() => readJson(manifestPathOf(dir)))
    if (manifestAfter.error !== null) problems.push(`失败迁移后 manifest 不可解析：${errorText(manifestAfter.error)}`)
    else if (manifestAfter.value.layout === FAMILY_LAYOUT) problems.push('失败迁移切换了 manifest.layout=family')
    if (leftoverEntries(dir).length > 0) problems.push(`失败迁移残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
    // 数据可能已提交到 library（允许），但 manifest 还停在旧布局时读必须仍走旧桶，0 丢行。
    const readAfter = attempt(() => readStore(dir))
    if (readAfter.error !== null) problems.push(`失败迁移后旧布局读不出来：${errorText(readAfter.error)}`)
    else if (JSON.stringify(idsOf(readAfter.value)) !== JSON.stringify(oldIds)) {
      problems.push(`失败迁移后读回 ids=${JSON.stringify(idsOf(readAfter.value))}（应 ${JSON.stringify(oldIds)}）`)
    }

    const retry = attempt(() => writeStore(dir, next, { layout: FAMILY_LAYOUT }))
    if (retry.error !== null) problems.push(`解除只读后重试迁移仍失败：${errorText(retry.error)}`)
    else {
      const manifest = readJson(manifestPathOf(dir))
      if (manifest.layout !== FAMILY_LAYOUT) problems.push(`重试后 layout=${String(manifest.layout)}（应 family）`)
      const readFinal = attempt(() => readStore(dir))
      if (readFinal.error !== null) problems.push(`迁移成功后读失败：${errorText(readFinal.error)}`)
      else if (JSON.stringify(idsOf(readFinal.value)) !== JSON.stringify(oldIds)) {
        problems.push(`迁移成功后读回 ids=${JSON.stringify(idsOf(readFinal.value))}`)
      }
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `E3 buckets→分族迁移 manifest EACCES 问题：\n- ${problems.join('\n- ')}`)
})

test('E4 旧单文件 → buckets 迁移，旧库改名 EACCES：旧库逐字节原样且可读，无 manifest/分片残留，重试可完成', { timeout: 120000 }, () => {
  const dir = tempDir('e4-')
  const problems = []
  try {
    const payload = legacyPayload()
    const legacyText = `${JSON.stringify(payload, null, 2)}\n`
    fs.writeFileSync(path.join(dir, 'exp-lib.json'), legacyText, 'utf8')
    if (JSON.stringify(idsOf(readStore(dir))) !== JSON.stringify(['ex_1', 'ex_2'])) throw new Error('前置失败：旧单文件库读不出来')

    const hook = patchFs('renameSync', (_from, to) => path.basename(String(to)) === 'exp-lib.legacy.json', 'EACCES', '模拟迁移目标磁盘只读')
    const migrated = attempt(() => migrateStore(dir))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到旧库改名')
    if (migrated.error === null) problems.push('旧库改名失败时迁移却成功了（应失败）')
    else if (!/旧库改名失败|EACCES/u.test(errorText(migrated.error))) problems.push(`失败原因不像旧库改名被拒：${errorText(migrated.error)}`)
    if (fs.readFileSync(path.join(dir, 'exp-lib.json'), 'utf8') !== legacyText) problems.push('失败迁移改写了旧单文件库')
    if (fs.existsSync(manifestPathOf(dir))) problems.push('失败迁移写出了 manifest.json')
    let bucketsJsonl = []
    try { bucketsJsonl = fs.readdirSync(path.join(dir, 'buckets')).filter((name) => name.endsWith('.jsonl')) } catch { bucketsJsonl = [] }
    if (bucketsJsonl.length > 0) problems.push(`失败迁移残留 buckets 分片：${JSON.stringify(bucketsJsonl)}`)
    if (leftoverEntries(dir).length > 0) problems.push(`失败迁移残留 .tmp/.bak：${JSON.stringify(leftoverEntries(dir))}`)
    const readAfter = attempt(() => readStore(dir))
    if (readAfter.error !== null) problems.push(`失败迁移后旧库读不出来：${errorText(readAfter.error)}`)
    else if (JSON.stringify(idsOf(readAfter.value)) !== JSON.stringify(['ex_1', 'ex_2'])) {
      problems.push(`失败迁移后读回 ids=${JSON.stringify(idsOf(readAfter.value))}`)
    }

    const retry = attempt(() => migrateStore(dir))
    if (retry.error !== null) problems.push(`解除只读后重试迁移仍失败：${errorText(retry.error)}`)
    else {
      const readFinal = attempt(() => readStore(dir))
      if (readFinal.error !== null) problems.push(`迁移成功后读失败：${errorText(readFinal.error)}`)
      else if (JSON.stringify(idsOf(readFinal.value)) !== JSON.stringify(['ex_1', 'ex_2'])) {
        problems.push(`迁移成功后读回 ids=${JSON.stringify(idsOf(readFinal.value))}`)
      }
      if (!fs.existsSync(path.join(dir, 'exp-lib.legacy.json'))) problems.push('迁移成功后旧库没有改名保留')
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `E4 单文件→buckets 迁移旧库改名 EACCES 问题：\n- ${problems.join('\n- ')}`)
})
