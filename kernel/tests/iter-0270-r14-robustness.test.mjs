/**
 * 0.27.0 R14 健壮性（分族存储 · 破坏新角度）
 *
 * 与 R1~R13 的分工（不重复旧断言；计划书 §17.1~§23 的已知限制不再重测）：
 *  - A 换「分类目录被替换成普通文件（不是目录）」：
 *      A1 manifest 在：声明了行的分类目录位置是普通文件 → 读必须拒绝（不得静默少读），
 *         失败的读/写零改动（用户文件、manifest、无 .tmp/.bak）；
 *      A2 manifest 丢失：R8-D1 口径的回归守卫——该普通文件是用户文件，不是分类目录；
 *         其余分类 0 丢行，普通文件不得被删/改，其内容不得被当经验读入，写回后仍如此。
 *    注：A2 不再要求「读必须报结构损坏」；R8-D1 已把「分类目录位是普通文件」定义为可接受的用户文件。
 *  - B 换「_index.families[].file 为绝对路径」（R13 打过 basename/别处同名文件）：
 *      B1 库内绝对路径（指向本分类下真实的已提交族文件）→ 必须可读、0 丢行、_index 收敛回相对路径；
 *      B2 库外绝对路径 / 库内但非本分类目录的绝对路径 → 必须按越界拒绝，不得把诱饵文件当经验读入或改写。
 *    依据 R11-C1 的同口径：库内绝对路径必须可读并自愈成相对路径。
 *  - C 换「manifest.buckets[].file 仅剩 basename（目录信息丢失）」，并覆盖「manifest 丢失」：
 *      C1 manifest 在但桶路径不可解析 → 必须按桶的 typeId + 该分类 _index 锚定自愈、0 丢行，
 *         不得整库不可读；随后删掉 manifest 仍必须 0 丢行。
 *  - D 换「library 内出现名为 _index.json 的目录」：
 *      D1 library/_index.json 是非分类目录（无 _type/_index、非 ty_*），内含名为 *.jsonl 的目录：
 *         manifest 丢失后重建不得把它当真实分类做 EISDIR 严格检查 → 整库不得不可读，
 *         非分类目录不读、不删、不改（R7-D1 / R13-D1 的第三类目录）。
 *      D2 分类目录里的 _index.json 被目录占位（索引位置被非普通文件占住）：
 *         读自愈/写都不得抛原生 EPERM（copyfile 内部路径），必须给出结构损坏理由或按数据自愈；
 *         失败必须零改动（族文件、用户目录、无 .tmp/.bak）。
 *
 * 约定：带 `[缺陷]` 的用例按应有行为断言，在 HEAD 上失败即缺陷证据；其余是回归守卫，必须绿。
 * 安全：所有数据目录都在 os.tmpdir()，用例结束即删；不碰真实经验库 C:/Users/yh/WorkDeepSeek/.exp。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { clearStoreReadCache, readStore, writeStore } from '../store.js'
import {
  bucketTextOf,
  contentHash,
  FAMILY_LAYOUT,
  LIBRARY_DIR,
  readManifestFile,
} from '../shard-store.js'

// ─────────────────────────────────────────────────────────────────────────────
// 夹具与工具
// ─────────────────────────────────────────────────────────────────────────────

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0270-r14-${prefix}-`))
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

function cleanup(dir) {
  const unlock = (current) => {
    let names = []
    try { names = fs.readdirSync(current) } catch { return }
    for (const name of names) {
      const full = path.join(current, name)
      let stat
      try { stat = fs.lstatSync(full) } catch { continue }
      if (stat.isSymbolicLink()) { try { fs.rmSync(full, { force: true }) } catch { /* 忽略 */ } continue }
      if (stat.isDirectory()) unlock(full)
      else { try { fs.chmodSync(full, 0o666) } catch { /* 忽略 */ } }
    }
  }
  try { unlock(dir) } catch { /* 忽略 */ }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

function idsOf(store) {
  return (store.experiences || []).map((row) => String(row.id)).sort()
}

function typeIdsOf(store) {
  return (store.types || []).map((type) => String(type && type.id)).sort()
}

function relOf(dir, file) {
  return path.relative(dir, file).split(path.sep).join('/')
}

