/**
 * 0.38 第 5 轮 B5 黑盒：验「对外视图 / 契约」层（换新角度，不重复前 4 轮）。
 *
 * 前 4 轮黑盒分别在验：B1 记录链路/视图首版、B2 第 1 轮修复回归、B3 第 2 轮修复与冷启动、
 * B4 真实库形态（6 族/29 方向/召回/改名迁移）。本轮的**新角度**是只盯「控制台对外接口
 * 与文档契约」：GET /tag-registry、GET /objects、GET /experiences、GET /experience 的
 * 数据源形状，两种召回模式，五处非字符串族名错误契约，以及超长输入的回执体量。
 *
 * 覆盖（对应任务书 6 条）：
 *   1) GET /tag-registry 数据源：tagRegistryView / tagCatalog / registrySnapshot——
 *      facets 含 direction、required=[]、direction 组能列出带 family 的条目；
 *      标签选择器分组顺序 action/direction/topic/quality/other 稳定。
 *   2) GET /objects 数据源：objectView / readObjects——step 带 direction；
 *      改名后 show 解析到新族名；hints 的 steps 仍是族 id 列表。
 *   3) /experiences、/experience 行字段在 0.38 后仍完整（family/context 不丢）。
 *   4) engram_recall 两种模式：{family} 候选带 family+tags；{intent} 候选不变形。
 *   5) 错误契约：非字符串 family 在 record/object/label/recall/family 五处都可读。
 *   6) 回执体量：单条超长输入各接口回执 <2KB。
 *
 * 约束：只读代码；只写临时目录（mkdtemp），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 * 只用对外数据源/视图函数与工具接口（buildTools），不 import 内部实现细节。
 *
 * 运行：node kernel/tests/iter-038-r5-b5.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes, readStore, tagCatalog, tagRegistryView } from '../core.js'
import { registrySnapshot } from '../tag-registry.js'
import { readObjects, objectView, promotionHints } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'
import { listOf, detailOf } from '../../ui/data-source.js'

const RUN = 'node kernel/tests/iter-038-r5-b5.test.mjs'

let passed = 0
let failed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, error })
    console.log(`  FAIL ${name}`)
    console.log(`       repro: ${RUN}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

/** 超长输入的统一体量口径（与 r3/r4 健壮性轮一致：字符数 <2048，即任务书的 <2KB）。 */
const RECEIPT_LIMIT = 2048

function responseOf(fn) {
  try {
    return { kind: 'result', text: JSON.stringify(fn()) }
  } catch (error) {
    return { kind: 'error', text: String((error && error.message) || error) }
  }
}

function assertBounded(label, fn) {
  const response = responseOf(fn)
  assert.ok(
    response.text.length < RECEIPT_LIMIT,
    `${label} 的回执 ${response.text.length} 字符（${response.kind}），要求 <${RECEIPT_LIMIT}：${response.text.slice(0, 160)}…`,
  )
}

function errOf(fn) {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, error, message: String((error && error.message) || error) }
  }
}

/* ================================================================== */
/* 0. 夹具：3 个族 / 5 个方向 / 19 条经验（写断言 11 条 > 8 条）        */
/* ================================================================== */

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-038-r5-b5-'))
const SIZE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-038-r5-b5-size-'))
process.on('exit', () => {
  for (const target of [DIR, SIZE_DIR]) {
    try { fs.rmSync(target, { recursive: true, force: true }) } catch { /* 已清理 */ }
  }
})

ensureDefaultTypes(DIR)
const TOOLS = buildTools((definition) => definition, { dataDir: DIR, usageLog: false, autoBind: false })
function call(name, args = {}) {
  const tool = TOOLS.find((item) => item.name === name)
  assert.ok(tool, `工具不存在：${name}`)
  return tool.execute(args)
}

const FAMILY_SPEC = [
  { family: '写断言', directions: ['契约断言', '回归断言'] },
  { family: '定位问题', directions: ['最小复现', '日志回放'] },
  { family: '跑校验', directions: ['独立签发'] },
]
const ALL_DIRECTIONS = FAMILY_SPEC.flatMap((spec) => spec.directions)
const DIRECTION_FAMILY = new Map(FAMILY_SPEC.flatMap((spec) => spec.directions.map((tag) => [tag, spec.family])))
const seedIds = new Map()
const sampleRowIds = []

