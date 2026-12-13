/**
 * 0.38 第 6 轮 B6 黑盒：**端到端闭环**（记录 → 召回 → 对象 → 改名 → 合并）
 * 与改名/合并后的写入口、反例矩阵、幂等、回执契约（换新角度，不重复前 5 轮）。
 *
 * 前 5 轮黑盒分别在验：B1 记录链路/视图首版、B2 第 1 轮修复回归、B3 第 2 轮修复与冷启动、
 * B4 真实库形态（6 族/29 方向/召回/改名迁移）、B5 控制台数据源与错误契约。
 * 本轮只盯「一条真实工作链按时间走完后，改名/合并有没有把写入口与视图一起带走」：
 *   1) 一条链走完：engram_family → engram_record → engram_recall（族内 rank/recent 两分支）→
 *      engram_object（步带 direction）→ engram_family rename → engram_family merge；每步用
 *      buildTools 的对外工具 + registrySnapshot / tagRegistryView / objectView / readStore /
 *      readObjects 视图取证。
 *   2) 每条经验 family/context 完整；族内召回候选（排序分支 + 最近分支）都带
 *      family + context + tags + lastSeenAt；对象每一步都带 direction。
 *   3) 回执契约：本用例触达的所有工具回执 <2KB（含错误/拒收回执），错误文案不含
 *      undefined / 裸 TypeError。
 *   4) 改名/合并后：旧方向能在新族用、旧族名不能再落成旧族（拒记或并入新族，不得复活
 *      幽灵旧族）、对象步解析到新族、无跨族方向。
 *   5) 反例矩阵：未登记方向 / 跨族方向 / 泛词族名 / 裸命令 / 裸单文件 / 非字符串族名 /
 *      不可见族名 / 坏词表改族——全部被拒且提示可操作。
 *   6) 幂等：同 rename 两次、同 merge 两次、重复 create 族，结果不重复、不漂移。
 *
 * 约束：只读代码；只写临时目录（mkdtemp），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 * 只用对外工具接口与对外视图函数，断言只看契约、不依赖内部实现。
 *
 * 运行：node kernel/tests/iter-038-r6-b6.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes, readStore, tagRegistryView } from '../core.js'
import { registrySnapshot } from '../tag-registry.js'
import { readObjects, objectView } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'

const RUN = 'node kernel/tests/iter-038-r6-b6.test.mjs'
/** 回执体量口径与 B5/计划书一致：整包字符数 <2048（即 <2KB）。 */
const RECEIPT_LIMIT = 2048
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u
/** 裸技术错误：黑盒层面不可读，必须换成业务文案。 */
const BARE_ERROR_RE = /TypeError|Cannot read propert|is not a function|\[object Object\]/u

let passed = 0
let failed = 0
const failures = []
/** 本用例触达的每一条工具回执（结果 JSON 或错误文案），收尾统一验契约。 */
const RECEIPTS = []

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

function textOf(value) {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** 一个临时库 + 一套工具：所有调用都记账（回执体量 / 错误文案契约）。 */
function makeLib(label, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  ensureDefaultTypes(dir)
  const tools = buildTools((definition) => definition, { dataDir: dir, usageLog: false, autoBind: false })
  const lib = {
    label,
    dir,
    tools,
    call(name, args = {}) {
      const result = lib.invoke(name, args)
      if (result.ok !== true) throw result.error
      return result.value
    },
    invoke(name, args = {}) {
      const tool = tools.find((item) => item.name === name)
      if (tool === undefined) throw new Error(`工具不存在：${name}`)
      try {
        const value = tool.execute(args)
        const text = textOf(value)
        RECEIPTS.push({ label: `${label}:${name}`, kind: 'result', size: text.length, text, skipped: value !== null && typeof value === 'object' && value.skipped === true })
        return { ok: true, value }
      } catch (error) {
        const message = String((error && error.message) || error)
        RECEIPTS.push({ label: `${label}:${name}`, kind: 'error', size: message.length, text: message, skipped: false })
        return { ok: false, error, message }
      }
    },
  }
  return lib
}

const DIRS = []
function makeLibTracked(label, prefix) {
  const lib = makeLib(label, prefix)
  DIRS.push(lib.dir)
  return lib
}
process.on('exit', () => {
  for (const dir of DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 已清理 */ }
  }
})

/* ================================================================== */
/* 视图辅助（只用对外视图函数）                                        */
/* ================================================================== */

/** direction 名 → 归属族（registrySnapshot 的对外视图）。 */
function directionFamilies() {
  const map = new Map()
  for (const entry of registrySnapshot().groups.direction || []) {
    map.set(entry.name, entry.family || '')
  }
  return map
}

function assertDirectionBelongs(map, tag, family, label) {
  assert.ok(map.has(tag), `${label}：标签「${tag}」没有登记成方向（词表里查不到）`)
  assert.equal(map.get(tag), family, `${label}：方向「${tag}」应属于族「${family}」，实际「${map.get(tag)}」`)
}

/** 一条经验行：family/context 完整，context 里的方向都必须属于本行族。 */
function assertRowComplete(row, map, label) {
  assert.equal(typeof row.family, 'string', `${label}：行 family 不是字符串：${JSON.stringify(row.family)}`)
  assert.ok(row.family.trim() !== '', `${label}：行 family 为空`)
  assert.ok(Array.isArray(row.context), `${label}：行 context 不是数组：${JSON.stringify(row.context)}`)
  assert.ok(row.context.length > 0, `${label}：行 context 为空（经验应带方向标签）`)
  assert.match(String(row.lastSeenAt || ''), ISO_RE, `${label}：行 lastSeenAt 不是 ISO 时间：${JSON.stringify(row.lastSeenAt)}`)
  for (const tag of row.context) {
    assertDirectionBelongs(map, tag, row.family, label)
  }
}

/** 族内召回候选：family + context + tags + lastSeenAt，且能回读原始行。 */
function assertCandidateComplete(candidate, expectedFamily, map, rowsById, label) {
  assert.ok(candidate !== null && typeof candidate === 'object', `${label}：候选不是对象`)
  assert.equal(typeof candidate.id, 'string', `${label}：候选缺 id`)
  assert.ok(candidate.id !== '', `${label}：候选 id 为空`)
  assert.equal(candidate.family, expectedFamily, `${label}：候选 ${candidate.id} 的 family 丢了/错了：${JSON.stringify(candidate.family)}`)
  assert.ok(Array.isArray(candidate.context) && candidate.context.length > 0, `${label}：候选 ${candidate.id} 缺 context：${JSON.stringify(candidate.context)}`)
  assert.ok(Array.isArray(candidate.tags), `${label}：候选 ${candidate.id} 缺 tags：${JSON.stringify(candidate.tags)}`)
  assert.deepEqual(candidate.tags, candidate.context, `${label}：候选 ${candidate.id} 的 tags 与 context 不一致`)
  assert.match(String(candidate.lastSeenAt || ''), ISO_RE, `${label}：候选 ${candidate.id} 缺 lastSeenAt：${JSON.stringify(candidate.lastSeenAt)}`)
  for (const tag of candidate.context) {
    assertDirectionBelongs(map, tag, expectedFamily, `${label}（候选 ${candidate.id}）`)
  }
  const row = rowsById.get(candidate.id)
  assert.ok(row, `${label}：候选 ${candidate.id} 回读不到经验行`)
  assert.equal(candidate.family, row.family, `${label}：候选 ${candidate.id} 的 family 与行不一致`)
  assert.deepEqual(candidate.context, row.context, `${label}：候选 ${candidate.id} 的 context 与行不一致`)
  assert.equal(candidate.lastSeenAt, row.lastSeenAt, `${label}：候选 ${candidate.id} 的 lastSeenAt 与行不一致`)
}

