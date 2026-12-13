/**
 * 0.38 第 3 轮 · R3 代码健壮性对抗（专打第 2 轮修复面）
 *
 * 对抗清单（任务书第 3 轮新角度）：
 *  1. engram_family rename/merge 与方向并发的顺序：登记方向 → rename（方向跟走）→ merge 到第三名
 *     （方向跟到第三名）；中间态不能留下「方向还在旧族」。
 *  2. remapDirectionFamily 面对坏词表（非法 JSON / 目录占用）不能崩、不能留临时文件；
 *     坏表后 rename 的族操作本身仍要成功（或明确报错且不留半写）。
 *  3. assign 大量行（含 / 不含方向混合）：不含方向的行照常移动；含外族方向的行摘方向后移动；不崩。
 *  4. 重记改族 + 旧 context 含多个方向（同族 + 外族混排）：只摘外族、保留同族；
 *     tagWarning 说明摘了哪些。
 *  5. 超长输入打到 rename / assign / engram_type label：截断或拒收，不崩、不撑爆回执（回执 < 2KB）。
 *  6. tag-registry.json 被目录占用 / 迁移写盘失败：业务错误 + 清临时文件，不裸 fs 错误。
 *  7. 对象步 direction 在 rename 后仍能正确解析到新族名。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（fs.mkdtempSync），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败消息可直接当缺陷复现记录；
 *  - [缺陷] 开头的用例断言的是任务书/计划书口径；失败即代表实现与口径不一致（不是用例写错）。
 *
 * Run: node kernel/tests/iter-038-r3-r3.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { clearStoreReadCache, readStore, writeStore } from '../store.js'
import { normalizeFamilyName } from '../family-name.js'
import {
  directionFamilyOf,
  directionsOfFamily,
  ensureTagOverrides,
  facetOf,
  readTagOverrides,
  remapDirectionFamily,
  resetTagOverridesForTests,
  saveTagOverride,
  validateDirectionForFamily,
} from '../tag-registry.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       复现命令：node kernel/tests/iter-038-r3-r3.test.mjs`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

const temps = []
function newDir(tag) {
  // 词表覆盖是进程级单例：每个用例先回到内建词，避免上一个夹具的方向标签串味。
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-r3-${tag}-`))
  temps.push(dir)
  return dir
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return tool.execute(args)
  }
}

function rowsOf(dataDir) {
  clearStoreReadCache(dataDir)
  return readStore(dataDir).experiences
}

function rowOf(dataDir, id) {
  return rowsOf(dataDir).find((row) => row.id === id)
}

/** 重新加载磁盘词表（模拟新进程 / 进入工具前的加载态）。 */
function reloadWordlist(dataDir) {
  resetTagOverridesForTests()
  ensureTagOverrides(dataDir)
}

/** 行的族键（与 UI/统计同口径）：没有 family 即「未分族」。 */
function familyKeyOf(row) {
  return normalizeFamilyName(row && row.family) || '未分族'
}

/** 【不变量】行上的每个 direction 标签都必须归属该行的族（不串族）。调用前请先 reloadWordlist。 */
function crossFamilyDirections(row) {
  const family = familyKeyOf(row)
  const bad = []
  for (const tag of Array.isArray(row && row.context) ? row.context : []) {
    if (facetOf(tag) !== 'direction') continue
    const dirFamily = normalizeFamilyName(directionFamilyOf(tag) || '')
    if (dirFamily !== '' && dirFamily !== family) bad.push({ tag, dirFamily, family })
  }
  return bad
}

function wordlistFile(dataDir) {
  return path.join(dataDir, 'tag-registry.json')
}

function tempFilesOf(dataDir) {
  return fs.readdirSync(dataDir).filter((name) => name.includes('.tmp'))
}

/** 回执 / 报错的体量（字符数）：任务书要求回执 < 2KB。 */
function receiptSize(value) {
  if (value && typeof value.message === 'string') return value.message.length
  try { return JSON.stringify(value).length } catch { return Number.POSITIVE_INFINITY }
}

const BIG = 100000
const HUGE = '写'.repeat(BIG)

