#!/usr/bin/env node
/**
 * 关系图「JS 侧帧耗时」离线真机基准：用假 DOM + 假 React 驱动 client.js 里真实的
 * Graph 组件跑它自己的 draw 循环，读组件自己写的 window.__engGraph（同一套阶段计时器）。
 *
 * 这不是浏览器帧率：canvas 被换成记账桩，没有真实光栅化/合成，所以绝对毫秒远小于
 * 真机。能比的是「同一个夹具、同一套计时器下两个构建的 JS 阶段耗时与 canvas 调用次数」
 * —— 也就是本项目 P1 改的那些点（渐变缓存、颜色换算、暗角预渲染）。
 *
 * 用法：node tools/framebench/frame-bench.mjs [--client <client.js>] [--frames 300] [--warmup 300] [--fast] [--json]
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { performance as nodePerf } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const CLIENT = (() => {
  const i = process.argv.indexOf('--client')
  if (i >= 0 && process.argv[i + 1]) return path.resolve(process.argv[i + 1])
  const first = process.argv[2]
  if (first && !first.startsWith('--')) return path.resolve(first)
  return path.resolve('client.js')
})()
const FRAMES = (() => {
  const i = process.argv.indexOf('--frames')
  const n = i >= 0 ? Number(process.argv[i + 1]) : 90
  return Number.isFinite(n) && n >= 30 ? Math.trunc(n) : 90
})()
const JSON_ONLY = process.argv.includes('--json')
const ATOMICS = (() => {
  const i = process.argv.indexOf('--atomics')
  const n = i >= 0 ? Math.round(Number(process.argv[i + 1])) : null
  return Number.isFinite(n) && n > 0 ? n : null
})()
const WARMP = (() => {
  const i = process.argv.indexOf('--warmup')
  const n = i >= 0 ? Number(process.argv[i + 1]) : 200
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 200
})()

const BT = String.fromCharCode(96)
const now = () => nodePerf.now()

/* ---------------- 夹具：与 GET /gam 同形（14 主题 / 216 原子 / 794 边） ---------------- */
function buildGamFixture(atomicTarget = null) {
  const themeNames = ['课程与课件', '研学活动', '图形与界面', '检索与记忆', '构建与发布', '测试与验证', '数据处理', '工具与环境', '协作与流程', '内容与文案', '性能与观测', '配置与设置', '问题排查', '其他经验']
  const baseCounts = [20, 19, 18, 17, 17, 16, 16, 15, 15, 14, 14, 13, 12, 10]
  const baseTotal = baseCounts.reduce((sum, n) => sum + n, 0)
  // --atomics 让基准能覆盖真实数据量：按原主题权重等比放大，再把尾差补到最后一个主题，
  // 保证原子总数严格等于目标值。默认仍用 216 的原始夹具，历史基准可比。
  const themeCounts = (() => {
    if (atomicTarget === null || atomicTarget === baseTotal) return baseCounts
    const target = Math.max(themeNames.length, Math.round(atomicTarget))
    const scaled = baseCounts.map((n) => Math.max(1, Math.round((n / baseTotal) * target)))
    let sum = scaled.reduce((acc, n) => acc + n, 0)
    while (sum < target) { scaled[scaled.length - 1] += 1; sum += 1 }
    while (sum > target) {
      const index = scaled.findIndex((n, i) => n > 1 && i !== scaled.length - 1)
      scaled[index] -= 1
      sum -= 1
    }
    return scaled
  })()
  const labels = [
    '给研学课 PPT 插一页深蓝渐变封面',
    '把检索器改成两阶段召回并补回归断言',
    '关系星图节点阶段耗时压到四毫秒以内',
    '记忆图谱按主题归纳后保留原子原文',
    '把技能定义模板化后批量生成',
    '构建发布树并核对装机副本哈希',
  ]
  const day = 86400000
  const base = Date.parse('2026-12-12T10:00:00+08:00')
  const themes = []
  const atomics = []
  const edges = []

  themeNames.forEach((title, index) => {
    const id = 'theme:t' + String(index + 1).padStart(2, '0')
    themes.push({
      nodeId: id,
      granularity: 'theme',
      kind: 'memory',
      title,
      statement: title + '下的归纳主题',
      pinned: index === 0,
      updatedAt: new Date(base - index * day).toISOString(),
    })
    edges.push({ from: 'root', to: { kind: 'node', id }, role: 'root', resolved: true })
  })

  let cursor = 0
  themeCounts.forEach((count, themeIndex) => {
    const themeId = themes[themeIndex].nodeId
    for (let i = 0; i < count; i += 1) {
      const id = 'atomic:a' + String(cursor + 1).padStart(3, '0')
      atomics.push({
        nodeId: id,
        granularity: 'atomic',
        kind: 'memory',
        title: labels[cursor % labels.length] + ' #' + cursor,
        statement: '关于' + themeNames[themeIndex] + '的一条原子记忆，保留原话与当时的判断。',
        updatedAt: new Date(base - (cursor % 90) * day).toISOString(),
        attributes: {
          experienceId: 'exp:e' + String(cursor).padStart(6, '0'),
          intent: labels[cursor % labels.length],
          action: '记录经验',
          outcome: ['success', 'accepted', 'partial', 'failed', 'corrected', 'unknown'][cursor % 6],
          typeName: '类型' + (cursor % 12),
          family: themeNames[themeIndex],
          G: ((cursor % 21) - 10) / 10,
          tags: ['主题' + themeIndex],
        },
      })
      edges.push({ from: themeId, to: { kind: 'node', id }, role: 'theme', resolved: true })
      cursor += 1
    }
  })

  // 原子间线索边保留在原始边里，但 gamGraphData 只取 role=theme 的顶层关系。
  const labelEdgeCount = atomicTarget === null ? 564 : Math.max(1, Math.round(atomics.length * 2.6))
  for (let i = 0; i < labelEdgeCount; i += 1) {
    const source = atomics[i % atomics.length].nodeId
    const target = atomics[(i * 7 + 3) % atomics.length].nodeId
    edges.push({ from: source, to: { kind: 'node', id: target }, role: 'label', resolved: true })
  }

  return {
    status: 'ok',
    counts: { nodes: themes.length + atomics.length, themes: themes.length, atomics: atomics.length, edges: edges.length },
    themes,
    atomics,
    edges,
  }
}

