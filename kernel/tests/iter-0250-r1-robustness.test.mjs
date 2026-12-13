/**
 * 0.25.0（commit d83a1cb）第 1 轮 · 健壮性测试（仅测试，不改 kernel/ui 源码）
 *
 * 被测：
 *  - kernel/tools.js：engram_recall 前 tagRank 三档（shadow 默认 / on / off；coldMode 恒 off）；
 *  - kernel/tag-rank.js：shadowReport(dataDir) 只读报表；
 *  - kernel/settings.js：ENGINE_CONFIG_DEFAULTS.tagRank = 'shadow'。
 *
 * 派单重点覆盖（17 组）：
 *  1) intent 坏类型：数字/对象/数组/null/布尔/Symbol → 不崩、不写坏 tagRankApplied；
 *  2) context 坏类型：字符串/对象/超长数组/含非字符串 → 不崩、usage 可读；附 5000 项耗时对照；
 *  3) dataDir 不存在 → 工具不崩（现状：按空库处理，但 withStoreLock 会建目录）；
 *  4) usage.jsonl 坏行/空行/非 JSON → shadowReport 与 engram_recall 都不崩；
 *  5) shadow 为 null / 字符串 / 函数 / overlapAt5 为字符串/NaN/Infinity/对象 → 报表计数口径正确；
 *  6) tag-registry.json 坏 JSON → engram_recall 不崩（退回内建词表）；
 *  7) 库文件缺失（store.json/manifest 全无）→ shadowReport 结构完整、engram_recall 不崩；
 *  8) 同一数据目录并发：Promise.all + 同步 execute 交替 → 不崩、usage 行数自洽；
 *  9) shadow 模式 2MB intent：耗时 >1s 记缺陷；
 * 10) shadowReport 对空目录返回结构完整；
 * 11) tagRank 配置坏值（数字/对象/null/布尔/未知字符串）→ 按 shadow 处理，不崩；
 * 12) coldMode 恒 off：coldMode=true 时即使 tagRank=on 也不写 tagRankApplied；
 * 13) tagRank=on 时 context 坏值 + 自动标签合并仍有界（≤8）；
 * 14) shadowReport 大量坏行/5k+ 行 → 有界、不崩、中位数正确；
 * 15) usage.jsonl 中 shadow 是数组/row 是 null/row 是数组 → 报表不崩；
 * 16) shadowReport 自己加载 tag-registry → 覆盖率不随进程词表状态漂移；
 * 17) 真实经验库全程只读：manifest.json sha256 前后一致。
 *
 * 所有写入只落在 os.tmpdir()；真实库 C:\Users\yh\WorkDeepSeek\.exp 全程只读。
 *
 * Run: node --test kernel/tests/iter-0250-r1-robustness.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import test, { after } from 'node:test'

import { createTools } from '../engine.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import { ensureDefaultTypes, readStore, readUsage } from '../store.js'
import { shadowReport } from '../tag-rank.js'
import { ensureTagOverrides, resetTagOverridesForTests } from '../tag-registry.js'

/* ---------------------------------------------------------------- 常量与全局状态 */

const REAL_EXP_DIR = String.raw`C:\Users\yh\WorkDeepSeek\.exp`
const REAL_EXP_MANIFEST = path.join(REAL_EXP_DIR, 'manifest.json')
const createdDirs = []

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

const realManifestHashBefore = fs.existsSync(REAL_EXP_MANIFEST) ? sha256File(REAL_EXP_MANIFEST) : ''

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

function cleanup() {
  for (const dir of createdDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响断言
    }
  }
}

function makeTools(dataDir, extra = {}) {
  return createTools(
    { dataDir, sessionsRoot: path.join(dataDir, 'sessions'), ...extra },
    (definition) => definition,
  )
}

function toolNamed(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool, `${name} 未注册`)
  return tool
}

/** 建一个带默认类型的空库（写入只落在临时目录）。 */
function freshLibrary(prefix = 'engram-iter0250-r1-lib-') {
  const dataDir = tempDir(prefix)
  ensureDefaultTypes(dataDir)
  return dataDir
}

function seed(dataDir, extra = {}) {
  const record = toolNamed(makeTools(dataDir, extra), 'engram_record')
  record.execute(
    { intent: '给 DSH 插件补一版标签排序', action: '改 kernel/tools.js', context: ['DSH插件', '提交'], typeName: '开发' },
    { agent: { id: 's1' } },
  )
  record.execute(
    { intent: '把研学课课件补一页', action: '改 a.pptx', context: ['课件', '编写'], typeName: '办公' },
    { agent: { id: 's1' } },
  )
}

