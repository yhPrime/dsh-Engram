/**
 * 0.20.0 第三轮独立复验 · 复核入口随 GAM 口径下线
 *
 * 原第二/三轮审计渲染详情面板的复核按钮矩阵（verify/stale/retire/revive）；
 * GAM 口径下人工复核入口已随「经验」页一起退场，只读层级预览不再出现任何复核按钮。
 * 改为审计 client.js 的导出面与产物文本：旧入口不得存在，新页面必须挂载。
 * Run: node ui/tests/audit-020-round3-ui.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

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
    return { type, props: props || {}, children }
  },
  useState(initial) {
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
  assert.ok(moduleConfig !== null)
  return { exports: moduleConfig.factory((name) => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return { IconChecklistOutlineRegular: (props) => ({ type: 'icon', props }) }
    throw new Error(`unexpected require: ${name}`)
  }), source }
}

const { exports: module, source } = loadClient()

check('旧详情面板/记录/冷档导出已全部移除', () => {
  assert.equal(module.DetailPane, undefined, 'DetailPane 仍被导出')
  assert.equal(module.Record, undefined, 'Record 仍被导出')
  assert.equal(module.Cold, undefined, 'Cold 仍被导出')
})

check('记忆层级页已挂载为只读预览（Experiences 导出）', () => {
  assert.equal(typeof module.Experiences, 'function', '缺 Experiences 导出')
  const inner = typeof module.Experiences
  assert.equal(inner, 'function')
})

check('复核按钮四词不再出现在记忆层级页', () => {
  const page = fs.readFileSync(path.join(root, '..', 'client', '35-experiences.js'), 'utf8')
  for (const word of ['确认仍有效', '标待复核', '退休', '恢复']) {
    assert.equal(page.includes(word), false, `层级页仍含「${word}」`)
  }
})

check('记忆页说明「记忆由会话自动沉淀」可见', () => {
  assert.ok(source.includes('记忆由会话自动沉淀'), '缺自动沉淀说明')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)