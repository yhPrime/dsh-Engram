/**
 * 0.44 工作台与关系图收纳：概览三块、存储结构搬迁、关系图浮层合并的回归锁。
 *
 * 这一期的改动都是「删除/搬迁」性质的，最容易被后续迭代无意识回退
 * （比如有人为了显示版本号又把「存储结构」搬回首页）。因此用源码级断言守住位置约束。
 *
 * Run: node ui/tests/ui-shell-044.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const source = fs.readFileSync(path.join(root, '..', 'client.js'), 'utf8')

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
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

// ---- 1. 概览三块 ----

check('概览按「要不等我动手」排序：待我处理 → 库况 → 快捷动作', () => {
  const at = (label) => source.indexOf(`'${label}'`)
  const todo = at('待我处理')
  const health = at('库况')
  const quick = at('快捷动作')
  assert.ok(todo > 0 && health > 0 && quick > 0, '三块标题都应存在')
  assert.ok(todo < health && health < quick, '三块的先后顺序被改动了')
})

check('概览不再渲染存储结构与冷档折叠块', () => {
  const start = source.indexOf('function Overview(props)')
  assert.ok(start > 0, '找不到 Overview')
  // 截到下一个顶层函数（skills 页）之前，只看概览体内。
  const end = source.indexOf('function Skills(', start)
  const body = source.slice(start, end > start ? end : start + 12000)
  for (const banned of ['eng-storage-grid', 'family-flat', 'storageCell', 'coldOpen', '安全阀未触发']) {
    assert.equal(body.includes(banned), false, `概览体内不该再出现「${banned}」`)
  }
})

check('概览的「待我处理」只剩到期复核', () => {
  const start = source.indexOf('function Overview(props)')
  const body = source.slice(start, source.indexOf('function Skills(', start))
  assert.ok(!body.includes('PendingBackfill'), '待判定列表应已移除')
  assert.ok(body.includes('ReviewDuePanel'), '到期复核列表丢了')
  assert.ok(body.includes("request('/experiences?due=1"), '到期复核没有自己的数据源')
})

// ---- 2. 存储结构搬到设置 ----

check('存储结构卡落在 设置 → 维护，且文案换成人话', () => {
  const maintenance = source.indexOf("section === 'maintenance'")
  assert.ok(maintenance > 0, '找不到维护分区')
  const body = source.slice(maintenance, maintenance + 4000)
  assert.ok(body.includes('存储结构'), '维护分区没有存储结构卡')
  assert.ok(body.includes('eng-storage-grid'), '存储结构的三格布局丢了')
  assert.ok(body.includes('清单'), 'manifest 应改叫「清单」')
  assert.ok(body.includes('排查'), '缺少一句「平时不用看」的说明')
})

check('版本号只在设置里出现，不再挂顶栏', () => {
  const consoleStart = source.indexOf('function Console(')
  const consoleBody = source.slice(consoleStart, source.indexOf('function Settings(', consoleStart))
  assert.equal(/v\$\{state\.version\}/u.test(consoleBody), false, '顶栏还在显示版本号')
  // 0.52 B-17：设置页把「版本」拆成运行中/已装两行，仍必须留在设置里。
  assert.ok(source.includes("'运行中版本'"), '设置里应保留运行中版本一行')
  assert.ok(source.includes("'已装版本'"), '设置里应保留已装版本一行')
})

// ---- 3. 关系图浮层收纳 ----

check('右下的 note 与 detail 合成一张卡（不再是两个各自绝对定位的浮层）', () => {
  assert.ok(source.includes('selection === null ? noteRow : h(\'div\', { className: \'eng-graph-detail\' }'), '底部应只有一个浮层：无选中显示提示，有选中展开详情')
  assert.ok(source.includes('eng-graph-detail-note'), '命中提示没有降级成详情卡里的一行')
  const nested = /\.eng-graph-detail-note \.eng-graph-note \{[^}]*position: static/u
  assert.ok(nested.test(source), '嵌进详情卡的 .eng-graph-note 必须是静态流，否则会叠在卡片外面')
})

check('详情卡带「查看记忆预览」，且由 Console 注入跳转', () => {
  assert.ok(source.includes("'查看记忆预览'"), '详情卡缺少查看记忆的入口')
  assert.ok(/h\(Graph, \{ onOpen:/.test(source), 'Console 没把 onOpen 传给关系图')
})

check('搜索条只在抽屉里，不再自带绝对定位', () => {
  assert.equal(/\.eng-graph-search \{[^}]*position: absolute/u.test(source), false, '搜索条仍是绝对定位')
  assert.equal(source.includes('.eng-graph-drawer .eng-graph-search'), false, '不该再靠后代规则去覆盖绝对定位')
  assert.ok(source.includes('function Graph(props)'), 'Graph 应能接收 props（onOpen）')
})

check('抽屉默认收起', () => {
  assert.ok(/const \[panelOpen, setPanelOpen\] = useState\(false\)/u.test(source), '抽屉应默认收起')
})

// ---- 4. 死代码与 token 纪律 ----

check('没有使用者的浮层样式已删除（配色胶囊 / 独立图例）', () => {
  assert.equal(/\.eng-graph-pill/u.test(source), false, '.eng-graph-pill 没有使用者，应已删除')
  assert.equal(/\.eng-graph-legend \{/u.test(source), false, '.eng-graph-legend 独立浮层已删除（保留 -inline）')
  assert.ok(/\.eng-graph-legend-inline \{/u.test(source), '.eng-graph-legend-inline 还在用，不能删')
})

check('层级 token 没有留下空档（--eng-z-panel 随搜索条一起去掉）', () => {
  assert.equal(source.includes('--eng-z-panel'), false, '--eng-z-panel 已无使用者')
  assert.equal(/z-index:\s*(?!var\()[\w-]+/u.test(source), false, '仍有裸 z-index')
})

check('画布四边距走间距 token', () => {
  const cssStart = source.indexOf('const PANEL_CSS')
  const css = source.slice(cssStart, source.indexOf('function ensureStyles', cssStart))
  assert.equal(/\.eng-graph-(detail|note|drawer|drawer-toggle|error) \{[^}]*?(top|right|bottom|left):\s*14px/u.test(css), false, '画布浮层还在用 14px 硬编码')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
