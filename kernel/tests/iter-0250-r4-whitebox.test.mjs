/**
 * 0.25.0（HEAD cffb6fb）第 4 轮 · 白盒测试（只测不改；临时目录全部落在 os.tmpdir()）
 *
 * 本轮角度（前三轮白盒之外的增量面）：
 *  1. shadowReport 新指标 tagHitRate 的分支：0 样本（null）/ 全 0（0，不是 null）/ 全 >0（1）/ 混合；
 *     并锁死分母口径——只有 0–5 的真数字 overlapAt5 进分母，越界与非数字行不能稀释命中率。
 *  2. tagReadyRate 的分支：没有任何 tagRankApplied（null）/ 全空 queryTags（0，不是 null）/ 部分有；
 *     以及 tagRankApplied 存在但 queryTags 不是非空数组时只进分母、不进分子。
 *  3. 空 dataDir：返回 noDataDir 占位，三个比例字段（overlapRatio/tagHitRate/tagReadyRate）必须都是 null
 *     且字段存在（JSON 契约一致，缺字段会让下游把「不知道」当「没有」）。
 *  4. storeError：库读坏时 usage 侧指标照常算、不归零不伪造；coverage 计数归零但 ratio=null（不是 0）。
 *  5. client.js 的 ShadowP0Card：解析源码静态断言——GET /shadow-report、失败 return null 不显示、
 *     只读不写盘、只把 tagHitRate/tagReadyRate/coverage.ratio 映射成百分比且缺失显示「—」。
 *  6. /shadow-report 路由接线：live 源把真实 dataDir 传给 shadowReport；空 dataDir 返回 noDataDir；
 *     mock 源 400 unsupported、非 GET 405。
 *
 * 说明：第 10 与第 11 条原本写成「期望行为」缺陷证据（当时 HEAD 会失败）：
 *  - tagRankApplied: null 的坏 usage 行会让 shadowReport 整份抛 TypeError（旧 R1 用例 15 曾锁「不抛」，
 *    当时复跑 R1 用例 15 已确认由绿转红）；
 *  - 空 dataDir 的早期返回缺 tagHitRate/tagReadyRate，JSON 序列化后整键消失（契约要求 null）。
 *  R4 修复后同步（0.25.0）：两处缺陷已修，这两条改为直接锁最终契约——
 *  tagRankApplied 为 null 不计样本、报表不抛；noDataDir 占位也带齐全部键且三个比率为 null。
 *
 * Run: node --test kernel/tests/iter-0250-r4-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { after, beforeEach } from 'node:test'

import { shadowReport } from '../tag-rank.js'
import { resetTagOverridesForTests } from '../tag-registry.js'
import { API_PREFIX, handleRequest } from '../../ui/shell.js'
import { createLiveSource } from '../../ui/live.js'

/* ─────────────────────────────── 公共夹具 ─────────────────────────────── */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const THRESHOLDS = { samples: 20, overlap: 0.6, coverage: 0.8 }
const ZERO_COVERAGE = { visible: 0, objectAction: 0, noTags: 0, ratio: null }
const tempDirs = []

function tempDir(prefix = 'engram-iter0250-r4-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeUsage(dataDir, rows) {
  fs.mkdirSync(dataDir, { recursive: true })
  const text = rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n')
  fs.writeFileSync(path.join(dataDir, 'usage.jsonl'), `${text}\n`, 'utf8')
}

function writeLegacyStore(dataDir, rows) {
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'exp-lib.json'), JSON.stringify({
    version: 1,
    types: [{ id: 'ty_dev', name: '开发', description: '' }],
    experiences: rows,
  }), 'utf8')
}

function storeRow(id, action, context, intent = 'DSH插件 提交 排序') {
  const now = new Date().toISOString()
  return {
    id,
    intent,
    action,
    context,
    G: 0.5,
    GOutcome: 0.5,
    ts: now,
    lastSeenAt: now,
    verdict: 'decided',
    typeId: 'ty_dev',
    typeName: '开发',
  }
}

