/**
 * P1（0.21.2）UI 回归：召回可见性 + 技能运行时 + 固化进度。
 *
 * 盯四件事：
 *  1. 检索回执渲染 lifecycleNote / applicabilityNote / tagShadow / 技能命中自查 / 候选环境角标（R8–R11）；
 *  2. 技能详情显示运行时（目录、可执行命令、附件）与正文 hash、目录资格（R16/R17）；
 *  3. 固化进度按 kernel 同口径算「还差几次 / 已固化 / 有未解障碍」（R18）；
 *  4. /skills 行真的带 runtime 与 bodyHash（B7，否则详情无从显示）。
 *
 * Run: node ui/tests/p1-ui.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { buildSkills } from '../shell.js'
import { createMockSource } from '../mock.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')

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
    return { type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children }, children }
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect() {},
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() },
  useRef(value) { return { current: value } },
}
const primitives = { IconChecklistOutlineRegular: (props) => ({ type: 'primitives-icon', props }) }

function loadClient() {
  const source = fs.readFileSync(path.join(root, '..', 'client.js'), 'utf8')
  let moduleConfig = null
  const sandbox = {
    window: { __ModuleLoader__: { load(config) { moduleConfig = config } }, addEventListener() {}, removeEventListener() {} },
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
    if (name === 'primitive' || name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected require: ${name}`)
  })
  return { module, source }
}

/** 递归展开函数组件（序列化不会调用它们）。 */
function deepRender(node, depth = 0) {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child) => deepRender(child, depth + 1))
  if (depth > 30) return '[deep]'
  if (typeof node.type === 'function') return deepRender(node.type(node.props || {}), depth + 1)
  return { ...node, children: Array.isArray(node.children) ? node.children.map((child) => deepRender(child, depth + 1)) : node.children }
}
const serialize = (tree) => JSON.stringify(deepRender(tree), (key, value) => (typeof value === 'function' ? '[fn]' : value))

const { module } = loadClient()

const SKILL = {
  path: 'demo-skill',
  id: 'demo-skill',
  name: '示例技能',
  description: '演示运行时',
  body: '# 示例\n\n## 脚本\n跑它。',
  uses: 1,
  helped: 1,
  hurt: 0,
  openObstacles: 0,
  packageFiles: 3,
  packageBytes: 1024,
  status: 'trial',
  volatility: 'perishable',
  globalRegistered: false,
  files: ['scripts/run.py'],
  runtime: {
    dir: 'C:/exp/skills/demo-skill',
    skillFile: 'C:/exp/skills/demo-skill/SKILL.md',
    scripts: [{ path: 'scripts/run.py', abs: 'C:/exp/skills/demo-skill/scripts/run.py', bytes: 100, run: 'python "C:/exp/skills/demo-skill/scripts/run.py"' }],
    references: [{ path: 'references/a.md', abs: 'C:/exp/skills/demo-skill/references/a.md', bytes: 10 }],
    usage: '自带脚本优先',
  },
  bodyHash: 'abcdef0123456789ffff',
}

const RECALL_RESULT = {
  mode: 'advantage',
  intent: '给忆痕补 UI',
  note: '按 JitRL 优势排序',
  brief: '',
  lifecycleNote: '有 2 条候选是待复核的历史经验（stale）：只作参考。',
  applicabilityNote: '有 1 条经验的适用范围与当前运行环境不匹配，已默认隐藏。',
  tagShadow: {
    queryTags: { object: ['DSH插件'], action: ['UI更新'], topic: [], quality: [] },
    tagTop: [{ id: 'e1', intent: '给忆痕加 UI', matchedTags: ['DSH插件', 'UI更新'], score: 0.81, stale: false }],
    typeRoutingTop: ['e1'],
    overlapAt5: 1,
    note: '影子说明：只看标签',
  },
  skill: {
    id: 'demo-skill',
    name: '示例技能',
    description: '演示命中自查',
    body: '# 示例正文',
    runtime: { dir: 'C:/exp/skills/demo-skill', scripts: [{ path: 'scripts/run.py', run: 'python run.py' }] },
    match: { matchedTerms: ['忆痕', 'UI'], selfCheck: '明显无关就是错配，换更具体的 intent 重试。' },
  },
  candidates: [
    { id: 'c1', intent: '给忆痕补 UI', action: '改 client.js', outcome: 'success', G: 0.8, applicability: 'mismatch' },
  ],
}

