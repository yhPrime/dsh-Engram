/**
 * 0.40 标签分级收敛 · 模拟真实使用（S40）
 *
 * 场景：用户按日常「标签维护」流程走一遍，验证收敛（删 action 面 + 父组）不伤使用。
 *   1) 给族加族内场景：`engram_type label` 用 direction + family 登记成功；
 *      想给 action 面登记新词被拒，且提示要「改用 direction」（不能又把 action 列成可选项）。
 *   2) 打开「标签分级」页（/tag-tree）：只显示 方向/主题/质量 三面，
 *      不再看到「动作/任务」面或「交付/沉淀/校验」父组。
 *   3) `engram_record` 记一条带（误传的）action 标签的经验：落库 context 里没有 action 词（族承担动作）。
 *   4) 按方向标签 `engram_family list query` 搜族，仍能命中（收敛不动检索）。
 *   5) 提示段 / 工具描述不再引导用户登记 action 面。
 *
 * 夹具只用 mkdtemp 造的临时目录（.exp），不读写真实库；被测代码只读，不改 kernel/ui/client。
 * Run: node kernel/tests/iter-040-s1.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { readStore, renderHint } from '../store.js'
import { TAG_VISIBLE_FACETS, directionFamilyOf, directionsOfFamily, facetOf, readTagOverrides } from '../tag-registry.js'
import { createLiveSource } from '../../ui/live.js'
import { API_PREFIX, handleRequest } from '../../ui/shell.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.join(here, '..', '..')

let passed = 0
let failed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    const detail = error && error.message ? error.message : String(error)
    const stack = error && error.stack ? String(error.stack).split('\n').slice(1, 4).join('\n       ') : ''
    failures.push({ name, detail, stack })
    console.log(`  FAIL ${name}`)
    console.log(`       期望/实际：${detail}`)
    if (stack !== '') console.log(`       ${stack}`)
  }
}

/* -------------------------------------------------------------------------- */
/* 夹具：临时数据目录 + 按插件首次启动的方式初始化（绝不碰真实库）              */
/* -------------------------------------------------------------------------- */

const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')

let fixture = null
try {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-040-s1-realuse-'))
  const dataDir = path.join(base, '.exp')
  ensureDefaultTypes(dataDir) // plugin.js 首次启动干的同一件事
  const tools = buildTools((definition) => definition, { dataDir })
  const toolByName = new Map(tools.map((tool) => [tool.name, tool]))
  const call = (name, args) => {
    const tool = toolByName.get(name)
    assert.ok(tool !== undefined, `工具不存在：${name}`)
    return tool.execute(args)
  }
  fixture = { base, dataDir, call, toolByName }
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}
const { base, dataDir, call, toolByName } = fixture

/* -------------------------------------------------------------------------- */
/* 页面渲染：加载真实 client.js，把「标签分级」页（Tags）单独渲染出来          */
/* 与 ui/tests/render.test.mjs 同一套 vm 桩；只读，不写文件。                   */
/* -------------------------------------------------------------------------- */

/** 下一处 useState(null) 要注入的值（用于把 /tag-tree 回执喂给 Tags 的 useLoad）。 */
let pendingTagsData = null

const ReactStubBase = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children }
  },
  useState(initial) {
    if (pendingTagsData !== null && initial === null) {
      const value = pendingTagsData
      pendingTagsData = null
      return [value, () => {}]
    }
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect() {},
  useCallback(fn) {
    return fn
  },
  useMemo(fn) {
    return fn()
  },
  useRef(value) {
    return { current: value }
  },
}

