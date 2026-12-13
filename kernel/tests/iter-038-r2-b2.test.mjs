/**
 * 0.38 第2轮 B2 黑盒：复验第1轮 8 处修复（force 族名合法性 / 裸命令建议 / 跨族方向 /
 * 泛词动作标签 / engram_object 族名与方向 / engram_type labels 与族登记 / 三处对外视图），
 * 并重点找「第1轮修复引入的回归」（普通记录是否还有效、泛词跳过后是否还有记录、
 * engram_type labels 是否真能传、失败调用是否留下半写）。
 *
 * 只用：buildTools(defineTool,{dataDir}) 产出的工具接口 + 对外视图
 *      （registrySnapshot() / tagRegistryView(store,{dataDir}) / engram_object show）。
 * 所有写入都在 mkdtemp 临时库，绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 *
 * 运行：node kernel/tests/iter-038-r2-b2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes, readStore, tagRegistryView } from '../core.js'
import { registrySnapshot } from '../tag-registry.js'

const RUN = 'node kernel/tests/iter-038-r2-b2.test.mjs'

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

// ---------- 夹具：临时库（唯一写入位置） ----------
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-038-r2-b2-'))
ensureDefaultTypes(DIR)
const TOOLS = buildTools((definition) => definition, { dataDir: DIR, usageLog: false })

function call(name, args) {
  const tool = TOOLS.find((item) => item.name === name)
  assert.ok(tool, `工具不存在：${name}`)
  return tool.execute(args)
}

const rowOf = (id) => readStore(DIR).experiences.find((item) => item.id === id)
const hasDirection = (name) => registrySnapshot().groups.direction.some((entry) => entry.name === name)

const FAMILY = '写断言'
const OTHER_FAMILY = '跑测试'
const DIRECTION = '契约断言'
const OTHER_DIRECTION = '回归断言B2'

// ---------- 0. 前置夹具 ----------
let seed = null
function needSeed() {
  assert.ok(seed !== null, '前置准备失败，后续用例无法进行')
  return seed
}

check('前置：建 写断言 经验、登记其方向 契约断言、建 跑测试 经验', () => {
  const recA = call('engram_record', {
    intent: '给插件写契约断言B2',
    action: '按宿主契约写断言并跑绿B2',
    outcome: 'success',
    typeName: '开发',
    family: FAMILY,
  })
  assert.equal(typeof recA.id, 'string', `第一条经验没拿到 id：${JSON.stringify(recA)}`)
  assert.equal(rowOf(recA.id).family, FAMILY, '经验族应落 写断言')
  const label = call('engram_type', { action: 'label', id: recA.id, labels: [DIRECTION], facet: 'direction', family: FAMILY })
  assert.ok((label.labels || []).includes(DIRECTION), `方向没挂上：${JSON.stringify(label)}`)
  const recB = call('engram_record', {
    intent: '跑冒烟这条B2',
    action: '跑冒烟动作B2',
    outcome: 'success',
    typeName: '开发',
    family: OTHER_FAMILY,
  })
  assert.equal(typeof recB.id, 'string', `第二条经验没拿到 id：${JSON.stringify(recB)}`)
  seed = { recA, recB }
})

/* ================================================================== */
/* A. engram_record：普通记录回归 + 第1轮修复复验                          */
/* ================================================================== */

check('A1 engram_record 普通记录（显式合法族）仍落库且族正确（force 修复未误伤）', () => {
  const { recA } = needSeed()
  const row = rowOf(recA.id)
  assert.ok(row, '种子经验应落库')
  assert.equal(row.family, FAMILY)
  assert.equal(recA.skipped, undefined, `合法记录不应 skipped：${JSON.stringify(recA)}`)
  assert.equal(recA.tagWarning, undefined, `合法记录不应有 tagWarning：${recA.tagWarning}`)
})

check('A2 engram_record 普通记录（无族无标签）仍落库，且不瞎造族', () => {
  const out = call('engram_record', {
    intent: '斟酌措辞与节奏A2',
    action: '斟酌措辞与节奏A2',
    outcome: 'success',
    typeName: '开发',
  })
  assert.equal(typeof out.id, 'string', `无族普通记录应落库：${JSON.stringify(out)}`)
  const row = rowOf(out.id)
  assert.ok(row, '无族记录应真的落库')
  assert.equal(row.family, undefined, `推不出族时不该写 family，实际：${row.family}`)
  assert.deepEqual(row.context, [], `没给标签就不该有标签：${JSON.stringify(row.context)}`)
})

