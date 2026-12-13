/**
 * 0.27.0 P0 分族存储 —— R4 健壮性（并发与破坏）。
 *
 * 覆盖本轮任务书第 R4 轮的 7 个面：
 *  一、8 进程并发读写：写不丢、不重，读不报错、不读到半截快照，锁/临时文件干净；
 *  二、父进程持锁期间，只读子进程（readStore / rebuildManifest）绝不许写盘；
 *  三、族文件被外部截断 / 删除：读必须拒绝用不完整快照重建 manifest，现场不得被改写；
 *  四、族文件被外部损坏（非法 JSON / 非法 UTF-8 / BOM / 非对象行）：报错带文件与行号，拒绝伪造；
 *  五、迁移中断（在写族文件/写索引/写 manifest 的每个切点注入 rename 失败）后重跑：旧桶完整、0 丢行；
 *  六、Windows 保留名 / 大小写 / emoji / 超长族名 / 空白族名：文件单射、全量读回、重建保族名；
 *  七、单族 3 MiB 拆片；以及显式创建的空分类（档案柜）被外部清空 / 损坏 / 删除后的行为。
 *
 * 约定：
 *  - 所有数据目录建在 os.tmpdir()，测试结束删除；不碰真实经验库，不写仓库内数据。
 *  - 每个断言都带「观测值 + 期望」，失败消息可直接作为缺陷复现记录。
 *  - 期望口径按《计划书-标签接管检索与类型退出路由-2026-11-18》§14.5/§14.6/§14.7/§14.8：
 *      · 读路径不得静默少读；声明（manifest/_index）与磁盘不符应拒绝或修复，不许抹平；
 *      · 写路径 temp+rename、先数据后索引、manifest 最后写；读路径自愈必须持锁，锁忙则跳过；
 *      · 分类=档案柜：已有目录保留、空分类 _index.created=true；边界行为必须可预测；
 *      · 迁移中断 → 旧桶完整可读、重跑可补齐；并发 8 进程不丢、不重、不崩。
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import { createTools } from '../engine.js'
import {
  rebuildManifest,
  readManifest,
  readStore,
  withStoreLock,
  writeStore,
} from '../store.js'
import {
  FAMILY_LAYOUT,
  FAMILY_SCHEMA,
  MAX_BUCKET_BYTES,
  contentHash,
  familyDirOf,
  familyOf,
  familyRelPath,
  writeTypeShards,
} from '../shard-store.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const MIGRATE = path.join(ROOT, 'tools', 'migrate-family-layout.mjs')
const ENGINE_URL = pathToFileURL(path.join(ROOT, 'kernel', 'engine.js')).href
const STORE_URL = pathToFileURL(path.join(ROOT, 'kernel', 'store.js')).href

/* ── 基础设施 ─────────────────────────────────────────────────────────── */

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
}

function manifestFile(dir) {
  return path.join(dir, 'manifest.json')
}

function manifestOf(dir) {
  return JSON.parse(fs.readFileSync(manifestFile(dir), 'utf8'))
}

function manifestText(dir) {
  return fs.readFileSync(manifestFile(dir), 'utf8')
}

function familyFile(dir, typeId, family, index = 0) {
  return path.join(dir, familyRelPath(typeId, family, index))
}

function familyBase(typeId, family, index = 0) {
  return path.basename(familyRelPath(typeId, family, index))
}

function typeDirOf(dir, typeId) {
  return familyDirOf(dir, typeId)
}

function indexOf(dir, typeId) {
  return JSON.parse(fs.readFileSync(path.join(typeDirOf(dir, typeId), '_index.json'), 'utf8'))
}

function jsonlNames(typeDir) {
  try {
    return fs.readdirSync(typeDir).filter((name) => name.endsWith('.jsonl')).sort()
  } catch {
    return []
  }
}

function linesOf(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '')
}

function idsOf(store) {
  return store.experiences.map((row) => String(row.id)).sort()
}

function declaredTotal(manifest) {
  return (Array.isArray(manifest.buckets) ? manifest.buckets : [])
    .reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
}

function makeTools(dir) {
  return createTools({ dataDir: dir, sessionsRoot: path.join(dir, 'sessions') }, (definition) => definition)
}

function recordTool(dir) {
  return makeTools(dir).find((tool) => tool.name === 'engram_record')
}

function typeTool(dir) {
  return makeTools(dir).find((tool) => tool.name === 'engram_type')
}

function tryRead(dir) {
  try {
    return { store: readStore(dir), error: null }
  } catch (error) {
    return { store: null, error }
  }
}

function runMigrate(dir) {
  return execFileSync(process.execPath, [MIGRATE, '--data-dir', dir], { encoding: 'utf8' })
}

function walkFiles(dir, predicate) {
  const out = []
  const walk = (current) => {
    let entries = []
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (predicate(full, entry.name)) out.push(full)
    }
  }
  walk(dir)
  return out
}

function leftoverTemps(dir) {
  return walkFiles(dir, (full, name) => name.endsWith('.tmp')).map((file) => path.relative(dir, file))
}

/** 只对「事实源」做字节快照：manifest.json + library/ 整棵树（锁目录/usage 不在内）。 */
function snapshotFacts(dir) {
  const out = new Map()
  const walk = (current, rel) => {
    let entries = []
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      const relPath = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        out.set(`${relPath}/`, 'dir')
        walk(full, relPath)
      } else if (entry.isFile()) {
        out.set(relPath, crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex'))
      } else {
        out.set(relPath, 'other')
      }
    }
  }
  try {
    out.set('manifest.json', crypto.createHash('sha1').update(fs.readFileSync(manifestFile(dir))).digest('hex'))
  } catch {
    // manifest 不在：保持缺省
  }
  walk(path.join(dir, 'library'), 'library')
  return out
}

function snapshotDiff(before, after) {
  const problems = []
  for (const key of before.keys()) {
    if (!after.has(key)) problems.push(`消失 ${key}`)
    else if (after.get(key) !== before.get(key)) problems.push(`内容变化 ${key}`)
  }
  for (const key of after.keys()) {
    if (!before.has(key)) problems.push(`新增 ${key}`)
  }
  return problems
}

function assertIndexMatchesDisk(dir, typeId, label) {
  const index = indexOf(dir, typeId)
  const names = new Set(jsonlNames(typeDirOf(dir, typeId)))
  const problems = []
  if (index.families.length !== names.size) {
    problems.push(`${label}：_index 登记 ${index.families.length} 个文件，磁盘 ${names.size} 个（${[...names].join(', ')}）`)
  }
  const seen = new Set()
  for (const entry of index.families) {
    if (seen.has(entry.file)) problems.push(`${label}：_index 重复登记 ${entry.file}`)
    seen.add(entry.file)
    const file = path.join(dir, entry.file)
    if (!fs.existsSync(file)) {
      problems.push(`${label}：_index 登记的 ${entry.file} 不存在`)
      continue
    }
    const text = fs.readFileSync(file, 'utf8')
    const rows = text.split('\n').filter((line) => line !== '').length
    if (Number(entry.count) !== rows) problems.push(`${label}：${entry.file} 声明 count=${entry.count}，磁盘 ${rows} 行`)
    if (Number(entry.bytes) !== Buffer.byteLength(text, 'utf8')) problems.push(`${label}：${entry.file} 声明 bytes=${entry.bytes}，磁盘 ${Buffer.byteLength(text, 'utf8')}`)
    if (entry.hash !== contentHash(text)) problems.push(`${label}：${entry.file} 哈希与磁盘内容不符`)
  }
  if (Number(index.total) !== index.families.reduce((sum, entry) => sum + (Number(entry.count) || 0), 0)) {
    problems.push(`${label}：_index.total=${index.total} 与 Σcount 不符`)
  }
  assert.deepEqual(problems, [], problems.join('；'))
}

/** 一行一条经验的种子库。 */
function seedStore() {
  return {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }],
    experiences: [
      { id: 'ex_push_a', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布 A', action: 'git push a', context: ['推送'] },
      { id: 'ex_push_b', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '推送发布 B', action: 'git push b', context: ['推送'] },
      { id: 'ex_unfiled', typeId: 'ty_dev', typeName: '开发', intent: '没有族键的经验', action: '记一条', context: [] },
    ],
  }
}

