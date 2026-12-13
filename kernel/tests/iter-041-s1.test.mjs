/**
 * 0.41 对象写入与搜索 · 模拟真实使用（S41）
 *
 * 场景：模拟模型按「提示段 / 工具描述」的引导，把一件多步任务真的记成对象链，
 * 隔天再靠 `engram_object list query` 搜回来，失败步骤挂分支——验证对象这层的闭环建起来了。
 *   1) 按引导用 `engram_object create` 记分步链（对象名=任务、步=族+方向）；
 *   2) 隔天接类似任务：`list query=<任务描述>` 搜回上一件、`show` 看步骤顺序；
 *   3) 某步失败 → `branch` 挂分支；`list` 能看到那一步的 hints；
 *   4) 对象不进 `engram_recall`：经验召回里找不到对象，对象自己 `list query` 找得到；
 *   5) 提示段 / 工具描述确实引导模型写对象（含 engram_object，且守 160 字预算）。
 *
 * 约束：只读被测代码；夹具全部用 mkdtemp 造的临时目录（.exp），绝不读写真实库
 * C:\Users\yh\WorkDeepSeek\.exp。被测文件不改。
 * Run: node kernel/tests/iter-041-s1.test.mjs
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
/* 夹具：临时数据目录 + 按插件首次启动的方式初始化（绝不碰真实库）              */
/* -------------------------------------------------------------------------- */

const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')

let fixture = null
try {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-041-s1-realuse-'))
  const dataDir = path.join(base, '.exp')
  ensureDefaultTypes(dataDir) // plugin.js 首次启动干的同一件事
  const tools = buildTools((definition) => definition, { dataDir })
  const toolByName = new Map(tools.map((tool) => [tool.name, tool]))
  const call = (name, args) => {
    const tool = toolByName.get(name)
    assert.ok(tool !== undefined, `工具不存在：${name}`)
    return tool.execute(args)
  }
  fixture = { base, dataDir, call, toolByName }
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}
const { base, dataDir, call, toolByName } = fixture

/* -------------------------------------------------------------------------- */
/* 场景设定：模型要做的这件多步任务                                            */
/* -------------------------------------------------------------------------- */

const OBJECT_NAME = '给插件补契约断言并跑绿'
const BRANCH_WHEN = [
  'Node 18 起不来 node:test，报 ERR_UNKNOWN_FILE_EXTENSION',
  '子进程跑单文件仍然 3 条红',
  '测试隔离没清临时目录，残留断言偶发红',
]
const BRANCH_NOTE = '改用子进程跑单文件'
const DIRECTION_SETS = {
  写断言: ['契约断言', '回归断言'],
  改代码: ['补空值兜底'],
  跑测试: ['回归绿'],
  'git 推送': ['只推两文件'],
}
const ANCHORS = [
  { family: '写断言', intent: '给插件补宿主契约断言并跑绿', action: '按宿主契约逐条补断言再跑回归' },
  { family: '改代码', intent: '修内核状态机的空值分支', action: '给空值分支补兜底并加断言' },
  { family: '跑测试', intent: '给内核跑回归测试并确认全绿', action: '先跑单测再跑整套' },
  { family: 'git 推送', intent: '把这次改动的两个文件提交并推送', action: '只提交这两个文件再推送' },
]

let experiencesAfterSetup = 0
let created = null
let searched = null

/* -------------------------------------------------------------------------- */