check('A3 engram_record 引用本族已登记方向：正常接受并落库（对照）', () => {
  const { recA } = needSeed()
  const out = call('engram_record', {
    intent: '同族方向接受B2',
    action: '按契约写断言并跑绿A3',
    outcome: 'success',
    typeName: '开发',
    family: FAMILY,
    context: [DIRECTION],
  })
  assert.equal(typeof out.id, 'string', `本族方向应可记录：${JSON.stringify(out)}`)
  const row = rowOf(out.id)
  assert.ok(row.context.includes(DIRECTION), `方向应落库：${JSON.stringify(row.context)}`)
  assert.equal(row.family, FAMILY)
  assert.ok(recA.id, '种子经验应存在')
})

check('A4 engram_record 跨族方向 + 显式族：skipped 不符，且不落库（修复复验）', () => {
  const out = call('engram_record', {
    intent: '跨族方向拒收B2',
    action: '按四轮跑测试B2',
    outcome: 'success',
    typeName: '开发',
    family: OTHER_FAMILY,
    context: [DIRECTION],
  })
  assert.equal(out.skipped, true, `跨族方向应拒记：${JSON.stringify(out)}`)
  assert.match(String(out.reason), /不符/u, `reason 应说明归属族不符：${out.reason}`)
  assert.equal(out.id, undefined, '被拒的记录不应有 id')
})

check('A5 engram_record 跨族方向 + force:true：仍 skipped（force 不绕方向）', () => {
  const out = call('engram_record', {
    intent: '跨族方向拒收B2（force）',
    action: '按四轮跑测试B2（force）',
    outcome: 'success',
    typeName: '开发',
    family: OTHER_FAMILY,
    context: [DIRECTION],
    force: true,
  })
  assert.equal(out.skipped, true, `force 不该绕过跨族方向校验：${JSON.stringify(out)}`)
  assert.match(String(out.reason), /不符/u, `reason 应说明归属族不符：${out.reason}`)
})

check('A6 engram_record 推导不出族时仍放行记录（计划书 §3.2 口径，作为 A7 的前置对照）', () => {
  const out = call('engram_record', {
    intent: '无族外族方向B2',
    action: '斟酌措辞与节拍B2',
    outcome: 'success',
    typeName: '开发',
    context: [DIRECTION],
  })
  assert.equal(typeof out.id, 'string', `规则表推导不出族的清晰做法应放行：${JSON.stringify(out)}`)
  const row = rowOf(out.id)
  assert.equal(row.family, undefined, `推不出族时不该瞎造 family：${row.family}`)
  assert.ok(row.context.includes(DIRECTION), '已登记方向作为标签应能落库（§3.2 放行口径）')
})

check('A7 [缺陷] engram_record 重记命中别族经验时未校验方向：外族方向被并进别族', () => {
  const base = call('engram_record', {
    intent: '合并方向检查B2',
    action: '跑冒烟合并动作B2',
    outcome: 'success',
    typeName: '开发',
    family: OTHER_FAMILY,
  })
  assert.equal(typeof base.id, 'string', `铺底经验应落库：${JSON.stringify(base)}`)
  const merged = call('engram_record', {
    intent: '合并方向检查B2',
    action: '跑冒烟合并动作B2',
    outcome: 'success',
    typeName: '开发',
    context: [DIRECTION],
  })
  const row = base.id ? rowOf(base.id) : undefined
  assert.ok(
    merged.skipped === true || /不符|不属于|方向/u.test(String(merged.tagWarning || '')),
    `这条会并进族「${OTHER_FAMILY}」的已有经验，却带了族「${FAMILY}」的方向「${DIRECTION}」；跨族方向应在合并路径同样拒收。实际回执 ${JSON.stringify(merged)}，行 family=${JSON.stringify(row && row.family)}，context=${JSON.stringify(row && row.context)}`,
  )
})

check('A8 engram_record force + 对象词族名：skipped 族名不合法（修复复验）', () => {
  const out = call('engram_record', {
    intent: 'force 对象词族B2',
    action: '按契约写断言A8',
    outcome: 'success',
    typeName: '开发',
    family: '代码',
    force: true,
  })
  assert.equal(out.skipped, true, `force 不该放行对象词族名：${JSON.stringify(out)}`)
  assert.match(String(out.reason), /族名不合法/u, `reason 应带族名不合法前缀：${out.reason}`)
  assert.match(String(out.reason), /对象词不能当族名/u, `reason 应说明对象词不能当族名：${out.reason}`)
})