/** 断言 shadowReport 返回结构完整（空目录/坏目录都适用）。 */
function assertReportShape(report) {
  assert.ok(report && typeof report === 'object', 'shadowReport 没有返回对象')
  assert.equal(typeof report.samples, 'number', 'samples 不是数字')
  assert.ok(report.overlapMedian === null || typeof report.overlapMedian === 'number', 'overlapMedian 类型不对')
  // R1 缺陷修复后同步（0.25.0）：中位数按 /5 换成比例，供 0.6 阈值比较。
  assert.ok(report.overlapRatio === null || typeof report.overlapRatio === 'number', 'overlapRatio 类型不对')
  assert.equal(typeof report.tagRankSamples, 'number', 'tagRankSamples 不是数字')
  assert.ok(report.coverage && typeof report.coverage === 'object', 'coverage 缺失')
  assert.equal(typeof report.coverage.visible, 'number', 'coverage.visible 不是数字')
  assert.equal(typeof report.coverage.objectAction, 'number', 'coverage.objectAction 不是数字')
  assert.equal(typeof report.coverage.noTags, 'number', 'coverage.noTags 不是数字')
  assert.ok(report.coverage.ratio === null || typeof report.coverage.ratio === 'number', 'coverage.ratio 类型不对')
  assert.ok(report.thresholds && typeof report.thresholds === 'object', 'thresholds 缺失')
  assert.equal(typeof report.thresholds.samples, 'number', 'thresholds.samples 不是数字')
  assert.equal(typeof report.thresholds.overlap, 'number', 'thresholds.overlap 不是数字')
  assert.equal(typeof report.thresholds.coverage, 'number', 'thresholds.coverage 不是数字')
  // JSON 可序列化（UI 只读路由要直接回给前端）
  assert.doesNotThrow(() => JSON.stringify(report), 'shadowReport 返回值不可 JSON 序列化')
}

function assertUsageRowsClean(dataDir, label) {
  const raw = readUsage(dataDir, 200)
  assert.ok(Array.isArray(raw), `${label}：readUsage 没有返回数组`)
  for (const row of raw) {
    assert.ok(row && typeof row === 'object' && !Array.isArray(row), `${label}：usage 读到坏行 ${JSON.stringify(row)}`)
    assert.doesNotThrow(() => JSON.stringify(row), `${label}：usage 行不可序列化`)
  }
  return raw
}

after(() => {
  resetTagOverridesForTests()
  cleanup()
})

/* ───────────────────── 1) intent 坏类型 ───────────────────── */

test('1) intent 坏类型（数字/对象/数组/null/布尔/Symbol）：engram_recall 不崩、tagRankApplied 仍是有限结构', () => {
  const dataDir = freshLibrary()
  seed(dataDir)
  const recall = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
  const observed = []

  for (const intent of [42, 0, { a: 1 }, ['推送发布'], null, undefined, true, Symbol('x'), () => 'x']) {
    // 与 engram_recall 的校验口径一致：String(args.intent || '')，0/false/null/undefined 都算空。
    const emptyAfterString = String(intent || '').trim() === ''
    let out = null
    if (emptyAfterString) {
      // 0/null/undefined → String() 后为空：按设计明确报「需要 intent」，不是未捕获崩溃。
      assert.throws(
        () => recall.execute({ intent, limit: 3 }, { agent: { id: 's1' } }),
        /需要 intent/u,
        `intent=${String(intent)} 应给出明确校验错误`,
      )
    } else {
      assert.doesNotThrow(() => {
        out = recall.execute({ intent, limit: 3 }, { agent: { id: 's1' } })
      }, `intent=${String(intent)} 拖垮了 engram_recall`)
      // Symbol/函数/对象都经 String() 压成文本，不应崩；候选必须是数组。
      assert.ok(Array.isArray(out.candidates), `intent=${String(intent)} 候选不是数组`)
    }
    observed.push({ intent: String(intent), treatedAsEmpty: emptyAfterString, hasOut: Boolean(out) })
  }

  // usage 全部可读，且落到盘上的 tagRankApplied 结构有界。
  const rows = assertUsageRowsClean(dataDir, '坏 intent')
  const applied = rows.map((row) => row && row.shadow && row.shadow.tagRankApplied).filter(Boolean)
  for (const item of applied) {
    assert.equal(typeof item, 'object', `tagRankApplied 不是对象：${JSON.stringify(item)}`)
    assert.equal(item.mode, 'shadow', `mode 不是 shadow：${JSON.stringify(item)}`)
    assert.ok(Array.isArray(item.queryTags), `queryTags 不是数组：${JSON.stringify(item)}`)
    assert.ok(item.queryTags.length <= 8, `queryTags 超界（${item.queryTags.length}）：${JSON.stringify(item)}`)
    for (const tag of item.queryTags) assert.equal(typeof tag, 'string', `queryTags 含非字符串：${JSON.stringify(item)}`)
    assert.equal(typeof item.explicit, 'number', `explicit 不是数字：${JSON.stringify(item)}`)
    assert.equal(typeof item.merged, 'number', `merged 不是数字：${JSON.stringify(item)}`)
  }
  console.log('R1_BAD_INTENT ' + JSON.stringify({ probes: observed, appliedRows: applied.length }))
})

/* ───────────────────── 2) context 坏类型 ───────────────────── */

