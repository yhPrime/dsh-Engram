/**
 * 0.38 第 7 轮 B7 黑盒：**从「真实库形态」冷启动**验完整闭环
 * （记录 → 召回 → 对象 → 改名 → 再次召回 → 记旧名 → 记新名）。
 *
 * 与第 1–6 轮黑盒的角度差别（前 6 轮各自在验：B1 记录链路/视图首版、B2 第 1 轮修复回归、
 * B3 第 2 轮修复与冷启动、B4 真实库形态（6 族/29 方向/改名迁移）、B5 控制台数据源与错误契约、
 * B6 单进程里「从空库一路走完」的改名/合并与写入口）：
 *
 *   本轮**不再从空库开始**：先用对外工具造一个「已经活过一段时间」的库——4 个族、6 个方向、
 *   15 条经验、3 个对象，并且**改名/合并历史已经落盘（families.json 里有 retired）**；
 *   然后 `resetTagOverridesForTests()` + 新 buildTools **冷启动**，在「磁盘上已有退休名」的
 *   前提下把闭环再走一遍。于是断言的是真实用户的处境：打开一个旧库，旧族名还存在磁盘里，
 *   此刻再改名、再记旧名/新名，会不会把旧族复活、会不会把对象步解析错、会不会出现跨族方向。
 *
 * 覆盖：
 *   0) 真实库形态种子（4 族 / 6 方向 / 15 经验 / 3 对象 / 一次改名 + 一次合并的历史）+ 冷启动读回；
 *   1) 冷启动后记录：旧库里合并来的方向仍可用，行带 family/context；
 *   2) 召回：族内 rank / recent 两分支候选契约，旧名召回报错指路；
 *   3) 对象：改名前/合并前的对象步解析到当前族，append/branch 新步带 direction；
 *   4) 第二次改名（定位缺陷 → 定位故障）：行迁移、方向归属三处视图（registrySnapshot /
 *      tagRegistryView / tagCatalog）同步、对象步解析、再次召回、记旧名、记新名；
 *   5) 旧名写入口（engram_family create / assign）不得把旧族复活成幽灵族；
 *   6) 并发近似：rename 后连续用旧名/新名交错 record/object，终态自洽（无跨族方向、无幽灵族、
 *      分片/manifest 与行一致）；
 *   7) 反例矩阵：未登记方向 / 跨族方向 / 泛词 / 裸命令 / 裸单文件 / 非字符串族名 / 不可见族名 /
 *      坏词表改族；
 *   8) 幂等：同 rename 两次、同 merge 两次、同 create 两次；
 *   9) 回执契约：全部 <2KB、无 undefined / 裸 TypeError，tagCatalog 的 direction 条目带 family。
 *
 * 约束：只读内核代码；只写临时目录（mkdtemp），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 * 只用对外工具接口与对外视图函数，断言只看契约，不依赖内部实现细节。
 *
 * 运行：node kernel/tests/iter-038-r7-b7.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes, readManifest, readStore, tagCatalog, tagRegistryView } from '../core.js'
import { ensureTagOverrides, registrySnapshot, resetTagOverridesForTests } from '../tag-registry.js'
import { readFamilyByName } from '../shard-store.js'
import { readObjects, objectView } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'

const RUN = 'node kernel/tests/iter-038-r7-b7.test.mjs'
/** 回执体量口径与前几轮一致：整包字符数 <2048（即 <2KB）。 */
const RECEIPT_LIMIT = 2048
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u
/** 裸技术错误：黑盒层面不可读，必须换成业务文案。 */
const BARE_ERROR_RE = /TypeError|Cannot read propert|is not a function|\[object Object\]/u
/** 真实库路径：本用例只允许在 tmpdir 里建库，出现这个前缀就是越界。 */
const REAL_LIB_HINT = path.join('WorkDeepSeek', '.exp')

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

/* ================================================================== */
/* 临时库与工具（每次调用都记账：回执体量 / 错误文案契约）             */
/* ================================================================== */

const DIRS = []
let passedCleanup = false

function makeLib(label, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  DIRS.push(dir)
  ensureDefaultTypes(dir)
  const lib = {
    label,
    dir,
    tools: null,
    /** 冷启动：清掉进程内词表缓存，再按新 buildTools 打开同一个目录（模拟重启后再用旧库）。 */
    reopen() {
      resetTagOverridesForTests()
      lib.tools = buildTools((definition) => definition, { dataDir: dir, usageLog: false, autoBind: false })
      return lib
    },
    call(name, args = {}) {
      const result = lib.invoke(name, args)
      if (result.ok !== true) throw result.error
      return result.value
    },
    invoke(name, args = {}) {
      const tool = lib.tools.find((item) => item.name === name)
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
  return lib.reopen()
}

process.on('exit', () => {
  if (passedCleanup) return
  for (const dir of DIRS) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 已清理 */ }
  }
})

/* ================================================================== */
/* 视图辅助（只用对外视图函数 / 只读磁盘）                             */
/* ================================================================== */

/** 词表快照必须按库取：模块内有缓存，先 ensureTagOverrides 再读。 */
function snapshotOf(lib) {
  ensureTagOverrides(lib.dir)
  return registrySnapshot()
}

/** direction 名 → 归属族（registrySnapshot，按库）。 */
function directionFamiliesOf(lib) {
  const map = new Map()
  for (const entry of snapshotOf(lib).groups.direction || []) map.set(entry.name, entry.family || '')
  return map
}

function rowsOf(lib) {
  return readStore(lib.dir).experiences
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

/** 把（含分支的）对象步摊平。 */
function flattenSteps(steps, out = []) {
  for (const step of Array.isArray(steps) ? steps : []) {
    out.push(step)
    for (const branch of Array.isArray(step.branches) ? step.branches : []) flattenSteps(branch.steps, out)
  }
  return out
}

/** 一条经验行：family 非空 + context 是数组 + lastSeenAt 是 ISO，且 context 里的方向属于本行族。 */
function assertRowSane(row, map, label) {
  assert.ok(row !== null && typeof row === 'object', `${label}：行不是对象`)
  assert.equal(typeof row.family, 'string', `${label}：行 family 不是字符串：${textOf(row.family)}`)
  assert.ok(row.family.trim() !== '', `${label}：行 family 为空`)
  assert.ok(Array.isArray(row.context), `${label}：行 context 不是数组：${textOf(row.context)}`)
  assert.match(String(row.lastSeenAt || ''), ISO_RE, `${label}：行 lastSeenAt 不是 ISO 时间：${textOf(row.lastSeenAt)}`)
  for (const tag of row.context) {
    if (!map.has(tag)) continue // 自由标签不算方向，不在这里判
    assert.equal(map.get(tag), row.family, `${label}：方向「${tag}」归属族「${map.get(tag)}」，与行族「${row.family}」不符（跨族方向）`)
  }
}

/** 族内召回候选：id/family/lastSeenAt 必带，context 与 tags 一致，能回读原始行。 */
function assertCandidateSane(candidate, expectedFamily, map, rowsById, label) {
  assert.ok(candidate !== null && typeof candidate === 'object', `${label}：候选不是对象`)
  assert.equal(typeof candidate.id, 'string', `${label}：候选缺 id`)
  assert.ok(candidate.id !== '', `${label}：候选 id 为空`)
  assert.equal(candidate.family, expectedFamily, `${label}：候选 ${candidate.id} 的 family 丢了/错了：${textOf(candidate.family)}`)
  assert.match(String(candidate.lastSeenAt || ''), ISO_RE, `${label}：候选 ${candidate.id} 缺 lastSeenAt：${textOf(candidate.lastSeenAt)}`)
  if (Array.isArray(candidate.context) && candidate.context.length > 0) {
    assert.deepEqual(candidate.tags, candidate.context, `${label}：候选 ${candidate.id} 的 tags 与 context 不一致`)
    for (const tag of candidate.context) {
      if (!map.has(tag)) continue
      assert.equal(map.get(tag), expectedFamily, `${label}（候选 ${candidate.id}）：方向「${tag}」归属「${map.get(tag)}」，不属于「${expectedFamily}」`)
    }
  }
  const row = rowsById.get(candidate.id)
  assert.ok(row, `${label}：候选 ${candidate.id} 回读不到经验行`)
  assert.equal(candidate.family, row.family, `${label}：候选 ${candidate.id} 的 family 与行不一致`)
  assert.equal(candidate.lastSeenAt, row.lastSeenAt, `${label}：候选 ${candidate.id} 的 lastSeenAt 与行不一致`)
}

/** 全库行：无跨族方向（方向归属必须等于行族，或该词不是已登记方向）。 */
function crossFamilyProblems(lib) {
  const map = directionFamiliesOf(lib)
  const problems = []
  for (const row of rowsOf(lib)) {
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      if (!map.has(tag)) continue
      if (map.get(tag) !== row.family) problems.push(`行 ${row.id} 族「${row.family}」的方向「${tag}」归属「${map.get(tag)}」`)
    }
  }
  return problems
}