check('A9 engram_record force + 泛词族名：skipped 族名不合法（修复复验）', () => {
  const out = call('engram_record', {
    intent: 'force 泛词族B2',
    action: '按契约写断言A9',
    outcome: 'success',
    typeName: '开发',
    family: '执行',
    force: true,
  })
  assert.equal(out.skipped, true, `force 不该放行泛词族名：${JSON.stringify(out)}`)
  assert.match(String(out.reason), /族名不合法/u, `reason 应带族名不合法前缀：${out.reason}`)
  assert.match(String(out.reason), /太泛/u, `reason 应说明族名太泛：${out.reason}`)
})

check('A10 engram_record force + 保留族名 未分族：skipped 保留族名（修复复验）', () => {
  const out = call('engram_record', {
    intent: 'force 保留族名B2',
    action: '按契约写断言A10',
    outcome: 'success',
    typeName: '开发',
    family: '未分族',
    force: true,
  })
  assert.equal(out.skipped, true, `force 不该放行保留族名：${JSON.stringify(out)}`)
  assert.match(String(out.reason), /保留族名/u, `reason 应说明未分族是保留族名：${out.reason}`)
})

check('A11 engram_record force + 裸单文件：仍可落库（force 仍覆盖记录门槛，回归）', () => {
  const out = call('engram_record', {
    intent: 'force 裸单文件B2',
    action: '改 b9.js',
    outcome: 'success',
    typeName: '开发',
    force: true,
  })
  assert.equal(typeof out.id, 'string', `force 应仍覆盖裸单文件门槛：${JSON.stringify(out)}`)
  assert.ok(rowOf(out.id), 'force 记录应真的落库')
})

check('A12 engram_record 裸命令/裸单文件 suggestion 含 engram_object（修复复验）', () => {
  const bareCmd = call('engram_record', { intent: '裸命令提示B2', action: 'git status', outcome: 'success', typeName: '开发' })
  assert.equal(bareCmd.skipped, true, `裸命令应拒记：${JSON.stringify(bareCmd)}`)
  assert.ok(String(bareCmd.suggestion).includes('engram_object'), `裸命令 suggestion 应指路 engram_object：${bareCmd.suggestion}`)
  const bareFile = call('engram_record', { intent: '裸单文件提示B2', action: '改 zz9.js', outcome: 'success', typeName: '开发' })
  assert.equal(bareFile.skipped, true, `裸单文件应拒记：${JSON.stringify(bareFile)}`)
  assert.ok(String(bareFile.suggestion).includes('engram_object'), `裸单文件 suggestion 应指路 engram_object：${bareFile.suggestion}`)
})

check('A13 engram_record 泛词动作标签（校验）不成为族：落 specificFamilyOf（修复复验）', () => {
  const out = call('engram_record', {
    intent: '泛词动作标签B2',
    action: '整理目录A13',
    outcome: 'success',
    typeName: '开发',
    context: ['校验'],
  })
  assert.equal(typeof out.id, 'string', `记录本身应落库：${JSON.stringify(out)}`)
  const row = rowOf(out.id)
  assert.equal(row.family, '整理目录', `泛词「校验」不该当族，应按动作文本落 整理目录：${row.family}`)
  assert.notEqual(row.family, '校验', '泛词动作标签不该变成族')
})

check('A14 engram_record 非泛词动作标签（技能沉淀）仍成为族（回归：跳泛词不误伤）', () => {
  const out = call('engram_record', {
    intent: '非泛词动作标签B2',
    action: '斟酌措辞与节拍A14',
    outcome: 'success',
    typeName: '开发',
    context: ['技能沉淀'],
  })
  assert.equal(typeof out.id, 'string', `记录应落库：${JSON.stringify(out)}`)
  assert.equal(rowOf(out.id).family, '技能沉淀', '非泛词动作标签仍应成为族')
})

check('A15 engram_record 族名别名 git push → 规范化 git 推送（回归：新校验不影响归一）', () => {
  const out = call('engram_record', {
    intent: '别名族B2',
    action: '按流程推代码A15',
    outcome: 'success',
    typeName: '开发',
    family: 'git push',
  })
  assert.equal(typeof out.id, 'string', `别名族应可记录：${JSON.stringify(out)}`)
  assert.equal(rowOf(out.id).family, 'git 推送', '族名应按别名表规范化')
})

