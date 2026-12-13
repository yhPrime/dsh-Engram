/**
 * 0.27.0 R8 健壮性（分族存储 · 破坏新角度 · 零缺陷验证第 3 轮）
 *
 * 与 R1~R7 的分工：本文件**不重复**已盖过的断言（族文件截断/删除/非法行、_index count/hash/bytes
 * 核对、manifest 重复 file、跨分类错挂、非分类/隐藏目录、迁移强杀/只读注入、空分类档案柜、
 * 全局 keep、拆片改族、迁移 dry-run 等），只打 5 个「换角度」的破坏：
 *   A. 族文件权限只读（写 EPERM/EACCES）：
 *      A1 只读族文件与本次写同分类时，局部写不得「先改别的族文件、再在只读族上失败」——
 *         失败的写既不能丢行，也不能把库留在 readStore 永久拒绝的状态；
 *      A2 只读族文件在**未触及的另一个分类**：记录照常成功、只读文件字节不变（正向对照）。
 *   B. `_index` 声明的文件被替换成**同长度不同内容**：
 *      B1 同字节、同行数（改字段值）→ manifest 在/不在都必须按 hash 拒绝，且拒绝路径零写盘；
 *      B2 同字节、行数变化（2 行 → 3 行）→ 同样是「同长度不同内容」，hash 仍必须拒绝。
 *   C. `manifest.buckets` 为空但磁盘有族文件：读必须按磁盘重建（0 丢行）并收敛。
 *   D. `library/` 内文件与目录同名（分类目录位置被同名普通文件占位）：
 *      D1 manifest 丢失后读自愈不得删掉这个普通文件（读路径不销毁用户文件）；
 *      D2 manifest 在时读路径不删它（正向对照）。
 *   E. 迁移目标目录磁盘满（写 ENOSPC）：真迁移必须非 0 退出、旧库零损可读、不残留临时文件；
 *      腾出空间后重跑迁移 0 差异。
 *
 * 说明：A1/B2/D1 在 HEAD（R7 全修）上按**应有行为**断言，失败即缺陷证据；其余角度通过即视为
 * 该角度无新缺陷。所有临时库都在 os.tmpdir()，真实经验库不参与。
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { createTools } from '../engine.js'
import { readStore, writeStore } from '../store.js'
import {
  FAMILY_LAYOUT,
  LIBRARY_DIR,
  bucketTextOf,
  readManifestFile,
} from '../shard-store.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')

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

function walkFiles(dir, rel = '') {
  const out = []
  let names = []
  try { names = fs.readdirSync(path.join(dir, rel)) } catch { return out }
  for (const name of names) {
    const childRel = rel === '' ? name : `${rel}/${name}`
    const abs = path.join(dir, childRel)
    const stat = fs.lstatSync(abs)
    if (stat.isDirectory()) out.push(...walkFiles(dir, childRel))
    else out.push(childRel)
  }
  return out
}

function leftoverTemps(dir) {
  return walkFiles(dir).filter((rel) => rel.toLowerCase().endsWith('.tmp')).sort()
}

function manifestOf(dir) {
  return readManifestFile(dir)
}

function declaredTotal(manifest) {
  return manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
}

function familyBucket(manifest, family) {
  return manifest.buckets.find((bucket) => String(bucket.family) === family)
}

function manifestPathOf(dir) {
  return path.join(dir, 'manifest.json')
}

/** 分族库夹具：types + 原始行（不经过 normalize，族文件内容与行一一对应）。 */
function seedFamilyStore(types, experiences, prefix = 'engram-0270-r8-') {
  const dir = tempDir(prefix)
  writeStore(dir, { version: 1, types, experiences }, { layout: FAMILY_LAYOUT })
  return dir
}

function toolsOf(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
}