function loadConsolePanel() {
  let moduleConfig = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(config) {
          moduleConfig = config
        },
      },
    },
    // 深链 #tags = 用户点开「标签分级」页（Console 读 location.hash 决定初始页）。
    location: { hash: '#tags' },
    URLSearchParams,
    require(name) {
      if (name === 'react') return ReactStubBase
      if (name === '@deepseek-ai/dsh-client-ui-primitives') {
        return { IconChecklistOutlineRegular: (props) => ({ type: 'icon', props }) }
      }
      throw new Error(`unexpected require ${name}`)
    },
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(fs.readFileSync(path.join(projectRoot, 'client.js'), 'utf8'), sandbox, { filename: 'client.js' })
  const registrations = []
  moduleConfig.factory(sandbox.require).apply({
    slots: {
      inject(name, fn) {
        fn()
        return () => {}
      },
      register(registration, component) {
        registrations.push({ registration, component })
      },
    },
    layout: { selectPanel() {} },
    effect() {},
  })
  const main = registrations.find((entry) => entry.registration.name === 'main')
  assert.ok(main !== undefined, 'client.js 没注册 main 面板')
  return main.component
}

function findElement(node, name) {
  if (node === null || typeof node !== 'object') return null
  if (typeof node.type === 'function' && node.type.name === name) return node
  for (const child of Array.isArray(node.children) ? node.children : []) {
    const hit = findElement(child, name)
    if (hit !== null) return hit
  }
  return null
}

function collectText(node, out = []) {
  if (node === null || node === undefined) return out
  if (typeof node === 'string') {
    out.push(node)
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out)
    return out
  }
  if (typeof node === 'object' && Array.isArray(node.children)) {
    for (const child of node.children) collectText(child, out)
  }
  return out
}

let panelCache = null
/** 用 /tag-tree 的真实回执渲染「标签分级」页，返回页面上的文字节点。 */
function renderTagsPage(tagTreeData) {
  if (panelCache === null) panelCache = loadConsolePanel()
  const tree = panelCache()
  const tagsNode = findElement(tree, 'Tags')
  assert.ok(tagsNode !== null, 'client.js 的 Console 里找不到「标签分级」页（Tags）')
  // Tags 里的 useLoad 先调 useState(null) 拿 data：在调用 Tags 前挂上真实回执。
  pendingTagsData = tagTreeData
  const page = tagsNode.type(tagsNode.props)
  assert.equal(pendingTagsData, null, '「标签分级」页没有消费注入的 tag-tree 回执')
  return collectText(page)
}

/* -------------------------------------------------------------------------- */

const FAMILY = '写断言'
const DIRECTION = '探针先行'
const TOPIC = '研学课'

let anchor = null