/** 旧族名尝试：可接受 = 被拒（skipped/throw）或已并入新族；不可接受 = 落成旧族行。 */
function assertRetiredNameNotRevived(lib, attempt, oldName, newName, idsBefore, label) {
  const rowsAfter = rowsOf(lib)
  const ghostRows = rowsAfter.filter((row) => row.family === oldName)
  const addedRows = rowsAfter.filter((row) => !idsBefore.has(row.id))
  const families = familyNamesOf(lib.call('engram_family', { action: 'list' }))
  assert.deepEqual(
    ghostRows.map((row) => row.id),
    [],
    `${label}：旧族名「${oldName}」仍能落成旧族行（幽灵族复活）：${textOf(ghostRows.map((row) => ({ id: row.id, family: row.family, context: row.context })))}。预期：拒记，或并入新族「${newName}」`,
  )
  assert.equal(families.includes(oldName), false, `${label}：engram_family list 里仍出现旧族「${oldName}」（幽灵旧族）：${textOf(families)}`)
  if (attempt.ok === true && addedRows.length > 0) {
    for (const row of addedRows) {
      assert.equal(row.family, newName, `${label}：旧族名「${oldName}」的记录没有并入新族「${newName}」，实际落在「${row.family}」`)
    }
  }
  if (attempt.ok === false) {
    assert.match(attempt.message, new RegExp(`${newName}|改名|合并|engram_family|没有这个族|不存在|未登记`, 'u'), `${label}：拒绝文案没指向新族/入口/未登记事实：${attempt.message}`)
  }
}

/** 族注册表里不得出现旧名条目（旧名只能待在 retired 里）。 */
function registryGhostProblems(lib, oldNames) {
  const problems = []
  for (const entry of readFamilyRegistry(lib.dir)) {
    for (const oldName of oldNames) {
      if (entry.name === oldName) problems.push(`族注册表出现旧族名条目「${oldName}」（id=${entry.id}，retired=${textOf(entry.retired || [])}）`)
    }
  }
  return problems
}

/* ================================================================== */
/* 0. 真实库形态种子：4 族 / 6 方向 / 15 经验 / 3 对象 / 改名+合并历史   */
/* ================================================================== */

const MAIN = makeLib('main', 'engram-038-r7-b7-main-')

const FAM_WRITE = '写断言'
const FAM_SCAN = '跑校验'
const FAM_LOCATE = '定位问题'
const FAM_READ = '读取文件'
const LOCATE_AFTER_RENAME = '定位缺陷'
const LOCATE_AFTER_SECOND = '定位故障'
const OLD_NAMES = [FAM_LOCATE, FAM_SCAN]

const DIR_CONTRACT = '契约断言'
const DIR_REGRESSION = '回归断言'
const DIR_ISSUE = '独立签发'
const DIR_MINIMAL = '最小复现'
const DIR_LOG = '日志回放'
const DIR_READLINE = '按行读取'

let objRenamedBefore = ''
let objMergedBefore = ''
let objMultiChain = ''

check('0.0 只在临时目录建库：目录都落在 os.tmpdir()，不含真实库路径', () => {
  const bad = DIRS.filter((dir) => !String(dir).startsWith(os.tmpdir()) || String(dir).includes(REAL_LIB_HINT))
  assert.deepEqual(bad, [], `有临时库落在 tmpdir 之外或指向真实库：${textOf(bad)}`)
})

check('0.1 真实库形态-族：先登记 4 个动作族（created:true），list 4 条', () => {
  for (const family of [FAM_WRITE, FAM_SCAN, FAM_LOCATE, FAM_READ]) {
    const out = MAIN.call('engram_family', { action: 'create', family })
    assert.equal(out.family, family, `族「${family}」没登记成功：${textOf(out)}`)
    assert.equal(out.created, true, `首次 create 应 created:true：${textOf(out)}`)
  }
  const names = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  for (const family of [FAM_WRITE, FAM_SCAN, FAM_LOCATE, FAM_READ]) {
    assert.ok(names.includes(family), `list 缺族「${family}」：${textOf(names)}`)
  }
})

check('0.2 真实库形态-方向：4 个锚点经验 + engram_type label 登记 6 个方向（带族归属）', () => {
  const anchors = [
    { family: FAM_WRITE, directions: [DIR_CONTRACT, DIR_REGRESSION], intent: '按契约断言核对动画页差异', action: '按契约断言核对第一页并修正差异' },
    { family: FAM_SCAN, directions: [DIR_ISSUE], intent: '按独立签发核对发布包', action: '按独立签发核对第一版发布包' },
    { family: FAM_LOCATE, directions: [DIR_MINIMAL, DIR_LOG], intent: '按最小复现定位动画页差异', action: '按最小复现定位第一处动画页差异' },
    { family: FAM_READ, directions: [DIR_READLINE], intent: '按行读取核对文件清单', action: '按行读取核对第一批文件清单' },
  ]
  for (const spec of anchors) {
    const seed = MAIN.call('engram_record', { intent: spec.intent, action: spec.action, outcome: 'success', family: spec.family })
    assert.equal(typeof seed.id, 'string', `族「${spec.family}」的锚点经验没落库：${textOf(seed)}`)
    const labeled = MAIN.call('engram_type', { action: 'label', id: seed.id, labels: spec.directions, facet: 'direction', family: spec.family })
    for (const direction of spec.directions) {
      assert.ok((labeled.labels || []).includes(direction), `方向「${direction}」没登记到行上：${textOf(labeled)}`)
    }
  }
  const map = directionFamiliesOf(MAIN)
  assert.equal(map.size, 6, `词表里方向数应为 6：${textOf([...map.keys()])}`)
})

check('0.3 真实库形态-经验补样 11 条：写断言 9 条（>8 可走排序）、跑校验 3、定位问题 2、读取文件 1', () => {
  for (let index = 0; index < 8; index += 1) {
    const direction = index % 2 === 0 ? DIR_CONTRACT : DIR_REGRESSION
    const out = MAIN.call('engram_record', {
      intent: `第${index + 1}轮按${direction}核对动画页差异`,
      action: `按${direction}核对第${index + 1}个动画页并修正差异`,
      outcome: 'success',
      family: FAM_WRITE,
      context: [direction],
      taskId: `b7-w-${index}`,
    })
    assert.equal(typeof out.id, 'string', `写断言补样第 ${index + 1} 条没落库：${textOf(out)}`)
  }
  for (let index = 0; index < 2; index += 1) {
    const out = MAIN.call('engram_record', {
      intent: `第${index + 1}次按独立签发核对发布包`,
      action: `按独立签发核对第${index + 1}版发布包并签发`,
      outcome: 'success',
      family: FAM_SCAN,
      context: [DIR_ISSUE],
      taskId: `b7-s-${index}`,
    })
    assert.equal(typeof out.id, 'string', `跑校验补样第 ${index + 1} 条没落库：${textOf(out)}`)
  }
  const located = MAIN.call('engram_record', {
    intent: '再按日志回放定位一处差异',
    action: '按日志回放定位第二处动画页差异',
    outcome: 'success',
    family: FAM_LOCATE,
    context: [DIR_LOG],
    taskId: 'b7-l-1',
  })
  assert.equal(typeof located.id, 'string', `定位问题补样没落库：${textOf(located)}`)
  assert.equal(rowsOf(MAIN).length, 15, `种子应有 15 条经验，实际 ${rowsOf(MAIN).length}`)
})

check('0.4 真实库形态-对象：3 个对象（含 append 出来的第二条链），步都带方向', () => {
  const renamed = MAIN.call('engram_object', {
    action: 'create',
    object: '改名前就存在的动画页差异对象',
    chain: [
      { family: FAM_LOCATE, direction: DIR_MINIMAL, note: '先收窄到最小可复现' },
      { family: FAM_LOCATE, direction: DIR_LOG, outcome: 'failed', note: '回放日志没定位出来' },
    ],
  })
  assert.match(String(renamed.id), /^ob_/u, `改名前对象没建出来：${textOf(renamed)}`)
  objRenamedBefore = renamed.id

  const merged = MAIN.call('engram_object', {
    action: 'create',
    object: '合并前就存在的发布包对象',
    chain: [{ family: FAM_SCAN, direction: DIR_ISSUE, note: '独立签发' }],
  })
  assert.match(String(merged.id), /^ob_/u, `合并前对象没建出来：${textOf(merged)}`)
  objMergedBefore = merged.id

  const multi = MAIN.call('engram_object', {
    action: 'create',
    object: '两条链的动画页对象',
    chain: [{ family: FAM_WRITE, direction: DIR_CONTRACT, note: '按契约断言核对' }],
  })
  objMultiChain = multi.id
  const appended = MAIN.call('engram_object', {
    action: 'append',
    object: objMultiChain,
    chain: [{ family: FAM_WRITE, direction: DIR_REGRESSION, note: '再按回归断言核对' }],
  })
  assert.equal(appended.chains, 2, `append 后应有 2 条链：${textOf(appended)}`)
  assert.equal(MAIN.call('engram_object', { action: 'list' }).count, 3, '夹具应有 3 个对象')
})