/** 影子 usage 行：只给 shadow 内容，便于把「样本」与「非样本」写清楚。 */
function usageRow(shadow) {
  return { tool: 'engram_recall', shadow }
}

function applied(queryTags) {
  return { mode: 'shadow', queryTags, explicit: 0, merged: Array.isArray(queryTags) ? queryTags.length : 0 }
}

/** 报表期望值：默认全是「没有样本」形态，用例只覆盖要变的那几项。 */
function reportExpected(overrides = {}) {
  return {
    samples: 0,
    overlapMedian: null,
    overlapRatio: null,
    tagRankSamples: 0,
    tagHitRate: null,
    tagReadyRate: null,
    coverage: { ...ZERO_COVERAGE },
    thresholds: { ...THRESHOLDS },
    ...overrides,
  }
}

function usageMetricsOf(report) {
  return {
    samples: report.samples,
    overlapMedian: report.overlapMedian,
    overlapRatio: report.overlapRatio,
    tagRankSamples: report.tagRankSamples,
    tagHitRate: report.tagHitRate,
    tagReadyRate: report.tagReadyRate,
  }
}

/* ─────────────────────────────── client.js 静态解析 ─────────────────────────────── */

function readClientSource() {
  return fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
}

/** 从源码里按大括号配对截出一个函数体（client.js 的卡片体里没有不成对的字符串大括号）。 */
function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  assert.ok(start >= 0, `client.js 里找不到 function ${name}(`)
  const brace = source.indexOf('{', start)
  let depth = 0
  let index = brace
  for (; index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) break
    }
  }
  assert.ok(depth === 0, `${name} 的大括号没有配对，静态解析失败`)
  return source.slice(start, index + 1)
}

/* ─────────────────────────────── HTTP 假件（路由用例） ─────────────────────────────── */

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value
    },
    writeHead(code, headers) {
      this.statusCode = code
      Object.assign(this.headers, headers || {})
    },
    end(body) {
      this.body = String(body === undefined ? '' : body)
    },
  }
}

async function callRoute(source, route, method = 'GET') {
  const res = fakeRes()
  await handleRequest({ url: `${API_PREFIX}${route}`, method, async *[Symbol.asyncIterator]() {} }, res, source)
  let payload = null
  try {
    payload = JSON.parse(res.body)
  } catch {
    payload = null
  }
  return { status: res.statusCode, payload }
}

beforeEach(() => resetTagOverridesForTests())

after(() => {
  resetTagOverridesForTests()
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响断言
    }
  }
})

/* ═════════ A. tagHitRate：0 样本 / 全 0 / 全 >0 / 混合 ═════════ */

test('1) tagHitRate：0 个有效 overlap 样本时是 null（不是 0），缺字段/非数字/越界行都不进样本', () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [
    usageRow({}),
    usageRow({ overlapAt5: null }),
    usageRow({ overlapAt5: '' }),
    usageRow({ overlapAt5: false }),
    usageRow({ overlapAt5: '5' }),
    usageRow({ overlapAt5: 5.1 }),
    usageRow({ overlapAt5: -0.1 }),
    { tool: 'engram_recall' },
    { tool: 'engram_recall', shadow: null },
  ])
  assert.deepEqual(shadowReport(dataDir), reportExpected(), '没有有效样本时命中率没有分母，必须是 null')
})

test('2) tagHitRate：有样本但全部为 0 → 0（不是 null），中位数/比例同样为 0', () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [0, 0, 0].map((value) => usageRow({ overlapAt5: value })))
  assert.deepEqual(shadowReport(dataDir), reportExpected({
    samples: 3,
    overlapMedian: 0,
    overlapRatio: 0,
    tagHitRate: 0,
  }), '全 0 是真实的 0%，不能退化成「没样本」')
})