/* ================================================================== */
/* 1. rename → merge 顺序下的方向归属（任务书第 1 条）                 */
/* ================================================================== */

check('族 rename → merge 顺序：方向随旧族 → 新族 → 第三族，中间态与终态都不留在旧族', () => {
  const dir = newDir('family-order')
  const call = makeTools(dir)
  const seed = call('engram_record', {
    intent: '写断言的做法',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
  })
  assert.ok(seed.id, `铺底记录应成功：${JSON.stringify(seed)}`)
  const labeled = call('engram_type', { action: 'label', id: seed.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  assert.ok((labeled.labels || []).includes('契约断言'), `方向应登记成功：${JSON.stringify(labeled)}`)

  // 第三步的目标族先有真实数据，避免「merge 到未登记族」被当成空族特例。
  call('engram_record', { intent: '跑测试的做法', action: '跑全量测试并统计失败数', outcome: 'success', family: '跑测试' })

  const renamed = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' })
  assert.equal(renamed.target, '写断言新', `rename 目标应为 写断言新：${JSON.stringify(renamed)}`)
  reloadWordlist(dir)
  assert.equal(directionFamilyOf('契约断言'), '写断言新', `rename 后方向必须跟到新族；实际 ${directionFamilyOf('契约断言')}`)
  assert.deepEqual(directionsOfFamily('写断言'), [], `中间态不得留下「方向还在旧族」：${JSON.stringify(readTagOverrides(dir))}`)
  assert.ok(directionsOfFamily('写断言新').includes('契约断言'), `新族下应能看到方向：${JSON.stringify(directionsOfFamily('写断言新'))}`)
  assert.equal(rowOf(dir, seed.id).family, '写断言新', '经验行也应跟到新族')

  const merged = call('engram_family', { action: 'merge', names: ['写断言新'], newName: '跑测试' })
  assert.equal(merged.target, '跑测试', `merge 目标应为 跑测试：${JSON.stringify(merged)}`)
  reloadWordlist(dir)
  assert.equal(directionFamilyOf('契约断言'), '跑测试', `merge 后方向必须跟到第三族；实际 ${directionFamilyOf('契约断言')}`)
  assert.deepEqual(directionsOfFamily('写断言新'), [], `merge 后不得留下 写断言新 的方向：${JSON.stringify(readTagOverrides(dir))}`)
  assert.ok(directionsOfFamily('跑测试').includes('契约断言'), `第三族下应能看到方向：${JSON.stringify(directionsOfFamily('跑测试'))}`)
  assert.equal(rowOf(dir, seed.id).family, '跑测试', '经验行也应跟到第三族')

  // 终态可用性：新族 + 方向能记；旧族名 + 该方向必须被拒（不能「旧族还收」）。
  const after = call('engram_record', {
    intent: '合并后继续用该方向',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '跑测试',
    context: ['契约断言'],
  })
  assert.ok(after.id && after.skipped !== true, `终态下本族方向应可记录：${JSON.stringify(after)}`)
  const stale = call('engram_record', {
    intent: '旧族名已不可用',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
    context: ['契约断言'],
  })
  assert.equal(stale.skipped, true, `方向已迁到 跑测试，旧族 写断言 不得还能收：${JSON.stringify(stale)}`)
})

check('[缺陷] 族名只差内部空格时，rename / merge 的方向迁移必须按规范化族键匹配', () => {
  const dir = newDir('family-order-normalize')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言的做法', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  const problems = []

  // manageFamilies 用 normalizeFamilyName('写  断言') 认到 写断言；remap 却拿原始串去匹配。
  call('engram_family', { action: 'rename', family: '写  断言', newName: '写断言新' })
  reloadWordlist(dir)
  if (normalizeFamilyName(directionFamilyOf('契约断言') || '') !== '写断言新') {
    problems.push(`rename（来源族名含双空格）后方向仍归属「${directionFamilyOf('契约断言')}」，期望「写断言新」；行族=${rowOf(dir, seed.id).family}`)
  }

  call('engram_family', { action: 'merge', names: ['写  断言新'], newName: '跑测试' })
  reloadWordlist(dir)
  if (normalizeFamilyName(directionFamilyOf('契约断言') || '') !== '跑测试') {
    problems.push(`merge（来源名单含双空格）后方向仍归属「${directionFamilyOf('契约断言')}」，期望「跑测试」；行族=${rowOf(dir, seed.id).family}`)
  }

  assert.deepEqual(
    problems,
    [],
    `族操作本身按规范化族键成功（行已移动），方向迁移却按原始串匹配而静默留在旧族：${problems.join('；')}；词表=${JSON.stringify(readTagOverrides(dir))}`,
  )
})

/* ================================================================== */
/* 2. 坏词表下的 remapDirectionFamily（任务书第 2 条）                 */
/* ================================================================== */

check('remapDirectionFamily 遇到非法 JSON / 目录占用：不崩、moved=0、不覆盖坏文件、不残留临时文件', () => {
  const badJsonDir = newDir('remap-bad-json')
  fs.writeFileSync(wordlistFile(badJsonDir), '{"tags":[{"name"', 'utf8')
  resetTagOverridesForTests()
  let badJsonError = null
  let badJsonResult = null
  try { badJsonResult = remapDirectionFamily(badJsonDir, [['写断言', '写断言新']]) } catch (error) { badJsonError = error }
  assert.equal(badJsonError, null, `非法 JSON 词表不得让 remapDirectionFamily 抛错：${badJsonError && badJsonError.message}`)
  assert.deepEqual(badJsonResult, { moved: 0 }, `非法 JSON 词表应降级为 moved=0：${JSON.stringify(badJsonResult)}`)
  assert.equal(fs.readFileSync(wordlistFile(badJsonDir), 'utf8'), '{"tags":[{"name"', 'remap 不得用空表覆盖坏词表（否则现场被静默洗掉）')
  assert.deepEqual(tempFilesOf(badJsonDir), [], `非法 JSON 场景不得残留临时文件：${JSON.stringify(tempFilesOf(badJsonDir))}`)

  const dirDir = newDir('remap-dir')
  fs.mkdirSync(wordlistFile(dirDir), { recursive: true })
  fs.writeFileSync(path.join(wordlistFile(dirDir), 'junk.txt'), 'x', 'utf8')
  resetTagOverridesForTests()
  let dirError = null
  let dirResult = null
  try { dirResult = remapDirectionFamily(dirDir, [['写断言', '写断言新']]) } catch (error) { dirError = error }
  assert.equal(dirError, null, `词表路径被目录占用时 remap 不得抛裸 fs 错误：${dirError && dirError.message}`)
  assert.deepEqual(dirResult, { moved: 0 }, `目录占用应降级为 moved=0：${JSON.stringify(dirResult)}`)
  assert.ok(fs.statSync(wordlistFile(dirDir)).isDirectory(), '原位目录不得被 remap 删除/覆盖')
  assert.deepEqual(tempFilesOf(dirDir), [], `目录占用场景不得残留临时文件：${JSON.stringify(tempFilesOf(dirDir))}`)
})

check('坏词表之后 engram_family rename 仍要成功（或明确报错且不留半写），且不残留临时文件', () => {
  const dir = newDir('remap-after-bad')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  const broken = '{"tags":[{"name":"契约断言","facet":"direction","family":"写断言"'
  fs.writeFileSync(wordlistFile(dir), broken, 'utf8')
  resetTagOverridesForTests()

  let result = null
  let error = null
  try { result = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' }) } catch (caught) { error = caught }
  const problems = []
  if (error !== null) {
    const message = String(error && error.message || '')
    if (/^EPERM|^EACCES|^EISDIR|^ENOTDIR|operation not permitted|invalid json/i.test(message)) {
      problems.push(`抛裸 fs / 解析错误：${message}`)
    }
  } else if (!result || result.target !== '写断言新') {
    problems.push(`rename 回执不明确：${JSON.stringify(result)}`)
  }
  if (error === null && rowOf(dir, seed.id).family !== '写断言新') problems.push(`rename 报成功但族操作没有完成：行族=${rowOf(dir, seed.id).family}`)
  if (fs.readFileSync(wordlistFile(dir), 'utf8') !== broken) problems.push('坏词表被静默覆盖（现场被洗掉）')
  const leftovers = tempFilesOf(dir)
  if (leftovers.length > 0) problems.push(`残留临时文件：${JSON.stringify(leftovers)}`)
  assert.deepEqual(problems, [], `坏词表后 rename 未做到「成功或明确报错且不留半写」：${problems.join('；')}`)
})

/* ================================================================== */
/* 3. 大量 assign（含/不含方向混合，任务书第 3 条）                    */
/* ================================================================== */

/** 30 行夹具：10 行无方向、10 行本族方向、10 行外族方向。 */
function makeAssignFixture(tag) {
  const dir = newDir(tag)
  const call = makeTools(dir)
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: '跑测试' })
  const seed = call('engram_record', {
    intent: '夹具种子记录',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
    context: ['契约断言'],
  })
  assert.ok(seed.id, `夹具种子应能记录：${JSON.stringify(seed)}`)
  const store = readStore(dir)
  const base = store.experiences.find((row) => row.id === seed.id)
  const ids = [seed.id]
  const noDirection = []
  const ownDirection = []
  const foreignDirection = []
  for (let index = 0; index < 29; index += 1) {
    const kind = index % 3
    const id = `ex_r3_fixture_${index}`
    const context = kind === 0 ? [] : (kind === 1 ? ['契约断言'] : ['回归断言'])
    store.experiences.push({
      ...base,
      id,
      intent: `夹具记录 ${kind} ${index}`,
      context,
      family: kind === 2 ? '跑测试' : '写断言',
      hits: 1,
    })
    ids.push(id)
    if (kind === 0) noDirection.push(id)
    if (kind === 1) ownDirection.push(id)
    if (kind === 2) foreignDirection.push(id)
  }
  writeStore(dir, store)
  clearStoreReadCache(dir)
  return { dir, call, ids, noDirection, ownDirection, foreignDirection }
}

check('engram_family assign 30 条混合行（词表已加载）：照常移动、外族方向被摘、不崩', () => {
  const { dir, call, ids, noDirection } = makeAssignFixture('assign-many-warm')
  reloadWordlist(dir)
  const out = call('engram_family', { action: 'assign', ids, family: '构建产物' })
  assert.equal(out.changed, ids.length, `应指派全部 ${ids.length} 行：${JSON.stringify(out)}`)
  const rows = rowsOf(dir)
  assert.equal(rows.length, ids.length, `行不得丢失：期望 ${ids.length}，实际 ${rows.length}`)
  for (const row of rows) assert.equal(row.family, '构建产物', `行 ${row.id} 族应为 构建产物，实际 ${row.family}`)
  reloadWordlist(dir)
  const bad = []
  for (const row of rows) bad.push(...crossFamilyDirections(row).map((item) => ({ id: row.id, ...item })))
  assert.deepEqual(bad, [], `assign 后不得留下跨族方向：${JSON.stringify(bad)}`)
  for (const id of noDirection) assert.deepEqual(rowOf(dir, id).context, [], `无方向行不应被塞入标签：${id}`)
})

check('[缺陷] engram_family assign 冷启动（词表未加载）时必须摘外族方向，不得静默保留', () => {
  const { dir, call, ids, noDirection } = makeAssignFixture('assign-many-cold')
  // 模拟新进程：词表还没被召回 / 标签目录加载，但磁盘上方向已登记。
  resetTagOverridesForTests()
  const out = call('engram_family', { action: 'assign', ids, family: '构建产物' })
  assert.equal(out.changed, ids.length, `冷启动下也应指派全部行：${JSON.stringify(out)}`)
  reloadWordlist(dir)
  const rows = rowsOf(dir)
  const problems = []
  for (const row of rows) {
    if (row.family !== '构建产物') problems.push(`行 ${row.id} 未移动：族=${row.family}`)
    const bad = crossFamilyDirections(row)
    if (bad.length > 0) problems.push(`行 ${row.id} 族=${row.family} 仍挂跨族方向 ${JSON.stringify(bad)}（context=${JSON.stringify(row.context)}）`)
  }
  for (const id of noDirection) {
    if (!Array.isArray(rowOf(dir, id).context) || rowOf(dir, id).context.length !== 0) {
      problems.push(`无方向行 ${id} 的 context 被意外改动：${JSON.stringify(rowOf(dir, id).context)}`)
    }
  }
  assert.deepEqual(
    problems,
    [],
    `engram_family assign 没有像 engram_record / engram_object 那样在写前 ensureTagOverrides(dataDir)：词表未加载时 directionFamilyOf 全返回 null，跨族方向被原样保留成脏数据；${problems.slice(0, 6).join('；')}${problems.length > 6 ? `（共 ${problems.length} 条）` : ''}`,
  )
})

/* ================================================================== */
/* 4. 重记改族 + 旧 context 多方向混排（任务书第 4 条）                 */
/* ================================================================== */

check('[缺陷] 重记改族时旧 context 同族/外族方向混排：只摘外族、保留同族，tagWarning 要说明摘了哪些', () => {
  const dir = newDir('rerecord-mixed-directions')
  const call = makeTools(dir)
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言2' })
  saveTagOverride(dir, { name: '契约断言2', facet: 'direction', family: '写断言2' })
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: '跑测试' })
  const seed = call('engram_record', {
    intent: '同一件事的做法',
    action: '按契约验证后跑绿',
    outcome: 'success',
    family: '写断言2',
    context: ['契约断言'],
  })
  assert.ok(seed.id, `铺底记录应成功：${JSON.stringify(seed)}`)

  // 模拟旧库脏数据：同族两个方向 + 外族一个方向混排。
  const store = readStore(dir)
  const dirty = store.experiences.find((row) => row.id === seed.id)
  dirty.context = ['契约断言', '契约断言2', '回归断言']
  writeStore(dir, store)
  clearStoreReadCache(dir)
  reloadWordlist(dir)

  const out = call('engram_record', {
    intent: '同一件事的做法',
    action: '按契约验证后跑绿',
    outcome: 'success',
    family: '跑测试', // 改族：旧的 写断言2 方向变外族，旧的 跑测试 方向变同族
  })
  assert.ok(out.id && out.skipped !== true, `重记改族应成功：${JSON.stringify(out)}`)
  const row = rowOf(dir, out.id || seed.id)
  assert.equal(row.family, '跑测试', `重记后族应为 跑测试，实际 ${row.family}`)
  assert.ok((row.context || []).includes('回归断言'), `同族方向 回归断言 必须保留：${JSON.stringify(row.context)}`)
  assert.ok(!(row.context || []).includes('契约断言'), `外族方向 契约断言 必须摘掉：${JSON.stringify(row.context)}`)
  assert.ok(!(row.context || []).includes('契约断言2'), `外族方向 契约断言2 必须摘掉：${JSON.stringify(row.context)}`)

  const warning = String(out.tagWarning || '')
  const problems = []
  if (!warning.includes('契约断言')) problems.push(`tagWarning 未说明摘掉了「契约断言」：${JSON.stringify(out.tagWarning)}`)
  if (!warning.includes('契约断言2')) problems.push(`tagWarning 未说明摘掉了「契约断言2」：${JSON.stringify(out.tagWarning)}`)
  if (warning.includes('回归断言')) problems.push(`tagWarning 把保留的同族方向「回归断言」也报成摘除：${JSON.stringify(out.tagWarning)}`)
  assert.deepEqual(
    problems,
    [],
    `方向被静默摘除：store.pruneForeignDirections 先改行且丢弃 removed 清单，tools 再 prune 时已无可摘（directionDropped=[]），回执 tags=${JSON.stringify(out.tags)} 却没有 tagWarning；${problems.join('；')}`,
  )
})

