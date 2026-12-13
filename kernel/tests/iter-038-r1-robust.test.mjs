/**
 * 0.38 R1 健壮性对抗（记录链路与对象记录）
 *
 * 覆盖《计划书-0.38-记录链路与对象记录》§6「健壮性」判据与任务书的破坏清单：
 *  1. 族名非法（对象词/裸泛词/超长/斜杠冒号/纯数字版本）——engram_family / engram_record / engram_object 三条建族路径；
 *  2. 方向（族内场景标签）——未登记 / 跨族 / 空 / 超长 / 缺 family 的 engram_type label；
 *  3. 对象链畸形——chain 空数组/非数组、outcome 乱值、重名对象、branch when 为空；
 *  4. 词表坏文件——tag-registry.json 非法 JSON / 错形状 / 是目录，ensureTagOverrides 与 registrySnapshot 不崩；
 *  5. 并发——同一 dataDir 连续两次写不同经验，不丢不重；
 *  6. force 边界——force 能绕记录门槛，但不能让违规族名/违规方向落库。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（fs.mkdtempSync），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败消息直接可当缺陷复现记录；
 *  - [缺陷] 开头的用例断言的是计划书口径；失败即代表实现与计划书不一致（不是用例写错）。
 *
 * Run: node kernel/tests/iter-038-r1-robust.test.mjs
 * 退出码 0 = 全过。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { clearStoreReadCache, readStore } from '../store.js'
import { objectsFile, readObjects } from '../objects.js'
import { readCreatedFamilies } from '../family-tools.js'
import { readFamilyRegistry } from '../family-registry.js'
import { GENERIC_FAMILY_NAMES, normalizeFamilyName } from '../family-name.js'
import {
  directionFamilyOf,
  directionsOfFamily,
  ensureTagOverrides,
  facetOf,
  registrySnapshot,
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
    console.log(`       复现命令：node kernel/tests/iter-038-r1-robust.test.mjs`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

const temps = []
function newDir(tag) {
  // 词表覆盖是进程级单例：每个用例先回到内建词，避免上一个夹具的方向标签串味。
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-r1-${tag}-`))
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

/** 读当前库的全部经验行（先清读缓存，避免工具写后读旧值）。 */
function rowsOf(dataDir) {
  clearStoreReadCache(dataDir)
  return readStore(dataDir).experiences
}

function rowOf(dataDir, id) {
  return rowsOf(dataDir).find((row) => row.id === id)
}

function assertNoFamily(dataDir, family, label) {
  const hit = rowsOf(dataDir).filter((row) => row.family === family)
  assert.equal(hit.length, 0, `${label}：违规族「${family}」仍落库 ${hit.length} 条：${JSON.stringify(hit.map((row) => ({ id: row.id, family: row.family })))}`)
}

const BAD_OBJECT_FAMILIES = ['代码', '课件', '脚本']
const BAD_GENERIC_FAMILIES = ['执行', '校验', '操作', '处理']
const BAD_PATH_FAMILIES = ['a/b', 'a:b', '1.2.3']
const LONG_FAMILY = '一二三四五六七八九十十一十二三' // 13 字，上限 12

/* ------------------------------------------------------------------ */
/* 1. 族名非法：engram_family create                                      */
/* ------------------------------------------------------------------ */

check('engram_family create 拒绝对象词（代码/课件/脚本），且不登记任何族', () => {
  const dir = newDir('family-object-word')
  const call = makeTools(dir)
  for (const family of BAD_OBJECT_FAMILIES) {
    assert.throws(
      () => call('engram_family', { action: 'create', family }),
      /对象词/u,
      `族名「${family}」应被拒（对象词不能当族名）`,
    )
  }
  assert.deepEqual(readCreatedFamilies(dir), [], '非法 create 不应写空族登记表')
  assert.deepEqual(readFamilyRegistry(dir).map((entry) => entry.name), [], '非法 create 不应写族 id 注册表')
})

check('engram_family create 拒绝裸泛词（执行/校验/操作/处理）', () => {
  const dir = newDir('family-generic-word')
  const call = makeTools(dir)
  for (const family of BAD_GENERIC_FAMILIES) {
    assert.throws(
      () => call('engram_family', { action: 'create', family }),
      /太泛/u,
      `族名「${family}」应被拒（裸泛词不能当族名）`,
    )
  }
  assert.deepEqual(readFamilyRegistry(dir).map((entry) => entry.name), [], '非法 create 不应写族 id 注册表')
})