check('0.1 夹具：3 族 / 5 方向登记成功，写断言 11 条（>8，能走到排序分支）', () => {
  for (const spec of FAMILY_SPEC) {
    const created = call('engram_family', { action: 'create', family: spec.family })
    assert.equal(created.family, spec.family, `族「${spec.family}」没登记成功：${JSON.stringify(created)}`)
    const seed = call('engram_record', {
      intent: `给${spec.family}铺一条种子经验`,
      action: `按${spec.family}做法先做一轮并留证据`,
      outcome: 'success',
      family: spec.family,
      taskId: `b5-seed-${spec.family}`,
    })
    assert.equal(typeof seed.id, 'string', `族「${spec.family}」的种子经验没落库：${JSON.stringify(seed)}`)
    seedIds.set(spec.family, seed.id)
    const labeled = call('engram_type', { action: 'label', id: seed.id, labels: spec.directions, facet: 'direction', family: spec.family })
    for (const direction of spec.directions) {
      assert.ok((labeled.labels || []).includes(direction), `方向「${direction}」没登记：${JSON.stringify(labeled)}`)
    }
  }
  // 写断言 10 条（每方向 5 条）→ 族内 11 条；定位问题 4 条、跑校验 2 条。
  let serial = 0
  for (const spec of FAMILY_SPEC) {
    const copies = spec.family === '写断言' ? 10 : (spec.family === '定位问题' ? 4 : 2)
    for (let index = 0; index < copies; index += 1) {
      const direction = spec.directions[index % spec.directions.length]
      serial += 1
      const out = call('engram_record', {
        intent: `第${index + 1}轮给动画页补${direction}并核对差异`,
        action: `按${direction}核对第${index + 1}个动画页并修正一处差异`,
        outcome: 'success',
        family: spec.family,
        context: [direction],
        // 唯一 taskId：避免近似替换合并样本。
        taskId: `b5-${spec.family}-${index}`,
      })
      assert.equal(typeof out.id, 'string', `第 ${serial} 条样本没落库：${JSON.stringify(out)}`)
      sampleRowIds.push({ id: out.id, family: spec.family, direction })
    }
  }
  assert.equal(seedIds.size, 3)
  assert.equal(sampleRowIds.length, 16)
  const rows = readStore(DIR).experiences
  assert.equal(rows.length, 19, `夹具应有 19 条经验，实际 ${rows.length}`)
})

/* ================================================================== */
/* 1. GET /tag-registry 的数据源（tagRegistryView/tagCatalog/snapshot） */
/* ================================================================== */

check('1.1 /tag-registry：facets 含 direction，required=[]，emptyFacets=[]', () => {
  const view = tagRegistryView(readStore(DIR), { dataDir: DIR })
  assert.deepEqual(view.facets, ['action', 'direction', 'topic', 'quality'], `facets 顺序/内容不符：${JSON.stringify(view.facets)}`)
  assert.ok(view.facets.includes('direction'), `facets 应含 direction：${JSON.stringify(view.facets)}`)
  assert.deepEqual(view.required, [], `required 应为空数组（有族即动作已表达）：${JSON.stringify(view.required)}`)
  assert.deepEqual(view.emptyFacets, [], `required 为空时 emptyFacets 应为空：${JSON.stringify(view.emptyFacets)}`)
  assert.equal(view.maxCount, 8, `标签上限应为 8：${view.maxCount}`)
})

check('1.2 标签选择器分组顺序稳定：action/direction/topic/quality/other', () => {
  const view = tagRegistryView(readStore(DIR), { dataDir: DIR })
  assert.deepEqual(
    Object.keys(view.groups),
    ['action', 'direction', 'topic', 'quality', 'other'],
    `groups 分组顺序（即选择器分组顺序）不符：${JSON.stringify(Object.keys(view.groups))}`,
  )
  assert.deepEqual(
    Object.keys(view.labels),
    ['action', 'direction', 'topic', 'quality', 'other'],
    `面标签顺序不符：${JSON.stringify(Object.keys(view.labels))}`,
  )
})

check('1.3 registrySnapshot：direction 组每条都带 family 归属（与登记族一致）', () => {
  const snapshot = registrySnapshot()
  const entries = new Map((snapshot.groups.direction || []).map((item) => [item.name, item]))
  for (const direction of ALL_DIRECTIONS) {
    const entry = entries.get(direction)
    assert.ok(entry, `snapshot 的 direction 组缺方向「${direction}」`)
    assert.equal(entry.facet, 'direction', `「${direction}」的 facet 不是 direction：${JSON.stringify(entry)}`)
    assert.equal(entry.family, DIRECTION_FAMILY.get(direction), `「${direction}」的归属族错：${JSON.stringify(entry)}`)
  }
})