await check('步骤0 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep),
    `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

/* -------------------------------------------------------------------------- */
/* 步骤 1：给族加「族内场景」；action 面登记新词要被拒并提示改用 direction       */
/* -------------------------------------------------------------------------- */

await check('步骤1-a 先在该族记一条经验（族存在，方向才能挂上去）', () => {
  anchor = call('engram_record', {
    intent: '给插件补宿主契约断言并跑绿',
    action: '先读宿主契约再写断言',
    outcome: 'success',
    family: FAMILY,
    typeName: '开发',
  })
  assert.equal(anchor.action, 'added', `族锚点没落库：${JSON.stringify(anchor)}`)
  assert.ok(String(anchor.id || '').startsWith('ex_'), `族锚点没有 id：${JSON.stringify(anchor)}`)
})

await check('步骤1-b engram_type label：direction + family 登记族内场景成功', () => {
  const receipt = call('engram_type', {
    action: 'label',
    id: anchor.id,
    labels: [DIRECTION],
    facet: 'direction',
    family: FAMILY,
    tagDescription: '0.40 真实使用模拟：族内场景',
  })
  assert.equal(receipt.action, 'label', `回执不对：${JSON.stringify(receipt)}`)
  assert.ok(Array.isArray(receipt.labels) && receipt.labels.includes(DIRECTION),
    `方向没加到经验上：${JSON.stringify(receipt)}`)
})

await check('步骤1-c 方向落进词表且带族归属（写断言 → 探针先行）', () => {
  assert.ok(directionsOfFamily(FAMILY).includes(DIRECTION),
    `族「${FAMILY}」下没有方向「${DIRECTION}」：${JSON.stringify(directionsOfFamily(FAMILY))}`)
  assert.equal(directionFamilyOf(DIRECTION), FAMILY,
    `方向「${DIRECTION}」的归属族不对：${JSON.stringify(directionFamilyOf(DIRECTION))}`)
  assert.equal(facetOf(DIRECTION), 'direction', `「${DIRECTION}」的面不是 direction`)
})

let actionReject = null
await check('步骤1-d 给 action 面登记新词被拒（不放行、不留半写）', () => {
  assert.throws(() => call('engram_type', {
    action: 'label',
    id: anchor.id,
    labels: ['临时动作词'],
    facet: 'action',
    family: FAMILY,
  }), (error) => {
    actionReject = error
    return true
  }, 'facet=action 登记新词没有被拒')
  assert.doesNotMatch(String(actionReject.message || ''), /「临时动作词」.*(已|成功)/u,
    `拒收文案像成功：${actionReject.message}`)
  const names = readTagOverrides(dataDir).map((item) => item.name)
  assert.ok(!names.includes('临时动作词'), `被拒的 action 新词仍落进词表：${JSON.stringify(names)}`)
})

await check('步骤1-e 拒收文案要提示「改用 direction」，不能再把 action 列成可选项', () => {
  const message = String((actionReject && actionReject.message) || '')
  assert.match(message, /(族即动作|action 面已收敛|action 面不再登记)/u,
    `拒收文案没说明 action 面已收敛：${message}`)
  assert.match(message, /(改用|用)\s*direction|direction\s*(?:（方向|是)/u,
    `拒收文案没提示改用 direction：${message}`)
  assert.doesNotMatch(message, /action\s*\(/u,
    `拒收文案又把 action 列成了可选面：${message}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 2：打开「标签分级」页（/tag-tree）                                      */
/* -------------------------------------------------------------------------- */

function fakeRes() {
  return {
    statusCode: 0,
    body: '',
    setHeader() {},
    end(body) {
      this.body = String(body === undefined ? '' : body)
    },
  }
}

async function getJson(route, source) {
  const res = fakeRes()
  await handleRequest({ url: `${API_PREFIX}${route}`, method: 'GET' }, res, source)
  let payload = null
  try {
    payload = JSON.parse(res.body)
  } catch {
    payload = null
  }
  return { status: res.statusCode, payload }
}

let tagTreeData = null
await check('步骤2-a /tag-tree 只返回 direction / topic / quality 三面', async () => {
  const { status, payload } = await getJson('/tag-tree', createLiveSource({ dataDir }))
  assert.equal(status, 200, `HTTP 状态不对：${status}`)
  assert.equal(payload && payload.ok, true, `回执不是 ok：${JSON.stringify(payload)}`)
  const facets = payload.data.facets
  assert.deepEqual(Object.keys(facets).sort(), ['direction', 'quality', 'topic'],
    `tag-tree 的面不是三面：${JSON.stringify(Object.keys(facets))}`)
  assert.equal(facets.action, undefined, '0.40 起 action 面不该再出现')
  tagTreeData = payload.data
})

await check('步骤2-b 父组只按面名分：没有 交付/沉淀/校验/其它动作，方向树有已登记方向', () => {
  assert.ok(tagTreeData !== null, '上一步没拿到 tag-tree 回执')
  const facets = tagTreeData.facets
  for (const [facet, groups] of Object.entries(facets)) {
    assert.ok(Array.isArray(groups), `${facet} 不是数组`)
    for (const group of groups) {
      assert.ok(group.parent === facet || group.parent === '其它',
        `${facet} 面出现非面名父组「${group.parent}」：${JSON.stringify(group)}`)
      for (const bad of ['action', '交付', '沉淀', '校验', '其它动作']) {
        assert.notEqual(group.parent, bad, `${facet} 面仍有旧父组「${bad}」`)
      }
    }
  }
  const directionChildren = (facets.direction || []).flatMap((group) => group.children || [])
  const probe = directionChildren.find((child) => child.name === DIRECTION)
  assert.ok(probe !== undefined, `方向面看不到「${DIRECTION}」：${JSON.stringify(directionChildren)}`)
  assert.ok(probe.count >= 1 && probe.coverage > 0, `方向「${DIRECTION}」计数/覆盖率不对：${JSON.stringify(probe)}`)
})

await check('步骤2-c 「标签分级」页只渲染 方向/主题/质量 三面（动作面消失，方向可见）', () => {
  assert.ok(tagTreeData !== null, '没有 tag-tree 回执，无法渲染页面')
  const texts = renderTagsPage(tagTreeData)
  for (const title of ['方向', '主题', '质量']) {
    assert.ok(texts.some((text) => text.includes(title)), `页面上没有「${title}」面：${JSON.stringify(texts)}`)
  }
  assert.ok(texts.some((text) => text.includes(DIRECTION)), `页面上看不到已登记方向「${DIRECTION}」：${JSON.stringify(texts)}`)
  assert.ok(!texts.some((text) => text.includes('动作')),
    `页面上还渲染着动作面：${JSON.stringify(texts.filter((text) => text.includes('动作')))}`)
  for (const stale of ['交付', '沉淀', '校验', '其它动作']) {
    assert.ok(!texts.some((text) => text.includes(stale)), `页面上还出现旧父组「${stale}」`)
  }
})

/* -------------------------------------------------------------------------- */
/* 步骤 3：engram_record 带（误传的）action 标签                                   */
/* -------------------------------------------------------------------------- */

let actionTagged = null
await check('步骤3-a 误传 action 标签：落库 context 里没有 action 词（族承担动作）', () => {
  actionTagged = call('engram_record', {
    intent: '修内核状态机的空值分支并补回归断言',
    action: '补空值兜底并加断言',
    outcome: 'success',
    family: '改代码',
    typeName: '开发',
    context: ['校验', '研学课'],
    labels: ['推送'],
  })
  assert.equal(actionTagged.action, 'added', `没落库：${JSON.stringify(actionTagged)}`)
  const row = readStore(dataDir).experiences.find((item) => item.id === actionTagged.id)
  assert.ok(row !== undefined, '落库后在库里找不到这条经验')
  assert.deepEqual(row.context, [TOPIC],
    `落库 context 应只剩主题标签：${JSON.stringify(row.context)}`)
  for (const tag of row.context) {
    assert.notEqual(facetOf(tag), 'action', `落库 context 仍有 action 词「${tag}」`)
  }
  assert.equal(row.family, '改代码', `族没记录：${JSON.stringify(row.family)}`)
})

await check('步骤3-b 回执只报实际落库的标签，不把 action 词报成已保存', () => {
  assert.ok(actionTagged !== null, '上一步没有回执')
  const tags = Array.isArray(actionTagged.tags) ? actionTagged.tags : []
  assert.ok(tags.includes(TOPIC), `回执没报主题标签：${JSON.stringify(tags)}`)
  assert.ok(!tags.includes('校验') && !tags.includes('推送'),
    `回执把 action 词报成已保存：${JSON.stringify(tags)}`)
  assert.doesNotMatch(String(actionTagged.tagWarning || ''), /动作标签/u,
    `回执还在提示补动作标签：${actionTagged.tagWarning}`)
})

await check('步骤3-c 记录不带动作标签时不再提示「补一个动作标签」', () => {
  const receipt = call('engram_record', {
    intent: '整理研学课的课堂活动清单',
    action: '按环节列出活动再补互动任务',
    outcome: 'success',
    family: '补充内容',
    typeName: '开发',
    context: [TOPIC],
  })
  assert.equal(receipt.action, 'added', `没落库：${JSON.stringify(receipt)}`)
  assert.doesNotMatch(String(receipt.tagWarning || ''), /动作标签|再补一个动作/u,
    `没有 action 标签却被提示补动作：${receipt.tagWarning}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 4：按方向标签搜族（收敛不动检索）                                       */
/* -------------------------------------------------------------------------- */

let searchedByDirection = null
await check('步骤4-a engram_family list query=方向词 仍能命中该族', () => {
  searchedByDirection = call('engram_family', { action: 'list', query: DIRECTION })
  assert.ok(Array.isArray(searchedByDirection.families),
    `回执没有 families：${JSON.stringify(searchedByDirection)}`)
  assert.ok(searchedByDirection.families.some((entry) => entry.family === FAMILY),
    `按方向「${DIRECTION}」搜不到族「${FAMILY}」：${JSON.stringify(searchedByDirection.families)}`)
})

await check('步骤4-b 方向搜索回执形状正常：回显 query、带 total、命中项正分且不造族', () => {
  assert.ok(searchedByDirection !== null, '上一步没有回执')
  assert.equal(searchedByDirection.query, DIRECTION, `query 没回显：${JSON.stringify(searchedByDirection.query)}`)
  assert.ok(Number(searchedByDirection.total) >= 2,
    `total 不对：${JSON.stringify(searchedByDirection.total)}`)
  assert.ok(searchedByDirection.families.length <= 5,
    `搜族返回超过 5 条：${JSON.stringify(searchedByDirection.families)}`)
  const known = new Set(call('engram_family', { action: 'list' }).families.map((entry) => entry.family))
  for (const entry of searchedByDirection.families) {
    assert.ok(Number(entry.score) > 0, `命中项没有正分：${JSON.stringify(entry)}`)
    assert.ok(known.has(entry.family), `回执里出现库里没有的族「${entry.family}」`)
  }
})

/* -------------------------------------------------------------------------- */
/* 步骤 5：提示段 / 工具描述不再引导登记 action 面                              */
/* -------------------------------------------------------------------------- */

await check('步骤5-a 提示段（瘦身 / 完整）不引导登记 action 面', () => {
  const slim = renderHint({ dataDir }, 900)
  const full = renderHint({ dataDir, hintMode: 'full' }, 1200)
  assert.ok(slim.length > 0, '瘦身提示段是空的')
  assert.match(slim, /族=可复用动作/u, `提示段没写「族=可复用动作」：${slim}`)
  for (const [mode, hint] of [['瘦身', slim], ['完整', full]]) {
    assert.doesNotMatch(hint, /动作标签|再补一个动作|登记动作面|action\s*面/u,
      `${mode}提示段还在引导登记 action 面：${hint}`)
    assert.doesNotMatch(hint, /facet\s*[=:：]\s*action|action\s*\(/u,
      `${mode}提示段还把 action 当可登记面：${hint}`)
  }
})

await check('步骤5-b 工具描述不引导 action 面；engram_type 的 facet 只列三面', () => {
  const typeTool = toolByName.get('engram_type')
  assert.ok(typeTool !== undefined, '没有 engram_type 工具')
  assert.deepEqual(typeTool.parameters.facet.enum, ['direction', 'topic', 'quality'],
    `engram_type facet 枚举不是三面：${JSON.stringify(typeTool.parameters.facet.enum)}`)
  assert.deepEqual(TAG_VISIBLE_FACETS, ['direction', 'topic', 'quality'],
    `TAG_VISIBLE_FACETS 不对：${JSON.stringify(TAG_VISIBLE_FACETS)}`)
  assert.match(String(typeTool.parameters.facet.description || ''), /(action 面已收敛|族即动作)/u,
    `engram_type facet 描述没说明 action 面已收敛：${typeTool.parameters.facet.description}`)
  for (const name of ['engram_record', 'engram_type', 'engram_family']) {
    const tool = toolByName.get(name)
    const texts = [tool.description, ...Object.values(tool.parameters || {}).map((param) => param.description || '')]
    const joined = texts.filter(Boolean).join('\n')
    assert.doesNotMatch(joined, /再补一个动作标签|登记动作标签|action 面登记新词/u,
      `${name} 描述还在引导登记 action 面：${joined}`)
  }
})

/* -------------------------------------------------------------------------- */

fs.rmSync(base, { recursive: true, force: true })

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('')
  console.log('失败详情：')
  for (const item of failures) {
    console.log(`- ${item.name}`)
    console.log(`  ${item.detail}`)
  }
  console.log('')
  console.log('复现命令：node kernel/tests/iter-040-s1.test.mjs')
  process.exit(1)
}