/* ---------------- 假 canvas ---------------- */
function makeCtxCounters() {
  return Object.create(null)
}
const fmtArg = (value) => {
  if (value === null || value === undefined) return String(value)
  if (typeof value === 'number') return String(Math.round(value * 1e4) / 1e4)
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'object' && Array.isArray(value.__stops)) return 'grad[' + value.__stops.map((stop) => stop[0] + ':' + stop[1]).join(';') + ']'
  if (typeof value === 'object' && 'a' in value && 'f' in value) return 'm[' + [value.a, value.b, value.c, value.d, value.e, value.f].map(fmtArg).join(',') + ']'
  if (typeof value === 'object' && 'width' in value) return 'text[' + value.width + ']'
  try { return JSON.stringify(value) } catch { return String(value) }
}
function makeCtx(counters) {
  const rec = counters.__rec
  const push = (line) => { if (rec) rec.push(line) }
  const gradient = (kind, args) => {
    counters.createGradient = (counters.createGradient || 0) + 1
    const stops = []
    const object = {
      __stops: stops,
      addColorStop(offset, color) {
        counters.addColorStop = (counters.addColorStop || 0) + 1
        stops.push([fmtArg(offset), fmtArg(color)])
        push('stop ' + fmtArg(offset) + ' ' + fmtArg(color))
      },
    }
    push(kind + '(' + args.map(fmtArg).join(',') + ')')
    return object
  }
  const target = {
    canvas: null,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    direction: 'ltr',
    shadowBlur: 0,
    shadowColor: 'rgba(0, 0, 0, 0)',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: 'none',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'low',
    createRadialGradient(...args) { counters.createRadialGradient = (counters.createRadialGradient || 0) + 1; return gradient('radial', args) },
    createLinearGradient(...args) { counters.createLinearGradient = (counters.createLinearGradient || 0) + 1; return gradient('linear', args) },
    createPattern(...args) { counters.createPattern = (counters.createPattern || 0) + 1; push('pattern(' + args.map(fmtArg).join(',') + ')'); return { __stops: [] } },
    measureText(text) { counters.measureText = (counters.measureText || 0) + 1; const result = { width: String(text).length * 11 }; push('measureText ' + fmtArg(String(text)) + ' -> ' + result.width); return result },
    getTransform() { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } },
    isPointInPath() { return false },
    getImageData() { return { data: new Uint8ClampedArray(4), width: 1, height: 1 } },
  }
  return new Proxy(target, {
    get(t, prop) {
      if (prop in t) return t[prop]
      if (typeof prop === 'symbol') return undefined
      return function (...args) {
        counters[prop] = (counters[prop] || 0) + 1
        if (rec) rec.push(String(prop) + '(' + args.map(fmtArg).join(',') + ')')
      }
    },
    set(t, prop, value) {
      if (rec && prop !== 'canvas') rec.push(String(prop) + '=' + fmtArg(value))
      t[prop] = value
      return true
    },
  })
}