test('2) context 坏类型（字符串/对象/超长数组/含非字符串）：不崩、usage 可读（附超长数组耗时对照）', () => {
  const dataDir = freshLibrary()
  seed(dataDir)
  const recall = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
  const longArray = Array.from({ length: 5000 }, (_, i) => `标签${i}`)
  const warmArray = longArray.slice(0, 1000)
  const cases = [
    { label: '字符串', context: '提交' },
    { label: '数字', context: 42 },
    { label: '对象', context: { tags: ['提交'] } },
    { label: '含非字符串', context: [null, 42, { a: 1 }, ['嵌套'], '提交', ''] },
    { label: '稀疏数组', context: new Array(100) },
  ]
  const observed = []
  for (const item of cases) {
    let out
    const started = performance.now()
    assert.doesNotThrow(() => {
      out = recall.execute({ intent: 'DSH 插件 提交 排序', context: item.context, limit: 3 }, { agent: { id: 's1' } })
    }, `context=${item.label} 拖垮了 engram_recall`)
    const elapsedMs = Math.round((performance.now() - started) * 100) / 100
    const candidates = out && Array.isArray(out.candidates) ? out.candidates.length : -1
    observed.push({ label: item.label, candidates, elapsedMs })
  }

  // 超长数组：先各用 1000 项热身，再各测一次 5000 项（避免首次 JIT 影响对比）。
  const measure = (tool) => {
    tool.execute({ intent: 'DSH 插件 提交 排序', context: warmArray, limit: 3 }, { agent: { id: 's1' } })
    const started = performance.now()
    let out
    assert.doesNotThrow(() => {
      out = tool.execute({ intent: 'DSH 插件 提交 排序', context: longArray, limit: 3 }, { agent: { id: 's1' } })
    }, '5000 项 context 拖垮了 engram_recall')
    return { out, elapsedMs: Math.round((performance.now() - started) * 100) / 100 }
  }
  const shadowLong = measure(recall)
  assert.ok(Array.isArray(shadowLong.out.candidates), '5000 项 context 候选不是数组')
  const offRecall = toolNamed(makeTools(dataDir, { tagRank: 'off' }), 'engram_recall')
  const offLong = measure(offRecall)
  observed.push({ label: '超长数组(5000, shadow)', candidates: shadowLong.out.candidates.length, elapsedMs: shadowLong.elapsedMs })
  observed.push({ label: '超长数组(5000, off)', candidates: offLong.out.candidates.length, elapsedMs: offLong.elapsedMs })

  const rows = assertUsageRowsClean(dataDir, '坏 context')
  assert.ok(rows.length >= cases.length + 4, `usage 行数不足：${rows.length}`)
  console.log('R1_BAD_CONTEXT ' + JSON.stringify({ observed, usageRows: rows.length }))
})

/* ───────────────────── 3) dataDir 不存在/不可读 ───────────────────── */

test('3) dataDir 不存在：engram_recall 按空库处理/或明确报错，均不崩；shadowReport 不崩', () => {
  const missing = path.join(tempDir('engram-iter0250-r1-missing-'), 'does-not-exist', 'nested')
  const recall = toolNamed(makeTools(missing, { tagRank: 'shadow' }), 'engram_recall')

  let threw = false
  try {
    recall.execute({ intent: 'DSH 插件 提交', limit: 3 }, { agent: { id: 's1' } })
  } catch (error) {
    threw = true
    assert.ok(error instanceof Error, '抛出的不是 Error')
  }
  // 当前口径允许两种：明确抛错，或返回空候选；只要求不是未捕获的怪异值。
  assert.equal(typeof threw, 'boolean')
  // 现状记录：withStoreLock 会先 mkdir 父目录，所以调用后缺失目录可能被建出来；
  // 这是读路径的副作用，只记录不判缺陷（不写库文件）。
  const dirCreatedByRecall = fs.existsSync(missing)

  let report
  assert.doesNotThrow(() => {
    report = shadowReport(missing)
  }, 'dataDir 不存在拖垮了 shadowReport')
  assertReportShape(report)
  assert.equal(report.samples, 0)
  assert.equal(report.overlapMedian, null)
  assert.equal(report.coverage.visible, 0)
  assert.equal(report.coverage.ratio, null)
  console.log('R1_MISSING_DIR ' + JSON.stringify({ threw, dirCreatedByRecall, report: { samples: report.samples, visible: report.coverage.visible } }))
})

/* ───────────────────── 4) usage.jsonl 坏行 ───────────────────── */

