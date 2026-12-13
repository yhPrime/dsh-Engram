/**
 * 0.38 · W7 白盒（第 7 轮）：第 6 轮修复点复验 + 换新角度找回归
 *
 * 权威口径：
 *  - docs/计划书/计划书-0.38-记录链路与对象记录-2026-11-20.md §10 第 6 轮（第 6 轮修 11 处）：
 *      1) flat 增量写按族聚合所有 touched 类型 + 保留磁盘未触及行；根索引/manifest.buckets 按文件去重；
 *      2) 改名/合并后旧名进 retired；engram_record 把旧名并入新族（方向错配仍按旧名先拒）；
 *         engram_object 旧名解析到新族、不重建；
 *      3) 不可见字符扩到 Cf/Ignorable/U+2800；buildSteps 与 record/label 同口径；
 *      4) engram_type label 对纯 BOM/零宽走校验器文案、纯空白走「必须给 family」；
 *      5) engram_family assign 摘跨族方向时回执给 directionWarning + droppedDirections。
 *  - 第 6 轮修复 commit a292c90 / fd01abf。
 *
 * 本文件全部换第 6 轮没打过的角度：
 *  A) retired 序列化全矩阵：写盘→读回不丢/幂等、脏数据（含当前名/空串/纯空白/非数组 retired/
 *     坏 id/空名/重复 id）过滤、API 重复退休不重复、改名回退（A→B→A）后 retired 只留 B；
 *     新角度：retired 只按原始串去重、归一后重复（'GIT  PUSH' vs 'git push'）读回仍是两条；
 *     新角度：当前已登记族名被「另一族的 retired 名单」劫持（命中顺序决定结果）。
 *  B) canonicalFamilyName 全矩阵：当前名 / 旧名 / 别名族（npm test、git commit 折到规范名）/
 *     未登记名 / 空串空白 / 非字符串；retiredFamilyTarget 与它逐条对拍口径。
 *  C) engram_record 显式族名：有效名不变、改名与合并两种旧名并入新族、注册表零新增；
 *     旧名 + 旧方向按方向先拒（文案 + 库零变化）、旧名 + 只在旧名下的方向并入新族且摘除写进 tagWarning；
 *     新角度（回归）：不给 family 的「推导族名」路径绕开 retired 归一，旧族名复活成幽灵族。
 *  D) flat 增量写（直接驱动 writeTypeShards，不经 engram_record 快路径）：
 *     单 touched 时族文件 = touched 行 + 磁盘未触及类型同族行；两 touched 同族时仍一个文件一桶；
 *     manifest.buckets / 根 _index.json / 分片正文三处逐字段一致且按文件去重；写后 readStore 可读；
 *     touched 类型清空时族文件与登记一起回收；rowsByType 越界声明直接拒且库零变化。
 *  E) assign 摘方向回执：droppedDirections + directionWarning 文案、多行去重、非方向标签保留、
 *     目标名归一后比较不误摘、不摘时无告警；新角度（回归）：assign/create 把行与注册表重新指向
 *     已退休旧名，复活幽灵旧族、注册表同名两条、写路径归一新族而读/召回按旧族分裂。
 *  F) 新角度（回归）：engram_record 的「写入即登记」把未知方向词抢注成 topic，之后
 *     engram_type label(facet=direction) 静默不改面，方向校验与 assign 摘除全部失效。
 *
 * 约定：
 *  - 只读 kernel 源码；所有夹具在临时目录（fs.mkdtempSync），不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 不改 kernel/client、不安装、不重启；唯一写盘产物是本测试文件；
 *  - [缺陷] 开头的用例断言本轮任务口径 / 计划书口径，失败即代表实现与口径不一致。
 *
 * Run: node kernel/tests/iter-038-r7-w7.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  canonicalFamilyName,
  familiesFile,
  familyIdByName,
  mergeFamilyEntries,
  readFamilyRegistry,
  renameFamilyEntry,
  retiredFamilyTarget,
  writeFamilyRegistry,
} from '../family-registry.js'
import { normalizeFamilyName } from '../family-name.js'
import { LIBRARY_DIR, writeTypeShards } from '../shard-store.js'
import { clearStoreReadCache, ensureDefaultTypes, readManifest, readStore, writeStore } from '../store.js'
import { directionFamilyOf, readTagOverrides, resetTagOverridesForTests, saveTagOverride } from '../tag-registry.js'
import { buildTools } from '../tools.js'

let passed = 0
let failed = 0

const tempDirs = []

/** 每个夹具先回到内建词，避免进程级词表单例串味。 */
function newDir(tag) {
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-r7-${tag}-`))
  tempDirs.push(dir)
  return dir
}

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  const call = (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return tool.execute(args)
  }
  const invoke = (name, args = {}) => {
    try {
      return { ok: true, value: call(name, args) }
    } catch (error) {
      return { ok: false, message: String(error && error.message ? error.message : error) }
    }
  }
  return { call, invoke }
}

/** 一个默认类型齐备、新词表单例的空库。 */
function newLib(tag) {
  const dir = newDir(tag)
  ensureDefaultTypes(dir)
  const { call, invoke } = makeTools(dir)
  return { dir, call, invoke }
}

function rowsOf(dataDir) {
  clearStoreReadCache(dataDir)
  return readStore(dataDir).experiences
}

function rowOf(dataDir, id) {
  return rowsOf(dataDir).find((row) => row.id === id)
}

/** 目录内容快照（只看文件内容，不看 mtime）：用来断言「零变化」。 */
function snapshotDir(dir) {
  const out = new Map()
  const walk = (current, rel) => {
    let entries = []
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const abs = path.join(current, entry.name)
      const next = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        walk(abs, next)
        continue
      }
      if (!entry.isFile()) continue
      out.set(next, fs.readFileSync(abs, 'utf8'))
    }
  }
  walk(dir, '')
  return [...out.entries()].sort((left, right) => (left[0] < right[0] ? -1 : 1))
}

/** 统一捕获返回值/异常，对拍「允许拒收」的路径时不用每个入口写一遍 try/catch。 */
function attempt(fn) {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, message: String(error && error.message ? error.message : error) }
  }
}

/** 造一条铺底经验（不传 context，避免未知标签被「写入即登记」抢注面）。 */
function seedRow(call, { family, typeName = '开发', intent, action }) {
  const out = call('engram_record', {
    intent: intent || `${family}铺底做法`,
    action: action || `${family}并核对铺底断言`,
    outcome: 'success',
    family,
    typeName,
    force: true,
  })
  assert.ok(out.id, `铺底记录应成功：${JSON.stringify(out)}`)
  return out
}

function registryOf(dir) {
  return readFamilyRegistry(dir)
}

function familyEntry(dir, name) {
  return registryOf(dir).find((entry) => entry.name === name)
}

function familyNamesOf(dir) {
  return registryOf(dir).map((entry) => entry.name)
}

/** 分片正文按行解析（坏行交给 readStore 报错，这里只取 id）。 */
function linesOf(dataDir, rel) {
  const text = fs.readFileSync(path.join(dataDir, rel), 'utf8')
  return text.split('\n').filter((line) => line.trim() !== '')
}

function idsOfLines(dataDir, rel) {
  return linesOf(dataDir, rel).map((line) => {
    const row = JSON.parse(line)
    return String(row.id || '')
  })
}

function typeIdOf(rows, typeName) {
  const row = rows.find((item) => item.typeName === typeName)
  assert.ok(row, `夹具里应有类型 ${typeName}`)
  return String(row.typeId)
}

/* ================================================================== */
/* A. 族注册表 retired 的序列化 / 反序列化                              */
/* ================================================================== */

check('A1 写盘→读回：retired 不丢、按族名归一持久化，空 retired 不落键，重复写幂等', () => {
  const dir = newDir('reg-roundtrip')
  const seeded = [
    { id: 'fm_aaaa1111', name: '回归校验', aliases: ['fm_bbbb2222'], retired: ['跑测试', 'GIT  PUSH'] },
    { id: 'fm_cccc3333', name: '写断言', aliases: [] },
  ]
  writeFamilyRegistry(dir, seeded)
  const first = registryOf(dir)
  assert.deepEqual(first, [
    { id: 'fm_aaaa1111', name: '回归校验', aliases: ['fm_bbbb2222'], retired: ['跑测试', 'git 推送'] },
    { id: 'fm_cccc3333', name: '写断言', aliases: [] },
  ], `读回注册表应与写入口径一致（旧名归一化）：${JSON.stringify(first)}`)
  assert.equal(first[1].retired, undefined, '空 retired 不应在注册表里留空数组')

  const raw = JSON.parse(fs.readFileSync(familiesFile(dir), 'utf8'))
  assert.deepEqual(raw.families[0].retired, ['跑测试', 'git 推送'], '落盘文件里的 retired 丢了')
  assert.equal(raw.families[1].retired, undefined, '落盘文件不应给空 retired 留键')

  // 原样重写一遍（调用方通常会 read→改→write）：不应再漂移。
  writeFamilyRegistry(dir, first)
  assert.deepEqual(registryOf(dir), first, '写读幂等：同一份注册表重复写盘后再读不应变化')
  assert.equal(canonicalFamilyName(first, '跑测试'), '回归校验', '读回的 retired 应能归一旧名')
  assert.equal(familyIdByName(first, 'git push'), 'fm_aaaa1111', '读回的 retired 应能按旧名命中 id')
})

check('A2 脏数据：retired=当前名/空串/纯空白/null 被过滤，非数组 retired 忽略，坏 id/空名/重复 id 条目跳过', () => {
  const dir = newDir('reg-dirty')
  fs.mkdirSync(path.dirname(familiesFile(dir)), { recursive: true })
  fs.writeFileSync(familiesFile(dir), JSON.stringify({
    families: [
      {
        id: 'fm_aaaa1111',
        name: '回归校验',
        aliases: ['fm_xxxx9999', 'fm_aaaa1111', 'bad', ''],
        retired: ['回归校验', '   ', '', null, '跑测试'],
      },
      { id: 'bad', name: '写断言' },
      { id: 'fm_bbbb2222', name: '' },
      { id: 'fm_aaaa1111', name: '重复 id 的第二个条目', retired: [] },
      { id: 'fm_cccc3333', name: '写断言', retired: '跑测试' },
      null,
      [],
      'x',
    ],
  }), 'utf8')

  const read = registryOf(dir)
  assert.deepEqual(read, [
    { id: 'fm_aaaa1111', name: '回归校验', aliases: ['fm_xxxx9999'], retired: ['跑测试'] },
    { id: 'fm_cccc3333', name: '写断言', aliases: [] },
  ], `脏数据应由 normalizeRegistry 过滤：${JSON.stringify(read)}`)
  assert.equal(canonicalFamilyName(read, '回归校验'), '回归校验', 'retired 里的当前名应被过滤（不能把族归一到自己以外的幽灵）')
  assert.equal(canonicalFamilyName(read, '   '), '', '纯空白族名应归一到空串')

  // 脏数据写回：落盘不应残留被过滤的值。
  writeFamilyRegistry(dir, read)
  const raw = JSON.parse(fs.readFileSync(familiesFile(dir), 'utf8'))
  assert.deepEqual(raw.families[0].retired, ['跑测试'], '写盘应只保留合法 retired')
  assert.equal(raw.families[1].retired, undefined, '字符串 retired（非数组）不应被写回')
})

check('A3 API 重复退休不重复：二次用旧名改名不留副作用、A→B→A 后 retired 只留 B、重复 merge 不重复', () => {
  const registry = [{ id: 'fm_aaaa1111', name: '跑测试', aliases: [] }]
  const first = renameFamilyEntry(registry, '跑测试', '回归校验')
  assert.equal(first.renamed, true)
  assert.deepEqual(registry[0].retired, ['跑测试'], `第一次改名应退休旧名：${JSON.stringify(registry)}`)

  // 二次用已退休旧名改名：允许明确拒收，但不允许留下重复 retired / 新条目。
  const second = attempt(() => renameFamilyEntry(registry, '跑测试', '回归校验'))
  assert.equal(registry.length, 1, `二次用旧名改名不应新增条目：${JSON.stringify(registry)}`)
  assert.deepEqual(registry[0].retired, ['跑测试'], `二次用旧名改名不应重复退休：${JSON.stringify(registry[0])}`)
  if (second.ok === true) assert.equal(second.value.renamed, false, '二次用旧名改名不应报告「改名成功」')

  // 改名回退：旧名成了当前名，应该从 retired 里摘掉，另一个名补进去。
  const back = attempt(() => renameFamilyEntry(registry, '回归校验', '跑测试'))
  assert.equal(back.ok, true, `用当前名改回去应成功：${JSON.stringify(back)}`)
  assert.equal(back.value.renamed, true, '改回当前名应报告改名成功')
  assert.deepEqual(registry[0].retired, ['回归校验'], `改变名回退后 retired 应只留被替换的当前名：${JSON.stringify(registry[0])}`)
  assert.equal(canonicalFamilyName(registry, '回归校验'), '跑测试', '回退后旧名应归一到当前名')

  // merge 同理：同一个来源族名进两次不应重复。
  const merged = [{ id: 'fm_aaaa1111', name: '跑校验', aliases: [] }, { id: 'fm_bbbb2222', name: '写断言', aliases: [] }]
  mergeFamilyEntries(merged, ['跑校验', '跑校验'], '写断言')
  assert.deepEqual(merged[0].retired, ['跑校验'], `同一来源重复 merge 不应重复退休：${JSON.stringify(merged)}`)
  assert.equal(canonicalFamilyName(merged, '跑校验'), '写断言', 'merge 后来源名应归一到目标族')
})

check('[缺陷] A4 retired 只按原始串去重：归一后同一旧名（GIT  PUSH / git push）读回仍是两条', () => {
  const dir = newDir('reg-retired-normalize')
  fs.mkdirSync(path.dirname(familiesFile(dir)), { recursive: true })
  fs.writeFileSync(familiesFile(dir), JSON.stringify({
    families: [{
      id: 'fm_aaaa1111',
      name: '推送代码',
      aliases: [],
      retired: ['GIT  PUSH', 'git push', 'Git Push'],
    }],
  }), 'utf8')
  const entry = registryOf(dir)[0]
  assert.deepEqual(
    entry.retired,
    ['git 推送'],
    `retired 去重未按归一后判：读到 ${JSON.stringify(entry.retired)}；预期只留一条「git 推送」`
    + '（normalizeRegistry 先 unique 原始串、再 normalize，大小写/空格变体在归一后重复）',
  )
  assert.equal(writeFamilyRegistry(dir, registryOf(dir)), 1)
  assert.deepEqual(JSON.parse(fs.readFileSync(familiesFile(dir), 'utf8')).families[0].retired, ['git 推送'], '落盘也不能留归一后的重复 retired')
})

check('[缺陷] A5 改名到已退休旧名：目标名同时是新族名和别族 retired → 按名解析被旧族劫持（写路径/对象链错族）', () => {
  const { dir, call, invoke } = newLib('rename-into-retired')
  assert.equal(invoke('engram_family', { action: 'create', family: '跑测试' }).ok, true, 'create 跑测试 应成功')
  assert.equal(invoke('engram_family', { action: 'create', family: '写断言' }).ok, true, 'create 写断言 应成功')
  seedRow(call, { family: '跑测试', intent: '跑测试改名铺底', action: '跑测试并核对改名铺底' })
  const second = seedRow(call, { family: '写断言', typeName: '办公', intent: '写断言改名铺底', action: '按契约逐字段写断言铺底' })
  const first = invoke('engram_family', { action: 'rename', family: '跑测试', newName: '回归校验' })
  assert.equal(first.ok, true, `第一次改名夹具应成功：${JSON.stringify(first)}`)
  assert.deepEqual(registryOf(dir).map((entry) => entry.name).sort(), ['写断言', '回归校验'], `第一次改名后注册表：${JSON.stringify(registryOf(dir))}`)

  const renamed = invoke('engram_family', { action: 'rename', family: '写断言', newName: '跑测试' })
  const registry = registryOf(dir)
  const names = registry.map((entry) => entry.name)
  const problems = []
  if (new Set(names).size !== names.length) problems.push(`注册表出现同名两条：${JSON.stringify(names)}`)
  if (renamed.ok === false) {
    // 允许的实现：明确拒收（旧名已并入新族，请用当前族名）。
  } else {
    const moved = rowOf(dir, second.id)
    const family = moved.family
    if (family === '写断言') problems.push('改名成功后行仍挂在旧名「写断言」下')
    const canonical = canonicalFamilyName(registry, family)
    if (canonical !== family) {
      problems.push(`行已在「${family}」，但 canonical(${family})=${JSON.stringify(canonical)}（按名解析被另一族的 retired 名单劫持）`)
    }
    const owner = registry.find((entry) => entry.name === family)
    const byId = familyIdByName(registry, family)
    if (owner !== undefined && byId !== owner.id) {
      problems.push(`familyIdByName(${family})=${JSON.stringify(byId)}，指向了 id=${owner.id} 的「${family}」以外的族（对象链会解析到错族）`)
    }
    if (owner === undefined) problems.push(`改名后的当前族名「${family}」在注册表里没有条目（族身份丢了）`)
  }
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；注册表=${JSON.stringify(registry)}；预期：改名的目标名若是已退休旧名，`
    + '应像 create/assign 一样先归一到当前族名（或明确拒收并指向新族），不能出现「跑测试既是新族当前名、又是回归校验的 retired 旧名」的歧义，'
    + '否则 canonicalFamilyName / familyIdByName 的命中顺序决定写路径与对象链落到哪一族',
  )
})

