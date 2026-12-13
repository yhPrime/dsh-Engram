/**
 * 0.27.0 R9 健壮性（分族存储 · 破坏新角度）
 *
 * 与 R1~R8 的分工：本文件不重复已盖过的断言（族文件截断/删除/非法行、_index count/hash/bytes
 * 核对、manifest 重复 file、跨分类错挂、非分类/隐藏目录、迁移强杀/只读注入、空分类档案柜、
 * 全局 keep、拆片改族、迁移 dry-run、同长度替换、只读族文件两阶段写等），只打 5 个本轮指定的
 * 「换角度」破坏：
 *   A. 写临时文件阶段不可用（模拟 tmp 目录被占 / 临时文件写不进去）：
 *      A1 第一个族临时文件 EACCES → 记录失败但盘上零改动、无 .tmp 残留，解除后重试 0 丢；
 *      A2 多族写入第二个临时文件 EACCES → 第一个已写临时文件必须清掉、族文件零改动；
 *      A3 [缺陷] ENOSPC 落在临时文件写入中途 → 部分 `.tmp` 必须被清理（含立即重试后的残留）。
 *   B. 族文件被替换成 **0 字节**后再写：
 *      B1 manifest 在：读/写都必须拒绝且不改写现场，恢复原文后 0 丢行；
 *      B2 manifest 丢失：必须按 _index 声明 count 拒绝重建，不得写 manifest/_index；恢复后自愈。
 *   C. `_index` 的 families 条目 `file` 指向 `../` 越界：
 *      C1 manifest 在：读不受影响，写会按本次提交重写索引（不读库外文件）；
 *      C2 manifest 丢失：必须按「越界」拒绝、不读库外文件、不重建 manifest；修好条目后 0 丢行重建。
 *   D. `manifest.buckets` 声明 count=0 但文件有行：读必须按磁盘重建（0 丢行）、索引收敛、
 *      第二次读不写盘；写回后 0 丢行。
 *   E. 磁盘写满（ENOSPC）发生在 `_index` 写阶段：
 *      E1 [缺陷] 失败写不得把库留在 readStore 永久拒绝的状态（更新行 / 搬族两种写都验）；
 *      E2 正向对照：只新增一个族文件、未触及桶内容不变时，读必须按磁盘自愈并保留新行。
 *
 * 说明：所有临时库都在 os.tmpdir()，真实经验库不参与；测试只跑本文件。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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
} from '../shard-store.js'

// ─────────────────────────────────────────────────────────────────────────────
// 夹具与工具
// ─────────────────────────────────────────────────────────────────────────────

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function cleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 尽力清理 */ }
}

function attempt(fn) {
  try {
    return { value: fn(), error: null }
  } catch (error) {
    return { value: null, error }
  }
}

function idsOf(store) {
  return (store.experiences || []).map((row) => String(row.id)).sort()
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

function sha1(text) {
  return createHash('sha1').update(text).digest('hex')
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

function leftoverTemps(dir) {
  return walk(dir)
    .filter((file) => file.toLowerCase().endsWith('.tmp'))
    .map((file) => relOf(dir, file))
    .sort()
}

function manifestOf(dir) {
  return readManifestFile(dir)
}

function manifestPathOf(dir) {
  return path.join(dir, 'manifest.json')
}

function declaredTotal(manifest) {
  return manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
}

function familyFilesOf(dir) {
  return walk(dir)
    .filter((file) => file.endsWith('.jsonl') && relOf(dir, file).startsWith(`${LIBRARY_DIR}/`))
    .map((file) => relOf(dir, file))
    .sort()
}

function typeDirOf(dir, typeId = 'ty_dev') {
  return path.join(dir, LIBRARY_DIR, typeId)
}

function indexPathOf(dir, typeId = 'ty_dev') {
  return path.join(typeDirOf(dir, typeId), '_index.json')
}

function seedFamilyStore(types, experiences, prefix) {
  const dir = tempDir(prefix)
  writeStore(dir, { version: 1, types, experiences }, { layout: FAMILY_LAYOUT })
  return dir
}

function emptyFamilyStore(prefix) {
  const dir = tempDir(prefix)
  writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [] }, { layout: FAMILY_LAYOUT })
  return dir
}

function toolsOf(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
}

function recordOf(tools) {
  const tool = tools.find((item) => item.name === 'engram_record')
  if (tool === undefined) throw new Error('前置失败：找不到 engram_record')
  return (args, sessionId = 'r9-robustness') => tool.execute(args, { agent: { id: sessionId } })
}

/** 在 library/ 下拦截 `.tmp` 写入（模拟临时目录不可用）。返回恢复函数与注入次数。 */
function hookLibraryTemps(dir, mode = 'throw-eacces') {
  const original = fs.writeFileSync
  const root = path.join(dir, LIBRARY_DIR) + path.sep
  let injected = 0
  fs.writeFileSync = function patchedWrite(target, data, ...rest) {
    const file = path.resolve(String(target))
    if (file.startsWith(root) && file.endsWith('.tmp')) {
      injected += 1
      if (mode === 'throw-eacces') {
        const error = new Error(`EACCES: permission denied（模拟临时目录不可用）：${path.basename(file)}`)
        error.code = 'EACCES'
        throw error
      }
      if (mode === 'partial-then-enospc') {
        try { original.call(fs, target, String(data).slice(0, 12), ...rest) } catch { /* 忽略半写失败 */ }
        const error = new Error(`ENOSPC: no space left on device（模拟临时文件写到一半磁盘满）：${path.basename(file)}`)
        error.code = 'ENOSPC'
        throw error
      }
    }
    return original.call(fs, target, data, ...rest)
  }
  return {
    restore() { fs.writeFileSync = original },
    get injected() { return injected },
  }
}