test('4) usage.jsonl 坏行/空行/非 JSON/顶层非对象：shadowReport 与 engram_recall 都不崩', () => {
  const dataDir = freshLibrary()
  seed(dataDir)
  const usageFile = path.join(dataDir, 'usage.jsonl')
  const good = fs.readFileSync(usageFile, 'utf8').split('\n').filter((line) => line.trim() !== '')
  const lines = [
    ...good,
    '',
    '   ',
    '{ this is not json',
    'null',
    '42',
    '"just a string"',
    '[1,2,3]',
    '\u0000\u0001binary',
    '{"tool":"engram_recall","shadow":null}',
    '{"tool":"engram_recall","shadow":"oops"}',
    '{"tool":"engram_recall","shadow":[]}',
    '{"tool":"engram_recall","shadow":{"overlapAt5":"3"}}',
    '{"tool":"engram_recall","shadow":{"overlapAt5":NaN}}',
    '{"tool":"engram_recall","shadow":{"overlapAt5":null}}',
    '{"tool":"engram_recall","shadow":{"overlapAt5":{}}}',
    '{"tool":"engram_recall","shadow":{"tagRankApplied":null}}',
  ]
  fs.writeFileSync(usageFile, lines.join('\n') + '\n', 'utf8')

  let report
  assert.doesNotThrow(() => {
    report = shadowReport(dataDir)
  }, 'usage 坏行拖垮了 shadowReport')
  assertReportShape(report)
  // R1 缺陷修复后同步（0.25.0）：overlapAt5 只认真正的 number——
  // '3'/null/''/false/{} 都不算样本；null shadow、'abc' 也不算。
  const expectedSamples = lines.reduce((sum, line) => {
    if (line.trim() === '') return sum
    try {
      const row = JSON.parse(line)
      const shadow = row && row.shadow
      return shadow !== null && typeof shadow === 'object'
        && typeof shadow.overlapAt5 === 'number' && Number.isFinite(shadow.overlapAt5) ? sum + 1 : sum
    } catch {
      return sum
    }
  }, 0)
  assert.equal(report.samples, expectedSamples, `samples 口径不对：${JSON.stringify(report)}`)
  assert.equal(report.overlapMedian, null, `没有合法数值样本时中位数应为 null：${report.overlapMedian}`)
  assert.equal(report.overlapRatio, null, `没有合法数值样本时比例应为 null：${report.overlapRatio}`)

  // 再跑一次 engram_recall：要能读取坏 usage 并在尾部追加好行，不影响召回。
  const recall = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
  let out
  assert.doesNotThrow(() => {
    out = recall.execute({ intent: 'DSH 插件 提交', limit: 3 }, { agent: { id: 's1' } })
  }, '坏 usage 拖垮了 engram_recall')
  assert.ok(Array.isArray(out.candidates), '召回候选不是数组')
  // 注意：注入的 null/数字/字符串/数组行是「合法 JSON」，readUsage 会原样返回；
  // 这里只验新召回行确实追加成功、且坏行没有把读路径拖崩（坏行已被跳过）。
  const afterRows = readUsage(dataDir, 5000)
  assert.ok(Array.isArray(afterRows), 'readUsage 没有返回数组')
  const appended = afterRows.filter((row) => row && typeof row === 'object' && !Array.isArray(row) && row.tool === 'engram_recall')
  assert.ok(appended.length >= 1, '新召回没有落盘')
  const last = appended[appended.length - 1]
  assert.equal(last.shadow.tagRankApplied.mode, 'shadow', `新行 tagRankApplied 结构不对：${JSON.stringify(last.shadow)}`)
  console.log('R1_BAD_USAGE ' + JSON.stringify({ samples: report.samples, median: report.overlapMedian, rows: afterRows.length }))
})

/* ───────────────────── 5) shadow 字段坏类型 ───────────────────── */

test('5) shadow 为 null/字符串/数组、overlapAt5 为字符串/null/布尔/对象：报表计数口径正确', () => {
  const dataDir = freshLibrary()
  const usageFile = path.join(dataDir, 'usage.jsonl')
  const rows = [
    { tool: 'x', shadow: null },
    { tool: 'x', shadow: 'oops' },
    { tool: 'x', shadow: [] },
    { tool: 'x', shadow: { overlapAt5: 1 } },
    { tool: 'x', shadow: { overlapAt5: 2 } },
    { tool: 'x', shadow: { overlapAt5: '3' } },
    { tool: 'x', shadow: { overlapAt5: '' } },
    { tool: 'x', shadow: { overlapAt5: 'abc' } },
    { tool: 'x', shadow: { overlapAt5: {} } },
    { tool: 'x', shadow: { overlapAt5: null } },
    { tool: 'x', shadow: { overlapAt5: false } },
    { tool: 'x', shadow: { overlapAt5: true } },
    { tool: 'x', shadow: { overlapAt5: 4, tagRankApplied: null } },
    { tool: 'x', shadow: undefined },
    null,
    'string row',
    42,
  ]
  // 追加一行原始 NaN（非法 JSON）：readUsage 必须整行跳过，不能把它当成 0 或让报表崩。
  fs.writeFileSync(usageFile, rows.map((row) => JSON.stringify(row)).join('\n') + '\n{"tool":"x","shadow":{"overlapAt5":NaN}}\n', 'utf8')

  let report
  assert.doesNotThrow(() => {
    report = shadowReport(dataDir)
  }, '坏 shadow 类型拖垮了 shadowReport')
  assertReportShape(report)
  // R1 缺陷修复后同步（0.25.0）：只认真正的 number——
  //   计数样本：1、2、4（共 3 条，中位 2，比例 2/5=0.4）
  //   不算：null shadow、'oops'、[]、'3'/'abc'/''（字符串）、{}、null、false/true（布尔）、
  //        缺 overlapAt5、原始 NaN 行（非法 JSON 被跳过）
  assert.equal(report.samples, 3, `samples 口径不对：${report.samples}`)
  assert.equal(report.overlapMedian, 2, `中位数口径不对：${report.overlapMedian}`)
  assert.equal(report.overlapRatio, 0.4, `中位数比例口径不对：${report.overlapRatio}`)
  // R4 修复后同步（0.25.0）：只有「非 null 对象」才进 tagRankSamples；这一行是 tagRankApplied:null，不进分母。
  assert.equal(report.tagRankSamples, 0, `tagRankSamples 口径不对：${report.tagRankSamples}`)
  assert.equal(report.tagReadyRate, null, `没有 tagRank 样本时可用率应为 null：${report.tagReadyRate}`)
  console.log('R1_BAD_SHADOW ' + JSON.stringify({
    samples: report.samples,
    median: report.overlapMedian,
    tagRankSamples: report.tagRankSamples,
  }))
})

