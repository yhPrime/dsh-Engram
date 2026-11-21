/**
 * 0.43 外壳与控件统一：Segmented / PageHeader 的行为契约 + token 收口回归。
 *
 * 为什么单独一个文件：0.43 把「同一个交互四种外观」收成一个组件，
 * 又把 z-index / 遮罩色 / 固定高度收进 token。这两件事都容易在后续迭代里悄悄退回，
 * 所以这里既测组件输出，也对样式做静态断言。
 *
 * Run: node ui/tests/ui-shell-043.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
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

const React = {
  createElement(type, props, ...children) { return { type, props: props || {}, children } },
  Component: class { constructor(props) { this.props = props; this.state = {} } },
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
  useEffect() {},
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() },
  useRef(value) { return { current: value } },
}

let moduleConfig = null
const sandbox = {
  window: { __ModuleLoader__: { load(value) { moduleConfig = value } }, addEventListener() {}, removeEventListener() {} },
  document: { baseURI: 'http://127.0.0.1:1/' },
  fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: {} }) }),
  URL,
  URLSearchParams,
  console,
  setTimeout,
  clearTimeout,
}
vm.createContext(sandbox)
new vm.Script(source, { filename: 'client.js' }).runInContext(sandbox)
const module = moduleConfig.factory((name) => {
  if (name === 'react') return React
  if (name === 'deepseek-ai/dsh-client-ui-primitives' || name === '@deepseek-ai/dsh-client-ui-primitives') return { IconChecklistOutlineRegular: (props) => ({ type: 'primitives-icon', props }) }
  throw new Error(`unexpected require: ${name}`)
})

const Segmented = module.Segmented
const PageHeader = module.PageHeader

const ITEMS = [
  { key: 'a', label: '甲' },
  { key: 'b', label: '乙', count: 3 },
  { key: 'c', label: '丙' },
]

/** 桩不写 props.children，统一拍平 children 再找元素。 */
function flatten(children) {
  const out = []
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node !== null && typeof node === 'object') out.push(node)
  }
  walk(children)
  return out
}

function render(props) {
  const tree = Segmented(props)
  const buttons = flatten(tree ? tree.children : []).filter((node) => node.type === 'button')
  return { tree, buttons }
}

// ---- 1. 三种语义 ----

check('tabs 语义：role=tablist + role=tab + aria-selected', () => {
  const { tree, buttons } = render({ items: ITEMS, value: 'b', onChange() {}, semantic: 'tabs', ariaLabel: '视图' })
  assert.equal(tree.props.role, 'tablist')
  assert.equal(tree.props['aria-label'], '视图', 'tablist 需要可访问名')
  assert.equal(buttons.length, 3)
  assert.deepEqual(buttons.map((b) => b.props.role), ['tab', 'tab', 'tab'])
  assert.deepEqual(buttons.map((b) => b.props['aria-selected']), ['false', 'true', 'false'])
})

check('nav 语义：<nav> + aria-current="page"（不冒充 tablist）', () => {
  const tree = Segmented({ items: ITEMS, value: 'a', onChange() {}, semantic: 'nav', ariaLabel: '设置分区' })
  assert.equal(tree.type, 'nav', '页内导航要用 nav 元素')
  assert.equal(tree.props.role, undefined, 'nav 语义不该再挂 tablist')
  const buttons = flatten(tree.children).filter((node) => node.type === 'button')
  assert.deepEqual(buttons.map((b) => b.props['aria-current']), ['page', undefined, undefined])
  assert.deepEqual(buttons.map((b) => b.props['aria-selected']), [undefined, undefined, undefined])
})

check('filter 语义：role=group + aria-pressed（可与其他筛选叠加）', () => {
  const tree = Segmented({ items: ITEMS, value: 'c', onChange() {}, semantic: 'filter', ariaLabel: '筛选' })
  assert.equal(tree.props.role, 'group')
  const buttons = flatten(tree.children).filter((node) => node.type === 'button')
  assert.deepEqual(buttons.map((b) => b.props['aria-pressed']), ['false', 'false', 'true'])
})

