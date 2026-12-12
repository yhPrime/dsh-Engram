/**
 * IA 收敛回归（GAM 口径）：导航七项、旧深链全部折叠到既有一页，不再有视图切换条。
 *
 * 为什么单独一个测试文件：pages-smoke 用桩把页面都跑一遍，但它不关心「导航上看得见几项」；
 * 而这轮改的恰恰是「可见性」和「hash 形状」。这里有断言，才不会下次又被悄悄改回去。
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

/** 按指定 hash 载入客户端（location 缺失时模拟「没有深链」的首屏）。 */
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

check('一级导航恰好七项（GAM 口径，无记录页），按 主区/系统 两组排列', () => {
  const { tree } = renderConsole(null)
  const labels = navLabels(tree)
  assert.deepEqual(labels, ['首页', '记忆图谱', '检索', '记忆', '技能', '使用统计', '设置'])
})

check('内核结构词不再占导航：族/对象/冷档/分类与标签/记录都退出一级导航', () => {
  const { tree } = renderConsole(null)
  const labels = navLabels(tree)
  for (const hidden of ['族', '对象', '冷档', '标签分级', '分类与标签', '记录']) {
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
  assert.equal(titles.length, 7)
  for (const title of titles) assert.ok(typeof title === 'string' && title !== '', '导航项缺 title 解释')
})

// ---- 2. 深链 ----

const ROUTES = {
  '#overview': 'Overview',
  '#graph': 'Graph',
  '#experiences': 'Experiences',
  '#recall': 'Recall',
  '#skills': 'Skills',
  '#usage': 'Usage',
  '#settings': 'Settings',
  '#tags': 'Settings',
}

check('现行 8 条 hash 都能解析到对应页面', () => {
  for (const [hash, page] of Object.entries(ROUTES)) {
    const { tree } = renderConsole(hash)
    const names = pageNames(tree)
    assert.ok(names.includes(page), `${hash} 应渲染 ${page}，实际：${names.join('/')}`)
  }
})

const RETIRED = ['#families', '#objects', '#cold', '#types', '#record']
check('旧深链（族/对象/冷档/类型/记录）不再落到对应旧页，折叠到既有一页或首页', () => {
  for (const hash of RETIRED) {
    const { tree } = renderConsole(hash)
    const names = pageNames(tree)
    assert.equal(names.includes('Families'), false, `${hash} 不该再渲染 Families`)
    assert.equal(names.includes('Objects'), false, `${hash} 不该再渲染 Objects`)
    assert.equal(names.includes('Cold'), false, `${hash} 不该再渲染 Cold`)
    assert.equal(names.includes('Record'), false, `${hash} 不该再渲染 Record`)
    assert.ok(names.includes('Overview') || names.includes('Experiences') || names.includes('Settings'), `${hash} 应折叠到既有一页，实际：${names.join('/')}`)
  }
})

check('#record 不再是写入口：落到首页且页面里没有人工记录表单', () => {
  const { tree } = renderConsole('#record')
  const names = pageNames(tree)
  assert.ok(names.includes('Overview'), '#record 应折叠到首页')
  const serialized = JSON.stringify(tree, (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.equal(serialized.includes('POST'), false, '首页不该有写请求语义')
})

check('带视图参数的旧深链 #experiences?view=objects 也能安全还原（不再分派旧视图）', () => {
  const { tree } = renderConsole('#experiences?view=objects')
  let element = null
  walk(tree, (node) => { if (nameOf(node) === 'Experiences') element = node })
  assert.ok(element !== null, '没落到记忆层级页')
  assert.equal(element.props.view, undefined, '层级页不再接收视图参数')
})

check('#tags 落到设置的标签小节', () => {
  const { tree } = renderConsole('#tags')
  let element = null
  walk(tree, (node) => { if (nameOf(node) === 'Settings') element = node })
  assert.ok(element !== null, '#tags 应渲染设置页')
  assert.equal(element.props.section, 'tags', '应定位到标签小节')
})

check('没写 hash 时默认落在首页', () => {
  const { tree } = renderConsole(null)
  assert.ok(pageNames(tree).includes('Overview'))
})

// ---- 3. 记忆层级页形态 ----

check('记忆层级页是只读树：没有视图切换条，也没有 Families/Objects/Cold 分派', () => {
  assert.equal(source.includes('eng-view-bar'), false, '视图切换条应已拆除')
  assert.equal(source.includes('h(Families'), false, '不该再分派 Families')
  assert.equal(source.includes('h(Objects'), false, '不该再分派 Objects')
  assert.equal(source.includes('h(Cold'), false, '不该再分派 Cold')
  assert.ok(source.includes('h(ExperienceHierarchy, props)'), '记忆层级页应挂层级预览主体')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
