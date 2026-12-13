/**
 * 0.38 B1 黑盒：记录链路（族名校验 / 对象流水拦截）+ 对象链（步方向受控）
 *             + 方向标签登记（facet=direction + family）+ 对外视图（registrySnapshot / tagRegistryView / objectView）。
 *
 * 验证面（只经对外接口，不摸内核内部实现）：
 *   1) 工具接口 —— buildTools 产出的 engram_record / engram_object / engram_type / engram_family 的入参与回执；
 *   2) 对外视图 —— registrySnapshot()、tagRegistryView(store, {dataDir})、engram_object show（objectView）。
 * 不 import family-name / family-tools / objects 内部函数与常量。
 *
 * 写入链路一律用 mkdtemp 夹具，绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 * 运行：node kernel/tests/iter-038-b1-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes, readStore, tagRegistryView } from '../core.js'
import { registrySnapshot } from '../tag-registry.js'

const RUN = 'node kernel/tests/iter-038-b1-blackbox.test.mjs'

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
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-038-b1-'))
ensureDefaultTypes(DIR)
const TOOLS = buildTools((definition) => definition, { dataDir: DIR, usageLog: false })

function call(name, args) {
  const tool = TOOLS.find((item) => item.name === name)
  assert.ok(tool, `工具不存在：${name}`)
  return tool.execute(args)
}

const FAMILY = '跑测试'
const OTHER_FAMILY = '写断言'
const DIRECTION = '回归断言'
const OTHER_DIRECTION = '契约断言'

/** 前置产物：两条经验 + 两个按族登记的方向标签。 */
let prep = null
function needPrep() {
  assert.ok(prep !== null, '前置准备失败，后续用例无法进行')
  return prep
}

check('前置：engram_record 建 跑测试/写断言 两条经验，engram_type label 按族登记两个方向', () => {
  const recA = call('engram_record', {
    intent: '给动画做深蓝色调 PPT',
    action: '先定主题色再排版',
    outcome: 'success',
    typeName: '开发',
    family: FAMILY,
    context: ['四轮测试'],
  })
  assert.equal(typeof recA.id, 'string', `第一条经验没拿到 id：${JSON.stringify(recA)}`)
  const recB = call('engram_record', {
    intent: '给课件补契约断言',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    typeName: '开发',
    family: OTHER_FAMILY,
  })
  assert.equal(typeof recB.id, 'string', `第二条经验没拿到 id：${JSON.stringify(recB)}`)
  const labelA = call('engram_type', { action: 'label', id: recA.id, labels: [DIRECTION], facet: 'direction', family: FAMILY })
  assert.ok((labelA.labels || []).includes(DIRECTION), `方向没挂上：${JSON.stringify(labelA)}`)
  const labelB = call('engram_type', { action: 'label', id: recB.id, labels: [OTHER_DIRECTION], facet: 'direction', family: OTHER_FAMILY })
  assert.ok((labelB.labels || []).includes(OTHER_DIRECTION), `方向没挂上：${JSON.stringify(labelB)}`)
  prep = { recA, recB }
})

// ---------- A. engram_record：族名校验 + 对象流水拦截 ----------
check('A1 engram_record：合法族 + 主题标签，回执无「缺动作」tagWarning', () => {
  const { recA } = needPrep()
  assert.equal(recA.skipped, undefined, `合法族不应被拒记：${JSON.stringify(recA)}`)
  assert.equal(recA.tagWarning, undefined, `有族时不应回 tagWarning，实际：${recA.tagWarning}`)
  assert.equal(JSON.stringify(recA).includes('再补一个动作标签'), false, '回执不应再要动作标签')
})

check('A2 engram_record：对象词当族名 → skipped 并指路 engram_object', () => {
  const out = call('engram_record', {
    intent: '给动画做深蓝色调 PPT',
    action: '先定主题色再排版',
    outcome: 'success',
    typeName: '开发',
    family: '代码',
  })
  assert.equal(out.skipped, true, `对象词族名应拒记：${JSON.stringify(out)}`)
  assert.match(String(out.reason), /对象词不能当族名/u, `reason 应说明对象词不能当族名：${out.reason}`)
  assert.ok(String(out.suggestion).includes('engram_object'), `suggestion 应指路 engram_object：${out.suggestion}`)
})