const RECT = { width: 793, height: 603, left: 0, top: 0, right: 793, bottom: 603, x: 0, y: 0 }

/** 无计数分支用的原型：所有 canvas 方法都是共享的 no-op，避免 Proxy 陷阱开销压过被测代码。 */
const CTX_METHODS = ['advanced', 'arc', 'arcTo', 'beginPath', 'bezierCurveTo', 'clearRect', 'clip', 'closePath',
  'drawFocusIfNeeded', 'drawImage', 'ellipse', 'fill', 'fillRect', 'fillText', 'getLineDash', 'isPointInPath',
  'isPointInStroke', 'lineTo', 'moveTo', 'putImageData', 'quadraticCurveTo', 'rect', 'resetTransform', 'restore',
  'rotate', 'roundRect', 'save', 'scale', 'scrollPathIntoView', 'setLineDash', 'setTransform', 'stroke', 'strokeRect',
  'strokeText', 'transform', 'translate', 'createImageData', 'drawFocusIfNeeded']
const CTX_PROTO = {}
for (const name of CTX_METHODS) CTX_PROTO[name] = function () { return undefined }
CTX_PROTO.measureText = function (text) { return { width: String(text).length * 11 } }
CTX_PROTO.getTransform = function () { return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } }
CTX_PROTO.isPointInPath = function () { return false }
CTX_PROTO.getImageData = function () { return { data: new Uint8ClampedArray(4), width: 1, height: 1 } }
CTX_PROTO.createImageData = function () { return { data: new Uint8ClampedArray(4), width: 1, height: 1 } }
CTX_PROTO.createLinearGradient = function () { return { addColorStop() {} } }
CTX_PROTO.createRadialGradient = function () { return { addColorStop() {} } }
CTX_PROTO.createPattern = function () { return {} }

function makeFastCtx() {
  const ctx = Object.create(CTX_PROTO)
  ctx.canvas = null
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = '#000000'
  ctx.strokeStyle = '#000000'
  ctx.lineWidth = 1
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'miter'
  ctx.miterLimit = 10
  ctx.font = '10px sans-serif'
  ctx.textAlign = 'start'
  ctx.textBaseline = 'alphabetic'
  ctx.direction = 'ltr'
  ctx.shadowBlur = 0
  ctx.shadowColor = 'rgba(0, 0, 0, 0)'
  ctx.shadowOffsetX = 0
  ctx.shadowOffsetY = 0
  ctx.filter = 'none'
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'low'
  return ctx
}

/** 真 Skia 画布注入：给假 canvas 元素接一块 @napi-rs/canvas 的离屏画布，"width/height"
 *  赋值同步到真画布，getContext 返回真 2D ctx。用于逐像素 diff（tools/framebench/pixel-diff.mjs）。 */
