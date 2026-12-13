/**
 * 0.21.3 主分类口径 · 第 6 轮 健壮性（计划书 v1.2 §0.1、§14、§21、§22、§23、§24）
 *
 * 第 6 轮换「坏输入 + 并发 + 一致性」三类全新角度，不再复用 R1~R5 的坏输入：
 *  ① `manifest.taskIndex` 被写坏：整体不是对象 / 值不是 typeId 字符串（数组、空数组、null、
 *     空串）/ 附加 5000 字符超长键 / 键里带换行 → 记录与召回都不崩，且**不能把同一条重开成两行**
 *     （索引只是定位器：定位不到旧条时必须像「索引缺失」那样退慢路径，而不是新开）；
 *  ② 分片文件缺一行（manifest 声明 > 实际）→ 明确抛「分片损坏」、manifest 一个字节不改；
 *     修回后同条仍可纠正。分片多一行（声明 < 实际）→ 自愈后行数与声明重新对齐；
 *  ③ 分片出现重复 id（同一文件内 / 跨类型两个分片）→ 合并与计数仍自洽
 *     （同 id 只能算一条，或明确拒绝，不许静默按两条计）；
 *  ④ 并发 6 次同一 intent+action（其中 2 次不同类型、1 次 `origin=auto`）→ 最终条数 / hits /
 *     类型确定，两次独立运行逐字段一致，usage 顺序不串；
 *  ⑤ intent 含 `\u2028` / 零宽字符 / RTL 标记 → 键与落库值同源、不崩；
 *  ⑥ 10 万码点 action（emoji 与 ASCII 各一）→ 截断到 2000 码点、键与落库同源、不劈 emoji；
 *  ⑦ 类型被删后旧条仍在 → 重记不悬挂、`engram_type list` 无幽灵计数（含「只删类型声明、分片旧行仍在」）；
 *  ⑧ `usage.jsonl` 轮转（`usageLogMaxBytes` 配小）→ shadow 行仍可读、JSON 不破。
 *
 * 只测不改：不改内核、不改既有测试断言、不删用例。
 * Run: node kernel/tests/iter-0213-r6-robust.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore, readUsage, taskKeyOf } from '../store.js'
import { readManifestFile, taskKeyHash } from '../shard-store.js'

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r6-${label}-`))
  return agentAt(dir, config)
}

/** 克隆已 seed 的库：坏 manifest / 坏分片只在副本上做，避免互相污染。 */
function cloneAgent(source, label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r6-${label}-`))
  fs.cpSync(source.dir, dir, { recursive: true })
  return agentAt(dir, config)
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

/** 直接按 manifest 读分片原始行（拿「盘上到底有什么」，不经 readStore 的任何归一）。 */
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

function danglingTypeIds(dir) {
  const manifest = readManifest(dir)
  const known = new Set((Array.isArray(manifest.types) ? manifest.types : []).map((type) => String(type && type.id)))
  return rawRows(dir).filter(({ row }) => !known.has(String(row.typeId || ''))).map(({ row }) => row.id)
}

function copiesOfRow(dir, rowId) {
  return rawRows(dir).filter(({ row }) => row.id === rowId)
}

function indexOf(dir, key) {
  const manifest = readManifest(dir)
  return manifest.taskIndex !== null && typeof manifest.taskIndex === 'object' && !Array.isArray(manifest.taskIndex)
    ? manifest.taskIndex[key]
    : undefined
}

/** 每个桶：manifest 声明的 count vs 文件实际非空行数。 */
function bucketCounts(dir) {
  const manifest = readManifest(dir)
  return (Array.isArray(manifest.buckets) ? manifest.buckets : []).map((bucket) => {
    const file = path.join(dir, String(bucket.file || ''))
    const actual = fs.existsSync(file)
      ? fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').length
      : 0
    return { file: String(bucket.file || ''), declared: Number(bucket.count) || 0, actual }
  })
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/

// ① taskIndex 被写坏
await check('① taskIndex 被写坏（非对象/值是数组/空值/超长键/换行键）：记录与召回不崩，且不能把同一条重开成两行', () => {
  const base = newAgent('bad-index')
  const intent = 'R6 坏索引意图'
  const action = 'R6 坏索引动作'
  const r0 = base.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
  const key = taskKeyOf(intent, action)
  const oldType = typeByName(base.dir, '测试迭代')
  assert.ok(oldType, '前置：测试迭代应存在')

  // 每条：坏法 → 期望「不崩 + 不重开」。索引只是定位器，值不可解析时定位不到旧条，
  // 必须像 R5 ③ 的「索引缺失」一样退慢路径，而不是在看不到旧条的情况下新开一条。
  const variants = [
    ['taskIndex 写成字符串', (manifest) => { manifest.taskIndex = 'oops' }],
    ['taskIndex 写成数组', (manifest) => { manifest.taskIndex = [] }],
    ['taskIndex 写成 null', (manifest) => { manifest.taskIndex = null }],
    ['值 = 数组（含旧 typeId）', (manifest) => { manifest.taskIndex[key] = [oldType.id] }],
    ['值 = 空数组', (manifest) => { manifest.taskIndex[key] = [] }],
    ['值 = null', (manifest) => { manifest.taskIndex[key] = null }],
    ['值 = 空串', (manifest) => { manifest.taskIndex[key] = '' }],
    ['附加 5000 字符超长键', (manifest) => { manifest.taskIndex['f'.repeat(5000)] = oldType.id }],
    ['键里带换行', (manifest) => { manifest.taskIndex['bad\nkey'] = 'ty_deadbeef' }],
  ]

  const problems = []
  for (const [label, mutate] of variants) {
    const agent = cloneAgent(base, `bad-index-${label.replace(/[^\w]/g, '_')}`)
    const manifest = readManifest(agent.dir)
    mutate(manifest)
    writeManifest(agent.dir, manifest)

    // 换全新 tools 实例：排除进程内缓存替坏索引兜底。
    const fresh = agentAt(agent.dir)
    let out = null
    let recordError = null
    try {
      out = fresh.record({ intent, action, outcome: 'success', typeName: '开发' })
    } catch (error) {
      recordError = error
    }
    let recallError = null
    try {
      fresh.recall({ intent, limit: 3 })
    } catch (error) {
      recallError = error
    }

    const rows = readStore(agent.dir).experiences
    const unique = new Set(rows.map((row) => row.id)).size
    const devType = typeByName(agent.dir, '开发')
    const indexOk = devType !== undefined && String(indexOf(agent.dir, key) || '') === String(devType.id)
    const ok = recordError === null
      && recallError === null
      && out !== null
      && out.action === 'updated'
      && out.id === r0.id
      && out.hits === 2
      && rows.length === 1
      && unique === 1
      && indexOk
    if (!ok) {
      problems.push(
        `「${label}」→ ${recordError !== null
          ? `记录抛错：${recordError.message}`
          : `action=${out.action} sameId=${out.id === r0.id} hits=${out.hits} 全库=${rows.length} 行/唯一 id=${unique} 索引指向纠正后类型=${indexOk}`}`,
      )
    }
  }

  assert.deepEqual(problems, [], `坏 taskIndex 必须回落慢路径就地纠正，不能新开一条：\n${problems.join('\n')}`)
  console.log(`       ① 实测：${variants.length} 种坏 taskIndex 全部不崩；索引不可解析时（空数组/null/空串）本应回落慢路径，实测是否重开见 §2`)
})

// ② 分片缺一行 / 多一行
await check('② 分片缺一行：抛「分片损坏」且 manifest 字节不改、修回后仍可纠正；分片多一行：自愈后行数与声明对齐', () => {
  const base = newAgent('shard-line')
  const ids = []
  for (let index = 1; index <= 5; index += 1) {
    ids.push(base.record({ intent: `R6 分片意图 ${index}`, action: `R6 分片动作 ${index}`, outcome: 'success', typeName: '测试迭代' }))
  }
  const rowsOnDisk = rawRows(base.dir)
  assert.equal(rowsOnDisk.length, 5, '前置：分片应有 5 行')

  // 2a 缺一行：manifest 声明 count=3，实际 2 行 → D3 守卫必须拒绝用不完整快照重建。
  const missing = cloneAgent(base, 'shard-missing')
  const target = rowsOnDisk.find(({ row }) => row.id === ids[0].id)
  assert.ok(target, '2a 前置：应能定位目标行')
  const targetFile = path.join(missing.dir, path.relative(base.dir, target.file))
  const goodText = fs.readFileSync(targetFile, 'utf8')
  fs.writeFileSync(
    targetFile,
    goodText.split('\n').filter((line) => line.trim() !== '' && !line.includes(`"id":"${ids[0].id}"`)).join('\n') + '\n',
  )
  const manifestBefore = fs.readFileSync(manifestFile(missing.dir))
  let missingError = null
  try {
    agentAt(missing.dir).record({ intent: 'R6 分片意图 2', action: 'R6 分片动作 2', outcome: 'success', typeName: '开发' })
  } catch (error) {
    missingError = error
  }
  assert.ok(missingError !== null, '2a：缺一行必须明确报错，不能静默少读')
  assert.match(String(missingError.message), /分片损坏/, `2a：错误应是「分片损坏」，实测：${missingError.message}`)
  assert.deepEqual(fs.readFileSync(manifestFile(missing.dir)), manifestBefore, '2a：读取失败后 manifest 一个字节都不能改')
  // 修回原文件：同一条仍能被纠正（hits 累加、行不丢）
  fs.writeFileSync(targetFile, goodText)
  const fixed = agentAt(missing.dir).record({ intent: 'R6 分片意图 1', action: 'R6 分片动作 1', outcome: 'success', typeName: '开发' })
  assert.equal(fixed.action, 'updated', '2a：修回后应命中旧条')
  assert.equal(fixed.id, ids[0].id, '2a：必须命中原 id')
  assert.equal(fixed.hits, 2, '2a：hits 必须累加')
  const fixedRows = readStore(missing.dir).experiences
  assert.equal(fixedRows.length, 5, '2a：修回后 5 行不丢')
  assert.equal(new Set(fixedRows.map((row) => row.id)).size, 5, '2a：不能产生重复 id')
  assert.deepEqual(danglingTypeIds(missing.dir), [], '2a：无悬挂 typeId')

  // 2b 多一行：分片比 manifest 声明多 1 行（外部追加/另一侧写入）→ 自愈，计数重新对齐。
  const extra = cloneAgent(base, 'shard-extra')
  const extraTarget = rowsOnDisk.find(({ row }) => row.id === ids[2].id)
  const extraFile = path.join(extra.dir, path.relative(base.dir, extraTarget.file))
  const extraId = 'ex_r6_extra_row_0001'
  fs.appendFileSync(extraFile, `${JSON.stringify({ ...extraTarget.row, id: extraId, hits: 1 })}\n`)
  const beforeCounts = bucketCounts(extra.dir)
  assert.ok(beforeCounts.some((item) => item.actual > item.declared), '2b 前置：应有桶的实际行数大于声明')
  const grew = agentAt(extra.dir).record({ intent: 'R6 分片意图 3', action: 'R6 分片动作 3', outcome: 'success', typeName: '开发' })
  assert.equal(grew.action, 'updated', '2b：多一行不应影响命中旧条')
  assert.equal(grew.id, ids[2].id)
  assert.equal(grew.hits, 2)
  const afterRows = readStore(extra.dir).experiences
  assert.equal(afterRows.length, 6, '2b：5 条原有 + 1 条注入 = 6 行，不能丢')
  assert.equal(new Set(afterRows.map((row) => row.id)).size, 6, '2b：不能出现重复 id')
  assert.ok(afterRows.some((row) => row.id === extraId), '2b：注入行必须保留')
  const afterCounts = bucketCounts(extra.dir)
  assert.deepEqual(afterCounts.map((item) => item.actual), afterCounts.map((item) => item.declared), '2b：写盘后每个桶的声明 count 必须等于实际行数')
  const afterManifest = readManifest(extra.dir)
  assert.equal(Number(afterManifest.stats.visible), 6, '2b：stats.visible 必须是 6')
  assert.deepEqual(danglingTypeIds(extra.dir), [], '2b：无悬挂 typeId')
  console.log(`       ② 实测：缺一行 → 「${String(missingError.message).slice(0, 46)}…」、manifest 字节未变，修回后 updated/同 id/hits=${fixed.hits}、全库 5 行；多一行 → updated/同 id/hits=${grew.hits}、全库 6 行、桶声明与实际行数全部对齐`)
})

// ③ 分片重复 id
await check('③ 分片重复 id（同文件 / 跨类型分片）：合并与计数必须自洽——同一条只能算一条，或被明确拒绝', () => {
  const base = newAgent('dup-id')
  for (let index = 1; index <= 5; index += 1) {
    base.record({ intent: `R6 重复意图 ${index}`, action: `R6 重复动作 ${index}`, outcome: 'success', typeName: '测试迭代' })
  }
  const rowsOnDisk = rawRows(base.dir)
  const target = rowsOnDisk.find(({ row }) => row.intent === 'R6 重复意图 1')
  assert.ok(target, '3 前置：应能定位目标行')

  const problems = []

  // 3a 同一文件内重复 id：整行原样再追加一次。
  const same = cloneAgent(base, 'dup-same')
  const sameFile = path.join(same.dir, path.relative(base.dir, target.file))
  const sameRow = rawRows(same.dir).find(({ row }) => row.id === target.row.id)
  fs.appendFileSync(sameFile, `${sameRow.line}\n`)
  const sameView = readStore(same.dir).experiences
  const sameCopiesBefore = sameView.filter((row) => row.id === target.row.id).length

  const sameFresh = agentAt(same.dir)
  let sameOut = null
  let sameError = null
  try {
    sameOut = sameFresh.record({ intent: 'R6 重复意图 1', action: 'R6 重复动作 1', outcome: 'success', typeName: '开发' })
  } catch (error) {
    sameError = error
  }
  const sameRows = readStore(same.dir).experiences
  const sameUnique = new Set(sameRows.map((row) => row.id)).size
  const sameStats = readManifest(same.dir).stats || {}
  const sameVisible = Number(sameStats.visible)
  const sameTasksSum = Object.values(sameStats.tasksByType || {}).reduce((sum, value) => sum + Number(value || 0), 0)
  if (sameError === null) {
    const surviving = sameRows.filter((row) => row.id === target.row.id)
    const consistent = sameRows.length === sameUnique && sameVisible === sameUnique && sameTasksSum === sameUnique && surviving.length === 1 && Number(surviving[0].hits) === 2 && sameOut.action === 'updated'
    if (!consistent) {
      problems.push(`同文件重复 id（读视图已出现 ${sameCopiesBefore} 份）→ 合并后全库 ${sameRows.length} 行 / 唯一 id ${sameUnique}、stats.visible=${sameVisible}、stats.tasksByType 合计=${sameTasksSum}、该 id 现存 ${surviving.length} 份（hits=${surviving.map((row) => row.hits).join(',')}）`)
    }
  } else {
    assert.match(String(sameError.message), /分片损坏|重复/, `3a：若拒绝，必须是明确错误，实测：${sameError.message}`)
  }

  // 3b 跨类型分片重复 id：把同一条复制进「开发」类型的分片。
  const cross = cloneAgent(base, 'dup-cross')
  cross.record({ intent: 'R6 开发意图', action: 'R6 开发动作', outcome: 'success', typeName: '开发' })
  const crossRows = rawRows(cross.dir)
  const devBucket = crossRows.find(({ row }) => row.intent === 'R6 开发意图')
  const crossTarget = crossRows.find(({ row }) => row.id === target.row.id)
  assert.ok(devBucket && crossTarget, '3b 前置：应能定位开发分片与原行')
  fs.appendFileSync(devBucket.file, `${crossTarget.line}\n`)
  const crossView = readStore(cross.dir).experiences
  const crossCopiesBefore = crossView.filter((row) => row.id === target.row.id).length
  const crossTypesBefore = crossView.filter((row) => row.id === target.row.id).map((row) => row.typeName).join('|')

  const crossFresh = agentAt(cross.dir)
  let crossOut = null
  let crossError = null
  try {
    crossOut = crossFresh.record({ intent: 'R6 重复意图 1', action: 'R6 重复动作 1', outcome: 'success', typeName: '办公' })
  } catch (error) {
    crossError = error
  }
  const crossAfter = readStore(cross.dir).experiences
  const crossUnique = new Set(crossAfter.map((row) => row.id)).size
  const crossRawCopies = copiesOfRow(cross.dir, target.row.id).length
  if (crossError === null) {
    const consistent = crossAfter.length === crossUnique && crossRawCopies === 1 && crossOut.action === 'updated'
    if (!consistent) {
      problems.push(`跨分片重复 id（读视图已出现 ${crossCopiesBefore} 份：${crossTypesBefore}）→ 合并后全库 ${crossAfter.length} 行 / 唯一 id ${crossUnique}、该 id 盘上仍有 ${crossRawCopies} 份`)
    }
  } else {
    assert.match(String(crossError.message), /分片损坏|重复/, `3b：若拒绝，必须是明确错误，实测：${crossError.message}`)
  }

  assert.deepEqual(problems, [], `重复 id 不允许静默按两条计（要么去重成一条，要么明确拒绝）：\n${problems.join('\n')}`)
  console.log('       ③ 实测：同文件/跨分片重复 id 的合并结果见 §2')
})

// ④ 并发 6 次同一条记录
await check('④ 并发 6 次同一 intent+action（2 次不同类型、1 次 origin=auto）：条数/hits/类型确定，两次运行逐字段一致', async () => {
  const runOnce = async (label) => {
    const agent = newAgent(`concurrent-${label}`)
    agent.type({ action: 'create', name: '测试迭代' })
    agent.type({ action: 'create', name: '开发' })
    const intent = 'R6 并发同一条意图'
    const action = 'R6 并发同一条动作'
    const types = ['测试迭代', '测试迭代', '开发', '测试迭代', '开发']
    const jobs = types.map((typeName) => () => agent.record({ intent, action, outcome: 'success', typeName }))
    jobs.push(() => agent.record({ intent, action, outcome: 'success', origin: 'auto' }))
    const outs = await Promise.all(jobs.map((job) => Promise.resolve().then(job)))

    assert.equal(new Set(outs.map((out) => out.id)).size, 1, `${label}：6 个回执必须指向同一 id`)
    outs.forEach((out, index) => {
      assert.equal(out.hits, index + 1, `${label}：第 ${index + 1} 次回执 hits 应为 ${index + 1}`)
      if (index < 5) assert.equal(out.typeName, types[index], `${label}：第 ${index + 1} 次类型不能串`)
    })
    const autoOut = outs[5]
    assert.ok(autoOut.typeName !== undefined && autoOut.typeName !== '', `${label}：自动记录回执必须有类型（路由或未分类）`)

    const rows = readStore(agent.dir).experiences
    assert.equal(rows.length, 1, `${label}：6 次并发后必须只有 1 条`)
    assert.equal(rows[0].hits, 6, `${label}：hits 必须是 6`)
    assert.equal(rows[0].typeName, autoOut.typeName, `${label}：最终类型必须等于最后一次写入的类型（同步 FIFO）`)
    const manifest = readManifest(agent.dir)
    const finalType = typeByName(agent.dir, rows[0].typeName)
    assert.ok(finalType, `${label}：最终类型应存在`)
    assert.equal(indexOf(agent.dir, taskKeyOf(intent, action)), finalType.id, `${label}：索引只能指向最终类型`)
    const copies = copiesOfRow(agent.dir, rows[0].id)
    assert.equal(copies.length, 1, `${label}：不能留旧类型残留副本`)
    assert.equal(String(copies[0].row.typeId), finalType.id, `${label}：行必须引用最终类型`)
    assert.deepEqual(danglingTypeIds(agent.dir), [], `${label}：无悬挂 typeId`)
    assert.equal(Object.keys(manifest.taskIndex || {}).length, 1, `${label}：索引只能有 1 个键`)

    const usage = readUsage(agent.dir, 500).filter((row) => row.tool === 'engram_record')
    assert.equal(usage.length, 6, `${label}：usage 应正好 6 行`)
    assert.deepEqual(usage.map((row) => row.hits), [1, 2, 3, 4, 5, 6], `${label}：usage hits 顺序不能串`)
    assert.deepEqual(usage.map((row) => row.typeName), outs.map((out) => out.typeName), `${label}：usage 类型顺序不能串`)
    return JSON.stringify({
      rows: rows.map((row) => ({ type: row.typeName, hits: row.hits, G: row.G })),
      index: manifest.taskIndex,
      statsVisible: manifest.stats && manifest.stats.visible,
      usage: usage.map((row) => ({ hits: row.hits, type: row.typeName })),
    })
  }

  const first = await runOnce('a')
  const second = await runOnce('b')
  assert.equal(first, second, '两次独立并发运行必须逐字段一致（确定性）')
  const parsed = JSON.parse(first)
  console.log(`       ④ 实测：两次独立运行均 → 全库 1 条、hits=${parsed.rows[0].hits}、最终类型「${parsed.rows[0].type}」、usage hits 1..6；快照逐字段一致`)
})

// ⑤ intent 含 U+2028 / 零宽 / RTL
await check('⑤ intent 含 \\u2028、零宽字符、RTL 标记：键与落库值同源、重记合并、召回不崩', () => {
  const agent = newAgent('weird-intent')
  agent.type({ action: 'create', name: '测试迭代' })
  const typeId = typeByName(agent.dir, '测试迭代').id
  const cases = [
    ['U+2028 行分隔符', 'R6 段落\u2028分隔意图'],
    ['零宽字符', 'R6\u200b零宽\u200d意图\ufeff'],
    ['RTL 标记', '\u202eR6 RTL\u200f标记\u2067意图'],
    ['三者混合', '\u2028\u200b\u202eR6 混合\u2069'],
  ]
  const problems = []
  cases.forEach(([label, intent], index) => {
    const action = `R6 怪字符动作 ${index + 1}`
    const key = taskKeyOf(intent, action)
    const first = agent.record({ intent, action, outcome: 'success', typeName: '测试迭代', note: `note\u2028${label}` })
    const second = agent.record({ intent, action, outcome: 'success', typeName: '测试迭代' })
    const rows = readStore(agent.dir).experiences
    const row = rows.find((item) => item.id === first.id)
    let recallError = null
    try {
      agent.recall({ intent, limit: 3 })
    } catch (error) {
      recallError = error
    }
    const intentStored = row !== undefined && String(row.intent) === String(intent).trim()
    const keySameSource = row !== undefined && taskKeyHash(row.intent, row.action) === key
    const indexOk = String(indexOf(agent.dir, key) || '') === String(typeId)
    const merged = second.action === 'updated' && second.id === first.id && second.hits === 2
    const noLoneSurrogate = row !== undefined && !LONE_SURROGATE.test(String(row.intent)) && !LONE_SURROGATE.test(String(row.action))
    if (!(key !== '' && intentStored && keySameSource && indexOk && merged && noLoneSurrogate && recallError === null)) {
      problems.push(`「${label}」→ 键=${key === '' ? '(空)' : key.slice(0, 8) + '…'} 落库=${intentStored} 键同源=${keySameSource} 索引=${indexOk} 合并=${merged} 无孤立代理=${noLoneSurrogate} 召回=${recallError ? '抛错' : 'ok'}`)
    }
  })
  assert.deepEqual(problems, [], `特殊字符 intent 必须键/落库/索引同源且不崩：\n${problems.join('\n')}`)
  assert.equal(readStore(agent.dir).experiences.length, cases.length, '每个不同 intent 一条，不能互相吞并')
  const keys = Object.keys(readManifest(agent.dir).taskIndex || {})
  assert.equal(keys.length, cases.length, '每个 intent 一个索引键')
  console.log(`       ⑤ 实测：${cases.length} 种特殊字符 intent 全部重记 hits=2、键与落库/索引同源、召回不崩；索引键 ${keys.length} 个、均 16 位十六进制=${keys.every((key) => /^[0-9a-f]{16}$/.test(key))}`)
})

// ⑥ 10 万码点 action
await check('⑥ 10 万码点 action（emoji / ASCII）：截断到 2000 码点、键与落库同源、不劈 emoji', () => {
  const agent = newAgent('huge-action')
  assert.ok([...'😀'.repeat(100000)].length === 100000, '前置：emoji 做法应按码点计 10 万')
  const intent = 'R6 十万码点意图'
  const emojiAction = '😀'.repeat(100000)
  const first = agent.record({ intent, action: emojiAction, outcome: 'success', typeName: '测试迭代' })
  const row = readStore(agent.dir).experiences.find((item) => item.id === first.id)
  assert.ok(row, 'emoji 长做法应落库')
  const points = [...String(row.action)]
  assert.equal(points.length, 2000, 'emoji 长做法必须截断到 2000 码点')
  assert.equal(points[points.length - 1], '…', '截断应用省略号收尾')
  assert.doesNotMatch(String(row.action), LONE_SURROGATE, '截断不能留下孤立代理项')
  const emojiKey = taskKeyOf(intent, emojiAction)
  assert.notEqual(emojiKey, '', '长做法应得到非空键')
  assert.equal(taskKeyHash(row.intent, row.action), emojiKey, '落库值的键必须与入参算出的键同源')
  assert.equal(String(indexOf(agent.dir, emojiKey) || ''), String(typeByName(agent.dir, '测试迭代').id), '索引键必须与落库值同源')

  const again = agent.record({ intent, action: `${emojiAction}TAIL`, outcome: 'success', typeName: '测试迭代' })
  assert.equal(again.action, 'updated', '截断点之后不同 → 必须命中同一条')
  assert.equal(again.id, first.id)
  assert.equal(again.hits, 2)
  assert.equal(readStore(agent.dir).experiences.length, 1, '不能因为超长入参新开一条')

  const asciiAction = 'a'.repeat(100000)
  const ascii = agent.record({ intent: 'R6 十万码点 ASCII 意图', action: asciiAction, outcome: 'success', typeName: '测试迭代' })
  const asciiRow = readStore(agent.dir).experiences.find((item) => item.id === ascii.id)
  assert.equal([...String(asciiRow.action)].length, 2000, 'ASCII 长做法同样截断到 2000 码点')
  assert.equal(taskKeyHash(asciiRow.intent, asciiRow.action), taskKeyOf('R6 十万码点 ASCII 意图', asciiAction), 'ASCII 落库值的键必须同源')
  console.log(`       ⑥ 实测：10 万码点 emoji/ASCII → 落库均为 ${[...String(row.action)].length}/${[...String(asciiRow.action)].length} 码点、无孤立代理；emoji 重记 hits=${again.hits}、全库 1 条`)
})

// ⑦ 类型被删后旧条仍在
await check('⑦ 类型被删后旧条仍在：重记不悬挂、engram_type list 计数与可见行一致、无幽灵类型', () => {
  const problems = []

  // 7a 正规删除：engram_type delete 把旧行改挂未分类
  const agent = newAgent('deleted-type')
  agent.type({ action: 'create', name: '临时R6甲' })
  const first = agent.record({ intent: 'R6 删类型意图甲', action: 'R6 删类型动作甲', outcome: 'success', typeName: '临时R6甲' })
  const second = agent.record({ intent: 'R6 删类型意图乙', action: 'R6 删类型动作乙', outcome: 'success', typeName: '临时R6甲' })
  const oldManifest = readManifest(agent.dir)
  const oldType = oldManifest.types.find((type) => type.name === '临时R6甲')
  assert.ok(oldType, '7a 前置：临时R6甲应存在')
  const removed = agent.type({ action: 'delete', name: '临时R6甲' })
  assert.equal(removed.moved, 2, '7a：删除类型应把 2 条旧行改挂未分类')
  assert.ok(!typeByName(agent.dir, '临时R6甲'), '7a：删除后类型声明必须消失')
  const afterDelete = readStore(agent.dir)
  assert.equal(afterDelete.experiences.length, 2, '7a：旧条必须仍在')
  assert.ok(afterDelete.experiences.every((row) => row.typeName === '未分类'), '7a：旧条应改挂未分类')
  const listAfterDelete = agent.type({ action: 'list' })
  const listNames = listAfterDelete.types.map((type) => type.name)
  const listSum = listAfterDelete.types.reduce((sum, type) => sum + Number(type.count || 0), 0)
  const unclassified = listAfterDelete.types.find((type) => type.name === '未分类')
  if (listNames.includes('临时R6甲') || listSum !== 2 || !unclassified || Number(unclassified.count) !== 2) {
    problems.push(`7a 正规删除后 list=[${listAfterDelete.types.map((type) => `${type.name}:${type.count}`).join(',')}]，与可见 2 行不符`)
  }
  assert.deepEqual(danglingTypeIds(agent.dir), [], '7a：分片行不能引用已删 typeId')
  const statsAfterDelete = readManifest(agent.dir).stats
  if (Object.prototype.hasOwnProperty.call(statsAfterDelete.tasksByType || {}, oldType.id)) {
    problems.push('7a 删除后 manifest.stats.tasksByType 仍留旧类型键（幽灵计数）')
  }
  assert.ok(!Object.keys(statsAfterDelete.tasksByType || {}).some((key) => key !== 'ty_other'), '7a：stats 里只应剩未分类')

  // 重记：不带 typeName → 命中旧条、不新开、不悬挂
  const rerecorded = agent.record({ intent: 'R6 删类型意图甲', action: 'R6 删类型动作甲', outcome: 'success' })
  assert.equal(rerecorded.action, 'updated', '7a：重记应命中旧条')
  assert.equal(rerecorded.id, first.id, '7a：必须命中原 id')
  assert.equal(rerecorded.hits, 2, '7a：hits 必须累加')
  assert.equal(rerecorded.typeName, '未分类', '7a：已删类型不能复活，回执应为未分类')
  const stillTwo = readStore(agent.dir).experiences
  assert.equal(stillTwo.length, 2, '7a：重记不能增生')
  assert.equal(stillTwo.find((row) => row.id === second.id).hits, 1, '7a：另一条 hits 不能被动到')
  assert.deepEqual(danglingTypeIds(agent.dir), [], '7a：重记后无悬挂 typeId')
  assert.equal(String(indexOf(agent.dir, taskKeyOf('R6 删类型意图甲', 'R6 删类型动作甲'))), 'ty_other', '7a：索引应指向未分类')
  const listAfterRerecord = agent.type({ action: 'list' })
  assert.equal(listAfterRerecord.types.reduce((sum, type) => sum + Number(type.count || 0), 0), 2, '7a：重记后 list 计数仍等于 2')

  // 7b 只删类型声明、分片旧行仍在（manifest 是缓存，事实源是分片）
  const surgery = newAgent('surgery-type')
  surgery.type({ action: 'create', name: '临时R6乙' })
  const s1 = surgery.record({ intent: 'R6 手删意图甲', action: 'R6 手删动作甲', outcome: 'success', typeName: '临时R6乙' })
  surgery.record({ intent: 'R6 手删意图乙', action: 'R6 手删动作乙', outcome: 'success', typeName: '临时R6乙' })
  const surgeryManifest = readManifest(surgery.dir)
  const surgeryType = surgeryManifest.types.find((type) => type.name === '临时R6乙')
  writeManifest(surgery.dir, {
    ...surgeryManifest,
    types: surgeryManifest.types.filter((type) => type.id !== surgeryType.id),
    clusters: (surgeryManifest.clusters || []).filter((cluster) => String(cluster.typeId || cluster.id) !== surgeryType.id),
  })
  const surgeryView = readStore(surgery.dir).experiences
  assert.equal(surgeryView.length, 2, '7b 前置：分片旧行仍在（读视图应能看到 2 行）')
  const surgeryList = agentAt(surgery.dir).type({ action: 'list' })
  const surgerySum = surgeryList.types.reduce((sum, type) => sum + Number(type.count || 0), 0)
  if (surgerySum !== surgeryView.length) {
    problems.push(`7b 只删类型声明后 list=[${surgeryList.types.map((type) => `${type.name}:${type.count}`).join(',')}] 合计 ${surgerySum}，但可见行有 ${surgeryView.length} 条（计数丢失）`)
  }
  const surgeryRerecord = surgery.record({ intent: 'R6 手删意图甲', action: 'R6 手删动作甲', outcome: 'success' })
  assert.equal(surgeryRerecord.action, 'updated', '7b：重记应命中旧条')
  assert.equal(surgeryRerecord.id, s1.id)
  assert.equal(surgeryRerecord.hits, 2)
  assert.deepEqual(danglingTypeIds(surgery.dir), [], '7b：重记后不能留悬挂 typeId')
  const surgeryListAfter = agentAt(surgery.dir).type({ action: 'list' })
  const surgeryRowsAfter = readStore(surgery.dir).experiences
  if (surgeryListAfter.types.reduce((sum, type) => sum + Number(type.count || 0), 0) !== surgeryRowsAfter.length) {
    problems.push('7b 重记后 list 计数仍与可见行不一致')
  }

  assert.deepEqual(problems, [], `类型删除后的 list 计数/悬挂必须自洽：\n${problems.join('\n')}`)
  console.log(`       ⑦ 实测：正规删除 moved=${removed.moved}、旧条仍 2 行、重记 hits=${rerecorded.hits}、list 合计 2、无悬挂/幽灵；手删声明后 list 合计=${surgerySum}（可见 ${surgeryView.length} 行）、重记后 ${surgeryRowsAfter.length} 行一致`)
})

// ⑧ usage.jsonl 轮转
await check('⑧ usage.jsonl 轮转（usageLogMaxBytes 配小）：shadow 行仍可读、JSON 不破、行不全丢', () => {
  const agent = newAgent('usage-rotate', { tagShadow: true, usageLogMaxBytes: 1024 })
  for (let index = 1; index <= 3; index += 1) {
    agent.record({ intent: `R6 用法意图 ${index}`, action: `R6 用法动作 ${index}`, outcome: 'success', typeName: '测试迭代' })
  }
  for (let index = 0; index < 12; index += 1) agent.recall({ intent: `R6 召回意图 ${index}`, limit: 3 })

  const usageFile = path.join(agent.dir, 'usage.jsonl')
  const rotatedFile = `${usageFile}.1`
  assert.ok(fs.existsSync(usageFile), '当前 usage.jsonl 应存在')
  assert.ok(fs.existsSync(rotatedFile), 'maxBytes=1024 + 12 次召回后应触发轮转（usage.jsonl.1 应存在）')

  const parseFile = (file) => {
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(text.endsWith('\n'), `${path.basename(file)} 必须以换行结尾（不能留半行）`)
    const lines = text.split('\n').filter((line) => line.trim() !== '')
    const parsed = []
    for (const line of lines) parsed.push(JSON.parse(line))
    return { lines: lines.length, parsed }
  }
  const current = parseFile(usageFile)
  const rotated = parseFile(rotatedFile)
  assert.ok(rotated.lines > 0, '轮转文件不能是空壳')
  const shadowOf = (rows) => rows.filter((row) => row && typeof row.shadow === 'object' && row.shadow !== null)
  const rotatedShadow = shadowOf(rotated.parsed)
  const currentShadow = shadowOf(current.parsed)
  assert.ok(rotatedShadow.length >= 1, '轮转文件里必须仍能读到 shadow 行')
  for (const row of [...rotatedShadow, ...currentShadow]) {
    assert.ok(Array.isArray(row.shadow.tagTop), 'shadow.tagTop 必须是数组')
    assert.ok(Array.isArray(row.shadow.typeTop), 'shadow.typeTop 必须是数组')
    assert.equal(typeof row.shadow.overlapAt5, 'number', 'shadow.overlapAt5 必须是数字')
    assert.ok(Array.isArray(row.ids), 'usage 行应保留 ids')
  }
  const usage = readUsage(agent.dir, 500)
  assert.ok(usage.length > 0, 'readUsage 应能读回轮转后的行')
  assert.ok(usage.every((row) => row && typeof row.tool === 'string'), 'readUsage 的每一行都必须是合法 JSON 对象')
  const usageShadow = shadowOf(usage)
  assert.ok(usageShadow.length >= 1, 'readUsage 必须能读到 shadow 行（.1 + 当前文件）')
  // 轮转不丢「最后一轮」：当前文件最后一行应是最后一次召回的 shadow。
  const last = usage[usage.length - 1]
  assert.equal(last.tool, 'engram_recall', 'readUsage 最后一行应是最后一次召回')
  assert.equal(typeof last.shadow, 'object', '最后一行仍要带 shadow')
  for (const file of [usageFile, rotatedFile]) {
    const size = fs.statSync(file).size
    assert.ok(size < 1024 + 2048, `${path.basename(file)} 轮转后不应无限增长（实测 ${size} 字节）`)
  }
  console.log(`       ⑧ 实测：usage.jsonl=${current.lines} 行（shadow ${currentShadow.length}）、usage.jsonl.1=${rotated.lines} 行（shadow ${rotatedShadow.length}）；两文件全部行 JSON 可解析、shadow 三键（overlapAt5/tagTop/typeTop）齐全；readUsage 读回 ${usage.length} 行含 ${usageShadow.length} 条 shadow`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