check('0.5 真实库形态-历史：一次改名 + 一次合并已落盘，families.json 里留 retired', () => {
  const renamed = MAIN.call('engram_family', { action: 'rename', family: FAM_LOCATE, newName: LOCATE_AFTER_RENAME })
  assert.equal(renamed.target, LOCATE_AFTER_RENAME, `改名失败：${textOf(renamed)}`)
  assert.equal(renamed.changed, 2, `定位问题应有 2 行改挂：${textOf(renamed)}`)
  const merged = MAIN.call('engram_family', { action: 'merge', names: [FAM_SCAN], newName: FAM_WRITE })
  assert.equal(merged.target, FAM_WRITE, `合并失败：${textOf(merged)}`)
  assert.equal(merged.changed, 3, `跑校验应有 3 行并进写断言：${textOf(merged)}`)

  const registry = readFamilyRegistry(MAIN.dir)
  const locateEntry = registry.find((entry) => entry.name === LOCATE_AFTER_RENAME)
  const writeEntry = registry.find((entry) => entry.name === FAM_WRITE)
  assert.ok(locateEntry, `族注册表缺「${LOCATE_AFTER_RENAME}」：${textOf(registry)}`)
  assert.ok(writeEntry, `族注册表缺「${FAM_WRITE}」：${textOf(registry)}`)
  assert.ok((locateEntry.retired || []).includes(FAM_LOCATE), `「${LOCATE_AFTER_RENAME}」的 retired 应含「${FAM_LOCATE}」：${textOf(locateEntry.retired)}`)
  assert.ok((writeEntry.retired || []).includes(FAM_SCAN), `「${FAM_WRITE}」的 retired 应含「${FAM_SCAN}」：${textOf(writeEntry.retired)}`)

  const families = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.deepEqual(families.sort(), [FAM_READ, FAM_WRITE, LOCATE_AFTER_RENAME].sort(), `改名/合并后族清单不符：${textOf(families)}`)
})

/* ================================================================== */
/* 冷启动：模拟「重启后打开这个旧库」                                   */
/* ================================================================== */

check('0.6 冷启动读回：族清单/经验/对象/方向归属都不依赖进程内状态', () => {
  MAIN.reopen()
  const families = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.deepEqual(families.sort(), [FAM_READ, FAM_WRITE, LOCATE_AFTER_RENAME].sort(), `冷启动后族清单漂移：${textOf(families)}`)
  assert.equal(rowsOf(MAIN).length, 15, `冷启动后经验条数漂移：${rowsOf(MAIN).length}`)
  assert.equal(MAIN.call('engram_object', { action: 'list' }).count, 3, '冷启动后对象数漂移')
  const map = directionFamiliesOf(MAIN)
  assert.equal(map.get(DIR_MINIMAL), LOCATE_AFTER_RENAME, `冷启动后方向归属没读回来：${textOf([...map])}`)
  assert.equal(map.get(DIR_ISSUE), FAM_WRITE, `冷启动后合并来的方向归属没读回来：${textOf([...map])}`)
  assert.equal(map.get(DIR_READLINE), FAM_READ, `冷启动后读取文件的方向归属没读回来：${textOf([...map])}`)
})

check('0.7 冷启动后：改名前/合并前的对象步已解析到当前族，且每一步带 direction', () => {
  const renamedShow = MAIN.call('engram_object', { action: 'show', object: objRenamedBefore })
  const renamedSteps = flattenSteps(renamedShow.chains[0].steps)
  assert.equal(renamedSteps.length, 2, `改名前对象应有 2 步：${textOf(renamedSteps)}`)
  assert.equal(renamedSteps[0].family, LOCATE_AFTER_RENAME, `第 1 步没解析到改名后的族：${textOf(renamedSteps[0])}`)
  assert.equal(renamedSteps[0].direction, DIR_MINIMAL)
  assert.equal(renamedSteps[1].family, LOCATE_AFTER_RENAME, `第 2 步没解析到改名后的族：${textOf(renamedSteps[1])}`)
  assert.equal(renamedSteps[1].direction, DIR_LOG)

  const mergedShow = MAIN.call('engram_object', { action: 'show', object: objMergedBefore })
  const mergedSteps = flattenSteps(mergedShow.chains[0].steps)
  assert.equal(mergedSteps[0].family, FAM_WRITE, `合并前对象步没解析到目标族：${textOf(mergedSteps[0])}`)
  assert.equal(mergedSteps[0].direction, DIR_ISSUE)

  const raw = readObjects(MAIN.dir)
  const registry = readFamilyRegistry(MAIN.dir)
  for (const obj of raw) {
    const view = objectView(obj, registry)
    const steps = view.chains.flatMap((chain) => flattenSteps(chain.steps))
    assert.ok(steps.length > 0, `对象 ${obj.id} 没有步骤`)
    for (const step of steps) {
      assert.ok(typeof step.direction === 'string' && step.direction !== '', `objectView 的步骤缺 direction：${textOf(step)}`)
      assert.ok(typeof step.family === 'string' && step.family !== '', `objectView 的步骤缺 family：${textOf(step)}`)
    }
  }
})

check('0.8 冷启动后全库行自洽：family 非空、context 是数组、无跨族方向', () => {
  const map = directionFamiliesOf(MAIN)
  for (const row of rowsOf(MAIN)) assertRowSane(row, map, `行 ${row.id}`)
  assert.deepEqual(crossFamilyProblems(MAIN), [], `冷启动后就有跨族方向：${textOf(crossFamilyProblems(MAIN))}`)
})

/* ================================================================== */
/* 1. 记录（冷启动后，用旧库里合并来的方向）                           */
/* ================================================================== */

check('1.1 engram_record：定位缺陷 + 最小复现（改名前登记的方向）仍可用', () => {
  const out = MAIN.call('engram_record', {
    intent: '冷启动后按最小复现定位第三处差异',
    action: '按最小复现定位第三处动画页差异',
    outcome: 'success',
    family: LOCATE_AFTER_RENAME,
    context: [DIR_MINIMAL],
    taskId: 'b7-after-cold-1',
  })
  assert.equal(typeof out.id, 'string', `按当前族记录失败：${textOf(out)}`)
  const row = rowsOf(MAIN).find((item) => item.id === out.id)
  assert.equal(row.family, LOCATE_AFTER_RENAME)
  assert.deepEqual(row.context, [DIR_MINIMAL])
})

check('1.2 engram_record：写断言 + 独立签发（合并进来的方向）仍可用', () => {
  const out = MAIN.call('engram_record', {
    intent: '冷启动后按独立签发核对第二版发布包',
    action: '按独立签发核对第二版发布包并留签发记录',
    outcome: 'success',
    family: FAM_WRITE,
    context: [DIR_ISSUE],
    taskId: 'b7-after-cold-2',
  })
  assert.equal(typeof out.id, 'string', `合并来的方向不能用：${textOf(out)}`)
  const row = rowsOf(MAIN).find((item) => item.id === out.id)
  assert.equal(row.family, FAM_WRITE)
  assert.deepEqual(row.context, [DIR_ISSUE])
})

check('1.3 记录后仍无跨族方向；行数 = 15 + 2', () => {
  assert.equal(rowsOf(MAIN).length, 17, `应有 17 条：${rowsOf(MAIN).length}`)
  assert.deepEqual(crossFamilyProblems(MAIN), [], `记录后出现跨族方向：${textOf(crossFamilyProblems(MAIN))}`)
})

/* ================================================================== */
/* 2. 召回：两分支候选契约 + 旧名召回报错                               */
/* ================================================================== */

check('2.1 engram_recall({family:写断言})：>8 未给 intent → 最近倒序，候选带 family/context/tags/lastSeenAt', () => {
  const out = MAIN.call('engram_recall', { family: FAM_WRITE, limit: 8 })
  const rows = rowsOf(MAIN).filter((row) => row.family === FAM_WRITE)
  assert.equal(out.mode, 'family', `应走按族模式：${textOf(out).slice(0, 120)}`)
  assert.equal(out.count, rows.length, `写断言应有 ${rows.length} 条，实际 ${out.count}`)
  assert.match(String(out.note || ''), /最近使用倒序/u, `>8 未给 intent 时应说明最近倒序：${out.note}`)
  assert.equal(out.candidates.length, 8, `limit:8 应给 8 条：${out.candidates.length}`)
  const map = directionFamiliesOf(MAIN)
  const rowsById = new Map(rowsOf(MAIN).map((row) => [row.id, row]))
  for (const candidate of out.candidates) assertCandidateSane(candidate, FAM_WRITE, map, rowsById, 'recent 分支')
})

check('2.2 engram_recall({family,intent})：>8 走相似度排序，候选同一套契约', () => {
  const out = MAIN.call('engram_recall', { family: FAM_WRITE, intent: '按契约断言核对动画页差异', limit: 8 })
  assert.match(String(out.note || ''), /按相似度排/u, `>8 给 intent 时应说明按相似度排：${out.note}`)
  assert.equal(out.candidates.length, 8, `排序分支 limit:8 应给 8 条：${out.candidates.length}`)
  const map = directionFamiliesOf(MAIN)
  const rowsById = new Map(rowsOf(MAIN).map((row) => [row.id, row]))
  for (const candidate of out.candidates) assertCandidateSane(candidate, FAM_WRITE, map, rowsById, 'rank 分支')
})

