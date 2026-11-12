/**
 * 关系图 P0 静态守卫：删除布局主题、位置 tween、边批处理、LOD、悬停标签。
 * Run: node ui/tests/graph.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
const client = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
const shell = fs.readFileSync(path.join(root, 'ui', 'shell.js'), 'utf8')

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

check('7 个布局主题已删除（client + settings spec）', () => {
  assert.equal(client.includes('GRAPH_THEMES'), false, 'client.js 还留着 GRAPH_THEMES')
  assert.equal(client.includes('ui.graphTheme'), false, 'client.js 还在读 ui.graphTheme')
  assert.equal(shell.includes("key: 'graphTheme'"), false, '设置 spec 还留着 graphTheme')
})

check('sync 更新已有节点目标位置，draw 做 tween', () => {
  assert.ok(client.includes('existing.targetX = shape.x'), '已有节点没有目标 X')
  assert.ok(client.includes('entry.x += (entry.targetX - entry.x)'), 'draw 没有位置 tween')
  assert.ok(client.includes('targetX: shape.x'), '新节点没有初始 targetX')
})

check('边不再每帧排序 / 不再逐边建渐变', () => {
  assert.equal(client.includes('[...store.edges.entries()].sort'), false, '边还在每帧排序')
  assert.equal(client.includes('createLinearGradient'), false, '还有逐边线性渐变')
  assert.ok(client.includes('const edgeList = store.edges'), '边没有改成直接遍历 Map')
  assert.ok(client.includes('bloom && bright'), '阴影没有只留给焦点边')
})

check('远景 LOD + 屏幕裁剪', () => {
  assert.ok(client.includes('screenRadius <= 1.1'), '没有远景 LOD 分支')
  assert.ok(client.includes('entry.screenX < -60'), '没有屏幕外裁剪')
})

check('选中/悬停标签与开发统计存在', () => {
  assert.ok(client.includes('store.selected, store.hovered'), '没有画选中/悬停标签')
  assert.ok(client.includes('window.__engGraph'), '没有 __engGraph 统计')
})

check('节点形状函数只保留默认外观', () => {
  assert.ok(client.includes('function drawGraphShape(ctx, radius)'), '形状函数签名没收敛')
  assert.equal(client.includes("theme === 'knowledge'"), false, '还留着 knowledge 形状分支')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed > 0 ? 1 : 0
