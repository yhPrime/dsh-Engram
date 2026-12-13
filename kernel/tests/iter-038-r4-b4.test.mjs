/**
 * 0.38 第 4 轮 B4 黑盒：按「真实库形态」验 0.38 的方向链路。
 *
 * 与前三轮黑盒不同的角度：不再从单条记录/单个方向切入，而是先用临时目录造一个
 * 「像真实库」的样本——6 个动作族、每族 4–7 个真实种子方向、每个方向若干条经验，
 * 再在这个形态上验召回、词表视图、对象链与族改名后的迁移。
 *
 * 覆盖：
 *   1) engram_family create 登记 6 族；engram_type label 按族登记 29 个方向；
 *   2) 按方向各记 2 条经验（带方向 context）；engram_recall({family}) 能取到、
 *      候选带 family/tags（本文件断言的是候选应带「哪一族、哪个方向」）；
 *   3) engram_object 多步对象（每步方向+族），objectView（engram_object show）step 带 direction，
 *      list/readObjects 可读；
 *   4) 反例：未登记方向 / 跨族方向 / 泛词族名 / 裸命令 / 裸单文件 / 显式族名非字符串
 *      —— 全部被拒且提示可读；
 *   5) engram_family rename 后：新族名下旧方向可用、对象步族名解析到新名；
 *      旧族名下方向不再可用（记录/对象/方向登记三条路都拒）。
 *
 * 约束：只读代码；只写临时目录（mkdtemp），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 * 只用工具接口（buildTools）+ 对外视图（registrySnapshot / tagRegistryView /
 * engram_object show（objectView）/ readStore / readObjects）。
 *
 * 运行：node kernel/tests/iter-038-r4-b4.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes, readStore, tagRegistryView } from '../core.js'
import { registrySnapshot } from '../tag-registry.js'
import { readObjects } from '../objects.js'

const RUN = 'node kernel/tests/iter-038-r4-b4.test.mjs'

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

// ---------- 夹具：一个临时库，模拟真实库形态 ----------
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-038-r4-b4-'))
process.on('exit', () => { try { fs.rmSync(DIR, { recursive: true, force: true }) } catch { /* 已清理 */ } })
ensureDefaultTypes(DIR)
const TOOLS = buildTools((definition) => definition, { dataDir: DIR, usageLog: false, autoBind: false })

function call(name, args = {}) {
  const tool = TOOLS.find((item) => item.name === name)
  assert.ok(tool, `工具不存在：${name}`)
  return tool.execute(args)
}

function errOf(fn) {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, message: String((error && error.message) || error) }
  }
}

const FAMILY_SPEC = [
  { family: '写断言', directions: ['契约断言', '回归断言', '探针先行', '负控断言', '边界断言', '剧本夹具'] },
  { family: '跑校验', directions: ['分母口径', '回执对账', '独立签发', '判据版本', '空态判定', '人工复核', '渲染目检'] },
  { family: '改设计', directions: ['口径对齐', '接口先行', '兼容回退', '分层收口'] },
  { family: '定位问题', directions: ['日志回放', '最小复现', '二分定位', '环境对拍'] },
  { family: '写脚本', directions: ['参数校验', '幂等重跑', '临时目录', '失败恢复'] },
  { family: '跑测试', directions: ['冒烟先行', '全量回归', '覆盖补齐', '失败重试'] },
]
const ALL_DIRECTIONS = FAMILY_SPEC.flatMap((item) => item.directions)
const DIRECTION_FAMILY = new Map(FAMILY_SPEC.flatMap((item) => item.directions.map((direction) => [direction, item.family])))
const TOPICS = ['动画页', '回执链路', '权限矩阵', '离线缓存', '导出清单', '调度队列', '表单校验', '灰度发布', '日志检索', '状态同步', '版本对比', '目录迁移']

const visibleRows = () => readStore(DIR).experiences.filter((row) => !row.deleted_at && !row.superseded_by && !row.retired_at)
const rowOf = (id) => readStore(DIR).experiences.find((row) => row.id === id)

