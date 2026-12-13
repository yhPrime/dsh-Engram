/**
 * 0.38 记录链路与对象记录 · 第 4 轮「模拟真实使用」测试（S4）
 *
 * 命题：**跨操作一致性**。模型按一周真实维护节奏，只用工具接口（engram_family / engram_record /
 * engram_type / engram_object / engram_recall）维护同一个库，每一步都用回执与落盘数据对账：
 *
 *   周一：给 写断言 登记 3 个方向（契约断言/回归断言/探针先行），记 3 条经验；
 *         同时给 跑校验 登记 2 个方向（分母口径/回执对账），记 2 条经验。
 *   周二：engram_family rename 写断言→断言编排；旧方向在新族名下继续可用，
 *         engram_recall({family:'断言编排'}) 取得到，旧族名明确报「没有这个族」。
 *   周三：engram_family merge 跑校验→断言编排；跑校验 的方向跟到 断言编排，
 *         原 跑校验 行族改编排，旧族名按族取经验明确报错。
 *   周四：同一 intent+action 改族重记（断言编排→跑校验2）；就地合并成一行、
 *         旧方向被摘掉，回执用 tagWarning 说明摘了哪条（不静默串族）。
 *   周五：造多步对象（每步=方向+族）；改名后 engram_object show 解析出新族名；
 *         再把经验 assign 到另一族，对象步方向按「步自己的族」重新校验：
 *         已存在的步仍合法，想拿新族硬挂旧方向会被拒。
 *   全程：裸命令/裸工具名、跨族方向、泛词族名、非字符串族名一律拒；
 *         所有拒收都不改动族/行/对象/方向词表，收尾时数据自洽。
 *
 * 两处对题面的口径说明（工具接口本身的约束，不是测试取巧）：
 *   - 方向必须挂在一条经验行上登记（engram_type label 需要 id），所以每族的第一条记录
 *     兼任「方向登记锚点」：写断言 3 条里的第 1 条、跑校验 2 条里的第 1 条。
 *     它本身就是题面要求的那条经验，不是额外补的数据。
 *   - 「assign 到另一族，对象步方向按新族重校验」：engram_family assign 只动经验行、不动对象链，
 *     所以这里把对象族的一条经验 assign 到 跑校验2，再验证对象步仍按自己的族（断言编排2）
 *     解析方向；同时验证用 跑校验2 硬挂 断言编排2 的方向会被拒。
 *
 * 硬约束：只读 kernel/client 代码；夹具只用 mkdtemp 造的临时目录（.exp），绝不碰真实库
 * C:\Users\yh\WorkDeepSeek\.exp；本文件是唯一产物。
 * Run: node kernel/tests/iter-038-r4-s4.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { readStore } from '../store.js'
import { readObjects } from '../objects.js'
import { familyIdByName, readFamilyRegistry, resolveFamilyRef } from '../family-registry.js'
import {
  directionFamilyOf,
  directionsOfFamily,
  readTagOverrides,
  validateDirectionForFamily,
} from '../tag-registry.js'
import { normalizeFamilyName } from '../family-name.js'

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

function makeFixture(prefix) {
  const fixtureBase = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const fixtureDataDir = path.join(fixtureBase, '.exp')
  ensureDefaultTypes(fixtureDataDir) // plugin.js 首次启动做的同一件事
  const tools = buildTools((definition) => definition, { dataDir: fixtureDataDir })
  const call = (name, args) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool !== undefined, `工具不存在：${name}`)
    return tool.execute(args)
  }
  return { base: fixtureBase, dataDir: fixtureDataDir, call }
}

let main = null
try {
  main = makeFixture('iter-038-r4-s4-')
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}
const { base, dataDir, call } = main

const norm = (value) => normalizeFamilyName(value)
const visibleRows = () => (readStore(dataDir).experiences || [])
  .filter((row) => row !== null && typeof row === 'object' && !row.deleted_at && !row.superseded_by && !row.retired_at)
const rowById = (id) => (readStore(dataDir).experiences || []).find((row) => row.id === id)
const familyCounts = () => {
  const map = new Map()
  for (const item of call('engram_family', { action: 'list' }).families || []) map.set(item.family, item.count)
  return map
}
const directionEntries = () => readTagOverrides(dataDir).filter((item) => item.facet === 'direction')
const familyRegistry = () => readFamilyRegistry(dataDir)
const objectCount = () => readObjects(dataDir).length

function expectAdded(receipt, label) {
  assert.equal(receipt && receipt.skipped, undefined, `「${label}」被拒记了：${JSON.stringify(receipt)}`)
  assert.equal(receipt.action, 'added', `「${label}」没落库：${JSON.stringify(receipt)}`)
  assert.match(String(receipt.id || ''), /^ex_/u, `「${label}」经验 id 形态不对：${JSON.stringify(receipt)}`)
  return receipt
}

function expectSkipped(receipt, label) {
  assert.equal(receipt && receipt.skipped, true, `「${label}」没被拒记：${JSON.stringify(receipt)}`)
  assert.ok(String(receipt.reason || '').trim() !== '', `「${label}」被拒但没给 reason：${JSON.stringify(receipt)}`)
  return receipt
}

function expectThrows(label, fn, pattern) {
  let thrown = null
  let returned
  try {
    returned = fn()
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown !== null, `「${label}」没有被拒（实际返回：${JSON.stringify(returned)}）`)
  if (pattern !== undefined) {
    assert.match(String((thrown && thrown.message) || thrown), pattern, `「${label}」的报错文案不对：${thrown && thrown.message}`)
  }
  return thrown
}

function expectFamilyCounts(expected, label) {
  const actual = familyCounts()
  const actualSorted = [...actual.entries()].sort()
  const expectedSorted = [...expected.entries()].sort()
  assert.deepEqual(actualSorted, expectedSorted, `${label}族清单不对：${JSON.stringify(actualSorted)} ≠ ${JSON.stringify(expectedSorted)}`)
}

/* -------------------------------------------------------------------------- */
/* 周一前：夹具隔离 + 干净临时库                                                */
/* -------------------------------------------------------------------------- */

const WA = '写断言'
const WA_RENAMED = '断言编排'
const WA_RENAMED2 = '断言编排2'
const RUN = '跑校验'
const RUN2 = '跑校验2'
const WA_DIRECTIONS = ['契约断言', '回归断言', '探针先行']
const RUN_DIRECTIONS = ['分母口径', '回执对账']

let writeFamilyId = ''
let runFamilyId = ''
let waAnchor = null
let waContract = null
let waRegression = null
let waAfterRename = null
let waAfterMerge = null
let runAnchor = null
let runReceipt = null
let rerecordReceipt = null
let objectCreated = null
let objectFamilyId = ''