check('engram_family create 拒绝超长族名（13 字 > 12 字上限）', () => {
  const dir = newDir('family-too-long')
  const call = makeTools(dir)
  assert.throws(() => call('engram_family', { action: 'create', family: LONG_FAMILY }), /最多 12 字/u)
  assert.deepEqual(readFamilyRegistry(dir).map((entry) => entry.name), [], '超长族名不应写族 id 注册表')
})

check('engram_family create 拒绝路径/冒号/纯数字版本（a/b、a:b、1.2.3）', () => {
  const dir = newDir('family-path-version')
  const call = makeTools(dir)
  for (const family of BAD_PATH_FAMILIES) {
    assert.throws(
      () => call('engram_family', { action: 'create', family }),
      /路径\/版本号/u,
      `族名「${family}」应被拒（路径/版本号不能当族名）`,
    )
  }
  assert.deepEqual(readFamilyRegistry(dir).map((entry) => entry.name), [], '非法 create 不应写族 id 注册表')
})

check('engram_family create 拒绝空 / 纯空白 / 保留名「未分族」', () => {
  const dir = newDir('family-blank-reserved')
  const call = makeTools(dir)
  for (const family of ['', '   ']) {
    assert.throws(() => call('engram_family', { action: 'create', family }), /族名不能为空/u, `入参 ${JSON.stringify(family)}`)
  }
  assert.throws(() => call('engram_family', { action: 'create', family: '未分族' }), /保留族名/u)
  assert.deepEqual(readFamilyRegistry(dir).map((entry) => entry.name), [], '非法 create 不应写族 id 注册表')
})

check('[缺陷] 族名版本号拒绝必须覆盖 v 前缀：engram_family create / engram_object 步都应拒 v1.2.3', () => {
  const dir = newDir('family-version-v')
  const call = makeTools(dir)
  assert.throws(
    () => call('engram_family', { action: 'create', family: 'v1.2.3' }),
    /路径\/版本号|版本号/u,
    'v1.2.3 与 1.2.3 一样是版本号，不应能建族；当前 create 成功',
  )
  assert.throws(
    () => call('engram_object', { action: 'create', object: '版本族对象', chain: [{ family: 'v1.2.3' }] }),
    /路径\/版本号|版本号/u,
    'v1.2.3 作为对象步族名也应被拒；当前可能自动建出违规族',
  )
})

check('engram_family rename / merge / assign 的目标族名同样过校验，且不改动存量行', () => {
  const dir = newDir('family-target-invalid')
  const call = makeTools(dir)
  const receipt = call('engram_record', { intent: '构建产物的做法', action: '构建产物并核对哈希', outcome: 'success', family: '构建产物' })
  assert.ok(receipt.id, `铺底记录应成功：${JSON.stringify(receipt)}`)

  assert.throws(() => call('engram_family', { action: 'rename', family: '构建产物', newName: '代码' }), /对象词/u)
  assert.throws(() => call('engram_family', { action: 'merge', names: ['构建产物'], newName: '执行' }), /太泛/u)
  assert.throws(() => call('engram_family', { action: 'assign', ids: [receipt.id], family: '代码' }), /对象词/u)
  assert.equal(rowOf(dir, receipt.id).family, '构建产物', '被拒的 assign/rename/merge 不应改动存量行的族')
})

/* ------------------------------------------------------------------ */
/* 2. 族名非法：engram_record / engram_object                                */
/* ------------------------------------------------------------------ */

check('engram_record 显式违规族名（未传 force）返回 skipped，且不落库', () => {
  const dir = newDir('record-family-invalid')
  const call = makeTools(dir)
  for (const family of ['代码', '执行', LONG_FAMILY, 'a/b', '1.2.3']) {
    const out = call('engram_record', {
      intent: `违规族拒记 ${family}`,
      action: `按流程做一些具体的事 ${family}`,
      outcome: 'success',
      family,
    })
    assert.equal(out.skipped, true, `显式族名「${family}」应被拒记，实际回执：${JSON.stringify(out)}`)
    assertNoFamily(dir, family, 'engram_record 非 force')
  }
  assert.equal(rowsOf(dir).length, 0, '全部被拒记时库应保持 0 条')
})