const prep = { ready: false, seeds: new Map() }
function needPrep() {
  assert.ok(prep.ready, '前置准备失败，后续用例无法进行')
}

/* ================================================================== */
/* 0. 前置：造「真实库形态」（6 族 / 29 方向 / 每方向若干经验）        */
/* ================================================================== */

check('前置 0.1：engram_family create 登记 6 个动作族，list 可见', () => {
  for (const spec of FAMILY_SPEC) {
    const out = call('engram_family', { action: 'create', family: spec.family })
    assert.equal(out.family, spec.family, `create 回执族名不符：${JSON.stringify(out)}`)
    assert.equal(out.created, true, `首次登记应 created=true：${JSON.stringify(out)}`)
  }
  const listed = call('engram_family', { action: 'list' })
  const names = new Set((listed.families || []).map((item) => item.family))
  for (const spec of FAMILY_SPEC) assert.ok(names.has(spec.family), `list 应看到族「${spec.family}」：${JSON.stringify([...names])}`)
})

check('前置 0.2：按族登记 29 个真实种子方向（facet=direction + family）', () => {
  for (const spec of FAMILY_SPEC) {
    const seed = call('engram_record', {
      intent: `给${spec.family}铺一条种子经验`,
      action: `按${spec.family}做法先做一轮并留证据`,
      outcome: 'success',
      typeName: '开发',
      family: spec.family,
    })
    assert.equal(typeof seed.id, 'string', `族「${spec.family}」的种子经验没落库：${JSON.stringify(seed)}`)
    prep.seeds.set(spec.family, seed.id)
    for (const direction of spec.directions) {
      const out = call('engram_type', { action: 'label', id: seed.id, labels: [direction], facet: 'direction', family: spec.family })
      assert.ok((out.labels || []).includes(direction), `方向「${direction}」没挂到经验：${JSON.stringify(out)}`)
    }
  }
  prep.ready = true
  const snapshot = registrySnapshot()
  const entries = new Map((snapshot.groups.direction || []).map((item) => [item.name, item]))
  for (const direction of ALL_DIRECTIONS) {
    const entry = entries.get(direction)
    assert.ok(entry, `registrySnapshot 的 direction 组缺方向「${direction}」`)
    assert.equal(entry.family, DIRECTION_FAMILY.get(direction), `方向「${direction}」归属族错：${entry.family}`)
  }
})

check('前置 0.3：29 个方向各记 2 条经验（带方向 context），行族与方向族一致', () => {
  needPrep()
  let serial = 0
  for (const [familyIndex, spec] of FAMILY_SPEC.entries()) {
    for (const [directionIndex, direction] of spec.directions.entries()) {
      for (let copy = 0; copy < 2; copy += 1) {
        const topic = TOPICS[(serial + familyIndex + directionIndex + copy) % TOPICS.length]
        serial += 1
        const out = call('engram_record', {
          intent: `给${topic}补${direction}：先核对再回填（第${copy + 1}版）`,
          action: `按${direction}核对${topic}并修正第${copy + 1}处差异`,
          outcome: 'success',
          typeName: '开发',
          family: spec.family,
          context: [direction],
          // 唯一 taskId：避免近似替换把铺好的样本合并，保证「每个方向若干条」可核。
          taskId: `b4-${familyIndex}-${directionIndex}-${copy}`,
        })
        assert.equal(typeof out.id, 'string', `记录 ${spec.family}/${direction}/${copy + 1} 没落库：${JSON.stringify(out)}`)
      }
    }
  }
  const rows = visibleRows()
  for (const direction of ALL_DIRECTIONS) {
    const expectedFamily = DIRECTION_FAMILY.get(direction)
    const hits = rows.filter((row) => row.family === expectedFamily && Array.isArray(row.context) && row.context.includes(direction))
    assert.ok(hits.length >= 2, `方向「${direction}」应至少有 2 条经验，实际 ${hits.length}`)
  }
})

/* ================================================================== */
/* A. 真实库形态：词表 / 视图 / 行一致性                              */
/* ================================================================== */

