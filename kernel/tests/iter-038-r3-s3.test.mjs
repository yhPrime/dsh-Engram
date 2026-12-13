/**
 * 0.38 记录链路与对象记录 · 第 3 轮「模拟真实使用」测试（S3）
 *
 * 命题：真实维护流程里，**族/方向必须随维护操作保持一致**。一个模型接手 0.38 的库，
 * 按工具接口走一遍「登记方向 → 改名族 → 指派行 → 改族重记 → 改对象引用族 → 拒坏输入」，
 * 每一步都用回执和落盘数据对账：
 *   1) 给 写断言 族登记 3 个方向（契约断言/回归断言/探针先行），按方向各记一条经验；
 *   2) engram_family rename 写断言→写断言2：旧方向跟着走（engram_record family=写断言2 + 旧方向不再跨族）；
 *   3) 跑测试 族记一条带自己方向的经验 → engram_family assign 到 写断言2：该行不留 跑测试 的方向；
 *   4) 同一 intent+action 先在 写断言（第 2 步后现名 写断言2）记、再改族到 跑测试 重记：
 *      合并成一行、行族=跑测试、旧方向不残留；
 *   5) 多步对象（方向+族）建好后 rename：对象步的族名解析仍正确、族 id 不变，追加新步也认新族名；
 *   6) 全空白族名 / 跨族方向 / 裸命令：skipped 或报错，且不落坏数据（族、行、对象、词表都不动）；
 *   补充) 族名的**等价写法**（normalizeFamilyName 明确折叠「写 断言」→「写断言」）在维护操作里
 *         也必须让方向跟着走、让登记过的方向可用——这是第 2 步「旧方向能跟着用」的同一口径。
 *
 * 两处对题面的口径说明（代码行为与 0.38 拍板⑤一致，不是测试取巧）：
 *   - 第 3 步原文「跑测试 族 + 回归断言」在改名后无法成立：回归断言 已随族改名归到 写断言2，
 *     按「方向=族内场景、跨族拒收」应被拒。这里先给 跑测试 登记它自己的方向（回归复跑）再造行，
 *     并把「跑测试 引用 回归断言 必须跨族拒收」也断言下来；assign 后该行不留 跑测试 的方向。
 *   - 第 4 步「先在 写断言 记」指原 写断言 族（第 2 步已改名 写断言2），否则会另建一个同名新族。
 *
 * 硬约束：只读 kernel/client 代码；夹具只用 mkdtemp 造的临时目录（.exp），绝不碰真实库
 * C:\Users\yh\WorkDeepSeek\.exp；本文件是唯一产物。
 * Run: node kernel/tests/iter-038-r3-s3.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { readStore } from '../store.js'
import { readObjects } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'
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
const norm = (value) => normalizeFamilyName(value)

function makeFixture(prefix) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const fixtureDataDir = path.join(base, '.exp')
  ensureDefaultTypes(fixtureDataDir) // plugin.js 首次启动做的同一件事
  const tools = buildTools((definition) => definition, { dataDir: fixtureDataDir })
  const call = (name, args) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool !== undefined, `工具不存在：${name}`)
    return tool.execute(args)
  }
  return { base, dataDir: fixtureDataDir, call }
}

let main = null
try {
  main = makeFixture('iter-038-r3-s3-')
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}
const { base, dataDir, call } = main

const visibleRows = () => (readStore(dataDir).experiences || [])
  .filter((row) => row !== null && typeof row === 'object' && !row.deleted_at && !row.superseded_by && !row.retired_at)
const rowById = (id) => (readStore(dataDir).experiences || []).find((row) => row.id === id)
const familyCountsOf = (callFn) => {
  const map = new Map()
  for (const item of callFn('engram_family', { action: 'list' }).families || []) map.set(item.family, item.count)
  return map
}
const familyCounts = () => familyCountsOf(call)
const directionEntries = () => readTagOverrides(dataDir).filter((item) => item.facet === 'direction')

function expectAdded(receipt, label) {
  assert.equal(receipt && receipt.skipped, undefined, `「${label}」被拒记了：${JSON.stringify(receipt)}`)
  assert.equal(receipt.action, 'added', `「${label}」没落库：${JSON.stringify(receipt)}`)
  assert.match(String(receipt.id || ''), /^ex_/u, `「${label}」经验 id 形态不对：${JSON.stringify(receipt)}`)
}

function expectSkipped(receipt, label) {
  assert.equal(receipt && receipt.skipped, true, `「${label}」没被拒记：${JSON.stringify(receipt)}`)
  assert.ok(String(receipt.reason || '').trim() !== '', `「${label}」被拒但没给 reason：${JSON.stringify(receipt)}`)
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

check('步骤0-b 全新临时库没有任何动作族', () => {
  const list = call('engram_family', { action: 'list' })
  assert.deepEqual(list.families, [], `新库不该有族：${JSON.stringify(list.families)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 1：写断言族登记 3 方向，按方向各记一条经验                              */
