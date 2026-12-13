/**
 * 0.40 标签分级收敛 · 第二轮「模拟真实使用」测试（S40-2）
 *
 * 场景（换角度：用户按真实「维护标签」流程走，重点在手动 label 入口）：
 *   1) 给「写断言」族加方向「回归断言」：engram_type label(direction + family) 成功；
 *      再想给 action 面登记新词被拒，且拒收文案给迁移提示（族即动作、方向用 direction）。
 *   2) 打开「标签分级」页（/tag-tree）：三面（方向/主题/质量）都渲染，没有「动作」面、
 *      没有「交付/沉淀/校验」旧父组；方向面能看到刚加的词与覆盖率。
 *   3) 把已登记的 action 词（提交）当 label 追加到某条经验：
 *      a. engram_type label(labels:['提交'], facet:'action') 必须被拒，且不写回 context；
 *      b. 不传 facet 追加 action 词，也不该把 action 词写进 context（族承担动作）。
 *      ——b 是手动 label 入口与 engram_record 剥标签口径的一致性检查。
 *   4) 警告/回执：action 被拒时给迁移提示（族即动作、方向用 direction），不能把 action 列成可选面。
 *
 * 硬约束：只读 kernel/ui/client 代码；夹具只用 mkdtemp 造的临时目录（.exp），绝不碰真实库
 * C:\Users\yh\WorkDeepSeek\.exp；本文件是唯一产物，不改 kernel/client/ui。
 * Run: node kernel/tests/iter-040-s2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { readStore } from '../store.js'
import { tagTree, visibleRowsOf } from '../family-tools.js'
import { directionFamilyOf, directionsOfFamily, facetOf, readTagOverrides } from '../tag-registry.js'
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
/* 夹具：临时数据目录 + 与插件首次启动同一条初始化路径（绝不碰真实库）          */
/* -------------------------------------------------------------------------- */

const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')

let fixture = null
try {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-040-s2-realuse-'))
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
const registryFile = path.join(dataDir, 'tag-registry.json')

/** 库里某条经验（按 id 读回真实落盘行，不看回执）。 */
function rowOf(id) {
  return readStore(dataDir).experiences.find((item) => item.id === id) || null
}

/** 词表落盘里的标签名（重启/UI 读的就是这份）。 */
function storedTagNames() {
  return readTagOverrides(dataDir).map((item) => item.name)
}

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

/** 按标签名收集节点（如 progress），返回 { type, props } 列表。 */
function collectByType(node, typeName, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) collectByType(child, typeName, out)
    return out
  }
  if (node.type === typeName || (typeof node.type === 'function' && node.type.name === typeName)) out.push(node)
  for (const child of Array.isArray(node.children) ? node.children : []) collectByType(child, typeName, out)
  return out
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
/** 用 /tag-tree 的真实回执渲染「标签分级」页，返回页面节点。 */
function renderTagsPage(tagTreeData) {
  if (panelCache === null) panelCache = loadConsolePanel()
  const tree = panelCache()
  const tagsNode = findElement(tree, 'Tags')
  assert.ok(tagsNode !== null, 'client.js 的 Console 里找不到「标签分级」页（Tags）')
  pendingTagsData = tagTreeData
  const page = tagsNode.type(tagsNode.props)
  assert.equal(pendingTagsData, null, '「标签分级」页没有消费注入的 tag-tree 回执')
  return page
}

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

const FAMILY = '写断言'
const DIRECTION = '回归断言'
const TOPIC = '研学课'
const ACTION_WORD = '提交' // 内建 action 面已登记词（0.40 只挡新登记，识别仍在）
const ACTION_NEW_WORD = '临时动作词'

let anchor = null
let directionReceipt = null
let actionNewReject = null
let tagsData = null
let tagsPage = null
let actionWordRecord = null

/* -------------------------------------------------------------------------- */
/* 步骤 0：夹具隔离 + 干净临时库                                               */
/* -------------------------------------------------------------------------- */