check('2.3 engram_recall({family:定位缺陷})：count 与行一致，候选方向都属该族', () => {
  const out = MAIN.call('engram_recall', { family: LOCATE_AFTER_RENAME, limit: 8 })
  const rows = rowsOf(MAIN).filter((row) => row.family === LOCATE_AFTER_RENAME)
  assert.equal(out.count, rows.length, `定位缺陷应有 ${rows.length} 条：${out.count}`)
  assert.ok(out.candidates.length > 0, '定位缺陷应有候选')
  const map = directionFamiliesOf(MAIN)
  const rowsById = new Map(rowsOf(MAIN).map((row) => [row.id, row]))
  for (const candidate of out.candidates) assertCandidateSane(candidate, LOCATE_AFTER_RENAME, map, rowsById, '定位缺陷召回')
})

check('2.4 旧名召回：定位问题 / 跑校验 都明确报「没有这个族」并指向当前族', () => {
  for (const [oldName, newName] of [[FAM_LOCATE, LOCATE_AFTER_RENAME], [FAM_SCAN, FAM_WRITE]]) {
    const attempt = MAIN.invoke('engram_recall', { family: oldName })
    assert.equal(attempt.ok, false, `旧族「${oldName}」召回不该成功：${attempt.ok ? textOf(attempt.value) : attempt.message}`)
    assert.match(attempt.message, /没有这个族/u, `旧族「${oldName}」召回错误应明确：${attempt.message}`)
    assert.match(attempt.message, new RegExp(newName, 'u'), `旧族「${oldName}」召回错误应给新族线索：${attempt.message}`)
    assert.ok(attempt.message.length < RECEIPT_LIMIT, `旧族召回错误 ${attempt.message.length} 字符，要求 <${RECEIPT_LIMIT}`)
  }
})

/* ================================================================== */
/* 3. 对象：append / branch 新步带 direction，旧对象解析到当前族        */
/* ================================================================== */

check('3.1 engram_object append：给当前族+方向追加一步，show 三步都带 direction', () => {
  const appended = MAIN.call('engram_object', {
    action: 'append',
    object: objRenamedBefore,
    chainIndex: 1,
    chain: [{ family: LOCATE_AFTER_RENAME, direction: DIR_LOG, note: '换个日志源再回放一次' }],
  })
  assert.equal(appended.chains, 1, `append 到第 1 条链：${textOf(appended)}`)
  const shown = MAIN.call('engram_object', { action: 'show', object: objRenamedBefore })
  const steps = flattenSteps(shown.chains[0].steps)
  assert.equal(steps.length, 3, `append 后应有 3 步：${textOf(steps)}`)
  for (const step of steps) {
    assert.equal(step.family, LOCATE_AFTER_RENAME, `append 后步族不对：${textOf(step)}`)
    assert.ok(typeof step.direction === 'string' && step.direction !== '', `append 后步缺 direction：${textOf(step)}`)
  }
})

check('3.2 engram_object branch：给失败步挂分支，分支步带 direction 且 objectView 同样带', () => {
  const branched = MAIN.call('engram_object', {
    action: 'branch',
    object: objRenamedBefore,
    chainIndex: 1,
    stepPath: [2],
    when: '回放时日志缺时间戳，按时间定位不出来',
    steps: [{ family: LOCATE_AFTER_RENAME, direction: DIR_LOG, note: '改用带时间戳的日志源' }],
  })
  assert.deepEqual(branched.stepPath, [2], `分支应挂在第 2 步：${textOf(branched)}`)
  const shown = MAIN.call('engram_object', { action: 'show', object: objRenamedBefore })
  const failedStep = shown.chains[0].steps[1]
  assert.ok(Array.isArray(failedStep.branches) && failedStep.branches.length === 1, `第 2 步应挂 1 条分支：${textOf(failedStep)}`)
  assert.equal(failedStep.branches[0].steps[0].family, LOCATE_AFTER_RENAME)
  assert.equal(failedStep.branches[0].steps[0].direction, DIR_LOG, `分支步缺 direction：${textOf(failedStep.branches[0])}`)

  const raw = readObjects(MAIN.dir).find((obj) => obj.id === objRenamedBefore)
  const view = objectView(raw, readFamilyRegistry(MAIN.dir))
  const viewSteps = flattenSteps(view.chains[0].steps)
  for (const step of viewSteps) {
    assert.ok(typeof step.direction === 'string' && step.direction !== '', `objectView 分支步缺 direction：${textOf(step)}`)
  }
})

check('3.3 engram_object list：对象族集合是当前族，不含旧名', () => {
  const list = MAIN.call('engram_object', { action: 'list' })
  const families = objectFamiliesOf(list)
  assert.deepEqual(families.sort(), [FAM_WRITE, LOCATE_AFTER_RENAME].sort(), `对象族集合不符：${textOf(families)}`)
  for (const oldName of OLD_NAMES) {
    assert.equal(families.includes(oldName), false, `对象清单出现旧族「${oldName}」：${textOf(families)}`)
  }
})

/* ================================================================== */
/* 4. 第二次改名：定位缺陷 → 定位故障（磁盘上已有 retired 的前提下）     */
/* ================================================================== */

check('4.1 engram_family rename：行全部改挂新族，旧族从 list 消失', () => {
  const before = rowsOf(MAIN).filter((row) => row.family === LOCATE_AFTER_RENAME).length
  const renamed = MAIN.call('engram_family', { action: 'rename', family: LOCATE_AFTER_RENAME, newName: LOCATE_AFTER_SECOND })
  assert.equal(renamed.action, 'rename')
  assert.equal(renamed.target, LOCATE_AFTER_SECOND, `改名目标不符：${textOf(renamed)}`)
  assert.equal(renamed.changed, before, `应有 ${before} 行改挂：${textOf(renamed)}`)
  const families = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.ok(families.includes(LOCATE_AFTER_SECOND), `list 缺新族「${LOCATE_AFTER_SECOND}」：${textOf(families)}`)
  assert.equal(families.includes(LOCATE_AFTER_RENAME), false, `list 仍出现旧族「${LOCATE_AFTER_RENAME}」：${textOf(families)}`)
  assert.equal(rowsOf(MAIN).some((row) => row.family === LOCATE_AFTER_RENAME), false, 'store 里仍有旧族行')
  assert.equal(rowsOf(MAIN).filter((row) => row.family === LOCATE_AFTER_SECOND).length, before, `新族行数应等于旧族行数 ${before}`)
})

check('4.2 方向归属三处视图同步迁移：registrySnapshot / tagRegistryView / tagCatalog', () => {
  const snapshotMap = directionFamiliesOf(MAIN)
  assert.equal(snapshotMap.get(DIR_MINIMAL), LOCATE_AFTER_SECOND, `registrySnapshot 没迁移：${textOf([...snapshotMap])}`)
  assert.equal(snapshotMap.get(DIR_LOG), LOCATE_AFTER_SECOND, `registrySnapshot 没迁移：${textOf([...snapshotMap])}`)
  assert.equal([...snapshotMap.values()].includes(LOCATE_AFTER_RENAME), false, `方向归属里仍有旧族：${textOf([...snapshotMap])}`)

  const view = tagRegistryView(readStore(MAIN.dir), { dataDir: MAIN.dir })
  const viewMap = new Map((view.groups.direction || []).map((item) => [item.name, item.family]))
  assert.equal(viewMap.get(DIR_MINIMAL), LOCATE_AFTER_SECOND, `tagRegistryView 没迁移：${textOf([...viewMap])}`)
  assert.equal(viewMap.get(DIR_LOG), LOCATE_AFTER_SECOND, `tagRegistryView 没迁移：${textOf([...viewMap])}`)

  const catalog = tagCatalog(readStore(MAIN.dir), { dataDir: MAIN.dir, limit: 200 })
  const dirEntries = catalog.filter((item) => item.facet === 'direction')
  assert.ok(dirEntries.length >= 6, `tagCatalog 方向条目应 ≥6：${textOf(dirEntries)}`)
  for (const item of dirEntries) {
    assert.equal(typeof item.family, 'string', `tagCatalog 方向条目「${item.name}」缺 family：${textOf(item)}`)
    assert.ok(item.family !== '', `tagCatalog 方向条目「${item.name}」family 为空：${textOf(item)}`)
    assert.notEqual(item.family, LOCATE_AFTER_RENAME, `tagCatalog 方向条目「${item.name}」仍挂旧族：${textOf(item)}`)
  }
  assert.equal(new Map(dirEntries.map((item) => [item.name, item.family])).get(DIR_MINIMAL), LOCATE_AFTER_SECOND, `tagCatalog 的 最小复现 归属不对：${textOf(dirEntries)}`)
})

check('4.3 第二次改名后对象步解析：改名前/append/branch 的步都指向 定位故障', () => {
  const shown = MAIN.call('engram_object', { action: 'show', object: objRenamedBefore })
  const steps = flattenSteps(shown.chains[0].steps)
  assert.equal(steps.length, 4, `应摊平出 4 步（3 主干 + 1 分支）：${textOf(steps)}`)
  for (const step of steps) {
    assert.equal(step.family, LOCATE_AFTER_SECOND, `对象步没解析到新族：${textOf(step)}`)
    assert.ok(typeof step.direction === 'string' && step.direction !== '', `对象步缺 direction：${textOf(step)}`)
  }
  const text = textOf(shown)
  for (const oldName of [LOCATE_AFTER_RENAME, FAM_LOCATE]) {
    assert.equal(text.includes(oldName), false, `show 仍输出旧族名「${oldName}」：${text}`)
  }
  const raw = readObjects(MAIN.dir).find((obj) => obj.id === objRenamedBefore)
  const view = objectView(raw, readFamilyRegistry(MAIN.dir))
  assert.equal(flattenSteps(view.chains[0].steps)[0].family, LOCATE_AFTER_SECOND, 'objectView 没解析到新族')
})