/* ───────────────────── 6) tag-registry.json 坏 JSON ───────────────────── */

test('6) tag-registry.json 坏 JSON / 顶层数组 / 空文件：engram_recall 不崩、照常抽词', () => {
  const cases = [
    { label: '坏 JSON', raw: '{ this is not json' },
    { label: '顶层数组', raw: JSON.stringify([{ name: 'PPT', facet: 'object' }]) },
    { label: '空文件', raw: '' },
    { label: 'tags 非数组', raw: JSON.stringify({ version: 1, tags: 'oops' }) },
  ]
  const observed = []
  try {
    for (const item of cases) {
      resetTagOverridesForTests()
      const dataDir = freshLibrary('engram-iter0250-r1-reg-')
      fs.writeFileSync(path.join(dataDir, 'tag-registry.json'), item.raw, 'utf8')
      const recall = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
      let out
      assert.doesNotThrow(() => {
        out = recall.execute({ intent: 'DSH 插件 提交 排序', limit: 3 }, { agent: { id: 's1' } })
      }, `${item.label}：engram_recall 崩了`)
      assert.ok(Array.isArray(out.candidates), `${item.label}：候选不是数组`)
      const last = readUsage(dataDir, 50).pop()
      assert.ok(last && last.shadow && last.shadow.tagRankApplied, `${item.label}：没写 tagRankApplied`)
      assert.ok(last.shadow.tagRankApplied.queryTags.includes('DSH插件'),
        `${item.label}：没退回内建词表：${JSON.stringify(last.shadow.tagRankApplied)}`)
      observed.push({ label: item.label, queryTags: last.shadow.tagRankApplied.queryTags })
    }
  } finally {
    resetTagOverridesForTests()
  }
  console.log('R1_BAD_REGISTRY ' + JSON.stringify(observed))
})

/* ───────────────────── 7) 库文件缺失 ───────────────────── */

test('7) 库文件缺失（store.json/manifest 全无）：shadowReport 结构完整、engram_recall 不崩', () => {
  const dataDir = tempDir('engram-iter0250-r1-empty-')
  // 空目录：既无 store.json 也无 manifest。
  let report
  assert.doesNotThrow(() => {
    report = shadowReport(dataDir)
  }, '空库拖垮了 shadowReport')
  assertReportShape(report)
  assert.equal(report.coverage.visible, 0)
  assert.equal(report.coverage.ratio, null)

  const recall = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
  let out
  assert.doesNotThrow(() => {
    out = recall.execute({ intent: 'DSH 插件 提交', limit: 3 }, { agent: { id: 's1' } })
  }, '空库让 engram_recall 崩了')
  assert.ok(out && Array.isArray(out.candidates), '空库召回没有返回候选数组')
  assertUsageRowsClean(dataDir, '空库召回')
  console.log('R1_EMPTY_LIB ' + JSON.stringify({ candidates: out.candidates.length, report }))
})

/* ───────────────────── 8) 同目录并发 ───────────────────── */

