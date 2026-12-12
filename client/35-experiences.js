/* module: 35-experiences */
    /**
     * 记忆层级预览（GAM 口径）：只读地展示 主题 → 原子 两级树，数据源 /gam。
     * 这里没有任何写入口：记忆由会话自动沉淀，本页只负责看。
     * 容器保持与 Console 的既有调用约定兼容：多余 props 一律忽略。
     */
    function Experiences(props) {
      return h(ExperienceHierarchy, props)
    }

    /** 层级预览主体：主题=卡片分组头（可折叠），原子=列表行。 */
    function ExperienceHierarchy(props) {
      const feed = useLoad(useCallback(() => request('/gam'), []))
      useRefreshEvent(feed.reload)
      const tree = useMemo(() => gamHierarchy(feed.data), [feed.data])
      const [collapsed, setCollapsed] = useState(() => new Set())
      const toggle = (id) => setCollapsed((previous) => {
        const next = new Set(previous)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
      const counts = feed.data && feed.data.counts ? feed.data.counts : null
      const status = feed.data && feed.data.status
      const emptyBody = h(Empty, null, '记忆由会话自动沉淀')
      let content = null
      if (feed.loading && !feed.data) content = h(Skeleton, { rows: 6 })
      else if (feed.error) content = h(ErrorState, { title: '记忆图谱读取失败', message: feed.error, onRetry: feed.reload })
      else if (status === 'corrupt') content = h(ErrorState, { title: '记忆图谱读坏', message: (feed.data && feed.data.message) || '图谱日志读坏，等下一次巩固重建后再看', onRetry: feed.reload })
      else if (status === 'missing') content = h(Empty, null, '记忆图谱还没有构建：', h('div', { className: 'eng-muted', style: { marginTop: 6 } }, '记忆由会话自动沉淀'))
      else if (status === 'empty' || !tree || tree.groups.length === 0) content = emptyBody
      else content = h('div', null, tree.groups.map((group) => h(ThemeSection, {
        key: group.id,
        group,
        collapsed: collapsed.has(group.id),
        onToggle: () => toggle(group.id),
      })))
      return h('div', { className: 'eng-fill' },
        tree && tree.storeError ? h(Banner, { bad: true }, '记忆图谱读取失败：' + (tree.storeError.message || '') + (tree.storeError.file ? '（' + tree.storeError.file + '）' : '')) : null,
        h('div', { className: 'eng-toolbar' },
          h('span', { className: 'eng-muted' }, counts ? `主题 ${counts.themes} · 原子 ${counts.atomics} · 关系边 ${counts.edges}` : '只读预览'),
          h('span', { className: 'eng-muted', style: { marginLeft: 'auto' } }, '只读 · 记忆由会话自动沉淀'),
          h(Button, { small: true, disabled: feed.loading, onClick: feed.reload }, feed.loading ? '刷新中…' : '刷新')),
        h('div', { className: 'eng-scroll' }, content))
    }

    /** 单个主题卡片：分组头（点按折叠/展开）+ 原子行列表。 */
    function ThemeSection(props) {
      const { group, collapsed, onToggle } = props
      const theme = group.theme
      const title = theme ? (theme.title || theme.statement || theme.nodeId) : '未归类'
      return h('div', { className: 'eng-card', style: { marginBottom: 10 } },
        h('button', {
          type: 'button',
          className: 'eng-row eng-row-button',
          'aria-expanded': collapsed ? 'false' : 'true',
          onClick: onToggle,
        },
          h('span', { className: 'eng-mono', style: { width: 16, textAlign: 'center', flexShrink: 0 } }, collapsed ? '▸' : '▾'),
          h('div', { className: 'eng-row-main' },
            h('div', { className: 'eng-row-intent' }, shortText(title, 48)),
            theme && theme.statement && theme.statement !== theme.title ? h('div', { className: 'eng-row-sub' }, shortText(theme.statement, 90)) : null),
          theme && theme.pinned ? h(Badge, { tone: 'warn' }, '置顶') : null,
          theme && ageDays(theme.updatedAt) < 14 ? h(Badge, { tone: 'ok' }, '近期') : null,
          h(Badge, { tone: 'muted' }, String(group.items.length)),
          h('span', { className: 'eng-muted' }, theme ? fmtTime(theme.updatedAt) : '')),
        collapsed ? null : (group.items.length === 0
          ? h('div', { className: 'eng-row', style: { paddingLeft: 24 } }, h('span', { className: 'eng-muted' }, '这个主题下还没有原子'))
          : h('div', { className: 'eng-list' }, group.items.map((atomic) => h(AtomicRow, { key: atomic.nodeId, atomic })))))
    }

    /** 原子行：标题 + 原话节选 + 更新时间 + 置顶/近期徽标。只读，不可选中。 */
    function AtomicRow(props) {
      const atomic = props.atomic
      const attrs = atomic.attributes || {}
      const title = atomic.title || atomic.statement || atomic.nodeId
      const badges = [
        atomic.pinned ? h(Badge, { key: 'pin', tone: 'warn' }, '置顶') : null,
        ageDays(atomic.updatedAt) < 14 ? h(Badge, { key: 'recent', tone: 'ok' }, '近期') : null,
      ].filter((node) => node !== null)
      return h('div', { className: 'eng-row', style: { paddingLeft: 24 } },
        h('div', { className: 'eng-row-main' },
          h('div', { className: 'eng-row-intent' }, shortText(title, 60)),
          atomic.statement && atomic.statement !== title ? h('div', { className: 'eng-row-sub' }, shortText(atomic.statement, 110)) : null,
          attrs.sessionId ? h('div', { className: 'eng-row-sub' }, h('span', { className: 'eng-mono' }, String(attrs.sessionId).slice(0, 8))) : null),
        badges,
        h('span', { className: 'eng-muted' }, fmtTime(atomic.updatedAt)))
    }

    /**
     * /gam 投影成 主题 → 原子 两级树。口径与关系星图（70-graph）一致：
     * 主题归属看 edges 里 role='theme' 且已解析的 node→node 边；
     * 挂不进任何主题的原子落「未归类」。这里内联同口径的小工具，不引星图内部函数。
     */
    function gamHierarchy(raw) {
      if (!raw || raw.status !== 'ok') return null
      const themes = Array.isArray(raw.themes) ? raw.themes : []
      const atomics = Array.isArray(raw.atomics) ? raw.atomics : []
      const edges = Array.isArray(raw.edges) ? raw.edges : []
      const parentOf = new Map()
      for (const edge of edges) {
        if (edge.role !== 'theme' || !edge.resolved) continue
        if (edge.from && edge.to && edge.to.kind === 'node') parentOf.set(edge.to.id, edge.from)
      }
      const children = new Map(themes.map((theme) => [theme.nodeId, []]))
      const unassigned = []
      for (const atomic of atomics) {
        const parent = parentOf.get(atomic.nodeId)
        if (parent && children.has(parent)) children.get(parent).push(atomic)
        else unassigned.push(atomic)
      }
      const groups = themes.map((theme) => ({ id: theme.nodeId, theme, items: children.get(theme.nodeId) || [] }))
      if (unassigned.length > 0) groups.push({ id: '__unassigned__', theme: null, items: unassigned })
      return { groups, storeError: raw.storeError || null }
    }

    // 与关系星图同口径的文本/时间小工具：解析不了的时间记为远古，超长文本截断加省略号。
    function ageDays(stamp) {
      const ms = Date.parse(String(stamp || ''))
      return Number.isFinite(ms) ? Math.max(0, (Date.now() - ms) / 86400000) : 9999
    }

    function shortText(value, max) {
      const text = String(value || '')
      return text.length > max ? text.slice(0, max - 1) + '…' : text
    }

    /**
     * 详情面板随层级预览一并退场：层级预览是纯只读，没有行内写操作面板。
     * 保留空壳只为兼容 95-entry 的对外导出名；真正展示由记忆层级预览承担。
     */
    function DetailPane() {
      return null
    }