function attachRealCanvas(element, module, created) {
  const real = module.createCanvas(1, 1)
  created.push(real)
  let w = 1
  let h = 1
  Object.defineProperty(element, 'width', {
    configurable: true,
    get: () => w,
    set: (value) => { w = Math.max(1, Math.round(Number(value) || 1)); real.width = w },
  })
  Object.defineProperty(element, 'height', {
    configurable: true,
    get: () => h,
    set: (value) => { h = Math.max(1, Math.round(Number(value) || 1)); real.height = h },
  })
  const ctx = real.getContext('2d')
  // 应用层把「离屏 surface」当 canvas 元素用（document.createElement('canvas')），drawImage 收到的是
  // 假元素而不是真画布；这里把它换成 __realCanvas，其余参数原样透传给 Skia。
  const drawImage = ctx.drawImage.bind(ctx)
  ctx.drawImage = (image, ...args) => drawImage(image && image.__realCanvas ? image.__realCanvas : image, ...args)
  element.getContext = () => ctx
  element.toDataURL = () => 'data:image/png;base64,' + real.toBuffer('image/png').toString('base64')
  element.transferControlToOffscreen = () => ({})
  element.__realCanvas = real
  return element
}

function makeElement(tag, counters) {
  const style = {}
  const element = {
    tagName: String(tag).toUpperCase(),
    nodeName: String(tag).toUpperCase(),
    style,
    dataset: {},
    attributes: {},
    childNodes: [],
    children: [],
    className: '',
    id: '',
    textContent: '',
    innerHTML: '',
    offsetWidth: 793,
    offsetHeight: 603,
    clientWidth: 793,
    clientHeight: 603,
    appendChild(child) { element.childNodes.push(child); element.children.push(child); return child },
    insertBefore(child) { return element.appendChild(child) },
    removeChild(child) { const i = element.children.indexOf(child); if (i >= 0) element.children.splice(i, 1); return child },
    setAttribute(key, value) { element.attributes[key] = String(value) },
    getAttribute(key) { return key in element.attributes ? element.attributes[key] : null },
    removeAttribute(key) { delete element.attributes[key] },
    hasAttribute(key) { return key in element.attributes },
    listeners: Object.create(null),
    addEventListener(type, handler) {
      if (typeof handler !== 'function') return
      const list = element.listeners[type] || (element.listeners[type] = [])
      if (!list.includes(handler)) list.push(handler)
    },
    removeEventListener(type, handler) {
      const list = element.listeners[type]
      if (!list) return
      const index = list.indexOf(handler)
      if (index >= 0) list.splice(index, 1)
    },
    dispatchEvent() { return true },
    getBoundingClientRect() { return RECT },
    getClientRects() { return [RECT] },
    contains() { return false },
    closest() { return null },
    matches() { return false },
    querySelector() { return null },
    querySelectorAll() { return [] },
    focus() {},
    blur() {},
    click() {},
    scrollIntoView() {},
    setPointerCapture() {},
    releasePointerCapture() {},
    cloneNode() { return makeElement(tag, counters) },
    animate() { return { cancel() {}, finished: Promise.resolve() } },
  }
  if (String(tag).toLowerCase() === 'canvas') {
    if (counters.__realCanvasModule) {
      attachRealCanvas(element, counters.__realCanvasModule, counters.__realCanvases)
    } else {
      element.width = 0
      element.height = 0
      element.getContext = () => (counters.__instrument === false ? makeFastCtx() : makeCtx(counters))
      element.toDataURL = () => 'data:image/png;base64,'
      element.transferControlToOffscreen = () => ({})
    }
  }
  return element
}

