/**
 * 标签词表与写入规则测试（0.20.0 P0 · 标签分类与召回治理）
 *
 * 覆盖计划书 §11.1 / §13-P0 验收：
 *  - 命名：项目名/版本/路径/文件名/日期/提交号拒绝；
 *  - 别名：DSH-Engram → DSH插件；EigenFlux 暂不迁移；
 *  - 面：缺对象/缺动作提示；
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
  return { dir, record: (input) => call('exp_record', input), label: (input) => call('exp_type', { action: 'label', ...input }), all: () => readStore(dir).experiences }
}

check('词表：四个面都有 core 种子词，且没有重复名', () => {
  const snapshot = registrySnapshot()
  for (const facet of TAG_FACETS) {
    assert.ok(snapshot.groups[facet].length > 0, `${facet} 面没有词`)
  }
  const names = Object.values(snapshot.groups).flat().map((item) => item.name.toLowerCase())
  assert.equal(new Set(names).size, names.length, '词表有重名')
  assert.ok(snapshot.required.includes('object') && snapshot.required.includes('action'), '必填面应为 object + action')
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
check('命名：项目实例名被拒，但 DSH-Engram 先归一成 DSH插件（不算实例名）', () => {
  const instance = validateNewTagName('yxjd-explib')
  assert.equal(instance.ok, false)
  assert.match(instance.reason, /项目实例名/)
  const engram = validateNewTagName('DSH-Engram')
  assert.equal(engram.ok, true)
  assert.equal(engram.name, 'DSH插件')
})

check('命名：句子碎片被拒（不是标签）', () => {
  const out = validateNewTagName('别忘了技能也')
  assert.equal(out.ok, false)
  assert.match(out.reason, /句子片段|短名词/)
})

check('别名：DSH-Engram / dsh 插件 / 经验库插件 都归一成 DSH插件', () => {
  for (const alias of ['DSH-Engram', 'dsh-engram', 'dsh 插件', '经验库插件', 'awesome-dsh-plugin']) {
    assert.equal(canonicalRegisteredName(alias), 'DSH插件', `${alias} 应归一`)
    assert.equal(facetOf(alias), 'object')
  }
})

check('别名：EigenFlux → 智能体平台（已拍板 2026-11-14），不再作为新标签', () => {
  for (const alias of ['EigenFlux', 'eigenflux', 'EIGENFLUX']) {
    assert.equal(canonicalRegisteredName(alias), '智能体平台', `${alias} 应归一成 智能体平台`)
  }
  assert.equal(facetOf('智能体平台'), 'object')
  assert.equal(isCoreTag('智能体平台'), true)
  assert.equal(tagEntry('EigenFlux'), null, 'EigenFlux 只留隐藏别名，词表里没有这个规范名')
  // 具体功能用主题标签表达，别名一并归一
  assert.deepEqual(
    validateTagSet(['EigenFlux', '问答', '交友', '生意']).tags,
    ['智能体平台', '问答', '社交', '交易'],
  )
  // 拍板示例：智能体平台、问答、社交、交易、校验、推送
  const sample = validateTagSet(['EigenFlux', '问答', '交友', '生意', '校验', '推送'])
  assert.deepEqual(sample.tags, ['智能体平台', '问答', '社交', '交易', '校验', '推送'])
  assert.deepEqual(sample.missing, [])
  assert.equal(sample.ok, true)
  assert.equal(facetOf('交友'), 'topic')
  assert.equal(facetOf('生意'), 'topic')
})

check('面校验：缺对象 / 缺动作都有对应提示', () => {
  const onlyAction = validateTagSet(['提交'])
  assert.deepEqual(onlyAction.missing, ['object'])
  assert.match(onlyAction.warning, /对象标签/)
  const onlyObject = validateTagSet(['PPT'])
  assert.deepEqual(onlyObject.missing, ['action'])
  assert.match(onlyObject.warning, /动作标签/)
  const ok = validateTagSet(['PPT', '提交', '研学课'])
  assert.deepEqual(ok.missing, [])
  assert.equal(ok.ok, true)
  const none = validateTagSet([])
  assert.deepEqual(none.missing, ['object', 'action'])
  assert.equal(none.ok, false)
})

check('面校验：未登记的一次性标签不算对象/动作（仍保留，但会提示补面）', () => {
  const out = validateTagSet(['偶发词'])
  assert.deepEqual(out.tags, ['偶发词'])
  assert.deepEqual(out.missing, ['object', 'action'])
  assert.deepEqual(out.facets.other, ['偶发词'])
})

check('别名归一：导入的旧词在 validateTagSet 里变成规范名', () => {
  const out = validateTagSet(['DSH-Engram', 'ppt', '研学'])
  assert.deepEqual(out.tags, ['DSH插件', 'PPT', '研学课'])
})

check('core：0 次使用也在词表里；普通新标签 <2 次不进', () => {
  const dir = tmpDir('core')
  const store = { version: 1, types: [], experiences: [] }
  const names = tagCatalog(store, { minCount: 2 }).map((item) => item.name)
  assert.ok(names.includes('提交'), 'core 标签即使 0 次也应出现')
  assert.ok(names.includes('DSH插件'))
  assert.equal(names.includes('第三态'), false, '非 core 且 0 次不应出现')
  // 用 1 次
  const tools = buildTools((definition) => definition, { dataDir: dir })
  tools.find((item) => item.name === 'exp_record').execute({ intent: '记一条', action: '做法 A', outcome: 'success', context: ['第三态'], type: '开发' })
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
  assert.ok(view.groups.object.some((item) => item.name === '课件'))
  // 0.26.0 写入即登记后同步：经 exp_record 写入的未知词会按粗判登记（偶发词判不出来 → topic），不再落 other。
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
  assert.deepEqual(made.experience.context, ['第三态', 'a线红金', 'TLS握手超时', '数值边界', 'DSH插件'])
})

check('exp_record：DSH-Engram 写入后落成 DSH插件，实例名被丢弃并回执 tagsRejected', () => {
  const dir = tmpDir('write')
  const agent = agentOf(dir)
  const out = agent.record({ intent: '做插件', action: '改内核', outcome: 'success', context: ['DSH-Engram', 'yxjd-explib'], type: '开发' })
  assert.deepEqual(out.tags, ['DSH插件'])
  assert.deepEqual(out.tagsRejected, ['yxjd-explib'])
  assert.match(out.tagWarning, /动作标签/, '缺动作应有提示')
  const row = agent.all().find((item) => item.id === out.id)
  assert.deepEqual(row.context, ['DSH插件'], '实例名不落盘')
})

check('exp_record：对象 + 动作齐全时不回 tagWarning', () => {
  const dir = tmpDir('ok')
  const agent = agentOf(dir)
  const out = agent.record({ intent: '交付插件', action: '提交并推送', outcome: 'success', context: ['DSH插件', '提交'], type: '开发' })
  assert.equal(out.tagWarning, undefined)
  assert.deepEqual(out.tags, ['DSH插件', '提交'])
})

check('exp_record：不传标签不回 tagWarning（旧调用方不被新增提示打扰）', () => {
  const dir = tmpDir('none')
  const agent = agentOf(dir)
  const out = agent.record({ intent: '随手记', action: '老做法', outcome: 'success', type: '开发' })
  assert.equal(out.tags, undefined)
  assert.equal(out.tagWarning, undefined)
})

check('exp_type label：新标签必须带面，带面后落 .exp/tag-registry.json 并立即生效', () => {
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
  assert.equal(facetOf('代码'), 'object', '坏文件下内建词仍正常')
  fs.writeFileSync(path.join(dir, 'tag-registry.json'), JSON.stringify({ tags: [{ name: '代码', facet: 'quality' }] }), 'utf8')
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
  assert.equal(facetOf('代码'), 'object', '内建词的面不允许被用户覆盖改掉')
})

check('用户覆盖：同名重复登记会报错；内建词不允许再登记', () => {
  const dir = tmpDir('dup')
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
  saveTagOverride(dir, { name: '向量库', facet: 'topic' })
  assert.throws(() => saveTagOverride(dir, { name: '向量库', facet: 'topic' }), /已经登记过/)
  assert.throws(() => saveTagOverride(dir, { name: '代码', facet: 'object' }), /内建词/)
  assert.throws(() => saveTagOverride(dir, { name: '随便', facet: 'nope' }), /标签面/)
})

check('自动分类：只从词表里选，不造实例标签', () => {
  const dir = tmpDir('classify')
  const agent = agentOf(dir)
  agent.record({ intent: '做 PPT', action: '改版式', outcome: 'success', context: ['PPT', '版式'], type: '办公' })
  const store = readStore(dir)
  const tags = tagCatalog(store, { limit: 60 }).map((item) => item.name)
  const decided = localClassifyExperience({ text: '给研学课 PPT 插一页过渡页，用 python-docx', typeNames: ['办公', '开发'], tagNames: tags, allowedTags: tags })
  for (const tag of decided.tags) {
    assert.ok(tags.includes(tag), `本地分类造了词表外的标签：${tag}`)
  }
  assert.ok(decided.tags.includes('PPT'), '文本里出现的词表标签应被选中')
  // 词表里没有的（python / typescript）不许出现
  assert.equal(decided.tags.some((tag) => /PYTHON|TYPESCRIPT/i.test(tag)), false)
})

check('别名：core 标记可查，未登记的词不进 core', () => {
  assert.equal(isCoreTag('提交'), true)
  assert.equal(isCoreTag('智能体平台'), true)
  assert.equal(isCoreTag('不存在的词'), false)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
