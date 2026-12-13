/**
 * 0.41 · 第二轮白盒测试（W41-2）：对象搜索 query 截断 / 签名只算一次 / 损坏对象容忍
 *                       / 常用分支提示 / 提示段预算 / 对象不进召回
 *
 * 覆盖任务书 1–4（复验 0.41 已落地口径）：
 *  1) `engram_object list query`：query 截 200 码点（按码点、不劈代理对）、签名只算一次
 *     （200 对象 × 10 万 query < 1s）、空串=全量、score>0 过滤、top-5、score 降序；
 *  2) 损坏对象容忍：`branches` 含 null、步为 null、分支嵌套 4000 层 → list（带/不带 query）
 *     不抛裸 TypeError / RangeError（容忍，或报明确坏库 Error），且 list 只读；
 *  3) walkBranches / promotionHints 对损坏分支跳过：null/标量分支不计数、不产生幻影提示，
 *     4000 层嵌套不爆栈；list 的 hints 不崩；
 *  4) 提示段仍 ≤160 含 engram_object/verdicts/不必每轮/流水账；对象不进 engram_recall。
 *
 * 另外「挖新洞」：同一份损坏对象库在 show / engram_family delete / chainReferences 路径上
 * 是否同样设防（标 [新洞] 的用例断言的是应有行为，失败即代表实现仍抛裸 TypeError/RangeError）。
 *
 * 纪律：只读源码；只写本文件；所有夹具在 os.tmpdir()（fs.mkdtempSync），绝不碰真实库
 * C:\Users\yh\WorkDeepSeek\.exp；不 push / 安装 / 重启。
 *
 * Run: node kernel/tests/iter-041-w2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'
import {
  MAX_BRANCH_DEPTH,
  OBJECTS_FILE,
  PROMOTE_MIN,
  PROMOTE_WINDOW,
  chainReferences,
  promotionHints,
  readObjects,
} from '../objects.js'
import { readStore, renderHint, renderHintSlim } from '../store.js'
import { resetTagOverridesForTests } from '../tag-registry.js'

/* ------------------------------------------------------------------ */
/* 断言框架                                                            */
/* ------------------------------------------------------------------ */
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
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

/** 只接受「明确报错」：抛 TypeError / RangeError 一律判失败（裸内部异常）。 */
function assertNoBareError(label, fn) {
  try {
    return { result: fn() }
  } catch (error) {
    const name = error && error.constructor ? error.constructor.name : typeof error
    const message = error && error.message ? error.message : String(error)
    assert.ok(
      name !== 'TypeError' && name !== 'RangeError',
      `${label}：抛了裸 ${name}：${message}（预期容忍损坏结构，或报明确的坏库/超层 Error）`,
    )
    return { error }
  }
}

function countOf(text, needle) {
  return String(text).split(needle).length - 1
}

function timeOf(fn) {
  const started = process.hrtime.bigint()
  const value = fn()
  return { value, ms: Number(process.hrtime.bigint() - started) / 1e6 }
}

/** 300 个 emoji / 100k CJK 之类的最坏形态都由这里造。 */
function makeBigCjkQuery(length = 100000) {
  const unit = Array.from({ length: 20000 }, (_, index) => String.fromCharCode(0x4e00 + index)).join('')
  return unit.repeat(Math.ceil(length / unit.length)).slice(0, length)
}

/** 孤立代理项（按 UTF-16 码元扫，测试「截断不劈代理对」）。 */
function loneSurrogateOffsets(text) {
  const value = String(text)
  const out = []
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index += 1
      else out.push(index)
    } else if (code >= 0xdc00 && code <= 0xdfff) out.push(index)
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 夹具                                                                */
/* ------------------------------------------------------------------ */
const REAL_EXP = path.join(os.homedir(), 'WorkDeepSeek', '.exp')
const temps = []

