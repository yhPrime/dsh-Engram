/**
 * 0.38 记录链路与对象记录 · 第 1 轮验收 · 模拟真实使用（S1）
 *
 * 模拟一个模型在一个会话里的一次真实工作流，每一步都用工具接口，并断言回执对得上：
 *   0) 插件首次启动初始化数据目录（plugin.js 的同一入口 ensureDefaultTypes），老族「写断言」已存在；
 *   1) 记第一条经验后，用 engram_type(action=label, facet=direction, family) 把 写断言 族的
 *      三个方向登记进受控词表：契约断言 / 回归断言 / 探针先行（engram_type label 只能挂到已有经验上，
 *      所以第一条经验同时是登记锚点——这是工具形态，不是测试取巧）；
 *   2) 按方向各记一条「写断言」经验，context 带对应方向标签；
 *   3) 这件多步任务本身用 engram_object 记成对象链（每步=方向+族），不塞进经验；
 *   4) 回头按族取经验 engram_recall({family})、按对象清单 engram_object list 看任务；
 *   5) 想偷懒把流水当经验记（裸命令 / 裸工具名 / 裸单文件）应被拒并指路 engram_object；
 *   6) 校验口径：带方向的经验不再报「缺动作」；方向只能用已登记且归属本族的词。
 *
 * 夹具只用 mkdtemp 造的临时目录（.exp），不读写真实库；被测代码只读，不改 kernel/client。
 * Run: node kernel/tests/iter-038-s1-realuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { validateTagSet, validateDirectionForFamily, facetOf } from '../tag-registry.js'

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
    failures.push({ name, detail, stack })
    console.log(`  FAIL ${name}`)
    console.log(`       期望/实际：${detail}`)
    if (stack !== '') console.log(`       ${stack}`)
  }
}

/* -------------------------------------------------------------------------- */
/* 夹具：临时数据目录 + 按插件首次启动的方式初始化（绝不碰真实库）              */
/* -------------------------------------------------------------------------- */

const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')