check('[缺陷] engram_record 的 force 不得让违规族名落库（门槛可绕、族名合法性不可绕）', () => {
  const dir = newDir('record-force-bad-family')
  const call = makeTools(dir)
  const accepted = []
  for (const family of ['代码', '执行', LONG_FAMILY, 'a/b', '1.2.3']) {
    const out = call('engram_record', {
      intent: `force 违规族 ${family}`,
      action: `按流程再做一些具体的事 ${family}`,
      outcome: 'success',
      family,
      force: true,
    })
    if (out.skipped === true) continue
    accepted.push({ family, id: out.id, storedFamily: rowOf(dir, out.id) && rowOf(dir, out.id).family })
  }
  assert.deepEqual(accepted, [], `force 后违规族名仍落库：${JSON.stringify(accepted)}；预期这些族名全部返回 skipped`)
})

check('[缺陷] engram_record 由动作标签推导出的族名不得是泛词（泛词不许落库）', () => {
  const dir = newDir('record-derived-generic')
  const call = makeTools(dir)
  const out = call('engram_record', {
    intent: '推导族测试：只给动作标签不给 family',
    action: '按流程把改动交给远端并确认结果',
    outcome: 'success',
    context: ['校验'],
  })
  const row = out.id ? rowOf(dir, out.id) : undefined
  const family = row && row.family
  const generic = family !== undefined && GENERIC_FAMILY_NAMES.includes(normalizeFamilyName(family))
  assert.ok(
    out.skipped === true || !generic,
    `推导出的族不得是泛词（应跳过泛词动作标签、落 specificFamilyOf 或未分族）；实际 family=${family}，回执=${JSON.stringify(out)}`,
  )
})

check('engram_object 步族名非法时拒收，且不建对象 / 不登记族 id（不绕过 engram_family 校验）', () => {
  const dir = newDir('object-family-invalid')
  const call = makeTools(dir)
  const cases = [
    ['代码', /对象词/u],
    ['执行', /太泛/u],
    [LONG_FAMILY, /最多 12 字/u],
    ['a/b', /路径\/版本号/u],
    ['1.2.3', /路径\/版本号/u],
    ['未分族', /保留族名/u],
  ]
  for (const [family, pattern] of cases) {
    assert.throws(
      () => call('engram_object', { action: 'create', object: `非法族对象-${family}`, chain: [{ family }] }),
      pattern,
      `对象步族名「${family}」应被拒`,
    )
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '被拒的 create 不应写出 objects.jsonl')
  assert.deepEqual(readFamilyRegistry(dir).map((entry) => entry.name), [], '被拒的 create 不应自动登记族 id')
})

/* ------------------------------------------------------------------ */
/* 3. 方向（族内场景标签）                                             */
/* ------------------------------------------------------------------ */