/* ================================================================== */
/* B. canonicalFamilyName 全矩阵                                        */
/* ================================================================== */

const CANON_REGISTRY = [
  { id: 'fm_aaaa1111', name: '跑测试', aliases: [] },
  { id: 'fm_bbbb2222', name: 'git 提交', aliases: [] },
  { id: 'fm_cccc3333', name: '回归校验', aliases: [], retired: ['定位问题', 'git 推送'] },
]

check('B1 当前名：归一/大小写/空白后命中自身，返回注册表里的规范名', () => {
  assert.equal(canonicalFamilyName(CANON_REGISTRY, '跑测试'), '跑测试')
  assert.equal(canonicalFamilyName(CANON_REGISTRY, '  跑 测试  '), '跑测试', '中文间空格应折掉后命中当前名')
  assert.equal(canonicalFamilyName(CANON_REGISTRY, 'GIT  提交'), 'git 提交', '拉丁大小写/多空格应归一再命中当前名')
  assert.equal(retiredFamilyTarget(CANON_REGISTRY, '跑测试'), null, '当前名不是已退休旧名')
})

check('B2 旧名：retired 命中后归一到当前名（含通过别名表折到旧名的写法）', () => {
  assert.equal(canonicalFamilyName(CANON_REGISTRY, '定位问题'), '回归校验')
  assert.equal(canonicalFamilyName(CANON_REGISTRY, 'GIT  PUSH'), '回归校验', '别名表先折成「git 推送」，再命中 retired')
  assert.equal(retiredFamilyTarget(CANON_REGISTRY, 'git push'), '回归校验', 'retiredFamilyTarget 应与 canonical 同口径')
})