check('A3 engram_record：裸泛词当族名 → skipped 且提示「族名太泛」', () => {
  const out = call('engram_record', {
    intent: '给动画做深蓝色调 PPT',
    action: '先定主题色再排版',
    outcome: 'success',
    typeName: '开发',
    family: '执行',
  })
  assert.equal(out.skipped, true, `泛词族名应拒记：${JSON.stringify(out)}`)
  assert.match(String(out.reason), /族名太泛/u, `reason 应说明族名太泛：${out.reason}`)
})

check('A4 engram_record：裸单文件编辑（改 a.js）→ 拒记并指路 engram_object', () => {
  const out = call('engram_record', {
    intent: '调整动画页样式',
    action: '改 a.js',
    outcome: 'success',
    typeName: '开发',
  })
  assert.equal(out.skipped, true, `单文件编辑应拒记：${JSON.stringify(out)}`)
  assert.match(String(out.reason), /单文件编辑/u, `reason 应说明单文件编辑无技法：${out.reason}`)
  assert.ok(String(out.suggestion).includes('engram_object'), `suggestion 应指路 engram_object：${out.suggestion}`)
})

check('A5 engram_record：裸标识符（workflow / schedule_create）→ 拒记并指路 engram_object', () => {
  for (const action of ['workflow', 'schedule_create']) {
    const out = call('engram_record', {
      intent: '把多轮任务编排起来',
      action,
      outcome: 'success',
      typeName: '开发',
    })
    assert.equal(out.skipped, true, `裸标识符「${action}」应拒记：${JSON.stringify(out)}`)
    assert.match(String(out.reason), /裸工具名|裸命令/u, `reason 应说明裸工具名/命令：${out.reason}`)
    assert.ok(String(out.suggestion).includes('engram_object'), `suggestion 应指路 engram_object：${out.suggestion}`)
  }
})

check('A6 engram_record：裸命令（git status）→ 拒记并指路 engram_object', () => {
  const out = call('engram_record', {
    intent: '看一眼仓库状态',
    action: 'git status',
    outcome: 'success',
    typeName: '开发',
  })
  assert.equal(out.skipped, true, `裸命令应拒记：${JSON.stringify(out)}`)
  assert.ok(String(out.suggestion).includes('engram_object'), `suggestion 应指路 engram_object：${out.suggestion}`)
})

check('A7 engram_record：force 豁免裸单文件拦截（force:true 可落库）', () => {
  const out = call('engram_record', {
    intent: '调整动画页样式',
    action: '改 b.js',
    outcome: 'success',
    typeName: '开发',
    force: true,
  })
  assert.equal(typeof out.id, 'string', `force 应放行：${JSON.stringify(out)}`)
  assert.equal(out.skipped, undefined)
})

check('A8 engram_record：负面结果豁免裸标识符拦截（outcome=failed 落库）', () => {
  const out = call('engram_record', {
    intent: '把多轮任务编排起来',
    action: 'workflow',
    outcome: 'failed',
    typeName: '开发',
  })
  assert.equal(typeof out.id, 'string', `负面结果应放行：${JSON.stringify(out)}`)
  assert.equal(out.skipped, undefined)
})

check('A9 engram_record：用户口径豁免裸标识符拦截（intent 含「以后都」落库）', () => {
  const out = call('engram_record', {
    intent: '以后都走 workflow 编排',
    action: 'workflow',
    outcome: 'success',
    typeName: '开发',
  })
  assert.equal(typeof out.id, 'string', `用户口径应放行：${JSON.stringify(out)}`)
  assert.equal(out.skipped, undefined)
})

check('A10 engram_record：origin=auto 豁免裸标识符拦截（自动记录暂放行）', () => {
  const out = call('engram_record', {
    intent: '把多轮任务编排起来',
    action: 'workflow',
    outcome: 'success',
    typeName: '开发',
    origin: 'auto',
  })
  assert.equal(typeof out.id, 'string', `origin=auto 应放行：${JSON.stringify(out)}`)
  assert.equal(out.skipped, undefined)
})

check('A11 engram_record：清晰技法（即使规则表没收录）不被误拦', () => {
  const out = call('engram_record', {
    intent: '给动画做深蓝色调 PPT',
    action: '改 X 逻辑以解决 Y',
    outcome: 'success',
    typeName: '开发',
  })
  assert.equal(typeof out.id, 'string', `清晰技法应放行：${JSON.stringify(out)}`)
  assert.equal(out.skipped, undefined)
})