// ---- 2. 焦点与键盘 ----

check('roving tabindex：只有当前项进 Tab 序列', () => {
  const { buttons } = render({ items: ITEMS, value: 'b', onChange() {} })
  assert.deepEqual(buttons.map((b) => b.props.tabIndex), [-1, 0, -1])
})

check('value 不在 items 里时，第一项兜底可聚焦（不会整组失焦）', () => {
  const { buttons } = render({ items: ITEMS, value: 'zzz', onChange() {} })
  assert.equal(buttons.filter((b) => b.props.tabIndex === 0).length, 1)
  assert.equal(buttons[0].props.tabIndex, 0)
})

check('方向键只移动焦点、不触发切换（selection by activation）', () => {
  const changes = []
  const tree = Segmented({ items: ITEMS, value: 'a', onChange: (key) => changes.push(key) })
  const focused = []
  const buttons = ITEMS.map(() => ({ tagName: 'BUTTON', focus() { focused.push(this) } }))
  const host = { children: buttons }
  const press = (key, index) => {
    let prevented = false
    tree.props.onKeyDown({ key, currentTarget: host, target: buttons[index], preventDefault() { prevented = true } })
    return prevented
  }
  press('ArrowRight', 0)
  assert.equal(focused[0], buttons[1], '→ 应把焦点移到下一项')
  press('ArrowLeft', 0)
  assert.equal(focused[1], buttons[2], '← 从第一项应回绕到最后一项')
  press('Home', 2)
  assert.equal(focused[2], buttons[0], 'Home 应回到第一项')
  press('End', 0)
  assert.equal(focused[3], buttons[2], 'End 应到末项')
  assert.deepEqual(changes, [], '方向键不该触发 onChange')
})

check('其它按键不拦截默认行为', () => {
  const tree = Segmented({ items: ITEMS, value: 'a', onChange() {} })
  const prevented = tree.props.onKeyDown({ key: 'Tab', currentTarget: { children: [] }, target: null, preventDefault() { throw new Error('不该 preventDefault') } })
  assert.equal(prevented, undefined)
})

check('点击才切换', () => {
  const changes = []
  const { buttons } = render({ items: ITEMS, value: 'a', onChange: (key) => changes.push(key) })
  buttons[2].props.onClick()
  assert.deepEqual(changes, ['c'])
})

// ---- 3. 边界 ----

check('空 items 返回 null（调用方不必先判空）', () => {
  assert.equal(Segmented({ items: [], value: 'a', onChange() {} }), null)
  assert.equal(Segmented({ value: 'a' }), null)
})

check('两档密度：默认 chip，显式 tab；数量徽标单独一格', () => {
  assert.equal(Segmented({ items: ITEMS, value: 'a', onChange() {} }).props['data-size'], 'chip')
  assert.equal(Segmented({ items: ITEMS, value: 'a', onChange() {}, size: 'tab' }).props['data-size'], 'tab')
  const { buttons } = render({ items: ITEMS, value: 'a', onChange() {} })
  assert.equal(flatten(buttons[1].children).length, 2, '带 count 的项应有标签 + 计数两个节点')
  assert.equal(flatten(buttons[0].children).length, 1, '不带 count 的项只有标签')
})

// ---- 4. PageHeader ----

check('PageHeader：标题 + 说明 + 主操作，三者各就各位', () => {
  const actions = [React.createElement('button', { key: 'r' }, '刷新')]
  const tree = PageHeader({ title: '首页', desc: '今天要处理什么', actions })
  const text = flatten(tree.children)
  assert.equal(text[0].props.className, 'eng-page-head-text', '左侧应是标题块')
  assert.equal(text[1].props.className, 'eng-page-head-actions', '右侧应是操作区')
  const titleNode = flatten(text[0].children)[0]
  assert.equal(titleNode.type, 'h1')
  assert.equal(titleNode.children[0], '首页')
  const descNode = flatten(text[0].children)[1]
  assert.equal(descNode.children[0], '今天要处理什么')
})