check('1.4 /tag-registry 的 direction 条目带 family（视图 + 词表目录）', () => {
  const view = tagRegistryView(readStore(DIR), { dataDir: DIR })
  const catalog = tagCatalog(readStore(DIR), { dataDir: DIR, limit: 200 })
  const problems = []
  for (const entry of view.groups.direction || []) {
    const expected = DIRECTION_FAMILY.get(entry.name)
    if (expected === undefined) continue
    if (entry.family !== expected) problems.push(`view「${entry.name}」family=${JSON.stringify(entry.family)}（应为 ${expected}）`)
  }
  for (const entry of catalog) {
    if (entry.facet !== 'direction') continue
    const expected = DIRECTION_FAMILY.get(entry.name)
    if (expected === undefined) continue
    if (entry.family !== expected) problems.push(`catalog「${entry.name}」family=${JSON.stringify(entry.family)}（应为 ${expected}）`)
  }
  assert.deepEqual(
    problems,
    [],
    `GET /tag-registry 的 direction 条目拿不到归属族（API.md 明确条目带 family 归属位）：${problems.slice(0, 6).join('；')}`,
  )
})

check('1.5 direction 组与 snapshot 方向集合一致，且不混入别面条目', () => {
  const view = tagRegistryView(readStore(DIR), { dataDir: DIR })
  const viewNames = (view.groups.direction || []).map((item) => item.name).sort()
  const expectedNames = ALL_DIRECTIONS.slice().sort()
  assert.deepEqual(viewNames, expectedNames, `direction 组应恰好列出已登记方向：${JSON.stringify(viewNames)}`)
  for (const entry of view.groups.direction) {
    assert.equal(entry.facet, 'direction', `direction 组混入非方向条目：${JSON.stringify(entry)}`)
  }
  const catalog = tagCatalog(readStore(DIR), { dataDir: DIR, limit: 200 })
  assert.equal(view.total, catalog.length, `view.total 应等于目录条数：${view.total} vs ${catalog.length}`)
})

/* ================================================================== */
/* 2. GET /objects 的数据源（objectView/readObjects/promotionHints）    */
/* ================================================================== */

const OBJECT_MAIN = '打磨 0.38 方向链路这件任务'
const OBJECT_HINT = '回放一次失败排查'
const MAIN_STEPS = [
  { family: '定位问题', direction: '最小复现', note: '先收窄到最小可复现' },
  { family: '写断言', direction: '契约断言', note: '按宿主契约写断言' },
]
let mainObjectId = ''

check('2.1 readObjects：落库 step 带 familyId + direction', () => {
  const made = call('engram_object', { action: 'create', object: OBJECT_MAIN, chain: MAIN_STEPS, note: '契约层样本' })
  assert.match(String(made.id), /^ob_/u, `对象没建出来：${JSON.stringify(made)}`)
  mainObjectId = made.id
  const raw = readObjects(DIR).find((row) => row.id === mainObjectId)
  assert.ok(raw, 'readObjects 找不到刚建的对象')
  const steps = raw.chains[0].steps
  assert.equal(steps.length, MAIN_STEPS.length)
  for (let index = 0; index < MAIN_STEPS.length; index += 1) {
    assert.match(String(steps[index].familyId), /^fm_[A-Za-z0-9_-]{4,32}$/u, `第 ${index + 1} 步应落族 id：${JSON.stringify(steps[index])}`)
    assert.equal(steps[index].direction, MAIN_STEPS[index].direction, `第 ${index + 1} 步方向没落库：${JSON.stringify(steps[index])}`)
  }
})

check('2.2 objectView：主干与分支的每个 step 都带 direction', () => {
  const made = call('engram_object', {
    action: 'create',
    object: OBJECT_HINT,
    chain: [
      { family: '定位问题', direction: '最小复现', note: '先收窄', outcome: 'failed' },
      { family: '跑校验', direction: '独立签发', note: '再独立校验' },
    ],
  })
  assert.match(String(made.id), /^ob_/u, `分支样本对象没建出来：${JSON.stringify(made)}`)
  for (let index = 0; index < 3; index += 1) {
    const branched = call('engram_object', {
      action: 'branch',
      object: made.id,
      chainIndex: 1,
      stepPath: [1],
      when: `报错信息不同（第 ${index + 1} 种）`,
      steps: [
        { family: '跑校验', direction: '独立签发' },
        { family: '写断言', direction: '契约断言' },
      ],
    })
    assert.equal(branched.branches, index + 1, `分支没挂上：${JSON.stringify(branched)}`)
  }
  const registry = readFamilyRegistry(DIR)
  const raw = readObjects(DIR).find((row) => row.id === made.id)
  const view = objectView(raw, registry)
  const chain = view.chains[0]
  assert.equal(chain.steps.length, 2)
  assert.equal(chain.steps[0].direction, '最小复现')
  assert.equal(chain.steps[1].direction, '独立签发')
  assert.equal(chain.steps[0].branches.length, 3)
  for (const branch of chain.steps[0].branches) {
    for (const step of branch.steps) {
      assert.ok(typeof step.direction === 'string' && step.direction !== '', `分支步骤缺 direction：${JSON.stringify(step)}`)
    }
  }
})