function recordOf(tools) {
  const tool = tools.find((item) => item.name === 'engram_record')
  if (tool === undefined) throw new Error('前置失败：找不到 engram_record')
  return (args, sessionId) => tool.execute(args, { agent: { id: sessionId } })
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 族文件权限只读（写 EPERM/EACCES）
// ─────────────────────────────────────────────────────────────────────────────

test('A1 [缺陷] 族文件只读（写 EPERM/EACCES）时局部写不得先改别的族再失败：失败写既不能丢行，也不能让整库永久不可读', { timeout: 120000 }, async () => {
  const problems = []

  // 场景 1：跨族移行。A族 两行，其中一行改族到 Z族；Z族 文件只读。
  // 写顺序按族名排序：A族（可写）先落盘，Z族（只读）后失败 —— 制造「一半新、一半旧」。
  {
    const dir = tempDir('engram-0270-r8-a1-move-')
    const readonly = []
    try {
      writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [] }, { layout: FAMILY_LAYOUT })
      const record = recordOf(toolsOf(dir))
      await record({ intent: '搬走意图', action: '搬走做法', family: 'A族', typeName: '开发', context: ['DSH插件'] }, 'r8-a1')
      await record({ intent: '留下意图', action: '留下做法', family: 'A族', typeName: '开发', context: ['DSH插件'] }, 'r8-a2')
      await record({ intent: 'Z 意图', action: 'Z 做法', family: 'Z族', typeName: '开发', context: ['DSH插件'] }, 'r8-a3')

      const before = readStore(dir)
      const beforeIds = idsOf(before)
      const manifestBefore = manifestOf(dir)
      const aBucket = familyBucket(manifestBefore, 'A族')
      const zBucket = familyBucket(manifestBefore, 'Z族')
      if (aBucket === undefined || zBucket === undefined) throw new Error('前置失败：缺 A族 / Z族 桶')
      const aPath = path.join(dir, aBucket.file)
      const zPath = path.join(dir, zBucket.file)
      const linesBefore = { a: linesOf(aPath).length, z: linesOf(zPath).length }
      fs.chmodSync(zPath, 0o444)
      readonly.push(zPath)

      // 同一 intent+action、显式 family=Z族 → 重记会把 A族 那一行迁到 Z族（R4 口径：允许重新归档）。
      const write = attempt(() => record({ intent: '搬走意图', action: '搬走做法', family: 'Z族', typeName: '开发', context: ['DSH插件'] }, 'r8-a1-move'))
      if (write.error === null) problems.push('[移行] 前置失效：只读族文件没有阻止写入（本机 fs.chmod 未生效）')

      const linesAfter = {
        a: fs.existsSync(aPath) ? linesOf(aPath).length : 0,
        z: fs.existsSync(zPath) ? linesOf(zPath).length : 0,
      }
      const diskSummary = `盘上 A族 ${linesBefore.a}→${linesAfter.a} 行、Z族 ${linesBefore.z}→${linesAfter.z} 行，manifest 仍声明 ${declaredTotal(manifestBefore)} 行`

      const readAfter = attempt(() => readStore(dir))
      if (readAfter.error !== null) {
        problems.push(`[移行] 写失败后 readStore 直接抛错，经验库整体不可读：${readAfter.error.message}（${diskSummary}）`)
      } else {
        const afterIds = idsOf(readAfter.value)
        const missing = beforeIds.filter((id) => !afterIds.includes(id))
        if (missing.length > 0) problems.push(`[移行] 写失败后丢行 ${JSON.stringify(missing)}（读回 ${JSON.stringify(afterIds)}；${diskSummary}）`)
        if (afterIds.length !== beforeIds.length) problems.push(`[移行] 写失败后读回 ${afterIds.length} 行（应 ${beforeIds.length}；${diskSummary}）`)
      }

      fs.chmodSync(zPath, 0o666)
      const recovered = attempt(() => readStore(dir))
      if (recovered.error !== null) {
        problems.push(`[移行] 恢复写权限后 readStore 仍失败（无回滚/自愈路径，只能人工修盘）：${recovered.error.message}`)
      } else {
        const recoveredIds = idsOf(recovered.value)
        const lost = beforeIds.filter((id) => !recoveredIds.includes(id))
        if (lost.length > 0) problems.push(`[移行] 恢复写权限后仍丢行 ${JSON.stringify(lost)}（${diskSummary}）`)
      }

      const temps = leftoverTemps(dir)
      if (temps.length > 0) problems.push(`[移行] 失败写残留临时文件：${JSON.stringify(temps)}`)
    } finally {
      for (const file of readonly) { try { fs.chmodSync(file, 0o666) } catch { /* 已删 */ } }
      cleanup(dir)
    }
  }

  // 场景 2：不搬族也会中招。同一分类里 A族 有 2 条 pending，第 3 条 pending（写到 Z族）会触发
  // pending 自动降级 —— 被降级的是**别的族**（A族）的行。Z族 只读 → A族 已改写、Z族 失败。
  {
    const dir = tempDir('engram-0270-r8-a1-cap-')
    const readonly = []
    try {
      writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: [] }, { layout: FAMILY_LAYOUT })
      const record = recordOf(toolsOf(dir))
      // 同一个 session 才触发「每会话最多 2 条 pending」的上限。
      await record({ intent: '旧待定', action: '旧待定做法', family: 'A族', typeName: '开发', context: ['DSH插件'] }, 'r8-cap')
      await record({ intent: 'Z 待定', action: 'Z 待定做法', family: 'Z族', typeName: '开发', context: ['DSH插件'] }, 'r8-cap')
      const before = readStore(dir)
      const beforeIds = idsOf(before)
      const manifestBefore = manifestOf(dir)
      const aBucket = familyBucket(manifestBefore, 'A族')
      const zBucket = familyBucket(manifestBefore, 'Z族')
      if (aBucket === undefined || zBucket === undefined) throw new Error('前置失败：缺 A族 / Z族 桶')
      const aPath = path.join(dir, aBucket.file)
      const zPath = path.join(dir, zBucket.file)
      const aBefore = linesOf(aPath).length
      fs.chmodSync(zPath, 0o444)
      readonly.push(zPath)

      const write = attempt(() => record({ intent: '新待定', action: '新待定做法', family: 'Z族', typeName: '开发', context: ['DSH插件'] }, 'r8-cap'))
      if (write.error === null) problems.push('[连带] 前置失效：只读族文件没有阻止写入（本机 fs.chmod 未生效）')

      const aAfter = fs.existsSync(aPath) ? linesOf(aPath).length : 0
      const readAfter = attempt(() => readStore(dir))
      if (readAfter.error !== null) {
        problems.push(`[连带] 第 3 条 pending 触发跨族自动降级后，Z族 写失败把整库留在不可读状态：${readAfter.error.message}（A族 ${aBefore}→${aAfter} 行）`)
      } else {
        const afterIds = idsOf(readAfter.value)
        const missing = beforeIds.filter((id) => !afterIds.includes(id))
        if (missing.length > 0) problems.push(`[连带] 写失败后丢行 ${JSON.stringify(missing)}（读回 ${JSON.stringify(afterIds)}）`)
      }

      fs.chmodSync(zPath, 0o666)
      const recovered = attempt(() => readStore(dir))
      if (recovered.error !== null) problems.push(`[连带] 恢复写权限后 readStore 仍失败：${recovered.error.message}`)
      const temps = leftoverTemps(dir)
      if (temps.length > 0) problems.push(`[连带] 失败写残留临时文件：${JSON.stringify(temps)}`)
    } finally {
      for (const file of readonly) { try { fs.chmodSync(file, 0o666) } catch { /* 已删 */ } }
      cleanup(dir)
    }
  }

  assert.deepEqual(problems, [], `A1 只读族文件 + 局部写问题：\n- ${problems.join('\n- ')}`)
})

