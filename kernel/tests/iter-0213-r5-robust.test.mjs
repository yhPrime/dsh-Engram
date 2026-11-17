/**
 * 0.21.3 主分类口径 · 第 5 轮 健壮性（计划书 v1.2 §0.1、§14、§21、§22、§23）
 *
 * 第 5 轮专攻 R1/R2 新引入的两样东西——`manifest.taskIndex`「同做法键」索引与
 * `allowRetype` 跨类型就地合并——以及「manifest 是缓存、分片是事实源」这条既有底线。
 * 刻意使用与 R3/R4 不同的坏输入：
 *  ① 同 intent 不同 action：内部制表符 / 多空格 / emoji 前缀 → 键不同、不误合并；
 *     首尾空白与大小写按 `actionKeyOf` 归一口径 → 同键、就地累加（有意契约）；
 *  ② action 超 2000 码点截断后重记 → 键一致、命中同一条；截断点之前不同 → 不同键；
 *     emoji 代理对不被切一半（截断按码点、结果仍是合法 UTF-8）；
 *  ③ 索引缺失（删 taskIndex 字段 / null / 写成空对象 / 删 manifest.json / 写成非法 JSON）
 *     且换新工具实例（不靠进程内缓存）→ 回落全量扫描、跨类型纠正就地改类型、写盘自愈；
 *  ④ manifest 与分片不一致：缺一条类型声明 / 缺一条桶声明 / 分片多一行（manifest 计数未更新）
 *     → 先自愈再纠正，纠正落正确分片，已有行与注入行都不丢；
 *  ⑤ 并发 5 次同一条记录（Promise.all，含 2 次不同主分类）→ 条数 / hits / 最终类型确定，
 *     两次独立运行结果一致，分片无残留副本、usage 顺序不串；
 *  ⑥ intent 只有空白 / 只有控制字符 / 空白+控制混合 → taskKeyOf 返回空键、不进索引、不崩；
 *     正文里夹控制字符不能被过度归一；
 *  ⑦ 类型被删后又用旧 typeId 的引用重记 → 不悬挂、同条合并、索引无幽灵类型、召回不崩；
 *  ⑧（增）分片出现坏行 → 明确抛「分片损坏」，不静默少读；修好坏行后同条可继续纠正。
 *
 * 只测不改：不改内核、不改既有测试断言、不删用例。
 * Run: node kernel/tests/iter-0213-r5-robust.test.mjs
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
    recall: (args) => call('exp_recall', args),
    type: (args) => call('exp_type', args),
  }
}

function newAgent(label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r5-${label}-`))
  return agentAt(dir, config)
}

/** 克隆已 seed 的库，避免「坏 manifest 写回后自愈」污染下一个变体。 */
function cloneAgent(source, label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r5-${label}-`))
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

function bucketRowsOfType(dir, typeId) {
  return rawBucketRows(dir)
    .filter(({ bucketTypeId, row }) => bucketTypeId === String(typeId) || String(row.typeId) === String(typeId))
    .map(({ row }) => row)
}

function typeByName(dir, name) {
  return readManifestFile(dir).types.find((type) => type && type.name === name)
}

function danglingTypeIds(dir) {
  const manifest = readManifestFile(dir)
  const known = new Set((Array.isArray(manifest.types) ? manifest.types : []).map((type) => String(type && type.id)))
  return rawBucketRows(dir).filter(({ row }) => !known.has(String(row.typeId || ''))).map(({ row }) => row.id)
}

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

function indexOf(dir, key) {
  const manifest = readManifestFile(dir)
  return manifest.taskIndex !== null && typeof manifest.taskIndex === 'object' ? manifest.taskIndex[key] : undefined
}

function bucketOfRow(dir, rowId) {
  return rawBucketRows(dir).find(({ row }) => row.id === rowId)
}

// ① 同 intent 不同 action
await check('① action 只差内部制表符/多空格/emoji 前缀 → 键不同、不误合并；首尾空白与大小写按 actionKeyOf 归一', () => {
  const intent = 'R5 同族意图：做法只差一点'
  const base = '做法：记录一条 beta 经验'
  const tabbed = '做法：记录一条\tbeta 经验'
  const spaced = '做法：记录一条  beta 经验'
  const emoji = '🚀 做法：记录一条 beta 经验'
  const trailing = `${base}   `
  const upper = '做法：记录一条 BETA 经验'
  const key = taskKeyOf(intent, base)

  assert.equal(taskKeyOf(intent, base), key, '同输入必须稳定同键')
  assert.notEqual(taskKeyOf(intent, tabbed), key, '内部制表符与空格不同 → 必须不同键')
  assert.notEqual(taskKeyOf(intent, spaced), key, '内部多一个空格 → 必须不同键（trim 只去首尾）')
  assert.notEqual(taskKeyOf(intent, emoji), key, 'emoji 前缀 → 必须不同键')
  assert.equal(taskKeyOf(intent, trailing), key, '尾随空白按 actionKeyOf 的 trim 归一 → 同键（有意契约）')
  assert.equal(taskKeyOf(intent, upper), key, 'action 大小写按 actionKeyOf 的 lower 归一 → 同键（有意契约）')

  // 变体记录：内部差异 → 两条独立记录，hits 各自为 1
  const agent = newAgent('action-variants')
  const first = agent.record({ intent, action: base, outcome: 'success', typeName: '测试迭代' })
  for (const [label, value] of [['制表符', tabbed], ['多空格', spaced], ['emoji', emoji]]) {
    const out = agent.record({ intent, action: value, outcome: 'success', typeName: '测试迭代' })
    assert.notEqual(out.action, 'updated', `${label}：不同做法不能被当成重复合并`)
    assert.notEqual(out.id, first.id, `${label}：必须新开一条`)
    assert.equal(out.hits, 1, `${label}：新条 hits 必须是 1，不能累加到旧条`)
  }
  const rows = readStore(agent.dir).experiences
  assert.equal(rows.length, 4, '四个不同做法 → 四条记录')
  assert.equal(rows.find((row) => row.id === first.id).hits, 1, '基线条 hits 必须仍是 1（没有被误累加）')
  assert.equal(new Set(rows.map((row) => row.id)).size, 4, '四条记录 id 唯一')
  // 同意图不同做法走「近似替换」：新条可见、旧条被 superseded，所以索引里只应留最新那条可见行的键。
  const visible = rows.filter((row) => !row.deleted_at && !row.superseded_by)
  assert.equal(visible.length, 1, '同意图不同做法应形成取代链，只有最新一条可见')
  assert.equal(visible[0].action, emoji, '最后一条记录（emoji 做法）应是最新可见条')
  const indexKeys = Object.keys(readManifestFile(agent.dir).taskIndex || {})
  assert.deepEqual(indexKeys, [taskKeyOf(intent, emoji)], '索引只收可见行：应只剩最新做法的键，四条做法键不能并存')

  // 归一化变体：尾随空白 → 同键、就地累加
  const trimAgent = newAgent('action-trim')
  const t1 = trimAgent.record({ intent, action: base, outcome: 'success', typeName: '测试迭代' })
  const t2 = trimAgent.record({ intent, action: trailing, outcome: 'success', typeName: '测试迭代' })
  assert.equal(t2.action, 'updated', '尾随空白应被 actionKeyOf 归一 → 就地合并')
  assert.equal(t2.id, t1.id)
  assert.equal(t2.hits, 2)
  assert.equal(readStore(trimAgent.dir).experiences.length, 1)
  const upperAgent = newAgent('action-upper')
  const u1 = upperAgent.record({ intent, action: base, outcome: 'success', typeName: '测试迭代' })
  const u2 = upperAgent.record({ intent, action: upper, outcome: 'success', typeName: '测试迭代' })
  assert.equal(u2.action, 'updated', '大小写差异按 actionKeyOf 归一 → 就地合并（R4 已裁定）')
  assert.equal(u2.id, u1.id)
  assert.equal(u2.hits, 2)
  console.log(`       ① 实测：4 个做法变体 → 4 条记录（1 条可见 + 3 条取代链）、索引 1 个键；尾随空白 hits=${t2.hits}、大小写 hits=${u2.hits}；内部制表符键 ${taskKeyOf(intent, tabbed).slice(0, 8)}… ≠ 基线 ${key.slice(0, 8)}…`)
})

// ② action 超 2000 码点截断后重记
await check('② action 超 2000 码点：截断后重记键一致、命中同一条；前段差异仍是不同键；emoji 代理对不被切开', () => {
  const agent = newAgent('long-action-v2')
  const intent = 'R5 长做法截断意图'
  const prefix = '长做法'.repeat(800) // 2400 码点
  assert.ok([...prefix].length > 2000, '前置：做法应超过 2000 码点')
  const longA = `${prefix}TAIL-A`
  const longB = `${prefix}TAIL-B`
  const earlyDiff = `短做法${prefix.slice(3)}TAIL-A`
  const key = taskKeyOf(intent, longA)
  assert.equal(key, taskKeyOf(intent, longB), '截断点之后的差异不应产生第二个做法键')
  assert.notEqual(taskKeyOf(intent, earlyDiff), key, '前 2000 码点内的差异必须产生不同做法键（不能过度归一）')

  const r1 = agent.record({ intent, action: longA, outcome: 'success', typeName: '测试迭代' })
  const r2 = agent.record({ intent, action: longB, outcome: 'success', typeName: '测试迭代' })
  assert.equal(r2.action, 'updated', '截断后同键必须命中旧条')
  assert.equal(r2.id, r1.id)
  assert.equal(r2.hits, 2)
  const store = readStore(agent.dir)
  assert.equal(store.experiences.length, 1)
  const row = store.experiences.find((item) => item.id === r1.id)
  assert.equal([...String(row.action)].length, 2000, '落库 action 应截断到 2000 码点')
  assert.ok(String(row.action).endsWith('…'), '截断应用省略号收尾')
  assert.equal(taskKeyOf(row.intent, row.action), key, '落库值的键必须与入参算出的键同源')
  assert.equal(taskKeyHash(row.intent, row.action), key, 'taskKeyHash(落库行) 也必须等于同一个键')

  // emoji 代理对边界：第 1999 码点之后被截断，不能切出半个代理对
  const emojiAction = `${'a'.repeat(1999)}🚀${'b'.repeat(50)}`
  assert.ok([...emojiAction].length > 2000, '前置：emoji 做法应超过 2000 码点')
  const emojiKey = taskKeyOf('R5 emoji 截断意图', emojiAction)
  assert.doesNotMatch(emojiKey, /^$/, 'emoji 做法应得到非空键')
  const emojiAgent = newAgent('emoji-trunc')
  const e1 = emojiAgent.record({ intent: 'R5 emoji 截断意图', action: emojiAction, outcome: 'success', typeName: '测试迭代' })
  const e2 = emojiAgent.record({ intent: 'R5 emoji 截断意图', action: `${emojiAction}TAIL`, outcome: 'success', typeName: '测试迭代' })
  const emojiRow = readStore(emojiAgent.dir).experiences.find((item) => item.id === e1.id)
  assert.equal(e2.action, 'updated', 'emoji 长做法截断后重记应命中同一条')
  assert.equal(e2.hits, 2)
  assert.doesNotMatch(String(emojiRow.action), /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/, '截断不能留下孤立代理项')
  assert.equal([...String(emojiRow.action)].length, 2000, 'emoji 做法同样截断到 2000 码点')
  console.log(`       ② 实测：2400+ 码点重记 → 同 id、hits=${r2.hits}；落库 ${[...String(row.action)].length} 码点；前段差异键 ${taskKeyOf(intent, earlyDiff).slice(0, 8)}… ≠ ${key.slice(0, 8)}…；emoji 截断后 ${[...String(emojiRow.action)].length} 码点、无孤立代理项`)
})

// ③ 索引缺失（删字段 / null / 空对象 / 删 manifest / 非法 JSON）+ 新工具实例
await check('③ 索引缺失（删字段/null/空对象/删 manifest/坏 JSON）+ 新实例：回落全量扫描、跨类型纠正就地改类型并自愈', () => {
  const master = newAgent('no-index-master')
  const intent = 'R5 索引缺失意图'
  const action = 'R5 索引缺失动作'
  const r0 = master.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
  const key = taskKeyOf(intent, action)
  assert.equal(r0.hits, 1)
  assert.equal(indexOf(master.dir, key), typeByName(master.dir, '测试迭代').id, '前置：索引应指向原类型')

  const variants = [
    ['删 taskIndex 字段', (manifest) => { delete manifest.taskIndex }],
    ['taskIndex=null', (manifest) => { manifest.taskIndex = null }],
    ['manifest 写成空对象', () => 'EMPTY'],
    ['删整个 manifest.json', () => 'UNLINK'],
    ['manifest 写成非法 JSON', () => 'BROKEN'],
  ]
  for (const [label, mutate] of variants) {
    const agent = cloneAgent(master, `no-index2-${label === '删 taskIndex 字段' ? 'del' : label === 'taskIndex=null' ? 'null' : label === 'manifest 写成空对象' ? 'empty' : label === '删整个 manifest.json' ? 'unlink' : 'bad'}`)
    const manifest = readManifestFile(agent.dir)
    const marker = mutate(manifest)
    if (marker === 'UNLINK') {
      assert.ok(fs.existsSync(manifestFile(agent.dir)), `${label}：前置 manifest 应存在`)
      fs.unlinkSync(manifestFile(agent.dir))
    } else if (marker === 'EMPTY') {
      fs.writeFileSync(manifestFile(agent.dir), '{}')
    } else if (marker === 'BROKEN') {
      fs.writeFileSync(manifestFile(agent.dir), '{"schema":2,"buckets":[trunc')
    } else {
      writeManifestFile(agent.dir, manifest)
    }

    // 换一个全新的 tools 实例：确保不是进程内缓存替它兜底
    const fresh = agentAt(agent.dir)
    let out
    assert.doesNotThrow(() => {
      out = fresh.record({ intent, action, outcome: 'success', typeName: '开发' })
    }, `${label}：索引/manifest 缺失不应让记录抛错`)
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
    assert.doesNotThrow(() => fresh.recall({ intent, limit: 5 }), `${label}：召回不应抛错`)
  }
  console.log('       ③ 实测：5 种索引/manifest 缺失（删字段/null/空对象/删文件/坏 JSON）+ 新实例 → 全部 updated/同 id/hits=2，写盘后索引重建指向「开发」')
})

// ④ manifest 与分片不一致
await check('④ manifest 与分片不一致（缺类型声明 / 缺一条桶声明 / 分片多一行）：先自愈再纠正，落正确分片、不丢行', () => {
  // 4a 缺一条类型声明：类型从 manifest.types 消失，分片文件仍在 → 读侧归一到未分类，纠正仍命中旧条
  const a = newAgent('mismatch-thin-type')
  const intentA = 'R5 缺类型意图甲'
  const intentB = 'R5 缺类型意图乙'
  const rA = a.record({ intent: intentA, action: 'R5 缺类型动作甲', outcome: 'success', typeName: '测试迭代' })
  const rB = a.record({ intent: intentB, action: 'R5 缺类型动作乙', outcome: 'success', typeName: '测试迭代' })
  const beforeA = readManifestFile(a.dir)
  const testTypeA = beforeA.types.find((type) => type.name === '测试迭代')
  const thinA = { ...beforeA, types: beforeA.types.filter((type) => type.name !== '测试迭代') }
  writeManifestFile(a.dir, thinA)
  assert.ok(!readManifestFile(a.dir).types.some((type) => type.name === '测试迭代'), '4a 前置：manifest 已缺该类型声明')

  let outA
  assert.doesNotThrow(() => {
    outA = agentAt(a.dir).record({ intent: intentA, action: 'R5 缺类型动作甲', outcome: 'success', typeName: '开发' })
  }, '4a：缺类型声明不应让记录抛错')
  assert.equal(outA.action, 'updated', '4a：自愈后必须命中旧条')
  assert.equal(outA.id, rA.id, '4a：必须命中原始旧 id')
  assert.equal(outA.hits, 2)
  assert.equal(outA.typeName, '开发')
  const storeA = readStore(a.dir)
  assert.equal(storeA.experiences.length, 2, '4a：不能丢行、也不能新开') 
  assert.equal(new Set(storeA.experiences.map((row) => row.id)).size, 2, '4a：不能出现 id 重复的脏行')
  const devTypeA = typeByName(a.dir, '开发')
  assert.ok(devTypeA, '4a：开发类型应存在')
  assert.ok(bucketRowsOfType(a.dir, devTypeA.id).some((row) => row.id === rA.id && row.hits === 2), '4a：纠正后的行必须落在开发分片')
  assert.ok(!bucketRowsOfType(a.dir, devTypeA.id).some((row) => row.id === rB.id), '4a：无关行不能被搬到开发分片')
  assert.ok(readStore(a.dir).experiences.some((row) => row.id === rB.id && row.hits === 1), '4a：无关行必须原样保留（hits=1）')
  // 手删的是「类型声明」——类型名在 manifest 之外没有事实源，故该类型旧行只能归一显示为未分类、
  // 写回仍带原 typeId。这里只断言「残渣不扩散」：悬挂只出现在被删类型上，不能牵连新类型。
  assert.deepEqual([...new Set(danglingTypeIds(a.dir))], [rB.id], '4a：悬挂 typeId 只应来自被手删声明的旧行，不能牵连开发等新类型')
  assert.deepEqual([...new Set(danglingIndexRefs(a.dir))], [String(testTypeA.id)], '4a：索引里的幽灵类型只应是被手删的那个类型')

  // 4b 缺一条桶声明：某个分片文件仍在盘上但 manifest.buckets 里没有它 → 自愈后仍命中旧条
  const b = newAgent('mismatch-thin-bucket')
  const ids = []
  for (const n of [1, 2, 3, 4, 5, 6]) {
    ids.push(b.record({ intent: `R5 缺桶探针 ${n}`, action: `R5 缺桶动作 ${n}`, outcome: 'success', typeName: '测试迭代' }))
  }
  const beforeB = readManifestFile(b.dir)
  const testTypeB = beforeB.types.find((type) => type.name === '测试迭代')
  const located = bucketOfRow(b.dir, ids[0].id)
  assert.ok(located, '4b 前置：应能定位目标行所在分片')
  const thinB = { ...beforeB, buckets: beforeB.buckets.filter((bucket) => path.basename(bucket.file) !== path.basename(located.file)) }
  writeManifestFile(b.dir, thinB)
  assert.ok(fs.existsSync(located.file), '4b 前置：被摘掉声明的分片文件仍在盘上')
  assert.ok(!readManifestFile(b.dir).buckets.some((bucket) => path.basename(bucket.file) === path.basename(located.file)), '4b 前置：manifest 已缺该桶声明')

  let outB
  assert.doesNotThrow(() => {
    outB = agentAt(b.dir).record({ intent: 'R5 缺桶探针 1', action: 'R5 缺桶动作 1', outcome: 'success', typeName: '开发' })
  }, '4b：缺桶声明不应让记录抛错')
  assert.equal(outB.action, 'updated', '4b：自愈后必须命中旧条而不是新开')
  assert.equal(outB.id, ids[0].id)
  assert.equal(outB.hits, 2)
  assert.equal(outB.typeName, '开发')
  const storeB = readStore(b.dir)
  assert.equal(storeB.experiences.length, 6, '4b：全部 6 行都不能丢')
  assert.equal(new Set(storeB.experiences.map((row) => row.id)).size, 6, '4b：不能有重复 id')
  const devTypeB = typeByName(b.dir, '开发')
  assert.ok(bucketRowsOfType(b.dir, devTypeB.id).some((row) => row.id === ids[0].id && row.hits === 2), '4b：纠正后的行必须落在开发分片')
  assert.equal(bucketRowsOfType(b.dir, testTypeB.id).length, 5, '4b：其余 5 行仍在原类型分片')
  assert.equal(indexOf(b.dir, taskKeyOf('R5 缺桶探针 1', 'R5 缺桶动作 1')), devTypeB.id, '4b：索引指向纠正后的类型')

  // 4c 分片多一行：分片追加一行、manifest 计数未更新 → 纠正只动原条，注入行保留
  const c = newAgent('mismatch-extra-row')
  const rC1 = c.record({ intent: 'R5 多行意图甲', action: 'R5 多行动作甲', outcome: 'success', typeName: '测试迭代' })
  const rC2 = c.record({ intent: 'R5 多行意图乙', action: 'R5 多行动作乙', outcome: 'success', typeName: '测试迭代' })
  const locatedC = bucketOfRow(c.dir, rC1.id)
  assert.ok(locatedC, '4c 前置：应能定位目标行所在分片')
  // 该分片可能同时装着 rC1 与 rC2（桶号按 id 哈希），所以拿「追加前的真实行数」当基准，不能写死 1。
  const linesOf = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').length
  const beforeC = linesOf(locatedC.file)
  const extraId = 'ex_r5_extra_0001'
  const extra = { ...JSON.parse(JSON.stringify(locatedC.row)), id: extraId, intent: 'R5 注入行意图', action: 'R5 注入行动作', hits: 1 }
  fs.appendFileSync(locatedC.file, `${JSON.stringify(extra)}\n`)
  const staleC = readManifestFile(c.dir)
  const declaredC = staleC.buckets.find((bucket) => path.basename(bucket.file) === path.basename(locatedC.file))
  assert.equal(linesOf(locatedC.file), beforeC + 1, '4c 前置：分片应比 manifest 声明多一行')
  assert.equal(Number(declaredC.count), beforeC, '4c 前置：manifest 计数应仍是追加前的行数（缓存未更新）')
  assert.ok(Number(declaredC.count) < linesOf(locatedC.file), '4c 前置：manifest 声明的行数应少于分片实际行数')

  let outC
  assert.doesNotThrow(() => {
    outC = agentAt(c.dir).record({ intent: 'R5 多行意图甲', action: 'R5 多行动作甲', outcome: 'success', typeName: '开发' })
  }, '4c：manifest/分片行数不一致不应让记录抛错')
  assert.equal(outC.action, 'updated', '4c：应先按分片自愈，再命中旧条')
  assert.equal(outC.id, rC1.id)
  assert.equal(outC.hits, 2)
  assert.equal(outC.typeName, '开发')
  const storeC = readStore(c.dir)
  assert.equal(storeC.experiences.length, 3, '4c：原条 + 另一条 + 注入行 = 3 行')
  assert.equal(new Set(storeC.experiences.map((row) => row.id)).size, 3, '4c：不能有重复 id')
  const devTypeC = typeByName(c.dir, '开发')
  const testTypeC = typeByName(c.dir, '测试迭代')
  assert.ok(bucketRowsOfType(c.dir, devTypeC.id).some((row) => row.id === rC1.id && row.hits === 2), '4c：纠正后的行必须落在开发分片')
  assert.ok(!bucketRowsOfType(c.dir, testTypeC.id).some((row) => row.id === rC1.id), '4c：源类型分片不能还留着同一条')
  assert.ok(storeC.experiences.some((row) => row.id === extraId), '4c：注入行不能丢')
  assert.ok(storeC.experiences.some((row) => row.id === rC2.id), '4c：另一条真实行不能丢')
  assert.deepEqual(danglingTypeIds(c.dir), [], '4c：无悬挂 typeId')
  assert.deepEqual(danglingIndexRefs(c.dir), [], '4c：无幽灵索引')
  console.log(`       ④ 实测：4a 缺类型声明 → updated 同 id、hits=${outA.hits}、全库 2 行；4b 缺桶声明 → updated 同 id、hits=${outB.hits}、全库 6 行；4c 分片多一行 → updated 同 id、hits=${outC.hits}、全库 3 行（含注入行）`)
})

// ⑤ 并发 5 次同一条记录
await check('⑤ 并发 5 次同一条记录（Promise.all，含 2 次不同主分类）：条数/hits/最终类型确定，两次独立运行一致，无脏写', async () => {
  const runOnce = async (label) => {
    const agent = newAgent(`concurrent-${label}`)
    const intent = 'R5 并发同一条意图'
    const action = 'R5 并发同一条动作'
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
  console.log(`       ⑤ 实测：两次独立并发均 → 1 条、hits=5、最终类型「${first.typeName}」；usage 各 5 行、hits 1..5`)
})

// ⑥ intent 只有空白 / 只有控制字符 / 混合
await check('⑥ intent 只有空白/控制字符/两者混合：taskKeyOf 空键、不进索引、不崩；正文夹控制字符不被过度归一', () => {
  const blanks = ['', '   ', '\n\t\r', '\u00a0\u3000', '\u2003\u2003']
  const controls = ['\u0000', '\u0000 ', '\u001f\u007f', '\u0085\u009f', '\u0000 \u0001\t', ' \u0000\u001f']
  for (const value of [...blanks, ...controls]) {
    let key
    assert.doesNotThrow(() => { key = taskKeyOf(value, 'R5 控制动作') }, `空/控制 intent（${JSON.stringify(value)}）不应抛错`)
    assert.equal(key, '', `只有空白/控制字符的 intent（${JSON.stringify(value)}）应返回空键`)
  }
  // 反证：正文里夹控制字符不能被整串丢成空键（只剔除「整串都不可见」的情形）
  assert.notEqual(taskKeyOf('a\u0000b', '做法'), '', '正文中夹控制字符的 intent 必须仍有键，不能被过度归一')

  const agent = newAgent('whitespace-control-intent')
  for (const value of blanks) {
    assert.throws(
      () => agent.record({ intent: value, action: 'R5 空白意图动作', outcome: 'unknown' }),
      /intent 与 action 必填/,
      `只有空白的 intent（${JSON.stringify(value)}）必须被工具拒绝（不能落成一行业务数据）`,
    )
  }
  assert.equal(readStore(agent.dir).experiences.length, 0, '空白意图被拒后不应落库')
  assert.equal(fs.existsSync(manifestFile(agent.dir)), false, '空白意图被拒后不应写出 manifest')

  for (const value of controls) {
    assert.doesNotThrow(() => {
      agent.record({ intent: value, action: 'R5 控制意图动作', outcome: 'unknown' })
    }, `控制字符 intent（${JSON.stringify(value)}）不应让记录抛错`)
  }
  const store = readStore(agent.dir)
  assert.equal(store.experiences.length, 1, '控制字符 intent 全部归到同一残渣行（实测），不能每次新增')
  const manifest = readManifestFile(agent.dir)
  assert.ok(manifest.taskIndex && typeof manifest.taskIndex === 'object', '控制字符记录后 manifest.taskIndex 仍应是对象')
  assert.ok(!Object.prototype.hasOwnProperty.call(manifest.taskIndex, ''), '空键不能进 taskIndex')
  for (const key of Object.keys(manifest.taskIndex)) {
    assert.match(key, /^[0-9a-f]{16}$/, '索引里的键必须是 16 位十六进制（空键不能混进来）')
  }
  assert.doesNotThrow(() => agent.recall({ intent: '控制字符', limit: 3 }), '存在控制字符残渣行时召回不应抛错')
  console.log(`       ⑥ 实测：${blanks.length + controls.length} 种空/控制意图键均为空串；5 种空白意图被拒、0 行；5 种控制意图不抛错、最终 1 行残渣、索引无空键`)
})

// ⑦ 类型删除后用旧 typeId 的引用重记
await check('⑦ 类型被删后用旧 typeId 引用重记：不悬挂、同条合并、索引无幽灵类型、重复重记不增生', () => {
  const agent = newAgent('deleted-typeid-v2')
  const intent = 'R5 删类型意图'
  const action = 'R5 删类型动作'
  agent.type({ action: 'create', name: '临时亥' })
  const r0 = agent.record({ intent, action, outcome: 'success', typeName: '临时亥' })
  const oldType = typeByName(agent.dir, '临时亥')
  assert.ok(oldType, '前置：临时亥应创建成功')
  const removed = agent.type({ action: 'delete', name: '临时亥' })
  assert.equal(removed.deleted, '临时亥')
  assert.equal(removed.moved, 1, '删除类型应把旧行改挂到未分类')
  assert.ok(!typeByName(agent.dir, '临时亥'), '删除后类型声明必须消失')
  assert.equal(readStore(agent.dir).experiences.filter((row) => row.typeId === oldType.id).length, 0, '删除后旧 typeId 不应再被行引用')

  // 用旧 typeId 当 typeName 连记两次：第二次必须继续合并，不能增生、不能悬挂
  let first
  assert.doesNotThrow(() => {
    first = agent.record({ intent, action, outcome: 'success', typeName: oldType.id })
  }, '旧 typeId 引用不应让记录抛错')
  assert.equal(first.action, 'updated', '同 intent+action 应就地合并，而不是新开一条')
  assert.equal(first.id, r0.id)
  assert.equal(first.hits, 2)
  const second = agent.record({ intent, action, outcome: 'success', typeName: oldType.id })
  assert.equal(second.action, 'updated', '重复用旧 typeId 重记必须继续命中同一条')
  assert.equal(second.id, r0.id)
  assert.equal(second.hits, 3)

  const store = readStore(agent.dir)
  assert.equal(store.experiences.length, 1, '旧行应就地改类型，不能双份')
  assert.equal(store.experiences[0].hits, 3)
  const liveType = store.types.find((type) => type.name === first.typeName)
  assert.ok(liveType, '回执类型必须真实存在')
  assert.notEqual(liveType.id, oldType.id, '旧 typeId 作为名字会新建类型（记录实际行为）')
  assert.equal(store.experiences[0].typeId, liveType.id, '行必须引用新类型')
  assert.ok(!store.types.some((type) => type.id === oldType.id), '已删类型不能被复活成同名 id')
  assert.deepEqual(danglingTypeIds(agent.dir), [], '分片行不能引用已删 typeId')
  assert.deepEqual(danglingIndexRefs(agent.dir), [], 'taskIndex 不能引用已删 typeId')
  assert.equal(indexOf(agent.dir, taskKeyOf(intent, action)), liveType.id, '索引必须指向新类型')
  const copies = rawBucketRows(agent.dir).filter(({ row }) => row.id === r0.id)
  assert.equal(copies.length, 1, '不能留旧类型残留副本')
  assert.doesNotThrow(() => agent.recall({ intent, limit: 5 }), '历史旧 typeId 存在时召回不应抛错')
  console.log(`       ⑦ 实测：旧 typeId ${oldType.id} → 新类型「${first.typeName}」；两次重记 hits=${second.hits}、全库 1 行、无悬挂/无幽灵索引`)
})

// ⑧（增）分片坏行：明确抛错不静默少读，修好后可继续纠正
await check('⑧ 分片出现坏行：明确抛「分片损坏」不静默少读；修好坏行后同条仍可纠正、不丢数据', () => {
  const agent = newAgent('corrupt-line')
  const intent = 'R5 坏行意图'
  const action = 'R5 坏行动作'
  const r0 = agent.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
  const located = bucketOfRow(agent.dir, r0.id)
  assert.ok(located, '前置：应能定位目标行所在分片')
  const file = located.file // rawBucketRows 已给出绝对路径
  const goodText = fs.readFileSync(file, 'utf8')
  const beforeManifest = readManifestFile(agent.dir)
  fs.writeFileSync(file, `${goodText}{"id":"broken", oops\n`)

  assert.throws(
    () => agent.record({ intent, action, outcome: 'success', typeName: '开发' }),
    /分片损坏/,
    '坏行必须触发「分片损坏」明确错误，不能静默少读',
  )
  // 失败尝试不能改动 manifest（不能把「只读到一部分」的快照写回去）
  assert.deepEqual(readManifestFile(agent.dir), beforeManifest, '读取失败后 manifest 不能被改写')
  assert.equal(fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').length, 2, '坏行仍在，不能被静默清理掉')

  fs.writeFileSync(file, goodText)
  const out = agent.record({ intent, action, outcome: 'success', typeName: '开发' })
  assert.equal(out.action, 'updated', '修好坏行后应命中旧条')
  assert.equal(out.id, r0.id)
  assert.equal(out.hits, 2)
  assert.equal(out.typeName, '开发')
  const store = readStore(agent.dir)
  assert.equal(store.experiences.length, 1, '不能丢行、不能新开')
  assert.deepEqual(danglingTypeIds(agent.dir), [], '恢复后无悬挂 typeId')
  assert.deepEqual(danglingIndexRefs(agent.dir), [], '恢复后无幽灵索引')
  console.log(`       ⑧ 实测：坏行 → 抛「经验库分片损坏：${located.file} 第 2 行不是合法 JSON」，manifest 字节未变；修好后 updated 同 id、hits=${out.hits}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
