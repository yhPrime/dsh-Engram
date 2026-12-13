/**
 * 0.38 记录链路与对象记录 · 第 2 轮「模拟真实使用」测试（S2）
 *
 * 背景：第 1 轮健壮性修了 8 处缺陷（泛词动作标签不当族 / 方向归属族匹配 / 裸流水指路 engram_object /
 * force 不绕过族名校验 …）。本轮不按代码清单验收，而是**假装一个模型干一整天活**，
 * 只走工具接口（engram_family / engram_record / engram_type / engram_object / engram_recall），看整体体验是否自洽：
 *
 *   1) 给「写断言」族登记三个方向（契约断言/回归断言/探针先行），再按方向各记一条经验；
 *   2) 记一条带泛词动作标签（context=['校验']）的 git push 流水：族必须落成「git 推送」，
 *      绝不能落成 family='校验' / family='推送'；
 *   3) 把这件多步任务记成对象链（每步=方向+族）；再拿「跑校验」族的方向硬挂到「写断言」族上，
 *      必须被拒且不落对象；
 *   4) 裸命令 / 裸工具名 / 裸单文件当经验记：必须拒记，且 suggestion 指路 engram_object；
 *   5) 回头按族取经验、按对象清单看任务、读回对象步的方向；
 *   6) 用 force 硬记一条违规族名（family='执行'）：仍必须被拒（force 只覆盖门槛，不覆盖族名合法性）。
 *
 * 硬约束：只读 kernel/client 代码；夹具只用 mkdtemp 造的临时目录（.exp），绝不碰真实库
 * C:\Users\yh\WorkDeepSeek\.exp；本文件是唯一产物。
 * Run: node kernel/tests/iter-038-r2-s2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { directionsOfFamily, facetOf, validateDirectionForFamily } from '../tag-registry.js'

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
    const detail = error && error.message ? error.message : String(error)
    const stack = error && error.stack ? String(error.stack).split('\n').slice(1, 4).join('\n       ') : ''
    failures.push({ name, detail })
    console.log(`  FAIL ${name}`)
    console.log(`       期望/实际：${detail}`)
    if (stack !== '') console.log(`       ${stack}`)
  }
}

/* -------------------------------------------------------------------------- */
/* 夹具：临时数据目录 + 与插件首次启动同一条初始化路径（绝不碰真实库）          */
/* -------------------------------------------------------------------------- */

const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')

let fixture = null
try {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-038-r2-s2-'))
  const dataDir = path.join(base, '.exp')
  ensureDefaultTypes(dataDir) // plugin.js 首次启动做的同一件事
  const tools = buildTools((definition) => definition, { dataDir })
  const call = (name, args) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool !== undefined, `工具不存在：${name}`)
    return tool.execute(args)
  }
  fixture = { base, dataDir, call }
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}
const { base, dataDir, call } = fixture
const registryFile = path.join(dataDir, 'tag-registry.json')

/** 族清单：engram_family list 的规范化视图（族名 → 条数）。 */
function familyCounts() {
  const list = call('engram_family', { action: 'list' })
  const map = new Map()
  for (const item of Array.isArray(list.families) ? list.families : []) map.set(item.family, item.count)
  return map
}

/** 经验回执必须是一条成功落库的回执（不是 skipped / 报错）。 */
function expectAdded(receipt, label) {
  assert.equal(receipt && receipt.skipped, undefined, `「${label}」被拒记了：${JSON.stringify(receipt)}`)
  assert.equal(receipt.action, 'added', `「${label}」没落库：${JSON.stringify(receipt)}`)
  assert.match(String(receipt.id || ''), /^ex_/u, `「${label}」经验 id 形态不对：${JSON.stringify(receipt)}`)
}

/** 记录流水必须被拒，且 reason 有话说、suggestion 指路 engram_object。 */
function expectRejectedWithExpObject(label, args) {
  const receipt = call('engram_record', args)
  assert.equal(receipt && receipt.skipped, true, `「${label}」没被拒记：${JSON.stringify(receipt)}`)
  assert.ok(String(receipt.reason || '').trim() !== '', `「${label}」被拒但没给 reason：${JSON.stringify(receipt)}`)
  assert.ok(
    String(receipt.suggestion || '').includes('engram_object'),
    `「${label}」被拒但提示没指向 engram_object；实际 suggestion：${receipt.suggestion}`,
  )
  return receipt
}

/* -------------------------------------------------------------------------- */
/* 步骤 0：夹具隔离 + 干净临时库                                                */
/* -------------------------------------------------------------------------- */