check('A16 engram_record 显式族优先于 context 动作标签（回归）', () => {
  const out = call('engram_record', {
    intent: '显式族优先B2',
    action: '斟酌措辞与节拍A16',
    outcome: 'success',
    typeName: '开发',
    family: FAMILY,
    context: ['技能沉淀'],
  })
  assert.equal(typeof out.id, 'string', `显式族记录应落库：${JSON.stringify(out)}`)
  assert.equal(rowOf(out.id).family, FAMILY, '显式族应优先于 context 动作标签')
})

/* ================================================================== */
/* B. engram_type：labels 参数与方向登记受控                               */
/* ================================================================== */

check('B1 engram_type 工具声明含 labels 参数（array）（修复复验）', () => {
  const tool = TOOLS.find((item) => item.name === 'engram_type')
  assert.ok(tool && tool.parameters, 'engram_type 工具不存在或缺参数声明')
  assert.ok(tool.parameters.labels, `engram_type 参数声明缺 labels：${Object.keys(tool.parameters).join(',')}`)
  assert.equal(tool.parameters.labels.type, 'array', `labels 参数类型应为 array：${JSON.stringify(tool.parameters.labels)}`)
})

check('B2 engram_type label：labels 数组登记新方向并挂到同族经验（修复复验）', () => {
  const { recA } = needSeed()
  const out = call('engram_type', { action: 'label', id: recA.id, labels: ['探针先行B2'], facet: 'direction', family: FAMILY })
  assert.ok((out.labels || []).includes('探针先行B2'), `labels 数组没挂上：${JSON.stringify(out)}`)
  assert.ok((out.tags || []).includes('探针先行B2'), `tags 回执也没挂上：${JSON.stringify(out)}`)
  assert.equal(hasDirection('探针先行B2'), true, '新方向应登记进词表')
})

check('B3 engram_type label：labels 传字符串仍兼容', () => {
  const { recA } = needSeed()
  const out = call('engram_type', { action: 'label', id: recA.id, labels: OTHER_DIRECTION, facet: 'direction', family: FAMILY })
  assert.ok((out.labels || []).includes(OTHER_DIRECTION), `字符串 labels 没挂上：${JSON.stringify(out)}`)
})

check('B4 engram_type label：facet=direction 缺 family → 抛错', () => {
  const { recA } = needSeed()
  assert.throws(
    () => call('engram_type', { action: 'label', id: recA.id, labels: ['缺族方向B2'], facet: 'direction' }),
    /必须给 family/u,
  )
})

check('B5 engram_type label：facet=direction + 对象词族名 → 抛错', () => {
  const { recA } = needSeed()
  assert.throws(
    () => call('engram_type', { action: 'label', id: recA.id, labels: ['坏族方向B2'], facet: 'direction', family: '代码' }),
    /对象词不能当族名/u,
  )
})

check('B6 engram_type label：facet=direction + 未登记族 → 抛错且不落词表（修复复验）', () => {
  const { recA } = needSeed()
  assert.throws(
    () => call('engram_type', { action: 'label', id: recA.id, labels: ['未登记族方向B2'], facet: 'direction', family: '从未登记族B2' }),
    /未登记/u,
  )
  assert.equal(hasDirection('未登记族方向B2'), false, '归属族未登记时方向也不该落词表')
})

check('B7 engram_type label：engram_family create 的空族可登记方向（familyIsKnown 认注册表）', () => {
  const created = call('engram_family', { action: 'create', family: '空族方向乙' })
  assert.equal(created.created, true, `空族应登记：${JSON.stringify(created)}`)
  const noFamily = call('engram_record', {
    intent: '空族方向挂载B2',
    action: '斟酌措辞与节拍B7',
    outcome: 'success',
    typeName: '开发',
  })
  assert.equal(rowOf(noFamily.id).family, undefined, '铺底行必须无族')
  const out = call('engram_type', { action: 'label', id: noFamily.id, labels: ['空族方向乙方向'], facet: 'direction', family: '空族方向乙' })
  assert.ok((out.labels || []).includes('空族方向乙方向'), `只登记了空族的族也应可登记方向：${JSON.stringify(out)}`)
  assert.equal(hasDirection('空族方向乙方向'), true)
})

