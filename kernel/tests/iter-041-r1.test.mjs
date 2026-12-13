/**
 * 0.41 R1 健壮性对抗（engram_object list query / 对象结构 / 性能 / 提示段预算 / 并发）
 *
 * 覆盖《计划书-0.41-对象写入与搜索》新增面与任务书对抗清单：
 *  1. `engram_object list query` 对抗：null/number/boolean/数组/对象/包装串/空白/emoji/纯标点/
 *     单独代理项/10 万字符 → 不崩、不抛裸 TypeError、只读不写盘；空对象库正常；
 *     按对象名 / 族名 / 方向 / note 能搜到（top-5、score>0、降序）；
 *  2. 对象结构对抗：无 chains / chains 非数组 / 空 steps / steps 非数组 / 步为 null 或标量 /
 *     步缺 family / note 10 万 / 空分支 / branch.when=null / branches 含 null /
 *     分支嵌套 300 层与 4000 层 → list query 不崩（容忍或报明确「对象库损坏」）；
 *  3. 性能：200 对象正常 query < 200ms；200 对象 × 10 万字符 query < 1s；
 *  4. 提示段预算：hintSlimChars 80/160/360/1400 × pending 有/无 × 技能有/无
 *     → 不超硬 cap、不折行、不劈代理对、仍含 engram_object；硬 cap 截断不劈代理对；
 *  5. 并发：两子进程同时 engram_object create + list query + engram_record（2 轮）
 *     → 不丢更新、objects.jsonl 每行合法、id 唯一、链/步完整、族不重复、无锁残留。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（fs.mkdtempSync），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败消息直接可当缺陷复现记录；
 *  - [缺陷] 开头的用例断言的是任务书 / 计划书口径；失败即代表实现与口径不一致（不是用例写错）。
 *
 * Run: node kernel/tests/iter-041-r1.test.mjs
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
import { objectsFile, readObjects } from '../objects.js'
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
    console.log('       复现命令：node kernel/tests/iter-041-r1.test.mjs')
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
    console.log('       复现命令：node kernel/tests/iter-041-r1.test.mjs')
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-041-r1-${tag}-`))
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

function timeOf(fn) {
  const started = process.hrtime.bigint()
  const value = fn()
  return { value, ms: Number(process.hrtime.bigint() - started) / 1e6 }
}

function medianOf(values) {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)]
}

/* 10 万字符 query 的三种形态（CJK 是最坏情况：逐字 token + 2 万 bigram）。 */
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

/** 3 个对象：对象名 / 族名 / 方向 / note 四路都能被搜到。 */
function standardRows() {
  return [
    {
      id: 'ob_a0000001',
      object: '改标签系统',
      at: AT,
      chains: [chainOf([
        stepOf({ direction: '回归断言', note: '跑 npm 测试 全绿' }),
        stepOf({ familyId: FAMILY_B, direction: '改代码', note: '只改标签面' }),
      ], '一次成功')],
    },
    {
      id: 'ob_a0000002',
      object: '部署服务',
      at: '2026-11-02T00:00:00.000Z',
      chains: [chainOf([
        stepOf({ familyId: FAMILY_B, direction: '迁移数据', note: '部署前备份' }),
        stepOf({ note: '部署后冒烟' }),
      ])],
    },
    {
      id: 'ob_a0000003',
      object: '写课程课件',
      at: '2026-11-03T00:00:00.000Z',
      chains: [chainOf([stepOf({ familyId: FAMILY_B, note: '研学课件 深蓝配色' })])],
    },
  ]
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
    assert.ok(Number.isFinite(item.score), `${label}：score 缺失/非数字（应过滤 score=0 的对象）：${JSON.stringify(item)}`)
    assert.ok(item.score > 0, `${label}：score 必须 > 0（应过滤 score=0 的对象），实际 ${item.score}（object=${item.object}）`)
  }
  for (let index = 1; index < result.objects.length; index += 1) {
    const left = result.objects[index - 1]
    const right = result.objects[index]
    assert.ok(left.score >= right.score, `${label}：未按 score 降序：${left.object}(${left.score}) 在 ${right.object}(${right.score}) 之前`)
  }
}

