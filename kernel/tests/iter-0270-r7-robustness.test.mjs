/**
 * 0.27.0 R7 健壮性（分族存储 · 破坏新角度）
 *
 * 与 R1~R6 的分工：本文件**不重复**那些轮已经盖过的断言（族文件截断/删除/非法行、_index count/hash/bytes
 * 核对、manifest 重复 file、两套布局共存、并发锁、空分类档案柜、迁移每个 rename 切点强杀后重跑等），
 * 只打 5 个「换角度」的破坏：
 *   A. 同一族写入 >2 MiB 拆片后改族：全量写「拆片 → 换族名重拆」，局部写「拆片 → 合并回单片」；
 *   B. `_index` 的 bytes 正确、hash 被清空（缺失 / "" / null）：不得误拒，重建要把 hash 补回；
 *   C. `manifest.buckets` 指向另一分类的合法族文件（跨分类错挂）：读不得丢行/重复；错挂后局部写
 *      不得删掉**未触及分类**在 manifest 里登记的族文件；
 *   D. `library/` 下混入非 typeId 目录（notes/.git）：其中的 .jsonl 不得被当族文件读进库；坏文件不得
 *      让整库不可读；读自愈必须收敛（不得每次 readStore 都重写 manifest）；
 *   E. 迁移中途 SIGKILL（临时文件写到一半 / 族文件 rename 后 / manifest rename 后）后**立即读**，
 *      不重跑迁移：必须完整、快速、不发生读侧写盘，旧 buckets 保留可回退。
 *
 * 说明：角度 C/D 在 HEAD（R6 全修）上会暴露缺陷，用例按**应有行为**断言（失败即缺陷证据）；
 * 其余角度通过即视为该角度无新缺陷。所有临时库都在 os.tmpdir()，真实经验库不参与。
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
  readManifestFile,
  scanFamilyShards,
  writeTypeShards,
} from '../shard-store.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')

const REQUIRED_IDS = ['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify']

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function seedStore() {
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

function makeFamilyStore() {
  const dir = tempDir('engram-0270-r7-')
  writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
  return dir
}

/** 一个 >2 MiB 的单族：9 行 × ~245 KiB → 必拆 2 片（8 + 1）。 */
function makeSplitFamilyStore(prefix = 'engram-0270-r7-split-') {
  const dir = tempDir(prefix)
  const note = 'x'.repeat(245 * 1024)
  const experiences = []
  for (let index = 0; index < 9; index += 1) {
    experiences.push({
      id: `ex_big_${index}`,
      typeId: 'ty_dev',
      family: '推送',
      intent: `大族 ${index}`,
      action: 'act',
      context: ['DSH插件', '推送'],
      note,
    })
  }
  writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], experiences }, { layout: FAMILY_LAYOUT })
  return dir
}

function idsOf(store) {
  return (store.experiences || []).map((row) => String(row.id)).sort()
}