test('3) tagHitRate：全部 >0 → 1；中位数与比例照旧（5/1/3 → 中位数 3、比例 0.6）', () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [5, 1, 3].map((value) => usageRow({ overlapAt5: value })))
  assert.deepEqual(shadowReport(dataDir), reportExpected({
    samples: 3,
    overlapMedian: 3,
    overlapRatio: 0.6,
    tagHitRate: 1,
  }))
})

test('4) tagHitRate：混合 0 与非 0 → 2/5=0.4；越界/非数字行不进分母（分母是有效样本数）', () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [
    usageRow({ overlapAt5: 5.1 }),
    usageRow({ overlapAt5: -0.1 }),
    usageRow({ overlapAt5: '5' }),
    usageRow({ overlapAt5: true }),
    usageRow({ overlapAt5: null }),
    usageRow({ overlapAt5: {} }),
    usageRow({ overlapAt5: [] }),
    usageRow({ overlapAt5: 0 }),
    usageRow({ overlapAt5: 5 }),
    usageRow({ overlapAt5: 0 }),
    usageRow({ overlapAt5: 2 }),
    usageRow({ overlapAt5: 0 }),
  ])
  assert.deepEqual(shadowReport(dataDir), reportExpected({
    samples: 5,
    overlapMedian: 0,
    overlapRatio: 0,
    tagHitRate: 0.4,
  }), '5 个有效样本里 2 个 >0；脏行不能把 0.4 稀释成 2/12')
})

test('5) tagHitRate：单样本边界——唯一一条 >0 是 1，唯一一条 0 是 0（区分 null 与 0）', () => {
  const hit = tempDir()
  writeUsage(hit, [usageRow({ overlapAt5: 1 })])
  assert.equal(shadowReport(hit).tagHitRate, 1)

  const miss = tempDir()
  writeUsage(miss, [usageRow({ overlapAt5: 0 })])
  const report = shadowReport(miss)
  assert.equal(report.tagHitRate, 0, '单条 0 样本是 0%，不是「没样本」')
  assert.notEqual(report.tagHitRate, null)
})

test('6) tagHitRate：比例按 4 位小数收口（1/3→0.3333、2/3→0.6667、1/5→0.2）', () => {
  const cases = [
    { overlaps: [2, 0, 0], hit: 0.3333 },
    { overlaps: [1, 1, 0], hit: 0.6667 },
    { overlaps: [0, 0, 0, 0, 1], hit: 0.2 },
  ]
  for (const item of cases) {
    const dataDir = tempDir()
    writeUsage(dataDir, item.overlaps.map((value) => usageRow({ overlapAt5: value })))
    assert.equal(shadowReport(dataDir).tagHitRate, item.hit, `overlaps=${item.overlaps.join(',')}`)
  }
})

/* ═════════ B. tagReadyRate：无 tagRankApplied / 全空 queryTags / 部分有 ═════════ */

test('7) tagReadyRate：没有任何 tagRankApplied → tagRankSamples=0、可用率 null（与命中率互不影响）', () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [1, 2].map((value) => usageRow({ overlapAt5: value })))
  assert.deepEqual(shadowReport(dataDir), reportExpected({
    samples: 2,
    overlapMedian: 1.5,
    overlapRatio: 0.3,
    tagHitRate: 1,
    tagRankSamples: 0,
    tagReadyRate: null,
  }), '老样本没有 tagRankApplied，可用率没有分母')
})

test('8) tagReadyRate：全部 tagRankApplied 但 queryTags 都是空数组 → 0（不是 null）', () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [applied([]), applied([]), applied([])].map((item) => usageRow({ tagRankApplied: item })))
  assert.deepEqual(shadowReport(dataDir), reportExpected({
    tagRankSamples: 3,
    tagReadyRate: 0,
  }), '抽不出标签是真实的 0%，不能退化成「没样本」')
})

