/**
 * exp-ui 客户端半测试：模块形状、插槽注册、图标尺寸与回退、渲染冒烟。
 * 用 vm 截获 window.__ModuleLoader__.load，用最小 React 桩让组件真跑一遍渲染。
 * Run: node tests/client.test.mjs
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

/** 宿主的图标组件（只看传参，不画）。 */
const primitivesStub = {
  IconChecklistOutlineRegular(props) {
    return { type: 'primitives-icon', props }
  },
}

/**
 * 载入客户端模块。
 * @param {{primitives?: boolean}} [options] - primitives=false 模拟旧宿主拿不到图标族。
 */
function loadClient(options = {}) {
  const source = fs.readFileSync(path.join(root, '..', 'client.js'), 'utf8')
  const withPrimitives = options.primitives !== false
  let moduleConfig = null
  let fetchCount = 0
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(config) {
          moduleConfig = config
        },
      },
      addEventListener() {},
      removeEventListener() {},
    },
    document: { baseURI: 'http://127.0.0.1:1/' },
    fetch: async () => {
      fetchCount += 1
      return { ok: true, status: 200, json: async () => ({ ok: true, data: {} }) }
    },
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
  }
  vm.createContext(sandbox)
  new vm.Script(source, { filename: 'client.js' }).runInContext(sandbox)
  assert.ok(moduleConfig !== null, 'loader 未被调用')
  const module = moduleConfig.factory((name) => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') {
      if (!withPrimitives) throw new Error('primitives not injected')
      return primitivesStub
    }
    throw new Error(`unexpected require: ${name}`)
  })
  return { moduleConfig, module, source, fetchCount: () => fetchCount }
}

