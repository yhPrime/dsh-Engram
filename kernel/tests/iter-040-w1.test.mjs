/**
 * 0.40 · W1 白盒测试：标签分级收敛（对外三面 / 删 action 面与父组）
 *
 * 覆盖（计划书-0.40 §3–§5）：
 *  1) 三面常量：TAG_FACETS 仍含 action（内部识别），TAG_VISIBLE_FACETS 只 direction/topic/quality；
 *     facetOf('提交'/'推送'/'校验') 仍为 action，三面样本与未登记词各归其位。
 *  2) 可登记面：saveTagOverride / updateTagFacet 传 facet=action 明确拒（三面文案+收敛提示），拒收不落盘；
 *     合法 direction/topic/quality 照常登记、改面。
 *  3) parentOfTag：只按面名分（action → action），不再有「交付/沉淀/校验/其它动作」父组，TAG_PARENT_MAP 不再导出；
 *     未登记/空/null 归「其它」，别名先归一到规范名。
 *  4) tagTree：只出三面、无 action 分区/旧父组；覆盖率按传入行数算、同标签同行只计一次、别名归并、
 *     未登记自由词不冒充；空行/脏行边界。
 *  5) engram_type label：facet enum 只剩三面；传 facet=action 登记新词被明确拒且给迁移提示；
 *     拒收后词表/经验行都不留半写；合法 topic 面可登记。
 *  6) engram_record：传 action 标签（泛词 提交/推送/校验 与非泛词 技能沉淀）仍被剥，落库 context 不含任何 action 面词，
 *     显式族不被误伤——0.38 防线在 0.40 仍成立。
 *
 * 只读代码 + 只写临时目录（fs.mkdtempSync），不触碰真实经验库。
 * Run: node kernel/tests/iter-040-w1.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import * as familyTools from '../family-tools.js'
import { TAG_PARENT_OTHER, parentOfTag, tagTree } from '../family-tools.js'
import { buildTools } from '../tools.js'
import { ensureDefaultTypes, readStore, upsertExperience, writeStore } from '../store.js'
import {
  TAG_FACETS,
  TAG_VISIBLE_FACETS,
  directionFamilyOf,
  directionsOfFamily,
  ensureTagOverrides,
  facetOf,
  readTagOverrides,
  resetTagOverridesForTests,
  saveTagOverride,
  updateTagFacet,
} from '../tag-registry.js'

const tempDirs = []
function makeTemp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
function cleanup() {
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败不影响断言 */ }
  }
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

function facetErrorOf(fn) {
  try { fn() } catch (error) { return error }
  return null
}

// 词表是模块级单例：先清空用户覆盖，后面各段按需 ensureTagOverrides(临时目录)。
resetTagOverridesForTests()

// —————————————————————————————————————————————————————————————
// 1) 三面常量 vs 四面词表；facetOf 仍认 action
// —————————————————————————————————————————————————————————————
check('1) TAG_FACETS 保持四面（action 内部识别用），顺序 action/direction/topic/quality', () => {
  assert.deepEqual(TAG_FACETS, ['action', 'direction', 'topic', 'quality'])
})

check('1) TAG_VISIBLE_FACETS 只三面、顺序 direction/topic/quality，且是 TAG_FACETS 的子集（少 action）', () => {
  assert.deepEqual(TAG_VISIBLE_FACETS, ['direction', 'topic', 'quality'])
  assert.ok(!TAG_VISIBLE_FACETS.includes('action'), '对外三面不能含 action')
  for (const facet of TAG_VISIBLE_FACETS) assert.ok(TAG_FACETS.includes(facet), `${facet} 应在词表四面内`)
  assert.equal(TAG_FACETS.length, TAG_VISIBLE_FACETS.length + 1, '两套面只差一个 action')
})