check('B3 别名族 / 未登记名 / 空串：别名族折到规范族名，未登记原样归一，空串返回空', () => {
  assert.equal(canonicalFamilyName(CANON_REGISTRY, 'NPM  TEST'), '跑测试', 'npm test 应经别名表折到「跑测试」并命中')
  assert.equal(canonicalFamilyName(CANON_REGISTRY, 'git commit'), 'git 提交', 'git commit 应经别名表折到「git 提交」并命中')
  assert.equal(canonicalFamilyName(CANON_REGISTRY, '改 react 页面'), '改 react 页面', '未登记名应返回规范化后的原名')
  assert.equal(canonicalFamilyName(CANON_REGISTRY, 'npm install'), '安装依赖', '未登记的别名族应返回折叠后的规范名')
  assert.equal(canonicalFamilyName(CANON_REGISTRY, ''), '', '空串应返回空串')
  assert.equal(canonicalFamilyName(CANON_REGISTRY, '   '), '', '纯空白应返回空串')
  assert.equal(canonicalFamilyName(null, '跑测试'), '跑测试', '没有注册表时应返回规范化原名（不崩）')
  assert.equal(retiredFamilyTarget(CANON_REGISTRY, ''), null, '空串不是旧名')
  assert.equal(retiredFamilyTarget(CANON_REGISTRY, '改 react 页面'), null, '未登记名不是旧名')
  assert.equal(normalizeFamilyName('GIT  PUSH'), 'git 推送', '夹具前提：别名表把 git push 折成 git 推送')
})

