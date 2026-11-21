/* module: 90-console */
    function Console() {
      /**
       * 旧路由 → 新路由的唯一映射点（0.42 D1 / R3）。
       * 别处只吃规范化结果，不再各自判断 `#families` 这类旧形状。
       */
      const normalizeHash = (name, params) => {
        const typeId = String(params.get('type') || '')
        const family = String(params.get('family') || '')
        const viewParam = String(params.get('view') || '')
        // 0.36 类型页退场：旧的 #types 深链重定向到族页，不落到兜底设置页。
        const route = name === 'types' ? 'families' : name
        // 0.42 族 / 对象 / 冷档不再占导航，折叠成经验页内视图；路由本身保留。
        if (NAV_VIEWS[route] !== undefined) return { tab: 'experiences', view: NAV_VIEWS[route], typeId, family }
        // 0.42 标签分级收进设置 → 分类与标签。
        if (route === 'tags') return { tab: 'settings', view: 'list', typeId: '', family: '', section: 'tags' }
        const view = NAV_VIEWS[viewParam] !== undefined ? NAV_VIEWS[viewParam] : 'list'
        return { tab: route, view, typeId, family }
      }
      const readHashState = () => {
        try {
          if (typeof location === 'undefined' || typeof location.hash !== 'string') return null
          const raw = location.hash.replace(/^#/, '')
          if (raw === '') return null
          const [name, query = ''] = raw.split('?')
          if (name === '') return null
          return normalizeHash(name, new URLSearchParams(query))
        } catch { return null }
      }
      const initialHash = readHashState()
      const [tab, setTab] = useState(initialHash === null ? 'overview' : initialHash.tab)
      // view：经验页内的视图（列表 / 族 / 对象 / 冷档），跟筛选一起放在同一个对象里，
      // 不再多开一个 state（`pages-smoke` 的桩按前三个 useState 的位置注入 tab/筛选）。
      const [expFilters, setExpFilters] = useState({
        typeId: initialHash === null ? '' : initialHash.typeId,
        family: initialHash === null ? '' : initialHash.family,
        view: initialHash === null || !initialHash.view ? 'list' : initialHash.view,
      })
      // 渲染桩/极端情况下 state 可能是 null：统一兜底，避免整页崩。
      const safeFilters = expFilters === null || typeof expFilters !== 'object' ? { typeId: '', family: '', view: 'list' } : { typeId: '', family: '', view: 'list', ...expFilters }
      const safeView = NAV_VIEWS[safeFilters.view] !== undefined ? NAV_VIEWS[safeFilters.view] : 'list'
      // `#tags` 深链进来时一次性定位到设置的「分类与标签」；之后 Settings 自己管 section。
      const deepLinkSection = initialHash !== null && initialHash.section ? initialHash.section : undefined
      const [focusId, setFocusId] = useState(null)
      const [density] = useState(() => {
        try { return localStorage.getItem('eng:density') === 'compact' ? 'compact' : 'comfortable' } catch { return 'comfortable' }
      })
      const [recallSeed, setRecallSeed] = useState('')
      const rootRef = useRef(null)
      const [fitHeight, setFitHeight] = useState(null)
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [refreshing, setRefreshing] = useState(false)
      const [importNotice, setImportNotice] = useState('')
      const [refreshedAt, setRefreshedAt] = useState('')
      const [reloadToken, setReloadToken] = useState(0)
      // 当前页与族筛选写进 URL hash，刷新/深链接可还原（不占用 Graph 的 location.search）。
      useEffect(() => {
        if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') return
        // 0.42：经验页把「列表/族/对象/冷档」写进 hash，刷新与分享能还原同一个视图。
        const params = new URLSearchParams()
        if (tab === 'experiences' && safeView !== 'list') params.set('view', safeView)
        if (safeFilters.family !== '') params.set('family', safeFilters.family)
        if (safeFilters.typeId !== '') params.set('type', safeFilters.typeId)
        const query = params.toString() === '' ? '' : '?' + params.toString()
        const next = '#' + tab + query
        if (window.location.hash !== next) window.history.replaceState(null, '', next)
      }, [tab, safeFilters, safeView])
      useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
        const onHash = () => {
          const parsed = readHashState()
          if (parsed === null) return
          setTab(parsed.tab)
          setExpFilters({ typeId: parsed.typeId, family: parsed.family, view: parsed.view })
        }
        window.addEventListener('hashchange', onHash)
        return () => window.removeEventListener('hashchange', onHash)
      }, [])
      // 「添加技能」弹层：只在技能页出现，放在顶部右侧、版本号左边。
      const [importOpen, setImportOpen] = useState(false)
      const [paletteOpen, setPaletteOpen] = useState(false)
      const [shortcutsOpen, setShortcutsOpen] = useState(false)
      const [toasts, setToasts] = useState([])
      const loadState = useCallback(async () => {
        try {
          setState(await request('/state'))
          setError('')
        } catch (caught) {
          setError(caught.message || String(caught))
        }
      }, [])
      useEffect(() => { loadState() }, [loadState])
      // 顶部「刷新」= 重新拉整体状态 + 重挂当前页（页面自己的列表随之重新请求），
      // 并且必须给出可见回执：按钮转「刷新中…」、完成后显示「已刷新 hh:mm:ss」。
      const refreshAll = useCallback(async () => {
        setRefreshing(true)
        try {
          await loadState()
          setRefreshedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
          // 不重挂页面：各页监听 eng-refresh 自己 reload，选中与滚动都保留。
          if (typeof window !== 'undefined') window.dispatchEvent(new Event('eng-refresh'))
        } finally {
          setRefreshing(false)
        }
      }, [loadState])
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const handler = (event) => {
          const detail = event && event.detail ? event.detail : {}
          const id = `${Date.now()}-${Math.random()}`
          const item = { id, message: String(detail.message || ''), tone: detail.tone === 'bad' ? 'bad' : 'ok' }
          setToasts((previous) => [...previous, item].slice(-3))
          setTimeout(() => setToasts((previous) => previous.filter((toastItem) => toastItem.id !== id)), 4000)
        }
        window.addEventListener('eng-toast', handler)
        return () => window.removeEventListener('eng-toast', handler)
      }, [])
      const goRef = useRef(0)
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const handler = (event) => {
          const tag = event.target && event.target.tagName ? String(event.target.tagName) : ''
          const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(tag)
          if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'k') {
            event.preventDefault()
            setPaletteOpen((open) => !open)
            return
          }
          if (event.key === 'Escape') {
            setPaletteOpen(false)
            setShortcutsOpen(false)
            return
          }
          if (typing) return
          if (event.key === '?') {
            event.preventDefault()
            setShortcutsOpen(true)
            return
          }
          if (event.shiftKey && String(event.key).toLowerCase() === 'r') {
            event.preventDefault()
            refreshAll()
            return
          }
          if (String(event.key).toLowerCase() === 'g') {
            goRef.current = Date.now()
            return
          }
          if (Date.now() - goRef.current < 1200) {
            // 12 条路由的快捷键一个不少；族/对象/冷档会落到经验页对应视图。
            const map = { o: 'overview', e: 'experiences', f: 'families', l: 'tags', r: 'recall', n: 'record', s: 'skills', u: 'usage', ',': 'settings' }
            const target = map[String(event.key).toLowerCase()]
            if (target !== undefined) {
              event.preventDefault()
              goRef.current = 0
              go(target)
            }
          }
        }
        window.addEventListener('keydown', handler)
        return () => window.removeEventListener('keydown', handler)
      }, [refreshAll])
      useEffect(() => {
        const measure = () => {
          const node = rootRef.current
          if (node === null || typeof window === 'undefined') return
          const top = node.getBoundingClientRect().top
          const available = Math.max(320, Math.round(window.innerHeight - top - 6))
          setFitHeight(available)
        }
        measure()
        window.addEventListener('resize', measure)
        let observer = null
        try {
          observer = new ResizeObserver(measure)
          if (rootRef.current !== null && rootRef.current.parentElement !== null) observer.observe(rootRef.current.parentElement)
        } catch {
          observer = null
        }
        return () => {
          window.removeEventListener('resize', measure)
          if (observer !== null) observer.disconnect()
        }
      }, [])
      // 主题强调色：默认皮肤用 DSH 蓝，彩色主题跟随 brand-primary；主题切换时重算。
      useEffect(() => {
        const node = rootRef.current
        if (node === null || typeof document === 'undefined' || typeof getComputedStyle !== 'function') return undefined
        const apply = () => {
          try {
            const probe = document.createElement('span')
            probe.style.display = 'none'
            node.appendChild(probe)
            probe.style.color = 'var(--dsw-alias-brand-primary)'
            const brand = (getComputedStyle(probe).color.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number)
            const body = document.body
            const isDark = Boolean(body && (body.hasAttribute('data-ds-dark-theme') || body.getAttribute('data-theme') === 'dark'))
              || Boolean(document.documentElement && document.documentElement.getAttribute('data-theme') === 'dark')
            const accent = pickAccent(brand, isDark)
            node.style.setProperty('--eng-accent', accent)
            node.style.setProperty('--eng-accent-fill', accent)
            probe.style.color = 'var(--eng-accent-strong)'
            const fill = (getComputedStyle(probe).color.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number)
            probe.remove()
            if (fill.length < 3) return
            const [r, g, b] = fill.map((value) => {
              const channel = value / 255
              return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)
            })
            const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
            node.style.setProperty('--eng-on-brand', lum > 0.19 ? '#0d0f12' : '#ffffff')
          } catch {
            // 拿不到主题色就保留 CSS 默认（DSH 蓝 + 白字）
          }
        }
        apply()
        if (typeof MutationObserver !== 'function') return undefined
        const observers = []
        const observe = (target, options) => {
          if (target === null || target === undefined) return
          const observer = new MutationObserver(apply)
          observer.observe(target, options)
          observers.push(observer)
        }
        // 主题可能改 html/body 的任意属性（如 data-dsh-cyrene / data-cyrene-skin），不能只盯 class/style。
        observe(document.documentElement, { attributes: true })
        observe(document.body, { attributes: true })
        observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'media'] })
        return () => { for (const observer of observers) observer.disconnect() }
      }, [])
      const counts = {
        experiences: state ? state.totals.visible : null,
        skills: state ? state.totals.skills : null,
        cold: state && state.cold ? Number(state.cold.total) || null : null,
        usage: state && state.usage ? state.usage.total : null,
      }
      // 没有冷档就不占导航：安全阀未触发时「冷档」页没有意义。
      const coldVisible = counts.cold !== null && counts.cold > 0
      // 0.42：导航只排 `entry[3] !== false` 的六项；12 条路由本身一条不少（R1）。
      const navBlock = NAV_GROUPS.map(([label, ids]) => {
        const items = ids
          .map((id) => NAV.find((entry) => entry[0] === id))
          .filter((entry) => entry !== undefined && entry[3] !== false && (entry[0] !== 'cold' || coldVisible))
        if (items.length === 0) return null
        return h('div', { className: 'eng-nav-group', key: label },
          h('div', { className: 'eng-nav-group-label' }, label),
          items.map(navButton))
      })
      /** 切经验页内的视图（列表 / 族 / 对象 / 冷档），同时写回 hash。 */
      const setView = (next) => {
        const value = NAV_VIEWS[next] !== undefined ? NAV_VIEWS[next] : 'list'
        setExpFilters((previous) => {
          const base = previous === null || typeof previous !== 'object' ? { typeId: '', family: '' } : previous
          return { ...base, view: value }
        })
      }
      // 族 / 对象 / 冷档进经验页对应视图；其余照旧切页。命令面板与 g 快捷键都走这里。
      const go = (next) => {
        if (NAV_VIEWS[next] !== undefined) {
          setView(next)
          setTab('experiences')
          return
        }
        // 已经停在经验页的某个视图里，再点一次「经验」= 回到列表，不会「点了没反应」。
        if (next === 'experiences' && tab === 'experiences' && safeView !== 'list') {
          setView('list')
          return
        }
        setTab(next)
      }
      const content = (() => {
        if (tab === 'overview') return h(Overview, { state, onGo: go, onChanged: loadState, onOpen: (id) => { setFocusId(id); setTab('experiences') } })
        if (tab === 'graph') return h(Graph)
        if (tab === 'experiences') return h(Experiences, {
          key: 'exp-' + safeView + '|' + safeFilters.typeId + '|' + safeFilters.family,
          view: safeView,
          state,
          focusId,
          seedFilters: safeFilters,
          onChanged: loadState,
          // 从族 / 对象视图点进一条具体经验：回到列表视图并带上族筛选。
          onFamily: (typeId, family) => setExpFilters({ typeId: typeId || '', family: family || '', view: 'list' }),
          onSearch: (value) => { setRecallSeed(value); setTab('recall') },
        })
        if (tab === 'recall') return h(Recall, { seed: recallSeed })
        if (tab === 'record') return h(Record)
        if (tab === 'skills') return h(Skills, { onChanged: loadState })
        if (tab === 'families') return h(Families, { onChanged: loadState, onOpenFamily: (typeId, family) => { setExpFilters({ typeId: typeId || '', family: family || '' }); setTab('experiences') } })
        if (tab === 'objects') return h(Objects, { onOpenFamily: (family) => { setExpFilters({ typeId: '', family: family || '' }); setTab('experiences') } })
        if (tab === 'tags') return h(Settings, { onChanged: loadState, section: 'tags' })
        if (tab === 'cold') return h(Cold)
        if (tab === 'usage') return h(Usage)
        return h(Settings, { onChanged: loadState, section: deepLinkSection })
      })()
      const source = state && state.source
      const paletteItems = [
        ...NAV.filter(([id]) => id !== 'cold' || coldVisible).map(([id, label]) => ({ id: `go-${id}`, group: '前往', label, run: () => go(id) })),
        { id: 'new-record', group: '动作', label: '记录经验', run: () => setTab('record') },
        { id: 'recall', group: '动作', label: '检索召回', run: () => setTab('recall') },
        { id: 'import-skill', group: '动作', label: '添加技能', run: () => { setTab('skills'); setImportOpen(true) } },
        { id: 'refresh-page', group: '动作', label: '刷新当前页', run: () => { loadState(); if (typeof window !== 'undefined') window.dispatchEvent(new Event('eng-refresh')); toast('已刷新') } },
        { id: 'reload-all', group: '工具', label: '重新加载全部页面', run: () => { loadState(); setReloadToken((token) => token + 1); toast('已重新加载') } },
        { id: 'copy-dir', group: '工具', label: '复制数据目录', run: () => { try { if (state && typeof navigator !== 'undefined' && navigator.clipboard) navigator.clipboard.writeText(state.dataDir || ''); toast('已复制数据目录') } catch { toast('复制失败', 'bad') } } },
        { id: 'shortcuts', group: '工具', label: '查看快捷键', run: () => setShortcutsOpen(true) },
      ]
      function navButton([id, label, icon]) {
        return h('button', {
          key: id,
          type: 'button',
          className: 'eng-nav-item',
          // 旧路由（#families 等）已经折叠进经验页，但高亮仍要落在「经验」上。
          'data-active': tab === id || (id === 'experiences' && NAV_VIEWS[tab] !== undefined) ? 'true' : 'false',
          title: NAV_HINTS[id] || label,
          onClick: () => go(id),
        }, h(NavIcon, { name: icon }), label, counts[id] === null || counts[id] === undefined ? null : h('span', { className: 'eng-nav-count' }, String(counts[id])))
      }
      const currentNav = NAV.find((entry) => entry[0] === tab)
      const pageLabel = currentNav ? currentNav[1] : TITLE
      const brandMark = h(EngramGlyph, { size: 18 })
      return h('div', { className: 'eng-app', 'data-density': density, ref: rootRef, style: fitHeight === null ? undefined : { height: `${fitHeight}px` } },
        h('aside', { className: 'eng-rail' },
          h('div', { className: 'eng-brand' },
            h('span', { className: 'eng-brand-mark' }, brandMark),
            h('div', null, h('div', { className: 'eng-brand-name' }, TITLE), h('div', { className: 'eng-brand-sub' }, 'ENG RAM'))),
          h('nav', { className: 'eng-nav' }, navBlock),
          h('div', { className: 'eng-rail-foot' },
            h('div', { className: 'eng-mono', style: { marginBottom: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: state ? state.dataDir : '' }, state ? state.dataDir : '读取中…'),
            source && source.mode === 'mock' ? h('div', null, '示例数据（非真实库）') : null)),
        h('main', { className: 'eng-main' },
          h('header', { className: 'eng-top' },
            h('div', null, h('h1', { className: 'eng-title' }, pageLabel), h('div', { className: 'eng-sub' }, '经验与技能的本地控制台')),
            h('div', { className: 'eng-top-right' },
              tab === 'skills' ? h(Button, { small: true, kind: 'primary', onClick: () => setImportOpen(true), title: '从外部导入一条技能（会开一个临时模型会话做分类/标签/排序）' }, '添加技能') : null,
              source && source.mode === 'mock' ? h(Badge, { tone: 'warn' }, '示例数据') : null,
              state ? h('span', { className: 'eng-muted' }, `v${state.version}`) : null,
              refreshedAt ? h('span', { className: 'eng-muted', title: '最近一次刷新完成时间' }, `已刷新 ${refreshedAt}`) : null,
              h(Button, { small: true, disabled: refreshing, onClick: refreshAll }, refreshing ? '刷新中…' : '刷新'))),
          h('div', {
            className: tab === 'graph' ? 'eng-content eng-content-full' : 'eng-content',
            'data-fill': tab === 'graph' ? 'false' : 'true',
          },
            // 经验页的视图切换（0.42 D1）。放在 .eng-content 里当页面片的兄弟节点，
            // 而不是包一层容器：包一层会让 `.eng-content > .eng-fill > .eng-split`
            // 这套高度/滚动契约断掉（见 10-css.js:294-298）。
            tab === 'experiences' ? h('div', { className: 'eng-view-bar', role: 'tablist', 'aria-label': '经验的查看方式' },
              [['list', '列表', '逐条看每条经验'], ['families', '族', '按同类做法分组'], ['objects', '对象', '按一件件具体的事分组'], ['cold', '冷档', '很久没用的经验挪到这里省内存，可随时取回']]
                .map(([key, text, tip]) => h('button', {
                  key,
                  type: 'button',
                  role: 'tab',
                  className: 'eng-chip',
                  'data-on': safeView === key ? 'true' : 'false',
                  'aria-selected': safeView === key ? 'true' : 'false',
                  title: tip,
                  onClick: () => setView(key),
                }, text))) : null,
            error ? h(Banner, { bad: true }, error) : null,
            state && state.notice ? h(Banner, null, state.notice) : null,
            importNotice ? h(Banner, null, importNotice) : null,
            h(PageBoundary, { key: `${tab}:${safeView}:${reloadToken}` }, content))),
        importOpen
          ? h(ImportSkillDialog, {
            // 用户要的是「装完弹窗就消失」：导入成功 → 关弹窗 + 刷新列表（refreshAll 顺带重挂页面）。
            onClose: () => setImportOpen(false),
            onImported: (out) => {
              setImportOpen(false)
              const count = out && out.suite ? Number(out.count) || 0 : 1
              const firstPkg = out && Array.isArray(out.items) && out.items[0] ? out.items[0].package : null
              setImportNotice(`已导入${count > 1 ? `技能套件 ${count} 个技能` : '技能'}${firstPkg ? `（含 ${firstPkg.fileCount} 个文件${firstPkg.skipped > 0 ? `，跳过 ${firstPkg.skipped} 个` : ''}）` : ''}，列表已刷新`)
              refreshAll()
            },
          })
          : null,
        paletteOpen ? h(CommandPalette, { items: paletteItems, onClose: () => setPaletteOpen(false) }) : null,
        shortcutsOpen ? h(ShortcutsDialog, { onClose: () => setShortcutsOpen(false) }) : null,
        h('div', { className: 'eng-toast-host', 'aria-live': 'polite' }, toasts.map((item) => h('div', { key: item.id, className: 'eng-toast', 'data-tone': item.tone, role: 'status' }, item.message))))
    }