test('A2 只读族文件在未触及的另一个分类：记录照常成功、只读文件字节不变、读回完整（正向对照）', () => {
  const dir = tempDir('engram-0270-r8-a2-')
  const problems = []
  const readonly = []
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
      experiences: [
        { id: 'ex_dev', typeId: 'ty_dev', family: 'A族', intent: '开发意图', action: '开发做法', context: ['DSH插件'] },
        { id: 'ex_office', typeId: 'ty_office', family: '编写', intent: '办公意图', action: '办公做法', context: ['课件'] },
      ],
    }, { layout: FAMILY_LAYOUT })
    const manifest = manifestOf(dir)
    const officeBucket = manifest.buckets.find((bucket) => String(bucket.typeId) === 'ty_office')
    if (officeBucket === undefined) throw new Error('前置失败：找不到 ty_office 桶')
    const officePath = path.join(dir, officeBucket.file)
    const officeBytes = fs.readFileSync(officePath)
    fs.chmodSync(officePath, 0o444)
    readonly.push(officePath)

    const record = recordOf(toolsOf(dir))
    const write = attempt(() => record({ intent: '新开发意图', action: '新开发做法', family: 'B族', typeName: '开发', context: ['DSH插件'] }, 'r8-a2'))
    if (write.error !== null) problems.push(`只读文件在未触及分类时写却失败了：${write.error.message}`)

    if (!officeBytes.equals(fs.readFileSync(officePath))) problems.push('未触及分类的只读族文件被改写了')
    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`写后 readStore 抛错：${read.error.message}`)
    else if (read.value.experiences.length !== 3) problems.push(`写后应读回 3 行，实际 ${read.value.experiences.length}`)
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`残留临时文件：${JSON.stringify(temps)}`)
  } finally {
    for (const file of readonly) { try { fs.chmodSync(file, 0o666) } catch { /* 已删 */ } }
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `A2 未触及分类只读文件问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// B. _index 声明的文件被替换成同长度不同内容
// ─────────────────────────────────────────────────────────────────────────────

test('B1 同字节、同行数的内容替换：manifest 在/不在都必须按 hash 拒绝，拒绝路径零写盘', () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [
      { id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] },
      { id: 'ex_2', typeId: 'ty_dev', family: 'A族', intent: '意图二', action: '做法二', context: ['DSH插件'] },
    ],
    'engram-0270-r8-b1-',
  )
  const problems = []
  try {
    const manifest = manifestOf(dir)
    const file = path.join(dir, manifest.buckets[0].file)
    const indexFile = path.join(dir, LIBRARY_DIR, 'ty_dev', '_index.json')
    const original = fs.readFileSync(file, 'utf8')
    const tampered = original.replace('"id":"ex_1"', '"id":"ex_X"')
    if (tampered === original) problems.push('前置失败：替换后内容没有变化')
    if (Buffer.byteLength(tampered) !== Buffer.byteLength(original)) problems.push('前置失败：替换后字节数变了（应保持同长度）')
    if (tampered.split('\n').filter((line) => line.trim() !== '').length !== original.split('\n').filter((line) => line.trim() !== '').length) {
      problems.push('前置失败：替换后行数变了（应保持同行数）')
    }
    fs.writeFileSync(file, tampered, 'utf8')
    const manifestBytes = fs.readFileSync(manifestPathOf(dir))
    const indexBytes = fs.readFileSync(indexFile)

    const withManifest = attempt(() => readStore(dir))
    if (withManifest.error === null) {
      problems.push(`manifest 在时，同长度同行的替换被当事实接受：ids=${JSON.stringify(idsOf(withManifest.value))}（应拒绝）`)
    } else if (!/hash|不一致|篡改/u.test(String(withManifest.error.message || ''))) {
      problems.push(`manifest 在时拒绝原因不像指纹不符：${withManifest.error.message}`)
    }
    if (!manifestBytes.equals(fs.readFileSync(manifestPathOf(dir)))) problems.push('拒绝路径改写了 manifest')
    if (!indexBytes.equals(fs.readFileSync(indexFile))) problems.push('拒绝路径改写了 _index.json')
    if (fs.readFileSync(file, 'utf8') !== tampered) problems.push('拒绝路径改写了被篡改的族文件')

    fs.rmSync(manifestPathOf(dir))
    const indexBytes2 = fs.readFileSync(indexFile)
    const noManifest = attempt(() => readStore(dir))
    if (noManifest.error === null) {
      problems.push(`manifest 丢失后，同长度同行的替换被当事实接受：ids=${JSON.stringify(idsOf(noManifest.value))}（应拒绝）`)
    } else if (!/hash|不一致|篡改/u.test(String(noManifest.error.message || ''))) {
      problems.push(`manifest 丢失后拒绝原因不像指纹不符：${noManifest.error.message}`)
    }
    if (fs.existsSync(manifestPathOf(dir))) problems.push('拒绝重建时仍写出了新 manifest')
    if (!indexBytes2.equals(fs.readFileSync(indexFile))) problems.push('拒绝重建时改写了 _index.json')
    if (fs.readFileSync(file, 'utf8') !== tampered) problems.push('拒绝重建时改写了族文件')
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `B1 同长度同行数替换问题：\n- ${problems.join('\n- ')}`)
})

test('B2 [缺陷] 同字节、行数变化的替换（2 行 → 3 行）同样必须按 hash 拒绝：不得当事实读入并写回 manifest/_index', () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [
      { id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] },
      { id: 'ex_2', typeId: 'ty_dev', family: 'A族', intent: '意图二', action: '做法二', context: ['DSH插件'] },
    ],
    'engram-0270-r8-b2-',
  )
  const problems = []
  try {
    const manifest = manifestOf(dir)
    const file = path.join(dir, manifest.buckets[0].file)
    const indexFile = path.join(dir, LIBRARY_DIR, 'ty_dev', '_index.json')
    const original = fs.readFileSync(file, 'utf8')
    const originalBytes = Buffer.byteLength(original)
    const declaredRows = original.split('\n').filter((line) => line.trim() !== '').length

    // 同字节、3 行的替换内容：3 行都是合法 JSON 对象，总字节数与原文件完全一致。
    const rows = [
      { id: 'x1', typeId: 'ty_dev', pad: '' },
      { id: 'x2', typeId: 'ty_dev' },
      { id: 'x3', typeId: 'ty_dev' },
    ]
    const base = bucketTextOf(rows)
    const diff = originalBytes - Buffer.byteLength(base)
    if (diff < 0) throw new Error(`前置失败：原族文件 ${originalBytes}B 太小，构造不出同字节 3 行替换`)
    rows[0].pad = 'p'.repeat(diff)
    const tampered = bucketTextOf(rows)
    if (Buffer.byteLength(tampered) !== originalBytes) problems.push('前置失败：构造出的替换内容字节数不一致')
    if (tampered.split('\n').filter((line) => line.trim() !== '').length !== 3) problems.push('前置失败：构造出的替换内容不是 3 行')
    fs.writeFileSync(file, tampered, 'utf8')
    const manifestBefore = fs.readFileSync(manifestPathOf(dir))

    const withManifest = attempt(() => readStore(dir))
    if (withManifest.error === null) {
      const accepted = idsOf(withManifest.value)
      const manifestAfter = manifestOf(dir)
      problems.push(
        `manifest 在时，同字节 3 行替换被当事实读入：ids=${JSON.stringify(accepted)}（原 ${declaredRows} 行），`
        + `manifest 被改写为 ${declaredTotal(manifestAfter)} 行；hash 核对只在 actual===declared 时执行，行数增长即绕过`,
      )
    } else if (!/hash|不一致|篡改/u.test(String(withManifest.error.message || ''))) {
      problems.push(`manifest 在时的拒绝原因不像指纹不符：${withManifest.error.message}`)
    }
    if (withManifest.error === null && manifestBefore.equals(fs.readFileSync(manifestPathOf(dir)))) {
      problems.push('接受替换后 manifest 竟然没变（与「被当事实」矛盾，需人工复核）')
    }

    if (fs.existsSync(manifestPathOf(dir))) fs.rmSync(manifestPathOf(dir))
    const noManifest = attempt(() => readStore(dir))
    if (noManifest.error === null) {
      problems.push(`manifest 丢失后，同字节 3 行替换被当事实读入并重建：ids=${JSON.stringify(idsOf(noManifest.value))}（应拒绝）`)
    } else if (!/hash|不一致|篡改/u.test(String(noManifest.error.message || ''))) {
      problems.push(`manifest 丢失后的拒绝原因不像指纹不符：${noManifest.error.message}`)
    }
    if (fs.existsSync(manifestPathOf(dir))) problems.push('拒绝重建时仍写出了新 manifest')
    const indexAfter = attempt(() => readJson(indexFile))
    if (indexAfter.error === null) {
      const total = (indexAfter.value.families || []).reduce((sum, item) => sum + (Number(item.count) || 0), 0)
      if (total === 3) problems.push('拒绝重建时 _index 仍被改写成了 3 行')
    }
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `B2 同字节换行数替换问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// C. manifest.buckets 为空但磁盘有族文件
// ─────────────────────────────────────────────────────────────────────────────

test('C1 manifest.buckets 为空但磁盘有族文件：读必须按磁盘重建（0 丢行）、索引与磁盘一致、第二次读不再写盘', async () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [
      { id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] },
      { id: 'ex_2', typeId: 'ty_dev', family: 'A族', intent: '意图二', action: '做法二', context: ['DSH插件'] },
      { id: 'ex_3', typeId: 'ty_dev', family: 'B族', intent: '意图三', action: '做法三', context: ['DSH插件'] },
    ],
    'engram-0270-r8-c1-',
  )
  const problems = []
  try {
    const manifest = readJson(manifestPathOf(dir))
    manifest.buckets = []
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`buckets 为空时 readStore 抛错：${read.error.message}`)
    else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_1', 'ex_2', 'ex_3'])) {
      problems.push(`buckets 为空时读回 ids=${JSON.stringify(idsOf(read.value))}`)
    }

    const after = attempt(() => manifestOf(dir))
    if (after.error !== null) problems.push(`重建后 manifest 不可解析：${after.error.message}`)
    else {
      if (after.value.layout !== FAMILY_LAYOUT) problems.push(`重建后 layout=${String(after.value.layout)}`)
      if (after.value.buckets.length !== 2) problems.push(`重建后应登记 2 个族文件，实际 ${after.value.buckets.length}`)
      if (declaredTotal(after.value) !== 3) problems.push(`重建后 manifest 声明 ${declaredTotal(after.value)} 行（应 3）`)
      for (const bucket of after.value.buckets) {
        const abs = path.join(dir, bucket.file)
        if (!fs.existsSync(abs)) problems.push(`重建后登记不存在的族文件 ${bucket.file}`)
        else if (linesOf(abs).length !== Number(bucket.count)) problems.push(`${bucket.file} 声明 count=${bucket.count} 与实际行数不符`)
      }
    }
    const index = attempt(() => readJson(path.join(dir, LIBRARY_DIR, 'ty_dev', '_index.json')))
    if (index.error !== null) problems.push(`重建后 _index 不可读：${index.error.message}`)
    else if (Number(index.value.total) !== 3) problems.push(`重建后 _index.total=${String(index.value.total)}（应 3）`)

    const manifestText = fs.readFileSync(manifestPathOf(dir), 'utf8')
    await new Promise((resolve) => setTimeout(resolve, 60))
    const readAgain = attempt(() => readStore(dir))
    if (readAgain.error !== null) problems.push(`第二次读抛错：${readAgain.error.message}`)
    if (fs.readFileSync(manifestPathOf(dir), 'utf8') !== manifestText) problems.push('第二次读又改写了 manifest（自愈未收敛）')
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`重建后残留临时文件：${JSON.stringify(temps)}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `C1 buckets 为空问题：\n- ${problems.join('\n- ')}`)
})

test('C2 manifest.buckets 为空且 _index 也缺失：仍按磁盘扫描重建（0 丢行），并补齐索引', () => {
  const dir = seedFamilyStore(
    [{ id: 'ty_dev', name: '开发' }],
    [
      { id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] },
      { id: 'ex_2', typeId: 'ty_dev', family: 'B族', intent: '意图二', action: '做法二', context: ['DSH插件'] },
    ],
    'engram-0270-r8-c2-',
  )
  const problems = []
  try {
    const manifest = readJson(manifestPathOf(dir))
    manifest.buckets = []
    fs.writeFileSync(manifestPathOf(dir), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    fs.rmSync(path.join(dir, LIBRARY_DIR, 'ty_dev', '_index.json'))

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`buckets 为空且无 _index 时 readStore 抛错：${read.error.message}`)
    else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_1', 'ex_2'])) {
      problems.push(`读回 ids=${JSON.stringify(idsOf(read.value))}`)
    }
    const after = attempt(() => manifestOf(dir))
    if (after.error !== null) problems.push(`重建后 manifest 不可解析：${after.error.message}`)
    else if (declaredTotal(after.value) !== 2) problems.push(`重建后 manifest 声明 ${declaredTotal(after.value)} 行（应 2）`)
    const indexFile = path.join(dir, LIBRARY_DIR, 'ty_dev', '_index.json')
    if (!fs.existsSync(indexFile)) problems.push('重建后没有补齐 _index.json')
    else {
      const index = readJson(indexFile)
      const total = (index.families || []).reduce((sum, item) => sum + (Number(item.count) || 0), 0)
      if (Number(index.total) !== 2 || total !== 2) problems.push(`补齐的 _index total=${String(index.total)} / families 合计 ${total}（应 2）`)
    }
    const readAgain = attempt(() => readStore(dir))
    if (readAgain.error !== null) problems.push(`第二次读抛错：${readAgain.error.message}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `C2 buckets 为空且无索引问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// D. library 内文件与目录同名（分类目录位被普通文件占位）
// ─────────────────────────────────────────────────────────────────────────────

test('D1 [缺陷] 分类目录位被同名普通文件占位 + manifest 丢失：读自愈不得删除这个用户文件', () => {
  const problems = []
  const dir = tempDir('engram-0270-r8-d1-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
      experiences: [{ id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] }],
    }, { layout: FAMILY_LAYOUT })
    const officeDir = path.join(dir, LIBRARY_DIR, 'ty_office')
    if (!fs.existsSync(officeDir) || !fs.statSync(officeDir).isDirectory()) throw new Error('前置失败：空分类目录不存在')

    // 分类目录位置放一个同名普通文件（用户自己的文件；不是分类目录）。
    const userText = '用户在分类目录位置放的普通文件（不是目录）\n'
    fs.rmSync(officeDir, { recursive: true, force: true })
    fs.writeFileSync(officeDir, userText, 'utf8')
    // manifest 是可重建缓存：丢失后读必须按磁盘自愈（正常场景，不是人为破坏）。
    fs.rmSync(manifestPathOf(dir))

    const read = attempt(() => readStore(dir))
    if (read.error !== null) {
      problems.push(`manifest 丢失 + 分类目录位是普通文件时，读自愈整库失败：${read.error.message}`)
    } else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_1'])) {
      problems.push(`读回 ids=${JSON.stringify(idsOf(read.value))}（应仍是 [ex_1]）`)
    }
    if (!fs.existsSync(officeDir)) {
      problems.push(`读自愈把 ${LIBRARY_DIR}/ty_office 这个同名普通文件删掉了：读路径不得销毁用户文件（R7-D1 口径：foreign 目录不读不删）`)
    } else {
      const stat = fs.lstatSync(officeDir)
      if (!stat.isFile()) problems.push('同名普通文件被替换成了目录/其他类型')
      else if (fs.readFileSync(officeDir, 'utf8') !== userText) problems.push('同名普通文件内容被改写')
    }
    const again = attempt(() => readStore(dir))
    if (again.error !== null) problems.push(`第二次读抛错：${again.error.message}`)
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`读自愈残留临时文件：${JSON.stringify(temps)}`)
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `D1 同名普通文件占分类目录位问题：\n- ${problems.join('\n- ')}`)
})

test('D2 分类目录位被同名普通文件占位但 manifest 还在：读路径不删它（正向对照）', () => {
  const problems = []
  const dir = tempDir('engram-0270-r8-d2-')
  try {
    writeStore(dir, {
      version: 1,
      types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
      experiences: [{ id: 'ex_1', typeId: 'ty_dev', family: 'A族', intent: '意图一', action: '做法一', context: ['DSH插件'] }],
    }, { layout: FAMILY_LAYOUT })
    const officeDir = path.join(dir, LIBRARY_DIR, 'ty_office')
    const userText = '用户文件\n'
    fs.rmSync(officeDir, { recursive: true, force: true })
    fs.writeFileSync(officeDir, userText, 'utf8')

    const read = attempt(() => readStore(dir))
    if (read.error !== null) problems.push(`读抛错：${read.error.message}`)
    else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_1'])) problems.push(`读回 ids=${JSON.stringify(idsOf(read.value))}`)
    if (!fs.existsSync(officeDir) || !fs.lstatSync(officeDir).isFile()) problems.push('manifest 在时读路径删了/替换了同名普通文件')
    else if (fs.readFileSync(officeDir, 'utf8') !== userText) problems.push('manifest 在时读路径改写了同名普通文件')
  } finally {
    cleanup(dir)
  }
  assert.deepEqual(problems, [], `D2 同名普通文件（manifest 在）问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// E. 迁移目标目录磁盘满（写 ENOSPC）