check('步骤0-a 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep),
    `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

check('步骤0-b 全新临时库还没有任何动作族', () => {
  const list = call('engram_family', { action: 'list' })
  assert.equal(list.families.length, 0, `新库不该有族：${JSON.stringify(list.families)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 1：给「写断言」登记方向，再按方向各记一条经验                            */
/* -------------------------------------------------------------------------- */

const DIRECTIONS = ['契约断言', '回归断言', '探针先行']
let writeFamily = null
let anchor = null
let registerReceipt = null
/** 按方向记的三条经验的动作文本；回执里的 action 是工具动作（added），不是经验的动作文本。 */
const directionActions = []

check('步骤1-a engram_family create：登记动作族「写断言」', () => {
  writeFamily = call('engram_family', { action: 'create', family: '写断言' })
  assert.equal(writeFamily.family, '写断言', `族名回执不对：${JSON.stringify(writeFamily)}`)
  assert.equal(writeFamily.created, true, `新族应报 created:true：${JSON.stringify(writeFamily)}`)
  const families = familyCounts()
  assert.ok(families.has('写断言'), `族清单里没有「写断言」：${JSON.stringify([...families])}`)
})

check('步骤1-b 先记一条锚点经验（方向标签要挂在一条经验上才能登记）', () => {
  anchor = call('engram_record', {
    intent: '给 0.38 记录链路按方向补断言',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
    typeName: '开发',
  })
  expectAdded(anchor, '锚点经验')
  assert.equal(anchor.tagWarning, undefined, `有族却报了标签告警：${anchor.tagWarning}`)
})

check('步骤1-c engram_type label 一次性登记三个方向（facet=direction + family=写断言）', () => {
  registerReceipt = call('engram_type', {
    action: 'label',
    id: anchor.id,
    labels: DIRECTIONS,
    facet: 'direction',
    family: '写断言',
    tagDescription: '写断言族内场景',
  })
  assert.equal(registerReceipt.action, 'label', `回执 action 不对：${JSON.stringify(registerReceipt)}`)
  for (const name of DIRECTIONS) {
    assert.ok(registerReceipt.labels.includes(name), `登记后方向「${name}」没挂上：${JSON.stringify(registerReceipt.labels)}`)
  }
  assert.equal(registerReceipt.tagWarning, undefined, `登记方向后报了标签告警：${registerReceipt.tagWarning}`)
})

check('步骤1-d 三个方向进了受控词表且归属族=写断言（不再有自由文本方向）', () => {
  const registered = directionsOfFamily('写断言')
  assert.deepEqual([...registered].sort(), [...DIRECTIONS].sort(), `词表里 写断言 的方向不对：${JSON.stringify(registered)}`)
  for (const name of DIRECTIONS) {
    assert.equal(facetOf(name), 'direction', `「${name}」的面不是 direction：${facetOf(name)}`)
    assert.equal(validateDirectionForFamily(name, '写断言').ok, true, `「${name}」解析不到 写断言 族`)
    assert.equal(validateDirectionForFamily(name, '跑校验').ok, false, `「${name}」被误判属于 跑校验 族`)
  }
  // 落盘文件里也要带归属族，UI/重启后读回才一致。
  const parsed = JSON.parse(fs.readFileSync(registryFile, 'utf8'))
  const stored = (Array.isArray(parsed.tags) ? parsed.tags : []).filter((item) => item.facet === 'direction')
  assert.deepEqual(stored.map((item) => item.name).sort(), [...DIRECTIONS].sort(), `tag-registry.json 里的方向不对：${JSON.stringify(stored)}`)
  for (const item of stored) assert.equal(item.family, '写断言', `方向「${item.name}」落盘的归属族不对：${JSON.stringify(item)}`)
})

check('步骤1-e 记「契约断言」经验：族=写断言、context 带方向、不报缺动作', () => {
  const receipt = call('engram_record', {
    intent: '给记录链路写契约断言',
    action: '按 engram_record 契约逐字段写契约断言',
    outcome: 'success',
    family: '写断言',
    context: ['契约断言'],
    typeName: '开发',
  })
  expectAdded(receipt, '契约断言经验')
  assert.deepEqual(receipt.tags, ['契约断言'], `回执方向标签不对：${JSON.stringify(receipt.tags)}`)
  assert.equal(receipt.tagWarning, undefined, `带方向却报了标签告警：${receipt.tagWarning}`)
  directionActions.push('按 engram_record 契约逐字段写契约断言')
})

check('步骤1-f 记「回归断言」经验：族=写断言、context 带方向', () => {
  const receipt = call('engram_record', {
    intent: '给 0.38 已修缺陷补回归断言',
    action: '补 0.37 缺陷的回归断言用例',
    outcome: 'success',
    family: '写断言',
    context: ['回归断言'],
    typeName: '开发',
  })
  expectAdded(receipt, '回归断言经验')
  assert.deepEqual(receipt.tags, ['回归断言'], `回执方向标签不对：${JSON.stringify(receipt.tags)}`)
  assert.equal(receipt.tagWarning, undefined, `带方向却报了标签告警：${receipt.tagWarning}`)
  directionActions.push('补 0.37 缺陷的回归断言用例')
})

check('步骤1-g 记「探针先行」经验：先写失败探针再补断言', () => {
  const receipt = call('engram_record', {
    intent: '写断言之前先跑一个会红的探针',
    action: '先写会红的探针再补断言',
    outcome: 'success',
    family: '写断言',
    context: ['探针先行'],
    typeName: '开发',
  })
  expectAdded(receipt, '探针先行经验')
  assert.deepEqual(receipt.tags, ['探针先行'], `回执方向标签不对：${JSON.stringify(receipt.tags)}`)
  assert.equal(receipt.tagWarning, undefined, `带方向却报了标签告警：${receipt.tagWarning}`)
  directionActions.push('先写会红的探针再补断言')
})

check('步骤1-h 写断言族内共 4 条（锚点 1 + 按方向 3）', () => {
  const families = familyCounts()
  assert.equal(families.get('写断言'), 4, `写断言族的条数不对：${JSON.stringify([...families])}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 2：泛词动作标签不得变族——git push 流水必须落成「git 推送」               */
/* -------------------------------------------------------------------------- */

let pushReceipt = null
check('步骤2-a 记一条带泛词动作标签（校验）的 git push 流水：经验本身落库', () => {
  pushReceipt = call('engram_record', {
    intent: '把 0.38 的修复推到远端',
    action: '跑 git push 推送改动到远端',
    outcome: 'success',
    context: ['校验'],
    typeName: '开发',
  })
  expectAdded(pushReceipt, 'git push 流水')
  // 0.38.1 族即动作：已登记 action 面标签（校验）不落库，回执也不再回显它。
  assert.equal(pushReceipt.tags, undefined, `action 面标签不该出现在回执：${JSON.stringify(pushReceipt.tags)}`)
  assert.equal(pushReceipt.tagWarning, undefined, `泛词动作标签不该报缺动作告警：${pushReceipt.tagWarning}`)
})

check('步骤2-b 族落成「git 推送」，绝不落成 family=校验/推送', () => {
  const families = familyCounts()
  assert.equal(families.get('git 推送'), 1, `应有 1 条 git 推送 经验：${JSON.stringify([...families])}`)
  assert.equal(families.has('校验'), false, `泛词「校验」被落成了动作族：${JSON.stringify([...families])}`)
  assert.equal(families.has('推送'), false, `泛词「推送」被落成了动作族：${JSON.stringify([...families])}`)
  assert.equal(families.has('未分族'), false, `推导出的具体族没生效，落成了未分族：${JSON.stringify([...families])}`)
})

check('步骤2-c engram_recall({family:"git 推送"}) 能取到这条流水对应的经验', () => {
  const reply = call('engram_recall', { family: 'git 推送' })
  assert.equal(reply.mode, 'family', `mode 不对：${reply.mode}`)
  assert.equal(reply.family, 'git 推送', `family 回执不对：${reply.family}`)
  assert.equal(reply.count, 1, `git 推送族内条数不对：${reply.count}`)
  assert.equal(reply.candidates.length, 1, `候选条数不对：${JSON.stringify(reply.candidates)}`)
  assert.equal(reply.candidates[0].action, '跑 git push 推送改动到远端', `候选动作不对：${JSON.stringify(reply.candidates[0])}`)
  // 0.38.1：这条经验的行标签里不该留着 action 面的「校验」（动作由族承担）。
  assert.equal(reply.candidates[0].context, undefined, `候选仍带着 action 面标签：${JSON.stringify(reply.candidates[0].context)}`)
})

check('步骤2-d 泛词动作标签仍可作为普通标签写在经验上（没被词表丢弃）', () => {
  const reply = call('engram_type', { action: 'labels' })
  const verify = reply.labels.find((item) => item.name === '校验')
  assert.ok(verify !== undefined, `词表里看不到「校验」：${JSON.stringify(reply.labels.map((item) => item.name))}`)
  assert.equal(verify.facet, 'action', `「校验」的面不对：${JSON.stringify(verify)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 3：多步任务记成对象链；跨族方向必须被拒                                  */
/* -------------------------------------------------------------------------- */

const OBJECT_NAME = '给 0.38 记录链路补方向断言'
let objectCreated = null
check('步骤3-a engram_object create：多步任务链（每步=方向+族）落库', () => {
  objectCreated = call('engram_object', {
    action: 'create',
    object: OBJECT_NAME,
    note: '一次真实的多步任务',
    chain: [
      { family: '写断言', direction: '契约断言', note: '先读宿主契约再写断言' },
      { family: '写断言', direction: '回归断言', note: '补 0.37 缺陷的回归用例' },
      { family: '写断言', direction: '探针先行', note: '最后用失败探针验一遍' },
    ],
  })
  assert.match(String(objectCreated.id || ''), /^ob_/u, `对象 id 形态不对：${JSON.stringify(objectCreated)}`)
  assert.equal(objectCreated.object, OBJECT_NAME, `对象名回执不对：${objectCreated.object}`)
  assert.equal(objectCreated.chains, 1, `链数不对：${objectCreated.chains}`)
  assert.equal(objectCreated.steps, 3, `步数不对：${objectCreated.steps}`)
})

check('步骤3-b engram_object show：每步的方向与族都读得回', () => {
  const view = call('engram_object', { action: 'show', object: objectCreated.id })
  assert.equal(view.object, OBJECT_NAME, `读回的对象名不对：${view.object}`)
  const steps = view.chains[0].steps
  assert.deepEqual(
    steps.map((step) => [step.family, step.direction]),
    [
      ['写断言', '契约断言'],
      ['写断言', '回归断言'],
      ['写断言', '探针先行'],
    ],
    `读回的步（族, 方向）不对：${JSON.stringify(steps)}`,
  )
})

check('步骤3-c 备好他族方向：跑校验族 + 已登记方向「跑校验方向」', () => {
  call('engram_family', { action: 'create', family: '跑校验' })
  const runAnchor = call('engram_record', {
    intent: '按四轮跑测试并记录结论',
    action: '把四轮结论记进迭代日志',
    outcome: 'success',
    family: '跑校验',
    typeName: '开发',
  })
  expectAdded(runAnchor, '跑校验锚点')
  const labelled = call('engram_type', {
    action: 'label',
    id: runAnchor.id,
    labels: ['跑校验方向'],
    facet: 'direction',
    family: '跑校验',
  })
  assert.ok(labelled.labels.includes('跑校验方向'), `跑校验方向没登记：${JSON.stringify(labelled.labels)}`)
  assert.equal(validateDirectionForFamily('跑校验方向', '写断言').ok, false, '「跑校验方向」被误判属于 写断言 族')
})

check('步骤3-d 跨族方向（写断言 族用 跑校验 的方向）被拒，且不落对象', () => {
  assert.throws(
    () => call('engram_object', {
      action: 'create',
      object: '跨族方向任务',
      chain: [{ family: '写断言', direction: '跑校验方向' }],
    }),
    /不属于/u,
    '跨族方向没被拒（应提示方向不属于该族）',
  )
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 1, `被拒的跨族对象还是落了库：${JSON.stringify(list.objects)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 4：裸命令 / 裸工具名 / 裸单文件当经验记 → 拒记并指路 engram_object           */
/* -------------------------------------------------------------------------- */

check('步骤4-a 裸命令「跑 cd C:\\ws」被拒，并提示 engram_object', () => {
  expectRejectedWithExpObject('裸命令', {
    intent: '顺手看下工作目录',
    action: '跑 cd C:\\ws',
    outcome: 'success',
  })
})

check('步骤4-b 裸工具名「workflow」被拒，并提示 engram_object', () => {
  expectRejectedWithExpObject('裸工具名', {
    intent: '跑一下工作流',
    action: 'workflow',
    outcome: 'success',
  })
})

check('步骤4-c 裸单文件「改 a.js」被拒，并提示 engram_object', () => {
  expectRejectedWithExpObject('裸单文件', {
    intent: '改个脚本',
    action: '改 a.js',
    outcome: 'success',
  })
})

check('步骤4-d 三条流水都没落库：写断言仍是 4 条、对象仍是一件', () => {
  const families = familyCounts()
  assert.equal(families.get('写断言'), 4, `被拒的流水被写进了写断言族：${JSON.stringify([...families])}`)
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 1, `被拒的流水被补成了对象：${JSON.stringify(list.objects)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 5：回头按族取经验、按对象清单看任务、读回对象步方向                      */
/* -------------------------------------------------------------------------- */

check('步骤5-a engram_recall({family:"写断言"}) 取到族内 4 条经验', () => {
  const reply = call('engram_recall', { family: '写断言', limit: 8 })
  assert.equal(reply.mode, 'family', `mode 不对：${reply.mode}`)
  assert.equal(reply.family, '写断言', `family 回执不对：${reply.family}`)
  assert.equal(reply.count, 4, `族内总条数不对：${reply.count}`)
  const actions = reply.candidates.map((item) => item.action).sort()
  for (const action of directionActions) {
    assert.ok(actions.includes(action), `候选里没有按方向记的那条「${action}」：${JSON.stringify(actions)}`)
  }
})

check('步骤5-b engram_recall({family:"写断言"}) 只给经验，不混入对象流水', () => {
  const reply = call('engram_recall', { family: '写断言', limit: 8 })
  assert.equal(reply.count, 4, `对象被混进了经验族：${reply.count}`)
  assert.equal(reply.candidates.length, 4, `候选条数不对：${reply.candidates.length}`)
  for (const item of reply.candidates) assert.match(String(item.id || ''), /^ex_/u, `候选里混进了非经验 id：${JSON.stringify(item)}`)
})

check('步骤5-c engram_object list 能列出这件任务（族=写断言）', () => {
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 1, `对象条数不对：${JSON.stringify(list)}`)
  const hit = list.objects.find((item) => item.object === OBJECT_NAME)
  assert.ok(hit !== undefined, `清单里没有这件对象：${JSON.stringify(list.objects)}`)
  assert.deepEqual(hit.families, ['写断言'], `清单里的族不对：${JSON.stringify(hit.families)}`)
  assert.match(String(hit.id || ''), /^ob_/u, `清单里的对象 id 形态不对：${JSON.stringify(hit)}`)
})

check('步骤5-d show 读回的方向与登记词表一一对应（不是自由文本）', () => {
  const view = call('engram_object', { action: 'show', object: OBJECT_NAME })
  const directions = view.chains[0].steps.map((step) => step.direction)
  assert.deepEqual(directions, DIRECTIONS, `读回的方向不对：${JSON.stringify(directions)}`)
  for (const direction of directions) {
    assert.equal(facetOf(direction), 'direction', `对象步上的「${direction}」不是已登记方向`)
  }
})

/* -------------------------------------------------------------------------- */
/* 步骤 6：force 也不能记违规族名                                               */
/* -------------------------------------------------------------------------- */

let forced = null
check('步骤6-a force 硬记 family=执行：仍被拒（force 只覆盖门槛，不覆盖族名合法性）', () => {
  forced = call('engram_record', {
    intent: '用户要求以后都这么记',
    action: '执行一下',
    outcome: 'success',
    family: '执行',
    force: true,
  })
  assert.equal(forced && forced.skipped, true, `force + 违规族名没被拒：${JSON.stringify(forced)}`)
  assert.match(String(forced.reason || ''), /族名/u, `拒绝原因没说是族名问题：${JSON.stringify(forced)}`)
  assert.ok(String(forced.suggestion || '').includes('engram_object'), `提示没指路 engram_object：${forced.suggestion}`)
})

check('步骤6-b 违规族「执行」没有进族清单（也没留下经验行）', () => {
  const families = familyCounts()
  assert.equal(families.has('执行'), false, `「执行」被记成了族：${JSON.stringify([...families])}`)
  assert.equal(families.get('写断言'), 4, `写断言族的条数被 force 记录改动了：${JSON.stringify([...families])}`)
})

check('步骤6-c 收尾不变量：写断言 4 条 / 跑校验 1 条 / git 推送 1 条 / 对象 1 件', () => {
  const families = familyCounts()
  assert.equal(families.get('写断言'), 4, `写断言族条数不对：${JSON.stringify([...families])}`)
  assert.equal(families.get('跑校验'), 1, `跑校验族条数不对：${JSON.stringify([...families])}`)
  assert.equal(families.get('git 推送'), 1, `git 推送族条数不对：${JSON.stringify([...families])}`)
  assert.equal(call('engram_object', { action: 'list' }).count, 1, '对象数量变了')
})

/* -------------------------------------------------------------------------- */

fs.rmSync(base, { recursive: true, force: true })

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('')
  console.log('失败详情：')
  for (const item of failures) {
    console.log(`- ${item.name}`)
    console.log(`  ${item.detail}`)
  }
  console.log('')
  console.log('复现命令：node kernel/tests/iter-038-r2-s2.test.mjs')
  process.exit(1)
}