check('周日-0a 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep),
    `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

check('周日-0b 全新临时库：没有动作族、没有方向、没有对象', () => {
  assert.deepEqual(call('engram_family', { action: 'list' }).families, [], '新库不该有族')
  assert.deepEqual(directionEntries(), [], `新库不该有用户方向：${JSON.stringify(directionEntries())}`)
  assert.equal(objectCount(), 0, '新库不该有对象')
})

/* -------------------------------------------------------------------------- */
/* 周一：两族登记方向，写断言记 3 条、跑校验记 2 条                              */
/* -------------------------------------------------------------------------- */

check('周一-1a engram_family create 写断言：族登记成功，拿到稳定族 id', () => {
  const created = call('engram_family', { action: 'create', family: WA })
  assert.equal(created.family, WA, `族名回执不对：${JSON.stringify(created)}`)
  assert.equal(created.created, true, `新族应报 created:true：${JSON.stringify(created)}`)
  writeFamilyId = familyIdByName(familyRegistry(), WA)
  assert.match(String(writeFamilyId), /^fm_/u, `写断言 没拿到稳定族 id：${JSON.stringify(familyRegistry())}`)
  // 空族会进 created-families：list 里以 0 条出现（这是 engram_family create 的既有语义）。
  expectFamilyCounts(new Map([[WA, 0]]), '写断言 create 但还没有行时')
})

check('周一-1b 记写断言第 1 条（方向登记锚点）：族落 写断言、不报 tagWarning', () => {
  waAnchor = expectAdded(call('engram_record', {
    intent: '按方向补写断言前先落一条锚点',
    action: '先记一条写断言锚点经验',
    outcome: 'success',
    family: WA,
    typeName: '开发',
  }), '写断言锚点')
  assert.equal(rowById(waAnchor.id).family, WA, `锚点行族不对：${JSON.stringify(rowById(waAnchor.id))}`)
  assert.equal(waAnchor.tagWarning, undefined, `有族却报了 tagWarning：${waAnchor.tagWarning}`)
})

check('周一-1c engram_type label 一次登记 3 个方向（facet=direction + family=写断言）', () => {
  const receipt = call('engram_type', {
    action: 'label',
    id: waAnchor.id,
    labels: WA_DIRECTIONS,
    facet: 'direction',
    family: WA,
    tagDescription: '写断言族内场景',
  })
  assert.equal(receipt.action, 'label', `回执 action 不对：${JSON.stringify(receipt)}`)
  for (const name of WA_DIRECTIONS) assert.ok(receipt.labels.includes(name), `登记后方向「${name}」没挂上：${JSON.stringify(receipt.labels)}`)
  assert.equal(receipt.tagWarning, undefined, `登记方向后报了 tagWarning：${receipt.tagWarning}`)
})

check('周一-1d 3 个方向落盘：facet=direction、归属族=写断言、解析只认 写断言', () => {
  const stored = directionEntries()
  assert.deepEqual(stored.map((item) => item.name).sort(), [...WA_DIRECTIONS].sort(),
    `方向词表不对：${JSON.stringify(stored)}`)
  for (const item of stored) {
    assert.equal(item.family, WA, `方向「${item.name}」归属族不对：${JSON.stringify(item)}`)
    assert.equal(validateDirectionForFamily(item.name, WA).ok, true, `方向「${item.name}」解析不到 写断言`)
    assert.equal(validateDirectionForFamily(item.name, RUN).ok, false, `方向「${item.name}」被误判属于 跑校验`)
  }
  assert.deepEqual([...directionsOfFamily(WA)].sort(), [...WA_DIRECTIONS].sort(),
    `directionsOfFamily(写断言) 不对：${JSON.stringify(directionsOfFamily(WA))}`)
})

check('周一-1e 记写断言第 2 条：带 契约断言，落库并回执方向', () => {
  waContract = expectAdded(call('engram_record', {
    intent: '给记录链路写契约断言',
    action: '按 engram_record 契约逐字段写契约断言',
    outcome: 'success',
    family: WA,
    context: ['契约断言'],
    typeName: '开发',
  }), '契约断言经验')
  assert.deepEqual(waContract.tags, ['契约断言'], `回执方向不对：${JSON.stringify(waContract.tags)}`)
  assert.equal(waContract.tagWarning, undefined, `带已登记方向却报 tagWarning：${waContract.tagWarning}`)
})

check('周一-1f 记写断言第 3 条：带 回归断言，落库并回执方向', () => {
  waRegression = expectAdded(call('engram_record', {
    intent: '给 0.38 已修缺陷补回归断言',
    action: '补 0.37 缺陷的回归断言用例',
    outcome: 'success',
    family: WA,
    context: ['回归断言'],
    typeName: '开发',
  }), '回归断言经验')
  assert.deepEqual(waRegression.tags, ['回归断言'], `回执方向不对：${JSON.stringify(waRegression.tags)}`)
  assert.equal(waRegression.tagWarning, undefined, `带已登记方向却报 tagWarning：${waRegression.tagWarning}`)
})

check('周一-1g 写断言 3 条；按族取经验恰好取到这 3 条', () => {
  expectFamilyCounts(new Map([[WA, 3]]), '周一写断言')
  const reply = call('engram_recall', { family: WA, limit: 8 })
  assert.equal(reply.mode, 'family', `mode 不对：${reply.mode}`)
  assert.equal(reply.count, 3, `写断言 族内条数不对：${reply.count}`)
  assert.deepEqual(reply.candidates.map((item) => item.id).sort(),
    [waAnchor.id, waContract.id, waRegression.id].sort(),
    `写断言 取到的行不对：${JSON.stringify(reply.candidates.map((item) => item.id))}`)
})

check('周一-2a engram_family create 跑校验：族登记成功', () => {
  const created = call('engram_family', { action: 'create', family: RUN })
  assert.equal(created.family, RUN, `族名回执不对：${JSON.stringify(created)}`)
  assert.equal(created.created, true, `新族应报 created:true：${JSON.stringify(created)}`)
  runFamilyId = familyIdByName(familyRegistry(), RUN)
  assert.match(String(runFamilyId), /^fm_/u, `跑校验 没拿到稳定族 id：${JSON.stringify(familyRegistry())}`)
})

check('周一-2b 记跑校验第 1 条（方向登记锚点）：族落 跑校验', () => {
  runAnchor = expectAdded(call('engram_record', {
    intent: '跑校验前先固定分母口径',
    action: '把分母口径写进校验脚本',
    outcome: 'success',
    family: RUN,
    typeName: '开发',
  }), '跑校验锚点')
  assert.equal(rowById(runAnchor.id).family, RUN, `锚点行族不对：${JSON.stringify(rowById(runAnchor.id))}`)
})

check('周一-2c engram_type label 登记 跑校验 的 2 个方向（分母口径/回执对账）', () => {
  const receipt = call('engram_type', {
    action: 'label',
    id: runAnchor.id,
    labels: RUN_DIRECTIONS,
    facet: 'direction',
    family: RUN,
    tagDescription: '跑校验族内场景',
  })
  assert.equal(receipt.action, 'label', `回执 action 不对：${JSON.stringify(receipt)}`)
  for (const name of RUN_DIRECTIONS) assert.ok(receipt.labels.includes(name), `登记后方向「${name}」没挂上：${JSON.stringify(receipt.labels)}`)
  for (const name of RUN_DIRECTIONS) {
    assert.equal(validateDirectionForFamily(name, RUN).ok, true, `方向「${name}」解析不到 跑校验`)
    assert.equal(validateDirectionForFamily(name, WA).ok, false, `方向「${name}」被误判属于 写断言`)
  }
})

check('周一-2d 记跑校验第 2 条：带 回执对账，落库并回执方向', () => {
  runReceipt = expectAdded(call('engram_record', {
    intent: '把校验回执和落盘数据逐项对账',
    action: '按回执对账逐项核对落盘数据',
    outcome: 'success',
    family: RUN,
    context: ['回执对账'],
    typeName: '开发',
  }), '回执对账经验')
  assert.deepEqual(runReceipt.tags, ['回执对账'], `回执方向不对：${JSON.stringify(runReceipt.tags)}`)
  assert.equal(runReceipt.tagWarning, undefined, `带已登记方向却报 tagWarning：${runReceipt.tagWarning}`)
})

check('周一-2e 两族各 3+2 条；跑校验 按族取到 2 条', () => {
  expectFamilyCounts(new Map([[WA, 3], [RUN, 2]]), '周一收尾')
  const reply = call('engram_recall', { family: RUN, limit: 8 })
  assert.equal(reply.mode, 'family', `mode 不对：${reply.mode}`)
  assert.equal(reply.count, 2, `跑校验 族内条数不对：${reply.count}`)
  assert.deepEqual(reply.candidates.map((item) => item.id).sort(),
    [runAnchor.id, runReceipt.id].sort(),
    `跑校验 取到的行不对：${JSON.stringify(reply.candidates.map((item) => item.id))}`)
})

/* -------------------------------------------------------------------------- */
/* 周二：rename 写断言→断言编排，旧方向跟着走                                   */
/* -------------------------------------------------------------------------- */

check('周二-1 engram_family rename 写断言→断言编排：行一起改，旧名消失', () => {
  const receipt = call('engram_family', { action: 'rename', family: WA, newName: WA_RENAMED })
  assert.equal(receipt.action, 'rename', `回执 action 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.target, WA_RENAMED, `回执 target 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 3, `改名行数不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.merged, false, `目标族不存在时不该报 merged：${JSON.stringify(receipt)}`)
  expectFamilyCounts(new Map([[WA_RENAMED, 3], [RUN, 2]]), '周二改名后')
  const entry = familyRegistry().find((item) => item.name === WA_RENAMED)
  assert.ok(entry !== undefined, 'families.json 里没有 断言编排')
  assert.equal(entry.id, writeFamilyId, 'rename 换了族稳定 id（对象引用会悬空）')
  assert.equal(familyRegistry().some((item) => item.name === WA), false, 'families.json 里还留着旧名 写断言')
})