/* ================================================================== */
/* C. engram_record 显式族名（含推导族名回归）                              */
/* ================================================================== */

check('C1 有效族名不变：行族名 = 归一后的有效名，注册表零新增', () => {
  const { dir, call } = newLib('record-effective')
  seedRow(call, { family: '跑测试' })
  const before = registryOf(dir)
  const out = call('engram_record', {
    intent: '有效族名记录',
    action: '按契约逐字段写断言（有效名）',
    outcome: 'success',
    family: '  跑 测试 ',
    typeName: '开发',
    force: true,
  })
  assert.ok(out.id, `记录应成功：${JSON.stringify(out)}`)
  assert.equal(rowOf(dir, out.id).family, '跑测试', '行族名应是归一后的「跑测试」')
  assert.deepEqual(registryOf(dir), before, '有效名记录不应新增注册表条目')
})

check('C2 改名后旧名并入新族：行落新族、注册表不重建旧族、同做法只留一条', () => {
  const { dir, call, invoke } = newLib('record-rename-old')
  const seed = seedRow(call, { family: '跑测试', intent: '跑测试铺底', action: '跑测试并核对铺底断言' })
  const renamed = invoke('engram_family', { action: 'rename', family: '跑测试', newName: '回归校验' })
  assert.equal(renamed.ok, true, `改名夹具应成功：${JSON.stringify(renamed)}`)
  const afterRename = registryOf(dir)
  assert.deepEqual(afterRename, [{ id: afterRename[0].id, name: '回归校验', aliases: [], retired: ['跑测试'] }], `改名后注册表应记 retired：${JSON.stringify(afterRename)}`)

  const out = call('engram_record', {
    intent: '改名后用旧名重记',
    action: '用旧名核对第二版断言',
    outcome: 'success',
    family: '跑测试',
    typeName: '开发',
    force: true,
  })
  assert.ok(out.id, `旧名记录应成功（并入新族，不复活）：${JSON.stringify(out)}`)
  const rows = rowsOf(dir).filter((row) => row.intent === '改名后用旧名重记')
  assert.equal(rows.length, 1, `旧名重记应只落一条，实际 ${rows.length}`)
  assert.equal(rows[0].family, '回归校验', `旧名应并入新族「回归校验」，实际落在「${rows[0].family}」`)
  assert.deepEqual(registryOf(dir), afterRename, '旧名记录不应在注册表里重建旧族（retired 已命中）')
  assert.equal(rowOf(dir, seed.id).family, '回归校验', '改名触发的行迁移应保留')
})

check('C3 merge 后来源族名并入目标族：行落目标族，来源名进 retired，召回按目标族', () => {
  const { dir, call, invoke } = newLib('record-merge-old')
  seedRow(call, { family: '跑校验', typeName: '开发', intent: '跑校验铺底', action: '按独立签发核对发布包' })
  seedRow(call, { family: '写断言', typeName: '办公', intent: '写断言铺底', action: '按契约逐字段写断言' })
  const merged = invoke('engram_family', { action: 'merge', names: ['跑校验'], newName: '写断言' })
  assert.equal(merged.ok, true, `合并夹具应成功：${JSON.stringify(merged)}`)
  const target = familyEntry(dir, '写断言')
  assert.deepEqual(target.retired, ['跑校验'], `合并后目标族应记 retired：${JSON.stringify(target)}`)

  const out = call('engram_record', {
    intent: '合并后用来源名重记',
    action: '按分母口径统计失败数（来源名）',
    outcome: 'success',
    family: '跑校验',
    typeName: '开发',
    force: true,
  })
  assert.ok(out.id, `来源族名记录应成功：${JSON.stringify(out)}`)
  assert.equal(rowOf(dir, out.id).family, '写断言', '来源族名应并入目标族「写断言」')
  assert.deepEqual(familyNamesOf(dir), ['写断言'], `注册表不应有来源族：${JSON.stringify(familyNamesOf(dir))}`)
  const recall = call('engram_recall', { family: '写断言' })
  assert.ok(recall.count >= 2, `合并后目标族应能取到全部行，实际 ${recall.count}`)
})

