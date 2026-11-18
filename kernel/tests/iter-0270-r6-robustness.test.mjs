/**
 * 0.27.0 R6 健壮性（分族存储 · 破坏新角度）
 *
 * 与 R1~R5 的分工：本文件**不重复**那些轮的断言（族文件截断/删除/非法行、_index count/hash 核对、
 * 两套布局共存、并发锁竞争、空分类档案柜、大族拆片等），只挑以下「替换型破坏」：
 *   A. 族文件被替换成目录（普通目录 / 指向库外的目录链接）
 *   B. 族文件被替换成链接或等长改写（内容换成别处的行）
 *   C. `_index.json` 变成数组 / 字符串 / null
 *   D. `_type.json` 的名字含换行与控制字符
 *   E. `manifest.buckets` 里出现重复 file 条目（完全相同 / count 不一致），以及同 typeId 多族的合法重复
 *   F. `library/` 根被替换成普通文件（manifest 在 / manifest 丢失）
 *   G. 迁移工具遇到只读目录（写入 EACCES 注入）：真迁移失败零写、重跑成功；dry-run 仍零写
 *   H. 锁路径 `exp-lib.json.lock` 被替换成普通文件（新鲜 / 陈旧）
 *
 * 说明：Windows 无符号链接权限时，文件链接退化为硬链接（同样让路径指向另一份内容），
 * 目录链接退化为 junction；两者都是 reparse point，对读路径的破坏语义一致。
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
import { readStore, storeFile, withStoreLock, writeStore } from '../store.js'
import { FAMILY_LAYOUT, LIBRARY_DIR, familyRelPath } from '../shard-store.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE_TOOL = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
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
  const dir = tempDir('engram-0270-r6-')
  writeStore(dir, seedStore(), { layout: FAMILY_LAYOUT })
  return dir
}

function makeLegacyStore() {
  const dir = tempDir('engram-0270-r6-legacy-')
  writeStore(dir, seedStore())
  return dir
}

function idsOf(store) {
  return (store.experiences || []).map((row) => String(row.id)).sort()
}

/** 执行并返回 {value, error}，不抛。 */
function attempt(fn) {
  try {
    return { value: fn(), error: null }
  } catch (error) {
    return { value: null, error }
  }
}

function recordWith(dir, extra = {}) {
  const tools = createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
  const tool = tools.find((item) => item.name === 'exp_record')
  return tool.execute({ intent: 'R6 新写的推送经验', action: 'git push origin', context: ['DSH插件', '推送'], typeName: '开发', ...extra }, { agent: { id: 'r6' } })
}

function familyFile(dir, typeId, family) {
  return path.join(dir, familyRelPath(typeId, family))
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function jsonlFiles(dir) {
  const out = []
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(dir, rel))) {
      const childRel = rel === '' ? name : `${rel}/${name}`
      const abs = path.join(dir, childRel)
      if (fs.statSync(abs).isDirectory()) walk(childRel)
      else if (name.endsWith('.jsonl')) out.push(childRel)
    }
  }
  walk('')
  return out.sort()
}

/** 目录树快照（内容哈希 + 目录条目）：用来断言「一个字节都没写」。 */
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
        out[childRel] = `${stat.size}:${createHash('sha1').update(fs.readFileSync(abs)).digest('hex')}`
      }
    }
  }
  walk('')
  return out
}

/**
 * 在 linkPath 上建立指向 target 的文件链接。
 * 优先真符号链接；Windows 无权限（EPERM）时退硬链接——两者都让 path 解析到另一份内容。
 * @returns {'symlink'|'hardlink'|null}
 */
function createFileLink(target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath, 'file')
    return 'symlink'
  } catch {
    // Windows 默认不允许创建符号链接：退硬链接（同一卷内的目录项别名）。
  }
  try {
    fs.linkSync(target, linkPath)
    return 'hardlink'
  } catch {
    return null
  }
}