function familyNamesOf(listReceipt) {
  return (Array.isArray(listReceipt.families) ? listReceipt.families : []).map((item) => item.family)
}

function objectFamiliesOf(listReceipt) {
  const names = new Set()
  for (const item of Array.isArray(listReceipt.objects) ? listReceipt.objects : []) {
    for (const name of Array.isArray(item.families) ? item.families : []) names.add(name)
  }
  return [...names]
}

/** 旧族名尝试：可接受 = 被拒（skipped/throw）或已并入新族；不可接受 = 仍落成旧族。 */
function assertRetiredFamilyNameNotRevived(lib, attempt, oldName, newName, rowsBefore, label) {
  const rowsAfter = readStore(lib.dir).experiences
  const ghostRows = rowsAfter.filter((row) => row.family === oldName)
  const addedRows = rowsAfter.filter((row) => !rowsBefore.has(row.id))
  const families = familyNamesOf(lib.call('engram_family', { action: 'list' }))
  assert.deepEqual(
    ghostRows.map((row) => row.id),
    [],
    `${label}：改名/合并后旧族名「${oldName}」仍能落成旧族行（幽灵族复活）：${JSON.stringify(ghostRows.map((row) => ({ id: row.id, family: row.family, context: row.context })))}。预期：拒记，或并入新族「${newName}」`,
  )
  assert.equal(families.includes(oldName), false, `${label}：engram_family list 里仍出现旧族「${oldName}」（幽灵旧族）：${JSON.stringify(families)}`)
  if (attempt.ok === true && addedRows.length > 0) {
    for (const row of addedRows) {
      assert.equal(row.family, newName, `${label}：旧族名「${oldName}」的记录没有并入新族「${newName}」，实际落在「${row.family}」`)
    }
  }
  if (attempt.ok === false) {
    assert.match(attempt.message, new RegExp(`${newName}|改名|合并|engram_family|没有这个族|不存在|未登记`, 'u'), `${label}：拒绝文案没指向新族/入口/未登记事实：${attempt.message}`)
  }
}

/* ================================================================== */
/* 0. 夹具：3 族 / 5 方向 / 14 条经验（写断言 11 条 >8，能走 rank）     */
/* ================================================================== */

const MAIN = makeLibTracked('main', 'engram-038-r6-b6-main-')
const DIR = MAIN.dir

const FAMILY_SPEC = [
  { family: '写断言', directions: ['契约断言', '回归断言'], extra: 10 },
  { family: '定位问题', directions: ['最小复现', '日志回放'], extra: 1 },
  { family: '跑校验', directions: ['独立签发'], extra: 0 },
]
const ALL_DIRECTIONS = FAMILY_SPEC.flatMap((spec) => spec.directions)
const seedIds = new Map()
const seedRowIds = []
let mainObjectId = ''

check('0.1 建 3 个动作族：engram_family create 全部登记成功，list 能读出', () => {
  for (const spec of FAMILY_SPEC) {
    const out = MAIN.call('engram_family', { action: 'create', family: spec.family })
    assert.equal(out.family, spec.family, `族「${spec.family}」没登记成功：${textOf(out)}`)
    assert.equal(out.created, true, `首次 create 应 created:true：${textOf(out)}`)
  }
  const names = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  for (const spec of FAMILY_SPEC) assert.ok(names.includes(spec.family), `list 缺族「${spec.family}」：${JSON.stringify(names)}`)
})

check('0.2 三条种子经验 + engram_type label 登记 5 个方向（带族归属）', () => {
  for (const spec of FAMILY_SPEC) {
    const seed = MAIN.call('engram_record', {
      intent: `给${spec.family}铺一条种子经验`,
      action: `按${spec.family}做法先做一轮并留证据`,
      outcome: 'success',
      family: spec.family,
    })
    assert.equal(typeof seed.id, 'string', `族「${spec.family}」的种子经验没落库：${textOf(seed)}`)
    seedIds.set(spec.family, seed.id)
    seedRowIds.push({ id: seed.id, family: spec.family })
    const labeled = MAIN.call('engram_type', { action: 'label', id: seed.id, labels: spec.directions, facet: 'direction', family: spec.family })
    for (const direction of spec.directions) {
      assert.ok((labeled.labels || []).includes(direction), `方向「${direction}」没登记到行上：${textOf(labeled)}`)
    }
  }
})

check('0.3 再补 11 条样本：写断言 10 条（>8 触发排序分支）、定位问题 1 条', () => {
  for (let index = 0; index < 10; index += 1) {
    const direction = index % 2 === 0 ? '契约断言' : '回归断言'
    const out = MAIN.call('engram_record', {
      intent: `第${index + 1}轮按${direction}核对动画页差异`,
      action: `按${direction}核对第${index + 1}个动画页并修正差异`,
      outcome: 'success',
      family: '写断言',
      context: [direction],
      taskId: `b6-w-${index}`,
    })
    assert.equal(typeof out.id, 'string', `第 ${index + 1} 条写断言样本没落库：${textOf(out)}`)
  }
  const located = MAIN.call('engram_record', {
    intent: '再定位一处日志差异',
    action: '按日志回放定位第二处动画页差异',
    outcome: 'success',
    family: '定位问题',
    context: ['日志回放'],
    taskId: 'b6-l-1',
  })
  assert.equal(typeof located.id, 'string', `定位问题补样没落库：${textOf(located)}`)
  const rows = readStore(DIR).experiences
  assert.equal(rows.length, 14, `夹具应有 14 条经验（3 种子 + 11 补样），实际 ${rows.length}`)
})

check('0.4 每条经验 family/context 完整，方向归属与行族一致', () => {
  const rows = readStore(DIR).experiences
  const map = directionFamilies()
  assert.equal(map.size, ALL_DIRECTIONS.length, `词表里方向数应为 ${ALL_DIRECTIONS.length}：${JSON.stringify([...map.keys()])}`)
  for (const row of rows) assertRowComplete(row, map, `行 ${row.id}`)
  const byFamily = new Map()
  for (const row of rows) byFamily.set(row.family, (byFamily.get(row.family) || 0) + 1)
  assert.equal(byFamily.get('写断言'), 11, `写断言应有 11 条：${JSON.stringify([...byFamily])}`)
  assert.equal(byFamily.get('定位问题'), 2, `定位问题应有 2 条：${JSON.stringify([...byFamily])}`)
  assert.equal(byFamily.get('跑校验'), 1, `跑校验应有 1 条：${JSON.stringify([...byFamily])}`)
})

/* ================================================================== */
/* 1. 按族召回：recent 与 rank 两分支，候选字段契约                    */
/* ================================================================== */

check('1.1 engram_recall({family})：>8 未给 intent → 最近倒序分支，候选带 family+context+tags+lastSeenAt', () => {
  const out = MAIN.call('engram_recall', { family: '写断言', limit: 8 })
  assert.equal(out.mode, 'family', `应走按族模式：${textOf(out).slice(0, 120)}`)
  assert.equal(out.family, '写断言')
  assert.equal(out.count, 11, `写断言应有 11 条：${out.count}`)
  assert.match(String(out.note || ''), /最近使用倒序/u, `>8 未给 intent 时应说明按最近倒序：${out.note}`)
  assert.equal(out.candidates.length, 8, `limit:8 应给 8 条候选：${out.candidates.length}`)
  assert.ok(textOf(out).length < RECEIPT_LIMIT, `按族召回回执 ${textOf(out).length} 字符，要求 <${RECEIPT_LIMIT}`)
  const map = directionFamilies()
  const rowsById = new Map(readStore(DIR).experiences.map((row) => [row.id, row]))
  for (const candidate of out.candidates) assertCandidateComplete(candidate, '写断言', map, rowsById, 'recent 分支')
})

