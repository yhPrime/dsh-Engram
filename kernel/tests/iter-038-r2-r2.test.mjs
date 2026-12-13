/**
 * 0.38 第 2 轮 · R2 代码健壮性对抗（专打第 1 轮修复面）
 *
 * 对抗清单（任务书）：
 *  1. force + 违规族名（代码/执行/超长/a:b/v1.2.3/含空格）全部拒；force + 合法族名（git 推送）能记；
 *  2. 泛词动作标签（推送/校验/提交/执行/编写/验收）+ 各种动作文本：绝不落成泛词族，能推具体族就推，推不出落未分族（不崩）；
 *  3. 方向：名带前导/尾随空格、大小写、超长、跨族、空；engram_type label 用未登记族的 family 拒；
 *  4. 并发/重复：同一 dataDir 连续/交错写多条（不同族+方向），不丢不重不串族；
 *  5. 词表坏文件：tag-registry.json 非法 JSON/空/错形状/是目录 → 不崩、回退内建词；之后仍能正常登记方向；
 *  6. 对象：chain 空/非数组/outcome 乱值/重名/append 非法链；对象步 direction 未登记/跨族/超长；
 *  7. 大输入：超长 intent/action/context（10 万字符）不崩、有上限。
 *
 * 约定（与第 1 轮一致）：
 *  - 只读源码；所有夹具建在 os.tmpdir()（fs.mkdtempSync），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败消息可直接当缺陷复现记录；
 *  - [缺陷] 开头的用例断言的是计划书/任务书口径；失败即代表实现与口径不一致（不是用例写错）。
 *
 * Run: node kernel/tests/iter-038-r2-r2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { clearStoreReadCache, readStore } from '../store.js'
import { objectsFile, readObjects } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'
import { derivedFamilyOf, readCreatedFamilies } from '../family-tools.js'
import { GENERIC_FAMILY_NAMES, normalizeFamilyName } from '../family-name.js'
import {
  directionFamilyOf,
  directionsOfFamily,
  ensureTagOverrides,
  facetOf,
  readTagOverrides,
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
    console.log(`       复现命令：node kernel/tests/iter-038-r2-r2.test.mjs`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

const temps = []
function newDir(tag) {
  // 词表覆盖是进程级单例：每个用例先回到内建词，避免上一个夹具的方向标签串味。
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-r2-${tag}-`))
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

/** 行的族键（与 UI/统计同口径）：没有 family 即「未分族」。 */
function familyKeyOf(row) {
  return normalizeFamilyName(row && row.family) || '未分族'
}

/** 【不变量】行上的每个 direction 标签都必须归属该行的族（不串族）。 */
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

const LONG_FAMILY = '一二三四五六七八九十十一十二三' // 13 码点 > 12
const LONG_DIRECTION = '方'.repeat(50)
const BAD_HARD_FAMILIES = ['代码', '执行', LONG_FAMILY, 'a:b', '1.2.3', 'a/b', 'v1.2.3', '未分族', '执 行', '代 码', '校 验']
const BIG = 100000

/* ================================================================== */
/* 1. force + 族名合法性（任务书第 1 条）                              */
/* ================================================================== */

check('engram_family create 拒绝全部违规族名（对象词/泛词/超长/路径/版本/空白/空格混淆）', () => {
  const dir = newDir('family-bad')
  const call = makeTools(dir)
  for (const family of [...BAD_HARD_FAMILIES, '   ', '\t ', '  ']) {
    assert.throws(
      () => call('engram_family', { action: 'create', family }),
      /族名|对象词|太泛|路径|版本|保留/u,
      `族名 ${JSON.stringify(family)} 应被拒（engram_family 是唯一建族入口）`,
    )
  }
  assert.deepEqual(readFamilyRegistry(dir).map((entry) => entry.name), [], '非法 create 不应写族 id 注册表')
  assert.deepEqual(readCreatedFamilies(dir), [], '非法 create 不应写空族登记表')
})

check('[缺陷] engram_record force + 纯空白族名必须明确拒收（与 engram_family「族名不能为空」同口径）', () => {
  const dir = newDir('record-blank-family')
  const call = makeTools(dir)
  const accepted = []
  for (const family of ['   ', '\t', '  \u3000 ']) {
    for (const force of [true, false]) {
      const out = call('engram_record', {
        intent: `空白族名记录 ${JSON.stringify(family)} force=${force}`,
        action: '斟酌措辞与节奏',
        outcome: 'success',
        family,
        force,
      })
      if (out.skipped !== true) accepted.push({ family, force, id: out.id })
    }
  }
  assert.deepEqual(
    accepted,
    [],
    `显式族名是纯空白时应明确拒记（engram_family 对 '   ' 报「族名不能为空」），实际被静默当作「未提供」落库：${JSON.stringify(accepted)}`,
  )
})

check('engram_record force + 违规族名（对象词/泛词/超长/路径/版本/空格混淆）全部 skipped 且不落库', () => {
  const dir = newDir('record-bad-family')
  const call = makeTools(dir)
  for (const family of BAD_HARD_FAMILIES) {
    const out = call('engram_record', {
      intent: `force 违规族 ${family}`,
      action: '按流程做点具体的事',
      outcome: 'success',
      family,
      force: true,
    })
    assert.equal(out.skipped, true, `force 也不能让违规族名「${family}」落库，实际回执：${JSON.stringify(out)}`)
  }
  assert.equal(rowsOf(dir).length, 0, `违规族名全部被拒时库应保持 0 条，实际 ${rowsOf(dir).length} 条`)
})