/** 一段「要么正常返回、要么报明确坏库 Error」的受控调用：RangeError / TypeError 判失败。 */
function assertControlled(label, fn) {
  try {
    return { result: fn() }
  } catch (error) {
    const name = error && error.constructor ? error.constructor.name : typeof error
    const message = error && error.message ? error.message : String(error)
    assert.ok(
      name !== 'TypeError' && name !== 'RangeError',
      `${label}：抛了裸 ${name}：${message}（预期容忍非法结构，或报明确「对象库损坏 / 分支层数」的 Error）`,
    )
    assert.match(
      message,
      /对象库损坏|分支|层数|depth|嵌套/u,
      `${label}：异常信息不明确（${name}: ${message}），应说明是坏库/超层`,
    )
    return { error }
  }
}

/** 递归构造一条「主干 1 步 → 深度 depth 的嵌套分支」，直接写成 JSON 文本（不经过写路径）。 */
function deepBranchRow(depth) {
  const head = '{"id":"ob_deep0001","object":"深分支对象","at":"2026-11-01T00:00:00.000Z","chains":[{"at":"2026-11-01T00:00:00.000Z","steps":['
  const mid = '{"familyId":"fm_bbbbbbbb","branches":[{"when":"第 N 层：节点报错","steps":['
  const tail = '{"familyId":"fm_aaaaaaaa"}' + ']}]}'.repeat(depth) + ']}]}'
  return head + mid.repeat(depth) + tail
}

/* ------------------------------------------------------------------ */
/* 1. engram_object list query 对抗                                        */
/* ------------------------------------------------------------------ */

check('1-a 非字符串 query（null/number/boolean/数组/对象/包装串/函数）不崩，退化为全量列且不写盘', () => {
  const dir = newDir('query-type')
  const rows = standardRows()
  writeObjectStore(dir, rows)
  const call = makeTools(dir)
  const before = snapshotFiles(dir)
  const queries = [
    null,
    undefined,
    0,
    -1.5,
    true,
    false,
    ['跑测试'],
    { query: '跑测试' },
    new String('跑测试'),
    () => '跑测试',
    Symbol.iterator,
  ]
  for (const query of queries) {
    const label = Object.prototype.toString.call(query)
    const result = call('engram_object', { action: 'list', query })
    assert.equal(result.action, 'list', `${label}：action 应为 list`)
    assert.equal(result.count, rows.length, `${label}：非字符串应退化为全量列（${rows.length}），实际 ${result.count}`)
    assert.equal(result.objects.length, rows.length, `${label}：objects 应全量，实际 ${result.objects.length}`)
    assert.equal(result.query, undefined, `${label}：非字符串 query 不应回填 query 字段：${JSON.stringify(result.query)}`)
    assert.equal(result.total, undefined, `${label}：非字符串 query 不应回填 total 字段：${JSON.stringify(result.total)}`)
  }
  assert.deepEqual(diffSnapshots(before, snapshotFiles(dir)), [], '只读 list query 不应写盘')
})

check('1-b 空白 / emoji / 纯标点 / 单独代理项 / 超短串 query 不崩；query 模式 ≤5、score>0、降序', () => {
  const dir = newDir('query-weird')
  const rows = standardRows()
  writeObjectStore(dir, rows)
  const call = makeTools(dir)

  for (const query of ['', '   ', '\t\n\r ', '\u3000\u3000', '\u00a0\u00a0']) {
    const result = call('engram_object', { action: 'list', query })
    assert.equal(result.count, rows.length, `空白 query ${JSON.stringify(query)} 应等同不传（全量 ${rows.length}），实际 ${result.count}`)
    assert.equal(result.query, undefined, `空白 query ${JSON.stringify(query)} 不应回填 query 字段`)
  }

  const weird = ['😀', '😀😀😀', '!!!', '???', '[]{}', '<>', 'git push', 'a', '跑测试', '回归断言', '部署前备份', '\ud800', 'a\ud800b', '\udc00', '\u0000\u0000']
  for (const query of weird) {
    const result = call('engram_object', { action: 'list', query })
    assert.equal(result.total, rows.length, `query=${JSON.stringify(query)}：total 应为对象总数 ${rows.length}，实际 ${result.total}`)
    assert.equal(result.query, query.trim(), `query=${JSON.stringify(query)}：回显应等于 trim 后的 query`)
    assertScoredShape(result, `query=${JSON.stringify(query)}`)
  }
})

