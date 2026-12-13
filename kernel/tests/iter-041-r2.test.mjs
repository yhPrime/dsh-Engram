/**
 * 0.41 R2 健壮性对抗（第二轮，复验 + 新洞）
 *
 * 任务书对抗清单：
 *  1. objects.jsonl 损坏：branches 含 null/非对象、步为 null、链为 null、chains 非数组、
 *     超深嵌套 4000 层 → list（带/不带 query）、hintViews、promotionHints 都不崩、
 *     不抛裸 TypeError/RangeError；另补同坏库上的 show（新洞面）。
 *  2. query 对抗：null/number/数组/对象/空白/超长 10 万/emoji/代理对切开/纯标点
 *     → 不崩、不写盘、回执 query ≤200 码点。
 *  3. 性能：200 对象 × 10 万字符 CJK query <1s（query 签名只算一次）；200 对象正常 query <200ms。
 *  4. 并发：两子进程同时 engram_object create + list query + engram_record，objects.jsonl 不坏；
 *     另补同名 create 竞争（明确重复错误，不坏库）。
 *  5. 提示段：硬 cap 80/160/360/1400 + 含 engram_object → 不超 cap、不折行、不劈代理对；
 *     软预算矩阵；U+0085（NEL）折行洞。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（fs.mkdtempSync），绝不碰真实库
 *    C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败信息可直接当缺陷复现记录；
 *  - 标 [缺陷] 的用例断言任务书/计划书口径，失败即实现与口径不一致（不是用例写错）；
 *  - 标 [补充] 的用例是同坏库上未列入清单、但同一健壮性口径应覆盖的新洞面。
 *
 * Run: node kernel/tests/iter-041-r2.test.mjs
 * 退出码 0 = 全过。
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildTools } from '../tools.js'
import {
  clearStoreReadCache,
  ensureDefaultTypes,
  readStore,
  renderHintSlim,
  writeStore,
} from '../store.js'
import { objectsFile, promotionHints, readObjects } from '../objects.js'
import { readFamilyRegistry, resolveFamilyRef } from '../family-registry.js'
import { resetTagOverridesForTests } from '../tag-registry.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log('       复现命令：node kernel/tests/iter-041-r2.test.mjs')
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log('       复现命令：node kernel/tests/iter-041-r2.test.mjs')
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

/* ------------------------------------------------------------------ */
/* 夹具与工具                                                          */
/* ------------------------------------------------------------------ */

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_EXP = path.join(os.homedir(), 'WorkDeepSeek', '.exp')
const temps = []