check('[缺陷] C4 推导族名（不给 family）绕开 retired 归一：改名后旧族名复活成幽灵族、召回分裂', () => {
  const { dir, call, invoke } = newLib('record-derived-old')
  seedRow(call, { family: '定位问题', intent: '定位铺底', action: '定位页差异到最小差异' })
  const renamed = invoke('engram_family', { action: 'rename', family: '定位问题', newName: '定位缺陷' })
  assert.equal(renamed.ok, true, `改名夹具应成功：${JSON.stringify(renamed)}`)
  const registry = registryOf(dir)
  assert.deepEqual(registry, [{ id: registry[0].id, name: '定位缺陷', aliases: [], retired: ['定位问题'] }], `改名后注册表应记 retired：${JSON.stringify(registry)}`)

  const out = call('engram_record', {
    intent: '改名后按推导族记录',
    action: '定位第二处页差异',
    outcome: 'success',
    typeName: '开发',
  })
  assert.ok(out.id, `推导族记录应成功：${JSON.stringify(out)}`)
  const rows = rowsOf(dir)
  const derived = rows.find((row) => row.id === out.id)
  const problems = []
  if (derived.family !== '定位缺陷') {
    problems.push(`推导族行落在「${derived.family}」，预期并入当前族「定位缺陷」`)
  }
  if (familyNamesOf(dir).includes('定位问题')) problems.push(`注册表出现已退休旧族名：${JSON.stringify(familyNamesOf(dir))}`)
  const families = call('engram_family', { action: 'list' }).families.map((item) => item.family)
  if (families.includes('定位问题')) problems.push(`族清单把旧名复活成活跃族：${JSON.stringify(families)}`)
  const byOld = invoke('engram_recall', { family: '定位问题' })
  if (byOld.ok === true && byOld.value.count > 0) problems.push(`按旧名仍召回到 ${byOld.value.count} 条（召回按行族名分桶，已分裂）`)
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：改名/合并后旧族名在任何记录路径（含不给 family 的推导路径）都只能并入当前族，`
    + '不能重新落成旧族行（tools.js 只把显式 family 换成了 effectiveFamily，store 推导那条没做 retired 归一）',
  )
})

check('C5 旧名 + 旧方向：按方向先拒，文案点出方向归属族与记录族，库零变化', () => {
  const { dir, call, invoke } = newLib('record-old-direction')
  const seed = seedRow(call, { family: '跑测试', intent: '跑测试方向铺底', action: '跑测试并核对方向铺底' })
  const labeled = invoke('engram_type', { action: 'label', id: seed.id, labels: ['回归断言'], facet: 'direction', family: '跑测试' })
  assert.equal(labeled.ok, true, `方向登记夹具应成功：${JSON.stringify(labeled)}`)
  assert.equal(directionFamilyOf('回归断言'), '跑测试', '夹具前提：方向先挂在旧族名下')
  const renamed = invoke('engram_family', { action: 'rename', family: '跑测试', newName: '回归校验' })
  assert.equal(renamed.ok, true, `改名夹具应成功：${JSON.stringify(renamed)}`)
  assert.equal(directionFamilyOf('回归断言'), '回归校验', '改名应把方向归属迁到新族')

  const before = snapshotDir(dir)
  const attempt = invoke('engram_record', {
    intent: '改名后旧名配旧方向',
    action: '按契约逐字段写断言（旧名旧方向）',
    outcome: 'success',
    family: '跑测试',
    context: ['回归断言'],
    typeName: '开发',
    force: true,
  })
  assert.equal(attempt.ok, true, `工具应返回 skipped 回执而不是抛错：${JSON.stringify(attempt)}`)
  assert.equal(attempt.value.skipped, true, `旧名 + 旧方向应按方向先拒：${JSON.stringify(attempt.value)}`)
  const reason = String(attempt.value.reason || '')
  assert.match(reason, /方向「回归断言」/u, `拒记文案应点出方向名：${reason}`)
  assert.match(reason, /回归校验/u, `拒记文案应点出方向归属族（新族）：${reason}`)
  assert.match(reason, /跑测试/u, `拒记文案应点出记录族（旧名）：${reason}`)
  assert.deepEqual(snapshotDir(dir), before, '被拒的记录不得写行/词表/注册表')
  assert.equal(rowsOf(dir).filter((row) => row.intent === '改名后旧名配旧方向').length, 0, '被拒的记录不得落库')
})

check('C6 旧名 + 只挂在旧名下的方向（旧词表残留）：行并入新族，方向摘除写进 tagWarning', () => {
  const { dir, call, invoke } = newLib('record-old-hung-direction')
  seedRow(call, { family: '跑测试', intent: '跑测试吊挂方向铺底', action: '跑测试并核对吊挂方向铺底' })
  const renamed = invoke('engram_family', { action: 'rename', family: '跑测试', newName: '回归校验' })
  assert.equal(renamed.ok, true, `改名夹具应成功：${JSON.stringify(renamed)}`)
  // 模拟旧版/外部写下的词表：方向仍挂在已退休的旧名下（rename 的迁移不会追溯这种后写条目）。
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '跑测试' })
  assert.equal(directionFamilyOf('契约断言'), '跑测试', '夹具前提：方向归属仍是旧名')

  const out = call('engram_record', {
    intent: '旧名配旧名下新方向',
    action: '按契约逐字段写断言（旧名下方向）',
    outcome: 'success',
    family: '跑测试',
    context: ['契约断言'],
    typeName: '开发',
    force: true,
  })
  assert.ok(out.id, `旧名 + 旧名下方向应并入新族而不是凭空拒掉：${JSON.stringify(out)}`)
  const row = rowOf(dir, out.id)
  assert.equal(row.family, '回归校验', `行应并入新族「回归校验」，实际「${row.family}」`)
  assert.equal(Array.isArray(row.context) && row.context.includes('契约断言'), false, '落库行不应带着不属于当前族的方向')
  assert.match(String(out.tagWarning || ''), /契约断言/u, `方向被摘除必须写进回执（不能静默丢）：${JSON.stringify(out)}`)
})

/* ================================================================== */
/* D. flat 增量写（直接驱动 writeTypeShards）                            */
/* ================================================================== */

/** 两类型同族 + 另一族：flat 布局下用来验「按族聚合、保留未触及行」。 */
function flatFixture(tag) {
  const { dir, call } = newLib(tag)
  seedRow(call, { family: '跑测试', typeName: '开发', intent: '跑测试做法甲', action: '跑测试并核对断言甲' })
  seedRow(call, { family: '跑测试', typeName: '开发', intent: '跑测试做法乙', action: '跑测试并核对断言乙' })
  seedRow(call, { family: '跑测试', typeName: '办公', intent: '跑测试做法丙', action: '跑测试并核对断言丙' })
  seedRow(call, { family: '写断言', typeName: '办公', intent: '写断言做法丁', action: '按契约逐字段写断言丁' })
  writeStore(dir, readStore(dir))
  const rows = rowsOf(dir)
  assert.equal(rows.length, 4, `夹具应落 4 行，实际 ${rows.length}`)
  const devId = typeIdOf(rows, '开发')
  const officeId = typeIdOf(rows, '办公')
  return { dir, call, rows, devId, officeId, rowsOfType: (id) => rows.filter((row) => String(row.typeId) === String(id)) }
}

check('D1 flat 增量写（单 touched）：族文件 = touched 行 + 磁盘未触及类型同族行，写后 readStore 可读', () => {
  const fx = flatFixture('flat-single')
  const touchedRows = fx.rowsOfType(fx.devId).map((row) => (row.family === '跑测试' ? { ...row, note: '增量写的说明' } : row))
  const next = writeTypeShards(fx.dir, readManifest(fx.dir), { touchedTypeIds: [fx.devId], rowsByType: { [fx.devId]: touchedRows } })

  const buckets = next.buckets.filter((bucket) => bucket.family === '跑测试')
  assert.equal(buckets.length, 1, `flat 下同族应只有一个族文件登记，实际 ${buckets.length}：${JSON.stringify(next.buckets.map((b) => b.file))}`)
  const bucket = buckets[0]
  assert.equal(bucket.count, 3, `族文件应含 touched(2) + 未触及(1) 共 3 行，声明 ${bucket.count}`)
  const ids = idsOfLines(fx.dir, bucket.file)
  assert.equal(ids.length, 3, `族文件实际 ${ids.length} 行`)
  assert.equal(new Set(ids).size, ids.length, `族文件里 id 重复：${JSON.stringify(ids)}`)
  for (const row of fx.rows.filter((item) => item.family === '跑测试')) {
    assert.ok(ids.includes(row.id), `未触及类型的同族行被丢了：${row.id}（${row.typeName}）`)
  }

  clearStoreReadCache(fx.dir)
  const after = readStore(fx.dir)
  assert.equal(after.experiences.length, 4, `写后 readStore 应可读且行数不变，实际 ${after.experiences.length}`)
  const noteRow = after.experiences.find((row) => row.id === touchedRows.find((item) => item.family === '跑测试').id)
  assert.equal(noteRow.note, '增量写的说明', '增量写改的字段应落盘并可读回')
})

check('D2 flat 增量写（两 touched 同族）：仍是一个族文件、一个桶，两类型行都在（不互相覆盖）', () => {
  const fx = flatFixture('flat-two-touched')
  const next = writeTypeShards(fx.dir, readManifest(fx.dir), {
    touchedTypeIds: [fx.devId, fx.officeId],
    rowsByType: { [fx.devId]: fx.rowsOfType(fx.devId), [fx.officeId]: fx.rowsOfType(fx.officeId) },
  })
  const buckets = next.buckets.filter((bucket) => bucket.family === '跑测试')
  assert.equal(buckets.length, 1, `两个 touched 类型同族也应只登记一个文件：${JSON.stringify(next.buckets.map((b) => [b.file, b.typeId]))}`)
  assert.equal(buckets[0].count, 3, `两 touched 同族应聚合 3 行，声明 ${buckets[0].count}`)
  const ids = idsOfLines(fx.dir, buckets[0].file)
  assert.equal(ids.length, 3, `族文件实际 ${ids.length} 行`)
  assert.deepEqual(new Set(ids), new Set(fx.rows.filter((row) => row.family === '跑测试').map((row) => row.id)), '族文件应包含两类型的全部同族行')
  clearStoreReadCache(fx.dir)
  assert.equal(readStore(fx.dir).experiences.length, 4, '两 touched 写后 readStore 仍应读到 4 行')
})

check('D3 flat 增量写：manifest.buckets / 根 _index.json / 分片正文逐字段一致且按文件去重', () => {
  const fx = flatFixture('flat-consistency')
  const touchedRows = fx.rowsOfType(fx.devId).map((row) => (row.family === '跑测试' ? { ...row, G: 0.66 } : row))
  const next = writeTypeShards(fx.dir, readManifest(fx.dir), { touchedTypeIds: [fx.devId], rowsByType: { [fx.devId]: touchedRows } })

  const problems = []
  const bucketFiles = next.buckets.map((bucket) => String(bucket.file))
  if (new Set(bucketFiles).size !== bucketFiles.length) problems.push(`manifest.buckets 同一文件登记多次：${JSON.stringify(bucketFiles)}`)

  let index = null
  try {
    index = JSON.parse(fs.readFileSync(path.join(fx.dir, LIBRARY_DIR, '_index.json'), 'utf8'))
  } catch (error) {
    problems.push(`根 _index.json 读不到：${error && error.message ? error.message : error}`)
  }
  if (index !== null) {
    const indexFiles = index.families.map((entry) => String(entry.file))
    if (new Set(indexFiles).size !== indexFiles.length) problems.push(`根索引同一文件登记多次：${JSON.stringify(indexFiles)}`)
    if (indexFiles.slice().sort().join('|') !== bucketFiles.slice().sort().join('|')) {
      problems.push(`根索引文件集合 ${JSON.stringify(indexFiles)} 与 manifest.buckets ${JSON.stringify(bucketFiles)} 不一致`)
    }
    if (index.total !== 4) problems.push(`根索引 total=${index.total}，预期 4`)
    if (index.unfiled !== 0) problems.push(`根索引 unfiled=${index.unfiled}，预期 0`)
    for (const bucket of next.buckets) {
      const entry = index.families.find((item) => item.file === bucket.file)
      if (entry === undefined) {
        problems.push(`manifest 桶未进根索引：${bucket.file}`)
        continue
      }
      for (const key of ['family', 'count', 'bytes', 'hash', 'latestTs']) {
        if (entry[key] !== bucket[key]) problems.push(`${bucket.file} ${key}: _index=${JSON.stringify(entry[key])} manifest=${JSON.stringify(bucket[key])}`)
      }
      let text = ''
      try {
        text = fs.readFileSync(path.join(fx.dir, bucket.file), 'utf8')
      } catch (error) {
        problems.push(`分片读不到：${bucket.file}（${error && error.message ? error.message : error}）`)
        continue
      }
      const lines = text.split('\n').filter((line) => line.trim() !== '')
      if (Number(bucket.count) !== lines.length) problems.push(`${bucket.file} 声明 count=${bucket.count}，实际 ${lines.length} 行`)
      if (Number(bucket.bytes) !== Buffer.byteLength(text, 'utf8')) problems.push(`${bucket.file} 声明 bytes=${bucket.bytes}，实际 ${Buffer.byteLength(text, 'utf8')}`)
      if (String(bucket.hash) !== createHash('sha1').update(text).digest('hex')) problems.push(`${bucket.file} hash 与正文 sha1 不符`)
    }
  }
  assert.equal(problems.length, 0, `${problems.slice(0, 8).join('；')}${problems.length > 8 ? `；…共 ${problems.length} 处` : ''}`)
  clearStoreReadCache(fx.dir)
  assert.equal(readStore(fx.dir).experiences.length, 4, '写后 readStore 应仍读到 4 行')
})

check('D4 flat 增量写：touched 类型清空后族文件与桶登记一起回收，无 .bak 残留', () => {
  const fx = flatFixture('flat-gc')
  // 两个 touched 类型都提交自己的全部行，但「跑测试」的行被清空（改名/改族后只剩「写断言」）。
  const devKeep = fx.rowsOfType(fx.devId).filter((row) => row.family === '写断言')
  const officeKeep = fx.rowsOfType(fx.officeId).filter((row) => row.family === '写断言')
  assert.equal(devKeep.length + officeKeep.length, 1, '夹具应只剩 1 条「写断言」行')
  const staleFile = readManifest(fx.dir).buckets.find((bucket) => bucket.family === '跑测试').file
  const next = writeTypeShards(fx.dir, readManifest(fx.dir), {
    touchedTypeIds: [fx.devId, fx.officeId],
    rowsByType: { [fx.devId]: devKeep, [fx.officeId]: officeKeep },
  })
  assert.equal(fs.existsSync(path.join(fx.dir, staleFile)), false, `清空后的族文件应被回收：${staleFile}`)
  assert.equal(next.buckets.some((bucket) => bucket.family === '跑测试'), false, `清空后 manifest 仍登记「跑测试」：${JSON.stringify(next.buckets.map((b) => b.file))}`)
  assert.equal(next.buckets.some((bucket) => bucket.family === '写断言' && Number(bucket.count) === 1), true, `保留族应登记 1 行：${JSON.stringify(next.buckets.map((b) => [b.file, b.count]))}`)
  const leftovers = fs.readdirSync(path.join(fx.dir, LIBRARY_DIR)).filter((name) => name.includes('.bak'))
  assert.deepEqual(leftovers, [], `族文件 GC 不应留 .bak：${JSON.stringify(leftovers)}`)
  clearStoreReadCache(fx.dir)
  assert.equal(readStore(fx.dir).experiences.length, 1, '清空后 readStore 应只读到 1 行')
})

check('D5 flat 增量写守卫：rowsByType 里未声明的类型直接拒，库零变化', () => {
  const fx = flatFixture('flat-guard')
  const before = snapshotDir(fx.dir)
  assert.throws(
    () => writeTypeShards(fx.dir, readManifest(fx.dir), {
      touchedTypeIds: [fx.devId],
      rowsByType: { [fx.devId]: fx.rowsOfType(fx.devId), [fx.officeId]: fx.rowsOfType(fx.officeId) },
    }),
    /不在 touchedTypeIds/u,
    'rowsByType 声明 touched 之外的类型必须拒（局部写不许碰没声明的类型）',
  )
  assert.deepEqual(snapshotDir(fx.dir), before, '被拒的局部写不得改库')
})

/* ================================================================== */
/* E. assign 摘方向回执 + 旧名写入口回归                                */
/* ================================================================== */

/** 一条「跑测试」族 + 已登记方向「回归断言」的行，再挂一个主题标签。 */
function directionRowFixture(tag, { topic } = {}) {
  const { dir, call, invoke } = newLib(tag)
  const seed = seedRow(call, { family: '跑测试', intent: `${tag}方向铺底`, action: '跑测试并核对方向铺底' })
  const labeled = invoke('engram_type', { action: 'label', id: seed.id, labels: ['回归断言'], facet: 'direction', family: '跑测试' })
  assert.equal(labeled.ok, true, `方向登记夹具应成功：${JSON.stringify(labeled)}`)
  const out = call('engram_record', {
    intent: `${tag}带方向记录`,
    action: topic === true ? '跑测试并核对带方向断言' : '跑测试并核对只有方向',
    outcome: 'success',
    family: '跑测试',
    context: topic === true ? ['回归断言', '课件'] : ['回归断言'],
    typeName: '开发',
    force: true,
  })
  assert.ok(out.id, `带方向记录应成功：${JSON.stringify(out)}`)
  return { dir, call, invoke, id: out.id, seedId: seed.id }
}

check('E1 assign 摘跨族方向：回执给 droppedDirections + directionWarning，行标签清理并落盘', () => {
  const fx = directionRowFixture('assign-drop', { topic: true })
  const out = fx.invoke('engram_family', { action: 'assign', ids: [fx.id], family: '写断言' })
  assert.equal(out.ok, true, `assign 应成功：${JSON.stringify(out)}`)
  const receipt = out.value
  assert.equal(receipt.target, '写断言')
  assert.equal(receipt.changed, 1)
  assert.deepEqual(receipt.droppedDirections, ['回归断言'], `droppedDirections=${JSON.stringify(receipt.droppedDirections)}，预期只摘方向`)
  const warning = String(receipt.directionWarning || '')
  assert.ok(warning.includes('写断言'), `directionWarning 应点出目标族：${warning}`)
  assert.ok(warning.includes('回归断言'), `directionWarning 应点出被摘的方向：${warning}`)
  assert.match(warning, /摘除/u, `directionWarning 应说明是摘除：${warning}`)

  const row = rowOf(fx.dir, fx.id)
  assert.equal(row.family, '写断言', 'assign 后行族名应更新')
  assert.equal(row.actionFamily, '写断言', 'assign 后 actionFamily 也应更新')
  assert.deepEqual(row.context, ['课件'], `行标签应只摘掉跨族方向，主题保留：${JSON.stringify(row.context)}`)
})

check('E2 assign 不摘时不告警：无方向标签或目标族名归一后相同 → droppedDirections 空且无 directionWarning', () => {
  const fx = directionRowFixture('assign-keep-same')
  const same = fx.invoke('engram_family', { action: 'assign', ids: [fx.id], family: '  跑 测试 ' })
  assert.equal(same.ok, true, `assign 到同一族（空白变体）应成功：${JSON.stringify(same)}`)
  assert.deepEqual(same.value.droppedDirections, [], `目标是同一族时不应摘方向：${JSON.stringify(same.value)}`)
  assert.equal(same.value.directionWarning, undefined, `不摘方向时不应给 directionWarning：${JSON.stringify(same.value)}`)
  assert.deepEqual(rowOf(fx.dir, fx.id).context, ['回归断言'], '目标族名归一后相同，方向应保留')

  // 只有主题标签的行：换族也不摘、不告警。
  const plain = fx.call('engram_record', {
    intent: '只有主题标签的做法',
    action: '记录只有主题标签的经验',
    outcome: 'success',
    family: '跑测试',
    context: ['课件'],
    typeName: '开发',
    force: true,
  })
  assert.ok(plain.id, `铺底应成功：${JSON.stringify(plain)}`)
  const moved = fx.invoke('engram_family', { action: 'assign', ids: [plain.id], family: '写断言' })
  assert.equal(moved.ok, true, `assign 普通标签行应成功：${JSON.stringify(moved)}`)
  assert.deepEqual(moved.value.droppedDirections, [], `没有方向时 droppedDirections 应为空：${JSON.stringify(moved.value)}`)
  assert.equal(moved.value.directionWarning, undefined, '没有方向时不应告警')
  assert.deepEqual(rowOf(fx.dir, plain.id).context, ['课件'], '主题标签不能被误摘')
})

check('E3 assign 多行摘方向：droppedDirections 去重，各行只摘自己的跨族方向', () => {
  const fx = directionRowFixture('assign-multi')
  const second = fx.call('engram_record', {
    intent: '第二条带方向记录',
    action: '跑测试并核对第二条带方向断言',
    outcome: 'success',
    family: '跑测试',
    context: ['回归断言', '课件'],
    typeName: '办公',
    force: true,
  })
  assert.ok(second.id, `第二条铺底应成功：${JSON.stringify(second)}`)
  const out = fx.invoke('engram_family', { action: 'assign', ids: [fx.id, second.id], family: '写断言' })
  assert.equal(out.ok, true, `批量 assign 应成功：${JSON.stringify(out)}`)
  assert.equal(out.value.changed, 2)
  assert.deepEqual(out.value.droppedDirections, ['回归断言'], `同名方向只报一次：${JSON.stringify(out.value.droppedDirections)}`)
  assert.deepEqual(rowOf(fx.dir, fx.id).context, [], '第一条应只留空标签集')
  assert.deepEqual(rowOf(fx.dir, second.id).context, ['课件'], '第二条应保留主题标签')
})

check('[缺陷] E4 assign 到已退休旧名：复活幽灵旧族、注册表同名两条、写路径归一新族而读/召回按旧族', () => {
  const { dir, call, invoke } = newLib('assign-retired')
  const seed = seedRow(call, { family: '跑测试', intent: '跑测试铺底', action: '跑测试并核对铺底断言' })
  const renamed = invoke('engram_family', { action: 'rename', family: '跑测试', newName: '回归校验' })
  assert.equal(renamed.ok, true, `改名夹具应成功：${JSON.stringify(renamed)}`)
  const before = registryOf(dir)
  assert.deepEqual(before.map((entry) => entry.name), ['回归校验'], `改名后应只剩新族：${JSON.stringify(before)}`)

  const assigned = invoke('engram_family', { action: 'assign', ids: [seed.id], family: '跑测试' })
  const problems = []
  if (assigned.ok === false) {
    // 允许的实现：明确拒绝（提示旧名已并入新族）。
  } else {
    const row = rowOf(dir, seed.id)
    const registry = registryOf(dir)
    const names = registry.map((entry) => entry.name)
    if (new Set(names).size !== names.length) problems.push(`注册表出现同名两条：${JSON.stringify(names)}`)
    if (names.includes('跑测试')) problems.push(`注册表把已退休旧名重新登记：${JSON.stringify(names)}`)
    if (row.family !== '回归校验') problems.push(`行落在「${row.family}」，预期并入当前族「回归校验」（或 assign 直接拒）`)
    const canonical = canonicalFamilyName(registry, row.family)
    if (canonical !== row.family) problems.push(`行族名「${row.family}」归一到「${canonical}」，读路径与写路径分裂`)
    const recallNew = invoke('engram_recall', { family: '回归校验' })
    if (recallNew.ok !== true || recallNew.value.count < 1) problems.push(`按当前族名召回取不到这条行：${JSON.stringify(recallNew).slice(0, 200)}`)
  }
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：assign 的目标族名也要先过 retired 归一（或明确拒绝并指向新族），`
    + '不能把行写回已退休旧族、也不能让注册表出现同名两条（family-tools.js assign 只做 checkName，tools.js 只 ensureFamilyEntry 按名查）',
  )
})