check('A1 engram_family list：6 个族都有真实经验条数（不是空壳）', () => {
  needPrep()
  const listed = call('engram_family', { action: 'list' })
  for (const spec of FAMILY_SPEC) {
    const item = (listed.families || []).find((row) => row.family === spec.family)
    assert.ok(item, `list 缺族「${spec.family}」`)
    assert.ok(item.count >= 1 + spec.directions.length * 2, `族「${spec.family}」条数偏少：${item.count}`)
    assert.match(String(item.id || ''), /^fm_/u, `族「${spec.family}」应有稳定 id：${JSON.stringify(item)}`)
  }
})

check('A2 registrySnapshot：direction 面/required=[]/29 个方向都带族归属', () => {
  needPrep()
  const snapshot = registrySnapshot()
  assert.ok(snapshot.facets.includes('direction'), `facets 应含 direction：${JSON.stringify(snapshot.facets)}`)
  assert.deepEqual(snapshot.required, [], `required 应为空数组：${JSON.stringify(snapshot.required)}`)
  const directionEntries = snapshot.groups.direction || []
  for (const direction of ALL_DIRECTIONS) {
    const entry = directionEntries.find((item) => item.name === direction)
    assert.ok(entry, `direction 组缺「${direction}」`)
    assert.equal(entry.facet, 'direction', `「${direction}」的 facet 不是 direction`)
    assert.equal(entry.family, DIRECTION_FAMILY.get(direction), `「${direction}」归属族错：${entry.family}`)
  }
  const names = directionEntries.map((item) => item.name)
  assert.equal(new Set(names).size, names.length, 'direction 组不应有重名条目')
})

check('A3 tagRegistryView：facets/required/emptyFacets 正确，direction 组列出全部方向', () => {
  needPrep()
  const view = tagRegistryView(readStore(DIR), { dataDir: DIR })
  assert.ok(view.facets.includes('direction'), `facets 应含 direction：${JSON.stringify(view.facets)}`)
  assert.deepEqual(view.required, [], `required 应为空数组：${JSON.stringify(view.required)}`)
  assert.deepEqual(view.emptyFacets, [], `required 为空时不应有缺面提示：${JSON.stringify(view.emptyFacets)}`)
  const names = new Set((view.groups.direction || []).map((item) => item.name))
  for (const direction of ALL_DIRECTIONS) assert.ok(names.has(direction), `direction 组缺「${direction}」`)
  for (const row of view.groups.direction) assert.equal(row.facet, 'direction', `direction 组混入非方向条目：${JSON.stringify(row)}`)
})

check('A4 readStore：真实库里每一行都有族，方向 context 都归属于行族', () => {
  needPrep()
  const rows = visibleRows()
  assert.ok(rows.length >= 6 + ALL_DIRECTIONS.length * 2, `样本量偏少：${rows.length}`)
  const families = new Set(FAMILY_SPEC.map((item) => item.family))
  for (const row of rows) {
    assert.ok(families.has(row.family), `行 ${row.id} 的族不在样本族里：${row.family}`)
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      const dirFamily = DIRECTION_FAMILY.get(tag)
      if (dirFamily === undefined) continue
      assert.equal(row.family, dirFamily, `行 ${row.id} 出现跨族方向「${tag}」（行族 ${row.family}）`)
    }
  }
})

check('A5 engram_type labels：29 个方向都进词表目录且 facet=direction', () => {
  needPrep()
  const catalog = call('engram_type', { action: 'labels' })
  const rows = new Map((catalog.labels || []).map((item) => [item.name, item]))
  for (const direction of ALL_DIRECTIONS) {
    const row = rows.get(direction)
    assert.ok(row, `engram_type labels 缺方向「${direction}」`)
    assert.equal(row.facet, 'direction', `「${direction}」的 facet 不是 direction：${JSON.stringify(row)}`)
  }
})

/* ================================================================== */
/* B. engram_recall({family})：真实库里的按族召回                        */
/* ================================================================== */