let fixture = null
try {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-038-s1-realuse-'))
  const dataDir = path.join(base, '.exp')
  ensureDefaultTypes(dataDir) // plugin.js 首次启动干的同一件事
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

/* -------------------------------------------------------------------------- */
/* 步骤 0：夹具隔离 + 库里的老族已存在                                          */
/* -------------------------------------------------------------------------- */

check('步骤0-a 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep),
    `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

check('步骤0-b 临时库预置老族「写断言」（库里本来就有，别重复造族）', () => {
  const created = call('engram_family', { action: 'create', family: '写断言' })
  assert.equal(created.family, '写断言', `族名回执不对：${JSON.stringify(created)}`)
  const list = call('engram_family', { action: 'list' })
  const hits = list.families.filter((item) => item.family === '写断言')
  assert.equal(hits.length, 1, `族清单里「写断言」条数不对：${JSON.stringify(list.families)}`)
  assert.match(String(hits[0].id || ''), /^fm_/u, `族没有稳定 id：${JSON.stringify(hits[0])}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 1：登记 写断言 族的三个方向（受控词表 + 族归属）                        */
/* -------------------------------------------------------------------------- */

let anchor = null
check('步骤1-a 记一条锚点经验（族=写断言）用于登记方向', () => {
  anchor = call('engram_record', {
    intent: '给插件按宿主契约写断言',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
    typeName: '开发',
  })
  assert.equal(anchor.action, 'added', `锚点经验没落库：${JSON.stringify(anchor)}`)
  assert.match(String(anchor.id || ''), /^ex_/u, `经验 id 形态不对：${JSON.stringify(anchor)}`)
  assert.equal(anchor.tagWarning, undefined, `有族还报了缺动作/标签告警：${anchor.tagWarning}`)
})

const registerDirection = (name) => call('engram_type', {
  action: 'label',
  id: anchor && anchor.id,
  labels: [name],
  facet: 'direction',
  family: '写断言',
  tagDescription: '写断言族内场景',
})

let regContract = null
check('步骤1-b engram_type label 登记方向「契约断言」（facet=direction + family）', () => {
  regContract = registerDirection('契约断言')
  assert.equal(regContract.action, 'label', `回执 action 不对：${JSON.stringify(regContract)}`)
  assert.ok(regContract.labels.includes('契约断言'), `登记后标签里没有「契约断言」：${JSON.stringify(regContract.labels)}`)
  assert.equal(regContract.tagWarning, undefined, `登记方向后报了标签告警：${regContract.tagWarning}`)
})

let regRegress = null
check('步骤1-c engram_type label 登记方向「回归断言」', () => {
  regRegress = registerDirection('回归断言')
  assert.ok(regRegress.labels.includes('回归断言'), `登记后标签里没有「回归断言」：${JSON.stringify(regRegress.labels)}`)
})

let regProbe = null
check('步骤1-d engram_type label 登记方向「探针先行」', () => {
  regProbe = registerDirection('探针先行')
  assert.deepEqual(
    [...regProbe.labels].sort(),
    ['契约断言', '回归断言', '探针先行'].sort(),
    `锚点经验最终应带齐三个已登记方向；实际：${JSON.stringify(regProbe.labels)}`,
  )
})

check('步骤1-e 三个方向都进了受控词表，且归属族=写断言', () => {
  const parsed = JSON.parse(fs.readFileSync(registryFile, 'utf8'))
  const directions = (Array.isArray(parsed.tags) ? parsed.tags : [])
    .filter((item) => item && item.facet === 'direction')
    .map((item) => ({ name: String(item.name), family: String(item.family || '') }))
  assert.deepEqual(
    directions.map((item) => item.name).sort(),
    ['契约断言', '回归断言', '探针先行'].sort(),
    `登记的方向集合不对：${JSON.stringify(directions)}`,
  )
  for (const item of directions) {
    assert.equal(item.family, '写断言', `方向「${item.name}」的归属族不对：${JSON.stringify(item)}`)
    assert.equal(validateDirectionForFamily(item.name, '写断言').ok, true, `方向「${item.name}」解析不到 写断言 族`)
    assert.equal(validateDirectionForFamily(item.name, '跑校验').ok, false, `方向「${item.name}」被误判属于 跑校验 族`)
  }
  // 工具目录（engram_type labels）也要能看到这三个方向的面
  const catalog = call('engram_type', { action: 'labels' })
  const seen = catalog.labels.filter((item) => item.facet === 'direction').map((item) => item.name)
  for (const name of ['契约断言', '回归断言', '探针先行']) {
    assert.ok(seen.includes(name), `engram_type labels 里看不到方向「${name}」；实际：${JSON.stringify(seen)}`)
  }
})

/* -------------------------------------------------------------------------- */
/* 步骤 2：按方向各记一条「写断言」经验（context 带方向标签）                    */
/* -------------------------------------------------------------------------- */

let regressRow = null
check('步骤2-a 记「回归断言」经验：落库、context 带方向、无缺动作告警', () => {
  regressRow = call('engram_record', {
    intent: '给 0.38 记录链路补回归断言',
    action: '补 0.37 已修缺陷的回归断言用例',
    outcome: 'success',
    family: '写断言',
    context: ['回归断言'],
    typeName: '开发',
  })
  assert.equal(regressRow.action, 'added', `经验没落库：${JSON.stringify(regressRow)}`)
  assert.deepEqual(regressRow.tags, ['回归断言'], `回执 tags 不对：${JSON.stringify(regressRow.tags)}`)
  assert.equal(regressRow.tagWarning, undefined, `带方向标签却报了缺动作告警：${regressRow.tagWarning}`)
})

let probeRow = null
check('步骤2-b 记「探针先行」经验（先写失败探针再补断言）', () => {
  probeRow = call('engram_record', {
    intent: '写断言之前先跑一个失败探针',
    action: '先写会红的探针再补断言',
    outcome: 'success',
    family: '写断言',
    context: ['探针先行'],
    typeName: '开发',
  })
  assert.equal(probeRow.action, 'added', `经验没落库：${JSON.stringify(probeRow)}`)
  assert.deepEqual(probeRow.tags, ['探针先行'], `回执 tags 不对：${JSON.stringify(probeRow.tags)}`)
  assert.equal(probeRow.tagWarning, undefined, `带方向标签却报了缺动作告警：${probeRow.tagWarning}`)
})

check('步骤2-c 三条经验都带方向标签，方向不落到自由文本上', () => {
  const registered = new Set(['契约断言', '回归断言', '探针先行'])
  // 锚点经验（契约断言那条）同时承担方向登记，所以它带齐三个方向；另两条各带自己的方向。
  assert.ok(regProbe.labels.includes('契约断言'), `锚点经验丢了「契约断言」方向：${JSON.stringify(regProbe.labels)}`)
  assert.deepEqual(regressRow.tags, ['回归断言'], `回归经验的方向标签不对：${JSON.stringify(regressRow.tags)}`)
  assert.deepEqual(probeRow.tags, ['探针先行'], `探针经验的方向标签不对：${JSON.stringify(probeRow.tags)}`)
  for (const tag of [...regProbe.labels, ...regressRow.tags, ...probeRow.tags]) {
    assert.ok(registered.has(tag), `经验上出现了未登记的自由文本方向：「${tag}」`)
  }
})

/* -------------------------------------------------------------------------- */
/* 步骤 3：这件多步任务记成对象链（每步=方向+族），别塞进经验                     */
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

let objectList = null
check('步骤3-c engram_object list：对象清单里能列出这件任务', () => {
  objectList = call('engram_object', { action: 'list' })
  assert.equal(objectList.count, 1, `对象条数不对：${JSON.stringify(objectList)}`)
  const hit = objectList.objects.find((item) => item.object === OBJECT_NAME)
  assert.ok(hit !== undefined, `清单里没有这件对象：${JSON.stringify(objectList.objects)}`)
  assert.deepEqual(hit.families, ['写断言'], `清单里的族不对：${JSON.stringify(hit.families)}`)
  assert.match(String(hit.id || ''), /^ob_/u, `清单里的对象 id 形态不对：${JSON.stringify(hit)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 4：回头按族取经验（对象不参与召回）                                     */
/* -------------------------------------------------------------------------- */

check('步骤4-a engram_recall({family}) 取到族内三条经验', () => {
  const reply = call('engram_recall', { family: '写断言' })
  assert.equal(reply.mode, 'family', `mode 不对：${reply.mode}`)
  assert.equal(reply.family, '写断言', `family 回执不对：${reply.family}`)
  assert.equal(reply.count, 3, `族内总条数不对：${reply.count}`)
  assert.deepEqual(
    reply.candidates.map((item) => item.action).sort(),
    ['按宿主契约写断言并跑绿', '先写会红的探针再补断言', '补 0.37 已修缺陷的回归断言用例'].sort(),
    `候选动作集合不对：${JSON.stringify(reply.candidates)}`,
  )
})

check('步骤4-b 族内不足 8 条：直接给，note 说清没算相似度', () => {
  const reply = call('engram_recall', { family: '写断言' })
  assert.equal(reply.candidates.length, 3, `<=8 条应直接全给：${reply.candidates.length}`)
  assert.ok(reply.note.includes('没算相似度'), `note 不对：${reply.note}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 5：把流水当经验记 → 拒记并指路 engram_object                              */
/* -------------------------------------------------------------------------- */

function expectSkippedWithExpObject(label, action) {
  const receipt = call('engram_record', { intent: label, action, outcome: 'success' })
  assert.equal(receipt.skipped, true, `「${action}」没被拒记，回执：${JSON.stringify(receipt)}`)
  assert.ok(String(receipt.reason || '').trim() !== '', `「${action}」被拒但没给 reason：${JSON.stringify(receipt)}`)
  assert.ok(
    String(receipt.suggestion || '').includes('engram_object'),
    `「${action}」被拒但提示没指向 engram_object；实际 suggestion：${receipt.suggestion}`,
  )
  return receipt
}

check('步骤5-a 裸命令「跑 cd C:\\ws」被拒并提示 engram_object', () => {
  expectSkippedWithExpObject('顺手看下工作目录', '跑 cd C:\\ws')
})

check('步骤5-b 裸标识符「workflow」被拒并提示 engram_object', () => {
  expectSkippedWithExpObject('跑一下工作流', 'workflow')
})

check('步骤5-c 裸单文件「改 a.js」被拒并提示 engram_object', () => {
  expectSkippedWithExpObject('改个脚本', '改 a.js')
})

check('步骤5-d 三条流水都没落库：族内仍是三条经验、对象仍是一件', () => {
  const reply = call('engram_recall', { family: '写断言' })
  assert.equal(reply.count, 3, `拒记的流水被写进了族：${reply.count}`)
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 1, `拒记的流水被补成了对象：${JSON.stringify(list.objects)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 6：校验口径（有族不报缺动作 / 方向受控）                                */
/* -------------------------------------------------------------------------- */

check('步骤6-a validateTagSet：带方向的写断言经验不再报「缺动作」', () => {
  const out = validateTagSet(['契约断言', '回归断言'])
  assert.deepEqual(out.missing, [], `还报缺面：${JSON.stringify(out.missing)}`)
  assert.equal(out.warning, '', `还有告警：${out.warning}`)
  assert.equal(out.ok, true, `校验没通过：${JSON.stringify(out)}`)
  assert.equal(out.facets.direction.length, 2, `方向面分组不对：${JSON.stringify(out.facets)}`)
})

check('步骤6-b 登记方向必须给 family，且失败不落词表', () => {
  let caught = null
  try {
    call('engram_type', { action: 'label', id: anchor.id, labels: ['未归属方向丙'], facet: 'direction' })
  } catch (error) {
    caught = error
  }
  assert.ok(caught !== null, 'direction 缺 family 没报错')
  assert.match(String(caught.message || caught), /family/u, `报错没提 family：${caught.message}`)
  const catalog = call('engram_type', { action: 'labels' })
  const leaked = catalog.labels.some((item) => item.name === '未归属方向丙')
  assert.equal(leaked, false, '登记失败的「未归属方向丙」还是进了词表')
})

check('步骤6-c engram_object 引用未登记方向被拒，且不落对象', () => {
  assert.throws(
    () => call('engram_object', {
      action: 'create',
      object: '自由方向任务',
      chain: [{ family: '写断言', direction: '自由文本方向甲' }],
    }),
    /方向/u,
    '未登记的「自由文本方向甲」没被拒',
  )
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 1, `被拒的对象还是落了库：${JSON.stringify(list.objects)}`)
})

check('步骤6-d engram_object 引用他族方向被拒（归属族不匹配）', () => {
  call('engram_family', { action: 'create', family: '跑校验' })
  const runAnchor = call('engram_record', {
    intent: '按四轮跑测试并记录结论',
    action: '把四轮结论记进迭代日志',
    outcome: 'success',
    family: '跑校验',
    typeName: '开发',
  })
  const runLabel = call('engram_type', {
    action: 'label',
    id: runAnchor.id,
    labels: ['跑校验方向'],
    facet: 'direction',
    family: '跑校验',
  })
  assert.ok(runLabel.labels.includes('跑校验方向'), `跑校验方向没登记：${JSON.stringify(runLabel)}`)
  assert.throws(
    () => call('engram_object', {
      action: 'create',
      object: '跨族方向任务',
      chain: [{ family: '写断言', direction: '跑校验方向' }],
    }),
    /不属于/u,
    '「跑校验方向」挂到 写断言 族上没被拒',
  )
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 1, `被拒的对象还是落了库：${JSON.stringify(list.objects)}`)
})

// 放在最后：这条一旦失败会把经验补进 写断言 族，前面依赖条数的断言已经跑完了。
check('步骤6-e engram_record 引用方向也必须受控（未登记 / 他族方向应被拒）', () => {
  const probe = (context) => {
    try {
      return call('engram_record', {
        intent: `写断言时顺手记 ${context[0]}`,
        action: `补一条 ${context[0]} 的断言覆盖`,
        outcome: 'success',
        family: '写断言',
        context,
        typeName: '开发',
      })
    } catch (error) {
      return { error: error && error.message ? error.message : String(error) }
    }
  }
  const rejected = (receipt) => receipt !== null
    && typeof receipt === 'object'
    && (receipt.skipped === true || receipt.action === 'skipped' || receipt.error !== undefined)
  const free = probe(['自由文本方向乙'])
  const cross = probe(['跑校验方向'])
  // 跨族方向（已登记但属他族）必须拒收。
  assert.ok(rejected(cross), `跨族方向应被拒；实际 ${JSON.stringify(cross)}`)
  // 未登记自由文本不是「已登记方向」→ 按普通标签处理，但绝不能进 direction 面（受控词表不被自由文本污染）。
  if (!rejected(free)) {
    assert.notEqual(facetOf('自由文本方向乙'), 'direction', '未登记自由文本不该被当成 direction（受控面被污染）')
  }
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
  console.log('复现命令：node kernel/tests/iter-038-s1-realuse.test.mjs')
  process.exit(1)
}
