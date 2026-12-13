import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { openGraphStore } from '../graph/graph-store.js'
import { migrateSkillsToGraph } from '../migrate/skills-graph.js'

const RECEIPT_KEYS = ['ambiguous', 'dryRun', 'items', 'migrated', 'orphan', 'themesCreated']

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
}

function writeSkill(root, rel, { name, description, meta }) {
  const dir = path.join(root, 'skills', ...rel.split('/'))
  writeText(path.join(dir, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + description + '\n---\n\n正文\n')
  writeText(path.join(dir, 'skill.json'), JSON.stringify(meta, null, 2) + '\n')
  return dir
}

function lineCount(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '').length
}

function readNode(gamRoot, nodeId) {
  const graph = openGraphStore({ root: gamRoot, lock: false })
  try {
    return graph.getNode(nodeId)
  } finally {
    graph.close()
  }
}

/**
 * 夹具：2 个技能 + 2 个预置主题。
 *  - ppt-master：typeName 命中已存在的 type 主题（锚点①）。
 *  - ai-base-tools/video-pack：无 typeName，与两个主题零词法重合 → 走组兜底（③）。
 */
function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-skills-graph-'))
  const dataDir = path.join(root, 'engram')
  const gamRoot = path.join(dataDir, 'gam')
  const skillA = writeSkill(dataDir, 'ppt-master', {
    name: 'ppt-master',
    description: '把课件做成设计稿。用主题色和真实照片。',
    meta: {
      id: 'ppt-master',
      typeName: 'PPT / 课件',
      typeNames: ['PPT / 课件', '课件'],
      context: ['课件', '教学设计'],
      triggers: ['做课件', '改版', '补页'],
      confidence: { uses: 5, helped: 2, hurt: 1, lastUsedAt: null },
      derivedFrom: ['exp_a1', 'exp_a2'],
      order: 42,
      customFlag: 'keep-me',
      appliesTo: { models: ['gpt-4o'], tools: ['python'], environment: 'windows' },
    },
  })
  const skillB = writeSkill(dataDir, 'ai-base-tools/video-pack', {
    name: 'video-pack',
    description: '压制字幕并导出视频。',
    meta: {
      id: 'ai-base-tools/video-pack',
      context: ['视频'],
      triggers: ['压制字幕', '导出视频'],
      confidence: { uses: 0, helped: 0, hurt: 0 },
      derivedFrom: [],
    },
  })

  // 预置两个主题（模拟 backfill 已回填的 type 主题）。
  const graph = openGraphStore({ root: gamRoot })
  const themePpt = graph.putNode({
    granularity: 'theme',
    kind: 'type',
    title: 'PPT / 课件',
    cSum: '旧主题：课件',
    attributes: { themeKey: 'type:PPT / 课件' },
  })
  const themeAnim = graph.putNode({
    granularity: 'theme',
    kind: 'theme',
    title: '动画',
    cSum: '旧主题：动画',
    attributes: { themeKey: 'type:动画' },
  })
  graph.close()

  return {
    root,
    dataDir,
    gamRoot,
    skillA,
    skillB,
    skillADir: skillA,
    nodesFile: path.join(gamRoot, 'graph', 'nodes.jsonl'),
    themePptId: themePpt.nodeId,
    themeAnimId: themeAnim.nodeId,
  }
}

test('dryRun 只算不写，回执字段齐全且 orphan=0', () => {
  const fx = makeFixture()
  try {
    const metaPathA = path.join(fx.skillADir, 'skill.json')
    const metaPathB = path.join(fx.skillB, 'skill.json')
    const beforeA = fs.readFileSync(metaPathA, 'utf8')
    const beforeB = fs.readFileSync(metaPathB, 'utf8')
    const beforeLines = lineCount(fx.nodesFile)

    const receipt = migrateSkillsToGraph({ dataDir: fx.dataDir, dryRun: true })

    assert.equal(receipt.dryRun, true)
    assert.equal(receipt.migrated, 2)
    assert.equal(receipt.ambiguous, 0)
    assert.equal(receipt.orphan, 0)
    assert.equal(receipt.themesCreated, 1) // 只计划建 ai-base-tools 组主题
    assert.deepEqual(Object.keys(receipt).sort(), RECEIPT_KEYS)
    assert.equal(receipt.items.length, 2)

    const itemA = receipt.items.find((item) => item.slug === 'ppt-master')
    const itemB = receipt.items.find((item) => item.slug === 'ai-base-tools/video-pack')
    assert.ok(itemA && itemB)
    assert.equal(itemA.topicIds[0], fx.themePptId)
    assert.equal(itemA.topicIds.length, 1)
    assert.equal(itemB.topicIds.length, 1)
    assert.match(itemB.topicIds[0], /^node_[0-9a-f]{32}$/u)
    assert.deepEqual(itemB.scores, [])
    for (const item of receipt.items) {
      assert.ok(Array.isArray(item.scores))
      for (const row of item.scores) {
        assert.equal(typeof row.themeKey, 'string')
        assert.equal(typeof row.score, 'number')
      }
    }

    // 不落盘：skill.json 原样、nodes.jsonl 不新增、计划中的组主题没有写进文件。
    assert.equal(fs.readFileSync(metaPathA, 'utf8'), beforeA)
    assert.equal(fs.readFileSync(metaPathB, 'utf8'), beforeB)
    assert.equal(lineCount(fx.nodesFile), beforeLines)
    assert.equal(beforeLines, 2)
    assert.ok(!fs.readFileSync(fx.nodesFile, 'utf8').includes('技能组/ai-base-tools'))
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true })
  }
})