check('engram_type label 登记方向：缺 family / family 是违规族名 都报错', () => {
  const dir = newDir('label-direction-invalid')
  const call = makeTools(dir)
  const receipt = call('engram_record', { intent: '写契约断言的做法', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  assert.ok(receipt.id)

  assert.throws(
    () => call('engram_type', { action: 'label', id: receipt.id, labels: '新方向甲', facet: 'direction' }),
    /family/u,
    '登记方向缺 family 应报错',
  )
  assert.throws(
    () => call('engram_type', { action: 'label', id: receipt.id, labels: '新方向乙', facet: 'direction', family: '代码' }),
    /对象词/u,
    'family 是对象词时应报错（家族名校验不能漏）',
  )
  assert.equal(directionsOfFamily('代码').length, 0, '被拒的方向登记不应落进词表')
})

check('engram_type label 把方向挂到别的族的经验上：归属族不符必须报错', () => {
  const dir = newDir('label-direction-cross-family')
  const call = makeTools(dir)
  const receipt = call('engram_record', { intent: '写契约断言的做法', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  saveTagOverride(dir, { name: '测例先行', facet: 'direction', family: '跑校验' })

  assert.throws(
    () => call('engram_type', { action: 'label', id: receipt.id, labels: '测例先行' }),
    /不符/u,
    '方向「测例先行」属于族「跑校验」，挂到「写断言」经验上应报错',
  )
  assert.ok(!(rowOf(dir, receipt.id).context || []).includes('测例先行'), '被拒的方向不应写进经验 context')
})

check('[缺陷] engram_record 引用其他族的方向标签必须拒收或提示（记录路径同样受控）', () => {
  const dir = newDir('record-direction-cross-family')
  const call = makeTools(dir)
  saveTagOverride(dir, { name: '测例先行', facet: 'direction', family: '跑校验' })

  const out = call('engram_record', {
    intent: '写断言的做法：引用别的族的方向',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
    context: ['测例先行'],
  })
  const row = out.id ? rowOf(dir, out.id) : undefined
  assert.ok(
    out.skipped === true || /不符|不属于|方向/u.test(String(out.tagWarning || '')),
    `跨族方向「测例先行」（属 跑校验）挂到「写断言」的 engram_record 应拒记或至少给方向告警；实际回执 ${JSON.stringify(out)}，落库 context=${JSON.stringify(row && row.context)}`,
  )
})

check('engram_record 引用本族已登记方向：正常接受（对照，证明校验可做）', () => {
  const dir = newDir('record-direction-same-family')
  const call = makeTools(dir)
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })

  const out = call('engram_record', {
    intent: '写契约断言的做法（本族方向）',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
    context: ['契约断言'],
  })
  assert.ok(out.id, `本族方向应可记录：${JSON.stringify(out)}`)
  const row = rowOf(dir, out.id)
  assert.ok(Array.isArray(row.context) && row.context.includes('契约断言'), `方向应落库：${JSON.stringify(row.context)}`)
  assert.equal(facetOf('契约断言'), 'direction', '方向标签必须仍是 direction 面')
  assert.equal(directionFamilyOf('契约断言'), '写断言')
})

check('[缺陷] engram_type label 登记方向时，family 必须已登记（行没有族也不能挂到不存在的族）', () => {
  const dir = newDir('label-direction-unregistered-family')
  const call = makeTools(dir)
  // 动作文本「斟酌措辞与节奏」推不出族 → 行没有 family，走 engram_type label 时 rowFamily='' 会跳过归属族比对。
  const receipt = call('engram_record', { intent: '某个还没分族的具体任务', action: '斟酌措辞与节奏', outcome: 'success' })
  assert.ok(receipt.id, `铺底记录应成功：${JSON.stringify(receipt)}`)
  const before = rowOf(dir, receipt.id)
  assert.equal(before.family, undefined, `铺底行必须无族才能打到该分支；实际 family=${before.family}`)

  let accepted = null
  try {
    accepted = call('engram_type', { action: 'label', id: receipt.id, labels: '自由方向X', facet: 'direction', family: '从未登记的族' })
  } catch (error) {
    accepted = null
    assert.match(String(error && error.message), /已登记|未登记|不存在|不符|family/u, `方向归属族未登记时应有明确拒收理由，实际报错：${error && error.message}`)
  }
  assert.equal(
    accepted,
    null,
    `方向归属族「从未登记的族」既无经验行也没登记，不应能登记方向；当前接受了 ${JSON.stringify(accepted)}，词表里已登记方向=${JSON.stringify(directionsOfFamily('从未登记的族'))}`,
  )
})

/* ------------------------------------------------------------------ */
/* 4. engram_object 链畸形                                                */
/* ------------------------------------------------------------------ */

check('chain 空数组 / 非数组 / null / 步不是对象：明确报「至少要有 1 步」或「每一步都要有族名」', () => {
  const dir = newDir('object-chain-malformed')
  const call = makeTools(dir)
  const cases = [
    ['空数组', [], /至少要有 1 步/u],
    ['对象', { family: '跑测试' }, /至少要有 1 步/u],
    ['字符串', '跑测试', /至少要有 1 步/u],
    ['null', null, /至少要有 1 步/u],
    ['null 步', [null], /每一步都要有族名/u],
    ['空族名步', [{ family: '   ' }], /每一步都要有族名/u],
  ]
  for (const [label, chain, pattern] of cases) {
    assert.throws(
      () => call('engram_object', { action: 'create', object: `畸形链-${label}`, chain }),
      pattern,
      `chain=${label} 应有明确报错`,
    )
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '畸形链不应写出 objects.jsonl')
})

check('outcome 乱值（great / 数字 / 布尔）在 create 与 append 都明确报错，且不落库', () => {
  const dir = newDir('object-outcome-invalid')
  const call = makeTools(dir)
  for (const outcome of ['great', 1, true]) {
    assert.throws(
      () => call('engram_object', { action: 'create', object: `坏结果-${String(outcome)}`, chain: [{ family: '跑测试', outcome }] }),
      /outcome 只能是/u,
      `outcome=${JSON.stringify(outcome)} 应被拒`,
    )
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '坏 outcome 不应写出 objects.jsonl')

  call('engram_object', { action: 'create', object: '好对象', chain: [{ family: '跑测试' }] })
  for (const outcome of ['great', -1]) {
    assert.throws(
      () => call('engram_object', { action: 'append', object: '好对象', chain: [{ family: '修复报错', outcome }] }),
      /outcome 只能是/u,
    )
  }
  assert.equal(readObjects(dir)[0].chains[0].steps.length, 1, 'append 被拒时原对象步数不应变化')
})

check('重名对象 create 拒绝（含空白归一后的重名），不覆盖已有对象', () => {
  const dir = newDir('object-duplicate')
  const call = makeTools(dir)
  call('engram_object', { action: 'create', object: '重名对象', chain: [{ family: '跑测试' }] })
  const first = readObjects(dir)[0]
  assert.throws(() => call('engram_object', { action: 'create', object: '重名对象', chain: [{ family: '安装依赖' }] }), /对象已存在/u)
  assert.throws(() => call('engram_object', { action: 'create', object: '  重名对象  ', chain: [{ family: '安装依赖' }] }), /对象已存在/u)
  const after = readObjects(dir)
  assert.equal(after.length, 1, '重名 create 不应新增对象')
  assert.equal(after[0].id, first.id, '重名 create 不应替换已有对象')
})

check('branch：when 空 / 泛话 / 非 failed 步 / 空 steps / 乱 result 都明确报错，且不挂分支', () => {
  const dir = newDir('object-branch-invalid')
  const call = makeTools(dir)
  call('engram_object', {
    action: 'create',
    object: '分支校验对象',
    chain: [{ family: '跑测试', outcome: 'failed' }, { family: '构建产物' }],
  })
  assert.throws(
    () => call('engram_object', { action: 'branch', object: '分支校验对象', chainIndex: 1, stepPath: [1], when: '', steps: [{ family: '修复报错' }] }),
    /when 必填/u,
  )
  assert.throws(
    () => call('engram_object', { action: 'branch', object: '分支校验对象', chainIndex: 1, stepPath: [1], when: '失败', steps: [{ family: '修复报错' }] }),
    /具体意外/u,
  )
  assert.throws(
    () => call('engram_object', { action: 'branch', object: '分支校验对象', chainIndex: 1, stepPath: [2], when: '报错信息 X', steps: [{ family: '修复报错' }] }),
    /failed/u,
  )
  assert.throws(
    () => call('engram_object', { action: 'branch', object: '分支校验对象', chainIndex: 1, stepPath: [1], when: '报错信息 X', steps: [] }),
    /至少要有 1 步/u,
  )
  assert.throws(
    () => call('engram_object', { action: 'branch', object: '分支校验对象', chainIndex: 1, stepPath: [1], when: '报错信息 X', steps: [{ family: '修复报错' }], result: 'maybe' }),
    /result 只能是/u,
  )
  const step = readObjects(dir)[0].chains[0].steps[0]
  assert.equal(Array.isArray(step.branches) ? step.branches.length : 0, 0, '全部被拒后不应挂上任何分支')
})

check('append 非法链 / 非法族名：报错且原对象步数不变（不产生半条链）', () => {
  const dir = newDir('object-append-invalid')
  const call = makeTools(dir)
  call('engram_object', { action: 'create', object: '追加校验对象', chain: [{ family: '跑测试' }] })
  assert.throws(() => call('engram_object', { action: 'append', object: '追加校验对象', chain: [] }), /至少要有 1 步/u)
  assert.throws(() => call('engram_object', { action: 'append', object: '追加校验对象', chain: [{ family: '代码' }] }), /对象词/u)
  assert.throws(
    () => call('engram_object', { action: 'append', object: '追加校验对象', chainIndex: 1, chain: [{ family: '执行' }] }),
    /太泛/u,
  )
  const obj = readObjects(dir)[0]
  assert.equal(obj.chains.length, 1, '非法 append 不应新增链')
  assert.equal(obj.chains[0].steps.length, 1, '非法 append 不应新增步')
  assert.ok(!readFamilyRegistry(dir).some((entry) => ['代码', '执行'].includes(entry.name)), '非法 append 不应登记违规族')
})

check('对象步 direction：未登记 / 跨族 / 超长被拒；空/空白视为未提供（计划书 §3.7-C 方向可选）', () => {
  const dir = newDir('object-direction')
  const call = makeTools(dir)
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: '测例先行', facet: 'direction', family: '跑校验' })

  assert.throws(
    () => call('engram_object', { action: 'create', object: '方向未登记', chain: [{ family: '写断言', direction: '自由文本方向' }] }),
    /方向/u,
    '未登记方向应被拒',
  )
  assert.throws(
    () => call('engram_object', { action: 'create', object: '方向跨族', chain: [{ family: '写断言', direction: '测例先行' }] }),
    /不属于/u,
    '跨族方向应被拒',
  )
  assert.throws(
    () => call('engram_object', { action: 'create', object: '方向超长', chain: [{ family: '写断言', direction: '方'.repeat(50) }] }),
    /方向/u,
    '超长方向应被拒',
  )

  for (const [label, direction] of [['空串', ''], ['纯空白', '   ']]) {
    const out = call('engram_object', { action: 'create', object: `方向${label}`, chain: [{ family: '写断言', direction }] })
    const step = readObjects(dir).find((obj) => obj.id === out.id).chains[0].steps[0]
    assert.equal(step.direction, undefined, `direction=${JSON.stringify(direction)} 应视为未提供，不应落空方向`)
  }

  const ok = call('engram_object', { action: 'create', object: '方向合法', chain: [{ family: '写断言', direction: '契约断言' }] })
  const okStep = readObjects(dir).find((obj) => obj.id === ok.id).chains[0].steps[0]
  assert.equal(okStep.direction, '契约断言', '本族已登记方向应落库')
})