/* -------------------------------------------------------------------------- */

const DIRECTIONS = ['契约断言', '回归断言', '探针先行']
let anchor = null
let regReceipt = null

check('步骤1-a engram_family create 登记动作族「写断言」', () => {
  const created = call('engram_family', { action: 'create', family: '写断言' })
  assert.equal(created.family, '写断言', `族名回执不对：${JSON.stringify(created)}`)
  assert.equal(created.created, true, `新族应报 created:true：${JSON.stringify(created)}`)
  assert.equal(familyCounts().has('写断言'), true, `族清单里没有「写断言」：${JSON.stringify([...familyCounts()])}`)
})

check('步骤1-b 先记一条锚点经验（方向标签要挂在经验上才能登记）', () => {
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

check('步骤1-c engram_type label 一次登记 3 个方向（facet=direction + family=写断言）', () => {
  regReceipt = call('engram_type', {
    action: 'label',
    id: anchor.id,
    labels: DIRECTIONS,
    facet: 'direction',
    family: '写断言',
    tagDescription: '写断言族内场景',
  })
  assert.equal(regReceipt.action, 'label', `回执 action 不对：${JSON.stringify(regReceipt)}`)
  for (const name of DIRECTIONS) {
    assert.ok(regReceipt.labels.includes(name), `登记后方向「${name}」没挂上：${JSON.stringify(regReceipt.labels)}`)
  }
  assert.equal(regReceipt.tagWarning, undefined, `登记方向后报了标签告警：${regReceipt.tagWarning}`)
})

check('步骤1-d 方向的受控词表落盘：3 个、facet=direction、归属族=写断言', () => {
  const stored = directionEntries()
  assert.deepEqual(stored.map((item) => item.name).sort(), [...DIRECTIONS].sort(),
    `tag-registry.json 里的方向不对：${JSON.stringify(stored)}`)
  for (const item of stored) {
    assert.equal(item.family, '写断言', `方向「${item.name}」落盘的归属族不对：${JSON.stringify(item)}`)
    assert.equal(validateDirectionForFamily(item.name, '写断言').ok, true, `方向「${item.name}」解析不到 写断言 族`)
    assert.equal(validateDirectionForFamily(item.name, '跑测试').ok, false, `方向「${item.name}」被误判属于 跑测试 族`)
  }
  assert.equal(directionsOfFamily('写断言').length, 3, `directionsOfFamily('写断言') 条数不对：${JSON.stringify(directionsOfFamily('写断言'))}`)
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
})

check('步骤1-h 写断言族内共 4 条（锚点 1 + 按方向 3）', () => {
  assert.equal(familyCounts().get('写断言'), 4, `写断言族的条数不对：${JSON.stringify([...familyCounts()])}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 2：rename 写断言→写断言2，旧方向必须跟着走                              */
/* -------------------------------------------------------------------------- */

check('步骤2-a engram_family rename：族名与行一起改，旧名消失', () => {
  const receipt = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言2' })
  assert.equal(receipt.action, 'rename', `回执 action 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.target, '写断言2', `回执 target 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 4, `改名的行数不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.merged, false, `目标族不存在时不该报 merged：${JSON.stringify(receipt)}`)
  const counts = familyCounts()
  assert.equal(counts.get('写断言2'), 4, `写断言2 的条数不对：${JSON.stringify([...counts])}`)
  assert.equal(counts.has('写断言'), false, `旧族名还在清单里：${JSON.stringify([...counts])}`)
})

check('步骤2-b 方向的归属族跟着改名迁移（3 个方向都归 写断言2）', () => {
  const stored = directionEntries()
  assert.deepEqual(stored.map((item) => item.name).sort(), [...DIRECTIONS].sort(),
    `改名后词表里的方向不对：${JSON.stringify(stored)}`)
  for (const item of stored) {
    assert.equal(item.family, '写断言2', `方向「${item.name}」改名后仍归属「${item.family}」`)
    assert.equal(validateDirectionForFamily(item.name, '写断言2').ok, true, `方向「${item.name}」在改名后解析不到 写断言2 族`)
    assert.equal(validateDirectionForFamily(item.name, '写断言').ok, false, `方向「${item.name}」还能挂到已改名的 写断言 上`)
  }
  assert.deepEqual([...directionsOfFamily('写断言2')].sort(), [...DIRECTIONS].sort(),
    `directionsOfFamily('写断言2') 不对：${JSON.stringify(directionsOfFamily('写断言2'))}`)
  assert.deepEqual(directionsOfFamily('写断言'), [], `旧族名下还能查到方向：${JSON.stringify(directionsOfFamily('写断言'))}`)
})

check('步骤2-c 旧方向在改名后继续可用：engram_record family=写断言2 + 契约断言 落库', () => {
  const receipt = call('engram_record', {
    intent: '族改名后用旧方向继续记经验',
    action: '改名后用旧方向补一条断言',
    outcome: 'success',
    family: '写断言2',
    context: ['契约断言'],
    typeName: '开发',
  })
  expectAdded(receipt, '改名后旧方向经验')
  assert.deepEqual(receipt.tags, ['契约断言'], `回执方向标签不对：${JSON.stringify(receipt.tags)}`)
  assert.equal(receipt.tagWarning, undefined, `旧方向被判跨族：${receipt.tagWarning}`)
  assert.equal(familyCounts().get('写断言2'), 5, `改名后族内条数不对：${JSON.stringify([...familyCounts()])}`)
})

check('步骤2-d 按族取经验只认新名：写断言2 取得到、写断言 明确报「没有这个族」', () => {
  const reply = call('engram_recall', { family: '写断言2', limit: 8 })
  assert.equal(reply.mode, 'family', `mode 不对：${reply.mode}`)
  assert.equal(reply.family, '写断言2', `family 回执不对：${reply.family}`)
  assert.equal(reply.count, 5, `写断言2 族内条数不对：${reply.count}`)
  assert.throws(() => call('engram_recall', { family: '写断言' }), /没有这个族/u,
    '旧族名还能按族取经验（应明确报没有这个族，而不是静默返回旧数据）')
})

/* -------------------------------------------------------------------------- */
/* 步骤 3：跑测试族的方向，assign 到 写断言2 后必须摘掉                          */
/* -------------------------------------------------------------------------- */

let runRow = null

check('步骤3-a 回归断言已随改名归 写断言2：跑测试 族引用它必须跨族拒收', () => {
  const receipt = expectSkipped(call('engram_record', {
    intent: '跨族引用回归断言的测试流水',
    action: '在跑测试族里引用写断言的方向',
    outcome: 'success',
    family: '跑测试',
    context: ['回归断言'],
    typeName: '开发',
  }), '跑测试 引用 回归断言')
  assert.match(String(receipt.reason), /回归断言/u, `拒绝原因没点出方向：${receipt.reason}`)
  assert.match(String(receipt.reason), /不符/u, `拒绝原因不是「与族不符」：${receipt.reason}`)
})

check('步骤3-b 跑测试 族登记自己的方向「回归复跑」，并按它记一条经验', () => {
  call('engram_family', { action: 'create', family: '跑测试' })
  const runAnchor = call('engram_record', {
    intent: '按四轮流程跑测试并记录结论',
    action: '把四轮测试结论记进迭代日志',
    outcome: 'success',
    family: '跑测试',
    typeName: '开发',
  })
  expectAdded(runAnchor, '跑测试锚点')
  const labelled = call('engram_type', {
    action: 'label',
    id: runAnchor.id,
    labels: ['回归复跑'],
    facet: 'direction',
    family: '跑测试',
  })
  assert.ok(labelled.labels.includes('回归复跑'), `跑测试方向没登记：${JSON.stringify(labelled.labels)}`)
  assert.equal(validateDirectionForFamily('回归复跑', '跑测试').ok, true, '「回归复跑」解析不到 跑测试 族')
  runRow = call('engram_record', {
    intent: '跑测试里遇到回归场景',
    action: '在跑测试族里做回归复跑并留档',
    outcome: 'success',
    family: '跑测试',
    context: ['回归复跑'],
    typeName: '开发',
  })
  expectAdded(runRow, '跑测试回归经验')
  assert.deepEqual(runRow.tags, ['回归复跑'], `回执方向标签不对：${JSON.stringify(runRow.tags)}`)
})

check('步骤3-c engram_family assign 到 写断言2：行族改了、跑测试 的方向被摘掉', () => {
  const receipt = call('engram_family', { action: 'assign', family: '写断言2', ids: [runRow.id] })
  assert.equal(receipt.action, 'assign', `回执 action 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.target, '写断言2', `回执 target 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 1, `指派行数不对：${JSON.stringify(receipt)}`)
  const row = rowById(runRow.id)
  assert.ok(row !== undefined, '被指派的经验行不见了')
  assert.equal(row.family, '写断言2', `行族没改成 写断言2：${row.family}`)
  assert.deepEqual(row.context, [], `指派后还留着 跑测试 的方向：${JSON.stringify(row.context)}`)
  const counts = familyCounts()
  assert.equal(counts.get('写断言2'), 6, `写断言2 条数不对：${JSON.stringify([...counts])}`)
  assert.equal(counts.get('跑测试'), 1, `跑测试 条数不对（应只剩锚点）：${JSON.stringify([...counts])}`)
})

check('步骤3-d 被指派行不再出现在 跑测试 族，也不带任何 跑测试 方向', () => {
  const runReply = call('engram_recall', { family: '跑测试', limit: 8 })
  assert.equal(runReply.count, 1, `跑测试 族里还多着行：${runReply.count}`)
  assert.equal(runReply.candidates.some((item) => item.id === runRow.id), false, '被指派行还能按 跑测试 取到')
  const row = rowById(runRow.id)
  for (const tag of Array.isArray(row.context) ? row.context : []) {
    const dirFamily = directionFamilyOf(tag)
    if (dirFamily !== null && dirFamily !== '') {
      assert.equal(norm(dirFamily), norm(row.family), `指派后行上残留了跨族方向「${tag}」：${dirFamily} ≠ ${row.family}`)
    }
  }
})

/* -------------------------------------------------------------------------- */
/* 步骤 4：同一 intent+action 改族重记 → 合并一行、旧方向不残留                  */
/* -------------------------------------------------------------------------- */

const RERECORD_INTENT = '同一做法改族重记'
const RERECORD_ACTION = '同一条经验先记在写断言族'
let firstRecord = null

check('步骤4-a 先在 写断言2（原 写断言）记一条带 回归断言 的经验', () => {
  firstRecord = call('engram_record', {
    intent: RERECORD_INTENT,
    action: RERECORD_ACTION,
    outcome: 'success',
    family: '写断言2',
    context: ['回归断言'],
    typeName: '开发',
  })
  expectAdded(firstRecord, '改族前经验')
  assert.deepEqual(firstRecord.tags, ['回归断言'], `改族前方向不对：${JSON.stringify(firstRecord.tags)}`)
})

check('步骤4-b 同一 intent+action 改记到 跑测试：就地合并（updated、hits+1）', () => {
  const receipt = call('engram_record', {
    intent: RERECORD_INTENT,
    action: RERECORD_ACTION,
    outcome: 'success',
    family: '跑测试',
    typeName: '开发',
  })
  assert.equal(receipt && receipt.skipped, undefined, `改族重记被拒了：${JSON.stringify(receipt)}`)
  assert.equal(receipt.action, 'updated', `改族重记没合并成一行：${JSON.stringify(receipt)}`)
  assert.equal(receipt.id, firstRecord.id, `改族重记开了新行：${receipt.id} ≠ ${firstRecord.id}`)
  assert.equal(receipt.hits, 2, `合并后 hits 不对：${JSON.stringify(receipt)}`)
  // 摘掉旧方向不能静默：回执要说清哪条方向被摘了（否则模型以为方向还在）。
  assert.ok(String(receipt.tagWarning || '').includes('回归断言'),
    `改族重记摘掉了旧方向却没在回执里说明：${JSON.stringify(receipt)}`)
})

check('步骤4-c 落盘行族=跑测试、旧方向（回归断言）不残留、没有多出一行', () => {
  const rows = visibleRows().filter((item) => item.action === RERECORD_ACTION)
  assert.equal(rows.length, 1, `同一做法留下了多行：${JSON.stringify(rows.map((item) => item.id))}`)
  const row = rows[0]
  assert.equal(row.id, firstRecord.id, `合并后行 id 变了：${row.id}`)
  assert.equal(row.family, '跑测试', `合并后行族不是 跑测试：${row.family}`)
  assert.equal(row.hits, 2, `合并后落盘 hits 不对：${row.hits}`)
  assert.deepEqual(row.context, [], `改族重记后还留着 写断言 的方向：${JSON.stringify(row.context)}`)
  const counts = familyCounts()
  assert.equal(counts.get('写断言2'), 6, `写断言2 条数不对：${JSON.stringify([...counts])}`)
  assert.equal(counts.get('跑测试'), 2, `跑测试 条数不对：${JSON.stringify([...counts])}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 5：多步对象（方向+族）建好后 rename，对象步仍解析到新族名                */
/* -------------------------------------------------------------------------- */

const OBJECT_NAME = '给记录链路补方向断言与回归覆盖'
let objectCreated = null
let objectFamilyId = ''
let objectStepIds = []

check('步骤5-a engram_object create：两步都带方向，族=写断言2', () => {
  objectCreated = call('engram_object', {
    action: 'create',
    object: OBJECT_NAME,
    note: '一次真实的多步任务',
    chain: [
      { family: '写断言2', direction: '回归断言', note: '先补回归用例' },
      { family: '写断言2', direction: '探针先行', note: '再做一次失败探针' },
    ],
  })
  assert.match(String(objectCreated.id || ''), /^ob_/u, `对象 id 形态不对：${JSON.stringify(objectCreated)}`)
  assert.equal(objectCreated.object, OBJECT_NAME, `对象名回执不对：${objectCreated.object}`)
  assert.equal(objectCreated.chains, 1, `链数不对：${objectCreated.chains}`)
  assert.equal(objectCreated.steps, 2, `步数不对：${objectCreated.steps}`)
  const stored = readObjects(dataDir).find((item) => item.id === objectCreated.id)
  assert.ok(stored !== undefined, '对象没有落盘')
  objectStepIds = stored.chains[0].steps.map((step) => step.familyId)
  const entry = readFamilyRegistry(dataDir).find((item) => item.name === '写断言2')
  assert.ok(entry !== undefined, 'families.json 里没有 写断言2')
  objectFamilyId = entry.id
  assert.deepEqual(objectStepIds, [objectFamilyId, objectFamilyId],
    `对象步的族 id 不对：${JSON.stringify(objectStepIds)} ≠ ${objectFamilyId}`)
})

check('步骤5-b rename 写断言2→写断言3：对象引用不重建、族 id 不变', () => {
  const receipt = call('engram_family', { action: 'rename', family: '写断言2', newName: '写断言3' })
  assert.equal(receipt.target, '写断言3', `回执 target 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 6, `改名的行数不对：${JSON.stringify(receipt)}`)
  const entry = readFamilyRegistry(dataDir).find((item) => item.name === '写断言3')
  assert.ok(entry !== undefined, 'families.json 里没有改名后的 写断言3')
  assert.equal(entry.id, objectFamilyId, '改名换了族稳定 id（对象引用会悬空）')
  const stored = readObjects(dataDir).find((item) => item.id === objectCreated.id)
  assert.deepEqual(stored.chains[0].steps.map((step) => step.familyId), objectStepIds,
    '改名动了对象步里存的族 id')
  assert.deepEqual([...directionsOfFamily('写断言3')].sort(), [...DIRECTIONS].sort(),
    `第二次改名后方向没跟着走：${JSON.stringify(directionsOfFamily('写断言3'))}`)
})

check('步骤5-c engram_object show：每步的族名解析成 写断言3，方向保持', () => {
  const view = call('engram_object', { action: 'show', object: objectCreated.id })
  assert.equal(view.object, OBJECT_NAME, `读回的对象名不对：${view.object}`)
  assert.deepEqual(
    view.chains[0].steps.map((step) => [step.family, step.direction]),
    [['写断言3', '回归断言'], ['写断言3', '探针先行']],
    `改名后读回的步（族, 方向）不对：${JSON.stringify(view.chains[0].steps)}`,
  )
  const list = call('engram_object', { action: 'list' })
  assert.equal(list.count, 1, `对象条数不对：${JSON.stringify(list.objects)}`)
  assert.deepEqual(list.objects[0].families, ['写断言3'], `对象清单里的族不对：${JSON.stringify(list.objects[0].families)}`)
})

check('步骤5-d 改名后追加一步：用新族名 + 旧方向可以挂进原链', () => {
  const receipt = call('engram_object', {
    action: 'append',
    object: objectCreated.id,
    chainIndex: 1,
    chain: [{ family: '写断言3', direction: '契约断言', note: '跟进补一条契约断言' }],
  })
  assert.equal(receipt.action, 'append', `回执 action 不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.at && receipt.at.chainIndex, 1, `追加链号不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.at && receipt.at.stepIndex, 3, `追加班号不对：${JSON.stringify(receipt)}`)
  const view = call('engram_object', { action: 'show', object: objectCreated.id })
  const steps = view.chains[0].steps
  assert.equal(steps.length, 3, `链上步数不对：${JSON.stringify(steps)}`)
  assert.deepEqual([steps[2].family, steps[2].direction], ['写断言3', '契约断言'],
    `追加步的（族, 方向）不对：${JSON.stringify(steps[2])}`)
})

check('步骤5-e 第二次改名后旧方向继续可用：engram_record family=写断言3 + 回归断言 落库', () => {
  const receipt = call('engram_record', {
    intent: '族第二次改名后继续用旧方向',
    action: '第二次改名后用回归断言记一条',
    outcome: 'success',
    family: '写断言3',
    context: ['回归断言'],
    typeName: '开发',
  })
  expectAdded(receipt, '第二次改名后经验')
  assert.deepEqual(receipt.tags, ['回归断言'], `回执方向标签不对：${JSON.stringify(receipt.tags)}`)
  assert.equal(receipt.tagWarning, undefined, `旧方向被判跨族：${receipt.tagWarning}`)
  assert.equal(familyCounts().get('写断言3'), 7, `写断言3 条数不对：${JSON.stringify([...familyCounts()])}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 6：全空白族名 / 跨族方向 / 裸命令 → 拒收且不落坏数据                     */
/* -------------------------------------------------------------------------- */

const countsBeforeBad = familyCounts()
const rowsBeforeBad = visibleRows().length
const objectsBeforeBad = readObjects(dataDir).length
const directionsBeforeBad = directionEntries().length

check('步骤6-a 全空白族名 engram_record：skipped，不落行', () => {
  const receipt = expectSkipped(call('engram_record', {
    intent: '空白族名的经验',
    action: '写一条空白族名的经验',
    outcome: 'success',
    family: '   ',
    typeName: '开发',
  }), '空白族名记录')
  assert.match(String(receipt.reason), /族名/u, `拒绝原因没提族名：${receipt.reason}`)
  assert.ok(String(receipt.suggestion || '').trim() !== '', `被拒但没给下一步提示：${JSON.stringify(receipt)}`)
})

check('步骤6-b 全空白族名 engram_family create / rename / assign：分别报错，不落空族', () => {
  assert.throws(() => call('engram_family', { action: 'create', family: '   ' }), /族名不能为空/u, '空白族名被 create 接受了')
  assert.throws(() => call('engram_family', { action: 'rename', family: '   ', newName: '写断言9' }), /来源族名|族名/u, '空白旧族名被 rename 接受了')
  assert.throws(() => call('engram_family', { action: 'assign', family: '   ', ids: [objectCreated.id] }), /族名不能为空/u, '空白目标族名被 assign 接受了')
  const counts = familyCounts()
  assert.equal(counts.has(''), false, `落了一个空白族：${JSON.stringify([...counts])}`)
  assert.equal(counts.has('写断言9'), false, `失败的 rename 落了 写断言9：${JSON.stringify([...counts])}`)
})

check('步骤6-c 跨族方向 engram_record：skipped（回归断言 属于 写断言3，不属于 跑测试）', () => {
  const receipt = expectSkipped(call('engram_record', {
    intent: '跨族方向的经验',
    action: '在跑测试族里引用写断言3的方向',
    outcome: 'success',
    family: '跑测试',
    context: ['回归断言'],
    typeName: '开发',
  }), '跨族方向记录')
  assert.match(String(receipt.reason), /回归断言/u, `拒绝原因没点出方向：${receipt.reason}`)
  assert.match(String(receipt.reason), /写断言3/u, `拒绝原因没点出方向的归属族：${receipt.reason}`)
  assert.match(String(receipt.reason), /不符/u, `拒绝原因不是「与族不符」：${receipt.reason}`)
})

check('步骤6-d 跨族方向 engram_object：报错且不落对象', () => {
  assert.throws(() => call('engram_object', {
    action: 'create',
    object: '跨族方向对象',
    chain: [{ family: '跑测试', direction: '契约断言' }],
  }), /不属于/u, '跨族方向的对象没被拒')
  assert.equal(readObjects(dataDir).length, objectsBeforeBad, '被拒的跨族对象还是落了库')
})

check('步骤6-e 裸命令当经验记：skipped，提示指路 engram_object', () => {
  const receipt = expectSkipped(call('engram_record', {
    intent: '顺手看下工作目录',
    action: '跑 cd C:\\ws',
    outcome: 'success',
  }), '裸命令记录')
  assert.ok(String(receipt.suggestion || '').includes('engram_object'),
    `被拒提示没指路 engram_object：${receipt.suggestion}`)
})

check('步骤6-f 坏输入之后库不脏：族/行/对象/词表与拒收前一致', () => {
  const countsAfter = familyCounts()
  assert.deepEqual([...countsAfter.entries()].sort(), [...countsBeforeBad.entries()].sort(),
    `坏输入改了族清单：${JSON.stringify([...countsAfter])} ≠ ${JSON.stringify([...countsBeforeBad])}`)
  assert.equal(visibleRows().length, rowsBeforeBad, `坏输入多落/少落了经验行：${visibleRows().length} ≠ ${rowsBeforeBad}`)
  assert.equal(readObjects(dataDir).length, objectsBeforeBad, `坏输入多落/少落了对象：${readObjects(dataDir).length} ≠ ${objectsBeforeBad}`)
  assert.equal(directionEntries().length, directionsBeforeBad, `坏输入往词表塞了方向：${JSON.stringify(directionEntries().map((item) => item.name))}`)
  const badIntents = new Set(['空白族名的经验', '跨族方向的经验', '顺手看下工作目录'])
  for (const row of visibleRows()) {
    assert.equal(badIntents.has(String(row.intent)), false, `被拒的记录还是落了库：${JSON.stringify(row.intent)}`)
  }
})

check('步骤6-g 收尾不变量：族/方向/对象/方向不串族全部自洽', () => {
  const counts = familyCounts()
  assert.deepEqual([...counts.entries()].sort(), [['写断言3', 7], ['跑测试', 2]].sort(),
    `收尾族清单不对：${JSON.stringify([...counts])}`)
  assert.deepEqual(
    directionEntries().map((item) => [item.name, item.family]).sort(),
    [['契约断言', '写断言3'], ['回归断言', '写断言3'], ['探针先行', '写断言3'], ['回归复跑', '跑测试']].sort(),
    `收尾词表不对：${JSON.stringify(directionEntries())}`,
  )
  for (const row of visibleRows()) {
    assert.ok(String(row.family || '').trim() !== '', `有行没有族：${JSON.stringify(row.id)}`)
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      const dirFamily = directionFamilyOf(tag)
      if (dirFamily !== null && dirFamily !== '') {
        assert.equal(norm(dirFamily), norm(row.family),
          `行「${row.id}」的方向「${tag}」归属「${dirFamily}」，与行族「${row.family}」不一致`)
      }
    }
  }
  assert.equal(readObjects(dataDir).length, 1, '对象数量变了')
  assert.equal(call('engram_object', { action: 'list' }).count, 1, '对象清单数量变了')
  assert.equal(call('engram_family', { action: 'list' }).families.some((item) => item.family === '写断言2'), false,
    '写断言2 改两次名后还留在族清单里')
})

/* -------------------------------------------------------------------------- */
/* 补充：族名的等价写法（normalizeFamilyName 明确折叠空格）也必须让方向跟着走    */
/* -------------------------------------------------------------------------- */

function runEquivalentNameChecks() {
  let fxRename = null
  let fxLabel = null
  try {
    /* 补充 1：用等价写法（写 断言）发起 rename，方向也要迁移到新族名 */
    fxRename = makeFixture('iter-038-r3-s3-eq-rename-')
    fxRename.call('engram_family', { action: 'create', family: '写断言' })
    const anchor1 = fxRename.call('engram_record', {
      intent: '等价族名改名的锚点',
      action: '按宿主契约写断言并跑绿',
      outcome: 'success',
      family: '写断言',
      typeName: '开发',
    })
    expectAdded(anchor1, '等价族名锚点')
    fxRename.call('engram_type', {
      action: 'label',
      id: anchor1.id,
      labels: ['契约断言'],
      facet: 'direction',
      family: '写断言',
    })
    const seedRow = fxRename.call('engram_record', {
      intent: '等价族名改名前先用一次方向',
      action: '改名前用契约断言记一条',
      outcome: 'success',
      family: '写断言',
      context: ['契约断言'],
      typeName: '开发',
    })
    expectAdded(seedRow, '等价族名方向行')

    check('补充1 等价族名（写 断言）rename：要么明确拒收，要么迁移后旧方向仍可用', () => {
      let renamed = null
      let renameError = null
      try {
        renamed = fxRename.call('engram_family', { action: 'rename', family: '写 断言', newName: '写断言2' })
      } catch (error) {
        renameError = error
      }
      if (renameError !== null) {
        // 明确拒收是允许的出口：此时旧族与方向必须原样保留，不能留下半迁移。
        const problems = []
        const counts = familyCountsOf(fxRename.call)
        if (counts.get('写断言') !== 2 || counts.has('写断言2')) problems.push(`拒收后族清单被改动：${JSON.stringify([...counts])}`)
        if (!directionsOfFamily('写断言').includes('契约断言')) problems.push('拒收后方向归属也变了')
        assert.ok(problems.length === 0, problems.join('；'))
        return
      }
      assert.equal(renamed.target, '写断言2', `等价写法改名回执 target 不对：${JSON.stringify(renamed)}`)
      assert.equal(renamed.changed, 2, `等价写法改名的行数不对：${JSON.stringify(renamed)}`)
      const problems = []
      if (!directionsOfFamily('写断言2').includes('契约断言')) {
        problems.push(`方向仍归属「${directionFamilyOf('契约断言')}」（写断言2 下查不到）`)
      }
      const after = fxRename.call('engram_record', {
        intent: '等价族名改名后用旧方向',
        action: '改名后用契约断言再记一条',
        outcome: 'success',
        family: '写断言2',
        context: ['契约断言'],
        typeName: '开发',
      })
      if (after.skipped === true) problems.push(`改名后旧方向被判跨族拒记：${after.reason}`)
      assert.ok(problems.length === 0, problems.join('；'))
    })

    /* 补充 2：用等价写法登记方向，登记成功就必须能在规范族名下使用 */
    fxLabel = makeFixture('iter-038-r3-s3-eq-label-')
    fxLabel.call('engram_family', { action: 'create', family: '写断言' })
    const anchor2 = fxLabel.call('engram_record', {
      intent: '等价族名登记方向的锚点',
      action: '按宿主契约写断言并跑绿',
      outcome: 'success',
      family: '写断言',
      typeName: '开发',
    })
    expectAdded(anchor2, '等价族名登记锚点')

    check('补充2 等价族名（写 断言）登记方向：要么明确拒收，要么规范族名下必须可用', () => {
      let labelled = null
      let labelError = null
      try {
        labelled = fxLabel.call('engram_type', {
          action: 'label',
          id: anchor2.id,
          labels: ['契约断言'],
          facet: 'direction',
          family: '写 断言',
        })
      } catch (error) {
        labelError = error
      }
      if (labelError !== null) {
        // 明确拒收是允许的出口：词表不能留下一个归属族看着像「写 断言」的条目。
        const stored = readTagOverrides(fxLabel.dataDir).find((item) => item.name === '契约断言')
        assert.equal(stored, undefined, `拒收后方向还是进了词表：${JSON.stringify(stored)}`)
        return
      }
      const problems = []
      if (!(Array.isArray(labelled.labels) && labelled.labels.includes('契约断言'))) {
        problems.push(`登记回执没挂上方向：${JSON.stringify(labelled.labels)}`)
      }
      const stored = readTagOverrides(fxLabel.dataDir).find((item) => item.name === '契约断言')
      if (!directionsOfFamily('写断言').includes('契约断言')) {
        problems.push(`登记成功但 directionsOfFamily('写断言') 查不到（落盘归属「${stored ? stored.family : '(缺失)'}」）`)
      }
      if (validateDirectionForFamily('契约断言', '写断言').ok !== true) {
        problems.push(`规范族名下校验不通过：${validateDirectionForFamily('契约断言', '写断言').reason}`)
      }
      let objectError = null
      try {
        fxLabel.call('engram_object', {
          action: 'create',
          object: '等价族名登记方向的任务',
          chain: [{ family: '写断言', direction: '契约断言' }],
        })
      } catch (error) {
        objectError = error
      }
      if (objectError !== null) problems.push(`对象步用刚登记的方向被拒：${objectError.message}`)
      assert.ok(problems.length === 0, problems.join('；'))
    })
  } finally {
    for (const fx of [fxRename, fxLabel]) {
      if (fx !== null) fs.rmSync(fx.base, { recursive: true, force: true })
    }
  }
}

/* -------------------------------------------------------------------------- */

fs.rmSync(base, { recursive: true, force: true })
runEquivalentNameChecks()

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
  console.log('复现命令：node kernel/tests/iter-038-r3-s3.test.mjs')
  process.exit(1)
}