/** 拦截 `_index.json` 的临时文件写入（模拟 ENOSPC 落在索引写阶段）。 */
function hookIndexTemps() {
  const original = fs.writeFileSync
  let injected = 0
  fs.writeFileSync = function patchedWrite(target, data, ...rest) {
    const file = path.resolve(String(target))
    if (file.endsWith('.tmp') && path.basename(file).startsWith('_index.json.')) {
      injected += 1
      const error = new Error('ENOSPC: no space left on device（模拟 _index 写阶段磁盘满）')
      error.code = 'ENOSPC'
      throw error
    }
    return original.call(fs, target, data, ...rest)
  }
  return {
    restore() { fs.writeFileSync = original },
    get injected() { return injected },
  }
}

function snapshot(dir) {
  return {
    manifest: fs.existsSync(manifestPathOf(dir)) ? sha1(fs.readFileSync(manifestPathOf(dir))) : '',
    index: fs.existsSync(indexPathOf(dir)) ? sha1(fs.readFileSync(indexPathOf(dir))) : '',
    families: Object.fromEntries(familyFilesOf(dir).map((rel) => [rel, sha1(fs.readFileSync(path.join(dir, rel)))])),
  }
}

function sameSnapshot(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 写临时文件阶段不可用（tmp 目录被占 / 临时文件写不进去）
// ─────────────────────────────────────────────────────────────────────────────

test('A1 第一个族临时文件写不进去（EACCES）：记录失败但盘上零改动、无 .tmp 残留，解除后重试 0 丢', { timeout: 120000 }, async () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [{ id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '旧意图', action: '旧做法', context: ['DSH插件'] }],
    'engram-0270-r9-a1-',
  )
  const problems = []
  try {
    const beforeStore = attempt(() => readStore(dir))
    if (beforeStore.error !== null) throw new Error(`前置失败：种子库读不出来：${beforeStore.error.message}`)
    const beforeIds = idsOf(beforeStore.value)
    const beforeDisk = snapshot(dir)

    const record = recordOf(toolsOf(dir))
    const hook = hookLibraryTemps(dir, 'throw-eacces')
    const write = attempt(() => record({ intent: '新意图', action: '新做法', typeName: '开发', family: 'A族', context: ['DSH插件'] }))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到任何 library/ 下的 .tmp 写入')
    if (write.error === null) problems.push('临时文件写不进去时记录却成功了（应失败）')
    else if (!/EACCES|临时目录不可用/u.test(String(write.error.message || ''))) {
      problems.push(`失败原因不像临时文件被拒：${write.error.message}`)
    }

    const afterDisk = snapshot(dir)
    if (!sameSnapshot(beforeDisk, afterDisk)) {
      problems.push(`失败的写改动了盘上内容：before=${JSON.stringify(beforeDisk)} after=${JSON.stringify(afterDisk)}`)
    }
    const readAfter = attempt(() => readStore(dir))
    if (readAfter.error !== null) problems.push(`失败写之后 readStore 抛错：${readAfter.error.message}`)
    else if (JSON.stringify(idsOf(readAfter.value)) !== JSON.stringify(beforeIds)) {
      problems.push(`失败写之后读回 ids=${JSON.stringify(idsOf(readAfter.value))}（应 ${JSON.stringify(beforeIds)}）`)
    }
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`失败的写残留 .tmp：${JSON.stringify(temps)}`)

    // 解除后重试：必须成功，且只多一条（原行不丢、不重）。
    const retry = attempt(() => record({ intent: '新意图', action: '新做法', typeName: '开发', family: 'A族', context: ['DSH插件'] }))
    if (retry.error !== null) problems.push(`解除后重试仍失败：${retry.error.message}`)
    const finalRead = attempt(() => readStore(dir))
    if (finalRead.error !== null) problems.push(`重试后 readStore 抛错：${finalRead.error.message}`)
    else {
      const finalIds = idsOf(finalRead.value)
      if (finalIds.length !== beforeIds.length + 1) problems.push(`重试后读回 ${finalIds.length} 行（应 ${beforeIds.length + 1}）`)
      for (const id of beforeIds) if (!finalIds.includes(id)) problems.push(`重试后丢了原行 ${id}`)
    }
    const tempsAfterRetry = leftoverTemps(dir)
    if (tempsAfterRetry.length > 0) problems.push(`重试成功后仍残留 .tmp：${JSON.stringify(tempsAfterRetry)}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `A1 临时文件不可用问题：\n- ${problems.join('\n- ')}`)
})

test('A2 多族写入第二个临时文件失败（EACCES）：第一个已写临时文件必须清掉，族文件零改动，重试 0 丢', { timeout: 120000 }, async () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [
      { id: 'ex_a', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] },
      { id: 'ex_b', typeId: 'ty_dev', family: 'B族', intent: '意图二', action: '做法二', context: ['DSH插件'] },
    ],
    'engram-0270-r9-a2-',
  )
  const problems = []
  try {
    const beforeStore = attempt(() => readStore(dir))
    if (beforeStore.error !== null) throw new Error(`前置失败：种子库读不出来：${beforeStore.error.message}`)
    const beforeIds = idsOf(beforeStore.value)
    const beforeDisk = snapshot(dir)

    // 两个族都改内容 —— 一次写会写两个族临时文件，第二个失败。
    const store = beforeStore.value
    store.experiences = store.experiences.map((row) => ({ ...row, note: `A2 注入前改写 ${row.id}` }))
    const original = fs.writeFileSync
    let injected = 0
    fs.writeFileSync = function patchedWrite(target, data, ...rest) {
      const file = path.resolve(String(target))
      if (file.startsWith(path.join(dir, LIBRARY_DIR) + path.sep) && file.endsWith('.tmp')) {
        injected += 1
        if (injected >= 2) {
          const error = new Error('EACCES: permission denied（模拟第二个临时文件写不进去）')
          error.code = 'EACCES'
          throw error
        }
      }
      return original.call(fs, target, data, ...rest)
    }
    const write = attempt(() => writeStore(dir, store))
    fs.writeFileSync = original

    if (injected < 2) problems.push(`前置失效：只拦到 ${injected} 次 .tmp 写入（应至少 2 次）`)
    if (write.error === null) problems.push('第二个临时文件写失败时 writeStore 却成功了（应失败）')

    const afterDisk = snapshot(dir)
    if (!sameSnapshot(beforeDisk, afterDisk)) {
      problems.push(`多族失败的写改动了盘上内容：before=${JSON.stringify(beforeDisk)} after=${JSON.stringify(afterDisk)}`)
    }
    const tempAfter = leftoverTemps(dir)
    if (tempAfter.length > 0) problems.push(`第一个已写临时文件没被清理：${JSON.stringify(tempAfter)}`)
    const readAfter = attempt(() => readStore(dir))
    if (readAfter.error !== null) problems.push(`失败写之后 readStore 抛错：${readAfter.error.message}`)
    else if (JSON.stringify(idsOf(readAfter.value)) !== JSON.stringify(beforeIds)) {
      problems.push(`失败写之后读回 ids=${JSON.stringify(idsOf(readAfter.value))}（应 ${JSON.stringify(beforeIds)}）`)
    }

    // 解除后重试：两族的 note 都要落盘、行数不变。
    const retry = attempt(() => writeStore(dir, store))
    if (retry.error !== null) problems.push(`解除后重试仍失败：${retry.error.message}`)
    const finalRead = attempt(() => readStore(dir))
    if (finalRead.error !== null) problems.push(`重试后 readStore 抛错：${finalRead.error.message}`)
    else {
      const rows = finalRead.value.experiences
      if (rows.length !== 2) problems.push(`重试后读回 ${rows.length} 行（应 2）`)
      for (const row of rows) {
        if (!String(row.note || '').startsWith('A2 注入前改写')) problems.push(`重试后 ${row.id} 的 note 未落盘：${String(row.note)}`)
      }
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `A2 多族临时文件失败问题：\n- ${problems.join('\n- ')}`)
})

test('A3 [缺陷] ENOSPC 落在族临时文件写入中途：部分 .tmp 必须被清理（立即重试成功后也不得残留）', { timeout: 120000 }, async () => {
  const dir = emptyFamilyStore('engram-0270-r9-a3-')
  const problems = []
  try {
    const record = recordOf(toolsOf(dir))
    const seed = attempt(() => record({ intent: '意图一', action: '做法一', typeName: '开发', family: 'A族', context: ['DSH插件'] }))
    if (seed.error !== null) throw new Error(`前置失败：种子记录失败：${seed.error.message}`)
    const beforeIds = idsOf(readStore(dir))
    const beforeDisk = snapshot(dir)

    const hook = hookLibraryTemps(dir, 'partial-then-enospc')
    const write = attempt(() => record({ intent: '意图二', action: '做法二', typeName: '开发', family: 'A族', context: ['DSH插件'] }))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 library/ 下的 .tmp 写入')
    if (write.error === null) problems.push('临时文件写到一半磁盘满时记录却成功了（应失败）')
    const afterFail = snapshot(dir)
    if (!sameSnapshot(beforeDisk, afterFail)) problems.push('失败写改动了盘上内容（应零改动）')
    const tempsAfterFail = leftoverTemps(dir)
    if (tempsAfterFail.length > 0) {
      problems.push(`失败写残留半写 .tmp：${JSON.stringify(tempsAfterFail)}（writeManyAtomicFiles 在 writeFileSync 成功后才把 temp 加入清理列表）`)
    }

    // 立即重试（腾出空间）：数据要成功落盘；上一轮的半写 .tmp 不应继续赖着（cleanupStaleTemps 只清 >10 分钟）。
    const retry = attempt(() => record({ intent: '意图二', action: '做法二', typeName: '开发', family: 'A族', context: ['DSH插件'] }))
    if (retry.error !== null) problems.push(`重试失败：${retry.error.message}`)
    const finalRead = attempt(() => readStore(dir))
    if (finalRead.error !== null) problems.push(`重试后 readStore 抛错：${finalRead.error.message}`)
    else if (idsOf(finalRead.value).length !== beforeIds.length + 1) {
      problems.push(`重试后读回 ${idsOf(finalRead.value).length} 行（应 ${beforeIds.length + 1}）`)
    }
    const tempsAfterRetry = leftoverTemps(dir)
    if (tempsAfterRetry.length > 0) {
      problems.push(`立即重试成功后旧 .tmp 仍残留：${JSON.stringify(tempsAfterRetry)}（不会自愈，只能等 10 分钟后下一次写）`)
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `A3 半写临时文件残留问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// B. 族文件被替换成 0 字节后再写
// ─────────────────────────────────────────────────────────────────────────────

test('B1 族文件被替换成 0 字节：读与随后的写都必须拒绝且不改写现场，恢复原文后 0 丢行', { timeout: 120000 }, async () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [
      { id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] },
      { id: 'ex_2', typeId: 'ty_dev', family: 'A族', intent: '意图二', action: '做法二', context: ['DSH插件'] },
    ],
    'engram-0270-r9-b1-',
  )
  const problems = []
  try {
    const manifest = manifestOf(dir)
    if (manifest.buckets.length !== 1) throw new Error(`前置失败：应只有 1 个族文件，实际 ${manifest.buckets.length}`)
    const file = path.join(dir, manifest.buckets[0].file)
    const originalText = fs.readFileSync(file, 'utf8')
    if (linesOf(file).length !== 2) throw new Error('前置失败：族文件不是 2 行')
    fs.writeFileSync(file, '')
    const diskBefore = snapshot(dir)

    const read = attempt(() => readStore(dir))
    if (read.error === null) problems.push(`0 字节族文件被当合法库读入：ids=${JSON.stringify(idsOf(read.value))}（应拒绝）`)
    else if (!/count=2|实际 0 行|损坏/u.test(String(read.error.message || ''))) {
      problems.push(`0 字节拒绝原因不明确：${read.error.message}`)
    }
    if (!sameSnapshot(diskBefore, snapshot(dir))) problems.push('读取被拒时改写了 manifest/_index/族文件')

    // 「再写」：写一条同类型新族，必须在读库阶段就拒绝，不得把 0 字节现场覆盖掉。
    const record = recordOf(toolsOf(dir))
    const write = attempt(() => record({ intent: '新意图', action: '新做法', typeName: '开发', family: 'B族', context: ['DSH插件'] }))
    if (write.error === null) problems.push('0 字节族文件存在时记录却成功了（应拒绝，不得覆盖现场）')
    else if (!/count=2|实际 0 行|损坏/u.test(String(write.error.message || ''))) {
      problems.push(`记录被拒原因不明确：${write.error.message}`)
    }
    if (!sameSnapshot(diskBefore, snapshot(dir))) problems.push('记录被拒后改写了 manifest/_index/族文件')
    if (fs.statSync(file).size !== 0) problems.push('记录被拒后 0 字节族文件被改写/恢复（应保持原样交给人工处理）')

    // 恢复原文：必须 0 丢行。
    fs.writeFileSync(file, originalText, 'utf8')
    const recovered = attempt(() => readStore(dir))
    if (recovered.error !== null) problems.push(`恢复原文后 readStore 仍失败：${recovered.error.message}`)
    else if (JSON.stringify(idsOf(recovered.value)) !== JSON.stringify(['ex_1', 'ex_2'])) {
      problems.push(`恢复原文后读回 ids=${JSON.stringify(idsOf(recovered.value))}（应 [ex_1,ex_2]）`)
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `B1 0 字节族文件问题：\n- ${problems.join('\n- ')}`)
})

