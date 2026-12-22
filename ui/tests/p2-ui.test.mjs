/**
 * P2（0.22.0）UI 回归：复核到期清单 / 自动记录关闭提示 / skillBodyMode 设置。
 *
 * Run: node ui/tests/p2-ui.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { SETTINGS_SPEC } from '../shell.js'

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
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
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
    URL, URLSearchParams, console, setTimeout, clearTimeout,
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

function deepRender(node, depth = 0) {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child) => deepRender(child, depth + 1))
  if (depth > 30) return '[deep]'
  if (typeof node.type === 'function') return deepRender(node.type(node.props || {}), depth + 1)
  return { ...node, children: Array.isArray(node.children) ? node.children.map((child) => deepRender(child, depth + 1)) : node.children }
}
const serialize = (tree) => JSON.stringify(deepRender(tree), (key, value) => (typeof value === 'function' ? '[fn]' : value))

const { module, source } = loadClient()

const DUE_ROWS = [
  { id: 'e1', intent: '到期的经验 A', family: '开发', reviewAfter: '2026-11-01T00:00:00.000Z', lifecycle: { state: 'stale' } },
  { id: 'e2', intent: '到期的经验 B', family: '办公', reviewAfter: '2026-11-02T00:00:00.000Z', lifecycle: { state: 'active' }, reviewDue: true },
]

const STALE_SKILL = {
  path: 'demo-skill', id: 'demo-skill', name: '到期技能', description: '演示', body: '# x',
  uses: 1, helped: 1, hurt: 0, openObstacles: 0, packageFiles: 0, packageBytes: 0,
  status: 'trial', volatility: 'perishable', reviewDue: true, reviewAfter: '2026-11-01T00:00:00.000Z',
  runtime: null, bodyHash: 'abcdef0123456789ffff',
}

check('ReviewDuePanel：列出到期项、单条与批量按钮都在', () => {
  const text = serialize(module.ReviewDuePanel({ rows: DUE_ROWS, kind: '经验' }))
  assert.ok(text.includes('到期的经验 A'), '到期项没列出来')
  assert.ok(text.includes('到期的经验 B'), '第二条到期项没列出来')
  assert.ok(text.includes('确认仍有效'), '缺少确认按钮')
  assert.ok(text.includes('标待复核'), '缺少标待复核按钮')
  assert.ok(text.includes('建议复核'), '缺少建议复核时间')
  assert.ok(text.includes('已选 0 条'), '缺少批量选择计数')
  assert.ok(text.includes('经验 · 开发'), '类型/种类没显示')
})

check('ReviewDuePanel：技能用 skill: 前缀作为复核 id', () => {
  const text = serialize(module.ReviewDuePanel({ rows: [{ ...STALE_SKILL, intent: undefined }], kind: '技能', idOf: (row) => `skill:${row.id}` }))
  assert.ok(text.includes('skill:demo-skill'), '技能复核 id 没带 skill: 前缀')
  assert.ok(text.includes('到期技能'), '技能名没显示')
})

check('到期复核入口：经验页按 due=1 拉清单，技能页按 reviewDue/stale 推导', () => {
  assert.ok(source.includes('/experiences?due=1'), '经验页没有按 due=1 请求到期清单')
  assert.ok(source.includes('到期复核 ${dueRows.length}'), '经验页没有到期复核入口')
  assert.ok(source.includes("row.reviewDue === true || lifecycleStateOf(row) === 'stale'"), '技能页没有按 reviewDue/stale 推导到期项')
  assert.ok(source.includes('到期复核 ${dueSkillRows.length}'), '技能页没有到期复核入口')
  assert.ok(source.includes('`skill:${row.id || row.path}`'), '技能批量复核没加 skill: 前缀')
})

check('概览：autoRecord=false 时给出「自动沉淀已关闭」提示，开时不出现', () => {
  const off = serialize(module.Overview({ state: {}, seedSettings: { config: { autoRecord: false } }, onGo: () => {}, onOpen: () => {} }))
  assert.ok(off.includes('自动沉淀已关闭'), '关闭自动沉淀时概览没有提示')
  const on = serialize(module.Overview({ state: {}, seedSettings: { config: { autoRecord: true } }, onGo: () => {}, onOpen: () => {} }))
  assert.equal(on.includes('自动沉淀已关闭'), false, '开着自动沉淀时不该提示')
})

check('设置：skillBodyMode 是 enum，sections/full/clip 三档且默认 sections', () => {
  const field = SETTINGS_SPEC.config.find((item) => item.key === 'skillBodyMode')
  assert.ok(field, 'SETTINGS_SPEC 里没有 skillBodyMode')
  assert.equal(field.type, 'enum')
  assert.deepEqual(field.values, ['sections', 'full', 'clip'])
  assert.equal(typeof field.labels.sections, 'string')
  assert.equal(typeof field.labels.full, 'string')
  assert.equal(typeof field.labels.clip, 'string')
  assert.match(field.hint, /默认 sections/)
  assert.ok(typeof field.tip === 'string' && field.tip.length > 8, 'skillBodyMode 缺 tip')
})

check('技能页：到期技能入口显示数量（seed 数据可渲染）', () => {
  const text = serialize(module.Skills({
    initialPath: 'demo-skill',
    seedSkills: [STALE_SKILL],
    seedSettings: { config: { skillCatalog: true } },
    onChanged: () => {},
  }))
  assert.ok(text.includes('到期复核 1'), '技能页没有显示到期数量')
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exitCode = 1