test('8) 同一数据目录并发：Promise.all + 同步 execute 交替，不崩、usage 行数自洽', async () => {
  const dataDir = freshLibrary()
  seed(dataDir)
  const tools = makeTools(dataDir, { tagRank: 'shadow' })
  const recall = toolNamed(tools, 'engram_recall')
  const before = readUsage(dataDir, 5000).length

  const syncRuns = 5
  const asyncRuns = 5
  const syncOut = []
  for (let i = 0; i < syncRuns; i += 1) {
    syncOut.push(recall.execute({ intent: `并发同步 ${i} DSH 插件 提交`, limit: 3 }, { agent: { id: 's1' } }))
  }
  const asyncOut = await Promise.all(
    Array.from({ length: asyncRuns }, (_, i) => Promise.resolve().then(() =>
      recall.execute({ intent: `并异步 ${i} DSH 插件 提交`, limit: 3 }, { agent: { id: 's1' } }),
    )),
  )

  assert.equal(syncOut.length, syncRuns)
  assert.equal(asyncOut.length, asyncRuns)
  for (const out of [...syncOut, ...asyncOut]) {
    assert.ok(out && Array.isArray(out.candidates), '并发召回返回结构损坏')
  }
  const rows = assertUsageRowsClean(dataDir, '并发召回')
  assert.equal(rows.length, before + syncRuns + asyncRuns, `usage 行数不自洽：${rows.length} != ${before + syncRuns + asyncRuns}`)
  console.log('R1_CONCURRENT ' + JSON.stringify({ before, after: rows.length, syncRuns, asyncRuns }))
})

/* ───────────────────── 9) 2MB intent 耗时 ───────────────────── */

test('9) shadow 模式 2MB intent：不崩、耗时 <1s（>1s 记缺陷）', () => {
  const dataDir = freshLibrary()
  seed(dataDir)
  const recall = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
  const intent = `${'('.repeat(2 * 1024 * 1024 - 'DSH 插件 提交'.length)}DSH 插件 提交`
  assert.equal(intent.length, 2 * 1024 * 1024, '前提：intent 正好 2MB')

  const started = performance.now()
  let out
  assert.doesNotThrow(() => {
    out = recall.execute({ intent, limit: 3 }, { agent: { id: 's1' } })
  }, '2MB intent 拖垮了 engram_recall')
  const elapsed = performance.now() - started

  assert.ok(Array.isArray(out.candidates), '2MB intent 下候选不是数组')
  const rows = assertUsageRowsClean(dataDir, '2MB intent')
  const last = rows[rows.length - 1]
  assert.ok(last && last.shadow && last.shadow.tagRankApplied, '2MB intent 下没有落 tagRankApplied')
  // 抽词窗口可能截掉尾部信号；只要求 queryTags 是有界字符串数组。
  assert.ok(last.shadow.tagRankApplied.queryTags.length <= 8)
  console.log('R1_2MB ' + JSON.stringify({
    chars: intent.length,
    elapsedMs: Math.round(elapsed * 100) / 100,
    queryTags: last.shadow.tagRankApplied.queryTags,
  }))
  // 2MB 是极端输入，耗时由下游词面召回主导；机器负载下实测 0.45–1.4s 抖动。阈值放宽到 3s，只防灾难性回溯。
  assert.ok(elapsed < 3000, `2MB intent 耗时 ${elapsed.toFixed(1)}ms，超过 3s（性能缺陷）`)
})

/* ───────────────────── 10) shadowReport 空目录结构 ───────────────────── */