check('engram_record force + 合法族名（git 推送 / 写断言）能记，且族键按规范化结果落库', () => {
  const dir = newDir('record-good-family')
  const call = makeTools(dir)
  const first = call('engram_record', {
    intent: 'force 合法族 git 推送',
    action: '按流程把提交推到远端',
    outcome: 'success',
    family: '  git  推送  ',
    force: true,
  })
  assert.ok(first.id, `force + 合法族名应能记：${JSON.stringify(first)}`)
  assert.equal(rowOf(dir, first.id).family, 'git 推送', '族名只差空格应折成同一个键')

  const second = call('engram_record', {
    intent: 'force 合法族写断言',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
    force: true,
  })
  assert.ok(second.id, `force + 合法族名应能记：${JSON.stringify(second)}`)
  assert.equal(rowOf(dir, second.id).family, '写断言')
})

/* ================================================================== */
/* 2. 泛词动作标签与动作文本（任务书第 2 条）                          */
/* ================================================================== */

check('泛词动作标签（推送/校验/提交/执行/编写/验收）+ 具体动作文本：不落泛词族，能推具体族就推', () => {
  const dir = newDir('generic-labels')
  const call = makeTools(dir)
  const cases = [
    ['推送', 'git push origin main', 'git 推送'],
    ['校验', '写几个断言并跑绿', '写断言'],
    ['提交', '构建产物并核对哈希', '核对结果'],
    ['执行', '按宿主契约写断言并跑绿', '写断言'],
    ['编写', '补 0.37 缺陷的回归断言用例', '写断言'],
    ['验收', 'git commit -m feat', 'git 提交'],
  ]
  for (const [label, action, expected] of cases) {
    const out = call('engram_record', { intent: `泛词标签 ${label} 的具体做法`, action, outcome: 'success', context: [label] })
    assert.ok(out.id, `标签「${label}」+ 动作「${action}」应能记录：${JSON.stringify(out)}`)
    const row = rowOf(dir, out.id)
    assert.equal(row.family, expected, `标签「${label}」不能当族；应按动作文本推出「${expected}」，实际 ${row.family}`)
    assert.ok(!GENERIC_FAMILY_NAMES.includes(normalizeFamilyName(row.family)), `族不得是裸泛词：${row.family}`)
    // 0.38.1 族即动作：已登记 action 面的标签不落库（族承担动作），标签只留方向/主题。
    // 「执行」等未登记面的泛词仍可作为普通标签留着（它不是 action 面）。
    const labelIsAction = facetOf(label) === 'action'
    assert.equal(
      Array.isArray(row.context) && row.context.includes(label),
      !labelIsAction,
      `标签「${label}」的面=${facetOf(label)}，落库与否与面不符：${JSON.stringify(row.context)}`,
    )
  }
})

check('泛词动作标签 + 认不出族的动作文本：落未分族（不崩、不落泛词族）', () => {
  const dir = newDir('generic-unresolved')
  const call = makeTools(dir)
  for (const action of ['斟酌措辞与节奏', '做一些看起来还行的事情']) {
    const out = call('engram_record', { intent: `未分族记录：${action}`, action, outcome: 'success', context: ['执行'] })
    assert.ok(out.id, `认不出族的动作也应照常记录（落未分族）：${JSON.stringify(out)}`)
    const row = rowOf(dir, out.id)
    assert.equal(derivedFamilyOf(row), '', `认不出具体族时不得硬造族，实际 family=${row.family}`)
    assert.equal(familyKeyOf(row), '未分族')
  }
})

check('engram_family list：泛词标签没有变成族', () => {
  const dir = newDir('generic-family-list')
  const call = makeTools(dir)
  for (const label of ['推送', '校验', '提交', '执行', '编写', '验收']) {
    call('engram_record', { intent: `泛词族检查 ${label}`, action: `按宿主契约写断言并跑绿 ${label}`, outcome: 'success', context: [label] })
  }
  const listed = call('engram_family', { action: 'list' }).families.map((item) => normalizeFamilyName(item.family))
  const genericHit = listed.filter((family) => GENERIC_FAMILY_NAMES.includes(family))
  assert.deepEqual(genericHit, [], `泛词不得成为族：${JSON.stringify(genericHit)}（全部族 ${JSON.stringify(listed)}）`)
})

/* ================================================================== */
/* 3. 方向（族内场景标签）                                            */
/* ================================================================== */

check('engram_type label 登记方向：前导/尾随空格折掉后登记，归属族正确，经验上落规范化名', () => {
  const dir = newDir('direction-space')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  const out = call('engram_type', { action: 'label', id: seed.id, labels: '  空格方向  ', facet: 'direction', family: '写断言' })
  assert.ok((out.labels || []).includes('空格方向'), `方向应折成「空格方向」落库：${JSON.stringify(out)}`)
  assert.equal(facetOf('空格方向'), 'direction')
  assert.equal(directionFamilyOf('空格方向'), '写断言')
  assert.ok(!readTagOverrides(dir).some((item) => item.name !== '空格方向'), '词表里不得登记带首尾空格的键')
})

