/**
 * 0.38 · W1 白盒测试：族=动作模式 / 方向=族内场景 / 标签面 / 对象步方向 / 族推导 / 自动记录分流
 *
 * 覆盖范围（计划书-0.38 §3.1 / §3.6 / §3.7 / P2 / P5）：
 *  1) 族=可复用动作模式；方向=族内场景标签（写断言→契约断言/回归断言/探针先行）
 *  2) TAG_FACETS 含 direction；TAG_REQUIRED_FACETS 为空（动作由族承担）
 *  3) 词表条目 family 归属仅 direction；saveTagOverride 的方向/非方向 family 约束
 *  4) validateDirectionForFamily / directionsOfFamily / directionFamilyOf 的正反例
 *  5) validateFamilyName：空/未分族/对象词/裸泛词/超长/路径版本
 *  6) store 族推导：显式 family > context 首个动作面标签 > specificFamilyOf(action)
 *  7) objects.buildSteps 的 direction 选项：requireDirection / resolveDirection / 抛错冒泡 / 向后兼容
 *  8) auto-record.classifyAutoTurn 门槛边界（1/2）与 buildAutoObject 入参形状
 *
 * 只读代码 + 只写临时目录（fs.mkdtempSync），不触碰真实经验库。
 * Run: node kernel/tests/iter-038-w1-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  TAG_FACETS,
  TAG_REQUIRED_FACETS,
  directionFamilyOf,
  directionsOfFamily,
  extractQueryTags,
  facetOf,
  groupByFacet,
  readTagOverrides,
  registrySnapshot,
  resetTagOverridesForTests,
  saveTagOverride,
  tagEntry,
  validateDirectionForFamily,
  validateTagSet,
} from '../tag-registry.js'
import { validateFamilyName } from '../family-tools.js'
import { buildSteps } from '../objects.js'
import { buildAutoObject, classifyAutoTurn, DEFAULT_OBJECT_MIN_STEPS } from '../auto-record.js'
import { readStore, upsertExperience } from '../store.js'

const tempDirs = []
function makeTemp(prefix) {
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

// 词表是模块级单例：先清空覆盖，再在临时目录里登记方向标签。
resetTagOverridesForTests()
const registryDir = makeTemp('exp-038-w1-tags-')
const registerDirection = (name, family, aliases = []) => saveTagOverride(registryDir, { name, facet: 'direction', family, aliases })

// —————————————————————————————————————————————————————————————
// 2) 标签面与必填面：direction 在列，动作面不再强制
// —————————————————————————————————————————————————————————————
check('2) TAG_FACETS = action/direction/topic/quality（direction 已入列）', () => {
  assert.deepEqual(TAG_FACETS, ['action', 'direction', 'topic', 'quality'])
})

check('2) TAG_REQUIRED_FACETS 为空：动作由族承担，不再强制任何面', () => {
  assert.deepEqual(TAG_REQUIRED_FACETS, [])
  const snapshot = registrySnapshot()
  assert.deepEqual(snapshot.required, [])
  assert.deepEqual(snapshot.facets, TAG_FACETS)
})

check('2) 只有主题标签也通过校验（不再因缺动作面报 warning）', () => {
  const out = validateTagSet(['研学课'])
  assert.equal(out.ok, true, out.warning)
  assert.deepEqual(out.missing, [])
  assert.equal(out.warning, '')
  assert.deepEqual(out.facets.topic, ['研学课'])
})

check('2) 未登记标签仍被拒（0 个动作面不等于放行任意自由词）', () => {
  const out = validateTagSet(['这个词没登记'])
  assert.equal(out.ok, false)
  assert.equal(out.rejected.length, 1)
  assert.deepEqual(out.missing, [])
})

// —————————————————————————————————————————————————————————————
// 3) 词表条目 family 归属：只有 direction 能带，且必须带
// —————————————————————————————————————————————————————————————
check('3) direction 标签登记成功，词表条目带 family 归属', () => {
  const saved = registerDirection('契约断言', '写断言')
  assert.deepEqual(saved, { name: '契约断言', facet: 'direction' })
  assert.equal(facetOf('契约断言'), 'direction')
  assert.equal(tagEntry('契约断言').family, '写断言')
  assert.equal(directionFamilyOf('契约断言'), '写断言')
  const entry = readTagOverrides(registryDir).find((item) => item.name === '契约断言')
  assert.equal(entry.family, '写断言')
})

check('3) direction 缺 family → 抛错', () => {
  assert.throws(() => saveTagOverride(registryDir, { name: '回归断言缺族', facet: 'direction' }), /必须指明归属族/u)
  assert.throws(() => saveTagOverride(registryDir, { name: '回归断言空族', facet: 'direction', family: '   ' }), /必须指明归属族/u)
})

check('3) 非 direction 面带 family → 抛错（direction 之外不许带族）', () => {
  assert.throws(() => saveTagOverride(registryDir, { name: '随便主题', facet: 'topic', family: '写断言' }), /只有方向标签能带族归属/u)
  assert.throws(() => saveTagOverride(registryDir, { name: '随便质量', facet: 'quality', family: '写断言' }), /只有方向标签能带族归属/u)
})

check('3) 非 direction 面不带 family 可正常登记，条目不带族归属', () => {
  const saved = saveTagOverride(registryDir, { name: '跨轮对照', facet: 'topic' })
  assert.deepEqual(saved, { name: '跨轮对照', facet: 'topic' })
  assert.equal(directionFamilyOf('跨轮对照'), null)
  const snapshot = registrySnapshot()
  assert.ok(snapshot.groups.topic.some((item) => item.name === '跨轮对照'))
  assert.ok(snapshot.groups.topic.every((item) => !('family' in item)), 'topic 条目不该出现 family 字段')
  assert.ok(snapshot.groups.direction.every((item) => typeof item.family === 'string' && item.family !== ''), 'direction 条目必须带 family')
})

check('3) 登记边界：空目录/空名/非法面/重复/内建词', () => {
  assert.throws(() => saveTagOverride('', { name: 'x', facet: 'topic' }), /没有数据目录/u)
  assert.throws(() => saveTagOverride(registryDir, { name: '   ', facet: 'topic' }), /标签名不能为空/u)
  assert.throws(() => saveTagOverride(registryDir, { name: '对象面词', facet: 'object' }), /标签面必须是/u)
  assert.throws(() => registerDirection('契约断言', '写断言'), /已经登记过/u)
  assert.throws(() => saveTagOverride(registryDir, { name: '推送', facet: 'topic' }), /内建词/u)
})

check('3) 再登记两个方向 + 一个 git 族方向（顺序固定，供族内方向列表断言）', () => {
  registerDirection('回归断言', '写断言')
  registerDirection('探针先行', '写断言', ['probe-first'])
  registerDirection('PR 回写', 'git 推送')
  assert.equal(readTagOverrides(registryDir).filter((item) => item.facet === 'direction').length, 4)
  assert.throws(() => registerDirection('pr 回写', '写断言'), /已经登记过/u, '重复判断不区分大小写')
})

// —————————————————————————————————————————————————————————————
// 1) + 4) 方向 = 族内场景：登记 / 所属族 / 跨族拒绝
// —————————————————————————————————————————————————————————————
check('1) 方向是族内场景：写断言下三个方向都归属该族', () => {
  assert.equal(facetOf('契约断言'), 'direction')
  assert.equal(facetOf('回归断言'), 'direction')
  assert.equal(facetOf('探针先行'), 'direction')
  assert.deepEqual(directionsOfFamily('写断言'), ['契约断言', '回归断言', '探针先行'])
  assert.deepEqual(directionsOfFamily('跑测试'), [])
})

check('1) direction 不参与意图抽取（族内场景，不是 queryTags）', () => {
  const tags = extractQueryTags('写断言 契约断言 回归断言')
  assert.deepEqual(tags, { action: [], topic: [], quality: [] })
  assert.equal('direction' in tags, false)
})

check('4) validateDirectionForFamily：已登记 + 归属族匹配 → ok，返回规范名', () => {
  assert.deepEqual(validateDirectionForFamily('契约断言', '写断言'), { ok: true, name: '契约断言', reason: '' })
  assert.deepEqual(validateDirectionForFamily('  契约断言  ', '  写断言  '), { ok: true, name: '契约断言', reason: '' })
})

check('4) 空方向：空串/空白/null/undefined 一律拒', () => {
  for (const value of ['', '   ', null, undefined]) {
    const out = validateDirectionForFamily(value, '写断言')
    assert.equal(out.ok, false)
    assert.equal(out.reason, '方向不能为空')
  }
})

check('4) 未登记方向：自由文本拒收，并指向登记入口', () => {
  const out = validateDirectionForFamily('这是自由文本方向', '写断言')
  assert.equal(out.ok, false)
  assert.match(out.reason, /已登记的方向标签/u)
  assert.match(out.reason, /engram_type label/u)
})

check('4) 非 direction 面（如动作标签）不能当方向', () => {
  const out = validateDirectionForFamily('校验', '写断言')
  assert.equal(out.ok, false)
  assert.match(out.reason, /不是方向标签/u)
})

check('4) 跨族方向拒收，报出实际归属族', () => {
  const out = validateDirectionForFamily('契约断言', '跑测试')
  assert.equal(out.ok, false)
  assert.match(out.reason, /属于族「写断言」/u)
  assert.match(out.reason, /不属于「跑测试」/u)
})

check('4) 归属族比较不区分大小写；family 为空时只校验「已登记方向」', () => {
  assert.equal(validateDirectionForFamily('PR 回写', 'GIT 推送').ok, true)
  assert.equal(validateDirectionForFamily('PR 回写', 'git 推送').ok, true)
  assert.equal(validateDirectionForFamily('契约断言', '').ok, true)
  assert.equal(validateDirectionForFamily('契约断言', null).ok, true)
})

check('4) directionFamilyOf / directionsOfFamily 的非方向与未知输入', () => {
  assert.equal(directionFamilyOf('PR 回写'), 'git 推送')
  assert.equal(directionFamilyOf('probe-first'), '写断言', '别名应解析到方向标签')
  assert.equal(directionFamilyOf('推送'), null)
  assert.equal(directionFamilyOf('这个词没登记'), null)
  assert.deepEqual(directionsOfFamily(''), [])
  assert.deepEqual(directionsOfFamily('GIT 推送'), ['PR 回写'])
  assert.deepEqual(directionsOfFamily('不存在的族'), [])
})

check('4) 别名也能通过「已登记 + 归属族」校验', () => {
  assert.deepEqual(validateDirectionForFamily('PROBE-FIRST', '写断言'), { ok: true, name: '探针先行', reason: '' })
})

check('1) groupByFacet 把 direction 单独分组，未知词进 other', () => {
  assert.deepEqual(groupByFacet(['契约断言', 'PR 回写', '推送', '研学课', '假绿', '临时自由词']), {
    action: ['推送'],
    direction: ['契约断言', 'PR 回写'],
    topic: ['研学课'],
    quality: ['假绿'],
    other: ['临时自由词'],
  })
})

check('2) 只给方向标签的标签集也通过（direction 不是必填面，但登记词可用）', () => {
  const out = validateTagSet(['契约断言'])
  assert.equal(out.ok, true)
  assert.deepEqual(out.facets.direction, ['契约断言'])
  assert.deepEqual(out.missing, [])
})

// 方向登记结束后清掉全局覆盖，避免影响后面的族推导/自动记录用例。
resetTagOverridesForTests()

// —————————————————————————————————————————————————————————————
// 5) validateFamilyName：空/未分族/对象词/裸泛词/超长/路径版本
// —————————————————————————————————————————————————————————————
check('5) 空/空白/null/undefined → 「族名不能为空」', () => {
  for (const value of ['', '   ', null, undefined]) {
    assert.throws(() => validateFamilyName(value), /族名不能为空/u)
  }
})

check('5) 「未分族」是保留族名（含空格变体）', () => {
  assert.throws(() => validateFamilyName('未分族'), /保留族名/u)
  assert.throws(() => validateFamilyName(' 未 分族 '), /保留族名/u, '中文间空格应被归一后再判断')
})

check('5) 纯对象词不能当族名（代码/课件/脚本/PPT/DSH插件/Agent）', () => {
  for (const value of ['代码', '课件', '脚本', 'PPT', 'DSH插件', 'Agent']) {
    assert.throws(() => validateFamilyName(value), /对象词不能当族名/u, `${value} 应被拒`)
  }
})

check('5) 裸泛词不能当族名（执行/校验/推送/测试/其它动作/操作）', () => {
  for (const value of ['执行', '校验', '推送', '测试', '其它动作', '操作']) {
    assert.throws(() => validateFamilyName(value), /族名太泛/u, `${value} 应被拒`)
  }
})

check('5) 超长：12 字是上限，13 字拒', () => {
  assert.equal(validateFamilyName('改'.repeat(12)), '改'.repeat(12))
  assert.throws(() => validateFamilyName('改'.repeat(13)), /最多 12 字/u)
})

check('5) 路径 / 版本号一律拒', () => {
  for (const value of ['a/b', 'a\\b', 'C:/tmp/x', 'a:b', '1.2.3', '12.5']) {
    assert.throws(() => validateFamilyName(value), /路径\/版本号/u, `${value} 应被拒`)
  }
})

check('5) 合法族名返回规范化结果（别名/大小写/中文空格）', () => {
  assert.equal(validateFamilyName('写断言'), '写断言')
  assert.equal(validateFamilyName('  GIT   PUSH '), 'git 推送')
  assert.equal(validateFamilyName('git commit'), 'git 提交')
  assert.equal(validateFamilyName('跑 测试'), '跑测试')
  assert.equal(validateFamilyName('跑 npm 测试'), '跑 npm 测试')
})

// —————————————————————————————————————————————————————————————
// 7) buildSteps：direction 解析、requireDirection、抛错冒泡、向后兼容
// —————————————————————————————————————————————————————————————
const resolveFamily = (name) => `F:${name}`

check('7) 不传 options：向后兼容，不带 direction 的步骤照常构建', () => {
  assert.deepEqual(buildSteps([{ family: '跑测试', note: ' 跑一遍 ' }], resolveFamily), [
    { familyId: 'F:跑测试', note: '跑一遍' },
  ])
  // 步骤也可以是裸族名（历史写法）
  assert.deepEqual(buildSteps(['写断言'], resolveFamily), [{ familyId: 'F:写断言' }])
})

check('7) 族名先归一，再传给 resolveFamily', () => {
  const seen = []
  const out = buildSteps([{ family: 'GIT  PUSH' }], (name) => { seen.push(name); return 'fam-id' })
  assert.equal(out[0].familyId, 'fam-id')
  assert.deepEqual(seen, ['git 推送'])
})

check('7) requireDirection=true 且缺方向 → 抛错（空串/空白也算缺）', () => {
  assert.throws(() => buildSteps([{ family: '写断言' }], resolveFamily, { requireDirection: true }), /每一步都要有方向标签/u)
  assert.throws(() => buildSteps([{ family: '写断言', direction: '   ' }], resolveFamily, { requireDirection: true }), /每一步都要有方向标签/u)
})

check('7) 带 direction 却没给解析器 → 抛错（不静默落自由文本）', () => {
  assert.throws(() => buildSteps([{ family: '写断言', direction: '契约断言' }], resolveFamily), /没有提供方向解析器/u)
  assert.throws(() => buildSteps([{ family: '写断言', direction: '契约断言' }], resolveFamily, {}), /没有提供方向解析器/u)
})

check('7) resolveDirection 收到（归一后的族名, 原方向），返回值落到 step.direction', () => {
  const calls = []
  const out = buildSteps([{ family: 'git push', direction: '回归断言', note: '第一版', outcome: 'failed' }], resolveFamily, {
    resolveDirection: (familyName, direction) => { calls.push([familyName, direction]); return `D:${direction}` },
  })
  assert.deepEqual(calls, [['git 推送', '回归断言']])
  assert.deepEqual(out, [{ familyId: 'F:git 推送', direction: 'D:回归断言', note: '第一版', outcome: 'failed' }])
})

check('7) requireDirection=true 且方向齐全 → 正常通过', () => {
  const out = buildSteps([{ family: '写断言', direction: '契约断言' }], resolveFamily, {
    requireDirection: true,
    resolveDirection: (familyName, direction) => direction,
  })
  assert.deepEqual(out, [{ familyId: 'F:写断言', direction: '契约断言' }])
})

check('7) resolveDirection 抛错必须冒泡（跨族/未登记由调用方裁决）', () => {
  assert.throws(() => buildSteps([{ family: '写断言', direction: '回归断言' }], resolveFamily, {
    resolveDirection: () => { throw new Error('跨族方向不许') },
  }), /跨族方向不许/u)
})

check('7) resolveFamily 抛错必须冒泡', () => {
  assert.throws(() => buildSteps([{ family: '未登记族' }], () => { throw new Error('族未登记') }), /族未登记/u)
})

check('7) 空/非数组 steps → 抛错', () => {
  for (const value of [[], null, undefined, 'not-array']) {
    assert.throws(() => buildSteps(value, resolveFamily), /至少要有 1 步/u)
  }
})

check('7) 缺族名 → 抛错（缺字段/空串/空白/null 步骤）', () => {
  for (const value of [[{ note: 'x' }], [{ family: '   ' }], [null]]) {
    assert.throws(() => buildSteps(value, resolveFamily), /每一步都要有族名/u)
  }
})

check('7) note 上限 200 字；outcome 只收 ok/failed/skipped（ok 省略不存）', () => {
  const [longNote] = buildSteps([{ family: '跑测试', note: '字'.repeat(250) }], resolveFamily)
  assert.equal([...longNote.note].length, 200)
  assert.equal(buildSteps([{ family: '跑测试', outcome: 'ok' }], resolveFamily)[0].outcome, undefined)
  assert.equal(buildSteps([{ family: '跑测试', outcome: 'skipped' }], resolveFamily)[0].outcome, 'skipped')
  assert.throws(() => buildSteps([{ family: '跑测试', outcome: 'done' }], resolveFamily), /outcome 只能是/u)
})

check('7) 不带方向的步骤没有 direction 字段（不是空串占位）', () => {
  const [step] = buildSteps([{ family: '跑测试' }], resolveFamily)
  assert.equal('direction' in step, false)
})

// —————————————————————————————————————————————————————————————
// 6) store 族推导：显式 family > context 首个动作面标签 > specificFamilyOf(action)
// —————————————————————————————————————————————————————————————
function recordRow(input) {
  const store = readStore(makeTemp('exp-038-w1-store-'))
  return upsertExperience(store, input, { skipClusters: true }).experience
}

check('6) 显式 family 优先于 context 动作标签（upsert 阶段也不被推导覆盖）', () => {
  const row = recordRow({ intent: '把经验库发布出去', action: 'git push origin main', context: ['推送'], family: '写断言', outcome: 'success' })
  assert.equal(row.family, '写断言')
})

check('6) 显式 family 优先于 specificFamilyOf(动作文本)', () => {
  const row = recordRow({ intent: '给插件做一次发布', action: 'git push origin main', family: '写断言', outcome: 'success' })
  assert.equal(row.family, '写断言')
})

check('6) 泛词动作标签不当作族：取 context 里第一个【非泛词】动作面标签（保持顺序）', () => {
  const row = recordRow({ intent: '把经验固化成技能', action: '随便做点', context: ['Word', '推送', '技能沉淀', '校验'], outcome: 'success' })
  assert.equal(row.family, '技能沉淀')
})

check('6) 泛词动作标签（推送/校验）不会被当成族', () => {
  const row = recordRow({ intent: '把改动整理后交付', action: '随便做点', context: ['推送', '校验'], outcome: 'success' })
  assert.equal('family' in row, false)
})

check('6) 泛词动作标签不当族，落 specificFamilyOf(动作文本)', () => {
  const row = recordRow({ intent: '把改动整理后交付', action: 'git push origin main', context: ['校验'], outcome: 'success' })
  assert.equal(row.family, 'git 推送')
})

check('6) 没有动作标签时用 specificFamilyOf(action) 兜底', () => {
  const row = recordRow({ intent: '把插件发到远端', action: 'git push origin main', context: ['研学课'], outcome: 'success' })
  assert.equal(row.family, 'git 推送')
})

check('6) labels 与 context 合并后同样参与【非泛词】动作面标签推导', () => {
  const row = recordRow({ intent: '整理一下交付记录', action: '随便做点', context: [], labels: ['技能沉淀'], outcome: 'success' })
  assert.equal(row.family, '技能沉淀')
})

check('6) 三级都推不出 → 不写 family（不瞎造族，记录本身仍落库）', () => {
  const row = recordRow({ intent: '把背景资料整理一遍', action: '这是背景说明', context: ['Word'], outcome: 'success' })
  assert.equal('family' in row, false)
  assert.equal(row.action, '这是背景说明')
})

// —————————————————————————————————————————————————————————————
// 8) auto-record：多步→对象 / 单步→经验
// —————————————————————————————————————————————————————————————
const pwsh = (command, isError = false) => ({ name: 'pwsh', args: { command }, isError })
const writeTool = (filePath, isError = false) => ({ name: 'write', args: { path: filePath }, isError })
const deliverTools = (count) => Array.from({ length: count }, (_, index) => pwsh(`git push origin n${index}`))

check('8) DEFAULT_OBJECT_MIN_STEPS 是「多步」的有效门槛（≥2）', () => {
  assert.equal(Number.isInteger(DEFAULT_OBJECT_MIN_STEPS), true)
  assert.ok(DEFAULT_OBJECT_MIN_STEPS >= 2)
  assert.equal(classifyAutoTurn(deliverTools(DEFAULT_OBJECT_MIN_STEPS)), 'object')
  assert.equal(classifyAutoTurn(deliverTools(DEFAULT_OBJECT_MIN_STEPS - 1)), 'experience')
})

check('8) 交付步数=0 或不足门槛 → experience；非数组/null → experience', () => {
  assert.equal(classifyAutoTurn([]), 'experience')
  assert.equal(classifyAutoTurn([pwsh('npm test')]), 'experience')
  assert.equal(classifyAutoTurn(null), 'experience')
  assert.equal(classifyAutoTurn('not-array'), 'experience')
})

check('8) 只读工具/记忆自身工具不算交付步', () => {
  const tools = [
    { name: 'read', args: {} }, { name: 'grep', args: {} }, { name: 'glob', args: {} },
    { name: 'todo_write', args: {} }, { name: 'list_agents', args: {} },
    { name: 'engram_record', args: {} }, { name: 'engram_object', args: {} },
    pwsh('npm test'),
  ]
  assert.equal(classifyAutoTurn(tools), 'experience')
})

check('8) 门槛边界 objectMinSteps=2：1 步 experience，2 步 object（含字符串/小数门限）', () => {
  assert.equal(classifyAutoTurn(deliverTools(1), { objectMinSteps: 2 }), 'experience')
  assert.equal(classifyAutoTurn(deliverTools(2), { objectMinSteps: 2 }), 'object')
  assert.equal(classifyAutoTurn(deliverTools(2), { objectMinSteps: '2' }), 'object')
  assert.equal(classifyAutoTurn(deliverTools(2), { objectMinSteps: 2.9 }), 'object')
})

check('8) 门槛边界 objectMinSteps=1：1 次交付即达门槛 → object', () => {
  // 契约：交付步数 ≥ 门槛 → object。对象链允许 1 步，门槛 1 是合法配置。
  assert.equal(classifyAutoTurn(deliverTools(1), { objectMinSteps: 1 }), 'object')
  assert.equal(classifyAutoTurn(deliverTools(2), { objectMinSteps: 1 }), 'object')
})

check('8) 非法门槛 0 / 负数 / NaN → 回退默认门槛', () => {
  assert.equal(classifyAutoTurn(deliverTools(DEFAULT_OBJECT_MIN_STEPS - 1), { objectMinSteps: 0 }), 'experience')
  assert.equal(classifyAutoTurn(deliverTools(DEFAULT_OBJECT_MIN_STEPS - 1), { objectMinSteps: -5 }), 'experience')
  assert.equal(classifyAutoTurn(deliverTools(DEFAULT_OBJECT_MIN_STEPS - 1), { objectMinSteps: Number.NaN }), 'experience')
  assert.equal(classifyAutoTurn(deliverTools(DEFAULT_OBJECT_MIN_STEPS), { objectMinSteps: 0 }), 'object')
})

check('8) buildAutoObject：多步回合生成 engram_object create 入参，每步带推导族', () => {
  const intent = '发布插件到 GitHub 并验证'
  const tools = [pwsh('git add -A'), pwsh('git commit -m "x"'), pwsh('git push origin main')]
  const out = buildAutoObject({ sessionId: 's1', turn: 7, cwd: 'C:\\ws', intent, tools })
  assert.ok(out !== null)
  assert.equal(out.action, 'create')
  assert.equal(out.object, intent)
  assert.equal(out.chain.length, 3)
  assert.deepEqual(out.chain.map((step) => step.family), ['git 操作', 'git 提交', 'git 推送'])
  assert.deepEqual(out.chain.map((step) => step.note), ['git add -A', 'git commit -m "x"', 'git push origin main'])
  assert.ok(out.chain.every((step) => !('direction' in step)), '自动记录给不出方向，不能伪造方向')
  assert.match(out.note, /turn 7/u)
  assert.match(out.note, /3 次交付动作/u)
})

check('8) buildAutoObject：按 args.path 推导「改代码」，失败工具标 outcome=failed', () => {
  const tools = [pwsh('git add -A'), writeTool('src/x.js'), pwsh('git push origin main', true)]
  const out = buildAutoObject({ sessionId: 's2', turn: 1, cwd: '', intent: '改完代码提交并推送', tools })
  assert.ok(out !== null)
  assert.deepEqual(out.chain.map((step) => step.family), ['git 操作', '改代码', 'git 推送'])
  assert.equal(out.chain[2].outcome, 'failed')
  assert.equal('outcome' in out.chain[0], false)
})

check('8) buildAutoObject：不足门槛（默认 3）返回 null；objectMinSteps=2 时 2 步可成对象', () => {
  const two = [pwsh('git push origin main'), pwsh('npm test')]
  assert.equal(buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '发布并验证', tools: two }), null)
  const out = buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '发布并验证', tools: two, objectMinSteps: 2 })
  assert.ok(out !== null)
  assert.equal(out.chain.length, 2)
  assert.equal(buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '发布并验证', tools: [pwsh('git push origin main')], objectMinSteps: 2 }), null)
})

check('8) buildAutoObject：推不出族的步骤跳过；全推不出返回 null', () => {
  const out = buildAutoObject({
    sessionId: 's', turn: 1, cwd: '', intent: '做一件杂事',
    tools: [pwsh('alpha-unknown'), pwsh('beta-unknown'), pwsh('git push origin main')],
  })
  assert.ok(out !== null)
  assert.equal(out.chain.length, 1)
  assert.equal(out.chain[0].family, 'git 推送')
  assert.match(out.note, /3 次交付动作/u)
  assert.equal(buildAutoObject({
    sessionId: 's', turn: 1, cwd: '', intent: '做一件杂事',
    tools: [pwsh('alpha-unknown'), pwsh('beta-unknown'), pwsh('gamma-unknown')],
  }), null)
})

check('8) buildAutoObject：模型已手记 engram_record/engram_object → 不再自动造对象', () => {
  const tools = [pwsh('git add -A'), pwsh('git commit -m x'), pwsh('git push origin main'), { name: 'engram_record', args: {} }]
  assert.equal(buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '发布插件并验证', tools }), null)
  assert.equal(buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '发布插件并验证', tools: [...tools.slice(0, 3), { name: 'engram_object', args: {} }] }), null)
})

check('8) buildAutoObject：意图不可记（短/寒暄/宿主注入/空）→ null', () => {
  const tools = [pwsh('git add -A'), pwsh('git commit -m x'), pwsh('git push origin main')]
  for (const intent of ['', '嗯', '继续', '<system-reminder>x</system-reminder>', undefined, null]) {
    assert.equal(buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent, tools }), null)
  }
})

check('8) buildAutoObject：只读工具不进链；对象名按 40 码点截断', () => {
  const intent = '做'.repeat(45)
  const tools = [{ name: 'read', args: {} }, pwsh('git add -A'), pwsh('git commit -m x'), pwsh('git push origin main')]
  const out = buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent, tools })
  assert.ok(out !== null)
  assert.equal(out.chain.length, 3)
  assert.equal([...out.object].length, 40)
  assert.equal(out.object, '做'.repeat(40))
})

check('8) buildAutoObject：单步 note 按 120 码点截断', () => {
  const longCommand = `git push ${'x'.repeat(200)}`
  const tools = [pwsh(longCommand), pwsh('git commit -m x'), pwsh('npm test')]
  const out = buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '发布并验证一下', tools })
  assert.ok(out !== null)
  assert.equal([...out.chain[0].note].length, 120)
  assert.ok(out.chain[0].note.startsWith('git push '))
})

check('8) buildAutoObject：步骤上限 20，交付 21 步时只记 20 步', () => {
  const tools = deliverTools(21)
  const out = buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '连续推进很多步', tools })
  assert.ok(out !== null)
  assert.equal(out.chain.length, 20)
  assert.match(out.note, /21 次交付动作/u)
})

check('8) buildAutoObject：tools 为空/无交付工具 → null', () => {
  assert.equal(buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '发布并验证一下', tools: [] }), null)
  assert.equal(buildAutoObject({
    sessionId: 's', turn: 1, cwd: '', intent: '发布并验证一下',
    tools: [{ name: 'read', args: {} }, { name: 'grep', args: {} }],
  }), null)
})

// —————————————————————————————————————————————————————————————
resetTagOverridesForTests()
for (const dir of tempDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清理失败不影响结论 */ }
}
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
