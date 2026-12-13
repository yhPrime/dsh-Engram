#!/usr/bin/env node
/**
 * dsh-engram 0.20.6 黑盒真实使用测试（安装/升级 + 页面契约）
 *
 * 只走用户可见入口：
 *   1) `npm pack` 产物 → 解压 → 从**包入口** apply（临时 DSH_HOME），看工具面；
 *   2) 面板 HTTP API（/exp-ui/api/*）：/health /state /types /record /experiences /experience /graph /tag-registry /settings；
 *   3) 客户端产物静态检查（localStorage 开关）；
 *   4) 空库 / 坏 manifest / 缺分片 / 不可写目录。
 *
 * 不读实现源码、不改产品代码、不碰真实 .exp、不装进当前 profile。
 *
 * 用法：
 *   node tools/blackbox/blackbox-0206.mjs                 # 跑全部（自己 pack + 解压到临时目录）
 *   node tools/blackbox/blackbox-0206.mjs --keep          # 保留临时目录，方便看产物
 *   node tools/blackbox/blackbox-0206.mjs --strict        # 已知 BUG 也算失败（修完后用它验收）
 *   node tools/blackbox/blackbox-0206.mjs --pkg=<dir>     # 复用已解压的 package 目录，跳过 pack
 *
 * 退出码：0 = 契约检查全绿（已知 BUG 单独标注）；1 = 契约回归；2 = 脚手架/环境错误。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  createSuite,
  dataFingerprint,
  importFromPkg,
  makeCaller,
  makeWorkRoot,
  packAndExtract,
  useIsolatedHome,
  writeCorruptManifest,
  writeLegacyLibrary,
  writeMissingBucketLibrary,
} from './harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(`--${name}`)
const value = (name) => {
  const hit = argv.find((item) => item.startsWith(`--${name}=`))
  return hit === undefined ? '' : hit.slice(name.length + 3)
}

const keep = flag('keep')
const strict = flag('strict')
const presetPkg = value('pkg')
let workRoot = value('work')
let cleanup = false
if (workRoot === '') {
  workRoot = makeWorkRoot()
  cleanup = !keep
}
fs.mkdirSync(workRoot, { recursive: true })

const suite = createSuite({ strict })
const main = async () => {
  console.log(`工作目录：${workRoot}`)
  console.log(`仓库：${repoRoot}`)

  // ---- 1. 安装包（npm pack → 解压）----
  let pkgRoot = presetPkg
  let tarballFiles = []
  if (pkgRoot === '') {
    console.log('\n[npm pack]')
    const packed = packAndExtract(repoRoot, workRoot)
    pkgRoot = packed.pkgRoot
    tarballFiles = packed.pkgFiles.map((file) => 'package/' + file)
    console.log(`  tgz: ${packed.tgz}`)
    console.log(`  解开：${pkgRoot}（${tarballFiles.length} 个条目）`)
  } else {
    console.log(`\n[复用已解压产物] ${pkgRoot}`)
  }

  // 临时 DSH_HOME 必须在 import 包模块之前就位
  const home = useIsolatedHome(workRoot, 'main')
  console.log(`  DSH_HOME=${process.env.DSH_HOME}`)

  const settings = await importFromPkg(pkgRoot, 'kernel/settings.js')
  const shell = await importFromPkg(pkgRoot, 'ui/shell.js')
  const pluginEntry = await importFromPkg(pkgRoot, 'plugin.js')
  const caller = makeCaller({ handleRequest: shell.handleRequest, prefix: shell.API_PREFIX })

  const pointAt = (dir) => {
    settings.setCurrentRoot(dir)
    if (typeof shell.resetSourceCache === 'function') shell.resetSourceCache()
    return shell.createSource()
  }

  const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'))

  // ================= A. 包与工具面 =================
  suite.section('A. 安装包与工具面')

  suite.check('A1', 'pack 产物版本是 0.20.6，且带上运行必需文件', () => {
    if (pkgJson.version !== '0.20.6') throw new Error(`版本不是 0.20.6：${pkgJson.version}`)
    if (tarballFiles.length > 0) {
      const needed = ['package/plugin.js', 'package/client.js', 'package/kernel/tools.js', 'package/ui/shell.js', 'package/tools/migrate-tags-v2.mjs']
      for (const file of needed) {
        if (!tarballFiles.includes(file)) throw new Error(`tgz 里缺 ${file}`)
      }
    }
  })

  suite.check('A2', '包入口形状：name=dsh-engram、inject 声明 tools/systemPrompt、apply 存在', () => {
    if (pluginEntry.name !== 'dsh-engram') throw new Error(`name=${pluginEntry.name}`)
    if (!Array.isArray(pluginEntry.inject) || !pluginEntry.inject.includes('tools')) throw new Error(`inject=${JSON.stringify(pluginEntry.inject)}`)
    if (typeof pluginEntry.apply !== 'function') throw new Error('apply 不是函数')
  })

  const toolDefs = []
  const ctxLog = []
  const fakeCtx = {
    tools: {
      register(def) { toolDefs.push(def); ctxLog.push(`register:${def && def.name}`); return () => {} },
      defineTool(def) { toolDefs.push(def); return def },
      list() { return toolDefs },
    },
    slots: { inject() { return () => {} }, register() { return () => {} } },
    effect(fn) { try { fn() } catch { /* 忽略：只要注册面 */ } return () => {} },
    systemPrompt: { register() {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    config: {},
  }

  await suite.checkAsync('A3', 'apply 注册 7 个工具（含 engram_review），无重复', async () => {
    const returned = pluginEntry.apply(fakeCtx, {})
    if (returned !== null && typeof returned === 'object' && typeof returned.then === 'function') await returned
    const names = toolDefs.map((def) => def && def.name).filter(Boolean)
    const expected = ['engram_record', 'engram_recall', 'engram_feedback', 'engram_consolidate', 'engram_skill_attach', 'engram_type', 'engram_review']
    for (const name of expected) {
      if (!names.includes(name)) throw new Error(`缺少工具 ${name}（实际：${names.join(',')}）`)
    }
    if (names.length !== new Set(names).size) throw new Error(`重复注册：${names.join(',')}`)
  })

  // 宿主侧 strict 校验模拟：参数名不能撞 JSON Schema 关键字，type 必须合法
  const RESERVED = new Set(['type', 'description', 'items', 'properties', 'required', 'additionalProperties', 'oneOf', 'anyOf', 'allOf', 'not', 'enum', 'const', 'pattern', 'format', 'default', 'title', 'examples', '$ref'])
  const ALLOWED_TYPES = new Set(['string', 'number', 'boolean', 'array', 'object', 'integer'])

  suite.check('A4', '每个工具的参数 schema 能被宿主严格校验（不撞关键字、type 合法）', () => {
    const problems = []
    for (const def of toolDefs) {
      if (def === null || def === undefined) { problems.push('空工具定义'); continue }
      if (typeof def.name !== 'string' || !/^[a-z][a-z0-9_]{1,48}$/u.test(def.name)) problems.push(`${def.name}: 工具名不合法`)
      if (typeof def.description !== 'string' || def.description.trim() === '') problems.push(`${def.name}: description 为空`)
      const params = def.parameters
      if (params === null || typeof params !== 'object' || Array.isArray(params)) { problems.push(`${def.name}: parameters 不是对象`); continue }
      for (const [key, spec] of Object.entries(params)) {
        if (RESERVED.has(key)) problems.push(`${def.name}: 参数名 ${key} 与 JSON Schema 关键字冲突`)
        if (spec === null || typeof spec !== 'object') { problems.push(`${def.name}.${key}: 参数定义不是对象`); continue }
        if (!ALLOWED_TYPES.has(String(spec.type))) problems.push(`${def.name}.${key}: type=${spec.type}`)
        if (typeof spec.description !== 'string' || spec.description.trim() === '') problems.push(`${def.name}.${key}: 缺 description`)
        if (spec.required !== undefined && typeof spec.required !== 'boolean') problems.push(`${def.name}.${key}: required 不是布尔`)
      }
    }
    if (problems.length > 0) throw new Error(problems.slice(0, 8).join('；'))
  }, '临时 DSH_HOME + 假 ctx 调 plugin.apply，逐个 def 检查 parameters')

  suite.check('A5', '工具清单里没有遗留的 0.19 工具名（如 exp_ping）', () => {
    const names = toolDefs.map((def) => def && def.name)
    for (const name of names) {
      if (/^exp_(ping|list|debug)$/u.test(name)) throw new Error(`遗留工具：${name}`)
    }
  })

  await suite.checkAsync('A6', '7 个工具的最小调用都能跑通（含 engram_review），不抛异常', async () => {
    const toolDataDir = path.join(home, '工具面', '.exp')
    settings.setCurrentRoot(toolDataDir)
    if (typeof shell.resetSourceCache === 'function') shell.resetSourceCache()
    const byName = new Map(toolDefs.filter(Boolean).map((def) => [def.name, def]))
    const call = (name, args) => {
      const def = byName.get(name)
      if (def === undefined) throw new Error(`没有工具 ${name}`)
      return def.execute(args)
    }
    const made = call('engram_record', { intent: '黑盒冒烟：记一条', action: '调 engram_record', outcome: 'success', context: ['代码', '校验'] })
    if (!made || typeof made.id !== 'string') throw new Error(`engram_record 回执异常：${JSON.stringify(made).slice(0, 160)}`)
    const recalled = call('engram_recall', { intent: '黑盒冒烟' })
    if (!Array.isArray(recalled.candidates) || recalled.candidates.length === 0) throw new Error('engram_recall 没有候选')
    const types = call('engram_type', { action: 'list' })
    if (!Array.isArray(types.types) || types.types.length === 0) throw new Error('engram_type list 没有分类')
    const labels = call('engram_type', { action: 'labels' })
    if (!Array.isArray(labels.labels) || labels.labels.length === 0) throw new Error('engram_type labels 没有标签')
    const due = call('engram_review', { action: 'due' })
    if (due === null || typeof due !== 'object') throw new Error(`engram_review due 回执异常：${JSON.stringify(due).slice(0, 160)}`)
    const feedback = call('engram_feedback', { id: made.id, result: 'helped' })
    if (feedback === null || typeof feedback !== 'object') throw new Error('engram_feedback 回执异常')
    const consolidate = call('engram_consolidate', { intent: '黑盒冒烟' })
    if (consolidate === null || typeof consolidate !== 'object') throw new Error('engram_consolidate 回执异常')
    let attachError = ''
    try { call('engram_skill_attach', { slug: 'no-such-skill-blackbox' }) } catch (error) { attachError = String(error && error.message ? error.message : error) }
    if (attachError === '') throw new Error('engram_skill_attach 对不存在的技能应当报错')
  })

  // ================= B. 新用户 =================
  suite.section('B. 新用户：设置父目录 → 建库 → 记一条 → 关系图')

  const parent = path.join(home, '我的经验库')
  fs.mkdirSync(parent, { recursive: true })
  const dataDir = settings.storageRootFor(parent)
  let source = null

  suite.check('B1', '设置父目录后数据根是 <父目录>/.exp', () => {
    if (path.basename(dataDir) !== '.exp') throw new Error(`数据根不是 .exp：${dataDir}`)
    if (path.dirname(dataDir) !== parent) throw new Error(`数据根不在父目录下：${dataDir}`)
  })

  await suite.checkAsync('B2', '选定后 /health 是 live、版本 0.20.6', async () => {
    source = pointAt(dataDir)
    const { status, payload } = await caller(source, '/health')
    if (status !== 200) throw new Error(`status=${status}`)
    if (payload.data.version !== '0.20.6') throw new Error(`version=${payload.data.version}`)
    if (payload.data.source !== 'live') throw new Error(`source=${payload.data.source}`)
  })

  await suite.checkAsync('B3', '首次打开类型页：有默认分类，且 .exp 目录被真的创建', async () => {
    const { status, payload } = await caller(source, '/types')
    if (status !== 200) throw new Error(`status=${status}`)
    const types = payload.data.types || []
    const business = types.filter((item) => item.system !== true)
    if (business.length < 4) throw new Error(`默认分类太少：${types.map((item) => item.name).join(',')}`)
    if (!fs.existsSync(dataDir)) throw new Error(`.exp 没有被创建：${dataDir}`)
  })

  let firstId = ''
  await suite.checkAsync('B4', '记录一条经验：回执有 id / G / 标签提醒', async () => {
    const { status, payload } = await caller(source, '/record', 'POST', {
      intent: '给研学课 PPT 插一页过渡页',
      action: '克隆相邻页再改字',
      outcome: 'success',
      context: ['课件', '插页'],
    })
    if (status !== 200) throw new Error(`status=${status} body=${JSON.stringify(payload).slice(0, 200)}`)
    firstId = payload.data.id
    if (typeof firstId !== 'string' || firstId === '') throw new Error('回执没有 id')
    if (typeof payload.data.G !== 'number') throw new Error('回执没有 G')
    if (typeof payload.data.tagWarning !== 'string') throw new Error('缺动作标签时应给 tagWarning')
  })

  await suite.checkAsync('B5', '记录后 /experiences 有 1 条、/state 总数 1', async () => {
    const list = await caller(source, '/experiences')
    if (list.payload.data.rows.length !== 1) throw new Error(`rows=${list.payload.data.rows.length}`)
    const state = await caller(source, '/state')
    if (state.payload.data.totals.visible !== 1) throw new Error(`visible=${state.payload.data.totals.visible}`)
  })

  await suite.checkAsync('B6', '第二条同标签经验 → 关系图出现同标签连线（kind=label，带 label）', async () => {
    const second = await caller(source, '/record', 'POST', {
      intent: '给思政课件改一页',
      action: '重写文案',
      outcome: 'success',
      context: ['课件', '思政'],
    })
    if (second.status !== 200) throw new Error(`第二条记录失败：${second.status}`)
    const { payload } = await caller(source, '/graph')
    const data = payload.data
    if (!Array.isArray(data.nodes) || data.nodes.length === 0) throw new Error('图没有节点')
    if (!Array.isArray(data.edges)) throw new Error('图没有 edges')
    const labelEdges = data.edges.filter((edge) => edge.kind === 'label')
    if (labelEdges.length === 0) throw new Error(`没有同标签边（edges=${JSON.stringify(data.edges.map((e) => e.kind))}）`)
    const edge = labelEdges.find((item) => item.label === '课件')
    if (edge === undefined) throw new Error(`同标签边的 label 不是「课件」：${labelEdges.map((item) => item.label).join(',')}`)
    if (!(Number(edge.strength) > 0)) throw new Error('同标签边没有 strength')
  })

  await suite.checkAsync('B7', '/tag-registry 按面分组，必填面 object/action', async () => {
    const { status, payload } = await caller(source, '/tag-registry')
    if (status !== 200) throw new Error(`status=${status}`)
    const data = payload.data
    for (const facet of ['object', 'action', 'topic', 'quality']) {
      if (!Array.isArray(data.groups[facet])) throw new Error(`缺 ${facet} 组`)
    }
    if (data.groups.object.length === 0 || data.groups.action.length === 0) throw new Error('对象/动作组为空')
    if (!Array.isArray(data.required) || !data.required.includes('object')) throw new Error('required 缺 object')
  })

  // ================= C. 升级（旧字段库）=================
  suite.section('C. 升级：0.19 旧字段库放进来')

  const legacyDir = path.join(home, '旧库', '.exp')
  writeLegacyLibrary(legacyDir)
  const legacyRawBefore = fs.readFileSync(path.join(legacyDir, 'exp-lib.json'), 'utf8')
  const legacySource = pointAt(legacyDir)

  await suite.checkAsync('C1', '旧单文件库能读：/experiences 2 条、/state 总数 2', async () => {
    const list = await caller(legacySource, '/experiences')
    if (list.payload.data.rows.length !== 2) throw new Error(`rows=${list.payload.data.rows.length}`)
    const state = await caller(legacySource, '/state')
    if (state.payload.data.totals.visible !== 2) throw new Error(`visible=${state.payload.data.totals.visible}`)
  })

  await suite.checkAsync('C2', '用户自定义分类不被默认分类覆盖', async () => {
    const { payload } = await caller(legacySource, '/types')
    const names = (payload.data.types || []).map((item) => item.name)
    if (!names.includes('我的分类')) throw new Error(`自定义分类没了：${names.join(',')}`)
    const custom = payload.data.types.find((item) => item.name === '我的分类')
    if (Number(custom.count) !== 2) throw new Error(`自定义分类条数=${custom.count}`)
    if (names.includes('开发')) throw new Error('旧库有业务分类却又塞进了默认分类「开发」')
  })

  await suite.checkAsync('C3', '旧字段详情可读（缺 verdict/registeredAt 也不报错）', async () => {
    const { status, payload } = await caller(legacySource, '/experience?id=ex_old_1')
    if (status !== 200) throw new Error(`status=${status}`)
    const row = payload.data.row
    if (row === undefined) throw new Error('详情没有 row')
    if (row.intent !== '用 DSH-Engram 修插件') throw new Error(`intent 变了：${row.intent}`)
    if (row.typeName !== '我的分类') throw new Error(`typeName 丢了：${row.typeName}`)
  })

  await suite.bugAsync('C4', '旧标签读时归一：列表/详情/关系图应显示 DSH插件（不是 DSH-Engram）', async () => {
    const list = await caller(legacySource, '/experiences')
    const contexts = list.payload.data.rows.map((row) => row.context)
    const flat = contexts.flat()
    if (flat.includes('DSH-Engram')) throw new Error(`列表里仍是旧标签：${JSON.stringify(contexts[0])}`)
    if (!flat.includes('DSH插件')) throw new Error(`列表里没有归一后的 DSH插件：${JSON.stringify(contexts[0])}`)
    const detail = await caller(legacySource, '/experience?id=ex_old_1')
    if ((detail.payload.data.row.context || []).includes('DSH-Engram')) throw new Error(`详情仍是旧标签：${JSON.stringify(detail.payload.data.row.context)}`)
    const graph = await caller(legacySource, '/graph')
    const labels = graph.payload.data.edges.filter((edge) => edge.kind === 'label').map((edge) => edge.label)
    if (labels.includes('DSH-Engram')) throw new Error(`关系图边标签仍是旧名：${JSON.stringify(labels)}`)
  }, "旧库两行 context 都是 ['DSH-Engram', …] → GET /experiences、/experience、/graph 看 context 与 label（/tag-registry 已归一为 DSH插件，所以同一标签会出现两个名字）")

  await suite.checkAsync('C4b', '查询侧归一已生效：旧名/新名查召回都能命中同一条', async () => {
    const withOld = await caller(legacySource, '/recall', 'POST', { intent: '修插件', context: ['DSH-Engram'], limit: 5 })
    const withNew = await caller(legacySource, '/recall', 'POST', { intent: '修插件', context: ['DSH插件'], limit: 5 })
    const count = (result) => (result.payload.data && Array.isArray(result.payload.data.candidates) ? result.payload.data.candidates.length : -1)
    if (count(withOld) !== count(withNew) || count(withOld) === 0) {
      throw new Error(`旧名命中 ${count(withOld)} 条、新名命中 ${count(withNew)} 条，应一致且非 0`)
    }
  })

  await suite.checkAsync('C5', '读旧库不改盘（exp-lib.json 原文一字不变）', async () => {
    const after = fs.readFileSync(path.join(legacyDir, 'exp-lib.json'), 'utf8')
    if (after !== legacyRawBefore) throw new Error('读操作改写了旧库文件')
  })

  await suite.checkAsync('C6', '升级后继续记录：旧数据不丢（2 → 3 条）', async () => {
    const made = await caller(legacySource, '/record', 'POST', {
      intent: '升级后再记一条',
      action: '调用 engram_record',
      outcome: 'success',
      context: ['代码', '校验'],
    })
    if (made.status !== 200) throw new Error(`记录失败：${made.status}`)
    const list = await caller(legacySource, '/experiences')
    if (list.payload.data.rows.length !== 3) throw new Error(`rows=${list.payload.data.rows.length}（旧数据可能被覆盖）`)
  })

  // 第二轮新增（真实用户路径）：旧库里既有别名标签，又有用户自己起的自由标签。
  // 期望：别名读时归一成规范名，自由标签原样保留（不被丢、不被改写），
  //       用了 ≥2 次的自由标签进 /tag-registry 的 other 组（可复用），只用 1 次的仍留在行上。
  const mixedDir = path.join(home, '别名加自由标签', '.exp')
  writeLegacyLibrary(mixedDir, {
    rows: [
      { id: 'ex_mix_1', intent: '用 DSH-Engram 加问答', action: '改工具面', typeId: 'ty_custom', typeName: '我的分类', outcome: 'success', G: 0.8, ts: '2026-11-01T00:00:00.000Z', lastSeenAt: '2026-11-01T00:00:00.000Z', context: ['DSH-Engram', 'EigenFlux', '偶发词', '项目甲'] },
      { id: 'ex_mix_2', intent: '给 EigenFlux 加交易', action: '加页面', typeId: 'ty_custom', typeName: '我的分类', outcome: 'partial', G: 0.3, ts: '2026-11-02T00:00:00.000Z', lastSeenAt: '2026-11-02T00:00:00.000Z', context: ['DSH-Engram', 'EigenFlux', '偶发词'] },
    ],
  })
  const mixedSource = pointAt(mixedDir)

  await suite.checkAsync('C7', '旧库别名 + 自由标签：别名归一、自由标签原样保留', async () => {
    const list = await caller(mixedSource, '/experiences')
    const rows = list.payload.data.rows.map((row) => row.context || [])
    const flat = rows.flat()
    if (flat.includes('DSH-Engram')) throw new Error(`列表仍有 DSH-Engram：${JSON.stringify(rows[0])}`)
    if (flat.includes('EigenFlux')) throw new Error(`列表仍有 EigenFlux：${JSON.stringify(rows[0])}`)
    if (!flat.includes('DSH插件') || !flat.includes('智能体平台')) throw new Error(`别名没归一到规范名：${JSON.stringify(rows[0])}`)
    if (!flat.includes('偶发词')) throw new Error(`自由标签「偶发词」被丢了：${JSON.stringify(rows[0])}`)
    if (!flat.includes('项目甲')) throw new Error(`只用过一次的自由标签「项目甲」被丢了：${JSON.stringify(rows[1])}`)
    const detail = await caller(mixedSource, '/experience?id=ex_mix_1')
    const detailTags = detail.payload.data.row.context || []
    if (!detailTags.includes('偶发词')) throw new Error(`详情里自由标签丢了：${JSON.stringify(detailTags)}`)
    const graph = await caller(mixedSource, '/graph')
    const labels = graph.payload.data.edges.filter((edge) => edge.kind === 'label').map((edge) => edge.label)
    if (labels.includes('DSH-Engram') || labels.includes('EigenFlux')) throw new Error(`图边标签没归一：${JSON.stringify(labels)}`)
  })

  await suite.checkAsync('C8', '自由标签进得了词表：用了 2 次的落 other 组，只用 1 次的不进词表', async () => {
    const { payload } = await caller(mixedSource, '/tag-registry')
    const other = (payload.data.groups.other || []).map((item) => item.name)
    if (!other.includes('偶发词')) throw new Error(`用 2 次的自由标签没进 other：${JSON.stringify(other)}`)
    const all = payload.data.facets.flatMap((facet) => (payload.data.groups[facet] || []).map((item) => item.name))
    if (all.includes('项目甲')) throw new Error('只用 1 次的自由标签不该进词表')
    if (all.includes('DSH-Engram') || all.includes('EigenFlux')) throw new Error('词表里还有旧名')
  })

  // ================= D. 页面契约（按用户操作顺序）=================
  suite.section('D. 页面契约：settings → types → graph → tag-registry')

  await suite.checkAsync('D1', '/settings 有数据根与设置项 spec（含关系图开关）', async () => {
    const { status, payload } = await caller(source, '/settings')
    if (status !== 200) throw new Error(`status=${status}`)
    const data = payload.data
    if (typeof data.dataDir !== 'string' || data.dataDir === '') throw new Error('缺 dataDir')
    const spec = data.spec || {}
    const uiKeys = (spec.ui || []).map((item) => item.key)
    for (const key of ['graphPalette', 'graphSurface']) {
      if (!uiKeys.includes(key)) throw new Error(`spec.ui 缺 ${key}`)
    }
  })

  await suite.checkAsync('D2', '/types 的 count 语义：有数据后条数正确（未分类 + 显式类型）', async () => {
    const typed = await caller(source, '/record', 'POST', {
      intent: '给课件做版式',
      action: '改母版',
      outcome: 'success',
      typeName: '开发',
      context: ['课件', '版式', '校验'],
    })
    if (typed.status !== 200) throw new Error(`指定类型记录失败：${typed.status}`)
    const { payload } = await caller(source, '/types')
    const types = payload.data.types || []
    const missing = types.filter((item) => typeof item.count !== 'number')
    if (missing.length > 0) throw new Error(`${missing.length}/${types.length} 个类型没有数字 count：${types.slice(0, 3).map((item) => `${item.name}=${JSON.stringify(item.count)}`).join(', ')}`)
    const dev = types.find((item) => item.name === '开发')
    if (!dev || dev.count !== 1) throw new Error(`「开发」count=${dev && dev.count}，期望 1`)
    const other = types.find((item) => item.name === '未分类')
    if (!other || other.count !== 2) throw new Error(`「未分类」count=${other && other.count}，期望 2`)
    // 后面 D3/D6 用同一个库：多这一条不影响结构断言。
  })

  await suite.checkAsync('D3', '/graph 结构契约：nodes/edges/byKind/total', async () => {
    const { status, payload } = await caller(source, '/graph')
    if (status !== 200) throw new Error(`status=${status}`)
    const data = payload.data
    for (const key of ['nodes', 'edges', 'byKind', 'total']) {
      if (!(key in data)) throw new Error(`缺字段 ${key}`)
    }
    if (typeof data.total !== 'number') throw new Error('total 不是数字')
    for (const edge of data.edges) {
      if (typeof edge.source !== 'string' || typeof edge.target !== 'string') throw new Error('边缺 source/target')
      if (!['root', 'type', 'label'].includes(edge.kind)) throw new Error(`未知边类型 ${edge.kind}`)
    }
  })

  await suite.checkAsync('D4', '客户端产物带关系图开关的 localStorage 键（隐藏同标签连线等）', async () => {
    const client = fs.readFileSync(path.join(pkgRoot, 'client.js'), 'utf8')
    for (const key of ['eng:graphTagEdges', 'eng:graphPalette', 'eng:density']) {
      if (!client.includes(key)) throw new Error(`client.js 里找不到 ${key}`)
    }
  })

  await suite.checkAsync('D5', '未知路由 404、错方法 405（错误体有 code）', async () => {
    const notFound = await caller(source, '/no-such-route')
    if (notFound.status !== 404) throw new Error(`404 期望，得到 ${notFound.status}`)
    if (!notFound.payload.error || typeof notFound.payload.error.code !== 'string') throw new Error('404 错误体缺 code')
    const wrongMethod = await caller(source, '/record', 'GET')
    if (wrongMethod.status !== 405) throw new Error(`405 期望，得到 ${wrongMethod.status}`)
  })

  await suite.checkAsync('D6', '刷新语义：连续两次 /state 的 totals 一致', async () => {
    const first = await caller(source, '/state')
    const second = await caller(source, '/state')
    if (JSON.stringify(first.payload.data.totals) !== JSON.stringify(second.payload.data.totals)) {
      throw new Error(`两次 totals 不一致：${JSON.stringify(first.payload.data.totals)} vs ${JSON.stringify(second.payload.data.totals)}`)
    }
  })

  // 第二轮新增：设置页换根（用户在「存储位置」里选另一个父目录）不能把数据弄丢/串库。
  await suite.checkAsync('D7', '设置换根：新根是空库，切回原根数据还在', async () => {
    const before = await caller(source, '/state')
    const beforeVisible = before.payload.data.totals.visible
    if (beforeVisible === 0) throw new Error('换根前原库就没有数据，无法验证')
    const otherParent = path.join(home, '换根目标')
    fs.mkdirSync(otherParent, { recursive: true })
    const otherDir = settings.storageRootFor(otherParent)
    const otherSource = pointAt(otherDir)
    const switched = await caller(otherSource, '/state')
    if (path.resolve(String(switched.payload.data.dataDir)) !== path.resolve(otherDir)) {
      throw new Error(`换根后 dataDir=${switched.payload.data.dataDir}，期望 ${otherDir}`)
    }
    if (switched.payload.data.totals.visible !== 0) throw new Error(`新根不是空库：visible=${switched.payload.data.totals.visible}`)
    const otherWrite = await caller(otherSource, '/record', 'POST', { intent: '新根第一条', action: '记在本子上的', outcome: 'success', context: ['代码', '校验'] })
    if (otherWrite.status !== 200) throw new Error(`新根写入失败：${otherWrite.status}`)
    // 切回原根：数据必须还在，且新根那条不能串过来
    const backSource = pointAt(settings.storageRootFor(parent))
    const restored = await caller(backSource, '/state')
    if (restored.payload.data.totals.visible !== beforeVisible) throw new Error(`切回后条数 ${restored.payload.data.totals.visible}，期望 ${beforeVisible}`)
    const restoredList = await caller(backSource, '/experiences')
    if (restoredList.payload.data.rows.some((row) => row.intent === '新根第一条')) throw new Error('新根的记录串到原根了')
  })

  // ================= E. 错误 / 空态 =================
  suite.section('E. 空态与坏数据')

  const emptyDir = path.join(home, '空库', '.exp')
  fs.mkdirSync(emptyDir, { recursive: true })
  const emptySource = pointAt(emptyDir)

  await suite.checkAsync('E1', '空库：/state 200、/experiences 空且给提示、/graph 不崩', async () => {
    const state = await caller(emptySource, '/state')
    if (state.status !== 200) throw new Error(`/state=${state.status}`)
    const list = await caller(emptySource, '/experiences')
    if (list.status !== 200) throw new Error(`/experiences=${list.status}`)
    if (list.payload.data.rows.length !== 0) throw new Error('空库却有数据')
    if (typeof list.payload.data.notice !== 'string' || list.payload.data.notice === '') throw new Error('空库没有给用户提示（notice 为空）')
    const graph = await caller(emptySource, '/graph')
    if (graph.status !== 200) throw new Error(`/graph=${graph.status}`)
    if (!Array.isArray(graph.payload.data.nodes)) throw new Error('空图没有 nodes 数组')
  })

  const badDir = path.join(home, '坏库', '.exp')
  writeCorruptManifest(badDir)
  const badSource = pointAt(badDir)

  await suite.bugAsync('E2', '坏 manifest（JSON 语法错）要明确报错，不能当空库', async () => {
    const list = await caller(badSource, '/experiences')
    const data = list.payload.data || {}
    const hasError = data.storeError !== null && data.storeError !== undefined
    const hasNotice = typeof data.notice === 'string' && data.notice !== ''
    if (!hasError && !hasNotice) throw new Error('坏 manifest 被静默当成空库（notice 空、storeError 为 null）')
    if (hasError && typeof data.storeError.code !== 'string') throw new Error('storeError 缺 code')
  }, 'mkdir 坏库/.exp && echo "{ this is not json" > manifest.json → GET /experiences')

  const goneDir = path.join(home, '缺分片', '.exp')
  writeMissingBucketLibrary(goneDir)
  const goneSource = pointAt(goneDir)

  await suite.checkAsync('E3', '缺分片（声明 3 实 0）：必须报 store-unreadable 且不当空库', async () => {
    const list = await caller(goneSource, '/experiences')
    const data = list.payload.data || {}
    if (data.storeError === null || data.storeError === undefined) throw new Error('缺分片没有报 storeError')
    if (data.storeError.code !== 'store-unreadable') throw new Error(`storeError.code=${data.storeError.code}`)
    if (typeof data.notice !== 'string' || data.notice === '') throw new Error('缺分片没有给用户提示')
  })

  await suite.checkAsync('E4', '不可创建的数据根：POST /record 明确失败（带 code）', async () => {
    const blocker = path.join(home, 'blocker2')
    fs.writeFileSync(blocker, 'x', 'utf8')
    const brokenSource = pointAt(path.join(blocker, '.exp'))
    const made = await caller(brokenSource, '/record', 'POST', { intent: '写不进去', action: '写', outcome: 'success', context: ['代码'] })
    if (made.status === 200 && made.payload.ok === true) throw new Error('写入不可创建目录却返回成功')
    const code = made.payload && made.payload.error ? made.payload.error.code : ''
    if (typeof code !== 'string' || code === '') throw new Error(`错误体没有 code：${JSON.stringify(made.payload).slice(0, 160)}`)
  })

  await suite.checkAsync('E5', '坏库里 /validate 结构正常（有 problems 数组，不崩）', async () => {
    const { status, payload } = await caller(badSource, '/validate')
    if (status !== 200) throw new Error(`status=${status}`)
    if (!payload.data || !Array.isArray(payload.data.problems)) throw new Error('缺 problems 数组')
  })

  // 空库 /types 的 count 字段：API.md 把 rows 写成 { id, name, description, system, count }，
  // 空库时服务端不返回 count（UI 用 `count || 0` 兜底，所以用户看到 0）。属契约/文档不一致，影响小。
  const freshTypesDir = path.join(home, '空库类型', '.exp')
  fs.mkdirSync(freshTypesDir, { recursive: true })
  await suite.bugAsync('E6', '空库 /types 也按 API.md 返回数字 count（文档字段不能时有时无）', async () => {
    const freshSource = pointAt(freshTypesDir)
    const { payload } = await caller(freshSource, '/types')
    const types = payload.data.types || []
    if (types.length === 0) throw new Error('空库没有任何默认分类')
    const missing = types.filter((item) => typeof item.count !== 'number')
    if (missing.length > 0) throw new Error(`${missing.length}/${types.length} 个类型没有 count：${types.slice(0, 2).map((item) => `${item.name}=${JSON.stringify(item.count)}`).join(', ')}`)
  }, '全新空 .exp → GET /types（API.md：rows 含 count:number；实际无该字段，UI 靠 count||0 显示 0）')
  // 第二轮新增：坏 manifest 且**连 buckets 目录都没有**（全新手建的空壳库最常见的样子）。
  // 期望和 E2 一样：明确 storeError + notice，而不是「没有找到经验库文件」那种「空库」话术。
  const bareBadDir = path.join(home, '坏库无分片', '.exp')
  fs.mkdirSync(bareBadDir, { recursive: true })
  fs.writeFileSync(path.join(bareBadDir, 'manifest.json'), '{ bad json', 'utf8')
  const bareBadSource = pointAt(bareBadDir)

  await suite.checkAsync('E7', '坏 manifest 且无 buckets：列表给 storeError + notice，不当空库', async () => {
    const list = await caller(bareBadSource, '/experiences')
    const data = list.payload.data || {}
    const error = data.storeError
    if (error === null || error === undefined) throw new Error('没有 storeError')
    if (typeof error.code !== 'string' || error.code === '') throw new Error('storeError 缺 code')
    if (typeof data.notice !== 'string' || data.notice === '') throw new Error('没有给用户 notice')
    if (data.notice.includes('没有找到经验库文件')) throw new Error(`把坏库说成「没有找到经验库文件」：${data.notice}`)
    const graph = await caller(bareBadSource, '/graph')
    if (graph.payload.data.storeError === null || graph.payload.data.storeError === undefined) throw new Error('/graph 没有 storeError')
  })


  return suite.summary()
}

let outcome = null
try {
  outcome = await main()
} catch (error) {
  console.error('\n[脚手架错误]', error && error.stack ? error.stack : error)
  process.exitCode = 2
}
if (outcome !== null && outcome !== undefined) process.exitCode = outcome.exitCode

if (cleanup) {
  console.log(`\n（工作目录已保留以便排查：${workRoot} —— 不需要就手动删）`)
}
