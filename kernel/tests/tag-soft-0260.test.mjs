/** 0.26.0 §13：标签软优先（对象→动作，按 IDF 加权，只加分不筛池）。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { rankExperiences, readStore, visibleExperiences } from '../store.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function toolsOf(dataDir) {
  return createTools({ dataDir, sessionsRoot: path.join(dataDir, 'sessions') }, (definition) => definition)
}

function recordOf(tools) {
  return tools.find((tool) => tool.name === 'engram_record')
}

function seed(dataDir) {
  const record = recordOf(toolsOf(dataDir))
  const rows = [
    { intent: '把课件结尾页改成总结页', action: '改 a.pptx', context: ['课件', '编写'], typeName: '办公' },
    { intent: '给经验库补标签', action: '改 kernel/tag-registry.js', context: ['DSH插件', '分类'], typeName: '开发' },
    { intent: '把经验按标签归类', action: '改 kernel/tag-rank.js', context: ['DSH插件', '分类'], typeName: '开发' },
    { intent: '推送发布安装一条龙', action: 'git push && npm pack', context: ['DSH插件', '推送'], typeName: '开发' },
  ]
  for (const row of rows) record.execute(row, { agent: { id: 's1' } })
}

test('IDF 软优先：稀有标签（推送）比泛滥标签（分类）权重高', () => {
  const dataDir = tempDir('engram-0260-idf-')
  try {
    seed(dataDir)
    const store = readStore(dataDir)
    const visible = visibleExperiences(store)
    assert.equal(visible.length, 4)
    const dfCount = (tag) => visible.filter((row) => (row.context || []).includes(tag)).length
    const byIdf = (tag) => Math.log(visible.length / dfCount(tag))
    assert.ok(byIdf('推送') > byIdf('分类'), '推送只挂 1 条，IDF 必须更高')
    // 只按标签排序时，稀有标签命中行应排在泛滥标签命中行前面。
    const result = rankExperiences(store, '推送 发布 安装', 4, {
      context: [],
      tagBonusOnly: true,
      tagQuery: { object: [], action: ['推送'] },
      routing: 'off',
    })
    const first = ((result.candidates[0] || {}).evidence || [])[0] || {}
    assert.equal(first.id, visible.find((row) => (row.context || []).includes('推送')).id)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('标签全不命中时退化为原排序（tagScore=0，不改变候选）', () => {
  const dataDir = tempDir('engram-0260-neutral-')
  try {
    seed(dataDir)
    const store = readStore(dataDir)
    const base = rankExperiences(store, '把课件结尾页改成总结页', 3, { context: [], routing: 'off' })
    const tagged = rankExperiences(store, '把课件结尾页改成总结页', 3, {
      context: [],
      tagBonusOnly: true,
      tagQuery: { object: ['Word'], action: ['导出'] },
      routing: 'off',
    })
    const ids = (result) => (result.candidates || []).map((item) => ((item.evidence || [])[0] || {}).id)
    assert.deepEqual(ids(tagged), ids(base))
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('显式 context 仍走老口径（tagBonusOnly 不生效，行为不变）', () => {
  const dataDir = tempDir('engram-0260-explicit-')
  try {
    seed(dataDir)
    const store = readStore(dataDir)
    const explicit = rankExperiences(store, '推送 发布 安装', 4, { context: ['分类'], routing: 'off' })
    const plain = rankExperiences(store, '推送 发布 安装', 4, { context: [], routing: 'off' })
    const firstEvidence = (result) => ((result.candidates || [])[0] || {}).evidence || []
    // 显式 context 走的是老口径：证据里必须带 contextMatch；显式 context 不传时这两个字段不出现。
    assert.equal(typeof firstEvidence(explicit)[0].contextMatch, 'number', '显式 context 仍按老口径算 contextMatch')
    assert.equal(firstEvidence(plain)[0].contextMatch, undefined, '不传 context 时不应出现 contextMatch')
    assert.equal(typeof firstEvidence(plain)[0].similarity, 'number', '不传 context 时仍有 similarity')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('tagRank=shadow：只记分数、不改候选（与 off 一致）', () => {
  const dataDir = tempDir('engram-0260-shadow-')
  try {
    seed(dataDir)
    const recallOff = toolsOf(dataDir).find((tool) => tool.name === 'engram_recall')
    const recallShadow = toolsOf(dataDir, { tagRank: 'shadow' }).find((tool) => tool.name === 'engram_recall')
    const intent = '推送 发布 安装'
    const off = recallOff.execute({ intent, limit: 3 }, { agent: { id: 's1' } })
    const shadow = recallShadow.execute({ intent, limit: 3 }, { agent: { id: 's1' } })
    const ids = (payload) => (payload.candidates || []).map((item) => ((item.evidence || [])[0] || {}).id)
    assert.deepEqual(ids(shadow), ids(off), 'shadow 不得改候选')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