/* ================================================================== */
/* 5. 超长输入（任务书第 5 条）                                       */
/* ================================================================== */

check('超长输入打到 rename 的 newName / assign 的 family / engram_type label 单条：明确拒收，回执 < 2KB', () => {
  const dir = newDir('huge-reject')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })

  let renameError = null
  try { call('engram_family', { action: 'rename', family: '写断言', newName: HUGE }) } catch (error) { renameError = error }
  assert.ok(renameError !== null, '超长 newName 必须拒收')
  assert.ok(receiptSize(renameError) < 2048, `超长 newName 报错应 <2KB，实际 ${receiptSize(renameError)}`)
  assert.match(String(renameError.message), /最多 12 字/u, `超长 newName 应报「最多 12 字」：${renameError.message}`)

  let assignError = null
  try { call('engram_family', { action: 'assign', ids: [seed.id], family: HUGE }) } catch (error) { assignError = error }
  assert.ok(assignError !== null, '超长 assign 目标族必须拒收')
  assert.ok(receiptSize(assignError) < 2048, `超长 assign 报错应 <2KB，实际 ${receiptSize(assignError)}`)
  assert.match(String(assignError.message), /最多 12 字/u, `超长 assign 应报「最多 12 字」：${assignError.message}`)

  let labelError = null
  try { call('engram_type', { action: 'label', id: seed.id, labels: HUGE, facet: 'direction', family: '写断言' }) } catch (error) { labelError = error }
  assert.ok(labelError !== null, '单条超长标签必须拒收')
  assert.ok(receiptSize(labelError) < 2048, `单条超长标签报错应 <2KB，实际 ${receiptSize(labelError)}`)
  assert.match(String(labelError.message), /不能超过 12 字/u, `超长标签应报「不能超过 12 字」：${labelError.message.slice(0, 120)}`)

  const assigned = call('engram_family', { action: 'assign', ids: [seed.id], family: '构建产物' })
  assert.ok(receiptSize(assigned) < 2048, `正常 assign 回执应 <2KB，实际 ${receiptSize(assigned)}：${JSON.stringify(assigned)}`)
  assert.deepEqual(tempFilesOf(dir), [], `被拒的超长输入不得残留临时文件：${JSON.stringify(tempFilesOf(dir))}`)
})

