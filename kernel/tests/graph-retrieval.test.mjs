/**
 * P4 图检索（计划书 §5）：锚定、一阶扩展、E_cross 下钻、k=10、β 因子与空查询。
 * Run: node kernel/tests/graph-retrieval.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { openGraphStore } from '../graph/graph-store.js'
import { retrieveGraph, tokenizeGraphText } from '../retrieval-graph/retriever.js'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-graph-retrieval-'))
}

function buildGraph() {
  const root = tempRoot()
  const graph = openGraphStore({ root })
  const theme = graph.putNode({
    granularity: 'theme',
    kind: 'theme',
    title: '部署 发布 流程',
    cSum: '部署前测试，部署后回滚',
  })
  const atomic = graph.putNode({
    granularity: 'atomic',
    kind: 'event',
    statement: '部署前先运行完整测试',
  })
  const rollback = graph.putNode({
    granularity: 'atomic',
    kind: 'event',
    statement: '部署失败要立即回滚',
  })
  graph.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: atomic.nodeId }, role: 'theme', confidence: 0.9 })
  graph.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: rollback.nodeId }, role: 'theme', confidence: 0.9 })
  const crossTheme = graph.putNode({
    granularity: 'theme',
    kind: 'theme',
    title: '发布 审批',
    cSum: '发布前需要审批',
  })
  const approval = graph.putNode({
    granularity: 'atomic',
    kind: 'event',
    statement: '发布审批由负责人确认',
  })
  graph.linkPointer({ from: crossTheme.nodeId, to: { kind: 'node', id: approval.nodeId }, role: 'theme', confidence: 0.8 })
  graph.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: crossTheme.nodeId }, role: 'cross', confidence: 0.6 })
  return { root, graph, ids: { theme: theme.nodeId, atomic: atomic.nodeId, rollback: rollback.nodeId, crossTheme: crossTheme.nodeId, approval: approval.nodeId } }
}

test('中文二元组切词：避免长句整串误命中', () => {
  const tokens = tokenizeGraphText('部署前运行测试')
  assert.equal(tokens.has('部署'), true)
  assert.equal(tokens.has('测试'), true)
  assert.equal(tokens.has('部署前运行测试'), false)
})

test('锚定与一阶扩展：原子直锚 + 主题出边展开，cross 下钻到邻主题的原子', () => {
  const { root, graph, ids } = buildGraph()
  try {
    const result = retrieveGraph({ graph, query: '部署', now: Date.now() })
    assert.ok(result.candidates.length >= 3, JSON.stringify(result.candidates.map((item) => item.nodeId)))
    const direct = result.candidates.find((item) => item.nodeId === ids.atomic)
    assert.ok(direct, 'anchored atomic missing')
    assert.equal(direct.depth, 0)
    assert.equal(direct.via, 'atomic')
    const cross = result.candidates.find((item) => item.nodeId === ids.approval)
    assert.ok(cross, 'cross-drilled approval missing')
    assert.equal(cross.via, 'cross')
    assert.ok(cross.depth >= 2)
    assert.ok(cross.score > 0)
    assert.equal(result.stats.beta.time, 1.4)
  } finally {
    graph.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('k=10 上限：锚定原子多于 10 条时只回 10 条', () => {
  const root = tempRoot()
  const graph = openGraphStore({ root })
  try {
    for (let index = 0; index < 15; index += 1) {
      graph.putNode({ granularity: 'atomic', kind: 'event', statement: '部署 测试 条目 ' + index })
    }
    const result = retrieveGraph({ graph, query: '部署 测试', now: Date.now() })
    assert.equal(result.candidates.length, 10)
    assert.equal(result.stats.returned, 10)
  } finally {
    graph.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('β 置信度因子：低置信边在回执里保留 confFactor', () => {
  const root = tempRoot()
  const graph = openGraphStore({ root })
  try {
    const theme = graph.putNode({ granularity: 'theme', kind: 'theme', title: '部署 流程' })
    const node = graph.putNode({ granularity: 'atomic', kind: 'event', statement: '检查 步骤' })
    graph.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: node.nodeId }, role: 'theme', confidence: 0.5 })
    const result = retrieveGraph({ graph, query: '部署', now: Date.now() })
    const hit = result.candidates.find((item) => item.nodeId === node.nodeId)
    assert.ok(hit)
    assert.equal(hit.confFactor, 0.5)
    assert.equal(hit.roleFactor, 1)
  } finally {
    graph.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('空查询/空图：返回空候选而不是抛错', () => {
  const root = tempRoot()
  const graph = openGraphStore({ root })
  try {
    assert.equal(retrieveGraph({ graph, query: '   ', now: Date.now() }).candidates.length, 0)
    assert.equal(retrieveGraph({ graph, query: '部署', now: Date.now() }).candidates.length, 0)
  } finally {
    graph.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