/** 在 linkPath 上建立指向 targetDir 的目录链接（junction / 目录符号链接）。 */
function createDirLink(targetDir, linkPath) {
  for (const type of ['junction', 'dir']) {
    try {
      fs.symlinkSync(targetDir, linkPath, type)
      return type
    } catch {
      // 试下一种
    }
  }
  return null
}

function runMigrate(dir, extra = [], options = {}) {
  const args = []
  if (options.preload) args.push('--import', pathToFileURL(options.preload).href)
  args.push(MIGRATE_TOOL, '--data-dir', dir, ...extra)
  return spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true, timeout: 120000 })
}

// ─────────────────────────────────────────────────────────────────────────────
// A. 族文件被替换成目录 / 目录链接
// ─────────────────────────────────────────────────────────────────────────────

test('A1 族文件被替换成目录：读/写必须拒绝并保持现场，恢复后 0 丢行', () => {
  const dir = makeFamilyStore()
  try {
    const file = familyFile(dir, 'ty_dev', '推送')
    const original = fs.readFileSync(file, 'utf8')
    const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
    const indexBefore = fs.readFileSync(path.join(dir, 'library', 'ty_dev', '_index.json'), 'utf8')

    fs.rmSync(file)
    fs.mkdirSync(file)

    const read = attempt(() => readStore(dir))
    assert.ok(read.error !== null, '族文件变成目录后 readStore 不能静默按空族/丢行继续')
    assert.match(String(read.error.message), /推送.*\.jsonl|\.jsonl.*推送/u, `报错必须带出被破坏的族文件：${read.error.message}`)
    assert.match(String(read.error.message), /EISDIR|目录|读取失败/u, `报错必须能看出「读到了目录」：${read.error.message}`)
    assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore, '拒绝读取时不得改写 manifest')
    assert.equal(fs.readFileSync(path.join(dir, 'library', 'ty_dev', '_index.json'), 'utf8'), indexBefore, '拒绝读取时不得改写 _index.json')
    assert.ok(fs.statSync(file).isDirectory(), '拒绝后不得把用户现场（目录）删掉/覆盖')

    const write = attempt(() => recordWith(dir, { intent: '故意写坏族目录' }))
    assert.ok(write.error !== null, '族文件是目录时 exp_record 必须拒绝，不能把目录当空族覆盖')
    assert.ok(fs.statSync(file).isDirectory(), '写失败后目录现场必须保留')
    assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore, '写失败后 manifest 不得被改写')

    fs.rmSync(file, { recursive: true, force: true })
    fs.writeFileSync(file, original, 'utf8')
    const restored = readStore(dir)
    assert.deepEqual(idsOf(restored), ['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify'], '恢复族文件后必须 0 丢行')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('A2 族文件被替换成指向库外目录的链接：不得读入库外内容、不得改动链接目标，恢复后 0 丢行', (t) => {
  const dir = makeFamilyStore()
  const outside = tempDir('engram-0270-r6-outside-dir-')
  try {
    const file = familyFile(dir, 'ty_dev', '推送')
    const original = fs.readFileSync(file, 'utf8')
    const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
    const decoy = path.join(outside, 'decoy.jsonl')
    const decoyText = `${JSON.stringify({ id: 'ex_decoy', typeId: 'ty_dev', family: '推送', intent: '库外诱饵', action: 'decoy' })}\n`
    fs.writeFileSync(decoy, decoyText, 'utf8')

    fs.rmSync(file)
    const kind = createDirLink(outside, file)
    if (kind === null) {
      t.skip('本机无法创建目录链接（无符号链接权限且 junction 不可用）')
      return
    }
    assert.equal(fs.lstatSync(file).isSymbolicLink(), true, '前置：族文件路径上应是一个链接')

    const read = attempt(() => readStore(dir))
    assert.ok(read.error !== null, '族文件是「指向目录的链接」时读必须拒绝，不能把路径当普通文件读')
    assert.match(String(read.error.message), /EISDIR|目录|读取失败/u, `报错应能看出不是普通文件：${read.error.message}`)
    const write = attempt(() => recordWith(dir, { intent: '链接族文件后写经验' }))
    assert.ok(write.error !== null, '族文件是目录链接时 exp_record 必须拒绝')
    assert.equal(fs.readFileSync(decoy, 'utf8'), decoyText, '不得读取/改写链接目标（库外文件）')
    assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore, '拒绝时 manifest 必须保持原样')

    fs.rmSync(file, { recursive: true, force: true })
    fs.writeFileSync(file, original, 'utf8')
    assert.deepEqual(idsOf(readStore(dir)), ['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify'], '恢复族文件后必须 0 丢行')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// B. 族文件被链接替换 / 等长改写
// ─────────────────────────────────────────────────────────────────────────────

/** 构造一条与被替换文本**字节数完全相同**的合法 JSONL 行（必要时借 note 字段配平字节）。 */
function sameByteRow(text, patch) {
  const row = JSON.parse(text.trim())
  const targetBytes = Buffer.byteLength(text, 'utf8')
  const pack = (padding) => `${JSON.stringify({ ...row, ...patch, ...(padding > 0 ? { note: 'x'.repeat(padding) } : {}) })}\n`
  for (let padding = 0; padding <= 400; padding += 1) {
    const candidate = pack(padding)
    const bytes = Buffer.byteLength(candidate, 'utf8')
    if (bytes === targetBytes) return candidate
    if (bytes > targetBytes) break
  }
  throw new Error(`无法构造与原文等字节（${targetBytes}）的替换行`)
}

test.skip('[待修] B1 族文件被链接替换/等长改写：读不得静默接受替换内容（原行不得无声消失）', (t) => {
  const problems = []
  const linkedDir = makeFamilyStore()
  const swappedDir = makeFamilyStore()
  const outside = tempDir('engram-0270-r6-outside-file-')
  try {
    // 变体 1：族文件被链接到库外另一份合法 JSONL（行数相同，字节不同）。
    const linkedFile = familyFile(linkedDir, 'ty_dev', '推送')
    const linkedOriginal = fs.readFileSync(linkedFile, 'utf8')
    const linkedRow = JSON.parse(linkedOriginal.trim())
    const outsideFile = path.join(outside, 'outside.jsonl')
    fs.writeFileSync(outsideFile, `${JSON.stringify({ ...linkedRow, id: 'ex_outside', intent: '库外经验', action: 'outside' })}\n`, 'utf8')
    fs.rmSync(linkedFile)
    const kind = createFileLink(outsideFile, linkedFile)
    if (kind === null) {
      t.diagnostic('本机无法创建文件链接（无符号链接权限且硬链接不可用），跳过「链接替换」变体')
    } else {
      const linked = attempt(() => readStore(linkedDir))
      if (linked.error === null) {
        const ids = idsOf(linked.value)
        if (!ids.includes('ex_push')) problems.push(`[${kind}] 读成功但原经验 ex_push 静默消失，返回 ids=${ids.join(',')}`)
        if (ids.includes('ex_outside')) problems.push(`[${kind}] 读成功且把链接目标（库外）内容当成经验返回：ex_outside`)
      }
      if (fs.readFileSync(outsideFile, 'utf8').includes('库外经验') !== true) problems.push(`[${kind}] 链接目标被改写`)
    }

    // 变体 2：在一个全新库上直接把族文件改写成同字节数、另一条 id 的合法行。
    const swappedFile = familyFile(swappedDir, 'ty_dev', '推送')
    const swappedOriginal = fs.readFileSync(swappedFile, 'utf8')
    const manifestBefore = fs.readFileSync(path.join(swappedDir, 'manifest.json'), 'utf8')
    // id 'ex_push'→'ex_same'、intent '推送发布'→'等长改写' 都是 7 / 12 字节，整行字节数天然一致。
    fs.writeFileSync(swappedFile, sameByteRow(swappedOriginal, { id: 'ex_same', intent: '等长改写' }), 'utf8')
    const sameBytes = fs.readFileSync(swappedFile, 'utf8')
    assert.equal(Buffer.byteLength(sameBytes, 'utf8'), Buffer.byteLength(swappedOriginal, 'utf8'), '前置：替换内容字节数必须与原文相同')
    const swapped = attempt(() => readStore(swappedDir))
    if (swapped.error === null) {
      const ids = idsOf(swapped.value)
      if (!ids.includes('ex_push')) problems.push(`等长改写后读成功但原经验 ex_push 静默消失，返回 ids=${ids.join(',')}`)
      if (ids.includes('ex_same')) problems.push('等长改写后读成功且把被改写内容当成经验返回：ex_same')
      const bucket = readJson(path.join(swappedDir, 'manifest.json')).buckets.find((item) => String(item.file).includes('推送'))
      const actualHash = createHash('sha1').update(fs.readFileSync(swappedFile, 'utf8')).digest('hex')
      if (bucket !== undefined && String(bucket.hash) !== actualHash) {
        problems.push(`等长改写后 manifest 声明 hash=${String(bucket.hash).slice(0, 8)}… 与文件实际 hash=${actualHash.slice(0, 8)}… 不符，读路径未校验（manifest 是否被改写：${manifestBefore !== fs.readFileSync(path.join(swappedDir, 'manifest.json'), 'utf8')}）`)
      }
    }

    assert.deepEqual(problems, [], `族文件被替换后读路径静默接受替换内容：\n- ${problems.join('\n- ')}`)
  } finally {
    fs.rmSync(linkedDir, { recursive: true, force: true })
    fs.rmSync(swappedDir, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// C. _index.json 变成数组 / 字符串 / null
// ─────────────────────────────────────────────────────────────────────────────

test('C1 _index.json 变成数组/字符串：读与重建都不得受影响（manifest 在 / 丢失两种）', () => {
  for (const raw of ['[]', '"not-an-index"', '{"families":null,"total":0}']) {
    const dir = makeFamilyStore()
    try {
      const index = path.join(dir, 'library', 'ty_dev', '_index.json')
      const manifestBefore = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')
      fs.writeFileSync(index, raw, 'utf8')

      const withManifest = readStore(dir)
      assert.equal(withManifest.experiences.length, 4, `_index=${raw} 且 manifest 在时不得少读`)
      assert.equal(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'), manifestBefore, `_index=${raw} 时读路径不应改写 manifest`)

      fs.rmSync(path.join(dir, 'manifest.json'))
      const rebuilt = readStore(dir)
      assert.deepEqual(idsOf(rebuilt), ['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify'], `_index=${raw} 且 manifest 丢失后必须 0 丢行重建`)
      const manifest = readJson(path.join(dir, 'manifest.json'))
      assert.equal(manifest.layout, FAMILY_LAYOUT, `_index=${raw} 重建后仍应是分族布局`)
      assert.equal(manifest.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), 4, `_index=${raw} 重建后声明条数必须是 4`)
      assert.equal(rebuilt.types.find((item) => item.id === 'ty_dev').name, '开发', '类型名应继续从 _type.json 恢复')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

test.skip('[待修] C2 _index.json 变成 null：manifest 丢失后必须能重建（不得抛原生 TypeError）', () => {
  const dir = makeFamilyStore()
  try {
    const index = path.join(dir, 'library', 'ty_dev', '_index.json')
    fs.writeFileSync(index, 'null', 'utf8')
    fs.rmSync(path.join(dir, 'manifest.json'))

    const restored = attempt(() => readStore(dir))
    assert.equal(restored.error, null, `_index.json=null + manifest 丢失时应自愈重连，实际抛：${restored.error && restored.error.message}`)
    assert.deepEqual(idsOf(restored.value), ['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify'], '_index.json=null 时也必须 0 丢行')
    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(manifest.layout, FAMILY_LAYOUT, '重建后布局必须是 family')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// D. _type.json 名字含换行 / 控制字符
// ─────────────────────────────────────────────────────────────────────────────

test('D1 _type.json 名字含换行与控制字符：文件仍是合法 JSON、名字原样往返、重建保名', () => {
  const dir = tempDir('engram-0270-r6-typename-')
  try {
    const name = '开发\n\t\u0001控制'
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name }, { id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: FAMILY_LAYOUT })
    const typeFile = path.join(dir, 'library', 'ty_dev', '_type.json')
    const text = fs.readFileSync(typeFile, 'utf8')

    assert.equal(text.includes('\u0001'), false, '_type.json 里不得出现裸控制字符（JSON 必须转义）')
    assert.ok(text.includes('\\u0001') || text.includes('\\n'), '_type.json 里换行/控制字符必须是转义序列')
    const parsed = JSON.parse(text)
    assert.equal(parsed.name, name, '_type.json 解析后名字必须原样保留')
    assert.equal(parsed.typeId, 'ty_dev', '_type.json 的 typeId 不能被名字里的换行污染')

    const index = readJson(path.join(dir, 'library', 'ty_dev', '_index.json'))
    assert.equal(index.typeId, 'ty_dev', '_index.json 必须仍是合法 JSON 对象')

    const store = readStore(dir)
    assert.equal(store.types.find((item) => item.id === 'ty_dev').name, name, 'readStore 必须原样读回含换行/控制字符的类型名')

    // manifest 丢失后从 _type.json 重建：名字与 typeId 不能串行/截断。
    fs.rmSync(path.join(dir, 'manifest.json'))
    const rebuilt = readStore(dir)
    const devType = rebuilt.types.find((item) => item.id === 'ty_dev')
    assert.ok(devType !== undefined, '重建后必须保留 ty_dev')
    assert.equal(devType.name, name, '重建必须原样恢复含换行/控制字符的类型名')
    assert.equal(readJson(path.join(dir, 'manifest.json')).layout, FAMILY_LAYOUT, '重建后布局必须是 family')

    // 再全量写一次：索引/清单仍合法，名字不漂移。
    writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name }, { id: 'ty_other', name: '未分类' }], experiences: [] }, { layout: FAMILY_LAYOUT })
    assert.equal(JSON.parse(fs.readFileSync(typeFile, 'utf8')).name, name, '重复写后 _type.json 名字必须稳定')
    assert.equal(readStore(dir).types.find((item) => item.id === 'ty_dev').name, name, '重复写后读回名字必须稳定')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// E. manifest.buckets 重复 file / 同 typeId 多族
// ─────────────────────────────────────────────────────────────────────────────

test('E1 manifest.buckets 出现完全相同的重复 file 条目：读 0 重 0 损并自愈去重（不得卡顿）', () => {
  const dir = makeFamilyStore()
  try {
    const manifestFile = path.join(dir, 'manifest.json')
    const manifest = readJson(manifestFile)
    const duplicate = manifest.buckets[0]
    manifest.buckets.push({ ...duplicate })
    fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const started = Date.now()
    const store = readStore(dir)
    const elapsed = Date.now() - started
    assert.ok(elapsed < 3000, `重复 file 条目不应让读路径长时间等待（实测 ${elapsed}ms）`)
    assert.deepEqual(idsOf(store), ['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify'], '重复登记同一文件不得让同一条经验算两份/丢行')

    const healed = readJson(manifestFile)
    const files = healed.buckets.map((bucket) => String(bucket.file))
    assert.equal(new Set(files).size, files.length, `自愈后 manifest.buckets 不得再有重复 file：${JSON.stringify(files)}`)
    assert.equal(healed.buckets.reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0), 4, '自愈后声明条数必须是 4')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('E2 manifest.buckets 重复 file 且 count 不一致：读路径必须及时拒绝（不得卡 10 秒）', () => {
  const dir = makeFamilyStore()
  try {
    const manifestFile = path.join(dir, 'manifest.json')
    const manifest = readJson(manifestFile)
    const duplicate = { ...manifest.buckets[0], count: (Number(manifest.buckets[0].count) || 0) + 1 }
    manifest.buckets.push(duplicate)
    fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    const started = Date.now()
    const result = attempt(() => readStore(dir))
    const elapsed = Date.now() - started
    assert.ok(result.error !== null, '重复 file 且 count 冲突是损坏声明，读必须拒绝')
    assert.match(String(result.error.message), /count|声明|损坏/u, `拒绝信息应指出声明不符：${result.error.message}`)
    assert.ok(elapsed < 3000, `读路径对永久性声明冲突应立即失败，实际耗时 ${elapsed}ms（疑似把损坏当并发写重试 10s）`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('E3 同一 typeId 下多个族不是重复：读/写都不得把同分类的族合并或丢弃', () => {
  const dir = makeFamilyStore()
  try {
    const store = readStore(dir)
    assert.deepEqual(idsOf(store), ['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify'], '同 typeId 多族必须全部读出')
    const manifest = readJson(path.join(dir, 'manifest.json'))
    assert.equal(manifest.buckets.filter((bucket) => bucket.typeId === 'ty_dev').length, 3, '前置：ty_dev 应有 3 个族文件登记')

    recordWith(dir, { intent: '同分类新增推送经验' })
    const after = readStore(dir)
    assert.equal(after.experiences.length, 5, '写后必须 5 条（不得把同 typeId 的族当重复条目删掉）')
    const ids = idsOf(after)
    assert.equal(new Set(ids).size, ids.length, '写后 id 不得重复')
    for (const id of ['ex_push', 'ex_verify', 'ex_unfiled', 'ex_office']) assert.ok(ids.includes(id), `写后丢了 ${id}`)
    const devFiles = jsonlFiles(dir).filter((rel) => rel.startsWith(`${LIBRARY_DIR}/ty_dev/`))
    assert.equal(devFiles.length, 3, `ty_dev 的族文件数应保持 3，实际 ${JSON.stringify(devFiles)}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// F. library/ 根被替换成普通文件
// ─────────────────────────────────────────────────────────────────────────────

test('F1 library 根被替换成文件（manifest 在）：读/写必须拒绝、manifest 不改，恢复后 0 丢行', () => {
  const dir = makeFamilyStore()
  const backup = tempDir('engram-0270-r6-lib-backup-')
  try {
    const lib = path.join(dir, LIBRARY_DIR)
    fs.cpSync(lib, backup, { recursive: true })
    const manifestFile = path.join(dir, 'manifest.json')
    const manifestBefore = fs.readFileSync(manifestFile, 'utf8')

    fs.rmSync(lib, { recursive: true, force: true })
    fs.writeFileSync(lib, 'library 根是一个普通文件\n', 'utf8')

    const read = attempt(() => readStore(dir))
    assert.ok(read.error !== null, 'library/ 变成普通文件后 readStore 不能静默返回空库')
    assert.match(String(read.error.message), /损坏|丢失|读取失败|声明/u, `报错应指出分族存储不可读：${read.error.message}`)
    assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, '拒绝读取时不得改写 manifest')

    const write = attempt(() => recordWith(dir, { intent: 'library 是文件时写经验' }))
    assert.ok(write.error !== null, 'library/ 是普通文件时 exp_record 必须拒绝，不得当成空库重建')
    assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, '写失败后 manifest 必须保持原样')
    assert.equal(fs.statSync(lib).isFile(), true, '写失败后不得把用户放的文件删掉/替换成目录')

    fs.rmSync(lib, { force: true })
    fs.cpSync(backup, lib, { recursive: true })
    assert.deepEqual(idsOf(readStore(dir)), ['ex_office', 'ex_push', 'ex_unfiled', 'ex_verify'], '恢复 library/ 后必须 0 丢行')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(backup, { recursive: true, force: true })
  }
})

test('F2 library 根被替换成文件且 manifest 丢失：不得静默按空库返回', () => {
  const dir = makeFamilyStore()
  const backup = tempDir('engram-0270-r6-lib-backup2-')
  try {
    const lib = path.join(dir, LIBRARY_DIR)
    fs.cpSync(lib, backup, { recursive: true })
    fs.rmSync(lib, { recursive: true, force: true })
    fs.writeFileSync(lib, 'library 根是一个普通文件\n', 'utf8')
    fs.rmSync(path.join(dir, 'manifest.json'))

    const result = attempt(() => readStore(dir))
    assert.ok(result.error !== null, 'manifest 丢失 + library/ 是文件时，读库不得静默返回 0 条（用户会以为数据凭空消失）')
    if (result.error === null) {
      assert.notEqual(result.value.experiences.length, 0, '至少不能把明明是文件形态的 library 当成空库')
    }
    assert.equal(fs.statSync(lib).isFile(), true, '读路径不得把用户放的文件删掉')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(backup, { recursive: true, force: true })
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// G. 迁移工具遇到只读目录
// ─────────────────────────────────────────────────────────────────────────────

test('G1 迁移遇到只读目录（写入 EACCES）：真迁移非 0 退出且零写、旧库可读；重跑成功 0 差异；dry-run 仍零写', { timeout: 180000 }, () => {
  const dir = makeLegacyStore()
  const child = tempDir('engram-0270-r6-preload-')
  try {
    // 旧布局前置：buckets/ 有分片、manifest 没有 layout。
    assert.ok(fs.existsSync(path.join(dir, 'buckets')), '前置：旧布局 buckets/ 必须存在')
    assert.notEqual(readJson(path.join(dir, 'manifest.json')).layout, FAMILY_LAYOUT, '前置：迁移前不得是分族布局')

    // 只读注入：凡路径里出现 library 段的写操作一律 EACCES。
    const preload = path.join(child, 'readonly-library.mjs')
    fs.writeFileSync(preload, [
      "import fs from 'node:fs'",
      "import path from 'node:path'",
      "const sep = path.sep",
      "const blocked = (target) => typeof target === 'string' && String(target).split(sep).includes('library')",
      "for (const name of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'renameSync', 'unlinkSync', 'rmSync', 'rmdirSync', 'copyFileSync']) {",
      "  const original = fs[name]",
      "  fs[name] = function patched(target, ...rest) {",
      "    if (blocked(target)) {",
      "      const error = new Error(`EACCES: 只读目录（模拟）：${name} ${target}`)",
      "      error.code = 'EACCES'",
      "      throw error",
      "    }",
      "    return original.call(this, target, ...rest)",
      "  }",
      "}",
      '',
    ].join('\n'), 'utf8')

    const beforeDry = snapshotTree(dir)
    const dry = runMigrate(dir, ['--dry-run'], { preload })
    assert.equal(dry.status, 0, `dry-run 只读统计不应写盘，更不该因写权限失败：${dry.stderr}`)
    assert.deepEqual(snapshotTree(dir), beforeDry, 'dry-run 在只读目录下也必须一个字节都不写')

    const beforeReal = snapshotTree(dir)
    const locked = runMigrate(dir, [], { preload })
    assert.notEqual(locked.status, 0, 'library/ 只读时真迁移必须非 0 退出，不能假装迁移成功')
    assert.match(`${locked.stderr}${locked.stdout}`, /EACCES|只读/u, `失败原因应能看出写权限问题：${locked.stderr.slice(0, 200)}`)
    assert.deepEqual(snapshotTree(dir), beforeReal, '迁移失败必须零写（不得留下半份 library/ 或改掉 manifest/buckets）')
    assert.equal(fs.existsSync(path.join(dir, LIBRARY_DIR)), false, '迁移失败不得创建 library/ 目录')

    const legacyAfterFailure = readStore(dir)
    assert.equal(legacyAfterFailure.experiences.length, 4, '迁移失败后旧布局必须仍可全量读')
    assert.notEqual(readJson(path.join(dir, 'manifest.json')).layout, FAMILY_LAYOUT, '迁移失败后 manifest 不得标成 family')

    // 权限恢复（不再注入）后重跑：必须成功且 0 差异。
    const retry = runMigrate(dir, [])
    assert.equal(retry.status, 0, `恢复写权限后重跑迁移应成功：${retry.stderr}`)
    assert.match(retry.stdout, /一致性校验通过/u, `重跑迁移应完成一致性校验：${retry.stdout}`)
    const migrated = readStore(dir)
    assert.equal(migrated.experiences.length, 4, '重跑迁移后必须 0 丢行')
    assert.equal(readJson(path.join(dir, 'manifest.json')).layout, FAMILY_LAYOUT, '重跑迁移后布局必须是 family')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(child, { recursive: true, force: true })
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// H. 锁路径被替换成普通文件
// ─────────────────────────────────────────────────────────────────────────────

test('H1 锁路径被替换成普通文件：新鲜时快速锁忙（不执行），陈旧时自动回收并写成功', () => {
  const dir = makeFamilyStore()
  try {
    const lock = `${storeFile(dir)}.lock`
    fs.rmSync(lock, { recursive: true, force: true })
    fs.writeFileSync(lock, '这不是锁目录，是一个普通文件\n', 'utf8')

    let ran = false
    const started = Date.now()
    const busy = attempt(() => withStoreLock(dir, () => { ran = true }, { waitMs: 0 }))
    const elapsed = Date.now() - started
    assert.ok(busy.error !== null, '新鲜的「锁文件」应视为有并发写者，waitMs:0 必须报锁忙而不是硬闯')
    assert.match(String(busy.error.message), /正被另一个进程写入/u, `锁忙信息应可识别：${busy.error.message}`)
    assert.equal(ran, false, '锁忙时临界区不得执行')
    assert.ok(elapsed < 2000, `waitMs:0 必须立刻返回，实际 ${elapsed}ms`)
    assert.equal(fs.existsSync(lock), true, '锁忙时不得删除别人的现场（普通文件）')
    assert.equal(readStore(dir).experiences.length, 4, '锁路径是文件时读库仍必须正常')

    // 陈旧（mtime 早于 STALE_LOCK_MS）：应被回收，写成功且不留残留。
    const ancient = new Date(Date.now() - 120000)
    fs.utimesSync(lock, ancient, ancient)
    const reclaimed = attempt(() => withStoreLock(dir, () => { ran = true }, { waitMs: 0 }))
    assert.equal(reclaimed.error, null, `陈旧锁文件必须可回收，实际：${reclaimed.error && reclaimed.error.message}`)
    assert.equal(ran, true, '回收锁文件后临界区必须执行')
    assert.equal(fs.existsSync(lock), false, '回收后锁路径（普通文件）必须被清掉')

    // 走真实写路径（exp_record）：陈旧锁文件不得阻塞写入，也不得留下 .lock/.tmp。
    fs.writeFileSync(lock, 'x', 'utf8')
    fs.utimesSync(lock, ancient, ancient)
    recordWith(dir, { intent: '陈旧锁文件后照常写经验' })
    assert.equal(fs.existsSync(lock), false, 'exp_record 完成后不得残留锁路径')
    assert.equal(readStore(dir).experiences.length, 5, '锁文件回收后写入必须落盘')
    const leftovers = []
    const walk = (rel) => {
      for (const name of fs.readdirSync(path.join(dir, rel))) {
        const childRel = rel === '' ? name : `${rel}/${name}`
        const abs = path.join(dir, childRel)
        if (fs.statSync(abs).isDirectory()) walk(childRel)
        else if (name.endsWith('.lock') || name.endsWith('.tmp')) leftovers.push(childRel)
      }
    }
    walk('')
    assert.deepEqual(leftovers, [], `写后不得残留锁/临时文件：${JSON.stringify(leftovers)}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