/* ---------------- React 桩 ---------------- */
function makeReact() {
  const hooks = { index: 0, states: [], refs: [], memo: [], cbs: [], deps: [] }
  const dirty = { value: false }
  let effects = []

  const sameDeps = (a, b) => {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false
    return true
  }
  const beginRender = () => { hooks.index = 0; effects = [] }
  const takeEffects = () => { const list = effects; effects = []; return list }
  const reset = () => { hooks.index = 0; hooks.states.length = 0; hooks.refs.length = 0; hooks.memo.length = 0; hooks.cbs.length = 0; hooks.deps.length = 0; effects = []; dirty.value = false }

  const api = {
    createElement(type, props, ...children) {
      const merged = Object.assign({}, props || {})
      if (children.length === 1) merged.children = children[0]
      else if (children.length > 1) merged.children = children
      return { type, props: merged, key: merged.key === undefined ? null : merged.key }
    },
    Fragment: Symbol.for('react.fragment'),
    useState(initial) {
      const i = hooks.index++
      if (!(i in hooks.states)) hooks.states[i] = typeof initial === 'function' ? initial() : initial
      const set = (value) => {
        hooks.states[i] = typeof value === 'function' ? value(hooks.states[i]) : value
        dirty.value = true
      }
      return [hooks.states[i], set]
    },
    useReducer(reducer, initial, init) {
      const i = hooks.index++
      if (!(i in hooks.states)) hooks.states[i] = init ? init(initial) : initial
      const dispatch = (action) => { hooks.states[i] = reducer(hooks.states[i], action); dirty.value = true }
      return [hooks.states[i], dispatch]
    },
    useRef(value) {
      const i = hooks.index++
      if (!(i in hooks.refs)) hooks.refs[i] = { current: value }
      return hooks.refs[i]
    },
    useEffect(fn, deps) {
      const i = hooks.index++
      const key = 'e' + i
      if (typeof hooks.deps[key] === 'undefined' || !sameDeps(hooks.deps[key], deps)) {
        hooks.deps[key] = deps ? deps.slice() : undefined
        effects.push(fn)
      }
    },
    useLayoutEffect(fn, deps) { api.useEffect(fn, deps) },
    useInsertionEffect() {},
    useCallback(fn, deps) {
      const i = hooks.index++
      const slot = hooks.cbs[i]
      if (!slot || !sameDeps(slot.deps, deps)) { hooks.cbs[i] = { fn, deps: deps ? deps.slice() : undefined }; return fn }
      return slot.fn
    },
    useMemo(fn, deps) {
      const i = hooks.index++
      const slot = hooks.memo[i]
      if (!slot || !sameDeps(slot.deps, deps)) { hooks.memo[i] = { value: fn(), deps: deps ? deps.slice() : undefined }; return hooks.memo[i].value }
      return slot.value
    },
    useContext(ctx) { return ctx && ctx.__default !== undefined ? ctx.__default : null },
    useId() { return 'id-' + Math.random().toString(36).slice(2) },
    useImperativeHandle() {},
    useDebugValue() {},
    useSyncExternalStore(subscribe, getSnapshot) { return getSnapshot() },
    useTransition() { return [false, (fn) => fn()] },
    useDeferredValue(value) { return value },
    memo(component) { return component },
    forwardRef(fn) { return function forwarded(props) { return fn(props, { current: null }) } },
    createContext(defaultValue) { return { Provider: 'Provider', Consumer: 'Consumer', __default: defaultValue } },
    cloneElement(element, props) { return { type: element.type, props: Object.assign({}, element.props, props), key: element.key } },
    Children: { map: (children, fn) => (Array.isArray(children) ? children.map(fn) : children == null ? children : fn(children)) },
  }
  api.beginRender = beginRender
  api.takeEffects = takeEffects
  api.resetHooks = reset
  api.isDirty = () => dirty.value
  api.clearDirty = () => { dirty.value = false }
  return api
}

