/**
 * 标签词表与写入规则测试（0.20.0 P0 · 标签分类与召回治理）
 *
 * 覆盖计划书 §11.1 / §13-P0 验收：
 *  - 命名：项目名/版本/路径/文件名/日期/提交号拒绝；
 *  - 别名：commit → 提交、研学 → 研学课、client.js → 客户端；
 *  - 面：只要求动作面（object 面已于 0.37 退休并物理删除）；
 *  - core：0 次使用仍在选择器里；普通新标签 <2 次不进；
 *  - 旧数据兼容：未登记的一次性标签原样保留、不抛错；
 *  - 用户覆盖：手动新标签必须带面，落 .exp/tag-registry.json。
 *
 * Run: node kernel/tests/tag-registry.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readStore, tagCatalog, tagRegistryView, upsertExperience, writeStore } from '../store.js'
import {
  TAG_FACETS,
  canonicalRegisteredName,
  ensureTagOverrides,
  facetOf,
  isCoreTag,
  registrySnapshot,
  resetTagOverridesForTests,
  saveTagOverride,
  tagEntry,
  validateNewTagName,
  validateTagSet,
} from '../tag-registry.js'
import { buildTools } from '../tools.js'
import { localClassifyExperience } from '../experience-classify.js'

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

const tmpDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-${tag}-`))

const agentOf = (dir) => {
  const tools = buildTools((definition) => definition, { dataDir: dir })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)
  return { dir, record: (input) => call('engram_record', input), label: (input) => call('engram_type', { action: 'label', ...input }), all: () => readStore(dir).experiences }
}

check('词表：动作/主题/质量有 core 种子词；direction 由数据按族登记，且没有重复名', () => {
  const snapshot = registrySnapshot()
  for (const facet of ['action', 'topic', 'quality']) {
    assert.ok(snapshot.groups[facet].length > 0, `${facet} 面没有词`)
  }
  // 0.38：方向是族内场景，来自用户按族登记，不是内建 core 词。
  assert.ok(Array.isArray(snapshot.groups.direction), 'direction 应有分组')
  const names = Object.values(snapshot.groups).flat().map((item) => item.name.toLowerCase())
  assert.equal(new Set(names).size, names.length, '词表有重名')
  // 0.38：动作由族承担，标签不再强制任何面。
  assert.deepEqual(snapshot.required, [])
})

check('命名：1–12 字短名词通过', () => {
  for (const name of ['代码', 'PPT', 'DSH插件', '互动推演', '通过率']) {
    const out = validateNewTagName(name)
    assert.equal(out.ok, true, `${name} 应通过：${out.reason}`)
  }
})

check('命名：超长 / 路径 / URL / 文件名 / 版本 / 日期 / 提交号 一律拒绝', () => {
  const bad = [
    ['a'.repeat(13), /不能超过 12 字/],
    ['代码/组件', /短名词/],
    ['https://example.com', /短名词|不能超过 12 字/],
    ['agent.mjs', /短名词|不能是文件名/],
    ['v1.2.3', /短名词/],
    ['2026-11-14', /短名词|不能是日期/],
    ['deadbeefcafe', /短名词|提交号/],
  ]
  for (const [name, pattern] of bad) {
    const out = validateNewTagName(name)
    assert.equal(out.ok, false, `${name} 应被拒`)
    assert.match(out.reason, pattern)
  }
  // 例外：已登记的隐藏别名优先于形态规则——写 client.js 落成「客户端」，不是存文件名。
  assert.equal(validateNewTagName('client.js').name, '客户端')
})
check('命名：项目实例名被拒（object 面别名随 0.37 退休，不再归一）', () => {
  for (const name of ['yxjd-explib', 'DSH-Engram', 'dsh-engram']) {
    const out = validateNewTagName(name)
    assert.equal(out.ok, false, `${name} 应被拒`)
    assert.match(out.reason, /项目实例名/)
  }
})

check('命名：句子碎片被拒（不是标签）', () => {
  const out = validateNewTagName('别忘了技能也')
  assert.equal(out.ok, false)
  assert.match(out.reason, /句子片段|短名词/)
})

check('别名：action/topic 面的别名仍归一（EigenFlux 随 object 面退休，不再归一）', () => {
  for (const [alias, expected] of [['commit', '提交'], ['push', '推送'], ['研学', '研学课'], ['交友', '社交'], ['生意', '交易'], ['client.js', '客户端']]) {
    assert.equal(canonicalRegisteredName(alias), expected, `${alias} 应归一成 ${expected}`)
  }
  assert.equal(facetOf('交友'), 'topic')
  assert.equal(facetOf('生意'), 'topic')
  assert.equal(canonicalRegisteredName('EigenFlux'), null, 'EigenFlux 的隐藏别名随对象面种子词一起删除')
  assert.equal(tagEntry('智能体平台'), null, '智能体平台 已不在词表里')
})

check('面校验：0.38 起不再强制动作面（动作由族承担）', () => {
  const onlyAction = validateTagSet(['提交'])
  assert.deepEqual(onlyAction.missing, [])
  assert.equal(onlyAction.ok, true)
  const onlyObject = validateTagSet(['PPT'])
  assert.deepEqual(onlyObject.missing, [])
  assert.equal(onlyObject.warning, '')
  const ok = validateTagSet(['提交', '研学课'])
  assert.deepEqual(ok.missing, [])
  assert.equal(ok.ok, true)
  const none = validateTagSet([])
  assert.deepEqual(none.missing, [])
  assert.equal(none.ok, true)
})

check('面校验：未登记的一次性标签原样保留，不再提示补动作面', () => {
  const out = validateTagSet(['偶发词'])
  assert.deepEqual(out.tags, ['偶发词'])
  assert.deepEqual(out.missing, [])
  assert.deepEqual(out.facets.other, ['偶发词'])
})

check('别名归一：导入的旧词在 validateTagSet 里变成规范名', () => {
  const out = validateTagSet(['commit', '研学', 'client.js'])
  assert.deepEqual(out.tags, ['提交', '研学课', '客户端'])
  assert.deepEqual(out.missing, [])
})

check('core：0 次使用也在词表里；普通新标签 <2 次不进', () => {
  const dir = tmpDir('core')
  const store = { version: 1, types: [], experiences: [] }
  const names = tagCatalog(store, { minCount: 2 }).map((item) => item.name)
  assert.ok(names.includes('提交'), 'core 标签即使 0 次也应出现')
  assert.ok(names.includes('问答'), 'core 主题词即使 0 次也应出现')
  assert.equal(names.includes('第三态'), false, '非 core 且 0 次不应出现')
  // 用 1 次
  const tools = buildTools((definition) => definition, { dataDir: dir })
  tools.find((item) => item.name === 'engram_record').execute({ intent: '记一条', action: '做法 A', outcome: 'success', context: ['第三态'], type: '开发' })
  const used = tagCatalog(readStore(dir), { minCount: 2 }).map((item) => item.name)
  assert.equal(used.includes('第三态'), false, '只用了 1 次，仍不进选择器')
  const all = tagCatalog(readStore(dir), { minCount: 1 }).map((item) => item.name)
  assert.ok(all.includes('第三态'), 'minCount=1 时应出现')
})

check('词表视图：按面分组、other 兜底、必填面提示', () => {
  const dir = tmpDir('view')
  const agent = agentOf(dir)
  agent.record({ intent: '做课件', action: '改版式', outcome: 'success', context: ['课件', '偶发词'], type: '办公' })
  const view = tagRegistryView(readStore(dir), { minCount: 1 })
  // 0.32：对象面退出标签体系，API/视图不再有 object 组。
  assert.equal(view.groups.object, undefined)
  // 0.26.0 写入即登记后同步：经 engram_record 写入的未知词会按粗判登记（偶发词判不出来 → topic），不再落 other。
  assert.ok(view.groups.topic.some((item) => item.name === '偶发词'), '写入即登记的未知词落 topic')
  assert.ok(!view.groups.other.some((item) => item.name === '偶发词'), '登记过的词不再落 other')
  // 旧数据兼容：不经过写入登记、直接构造的旧库标签仍走 other 兜底。
  const legacy = { version: 1, types: [], experiences: [] }
  upsertExperience(legacy, { intent: '旧库记录', action: '老做法', outcome: 'success', context: ['历史偶发词'] })
  const legacyView = tagRegistryView(legacy, { minCount: 1 })
  assert.ok(legacyView.groups.other.some((item) => item.name === '历史偶发词'), '未登记的历史标签落 other')
  assert.ok(view.groups.action.length > 0, 'core 动作词应在 action 组')
  assert.equal(view.labels.action, '动作/任务')
  assert.equal(view.maxCount, 8)
})

check('命名：旧数据里的一次性标签读取不被误杀（宽松校验）', () => {
  const dir = tmpDir('legacy')
  const store = { version: 1, types: [], experiences: [] }
  const made = upsertExperience(store, {
    intent: '旧库记录', action: '老做法', outcome: 'success',
    context: ['第三态', 'a线红金', 'TLS握手超时', '2^53', 'DSH-Engram'],
  })
  assert.deepEqual(made.experience.context, ['第三态', 'a线红金', 'TLS握手超时', '数值边界', 'DSH-Engram'])
})

check('engram_record：实例名写入即丢弃并回执 tagsRejected（object 面已无别名可归）', () => {
  const dir = tmpDir('write')
  const agent = agentOf(dir)
  const out = agent.record({ intent: '做插件', action: '改内核', outcome: 'success', context: ['DSH-Engram', 'yxjd-explib'], type: '开发' })
  // 0.37：object 面（含 DSH插件 种子词）物理删除后，DSH-Engram 只算实例名，和仓库名一起进 tagsRejected。
  assert.deepEqual(out.tags || [], [])
  assert.deepEqual(out.tagsRejected, ['DSH-Engram', 'yxjd-explib'])
  assert.match(out.tagWarning, /已忽略/, '实例名被忽略应有提示')
  assert.doesNotMatch(out.tagWarning, /动作标签/, '0.38 起不再强制动作面')
  const row = agent.all().find((item) => item.id === out.id)
  assert.deepEqual(row.context || [], [], '实例名不落盘')
})

check('engram_record：有动作标签则落库时剥掉（族即动作，不回 tagWarning）', () => {
  const dir = tmpDir('ok')
  const agent = agentOf(dir)
  const out = agent.record({ intent: '交付插件', action: '提交并推送', outcome: 'success', context: ['研学课', '提交'], type: '开发' })
  assert.equal(out.tagWarning, undefined)
  // 0.38：族即动作——已登记 action 面的「提交」不再落进 context，标签只留主题「研学课」。
  assert.deepEqual(out.tags, ['研学课'])
})

check('engram_record：不传标签不回 tagWarning（旧调用方不被新增提示打扰）', () => {
  const dir = tmpDir('none')
  const agent = agentOf(dir)
  const out = agent.record({ intent: '随手记', action: '老做法', outcome: 'success', type: '开发' })
  assert.equal(out.tags, undefined)
  assert.equal(out.tagWarning, undefined)
})

check('engram_type label：新标签必须带面，带面后落 .exp/tag-registry.json 并立即生效', () => {
  const dir = tmpDir('override')
  const agent = agentOf(dir)
  const out = agent.record({ intent: '归类测试', action: '打标签', outcome: 'success', context: ['代码'], type: '开发' })
  assert.throws(() => agent.label({ id: out.id, labels: ['向量库'] }), /必须指定面/)
  const labelled = agent.label({ id: out.id, labels: ['向量库'], facet: 'topic' })
  assert.ok(labelled.labels.includes('向量库'))
  const file = path.join(dir, 'tag-registry.json')
  assert.ok(fs.existsSync(file), '应写用户覆盖文件')
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(saved.tags.find((item) => item.name === '向量库').facet, 'topic')
  // 换一个进程内的「重新加载」：ensureTagOverrides 从盘上读回来
  resetTagOverridesForTests()
  assert.equal(facetOf('向量库'), null, '重置后应回到内建词')
  ensureTagOverrides(dir)
  assert.equal(facetOf('向量库'), 'topic', '从盘上加载后应恢复面')
  const view = tagRegistryView(readStore(dir), { dataDir: dir })
  assert.ok(view.groups.topic.some((item) => item.name === '向量库'))
})

check('用户覆盖：坏文件不炸，内建词优先（不可被覆盖改面）', () => {
  const dir = tmpDir('badfile')
  fs.writeFileSync(path.join(dir, 'tag-registry.json'), '{ 这不是 json', 'utf8')
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
  assert.equal(facetOf('提交'), 'action', '坏文件下内建词仍正常')
  fs.writeFileSync(path.join(dir, 'tag-registry.json'), JSON.stringify({ tags: [{ name: '提交', facet: 'quality' }] }), 'utf8')
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
  assert.equal(facetOf('提交'), 'action', '内建词的面不允许被用户覆盖改掉')
})

check('用户覆盖：同名重复登记会报错；内建词不允许再登记', () => {
  const dir = tmpDir('dup')
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
  saveTagOverride(dir, { name: '向量库', facet: 'topic' })
  assert.throws(() => saveTagOverride(dir, { name: '向量库', facet: 'topic' }), /已经登记过/)
  assert.throws(() => saveTagOverride(dir, { name: '提交', facet: 'quality' }), /内建词/)
  assert.throws(() => saveTagOverride(dir, { name: '随便', facet: 'nope' }), /标签面/)
})

check('自动分类：只从词表里选，不造实例标签', () => {
  const dir = tmpDir('classify')
  const agent = agentOf(dir)
  agent.record({ intent: '做课件', action: '改版式', outcome: 'success', context: ['研学课', '版式'], type: '办公' })
  const store = readStore(dir)
  const tags = tagCatalog(store, { limit: 60 }).map((item) => item.name)
  const decided = localClassifyExperience({ text: '给研学课插一页过渡页，用 python-docx', typeNames: ['办公', '开发'], tagNames: tags, allowedTags: tags })
  for (const tag of decided.tags) {
    assert.ok(tags.includes(tag), `本地分类造了词表外的标签：${tag}`)
  }
  assert.ok(decided.tags.includes('研学课'), '文本里出现的词表标签应被选中')
  // 词表里没有的（python / typescript）不许出现
  assert.equal(decided.tags.some((tag) => /PYTHON|TYPESCRIPT/i.test(tag)), false)
})

check('别名：core 标记可查，未登记的词不进 core', () => {
  assert.equal(isCoreTag('提交'), true)
  assert.equal(isCoreTag('问答'), true)
  assert.equal(isCoreTag('不存在的词'), false)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