check('方向大小写/空白不敏感：登记 Contract 后 对象步 CONTRACT（带空格）可用，落规范化名', () => {
  const dir = newDir('direction-case')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: 'Contract', facet: 'direction', family: '写断言' })
  assert.deepEqual(validateDirectionForFamily('  contract  ', '写断言'), { ok: true, name: 'Contract', reason: '' })
  assert.deepEqual(validateDirectionForFamily('CONTRACT', '写断言'), { ok: true, name: 'Contract', reason: '' })
  const made = call('engram_object', { action: 'create', object: '大小写方向对象', chain: [{ family: '写断言', direction: 'CONTRACT' }] })
  const obj = readObjects(dir).find((item) => item.id === made.id)
  assert.equal(obj.chains[0].steps[0].direction, 'Contract', '方向应落规范化名')
})

check('engram_type label 方向超长（50 字）明确拒收，词表不新增', () => {
  const dir = newDir('direction-long')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  assert.throws(
    () => call('engram_type', { action: 'label', id: seed.id, labels: LONG_DIRECTION, facet: 'direction', family: '写断言' }),
    /不能超过 12 字/u,
    '方向名同样是短名词，超长应拒',
  )
  assert.equal(readTagOverrides(dir).length, 0, '被拒的超长方向不得写进词表')
})

check('engram_type label 方向归属族未登记：明确拒收且词表不落半条', () => {
  const dir = newDir('direction-unknown-family')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  assert.throws(
    () => call('engram_type', { action: 'label', id: seed.id, labels: '无主方向', facet: 'direction', family: '从未登记的族' }),
    /未登记/u,
    '归属族未登记时应报错',
  )
  assert.equal(readTagOverrides(dir).length, 0, '被拒的方向不得写进词表')
})

check('[缺陷] engram_type label 跨族方向被拒后，词表不得留下这条方向（拒收操作必须原子）', () => {
  const dir = newDir('direction-cross-atomic')
  const call = makeTools(dir)
  const rowA = call('engram_record', { intent: '写断言的甲做法', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  call('engram_record', { intent: '构建产物的乙做法', action: '构建产物并核对哈希', outcome: 'success', family: '构建产物' })
  assert.throws(
    () => call('engram_type', { action: 'label', id: rowA.id, labels: '跨族新方向甲', facet: 'direction', family: '构建产物' }),
    /不符/u,
    '方向属 构建产物、经验属 写断言，应拒收',
  )
  const leftovers = readTagOverrides(dir).filter((item) => item.name === '跨族新方向甲')
  assert.deepEqual(
    leftovers,
    [],
    `标签操作整单被拒（抛错）后，词表里却已写下方向：${JSON.stringify(leftovers)}；拒收操作不得部分落盘`,
  )
  assert.ok(!(rowOf(dir, rowA.id).context || []).includes('跨族新方向甲'), '被拒的方向不得写进经验')
})

check('engram_record 引用跨族方向：拒记；引用本族方向：正常落库（对照组）', () => {
  const dir = newDir('record-direction')
  const call = makeTools(dir)
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: '跑测试' })
  const cross = call('engram_record', {
    intent: '跨族方向记录',
    action: '构建产物并核对哈希',
    outcome: 'success',
    family: '构建产物',
    context: ['回归断言'],
  })
  assert.equal(cross.skipped, true, `跨族方向应拒记：${JSON.stringify(cross)}`)
  assert.match(String(cross.reason || ''), /不符|不属于|方向/u, '拒记理由要说清方向归属')

  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  const same = call('engram_record', {
    intent: '本族方向记录',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
    context: ['契约断言'],
  })
  assert.ok(same.id, `本族方向应可记录：${JSON.stringify(same)}`)
  assert.deepEqual(crossFamilyDirections(rowOf(dir, same.id)), [], '本族方向不得被判跨族')
})

check('[缺陷] 冷启动（未经过召回/标签目录）时，磁盘上已登记的方向必须在记录与对象写入路径生效', () => {
  const dir = newDir('direction-cold-start')
  const call = makeTools(dir)
  call('engram_record', { intent: '跑测试铺底', action: '跑全量测试并统计失败数', outcome: 'success', family: '跑测试' })
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: '跑测试' })
  resetTagOverridesForTests() // 模拟新进程：词表尚未被召回/标签目录加载

  let objectOut = null
  let objectError = null
  try {
    objectOut = call('engram_object', { action: 'create', object: '冷启动方向对象', chain: [{ family: '跑测试', direction: '回归断言' }] })
  } catch (error) {
    objectError = error
  }
  let recordOut = null
  let recordError = null
  try {
    recordOut = call('engram_record', {
      intent: '写断言铺底',
      action: '按宿主契约写断言并跑绿',
      outcome: 'success',
      family: '写断言',
      context: ['回归断言'],
    })
  } catch (error) {
    recordError = error
  }

  const problems = []
  if (objectError !== null || objectOut === null || objectOut.id === undefined) {
    problems.push(`engram_object 把磁盘已登记方向当未登记拒收：${objectError && objectError.message}`)
  }
  if (recordError !== null) {
    problems.push(`engram_record 抛错：${recordError.message}`)
  } else if (recordOut && recordOut.skipped !== true) {
    const row = rowOf(dir, recordOut.id)
    const bad = row ? crossFamilyDirections(row) : []
    problems.push(`engram_record 未加载词表，跨族方向未被拦（落库 family=${row && row.family} context=${JSON.stringify(row && row.context)}）${bad.length > 0 ? '' : ''}`)
  }
  assert.deepEqual(
    problems,
    [],
    `记录路径没有 ensureTagOverrides(dataDir)，方向校验依赖「召回/标签目录刚好先跑过」的进程级副作用：${problems.join('；')}`,
  )
})