// ---------- B. engram_object：create / append / branch + 步方向受控 ----------
let objectNoDirection = null
let objectWithDirection = null
let objectBranch = null

check('B1 engram_object create：合法族 + 合法方向落库，show 回 views 带 direction', () => {
  const out = call('engram_object', {
    action: 'create',
    object: '给课件补契约断言这件任务',
    chain: [{ family: OTHER_FAMILY, direction: OTHER_DIRECTION, note: '先读宿主契约' }],
  })
  assert.match(String(out.id), /^ob_/u, `create 应返回对象 id：${JSON.stringify(out)}`)
  assert.equal(out.steps, 1)
  objectWithDirection = out
  const shown = call('engram_object', { action: 'show', object: out.id })
  const step = shown.chains[0].steps[0]
  assert.equal(step.family, OTHER_FAMILY, `step.family 应为族名：${JSON.stringify(step)}`)
  assert.equal(step.direction, OTHER_DIRECTION, `objectView 的 step 应带 direction：${JSON.stringify(step)}`)
  assert.equal(step.note, '先读宿主契约')
})

check('B2 engram_object create：不给 direction 仍可建（本槽方向可选）', () => {
  const out = call('engram_object', {
    action: 'create',
    object: '整理竞赛素材这事',
    chain: [{ family: OTHER_FAMILY, note: '先列清单' }],
  })
  assert.match(String(out.id), /^ob_/u, `不带 direction 应可建：${JSON.stringify(out)}`)
  objectNoDirection = out
  const shown = call('engram_object', { action: 'show', object: out.object })
  assert.equal(shown.chains[0].steps[0].direction, undefined, '没给方向就不该落 direction')
})

check('B3 engram_object append：不给 chainIndex → 追一条新链', () => {
  const out = call('engram_object', {
    action: 'append',
    object: '整理竞赛素材这事',
    chain: [{ family: OTHER_FAMILY, direction: OTHER_DIRECTION, note: '再补一条链' }],
    note: '第二轮',
  })
  assert.equal(out.at.chainIndex, 2, `新链应是第 2 条：${JSON.stringify(out.at)}`)
  assert.equal(out.at.steps, 1, `新链应有 1 步：${JSON.stringify(out.at)}`)
  assert.equal(out.chains, 2)
  const shown = call('engram_object', { action: 'show', object: '整理竞赛素材这事' })
  assert.equal(shown.chains.length, 2)
  assert.equal(shown.chains[1].steps[0].direction, OTHER_DIRECTION)
})

check('B4 engram_object append：给 chainIndex → 往该链末尾补一步', () => {
  const out = call('engram_object', {
    action: 'append',
    object: '整理竞赛素材这事',
    chainIndex: 1,
    chain: [{ family: OTHER_FAMILY, note: '第三步' }],
  })
  assert.equal(out.at.newChain, false, `补步不应新建链：${JSON.stringify(out)}`)
  assert.equal(out.at.stepIndex, 2, `应补到第 2 步：${JSON.stringify(out.at)}`)
  assert.equal(out.chains, 2, '链数不该变')
  const shown = call('engram_object', { action: 'show', object: '整理竞赛素材这事' })
  assert.equal(shown.chains[0].steps.length, 2)
})

check('B5 engram_object branch：给 failed 步挂分支，分支步也带 direction', () => {
  const made = call('engram_object', {
    action: 'create',
    object: '给插件写契约断言这件任务',
    chain: [{ family: OTHER_FAMILY, direction: OTHER_DIRECTION, note: '先读宿主契约', outcome: 'failed' }],
  })
  objectBranch = made
  const out = call('engram_object', {
    action: 'branch',
    object: made.id,
    chainIndex: 1,
    stepPath: [1],
    when: '宿主契约里没有该接口的返回字段',
    steps: [{ family: OTHER_FAMILY, direction: OTHER_DIRECTION, note: '改用事件表回推' }],
  })
  assert.equal(out.branches, 1, `应挂 1 条分支：${JSON.stringify(out)}`)
  assert.equal(out.depth, 1)
  const shown = call('engram_object', { action: 'show', object: made.id })
  const step = shown.chains[0].steps[0]
  assert.equal(step.outcome, 'failed')
  assert.equal(step.branches[0].when, '宿主契约里没有该接口的返回字段')
  assert.equal(step.branches[0].steps[0].direction, OTHER_DIRECTION, `分支步应带 direction：${JSON.stringify(step.branches[0])}`)
})