check('1-c 10 万字符 query（CJK / emoji / ASCII）不崩、不抛裸 TypeError、结果合法', () => {
  const dir = newDir('query-huge')
  const rows = standardRows()
  writeObjectStore(dir, rows)
  const call = makeTools(dir)
  const before = snapshotFiles(dir)
  const cases = [
    ['CJK', makeBigCjkQuery()],
    ['emoji', makeBigEmojiQuery()],
    ['ASCII', 'a'.repeat(100000)],
  ]
  for (const [label, query] of cases) {
    let result = null
    try {
      result = call('engram_object', { action: 'list', query })
    } catch (error) {
      assert.fail(`10 万字符 ${label} query 抛 ${error && error.constructor ? error.constructor.name : typeof error}: ${error && error.message ? error.message : error}`)
    }
    assert.equal(result.total, rows.length, `${label}：total 应为 ${rows.length}，实际 ${result.total}`)
    assertScoredShape(result, `10 万字符 ${label}`)
  }
  assert.deepEqual(diffSnapshots(before, snapshotFiles(dir)), [], '10 万字符 query 也应只读，不写盘')
})

check('1-d 只读 list query 不写盘（类型污染 + 空白 + 古怪串混合）', () => {
  const dir = newDir('query-readonly')
  const rows = standardRows()
  writeObjectStore(dir, rows)
  const call = makeTools(dir)
  const before = snapshotFiles(dir)
  for (const query of [null, 0, ['x'], { a: 1 }, '', '   ', '😀', '!!!', '跑测试', '写课程课件']) {
    call('engram_object', { action: 'list', query })
  }
  call('engram_object', { action: 'list' })
  const diffs = diffSnapshots(before, snapshotFiles(dir))
  assert.deepEqual(diffs, [], `只读 list query 不应写盘；实际变化：${diffs.join('；')}`)
})

check('1-e 空对象库：list（含古怪 query）返回空数组，不建 objects.jsonl / 不写盘', () => {
  const dir = newDir('query-empty')
  const call = makeTools(dir)
  for (const query of [undefined, null, 0, ['x'], { query: '跑测试' }, '', '   ', '😀', '!!!', 'a']) {
    const result = call('engram_object', { action: 'list', ...(query === undefined ? {} : { query }) })
    assert.equal(result.action, 'list', `空库 query=${String(query)}：action 应为 list`)
    assert.equal(result.count, 0, `空库 query=${String(query)}：count 应为 0，实际 ${result.count}`)
    assert.deepEqual(result.objects, [], `空库 query=${String(query)}：objects 应为空数组`)
    if (typeof query === 'string' && query.trim() !== '') {
      assert.equal(result.total, 0, `空库 query=${String(query)}：total 应为 0，实际 ${result.total}`)
    }
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '读空库不应建 objects.jsonl')
  assert.deepEqual(fs.readdirSync(dir), [], '空库上的只读 list query 不应落任何文件')
})

check('1-f list query 功能烟：对象名 / 族名 / 方向 / note 四路都能搜到，top-5 且降序', () => {
  const dir = newDir('query-func')
  const rows = standardRows()
  writeObjectStore(dir, rows)
  const call = makeTools(dir)

  const expectHit = {
    '改标签系统': '改标签系统',
    '跑测试': '改标签系统',
    '回归断言': '改标签系统',
    '部署前备份': '部署服务',
    '深蓝配色': '写课程课件',
  }
  for (const [query, expected] of Object.entries(expectHit)) {
    const result = call('engram_object', { action: 'list', query })
    assert.equal(result.total, rows.length, `query=${query}：total 应为 ${rows.length}`)
    assertScoredShape(result, `query=${query}`)
    assert.ok(
      result.objects.some((item) => item.object === expected),
      `query=${query}：应命中对象「${expected}」，实际 ${JSON.stringify(result.objects.map((item) => item.object))}`,
    )
  }
  // 完全不相关也不崩（允许 score>0 的弱命中，但必须 ≤5 且降序）。
  assertScoredShape(call('engram_object', { action: 'list', query: '完全无关的量子纠缠词' }), 'query=完全无关')
})

/* ------------------------------------------------------------------ */
/* 2. 对象结构对抗                                                      */
/* ------------------------------------------------------------------ */