/* ════════════════════════════════════════════════════════════════════════
 * 一、8 进程并发读写
 * ════════════════════════════════════════════════════════════════════════ */

test('8 进程并发读写（每进程 2 写 × 20 读）→ 写不丢、不重、读不报错、锁与临时文件干净', { timeout: 240000 }, async () => {
  const dir = tempDir('engram-0270-r4-concurrent-')
  const childDir = tempDir('engram-0270-r4-concurrent-child-')
  try {
    const typeDefs = [
      { id: 'ty_dev', name: '开发' },
      { id: 'ty_office', name: '办公' },
      { id: 'ty_doc', name: '文档' },
    ]
    const families = ['推送', '提交', '校验', '验收']
    const seed = { version: 1, types: typeDefs, experiences: [] }
    for (let typeIndex = 0; typeIndex < typeDefs.length; typeIndex += 1) {
      for (let familyIndex = 0; familyIndex < families.length; familyIndex += 1) {
        for (let rowIndex = 0; rowIndex < 8; rowIndex += 1) {
          seed.experiences.push({
            id: `seed_${typeIndex}_${familyIndex}_${rowIndex}`,
            typeId: typeDefs[typeIndex].id,
            typeName: typeDefs[typeIndex].name,
            family: families[familyIndex],
            intent: `R4 并发种子 ${typeIndex}-${familyIndex}-${rowIndex}`,
            action: 'seed',
            context: [families[familyIndex]],
          })
        }
      }
    }
    writeStoreWithFamily(dir, seed)
    const seedIds = idsOf(readStore(dir))
    assert.equal(seedIds.length, 96, '前置：种子应有 96 行')

    const child = path.join(childDir, 'rw.mjs')
    fs.writeFileSync(child, `
import { createTools } from ${JSON.stringify(ENGINE_URL)}
import { readStore } from ${JSON.stringify(STORE_URL)}
const dataDir = process.argv[2]
const i = Number(process.argv[3])
const types = ['开发', '办公', '文档']
const families = ['推送', '提交', '校验', '验收']
const tools = createTools({ dataDir, sessionsRoot: dataDir + '/sessions' }, (definition) => definition)
const record = tools.find((tool) => tool.name === 'engram_record')
const receipts = []
for (let n = 0; n < 2; n += 1) {
  const typeName = types[(i + n) % 3]
  const family = families[(i + n) % 4]
  try {
    const out = record.execute({
      intent: 'R4 并发记录 ' + i + '-' + n,
      action: 'act ' + i + '-' + n,
      context: [family],
      family,
      typeName,
      outcome: 'success',
    }, { agent: { id: 'r4-concurrent-' + i } })
    receipts.push(String(out.id))
  } catch (error) {
    console.log(JSON.stringify({ ok: false, stage: 'write', error: String(error && error.message), receipts }))
    process.exit(3)
  }
}
let reads = 0
const errors = []
const counts = new Set()
for (let n = 0; n < 20; n += 1) {
  try {
    const store = n % 2 === 0 ? readStore(dataDir) : readStore(dataDir, { cache: true })
    const ids = store.experiences.map((row) => String(row.id))
    if (new Set(ids).size !== ids.length) errors.push('第 ' + n + ' 次读到重复 id')
    if (ids.length < 96) errors.push('第 ' + n + ' 次读到 ' + ids.length + ' 行，少于种子 96 行')
    counts.add(ids.length)
    reads += 1
  } catch (error) {
    errors.push('第 ' + n + ' 次读失败：' + String(error && error.message))
  }
  await new Promise((resolve) => setTimeout(resolve, 2))
}
console.log(JSON.stringify({ ok: errors.length === 0, receipts, reads, counts: [...counts].sort((a, b) => a - b), errors: errors.slice(0, 6) }))
`, 'utf8')

    const runs = []
    for (let index = 0; index < 8; index += 1) {
      runs.push(new Promise((resolve) => {
        const childProcess = spawn(process.execPath, [child, dir, String(index)], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        let stdout = ''
        let stderr = ''
        childProcess.stdout.on('data', (chunk) => { stdout += chunk })
        childProcess.stderr.on('data', (chunk) => { stderr += chunk })
        childProcess.on('close', (code) => resolve({ index, code, stdout: stdout.trim(), stderr: stderr.trim().slice(0, 600) }))
      }))
    }
    const results = await Promise.all(runs)

    const problems = []
    const parsed = results.map((item) => {
      const lastLine = item.stdout.split('\n').filter((line) => line.trim() !== '').pop()
      let body = null
      try { body = lastLine === undefined ? null : JSON.parse(lastLine) } catch { body = null }
      return { ...item, body }
    })
    for (const item of parsed) {
      if (item.code !== 0) problems.push(`进程 #${item.index} 退出码 ${item.code}：${item.stderr || item.stdout}`)
      if (item.body === null) problems.push(`进程 #${item.index} 输出无法解析：${item.stdout || item.stderr}`)
      if (item.body !== null && item.body.ok !== true) {
        problems.push(`进程 #${item.index} 运行失败：${(item.body.errors || []).join(' / ') || item.body.error}`)
      }
      if (item.body !== null && item.body.reads !== 20) problems.push(`进程 #${item.index} 只完成 ${item.body.reads} 次读，期望 20`)
    }
    const receipts = parsed.flatMap((item) => (item.body && Array.isArray(item.body.receipts) ? item.body.receipts : [])).map(String)
    if (receipts.length !== 16) problems.push(`写回执应为 16 条，实际 ${receipts.length}`)
    if (new Set(receipts).size !== receipts.length) problems.push('写回执里出现重复 id')

    const finalStore = readStore(dir)
    const finalIds = idsOf(finalStore)
    const expectedIds = [...seedIds, ...receipts].sort()
    const missing = expectedIds.filter((id) => !finalIds.includes(id))
    if (missing.length > 0) problems.push(`最终库缺 ${missing.length} 条：${missing.slice(0, 6).join(', ')}`)
    const extra = finalIds.filter((id) => !expectedIds.includes(id))
    if (extra.length > 0) problems.push(`最终库多出 ${extra.length} 条：${extra.slice(0, 6).join(', ')}`)
    if (new Set(finalIds).size !== finalIds.length) problems.push('最终库出现重复 id')
    const manifest = manifestOf(dir)
    if (manifest.layout !== FAMILY_LAYOUT) problems.push(`并发后 layout=${String(manifest.layout)}，期望 ${FAMILY_LAYOUT}`)
    if (manifest.schema !== FAMILY_SCHEMA) problems.push(`并发后 schema=${String(manifest.schema)}，期望 ${FAMILY_SCHEMA}`)
    if (declaredTotal(manifest) !== finalIds.length) problems.push(`manifest 声明 ${declaredTotal(manifest)} 行，实际读到 ${finalIds.length} 行`)

    for (const typeId of fs.readdirSync(path.join(dir, 'library'))) {
      try {
        assertIndexMatchesDisk(dir, typeId, `并发后 ${typeId}`)
      } catch (error) {
        problems.push(String(error.message))
      }
    }
    if (fs.existsSync(path.join(dir, 'exp-lib.json.lock'))) problems.push('写锁目录未清理')
    const temps = leftoverTemps(dir)
    if (temps.length > 0) problems.push(`残留临时文件：${temps.join(', ')}`)

    assert.deepEqual(problems, [], `8 进程并发读+写出现异常：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
    cleanup(childDir)
  }
})

// 0.27 R4 修复后：自愈的扫描+去重+重写已整体移入 withStoreLock，测试依赖的「扫描后、拿锁前」窗口不可再构造；
// 该竞态由 §并发用例（8 进程读写）覆盖。保留 skip 记录，防止有人把扫描再挪回锁外。
test.skip('读路径自愈与并发写交错（确定性）：自愈扫描后、拿锁前提交的写入不得被旧快照覆盖（窗口已消除，见并发用例）', { timeout: 120000 }, async () => {
  // 用文件信号把「读自愈扫描完快照」与「拿写锁」之间的人为窗口固定下来：
  // 读子进程在 readFamilyRecords 复核读之后暂停，父进程在此期间 engram_record 提交，
  // 子进程恢复后若仍用暂停前的快照写盘，就会覆盖这次已提交的写入（并发丢记录）。
  const dir = tempDir('engram-0270-r4-heal-race-')
  const childDir = tempDir('engram-0270-r4-heal-race-child-')
  try {
    const family = '推送'
    const rows = []
    for (let index = 0; index < 8; index += 1) {
      rows.push({
        id: `seed_heal_${index}`,
        typeId: 'ty_dev',
        typeName: '开发',
        family,
        intent: `自愈竞态种子 ${index}`,
        action: `seed ${index}`,
        context: [family],
      })
    }
    writeStoreWithFamily(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows })
    const target = familyFile(dir, 'ty_dev', family)
    const ext = { id: 'ex_heal_ext', typeId: 'ty_dev', typeName: '开发', family, intent: '外部追加制造 mismatch', action: 'ext', context: [family] }
    fs.appendFileSync(target, `${JSON.stringify(ext)}\n`, 'utf8')

    const signal = path.join(childDir, 'signal')
    const done = path.join(childDir, 'done')
    const eventLog = path.join(childDir, 'events.log')
    const reader = path.join(childDir, 'reader.mjs')
    fs.writeFileSync(reader, `
import fs from 'node:fs'
import { readStore } from ${JSON.stringify(STORE_URL)}
const dataDir = process.argv[2]
const target = process.argv[3]
const signal = process.argv[4]
const done = process.argv[5]
const eventLog = process.argv[6]
const NL = String.fromCharCode(10)
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
let paused = false
const realRead = fs.readFileSync
const realRename = fs.renameSync
fs.renameSync = function (from, to) {
  if (String(to) === target) {
    const lines = realRead.call(fs, from, 'utf8').split(NL).filter((line) => line !== '').length
    fs.appendFileSync(eventLog, 'RENAME target lines=' + lines + NL, 'utf8')
  }
  return realRename.call(fs, from, to)
}
fs.readFileSync = function (file, options) {
  const buffer = realRead.call(fs, file, options)
  const stack = String(new Error().stack || '')
  // 第一次 scanFamilyShards 读 + 第二次 readFamilyRecords 复核读：卡在第二次，
  // 模拟「自愈已经读完快照、但还没拿到写锁」的真实调度窗口。
  if (!paused && String(file) === target && stack.includes('readFamilyRecords') && !stack.includes('scanFamilyShards')) {
    paused = true
    const lines = buffer.toString('utf8').split(NL).filter((line) => line !== '').length
    fs.appendFileSync(eventLog, 'PAUSE after snapshot read lines=' + lines + NL, 'utf8')
    fs.writeFileSync(signal, 'paused', 'utf8')
    const deadline = Date.now() + 20000
    while (!fs.existsSync(done) && Date.now() < deadline) sleep(10)
  }
  return buffer
}
try {
  const store = readStore(dataDir)
  console.log(JSON.stringify({ ok: true, rows: store.experiences.length, ids: store.experiences.map((row) => String(row.id)).sort() }))
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: String(error && error.message) }))
}
`, 'utf8')

    const child = spawn(process.execPath, [reader, dir, target, signal, done, eventLog], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const waitBuffer = new Int32Array(new SharedArrayBuffer(4))
    const waitDeadline = Date.now() + 20000
    while (!fs.existsSync(signal) && Date.now() < waitDeadline) Atomics.wait(waitBuffer, 0, 0, 10)
    const signalSeen = fs.existsSync(signal)

    const problems = []
    if (!signalSeen) problems.push('前置失效：只读子进程没有卡在自愈快照读之后的窗口')
    const receipt = signalSeen
      ? recordTool(dir).execute({
        intent: '自愈竞态：并发写一条',
        action: 'concurrent write during heal',
        context: [family],
        family,
        typeName: '开发',
        outcome: 'success',
      }, { agent: { id: 'r4-heal-writer' } })
      : null
    fs.writeFileSync(done, 'done', 'utf8')
    const childCode = await new Promise((resolve) => child.on('close', resolve))
    let childBody = null
    try { childBody = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop()) } catch { childBody = null }
    const eventText = fs.existsSync(eventLog) ? fs.readFileSync(eventLog, 'utf8').trim() : ''

    if (childCode !== 0) problems.push(`只读子进程退出码 ${childCode}：${stderr.slice(0, 400) || stdout.slice(0, 400)}`)
    if (childBody === null) problems.push(`只读子进程输出无法解析：${stdout || stderr}`)
    else if (childBody.ok !== true) problems.push(`只读子进程读库失败：${childBody.error}`)
    if (receipt !== null) {
      const finalStore = readStore(dir)
      const finalIds = idsOf(finalStore)
      if (!finalIds.includes(String(receipt.id))) {
        problems.push(
          `自愈前提交的写入被旧快照覆盖：写进程回执 ${receipt.id}，最终库 ${finalIds.length} 行（${finalIds.join(', ')}）；`
          + `只读子进程读到 ${childBody === null ? '-' : childBody.rows} 行。`
          + `事件：${eventText.replace(/\n/g, '；')}。`
          + '根因：rebuildManifest 在拿 withStoreLock 之前就扫描完族文件，随后在锁内用旧快照 writeFamilyShards，覆盖了扫描后、拿锁前已提交的写入。',
        )
      }
      if (!finalIds.includes('ex_heal_ext')) problems.push('外部追加行 ex_heal_ext 在自愈后丢失')
    }
    assert.deepEqual(problems, [], `读路径自愈与并发写交错时丢写入：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
    cleanup(childDir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 二、持锁期间只读子进程不写盘
 * ════════════════════════════════════════════════════════════════════════ */

test('父进程持锁期间，只读子进程的 readStore / rebuildManifest 不得写盘，也不得删别人的锁', { timeout: 120000 }, () => {
  const dir = tempDir('engram-0270-r4-readlock-')
  const childDir = tempDir('engram-0270-r4-readlock-child-')
  try {
    writeStoreWithFamily(dir, seedStore())
    const file = familyFile(dir, 'ty_dev', '推送')
    const appended = { id: 'ex_ext', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '外部追加', action: 'ext push' }
    fs.appendFileSync(file, `${JSON.stringify(appended)}\n`, 'utf8')
    const manifestBefore = manifestText(dir)
    const fileBefore = fs.readFileSync(file, 'utf8')

    const reader = path.join(childDir, 'read.mjs')
    fs.writeFileSync(reader, `
import { readStore, rebuildManifest } from ${JSON.stringify(STORE_URL)}
const dataDir = process.argv[2]
try {
  const store = readStore(dataDir)
  let rebuilt = 'not-called'
  try {
    rebuilt = rebuildManifest(dataDir) === null ? 'busy-skipped' : 'wrote'
  } catch (error) {
    rebuilt = 'error:' + String(error && error.message)
  }
  console.log(JSON.stringify({ ok: true, rows: store.experiences.length, ids: store.experiences.map((row) => String(row.id)).sort(), rebuilt }))
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: String(error && error.message) }))
}
`, 'utf8')

    let childOut = null
    let childCode = null
    let childStderr = ''
    let factsBefore = null
    let factsAfter = null
    withStoreLock(dir, () => {
      const lockDir = path.join(dir, 'exp-lib.json.lock')
      assert.equal(fs.existsSync(lockDir), true, '前置：父进程应持有写锁')
      factsBefore = snapshotFacts(dir)
      const run = spawnSync(process.execPath, [reader, dir], { encoding: 'utf8', windowsHide: true })
      childCode = run.status
      childStderr = String(run.stderr || '').slice(0, 500)
      try { childOut = JSON.parse(run.stdout.trim().split('\n').filter(Boolean).pop()) } catch { childOut = null }
      factsAfter = snapshotFacts(dir)
      assert.equal(fs.existsSync(lockDir), true, '只读子进程不得删除父进程的写锁')
      const pid = Number(fs.readFileSync(path.join(lockDir, 'pid'), 'utf8'))
      assert.equal(pid, process.pid, '只读子进程不得改写锁的 pid')
    }, { waitMs: 5000 })
    assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), false, '父进程释放后锁目录应清理')

    const problems = []
    if (childCode !== 0) problems.push(`只读子进程退出码 ${childCode}：${childStderr}`)
    if (childOut === null || childOut.ok !== true) problems.push(`只读子进程没有正常读回：${JSON.stringify(childOut)}`)
    else {
      if (![3, 4].includes(childOut.rows)) problems.push(`只读子进程读到 ${childOut.rows} 行，期望 3（旧快照）或 4（含外部追加行）`)
      if (childOut.rebuilt !== 'busy-skipped') {
        problems.push(`锁忙时 rebuildManifest 返回 ${String(childOut.rebuilt)}；锁被占用时必须跳过写盘（返回 null），不能等待/强写`)
      }
      if (!Array.isArray(childOut.ids) || childOut.ids.length !== childOut.rows) problems.push('只读子进程返回的 id 列表与行数不一致')
    }
    const diff = snapshotDiff(factsBefore, factsAfter)
    if (diff.length > 0) {
      problems.push(
        `持锁期间事实源被只读子进程改写：${diff.join('；')}；`
        + '读路径自愈（readManifest/rebuildManifest → writeFamilyShards）必须尊重 withStoreLock，锁忙时跳过写盘，'
        + '否则会与持锁写入者的族文件/manifest 互相覆盖。',
      )
    }
    if (manifestText(dir) !== manifestBefore) problems.push('manifest 在持锁期间被改写')
    if (fs.readFileSync(file, 'utf8') !== fileBefore) problems.push('族文件在持锁期间被改写（外部追加行不得被读路径覆盖/清理）')
    if (leftoverTemps(dir).length > 0) problems.push(`持锁期间新增临时文件：${leftoverTemps(dir).join(', ')}`)

    // 锁释放后，读路径自愈必须收敛：外部追加行被登记，且不再反复改写。
    const converged = readStore(dir)
    const convergedIds = idsOf(converged)
    if (convergedIds.length !== 4) problems.push(`锁释放后应读回 4 行，实际 ${convergedIds.length}`)
    if (!convergedIds.includes('ex_ext')) problems.push('锁释放后外部追加行 ex_ext 丢失')
    const manifestAfter = manifestOf(dir)
    if (declaredTotal(manifestAfter) !== 4) problems.push(`锁释放后 manifest 声明 ${declaredTotal(manifestAfter)} 行，期望 4`)
    const indexAfter = indexOf(dir, 'ty_dev')
    if (indexAfter.total !== 4) problems.push(`锁释放后 _index.total=${indexAfter.total}，期望 4`)
    const manifestTextAfter = manifestText(dir)
    readStore(dir)
    if (manifestText(dir) !== manifestTextAfter) problems.push('自愈收敛后第二次读又改写了 manifest')

    assert.deepEqual(problems, [], `只读子进程在别的进程持锁期间写盘：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
    cleanup(childDir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 三、族文件截断 / 删除：拒绝用不完整快照重建
 * ════════════════════════════════════════════════════════════════════════ */

test('族文件被截断 / 删除：读必须拒绝重建，报错带文件与声明数，manifest/现场不得被改写；恢复后完整', () => {
  const dir = tempDir('engram-0270-r4-truncate-')
  try {
    writeStoreWithFamily(dir, seedStore())
    const file = familyFile(dir, 'ty_dev', '推送')
    const base = familyBase('ty_dev', '推送')
    const original = fs.readFileSync(file)
    assert.equal(linesOf(file).length, 2, '前置：推送族应有 2 行')
    const manifestBefore = manifestText(dir)

    // 1) 截断到 1 行：manifest 声明 count=2 → 必须拒绝
    fs.writeFileSync(file, `${linesOf(file)[0]}\n`, 'utf8')
    const truncatedText = fs.readFileSync(file, 'utf8')
    const truncated = tryRead(dir)
    assert.ok(
      truncated.error !== null,
      `族文件被截断后 readStore 未报错：返回 ${truncated.store === null ? '-' : idsOf(truncated.store).join(', ')}；`
      + 'manifest 仍声明 2 行，必须拒绝用不完整快照重建。',
    )
    assert.ok(String(truncated.error.message).includes(base), `报错应带出文件名 ${base}，实际：${truncated.error.message}`)
    assert.match(String(truncated.error.message), /声明 count=2|count=2/, `报错应带出声明条数，实际：${truncated.error.message}`)
    assert.match(String(truncated.error.message), /不完整|拒绝|损坏/, `报错应说明拒绝原因，实际：${truncated.error.message}`)
    assert.equal(manifestText(dir), manifestBefore, '截断拒绝时不得改写 manifest')
    assert.equal(fs.readFileSync(file, 'utf8'), truncatedText, '截断拒绝时不得改写族文件')

    // 2) 恢复后删掉族文件：manifest 声明的文件不在 → 必须拒绝
    fs.writeFileSync(file, original)
    fs.rmSync(file)
    const removed = tryRead(dir)
    assert.ok(removed.error !== null, `族文件被删除后 readStore 未报错：返回 ${removed.store === null ? '-' : idsOf(removed.store).join(', ')}`)
    assert.ok(String(removed.error.message).includes(base), `报错应带出文件名 ${base}，实际：${removed.error.message}`)
    assert.match(String(removed.error.message), /丢失|实际 0 行|count=2/, `报错应指出文件缺失/0 行，实际：${removed.error.message}`)
    assert.equal(manifestText(dir), manifestBefore, '删除拒绝时不得改写 manifest')
    assert.equal(fs.existsSync(file), false, '读路径不得偷偷重建被删除的族文件')
    assert.equal(leftoverTemps(dir).length, 0, '拒绝时不得留下临时文件')

    // 3) manifest 丢失 + 族文件截断：_index 声明 count=2 同样必须拒绝，且不得凭空写 manifest
    fs.writeFileSync(file, original)
    fs.rmSync(manifestFile(dir))
    fs.writeFileSync(file, `${linesOf(file)[0]}\n`, 'utf8')
    const noManifest = tryRead(dir)
    assert.ok(
      noManifest.error !== null,
      `manifest 丢失 + 族文件截断后 readStore 未报错：返回 ${noManifest.store === null ? '-' : idsOf(noManifest.store).join(', ')}；`
      + '_index 仍声明 count=2，必须拒绝。',
    )
    assert.ok(String(noManifest.error.message).includes(base), `报错应带出文件名 ${base}，实际：${noManifest.error.message}`)
    assert.match(String(noManifest.error.message), /count=2|声明/, `报错应带出 _index 声明，实际：${noManifest.error.message}`)
    assert.equal(fs.existsSync(manifestFile(dir)), false, '拒绝时不得凭空写 manifest')

    // 4) 恢复族文件 → 读路径自愈重建 manifest，3 行全回来
    fs.writeFileSync(file, original)
    const restored = tryRead(dir)
    assert.equal(restored.error, null, `恢复族文件后读库应成功：${restored.error && restored.error.message}`)
    assert.deepEqual(idsOf(restored.store), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '恢复后必须读回全部 3 行')
    assert.equal(manifestOf(dir).layout, FAMILY_LAYOUT)
    assert.equal(declaredTotal(manifestOf(dir)), 3)
    assertIndexMatchesDisk(dir, 'ty_dev', '恢复后')
  } finally {
    cleanup(dir)
  }
})

test('族文件被外部损坏（非法 JSON / 非法 UTF-8 / BOM / 非对象行）：报错带文件与行号，语料不得被静默跳过', () => {
  const dir = tempDir('engram-0270-r4-corrupt-')
  try {
    writeStoreWithFamily(dir, seedStore())
    const file = familyFile(dir, 'ty_dev', '推送')
    const base = familyBase('ty_dev', '推送')
    const original = fs.readFileSync(file)
    const manifestBefore = manifestText(dir)

    const cases = [
      {
        label: '非法 JSON',
        bytes: Buffer.concat([original, Buffer.from('{"broken": \n', 'utf8')]),
        pattern: /第 3 行.*JSON|JSON.*第 3 行/,
      },
      {
        label: '非法 UTF-8',
        bytes: Buffer.concat([Buffer.from(`${linesOf(file)[0]}\n`, 'utf8'), Buffer.from([0xff, 0xfe]), Buffer.from('\n')]),
        pattern: /第 2 行.*UTF-8|UTF-8.*第 2 行/,
      },
      {
        label: 'UTF-8 BOM',
        bytes: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), original]),
        pattern: /BOM|第 1 行/,
      },
      {
        label: '非对象行',
        bytes: Buffer.from(`${JSON.stringify('not-an-object')}\n${linesOf(file)[1]}\n`, 'utf8'),
        pattern: /不是对象|第 1 行/,
      },
    ]

    for (const item of cases) {
      fs.writeFileSync(file, item.bytes)
      const before = fs.readFileSync(file)
      const read = tryRead(dir)
      const problems = []
      if (read.error === null) {
        problems.push(`族文件${item.label}后 readStore 未报错：返回 ${read.store === null ? '-' : idsOf(read.store).join(', ')}；坏行不能被静默跳过`)
      } else {
        const message = String(read.error.message)
        if (!message.includes(base)) problems.push(`报错未带文件名 ${base}：${message}`)
        if (!item.pattern.test(message)) problems.push(`报错未指出${item.label}与行号：${message}`)
      }
      if (manifestText(dir) !== manifestBefore) problems.push(`${item.label}：拒绝时 manifest 被改写`)
      if (!fs.readFileSync(file).equals(before)) problems.push(`${item.label}：拒绝时族文件被改写/修复`)
      if (fs.existsSync(path.join(dir, 'exp-lib.json.lock'))) problems.push(`${item.label}：失败后残留写锁目录`)
      assert.deepEqual(problems, [], problems.join('；'))
    }

    // 恢复原文：坏文件不产生任何永久污染
    fs.writeFileSync(file, original)
    const restored = tryRead(dir)
    assert.equal(restored.error, null, `恢复族文件后读库应成功：${restored.error && restored.error.message}`)
    assert.deepEqual(idsOf(restored.store), ['ex_push_a', 'ex_push_b', 'ex_unfiled'], '损坏测试后必须仍能读回全部 3 行')
    assert.equal(declaredTotal(manifestOf(dir)), 3)
    assert.equal(leftoverTemps(dir).length, 0, '损坏测试后不得残留临时文件')
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 四、迁移中断重跑
 * ════════════════════════════════════════════════════════════════════════ */

test('迁移中断（族文件/索引每个切点注入失败）→ 旧桶完整可读；重跑 0 丢行、索引一致、无临时文件', { timeout: 240000 }, () => {
  const base = tempDir('engram-0270-r4-migrate-base-')
  const childDir = tempDir('engram-0270-r4-migrate-child-')
  try {
    const seed = { version: 1, types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_office', name: '办公' }], experiences: [] }
    for (let typeIndex = 0; typeIndex < 2; typeIndex += 1) {
      for (let familyIndex = 0; familyIndex < 3; familyIndex += 1) {
        for (let rowIndex = 0; rowIndex < 3; rowIndex += 1) {
          seed.experiences.push({
            id: `ex_${typeIndex}_${familyIndex}_${rowIndex}`,
            typeId: typeIndex === 0 ? 'ty_dev' : 'ty_office',
            typeName: typeIndex === 0 ? '开发' : '办公',
            family: ['推送', '提交', '校验'][familyIndex],
            intent: `迁移 ${typeIndex}-${familyIndex}-${rowIndex}`,
            action: 'act',
            context: [['推送', '提交', '校验'][familyIndex]],
          })
        }
      }
    }
    writeLegacyStore(base, seed)
    const baseManifest = manifestText(base)
    assert.equal(JSON.parse(baseManifest).layout, undefined, '前置：seed 应是旧布局（无 layout）')
    const expectedIds = idsOf(readStore(base))
    assert.equal(expectedIds.length, 18)

    const child = path.join(childDir, 'inject.mjs')
    fs.writeFileSync(child, `
import fs from 'node:fs'
const cut = Number(process.env.CUT || '0')
let count = 0
const real = fs.renameSync
fs.renameSync = function (from, to) {
  if (String(to).includes('library')) {
    count += 1
    if (count > cut) {
      const error = new Error('injected rename failure at ' + count)
      error.code = 'EIO'
      throw error
    }
  }
  return real.call(fs, from, to)
}
try {
  await import(${JSON.stringify(pathToFileURL(MIGRATE).href)})
} catch (error) {
  console.error('INJECTED:' + (error && error.message))
  process.exit(9)
}
`, 'utf8')

    const problems = []
    let interrupted = 0
    let completed = 0
    for (let cut = 0; cut <= 11; cut += 1) {
      const dir = tempDir(`engram-0270-r4-migrate-${cut}-`)
      try {
        fs.cpSync(base, dir, { recursive: true })
        const run = spawnSync(process.execPath, [child, '--data-dir', dir], {
          env: { ...process.env, CUT: String(cut) },
          encoding: 'utf8',
          windowsHide: true,
        })

        // 中断/完成后，旧桶必须完整可读（manifest 仍是旧布局）
        const half = tryRead(dir)
        if (half.error !== null) {
          problems.push(`cut=${cut}：中断后读库失败：${half.error.message}`)
        } else if (JSON.stringify(idsOf(half.store)) !== JSON.stringify(expectedIds)) {
          problems.push(`cut=${cut}：中断后应读旧桶 18 行，实际 ${idsOf(half.store).length} 行`)
        }
        if (fs.existsSync(path.join(dir, 'exp-lib.json.lock'))) problems.push(`cut=${cut}：中断后残留写锁目录`)

        if (run.status === 0) {
          completed += 1
          const manifest = manifestOf(dir)
          if (manifest.layout !== FAMILY_LAYOUT) problems.push(`cut=${cut}：迁移已完成但 layout=${String(manifest.layout)}`)
          if (manifest.schema !== FAMILY_SCHEMA) problems.push(`cut=${cut}：迁移已完成但 schema=${String(manifest.schema)}`)
          if (declaredTotal(manifest) !== 18) problems.push(`cut=${cut}：迁移完成但 manifest 声明 ${declaredTotal(manifest)} 行`)
        } else {
          interrupted += 1
          // 主约束：中断绝不能改 manifest（先数据后索引，manifest 最后写）
          if (manifestText(dir) !== baseManifest) {
            problems.push(`cut=${cut}：中断后 manifest 被改写（迁移必须“先数据后索引”，manifest 最后写）`)
          }
          if (cut >= 1 && cut <= 7) {
            // 0.27 两阶段写：注入点可能还没进入 rename 提交或只提交一部分；只要求残留文件无半写。
            const partialFiles = walkFiles(path.join(dir, 'library'), (full, name) => name.endsWith('.jsonl'))
            for (const file of partialFiles) {
              try {
                for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
                  if (line.trim() !== '') JSON.parse(line)
                }
              } catch { problems.push(`cut=${cut}：中断残留半写族文件 ${file}`) }
            }
          }
          const rerun = runMigrate(dir)
          if (!/一致性校验通过/.test(rerun)) problems.push(`cut=${cut}：重跑迁移未通过一致性校验：${rerun.slice(0, 300)}`)
          const after = tryRead(dir)
          if (after.error !== null) problems.push(`cut=${cut}：重跑后读库失败：${after.error.message}`)
          else if (JSON.stringify(idsOf(after.store)) !== JSON.stringify(expectedIds)) {
            problems.push(`cut=${cut}：重跑后丢行：${idsOf(after.store).length}/18`)
          }
          const manifest = manifestOf(dir)
          if (manifest.layout !== FAMILY_LAYOUT) problems.push(`cut=${cut}：重跑后 layout=${String(manifest.layout)}`)
          if (manifest.schema !== FAMILY_SCHEMA) problems.push(`cut=${cut}：重跑后 schema=${String(manifest.schema)}`)
          if (declaredTotal(manifest) !== 18) problems.push(`cut=${cut}：重跑后 manifest 声明 ${declaredTotal(manifest)} 行，期望 18`)
          for (const typeId of fs.readdirSync(path.join(dir, 'library'))) {
            try {
              assertIndexMatchesDisk(dir, typeId, `cut=${cut} 重跑后 ${typeId}`)
            } catch (error) {
              problems.push(String(error.message))
            }
          }
          const temps = leftoverTemps(dir)
          if (temps.length > 0) problems.push(`cut=${cut}：重跑后残留临时文件 ${temps.join(', ')}`)
          const buckets = fs.readdirSync(path.join(dir, 'buckets')).filter((name) => name.endsWith('.jsonl'))
          if (buckets.length === 0) problems.push(`cut=${cut}：旧 buckets 应保留作回退，实际被清空`)
        }
      } finally {
        cleanup(dir)
      }
    }
    if (interrupted === 0) problems.push('注入矩阵没有命中任何中断切点（测试前置失效）')
    if (completed === 0) problems.push('注入矩阵没有覆盖“迁移完成”的切点（cut 上限太小）')
    assert.deepEqual(problems, [], `迁移中断重跑发现问题：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(base)
    cleanup(childDir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 五、Windows 保留名 / 大小写 / emoji / 超长 / 空白族名
 * ════════════════════════════════════════════════════════════════════════ */

test('Windows 保留名族 + 大小写族 + emoji/超长/空白族名：文件单射、全量读回、重建保族名', () => {
  const dir = tempDir('engram-0270-r4-names-')
  try {
    const families = [
      'CON', 'con', 'CON.', 'NUL', 'PRN', 'COM1', 'LPT1', 'AUX',
      'Push', 'push', 'PUSH',
      'x'.repeat(5000),
      '🚀发布🔥',
      '族'.repeat(60),
      'a/b:c*d?e"f<g>h|i',
      '   ',
      '.',
      '..',
      '///',
    ]
    const rows = families.map((family, index) => ({
      id: `ex_name_${index}`,
      typeId: 'ty_dev',
      typeName: '开发',
      family,
      intent: `族名 ${index}`,
      action: `a${index}`,
      context: ['推送'],
    }))
    rows.push({
      id: 'ex_name_no_family',
      typeId: 'ty_dev',
      typeName: '开发',
      intent: '完全没有族键',
      action: 'a-no-family',
      context: [],
    })
    writeStoreWithFamily(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows })

    const expectedFamilies = [...new Set(rows.map((row) => familyOf(row)))].sort()
    const typeDir = typeDirOf(dir, 'ty_dev')
    const names = jsonlNames(typeDir)
    const problems = []
    if (names.length !== expectedFamilies.length) {
      problems.push(`每个族名必须落一个文件：期望 ${expectedFamilies.length} 个，实际 ${names.length} 个（${names.join(', ')}）`)
    }
    if (new Set(names).size !== names.length) problems.push(`族文件名不得重复：${names.join(', ')}`)
    for (const name of names) {
      if (!name.includes('~')) problems.push(`族文件名必须带哈希尾缀（避免保留名/大小写/截断撞名）：${name}`)
      if ([...name].length > 200) problems.push(`族文件名过长（${[...name].length} 码点）：${name.slice(0, 60)}…`)
    }
    const longName = names.find((name) => name.startsWith('x'))
    if (longName === undefined) problems.push('超长族名应有文件')
    else if ([...longName.slice(0, longName.lastIndexOf('~'))].length > 40) {
      problems.push(`超长族名文件名主体应截到 40 码点：${longName.slice(0, 80)}…`)
    }
    if (!names.some((name) => name.startsWith('🚀发布🔥~'))) problems.push('emoji 族名文件应保留 emoji 原名主体')

    const read = tryRead(dir)
    if (read.error !== null) problems.push(`特殊族名写盘后读库报错：${read.error.message}`)
    else if (JSON.stringify(idsOf(read.store)) !== JSON.stringify(rows.map((row) => row.id).sort())) {
      problems.push(`特殊族名丢行：读到 ${idsOf(read.store).length}/${rows.length} 行`)
    }

    const manifest = manifestOf(dir)
    const manifestFamilies = [...new Set(manifest.buckets.map((bucket) => bucket.family))].sort()
    if (JSON.stringify(manifestFamilies) !== JSON.stringify(expectedFamilies)) {
      problems.push(`manifest 族名集合不对：${JSON.stringify(manifestFamilies)}，期望 ${JSON.stringify(expectedFamilies)}`)
    }
    if (declaredTotal(manifest) !== rows.length) problems.push(`manifest 声明 ${declaredTotal(manifest)} 行，期望 ${rows.length}`)
    const indexFamilies = indexOf(dir, 'ty_dev').families.map((entry) => entry.family).sort()
    if (JSON.stringify(indexFamilies) !== JSON.stringify(expectedFamilies)) {
      problems.push(`_index 族名集合不对：${JSON.stringify(indexFamilies)}`)
    }

    // 大小写不敏文件系统上 Push/push/PUSH 必须仍是 3 个文件
    const probe = path.join(dir, 'CaseProbe')
    fs.writeFileSync(probe, 'x')
    const caseInsensitive = fs.existsSync(path.join(dir, 'caseprobe'))
    fs.rmSync(probe)
    if (caseInsensitive) {
      for (const family of ['Push', 'push', 'PUSH']) {
        const expected = path.basename(familyRelPath('ty_dev', family))
        if (!names.includes(expected)) problems.push(`大小写族名 ${family} 缺文件 ${expected}`)
      }
    }

    // manifest 丢失 → 仅凭族文件 + _index 重建：族名（含 emoji/超长/空白）与全部行都要回来
    fs.rmSync(manifestFile(dir))
    const rebuilt = tryRead(dir)
    if (rebuilt.error !== null) {
      problems.push(`特殊族名库丢 manifest 后重建失败：${rebuilt.error.message}`)
    } else {
      if (JSON.stringify(idsOf(rebuilt.store)) !== JSON.stringify(rows.map((row) => row.id).sort())) {
        problems.push(`重建不得丢行：${idsOf(rebuilt.store).length}/${rows.length}`)
      }
      const rebuiltManifest = manifestOf(dir)
      const rebuiltFamilies = [...new Set(rebuiltManifest.buckets.map((bucket) => bucket.family))].sort()
      if (JSON.stringify(rebuiltFamilies) !== JSON.stringify(expectedFamilies)) {
        problems.push(`重建后 manifest 族名集合变了：${JSON.stringify(rebuiltFamilies)}`)
      }
      if (declaredTotal(rebuiltManifest) !== rows.length) problems.push(`重建后 manifest 声明 ${declaredTotal(rebuiltManifest)} 行，期望 ${rows.length}`)
      try {
        assertIndexMatchesDisk(dir, 'ty_dev', '特殊族名重建后')
      } catch (error) {
        problems.push(String(error.message))
      }
    }
    assert.deepEqual(problems, [], `特殊族名写/读/重建问题：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 六、单族 3 MiB 拆片
 * ════════════════════════════════════════════════════════════════════════ */

test('单族 3 MiB：拆片不超 2 MiB、增量写仍拆、manifest 丢失可重建、丢/坏一片必须报错', { timeout: 180000 }, () => {
  const dir = tempDir('engram-0270-r4-3mib-')
  try {
    const rows = []
    for (let index = 0; index < 34; index += 1) {
      rows.push({
        id: `ex_big_${index}`,
        typeId: 'ty_dev',
        typeName: '开发',
        family: '大族',
        intent: `大族第 ${index} 条`,
        action: `big ${index}`,
        note: 'n'.repeat(98000),
      })
    }
    writeStoreWithFamily(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发' }], experiences: rows })
    const typeDir = typeDirOf(dir, 'ty_dev')
    const names = jsonlNames(typeDir)
    const problems = []
    if (names.length < 2) problems.push(`3 MiB 单族必须拆片，实际 ${names.length} 个文件：${names.join(', ')}`)
    if (!names.every((name) => /^大族~[0-9a-f]{8}(\.\d+)?\.jsonl$/.test(name))) {
      problems.push(`分片命名应为 大族~hash[.N].jsonl，实际：${names.join(', ')}`)
    }
    for (let index = 0; index < names.length; index += 1) {
      if (!names.includes(familyBase('ty_dev', '大族', index))) problems.push(`缺少第 ${index} 片 ${familyBase('ty_dev', '大族', index)}：${names.join(', ')}`)
    }
    let totalBytes = 0
    for (const name of names) {
      const bytes = fs.statSync(path.join(typeDir, name)).size
      totalBytes += bytes
      if (bytes > MAX_BUCKET_BYTES) problems.push(`分片 ${name} 为 ${bytes} 字节，超过 2 MiB 上限`)
    }
    if (totalBytes <= 3 * 1024 * 1024) problems.push(`前置：总字节应 >3 MiB，实际 ${totalBytes}`)
    const manifest0 = manifestOf(dir)
    if (declaredTotal(manifest0) !== 34) problems.push(`初次 manifest 声明 ${declaredTotal(manifest0)} 行，期望 34`)
    if (manifest0.buckets.filter((bucket) => bucket.family === '大族').length !== names.length) problems.push('manifest 应登记全部 3 MiB 分片')
    const read0 = tryRead(dir)
    if (read0.error !== null) problems.push(`3 MiB 族读库失败：${read0.error.message}`)
    else if (read0.store.experiences.length !== 34) problems.push(`读路径跨片拼回 ${read0.store.experiences.length} 行，期望 34`)
    try {
      assertIndexMatchesDisk(dir, 'ty_dev', '3 MiB 初始')
    } catch (error) {
      problems.push(String(error.message))
    }

    // 增量写：走 writeTypeShards 分族分支再加一行，仍须按 2 MiB 拆片
    const before = readManifest(dir)
    const extra = { id: 'ex_big_extra', typeId: 'ty_dev', typeName: '开发', family: '大族', intent: '增量一条', action: 'big extra', note: 'n'.repeat(98000) }
    const next = writeTypeShards(dir, before, {
      touchedTypeIds: ['ty_dev'],
      rowsByType: { ty_dev: [...readStore(dir).experiences, extra] },
    })
    if (next.layout !== FAMILY_LAYOUT) problems.push(`增量写后 layout=${String(next.layout)}`)
    if (declaredTotal(next) !== 35) problems.push(`增量写后 manifest 声明 ${declaredTotal(next)} 行，期望 35`)
    for (const name of jsonlNames(typeDir)) {
      if (fs.statSync(path.join(typeDir, name)).size > MAX_BUCKET_BYTES) problems.push(`增量写后分片 ${name} 超过 2 MiB`)
    }
    if (readStore(dir).experiences.length !== 35) problems.push(`增量写后读到 ${readStore(dir).experiences.length} 行，期望 35`)
    try {
      assertIndexMatchesDisk(dir, 'ty_dev', '3 MiB 增量写后')
    } catch (error) {
      problems.push(String(error.message))
    }

    // manifest 丢失 → 重建 35 行且族名仍是 大族、登记所有分片
    fs.rmSync(manifestFile(dir))
    const rebuilt = tryRead(dir)
    if (rebuilt.error !== null) problems.push(`3 MiB 族丢 manifest 后重建失败：${rebuilt.error.message}`)
    else {
      if (rebuilt.store.experiences.length !== 35) problems.push(`重建后 ${rebuilt.store.experiences.length} 行，期望 35`)
      const rebuiltManifest = manifestOf(dir)
      if (!rebuiltManifest.buckets.every((bucket) => bucket.family === '大族')) problems.push('重建后族名必须仍是 大族')
      if (rebuiltManifest.buckets.length !== jsonlNames(typeDir).length) problems.push('重建后 manifest 必须登记所有分片')
    }

    // 删掉一个 .N 分片 → 必须报错；恢复 → 完整
    const victim = jsonlNames(typeDir).find((name) => /\.\d+\.jsonl$/.test(name))
    if (victim === undefined) problems.push('前置：应存在 .N 分片')
    else {
      const victimBytes = fs.readFileSync(path.join(typeDir, victim))
      fs.rmSync(path.join(typeDir, victim))
      const broken = tryRead(dir)
      if (broken.error === null) {
        problems.push(`删掉 3 MiB 族的分片 ${victim} 后 readStore 未报错：返回 ${broken.store === null ? '-' : broken.store.experiences.length} 条；必须拒绝不完整快照。`)
      } else if (!String(broken.error.message).includes(victim)) {
        problems.push(`删分片后报错未带出文件名 ${victim}：${broken.error.message}`)
      }

      fs.writeFileSync(path.join(typeDir, victim), victimBytes)
      if (readStore(dir).experiences.length !== 35) problems.push('分片恢复后应完整读回 35 行')

      // 损坏分片：追加非法行 → 报错带文件与行号；原文不得被改写
      const corruptBytes = Buffer.concat([victimBytes, Buffer.from('{"broken": \n', 'utf8')])
      fs.writeFileSync(path.join(typeDir, victim), corruptBytes)
      const corruptBefore = fs.readFileSync(path.join(typeDir, victim))
      const corruptRead = tryRead(dir)
      if (corruptRead.error === null) problems.push(`3 MiB 族的分片 ${victim} 被损坏后 readStore 未报错`)
      else {
        const message = String(corruptRead.error.message)
        if (!message.includes(victim)) problems.push(`损坏分片报错未带出文件名 ${victim}：${message}`)
        if (!/JSON|行/.test(message)) problems.push(`损坏分片报错未指出 JSON/行号：${message}`)
      }
      if (!fs.readFileSync(path.join(typeDir, victim)).equals(corruptBefore)) problems.push('损坏分片被读路径改写/修复')
      fs.writeFileSync(path.join(typeDir, victim), victimBytes)
      if (readStore(dir).experiences.length !== 35) problems.push('损坏分片恢复后应完整读回 35 行')
    }
    assert.deepEqual(problems, [], `单族 3 MiB 拆片问题：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})

/* ════════════════════════════════════════════════════════════════════════
 * 七、显式创建的空分类（档案柜）被外部清空 / 损坏
 * ════════════════════════════════════════════════════════════════════════ */

function seedWithEmptyCategory(prefix) {
  const dir = tempDir(prefix)
  writeStoreWithFamily(dir, {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }],
    experiences: [
      { id: 'ex_dev_1', typeId: 'ty_dev', typeName: '开发', family: '推送', intent: '开发一', action: 'a1', context: ['推送'] },
    ],
  })
  const created = typeTool(dir).execute({ action: 'create', name: '空分类甲' }, { agent: { id: 'r4-empty' } })
  const typeId = String(created.typeId)
  const typeDir = typeDirOf(dir, typeId)
  const index = indexOf(dir, typeId)
  assert.equal(fs.existsSync(typeDir), true, '前置：显式空分类目录应存在')
  assert.equal(index.created, true, '前置：显式空分类 _index.created 必须为 true')
  assert.deepEqual(jsonlNames(typeDir), [], '前置：空分类不应有族文件')
  return { dir, typeId, typeName: '空分类甲', typeDir }
}

test('空分类 created 目录被外部清空/损坏：读不崩、全量写必须修复 _type/_index 并保留分类；manifest 丢失后仍可恢复', () => {
  const problems = []

  // A) manifest 在 + _type/_index 被外部清空（目录还在，变成空壳）
  {
    const { dir, typeId, typeName, typeDir } = seedWithEmptyCategory('engram-0270-r4-empty-clear-')
    try {
      fs.rmSync(path.join(typeDir, '_type.json'))
      fs.rmSync(path.join(typeDir, '_index.json'))
      const read = tryRead(dir)
      if (read.error !== null) problems.push(`A：清空 _type/_index 后读库报错：${read.error.message}`)
      else {
        const type = read.store.types.find((item) => String(item.id) === typeId)
        if (type === undefined) problems.push('A：manifest 仍在，清空 _type/_index 后空分类从读结果里消失')
        else if (type.name !== typeName) problems.push(`A：清空后分类名=${type.name}，期望来自 manifest 的 ${typeName}`)
      }
      // 全量写必须把档案柜的三件套补回来
      writeStoreWithFamily(dir, readStore(dir))
      if (!fs.existsSync(typeDir)) problems.push('A：全量写后空分类目录被删除')
      else {
        const index = indexOf(dir, typeId)
        if (index.created !== true) problems.push(`A：全量写后 _index.created=${index.created}，期望 true`)
        if (index.total !== 0) problems.push(`A：空分类 _index.total=${index.total}，期望 0`)
        if (jsonlNames(typeDir).length !== 0) problems.push('A：空分类目录里被写入了族文件')
        const meta = JSON.parse(fs.readFileSync(path.join(typeDir, '_type.json'), 'utf8'))
        if (meta.name !== typeName) problems.push(`A：全量写后 _type.name=${meta.name}，期望 ${typeName}`)
      }
      // 三件套补回后，删 manifest 仍必须能恢复这个空分类
      fs.rmSync(manifestFile(dir))
      const rebuilt = tryRead(dir)
      if (rebuilt.error !== null) problems.push(`A：补回元数据后删 manifest 读库失败：${rebuilt.error.message}`)
      else if (!rebuilt.store.types.some((item) => String(item.id) === typeId && item.name === typeName)) {
        problems.push(`A：删 manifest 后空分类丢失：类型=${JSON.stringify(rebuilt.store.types.map((item) => item.name))}`)
      }
    } finally {
      cleanup(dir)
    }
  }

  // B) manifest 在 + _type/_index 同时损坏（非法 JSON）
  {
    const { dir, typeId, typeName, typeDir } = seedWithEmptyCategory('engram-0270-r4-empty-corrupt-')
    try {
      fs.writeFileSync(path.join(typeDir, '_index.json'), '{"families": [', 'utf8')
      fs.writeFileSync(path.join(typeDir, '_type.json'), 'not json', 'utf8')
      const read = tryRead(dir)
      if (read.error !== null) problems.push(`B：_type/_index 损坏后读库报错：${read.error.message}`)
      else {
        const type = read.store.types.find((item) => String(item.id) === typeId)
        if (type === undefined) problems.push('B：manifest 仍在，_type/_index 损坏后空分类从读结果里消失')
        else if (type.name !== typeName) problems.push(`B：损坏后分类名=${type.name}，期望来自 manifest 的 ${typeName}`)
      }
      writeStoreWithFamily(dir, readStore(dir))
      const index = indexOf(dir, typeId)
      if (index.created !== true) problems.push(`B：全量写后 _index.created=${index.created}，期望 true`)
      const meta = JSON.parse(fs.readFileSync(path.join(typeDir, '_type.json'), 'utf8'))
      if (meta.name !== typeName) problems.push(`B：全量写后 _type.name=${meta.name}，期望 ${typeName}`)

      // 再次损坏 + 同时删 manifest：分类不能崩掉/消失（名字允许退化为 typeId），修好后可继续用
      fs.writeFileSync(path.join(typeDir, '_index.json'), '{"families": [', 'utf8')
      fs.writeFileSync(path.join(typeDir, '_type.json'), 'not json', 'utf8')
      fs.rmSync(manifestFile(dir))
      const noManifest = tryRead(dir)
      if (noManifest.error !== null) problems.push(`B：_type/_index 损坏 + manifest 丢失后读库报错：${noManifest.error.message}`)
      else {
        const type = noManifest.store.types.find((item) => String(item.id) === typeId)
        if (type === undefined) problems.push('B：_index 文件仍在，_type/_index 损坏 + manifest 丢失后空分类被彻底丢掉')
        else if (typeof type.name !== 'string' || type.name === '') problems.push('B：恢复后的空分类名字为空')
      }
      if (!fs.existsSync(manifestFile(dir))) problems.push('B：读路径应重建 manifest（library/ 与分类目录都在）')
      if (fs.existsSync(typeDir)) {
        try {
          const repaired = indexOf(dir, typeId)
          if (repaired.created !== true) problems.push(`B：重建后 _index.created=${repaired.created}，期望 true`)
        } catch (error) {
          problems.push(`B：重建后 _index.json 仍不可解析：${error.message}`)
        }
      }
    } finally {
      cleanup(dir)
    }
  }

  // C) manifest 丢失 + _type/_index 被外部清空：没有 created 声明，不凭空发明分类；不得丢其他行/留幽灵目录
  {
    const { dir, typeId, typeDir } = seedWithEmptyCategory('engram-0270-r4-empty-gone-')
    try {
      fs.rmSync(path.join(typeDir, '_type.json'))
      fs.rmSync(path.join(typeDir, '_index.json'))
      fs.rmSync(manifestFile(dir))
      const read = tryRead(dir)
      if (read.error !== null) problems.push(`C：manifest 丢失 + 空分类元数据被清空后读库报错：${read.error.message}`)
      else {
        if (!read.store.experiences.some((row) => String(row.id) === 'ex_dev_1')) problems.push('C：空分类元数据被清空不应影响其他分类的行')
        if (read.store.types.some((item) => String(item.id) === typeId)) {
          problems.push('C：没有 _index.created 声明时，不得凭空发明空分类（会把幽灵目录当档案柜）')
        }
      }
      writeStoreWithFamily(dir, readStore(dir))
      if (fs.existsSync(typeDir)) problems.push('C：全量写后没有 created 声明的幽灵空分类目录仍残留')
      if (manifestOf(dir).types.some((item) => String(item.id) === typeId)) problems.push('C：全量写后 manifest.types 仍声明已被清空的无源空分类')
    } finally {
      cleanup(dir)
    }
  }

  assert.deepEqual(problems, [], `空分类被外部清空/损坏后的行为不一致：\n- ${problems.join('\n- ')}`)
})

test('空分类 created 目录被外部整目录删除：全量写后 manifest.types 与磁盘必须一致（要么重建档案柜，要么不再声明）', () => {
  const { dir, typeId: emptyTypeId } = seedWithEmptyCategory('engram-0270-r4-empty-rmdir-')
  try {
    fs.rmSync(typeDirOf(dir, emptyTypeId), { recursive: true, force: true })
    const before = tryRead(dir)
    const problems = []
    if (before.error !== null) problems.push(`删目录后（manifest 仍在）读库失败：${before.error.message}`)
    else if (!before.store.types.some((item) => String(item.id) === emptyTypeId)) {
      problems.push('删目录后 manifest 仍在，但空分类已经从读结果里消失')
    }

    writeStoreWithFamily(dir, readStore(dir))
    const manifestTypes = manifestOf(dir).types.map((item) => String(item.id))
    const dirs = fs.readdirSync(path.join(dir, 'library'))
    const claimsType = manifestTypes.includes(emptyTypeId)
    const hasDir = dirs.includes(emptyTypeId)
    if (claimsType && !hasDir) {
      problems.push(
        `全量写后 manifest.types 仍声明 ${emptyTypeId}，但 library/ 下没有该目录（${JSON.stringify(dirs)}）；`
        + 'manifest 与磁盘不一致：要么重建带 created:true 的档案柜目录，要么不再声明该分类。',
      )
    }
    if (claimsType && hasDir) {
      const index = indexOf(dir, emptyTypeId)
      if (index.created !== true) problems.push(`重建的目录 _index.created=${index.created}，期望 true`)
    }
    if (!claimsType && hasDir) problems.push('manifest 已不声明该分类，但磁盘上仍残留幽灵目录')
    // 一致性延伸：manifest 丢失后分类的有无不能跟写盘前相反
    fs.rmSync(manifestFile(dir))
    const after = tryRead(dir)
    if (after.error !== null) problems.push(`删 manifest 后读库失败：${after.error.message}`)
    else {
      const alive = after.store.types.some((item) => String(item.id) === emptyTypeId)
      if (alive !== claimsType) {
        problems.push(`写盘前 manifest 声明该分类=${claimsType}，丢 manifest 后读到的分类存在=${alive}（状态翻转）`)
      }
    }
    if (!fs.existsSync(manifestFile(dir))) problems.push('删 manifest 后应能重建 manifest')
    assert.deepEqual(problems, [], `空分类目录被外部删除后的行为不一致：\n- ${problems.join('\n- ')}`)
  } finally {
    cleanup(dir)
  }
})

/* ── 写盘辅助：分族布局 / 旧布局 ─────────────────────────────────────── */

function writeStoreWithFamily(dir, store) {
  writeStore(dir, store, { layout: FAMILY_LAYOUT })
}

function writeLegacyStore(dir, store) {
  // 旧布局用 schema 2：先删 library/（迁移前置），再按默认（legacy）写盘。
  fs.mkdirSync(dir, { recursive: true })
  fs.rmSync(path.join(dir, 'library'), { recursive: true, force: true })
  writeStore(dir, store)
}