check('1) facetOf 仍把 提交/推送/校验 认成 action（0.40 只删对外面，不删内部识别）', () => {
  for (const tag of ['提交', '推送', '校验']) {
    assert.equal(facetOf(tag), 'action', `${tag} 的 facetOf 应仍为 action`)
  }
})

check('1) facetOf 三面样本：问答=topic、研学课=topic、假绿=quality、未登记/空=null', () => {
  assert.equal(facetOf('问答'), 'topic')
  assert.equal(facetOf('研学课'), 'topic')
  assert.equal(facetOf('假绿'), 'quality')
  assert.equal(facetOf('从未登记的自由词'), null)
  assert.equal(facetOf(''), null)
  assert.equal(facetOf(null), null)
})

check('1) facetOf 别名先行：commit/push=action、研学=topic', () => {
  assert.equal(facetOf('commit'), 'action')
  assert.equal(facetOf('push'), 'action')
  assert.equal(facetOf('研学'), 'topic')
})

// —————————————————————————————————————————————————————————————
// 2) 可登记面：saveTagOverride / updateTagFacet 传 action 明确拒
// —————————————————————————————————————————————————————————————
const tagDir = makeTemp('exp-040-w1-tags-')

check('2) saveTagOverride 传 facet=action：明确拒，文案给三面+「action 面已收敛」', () => {
  const error = facetErrorOf(() => saveTagOverride(tagDir, { name: '动作新词', facet: 'action' }))
  assert.ok(error !== null, 'facet=action 应抛错')
  assert.match(error.message, /direction \/ topic \/ quality/u, `报错应只列三面：${error.message}`)
  assert.match(error.message, /action 面已收敛/u, `报错应说明 action 面已收敛：${error.message}`)
  assert.match(error.message, /direction/u, `报错应给 direction 迁移方向：${error.message}`)
})

check('2) saveTagOverride 拒收不落盘：词表仍为空、词表里没有 action 条目', () => {
  assert.deepEqual(readTagOverrides(tagDir), [])
})

check('2) saveTagOverride 其余非三面（object/空/未知）同样拒', () => {
  for (const facet of ['object', '', 'actions']) {
    const error = facetErrorOf(() => saveTagOverride(tagDir, { name: `面_${facet || '空'}`, facet }))
    assert.ok(error !== null, `facet=${JSON.stringify(facet)} 应抛错`)
    assert.match(error.message, /direction \/ topic \/ quality/u, `facet=${JSON.stringify(facet)} 报错应列三面：${error.message}`)
  }
  assert.deepEqual(readTagOverrides(tagDir), [])
})

check('2) saveTagOverride 合法三面照常登记：direction 带族归属', () => {
  const created = saveTagOverride(tagDir, { name: '契约断言', facet: 'direction', family: '跑测试' })
  assert.deepEqual(created, { name: '契约断言', facet: 'direction' })
  assert.equal(facetOf('契约断言'), 'direction')
  assert.equal(directionFamilyOf('契约断言'), '跑测试')
  assert.deepEqual(directionsOfFamily('跑测试'), ['契约断言'])
})

check('2) saveTagOverride 合法三面照常登记：topic 无族归属', () => {
  const created = saveTagOverride(tagDir, { name: '流程细节', facet: 'topic' })
  assert.deepEqual(created, { name: '流程细节', facet: 'topic' })
  assert.equal(facetOf('流程细节'), 'topic')
  const saved = readTagOverrides(tagDir)
  assert.equal(saved.find((item) => item.name === '流程细节').facet, 'topic')
  assert.equal(saved.find((item) => item.name === '流程细节').family, '', '非方向标签不该带族')
})

check('2) updateTagFacet 传 facet=action：明确拒，已登记方向不被改面', () => {
  const error = facetErrorOf(() => updateTagFacet(tagDir, { name: '契约断言', facet: 'action' }))
  assert.ok(error !== null, 'facet=action 应抛错')
  assert.match(error.message, /direction \/ topic \/ quality/u, `报错应只列三面：${error.message}`)
  assert.match(error.message, /action 面已收敛/u, `报错应说明 action 面已收敛：${error.message}`)
  assert.equal(facetOf('契约断言'), 'direction', '拒收后方向标签应保持 direction')
  assert.equal(directionFamilyOf('契约断言'), '跑测试', '拒收后族归属应保持')
})

