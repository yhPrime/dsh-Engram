/**
 * IA 收敛回归（0.42 P1）：导航只剩六项、12 条路由一条不少、旧深链折叠到经验页视图。
 *
 * 为什么单独一个测试文件：`pages-smoke` 用桩把页面都跑一遍，但它不关心「导航上看得见几项」；
 * 而 0.42 改的恰恰是「可见性」和「hash 形状」。这里有断言，才不会下次又被悄悄改回去。
 * Run: node ui/tests/ia-nav.test.mjs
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
  createElement(type, props, ...children) {
    return { type, props: props || {}, children }
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect() {},
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() },
  useRef(value) { return { current: value } },
}

const primitivesStub = { IconChecklistOutlineRegular: (props) => ({ type: 'primitives-icon', props }) }

/** 按指定 hash 载入客户端（`location` 缺失时模拟「没有深链」的首屏）。 */
function loadWithHash(hash) {
  let moduleConfig = null
  const sandbox = {
    window: {
      __ModuleLoader__: { load(value) { moduleConfig = value } },
      addEventListener() {},
      removeEventListener() {},
    },
    document: { baseURI: 'http://127.0.0.1:1/' },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: {} }) }),
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
  }
  if (hash !== null) sandbox.location = { hash }
  vm.createContext(sandbox)
  new vm.Script(source, { filename: 'client.js' }).runInContext(sandbox)
  assert.ok(moduleConfig !== null, 'loader 未被调用')
  return moduleConfig.factory((name) => {
    if (name === 'react') return React
    if (name === 'deepseek-ai/dsh-client-ui-primitives' || name === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
    throw new Error(`unexpected require: ${name}`)
  })
}

function walk(node, visit) {
  if (node === null || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach((item) => walk(item, visit)); return }
  if (node.type === undefined) return
  visit(node)
  if (node.props && node.props.children !== undefined) walk(node.props.children, visit)
  if (node.children !== undefined) walk(node.children, visit)
}

/** 组件名（函数/类都取 name），用于断言「渲染到哪一页」。 */
function nameOf(element) {
  const type = element && element.type
  return typeof type === 'function' ? String(type.name || '') : ''
}

function renderConsole(hash) {
  const module = loadWithHash(hash)
  return { module, tree: module.Console({}) }
}

/** 导航项标签（className 为 eng-nav-item 的按钮的第 2 个子节点）。 */
function navLabels(tree) {
  const labels = []
  walk(tree, (element) => {
    const className = element.props && element.props.className
    if (typeof className !== 'string' || !className.split(/\s+/u).includes('eng-nav-item')) return
    const text = (element.children || []).find((child) => typeof child === 'string')
    if (typeof text === 'string') labels.push(text)
  })
  return labels
}

function pageNames(tree) {
  const names = []
  walk(tree, (element) => {
    const name = nameOf(element)
    if (name !== '') names.push(name)
  })
  return names
}

// ---- 1. 导航可见项 ----

check('一级导航恰好六项，且按 主区/系统 两组排列', () => {
  const { tree } = renderConsole(null)
  const labels = navLabels(tree)
  assert.deepEqual(labels, ['首页', '经验', '技能', '关系图', '运行记录', '设置'])
})

check('内核结构词不再占导航：族/对象/冷档/检索/记录/分类与标签都退出一级导航', () => {
  const { tree } = renderConsole(null)
  const labels = navLabels(tree)
  for (const hidden of ['族', '对象', '冷档', '检索', '记录', '标签分级', '分类与标签']) {
    assert.equal(labels.includes(hidden), false, `「${hidden}」不该出现在一级导航里`)
  }
})

check('导航项都有 hover 解释（不用先学内核词）', () => {
  const { tree } = renderConsole(null)
  const titles = []
  walk(tree, (element) => {
    const className = element.props && element.props.className
    if (typeof className === 'string' && className.split(/\s+/u).includes('eng-nav-item')) titles.push(element.props.title)
  })
  assert.equal(titles.length, 6)
  for (const title of titles) assert.ok(typeof title === 'string' && title !== '', '导航项缺 title 解释')
})

// ---- 2. 12 条路由 ----

const ROUTES = {
  '#overview': { page: 'Overview' },
  '#graph': { page: 'Graph' },
  '#experiences': { page: 'Experiences', view: 'list' },
  '#families': { page: 'Experiences', view: 'families' },
  '#objects': { page: 'Experiences', view: 'objects' },
  '#cold': { page: 'Experiences', view: 'cold' },
  '#tags': { page: 'Settings', section: 'tags' },
  '#recall': { page: 'Recall' },
  '#record': { page: 'Record' },
  '#skills': { page: 'Skills' },
  '#usage': { page: 'Usage' },
  '#settings': { page: 'Settings' },
}

check('12 条 hash 都能解析到对应页面（路由一条没删）', () => {
  for (const [hash, expect] of Object.entries(ROUTES)) {
    const { tree } = renderConsole(hash)
    const names = pageNames(tree)
    assert.ok(names.includes(expect.page), `${hash} 应渲染 ${expect.page}，实际：${names.join('/')}`)
  }
})