/* ------------------------------------------------------------------ */
/* 5. 词表坏文件：不崩、回退内建词                                     */
/* ------------------------------------------------------------------ */

check('tag-registry.json 坏文件（非法 JSON / 空 / 错形状 / 是目录）：ensureTagOverrides 与 registrySnapshot 不崩，回退内建词', () => {
  const dir = newDir('tag-registry-bad')
  const cases = [
    ['截断 JSON', '{"tags":[{"name"'],
    ['空文件', ''],
    ['null', 'null'],
    ['tags 不是数组', '{"tags":"x"}'],
    ['数组垃圾', '[1,"x",null,{"name":""}]'],
  ]
  for (const [label, content] of cases) {
    resetTagOverridesForTests()
    fs.writeFileSync(path.join(dir, 'tag-registry.json'), content, 'utf8')
    assert.equal(ensureTagOverrides(dir), true, `${label}：ensureTagOverrides 应完成加载（回退内建词）而不是抛错`)
    const snapshot = registrySnapshot()
    assert.ok(snapshot && snapshot.groups && Array.isArray(snapshot.groups.action), `${label}：registrySnapshot 应返回结构完整的快照`)
    assert.equal(snapshot.groups.action.length, 10, `${label}：应回退到 10 个内建动作词，实际 ${snapshot.groups.action.length}`)
    assert.equal(facetOf('校验'), 'action', `${label}：内建词「校验」应仍可识别为 action 面`)
    assert.equal(snapshot.groups.direction.length, 0, `${label}：坏文件不应凭空产生方向标签`)
  }

  // 文件路径被目录占住：读失败也只当空词表。
  resetTagOverridesForTests()
  fs.rmSync(path.join(dir, 'tag-registry.json'), { force: true })
  fs.mkdirSync(path.join(dir, 'tag-registry.json'), { recursive: true })
  assert.equal(ensureTagOverrides(dir), true, '文件位置是目录时 ensureTagOverrides 不应抛错')
  assert.equal(facetOf('校验'), 'action', '文件位置是目录时仍应回退内建词')
})