check('2) updateTagFacet 面校验先于存在性检查：未登记词传 action 也报面错而非未登记', () => {
  const error = facetErrorOf(() => updateTagFacet(tagDir, { name: '根本没登记过', facet: 'action' }))
  assert.ok(error !== null, '应抛错')
  assert.match(error.message, /action 面已收敛/u, `应报面错误：${error.message}`)
  assert.doesNotMatch(error.message, /未登记/u, `不该先报未登记：${error.message}`)
})

check('2) updateTagFacet 合法改面照常：topic → quality', () => {
  const updated = updateTagFacet(tagDir, { name: '流程细节', facet: 'quality' })
  assert.deepEqual(updated, { name: '流程细节', facet: 'quality' })
  assert.equal(facetOf('流程细节'), 'quality')
})

// —————————————————————————————————————————————————————————————
// 3) parentOfTag：只按面名分，旧父组已删
// —————————————————————————————————————————————————————————————
ensureTagOverrides(tagDir)

check('3) parentOfTag 各面：direction/topic/quality/action 就是父级本身', () => {
  assert.equal(parentOfTag('契约断言'), 'direction')
  assert.equal(parentOfTag('问答'), 'topic')
  assert.equal(parentOfTag('假绿'), 'quality')
  assert.equal(parentOfTag('提交'), 'action')
  assert.equal(parentOfTag('推送'), 'action')
  assert.equal(parentOfTag('校验'), 'action')
})

check('3) 旧父组（交付/沉淀/校验/维护/整理/产出/其它动作）一个都不再返回', () => {
  const retiredParents = new Set(['交付', '沉淀', '校验', '维护', '整理', '产出', '其它动作'])
  for (const tag of ['提交', '推送', '校验', '验收', '恢复', '分类', '编写', '沉淀', '技能沉淀', '注册']) {
    const parent = parentOfTag(tag)
    assert.ok(!retiredParents.has(parent), `${tag} 不该再映射到旧父组「${parent}」`)
    assert.equal(parent, 'action', `${tag} 的父级应直接是面名 action`)
  }
})

check('3) TAG_PARENT_MAP 已从模块删除（不再导出）', () => {
  assert.equal('TAG_PARENT_MAP' in familyTools, false, 'family-tools 不应再导出 TAG_PARENT_MAP')
})

check('3) 未登记/空/null 归「其它」，别名先归一：commit=action、研学=topic', () => {
  assert.equal(TAG_PARENT_OTHER, '其它')
  assert.equal(parentOfTag('从未登记的自由词'), '其它')
  assert.equal(parentOfTag(''), '其它')
  assert.equal(parentOfTag(null), '其它')
  assert.equal(parentOfTag(undefined), '其它')
  assert.equal(parentOfTag('commit'), 'action')
  assert.equal(parentOfTag('研学'), 'topic')
})

// —————————————————————————————————————————————————————————————
// 4) tagTree：只出三面 + 结构与覆盖率
// —————————————————————————————————————————————————————————————
const treeRows = [
  { id: 'r1', context: ['问答', '契约断言'] },
  { id: 'r2', context: ['问答', '提交'] },
  { id: 'r3', context: ['假绿', '推送', '问答'] },
  { id: 'r4', context: ['从未登记的自由词'] },
]
const tree = tagTree(treeRows)
const childOf = (facet, name) => {
  const groups = tree.facets[facet]
  assert.ok(Array.isArray(groups), `${facet} 面应是数组：${JSON.stringify(Object.keys(tree.facets))}`)
  return groups.flatMap((group) => group.children).find((item) => item.name === name)
}