check('[缺陷] engram_family rename/merge 的超长来源族名/名单不得原样进回执（回执 < 2KB）', () => {
  const dir = newDir('huge-receipt-family')
  const call = makeTools(dir)
  call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  const problems = []

  // rename 只校验 newName（目标），来源 args.family 未校验、未截断，直接进 result.sources。
  let renameOut = null
  let renameError = null
  try { renameOut = call('engram_family', { action: 'rename', family: HUGE, newName: '写断言新' }) } catch (error) { renameError = error }
  const renameSize = renameError === null ? receiptSize(renameOut) : receiptSize(renameError)
  if (renameSize >= 2048) {
    problems.push(`rename（来源族名 10 万字符）回执 ${renameSize} 字符，未截断/未拒收${renameError === null ? `，回执字段：${JSON.stringify(Object.keys(renameOut || {}))}` : `：${String(renameError.message).slice(0, 80)}`}`)
  }

  // merge 同理：args.names 全部原样进 result.sources。
  let mergeOut = null
  let mergeError = null
  try {
    mergeOut = call('engram_family', {
      action: 'merge',
      names: Array.from({ length: 50 }, () => HUGE),
      newName: '跑测试',
    })
  } catch (error) { mergeError = error }
  const mergeSize = mergeError === null ? receiptSize(mergeOut) : receiptSize(mergeError)
  if (mergeSize >= 2048) {
    problems.push(`merge（50 × 10 万字符来源名）回执 ${mergeSize} 字符（${(mergeSize / 1024 / 1024).toFixed(2)} MB），未截断/未拒收${mergeError === null ? '' : `：${String(mergeError.message).slice(0, 80)}`}`)
  }
  assert.deepEqual(tempFilesOf(dir), [], `超长族名场景不得残留临时文件：${JSON.stringify(tempFilesOf(dir))}`)
  assert.deepEqual(problems, [], `超长来源族名被原样回显，单条回执被撑爆：${problems.join('；')}`)
})