check('4.4 再次召回：定位故障 的 count/候选与新行一致', () => {
  const out = MAIN.call('engram_recall', { family: LOCATE_AFTER_SECOND })
  const rows = rowsOf(MAIN).filter((row) => row.family === LOCATE_AFTER_SECOND)
  assert.equal(out.count, rows.length, `定位故障应有 ${rows.length} 条：${out.count}`)
  const map = directionFamiliesOf(MAIN)
  const rowsById = new Map(rowsOf(MAIN).map((row) => [row.id, row]))
  for (const candidate of out.candidates) assertCandidateSane(candidate, LOCATE_AFTER_SECOND, map, rowsById, '再次召回')
  const oldRecall = MAIN.invoke('engram_recall', { family: LOCATE_AFTER_RENAME })
  assert.equal(oldRecall.ok, false, '旧族「定位缺陷」召回不该成功')
  assert.match(oldRecall.message, /没有这个族/u, `旧族召回错误应明确：${oldRecall.message}`)
  assert.match(oldRecall.message, new RegExp(LOCATE_AFTER_SECOND, 'u'), `旧族召回错误应给新族线索：${oldRecall.message}`)
})

check('4.5 记旧名（无方向）：拒记或并入新族，不得复活旧族', () => {
  const idsBefore = new Set(rowsOf(MAIN).map((row) => row.id))
  const attempt = MAIN.invoke('engram_record', {
    intent: '第二次改名后用旧族名重记',
    action: '用旧族名整理第五处动画页差异清单',
    outcome: 'success',
    family: LOCATE_AFTER_RENAME,
  })
  assertRetiredNameNotRevived(MAIN, attempt, LOCATE_AFTER_RENAME, LOCATE_AFTER_SECOND, idsBefore, '第二次改名后 engram_record 旧族名')
  if (attempt.ok === true && attempt.value.skipped === true) {
    const text = textOf(attempt.value)
    assert.match(String(attempt.value.reason || ''), new RegExp(LOCATE_AFTER_RENAME, 'u'), `拒记原因应点名旧族：${text}`)
    assert.match(text, new RegExp(`${LOCATE_AFTER_SECOND}|改名|engram_family|没有这个族|不存在|未登记`, 'u'), `拒记原因应指向新族/入口：${text}`)
  }
})

check('4.6 记旧名 + 旧方向：方向错配按旧名先拒，文案点出方向与归属族', () => {
  const idsBefore = new Set(rowsOf(MAIN).map((row) => row.id))
  const attempt = MAIN.invoke('engram_record', {
    intent: '第二次改名后用旧族名带方向重记',
    action: '按最小复现定位第六处动画页差异',
    outcome: 'success',
    family: LOCATE_AFTER_RENAME,
    context: [DIR_MINIMAL],
  })
  assert.equal(attempt.ok, true, `应走拒记回执而不是抛错：${attempt.ok ? textOf(attempt.value) : attempt.message}`)
  assert.equal(attempt.value.skipped, true, `旧族名+旧方向不该被接受：${textOf(attempt.value)}`)
  const text = textOf(attempt.value)
  assert.match(text, new RegExp(DIR_MINIMAL, 'u'), `拒记文案应点名方向：${text}`)
  assert.match(text, new RegExp(LOCATE_AFTER_SECOND, 'u'), `拒记文案应给出方向真实归属族：${text}`)
  assert.ok(String(attempt.value.suggestion || '').length > 0, '拒记回执应有 suggestion')
  assert.equal(rowsOf(MAIN).length, idsBefore.size, '被拒的记录不该落库')
})

check('4.7 旧名建对象：解析到新族或拒绝，不重建旧族；对象步不得解析到旧族', () => {
  const before = MAIN.call('engram_object', { action: 'list' }).count
  const attempt = MAIN.invoke('engram_object', { action: 'create', object: '旧族名幽灵对象', chain: [{ family: LOCATE_AFTER_RENAME }] })
  if (attempt.ok === true) {
    const shown = MAIN.call('engram_object', { action: 'show', object: attempt.value.id })
    const steps = flattenSteps(shown.chains.flatMap((chain) => chain.steps))
    assert.deepEqual(steps.map((step) => step.family), [LOCATE_AFTER_SECOND], `旧名对象步应解析到新族：${textOf(steps)}`)
  } else {
    assert.match(attempt.message, new RegExp(`${LOCATE_AFTER_SECOND}|没有这个族|改名|engram_family`, 'u'), `拒绝文案没指向新族/入口：${attempt.message}`)
  }
  const objectFamilies = objectFamiliesOf(MAIN.call('engram_object', { action: 'list' }))
  assert.equal(objectFamilies.includes(LOCATE_AFTER_RENAME), false, `对象清单出现旧族：${textOf(objectFamilies)}`)
  assert.equal(familyNamesOf(MAIN.call('engram_family', { action: 'list' })).includes(LOCATE_AFTER_RENAME), false, '旧名被对象入口重新登记成族')
  assert.ok(MAIN.call('engram_object', { action: 'list' }).count >= before, '对象清单计数不该倒退')
})

check('4.8 记新名：定位故障 + 最小复现 记录成功，行落在新族', () => {
  const out = MAIN.call('engram_record', {
    intent: '第二次改名后按新族名记',
    action: '按最小复现定位第七处动画页差异',
    outcome: 'success',
    family: LOCATE_AFTER_SECOND,
    context: [DIR_MINIMAL],
    taskId: 'b7-after-rename-2',
  })
  assert.equal(typeof out.id, 'string', `按新族名记录失败：${textOf(out)}`)
  const row = rowsOf(MAIN).find((item) => item.id === out.id)
  assert.equal(row.family, LOCATE_AFTER_SECOND)
  assert.deepEqual(row.context, [DIR_MINIMAL])
})

check('4.9 改名后族清单：旧名全不出现、id 两两不同、无跨族方向', () => {
  const list = MAIN.call('engram_family', { action: 'list' })
  const families = familyNamesOf(list)
  for (const oldName of [FAM_LOCATE, FAM_SCAN, LOCATE_AFTER_RENAME]) {
    assert.equal(families.includes(oldName), false, `list 仍出现旧族「${oldName}」：${textOf(families)}`)
  }
  const ids = (list.families || []).map((item) => item.id).filter((id) => typeof id === 'string' && id !== '')
  assert.equal(new Set(ids).size, ids.length, `engram_family list 的 id 出现重复：${textOf((list.families || []).map((item) => [item.family, item.id]))}`)
  assert.deepEqual(crossFamilyProblems(MAIN), [], `改名后出现跨族方向：${textOf(crossFamilyProblems(MAIN))}`)
})

/* ================================================================== */
/* 5. 旧名写入口：create / assign 不得把旧族复活成幽灵族               */
/* ================================================================== */

/** 一个「已经改过名、磁盘上有 retired」的小库（与 main 隔离，便于独立判缺陷）。 */
function seedRenamedLib(label, prefix) {
  const lib = makeLib(label, prefix)
  lib.call('engram_family', { action: 'create', family: '定位问题' })
  const seed = lib.call('engram_record', {
    intent: '按最小复现定位差异',
    action: '按最小复现定位第一处动画页差异',
    outcome: 'success',
    family: '定位问题',
  })
  lib.call('engram_type', { action: 'label', id: seed.id, labels: ['最小复现'], facet: 'direction', family: '定位问题' })
  const renamed = lib.call('engram_family', { action: 'rename', family: '定位问题', newName: '定位缺陷' })
  assert.equal(renamed.target, '定位缺陷', `${label}：夹具改名失败：${textOf(renamed)}`)
  return { lib, oldName: '定位问题', newName: '定位缺陷', rowId: seed.id }
}

check('5.1 engram_family create 旧名：不得重新登记成幽灵族（list 不得出现旧名）', () => {
  const fixture = seedRenamedLib('oldname-create', 'engram-038-r7-b7-oldname-create-')
  const attempt = fixture.lib.invoke('engram_family', { action: 'create', family: fixture.oldName })
  const listAfter = fixture.lib.call('engram_family', { action: 'list' })
  const namesAfter = familyNamesOf(listAfter)
  assert.equal(
    namesAfter.includes(fixture.oldName),
    false,
    `改名后旧族名「${fixture.oldName}」被 engram_family create 重新登记成幽灵族：list=${textOf(listAfter.families)}；回执=${attempt.ok ? textOf(attempt.value) : attempt.message}。预期：拒收，或明确「已并入 ${fixture.newName}」（created:false），旧名不得进族清单`,
  )
  if (attempt.ok === true) {
    assert.equal(attempt.value.created, false, `旧族名「${fixture.oldName}」create 不该报 created:true：${textOf(attempt.value)}`)
  }
})