check('B6 engram_object branch：只能给 outcome=failed 的步骤挂分支', () => {
  assert.throws(
    () => call('engram_object', {
      action: 'branch',
      object: '整理竞赛素材这事',
      chainIndex: 1,
      stepPath: [1],
      when: '素材目录不存在',
      steps: [{ family: OTHER_FAMILY }],
    }),
    /failed/u,
  )
})

check('B7 engram_object：对象词当族名 → 抛错且不自动建违规族', () => {
  assert.throws(
    () => call('engram_object', {
      action: 'create',
      object: '非法族名任务',
      chain: [{ family: '代码' }],
    }),
    /对象词不能当族名/u,
  )
  const listed = call('engram_object', { action: 'list' })
  assert.equal(listed.objects.some((row) => row.object === '非法族名任务'), false, '失败的对象不应落库')
})

check('B8 engram_object：裸泛词当族名 → 抛错', () => {
  assert.throws(
    () => call('engram_object', {
      action: 'create',
      object: '泛词族名任务',
      chain: [{ family: '执行' }],
    }),
    /族名太泛/u,
  )
})

check('B9 engram_object：未登记的 direction（自由文本）→ 抛错', () => {
  assert.throws(
    () => call('engram_object', {
      action: 'create',
      object: '自由方向任务',
      chain: [{ family: OTHER_FAMILY, direction: '自由文本方向' }],
    }),
    /已登记的方向标签/u,
  )
})

check('B10 engram_object：direction 归属族与步族不符 → 抛错', () => {
  assert.throws(
    () => call('engram_object', {
      action: 'create',
      object: '跨族方向任务',
      chain: [{ family: FAMILY, direction: OTHER_DIRECTION }],
    }),
    /不属于/u,
  )
})

// ---------- C. engram_type label：方向登记受控 ----------
check('C0 engram_type 工具接口：action=label 的入参声明里有 labels（模型靠声明知道怎么挂标签）', () => {
  const tool = TOOLS.find((item) => item.name === 'engram_type')
  assert.ok(tool && tool.parameters, 'engram_type 工具不存在或缺参数声明')
  assert.ok(tool.parameters.labels, `engram_type 参数声明缺 labels：${Object.keys(tool.parameters).join(',')}`)
})

check('C1 engram_type label：facet=direction 缺 family → 抛错', () => {
  const { recA } = needPrep()
  assert.throws(
    () => call('engram_type', { action: 'label', id: recA.id, labels: ['缺族方向'], facet: 'direction' }),
    /必须给 family/u,
  )
})

check('C2 engram_type label：facet=direction + 非法族名 → 抛错', () => {
  const { recA } = needPrep()
  assert.throws(
    () => call('engram_type', { action: 'label', id: recA.id, labels: ['坏族方向'], facet: 'direction', family: '代码' }),
    /对象词不能当族名/u,
  )
})

check('C3 engram_type label：方向归属族与经验族不符 → 抛错', () => {
  const { recA } = needPrep()
  assert.throws(
    () => call('engram_type', { action: 'label', id: recA.id, labels: [OTHER_DIRECTION] }),
    /不符/u,
  )
})

check('C4 engram_type label：合法登记的方向可挂到同族经验上，并出现在 labels 视图', () => {
  const { recA } = needPrep()
  const out = call('engram_type', { action: 'label', id: recA.id, labels: ['探针先行'], facet: 'direction', family: FAMILY })
  assert.ok((out.labels || []).includes('探针先行'), `方向应挂到经验：${JSON.stringify(out)}`)
  const catalog = call('engram_type', { action: 'labels' })
  const row = (catalog.labels || []).find((item) => item.name === '探针先行')
  assert.ok(row, `engram_type labels 应能看到刚登记的方向：${JSON.stringify(catalog).slice(0, 300)}`)
  assert.equal(row.facet, 'direction')
})

// ---------- D. engram_family create：族名校验 ----------
check('D1 engram_family create：合法族名 ok 且可重复 create 判已存在', () => {
  const first = call('engram_family', { action: 'create', family: '跑冒烟' })
  assert.equal(first.family, '跑冒烟')
  assert.equal(first.created, true, `首次 create 应 created=true：${JSON.stringify(first)}`)
  const second = call('engram_family', { action: 'create', family: '跑冒烟' })
  assert.equal(second.created, false, `重复 create 应 created=false：${JSON.stringify(second)}`)
  const listed = call('engram_family', { action: 'list' })
  assert.ok((listed.families || []).some((item) => item.family === '跑冒烟'), `list 应能看到空族：${JSON.stringify(listed).slice(0, 300)}`)
})