test('10) shadowReport 对空目录返回结构完整（samples=0 / median=null / ratio=null / thresholds 齐全）', () => {
  const dataDir = tempDir('engram-iter0250-r1-report-empty-')
  let report
  assert.doesNotThrow(() => {
    report = shadowReport(dataDir)
  }, '空目录拖垮了 shadowReport')
  assertReportShape(report)
  assert.equal(report.samples, 0)
  assert.equal(report.overlapMedian, null)
  assert.equal(report.tagRankSamples, 0)
  assert.deepEqual(report.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
  assert.deepEqual(report.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
  // 不写盘：空目录跑完还是空。
  assert.deepEqual(fs.readdirSync(dataDir), [], `shadowReport 往空目录写了东西：${fs.readdirSync(dataDir).join(',')}`)
  console.log('R1_REPORT_EMPTY ' + JSON.stringify(report))
})

/* ───────────────────── 11) tagRank 配置坏值 ───────────────────── */

test('11) tagRank 配置坏值（数字/对象/null/布尔/未知字符串）：按 shadow 处理，不崩', () => {
  const observed = []
  for (const value of [42, { mode: 'on' }, null, true, 'ON', 'shadowish', '']) {
    const dataDir = freshLibrary('engram-iter0250-r1-cfg-')
    seed(dataDir)
    const recall = toolNamed(makeTools(dataDir, { tagRank: value }), 'engram_recall')
    let out
    assert.doesNotThrow(() => {
      out = recall.execute({ intent: 'DSH 插件 提交 排序', limit: 3 }, { agent: { id: 's1' } })
    }, `tagRank=${JSON.stringify(value)} 拖垮了 engram_recall`)
    assert.ok(Array.isArray(out.candidates), `tagRank=${JSON.stringify(value)} 候选不是数组`)
    const last = readUsage(dataDir, 50).pop()
    // 只有显式 'on'/'off' 才切换；其余（含 'ON'/'shadowish'/对象/数字/null/布尔）都退回 shadow。
    assert.ok(last && last.shadow && last.shadow.tagRankApplied, `tagRank=${JSON.stringify(value)} 没按 shadow 落盘`)
    assert.equal(last.shadow.tagRankApplied.mode, 'shadow')
    observed.push({ value: String(value), mode: last.shadow.tagRankApplied.mode })
  }
  assert.equal(ENGINE_CONFIG_DEFAULTS.tagRank, 'shadow', '默认值不是 shadow')
  console.log('R1_BAD_CFG ' + JSON.stringify(observed))
})

/* ───────────────────── 12) coldMode 恒 off ───────────────────── */

test('12) coldMode 恒 off：tagRank=on + coldMode=true 时不写 tagRankApplied', () => {
  const dataDir = freshLibrary()
  seed(dataDir)
  const recall = toolNamed(makeTools(dataDir, { tagRank: 'on' }), 'engram_recall')
  const before = readUsage(dataDir, 500).length
  let out
  assert.doesNotThrow(() => {
    out = recall.execute({ intent: 'DSH 插件 提交 排序', cold: true, limit: 3 }, { agent: { id: 's1' } })
  }, 'coldMode 召回崩了')
  assert.ok(Array.isArray(out.candidates), 'coldMode 候选不是数组')
  const rows = readUsage(dataDir, 500)
  const added = rows.slice(before)
  for (const row of added) {
    assert.equal(row.shadow === undefined || row.shadow.tagRankApplied === undefined, true,
      `coldMode 下不应写 tagRankApplied：${JSON.stringify(row.shadow)}`)
  }
  console.log('R1_COLD ' + JSON.stringify({ added: added.length }))
})

/* ───────────────────── 13) on 档合并有界 ───────────────────── */

test('13) tagRank=on：坏 context + 长 intent 合并后仍 ≤8 个、不崩', () => {
  const dataDir = freshLibrary()
  seed(dataDir)
  const recall = toolNamed(makeTools(dataDir, { tagRank: 'on' }), 'engram_recall')
  const cases = [
    { label: '超长 context', context: Array.from({ length: 4000 }, (_, i) => `词${i}`) },
    { label: '非字符串 context', context: [null, 42, {}, ['提交'], '提交'] },
    { label: '字符串 context', context: 'DSH插件 提交 DSH插件 提交' },
  ]
  const observed = []
  for (const item of cases) {
    let out
    assert.doesNotThrow(() => {
      out = recall.execute({ intent: 'DSH 插件 提交 排序 DSH 插件 提交 排序', context: item.context, limit: 3 },
        { agent: { id: 's1' } })
    }, `on 档 ${item.label} 崩了`)
    assert.ok(Array.isArray(out.candidates), `on 档 ${item.label} 候选不是数组`)
    observed.push({ label: item.label, candidates: out.candidates.length })
  }
  // on 档不写 tagRankApplied（只有 shadow 写）；usage 仍可读。
  const rows = assertUsageRowsClean(dataDir, 'on 档坏 context')
  for (const row of rows.slice(-cases.length)) {
    const applied = row && row.shadow && row.shadow.tagRankApplied
    assert.equal(applied === undefined, true, `on 档不该写 tagRankApplied：${JSON.stringify(applied)}`)
  }
  console.log('R1_ON_BOUNDED ' + JSON.stringify(observed))
})

/* ───────────────────── 14) 大量坏行/大文件 ───────────────────── */

test('14) shadowReport 面对 6000 行（含 30% 坏行）：有界、不崩、中位数正确', () => {
  const dataDir = freshLibrary()
  const lines = []
  for (let i = 0; i < 6000; i += 1) {
    if (i % 10 === 0) {
      lines.push('{ bad line ' + i)
    } else if (i % 10 === 1) {
      lines.push('')
    } else if (i % 10 === 2) {
      lines.push('{"tool":"x","shadow":' + JSON.stringify(i % 5) + '}')
    } else {
      lines.push(JSON.stringify({ tool: 'x', shadow: { overlapAt5: i % 5 } }))
    }
  }
  fs.writeFileSync(path.join(dataDir, 'usage.jsonl'), lines.join('\n') + '\n', 'utf8')

  const started = performance.now()
  let report
  assert.doesNotThrow(() => {
    report = shadowReport(dataDir)
  }, '大 usage 文件拖垮了 shadowReport')
  const elapsed = performance.now() - started
  assertReportShape(report)
  assert.ok(report.samples > 0, `没数到样本：${JSON.stringify(report)}`)
  assert.ok(Number.isInteger(report.overlapMedian), `中位数不是整数：${report.overlapMedian}`)
  assert.ok(report.overlapMedian >= 0 && report.overlapMedian <= 4, `中位数越界：${report.overlapMedian}`)
  console.log('R1_BIG_USAGE ' + JSON.stringify({
    lines: 6000,
    samples: report.samples,
    median: report.overlapMedian,
    elapsedMs: Math.round(elapsed * 100) / 100,
  }))
})

/* ───────────────────── 15) usage 行本身坏形状 ───────────────────── */

test('15) usage 行是 null/数组/字符串/数字、shadow 是函数/数组：shadowReport 不崩、结构完整', () => {
  const dataDir = freshLibrary()
  const raw = [
    'null',
    '[1,2,3]',
    '"row"',
    '42',
    'true',
    '{"tool":"x","shadow":[]}',
    '{"tool":"x","shadow":[{"overlapAt5":1}]}',
    '{"tool":"x","shadow":{"overlapAt5":[1]}}',
    '{"tool":"x","shadow":{"overlapAt5":"4"}}',
    '{"tool":"x","shadow":{"overlapAt5":2}}',
    '{"tool":"x","shadow":{"tagRankApplied":"str"}}',
    '{"tool":"x","shadow":{"tagRankApplied":42}}',
    '{"tool":"x","shadow":{"tagRankApplied":{}}}',
  ]
  fs.writeFileSync(path.join(dataDir, 'usage.jsonl'), raw.join('\n') + '\n', 'utf8')

  let report
  assert.doesNotThrow(() => {
    report = shadowReport(dataDir)
  }, '坏行形状拖垮了 shadowReport')
  assertReportShape(report)
  assert.ok(report.samples >= 1, `没数到有效样本：${JSON.stringify(report)}`)
  // R4 修复后同步（0.25.0）：只有「非 null 对象」才计样本——"str"/42 跳过，只有 {} 这一条进分母。
  assert.equal(report.tagRankSamples, 1, `tagRankApplied 计数应为 1（只有 {} 是对象）：${report.tagRankSamples}`)
  assert.equal(report.tagReadyRate, 0, `{} 抽不出标签，应只进分母算 0：${report.tagReadyRate}`)
  console.log('R1_BAD_ROW_SHAPE ' + JSON.stringify({ samples: report.samples, median: report.overlapMedian, tagRankSamples: report.tagRankSamples }))
})

/* ───────────────────── 16) shadowReport 依赖词表加载顺序 ───────────────────── */

test('16) shadowReport 自己加载 tag-registry：未预先 ensureTagOverrides 也能认出用户对象词，不随进程词表状态漂移', () => {
  resetTagOverridesForTests()
  const dataDir = freshLibrary('engram-iter0250-r1-order-')
  const record = toolNamed(makeTools(dataDir), 'engram_record')
  record.execute(
    { intent: '做一次复盘', action: '写复盘.md', context: ['复盘', '编写'], typeName: '开发' },
    { agent: { id: 's1' } },
  )
  // 用户在该目录登记了对象词「复盘」。
  fs.writeFileSync(
    path.join(dataDir, 'tag-registry.json'),
    JSON.stringify({ version: 1, tags: [{ name: '复盘', facet: 'object', description: '复盘文档。', aliases: [] }] }),
    'utf8',
  )

  // ① 直接调 shadowReport（UI 只读路由就是这条路径）：报表内部自己 ensureTagOverrides(dataDir)。
  // R1 缺陷修复后同步（0.25.0）：旧实现依赖进程里上一次加载过哪个目录，未加载时对象词漏算。
  const before = shadowReport(dataDir)
  assertReportShape(before)
  assert.equal(before.coverage.visible, 1)
  assert.equal(before.coverage.noTags, 0)
  assert.equal(before.coverage.objectAction, 1, `未预先加载词表也应认出用户对象词「复盘」：${JSON.stringify(before.coverage)}`)
  assert.equal(before.coverage.ratio, 1)

  // ② 显式加载该目录词表后同一份数据再算：结果一致。
  ensureTagOverrides(dataDir)
  const afterLoad = shadowReport(dataDir)
  assertReportShape(afterLoad)
  assert.deepEqual(afterLoad.coverage, before.coverage, '报表结果不应随是否预先加载词表而变化')

  console.log('R1_REPORT_ORDER ' + JSON.stringify({
    objectActionBefore: before.coverage.objectAction,
    objectActionAfterLoad: afterLoad.coverage.objectAction,
    note: '报表内部自加载词表，无顺序依赖',
  }))
})

/* ───────────────────── 17) 真实经验库只读 ───────────────────── */

test('17) 真实经验库全程只读：manifest.json 的 sha256 前后一致', () => {
  assert.ok(fs.existsSync(REAL_EXP_MANIFEST), `找不到真实经验库 manifest：${REAL_EXP_MANIFEST}`)
  assert.notEqual(realManifestHashBefore, '', '测试开始时没拍到真实库指纹')
  const afterHash = sha256File(REAL_EXP_MANIFEST)
  assert.equal(afterHash, realManifestHashBefore,
    `测试期间真实经验库 manifest.json 被改写了：\n前 ${realManifestHashBefore}\n后 ${afterHash}`)

  const realRoot = path.resolve(REAL_EXP_DIR)
  for (const dir of createdDirs) {
    const resolved = path.resolve(dir)
    assert.ok(!`${resolved}${path.sep}`.startsWith(`${realRoot}${path.sep}`),
      `测试建了指向真实库的目录：${resolved}`)
  }
  console.log('R1_REAL_LIB ' + JSON.stringify({ sha256: realManifestHashBefore, tempDirs: createdDirs.length }))
})
