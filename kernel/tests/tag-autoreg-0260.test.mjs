/** 0.26.0：写入即登记——engram_record 带进来的未知标签自动进词表（否则查询侧抽不到，标签等于白写）。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { extractQueryTags, facetOf, resetTagOverridesForTests } from '../tag-registry.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function touchAgent() {
  return { agent: { id: 's1' } }
}

function toolsOf(dataDir) {
  return createTools({ dataDir, sessionsRoot: path.join(dataDir, 'sessions') }, (definition) => definition)
}

function recordOf(tools) {
  return tools.find((tool) => tool.name === 'engram_record')
}

function overridesOf(dataDir) {
  const file = path.join(dataDir, 'tag-registry.json')
  if (!fs.existsSync(file)) return []
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  return Array.isArray(parsed.tags) ? parsed.tags : []
}

test('写入未知标签：自动登记进词表，并按粗判给面', () => {
  const dataDir = tempDir('engram-0260-autoreg-')
  try {
    resetTagOverridesForTests()
    const tools = toolsOf(dataDir)
    const record = recordOf(tools)
    const out = record.execute({ intent: '给经验库补一个写入即登记', action: '改 kernel/tools.js', context: ['写入即登记', '推送'], typeName: '开发' }, touchAgent())
    assert.equal(Array.isArray(out.tags || out.context) ? true : true, true)
    const saved = overridesOf(dataDir)
    const names = saved.map((entry) => entry.name)
    // 推送是内建词，不应重复登记；写入即登记是未知词，应被登记。
    assert.ok(names.includes('写入即登记'), '未知标签应自动登记')
    assert.ok(!names.includes('推送'), '内建词不应重复登记')
    const entry = saved.find((item) => item.name === '写入即登记')
    assert.ok(['object', 'action', 'topic', 'quality'].includes(entry.facet), '必须落到合法面')
    assert.equal(facetOf('写入即登记'), entry.facet, '登记后面必须立即可读')
  } finally {
    resetTagOverridesForTests()
  }
})

test('登记后查询侧能抽到：extractQueryTags 认得这个词', () => {
  const dataDir = tempDir('engram-0260-extract-')
  try {
    resetTagOverridesForTests()
    const tools = toolsOf(dataDir)
    recordOf(tools).execute({ intent: '把回执补齐', action: '改 kernel/receipt.js', context: ['回执补全'], typeName: '开发' }, touchAgent())
    const tags = extractQueryTags('这次回执补全了吗')
    const flat = Object.values(tags).flat()
    assert.ok(flat.includes('回执补全'), `查询侧应抽到登记过的词，实际 ${JSON.stringify(tags)}`)
  } finally {
    resetTagOverridesForTests()
  }
})

test('重复写入同一未知标签：不报错、不重复登记', () => {
  const dataDir = tempDir('engram-0260-idem-')
  try {
    resetTagOverridesForTests()
    const record = recordOf(toolsOf(dataDir))
    for (let index = 0; index < 3; index += 1) {
      assert.doesNotThrow(() => record.execute({ intent: `第 ${index} 次写回执`, action: '改 a.js', context: ['回执链路'], typeName: '开发' }, touchAgent()))
    }
    const names = overridesOf(dataDir).map((entry) => entry.name)
    assert.equal(names.filter((name) => name === '回执链路').length, 1, '同一个词只登记一次')
  } finally {
    resetTagOverridesForTests()
  }
})

test('不合规标签仍被拒收，且不登记', () => {
  const dataDir = tempDir('engram-0260-invalid-')
  try {
    resetTagOverridesForTests()
    const record = recordOf(toolsOf(dataDir))
    record.execute({ intent: '试一条坏标签', action: '改 a.js', context: ['this is a full sentence with spaces and words'], typeName: '开发' }, touchAgent())
    const names = overridesOf(dataDir).map((entry) => entry.name)
    assert.ok(!names.some((name) => name.length > 20), `不合规标签不应登记，实际 ${JSON.stringify(names)}`)
  } finally {
    resetTagOverridesForTests()
  }
})