check('1.2 engram_recall({family,intent})：>8 给 intent → 排序分支，候选同一套字段契约', () => {
  const out = MAIN.call('engram_recall', { family: '写断言', intent: '按契约断言核对动画页差异', limit: 8 })
  assert.equal(out.mode, 'family')
  assert.equal(out.count, 11)
  assert.match(String(out.note || ''), /按相似度排/u, `>8 给 intent 时应说明按相似度排：${out.note}`)
  assert.equal(out.candidates.length, 8, `排序分支 limit:8 应给 8 条候选：${out.candidates.length}`)
  assert.ok(textOf(out).length < RECEIPT_LIMIT, `排序分支回执 ${textOf(out).length} 字符，要求 <${RECEIPT_LIMIT}`)
  const map = directionFamilies()
  const rowsById = new Map(readStore(DIR).experiences.map((row) => [row.id, row]))
  for (const candidate of out.candidates) assertCandidateComplete(candidate, '写断言', map, rowsById, 'rank 分支')
})

/* ================================================================== */
/* 2. 对象：每一步带 direction，视图可读                               */
/* ================================================================== */

check('2.1 engram_object create：落库 step 带族 id + direction，objectView 解析出族名', () => {
  const made = MAIN.call('engram_object', {
    action: 'create',
    object: '打磨 0.38 第6轮闭环这件任务',
    chain: [
      { family: '定位问题', direction: '最小复现', note: '先收窄到最小可复现' },
      { family: '跑校验', direction: '独立签发', note: '再独立签发校验' },
    ],
  })
  assert.match(String(made.id), /^ob_/u, `对象没建出来：${textOf(made)}`)
  mainObjectId = made.id
  const raw = readObjects(DIR).find((row) => row.id === mainObjectId)
  assert.ok(raw, 'readObjects 找不到刚建的对象')
  const steps = raw.chains[0].steps
  assert.equal(steps.length, 2)
  for (let index = 0; index < 2; index += 1) {
    assert.match(String(steps[index].familyId), /^fm_[A-Za-z0-9_-]{4,32}$/u, `第 ${index + 1} 步应落族 id：${JSON.stringify(steps[index])}`)
  }
  assert.equal(steps[0].direction, '最小复现', `第 1 步方向没落库：${JSON.stringify(steps[0])}`)
  assert.equal(steps[1].direction, '独立签发', `第 2 步方向没落库：${JSON.stringify(steps[1])}`)

  const view = objectView(raw, readFamilyRegistry(DIR))
  assert.equal(view.chains[0].steps[0].family, '定位问题')
  assert.equal(view.chains[0].steps[0].direction, '最小复现')
  assert.equal(view.chains[0].steps[1].family, '跑校验')
  assert.equal(view.chains[0].steps[1].direction, '独立签发')
})

check('2.2 engram_object show/list：每一步都带 direction，list 的族集合正确', () => {
  const shown = MAIN.call('engram_object', { action: 'show', object: mainObjectId })
  const steps = shown.chains[0].steps
  assert.equal(steps.length, 2)
  for (const step of steps) {
    assert.ok(typeof step.direction === 'string' && step.direction !== '', `对象步缺 direction：${JSON.stringify(step)}`)
  }
  const list = MAIN.call('engram_object', { action: 'list' })
  assert.equal(list.count, 1, `对象数应为 1：${list.count}`)
  assert.deepEqual(objectFamiliesOf(list).sort(), ['定位问题', '跑校验'].sort(), `list 的族集合不符：${JSON.stringify(objectFamiliesOf(list))}`)
})

/* ================================================================== */
/* 3. 改名：定位问题 → 定位缺陷                                        */
/* ================================================================== */

check('3.1 engram_family rename：行改挂新族、旧族从 list 消失、旧族召回明确报错', () => {
  const renamed = MAIN.call('engram_family', { action: 'rename', family: '定位问题', newName: '定位缺陷' })
  assert.equal(renamed.action, 'rename')
  assert.equal(renamed.target, '定位缺陷', `改名目标不符：${textOf(renamed)}`)
  assert.equal(renamed.changed, 2, `定位问题应有 2 行被改挂：${textOf(renamed)}`)
  const families = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.ok(families.includes('定位缺陷'), `list 缺新族「定位缺陷」：${JSON.stringify(families)}`)
  assert.equal(families.includes('定位问题'), false, `list 仍出现旧族「定位问题」：${JSON.stringify(families)}`)
  const rows = readStore(DIR).experiences
  assert.equal(rows.some((row) => row.family === '定位问题'), false, 'readStore 里仍有旧族行（幽灵旧族）')
  assert.equal(rows.filter((row) => row.family === '定位缺陷').length, 2, '定位缺陷应有 2 行')
  for (const seed of seedRowIds.filter((item) => item.family === '定位问题')) {
    const row = rows.find((item) => item.id === seed.id)
    assert.ok(row, `改族后找不到行 ${seed.id}`)
    assert.equal(row.family, '定位缺陷', `行 ${seed.id} 没改挂新族`)
  }
  const recallNew = MAIN.call('engram_recall', { family: '定位缺陷' })
  assert.equal(recallNew.count, 2, `新族应有 2 条：${recallNew.count}`)
  const oldRecall = MAIN.invoke('engram_recall', { family: '定位问题' })
  assert.equal(oldRecall.ok, false, `旧族召回不该成功：${textOf(oldRecall.value)}`)
  assert.match(oldRecall.message, /没有这个族/u, `旧族召回错误应明确「没有这个族」：${oldRecall.message}`)
  assert.match(oldRecall.message, /定位缺陷/u, `旧族召回错误应给出新族线索：${oldRecall.message}`)
  assert.ok(oldRecall.message.length < RECEIPT_LIMIT, `旧族召回错误 ${oldRecall.message.length} 字符，要求 <${RECEIPT_LIMIT}`)
})

check('3.2 改名后方向归属迁移：最小复现/日志回放 属于 定位缺陷，无残留旧族', () => {
  const map = directionFamilies()
  assertDirectionBelongs(map, '最小复现', '定位缺陷', '改名后 registrySnapshot')
  assertDirectionBelongs(map, '日志回放', '定位缺陷', '改名后 registrySnapshot')
  assert.equal([...map.values()].includes('定位问题'), false, `方向归属里仍有旧族：${JSON.stringify([...map])}`)
  const view = tagRegistryView(readStore(DIR), { dataDir: DIR })
  const viewMap = new Map((view.groups.direction || []).map((item) => [item.name, item.family]))
  assert.equal(viewMap.get('最小复现'), '定位缺陷', `tagRegistryView 的方向归属没迁移：${JSON.stringify([...viewMap])}`)
  assert.equal(viewMap.get('日志回放'), '定位缺陷', `tagRegistryView 的方向归属没迁移：${JSON.stringify([...viewMap])}`)
})

check('3.3 旧方向在新族可用：engram_record 与 engram_object 都能用 定位缺陷 + 最小复现', () => {
  const recorded = MAIN.call('engram_record', {
    intent: '改名后继续按最小复现核对',
    action: '按最小复现核对第三处动画页差异',
    outcome: 'success',
    family: '定位缺陷',
    context: ['最小复现'],
    taskId: 'b6-after-rename',
  })
  assert.equal(typeof recorded.id, 'string', `改名后按新族记录失败：${textOf(recorded)}`)
  const row = readStore(DIR).experiences.find((item) => item.id === recorded.id)
  assert.equal(row.family, '定位缺陷')
  assert.deepEqual(row.context, ['最小复现'])
  const made = MAIN.call('engram_object', { action: 'create', object: '改名后新方向对象', chain: [{ family: '定位缺陷', direction: '最小复现' }] })
  const shown = MAIN.call('engram_object', { action: 'show', object: made.id })
  assert.equal(shown.chains[0].steps[0].family, '定位缺陷')
  assert.equal(shown.chains[0].steps[0].direction, '最小复现')
})