check('D2 engram_family create：对象词族名 → 抛错', () => {
  assert.throws(() => call('engram_family', { action: 'create', family: '代码' }), /对象词不能当族名/u)
})

check('D3 engram_family create：裸泛词族名 → 抛错', () => {
  assert.throws(() => call('engram_family', { action: 'create', family: '执行' }), /族名太泛/u)
})

check('D4 engram_family create：超长族名 → 抛错', () => {
  assert.throws(() => call('engram_family', { action: 'create', family: '这是一个很长很长的动作族名字' }), /最多 12 字/u)
})

check('D5 engram_family create：空族名 / 保留族名 → 抛错', () => {
  assert.throws(() => call('engram_family', { action: 'create', family: '' }), /不能为空/u)
  assert.throws(() => call('engram_family', { action: 'create', family: '未分族' }), /保留族名/u)
})

// ---------- E. 对外视图 ----------
check('E1 registrySnapshot：facets 含 direction、required=[]、direction 分组存在', () => {
  const snapshot = registrySnapshot()
  assert.ok(Array.isArray(snapshot.facets), 'facets 应为数组')
  assert.ok(snapshot.facets.includes('direction'), `facets 应含 direction：${JSON.stringify(snapshot.facets)}`)
  assert.deepEqual(snapshot.required, [], `required 应为空数组：${JSON.stringify(snapshot.required)}`)
  assert.ok(Array.isArray(snapshot.groups.direction), 'groups.direction 应为数组')
  assert.equal(snapshot.labels.direction, '方向/场景')
})

check('E2 tagRegistryView：facets 含 direction、required=[]、direction 分组存在', () => {
  const store = readStore(DIR)
  const view = tagRegistryView(store, { dataDir: DIR })
  assert.ok(view.facets.includes('direction'), `facets 应含 direction：${JSON.stringify(view.facets)}`)
  assert.deepEqual(view.required, [], `required 应为空数组：${JSON.stringify(view.required)}`)
  assert.ok(Array.isArray(view.groups.direction), 'groups.direction 应为数组')
  assert.ok(Array.isArray(view.groups.action), 'action 分组也应存在')
  assert.equal(view.labels.direction, '方向/场景')
  assert.deepEqual(view.emptyFacets, [], 'required 为空时不应有缺面提示')
})

check('E3 tagRegistryView：已登记的方向标签进 direction 分组（带 facet=direction）', () => {
  const store = readStore(DIR)
  const view = tagRegistryView(store, { dataDir: DIR })
  const names = view.groups.direction.map((item) => item.name)
  for (const name of [DIRECTION, OTHER_DIRECTION, '探针先行']) {
    assert.ok(names.includes(name), `direction 分组应含「${name}」：${JSON.stringify(names)}`)
  }
  for (const row of view.groups.direction) assert.equal(row.facet, 'direction')
})

check('E4 objectView：show 回执的 step 带 direction 字段（不含 direction 的步不硬塞）', () => {
  const withDirection = call('engram_object', { action: 'show', object: objectWithDirection.id })
  assert.equal(withDirection.chains[0].steps[0].direction, OTHER_DIRECTION)
  const without = call('engram_object', { action: 'show', object: objectNoDirection.id })
  // 这个对象主干两步都没给 direction（新链那条在 B3 里带了方向，不在此断言）。
  for (const step of without.chains[0].steps) {
    assert.equal(Object.prototype.hasOwnProperty.call(step, 'direction'), false, `没给方向的步不该有 direction 字段：${JSON.stringify(step)}`)
  }
  const branchView = call('engram_object', { action: 'show', object: objectBranch.id })
  assert.equal(branchView.chains[0].steps[0].direction, OTHER_DIRECTION)
  assert.equal(branchView.chains[0].steps[0].branches[0].steps[0].direction, OTHER_DIRECTION)
})

// ---------- 收尾 ----------
fs.rmSync(DIR, { recursive: true, force: true })

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String(item.error && item.error.message || item.error)}`)
  }
}
process.exit(failed === 0 ? 0 : 1)