check('B8 engram_type label：跨族方向挂到经验 → 抛错且不写 context（修复复验）', () => {
  const base = call('engram_record', {
    intent: '跨族挂方向B8',
    action: '跑冒烟动作B8',
    outcome: 'success',
    typeName: '开发',
    family: OTHER_FAMILY,
  })
  assert.equal(typeof base.id, 'string', `铺底经验应落库：${JSON.stringify(base)}`)
  assert.throws(() => call('engram_type', { action: 'label', id: base.id, labels: [DIRECTION] }), /不符/u)
  const row = rowOf(base.id)
  assert.equal((row.context || []).includes(DIRECTION), false, `被拒方向不应写进 context：${JSON.stringify(row.context)}`)
})

check('B9 engram_type labels 视图/词表快照：新方向带 facet=direction 与 family', () => {
  const catalog = call('engram_type', { action: 'labels' })
  const hit = (catalog.labels || []).find((item) => item.name === '探针先行B2')
  assert.ok(hit, `engram_type labels 应能看到新方向：${JSON.stringify(catalog).slice(0, 300)}`)
  assert.equal(hit.facet, 'direction', `新方向的面应为 direction：${JSON.stringify(hit)}`)
  const snapshot = registrySnapshot()
  const entry = snapshot.groups.direction.find((item) => item.name === '探针先行B2')
  assert.ok(entry, 'registrySnapshot 的 direction 组应含新方向')
  assert.equal(entry.family, FAMILY, `方向条目应带归属族：${JSON.stringify(entry)}`)
})

check('B10 [缺陷] engram_type label 失败（跨族方向）后新方向已登记：半写可被 engram_object 使用', () => {
  const base = call('engram_record', {
    intent: '半写方向铺底B10',
    action: '跑冒烟动作B10',
    outcome: 'success',
    typeName: '开发',
    family: OTHER_FAMILY,
  })
  assert.equal(typeof base.id, 'string', `铺底经验应落库：${JSON.stringify(base)}`)
  let thrown = null
  try {
    call('engram_type', { action: 'label', id: base.id, labels: ['半写方向B10', DIRECTION], facet: 'direction', family: OTHER_FAMILY })
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown !== null, '混入他族方向应抛错')
  assert.match(String(thrown.message), /不符/u)
  assert.equal(rowOf(base.id).context.includes(DIRECTION), false, '失败调用不应改性经验')
  assert.equal(hasDirection('半写方向B10'), false, `整次调用失败了，新方向「半写方向B10」不该留在词表（半写）；实际词表里已有：${JSON.stringify(registrySnapshot().groups.direction.filter((item) => item.name === '半写方向B10'))}`)
  assert.throws(
    () => call('engram_object', { action: 'create', object: '半写方向对象B10', chain: [{ family: OTHER_FAMILY, direction: '半写方向B10' }] }),
    /方向/u,
    '登记失败的半写方向不该能被 engram_object 使用',
  )
})

check('B11 [缺陷] engram_type label 失败（合并超 8 个）后新标签仍被登记：词表半写', () => {
  const many = call('engram_record', {
    intent: '八标签经验B2',
    action: '写八标签经验B2',
    outcome: 'success',
    typeName: '开发',
    family: FAMILY,
    context: ['一甲', '一乙', '一丙', '一丁', '一戊', '一己', '一庚'],
  })
  assert.equal(typeof many.id, 'string', `铺底经验应落库：${JSON.stringify(many)}`)
  assert.throws(
    () => call('engram_type', { action: 'label', id: many.id, labels: ['一辛', '一壬'], facet: 'topic' }),
    /最多 8 个/u,
  )
  const leaked = registrySnapshot().groups.topic.some((item) => item.name === '一壬')
  assert.equal(leaked, false, '整次调用因标签超限失败，新标签「一壬」不该留在词表（半写）')
})

/* ================================================================== */
/* C. engram_object：族名/方向受控 + 自动建族不留半成品                     */
/* ================================================================== */

check('C1 engram_object create：合法族+方向落库，show 的 step 带 direction', () => {
  const out = call('engram_object', {
    action: 'create',
    object: '给课件写契约断言B2',
    chain: [{ family: FAMILY, direction: DIRECTION, note: '先读宿主契约' }],
  })
  assert.match(String(out.id), /^ob_/u, `create 应返回对象 id：${JSON.stringify(out)}`)
  const shown = call('engram_object', { action: 'show', object: out.id })
  const step = shown.chains[0].steps[0]
  assert.equal(step.family, FAMILY)
  assert.equal(step.direction, DIRECTION, `objectView 的 step 应带 direction：${JSON.stringify(step)}`)
})