check('2-a 结构怪但可读：无 chains / chains 非数组 / 空 steps / steps 非数组 / 步为 null 或标量 / 步缺 family / note 10 万 → list query 不崩', () => {
  const cases = [
    ['没有 chains 字段', { id: 'ob_s0000001', object: '无链对象', at: AT }],
    ['chains=null', { id: 'ob_s0000002', object: '链为 null', at: AT, chains: null }],
    ['chains=字符串', { id: 'ob_s0000003', object: '链为字符串', at: AT, chains: 'oops' }],
    ['chains 混入 null/数字/字符串/{}', { id: 'ob_s0000004', object: '链混入垃圾', at: AT, chains: [null, 1, 'x', { steps: null }] }],
    ['空 chain {}', { id: 'ob_s0000005', object: '空链', at: AT, chains: [{}] }],
    ['steps=[]', { id: 'ob_s0000006', object: '空步', at: AT, chains: [chainOf([])] }],
    ['steps=字符串', { id: 'ob_s0000007', object: '步为字符串', at: AT, chains: [{ steps: 'abc' }] }],
    ['步为 null', { id: 'ob_s0000008', object: '步为 null', at: AT, chains: [chainOf([null, stepOf()])] }],
    ['步为标量', { id: 'ob_s0000009', object: '步为标量', at: AT, chains: [chainOf(['x', 5, true])] }],
    ['步缺 family', { id: 'ob_s0000010', object: '步缺 family', at: AT, chains: [chainOf([{ direction: '回归断言', note: '没有 family' }])] }],
    ['note 10 万', { id: 'ob_s0000011', object: '超长 note', at: AT, chains: [chainOf([stepOf({ note: '长'.repeat(100000) })])] }],
    ['空分支对象', { id: 'ob_s0000012', object: '空分支', at: AT, chains: [chainOf([stepOf({ branches: [{}] })])] }],
    ['branch.when=null', { id: 'ob_s0000013', object: '空 when', at: AT, chains: [chainOf([stepOf({ branches: [{ when: null, steps: [] }] })])] }],
    ['branch.steps=字符串', { id: 'ob_s0000014', object: '分支步为字符串', at: AT, chains: [chainOf([stepOf({ branches: [{ when: '怪数据', steps: 'zz' }] })])] }],
  ]
  for (const [name, row] of cases) {
    const dir = newDir('struct')
    writeObjectStore(dir, [row])
    const call = makeTools(dir)
    for (const query of [undefined, '结构', null]) {
      const { result } = assertControlled(`${name} / query=${query === undefined ? '(none)' : String(query)}`, () => call('engram_object', { action: 'list', ...(query === undefined ? {} : { query }) }))
      assert.ok(Array.isArray(result.objects), `${name}：objects 不是数组`)
      if (typeof query === 'string' && query.trim() !== '') {
        // query 模式会按相似度过滤：对象结构仍应被容忍，total 必须反映全库。
        assert.equal(result.total, 1, `${name}：query 模式 total 应为 1，实际 ${result.total}`)
        assert.ok(result.count <= 1, `${name}：query 模式最多回 1 个对象，实际 ${result.count}`)
      } else {
        assert.equal(result.objects.length, 1, `${name}：全量列时对象应仍在清单里，实际 ${result.objects.length}`)
        assert.equal(result.objects[0].id, row.id, `${name}：对象 id 被改坏：${JSON.stringify(result.objects[0])}`)
      }
    }
  }
})

check('2-b 坏行（非 JSON / 数组 / null / 字符串行）→ 明确「对象库损坏」，不抛裸 TypeError', () => {
  const valid = { id: 'ob_b0000001', object: '好行', at: AT, chains: [chainOf([stepOf()])] }
  const badLines = [
    ['非 JSON', '{not json'],
    ['数组', '[]'],
    ['null', 'null'],
    ['字符串', '"x"'],
  ]
  for (const [name, line] of badLines) {
    const dir = newDir('struct-badline')
    writeObjectStore(dir, [valid])
    fs.appendFileSync(objectsFile(dir), `${line}\n`, 'utf8')
    const call = makeTools(dir)
    const before = snapshotFiles(dir)
    try {
      call('engram_object', { action: 'list', query: '坏行' })
      assert.fail(`坏行（${name}）应报错，实际正常返回`)
    } catch (error) {
      const type = error && error.constructor ? error.constructor.name : typeof error
      const message = error && error.message ? error.message : String(error)
      assert.equal(type, 'Error', `坏行（${name}）应报明确定义的 Error，实际 ${type}: ${message}`)
      assert.match(message, /对象库损坏/u, `坏行（${name}）报错应说明「对象库损坏」，实际：${message}`)
    }
    assert.deepEqual(diffSnapshots(before, snapshotFiles(dir)), [], `坏行（${name}）只读查询不应写盘`)
  }
})