test('非 dryRun 迁移主题与 skill.json，重复跑完全幂等', () => {
  const fx = makeFixture()
  try {
    const metaPathA = path.join(fx.skillADir, 'skill.json')
    const metaPathB = path.join(fx.skillB, 'skill.json')
    const linesBefore = lineCount(fx.nodesFile)

    const first = migrateSkillsToGraph({ dataDir: fx.dataDir, dryRun: false })
    assert.equal(first.dryRun, false)
    assert.equal(first.migrated, 2)
    assert.equal(first.ambiguous, 0)
    assert.equal(first.orphan, 0)
    assert.equal(first.themesCreated, 1)
    assert.deepEqual(Object.keys(first).sort(), RECEIPT_KEYS)
    const linesAfterFirst = lineCount(fx.nodesFile)
    // +1 新增 ai-base-tools 组主题，+1 是既有 PPT 主题补 procedural 后的新版本。
    assert.equal(linesAfterFirst, linesBefore + 2)

    // 主题 attributes.procedural（计划书 §3 字段）。
    const themePpt = readNode(fx.gamRoot, fx.themePptId)
    assert.equal(themePpt.kind, 'type')
    assert.equal(themePpt.title, 'PPT / 课件')
    assert.equal(themePpt.cSum, '旧主题：课件') // 既有字段原样重放
    assert.ok(Array.isArray(themePpt.attributes.procedural))
    const elementA = themePpt.attributes.procedural.find((element) => element.slug === 'ppt-master')
    assert.ok(elementA)
    assert.equal(elementA.oneLiner, '把课件做成设计稿')
    assert.equal(elementA.trigger, '做课件 / 改版 / 补页') // 前 3 条 trigger join(' / ')
    assert.deepEqual(elementA.env, { models: ['gpt-4o'], tools: ['python'], environment: 'windows' })
    assert.equal(elementA.conf, 0.6667)
    assert.equal(elementA.variantOf, null)
    assert.deepEqual(elementA.evidence.experienceIds, ['exp_a1', 'exp_a2'])
    assert.deepEqual(elementA.evidence.eventIds, [])
    assert.ok(!Number.isNaN(Date.parse(elementA.updatedAt)))

    const itemB = first.items.find((item) => item.slug === 'ai-base-tools/video-pack')
    const groupTheme = readNode(fx.gamRoot, itemB.topicIds[0])
    assert.equal(groupTheme.kind, 'group')
    assert.equal(groupTheme.title, '技能组/ai-base-tools')
    assert.equal(groupTheme.attributes.themeKey, 'group:ai-base-tools')
    const elementB = groupTheme.attributes.procedural.find((element) => element.slug === 'ai-base-tools/video-pack')
    assert.ok(elementB)
    assert.equal(elementB.oneLiner, '压制字幕并导出视频')
    assert.equal(elementB.trigger, '压制字幕 / 导出视频')
    assert.deepEqual(elementB.env, {})
    assert.equal(elementB.conf, 0.5)

    // skill.json 写回：2 空格缩进、末尾换行、graph 三字段、其余字段保留。
    const rawA = JSON.parse(fs.readFileSync(metaPathA, 'utf8'))
    assert.deepEqual(rawA.graph.topicIds, [fx.themePptId])
    assert.equal(rawA.graph.variantOf, null)
    assert.deepEqual(rawA.graph.evidence.experienceIds, ['exp_a1', 'exp_a2'])
    assert.equal(rawA.order, 42)
    assert.equal(rawA.customFlag, 'keep-me')
    assert.ok(fs.readFileSync(metaPathA, 'utf8').includes('\n  "graph": {'))
    assert.ok(fs.readFileSync(metaPathA, 'utf8').endsWith('\n'))
    const rawB = JSON.parse(fs.readFileSync(metaPathB, 'utf8'))
    assert.deepEqual(rawB.graph.topicIds, [itemB.topicIds[0]])

    // 重复跑：不新增节点行、不新起版本、不改元素 updatedAt、migrated 归零。
    const versionAfterFirst = themePpt.version
    const second = migrateSkillsToGraph({ dataDir: fx.dataDir, dryRun: false })
    assert.equal(second.migrated, 0)
    assert.equal(second.themesCreated, 0)
    assert.equal(second.orphan, 0)
    assert.equal(lineCount(fx.nodesFile), linesAfterFirst)
    const themePptAgain = readNode(fx.gamRoot, fx.themePptId)
    assert.equal(themePptAgain.version, versionAfterFirst)
    const elementAAgain = themePptAgain.attributes.procedural.find((element) => element.slug === 'ppt-master')
    assert.equal(elementAAgain.updatedAt, elementA.updatedAt)
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true })
  }
})