check('周二-2 方向的归属族跟着 rename 迁到 断言编排', () => {
  const stored = directionEntries()
  const waOnly = stored.filter((item) => WA_DIRECTIONS.includes(item.name))
  assert.deepEqual(waOnly.map((item) => item.name).sort(), [...WA_DIRECTIONS].sort(),
    `改名后写断言方向不对：${JSON.stringify(stored)}`)
  for (const item of waOnly) {
    assert.equal(item.family, WA_RENAMED, `方向「${item.name}」改名后仍归属「${item.family}」`)
    assert.equal(validateDirectionForFamily(item.name, WA_RENAMED).ok, true, `方向「${item.name}」解析不到 断言编排`)
    assert.equal(validateDirectionForFamily(item.name, WA).ok, false, `方向「${item.name}」还能挂到已改名的 写断言 上`)
  }
  assert.deepEqual([...directionsOfFamily(WA_RENAMED)].sort(), [...WA_DIRECTIONS].sort(),
    `directionsOfFamily(断言编排) 不对：${JSON.stringify(directionsOfFamily(WA_RENAMED))}`)
  assert.deepEqual(directionsOfFamily(WA), [], `旧族名下还能查到方向：${JSON.stringify(directionsOfFamily(WA))}`)
})

check('周二-2b 改名后立即按族取：断言编排 3 条；旧名 写断言 明确报错', () => {
  const reply = call('engram_recall', { family: WA_RENAMED, limit: 8 })
  assert.equal(reply.mode, 'family', `mode 不对：${reply.mode}`)
  assert.equal(reply.family, WA_RENAMED, `family 回执不对：${reply.family}`)
  assert.equal(reply.count, 3, `改名后立即按族取的条数不对：${reply.count}`)
  assert.deepEqual(reply.candidates.map((item) => item.id).sort(),
    [waAnchor.id, waContract.id, waRegression.id].sort(),
    `改名后立即按族取到的行不对：${JSON.stringify(reply.candidates.map((item) => item.id))}`)
  expectThrows('改名后立即按旧族名召回', () => call('engram_recall', { family: WA }), /没有这个族/u)
})

check('周二-3 旧方向在新族名下可用：family=断言编排 + 契约断言 落库', () => {
  waAfterRename = expectAdded(call('engram_record', {
    intent: '族改名后用旧方向继续记经验',
    action: '改名后用契约断言补一条',
    outcome: 'success',
    family: WA_RENAMED,
    context: ['契约断言'],
    typeName: '开发',
  }), '改名后旧方向经验')
  assert.deepEqual(waAfterRename.tags, ['契约断言'], `回执方向不对：${JSON.stringify(waAfterRename.tags)}`)
  assert.equal(waAfterRename.tagWarning, undefined, `旧方向被判跨族：${waAfterRename.tagWarning}`)
  expectFamilyCounts(new Map([[WA_RENAMED, 4], [RUN, 2]]), '周二旧方向补记后')
})

check('周二-4 按新族名取经验：断言编排 4 条；旧名 写断言 明确报「没有这个族」', () => {
  const reply = call('engram_recall', { family: WA_RENAMED, limit: 8 })
  assert.equal(reply.mode, 'family', `mode 不对：${reply.mode}`)
  assert.equal(reply.family, WA_RENAMED, `family 回执不对：${reply.family}`)
  assert.equal(reply.count, 4, `断言编排 族内条数不对：${reply.count}`)
  assert.ok(reply.candidates.some((item) => item.id === waAfterRename.id), '改名后补的经验没出现在族召回里')
  expectThrows('按旧族名召回', () => call('engram_recall', { family: WA }), /没有这个族/u)
})

/* -------------------------------------------------------------------------- */
/* 周三：merge 跑校验→断言编排，方向和行都跟过去                                */
/* -------------------------------------------------------------------------- */