check('[缺陷] 2-c branches 数组含 null → list query 不得抛裸 TypeError（跳过非法分支或报明确坏库）', () => {
  const dir = newDir('struct-nullbranch')
  writeObjectStore(dir, [{ id: 'ob_n0000001', object: '空分支对象', at: AT, chains: [chainOf([stepOf({ branches: [null] })])] }])
  const call = makeTools(dir)
  for (const query of [undefined, '分支', null]) {
    const label = `branches:[null] / query=${query === undefined ? '(none)' : String(query)}`
    const outcome = assertControlled(label, () => call('engram_object', { action: 'list', ...(query === undefined ? {} : { query }) }))
    if (outcome.result !== undefined) {
      assert.ok(Array.isArray(outcome.result.objects), `${label}：objects 不是数组`)
    }
  }
})

check('2-d 分支嵌套 300 层的损坏库：list query 不崩，仍能返回对象', () => {
  const dir = newDir('struct-deep300')
  fs.writeFileSync(objectsFile(dir), `${deepBranchRow(300)}\n`, 'utf8')
  const call = makeTools(dir)
  for (const query of [undefined, '深分支', null]) {
    const label = `嵌套 300 层 / query=${query === undefined ? '(none)' : String(query)}`
    const { result } = assertControlled(label, () => call('engram_object', { action: 'list', ...(query === undefined ? {} : { query }) }))
    assert.ok(Array.isArray(result.objects), `${label}：objects 不是数组`)
    if (typeof query === 'string' && query.trim() !== '') assert.equal(result.total, 1, `${label}：total 应为 1，实际 ${result.total}`)
    else assert.equal(result.objects.length, 1, `${label}：对象应仍在清单里，实际 ${result.objects.length}`)
  }
})

check('[缺陷] 2-e 分支嵌套 4000 层（损坏库，远超 MAX_BRANCH_DEPTH=3）→ list query 不得栈溢出', () => {
  const dir = newDir('struct-deep4000')
  fs.writeFileSync(objectsFile(dir), `${deepBranchRow(4000)}\n`, 'utf8')
  const call = makeTools(dir)
  for (const query of [undefined, '深分支', null]) {
    const label = `嵌套 4000 层 / query=${query === undefined ? '(none)' : String(query)}`
    const outcome = assertControlled(label, () => call('engram_object', { action: 'list', ...(query === undefined ? {} : { query }) }))
    if (outcome.result !== undefined) {
      assert.ok(Array.isArray(outcome.result.objects), `${label}：objects 不是数组`)
      if (typeof query === 'string' && query.trim() !== '') assert.equal(outcome.result.total, 1, `${label}：total 应为 1，实际 ${outcome.result.total}`)
      else assert.equal(outcome.result.objects.length, 1, `${label}：对象应仍在清单里，实际 ${outcome.result.objects.length}`)
    }
  }
})

/* ------------------------------------------------------------------ */
/* 3. 性能                                                              */
/* ------------------------------------------------------------------ */