check('2.3 promotionHints：steps 仍是族 id 列表（不是族名）', () => {
  const raw = readObjects(DIR).find((row) => row.object === OBJECT_HINT)
  assert.ok(raw, 'readObjects 找不到分支样本对象')
  const hints = promotionHints(raw)
  const hint = hints.find((item) => item.reason === 'steps')
  assert.ok(hint, `应有 reason=steps 的常用分支提示：${JSON.stringify(hints)}`)
  assert.equal(hint.count, 3, `提示次数应为 3：${JSON.stringify(hint)}`)
  assert.equal(hint.window, 5, `窗口应为 5：${JSON.stringify(hint)}`)
  assert.equal(hint.places.length, 3, `提示位置应有 3 处：${JSON.stringify(hint.places)}`)
  assert.ok(Array.isArray(hint.steps) && hint.steps.length === 2, `steps 应是 2 个族 id：${JSON.stringify(hint.steps)}`)
  for (const id of hint.steps) {
    assert.match(String(id), /^fm_[A-Za-z0-9_-]{4,32}$/u, `GET /objects 的 hints.steps 应保持族 id，实际 ${JSON.stringify(id)}`)
  }
  assert.equal(hint.steps.includes('跑校验'), false, `hints.steps 不应被换成族名：${JSON.stringify(hint.steps)}`)
})

check('2.4 GET /objects 组合视图：objectView + hints，方向与族 id 都齐', () => {
  const registry = readFamilyRegistry(DIR)
  const data = readObjects(DIR).map((obj) => ({ ...objectView(obj, registry), hints: promotionHints(obj) }))
  assert.ok(data.length >= 2, `对象视图应有至少 2 个对象：${data.length}`)
  const main = data.find((item) => item.id === mainObjectId)
  assert.ok(main, '对象视图缺主样本')
  assert.equal(main.object, OBJECT_MAIN)
  assert.equal(main.chains[0].steps[1].direction, '契约断言')
  const hinted = data.find((item) => item.object === OBJECT_HINT)
  const hint = hinted.hints.find((item) => item.reason === 'steps')
  assert.ok(hint, '组合视图里丢了 hints')
  for (const id of hint.steps) assert.match(String(id), /^fm_/u, `组合视图的 hints.steps 也应是族 id：${JSON.stringify(id)}`)
})

check('2.5 族 rename 后：objectView / show 的 step 解析到新族名', () => {
  const renamed = call('engram_family', { action: 'rename', family: '定位问题', newName: '定位缺陷' })
  assert.equal(renamed.target, '定位缺陷', `rename 目标不符：${JSON.stringify(renamed)}`)
  const registry = readFamilyRegistry(DIR)
  const raw = readObjects(DIR).find((row) => row.id === mainObjectId)
  const view = objectView(raw, registry)
  assert.equal(view.chains[0].steps[0].family, '定位缺陷', `objectView 应解析到新族名：${JSON.stringify(view.chains[0].steps[0])}`)
  assert.equal(view.chains[0].steps[0].family === '定位问题', false, 'objectView 不该残留旧族名')

  const shown = call('engram_object', { action: 'show', object: mainObjectId })
  assert.equal(shown.chains[0].steps[0].family, '定位缺陷', `show 应解析到新族名：${JSON.stringify(shown.chains[0].steps[0])}`)
  assert.equal(shown.chains[0].steps[1].family, '写断言', '未改名的族不该受影响')
  assert.equal(shown.chains[0].steps[0].direction, '最小复现', '改名不该丢方向')
})

/* ================================================================== */
/* 3. /experiences、/experience 行字段（0.38 后 family/context 不丢）  */
/* ================================================================== */

const SAMPLE = sampleRowIds.find((item) => item.family === '写断言')
const ROW_KEYS = [
  'id', 'intent', 'action', 'typeId', 'typeName', 'family', 'outcome', 'G', 'hits',
  'context', 'lifecycle', 'createdAt', 'lastSeenAt', 'freshness', 'volatility', 'applicability',
]