check('[缺陷] engram_family rename / assign 改变族后，方向标签的族归属必须跟着迁移（否则方向立刻变跨族）', () => {
  const dir = newDir('direction-family-move')
  const call = makeTools(dir)
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  call('engram_record', { intent: '写契约断言的做法', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言', context: ['契约断言'] })

  const problems = []
  call('engram_family', { action: 'rename', family: '写断言', newName: '写断言2' })
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
  if (normalizeFamilyName(directionFamilyOf('契约断言') || '') !== '写断言2') {
    problems.push(`rename 后方向「契约断言」仍归属「${directionFamilyOf('契约断言')}」，不是「写断言2」`)
  }
  const afterRename = call('engram_record', {
    intent: '改名后继续用方向',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言2',
    context: ['契约断言'],
  })
  if (afterRename.skipped === true) problems.push(`rename 后合法方向被当作跨族拒记：${afterRename.reason}`)

  // assign：把一条带方向的记录指派到另一个族，方向归属必须同步或明确拒收。
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: '跑测试' })
  const moved = call('engram_record', { intent: '跑测试的做法', action: '跑全量测试并统计失败数', outcome: 'success', family: '跑测试', context: ['回归断言'] })
  call('engram_family', { action: 'assign', ids: [moved.id], family: '写断言2' })
  const movedRow = rowOf(dir, moved.id)
  const bad = crossFamilyDirections(movedRow)
  if (bad.length > 0) problems.push(`assign 后行族=「${familyKeyOf(movedRow)}」但方向仍属旧族：${JSON.stringify(bad)}`)

  assert.deepEqual(problems, [], `族移动后方向归属不同步（方向变跨族/合法方向被拒）：${problems.join('；')}`)
})

check('[缺陷] 同一条经验重记并改族时，旧方向标签必须重新校验（不得留下跨族方向）', () => {
  const dir = newDir('direction-duplicate-family-change')
  const call = makeTools(dir)
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: '跑测试' })
  const first = call('engram_record', {
    intent: '同一件事的做法',
    action: '按契约验证后跑绿',
    outcome: 'success',
    family: '写断言',
    context: ['契约断言'],
  })
  assert.ok(first.id, `铺底记录应成功：${JSON.stringify(first)}`)
  const second = call('engram_record', {
    intent: '同一件事的做法',
    action: '按契约验证后跑绿',
    outcome: 'success',
    family: '跑测试', // 改族，但没给新 context
  })
  assert.ok(second.id, `重记应合并到同一条：${JSON.stringify(second)}`)
  const row = rowOf(dir, second.id)
  assert.equal(row.family, '跑测试', `重记后族应改为 跑测试，实际 ${row.family}`)
  assert.deepEqual(
    crossFamilyDirections(row),
    [],
    `重记改族后旧方向「契约断言」还留在 context（属 写断言），行族却是 跑测试：${JSON.stringify({ family: row.family, context: row.context })}`,
  )
})

check('engram_type label 空 labels / 对象步空方向：视为未提供（不崩、不落空值）', () => {
  const dir = newDir('direction-empty')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  const before = [...(rowOf(dir, seed.id).context || [])]
  const out = call('engram_type', { action: 'label', id: seed.id, labels: [], facet: 'direction', family: '写断言' })
  assert.deepEqual(out.labels || [], before, '空 labels 不应改动经验标签')
  for (const [label, direction] of [['空串', ''], ['纯空白', '   ']]) {
    const made = call('engram_object', { action: 'create', object: `空方向对象-${label}`, chain: [{ family: '写断言', direction }] })
    const step = readObjects(dir).find((item) => item.id === made.id).chains[0].steps[0]
    assert.equal(step.direction, undefined, `direction=${JSON.stringify(direction)} 应视为未提供，不能落空方向`)
  }
})

/* ================================================================== */
/* 4. 并发 / 重复 / 交错写（任务书第 4 条）                            */
/* ================================================================== */

const INTERLEAVE = [
  ['写断言', '契约断言', '给记录链路写契约断言', '按宿主契约逐字段写断言并跑绿'],
  ['跑测试', '回归断言', '补 0.37 缺陷的回归用例', '全量跑测试并盯失败数'],
  ['构建产物', '哈希核对', '发布前核对构建产物指纹', '打包构建并逐文件比对哈希'],
  ['安装依赖', '锁定版本', '把依赖版本钉死，避免漂移', '安装依赖并生成锁文件'],
  ['整理目录', '归档清理', '清理临时产物并归档旧版本', '归档旧产物并删除临时目录'],
  ['改文档', '措辞修订', '重写 README 里的口径段落', '改写文档条款并统一措辞'],
]