function attempt(fn) {
  try {
    return { value: fn(), error: null }
  } catch (error) {
    return { value: null, error }
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function manifestOf(dir) {
  return readManifestFile(dir)
}

function indexOf(dir, typeId) {
  return readJson(path.join(dir, LIBRARY_DIR, typeId, '_index.json'))
}

function safeTypeDirName(typeId) {
  const raw = String(typeId === undefined || typeId === null || typeId === '' ? 'ty_other' : typeId)
  const cleaned = raw.replace(/[\\/:*?"<>|.]/g, '_')
  return cleaned === '' ? 'ty_other' : cleaned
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

/** library/ 下所有 .jsonl（含非 typeId 目录里的）。 */
function libraryFamilyFiles(dir) {
  return walkFiles(dir, LIBRARY_DIR).filter((rel) => rel.toLowerCase().endsWith('.jsonl')).sort()
}

function leftoverTemps(dir) {
  return walkFiles(dir).filter((rel) => rel.toLowerCase().endsWith('.tmp')).sort()
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

/**
 * manifest 声明与磁盘的一致性（分族布局）：
 *  - 不得有重复 file；每个 file 必须在、且 typeId 与所在目录一致；
 *  - count / bytes / hash 必须与文件实际一致；
 *  - 声明集合与 library 下实际 .jsonl 集合必须双向一致（多出来的未声明文件同样是未收敛）。
 */
function manifestDiskProblems(dir, label) {
  const problems = []
  const manifest = manifestOf(dir)
  if (manifest.layout !== FAMILY_LAYOUT) {
    problems.push(`${label}：manifest.layout=${String(manifest.layout)}（应为 family）`)
    return problems
  }
  const declared = new Map()
  for (const bucket of manifest.buckets) {
    const rel = String(bucket.file || '').replace(/\\/g, '/')
    if (rel === '') { problems.push(`${label}：manifest 有 file 为空的桶`); continue }
    if (declared.has(rel)) problems.push(`${label}：manifest 重复登记同一文件 ${rel}`)
    declared.set(rel, bucket)
    const abs = path.join(dir, rel)
    if (!fs.existsSync(abs)) { problems.push(`${label}：manifest 登记的族文件不存在 ${rel}`); continue }
    if (!rel.startsWith(`${LIBRARY_DIR}/${safeTypeDirName(bucket.typeId)}/`)) {
      problems.push(`${label}：桶 typeId=${String(bucket.typeId)} 与文件目录不符 ${rel}`)
    }
    const text = fs.readFileSync(abs, 'utf8')
    const rows = linesOf(abs)
    if (rows.length !== Number(bucket.count)) problems.push(`${label}：${rel} 声明 count=${String(bucket.count)}，实际 ${rows.length} 行`)
    if (Buffer.byteLength(text, 'utf8') !== Number(bucket.bytes)) problems.push(`${label}：${rel} 声明 bytes=${String(bucket.bytes)}，实际 ${Buffer.byteLength(text, 'utf8')}`)
    if (typeof bucket.hash === 'string' && bucket.hash !== '' && createHash('sha1').update(text, 'utf8').digest('hex') !== bucket.hash) {
      problems.push(`${label}：${rel} 声明 hash=${String(bucket.hash).slice(0, 8)}… 与实际不符`)
    }
  }
  const actual = libraryFamilyFiles(dir)
  for (const rel of actual) if (!declared.has(rel)) problems.push(`${label}：磁盘上的族文件未被 manifest 声明 ${rel}`)
  const total = manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
  const readCount = attempt(() => readStore(dir))
  if (readCount.error === null && readCount.value.experiences.length !== total) {
    problems.push(`${label}：manifest 声明 ${total} 行，readStore 实际读到 ${readCount.value.experiences.length} 行`)
  }
  return problems
}

/** 每个分类 `_index.json` 与磁盘一致：file/count/bytes/hash/total/unfiled。 */
function indexDiskProblems(dir, label) {
  const problems = []
  let typeDirs = []
  try { typeDirs = fs.readdirSync(path.join(dir, LIBRARY_DIR)) } catch { typeDirs = [] }
  for (const typeId of typeDirs) {
    const typeDir = path.join(dir, LIBRARY_DIR, typeId)
    let names = []
    try { names = fs.readdirSync(typeDir) } catch { continue }
    if (!names.includes('_index.json')) {
      if (names.some((name) => name.toLowerCase().endsWith('.jsonl'))) problems.push(`${label}：library/${typeId} 有族文件却没有 _index.json`)
      continue
    }
    const index = readJson(path.join(typeDir, '_index.json'))
    const declared = new Map()
    for (const item of Array.isArray(index.families) ? index.families : []) {
      const rel = String(item.file || '').replace(/\\/g, '/')
      if (rel === '') continue
      if (declared.has(rel)) problems.push(`${label}：library/${typeId}/_index.json 重复登记 ${rel}`)
      declared.set(rel, item)
      const abs = path.join(dir, rel)
      if (!fs.existsSync(abs)) { problems.push(`${label}：_index 登记的族文件不存在 ${rel}`); continue }
      const text = fs.readFileSync(abs, 'utf8')
      if (linesOf(abs).length !== Number(item.count)) problems.push(`${label}：${rel} _index.count=${String(item.count)} 与实际行数不符`)
      if (Buffer.byteLength(text, 'utf8') !== Number(item.bytes)) problems.push(`${label}：${rel} _index.bytes 与实际不符`)
      if (typeof item.hash !== 'string' || item.hash === '') problems.push(`${label}：${rel} 重建后 _index.hash 仍为空`)
    }
    const declaredTotal = [...declared.values()].reduce((sum, item) => sum + (Number(item.count) || 0), 0)
    if (Number(index.total) !== declaredTotal) problems.push(`${label}：_index.total=${String(index.total)} 与 families 计数 ${declaredTotal} 不符`)
    for (const name of names.filter((item) => item.toLowerCase().endsWith('.jsonl'))) {
      const rel = `${LIBRARY_DIR}/${typeId}/${name}`
      if (!declared.has(rel)) problems.push(`${label}：library/${typeId} 下 ${name} 未被 _index 登记`)
    }
  }
  return problems
}

function declaredTotal(manifest) {
  return manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function manifestState(dir) {
  const file = path.join(dir, 'manifest.json')
  const stat = fs.statSync(file)
  return { text: fs.readFileSync(file, 'utf8'), mtimeMs: stat.mtimeMs }
}

/** 目录树快照（文件内容 + mtime；目录只记存在）：用来断言「读路径一个字节都没写」。 */
function snapshotTree(dir) {
  const out = {}
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
      const childRel = rel === '' ? name : `${rel}/${name}`
      const abs = path.join(dir, childRel)
      const stat = fs.lstatSync(abs)
      if (stat.isDirectory()) {
        out[`${childRel}/`] = 'dir'
        walk(childRel)
      } else {
        out[childRel] = `${stat.size}:${stat.mtimeMs}:${createHash('sha1').update(fs.readFileSync(abs)).digest('hex')}`
      }
    }
  }
  walk('')
  return out
}

function bucketSnapshot(dir) {
  const out = {}
  for (const rel of walkFiles(dir, 'buckets')) {
    const abs = path.join(dir, rel)
    out[rel] = createHash('sha1').update(fs.readFileSync(abs)).digest('hex')
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────
// A. >2 MiB 拆片后改族
// ─────────────────────────────────────────────────────────────────────────────

test('A1 族文件 >2 MiB 拆成 2 片后改族（全量写）：旧片清零、新族重拆、9 行 0 丢且索引/manifest 与磁盘一致', async () => {
  const dir = makeSplitFamilyStore('engram-0270-r7-a1-')
  try {
    const problems = []
    const before = libraryFamilyFiles(dir)
    if (before.length !== 2) problems.push(`前置失效：9×245KiB 应拆成 2 片，实际 ${JSON.stringify(before)}`)
    const splitManifest = manifestOf(dir)
    if (declaredTotal(splitManifest) !== 9) problems.push(`前置失效：拆片后 manifest 声明 ${declaredTotal(splitManifest)} 行（应 9）`)

    const store = readStore(dir)
    if (store.experiences.length !== 9) problems.push(`前置失效：拆片后应读回 9 行，实际 ${store.experiences.length}`)

    // 改族：整族 推送 → 提交（行数与字节不变，仍会拆 2 片，但旧片必须整组消失）。
    writeStore(dir, { ...store, experiences: store.experiences.map((row) => ({ ...row, family: '提交' })) })

    const after = libraryFamilyFiles(dir)
    if (after.some((rel) => rel.includes('推送~'))) problems.push(`旧族（推送）分片未清理：${JSON.stringify(after)}`)
    if (after.length !== 2) problems.push(`改名后应重新拆成 2 片（提交），实际 ${JSON.stringify(after)}`)

    const reread = readStore(dir)
    const expectedBigIds = Array.from({ length: 9 }, (_, index) => `ex_big_${index}`).sort()
    if (JSON.stringify(idsOf(reread)) !== JSON.stringify(expectedBigIds)) {
      problems.push(`改族后读回 ids=${JSON.stringify(idsOf(reread))}（应 9 条大族经验）`)
    }
    if (reread.experiences.some((row) => row.family !== '提交')) problems.push('改族后仍读到旧族名 推送')
    const counts = manifestOf(dir).buckets.map((bucket) => Number(bucket.count)).sort((left, right) => left - right)
    if (JSON.stringify(counts) !== JSON.stringify([1, 8])) problems.push(`改族后分片计数=${JSON.stringify(counts)}（应 [1,8]）`)

    problems.push(...manifestDiskProblems(dir, 'A1 改族后'))
    problems.push(...indexDiskProblems(dir, 'A1 改族后'))

    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`改族后残留临时文件：${JSON.stringify(temps)}`)

    // 收敛：第二次读不得再改写 manifest。
    const beforeRead = manifestState(dir)
    await sleep(60)
    readStore(dir)
    const afterRead = manifestState(dir)
    if (beforeRead.mtimeMs !== afterRead.mtimeMs || beforeRead.text !== afterRead.text) problems.push('改族后第二次 readStore 又改写了 manifest（未收敛）')

    assert.deepEqual(problems, [], `A1 拆片→改族问题：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})

test('A2 族文件拆成 2 片后局部写只移出 1 行：旧 .1 分片删除、该族合并回单片、9 行 0 丢', async () => {
  const dir = makeSplitFamilyStore('engram-0270-r7-a2-')
  try {
    const problems = []
    const before = libraryFamilyFiles(dir)
    if (before.filter((rel) => rel.includes('推送~')).length !== 2) problems.push(`前置失效：推送 族应拆 2 片，实际 ${JSON.stringify(before)}`)

    const store = readStore(dir)
    // 只把 ex_big_0 改到 校验：推送 剩 8 行 ≈ 1.96 MiB < 2 MiB → 必须从 2 片合并回 1 片。
    const rows = store.experiences.map((row) => (row.id === 'ex_big_0' ? { ...row, family: '校验' } : { ...row }))
    writeTypeShards(dir, manifestOf(dir), {
      touchedTypeIds: ['ty_dev'],
      rowsByType: { ty_dev: rows },
      types: store.types,
    })

    const after = libraryFamilyFiles(dir)
    const pushFiles = after.filter((rel) => rel.includes('推送~'))
    if (pushFiles.length !== 1) problems.push(`推送 族局部写后应合并为 1 片，实际 ${JSON.stringify(pushFiles)}`)
    if (pushFiles.some((rel) => /\.[1-9][0-9]*\.jsonl$/.test(rel))) problems.push(`合并后仍残留旧分片 ${JSON.stringify(pushFiles)}`)
    if (after.filter((rel) => rel.includes('校验~')).length !== 1) problems.push(`校验 族应落 1 片，实际 ${JSON.stringify(after)}`)

    const index = indexOf(dir, 'ty_dev')
    const byFamily = Object.fromEntries((index.families || []).map((item) => [item.family, Number(item.count)]))
    if (byFamily['推送'] !== 8 || byFamily['校验'] !== 1) problems.push(`_index 族计数=${JSON.stringify(byFamily)}（应 推送=8 / 校验=1）`)

    const reread = readStore(dir)
    if (reread.experiences.length !== 9) problems.push(`局部写合并后应读回 9 行，实际 ${reread.experiences.length}`)
    const familyCounts = reread.experiences.reduce((map, row) => {
      const key = row.family || '未分族'
      map[key] = (map[key] || 0) + 1
      return map
    }, {})
    if (familyCounts['推送'] !== 8 || familyCounts['校验'] !== 1) problems.push(`读回族分布=${JSON.stringify(familyCounts)}（应 推送=8 / 校验=1）`)

    problems.push(...manifestDiskProblems(dir, 'A2 局部合并后'))
    problems.push(...indexDiskProblems(dir, 'A2 局部合并后'))

    const beforeRead = manifestState(dir)
    await sleep(60)
    readStore(dir)
    const afterRead = manifestState(dir)
    if (beforeRead.mtimeMs !== afterRead.mtimeMs || beforeRead.text !== afterRead.text) problems.push('局部合并后第二次 readStore 又改写了 manifest（未收敛）')

    assert.deepEqual(problems, [], `A2 拆片→合并问题：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// B. _index.bytes 正确、hash 被清空
// ─────────────────────────────────────────────────────────────────────────────

test('B1 _index.hash 被清空（缺失 / "" / null）而 bytes 正确：读不得误拒；manifest 丢失后重建必须补回 hash', () => {
  const problems = []
  const variants = [
    ['缺失', (item) => { delete item.hash }],
    ['空字符串', (item) => { item.hash = '' }],
    ['null', (item) => { item.hash = null }],
  ]
  for (const [name, mutate] of variants) {
    const dir = makeFamilyStore()
    try {
      const indexFile = path.join(dir, LIBRARY_DIR, 'ty_dev', '_index.json')
      const index = readJson(indexFile)
      for (const item of index.families) mutate(item)
      fs.writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`, 'utf8')

      // 变体 1：manifest 还在 —— 读结果与 manifest 都不得被这一改动影响。
      const manifestFile = path.join(dir, 'manifest.json')
      const manifestBefore = fs.readFileSync(manifestFile, 'utf8')
      const withManifest = attempt(() => readStore(dir))
      if (withManifest.error !== null) {
        problems.push(`[${name}] manifest 在时读被误拒：${withManifest.error.message}`)
      } else if (JSON.stringify(idsOf(withManifest.value)) !== JSON.stringify(REQUIRED_IDS)) {
        problems.push(`[${name}] manifest 在时读回 ids=${JSON.stringify(idsOf(withManifest.value))}`)
      }
      if (fs.readFileSync(manifestFile, 'utf8') !== manifestBefore) problems.push(`[${name}] manifest 在时读改写了 manifest`)

      // 变体 2：manifest 丢失 —— 必须用 bytes 兜底放行，并在重建时把 hash 补回。
      fs.rmSync(manifestFile)
      const rebuilt = attempt(() => readStore(dir))
      if (rebuilt.error !== null) {
        problems.push(`[${name}] manifest 丢失后按 bytes 兜底重建被拒：${rebuilt.error.message}`)
      } else if (JSON.stringify(idsOf(rebuilt.value)) !== JSON.stringify(REQUIRED_IDS)) {
        problems.push(`[${name}] 重建后读回 ids=${JSON.stringify(idsOf(rebuilt.value))}`)
      }
      const indexAfter = readJson(indexFile)
      for (const item of indexAfter.families) {
        if (typeof item.hash !== 'string' || item.hash === '') problems.push(`[${name}] 重建后 _index.hash 未补回：${String(item.file)}`)
      }
      const manifestAfter = manifestOf(dir)
      if (manifestAfter.layout !== FAMILY_LAYOUT) problems.push(`[${name}] 重建后 layout=${String(manifestAfter.layout)}`)
      if (declaredTotal(manifestAfter) !== 4) problems.push(`[${name}] 重建后 manifest 声明 ${declaredTotal(manifestAfter)} 行（应 4）`)
      for (const bucket of manifestAfter.buckets) {
        if (typeof bucket.hash !== 'string' || bucket.hash === '') problems.push(`[${name}] 重建后 manifest 桶缺 hash：${String(bucket.file)}`)
      }
    } finally {
      cleanup(dir)
    }
  }
  assert.deepEqual(problems, [], `B1 _index hash 被清空问题：\n- ${problems.join('\n- ')}`)
})

// ─────────────────────────────────────────────────────────────────────────────
// C. manifest.buckets 跨分类错挂
// ─────────────────────────────────────────────────────────────────────────────

test('C1 manifest 桶指向另一分类的合法文件（重复登记）：读 0 丢 0 重并自愈成磁盘一致的 manifest', () => {
  const dir = makeFamilyStore()
  try {
    const problems = []
    const manifestFile = path.join(dir, 'manifest.json')
    const manifest = readJson(manifestFile)
    const push = manifest.buckets.find((bucket) => bucket.typeId === 'ty_dev' && bucket.family === '推送')
    const office = manifest.buckets.find((bucket) => bucket.typeId === 'ty_office')
    if (push === undefined || office === undefined) throw new Error('前置失败：找不到 推送 / 编写 桶')
    // 错误：ty_dev 的桶改指向 ty_office 的合法族文件（重复登记同一 file）。
    for (const key of ['file', 'family', 'count', 'bytes', 'hash', 'latestTs']) push[key] = office[key]
    fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const read = attempt(() => readStore(dir))
    if (read.error !== null) {
      problems.push(`跨分类错挂（重复 file）后 readStore 抛错：${read.error.message}`)
    } else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(REQUIRED_IDS)) {
      problems.push(`跨分类错挂（重复 file）后读回 ids=${JSON.stringify(idsOf(read.value))}（应 4 条且各一次）`)
    }
    problems.push(...manifestDiskProblems(dir, 'C1 错挂自愈后'))

    // 随后照常局部写一次：不得因这次错挂丢行。
    const store = readStore(dir)
    const devRows = store.experiences.filter((row) => row.typeId === 'ty_dev')
    writeTypeShards(dir, manifestOf(dir), { touchedTypeIds: ['ty_dev'], rowsByType: { ty_dev: devRows }, types: store.types })
    const afterWrite = attempt(() => readStore(dir))
    if (afterWrite.error !== null) problems.push(`错挂自愈后局部写再读抛错：${afterWrite.error.message}`)
    else if (JSON.stringify(idsOf(afterWrite.value)) !== JSON.stringify(REQUIRED_IDS)) problems.push(`错挂自愈后局部写丢行：${JSON.stringify(idsOf(afterWrite.value))}`)
    problems.push(...manifestDiskProblems(dir, 'C1 局部写后'))

    assert.deepEqual(problems, [], `C1 跨分类错挂（重复）问题：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})

test('C2 [缺陷] 跨分类错挂（桶的 typeId 指向另一分类）后一次普通 engram_record：不得删掉未触及桶登记的文件，读库不得整库失败', () => {
  const dir = makeFamilyStore()
  try {
    const problems = []
    const manifestFile = path.join(dir, 'manifest.json')
    const manifest = readJson(manifestFile)
    const push = manifest.buckets.find((bucket) => bucket.typeId === 'ty_dev' && bucket.family === '推送')
    if (push === undefined) throw new Error('前置失败：找不到 推送 桶')
    // 跨分类错挂：推送 桶的 file 仍是 library/ty_dev/推送~… 这个合法族文件，但 typeId 被写成 ty_office。
    // rel 集合与文件内容都没变，读路径的尺寸/hash 核对不会触发自愈——错挂会一直留到下一次写。
    push.typeId = 'ty_office'
    fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const before = attempt(() => readStore(dir))
    if (before.error !== null) {
      problems.push(`跨分类错挂后 readStore 就抛错：${before.error.message}`)
    } else if (JSON.stringify(idsOf(before.value)) !== JSON.stringify(REQUIRED_IDS)) {
      problems.push(`前置失效：错挂后应仍读回 4 条，实际 ${JSON.stringify(idsOf(before.value))}`)
    }
    const untouchedFiles = manifestOf(dir).buckets
      .filter((bucket) => String(bucket.typeId) !== 'ty_dev')
      .map((bucket) => String(bucket.file))
    if (untouchedFiles.length === 0) problems.push('前置失效：未触及分类没有登记任何文件')

    // 一次普通 engram_record（开发分类）：走 fast path 局部写，只重写 ty_dev 的族文件。
    const tools = createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
    const record = tools.find((item) => item.name === 'engram_record')
    const receipt = attempt(() => record.execute({
      intent: 'C2 错挂之后写一条新的开发经验',
      action: 'npm test after mislink',
      context: ['DSH插件', '校验'],
      typeName: '开发',
    }, { agent: { id: 'r7-c2' } }))
    if (receipt.error !== null) problems.push(`错挂后普通 engram_record 抛错：${receipt.error.message}`)

    for (const rel of untouchedFiles) {
      if (!fs.existsSync(path.join(dir, rel))) {
        problems.push(
          `engram_record 的局部写（touched=[ty_dev]）删掉了未触及桶（typeId=ty_office）登记的合法族文件 ${rel}；`
          + '这违反「局部写只动 touched」，且该行内容随文件一起从盘上消失。',
        )
      }
    }
    let afterManifest = null
    try { afterManifest = manifestOf(dir) } catch (error) { problems.push(`写后 manifest 不可解析：${error.message}`) }
    if (afterManifest !== null) {
      for (const bucket of afterManifest.buckets) {
        if (!fs.existsSync(path.join(dir, String(bucket.file)))) {
          problems.push(`写后 manifest 仍登记已不存在的族文件：${String(bucket.file)}（下一次 readStore 会拒绝整库）`)
        }
      }
    }
    const afterRead = attempt(() => readStore(dir))
    if (afterRead.error !== null) {
      problems.push(`错挂 + 一次普通 engram_record 之后 readStore 抛错，经验库整体不可用：${afterRead.error.message}`)
    } else {
      const afterIds = idsOf(afterRead.value)
      for (const id of REQUIRED_IDS) if (!afterIds.includes(id)) problems.push(`错挂 + 普通写之后丢了 ${id}（读回 ${JSON.stringify(afterIds)}）`)
      if (afterIds.length !== 5) problems.push(`写后应 5 条（4 原有 + 本次新记），实际 ${afterIds.length}`)
    }
    assert.deepEqual(problems, [], `C2 跨分类错挂 + 普通写问题：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// D. library/ 下混入非 typeId 目录（notes / .git）
// ─────────────────────────────────────────────────────────────────────────────

test('D1 [缺陷] library 下非分类目录里的 .jsonl：合法行不得被读成经验，坏文件不得让整库不可读，读不得删目录', () => {
  const problems = []

  // 变体 1：notes/待办.jsonl 是合法 JSON 行（用户笔记）。
  {
    const dir = makeFamilyStore()
    try {
      const notes = path.join(dir, LIBRARY_DIR, 'notes')
      fs.mkdirSync(notes, { recursive: true })
      fs.writeFileSync(path.join(notes, '待办.jsonl'), '{"id":"note_1","text":"这是用户笔记"}\n', 'utf8')

      const read = attempt(() => readStore(dir))
      if (read.error !== null) {
        problems.push(`[合法行] 非分类目录里的 .jsonl 让 readStore 抛错：${read.error.message}`)
      } else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(REQUIRED_IDS)) {
        problems.push(
          `[合法行] 非分类目录里的 .jsonl 被读成经验：ids=${JSON.stringify(idsOf(read.value))}；`
          + 'library/notes 不是分类目录（manifest.types/_index 都没有它），其中内容不得进入经验库。',
        )
      }
      if (!fs.existsSync(notes)) {
        problems.push('[合法行] readStore（自愈）把 library/notes 目录整棵删了：读路径不得销毁用户目录（清理只属于写路径）')
      }
      const second = attempt(() => readStore(dir))
      if (second.error === null && idsOf(second.value).includes('note_1')) {
        problems.push('[合法行] note_1 已被持久化成经验（第二次读仍在），污染不可逆')
      }
    } finally {
      cleanup(dir)
    }
  }

  // 变体 2：notes/坏文件.jsonl 不是合法 JSON（用户随手放的笔记/导出文件）。
  {
    const dir = makeFamilyStore()
    try {
      const notes = path.join(dir, LIBRARY_DIR, 'notes')
      fs.mkdirSync(notes, { recursive: true })
      fs.writeFileSync(path.join(notes, '坏文件.jsonl'), '这不是 JSON\n', 'utf8')
      const read = attempt(() => readStore(dir))
      if (read.error !== null) {
        problems.push(
          `[坏文件] library/notes（非分类目录）里的非法 .jsonl 让 readStore 整库失败：${read.error.message}；`
          + 'manifest 声明的 4 条数据本身完好，不应被无关目录拖垮。',
        )
      } else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(REQUIRED_IDS)) {
        problems.push(`[坏文件] 读回 ids=${JSON.stringify(idsOf(read.value))}（应仍是 4 条声明经验）`)
      }
    } finally {
      cleanup(dir)
    }
  }

  // 变体 3：只有非 .jsonl 的普通笔记文件 —— 不应影响读，也不应被删。
  {
    const dir = makeFamilyStore()
    try {
      const notes = path.join(dir, LIBRARY_DIR, 'notes')
      fs.mkdirSync(notes, { recursive: true })
      fs.writeFileSync(path.join(notes, '说明.txt'), '纯文本笔记\n', 'utf8')
      const read = attempt(() => readStore(dir))
      if (read.error !== null) problems.push(`[普通笔记] readStore 抛错：${read.error.message}`)
      else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(REQUIRED_IDS)) problems.push(`[普通笔记] 读回 ids=${JSON.stringify(idsOf(read.value))}`)
      if (!fs.existsSync(notes)) problems.push('[普通笔记] readStore 删掉了 library/notes（读路径不得删用户目录）')
    } finally {
      cleanup(dir)
    }
  }

  assert.deepEqual(problems, [], `D1 library 混入非分类目录问题：\n- ${problems.join('\n- ')}`)
})

test('D2 [缺陷] 非分类目录 .git/logs.jsonl：不得被读成经验，且读自愈必须收敛（不得每次 readStore 重写 manifest）', async () => {
  const dir = makeFamilyStore()
  try {
    const problems = []
    const git = path.join(dir, LIBRARY_DIR, '.git')
    fs.mkdirSync(git, { recursive: true })
    fs.writeFileSync(path.join(git, 'logs.jsonl'), '{"id":"git_1","text":"git 内部记录"}\n', 'utf8')

    const read1 = attempt(() => readStore(dir))
    if (read1.error !== null) {
      problems.push(`library/.git/logs.jsonl 让 readStore 抛错：${read1.error.message}`)
    } else if (idsOf(read1.value).includes('git_1')) {
      problems.push(`library/.git/logs.jsonl 被读成经验 git_1：ids=${JSON.stringify(idsOf(read1.value))}`)
    }

    const before = manifestState(dir)
    await sleep(60)
    const read2 = attempt(() => readStore(dir))
    if (read2.error !== null) problems.push(`第二次 readStore 抛错：${read2.error.message}`)
    const after = manifestState(dir)
    if (before.mtimeMs !== after.mtimeMs || before.text !== after.text) {
      problems.push('非分类目录里的 .jsonl 让读自愈永不收敛：第二次 readStore 又重写了 manifest（每次读都写盘/缓存指纹失效）')
    }

    const manifest = manifestOf(dir)
    const scanned = attempt(() => scanFamilyShards(dir))
    if (scanned.error !== null) {
      problems.push(`scanFamilyShards 抛错：${scanned.error.message}`)
    } else if (scanned.value.length !== manifest.buckets.length) {
      problems.push(
        `manifest 声明 ${manifest.buckets.length} 个族文件，磁盘扫描 ${scanned.value.length} 个`
        + `（差异来自 ${JSON.stringify(scanned.value.map((entry) => entry.file).filter((rel) => !manifest.buckets.some((bucket) => bucket.file === rel)))}）→ 永远 mismatch，每次读都自愈重写`,
      )
    }

    assert.deepEqual(problems, [], `D2 .git 目录干扰问题：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// E. 迁移中途 SIGKILL 后立即读（不重跑迁移）
// ─────────────────────────────────────────────────────────────────────────────

test('E1 迁移中途 SIGKILL（临时文件半写 / 族文件 rename 后 / manifest rename 后）→ 不重跑迁移立即读：完整、快速、不写盘', { timeout: 240000 }, () => {
  const base = tempDir('engram-0270-r7-e1-base-')
  const childDir = tempDir('engram-0270-r7-e1-child-')
  try {
    writeStore(base, seedStore()) // 旧布局（buckets/ + schema 2 manifest）
    const baseLayout = readJson(path.join(base, 'manifest.json')).layout
    assert.notEqual(baseLayout, FAMILY_LAYOUT, '前置：迁移前必须是旧布局')
    const baseBuckets = bucketSnapshot(base)
    assert.deepEqual(idsOf(readStore(base)), REQUIRED_IDS, '前置：旧布局应读回 4 条')

    const child = path.join(childDir, 'kill.mjs')
    fs.writeFileSync(child, `
import fs from 'node:fs'
const mode = String(process.env.MODE || '')
const realWrite = fs.writeFileSync
fs.writeFileSync = function (target, data, ...rest) {
  const file = String(target)
  if (mode === 'half-temp' && file.includes('library') && file.endsWith('.tmp')) {
    realWrite.call(fs, target, String(data).slice(0, Math.max(1, Math.floor(String(data).length / 2))), ...rest)
    process.kill(process.pid, 'SIGKILL')
  }
  return realWrite.call(fs, target, data, ...rest)
}
const realRename = fs.renameSync
fs.renameSync = function (from, to) {
  const target = String(to)
  if (mode === 'after-family' && target.includes('library') && String(from).endsWith('.tmp')) {
    const out = realRename.call(fs, from, to)
    process.kill(process.pid, 'SIGKILL')
    return out
  }
  if (mode === 'after-manifest' && target.endsWith('manifest.json')) {
    const out = realRename.call(fs, from, to)
    process.kill(process.pid, 'SIGKILL')
    return out
  }
  return realRename.call(fs, from, to)
}
await import(${JSON.stringify(pathToFileURL(MIGRATE_TOOL).href)})
`, 'utf8')

    const problems = []
    for (const mode of ['half-temp', 'after-family', 'after-manifest']) {
      const dir = tempDir(`engram-0270-r7-e1-${mode}-`)
      try {
        fs.cpSync(base, dir, { recursive: true })
        const run = spawnSync(process.execPath, [child, '--data-dir', dir], {
          env: { ...process.env, MODE: mode },
          encoding: 'utf8',
          windowsHide: true,
        })
        if (run.status === 0) problems.push(`[${mode}] 强杀切点没有命中（迁移跑完了）`)
        if (fs.existsSync(path.join(dir, 'manifest.json')) === false) problems.push(`[${mode}] 强杀后 manifest.json 都没了`)

        // 关键：不重跑迁移，立刻按现有磁盘读。
        const before = snapshotTree(dir)
        const started = Date.now()
        const read = attempt(() => readStore(dir))
        const elapsed = Date.now() - started
        if (read.error !== null) {
          problems.push(`[${mode}] 强杀后立即 readStore 失败：${read.error.message}`)
        } else if (JSON.stringify(idsOf(read.value)) !== JSON.stringify(REQUIRED_IDS)) {
          problems.push(`[${mode}] 强杀后立即读回 ids=${JSON.stringify(idsOf(read.value))}（应 4 条）`)
        }
        if (elapsed > 5000) problems.push(`[${mode}] 强杀后立即读耗时 ${elapsed}ms（疑似在等残留写锁 10s）`)

        const after = snapshotTree(dir)
        const changed = Object.keys({ ...before, ...after }).filter((key) => before[key] !== after[key])
        if (changed.length > 0) problems.push(`[${mode}] 立即读改写了磁盘（读侧写盘）：${JSON.stringify(changed.slice(0, 6))}`)

        const bucketsAfter = bucketSnapshot(dir)
        if (JSON.stringify(bucketsAfter) !== JSON.stringify(baseBuckets)) problems.push(`[${mode}] 旧 buckets 在迁移强杀后被改动（失去回退能力）`)

        const manifest = attempt(() => readJson(path.join(dir, 'manifest.json')))
        if (manifest.error !== null) problems.push(`[${mode}] 强杀后 manifest.json 不可解析：${manifest.error.message}`)
        else if (manifest.value.layout === FAMILY_LAYOUT) {
          if (declaredTotal(manifest.value) !== 4) problems.push(`[${mode}] 已切 family 但 manifest 声明 ${declaredTotal(manifest.value)} 行（应 4）`)
          problems.push(...manifestDiskProblems(dir, `E1 ${mode} 已提交态`))
        } else if (declaredTotal(manifest.value) !== 4) {
          problems.push(`[${mode}] 旧布局 manifest 声明 ${declaredTotal(manifest.value)} 行（应 4）`)
        }

        // 第二次读仍稳定（不重跑迁移也持续可读）。
        const again = attempt(() => readStore(dir))
        if (again.error !== null || JSON.stringify(idsOf(again.value)) !== JSON.stringify(REQUIRED_IDS)) {
          problems.push(`[${mode}] 强杀后第二次读不稳定`)
        }
      } finally {
        cleanup(dir)
      }
    }
    assert.deepEqual(problems, [], `E1 迁移强杀后立即读问题：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(base)
    cleanup(childDir)
  }
})