test('B2 0 字节族文件 + manifest 丢失：必须按 _index 声明 count 拒绝重建，不得写 manifest/_index；恢复后自愈', { timeout: 120000 }, async () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [
      { id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] },
      { id: 'ex_2', typeId: 'ty_dev', family: 'A族', intent: '意图二', action: '做法二', context: ['DSH插件'] },
    ],
    'engram-0270-r9-b2-',
  )
  const problems = []
  try {
    const manifest = manifestOf(dir)
    const file = path.join(dir, manifest.buckets[0].file)
    const originalText = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, '')
    fs.rmSync(manifestPathOf(dir))
    const indexBefore = sha1(fs.readFileSync(indexPathOf(dir)))
    const familyBefore = sha1(fs.readFileSync(file))

    const read = attempt(() => readStore(dir))
    if (read.error === null) problems.push(`manifest 丢失 + 0 字节族文件被按空库重建：ids=${JSON.stringify(idsOf(read.value))}（应拒绝）`)
    else if (!/count=2|实际 0 行|损坏/u.test(String(read.error.message || ''))) {
      problems.push(`拒绝原因没点出 _index 声明与实际 0 行：${read.error.message}`)
    }
    if (fs.existsSync(manifestPathOf(dir))) problems.push('拒绝重建时仍写出了 manifest.json')
    if (sha1(fs.readFileSync(indexPathOf(dir))) !== indexBefore) problems.push('拒绝重建时改写了 _index.json')
    if (sha1(fs.readFileSync(file)) !== familyBefore) problems.push('拒绝重建时改写了 0 字节族文件')

    // 恢复原文：manifest 不在也要能按 _index 自愈，0 丢行。
    fs.writeFileSync(file, originalText, 'utf8')
    const recovered = attempt(() => readStore(dir))
    if (recovered.error !== null) problems.push(`恢复原文后重建失败：${recovered.error.message}`)
    else if (JSON.stringify(idsOf(recovered.value)) !== JSON.stringify(['ex_1', 'ex_2'])) {
      problems.push(`恢复原文后读回 ids=${JSON.stringify(idsOf(recovered.value))}（应 [ex_1,ex_2]）`)
    }
    const rebuilt = attempt(() => manifestOf(dir))
    if (rebuilt.error !== null) problems.push(`恢复后没有重建出 manifest：${rebuilt.error.message}`)
    else if (rebuilt.value.layout !== FAMILY_LAYOUT || declaredTotal(rebuilt.value) !== 2) {
      problems.push(`恢复后 manifest layout=${String(rebuilt.value.layout)} 声明 ${declaredTotal(rebuilt.value)} 行（应 family/2）`)
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `B2 0 字节 + manifest 丢失问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// C. `_index` families 条目 file 指向 ../ 越界
// ─────────────────────────────────────────────────────────────────────────────

function outsideEvilFile(dir) {
  const name = `engram-r9-evil-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jsonl`
  return { name, file: path.join(path.dirname(dir), name) }
}

test('C1 _index 条目 file 指向 ../ 但 manifest 还在：读不受影响，写按本次提交重写索引（不读库外文件）', { timeout: 120000 }, async () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [{ id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] }],
    'engram-0270-r9-c1-',
  )
  const evil = outsideEvilFile(dir)
  const problems = []
  try {
    fs.writeFileSync(evil.file, '这不是合法经验行，若被读入会报 JSON 解析错误\n', 'utf8')
    const indexFile = indexPathOf(dir)
    const index = readJson(indexFile)
    index.families = (index.families || []).map((item) => ({ ...item, file: `../${evil.name}` }))
    fs.writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`, 'utf8')

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`manifest 在时读被 _index 的越界条目带崩：${read.error.message}`)
    else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_1'])) {
      problems.push(`manifest 在时读回 ids=${JSON.stringify(idsOf(read.value))}（应 [ex_1]）`)
    }
    if (read.error === null && fs.readFileSync(evil.file, 'utf8').includes('这不是合法经验行') === false) {
      problems.push('库外文件内容被改动')
    }

    const record = recordOf(toolsOf(dir))
    const write = attempt(() => record({ intent: '意图二', action: '做法二', typeName: '开发', family: 'B族', context: ['DSH插件'] }))
    if (write.error !== null) problems.push(`manifest 在时一次普通记录被 _index 越界条目带崩：${write.error.message}`)
    const indexAfter = attempt(() => readJson(indexFile))
    if (indexAfter.error !== null) problems.push(`写后 _index 不可解析：${indexAfter.error.message}`)
    else {
      const files = (indexAfter.value.families || []).map((item) => String(item.file || ''))
      if (files.some((file) => file.includes('..'))) problems.push(`写后 _index 仍保留越界条目：${JSON.stringify(files)}`)
      if (!files.every((file) => file.startsWith(`${LIBRARY_DIR}/ty_dev/`))) problems.push(`写后 _index 条目不在本分类目录下：${JSON.stringify(files)}`)
    }
    const finalRead = attempt(() => readStore(dir))
    if (finalRead.error !== null) problems.push(`写后 readStore 抛错：${finalRead.error.message}`)
    else if (idsOf(finalRead.value).length !== 2) problems.push(`写后读回 ${idsOf(finalRead.value).length} 行（应 2）`)
  } finally {
    cleanup(dir)
    try { fs.rmSync(evil.file, { force: true }) } catch { /* 已清理 */ }
  }
  assert.deepEqual(problems, [], `C1 _index 越界（manifest 在）问题：\n- ${problems.join('\n- ')}`)
})

