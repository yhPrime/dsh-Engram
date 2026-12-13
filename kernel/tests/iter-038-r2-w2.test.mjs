/**
 * 0.38 · W2 白盒（第 2 轮）：第 1 轮 7 处修复点复验 + 边界/回归探针
 *
 * 权威口径：docs/计划书/计划书-0.38-记录链路与对象记录-2026-11-20.md §3.1/§3.3/§3.6/§3.7
 * 第 1 轮修复（计划书 §10「四轮迭代」第 1 轮 8 处缺陷，本文件覆盖 7 条）：
 *  1) classifyAutoTurn：objectMinSteps=1 合法（≥1 不再静默回退 3）
 *  2) validateFamilyName：v 前缀版本号、空/未分族/对象词/泛词/超长/路径都拒
 *  3) engram_record.force：只覆盖记录门槛，不覆盖族名合法性
 *  4) store 族推导：泛词动作标签（推送/校验/提交…）不当族，跳过落 specificFamilyOf
 *  5) engram_record 引用方向：跨族拒收；同族已登记方向接受
 *  6) engram_type 有 labels 参数；direction 登记要求归属族已登记（经验行或 families.json）
 *  7) 裸命令/裸单步 suggestion 指路 engram_object
 *
 * 边界探针：objectMinSteps=0/1/2/999；族名 12 字 vs 13 字；direction 带空格/超长；
 *          specificFamilyOf 多处命中优先级；validateFamilyName 的 v 前缀多种写法（v1/V2.0/v1.2.3.4）。
 *
 * 只读代码 + 只写临时目录（fs.mkdtempSync）；不改 kernel/client，不碰真实经验库 .exp。
 * Run: node kernel/tests/iter-038-r2-w2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_OBJECT_MIN_STEPS, buildAutoObject, classifyAutoTurn } from '../auto-record.js'
import {
  FAMILY_NAME_MAX_CHARS,
  GENERIC_FAMILY_NAMES,
  isGenericFamilyName,
  normalizeFamilyName,
  specificFamilyOf,
} from '../family-name.js'
import { LEGACY_OBJECT_TAGS, validateFamilyName } from '../family-tools.js'
import { readObjects } from '../objects.js'
import { ensureDefaultTypes, readStore, upsertExperience } from '../store.js'
import { buildTools } from '../tools.js'
import {
  directionFamilyOf,
  directionsOfFamily,
  facetOf,
  resetTagOverridesForTests,
  saveTagOverride,
  validateDirectionForFamily,
} from '../tag-registry.js'

const tempDirs = []
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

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
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

const deliverTools = (count) => Array.from({ length: count }, (_, index) => ({
  name: 'pwsh',
  args: { command: `git push origin n${index}` },
}))

// 词表是模块级单例：从内建词开始，避免受上一次进程内登记影响。
resetTagOverridesForTests()

// —————————————————————————————————————————————————————————————
// 2) validateFamilyName：v 前缀版本号 + 空/未分族/对象词/泛词/超长/路径
// —————————————————————————————————————————————————————————————
check('2) 合法具体族名：别名/大小写/中文空格都归一后通过', () => {
  assert.equal(validateFamilyName('  GIT   PUSH '), 'git 推送')
  assert.equal(validateFamilyName('git commit'), 'git 提交')
  assert.equal(validateFamilyName('跑 测试'), '跑测试')
  assert.equal(validateFamilyName('改 react 页面'), '改 react 页面')
  assert.equal(validateFamilyName(' 写断言 '), '写断言')
})

check('2) 空/空白/null/undefined → 「族名不能为空」', () => {
  for (const value of ['', '   ', null, undefined]) {
    assert.throws(() => validateFamilyName(value), /族名不能为空/u, `value=${JSON.stringify(value)} 应被拒`)
  }
})

check('2) 「未分族」是保留族名（含中文空格变体）', () => {
  assert.throws(() => validateFamilyName('未分族'), /保留族名/u)
  assert.throws(() => validateFamilyName(' 未 分族 '), /保留族名/u, '中文间空格应归一后再判')
})

check('2) 纯对象词不能当族名（代码/课件/脚本/PPT/DSH插件/Agent）', () => {
  const samples = ['代码', '课件', '脚本', 'PPT', 'DSH插件', 'Agent']
  for (const value of samples) {
    assert.ok(LEGACY_OBJECT_TAGS.has(value.toLowerCase()), `${value} 应在对象词表里`)
    assert.throws(() => validateFamilyName(value), /对象词不能当族名/u, `${value} 应被拒`)
  }
})

check('2) 全部裸泛词（GENERIC_FAMILY_NAMES）一律拒', () => {
  assert.ok(GENERIC_FAMILY_NAMES.length >= 20, `泛词表过短：${GENERIC_FAMILY_NAMES.length}`)
  for (const value of GENERIC_FAMILY_NAMES) {
    assert.equal(isGenericFamilyName(value), true, `${value} 应判为泛词`)
    assert.throws(() => validateFamilyName(value), /族名太泛/u, `${value} 应被拒`)
  }
})

check('2) 长度边界：12 字通过、13 字拒（上限=12）', () => {
  assert.equal(FAMILY_NAME_MAX_CHARS, 12)
  const twelve = validateFamilyName('改'.repeat(12))
  assert.equal([...twelve].length, 12)
  assert.throws(() => validateFamilyName('改'.repeat(13)), /最多 12 字/u)
})

check('2) 路径/文件名非法字符一律拒', () => {
  for (const value of ['a/b', 'a\\b', 'C:/tmp/x', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b']) {
    assert.throws(() => validateFamilyName(value), /路径\/版本号/u, `${JSON.stringify(value)} 应被拒`)
  }
})

check('2) 版本号（含 v 前缀、全角）一律拒：1.2.3 / 12.5 / v1.2.3 / V2.0 / v1.2.3.4', () => {
  for (const value of ['1.2.3', '12.5', 'v1.2.3', 'V2.0', 'v1.2.3.4', 'v1.2', 'ｖ１.２.３']) {
    assert.throws(() => validateFamilyName(value), /路径\/版本号/u, `${JSON.stringify(value)} 应被拒`)
  }
})

check('2) [缺陷] 裸版本号 v1 / V1 未按版本号拒绝（只拦带点的版本）', () => {
  // 规范化后 V1 → v1，仍是版本写法；族名要求「具体动作」，裸版本号不应成为族名。
  assert.equal(normalizeFamilyName('V1'), 'v1')
  for (const value of ['v1', 'V1']) {
    assert.throws(
      () => validateFamilyName(value),
      /路径\/版本号/u,
      `${value} 是裸版本号，应被拒（会传导到 engram_family create / engram_record.family）`,
    )
  }
})

// —————————————————————————————————————————————————————————————
// 4) specificFamilyOf：多处命中时按规则表优先级，而不是文本先后
// —————————————————————————————————————————————————————————————
check('4) 命令规则优先：npm test 在 git push 之前出现，仍取 git 推送', () => {
  assert.equal(specificFamilyOf('npm test 之后 git push'), 'git 推送')
})

check('4) git 命令之间也按规则表：git push 并 git commit → git 推送', () => {
  assert.equal(specificFamilyOf('git push 并 git commit'), 'git 推送')
})

check('4) 命令规则优先于中文动作：修复报错并跑 npm test → 跑测试', () => {
  assert.equal(specificFamilyOf('修复报错并跑 npm test'), '跑测试')
})

check('4) 中文动作内部按规则表：推送前先校验 → 跑校验（校验规则在推送前）', () => {
  assert.equal(specificFamilyOf('推送前先校验'), '跑校验')
})

check('4) 中文动作内部按规则表：提交并推送 → 提交改动（提交规则在推送前）', () => {
  assert.equal(specificFamilyOf('提交并推送'), '提交改动')
})

check('4) 中文动作内部按规则表：整理归档并定位问题 → 定位问题（定位规则在整理前）', () => {
  assert.equal(specificFamilyOf('整理归档并定位问题'), '定位问题')
})

check('4) 中文动作内部按规则表：改页面并写文档 → 编写文档（编写规则在改之前）', () => {
  assert.equal(specificFamilyOf('改页面并写文档'), '编写文档')
})

check('4) 空文本/认不出的具体文字 → 空串（由调用方落未分族）', () => {
  for (const value of ['', '   ', '这是背景说明', null, undefined]) {
    assert.equal(specificFamilyOf(value), '')
  }
})

// —————————————————————————————————————————————————————————————
// 1) classifyAutoTurn：objectMinSteps=0/1/2/999 边界
// —————————————————————————————————————————————————————————————
check('1) 默认门槛仍是多步：DEFAULT_OBJECT_MIN_STEPS=3', () => {
  assert.equal(DEFAULT_OBJECT_MIN_STEPS, 3)
  assert.equal(classifyAutoTurn(deliverTools(2)), 'experience')
  assert.equal(classifyAutoTurn(deliverTools(3)), 'object')
})

check('1) objectMinSteps=1：1 次交付即 object（第 1 轮修复：不再静默回退 3）', () => {
  assert.equal(classifyAutoTurn(deliverTools(1), { objectMinSteps: 1 }), 'object')
  assert.equal(classifyAutoTurn(deliverTools(3), { objectMinSteps: 1 }), 'object')
})

check('1) objectMinSteps=1：0 次交付仍 experience；非交付工具不计', () => {
  assert.equal(classifyAutoTurn([], { objectMinSteps: 1 }), 'experience')
  assert.equal(classifyAutoTurn([
    { name: 'read', args: {} },
    { name: 'grep', args: {} },
    { name: 'engram_record', args: {} },
    { name: 'engram_object', args: {} },
  ], { objectMinSteps: 1 }), 'experience')
})

check('1) objectMinSteps=2：1 步 experience、2 步 object（字符串/小数按 2 处理）', () => {
  assert.equal(classifyAutoTurn(deliverTools(1), { objectMinSteps: 2 }), 'experience')
  assert.equal(classifyAutoTurn(deliverTools(2), { objectMinSteps: 2 }), 'object')
  assert.equal(classifyAutoTurn(deliverTools(2), { objectMinSteps: '2' }), 'object')
  assert.equal(classifyAutoTurn(deliverTools(2), { objectMinSteps: 2.9 }), 'object')
})

check('1) objectMinSteps=0：回退默认门槛 3（2 步 experience / 3 步 object）', () => {
  assert.equal(classifyAutoTurn(deliverTools(2), { objectMinSteps: 0 }), 'experience')
  assert.equal(classifyAutoTurn(deliverTools(3), { objectMinSteps: 0 }), 'object')
})

check('1) objectMinSteps=999：998 步 experience / 999 步 object', () => {
  assert.equal(classifyAutoTurn(deliverTools(998), { objectMinSteps: 999 }), 'experience')
  assert.equal(classifyAutoTurn(deliverTools(999), { objectMinSteps: 999 }), 'object')
})

check('1) 非法门槛 Infinity/-Infinity/NaN/-1/undefined → 回退默认 3', () => {
  for (const value of [Infinity, -Infinity, Number.NaN, -1, undefined]) {
    assert.equal(classifyAutoTurn(deliverTools(2), { objectMinSteps: value }), 'experience', `objectMinSteps=${String(value)}`)
    assert.equal(classifyAutoTurn(deliverTools(3), { objectMinSteps: value }), 'object', `objectMinSteps=${String(value)}`)
  }
})

check('1) tools 非数组/null/undefined/字符串/数字 → experience（门槛=1 也一样）', () => {
  for (const value of [null, undefined, 'not-array', 42, {}]) {
    assert.equal(classifyAutoTurn(value, { objectMinSteps: 1 }), 'experience', `tools=${String(value)}`)
  }
})

// —————————————————————————————————————————————————————————————
// 1b) buildAutoObject：同一门槛语义落到对象链
// —————————————————————————————————————————————————————————————
check('1b) objectMinSteps=1：单次交付即可生成 1 步对象链', () => {
  const out = buildAutoObject({
    sessionId: 'w2', turn: 1, cwd: 'C:\\ws', intent: '发布并验证一次', tools: deliverTools(1), objectMinSteps: 1,
  })
  assert.ok(out !== null, 'objectMinSteps=1 时 1 次交付应成对象')
  assert.equal(out.action, 'create')
  assert.equal(out.chain.length, 1)
  assert.equal(out.chain[0].family, 'git 推送')
  assert.match(out.note, /1 次交付动作/u)
})

check('1b) 默认门槛 3：1/2 步 null、3 步非空', () => {
  const base = { sessionId: 'w2', turn: 1, cwd: '', intent: '发布并验证一下' }
  assert.equal(buildAutoObject({ ...base, tools: deliverTools(1) }), null)
  assert.equal(buildAutoObject({ ...base, tools: deliverTools(2) }), null)
  const out = buildAutoObject({ ...base, tools: deliverTools(3) })
  assert.ok(out !== null)
  assert.equal(out.chain.length, 3)
})

check('1b) objectMinSteps=0 回退默认 3：2 步 null、3 步非空', () => {
  const base = { sessionId: 'w2', turn: 1, cwd: '', intent: '发布并验证一下', objectMinSteps: 0 }
  assert.equal(buildAutoObject({ ...base, tools: deliverTools(2) }), null)
  assert.ok(buildAutoObject({ ...base, tools: deliverTools(3) }) !== null)
})

check('1b) objectMinSteps=999：3 步 null；999 步非空且链上限 20', () => {
  const base = { sessionId: 'w2', turn: 1, cwd: '', intent: '连续推进很多步', objectMinSteps: 999 }
  assert.equal(buildAutoObject({ ...base, tools: deliverTools(3) }), null)
  const out = buildAutoObject({ ...base, tools: deliverTools(999) })
  assert.ok(out !== null)
  assert.equal(out.chain.length, 20)
})

check('1b) objectMinSteps=1 但唯一交付工具推不出族 → null（不造空链）', () => {
  const out = buildAutoObject({
    sessionId: 'w2', turn: 1, cwd: '', intent: '做一件杂事',
    tools: [{ name: 'pwsh', args: { command: 'alpha-unknown' } }], objectMinSteps: 1,
  })
  assert.equal(out, null)
})

// —————————————————————————————————————————————————————————————
// 4) store 族推导：泛词动作标签不当族，跳过它落 specificFamilyOf
// —————————————————————————————————————————————————————————————
const genericActionTags = GENERIC_FAMILY_NAMES.filter((name) => facetOf(name) === 'action')

function storeRow(input) {
  const store = readStore(tempDir('exp-038-w2-store-'))
  return upsertExperience(store, input, { skipClusters: true }).experience
}

check('4) 已登记的泛词动作标签逐个都不落族', () => {
  assert.ok(genericActionTags.length >= 5, `可测的泛词动作标签过少：${genericActionTags.join('/')}`)
  for (const tag of genericActionTags) {
    const row = storeRow({ intent: '做一件杂事', action: '随便做点', context: [tag], outcome: 'success' })
    assert.equal('family' in row, false, `泛词「${tag}」不应成为族：${row.family}`)
  }
})

check('4) 泛词动作标签不当族，跳过它落 specificFamilyOf(action)', () => {
  const row = storeRow({
    intent: '把改动整理后交付', action: 'git push origin main', context: ['推送', '校验'], outcome: 'success',
  })
  assert.equal(row.family, 'git 推送')
  assert.deepEqual(row.context, ['推送', '校验'])
})

check('4) 泛词在前时，取 context 里第一个非泛词动作标签', () => {
  const row = storeRow({
    intent: '把经验固化成技能', action: '随便做点', context: ['推送', '技能沉淀', '校验'], outcome: 'success',
  })
  assert.equal(row.family, '技能沉淀')
})

check('4) 混合对象/主题/泛词时也取第一个非泛词动作标签（保持顺序）', () => {
  const row = storeRow({
    intent: '把经验固化成技能', action: '随便做点', context: ['Word', '推送', '技能沉淀', '校验'], outcome: 'success',
  })
  assert.equal(row.family, '技能沉淀')
})

check('4) 只有泛词动作标签且动作推不出族 → 不写 family（不瞎造）', () => {
  const row = storeRow({
    intent: '做一件杂事', action: '随便做点', context: ['推送', '校验'], outcome: 'success',
  })
  assert.equal('family' in row, false)
  assert.equal(row.action, '随便做点')
})

check('4) 显式 family 优先于泛词动作标签与 specificFamilyOf', () => {
  const row = storeRow({
    intent: '把插件发到远端', action: 'git push origin main', context: ['推送'], family: '写断言', outcome: 'success',
  })
  assert.equal(row.family, '写断言')
})

check('4) labels 与 context 合并后同样参与非泛词动作标签推导', () => {
  const row = storeRow({
    intent: '整理一下交付记录', action: '随便做点', context: [], labels: ['技能沉淀'], outcome: 'success',
  })
  assert.equal(row.family, '技能沉淀')
})

check('4) 三级都推不出 → 不写 family（记录本身仍落库）', () => {
  const row = storeRow({
    intent: '把背景资料整理一遍', action: '这是背景说明', context: ['Word'], outcome: 'success',
  })
  assert.equal('family' in row, false)
  assert.equal(row.action, '这是背景说明')
})

// —————————————————————————————————————————————————————————————
// 工具层公共准备（临时 dataDir；不碰真实 .exp）
// —————————————————————————————————————————————————————————————
resetTagOverridesForTests()
const toolDir = tempDir('exp-038-w2-tools-')
ensureDefaultTypes(toolDir)
const toolDefs = buildTools((definition) => definition, { dataDir: toolDir, autoBind: false })
const call = (name, args) => {
  const tool = toolDefs.find((item) => item.name === name)
  assert.ok(tool, `${name} 未注册`)
  return tool.execute(args)
}
const rowsNow = () => readStore(toolDir).experiences
const rowById = (id) => rowsNow().find((item) => item.id === id)
function assertSkipped(receipt, pattern) {
  assert.equal(receipt.skipped, true, `应拒记：${JSON.stringify(receipt)}`)
  assert.equal(receipt.id, undefined, '拒记不应返回经验 id')
  assert.ok(typeof receipt.reason === 'string' && receipt.reason !== '', '拒记必须说明 reason')
  assert.ok(typeof receipt.suggestion === 'string' && receipt.suggestion !== '', '拒记必须给 suggestion')
  if (pattern !== undefined) assert.match(receipt.reason, pattern)
}

saveTagOverride(toolDir, { name: '契约断言', facet: 'direction', family: '写断言' })
saveTagOverride(toolDir, { name: 'PR 回写', facet: 'direction', family: 'git 推送' })

// —————————————————————————————————————————————————————————————
// 3) engram_record.force：只覆盖记录门槛，不覆盖族名合法性
// —————————————————————————————————————————————————————————————
check('3) force 覆盖通用单步门槛：force + npm test 可记，族按动作推导', () => {
  const out = call('engram_record', {
    intent: '记一条环境怪癖', action: 'npm test', outcome: 'success', force: true,
  })
  assert.notEqual(out.skipped, true, JSON.stringify(out))
  assert.ok(out.id)
  const row = rowById(out.id)
  assert.ok(row)
  assert.equal(row.family, '跑测试')
})

check('3) 对照：同一通用单步不加 force 仍拒记（门槛本身没被放宽）', () => {
  const out = call('engram_record', { intent: '日常巡检', action: 'npm test', outcome: 'success' })
  assertSkipped(out, /通用单步/u)
})

check('3) force 不覆盖族名合法性：对象词/泛词/路径/版本/超长 + force 仍 skipped', () => {
  const before = rowsNow().length
  const cases = [
    ['对象词', '代码', /对象词/u],
    ['裸泛词', '执行', /太泛/u],
    ['路径/冒号', 'a:b', /路径\/版本号/u],
    ['纯数字版本', '1.2.3', /路径\/版本号/u],
    ['v 前缀版本', 'v1.2.3', /路径\/版本号/u],
    ['超长', '改'.repeat(13), /最多 12 字/u],
  ]
  for (const [label, family, pattern] of cases) {
    const out = call('engram_record', {
      intent: `force ${label} 探针`, action: '改 a.js 补注释', outcome: 'success', family, force: true,
    })
    assert.equal(out.skipped, true, `${label}（${family}）force 不应放行：${JSON.stringify(out)}`)
    assert.equal(out.id, undefined)
    assert.match(out.reason, /族名不合法/u)
    assert.match(out.reason, pattern)
  }
  assert.equal(rowsNow().length, before, '被族名校验拒掉的记录不能落库')
})

check('3) 负面结果放行记录门槛，但不放行违规族名（无 force 同样拒）', () => {
  const out = call('engram_record', {
    intent: '记一条失败经验', action: '改 a.js 补注释', outcome: 'failed', family: '代码',
  })
  assert.equal(out.skipped, true)
  assert.match(out.reason, /族名不合法/u)
})

check('3) force 不覆盖空动作：空/空白 action + force 仍拒', () => {
  for (const action of ['', '   ']) {
    const out = call('engram_record', { intent: '只有意图', action, outcome: 'success', force: true })
    assertSkipped(out, /没有可执行动作/u)
  }
})

check('3) 族名长度边界在记录路径同样生效：12 字可记、13 字拒', () => {
  const ok = call('engram_record', {
    intent: '记一条十二字族名的做法', action: '改 a.js 补注释', outcome: 'success', family: '改'.repeat(12),
  })
  assert.notEqual(ok.skipped, true, JSON.stringify(ok))
  assert.equal([...rowById(ok.id).family].length, 12)
  const bad = call('engram_record', {
    intent: '记一条十三字族名的做法', action: '改 a.js 补注释', outcome: 'success', family: '改'.repeat(13),
  })
  assertSkipped(bad, /族名不合法|最多 12 字/u)
})

// —————————————————————————————————————————————————————————————
// 5) engram_record 引用方向：同族接受、跨族拒收（显式/推导族都要查）
// —————————————————————————————————————————————————————————————
check('5) 同族已登记方向：接受并落库', () => {
  const out = call('engram_record', {
    intent: '给插件写契约断言的做法', action: '按宿主契约写断言并跑绿', outcome: 'success',
    family: '写断言', labels: ['契约断言'],
  })
  assert.notEqual(out.skipped, true, JSON.stringify(out))
  assert.ok(out.id)
  const row = rowById(out.id)
  assert.ok(Array.isArray(row.context) && row.context.includes('契约断言'), JSON.stringify(row.context))
  assert.equal(facetOf('契约断言'), 'direction')
  assert.equal(directionFamilyOf('契约断言'), '写断言')
})

check('5) 跨族已登记方向：拒收并报出归属族', () => {
  const before = rowsNow().length
  const out = call('engram_record', {
    intent: '给插件写契约断言的做法（跨族方向）', action: '按宿主契约写断言并跑绿', outcome: 'success',
    family: '写断言', labels: ['PR 回写'],
  })
  assertSkipped(out, /不符/u)
  assert.match(out.reason, /git 推送/u)
  assert.equal(rowsNow().length, before)
})

check('5) 未显式给 family 时，推导族也参与方向归属校验', () => {
  const out = call('engram_record', {
    intent: '把提交推到远端', action: 'git push origin main', outcome: 'success', labels: ['契约断言'],
  })
  assertSkipped(out, /不符/u)
  assert.match(out.reason, /写断言/u)
  assert.match(out.reason, /git 推送/u)
})

check('5) 归属族按族键归一（大小写/多余空格）：engram_record 路径仍接受同族方向', () => {
  const out = call('engram_record', {
    intent: '用 git 推送交付并补 PR 回写', action: 'git push origin main 并补 PR 回写', outcome: 'success',
    family: '  GIT   PUSH  ', labels: ['PR 回写'],
  })
  assert.notEqual(out.skipped, true, JSON.stringify(out))
  const row = rowById(out.id)
  assert.equal(row.family, 'git 推送')
  assert.ok(row.context.includes('PR 回写'))
})

check('5) 未登记的「方向样自由文本」不算 direction：不冒充方向、不触发跨族拒收', () => {
  const out = call('engram_record', {
    intent: '给插件写契约断言（带自由标签）', action: '按宿主契约写断言并跑绿', outcome: 'success',
    family: '写断言', labels: ['未登记方向'],
  })
  assert.notEqual(out.skipped, true, JSON.stringify(out))
  assert.notEqual(facetOf('未登记方向'), 'direction')
})

// —————————————————————————————————————————————————————————————
// 5b) objects：对象步 direction 同族落库 / 跨族与未登记拒收
// —————————————————————————————————————————————————————————————
check('5b) engram_object：同族已登记方向落到 step.direction', () => {
  const out = call('engram_object', {
    action: 'create', object: '写契约断言这件任务',
    chain: [{ family: '写断言', direction: '契约断言', note: '先读宿主契约' }],
  })
  assert.match(out.id, /^ob_/u)
  const obj = readObjects(toolDir).find((item) => item.id === out.id)
  assert.ok(obj)
  assert.equal(obj.chains[0].steps[0].direction, '契约断言')
})

check('5b) engram_object：跨族方向拒收', () => {
  assert.throws(() => call('engram_object', {
    action: 'create', object: '方向跨族任务',
    chain: [{ family: '写断言', direction: 'PR 回写' }],
  }), /不属于/u)
})

check('5b) engram_object：未登记方向拒收（自由文本不进 direction）', () => {
  assert.throws(() => call('engram_object', {
    action: 'create', object: '方向未登记任务',
    chain: [{ family: '写断言', direction: '未登记自由文本方向' }],
  }), /方向/u)
})

// —————————————————————————————————————————————————————————————
// 6) engram_type labels 参数 + direction 登记要求归属族已登记
// —————————————————————————————————————————————————————————————
let rowForLabelId = ''
check('6-setup) 铺一条 写断言 族经验，供方向登记使用', () => {
  const out = call('engram_record', {
    intent: '给方向登记铺一条写断言经验', action: '按宿主契约写断言并补一格类型', outcome: 'success', family: '写断言',
  })
  assert.ok(out.id, JSON.stringify(out))
  rowForLabelId = out.id
})

check('6) engram_type 暴露 labels 参数（数组）', () => {
  const typeTool = toolDefs.find((tool) => tool.name === 'engram_type')
  assert.ok(typeTool)
  assert.ok(typeTool.parameters && typeTool.parameters.labels, 'engram_type 缺 labels 参数')
  assert.equal(typeTool.parameters.labels.type, 'array')
  assert.match(String(typeTool.parameters.labels.description), /标签名/u)
})

check('6) 归属族有经验行：engram_type label 登记 direction 成功并挂到经验', () => {
  const out = call('engram_type', {
    action: 'label', id: rowForLabelId, labels: ['回归断言'], facet: 'direction', family: '写断言',
  })
  assert.ok(out.labels.includes('回归断言'), JSON.stringify(out.labels))
  assert.equal(directionFamilyOf('回归断言'), '写断言')
})

check('6) 归属族未登记（无行、无 families.json）：拒收并指路', () => {
  assert.throws(() => call('engram_type', {
    action: 'label', id: rowForLabelId, labels: ['无主方向'], facet: 'direction', family: '从未登记的族',
  }), /未登记/u)
  assert.equal(directionsOfFamily('从未登记的族').length, 0)
})

check('6) 归属族是对象词/泛词：族名校验先拒', () => {
  assert.throws(() => call('engram_type', {
    action: 'label', id: rowForLabelId, labels: ['对象族方向'], facet: 'direction', family: '代码',
  }), /对象词/u)
  assert.throws(() => call('engram_type', {
    action: 'label', id: rowForLabelId, labels: ['泛词族方向'], facet: 'direction', family: '执行',
  }), /太泛/u)
})

check('6) 归属族只登记在 families.json（无经验行）：known-family 校验放行（随后只因行族不符报错）', () => {
  const created = call('engram_family', { action: 'create', family: '改缓存' })
  assert.equal(created.created, true, JSON.stringify(created))
  let error = null
  try {
    call('engram_type', {
      action: 'label', id: rowForLabelId, labels: ['缓存方向'], facet: 'direction', family: '改缓存',
    })
  } catch (caught) {
    error = caught
  }
  assert.ok(error, '行族是 写断言 而方向归属 改缓存，应报归属族不符')
  assert.match(error.message, /不符/u)
  assert.doesNotMatch(error.message, /未登记/u)
})

check('6) direction 名带前后/多余空格：按单空格归一后登记并可用于该族', () => {
  const out = call('engram_type', {
    action: 'label', id: rowForLabelId, labels: ['  空白   方向  '], facet: 'direction', family: '写断言',
  })
  assert.ok(out.labels.includes('空白 方向'), JSON.stringify(out.labels))
  assert.deepEqual(validateDirectionForFamily(' 空白  方向 ', '写断言'), { ok: true, name: '空白 方向', reason: '' })
})

check('6) direction 超长：12 字可登记，13 字拒（超长不落词表）', () => {
  const twelve = '方向'.repeat(6)
  assert.equal([...twelve].length, 12)
  const out = call('engram_type', {
    action: 'label', id: rowForLabelId, labels: [twelve], facet: 'direction', family: '写断言',
  })
  assert.ok(out.labels.includes(twelve))
  assert.equal(validateDirectionForFamily(twelve, '写断言').ok, true)
  const thirteen = `${twelve}测`
  assert.throws(() => call('engram_type', {
    action: 'label', id: rowForLabelId, labels: [thirteen], facet: 'direction', family: '写断言',
  }), /不能超过 12 字/u)
  assert.equal(facetOf(thirteen), null)
})

check('6) 已登记方向跨族挂到经验：拒收', () => {
  assert.throws(() => call('engram_type', {
    action: 'label', id: rowForLabelId, labels: ['PR 回写'],
  }), /不符/u)
})

check('6) 缺 facet / direction 缺 family：分别报「必须指定面」「必须给 family」', () => {
  assert.throws(() => call('engram_type', {
    action: 'label', id: rowForLabelId, labels: ['无面方向'],
  }), /必须指定面/u)
  assert.throws(() => call('engram_type', {
    action: 'label', id: rowForLabelId, labels: ['缺族方向'], facet: 'direction',
  }), /family/u)
})

// —————————————————————————————————————————————————————————————
// 7) 裸命令/裸单步 suggestion 指路 engram_object
// —————————————————————————————————————————————————————————————
check('7) 通用单步：skipped 且 suggestion 指路 engram_object', () => {
  const out = call('engram_record', { intent: '日常巡检', action: 'git status', outcome: 'success' })
  assertSkipped(out, /通用单步/u)
  assert.match(out.suggestion, /engram_object/u)
})

check('7) 裸单文件编辑：skipped 且 suggestion 指路 engram_object', () => {
  const out = call('engram_record', { intent: '把插件修好', action: '改 kernel/tools.js', outcome: 'success' })
  assertSkipped(out, /单文件/u)
  assert.match(out.suggestion, /engram_object/u)
})

check('7) 裸工具名/命令：skipped 且 suggestion 指路 engram_object', () => {
  const out = call('engram_record', { intent: '把插件修好', action: 'getData', outcome: 'success' })
  assertSkipped(out, /裸工具名|裸命令/u)
  assert.match(out.suggestion, /engram_object/u)
})

check('7) 对照：写清技法的记录不拒、不带 suggestion（不误导去 engram_object）', () => {
  const out = call('engram_record', {
    intent: '给记录入口补门槛', action: '改 kernel/tools.js 的记录门槛让 force 只覆盖门槛', outcome: 'success',
  })
  assert.notEqual(out.skipped, true, JSON.stringify(out))
  assert.equal(out.suggestion, undefined)
  assert.equal(rowById(out.id).family, '改代码')
})

check('7) 对照：族名太泛的 suggestion 仍指路「具体动作」，不是任务流水', () => {
  const out = call('engram_record', {
    intent: '整理记录', action: '改 a.js 补注释', outcome: 'success', family: '校验',
  })
  assertSkipped(out, /族名太泛/u)
  assert.match(out.suggestion, /具体动作|动词\+名词/u)
  assert.doesNotMatch(out.suggestion, /engram_object/u)
})

// —————————————————————————————————————————————————————————————
// 收尾：清全局词表 + 临时目录
// —————————————————————————————————————————————————————————————
resetTagOverridesForTests()
for (const dir of tempDirs) {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // 临时目录清理失败不影响结论
  }
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