check('4) tagTree 只出三面：键恰为 direction/topic/quality，无 action 面', () => {
  assert.deepEqual(Object.keys(tree.facets), ['direction', 'topic', 'quality'])
  assert.equal(tree.facets.action, undefined, '0.40 起树里不该有 action 分区')
})

check('4) tagTree total = 传入可见行数（4）', () => {
  assert.equal(tree.total, 4)
})

check('4) tagTree 不再出现任何 action 面标签（提交/推送/校验）', () => {
  const names = Object.values(tree.facets).flatMap((groups) => groups.flatMap((group) => group.children.map((item) => item.name)))
  for (const tag of ['提交', '推送', '校验', '验收']) {
    assert.ok(!names.includes(tag), `action 标签「${tag}」不该出现在树里：${JSON.stringify(names)}`)
  }
})

check('4) tagTree 父级一律是面名本身，无旧父组', () => {
  const retiredParents = new Set(['交付', '沉淀', '校验', '维护', '整理', '产出', '其它动作'])
  for (const [facet, groups] of Object.entries(tree.facets)) {
    for (const group of groups) {
      assert.equal(group.parent, facet, `${facet} 面的父级应是面名，实际「${group.parent}」`)
      assert.ok(!retiredParents.has(group.parent), `不该出现旧父组「${group.parent}」`)
    }
  }
})

check('4) direction 面：契约断言 count=1/coverage=0.25/core=false（用户登记词）', () => {
  const child = childOf('direction', '契约断言')
  assert.ok(child !== undefined, `direction 面缺契约断言：${JSON.stringify(tree.facets.direction)}`)
  assert.equal(child.count, 1)
  assert.equal(child.coverage, 0.25)
  assert.equal(child.core, false)
})

check('4) topic 面：问答 count=3/coverage=0.75/core=true', () => {
  const child = childOf('topic', '问答')
  assert.ok(child !== undefined, 'topic 面缺问答')
  assert.equal(child.count, 3)
  assert.equal(child.coverage, 0.75)
  assert.equal(child.core, true)
})

check('4) quality 面：假绿 count=1/coverage=0.25/core=true', () => {
  const child = childOf('quality', '假绿')
  assert.ok(child !== undefined, 'quality 面缺假绿')
  assert.equal(child.count, 1)
  assert.equal(child.coverage, 0.25)
  assert.equal(child.core, true)
})

check('4) 未登记自由词不冒充：tree 里任何面都没有它', () => {
  const names = Object.values(tree.facets).flatMap((groups) => groups.flatMap((group) => group.children.map((item) => item.name)))
  assert.ok(!names.includes('从未登记的自由词'), `未登记词不该进树：${JSON.stringify(names)}`)
})

check('4) 每个子项 coverage = count/total 四舍五入到 4 位，字段齐全', () => {
  for (const groups of Object.values(tree.facets)) {
    for (const group of groups) {
      for (const child of group.children) {
        assert.equal(typeof child.name, 'string')
        assert.equal(typeof child.count, 'number')
        assert.equal(typeof child.coverage, 'number')
        assert.equal(typeof child.core, 'boolean')
        assert.equal(child.coverage, Math.round((child.count / tree.total) * 1e4) / 1e4, `${child.name} 覆盖率口径不对`)
      }
    }
  }
})

check('4) 同一行重复写同一标签只计一次（问答 3 次 × 2 行 → count=2/coverage=1）', () => {
  const dup = tagTree([
    { context: ['问答', '问答', '问答'] },
    { context: ['问答'] },
  ])
  assert.equal(dup.total, 2)
  const child = dup.facets.topic.flatMap((group) => group.children).find((item) => item.name === '问答')
  assert.ok(child !== undefined, '重复标签行应计到问答')
  assert.equal(child.count, 2, '同行重复只算一次')
  assert.equal(child.coverage, 1)
})