check('3.4 对象步解析到新族：改名前的对象 show/objectView 都是 定位缺陷', () => {
  const shown = MAIN.call('engram_object', { action: 'show', object: mainObjectId })
  assert.equal(shown.chains[0].steps[0].family, '定位缺陷', `show 没解析到新族：${JSON.stringify(shown.chains[0].steps[0])}`)
  assert.equal(shown.chains[0].steps[0].direction, '最小复现')
  assert.equal(shown.chains[0].steps[1].family, '跑校验', '未改名的族不该受影响')
  assert.equal(textOf(shown).includes('定位问题'), false, `show 仍输出旧族名：${textOf(shown)}`)
  const raw = readObjects(DIR).find((row) => row.id === mainObjectId)
  const view = objectView(raw, readFamilyRegistry(DIR))
  assert.equal(view.chains[0].steps[0].family, '定位缺陷', 'objectView 没解析到新族')
})

check('3.5 旧族+旧方向不能再记：engram_record skipped、engram_object 报错，且都不落库', () => {
  const rowsBefore = readStore(DIR).experiences.length
  const rec = MAIN.invoke('engram_record', {
    intent: '旧族旧方向重记',
    action: '按最小复现核对第四处动画页差异',
    outcome: 'success',
    family: '定位问题',
    context: ['最小复现'],
  })
  assert.equal(rec.ok, true, `这条应走拒记回执而不是抛错：${rec.ok ? textOf(rec.value) : rec.message}`)
  assert.equal(rec.value.skipped, true, `旧族+旧方向不该被接受：${textOf(rec.value)}`)
  const recText = textOf(rec.value)
  assert.match(recText, /最小复现/u, `拒记文案应点名方向：${recText}`)
  assert.match(recText, /定位缺陷/u, `拒记文案应给出方向的真实归属族：${recText}`)
  assert.ok(String(rec.value.suggestion || '').length > 0, '拒记回执应给出可操作 suggestion')
  assert.equal(readStore(DIR).experiences.length, rowsBefore, '被拒的旧族记录不该落库')

  const objectAttempt = MAIN.invoke('engram_object', { action: 'create', object: '旧族旧方向对象', chain: [{ family: '定位问题', direction: '最小复现' }] })
  assert.equal(objectAttempt.ok, false, `旧族+旧方向对象不该建成：${textOf(objectAttempt.value)}`)
  assert.match(objectAttempt.message, /最小复现/u, `对象错误应点名方向：${objectAttempt.message}`)
  assert.match(objectAttempt.message, /定位缺陷/u, `对象错误应给出真实归属族：${objectAttempt.message}`)
})

check('3.6 改名后无幽灵旧族：list/行/对象族集合都不含 定位问题', () => {
  const families = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.equal(families.includes('定位问题'), false, `engram_family list 有幽灵旧族：${JSON.stringify(families)}`)
  assert.equal(readStore(DIR).experiences.some((row) => row.family === '定位问题'), false, '经验行有幽灵旧族')
  const objectFamilies = objectFamiliesOf(MAIN.call('engram_object', { action: 'list' }))
  assert.equal(objectFamilies.includes('定位问题'), false, `engram_object list 有幽灵旧族：${JSON.stringify(objectFamilies)}`)
})

/* ================================================================== */
/* 4. 合并：跑校验 → 写断言                                            */
/* ================================================================== */

check('4.1 engram_family merge：行并入目标族、来源族从 list 消失、新族计数正确', () => {
  const merged = MAIN.call('engram_family', { action: 'merge', names: ['跑校验'], newName: '写断言' })
  assert.equal(merged.action, 'merge')
  assert.equal(merged.target, '写断言', `合并目标不符：${textOf(merged)}`)
  assert.equal(merged.changed, 1, `跑校验应有 1 行被合并：${textOf(merged)}`)
  const families = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.equal(families.includes('跑校验'), false, `list 仍出现来源族「跑校验」：${JSON.stringify(families)}`)
  const list = MAIN.call('engram_family', { action: 'list' })
  const writeAssertions = (list.families || []).find((item) => item.family === '写断言')
  assert.ok(writeAssertions, `list 缺「写断言」：${JSON.stringify(list.families)}`)
  assert.equal(writeAssertions.count, 12, `合并后写断言应有 12 条：${JSON.stringify(writeAssertions)}`)
  const rows = readStore(DIR).experiences
  assert.equal(rows.some((row) => row.family === '跑校验'), false, 'readStore 里仍有来源族行')
  const moved = rows.find((row) => row.id === seedIds.get('跑校验'))
  assert.ok(moved, '找不到跑校验种子行')
  assert.equal(moved.family, '写断言', '跑校验种子行没并入写断言')
  assert.deepEqual(moved.context, ['独立签发'], `合并后方向丢了：${JSON.stringify(moved.context)}`)
})

check('4.2 合并后方向归属迁移：独立签发 属于 写断言，无残留 跑校验', () => {
  const map = directionFamilies()
  assertDirectionBelongs(map, '独立签发', '写断言', '合并后 registrySnapshot')
  assert.equal([...map.values()].includes('跑校验'), false, `方向归属里仍有来源族：${JSON.stringify([...map])}`)
  const view = tagRegistryView(readStore(DIR), { dataDir: DIR })
  const viewMap = new Map((view.groups.direction || []).map((item) => [item.name, item.family]))
  assert.equal(viewMap.get('独立签发'), '写断言', `tagRegistryView 的方向归属没迁移：${JSON.stringify([...viewMap])}`)
})

check('4.3 合并后对象步解析到目标族：main 对象第 2 步是 写断言 + 独立签发', () => {
  const shown = MAIN.call('engram_object', { action: 'show', object: mainObjectId })
  const second = shown.chains[0].steps[1]
  assert.equal(second.family, '写断言', `对象步没解析到目标族：${JSON.stringify(second)}`)
  assert.equal(second.direction, '独立签发', `对象步方向丢了：${JSON.stringify(second)}`)
  assert.equal(textOf(shown).includes('跑校验'), false, `show 仍输出来源族名：${textOf(shown)}`)
  const raw = readObjects(DIR).find((row) => row.id === mainObjectId)
  const view = objectView(raw, readFamilyRegistry(DIR))
  assert.equal(view.chains[0].steps[1].family, '写断言', 'objectView 没解析到目标族')
})

check('4.4 旧方向在目标族可用：写断言 + 独立签发 的记录与对象都成功', () => {
  const recorded = MAIN.call('engram_record', {
    intent: '合并后按独立签发核对发布包',
    action: '按独立签发核对第二版发布包',
    outcome: 'success',
    family: '写断言',
    context: ['独立签发'],
    taskId: 'b6-after-merge',
  })
  assert.equal(typeof recorded.id, 'string', `合并后按目标族记录失败：${textOf(recorded)}`)
  const row = readStore(DIR).experiences.find((item) => item.id === recorded.id)
  assert.equal(row.family, '写断言')
  assert.deepEqual(row.context, ['独立签发'])
  const made = MAIN.call('engram_object', { action: 'create', object: '合并后新方向对象', chain: [{ family: '写断言', direction: '独立签发' }] })
  const shown = MAIN.call('engram_object', { action: 'show', object: made.id })
  assert.equal(shown.chains[0].steps[0].family, '写断言')
  assert.equal(shown.chains[0].steps[0].direction, '独立签发')
})