check('3.1 /experiences 列表行：family/context 不丢，关键字段齐', () => {
  assert.ok(SAMPLE, '夹具里没有写断言的样本行')
  const page = listOf(readStore(DIR), new URLSearchParams())
  assert.equal(page.mode, 'list', `列表数据应走 list 模式：${page.mode}`)
  assert.ok(Array.isArray(page.rows) && page.rows.length >= 19, `列表应返回全部样本：${page.rows && page.rows.length}`)
  const row = page.rows.find((item) => item.id === SAMPLE.id)
  assert.ok(row, `列表缺样本行 ${SAMPLE.id}`)
  assert.equal(row.family, '写断言', `行 family 丢了：${JSON.stringify(row.family)}`)
  assert.deepEqual(row.context, [SAMPLE.direction], `行 context 丢了：${JSON.stringify(row.context)}`)
  for (const key of ROW_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(row, key), `行缺字段 ${key}：${JSON.stringify(Object.keys(row))}`)
  }
  assert.equal(typeof row.family, 'string', `family 应是字符串：${typeof row.family}`)
  assert.ok(Array.isArray(row.context), `context 应是数组：${typeof row.context}`)
})

check('3.2 /experience 详情行：family/context 不丢，包装形状不变', () => {
  assert.ok(SAMPLE, '夹具里没有写断言的样本行')
  const detail = detailOf(readStore(DIR), SAMPLE.id)
  assert.ok(detail !== null, '详情数据不该为 null')
  assert.ok(detail.row && typeof detail.row === 'object', '详情应有 row')
  assert.ok(Array.isArray(detail.history), '详情应有 history 数组')
  assert.ok(Array.isArray(detail.feedbackLog), '详情应有 feedbackLog 数组')
  assert.equal(detail.row.family, '写断言', `详情行 family 丢了：${JSON.stringify(detail.row.family)}`)
  assert.deepEqual(detail.row.context, [SAMPLE.direction], `详情行 context 丢了：${JSON.stringify(detail.row.context)}`)
  assert.equal(detail.row.id, SAMPLE.id)
})

check('3.3 /experiences?family=…：按族过滤仍可用，且只回该族行', () => {
  const page = listOf(readStore(DIR), new URLSearchParams('family=写断言'))
  assert.ok(page.rows.length >= 11, `写断言族应有 11 行，实际 ${page.rows.length}`)
  const wrong = page.rows.filter((row) => row.family !== '写断言')
  assert.deepEqual(wrong.map((row) => `${row.id}:${row.family}`), [], `按族过滤混入别族行：${wrong.slice(0, 4).map((row) => `${row.id}:${row.family}`).join('；')}`)
  const unfiled = listOf(readStore(DIR), new URLSearchParams('family=__unfiled__'))
  assert.equal(unfiled.rows.length, 0, `夹具里没有未分族行，__unfiled__ 应为 0：${unfiled.rows.length}`)
})

check('3.4 列表每一行都有 family；方向标签的归属族与行族一致', () => {
  const page = listOf(readStore(DIR), new URLSearchParams())
  const dirFamily = new Map((registrySnapshot().groups.direction || []).map((item) => [item.name, item.family]))
  const problems = []
  for (const row of page.rows) {
    if (row.family === '') problems.push(`行 ${row.id} 没有族`)
    for (const tag of row.context) {
      const expected = dirFamily.get(tag)
      if (expected === undefined) continue
      if (row.family !== expected) problems.push(`行 ${row.id} 的方向「${tag}」归属 ${expected}，行族却是 ${row.family}`)
    }
  }
  assert.deepEqual(problems, [], `0.38 后列表行不该丢族/串族：${problems.slice(0, 6).join('；')}`)
})

/* ================================================================== */
/* 4. engram_recall 两种模式（family 候选带 family+tags；intent 不变形）  */
/* ================================================================== */

check('4.1 engram_recall({family})：族内 >8 未给 intent，候选仍带 family + tags', () => {
  const out = call('engram_recall', { family: '写断言', limit: 8 })
  assert.equal(out.mode, 'family', `应走按族模式：${JSON.stringify(out).slice(0, 160)}`)
  assert.equal(out.family, '写断言')
  assert.equal(out.count, 11, `写断言族应有 11 条：${out.count}`)
  assert.match(String(out.note || ''), /没给 intent/u, `族内 >8 且没给 intent 时应说明按最近倒序：${out.note}`)
  assert.ok(out.candidates.length > 0 && out.candidates.length <= 8, `候选条数越界：${out.candidates.length}`)
  for (const candidate of out.candidates) {
    assert.equal(candidate.family, '写断言', `候选 ${candidate.id} 的 family 丢了：${JSON.stringify(candidate)}`)
    const tags = Array.isArray(candidate.tags) ? candidate.tags : []
    assert.ok(tags.some((tag) => DIRECTION_FAMILY.get(tag) === '写断言'), `候选 ${candidate.id} 的 tags 没带本族方向：${JSON.stringify(tags)}`)
  }
})