check('C2 engram_object create：不给 direction 仍可建（方向可选），且无 direction 字段', () => {
  const out = call('engram_object', {
    action: 'create',
    object: '整理竞赛素材B2',
    chain: [{ family: FAMILY, note: '先列清单' }],
  })
  assert.match(String(out.id), /^ob_/u, `不带 direction 应可建：${JSON.stringify(out)}`)
  const shown = call('engram_object', { action: 'show', object: out.id })
  assert.equal(Object.prototype.hasOwnProperty.call(shown.chains[0].steps[0], 'direction'), false, '没给方向的步不该硬塞 direction 字段')
})

check('C3 engram_object：对象词族名 → 抛错且不建对象', () => {
  assert.throws(
    () => call('engram_object', { action: 'create', object: '非法族对象B2', chain: [{ family: '代码' }] }),
    /对象词不能当族名/u,
  )
  const listed = call('engram_object', { action: 'list' })
  assert.equal(listed.objects.some((row) => row.object === '非法族对象B2'), false, '被拒的对象不该落库')
})

check('C4 engram_object：未登记 direction → 抛错', () => {
  assert.throws(
    () => call('engram_object', {
      action: 'create',
      object: '自由方向对象B2',
      chain: [{ family: FAMILY, direction: '自由文本方向B2' }],
    }),
    /已登记的方向标签/u,
  )
  const listed = call('engram_object', { action: 'list' })
  assert.equal(listed.objects.some((row) => row.object === '自由方向对象B2'), false)
})

check('C5 engram_object：他族 direction → 抛错（不属于）', () => {
  assert.throws(
    () => call('engram_object', {
      action: 'create',
      object: '跨族方向对象B2',
      chain: [{ family: OTHER_FAMILY, direction: DIRECTION }],
    }),
    /不属于/u,
  )
})

check('C6 engram_object 自动登记合法新族：后续可为该族登记方向（回归）', () => {
  const out = call('engram_object', { action: 'create', object: '自动族对象B2', chain: [{ family: '自动族乙' }] })
  assert.match(String(out.id), /^ob_/u, `合法新族应允许自动登记：${JSON.stringify(out)}`)
  const noFamily = call('engram_record', {
    intent: '自动族方向挂载B2',
    action: '斟酌措辞与节拍C6',
    outcome: 'success',
    typeName: '开发',
  })
  assert.equal(rowOf(noFamily.id).family, undefined)
  const label = call('engram_type', { action: 'label', id: noFamily.id, labels: ['自动方向乙'], facet: 'direction', family: '自动族乙' })
  assert.ok((label.labels || []).includes('自动方向乙'), `engram_object 自动登记的族也应被 familyIsKnown 认到：${JSON.stringify(label)}`)
})

check('C7 engram_object 建对象失败不留半族：新族+非法族两步失败后新族未登记', () => {
  assert.throws(
    () => call('engram_object', { action: 'create', object: '半族对象B2', chain: [{ family: '半写族乙' }, { family: '代码' }] }),
    /对象词不能当族名/u,
  )
  const listed = call('engram_object', { action: 'list' })
  assert.equal(listed.objects.some((row) => row.object === '半族对象B2'), false, '两步 create 失败不应落对象')
  const noFamily = call('engram_record', {
    intent: '半族方向挂载B2',
    action: '斟酌措辞与节拍C7',
    outcome: 'success',
    typeName: '开发',
  })
  assert.equal(rowOf(noFamily.id).family, undefined)
  assert.throws(
    () => call('engram_type', { action: 'label', id: noFamily.id, labels: ['半写方向乙'], facet: 'direction', family: '半写族乙' }),
    /未登记/u,
    '失败的 create 不应把第一步行过的合法族登记进注册表',
  )
})

check('C8 engram_object branch：非法方向抛错且不挂分支', () => {
  const made = call('engram_object', {
    action: 'create',
    object: '分支方向对象B2',
    chain: [{ family: FAMILY, outcome: 'failed', note: '先失败一次' }],
  })
  assert.match(String(made.id), /^ob_/u, `铺底对象应建成：${JSON.stringify(made)}`)
  assert.throws(
    () => call('engram_object', {
      action: 'branch',
      object: made.id,
      chainIndex: 1,
      stepPath: [1],
      when: '宿主契约里没有该字段',
      steps: [{ family: OTHER_FAMILY, direction: DIRECTION }],
    }),
    /不属于/u,
  )
  const shown = call('engram_object', { action: 'show', object: made.id })
  assert.equal((shown.chains[0].steps[0].branches || []).length, 0, '被拒的分支不该挂上')
})