function writePerfStore(dir) {
  const rows = []
  for (let index = 0; index < 200; index += 1) {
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

check('[缺陷] 3-b 200 对象 × 10 万字符 query < 1s', () => {
  const dir = newDir('perf-huge')
  const rows = writePerfStore(dir)
  const call = makeTools(dir)
  const measured = timeOf(() => call('engram_object', { action: 'list', query: makeBigCjkQuery() }))
  assert.equal(measured.value.total, rows.length, `200 对象 × 10 万字符 query：total 应为 ${rows.length}，实际 ${measured.value.total}`)
  assert.ok(
    measured.ms < 1000,
    `200 对象 × 10 万字符 query 实测 ${measured.ms.toFixed(0)}ms ≥ 1s（每个候选都重算 query 的 token/bigram 签名，成本随 query 长度放大）`,
  )
})

/* ------------------------------------------------------------------ */
/* 4. 提示段预算                                                        */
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

const HINT_PENDING = {
  ...HINT_ROW_DEFAULTS,
  id: 'ex_hint_pending',
  intent: '修复表情 😀😀 的输出',
  action: '调整 emoji 管道 → 回归验证 😀',
  family: '改代码',
  verdict: 'pending',
  registeredAt: '2026-11-09T00:00:00.000Z',
  ts: '2026-11-09T00:00:00.000Z',
}

function seedHintExperience(dir, row) {
  const store = readStore(dir)
  store.experiences.push({ ...HINT_ROW_DEFAULTS, ...row })
  writeStore(dir, store)
  clearStoreReadCache(dir)
}

function removeHintExperience(dir, id) {
  const store = readStore(dir)
  store.experiences = store.experiences.filter((row) => row.id !== id)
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
  // 技能组（含 emoji 组名，逼出「按码点截断」的边界）。
  for (const group of ['😀组', 'ai-base-tools', '动画']) {
    const skillDir = path.join(dir, 'skills', group, 'skill')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: skill\ndescription: x\n---\nbody\n', 'utf8')
  }
  return dir
}

check('4-a 提示段矩阵（hintSlimChars 80/160/360/1400 × pending 有/无 × 技能有/无）：不超 cap、不折行、不劈代理对、仍含 engram_object', () => {
  const dir = hintFixture()
  for (const pending of [false, true]) {
    if (pending) seedHintExperience(dir, HINT_PENDING)
    for (const hintSlimChars of [80, 160, 360, 1400]) {
      for (const hintSkills of [false, true]) {
        const text = renderHintSlim({ dataDir: dir, hintSlimChars, hintSkills }, 1400)
        const label = `pending=${pending} hintSlimChars=${hintSlimChars} hintSkills=${hintSkills}`
        assert.equal(loneSurrogateOffsets(text).length, 0, `${label}：提示段出现孤立代理项（位置 ${JSON.stringify(loneSurrogateOffsets(text))}）：${JSON.stringify(text.slice(-12))}`)
        assert.ok(text.length <= 1400, `${label}：超过硬 cap 1400，实际 ${text.length}`)
        assert.equal(text.includes('\r'), false, `${label}：提示段混入 CR`)
        assert.equal(/[\u2028\u2029]/u.test(text), false, `${label}：提示段混入 U+2028/U+2029 折行符`)
        const lines = text.split('\n')
        assert.ok(lines.length <= 4, `${label}：提示段行数应 ≤4（固定/待判定/技能/族），实际 ${lines.length}：${JSON.stringify(lines.map((line) => line.slice(0, 20)))}`)
        assert.equal(text.endsWith('\n'), false, `${label}：提示段不应以换行结尾`)
        assert.ok(text.includes('engram_object'), `${label}：0.41 提示段丢了 engram_object 指引：${JSON.stringify(text)}`)
        assert.ok(lines[0].includes('多步任务用 engram_object'), `${label}：固定行缺「多步任务用 engram_object」：${JSON.stringify(lines[0])}`)
        assert.equal(lines.some((line) => line.startsWith('待判定')), pending, `${label}：待判定行应${pending ? '' : '不'}存在`)
        if (hintSkills === false) assert.equal(text.includes('技能：'), false, `${label}：hintSkills=false 仍出现技能行`)
        if (hintSkills === true && hintSlimChars >= 360) assert.ok(text.includes('技能：'), `${label}：预算足够时应列技能组`)
        if (hintSlimChars >= 360) assert.ok(text.includes('经验族 '), `${label}：预算足够时应列经验族目录`)
        if (hintSlimChars === 80) {
          assert.equal(text.includes('技能：'), false, `${label}：软上限 80 时不应再挤索引行（技能行）`)
          assert.equal(text.includes('经验族 '), false, `${label}：软上限 80 时不应再挤索引行（经验族行）`)
        }
        // 软预算只作用于索引行：固定指引行不可裁，输出不得超过 max(配置软上限, 固定部分)。
        const pendingLine = lines.find((line) => line.startsWith('待判定'))
        const fixedLength = lines[0].length + (pendingLine === undefined ? 0 : pendingLine.length + 1)
        assert.ok(
          text.length <= Math.max(hintSlimChars + 1, fixedLength),
          `${label}：超软上限（配置 ${hintSlimChars}）：实际 ${text.length}，下限 ${Math.max(hintSlimChars + 1, fixedLength)}`,
        )
      }
    }
    if (pending) removeHintExperience(dir, HINT_PENDING.id)
  }
})

check('4-b 硬 cap 截断（80/120/160/200/480/1400）：不超 cap、不劈代理对（cap 可能落在 emoji 中间）', () => {
  const dir = hintFixture()
  seedHintExperience(dir, HINT_PENDING)
  for (const cap of [80, 120, 160, 200, 480, 1400]) {
    const text = renderHintSlim({ dataDir: dir, hintSlimChars: 1400, hintSkills: true }, cap)
    assert.ok(text.length <= cap, `maxCharacters=${cap} 时提示段 ${text.length} 字符超硬 cap`)
    assert.equal(loneSurrogateOffsets(text).length, 0, `maxCharacters=${cap}：出现孤立代理项：${JSON.stringify(text.slice(-12))}`)
  }
})

/* ------------------------------------------------------------------ */
/* 5. 并发：两子进程同时 create + list query + engram_record               */
/* ------------------------------------------------------------------ */

const WORKER_SOURCE = `
import path from 'node:path'
const { buildTools } = await import(process.env.ENGRAM_TOOLS_URL)
const dataDir = process.env.ENGRAM_DATA
const role = process.env.ENGRAM_ROLE
const round = Number(process.env.ENGRAM_ROUND || '0')
const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
const call = (name, args = {}) => {
  const tool = tools.find((item) => item.name === name)
  if (tool === undefined) throw new Error('missing tool ' + name)
  return tool.execute(args)
}
const out = { role, round, created: [], records: [], listed: [] }
for (let index = 0; index < 4; index += 1) {
  const receipt = call('engram_object', {
    action: 'create',
    object: '并发对象-' + role + '-r' + round + '-' + index,
    chain: [
      { family: '跑测试', note: '并发 ' + role + ' 第 ' + index + ' 个对象' },
      { family: '改代码' },
    ],
  })
  if (receipt === null || typeof receipt !== 'object' || typeof receipt.id !== 'string' || receipt.id === '') {
    throw new Error('create failed: ' + JSON.stringify(receipt))
  }
  out.created.push(receipt.id)
  const listed = call('engram_object', { action: 'list', query: '并发对象' })
  out.listed.push(Array.isArray(listed.objects) ? listed.objects.length : -1)
  const record = call('engram_record', {
    intent: '并发记录 健壮性 ' + role + ' r' + round + '-' + index,
    action: '跑测试 → 修代码 ' + role + ' r' + round + '-' + index,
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

await checkAsync('5 并发：两子进程同时 engram_object create + list query + engram_record（2 轮）不丢不重、objects.jsonl 不坏、无锁残留', async () => {
  const dir = newDir('concurrent')
  ensureDefaultTypes(dir)
  const worker = path.join(dir, '_iter-041-r1-worker.mjs')
  fs.writeFileSync(worker, WORKER_SOURCE, 'utf8')
  const toolsUrl = pathToFileURL(path.join(projectRoot, 'kernel', 'tools.js')).href
  const call = makeTools(dir)
  const rounds = 2
  const perProcess = 4

  for (let round = 0; round < rounds; round += 1) {
    const baseEnv = { ENGRAM_TOOLS_URL: toolsUrl, ENGRAM_DATA: dir, ENGRAM_ROUND: String(round) }
    const [left, right] = await Promise.all([
      spawnWorker(worker, { ...baseEnv, ENGRAM_ROLE: 'A' }),
      spawnWorker(worker, { ...baseEnv, ENGRAM_ROLE: 'B' }),
    ])
    for (const [name, outcome] of [['A', left], ['B', right]]) {
      assert.equal(outcome.code, 0, `第 ${round + 1} 轮 ${name} 子进程退出码 ${outcome.code}：${outcome.stderr}`)
      assert.equal(outcome.stderr.trim(), '', `第 ${round + 1} 轮 ${name} 子进程 stderr 非空：${outcome.stderr}`)
      const payload = JSON.parse(outcome.stdout.trim().split('\n').pop())
      assert.equal(payload.created.length, perProcess, `第 ${round + 1} 轮 ${name}：应创建 ${perProcess} 个对象，实际 ${payload.created.length}`)
      assert.equal(payload.records.length, perProcess, `第 ${round + 1} 轮 ${name}：应记录 ${perProcess} 条经验，实际 ${payload.records.length}`)
    }

    const expected = (round + 1) * 2 * perProcess
    const text = fs.readFileSync(objectsFile(dir), 'utf8')
    assert.ok(text.endsWith('\n'), `第 ${round + 1} 轮后 objects.jsonl 应以换行结尾`)
    const lines = text.split('\n').filter((line) => line.trim() !== '')
    assert.equal(lines.length, expected, `第 ${round + 1} 轮后 objects.jsonl 应有 ${expected} 行，实际 ${lines.length}`)
    for (const [index, line] of lines.entries()) {
      let row = null
      try { row = JSON.parse(line) } catch (error) {
        assert.fail(`第 ${round + 1} 轮后 objects.jsonl 第 ${index + 1} 行不是合法 JSON：${error && error.message ? error.message : error}`)
      }
      assert.ok(row !== null && typeof row === 'object' && !Array.isArray(row), `第 ${round + 1} 轮后 objects.jsonl 第 ${index + 1} 行不是对象`)
    }

    const registry = readFamilyRegistry(dir)
    const names = registry.map((entry) => entry.name)
    assert.equal(new Set(names).size, names.length, `第 ${round + 1} 轮后 families.json 出现重复族名：${JSON.stringify(names)}`)
    assert.deepEqual([...new Set(names)].sort(), ['改代码', '跑测试'].sort(), `第 ${round + 1} 轮后族注册表应只有 跑测试/改代码，实际 ${JSON.stringify(names)}`)

    const rows = readObjects(dir)
    assert.equal(rows.length, expected, `第 ${round + 1} 轮后对象应有 ${expected} 个，实际 ${rows.length}（并发丢更新）`)
    assert.equal(new Set(rows.map((row) => row.id)).size, expected, `第 ${round + 1} 轮后对象 id 重复：${JSON.stringify(rows.map((row) => row.id))}`)
    for (const row of rows) {
      assert.match(row.id, /^ob_[0-9a-f]{8}$/u, `对象 id 形状不对：${row.id}`)
      assert.ok(row.object.startsWith('并发对象-'), `对象名被破坏：${row.object}`)
      assert.equal(row.chains.length, 1, `对象「${row.object}」应只有 1 条链，实际 ${row.chains.length}`)
      assert.equal(row.chains[0].steps.length, 2, `对象「${row.object}」首链应有 2 步，实际 ${row.chains[0].steps?.length}`)
      for (const step of row.chains[0].steps) {
        const ref = resolveFamilyRef(registry, step.familyId)
        assert.ok(ref !== null, `对象「${row.object}」的步引用了未登记族 id：${step.familyId}`)
      }
      assert.ok(String(row.chains[0].steps[0].note || '').includes('并发'), `对象「${row.object}」的 note 被破坏：${JSON.stringify(row.chains[0].steps[0])}`)
    }

    clearStoreReadCache(dir)
    const experiences = readStore(dir).experiences
    assert.equal(experiences.length, expected, `第 ${round + 1} 轮后经验应有 ${expected} 条，实际 ${experiences.length}（并发丢更新）`)
    assert.equal(new Set(experiences.map((row) => row.id)).size, expected, `第 ${round + 1} 轮后经验 id 重复`)
    for (const row of experiences) {
      assert.equal(row.family, '跑测试', `并发记录族被破坏：${JSON.stringify({ id: row.id, family: row.family })}`)
      assert.ok(String(row.intent).includes('并发记录'), `并发记录 intent 被破坏：${JSON.stringify(row.intent)}`)
    }

    // 并发之后 list query 仍可用：total 反映全部对象，且每次 ≤5。
    const listed = call('engram_object', { action: 'list', query: '并发对象' })
    assert.equal(listed.total, expected, `第 ${round + 1} 轮后 list query total 应为 ${expected}，实际 ${listed.total}`)
    assert.ok(listed.count > 0 && listed.count <= 5, `第 ${round + 1} 轮后 list query count 应在 1..5，实际 ${listed.count}`)
    assertScoredShape(listed, `第 ${round + 1} 轮后并发 list query`)
  }

  assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), false, '并发结束后残留写锁目录')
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
