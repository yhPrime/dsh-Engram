/**
 * 0.40 · W2 白盒测试（第二轮）：标签分级收敛的复验 + 新洞
 *
 * 复验（计划书-0.40 §2–§5，lead 指定 1–5）：
 *  1) 两套面常量：TAG_FACETS 仍含 action（供 facetOf 识别），TAG_VISIBLE_FACETS 只
 *     direction/topic/quality；两者是不同数组、差集恰好 ['action']；facetOf 对已登记词
 *     返回的面恒在 TAG_FACETS 内，对 action 别名（commit/push）仍归 action。
 *  2) tagTree 只出三面；覆盖率=count/传入行数；core 用词表真值核对；未登记词/action 词
 *     一个都不出现在树里（重点：把词表里**所有** action 词 + 别名 + 遗留 action 覆盖都塞进
 *     行里，树里仍不能出现）。
 *  3) parentOfTag 只按面名（action 词 → 'action'），旧父组（交付/沉淀/校验/其它动作…）
 *     一个都不返回；TAG_PARENT_MAP 已删除——命名 import 会 SyntaxError（子进程实测）。
 *  4) engram_type label：facet:'action' 一律拒（新词、已登记 topic 词、已登记 action 词、已登记
 *     direction 词都试）；facet 非字符串（数组/对象/数字/布尔/String 对象）一律拒且**不写盘**；
 *     合法三面（direction 带队归属 / topic / quality）正常登记、落行、写词表。
 *  5) facetOf('提交')==='action'；engram_record 仍剥 action 标签（含别名、含磁盘遗留 action 覆盖），
 *     落库 context 不含 action 面词，显式族不被误伤。
 *
 * 新洞（本轮实测发现，见文件末尾）：
 *  - engram_type label 只要不是显式 facet:'action'，已登记 action 词仍会被写回 context
 *    （不带 facet、带 topic/quality 都放行），与「facet:'action' 被拒」「engram_record 剥 action」
 *    两条口径不一致。见 §6。
 *
 * 只读代码 + 只写临时目录（fs.mkdtempSync），不触碰真实经验库。
 * Run: node kernel/tests/iter-040-w2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import * as familyTools from '../family-tools.js'
import { TAG_PARENT_OTHER, parentOfTag, tagTree } from '../family-tools.js'
import { buildTools } from '../tools.js'
import { clearStoreReadCache, ensureDefaultTypes, readStore, upsertExperience, writeStore } from '../store.js'
import {
  TAG_FACETS,
  TAG_VISIBLE_FACETS,
  canonicalRegisteredName,
  directionFamilyOf,
  ensureTagOverrides,
  facetOf,
  isCoreTag,
  readTagOverrides,
  registrySnapshot,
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

function errorOf(fn) {
  try { fn() } catch (error) { return error }
  return null
}

function overrideFile(dir) {
  return path.join(dir, 'tag-registry.json')
}
function writeRegistryRaw(dir, tags) {
  fs.writeFileSync(overrideFile(dir), `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), tags }, null, 2)}\n`, 'utf8')
}
function rawOverride(dir) {
  try { return fs.readFileSync(overrideFile(dir), 'utf8') } catch { return '' }
}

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
  clearStoreReadCache(dir)
  return readStore(dir).experiences[0].id
}

function contextOf(dir, id) {
  clearStoreReadCache(dir)
  const row = readStore(dir).experiences.find((item) => item.id === id)
  if (row === undefined) return null
  return Array.isArray(row.context) ? row.context.slice() : []
}

function treeChildren(tree) {
  return Object.values(tree.facets).flatMap((groups) => groups.flatMap((group) => group.children))
}
function treeNames(tree) {
  return treeChildren(tree).map((child) => child.name)
}
function childMap(tree) {
  const out = new Map()
  for (const [facet, groups] of Object.entries(tree.facets)) {
    for (const group of groups) {
      for (const child of group.children) out.set(child.name, { facet, parent: group.parent, child })
    }
  }
  return out
}

resetTagOverridesForTests()

// —————————————————————————————————————————————————————————————
// 1) 两套面常量 + facetOf 仍认 action
// —————————————————————————————————————————————————————————————
check('1) TAG_FACETS 仍是四面（action 留作内部识别），顺序 action/direction/topic/quality', () => {
  assert.deepEqual(TAG_FACETS, ['action', 'direction', 'topic', 'quality'])
})

check('1) TAG_VISIBLE_FACETS 只三面、顺序 direction/topic/quality；与 TAG_FACETS 差集恰为 action、且不是同一数组', () => {
  assert.deepEqual(TAG_VISIBLE_FACETS, ['direction', 'topic', 'quality'])
  assert.ok(!TAG_VISIBLE_FACETS.includes('action'), '对外三面不能含 action')
  assert.notEqual(TAG_FACETS, TAG_VISIBLE_FACETS, '两套面不能是同一个数组引用（改一处不能串味）')
  const diff = TAG_FACETS.filter((facet) => !TAG_VISIBLE_FACETS.includes(facet))
  assert.deepEqual(diff, ['action'], `两套面只该差 action，实际差 ${JSON.stringify(diff)}`)
  for (const facet of TAG_VISIBLE_FACETS) assert.ok(TAG_FACETS.includes(facet), `${facet} 应在词表四面内`)
})

check('1) facetOf 对 action 词仍返回 action（提交/推送/校验/技能沉淀）', () => {
  for (const tag of ['提交', '推送', '校验', '技能沉淀']) {
    assert.equal(facetOf(tag), 'action', `${tag} 的 facetOf 应为 action`)
  }
})

check('1) facetOf 对 action 别名仍归一成 action（commit/push）', () => {
  assert.equal(facetOf('commit'), 'action')
  assert.equal(facetOf('push'), 'action')
})

check('1) facetOf 三面样本与未登记/空值：问答=topic、假绿=quality、研学=topic、自由词/空/null=null', () => {
  assert.equal(facetOf('问答'), 'topic')
  assert.equal(facetOf('假绿'), 'quality')
  assert.equal(facetOf('研学'), 'topic')
  assert.equal(facetOf('从未登记的W2自由词'), null)
  assert.equal(facetOf(''), null)
  assert.equal(facetOf(null), null)
})

// —————————————————————————————————————————————————————————————
// 2) 可登记面：saveTagOverride / updateTagFacet
// —————————————————————————————————————————————————————————————
const tagDir = makeTemp('exp-040-w2-tags-')

check('2) saveTagOverride facet 非字符串（数组/数字/对象/布尔/String 对象）一律拒，报「必须是字符串」，且不落盘', () => {
  const badFacets = [
    ['direction'],
    { name: 'direction' },
    { facet: 'direction' },
    3,
    0,
    true,
    new String('topic'),
  ]
  for (const [index, facet] of badFacets.entries()) {
    const name = `W2面_${index}`
    const error = errorOf(() => saveTagOverride(tagDir, { name, facet }))
    assert.ok(error !== null, `facet=${String(facet)} 应抛错`)
    assert.match(error.message, /必须是字符串/u, `facet=${String(facet)} 应报「必须是字符串」：${error.message}`)
    assert.equal(facetOf(name), null, `facet=${String(facet)} 被拒后「${name}」不该进内存词表`)
  }
  assert.deepEqual(readTagOverrides(tagDir), [], '非字符串 facet 被拒后词表应仍为空')
  assert.equal(fs.existsSync(overrideFile(tagDir)), false, '非字符串 facet 被拒后不该生成 tag-registry.json')
})

check('2) saveTagOverride facet=action 明确拒：报三面 + action 面已收敛，不生成词表文件', () => {
  const error = errorOf(() => saveTagOverride(tagDir, { name: 'W2动作新词', facet: 'action' }))
  assert.ok(error !== null, 'facet=action 应抛错')
  assert.match(error.message, /direction.*topic.*quality/u, `报错应只列三面：${error.message}`)
  assert.match(error.message, /action 面已收敛/u, `报错应说明 action 面已收敛：${error.message}`)
  assert.equal(fs.existsSync(overrideFile(tagDir)), false, '被拒的 action 新词不该写盘')
})

check('2) 合法三面照常登记：direction 带族归属 / topic / quality 都写进词表且可读', () => {
  assert.deepEqual(saveTagOverride(tagDir, { name: 'W2方向词', facet: 'direction', family: '跑测试' }), { name: 'W2方向词', facet: 'direction' })
  assert.deepEqual(saveTagOverride(tagDir, { name: 'W2主题词', facet: 'topic' }), { name: 'W2主题词', facet: 'topic' })
  assert.deepEqual(saveTagOverride(tagDir, { name: 'W2质量词', facet: 'quality' }), { name: 'W2质量词', facet: 'quality' })
  assert.equal(facetOf('W2方向词'), 'direction')
  assert.equal(directionFamilyOf('W2方向词'), '跑测试')
  assert.equal(facetOf('W2主题词'), 'topic')
  assert.equal(facetOf('W2质量词'), 'quality')
  const saved = readTagOverrides(tagDir).map((item) => [item.name, item.facet, item.family || ''])
  assert.deepEqual(saved, [['W2方向词', 'direction', '跑测试'], ['W2主题词', 'topic', ''], ['W2质量词', 'quality', '']])
})

check('2) saveTagOverride 对已登记词传 facet=action 也拒（面校验先于重复登记），文件不被改写', () => {
  const before = rawOverride(tagDir)
  const error = errorOf(() => saveTagOverride(tagDir, { name: 'W2主题词', facet: 'action' }))
  assert.ok(error !== null, '已登记词传 action 也应抛面错误')
  assert.match(error.message, /action 面已收敛/u, `应报 action 面收敛：${error.message}`)
  assert.equal(rawOverride(tagDir), before, '被拒后词表文件内容不该变化')
  assert.equal(facetOf('W2主题词'), 'topic', '被拒后原面应保持 topic')
})

check('2) updateTagFacet facet 非字符串一律拒，已登记词的面与词表文件都不变', () => {
  const before = rawOverride(tagDir)
  for (const facet of [['quality'], { name: 'quality' }, 3, true, new String('quality')]) {
    const error = errorOf(() => updateTagFacet(tagDir, { name: 'W2主题词', facet }))
    assert.ok(error !== null, `facet=${String(facet)} 应抛错`)
    assert.match(error.message, /必须是字符串/u, `facet=${String(facet)} 应报「必须是字符串」：${error.message}`)
  }
  assert.equal(rawOverride(tagDir), before, '非字符串 facet 被拒后词表文件不该变')
  assert.equal(facetOf('W2主题词'), 'topic', '被拒后原面应保持 topic')
})

check('2) updateTagFacet facet=action 对已登记词明确拒，原面不变', () => {
  const error = errorOf(() => updateTagFacet(tagDir, { name: 'W2方向词', facet: 'action' }))
  assert.ok(error !== null, 'facet=action 应抛错')
  assert.match(error.message, /action 面已收敛/u, `应报 action 面收敛：${error.message}`)
  assert.equal(facetOf('W2方向词'), 'direction', '被拒后方向词应保持 direction')
  assert.equal(directionFamilyOf('W2方向词'), '跑测试', '被拒后族归属应保持')
})

check('2) updateTagFacet 合法改面照常：topic → quality，落盘后仍可读', () => {
  assert.deepEqual(updateTagFacet(tagDir, { name: 'W2主题词', facet: 'quality' }), { name: 'W2主题词', facet: 'quality' })
  assert.equal(facetOf('W2主题词'), 'quality')
  assert.ok(readTagOverrides(tagDir).some((item) => item.name === 'W2主题词' && item.facet === 'quality'))
})

// —————————————————————————————————————————————————————————————
// 3) parentOfTag 只按面名；TAG_PARENT_MAP 已删
// —————————————————————————————————————————————————————————————
const treeDir = makeTemp('exp-040-w2-tree-')
writeRegistryRaw(treeDir, [
  { name: '契约断言W2', facet: 'direction', family: '跑测试', description: 'W2 夹具方向词' },
  { name: '自定主题W2', facet: 'topic', description: 'W2 夹具主题词' },
  { name: '自定质量W2', facet: 'quality', description: 'W2 夹具质量词' },
  { name: '遗留动作W2', facet: 'action', description: '0.40 前遗留的 action 覆盖', aliases: ['legacyw2'] },
])
ensureTagOverrides(treeDir)

check('3) 词表自洽：groups 键 = TAG_FACETS，每个已登记词 facetOf 恰等于它所在分组，且返回值必在 TAG_FACETS 内', () => {
  const snapshot = registrySnapshot()
  assert.deepEqual(Object.keys(snapshot.groups).sort(), [...TAG_FACETS].sort())
  let total = 0
  for (const [facet, entries] of Object.entries(snapshot.groups)) {
    for (const entry of entries) {
      total += 1
      const actual = facetOf(entry.name)
      assert.equal(actual, facet, `「${entry.name}」在 ${facet} 分组，facetOf 却是 ${actual}`)
      assert.ok(TAG_FACETS.includes(actual), `facetOf 返回了 TAG_FACETS 之外的面：${actual}`)
    }
  }
  assert.ok(total > 0, '词表快照不应为空')
})

check('3) parentOfTag 对全部已登记词只按面名分（含遗留 action 词 → action）', () => {
  const snapshot = registrySnapshot()
  for (const [facet, entries] of Object.entries(snapshot.groups)) {
    for (const entry of entries) {
      assert.equal(parentOfTag(entry.name), facet, `「${entry.name}」的父级应为面名 ${facet}`)
      assert.equal(parentOfTag(entry.name), facetOf(entry.name), '父级必须等于 facetOf')
    }
  }
})

check('3) 旧父组（交付/沉淀/校验/维护/整理/产出/其它动作）一个都不再返回', () => {
  const retired = new Set(['交付', '沉淀', '校验', '维护', '整理', '产出', '其它动作'])
  for (const tag of ['提交', '推送', '校验', '验收', '恢复', '分类', '编写', '沉淀', '技能沉淀', '注册', '遗留动作W2']) {
    const parent = parentOfTag(tag)
    assert.equal(parent, 'action', `${tag} 的父级应直接是面名 action，实际「${parent}」`)
    assert.ok(!retired.has(parent), `${tag} 不该映射回旧父组「${parent}」`)
  }
})

check('3) 未登记/空/null/undefined 归「其它」；别名先归一再取面（研学=topic、commit=action）', () => {
  assert.equal(TAG_PARENT_OTHER, '其它')
  assert.equal(parentOfTag('从未登记的W2自由词'), '其它')
  assert.equal(parentOfTag(''), '其它')
  assert.equal(parentOfTag(null), '其它')
  assert.equal(parentOfTag(undefined), '其它')
  assert.equal(parentOfTag('研学'), 'topic')
  assert.equal(parentOfTag('commit'), 'action')
})

check('3) TAG_PARENT_MAP 已删除：命名空间没有、命名 import 实测会 SyntaxError（负控：真导出可 import）', () => {
  assert.equal('TAG_PARENT_MAP' in familyTools, false, 'family-tools 不该再导出 TAG_PARENT_MAP')
  const familyUrl = new URL('../family-tools.js', import.meta.url).href
  const bad = spawnSync(process.execPath, ['--input-type=module', '-e', `import { TAG_PARENT_MAP } from ${JSON.stringify(familyUrl)}`], { encoding: 'utf8' })
  assert.notEqual(bad.status, 0, `import TAG_PARENT_MAP 应该炸，实际 exit=${bad.status}`)
  assert.match(String(bad.stderr || ''), /TAG_PARENT_MAP/u, `报错应点名 TAG_PARENT_MAP：${bad.stderr}`)
  const good = spawnSync(process.execPath, ['--input-type=module', '-e', `import { parentOfTag } from ${JSON.stringify(familyUrl)}; if (typeof parentOfTag !== 'function') process.exit(2)`], { encoding: 'utf8' })
  assert.equal(good.status, 0, `负控失败：真导出 parentOfTag 应能 import。stderr=${good.stderr}`)
})

// —————————————————————————————————————————————————————————————
// 4) tagTree 只出三面 + 覆盖率/core/未登记词
// —————————————————————————————————————————————————————————————
const treeRows = [
  { id: 'r1', context: ['契约断言W2', '问答', '提交'] },
  { id: 'r2', context: ['自定主题W2', '研学', '推送'] },
  { id: 'r3', context: ['自定质量W2', '假绿', '遗留动作W2'] },
  { id: 'r4', context: ['commit', 'legacyw2', '从未登记的W2自由词'] },
]
const tree = tagTree(treeRows)

check('4) tagTree 只出三面：键恰好等于 TAG_VISIBLE_FACETS，没有 action 分区', () => {
  assert.deepEqual(Object.keys(tree.facets), TAG_VISIBLE_FACETS)
  assert.equal(tree.facets.action, undefined, '0.40 起树里不该有 action 分区')
  assert.equal(tree.total, treeRows.length)
})

check('4) 【重点】词表里所有 action 词 + 别名 + 遗留 action 覆盖塞进行里，树里一个都不出现', () => {
  const snapshot = registrySnapshot()
  const actionNames = new Set()
  for (const entry of snapshot.groups.action) {
    actionNames.add(entry.name)
    for (const alias of entry.aliases) actionNames.add(alias)
  }
  for (const tag of ['提交', '推送', '技能沉淀', 'commit', 'push', '遗留动作W2', 'legacyw2']) actionNames.add(tag)
  const present = new Set(treeNames(tree))
  const leaked = [...actionNames].filter((name) => present.has(name))
  assert.deepEqual(leaked, [], `tagTree 里出现了 action 面词：${JSON.stringify(leaked)}`)
  assert.equal(tree.facets.action, undefined, '不该回退成 action 分区')
})

check('4) 树里每个子项都是该面的已登记词（未登记词不冒充），父级一律是面名、且没有「其它」父组', () => {
  const names = treeNames(tree)
  assert.equal(new Set(names).size, names.length, `树里子项不该重名：${JSON.stringify(names)}`)
  for (const [facet, groups] of Object.entries(tree.facets)) {
    assert.ok(TAG_VISIBLE_FACETS.includes(facet), `树里出现了非可见面 ${facet}`)
    for (const group of groups) {
      assert.equal(group.parent, facet, `${facet} 面的父级应为面名，实际「${group.parent}」`)
      assert.notEqual(group.parent, '其它', '未登记词不该被塞进「其它」父组冒充已登记')
      for (const child of group.children) {
        assert.equal(facetOf(child.name), facet, `子项「${child.name}」的 facetOf 应为 ${facet}（未登记词不能冒充）`)
        assert.notEqual(facetOf(child.name), 'action', `子项「${child.name}」是 action 面词`)
      }
    }
  }
})

check('4) core 标记与词表真值一致（问答 core=true；用户登记词 core=false）', () => {
  for (const child of treeChildren(tree)) {
    assert.equal(child.core, isCoreTag(child.name), `「${child.name}」core 标记与 isCoreTag 不一致`)
  }
  const byName = childMap(tree)
  assert.equal(byName.get('问答').child.core, true)
  assert.equal(byName.get('契约断言W2').child.core, false)
  assert.equal(byName.get('自定主题W2').child.core, false)
})

check('4) count/coverage 按传入行数重算：count=命中行数、coverage=count/4（4 位），且可见命中词一个不漏', () => {
  const expected = new Map()
  for (const row of treeRows) {
    const seen = new Set()
    for (const tag of row.context) {
      const name = canonicalRegisteredName(tag)
      if (name === null || seen.has(name)) continue
      seen.add(name)
      if (!TAG_VISIBLE_FACETS.includes(facetOf(name))) continue
      expected.set(name, (expected.get(name) || 0) + 1)
    }
  }
  const byName = childMap(tree)
  for (const [name, count] of expected) {
    assert.ok(byName.has(name), `行里的可见标签「${name}」没进树`)
    assert.equal(byName.get(name).child.count, count, `「${name}」命中行数应为 ${count}`)
  }
  for (const child of treeChildren(tree)) {
    const count = expected.get(child.name) || 0
    assert.equal(child.count, count, `「${child.name}」count 应为 ${count}`)
    assert.equal(child.coverage, Math.round((count / tree.total) * 1e4) / 1e4, `「${child.name}」覆盖率口径不对`)
  }
})

check('4) 别名归并 + 同行去重：研学/研学课写在同一行只算一次，词名用规范名', () => {
  const merged = tagTree([{ context: ['研学', '研学课', '研学'] }])
  assert.equal(merged.total, 1)
  const byName = childMap(merged)
  const child = byName.get('研学课')
  assert.ok(child !== undefined, `别名应归并到研学课：${JSON.stringify(treeNames(merged))}`)
  assert.equal(child.child.count, 1, '同一行重复/别名只算一次')
  assert.equal(child.child.coverage, 1)
  assert.ok(!byName.has('研学'), '别名本身不该作为独立子项')
})

check('4) 只有 action 词的行：仍计入分母，但不产出 action 子项、核心词 count=0', () => {
  const actionOnly = tagTree([{ context: ['提交'] }, { context: ['推送', '技能沉淀'] }])
  assert.equal(actionOnly.total, 2, 'action 行仍是分母的一部分')
  assert.deepEqual(Object.keys(actionOnly.facets), TAG_VISIBLE_FACETS)
  const names = treeNames(actionOnly)
  for (const tag of ['提交', '推送', '技能沉淀']) assert.ok(!names.includes(tag), `action 词「${tag}」不该进树`)
  const question = childMap(actionOnly).get('问答')
  assert.ok(question !== undefined, 'core 词应仍在树里')
  assert.equal(question.child.count, 0)
  assert.equal(question.child.coverage, 0)
})

check('4) 空/脏行边界：空树仍出三面 total=0 coverage=0；非对象行被过滤、对象行算分母', () => {
  const empty = tagTree([])
  assert.deepEqual(Object.keys(empty.facets), TAG_VISIBLE_FACETS)
  assert.equal(empty.total, 0)
  for (const child of treeChildren(empty)) assert.equal(child.coverage, 0, `${child.name} 空库覆盖率应为 0`)

  const dirty = tagTree([null, 7, 'x', { context: '提交' }, { context: ['问答', '问答'] }])
  assert.equal(dirty.total, 2, '对象行都算分母（null/数字/字符串不算）')
  const question = childMap(dirty).get('问答')
  assert.ok(question !== undefined)
  assert.equal(question.child.count, 1)
  assert.equal(question.child.coverage, 0.5, '问答命中 1 行 / 分母 2 行')
})

// —————————————————————————————————————————————————————————————
// 5) engram_type label：facet 校验（action 一律拒 / 非字符串不写盘 / 合法三面正常）
// —————————————————————————————————————————————————————————————
const labelDir = makeTemp('exp-040-w2-label-')
const labelId = seedRow(labelDir)
const labelCall = toolboxFor(labelDir)
const typeDef = buildTools((definition) => definition, { dataDir: labelDir }).find((tool) => tool.name === 'engram_type')

check('5) engram_type 的 facet 参数 enum 只剩三面（action 不在可选值里），描述说明 action 面已收敛', () => {
  assert.deepEqual(typeDef.parameters.facet.enum, TAG_VISIBLE_FACETS)
  assert.ok(!typeDef.parameters.facet.enum.includes('action'))
  assert.match(typeDef.parameters.facet.description, /action 面已收敛/u)
})

let actionNewError = null
try {
  labelCall('engram_type', { action: 'label', id: labelId, labels: ['W2动作新词'], facet: 'action' })
} catch (error) { actionNewError = error }

check('5) facet=action + 新词：error.code=invalid，报三面+迁移提示，不把 action 列成可选面', () => {
  assert.ok(actionNewError !== null, 'facet=action 应抛错')
  assert.equal(actionNewError.code, 'invalid')
  assert.match(actionNewError.message, /direction.*topic.*quality/u, `报错应只列三面：${actionNewError.message}`)
  assert.match(actionNewError.message, /action 面已收敛/u, `报错应给迁移提示：${actionNewError.message}`)
  assert.ok(!actionNewError.message.includes('action(动作/任务)'), `报错不能把 action 列成可选面：${actionNewError.message}`)
})

check('5) facet=action 拒收不写盘：词表文件不存在、经验行 context 未变、新词未进内存词表', () => {
  assert.equal(fs.existsSync(overrideFile(labelDir)), false, '被拒的 action 新词不该写词表')
  assert.deepEqual(contextOf(labelDir, labelId), [], '被拒后行 context 应仍为空')
  assert.equal(facetOf('W2动作新词'), null, '被拒的 action 新词不该进内存词表')
})

check('5) facet=action + 已登记 topic 词「问答」：仍明确拒（含已登记情况），行 context 不变', () => {
  const error = errorOf(() => labelCall('engram_type', { action: 'label', id: labelId, labels: ['问答'], facet: 'action' }))
  assert.ok(error !== null, '已登记词传 action 也要拒')
  assert.equal(error.code, 'invalid')
  assert.match(error.message, /action 面已收敛/u)
  assert.deepEqual(contextOf(labelDir, labelId), [], '被拒后不该把问答写进行')
})

check('5) facet=action + 已登记 action 词「提交」：仍明确拒，绝不写回 context', () => {
  const error = errorOf(() => labelCall('engram_type', { action: 'label', id: labelId, labels: ['提交'], facet: 'action' }))
  assert.ok(error !== null, '已登记 action 词传 action 也要拒')
  assert.equal(error.code, 'invalid')
  assert.match(error.message, /action 面已收敛/u)
  assert.deepEqual(contextOf(labelDir, labelId), [], '被拒后不该把 action 词写进行')
  assert.equal(fs.existsSync(overrideFile(labelDir)), false, '被拒后不该生成词表文件')
})

check('5) 【重点】facet 非字符串（数组/对象/数字/布尔/String 对象）一律拒且不写盘：不生成词表、新词未登记、行未改', () => {
  const badFacets = [
    ['topic'],
    ['direction'],
    { name: 'topic' },
    { facet: 'topic' },
    3,
    0,
    true,
    new String('topic'),
  ]
  for (const [index, facet] of badFacets.entries()) {
    const name = `W2面拒_${index}`
    const error = errorOf(() => labelCall('engram_type', { action: 'label', id: labelId, labels: [name], facet }))
    assert.ok(error !== null, `facet=${String(facet)} 应抛错`)
    assert.equal(error.code, 'invalid', `facet=${String(facet)} 应报 invalid`)
    assert.match(error.message, /必须是字符串/u, `facet=${String(facet)} 应报「facet 必须是字符串」：${error.message}`)
    assert.equal(facetOf(name), null, `facet=${String(facet)} 被拒后「${name}」不该被 String 强转登记`)
    assert.equal(fs.existsSync(overrideFile(labelDir)), false, '被拒时不该写 tag-registry.json')
    assert.deepEqual(contextOf(labelDir, labelId), [], '被拒时行 context 不该变化')
  }
})

check('5) facet 非字符串 + 已登记词混批：整批拒收（已登记词也不写行、新词不登记）', () => {
  const error = errorOf(() => labelCall('engram_type', { action: 'label', id: labelId, labels: ['问答', 'W2混批新词'], facet: ['topic'] }))
  assert.ok(error !== null, '非字符串 facet 应抛错')
  assert.equal(error.code, 'invalid')
  assert.equal(facetOf('W2混批新词'), null, '混批新词不该被登记')
  assert.deepEqual(contextOf(labelDir, labelId), [], '混批不该写入已登记词')
  assert.equal(fs.existsSync(overrideFile(labelDir)), false, '被拒后不该生成词表文件')
})

check('5) facet 非字符串 + labels 为空：仍是显式传错，明确拒（不因没标签而静默放过）', () => {
  const error = errorOf(() => labelCall('engram_type', { action: 'label', id: labelId, labels: [], facet: ['topic'] }))
  assert.ok(error !== null, 'labels 为空时非字符串 facet 也要拒')
  assert.equal(error.code, 'invalid')
  assert.match(error.message, /必须是字符串/u)
  assert.equal(fs.existsSync(overrideFile(labelDir)), false, '被拒后不该生成词表文件')
})

check('5) facet 非字符串 + 已登记词「问答」：仍然拒，不把问答写进行', () => {
  const error = errorOf(() => labelCall('engram_type', { action: 'label', id: labelId, labels: ['问答'], facet: ['topic'] }))
  assert.ok(error !== null, '已登记词 + 非字符串 facet 也要拒')
  assert.equal(error.code, 'invalid')
  assert.deepEqual(contextOf(labelDir, labelId), [], '被拒后不该写行')
})

check('5) facet=null 视为「未提供」：新词仍要求指定面（报必须指定面、不写盘）', () => {
  const error = errorOf(() => labelCall('engram_type', { action: 'label', id: labelId, labels: ['W2空面新词'], facet: null }))
  assert.ok(error !== null, '新词无面应抛错')
  assert.equal(error.code, 'invalid')
  assert.match(error.message, /必须指定面/u, `应报「必须指定面」：${error.message}`)
  assert.equal(facetOf('W2空面新词'), null)
  assert.equal(fs.existsSync(overrideFile(labelDir)), false, '被拒后不该生成词表文件')
})

check('5) 合法三面正常：direction（带族归属）/ topic / quality 都登记、写词表、落到行', () => {
  const directionOut = labelCall('engram_type', { action: 'label', id: labelId, labels: ['W2新方向词'], facet: 'direction', family: '跑测试' })
  assert.deepEqual(directionOut.tags, ['W2新方向词'])
  const topicOut = labelCall('engram_type', { action: 'label', id: labelId, labels: ['W2新主题词'], facet: 'topic' })
  assert.deepEqual(topicOut.tags, ['W2新方向词', 'W2新主题词'])
  const qualityOut = labelCall('engram_type', { action: 'label', id: labelId, labels: ['W2新质量词'], facet: 'quality' })
  assert.deepEqual(qualityOut.tags, ['W2新方向词', 'W2新主题词', 'W2新质量词'])

  assert.equal(facetOf('W2新方向词'), 'direction')
  assert.equal(directionFamilyOf('W2新方向词'), '跑测试')
  assert.equal(facetOf('W2新主题词'), 'topic')
  assert.equal(facetOf('W2新质量词'), 'quality')
  assert.deepEqual(contextOf(labelDir, labelId), ['W2新方向词', 'W2新主题词', 'W2新质量词'])
})

check('5) 合法登记后的词表文件只含三条合法词（前面所有被拒的名称都没混进去）', () => {
  const saved = readTagOverrides(labelDir).map((item) => [item.name, item.facet, item.family || ''])
  assert.deepEqual(saved, [
    ['W2新方向词', 'direction', '跑测试'],
    ['W2新主题词', 'topic', ''],
    ['W2新质量词', 'quality', ''],
  ])
})

// 已登记 direction 词上的 action 拒收（用例需要在另一个目录里先合法登记方向词）
const dirFacetDir = makeTemp('exp-040-w2-dirfacet-')
const dirFacetId = seedRow(dirFacetDir)
const dirFacetCall = toolboxFor(dirFacetDir)
dirFacetCall('engram_type', { action: 'label', id: dirFacetId, labels: ['W2已登记方向词'], facet: 'direction', family: '跑测试' })

check('5) facet=action + 已登记 direction 词：仍明确拒，词表与行都不变', () => {
  const before = rawOverride(dirFacetDir)
  const contextBefore = contextOf(dirFacetDir, dirFacetId)
  const error = errorOf(() => dirFacetCall('engram_type', { action: 'label', id: dirFacetId, labels: ['W2已登记方向词'], facet: 'action' }))
  assert.ok(error !== null, '已登记 direction 词传 action 也要拒')
  assert.equal(error.code, 'invalid')
  assert.match(error.message, /action 面已收敛/u)
  assert.equal(rawOverride(dirFacetDir), before, '被拒后词表文件不该变化')
  assert.deepEqual(contextOf(dirFacetDir, dirFacetId), contextBefore, '被拒后行 context 不该变化')
  assert.equal(facetOf('W2已登记方向词'), 'direction', '被拒后方向面应保持')
  assert.equal(directionFamilyOf('W2已登记方向词'), '跑测试', '被拒后族归属应保持')
})

// —————————————————————————————————————————————————————————————
// 6) engram_record：仍剥 action 标签（0.38 防线）
// —————————————————————————————————————————————————————————————
const recordDir = makeTemp('exp-040-w2-record-')
ensureDefaultTypes(recordDir)
const recordCall = toolboxFor(recordDir)
const recordOut = recordCall('engram_record', {
  intent: '给经验库补白盒回归并写断言',
  action: 'npm test 全量回归 → 写断言覆盖',
  outcome: 'success',
  typeName: '开发',
  family: '跑测试',
  context: ['提交', '推送', '校验', '技能沉淀', '问答', '假绿'],
  labels: ['技能沉淀', '假绿'],
  force: true,
})

check('6) engram_record 回执 tags 不含任何 action 面词（context 与 labels 里的都剥）', () => {
  assert.deepEqual(recordOut.tags, ['问答', '假绿'], `实际回执 tags=${JSON.stringify(recordOut.tags)}`)
  for (const tag of recordOut.tags) assert.notEqual(facetOf(tag), 'action', `回执仍含 action 词「${tag}」`)
})

check('6) 落库 context 干净：只有问答/假绿，族「跑测试」不被剥离误伤', () => {
  clearStoreReadCache(recordDir)
  const row = readStore(recordDir).experiences.find((item) => item.id === recordOut.id)
  assert.ok(row !== undefined, '记录应落库')
  assert.deepEqual(row.context, ['问答', '假绿'], `实际落库 context=${JSON.stringify(row.context)}`)
  for (const tag of row.context) assert.notEqual(facetOf(tag), 'action', `落库仍含 action 词「${tag}」`)
  assert.equal(row.family, '跑测试')
})

check('6) action 别名进 context 也会被归一后剥掉（commit/push → 空）', () => {
  const aliasDir = makeTemp('exp-040-w2-record-alias-')
  ensureDefaultTypes(aliasDir)
  const aliasCall = toolboxFor(aliasDir)
  const out = aliasCall('engram_record', {
    intent: '给经验库补白盒回归并写断言',
    action: 'npm test 全量回归 → 写断言覆盖',
    outcome: 'success',
    typeName: '开发',
    family: '跑测试',
    context: ['commit', 'push', '问答'],
    labels: ['技能沉淀'],
    force: true,
  })
  assert.deepEqual(out.tags, ['问答'], `别名应归一成 action 词后剥掉，实际 ${JSON.stringify(out.tags)}`)
  clearStoreReadCache(aliasDir)
  const row = readStore(aliasDir).experiences.find((item) => item.id === out.id)
  assert.deepEqual(row.context, ['问答'])
})

check('6) context 全是 action 词：落库 context 为空数组（回执按契约不带空 tags，不报错、不残留）', () => {
  const onlyDir = makeTemp('exp-040-w2-record-only-')
  ensureDefaultTypes(onlyDir)
  const onlyCall = toolboxFor(onlyDir)
  const out = onlyCall('engram_record', {
    intent: '给经验库补白盒回归并写断言',
    action: 'npm test 全量回归 → 写断言覆盖',
    outcome: 'success',
    typeName: '开发',
    family: '跑测试',
    context: ['提交', '技能沉淀'],
    force: true,
  })
  // engram_record 的回执契约：没有标签时省略 tags 字段（不是 []）。
  assert.ok(out.tags === undefined || (Array.isArray(out.tags) && out.tags.length === 0), `回执不该带 action 标签，实际 ${JSON.stringify(out.tags)}`)
  clearStoreReadCache(onlyDir)
  const row = readStore(onlyDir).experiences.find((item) => item.id === out.id)
  assert.deepEqual(row.context, [])
})

check('6) 磁盘遗留 facet:"action" 覆盖词：engram_record 仍认 action 并剥掉（含它的别名）', () => {
  const legacyDir = makeTemp('exp-040-w2-record-legacy-')
  writeRegistryRaw(legacyDir, [{ name: '遗留动作W2', facet: 'action', aliases: ['legacyw2'] }])
  ensureDefaultTypes(legacyDir)
  const legacyCall = toolboxFor(legacyDir)
  const out = legacyCall('engram_record', {
    intent: '给经验库补白盒回归并写断言',
    action: 'npm test 全量回归 → 写断言覆盖',
    outcome: 'success',
    typeName: '开发',
    family: '跑测试',
    context: ['遗留动作W2', 'legacyw2', '问答'],
    labels: ['假绿'],
    force: true,
  })
  assert.equal(facetOf('遗留动作W2'), 'action', '遗留 action 覆盖仍应被 facetOf 识别')
  assert.deepEqual(out.tags, ['问答', '假绿'], `实际回执 tags=${JSON.stringify(out.tags)}`)
  clearStoreReadCache(legacyDir)
  const row = readStore(legacyDir).experiences.find((item) => item.id === out.id)
  assert.deepEqual(row.context, ['问答', '假绿'], `遗留 action 词（含别名）应被剥：${JSON.stringify(row.context)}`)
})

check('6) 全库复核：所有成功落库行的 context 都没有 action 面词', () => {
  for (const dir of [recordDir]) {
    clearStoreReadCache(dir)
    for (const row of readStore(dir).experiences) {
      for (const tag of Array.isArray(row.context) ? row.context : []) {
        assert.notEqual(facetOf(tag), 'action', `行 ${row.id} 仍含 action 词「${tag}」`)
      }
    }
  }
})

// —————————————————————————————————————————————————————————————
// 7) 【新洞】engram_type label 的非 action 入口：已登记 action 词仍被写回 context
//    （0.40 只在 facet==='action' 时挡；不带 facet / 带 topic、quality 都放行。
//      与「facet:'action' 被拒」「engram_record 剥 action」口径不一致。）
// —————————————————————————————————————————————————————————————
function actionTagsIn(context) {
  return (Array.isArray(context) ? context : []).filter((tag) => facetOf(tag) === 'action')
}

check('7) 【新洞】不带 facet 的 label 追加已登记 action 词（提交/技能沉淀/commit），不应写回 context', () => {
  const violations = []
  for (const labels of [['提交'], ['技能沉淀'], ['commit']]) {
    const dir = makeTemp('exp-040-w2-hole-nofacet-')
    const id = seedRow(dir)
    const call = toolboxFor(dir)
    try {
      call('engram_type', { action: 'label', id, labels })
    } catch (error) {
      // 拒收也符合预期，但理由必须和 action/动作面有关，别让无关报错把用例蒙成「绿」。
      assert.match(String(error && error.message), /action|动作/u, `拒收理由与 action 无关，不能算守住口径：${error && error.message}`)
      continue
    }
    const context = contextOf(dir, id)
    const leaked = actionTagsIn(context)
    if (leaked.length > 0) violations.push(`${labels.join('/')} → context=${JSON.stringify(context)}`)
  }
  assert.deepEqual(
    violations,
    [],
    `不带 facet 的 label 把 action 面词写回了 context。0.40 口径是「族即动作，action 词不进 context」：同一输入带 facet:'action' 会被拒、engram_record 也会剥掉，这里应同样拒收或剥除。泄漏：${violations.join('；')}`,
  )
})

check('7) 【新洞】带可见面（topic/quality）的 label 也不能借道把 action 词写回 context', () => {
  const cases = [
    { labels: ['提交'], facet: 'topic' },
    { labels: ['推送'], facet: 'quality' },
    { labels: ['技能沉淀'], facet: 'topic' },
  ]
  const violations = []
  for (const testCase of cases) {
    const dir = makeTemp('exp-040-w2-hole-visiblefacet-')
    const id = seedRow(dir)
    const call = toolboxFor(dir)
    try {
      call('engram_type', { action: 'label', id, labels: testCase.labels, facet: testCase.facet })
    } catch (error) {
      // 同上一项：拒收可接受，但必须是「挡 action 词」的拒收。
      assert.match(String(error && error.message), /action|动作/u, `拒收理由与 action 无关，不能算守住口径：${error && error.message}`)
      continue
    }
    const context = contextOf(dir, id)
    const leaked = actionTagsIn(context)
    if (leaked.length > 0) violations.push(`facet=${testCase.facet} labels=${testCase.labels.join('/')} → context=${JSON.stringify(context)}`)
  }
  assert.deepEqual(
    violations,
    [],
    `指定 topic/quality 面时，label 仍把已登记 action 词写回了 context（面没被纠正成可见面，却照样进 context）。应拒收或剥除 action 面词。泄漏：${violations.join('；')}`,
  )
})

// —————————————————————————————————————————————————————————————
cleanup()
resetTagOverridesForTests()
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