check('B1 engram_recall({family})：条数与族内一致，候选 id 都能回读且族正确', () => {
  needPrep()
  const out = call('engram_recall', { family: '写断言', limit: 8 })
  assert.equal(out.mode, 'family', `应走按族模式：${JSON.stringify(out).slice(0, 200)}`)
  assert.equal(out.family, '写断言')
  assert.ok(out.count >= 1 + 6 * 2, `族内条数偏少：${out.count}`)
  assert.ok(Array.isArray(out.candidates) && out.candidates.length >= 1 && out.candidates.length <= 8, `候选条数越界：${out.candidates && out.candidates.length}`)
  for (const candidate of out.candidates) {
    const row = rowOf(candidate.id)
    assert.ok(row, `候选 ${candidate.id} 回读不到`)
    assert.equal(row.family, '写断言', `候选 ${candidate.id} 的族不是 写断言：${row.family}`)
  }
})

check('B2 engram_recall({family}) 候选带 family/tags（最近使用分支）', () => {
  needPrep()
  const out = call('engram_recall', { family: '写断言', limit: 8 })
  const problems = []
  for (const candidate of out.candidates) {
    if (candidate.family !== '写断言') problems.push(`候选 ${candidate.id} 的 family=${JSON.stringify(candidate.family)}`)
    const tags = Array.isArray(candidate.tags) ? candidate.tags : (Array.isArray(candidate.context) ? candidate.context : [])
    if (!tags.some((tag) => DIRECTION_FAMILY.get(tag) === '写断言')) problems.push(`候选 ${candidate.id} 的 tags/context=${JSON.stringify(tags)}（没有本族方向）`)
  }
  assert.deepEqual(problems, [], `engram_recall({family}) 的候选没带「哪一族、哪个方向」，调用方无法据此复用：${problems.slice(0, 6).join('；')}`)
})

check('B3 engram_recall({family}) 候选带 family/tags（族内 >8 的相似度分支）', () => {
  needPrep()
  const out = call('engram_recall', { family: '写断言', intent: '按契约断言核对动画页差异', limit: 8 })
  assert.match(String(out.note || ''), /族内超过 8 条/u, `族内 >8 且给 intent 时应走排序：${out.note}`)
  const problems = []
  for (const candidate of out.candidates) {
    if (candidate.family !== '写断言') problems.push(`候选 ${candidate.id} 的 family=${JSON.stringify(candidate.family)}`)
    const tags = Array.isArray(candidate.tags) ? candidate.tags : (Array.isArray(candidate.context) ? candidate.context : [])
    if (!tags.some((tag) => DIRECTION_FAMILY.get(tag) === '写断言')) problems.push(`候选 ${candidate.id} 的 tags/context=${JSON.stringify(tags)}（没有本族方向）`)
  }
  assert.deepEqual(problems, [], `族内相似度分支的候选同样缺 family/tags：${problems.slice(0, 6).join('；')}`)
})

/* ================================================================== */
/* C. engram_object：多步对象（每步方向+族）+ objectView / list           */
/* ================================================================== */

const OBJECT_NAME = '打磨 0.38 方向链路这件任务'
const OBJECT_STEPS = [
  { family: '定位问题', direction: '最小复现', note: '先收窄到最小可复现' },
  { family: '写断言', direction: '契约断言', note: '按宿主契约写断言' },
  { family: '跑校验', direction: '独立签发', note: '两次验证独立签发' },
  { family: '跑测试', direction: '全量回归', note: '最后跑全量回归' },
]
let objectId = ''

check('C1 engram_object create：4 步对象（每步方向+族）落库', () => {
  needPrep()
  const out = call('engram_object', { action: 'create', object: OBJECT_NAME, chain: OBJECT_STEPS, note: '真实形态多步任务' })
  assert.match(String(out.id), /^ob_/u, `create 应返回对象 id：${JSON.stringify(out)}`)
  assert.equal(out.steps, 4, `应落 4 步：${JSON.stringify(out)}`)
  objectId = out.id
})