check('C9 engram_object：保留族名/空族名 → 抛错', () => {
  assert.throws(
    () => call('engram_object', { action: 'create', object: '保留族名对象B2', chain: [{ family: '未分族' }] }),
    /保留族名/u,
  )
  assert.throws(
    () => call('engram_object', { action: 'create', object: '空族名对象B2', chain: [{ note: '没族名' }] }),
    /每一步都要有族名/u,
  )
})

check('C10 engram_object/engram_family：v 前缀版本号族名 → 抛错（修复复验）', () => {
  assert.throws(
    () => call('engram_object', { action: 'create', object: '版本对象B2', chain: [{ family: 'v1.2' }] }),
    /版本号/u,
  )
  assert.throws(() => call('engram_family', { action: 'create', family: 'v1.2' }), /版本号/u)
})

/* ================================================================== */
/* D. 对外视图                                                         */
/* ================================================================== */

check('D1 registrySnapshot：facets 含 direction、required=[]、direction 条目带 family', () => {
  const snapshot = registrySnapshot()
  assert.deepEqual(snapshot.facets, ['action', 'direction', 'topic', 'quality'], `facets 不对：${JSON.stringify(snapshot.facets)}`)
  assert.deepEqual(snapshot.required, [], `required 应为空数组：${JSON.stringify(snapshot.required)}`)
  assert.ok(Array.isArray(snapshot.groups.direction), 'groups.direction 应为数组')
  assert.equal(snapshot.labels.direction, '方向/场景')
  const entry = snapshot.groups.direction.find((item) => item.name === '探针先行B2')
  assert.ok(entry, 'direction 组应含已登记方向')
  assert.equal(entry.code, undefined, '快照不应泄漏内部字段')
  assert.equal(entry.family, FAMILY, `direction 条目应带归属族：${JSON.stringify(entry)}`)
})

check('D2 tagRegistryView：facets/required/emptyFacets/direction 分组', () => {
  const store = readStore(DIR)
  const view = tagRegistryView(store, { dataDir: DIR })
  assert.ok(view.facets.includes('direction'), `facets 应含 direction：${JSON.stringify(view.facets)}`)
  assert.deepEqual(view.required, [], `required 应为空数组：${JSON.stringify(view.required)}`)
  assert.deepEqual(view.emptyFacets, [], 'required 为空时不应有缺面提示')
  assert.ok(Array.isArray(view.groups.direction), 'groups.direction 应为数组')
  assert.ok(Array.isArray(view.groups.action), 'action 分组也应存在')
  const names = view.groups.direction.map((item) => item.name)
  for (const name of [DIRECTION, '探针先行B2', OTHER_DIRECTION]) {
    assert.ok(names.includes(name), `direction 分组应含「${name}」：${JSON.stringify(names)}`)
  }
  assert.equal(view.labels.direction, '方向/场景')
})

check('D3 objectView：主干与分支 step 都带 direction', () => {
  const made = call('engram_object', {
    action: 'create',
    object: '分支展示对象B2',
    chain: [{ family: FAMILY, direction: '探针先行B2', outcome: 'failed' }],
  })
  assert.match(String(made.id), /^ob_/u, `铺底对象应建成：${JSON.stringify(made)}`)
  call('engram_object', {
    action: 'branch',
    object: made.id,
    chainIndex: 1,
    stepPath: [1],
    when: '契约里没有该字段',
    steps: [{ family: FAMILY, direction: OTHER_DIRECTION }],
  })
  const shown = call('engram_object', { action: 'show', object: made.id })
  const step = shown.chains[0].steps[0]
  assert.equal(step.direction, '探针先行B2')
  assert.equal(step.outcome, 'failed')
  assert.equal(step.branches[0].steps[0].direction, OTHER_DIRECTION, `分支步应带 direction：${JSON.stringify(step.branches[0])}`)
})

// ---------- 收尾 ----------
fs.rmSync(DIR, { recursive: true, force: true })

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String((item.error && item.error.message) || item.error)}`)
  }
}
process.exit(failed === 0 ? 0 : 1)