check('5.2 engram_family assign 到旧名：不得把行搬回旧族（旧名应解析到新族）', () => {
  const fixture = seedRenamedLib('oldname-assign', 'engram-038-r7-b7-oldname-assign-')
  const attempt = fixture.lib.invoke('engram_family', { action: 'assign', family: fixture.oldName, ids: [fixture.rowId] })
  const rows = rowsOf(fixture.lib)
  const ghosts = rows.filter((row) => row.family === fixture.oldName)
  assert.deepEqual(
    ghosts.map((row) => row.id),
    [],
    `用旧族名「${fixture.oldName}」assign 后经验被搬进幽灵旧族：${textOf(ghosts.map((row) => ({ id: row.id, family: row.family, context: row.context })))}；回执=${attempt.ok ? textOf(attempt.value) : attempt.message}。预期：按新族「${fixture.newName}」处理，或明确拒绝`,
  )
  const listNames = familyNamesOf(fixture.lib.call('engram_family', { action: 'list' }))
  assert.equal(listNames.includes(fixture.oldName), false, `assign 后旧族名「${fixture.oldName}」出现在族清单：${textOf(listNames)}`)
})

/* ================================================================== */
/* 6. 并发近似：rename 后连续用旧名/新名交错 record / object            */
/* ================================================================== */

const CONCURRENT_OBJECTS = []

check('6.1 交错 record（旧名/新名交替，共 8 次）：没有一条落进旧族', () => {
  const idsBefore = new Set(rowsOf(MAIN).map((row) => row.id))
  const attempts = []
  for (let index = 0; index < 8; index += 1) {
    const useOldName = index % 2 === 0
    attempts.push(MAIN.invoke('engram_record', {
      intent: `并发近似第${index + 1}次按${useOldName ? '旧名' : '新名'}记录`,
      action: `按最小复现核对第${index + 1}批动画页差异并留证`,
      outcome: 'success',
      family: useOldName ? LOCATE_AFTER_RENAME : LOCATE_AFTER_SECOND,
      ...(useOldName ? {} : { context: [DIR_MINIMAL] }),
      taskId: `b7-concurrent-record-${index}`,
    }))
  }
  const rowsAfter = rowsOf(MAIN)
  const added = rowsAfter.filter((row) => !idsBefore.has(row.id))
  const ghosts = added.filter((row) => row.family === LOCATE_AFTER_RENAME)
  assert.deepEqual(ghosts.map((row) => ({ id: row.id, family: row.family })), [], `并发近似里旧族名落成了幽灵族行：${textOf(ghosts.map((row) => row.id))}`)
  for (const row of added) {
    assert.equal(row.family, LOCATE_AFTER_SECOND, `交错记录应全部落新族，实际落「${row.family}」：${textOf({ id: row.id })}`)
  }
  for (const attempt of attempts) {
    if (attempt.ok === true) continue
    assert.match(attempt.message, new RegExp(`${LOCATE_AFTER_SECOND}|改名|没有这个族|不存在|未登记`, 'u'), `拒收文案没指向新族：${attempt.message}`)
  }
})

check('6.2 交错 object create（旧名/新名交替，共 4 次）：步都解析到新族', () => {
  for (let index = 0; index < 4; index += 1) {
    const useOldName = index % 2 === 0
    const attempt = MAIN.invoke('engram_object', {
      action: 'create',
      object: `并发近似对象-${index + 1}`,
      chain: [{ family: useOldName ? LOCATE_AFTER_RENAME : LOCATE_AFTER_SECOND, direction: DIR_MINIMAL, note: `第${index + 1}次` }],
    })
    if (attempt.ok === false) {
      assert.match(attempt.message, new RegExp(`${LOCATE_AFTER_SECOND}|没有这个族|改名|engram_family`, 'u'), `拒绝文案没指向新族：${attempt.message}`)
      continue
    }
    CONCURRENT_OBJECTS.push(attempt.value.id)
    const shown = MAIN.call('engram_object', { action: 'show', object: attempt.value.id })
    const steps = flattenSteps(shown.chains[0].steps)
    assert.deepEqual(steps.map((step) => step.family), [LOCATE_AFTER_SECOND], `交错建对象的步没解析到新族：${textOf(steps)}`)
    assert.equal(steps[0].direction, DIR_MINIMAL, `交错建对象的步缺 direction：${textOf(steps[0])}`)
  }
})

check('6.3 并发终态自洽：无幽灵族行、无幽灵族清单、注册表无旧名 entry、无跨族方向', () => {
  assert.equal(rowsOf(MAIN).some((row) => row.family === LOCATE_AFTER_RENAME), false, 'store 里有幽灵旧族行')
  const familyList = MAIN.call('engram_family', { action: 'list' })
  const familyNames = familyNamesOf(familyList)
  for (const oldName of [FAM_LOCATE, FAM_SCAN, LOCATE_AFTER_RENAME]) {
    assert.equal(familyNames.includes(oldName), false, `族清单出现旧名「${oldName}」：${textOf(familyNames)}`)
  }
  assert.deepEqual(registryGhostProblems(MAIN, [FAM_LOCATE, FAM_SCAN, LOCATE_AFTER_RENAME]), [], `族注册表里出现旧名条目：${textOf(registryGhostProblems(MAIN, [FAM_LOCATE, FAM_SCAN, LOCATE_AFTER_RENAME]))}`)
  assert.deepEqual(crossFamilyProblems(MAIN), [], `并发近似后出现跨族方向：${textOf(crossFamilyProblems(MAIN))}`)
  const familyIds = (familyList.families || []).map((item) => item.id).filter((id) => typeof id === 'string' && id !== '')
  assert.equal(new Set(familyIds).size, familyIds.length, `族清单 id 重复：${textOf((familyList.families || []).map((item) => [item.family, item.id]))}`)
})

check('6.4 分片/manifest 与行一致：每族桶计数 = 行数，桶名都是现存族，旧名读不到', () => {
  const manifest = readManifest(MAIN.dir)
  assert.ok(manifest !== null && Array.isArray(manifest.buckets), 'manifest 缺 buckets')
  const rows = rowsOf(MAIN)
  const rowCount = new Map()
  for (const row of rows) rowCount.set(row.family, (rowCount.get(row.family) || 0) + 1)
  const bucketCount = new Map()
  for (const bucket of manifest.buckets) {
    const name = String(bucket.family === undefined || bucket.family === null ? '' : bucket.family)
    if (name === '') continue
    bucketCount.set(name, (bucketCount.get(name) || 0) + Number(bucket.count || 0))
  }
  const families = new Set(familyNamesOf(MAIN.call('engram_family', { action: 'list' })))
  for (const [family, count] of rowCount) {
    assert.equal(bucketCount.get(family), count, `族「${family}」的 manifest 桶计数 ${bucketCount.get(family)} ≠ 行数 ${count}`)
  }
  for (const [family, count] of bucketCount) {
    assert.ok(families.has(family) || family === '未分族', `manifest 桶「${family}」不是现存族（幽灵桶）：${count} 行`)
    for (const oldName of [FAM_LOCATE, FAM_SCAN, LOCATE_AFTER_RENAME]) {
      assert.notEqual(family, oldName, `manifest 桶名仍是旧族「${oldName}」`)
    }
  }
  for (const oldName of [FAM_LOCATE, FAM_SCAN, LOCATE_AFTER_RENAME]) {
    assert.throws(() => readFamilyByName(MAIN.dir, oldName), /没有这个族/u, `旧族「${oldName}」仍能按族读到分片（幽灵族）`)
  }
  const newBucket = readFamilyByName(MAIN.dir, LOCATE_AFTER_SECOND)
  assert.equal(newBucket.length, rowCount.get(LOCATE_AFTER_SECOND), `新族分片行数 ${newBucket.length} ≠ 行数 ${rowCount.get(LOCATE_AFTER_SECOND)}`)
})

/* ================================================================== */
/* 7. 反例矩阵（全部应被拒且提示可操作；拒收不落库）                    */
/* ================================================================== */

const NONSTRING_FAMILIES = [42, [FAM_WRITE], { name: FAM_WRITE }]

check('7.1 未登记方向：engram_object 拒绝并指路 engram_type label，不建对象', () => {
  const countBefore = MAIN.call('engram_object', { action: 'list' }).count
  for (const direction of ['现场断言', '临时方向']) {
    const attempt = MAIN.invoke('engram_object', { action: 'create', object: `未登记方向对象-${direction}`, chain: [{ family: FAM_WRITE, direction }] })
    assert.equal(attempt.ok, false, `未登记方向「${direction}」不该通过：${textOf(attempt.value)}`)
    assert.match(attempt.message, /已登记的方向标签/u, `错误应说明方向须已登记：${attempt.message}`)
    assert.match(attempt.message, /engram_type label/u, `错误应指路登记入口：${attempt.message}`)
    assert.doesNotMatch(attempt.message, BARE_ERROR_RE, `不该是裸错误：${attempt.message}`)
  }
  assert.equal(MAIN.call('engram_object', { action: 'list' }).count, countBefore, '被拒对象不该落库')
})