check('4) 别名归并：行里写「研学」计到规范词「研学课」', () => {
  const aliasTree = tagTree([{ context: ['研学'] }])
  const child = aliasTree.facets.topic.flatMap((group) => group.children).find((item) => item.name === '研学课')
  assert.ok(child !== undefined, `别名应归并到研学课：${JSON.stringify(aliasTree.facets.topic)}`)
  assert.equal(child.count, 1)
  assert.equal(child.coverage, 1)
  const names = aliasTree.facets.topic.flatMap((group) => group.children.map((item) => item.name))
  assert.ok(!names.includes('研学'), '别名本身不该作为独立子项')
})

check('4) 空数组：仍出三面、total=0、所有子项 coverage=0', () => {
  const empty = tagTree([])
  assert.deepEqual(Object.keys(empty.facets), ['direction', 'topic', 'quality'])
  assert.equal(empty.total, 0)
  for (const groups of Object.values(empty.facets)) {
    for (const child of groups.flatMap((group) => group.children)) assert.equal(child.coverage, 0, `${child.name} 空库覆盖率应为 0`)
  }
})

check('4) 非数组/脏行边界：null 与非对象被过滤，只按对象行数做分母', () => {
  const dirty = tagTree([null, 3, 'x', { context: ['问答'] }])
  assert.equal(dirty.total, 1, '只有 {context:[问答]} 是有效行')
  const child = dirty.facets.topic.flatMap((group) => group.children).find((item) => item.name === '问答')
  assert.equal(child.count, 1)
  assert.equal(child.coverage, 1)
  const notArray = tagTree(null)
  assert.deepEqual(Object.keys(notArray.facets), ['direction', 'topic', 'quality'])
  assert.equal(notArray.total, 0)
})

// —————————————————————————————————————————————————————————————
// 5) engram_type label：facet 只剩三面，action 明确拒 + 迁移提示
// —————————————————————————————————————————————————————————————
function toolboxFor(dir) {
  const tools = buildTools((definition) => definition, { dataDir: dir })
  return (name, args) => tools.find((tool) => tool.name === name).execute(args)
}

function seedRow(dir) {
  ensureDefaultTypes(dir)
  const store = readStore(dir)
  upsertExperience(store, {
    intent: '给插件补回归测试并写断言',
    action: 'npm test 断言覆盖',
    outcome: 'success',
    family: '跑测试',
    type: '开发',
  }, { mergeThreshold: 1.1, replaceThreshold: 1.1 })
  writeStore(dir, store)
  return readStore(dir).experiences[0].id
}

const labelDir = makeTemp('exp-040-w1-label-')
const labelId = seedRow(labelDir)
const labelCall = toolboxFor(labelDir)
const labelTools = buildTools((definition) => definition, { dataDir: labelDir })
const typeToolDef = labelTools.find((tool) => tool.name === 'engram_type')

check('5) engram_type 的 facet 参数 enum 只剩三面（action 不在可选值里）', () => {
  assert.deepEqual(typeToolDef.parameters.facet.enum, TAG_VISIBLE_FACETS)
  assert.ok(!typeToolDef.parameters.facet.enum.includes('action'))
  assert.match(typeToolDef.parameters.facet.description, /action 面已收敛/u, '工具描述应说明 action 面已收敛')
})

let labelActionError = null
try {
  labelCall('engram_type', { action: 'label', id: labelId, labels: ['登记动作新词'], facet: 'action' })
} catch (error) {
  labelActionError = error
}

check('5) engram_type label 新标签 + facet=action 被拒（error.code=invalid）', () => {
  assert.ok(labelActionError !== null, 'facet=action 应抛错')
  assert.equal(labelActionError.code, 'invalid')
})

