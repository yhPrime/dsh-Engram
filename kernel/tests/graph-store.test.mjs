/**
 * 图存储骨架单测（P1）：双粒度节点、版本、幂等、跨层指针、重开持久化、篡改检出。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { openGraphStore } from '../graph/graph-store.js'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-graph-test-'))
}

test('theme / atomic 双粒度节点与校验', () => {
  const root = tempRoot()
  const store = openGraphStore({ root })
  try {
    const theme = store.putNode({ granularity: 'theme', title: '项目工作台', cSum: '关于工作台的项目主题', idempotencyKey: 't1' })
    const atomic = store.putNode({ granularity: 'atomic', kind: 'promise', statement: '用户要求下次先给数字再给结论', idempotencyKey: 'a1' })
    assert.equal(theme.created, true)
    assert.equal(atomic.created, true)
    assert.match(theme.nodeId, /^node_[0-9a-f]{32}$/)
    assert.equal(store.listNodes({ granularity: 'theme' }).total, 1)
    assert.equal(store.listNodes({ granularity: 'atomic' }).total, 1)
    assert.equal(store.getNode(theme.nodeId).cSum, '关于工作台的项目主题')
    assert.throws(() => store.putNode({ granularity: 'theme', statement: 'x' }), /title/)
    assert.throws(() => store.putNode({ granularity: 'atomic', title: 'x' }), /statement/)
    assert.throws(() => store.putNode({ granularity: 'blob', title: 'x' }), /granularity/)
  } finally {
    store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('同 idempotencyKey 幂等，不追加版本', () => {
  const root = tempRoot()
  const store = openGraphStore({ root })
  try {
    const first = store.putNode({ granularity: 'atomic', statement: '同一条事实', idempotencyKey: 'same' })
    const second = store.putNode({ granularity: 'atomic', statement: '同一条事实', idempotencyKey: 'same' })
    assert.equal(first.created, true)
    assert.equal(second.created, false)
    assert.equal(second.idempotent, true)
    assert.equal(second.version, 1)
    assert.equal(store.nodeHistory(first.nodeId).length, 1)
    assert.throws(() => store.putNode({ granularity: 'atomic', statement: '内容变了', idempotencyKey: 'same' }), /idempotencyKey/i)
  } finally {
    store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('显式 nodeId 更新递增版本，历史保留', () => {
  const root = tempRoot()
  const store = openGraphStore({ root })
  try {
    const first = store.putNode({ granularity: 'atomic', statement: '旧结论', idempotencyKey: 'k1' })
    const updated = store.putNode({ nodeId: first.nodeId, granularity: 'atomic', statement: '新结论', idempotencyKey: 'k2' })
    assert.equal(updated.version, 2)
    assert.equal(store.getNode(first.nodeId).statement, '新结论')
    assert.equal(store.nodeHistory(first.nodeId).length, 2)
  } finally {
    store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('跨层指针：节点/事件/页解析、去重、未解析保留', () => {
  const root = tempRoot()
  const store = openGraphStore({ root, resolveRef: (ref) => ref.kind === 'event' && ref.id === 'ev_ok' })
  try {
    const theme = store.putNode({ granularity: 'theme', title: '主题', idempotencyKey: 'th' })
    const child = store.putNode({ granularity: 'atomic', statement: '事实', idempotencyKey: 'ch' })
    const toNode = store.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: child.nodeId }, role: 'theme' })
    const toEvent = store.linkPointer({ from: child.nodeId, to: { kind: 'event', id: 'ev_ok' }, role: 'source', confidence: 0.9 })
    const toPage = store.linkPointer({ from: child.nodeId, to: { kind: 'page', id: 'page_abc' }, role: 'source' })
    assert.equal(toNode.resolved, true)
    assert.equal(toEvent.resolved, true)
    assert.equal(toPage.resolved, false)
    const duplicate = store.linkPointer({ from: child.nodeId, to: { kind: 'event', id: 'ev_ok' }, role: 'source' })
    assert.equal(duplicate.created, false)
    assert.equal(store.outgoing(child.nodeId).length, 2)
    assert.equal(store.incoming(child.nodeId).length, 1)
    assert.equal(store.unresolved().length, 1)
    assert.throws(() => store.linkPointer({ from: 'node_missing', to: { kind: 'node', id: child.nodeId }, role: 'theme' }), /does not exist/)
    assert.throws(() => store.linkPointer({ from: theme.nodeId, to: { kind: 'event', id: 'ev_x' }, role: 'bogus' }), /role/)
  } finally {
    store.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('重开持久化：不重、不丢', () => {
  const root = tempRoot()
  let nodeId = ''
  {
    const store = openGraphStore({ root })
    const created = store.putNode({ granularity: 'atomic', statement: '重启前', idempotencyKey: 'persist' })
    nodeId = created.nodeId
    store.linkPointer({ from: nodeId, to: { kind: 'node', id: nodeId }, role: 'mention' })
    store.close()
  }
  {
    const store = openGraphStore({ root })
    assert.equal(store.stats().nodes, 1)
    assert.equal(store.getNode(nodeId).statement, '重启前')
    const again = store.putNode({ granularity: 'atomic', statement: '重启前', idempotencyKey: 'persist' })
    assert.equal(again.created, false)
    assert.equal(store.stats().nodes, 1)
    store.close()
  }
  fs.rmSync(root, { recursive: true, force: true })
})

test('verify：正常通过，篡改节点行被检出', () => {
  const root = tempRoot()
  const store = openGraphStore({ root })
  store.putNode({ granularity: 'atomic', statement: '可验证', idempotencyKey: 'v1' })
  assert.equal(store.verify().ok, true)
  store.close()
  const file = path.join(root, 'graph', 'nodes.jsonl')
  const rows = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
  const record = JSON.parse(rows[0])
  record.node.statement = '被篡改'
  rows[0] = JSON.stringify(record)
  fs.writeFileSync(file, rows.join('\n') + '\n')
  const reopened = openGraphStore({ root })
  const report = reopened.verify()
  assert.equal(report.ok, false)
  assert.ok(report.errors.some((item) => /hash mismatch/.test(item.reason)))
  reopened.close()
  fs.rmSync(root, { recursive: true, force: true })
})