check('坏词表文件之后仍能登记方向标签（坏文件不阻塞写回，且写回是合法 JSON）', () => {
  const dir = newDir('tag-registry-recover')
  fs.writeFileSync(path.join(dir, 'tag-registry.json'), '{坏掉的 JSON', 'utf8')
  resetTagOverridesForTests()
  assert.equal(ensureTagOverrides(dir), true)

  const saved = saveTagOverride(dir, { name: '恢复方向', facet: 'direction', family: '写断言' })
  assert.equal(saved.name, '恢复方向')
  assert.equal(facetOf('恢复方向'), 'direction')
  assert.equal(directionFamilyOf('恢复方向'), '写断言')
  const parsed = JSON.parse(fs.readFileSync(path.join(dir, 'tag-registry.json'), 'utf8'))
  assert.ok(Array.isArray(parsed.tags), '写回后文件应是合法 JSON（tags 数组）')
  assert.ok(parsed.tags.some((item) => item.name === '恢复方向' && item.family === '写断言'), '写回内容应包含新方向及族归属')
})

check('合法 JSON 但 direction 缺 family：加载不崩，且该方向不会被任何族接受（不产生无主方向可用）', () => {
  const dir = newDir('tag-registry-unowned-direction')
  fs.writeFileSync(
    path.join(dir, 'tag-registry.json'),
    JSON.stringify({ version: 1, tags: [{ name: '无主方向', facet: 'direction' }] }),
    'utf8',
  )
  resetTagOverridesForTests()
  assert.equal(ensureTagOverrides(dir), true)
  const snapshot = registrySnapshot()
  assert.ok(snapshot.groups.direction.some((entry) => entry.name === '无主方向'), '方向条目应被加载')
  assert.equal(directionFamilyOf('无主方向'), '', '缺 family 的方向族归属应为空')
  assert.equal(validateDirectionForFamily('无主方向', '写断言').ok, false, '无主方向不得用于具体族')
  assert.equal(validateDirectionForFamily('无主方向', '').ok, true, '无族校验时只要求它是已登记方向')
})

