/**
 * 0.21.3 主分类口径 · 第 2 轮 健壮性（计划书 v1.2 §0.1 D1~D4、§14、§21.1、§22）
 *
 * 与 R1 健壮性（iter-0213-r1-robust.test.mjs）同角度、不同坏输入：
 *  ① manifest.clusters 为空 / 缺字段（空库四变体 + 有经验四变体）→ 自动记账不崩、空库落未分类；
 *  ①-扩展 clusters 数组含 null 元素 → 自动记账不崩（R1 未覆盖的畸形缓存）；
 *  ② intent 10 万字符（emoji 代理对 + 零共享信号）→ 路由与落库不抛错、耗时可控；
 *  ③ origin 传 Symbol / 函数 / 普通对象（及 0/false/null）→ 不抛错、按手动处理；
 *  ④ autoRouteMinScore='abc'/负数/0/空串/null/Infinity/NaN → 回落默认 0.08（用 0.0188 分探针反证不是 0）；
 *  ⑤ shadow.tagTop 元素为 null / 无 id / id 为空串 → 过滤后数组仍合法；
 *  ⑥ 并发 5 次 record（自动+手动混，Promise.all）→ 类型不串、usage 行数 = 调用次数；
 *  ⑦ usage.jsonl 超上限轮转（usageLogMaxBytes=1024）后 shadow 行仍可读。
 *
 * 只测不改：不改内核、不改既有测试断言、不删用例。
 * Run: node kernel/tests/iter-0213-r2-robust.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore, readUsage } from '../store.js'
import { AUTO_ROUTE_MIN_SCORE, routeCluster } from '../cluster.js'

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
    record: (args) => call('engram_record', args),
    recall: (args) => call('engram_recall', args),
  }
}

function newAgent(label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r2-${label}-`))
  return agentAt(dir, config)
}

/** 克隆一份已 seed 的库，避免「坏 manifest 写回后自愈」污染下一个变体。 */
function cloneAgent(source, label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r2-${label}-`))
  fs.cpSync(source.dir, dir, { recursive: true })
  return agentAt(dir, config)
}

// 造一个真实活跃簇（3 条同类型、同意图族），让「有簇可路由」与「簇分数」都是真的。
function seedCluster(agent, typeName = '测试迭代') {
  for (const index of [1, 2, 3]) {
    agent.record({
      intent: `黑盒测试第 ${index} 轮：技能复用回执`,
      action: '只走工具入口调用，断言回执三态与 usage 契约',
      outcome: 'success',
      typeName,
      context: ['代码', '校验'],
    })
  }
}

function manifestFile(dir) {
  return path.join(dir, 'manifest.json')
}

function readManifestFile(dir) {
  return JSON.parse(fs.readFileSync(manifestFile(dir), 'utf8'))
}

function setClusters(dir, value) {
  const manifest = readManifestFile(dir)
  if (value === 'DELETE') delete manifest.clusters
  else manifest.clusters = value
  fs.writeFileSync(manifestFile(dir), JSON.stringify(manifest))
}

function usageLines(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
}

// ① clusters 为空 / 缺字段
await check('① clusters 为空/缺字段：空库落未分类、有经验按全量重算自愈，全程不崩', () => {
  // 1a 真·空库：manifest 只能靠第一次写盘产生，四种坏缓存都不许把自动记账带崩。
  const emptyAgent = newAgent('clusters-empty-lib')
  const first = emptyAgent.record({ intent: 'alphaone 自动记账', action: 'first empty-lib', outcome: 'unknown', origin: 'auto' })
  assert.equal(first.typeName, '未分类', '空库无同族信号必须落未分类')
  assert.equal(first.routedCluster, undefined, '空库没路由成功就不该带 routedCluster')

  const emptyVariants = [
    ['空数组', []],
    ['缺字段', 'DELETE'],
    ['null', null],
    ['非数组字符串', 'broken'],
  ]
  const emptyIntents = ['betatwo', 'gammatree', 'deltatfour', 'epsilonfive']
  emptyVariants.forEach(([label, value], index) => {
    setClusters(emptyAgent.dir, value)
    let out
    assert.doesNotThrow(() => {
      out = emptyAgent.record({ intent: emptyIntents[index], action: `empty variant ${index}`, outcome: 'unknown', origin: 'auto' })
    }, `${label}：自动记录不应抛错`)
    assert.equal(out.typeName, '未分类', `${label}：空库仍应落未分类，实际「${out.typeName}」`)
    assert.equal(out.routedCluster, undefined, `${label}：空库不应带 routedCluster`)
    const after = readManifestFile(emptyAgent.dir)
    assert.ok(Array.isArray(after.clusters) && after.clusters.length > 0, `${label}：写盘后 clusters 应自愈为非空数组`)
  })

  // 1b 有经验：manifest.clusters 只是派生缓存，坏掉时慢路径从分片重算，结果必须等于全量重算。
  const seeded = newAgent('clusters-seeded-master')
  seedCluster(seeded)
  const probeIntent = '黑盒测试：技能复用回执'
  const expected = routeCluster(readStore(seeded.dir), probeIntent, { minScore: AUTO_ROUTE_MIN_SCORE })
  const expectedType = expected.fallback ? '未分类' : expected.name

  const seededVariants = [
    ['空数组', []],
    ['缺字段', 'DELETE'],
    ['null', null],
    ['非数组字符串', 'broken'],
  ]
  seededVariants.forEach(([label, value], index) => {
    const agent = cloneAgent(seeded, `clusters-seeded-${index}`)
    setClusters(agent.dir, value)
    const action = `seeded variant ${index} action`
    let out
    assert.doesNotThrow(() => {
      out = agent.record({ intent: probeIntent, action, outcome: 'unknown', origin: 'auto' })
    }, `${label}：缓存坏掉时自动记录不应抛错`)
    assert.equal(out.typeName, expectedType, `${label}：缓存坏掉不能改变最终归属（全量重算=「${expectedType}」），实际「${out.typeName}」`)
    if (!expected.fallback) {
      assert.ok(out.routedCluster !== undefined, `${label}：应命中真实簇并带 routedCluster`)
      assert.equal(out.routedCluster.name, expectedType, `${label}：routedCluster 名字必须与落库类型一致`)
      assert.ok(Number(out.routedCluster.score) >= AUTO_ROUTE_MIN_SCORE, `${label}：路由分数必须过 0.08 门槛`)
    }
    const store = readStore(agent.dir)
    const row = store.experiences.find((item) => item.action === action)
    assert.ok(row, `${label}：记录仍应落库`)
    assert.equal(row.typeName, out.typeName, `${label}：落库类型应与回执一致`)
    const after = readManifestFile(agent.dir)
    assert.ok(Array.isArray(after.clusters) && after.clusters.length > 0, `${label}：写盘后 clusters 应自愈为非空数组`)
  })
})

// ①-扩展（R1 未覆盖）：clusters 数组里混进 null 元素
await check('①-扩展 clusters 数组含 null 元素：自动记录不崩（畸形缓存）', () => {
  const seeded = newAgent('clusters-nullitem-master')
  seedCluster(seeded)
  const agent = cloneAgent(seeded, 'clusters-nullitem')
  setClusters(agent.dir, [null])
  let out
  assert.doesNotThrow(() => {
    out = agent.record({ intent: '黑盒测试：技能复用回执', action: 'nullitem action', outcome: 'unknown', origin: 'auto' })
  }, 'clusters=[null] 不应让自动记录抛错（缓存损坏应回落/重算，而不是读 null.stats）')
  assert.ok(out && typeof out.typeName === 'string', '回执仍应有 typeName')
})

// ② intent 10 万字符
await check('② intent 10 万字符（emoji 代理对 + 零共享信号）：不抛错、耗时可控、截断与 JSON 合法', () => {
  const agent = newAgent('huge-intent')
  seedCluster(agent)
  // 100000 个码点（emoji 是代理对，UTF-16 长度更大），且与簇没有共享信号。
  const zeroSignal = `${'😀'.repeat(50000)}${'汉'.repeat(50000)}endtoken`
  assert.ok([...zeroSignal].length >= 100000, `前置：意图应 ≥10 万字符，实际 ${[...zeroSignal].length}`)

  const zeroStart = performance.now()
  let zeroOut
  assert.doesNotThrow(() => {
    zeroOut = agent.record({ intent: zeroSignal, action: 'huge zero action', outcome: 'unknown', origin: 'auto' })
  }, '10 万字符（零共享信号）不应让自动记录抛错')
  const zeroMs = performance.now() - zeroStart
  assert.ok(zeroMs < 5000, `零信号长意图自动记录耗时 ${Math.round(zeroMs)}ms，超过 5s`)
  assert.equal(zeroOut.typeName, '未分类', '零共享信号的 10 万字符意图不应被归族')
  assert.equal(zeroOut.routedCluster, undefined, '零共享信号不应带 routedCluster')

  const related = `黑盒测试：技能复用回执 ${'汉'.repeat(100000)}`
  const relatedStart = performance.now()
  let relatedOut
  assert.doesNotThrow(() => {
    relatedOut = agent.record({ intent: related, action: 'huge related action', outcome: 'success', origin: 'auto' })
  }, '10 万字符（有共享信号）不应让自动记录抛错')
  const relatedMs = performance.now() - relatedStart
  assert.ok(relatedMs < 5000, `长意图自动记录耗时 ${Math.round(relatedMs)}ms，超过 5s`)
  assert.equal(relatedOut.typeName, '测试迭代', '10 万字符仍应按真实簇分数路由到「测试迭代」')
  assert.ok(relatedOut.routedCluster !== undefined, '长意图归族应带 routedCluster')

  const store = readStore(agent.dir)
  for (const [label, action, max] of [['零信号', 'huge zero action', 500], ['有信号', 'huge related action', 500]]) {
    const row = store.experiences.find((item) => item.action === action)
    assert.ok(row, `${label}：10 万字符意图应落库`)
    // store 按码点截断（Array.from），emoji 占 2 个 UTF-16 单元，所以这里数码点而不是 .length。
    assert.ok([...String(row.intent)].length <= max, `${label}：落库 intent 应截断到 ≤${max} 码点，实际 ${[...String(row.intent)].length}`)
    assert.ok(String(row.intent).length <= max * 2, `${label}：落库 intent 的 UTF-16 长度也不应超过 ${max * 2}，实际 ${String(row.intent).length}`)
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(row.intent)), `${label}：落库 intent 的 JSON 序列化必须合法`)
  }

  const usage = readUsage(agent.dir, 100)
  usage.forEach((row) => JSON.parse(JSON.stringify(row)))
  const recordRows = usage.filter((row) => row.tool === 'engram_record')
  const lastRecord = recordRows[recordRows.length - 1]
  assert.ok(lastRecord, '应写出 engram_record 的 usage 行')
  assert.ok(String(lastRecord.intent).length <= 120, `usage intent 应截断到 ≤120，实际 ${String(lastRecord.intent).length}`)

  const recallStart = performance.now()
  let payload
  assert.doesNotThrow(() => {
    payload = agent.recall({ intent: zeroSignal, detail: true, limit: 5 })
  }, '10 万字符意图不应让召回抛错')
  const recallMs = performance.now() - recallStart
  assert.ok(recallMs < 5000, `召回耗时 ${Math.round(recallMs)}ms，超过 5s`)
  assert.ok(Array.isArray(payload.candidates), '召回应照常返回 candidates')
  console.log(`       ② 实测：零信号记录 ${Math.round(zeroMs)}ms、有信号记录 ${Math.round(relatedMs)}ms、召回 ${Math.round(recallMs)}ms`)
})

// ③ origin 怪值
await check('③ origin 为 Symbol/函数/对象（及 0/false/null）：不抛错、按手动处理', () => {
  const agent = newAgent('weird-origin')
  seedCluster(agent)
  const cases = [
    ['Symbol', Symbol('auto')],
    ['函数', function autoRecordOrigin() {}],
    ['对象', { kind: 'auto' }],
    ['0', 0],
    ['false', false],
    ['null', null],
  ]
  cases.forEach(([label, origin]) => {
    let out
    assert.doesNotThrow(() => {
      out = agent.record({ intent: '黑盒测试：技能复用回执', action: `origin ${label}`, outcome: 'success', origin })
    }, `origin 为${label}时不应抛错`)
    assert.equal(out.typeName, '未分类', `origin 为${label}时应按手动记录处理（落未分类），实际「${out.typeName}」`)
    assert.equal(out.routedCluster, undefined, `origin 为${label}时不应路由归族`)
    assert.ok(String(out.typeWarning || '').includes('本条未分类'), `origin 为${label}时应给未分类回执，实际：${out.typeWarning}`)
    const row = readStore(agent.dir).experiences.find((item) => item.action === `origin ${label}`)
    assert.ok(row, `origin 为${label}时应落库`)
    assert.equal(row.origin, 'manual', `origin 为${label}时落库来源必须是 manual`)
  })
})

// ④ autoRouteMinScore 非法值
await check('④ autoRouteMinScore=abc/负数/0/空串/null/Infinity/NaN：回落默认 0.08（不是 0）', () => {
  const master = newAgent('min-score-master')
  seedCluster(master)
  const probe = '技能复用回执'
  const base = routeCluster(readStore(master.dir), probe, { minScore: 0 })
  const score = Number(base.score)
  assert.equal(base.fallback, false, '前置：探针意图应能拿到 top1 簇分数')
  assert.ok(score > 0 && score < AUTO_ROUTE_MIN_SCORE, `前置：探针分数应在 (0, ${AUTO_ROUTE_MIN_SCORE})，实际 ${score}`)
  assert.equal(AUTO_ROUTE_MIN_SCORE, 0.08, '默认门槛必须是 0.08')

  // 正控：门槛压到分数以下（0.01）时自动记录必须归族，证明探针本身有效。
  const control = cloneAgent(master, 'min-score-control', { autoRouteMinScore: 0.01 })
  const controlOut = control.record({ intent: probe, action: 'control 0.01 action', outcome: 'unknown', origin: 'auto' })
  assert.equal(controlOut.typeName, base.name, `0.01 门槛应命中「${base.name}」，实际「${controlOut.typeName}」`)
  assert.ok(controlOut.routedCluster !== undefined, '0.01 门槛命中时应带 routedCluster')

  const badValues = [
    ['abc', 'abc'],
    ['负数 -0.5', -0.5],
    ['负数 -1', -1],
    ['0', 0],
    ['空串', ''],
    ['null', null],
    ['Infinity', Infinity],
    ['NaN', NaN],
  ]
  badValues.forEach(([label, value], index) => {
    const agent = cloneAgent(master, `min-score-variant-${index}`, { autoRouteMinScore: value })
    let out
    assert.doesNotThrow(() => {
      out = agent.record({ intent: probe, action: `bad threshold ${index} action`, outcome: 'unknown', origin: 'auto' })
    }, `autoRouteMinScore=${label} 不应让自动记录抛错`)
    assert.equal(out.typeName, '未分类', `autoRouteMinScore=${label} 应回落默认 0.08（探针 ${score} < 0.08），实际归到「${out.typeName}」`)
    assert.equal(out.routedCluster, undefined, `autoRouteMinScore=${label} 不应带 routedCluster`)
  })

  // 显式 0.08 与默认回落同结果，作为「默认值就是 0.08」的对照。
  const explicit = cloneAgent(master, 'min-score-008', { autoRouteMinScore: 0.08 })
  const explicitOut = explicit.record({ intent: probe, action: 'explicit 0.08 action', outcome: 'unknown', origin: 'auto' })
  assert.equal(explicitOut.typeName, '未分类', '显式 0.08 下探针分数不足，应落未分类')
  console.log(`       ④ 实测：探针 score=${score}；0.01 控制组 →「${controlOut.typeName}」；8 种非法值全部落「未分类」`)
})

// ⑤ shadow.tagTop 脏 id
await check('⑤ shadow.tagTop 元素为空串/无 id/null：落盘过滤后仍是合法非空 id 数组', () => {
  const agent = newAgent('shadow-dirty-ids')
  const iso = new Date().toISOString()
  const base = {
    intent: '提交 PPT 文件',
    action: '做法',
    context: ['提交', 'PPT'],
    G: 0.8,
    GOutcome: 0.8,
    outcome: 'success',
    ts: iso,
    lastSeenAt: iso,
    typeId: 'ty_ppt',
    typeName: 'PPT / 课件',
    verdict: 'decided',
  }
  const rows = [{ ...base, id: 'ex_valid', action: '合法 id 行', context: ['提交', 'PPT', '校验'], G: 0.9, GOutcome: 0.9 }]
  // 15 条脏行：id 空串 / 无 id 字段 / null 各 5 条；覆盖度低，不会把合法行挤出 top5。
  for (let index = 0; index < 15; index += 1) {
    const dirty = { ...base, action: `脏行 ${index}`, context: ['提交'], G: 0.2, GOutcome: 0.2 }
    if (index % 3 === 0) dirty.id = ''
    else if (index % 3 === 1) delete dirty.id
    else dirty.id = null
    rows.push(dirty)
  }
  fs.writeFileSync(path.join(agent.dir, 'exp-lib.json'), JSON.stringify({
    version: 1,
    types: [{ id: 'ty_ppt', name: 'PPT / 课件', description: '' }],
    experiences: rows,
  }))

  const payload = agent.recall({ intent: '提交 PPT 文件', tagShadow: true })
  const inMemory = payload.tagShadow.tagTop
  assert.ok(Array.isArray(inMemory) && inMemory.length >= 2, '前置：影子内存里应确实出现脏 id 项')
  assert.ok(inMemory.some((item) => item && item.id === ''), '前置：影子内存 tagTop 应含空 id 项（否则没测到过滤路径）')

  const recallRows = readUsage(agent.dir, 50).filter((row) => row.tool === 'engram_recall')
  const last = recallRows[recallRows.length - 1]
  assert.ok(last && last.shadow !== undefined, 'usage 行应带 shadow')
  const tagTop = last.shadow.tagTop
  assert.ok(Array.isArray(tagTop), 'shadow.tagTop 应是数组')
  assert.deepEqual(tagTop, ['ex_valid'], `过滤后只应留合法非空 id，实际 ${JSON.stringify(tagTop)}`)
  assert.ok(tagTop.length <= 5, 'shadow.tagTop 最多 5 条')
  assert.ok(tagTop.every((id) => typeof id === 'string' && id !== ''), 'shadow.tagTop 不能含 null/空串')
  assert.ok(Array.isArray(last.shadow.typeTop) && last.shadow.typeTop.every((id) => typeof id === 'string' && id !== ''), 'shadow.typeTop 也只能是非空字符串 id')
  assert.ok(Number.isInteger(last.shadow.overlapAt5) && last.shadow.overlapAt5 >= 0 && last.shadow.overlapAt5 <= 5, 'overlapAt5 应是 0..5 的整数')
  assert.ok(!('tagShadow' in last), '落盘字段名仍是 shadow')
  // 整份日志每行都必须是合法 JSON，不能因为脏 id 写出半行。
  usageLines(path.join(agent.dir, 'usage.jsonl')).forEach((line) => JSON.parse(line))
  console.log(`       ⑤ 实测：内存 top5 脏 id ${inMemory.filter((item) => !item || typeof item.id !== 'string' || item.id === '').length} 个 → 落盘 ${JSON.stringify(tagTop)}`)
})

// ⑥ 并发 5 次 record
await check('⑥ 并发 5 次 record（3 自动真归族 + 2 手动显式）：类型不串、usage 行数=调用次数', async () => {
  const agent = newAgent('concurrent')
  seedCluster(agent)
  const before = readUsage(agent.dir, 500).length
  const jobs = [
    { intent: '黑盒测试：技能复用回执', typeName: '测试迭代', args: { action: '并发 自动甲', outcome: 'unknown', origin: 'auto' } },
    { intent: '并发乙：手动开发', typeName: '开发', args: { action: '并发 手动乙', outcome: 'success', typeName: '开发' } },
    { intent: '黑盒测试：技能复用回执', typeName: '测试迭代', args: { action: '并发 自动丙', outcome: 'unknown', origin: 'auto' } },
    { intent: '并发丁：手动办公', typeName: '办公', args: { action: '并发 手动丁', outcome: 'success', typeName: '办公' } },
    { intent: '黑盒测试：技能复用回执', typeName: '测试迭代', args: { action: '并发 自动戊', outcome: 'unknown', origin: 'auto' } },
  ]
  const outs = await Promise.all(jobs.map((job) => Promise.resolve().then(() => agent.record({ intent: job.intent, ...job.args }))))

  jobs.forEach((job, index) => {
    assert.equal(outs[index].typeName, job.typeName, `${job.args.action} 回执类型串了：期望「${job.typeName}」，实际「${outs[index].typeName}」`)
    if (job.args.origin === 'auto') {
      assert.ok(outs[index].routedCluster !== undefined, `${job.args.action} 是自动记录，应带 routedCluster`)
      assert.equal(outs[index].routedCluster.name, job.typeName, `${job.args.action} routedCluster 名字应与落库类型一致`)
    } else {
      assert.equal(outs[index].routedCluster, undefined, `${job.args.action} 是手动记录，不应路由`)
    }
  })
  const store = readStore(agent.dir)
  for (const job of jobs) {
    const row = store.experiences.find((item) => item.action === job.args.action)
    assert.ok(row, `${job.args.action} 应落库`)
    assert.equal(row.typeName, job.typeName, `${job.args.action} 落库类型串了：期望「${job.typeName}」，实际「${row.typeName}」`)
  }

  const after = readUsage(agent.dir, 500)
  assert.equal(after.length - before, jobs.length, `usage 行数应等于调用次数（${jobs.length}），实际新增 ${after.length - before}`)
  const addedRecordRows = after.slice(before).filter((row) => row.tool === 'engram_record')
  assert.equal(addedRecordRows.length, jobs.length, '5 次调用应写 5 行 engram_record')
  assert.deepEqual(addedRecordRows.map((row) => row.typeName), jobs.map((job) => job.typeName), 'usage 行的 typeName 顺序/内容应与回执一致（未串台）')
})

// ⑦ usage.jsonl 轮转
await check('⑦ usage.jsonl 超上限轮转后 shadow 行仍可读', () => {
  const agent = newAgent('usage-rotate', { usageLogMaxBytes: 1024 })
  seedCluster(agent)
  agent.recall({ intent: '黑盒测试 技能复用 回执', tagShadow: true })
  agent.recall({ intent: '黑盒测试 技能复用 回执', tagShadow: true })

  const currentFile = path.join(agent.dir, 'usage.jsonl')
  const rotatedFile = `${currentFile}.1`
  assert.ok(fs.existsSync(rotatedFile), '写入超过 usageLogMaxBytes 后应产生 usage.jsonl.1')

  // 两个文件都必须逐行可解析（轮转不能把一行劈开）。
  for (const file of [rotatedFile, currentFile]) {
    const lines = usageLines(file)
    assert.ok(lines.length > 0, `${path.basename(file)} 不应为空`)
    lines.forEach((line) => JSON.parse(line))
  }

  const archivedRows = usageLines(rotatedFile).map((line) => JSON.parse(line))
  const archivedShadow = archivedRows.filter((row) => row.shadow !== undefined)
  assert.ok(archivedShadow.length >= 1, '轮转文件 .1 里应保留可解析的 shadow 行')
  const currentRows = usageLines(currentFile).map((line) => JSON.parse(line))
  assert.ok(currentRows.some((row) => row.shadow !== undefined), '当前文件里应保留最新 shadow 行')

  const rows = readUsage(agent.dir, 500)
  const shadowRows = rows.filter((row) => row.tool === 'engram_recall' && row.shadow !== undefined)
  assert.equal(shadowRows.length, 2, `两次 tagShadow 召回应读回 2 条 shadow 行，实际 ${shadowRows.length}`)
  for (const row of shadowRows) {
    assert.ok(Number.isInteger(row.shadow.overlapAt5) && row.shadow.overlapAt5 >= 0 && row.shadow.overlapAt5 <= 5, `shadow.overlapAt5 非法：${row.shadow.overlapAt5}`)
    assert.ok(Array.isArray(row.shadow.tagTop), 'shadow.tagTop 应是数组')
    assert.ok(row.shadow.tagTop.every((id) => typeof id === 'string' && id !== ''), `shadow.tagTop 只能是非空字符串：${JSON.stringify(row.shadow.tagTop)}`)
    assert.ok(Array.isArray(row.shadow.typeTop) && row.shadow.typeTop.every((id) => typeof id === 'string' && id !== ''), 'shadow.typeTop 只能是非空字符串')
    assert.ok(!('tagShadow' in row), '落盘字段名仍是 shadow')
  }
  console.log(`       ⑦ 实测：.1 行 ${usageLines(rotatedFile).length}（含 shadow ${archivedShadow.length}）、当前文件行 ${currentRows.length}、readUsage shadow 行 ${shadowRows.length}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