check('C2 engram_object show（objectView）：主干每步都带 family + direction', () => {
  needPrep()
  const shown = call('engram_object', { action: 'show', object: objectId })
  const steps = shown.chains[0].steps
  assert.equal(steps.length, 4, `show 应回 4 步：${JSON.stringify(steps)}`)
  for (let index = 0; index < OBJECT_STEPS.length; index += 1) {
    assert.equal(steps[index].family, OBJECT_STEPS[index].family, `第 ${index + 1} 步族名错：${JSON.stringify(steps[index])}`)
    assert.equal(steps[index].direction, OBJECT_STEPS[index].direction, `第 ${index + 1} 步方向错：${JSON.stringify(steps[index])}`)
  }
})

check('C3 engram_object list：对象可见，families 汇总了每步的族', () => {
  needPrep()
  const listed = call('engram_object', { action: 'list' })
  const item = (listed.objects || []).find((row) => row.id === objectId)
  assert.ok(item, `list 缺对象：${JSON.stringify(listed).slice(0, 300)}`)
  assert.equal(item.object, OBJECT_NAME)
  assert.equal(item.chains, 1)
  for (const step of OBJECT_STEPS) assert.ok((item.families || []).includes(step.family), `families 缺族「${step.family}」：${JSON.stringify(item.families)}`)
})

check('C4 readObjects：落库的每步都有方向（不是只靠 show 视图拼的）', () => {
  needPrep()
  const raw = readObjects(DIR).find((row) => row.id === objectId)
  assert.ok(raw, 'readObjects 找不到对象')
  const steps = raw.chains[0].steps
  assert.equal(steps.length, 4)
  for (let index = 0; index < OBJECT_STEPS.length; index += 1) {
    assert.equal(steps[index].direction, OBJECT_STEPS[index].direction, `第 ${index + 1} 步方向没落库：${JSON.stringify(steps[index])}`)
    assert.equal(typeof steps[index].familyId, 'string', `第 ${index + 1} 步应落 familyId：${JSON.stringify(steps[index])}`)
  }
})

check('C5 engram_object append：给多步对象补一步（方向+族），show 同步', () => {
  needPrep()
  const out = call('engram_object', {
    action: 'append',
    object: objectId,
    chainIndex: 1,
    chain: [{ family: '写脚本', direction: '临时目录', note: '最后补一条脚本兜底' }],
  })
  assert.equal(out.at && out.at.stepIndex, 5, `应补到第 5 步：${JSON.stringify(out.at)}`)
  const shown = call('engram_object', { action: 'show', object: objectId })
  const last = shown.chains[0].steps[4]
  assert.equal(last.family, '写脚本')
  assert.equal(last.direction, '临时目录')
})

/* ================================================================== */
/* D. 反例：全部拒收，且 reason/suggestion 可读（指路 engram_object/族/方向） */
/* ================================================================== */

check('D1 未登记方向：engram_object 拒收并指路 engram_type / 说明方向受控', () => {
  needPrep()
  const before = call('engram_object', { action: 'list' }).count
  const out = errOf(() => call('engram_object', {
    action: 'create',
    object: '未登记方向反例',
    chain: [{ family: '写断言', direction: '自由文本方向R4' }],
  }))
  assert.equal(out.ok, false, `未登记方向不该通过：${JSON.stringify(out)}`)
  assert.match(out.message, /已登记的方向标签|方向/u, `提示应说清方向受控：${out.message}`)
  assert.match(out.message, /engram_type/u, `提示应指路登记入口 engram_type：${out.message}`)
  assert.equal(call('engram_object', { action: 'list' }).count, before, '被拒的对象不该落库')
})

check('D2 跨族方向：engram_object 拒收并回显两个族名', () => {
  needPrep()
  const out = errOf(() => call('engram_object', {
    action: 'create',
    object: '跨族方向反例',
    chain: [{ family: '跑测试', direction: '契约断言' }],
  }))
  assert.equal(out.ok, false, `跨族方向不该通过：${JSON.stringify(out)}`)
  assert.match(out.message, /不属于/u, `提示应说明不属于该族：${out.message}`)
  assert.ok(out.message.includes('契约断言') && out.message.includes('写断言'), `提示应回显方向与归属族：${out.message}`)
})

