/* module: 26-gam */
    // GAM（Graph-Augmented Memory）信息架构：主题 / 原子 / 关系边。
    // 全部只读展示 /gam；写入开关与巩固流水线由插件配置控制，界面不写配置。
    const GAM_ROLE_LABELS = { source: '来源', mention: '提及', causal: '因果', theme: '主题', cross: '跨域', supports: '支持', contradicts: '相斥' }
    const GAM_STATUS_LABELS = { ok: '已建图', empty: '空图', missing: '未建图', corrupt: '图损坏', error: '读取失败', loading: '读取中' }
    const GAM_STATUS_TONES = { ok: 'ok', empty: 'muted', missing: 'warn', corrupt: 'bad', error: 'bad', loading: 'muted' }

    function gamRoleLabel(role) { return GAM_ROLE_LABELS[role] || role || '其他' }

    // 配置值可能是 true / 'on' / 'off' / 旧布尔值：统一成三态，未知就 null。
    function gamConfigState(value) {
      if (value === true) return true
      if (value === false) return false
      if (value === null || value === undefined || String(value).trim() === '') return null
      const text = String(value).trim().toLowerCase()
      if (text === 'on' || text === 'true') return true
      if (text === 'off' || text === 'false') return false
      return null
    }

    function gamStateText(value) {
      const state = gamConfigState(value)
      return state === null ? '未设置' : (state ? '开' : '关')
    }

    function MemoryGraph(props) {
      props = props || {}
      const gam = useLoad(useCallback(() => request('/gam'), []))
      const [query, setQuery] = useState('')
      const [roleFilter, setRoleFilter] = useState('all')
      useRefreshEvent(useCallback(() => gam.reload(), [gam.reload]))
      const data = gam.data || {}
      const counts = data.counts || {}
      const config = data.config || {}
      const themes = Array.isArray(data.themes) ? data.themes : []
      const atomics = Array.isArray(data.atomics) ? data.atomics : []
      const edges = Array.isArray(data.edges) ? data.edges : []
      const pending = gam.loading && !gam.data
      const status = gam.error ? 'error' : pending ? 'loading' : (data.status || 'missing')
      const keyword = query.trim().toLowerCase()
      const matches = (node) => {
        if (keyword === '') return true
        const attrs = node.attributes || {}
        const text = [node.title, node.statement, node.kind, attrs.intent, attrs.action, attrs.family, attrs.typeName, (attrs.tags || []).join(' ')]
          .filter(Boolean).join(' ').toLowerCase()
        return text.indexOf(keyword) >= 0
      }
      const filteredThemes = themes.filter(matches)
      const filteredAtomics = atomics.filter(matches)
      const roleCounts = data.roleCounts && typeof data.roleCounts === 'object' ? data.roleCounts : {}
      const roles = Object.keys(roleCounts)
      const visibleEdges = roleFilter === 'all' ? edges : edges.filter((edge) => edge.role === roleFilter)

      const kpi = (label, value, unit, tip) => h('div', { key: label, className: 'eng-card eng-kpi' },
        h('span', { className: 'eng-kpi-label', title: tip }, label),
        h('span', { className: 'eng-kpi-value' }, String(value === undefined || value === null ? '—' : value), h('span', { className: 'eng-kpi-unit' }, unit)))

      const sectionHead = (title, note, tip) => h('div', { className: 'eng-section-head' },
        h('h3', { className: 'eng-section-title', title: tip }, title),
        note ? h('span', { className: 'eng-muted' }, note) : null)

      const themeCard = (node) => {
        const attrs = node.attributes || {}
        return h('div', { key: node.nodeId, className: 'eng-card eng-gam-node' },
          h('div', { className: 'eng-actions' },
            h('strong', { className: 'eng-gam-title' }, node.title || node.statement || node.nodeId),
            h(Badge, { tone: 'muted' }, '主题'),
            node.pinned ? h(Badge, { tone: 'brand' }, '钉住') : null),
          node.statement ? h('div', { className: 'eng-gam-text' }, node.statement) : null,
          Array.isArray(attrs.tags) && attrs.tags.length > 0
            ? h('div', { className: 'eng-gam-chips' }, attrs.tags.map((tag) => h(Badge, { key: tag, tone: 'muted' }, tag)))
            : null,
          h('div', { className: 'eng-gam-meta' }, '更新 ' + fmtTime(node.updatedAt) + (node.validTo ? ' · 有效期止 ' + fmtTime(node.validTo) : '')),
          attrs.experienceId && props.onOpen
            ? h('div', { className: 'eng-actions' }, h(Button, { small: true, onClick: () => props.onOpen(attrs.experienceId) }, '在经验页打开'))
            : null)
      }

      const atomicRow = (node) => {
        const attrs = node.attributes || {}
        const meta = [attrs.family, attrs.typeName, attrs.pageId ? '页 ' + attrs.pageId : '', attrs.sessionId ? '会话 ' + attrs.sessionId : '']
          .filter(Boolean).join(' · ')
        return h('div', { key: node.nodeId, className: 'eng-gam-row' },
          h('div', { className: 'eng-gam-row-main' },
            h('div', { className: 'eng-actions' },
              h('span', { className: 'eng-gam-title' }, node.title || node.statement || node.nodeId),
              h(Badge, { tone: 'muted' }, node.kind || '原子'),
              typeof attrs.G === 'number' ? h('span', { className: 'eng-gam-meta' }, 'G ' + fmtNumber(attrs.G)) : null,
              attrs.outcome ? h('span', { className: 'eng-gam-meta' }, attrs.outcome) : null),
            node.title && node.statement ? h('div', { className: 'eng-gam-text' }, node.statement) : null,
            meta ? h('div', { className: 'eng-gam-meta' }, meta) : null),
          attrs.experienceId && props.onOpen
            ? h('div', { className: 'eng-actions' }, h(Button, { small: true, onClick: () => props.onOpen(attrs.experienceId) }, '在经验页打开'))
            : null)
      }

      const edgeRow = (edge) => h('div', { key: edge.edgeId, className: 'eng-gam-row' },
        h('div', { className: 'eng-gam-row-main' },
          h('div', { className: 'eng-actions' },
            h(Badge, { tone: edge.role === 'contradicts' ? 'bad' : 'muted' }, gamRoleLabel(edge.role)),
            h('span', { className: 'eng-gam-meta' }, edge.from + ' → ' + edge.to.kind + ':' + edge.to.id),
            edge.resolved ? null : h(Badge, { tone: 'warn' }, '未解析')),
          h('div', { className: 'eng-gam-meta' }, [
            edge.confidence === null || edge.confidence === undefined ? '' : '置信 ' + fmtNumber(edge.confidence),
            edge.ts ? fmtTime(edge.ts) : '',
            edge.evidence ? '证据 ' + edge.evidence + ' 条' : '',
          ].filter(Boolean).join(' · '))),
        null)

      const renderBody = () => {
        if (status === 'loading') return h(Skeleton, { rows: 8 })
        if (status === 'error') return h(ErrorState, { title: '记忆图谱读取失败', message: gam.error, onRetry: gam.reload })
        if (status === 'missing') {
          return h('div', { className: 'eng-card eng-detail' },
            h('h3', { className: 'eng-detail-title' }, '还没有构建记忆图谱'),
            h('div', { className: 'eng-muted', style: { marginBottom: 8 } }, '本机还没有 gam/graph/nodes.jsonl。记录经验或开启巩固流水线后，内核会把会话主题与原子节点写进图；控制台只读展示，不在这里建图。'),
            h('dl', { className: 'eng-kv' },
              h('dt', null, '数据目录'), h('dd', { className: 'eng-mono' }, data.dataDir || '—'),
              h('dt', null, '图目录'), h('dd', { className: 'eng-mono' }, data.root || '—')),
            h('div', { className: 'eng-actions' },
              h(Button, { onClick: () => gam.reload() }, '刷新'),
              props.onLayer ? h(Button, { onClick: () => props.onLayer('experience') }, '切到旧经验视图（回退）') : null))
        }
        if (status === 'corrupt') {
          return h('div', { className: 'eng-stack' },
            h(ErrorState, { title: '记忆图谱文件读取失败', message: data.message || '图文件损坏或不完整', onRetry: gam.reload }),
            h('div', { className: 'eng-gam-meta' }, '图目录：' + (data.root || '—')),
            props.onLayer ? h('div', { className: 'eng-actions' }, h(Button, { onClick: () => props.onLayer('experience') }, '先切到旧经验视图（回退）')) : null)
        }
        if (status === 'empty') {
          return h('div', { className: 'eng-card eng-detail' },
            h('h3', { className: 'eng-detail-title' }, '图已建，还没有节点'),
            h('div', { className: 'eng-muted' }, 'gam/graph/nodes.jsonl 存在但还没有主题或原子。等下一次巩固或记录后，再点刷新。'),
            h('div', { className: 'eng-actions' }, h(Button, { onClick: () => gam.reload() }, '刷新')))
        }
        return h('div', { className: 'eng-gam-stack' },
          h('div', { className: 'eng-gam-kpis' },
            kpi('主题', counts.themes, '个', GLOSSARY.theme),
            kpi('原子', counts.atomics, '个', GLOSSARY.atomic),
            kpi('关系边', counts.edges, '条', GLOSSARY.pointer),
            kpi('未解析', counts.unresolved, '条'),
            kpi('页', counts.pages, '个', GLOSSARY.page),
            kpi('事件', counts.events, '个')),
          h('div', { className: 'eng-gam-chips' },
            h(Badge, { tone: config.gamStore ? 'ok' : 'warn' }, '记忆写入 ' + gamStateText(config.gamStore)),
            h(Badge, { tone: gamConfigState(config.consolidation) ? 'ok' : 'muted' }, '巩固流水线 ' + gamStateText(config.consolidation)),
            h('span', { className: 'eng-gam-meta' }, '采样 ' + fmtTime(data.generatedAt) + ' · ' + (data.dataDir || ''))),
          h('div', null,
            sectionHead('主题（' + themes.length + '）', attrsNote(themes, '主题'), GLOSSARY.theme),
            filteredThemes.length === 0
              ? h(Empty, null, themes.length === 0 ? '当前图只有原子，还没有主题节点' : '没有匹配的主题')
              : h('div', { className: 'eng-gam-grid' }, filteredThemes.map(themeCard))),
          h('div', null,
            sectionHead('原子（' + atomics.length + '）', '按更新时间排序，最多展示 100 条', GLOSSARY.atomic),
            h('div', { className: 'eng-gam-toolbar' },
              h('input', { className: 'eng-input', style: { flex: '1 1 220px' }, placeholder: '搜索标题 / 陈述 / 族 / 标签', value: query, onChange: (event) => setQuery(event.target.value) }),
              h('span', { className: 'eng-muted' }, '匹配 ' + filteredAtomics.length + ' 条')),
            filteredAtomics.length === 0
              ? h(Empty, null, atomics.length === 0 ? '还没有原子节点' : '没有匹配的原子')
              : h('div', { className: 'eng-gam-stack' }, filteredAtomics.slice(0, 100).map(atomicRow)),
            filteredAtomics.length > 100 ? h('div', { className: 'eng-muted' }, '只显示前 100 条，用搜索缩小范围。') : null),
          h('div', null,
            sectionHead('关系边（' + edges.length + '）', '角色分布来自 pointers；最多展示 50 条', GLOSSARY.pointer),
            h('div', { className: 'eng-gam-chips' },
              h('button', { type: 'button', className: 'eng-chip', 'data-on': roleFilter === 'all' ? 'true' : undefined, onClick: () => setRoleFilter('all') }, '全部 ' + edges.length),
              roles.map((role) => h('button', { key: role, type: 'button', className: 'eng-chip', 'data-on': roleFilter === role ? 'true' : undefined, onClick: () => setRoleFilter(role) }, gamRoleLabel(role) + ' ' + (roleCounts[role] || 0)))),
            visibleEdges.length === 0
              ? h(Empty, null, edges.length === 0 ? '还没有关系边' : '这个角色下没有边')
              : h('div', { className: 'eng-gam-stack' }, visibleEdges.slice(0, 50).map(edgeRow)),
            visibleEdges.length > 50 ? h('div', { className: 'eng-muted' }, '只显示前 50 条，用角色筛选缩小范围。') : null))
      }

      return h('div', { className: 'eng-graph-memory' },
        h('div', { className: 'eng-graph-memory-head' },
          h('div', { className: 'eng-gam-stack' },
            h('div', { className: 'eng-actions' },
              h('h2', { className: 'eng-section-title' }, '记忆图谱'),
              h(Badge, { tone: GAM_STATUS_TONES[status] || 'muted' }, GAM_STATUS_LABELS[status] || status)),
            h('div', { className: 'eng-muted' }, 'GAM 记忆层：主题 → 原子 → 关系边。经验与技能仍在「经验」「技能」页；旧关系图视图保留为回退。')),
          h('div', { className: 'eng-gam-toolbar' },
            h(Segmented, {
              items: [
                { key: 'memory', label: '记忆层' },
                { key: 'experience', label: '经验层 · 旧经验视图（回退）' },
              ],
              value: 'memory',
              onChange: (value) => { if (value === 'experience' && props.onLayer) props.onLayer('experience') },
              size: 'chip',
              semantic: 'nav',
              ariaLabel: '图谱信息层',
            }),
            props.onGraph ? h(Button, { small: true, onClick: () => props.onGraph() }, '图形视图') : null,
            h(Button, { small: true, disabled: gam.loading, onClick: () => gam.reload() }, gam.loading ? '刷新中…' : '刷新'))),
        h('div', { className: 'eng-graph-memory-body eng-scroll' }, renderBody()))
    }

    function attrsNote(nodes, label) {
      const withTags = nodes.filter((node) => node && node.attributes && Array.isArray(node.attributes.tags) && node.attributes.tags.length > 0).length
      return withTags > 0 ? label + ' ' + nodes.length + ' 个 · 带标签 ' + withTags + ' 个' : label + ' ' + nodes.length + ' 个'
    }

    // 设置 → 内核参数：只读 GAM 状态卡（替代旧的 consolidation 写开关）。
    function GamStatusCard() {
      const gam = useLoad(useCallback(() => request('/gam'), []))
      const data = gam.data || {}
      const counts = data.counts || {}
      const config = data.config || {}
      const pending = gam.loading && !gam.data
      const status = gam.error ? 'error' : pending ? 'loading' : (data.status || 'missing')
      const statusText = GAM_STATUS_LABELS[status] || status
      return h('div', { className: 'eng-card eng-detail' },
        h('h3', { className: 'eng-detail-title' }, '记忆图谱（GAM）状态'),
        h('div', { className: 'eng-muted', style: { marginBottom: 8 } }, '只读：写入开关与巩固流水线由插件配置控制。旧「沉淀候选」开关与 GAM 流水线共用 consolidation 键，已从可编辑项移除，避免误关生产流水线。'),
        gam.error
          ? h('div', { className: 'eng-bad-text' }, gam.error)
          : h('dl', { className: 'eng-kv' },
            h('dt', null, '图状态'), h('dd', null, statusText + (data.message ? '：' + data.message : '')),
            h('dt', null, '主题 / 原子'), h('dd', null, (counts.themes || 0) + ' / ' + (counts.atomics || 0)),
            h('dt', null, '关系边'), h('dd', null, String(counts.edges || 0)),
            h('dt', null, '记忆写入（gamStore）'), h('dd', null, gamStateText(config.gamStore)),
            h('dt', null, '巩固流水线（consolidation）'), h('dd', null, gamStateText(config.consolidation)),
            h('dt', null, '图目录'), h('dd', { className: 'eng-mono' }, data.root || '—'),
            h('dt', null, '采样时间'), h('dd', null, fmtTime(data.generatedAt))),
        h('div', { className: 'eng-actions' }, h(Button, { small: true, disabled: gam.loading, onClick: () => gam.reload() }, gam.loading ? '刷新中…' : '刷新状态')))
    }

    // 首页：记忆图谱计数块（独立请求 /gam，读不到就显示未建图，不阻塞首页）。
    function GamOverview(props) {
      props = props || {}
      const gam = useLoad(useCallback(() => request('/gam'), []))
      const data = gam.data || {}
      const counts = data.counts || {}
      const pending = gam.loading && !gam.data
      const status = gam.error ? 'error' : pending ? 'loading' : (data.status || 'missing')
      const hint = status === 'error'
        ? '记忆图谱读取失败：' + gam.error
        : status === 'missing'
          ? '记忆图谱还没建：记录经验或开启巩固后，内核会把主题与原子写进图。'
          : status === 'corrupt'
            ? '图文件损坏：' + (data.message || '请检查 gam/graph/nodes.jsonl')
            : status === 'empty'
              ? '图已建，还没有主题或原子节点。'
              : '主题 → 原子 → 关系边；点「记忆图谱」看结构与边，点「图谱检索」看召回命中的会话记忆。'
      return h('div', { className: 'eng-card eng-section-card' },
        h('div', { className: 'eng-section-head' },
          h('h2', { className: 'eng-section-title' }, '记忆图谱'),
          h('span', { className: 'eng-muted' }, GAM_STATUS_LABELS[status] || status)),
        h('div', { className: 'eng-grid' },
          [['主题', counts.themes, '个'], ['原子', counts.atomics, '个'], ['关系边', counts.edges, '条']].map(([label, value, unit]) =>
            h('div', { key: label, className: 'eng-card eng-kpi' },
              h('span', { className: 'eng-kpi-label' }, label),
              h('span', { className: 'eng-kpi-value' }, String(value === undefined || value === null ? '—' : value), h('span', { className: 'eng-kpi-unit' }, unit))))),
        h('div', { className: 'eng-actions' },
          h(Button, { onClick: () => props.onGo && props.onGo('graph') }, '打开记忆图谱'),
          h(Button, { onClick: () => props.onGo && props.onGo('recall') }, '图谱检索')),
        h('div', { className: 'eng-muted eng-section-note' }, hint))
    }
