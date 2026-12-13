/**
 * 0.21.3 主分类口径 · 第 4 轮 健壮性（计划书 v1.2 §0.1、§14、§21、§22、§23）
 *
 * 本轮复验 R1/R2 修复后的「同做法键」索引（`taskKeyHash` / `taskKeyOf` / `manifest.taskIndex`）
 * 与跨类型就地合并（`store.js` 的 `allowRetype`），全部换成与 R3 不同的坏输入：
 *  ① 同 intent 不同 action（内部双空格 / emoji / 大小写）→ 键与合并语义（大小写按 actionKeyOf 归一）；
 *  ② action 超 2000 码点截断后重记（两段长做法仅截断点之后不同）→ 键一致、命中同一条；
 *     截断点之前的差异必须仍是不同键（防截断过度归一）；
 *  ③ 分片索引缺失（删 taskIndex 字段 / null / 字符串 / 数组 / 整个 manifest.json）→回落全量扫描，
 *     跨类型纠正仍就地改类型，写盘后索引自愈，不崩、不丢行；
 *  ④ manifest 与分片不一致：分片多一条（manifest 字节未更新）与 manifest 缺一条桶声明
 *     → 先自愈再纠正，落正确分片且不丢行；
 *  ⑤ 并发 5 次同一条记录（Promise.all，含 2 次不同类型）→ 最终条数 / hits / 类型是确定值，无脏写；
 *  ⑥ intent 只有空白（含全角空格）→ taskKeyOf 空键、工具拒收、不落库（0.23.1 起写侧判可见性，见计划书 §26）；
 *  ⑦ intent 只有控制字符 → taskKeyOf 返回空键；0.23.1 起写侧拒收、不进索引（空键路径只对纯函数层有意义）；
 *  ⑧ 类型被删后又用旧 typeId 的引用重记 → 不悬挂、同条合并、索引无幽灵类型。
 *
 * 只测不改内核；0.23.1 契约变更处只同步断言与说明（见计划书 §26），不删用例。
 * Run: node kernel/tests/iter-0213-r4-robust.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore, readUsage, taskKeyOf } from '../store.js'
import { taskKeyHash } from '../shard-store.js'

const defineTool = (definition) => definition
let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

function agentAt(dir, config = {}) {
  const tools = buildTools(defineTool, { dataDir: dir, ...config })
  const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
  return {
    dir,
    call,
    record: (args) => call('engram_record', args),
    recall: (args) => call('engram_recall', args),
    type: (args) => call('engram_type', args),
  }
}

function newAgent(label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r4-${label}-`))
  return agentAt(dir, config)
}

/** 克隆已 seed 的库，避免「坏 manifest 写回后自愈」污染下一个变体。 */
function cloneAgent(source, label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r4-${label}-`))
  fs.cpSync(source.dir, dir, { recursive: true })
  return agentAt(dir, config)
}

function manifestFile(dir) {
  return path.join(dir, 'manifest.json')
}

function readManifestFile(dir) {
  return JSON.parse(fs.readFileSync(manifestFile(dir), 'utf8'))
}

function writeManifestFile(dir, manifest) {
  fs.writeFileSync(manifestFile(dir), JSON.stringify(manifest))
}

/** 直接从分片读原始行（不经过 readStore 的悬空 typeId 归一），用于查脏引用/残留副本。 */
function rawBucketRows(dir) {
  if (!fs.existsSync(manifestFile(dir))) return []
  const manifest = readManifestFile(dir)
  const rows = []
  for (const bucket of Array.isArray(manifest.buckets) ? manifest.buckets : []) {
    const file = path.join(dir, String(bucket.file || ''))
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      rows.push({ row: JSON.parse(line), bucketTypeId: String(bucket.typeId || ''), file })
    }
  }
  return rows
}

/** 分片里的行引用了 manifest.types 里不存在的 typeId → 悬挂。 */
function danglingTypeIds(dir) {
  const manifest = readManifestFile(dir)
  const known = new Set((Array.isArray(manifest.types) ? manifest.types : []).map((type) => String(type && type.id)))
  return rawBucketRows(dir)
    .filter(({ row }) => !known.has(String(row.typeId || '')))
    .map(({ row }) => row.id)
}

/** manifest.taskIndex 里指向不存在类型的 typeId → 幽灵引用。 */
function danglingIndexRefs(dir) {
  const manifest = readManifestFile(dir)
  const known = new Set((Array.isArray(manifest.types) ? manifest.types : []).map((type) => String(type && type.id)))
  const refs = []
  for (const value of Object.values(manifest.taskIndex !== null && typeof manifest.taskIndex === 'object' ? manifest.taskIndex : {})) {
    for (const typeId of String(value === undefined || value === null ? '' : value).split(',')) {
      const id = typeId.trim()
      if (id !== '' && !known.has(id)) refs.push(id)
    }
  }
  return refs
}

function bucketRowsOfType(dir, typeId) {
  return rawBucketRows(dir)
    .filter(({ bucketTypeId }) => bucketTypeId === String(typeId))
    .map(({ row }) => row)
}

function typeByName(dir, name) {
  return readManifestFile(dir).types.find((type) => type && type.name === name)
}

// ① 同 intent 不同 action：内部空格 / emoji / 大小写
await check('① 同 intent 不同 action：内部双空格/emoji 键不同且不累加；大小写按 actionKeyOf 归一（同键同条）', () => {
  const intent = 'R4 同族意图：重记同一条经验'
  const base = '做法：记录并校验 beta'
  const spaced = '做法：记录并校验  beta'
  const emoji = `${base} 🚀`
  const casedUpper = '做法：记录并校验 BETA'
  const casedLower = '做法：记录并校验 beta'
  const key = taskKeyOf(intent, base)

  assert.equal(taskKeyOf(intent, base), key, '同输入必须稳定同键')
  assert.notEqual(taskKeyOf(intent, spaced), key, '中间多一个空格必须算出不同做法键（trim 只去首尾）')
  assert.notEqual(taskKeyOf(intent, emoji), key, '多一个 emoji 必须算出不同做法键')
  assert.equal(
    taskKeyOf(intent, casedUpper),
    key,
    'action 大小写按 actionKeyOf 的 trim+lower 归一：键必须相同，否则索引找不到 store.js 认定的合并目标',
  )
  assert.notEqual(taskKeyOf('R4 Intent Case', '做法'), taskKeyOf('r4 intent case', '做法'), 'intent 侧大小写敏感，不能混成同一条')

  // 空格变体：不同键 → 不累加 hits，旧条不会被当成重复合并
  const spaceAgent = newAgent('action-space')
  const s1 = spaceAgent.record({ intent, action: base, outcome: 'success', typeName: '测试迭代' })
  const s2 = spaceAgent.record({ intent, action: spaced, outcome: 'success', typeName: '测试迭代' })
  assert.notEqual(s2.id, s1.id, '空格变体不能并进同一条')
  assert.notEqual(s2.action, 'updated', '空格变体不能被当成重复合并')
  assert.equal(s1.hits, 1)
  assert.equal(s2.hits, 1, '不同做法键不能把 hits 累加到旧条')
  const spaceRows = readStore(spaceAgent.dir).experiences
  assert.equal(spaceRows.length, 2, '应是两条独立记录')
  assert.equal(spaceRows.find((row) => row.id === s1.id).hits, 1, '旧条 hits 必须仍是 1')

  // emoji 变体：同样不同键、不累加
  const emojiAgent = newAgent('action-emoji')
  const e1 = emojiAgent.record({ intent, action: base, outcome: 'success', typeName: '测试迭代' })
  const e2 = emojiAgent.record({ intent, action: emoji, outcome: 'success', typeName: '测试迭代' })
  assert.notEqual(e2.id, e1.id, 'emoji 变体不能并进同一条')
  assert.notEqual(e2.action, 'updated')
  assert.equal(e1.hits, 1)
  assert.equal(e2.hits, 1)
  assert.equal(readStore(emojiAgent.dir).experiences.length, 2)

  // 大小写变体：同键 → store.js 的 actionKeyOf 也认作同一做法，必须就地累加（有意契约）
  const caseAgent = newAgent('action-case')
  const c1 = caseAgent.record({ intent, action: casedUpper, outcome: 'success', typeName: '测试迭代' })
  const c2 = caseAgent.record({ intent, action: casedLower, outcome: 'success', typeName: '测试迭代' })
  assert.equal(c2.action, 'updated', '大小写变体应与 actionKeyOf 同口径合并')
  assert.equal(c2.id, c1.id)
  assert.equal(c2.hits, 2)
  assert.equal(readStore(caseAgent.dir).experiences.length, 1)
  console.log(`       ① 实测：空格键 ${key.slice(0, 8)}… vs ${taskKeyOf(intent, spaced).slice(0, 8)}…；emoji 键 ${taskKeyOf(intent, emoji).slice(0, 8)}…；大小写同键、hits=${c2.hits}`)
})

// ② action 超 2000 码点截断后重记
await check('② action 超 2000 码点：截断后重记键一致、命中同一条；截断点之前的差异仍是不同键', () => {
  const agent = newAgent('long-action')
  const intent = 'R4 长做法截断意图'
  const prefix = '长做法'.repeat(900) // 2700 码点
  assert.ok([...prefix].length > 2000, '前置：做法应超过 2000 码点')
  const longA = `${prefix}TAIL-A`
  const longB = `${prefix}TAIL-B`
  const earlyDiff = `${'短做法'.repeat(1)}${prefix.slice(6)}TAIL-A`
  const rawKey = taskKeyOf(intent, longA)
  assert.equal(rawKey, taskKeyOf(intent, longB), '截断点之后的差异不应产生第二个做法键')
  assert.notEqual(taskKeyOf(intent, earlyDiff), rawKey, '前 2000 码点内的差异必须产生不同做法键（不能过度归一）')

  const r1 = agent.record({ intent, action: longA, outcome: 'success', typeName: '测试迭代' })
  const r2 = agent.record({ intent, action: longB, outcome: 'success', typeName: '测试迭代' })
  assert.equal(r2.action, 'updated', '截断后同键必须命中旧条')
  assert.equal(r2.id, r1.id)
  assert.equal(r2.hits, 2)
  const store = readStore(agent.dir)
  assert.equal(store.experiences.length, 1)
  const row = store.experiences.find((item) => item.id === r1.id)
  assert.equal([...String(row.action)].length, 2000, '落库 action 应截断到 2000 码点')
  assert.equal(row.action, `${'长做法'.repeat(666)}长…`, '截断口径应一致（1999 码点 + 省略号）')
  assert.equal(taskKeyOf(row.intent, row.action), rawKey, '落库值的键必须与入参算出的键同源')
  assert.equal(taskKeyHash(row.intent, row.action), rawKey, 'taskKeyHash(落库行) 也必须等于同一个键')
  const manifest = readManifestFile(agent.dir)
  assert.ok(manifest.taskIndex && manifest.taskIndex[rawKey] !== undefined, '索引应登记该同做法键')
  assert.equal(manifest.taskIndex[rawKey], row.typeId, '索引应指向该条所在类型')
  console.log(`       ② 实测：2700 码点重记 → 同 id、hits=${r2.hits}、落库 ${[...String(row.action)].length} 码点；前段差异键不同=${taskKeyOf(intent, earlyDiff).slice(0, 8)}…`)
})

// ③ 分片索引缺失：删字段 / null / 字符串 / 数组 / 整个 manifest
await check('③ taskIndex 缺失（删字段/null/字符串/数组/删 manifest）：回落全量扫描、跨类型纠正就地改类型并自愈', () => {
  const master = newAgent('no-index-master')
  const intent = 'R4 索引缺失意图'
  const action = 'R4 索引缺失动作'
  const r0 = master.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
  const key = taskKeyOf(intent, action)
  assert.equal(r0.hits, 1)

  const variants = [
    ['删字段', (manifest) => { delete manifest.taskIndex }],
    ['null', (manifest) => { manifest.taskIndex = null }],
    ['字符串', (manifest) => { manifest.taskIndex = 'broken' }],
    ['数组', (manifest) => { manifest.taskIndex = [] }],
    ['删整个 manifest.json', 'UNLINK'],
  ]
  for (const [label, mutate] of variants) {
    const agent = cloneAgent(master, `no-index-${label === '删整个 manifest.json' ? 'unlink' : label}`)
    if (mutate === 'UNLINK') {
      assert.ok(fs.existsSync(manifestFile(agent.dir)), `${label}：前置 manifest 应存在`)
      fs.unlinkSync(manifestFile(agent.dir))
    } else {
      const manifest = readManifestFile(agent.dir)
      mutate(manifest)
      writeManifestFile(agent.dir, manifest)
    }

    let out
    assert.doesNotThrow(() => {
      out = agent.record({ intent, action, outcome: 'success', typeName: '开发' })
    }, `${label}：索引缺失不应让记录抛错`)
    assert.equal(out.action, 'updated', `${label}：必须就地更新旧条`)
    assert.equal(out.id, r0.id, `${label}：必须命中旧 id`)
    assert.equal(out.hits, 2, `${label}：hits 必须累加`)
    assert.equal(out.typeName, '开发', `${label}：类型必须纠正为显式给的类型`)

    const store = readStore(agent.dir)
    assert.equal(store.experiences.length, 1, `${label}：不能新开一条`)
    const devType = typeByName(agent.dir, '开发')
    assert.ok(devType, `${label}：开发类型应存在`)
    assert.equal(store.experiences[0].typeId, devType.id, `${label}：落库类型应为开发`)
    const after = readManifestFile(agent.dir)
    assert.ok(after.taskIndex && typeof after.taskIndex === 'object' && !Array.isArray(after.taskIndex), `${label}：写盘后应重建索引对象`)
    assert.equal(after.taskIndex[key], devType.id, `${label}：索引应指向纠正后的类型`)
    assert.deepEqual(danglingTypeIds(agent.dir), [], `${label}：不能留悬挂 typeId`)
    assert.deepEqual(danglingIndexRefs(agent.dir), [], `${label}：索引不能留幽灵类型`)
  }
  console.log(`       ③ 实测：5 种索引缺失（含删整个 manifest）全部 updated/同 id/hits=2；写盘后索引自愈并指向「开发」`)
})

// ④ manifest 与分片不一致
await check('④ manifest 与分片不一致（分片多一条 / manifest 缺一条桶声明）：先自愈再纠正，落正确分片且不丢行', () => {
  // 4a 分片多一条：分片追加一行、manifest 字节数未更新 → 读到就自愈；纠正只动原条，注入行保留。
  const agent = newAgent('mismatch-extra-row')
  const intent = 'R4 不一致意图'
  const action = 'R4 不一致动作'
  const r0 = agent.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
  const beforeA = readManifestFile(agent.dir)
  const testType = beforeA.types.find((type) => type.name === '测试迭代')
  const testBucket = beforeA.buckets.find((bucket) => String(bucket.typeId) === String(testType.id))
  assert.ok(testBucket, '前置：测试迭代应有分片')
  const original = readStore(agent.dir).experiences.find((row) => row.id === r0.id)
  const extraId = 'ex_r4_extra_0001'
  const extra = {
    ...JSON.parse(JSON.stringify(original)),
    id: extraId,
    intent: 'R4 注入行意图',
    action: 'R4 注入行动作',
    hits: 1,
    ts: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  }
  fs.appendFileSync(path.join(agent.dir, testBucket.file), `${JSON.stringify(extra)}\n`)
  const staleA = readManifestFile(agent.dir)
  assert.equal(Number(staleA.buckets.find((bucket) => String(bucket.typeId) === String(testType.id)).count), 1, '4a 前置：manifest 声明仍少于分片行数')
  assert.equal(fs.readFileSync(path.join(agent.dir, testBucket.file), 'utf8').split('\n').filter((line) => line.trim() !== '').length, 2, '4a 前置：分片确有 2 行')

  let outA
  assert.doesNotThrow(() => {
    outA = agent.record({ intent, action, outcome: 'success', typeName: '开发' })
  }, '4a：manifest/分片不一致不应让记录抛错')
  assert.equal(outA.action, 'updated', '4a：应先按分片自愈，再命中旧条')
  assert.equal(outA.id, r0.id, '4a：纠正必须命中原始旧条')
  assert.equal(outA.hits, 2)
  assert.equal(outA.typeName, '开发')
  const healedA = readManifestFile(agent.dir)
  const devTypeA = healedA.types.find((type) => type.name === '开发')
  const testTypeA = healedA.types.find((type) => type.name === '测试迭代')
  assert.ok(devTypeA && testTypeA, '4a：两个类型元数据都应存在')
  const devRowsA = bucketRowsOfType(agent.dir, devTypeA.id)
  const testRowsA = bucketRowsOfType(agent.dir, testTypeA.id)
  assert.ok(devRowsA.some((row) => row.id === r0.id && row.hits === 2), '4a：纠正后的行必须落在目标类型分片')
  assert.ok(!testRowsA.some((row) => row.id === r0.id), '4a：源类型分片不能还留着同一条')
  assert.ok(testRowsA.some((row) => row.id === extraId), '4a：注入行不能丢')
  const storeA = readStore(agent.dir)
  assert.equal(storeA.experiences.length, 2, '4a：全库应正好 2 行（纠正后旧条 + 注入行）')
  assert.equal(new Set(storeA.experiences.map((row) => row.id)).size, 2, '4a：不能出现 id 重复的脏行')
  assert.deepEqual(danglingTypeIds(agent.dir), [], '4a：无悬挂 typeId')
  assert.deepEqual(danglingIndexRefs(agent.dir), [], '4a：无幽灵索引')

  // 4b manifest 少一条桶声明：源类型分片文件仍在，但 manifest.buckets 里没有它 → 文件集合对不上，重建。
  const agentB = newAgent('mismatch-missing-bucket')
  const intentB = 'R4 缺桶意图'
  const actionB = 'R4 缺桶动作'
  const b0 = agentB.record({ intent: intentB, action: actionB, outcome: 'success', typeName: '测试迭代' })
  const beforeB = readManifestFile(agentB.dir)
  const testTypeB = beforeB.types.find((type) => type.name === '测试迭代')
  const srcBucket = beforeB.buckets.find((bucket) => String(bucket.typeId) === String(testTypeB.id))
  assert.ok(srcBucket, '4b 前置：测试迭代应有分片')
  const srcFile = path.join(agentB.dir, srcBucket.file)
  assert.ok(fs.existsSync(srcFile), '4b 前置：源分片文件应存在')
  const missing = { ...beforeB, buckets: beforeB.buckets.filter((bucket) => String(bucket.typeId) !== String(testTypeB.id)) }
  writeManifestFile(agentB.dir, missing)
  assert.ok(!readManifestFile(agentB.dir).buckets.some((bucket) => String(bucket.typeId) === String(testTypeB.id)), '4b 前置：manifest 已缺该桶声明')
  assert.ok(fs.existsSync(srcFile), '4b 前置：分片文件仍在（manifest 只是缓存）')

  let outB
  assert.doesNotThrow(() => {
    outB = agentB.record({ intent: intentB, action: actionB, outcome: 'success', typeName: '开发' })
  }, '4b：manifest 缺桶声明不应让记录抛错')
  assert.equal(outB.action, 'updated', '4b：自愈后必须命中旧条而不是新开')
  assert.equal(outB.id, b0.id)
  assert.equal(outB.hits, 2)
  assert.equal(outB.typeName, '开发')
  const healedB = readManifestFile(agentB.dir)
  const devTypeB = healedB.types.find((type) => type.name === '开发')
  assert.ok(devTypeB, '4b：开发类型应存在')
  const devRowsB = bucketRowsOfType(agentB.dir, devTypeB.id)
  assert.ok(devRowsB.some((row) => row.id === b0.id && row.hits === 2), '4b：纠正后的行必须落在开发分片')
  assert.equal(readStore(agentB.dir).experiences.length, 1, '4b：不丢行、不新增重复条')
  const keyB = taskKeyOf(intentB, actionB)
  assert.equal(healedB.taskIndex[keyB], devTypeB.id, '4b：索引指向纠正后的类型')
  assert.deepEqual(danglingTypeIds(agentB.dir), [], '4b：无悬挂 typeId')
  assert.deepEqual(danglingIndexRefs(agentB.dir), [], '4b：无幽灵索引')
  console.log(`       ④ 实测：4a 自愈后 id=${outA.id}、hits=${outA.hits}，目标分片 ${devRowsA.length} 行、源分片 ${testRowsA.length} 行（含注入行）；4b 缺桶声明自愈后 id=${outB.id}、hits=${outB.hits}、全库 1 行`)
})

// ⑤ 并发 5 次同一条记录
await check('⑤ 并发 5 次同一条记录（Promise.all，含 2 次不同类型）：条数/hits/最终类型确定，无脏写', async () => {
  const runOnce = async (label) => {
    const agent = newAgent(`concurrent-${label}`)
    const intent = 'R4 并发同一条意图'
    const action = 'R4 并发同一条动作'
    const types = ['测试迭代', '开发', '测试迭代', '办公', '测试迭代']
    const outs = await Promise.all(types.map((typeName) => Promise.resolve().then(() => agent.record({ intent, action, outcome: 'success', typeName }))))

    assert.equal(new Set(outs.map((out) => out.id)).size, 1, `${label}：5 个回执必须指向同一 id`)
    outs.forEach((out, index) => {
      assert.equal(out.hits, index + 1, `${label}：第 ${index + 1} 次回执 hits 应为 ${index + 1}`)
      assert.equal(out.typeName, types[index], `${label}：第 ${index + 1} 次类型不能串`)
    })

    const rows = readStore(agent.dir).experiences
    assert.equal(rows.length, 1, `${label}：5 次并发后必须只有 1 条`)
    assert.equal(rows[0].hits, 5)
    assert.equal(rows[0].id, outs[0].id)
    const finalTypeName = types[types.length - 1]
    assert.equal(rows[0].typeName, finalTypeName, `${label}：最终类型必须是最后一次写入的类型（同步 FIFO）`)

    const manifest = readManifestFile(agent.dir)
    const finalType = manifest.types.find((type) => type.name === finalTypeName)
    assert.ok(finalType, `${label}：最终类型应存在`)
    const key = taskKeyOf(intent, action)
    assert.equal(manifest.taskIndex[key], finalType.id, `${label}：索引只能指向最终类型`)

    const copies = rawBucketRows(agent.dir).filter(({ row }) => row.id === rows[0].id)
    assert.equal(copies.length, 1, `${label}：不能留旧类型残留副本`)
    assert.equal(String(copies[0].row.typeId), finalType.id)
    assert.equal(copies[0].bucketTypeId, finalType.id, `${label}：行必须落在它声明的类型分片`)
    assert.deepEqual(danglingTypeIds(agent.dir), [], `${label}：无悬挂 typeId`)
    assert.deepEqual(danglingIndexRefs(agent.dir), [], `${label}：无幽灵索引`)

    const usageRows = readUsage(agent.dir, 200).filter((row) => row.tool === 'engram_record')
    assert.equal(usageRows.length, 5, `${label}：usage 应正好 5 行`)
    assert.deepEqual(usageRows.map((row) => row.hits), [1, 2, 3, 4, 5])
    assert.deepEqual(usageRows.map((row) => row.typeName), types, `${label}：usage 类型顺序不能串台`)
    return rows[0]
  }

  const first = await runOnce('a')
  const second = await runOnce('b')
  assert.equal(first.typeName, second.typeName, '两次独立并发运行最终类型必须相同（确定值）')
  assert.equal(first.hits, second.hits)
  assert.equal(first.id === second.id, false, '两个独立库的行 id 不应相同（新 id 生成正常）')
  console.log(`       ⑤ 实测：两次独立并发均 → 1 条、hits=5、最终类型「${first.typeName}」；usage 各 5 行、hits 1..5`)
})

// ⑥ intent 只有空白
await check('⑥ intent 只有空白（含全角空格）：taskKeyOf 返回空键、工具拒收空意图且不落库', () => {
  const blanks = ['', '   ', '\n\t\r', '\u00a0\u3000', '\u2003\u2003']
  for (const value of blanks) {
    let key
    assert.doesNotThrow(() => { key = taskKeyOf(value, '做法') }, `空白 intent（${JSON.stringify(value)}）不应抛错`)
    assert.equal(key, '', `空白 intent（${JSON.stringify(value)}）应返回空键`)
  }

  const agent = newAgent('whitespace-intent')
  for (const value of blanks) {
    assert.throws(
      () => agent.record({ intent: value, action: '空白意图动作', outcome: 'unknown' }),
      /不能只有空白或控制字符/,
      `只有空白的 intent（${JSON.stringify(value)}）必须被工具拒收（0.23.1 起写侧判可见性，不能落成一行业务数据）`,
    )
  }
  assert.equal(readStore(agent.dir).experiences.length, 0, '拒绝后不应落库')
  assert.equal(fs.existsSync(manifestFile(agent.dir)), false, '拒绝后不应写出 manifest')
  console.log('       ⑥ 实测：5 种空白意图键均为空串；工具全部拒收「intent 不能只有空白或控制字符」、0 行落库')
})

// ⑦ intent 只有控制字符（纯函数层仍是空键；0.23.1 起写侧拒收）
await check('⑦ intent 只有控制字符：taskKeyOf 返回空键、写侧拒收且不进索引', () => {
  const controls = ['\u0000', '\u0000\u0001', '\u001f\u007f', '\u0002\u0003']

  // 纯函数层：taskKeyOf 行为未变（剥控制字符后为空），仍返回空键。
  const observed = controls.map((value) => {
    let key
    assert.doesNotThrow(() => { key = taskKeyOf(value, '做法') }, `控制字符 intent（${JSON.stringify(value)}）纯函数层不应抛错`)
    return { value, key }
  })

  // 写侧（0.23.1）：清洗后判可见性 → 只有控制字符直接拒收，不落库。
  const agent = newAgent('control-intent')
  assert.throws(
    () => agent.record({ intent: '\u0000\u0002', action: '控制字符意图动作', outcome: 'unknown' }),
    /不能只有空白或控制字符/,
    '只有控制字符的 intent 必须被工具拒收（0.23.1 起写侧判可见性）',
  )
  const store = readStore(agent.dir)
  const indexed = fs.existsSync(manifestFile(agent.dir))
    ? taskKeyOf('\u0000\u0002', '控制字符意图动作') in readManifestFile(agent.dir).taskIndex
    : false
  console.log(`       ⑦ 实测：控制字符 intent 键=${JSON.stringify(observed.map((item) => item.key))}；工具拒收「intent 不能只有空白或控制字符」；落库 ${store.experiences.length} 行；索引命中=${indexed}`)

  for (const item of observed) {
    assert.equal(
      item.key,
      '',
      `只有控制字符的 intent（${JSON.stringify(item.value)}）应返回空键，实际 ${JSON.stringify(item.key)}`,
    )
  }
  assert.equal(store.experiences.length, 0, '拒收后不应落库')
  assert.equal(indexed, false, '控制字符 intent 不应进入 taskIndex')
})

// ⑧ 类型删除后用旧 typeId 的引用重记
await check('⑧ 类型删除后用旧 typeId 的引用重记：不悬挂、同条合并、索引无幽灵类型', () => {
  // a) 旧 typeId 当 typeName 传回
  const a = newAgent('deleted-typeid')
  const intentA = 'R4 删类型意图甲'
  const actionA = 'R4 删类型动作甲'
  a.type({ action: 'create', name: '临时丙' })
  const a0 = a.record({ intent: intentA, action: actionA, outcome: 'success', typeName: '临时丙' })
  const oldType = typeByName(a.dir, '临时丙')
  assert.ok(oldType, '前置：临时丙应创建成功')
  const removed = a.type({ action: 'delete', name: '临时丙' })
  assert.equal(removed.deleted, '临时丙')
  assert.equal(removed.moved, 1, '删除类型应把旧行改挂到未分类')
  assert.equal(readStore(a.dir).experiences.filter((row) => row.typeId === oldType.id).length, 0, '删除后旧 typeId 不应再被行引用')
  assert.equal(readStore(a.dir).experiences.find((row) => row.id === a0.id).typeName, '未分类')

  let out
  assert.doesNotThrow(() => {
    out = a.record({ intent: intentA, action: actionA, outcome: 'success', typeName: oldType.id })
  }, '旧 typeId 引用不应让记录抛错')
  assert.equal(out.action, 'updated', '同 intent+action 应就地合并，而不是新开一条')
  assert.equal(out.id, a0.id)
  assert.equal(out.hits, 2)
  const storeA = readStore(a.dir)
  assert.equal(storeA.experiences.length, 1, '旧行应就地改类型，不能双份')
  const newTypeA = storeA.types.find((type) => type.name === out.typeName)
  assert.ok(newTypeA, '回执类型必须真实存在')
  assert.notEqual(newTypeA.id, oldType.id, '旧 typeId 作为名字会新建类型（记录实际行为）')
  assert.equal(storeA.experiences[0].typeId, newTypeA.id)
  assert.deepEqual(danglingTypeIds(a.dir), [], '分片行不能引用已删 typeId')
  assert.deepEqual(danglingIndexRefs(a.dir), [], 'taskIndex 不能引用已删 typeId')
  assert.doesNotThrow(() => a.recall({ intent: intentA, limit: 5 }), '存在历史旧 typeId 时召回不应抛错')

  // b) 旧类型名重记：typeId 由名字哈希决定，同名重建应得到旧 id，行不悬挂
  const b = newAgent('deleted-name')
  const intentB = 'R4 删类型意图乙'
  const actionB = 'R4 删类型动作乙'
  b.type({ action: 'create', name: '临时丁' })
  const b0 = b.record({ intent: intentB, action: actionB, outcome: 'success', typeName: '临时丁' })
  const oldB = typeByName(b.dir, '临时丁')
  assert.ok(oldB)
  b.type({ action: 'delete', name: '临时丁' })
  const b1 = b.record({ intent: intentB, action: actionB, outcome: 'success', typeName: '临时丁' })
  assert.equal(b1.action, 'updated')
  assert.equal(b1.id, b0.id)
  assert.equal(b1.hits, 2)
  const storeB = readStore(b.dir)
  assert.equal(storeB.experiences.length, 1)
  assert.equal(storeB.experiences[0].typeId, oldB.id, '同名重建的 typeId 必须与旧 id 一致（hash 名字），行不悬挂')
  assert.deepEqual(danglingTypeIds(b.dir), [])
  assert.deepEqual(danglingIndexRefs(b.dir), [])
  console.log(`       ⑧ 实测：旧 typeId ${oldType.id} → 新类型「${out.typeName}」同条 hits=${out.hits}；同名重建 id=${oldB.id}、无悬挂`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