check('[缺陷] engram_type label 批量超长标签：错误回执必须有条数上限（< 2KB）', () => {
  const dir = newDir('huge-receipt-label')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  const labels = Array.from({ length: 100 }, () => HUGE)
  let error = null
  let out = null
  try {
    out = call('engram_type', { action: 'label', id: seed.id, labels, facet: 'direction', family: '写断言' })
  } catch (caught) { error = caught }
  const size = error === null ? receiptSize(out) : receiptSize(error)
  assert.ok(
    size < 2048,
    `100 条超长标签被逐条拼进一条报错：${size} 字符；应截断/限条数而不是把整批原样回显（error=${String(error && error.message || '').slice(0, 120)}…）`,
  )
  assert.deepEqual(readTagOverrides(dir), [], '被拒的批量标签不得写进词表')
})

/* ================================================================== */
/* 6. tag-registry.json 被占用 / 迁移写盘失败（任务书第 6 条）          */
/* ================================================================== */

check('[缺陷] tag-registry.json 位置被目录占用：engram_family rename 不能静默跳过方向迁移（要业务错误或明确告警）', () => {
  const dir = newDir('registry-directory')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  fs.rmSync(wordlistFile(dir), { force: true })
  fs.mkdirSync(wordlistFile(dir), { recursive: true })
  fs.writeFileSync(path.join(wordlistFile(dir), 'junk.txt'), 'x', 'utf8')
  resetTagOverridesForTests()

  let result = null
  let error = null
  try { result = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' }) } catch (caught) { error = caught }
  const problems = []
  if (error !== null) {
    const message = String(error && error.message || '')
    if (/^EPERM|^EACCES|^EISDIR|^ENOTDIR|^ENOTEMPTY|operation not permitted/i.test(message)) problems.push(`抛裸 fs 错误：${message}`)
    if (!/词表|方向|写入|不可写|目录占用|不可读/u.test(message)) problems.push(`不是可读业务错误：${message}`)
  } else {
    // 词表路径不可读时 remapDirectionFamily 读不到任何方向 → moved=0 → 直接报成功；调用方完全不知道方向没迁。
    const receiptText = JSON.stringify(result || {})
    if (!/词表|方向|不可读|未迁移|目录占用/u.test(receiptText)) {
      problems.push(`rename 静默成功（回执=${receiptText}），没有任何「词表不可读 / 方向未迁移」信号；任务书第 6 条要求该场景给业务错误`)
    }
    if (rowOf(dir, seed.id).family !== '写断言新') problems.push(`rename 报成功但行族未改：${rowOf(dir, seed.id).family}`)
  }
  if (!fs.statSync(wordlistFile(dir)).isDirectory()) problems.push('被占用的目录位置被静默删除/覆盖')
  const leftovers = tempFilesOf(dir)
  if (leftovers.length > 0) problems.push(`残留临时文件：${JSON.stringify(leftovers)}`)
  assert.deepEqual(problems, [], `词表路径被目录占用时方向迁移被静默吞掉：${problems.join('；')}`)
})

check('方向迁移写盘失败（tag-registry.json 只读）：业务错误 + 清临时文件 + 不裸 fs + 词表不半写；解除后重试能补迁', () => {
  const dir = newDir('registry-readonly')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  const file = wordlistFile(dir)
  const before = fs.readFileSync(file, 'utf8')
  fs.chmodSync(file, 0o444)
  let result = null
  let error = null
  try {
    result = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' })
  } catch (caught) {
    error = caught
  } finally {
    fs.chmodSync(file, 0o666) // 无论断言如何都先解除只读，保证临时目录可清理
  }

  const problems = []
  const leftovers = tempFilesOf(dir)
  if (leftovers.length > 0) problems.push(`残留临时文件：${JSON.stringify(leftovers)}`)

  if (error === null) {
    // 某些平台/权限下只读不阻止 rename：此时迁移成功也必须是自洽的（不是静默半写）。
    if (result === null || result.target !== '写断言新') problems.push(`rename 回执异常：${JSON.stringify(result)}`)
    reloadWordlist(dir)
    if (directionFamilyOf('契约断言') !== '写断言新') problems.push(`rename 报成功但方向未迁移：${directionFamilyOf('契约断言')}`)
  } else {
    const message = String(error.message || '')
    if (/^EPERM|^EACCES|^EISDIR|^ENOTDIR|operation not permitted/i.test(message)) problems.push(`抛裸 fs 错误：${message}`)
    if (!/方向归属迁移写盘失败|不可写|目录占用|无权限/u.test(message)) problems.push(`不是可读业务错误：${message}`)
    if (fs.readFileSync(file, 'utf8') !== before) problems.push('迁移失败时词表被半写（内容已变）')
    if (readTagOverrides(dir).some((item) => item.name === '契约断言' && item.family !== '写断言')) {
      problems.push(`迁移失败却写入了新归属：${JSON.stringify(readTagOverrides(dir))}`)
    }
    if (rowOf(dir, seed.id).family !== '写断言新') problems.push(`族 rename 本身应已完成（错误只应来自方向迁移）：行族=${rowOf(dir, seed.id).family}`)

    // 解除只读后重试同一改名：方向应补迁，现场干净。
    let retry = null
    let retryError = null
    try { retry = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' }) } catch (caught) { retryError = caught }
    if (retryError !== null) problems.push(`解除只读后重试仍失败：${retryError.message}`)
    reloadWordlist(dir)
    if (normalizeFamilyName(directionFamilyOf('契约断言') || '') !== '写断言新') problems.push(`重试后方向仍归属「${directionFamilyOf('契约断言')}」`)
    if (tempFilesOf(dir).length > 0) problems.push(`重试后残留临时文件：${JSON.stringify(tempFilesOf(dir))}`)
  }
  assert.deepEqual(problems, [], `方向迁移写盘失败路径不健壮：${problems.join('；')}`)
})

/* ================================================================== */
/* 7. 对象步 direction 在 rename 后解析（任务书第 7 条）                */
/* ================================================================== */

check('对象步 direction 在族 rename 后解析到新族名，冷启动 append 仍可用', () => {
  const dir = newDir('object-direction-rename')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  const made = call('engram_object', { action: 'create', object: '方向跟随对象', chain: [{ family: '写断言', direction: '契约断言' }] })
  assert.ok(made.id, `对象应创建成功：${JSON.stringify(made)}`)

  call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' })
  resetTagOverridesForTests() // 模拟新进程：对象写入路径必须自己加载词表

  const appended = call('engram_object', { action: 'append', object: '方向跟随对象', chain: [{ family: '写断言新', direction: '契约断言' }] })
  assert.ok(appended.id, `rename 后 append 同方向应成功：${JSON.stringify(appended)}`)
  assert.equal(appended.at && appended.at.chainIndex, 2, `append 不带 chainIndex 时应追加第 2 条链：${JSON.stringify(appended.at)}`)

  const shown = call('engram_object', { action: 'show', object: '方向跟随对象' })
  const step = shown.chains[0].steps[0]
  assert.equal(step.family, '写断言新', `对象步的族应解析到新族名，实际 ${step.family}`)
  assert.equal(step.direction, '契约断言', `对象步的方向应保留规范化名，实际 ${step.direction}`)
  const appendedStep = shown.chains[1].steps[0]
  assert.equal(appendedStep.family, '写断言新', `新追加链的族应为新族名，实际 ${appendedStep.family}`)

  // 词表的归属已迁移：新族可校验，旧族不可。
  assert.deepEqual(validateDirectionForFamily('契约断言', '写断言新'), { ok: true, name: '契约断言', reason: '' })
  assert.equal(validateDirectionForFamily('契约断言', '写断言').ok, false, '旧族名不应还能通过方向校验')

  const listed = call('engram_object', { action: 'list' })
  const item = (listed.objects || []).find((entry) => entry.object === '方向跟随对象')
  assert.ok(item && item.families.includes('写断言新'), `对象清单应显示新族名：${JSON.stringify(item)}`)
})

/* ================================================================== */
/* 收尾                                                                */
/* ================================================================== */

for (const dir of temps) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清不掉不影响判定 */ }
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