// ─────────────────────────────────────────────────────────────────────────────

function legacySeed() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }],
    experiences: [
      { id: 'ex_push', typeId: 'ty_dev', family: '推送', intent: '推送发布', action: 'git push', context: ['DSH插件', '推送'] },
      { id: 'ex_verify', typeId: 'ty_dev', family: '校验', intent: '跑测试', action: 'npm test', context: ['DSH插件', '校验'] },
      { id: 'ex_unfiled', typeId: 'ty_dev', intent: '无族经验', action: '写文档', context: ['DSH插件'] },
      { id: 'ex_office', typeId: 'ty_office', family: '编写', intent: '改课件', action: '改 a.pptx', context: ['课件', '编写'] },
    ],
  }
}

function bucketSnapshot(dir) {
  const bucketsDir = path.join(dir, 'buckets')
  const out = {}
  let names = []
  try { names = fs.readdirSync(bucketsDir).filter((name) => name.endsWith('.jsonl')).sort() } catch { return out }
  for (const name of names) out[name] = sha1(fs.readFileSync(path.join(bucketsDir, name)))
  return out
}

test('E1 迁移写入 ENOSPC（族文件写到一半 / manifest 写失败）：非 0 退出、旧库零损可读、无 .tmp 残留，腾出空间后重跑 0 差异', { timeout: 180000 }, () => {
  const base = tempDir('engram-0270-r8-e1-base-')
  const childDir = tempDir('engram-0270-r8-e1-child-')
  const problems = []
  try {
    writeStore(base, legacySeed())
    const baseManifest = readJson(manifestPathOf(base))
    assert.notEqual(baseManifest.layout, FAMILY_LAYOUT, '前置：迁移前必须是旧布局')
    assert.equal(declaredTotal(baseManifest), 4, '前置：旧布局应声明 4 行')
    assert.equal(JSON.stringify(idsOf(readStore(base))), JSON.stringify(['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify']), '前置：旧布局应读回 4 条')
    const baseBuckets = bucketSnapshot(base)

    const child = path.join(childDir, 'enospc.mjs')
    fs.writeFileSync(child, `
import fs from 'node:fs'
import path from 'node:path'

const mode = String(process.env.MODE || '')
const dataDir = path.resolve(String(process.env.DATA_DIR || ''))
const libraryRoot = path.join(dataDir, 'library')
const manifestPrefix = path.join(dataDir, 'manifest.json') + '.'
const realWrite = fs.writeFileSync
let libraryTemps = 0

fs.writeFileSync = function (target, data, ...rest) {
  const file = path.resolve(String(target))
  const simulated = () => {
    const error = new Error('ENOSPC: no space left on device（模拟磁盘满）')
    error.code = 'ENOSPC'
    return error
  }
  if (mode === 'library' && file.startsWith(libraryRoot + path.sep) && file.endsWith('.tmp')) {
    libraryTemps += 1
    if (libraryTemps >= 2) throw simulated()
  }
  if (mode === 'manifest' && file.startsWith(manifestPrefix) && file.endsWith('.tmp')) throw simulated()
  return realWrite.call(fs, target, data, ...rest)
}

await import(${JSON.stringify(pathToFileURL(MIGRATE_TOOL).href)})
`, 'utf8')

    for (const mode of ['library', 'manifest']) {
      const dir = tempDir(`engram-0270-r8-e1-${mode}-`)
      try {
        fs.cpSync(base, dir, { recursive: true })
        const manifestBefore = fs.readFileSync(manifestPathOf(dir))
        const bucketsBefore = bucketSnapshot(dir)

        const run = spawnSync(process.execPath, [child, '--data-dir', dir], {
          env: { ...process.env, MODE: mode, DATA_DIR: dir },
          encoding: 'utf8',
          windowsHide: true,
          timeout: 60000,
        })
        if (run.status === 0) problems.push(`[${mode}] 磁盘满注入下迁移仍以 0 退出（不能假装成功）`)
        if (run.status === null) problems.push(`[${mode}] 迁移子进程超时/被信号终止（signal=${String(run.signal)}）`)
        const stderr = String(run.stderr || '')
        if (!/ENOSPC/u.test(stderr)) problems.push(`[${mode}] 失败输出看不出 ENOSPC：${stderr.slice(-300)}`)

        if (!manifestBefore.equals(fs.readFileSync(manifestPathOf(dir)))) problems.push(`[${mode}] 失败的迁移改写了旧 manifest（应保持旧布局回退能力）`)
        const manifestAfter = attempt(() => readJson(manifestPathOf(dir)))
        if (manifestAfter.error === null) {
          if (manifestAfter.value.layout === FAMILY_LAYOUT) problems.push(`[${mode}] 失败后 manifest 却已切到 family 布局`)
          if (declaredTotal(manifestAfter.value) !== 4) problems.push(`[${mode}] 失败后旧 manifest 声明 ${declaredTotal(manifestAfter.value)} 行（应 4）`)
        }
        if (JSON.stringify(bucketSnapshot(dir)) !== JSON.stringify(bucketsBefore)) problems.push(`[${mode}] 失败的迁移改动了旧 buckets（失去回退能力）`)

        const read = attempt(() => readStore(dir))
        if (read.error !== null) problems.push(`[${mode}] 失败迁移后 readStore 抛错：${read.error.message}`)
        else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify'])) {
          problems.push(`[${mode}] 失败迁移后读回 ids=${JSON.stringify(idsOf(read.value))}（应 4 条旧数据）`)
        }
        const temps = leftoverTemps(dir)
        if (temps.length > 0) problems.push(`[${mode}] 失败迁移残留临时文件：${JSON.stringify(temps)}`)

        // 腾出空间后重跑：必须成功、0 差异、旧桶仍保留。
        const rerun = spawnSync(process.execPath, [MIGRATE_TOOL, '--data-dir', dir], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 60000,
        })
        if (rerun.status !== 0) problems.push(`[${mode}] 重跑迁移退出码 ${String(rerun.status)}：${String(rerun.stderr || '').slice(-300)}`)
        if (!/一致性校验通过/u.test(String(rerun.stdout || ''))) problems.push(`[${mode}] 重跑没有通过一致性校验：${String(rerun.stdout || '').slice(-300)}`)
        const manifestFinal = attempt(() => manifestOf(dir))
        if (manifestFinal.error !== null) problems.push(`[${mode}] 重跑后 manifest 不可解析：${manifestFinal.error.message}`)
        else {
          if (manifestFinal.value.layout !== FAMILY_LAYOUT) problems.push(`[${mode}] 重跑后 layout=${String(manifestFinal.value.layout)}`)
          if (declaredTotal(manifestFinal.value) !== 4) problems.push(`[${mode}] 重跑后 manifest 声明 ${declaredTotal(manifestFinal.value)} 行（应 4）`)
        }
        if (JSON.stringify(bucketSnapshot(dir)) !== JSON.stringify(baseBuckets)) problems.push(`[${mode}] 重跑迁移后旧 buckets 被改动`)
        const readFinal = attempt(() => readStore(dir))
        if (readFinal.error !== null) problems.push(`[${mode}] 重跑后 readStore 抛错：${readFinal.error.message}`)
        else if (JSON.stringify(idsOf(readFinal.value)) !== JSON.stringify(['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify'])) {
          problems.push(`[${mode}] 重跑后读回 ids=${JSON.stringify(idsOf(readFinal.value))}`)
        }
        const tempsAfter = leftoverTemps(dir)
        if (tempsAfter.length > 0) problems.push(`[${mode}] 重跑后残留临时文件：${JSON.stringify(tempsAfter)}`)
      } finally {
        cleanup(dir)
      }
    }
  } finally {
    cleanup(base)
    cleanup(childDir)
  }
  assert.deepEqual(problems, [], `E1 迁移 ENOSPC 问题：\n- ${problems.join('\n- ')}`)
})