check('PageHeader：没有说明/没有操作时不留空壳', () => {
  const bare = PageHeader({ title: '技能' })
  const nodes = flatten(bare.children)
  assert.equal(nodes.length, 1, '没有 actions 时只有标题块')
  assert.equal(flatten(nodes[0].children).length, 1, '没有 desc 时只剩标题')
})

// ---- 5. 落地检查（静态）----

check('四处旧外观已收敛：eng-tabs 规则与 eng-view-bar .eng-chip 都不在了', () => {
  assert.equal(/\.eng-tabs\s*\{/u.test(source), false, '.eng-tabs 规则应已删除')
  assert.equal(/\.eng-tab\s*\{/u.test(source), false, '.eng-tab 规则应已删除')
  assert.equal(/\.eng-view-bar \.eng-chip/u.test(source), false, '视图条不再依赖 eng-chip')
  assert.ok(/\.eng-seg-btn\s*\{/u.test(source), '缺少统一控件样式')
  assert.ok(/\.eng-seg\[data-size="tab"\]/u.test(source), '缺少 tab 密度')
})

check('样式里不再出现裸 z-index 数值（只能走 --eng-z-*）', () => {
  const bare = source.match(/z-index:\s*(?!var\()[\w-]+/gu) || []
  assert.deepEqual(bare, [], `发现裸 z-index：${bare.join(', ')}`)
  assert.ok(source.includes('--eng-z-modal: 60'), '缺少模态层级 token')
})

check('遮罩与浮层固定色已进 token', () => {
  assert.ok(source.includes('--eng-scrim: rgba(0, 0, 0, .34)'), '缺少 --eng-scrim')
  assert.equal(/background:\s*rgba\(0,\s*0,\s*0,\s*\.34\)/u.test(source), false, '仍有裸遮罩色')
  // 0.44 D7：配色胶囊（.eng-graph-pill）没有任何使用者，是和抽屉抢位置的死样式，
  // 连同它那三个固定色 token 一起删掉了。这条守着它别回来。
  assert.equal(/\.eng-graph-pill/u.test(source), false, '配色胶囊是死样式，应已删除')
  assert.equal(source.includes('--eng-on-palette'), false, '配色胶囊已删，不该再留它的 token')
})

check('选中态不只靠颜色：chip 有边框、tab 有下划线，且都有 forced-colors 兜底', () => {
  assert.ok(/\.eng-seg-btn\[data-active="true"\]\s*\{[^}]*border-color:\s*var\(--eng-accent\)/u.test(source), 'chip 选中态需要边框（不能只靠底色）')
  assert.ok(/\.eng-seg\[data-size="tab"\][^{]*\[data-active="true"\]::after\s*\{[^}]*border-block-end/u.test(source), 'tab 选中态需要下划线，且用 border 不用 box-shadow')
  assert.ok(source.includes('@media (forced-colors: active)'), '缺少 forced-colors 兜底')
})

check('断点双轨有注释说明，不会被当成重复删掉', () => {
  assert.ok(source.includes('为什么同一个断点写两遍'), '断点区缺少双轨说明')
  assert.ok(source.includes('不要「去重」掉其中一条'), '断点区缺少「别去重」的提示')
})

check('各页确实用上了统一控件', () => {
  for (const anchor of [
    "h(Segmented, { items: tabItems",                        // 经验详情分区
    'semantic: \'nav\',',                                    // 设置二级
    "ariaLabel: '关系图节点筛选'",                            // 关系图筛选
    'h(Segmented, {',                                        // Console 视图条
  ]) {
    assert.ok(source.includes(anchor), `没找到落地位置：${anchor}`)
  }
  assert.ok(source.includes('EXPERIENCE_VIEWS'), '视图项应集中在 85-nav 的 EXPERIENCE_VIEWS')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