test('9) tagReadyRate：部分有 → 2/7=0.2857；queryTags 非数组（缺失/字符串/null/对象）只进分母不进分子', () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [
    usageRow({ tagRankApplied: applied(['PPT']) }),
    usageRow({ tagRankApplied: applied(['提交', 'PPT']) }),
    usageRow({ tagRankApplied: applied([]) }),
    usageRow({ tagRankApplied: { mode: 'shadow', explicit: 0, merged: 0 } }),
    usageRow({ tagRankApplied: { mode: 'shadow', queryTags: 'PPT' } }),
    usageRow({ tagRankApplied: { mode: 'shadow', queryTags: null } }),
    usageRow({ tagRankApplied: { mode: 'shadow', queryTags: { 0: 'PPT' } } }),
  ])
  assert.deepEqual(shadowReport(dataDir), reportExpected({
    tagRankSamples: 7,
    tagReadyRate: 0.2857,
  }), '只有非空数组才算抽得出标签；2/7 收口成 0.2857')
})

test('10) 坏行防御：tagRankApplied 为 null 时 shadowReport 不能整份崩（期望：不抛，null 不计样本）', () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [
    usageRow({ tagRankApplied: null }),
    usageRow({ tagRankApplied: applied(['PPT']) }),
    usageRow({ tagRankApplied: applied([]) }),
  ])
  let report = null
  assert.doesNotThrow(() => {
    report = shadowReport(dataDir)
  }, 'tagRankApplied:null 是坏 usage 行，报表应容错而不是整份失败（R1 用例 15 曾锁「不抛、null 计 1 条样本」）')
  // R4 修复后同步（0.25.0）：只有非 null 对象才进分母，null 行跳过；剩 2 条对象样本、其中 1 条抽得出标签。
  assert.equal(report.tagRankSamples, 2, 'null 不计样本，只有两条对象型 tagRankApplied 进分母')
  assert.equal(report.tagReadyRate, 0.5, '2 条里 1 条 queryTags 非空 → 0.5')
})

/* ═════════ C. 空 dataDir：三个比例字段都必须是 null ═════════ */

test('11) 空/空白/null/undefined dataDir：noDataDir 占位，overlapRatio/tagHitRate/tagReadyRate 都是 null 且字段存在', () => {
  const cases = [['空串', ''], ['纯空白', '   '], ['null', null], ['undefined', undefined]]
  const issues = []
  for (const [label, dir] of cases) {
    const report = shadowReport(dir)
    assert.equal(report.noDataDir, true, `${label}：应返回 noDataDir 占位`)
    assert.equal(report.samples, 0, `${label}：不应读到任何样本`)
    assert.equal(report.coverage.ratio, null, `${label}：coverage.ratio 应为 null`)
    for (const key of ['overlapRatio', 'tagHitRate', 'tagReadyRate']) {
      if (!Object.prototype.hasOwnProperty.call(report, key)) issues.push(`${label}：缺字段 ${key}（契约要求 null）`)
      else if (report[key] !== null) issues.push(`${label}：${key}=${JSON.stringify(report[key])}（契约要求 null）`)
    }
  }
  assert.deepEqual(issues, [], `空 dataDir 的字段集合与正常路径不一致：${issues.join('；')}`)
})

/* ═════════ D. storeError：不伪造指标 ═════════ */