check('D3 泛词族名：engram_object / engram_record / engram_family 三条路都拒，提示含「族名」', () => {
  needPrep()
  const objectHit = errOf(() => call('engram_object', { action: 'create', object: '泛词族名反例', chain: [{ family: '执行' }] }))
  assert.equal(objectHit.ok, false, `engram_object 泛词族名不该通过：${JSON.stringify(objectHit)}`)
  assert.match(objectHit.message, /族名太泛|族名/u, `engram_object 提示应含族名：${objectHit.message}`)

  const recordHit = call('engram_record', { intent: '泛词族名反例', action: '按泛词族名跑一遍', outcome: 'success', family: '执行' })
  assert.equal(recordHit.skipped, true, `engram_record 泛词族名应 skipped：${JSON.stringify(recordHit)}`)
  assert.match(String(recordHit.reason || ''), /族名/u, `engram_record 提示应含族名：${recordHit.reason}`)

  const familyHit = errOf(() => call('engram_family', { action: 'create', family: '执行' }))
  assert.equal(familyHit.ok, false, `engram_family 泛词族名不该通过：${JSON.stringify(familyHit)}`)
  assert.match(familyHit.message, /族名太泛/u, `engram_family 提示应说清族名太泛：${familyHit.message}`)
})

check('D4 裸命令：engram_record 拒记并指路 engram_object', () => {
  needPrep()
  const out = call('engram_record', { intent: '看一眼仓库状态', action: 'git status', outcome: 'success', typeName: '开发' })
  assert.equal(out.skipped, true, `裸命令应拒记：${JSON.stringify(out)}`)
  assert.ok(String(out.suggestion || '').includes('engram_object'), `suggestion 应指路 engram_object：${out.suggestion}`)
})

check('D5 裸单文件：engram_record 拒记并指路 engram_object', () => {
  needPrep()
  const out = call('engram_record', { intent: '改一个文件', action: '改 b4-probe.js', outcome: 'success', typeName: '开发' })
  assert.equal(out.skipped, true, `裸单文件应拒记：${JSON.stringify(out)}`)
  assert.match(String(out.reason || ''), /单文件编辑/u, `reason 应说明单文件编辑：${out.reason}`)
  assert.ok(String(out.suggestion || '').includes('engram_object'), `suggestion 应指路 engram_object：${out.suggestion}`)
})

check('D6 显式族名非字符串：engram_record 一律 skipped，engram_object 步族名明确报错', () => {
  needPrep()
  const before = visibleRows().length
  for (const bad of [42, ['写断言'], { name: '写断言' }]) {
    const out = call('engram_record', {
      intent: `显式族名非字符串 ${JSON.stringify(bad)}`,
      action: '按契约断言核对动画页差异',
      outcome: 'success',
      typeName: '开发',
      family: bad,
    })
    assert.equal(out.skipped, true, `family=${JSON.stringify(bad)} 应 skipped：${JSON.stringify(out)}`)
    assert.match(String(out.reason || ''), /族名必须是字符串|族名/u, `family=${JSON.stringify(bad)} 提示应含族名：${out.reason}`)
  }
  assert.equal(visibleRows().length, before, '被拒的非字符串族名记录不该落库')

  const objectHit = errOf(() => call('engram_object', {
    action: 'create',
    object: '非字符串族名反例',
    chain: [{ family: 42, direction: '契约断言' }],
  }))
  assert.equal(objectHit.ok, false, `engram_object 步族名非字符串不该通过：${JSON.stringify(objectHit)}`)
  assert.match(objectHit.message, /族名必须是字符串|族名/u, `engram_object 提示应含族名：${objectHit.message}`)
})

/* ================================================================== */
/* E. engram_family rename：方向迁移 + 对象步解析 + 旧族名失效             */
/* ================================================================== */