check('7.2 跨族方向：object 抛错、record 拒记、label 拒收，文案点出方向与两族', () => {
  const objectAttempt = MAIN.invoke('engram_object', { action: 'create', object: '跨族方向对象', chain: [{ family: FAM_WRITE, direction: DIR_MINIMAL }] })
  assert.equal(objectAttempt.ok, false, `跨族方向不该通过：${textOf(objectAttempt.value)}`)
  assert.match(objectAttempt.message, new RegExp(DIR_MINIMAL, 'u'), `对象错误应点名方向：${objectAttempt.message}`)
  assert.match(objectAttempt.message, new RegExp(LOCATE_AFTER_SECOND, 'u'), `对象错误应点名归属族：${objectAttempt.message}`)
  assert.match(objectAttempt.message, new RegExp(FAM_WRITE, 'u'), `对象错误应点名目标族：${objectAttempt.message}`)

  const recordAttempt = MAIN.invoke('engram_record', {
    intent: '跨族方向重记',
    action: '按最小复现核对第八处动画页差异',
    outcome: 'success',
    family: FAM_WRITE,
    context: [DIR_MINIMAL],
  })
  assert.equal(recordAttempt.ok, true, `跨族方向记录应走拒记回执：${recordAttempt.ok ? textOf(recordAttempt.value) : recordAttempt.message}`)
  assert.equal(recordAttempt.value.skipped, true, `跨族方向不该被接受：${textOf(recordAttempt.value)}`)
  const recordText = textOf(recordAttempt.value)
  assert.match(recordText, new RegExp(DIR_MINIMAL, 'u'), `拒记文案应点名方向：${recordText}`)
  assert.match(recordText, new RegExp(LOCATE_AFTER_SECOND, 'u'), `拒记文案应点名归属族：${recordText}`)
  assert.match(recordText, new RegExp(FAM_WRITE, 'u'), `拒记文案应点名目标族：${recordText}`)
  assert.ok(String(recordAttempt.value.suggestion || '').length > 0, '拒记回执应有 suggestion')

  const labelRow = rowsOf(MAIN).find((row) => row.family === FAM_WRITE)
  const labelAttempt = MAIN.invoke('engram_type', { action: 'label', id: labelRow.id, labels: [DIR_MINIMAL] })
  assert.equal(labelAttempt.ok, false, `跨族方向标签不该被写到行上：${textOf(labelAttempt.value)}`)
  assert.match(labelAttempt.message, new RegExp(DIR_MINIMAL, 'u'), `标签错误应点名方向：${labelAttempt.message}`)
  assert.match(labelAttempt.message, new RegExp(LOCATE_AFTER_SECOND, 'u'), `标签错误应点名归属族：${labelAttempt.message}`)
  assert.match(labelAttempt.message, new RegExp(FAM_WRITE, 'u'), `标签错误应点名行的族：${labelAttempt.message}`)
})