check('4.5 无跨族方向：改/合并后每一行的方向归属都等于行族', () => {
  const map = directionFamilies()
  const problems = []
  for (const row of readStore(DIR).experiences) {
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      if (!map.has(tag)) {
        problems.push(`行 ${row.id} 的标签「${tag}」不是已登记方向`)
        continue
      }
      if (map.get(tag) !== row.family) problems.push(`行 ${row.id} 族=${row.family}，方向「${tag}」归属=${map.get(tag)}`)
    }
  }
  assert.deepEqual(problems, [], `改名/合并后出现跨族方向：${problems.slice(0, 6).join('；')}`)
})

check('4.6 合并后无幽灵旧族：engram_family list / engram_object list 都不含 跑校验、定位问题', () => {
  const families = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.equal(families.includes('跑校验'), false, `engram_family list 有来源族：${JSON.stringify(families)}`)
  assert.equal(families.includes('定位问题'), false, `engram_family list 有旧族：${JSON.stringify(families)}`)
  const objectFamilies = objectFamiliesOf(MAIN.call('engram_object', { action: 'list' }))
  assert.equal(objectFamilies.includes('跑校验'), false, `engram_object list 有来源族：${JSON.stringify(objectFamilies)}`)
  assert.equal(objectFamilies.includes('定位问题'), false, `engram_object list 有旧族：${JSON.stringify(objectFamilies)}`)
  assert.ok(objectFamilies.includes('写断言'), `engram_object list 缺目标族：${JSON.stringify(objectFamilies)}`)
})

check('4.7 合并后族内召回仍是同一套字段契约（排序分支，limit 3）', () => {
  const out = MAIN.call('engram_recall', { family: '写断言', intent: '按独立签发核对发布包', limit: 3 })
  assert.equal(out.mode, 'family')
  assert.equal(out.count, 13, `合并并新增后写断言应有 13 条：${out.count}`)
  assert.match(String(out.note || ''), /按相似度排/u, `>8 给 intent 应走排序：${out.note}`)
  assert.ok(out.candidates.length > 0, '排序分支应有候选')
  const map = directionFamilies()
  const rowsById = new Map(readStore(DIR).experiences.map((row) => [row.id, row]))
  for (const candidate of out.candidates) assertCandidateComplete(candidate, '写断言', map, rowsById, '合并后 rank 分支')
  assert.equal(out.candidates.some((candidate) => (candidate.context || []).includes('独立签发')), true, `合并进来的方向应能召回：${JSON.stringify(out.candidates.map((item) => item.context))}`)
})

/* ================================================================== */
/* 5. 反例矩阵（MAIN，全部应被拒且提示可操作；拒收不落库）              */
/* ================================================================== */

const NONSTRING_FAMILIES = [42, ['写断言'], { name: '写断言' }]

check('5.1 未登记方向：engram_object 拒绝并指路 engram_type label，不建对象', () => {
  const countBefore = MAIN.call('engram_object', { action: 'list' }).count
  for (const direction of ['现场断言', '临时方向']) {
    const attempt = MAIN.invoke('engram_object', { action: 'create', object: `未登记方向对象-${direction}`, chain: [{ family: '写断言', direction }] })
    assert.equal(attempt.ok, false, `未登记方向「${direction}」不该通过：${textOf(attempt.value)}`)
    assert.match(attempt.message, /已登记的方向标签/u, `错误应说明方向须已登记：${attempt.message}`)
    assert.match(attempt.message, /engram_type label/u, `错误应指路登记入口：${attempt.message}`)
    assert.doesNotMatch(attempt.message, BARE_ERROR_RE, `不该是裸错误：${attempt.message}`)
  }
  assert.equal(MAIN.call('engram_object', { action: 'list' }).count, countBefore, '被拒对象不该落库')
})

check('5.2 跨族方向：engram_object 抛错、engram_record 拒记、engram_type label 拒收，文案点出两族', () => {
  const objectAttempt = MAIN.invoke('engram_object', { action: 'create', object: '跨族方向对象', chain: [{ family: '写断言', direction: '最小复现' }] })
  assert.equal(objectAttempt.ok, false, `跨族方向不该通过：${textOf(objectAttempt.value)}`)
  assert.match(objectAttempt.message, /最小复现/u, `对象错误应点名方向：${objectAttempt.message}`)
  assert.match(objectAttempt.message, /定位缺陷/u, `对象错误应点名真实归属族：${objectAttempt.message}`)
  assert.match(objectAttempt.message, /写断言/u, `对象错误应点名目标族：${objectAttempt.message}`)

  const recordAttempt = MAIN.invoke('engram_record', {
    intent: '跨族方向重记',
    action: '按最小复现核对第五处动画页差异',
    outcome: 'success',
    family: '写断言',
    context: ['最小复现'],
  })
  assert.equal(recordAttempt.ok, true, `跨族方向记录应走拒记回执：${recordAttempt.ok ? textOf(recordAttempt.value) : recordAttempt.message}`)
  assert.equal(recordAttempt.value.skipped, true, `跨族方向不该被接受：${textOf(recordAttempt.value)}`)
  const recordText = textOf(recordAttempt.value)
  assert.match(recordText, /最小复现/u, `拒记文案应点名方向：${recordText}`)
  assert.match(recordText, /定位缺陷/u, `拒记文案应点名归属族：${recordText}`)
  assert.match(recordText, /写断言/u, `拒记文案应点名目标族：${recordText}`)
  assert.ok(String(recordAttempt.value.suggestion || '').length > 0, '拒记回执应有 suggestion')

  const labelRow = readStore(DIR).experiences.find((row) => row.family === '写断言')
  const labelAttempt = MAIN.invoke('engram_type', { action: 'label', id: labelRow.id, labels: ['最小复现'] })
  assert.equal(labelAttempt.ok, false, `跨族方向标签不该被写到行上：${textOf(labelAttempt.value)}`)
  assert.match(labelAttempt.message, /最小复现/u, `标签错误应点名方向：${labelAttempt.message}`)
  assert.match(labelAttempt.message, /定位缺陷/u, `标签错误应点名归属族：${labelAttempt.message}`)
  assert.match(labelAttempt.message, /写断言/u, `标签错误应点名行的族：${labelAttempt.message}`)
})

check('5.3 泛词族名：engram_family create 与 engram_record 都拒，并给「具体动作」例子', () => {
  const created = MAIN.invoke('engram_family', { action: 'create', family: '执行' })
  assert.equal(created.ok, false, `泛词族名「执行」不该建出来：${textOf(created.value)}`)
  assert.match(created.message, /太泛/u, `错误应说明族名太泛：${created.message}`)
  assert.match(created.message, /具体动作|动词\+名词/u, `错误应给「具体动作」口径：${created.message}`)
  assert.match(created.message, /git 推送|跑 npm 测试/u, `错误应给例子：${created.message}`)

  const recorded = MAIN.invoke('engram_record', { intent: '泛词族重记', action: '按执行做法处理一批文件', outcome: 'success', family: '校验' })
  assert.equal(recorded.ok, true, `泛词族记录应走拒记回执：${recorded.ok ? textOf(recorded.value) : recorded.message}`)
  assert.equal(recorded.value.skipped, true, `泛词族不该落库：${textOf(recorded.value)}`)
  assert.match(String(recorded.value.reason || ''), /太泛/u, `拒记原因应说明族名太泛：${textOf(recorded.value)}`)
  assert.match(String(recorded.value.suggestion || ''), /具体动作|动词\+名词/u, `拒记建议应给「具体动作」：${textOf(recorded.value)}`)
})