check('周三-1 engram_family merge 跑校验→断言编排：跑校验 行族改编排，目标族存在报 merged', () => {
  const receipt = call('engram_family', {
    action: 'merge',
    names: [RUN],
    newName: WA_RENAMED,
  })
  assert.equal(receipt.action, 'merge', `回执 action 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.target, WA_RENAMED, `回执 target 不对：${JSON.stringify(receipt)}`)
  assert.deepEqual(receipt.sources, [RUN], `回执 sources 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 2, `合并行数不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.merged, true, `目标族已有行时应报 merged:true：${JSON.stringify(receipt)}`)
  expectFamilyCounts(new Map([[WA_RENAMED, 6]]), '周三合并后')
  for (const row of [rowById(runAnchor.id), rowById(runReceipt.id)]) {
    assert.equal(row.family, WA_RENAMED, `原 跑校验 行族没改成 断言编排：${JSON.stringify(row)}`)
  }
})

check('周三-2 跑校验 的 2 个方向跟到 断言编排；5 个方向都在新族名下', () => {
  const stored = directionEntries()
  assert.equal(stored.length, 5, `合并后方向词表条数不对：${JSON.stringify(stored)}`)
  for (const name of RUN_DIRECTIONS) {
    const item = stored.find((entry) => entry.name === name)
    assert.ok(item !== undefined, `合并后方向词表里没有「${name}」：${JSON.stringify(stored.map((entry) => entry.name))}`)
    assert.equal(item.family, WA_RENAMED, `跑校验 的方向「${name}」没迁到 断言编排：归属「${item.family}」`)
    assert.equal(validateDirectionForFamily(name, WA_RENAMED).ok, true, `方向「${name}」在 断言编排 下不可用`)
    assert.equal(validateDirectionForFamily(name, RUN).ok, false, `方向「${name}」还能挂到已合并的 跑校验 上`)
  }
  assert.deepEqual([...directionsOfFamily(WA_RENAMED)].sort(), [...WA_DIRECTIONS, ...RUN_DIRECTIONS].sort(),
    `合并后 断言编排 的方向清单不对：${JSON.stringify(directionsOfFamily(WA_RENAMED))}`)
  assert.deepEqual(directionsOfFamily(RUN), [], `已合并的 跑校验 名下还能查到方向：${JSON.stringify(directionsOfFamily(RUN))}`)
})

check('周三-3 跑校验 的族 id 变成 断言编排 的别名（对象旧引用仍能解析）', () => {
  const registry = familyRegistry()
  const target = registry.find((item) => item.name === WA_RENAMED)
  assert.ok(target !== undefined, 'families.json 里没有 断言编排')
  assert.equal(target.id, writeFamilyId, 'merge 后 断言编排 的稳定 id 变了')
  assert.ok(target.aliases.includes(runFamilyId), `跑校验 的族 id 没记进别名：${JSON.stringify(target)}`)
  const ref = resolveFamilyRef(registry, runFamilyId)
  assert.ok(ref !== null, '跑校验 的族 id 解析不到任何族')
  assert.equal(ref.name, WA_RENAMED, `跑校验 的 id 解析出的族名不对：${JSON.stringify(ref)}`)
  assert.equal(ref.aliasOf, runFamilyId, `跑校验 的 id 应标 aliasOf 自身：${JSON.stringify(ref)}`)
})

check('周三-4 合并后的旧方向可用：family=断言编排 + 回执对账 落库', () => {
  waAfterMerge = expectAdded(call('engram_record', {
    intent: '合并族之后继续用跑校验的方向',
    action: '合并后用回执对账补一条',
    outcome: 'success',
    family: WA_RENAMED,
    context: ['回执对账'],
    typeName: '开发',
  }), '合并后旧方向经验')
  assert.deepEqual(waAfterMerge.tags, ['回执对账'], `回执方向不对：${JSON.stringify(waAfterMerge.tags)}`)
  assert.equal(waAfterMerge.tagWarning, undefined, `合并后的方向被判跨族：${waAfterMerge.tagWarning}`)
  expectFamilyCounts(new Map([[WA_RENAMED, 7]]), '周三旧方向补记后')
})

check('周三-5 断言编排 取到 7 条；已合并的 跑校验 明确报「没有这个族」', () => {
  const reply = call('engram_recall', { family: WA_RENAMED, limit: 8 })
  assert.equal(reply.count, 7, `断言编排 族内条数不对：${reply.count}`)
  assert.ok(reply.candidates.some((item) => item.id === runAnchor.id), '原 跑校验 行没出现在 断言编排 的召回里')
  assert.ok(reply.candidates.some((item) => item.id === waAfterMerge.id), '合并后补的经验没出现在 断言编排 的召回里')
  expectThrows('按已合并的旧族名召回', () => call('engram_recall', { family: RUN }), /没有这个族/u)
})

check('周三-6 跨族方向（跑校验2 + 回执对账）被拒：方向已经属于 断言编排', () => {
  const receipt = expectSkipped(call('engram_record', {
    intent: '在另一个族里硬挂断言编排的方向',
    action: '在跑校验2里引用回执对账方向',
    outcome: 'success',
    family: RUN2,
    context: ['回执对账'],
    typeName: '开发',
  }), '跨族方向记录')
  assert.match(String(receipt.reason), /回执对账/u, `拒绝原因没点出方向：${receipt.reason}`)
  assert.match(String(receipt.reason), /断言编排/u, `拒绝原因没点出方向的归属族：${receipt.reason}`)
  assert.match(String(receipt.reason), /不符/u, `拒绝原因不是「与族不符」：${receipt.reason}`)
  expectFamilyCounts(new Map([[WA_RENAMED, 7]]), '跨族方向被拒后')
})

/* -------------------------------------------------------------------------- */
/* 周四：同一 intent+action 改族重记 → 合并、旧方向摘除并告警                   */
/* -------------------------------------------------------------------------- */

const RERECORD_INTENT = '给记录链路写契约断言'
const RERECORD_ACTION = '按 engram_record 契约逐字段写契约断言'

check('周四-1 同一 intent+action 从 断言编排 改记到 跑校验2：就地合并成一行', () => {
  rerecordReceipt = call('engram_record', {
    intent: RERECORD_INTENT,
    action: RERECORD_ACTION,
    outcome: 'success',
    family: RUN2,
    typeName: '开发',
  })
  assert.equal(rerecordReceipt && rerecordReceipt.skipped, undefined, `改族重记被拒了：${JSON.stringify(rerecordReceipt)}`)
  assert.equal(rerecordReceipt.action, 'updated', `改族重记没合并成一行：${JSON.stringify(rerecordReceipt)}`)
  assert.equal(rerecordReceipt.id, waContract.id, `改族重记开了新行：${rerecordReceipt.id} ≠ ${waContract.id}`)
  assert.equal(rerecordReceipt.hits, 2, `合并后 hits 不对：${JSON.stringify(rerecordReceipt)}`)
})

check('周四-2 旧方向被摘，回执用 tagWarning 说清摘了哪条（不静默）', () => {
  const warn = String(rerecordReceipt.tagWarning || '')
  assert.ok(warn.includes('契约断言'), `回执没提被摘的旧方向：${JSON.stringify(rerecordReceipt)}`)
  assert.match(warn, /不属于|摘除/u, `回执没说明方向被摘：${warn}`)
})

check('周四-3 落盘：行族=跑校验2、旧方向不残留、没有多出一行', () => {
  const rows = visibleRows().filter((item) => item.action === RERECORD_ACTION)
  assert.equal(rows.length, 1, `同一做法留下了多行：${JSON.stringify(rows.map((item) => item.id))}`)
  const row = rows[0]
  assert.equal(row.id, waContract.id, `合并后行 id 变了：${row.id}`)
  assert.equal(row.family, RUN2, `合并后行族不是 跑校验2：${row.family}`)
  assert.equal(row.hits, 2, `合并后落盘 hits 不对：${row.hits}`)
  assert.deepEqual(row.context, [], `改族重记后还留着 断言编排 的方向：${JSON.stringify(row.context)}`)
  expectFamilyCounts(new Map([[WA_RENAMED, 6], [RUN2, 1]]), '周四收尾')
})

check('周四-4 行已不在 断言编排；跑校验2 能取到它；旧方向词表仍归 断言编排', () => {
  const oldReply = call('engram_recall', { family: WA_RENAMED, limit: 8 })
  assert.equal(oldReply.count, 6, `断言编排 族内条数不对：${oldReply.count}`)
  assert.equal(oldReply.candidates.some((item) => item.id === waContract.id), false, '改族后的行还能按 断言编排 取到')
  const newReply = call('engram_recall', { family: RUN2, limit: 8 })
  assert.equal(newReply.mode, 'family', `跑校验2 召回 mode 不对：${newReply.mode}`)
  assert.equal(newReply.count, 1, `跑校验2 族内条数不对：${newReply.count}`)
  assert.equal(newReply.candidates[0].id, waContract.id, `跑校验2 取到的行不对：${JSON.stringify(newReply.candidates)}`)
  const direction = directionEntries().find((item) => item.name === '契约断言')
  assert.ok(direction !== undefined, '契约断言 方向丢了')
  assert.equal(direction.family, WA_RENAMED, `契约断言 的方向归属不该跟着行改族：${JSON.stringify(direction)}`)
  assert.deepEqual(directionsOfFamily(RUN2), [], `跑校验2 名下不该凭空出现方向：${JSON.stringify(directionsOfFamily(RUN2))}`)
})

/* -------------------------------------------------------------------------- */
/* 周五：多步对象 + 改名解析 + assign 后方向按步自己的族重新校验                 */
/* -------------------------------------------------------------------------- */

check('周五-1 engram_object create：3 步都带方向，族=断言编排，落盘 familyId 一致', () => {
  objectCreated = call('engram_object', {
    action: 'create',
    object: '记录链路按方向补断言与回归覆盖',
    note: '一周维护里的多步任务',
    chain: [
      { family: WA_RENAMED, direction: '契约断言', note: '先按契约补断言' },
      { family: WA_RENAMED, direction: '回归断言', note: '再补回归断言' },
      { family: WA_RENAMED, direction: '探针先行', note: '最后做一次失败探针' },
    ],
  })
  assert.match(String(objectCreated.id || ''), /^ob_/u, `对象 id 形态不对：${JSON.stringify(objectCreated)}`)
  assert.equal(objectCreated.object, '记录链路按方向补断言与回归覆盖', `对象名回执不对：${objectCreated.object}`)
  assert.equal(objectCreated.chains, 1, `链数不对：${objectCreated.chains}`)
  assert.equal(objectCreated.steps, 3, `步数不对：${objectCreated.steps}`)
  const stored = readObjects(dataDir).find((item) => item.id === objectCreated.id)
  assert.ok(stored !== undefined, '对象没有落盘')
  objectFamilyId = familyIdByName(familyRegistry(), WA_RENAMED)
  assert.match(String(objectFamilyId), /^fm_/u, `断言编排 没拿到稳定族 id：${JSON.stringify(familyRegistry())}`)
  assert.deepEqual(stored.chains[0].steps.map((step) => step.familyId),
    [objectFamilyId, objectFamilyId, objectFamilyId],
    `对象步的族 id 不对：${JSON.stringify(stored.chains[0].steps)}`)
  assert.deepEqual(stored.chains[0].steps.map((step) => step.direction),
    ['契约断言', '回归断言', '探针先行'],
    `对象步的方向不对：${JSON.stringify(stored.chains[0].steps)}`)
})

check('周五-2 engram_family rename 断言编排→断言编排2：方向跟着走，对象引用不重建', () => {
  const receipt = call('engram_family', { action: 'rename', family: WA_RENAMED, newName: WA_RENAMED2 })
  assert.equal(receipt.action, 'rename', `回执 action 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.target, WA_RENAMED2, `回执 target 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 6, `改名行数不对：${JSON.stringify(receipt)}`)
  expectFamilyCounts(new Map([[WA_RENAMED2, 6], [RUN2, 1]]), '周五改名后')
  const entry = familyRegistry().find((item) => item.name === WA_RENAMED2)
  assert.ok(entry !== undefined, 'families.json 里没有 断言编排2')
  assert.equal(entry.id, writeFamilyId, '第二次 rename 换了族稳定 id（对象引用会悬空）')
  assert.deepEqual([...directionsOfFamily(WA_RENAMED2)].sort(), [...WA_DIRECTIONS, ...RUN_DIRECTIONS].sort(),
    `第二次改名后方向没全跟着走：${JSON.stringify(directionsOfFamily(WA_RENAMED2))}`)
  assert.deepEqual(directionsOfFamily(WA_RENAMED), [], `旧名 断言编排 下还能查到方向：${JSON.stringify(directionsOfFamily(WA_RENAMED))}`)
  const stored = readObjects(dataDir).find((item) => item.id === objectCreated.id)
  assert.deepEqual(stored.chains[0].steps.map((step) => step.familyId),
    [objectFamilyId, objectFamilyId, objectFamilyId],
    '改名动了对象步里存的族 id')
})

check('周五-3 engram_object show：3 步的族名解析成 断言编排2，方向保持', () => {
  const view = call('engram_object', { action: 'show', object: objectCreated.id })
  assert.equal(view.object, '记录链路按方向补断言与回归覆盖', `读回的对象名不对：${view.object}`)
  assert.deepEqual(
    view.chains[0].steps.map((step) => [step.family, step.direction]),
    [[WA_RENAMED2, '契约断言'], [WA_RENAMED2, '回归断言'], [WA_RENAMED2, '探针先行']],
    `改名后读回的步（族, 方向）不对：${JSON.stringify(view.chains[0].steps)}`,
  )
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 1, `对象条数不对：${JSON.stringify(list.objects)}`)
  assert.deepEqual(list.objects[0].families, [WA_RENAMED2], `对象清单里的族不对：${JSON.stringify(list.objects[0])}`)
  for (const step of view.chains[0].steps) {
    assert.equal(validateDirectionForFamily(step.direction, step.family).ok, true,
      `对象步方向「${step.direction}」在族「${step.family}」下不合法`)
  }
})

check('周五-4 engram_family assign 到另一族 跑校验2：行族改了，旧方向被摘', () => {
  const receipt = call('engram_family', { action: 'assign', family: RUN2, ids: [waRegression.id] })
  assert.equal(receipt.action, 'assign', `回执 action 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.target, RUN2, `回执 target 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 1, `指派行数不对：${JSON.stringify(receipt)}`)
  const row = rowById(waRegression.id)
  assert.ok(row !== undefined, '被指派的经验行不见了')
  assert.equal(row.family, RUN2, `行族没改成 跑校验2：${row.family}`)
  assert.deepEqual(row.context, [], `指派后还留着 断言编排2 的方向：${JSON.stringify(row.context)}`)
  expectFamilyCounts(new Map([[WA_RENAMED2, 5], [RUN2, 2]]), '周五指派后')
})

check('周五-5 assign 同族（断言编排2）是正控：方向保留、条数不变', () => {
  const receipt = call('engram_family', { action: 'assign', family: WA_RENAMED2, ids: [waAfterRename.id] })
  assert.equal(receipt.changed, 1, `同族指派行数不对：${JSON.stringify(receipt)}`)
  const row = rowById(waAfterRename.id)
  assert.equal(row.family, WA_RENAMED2, `同族指派把行族改坏了：${row.family}`)
  assert.deepEqual(row.context, ['契约断言'], `同族指派误摘了合法方向：${JSON.stringify(row.context)}`)
  expectFamilyCounts(new Map([[WA_RENAMED2, 5], [RUN2, 2]]), '同族指派后')
})

check('周五-6 对象步方向按「步自己的族」重新校验：跑校验2 硬挂旧方向被拒', () => {
  const before = call('engram_object', { action: 'show', object: objectCreated.id })
  expectThrows('对象 append 跑校验2 + 回归断言', () => call('engram_object', {
    action: 'append',
    object: objectCreated.id,
    chainIndex: 1,
    chain: [{ family: RUN2, direction: '回归断言', note: '硬挂旧方向' }],
  }), /不属于/u)
  expectThrows('对象 create 跑校验2 + 契约断言', () => call('engram_object', {
    action: 'create',
    object: '跨族方向对象（周五）',
    chain: [{ family: RUN2, direction: '契约断言' }],
  }), /不属于/u)
  assert.equal(objectCount(), 1, '被拒的跨族对象还是落了库')
  const after = call('engram_object', { action: 'show', object: objectCreated.id })
  assert.deepEqual(after.chains, before.chains, '被拒的 append 改动了对象链')
  assert.equal(after.chains[0].steps.length, 3, `对象链步数被改了：${after.chains[0].steps.length}`)
  for (const step of after.chains[0].steps) {
    assert.equal(step.family, WA_RENAMED2, `对象步的族被 assign 带跑了：${step.family}`)
    assert.equal(validateDirectionForFamily(step.direction, step.family).ok, true,
      `对象步方向「${step.direction}」在族「${step.family}」下不合法`)
  }
})

/* -------------------------------------------------------------------------- */
/* 全程拒收：裸命令 / 泛词族名 / 非字符串族名 / 跨族方向                         */
/* -------------------------------------------------------------------------- */

const countsBeforeBad = familyCounts()
const rowsBeforeBad = visibleRows().length
const objectsBeforeBad = objectCount()
const directionsBeforeBad = directionEntries()
const registryBeforeBad = JSON.stringify(familyRegistry())

check('全程-1 裸命令当经验记：skipped，提示指路 engram_object，不落行', () => {
  const receipt = expectSkipped(call('engram_record', {
    intent: '顺手看下工作目录',
    action: '跑 cd C:\\ws',
    outcome: 'success',
  }), '裸命令记录')
  assert.match(String(receipt.reason), /通用单步/u, `拒绝原因不对：${receipt.reason}`)
  assert.ok(String(receipt.suggestion || '').includes('engram_object'), `被拒提示没指路 engram_object：${receipt.suggestion}`)
})

check('全程-2 裸工具名当经验记：skipped，提示指路 engram_object，不落行', () => {
  const receipt = expectSkipped(call('engram_record', {
    intent: '记一下本次会话用了什么',
    action: 'workflow',
    outcome: 'success',
  }), '裸工具名记录')
  assert.match(String(receipt.reason), /裸工具名|命令/u, `拒绝原因不对：${receipt.reason}`)
  assert.ok(String(receipt.suggestion || '').includes('engram_object'), `被拒提示没指路 engram_object：${receipt.suggestion}`)
})

check('全程-3 泛词族名：create/rename/engram_record(force) 全拒，不落新族', () => {
  expectThrows('create 校验', () => call('engram_family', { action: 'create', family: '校验' }), /太泛/u)
  expectThrows('create 代码', () => call('engram_family', { action: 'create', family: '代码' }), /对象词/u)
  expectThrows('rename 到 执行', () => call('engram_family', { action: 'rename', family: WA_RENAMED2, newName: '执行' }), /太泛/u)
  const forced = expectSkipped(call('engram_record', {
    intent: '强行记一条泛词族的经验',
    action: '按泛词族记录一条',
    outcome: 'success',
    family: '执行',
    force: true,
    typeName: '开发',
  }), '泛词族 engram_record + force')
  assert.match(String(forced.reason), /族名/u, `泛词族拒绝原因没提族名：${forced.reason}`)
  const names = [...familyCounts().keys()]
  assert.equal(names.includes('校验'), false, `落了一个泛词族 校验：${JSON.stringify(names)}`)
  assert.equal(names.includes('执行'), false, `落了一个泛词族 执行：${JSON.stringify(names)}`)
  assert.equal(names.includes('代码'), false, `落了一个对象词族 代码：${JSON.stringify(names)}`)
})

check('全程-4 非字符串族名：engram_record / engram_family / engram_object 全拒', () => {
  for (const bad of [123, 0, true, ['写断言'], { name: '写断言' }]) {
    const receipt = expectSkipped(call('engram_record', {
      intent: `非字符串族名 ${JSON.stringify(bad)}`,
      action: '用非字符串族名记一条',
      outcome: 'success',
      family: bad,
      typeName: '开发',
    }), `engram_record family=${JSON.stringify(bad)}`)
    assert.match(String(receipt.reason), /族名必须是字符串/u, `非字符串族名拒绝原因不对：${receipt.reason}`)
  }
  expectThrows('engram_family create family=123', () => call('engram_family', { action: 'create', family: 123 }), /族名/u)
  expectThrows('engram_family rename newName=123', () => call('engram_family', { action: 'rename', family: WA_RENAMED2, newName: 123 }), /族名/u)
  expectThrows('engram_family assign family=123', () => call('engram_family', { action: 'assign', family: 123, ids: [waAfterRename.id] }), /族名/u)
  expectThrows('engram_object create 步 family=123', () => call('engram_object', {
    action: 'create',
    object: '非字符串族名对象（全程）',
    chain: [{ family: 123 }],
  }), /每一步的族名必须是字符串/u)
  expectThrows('engram_object append 步 family=[]', () => call('engram_object', {
    action: 'append',
    object: objectCreated.id,
    chainIndex: 1,
    chain: [{ family: [] }],
  }), /每一步的族名必须是字符串/u)
  assert.equal(objectCount(), objectsBeforeBad, '非字符串族名多落了对象')
})

check('全程-5 方向登记受控：缺 family / 归属族未登记 / 新旧族不符 全拒', () => {
  expectThrows('新方向缺 facet', () => call('engram_type', {
    action: 'label',
    id: waAnchor.id,
    labels: ['无主方向'],
  }), /必须指定面|facet/u)
  expectThrows('新方向 facet=direction 但缺 family', () => call('engram_type', {
    action: 'label',
    id: waAnchor.id,
    labels: ['无主方向'],
    facet: 'direction',
  }), /必须给 family/u)
  expectThrows('新方向归属族未登记', () => call('engram_type', {
    action: 'label',
    id: waAnchor.id,
    labels: ['无主方向2'],
    facet: 'direction',
    family: '从未登记族X',
  }), /未登记/u)
  expectThrows('已登记方向挂到改族后的行', () => call('engram_type', {
    action: 'label',
    id: waContract.id,
    labels: ['契约断言'],
  }), /不符/u)
  const names = directionEntries().map((item) => item.name)
  assert.equal(names.includes('无主方向'), false, `被拒的方向还是进了词表：${JSON.stringify(names)}`)
  assert.equal(names.includes('无主方向2'), false, `被拒的方向还是进了词表：${JSON.stringify(names)}`)
})

check('全程-6 拒收后不脏：族/行/对象/方向词表/族注册表与拒收前一致', () => {
  expectFamilyCounts(countsBeforeBad, '拒收后')
  assert.equal(visibleRows().length, rowsBeforeBad, `拒收多落/少落了经验行：${visibleRows().length} ≠ ${rowsBeforeBad}`)
  assert.equal(objectCount(), objectsBeforeBad, `拒收多落/少落了对象：${objectCount()} ≠ ${objectsBeforeBad}`)
  const directionsAfter = directionEntries()
  assert.deepEqual(
    directionsAfter.map((item) => [item.name, item.family]).sort(),
    directionsBeforeBad.map((item) => [item.name, item.family]).sort(),
    `拒收动了方向词表：${JSON.stringify(directionsAfter)}`,
  )
  assert.equal(JSON.stringify(familyRegistry()), registryBeforeBad, '拒收改动了 families.json')
  const badIntents = new Set([
    '顺手看下工作目录',
    '记一下本次会话用了什么',
    '强行记一条泛词族的经验',
    '非字符串族名 123',
    '非字符串族名 0',
    '非字符串族名 true',
    '非字符串族名 ["写断言"]',
    '非字符串族名 {"name":"写断言"}',
  ])
  for (const row of visibleRows()) {
    assert.equal(badIntents.has(String(row.intent)), false, `被拒的记录还是落了库：${JSON.stringify(row.intent)}`)
  }
})

/* -------------------------------------------------------------------------- */
/* 收尾不变量：一周操作后，记录/召回/对象/方向全部自洽                          */
/* -------------------------------------------------------------------------- */

check('收尾-1 族清单：只剩 断言编排2 5 条、跑校验2 2 条，旧族名全消失', () => {
  expectFamilyCounts(new Map([[WA_RENAMED2, 5], [RUN2, 2]]), '收尾')
  const names = [...familyCounts().keys()]
  for (const old of [WA, WA_RENAMED, RUN]) {
    assert.equal(names.includes(old), false, `旧族名「${old}」还留在族清单里：${JSON.stringify(names)}`)
  }
  assert.equal(visibleRows().length, 7, `总行数不对：${visibleRows().length}`)
})

check('收尾-2 每行都有族，且行上的每个方向都属于该行的族（不串族）', () => {
  for (const row of visibleRows()) {
    assert.ok(String(row.family || '').trim() !== '', `有行没有族：${JSON.stringify(row.id)}`)
    assert.ok([WA_RENAMED2, RUN2].includes(row.family), `行族不在预期集合里：${row.id} → ${row.family}`)
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      const dirFamily = directionFamilyOf(tag)
      if (dirFamily === null || dirFamily === '') continue
      assert.equal(norm(dirFamily), norm(row.family),
        `行「${row.id}」的方向「${tag}」归属「${dirFamily}」，与行族「${row.family}」不一致`)
    }
  }
})

check('收尾-3 方向词表：5 条全归 断言编排2，跑校验2 名下没有方向', () => {
  const stored = directionEntries()
  assert.deepEqual(
    stored.map((item) => [item.name, item.family]).sort(),
    [...WA_DIRECTIONS, ...RUN_DIRECTIONS].map((name) => [name, WA_RENAMED2]).sort(),
    `收尾方向词表不对：${JSON.stringify(stored)}`,
  )
  assert.equal(directionsOfFamily(WA_RENAMED2).length, 5, `断言编排2 的方向数不对：${JSON.stringify(directionsOfFamily(WA_RENAMED2))}`)
  assert.deepEqual(directionsOfFamily(RUN2), [], `跑校验2 名下不该有方向：${JSON.stringify(directionsOfFamily(RUN2))}`)
  for (const name of [...WA_DIRECTIONS, ...RUN_DIRECTIONS]) {
    assert.equal(validateDirectionForFamily(name, WA_RENAMED2).ok, true, `方向「${name}」在 断言编排2 下不可用`)
    assert.equal(validateDirectionForFamily(name, RUN2).ok, false, `方向「${name}」被误判属于 跑校验2`)
  }
})

check('收尾-4 族注册表：断言编排2 保留最初族 id，跑校验 的 id 留在别名里，无旧名条目', () => {
  const registry = familyRegistry()
  const entry = registry.find((item) => item.name === WA_RENAMED2)
  assert.ok(entry !== undefined, 'families.json 里没有 断言编排2')
  assert.equal(entry.id, writeFamilyId, '收尾时 断言编排2 的族 id 不是最初 写断言 的 id')
  assert.ok(entry.aliases.includes(runFamilyId), `收尾时 跑校验 的 id 没留在别名里：${JSON.stringify(entry)}`)
  for (const old of [WA, WA_RENAMED, RUN]) {
    assert.equal(registry.some((item) => item.name === old), false, `families.json 里还有旧名「${old}」`)
  }
  const ref = resolveFamilyRef(registry, runFamilyId)
  assert.ok(ref !== null && ref.name === WA_RENAMED2, `跑校验 的旧 id 没解析到 断言编排2：${JSON.stringify(ref)}`)
})

check('收尾-5 对象：1 个对象、3 步族名=断言编排2、方向与步族一致', () => {
  const objects = readObjects(dataDir)
  assert.equal(objects.length, 1, `对象条数不对：${objects.length}`)
  const view = call('engram_object', { action: 'show', object: objectCreated.id })
  assert.equal(view.chains.length, 1, `对象链数不对：${view.chains.length}`)
  assert.equal(view.chains[0].steps.length, 3, `对象步数不对：${view.chains[0].steps.length}`)
  assert.deepEqual(
    view.chains[0].steps.map((step) => [step.family, step.direction]),
    [[WA_RENAMED2, '契约断言'], [WA_RENAMED2, '回归断言'], [WA_RENAMED2, '探针先行']],
    `收尾对象步不对：${JSON.stringify(view.chains[0].steps)}`,
  )
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 1, `对象清单条数不对：${list.count}`)
  assert.deepEqual(list.objects[0].families, [WA_RENAMED2], `对象清单族不对：${JSON.stringify(list.objects[0].families)}`)
})

check('收尾-6 召回：断言编排2 取 5 条、跑校验2 取 2 条，旧族名全报「没有这个族」', () => {
  const writeReply = call('engram_recall', { family: WA_RENAMED2, limit: 8 })
  assert.equal(writeReply.mode, 'family', `断言编排2 召回 mode 不对：${writeReply.mode}`)
  assert.equal(writeReply.family, WA_RENAMED2, `断言编排2 召回 family 不对：${writeReply.family}`)
  assert.equal(writeReply.count, 5, `断言编排2 族内条数不对：${writeReply.count}`)
  assert.equal(writeReply.candidates.length, 5, `断言编排2 候选条数不对：${writeReply.candidates.length}`)
  const writeIds = new Set(writeReply.candidates.map((item) => item.id))
  for (const id of [waContract.id, waRegression.id]) {
    assert.equal(writeIds.has(id), false, `改族到 跑校验2 的行还留在 断言编排2 的召回里：${id}`)
  }
  const runReply = call('engram_recall', { family: RUN2, limit: 8 })
  assert.equal(runReply.mode, 'family', `跑校验2 召回 mode 不对：${runReply.mode}`)
  assert.equal(runReply.count, 2, `跑校验2 族内条数不对：${runReply.count}`)
  assert.deepEqual(runReply.candidates.map((item) => item.id).sort(), [waContract.id, waRegression.id].sort(),
    `跑校验2 取到的行不对：${JSON.stringify(runReply.candidates.map((item) => item.id))}`)
  for (const old of [WA, WA_RENAMED, RUN]) {
    expectThrows(`按旧族名 ${old} 召回`, () => call('engram_recall', { family: old }), /没有这个族/u)
  }
})

/* -------------------------------------------------------------------------- */
/* 补充：非字符串族名在所有「族入口」都必须明确拒（隔离夹具，不污染上面的一周数据） */
/* -------------------------------------------------------------------------- */

function withFixture(prefix, fn) {
  const fixture = makeFixture(prefix)
  try {
    return fn(fixture)
  } finally {
    fs.rmSync(fixture.base, { recursive: true, force: true })
  }
}

function seedFamilyRow(fixture, family = '甲族') {
  fixture.call('engram_family', { action: 'create', family })
  return fixture.call('engram_record', {
    intent: `${family} 的种子经验`,
    action: `按${family}记一条种子`,
    outcome: 'success',
    family,
    typeName: '开发',
  })
}

function familyNamesOf(fixture) {
  return (fixture.call('engram_family', { action: 'list' }).families || []).map((item) => item.family).sort()
}

check('补充-1 非字符串族名 engram_family create：必须明确拒，不能建族', () => withFixture('iter-038-r4-s4-ns-create-', (fixture) => {
  const before = familyNamesOf(fixture)
  expectThrows('create family=["写断言X"]', () => fixture.call('engram_family', { action: 'create', family: ['写断言X'] }))
  assert.deepEqual(familyNamesOf(fixture), before, `非字符串族名被建成了族：${JSON.stringify(familyNamesOf(fixture))}`)
}))

check('补充-2 非字符串来源族名 engram_family rename：必须拒，不能真改名', () => withFixture('iter-038-r4-s4-ns-rename-', (fixture) => {
  seedFamilyRow(fixture)
  const before = familyNamesOf(fixture)
  expectThrows('rename family=["甲族"]', () => fixture.call('engram_family', { action: 'rename', family: ['甲族'], newName: '乙族' }))
  assert.deepEqual(familyNamesOf(fixture), before, `非字符串来源族名被当成字符串执行了：${JSON.stringify(familyNamesOf(fixture))}`)
}))

check('补充-3 非字符串来源族名 engram_family merge：必须拒，不能真合并', () => withFixture('iter-038-r4-s4-ns-merge-', (fixture) => {
  seedFamilyRow(fixture)
  const before = familyNamesOf(fixture)
  expectThrows('merge names=[["甲族"]]', () => fixture.call('engram_family', { action: 'merge', names: [['甲族']], newName: '乙族' }))
  assert.deepEqual(familyNamesOf(fixture), before, `非字符串来源族名被当成字符串执行了：${JSON.stringify(familyNamesOf(fixture))}`)
}))

check('补充-4 非字符串来源族名 engram_family delete：必须拒，不能真删空族', () => withFixture('iter-038-r4-s4-ns-delete-', (fixture) => {
  fixture.call('engram_family', { action: 'create', family: '空族' })
  const before = familyNamesOf(fixture)
  expectThrows('delete family=["空族"]', () => fixture.call('engram_family', { action: 'delete', family: ['空族'] }))
  assert.deepEqual(familyNamesOf(fixture), before, `非字符串来源族名被当成字符串执行了：${JSON.stringify(familyNamesOf(fixture))}`)
}))

check('补充-5 非字符串目标族名 engram_family assign：必须拒，不能让行改族', () => withFixture('iter-038-r4-s4-ns-assign-', (fixture) => {
  const seed = seedFamilyRow(fixture)
  expectThrows('assign family=["乙族"]', () => fixture.call('engram_family', { action: 'assign', family: ['乙族'], ids: [seed.id] }))
  const row = readStore(fixture.dataDir).experiences.find((item) => item.id === seed.id)
  assert.equal(row.family, '甲族', `非字符串目标族名把行改族了：${row.family}`)
  assert.equal(familyNamesOf(fixture).includes('乙族'), false, `非字符串目标族名建出了 乙族：${JSON.stringify(familyNamesOf(fixture))}`)
}))

check('补充-6 非字符串归属族 engram_type label：必须拒，不能登记方向', () => withFixture('iter-038-r4-s4-ns-label-', (fixture) => {
  const seed = seedFamilyRow(fixture)
  expectThrows('label family=["甲族"]', () => fixture.call('engram_type', {
    action: 'label',
    id: seed.id,
    labels: ['非字符串族名方向'],
    facet: 'direction',
    family: ['甲族'],
  }))
  const directions = readTagOverrides(fixture.dataDir).filter((item) => item.facet === 'direction')
  assert.equal(directions.some((item) => item.name === '非字符串族名方向'), false,
    `非字符串归属族还是登记了方向：${JSON.stringify(directions)}`)
  const row = readStore(fixture.dataDir).experiences.find((item) => item.id === seed.id)
  assert.equal(Array.isArray(row.context) && row.context.includes('非字符串族名方向'), false,
    `非字符串归属族把方向挂到了行上：${JSON.stringify(row.context)}`)
}))

check('补充-7 非字符串族名 engram_recall({family})：必须明确拒，不能按字符串强转召回', () => withFixture('iter-038-r4-s4-ns-recall-', (fixture) => {
  seedFamilyRow(fixture)
  expectThrows('recall family=["甲族"]', () => fixture.call('engram_recall', { family: ['甲族'], limit: 8 }))
}))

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
  console.log('复现命令：node kernel/tests/iter-038-r4-s4.test.mjs')
  process.exit(1)
}
