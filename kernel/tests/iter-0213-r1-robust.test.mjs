/**
 * 0.21.3 主分类口径 · 第 1 轮 健壮性（计划书 v1.2 §0.1 D1~D4、§14、§21.1、§22）
 *
 * 验的是「坏输入不崩、不静默走偏」：
 *  ① manifest.clusters 为空 / 缺字段 → 自动记录不崩；空库落未分类，有经验则按全量重算归族；
 *  ② intent 10 万字符 → 路由与落库不抛错、耗时可控；
 *  ③ origin 传 Symbol / 函数 / 对象 → 不抛错，且不被当成自动记录；
 *  ④ autoRouteMinScore='abc' 或负数 → 回落默认 0.08（不是 0，也不是崩溃）；
 *  ⑤ shadow.tagTop 里空串 / 无 id / null id → 过滤后落盘仍是合法非空 id 数组；
 *  ⑥ 并发 5 次 record（自动+手动混）→ 类型不串、usage 行数 = 调用次数；
 *  ⑦ usage.jsonl 超上限轮转后 shadow 行仍可读；
 *  ⑧ 瘦身档提示段含主分类引导且 ≤160 字符（§22.1 store.js 条目）。
 *
 * 只测不改：不改内核、不改既有断言。
 * Run: node kernel/tests/iter-0213-r1-robust.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore, readUsage, renderHint } from '../store.js'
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

function newAgent(label, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r1-${label}-`))
  const tools = buildTools(defineTool, { dataDir: dir, ...config })
  const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
  return {
    dir,
    record: (args) => call('engram_record', args),
    recall: (args) => call('engram_recall', args),
  }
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

// ① 库里 clusters 为空 / manifest 缺 clusters 字段
// 实测：manifest.clusters 只是缓存，坏掉时写入慢路径会从分片重算簇，所以「有经验但缓存坏」
// 仍会正确归族；只有真无同族信号（空库）才落未分类。两种情况都不许崩、不许串到别的类型。
await check('① clusters 为空/缺字段：自动记录不崩，无同族信号才落未分类', () => {
  // 1a 真·空库（没有任何经验，也就没有任何簇）：自动记录必须落未分类。
  const emptyAgent = newAgent('clusters-empty-lib')
  let emptyOut
  assert.doesNotThrow(() => {
    emptyOut = emptyAgent.record({ intent: '黑盒测试：技能复用回执', action: '自动记录：空库', outcome: 'unknown', origin: 'auto' })
  }, '空库自动记录不应抛错')
  assert.equal(emptyOut.typeName, '未分类', `空库无簇可路由时必须落「未分类」，实际「${emptyOut.typeName}」`)
  assert.equal(emptyOut.routedCluster, undefined, '空库没路由成功就不该带 routedCluster')

  // 1b 有经验但 manifest.clusters 坏掉：不崩；结果要么等于全量重算的簇路由，要么落未分类。
  for (const mode of ['empty', 'missing']) {
    const agent = newAgent(`manifest-${mode}`)
    seedCluster(agent)
    const intent = '黑盒测试：技能复用回执'
    const expected = routeCluster(readStore(agent.dir), intent, { minScore: AUTO_ROUTE_MIN_SCORE })
    const expectedType = expected.fallback ? '未分类' : expected.name

    const manifestFile = path.join(agent.dir, 'manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
    assert.ok(Array.isArray(manifest.clusters) && manifest.clusters.length > 0, `${mode}：前置条件——seed 后 manifest 应已有簇缓存`)
    if (mode === 'empty') manifest.clusters = []
    else delete manifest.clusters
    fs.writeFileSync(manifestFile, JSON.stringify(manifest))

    let out
    assert.doesNotThrow(() => {
      out = agent.record({ intent, action: '自动记录：簇缓存坏掉', outcome: 'unknown', origin: 'auto' })
    }, `${mode}：簇缓存坏掉时自动记录不应抛错`)
    assert.ok(['未分类', expectedType].includes(out.typeName), `${mode}：只能落未分类或按全量重算归族（期望「${expectedType}」），实际「${out.typeName}」`)
    assert.equal(out.typeName, expectedType, `${mode}：缓存坏掉不能改变最终归属（全量重算=「${expectedType}」）`)
    if (out.routedCluster !== undefined) {
      assert.equal(out.routedCluster.name, out.typeName, `${mode}：routedCluster 的名字必须与落库类型一致`)
      assert.ok(Number(out.routedCluster.score) >= AUTO_ROUTE_MIN_SCORE, `${mode}：路由分数必须过门槛`)
    }

    const store = readStore(agent.dir)
    const row = store.experiences.find((item) => item.intent === intent)
    assert.ok(row, `${mode}：记录仍应落库`)
    assert.equal(row.typeName, out.typeName, `${mode}：落库类型应与回执一致`)
  }
})

// ② intent 10 万字符
await check('② intent 10 万字符：路由与落库不抛错、耗时可控', () => {
  const agent = newAgent('huge-intent')
  seedCluster(agent)
  const hugeIntent = `黑盒测试 技能复用 回执 ${'汉'.repeat(100000)}`
  assert.ok(hugeIntent.length >= 100000, '前置：意图长度应 ≥10 万字符')

  const recordStart = performance.now()
  let out
  assert.doesNotThrow(() => {
    out = agent.record({ intent: hugeIntent, action: '长意图写入', outcome: 'success', origin: 'auto' })
  }, '10 万字符意图不应让自动记录抛错')
  const recordMs = performance.now() - recordStart
  assert.ok(recordMs < 5000, `自动记录耗时 ${Math.round(recordMs)}ms，超过 5s 上限`)
  assert.notEqual(out.typeName, '未分类', '10 万字符意图仍应能按真实簇分数路由（不该因长度失败）')

  const store = readStore(agent.dir)
  const row = store.experiences.find((item) => String(item.intent).startsWith('黑盒测试 技能复用 回执'))
  assert.ok(row, '10 万字符意图应落库')
  assert.ok(row.intent.length <= 500, `落库 intent 应被截断到 ≤500 字符，实际 ${row.intent.length}`)

  const recallStart = performance.now()
  let payload
  assert.doesNotThrow(() => {
    payload = agent.recall({ intent: hugeIntent, detail: true, limit: 5 })
  }, '10 万字符意图不应让召回抛错')
  const recallMs = performance.now() - recallStart
  assert.ok(recallMs < 5000, `召回耗时 ${Math.round(recallMs)}ms，超过 5s 上限`)
  assert.ok(Array.isArray(payload.candidates), '召回应照常返回 candidates')

  const recordRows = readUsage(agent.dir, 200).filter((item) => item.tool === 'engram_record')
  const lastRecordRow = recordRows[recordRows.length - 1]
  assert.ok(lastRecordRow, '应写出 engram_record 的 usage 行')
  assert.ok(lastRecordRow.intent.length <= 120, `usage 行 intent 应截断到 ≤120，实际 ${lastRecordRow.intent.length}`)
  console.log(`       ② 实测：自动记录 ${Math.round(recordMs)}ms、召回 ${Math.round(recallMs)}ms；落库 intent ${row.intent.length} 字、usage intent ${lastRecordRow.intent.length} 字`)
})

// ③ origin 怪值
await check('③ origin 为 Symbol/函数/对象：不抛错，且不被误当自动记录', () => {
  const agent = newAgent('weird-origin')
  seedCluster(agent)
  const cases = [
    ['Symbol', Symbol('auto')],
    ['函数', function autoRecordOrigin() {}],
    ['对象', { kind: 'auto' }],
  ]
  for (const [label, origin] of cases) {
    let out
    assert.doesNotThrow(() => {
      out = agent.record({ intent: '黑盒测试：技能复用回执', action: `怪 origin ${label}`, outcome: 'success', origin })
    }, `origin 为${label}时不应抛错`)
    assert.equal(out.typeName, '未分类', `origin 为${label}时应按手动记录处理（落未分类），实际「${out.typeName}」`)
    assert.equal(out.routedCluster, undefined, `origin 为${label}时不应路由归族`)
    assert.ok(String(out.typeWarning || '').includes('本条未分类'), `origin 为${label}时应给未分类回执，实际：${out.typeWarning}`)
  }
})

// ④ autoRouteMinScore 非法值
await check('④ autoRouteMinScore=abc 或负数：回落默认 0.08（不是 0、不是崩溃）', () => {
  const relatedIntent = '黑盒测试：技能复用回执'

  // 'abc'：不是数字 → 回落默认。相关意图分数实测约 0.10，默认 0.08 应命中。
  const abcAgent = newAgent('min-score-abc', { autoRouteMinScore: 'abc' })
  seedCluster(abcAgent)
  const abcRelated = abcAgent.record({ intent: relatedIntent, action: '自动记录：abc 门槛探针', outcome: 'unknown', origin: 'auto' })
  assert.notEqual(abcRelated.typeName, '未分类', `'abc' 应回落默认 0.08；相关意图应命中，实际「${abcRelated.typeName}」`)
  assert.ok(abcRelated.routedCluster !== undefined && Number(abcRelated.routedCluster.score) >= 0.08, "'abc' 回落默认后命中分数应 ≥0.08")
  const abcUnrelated = abcAgent.record({ intent: '随便聊两句天气', action: '不做任何事', outcome: 'success', origin: 'auto' })
  assert.equal(abcUnrelated.typeName, '未分类', "'abc' 必须回落默认 0.08，不能回落成 0（0 会把任何意图都归到 top1 簇）")
  console.log(`       ④ 实测：'abc' → 相关意图「${abcRelated.typeName}」（score=${abcRelated.routedCluster && abcRelated.routedCluster.score}）、无关意图「${abcUnrelated.typeName}」`)

  // 负数：同样是非法门槛 → 应回落默认。默认 0.08 下，分数为 0 的无关意图必须不归族。
  const negAgent = newAgent('min-score-neg', { autoRouteMinScore: -0.5 })
  seedCluster(negAgent)
  const negRelated = negAgent.record({ intent: relatedIntent, action: '自动记录：负数门槛探针', outcome: 'unknown', origin: 'auto' })
  assert.notEqual(negRelated.typeName, '未分类', `负数门槛应回落默认 0.08；相关意图应命中，实际「${negRelated.typeName}」`)
  const negUnrelated = negAgent.record({ intent: '随便聊两句天气', action: '不做任何事', outcome: 'success', origin: 'auto' })
  assert.equal(
    negUnrelated.typeName,
    '未分类',
    `负数门槛必须回落默认 0.08，不能当成 0/-1 用；实际路由到「${negUnrelated.typeName}」`
      + (negUnrelated.routedCluster === undefined ? '' : `，score=${negUnrelated.routedCluster.score}`),
  )
})

// ⑤ shadow.tagTop 的脏 id
await check('⑤ shadow.tagTop 含空串/无 id/null id：落盘过滤后仍是合法非空 id 数组', () => {
  const agent = newAgent('shadow-bad-id')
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
  // 旧单文件库：四条里只有一条有合法 id，其余分别是空串、无字段、null。
  fs.writeFileSync(path.join(agent.dir, 'exp-lib.json'), JSON.stringify({
    version: 1,
    types: [{ id: 'ty_ppt', name: 'PPT / 课件', description: '' }],
    experiences: [
      { ...base, id: 'ex_ok' },
      { ...base, id: '', action: '空串 id' },
      { ...base, action: '无 id 字段' },
      { ...base, id: null, action: 'null id' },
    ],
  }))

  const payload = agent.recall({ intent: '提交 PPT 文件', tagShadow: true })
  const inMemory = payload.tagShadow.tagTop
  assert.ok(Array.isArray(inMemory) && inMemory.length >= 2, '前置：影子内存里应确实出现脏 id 项')
  assert.ok(inMemory.some((item) => item && item.id === ''), '前置：影子内存 tagTop 应含空 id 项（否则没测到过滤路径）')

  const recallRows = readUsage(agent.dir, 50).filter((item) => item.tool === 'engram_recall')
  const last = recallRows[recallRows.length - 1]
  assert.ok(last && last.shadow !== undefined, 'usage 行应带 shadow')
  const tagTop = last.shadow.tagTop
  assert.ok(Array.isArray(tagTop), 'shadow.tagTop 应是数组')
  assert.deepEqual(tagTop, ['ex_ok'], `过滤后只应留合法非空 id，实际 ${JSON.stringify(tagTop)}`)
  assert.ok(tagTop.length <= 5, 'shadow.tagTop 最多 5 条')
  assert.ok(tagTop.every((id) => typeof id === 'string' && id !== ''), 'shadow.tagTop 不能含 null/空串')
  assert.ok(Array.isArray(last.shadow.typeTop) && last.shadow.typeTop.every((id) => typeof id === 'string' && id !== ''), 'shadow.typeTop 也只能是非空字符串 id')
  assert.ok(Number.isInteger(last.shadow.overlapAt5) && last.shadow.overlapAt5 >= 0 && last.shadow.overlapAt5 <= 5, 'overlapAt5 应是 0..5 的整数')
  assert.ok(!('tagShadow' in last), '落盘字段名仍是 shadow')
})

// ⑥ 并发 5 次 record
await check('⑥ 并发 5 次 record（自动+手动混）：类型不串、usage 行数=调用次数', async () => {
  const agent = newAgent('concurrent')
  const before = readUsage(agent.dir, 500).length
  const jobs = [
    { intent: '并发甲：手动开发', typeName: '开发', args: { action: '做法甲', outcome: 'success', typeName: '开发' } },
    { intent: '并发乙：自动记录', typeName: '未分类', args: { action: '做法乙', outcome: 'unknown', origin: 'auto' } },
    { intent: '并发丙：手动办公', typeName: '办公', args: { action: '做法丙', outcome: 'success', typeName: '办公' } },
    { intent: '并发丁：自动记录', typeName: '未分类', args: { action: '做法丁', outcome: 'unknown', origin: 'auto' } },
    { intent: '并发戊：手动系统', typeName: '系统', args: { action: '做法戊', outcome: 'success', typeName: '系统' } },
  ]
  const outs = await Promise.all(jobs.map((job) => Promise.resolve().then(() => agent.record({ intent: job.intent, ...job.args }))))

  jobs.forEach((job, index) => {
    assert.equal(outs[index].typeName, job.typeName, `${job.intent} 回执类型串了：期望「${job.typeName}」，实际「${outs[index].typeName}」`)
  })
  const store = readStore(agent.dir)
  for (const job of jobs) {
    const row = store.experiences.find((item) => item.intent === job.intent)
    assert.ok(row, `${job.intent} 应落库`)
    assert.equal(row.typeName, job.typeName, `${job.intent} 落库类型串了：期望「${job.typeName}」，实际「${row.typeName}」`)
  }

  const after = readUsage(agent.dir, 500)
  assert.equal(after.length - before, jobs.length, `usage 行数应等于调用次数（${jobs.length}），实际新增 ${after.length - before}`)
  const addedRecordRows = after.slice(before).filter((item) => item.tool === 'engram_record')
  assert.equal(addedRecordRows.length, jobs.length, '5 次调用应写 5 行 engram_record')
  assert.deepEqual(addedRecordRows.map((item) => item.typeName), jobs.map((job) => job.typeName), 'usage 行的 typeName 顺序/内容应与回执一致（未串台）')
})

// ⑦ usage.jsonl 轮转
await check('⑦ usage.jsonl 超上限轮转后 shadow 行仍可读', () => {
  const agent = newAgent('usage-rotate', { usageLogMaxBytes: 1024 })
  seedCluster(agent)
  for (let index = 0; index < 8; index += 1) agent.recall({ intent: '提交 PPT 课件 校验', tagShadow: true })

  const rotatedFile = path.join(agent.dir, 'usage.jsonl.1')
  assert.ok(fs.existsSync(rotatedFile), '写入超过 usageLogMaxBytes 后应产生 usage.jsonl.1')

  // 轮转文件里的行本身必须是合法 JSON，且保留 shadow。
  const archivedLines = fs.readFileSync(rotatedFile, 'utf8').split('\n').filter((line) => line.trim() !== '')
  assert.ok(archivedLines.length > 0, '轮转文件不应为空')
  const archivedRows = archivedLines.map((line) => JSON.parse(line))
  const archivedShadow = archivedRows.filter((row) => row.shadow !== undefined)
  assert.ok(archivedShadow.length >= 1, '轮转文件 .1 里应保留可解析的 shadow 行')

  const rows = readUsage(agent.dir, 500)
  const shadowRows = rows.filter((row) => row.tool === 'engram_recall' && row.shadow !== undefined)
  assert.ok(shadowRows.length >= 1, 'readUsage 跨轮转文件仍应读到 shadow 行')
  for (const row of shadowRows) {
    assert.ok(Number.isInteger(row.shadow.overlapAt5) && row.shadow.overlapAt5 >= 0 && row.shadow.overlapAt5 <= 5, `shadow.overlapAt5 非法：${row.shadow.overlapAt5}`)
    assert.ok(Array.isArray(row.shadow.tagTop), 'shadow.tagTop 应是数组')
    assert.ok(row.shadow.tagTop.every((id) => typeof id === 'string' && id !== ''), `shadow.tagTop 只能是非空字符串：${JSON.stringify(row.shadow.tagTop)}`)
    assert.ok(Array.isArray(row.shadow.typeTop) && row.shadow.typeTop.every((id) => typeof id === 'string' && id !== ''), 'shadow.typeTop 只能是非空字符串')
    assert.ok(!('tagShadow' in row), '落盘字段名仍是 shadow')
  }
  console.log(`       ⑦ 实测：.1 行 ${archivedLines.length}（含 shadow ${archivedShadow.length}）、readUsage 合计 ${rows.length} 行（shadow ${shadowRows.length}）、当前文件 ${fs.statSync(path.join(agent.dir, 'usage.jsonl')).size} 字节`)
})

// ⑧ 提示段主分类引导 + 预算
await check('⑧ 瘦身档提示段含主分类引导且 ≤160 字符', () => {
  const agent = newAgent('hint')
  seedCluster(agent)
  const hint = renderHint({ dataDir: agent.dir, hintMode: 'slim', hintSkills: false }, 1400)
  assert.ok(hint.includes('主分类'), `瘦身档提示段应引导主分类：${hint}`)
  assert.ok(hint.includes('分不出才留空'), `提示段应说明「分不出才留空」：${hint}`)
  assert.ok(hint.includes('engram_record'), '提示段仍需提到 engram_record')
  assert.ok(hint.length <= 160, `瘦身档仍须 ≤160 字符，实际 ${hint.length}：${hint}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