check('5.4 裸命令：engram_record 拒记并指路 engram_object', () => {
  const attempt = MAIN.invoke('engram_record', { intent: '看看仓库状态', action: 'git status', outcome: 'success' })
  assert.equal(attempt.ok, true, `裸命令应走拒记回执：${attempt.ok ? textOf(attempt.value) : attempt.message}`)
  assert.equal(attempt.value.skipped, true, `裸命令不该被记成经验：${textOf(attempt.value)}`)
  assert.match(String(attempt.value.reason || ''), /通用单步/u, `拒记原因应说明通用单步：${textOf(attempt.value)}`)
  assert.match(String(attempt.value.suggestion || ''), /engram_object/u, `拒记建议应指路 engram_object：${textOf(attempt.value)}`)
})

check('5.5 裸单文件：engram_record 拒记并指路 engram_object', () => {
  const attempt = MAIN.invoke('engram_record', { intent: '改一个文件', action: '修改 kernel/store.js', outcome: 'success' })
  assert.equal(attempt.ok, true, `裸单文件应走拒记回执：${attempt.ok ? textOf(attempt.value) : attempt.message}`)
  assert.equal(attempt.value.skipped, true, `裸单文件不该被记成经验：${textOf(attempt.value)}`)
  assert.match(String(attempt.value.reason || ''), /单文件/u, `拒记原因应说明单文件无技法：${textOf(attempt.value)}`)
  assert.match(String(attempt.value.suggestion || ''), /engram_object/u, `拒记建议应指路 engram_object：${textOf(attempt.value)}`)
})

check('5.6 裸工具名：engram_record 拒记并指路 engram_object', () => {
  const attempt = MAIN.invoke('engram_record', { intent: '用工具', action: 'workflow', outcome: 'success' })
  assert.equal(attempt.ok, true, `裸工具名应走拒记回执：${attempt.ok ? textOf(attempt.value) : attempt.message}`)
  assert.equal(attempt.value.skipped, true, `裸工具名不该被记成经验：${textOf(attempt.value)}`)
  assert.match(String(attempt.value.reason || ''), /裸工具名|不是可复用/u, `拒记原因应说明裸工具名：${textOf(attempt.value)}`)
  assert.match(String(attempt.value.suggestion || ''), /engram_object/u, `拒记建议应指路 engram_object：${textOf(attempt.value)}`)
})

check('5.7 非字符串族名：create/record/object/recall/label 五处都可读拒绝，不落库', () => {
  const rowsBefore = readStore(DIR).experiences.length
  const familiesBefore = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  for (const bad of NONSTRING_FAMILIES) {
    const created = MAIN.invoke('engram_family', { action: 'create', family: bad })
    assert.equal(created.ok, false, `非字符串族名 ${textOf(bad)} 不该建族：${textOf(created.value)}`)
    assert.match(created.message, /族名/u, `create 错误应含「族名」：${created.message}`)
    assert.match(created.message, /字符串/u, `create 错误应含「字符串」：${created.message}`)
    assert.doesNotMatch(created.message, BARE_ERROR_RE, `create 不该是裸错误：${created.message}`)

    const recorded = MAIN.invoke('engram_record', { intent: `非字符串族名 ${textOf(bad)}`, action: '按契约断言核对第六处动画页差异', outcome: 'success', family: bad })
    assert.equal(recorded.ok, true, `非字符串族名应走拒记回执：${recorded.ok ? textOf(recorded.value) : recorded.message}`)
    assert.equal(recorded.value.skipped, true, `非字符串族名不该落库：${textOf(recorded.value)}`)
    assert.match(String(recorded.value.reason || ''), /族名/u, `record 拒记原因应含「族名」：${textOf(recorded.value)}`)
    assert.match(String(recorded.value.reason || ''), /字符串/u, `record 拒记原因应含「字符串」：${textOf(recorded.value)}`)

    const objectAttempt = MAIN.invoke('engram_object', { action: 'create', object: '非字符串族名对象', chain: [{ family: bad }] })
    assert.equal(objectAttempt.ok, false, `非字符串族名 ${textOf(bad)} 不该建对象：${textOf(objectAttempt.value)}`)
    assert.match(objectAttempt.message, /族名/u, `object 错误应含「族名」：${objectAttempt.message}`)
    assert.match(objectAttempt.message, /字符串/u, `object 错误应含「字符串」：${objectAttempt.message}`)

    const recallAttempt = MAIN.invoke('engram_recall', { family: bad })
    assert.equal(recallAttempt.ok, false, `非字符串族名召回不该成功：${textOf(recallAttempt.value)}`)
    assert.match(recallAttempt.message, /族名/u, `recall 错误应含「族名」：${recallAttempt.message}`)
    assert.match(recallAttempt.message, /字符串/u, `recall 错误应含「字符串」：${recallAttempt.message}`)
  }
  const labelRow = readStore(DIR).experiences.find((row) => row.family === '写断言')
  const labelAttempt = MAIN.invoke('engram_type', { action: 'label', id: labelRow.id, labels: ['探针先行'], facet: 'direction', family: 42 })
  assert.equal(labelAttempt.ok, false, `非字符串归属族不该登记方向：${textOf(labelAttempt.value)}`)
  assert.match(labelAttempt.message, /归属族/u, `label 错误应含「归属族」：${labelAttempt.message}`)
  assert.match(labelAttempt.message, /字符串/u, `label 错误应含「字符串」：${labelAttempt.message}`)

  assert.equal(readStore(DIR).experiences.length, rowsBefore, '非字符串族名不该新增经验行')
  assert.deepEqual(familyNamesOf(MAIN.call('engram_family', { action: 'list' })), familiesBefore, '非字符串族名不该新增/改动族')
})

check('5.8 不可见族名：BOM / 零宽空格在 create/record/object 都被拒，不登记新族', () => {
  const familiesBefore = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  const rowsBefore = readStore(DIR).experiences.length
  for (const bad of ['写\ufeff断言', '写\u200b断言']) {
    const created = MAIN.invoke('engram_family', { action: 'create', family: bad })
    assert.equal(created.ok, false, `不可见族名 ${JSON.stringify(bad)} 不该建族：${textOf(created.value)}`)
    assert.match(created.message, /不可见|零宽/u, `错误应说明不可见字符：${created.message}`)

    const recorded = MAIN.invoke('engram_record', { intent: '不可见族名重记', action: '按契约断言核对第七处动画页差异', outcome: 'success', family: bad })
    assert.equal(recorded.ok, true, `不可见族名记录应走拒记回执：${recorded.ok ? textOf(recorded.value) : recorded.message}`)
    assert.equal(recorded.value.skipped, true, `不可见族名不该落库：${textOf(recorded.value)}`)
    assert.match(String(recorded.value.reason || ''), /不可见|零宽/u, `拒记原因应说明不可见字符：${textOf(recorded.value)}`)

    const objectAttempt = MAIN.invoke('engram_object', { action: 'create', object: '不可见族名对象', chain: [{ family: bad }] })
    assert.equal(objectAttempt.ok, false, `不可见族名不该建对象：${textOf(objectAttempt.value)}`)
    assert.match(objectAttempt.message, /不可见|零宽/u, `对象错误应说明不可见字符：${objectAttempt.message}`)
  }
  assert.deepEqual(familyNamesOf(MAIN.call('engram_family', { action: 'list' })), familiesBefore, '不可见族名不该新增族')
  assert.equal(readStore(DIR).experiences.length, rowsBefore, '不可见族名不该新增经验行')
})