check('族 / 对象 / 冷档旧深链落到经验页，且视图参数正确', () => {
  for (const view of ['families', 'objects', 'cold']) {
    const { tree } = renderConsole('#' + view)
    let element = null
    walk(tree, (node) => { if (nameOf(node) === 'Experiences') element = node })
    assert.ok(element !== null, `#${view} 没落到经验页`)
    assert.equal(element.props.view, view, `#${view} 的视图参数应为 ${view}`)
    // 容器自身分派到对应组件（容器不套壳，根节点仍是页面自己的 .eng-fill）
    const inner = nameOf(element.type(element.props))
    const want = { families: 'Families', objects: 'Objects', cold: 'Cold' }[view]
    assert.equal(inner, want, `#${view} 应分派到 ${want}，实际 ${inner}`)
  }
})

check('带视图的深链 #experiences?view=objects 也能还原', () => {
  const { tree } = renderConsole('#experiences?view=objects')
  let element = null
  walk(tree, (node) => { if (nameOf(node) === 'Experiences') element = node })
  assert.ok(element !== null, '没落到经验页')
  assert.equal(element.props.view, 'objects')
})

check('0.36 的旧深链 #types 仍然到族视图（不落到兜底设置页）', () => {
  const { tree } = renderConsole('#types')
  let element = null
  walk(tree, (node) => { if (nameOf(node) === 'Experiences') element = node })
  assert.ok(element !== null, '#types 应折叠到经验页')
  assert.equal(element.props.view, 'families')
})

check('0.42 的 #tags 落到设置的「分类与标签」小节', () => {
  const { tree } = renderConsole('#tags')
  let element = null
  walk(tree, (node) => { if (nameOf(node) === 'Settings') element = node })
  assert.ok(element !== null, '#tags 应渲染设置页')
  assert.equal(element.props.section, 'tags', '应定位到分类与标签小节')
})

check('没写 hash 时默认落在首页', () => {
  const { tree } = renderConsole(null)
  assert.ok(pageNames(tree).includes('Overview'))
})

// ---- 3. 视图切换条 ----

check('经验页有 列表/族/对象/冷档 四个视图按钮，当前项可读', () => {
  const { tree } = renderConsole('#experiences?view=cold')
  let bar = null
  walk(tree, (node) => {
    const className = node.props && node.props.className
    if (typeof className === 'string' && className.split(/\s+/u).includes('eng-view-bar')) bar = node
  })
  assert.ok(bar !== null, '经验页缺视图切换条')
  // 0.43 D3：视图条改用统一的 Segmented 控件。它是个函数组件，
  // 测试的 walk 不展开函数组件，所以这里手动执行一次再数按钮。
  const seg = (bar.children || []).find((child) => child && typeof child.type === 'function' && child.type.name === 'Segmented')
  assert.ok(seg !== undefined, '视图条应使用统一的 Segmented 控件')
  assert.equal(seg.props.semantic, 'tabs', '视图切换要按 tablist 语义')
  assert.equal(seg.props.value, 'cold', '当前视图应传给控件')
  assert.equal(seg.props.items.length, 4, '应有 4 个视图项')
  const rendered = seg.type(seg.props)
  assert.equal(rendered.props.role, 'tablist', '视图切换条要有 tablist 语义')
  assert.equal(rendered.props['aria-label'], '经验的查看方式', 'tablist 要有可访问名')
  // 本文件的 createElement 桩把 children 一律存成数组（不写 props.children），先拍平再数。
  const flat = []
  const collect = (node) => {
    if (Array.isArray(node)) { node.forEach(collect); return }
    if (node !== null && typeof node === 'object') flat.push(node)
  }
  ;(rendered.children || []).forEach(collect)
  const buttons = flat.filter((child) => child.type === 'button')
  assert.equal(buttons.length, 4, `视图按钮应有 4 个，实际 ${buttons.length}`)
  const active = buttons.filter((button) => button.props['aria-selected'] === 'true')
  assert.equal(active.length, 1, '同时只能有一个视图被选中')
  // 标签包在 .eng-seg-label 里：button.children[0] 是那个 span，span.children[0] 才是文字。
  assert.equal(active[0].children[0].children[0], '冷档', '当前视图应为冷档')
  // roving tabindex：只有当前项进 Tab 序列。
  const tabbable = buttons.filter((button) => button.props.tabIndex === 0)
  assert.equal(tabbable.length, 1, '只应有一个视图项可被 Tab 聚焦')
})

check('切换视图条不包容器：页面根节点仍直接挂在 .eng-content 下', () => {
  // 这是 `.eng-content > .eng-fill > .eng-split` 高度契约的前提；
  // 若哪天有人给经验页套了一层 div，这条会红，提醒他先看 10-css.js:294-298。
  assert.ok(source.includes("tab === 'experiences' ? h('div', { className: 'eng-view-bar'"), '视图条应是 .eng-content 的直接子节点')
  assert.ok(source.includes('return h(ExperienceList, props)'), '列表视图应直接返回原页面，不套壳')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