await check('步骤0-a 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep),
    `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

await check('步骤0-b 全新临时库：没有族、没有用户词表覆盖', () => {
  const families = call('engram_family', { action: 'list' }).families
  assert.equal(families.length, 0, `新库不该有族：${JSON.stringify(families)}`)
  assert.equal(readTagOverrides(dataDir).length, 0, `新库不该有用户登记词：${JSON.stringify(readTagOverrides(dataDir))}`)
  assert.equal(facetOf(ACTION_WORD), 'action', `内建 action 词「${ACTION_WORD}」应仍可识别（对内保留）：${facetOf(ACTION_WORD)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 1：给「写断言」加方向；给 action 面登记新词被拒 + 迁移提示               */
/* -------------------------------------------------------------------------- */

await check('步骤1-a 先记一条族内经验（族存在，方向才能挂上去）', () => {
  anchor = call('engram_record', {
    intent: '给插件补宿主契约断言并跑绿',
    action: '先读宿主契约再写断言',
    outcome: 'success',
    family: FAMILY,
    typeName: '开发',
    context: [TOPIC],
  })
  assert.equal(anchor.action, 'added', `锚点没落库：${JSON.stringify(anchor)}`)
  assert.ok(String(anchor.id || '').startsWith('ex_'), `锚点没有经验 id：${JSON.stringify(anchor)}`)
  assert.deepEqual(anchor.tags, [TOPIC], `锚点标签不对：${JSON.stringify(anchor.tags)}`)
})

await check('步骤1-b engram_type label：direction + family 登记「回归断言」成功', () => {
  directionReceipt = call('engram_type', {
    action: 'label',
    id: anchor.id,
    labels: [DIRECTION],
    facet: 'direction',
    family: FAMILY,
    tagDescription: '0.40 S40-2 真实使用：给写断言族加回归方向',
  })
  assert.equal(directionReceipt.action, 'label', `回执 action 不对：${JSON.stringify(directionReceipt)}`)
  assert.deepEqual(directionReceipt.labels, [TOPIC, DIRECTION],
    `方向没加到经验上：${JSON.stringify(directionReceipt.labels)}`)
  assert.equal(directionReceipt.tagWarning, undefined, `登记方向后不该报标签告警：${directionReceipt.tagWarning}`)
  const row = rowOf(anchor.id)
  assert.deepEqual(row.context, [TOPIC, DIRECTION], `落库 context 不对：${JSON.stringify(row.context)}`)
})

await check('步骤1-c 方向进词表且带族归属（写断言 → 回归断言），并已落盘', () => {
  assert.equal(facetOf(DIRECTION), 'direction', `「${DIRECTION}」的面不是 direction：${facetOf(DIRECTION)}`)
  assert.deepEqual(directionsOfFamily(FAMILY), [DIRECTION],
    `「${FAMILY}」族下的方向不对：${JSON.stringify(directionsOfFamily(FAMILY))}`)
  assert.equal(directionFamilyOf(DIRECTION), FAMILY,
    `「${DIRECTION}」的归属族不对：${JSON.stringify(directionFamilyOf(DIRECTION))}`)
  const stored = readTagOverrides(dataDir).filter((item) => item.name === DIRECTION)
  assert.equal(stored.length, 1, `词表落盘里没有唯一的「${DIRECTION}」：${JSON.stringify(stored)}`)
  assert.equal(stored[0].facet, 'direction', `落盘面不对：${JSON.stringify(stored[0])}`)
  assert.equal(stored[0].family, FAMILY, `落盘归属族不对：${JSON.stringify(stored[0])}`)
})

await check('步骤1-d 给 action 面登记新词（临时动作词）被拒，且词表不留半写', () => {
  assert.throws(() => call('engram_type', {
    action: 'label',
    id: anchor.id,
    labels: [ACTION_NEW_WORD],
    facet: 'action',
    family: FAMILY,
  }), (error) => {
    actionNewReject = error
    return true
  }, 'facet=action 登记新词没有被拒')
  assert.doesNotMatch(String(actionNewReject.message || ''), /成功|已登记/u, `拒收文案像成功：${actionNewReject.message}`)
  assert.ok(!storedTagNames().includes(ACTION_NEW_WORD), `被拒的 action 新词仍落进词表：${JSON.stringify(storedTagNames())}`)
  assert.deepEqual(rowOf(anchor.id).context, [TOPIC, DIRECTION], '被拒后经验 context 被改动')
})

await check('步骤1-e 拒收文案给迁移提示：族即动作、方向用 direction，且不把 action 列成可选面', () => {
  const message = String((actionNewReject && actionNewReject.message) || '')
  assert.match(message, /族即动作/u, `拒收文案没说明「族即动作」：${message}`)
  assert.match(message, /direction/u, `拒收文案没指向 direction：${message}`)
  assert.match(message, /action 面已收敛|action 面不再登记/u, `拒收文案没说明 action 面已收敛：${message}`)
  assert.doesNotMatch(message, /action\s*[（(]/u, `拒收文案又把 action 列成了可选面：${message}`)
  assert.doesNotMatch(message, /动作\/任务/u, `拒收文案还把 action 当可登记面展示：${message}`)
  const enumList = toolByName.get('engram_type').parameters.facet.enum
  assert.deepEqual(enumList, ['direction', 'topic', 'quality'], `engram_type facet 枚举不是三面：${JSON.stringify(enumList)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 2：打开「标签分级」页（/tag-tree + client.js 的 Tags）                  */
/* -------------------------------------------------------------------------- */

await check('步骤2-a /tag-tree 只返回 direction / topic / quality 三面（无 action 面）', async () => {
  const { status, payload } = await getJson('/tag-tree', createLiveSource({ dataDir }))
  assert.equal(status, 200, `HTTP 状态不对：${status}`)
  assert.equal(payload && payload.ok, true, `回执不是 ok：${JSON.stringify(payload)}`)
  const facets = payload.data.facets
  assert.deepEqual(Object.keys(facets).sort(), ['direction', 'quality', 'topic'],
    `tag-tree 的面不是三面：${JSON.stringify(Object.keys(facets))}`)
  assert.equal(facets.action, undefined, '0.40 起 action 面不该再出现')
  assert.equal(payload.data.total, 1, `可见经验条数不对：${payload.data.total}`)
  tagsData = payload.data
})

await check('步骤2-b 父组只按面名分（无交付/沉淀/校验旧父组）；方向面有刚加的词与覆盖率', () => {
  assert.ok(tagsData !== null, '上一步没拿到 tag-tree 回执')
  for (const [facet, groups] of Object.entries(tagsData.facets)) {
    assert.ok(Array.isArray(groups), `${facet} 不是数组`)
    for (const group of groups) {
      assert.ok(group.parent === facet || group.parent === '其它',
        `${facet} 面出现非面名父组「${group.parent}」：${JSON.stringify(group)}`)
      for (const bad of ['action', '动作', '交付', '沉淀', '校验', '其它动作']) {
        assert.notEqual(group.parent, bad, `${facet} 面仍有旧父组「${bad}」`)
      }
    }
  }
  const directionChildren = (tagsData.facets.direction || []).flatMap((group) => group.children || [])
  const probe = directionChildren.find((child) => child.name === DIRECTION)
  assert.ok(probe !== undefined, `方向面看不到「${DIRECTION}」：${JSON.stringify(directionChildren)}`)
  assert.equal(probe.count, 1, `方向「${DIRECTION}」计数不对：${JSON.stringify(probe)}`)
  assert.ok(probe.coverage > 0, `方向「${DIRECTION}」覆盖率不对：${JSON.stringify(probe)}`)
  for (const facet of ['topic', 'quality']) {
    const names = (tagsData.facets[facet] || []).flatMap((group) => group.children || []).map((child) => child.name)
    assert.ok(!names.includes(DIRECTION), `方向「${DIRECTION}」串到了 ${facet} 面：${JSON.stringify(names)}`)
  }
})

await check('步骤2-c 「标签分级」页渲染三面、看得见刚加的方向，且没有动作面', () => {
  assert.ok(tagsData !== null, '没有 tag-tree 回执，无法渲染页面')
  tagsPage = renderTagsPage(tagsData)
  const texts = collectText(tagsPage)
  for (const label of ['方向', '主题', '质量']) {
    assert.ok(texts.includes(label), `页面上没有「${label}」面标题：${JSON.stringify(texts)}`)
  }
  assert.ok(texts.includes(DIRECTION), `页面上看不到已登记方向「${DIRECTION}」：${JSON.stringify(texts)}`)
  assert.ok(texts.some((text) => text.includes('条可见经验')), `页面上没有经验总数文案：${JSON.stringify(texts)}`)
  assert.ok(!texts.some((text) => text.includes('动作')),
    `页面上还渲染着动作面：${JSON.stringify(texts.filter((text) => text.includes('动作')))}`)
  for (const stale of ['交付', '沉淀', '校验', '其它动作']) {
    assert.ok(!texts.some((text) => text.includes(stale)), `页面上还出现旧父组「${stale}」`)
  }
})

await check('步骤2-d 方向词的覆盖率渲染成进度条（100%，可见经验 1 条）', () => {
  assert.ok(tagsPage !== null, '上一步没有渲染出页面')
  const bars = collectByType(tagsPage, 'progress')
  const bar = bars.find((node) => node.props['aria-label'] === `${DIRECTION} 覆盖率`)
  assert.ok(bar !== undefined, `页面上没有「${DIRECTION} 覆盖率」进度条：${JSON.stringify(bars.map((node) => node.props))}`)
  assert.equal(bar.props.max, 100, `进度条最大值不对：${JSON.stringify(bar.props)}`)
  assert.equal(bar.props.value, 100, `进度条数值不对（1/1 应为 100）：${JSON.stringify(bar.props)}`)
  const texts = collectText(tagsPage)
  assert.ok(texts.includes('100%'), `页面上没有 100% 覆盖率文本：${JSON.stringify(texts)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 3：已登记 action 词（提交）当 label 追加                                */
/* -------------------------------------------------------------------------- */

await check('步骤3-a 对照：engram_record 传 action 词「提交」→ 落库 context 里没有它（0.38 防线）', () => {
  actionWordRecord = call('engram_record', {
    intent: '修内核状态机的空值分支并补断言',
    action: '补空值兜底并加断言',
    outcome: 'success',
    family: '改代码',
    typeName: '开发',
    labels: [ACTION_WORD],
  })
  assert.equal(actionWordRecord.action, 'added', `对照经验没落库：${JSON.stringify(actionWordRecord)}`)
  const row = rowOf(actionWordRecord.id)
  assert.ok(row !== null, '对照经验落库后读不回来')
  assert.deepEqual(row.context, [], `记录入口把 action 词写进了 context：${JSON.stringify(row.context)}`)
  assert.ok(!(Array.isArray(actionWordRecord.tags) && actionWordRecord.tags.includes(ACTION_WORD)),
    `记录回执把 action 词报成已保存：${JSON.stringify(actionWordRecord.tags)}`)
})

await check('步骤3-b engram_type label(labels:["提交"], facet:"action") 被拒，不写回 context', () => {
  assert.throws(() => call('engram_type', {
    action: 'label',
    id: anchor.id,
    labels: [ACTION_WORD],
    facet: 'action',
    family: FAMILY,
  }), (error) => {
    assert.match(String(error.message || ''), /族即动作/u, `拒收文案没说明「族即动作」：${error.message}`)
    assert.match(String(error.message || ''), /direction/u, `拒收文案没指向 direction：${error.message}`)
    return true
  }, 'facet=action 追加已登记 action 词没有被拒')
  assert.deepEqual(rowOf(anchor.id).context, [TOPIC, DIRECTION],
    `被拒后 context 变了（action 词写回了）：${JSON.stringify(rowOf(anchor.id).context)}`)
  // 已登记的内建词不该进用户词表文件。
  assert.ok(!storedTagNames().includes(ACTION_WORD), `内建 action 词被写进用户词表：${JSON.stringify(readTagOverrides(dataDir))}`)
})

await check('步骤3-c engram_type label 不带 facet 追加 action 词「提交」：不该写进 context（族承担动作）', () => {
  const receipt = call('engram_type', {
    action: 'label',
    id: anchor.id,
    labels: [ACTION_WORD],
  })
  const row = rowOf(anchor.id)
  const inContext = Array.isArray(row.context) && row.context.includes(ACTION_WORD)
  const inReceipt = Array.isArray(receipt.labels) && receipt.labels.includes(ACTION_WORD)
  assert.equal(inContext || inReceipt, false,
    `不带 facet 追加已登记 action 词「${ACTION_WORD}」被写回了：context=${JSON.stringify(row.context)} labels=${JSON.stringify(receipt.labels)}；`
    + '族已承担动作，action 面不再进 context（同一输入带 facet:"action" 时被拒，两条入口口径不一致）')
})

/* -------------------------------------------------------------------------- */
/* 步骤 4：收尾不变量                                                            */
/* -------------------------------------------------------------------------- */

await check('步骤4-a 词表只多了「回归断言」一条方向：没有 action 新词、没有把内建词登记进去', () => {
  const overrides = readTagOverrides(dataDir)
  assert.equal(overrides.length, 1, `用户词表条数不对：${JSON.stringify(overrides)}`)
  assert.deepEqual(overrides.map((item) => [item.name, item.facet, item.family]),
    [[DIRECTION, 'direction', FAMILY]], `用户词表内容不对：${JSON.stringify(overrides)}`)
  for (const name of [ACTION_NEW_WORD, ACTION_WORD]) {
    assert.ok(!overrides.some((item) => item.name === name), `action 词「${name}」被登记进用户词表：${JSON.stringify(overrides)}`)
  }
})

await check('步骤4-b 族清单仍按真实用法计数（写断言 1 / 改代码 1），没有被标签操作造出新族', () => {
  const list = call('engram_family', { action: 'list' })
  const counts = new Map((list.families || []).map((item) => [item.family, item.count]))
  assert.equal(counts.get(FAMILY), 1, `写断言族条数不对：${JSON.stringify([...counts])}`)
  assert.equal(counts.get('改代码'), 1, `改代码族条数不对：${JSON.stringify([...counts])}`)
  for (const phantom of [ACTION_WORD, ACTION_NEW_WORD, DIRECTION]) {
    assert.equal(counts.has(phantom), false, `标签词「${phantom}」被造出了族：${JSON.stringify([...counts])}`)
  }
})

await check('步骤4-c /tag-tree 收尾仍是三面，方向仍是唯一新词（标签操作没动视图口径）', async () => {
  const { status, payload } = await getJson('/tag-tree', createLiveSource({ dataDir }))
  assert.equal(status, 200, `HTTP 状态不对：${status}`)
  assert.deepEqual(Object.keys(payload.data.facets).sort(), ['direction', 'quality', 'topic'],
    `收尾时 tag-tree 的面变了：${JSON.stringify(Object.keys(payload.data.facets))}`)
  assert.equal(payload.data.total, 2, `可见经验条数不对：${payload.data.total}`)
  const directions = (payload.data.facets.direction || []).flatMap((group) => group.children || []).map((child) => child.name)
  assert.deepEqual(directions, [DIRECTION], `方向面收尾不对：${JSON.stringify(directions)}`)
  const tree = tagTree(visibleRowsOf(readStore(dataDir)))
  assert.deepEqual(Object.keys(tree.facets).sort(), ['direction', 'quality', 'topic'], 'tagTree 直接调用也应是三面')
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
  console.log('复现命令：node kernel/tests/iter-040-s2.test.mjs')
  process.exit(1)
}
