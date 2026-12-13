/**
 * 关系图 P0 静态守卫：删除布局主题、位置 tween、边批处理、LOD、悬停标签。
 * Run: node ui/tests/graph.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
const client = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
// 0.45.0 D3 拆分后：静态断言要扫 shell + 各领域 api 模块的并集。
const shell = ['shell.js', 'api-core.js', 'api-family.js', 'api-skill.js', 'api-settings.js', 'api-graph.js'].map((name) => fs.readFileSync(path.join(root, 'ui', name), 'utf8')).join('\n')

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
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

check('7 个布局主题已删除（client + settings spec）', () => {
  assert.equal(client.includes('GRAPH_THEMES'), false, 'client.js 还留着 GRAPH_THEMES')
  assert.equal(client.includes('ui.graphTheme'), false, 'client.js 还在读 ui.graphTheme')
  assert.equal(shell.includes("key: 'graphTheme'"), false, '设置 spec 还留着 graphTheme')
})

check('sync 更新已有节点目标位置，draw 做 tween', () => {
  assert.ok(client.includes('existing.targetX = shape.x'), '已有节点没有目标 X')
  assert.ok(client.includes('entry.baseX += (entry.targetX - entry.baseX)'), 'draw 没有位置 tween')
  assert.ok(client.includes('targetX: shape.x'), '新节点没有初始 targetX')
})

check('边不再每帧排序 / 不再逐边建渐变', () => {
  assert.equal(client.includes('[...store.edges.entries()].sort'), false, '边还在每帧排序')
  assert.ok((client.match(/createLinearGradient/g) || []).length <= 1, '又出现逐边线性渐变')
  assert.ok(client.includes('const edgeList = store.edges'), '边没有改成直接遍历 Map')
  assert.ok(client.includes('bloom && bright'), '阴影没有只留给焦点边')
})

check('远景 LOD + 屏幕裁剪', () => {
  assert.ok(client.includes('screenRadius <= 1.1'), '没有远景 LOD 分支')
  assert.ok(client.includes('entry.screenX < -60'), '没有屏幕外裁剪')
})

check('选中/悬停标签与开发统计存在', () => {
  assert.ok(client.includes('addLabel(store.selected'), '没有画选中/悬停标签')
  assert.ok(client.includes('window.__engGraph'), '没有 __engGraph 统计')
})

check('节点名默认关闭，开关在关系图设置里', () => {
  assert.ok(client.includes("localStorage.getItem('eng:graphLabels') === '1'"), '节点名没有默认关闭')
  assert.ok(client.includes('if (showLabelsRef.current)'), '标签绘制没有受开关控制')
  assert.ok(client.includes('显示节点名'), '关系图设置里没有节点名开关')
})

check('节点形状函数只保留默认外观', () => {
  assert.ok(client.includes('function drawGraphShape(ctx, radius, kind'), '形状函数没按类型分轮廓')
  assert.equal(client.includes("theme === 'knowledge'"), false, '还留着 knowledge 形状分支')
})

check('P3：主星/技能轮廓、边虚线、暗角、按权重分层', () => {
  assert.ok(client.includes("kind === 'family'") && client.includes('Math.PI / 3'), '族不是六边形')
  assert.ok(client.includes("kind === 'skill'") && client.includes('radius * 1.02'), '技能缩小时不是三角形收尾')
  assert.equal(client.includes('ctx.lineTo(radius * 0.82, 0)'), false, '技能缩小又退回旧菱形')
  assert.ok(client.includes("isSuiteEdge ? 'suite'"), '套件边没有虚线分支')
  assert.ok(client.includes("dash === 'suite' ? [5, 3]"), '套件边没有虚线')
  assert.ok(client.includes('const vignette = ctx.createRadialGradient'), '没有暗角')
  assert.ok(client.includes('radius: 28 + 10.5 * Math.sqrt(Math.max(1, list.length))'), '原子盘没有随数量扩壳')
  assert.ok(client.includes('(Number(right.weight) || 0) - (Number(left.weight) || 0)'), '原子没有按权重排序')
  assert.ok(client.includes('const rr = 16 + cluster.radius * 0.9 * spread'), '原子没有按权重铺在盘内')
})

check('P3 正多面体：kind 映射、线框绘制、自旋与子节点随父转', () => {
  assert.ok(client.includes("root: 'icosa', family: 'dodeca', suite: 'cube', skill: 'tetra'"), '正多面体映射缺失')
  assert.ok(client.includes('const graphSolidForNode ='), '主技能没有单独形状')
  assert.ok(client.includes('const polyMinRadius = node.kind === \'skill\' ? 1.8 : 2.8'), '技能缩小时过早退回 2D 轮廓')
  assert.ok(client.includes('function drawPolyhedron('), '没有线框多面体绘制')
  assert.ok(client.includes('entry.spinAngle = store.t'), '多面体没有自旋角')
  assert.ok(client.includes('const parentMap = new Map()'), '没有父子关系')
  assert.ok(client.includes('entry.x = pivotX + dx * cosA - dz * sinA'), '子节点没有随父旋转')
  assert.ok(client.includes('entry.z = pivotZ + dx * sinA + dz * cosA'), '子节点旋转丢了 z 分量')
  assert.ok(client.includes('baseWidth * 3.4'), '线框没有两遍发光')
  assert.equal(client.includes('shadowBlur = options.glow'), false, '还在逐边开 shadowBlur')
  assert.ok(client.includes('const GRAPH_POLY_BUDGET = 80'), '没有多面体帧预算')
  assert.ok(client.includes('const frontFaces ='), '没有正面片')
  assert.ok(client.includes("node.kind === 'root' ? 0.20 : node.kind === 'family' ? 0.38"), '面还是太透')
  assert.ok(client.includes('const bands = 6'), '棱没有按深度分档')
  assert.ok(client.includes('0.22 + 0.74 * Math.pow(depth, 1.15)'), '棱亮度没有平滑过渡')
})

check('连接线脉冲光点：批量收集、上限 180、无 shadow', () => {
  assert.ok(client.includes('const pulses = []'), '没有脉冲收集')
  assert.ok(client.includes('pulses.length < 180'), '脉冲没有数量上限')
  assert.equal(client.includes('const throb ='), false, '脉冲还在呼吸闪烁')
  assert.ok(client.includes('x: px') && client.includes('r: Math.max(0.7'), '脉冲不是点')
  assert.ok(client.includes('ctx.arc(pulse.x, pulse.y'), '脉冲没有白热核心')
  assert.equal(client.includes('pulse.x1'), false, '脉冲还在画线段')
})

check('进入关系图默认放大两档（滚轮 0.81）', () => {
  assert.ok(client.includes('fitCamera(true, 0.81)'), '默认镜头没有放大两档')
  assert.ok(client.includes('bound * 2.9 * scale'), 'fitCamera 没有缩放参数')
})

check('关系图设置含超能量体', () => {
  assert.ok(client.includes("['universe', '超能量体']"), '抽屉没有超能量体按钮')
  assert.ok(client.includes('paletteNow === \'universe\''), '超能量体没有独立背景')
  assert.ok(client.includes('universe: { bg:'), '没有超能量体调色板')
  assert.ok(shell.includes("universe: '超能量体'"), '设置 spec 没放行超能量体，保存会被打回 dsh')
  assert.ok(client.includes("localStorage.getItem('eng:graphPalette')"), '没有本地兜底，旧 host 会打回')
})

check('次级分类关系边：同标签经验用虚线相连', () => {
  assert.ok(client.includes("edgeState.edge.kind === 'label'"), '渲染没有 label 边样式')
  assert.ok(shell.includes("kind: 'label'"), '图数据没有 label 边')
  assert.ok(shell.includes('labelMembers'), '没有按标签分组')
})

check('关系图设置含宇宙主题（cosmos）', () => {
  assert.ok(client.includes("['cosmos', '宇宙']"), '抽屉没有宇宙按钮')
  assert.ok(client.includes('paletteNow === \'cosmos\''), '宇宙没有独立背景')
  assert.ok(client.includes('cosmos: { bg:'), '没有宇宙调色板')
  assert.ok(shell.includes("cosmos: '宇宙'"), '设置 spec 没放行 cosmos')
  assert.ok(client.includes('GRAPH_SUN_COSMOS'), '宇宙没有自己的太阳')
})

check('蓝紫星辰默认 + 默认太阳暖白', () => {
  assert.ok(client.includes("graphUi.graphPalette] ? graphUi.graphPalette : 'codex'"), '默认不是蓝紫星辰')
  assert.ok(client.includes("const GRAPH_SUN_DEFAULT = { hot: '#ffffff', glow: '#ffffff', ray: '#ffffff', core: '#ffffff' }"), '默认太阳不是暖白')
  assert.ok(client.includes('paletteNow === \'codex\' && surfaceNow === \'theme\''), '蓝紫星辰没有默认深空背景')
  assert.ok(client.includes("[['codex', '默认主题'], ['universe', '超能量体'], ['cosmos', '宇宙'], ['dsh', '跟随主题']]"), '抽屉主题顺序/标题不对')
})

check('P3 中心主星：日冕 + 8 条恒星芒 + 白热核心', () => {
  assert.ok(client.includes('function drawStarRays('), '没有恒星芒')
  assert.ok(client.includes("node.kind === 'root'") && client.includes('const corona ='), '没有中心日冕')
  assert.ok(client.includes('const starCore ='), '没有白热星心')
  assert.ok(client.includes('screenRadius * 5.2'), '恒星芒没有伸出晶壳')
  assert.ok(client.includes('const STAR_CORE_BOOST = 1.5'), '中心光点没有加亮 0.5 倍')
  assert.ok(client.includes('function drawCameraSunBars('), '没有光晕条')
  assert.ok(client.includes("bars = [[-0.16, 5.6, 0.5], [0.92, 4.0, 0.34]]"), '光晕条不是屏幕固定两根')
  assert.ok(client.includes('drawCameraSunBars(ctx, screenRadius, GRAPH_SUN_BAR, store.t)'), '光晕条没有自己的时间')
  assert.ok(client.includes('const spin = time * 0.06'), '光晕条没有慢旋转')
  assert.ok(client.includes('const flicker ='), '光晕条没有闪烁')
})

check('整体横向旋转（yaw 递增，星球从左往右）', () => {
  assert.ok(client.includes('cam.yaw += rotation * dt'), '整体不是横向旋转')
  assert.equal(client.includes('cam.roll'), false, '还在用平面 roll')
  assert.ok(client.includes('entry.spinAngle = store.t'), '多面体自旋没跟主相机同向')
  assert.equal(client.includes('screenRadius * 2.05'), false, '选中还在用八面体包裹')
})

check('小经验绕分类节点公转', () => {
  assert.ok(client.includes("entry.node.kind === 'experience'"), '经验没有单独公转')
  assert.ok(client.includes('const orbitIndex = entry.orbitIndex || 0'), '经验没有按自身重力速度公转')
  assert.ok(client.includes("const cosA = entry.node.kind === 'experience' ? orbitCos[orbitIndex]"), '经验没有用轨道查表')
  assert.ok(client.includes('entry.x = pivotX + dx * cosA - dz * sinA'), '经验没有绕父节点')
  assert.ok(client.includes('0.16 + 0.30 * Math.pow'), '轨速没有按权重变化')
})

check('星团布局：主题分环、原子向日葵盘', () => {
  assert.ok(client.includes('let ringRadius = clusters[0].radius + 100'), '主题没有按环带分布')
  assert.ok(client.includes('const arc = (cluster.radius * 2 + gap) / ringRadius'), '同环没有按弧长占位')
  assert.ok(client.includes('const theta = index * 2.399963 + frame.angle'), '原子没有按向日葵螺旋铺开')
  assert.ok(client.includes('const rr = 16 + cluster.radius * 0.9 * spread'), '原子盘没有按权重给出半径')
})

check('默认从北极侧约 15° 俯瞰，主题环带起伏但不贴极点', () => {
  assert.ok(client.includes('pitch: 0.26'), '相机不是北极侧约 15°')
  assert.ok(client.includes('const LAT_LIMIT = 0.9'), '没有全局纬度限制')
  assert.ok(client.includes('const wave = Math.sin(angle * 2 + ringIndex * 0.9)'), '主题环带没有起伏')
  assert.ok(client.includes('const yJitter ='), '主题没有高度错层')
  assert.ok(client.includes('point.y = Math.sign(point.y) * maxY'), '极点没有轻微回拉')
})

check('UI/关系图取主题强调色，不只取两种', () => {
  assert.ok(client.includes('--eng-accent: var(--dsw-alias-brand-primary'), '外壳强调色没用品牌色')
  assert.ok(client.includes('function readThemeAccentColors('), '没有遍历主题强调色')
  assert.ok(client.includes('function buildThemeAccentPalette('), '没有做强调色搭配')
  assert.ok(client.includes('const candidates = themeStops'), '副色没从主题渐变里选')
})

check('拖拽贴手：纵向跟手 + pointer capture + 松手停转', () => {
  assert.ok(client.includes('store.dragging.pitch + dy * 0.006'), '纵向拖拽还是反的')
  assert.ok(client.includes('setPointerCapture'), '拖出画布会断')
  assert.ok(client.includes('store.autoPauseUntil'), '松手后自转没有暂停')
  assert.ok(client.includes('touch-action: none'), '画布没有禁掉浏览器手势')
})

check('右上角全屏：DSH NavIcon 图标 + requestFullscreen + 样式', () => {
  assert.ok(client.includes('eng-graph-fullscreen'), '没有全屏按钮')
  assert.ok(client.includes('requestFullscreen'), '没有进入全屏')
  assert.ok(client.includes('fullscreenchange'), '没有全屏状态同步')
  assert.ok(client.includes("name: fullscreen ? 'collapse' : 'expand'"), '全屏图标没复用 NavIcon')
  assert.ok(client.includes('.eng-graph-canvas-wrap:fullscreen'), '没有全屏样式')
})

check('P1：1,200 上限 / DPR 1.5 / 拾取网格 / 隐藏暂停 / 空闲降帧', () => {
  assert.ok(client.includes('const GRAPH_NODE_CAP = 1200'), '没有 1,200 节点上限')
  assert.ok(client.includes('Math.min(1.5, window.devicePixelRatio'), 'DPR 没降到 1.5')
  assert.ok(client.includes('const cell = 32'), '拾取没用屏幕网格')
  assert.ok(client.includes('new IntersectionObserver'), '没有视口暂停')
  assert.ok(client.includes('now - lastInteraction > 2000'), '没有空闲降帧')
  assert.ok(client.includes('layoutGraph(data)'), 'Graph 没用纯布局函数')
})

check('P2：搜索 / 筛选 / 键盘 / 隔离 / 读屏 / 触屏', () => {
  assert.ok(client.includes("className: 'eng-graph-search'"), '没有图内搜索')
  assert.ok(client.includes('const cycleNode ='), '没有键盘节点遍历')
  assert.ok(client.includes('只看邻居'), '没有邻居隔离')
  assert.ok(client.includes('eng-visually-hidden'), '没有读屏列表')
  assert.ok(client.includes("addEventListener('touchstart'"), '没有触屏 pinch')
  assert.ok(client.includes('screenF > 1.05 && entry.currentWeight >= 0.5'), '没有放大后高权重经验标签')
  assert.ok(!client.includes('resultFilter'), '经验时代的结果筛选应已移除（GAM 口径）')
  assert.ok(!client.includes('recentOnly'), '经验时代的最近 30 天筛选应已移除（GAM 口径）')
})

check('关系图进出全屏时按视口比例缩放', () => {
  assert.ok(client.includes('Math.abs(width - oldWidth) > 1'), '没有检测视口尺寸变化')
  assert.ok(client.includes('cam.dist = Math.min(3200, Math.max(520, cam.dist / ratio))'), '没有按视口比例调整相机距离')
  assert.ok(!client.includes("requestAnimationFrame(() => { resize(); fitCamera(true) })"), '全屏仍会重置为默认缩放')
})

check('关系图滚轮以鼠标位置为缩放锚点（不是默认缩向中心）', () => {
  assert.ok(client.includes('cam.panX = cam.panX / k + dx * (1 / k - 1)'), '没有按鼠标位置修正水平锚点')
  assert.ok(client.includes('event.clientX - rect.left - width / 2'), '没有读取鼠标相对画布中心的水平偏移')
  assert.ok(client.includes('cam.dist = next'), '没有应用缩放距离')
})

check('同标签经验边可见（不是几乎透明的 0.08 alpha）', () => {
  assert.ok(client.includes('(0.16 + strength * 0.9) * near'), 'label 边没有可见基线')
  assert.ok(client.includes("dash === 'label' ? [3, 5]"), 'label 边没有可读虚线')
})

check('拖拽惯性 + 空闲呼吸（不是匀速转盘）', () => {
  assert.ok(client.includes('cam.velYaw'), '没有拖拽角速度')
  assert.ok(client.includes('Math.exp(-dt / 0.22)'), '惯性没有衰减')
  assert.ok(client.includes('store.viewYaw = Math.sin(store.t * 0.9)'), '没有空闲呼吸')
})

check('差速旋转 + 深度视差（类型主星、经验云不同步）', () => {
  assert.ok(client.includes('store.t * 0.018'), '类型主星没有慢速漂移')
  assert.ok(client.includes("const pivotX = parent.node.kind === 'family' ? parent.x : parent.baseX"), '经验云没跟主星当前位置')
  assert.ok(client.includes('const parallax = (trig.sin55 * entry.phaseCos + trig.cos55 * entry.phaseSin)'), '没有深度视差')
})

check('关系图设置已移除旧经验视图的同标签连线开关', () => {
  assert.equal(client.includes('eng:graphTagEdges'), false, '旧的持久化开关还在')
  assert.equal(client.includes("edge.kind !== 'label'"), false, '旧的 label 边过滤还在')
  assert.equal(client.includes('隐藏同标签连线'), false, '设置里还留着旧按钮')
})

check('0.47b 性能：stops 惰性化 / 多面体样式按色记忆 / 节点颜色按节点记忆', () => {
  // 命中缓存时不再每帧拼 rgba 串（profile 里 withAlpha+memoColor 曾占 ~31%）。
  assert.ok(client.includes('const cachedRadial = (key, r0, r1, makeStops) =>'), '渐变 stops 没改成惰性工厂')
  assert.ok(client.includes('of makeStops()) gradient.addColorStop(offset, color)'), '命中路径仍在建 stops')
  assert.equal(client.includes('cachedRadial(haloKey, screenRadius * 0.34, haloRadius, ['), false, '光晕 stops 仍在每帧拼')
  assert.ok(client.includes('const polyStyleFor = (color, faceAlpha, edgeAlpha) =>'), '多面体样式没按色记忆')
  assert.ok(client.includes('const paintStyleFor = (node, color, palette) =>'), '节点颜色没按节点记忆')
})

check('0.47 性能：渐变缓存 LRU / 暗角预渲染 / 颜色记忆化 / 半径桶保持 0.5px', () => {
  assert.equal(client.includes('radialCache.size >= 256) radialCache.clear()'), false, '渐变缓存还在整表清空')
  assert.ok(client.includes('const RADIAL_CACHE_LIMIT = 2048'), '没有放宽渐变缓存上限')
  // 1px 粗桶会让光晕/核心复用邻居半径的渐变（pixel-diff 实测 ≤0.5px 缩放差）→ 保持 0.46 的 0.5px；
  // 缓存命中靠 LRU 容量而不是粗桶。
  assert.ok(client.includes('${Math.round(screenRadius * 2) / 2}`'), '半径桶应保持 0.5px')
  assert.ok(client.includes('const vignetteFor = (w, h, dark) =>'), '暗角没有预渲染')
  assert.ok(client.includes('ctx.drawImage(vignetteSurface, 0, 0, width, height)'), '暗角没有 drawImage 回放')
  assert.ok(client.includes('const memoColor = (key, build) =>'), '颜色换算没有记忆化')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed > 0 ? 1 : 0