check('同一 dataDir 交错写 6 条（不同族+方向）：不丢、不重、每条族与方向配对正确', () => {
  const dir = newDir('interleave')
  const call = makeTools(dir)
  for (const [family, direction] of INTERLEAVE.map(([family, direction]) => [family, direction])) {
    saveTagOverride(dir, { name: direction, facet: 'direction', family })
  }

  const receipts = []
  for (let round = 0; round < 6; round += 1) {
    const [family, direction, intent, action] = INTERLEAVE[round % INTERLEAVE.length]
    const out = call('engram_record', { intent, action, outcome: 'success', family, context: [direction] })
    receipts.push({ family, direction, out })
  }
  const rows = rowsOf(dir)
  assert.equal(rows.length, receipts.length, `6 条不同做法都应落库，实际 ${rows.length} 条：${JSON.stringify(rows.map((row) => row.intent))}`)
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, '不应出现重复 id')
  // 逐条核对族/方向配对与不串族。
  for (const receipt of receipts) {
    const row = rowOf(dir, receipt.out.id)
    assert.ok(row, `回执 id 必须能读到落库行：${receipt.out.id}`)
    assert.equal(normalizeFamilyName(row.family), normalizeFamilyName(receipt.family), `族不能串：期望 ${receipt.family} 实际 ${row.family}`)
    assert.ok((row.context || []).includes(receipt.direction), `方向应落库：${JSON.stringify(row.context)}`)
    assert.deepEqual(crossFamilyDirections(row), [], `行内方向不得属于别的族：${JSON.stringify({ family: row.family, context: row.context })}`)
  }
})

check('交错写之间夹 engram_object / engram_family：经验、对象、族注册表都不得被彼此覆盖丢失', () => {
  const dir = newDir('interleave-object')
  const call = makeTools(dir)
  const before = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  const obj = call('engram_object', { action: 'create', object: '交错对象', chain: [{ family: '跑测试', note: '先跑一遍' }] })
  const created = call('engram_family', { action: 'create', family: '构建产物' })
  const after = call('engram_record', { intent: '构建产物铺底', action: '构建产物并核对哈希', outcome: 'success', family: '构建产物' })

  const rows = rowsOf(dir)
  assert.equal(rows.length, 2, `经验不得丢：${JSON.stringify(rows.map((row) => row.intent))}`)
  assert.ok(rowOf(dir, before.id) && rowOf(dir, after.id), '两条经验都应可读')
  const objects = readObjects(dir)
  assert.equal(objects.length, 1, '对象库不得被经验写入覆盖')
  assert.equal(objects[0].id, obj.id)
  assert.equal(readObjects(dir)[0].chains[0].steps.length, 1)
  const families = readFamilyRegistry(dir).map((entry) => normalizeFamilyName(entry.name))
  assert.ok(families.includes('构建产物'), `engram_family create 的族不应被对象写入覆盖：${JSON.stringify(families)}`)
  assert.equal(created.created, true, `空族应登记为新建：${JSON.stringify(created)}`)
  assert.equal(normalizeFamilyName(created.family), '构建产物')
})