/* ================================================================== */
/* 6. 幂等：同 rename 两次、同 merge 两次、重复 create 族              */
/* ================================================================== */

function captureState() {
  return {
    rows: readStore(DIR).experiences.map((row) => ({ id: row.id, family: row.family, context: row.context, hits: row.hits, lastSeenAt: row.lastSeenAt, outcome: row.outcome })),
    families: JSON.parse(textOf(MAIN.call('engram_family', { action: 'list' }).families)),
    directions: JSON.parse(textOf((registrySnapshot().groups.direction || []).map((item) => ({ name: item.name, family: item.family })))),
    objects: JSON.parse(textOf(readObjects(DIR).map((obj) => ({ id: obj.id, object: obj.object, chains: obj.chains.map((chain) => chain.steps.map((step) => ({ familyId: step.familyId, direction: step.direction, outcome: step.outcome }))) })))),
    show: JSON.parse(textOf(MAIN.call('engram_object', { action: 'show', object: mainObjectId }).chains)),
  }
}

check('6.1 同 rename 两次：第二次 changed=0，行/族/方向/对象全部不漂移', () => {
  const before = captureState()
  const again = MAIN.call('engram_family', { action: 'rename', family: '定位问题', newName: '定位缺陷' })
  assert.equal(again.action, 'rename')
  assert.equal(again.target, '定位缺陷', `重复改名目标漂移：${textOf(again)}`)
  assert.equal(again.changed, 0, `第二次同 rename 不应再改行：${textOf(again)}`)
  assert.deepEqual(captureState(), before, '第二次同 rename 后状态漂移（行/族/方向/对象）')
})

check('6.2 同 merge 两次：第二次 changed=0，行/族/方向/对象全部不漂移', () => {
  const before = captureState()
  const again = MAIN.call('engram_family', { action: 'merge', names: ['跑校验'], newName: '写断言' })
  assert.equal(again.action, 'merge')
  assert.equal(again.changed, 0, `第二次同 merge 不应再改行：${textOf(again)}`)
  assert.deepEqual(captureState(), before, '第二次同 merge 后状态漂移（行/族/方向/对象）')
})

check('6.3 重复 create 族：第二次 created:false，规范名变体也 created:false，清单不重复', () => {
  const first = MAIN.call('engram_family', { action: 'create', family: '读取文件' })
  assert.equal(first.created, true, `首次 create 应 created:true：${textOf(first)}`)
  const snapshot = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.equal(snapshot.filter((name) => name === '读取文件').length, 1, `首次 create 后应只有 1 条：${JSON.stringify(snapshot)}`)

  const second = MAIN.call('engram_family', { action: 'create', family: '读取文件' })
  assert.equal(second.created, false, `第二次同 create 应 created:false：${textOf(second)}`)
  const spaced = MAIN.call('engram_family', { action: 'create', family: '读 取 文件' })
  assert.equal(spaced.family, '读取文件', `中文空格应归一：${textOf(spaced)}`)
  assert.equal(spaced.created, false, `归一后同名 create 应 created:false：${textOf(spaced)}`)
  const existing = MAIN.call('engram_family', { action: 'create', family: '写断言' })
  assert.equal(existing.created, false, `已有行的族重复 create 应 created:false：${textOf(existing)}`)

  const after = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.deepEqual(after, snapshot, `重复 create 让族清单漂移：${JSON.stringify(after)} vs ${JSON.stringify(snapshot)}`)
  assert.equal(after.filter((name) => name === '读取文件').length, 1, '读取文件在清单里重复出现')
})

/* ================================================================== */
/* 7. 旧族名写入口：改名/合并后旧族名不得复活成幽灵旧族                 */
/* ================================================================== */

const LIB_R = makeLibTracked('legacy-rename', 'engram-038-r6-b6-legacy-r-')

check('7.1 改名夹具：定位问题 → 定位缺陷，旧名召回报错、新族方向可用', () => {
  LIB_R.call('engram_family', { action: 'create', family: '定位问题' })
  const seed = LIB_R.call('engram_record', { intent: '定位铺底', action: '定位动画页差异到最小复现', outcome: 'success', family: '定位问题' })
  LIB_R.call('engram_type', { action: 'label', id: seed.id, labels: ['最小复现'], facet: 'direction', family: '定位问题' })
  const renamed = LIB_R.call('engram_family', { action: 'rename', family: '定位问题', newName: '定位缺陷' })
  assert.equal(renamed.target, '定位缺陷', `夹具 rename 失败：${textOf(renamed)}`)
  const families = familyNamesOf(LIB_R.call('engram_family', { action: 'list' }))
  assert.equal(families.includes('定位问题'), false, `夹具改名后仍有旧族：${JSON.stringify(families)}`)
  const oldRecall = LIB_R.invoke('engram_recall', { family: '定位问题' })
  assert.equal(oldRecall.ok, false, '夹具改名后旧族召回不该成功')
  assert.match(oldRecall.message, /没有这个族/u, `旧族召回错误应明确：${oldRecall.message}`)
})

check('7.2 改名后 engram_record 用旧族名：不得落成旧族行/幽灵旧族（拒记或并入新族）', () => {
  const rowsBefore = new Set(readStore(LIB_R.dir).experiences.map((row) => row.id))
  const attempt = LIB_R.invoke('engram_record', {
    intent: '改名后用旧族名重记',
    action: '用旧族名记第二处动画页差异',
    outcome: 'success',
    family: '定位问题',
  })
  assertRetiredFamilyNameNotRevived(LIB_R, attempt, '定位问题', '定位缺陷', rowsBefore, '改名后 engram_record 旧族名')
  if (attempt.ok === true && attempt.value.skipped === true) {
    const text = textOf(attempt.value)
    assert.match(String(attempt.value.reason || ''), /定位问题/u, `拒记原因应点名旧族：${text}`)
    assert.match(text, /定位缺陷|改名|engram_family|没有这个族|不存在|未登记/u, `拒记原因应指向新族/入口/未登记事实：${text}`)
  }
})

check('7.3 改名后 engram_object 用旧族名：不得重建旧族，也不得让对象步解析到旧族', () => {
  const before = LIB_R.call('engram_object', { action: 'list' })
  const attempt = LIB_R.invoke('engram_object', { action: 'create', object: '旧族名幽灵对象', chain: [{ family: '定位问题' }] })
  const afterList = LIB_R.call('engram_object', { action: 'list' })
  if (attempt.ok === true) {
    const shown = LIB_R.call('engram_object', { action: 'show', object: attempt.value.id })
    const familiesInSteps = shown.chains.flatMap((chain) => chain.steps.map((step) => step.family))
    assert.equal(familiesInSteps.includes('定位问题'), false, `改名后旧族名仍被登记并解析到对象步：${JSON.stringify(familiesInSteps)}`)
  }
  const objectFamilies = objectFamiliesOf(afterList)
  assert.equal(objectFamilies.includes('定位问题'), false, `engram_object list 出现幽灵旧族：${JSON.stringify(objectFamilies)}`)
  const families = familyNamesOf(LIB_R.call('engram_family', { action: 'list' }))
  assert.equal(families.includes('定位问题'), false, `旧族名被对象入口重新登记：${JSON.stringify(families)}`)
  if (attempt.ok === false) {
    assert.match(attempt.message, /定位缺陷|改名|engram_family|没有这个族|不存在|未登记/u, `拒绝文案没指向新族/入口/未登记事实：${attempt.message}`)
  }
  assert.ok(afterList.count >= before.count, '对象清单计数不该倒退')
})

const LIB_M = makeLibTracked('legacy-merge', 'engram-038-r6-b6-legacy-m-')