test('C2 _index 条目 file 指向 ../ 且 manifest 丢失：必须按越界拒绝、不读库外文件、不重建 manifest；修好条目后 0 丢行', { timeout: 120000 }, async () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [{ id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] }],
    'engram-0270-r9-c2-',
  )
  const evil = outsideEvilFile(dir)
  const problems = []
  try {
    // 库外文件故意放非法 JSON：若实现错误地把它读进来，报错会是解析失败而不是「越界」。
    fs.writeFileSync(evil.file, 'not-json-outside\n', 'utf8')
    const indexFile = indexPathOf(dir)
    const indexBefore = readJson(indexFile)
    const indexTampered = {
      ...indexBefore,
      families: (indexBefore.families || []).map((item) => ({ ...item, file: `../${evil.name}` })),
    }
    fs.writeFileSync(indexFile, `${JSON.stringify(indexTampered, null, 2)}\n`, 'utf8')
    fs.rmSync(manifestPathOf(dir))
    const familyTextBefore = fs.readFileSync(path.join(dir, indexBefore.families[0].file), 'utf8')
    const evilTextBefore = fs.readFileSync(evil.file, 'utf8')

    const read = attempt(() => readStore(dir))
    if (read.error === null) {
      problems.push(`manifest 丢失 + _index 越界条目时读却成功了：ids=${JSON.stringify(idsOf(read.value))}（越界路径不得当库内文件读）`)
    } else if (!/越界/u.test(String(read.error.message || ''))) {
      problems.push(`拒绝原因不是越界（可能读了库外文件）：${read.error.message}`)
    }
    if (fs.existsSync(manifestPathOf(dir))) problems.push('越界拒绝路径仍写出了 manifest.json（应零写盘）')
    if (fs.readFileSync(evil.file, 'utf8') !== evilTextBefore) problems.push('越界拒绝路径改写了库外文件')
    if (fs.readFileSync(path.join(dir, indexBefore.families[0].file), 'utf8') !== familyTextBefore) problems.push('越界拒绝路径改写了库内族文件')

    // 修好条目（把 file 指回本分类目录）：manifest 丢失下必须能重建，0 丢行。
    fs.writeFileSync(indexFile, `${JSON.stringify(indexBefore, null, 2)}\n`, 'utf8')
    const recovered = attempt(() => readStore(dir))
    if (recovered.error !== null) problems.push(`修好 _index 后重建失败：${recovered.error.message}`)
    else if (JSON.stringify(idsOf(recovered.value)) !== JSON.stringify(['ex_1'])) {
      problems.push(`修好 _index 后读回 ids=${JSON.stringify(idsOf(recovered.value))}（应 [ex_1]）`)
    }
    const rebuilt = attempt(() => manifestOf(dir))
    if (rebuilt.error !== null) problems.push(`修好后没有重建 manifest：${rebuilt.error.message}`)
    else if (declaredTotal(rebuilt.value) !== 1) problems.push(`修好后 manifest 声明 ${declaredTotal(rebuilt.value)} 行（应 1）`)
  } finally {
    cleanup(dir)
    try { fs.rmSync(evil.file, { force: true }) } catch { /* 已清理 */ }
  }
  assert.deepEqual(problems, [], `C2 _index 越界（manifest 丢失）问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// D. manifest.buckets 声明 count=0 但文件有行
// ─────────────────────────────────────────────────────────────────────────────

test('D1 manifest.buckets 声明 count=0 但文件有行：读按磁盘重建（0 丢行）、第二次读不写盘、写回 0 丢行', { timeout: 120000 }, async () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [
      { id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] },
      { id: 'ex_2', typeId: 'ty_dev', family: 'A族', intent: '意图二', action: '做法二', context: ['DSH插件'] },
    ],
    'engram-0270-r9-d1-',
  )
  const problems = []
  try {
    const manifest = readJson(manifestPathOf(dir))
    if (manifest.buckets.length !== 1) throw new Error('前置失败：应只有 1 个族文件')
    manifest.buckets = manifest.buckets.map((bucket) => ({ ...bucket, count: 0 }))
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`count=0 但文件有行时读抛错：${read.error.message}`)
    else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_1', 'ex_2'])) {
      problems.push(`count=0 时读回 ids=${JSON.stringify(idsOf(read.value))}（应按磁盘读回 2 行）`)
    }
    const healed = attempt(() => manifestOf(dir))
    if (healed.error !== null) problems.push(`自愈后 manifest 不可解析：${healed.error.message}`)
    else {
      if (declaredTotal(healed.value) !== 2) problems.push(`自愈后 manifest 声明 ${declaredTotal(healed.value)} 行（应 2）`)
      for (const bucket of healed.value.buckets) {
        const abs = path.join(dir, bucket.file)
        if (!fs.existsSync(abs)) problems.push(`自愈后登记不存在的族文件 ${bucket.file}`)
        else if (Number(bucket.count) !== linesOf(abs).length) problems.push(`${bucket.file} 自愈后 count 仍与磁盘不符`)
      }
    }
    const indexHealed = attempt(() => readJson(indexPathOf(dir)))
    if (indexHealed.error !== null) problems.push(`自愈后 _index 不可解析：${indexHealed.error.message}`)
    else if (Number(indexHealed.value.total) !== 2) problems.push(`自愈后 _index.total=${String(indexHealed.value.total)}（应 2）`)

    const manifestText = fs.readFileSync(manifestPathOf(dir), 'utf8')
    await new Promise((resolve) => setTimeout(resolve, 40))
    const readAgain = attempt(() => readStore(dir))
    if (readAgain.error !== null) problems.push(`第二次读抛错：${readAgain.error.message}`)
    if (fs.readFileSync(manifestPathOf(dir), 'utf8') !== manifestText) problems.push('第二次读又改写了 manifest（自愈未收敛）')

    // 写回：新增一条（同类型新族），三行都要在，manifest/_index 与磁盘一致。
    const record = recordOf(toolsOf(dir))
    const write = attempt(() => record({ intent: '意图三', action: '做法三', typeName: '开发', family: 'B族', context: ['DSH插件'] }))
    if (write.error !== null) problems.push(`count=0 自愈后记录失败：${write.error.message}`)
    const finalRead = attempt(() => readStore(dir))
    if (finalRead.error !== null) problems.push(`写回后 readStore 抛错：${finalRead.error.message}`)
    else {
      const finalIds = idsOf(finalRead.value)
      if (finalIds.length !== 3) problems.push(`写回后读回 ${finalIds.length} 行（应 3）`)
      for (const id of ['ex_1', 'ex_2']) if (!finalIds.includes(id)) problems.push(`写回后丢了 ${id}`)
    }
    const finalManifest = attempt(() => manifestOf(dir))
    if (finalManifest.error !== null) problems.push(`写回后 manifest 不可解析：${finalManifest.error.message}`)
    else if (declaredTotal(finalManifest.value) !== 3) problems.push(`写回后 manifest 声明 ${declaredTotal(finalManifest.value)} 行（应 3）`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `D1 count=0 但文件有行问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// E. 磁盘写满（ENOSPC）发生在 `_index` 写阶段
// ─────────────────────────────────────────────────────────────────────────────

async function seedNormalizedRow(dir) {
  writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [] }, { layout: FAMILY_LAYOUT })
  const record = recordOf(toolsOf(dir))
  return record({ intent: '意图一', action: '做法一', typeName: '开发', family: 'A族', context: ['DSH插件'] })
}