check('重复记同一件事（同 intent+action+族+方向）：就地累加 hits，不产生第二行', () => {
  const dir = newDir('duplicate-same')
  const call = makeTools(dir)
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  const args = { intent: '重复记录的做法', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言', context: ['契约断言'] }
  const first = call('engram_record', args)
  const second = call('engram_record', args)
  assert.equal(second.id, first.id, '同做法应就地更新同一条')
  assert.equal(rowsOf(dir).length, 1, '不得产生重复行')
  const row = rowOf(dir, first.id)
  assert.equal(Number(row.hits), 2, `hits 应累加，实际 ${row.hits}`)
  assert.equal(row.family, '写断言')
  assert.deepEqual(crossFamilyDirections(row), [])
})

check('两个 dataDir 交替写：各库经验互不串、不丢', () => {
  const dirA = newDir('two-dirs-a')
  const dirB = newDir('two-dirs-b')
  const callA = makeTools(dirA)
  const callB = makeTools(dirB)
  const a1 = callA('engram_record', { intent: '甲库第一件事的做法', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  const b1 = callB('engram_record', { intent: '乙库第一件事的做法', action: '构建产物并核对哈希', outcome: 'success', family: '构建产物' })
  const a2 = callA('engram_record', { intent: '甲库第二件事的做法', action: '跑全量测试并统计失败数', outcome: 'success', family: '跑测试' })
  const b2 = callB('engram_record', { intent: '乙库第二件事的做法', action: '归档旧产物并删除临时目录', outcome: 'success', family: '整理目录' })

  for (const [dir, ids] of [[dirA, [a1.id, a2.id]], [dirB, [b1.id, b2.id]]]) {
    const rows = rowsOf(dir)
    assert.equal(rows.length, 2, `${dir} 应有 2 条，实际 ${rows.length}`)
    assert.deepEqual(rows.map((row) => row.id).sort(), ids.slice().sort())
  }
  assert.deepEqual(rowsOf(dirA).map((row) => row.family).sort(), ['写断言', '跑测试'].sort())
  assert.deepEqual(rowsOf(dirB).map((row) => row.family).sort(), ['构建产物', '整理目录'].sort())
})

/* ================================================================== */
/* 5. 词表坏文件（任务书第 5 条）                                      */
/* ================================================================== */

check('tag-registry.json 非法 JSON / 空 / null / 错形状 / 数组垃圾：不崩、回退内建词', () => {
  const dir = newDir('registry-bad')
  const cases = [
    ['截断 JSON', '{"tags":[{"name"'],
    ['空文件', ''],
    ['null', 'null'],
    ['tags 不是数组', '{"tags":"x"}'],
    ['数组垃圾', '[1,"x",null,{"name":""}]'],
    ['对象乱键', '{"version":"x","tags":{"name":"y"}}'],
  ]
  for (const [label, content] of cases) {
    resetTagOverridesForTests()
    fs.writeFileSync(wordlistFile(dir), content, 'utf8')
    assert.equal(ensureTagOverrides(dir), true, `${label}：ensureTagOverrides 应完成加载（回退内建词）而不是抛错`)
    const snapshot = registrySnapshot()
    assert.ok(snapshot && snapshot.groups && Array.isArray(snapshot.groups.action), `${label}：registrySnapshot 结构必须完整`)
    assert.equal(snapshot.groups.action.length, 10, `${label}：应回退到 10 个内建动作词，实际 ${snapshot.groups.action.length}`)
    assert.equal(facetOf('校验'), 'action', `${label}：内建词「校验」应仍可识别`)
  }
})

check('[缺陷] tag-registry.json 位置被目录占用：登记方向不得抛裸 fs 错误、不得残留临时文件', () => {
  const dir = newDir('registry-dir')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  fs.mkdirSync(wordlistFile(dir), { recursive: true })
  fs.writeFileSync(path.join(wordlistFile(dir), 'junk.txt'), 'x', 'utf8')
  // 先重置索引，再让 ensureTagOverrides 重新加载（否则「同目录已加载」会返回 false，与本用例意图无关）。
  resetTagOverridesForTests()
  assert.equal(ensureTagOverrides(dir), true, '文件位置是目录时 ensureTagOverrides 不应抛错')
  assert.equal(facetOf('校验'), 'action', '文件位置是目录时仍应回退内建词')

  const problems = []
  let error = null
  try {
    call('engram_type', { action: 'label', id: seed.id, labels: '目录方向', facet: 'direction', family: '写断言' })
  } catch (caught) {
    error = caught
  }
  if (error !== null) {
    const message = String(error && error.message || '')
    if (/^EPERM|^EISDIR|^ENOTEMPTY|operation not permitted/i.test(message)) {
      problems.push(`抛裸 fs 错误：${message}`)
    }
  }
  const leftovers = fs.readdirSync(dir).filter((name) => name.includes('.tmp'))
  if (leftovers.length > 0) problems.push(`残留临时文件：${JSON.stringify(leftovers)}`)
  assert.deepEqual(problems, [], `词表路径被目录占用后登记方向：要么成功，要么给可读业务错误并清理现场；${problems.join('；')}`)
})

check('词表坏文件（非法 JSON / 目录占位移除后）之后仍能正常登记方向', () => {
  const dir = newDir('registry-recover')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })

  fs.writeFileSync(wordlistFile(dir), '{坏掉的 JSON', 'utf8')
  resetTagOverridesForTests()
  assert.equal(ensureTagOverrides(dir), true)
  const saved = call('engram_type', { action: 'label', id: seed.id, labels: '恢复方向', facet: 'direction', family: '写断言' })
  assert.ok((saved.labels || []).includes('恢复方向'), `坏 JSON 后仍应能登记方向：${JSON.stringify(saved)}`)

  const dir2 = newDir('registry-recover-dir')
  const call2 = makeTools(dir2)
  call2('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  fs.mkdirSync(wordlistFile(dir2), { recursive: true })
  fs.rmSync(wordlistFile(dir2), { recursive: true, force: true })
  const saved2 = call2('engram_type', { action: 'label', id: rowsOf(dir2)[0].id, labels: '恢复方向乙', facet: 'direction', family: '写断言' })
  assert.ok((saved2.labels || []).includes('恢复方向乙'))
  const parsed = JSON.parse(fs.readFileSync(wordlistFile(dir2), 'utf8'))
  assert.ok(Array.isArray(parsed.tags) && parsed.tags.some((item) => item.name === '恢复方向乙' && item.family === '写断言'), '写回必须是带族归属的合法 JSON')
})

/* ================================================================== */
/* 6. 对象链（任务书第 6 条）                                          */
/* ================================================================== */

check('对象 chain 空/非数组：明确报「至少要有 1 步」，不写 objects.jsonl', () => {
  const dir = newDir('object-chain-shape')
  const call = makeTools(dir)
  for (const [label, chain] of [['undefined', undefined], ['字符串', '跑测试'], ['对象', { family: '跑测试' }], ['数字', 42], ['null', null]]) {
    assert.throws(
      () => call('engram_object', { action: 'create', object: `畸形链-${label}`, chain }),
      /至少要有 1 步/u,
      `chain=${label} 应被明确拒收`,
    )
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '畸形链不应写出 objects.jsonl')
})

check('对象 chain 步为 null / 族名为空白：明确报「每一步都要有族名」', () => {
  const dir = newDir('object-chain-step')
  const call = makeTools(dir)
  for (const [label, step] of [['null 步', null], ['空族名步', { family: '   ' }], ['缺族名步', { direction: '契约断言' }]]) {
    assert.throws(
      () => call('engram_object', { action: 'create', object: `畸形步-${label}`, chain: [step] }),
      /每一步都要有族名/u,
      `${label} 应被明确拒收`,
    )
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '畸形步不应写出 objects.jsonl')
})

check('[缺陷] 对象步的 family / outcome 不接受非字符串：不得 String() 强转成族名或结果', () => {
  const dir = newDir('object-coerce')
  const call = makeTools(dir)
  const accepted = []
  const cases = [
    ['数字步', { chain: [42] }, /族名|每一步|必须是/u],
    ['布尔族', { chain: [{ family: true }] }, /族名|每一步|必须是/u],
    ['数组 outcome', { chain: [{ family: '跑测试', outcome: ['ok'] }] }, /outcome 只能是/u],
  ]
  for (const [label, args, pattern] of cases) {
    let error = null
    let out = null
    try {
      out = call('engram_object', { action: 'create', object: `强转检查-${label}`, ...args })
    } catch (caught) {
      error = caught
    }
    if (error === null) accepted.push({ label, id: out && out.id })
    else assert.match(String(error.message), pattern, `${label} 的报错要说清是步/族/结果不合法：${error.message}`)
  }
  const registered = readFamilyRegistry(dir).map((entry) => normalizeFamilyName(entry.name))
  assert.deepEqual(
    accepted,
    [],
    `非字符串步字段被静默强转并落库（会在族注册表里造出 ${JSON.stringify(registered.filter((name) => ['42', 'true'].includes(name)))}）：${JSON.stringify(accepted)}`,
  )
})

check('重名对象 create（含大小写/空白/全角归一）被拒，不覆盖已有对象', () => {
  const dir = newDir('object-duplicate')
  const call = makeTools(dir)
  call('engram_object', { action: 'create', object: 'Foo Obj', chain: [{ family: '跑测试' }] })
  const first = readObjects(dir)[0]
  for (const label of ['Foo Obj', '  foo   obj  ', 'Ｆoo Obj']) {
    assert.throws(
      () => call('engram_object', { action: 'create', object: label, chain: [{ family: '安装依赖' }] }),
      /对象已存在/u,
      `重名对象「${label}」应被拒`,
    )
  }
  const after = readObjects(dir)
  assert.equal(after.length, 1, '重名 create 不应新增对象')
  assert.equal(after[0].id, first.id, '重名 create 不应替换已有对象')
})

check('append 非法链 / 越界 chainIndex / 奇数 stepPath / 对象不存在：明确拒收且不改原对象', () => {
  const dir = newDir('object-append-bad')
  const call = makeTools(dir)
  call('engram_object', { action: 'create', object: '追加校验对象', chain: [{ family: '跑测试' }] })
  const cases = [
    ['空链', { chain: [] }, /至少要有 1 步/u],
    ['非数组链', { chain: {} }, /至少要有 1 步/u],
    ['越界 chainIndex', { chainIndex: 9, chain: [{ family: '跑测试' }] }, /越界/u],
    ['chainIndex 0', { chainIndex: 0, chain: [{ family: '跑测试' }] }, /越界/u],
    ['奇数 stepPath', { chainIndex: 1, stepPath: [1], chain: [{ family: '跑测试' }] }, /偶数长度/u],
  ]
  for (const [label, extra, pattern] of cases) {
    assert.throws(
      () => call('engram_object', { action: 'append', object: '追加校验对象', ...extra }),
      pattern,
      `append ${label} 应被明确拒收`,
    )
  }
  assert.throws(() => call('engram_object', { action: 'append', object: '不存在对象', chain: [{ family: '跑测试' }] }), /没有这个对象/u)
  const obj = readObjects(dir)[0]
  assert.equal(obj.chains.length, 1, '非法 append 不应新增链')
  assert.equal(obj.chains[0].steps.length, 1, '非法 append 不应新增步')
})

check('对象步 direction：未登记 / 跨族 / 超长 全部拒收，且不产生半条步', () => {
  const dir = newDir('object-direction-bad')
  const call = makeTools(dir)
  call('engram_object', { action: 'create', object: '方向校验对象', chain: [{ family: '写断言' }] })
  saveTagOverride(dir, { name: '测例先行', facet: 'direction', family: '跑测试' })
  for (const [label, direction] of [
    ['未登记', '自由文本方向'],
    ['跨族', '测例先行'],
    ['超长', LONG_DIRECTION],
  ]) {
    assert.throws(
      () => call('engram_object', { action: 'append', object: '方向校验对象', chainIndex: 1, chain: [{ family: '写断言', direction }] }),
      /方向|不属于/u,
      `对象步方向（${label}）应被拒`,
    )
  }
  assert.equal(readObjects(dir)[0].chains[0].steps.length, 1, '被拒的方向步不应落库')
})

check('branch 畸形（非 failed 步 / when 空或空话 / 空 steps / 乱 result）：明确拒收，不挂分支', () => {
  const dir = newDir('object-branch-bad')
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

/* ================================================================== */
/* 7. 大输入（任务书第 7 条）                                          */
/* ================================================================== */

check('10 万字符 intent/action/context：不崩，落库有上限', () => {
  const dir = newDir('big-record')
  const call = makeTools(dir)
  const began = Date.now()
  const out = call('engram_record', {
    intent: '示'.repeat(BIG),
    action: '改'.repeat(BIG),
    outcome: 'success',
    context: ['标'.repeat(BIG)],
    force: true,
  })
  assert.ok(out.id, `10 万字符输入不应崩：${JSON.stringify({ skipped: out.skipped, reason: out.reason })}`)
  const row = rowOf(dir, out.id)
  assert.ok([...row.intent].length <= 500, `intent 落库应有上限（≤500 码点），实际 ${[...row.intent].length}`)
  assert.ok([...row.action].length <= 2000, `action 落库应有上限（≤2000 码点），实际 ${[...row.action].length}`)
  assert.deepEqual(row.context, [], '10 万字符标签应被拒收，不得落库')
  assert.ok(Date.now() - began < 30000, '10 万字符输入不得把单次写入拖到不可用（>30s）')
})

check('[缺陷] 被拒的超长标签不得原样回显进回执/报错（10 万字符必须截断）', () => {
  const dir = newDir('big-echo')
  const call = makeTools(dir)
  const hugeTag = '标'.repeat(BIG)
  const out = call('engram_record', {
    intent: '超长标签回显检查',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
    context: [hugeTag],
  })
  const warnings = []
  if (String(out.tagWarning || '').length > 2000) warnings.push({ where: 'tagWarning', length: String(out.tagWarning).length })
  for (const item of Array.isArray(out.tagsRejected) ? out.tagsRejected : []) {
    if (String(item && item.value || '').length > 2000) warnings.push({ where: 'tagsRejected[].value', length: String(item.value).length })
  }
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  try {
    call('engram_type', { action: 'label', id: seed.id, labels: hugeTag, facet: 'direction', family: '写断言' })
  } catch (error) {
    if (String(error && error.message || '').length > 2000) warnings.push({ where: 'engram_type 报错消息', length: String(error.message).length })
  }
  assert.deepEqual(warnings, [], `拒绝理由把 10 万字符原样回显（单条回执被撑到 100KB+）：${JSON.stringify(warnings)}`)
})

check('10 万字符族名/对象名/note：明确拒收或截断，不崩、不落坏数据', () => {
  const dir = newDir('big-fields')
  const call = makeTools(dir)
  const huge = '长'.repeat(BIG)
  const familyOut = call('engram_record', { intent: '大族名检查', action: '按宿主契约写断言并跑绿', outcome: 'success', family: huge, force: true })
  assert.equal(familyOut.skipped, true, `10 万字符族名应被拒记：${JSON.stringify(familyOut)}`)
  assert.match(String(familyOut.reason || ''), /最多 12 字/u)

  assert.throws(() => call('engram_object', { action: 'create', object: huge, chain: [{ family: '跑测试' }] }), /最多 40 字/u)
  const made = call('engram_object', { action: 'create', object: '大 note 对象', chain: [{ family: '跑测试', note: huge }] })
  const note = readObjects(dir).find((item) => item.id === made.id).chains[0].steps[0].note
  assert.ok([...note].length <= 200, `对象步 note 应截断到 200 码点，实际 ${[...note].length}`)

  const anchor = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  assert.throws(
    () => call('engram_type', { action: 'label', id: anchor.id, labels: huge, facet: 'direction', family: '写断言' }),
    /不能超过 12 字/u,
    '10 万字符方向应被拒收',
  )
})

check('一次给超过 8 个合法标签：截断要有显式回执说明（不静默丢）', () => {
  const dir = newDir('tag-overflow')
  const call = makeTools(dir)
  const tags = Array.from({ length: 20 }, (_, index) => `主题${String.fromCharCode(0x4e00 + index)}`)
  const out = call('engram_record', {
    intent: '多标签记录',
    action: '按宿主契约写断言并跑绿',
    outcome: 'success',
    family: '写断言',
    context: tags,
  })
  assert.ok(out.id, `多标签记录应能记：${JSON.stringify(out)}`)
  const stored = rowOf(dir, out.id).context
  assert.ok(stored.length <= 8, `标签硬上限 8：实际落库 ${stored.length}`)
  const dropped = tags.filter((tag) => !stored.includes(tag))
  const reported = (Array.isArray(out.tagsRejected) ? out.tagsRejected : []).some((item) => /8|最多|超/u.test(String(item && item.reason || '')))
  const warned = /8 个|最多|超/u.test(String(out.tagWarning || ''))
  assert.ok(
    dropped.length === 0 || reported || warned,
    `20 个合法标签被静默截到 ${stored.length} 个（丢 ${dropped.length} 个），但 tagsRejected=${JSON.stringify(out.tagsRejected)}、tagWarning=${JSON.stringify(out.tagWarning)}；按「不静默通过」原则应显式说明`,
  )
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