/* ---------------- 沙箱 ---------------- */
export function createSandbox({ data, settings, counters, react }) {
  const rect = Object.assign({}, RECT)
  const sandbox = {
    console,
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    Reflect,
    Proxy,
    Symbol,
    Number,
    String,
    Boolean,
    Error,
    TypeError,
    Uint8ClampedArray,
    Float32Array,
    Int32Array,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    performance: { now: () => nodePerf.now() },
    devicePixelRatio: 1.38,
    location: { search: counters.__instrument === false ? '' : '?graphPerf=1', href: 'http://127.0.0.1:59602/', pathname: '/', hash: '#graph' },
    localStorage: (() => {
      const store = new Map()
      return {
        getItem: (key) => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => { store.set(key, String(value)) },
        removeItem: (key) => { store.delete(key) },
        clear: () => store.clear(),
        key: (i) => Array.from(store.keys())[i] || null,
        get length() { return store.size },
      }
    })(),
    fetch: async (url) => {
      const target = String(url)
      const payload = target.endsWith('/settings') ? { ui: settings || {} } : data
      return { ok: true, status: 200, json: async () => ({ ok: true, data: payload }) }
    },
    IntersectionObserver: undefined,
    MutationObserver: class { constructor() {} observe() {} disconnect() {} takeRecords() { return [] } },
    ResizeObserver: class { constructor() {} observe() {} disconnect() {} },
    requestAnimationFrame: null,
    cancelAnimationFrame: null,
    getComputedStyle: () => ({ getPropertyValue: () => '', backgroundColor: 'rgb(8, 12, 20)' }),
  }
  sandbox.__listeners = Object.create(null)
  sandbox.addEventListener = (type, handler) => {
    if (typeof handler !== 'function') return
    const list = sandbox.__listeners[type] || (sandbox.__listeners[type] = [])
    if (!list.includes(handler)) list.push(handler)
  }
  sandbox.removeEventListener = (type, handler) => {
    const list = sandbox.__listeners[type]
    if (!list) return
    const index = list.indexOf(handler)
    if (index >= 0) list.splice(index, 1)
  }
  sandbox.dispatchEvent = () => true
  sandbox.innerWidth = 1440
  sandbox.innerHeight = 900
  sandbox.matchMedia = (query) => ({ matches: false, media: String(query), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  sandbox.scrollTo = () => {}
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  sandbox.self = sandbox
  sandbox.document = {
    hidden: false,
    visibilityState: 'visible',
    fullscreenElement: null,
    baseURI: 'http://127.0.0.1:59602/',
    body: makeElement('body', counters),
    documentElement: makeElement('html', counters),
    head: makeElement('head', counters),
    createElement: (tag) => makeElement(tag, counters),
    createElementNS: (ns, tag) => makeElement(tag, counters),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    getElementsByTagName: () => [],
    contains: () => false,
    exitFullscreen: async () => {},
    __counters: counters,
  }
  sandbox.document.__rect = rect
  // 图里的尘埃/粒子在挂载时用 Math.random 撒点（client/70-graph.js:376–385），
  // 不固定种子的话两次画法对不上，画法 diff 就没法做。
  let seed = 0x9e3779b9
  const mathCopy = Object.create(null)
  for (const key of Object.getOwnPropertyNames(Math)) mathCopy[key] = Math[key]
  sandbox.Math = Object.assign(mathCopy, {
    random() {
      seed = (seed + 0x6d2b79f5) >>> 0
      let t = seed
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    },
  })
  sandbox.__ModuleLoader__ = { load(config) { sandbox.__moduleConfig = config } }
  return sandbox
}

function attachRefs(element, counters) {
  if (element === null || typeof element !== 'object') return
  if (Array.isArray(element)) { element.forEach((child) => attachRefs(child, counters)); return }
  const props = element.props || {}
  const ref = props.ref
  if (ref !== null && typeof ref === 'object' && 'current' in ref) {
    if (ref.current === null || ref.current === undefined) {
      const isCanvas = String(element.type).toLowerCase() === 'canvas'
      ref.current = makeElement(isCanvas ? 'canvas' : 'div', counters)
    }
    if (String(element.type).toLowerCase() === 'canvas') {
      const el = ref.current
      if (typeof el.getContext !== 'function') {
        el.getContext = () => makeCtx(counters)
        el.width = 0
        el.height = 0
      }
    }
  }
  const children = props.children
  if (children === undefined) return
  if (Array.isArray(children)) children.forEach((child) => attachRefs(child, counters))
  else if (typeof children === 'object') attachRefs(children, counters)
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

export async function runFrameBench({
  clientPath,
  frames = FRAMES,
  warmup = WARMP,
  settings = {},
  instrument = true,
  record = false,
  atomicTarget = null,
  // 真 Skia 画布（注入 @napi-rs/canvas 模块）：像素级 diff / 截图用，见 pixel-diff.mjs
  realCanvas = null,
  // 像素 diff 必须逐像素可复现：把 performance.now 钉在假时钟上，否则动画相位漂移
  pinClock = false,
}) {
  const source = fs.readFileSync(clientPath, 'utf8')
  const counters = makeCtxCounters()
  counters.__instrument = instrument
  if (realCanvas) {
    counters.__realCanvasModule = realCanvas
    counters.__realCanvases = []
  }
  if (record) {
    counters.__rec = []
    counters.__marks = []
  }
  const data = buildGamFixture(atomicTarget)
  const react = makeReact()
  const sandbox = createSandbox({ data, settings, counters, react })
  const rafQueue = new Map()
  let rafSeq = 0
  // 像素 diff 要求两次渲染的动画相位完全一致：pinClock 时用固定起点，否则用真实时间
  const clock = { now: pinClock ? 1_000_000 : nodePerf.now() + 16 }
  // 画法 diff 要求逐像素可复现：record 模式下把 performance.now 也钉在假时钟上，
  // 否则挂载到开泵之间的真实耗时会让 store.t 起点漂几毫秒，画出来的位置差零点几像素。
  if (record || pinClock) sandbox.performance = { now: () => clock.now, timeOrigin: 0, mark() {}, measure() {}, getEntriesByName: () => [] }
  sandbox.requestAnimationFrame = (cb) => { rafSeq += 1; rafQueue.set(rafSeq, cb); return rafSeq }
  sandbox.cancelAnimationFrame = (id) => { rafQueue.delete(id) }

  vm.createContext(sandbox)
  new vm.Script(source, { filename: path.basename(clientPath) }).runInContext(sandbox)
  const config = sandbox.__moduleConfig
  if (!config) throw new Error('client.js 没有注册 __ModuleLoader__')
  const createStub = (name) => {
    if (name === 'react') return react
    throw new Error('unexpected require: ' + name)
  }
  const mod = config.factory(createStub)
  if (typeof mod.Graph !== 'function') throw new Error('模块没有导出 Graph')

  // 渲染循环：直到 useLoad 的异步数据落地、effect 全部稳定
  let renders = 0
  for (let pass = 0; pass < 24; pass += 1) {
    react.clearDirty()
    react.beginRender()
    const element = mod.Graph({ onOpen: () => {} })
    attachRefs(element, counters)
    const effects = react.takeEffects()
    for (const fn of effects) {
      const cleanup = fn()
      if (typeof cleanup === 'function') { const c = cleanup; void c }
    }
    renders += 1
    await flush()
    if (!react.isDirty()) break
  }

  const canvas = sandbox.document.__counters.__canvasElement
  // 找 canvas：从渲染树里找 ref 指向的 canvas 元素
  // （attachRefs 把 canvasRef.current 填成 canvas 元素；再从 module 拿不到，故记录在 counters 上）
  const state = { framesDrawn: 0 }
  for (const key of Object.keys(counters)) if (!key.startsWith('__')) delete counters[key]

  const round2 = (value) => (value === null || value === undefined ? null : Math.round(value * 100) / 100)
  const percentile = (list, q) => {
    if (list.length === 0) return null
    const sorted = list.slice().sort((a, b) => a - b)
    const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)))
    return sorted[index]
  }
  // 每帧只计「回调里跑了多少毫秒」——不含我们的泵本身，也不含真实光栅化。
  // 预热必须够长：draw 是个超大函数，V8 要几十帧才优化到位，否则方差能到 3 倍。
  // app 的 draw 有 idle 降帧（client/70-graph.js:571–576）：距上次交互 >2s 就隔帧画。
  // 假时钟推进得很快，预热阶段就会触发，导致 clearRect 每帧只有 0.5 次。
  // 这里每 40 帧派发一个「光标在画布外」的 pointermove（hovered 保持 null，与未交互一致），
  // 只为刷新 lastInteraction（client/70-graph.js:439），不改变任何视觉状态。
  const canvasElement = counters.__canvasElement
  const nudgeInteraction = () => {
    const handlers = sandbox.__listeners.pointermove || []
    for (const handler of handlers) {
      handler({
        type: 'pointermove', target: canvasElement, currentTarget: sandbox,
        clientX: -60, clientY: -60, pageX: -60, pageY: -60, x: -60, y: -60,
        button: -1, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true,
        preventDefault() {}, stopPropagation() {},
      })
    }
  }
  const frameTimes = []
  const pump = (count, timed) => {
    for (let i = 0; i < count; i += 1) {
      if (i % 40 === 0) nudgeInteraction()
      if (timed && record && counters.__marks) counters.__marks.push(counters.__rec.length)
      const callbacks = Array.from(rafQueue.values())
      rafQueue.clear()
      const started = nodePerf.now()
      for (const cb of callbacks) cb(clock.now)
      const cost = nodePerf.now() - started
      if (timed) frameTimes.push(cost)
      clock.now += 16.7
      state.framesDrawn += 1
    }
  }
  pump(warmup, false)
  for (const key of Object.keys(counters)) if (!key.startsWith('__')) delete counters[key]
  if (record) {
    counters.__rec.length = 0
    counters.__marks.length = 0
  }
  const cpu0 = process.cpuUsage()
  pump(frames, true)
  const cpuUsed = process.cpuUsage(cpu0)
  const cpuTotalMs = (cpuUsed.user + cpuUsed.system) / 1000
  const sorted = frameTimes.slice().sort((a, b) => a - b)
  const trimLo = Math.floor(sorted.length * 0.1)
  const trimHi = Math.ceil(sorted.length * 0.9)
  const trimmed = sorted.slice(trimLo, trimHi)
  const sum = (list) => list.reduce((total, value) => total + value, 0)
  const frameMs = {
    p50: round2(percentile(sorted, 0.5)),
    p90: round2(percentile(sorted, 0.9)),
    mean: round2(sum(sorted) / Math.max(1, sorted.length)),
    trimmed: round2(sum(trimmed) / Math.max(1, trimmed.length)),
  }
  const sliceMedians = []
  for (let start = 0; start < frameTimes.length; start += 100) {
    const bin = frameTimes.slice(start, start + 100).sort((a, b) => a - b)
    sliceMedians.push(Math.round(bin[Math.floor(bin.length / 2)] * 100) / 100)
  }
  const last = sandbox.__engGraph || null
  const perFrame = {}
  for (const [key, value] of Object.entries(counters)) perFrame[key] = Math.round((value / frames) * 100) / 100
  return {
    client: clientPath,
    bytes: source.length,
    renders,
    warmup,
    framesDrawn: frames,
    nodes: last ? last.nodes : null,
    edges: last ? last.edges : null,
    size: last ? last.size : null,
    frameMs,
    cpuMs: round2(cpuTotalMs),
    cpuPerFrame: round2(cpuTotalMs / Math.max(1, frames)),
    appFrame: last ? last.frame : null,
    appP50: last ? last.p50 : null,
    appP95: last ? last.p95 : null,
    phases: last ? last.phases : null,
    counts: last ? last.counts : null,
    opsPerFrame: perFrame,
    sliceMedians,
    record: record ? { ops: counters.__rec, marks: counters.__marks } : null,
    // 真画布模式下按创建顺序给出每块离屏画布（0 通常是主画布，1 是暗角 surface）
    canvases: realCanvas
      ? counters.__realCanvases.map((canvas, index) => ({
        index,
        width: canvas.width,
        height: canvas.height,
        toPNG: () => canvas.toBuffer('image/png'),
        pixels: () => {
          const image = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
          return { data: image.data, width: canvas.width, height: canvas.height }
        },
      }))
      : null,
  }
}

const isMain = (() => { try { return path.resolve(process.argv[1] || '') === fileURLToPath(new URL(import.meta.url)) } catch { return false } })()
if (isMain) {
  const result = await runFrameBench({ clientPath: CLIENT, frames: FRAMES, warmup: WARMP, atomicTarget: ATOMICS, instrument: !process.argv.includes('--fast') })
  if (JSON_ONLY) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log('client  :', result.client)
    console.log('bytes   :', result.bytes, '| renders:', result.renders, '| frames:', result.framesDrawn)
    console.log('nodes   :', result.nodes, '| edges:', result.edges, '| size:', JSON.stringify(result.size))
    console.log('frameMs :', JSON.stringify(result.frameMs), '| warmup', result.warmup)
    console.log('app     : frame', result.appFrame, '| p50', result.appP50, '| p95', result.appP95)
    console.log('phases  :', JSON.stringify(result.phases))
    console.log('counts  :', JSON.stringify(result.counts))
    console.log('ops/frm :', JSON.stringify(result.opsPerFrame))
  }
}