await check('步骤0-a 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep),
    `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

await check('步骤0-b 前置：模型先按 0.38 口径给族登记方向（写对象的前置）', () => {
  for (const anchor of ANCHORS) {
    const receipt = call('engram_record', {
      intent: anchor.intent,
      action: anchor.action,
      outcome: 'success',
      family: anchor.family,
      typeName: '开发',
    })
    assert.equal(receipt.action, 'added', `族锚点没落库：${JSON.stringify(receipt)}`)
    const labeled = call('engram_type', {
      action: 'label',
      id: receipt.id,
      labels: DIRECTION_SETS[anchor.family],
      facet: 'direction',
      family: anchor.family,
      tagDescription: '0.41 真实使用模拟：族内场景',
    })
    assert.equal(labeled.action, 'label', `方向没登记：${JSON.stringify(labeled)}`)
    for (const direction of DIRECTION_SETS[anchor.family]) {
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
/* 步骤 1：按引导把多步任务记成对象链（对象名=任务、一步=族+方向）              */
/* -------------------------------------------------------------------------- */

await check('步骤1-a engram_object create：按「对象名=任务、一步=族+方向」写首条链', () => {
  const steps = [
    { family: '写断言', direction: '契约断言', note: '先读宿主契约再补断言' },
    { family: '跑测试', direction: '回归绿', outcome: 'failed', note: '整套跑下来 3 条红' },
    { family: '改代码', direction: '补空值兜底' },
    { family: 'git 推送', direction: '只推两文件' },
  ]
  created = call('engram_object', { action: 'create', object: OBJECT_NAME, chain: steps, note: '第一次做这件任务' })
  assert.equal(created.action, 'create', `create 回执不对：${JSON.stringify(created)}`)
  assert.match(String(created.id), /^ob_[0-9a-f]{8}$/u, `对象 id 不对：${JSON.stringify(created.id)}`)
  assert.equal(created.object, OBJECT_NAME, `对象名没落库：${JSON.stringify(created.object)}`)
  assert.equal(created.chains, 1, `首条链没建：${JSON.stringify(created)}`)
  assert.equal(created.steps, steps.length, `步数不对：${JSON.stringify(created)}`)
  // 落盘位置：库根 objects.jsonl，不进 library/（那里 *.jsonl 会被当族分片扫描）。
  assert.ok(fs.existsSync(objectsFile(dataDir)), '库根没有 objects.jsonl')
  assert.equal(fs.existsSync(path.join(dataDir, 'library', OBJECTS_FILE)), false, '对象文件落进了 library/')
  const rows = readObjects(dataDir)
  assert.equal(rows.length, 1, `对象库条数不对：${rows.length}`)
  assert.equal(rows[0].object, OBJECT_NAME)
  assert.equal(rows[0].chains.length, 1)
  assert.equal(rows[0].chains[0].steps.length, steps.length)
  assert.equal(rows[0].chains[0].note, '第一次做这件任务')
  for (const [index, step] of rows[0].chains[0].steps.entries()) {
    assert.match(String(step.familyId), /^fm_[0-9a-f]{8}$/u, `第 ${index + 1} 步没有稳定族 id：${JSON.stringify(step)}`)
  }
  // 对象不是经验：经验条数不变，没被当经验写进库。
  assert.equal(readStore(dataDir).experiences.length, experiencesAfterSetup, '写对象时经验条数变了')
})

await check('步骤1-b show 读回：步骤顺序、方向、备注、failed 标记都在，族名解析成当前名', () => {
  assert.ok(created !== null, '上一步没有建对象')
  const view = call('engram_object', { action: 'show', object: OBJECT_NAME })
  assert.equal(view.id, created.id, 'show 读到的不是刚建的对象')
  assert.equal(view.object, OBJECT_NAME)
  assert.deepEqual(view.chains[0].steps.map((step) => step.family), ['写断言', '跑测试', '改代码', 'git 推送'],
    `步骤顺序不对：${JSON.stringify(view.chains[0].steps)}`)
  assert.deepEqual(view.chains[0].steps.map((step) => step.direction), ['契约断言', '回归绿', '补空值兜底', '只推两文件'],
    `方向没读回：${JSON.stringify(view.chains[0].steps)}`)
  assert.equal(view.chains[0].steps[0].note, '先读宿主契约再补断言', '步备注没读回')
  assert.equal(view.chains[0].steps[1].outcome, 'failed', 'failed 标记没读回')
})

await check('步骤1-c 对象名就是任务身份：同名再 create 被拒，并指向 append/换名', () => {
  assert.throws(() => call('engram_object', { action: 'create', object: OBJECT_NAME, chain: [{ family: '写断言' }] }), (error) => {
    assert.match(String(error.message), /对象已存在/u, `拒收文案没说明重名：${error.message}`)
    assert.match(String(error.message), /append|换对象名/u, `拒收文案没给下一步：${error.message}`)
    return true
  }, '同名 create 没有被拒')
  assert.equal(readObjects(dataDir).length, 1, '被拒的重名 create 留下了第二个对象')
})

await check('步骤1-d 步里的方向必须是该族已登记方向：跨族方向被拒且不写半条对象', () => {
  assert.throws(() => call('engram_object', {
    action: 'create',
    object: '跨族方向对象',
    chain: [{ family: '写断言', direction: '回归绿' }], // 回归绿属于「跑测试」
  }), /不属于/u, '跨族方向没有被拒')
  const objects = readObjects(dataDir)
  assert.equal(objects.length, 1, `被拒的 create 在对象库留下脏数据：${JSON.stringify(objects.map((row) => row.object))}`)
  assert.ok(!objects.some((row) => row.object === '跨族方向对象'), '被拒对象仍落库')
})

/* -------------------------------------------------------------------------- */
/* 步骤 2：隔天接类似任务——先 list query 搜回，再 show 看步骤顺序               */
/* -------------------------------------------------------------------------- */

const OTHER_OBJECT = '给研学课排一节互动推演课'

await check('步骤2-a 库里另有一件事（搜索干扰项）：换对象名写第二件，search 要能区分', () => {
  const other = call('engram_object', {
    action: 'create',
    object: OTHER_OBJECT,
    chain: [{ family: '补充内容', note: '把研学课的互动环节补进清单' }],
  })
  assert.equal(other.action, 'create', `干扰对象没建：${JSON.stringify(other)}`)
  const rows = readObjects(dataDir)
  assert.equal(rows.length, 2, `对象库应为 2 件：${JSON.stringify(rows.map((row) => row.object))}`)
  assert.ok(rows.some((row) => row.object === OTHER_OBJECT), '干扰对象没落库')
})

await check('步骤2-b 隔天用 list query=<任务描述> 搜回上一件（上一件排第一，top-5、带 score）', () => {
  searched = call('engram_object', { action: 'list', query: OBJECT_NAME })
  assert.equal(searched.action, 'list', `回执动作不对：${JSON.stringify(searched)}`)
  assert.equal(searched.query, OBJECT_NAME, `query 没回显：${JSON.stringify(searched.query)}`)
  assert.ok(Array.isArray(searched.objects), `objects 不是数组：${JSON.stringify(searched)}`)
  assert.ok(searched.objects.length >= 1, `按任务描述搜不到对象：${JSON.stringify(searched)}`)
  assert.ok(searched.objects.length <= 5, `搜索返回超过 5 条：${searched.objects.length}`)
  const hit = searched.objects[0]
  assert.equal(hit.object, OBJECT_NAME, `第一条不是上一件：${JSON.stringify(hit)}`)
  assert.ok(Number(hit.score) > 0, `命中项没有正分：${JSON.stringify(hit)}`)
  assert.equal(hit.id, created.id, `搜回的 id 不对：${JSON.stringify(hit.id)}`)
  assert.ok(Number(searched.total) >= 2, `total 不对：${JSON.stringify(searched.total)}`)
  // 排序要分得开：干扰项如果也进候选，得分必须低于上一件。
  const otherHit = searched.objects.find((item) => item.object === OTHER_OBJECT)
  if (otherHit !== undefined) assert.ok(otherHit.score < hit.score, `干扰项得分不低于上一件：${JSON.stringify(searched.objects)}`)
  // 换搜另一件事时，第一件要换成它。
  const otherQuery = call('engram_object', { action: 'list', query: OTHER_OBJECT })
  assert.equal(otherQuery.objects[0] && otherQuery.objects[0].object, OTHER_OBJECT,
    `搜另一件事时没有排第一：${JSON.stringify(otherQuery.objects)}`)
})

await check('步骤2-c 搜索不只比对象名：链里的方向、备注也命中', () => {
  const byDirection = call('engram_object', { action: 'list', query: '契约断言' })
  assert.ok(byDirection.objects.some((item) => item.object === OBJECT_NAME),
    `按方向词搜不到对象：${JSON.stringify(byDirection)}`)
  const byNote = call('engram_object', { action: 'list', query: '先读宿主契约' })
  assert.ok(byNote.objects.some((item) => item.object === OBJECT_NAME),
    `按链备注搜不到对象：${JSON.stringify(byNote)}`)
})

await check('步骤2-d 按搜回的 id 再 show：看的还是上一件，步骤顺序完整', () => {
  assert.ok(searched !== null, '上一步没有搜到对象')
  const view = call('engram_object', { action: 'show', object: searched.objects[0].id })
  assert.equal(view.object, OBJECT_NAME, `按 id show 读错了对象：${JSON.stringify(view.object)}`)
  assert.deepEqual(view.chains[0].steps.map((step) => step.family), ['写断言', '跑测试', '改代码', 'git 推送'],
    `show 的步骤顺序不对：${JSON.stringify(view.chains[0].steps)}`)
})

await check('步骤2-e 类似任务再走一次：append 追新链，list query 仍搜得回并显示链数', () => {
  const receipt = call('engram_object', {
    action: 'append',
    object: OBJECT_NAME,
    chain: [
      { family: '写断言', direction: '回归断言' },
      { family: '跑测试', direction: '回归绿' },
      { family: 'git 推送', direction: '只推两文件' },
    ],
    note: '隔天又做了一件同类任务',
  })
  assert.equal(receipt.action, 'append', `append 回执不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.chains, 2, `没追成第二条链：${JSON.stringify(receipt)}`)
  assert.equal(receipt.at.chainIndex, 2, `新链序号不对：${JSON.stringify(receipt.at)}`)
  assert.equal(readObjects(dataDir)[0].chains[1].note, '隔天又做了一件同类任务', '链备注没落库')
  const again = call('engram_object', { action: 'list', query: OBJECT_NAME })
  const hit = again.objects.find((item) => item.object === OBJECT_NAME)
  assert.ok(hit !== undefined, `追加后搜不回对象：${JSON.stringify(again)}`)
  assert.equal(hit.chains, 2, `搜索结果里的链数不是 2：${JSON.stringify(hit)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 3：某步失败 → branch 挂分支；list 能看到那一步的 hints                  */
/* -------------------------------------------------------------------------- */

await check('步骤3-a 失败步骤挂分支：branch 落在 failed 那步，show 能看到分支', () => {
  const appended = call('engram_object', {
    action: 'append',
    object: OBJECT_NAME,
    chain: [
      { family: '改代码', direction: '补空值兜底', outcome: 'failed' },
      { family: '跑测试', direction: '回归绿', outcome: 'failed' },
    ],
    note: '第三次：改完还是红',
  })
  assert.equal(appended.chains, 3, `失败链没追加：${JSON.stringify(appended)}`)
  const branch = call('engram_object', {
    action: 'branch',
    object: OBJECT_NAME,
    chainIndex: 3,
    stepPath: [2],
    when: BRANCH_WHEN[0],
    steps: [{ family: '跑测试', direction: '回归绿', note: BRANCH_NOTE }],
  })
  assert.equal(branch.action, 'branch', `branch 回执不对：${JSON.stringify(branch)}`)
  assert.equal(branch.depth, 1, `分支深度不对：${JSON.stringify(branch)}`)
  assert.equal(branch.branches, 1, `分支数不对：${JSON.stringify(branch)}`)
  const view = call('engram_object', { action: 'show', object: OBJECT_NAME })
  const failedStep = view.chains[2].steps[1]
  assert.equal(failedStep.outcome, 'failed', '失败步骤标记丢了')
  assert.ok(Array.isArray(failedStep.branches) && failedStep.branches.length === 1,
    `show 里看不到分支：${JSON.stringify(failedStep)}`)
  assert.equal(failedStep.branches[0].when, BRANCH_WHEN[0], '分支的 when 没读回')
  assert.equal(failedStep.branches[0].steps[0].note, BRANCH_NOTE, '分支步骤备注没读回')
})

await check('步骤3-b branch 护栏：非 failed 步骤、空话 when 都被拒', () => {
  assert.throws(() => call('engram_object', {
    action: 'branch',
    object: OBJECT_NAME,
    chainIndex: 1,
    stepPath: [1], // 这条是 outcome=ok 的「写断言」
    when: '依赖没装，Cannot find module',
    steps: [{ family: '跑测试', direction: '回归绿' }],
  }), /failed/u, '给非 failed 步骤挂分支没有被拒')
  assert.throws(() => call('engram_object', {
    action: 'branch',
    object: OBJECT_NAME,
    chainIndex: 3,
    stepPath: [2],
    when: '报错',
    steps: [{ family: '跑测试', direction: '回归绿' }],
  }), /具体意外/u, '空话 when 没有被拒')
})

await check('步骤3-c 三次同类分支后 list 能看到那一步的 hints（promotion 提示）', () => {
  for (const when of BRANCH_WHEN.slice(1)) {
    const branch = call('engram_object', {
      action: 'branch',
      object: OBJECT_NAME,
      chainIndex: 3,
      stepPath: [2],
      when,
      steps: [{ family: '跑测试', direction: '回归绿', note: BRANCH_NOTE }],
    })
    assert.ok(branch.branches >= 2, `分支没累加：${JSON.stringify(branch)}`)
  }
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 2, `list 条数不对：${JSON.stringify(list)}`)
  const item = list.objects.find((row) => row.object === OBJECT_NAME)
  assert.ok(item !== undefined, `list 里找不到上一件：${JSON.stringify(list.objects.map((row) => row.object))}`)
  assert.equal(item.chains, 3, `链数不对：${JSON.stringify(item)}`)
  assert.deepEqual([...item.families].sort(), ['git 推送', '写断言', '改代码', '跑测试'].sort(),
    `list 显示的族不对：${JSON.stringify(item.families)}`)
  assert.ok(Array.isArray(item.hints) && item.hints.length >= 1,
    `三次同类分支后 list 没有 hints：${JSON.stringify(item)}`)
  const promoted = item.hints.find((hint) => hint.reason === 'steps')
  assert.ok(promoted !== undefined, `没有「常用分支」steps 提示：${JSON.stringify(item.hints)}`)
  assert.equal(promoted.count, 3, `提示计数不是 3：${JSON.stringify(promoted)}`)
  assert.ok(promoted.steps.includes('跑测试'), `提示的步骤里没有那一步的族：${JSON.stringify(promoted.steps)}`)
  assert.equal(promoted.window, 5, `提示窗口不对：${JSON.stringify(promoted.window)}`)
  assert.ok(Array.isArray(promoted.places) && promoted.places.length === 3,
    `提示没定位到三次分支：${JSON.stringify(promoted.places)}`)
  for (const place of promoted.places) {
    assert.equal(place.chainIndex, 3, `提示定位到别的链：${JSON.stringify(place)}`)
    assert.deepEqual(place.stepPath.slice(0, 1), [2], `提示没定位到失败那步：${JSON.stringify(place)}`)
  }
})

await check('步骤3-d list query 搜回同一对象时也带 hints（搜索不吞提示）', () => {
  const result = call('engram_object', { action: 'list', query: OBJECT_NAME })
  const hit = result.objects.find((item) => item.object === OBJECT_NAME)
  assert.ok(hit !== undefined, `搜索没命中：${JSON.stringify(result)}`)
  assert.ok(Array.isArray(hit.hints) && hit.hints.length >= 1,
    `搜索结果里没有 hints：${JSON.stringify(hit)}`)
  assert.ok(hit.hints.some((hint) => hint.reason === 'steps' && hint.count === 3),
    `搜索结果里的提示不对：${JSON.stringify(hit.hints)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 4：对象不进 engram_recall；对象自己 list query 找得到                       */
/* -------------------------------------------------------------------------- */

let recall = null

await check('步骤4-a engram_recall 正常召回经验：候选都是经验行，没有对象 id', () => {
  recall = call('engram_recall', { intent: '补契约断言' })
  assert.ok(Array.isArray(recall.candidates), `recall 没有 candidates：${JSON.stringify(recall)}`)
  assert.ok(recall.candidates.length >= 1, `召回不到前置经验（断言会空转）：${JSON.stringify(recall)}`)
  const evidenceIds = recall.candidates.flatMap((candidate) => (candidate.evidence || []).map((item) => String(item.id || '')))
  assert.ok(evidenceIds.length >= 1, `候选里没有 evidence id：${JSON.stringify(recall.candidates)}`)
  for (const id of evidenceIds) {
    assert.match(id, /^ex_/u, `召回证据里出现非经验 id「${id}」`)
  }
  assert.doesNotMatch(JSON.stringify(recall.candidates), /ob_[0-9a-f]{8}/u,
    '经验召回里出现了对象 id')
  assert.equal(Object.prototype.hasOwnProperty.call(recall, 'objects'), false, 'engram_recall 里出现了 objects 字段')
})

await check('步骤4-b 对象内容不进召回：对象名/链备注/分支都不出现在召回结果里', () => {
  assert.ok(recall !== null, '上一步没有召回结果')
  const blob = JSON.stringify(recall)
  assert.ok(!blob.includes(OBJECT_NAME), `召回结果里出现了对象名：${OBJECT_NAME}`)
  assert.ok(!blob.includes(created.id), `召回结果里出现了对象 id：${created.id}`)
  assert.ok(!blob.includes('先读宿主契约'), '召回结果里出现了链备注（对象内容）')
  assert.ok(!blob.includes(BRANCH_WHEN[0]), '召回结果里出现了分支的 when（对象内容）')
  // 经验库里也没有任何一行是这件任务：对象只在 objects.jsonl。
  const experiences = readStore(dataDir).experiences
  assert.ok(!experiences.some((row) => row.intent === OBJECT_NAME), '对象被当成经验写进了经验库')
  const shardFiles = fs.readdirSync(path.join(dataDir, 'library')).filter((name) => name.endsWith('.jsonl'))
  assert.ok(!shardFiles.includes(OBJECTS_FILE), `library/ 里出现了对象文件：${JSON.stringify(shardFiles)}`)
})

await check('步骤4-c 对象自己 list query 找得到（召回不涉及对象库，闭环靠对象搜索）', () => {
  const result = call('engram_object', { action: 'list', query: OBJECT_NAME })
  assert.ok(result.objects.some((item) => item.object === OBJECT_NAME),
    `engram_recall 之后对象自己搜不到了：${JSON.stringify(result)}`)
  assert.equal(readObjects(dataDir).length, 2, '对象库条数变了')
})

/* -------------------------------------------------------------------------- */
/* 步骤 5：提示段 / 工具描述确实引导模型写对象                                  */
/* -------------------------------------------------------------------------- */

await check('步骤5-a 提示段含 engram_object，并写清「可复用做法 vs 多步任务」分工', () => {
  const hint = renderHint({ dataDir }, 1400)
  assert.ok(hint.length > 0, '提示段是空的')
  const firstLine = hint.split('\n')[0]
  assert.ok(firstLine.includes('engram_object'), `提示段没有 engram_object：${firstLine}`)
  assert.ok(firstLine.includes('engram_record'), `提示段没提 engram_record：${firstLine}`)
  assert.match(firstLine, /(多步|任务流水)[^。\n]*engram_object|engram_object[^。\n]*(多步|任务流水)/u,
    `提示段没写清多步任务用 engram_object：${firstLine}`)
  assert.match(firstLine, /(可复用做法|流水账)/u,
    `提示段没写清「只记可复用做法」的分工：${firstLine}`)
})

await check('步骤5-b 提示段「写」句守 160 字预算（0.41 计划书 §4）', () => {
  const hint = renderHint({ dataDir }, 1400)
  const firstLine = hint.split('\n')[0]
  const chars = [...firstLine].length
  assert.ok(chars > 0, '提示段首行是空的')
  assert.ok(chars <= 160, `提示段首行 ${chars} 字，超过 160 字预算：${firstLine}`)
})

await check('步骤5-c engram_object 描述写清「什么时候写」与粒度（对象名=任务、一步=族+方向）', () => {
  const tool = toolByName.get('engram_object')
  assert.ok(tool !== undefined, '没有 engram_object 工具')
  const description = String(tool.description || '')
  assert.match(description, /(什么时候写|【什么时候写】)/u, `engram_object 描述没写什么时候写：${description}`)
  assert.match(description, /对象名/u, 'engram_object 描述没写「对象名」')
  assert.match(description, /(一条链|1\.\.n 条链)/u, 'engram_object 描述没写「一条链=一次做法」')
  assert.match(description, /(每步|一步)/u, 'engram_object 描述没写「一步」')
  assert.match(description, /(family|族)/u, 'engram_object 描述没写步的族')
  assert.match(description, /方向/u, 'engram_object 描述没写步的方向')
  assert.match(description, /不参与召回/u, 'engram_object 描述没写「不参与召回」（0.41 口径）')
  assert.match(String(tool.parameters.chain.description || ''), /已登记方向/u,
    `chain 参数没说明方向须是该族已登记方向：${tool.parameters.chain.description}`)
})

await check('步骤5-d engram_record 描述点明分工：整件任务流水改用 engram_object 记', () => {
  const tool = toolByName.get('engram_record')
  assert.ok(tool !== undefined, '没有 engram_record 工具')
  const description = String(tool.description || '')
  assert.ok(description.includes('engram_object'), `engram_record 描述没提 engram_object：${description}`)
  assert.match(description, /任务流水/u, 'engram_record 描述没点明「任务流水」该用 engram_object')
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
  console.log('复现命令：node kernel/tests/iter-041-s1.test.mjs')
  process.exit(1)
}