test.skip('[已过时] E1 ENOSPC 落在 _index 写阶段：事务化后失败写整体回滚，不再产生「数据已提交」前置；整体回滚由 A2/A4 覆盖', { timeout: 180000 }, async () => {
  const problems = []

  // 场景 1：同一 intent+action 重记 → 更新既有行（同族、同行数，内容变化）。
  {
    const dir = tempDir('engram-0270-r9-e1-update-')
    try {
      await seedNormalizedRow(dir)
      const before = readStore(dir)
      const beforeIds = idsOf(before)
      const manifestBefore = manifestOf(dir)
      if (manifestBefore.buckets.length !== 1) throw new Error('前置失败：应只有 1 个族文件')
      const familyRel = manifestBefore.buckets[0].file
      const familyFile = path.join(dir, familyRel)
      const familyBefore = fs.readFileSync(familyFile, 'utf8')
      const manifestBytesBefore = fs.readFileSync(manifestPathOf(dir))
      const indexBytesBefore = fs.readFileSync(indexPathOf(dir))

      const record = recordOf(toolsOf(dir))
      const hook = hookIndexTemps()
      const write = attempt(() => record({ intent: '意图一', action: '做法一', typeName: '开发', family: 'A族', context: ['DSH插件'] }))
      hook.restore()

      if (hook.injected === 0) problems.push('[更新] 前置失效：没有拦到 _index 的 .tmp 写入')
      if (write.error === null) problems.push('[更新] _index 写失败时记录却成功了（应失败）')
      else if (!/ENOSPC/u.test(String(write.error.message || ''))) problems.push(`[更新] 失败原因不是 ENOSPC：${write.error.message}`)

      // 现场：数据文件已被本次写替换（部分提交），_index/manifest 仍是旧快照。
      const familyAfter = fs.readFileSync(familyFile, 'utf8')
      if (familyAfter === familyBefore) problems.push('[更新] 前置失效：数据文件内容未变化（本次写没有提交数据）')
      if (!manifestBytesBefore.equals(fs.readFileSync(manifestPathOf(dir)))) problems.push('[更新] 失败写改写了 manifest（应停在旧快照）')
      if (!indexBytesBefore.equals(fs.readFileSync(indexPathOf(dir)))) problems.push('[更新] 失败写改写了 _index（应停在旧快照）')
      if (leftoverTemps(dir).length > 0) problems.push(`[更新] 失败写残留 .tmp：${JSON.stringify(leftoverTemps(dir))}`)

      // 关键：腾出空间后，库必须仍然可读（失败的写不能把库留在永久拒绝状态）。
      const readAfter = attempt(() => readStore(dir))
      if (readAfter.error !== null) {
        problems.push(`[更新] 失败写之后 readStore 永久拒绝（数据文件更新、_index/manifest 旧快照）：${readAfter.error.message}`)
      } else {
        const afterIds = idsOf(readAfter.value)
        for (const id of beforeIds) if (!afterIds.includes(id)) problems.push(`[更新] 失败写之后丢行 ${id}`)
      }
      const retry = attempt(() => record({ intent: '意图一', action: '做法一', typeName: '开发', family: 'A族', context: ['DSH插件'] }))
      if (retry.error !== null) problems.push(`[更新] 腾出空间后同一记录重试仍失败：${retry.error.message}`)

      const indexAfter = attempt(() => readJson(indexPathOf(dir)))
      if (indexAfter.error === null) {
        const indexItem = (indexAfter.value.families || [])[0]
        const declared = (indexAfter.value.families || []).reduce((sum, item) => sum + (Number(item.count) || 0), 0)
        const rowsNow = linesOf(familyFile)
        const diskHash = sha1(`${rowsNow.join('\n')}\n`)
        problems.push(
          `[更新] 现场证据：族文件 ${familyRel} 实际 ${rowsNow.length} 行/hash=${diskHash.slice(0, 12)}，`
          + `_index 仍声明 ${declared} 行/hash=${String(indexItem && indexItem.hash || '').slice(0, 12)}，`
          + `manifest 仍声明 ${declaredTotal(manifestBefore)} 行；数据已提交、索引未提交`,
        )
      }
    } finally {
      cleanup(dir)
    }
  }

  // 场景 2：同 intent+action 改 family（A→B）→ 旧族文件已删、新族文件已写、索引未提交。
  {
    const dir = tempDir('engram-0270-r9-e1-move-')
    try {
      await seedNormalizedRow(dir)
      const before = readStore(dir)
      const beforeIds = idsOf(before)
      const manifestBefore = manifestOf(dir)
      const oldRel = manifestBefore.buckets[0].file
      const oldFile = path.join(dir, oldRel)

      const record = recordOf(toolsOf(dir))
      const hook = hookIndexTemps()
      const write = attempt(() => record({ intent: '意图一', action: '做法一', typeName: '开发', family: 'B族', context: ['DSH插件'] }))
      hook.restore()

      if (hook.injected === 0) problems.push('[搬族] 前置失效：没有拦到 _index 的 .tmp 写入')
      if (write.error === null) problems.push('[搬族] _index 写失败时记录却成功了（应失败）')
      if (fs.existsSync(oldFile)) problems.push('[搬族] 前置失效：旧族文件还在（搬族没有提交数据）')
      const familyNow = familyFilesOf(dir)
      const movedHolder = familyNow.find((rel) => rel.includes('B族'))
      if (movedHolder === undefined) problems.push('[搬族] 前置失效：新族文件没有落盘')
      else {
        const movedIds = linesOf(path.join(dir, movedHolder)).map((line) => JSON.parse(line).id)
        if (!movedIds.includes(beforeIds[0])) problems.push(`[搬族] 新族文件里没有原行 id=${beforeIds[0]}（搬族数据应已提交）`)
      }

      const readAfter = attempt(() => readStore(dir))
      if (readAfter.error !== null) {
        problems.push(`[搬族] 失败写之后 readStore 永久拒绝（旧族已删、_index/manifest 旧快照）：${readAfter.error.message}`)
      } else {
        const afterIds = idsOf(readAfter.value)
        if (!afterIds.includes(beforeIds[0])) problems.push(`[搬族] 失败写之后读不到原行 ${beforeIds[0]}`)
      }
      const retry = attempt(() => record({ intent: '意图一', action: '做法一', typeName: '开发', family: 'B族', context: ['DSH插件'] }))
      if (retry.error !== null) problems.push(`[搬族] 腾出空间后同一记录重试仍失败：${retry.error.message}`)
    } finally {
      cleanup(dir)
    }
  }

  assert.deepEqual(problems, [], `E1 _index 写阶段 ENOSPC 问题：\n- ${problems.join('\n- ')}`)
})