function makeCtx() {
  const injected = []
  const registrations = []
  const opened = []
  const ctx = {
    slots: {
      inject(name, callback) {
        injected.push(name)
        const disposer = callback()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      register(registration, component) {
        registrations.push({ registration, component })
        return () => {}
      },
    },
    layout: {
      selectPanel(id) {
        opened.push(id)
      },
    },
    effect(callback) {
      const disposer = callback()
      assert.equal(typeof disposer, 'function', 'effect 必须返回清理函数')
      return () => {}
    },
  }
  return { ctx, injected, registrations, opened }
}

const loaded = loadClient()
const { moduleConfig, module } = loaded

check('loader id 是 dsh-engram，模块声明 slots / layout 依赖', () => {
  assert.equal(moduleConfig.id, 'dsh-engram')
  assert.equal(module.inject.join(','), 'slots,layout')
  assert.equal(typeof module.apply, 'function')
})

check('模块加载时不发请求（首屏才请求）', () => {
  assert.equal(loaded.fetchCount(), 0)
})

const { ctx, injected, registrations } = makeCtx()
module.apply(ctx)

check('注册四处：侧栏记忆图谱、主面板、插件页卡片、会话底部「存经验」', () => {
  assert.deepEqual(injected, ['sidebar.panellist', 'main', 'plugins.bundle.config', 'conversation.chat.assistant-actions'])
  const names = registrations.map((entry) => entry.registration.name)
  assert.deepEqual(names, ['sidebar.panellist', 'main', 'plugins.bundle.config', 'conversation.chat.assistant-actions'])
  for (const entry of registrations) {
    assert.equal(typeof entry.component, 'function', `${entry.registration.name} 没有组件`)
  }
})

check('侧栏 id 与主面板 key 都是 exp-ui，label 是「Engram 记忆图谱」', () => {
  const panellist = registrations.find((entry) => entry.registration.name === 'sidebar.panellist')
  const main = registrations.find((entry) => entry.registration.name === 'main')
  assert.equal(panellist.registration.id, 'exp-ui')
  assert.equal(main.registration.key, 'exp-ui')
  assert.equal(panellist.registration.label(), 'Engram 记忆图谱')
})

check('侧栏那格只放自己的 16 栅格标记：按 size 透传、没有按钮/点击', () => {
  const panellist = registrations.find((entry) => entry.registration.name === 'sidebar.panellist')
  const element = panellist.component({ size: 18, active: true })
  // 自绘标记（经验库自己的记忆弧），不再借用宿主图标族。
  assert.equal(typeof element.type, 'function')
  const svg = element.type(element.props)
  assert.equal(svg.type, 'svg')
  assert.equal(svg.props.width, 18)
  assert.equal(svg.props.height, 18)
  assert.equal(svg.props.viewBox, '0 0 16 16')
  assert.equal(svg.props.stroke, 'currentColor')
  // 不能是按钮：点击、label、aria 都由宿主那一行负责。
  assert.notEqual(element.type, 'button')
  assert.equal(element.props.onClick, undefined)
  const wide = panellist.component({ size: 16, active: false })
  assert.equal(wide.props.size, 16)
})

check('标记不依赖宿主图标族：拿不到 primitives 也画得出来', () => {
  const fallbackLoaded = loadClient({ primitives: false })
  const { ctx: fallbackCtx, registrations: fallbackRegs } = makeCtx()
  fallbackLoaded.module.apply(fallbackCtx)
  const panellist = fallbackRegs.find((entry) => entry.registration.name === 'sidebar.panellist')
  const element = panellist.component({ size: 16, active: true })
  const svg = element.type(element.props)
  assert.equal(svg.type, 'svg')
  assert.equal(svg.props.width, 16)
  assert.equal(svg.props.height, 16)
  assert.equal(svg.props.viewBox, '0 0 16 16')
  assert.equal(svg.props.stroke, 'currentColor')
  assert.ok(svg.children.length >= 3)
})

check('插件页卡片挂在自己的包名上（dsh-engram）', () => {
  const card = registrations.find((entry) => entry.registration.name === 'plugins.bundle.config')
  assert.equal(card.registration.key, 'dsh-engram')
  const element = card.component()
  assert.equal(typeof element.type, 'string')
  assert.ok(JSON.stringify(element).includes('Engram 记忆图谱'))
})

check('主面板首屏（state=null）渲染不抛错', () => {
  const panel = registrations.find((entry) => entry.registration.name === 'main').component
  const tree = panel()
  assert.equal(tree.type, 'div')
  assert.ok(tree.children.length > 0)
})

check('详情面板：选中一条经验时真的渲染出意图/做法/收起（不是空白）', () => {
  const pane = module.DetailPane
  assert.equal(typeof pane, 'function', '详情面板没有导出给测试')
  const row = { id: 'ex_1', intent: '测试意图文本', action: '测试做法文本', outcome: 'success', G: 0.8, typeName: '代码 / 插件', context: ['windows', 'ppt'], dimensions: ['布局'], verdict: 'decided' }
  const element = pane({ selected: 'ex_1', detail: { data: { row, history: [{ type: 'created', at: '2026-11-12T00:00:00.000Z' }], feedbackLog: [{ result: 'helped', at: '2026-11-12T01:00:00.000Z' }] }, error: '' }, send: () => {}, onClose: () => {}, labelOptions: [{ name: '主题', count: 2 }], onAddLabels: async () => {} })
  const serialized = JSON.stringify(element, (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(serialized.includes('选择已有标签'), '详情渲染时丢掉了标签选择器')
  assert.ok(serialized.includes('测试意图文本'), '没渲染意图')
  assert.ok(serialized.includes('测试做法文本'), '没渲染做法')
  assert.ok(serialized.includes('windows'), '没渲染次级分类')
  assert.ok(serialized.includes('布局'), '没渲染维度')
  assert.ok(serialized.includes('历史'), '没渲染历史')
  assert.ok(serialized.includes('收起'), '没有收起按钮')
  const source = fs.readFileSync(new URL('../../client.js', import.meta.url), 'utf8')
  assert.equal(source.includes('移到该分类'), false, '类型退场后不该再有「移到该分类」')
  assert.equal(source.includes("request('/classify'"), false, '类型退场后不该再走一键分类路由')
  assert.ok(source.includes('选择已有标签'), '没有已有标签选择')
  assert.ok(source.includes('新建标签'), '没有新建标签输入')
  assert.ok(source.includes('添加标签'), '没有添加标签按钮')
})

check('详情面板：未选中 / 读取中 / 请求失败三种状态都有可见文案', () => {
  const pane = module.DetailPane
  const empty = JSON.stringify(pane({ selected: null, detail: { data: null, error: '' } }))
  assert.ok(empty.includes('选一条经验看详情'))
  const loading = JSON.stringify(pane({ selected: 'ex_1', detail: { data: null, error: '' } }))
  assert.ok(loading.includes('读取中'))
  const bad = JSON.stringify(pane({ selected: 'ex_1', detail: { data: null, error: '没有这条经验：ex_1' } }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(bad.includes('没有这条经验'), '错误没有显示出来')
})

check('关系图配色：能从主题背景渐变里取颜色停靠点（自带渐变的主题直接沿用）', () => {
  const parse = module.parseGradientStops
  assert.equal(typeof parse, 'function')
  const linear = parse('linear-gradient(158deg, #fff8fc 0%, #ffeef7 34%, #f7ecff 68%, #eef6ff 100%)')
  assert.equal(linear.length, 4)
  assert.equal(linear[0], '#fff8fc')
  const radial = parse('radial-gradient(1100px 760px at 12% -6%, rgba(255,196,226,.95), rgba(255,196,226,0) 62%)')
  assert.equal(JSON.stringify(radial), JSON.stringify(['rgba(255,196,226,.95)']))
  assert.equal(JSON.stringify(parse('none')), '[]')
  assert.equal(JSON.stringify(parse('url(a.png)')), '[]')
  assert.equal(JSON.stringify(parse('#123456')), '[]')
  const gradient = parse('linear-gradient(90deg, #ff2bd6 0%, #00f0ff 100%)')
  assert.equal(gradient.length, 2)
})

check('新建仓库并推送：不再被局部变量遮盖 sync 句柄，失败原因要显示出来', () => {
  const source = loaded.source
  assert.equal(/(^|\\n)\\s*const sync = data\\.sync/u.test(source), false, 'sync 句柄又被 data.sync 遮盖了')
  assert.ok(source.includes('pushResult'), '没有单独的推送结果变量')
  assert.ok(source.includes('推送没成功'), '推送失败没有可读提示')
  assert.ok(source.includes('初始化失败'), '初始化失败没有可读提示')
  assert.ok(source.includes('[engram] sync.reload failed'), '刷新失败没有留日志')
})
check('技能：全局注册 / 忘记技能都由人点按钮，模型没有自动注册的路径', () => {
  const source = loaded.source
  assert.equal(source.includes('/skill-install'), false, '还留着旧的自动安装接口')
  assert.ok(source.includes('/skill-global'), '没有「注册技能到全局」的接口调用')
  assert.ok(source.includes('/skill-forget'), '没有「忘记技能」的接口调用')
  assert.ok(source.includes('注册技能到全局'), '没有「注册技能到全局」按钮')
  assert.ok(source.includes('忘记技能'), '没有「忘记技能」按钮')
  assert.ok(source.includes("current.globalRegistered ? '取消注册' : '注册技能到全局'"), '注册后按钮没有变成「取消注册」')
  assert.ok(source.includes('确认忘记'), '忘记技能没有两步确认')
  assert.ok(source.includes('/skill-meta'), '没有保存分类/便签的接口')
  assert.ok(source.includes('SkillMetaEditor'), '没有分类/便签编辑器')
  assert.ok(source.includes('分类（逗号分隔，可多个）'), '技能详情里没有多分类输入')
  // 两颗管理胶囊贴在详情标题行右上角（用户指的绿框位置），且在正文/反馈按钮之前
  const cardAt = source.indexOf("className: 'eng-card eng-skill-actions'")
  assert.ok(cardAt >= 0, '没有单独的管理按钮卡片')
  const cardBlock = source.slice(cardAt, source.indexOf('eng-detail-card', cardAt))
  assert.ok(cardBlock.includes("'注册技能到全局'),"), '注册按钮没放进管理卡片')
  assert.ok(cardBlock.includes("'忘记技能'"), '忘记按钮没放进管理卡片')
  assert.ok(source.indexOf("eng-card eng-skill-actions") < source.lastIndexOf('eng-card eng-detail-card'), 'JSX 里管理卡片应在详情卡片前面')
  // 详情卡全局 order:-1 会把管理卡顶到它下面，所以管理卡必须是更小的 order（-2）
  assert.ok(/\.eng-split\[data-open="true"\] \.eng-stack > \.eng-skill-actions \{[^}]*order:\s*-2/u.test(source), '管理卡没设 order:-2，会被详情卡压到下面')
  assert.ok(source.includes('便签（每行一条）'), '技能详情里没有便签输入')
  assert.ok(source.includes('整包：') && source.includes('row.packageFiles'), '技能详情没有整包文件摘要')
  assert.ok(source.includes('含 ${firstPkg.fileCount} 个文件'), '导入回执没说带了多少文件')
  const tree = JSON.stringify(module.Skills({ onChanged: () => {} }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(tree.includes('eng-skill-row') || tree.includes('还没有固化技能'), '技能页没渲染')
})
check('导入成功后弹窗自动关闭并刷新列表，同时留一条「已导入」回执', () => {
  const source = loaded.source
  assert.ok(source.includes('onImported: (out) => {'), '导入成功没有回调处理')
  assert.ok(source.includes('setImportOpen(false)'), '导入成功没有关弹窗')
  assert.ok(source.includes('setImportNotice('), '导入成功没有留下可见回执')
  assert.ok(source.includes('refreshAll()'), '导入成功后没有刷新列表')
  const tree = JSON.stringify(module.ImportSkillDialog({ onClose: () => {}, onImported: () => {} }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(tree.includes('高级'), '弹窗没有「高级」折叠入口（分类/便签藏在里面）')
  assert.ok(source.includes('分类（逗号分隔，可多个）') && source.includes('便签（逗号分隔，可多条）'), '高级里没有分类/便签输入')
})
check('添加技能弹窗：拖拽区 + 来源路径，高级选项折叠（做过减法）', () => {
  const dialog = module.ImportSkillDialog
  assert.equal(typeof dialog, 'function', '弹窗没导出给测试')
  const tree = JSON.stringify(dialog({ onClose: () => {}, onImported: () => {} }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  for (const text of ['拖拽技能到此处', '选择文件夹', '选择文件', '或粘贴来源路径', '取消', '安装', '高级：分类 / 便签 / 粘贴正文']) {
    assert.ok(tree.includes(text), `弹窗缺少：${text}`)
  }
  assert.equal(tree.includes('SKILL.md 路径（绝对路径）'), false, '还有旧的安装路径输入框')
  assert.equal(tree.includes('安装位置'), false, '安装位置那块说明已经砍掉')
  assert.equal(tree.includes('会产生额外消耗'), false, '长篇费用说明已压成一行小字')
  assert.ok(tree.includes('webkitdirectory'), '没有「选择文件夹」的目录选择器')
  const source = loaded.source
  assert.ok(source.includes('{ path: sourcePath.trim() }'), '来源路径没有走服务端直读分支')
  assert.ok(source.includes('droppedPathOf'), '拖放没有从 uri-list 里抠路径的兜底')
  assert.ok(source.includes('contentsDraft'), '浏览器选文件夹没有多技能（套件）处理')
  assert.ok(source.includes('const batch = sourcePath.trim()'), '套件没有走批量分支')
  assert.ok(source.includes('body: { content: batch[index]'), '套件没有逐个提交（进度条要靠逐个推进）')
  assert.ok(source.includes('eng-progress-track'), '批量导入没有进度条视图')
  assert.ok(source.includes('eng-session'), '进度视图没有临时会话')
  assert.ok(source.includes("'data-role'"), '临时会话消息没有角色标记')
  assert.ok(source.includes('临时会话已启动'), '临时会话没有启动说明')
  assert.ok(source.includes('正在导入技能'), '进度视图没有标题')
})
check('推送前发现远端有新提交：弹窗给「覆盖 / 换远端仓库 / 另建分支」三条路', () => {
  const dialog = module.PushConflictDialog
  assert.equal(typeof dialog, 'function', '冲突弹窗没导出给测试')
  const tree = JSON.stringify(dialog({
    conflict: { remoteAhead: 3, branch: 'main' },
    busy: false,
    onClose: () => {},
    onOverwrite: () => {},
    onNewBranch: () => {},
    onSwitchRepo: () => {},
  }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  for (const text of ['远端有本机没有的提交', '覆盖远端', '换远端仓库', '另建分支', 'refs/engram/overwritten']) {
    assert.ok(tree.includes(text), `弹窗缺少：${text}`)
  }
  const source = loaded.source
  assert.ok(source.includes('needsDecision'), '前端没处理内核的 needsDecision')
  assert.ok(source.includes('runPush({ force: true })'), '覆盖分支没走 force 推送')
  assert.ok(source.includes('engram-'), '另建分支没生成新分支名')
  assert.ok(source.includes('resolvePushConflict'), '冲突没有统一的处置入口')
})
check('关系图节点是「中心向外发光」而不是球体高光', () => {
  const source = loaded.source
  assert.equal(source.includes('createRadialGradient(-screenRadius * 0.35'), false, '还在用左上偏移的球体高光')
  assert.ok(source.includes('createRadialGradient(0, 0, 0, 0, 0') || source.includes('createRadialGradient(0, 0, r0, 0, 0, r1'), '亮心没有落在正中心')
  assert.ok(source.includes('haloRadius'), '没有向外的光晕层')
  assert.ok(source.includes('drawStarFlare'), '没有十字星芒（恒星感）')
  assert.ok(source.includes("globalCompositeOperation = 'lighter'"), '光晕没用叠加混合，浅色主题会叠成脏晕')
  assert.ok(/core\.addColorStop\(0, withAlpha\(hot/u.test(source) || /\[0, withAlpha\(hot/u.test(source), '星心不是发亮的（hot）')
  assert.ok(source.includes('screenRadius * 0.34'), '星心没有那一圈高光')
  const withAlpha = module.withAlpha
  assert.equal(typeof withAlpha, 'function', 'withAlpha 没导出')
  assert.equal(withAlpha('#4d93f8', 0.5), 'rgba(77, 147, 248, 0.5)')
  assert.equal(withAlpha('rgba(147, 51, 234, 1)', 0.2), 'rgba(147, 51, 234, 0.2)')
  assert.equal(withAlpha('nonsense', 0.3), 'rgba(128, 128, 128, 0.3)')
})
check('关系图页：整块画布 + 设置抽屉入口', () => {
  const tree = JSON.stringify(module.Graph({}), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(tree.includes('eng-graph-canvas'), '没有画布')
  const memoryTree = JSON.stringify(module.Graph({ layer: 'memory' }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(memoryTree.includes('eng-graph-canvas'), '记忆层没有画布')
  assert.ok(!memoryTree.includes('eng-gam-kpi'), '记忆层仍在渲染卡片墙')
  assert.ok(tree.includes('eng-graph-drawer-toggle'), '没有设置抽屉入口')
  const source = loaded.source
  assert.ok(source.includes('eng-graph-drawer'), '没有设置抽屉')
  assert.ok(source.includes('跟随主题') && source.includes('蓝紫星辰'), '抽屉缺少配色两项')
  assert.ok(source.includes('浅色') && source.includes('深色'), '抽屉缺少深浅两项')
  assert.ok(source.includes('graphSurface'), '背景深浅没有写进 ui 设置')
  assert.ok(source.includes("#0b1020"), '深色背景没有实际底色')
  assert.ok(source.includes("#f6f8fc"), '浅色背景没有实际底色')
})
check('关系图配色：多层背景只取 linear 那层；浅色停靠点压进可读区间；有「蓝紫星辰」', () => {
  const parse = module.parseGradientStops
  // 昔涟主题真实写法：4 层 radial 光斑 + 最后一层 linear 底色
  const layered = [
    'radial-gradient(1100px 760px at 12% -6%, rgba(255,196,226,.95), rgba(255,196,226,0) 62%)',
    'radial-gradient(900px 700px at 88% 4%, rgba(206,190,255,.8), rgba(206,190,255,0) 60%)',
    'linear-gradient(158deg, #fff8fc 0%, #ffeef7 34%, #f7ecff 68%, #eef6ff 100%)',
  ].join(', ')
  const stops = parse(layered)
  assert.equal(JSON.stringify(stops), JSON.stringify(['#fff8fc', '#ffeef7', '#f7ecff', '#eef6ff']), '多层背景应只取 linear 那层的停靠点')
  const slice = module.sliceLinearGradient(layered)
  assert.ok(slice.startsWith('linear-gradient('), '没切出 linear-gradient 段')

  // 浅色主题：接近纯白的停靠点必须被压暗，否则画在浅色底上等于没有
  const shaped = module.graphStops(stops, false)
  const luminanceOf = (color) => {
    const hex = String(color).match(/^#([0-9a-f]{6})$/iu)
    const rgb = String(color).match(/^rgba?\(([^)]+)\)$/iu)
    const parts = hex !== null
      ? [parseInt(hex[1].slice(0, 2), 16), parseInt(hex[1].slice(2, 4), 16), parseInt(hex[1].slice(4, 6), 16)]
      : (rgb !== null ? rgb[1].split(/[\s,\/]+/u).filter(Boolean).slice(0, 3).map(Number) : null)
    assert.ok(parts !== null, `停靠点既不是 hex 也不是 rgb：${color}`)
    return (parts[0] * 0.299 + parts[1] * 0.587 + parts[2] * 0.114) / 255
  }
  for (const color of shaped) {
    const luminance = luminanceOf(color)
    assert.ok(luminance <= 0.66, `浅色主题停靠点仍然太亮：${color} (${luminance.toFixed(2)})`)
    assert.ok(luminance >= 0.2, `浅色主题停靠点被压得太黑：${color} (${luminance.toFixed(2)})`)
    assert.ok(module.colorSaturation(color) >= 0.4, `停靠点被压成灰色了：${color}（sat ${module.colorSaturation(color).toFixed(2)}）`)
  }

  // 主题背景是「接近纯白的粉 + radial 光斑」时，要取有颜色的那几个，而不是把白色压成灰
  const blobs = [
    'radial-gradient(1100px 760px at 12% -6%, rgba(255,196,226,.95), rgba(255,196,226,0) 62%)',
    'radial-gradient(900px 700px at 88% 4%, rgba(206,190,255,.8), rgba(206,190,255,0) 60%)',
    'radial-gradient(760px 620px at 76% 96%, rgba(178,220,255,.65), rgba(178,220,255,0) 62%)',
    'linear-gradient(158deg, #fff8fc 0%, #ffeef7 34%, #f7ecff 68%, #eef6ff 100%)',
  ].join(', ')
  const vividStops = module.parseAllGradientStops(blobs).filter((color) => module.colorSaturation(color) >= 0.2)
  assert.ok(vividStops.length >= 3, `主题里有颜色的停靠点没取到：${JSON.stringify(vividStops)}`)
  const pink = module.vividColor('rgb(255, 248, 252)', false)
  assert.ok(module.colorSaturation(pink) >= 0.4, `近白粉色处理后仍是灰色：${pink}`)

  const codex = module.GRAPH_PALETTES.codex
  assert.ok(codex !== undefined, '没有「蓝紫星辰」配色')
  const joined = JSON.stringify(codex).toLowerCase()
  for (const hex of ['#6d28d9', '#4d93f8', '#9333ea', '#c084fc']) {
    assert.ok(joined.includes(hex), `蓝紫星辰缺少推理滑条渐变色 ${hex}`)
  }
  assert.ok(codex.node !== codex.node2, '蓝紫星辰应该是双色，不该压成单色')
})
check('会话底部按钮：图标按钮，无文字无边框，尺寸对齐旁边图标，点击 POST /chat-save', () => {
  const action = module.SaveExperienceAction
  assert.equal(typeof action, 'function', '按钮组件没有导出给测试')
  const element = action({ sessionId: 's1', messageId: 'm1' })
  assert.equal(element.type, 'button')
  assert.equal(element.props['aria-label'], '记入记忆图谱')
  assert.equal(element.props.style.width, 'calc(28px + var(--dsh-content-font-delta, 0px))')
  assert.equal(element.props.style.height, 'calc(28px + var(--dsh-content-font-delta, 0px))')
  assert.equal(element.props.style.border, 'none')
  assert.equal(element.props.style.padding, '6px')
  assert.equal(element.props.style.borderRadius, 'var(--dsw-radius-sm, 6px)')
  assert.equal(element.props.style.background, 'transparent')
  assert.ok(String(element.props.title).includes('记入记忆图谱'))
  // 只放图标：不能有文字子节点
  const children = (element.children || []).filter((child) => child !== null && child !== undefined)
  assert.equal(children.length, 1)
  assert.equal(typeof children[0].type, 'function')
})
check('P2 概览：7 日柱条 / 族分布 / 待我处理块都渲染', () => {
  const tree = module.Overview({
    state: {
      totals: { visible: 3, skills: 1, types: 1 },
      usage: { today: 2, byDay: [{ date: '2026-11-11', count: 1 }, { date: '2026-11-12', count: 1 }] },
      stats: { byCategory: { 'PPT / 课件': 2 } },
      skillSummary: { solid: 1 },
    },
    onGo: () => {}, onOpen: () => {}, onChanged: () => {},
  })
  const serialized = JSON.stringify(tree, (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(serialized.includes('最近 7 天调用'), '缺 7 日柱条')
  assert.ok(serialized.includes('族分布'), '缺族分布')
  assert.ok(serialized.includes('待我处理'), '缺待我处理块')
})

check('P2 记录：分组渐进披露 + 草稿按钮', () => {
  const serialized = JSON.stringify(module.Record(), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(serialized.includes('任务与步骤'), '缺任务分组')
  assert.ok(serialized.includes('清空草稿'), '缺清空草稿')
})

check('P0 记录页：标签选择器按三面分组，action 面已收敛不再出现（0.40）', () => {
  const view = {
    facets: ['direction', 'topic', 'quality'],
    labels: { direction: '方向/场景', topic: '主题/场景', quality: '质量/异常', other: '其他已用标签' },
    hints: {},
    required: [],
    groups: {
      direction: [{ name: '契约断言', facet: 'direction', family: '写断言', core: false, count: 3 }],
      topic: [{ name: '研学课', facet: 'topic', core: true, count: 2 }],
      quality: [{ name: '假绿', facet: 'quality', core: true, count: 4 }],
      other: [],
    },
  }
  const serialized = JSON.stringify(module.TagPicker({ view, value: [], onChange: () => {} }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  for (const label of ['方向/场景', '主题/场景', '质量/异常']) {
    assert.ok(serialized.includes(label), `缺「${label}」分组`)
  }
  // 0.40：action 面收敛（族即动作），选择器里不再出现「动作/任务」分组。
  assert.equal(serialized.includes('动作/任务'), false, 'action 面已收敛，不该再出现在选择器里')
  assert.equal(serialized.includes('对象/项目类型'), false, '对象面已退出，不该再出现在选择器里')
  // 0.38：动作由族承担，required=[]，不再标必填、不再弹缺动作。
  assert.equal(serialized.includes('必填至少 1 个'), false, '动作面不该再标必填')
  assert.equal(serialized.includes('再补一个动作标签'), false, '动作由族承担，不该再弹缺动作')
  assert.ok(serialized.includes('研学课'), '词表标签没渲染')
  assert.ok(serialized.includes('契约断言'), '方向标签没渲染')
  // 已选标签在顶部，且点一下能移除
  const withValue = JSON.stringify(module.TagPicker({ view, value: ['研学课'], onChange: () => {} }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(withValue.includes('研学课 ×'), '已选标签没有可移除的样式')
  // 记录页本身的口径文案（标签写方向/主题、只写类型、≤8）
  const record = JSON.stringify(module.Record(), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(record.includes('不写 DSH-Engram'), '缺「标签只写类型」提示')
  assert.ok(record.includes('≤8'), '缺 8 个上限说明')
  assert.ok(record.includes('方向'), '记录页标签说明应写方向/族')
})

check('0.36 类型退场：类型页与类型筛选都拆掉了（界面只说族）', () => {
  assert.equal(typeof module.Types, 'undefined', '类型页组件应已删除')
  const source = loaded.source
  assert.equal(source.includes("tab === 'types'"), false, '不该还有类型页路由')
  assert.equal(source.includes('全部类型'), false, '不该还有类型筛选')
  assert.ok(source.includes('族分布'), '概览应改成族分布')
})

check('P2 关系图：设置抽屉含适配/暂停/图例', () => {
  const source = loaded.source
  const serialized = JSON.stringify(module.Graph({}), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(serialized.includes('eng-graph-drawer-toggle'))
  assert.ok(source.includes('适配视图'))
  assert.ok(source.includes('暂停旋转'))
  assert.ok(source.includes('图例'))
})

check('主题强调色：默认黑白品牌退回 DSH 蓝，彩色主题跟随', () => {
  const pick = module.pickAccent
  assert.equal(typeof pick, 'function', 'pickAccent 没导出')
  assert.equal(pick([15, 17, 21], false), '#4176e6')
  assert.equal(pick([249, 250, 251], true), '#5686fe')
  assert.equal(pick([139, 92, 246], false), '#8b5cf6')
  assert.equal(pick([0, 120, 120], true), '#007878')
})

check('正多面体：五种顶点/棱/面数量正确，可自旋绘制', () => {
  const solids = module.GRAPH_SOLIDS
  const expected = {
    tetra: [4, 6, 4],
    cube: [8, 12, 6],
    octa: [6, 12, 8],
    dodeca: [20, 30, 12],
    icosa: [12, 30, 20],
  }
  for (const [name, [vertices, edges, faces]] of Object.entries(expected)) {
    assert.equal(solids[name].vertices.length, vertices, `${name} 顶点数`)
    assert.equal(solids[name].edges.length, edges, `${name} 棱数`)
    assert.equal(solids[name].faces.length, faces, `${name} 面数`)
  }
  assert.equal(module.GRAPH_SOLID_FOR_KIND.root, 'icosa')
  assert.equal(module.GRAPH_SOLID_FOR_KIND.family, 'dodeca')
  assert.equal(module.GRAPH_SOLID_FOR_KIND.suite, 'cube')
  assert.equal(module.GRAPH_SOLID_FOR_KIND.skill, 'tetra')
  assert.equal(module.graphSolidForNode({ kind: 'skill', parent: '', depth: 0 }).faces.length, 8, '主技能应是八面体')
  assert.equal(module.graphSolidForNode({ kind: 'skill', parent: 'suite:x', depth: 1 }).faces.length, 4, '子技能应是四面体')
  let calls = 0
  const ctx = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {},
    stroke() { calls += 1 }, set fillStyle(value) {}, set strokeStyle(value) {},
    set lineWidth(value) {}, set shadowColor(value) {}, set shadowBlur(value) {},
    set globalCompositeOperation(value) {},
  }
  for (const solid of Object.values(module.GRAPH_SOLIDS)) module.drawPolyhedron(ctx, 12, '#7aaaff', solid, 0.8, { glow: true })
  assert.ok(calls >= 10, `多面体棱线绘制不足（${calls}）`)
})

check('关系图布局 O(N+E)：1k/3k 可完成且位置确定', () => {
  const build = (experiences, skills) => {
    const nodes = [{ id: 'root', kind: 'root' }]
    const edges = []
    for (let index = 0; index < 20; index += 1) {
      nodes.push({ id: `family:t${index}`, kind: 'family', label: `T${index}`, weight: 0.8 })
      edges.push({ source: 'root', target: `family:t${index}`, kind: 'root', strength: 0.1 })
    }
    for (let index = 0; index < experiences; index += 1) {
      nodes.push({ id: `exp:e${index}`, kind: 'experience', family: `t${index % 20}`, weight: 0.2 + (index % 7) / 10 })
      edges.push({ source: `family:t${index % 20}`, target: `exp:e${index}`, kind: 'family', strength: 0.5 })
    }
    for (let index = 0; index < skills; index += 1) {
      nodes.push({ id: `skill:s${index}`, kind: 'skill', label: `S${index}`, weight: 0.5 })
    }
    return { nodes, edges }
  }
  for (const size of [1000, 3000]) {
    const data = build(size - 20 - 80, 80)
    const started = Date.now()
    const first = module.layoutGraph(data)
    const elapsed = Date.now() - started
    assert.equal(first.size, data.nodes.length - 1, `布局漏节点（${size}）`)
    assert.ok(elapsed < (size === 1000 ? 120 : 300), `布局 ${size} 节点耗时 ${elapsed}ms`)
    const second = module.layoutGraph(data)
    const a = first.get('exp:e0')
    const b = second.get('exp:e0')
    assert.deepEqual(a, b, '布局不确定')
  }
})

check('宇宙主题：独立深色调色板 + 深色判定', () => {
  assert.ok(module.GRAPH_PALETTES.universe, '没有宇宙主题')
  assert.equal(module.GRAPH_PALETTES.universe.dark, true)
  assert.equal(module.GRAPH_PALETTES.universe.node, '#7df9ff')
})

check('宇宙主题：深空冷蓝调色板', () => {
  assert.ok(module.GRAPH_PALETTES.cosmos, '没有宇宙主题')
  assert.equal(module.GRAPH_PALETTES.cosmos.dark, true)
  assert.equal(module.GRAPH_PALETTES.cosmos.node, '#88def6')
  assert.equal(module.GRAPH_SUN_COSMOS.ray, '#eef6ff')
})

check('默认主题的太阳是暖白，宇宙保留蓝紫', () => {
  assert.equal(module.GRAPH_PALETTES.codex.dark, true)
  assert.ok(module.GRAPH_SUN, '没有统一的太阳配色')
  assert.equal(module.GRAPH_SUN_DEFAULT.ray, '#ffffff')
  assert.equal(module.GRAPH_SUN_UNIVERSE.glow, '#7a6bff')
  assert.equal(module.GRAPH_SUN_BAR, '#fff2c6')
})

check('P3 命令面板 / 快捷键表可渲染', () => {
  const palette = module.CommandPalette({ items: [{ id: 'go', group: '前往', label: '概览', run: () => {} }], onClose: () => {} })
  const paletteText = JSON.stringify(palette, (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(paletteText.includes('概览'), '命令面板没渲染命令')
  assert.ok(paletteText.includes('输入命令'), '命令面板没有输入框')
  const shortcuts = module.ShortcutsDialog({ onClose: () => {} })
  const shortcutText = JSON.stringify(shortcuts, (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(shortcutText.includes('Ctrl / Cmd + K'), '快捷键表缺命令面板')
  assert.ok(shortcutText.includes('Enter'), '快捷键表缺 Enter')
})

check('设置页：二级菜单分屏，默认只露出「存储位置」一档', () => {
  const settings = module.Settings
  assert.equal(typeof settings, 'function', '设置页没有导出给测试')
  const serialized = JSON.stringify(settings({}), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  for (const label of ['存储位置', '备份与账号', '内核参数', '界面与记忆图谱', '维护']) {
    assert.ok(serialized.includes(label), `缺少二级菜单：${label}`)
  }
  assert.ok(serialized.includes('恢复默认'), '存储位置的操作没渲染')
  assert.ok(serialized.includes('选择文件夹'), '存储位置该有「选择文件夹…」，走系统窗口')
  assert.equal(serialized.includes('切换'), false, '「切换」该换成「选择文件夹…」')
  assert.equal(serialized.includes('每轮提示段'), false, '内核参数不该在存储页露出')
  assert.equal(serialized.includes('关系图主题'), false, '界面参数不该在存储页露出')
  assert.equal(serialized.includes('用 GitHub 登录'), false, '备份/登录不该在存储页露出')
})
check('设置页：每一档都能单独渲染出自己的内容', () => {
  const render = (section) => JSON.stringify(module.Settings({ section }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(render('backup').includes('Git 同步'))
  assert.ok(render('backup').includes('用 GitHub 登录'))
  assert.ok(render('backup').includes('立即同步'))
  assert.ok(render('backup').includes('断开'))
  assert.ok(render('backup').includes('新建并连接'))
  assert.equal(render('backup').includes('用这个'), false, '还留着「用这个」二次确认')
  assert.ok(render('kernel').includes('内核算力参数保存后动态生效'))
  assert.ok(render('ui').includes('保存数据源'))
  assert.ok(render('maintenance').includes('技能校验'))
  assert.ok(render('maintenance').includes('运行信息'))
})
check('主面板对空数据渲染也不抛错，且标题是「Engram 记忆图谱」', () => {
  const panel = registrations.find((entry) => entry.registration.name === 'main').component
  const tree = panel({})
  const serialized = JSON.stringify(tree, (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(serialized.includes('Engram 记忆图谱'))
  assert.ok(serialized.includes('经验'))
  assert.ok(serialized.includes('技能'))
  assert.ok(serialized.includes('运行记录'))
})

check('每个页面都渲染出 eng-fill + 自己的滚动窗口', () => {
  const pages = [
    ['概览', module.Overview, { state: {}, onGo: () => {}, onOpen: () => {} }],
    ['检索', module.Recall, {}],
    ['记录', module.Record, {}],
    ['技能', module.Skills, {}],
    ['冷档', module.Cold, {}],
    ['使用记录', module.Usage, {}],
    ['设置', module.Settings, {}],
  ].filter(([, fn]) => typeof fn === 'function')
  assert.ok(pages.length >= 7, `可渲染页面只有 ${pages.length} 个`)
  for (const [name, fn, props] of pages) {
    const tree = fn(props)
    const serialized = JSON.stringify(tree, (key, value) => (typeof value === 'function' ? '[fn]' : value))
    assert.ok(serialized.includes('eng-fill'), `${name} 缺少 eng-fill（页面高度传不下去）`)
    assert.ok(/eng-scroll|eng-split/u.test(serialized), `${name} 没有自己的滚动窗口`)
  }
})

check('顶部刷新有可见回执；真实数据不再占位子', () => {
  const source = loaded.source
  assert.equal(source.includes('数据：${source.label}'), false, '还在显示「数据：…」徽标')
  assert.ok(source.includes("刷新中…"), '刷新没有进行中状态')
  assert.ok(source.includes('已刷新'), '刷新完成没有时间回执')
  assert.ok(source.includes('reloadToken'), '刷新没有重新挂载当前页，列表不会重新请求')
  const tree = JSON.stringify(module.Console({}), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  assert.ok(tree.includes('刷新'), '顶部没有刷新按钮')
  // 0.43 D2：全局副标题「经验与技能的本地控制台」拆成按页的一句话说明（PageHeader.desc）。
  assert.ok(tree.includes('首页'), '页头没渲染当前页标题')
  assert.ok(tree.includes('今天要处理什么'), '页头没有按页的一句话说明')
})

check('经验 / 技能页：左右两栏各自独立滚动（页面不再整页滚）', () => {
  const source = loaded.source
  assert.ok(source.includes('.eng-content[data-fill="true"]'), '缺少 data-fill 布局规则')
  assert.ok(/\.eng-content\[data-fill="true"\][^{]*\.eng-split\s*\{[^}]*align-items:\s*stretch/u.test(source), '缺少两栏撑满规则')
  assert.ok(/\.eng-content\[data-fill="true"\][^{]*\.eng-split > \*[^{]*\{[^}]*overflow-y:\s*auto/u.test(source), '两栏没有独立滚动')
  assert.ok(source.includes("className: 'eng-fill'"), '页面根容器没有 eng-fill（高度传不下去）')
  assert.ok(/'data-fill':\s*tab === 'graph' \? 'false' : 'true'/u.test(source), '除关系图外的页面没有标记 data-fill')
  const fillCount = (source.match(/className: 'eng-fill'/gu) || []).length
  assert.ok(fillCount >= 7, `只有 ${fillCount} 个页面用了 eng-fill，应覆盖概览/经验/检索/记录/技能/类型/使用记录/设置`)
  const scrollCount = (source.match(/eng-scroll/gu) || []).length
  assert.ok(scrollCount >= 6, `只有 ${scrollCount} 处 eng-scroll，长内容没有自己的滚动窗口`)
})
check('客户端不弹窗（无 alert / confirm / prompt）', () => {
  assert.equal(/(^|[^\w.])alert\s*\(/u.test(loaded.source), false)
  assert.equal(/(^|[^\w.])confirm\s*\(/u.test(loaded.source), false)
  assert.equal(/(^|[^\w.])prompt\s*\(/u.test(loaded.source), false)
})

check('manifest：单包（dsh-engram）同时声明 bundle 与 client、图标、本地化', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '..', 'package.json'), 'utf8'))
  assert.equal(manifest.name, 'dsh-engram')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.exports['./client'], './client.js')
  assert.equal(manifest.exports['./plugin'], './plugin.js')
  assert.equal(manifest.exports['./icon'], './icon.svg')
  for (const file of ['index.js', 'plugin.js', 'cordis.patch.yml', 'icon.svg', 'client.js', 'ui/shell.js', 'ui/mock.js', 'ui/live.js', 'ui/data-source.js', 'ui/API.md']) {
    assert.ok(manifest.files.includes(file), `files 缺少 ${file}`)
  }
  assert.ok(manifest.peerDependencies['@deepseek-ai/dsh-client-ui-primitives'])
  const icon = fs.statSync(path.join(root, '..', 'icon.svg'))
  assert.ok(icon.size > 0 && icon.size < 256 * 1024)
  for (const locale of ['zh', 'en']) {
    const dict = JSON.parse(fs.readFileSync(path.join(root, 'locale', `${locale}.json`), 'utf8'))
    assert.equal(dict.meta.title, locale === 'zh' ? 'Engram 记忆图谱' : 'Engram')
    assert.ok(dict.meta.description.length > 10)
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
