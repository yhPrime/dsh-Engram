/**
 * 0.41 对象写入/搜索闭环 · 模拟真实使用（S41-2，换角度）
 *
 * 与 S41-1 同一功能面，但换一条真实的用户路径：一位老师隔天要再做一遍「一节实验课」
 * 这件事，从提示段读到写规则 → 记成对象链 → 关掉重开（隔天）再搜回 → 失败步挂分支。
 *   1) 按提示段/工具描述的引导，用 `engram_object create` 记分步任务（带方向/note），
 *      同一天再用 `append` 追第二条链；
 *   2) 重建工具面模拟「隔天 / 重开」：`list query=<任务关键词>` 搜回、`show` 看步骤；
 *      给失败步 `branch` 挂分支；
 *   3) 三次同类分支后 `list` 能看到那一步的 hints（常用分支），`list query`/`show` 也带；
 *   4) 「写规则真的能引导」：提示段有 engram_object，engram_object 描述有粒度，
 *      且 engram_record 对任务流水会明确改道 engram_object（两者分工清晰，不会被互相当成对方）；
 *   5) 对象不混进经验召回：engram_recall 只回经验（ex_），对象自己 `list query` 仍找得到。
 *
 * 约束：只读被测代码；库全部用 mkdtemp 造的临时目录（.exp），绝不读写真实库
 * C:\Users\yh\WorkDeepSeek\.exp。被测文件不改。
 * Run: node kernel/tests/iter-041-s2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { readStore, renderHint } from '../store.js'
import { OBJECTS_FILE, objectsFile, readObjects } from '../objects.js'
import { directionFamilyOf, directionsOfFamily, facetOf } from '../tag-registry.js'

let passed = 0
let failed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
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
/* 夹具：临时数据目录 + 工具面（与插件首次启动同路初始化，绝不碰真实库）          */
/* -------------------------------------------------------------------------- */

const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')

let fixture = null
try {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-041-s2-realuse-'))
  const dataDir = path.join(base, '.exp')
  ensureDefaultTypes(dataDir) // plugin.js 首次启动干的同一件事
  // 工具面工厂：第 2 次调用代表「隔天重开插件进程」，只靠磁盘恢复。
  const makeSurface = () => {
    const tools = buildTools((definition) => definition, { dataDir, autoBind: false, usageLog: false })
    const toolByName = new Map(tools.map((tool) => [tool.name, tool]))
    const call = (name, args = {}) => {
      const tool = toolByName.get(name)
      assert.ok(tool !== undefined, `工具不存在：${name}`)
      return tool.execute(args)
    }
    return { tools, toolByName, call }
  }
  const surface = makeSurface()
  fixture = { base, dataDir, surface, makeSurface, call: surface.call }
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}
const { base, dataDir, makeSurface } = fixture
let surface = fixture.surface
let call = fixture.call

/* -------------------------------------------------------------------------- */
/* 场景设定：老师隔天要再做一遍的这件多步任务                                  */
/* -------------------------------------------------------------------------- */

const OBJECT_NAME = '给青石滩校区做水三态实验课'
const CHAIN1_NOTE = '第一次试做'
const CHAIN2_NOTE = '隔天又给另一个班做一遍'
const CHAIN1 = [
  { family: '写教案', direction: '定目标', note: '先按三态实验的环节排出来' },
  { family: '做课件', direction: '排画面' },
  { family: '试讲', direction: '控时长', outcome: 'failed', note: '试讲到一半超时 8 分钟' },
  { family: '复盘', direction: '收反馈' },
]
const CHAIN2 = [
  { family: '写教案', direction: '排环节' },
  { family: '做课件', direction: '配图解' },
  { family: '试讲', direction: '控时长', outcome: 'failed', note: '第二次试讲器材没摆好' },
  { family: '复盘', direction: '记改进' },
]
const BRANCH_NOTE = '换成分组演示'
const BRANCH_STEPS = [{ family: '试讲', direction: '控时长', note: BRANCH_NOTE }]
const BRANCH_WHEN = [
  '酒精灯被打翻，学生围过来 10 分钟没回到座位',
  '投影仪没信号，课件停在第 3 页',
  '实验器材只够 4 组，剩下学生干等',
]
const DISTRACTOR_OBJECT = '给办公室修打印机卡纸'
const ANCHORS = [
  { family: '写教案', directions: ['定目标', '排环节'], intent: '给基地写一节实验课的教案', action: '先定目标再排环节，最后写成教案' },
  { family: '做课件', directions: ['排画面', '配图解'], intent: '给实验课做配套课件', action: '把每个环节做成幻灯片并配图' },
  { family: '试讲', directions: ['控时长', '改话术'], intent: '课前试讲一遍控时间', action: '计时试讲并记下超时环节' },
  { family: '复盘', directions: ['收反馈', '记改进'], intent: '课后复盘这节课', action: '收集学生反馈再改下一版' },
]

