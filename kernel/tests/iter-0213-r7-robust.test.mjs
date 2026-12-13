/**
 * 0.21.3 主分类口径 · 第 7 轮 健壮性（计划书 v1.2 §0.1、§14、§21、§22、§23、§24）
 *
 * 第 7 轮继续「坏输入 + 并发 + 一致性」，但每条都换 R1~R6 没打过的坏输入：
 *  ① `manifest.taskIndex` 被写坏：值不是字符串（数字 0 / 布尔 true / 对象 / 数字数组 [1,2]）/
 *     值 5000 字符垃圾 / 附加 20000 字符超长键 → 记录与召回都不崩；**非 typeId 形态的值不能让
 *     同一条重开**（索引只是定位器，解析不出 typeId 必须像索引缺失一样退慢路径）；
 *  ② 分片缺两行 / 末行半截 JSON / 多一行非对象行（null、123）→ 拒绝用不完整快照重建、manifest
 *     字节不改、错误信息不得谎报实际行数；修回后同条仍可纠正；
 *  ③ 分片多一行（跨类型的新 id，塞进别的类型分片）/ 重复 id 的两个方向（正确副本在后 / 在前）→
 *     合并与计数仍自洽：行不能丢、stats.visible 与桶声明/实际行数一致；
 *  ④ 并发 6 次同一 intent+action（2 次不同类型、1 次 origin=auto、其余不带类型继承）→
 *     最终条数 / hits / 类型确定，两次独立运行归一化快照一致；
 *  ⑤ intent 含 `\u2028`+NUL / 零宽字符-only / RTL 阿拉伯标记 / ZWJ emoji → 键与落库/索引同源、不崩；
 *  ⑥ 10 万码点 action（1999 ASCII+emoji 边界 / 1998 ASCII+emoji / ZWJ 家庭 emoji）→ 截断到 2000
 *     码点、键与落库同源、不劈代理对、截断点后的变化仍命中同一条；
 *  ⑦ 类型被删后旧条仍在 → 重记不悬挂、`engram_type list` 与可见行一致、索引不引用已删类型；
 *  ⑧ `usage.jsonl` 轮转（`usageLogMaxBytes=1024`，45 次召回多次轮转）→ shadow 行仍可读；把 `.1`
 *     末行人为截断后 `readUsage` 仍不崩、只返回合法行。
 *
 * 只测不改：不改内核、不改既有测试断言、不删用例、不 commit/push/install/重启。
 * Run: node kernel/tests/iter-0213-r7-robust.test.mjs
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r7-${label}-`))
  return agentAt(dir, config)
}

/** 克隆已 seed 的库：坏 manifest / 坏分片只在副本上做，避免互相污染。 */
function cloneAgent(source, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r7-${label}-`))
  fs.cpSync(source.dir, dir, { recursive: true })
  return agentAt(dir)
}

function manifestFile(dir) {
  return path.join(dir, 'manifest.json')
}

function readManifest(dir) {
  return JSON.parse(fs.readFileSync(manifestFile(dir), 'utf8'))
}

function writeManifest(dir, manifest) {
  fs.writeFileSync(manifestFile(dir), JSON.stringify(manifest))
}

function typeByName(dir, name) {
  const manifest = readManifest(dir)
  return (Array.isArray(manifest.types) ? manifest.types : []).find((type) => type && type.name === name)
}

/** 按 manifest 读分片原始行（正常状态下用；坏行场景只数行数，不解析）。 */
function rawRows(dir) {
  if (!fs.existsSync(manifestFile(dir))) return []
  const manifest = readManifest(dir)
  const rows = []
  for (const bucket of Array.isArray(manifest.buckets) ? manifest.buckets : []) {
    const file = path.join(dir, String(bucket.file || ''))
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      rows.push({ file, line, row: JSON.parse(line), bucketTypeId: String(bucket.typeId || '') })
    }
  }
  return rows
}

/** 每个桶：manifest 声明的 count vs 文件实际非空行数（坏行也能数）。 */
function bucketStats(dir) {
  const manifest = readManifest(dir)
  return (Array.isArray(manifest.buckets) ? manifest.buckets : []).map((bucket) => {
    const file = path.join(dir, String(bucket.file || ''))
    const actual = fs.existsSync(file)
      ? fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').length
      : 0
    return { file: String(bucket.file || ''), typeId: String(bucket.typeId || ''), declared: Number(bucket.count) || 0, actual }
  })
}

function bucketCountSum(dir) {
  return bucketStats(dir).reduce((sum, item) => sum + item.actual, 0)
}

function danglingTypeIds(dir) {
  const manifest = readManifest(dir)
  const known = new Set((Array.isArray(manifest.types) ? manifest.types : []).map((type) => String(type && type.id)))
  return rawRows(dir).filter(({ row }) => !known.has(String(row.typeId || ''))).map(({ row }) => row.id)
}

/** taskIndex 的每个值都必须只引用 manifest.types 里存在的 typeId（R6-D3 同源：不留幽灵类型）。 */
function danglingIndexValues(dir) {
  const manifest = readManifest(dir)
  const known = new Set((Array.isArray(manifest.types) ? manifest.types : []).map((type) => String(type && type.id)))
  const index = manifest.taskIndex !== null && typeof manifest.taskIndex === 'object' && !Array.isArray(manifest.taskIndex)
    ? manifest.taskIndex
    : {}
  const bad = []
  for (const [key, value] of Object.entries(index)) {
    for (const typeId of String(value === undefined || value === null ? '' : value).split(',')) {
      const id = typeId.trim()
      if (id !== '' && !known.has(id)) bad.push(`${key.slice(0, 8)}=${id}`)
    }
  }
  return bad
}

function indexOf(dir, key) {
  const manifest = readManifest(dir)
  return manifest.taskIndex !== null && typeof manifest.taskIndex === 'object' && !Array.isArray(manifest.taskIndex)
    ? manifest.taskIndex[key]
    : undefined
}

function copiesOfRow(dir, rowId) {
  return rawRows(dir).filter(({ row }) => row.id === rowId)
}

function visibleRows(dir) {
  return readStore(dir).experiences
}

/** 一次写入后：行数 / 唯一 id / stats.visible / 桶声明合计是否与磁盘一致。 */
function consistency(dir) {
  const rows = visibleRows(dir)
  const unique = new Set(rows.map((row) => row.id)).size
  const manifest = readManifest(dir)
  const stats = manifest.stats !== null && typeof manifest.stats === 'object' ? manifest.stats : {}
  const declaredSum = bucketStats(dir).reduce((sum, item) => sum + item.declared, 0)
  const actualSum = bucketStats(dir).reduce((sum, item) => sum + item.actual, 0)
  return {
    rows: rows.length,
    unique,
    visible: Number(stats.visible),
    declaredSum,
    actualSum,
    buckets: bucketStats(dir),
    danglingRows: danglingTypeIds(dir),
    danglingIndex: danglingIndexValues(dir),
    duplicates: manifest.duplicates,
    rows_: rows,
  }
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/

// ① taskIndex 被写坏（新坏法：非字符串值 / 垃圾值 / 超长键）
await check('① taskIndex 被写坏（值非字符串/垃圾/超长键）：记录与召回不崩；非 typeId 形态的值不得让同一条重开', () => {
  const base = newAgent('bad-index')
  const intent = 'R7 坏索引意图'
  const action = 'R7 坏索引动作'
  const r0 = base.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
  const key = taskKeyOf(intent, action)
  const oldType = typeByName(base.dir, '测试迭代')
  assert.ok(oldType, '前置：测试迭代应存在')

  const attempt = (label, mutate) => {
    const agent = cloneAgent(base, `bad-index-${label.replace(/[^\w]/g, '_')}`)
    const manifest = readManifest(agent.dir)
    mutate(manifest)
    writeManifest(agent.dir, manifest)
    // 换全新 tools 实例：排除进程内缓存替坏索引兜底。
    const fresh = agentAt(agent.dir)
    let out = null
    let recordError = null
    let recallError = null
    try {
      out = fresh.record({ intent, action, outcome: 'success', typeName: '开发' })
    } catch (error) {
      recordError = error
    }
    try {
      fresh.recall({ intent, limit: 3 })
    } catch (error) {
      recallError = error
    }
    const rows = readStore(agent.dir).experiences
    const unique = new Set(rows.map((row) => row.id)).size
    const devType = typeByName(agent.dir, '开发')
    return {
      agent,
      out,
      recordError,
      recallError,
      rows,
      unique,
      indexOk: String(indexOf(agent.dir, key) || '') === String(devType && devType.id),
    }
  }

  const problems = []
  const summarize = (label, result) => {
    if (result.recordError !== null) return `${label}：记录抛错（${result.recordError.message}）`
    if (result.recallError !== null) return `${label}：召回抛错（${result.recallError.message}）`
    if (result.out === null) return `${label}：记录无回执`
    if (result.out.action !== 'updated' || result.out.id !== r0.id || result.out.hits !== 2 || result.rows.length !== 1 || result.unique !== 1 || !result.indexOk) {
      return `${label}：action=${result.out.action} 同 id=${result.out.id === r0.id} hits=${result.out.hits} 全库=${result.rows.length} 行/唯一=${result.unique} 索引指向新类型=${result.indexOk}`
    }
    return ''
  }

  const structural = [
    ['taskIndex 写成字符串', (manifest) => { manifest.taskIndex = 'oops' }],
    ['taskIndex 写成数组', (manifest) => { manifest.taskIndex = [] }],
    ['taskIndex 写成 null', (manifest) => { manifest.taskIndex = null }],
    ['taskIndex 写成数字 42', (manifest) => { manifest.taskIndex = 42 }],
    ['taskIndex 写成布尔 true', (manifest) => { manifest.taskIndex = true }],
  ]
  for (const [label, mutate] of structural) {
    const problem = summarize(label, attempt(label, mutate))
    if (problem !== '') problems.push(problem)
  }

  // 附加 20000 字符超长键：真键不动，索引仍能定位旧条。
  const longKeyResult = attempt('超长 20000 字符键', (manifest) => {
    manifest.taskIndex['k'.repeat(20000)] = oldType.id
  })
  const longKeyProblem = summarize('超长 20000 字符键', longKeyResult)
  if (longKeyProblem !== '') problems.push(longKeyProblem)

  // 非 typeId 形态的值（数字/布尔/对象/数字数组/超长垃圾串）：解析不出 typeId → 必须退慢路径。
  const junk = [
    ['值 = 数字 0', 0],
    ['值 = 布尔 true', true],
    ['值 = 对象 {typeId}', { typeId: 'ty_deadbeef' }],
    ['值 = 数字数组 [1,2]', [1, 2]],
    ['值 = 5000 字符垃圾', 'z'.repeat(5000)],
  ]
  for (const [label, value] of junk) {
    const problem = summarize(label, attempt(label, (manifest) => { manifest.taskIndex[key] = value }))
    if (problem !== '') problems.push(problem)
  }

  // 回归控制：R6-D1 已修的三种空候选集坏值必须仍命中旧条。
  const emptyValues = [
    ['值 = 空数组', []],
    ['值 = null', null],
    ['值 = 空串', ''],
  ]
  for (const [label, value] of emptyValues) {
    const problem = summarize(label, attempt(label, (manifest) => { manifest.taskIndex[key] = value }))
    if (problem !== '') problems.push(`回归：${problem}`)
  }

  assert.deepEqual(problems, [], `坏 taskIndex 必须回落慢路径就地纠正、不能重开同一条：\n${problems.join('\n')}`)

  // 合法但未知的 typeId（ty_deadbeef）不判「不得重开」：R5 ④a 的契约是「类型声明漂移不牵连分片读取」，
  // 这个形态可能对应仍然在盘上的旧类型分片。这里只要求不崩 + 写后统计自洽。
  const unknown = attempt('值 = 合法但未知 ty_deadbeef', (manifest) => { manifest.taskIndex[key] = 'ty_deadbeef' })
  assert.equal(unknown.recordError, null, '未知 typeId：不能抛错')
  assert.equal(unknown.recallError, null, '未知 typeId：召回不能抛错')
  const unknownState = consistency(unknown.agent.dir)
  assert.equal(unknownState.danglingRows.length, 0, '未知 typeId：不能留悬挂行')
  assert.equal(unknownState.danglingIndex.length, 0, '未知 typeId：写后索引必须只引用存在的类型')
  assert.equal(unknownState.rows, unknownState.unique, '未知 typeId：行与唯一 id 必须一致')
  assert.equal(unknownState.visible, unknownState.unique, '未知 typeId：stats.visible 必须等于实际行数')
  assert.equal(unknownState.declaredSum, unknownState.actualSum, '未知 typeId：桶声明必须等于实际行数')
  console.log(`       ① 实测：结构性坏法 ${structural.length} 种 + 超长键全部命中旧条；空候选集 ${emptyValues.length} 种回归通过；非 typeId 形态 ${junk.length} 种里 ${problems.length} 种重开；未知 typeId 写后 ${unknownState.rows} 行/visible ${unknownState.visible} 自洽`)
})

// ② 分片缺行 / 半行 / 非法多行
await check('② 分片缺两行 / 末行半截 JSON / 多一行非对象：拒绝用不完整快照、manifest 字节不改、错误信息不谎报行数，修回可纠正', () => {
  const base = newAgent('read-integrity')
  for (let index = 1; index <= 12; index += 1) {
    base.record({ intent: `R7 读完整意图 ${index}`, action: `R7 读完整动作 ${index}`, outcome: 'success', typeName: '测试迭代' })
  }
  assert.equal(rawRows(base.dir).length, 12, '前置：分片应有 12 行')
  const buckets = bucketStats(base.dir)
  const target = buckets.sort((left, right) => right.declared - left.declared)[0]
  assert.ok(target && target.declared >= 3, '前置：应有一个声明 ≥3 行的桶')
  const targetFile = path.join(base.dir, target.file)
  const goodText = fs.readFileSync(targetFile, 'utf8')
  const goodLines = goodText.split('\n').filter((line) => line.trim() !== '')

  // 2a 缺两行：声明 6、实际 4 → 必须明确报「分片损坏」，manifest 一个字节不改。
  const missing = cloneAgent(base, 'missing-two')
  const missingFile = path.join(missing.dir, target.file)
  fs.writeFileSync(missingFile, `${goodLines.slice(0, goodLines.length - 2).join('\n')}\n`)
  const missingBefore = fs.readFileSync(manifestFile(missing.dir))
  let missingError = null
  try {
    agentAt(missing.dir).record({ intent: 'R7 读完整意图 2', action: 'R7 读完整动作 2', outcome: 'success', typeName: '开发' })
  } catch (error) {
    missingError = error
  }
  assert.ok(missingError !== null, '2a：缺两行必须明确报错')
  assert.match(String(missingError.message), /分片损坏/, `2a：错误应是「分片损坏」，实测：${missingError.message}`)
  assert.deepEqual(fs.readFileSync(manifestFile(missing.dir)), missingBefore, '2a：读取失败后 manifest 一个字节都不能改')
  // 修回：同一条仍可纠正，行不丢。
  fs.writeFileSync(missingFile, goodText)
  const fixed = agentAt(missing.dir).record({ intent: 'R7 读完整意图 2', action: 'R7 读完整动作 2', outcome: 'success', typeName: '开发' })
  assert.equal(fixed.action, 'updated', '2a：修回后应命中旧条')
  assert.equal(fixed.hits, 2, '2a：hits 必须累加')
  assert.equal(visibleRows(missing.dir).length, 12, '2a：修回后 12 行不丢')

  // 2b 末行半截 JSON → 明确报第 N 行不是合法 JSON，不是「0 行」。
  const half = cloneAgent(base, 'half-line')
  const halfFile = path.join(half.dir, target.file)
  fs.writeFileSync(halfFile, goodText.slice(0, goodText.length - 30))
  let halfError = null
  try {
    agentAt(half.dir).record({ intent: 'R7 读完整意图 2', action: 'R7 读完整动作 2', outcome: 'success', typeName: '开发' })
  } catch (error) {
    halfError = error
  }
  assert.ok(halfError !== null, '2b：半截 JSON 必须明确报错')
  assert.match(String(halfError.message), /不是合法 JSON/, `2b：应点名「不是合法 JSON」，实测：${halfError.message}`)

  // 2c 多一行非对象（null）：必须拒绝重建，且错误信息不得把 6 行有效数据说成「实际 0 行」。
  const extra = cloneAgent(base, 'extra-null')
  const extraFile = path.join(extra.dir, target.file)
  fs.appendFileSync(extraFile, 'null\n')
  const extraBefore = fs.readFileSync(manifestFile(extra.dir))
  let extraError = null
  try {
    agentAt(extra.dir).record({ intent: 'R7 读完整意图 2', action: 'R7 读完整动作 2', outcome: 'success', typeName: '开发' })
  } catch (error) {
    extraError = error
  }
  assert.ok(extraError !== null, '2c：非法行必须明确报错，不能静默接受')
  assert.match(String(extraError.message), /分片损坏/, `2c：错误应是「分片损坏」，实测：${extraError.message}`)
  assert.deepEqual(fs.readFileSync(manifestFile(extra.dir)), extraBefore, '2c：失败后 manifest 一个字节都不能改')
  const reportedActual = /实际\s*(\d+)\s*行/.exec(String(extraError.message))
  const reported = reportedActual === null ? null : Number(reportedActual[1])
  assert.ok(
    /不是对象/.test(String(extraError.message)) || (reported !== null && reported >= goodLines.length),
    `2c：错误信息必须点名非法行或报告真实行数（≥${goodLines.length}），实测：${extraError.message}`,
  )
  // 去除非法行后恢复可写。
  fs.writeFileSync(extraFile, goodText)
  const recovered = agentAt(extra.dir).record({ intent: 'R7 读完整意图 2', action: 'R7 读完整动作 2', outcome: 'success', typeName: '开发' })
  assert.equal(recovered.action, 'updated', '2c：去掉非法行后应命中旧条')
  assert.equal(visibleRows(extra.dir).length, 12, '2c：恢复后 12 行不丢')
  console.log(`       ② 实测：缺两行 →「${String(missingError.message).slice(0, 42)}…」、manifest 字节未变、修回 updated/hits=${fixed.hits}/12 行；半行 →「${String(halfError.message).slice(-18)}」；多 null 行 →「${String(extraError.message).slice(0, 52)}…」`)
})

// ③ 分片多一行 / 重复 id
await check('③ 分片多一行（跨类型新 id）/ 重复 id 两个方向：行不能丢、stats 与桶计数一致', () => {
  const problems = []

  const seed = (label) => {
    const agent = newAgent(label)
    for (let index = 1; index <= 4; index += 1) {
      agent.record({ intent: `${label} 意图 ${index}`, action: `${label} 动作 ${index}`, outcome: 'success', typeName: '测试迭代' })
    }
    agent.type({ action: 'create', name: '开发' })
    const dev = agent.record({ intent: `${label} 开发意图`, action: `${label} 开发动作`, outcome: 'success', typeName: '开发' })
    return { agent, dev }
  }

  const stateOf = (agent) => {
    const state = consistency(agent.dir)
    const names = new Map((readManifest(agent.dir).types || []).map((type) => [String(type.id), type.name]))
    return { ...state, typeNameOfId: (id) => names.get(String(id)) }
  }

  // 3a 跨类型多一行：新 id 的开发行被塞进测试迭代分片（唯一副本在错分片）。
  {
    const { agent } = seed('R7-多行')
    const rows = rawRows(agent.dir)
    const testRow = rows.find(({ row }) => row.intent === 'R7-多行 意图 1')
    const devRow = rows.find(({ row }) => row.intent === 'R7-多行 开发意图')
    assert.ok(testRow && devRow, '3a 前置：应能定位测试/开发行')
    const clone = cloneAgent(agent, 'extra-cross')
    const extraId = 'ex_r7_extra_new_0001'
    fs.appendFileSync(path.join(clone.dir, path.relative(agent.dir, testRow.file)), `${JSON.stringify({ ...devRow.row, id: extraId, intent: 'R7 多行额外意图', action: 'R7 多行额外动作' })}\n`)
    const injected = stateOf(clone)
    if (injected.rows !== 6 || !injected.rows_.some((row) => row.id === extraId) || injected.visible !== 6) {
      problems.push(`3a 注入后读视图=${injected.rows} 行/visible=${injected.visible}（期望 6/6 且含 ${extraId}）`)
    }
    const out = agentAt(clone.dir).record({ intent: 'R7-多行 意图 2', action: 'R7-多行 动作 2', outcome: 'success', typeName: '测试迭代' })
    const after = stateOf(clone)
    const expectedRows = 6
    const ok = out.action === 'updated'
      && after.rows === expectedRows
      && after.unique === expectedRows
      && after.rows_.some((row) => row.id === extraId)
      && after.visible === expectedRows
      && after.declaredSum === expectedRows
      && after.actualSum === expectedRows
      && after.danglingRows.length === 0
      && after.danglingIndex.length === 0
    if (!ok) {
      problems.push(`3a 跨类型多一行（新 id 唯一副本在错分片）→ 重记后全库 ${after.rows} 行/唯一 ${after.unique}（期望 6/6）、注入行仍在=${after.rows_.some((row) => row.id === extraId)}、stats.visible=${after.visible}、桶声明合计=${after.declaredSum}、实际行合计=${after.actualSum}`)
    }
  }

  // 3b/3c 重复 id：同一行复制进另一类型分片。正确副本在前 / 在后两个方向。
  for (const direction of ['forward', 'reverse']) {
    const { agent, dev } = seed(`R7-重复-${direction}`)
    const rows = rawRows(agent.dir)
    const testRow = rows.find(({ row }) => row.intent === `R7-重复-${direction} 意图 1`)
    const devRow = rows.find(({ row }) => row.intent === `R7-重复-${direction} 开发意图`)
    assert.ok(testRow && devRow, `3 ${direction} 前置：应能定位测试/开发行`)
    const clone = cloneAgent(agent, `dup-${direction}`)
    const testName = path.basename(testRow.file)
    const devName = path.basename(devRow.file)
    if (direction === 'forward') {
      // 正确副本（测试迭代分片）文件名更早 → 去重时强副本先出现。
      assert.ok(testName < devName, `3 ${direction} 前置：正确副本文件应更早（${testName} < ${devName}）`)
      fs.appendFileSync(path.join(clone.dir, path.relative(agent.dir, devRow.file)), `${testRow.line}\n`)
    } else {
      // 正确副本（开发分片）文件名更晚 → 弱副本先出现，R6 的测试没有打过这个方向。
      assert.ok(devName > testName, `3 ${direction} 前置：正确副本文件应更晚（${devName} > ${testName}）`)
      fs.appendFileSync(path.join(clone.dir, path.relative(agent.dir, testRow.file)), `${devRow.line}\n`)
    }
    const before = stateOf(clone)
    const devCopiesBefore = copiesOfRow(clone.dir, dev.id).length
    if (direction === 'forward') {
      assert.equal(before.duplicates, 1, '3 forward：重建时应恰好看到 1 份多余副本')
    }
    if (before.rows !== 5 || before.unique !== 5 || !before.rows_.some((row) => row.id === dev.id) || before.visible !== 5) {
      problems.push(`3 ${direction} 去重后读视图：全库 ${before.rows} 行/唯一 ${before.unique}、开发条仍在=${before.rows_.some((row) => row.id === dev.id)}、stats.visible=${before.visible}（期望 5/5/在/5；盘上该 id ${devCopiesBefore} 份、duplicates=${before.duplicates}）`)
    }
    const out = agentAt(clone.dir).record({ intent: `R7-重复-${direction} 意图 2`, action: `R7-重复-${direction} 动作 2`, outcome: 'success', typeName: '测试迭代' })
    const after = stateOf(clone)
    const copies = copiesOfRow(clone.dir, dev.id).length
    if (direction === 'forward') {
      assert.equal(after.duplicates, undefined, '3 forward：写盘收敛后 duplicates 标记必须清除')
      assert.equal(copies, 1, '3 forward：盘上该 id 应只剩 1 份')
    }
    const ok = out.action === 'updated'
      && after.rows === 5
      && after.unique === 5
      && after.rows_.some((row) => row.id === dev.id)
      && after.visible === 5
      && after.declaredSum === 5
      && after.actualSum === 5
      && copies === 1
    if (!ok) {
      problems.push(`3 ${direction} 重复 id 重记后：全库 ${after.rows} 行/唯一 ${after.unique}、开发条仍在=${after.rows_.some((row) => row.id === dev.id)}、盘上副本 ${copies} 份、stats.visible=${after.visible}、桶声明合计=${after.declaredSum}、实际行合计=${after.actualSum}（期望 5/5/在/1/5/5/5；正确副本在${direction === 'forward' ? '前' : '后'}）`)
    }
  }

  assert.deepEqual(problems, [], `多一行/重复 id 的合并与计数必须自洽（行不能丢）：\n${problems.join('\n')}`)
  console.log('       ③ 实测：跨类型新 id 多一行、重复 id 的 forward/reverse 两个方向的合并结果见上；若红即行丢失/计数不一致')
})

// ④ 并发 6 次同一 intent+action（新混合：2 次不同类型 + 1 次 auto + 3 次不带类型继承）
await check('④ 并发 6 次同一 intent+action（2 次不同类型、1 次 origin=auto、3 次继承）：条数/hits/类型确定，两次运行归一化一致', async () => {
  const runOnce = async (label) => {
    const agent = newAgent(`concurrent-${label}`)
    agent.type({ action: 'create', name: '测试迭代' })
    agent.type({ action: 'create', name: '开发' })
    const intent = 'R7 并发混合意图'
    const action = 'R7 并发混合动作'
    const jobs = [
      () => agent.record({ intent, action, outcome: 'success', typeName: '测试迭代' }),
      () => agent.record({ intent, action, outcome: 'success' }),
      () => agent.record({ intent, action, outcome: 'success', origin: 'auto' }),
      () => agent.record({ intent, action, outcome: 'success', typeName: '开发' }),
      () => agent.record({ intent, action, outcome: 'success' }),
      () => agent.record({ intent, action, outcome: 'success' }),
    ]
    const outs = await Promise.all(jobs.map((job) => Promise.resolve().then(job)))

    assert.equal(new Set(outs.map((out) => out.id)).size, 1, `${label}：6 个回执必须指向同一 id`)
    outs.forEach((out, index) => {
      assert.equal(out.hits, index + 1, `${label}：第 ${index + 1} 次回执 hits 应为 ${index + 1}`)
      assert.ok(out.typeName !== undefined && out.typeName !== '', `${label}：第 ${index + 1} 次回执必须有类型（含继承/路由）`)
    })
    const rows = visibleRows(agent.dir)
    assert.equal(rows.length, 1, `${label}：6 次并发后必须只有 1 条`)
    assert.equal(rows[0].hits, 6, `${label}：hits 必须是 6`)
    assert.equal(rows[0].typeName, outs[5].typeName, `${label}：最终类型必须等于最后一次写入的类型`)
    const manifest = readManifest(agent.dir)
    const finalType = typeByName(agent.dir, rows[0].typeName)
    assert.ok(finalType, `${label}：最终类型应存在`)
    assert.deepEqual(Object.keys(manifest.taskIndex || {}).length, 1, `${label}：索引只能有 1 个键`)
    assert.equal(String(indexOf(agent.dir, taskKeyOf(intent, action))), String(finalType.id), `${label}：索引必须指向最终类型`)
    assert.equal(copiesOfRow(agent.dir, rows[0].id).length, 1, `${label}：盘上不能留副本`)
    assert.deepEqual(danglingTypeIds(agent.dir), [], `${label}：无悬挂 typeId`)
    const usage = readUsage(agent.dir, 500).filter((row) => row.tool === 'engram_record')
    assert.equal(usage.length, 6, `${label}：usage 应正好 6 行`)
    assert.deepEqual(usage.map((row) => row.hits), [1, 2, 3, 4, 5, 6], `${label}：usage hits 顺序不能串`)
    assert.deepEqual(usage.map((row) => row.typeName), outs.map((out) => out.typeName), `${label}：usage 类型顺序不能串`)

    return JSON.stringify({
      hits: outs.map((out) => out.hits),
      types: outs.map((out) => out.typeName),
      rows: rows.map((row) => ({ type: row.typeName, hits: row.hits })),
      usageHits: usage.map((row) => row.hits),
      usageTypes: usage.map((row) => row.typeName),
      indexType: rows[0].typeName,
      statsVisible: manifest.stats && manifest.stats.visible,
    })
  }

  const first = await runOnce('a')
  const second = await runOnce('b')
  const parsed = JSON.parse(first)
  assert.equal(first, second, '两次独立并发运行必须归一化一致（确定性）')
  assert.deepEqual(parsed.hits, [1, 2, 3, 4, 5, 6], '并发回执 hits 必须是 1..6')
  assert.equal(parsed.rows.length, 1, '最终 1 条')
  assert.equal(parsed.rows[0].hits, 6, '最终 hits=6')
  console.log(`       ④ 实测：两次独立运行均 → 1 条、hits=${parsed.rows[0].hits}、类型序列=[${parsed.types.join(' → ')}]、最终类型「${parsed.rows[0].type}」、usage hits 1..6；归一化快照一致`)
})

// ⑤ intent 含 \u2028/NUL、零宽-only、RTL 阿拉伯、ZWJ emoji
await check('⑤ intent 含 \\u2028+NUL / 零宽-only / RTL 阿拉伯 / ZWJ emoji：键与落库/索引同源、重记合并、召回不崩', () => {
  const agent = newAgent('weird-intent')
  agent.type({ action: 'create', name: '测试迭代' })
  const typeId = typeByName(agent.dir, '测试迭代').id
  const cases = [
    ['U+2028 + NUL', 'R7\u2028段落\u0000意图'],
    ['零宽字符-only', '\u200b\u200d\ufeff'],
    ['RTL 阿拉伯', '\u202bمرحبا\u202c بالعالم \u200f标记'],
    ['ZWJ 家庭 emoji + U+2028', '👨‍👩‍👧‍👦\u2028R7'],
  ]
  const problems = []
  cases.forEach(([label, intent], index) => {
    const action = `R7 怪字符动作 ${index + 1}`
    const key = taskKeyOf(intent, action)
    const first = agent.record({ intent, action, outcome: 'success', typeName: '测试迭代', note: `note\u2028${label}` })
    const second = agent.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
    const rows = visibleRows(agent.dir)
    const row = rows.find((item) => item.id === first.id)
    let recallError = null
    try {
      agent.recall({ intent, limit: 3 })
    } catch (error) {
      recallError = error
    }
    const intentStored = row !== undefined && String(row.intent) === String(intent).trim()
    const keySameSource = row !== undefined && taskKeyHash(row.intent, row.action) === key
    const indexOk = key !== '' && String(indexOf(agent.dir, key) || '') === String(typeId)
    const merged = second.action === 'updated' && second.id === first.id && second.hits === 2
    const noLoneSurrogate = row !== undefined && !LONE_SURROGATE.test(String(row.intent)) && !LONE_SURROGATE.test(String(row.action))
    if (!(key !== '' && intentStored && keySameSource && indexOk && merged && noLoneSurrogate && recallError === null)) {
      problems.push(`「${label}」→ 键=${key === '' ? '(空)' : `${key.slice(0, 8)}…`} 落库=${intentStored} 键同源=${keySameSource} 索引=${indexOk} 合并=${merged} 无孤立代理=${noLoneSurrogate} 召回=${recallError ? `抛错：${recallError.message}` : 'ok'}`)
    }
  })
  assert.deepEqual(problems, [], `特殊字符 intent 必须键/落库/索引同源且不崩：\n${problems.join('\n')}`)
  assert.equal(visibleRows(agent.dir).length, cases.length, '每个不同 intent 一条，不能互相吞并')
  const keys = Object.keys(readManifest(agent.dir).taskIndex || {})
  assert.equal(keys.length, cases.length, '每个 intent 一个索引键')
  assert.ok(keys.every((key) => /^[0-9a-f]{16}$/.test(key)), '索引键必须都是 16 位十六进制')
  assert.deepEqual(danglingIndexValues(agent.dir), [], '索引不能引用不存在的类型')
  console.log(`       ⑤ 实测：${cases.length} 种特殊字符 intent 全部重记 hits=2、键与落库/索引同源、召回不崩；零宽-only 的键非空=${taskKeyOf('\u200b\u200d\ufeff', 'x') !== ''}；索引键 ${keys.length} 个均 16 位十六进制`)
})

// ⑥ 10 万码点 action（三个新边界）
await check('⑥ 10 万码点 action（1999 ASCII+emoji / 1998 ASCII+emoji / ZWJ 家庭 emoji）：截断到 2000 码点、键同源、不劈代理对', () => {
  const agent = newAgent('huge-action')
  agent.type({ action: 'create', name: '测试迭代' })
  const typeId = typeByName(agent.dir, '测试迭代').id
  const cases = [
    ['1999 ASCII + emoji', `a`.repeat(1999) + '😀'.repeat(99000), 100999],
    ['1998 ASCII + emoji（边界保留 emoji）', `a`.repeat(1998) + '😀' + 'x'.repeat(99000), 100999],
    ['ZWJ 家庭 emoji', '👨‍👩‍👧‍👦'.repeat(14000), 98000],
  ]
  const problems = []
  cases.forEach(([label, action, expectedCodePoints], index) => {
    const intent = `R7 十万码点意图 ${index + 1}`
    const first = agent.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
    const row = visibleRows(agent.dir).find((item) => item.id === first.id)
    assert.ok(row, `${label}：应落库`)
    const points = [...String(row.action)]
    const lone = LONE_SURROGATE.test(String(row.action))
    const key = taskKeyOf(intent, action)
    const keySame = taskKeyHash(row.intent, row.action) === key
    const indexOk = key !== '' && String(indexOf(agent.dir, key) || '') === String(typeId)
    const again = agent.record({ intent, action: `${action}TAIL`, outcome: 'success', typeName: '测试迭代' })
    const merged = again.action === 'updated' && again.id === first.id && again.hits === 2
    if ([...action].length !== expectedCodePoints) problems.push(`${label}：入参码点数实测 ${[...action].length}，前置期望 ${expectedCodePoints}`)
    if (points.length !== 2000) problems.push(`${label}：落库 ${points.length} 码点（期望 2000）`)
    if (points[points.length - 1] !== '…') problems.push(`${label}：截断应以 … 收尾`)
    if (lone) problems.push(`${label}：截断留下孤立代理项`)
    if (!keySame) problems.push(`${label}：落库值的键与入参键不同源`)
    if (!indexOk) problems.push(`${label}：索引键不同源`)
    if (!merged) problems.push(`${label}：截断点之后追加 TAIL 未命中同一条（${again.action}/hits=${again.hits}）`)
    if (label.startsWith('1998') && !String(row.action).endsWith('😀…')) {
      problems.push(`${label}：边界 emoji 未被保留（末尾=${[...String(row.action)].slice(-2).join('')}）`)
    }
  })
  assert.deepEqual(problems, [], `10 万码点 action 必须按码点截断且键同源：\n${problems.join('\n')}`)
  assert.equal(visibleRows(agent.dir).length, cases.length, '每个不同 intent 一条')
  const last = visibleRows(agent.dir).map((row) => row.action)
  console.log(`       ⑥ 实测：3 种 10 万码点 action → 落库 ${[...last[0]].length}/${[...last[1]].length}/${[...last[2]].length} 码点、均以 … 收尾、无孤立代理；重记 hits=2、全库 ${visibleRows(agent.dir).length} 条`)
})

// ⑦ 类型被删后旧条仍在（含"重记时显式给已删类型名"的新路径）
await check('⑦ 类型被删后旧条仍在：重记不悬挂、list 与可见行一致、索引不引用已删类型、无幽灵计数', () => {
  const problems = []
  const agent = newAgent('deleted-type')
  agent.type({ action: 'create', name: '临时R7甲' })
  const first = agent.record({ intent: 'R7 删类型意图甲', action: 'R7 删类型动作甲', outcome: 'success', typeName: '临时R7甲' })
  agent.record({ intent: 'R7 删类型意图乙', action: 'R7 删类型动作乙', outcome: 'success', typeName: '临时R7甲' })
  const oldType = typeByName(agent.dir, '临时R7甲')
  assert.ok(oldType, '7 前置：临时R7甲应存在')
  const removed = agent.type({ action: 'delete', name: '临时R7甲' })
  assert.equal(removed.moved, 2, '7：删除类型应把 2 条旧行改挂未分类')
  assert.equal(typeByName(agent.dir, '临时R7甲'), undefined, '7：删除后类型声明必须消失')

  const afterDelete = readStore(agent.dir).experiences
  if (afterDelete.length !== 2) problems.push(`7a 删除后旧条=${afterDelete.length} 行（期望 2）`)
  if (!afterDelete.every((row) => row.typeName === '未分类')) problems.push('7a 删除后旧条应全部改挂未分类')
  const listAfterDelete = agent.type({ action: 'list' })
  const sumAfterDelete = listAfterDelete.types.reduce((sum, type) => sum + Number(type.count || 0), 0)
  const namesAfterDelete = listAfterDelete.types.map((type) => type.name)
  if (namesAfterDelete.includes('临时R7甲')) problems.push('7a list 仍出现已删类型（幽灵）')
  if (sumAfterDelete !== afterDelete.length) problems.push(`7a list 合计 ${sumAfterDelete} ≠ 可见 ${afterDelete.length} 行`)
  if (readManifest(agent.dir).stats.visible !== 2) problems.push('7a stats.visible 应为 2')
  if (danglingTypeIds(agent.dir).length > 0) problems.push('7a 分片行仍引用已删 typeId')
  if (danglingIndexValues(agent.dir).length > 0) problems.push(`7a 索引仍引用已删类型：${danglingIndexValues(agent.dir).join(',')}`)

  // 7b 不带 typeName 重记：命中旧条、停在未分类，不悬挂。
  const untyped = agent.record({ intent: 'R7 删类型意图甲', action: 'R7 删类型动作甲', outcome: 'success' })
  if (untyped.action !== 'updated' || untyped.id !== first.id || untyped.hits !== 2) problems.push(`7b 不带类型重记：action=${untyped.action} 同 id=${untyped.id === first.id} hits=${untyped.hits}`)
  if (untyped.typeName !== '未分类') problems.push(`7b 已删类型不能复活，回执类型=${untyped.typeName}`)
  if (!String(untyped.typeWarning || '').includes('未分类')) problems.push('7b 回执应带未分类提示')
  const afterUntyped = consistency(agent.dir)
  if (afterUntyped.rows !== 2 || afterUntyped.unique !== 2 || afterUntyped.visible !== 2) problems.push(`7b 重记后 ${afterUntyped.rows} 行/唯一 ${afterUntyped.unique}/visible ${afterUntyped.visible}（期望 2/2/2）`)
  if (afterUntyped.danglingRows.length > 0 || afterUntyped.danglingIndex.length > 0) problems.push('7b 重记后出现悬挂 typeId/索引值')
  if (String(indexOf(agent.dir, taskKeyOf('R7 删类型意图甲', 'R7 删类型动作甲'))) !== 'ty_other') problems.push('7b 索引应指向未分类 ty_other')

  // 7c 显式给已删类型名重记：按名重建类型并就地改挂（不新增行），不悬挂、不幽灵计数。
  const explicit = agent.record({ intent: 'R7 删类型意图乙', action: 'R7 删类型动作乙', outcome: 'success', typeName: '临时R7甲' })
  const recreated = typeByName(agent.dir, '临时R7甲')
  const afterExplicit = consistency(agent.dir)
  if (explicit.action !== 'updated' || explicit.hits !== 2) problems.push(`7c 显式重记：action=${explicit.action} hits=${explicit.hits}`)
  if (explicit.typeName !== '临时R7甲' || recreated === undefined) problems.push(`7c 显式给已删类型名应重建该类型，回执类型=${explicit.typeName}`)
  if (afterExplicit.rows !== 2 || afterExplicit.unique !== 2 || afterExplicit.visible !== 2) problems.push(`7c 显式重记后 ${afterExplicit.rows} 行/唯一 ${afterExplicit.unique}/visible ${afterExplicit.visible}（期望 2/2/2）`)
  if (afterExplicit.danglingRows.length > 0 || afterExplicit.danglingIndex.length > 0) problems.push(`7c 出现悬挂：行=${afterExplicit.danglingRows.join(',')} 索引=${afterExplicit.danglingIndex.join(',')}`)
  const listAfterExplicit = agent.type({ action: 'list' })
  const sumAfterExplicit = listAfterExplicit.types.reduce((sum, type) => sum + Number(type.count || 0), 0)
  const uniqueNames = new Set(listAfterExplicit.types.map((type) => type.name))
  if (sumAfterExplicit !== afterExplicit.rows) problems.push(`7c list 合计 ${sumAfterExplicit} ≠ ${afterExplicit.rows} 行`)
  if (uniqueNames.size !== listAfterExplicit.types.length) problems.push('7c list 出现同名重复项（幽灵计数）')

  // 7d 删空类型：moved=0，list 不新增/不留空条目。
  agent.type({ action: 'create', name: '临时R7空' })
  const removedEmpty = agent.type({ action: 'delete', name: '临时R7空' })
  if (removedEmpty.moved !== 0) problems.push(`7d 删空类型 moved=${removedEmpty.moved}（期望 0）`)
  const listAfterEmpty = agent.type({ action: 'list' })
  if (listAfterEmpty.types.some((type) => type.name === '临时R7空')) problems.push('7d 删空类型后 list 仍留空条目')

  assert.deepEqual(problems, [], `类型删除后的悬挂/计数必须自洽：\n${problems.join('\n')}`)
  console.log(`       ⑦ 实测：正规删除 moved=${removed.moved}、旧条 2 行改挂未分类、list 合计 ${sumAfterDelete}；不带类型重记 hits=${untyped.hits}/未分类；显式给已删名 → 重建「${explicit.typeName}」并就地改挂（2 行、list 合计 ${sumAfterExplicit}）；删空类型 moved=${removedEmpty.moved}`)
})

// ⑧ usage.jsonl 轮转（小 maxBytes、多次轮转）+ .1 半行容错
await check('⑧ usage.jsonl 轮转（maxBytes=1024，多次轮转）：shadow 仍可读、行不破；.1 末行被截断后 readUsage 不崩', () => {
  const agent = newAgent('usage-rotate', { tagShadow: true, usageLogMaxBytes: 1024 })
  for (let index = 1; index <= 3; index += 1) {
    agent.record({ intent: `R7 用法意图 ${index}`, action: `R7 用法动作 ${index}`, outcome: 'success', typeName: '测试迭代' })
  }
  for (let index = 0; index < 45; index += 1) agent.recall({ intent: `R7 用法召回意图 ${index}`, limit: 3 })

  const usageFile = path.join(agent.dir, 'usage.jsonl')
  const rotatedFile = `${usageFile}.1`
  assert.ok(fs.existsSync(usageFile), '当前 usage.jsonl 应存在')
  assert.ok(fs.existsSync(rotatedFile), 'maxBytes=1024 + 45 次召回后应触发轮转（usage.jsonl.1 应存在）')

  const parseFile = (file) => {
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(text.endsWith('\n'), `${path.basename(file)} 必须以换行结尾（不能留半行）`)
    const lines = text.split('\n').filter((line) => line.trim() !== '')
    const parsed = []
    for (const line of lines) parsed.push(JSON.parse(line))
    return { lines: lines.length, parsed, bytes: fs.statSync(file).size }
  }
  const current = parseFile(usageFile)
  const rotated = parseFile(rotatedFile)
  assert.ok(rotated.lines > 0, '轮转文件不能是空壳')
  const shadowOf = (rows) => rows.filter((row) => row && typeof row.shadow === 'object' && row.shadow !== null)
  const rotatedShadow = shadowOf(rotated.parsed)
  const currentShadow = shadowOf(current.parsed)
  assert.ok(rotatedShadow.length >= 1, '轮转文件里必须仍能读到 shadow 行')
  assert.ok(currentShadow.length >= 1, '当前文件里必须仍能读到 shadow 行')
  for (const row of [...rotatedShadow, ...currentShadow]) {
    assert.ok(Array.isArray(row.shadow.tagTop), 'shadow.tagTop 必须是数组')
    assert.ok(Array.isArray(row.shadow.typeTop), 'shadow.typeTop 必须是数组')
    assert.equal(typeof row.shadow.overlapAt5, 'number', 'shadow.overlapAt5 必须是数字')
    assert.ok(Array.isArray(row.ids), 'usage 行应保留 ids')
  }
  const usage = readUsage(agent.dir, 500)
  assert.ok(usage.length > 0, 'readUsage 应能读回轮转后的行')
  assert.ok(usage.every((row) => row && typeof row.tool === 'string'), 'readUsage 的每一行都必须是合法 JSON 对象')
  assert.equal(usage[usage.length - 1].tool, 'engram_recall', 'readUsage 最后一行应是最后一次召回')
  assert.ok(shadowOf(usage).length >= 1, 'readUsage 必须能读到 shadow 行')
  for (const file of [usageFile, rotatedFile]) {
    const size = fs.statSync(file).size
    assert.ok(size < 1024 + 2048, `${path.basename(file)} 轮转后不应无限增长（实测 ${size} 字节）`)
  }

  // 人为把 .1 末行截断（模拟崩溃/断电留下半行）：readUsage 只跳过坏行，不抛错。
  const rotatedText = fs.readFileSync(rotatedFile, 'utf8')
  const rotatedLines = rotatedText.split('\n').filter((line) => line.trim() !== '')
  const lastLine = rotatedLines.pop()
  fs.writeFileSync(rotatedFile, `${rotatedLines.join('\n')}\n${lastLine.slice(0, Math.max(1, Math.floor(lastLine.length / 2)))}`)
  let corruptReadError = null
  let corruptUsage = null
  try {
    corruptUsage = readUsage(agent.dir, 500)
  } catch (error) {
    corruptReadError = error
  }
  assert.equal(corruptReadError, null, `.1 末行截断后 readUsage 不能抛错：${corruptReadError && corruptReadError.message}`)
  assert.ok(corruptUsage.length >= 1, '截断后仍应读回合法行')
  assert.ok(corruptUsage.every((row) => row && typeof row.tool === 'string'), '截断后 readUsage 不能返回坏行')
  assert.equal(corruptUsage[corruptUsage.length - 1].tool, 'engram_recall', '截断后最后一行仍应是召回')
  assert.ok(shadowOf(corruptUsage).length >= 1, '截断后 shadow 行仍可读')

  // 继续召回，直到再次跨过 maxBytes 触发下一次轮转：.1 必须被覆盖成合法文件（不残留半行）。
  for (let index = 0; index < 20; index += 1) agent.recall({ intent: `R7 轮转后继续召回 ${index}`, limit: 3 })
  const afterCurrent = parseFile(usageFile)
  const afterRotated = parseFile(rotatedFile)
  assert.ok(afterRotated.lines > 0, '再次轮转后 .1 不能是空壳')
  assert.ok(afterRotated.parsed.every((row) => row && typeof row.tool === 'string'), '再次轮转后 .1 必须全是合法行')
  const afterUsage = readUsage(agent.dir, 500)
  assert.equal(afterUsage[afterUsage.length - 1].tool, 'engram_recall', '再次轮转后最后一行仍是召回')
  const afterSizes = [fs.statSync(usageFile).size, fs.statSync(rotatedFile).size]
  assert.ok(afterSizes.every((size) => size < 1024 + 2048), `连续轮转后两个文件都不应无限增长（实测 ${afterSizes.join(' / ')} 字节）`)
  console.log(`       ⑧ 实测：usage.jsonl=${current.lines} 行（shadow ${currentShadow.length}）、usage.jsonl.1=${rotated.lines} 行（shadow ${rotatedShadow.length}）；全部行 JSON 可解析、shadow 三键齐全；.1 末行截断后 readUsage 读回 ${corruptUsage.length} 行（跳过坏行、最后一行 ${corruptUsage[corruptUsage.length - 1].tool}）；再过 20 次召回后 .1=${afterRotated.lines} 行、当前 ${afterCurrent.lines} 行均合法、体积 ${afterSizes.join('/')} 字节`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