check('7.3 泛词族名：create 与 record 都拒，并给「具体动作」例子', () => {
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

check('7.4 裸命令：engram_record 拒记并指路 engram_object', () => {
  const attempt = MAIN.invoke('engram_record', { intent: '看看仓库状态', action: 'git status', outcome: 'success' })
  assert.equal(attempt.ok, true, `裸命令应走拒记回执：${attempt.ok ? textOf(attempt.value) : attempt.message}`)
  assert.equal(attempt.value.skipped, true, `裸命令不该被记成经验：${textOf(attempt.value)}`)
  assert.match(String(attempt.value.reason || ''), /通用单步/u, `拒记原因应说明通用单步：${textOf(attempt.value)}`)
  assert.match(String(attempt.value.suggestion || ''), /engram_object/u, `拒记建议应指路 engram_object：${textOf(attempt.value)}`)
})

check('7.5 裸单文件：engram_record 拒记并指路 engram_object', () => {
  const attempt = MAIN.invoke('engram_record', { intent: '改一个文件', action: '修改 kernel/store.js', outcome: 'success' })
  assert.equal(attempt.ok, true, `裸单文件应走拒记回执：${attempt.ok ? textOf(attempt.value) : attempt.message}`)
  assert.equal(attempt.value.skipped, true, `裸单文件不该被记成经验：${textOf(attempt.value)}`)
  assert.match(String(attempt.value.reason || ''), /单文件/u, `拒记原因应说明单文件无技法：${textOf(attempt.value)}`)
  assert.match(String(attempt.value.suggestion || ''), /engram_object/u, `拒记建议应指路 engram_object：${textOf(attempt.value)}`)
})

check('7.6 非字符串族名：create/record/object/recall 都可读拒绝，不改族不改行', () => {
  const rowsBefore = rowsOf(MAIN).length
  const familiesBefore = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  for (const bad of NONSTRING_FAMILIES) {
    const created = MAIN.invoke('engram_family', { action: 'create', family: bad })
    assert.equal(created.ok, false, `非字符串族名 ${textOf(bad)} 不该建族：${textOf(created.value)}`)
    assert.match(created.message, /族名/u, `create 错误应含「族名」：${created.message}`)
    assert.match(created.message, /字符串/u, `create 错误应含「字符串」：${created.message}`)
    assert.doesNotMatch(created.message, BARE_ERROR_RE, `create 不该是裸错误：${created.message}`)

    const recorded = MAIN.invoke('engram_record', { intent: `非字符串族名 ${textOf(bad)}`, action: '按契约断言核对第九处动画页差异', outcome: 'success', family: bad })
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
  assert.equal(rowsOf(MAIN).length, rowsBefore, '非字符串族名不该新增经验行')
  assert.deepEqual(familyNamesOf(MAIN.call('engram_family', { action: 'list' })), familiesBefore, '非字符串族名不该改动族清单')
})

check('7.7 不可见族名：BOM / 零宽空格在 create/record/object 都被拒，不登记新族', () => {
  const familiesBefore = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  const rowsBefore = rowsOf(MAIN).length
  for (const bad of ['写\ufeff断言', '写\u200b断言']) {
    const created = MAIN.invoke('engram_family', { action: 'create', family: bad })
    assert.equal(created.ok, false, `不可见族名 ${textOf(bad)} 不该建族：${textOf(created.value)}`)
    assert.match(created.message, /不可见|零宽/u, `错误应说明不可见字符：${created.message}`)

    const recorded = MAIN.invoke('engram_record', { intent: '不可见族名重记', action: '按契约断言核对第十处动画页差异', outcome: 'success', family: bad })
    assert.equal(recorded.ok, true, `不可见族名记录应走拒记回执：${recorded.ok ? textOf(recorded.value) : recorded.message}`)
    assert.equal(recorded.value.skipped, true, `不可见族名不该落库：${textOf(recorded.value)}`)
    assert.match(String(recorded.value.reason || ''), /不可见|零宽/u, `拒记原因应说明不可见字符：${textOf(recorded.value)}`)

    const objectAttempt = MAIN.invoke('engram_object', { action: 'create', object: '不可见族名对象', chain: [{ family: bad }] })
    assert.equal(objectAttempt.ok, false, `不可见族名不该建对象：${textOf(objectAttempt.value)}`)
    assert.match(objectAttempt.message, /不可见|零宽/u, `对象错误应说明不可见字符：${objectAttempt.message}`)
  }
  assert.deepEqual(familyNamesOf(MAIN.call('engram_family', { action: 'list' })), familiesBefore, '不可见族名不该新增族')
  assert.equal(rowsOf(MAIN).length, rowsBefore, '不可见族名不该新增经验行')
})

check('7.8 坏词表改族：rename/merge 明确拒收，族与方向不漂移', () => {
  const lib = makeLib('bad-wordlist', 'engram-038-r7-b7-badword-')
  lib.call('engram_family', { action: 'create', family: '写断言' })
  const seed = lib.call('engram_record', { intent: '坏词表夹具铺底', action: '按契约断言核对动画页差异', outcome: 'success', family: '写断言' })
  lib.call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言'], facet: 'direction', family: '写断言' })
  const familiesBefore = familyNamesOf(lib.call('engram_family', { action: 'list' }))
  const rowsBefore = rowsOf(lib).map((row) => ({ id: row.id, family: row.family, context: row.context }))
  const directionsBefore = directionFamiliesOf(lib)
  assert.deepEqual([...directionsBefore], [[DIR_CONTRACT, '写断言']], `夹具方向归属不对：${textOf([...directionsBefore])}`)
  const wordlist = path.join(lib.dir, 'tag-registry.json')
  assert.equal(fs.existsSync(wordlist), true, '夹具应已生成 tag-registry.json')
  const wordlistText = fs.readFileSync(wordlist, 'utf8')
  fs.rmSync(wordlist, { force: true })
  fs.mkdirSync(wordlist)

  for (const action of ['rename', 'merge']) {
    const args = action === 'rename'
      ? { action, family: '写断言', newName: '写契约' }
      : { action, names: ['写断言'], newName: '写契约' }
    const attempt = lib.invoke('engram_family', args)
    assert.equal(attempt.ok, false, `${action} 在坏词表上不该成功：${textOf(attempt.value)}`)
    assert.match(attempt.message, /词表不可读/u, `${action} 错误应说明词表不可读：${attempt.message}`)
    assert.match(attempt.message, /先修复词表/u, `${action} 错误应给出可操作指引：${attempt.message}`)
    assert.match(attempt.message, /改族/u, `${action} 错误应说明为什么不能改族：${attempt.message}`)
    assert.doesNotMatch(attempt.message, BARE_ERROR_RE, `${action} 不该是裸错误：${attempt.message}`)
    assert.ok(attempt.message.length < RECEIPT_LIMIT, `${action} 错误 ${attempt.message.length} 字符，要求 <${RECEIPT_LIMIT}`)
  }
  assert.deepEqual(familyNamesOf(lib.call('engram_family', { action: 'list' })), familiesBefore, '坏词表改族失败后族清单不该漂移')
  assert.equal(familyNamesOf(lib.call('engram_family', { action: 'list' })).includes('写契约'), false, '被拒的目标族不该出现')
  assert.deepEqual(rowsOf(lib).map((row) => ({ id: row.id, family: row.family, context: row.context })), rowsBefore, '坏词表改族失败后经验行不该被改写')
  // 词表不可读期间方向读不到是预期降级（回执已告警）；恢复词表后归属必须原样回来，证明拒收没有写坏任何东西。
  fs.rmdirSync(wordlist)
  fs.writeFileSync(wordlist, wordlistText, 'utf8')
  const directionsAfter = directionFamiliesOf(lib)
  assert.deepEqual([...directionsAfter], [...directionsBefore], '恢复词表后方向归属与拒收前不一致（拒收时写坏了词表）')
})

/* ================================================================== */
/* 8. 幂等：同 rename 两次、同 merge 两次、同 create 两次              */
/* ================================================================== */

function captureState() {
  return {
    rows: rowsOf(MAIN).map((row) => ({ id: row.id, family: row.family, context: row.context, hits: row.hits, lastSeenAt: row.lastSeenAt, outcome: row.outcome })),
    families: JSON.parse(textOf(MAIN.call('engram_family', { action: 'list' }).families)),
    directions: JSON.parse(textOf([...directionFamiliesOf(MAIN)])),
    objects: JSON.parse(textOf(readObjects(MAIN.dir).map((obj) => ({
      id: obj.id,
      object: obj.object,
      chains: obj.chains.map((chain) => chain.steps.map((step) => ({
        familyId: step.familyId,
        direction: step.direction,
        outcome: step.outcome,
        branches: (step.branches || []).map((branch) => branch.steps.map((item) => ({ familyId: item.familyId, direction: item.direction }))),
      }))),
    })))),
    show: JSON.parse(textOf(MAIN.call('engram_object', { action: 'show', object: objRenamedBefore }).chains)),
  }
}

check('8.1 同 rename 两次：第二次 changed=0，行/族/方向/对象全部不漂移', () => {
  const before = captureState()
  const again = MAIN.call('engram_family', { action: 'rename', family: LOCATE_AFTER_RENAME, newName: LOCATE_AFTER_SECOND })
  assert.equal(again.action, 'rename')
  assert.equal(again.target, LOCATE_AFTER_SECOND, `重复改名目标漂移：${textOf(again)}`)
  assert.equal(again.changed, 0, `第二次同 rename 不应再改行：${textOf(again)}`)
  assert.deepEqual(captureState(), before, '第二次同 rename 后状态漂移（行/族/方向/对象）')
})

check('8.2 同 merge 两次：第一次 changed>0，第二次 changed=0，方向随合并迁移', () => {
  const first = MAIN.call('engram_family', { action: 'merge', names: [FAM_READ], newName: FAM_WRITE })
  assert.equal(first.target, FAM_WRITE, `合并目标不符：${textOf(first)}`)
  assert.equal(first.changed, 1, `读取文件应有 1 行被合并：${textOf(first)}`)
  const map = directionFamiliesOf(MAIN)
  assert.equal(map.get(DIR_READLINE), FAM_WRITE, `合并后方向归属没迁移：${textOf([...map])}`)
  const names = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.equal(names.includes(FAM_READ), false, `合并后仍出现来源族：${textOf(names)}`)

  const before = captureState()
  const again = MAIN.call('engram_family', { action: 'merge', names: [FAM_READ], newName: FAM_WRITE })
  assert.equal(again.changed, 0, `第二次同 merge 不应再改行：${textOf(again)}`)
  assert.deepEqual(captureState(), before, '第二次同 merge 后状态漂移（行/族/方向/对象）')
})

check('8.3 同 create 两次：第二次 created:false，规范名变体也不重复，清单不漂移', () => {
  const first = MAIN.call('engram_family', { action: 'create', family: '压测接口' })
  assert.equal(first.created, true, `首次 create 空族应 created:true：${textOf(first)}`)
  const snapshot = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.equal(snapshot.filter((name) => name === '压测接口').length, 1, `首次 create 后应只有 1 条：${textOf(snapshot)}`)

  const second = MAIN.call('engram_family', { action: 'create', family: '压测接口' })
  assert.equal(second.created, false, `第二次同 create 应 created:false：${textOf(second)}`)
  const spaced = MAIN.call('engram_family', { action: 'create', family: '压 测 接口' })
  assert.equal(spaced.family, '压测接口', `中文空格应归一：${textOf(spaced)}`)
  assert.equal(spaced.created, false, `归一后同名 create 应 created:false：${textOf(spaced)}`)
  const existing = MAIN.call('engram_family', { action: 'create', family: FAM_WRITE })
  assert.equal(existing.created, false, `已有行的族重复 create 应 created:false：${textOf(existing)}`)

  const after = familyNamesOf(MAIN.call('engram_family', { action: 'list' }))
  assert.deepEqual(after, snapshot, `重复 create 让族清单漂移：${textOf(after)} vs ${textOf(snapshot)}`)
})

/* ================================================================== */
/* 9. 回执契约：<2KB、无 undefined / 裸 TypeError                      */
/* ================================================================== */

check('9.1 本用例触达的所有工具回执 <2KB（含错误/拒收回执）', () => {
  const oversized = RECEIPTS.filter((item) => item.size >= RECEIPT_LIMIT)
  assert.deepEqual(
    oversized.map((item) => `${item.label}（${item.kind}）${item.size} 字符`),
    [],
    `有回执超过 ${RECEIPT_LIMIT} 字符：${oversized.slice(0, 6).map((item) => `${item.label}:${item.size}`).join('；')}；预览：${String((oversized[0] || {}).text || '').slice(0, 160)}`,
  )
})

check('9.2 错误/拒收回执：非空、无 undefined、无裸技术错误', () => {
  const bad = RECEIPTS.filter((item) => item.kind === 'error' || item.skipped === true)
  const problems = []
  assert.ok(bad.length > 0, '本用例应触达过错误/拒收回执（否则契约没被验到）')
  for (const item of bad) {
    if (item.text.trim() === '') problems.push(`${item.label} 文案为空`)
    if (BARE_ERROR_RE.test(item.text)) problems.push(`${item.label} 含裸技术错误：「${item.text.slice(0, 120)}」`)
    if (/undefined/u.test(item.text)) problems.push(`${item.label} 含 undefined：「${item.text.slice(0, 120)}」`)
  }
  assert.deepEqual(problems, [], `错误/拒收回执契约问题：${problems.slice(0, 8).join('；')}`)
})

check('9.3 所有回执文本都不出现 undefined', () => {
  const problems = []
  for (const item of RECEIPTS) {
    if (/undefined/u.test(item.text)) problems.push(`${item.label}（${item.kind}）：「${item.text.slice(0, 140)}」`)
  }
  assert.deepEqual(problems, [], `回执里出现 undefined：${problems.slice(0, 6).join('；')}`)
})

check('9.4 tagCatalog/tagRegistryView 的 direction 条目都带 family，且 family 是现存族', () => {
  const families = new Set(familyNamesOf(MAIN.call('engram_family', { action: 'list' })))
  const catalog = tagCatalog(readStore(MAIN.dir), { dataDir: MAIN.dir, limit: 200 })
  const dirEntries = catalog.filter((item) => item.facet === 'direction')
  assert.ok(dirEntries.length > 0, 'tagCatalog 应有 direction 条目')
  for (const item of dirEntries) {
    assert.equal(typeof item.family, 'string', `tagCatalog 方向条目「${item.name}」缺 family 字段：${textOf(item)}`)
    assert.ok(item.family !== '', `tagCatalog 方向条目「${item.name}」family 为空：${textOf(item)}`)
    assert.ok(families.has(item.family), `tagCatalog 方向条目「${item.name}」的 family「${item.family}」不是现存族：${textOf([...families])}`)
  }
  const view = tagRegistryView(readStore(MAIN.dir), { dataDir: MAIN.dir })
  for (const item of view.groups.direction || []) {
    assert.equal(typeof item.family, 'string', `tagRegistryView 方向条目「${item.name}」缺 family：${textOf(item)}`)
    assert.ok(item.family !== '', `tagRegistryView 方向条目「${item.name}」family 为空：${textOf(item)}`)
    assert.ok(families.has(item.family), `tagRegistryView 方向条目「${item.name}」的 family「${item.family}」不是现存族`)
  }
})

check('9.5 非 direction 面不带 family（契约不多塞字段）', () => {
  const snapshot = snapshotOf(MAIN)
  for (const facet of ['action', 'topic', 'quality']) {
    for (const item of snapshot.groups[facet] || []) {
      assert.equal(Object.prototype.hasOwnProperty.call(item, 'family'), false, `${facet} 面条目「${item.name}」不该带 family：${textOf(item)}`)
    }
  }
})

/* ================================================================== */
/* 收尾                                                               */
/* ================================================================== */
passedCleanup = true
for (const dir of DIRS) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 已清理 */ }
}

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String((item.error && item.error.message) || item.error)}`)
  }
}
process.exitCode = failed > 0 ? 1 : 0
