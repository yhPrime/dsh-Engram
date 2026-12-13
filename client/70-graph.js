/* module: 70-graph */
    // 主题 id 转义与服务端 graphFamilyId 同口径：过滤「只看此主题」时必须用同一条规则比较，否则带 : / % 的主题 id 会把原子全滤掉。
    const graphFamilyIdOf = (name) => `family:${String(name || '').replace(/%/g, '%25').replace(/:/g, '%3A').replace(/\//g, '%2F')}`
    const graphFamilyNameOf = (id) => String(id || '').replace(/^family:/, '').replace(/%3A/g, ':').replace(/%2F/g, '/').replace(/%25/g, '%')
    // GAM 记忆层只画顶层关系：根 → 主题 → 原子。原子之间的因果/支持/相斥边留在线索层，
    // 不铺进这个视图，避免把 14 个主题的骨架淹成毛线球。
    function gamGraphData(raw) {
      const emptySummary = { families: 0, experiences: 0, skills: 0, suites: 0 }
      if (!raw || raw.status !== 'ok') {
        const status = raw && raw.status ? raw.status : 'error'
        return {
          nodes: [], edges: [], summary: emptySummary, status,
          error: status === 'missing' ? '还没有构建记忆图谱' : status === 'empty' ? '图已建，还没有主题或原子节点' : '记忆图谱读取失败',
        }
      }
      const themes = Array.isArray(raw.themes) ? raw.themes : []
      const atomics = Array.isArray(raw.atomics) ? raw.atomics : []
      const rawEdges = Array.isArray(raw.edges) ? raw.edges : []
      const parentOf = new Map()
      for (const edge of rawEdges) {
        if (edge.role !== 'theme' || !edge.resolved) continue
        if (edge.from && edge.to && edge.to.kind === 'node') parentOf.set(edge.to.id, edge.from)
      }
      const ageDays = (stamp) => {
        const ms = Date.parse(String(stamp || ''))
        return Number.isFinite(ms) ? Math.max(0, (Date.now() - ms) / 86400000) : 9999
      }
      const shortText = (value, max) => {
        const text = String(value || '')
        return text.length > max ? text.slice(0, max - 1) + '…' : text
      }
      const children = new Map(themes.map((theme) => [theme.nodeId, []]))
      const unassigned = []
      for (const atomic of atomics) {
        const parent = parentOf.get(atomic.nodeId)
        if (parent && children.has(parent)) children.get(parent).push(atomic)
        else unassigned.push(atomic)
      }
      const maxCount = Math.max(1, ...Array.from(children.values(), (list) => list.length))
      const nodes = [{ id: 'root', kind: 'root', label: 'Engram 记忆图谱', count: atomics.length, weight: 1 }]
      const edges = []
      const addTheme = (theme, list, title, familyId) => {
        nodes.push({
          id: familyId, kind: 'family', label: title, family: title,
          count: list.length, weight: 0.22 + 0.78 * (list.length / maxCount),
          statement: theme && theme.statement, pinned: theme && theme.pinned,
          updatedAt: theme && theme.updatedAt, themeId: theme && theme.nodeId,
          recent: ageDays(theme && theme.updatedAt) < 14,
        })
        edges.push({ source: 'root', target: familyId, kind: 'root', strength: 1 })
        for (const atomic of list) {
          const attrs = atomic.attributes || {}
          const id = 'atomic:' + atomic.nodeId
          const days = ageDays(atomic.updatedAt)
          const recency = Math.max(0.15, Math.min(1, 1 - days / 180))
          nodes.push({
            id, kind: 'experience', label: shortText(atomic.title || atomic.statement || atomic.nodeId, 42),
            family: title, parentId: familyId, statement: atomic.statement,
            experienceId: attrs.experienceId || null,
            lastSeenAt: atomic.updatedAt || attrs.lastSeenAt || null,
            weight: Math.max(0.18, Math.min(1, 0.45 * 0.6 + recency * 0.4)),
            // 亮度衰减只跟记忆年龄有关，投影时算一次，绘制每帧直接读。
            energy: 0.45 + 0.55 * Math.exp(-days / 120),
            recent: days < 14,
            nodeId: atomic.nodeId,
          })
          edges.push({ source: familyId, target: id, kind: 'family', strength: 1 })
        }
      }
      for (const theme of themes) {
        addTheme(theme, children.get(theme.nodeId) || [], shortText(theme.title || theme.statement || theme.nodeId, 48), 'family:' + theme.nodeId)
      }
      if (unassigned.length > 0) addTheme(null, unassigned, '未归类', 'family:__unassigned__')
      return {
        nodes, edges,
        summary: { families: themes.length + (unassigned.length > 0 ? 1 : 0), experiences: atomics.length, skills: 0, suites: 0 },
        status: 'ok',
      }
    }
    function Graph(props) {
      // 详情卡里的「查看记忆预览」：由 Console 传入，跳到记忆预览页（nodeId 锚点可后续经 hash 参数带上）。
      const onOpen = props && typeof props.onOpen === 'function' ? props.onOpen : null
      // 关系图只有一个数据源：GAM 的顶层投影（根 → 主题 → 原子）。
      const gamFeed = useLoad(useCallback(() => request('/gam'), []))

      const gamView = useMemo(() => gamGraphData(gamFeed.data), [gamFeed.data])
      const graph = {
        data: gamFeed.data ? gamView : null,
        loading: gamFeed.loading,
        error: gamFeed.error || (gamView && gamView.error) || null,
        reload: gamFeed.reload,
      }
      const settings = useLoad(useCallback(() => request('/settings'), []))
      const canvasRef = useRef(null)
      const wrapRef = useRef(null)
      const fitRef = useRef(null)
      const zoomRef = useRef(null)
      const [fullscreen, setFullscreen] = useState(false)
      const [selection, setSelection] = useState(null)
      const [paused, setPaused] = useState(false)
      const [simple, setSimple] = useState(false)
      const [query, setQuery] = useState('')
      const [kindFilter, setKindFilter] = useState('all')
      // 节点名默认不显示：大图里文字层既糊又贵；开关在「关系图设置」里，按本机记忆。
      const [showLabels, setShowLabels] = useState(() => {
        try { return localStorage.getItem('eng:graphLabels') === '1' } catch { return false }
      })
      const showLabelsRef = useRef(showLabels)
      showLabelsRef.current = showLabels
      const toggleLabels = () => {
        const next = !showLabels
        setShowLabels(next)
        try { localStorage.setItem('eng:graphLabels', next ? '1' : '0') } catch {}
      }

      // 「加载全部」：临时跳过 1,200 上限；「图例点击」：只看某一类（不覆盖 kindFilter）。
      const [allowAll, setAllowAll] = useState(false)
      const [focusedFamily, setFocusedFamily] = useState(null)
      const [isolate, setIsolate] = useState(false)
      const isolateRef = useRef(isolate)
      isolateRef.current = isolate
      const [panelOpen, setPanelOpen] = useState(false)
      const searchRef = useRef(null)
      useEffect(() => {
        const onChange = () => setFullscreen(Boolean(document.fullscreenElement && wrapRef.current && document.fullscreenElement === wrapRef.current))
        document.addEventListener('fullscreenchange', onChange)
        return () => document.removeEventListener('fullscreenchange', onChange)
      }, [])
      const toggleFullscreen = async () => {
        const element = wrapRef.current
        if (!element) return
        try {
          if (document.fullscreenElement) await document.exitFullscreen()
          else if (typeof element.requestFullscreen === 'function') await element.requestFullscreen()
        } catch {
          // 浏览器拒绝全屏（权限/手势）时保持原样，不弹窗。
        }
      }
      useEffect(() => {
        if (panelOpen && searchRef.current) searchRef.current.focus()
      }, [panelOpen])
      const viewData = useMemo(() => {
        if (!graph.data) return graph.data
        let data = graph.data
        const allNodes = Array.isArray(data.nodes) ? data.nodes : []
        if (!allowAll && allNodes.length > GRAPH_NODE_CAP) {
          const structural = allNodes.filter((node) => node.kind !== 'experience')
          const experiences = allNodes.filter((node) => node.kind === 'experience')
            .sort((left, right) => (Number(right.weight) || 0) - (Number(left.weight) || 0))
          const nodes = [...structural, ...experiences].slice(0, GRAPH_NODE_CAP)
          const ids = new Set(nodes.map((node) => node.id))
          data = {
            ...data,
            nodes,
            edges: (data.edges || []).filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
            truncated: true,
            total: allNodes.length,
          }
        }
        if (focusedFamily !== null) {
          const nodes = (data.nodes || []).filter((node) => node.id === focusedFamily
            || (node.kind === 'experience' && (node.parentId === focusedFamily || graphFamilyIdOf(node.family) === focusedFamily)))
          const ids = new Set(nodes.map((node) => node.id))
          data = { ...data, nodes, edges: (data.edges || []).filter((edge) => ids.has(edge.source) && ids.has(edge.target)) }
        }

        if (!simple) {
          if (kindFilter === 'all') return data
          const nodes = (data.nodes || []).filter((node) => node.kind === kindFilter)
          const ids = new Set(nodes.map((node) => node.id))
          return { ...data, nodes, edges: (data.edges || []).filter((edge) => ids.has(edge.source) && ids.has(edge.target)) }
        }
        const nodes = (data.nodes || []).filter((node) => node.kind !== 'experience')
        const ids = new Set(nodes.map((node) => node.id))
        const edges = (data.edges || []).filter((edge) => ids.has(edge.source) && ids.has(edge.target))
        return { ...data, nodes, edges }
      }, [graph.data, allowAll, focusedFamily, simple, kindFilter])
      const searchHits = useMemo(() => {
        const term = query.trim().toLowerCase()
        if (term === '') return []
        const nodes = viewData && Array.isArray(viewData.nodes) ? viewData.nodes : []
        return nodes.filter((node) => `${node.label || ''} ${node.id || ''}`.toLowerCase().includes(term)).slice(0, 6)
      }, [query, viewData])
      const stateRef = useRef({
        nodes: new Map(), edges: new Map(), dust: [],
        cam: { yaw: -0.42, pitch: 0.26, dist: 1420, panX: 0, panY: 0, velYaw: 0, velPitch: 0 },
        selected: null, hovered: null, pulse: 0, t: 0, dragging: null, dragMoved: false, userZoom: false, fit: null,
        viewYaw: 0, viewPitch: 0,
      })
      const selectNode = (node) => {
        if (!node) return
        stateRef.current.selected = node.id
        stateRef.current.pulse = 0
        setSelection(node)
      }
      // 图上那个胶囊：手动切「跟随主题 / 蓝紫星辰」，写进 ui.graphPalette。
      const graphUi = (settings.data && settings.data.ui) || {}
      const [paletteOverride, setPaletteOverride] = useState(() => {
        try { return localStorage.getItem('eng:graphPalette') || '' } catch { return '' }
      })
      const paletteNow = GRAPH_PALETTES[paletteOverride] ? paletteOverride : (GRAPH_PALETTES[graphUi.graphPalette] ? graphUi.graphPalette : 'codex')
      const surfaceNow = ['theme', 'light', 'dark'].includes(graphUi.graphSurface) ? graphUi.graphSurface : 'theme'
      const pickPalette = async (key) => {
        if (key === paletteNow) return
        setPaletteOverride(key)
        try { localStorage.setItem('eng:graphPalette', key) } catch {}
        try {
          await request('/settings', { method: 'POST', body: { ui: { graphPalette: key } } })
          await settings.reload()
        } catch (caught) {
          console.error('[engram] graph palette save failed', caught)
        }
      }
      const pickSurface = async (key) => {
        if (key === surfaceNow) return
        try {
          await request('/settings', { method: 'POST', body: { ui: { graphSurface: key } } })
          await settings.reload()
        } catch (caught) {
          console.error('[engram] graph surface save failed', caught)
        }
      }
      useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas || !viewData) return undefined
        const ui = (settings.data && settings.data.ui) || {}
        const paletteKey = GRAPH_PALETTES[ui.graphPalette] ? ui.graphPalette : 'codex'
        let palette = paletteKey === 'dsh'
          ? readDshGraphPalette(canvas)
          : (() => {
              const base = GRAPH_PALETTES[paletteKey]
              // 保留调色板自己的第二色/高亮色，别再压成单色（否则自选配色也没有渐变层次）
              return { ...base, nodeLight: lightenColor(base.node, 0.5) }
            })()
        // 左下角胶囊强制深/浅背景时，画布底色和「暗色主题」判定一起跟着切。
        if (paletteKey !== 'universe' && (ui.graphSurface === 'dark' || ui.graphSurface === 'light')) {
          const forcedDark = ui.graphSurface === 'dark'
          palette = {
            ...palette,
            dark: forcedDark,
            ringFill: forcedDark ? 'rgba(8, 12, 20, .55)' : 'rgba(255, 255, 255, .62)',
          }
        }
        const rotation = paused ? 0 : (Number.isFinite(Number(ui.graphRotation)) ? Number(ui.graphRotation) : 0.025)
        const bloom = ui.graphBloom !== false
        const glitch = ui.graphGlitch !== false
        const dustCount = Math.max(0, Math.min(240, Number(ui.graphDust) || 70))
        // 性能统计：默认只记帧时间（开销可忽略）；`?graphPerf=1` / localStorage 才额外
        // 用 Proxy 数 canvas 调用，避免统计本身把被测对象拖慢。
        const perfOn = (() => {
          try {
            return (typeof location !== 'undefined' && /(?:^|[?&])graphPerf=1(?:&|$)/.test(location.search))
              || (typeof localStorage !== 'undefined' && localStorage.getItem('eng:graphPerf') === '1')
          } catch { return false }
        })()
        const rawCtx = canvas.getContext('2d')
        if (!rawCtx) return undefined
        const opCounts = perfOn ? Object.create(null) : null
        const ctx = opCounts === null ? rawCtx : new Proxy(rawCtx, {
          get(target, prop) {
            const value = Reflect.get(target, prop)
            if (typeof value !== 'function' || prop === 'canvas') return value
            return (...args) => {
              opCounts[prop] = (opCounts[prop] || 0) + 1
              return value.apply(target, args)
            }
          },
          set(target, prop, value) {
            Reflect.set(target, prop, value)
            return true
          },
        })
        // 渐变对象按「颜色 + 半径桶 + 明暗」缓存；坐标都在局部原点，
        // 画之前 translate 到节点位置，复用同一对象不会串位。
        // 0.47：上限 256 < 节点数时每 1–2 帧整表清空一次，缓存等于没有；改为「命中移到队尾 +
        // 满了只淘汰最早一条」，上限按「节点 × 每颗节点用的 key 数」留足。
        const RADIAL_CACHE_LIMIT = 2048
        const radialCache = new Map()
        // 0.47b：stops 改成惰性工厂——命中缓存时不再每帧拼 rgba 串（profile 里 withAlpha+memoColor 占 ~31%）。
        const cachedRadial = (key, r0, r1, makeStops) => {
          const hit = radialCache.get(key)
          // 命中直接返回：LRU 的 delete+set 会让 Map 写放大，半径桶稳定后不需要严苛 LRU。
          if (hit !== undefined) return hit
          const gradient = ctx.createRadialGradient(0, 0, r0, 0, 0, r1)
          for (const [offset, color] of makeStops()) gradient.addColorStop(offset, color)
          if (radialCache.size >= RADIAL_CACHE_LIMIT) {
            const oldest = radialCache.keys().next().value
            if (oldest !== undefined) radialCache.delete(oldest)
          }
          radialCache.set(key, gradient)
          return gradient
        }
        // 原子里绝大多数在屏幕上只有 1–3px。逐颗 save/translate/scale + 两个径向渐变，
        // 画出来的细节肉眼不可见，却占掉节点阶段的大头。这里按 0.25px 半径分桶预渲染
        // 「热核 + 本体色 + 细描边」，绘制时一次 drawImage，叠色顺序仍是逐颗合成，不会糊成一片。
        const atomSpriteCache = new Map()
        const atomSpriteFor = (color, bucket, dark) => {
          const key = `${palette.key}|${dark ? 1 : 0}|${color}|${bucket}`
          const hit = atomSpriteCache.get(key)
          if (hit !== undefined) return hit
          if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
          const pad = 1
          const sizeCss = bucket * 2 + pad * 2
          const surface = document.createElement('canvas')
          surface.width = Math.max(2, Math.ceil(sizeCss * dpr))
          surface.height = Math.max(2, Math.ceil(sizeCss * dpr))
          const sctx = surface.getContext('2d')
          if (sctx === null) return null
          sctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          const center = sizeCss / 2
          const hot = lightenColor(color, dark ? 0.55 : 0.72)
          const core = sctx.createRadialGradient(center, center, 0, center, center, bucket)
          core.addColorStop(0, withAlpha(hot, 0.98))
          core.addColorStop(0.5, withAlpha(color, 0.96))
          core.addColorStop(1, withAlpha(color, 0.72))
          sctx.fillStyle = core
          sctx.beginPath()
          sctx.arc(center, center, bucket, 0, Math.PI * 2)
          sctx.fill()
          sctx.strokeStyle = withAlpha(palette.highlight || color, 0.85)
          sctx.lineWidth = 0.6
          sctx.beginPath()
          sctx.arc(center, center, bucket, 0, Math.PI * 2)
          sctx.stroke()
          if (bucket > 1.6) {
            sctx.fillStyle = withAlpha(hot, 0.95)
            sctx.beginPath()
            sctx.arc(center, center, Math.max(0.7, bucket * 0.34), 0, Math.PI * 2)
            sctx.fill()
          }
          const sprite = { surface, sizeCss, bucket }
          atomSpriteCache.set(key, sprite)
          return sprite
        }
        // 暗角是纯静态的（只跟尺寸与明暗有关）：预渲染到离屏画布，每帧一次 drawImage（0.47）。
        let vignetteCache = { key: '', surface: null }
        const vignetteFor = (w, h, dark) => {
          const key = w + 'x' + h + '|' + (dark ? 1 : 0)
          if (vignetteCache.key === key && vignetteCache.surface !== null) return vignetteCache.surface
          if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
          const surface = document.createElement('canvas')
          surface.width = Math.max(1, Math.round(w * dpr))
          surface.height = Math.max(1, Math.round(h * dpr))
          const vctx = surface.getContext('2d')
          if (vctx === null) return null
          vctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          const gradient = vctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.18, w / 2, h / 2, Math.max(w, h) * 0.72)
          gradient.addColorStop(0, 'rgba(0, 0, 0, 0)')
          gradient.addColorStop(1, dark ? 'rgba(0, 0, 0, .30)' : 'rgba(15, 23, 42, .045)')
          vctx.fillStyle = gradient
          vctx.fillRect(0, 0, w, h)
          vignetteCache = { key, surface }
          return surface
        }
        const frameTimes = []
        const phaseAvg = { project: 0, edges: 0, pulses: 0, nodes: 0, labels: 0 }
        const labelWidths = new Map()
        // 节点每帧都要 hot/stroke/dot 三个颜色串；颜色只跟「节点色 + 调色板」有关，按节点记一次。
        const nodeStyles = new WeakMap()
        const paintStyleFor = (node, color, palette) => {
          const key = palette.key + (palette.dark ? '|d|' : '|l|') + color
          const hit = nodeStyles.get(node)
          if (hit !== undefined && hit.key === key) return hit
          const hot = lightenColor(color, palette.dark ? 0.55 : 0.72)
          const style = { key, hot, stroke: withAlpha(palette.highlight || color, 0.85), dot: withAlpha(hot, 0.95) }
          nodeStyles.set(node, style)
          return style
        }
        const store = stateRef.current
        const cam = store.cam
        const FOCAL = 1100
        // 原子公转角速度量化后查表：每帧只算 64 组 sin/cos，代替每原子 2 次三角函数。
        const ORBIT_SCALE = 128
        const ORBIT_BUCKETS = 64
        let width = 0
        let height = 0
        let dpr = 1
        let raf = 0
        let last = performance.now()
        let lastInteraction = performance.now()
        let lastDrawAt = 0
        let onScreen = true
        const visibilityObserver = typeof IntersectionObserver === 'function'
          ? new IntersectionObserver((entries) => { onScreen = entries.some((entry) => entry.isIntersecting) })
          : null
        if (visibilityObserver !== null) visibilityObserver.observe(canvas)
        const hash = (text) => {
          let value = 2166136261
          for (let index = 0; index < String(text).length; index += 1) {
            value ^= String(text).charCodeAt(index)
            value = Math.imul(value, 16777619) >>> 0
          }
          return value >>> 0
        }
        const rand = (text) => (hash(text) % 100000) / 100000
        const resize = () => {
          const oldWidth = width
          const oldHeight = height
          const rect = canvas.getBoundingClientRect()
          width = Math.max(320, rect.width)
          height = Math.max(320, rect.height)
          dpr = Math.min(1.5, window.devicePixelRatio || 1)
          canvas.width = Math.round(width * dpr)
          canvas.height = Math.round(height * dpr)
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          const resized = oldWidth > 0 && oldHeight > 0 && (Math.abs(width - oldWidth) > 1 || Math.abs(height - oldHeight) > 1)
          if (resized) {
            // 视口尺寸变化（含进出全屏）时按比例同步相机，画面相对大小保持不变。
            const ratio = Math.min(width / oldWidth, height / oldHeight)
            if (Number.isFinite(ratio) && ratio > 0) {
              cam.dist = Math.min(3200, Math.max(520, cam.dist / ratio))
              cam.panX *= ratio
              cam.panY *= ratio
            }
            store.userZoom = true
            store.fit = null
            radialCache.clear()
          }
        }
        const radiusOf = (node, weight) => {
          const w = Math.max(0.06, Math.min(1, Number(weight) || 0.3))
          if (node.kind === 'root') return 9 + Math.pow(w, 0.85) * 3
          if (node.kind === 'family') return 4 + Math.pow(w, 0.85) * 7
          if (node.kind === 'suite') return 6 + Math.pow(w, 0.85) * 6
          if (node.kind === 'skill') return 4.5 + Math.pow(w, 0.9) * 5.5
          return 1.1 + Math.pow(w, 0.9) * 3.2
        }
        // 相机三角每帧只算一次；节点的相位漂移用和角公式展开，每帧只算一次公共三角，
        // 节点循环里只剩乘加。1200 节点时这一步省掉约 5 次 sin/cos/节点。
        const project = (entry, trig) => {
          const wx = entry.x + (trig.sin1 * entry.phaseCos + trig.cos1 * entry.phaseSin) * 7
          const wy = entry.y + (trig.cos2 * entry.phaseCos - trig.sin2 * entry.phaseSin) * 5
          const wz = entry.z + (trig.sin3 * entry.phase13Cos + trig.cos3 * entry.phase13Sin) * 7
          const { cy, sy, cp, sp } = trig
          const x1 = wx * cy - wz * sy
          const z1 = wx * sy + wz * cy
          const y1 = wy * cp - z1 * sp
          const z2 = wy * sp + z1 * cp
          const depth = cam.dist + z2
          const f = FOCAL / (depth < 180 ? 180 : depth)
          const zAbs = z2 < 0 ? -z2 : z2
          const falloff = zAbs / (cam.dist > 300 ? cam.dist : 300)
          const parallax = (trig.sin55 * entry.phaseCos + trig.cos55 * entry.phaseSin) * 9 * (falloff > 0.55 ? 0.55 : falloff)
          // 原地写回：每帧 1200 个投影对象会让 GC 和属性访问都变贵。
          entry.screenX = width / 2 + x1 * f - cam.panX + parallax
          entry.screenY = height / 2 + y1 * f - cam.panY
          entry.screenF = f
          entry.depth = depth
        }
        const sync = (data) => {
          const positions = layoutGraph(data)
          const parentMap = new Map()
          for (const edge of data.edges || []) {
            if (edge.kind === 'family') parentMap.set(edge.target, edge.source)
            else if (edge.kind === 'suite') parentMap.set(edge.target, edge.source)
          }
          const seen = new Set()
          for (const node of data.nodes) {
            seen.add(node.id)
            const shape = node.kind === 'root' ? { x: 0, y: 0, z: 0 } : (positions.get(node.id) || { x: 0, y: 0, z: 0 })
            const existing = store.nodes.get(node.id)
            if (existing) {
              existing.node = node
              if (!Number.isFinite(existing.baseX)) {
                existing.baseX = existing.x
                existing.baseY = existing.y
                existing.baseZ = existing.z
              }
              existing.targetX = shape.x
              existing.targetY = shape.y
              existing.targetZ = shape.z
              existing.targetWeight = Number(node.weight) || 0.3
              existing.targetRadius = radiusOf(node, existing.targetWeight)
              existing.targetAlpha = 1
              existing.parentId = parentMap.get(node.id) || null
              existing.orbitSpeed = node.kind === 'experience' ? 0.16 + 0.30 * Math.pow(Math.max(0.06, Math.min(1, Number(node.weight) || 0.3)), 1.8) : 0
              existing.orbitIndex = Math.max(0, Math.min(ORBIT_BUCKETS - 1, Math.round(existing.orbitSpeed * ORBIT_SCALE)))
              existing.spinSpeed = node.kind === 'family' ? 0.10 : node.kind === 'root' ? 0.06 : 0.08
              existing.phaseSin = Math.sin(existing.phase)
              existing.phaseCos = Math.cos(existing.phase)
              existing.phase13Sin = Math.sin(existing.phase * 1.3)
              existing.phase13Cos = Math.cos(existing.phase * 1.3)
            } else {
              store.nodes.set(node.id, {
                node, x: shape.x, y: shape.y, z: shape.z,
                baseX: shape.x, baseY: shape.y, baseZ: shape.z,
                targetX: shape.x, targetY: shape.y, targetZ: shape.z,
                parentId: parentMap.get(node.id) || null,
                orbitSpeed: node.kind === 'experience' ? 0.16 + 0.30 * Math.pow(Math.max(0.06, Math.min(1, Number(node.weight) || 0.3)), 1.8) : 0,
                spinSpeed: node.kind === 'family' ? 0.10 : node.kind === 'root' ? 0.06 : 0.08,
                spinAngle: 0,
                r: 0, alpha: 0, targetAlpha: 1,
                currentWeight: 0.08, targetWeight: Number(node.weight) || 0.3,
                targetRadius: radiusOf(node, Number(node.weight) || 0.3),
                phase: rand(`${node.id}p`) * Math.PI * 2, drift: 0.7 + rand(`${node.id}d`) * 0.8,
                phaseSin: 0, phaseCos: 1, phase13Sin: 0, phase13Cos: 1,
                orbitIndex: 0,
                screenX: 0, screenY: 0, screenF: 1, depth: 1,
              })
              const created = store.nodes.get(node.id)
              created.phaseSin = Math.sin(created.phase)
              created.phaseCos = Math.cos(created.phase)
              created.phase13Sin = Math.sin(created.phase * 1.3)
              created.phase13Cos = Math.cos(created.phase * 1.3)
              created.orbitIndex = Math.max(0, Math.min(ORBIT_BUCKETS - 1, Math.round(created.orbitSpeed * ORBIT_SCALE)))
            }
          }
          for (const [id, entry] of store.nodes) if (!seen.has(id)) entry.targetAlpha = 0
          const seenEdges = new Set()
          for (const edge of data.edges) {
            const key = `${edge.source}->${edge.target}`
            seenEdges.add(key)
            const existing = store.edges.get(key)
            if (existing) {
              existing.edge = edge
              existing.targetStrength = Number(edge.strength) || 0.3
            } else {
              store.edges.set(key, {
                edge, currentStrength: 0, targetStrength: Number(edge.strength) || 0.3,
                particles: Array.from({ length: 1 + Math.round((Number(edge.strength) || 0.3) * 3) }, () => Math.random()),
              })
            }
          }
          for (const [key, edge] of store.edges) if (!seenEdges.has(key)) edge.targetStrength = 0
          while (store.dust.length < dustCount) {
            store.dust.push({
              x: Math.random(), y: Math.random(),
              vx: (Math.random() - 0.5) * 0.006, vy: (Math.random() - 0.5) * 0.004,
              size: 0.4 + Math.random() * 1.1, alpha: 0.03 + Math.random() * 0.12,
            })
          }
          store.dust.length = Math.min(store.dust.length, dustCount)
        }
        const pick = (clientX, clientY) => {
          const rect = canvas.getBoundingClientRect()
          const x = clientX - rect.left
          const y = clientY - rect.top
          const cell = 32
          const grid = new Map()
          for (const [, entry] of store.nodes) {
            if (entry.alpha < 0.15) continue
            const key = `${Math.floor(entry.screenX / cell)},${Math.floor(entry.screenY / cell)}`
            const list = grid.get(key) || []
            list.push(entry)
            grid.set(key, list)
          }
          let best = null
          let bestDistance = 26
          const cx = Math.floor(x / cell)
          const cy = Math.floor(y / cell)
          for (let gx = cx - 1; gx <= cx + 1; gx += 1) {
            for (let gy = cy - 1; gy <= cy + 1; gy += 1) {
              for (const entry of (grid.get(`${gx},${gy}`) || [])) {
                const distance = Math.hypot(entry.screenX - x, entry.screenY - y)
                if (distance < Math.max(bestDistance, entry.r + 6) && distance < bestDistance + entry.r) {
                  best = entry
                  bestDistance = distance
                }
              }
            }
          }
          return best
        }
        const onPointerDown = (event) => {
          if (event.button !== 0) return
          lastInteraction = performance.now()
          store.autoPauseUntil = 0
          cam.velYaw = 0
          cam.velPitch = 0
          store.viewYaw = 0
          store.viewPitch = 0
          store.dragging = {
            x: event.clientX, y: event.clientY,
            lastX: event.clientX, lastY: event.clientY, lastAt: performance.now(),
            yaw: cam.yaw, pitch: cam.pitch, velYaw: 0, velPitch: 0,
            pointerId: event.pointerId,
          }
          store.dragMoved = false
          canvas.style.cursor = 'grabbing'
          try { if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId) } catch {}
        }
        const onPointerMove = (event) => {
          lastInteraction = performance.now()
          if (store.dragging) {
            const dx = event.clientX - store.dragging.x
            const dy = event.clientY - store.dragging.y
            if (Math.hypot(dx, dy) > 4) store.dragMoved = true
            const now = performance.now()
            const moveDt = Math.max(8, now - (store.dragging.lastAt || now))
            const stepYaw = (event.clientX - (store.dragging.lastX === undefined ? store.dragging.x : store.dragging.lastX)) * 0.006
            const stepPitch = (event.clientY - (store.dragging.lastY === undefined ? store.dragging.y : store.dragging.lastY)) * 0.006
            cam.yaw = store.dragging.yaw + dx * 0.006
            // 拖拽方向贴手：往下拖，画面跟着往下走。
            cam.pitch = Math.max(-1.35, Math.min(1.35, store.dragging.pitch + dy * 0.006))
            store.dragging.velYaw = Math.max(-2.4, Math.min(2.4, stepYaw / (moveDt / 1000)))
            store.dragging.velPitch = Math.max(-1.6, Math.min(1.6, stepPitch / (moveDt / 1000)))
            store.dragging.lastX = event.clientX
            store.dragging.lastY = event.clientY
            store.dragging.lastAt = now
            return
          }
          if (event.target !== canvas) { store.hovered = null; return }
          const hit = pick(event.clientX, event.clientY)
          store.hovered = hit === null ? null : hit.node.id
          canvas.style.cursor = hit === null ? 'grab' : 'pointer'
        }
        const onPointerLeave = () => {
          store.hovered = null
          canvas.style.cursor = 'grab'
        }
        const onPointerUp = (event) => {
          if (store.dragging && !store.dragMoved) {
            const hit = pick(event.clientX, event.clientY)
            store.selected = hit === null ? null : hit.node.id
            store.pulse = 0
            setSelection(hit === null ? null : hit.node)
          }
          if (store.dragging) {
            const stalled = performance.now() - (store.dragging.lastAt || 0) > 90
            cam.velYaw = stalled ? 0 : (store.dragging.velYaw || 0)
            cam.velPitch = stalled ? 0 : (store.dragging.velPitch || 0)
          }
          store.dragging = null
          // 松手后先停自转 1.2s，给用户看一眼刚拖到的角度；再恢复。
          store.autoPauseUntil = performance.now() + 1200
          canvas.style.cursor = 'grab'
          try { if (canvas.releasePointerCapture && event.pointerId !== undefined) canvas.releasePointerCapture(event.pointerId) } catch {}
        }
        const onWheel = (event) => {
          lastInteraction = performance.now()
          event.preventDefault()
          store.userZoom = true
          const factor = event.deltaY > 0 ? 1.08 : 0.92
          const next = Math.min(3200, Math.max(520, cam.dist * factor))
          const k = next / cam.dist
          // 以鼠标位置为缩放锚点：光标下的点保持不动，而不是永远缩向中心太阳。
          const rect = canvas.getBoundingClientRect()
          const dx = event.clientX - rect.left - width / 2
          const dy = event.clientY - rect.top - height / 2
          cam.panX = cam.panX / k + dx * (1 / k - 1)
          cam.panY = cam.panY / k + dy * (1 / k - 1)
          cam.dist = next
        }
        resize()
        sync(viewData)
        const fitCamera = (immediate = false, scale = 1) => {
          if (store.userZoom && !immediate) return
          let bound = 1
          for (const entry of store.nodes.values()) bound = Math.max(bound, Math.hypot(entry.x, entry.y, entry.z))
          const target = Math.max(900, Math.min(2800, bound * 2.9 * scale))
          if (immediate) {
            cam.dist = target
            cam.panX = 0
            cam.panY = 0
            store.fit = null
          } else {
            store.fit = { from: cam.dist, to: target, at: performance.now() }
          }
        }
        // 进入关系图时按“滚轮再放大两档”的默认大小（0.81 = 两次滚轮缩放）。
        fitCamera(true, 0.81)
        fitRef.current = () => { store.userZoom = false; cam.panX = 0; cam.panY = 0; fitCamera(false) }
        zoomRef.current = (factor) => { store.userZoom = true; cam.dist = Math.min(3200, Math.max(520, cam.dist * factor)) }
        const refreshPalette = () => {
          if (paletteKey !== 'dsh') return
          palette = readDshGraphPalette(canvas)
          radialCache.clear()
        }
        let themeObserver = null
        try {
          themeObserver = new MutationObserver(refreshPalette)
          themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
          if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
        } catch {
          themeObserver = null
        }
        const onResize = () => { resize(); fitCamera() }
        const onFullscreen = () => requestAnimationFrame(() => { resize() })
        window.addEventListener('resize', onResize)
        document.addEventListener('fullscreenchange', onFullscreen)
        window.addEventListener('pointermove', onPointerMove)
        window.addEventListener('pointerup', onPointerUp)
        canvas.addEventListener('pointerdown', onPointerDown)
        canvas.addEventListener('pointerleave', onPointerLeave)
        canvas.addEventListener('wheel', onWheel, { passive: false })
        canvas.style.cursor = 'grab'
        let pinchDistance = 0
        const touchSpan = (event) => Math.hypot(event.touches[0].clientX - event.touches[1].clientX, event.touches[0].clientY - event.touches[1].clientY)
        const onTouchStart = (event) => {
          if (event.touches.length !== 2) return
          pinchDistance = touchSpan(event)
          store.dragging = null
          event.preventDefault()
        }
        const onTouchMove = (event) => {
          if (event.touches.length !== 2 || pinchDistance <= 0) return
          lastInteraction = performance.now()
          const next = touchSpan(event)
          if (next > 0 && zoomRef.current) zoomRef.current(pinchDistance / next)
          pinchDistance = next
          event.preventDefault()
        }
        const onTouchEnd = () => { pinchDistance = 0 }
        canvas.addEventListener('touchstart', onTouchStart, { passive: false })
        canvas.addEventListener('touchmove', onTouchMove, { passive: false })
        canvas.addEventListener('touchend', onTouchEnd)
        canvas.addEventListener('touchcancel', onTouchEnd)
        let frameCount = 0
        const draw = (now) => {
          if ((typeof document !== 'undefined' && document.hidden) || !onScreen) {
            last = now
            raf = requestAnimationFrame(draw)
            return
          }
          const idle = now - lastInteraction > 2000
          if (idle && now - lastDrawAt < 32) {
            last = now
            raf = requestAnimationFrame(draw)
            return
          }
          lastDrawAt = now
          frameCount += 1
          const frameStart = performance.now()
          if (frameCount % 30 === 0 && paletteKey === 'dsh') palette = readDshGraphPalette(canvas)
          const dt = Math.min(0.05, (now - last) / 1000)
          last = now
          store.t += dt
          store.pulse += dt * 1.4
          if (store.fit !== null) {
            const progress = Math.min(1, (now - store.fit.at) / 420)
            const eased = 1 - Math.pow(1 - progress, 3)
            cam.dist = store.fit.from + (store.fit.to - store.fit.from) * eased
            if (progress >= 1) store.fit = null
          }
          // 松手惯性：拖拽的角速度继续滑一小段，再衰减；不覆盖原来的自动旋转。
          if (store.dragging === null) {
            if (Math.abs(cam.velYaw) > 0.0005 || Math.abs(cam.velPitch) > 0.0005) {
              cam.yaw += cam.velYaw * dt
              cam.pitch = Math.max(-1.35, Math.min(1.35, cam.pitch + cam.velPitch * dt))
              const damp = Math.exp(-dt / 0.22)
              cam.velYaw *= damp
              cam.velPitch *= damp
            } else {
              cam.velYaw = 0
              cam.velPitch = 0
            }
          }
          const calm = store.dragging === null ? Math.max(0, Math.min(1, (now - lastInteraction - 1500) / 1800)) : 0
          // 空闲呼吸只加在渲染视角上，不回写 cam.yaw/pitch；鼠标一动很快归零。
          store.viewYaw = Math.sin(store.t * 0.9) * 0.012 * calm
          store.viewPitch = Math.cos(store.t * 0.7) * 0.007 * calm
          if (rotation !== 0 && store.dragging === null && now > (store.autoPauseUntil || 0)) cam.yaw += rotation * dt
          const cx = width / 2
          const cy = height / 2
          const cameraTrig = {
            cy: Math.cos(cam.yaw + (store.viewYaw || 0)),
            sy: Math.sin(cam.yaw + (store.viewYaw || 0)),
            cp: Math.cos(cam.pitch + (store.viewPitch || 0)),
            sp: Math.sin(cam.pitch + (store.viewPitch || 0)),
            sin1: Math.sin(store.t / 3200), cos1: Math.cos(store.t / 3200),
            sin2: Math.sin(store.t / 4100), cos2: Math.cos(store.t / 4100),
            sin3: Math.sin(store.t / 2700), cos3: Math.cos(store.t / 2700),
            sin55: Math.sin(store.t * 0.55), cos55: Math.cos(store.t * 0.55),
          }
          const orbitSin = store.orbitSin || (store.orbitSin = new Float32Array(ORBIT_BUCKETS))
          const orbitCos = store.orbitCos || (store.orbitCos = new Float32Array(ORBIT_BUCKETS))
          for (let index = 0; index < ORBIT_BUCKETS; index += 1) {
            const angle = store.t * index / ORBIT_SCALE
            orbitSin[index] = Math.sin(angle)
            orbitCos[index] = Math.cos(angle)
          }
          ctx.clearRect(0, 0, width, height)
          // 很轻的暗角：让视线落在中间的主星上，浅色主题只加一点墨感。
          // 预渲染版与逐帧重建版是同一条渐变，只是画一次存起来（0.47）。
          const vignetteSurface = vignetteFor(width, height, palette.dark)
          if (vignetteSurface !== null) {
            ctx.drawImage(vignetteSurface, 0, 0, width, height)
          } else {
            const vignette = ctx.createRadialGradient(cx, cy, Math.min(width, height) * 0.18, cx, cy, Math.max(width, height) * 0.72)
            vignette.addColorStop(0, 'rgba(0, 0, 0, 0)')
            vignette.addColorStop(1, palette.dark ? 'rgba(0, 0, 0, .30)' : 'rgba(15, 23, 42, .045)')
            ctx.fillStyle = vignette
            ctx.fillRect(0, 0, width, height)
          }
          for (const particle of store.dust) {
            particle.x += particle.vx * dt
            particle.y += particle.vy * dt
            if (particle.x < 0) particle.x += 1
            if (particle.x > 1) particle.x -= 1
            if (particle.y < 0) particle.y += 1
            if (particle.y > 1) particle.y -= 1
            ctx.globalAlpha = particle.alpha
            ctx.fillStyle = palette.dust
            ctx.beginPath()
            ctx.arc(particle.x * width, particle.y * height, particle.size, 0, Math.PI * 2)
            ctx.fill()
          }
          for (const entry of store.nodes.values()) {
            const move = Math.min(1, dt * 3)
            if (!Number.isFinite(entry.baseX)) {
              entry.baseX = entry.x
              entry.baseY = entry.y
              entry.baseZ = entry.z
            }
            if (Number.isFinite(entry.targetX)) entry.baseX += (entry.targetX - entry.baseX) * move
            if (Number.isFinite(entry.targetY)) entry.baseY += (entry.targetY - entry.baseY) * move
            if (Number.isFinite(entry.targetZ)) entry.baseZ += (entry.targetZ - entry.baseZ) * move
            entry.spinAngle = store.t * (entry.spinSpeed || 0) + entry.phase
            entry.currentWeight += (entry.targetWeight - entry.currentWeight) * Math.min(1, dt * 4)
            entry.alpha += (entry.targetAlpha - entry.alpha) * Math.min(1, dt * 4)
            entry.r += (entry.targetRadius - entry.r) * Math.min(1, dt * 6)
          }
          // 分类主星本身用更慢的角速度绕根漂移；原子云跟着主星当前位置走，
          // 这样主星、原子云、技能带不是同一块板在转。
          for (const entry of store.nodes.values()) {
            if (entry.node.kind !== 'family') continue
            const angle = store.t * 0.018 + (entry.phase || 0)
            entry.x = entry.baseX * Math.cos(angle) - entry.baseZ * Math.sin(angle)
            entry.y = entry.baseY
            entry.z = entry.baseX * Math.sin(angle) + entry.baseZ * Math.cos(angle)
          }
          for (const entry of store.nodes.values()) {
            const parent = entry.parentId ? store.nodes.get(entry.parentId) : null
            if (entry.node.kind === 'family') {
              // 上面第一遍已经算过主星漂移。
            } else if (parent && parent !== entry) {
              // 小原子像小星星一样绕主题节点公转；技能仍随套件的自旋走。
              const orbitIndex = entry.orbitIndex || 0
              const cosA = entry.node.kind === 'experience' ? orbitCos[orbitIndex] : Math.cos(parent.spinAngle || 0)
              const sinA = entry.node.kind === 'experience' ? orbitSin[orbitIndex] : Math.sin(parent.spinAngle || 0)
              const dx = entry.baseX - parent.baseX
              const dz = entry.baseZ - parent.baseZ
              const pivotX = parent.node.kind === 'family' ? parent.x : parent.baseX
              const pivotZ = parent.node.kind === 'family' ? parent.z : parent.baseZ
              entry.x = pivotX + dx * cosA - dz * sinA
              entry.z = pivotZ + dx * sinA + dz * cosA
              entry.y = entry.baseY
            } else {
              entry.x = entry.baseX
              entry.y = entry.baseY
              entry.z = entry.baseZ
            }
            project(entry, cameraTrig)
          }
          const tProject = performance.now()
          const focusId = store.selected !== null ? store.selected : store.hovered
          // 邻居集合只在选中/悬停或边数变化时重算；不每帧扫全量边。
          const neighborKey = `${store.selected}|${store.hovered}|${store.edges.size}`
          if (store.neighborKey !== neighborKey) {
            const nextNeighbors = new Set()
            if (focusId !== null) {
              nextNeighbors.add(focusId)
              for (const edgeState of store.edges.values()) {
                if (edgeState.edge.source === focusId) nextNeighbors.add(edgeState.edge.target)
                if (edgeState.edge.target === focusId) nextNeighbors.add(edgeState.edge.source)
              }
            }
            store.neighborKey = neighborKey
            store.neighborSet = nextNeighbors
          }
          const neighbors = store.neighborSet
          const edgeList = store.edges
          const pulses = []
          let lastDash = ''
          let lastBlur = 0
          let lastStroke = ''
          let lastShadow = ''
          for (const [key, edgeState] of edgeList) {
            edgeState.currentStrength += (edgeState.targetStrength - edgeState.currentStrength) * Math.min(1, dt * 3)
            const from = store.nodes.get(edgeState.edge.source)
            const to = store.nodes.get(edgeState.edge.target)
            if (!from || !to) continue
            const strength = edgeState.currentStrength
            if (strength < 0.02 && edgeState.targetStrength === 0) { store.edges.delete(key); continue }
            if (strength < 0.02 || from.alpha < 0.1 || to.alpha < 0.1) continue
            const near = (from.screenF + to.screenF) * 0.5
            const bright = focusId !== null && (edgeState.edge.source === focusId || edgeState.edge.target === focusId)
            const relatedEdge = focusId === null || bright
            const isSuiteEdge = edgeState.edge.kind === 'suite'
            const isLabelEdge = edgeState.edge.kind === 'label'
            // 同标签关系是“弱连接”，但必须看得见：原先 0.025 + 0.32×strength ≈ 0.08 透明度，
            // 在深色背景上几乎等于没有线。这里单独给 label 边一个可见基线。
            if (isLabelEdge) {
              ctx.globalAlpha = Math.min(0.78, (0.16 + strength * 0.9) * near) * (relatedEdge ? 1 : (isolateRef.current ? 0.03 : 0.18)) * (bright ? 1.3 : 1)
            } else {
              ctx.globalAlpha = Math.min(1, (0.025 + strength * 0.32) * near * (bright ? 1.9 : 1)) * (relatedEdge ? 1 : (isolateRef.current ? 0.02 : 0.1))
            }
            const strokeColor = isLabelEdge ? (palette.node2 || palette.edge) : (isSuiteEdge ? (palette.glow || palette.node) : (palette.edge || palette.node))
            if (strokeColor !== lastStroke) { ctx.strokeStyle = strokeColor; lastStroke = strokeColor }
            ctx.lineWidth = isLabelEdge
              ? (0.7 + strength * 2.4) * near
              : (0.2 + strength * (bright ? 2.4 : (isSuiteEdge ? 2.1 : 1.7))) * near
            const dash = isLabelEdge ? 'label' : (isSuiteEdge ? 'suite' : (edgeState.edge.kind === 'derived' ? 'derived' : ''))
            if (dash !== lastDash) {
              ctx.setLineDash(dash === 'label' ? [3, 5] : dash === 'suite' ? [5, 3] : dash === 'derived' ? [2, 3] : [])
              lastDash = dash
            }
            const blur = !isLabelEdge && bloom && bright ? (4 + strength * 10) * near : 0
            if (blur !== lastBlur) { ctx.shadowBlur = blur; lastBlur = blur }
            const shadow = edgeState.edge.kind === 'derived' ? palette.node2 : palette.glow
            if (shadow !== lastShadow) { ctx.shadowColor = shadow; lastShadow = shadow }
            ctx.beginPath()
            ctx.moveTo(from.screenX, from.screenY)
            ctx.lineTo(to.screenX, to.screenY)
            ctx.stroke()
            if (strength > 0.1) {
              const particles = edgeState.particles
              particles[0] = (particles[0] + dt * (0.05 + strength * 0.45) * (bright ? 1.7 : 1)) % 1
              if (pulses.length < 180 || bright) {
                const progress = particles[0]
                const dx = to.screenX - from.screenX
                const dy = to.screenY - from.screenY
                if (dx * dx + dy * dy > 1) {
                  const px = from.screenX + dx * progress
                  const py = from.screenY + dy * progress
                  pulses.push({
                    x: px,
                    y: py,
                    r: Math.max(0.7, (0.6 + strength * 1.3) * near),
                    alpha: Math.min(0.95, (0.22 + strength * 0.5) * near * (bright ? 1.35 : 1)),
                    color: bright ? palette.highlight : (palette.glow || palette.highlight),
                  })
                }
              }
            }
          }
          ctx.setLineDash([])
          ctx.shadowBlur = 0
          const tEdges = performance.now()
          if (pulses.length > 0) {
            ctx.save()
            ctx.globalCompositeOperation = 'lighter'
            // 能量包：外层柔光 + 中层色晕 + 白热核心，整体只有“点”那么大。
            for (const pulse of pulses) {
              ctx.fillStyle = pulse.color
              ctx.globalAlpha = Math.min(0.42, pulse.alpha * 0.16)
              ctx.beginPath()
              ctx.arc(pulse.x, pulse.y, pulse.r * 3.2, 0, Math.PI * 2)
              ctx.fill()
            }
            for (const pulse of pulses) {
              ctx.fillStyle = pulse.color
              ctx.globalAlpha = Math.min(0.62, pulse.alpha * 0.34)
              ctx.beginPath()
              ctx.arc(pulse.x, pulse.y, pulse.r * 1.85, 0, Math.PI * 2)
              ctx.fill()
            }
            for (const pulse of pulses) {
              ctx.fillStyle = pulse.color
              ctx.globalAlpha = pulse.alpha
              ctx.beginPath()
              ctx.arc(pulse.x, pulse.y, Math.max(0.6, pulse.r), 0, Math.PI * 2)
              ctx.fill()
              ctx.globalAlpha = Math.min(1, pulse.alpha * 0.9)
              ctx.fillStyle = '#ffffff'
              ctx.beginPath()
              ctx.arc(pulse.x, pulse.y, Math.max(0.45, pulse.r * 0.42), 0, Math.PI * 2)
              ctx.fill()
            }
            ctx.restore()
          }
          const tPulses = performance.now()
          const ordered = store.ordered || (store.ordered = [])
          ordered.length = 0
          for (const entry of store.nodes.values()) ordered.push(entry)
          ordered.sort((left, right) => right.depth - left.depth)
          let polyBudget = GRAPH_POLY_BUDGET
          for (const entry of ordered) {
            if (entry.alpha <= 0.01) { if (entry.targetAlpha === 0) store.nodes.delete(entry.node.id); continue }
            if (entry.screenX < -60 || entry.screenX > width + 60 || entry.screenY < -60 || entry.screenY > height + 60) continue
            const node = entry.node
            const isSelected = store.selected !== null && store.selected === node.id
            const glitchNode = glitch && (node.recent || isSelected)
            // 三类节点分开取色：原子=主色、主题=第二停靠点、技能=高亮色。
            // 这样主题渐变（多停靠点）才看得出来，不然图上一片单色。
            const color = node.kind === 'skill' ? (palette.highlight || palette.node) : node.kind === 'family' ? (palette.node2 || palette.node) : palette.node
            const energy = node.kind === 'experience' && Number.isFinite(node.energy) ? node.energy : 1
            const related = focusId === null || neighbors.has(node.id)
            const screenRadius = Math.max(0.4, entry.r * entry.screenF * (0.85 + entry.currentWeight * 0.3))
            const baseAlpha = entry.alpha * Math.min(1, 0.2 + entry.screenF * 0.85) * energy * (related ? 1 : (isolateRef.current && focusId !== null ? 0.06 : 0.3)) * (isSelected ? 1.2 : 1)
            // L3a：1px 左右的星点直接按绝对坐标画实心圆，省掉 save/translate/scale 与渐变。
            if (screenRadius <= 1.1 && !isSelected && !glitchNode) {
              ctx.globalAlpha = Math.max(0, Math.min(1, baseAlpha))
              ctx.fillStyle = color
              ctx.beginPath()
              ctx.arc(entry.screenX, entry.screenY, Math.max(0.5, screenRadius), 0, Math.PI * 2)
              ctx.fill()
              continue
            }
            // L3b：1–2.8px 的原子用预渲染贴图；逐颗 drawImage 仍按深度顺序合成，
            // 密集处的叠色和原来的径向渐变一致。
            if (node.kind === 'experience' && screenRadius > 1.1 && screenRadius <= 2.8 && !isSelected && !glitchNode) {
              const bucket = Math.round(screenRadius * 4) / 4
              let sprite = entry.sprite
              if (sprite === undefined || entry.spriteBucket !== bucket || entry.spriteColor !== color || entry.spriteDark !== palette.dark || entry.spritePalette !== palette.key) {
                sprite = atomSpriteFor(color, bucket, palette.dark)
                entry.sprite = sprite
                entry.spriteBucket = bucket
                entry.spriteColor = color
                entry.spriteDark = palette.dark
                entry.spritePalette = palette.key
              }
              if (sprite !== null) {
                ctx.globalAlpha = Math.max(0, Math.min(1, baseAlpha))
                ctx.drawImage(sprite.surface, entry.screenX - sprite.sizeCss / 2, entry.screenY - sprite.sizeCss / 2, sprite.sizeCss, sprite.sizeCss)
                continue
              }
            }
            const breathing = node.recent ? 1 + Math.sin(store.t * 1.8 + entry.phase) * 0.09 : 1 + Math.sin(store.t * 0.9 + entry.phase) * 0.02
            const alphaBase = baseAlpha * breathing
            const paint = (offsetX, offsetY, alphaMultiplier) => {
              ctx.save()
              ctx.translate(entry.screenX + offsetX, entry.screenY + offsetY)
              ctx.globalAlpha = Math.max(0, Math.min(1, alphaBase * alphaMultiplier))
              ctx.shadowBlur = 0
              ctx.shadowColor = 'transparent'
              ctx.scale(breathing, breathing)
              // 选中/闪烁的小节点仍走完整画法，保留光晕与重影。
              if (screenRadius <= 1.1) {
                ctx.fillStyle = color
                ctx.beginPath()
                ctx.arc(0, 0, Math.max(0.5, screenRadius), 0, Math.PI * 2)
                ctx.fill()
                ctx.restore()
                return
              }
              // 恒星感 = 白热星心 + 本体色 + 十字星芒 + 很淡的外晕。
              // 之前外晕太浓太大、星心用中间调，叠在一起就成一团发霉的污渍。
              const glowColor = palette.glow || color
              let style = entry.paintStyle
              if (style === undefined || entry.styleColor !== color || entry.stylePalette !== palette.key) {
                style = paintStyleFor(node, color, palette)
                entry.paintStyle = style
                entry.styleColor = color
                entry.stylePalette = palette.key
              }
              const hot = style.hot
              const sun = node.kind === 'root' ? (paletteKey === 'universe' ? GRAPH_SUN_UNIVERSE : paletteKey === 'cosmos' ? GRAPH_SUN_COSMOS : GRAPH_SUN_DEFAULT) : null
              const haloColor = sun ? sun.glow : glowColor
              const haloRadius = screenRadius * 2
              if (screenRadius > 2.6) {
                // 光晕和星芒用叠加混合：亮处更亮（星星是发光体），
                // 浅色主题上也不会叠出一片脏兮兮的暗晕。
                ctx.save()
                ctx.globalCompositeOperation = 'lighter'
                const haloBucket = Math.round(screenRadius * 2) / 2
                const haloDark = palette.dark ? 1 : 0
                let halo = entry.halo
                if (halo === undefined || entry.haloColor !== haloColor || entry.haloBucket !== haloBucket || entry.haloDark !== haloDark) {
                  halo = cachedRadial(`halo|${haloColor}|${haloDark}|${haloBucket}`, screenRadius * 0.34, haloRadius, () => [
                    [0, withAlpha(haloColor, 0.3)],
                    [0.42, withAlpha(haloColor, 0.1)],
                    [1, withAlpha(haloColor, 0)],
                  ])
                  entry.halo = halo
                  entry.haloColor = haloColor
                  entry.haloBucket = haloBucket
                  entry.haloDark = haloDark
                }
                ctx.fillStyle = halo
                ctx.beginPath()
                ctx.arc(0, 0, haloRadius, 0, Math.PI * 2)
                ctx.fill()
                // 小星点只给光晕，大一点的才加星芒，免得缩远后一片刺
                if (screenRadius > 3.8) drawStarFlare(ctx, screenRadius * 2.6, haloColor, 0.26)
                ctx.restore()
              }
              // 中心主星：外面一层日冕 + 8 条缓慢旋转的恒星芒，里面保留二十面体晶壳。
              if (node.kind === 'root') {
                const coronaKey = `corona|${sun.hot}|${sun.glow}|${Math.round(screenRadius * 2) / 2}`
                const corona = cachedRadial(coronaKey, screenRadius * 0.2, screenRadius * 4.6, () => [
                  [0, withAlpha(sun.hot, 0.36)],
                  [0.42, withAlpha(sun.glow, 0.16)],
                  [1, withAlpha(sun.glow, 0)],
                ])
                ctx.save()
                ctx.globalCompositeOperation = 'lighter'
                ctx.fillStyle = corona
                ctx.beginPath()
                ctx.arc(0, 0, screenRadius * 4.6, 0, Math.PI * 2)
                ctx.fill()
                if (paletteKey === 'universe') drawStarRays(ctx, screenRadius * 5.2, sun.ray, 0.5, entry.spinAngle * 0.35)
                else drawCameraSunBars(ctx, screenRadius, GRAPH_SUN_BAR, store.t)
                ctx.restore()
              }
              // 正多面体：发光线框 + 半透明面；技能/原子缩小后仍退回 2D 轮廓。
              const solid = graphSolidForNode(node)
              const polyMinRadius = node.kind === 'skill' ? 1.8 : 2.8
              // 主题主星 2D 化：全部主题都画正多面体会把预算顶到 76/80，画面也失去主次。
              // 只有「条数 ≥8 的大主题 / 选中 / 悬停」保留多面体，其余走六边形 + 光晕。
              const familyPoly = isSelected || store.hovered === node.id || (Number(node.count) || 0) >= 8
              const poly = solid && screenRadius > polyMinRadius && (node.kind === 'family' ? familyPoly : (node.kind === 'suite' || node.kind === 'root' || isSelected || node.kind === 'skill')) && (isSelected || polyBudget > 0)
              if (poly) {
                polyBudget -= 1
                drawPolyhedron(ctx, screenRadius * 1.55, color, solid, entry.spinAngle, {
                  faceAlpha: node.kind === 'root' ? 0.20 : node.kind === 'family' ? 0.38 : node.kind === 'skill' ? 0.42 : 0.42,
                  edgeAlpha: 0.95,
                  glow: true,
                })
                if (node.kind === 'root') {
                  const starKey = `star|${sun.hot}|${Math.round(screenRadius * 2) / 2}`
                  const starCore = cachedRadial(starKey, 0, screenRadius * 1.1, () => [
                    [0, 'rgba(255, 255, 255, 1)'],
                    [0.35, withAlpha(sun.hot, Math.min(1, 0.75 * STAR_CORE_BOOST))],
                    [1, withAlpha(sun.hot, 0)],
                  ])
                  ctx.save()
                  ctx.globalCompositeOperation = 'lighter'
                  ctx.fillStyle = starCore
                  ctx.beginPath()
                  ctx.arc(0, 0, screenRadius * 1.1, 0, Math.PI * 2)
                  ctx.fill()
                  // 白热核心再叠一层，中央光点大约亮 0.5 倍。
                  ctx.globalAlpha = 0.95
                  ctx.fillStyle = '#ffffff'
                  ctx.beginPath()
                  ctx.arc(0, 0, Math.max(1, screenRadius * 0.42), 0, Math.PI * 2)
                  ctx.fill()
                  ctx.restore()
                }
                if (screenRadius > 1.4) {
                  ctx.fillStyle = 'rgba(255, 255, 255, .95)'
                  ctx.beginPath()
                  ctx.arc(0, 0, Math.max(0.8, screenRadius * 0.32), 0, Math.PI * 2)
                  ctx.fill()
                }
                ctx.restore()
                return
              }
              const coreBucket = Math.round(screenRadius * 2) / 2
              const coreDark = palette.dark ? 1 : 0
              let core = entry.coreGradient
              if (core === undefined || entry.coreColor !== color || entry.coreHot !== hot || entry.coreBucket !== coreBucket || entry.coreDark !== coreDark) {
                core = cachedRadial(`core|${color}|${hot}|${coreDark}|${coreBucket}`, 0, Math.max(0.6, screenRadius), () => [
                  [0, withAlpha(hot, 0.98)],
                  [0.5, withAlpha(color, 0.96)],
                  // 边缘留一点实色，别糊成一团：星星是「亮点 + 星芒」，不是一团雾
                  [1, withAlpha(color, 0.72)],
                ])
                entry.coreGradient = core
                entry.coreColor = color
                entry.coreHot = hot
                entry.coreBucket = coreBucket
                entry.coreDark = coreDark
              }
              ctx.fillStyle = core
              ctx.strokeStyle = style.stroke
              ctx.lineWidth = isSelected ? 1.6 : 0.6
              drawGraphShape(ctx, screenRadius, node.kind)
              if (screenRadius > 1.6) {
                // 星心那一点高光：整颗星最亮的位置，定出「光源在中心」
                ctx.fillStyle = style.dot
                ctx.beginPath()
                ctx.arc(0, 0, Math.max(0.7, screenRadius * 0.34), 0, Math.PI * 2)
                ctx.fill()
              }
              if (node.kind === 'skill' || node.kind === 'suite') {
                ctx.beginPath()
                ctx.arc(0, 0, screenRadius * (node.kind === 'suite' ? 2.2 : 1.9), 0, Math.PI * 2)
                ctx.strokeStyle = color
                ctx.lineWidth = node.kind === 'suite' ? 1.1 : 0.9
                if (node.kind === 'suite') ctx.setLineDash([3, 2.4])
                ctx.stroke()
                if (node.kind === 'suite') ctx.setLineDash([])
              }
              ctx.restore()
            }
            paint(0, 0, 1)
            if (glitch && (node.recent || isSelected)) {
              ctx.save()
              ctx.globalCompositeOperation = 'lighter'
              paint(1.4, 0, 0.16)
              ctx.restore()
            }
            if (isSelected) {
              const phase = store.pulse % 1
              ctx.save()
              ctx.globalAlpha = (1 - phase) * 0.75
              ctx.strokeStyle = palette.highlight
              ctx.lineWidth = 1.2
              ctx.beginPath()
              ctx.arc(entry.screenX, entry.screenY, screenRadius + 8 + phase * 52, 0, Math.PI * 2)
              ctx.stroke()
              ctx.restore()
            }
          }
          const tNodes = performance.now()
          // 节点名默认关闭；开关打开才走标签布局与 measureText。
          if (showLabelsRef.current) {
          ctx.font = '11px ui-sans-serif, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif'
          const candidates = []
          const seenLabels = new Set()
          const addLabel = (entry, priority) => {
            if (!entry || entry.alpha < 0.1 || seenLabels.has(entry.node.id)) return
            seenLabels.add(entry.node.id)
            candidates.push({ entry, priority })
          }
          addLabel(store.selected === null ? null : store.nodes.get(store.selected), 0)
          addLabel(store.hovered === null ? null : store.nodes.get(store.hovered), 0)
          for (const entry of store.nodes.values()) {
            if (entry.node.kind === 'family') addLabel(entry, 1)
            else if (entry.node.kind === 'suite') addLabel(entry, 2)
            else if (entry.node.kind === 'experience' && entry.screenF > 1.05 && entry.currentWeight >= 0.5) addLabel(entry, 3)
          }
          candidates.sort((left, right) => left.priority - right.priority || right.entry.currentWeight - left.entry.currentWeight)
          const placedLabels = []
          let labelCount = 0
          for (const candidate of candidates) {
            if (labelCount >= 16) break
            const entry = candidate.entry
            const raw = String(entry.node.label || entry.node.id || '')
            if (raw === '') continue
            const label = raw.length > 26 ? `${raw.slice(0, 25)}…` : raw
            let textWidth = labelWidths.get(label)
            if (textWidth === undefined) {
              textWidth = ctx.measureText(label).width
              labelWidths.set(label, textWidth)
            }
            // 右半边的星把标签放到左侧，靠近边缘时不再被迫挤成一列；
            // 上下再给几档错位，主题多的时候也能尽量每个都露出来。
            const side = entry.screenX > width * 0.62 ? -1 : 1
            const rawX = entry.screenX + side * (Math.max(8, entry.r * entry.screenF) + 6) - (side < 0 ? textWidth : 0)
            const x = Math.max(6, Math.min(width - textWidth - 20, rawX))
            const yOffsets = [0, -22, 22, -44, 44]
            let box = null
            for (const offset of yOffsets) {
              const y = Math.max(6, Math.min(height - 30, entry.screenY - 10 + offset))
              const candidateBox = { x: x - 2, y: y - 2, w: textWidth + 18, h: 24 }
              if (placedLabels.some((other) => candidateBox.x < other.x + other.w && candidateBox.x + candidateBox.w > other.x && candidateBox.y < other.y + other.h && candidateBox.y + candidateBox.h > other.y)) continue
              box = candidateBox
              break
            }
            if (box === null) continue
            placedLabels.push(box)
            const y = box.y + 2
            labelCount += 1
            ctx.save()
            ctx.globalAlpha = 0.94
            ctx.fillStyle = palette.dark ? 'rgba(10, 14, 24, .86)' : 'rgba(255, 255, 255, .94)'
            ctx.strokeStyle = palette.dark ? 'rgba(255, 255, 255, .18)' : 'rgba(15, 23, 42, .14)'
            ctx.lineWidth = 1
            ctx.beginPath()
            if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, textWidth + 14, 20, 6)
            else ctx.rect(x, y, textWidth + 14, 20)
            ctx.fill()
            ctx.stroke()
            ctx.fillStyle = palette.dark ? '#f1f5f9' : '#0f172a'
            ctx.fillText(label, x + 7, y + 14)
            ctx.restore()
          }
          }
          ctx.globalAlpha = 1
          ctx.shadowBlur = 0
          const tLabels = performance.now()
          const frameMs = tLabels - frameStart
          frameTimes.push(frameMs)
          if (frameTimes.length > 120) frameTimes.shift()
          phaseAvg.project = phaseAvg.project * 0.9 + (tProject - frameStart) * 0.1
          phaseAvg.edges = phaseAvg.edges * 0.9 + (tEdges - tProject) * 0.1
          phaseAvg.pulses = phaseAvg.pulses * 0.9 + (tPulses - tEdges) * 0.1
          phaseAvg.nodes = phaseAvg.nodes * 0.9 + (tNodes - tPulses) * 0.1
          phaseAvg.labels = phaseAvg.labels * 0.9 + (tLabels - tNodes) * 0.1
          const frameCounts = opCounts ? { ...opCounts } : undefined
          if (frameCount % 30 === 0 && typeof window !== 'undefined') {
            const p50 = graphPercentile(frameTimes, 0.5)
            const p95 = graphPercentile(frameTimes, 0.95)
            const total = frameTimes.reduce((sum, value) => sum + value, 0)
            let tier = 'high'
            try { tier = localStorage.getItem('eng:graph-quality') || 'high' } catch { /* 隐私模式忽略 */ }
            const sample = {
              nodes: store.nodes.size,
              edges: store.edges.size,
              size: { width: Math.round(width), height: Math.round(height), dpr: Math.round(dpr * 100) / 100 },
              fps: Math.round(1000 / Math.max(1, total / Math.max(1, frameTimes.length))),
              p50: Math.round(p50 * 10) / 10,
              p95: Math.round(p95 * 10) / 10,
              frame: Math.round(frameMs * 10) / 10,
              phases: {
                project: Math.round(phaseAvg.project * 100) / 100,
                edges: Math.round(phaseAvg.edges * 100) / 100,
                pulses: Math.round(phaseAvg.pulses * 100) / 100,
                nodes: Math.round(phaseAvg.nodes * 100) / 100,
                labels: Math.round(phaseAvg.labels * 100) / 100,
              },
              counts: frameCounts,
              tier,
              at: Date.now(),
            }
            window.__engGraph = sample
            if (perfOn && Date.now() - (store.perfPostAt || 0) > 5000) {
              store.perfPostAt = Date.now()
              try { request('/graph-perf', { method: 'POST', body: sample }).catch(() => {}) } catch { /* 统计失败不影响画面 */ }
            }
          }
          if (opCounts) for (const key of Object.keys(opCounts)) delete opCounts[key]
          raf = requestAnimationFrame(draw)
        }
        raf = requestAnimationFrame(draw)
        return () => {
          cancelAnimationFrame(raf)
          window.removeEventListener('resize', onResize)
          document.removeEventListener('fullscreenchange', onFullscreen)
          window.removeEventListener('pointermove', onPointerMove)
          window.removeEventListener('pointerup', onPointerUp)
          if (themeObserver !== null) themeObserver.disconnect()
          if (visibilityObserver !== null) visibilityObserver.disconnect()
          canvas.removeEventListener('pointerdown', onPointerDown)
          canvas.removeEventListener('pointerleave', onPointerLeave)
          canvas.removeEventListener('wheel', onWheel)
          canvas.removeEventListener('touchstart', onTouchStart)
          canvas.removeEventListener('touchmove', onTouchMove)
          canvas.removeEventListener('touchend', onTouchEnd)
          canvas.removeEventListener('touchcancel', onTouchEnd)
        }
      }, [viewData, settings.data, paused])
      const surfaceStyle = paletteNow === 'universe'
        ? { background: 'radial-gradient(circle at 50% 45%, #0a2a3d 0%, #04121d 52%, #010307 100%)' }
        : paletteNow === 'cosmos'
        ? { background: 'radial-gradient(circle at 50% 42%, #1b264d 0%, #07142f 52%, #000714 100%)' }
        : paletteNow === 'codex' && surfaceNow === 'theme'
          ? { background: 'radial-gradient(circle at 50% 42%, #1a1438 0%, #0d0b26 55%, #050418 100%)' }
          : surfaceNow === 'dark'
            ? { background: '#0b1020' }
            : surfaceNow === 'light' ? { background: '#f6f8fc' } : undefined
      const familyNodes = graph.data && Array.isArray(graph.data.nodes) ? graph.data.nodes.filter((node) => node.kind === 'family') : []
      const kindLabels = { root: '根', family: '主题', experience: '原子' }
      const focusedFamilyNode = focusedFamily === null ? null : (familyNodes.find((node) => node.id === focusedFamily) || null)
      const graphSummary = graph.data && graph.data.summary ? graph.data.summary : null
      const zoomBy = (factor) => { if (zoomRef.current) zoomRef.current(factor) }
      const cycleNode = (direction) => {
        const nodes = (viewData && Array.isArray(viewData.nodes) ? viewData.nodes : []).filter((node) => node.kind !== 'root')
        if (nodes.length === 0) return
        const index = nodes.findIndex((node) => selection !== null && node.id === selection.id)
        const next = nodes[(index + direction + nodes.length) % nodes.length]
        selectNode(next)
      }
      // 0.44 D7：原本这里有两个各自绝对定位的浮层 —— .eng-graph-note 与 .eng-graph-detail
      // 都钉在 right:14 / bottom:14，选中节点时叠在一起。现在合成一张底部单卡：
      // 有选中就展开详情（note 降级为卡内一行），没选中才单独显示「已显示 N / M」。
      const noteRow = (graph.data && (graph.data.nodes.length > viewData.nodes.length || viewData.truncated || allowAll))
        ? h('div', { className: 'eng-graph-note' },
          h('span', null, `${focusedFamilyNode ? `只看「${focusedFamilyNode.label || focusedFamilyNode.id}」 · ` : ''}${allowAll && !viewData.truncated && viewData.nodes.length === graph.data.nodes.length
            ? `已显示全部 ${viewData.nodes.length} 个节点`
            : `已显示 ${viewData.nodes.length} / ${graph.data.nodes.length}${viewData.truncated ? `（上限 ${GRAPH_NODE_CAP}）` : ''}`}`),
          (viewData.truncated || allowAll)
            ? h('button', {
              type: 'button',
              className: 'eng-graph-note-btn',
              title: allowAll
                ? '恢复 1,200 节点上限'
                : (graph.data.nodes.length > GRAPH_NODE_CAP ? '大图可能掉帧：一次渲染全部节点' : '加载全部节点'),
              onClick: () => setAllowAll((value) => !value),
            }, allowAll ? `恢复 ${GRAPH_NODE_CAP}` : '加载全部')
            : null)
        : null

      return h('div', {
        ref: wrapRef,
        className: 'eng-graph-canvas-wrap',
        style: surfaceStyle,
        tabIndex: 0,
        role: 'group',
        'aria-label': 'GAM 记忆图谱关系图；方向键切换主题与原子，/ 搜索，+/- 缩放，0 适配，空格暂停',
        onKeyDown: (event) => {
          if (event.target && (event.target.tagName === 'INPUT' || event.target.tagName === 'BUTTON')) return
          if (event.key === '+' || event.key === '=') { zoomBy(0.9); event.preventDefault() }
          else if (event.key === '-') { zoomBy(1.1); event.preventDefault() }
          else if (event.key === '0') { if (fitRef.current) fitRef.current(); event.preventDefault() }
          else if (event.key === ' ') { setPaused((value) => !value); event.preventDefault() }
          else if (event.key === 'ArrowRight') { cycleNode(1); event.preventDefault() }
          else if (event.key === 'ArrowLeft') { cycleNode(-1); event.preventDefault() }
          else if (event.key === 'Escape') {
            if (panelOpen) { setPanelOpen(false); return }
            stateRef.current.selected = null
            setSelection(null)
            setIsolate(false)
          }
          else if (event.key === 'i' || event.key === 'I') { if (selection !== null) setIsolate((value) => !value) }
          else if (event.key === '/') { setPanelOpen(true); event.preventDefault() }
        },
      },
        h('canvas', { ref: canvasRef, className: 'eng-graph-canvas', 'aria-label': '3D 记忆海' }),
        h('div', { className: 'eng-graph-view-bar' },
          h('span', { className: 'eng-graph-view-tag' }, '关系图')),
        h('button', {
          className: 'eng-graph-fullscreen',
          type: 'button',
          title: fullscreen ? '退出全屏' : '全屏',
          'aria-label': fullscreen ? '退出全屏' : '全屏',
          'aria-pressed': fullscreen ? 'true' : 'false',
          onClick: toggleFullscreen,
        }, h(NavIcon, { name: fullscreen ? 'collapse' : 'expand' })),
        h('button', {
          className: 'eng-graph-drawer-toggle',
          type: 'button',
          'aria-expanded': panelOpen ? 'true' : 'false',
          'aria-controls': 'eng-graph-settings',
          title: '关系图设置（快捷键 / 搜索）',
          onClick: () => setPanelOpen((value) => !value),
        }, panelOpen ? '收起设置' : '关系图设置'),
        panelOpen ? h('div', {
          id: 'eng-graph-settings',
          className: 'eng-graph-drawer',
          role: 'dialog',
          'aria-label': '关系图设置',
          onKeyDown: (event) => { if (event.key === 'Escape') { setPanelOpen(false); event.stopPropagation() } },
        },
          h('div', { className: 'eng-graph-drawer-head' },
            h('strong', null, '关系图设置'),
            h('button', { type: 'button', className: 'eng-graph-drawer-close', onClick: () => setPanelOpen(false), 'aria-label': '关闭设置' }, '关闭')),
          h('div', { className: 'eng-graph-search' },
            h('input', {
              ref: searchRef,
              className: 'eng-input eng-graph-search-input',
              placeholder: '搜索节点（Enter 跳转）',
              value: query,
              onChange: (event) => setQuery(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  if (searchHits[0]) { selectNode(searchHits[0]); setQuery('') }
                  event.preventDefault()
                } else if (event.key === 'Escape') { setQuery(''); setPanelOpen(false); event.stopPropagation() }
              },
            }),
            query.trim() !== '' ? h('div', { className: 'eng-graph-search-hits' },
              searchHits.length === 0
                ? h('div', { className: 'eng-muted', style: { padding: '6px 8px' } }, '没有匹配节点')
                : searchHits.map((node) => h('button', {
                  key: node.id,
                  type: 'button',
                  className: 'eng-graph-search-hit',
                  onClick: () => { selectNode(node); setQuery('') },
                }, `${node.label || node.id} · ${kindLabels[node.kind] || node.kind}`))) : null),
          h('div', { className: 'eng-graph-drawer-label' }, '筛选'),
          // 0.43 D3：单选筛选统一走 Segmented（chip 密度）。容器不再自己画边框，
          // 与设置页二级共用一套选中态。
          h(Segmented, {
            items: [['all', '全部'], ['family', '主题'], ['experience', '原子']].map(([key, label]) => ({ key, label })),
            value: kindFilter,
            onChange: setKindFilter,
            size: 'chip',
            semantic: 'filter',
            ariaLabel: '关系图节点筛选',
          }),

          h('div', { className: 'eng-graph-drawer-label' }, '视图'),
          h('div', { className: 'eng-graph-filters', role: 'group', 'aria-label': '关系图视图' },
            h('button', { type: 'button', onClick: () => { if (fitRef.current) fitRef.current() } }, '适配视图'),
            h('button', { type: 'button', 'data-active': paused ? 'true' : 'false', onClick: () => setPaused((value) => !value) }, paused ? '继续旋转' : '暂停旋转'),
            h('button', { type: 'button', 'data-active': simple ? 'true' : 'false', 'aria-pressed': simple ? 'true' : 'false', onClick: () => setSimple((value) => !value) }, '精简视图'),
            h('button', { type: 'button', title: '显示节点名（默认关闭，按本机记忆）', 'data-active': showLabels ? 'true' : 'false', 'aria-pressed': showLabels ? 'true' : 'false', onClick: toggleLabels }, '显示节点名'),
            selection === null ? null : h('button', { type: 'button', 'data-active': isolate ? 'true' : 'false', 'aria-pressed': isolate ? 'true' : 'false', onClick: () => setIsolate((value) => !value) }, isolate ? '显示全部' : '只看邻居')),
          h('div', { className: 'eng-graph-drawer-label' }, '图例'),
          graphSummary ? h('div', { className: 'eng-muted' },
            graphSummary.families + ' 个主题 · ' + graphSummary.experiences + ' 条原子 · 只画根 → 主题 → 原子') : null,
          h('div', { className: 'eng-graph-legend-inline' }, familyNodes.slice(0, 10).map((node) => h('button', {
            key: node.id,
            type: 'button',
            className: 'eng-graph-legend-btn',
            'data-active': focusedFamily === node.id ? 'true' : 'false',
            'aria-pressed': focusedFamily === node.id ? 'true' : 'false',
            title: '只看「' + (node.label || node.id) + '」：本主题 + 它的原子 + 相关边（再点一次恢复）',
            onClick: () => setFocusedFamily((current) => (current === node.id ? null : node.id)),
          },
          h('span', { className: 'eng-legend-dot' }),
          h('span', { className: 'eng-row-intent', title: node.label }, node.label || node.id),
          h('span', { className: 'eng-mono' }, String(node.count || 0))))),
          h('div', { className: 'eng-graph-drawer-label' }, '外观'),
          h(Segmented, {
            items: [['theme', '跟随主题'], ['light', '浅色'], ['dark', '深色']].map(([key, label]) => ({ key, label })),
            value: surfaceNow,
            onChange: pickSurface,
            size: 'chip',
            semantic: 'filter',
            ariaLabel: '关系图背景深浅',
          }),
          h(Segmented, {
            items: [['codex', '默认主题'], ['universe', '超能量体'], ['cosmos', '宇宙'], ['dsh', '跟随主题']].map(([key, label]) => ({ key, label })),
            value: paletteNow,
            onChange: pickPalette,
            size: 'chip',
            semantic: 'filter',
            ariaLabel: '关系图配色',
          })) : null,
        h('ul', { className: 'eng-visually-hidden', 'aria-label': '关系图节点列表' },
          (viewData && Array.isArray(viewData.nodes) ? viewData.nodes : [])
            .filter((node) => node.kind !== 'root')
            .slice(0, 300)
            .map((node) => h('li', { key: node.id },
              h('button', { type: 'button', onClick: () => selectNode(node) }, `${node.label || node.id}（${kindLabels[node.kind] || node.kind}）`)))),
        graph.error
          ? h('div', { className: 'eng-graph-error' },
            h(Banner, { bad: true }, graph.error))
          : null,
        selection === null ? noteRow : h('div', { className: 'eng-graph-detail' },
          h('div', { className: 'eng-graph-detail-meta' }, h(Badge, { tone: selection.kind === 'skill' ? 'warn' : selection.kind === 'suite' ? 'brand' : selection.kind === 'family' ? 'brand' : 'muted' }, kindLabels[selection.kind] || selection.kind)),
          h('h3', { className: 'eng-graph-detail-title' }, selection.label || selection.id),
          h('dl', { className: 'eng-kv' },


            selection.kind === 'skill' ? h('dt', null, '使用') : null,
            selection.kind === 'skill' ? h('dd', null, `uses ${selection.uses || 0} · helped ${selection.helped || 0} · hurt ${selection.hurt || 0}`) : null,
            selection.kind === 'skill' && (selection.childCount || 0) > 0 ? h('dt', null, '子技能') : null,
            selection.kind === 'skill' && (selection.childCount || 0) > 0 ? h('dd', null, String(selection.childCount)) : null,
            selection.kind === 'suite' ? h('dt', null, '子技能数') : null,
            selection.kind === 'suite' ? h('dd', null, String(selection.count || 0)) : null,
            selection.kind === 'family' ? h('dt', null, '原子数') : null,
            selection.kind === 'family' ? h('dd', null, String(selection.count || 0)) : null,
            h('dt', null, 'id'), h('dd', { className: 'eng-mono' }, selection.kind === 'family' ? graphFamilyNameOf(selection.id) : (selection.experienceId || String(selection.id || '').replace(/^(exp|skill|suite):/, '')))),
          noteRow === null ? null : h('div', { className: 'eng-graph-detail-note' }, noteRow),
          onOpen !== null && selection.kind === 'experience' && selection.experienceId
            ? h('button', {
              type: 'button',
              className: 'eng-graph-detail-open',
              onClick: () => onOpen(selection.experienceId),
            }, '查看记忆预览')
            : null))
    }