function newDir(tag) {
  // 词表覆盖是进程级单例：每个夹具回到内建词，避免方向标签串味。
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-041-w2-${tag}-`))
  const resolved = path.resolve(dir)
  assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep), `夹具越界（不在 tmp）：${resolved}`)
  assert.ok(!resolved.startsWith(path.resolve(REAL_EXP)), `夹具越界（撞真实库）：${resolved}`)
  temps.push(dir)
  return dir
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool !== undefined, `工具不存在：${name}`)
    return tool.execute(args)
  }
}

const FAMILY_A = 'fm_aaaaaaaa'
const FAMILY_B = 'fm_bbbbbbbb'
const AT = '2026-11-01T00:00:00.000Z'

const chainOf = (steps, note) => ({ at: AT, ...(note === undefined ? {} : { note }), steps })
const stepOf = (overrides = {}) => ({ familyId: FAMILY_A, ...overrides })

/** 直接写 families.json + objects.jsonl（不经写路径，用来造损坏库 / 性能库）。 */
function writeRawStore(dir, { rows = [], rawLines = [] } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'families.json'),
    `${JSON.stringify({
      families: [
        { id: FAMILY_A, name: '跑测试', aliases: [] },
        { id: FAMILY_B, name: '改代码', aliases: [] },
      ],
    }, null, 2)}\n`,
    'utf8',
  )
  const lines = [...rows.map((row) => JSON.stringify(row)), ...rawLines]
  fs.writeFileSync(path.join(dir, OBJECTS_FILE), `${lines.join('\n')}\n`, 'utf8')
}

/** 4000 层损坏对象：主干 1 步 → 深度 depth 的嵌套分支，直接拼 JSON 文本（不经过写路径）。 */
function deepObjectRow(depth, { id = 'ob_deep0001', object = '深分支对象' } = {}) {
  const head = `{"id":"${id}","object":"${object}","at":"${AT}","chains":[{"at":"${AT}","steps":[`
  const mid = `{"familyId":"${FAMILY_B}","branches":[{"when":"第 N 层：节点报错","steps":[`
  const tail = `{"familyId":"${FAMILY_A}"}${']}]}'.repeat(depth)}]}]}`
  return head + mid.repeat(depth) + tail
}

/* 损坏对象库夹具（5 条）：null 分支 / null 步 / 4000 层嵌套 / 可用分支 + 垃圾分支 / 只有垃圾分支。 */
function corruptRows() {
  const nullBranch = {
    id: 'ob_n0000001',
    object: '空分支对象',
    at: AT,
    chains: [chainOf([stepOf({
      outcome: 'failed',
      branches: [null, 42, 'x', { when: '真实意外', steps: [null, stepOf()] }],
    })])],
  }
  const nullStep = {
    id: 'ob_n0000002',
    object: '空步对象',
    at: AT,
    chains: [chainOf([null, 7, stepOf({ direction: '回归断言' })])],
  }
  const mixedBranches = {
    id: 'ob_n0000003',
    object: '常用分支对象',
    at: AT,
    chains: [1, 2, 3].map(() => chainOf([stepOf({
      outcome: 'failed',
      branches: [null, 42, 'x', { when: '依赖没装', steps: [null, stepOf({ familyId: FAMILY_B })] }],
    })])),
  }
  const garbageOnly = {
    id: 'ob_n0000004',
    object: '全垃圾分支对象',
    at: AT,
    chains: [1, 2, 3].map(() => chainOf([stepOf({ outcome: 'failed', branches: [null, 42, 'x'] })])),
  }
  return { nullBranch, nullStep, mixedBranches, garbageOnly }
}

/* ------------------------------------------------------------------ */
/* 主夹具：3 个族 + 2 个方向 + 5 个对象（名字/方向/note/族名四路可搜）  */
/* ------------------------------------------------------------------ */
const mainDir = newDir('main')
ensureDefaultTypes(mainDir)
const mainTool = makeTools(mainDir)

for (const family of ['写断言', '跑测试', '改代码']) {
  mainTool('engram_family', { action: 'create', family })
}
// 方向标签只能挂到已有经验上（engram_type label 的工具形态），先记锚点经验再登记。
const anchor = mainTool('engram_record', {
  intent: '给插件按宿主契约写断言',
  action: '按宿主契约写断言并跑绿',
  outcome: 'success',
  family: '写断言',
  typeName: '开发',
})
assert.match(String(anchor.id || ''), /^ex_/u, `锚点经验没落库：${JSON.stringify(anchor)}`)
for (const direction of ['契约断言', '回归断言']) {
  mainTool('engram_type', { action: 'label', id: anchor.id, labels: [direction], facet: 'direction', family: '写断言' })
}

const OBJ_NAME = '对象搜索命中主对象'   // 名字 + 方向 + note 都高相关
const OBJ_WEAK = '对象搜索命中弱对象'   // 只共享对象名前缀，排序应落后
const OBJ_NOTE = '补回归测试'           // note 是唯一强信号
const OBJ_DIR = '调整提示段'            // 方向「回归断言」参与匹配
const OBJ_FAM = '同步版本号'            // 族「跑测试」是唯一强信号

const createObject = (object, chain, extra = {}) => mainTool('engram_object', { action: 'create', object, chain, ...extra })
createObject(OBJ_NAME, [{ family: '写断言', direction: '契约断言', note: '给 list query 写命中排序断言' }])
createObject(OBJ_WEAK, [{ family: '改代码', note: '只改版式' }])
createObject(OBJ_NOTE, [{ family: '跑测试', note: '全量跑一遍再补断言' }])
createObject(OBJ_DIR, [{ family: '写断言', direction: '回归断言', note: '长度不能超' }])
createObject(OBJ_FAM, [{ family: '跑测试', note: '只看清单' }])

const BASE_TOTAL = 5
const namesOf = (out) => (out.objects || []).map((item) => item.object)

/** query 回执形态：action/total/query 截 200、count=条数、score>0、≤5、降序。 */
function assertQueryShape(out, { total, query }) {
  assert.equal(out.action, 'list', `回执 action 不对：${JSON.stringify(out).slice(0, 200)}`)
  assert.ok([...String(out.query)].length <= 200, `回执 query 应 ≤200 码点，实际 ${[...String(out.query)].length}`)
  assert.equal(out.query, Array.from(String(query).trim()).slice(0, 200).join(''), '回执 query 应是 trim 后截到 200 码点的值')
  assert.equal(out.total, total, `回执 total 应是库内对象数 ${total}，实际 ${out.total}`)
  assert.ok(Array.isArray(out.objects), '回执 objects 应是数组')
  assert.equal(out.count, out.objects.length, 'count 应等于返回条数')
  assert.ok(out.count <= 5, `query 结果最多 5 条，实际 ${out.count}`)
  for (const item of out.objects) {
    assert.equal(typeof item.score, 'number', `${item.object} 缺 score`)
    assert.ok(item.score > 0 && item.score <= 1, `${item.object} 的 score 应 0<score≤1，实际 ${item.score}`)
  }
  for (let index = 1; index < out.objects.length; index += 1) {
    assert.ok(
      out.objects[index - 1].score >= out.objects[index].score,
      `结果应按 score 降序：${out.objects.map((item) => item.score).join(' >= ')}`,
    )
  }
}

/* ------------------------------------------------------------------ */
/* 0. 隔离                                                             */
/* ------------------------------------------------------------------ */
check('0) 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(mainDir), '临时数据目录没创建')
  assert.ok(path.resolve(mainDir).startsWith(path.resolve(os.tmpdir()) + path.sep), `数据目录不在临时区：${mainDir}`)
  assert.notEqual(path.resolve(mainDir), path.resolve(REAL_EXP), '数据目录指向了真实库')
  assert.equal(readObjects(mainDir).length, BASE_TOTAL, `主夹具应有 ${BASE_TOTAL} 个对象`)
})

/* ------------------------------------------------------------------ */
/* 1. `engram_object list query`：全量 / 命中 / top-5 / 截断 / 签名一次    */
/* ------------------------------------------------------------------ */
check('1-a 不传 query 仍全量列：count=objects.length=5，不返回 query/score', () => {
  const out = mainTool('engram_object', { action: 'list' })
  assert.equal(out.action, 'list')
  assert.equal(out.count, BASE_TOTAL)
  assert.equal(out.objects.length, BASE_TOTAL)
  assert.deepEqual(new Set(namesOf(out)), new Set([OBJ_NAME, OBJ_WEAK, OBJ_NOTE, OBJ_DIR, OBJ_FAM]))
  assert.equal('query' in out, false, `全量分支不该有 query：${JSON.stringify(out.query)}`)
  for (const item of out.objects) assert.equal('score' in item, false, '全量分支不该带 score')
})

check('1-b query 空串 / 纯空白 = 全量（不算模糊搜）', () => {
  for (const query of ['', '   ', '\n\t ']) {
    const out = mainTool('engram_object', { action: 'list', query })
    assert.equal(out.count, BASE_TOTAL, `query=${JSON.stringify(query)} 应全量，实际 count=${out.count}`)
    assert.equal('query' in out, false, `query=${JSON.stringify(query)} 不该走模糊搜分支`)
  }
})

check('1-c query 命中对象名：主对象第一，共享前缀的弱对象也在，score 降序', () => {
  const out = mainTool('engram_object', { action: 'list', query: '对象搜索命中主对象' })
  assertQueryShape(out, { total: BASE_TOTAL, query: '对象搜索命中主对象' })
  const names = namesOf(out)
  assert.equal(names[0], OBJ_NAME, `名字最相关的应排第一，实际：${names.join('、')}`)
  assert.ok(names.includes(OBJ_WEAK), `共享前缀的 OBJ_WEAK 应命中，实际：${names.join('、')}`)
  const scoreOf = (name) => out.objects.find((item) => item.object === name).score
  assert.ok(scoreOf(OBJ_NAME) > scoreOf(OBJ_WEAK), '完全命中对象名应比只共享前缀分高')
})

check('1-d query 命中某一步的 note：全量跑一遍 → OBJ_NOTE 第一', () => {
  const out = mainTool('engram_object', { action: 'list', query: '全量跑一遍' })
  assertQueryShape(out, { total: BASE_TOTAL, query: '全量跑一遍' })
  assert.equal(namesOf(out)[0], OBJ_NOTE, `note 完全命中的应排第一，实际：${namesOf(out).join('、')}`)
})

check('1-e query 命中族名：跑测试 → 名字/note 都不含该词的 OBJ_FAM 也命中', () => {
  const out = mainTool('engram_object', { action: 'list', query: '跑测试' })
  assertQueryShape(out, { total: BASE_TOTAL, query: '跑测试' })
  assert.equal(OBJ_FAM.includes('跑测试'), false, 'OBJ_FAM 的对象名本身不含「跑测试」')
  assert.ok(namesOf(out).includes(OBJ_FAM), `族名「跑测试」没让 OBJ_FAM 命中：${namesOf(out).join('、')}`)
})

check('1-f query 命中某一步的方向：回归断言 → OBJ_DIR 第一', () => {
  const out = mainTool('engram_object', { action: 'list', query: '回归断言' })
  assertQueryShape(out, { total: BASE_TOTAL, query: '回归断言' })
  assert.equal(namesOf(out)[0], OBJ_DIR, `方向完全匹配的应排第一，实际：${namesOf(out).join('、')}`)
})

check('1-g 完全无关的 query 返回空数组但 total 仍是库内对象数（score>0 过滤生效）', () => {
  const out = mainTool('engram_object', { action: 'list', query: '龘靐齉爩' })
  assertQueryShape(out, { total: BASE_TOTAL, query: '龘靐齉爩' })
  assert.equal(out.count, 0)
  assert.deepEqual(out.objects, [])
})

// 7 个同前缀对象 → 全部命中时只回 top-5。
for (let index = 1; index <= 7; index += 1) {
  createObject(`批量搜索对象${index}`, [{ family: '改代码', note: '批量造的对象' }])
}
const BATCH_TOTAL = BASE_TOTAL + 7

check('1-h top-5 上限：7 个对象都命中时 count=5、score 降序、全是同前缀对象', () => {
  const out = mainTool('engram_object', { action: 'list', query: '批量搜索对象' })
  assertQueryShape(out, { total: BATCH_TOTAL, query: '批量搜索对象' })
  assert.equal(out.count, 5, `top-5 上限应只回 5 条，实际 ${out.count}`)
  for (const name of namesOf(out)) {
    assert.ok(name.startsWith('批量搜索对象'), `top-5 应全是高相关的批量对象，实际混入「${name}」`)
  }
  assert.equal(new Set(namesOf(out)).size, 5, '返回对象不应重复')
})

check('1-i 10 万 query 截到 200 码点：命中前缀、回执不撑爆、总数不改', () => {
  // 「长度不能超」只出现在 OBJ_DIR 的 note 里：前缀留在 200 码点内就应命中它。
  const longQuery = `长度不能超${'龘'.repeat(99995)}`
  const out = mainTool('engram_object', { action: 'list', query: longQuery })
  assertQueryShape(out, { total: BATCH_TOTAL, query: longQuery })
  assert.equal([...out.query].length, 200, `回执 query 应是 200 码点，实际 ${[...out.query].length}`)
  assert.equal(out.query, `长度不能超${'龘'.repeat(195)}`, '回执 query 应是 trim 后的前 200 码点')
  assert.ok(out.count >= 1, `前缀仍在 200 码点内，应至少命中 1 条：${namesOf(out).join('、')}`)
  assert.equal(namesOf(out)[0], OBJ_DIR, `note 完全命中的 OBJ_DIR 应排第一，实际：${namesOf(out).join('、')}`)
  assert.ok(JSON.stringify(out).length < 5000, `10 万 query 不该原样撑爆回执，实长 ${JSON.stringify(out).length}`)
})

check('1-j 200 码点之后的内容不参与匹配（截断发生在算签名之前）', () => {
  const tailQuery = `${'龘'.repeat(99990)}对象搜索`
  const out = mainTool('engram_object', { action: 'list', query: tailQuery })
  assertQueryShape(out, { total: BATCH_TOTAL, query: tailQuery })
  assert.equal(out.query, '龘'.repeat(200), '回执 query 应是前 200 码点')
  assert.equal(out.count, 0, `有意义的内容在 200 码点之后，应被截掉后 0 命中：${namesOf(out).join('、')}`)
})

check('1-k 按码点截断不劈代理对：300 个 emoji 的 query → 200 个完整 emoji、无孤立代理项', () => {
  const emojiQuery = '😀'.repeat(300)
  const out = mainTool('engram_object', { action: 'list', query: emojiQuery })
  assert.equal([...out.query].length, 200, `回执 query 应是 200 码点，实际 ${[...out.query].length}`)
  assert.equal(out.query, '😀'.repeat(200))
  assert.deepEqual(loneSurrogateOffsets(out.query), [], '截断点不该劈开代理对')
  assert.equal(out.total, BATCH_TOTAL)
  assert.equal(out.count, 0, '纯 emoji query 无 CJK/字母 token，应 0 命中')
})

check('1-l query 签名只算一次（源码白盒）：截断在前，wantSig 在逐对象 map 之外', () => {
  const source = fs.readFileSync(new URL('../tools.js', import.meta.url), 'utf8')
  const blockStart = source.indexOf('0.41：按关键词/任务描述模糊搜对象')
  const blockEnd = source.indexOf('result = { action, count: scored.length', blockStart)
  assert.ok(blockStart > 0 && blockEnd > blockStart, '抽不到 list query 代码块（0.41 标记 / 回执语句变了？）')
  const block = source.slice(blockStart, blockEnd)
  // 签名共两处：query 侧 wantSig（一次）+ 每个候选 haveSig（一次）；query 侧不得进 map。
  assert.equal(countOf(block, 'stateSignature('), 2, `list query 块里 stateSignature 应恰好 2 处，实际 ${countOf(block, 'stateSignature(')}`)
  assert.equal(countOf(block, 'tokenize(queryText)'), 1, `query tokenize 只该算一次，实际 ${countOf(block, 'tokenize(queryText)')}`)
  assert.equal(countOf(block, 'cjkBigrams(queryText'), 1, `query bigram 只该算一次，实际 ${countOf(block, 'cjkBigrams(queryText')}`)
  assert.equal(countOf(block, 'Array.from(args.query.trim()).slice(0, 200)'), 1, 'query 截 200 码点应只做一次')
  const truncAt = block.indexOf('Array.from(args.query.trim()).slice(0, 200)')
  const wantAt = block.indexOf('const wantSig')
  const mapAt = block.indexOf('.map((item) =>')
  const haveAt = block.indexOf('const haveSig')
  assert.ok(truncAt >= 0 && wantAt >= 0 && mapAt >= 0 && haveAt >= 0, 'query 签名/截断/逐对象 map 的锚点缺失')
  assert.ok(truncAt < wantAt, '应先截 200 码点再算 query 签名')
  assert.ok(wantAt < mapAt, 'query 签名应在逐对象 map 之外只算一次')
  assert.ok(mapAt < haveAt, '候选签名应只在逐对象 map 内算')
})

check('1-m list query 只读：objects.jsonl 字节不变', () => {
  const file = path.join(mainDir, OBJECTS_FILE)
  const before = fs.readFileSync(file, 'utf8')
  mainTool('engram_object', { action: 'list', query: '契约断言' })
  mainTool('engram_object', { action: 'list', query: '龘'.repeat(1000) })
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'list query 不该改写对象库')
})

// —— 性能夹具：200 个对象 × 10 万 query < 1s ——
const perfDir = newDir('perf')
writeRawStore(perfDir, {
  rows: Array.from({ length: 200 }, (_, index) => ({
    id: `ob_perf${String(index).padStart(4, '0')}`,
    object: `性能对象${index}`,
    at: AT,
    chains: [chainOf([
      stepOf({ direction: '回归断言', note: `第${index}个对象 跑测试 改代码 回归断言 定位问题` }),
      stepOf({ familyId: FAMILY_B, direction: '契约断言', note: '断言与回归 核对结果' }),
    ])],
  })),
})
const perfTool = makeTools(perfDir)
const bigQuery = makeBigCjkQuery(100000)

check('1-n 200 对象 × 10 万 query < 1s（3 次取最快），回执 query 仍截 200', () => {
  const samples = []
  let last = null
  for (let index = 0; index < 3; index += 1) {
    const measured = timeOf(() => perfTool('engram_object', { action: 'list', query: bigQuery }))
    samples.push(measured.ms)
    last = measured.value
  }
  assert.equal(last.total, 200, `200 对象 × 10 万 query：total 应为 200，实际 ${last.total}`)
  assertQueryShape(last, { total: 200, query: bigQuery })
  const best = Math.min(...samples)
  assert.ok(best < 1000, `200 对象 × 10 万 query 最快 ${best.toFixed(0)}ms ≥ 1s（query 签名若逐对象重算会随长度放大）`)
})

/* ------------------------------------------------------------------ */
/* 2. 损坏对象容忍：null 分支 / null 步 / 4000 层嵌套                    */
/* ------------------------------------------------------------------ */
const corruptDir = newDir('corrupt')
const corrupt = corruptRows()
writeRawStore(corruptDir, { rows: Object.values(corrupt), rawLines: [deepObjectRow(4000)] })
const corruptTool = makeTools(corruptDir)
const CORRUPT_TOTAL = 5

check('2-a 前置：损坏对象库 5 行（含 4000 层嵌套），readObjects 读得回', () => {
  assert.equal(readObjects(corruptDir).length, CORRUPT_TOTAL)
  assert.equal(MAX_BRANCH_DEPTH, 3, 'MAX_BRANCH_DEPTH 口径变了？损坏库远超它')
})

check('2-b branches 含 null / 步为 null / 4000 层嵌套 → list（不带 query）不抛裸 TypeError/RangeError，全量仍列出', () => {
  const before = fs.readFileSync(path.join(corruptDir, OBJECTS_FILE), 'utf8')
  const outcome = assertNoBareError('list（不带 query，损坏库）', () => corruptTool('engram_object', { action: 'list' }))
  assert.ok(outcome.result !== undefined, 'list 既没返回也没报明确坏库 Error')
  const out = outcome.result
  assert.equal(out.count, CORRUPT_TOTAL, `损坏库全量应列出 ${CORRUPT_TOTAL} 条，实际 ${out.count}`)
  assert.equal(out.objects.length, CORRUPT_TOTAL)
  const names = namesOf(out)
  for (const expected of ['空分支对象', '空步对象', '深分支对象', '常用分支对象', '全垃圾分支对象']) {
    assert.ok(names.includes(expected), `全量清单漏了「${expected}」：${names.join('、')}`)
  }
  for (const item of out.objects) {
    assert.equal(typeof item.chains, 'number', `${item.object} 的 chains 应是数字`)
    assert.ok(Array.isArray(item.families), `${item.object} 的 families 应是数组`)
  }
  assert.equal(fs.readFileSync(path.join(corruptDir, OBJECTS_FILE), 'utf8'), before, 'list 只读，不该改写损坏库')
})

check('2-c branches 含 null / 步为 null / 4000 层嵌套 → list（带 query）不抛裸 TypeError/RangeError，total 反映全库', () => {
  const outcome = assertNoBareError('list（带 query，损坏库）', () => corruptTool('engram_object', { action: 'list', query: '空分支对象' }))
  assert.ok(outcome.result !== undefined, 'list query 既没返回也没报明确坏库 Error')
  const out = outcome.result
  assert.equal(out.total, CORRUPT_TOTAL, `损坏库 query 模式的 total 应反映全库 ${CORRUPT_TOTAL}，实际 ${out.total}`)
  assert.equal(out.count, out.objects.length)
  assert.ok(out.count <= 5)
  for (const item of out.objects) assert.ok(item.score > 0, `${item.object} 的 score 应 >0`)
  assert.ok(namesOf(out).includes('空分支对象'), `query 应仍能命中损坏库里的对象：${namesOf(out).join('、')}`)
})

check('2-d 4000 层嵌套：list（带/不带 query）都不栈溢出，深分支对象仍在清单里', () => {
  for (const query of [undefined, '深分支对象']) {
    const label = `嵌套 4000 层 / query=${query === undefined ? '(none)' : query}`
    const outcome = assertNoBareError(label, () => corruptTool('engram_object', {
      action: 'list',
      ...(query === undefined ? {} : { query }),
    }))
    assert.ok(outcome.result !== undefined, `${label}：既没返回也没报明确坏库 Error`)
    const out = outcome.result
    if (query === undefined) {
      assert.equal(out.count, CORRUPT_TOTAL, `${label}：应列出 ${CORRUPT_TOTAL} 条，实际 ${out.count}`)
      assert.ok(namesOf(out).includes('深分支对象'), `${label}：深分支对象应在清单里`)
    } else {
      assert.equal(out.total, CORRUPT_TOTAL, `${label}：total 应为 ${CORRUPT_TOTAL}`)
      assert.ok(namesOf(out).includes('深分支对象'), `${label}：应命中深分支对象：${namesOf(out).join('、')}`)
    }
  }
})

/* ------------------------------------------------------------------ */
/* 3. walkBranches / promotionHints 对损坏分支跳过                      */
/* ------------------------------------------------------------------ */
check('3-a promotionHints 跳过 null/标量分支：全垃圾分支不产生幻影提示，混合分支只数合法分支', () => {
  const { mixedBranches, garbageOnly } = corruptRows()
  const garbageHints = assertNoBareError('promotionHints（只有 null/标量分支）', () => promotionHints(garbageOnly))
  assert.ok(garbageHints.result !== undefined, 'promotionHints 对垃圾分支既没返回也没报明确 Error')
  assert.deepEqual(garbageHints.result, [], `null/标量分支不该被计数成提示：${JSON.stringify(garbageHints.result)}`)

  const mixed = assertNoBareError('promotionHints（合法分支 + 损坏分支混合）', () => promotionHints(mixedBranches))
  assert.ok(mixed.result !== undefined, 'promotionHints 对混合分支既没返回也没报明确 Error')
  const hints = mixed.result
  assert.equal(hints.length, 1, `混合分支应只出 1 条提示，实际 ${hints.length}：${JSON.stringify(hints)}`)
  assert.equal(hints[0].reason, 'steps')
  assert.equal(hints[0].when, '依赖没装')
  assert.equal(hints[0].count, 3, `合法分支出现 3 次应 count=3，实际 ${hints[0].count}（null/标量分支被计数了？）`)
  assert.equal(hints[0].window, PROMOTE_WINDOW, 'window 应是 PROMOTE_WINDOW')
  assert.equal(hints[0].count >= PROMOTE_MIN, true)
  assert.equal(hints[0].places.length, 3, 'places 应与 count 一致')
  assert.deepEqual(hints[0].steps, [FAMILY_B], `promotionHints 的 steps 应是族 id：${JSON.stringify(hints[0].steps)}`)
})

check('3-b list 的 hints 只来自合法分支：常用分支对象 count=3，全垃圾分支对象无 hints', () => {
  const out = corruptTool('engram_object', { action: 'list' })
  const mixed = out.objects.find((item) => item.id === 'ob_n0000003')
  const garbage = out.objects.find((item) => item.id === 'ob_n0000004')
  assert.ok(mixed !== undefined && garbage !== undefined, '损坏库清单缺对象')
  assert.ok(Array.isArray(mixed.hints), `常用分支对象应有 hints：${JSON.stringify(mixed)}`)
  assert.equal(mixed.hints[0].count, 3, `list hints 的 count 应是 3，实际 ${mixed.hints[0].count}`)
  assert.equal(mixed.hints[0].when, '依赖没装')
  assert.deepEqual(mixed.hints[0].steps, ['改代码'], `list hints 的 steps 应解析成族名：${JSON.stringify(mixed.hints[0].steps)}`)
  assert.equal('hints' in garbage, false, `全垃圾分支对象不该出 hints：${JSON.stringify(garbage.hints)}`)
})

check('3-c promotionHints 对 4000 层嵌套：不爆栈、hints 计数有界且 places 与 count 一致', () => {
  const deep = JSON.parse(deepObjectRow(4000))
  const outcome = assertNoBareError('promotionHints（4000 层）', () => promotionHints(deep))
  assert.ok(outcome.result !== undefined, 'promotionHints 对 4000 层既没返回也没报明确 Error')
  const hints = outcome.result
  assert.ok(Array.isArray(hints) && hints.length >= 1, `4000 层应至少出 1 条提示，实际 ${JSON.stringify(hints).slice(0, 120)}`)
  for (const hint of hints) {
    assert.ok(Number.isFinite(hint.count), `hint.count 应是有限数：${hint.count}`)
    assert.ok(hint.count >= PROMOTE_MIN && hint.count < 1000, `4000 层计数应有界（深度上限挡住），实际 ${hint.count}`)
    assert.equal(hint.places.length, hint.count, 'places 应与 count 一致')
  }
})

/* ------------------------------------------------------------------ */
/* 4. 提示段 ≤160 + 对象不进 engram_recall                                */
/* ------------------------------------------------------------------ */
const hintDir = newDir('hint')
const hint = renderHintSlim({ dataDir: hintDir, hintSkills: false }, 160)
const guide = hint.split('\n').find((line) => line.includes('engram_recall'))

check('4-a 提示段指引行 ≤160 字，含 engram_object/verdicts/不必每轮/流水账', () => {
  assert.ok(guide !== undefined, `提示段应含 engram_recall，实际 ${JSON.stringify(hint)}`)
  assert.ok([...guide].length <= 160, `指引行应 ≤160 字，实际 ${[...guide].length}：${guide}`)
  for (const word of ['engram_object', 'verdicts', '不必每轮', '流水账']) {
    assert.ok(guide.includes(word), `提示段应含「${word}」，实际 ${JSON.stringify(guide)}`)
  }
  assert.ok([...hint].length <= 160, `空库提示段应 ≤160 字，实际 ${[...hint].length}`)
})

check('4-b renderHint 默认走瘦身档：同样 ≤160 字且含 engram_object/verdicts', () => {
  const out = renderHint({ dataDir: hintDir })
  assert.ok([...out].length <= 160, `默认提示段应 ≤160 字，实际 ${[...out].length}`)
  assert.ok(out.includes('engram_object'), `默认提示段缺 engram_object：${JSON.stringify(out)}`)
  assert.ok(out.includes('verdicts'), `默认提示段缺 verdicts：${JSON.stringify(out)}`)
})

const recallExperience = mainTool('engram_record', {
  intent: '给插件补回归断言并跑绿',
  action: '补回归断言后跑绿',
  outcome: 'success',
  family: '写断言',
  typeName: '开发',
})
assert.equal(recallExperience.action, 'added', `召回夹具经验没落库：${JSON.stringify(recallExperience)}`)

check('4-c 前置：对象库 12 行、经验库独立有行，两者物理分家', () => {
  assert.equal(readObjects(mainDir).length, BATCH_TOTAL)
  const store = readStore(mainDir)
  assert.ok(store.experiences.length >= 2, '经验库应至少有锚点 + 召回夹具')
  for (const row of store.experiences) {
    for (const name of [OBJ_NAME, OBJ_WEAK, OBJ_NOTE, OBJ_DIR, OBJ_FAM]) {
      assert.equal(String(row.intent).includes(name), false, `经验库不该混入对象名「${name}」`)
    }
  }
})

check('4-d engram_recall 不返回对象：无 objects/chains 字段、候选 id 全是 ex_、回执漏不出对象名/note/id', () => {
  for (const args of [
    { intent: '对象链的模糊搜索入口', limit: 8 },
    { intent: '对象链搜索入口', all: true, limit: 8 },
  ]) {
    const out = mainTool('engram_recall', args)
    assert.equal('objects' in out, false, `engram_recall 不该返回对象字段：${JSON.stringify(Object.keys(out))}`)
    assert.equal('chains' in out, false, 'engram_recall 回执不该有 chains')
    assert.ok(Array.isArray(out.candidates), 'candidates 应是数组')
    for (const candidate of out.candidates) {
      assert.match(String(candidate.id || ''), /^ex_/u, `候选应是经验行，实际 ${candidate.id}`)
      assert.equal('chains' in candidate, false, '经验候选不该带对象链')
    }
    const text = JSON.stringify(out)
    for (const name of [OBJ_NAME, OBJ_WEAK, OBJ_NOTE, OBJ_DIR, OBJ_FAM, '批量搜索对象1']) {
      assert.equal(text.includes(name), false, `engram_recall 回执漏出了对象名「${name}」`)
    }
    for (const note of ['给 list query 写命中排序断言', '全量跑一遍再补断言', '批量造的对象']) {
      assert.equal(text.includes(note), false, `engram_recall 回执漏出了对象步 note「${note}」`)
    }
    assert.equal(/ob_[0-9a-f]{8}/u.test(text), false, 'engram_recall 回执漏出了对象 id')
  }
})

/* ------------------------------------------------------------------ */
/* 5. [新洞] 同一份损坏库在 show / engram_family delete / chainReferences  */
/* ------------------------------------------------------------------ */
check('5-a [新洞] engram_object show 遇 branches:[null] → 不抛裸 TypeError（应跳过非法分支或报明确坏库 Error）', () => {
  const outcome = assertNoBareError('show（branches:[null]）', () => corruptTool('engram_object', { action: 'show', object: '空分支对象' }))
  if (outcome.result !== undefined) assert.equal(outcome.result.object, '空分支对象')
})

check('5-b [新洞] engram_object show 遇主干 steps:[null] → 不抛裸 TypeError', () => {
  const outcome = assertNoBareError('show（steps:[null]）', () => corruptTool('engram_object', { action: 'show', object: '空步对象' }))
  if (outcome.result !== undefined) assert.equal(outcome.result.object, '空步对象')
})

check('5-c [新洞] engram_object show 遇 4000 层嵌套 → 不抛 RangeError', () => {
  const outcome = assertNoBareError('show（4000 层）', () => corruptTool('engram_object', { action: 'show', object: '深分支对象' }))
  if (outcome.result !== undefined) assert.equal(outcome.result.object, '深分支对象')
})

check('5-d [新洞] engram_family delete 遇 null 分支对象 → 不抛裸 TypeError（应先跳过损坏分支再判引用）', () => {
  assertNoBareError('engram_family delete（库里有 branches:[null] / steps:[null]）', () => corruptTool('engram_family', { action: 'delete', family: '跑测试' }))
})

const deepOnlyDir = newDir('deep-only')
writeRawStore(deepOnlyDir, { rawLines: [deepObjectRow(4000, { id: 'ob_deep0002', object: '仅深分支对象' })] })
const deepOnlyTool = makeTools(deepOnlyDir)

check('5-e [新洞] engram_family delete 遇 4000 层嵌套对象链 → 不抛 RangeError（链引用扫描需深度上限）', () => {
  assertNoBareError('engram_family delete（库里只有 4000 层嵌套链）', () => deepOnlyTool('engram_family', { action: 'delete', family: '改代码' }))
})

check('5-f [新洞] chainReferences 直接调用遇 null 分支 / 4000 层嵌套 → 不抛裸 TypeError/RangeError', () => {
  const nullBranchObj = { id: 'ob_z0000001', object: '空分支', chains: [chainOf([stepOf({ outcome: 'failed', branches: [null] })])] }
  const nullOutcome = assertNoBareError('chainReferences（branches:[null]）', () => chainReferences([nullBranchObj], new Set([FAMILY_A])))
  if (nullOutcome.result !== undefined) assert.ok(Array.isArray(nullOutcome.result))

  const deepObj = JSON.parse(deepObjectRow(4000, { id: 'ob_z0000002', object: '深分支' }))
  const deepOutcome = assertNoBareError('chainReferences（4000 层）', () => chainReferences([deepObj], new Set([FAMILY_B])))
  if (deepOutcome.result !== undefined) assert.ok(Array.isArray(deepOutcome.result))
})

/* ------------------------------------------------------------------ */
/* 收尾                                                                */
/* ------------------------------------------------------------------ */
for (const dir of temps.splice(0)) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败不影响结论 */ }
}

console.log(`\nW41-2 白盒：${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