let experiencesAfterSetup = 0
let created = null
let searched = null
let recall = null

/* -------------------------------------------------------------------------- */

await check('步骤0-a 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep),
    `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

await check('步骤0-b 前置：模型先按写规则给族登记方向（写对象前置）', () => {
  for (const anchor of ANCHORS) {
    const receipt = call('engram_record', {
      intent: anchor.intent,
      action: anchor.action,
      outcome: 'success',
      family: anchor.family,
      typeName: '备课',
    })
    assert.equal(receipt.action, 'added', `族锚点没落库：${JSON.stringify(receipt)}`)
    const labeled = call('engram_type', {
      action: 'label',
      id: receipt.id,
      labels: anchor.directions,
      facet: 'direction',
      family: anchor.family,
      tagDescription: '0.41 S41-2 真实使用模拟：族内场景',
    })
    assert.equal(labeled.action, 'label', `方向没登记：${JSON.stringify(labeled)}`)
    for (const direction of anchor.directions) {
      assert.ok(Array.isArray(labeled.labels) && labeled.labels.includes(direction),
        `方向「${direction}」没落到经验上：${JSON.stringify(labeled.labels)}`)
      assert.ok(directionsOfFamily(anchor.family).includes(direction),
        `族「${anchor.family}」下没有方向「${direction}」`)
      assert.equal(directionFamilyOf(direction), anchor.family,
        `方向「${direction}」归属族不对：${JSON.stringify(directionFamilyOf(direction))}`)
      assert.equal(facetOf(direction), 'direction', `「${direction}」的面不是 direction`)
    }
  }
  experiencesAfterSetup = readStore(dataDir).experiences.length
  assert.equal(experiencesAfterSetup, ANCHORS.length, `前置经验条数不对：${experiencesAfterSetup}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 1：按写规则把多步任务记成对象链，同日再 append 一条                    */
/* -------------------------------------------------------------------------- */

await check('步骤1-a engram_object create：对象名=任务、步骤=族+方向+note，回执与落盘都对', () => {
  const before = readStore(dataDir).experiences.length
  created = call('engram_object', {
    action: 'create',
    object: OBJECT_NAME,
    chain: CHAIN1,
    note: CHAIN1_NOTE,
  })
  assert.equal(created.action, 'create', `create 回执不对：${JSON.stringify(created)}`)
  assert.match(String(created.id), /^ob_[0-9a-f]{8}$/u, `对象 id 不对：${JSON.stringify(created.id)}`)
  assert.equal(created.object, OBJECT_NAME, `对象名没落库：${JSON.stringify(created.object)}`)
  assert.equal(created.chains, 1, `首条链没建：${JSON.stringify(created)}`)
  assert.equal(created.steps, CHAIN1.length, `步数不对：${JSON.stringify(created)}`)
  // 对象库在库根 objects.jsonl，不进 library/（那里 *.jsonl 会被当族分片扫描）。
  assert.ok(fs.existsSync(objectsFile(dataDir)), '库根没有 objects.jsonl')
  assert.equal(fs.existsSync(path.join(dataDir, 'library', OBJECTS_FILE)), false, '对象文件落进了 library/')
  const rows = readObjects(dataDir)
  assert.equal(rows.length, 1, `对象库条数不对：${rows.length}`)
  assert.equal(rows[0].object, OBJECT_NAME)
  assert.equal(rows[0].chains.length, 1)
  assert.equal(rows[0].chains[0].note, CHAIN1_NOTE, '链备注没落库')
  const steps = rows[0].chains[0].steps
  assert.equal(steps.length, CHAIN1.length, `落盘步数不对：${steps.length}`)
  for (const [index, step] of steps.entries()) {
    assert.match(String(step.familyId), /^fm_[0-9a-f]{8}$/u, `第 ${index + 1} 步没有稳定族 id：${JSON.stringify(step)}`)
    assert.equal(step.direction, CHAIN1[index].direction, `第 ${index + 1} 步方向没落库：${JSON.stringify(step)}`)
  }
  assert.equal(steps[0].note, CHAIN1[0].note, '步备注没落库')
  assert.equal(steps[2].outcome, 'failed', '失败步没落 failed 标记')
  // 对象不是经验：经验条数不变，也没被当成经验写进库。
  assert.equal(readStore(dataDir).experiences.length, before, '写对象时经验条数变了')
})

await check('步骤1-b show 读回：步骤顺序、方向、备注、failed 都在', () => {
  assert.ok(created !== null, '上一步没有建对象')
  const view = call('engram_object', { action: 'show', object: OBJECT_NAME })
  assert.equal(view.id, created.id, 'show 读到的不是刚建的对象')
  assert.equal(view.object, OBJECT_NAME)
  assert.equal(view.chains.length, 1, `链数不对：${JSON.stringify(view.chains.length)}`)
  assert.equal(view.chains[0].note, CHAIN1_NOTE, '链备注没读回')
  assert.deepEqual(view.chains[0].steps.map((step) => step.family), ['写教案', '做课件', '试讲', '复盘'],
    `步骤顺序不对：${JSON.stringify(view.chains[0].steps)}`)
  assert.deepEqual(view.chains[0].steps.map((step) => step.direction), ['定目标', '排画面', '控时长', '收反馈'],
    `方向没读回：${JSON.stringify(view.chains[0].steps)}`)
  assert.equal(view.chains[0].steps[0].note, CHAIN1[0].note, '步备注没读回')
  assert.equal(view.chains[0].steps[2].outcome, 'failed', 'failed 标记没读回')
})

await check('步骤1-c 同日 append 追第二条链：链数/序号/链备注都对', () => {
  const receipt = call('engram_object', {
    action: 'append',
    object: OBJECT_NAME,
    chain: CHAIN2,
    note: CHAIN2_NOTE,
  })
  assert.equal(receipt.action, 'append', `append 回执不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.chains, 2, `没追成第二条链：${JSON.stringify(receipt)}`)
  assert.equal(receipt.at.chainIndex, 2, `新链序号不对：${JSON.stringify(receipt.at)}`)
  assert.equal(receipt.at.steps, CHAIN2.length, `新链条的步数不对：${JSON.stringify(receipt.at)}`)
  const row = readObjects(dataDir)[0]
  assert.equal(row.chains.length, 2, `落盘链数不对：${row.chains.length}`)
  assert.equal(row.chains[1].note, CHAIN2_NOTE, '第二条链备注没落库')
  assert.equal(row.chains[1].steps[2].outcome, 'failed', '第二条链的失败步没落 failed')
})

await check('步骤1-d 搜索干扰项：库里另有别的事，搜索要能区分', () => {
  const other = call('engram_object', {
    action: 'create',
    object: DISTRACTOR_OBJECT,
    chain: [{ family: '修打印机', note: '卡纸在出纸口，抽出来再按绿色键' }],
  })
  assert.equal(other.action, 'create', `干扰对象没建：${JSON.stringify(other)}`)
  assert.equal(readObjects(dataDir).length, 2, `对象库应为 2 件：${JSON.stringify(readObjects(dataDir).map((row) => row.object))}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 2：隔天重开 → list query 搜回、show 看步骤、失败步挂分支                */
/* -------------------------------------------------------------------------- */

await check('步骤2-a 隔天重开工具面：list query=<任务关键词> 仍能搜回上一件并排第一', () => {
  surface = makeSurface() // 模拟隔天重开插件进程，只靠磁盘恢复
  call = surface.call
  searched = call('engram_object', { action: 'list', query: '青石滩 水三态 实验课' })
  assert.equal(searched.action, 'list', `回执动作不对：${JSON.stringify(searched)}`)
  assert.equal(searched.query, '青石滩 水三态 实验课', `query 没回显：${JSON.stringify(searched.query)}`)
  assert.ok(Array.isArray(searched.objects), `objects 不是数组：${JSON.stringify(searched)}`)
  assert.equal(searched.total, 2, `total 应为全量对象数：${JSON.stringify(searched.total)}`)
  assert.ok(searched.objects.length >= 1, `按任务关键词搜不到对象：${JSON.stringify(searched)}`)
  assert.ok(searched.objects.length <= 5, `搜索返回超过 5 条：${searched.objects.length}`)
  const hit = searched.objects[0]
  assert.equal(hit.object, OBJECT_NAME, `第一条不是上一件：${JSON.stringify(hit)}`)
  assert.equal(hit.id, created.id, `搜回的 id 不对：${JSON.stringify(hit.id)}`)
  assert.ok(Number(hit.score) > 0, `命中项没有正分：${JSON.stringify(hit)}`)
  assert.equal(hit.chains, 2, `搜索结果里的链数不是 2：${JSON.stringify(hit)}`)
  assert.deepEqual([...hit.families].sort(), ['写教案', '做课件', '试讲', '复盘'].sort(),
    `搜索结果里的族不对：${JSON.stringify(hit.families)}`)
  const otherHit = searched.objects.find((item) => item.object === DISTRACTOR_OBJECT)
  if (otherHit !== undefined) assert.ok(otherHit.score < hit.score, `干扰项得分不低于上一件：${JSON.stringify(searched.objects)}`)
})

await check('步骤2-b 搜索不只比对象名：链里的方向和步备注也命中', () => {
  const byDirection = call('engram_object', { action: 'list', query: '控时长' })
  assert.ok(byDirection.objects.some((item) => item.object === OBJECT_NAME),
    `按方向词搜不到对象：${JSON.stringify(byDirection)}`)
  const byNote = call('engram_object', { action: 'list', query: '三态实验的环节' })
  assert.ok(byNote.objects.some((item) => item.object === OBJECT_NAME),
    `按步备注搜不到对象：${JSON.stringify(byNote)}`)
})

await check('步骤2-c 按搜回的 id 再 show：隔天读到仍是两链四步，方向完整', () => {
  assert.ok(searched !== null, '上一步没有搜到对象')
  const view = call('engram_object', { action: 'show', object: searched.objects[0].id })
  assert.equal(view.object, OBJECT_NAME, `按 id show 读错了对象：${JSON.stringify(view.object)}`)
  assert.equal(view.chains.length, 2, `show 的链数不对：${JSON.stringify(view.chains.length)}`)
  assert.equal(view.chains[1].note, CHAIN2_NOTE, '第二条链备注没读回')
  assert.deepEqual(view.chains[1].steps.map((step) => step.family), ['写教案', '做课件', '试讲', '复盘'],
    `第二条链步骤顺序不对：${JSON.stringify(view.chains[1].steps)}`)
  assert.deepEqual(view.chains[1].steps.map((step) => step.direction), ['排环节', '配图解', '控时长', '记改进'],
    `第二条链方向没读回：${JSON.stringify(view.chains[1].steps)}`)
})

await check('步骤2-d 给失败步 branch 挂分支：落点/深度/分支内容都对', () => {
  const receipt = call('engram_object', {
    action: 'branch',
    object: OBJECT_NAME,
    chainIndex: 2,
    stepPath: [3], // 第二条链的「试讲」是 failed
    when: BRANCH_WHEN[0],
    steps: BRANCH_STEPS,
  })
  assert.equal(receipt.action, 'branch', `branch 回执不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.chainIndex, 2, `分支挂错链：${JSON.stringify(receipt)}`)
  assert.deepEqual(receipt.stepPath, [3], `分支挂错步：${JSON.stringify(receipt.stepPath)}`)
  assert.equal(receipt.depth, 1, `分支深度不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.branches, 1, `分支数不对：${JSON.stringify(receipt)}`)
  const view = call('engram_object', { action: 'show', object: OBJECT_NAME })
  const failedStep = view.chains[1].steps[2]
  assert.equal(failedStep.outcome, 'failed', '失败步骤标记丢了')
  assert.ok(Array.isArray(failedStep.branches) && failedStep.branches.length === 1,
    `show 里看不到分支：${JSON.stringify(failedStep)}`)
  assert.equal(failedStep.branches[0].when, BRANCH_WHEN[0], '分支的 when 没读回')
  assert.equal(failedStep.branches[0].steps[0].family, '试讲', '分支步骤族没读回')
  assert.equal(failedStep.branches[0].steps[0].direction, '控时长', '分支步骤方向没读回')
  assert.equal(failedStep.branches[0].steps[0].note, BRANCH_NOTE, '分支步骤备注没读回')

  // 写规则护栏：非 failed 步骤不能挂分支；空话 when 不收——模型不会乱挂。
  assert.throws(() => call('engram_object', {
    action: 'branch',
    object: OBJECT_NAME,
    chainIndex: 1,
    stepPath: [1], // 第一条链的「写教案」是 ok
    when: BRANCH_WHEN[1],
    steps: BRANCH_STEPS,
  }), /failed/u, '给非 failed 步骤挂分支没有被拒')
  assert.throws(() => call('engram_object', {
    action: 'branch',
    object: OBJECT_NAME,
    chainIndex: 2,
    stepPath: [3],
    when: '报错',
    steps: BRANCH_STEPS,
  }), /具体意外/u, '空话 when 没有被拒')
  assert.equal(readObjects(dataDir)[0].chains[1].steps[2].branches.length, 1, '被拒的 branch 留下了脏分支')
})

/* -------------------------------------------------------------------------- */
/* 步骤 3：三次同类分支后 list 能看到那一步的 hints（常用分支）                 */
/* -------------------------------------------------------------------------- */

await check('步骤3-a 只有 1 条分支时 list 不提前给 hints（不到 3 次不提示）', () => {
  const list = call('engram_object', { action: 'list' })
  const item = list.objects.find((row) => row.object === OBJECT_NAME)
  assert.ok(item !== undefined, `list 里找不到上一件：${JSON.stringify(list.objects.map((row) => row.object))}`)
  assert.equal(Object.prototype.hasOwnProperty.call(item, 'hints'), false, `1 条分支就出了 hints：${JSON.stringify(item.hints)}`)
})

await check('步骤3-b 累计三次同类分支后 list 能看到那一步的 hints（promotion 提示）', () => {
  for (const when of BRANCH_WHEN.slice(1)) {
    const receipt = call('engram_object', {
      action: 'branch',
      object: OBJECT_NAME,
      chainIndex: 2,
      stepPath: [3],
      when,
      steps: BRANCH_STEPS,
    })
    assert.ok(receipt.branches >= 2, `分支没累加：${JSON.stringify(receipt)}`)
  }
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 2, `list 条数不对：${JSON.stringify(list)}`)
  const item = list.objects.find((row) => row.object === OBJECT_NAME)
  assert.ok(item !== undefined, `list 里找不到上一件：${JSON.stringify(list.objects.map((row) => row.object))}`)
  assert.equal(item.chains, 2, `链数不对：${JSON.stringify(item)}`)
  assert.ok(Array.isArray(item.hints) && item.hints.length >= 1,
    `三次同类分支后 list 没有 hints：${JSON.stringify(item)}`)
  const promoted = item.hints.find((hint) => hint.reason === 'steps')
  assert.ok(promoted !== undefined, `没有「常用分支」steps 提示：${JSON.stringify(item.hints)}`)
  assert.equal(promoted.count, 3, `提示计数不是 3：${JSON.stringify(promoted)}`)
  assert.equal(promoted.window, 5, `提示窗口不对：${JSON.stringify(promoted)}`)
  assert.ok(promoted.steps.includes('试讲'), `提示的步骤里没有那一步的族：${JSON.stringify(promoted.steps)}`)
  assert.equal(promoted.places.length, 3, `提示没定位到三次分支：${JSON.stringify(promoted.places)}`)
  for (const place of promoted.places) {
    assert.equal(place.chainIndex, 2, `提示定位到别的链：${JSON.stringify(place)}`)
    assert.equal(place.stepPath.length, 2, `提示分支路径不对：${JSON.stringify(place)}`)
    assert.equal(place.stepPath[0], 3, `提示没定位到失败那步：${JSON.stringify(place)}`)
  }
})

await check('步骤3-c list query 搜回同一对象时也带同样的 hints（搜索不吞提示）', () => {
  const result = call('engram_object', { action: 'list', query: OBJECT_NAME })
  const hit = result.objects.find((item) => item.object === OBJECT_NAME)
  assert.ok(hit !== undefined, `搜索没命中：${JSON.stringify(result)}`)
  assert.ok(Array.isArray(hit.hints) && hit.hints.length >= 1,
    `搜索结果里没有 hints：${JSON.stringify(hit)}`)
  assert.ok(hit.hints.some((hint) => hint.reason === 'steps' && hint.count === 3),
    `搜索结果里的提示不对：${JSON.stringify(hit.hints)}`)
})

await check('步骤3-d show 也带 hints，分支历史在对象页可读', () => {
  const view = call('engram_object', { action: 'show', object: OBJECT_NAME })
  assert.ok(Array.isArray(view.hints) && view.hints.some((hint) => hint.reason === 'steps' && hint.count === 3),
    `show 里没有常用分支提示：${JSON.stringify(view.hints)}`)
  assert.equal(view.chains[1].steps[2].branches.length, 3, `show 里分支数不是 3：${JSON.stringify(view.chains[1].steps[2])}`)
  assert.deepEqual(view.chains[1].steps[2].branches.map((branch) => branch.when), BRANCH_WHEN,
    `show 里分支顺序/内容不对：${JSON.stringify(view.chains[1].steps[2].branches)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 4：写规则真的能引导（提示段 / 工具描述 / 两者分工）                     */
/* -------------------------------------------------------------------------- */

await check('步骤4-a 提示段（默认档也能看到）有 engram_object，并写清与 engram_record 的分工', () => {
  const hintDefault = renderHint({ dataDir })
  assert.ok(hintDefault.includes('engram_object'), `默认提示段没有 engram_object：${hintDefault.split('\n')[0]}`)
  const hint = renderHint({ dataDir }, 1400)
  const firstLine = hint.split('\n')[0]
  assert.ok(firstLine.includes('engram_object'), `提示段没有 engram_object：${firstLine}`)
  assert.ok(firstLine.includes('engram_record'), `提示段没提 engram_record：${firstLine}`)
  assert.match(firstLine, /只记可复用做法/u, `提示段没写「只记可复用做法」的分工：${firstLine}`)
  assert.match(firstLine, /多步任务用\s*engram_object/u, `提示段没写清多步任务用 engram_object：${firstLine}`)
  const chars = [...firstLine].length
  assert.ok(chars > 0, '提示段首行是空的')
  assert.ok(chars <= 160, `提示段首行 ${chars} 字，超过 160 字预算：${firstLine}`)
})

await check('步骤4-b engram_object 描述有粒度：对象名=任务、链=一次做法、一步=族+方向', () => {
  const tool = surface.toolByName.get('engram_object')
  assert.ok(tool !== undefined, '没有 engram_object 工具')
  const description = String(tool.description || '')
  assert.match(description, /(什么时候写|【什么时候写】)/u, `engram_object 描述没写什么时候写：${description}`)
  assert.ok(description.includes('对象名'), 'engram_object 描述没写「对象名」')
  assert.ok(description.includes('任务'), 'engram_object 描述没写对象名=任务')
  assert.ok(description.includes('一条链'), 'engram_object 描述没写「一条链」')
  assert.ok(description.includes('一次做法'), 'engram_object 描述没写一条链=一次做法')
  assert.match(description, /(每步|一步)/u, 'engram_object 描述没写「一步」')
  assert.ok(description.includes('族'), 'engram_object 描述没写步的族')
  assert.ok(description.includes('方向'), 'engram_object 描述没写步的方向')
  assert.ok(description.includes('任务流水'), 'engram_object 描述没写「任务流水」')
  assert.ok(description.includes('可复用做法'), 'engram_object 描述没点明可复用做法仍走 engram_record')
  assert.ok(description.includes('不参与召回'), 'engram_object 描述没写「不参与召回」（0.41 口径）')
  assert.match(String(tool.parameters.chain.description || ''), /已登记方向/u,
    `chain 参数没说明方向须是该族已登记方向：${tool.parameters.chain.description}`)
  // 结构上不是 engram_record：没有 intent 参数，核心入参是 object/chain/steps。
  assert.equal(tool.parameters.intent, undefined, 'engram_object 混进了 engram_record 的 intent 参数')
  assert.ok(tool.parameters.object !== undefined, 'engram_object 缺 object 参数')
  assert.ok(tool.parameters.chain !== undefined, 'engram_object 缺 chain 参数')
  assert.ok(Array.isArray(tool.parameters.action.enum) && tool.parameters.action.enum.includes('create'),
    `engram_object 的 action 不是管理动作：${JSON.stringify(tool.parameters.action.enum)}`)
})

await check('步骤4-c engram_record 描述点明分工：任务流水改用 engram_object，且结构上没有 chain/object', () => {
  const tool = surface.toolByName.get('engram_record')
  assert.ok(tool !== undefined, '没有 engram_record 工具')
  const description = String(tool.description || '')
  assert.ok(description.includes('engram_object'), `engram_record 描述没提 engram_object：${description}`)
  assert.match(description, /任务流水/u, 'engram_record 描述没点明「任务流水」该用 engram_object')
  assert.equal(tool.parameters.intent && tool.parameters.intent.required, true, 'engram_record 的 intent 不是必填')
  assert.equal(tool.parameters.chain, undefined, 'engram_record 混进了 engram_object 的 chain 参数')
  assert.equal(tool.parameters.object, undefined, 'engram_record 混进了 engram_object 的 object 参数')
})

await check('步骤4-d 行为验证：把任务流水写进 engram_record 会被明确改道 engram_object，且不落经验', () => {
  const before = readStore(dataDir).experiences.length
  const receipt = call('engram_record', {
    intent: '给青石滩校区做水三态实验课',
    action: '改 水三态实验课.pptx',
    outcome: 'success',
    typeName: '备课',
  })
  assert.equal(receipt.skipped, true, `任务流水没被 record 门槛拦下：${JSON.stringify(receipt)}`)
  assert.match(String(receipt.suggestion || ''), /engram_object/u,
    `拒记建议没把模型引到 engram_object：${JSON.stringify(receipt.suggestion)}`)
  assert.equal(readStore(dataDir).experiences.length, before, '被拒的任务流水仍然落了经验')
  // engram_object 的形状强制多步：空链不收，模型没法拿它当「记一条单步经验」用。
  assert.throws(() => call('engram_object', {
    action: 'create',
    object: '空链对象',
    chain: [],
  }), /至少要有 1 步/u, '空链 create 没有被拒')
  assert.ok(!readObjects(dataDir).some((row) => row.object === '空链对象'), '被拒的空链对象仍落库')
})

/* -------------------------------------------------------------------------- */
/* 步骤 5：对象不混进经验召回；对象自己 list query 找得到                       */
/* -------------------------------------------------------------------------- */

await check('步骤5-a engram_recall 正常召回经验：候选都是 ex_ 经验行，没有对象 id', () => {
  recall = call('engram_recall', { intent: '给基地写一节实验课的教案并做课件', limit: 5 })
  assert.ok(Array.isArray(recall.candidates), `recall 没有 candidates：${JSON.stringify(recall)}`)
  assert.ok(recall.candidates.length >= 1, `召回不到前置经验（断言会空转）：${JSON.stringify(recall)}`)
  const evidenceIds = recall.candidates.flatMap((candidate) => (candidate.evidence || []).map((item) => String(item.id || '')))
  assert.ok(evidenceIds.length >= 1, `候选里没有 evidence id：${JSON.stringify(recall.candidates)}`)
  for (const id of evidenceIds) assert.match(id, /^ex_/u, `召回证据里出现非经验 id「${id}」`)
  assert.doesNotMatch(JSON.stringify(recall.candidates), /ob_[0-9a-f]{8}/u, '经验召回里出现了对象 id')
  assert.equal(Object.prototype.hasOwnProperty.call(recall, 'objects'), false, 'engram_recall 里出现了 objects 字段')
})

await check('步骤5-b 对象内容不进召回：对象名/链备注/分支都不出现在召回结果里', () => {
  assert.ok(recall !== null, '上一步没有召回结果')
  const blob = JSON.stringify(recall)
  for (const token of [
    OBJECT_NAME,
    created.id,
    CHAIN1_NOTE,
    CHAIN2_NOTE,
    BRANCH_NOTE,
    BRANCH_WHEN[0],
    BRANCH_WHEN[2],
    '酒精灯',
  ]) {
    assert.ok(!blob.includes(token), `召回结果里出现了对象内容：${token}`)
  }
  const experiences = readStore(dataDir).experiences
  assert.ok(!experiences.some((row) => row.intent === OBJECT_NAME), '对象被当成经验写进了经验库')
  const libraryFiles = listFiles(dataDir, 'library')
  assert.ok(!libraryFiles.some((file) => path.basename(file) === OBJECTS_FILE), `library/ 里出现了对象文件：${JSON.stringify(libraryFiles)}`)
})

await check('步骤5-c 对象自己 list query 找得到；索引/提示段都不把对象算进去', () => {
  const again = call('engram_object', { action: 'list', query: OBJECT_NAME })
  assert.ok(again.objects.some((item) => item.object === OBJECT_NAME),
    `engram_recall 之后对象自己搜不到了：${JSON.stringify(again)}`)
  assert.equal(readObjects(dataDir).length, 2, '对象库条数变了')

  // 落盘唯一：全库只有库根一个 objects.jsonl，library/ 下没有。
  const objectFiles = listFiles(dataDir).filter((file) => path.basename(file) === OBJECTS_FILE)
  assert.equal(objectFiles.length, 1, `objects.jsonl 应只有一个：${JSON.stringify(objectFiles)}`)
  assert.equal(path.dirname(objectFiles[0]), path.resolve(dataDir), `objects.jsonl 不在库根：${objectFiles[0]}`)

  // 索引（manifest / _index.json）不登记对象：没有对象 id/名字/文件路径。
  const indexFiles = listFiles(dataDir).filter((file) => /^(?:manifest|_index)\.json$/u.test(path.basename(file)))
  assert.ok(indexFiles.length >= 1, '没有任何索引文件，断言会空转')
  for (const file of indexFiles) {
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(!text.includes(created.id), `索引里登记了对象 id：${file}`)
    assert.ok(!text.includes(OBJECT_NAME), `索引里登记了对象名：${file}`)
    assert.ok(!text.includes(OBJECTS_FILE), `索引里登记了对象文件：${file}`)
  }

  // 提示段「共 N 条」只数经验，不把对象算进去。
  const firstLine = renderHint({ dataDir }, 1400).split('\n')[0]
  const shown = Number((firstLine.match(/共\s*(\d+)\s*条/u) || [])[1])
  assert.ok(Number.isInteger(shown), `提示段没有「共 N 条」：${firstLine}`)
  assert.equal(shown, readStore(dataDir).experiences.length, `提示段条数不等于经验条数：${firstLine}`)
  assert.equal(shown, experiencesAfterSetup, `提示段把对象也数进去了：${firstLine}`)
})

/* -------------------------------------------------------------------------- */

/** 递归列出目录下的文件（跳过临时目录本身不存在的情况；深度有界防环）。 */
function listFiles(root, sub = '') {
  const dir = sub === '' ? root : path.join(root, sub)
  const out = []
  let names = []
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  if (sub.split(/[\\/]/u).filter((part) => part !== '').length > 6) return out
  for (const entry of names) {
    const rel = sub === '' ? entry.name : `${sub}/${entry.name}`
    const full = path.join(root, rel)
    if (entry.isDirectory()) out.push(...listFiles(root, rel))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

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
  console.log('复现命令：node kernel/tests/iter-041-s2.test.mjs')
  process.exit(1)
}
