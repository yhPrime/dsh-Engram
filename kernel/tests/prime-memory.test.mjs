/**
 * 元忆（prime-memory）导入：frontmatter 解析、幂等、按内容版本化、四件套覆盖率。
 * Run: node kernel/tests/prime-memory.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { openEventLog } from '../event/event-log.js'
import { openGraphStore } from '../graph/graph-store.js'
import { parseMemory, scanPrimeMemories, importPrimeMemories, verifyPrimeImport } from '../migrate/prime-memory.js'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-prime-'))
}

function memoryText(id, name, body, hash) {
  return [
    '---',
    'name: ' + name,
    'type: work_fact',
    'priority: 80',
    'createdAt: 2026-12-01T10:00:00.000Z',
    'updatedAt: 2026-12-02T10:00:00.000Z',
    'usageScenario: [部署, 排障]',
    'extKey: prime-memory:' + id,
    'id: ' + id,
    'hash: ' + hash,
    '---',
    '',
    body,
    '',
  ].join('\n')
}

function writeSource(root) {
  const dir = path.join(root, 'memories', 'work_fact')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '记忆甲.memory.md'), memoryText('mem_a1', '记忆甲', '正文甲：部署前先干跑，再写盘。', 'h1'), 'utf8')
  fs.writeFileSync(path.join(dir, '记忆乙.memory.md'), memoryText('mem_b2', '记忆乙', '正文乙：计数只认系统回读。', 'h2'), 'utf8')
  fs.writeFileSync(path.join(dir, '旧版本.memory.md.disable'), memoryText('mem_c3', '旧版本', '正文丙：这条已被取代。', 'h3'), 'utf8')
  return path.join(root, 'memories')
}

test('解析 frontmatter：字段、数组、正文', () => {
  const parsed = parseMemory(memoryText('mem_a1', '记忆甲', '正文甲', 'h1'))
  assert.equal(parsed.fields.name, '记忆甲')
  assert.equal(parsed.fields.id, 'mem_a1')
  assert.deepEqual(parsed.fields.usageScenario, ['部署', '排障'])
  assert.equal(parsed.body, '正文甲')
  assert.deepEqual(parsed.warnings, [])

  const bare = parseMemory('没有 frontmatter 的正文')
  assert.equal(bare.body, '没有 frontmatter 的正文')
  assert.equal(bare.warnings.length, 1)
})

test('导入：默认跳过 disable；覆盖率 100%；重跑零增量；改正文只加一版', () => {
  const root = tempRoot()
  const dataDir = path.join(root, 'exp')
  try {
    const sourceDir = writeSource(root)
    const scan = scanPrimeMemories({ sourceDir })
    assert.equal(scan.memories.length, 2)
    assert.equal(scan.skipped.length, 1)
    assert.equal(scan.skipped[0].reason, 'disabled')
    assert.equal(scan.counts.byType.work_fact, 2)

    const dry = importPrimeMemories({ dataDir, sourceDir, scan })
    assert.equal(dry.applied, false)
    assert.equal(dry.memories, 2)
    assert.equal(dry.gamExists, false)
    assert.equal(fs.existsSync(dataDir), false)

    const first = importPrimeMemories({ dataDir, sourceDir, scan, apply: true })
    assert.equal(first.ok, true, JSON.stringify(first.warnings))
    assert.equal(first.eventsAppended, 2)
    assert.equal(first.pagesCreated, 2)
    assert.equal(first.atomicNodesCreated, 2)
    assert.equal(first.themeNodesCreated, 1)
    assert.equal(first.edgesCreated, 6)
    assert.equal(first.graph.atomics, 2)
    assert.equal(first.graph.themes, 1)

    const coverage = verifyPrimeImport({ dataDir, sourceDir })
    assert.equal(coverage.ok, true, JSON.stringify(coverage.missing))
    assert.equal(coverage.coverage, 1)
    assert.equal(coverage.memories, 2)

    const second = importPrimeMemories({ dataDir, sourceDir, scan: scanPrimeMemories({ sourceDir }), apply: true })
    assert.equal(second.alreadyImported, 2)
    assert.equal(second.eventsAppended, 0)
    assert.equal(second.atomicNodesCreated, 0)
    assert.equal(second.edgesCreated, 0)
    assert.equal(second.themeNodesCreated, 0)

    const file = path.join(sourceDir, 'work_fact', '记忆甲.memory.md')
    fs.writeFileSync(file, memoryText('mem_a1', '记忆甲', '正文甲：部署前先干跑，再写盘；改后版本。', 'h1b'), 'utf8')
    const third = importPrimeMemories({ dataDir, sourceDir, scan: scanPrimeMemories({ sourceDir }), apply: true })
    assert.equal(third.alreadyImported, 1)
    assert.equal(third.eventsAppended, 1)
    assert.equal(third.atomicNodesCreated, 1)
    assert.equal(third.themeNodesCreated, 0)
    assert.equal(third.pagesCreated, 1)
    assert.equal(third.graph.atomics, 3)
    assert.equal(third.graph.themes, 1)

    const gamRoot = path.join(dataDir, 'gam')
    const events = openEventLog({ root: gamRoot, lock: false })
    const graph = openGraphStore({ root: gamRoot, lock: false })
    try {
      const rows = events.readAll().filter((event) => event.kind === 'record')
      assert.equal(rows.length, 3)
      for (const event of rows) {
        assert.equal(event.source.kind, 'import')
        assert.ok(event.payload.primeMemoryId)
        assert.ok(event.payload.pageId)
      }
      const nodes = graph.listNodes({ granularity: 'atomic', limit: 100 }).items
      assert.equal(nodes.length, 3)
      assert.ok(nodes.every((node) => node.attributes.primeImport === true))
      assert.ok(nodes.every((node) => node.attributes.primeType === 'work_fact'))
      assert.equal(nodes.filter((node) => node.attributes.primeMemoryId === 'mem_a1').length, 2)
      assert.ok(graph.verify().ok)
    } finally {
      graph.close()
      events.close()
    }

    const all = scanPrimeMemories({ sourceDir, includeDisabled: true })
    assert.equal(all.memories.length, 3)
    assert.equal(all.memories.filter((item) => item.disabled === true).length, 1)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