check('5) engram_type label 拒 action 的文案给迁移提示（族即动作 / action 面不再登记新词 / 用 direction）', () => {
  assert.ok(labelActionError !== null, '前提：上一项已捕获报错')
  assert.match(
    labelActionError.message,
    /族即动作|action 面不再登记新词|action 面已收敛|族内场景用 direction/u,
    `报错缺迁移提示：${labelActionError.message}`,
  )
})

check('5) engram_type label 拒 action 的文案不能把 action 列为可选面', () => {
  assert.ok(labelActionError !== null, '前提：上一项已捕获报错')
  assert.ok(
    !labelActionError.message.includes('action(动作/任务)'),
    `报错把 action 列成可选面，自相矛盾：${labelActionError.message}`,
  )
})

check('5) 拒收不留半写：词表没有 action 条目，经验行标签没变', () => {
  assert.deepEqual(readTagOverrides(labelDir), [], '被拒的 action 新词不该写进词表')
  assert.deepEqual(readStore(labelDir).experiences[0].context, [], '被拒的标签不该落到经验行')
})

check('5) engram_type label 合法三面照常：facet=topic 登记「新主题词」并落到行', () => {
  const out = labelCall('engram_type', { action: 'label', id: labelId, labels: ['新主题词'], facet: 'topic' })
  assert.deepEqual(out.tags, ['新主题词'])
  assert.equal(facetOf('新主题词'), 'topic')
  assert.deepEqual(readTagOverrides(labelDir).map((item) => [item.name, item.facet]), [['新主题词', 'topic']])
})

// —————————————————————————————————————————————————————————————
// 6) engram_record：action 标签仍被剥（0.38 防线不破）
// —————————————————————————————————————————————————————————————
const recordDir = makeTemp('exp-040-w1-record-')
ensureDefaultTypes(recordDir)
const recordCall = toolboxFor(recordDir)

check('6) 前置：提交/推送/校验/技能沉淀 在词表里仍认 action（否则剥离断言不成立）', () => {
  for (const tag of ['提交', '推送', '校验', '技能沉淀']) {
    assert.equal(facetOf(tag), 'action', `${tag} 应仍是 action 面`)
  }
})

const recordOut = recordCall('engram_record', {
  intent: '给插件补回归测试并写断言',
  action: 'npm test 全量回归 → 写断言覆盖',
  outcome: 'success',
  typeName: '开发',
  family: '跑测试',
  context: ['提交', '推送', '校验', '问答'],
  labels: ['技能沉淀', '假绿'],
  force: true,
})

check('6) engram_record 回执 tags 不含任何 action 面词（泛词与非泛词都剥）', () => {
  assert.deepEqual(recordOut.tags, ['问答', '假绿'], `实际回执 tags=${JSON.stringify(recordOut.tags)}`)
  for (const tag of recordOut.tags) assert.notEqual(facetOf(tag), 'action', `回执仍含 action 词「${tag}」`)
})

check('6) engram_record 落库 context 不含 action 面词，只留方向/主题/质量', () => {
  const row = readStore(recordDir).experiences.find((item) => item.id === recordOut.id)
  assert.ok(row !== undefined, '记录应落库')
  assert.deepEqual(row.context, ['问答', '假绿'], `实际落库 context=${JSON.stringify(row.context)}`)
  for (const tag of row.context) assert.notEqual(facetOf(tag), 'action', `落库仍含 action 词「${tag}」`)
})

check('6) 剥离不误伤显式族：行族仍为「跑测试」', () => {
  const row = readStore(recordDir).experiences.find((item) => item.id === recordOut.id)
  assert.equal(row.family, '跑测试')
})

check('6) 全库复核：所有行的 context 都没有 action 面词', () => {
  const rows = readStore(recordDir).experiences
  assert.ok(rows.length > 0, '应有落库行')
  for (const row of rows) {
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      assert.notEqual(facetOf(tag), 'action', `行 ${row.id} 仍含 action 词「${tag}」`)
    }
  }
})

// —————————————————————————————————————————————————————————————
cleanup()
resetTagOverridesForTests()
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