check('4.2 engram_recall({family,intent})：族内排序分支候选同样带 family + tags', () => {
  const out = call('engram_recall', { family: '写断言', intent: '按契约断言核对动画页差异', limit: 8 })
  assert.equal(out.mode, 'family')
  assert.match(String(out.note || ''), /按相似度排/u, `族内 >8 且给 intent 时应走排序：${out.note}`)
  assert.equal(out.count, 11)
  for (const candidate of out.candidates) {
    assert.equal(candidate.family, '写断言', `排序分支候选 ${candidate.id} 丢了 family：${JSON.stringify(candidate)}`)
    const tags = Array.isArray(candidate.tags) ? candidate.tags : []
    assert.ok(tags.some((tag) => DIRECTION_FAMILY.get(tag) === '写断言'), `排序分支候选 ${candidate.id} 的 tags 没带本族方向：${JSON.stringify(tags)}`)
  }
})

check('4.3 engram_recall({intent})：回执顶层关键字段齐（不因 0.38 变形）', () => {
  const out = call('engram_recall', { intent: '按契约断言核对动画页差异', limit: 3 })
  assert.ok(['evidence', 'advantage', 'blend'].includes(out.mode), `意图召回模式异常：${out.mode}`)
  for (const key of ['intent', 'mode', 'brief', 'note', 'route', 'candidates', 'recent', 'pendingSkills']) {
    assert.ok(Object.prototype.hasOwnProperty.call(out, key), `意图召回缺顶层字段 ${key}：${JSON.stringify(Object.keys(out))}`)
  }
  assert.ok(Array.isArray(out.candidates) && out.candidates.length > 0, `意图召回应给候选：${JSON.stringify(out.candidates)}`)
  assert.equal(out.intent, '按契约断言核对动画页差异')
})

check('4.4 engram_recall({intent})：候选关键字段齐，evidence 可回读且 context 不丢', () => {
  const out = call('engram_recall', { intent: '按契约断言核对动画页差异', limit: 3 })
  const rows = new Map(readStore(DIR).experiences.map((row) => [row.id, row]))
  const problems = []
  for (const candidate of out.candidates) {
    for (const key of ['action', 'typeName', 'advantage', 'support', 'lifecycle', 'volatility', 'freshness', 'applicability', 'evidence']) {
      if (candidate[key] === undefined || candidate[key] === null) problems.push(`候选缺 ${key}`)
    }
    if (typeof candidate.action !== 'string' || candidate.action === '') problems.push(`候选 action 为空`)
    if (typeof candidate.advantage !== 'number') problems.push(`候选 advantage 不是数字`)
    if (typeof candidate.support !== 'number') problems.push(`候选 support 不是数字`)
    if (typeof candidate.freshness !== 'number') problems.push(`候选 freshness 不是数字`)
    if (!Array.isArray(candidate.evidence) || candidate.evidence.length === 0) {
      problems.push('候选 evidence 为空')
      continue
    }
    const evidence = candidate.evidence[0]
    for (const key of ['id', 'outcome', 'G', 'similarity', 'typeName', 'intent']) {
      if (evidence[key] === undefined || evidence[key] === null) problems.push(`evidence 缺 ${key}`)
    }
    const row = rows.get(evidence.id)
    if (row === undefined) {
      problems.push(`evidence.id=${evidence.id} 回读不到行`)
      continue
    }
    if (Array.isArray(row.context) && row.context.length > 0) {
      if (JSON.stringify(evidence.context) !== JSON.stringify(row.context)) {
        problems.push(`evidence ${evidence.id} 的 context 与行不一致：${JSON.stringify(evidence.context)} vs ${JSON.stringify(row.context)}`)
      }
    }
  }
  const hasDirection = out.candidates.some((candidate) => (candidate.evidence || []).some((evidence) => Array.isArray(evidence.context) && evidence.context.some((tag) => ALL_DIRECTIONS.includes(tag))))
  assert.equal(hasDirection, true, '意图召回的 evidence 应带方向标签（0.38 的方向不丢）')
  assert.deepEqual(problems, [], `意图召回候选变形/丢字段：${problems.slice(0, 8).join('；')}`)
})

/* ================================================================== */
/* 5. 错误契约：非字符串 family 在五处都可读（不是裸 TypeError）       */
/* ================================================================== */

const BAD_FAMILIES = [42, ['写断言'], { name: '写断言' }]
const BARE_ERROR = /TypeError|Cannot read properties|is not a function|\[object Object\]/u