check('7.4 合并夹具：跑校验 → 写断言，预存对象步解析到目标族、方向迁移', () => {
  LIB_M.call('engram_family', { action: 'create', family: '跑校验' })
  LIB_M.call('engram_family', { action: 'create', family: '写断言' })
  const seed = LIB_M.call('engram_record', { intent: '跑校验铺底', action: '按独立签发核对发布包', outcome: 'success', family: '跑校验' })
  LIB_M.call('engram_type', { action: 'label', id: seed.id, labels: ['独立签发'], facet: 'direction', family: '跑校验' })
  const made = LIB_M.call('engram_object', { action: 'create', object: '合并前的对象', chain: [{ family: '跑校验', direction: '独立签发' }] })
  const merged = LIB_M.call('engram_family', { action: 'merge', names: ['跑校验'], newName: '写断言' })
  assert.equal(merged.target, '写断言', `夹具 merge 失败：${textOf(merged)}`)
  const shown = LIB_M.call('engram_object', { action: 'show', object: made.id })
  assert.equal(shown.chains[0].steps[0].family, '写断言', `合并后对象步没解析到目标族：${JSON.stringify(shown.chains[0].steps[0])}`)
  assert.equal(shown.chains[0].steps[0].direction, '独立签发', '合并后对象步方向丢了')
  const map = directionFamilies()
  assertDirectionBelongs(map, '独立签发', '写断言', '合并夹具方向迁移')
  const recall = LIB_M.call('engram_recall', { family: '写断言' })
  assert.equal(recall.count, 1, `合并后目标族应有 1 条：${recall.count}`)
})

check('7.5 合并后 engram_record 用来源族名：不得复活来源族（拒记或并入目标族）', () => {
  const rowsBefore = new Set(readStore(LIB_M.dir).experiences.map((row) => row.id))
  const attempt = LIB_M.invoke('engram_record', {
    intent: '合并后用来源族名重记',
    action: '用来源族名核对第二版发布包',
    outcome: 'success',
    family: '跑校验',
  })
  assertRetiredFamilyNameNotRevived(LIB_M, attempt, '跑校验', '写断言', rowsBefore, '合并后 engram_record 来源族名')
})

check('7.6 合并后 engram_object 用来源族名：不得重建来源族，对象步不得解析到来源族', () => {
  const attempt = LIB_M.invoke('engram_object', { action: 'create', object: '来源族名幽灵对象', chain: [{ family: '跑校验' }] })
  if (attempt.ok === true) {
    const shown = LIB_M.call('engram_object', { action: 'show', object: attempt.value.id })
    const familiesInSteps = shown.chains.flatMap((chain) => chain.steps.map((step) => step.family))
    assert.equal(familiesInSteps.includes('跑校验'), false, `合并后来源族名仍被登记并解析到对象步：${JSON.stringify(familiesInSteps)}`)
  }
  const objectFamilies = objectFamiliesOf(LIB_M.call('engram_object', { action: 'list' }))
  assert.equal(objectFamilies.includes('跑校验'), false, `engram_object list 出现幽灵来源族：${JSON.stringify(objectFamilies)}`)
  const families = familyNamesOf(LIB_M.call('engram_family', { action: 'list' }))
  assert.equal(families.includes('跑校验'), false, `来源族名被对象入口重新登记：${JSON.stringify(families)}`)
  if (attempt.ok === false) {
    assert.match(attempt.message, /写断言|改名|合并|engram_family|没有这个族|不存在|未登记/u, `拒绝文案没指向目标族/入口/未登记事实：${attempt.message}`)
  }
})

/* ================================================================== */
/* 8. 坏词表改族：先修词表，别把方向归属改断                          */
/* ================================================================== */

const LIB_BAD = makeLibTracked('bad-wordlist', 'engram-038-r6-b6-badword-')

check('8.1 坏词表（tag-registry.json 被目录占用）时 rename/merge 明确拒收，族与方向不漂移', () => {
  LIB_BAD.call('engram_family', { action: 'create', family: '写断言' })
  const seed = LIB_BAD.call('engram_record', { intent: '坏词表夹具铺底', action: '按契约断言核对动画页差异', outcome: 'success', family: '写断言' })
  LIB_BAD.call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言'], facet: 'direction', family: '写断言' })
  const familiesBefore = familyNamesOf(LIB_BAD.call('engram_family', { action: 'list' }))
  const wordlist = path.join(LIB_BAD.dir, 'tag-registry.json')
  assert.equal(fs.existsSync(wordlist), true, '夹具应已生成 tag-registry.json')
  fs.rmSync(wordlist, { force: true })
  fs.mkdirSync(wordlist)

  for (const action of ['rename', 'merge']) {
    const args = action === 'rename'
      ? { action, family: '写断言', newName: '写契约' }
      : { action, names: ['写断言'], newName: '写契约' }
    const attempt = LIB_BAD.invoke('engram_family', args)
    assert.equal(attempt.ok, false, `${action} 在坏词表上不该成功：${textOf(attempt.value)}`)
    assert.match(attempt.message, /词表不可读/u, `${action} 错误应说明词表不可读：${attempt.message}`)
    assert.match(attempt.message, /先修复词表/u, `${action} 错误应给出可操作指引：${attempt.message}`)
    assert.match(attempt.message, /改族/u, `${action} 错误应说明为什么不能改族：${attempt.message}`)
    assert.doesNotMatch(attempt.message, BARE_ERROR_RE, `${action} 不该是裸错误：${attempt.message}`)
    assert.ok(attempt.message.length < RECEIPT_LIMIT, `${action} 错误 ${attempt.message.length} 字符，要求 <${RECEIPT_LIMIT}`)
  }

  assert.deepEqual(familyNamesOf(LIB_BAD.call('engram_family', { action: 'list' })), familiesBefore, '坏词表改族失败后族清单不该漂移')
  assert.equal(familyNamesOf(LIB_BAD.call('engram_family', { action: 'list' })).includes('写契约'), false, '被拒的目标族不该出现')
})

/* ================================================================== */
/* 9. 回执契约：全部回执 <2KB、错误/拒收回执不含 undefined/裸 TypeError */
/* ================================================================== */

check('9.1 本用例触达的所有工具回执 <2KB（含错误/拒收回执）', () => {
  const oversized = RECEIPTS.filter((item) => item.size >= RECEIPT_LIMIT)
  assert.deepEqual(
    oversized.map((item) => `${item.label}（${item.kind}）${item.size} 字符`),
    [],
    `有回执超过 ${RECEIPT_LIMIT} 字符：${oversized.slice(0, 6).map((item) => `${item.label}:${item.size}`).join('；')}；预览：${String((oversized[0] || {}).text || '').slice(0, 160)}`,
  )
})

check('9.2 错误/拒收回执文案不含 undefined / 裸 TypeError，且非空', () => {
  const bad = RECEIPTS.filter((item) => item.kind === 'error' || item.skipped === true)
  const problems = []
  for (const item of bad) {
    if (item.text.trim() === '') problems.push(`${item.label} 文案为空`)
    if (BARE_ERROR_RE.test(item.text)) problems.push(`${item.label} 含裸技术错误：「${item.text.slice(0, 120)}」`)
    if (/undefined/u.test(item.text)) problems.push(`${item.label} 含 undefined：「${item.text.slice(0, 120)}」`)
  }
  assert.deepEqual(problems, [], `错误/拒收回执契约问题：${problems.slice(0, 8).join('；')}`)
})

/* ================================================================== */
/* 收尾                                                               */
/* ================================================================== */
console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String((item.error && item.error.message) || item.error)}`)
  }
}
process.exitCode = failed > 0 ? 1 : 0