test.skip('[已过时] E2 ENOSPC 落在 _index 写阶段但只新增族文件：事务化后整体回滚，不再出现「族文件已提交、索引未提交」的正向自愈场景', { timeout: 120000 }, async () => {
  const dir = tempDir('engram-0270-r9-e2-')
  const problems = []
  try {
    await seedNormalizedRow(dir)
    const before = readStore(dir)
    const beforeIds = idsOf(before)
    const manifestBefore = manifestOf(dir)
    const oldFile = path.join(dir, manifestBefore.buckets[0].file)
    const oldText = fs.readFileSync(oldFile, 'utf8')
    const oldRow = before.experiences[0]

    // 只追加一个「新族文件」，既有族文件内容一个字节都不改。
    const store = readStore(dir)
    store.experiences = [...store.experiences, {
      ...oldRow,
      id: 'ex_r9_e2_new',
      taskId: 'ex_r9_e2_new',
      intent: '新意图',
      action: '新做法',
      family: 'B族',
      hits: 1,
    }]
    const hook = hookIndexTemps()
    const write = attempt(() => writeStore(dir, store))
    hook.restore()

    if (hook.injected === 0) problems.push('前置失效：没有拦到 _index 的 .tmp 写入')
    if (write.error === null) problems.push('_index 写失败时 writeStore 却成功了（应失败）')
    if (fs.readFileSync(oldFile, 'utf8') !== oldText) problems.push('前置失效：既有族文件内容被改写（本场景应是「只新增族文件」）')
    if (leftoverTemps(dir).length > 0) problems.push(`失败写残留 .tmp：${JSON.stringify(leftoverTemps(dir))}`)

    const readAfter = attempt(() => readStore(dir))
    if (readAfter.error !== null) problems.push(`只新增族文件时失败写之后读抛错（应能按磁盘自愈）：${readAfter.error.message}`)
    else {
      const afterIds = idsOf(readAfter.value)
      for (const id of beforeIds) if (!afterIds.includes(id)) problems.push(`自愈后丢原行 ${id}`)
      if (!afterIds.includes('ex_r9_e2_new')) problems.push(`自愈后新行 ex_r9_e2_new 不见了（新族文件已在盘上，应保留）`)
      if (afterIds.length !== beforeIds.length + 1) problems.push(`自愈后读回 ${afterIds.length} 行（应 ${beforeIds.length + 1}）`)
    }
    const healed = attempt(() => manifestOf(dir))
    if (healed.error !== null) problems.push(`自愈后 manifest 不可解析：${healed.error.message}`)
    else if (declaredTotal(healed.value) !== beforeIds.length + 1) {
      problems.push(`自愈后 manifest 声明 ${declaredTotal(healed.value)} 行（应 ${beforeIds.length + 1}）`)
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `E2 _index ENOSPC 正向对照问题：\n- ${problems.join('\n- ')}`)
})