test('12) 库读坏：usage 指标与健康库逐项一致（不归零），coverage 计数归零但 ratio=null 且带 storeError', () => {
  const usage = [
    usageRow({ overlapAt5: 0, tagRankApplied: applied(['PPT']) }),
    usageRow({ overlapAt5: 2, tagRankApplied: applied([]) }),
    usageRow({ overlapAt5: 5, tagRankApplied: applied(['提交']) }),
  ]

  const broken = tempDir()
  fs.writeFileSync(path.join(broken, 'exp-lib.json'), '{ not json at all', 'utf8')
  writeUsage(broken, usage)

  const healthy = tempDir()
  writeUsage(healthy, usage)
  writeLegacyStore(healthy, [
    storeRow('h1', 'a', ['DSH插件', '提交']),
    storeRow('h2', 'b', ['DSH插件', '提交']),
  ])

  const bad = shadowReport(broken)
  const good = shadowReport(healthy)
  assert.equal(typeof bad.storeError, 'string', '坏库必须带出 storeError')
  assert.ok(bad.storeError.length > 0, 'storeError 不能是空串')
  assert.deepEqual(usageMetricsOf(bad), usageMetricsOf(good), '库坏不影响 usage 侧指标，不能清零或伪造')
  assert.deepEqual(usageMetricsOf(bad), {
    samples: 3,
    overlapMedian: 2,
    overlapRatio: 0.4,
    tagRankSamples: 3,
    tagHitRate: 0.6667,
    tagReadyRate: 0.6667,
  })
  assert.deepEqual(bad.coverage, { ...ZERO_COVERAGE }, '读不出来不能伪装成「覆盖率 0」')
  assert.equal(bad.coverage.ratio, null, 'ratio 是 null（不知道），不是 0')
  assert.equal(good.coverage.ratio, 1, '前提：健康库 2/2 对象+动作齐全 → ratio=1')
  assert.equal(good.storeError, undefined, '健康库不应带 storeError')
})

test('13) 库读坏且没有 usage：tagHitRate/tagReadyRate 都是 null，不伪造成 0', () => {
  const dataDir = tempDir()
  fs.writeFileSync(path.join(dataDir, 'exp-lib.json'), '{ broken', 'utf8')
  const report = shadowReport(dataDir)
  assert.equal(typeof report.storeError, 'string')
  assert.ok(report.storeError.length > 0)
  assert.equal(report.samples, 0)
  assert.equal(report.tagHitRate, null, '没有样本时命中率不能写 0')
  assert.equal(report.tagReadyRate, null, '没有样本时可用率不能写 0')
  assert.equal(report.coverage.ratio, null)
})

/* ═════════ E. client.js：ShadowP0Card 结构（静态断言） ═════════ */