const OLD_FAMILY = '改设计'
const NEW_FAMILY = '改交互设计'
const RENAMED_DIRECTIONS = FAMILY_SPEC.find((item) => item.family === OLD_FAMILY).directions
let renamedObjectId = ''

check('E1 rename 前先给 改设计 造一个多步对象，再改名到 改交互设计', () => {
  needPrep()
  const made = call('engram_object', {
    action: 'create',
    object: '改设计方向链这件任务',
    chain: [
      { family: OLD_FAMILY, direction: '口径对齐', note: '先对齐口径' },
      { family: OLD_FAMILY, direction: '分层收口', note: '再分层收口' },
    ],
  })
  assert.match(String(made.id), /^ob_/u, `前置对象没建出来：${JSON.stringify(made)}`)
  renamedObjectId = made.id
  const renamed = call('engram_family', { action: 'rename', family: OLD_FAMILY, newName: NEW_FAMILY })
  assert.equal(renamed.target, NEW_FAMILY, `rename 目标不符：${JSON.stringify(renamed)}`)
  assert.ok(Number(renamed.changed) >= 1, `rename 应改到经验行：${JSON.stringify(renamed)}`)
  assert.equal(renamed.merged, false, `新名没撞车，不该是合并：${JSON.stringify(renamed)}`)
})

check('E2 rename 后 registrySnapshot：旧方向迁到新族名下，旧族名不再持有方向', () => {
  needPrep()
  const snapshot = registrySnapshot()
  for (const direction of RENAMED_DIRECTIONS) {
    const entry = (snapshot.groups.direction || []).find((item) => item.name === direction)
    assert.ok(entry, `direction 组缺「${direction}」`)
    assert.equal(entry.family, NEW_FAMILY, `「${direction}」应迁到新族，实际 ${entry.family}`)
  }
  const stale = (snapshot.groups.direction || []).filter((item) => item.family === OLD_FAMILY)
  assert.deepEqual(stale, [], `旧族名下不该还挂着方向：${JSON.stringify(stale)}`)
})

check('E3 rename 后按族召回：旧族名报「没有这个族」，新族名能取到', () => {
  needPrep()
  const oldRecall = errOf(() => call('engram_recall', { family: OLD_FAMILY }))
  assert.equal(oldRecall.ok, false, `旧族名不该还能按族取：${JSON.stringify(oldRecall)}`)
  assert.match(oldRecall.message, /没有这个族/u, `旧族名召回应明确报错：${oldRecall.message}`)

  const newRecall = call('engram_recall', { family: NEW_FAMILY, limit: 8 })
  assert.equal(newRecall.family, NEW_FAMILY)
  assert.ok(newRecall.count >= 1, `新族名下应有经验：${JSON.stringify(newRecall).slice(0, 200)}`)
})

check('E4 rename 后 engram_record：新族名 + 旧方向可用，行族/方向都正确', () => {
  needPrep()
  const out = call('engram_record', {
    intent: '改名后仍用旧方向记一条',
    action: '按口径对齐复核交互稿并修正一处差异',
    outcome: 'success',
    typeName: '开发',
    family: NEW_FAMILY,
    context: ['口径对齐'],
    taskId: 'b4-rename-new',
  })
  assert.equal(out.skipped, undefined, `新族名+旧方向应可记：${JSON.stringify(out)}`)
  const row = rowOf(out.id)
  assert.ok(row, '改名后的新记录回读不到')
  assert.equal(row.family, NEW_FAMILY, `行族应为新族名：${row.family}`)
  assert.ok((row.context || []).includes('口径对齐'), `行里应保留旧方向：${JSON.stringify(row.context)}`)
})