check('[缺陷] E5 engram_family create 已退休旧名：created=true + 注册表同名两条，新建族随后被 canonical 劫持', () => {
  const { dir, call, invoke } = newLib('create-retired')
  seedRow(call, { family: '跑测试', intent: '跑测试铺底', action: '跑测试并核对铺底断言' })
  const renamed = invoke('engram_family', { action: 'rename', family: '跑测试', newName: '回归校验' })
  assert.equal(renamed.ok, true, `改名夹具应成功：${JSON.stringify(renamed)}`)

  const created = invoke('engram_family', { action: 'create', family: '跑测试' })
  assert.equal(created.ok, true, `create 夹具应返回回执：${JSON.stringify(created)}`)
  const problems = []
  const registry = registryOf(dir)
  const names = registry.map((entry) => entry.name)
  if (new Set(names).size !== names.length) problems.push(`注册表出现同名两条：${JSON.stringify(names)}`)
  if (created.value.created === true) {
    // 既然回执说「新族已登记」，就应当是可写到的当前族。
    if (canonicalFamilyName(registry, '跑测试') !== '跑测试') {
      problems.push(`create 回执称已登记，但 canonical(跑测试)=${JSON.stringify(canonicalFamilyName(registry, '跑测试'))}，新建的族永远收不到行`)
    }
    const rec = call('engram_record', {
      intent: '新建旧名族后记录',
      action: '新建旧名族后核对一条断言',
      outcome: 'success',
      family: '跑测试',
      typeName: '开发',
      force: true,
    })
    assert.ok(rec.id, `记录应成功：${JSON.stringify(rec)}`)
    const row = rowOf(dir, rec.id)
    if (row.family !== '跑测试') problems.push(`回执说「跑测试」已登记，记录却落在「${row.family}」（写路径被旧族的 retired 名单劫持）`)
  }
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：已退休旧名不能再用 engram_family create 重新登记成同名新族`
    + '（应拒收并指向新族，或幂等返回新族），注册表也不允许出现两个同名族',
  )
})

/* ================================================================== */
/* F. 新角度：方向词被「写入即登记」抢注，label 静默丢面                  */
/* ================================================================== */

check('[缺陷] F1 engram_type label(facet=direction) 对已自动登记为 topic 的标签静默丢面，方向校验与 assign 摘除失效', () => {
  const { dir, call, invoke } = newLib('label-facet-race')
  // 0.26「写入即登记」：记录时 context 里的未知词先被推断成 topic 登记。
  const row = call('engram_record', {
    intent: '先把方向词写进 context',
    action: '按契约逐字段写断言（先写方向词）',
    outcome: 'success',
    family: '跑测试',
    context: ['回归断言'],
    typeName: '开发',
    force: true,
  })
  assert.ok(row.id, `记录应成功：${JSON.stringify(row)}`)
  const auto = readTagOverrides(dir).find((entry) => entry.name === '回归断言')
  assert.ok(auto, '夹具前提：未知标签应被写入即登记')

  const labeled = invoke('engram_type', { action: 'label', id: row.id, labels: ['回归断言'], facet: 'direction', family: '跑测试' })
  assert.equal(labeled.ok, true, `label 应成功返回：${JSON.stringify(labeled)}`)
  const after = readTagOverrides(dir).find((entry) => entry.name === '回归断言')
  const problems = []
  if (directionFamilyOf('回归断言') !== '跑测试') {
    problems.push(`label 回执说成功，但 directionFamilyOf=${JSON.stringify(directionFamilyOf('回归断言'))}（词表面=${JSON.stringify(after && after.facet)}，归属族=${JSON.stringify(after && after.family)}）`)
  }
  if (after !== undefined && after.facet !== 'direction') problems.push(`词表面仍是「${after.facet}」，facet=direction 被静默丢弃`)
  const cross = invoke('engram_record', {
    intent: '跨族引用该方向',
    action: '写断言并核对跨族方向',
    outcome: 'success',
    family: '写断言',
    context: ['回归断言'],
    typeName: '开发',
    force: true,
  })
  if (cross.ok === true && cross.value.skipped !== true) problems.push('同一个词挂到别的族仍被接受（方向没被登记成受控标签，跨族校验形同无效）')
  const moved = invoke('engram_family', { action: 'assign', ids: [row.id], family: '写断言' })
  if (moved.ok === true && Array.isArray(moved.value.droppedDirections) && moved.value.droppedDirections.length === 0) {
    problems.push('assign 换族时没把它当方向摘除（droppedDirections 为空）')
  }
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：label 收到 facet=direction（且给了 family）时必须把标签登记成方向（或明确拒绝并说明已登记为 topic），`
    + '不能回执成功却把面丢掉——否则方向严格受控被「写入即登记」旁路，engram_record 跨族方向校验与 assign 摘除全部失效',
  )
})

/* ================================================================== */
/* 收尾                                                                */
/* ================================================================== */

resetTagOverridesForTests()
for (const dir of tempDirs) {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // 临时目录清不掉不影响结论
  }
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