/* ------------------------------------------------------------------ */
/* 6. 并发与 force 边界                                                */
/* ------------------------------------------------------------------ */

check('同一 dataDir 连续两次写不同经验：不丢、不重、id 不冲突', () => {
  const dir = newDir('concurrent-two-writes')
  const call = makeTools(dir)
  const first = call('engram_record', { intent: '并发任务甲的做法', action: '先写断言再跑绿', outcome: 'success', family: '写断言' })
  const second = call('engram_record', { intent: '并发任务乙的做法', action: '构建产物并核对哈希', outcome: 'success', family: '构建产物' })
  assert.ok(first.id && second.id, '两次写入都应成功')
  assert.notEqual(first.id, second.id, '两条经验 id 不应相同')

  const rows = rowsOf(dir)
  assert.equal(rows.length, 2, `两次不同经验都应落库，实际 ${rows.length} 条：${JSON.stringify(rows.map((row) => row.intent))}`)
  assert.equal(new Set(rows.map((row) => row.id)).size, 2, '不应出现重复 id')
  const byId = new Map(rows.map((row) => [row.id, row]))
  assert.equal(byId.get(first.id).family, '写断言')
  assert.equal(byId.get(second.id).family, '构建产物')
})

check('force 仍能覆盖记录门槛（通用单步 git status：不加 force 拒记，加 force 记）', () => {
  const dir = newDir('force-gate')
  const call = makeTools(dir)
  const plain = call('engram_record', { intent: '查看仓库状态', action: 'git status', outcome: 'success' })
  assert.equal(plain.skipped, true, `通用单步应被记录门槛拒记：${JSON.stringify(plain)}`)

  const forced = call('engram_record', { intent: '查看仓库状态（确认门槛）', action: 'git status', outcome: 'success', force: true })
  assert.ok(forced.id, `force 应能覆盖记录门槛：${JSON.stringify(forced)}`)
  assert.ok(rowOf(dir, forced.id), 'force 记录应真的落库')
})

/* ------------------------------------------------------------------ */
/* 收尾                                                                */
/* ------------------------------------------------------------------ */

for (const dir of temps) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清不掉不影响判定 */ }
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