test('14) ShadowP0Card：GET /shadow-report（无第二参数、无 body），请求失败时 return null 不显示', () => {
  const source = readClientSource()
  const body = extractFunction(source, 'ShadowP0Card')
  assert.equal((body.match(/request\('\/shadow-report'\)/g) || []).length, 1, '卡片应恰好请求一次 /shadow-report')
  assert.doesNotMatch(body, /request\('\/shadow-report'\s*,/, '请求不能带 options（带 options 就可能变成写请求）')
  assert.match(body, /if \(report\.error\) return null/, '请求失败（含非 ok 响应）必须 return null，不显示假卡片')
  assert.match(body, /const d = report\.data \|\| \{\}/, '失败后的空 data 也要能渲染，不能直接解引用')
  // 请求器默认 GET：卡片不带 options 就等于只读 GET。
  assert.match(source, /const init = \{ method: options\.method \|\| 'GET'/, 'request 不传 options 时默认 GET')
})

test('15) ShadowP0Card：只读不写盘（无 post/无 method 覆盖/无 localStorage/fetch），且挂在设置页内核参数区', () => {
  const source = readClientSource()
  const body = extractFunction(source, 'ShadowP0Card')
  assert.doesNotMatch(body, /post\(/, '卡片里不能调 post')
  assert.doesNotMatch(body, /method:/, '卡片里不能覆盖 HTTP 方法')
  assert.doesNotMatch(body, /localStorage/, '只读卡不能写本机存储')
  assert.doesNotMatch(body, /fetch\(/, '必须走封装的 request（GET），不能自造请求')
  assert.doesNotMatch(body, /writeFile|appendFile|fs\./, '浏览器侧卡片不能有落盘调用')

  assert.equal((source.match(/h\(ShadowP0Card\)/g) || []).length, 1, 'ShadowP0Card 只应挂载一处')
  const kernelSection = /section === 'kernel' \? \[([\s\S]*?)\] : null/.exec(source)
  assert.ok(kernelSection, '找不到设置页「内核参数」section 分支')
  assert.ok(kernelSection[1].includes('h(ShadowP0Card)'), '卡片必须挂在内核参数 section 里')
})

test('16) ShadowP0Card：命中率/可用率/覆盖率都走 pct()，缺失显示「—」而不是 0', () => {
  const body = extractFunction(readClientSource(), 'ShadowP0Card')
  assert.match(body, /标签命中率[\s\S]*pct\(d\.tagHitRate\)/, '标签命中率应直接读 d.tagHitRate')
  assert.match(body, /标签可用率[\s\S]*pct\(d\.tagReadyRate\)/, '标签可用率应直接读 d.tagReadyRate')
  assert.match(body, /标签覆盖率[\s\S]*pct\(coverage\.ratio\)/, '覆盖率应读 coverage.ratio')
  assert.match(body, /typeof value === 'number' \?[\s\S]*?: '—'/, 'pct() 对非数字（null/undefined）显示「—」')
  assert.doesNotMatch(body, /d\.tagHitRate \|\| 0/, '缺失的命中率不能补 0')
  assert.doesNotMatch(body, /d\.tagReadyRate \|\| 0/, '缺失的可用率不能补 0')
  assert.match(body, /只读/, '卡片文案要写明只读')
})

/* ═════════ F. /shadow-report 路由接线 ═════════ */

test('17) GET /shadow-report（live）：把源的真实 dataDir 传给报表，返回新指标', async () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [
    usageRow({ overlapAt5: 5 }),
    usageRow({ overlapAt5: 0 }),
    usageRow({ overlapAt5: 1 }),
  ])
  const { status, payload } = await callRoute(createLiveSource({ dataDir }), '/shadow-report')
  assert.equal(status, 200)
  assert.equal(payload.ok, true)
  assert.equal(payload.data.samples, 3)
  assert.equal(payload.data.tagHitRate, 0.6667)
  assert.equal(payload.data.tagReadyRate, null)
  assert.equal(payload.data.noDataDir, undefined, '有 dataDir 时不应是占位形态')
  assert.equal(payload.data.coverage.visible, 0, '前提：该目录没有经验库行')
})

test('18) GET /shadow-report（live 但 dataDir 为空）：200 + noDataDir，不按 cwd 读盘', async () => {
  const probeDir = tempDir()
  writeUsage(probeDir, [usageRow({ overlapAt5: 4 })])
  writeLegacyStore(probeDir, [storeRow('r_cwd', 'a', ['PPT', '提交'])])
  const previous = process.cwd()
  try {
    process.chdir(probeDir)
    const source = { id: 'live', mode: 'live', label: '真实数据', read: () => ({ dataDir: '' }) }
    const { status, payload } = await callRoute(source, '/shadow-report')
    assert.equal(status, 200)
    assert.equal(payload.ok, true)
    assert.equal(payload.data.noDataDir, true)
    assert.equal(payload.data.samples, 0, '空 dataDir 不应读到 cwd 的 usage')
    assert.equal(payload.data.coverage.visible, 0, '空 dataDir 不应读到 cwd 的库')
    assert.equal(payload.data.coverage.ratio, null)
  } finally {
    process.chdir(previous)
  }
})

test('19) /shadow-report 路由守卫：mock 源 400 unsupported，非 GET 405（只读入口）', async () => {
  const mock = await callRoute({ id: 'mock', mode: 'mock', read: () => ({}) }, '/shadow-report')
  assert.equal(mock.status, 400)
  assert.equal(mock.payload.error.code, 'unsupported')

  const dataDir = tempDir()
  const post = await callRoute(createLiveSource({ dataDir }), '/shadow-report', 'POST')
  assert.equal(post.status, 405)
  assert.equal(post.payload.error.code, 'method-not-allowed')
})