/** 新建临时数据目录；顺手断言绝不落在真实库上。 */
function newDir(tag) {
  // 词表覆盖是进程级单例：每个夹具先回到内建词，避免上一个夹具的方向标签串味。
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-041-r2-${tag}-`))
  const resolved = path.resolve(dir)
  assert.ok(resolved.startsWith(path.resolve(os.tmpdir())), `夹具越界（不在 tmp）：${resolved}`)
  assert.ok(!resolved.startsWith(path.resolve(REAL_EXP)), `夹具越界（撞真实库）：${resolved}`)
  temps.push(dir)
  return dir
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return tool.execute(args)
  }
}

/** 递归快照：相对路径 → `size:sha1`。用来验「只读查询不写盘」。 */
function snapshotFiles(root) {
  const out = new Map()
  const walk = (dir, base) => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const rel = base === '' ? entry.name : `${base}/${entry.name}`
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full, rel); continue }
      try {
        const stat = fs.statSync(full)
        const hash = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex')
        out.set(rel, `${stat.size}:${hash}`)
      } catch { /* 读不到的瞬态文件不算 */ }
    }
  }
  walk(root, '')
  return out
}

function diffSnapshots(before, after) {
  const diffs = []
  for (const [rel, signature] of before) {
    if (!after.has(rel)) diffs.push(`删除 ${rel}`)
    else if (after.get(rel) !== signature) diffs.push(`改动 ${rel}`)
  }
  for (const rel of after.keys()) if (!before.has(rel)) diffs.push(`新增 ${rel}`)
  return diffs.sort()
}

/** 孤立代理项位置（不折行、不劈代理对的硬判据）。 */
function loneSurrogateOffsets(text) {
  const value = String(text)
  const offsets = []
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
      else offsets.push(index)
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      offsets.push(index)
    }
  }
  return offsets
}

/** 折行符：\r 以及 Unicode 行/段分隔、NEL —— 提示段只允许用 \n 分行。 */
const LINE_BREAK_RE = /[\r\u0085\u2028\u2029]/u

function timeOf(fn) {
  const started = process.hrtime.bigint()
  const value = fn()
  return { value, ms: Number(process.hrtime.bigint() - started) / 1e6 }
}

function medianOf(values) {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)]
}

function expectNoCrash(label, fn) {
  try {
    return fn()
  } catch (error) {
    const name = error && error.constructor ? error.constructor.name : typeof error
    const message = error && error.message ? error.message : String(error)
    assert.fail(`${label}：抛了 ${name}: ${message}（预期容忍非法结构 / 只读查询，不崩不抛裸 TypeError/RangeError）`)
  }
}

/* 10 万字符 query 的两种最坏形态（CJK 逐字 token + 2 万 bigram；emoji 全是代理对）。 */
function makeBigCjkQuery(length = 100000) {
  const unit = Array.from({ length: 20000 }, (_, index) => String.fromCharCode(0x4e00 + index)).join('')
  return unit.repeat(Math.ceil(length / unit.length)).slice(0, length)
}

function makeBigEmojiQuery(codePoints = 100000) {
  const faces = ['😀', '😁', '😂', '🤣', '😃', '😄', '😅', '🤪']
  return Array.from({ length: codePoints }, (_, index) => faces[index % faces.length]).join('')
}

/* ------------------------------------------------------------------ */
/* 对象夹具                                                            */
/* ------------------------------------------------------------------ */

const FAMILY_A = 'fm_aaaaaaaa'
const FAMILY_B = 'fm_bbbbbbbb'
const AT = '2026-11-01T00:00:00.000Z'

function chainOf(steps, note) {
  return { at: AT, ...(note === undefined ? {} : { note }), steps }
}

function stepOf(overrides = {}) {
  return { familyId: FAMILY_A, ...overrides }
}

function writeObjectStore(dir, rows, families = [
  { id: FAMILY_A, name: '跑测试', aliases: [] },
  { id: FAMILY_B, name: '改代码', aliases: [] },
]) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'families.json'), `${JSON.stringify({ families }, null, 2)}\n`, 'utf8')
  fs.writeFileSync(objectsFile(dir), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8')
}

/** 递归构造一条「主干 1 步 → 深度 depth 的嵌套分支」，直接写成 JSON 文本（不经过写路径）。 */
function deepBranchRowText(depth) {
  const head = '{"id":"ob_deep0001","object":"深分支对象","at":"2026-11-01T00:00:00.000Z","chains":[{"at":"2026-11-01T00:00:00.000Z","steps":['
  const mid = '{"familyId":"fm_bbbbbbbb","branches":[{"when":"第 N 层：节点报错","steps":['
  const tail = '{"familyId":"fm_aaaaaaaa"}' + ']}]}'.repeat(depth) + ']}]}'
  return head + mid.repeat(depth) + tail
}

/** 内存版深分支对象（给 promotionHints 直接调用，避免 JSON 文本往返）。 */
function deepBranchObject(depth) {
  let current = { familyId: FAMILY_A }
  const root = current
  for (let index = 0; index < depth; index += 1) {
    const next = { familyId: FAMILY_B }
    current.branches = [{ when: `第 ${index + 1} 层：节点报错`, steps: [next] }]
    current = next
  }
  return { chains: [{ steps: [root] }] }
}

function assertScoredShape(result, label) {
  assert.ok(Array.isArray(result.objects), `${label}：objects 不是数组：${typeof result.objects}`)
  assert.ok(Number.isInteger(result.count), `${label}：count 不是整数：${JSON.stringify(result.count)}`)
  assert.equal(result.count, result.objects.length, `${label}：count 与 objects.length 不一致`)
  assert.ok(result.count <= 5, `${label}：query 模式最多 5 个对象，实际 ${result.count}`)
  for (const item of result.objects) {
    assert.ok(item !== null && typeof item === 'object', `${label}：对象条目不是对象：${JSON.stringify(item)}`)
    assert.equal(typeof item.id, 'string', `${label}：id 应为字符串：${JSON.stringify(item)}`)
    assert.equal(typeof item.object, 'string', `${label}：object 应为字符串：${JSON.stringify(item)}`)
    assert.ok(Number.isFinite(item.score), `${label}：score 缺失/非数字：${JSON.stringify(item)}`)
    assert.ok(item.score > 0, `${label}：score 必须 > 0，实际 ${item.score}（object=${item.object}）`)
  }
  for (let index = 1; index < result.objects.length; index += 1) {
    const left = result.objects[index - 1]
    const right = result.objects[index]
    assert.ok(left.score >= right.score, `${label}：未按 score 降序：${left.object}(${left.score}) 在 ${right.object}(${right.score}) 之前`)
  }
}

/* ------------------------------------------------------------------ */
/* 1. objects.jsonl 损坏                                               */
/* ------------------------------------------------------------------ */

check('1-a 损坏结构混合库（branches 含 null/非对象、步为 null/标量、链为 null/非对象、chains 非数组）→ list 带/不带 query 都不崩', () => {
  const dir = newDir('corrupt-mixed')
  const rows = [
    {
      id: 'ob_c0000001',
      object: '非法分支对象',
      at: AT,
      chains: [chainOf([
        stepOf({
          branches: [
            null,
            42,
            'x',
            { when: null, steps: null },
            { when: '节点报错', steps: [null, { familyId: FAMILY_B, note: '分支里的合法步' }] },
          ],
        }),
      ])],
    },
    {
      id: 'ob_c0000002',
      object: '非法步对象',
      at: AT,
      chains: [chainOf([null, 7, true, 'x', {}, stepOf({ note: '合法步' })])],
    },
    {
      id: 'ob_c0000003',
      object: '链混入垃圾',
      at: AT,
      chains: [null, 3, 'x', {}, { steps: [] }],
    },
    { id: 'ob_c0000004', object: 'chains 为 null', at: AT, chains: null },
    { id: 'ob_c0000005', object: 'chains 为字符串', at: AT, chains: 'oops' },
    { id: 'ob_c0000006', object: 'chains 为对象', at: AT, chains: { steps: [] } },
    { id: 'ob_c0000007', object: '分支 steps 为字符串', at: AT, chains: [chainOf([stepOf({ branches: [{ when: '怪数据', steps: 'zz' }] })])] },
    { id: 'ob_c0000008', object: 'steps 为字符串', at: AT, chains: [{ steps: 'abc' }] },
  ]
  writeObjectStore(dir, rows)
  const call = makeTools(dir)
  const before = snapshotFiles(dir)

  for (const label of ['不带 query', 'query=对象', 'query=null']) {
    const outcome = expectNoCrash(`list ${label}`, () => call('engram_object', {
      action: 'list',
      ...(label === 'query=对象' ? { query: '对象' } : {}),
      ...(label === 'query=null' ? { query: null } : {}),
    }))
    assert.ok(outcome !== null && typeof outcome === 'object', `${label}：list 未返回对象`)
    if (label === 'query=对象') {
      assert.equal(outcome.total, rows.length, `${label}：total 应为全库 ${rows.length}，实际 ${outcome.total}`)
      assertScoredShape(outcome, label)
    } else {
      assert.equal(outcome.objects.length, rows.length, `${label}：全量列应返回 ${rows.length} 个对象，实际 ${outcome.objects.length}`)
      assert.equal(new Set(outcome.objects.map((item) => item.id)).size, rows.length, `${label}：对象 id 被改坏`)
    }
  }
  // 合法链保留（null/数字/字符串被过滤；{}/ {steps:[]} 是合法空链），但对象本身不丢。
  const plain = call('engram_object', { action: 'list' })
  const byId = new Map(plain.objects.map((item) => [item.id, item]))
  assert.equal(byId.get('ob_c0000003').chains, 2, 'chains 混入垃圾时应保留 2 条合法空链（{} 与 {steps:[]}）')
  assert.equal(byId.get('ob_c0000004').chains, 0, 'chains=null 应归一为 0 条链')
  assert.equal(byId.get('ob_c0000006').chains, 0, 'chains=对象 应归一为 0 条链')
  assert.deepEqual(diffSnapshots(before, snapshotFiles(dir)), [], '只读 list 不应改坏库文件')
})

check('1-b 分支嵌套 4000 层（损坏库）→ list 带/不带 query 不抛 RangeError、对象仍在清单', () => {
  const dir = newDir('corrupt-deep-list')
  fs.writeFileSync(objectsFile(dir), `${deepBranchRowText(4000)}\n`, 'utf8')
  const call = makeTools(dir)
  for (const [label, args] of [
    ['不带 query', { action: 'list' }],
    ['query=深分支', { action: 'list', query: '深分支' }],
    ['query=null', { action: 'list', query: null }],
  ]) {
    const result = expectNoCrash(`嵌套 4000 层 / ${label}`, () => call('engram_object', args))
    assert.ok(Array.isArray(result.objects), `${label}：objects 不是数组`)
    if (label === 'query=深分支') {
      assert.equal(result.total, 1, `${label}：total 应为 1，实际 ${result.total}`)
      assert.equal(result.count, 1, `${label}：应命中 1 个对象，实际 ${result.count}`)
    } else {
      assert.equal(result.objects.length, 1, `${label}：对象应仍在清单里，实际 ${result.objects.length}`)
    }
  }
})

check('1-c promotionHints 结构对抗（非 null 垃圾）：chains 非数组 / 步为 null / 分支为 null 均不崩', () => {
  const cases = [
    ['chains 非数组', { chains: 'oops' }],
    ['chains=对象', { chains: {} }],
    ['chains 为数字/字符串', { chains: [5, 'x', true] }],
    ['空 chain', { chains: [{}] }],
    ['steps=null', { chains: [{ steps: null }] }],
    ['步为 null/标量', { chains: [{ steps: [null, 5, 'x', {}] }] }],
    ['分支为 null/标量', { chains: [{ steps: [{ familyId: FAMILY_A, branches: [null, 5, 'x', {}] }] }] }],
    ['分支 steps 为字符串', { chains: [{ steps: [{ familyId: FAMILY_A, branches: [{ when: '怪', steps: 'zz' }] }] }] }],
  ]
  for (const [label, obj] of cases) {
    const hints = expectNoCrash(`promotionHints / ${label}`, () => promotionHints(obj))
    assert.ok(Array.isArray(hints), `${label}：promotionHints 应返回数组，实际 ${typeof hints}`)
  }
})

check('[缺陷] 1-d promotionHints 收到「链为 null」的损坏对象不得抛裸 TypeError（链在文件读路径被过滤，但公开函数仍要自守）', () => {
  const cases = [
    ['chains:[null]', { chains: [null] }],
    ['chains:[合法链, null]', { chains: [{ steps: [stepOf()] }, null] }],
  ]
  for (const [label, obj] of cases) {
    const hints = expectNoCrash(`promotionHints / ${label}`, () => promotionHints(obj))
    assert.ok(Array.isArray(hints), `${label}：promotionHints 应返回数组，实际 ${typeof hints}`)
  }
})

check('1-e promotionHints 分支嵌套 4000 层不栈溢出，且 visited 位置有深度上限', () => {
  const hints = expectNoCrash('promotionHints / 4000 层', () => promotionHints(deepBranchObject(4000)))
  assert.ok(Array.isArray(hints), `4000 层：promotionHints 应返回数组，实际 ${typeof hints}`)
  for (const hint of hints) {
    assert.ok(Array.isArray(hint.places) && hint.places.length > 0, `4000 层：提示项 places 不应为空：${JSON.stringify(hint)}`)
    assert.ok(hint.places.length <= 64, `4000 层：places 应受深度上限约束（≤64），实际 ${hint.places.length}`)
  }
})

/* 同一坏库上的 show：0.41 的损坏容忍口径应同样覆盖（新洞面）。 */
check('[补充] 1-f show：步为 null → 不抛裸 TypeError（list 已容忍同一坏库）', () => {
  const dir = newDir('corrupt-show-step')
  writeObjectStore(dir, [{ id: 'ob_s0000001', object: '步为 null', at: AT, chains: [chainOf([null, stepOf({ note: '合法步' })])] }])
  const call = makeTools(dir)
  const result = expectNoCrash('show / 步为 null', () => call('engram_object', { action: 'show', object: '步为 null' }))
  assert.ok(Array.isArray(result.chains), 'show 应返回 chains 数组')
})

check('[补充] 1-g show：branches 含 null → 不抛裸 TypeError', () => {
  const dir = newDir('corrupt-show-branch')
  writeObjectStore(dir, [{
    id: 'ob_s0000002',
    object: '分支为 null',
    at: AT,
    chains: [chainOf([stepOf({ branches: [null, { when: '节点报错', steps: [] }] })])],
  }])
  const call = makeTools(dir)
  const result = expectNoCrash('show / branches 含 null', () => call('engram_object', { action: 'show', object: '分支为 null' }))
  assert.ok(Array.isArray(result.chains), 'show 应返回 chains 数组')
})

check('[补充] 1-h show：分支嵌套 4000 层 → 不抛 RangeError（深递归无上限）', () => {
  const dir = newDir('corrupt-show-deep')
  fs.writeFileSync(objectsFile(dir), `${deepBranchRowText(4000)}\n`, 'utf8')
  const call = makeTools(dir)
  const result = expectNoCrash('show / 4000 层', () => call('engram_object', { action: 'show', object: '深分支对象' }))
  assert.ok(Array.isArray(result.chains), 'show 应返回 chains 数组')
})

/* ------------------------------------------------------------------ */
/* 2. query 对抗                                                       */
/* ------------------------------------------------------------------ */

function standardRows() {
  return [
    {
      id: 'ob_q0000001',
      object: '改标签系统',
      at: AT,
      chains: [chainOf([
        stepOf({ direction: '回归断言', note: '跑 npm 测试 全绿' }),
        stepOf({ familyId: FAMILY_B, direction: '改代码', note: '只改标签面' }),
      ])],
    },
    {
      id: 'ob_q0000002',
      object: '部署服务',
      at: AT,
      chains: [chainOf([stepOf({ familyId: FAMILY_B, direction: '迁移数据', note: '部署前备份' })])],
    },
    {
      id: 'ob_q0000003',
      object: '写课程课件',
      at: AT,
      chains: [chainOf([stepOf({ familyId: FAMILY_B, note: '研学课件 深蓝配色' })])],
    },
  ]
}

function assertReceipt(result, label, input, { expectFull = false } = {}) {
  if (expectFull) {
    assert.equal(result.query, undefined, `${label}：非字符串/空白 query 不应回填 query 字段：${JSON.stringify(result.query)}`)
    assert.equal(result.total, undefined, `${label}：非字符串/空白 query 不应回填 total 字段`)
    return
  }
  const clipped = Array.from(String(input).trim()).slice(0, 200).join('')
  assert.equal(result.query, clipped, `${label}：回执 query 应等于 trim 后截到 200 码点：${JSON.stringify(result.query)}`)
  assert.ok(Array.from(result.query).length <= 200, `${label}：回执 query 超 200 码点：${Array.from(result.query).length}`)
  if (loneSurrogateOffsets(input).length === 0) {
    const offsets = loneSurrogateOffsets(result.query)
    assert.equal(offsets.length, 0, `${label}：回执 query 劈开代理对（孤立位置 ${JSON.stringify(offsets)}）：${JSON.stringify(result.query.slice(-8))}`)
  }
}

check('2-a 非字符串 query（null/undefined/数字/布尔/数组/对象/包装串/函数/Symbol/BigInt）退化为全量列，不崩不写盘', () => {
  const dir = newDir('query-types')
  const rows = standardRows()
  writeObjectStore(dir, rows)
  const call = makeTools(dir)
  const before = snapshotFiles(dir)
  const queries = [
    null,
    undefined,
    0,
    -1.5,
    Number.NaN,
    true,
    false,
    ['跑测试'],
    { query: '跑测试' },
    new String('跑测试'),
    () => '跑测试',
    Symbol.iterator,
    BigInt(42),
  ]
  for (const query of queries) {
    const label = Object.prototype.toString.call(query)
    const result = expectNoCrash(`list query=${label}`, () => call('engram_object', {
      action: 'list',
      ...(query === undefined ? {} : { query }),
    }))
    assert.equal(result.count, rows.length, `${label}：非字符串应退化为全量列（${rows.length}），实际 ${result.count}`)
    assertReceipt(result, label, '', { expectFull: true })
  }
  assert.deepEqual(diffSnapshots(before, snapshotFiles(dir)), [], '非字符串 query 只读，不应写盘')
})

check('2-b 空白 / emoji / 纯标点 / 代理对切开 / 零宽 / NUL / 控制符 query 不崩，回执 ≤200 码点', () => {
  const dir = newDir('query-weird')
  const rows = standardRows()
  writeObjectStore(dir, rows)
  const call = makeTools(dir)
  const before = snapshotFiles(dir)
  const blanks = ['', '   ', '\t\n\r ', '\u3000\u3000', '\u00a0\u00a0', '\ufeff']
  for (const query of blanks) {
    const result = call('engram_object', { action: 'list', query })
    assert.equal(result.count, rows.length, `空白 query ${JSON.stringify(query)} 应等同不传（全量 ${rows.length}），实际 ${result.count}`)
    assertReceipt(result, `空白 ${JSON.stringify(query)}`, query, { expectFull: true })
  }
  const weird = [
    '😀',
    '😀😀😀',
    '!!!',
    '???',
    '[]{}',
    '<>',
    'git push',
    'a',
    '跑测试',
    '\ud800',
    'a\ud800b',
    '\udc00',
    '\ud800\ud800',
    '\u0000\u0000',
    '\u0085',
    '零宽\u200b字符',
  ]
  for (const query of weird) {
    const result = expectNoCrash(`list query=${JSON.stringify(query)}`, () => call('engram_object', { action: 'list', query }))
    assert.equal(result.total, rows.length, `query=${JSON.stringify(query)}：total 应为对象总数 ${rows.length}，实际 ${result.total}`)
    assertReceipt(result, `query=${JSON.stringify(query)}`, query)
    assertScoredShape(result, `query=${JSON.stringify(query)}`)
  }
  assert.deepEqual(diffSnapshots(before, snapshotFiles(dir)), [], '古怪 query 只读，不应写盘')
})

check('2-c 200 码点边界：不劈代理对、不把第 201 码点带进回执', () => {
  const dir = newDir('query-boundary')
  const rows = standardRows()
  writeObjectStore(dir, rows)
  const call = makeTools(dir)
  const cases = [
    ['199 emoji + 甲（正好 200）', `${'😀'.repeat(199)}甲`, `${'😀'.repeat(199)}甲`],
    ['200 emoji + 甲（201，截到 200 emoji）', `${'😀'.repeat(200)}甲`, '😀'.repeat(200)],
    ['199 a + emoji + 甲（201，保留完整 emoji）', `${'a'.repeat(199)}😀甲`, `${'a'.repeat(199)}😀`],
    ['200 a + emoji（201，截到 200 a）', `${'a'.repeat(200)}😀`, 'a'.repeat(200)],
  ]
  for (const [label, input, expected] of cases) {
    const result = call('engram_object', { action: 'list', query: input })
    assert.equal(result.query, expected, `${label}：回执截断不符：${JSON.stringify(result.query.slice(-8))}`)
    assert.equal(Array.from(result.query).length, 200, `${label}：回执应为 200 码点，实际 ${Array.from(result.query).length}`)
    assert.equal(loneSurrogateOffsets(result.query).length, 0, `${label}：回执出现孤立代理项：${JSON.stringify(result.query.slice(-8))}`)
  }
})

check('2-d 10 万字符 query（CJK / emoji / 孤立代理）回执 ≤200 码点且只读不写盘', () => {
  const dir = newDir('query-huge')
  const rows = standardRows()
  writeObjectStore(dir, rows)
  const call = makeTools(dir)
  const before = snapshotFiles(dir)
  const cases = [
    ['CJK', makeBigCjkQuery()],
    ['emoji', makeBigEmojiQuery()],
    ['孤立高代理', '\ud800'.repeat(100000)],
  ]
  for (const [label, query] of cases) {
    const result = expectNoCrash(`10 万字符 ${label} query`, () => call('engram_object', { action: 'list', query }))
    assert.equal(result.total, rows.length, `${label}：total 应为 ${rows.length}，实际 ${result.total}`)
    assert.equal(Array.from(result.query).length, 200, `${label}：回执应截到 200 码点，实际 ${Array.from(result.query).length}`)
    assert.deepEqual(
      Array.from(result.query),
      Array.from(query).slice(0, 200),
      `${label}：回执应等于原 query 的前 200 码点（前缀不一致）`,
    )
    assertScoredShape(result, `10 万字符 ${label}`)
  }
  assert.deepEqual(diffSnapshots(before, snapshotFiles(dir)), [], '10 万字符 query 只读，不应写盘')
})

/* ------------------------------------------------------------------ */
/* 3. 性能                                                             */
/* ------------------------------------------------------------------ */

function writePerfStore(dir, count = 200) {
  const rows = []
  for (let index = 0; index < count; index += 1) {
    rows.push({
      id: `ob_perf${String(index).padStart(4, '0')}`,
      object: `性能对象${index}`,
      at: AT,
      chains: [chainOf([
        stepOf({ direction: '回归断言', note: `第${index}个对象 跑测试 改代码 回归断言 定位问题` }),
        stepOf({ familyId: FAMILY_B, direction: '契约断言', note: '断言与回归 核对结果' }),
      ])],
    })
  }
  writeObjectStore(dir, rows)
  return rows
}

check('3-a 200 对象正常 query < 200ms（5 次取中位数）', () => {
  const dir = newDir('perf-normal')
  const rows = writePerfStore(dir)
  const call = makeTools(dir)
  call('engram_object', { action: 'list', query: '跑测试' }) // 预热
  const samples = []
  let last = null
  for (let index = 0; index < 5; index += 1) {
    const measured = timeOf(() => call('engram_object', { action: 'list', query: '跑测试 改代码 回归断言 定位问题' }))
    samples.push(measured.ms)
    last = measured.value
  }
  assert.equal(last.total, rows.length, `200 对象 normal query：total 应为 ${rows.length}，实际 ${last.total}`)
  assertScoredShape(last, '200 对象 normal query')
  const median = medianOf(samples)
  assert.ok(
    median < 200,
    `200 对象正常 query 中位 ${median.toFixed(1)}ms ≥ 200ms（5 次：${samples.map((value) => value.toFixed(1)).join(' / ')}ms）`,
  )
})

check('3-b 200 对象 × 10 万字符 CJK query < 1s（3 次取中位数）', () => {
  const dir = newDir('perf-huge')
  const rows = writePerfStore(dir)
  const call = makeTools(dir)
  const big = makeBigCjkQuery()
  call('engram_object', { action: 'list', query: big }) // 预热
  const samples = []
  let last = null
  for (let index = 0; index < 3; index += 1) {
    const measured = timeOf(() => call('engram_object', { action: 'list', query: big }))
    samples.push(measured.ms)
    last = measured.value
  }
  assert.equal(last.total, rows.length, `200 对象 × 10 万字符 query：total 应为 ${rows.length}，实际 ${last.total}`)
  assertScoredShape(last, '200 对象 × 10 万字符 query')
  const median = medianOf(samples)
  assert.ok(
    median < 1000,
    `200 对象 × 10 万字符 query 中位 ${median.toFixed(0)}ms ≥ 1s（3 次：${samples.map((value) => value.toFixed(1)).join(' / ')}ms；query 签名疑似被每个候选重算）`,
  )
})

check('3-c 签名只算一次的旁证：200 对象 / 2 对象同一 10 万字符 query 的耗时比 < 40（逐候选重算会是 ~100 倍）', () => {
  const big = makeBigCjkQuery()
  const build = (count) => {
    const dir = newDir(`perf-ratio-${count}`)
    writePerfStore(dir, count)
    const call = makeTools(dir)
    call('engram_object', { action: 'list', query: big }) // 预热（含首次读盘 / 锁）
    const samples = []
    for (let index = 0; index < 5; index += 1) samples.push(timeOf(() => call('engram_object', { action: 'list', query: big })).ms)
    return medianOf(samples)
  }
  const small = build(2)
  const large = build(200)
  const ratio = large / Math.max(small, 0.001)
  assert.ok(
    ratio < 40,
    `200 对象 / 2 对象 10 万字符 query 耗时比 ${ratio.toFixed(1)}（${large.toFixed(1)}ms / ${small.toFixed(1)}ms）≥ 40：query token/bigram 疑似每个候选重算`,
  )
  assert.ok(large < 1000, `200 对象 10 万字符 query 中位 ${large.toFixed(0)}ms ≥ 1s`)
})

/* ------------------------------------------------------------------ */
/* 4. 并发                                                             */
/* ------------------------------------------------------------------ */

const WORKER_SOURCE = `
const { buildTools } = await import(process.env.ENGRAM_TOOLS_URL)
const dataDir = process.env.ENGRAM_DATA
const role = process.env.ENGRAM_ROLE
const shared = process.env.ENGRAM_SHARED
const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
const call = (name, args = {}) => {
  const tool = tools.find((item) => item.name === name)
  if (tool === undefined) throw new Error('missing tool ' + name)
  return tool.execute(args)
}
const out = { role, created: [], appended: [], records: [], listed: [] }
for (let index = 0; index < 5; index += 1) {
  const created = call('engram_object', {
    action: 'create',
    object: '并发对象-' + role + '-' + index,
    chain: [
      { family: '跑测试', note: 'create ' + role + ' ' + index },
      { family: '改代码' },
    ],
  })
  if (created === null || typeof created !== 'object' || typeof created.id !== 'string' || created.id === '') {
    throw new Error('create failed: ' + JSON.stringify(created))
  }
  out.created.push(created.id)
  const appended = call('engram_object', {
    action: 'append',
    object: shared,
    chain: [{ family: '写断言', note: 'append ' + role + ' ' + index }],
  })
  if (appended === null || typeof appended !== 'object' || !Number.isInteger(appended.chains)) {
    throw new Error('append failed: ' + JSON.stringify(appended))
  }
  out.appended.push(role + ' ' + index)
  const listed = call('engram_object', { action: 'list', query: '并发对象' })
  out.listed.push(Array.isArray(listed.objects) ? listed.total : -1)
  const record = call('engram_record', {
    intent: '并发记录 R2 ' + role + ' 第' + index + '条',
    action: '跑测试 → 改代码 ' + role + ' ' + index,
    outcome: 'success',
    family: '跑测试',
    force: true,
  })
  if (record === null || typeof record !== 'object' || record.skipped || typeof record.id !== 'string' || record.id === '') {
    throw new Error('record failed: ' + JSON.stringify(record))
  }
  out.records.push(record.id)
}
console.log(JSON.stringify(out))
`

const RACE_SOURCE = `
const { buildTools } = await import(process.env.ENGRAM_TOOLS_URL)
const tools = buildTools((definition) => definition, { dataDir: process.env.ENGRAM_DATA, usageLog: false, autoBind: false })
const call = (name, args = {}) => tools.find((item) => item.name === name).execute(args)
try {
  const created = call('engram_object', { action: 'create', object: process.env.ENGRAM_RACE_NAME, chain: [{ family: '跑测试' }] })
  console.log(JSON.stringify({ status: 'ok', id: created && created.id }))
} catch (error) {
  console.log(JSON.stringify({
    status: 'err',
    name: error && error.constructor ? error.constructor.name : typeof error,
    message: error && error.message ? error.message : String(error),
  }))
}
`

function spawnWorker(worker, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [worker], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => resolve({ code: -1, stdout, stderr: `${stderr}${error && error.message ? error.message : error}` }))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function writeWorker(dir, name, source) {
  const file = path.join(dir, name)
  fs.writeFileSync(file, source, 'utf8')
  return file
}

function residueOf(dir) {
  return fs.readdirSync(dir).filter((name) => name.includes('.lock') || name.endsWith('.tmp')).sort()
}

await checkAsync('4-a 两子进程同时 create + list query + append 共享对象 + engram_record（各 5 轮）→ 不丢不重、objects.jsonl 不坏、无锁残留', async () => {
  const dir = newDir('concurrent-load')
  ensureDefaultTypes(dir)
  const call = makeTools(dir)
  const shared = '并发共享对象'
  call('engram_object', { action: 'create', object: shared, chain: [{ family: '跑测试', note: 'shared initial' }] })
  const worker = writeWorker(dir, '_iter-041-r2-worker.mjs', WORKER_SOURCE)
  const toolsUrl = pathToFileURL(path.join(projectRoot, 'kernel', 'tools.js')).href
  const baseEnv = { ENGRAM_TOOLS_URL: toolsUrl, ENGRAM_DATA: dir, ENGRAM_SHARED: shared }

  const [left, right] = await Promise.all([
    spawnWorker(worker, { ...baseEnv, ENGRAM_ROLE: 'A' }),
    spawnWorker(worker, { ...baseEnv, ENGRAM_ROLE: 'B' }),
  ])
  for (const [name, outcome] of [['A', left], ['B', right]]) {
    assert.equal(outcome.code, 0, `${name} 子进程退出码 ${outcome.code}：${outcome.stderr}`)
    assert.equal(outcome.stderr.trim(), '', `${name} 子进程 stderr 非空：${outcome.stderr}`)
    const payload = JSON.parse(outcome.stdout.trim().split('\n').pop())
    assert.equal(payload.created.length, 5, `${name}：应创建 5 个对象，实际 ${payload.created.length}`)
    assert.equal(payload.appended.length, 5, `${name}：应追加 5 条链，实际 ${payload.appended.length}`)
    assert.equal(payload.records.length, 5, `${name}：应记录 5 条经验，实际 ${payload.records.length}`)
    assert.ok(payload.listed.every((total) => Number.isInteger(total) && total >= 1), `${name}：list query 的 total 应始终 ≥1，实际 ${JSON.stringify(payload.listed)}`)
  }

  const expectedRows = 11 // 10 个独立对象 + 1 个共享对象
  const expectedChains = 11 // 共享对象：初始 1 + 两条子进程各 5
  const text = fs.readFileSync(objectsFile(dir), 'utf8')
  assert.ok(text.endsWith('\n'), '并发后 objects.jsonl 应以换行结尾')
  const lines = text.split('\n').filter((line) => line.trim() !== '')
  assert.equal(lines.length, expectedRows, `并发后 objects.jsonl 应有 ${expectedRows} 行，实际 ${lines.length}`)
  for (const [index, line] of lines.entries()) {
    let row = null
    try { row = JSON.parse(line) } catch (error) {
      assert.fail(`并发后 objects.jsonl 第 ${index + 1} 行不是合法 JSON：${error && error.message ? error.message : error}`)
    }
    assert.ok(row !== null && typeof row === 'object' && !Array.isArray(row), `并发后 objects.jsonl 第 ${index + 1} 行不是对象`)
  }

  const rows = readObjects(dir)
  assert.equal(rows.length, expectedRows, `并发后对象应有 ${expectedRows} 个，实际 ${rows.length}（并发丢更新）`)
  assert.equal(new Set(rows.map((row) => row.id)).size, expectedRows, `并发后对象 id 重复：${JSON.stringify(rows.map((row) => row.id))}`)

  const sharedRow = rows.find((row) => row.object === shared)
  assert.ok(sharedRow !== undefined, `并发后找不到共享对象「${shared}」`)
  assert.equal(sharedRow.chains.length, expectedChains, `共享对象应有 ${expectedChains} 条链，实际 ${sharedRow.chains.length}（append 丢更新）`)
  const appendNotes = new Set()
  for (const chain of sharedRow.chains) {
    assert.equal(chain.steps.length, 1, `共享对象每条追加链应只有 1 步，实际 ${chain.steps.length}`)
    appendNotes.add(chain.steps[0].note)
  }
  assert.equal(appendNotes.size, expectedChains, `共享对象链 note 重复/丢失：${JSON.stringify([...appendNotes])}`)
  assert.ok(appendNotes.has('shared initial'), '共享对象初始链丢失')
  for (const role of ['A', 'B']) {
    for (let index = 0; index < 5; index += 1) {
      assert.ok(appendNotes.has(`append ${role} ${index}`), `共享对象缺少追加链 append ${role} ${index}`)
    }
  }

  const registry = readFamilyRegistry(dir)
  const names = registry.map((entry) => entry.name)
  assert.equal(new Set(names).size, names.length, `并发后 families.json 出现重复族名：${JSON.stringify(names)}`)
  assert.deepEqual(
    [...new Set(names)].sort(),
    ['写断言', '改代码', '跑测试'].sort(),
    `并发后族注册表应只有 写断言/改代码/跑测试，实际 ${JSON.stringify(names)}`,
  )
  for (const row of rows) {
    for (const chain of row.chains) {
      for (const step of chain.steps) {
        assert.ok(resolveFamilyRef(registry, step.familyId) !== null, `对象「${row.object}」的步引用了未登记族 id：${step.familyId}`)
      }
    }
  }

  clearStoreReadCache(dir)
  const experiences = readStore(dir).experiences
  assert.equal(experiences.length, 10, `并发后经验应有 10 条，实际 ${experiences.length}（并发丢更新）`)
  assert.equal(new Set(experiences.map((row) => row.id)).size, 10, '并发后经验 id 重复')
  for (const role of ['A', 'B']) {
    for (let index = 0; index < 5; index += 1) {
      assert.ok(
        experiences.some((row) => String(row.intent).includes(`并发记录 R2 ${role} 第${index}条`)),
        `并发后缺少经验 并发记录 R2 ${role} 第${index}条`,
      )
    }
  }

  const listed = call('engram_object', { action: 'list', query: '并发对象' })
  assert.equal(listed.total, expectedRows, `并发后 list query total 应为 ${expectedRows}，实际 ${listed.total}`)
  assert.ok(listed.count > 0 && listed.count <= 5, `并发后 list query count 应在 1..5，实际 ${listed.count}`)
  assertScoredShape(listed, '并发后 list query')

  assert.deepEqual(residueOf(dir), [], `并发结束后残留锁/临时文件：${JSON.stringify(residueOf(dir))}`)
  assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), false, '并发结束后残留写锁目录')
})

await checkAsync('4-b 两子进程同时 create 同名对象 → 一个成功、一个明确「对象已存在」Error，库仍只有一行且无锁残留', async () => {
  const dir = newDir('concurrent-race')
  ensureDefaultTypes(dir)
  const worker = writeWorker(dir, '_iter-041-r2-race.mjs', RACE_SOURCE)
  const toolsUrl = pathToFileURL(path.join(projectRoot, 'kernel', 'tools.js')).href
  const raceName = '同名竞争R2'
  const env = { ENGRAM_TOOLS_URL: toolsUrl, ENGRAM_DATA: dir, ENGRAM_RACE_NAME: raceName }

  const [left, right] = await Promise.all([spawnWorker(worker, env), spawnWorker(worker, env)])
  const payloads = []
  for (const [name, outcome] of [['A', left], ['B', right]]) {
    assert.equal(outcome.code, 0, `${name} 子进程退出码 ${outcome.code}：${outcome.stderr}`)
    assert.equal(outcome.stderr.trim(), '', `${name} 子进程 stderr 非空：${outcome.stderr}`)
    payloads.push(JSON.parse(outcome.stdout.trim().split('\n').pop()))
  }
  const statuses = payloads.map((item) => item.status).sort()
  assert.deepEqual(statuses, ['err', 'ok'], `同名竞争应恰好一成一败，实际 ${JSON.stringify(payloads)}`)
  const failure = payloads.find((item) => item.status === 'err')
  assert.equal(failure.name, 'Error', `同名竞争失败应是明确定义的 Error（对象已存在），实际 ${failure.name}: ${failure.message}`)
  assert.match(failure.message, /对象已存在/u, `同名竞争失败文案应说明「对象已存在」，实际：${failure.message}`)

  const text = fs.readFileSync(objectsFile(dir), 'utf8')
  const lines = text.split('\n').filter((line) => line.trim() !== '')
  assert.equal(lines.length, 1, `同名竞争后 objects.jsonl 应只有 1 行，实际 ${lines.length}`)
  let row = null
  try { row = JSON.parse(lines[0]) } catch (error) {
    assert.fail(`同名竞争后 objects.jsonl 不是合法 JSON：${error && error.message ? error.message : error}`)
  }
  assert.equal(row.object, raceName, `同名竞争后对象名被破坏：${JSON.stringify(row.object)}`)
  assert.equal(row.chains.length, 1, `同名竞争后应为 1 条链，实际 ${row.chains.length}`)
  assert.equal(row.chains[0].steps.length, 1, `同名竞争后应为 1 步，实际 ${row.chains[0].steps.length}`)
  assert.deepEqual(residueOf(dir), [], `同名竞争后残留锁/临时文件：${JSON.stringify(residueOf(dir))}`)
})

/* ------------------------------------------------------------------ */
/* 5. 提示段预算                                                        */
/* ------------------------------------------------------------------ */

const HINT_FAMILIES = ['跑测试', '写断言', '改代码', 'git 推送', '写脚本', '定位问题', '核对结果', '跑校验', '改路径', '改设计', '复现缺陷', '迁移数据']

const HINT_ROW_DEFAULTS = Object.freeze({
  outcome: 'success',
  G: 0.5,
  ts: '2026-11-01T00:00:00.000Z',
  typeId: 'ty_dev',
  typeName: '开发',
  verdict: 'decided',
  hits: 1,
})

function seedHintExperience(dir, row) {
  const store = readStore(dir)
  store.experiences.push({ ...HINT_ROW_DEFAULTS, ...row })
  writeStore(dir, store)
  clearStoreReadCache(dir)
}

function hintFixture() {
  const dir = newDir('hint-budget')
  ensureDefaultTypes(dir)
  for (const [index, family] of HINT_FAMILIES.entries()) {
    seedHintExperience(dir, {
      id: `ex_hint_${index}`,
      intent: `${family} 的任务`,
      action: `${family} 的做法`,
      family,
      ts: `2026-11-0${(index % 9) + 1}T00:00:00.000Z`,
    })
  }
  // 待判定行：含 emoji，逼出「按码点截断 / 不劈代理对」。
  seedHintExperience(dir, {
    id: 'ex_hint_pending',
    intent: '修复表情 😀😀 的输出',
    action: '调整 emoji 管道 😀',
    family: '改代码',
    verdict: 'pending',
    registeredAt: '2026-11-09T00:00:00.000Z',
    ts: '2026-11-09T00:00:00.000Z',
  })
  // 10 个技能组（含 emoji 组名），让提示段长度 >360，cap 360 真正发生截断。
  for (let index = 0; index < 10; index += 1) {
    const group = `${index % 2 === 0 ? '😀' : '动画'}组${String(index).padStart(2, '0')}`
    const skillDir = path.join(dir, 'skills', group, 'skill')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: skill\ndescription: x\n---\nbody\n', 'utf8')
  }
  return dir
}

check('5-a 硬 cap 80/160/360/1400：len ≤ cap、不折行、不劈代理对；cap 足够时仍含 engram_object', () => {
  const dir = hintFixture()
  const full = renderHintSlim({ dataDir: dir, hintSlimChars: 1400, hintSkills: true }, 4000)
  const firstLineLength = full.split('\n')[0].length
  assert.ok(full.includes('engram_object'), `完整提示段应含 engram_object：${JSON.stringify(full)}`)
  for (const cap of [80, 160, 360, 1400]) {
    const text = renderHintSlim({ dataDir: dir, hintSlimChars: 1400, hintSkills: true }, cap)
    const label = `maxCharacters=${cap}`
    assert.ok(text.length <= cap, `${label}：提示段 ${text.length} 字符超硬 cap ${cap}`)
    assert.equal(loneSurrogateOffsets(text).length, 0, `${label}：出现孤立代理项：${JSON.stringify(text.slice(-12))}`)
    assert.equal(LINE_BREAK_RE.test(text), false, `${label}：提示段混入折行符（\\r/U+0085/U+2028/U+2029）：${JSON.stringify(text)}`)
    assert.equal(text.includes('\r'), false, `${label}：提示段混入 CR`)
    assert.ok(text.split('\n').length <= 4, `${label}：提示段行数应 ≤4，实际 ${text.split('\n').length}`)
    assert.equal(text.endsWith('\n'), false, `${label}：提示段不应以换行结尾`)
    // 固定指引行不可重排：cap 够长时输出以固定行开头；cap 更短时输出是固定行的前缀。
    if (cap >= firstLineLength) {
      assert.ok(text.startsWith(full.split('\n')[0]), `${label}：截断结果应以固定指引行开头（不应重排）`)
      assert.ok(text.includes('engram_object'), `${label}：0.41 提示段丢了 engram_object 指引：${JSON.stringify(text)}`)
      assert.ok(text.split('\n')[0].includes('多步任务用 engram_object'), `${label}：固定行缺「多步任务用 engram_object」`)
    } else {
      assert.ok(full.split('\n')[0].startsWith(text), `${label}：短 cap 输出应是固定指引行的前缀（不应重排）`)
    }
  }
})

check('5-b 软预算矩阵 hintSlimChars 80/160/360/1400 × hintSkills 开/关：不超「固定行 + 软预算」、不折行、不劈代理对、含 engram_object', () => {
  const dir = hintFixture()
  for (const hintSlimChars of [80, 160, 360, 1400]) {
    for (const hintSkills of [false, true]) {
      const text = renderHintSlim({ dataDir: dir, hintSlimChars, hintSkills }, 1400)
      const label = `hintSlimChars=${hintSlimChars} hintSkills=${hintSkills}`
      assert.equal(loneSurrogateOffsets(text).length, 0, `${label}：出现孤立代理项：${JSON.stringify(text.slice(-12))}`)
      assert.equal(LINE_BREAK_RE.test(text), false, `${label}：提示段混入折行符：${JSON.stringify(text)}`)
      assert.equal(text.includes('\r'), false, `${label}：提示段混入 CR`)
      assert.ok(text.includes('engram_object'), `${label}：0.41 提示段丢了 engram_object 指引：${JSON.stringify(text)}`)
      const lines = text.split('\n')
      assert.ok(lines.length <= 4, `${label}：提示段行数应 ≤4，实际 ${lines.length}：${JSON.stringify(lines.map((line) => line.slice(0, 20)))}`)
      assert.equal(text.endsWith('\n'), false, `${label}：提示段不应以换行结尾`)
      // 固定指引行（+ 待判定行）不可裁，软预算只作用于索引行。
      const pendingLine = lines.find((line) => line.startsWith('待判定'))
      const fixedLength = lines[0].length + (pendingLine === undefined ? 0 : pendingLine.length + 1)
      assert.ok(
        text.length <= Math.max(hintSlimChars + 1, fixedLength),
        `${label}：超软上限（配置 ${hintSlimChars}）：实际 ${text.length}，允许下限 ${Math.max(hintSlimChars + 1, fixedLength)}`,
      )
      if (hintSlimChars === 80) {
        assert.equal(text.includes('技能：'), false, `${label}：软上限 80 时不应再挤索引行（技能行）`)
        assert.equal(text.includes('经验族 '), false, `${label}：软上限 80 时不应再挤索引行（经验族行）`)
      }
      if (hintSkills === false) assert.equal(text.includes('技能：'), false, `${label}：hintSkills=false 仍出现技能行`)
      if (hintSkills === true && hintSlimChars >= 360) assert.ok(text.includes('技能：'), `${label}：预算足够时应列技能组`)
      if (hintSlimChars >= 360) assert.ok(text.includes('经验族 '), `${label}：预算足够时应列经验族目录`)
    }
  }
})

check('[缺陷] 5-c 待判定 intent 含 U+0085（NEL）时提示段不得折行（0.39 起族名/技能名已消毒，pending 行遗漏）', () => {
  const dir = newDir('hint-nel')
  ensureDefaultTypes(dir)
  seedHintExperience(dir, {
    id: 'ex_hint_nel',
    intent: '第一行\u0085第二行',
    action: '调整输出',
    family: '改代码',
    verdict: 'pending',
    registeredAt: '2026-11-09T00:00:00.000Z',
    ts: '2026-11-09T00:00:00.000Z',
  })
  const text = renderHintSlim({ dataDir: dir, hintSlimChars: 360, hintSkills: false }, 1400)
  assert.equal(text.includes('\u0085'), false, `提示段混入 U+0085（NEL）折行符：${JSON.stringify(text)}`)
  assert.equal(LINE_BREAK_RE.test(text), false, `提示段混入折行符（\\r/U+0085/U+2028/U+2029）：${JSON.stringify(text)}`)
})

check('5-d 硬 cap 正好落在 emoji 代理对中间：截断退一格，不劈代理对', () => {
  const dir = hintFixture()
  const full = renderHintSlim({ dataDir: dir, hintSlimChars: 1400, hintSkills: true }, 4000)
  const emojiIndex = full.indexOf('😀')
  assert.ok(emojiIndex > 0, `夹具里应含 emoji 才能逼出边界：${JSON.stringify(full)}`)
  for (const cap of [emojiIndex + 1, emojiIndex + 2]) {
    const text = renderHintSlim({ dataDir: dir, hintSlimChars: 1400, hintSkills: true }, cap)
    assert.ok(text.length <= cap, `cap=${cap}（emoji 起点 ${emojiIndex}）：提示段 ${text.length} 字符超 cap`)
    assert.equal(loneSurrogateOffsets(text).length, 0, `cap=${cap}（emoji 起点 ${emojiIndex}）：截断劈开代理对：${JSON.stringify(text.slice(-8))}`)
  }
})

/* ------------------------------------------------------------------ */
/* 收尾                                                                */
/* ------------------------------------------------------------------ */

for (const dir of temps) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清不掉不影响结论 */ }
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
