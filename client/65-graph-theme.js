/* module: 65-graph-theme */
    /**
     * 颜色换算缓存（0.47 性能：每帧几百次 withAlpha/lightenColor，正则解析一遍太浪费）。
     * 纯函数输出按「源色 + 参数」记忆，颜色串来自调色板，键空间很小。
     */
    const colorMemo = new Map()
    const memoColor = (key, build) => {
      const hit = colorMemo.get(key)
      if (hit !== undefined) return hit
      const value = build()
      if (colorMemo.size >= 512) colorMemo.clear()
      colorMemo.set(key, value)
      return value
    }
    function lightenColor(color, amount = 0.55) {
      const text = String(color || '').trim()
      return memoColor('L|' + text + '|' + amount, () => {
        let r = 0
        let g = 0
        let b = 0
        let a = 1
        const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
        const rgb = text.match(/^rgba?\(([^)]+)\)$/i)
        if (hex) {
          const value = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
          r = parseInt(value.slice(0, 2), 16)
          g = parseInt(value.slice(2, 4), 16)
          b = parseInt(value.slice(4, 6), 16)
        } else if (rgb) {
          const parts = rgb[1].split(/[\s,\/]+/).filter(Boolean)
          r = Number(parts[0]) || 0
          g = Number(parts[1]) || 0
          b = Number(parts[2]) || 0
          a = parts[3] === undefined ? 1 : Number(parts[3])
        } else {
          return color
        }
        const mix = (channel) => Math.round(channel + (255 - channel) * amount)
        return `rgba(${mix(r)}, ${mix(g)}, ${mix(b)}, ${a})`
      })
    }

    /** 给任意颜色套一个 alpha（hex / rgb / rgba 都吃），用于「中心亮 → 边缘透明」的发光渐变。 */
    function withAlpha(color, alpha) {
      const text = String(color || '').trim()
      const value = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1))
      return memoColor('A|' + text + '|' + value, () => {
        const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/iu)
        if (hex) {
          const full = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
          return `rgba(${parseInt(full.slice(0, 2), 16)}, ${parseInt(full.slice(2, 4), 16)}, ${parseInt(full.slice(4, 6), 16)}, ${value})`
        }
        const rgb = text.match(/^rgba?\(([^)]+)\)$/iu)
        if (rgb) {
          const parts = rgb[1].split(/[\s,\/]+/u).filter(Boolean)
          return `rgba(${Math.round(Number(parts[0]) || 0)}, ${Math.round(Number(parts[1]) || 0)}, ${Math.round(Number(parts[2]) || 0)}, ${value})`
        }
        return `rgba(128, 128, 128, ${value})`
      })
    }

    /** 颜色 → {r,g,b}（hex / rgb / rgba）；解析不了返回 null。 */
    function parseRgbColor(color) {
      const text = String(color || '').trim()
      const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/iu)
      if (hex) {
        const full = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
        return { r: parseInt(full.slice(0, 2), 16), g: parseInt(full.slice(2, 4), 16), b: parseInt(full.slice(4, 6), 16) }
      }
      const rgb = text.match(/^rgba?\(([^)]+)\)$/iu)
      if (rgb) {
        const parts = rgb[1].split(/[\s,\/]+/u).filter(Boolean)
        return { r: Math.round(Number(parts[0]) || 0), g: Math.round(Number(parts[1]) || 0), b: Math.round(Number(parts[2]) || 0) }
      }
      return null
    }

    function rgbToHsl(rgb) {
      const r = rgb.r / 255
      const g = rgb.g / 255
      const b = rgb.b / 255
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const l = (max + min) / 2
      if (max === min) return { h: 0, s: 0, l }
      const delta = max - min
      const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min)
      let h
      if (max === r) h = ((g - b) / delta + (g < b ? 6 : 0)) / 6
      else if (max === g) h = ((b - r) / delta + 2) / 6
      else h = ((r - g) / delta + 4) / 6
      return { h, s, l }
    }

    function hslToHex(h, s, l) {
      const hue = ((h % 1) + 1) % 1
      const channel = (p, q, t) => {
        let value = t
        if (value < 0) value += 1
        if (value > 1) value -= 1
        if (value < 1 / 6) return p + (q - p) * 6 * value
        if (value < 1 / 2) return q
        if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6
        return p
      }
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s
      const p = 2 * l - q
      const r = Math.round(channel(p, q, hue + 1 / 3) * 255)
      const g = Math.round(channel(p, q, hue) * 255)
      const b = Math.round(channel(p, q, hue - 1 / 3) * 255)
      return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`
    }

    /** 颜色饱和度（0~1）；读不到颜色按 0 处理。 */
    function colorSaturation(color) {
      const rgb = parseRgbColor(color)
      if (rgb === null) return 0
      return rgbToHsl(rgb).s
    }

    /**
     * 把主题里的颜色变成能画的节点色：保色相，把饱和度提上来、亮度压进可读区间。
     * 主题背景渐变多是接近纯白的粉/薰衣草（#fff8fc 这种），直接压暗就变灰——
     * 之前「切到跟随主题后整张图发灰」就是这一步只做了明暗、没补饱和度。
     */
    function vividColor(color, dark) {
      const rgb = parseRgbColor(color) || { r: 128, g: 128, b: 128 }
      const hsl = rgbToHsl(rgb)
      // 保色相；饱和度抬到能分辨的下限、但不拉到荧光（昔涟这种柔和主题要留点灰调）
      const saturation = dark
        ? Math.min(0.86, Math.max(hsl.s, 0.58))
        : Math.min(0.8, Math.max(hsl.s, 0.55))
      const lightness = dark
        ? Math.min(0.74, Math.max(hsl.l, 0.62))
        : Math.min(0.62, Math.max(hsl.l, 0.5))
      return hslToHex(hsl.h, saturation, lightness)
    }

    // 「蓝紫星辰」= dsh-codex-effort-slider 那条推理能量滑条的渐变：
    // #4d93f8 蓝 → #6d28d9 深紫 → #9333ea 紫 → #c084fc 淡紫（滑条实色为 #3b1178→#c084fc，
    // 两端取更亮的一档，保证图上节点在浅色/深色主题都看得清）。
    const CODEX_STAR_STOPS = [
      { node: '#6d28d9', nodeLight: '#a78bfa', node2: '#4d93f8', edge: '#7c3aed', highlight: '#c084fc', glow: '#9333ea', dust: '#c4b5fd' },
      { node: '#4d93f8', nodeLight: '#93c5fd', node2: '#9333ea', edge: '#6d28d9', highlight: '#c084fc', glow: '#6d28d9', dust: '#bfdbfe' },
    ]

    const GRAPH_NODE_CAP = 1200
    const GRAPH_PALETTES = {
      dsh: {},
      codex: { bg: '#050418', bgInner: '#0d0b26', node: CODEX_STAR_STOPS[0].node, node2: CODEX_STAR_STOPS[0].node2, edge: CODEX_STAR_STOPS[0].edge, highlight: CODEX_STAR_STOPS[0].highlight, warn: '#c084fc', ok: '#7aaaff', bad: '#f472b6', glow: CODEX_STAR_STOPS[0].glow, dust: CODEX_STAR_STOPS[0].dust, bloom: 20, dark: true },
      universe: { bg: '#02070d', bgInner: '#061a26', node: '#7df9ff', node2: '#4da3ff', edge: '#2ec5ff', highlight: '#eaffff', warn: '#ffd166', ok: '#7dffd4', bad: '#ff4f9a', glow: '#00e5ff', dust: '#bff8ff', bloom: 22, dark: true },
      cosmos: { bg: '#000714', bgInner: '#07142f', node: '#88def6', node2: '#cc32b2', edge: '#2f2ce0', highlight: '#e9f3ff', warn: '#ffd166', ok: '#7dffd4', bad: '#ff4f9a', glow: '#7a3cff', dust: '#cfe0ff', bloom: 22, dark: true },
      cyberpunk: { bg: '#020308', bgInner: '#071023', node: '#00f0ff', node2: '#ff2bd6', edge: '#7b2cff', highlight: '#ff2bd6', warn: '#ffd166', ok: '#39ff88', bad: '#ff3b5c', glow: '#ff2bd6', dust: '#8fe9ff', bloom: 22 },
      aurora: { bg: '#010208', bgInner: '#06101a', node: '#7dffd4', node2: '#b892ff', edge: '#7cc7ff', highlight: '#c9b6ff', warn: '#ffe3a3', glow: '#9dffdf', dust: '#bfffe9', bloom: 18 },
      blackgold: { bg: '#060504', bgInner: '#141006', node: '#ffcc66', node2: '#ff9f2e', edge: '#b9852f', highlight: '#ffe3a3', warn: '#ffcf7a', glow: '#ffb84d', dust: '#ffe3a3', bloom: 16 },
      steampunk: { bg: '#0a0604', bgInner: '#1a0f08', node: '#d9a441', node2: '#b85c2a', edge: '#8a4b22', highlight: '#ffb35c', warn: '#e8c07a', glow: '#ffb35c', dust: '#e0b07a', bloom: 14 },
      qingmo: { bg: '#060909', bgInner: '#0c1614', node: '#8fd6c9', node2: '#c85a4a', edge: '#5f9e93', highlight: '#c85a4a', warn: '#d9c7a7', glow: '#a7e8dd', dust: '#cfe8e0', bloom: 12 },
      minimal: { bg: '#020305', bgInner: '#0a1017', node: '#bfe9ff', node2: '#9fb3c8', edge: '#5c7c99', highlight: '#dff4ff', warn: '#d5dee8', glow: '#a8d8ff', dust: '#9fb3c8', bloom: 6 },
      lava: { bg: '#080302', bgInner: '#1c0805', node: '#ff7a18', node2: '#ff2d2d', edge: '#8a2b12', highlight: '#ffc27a', warn: '#ffb347', glow: '#ff9a3c', dust: '#ffc27a', bloom: 24, ringFill: 'rgba(8,3,2,.55)' },
    }

    /**
     * 十字星芒：给大一点的节点加两长两短的细光线，读起来才像「恒星」而不是一团晕。
     * 线宽和透明度都随半径走，缩远了自动看不见，不会糊成一片。
     */
    function drawStarFlare(ctx, length, color, alpha) {
      if (!(length > 2.4)) return
      ctx.save()
      ctx.strokeStyle = withAlpha(color, alpha)
      ctx.lineCap = 'round'
      ctx.lineWidth = Math.max(0.5, Math.min(1.4, length * 0.045))
      ctx.beginPath()
      ctx.moveTo(-length, 0)
      ctx.lineTo(length, 0)
      ctx.moveTo(0, -length)
      ctx.lineTo(0, length)
      ctx.stroke()
      ctx.globalAlpha *= 0.6
      ctx.lineWidth = Math.max(0.4, Math.min(1, length * 0.03))
      const diagonal = length * 0.62
      ctx.beginPath()
      ctx.moveTo(-diagonal * 0.7, -diagonal * 0.7)
      ctx.lineTo(diagonal * 0.7, diagonal * 0.7)
      ctx.moveTo(diagonal * 0.7, -diagonal * 0.7)
      ctx.lineTo(-diagonal * 0.7, diagonal * 0.7)
      ctx.stroke()
      ctx.restore()
    }

    /** 恒星芒：8 条长短交替的射线，慢慢转，给中心主星一点“恒星”感。 */
    function drawStarRays(ctx, length, color, alpha, phase) {
      if (!(length > 3)) return
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      ctx.strokeStyle = withAlpha(color, alpha)
      ctx.lineCap = 'round'
      ctx.lineWidth = Math.max(0.7, Math.min(1.6, length * 0.018))
      for (let index = 0; index < 8; index += 1) {
        const angle = phase + (Math.PI / 4) * index
        const inner = length * 0.16
        const outer = index % 2 === 0 ? length : length * 0.62
        ctx.beginPath()
        ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner)
        ctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer)
        ctx.stroke()
      }
      ctx.restore()
    }

    /** 两根屏幕固定（billboard）的光晕条：有自己的慢旋转 + 呼吸式闪烁/伸缩。 */
    function drawCameraSunBars(ctx, radius, color, time = 0) {
      if (!(radius > 3)) return
      const spin = time * 0.06
      const breathe = 0.86 + 0.14 * Math.sin(time * 0.7)
      const bars = [[-0.16, 5.6, 0.5], [0.92, 4.0, 0.34]]
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      ctx.lineCap = 'round'
      for (let index = 0; index < bars.length; index += 1) {
        const [baseAngle, lengthScale, alpha] = bars[index]
        const angle = baseAngle + spin + index * 0.18
        const ux = Math.cos(angle)
        const uy = Math.sin(angle)
        const flicker = 0.82 + 0.18 * Math.sin(time * 0.9 + index * 1.7)
        const half = radius * lengthScale * (0.92 + 0.08 * Math.sin(time * 0.55 + index * 2.1))
        const xA = -ux * half
        const yA = -uy * half
        const xB = ux * half
        const yB = uy * half
        const gradient = ctx.createLinearGradient(xA, yA, xB, yB)
        gradient.addColorStop(0, withAlpha(color, 0))
        gradient.addColorStop(0.5, withAlpha(color, alpha * flicker * breathe))
        gradient.addColorStop(1, withAlpha(color, 0))
        ctx.strokeStyle = gradient
        ctx.globalAlpha = 0.4
        ctx.lineWidth = Math.max(1.6, radius * 0.72 * breathe)
        ctx.beginPath()
        ctx.moveTo(xA, yA)
        ctx.lineTo(xB, yB)
        ctx.stroke()
        ctx.globalAlpha = 0.85
        ctx.lineWidth = Math.max(0.8, radius * 0.22 * breathe)
        ctx.beginPath()
        ctx.moveTo(xA, yA)
        ctx.lineTo(xB, yB)
        ctx.stroke()
      }
      ctx.restore()
    }

    /** 5 种正多面体：线框 + 半透明面；顶点已归一到单位球。 */
    function buildGraphSolids() {
      const norm = (v) => { const len = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / len, v[1] / len, v[2] / len] }
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
      const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
      const edgesOf = (vertices, faces) => {
        const set = new Set()
        for (const face of faces) {
          for (let i = 0; i < face.length; i += 1) {
            const a = face[i]
            const b = face[(i + 1) % face.length]
            set.add(a < b ? a + ':' + b : b + ':' + a)
          }
        }
        return [...set].map((key) => key.split(':').map(Number))
      }
      const tetra = {
        vertices: [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map(norm),
        faces: [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]],
      }
      tetra.edges = edgesOf(tetra.vertices, tetra.faces)
      const cube = {
        vertices: [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]].map(norm),
        faces: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
      }
      cube.edges = edgesOf(cube.vertices, cube.faces)
      const octa = {
        vertices: [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(norm),
        faces: [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]],
      }
      octa.edges = edgesOf(octa.vertices, octa.faces)
      const t = (1 + Math.sqrt(5)) / 2
      const raw = []
      for (const a of [1, -1]) for (const b of [1, -1]) {
        raw.push([0, a, b * t], [a, b * t, 0], [b * t, 0, a])
      }
      const icoVertices = raw.map(norm)
      const icoFaces = []
      const edgeSet = new Set()
      for (let i = 0; i < raw.length; i += 1) for (let j = i + 1; j < raw.length; j += 1) {
        if (Math.abs(Math.hypot(raw[i][0] - raw[j][0], raw[i][1] - raw[j][1], raw[i][2] - raw[j][2]) - 2) < 0.01) edgeSet.add(i + ':' + j)
      }
      for (let i = 0; i < raw.length; i += 1) for (let j = i + 1; j < raw.length; j += 1) for (let k = j + 1; k < raw.length; k += 1) {
        if (edgeSet.has(i + ':' + j) && edgeSet.has(i + ':' + k) && edgeSet.has(j + ':' + k)) icoFaces.push([i, j, k])
      }
      const icosa = { vertices: icoVertices, faces: icoFaces }
      icosa.edges = edgesOf(icoVertices, icoFaces)
      const dual = icoFaces.map((face) => norm(face.reduce((sum, index) => [sum[0] + icoVertices[index][0] / 3, sum[1] + icoVertices[index][1] / 3, sum[2] + icoVertices[index][2] / 3], [0, 0, 0])))
      const around = icoVertices.map((vertex, index) => icoFaces.map((face, fi) => (face.includes(index) ? fi : -1)).filter((fi) => fi >= 0))
      const dodecaFaces = around.map((faceIndexes, vertexIndex) => {
        const n = norm(icoVertices[vertexIndex])
        const ref = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
        const u = norm(cross(n, ref))
        const w = cross(n, u)
        return faceIndexes.slice().sort((a, b) => {
          const pa = dual[a]
          const pb = dual[b]
          return Math.atan2(dot(pa, w), dot(pa, u)) - Math.atan2(dot(pb, w), dot(pb, u))
        })
      })
      const dodeca = { vertices: dual, faces: dodecaFaces }
      dodeca.edges = edgesOf(dual, dodecaFaces)
      return { tetra, cube, octa, dodeca, icosa }
    }
    const GRAPH_SOLIDS = buildGraphSolids()
    const GRAPH_SOLID_FOR_KIND = { root: 'icosa', family: 'dodeca', suite: 'cube', skill: 'tetra' }
    const GRAPH_SUN_DEFAULT = { hot: '#ffffff', glow: '#ffffff', ray: '#ffffff', core: '#ffffff' }
    const GRAPH_SUN_UNIVERSE = { hot: '#dbe7ff', glow: '#7a6bff', ray: '#eaf1ff', core: '#ffffff' }
    const GRAPH_SUN_COSMOS = { hot: '#e6f0ff', glow: '#5d8dff', ray: '#eef6ff', core: '#ffffff' }
    const GRAPH_SUN = GRAPH_SUN_DEFAULT
    const GRAPH_SUN_BAR = '#fff2c6'
    const GRAPH_POLY_BUDGET = 80
    const STAR_CORE_BOOST = 1.5
    /** 主技能=没有父级的顶层技能，用正八面体；子技能仍是正四面体。 */
    const graphSolidForNode = (node) => (node && node.kind === 'skill' && (!node.parent || node.depth === 0) ? GRAPH_SOLIDS.octa : GRAPH_SOLIDS[GRAPH_SOLID_FOR_KIND[node.kind]])

    /**
     * 多面体的面/棱样式只跟「颜色 + 两个 alpha 档」有关，每帧却要拼 8 条 rgba 串（profile 里最贵的一段）。
     * 按颜色记忆化，键空间 = 调色板颜色数 × 3 档，命中时只做一次 Map.get。
     */
    const POLY_STYLE_LIMIT = 512
    const polyStyleCache = new Map()
    const polyStyleFor = (color, faceAlpha, edgeAlpha) => {
      const key = color + '|' + faceAlpha + '|' + edgeAlpha
      const hit = polyStyleCache.get(key)
      if (hit !== undefined) return hit
      const light = lightenColor(color, 0.55)
      const bands = Array.from({ length: 6 }, (_, band) => {
        const depth = (band + 0.5) / 6
        return withAlpha(light, Math.min(1, (0.22 + 0.74 * Math.pow(depth, 1.15)) * edgeAlpha))
      })
      const style = { face: withAlpha(color, faceAlpha), glow: withAlpha(color, 0.10), bands }
      if (polyStyleCache.size >= POLY_STYLE_LIMIT) polyStyleCache.clear()
      polyStyleCache.set(key, style)
      return style
    }

    /** 发光线框正多面体：面半透明、棱线带 shadowBlur，按 spine 自旋。 */
    function drawPolyhedron(ctx, radius, color, solid, spin, options = {}) {
      if (!solid || radius <= 0.4) return
      const style = polyStyleFor(
        color,
        options.faceAlpha === undefined ? 0.36 : options.faceAlpha,
        options.edgeAlpha === undefined ? 0.95 : options.edgeAlpha,
      )
      const cosY = Math.cos(spin)
      const sinY = Math.sin(spin)
      const cosX = Math.cos(spin * 0.63)
      const sinX = Math.sin(spin * 0.63)
      // 每帧 14 个主题 × 数十个顶点/面，逐帧 map/filter 会制造大量短命对象。
      // 投影数组只跟 solid 有关，挂到 solid 上复用；每帧只改写数值、不重新分配。
      const scratch = solid.__scratch || (solid.__scratch = {
        points: solid.vertices.map(() => ({ x: 0, y: 0, z: 0 })),
        edgeInfo: solid.edges.map(([a, b]) => ({ a, b, depth: 0 })),
        faceDepth: solid.faces.map((face) => ({ face, z: 0 })),
        frontFaces: [],
        buckets: Array.from({ length: 6 }, () => []),
      })
      const points = scratch.points
      for (let index = 0; index < solid.vertices.length; index += 1) {
        const vertex = solid.vertices[index]
        const x = vertex[0] * cosY + vertex[2] * sinY
        const z = -vertex[0] * sinY + vertex[2] * cosY
        const y = vertex[1]
        const point = points[index]
        point.x = x * radius
        point.y = (y * cosX - z * sinX) * radius
        point.z = y * sinX + z * cosX
      }
      const edgeInfo = scratch.edgeInfo
      for (let index = 0; index < solid.edges.length; index += 1) {
        const edge = solid.edges[index]
        const info = edgeInfo[index]
        info.a = edge[0]
        info.b = edge[1]
        info.depth = (points[edge[0]].z + points[edge[1]].z) / 2
      }
      const faceDepth = scratch.faceDepth
      for (let index = 0; index < solid.faces.length; index += 1) {
        const face = solid.faces[index]
        let sum = 0
        for (let order = 0; order < face.length; order += 1) sum += points[face[order]].z
        const info = faceDepth[index]
        info.face = face
        info.z = sum / face.length
      }
      const frontFaces = scratch.frontFaces
      frontFaces.length = 0
      for (const face of faceDepth) if (face.z >= 0) frontFaces.push(face)
      const baseWidth = Math.max(0.65, Math.min(2.2, radius * 0.075))
      ctx.save()
      // 正面片合并成一次 fill。
      if (frontFaces.length > 0) {
        ctx.globalCompositeOperation = 'source-over'
        ctx.fillStyle = style.face
        ctx.beginPath()
        for (const { face } of frontFaces) {
          face.forEach((index, order) => {
            const point = points[index]
            if (order === 0) ctx.moveTo(point.x, point.y)
            else ctx.lineTo(point.x, point.y)
          })
          ctx.closePath()
        }
        ctx.fill()
      }
      ctx.globalCompositeOperation = 'lighter'
      // 棱按深度分 6 档：从背后 0.22 渐亮到正面 0.96，不再“转到一半突然变暗”。
      const bands = 6
      const buckets = scratch.buckets
      for (let index = 0; index < bands; index += 1) buckets[index].length = 0
      for (const edge of edgeInfo) {
        const t = Math.max(0, Math.min(1, (edge.depth + 1) / 2))
        buckets[Math.min(bands - 1, Math.floor(t * bands))].push(edge)
      }
      if (options.glow) {
        ctx.strokeStyle = style.glow
        ctx.lineWidth = baseWidth * 3.4
        ctx.beginPath()
        for (const { a, b } of edgeInfo) {
          ctx.moveTo(points[a].x, points[a].y)
          ctx.lineTo(points[b].x, points[b].y)
        }
        ctx.stroke()
      }
      for (let band = 0; band < bands; band += 1) {
        const list = buckets[band]
        if (list.length === 0) continue
        const depth = (band + 0.5) / bands
        ctx.strokeStyle = style.bands[band]
        ctx.lineWidth = baseWidth * (0.9 + depth * 0.18)
        ctx.beginPath()
        for (const { a, b } of list) {
          ctx.moveTo(points[a].x, points[a].y)
          ctx.lineTo(points[b].x, points[b].y)
        }
        ctx.stroke()
      }
      ctx.restore()
    }

    function drawGraphShape(ctx, radius, kind = 'experience') {
      if (radius <= 0.2) return
      ctx.beginPath()
      if (kind === 'family') {
        // 主题是“主星”：六边形，和原子的圆点一眼分得开。
        for (let index = 0; index < 6; index += 1) {
          const angle = (Math.PI / 3) * index - Math.PI / 6
          const x = Math.cos(angle) * radius * 1.04
          const y = Math.sin(angle) * radius * 1.04
          if (index === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.closePath()
      } else if (kind === 'skill') {
        // 技能是四面体：缩小到线框画不动时，用三角形轮廓收尾；
        // 不退回通用菱形，否则同一种节点在缩放时会“变形”。
        ctx.moveTo(0, -radius * 1.18)
        ctx.lineTo(radius * 1.02, radius * 0.72)
        ctx.lineTo(-radius * 1.02, radius * 0.72)
        ctx.closePath()
      } else {
        ctx.arc(0, 0, radius, 0, Math.PI * 2)
      }
      ctx.fill()
      ctx.stroke()
    }

    /**
     * 从 `linear-gradient(...)` / `radial-gradient(...)` 字符串里取颜色停靠点。
     * 丢掉透明与接近透明的停靠点；返回 rgba 字符串数组。
     */
    /**
     * 从 background-image 里抽颜色停靠点。
     * 主题背景常是多层（几层 radial 光斑 + 最后一层 linear 底色），radial 里的光斑色不是主色，
     * 所以能切出 linear-gradient 那一段就只认那一段。
     */
    /** 从一段 background-image 里收颜色（去重、丢掉全透明的）。 */
    function collectGradientColors(text) {
      const colors = []
      const pattern = /(#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|\b(?:transparent|white|black)\b)/giu
      for (const match of String(text || '').matchAll(pattern)) {
        const raw = String(match[0]).trim().toLowerCase()
        if (raw === 'transparent' || raw === '') continue
        if (raw === 'white' || raw === 'black') {
          colors.push(raw)
          continue
        }
        if (raw.startsWith('#') && raw.length > 7) continue
        const rgba = raw.match(/^rgba?\(([^)]+)\)$/u)
        if (rgba) {
          const parts = rgba[1].split(/[\s,\/]+/u).filter(Boolean)
          const alpha = parts[3] === undefined ? 1 : Number(parts[3])
          if (Number.isFinite(alpha) && alpha <= 0.05) continue
        }
        colors.push(raw)
      }
      const unique = []
      for (const color of colors) {
        const key = color.replace(/\s+/gu, '')
        if (!unique.some((item) => item.replace(/\s+/gu, '') === key)) unique.push(color)
      }
      return unique
    }

    function parseGradientStops(value) {
      const full = String(value || '')
      if (!/gradient\(/iu.test(full)) return []
      return collectGradientColors(sliceLinearGradient(full) || full).slice(0, 6)
    }

    /** 整段 background-image 的所有颜色（含 radial 光斑那一层）。 */
    function parseAllGradientStops(value) {
      const full = String(value || '')
      if (!/gradient\(/iu.test(full)) return []
      return collectGradientColors(full).slice(0, 8)
    }

    /** 取 background-image 里 linear-gradient(...) 那一段（含括号配平）；没有就返回空串。 */
    function sliceLinearGradient(value) {
      const text = String(value || '')
      const at = text.indexOf('linear-gradient(')
      if (at === -1) return ''
      let depth = 0
      for (let index = at + 'linear-gradient'.length; index < text.length; index += 1) {
        const ch = text[index]
        if (ch === '(') depth += 1
        else if (ch === ')') {
          depth -= 1
          if (depth === 0) return text.slice(at, index + 1)
        }
      }
      return text.slice(at)
    }

    /** 颜色亮度（0~1）；解析失败按 0.5 处理。 */
    function colorLuminance(color) {
      const text = String(color || '').trim()
      const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/iu)
      if (hex) {
        const value = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
        const r = parseInt(value.slice(0, 2), 16)
        const g = parseInt(value.slice(2, 4), 16)
        const b = parseInt(value.slice(4, 6), 16)
        return (r * 0.299 + g * 0.587 + b * 0.114) / 255
      }
      const rgb = text.match(/^rgba?\(([^)]+)\)$/iu)
      if (rgb) {
        const parts = rgb[1].split(/[\s,\/]+/u).filter(Boolean)
        return ((Number(parts[0]) || 0) * 0.299 + (Number(parts[1]) || 0) * 0.587 + (Number(parts[2]) || 0) * 0.114) / 255
      }
      return 0.5
    }

    /** 往黑色方向压暗；主题渐变的浅色停靠点在浅色背景上会看不见。 */
    function shadeColor(color, amount = 0.35) {
      const text = String(color || '').trim()
      let r = 0
      let g = 0
      let b = 0
      let a = 1
      const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/iu)
      const rgb = text.match(/^rgba?\(([^)]+)\)$/iu)
      if (hex) {
        const value = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
        r = parseInt(value.slice(0, 2), 16)
        g = parseInt(value.slice(2, 4), 16)
        b = parseInt(value.slice(4, 6), 16)
      } else if (rgb) {
        const parts = rgb[1].split(/[\s,\/]+/u).filter(Boolean)
        r = Number(parts[0]) || 0
        g = Number(parts[1]) || 0
        b = Number(parts[2]) || 0
        a = parts[3] === undefined ? 1 : Number(parts[3])
      } else if (text === 'white') {
        r = 255; g = 255; b = 255
      } else if (text === 'black') {
        r = 0; g = 0; b = 0
      } else {
        return color
      }
      const mix = (channel) => Math.round(channel * (1 - amount))
      return `rgba(${mix(r)}, ${mix(g)}, ${mix(b)}, ${a})`
    }

    /**
     * 把渐变停靠点压进「画在画布上能看见」的亮度区间。
     * 昔涟这种主题的底色停靠点接近纯白（#fff8fc…），直接拿来画就白茫茫一片，
     * 之前看着"没变化"就是这个原因；这里按明暗主题反复往可读区间推。
     */
    function graphStops(stops, dark) {
      // 走 vividColor：保色相 + 提饱和度 + 亮度进可读区间。
      // 只压明暗不补饱和度会把「接近纯白的主题粉」压成灰（分不清是灰还是没生效）。
      return stops.map((color) => vividColor(color, dark))
    }

    /**
     * 读当前主题的背景渐变。
     * 主题常把渐变画在 `body::before` / `html::after` 这类伪元素上（昔涟就是 body::before），
     * getComputedStyle(body).backgroundImage 读不到，所以伪元素也要探。
     */
    function readThemeGradientStops() {
      if (typeof window === 'undefined' || typeof document === 'undefined') return []
      const candidates = []
      const probe = (element, pseudo) => {
        if (element === null || element === undefined) return
        try {
          const style = getComputedStyle(element, pseudo)
          if (style !== null && style !== undefined) candidates.push(style.backgroundImage)
        } catch {
          // 某些环境不支持伪元素查询：跳过
        }
      }
      try {
        probe(document.body, null)
        probe(document.body, '::before')
        probe(document.body, '::after')
        probe(document.documentElement, null)
        probe(document.documentElement, '::before')
        probe(document.querySelector('.dsh-app'), null)
        probe(document.querySelector('.dsh-app'), '::before')
      } catch {
        return []
      }
      for (const value of candidates) {
        // 先看整段背景里「有颜色」的那几个停靠点——radial 光斑才是主题真正的粉/紫/蓝，
        // linear 底色往往接近纯白（压暗之后就成灰了）。
        const vivid = parseAllGradientStops(value).filter((color) => colorSaturation(color) >= 0.2)
        if (vivid.length >= 2) return vivid.slice(0, 4)
        const stops = parseGradientStops(value)
        if (stops.length >= 2) return stops
      }
      return []
    }

    /** 主题强调色采样：品牌色/链接色/状态色 + 背景渐变里所有鲜艳停靠点。 */
    function readThemeAccentColors(themeStops, fallback) {
      if (typeof window === 'undefined' || typeof document === 'undefined') return [fallback]
      const root = getComputedStyle(document.documentElement)
      const read = (name) => (root.getPropertyValue(name) || '').trim()
      const names = [
        '--dsw-alias-brand-primary',
        '--dsw-alias-brand-primary-new-colorprimary-new-color',
        '--dsw-alias-link',
        '--dsw-alias-state-warn-primary',
        '--dsw-alias-state-success-primary',
        '--dsw-alias-state-error-primary',
      ]
      const raw = []
      for (const name of names) {
        const value = read(name)
        if (value) raw.push(value)
      }
      for (const color of themeStops) raw.push(color)
      if (raw.length === 0) raw.push(fallback)
      const seen = new Set()
      const colors = []
      for (const color of raw) {
        const rgb = parseRgbColor(color)
        if (rgb === null) continue
        const hsl = rgbToHsl(rgb)
        if (hsl.s < 0.16 || hsl.l < 0.12 || hsl.l > 0.94) continue
        const hex = hslToHex(hsl.h, hsl.s, hsl.l)
        if (seen.has(hex)) continue
        seen.add(hex)
        colors.push(hex)
      }
      return colors.length > 0 ? colors : [fallback]
    }

    function hueOf(color) {
      const rgb = parseRgbColor(color)
      return rgb === null ? 0 : rgbToHsl(rgb).h
    }

    function hueDistance(left, right) {
      const delta = Math.abs(hueOf(left) - hueOf(right))
      return Math.min(delta, 1 - delta)
    }

    function readResolvedToken(name) {
      if (typeof window === 'undefined' || typeof document === 'undefined') return ''
      try {
        const root = getComputedStyle(document.documentElement)
        return (root.getPropertyValue(name) || '').trim()
      } catch {
        return ''
      }
    }

    function buildThemeAccentPalette(themeStops, dark, fallback) {
      const colors = readThemeAccentColors(themeStops, fallback)
      const brand = readResolvedToken('--dsw-alias-brand-primary')
      const link = readResolvedToken('--dsw-alias-link')
      const primaryRaw = brand || link || colors[0] || fallback
      const accent = vividColor(primaryRaw, dark)
      const candidates = themeStops
        .filter((color) => hueDistance(color, accent) >= 0.08)
        .map((color) => vividColor(color, dark))
      let secondary = candidates[0]
      if (!secondary) {
        const hsl = rgbToHsl(parseRgbColor(accent) || { r: 65, g: 118, b: 230 })
        secondary = hslToHex(hsl.h + 0.12, Math.max(0.55, hsl.s), dark ? 0.68 : 0.56)
      } else {
        secondary = vividColor(secondary, dark)
      }
      return {
        node: accent,
        nodeLight: lightenColor(accent, 0.4),
        node2: secondary,
        edge: accent,
        highlight: lightenColor(secondary, 0.35),
        glow: accent,
        dust: lightenColor(secondary, 0.55),
      }
    }

    function readDshGraphPalette(canvas) {
      const local = getComputedStyle(canvas)
      const root = getComputedStyle(document.documentElement)
      const read = (name, fallback) => (local.getPropertyValue(name) || root.getPropertyValue(name) || '').trim() || fallback
      const bg = read('--dsw-alias-bg-layer-1', '#ffffff')
      const bgInner = read('--dsw-alias-bg-layer-2', bg)
      const rgb = bg.match(/d+(.d+)?/g) || ['255', '255', '255']
      const luminance = (Number(rgb[0]) * 0.299 + Number(rgb[1]) * 0.587 + Number(rgb[2]) * 0.114) / 255
      const dark = luminance < 0.45
      const themeStops = graphStops(readThemeGradientStops(), dark)
      const star = CODEX_STAR_STOPS[dark ? 1 : 0]
      const accent = buildThemeAccentPalette(themeStops, dark, star.node)
      return {
        bg: bgInner,
        bgInner: bg,
        ...accent,
        warn: vividColor(read('--dsw-alias-state-warn-primary', '#d69e2e'), dark),
        ok: vividColor(read('--dsw-alias-state-success-primary', '#38a169'), dark),
        bad: vividColor(read('--dsw-alias-state-error-primary', '#e53e3e'), dark),
        ringFill: dark ? 'rgba(8, 12, 20, .55)' : 'rgba(255, 255, 255, .62)',
        dark,
        bloom: dark ? 12 : 7,
      }
    }

    /**
     * 帧时间分位（最近秩）：输入未排序样本，q∈[0,1]；空样本返回 0。
     * 抽成纯函数，P0 的 `?graphPerf=1` 读数与单测用同一口径。
     */
    function graphPercentile(values, q) {
      if (!Array.isArray(values) || values.length === 0) return 0
      const sorted = values.slice().sort((left, right) => left - right)
      const clamped = Math.max(0, Math.min(1, Number(q) || 0))
      const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(clamped * sorted.length) - 1))
      return sorted[index]
    }

    /**
     * 关系图布局（纯函数，O(N+E)）：主题按同心环带分布，原子在各自主题盘内按向日葵螺旋铺开。
     * 抽出来是为了能单测 1k/3k 夹具；不依赖 React / DOM。
     */
    function layoutGraph(data) {
      const nodes = Array.isArray(data && data.nodes) ? data.nodes : []
      const edges = Array.isArray(data && data.edges) ? data.edges : []
      const hash = (text) => {
        let value = 2166136261
        const raw = String(text)
        for (let index = 0; index < raw.length; index += 1) {
          value ^= raw.charCodeAt(index)
          value = Math.imul(value, 16777619)
        }
        return value >>> 0
      }
      const rand = (text) => (hash(text) % 100000) / 100000
      const nodeById = new Map(nodes.map((node) => [node.id, node]))
      const families = nodes.filter((node) => node.kind === 'family')
      const experiences = nodes.filter((node) => node.kind === 'experience')
      const hierarchy = nodes.filter((node) => node.kind === 'skill' || node.kind === 'suite')
      const parentOf = new Map()
      const childrenByParent = new Map()
      const derivedByTarget = new Map()
      for (const edge of edges) {
        if (edge.kind === 'suite') {
          parentOf.set(edge.target, edge.source)
          const list = childrenByParent.get(edge.source) || []
          list.push(edge.target)
          childrenByParent.set(edge.source, list)
        } else if (edge.kind === 'derived') {
          const list = derivedByTarget.get(edge.target) || []
          list.push(edge.source)
          derivedByTarget.set(edge.target, list)
        }
      }
      const positions = new Map()
      // 原子优先按投影层给的 parentId 归团；旧夹具没有 parentId 时才退回 family 名称。
      const expByFamily = new Map()
      for (const node of experiences) {
        const key = node.parentId || `family:${node.family}`
        const list = expByFamily.get(key) || []
        list.push(node)
        expByFamily.set(key, list)
      }
      const clusters = families.map((node) => {
        const list = expByFamily.get(node.id) || []
        return { node, list, radius: 28 + 10.5 * Math.sqrt(Math.max(1, list.length)) }
      }).sort((left, right) => right.radius - left.radius
        || right.list.length - left.list.length
        || String(left.node.id).localeCompare(String(right.node.id)))
      const centers = new Map()
      const clusterFrames = new Map()
      if (clusters.length > 0) {
        // 主题按外接圆半径从大到小分环：同一环上按弧长占位，环间再留一圈呼吸带。
        const gap = 34
        let ringRadius = clusters[0].radius + 100
        let index = 0
        let ringIndex = 0
        while (index < clusters.length) {
          if (ringIndex > 0) ringRadius += clusters[index].radius * 1.7 + 60
          const start = rand(`layout:ring:${ringIndex}`) * Math.PI * 2
          let cursor = start
          let placed = 0
          while (index < clusters.length) {
            const cluster = clusters[index]
            const arc = (cluster.radius * 2 + gap) / ringRadius
            if (placed > 0 && cursor + arc - start > Math.PI * 2) break
            const angle = cursor + arc / 2
            // 环带不是平的：用低频波浪抬降主题，投影后才不会挤成一条横线。
            const wave = Math.sin(angle * 2 + ringIndex * 0.9) * ringRadius * 0.18
            const yJitter = (rand(`${cluster.node.id}y`) - 0.5) * (ringIndex === 0 ? 60 : 110)
            centers.set(cluster.node.id, {
              x: Math.cos(angle) * ringRadius,
              y: wave + yJitter + (ringIndex % 2 === 0 ? -20 : 30),
              z: Math.sin(angle) * ringRadius,
            })
            clusterFrames.set(cluster.node.id, {
              angle,
              tiltX: (rand(`${cluster.node.id}tx`) - 0.5) * 0.42,
              tiltZ: (rand(`${cluster.node.id}tz`) - 0.5) * 0.42,
            })
            positions.set(cluster.node.id, centers.get(cluster.node.id))
            cursor += arc
            placed += 1
            index += 1
          }
          ringIndex += 1
        }
      }
      for (const cluster of clusters) {
        const center = centers.get(cluster.node.id) || { x: 0, y: 0, z: 0 }
        const frame = clusterFrames.get(cluster.node.id) || { angle: 0, tiltX: 0, tiltZ: 0 }
        const list = cluster.list.slice().sort((left, right) => (Number(right.weight) || 0) - (Number(left.weight) || 0)
          || String(left.id).localeCompare(String(right.id)))
        const cosX = Math.cos(frame.tiltX)
        const sinX = Math.sin(frame.tiltX)
        const cosZ = Math.cos(frame.tiltZ)
        const sinZ = Math.sin(frame.tiltZ)
        for (let index = 0; index < list.length; index += 1) {
          const node = list[index]
          // 向日葵盘：越靠中心权重越高，盘面按主题各自倾角铺开，避免所有云团都糊在一个平面上。
          const spread = list.length === 1 ? 0 : Math.sqrt((index + 0.5) / list.length)
          const rr = 16 + cluster.radius * 0.9 * spread
          const theta = index * 2.399963 + frame.angle + rand(`${node.id}a`) * 0.35
          const lx = Math.cos(theta) * rr
          const lz = Math.sin(theta) * rr
          const ly = (rand(`${node.id}y`) - 0.5) * (8 + cluster.radius * 0.2) * (1 - spread * 0.35)
          const z1 = ly * sinX + lz * cosX
          const y1 = ly * cosX - lz * sinX
          positions.set(node.id, {
            x: center.x + lx * cosZ - y1 * sinZ,
            y: center.y + lx * sinZ + y1 * cosZ,
            z: center.z + z1,
          })
        }
      }
      // 没有主题归属的原子仍给一个确定的外环位置，不能丢在原点。
      for (const node of experiences) {
        if (positions.has(node.id)) continue
        const angle = rand(`${node.id}a`) * Math.PI * 2
        const rr = 120 + rand(`${node.id}r`) * 80
        positions.set(node.id, {
          x: Math.cos(angle) * rr,
          y: (rand(`${node.id}y`) - 0.5) * 60,
          z: Math.sin(angle) * rr,
        })
      }
      const queue = []
      let skillIndex = 0
      for (const node of hierarchy) {
        if (parentOf.has(node.id)) continue
        let base
        if (node.kind === 'suite') {
          const a = rand(`${node.id}a`) * Math.PI * 2
          const b = Math.acos(2 * rand(`${node.id}b`) - 1)
          const rr = 500 + rand(`${node.id}r`) * 60
          base = { x: Math.sin(b) * Math.cos(a) * rr, y: Math.cos(b) * rr * 0.8, z: Math.sin(b) * Math.sin(a) * rr }
        } else {
          const derived = (derivedByTarget.get(node.id) || []).map((id) => positions.get(id)).filter(Boolean)
          if (derived.length > 0) {
            base = derived.reduce((sum, item) => ({ x: sum.x + item.x / derived.length, y: sum.y + item.y / derived.length, z: sum.z + item.z / derived.length }), { x: 0, y: 0, z: 0 })
          } else {
            // 顶层技能沿黄金角排成外环，y 只做小幅散开，整体更均匀。
            const phi = skillIndex * 2.399963 + rand(`${node.id}a`) * 0.2
            const rr = 560 + rand(`${node.id}r`) * 70
            base = { x: Math.cos(phi) * rr, y: (rand(`${node.id}y`) - 0.5) * 180, z: Math.sin(phi) * rr }
            skillIndex += 1
          }
          const a = rand(`${node.id}a`) * Math.PI * 2
          base = { x: base.x + Math.cos(a) * 46, y: base.y + (rand(`${node.id}y`) - 0.5) * 60, z: base.z + Math.sin(a) * 46 }
        }
        positions.set(node.id, base)
        queue.push(node)
      }
      while (queue.length > 0) {
        const parent = queue.shift()
        const base = positions.get(parent.id) || { x: 0, y: 0, z: 0 }
        const children = (childrenByParent.get(parent.id) || []).map((id) => nodeById.get(id)).filter(Boolean)
        if (children.length === 0) continue
        const rr = 42 + Math.sqrt(children.length) * 13
        children.forEach((child, index) => {
          const y = children.length === 1 ? 0 : 1 - (index / (children.length - 1)) * 2
          const ring = Math.sqrt(Math.max(0, 1 - y * y))
          const phi = index * Math.PI * (3 - Math.sqrt(5)) + rand(child.id) * 0.4
          positions.set(child.id, {
            x: base.x + Math.cos(phi) * ring * rr,
            y: base.y + y * rr * 0.72,
            z: base.z + Math.sin(phi) * ring * rr,
          })
          queue.push(child)
        })
      }
      for (const node of hierarchy) {
        if (positions.has(node.id)) continue
        const a = rand(`${node.id}a`) * Math.PI * 2
        const b = Math.acos(2 * rand(`${node.id}b`) - 1)
        const rr = 450 + rand(`${node.id}r`) * 90
        positions.set(node.id, { x: Math.sin(b) * Math.cos(a) * rr, y: Math.cos(b) * rr * 0.8, z: Math.sin(b) * Math.sin(a) * rr })
      }
      // 所有星球都略微离开太阳两极：纬度限制 0.9；正好落在轴上的给一点横向偏移。
      const LAT_LIMIT = 0.9
      for (const [id, point] of positions) {
        const radius = Math.hypot(point.x, point.y, point.z)
        if (!(radius > 0.01)) continue
        const maxY = radius * LAT_LIMIT
        if (Math.abs(point.y) > maxY) {
          point.y = Math.sign(point.y) * maxY
          const horizontal = Math.hypot(point.x, point.z)
          if (horizontal < radius * 0.15) {
            const angle = rand(`${id}lat`) * Math.PI * 2
            const next = Math.sqrt(Math.max(0, Math.pow(radius * 0.96, 2) - point.y * point.y))
            point.x = Math.cos(angle) * next
            point.z = Math.sin(angle) * next
          }
        }
      }
      return positions
    }