check('E5 rename 后 engram_record：旧族名 + 旧方向被拒（提示方向属于新族）', () => {
  needPrep()
  const before = visibleRows().length
  const out = call('engram_record', {
    intent: '旧族名不该再配旧方向',
    action: '按口径对齐复核旧名并修正一处差异',
    outcome: 'success',
    typeName: '开发',
    family: OLD_FAMILY,
    context: ['口径对齐'],
  })
  assert.equal(out.skipped, true, `旧族名+旧方向应拒记：${JSON.stringify(out)}`)
  assert.match(String(out.reason || ''), /不符/u, `reason 应说明族不符：${out.reason}`)
  assert.ok(String(out.reason || '').includes(NEW_FAMILY), `reason 应点出方向归属的新族：${out.reason}`)
  assert.equal(visibleRows().length, before, '被拒的记录不该落库')
})

check('E6 rename 后 engram_type label：旧族名不能再登记新方向，且失败不留半写', () => {
  needPrep()
  const seedId = prep.seeds.get(OLD_FAMILY)
  const hit = errOf(() => call('engram_type', { action: 'label', id: seedId, labels: ['旧族新方向R4'], facet: 'direction', family: OLD_FAMILY }))
  assert.equal(hit.ok, false, `旧族名不该还能登记方向：${JSON.stringify(hit)}`)
  assert.match(hit.message, /未登记|族/u, `提示应说明旧族名未登记：${hit.message}`)
  const leaked = (registrySnapshot().groups.direction || []).some((item) => item.name === '旧族新方向R4')
  assert.equal(leaked, false, '失败的登记不该在词表留半写')
})

check('E7 rename 后 engram_object append：新族名 + 旧方向可补步，objectView 族名解析到新名', () => {
  needPrep()
  const out = call('engram_object', {
    action: 'append',
    object: renamedObjectId,
    chainIndex: 1,
    chain: [{ family: NEW_FAMILY, direction: '接口先行', note: '改名后补一步' }],
  })
  assert.equal(out.at && out.at.stepIndex, 3, `应补到第 3 步：${JSON.stringify(out.at)}`)
  const shown = call('engram_object', { action: 'show', object: renamedObjectId })
  const steps = shown.chains[0].steps
  assert.equal(steps.length, 3)
  for (const step of steps) assert.equal(step.family, NEW_FAMILY, `对象步族名应解析到新名：${JSON.stringify(step)}`)
  assert.equal(steps[0].direction, '口径对齐', `旧方向应保留：${JSON.stringify(steps[0])}`)
  assert.equal(steps[2].direction, '接口先行', `新补步方向应落库：${JSON.stringify(steps[2])}`)
})

check('E8 rename 后 engram_object create：旧族名 + 旧方向被拒（旧族名下方向不再可用）', () => {
  needPrep()
  const out = errOf(() => call('engram_object', {
    action: 'create',
    object: '旧族名对象反例',
    chain: [{ family: OLD_FAMILY, direction: '口径对齐' }],
  }))
  assert.equal(out.ok, false, `旧族名+旧方向不该通过：${JSON.stringify(out)}`)
  assert.match(out.message, /不属于/u, `提示应说明方向不属于旧族名：${out.message}`)
})

check('E9 rename 后对外清单：族列表/对象 families 都只认新族名', () => {
  needPrep()
  const families = call('engram_family', { action: 'list' })
  const names = new Set((families.families || []).map((item) => item.family))
  assert.ok(names.has(NEW_FAMILY), `族列表应有新名「${NEW_FAMILY}」`)
  assert.equal(names.has(OLD_FAMILY), false, `族列表不该再有旧名「${OLD_FAMILY}」`)

  const objects = call('engram_object', { action: 'list' })
  const item = (objects.objects || []).find((row) => row.id === renamedObjectId)
  assert.ok(item, '对象列表缺改名后的对象')
  assert.ok((item.families || []).includes(NEW_FAMILY), `对象 families 应解析到新名：${JSON.stringify(item.families)}`)
  assert.equal((item.families || []).includes(OLD_FAMILY), false, `对象 families 不该残留旧名：${JSON.stringify(item.families)}`)
})

/* ================================================================== */
/* 收尾                                                               */
/* ================================================================== */
fs.rmSync(DIR, { recursive: true, force: true })

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String(item.error && item.error.message || item.error)}`)
  }
}
process.exit(failed === 0 ? 0 : 1)
