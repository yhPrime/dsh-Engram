/**
 * 0.21.3 主分类口径 · 第 3 轮 健壮性（计划书 v1.2 §0.1、§14、§21、§22、§23）
 *
 * 本轮专攻 R1 新加的「同做法键」索引与跨类型合并（`allowRetype`）：
 *  ① 同 intent 不同 action（内部空格 / emoji / 大小写）→ 键与合并语义；
 *  ② action 超 2000 码点截断后重记 → 键一致、命中同一条；
 *  ③ `manifest.taskIndex` 被删字段 / null / 畸形 → 回落全量慢路径，跨类型纠正仍就地改类型；
 *     `taskIndex = {}`（值被清空而非字段缺失）是代码注释承认的已知退化；
 *  ④ manifest 与分片不一致（分片多一条、manifest 少一条）→ 先自愈再纠正，落正确分片且不丢行；
 *  ⑤ 并发 5 次同一条记录（含 3 种类型，Promise.all）→ 同 id、hits=5、最终类型确定、无脏写；
 *  ⑥ intent 只有空白 → taskKeyOf 空键、工具拒绝空意图；
 *  ⑦ 类型被删后又用旧 typeId 的引用重记 → 不悬挂；
 *  ⑧ intent 只有控制字符 → taskKeyOf 应返回空键、不参与索引（本轮唯一红断言，见报告 D1）。
 *
 * 只测不改：不改内核、不改既有测试断言、不删用例。
 * Run: node kernel/tests/iter-0213-r3-robust.test.mjs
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
    record: (args) => call('exp_record', args),
    type: (args) => call('exp_type', args),
  }
}

function newAgent(label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r3-${label}-`))
  return agentAt(dir, config)
}

/** 克隆已 seed 的库，避免「坏 manifest 写回后自愈」污染下一个变体。 */
function cloneAgent(source, label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r3-${label}-`))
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

function visibleRows(dir) {
  return readStore(dir).experiences.filter((row) => !row.deleted_at && !row.superseded_by && !row.retired_at)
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
      rows.push({ row: JSON.parse(line), bucketTypeId: String(bucket.typeId || '') })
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
  const manifest = readManifestFile(dir)
  return rawBucketRows(dir)
    .filter(({ bucketTypeId }) => bucketTypeId === String(typeId))
    .map(({ row }) => row)
}

// ① 同 intent 不同 action：空格 / emoji 键不同；大小写按 actionKeyOf 归一
await check('① 同 intent 不同 action：内部空格/emoji 键不同且不累加 hits；大小写按设计归一（同键、同条）', () => {
  const intent = '三变体意图：记录同一条经验'
  const base = '记录做法 alpha beta'
  const spaced = '记录做法 alpha  beta'
  const emoji = `${base} 😀`
  const casedUpper = '记录做法 Alpha Beta'
  const casedLower = '记录做法 alpha beta'
  const key = taskKeyOf(intent, base)

  assert.equal(taskKeyOf(intent, base), key, '同输入必须稳定同键')
  assert.notEqual(taskKeyOf(intent, spaced), key, '中间多一个空格必须算出不同做法键（trim 只去首尾）')
  assert.notEqual(taskKeyOf(intent, emoji), key, '多一个 emoji 必须算出不同做法键')
  assert.equal(
    taskKeyOf(intent, casedUpper),
    key,
    'action 大小写按 actionKeyOf 的 trim+lower 归一：键必须相同，否则索引找不到 store.js 认定的合并目标',
  )
  assert.notEqual(taskKeyOf('Intent Case', '做法'), taskKeyOf('intent case', '做法'), 'intent 侧大小写敏感，不能混成同一条')

  // 空格变体：不同键 → 不累加 hits；旧条最多被「近似取代」隐掉，不是合并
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
  assert.notEqual(e2.id, e1.id)
  assert.equal(e1.hits, 1)
  assert.equal(e2.hits, 1)
  assert.equal(readStore(emojiAgent.dir).experiences.length, 2)

  // 大小写变体：同键 → store.js 的 actionKeyOf 也认作同一做法，必须就地累加
  const caseAgent = newAgent('action-case')
  const c1 = caseAgent.record({ intent, action: casedUpper, outcome: 'success', typeName: '测试迭代' })
  const c2 = caseAgent.record({ intent, action: casedLower, outcome: 'success', typeName: '测试迭代' })
  assert.equal(c2.action, 'updated', '大小写变体应与 actionKeyOf 同口径合并')
  assert.equal(c2.id, c1.id)
  assert.equal(c2.hits, 2)
  assert.equal(readStore(caseAgent.dir).experiences.length, 1)

  console.log(`       ① 实测：空格/emoji 键 ${key.slice(0, 8)}… vs ${taskKeyOf(intent, spaced).slice(0, 8)}… / ${taskKeyOf(intent, emoji).slice(0, 8)}…；大小写同键、hits=2`)
})

// ② action 超 2000 码点截断后重记
await check('② action 超 2000 码点：截断后重记键一致、命中同一条；emoji 截断不劈代理对', () => {
  const agent = newAgent('long-action')
  const intent = '长做法截断意图'
  const longA = `${'X'.repeat(2500)}TAIL-A`
  const longB = `${'X'.repeat(2500)}TAIL-B`
  const rawKey = taskKeyOf(intent, longA)
  assert.equal(rawKey, taskKeyOf(intent, longB), '截断点之后的差异不应产生第二个做法键')

  const r1 = agent.record({ intent, action: longA, outcome: 'success', typeName: '测试迭代' })
  const r2 = agent.record({ intent, action: longB, outcome: 'success', typeName: '测试迭代' })
  assert.equal(r2.action, 'updated', '截断后同键必须命中旧条')
  assert.equal(r2.id, r1.id)
  assert.equal(r2.hits, 2)
  const store = readStore(agent.dir)
  assert.equal(store.experiences.length, 1)
  const row = store.experiences.find((item) => item.id === r1.id)
  assert.equal([...String(row.action)].length, 2000, '落库 action 应截断到 2000 码点')
  assert.equal(row.action, `${'X'.repeat(1999)}…`, '截断口径：1999 码点 + 省略号')
  assert.equal(taskKeyOf(row.intent, row.action), rawKey, '落库值的键必须与入参算出的键同源')
  assert.equal(taskKeyHash(row.intent, row.action), rawKey, 'taskKeyHash(落库行) 也必须等于同一个键')
  const manifest = readManifestFile(agent.dir)
  assert.ok(manifest.taskIndex && manifest.taskIndex[rawKey] !== undefined, '索引应登记该同做法键')
  assert.equal(manifest.taskIndex[rawKey], row.typeId, '索引应指向该条所在类型')

  // emoji：UTF-16 长度 6000 > 2000，但按码点截断，不能出现孤立代理项
  const emojiAction = '😀'.repeat(3000)
  const e1 = agent.record({ intent: '长 emoji 做法', action: emojiAction, outcome: 'success', typeName: '测试迭代' })
  const e2 = agent.record({ intent: '长 emoji 做法', action: emojiAction, outcome: 'success', typeName: '测试迭代' })
  assert.equal(e2.action, 'updated')
  assert.equal(e2.id, e1.id)
  assert.equal(e2.hits, 2)
  const emojiRow = readStore(agent.dir).experiences.find((item) => item.id === e1.id)
  assert.equal([...String(emojiRow.action)].length, 2000)
  assert.ok(String(emojiRow.action).isWellFormed(), 'emoji 截断不能劈出孤立代理项')
  assert.equal(JSON.parse(JSON.stringify(emojiRow.action)), emojiRow.action, '落库 action 必须可 JSON 往返')
  console.log(`       ② 实测：2500 字重记 → 同 id、hits=${r2.hits}、落库 ${[...String(row.action)].length} 码点；emoji 落库 ${[...String(emojiRow.action)].length} 码点、isWellFormed=${String(emojiRow.action).isWellFormed()}`)
})

// ③ taskIndex 缺失 / 畸形
await check('③ taskIndex 被删字段/null/畸形：回落慢路径，跨类型纠正就地改类型并自愈索引；{} 为已知退化', () => {
  const master = newAgent('no-index-master')
  const intent = '索引缺失意图'
  const action = '索引缺失动作'
  const r0 = master.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
  const key = taskKeyOf(intent, action)

  const variants = [
    ['删字段', (manifest) => { delete manifest.taskIndex }],
    ['null', (manifest) => { manifest.taskIndex = null }],
    ['字符串', (manifest) => { manifest.taskIndex = 'broken' }],
    ['数组', (manifest) => { manifest.taskIndex = [] }],
  ]
  for (const [label, mutate] of variants) {
    const agent = cloneAgent(master, `no-index-${label}`)
    const manifest = readManifestFile(agent.dir)
    mutate(manifest)
    writeManifestFile(agent.dir, manifest)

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
    const devType = readManifestFile(agent.dir).types.find((type) => type.name === '开发')
    assert.ok(devType, `${label}：开发类型应存在`)
    assert.equal(store.experiences[0].typeId, devType.id)
    const after = readManifestFile(agent.dir)
    assert.ok(after.taskIndex && typeof after.taskIndex === 'object' && !Array.isArray(after.taskIndex), `${label}：写盘后应重建索引对象`)
    assert.equal(after.taskIndex[key], devType.id, `${label}：索引应指向纠正后的类型`)
    assert.deepEqual(danglingTypeIds(agent.dir), [], `${label}：不能留悬挂 typeId`)
    assert.deepEqual(danglingIndexRefs(agent.dir), [], `${label}：索引不能留幽灵类型`)
  }

  // 值被清空成 {}（不是字段缺失）：代码注释明确「索引丢了只会少一次就地纠正」
  const emptyAgent = cloneAgent(master, 'no-index-empty-object')
  const emptyManifest = readManifestFile(emptyAgent.dir)
  emptyManifest.taskIndex = {}
  writeManifestFile(emptyAgent.dir, emptyManifest)
  let emptyOut
  assert.doesNotThrow(() => {
    emptyOut = emptyAgent.record({ intent, action, outcome: 'success', typeName: '开发' })
  }, 'taskIndex={} 不应让记录抛错')
  assert.equal(emptyOut.action, 'added', '空对象被当作「索引完整且为空」，本轮不回落（已知退化）')
  assert.equal(emptyOut.hits, 1)
  const emptyStore = readStore(emptyAgent.dir)
  assert.equal(emptyStore.experiences.length, 2, '旧条必须保留（不丢数据），只是没被合并')
  assert.ok(emptyStore.experiences.some((row) => row.id === r0.id), '旧条不能被静默删除')
  const emptyAfter = readManifestFile(emptyAgent.dir)
  assert.equal(emptyAfter.taskIndex[key], emptyStore.experiences.find((row) => row.id === emptyOut.id).typeId, '索引至少登记新写的那条')
  console.log(`       ③ 实测：4 种缺失/畸形全部 updated/hits=2/同 id；taskIndex={} 退化为 added、旧条保留（合计 2 条）`)
})

// ④ manifest 与分片不一致
await check('④ manifest 与分片不一致（分片多一条、manifest 少一条）：先自愈再纠正，落正确分片且不丢行', () => {
  const agent = newAgent('mismatch')
  const intent = '不一致意图'
  const action = '不一致动作'
  const r0 = agent.record({ intent, action, outcome: 'success', typeName: '测试迭代' })

  const before = readManifestFile(agent.dir)
  const testType = before.types.find((type) => type.name === '测试迭代')
  const testBucket = before.buckets.find((bucket) => String(bucket.typeId) === String(testType.id))
  assert.ok(testBucket, '前置：测试迭代应有分片')
  const bucketFile = path.join(agent.dir, testBucket.file)
  const original = readStore(agent.dir).experiences.find((row) => row.id === r0.id)
  // 分片多一条（同 intent+action 的克隆，换 id），manifest 仍是 count=1 → 缓存过期
  const extraId = 'ex_extra_dup_0001'
  const extra = { ...JSON.parse(JSON.stringify(original)), id: extraId }
  fs.appendFileSync(bucketFile, `${JSON.stringify(extra)}\n`)
  const stale = readManifestFile(agent.dir)
  assert.equal(Number(stale.buckets.find((bucket) => String(bucket.typeId) === String(testType.id)).count), 1, '前置：manifest 声明仍少于分片行数')
  assert.equal(fs.readFileSync(bucketFile, 'utf8').split('\n').filter((line) => line.trim() !== '').length, 2, '前置：分片确有 2 行')

  let out
  assert.doesNotThrow(() => {
    out = agent.record({ intent, action, outcome: 'success', typeName: '开发' })
  }, 'manifest/分片不一致不应让记录抛错')
  assert.equal(out.action, 'updated', '应先按分片自愈，再命中旧条')
  assert.equal(out.id, r0.id, '纠正必须命中原始旧条')
  assert.equal(out.hits, 2)
  assert.equal(out.typeName, '开发')

  const healed = readManifestFile(agent.dir)
  const healedTestType = healed.types.find((type) => type.name === '测试迭代')
  const devType = healed.types.find((type) => type.name === '开发')
  assert.ok(healedTestType && devType, '两个类型都应存在（类型元数据不能被自愈抹掉）')
  const testRows = bucketRowsOfType(agent.dir, healedTestType.id)
  const devRows = bucketRowsOfType(agent.dir, devType.id)
  assert.ok(devRows.some((row) => row.id === r0.id && row.hits === 2), '纠正后的行必须落在目标类型分片')
  assert.ok(!testRows.some((row) => row.id === r0.id), '源类型分片不能还留着同一条（否则会双份召回）')
  assert.ok(testRows.some((row) => row.id === extraId), '注入的额外行不能丢（自愈不能吞行）')

  const store = readStore(agent.dir)
  assert.equal(store.experiences.length, 2, '全库应正好 2 行：纠正后的旧条 + 注入行')
  assert.equal(new Set(store.experiences.map((row) => row.id)).size, 2, '不能出现 id 重复的脏行')
  assert.equal(store.experiences.filter((row) => row.id === r0.id).length, 1, '原始行只能出现一次')
  const key = taskKeyOf(intent, action)
  const listed = String(healed.taskIndex[key] === undefined ? '' : healed.taskIndex[key]).split(',').map((id) => id.trim()).filter(Boolean)
  assert.ok(listed.includes(devType.id), '索引必须登记纠正后的类型')
  assert.ok(listed.includes(healedTestType.id), '索引也应登记仍留有同做法行的源类型（注入行）')
  assert.deepEqual(danglingTypeIds(agent.dir), [])
  assert.deepEqual(danglingIndexRefs(agent.dir), [])
  console.log(`       ④ 实测：自愈后纠正 id=${out.id}、hits=${out.hits}；目标分片 ${devRows.length} 行、源分片 ${testRows.length} 行（含注入行）、索引=${listed.join(',')}`)
})

// ⑤ 并发 5 次同一条记录
await check('⑤ 并发 5 次同一条记录（含 3 种类型）：同 id、hits=5、最终类型确定、无脏写', async () => {
  const runOnce = async (label) => {
    const agent = newAgent(`concurrent-${label}`)
    const types = ['测试迭代', '开发', '测试迭代', '办公', '测试迭代']
    const intent = '并发同一条意图'
    const action = '并发同一条动作'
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
    const key = taskKeyOf(intent, action)
    assert.equal(manifest.taskIndex[key], finalType.id, `${label}：索引只能指向最终类型`)

    // 全部分片里同一条记录只能出现一次，且只在最终类型分片里
    const copies = rawBucketRows(agent.dir).filter(({ row }) => row.id === rows[0].id)
    assert.equal(copies.length, 1, `${label}：不能留旧类型残留副本`)
    assert.equal(String(copies[0].row.typeId), finalType.id)
    assert.equal(copies[0].bucketTypeId, finalType.id, `${label}：行必须落在它声明的类型分片`)

    const usageRows = readUsage(agent.dir, 200).filter((row) => row.tool === 'exp_record')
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
await check('⑥ intent 只有空白：taskKeyOf 返回空键、工具拒绝空意图且不落库', () => {
  for (const value of ['', '   ', '\n\t\r', '\u00a0\u3000']) {
    let key
    assert.doesNotThrow(() => { key = taskKeyOf(value, '做法') }, `空白 intent（${JSON.stringify(value)}）不应抛错`)
    assert.equal(key, '', `空白 intent（${JSON.stringify(value)}）应返回空键`)
  }

  const agent = newAgent('whitespace-intent')
  assert.throws(
    () => agent.record({ intent: '   ', action: '空白意图动作', outcome: 'unknown' }),
    /intent 与 action 必填/,
    '只有空白的 intent 必须被工具拒绝（不能落成一行业务数据）',
  )
  assert.equal(readStore(agent.dir).experiences.length, 0, '拒绝后不应落库')
  assert.equal(fs.existsSync(manifestFile(agent.dir)), false, '拒绝后不应写出 manifest')
  console.log('       ⑥ 实测：4 种空白意图键均为空串；工具拒绝「intent 与 action 必填」、0 行落库')
})

// ⑦ 类型删除后用旧 typeId 的引用重记
await check('⑦ 类型删除后用旧 typeId 的引用重记：不悬挂、同条合并、索引无幽灵类型', () => {
  // a) 旧 typeId 当 typeName 传回
  const a = newAgent('deleted-typeid')
  a.type({ action: 'create', name: '临时甲' })
  const a0 = a.record({ intent: '删类型意图甲', action: '删类型动作甲', outcome: 'success', typeName: '临时甲' })
  const oldType = readManifestFile(a.dir).types.find((type) => type.name === '临时甲')
  assert.ok(oldType, '前置：临时甲应创建成功')
  const removed = a.type({ action: 'delete', name: '临时甲' })
  assert.equal(removed.deleted, '临时甲')
  assert.equal(removed.moved, 1, '删除类型应把旧行改挂到未分类')
  assert.equal(readStore(a.dir).experiences.filter((row) => row.typeId === oldType.id).length, 0, '删除后旧 typeId 不应再被行引用')
  assert.equal(readStore(a.dir).experiences.find((row) => row.id === a0.id).typeName, '未分类')

  let out
  assert.doesNotThrow(() => {
    out = a.record({ intent: '删类型意图甲', action: '删类型动作甲', outcome: 'success', typeName: oldType.id })
  }, '旧 typeId 引用不应让记录抛错')
  assert.equal(out.action, 'updated', '同 intent+action 应就地合并，而不是新开一条')
  assert.equal(out.hits, 2)
  const storeA = readStore(a.dir)
  assert.equal(storeA.experiences.length, 1, '旧行应就地改类型，不能双份')
  assert.ok(storeA.types.some((type) => type.name === out.typeName), '回执类型必须真实存在')
  assert.deepEqual(danglingTypeIds(a.dir), [], '分片行不能引用已删 typeId')
  assert.deepEqual(danglingIndexRefs(a.dir), [], 'taskIndex 不能引用已删 typeId')
  assert.doesNotThrow(() => a.call('exp_recall', { intent: '删类型意图甲', limit: 5 }), '存在历史旧 typeId 时召回不应抛错')

  // b) 旧类型名重记：typeId 由名字哈希决定，同名重建应得到旧 id，行不悬挂
  const b = newAgent('deleted-name')
  b.type({ action: 'create', name: '临时乙' })
  const b0 = b.record({ intent: '删类型意图乙', action: '删类型动作乙', outcome: 'success', typeName: '临时乙' })
  const oldB = readManifestFile(b.dir).types.find((type) => type.name === '临时乙')
  assert.ok(oldB)
  b.type({ action: 'delete', name: '临时乙' })
  const b1 = b.record({ intent: '删类型意图乙', action: '删类型动作乙', outcome: 'success', typeName: '临时乙' })
  assert.equal(b1.action, 'updated')
  assert.equal(b1.id, b0.id)
  assert.equal(b1.hits, 2)
  const storeB = readStore(b.dir)
  assert.equal(storeB.experiences.length, 1)
  assert.equal(storeB.experiences[0].typeId, oldB.id, '同名重建的 typeId 必须与旧 id 一致（hash 名字），行不悬挂')
  assert.deepEqual(danglingTypeIds(b.dir), [])
  assert.deepEqual(danglingIndexRefs(b.dir), [])
  console.log(`       ⑦ 实测：旧 typeId ${oldType.id} → 新类型「${out.typeName}」同条 hits=${out.hits}；同名重建 id=${oldB.id}、无悬挂`)
})

// ⑧ intent 只有控制字符（本轮唯一红断言：期望空键，实际非空并进索引）
await check('⑧ intent 只有控制字符：taskKeyOf 应返回空键、不参与索引且不崩', () => {
  const controls = ['\u0000', '\u0000\u0001', '\u001f\u007f', '\u0000 \u0001']

  // 先记录实际行为（不提前断言，保证失败时输出仍有完整证据）
  const observed = controls.map((value) => {
    let key
    assert.doesNotThrow(() => { key = taskKeyOf(value, '做法') }, `控制字符 intent（${JSON.stringify(value)}）不应抛错`)
    return { value, key }
  })

  const agent = newAgent('control-intent')
  let out
  assert.doesNotThrow(() => {
    out = agent.record({ intent: '\u0000\u0001', action: '控制字符意图动作', outcome: 'unknown' })
  }, '控制字符 intent 不应让记录抛错')
  const store = readStore(agent.dir)
  assert.equal(store.experiences.length, 1, '控制字符 intent 目前会被接受并落库（记录实际行为）')
  const recordKey = taskKeyOf('\u0000\u0001', '控制字符意图动作')
  const manifest = readManifestFile(agent.dir)
  const indexed = manifest.taskIndex !== null && manifest.taskIndex !== undefined && manifest.taskIndex[recordKey] !== undefined
  console.log(`       ⑧ 实测：控制字符 intent 键=${JSON.stringify(observed.map((item) => item.key))}；工具入口 ${out.action}；落库 1 行；索引命中=${indexed}`)

  for (const item of observed) {
    assert.equal(
      item.key,
      '',
      `只有控制字符的 intent（${JSON.stringify(item.value)}）应返回空键，实际 ${JSON.stringify(item.key)}；该键会进入 taskIndex（实测 indexed=${indexed}）`,
    )
  }
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