check('5.1 engram_record：非字符串族名 → skipped + 可读原因（含族名/字符串）', () => {
  const rowsBefore = readStore(DIR).experiences.length
  for (const bad of BAD_FAMILIES) {
    const out = call('engram_record', {
      intent: `非字符串族名反例 ${JSON.stringify(bad)}`,
      action: '按契约断言核对动画页差异',
      outcome: 'success',
      family: bad,
    })
    assert.equal(out.skipped, true, `family=${JSON.stringify(bad)} 应 skipped：${JSON.stringify(out)}`)
    assert.match(String(out.reason || ''), /族名/u, `提示应含「族名」：${out.reason}`)
    assert.match(String(out.reason || ''), /字符串/u, `提示应含「字符串」：${out.reason}`)
    assert.ok(String(out.suggestion || '').length > 0, '应给出可执行的 suggestion')
    assert.doesNotMatch(String(out.reason || ''), BARE_ERROR, `不该是裸 TypeError 文案：${out.reason}`)
  }
  assert.equal(readStore(DIR).experiences.length, rowsBefore, '被拒的非字符串族名记录不该落库')
})

check('5.2 engram_object：步族名非字符串 → 可读错误（含族名/字符串），不落对象', () => {
  const countBefore = call('engram_object', { action: 'list' }).count
  for (const bad of BAD_FAMILIES) {
    const hit = errOf(() => call('engram_object', { action: 'create', object: '非字符串族名反例', chain: [{ family: bad }] }))
    assert.equal(hit.ok, false, `family=${JSON.stringify(bad)} 不该通过：${JSON.stringify(hit.value)}`)
    assert.match(hit.message, /族名/u, `错误应含「族名」：${hit.message}`)
    assert.match(hit.message, /字符串/u, `错误应含「字符串」：${hit.message}`)
    assert.doesNotMatch(hit.message, BARE_ERROR, `不该是裸 TypeError：${hit.message}`)
  }
  assert.equal(call('engram_object', { action: 'list' }).count, countBefore, '被拒的对象不该落库')
})

check('5.3 engram_type label：归属族非字符串 → 可读错误，且词表不留半写', () => {
  const seed = seedIds.get('写断言')
  for (const bad of BAD_FAMILIES) {
    const hit = errOf(() => call('engram_type', { action: 'label', id: seed, labels: ['探针先行'], facet: 'direction', family: bad }))
    assert.equal(hit.ok, false, `family=${JSON.stringify(bad)} 不该通过：${JSON.stringify(hit.value)}`)
    assert.match(hit.message, /族/u, `错误应说明族的问题：${hit.message}`)
    assert.match(hit.message, /字符串/u, `错误应含「字符串」：${hit.message}`)
    assert.doesNotMatch(hit.message, BARE_ERROR, `不该是裸 TypeError：${hit.message}`)
  }
  const leaked = (registrySnapshot().groups.direction || []).some((item) => item.name === '探针先行')
  assert.equal(leaked, false, '失败的登记不该在词表留半写')
})

check('5.4 engram_recall：非字符串族名 → 可读错误（含族名/字符串）', () => {
  for (const bad of BAD_FAMILIES) {
    const hit = errOf(() => call('engram_recall', { family: bad }))
    assert.equal(hit.ok, false, `family=${JSON.stringify(bad)} 不该通过：${JSON.stringify(hit.value)}`)
    assert.match(hit.message, /族名/u, `错误应含「族名」：${hit.message}`)
    assert.match(hit.message, /字符串/u, `错误应含「字符串」：${hit.message}`)
    assert.doesNotMatch(hit.message, BARE_ERROR, `不该是裸 TypeError：${hit.message}`)
  }
})

check('5.5 engram_family：create / rename 非字符串族名 → 可读错误，不登记新族', () => {
  const namesBefore = new Set((call('engram_family', { action: 'list' }).families || []).map((item) => item.family))
  for (const bad of BAD_FAMILIES) {
    const created = errOf(() => call('engram_family', { action: 'create', family: bad }))
    assert.equal(created.ok, false, `create family=${JSON.stringify(bad)} 不该通过：${JSON.stringify(created.value)}`)
    assert.match(created.message, /族名/u, `create 错误应含「族名」：${created.message}`)
    assert.match(created.message, /字符串/u, `create 错误应含「字符串」：${created.message}`)
    assert.doesNotMatch(created.message, BARE_ERROR, `create 不该是裸 TypeError：${created.message}`)

    const renamed = errOf(() => call('engram_family', { action: 'rename', family: bad, newName: '新族名' }))
    assert.equal(renamed.ok, false, `rename family=${JSON.stringify(bad)} 不该通过：${JSON.stringify(renamed.value)}`)
    assert.match(renamed.message, /族名/u, `rename 错误应含「族名」：${renamed.message}`)
    assert.match(renamed.message, /字符串/u, `rename 错误应含「字符串」：${renamed.message}`)
  }
  const namesAfter = new Set((call('engram_family', { action: 'list' }).families || []).map((item) => item.family))
  assert.deepEqual([...namesAfter].sort(), [...namesBefore].sort(), '非字符串族名不该登记任何新族')
})