check('检索回执：生命周期回执、适用性说明、影子对照、命中自查、候选环境角标都渲染', () => {
  const text = serialize(module.Recall({ seedResult: RECALL_RESULT }))
  assert.ok(text.includes('有 2 条候选是待复核的历史经验'), 'lifecycleNote 没渲染')
  assert.ok(text.includes('适用范围与当前运行环境不匹配'), 'applicabilityNote 没渲染')
  assert.ok(text.includes('标签影子对照'), 'tagShadow 折叠块没渲染')
  assert.ok(text.includes('overlap@5 1/1'), 'overlap@5 没显示')
  assert.ok(text.includes('查询标签'), '查询标签没显示')
  assert.ok(text.includes('DSH插件'), 'queryTags 没显示')
  assert.ok(text.includes('命中 DSH插件、UI更新'), '影子 top 的命中标签没显示')
  assert.ok(text.includes('命中词'), '技能命中词没显示')
  assert.ok(text.includes('忆痕'), 'matchedTerms 没显示')
  assert.ok(text.includes('命中自查'), 'selfCheck 折叠没渲染')
  assert.ok(text.includes('环境不匹配'), '候选的环境不匹配角标没显示')
  assert.ok(text.includes('1 个可执行脚本'), '技能运行时目录/脚本数没显示')
})

check('技能详情：运行时卡（目录/命令/附件）、正文 hash 与目录资格', () => {
  const text = serialize(module.Skills({
    initialPath: 'demo-skill',
    seedSkills: [SKILL],
    seedSettings: { config: { skillCatalog: true, catalogMaxSkills: 5, catalogDescriptionChars: 300 } },
    onChanged: () => {},
  }))
  assert.ok(text.includes('运行时（召回时随正文交给模型）'), '运行时卡没渲染')
  assert.ok(text.includes('C:/exp/skills/demo-skill'), '技能目录没显示')
  assert.ok(text.includes('复制目录'), '目录复制入口没显示')
  assert.ok(text.includes('scripts/run.py'), '可执行命令没显示')
  assert.ok(text.includes('复制命令'), '命令复制入口没显示')
  assert.ok(text.includes('references/a.md'), '附件清单没显示')
  assert.ok(text.includes('abcdef0123456789'), 'bodyHash 没显示')
  assert.ok(text.includes('目录资格 有（上限 5 条'), '目录资格没显示')
  assert.ok(text.includes('复制 hash'), 'hash 复制入口没显示')
})

check('技能详情：固化进度按 kernel 同口径（还差几次 / 已固化 / 障碍）', () => {
  const render = (row) => serialize(module.Skills({
    initialPath: 'demo-skill',
    seedSkills: [row],
    seedSettings: { config: { skillCatalog: true } },
    onChanged: () => {},
  }))
  const trial = render({ ...SKILL, uses: 1, helped: 1, hurt: 0, openObstacles: 0 })
  assert.ok(trial.includes('固化进度：uses 1 · helped 1 · hurt 0'), '固化计数没显示')
  assert.ok(trial.includes('距固化：还差 2 次 helped'), '没有「还差几次」')
  const solid = render({ ...SKILL, uses: 3, helped: 3, hurt: 0, openObstacles: 0 })
  assert.ok(solid.includes('已固化（≥3 次结案且 helped 比例 ≥0.8）'), '达标没显示已固化')
  const blocked = render({ ...SKILL, uses: 5, helped: 4, hurt: 1, openObstacles: 2 })
  assert.ok(blocked.includes('有 2 个未解障碍'), '障碍没拦固化')
  const noRuntime = render({ ...SKILL, runtime: null, bodyHash: '' })
  assert.ok(noRuntime.includes('运行时：未登记'), '无 runtime 时没给明确说明')
  assert.ok(noRuntime.includes('正文 未计算'), '无 bodyHash 时没给明确说明')
})

check('B7：/skills 行带 runtime 与 bodyHash（真实目录才给运行时）', () => {
  const source = createMockSource()
  const data = buildSkills(source)
  assert.ok(Array.isArray(data.skills) && data.skills.length > 0, 'mock 技能列表为空')
  assert.ok(data.skills.every((row) => 'runtime' in row), '/skills 行缺 runtime 字段')
  assert.ok(data.skills.every((row) => typeof row.bodyHash === 'string' && row.bodyHash.length > 0), '/skills 行缺 bodyHash')
  assert.ok(data.skills.every((row) => row.runtime === null || (typeof row.runtime === 'object' && typeof row.runtime.dir === 'string')), 'runtime 形状不对')
})

check('B11：/skills 返回沉淀 / 导入 / 待固化三项口径，行带 source', () => {
  const source = createMockSource()
  const data = buildSkills(source)
  assert.ok(data.catalog && typeof data.catalog === 'object', '/skills 缺 catalog')
  const { derived, imported, drafts, total } = data.catalog
  assert.equal(total, data.skills.length, 'catalog.total 与行数不一致')
  assert.equal(derived + imported + drafts, total, '三项没有加总到总数')
  assert.ok(typeof data.catalog.groups === 'number', 'catalog 缺 groups')
  assert.ok(data.skills.every((row) => ['derived', 'import', 'draft'].includes(row.source)), '/skills 行缺 source 三分')
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exitCode = 1