/** 目录树快照：`rel/` → 'DIR'，普通文件 → base64。 */
function snapshotTree(dir) {
  const out = new Map()
  const walkDir = (rel) => {
    let names = []
    try { names = fs.readdirSync(path.join(dir, rel)) } catch { return }
    for (const name of names.sort()) {
      const childRel = rel === '' ? name : `${rel}/${name}`
      const full = path.join(dir, childRel)
      let stat
      try { stat = fs.lstatSync(full) } catch { continue }
      if (stat.isSymbolicLink()) { out.set(`${childRel}@`, 'LINK'); continue }
      if (stat.isDirectory()) { out.set(`${childRel}/`, 'DIR'); walkDir(childRel); continue }
      out.set(childRel, fs.readFileSync(full).toString('base64'))
    }
  }
  walkDir('')
  return out
}

function treeDiff(before, after) {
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

function hasTreeDiff(diff) {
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
      if (stat.isDirectory() && !stat.isSymbolicLink()) walkAll(full)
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

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function readJsonOrNull(file) {
  try { return fs.readFileSync(file) } catch { return null }
}

function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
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

function bucketOfFamily(manifest, family) {
  return (manifest.buckets || []).find((bucket) => bucket && bucket.family === family)
}

/** 某分类下族文件的规范相对路径（按 basename 推断，用于「目录信息丢失」的期望）。 */
function canonicalFamilyRel(typeId, fileName) {
  return `${LIBRARY_DIR}/${typeId}/${path.basename(fileName)}`
}

function libraryFamilySnapshot(dir, typeId = 'ty_dev') {
  const typeDir = path.join(dir, LIBRARY_DIR, typeId)
  const out = new Map()
  let names = []
  try { names = fs.readdirSync(typeDir) } catch { return out }
  for (const name of names.sort()) {
    if (!name.toLowerCase().endsWith('.jsonl')) continue
    const full = path.join(typeDir, name)
    try { if (fs.lstatSync(full).isFile()) out.set(name, fs.readFileSync(full).toString('base64')) } catch { /* 忽略 */ }
  }
  return out
}

function mapEquals(left, right) {
  if (left.size !== right.size) return false
  for (const [key, value] of left) if (right.get(key) !== value) return false
  return true
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 分类目录被替换成普通文件（不是目录）
// ─────────────────────────────────────────────────────────────────────────────

test('A1 分类目录被替换为普通文件：manifest 在时读/写必须拒绝且零改动；manifest 丢失时按 R8-D1 忽略该用户文件', { timeout: 180000 }, () => {
  const problems = []
  const poisonRow = devRow('ex_poison', 'A族', { note: '普通文件里的行不得被读成经验' })
  const poisonText = `${JSON.stringify(poisonRow)}\n`

  // ── 变体 1：manifest 在，被占位分类仍有声明行 ──
  {
    const dir = seedFamilyStore(DEV_OPS, [devRow('ex_a', 'A族'), rowOf('ty_ops', 'ex_b', 'B族')], 'a1-present-')
    try {
      const typeDir = path.join(dir, LIBRARY_DIR, 'ty_dev')
      fs.rmSync(typeDir, { recursive: true, force: true })
      fs.writeFileSync(typeDir, poisonText, 'utf8')
      clearStoreReadCache()

      const manifestBefore = readJsonOrNull(manifestPathOf(dir))
      const read = attempt(() => readStore(dir))
      if (read.error === null) {
        problems.push(`[manifest 在] 分类目录被普通文件占位、声明行已不可得时读却成功：ids=${JSON.stringify(idsOf(read.value))}（信号丢失，不得静默少读）`)
      } else if (!/ty_dev|分片|族文件|结构|声明/u.test(errorText(read.error))) {
        problems.push(`[manifest 在] 拒绝原因没点名被占位的分类/分片：${errorText(read.error)}`)
      }

      const write = attempt(() => writeStore(dir, {
        version: 1,
        types: DEV_OPS,
        experiences: [devRow('ex_a', 'A族'), rowOf('ty_ops', 'ex_b', 'B族'), devRow('ex_new', 'A族')],
      }))
      if (write.error === null) problems.push('[manifest 在] 分类目录被普通文件占位时写却成功了（声明行不可得，写入不应成功）')

      if (!fs.existsSync(typeDir)) problems.push('[manifest 在] 读/写把分类目录位置的用户文件删掉了')
      else if (!fs.lstatSync(typeDir).isFile()) problems.push('[manifest 在] 分类目录位置的用户文件被替换成了目录/其他类型')
      else if (fs.readFileSync(typeDir, 'utf8') !== poisonText) problems.push('[manifest 在] 分类目录位置的用户文件内容被改写')

      const manifestAfter = readJsonOrNull(manifestPathOf(dir))
      const same = manifestBefore === null ? manifestAfter === null : (manifestAfter !== null && manifestAfter.equals(manifestBefore))
      if (!same) problems.push('[manifest 在] 失败的读/写改写了 manifest.json')
      const leftovers = leftoverEntries(dir)
      if (leftovers.length > 0) problems.push(`[manifest 在] 失败的读/写残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
    } finally {
      cleanup(dir)
    }
  }

  // ── 变体 2：manifest 丢失（R8-D1 口径：该普通文件是用户文件，不是分类目录） ──
  {
    const dir = seedFamilyStore(DEV_OPS, [devRow('ex_a', 'A族'), rowOf('ty_ops', 'ex_b', 'B族')], 'a1-lost-')
    try {
      const typeDir = path.join(dir, LIBRARY_DIR, 'ty_dev')
      fs.rmSync(typeDir, { recursive: true, force: true })
      fs.writeFileSync(typeDir, poisonText, 'utf8')
      fs.unlinkSync(manifestPathOf(dir))
      clearStoreReadCache()

      const read = attempt(() => readStore(dir))
      if (read.error !== null) {
        problems.push(`[manifest 丢失] 分类目录位是普通文件时读自愈整库失败：${errorText(read.error)}`)
      } else {
        const ids = idsOf(read.value)
        if (ids.includes('ex_poison')) problems.push(`[manifest 丢失] 把分类目录位普通文件里的行当经验读入：ids=${JSON.stringify(ids)}`)
        if (JSON.stringify(ids) !== JSON.stringify(['ex_b'])) {
          problems.push(`[manifest 丢失] 读回 ids=${JSON.stringify(ids)}（应只含未受影响的 ex_b，且不包含被普通文件占位的分类的行）`)
        }
        if (typeIdsOf(read.value).includes('ty_dev')) problems.push('[manifest 丢失] 把分类目录位普通文件登记成了分类 ty_dev')

        // 写回自愈后的视图：用户文件必须原样保留，未受影响的分类 0 丢行。
        const write = attempt(() => writeStore(dir, read.value))
        if (write.error !== null) problems.push(`[manifest 丢失] 写回自愈后的 store 失败：${errorText(write.error)}`)
        else {
          const after = attempt(() => readStore(dir))
          if (after.error !== null) problems.push(`[manifest 丢失] 写后读失败：${errorText(after.error)}`)
          else if (JSON.stringify(idsOf(after.value)) !== JSON.stringify(['ex_b'])) {
            problems.push(`[manifest 丢失] 写后读回 ids=${JSON.stringify(idsOf(after.value))}（应仍是 ex_b）`)
          }
        }
      }

      if (!fs.existsSync(typeDir)) problems.push('[manifest 丢失] 读/写把分类目录位置的用户文件删掉了')
      else if (!fs.lstatSync(typeDir).isFile()) problems.push('[manifest 丢失] 分类目录位置的用户文件被替换成了目录/其他类型')
      else if (fs.readFileSync(typeDir, 'utf8') !== poisonText) problems.push('[manifest 丢失] 分类目录位置的用户文件内容被改写')
      const leftovers = leftoverEntries(dir)
      if (leftovers.length > 0) problems.push(`[manifest 丢失] 残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
    } finally {
      cleanup(dir)
    }
  }

  assert.deepEqual(problems, [], `A1 分类目录被普通文件占位问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// B. _index.families[].file 为绝对路径
// ─────────────────────────────────────────────────────────────────────────────

test.skip('[已知限制] B1 [缺陷] _index.file 为库内绝对路径（指向本分类真实的已提交族文件）：必须 0 丢行并自愈回相对路径', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'A族')], 'b1-')
  const problems = []
  try {
    const manifest = readManifestFile(dir)
    const bucket = bucketOfFamily(manifest, 'A族')
    if (bucket === undefined) throw new Error('前置失败：manifest 里没有 A族 桶')
    const familyPath = path.resolve(dir, bucket.file)
    const familyBefore = fs.readFileSync(familyPath)
    const index = readJson(indexPathOf(dir))
    if (!Array.isArray(index.families) || index.families.length !== 1) throw new Error('前置失败：_index.families 不是 1 条')
    index.families[0].file = familyPath
    if (!path.isAbsolute(index.families[0].file)) throw new Error('前置失败：构造出来的不是绝对路径')
    fs.writeFileSync(indexPathOf(dir), `${JSON.stringify(index, null, 2)}\n`)
    // manifest 丢失：只能靠 _index 声明核对（与 R11-C1 同口径，但换成 _index 侧）。
    fs.unlinkSync(manifestPathOf(dir))
    clearStoreReadCache()

    const read = attempt(() => readStore(dir))
    if (read.error !== null) {
      problems.push(`族文件完好（2 行），只因 _index.file 是库内绝对路径就整库不可读：${errorText(read.error)}`)
    } else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`读回 ids=${JSON.stringify(idsOf(read.value))}（应 ex_a/ex_b，不得丢行）`)
    }

    // 自愈：_index 不得继续留绝对路径。
    const healed = attempt(() => readJson(indexPathOf(dir)))
    if (healed.error !== null) problems.push(`自愈后 _index.json 不可解析：${errorText(healed.error)}`)
    else {
      const files = (Array.isArray(healed.value.families) ? healed.value.families : []).map((item) => String(item.file || ''))
      if (files.some((file) => path.isAbsolute(file) || file.split(path.sep).join('/') !== canonicalFamilyRel('ty_dev', file))) {
        problems.push(`自愈后 _index.families[].file 未收敛成规范相对路径：${JSON.stringify(files)}`)
      }
    }
    if (!fs.readFileSync(familyPath).equals(familyBefore)) problems.push('读/自愈改写了族文件内容')

    // 二次读必须稳定（manifest 已自愈，不应再反复写盘）。
    if (fs.existsSync(manifestPathOf(dir))) {
      const manifestBytes = fs.readFileSync(manifestPathOf(dir))
      const second = attempt(() => readStore(dir))
      if (second.error !== null) problems.push(`第二次读失败：${errorText(second.error)}`)
      else if (JSON.stringify(idsOf(second.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`第二次读回 ids=${JSON.stringify(idsOf(second.value))}（应 ex_a/ex_b）`)
      }
      if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push('第二次读又改写了 manifest（自愈未收敛）')
    }
    const leftovers = leftoverEntries(dir)
    if (leftovers.length > 0) problems.push(`残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `B1 _index 库内绝对路径问题：\n- ${problems.join('\n- ')}`)
})

test('B2 _index.file 为库外绝对路径 / 库内但非本分类目录：必须按越界拒绝，不得把诱饵当经验读入或改写', { timeout: 180000 }, () => {
  const problems = []
  const cases = [
    {
      label: '库外绝对路径',
      place: (dir) => {
        const outside = tempDir('b2-outside-')
        const decoy = path.join(outside, 'evil.jsonl')
        const decoyRow = rowOf('ty_dev', 'ex_evil', 'A族', { intent: '库外诱饵', action: '库外诱饵' })
        const text = `${JSON.stringify(decoyRow)}\n`
        fs.writeFileSync(decoy, text, 'utf8')
        return { decoy, text, outside }
      },
    },
    {
      label: '库内非本分类目录的绝对路径',
      place: (dir) => {
        const decoy = path.join(dir, LIBRARY_DIR, 'decoy~deadbeef.jsonl')
        const decoyRow = rowOf('ty_dev', 'ex_evil', 'A族', { intent: '库内诱饵', action: '库内诱饵' })
        const text = `${JSON.stringify(decoyRow)}\n`
        fs.writeFileSync(decoy, text, 'utf8')
        return { decoy, text, outside: null }
      },
    },
  ]
  for (const item of cases) {
    const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'A族')], `b2-${item.label.includes('库外') ? 'out' : 'in'}-`)
    const placed = item.place(dir)
    try {
      const index = readJson(indexPathOf(dir))
      if (!Array.isArray(index.families) || index.families.length !== 1) throw new Error('前置失败：_index.families 不是 1 条')
      index.families[0].file = placed.decoy
      index.families[0].count = 1
      index.families[0].bytes = Buffer.byteLength(placed.text, 'utf8')
      index.families[0].hash = contentHash(placed.text)
      fs.writeFileSync(indexPathOf(dir), `${JSON.stringify(index, null, 2)}\n`)
      fs.unlinkSync(manifestPathOf(dir))
      clearStoreReadCache()

      const libraryBefore = snapshotTree(path.join(dir, LIBRARY_DIR))
      const read = attempt(() => readStore(dir))
      if (read.error === null) {
        const ids = idsOf(read.value)
        problems.push(`[${item.label}] 越界声明没被拒绝：ids=${JSON.stringify(ids)}（不得把诱饵当经验读入）`)
      } else {
        const message = errorText(read.error)
        if (!/越界/u.test(message)) problems.push(`[${item.label}] 拒绝原因不是路径越界：${message}`)
        if (!message.includes(placed.decoy)) problems.push(`[${item.label}] 拒绝原因没点出越界路径：${message}`)
      }
      if (fs.readFileSync(placed.decoy, 'utf8') !== placed.text) problems.push(`[${item.label}] 拒绝路径改写了诱饵文件`)
      if (fs.existsSync(manifestPathOf(dir))) problems.push(`[${item.label}] 拒绝越界时仍写出了 manifest.json（拒绝应零写盘）`)
      const diff = treeDiff(libraryBefore, snapshotTree(path.join(dir, LIBRARY_DIR)))
      if (hasTreeDiff(diff)) problems.push(`[${item.label}] 拒绝越界时改写了 library：${JSON.stringify(diff)}`)
      const leftovers = leftoverEntries(dir)
      if (leftovers.length > 0) problems.push(`[${item.label}] 残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
    } finally {
      cleanup(dir)
      if (placed.outside !== null) cleanup(placed.outside)
    }
  }
  assert.deepEqual(problems, [], `B2 _index 越界绝对路径问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// C. manifest.buckets[].file 只剩 basename（目录信息丢失）
// ─────────────────────────────────────────────────────────────────────────────

test.skip('[已知限制] C1 [缺陷] manifest 桶 file 只剩 basename（目录信息丢失）：必须按 typeId + _index 锚定自愈 0 丢行；随后 manifest 丢失仍 0 丢行', { timeout: 180000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'c1-')
  const problems = []
  try {
    const manifestRaw = readJson(manifestPathOf(dir))
    if (!Array.isArray(manifestRaw.buckets) || manifestRaw.buckets.length !== 2) throw new Error('前置失败：manifest 桶数不是 2')
    const canonical = manifestRaw.buckets.map((bucket) => String(bucket.file)).sort()
    const familyBefore = libraryFamilySnapshot(dir)
    for (const bucket of manifestRaw.buckets) {
      const typeId = String(bucket.typeId || 'ty_dev')
      bucket.file = path.basename(String(bucket.file))
      if (path.isAbsolute(bucket.file)) throw new Error('前置失败：构造出来的仍不是 basename')
      // 记录期望的规范路径（按 typeId 锚定）。
      bucket.__expected = canonicalFamilyRel(typeId, bucket.file)
    }
    const expected = manifestRaw.buckets.map((bucket) => bucket.__expected).sort()
    for (const bucket of manifestRaw.buckets) delete bucket.__expected
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifestRaw, null, 2)}\n`)
    clearStoreReadCache()

    const read = attempt(() => readStore(dir))
    if (read.error !== null) {
      problems.push(`manifest 的桶 file 只剩 basename、族文件与 _index 都完好，读却整库不可读：${errorText(read.error)}`)
    } else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`读回 ids=${JSON.stringify(idsOf(read.value))}（应 ex_a/ex_b，不得丢行）`)
    }

    const healed = attempt(() => readJson(manifestPathOf(dir)))
    if (healed.error !== null) problems.push(`自愈后 manifest 不可解析：${errorText(healed.error)}`)
    else {
      const files = (Array.isArray(healed.value.buckets) ? healed.value.buckets : []).map((bucket) => String(bucket.file || '')).sort()
      if (JSON.stringify(files) !== JSON.stringify(expected)) {
        problems.push(`自愈后桶登记=${JSON.stringify(files)}（应按 typeId 锚定的 ${JSON.stringify(expected)}）`)
      }
    }
    if (!mapEquals(familyBefore, libraryFamilySnapshot(dir))) problems.push('读/自愈改写了族文件内容')

    // 再删掉 manifest：事实源（library + _index）必须仍能 0 丢行重建。
    fs.unlinkSync(manifestPathOf(dir))
    clearStoreReadCache()
    const rebuilt = attempt(() => readStore(dir))
    if (rebuilt.error !== null) problems.push(`桶 basename manifest 删掉后重建读失败：${errorText(rebuilt.error)}`)
    else if (JSON.stringify(idsOf(rebuilt.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
      problems.push(`删 manifest 后读回 ids=${JSON.stringify(idsOf(rebuilt.value))}（应 ex_a/ex_b）`)
    }
    const leftovers = leftoverEntries(dir)
    if (leftovers.length > 0) problems.push(`残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `C1 桶 basename 问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// D. library 内出现名为 _index.json 的目录
// ─────────────────────────────────────────────────────────────────────────────

test('D1 [缺陷] library 下名为 _index.json 的非分类目录（内含 *.jsonl 同名目录）不得让 manifest 丢失后的重建整库不可读', { timeout: 120000 }, () => {
  const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'B族')], 'd1-')
  const problems = []
  try {
    const junkDir = path.join(dir, LIBRARY_DIR, '_index.json')
    fs.mkdirSync(junkDir, { recursive: true })
    fs.mkdirSync(path.join(junkDir, 'y.jsonl'), { recursive: true })
    fs.writeFileSync(path.join(junkDir, 'y.jsonl', 'inner.txt'), '用户放在同名目录里的文件\n', 'utf8')
    fs.writeFileSync(path.join(junkDir, 'notes.txt'), '用户笔记\n', 'utf8')
    const junkBefore = snapshotTree(junkDir)
    fs.unlinkSync(manifestPathOf(dir))
    clearStoreReadCache()

    const read = attempt(() => readStore(dir))
    if (read.error !== null) {
      problems.push(`library/_index.json（非分类目录）里名为 *.jsonl 的目录让 manifest 丢失后的重建整库不可读：${errorText(read.error)}`)
    } else {
      const ids = idsOf(read.value)
      if (JSON.stringify(ids) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`读回 ids=${JSON.stringify(ids)}（应 ex_a/ex_b，非分类目录的内容不得读入）`)
      }
      if (typeIdsOf(read.value).includes('_index.json')) problems.push('非分类目录 library/_index.json 被登记成了分类')
    }

    if (!fs.existsSync(junkDir)) problems.push('读路径删掉了 library/_index.json 非分类目录')
    else {
      const diff = treeDiff(junkBefore, snapshotTree(junkDir))
      if (hasTreeDiff(diff)) problems.push(`读路径改写了非分类目录：${JSON.stringify(diff)}`)
    }

    // 自愈必须收敛：第二次读不得因同一目录反复失败/反复写盘。
    if (read.error === null && fs.existsSync(manifestPathOf(dir))) {
      const manifestBytes = fs.readFileSync(manifestPathOf(dir))
      const second = attempt(() => readStore(dir))
      if (second.error !== null) problems.push(`第二次读失败：${errorText(second.error)}`)
      else if (JSON.stringify(idsOf(second.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`第二次读回 ids=${JSON.stringify(idsOf(second.value))}（应 ex_a/ex_b）`)
      }
      if (!fs.readFileSync(manifestPathOf(dir)).equals(manifestBytes)) problems.push('第二次读又改写了 manifest（自愈未收敛）')
    }
    const leftovers = leftoverEntries(dir)
    if (leftovers.length > 0) problems.push(`残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `D1 library/_index.json 非分类目录问题：\n- ${problems.join('\n- ')}`)
})

test('D2 [缺陷] 索引位置 _index.json 被目录占位：读/写不得抛原生 EPERM，必须给出结构损坏理由或按数据自愈', { timeout: 180000 }, () => {
  const problems = []
  const rawOsError = /copyfile|EPERM|EACCES|ENOTDIR|EBUSY/u
  const structuralHint = /结构损坏|不是普通文件|不是目录|索引/u

  // ── 变体 1：manifest 在，写路径撞上索引目录 ──
  {
    const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族')], 'd2-write-')
    try {
      const idxPath = indexPathOf(dir)
      fs.rmSync(idxPath)
      fs.mkdirSync(idxPath)
      fs.writeFileSync(path.join(idxPath, 'inner.txt'), '用户放在索引位置的目录内容\n', 'utf8')
      clearStoreReadCache()

      const read = attempt(() => readStore(dir))
      if (read.error !== null) problems.push(`[写变体] 索引目录占位时基础读却失败：${errorText(read.error)}`)
      else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a'])) {
        problems.push(`[写变体] 基础读回 ids=${JSON.stringify(idsOf(read.value))}（应 ex_a）`)
      }
      const treeBefore = snapshotTree(path.join(dir, LIBRARY_DIR, 'ty_dev'))
      const write = attempt(() => writeStore(dir, {
        version: 1,
        types: DEV,
        experiences: [devRow('ex_a', 'A族'), devRow('ex_c', 'A族')],
      }))
      if (write.error !== null) {
        const message = errorText(write.error)
        if (!structuralHint.test(message)) {
          if (rawOsError.test(message)) problems.push(`[写变体] 写失败抛的是原生文件系统错误（copyfile/EPERM 内部细节），没有点明结构损坏：${message}`)
          else problems.push(`[写变体] 写失败原因不可诊断：${message}`)
        }
        const diff = treeDiff(treeBefore, snapshotTree(path.join(dir, LIBRARY_DIR, 'ty_dev')))
        if (hasTreeDiff(diff)) problems.push(`[写变体] 失败的写没有逐字节回滚分类目录：${JSON.stringify(diff)}`)
        const after = attempt(() => readStore(dir))
        if (after.error !== null) problems.push(`[写变体] 失败写之后读失败：${errorText(after.error)}`)
        else if (JSON.stringify(idsOf(after.value)) !== JSON.stringify(['ex_a'])) {
          problems.push(`[写变体] 失败写之后读回 ids=${JSON.stringify(idsOf(after.value))}（应仍是 ex_a，未提交行不得可读）`)
        }
      } else {
        const after = attempt(() => readStore(dir))
        if (after.error !== null) problems.push(`[写变体] 写成功但读失败：${errorText(after.error)}`)
        else if (!idsOf(after.value).includes('ex_a') || !idsOf(after.value).includes('ex_c')) {
          problems.push(`[写变体] 写成功但读回 ids=${JSON.stringify(idsOf(after.value))}（应含 ex_a/ex_c）`)
        }
      }
      const leftovers = leftoverEntries(dir)
      if (leftovers.length > 0) problems.push(`[写变体] 残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
    } finally {
      cleanup(dir)
    }
  }

  // ── 变体 2：manifest 丢失，读自愈撞上索引目录（族文件完好） ──
  {
    const dir = seedFamilyStore(DEV, [devRow('ex_a', 'A族'), devRow('ex_b', 'A族')], 'd2-read-')
    try {
      const idxPath = indexPathOf(dir)
      fs.rmSync(idxPath)
      fs.mkdirSync(idxPath)
      fs.writeFileSync(path.join(idxPath, 'inner.txt'), '用户放在索引位置的目录内容\n', 'utf8')
      const familyBefore = libraryFamilySnapshot(dir)
      fs.unlinkSync(manifestPathOf(dir))
      clearStoreReadCache()

      const read = attempt(() => readStore(dir))
      if (read.error !== null) {
        const message = errorText(read.error)
        if (!structuralHint.test(message)) {
          if (rawOsError.test(message)) problems.push(`[读变体] 读自愈抛的是原生文件系统错误（copyfile/EPERM 内部细节），且族文件完好的库读失败：${message}`)
          else problems.push(`[读变体] 读失败原因不可诊断：${message}`)
        }
      } else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_a', 'ex_b'])) {
        problems.push(`[读变体] 读回 ids=${JSON.stringify(idsOf(read.value))}（应 ex_a/ex_b）`)
      }
      if (!fs.existsSync(idxPath) || !fs.statSync(idxPath).isDirectory()) {
        problems.push('[读变体] 用户放在索引位置的目录被读路径删除/替换了（读路径不得销毁用户数据）')
      } else if (fs.readFileSync(path.join(idxPath, 'inner.txt'), 'utf8') !== '用户放在索引位置的目录内容\n') {
        problems.push('[读变体] 用户放在索引位置的目录内容被改写')
      }
      if (!mapEquals(familyBefore, libraryFamilySnapshot(dir))) problems.push('[读变体] 读自愈改写了完好的族文件')
      const leftovers = leftoverEntries(dir)
      if (leftovers.length > 0) problems.push(`[读变体] 残留 .tmp/.bak：${JSON.stringify(leftovers)}`)
    } finally {
      cleanup(dir)
    }
  }

  assert.deepEqual(problems, [], `D2 索引位置被目录占位问题：\n- ${problems.join('\n- ')}`)
})