/* ================================================================== */
/* 6. 回执体量：单条超长输入各接口回执 <2KB                            */
/* ================================================================== */

ensureDefaultTypes(SIZE_DIR)
const SIZE_TOOLS = buildTools((definition) => definition, { dataDir: SIZE_DIR, usageLog: false, autoBind: false })
function sizeCall(name, args = {}) {
  const tool = SIZE_TOOLS.find((item) => item.name === name)
  assert.ok(tool, `工具不存在：${name}`)
  return tool.execute(args)
}
const BIG = 'x'.repeat(100000)
sizeCall('engram_family', { action: 'create', family: '写断言' })
const sizeSeed = sizeCall('engram_record', { intent: '截断铺底', action: '按契约断言核对动画页差异', outcome: 'success', family: '写断言' })
sizeCall('engram_type', { action: 'label', id: sizeSeed.id, labels: ['契约断言'], facet: 'direction', family: '写断言' })

check('6.1 engram_record：单条超长输入回执 <2KB', () => {
  assertBounded('record family=10万', () => sizeCall('engram_record', { intent: '截断1', action: '按契约断言核对动画页差异1', outcome: 'success', family: BIG }))
  assertBounded('record action=10万', () => sizeCall('engram_record', { intent: '截断2', action: BIG, outcome: 'success', family: '写断言' }))
  assertBounded('record context=8×10万', () => sizeCall('engram_record', {
    intent: '截断3',
    action: '按契约断言核对动画页差异3',
    outcome: 'success',
    family: '写断言',
    context: Array.from({ length: 8 }, (_, index) => `${index}${BIG}`),
  }))
})

check('6.2 engram_object：单条超长输入回执 <2KB', () => {
  assertBounded('object 名=10万', () => sizeCall('engram_object', { action: 'create', object: BIG, chain: [{ family: '写断言', direction: '契约断言' }] }))
  assertBounded('object 步族名=10万', () => sizeCall('engram_object', { action: 'create', object: '超长族名对象', chain: [{ family: BIG }] }))
  assertBounded('object 步方向=10万', () => sizeCall('engram_object', { action: 'create', object: '超长方向对象', chain: [{ family: '写断言', direction: BIG }] }))
  const made = sizeCall('engram_object', { action: 'create', object: '截断对象', chain: [{ family: '写断言', direction: '契约断言' }] })
  assertBounded('object note=10万', () => sizeCall('engram_object', { action: 'append', object: made.id, chain: [{ family: '写断言', direction: '契约断言', note: BIG }] }))
})

check('6.3 engram_type label：单条超长输入回执 <2KB', () => {
  assertBounded('label=10万', () => sizeCall('engram_type', { action: 'label', id: sizeSeed.id, labels: [BIG], facet: 'direction', family: '写断言' }))
  assertBounded('label 归属族=10万', () => sizeCall('engram_type', { action: 'label', id: sizeSeed.id, labels: ['回归断言'], facet: 'direction', family: BIG }))
  assertBounded('label 9×10万', () => sizeCall('engram_type', {
    action: 'label',
    id: sizeSeed.id,
    labels: Array.from({ length: 9 }, (_, index) => `${index}${BIG}`),
    facet: 'direction',
    family: '写断言',
  }))
})

check('6.4 engram_recall：单条超长输入回执 <2KB', () => {
  assertBounded('recall intent=10万', () => sizeCall('engram_recall', { intent: BIG }))
  assertBounded('recall family=10万（不存在的族）', () => sizeCall('engram_recall', { family: BIG }))
})

check('6.5 engram_family：单条超长输入回执 <2KB', () => {
  assertBounded('family create=10万', () => sizeCall('engram_family', { action: 'create', family: BIG }))
  assertBounded('family rename 来源=10万', () => sizeCall('engram_family', { action: 'rename', family: BIG, newName: '新族名' }))
  assertBounded('family assign=10万', () => sizeCall('engram_family', { action: 'assign', family: BIG, ids: [sizeSeed.id] }))
  assertBounded('family delete=10万', () => sizeCall('engram_family', { action: 'delete', family: BIG }))
  assertBounded('family merge 50×10万', () => sizeCall('engram_family', {
    action: 'merge',
    names: Array.from({ length: 50 }, (_, index) => `${index}${BIG}`),
    newName: '合并族',
  }))
})

/* ================================================================== */
/* 收尾                                                               */
/* ================================================================== */
fs.rmSync(DIR, { recursive: true, force: true })
fs.rmSync(SIZE_DIR, { recursive: true, force: true })

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String((item.error && item.error.message) || item.error)}`)
  }
}
process.exit(failed === 0 ? 0 : 1)
