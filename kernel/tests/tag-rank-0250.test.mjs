/** 0.25.0 P1：标签进查询的开关与落盘（复用 contextMatch，不新增排序代码）。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { readUsage } from '../store.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function toolsOf(dataDir, extra = {}) {
  return createTools({ dataDir, sessionsRoot: path.join(dataDir, 'sessions'), ...extra }, (definition) => definition)
}

function recordOf(tools) {
  return tools.find((tool) => tool.name === 'engram_record')
}

function recallOf(tools) {
  return tools.find((tool) => tool.name === 'engram_recall')
}

function seed(dataDir) {
  const tools = toolsOf(dataDir)
  const record = recordOf(tools)
  record.execute({ intent: '给 DSH 插件补一版标签排序', action: '改 kernel/tools.js', context: ['DSH插件', '提交'], typeName: '开发' }, { agent: { id: 's1' } })
  record.execute({ intent: '把研学课课件补一页', action: '改 a.pptx', context: ['课件', '编写'], typeName: '办公' }, { agent: { id: 's1' } })
}

test('tagRank=shadow：抽查询标签并落 usage.shadow.tagRankApplied，不改候选', () => {
  const dataDir = tempDir('engram-0250-shadow-')
  try {
    seed(dataDir)
    const tools = toolsOf(dataDir, { tagRank: 'shadow' })
    const recall = recallOf(tools)
    const out = recall.execute({ intent: 'DSH 插件 提交 排序', limit: 3 }, { agent: { id: 's1' } })
    assert.ok(Array.isArray(out.candidates))
    const rows = readUsage(dataDir, 50)
    const last = rows[rows.length - 1]
    assert.ok(last && last.shadow, `shadow 没有落盘：${JSON.stringify(last)}`)
    assert.equal(last.shadow.tagRankApplied.mode, 'shadow')
    assert.ok(Array.isArray(last.shadow.tagRankApplied.queryTags))
    assert.ok(last.shadow.tagRankApplied.queryTags.includes('DSH插件'), JSON.stringify(last.shadow.tagRankApplied))
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('tagRank=off：不抽标签、不写 tagRankApplied', () => {
  const dataDir = tempDir('engram-0250-off-')
  try {
    seed(dataDir)
    const tools = toolsOf(dataDir, { tagRank: 'off' })
    recallOf(tools).execute({ intent: 'DSH 插件 提交 排序', limit: 3 }, { agent: { id: 's1' } })
    const last = readUsage(dataDir, 50).pop()
    assert.equal(last.shadow === undefined || last.shadow.tagRankApplied === undefined, true, JSON.stringify(last && last.shadow))
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('tagRank=on：显式 context 与自动标签合并，不抛错、候选不变形', () => {
  const dataDir = tempDir('engram-0250-on-')
  try {
    seed(dataDir)
    const tools = toolsOf(dataDir, { tagRank: 'on' })
    const out = recallOf(tools).execute({ intent: 'DSH 插件 提交 排序', context: ['校验'], limit: 3 }, { agent: { id: 's1' } })
    assert.ok(Array.isArray(out.candidates))
    assert.ok(out.candidates.length >= 1)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
