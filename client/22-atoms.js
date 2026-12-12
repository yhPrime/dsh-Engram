/* module: 22-atoms */
    /** 悬浮说明：问号图标，悬停/键盘聚焦时弹气泡（用于有歧义的设置项）。 */
    function Tip(props) {
      const text = String(props.text || '')
      useEffect(() => hideTipLayer, [])
      if (text === '') return null
      return h('span', {
        className: 'eng-tip',
        tabIndex: 0,
        role: 'note',
        'aria-label': text,
        onMouseEnter: (event) => showTipLayer(text, event.currentTarget),
        onFocus: (event) => showTipLayer(text, event.currentTarget),
        onMouseLeave: hideTipLayer,
        onBlur: hideTipLayer,
      }, '?')
    }
    let fieldSeq = 0
    function Field(props) {
      const idRef = useRef(null)
      if (idRef.current === null) {
        fieldSeq += 1
        idRef.current = `eng-field-${fieldSeq}`
      }
      const fieldId = idRef.current
      const child = props.children
      const linked = child !== null && typeof child === 'object' && !Array.isArray(child)
        ? { ...child, props: { ...(child.props || {}), id: (child.props && child.props.id) || fieldId } }
        : child
      return h('div', { className: 'eng-field', style: props.wide ? { gridColumn: '1 / -1' } : undefined },
        props.label ? h('label', { className: 'eng-label', htmlFor: fieldId }, props.label, props.tip ? h(Tip, { text: props.tip }) : null) : null,
        linked,
        props.hint ? h('span', { className: 'eng-muted' }, props.hint) : null)
    }
    function Empty(props) {
      return h('div', { className: 'eng-empty' }, props.children || '暂无数据')
    }
    /** 加载骨架：只在 >250ms 的等待里显示（调用方控制），不挡读屏。 */
    function Skeleton(props) {
      const rows = Math.max(1, Math.min(8, Number(props && props.rows) || 3))
      return h('div', { className: 'eng-skeleton', 'aria-hidden': 'true' },
        Array.from({ length: rows }).map((_, index) => h('div', { key: index, className: 'eng-skeleton-row', style: { width: `${Math.max(40, 100 - index * 8)}%` } })))
    }
    /** 错误态：标题 + 原因 + 重试；比一行 Banner 更适合整块内容读取失败。 */
    function ErrorState(props) {
      return h('div', { className: 'eng-error-state', role: 'alert' },
        h('div', { className: 'eng-error-title' }, (props && props.title) || '读取失败'),
        h('div', { className: 'eng-muted' }, (props && props.message) || '未知错误'),
        props && typeof props.onRetry === 'function' ? h(Button, { small: true, onClick: props.onRetry }, '重试') : null)
    }
    function Kbd(props) {
      return h('kbd', { className: 'eng-kbd' }, props.children)
    }
    /** 记忆图谱自己的标记：双侧记忆弧 + 中心节点（侧栏、品牌位、卡片共用一套）。 */
    /** 记忆图谱标记（B：记忆螺旋）——外圈收进内圈，中心一点；侧栏、面板头、卡片共用。 */
    function EngramGlyph(props) {
      const size = props && Number(props.size) > 0 ? Number(props.size) : 16
      const weight = props && Number(props.strokeWidth) > 0 ? Number(props.strokeWidth) : 1.25
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: weight,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        style: { display: 'block', flex: '0 0 auto' },
      },
        h('path', { d: 'M8 2.6A5.4 5.4 0 1 1 3.07 10.7' }),
        h('path', { d: 'M8 5.2A2.8 2.8 0 1 1 5.44 9.4' }),
        h('circle', { cx: 8, cy: 8, r: 1.05, fill: 'currentColor', stroke: 'none' }))
    }

    function NavIcon(props) {
      const paths = {
        overview: 'M2 7.2 8 2l6 5.2V14H9.8v-4H6.2v4H2V7.2Z',
        book: 'M3 2.8h7.2A2.8 2.8 0 0 1 13 5.6V13H5.4A2.4 2.4 0 0 0 3 15.4V2.8Z',
        search: 'M7.2 12.4a5.2 5.2 0 1 1 0-10.4 5.2 5.2 0 0 1 0 10.4Zm4-1.2L15 15',
        plus: 'M8 3v10M3 8h10',
        spark: 'M8 1.8l1.7 4.1 4.4.4-3.4 2.9 1 4.3L8 11.4l-3.7 2.1 1-4.3L1.9 6.3l4.4-.4L8 1.8Z',
        tag: 'M2 3h5.6l6.4 6.4-4.6 4.6L3 7.6V3Zm2.6 2.4h.01',
        clock: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12Zm0-9v3.4l2.3 1.4',
        archive: 'M2 3.5h12v2.5H2V3.5Zm1 3.5h10v6.5H3V7Zm3.5 2h3',
        graph: 'M3 3h3v3H3V3Zm7 7h3v3h-3v-3ZM3 13h3v3H3v-3Zm4-9h3M6 6l3 3m2 4h3M14 10l-3-3',
        gear: 'M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Zm5.4-2.2c0-.5-.1-.9-.2-1.3l1.5-1.1-1.4-2.4-1.8.7c-.6-.5-1.3-.9-2-1.2L9.2 1H6.8l-.3 1.7c-.7.3-1.4.7-2 1.2l-1.8-.7L1.3 5.6l1.5 1.1c-.1.4-.2.8-.2 1.3s.1.9.2 1.3L1.3 10.4l1.4 2.4 1.8-.7c.6.5 1.3.9 2 1.2l.3 1.7h2.4l.3-1.7c.7-.3 1.4-.7 2-1.2l1.8.7 1.4-2.4-1.5-1.1c.1-.4.2-.8.2-1.3Z',
        expand: 'M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4',
        collapse: 'M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4',
        folder: 'M2 3.5h4l1.2 1.5H14V13H2V3.5Z',
        chain: 'M6.2 9.8a3 3 0 0 1 0-4.2l1.4-1.4M9.8 6.2a3 3 0 0 1 0 4.2l-1.4 1.4M6.6 9.4l2.8-2.8',
        layers: 'M8 2 2 5l6 3 6-3-6-3ZM2 8l6 3 6-3M2 11l6 3 6-3',
      }
      return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', style: { flex: '0 0 auto', opacity: .9 } },
        h('path', { d: paths[props.name] || paths.overview }))
    }

    function useLoad(loader) {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(false)
      const load = useCallback(async () => {
        setLoading(true)
        setError('')
        try {
          setData(await loader())
        } catch (caught) {
          setError(caught && caught.message ? caught.message : String(caught))
        } finally {
          setLoading(false)
        }
      }, [loader])
      useEffect(() => { load() }, [load])
      return { data, error, loading, reload: load, setData }
    }

    /**
     * 页面抬头（0.43 D2）：标题 + 一句话说明 + 右侧主操作。
     * 0.42 之前这三样分散在三处：rail 里一遍品牌、顶栏里一遍「记忆图谱 / 经验与技能的本地控制台」、
     * 页面主操作靠 `tab === 'skills' ? …` 临时拼进全局顶栏。现在统一由这一个组件承担，
     * 品牌只在 rail 出现一次，副标题按页给（`NAV_HINTS`），主操作属于页面自己。
     */
    function PageHeader(props) {
      const title = String(props.title || '')
      const desc = String(props.desc || '')
      const actions = props.actions === null || props.actions === undefined ? null : props.actions
      return h('div', { className: 'eng-page-head' },
        h('div', { className: 'eng-page-head-text' },
          h('h1', { className: 'eng-title' }, title),
          desc === '' ? null : h('p', { className: 'eng-sub' }, desc)),
        actions === null ? null : h('div', { className: 'eng-page-head-actions' }, actions))
    }

    function Banner(props) {
      const role = props.role === undefined ? undefined : props.role
      return h('div', {
        className: `eng-banner${props.bad ? ' eng-banner-bad' : ''}`,
        role,
        'aria-live': role === 'status' ? 'polite' : undefined,
      }, props.children)
    }

    /** 轻量提示：组件树外也能调用（复制成功/失败），Console 统一收集成 Toast。 */
    function toast(message, tone = 'ok') {
      try {
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('eng-toast', { detail: { message: String(message), tone } }))
      } catch { /* 无 window 的测试环境忽略 */ }
    }

    /** 顶部刷新：不重挂页面，通知各页自己 reload，保留选中与滚动。 */
    function useRefreshEvent(reload) {
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const handler = () => { try { reload() } catch { /* 页面已卸载 */ } }
        window.addEventListener('eng-refresh', handler)
        return () => window.removeEventListener('eng-refresh', handler)
      }, [reload])
    }

    /** 模态焦点生命周期：初始焦点、Tab 循环、Esc 关闭、关闭后还原。 */
    function useModalFocus(ref, onClose, enabled = true) {
      const closeRef = useRef(onClose)
      closeRef.current = onClose
      useEffect(() => {
        if (!enabled || typeof document === 'undefined') return undefined
        const node = ref.current
        if (node === null) return undefined
        const previous = document.activeElement
        const focusables = () => [...node.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')].filter((item) => !item.disabled)
        const first = focusables()[0]
        if (first && typeof first.focus === 'function') first.focus()
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            if (typeof closeRef.current === 'function') closeRef.current()
            return
          }
          if (event.key !== 'Tab') return
          const items = focusables()
          if (items.length === 0) return
          const firstItem = items[0]
          const lastItem = items[items.length - 1]
          if (event.shiftKey && document.activeElement === firstItem) { event.preventDefault(); lastItem.focus() }
          else if (!event.shiftKey && document.activeElement === lastItem) { event.preventDefault(); firstItem.focus() }
        }
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('keydown', onKey)
          if (previous && typeof previous.focus === 'function') previous.focus()
        }
      }, [ref, enabled])
    }

    const SHORTCUTS = [
      ['Ctrl / Cmd + K', '命令面板'],
      ['?', '快捷键表'],
      ['g 然后 o / e / f / l / r / n / s / u / ,', '跳概览 / 经验 / 族 / 标签分级 / 检索 / 记录 / 技能 / 使用记录 / 设置'],
      ['j / k / Enter', '列表下移 / 上移 / 打开'],
      ['Ctrl / Cmd + Enter', '表单提交'],
      ['Shift + R', '刷新当前页'],
      ['Esc', '关闭最上层'],
    ]

    function ShortcutsDialog(props) {
      const modalRef = useRef(null)
      useModalFocus(modalRef, props.onClose, true)
      return h('div', { className: 'eng-modal-mask', role: 'dialog', 'aria-modal': 'true', 'aria-label': '快捷键' },
        h('div', { className: 'eng-modal', ref: modalRef },
          h('h3', { className: 'eng-modal-title' }, '快捷键'),
          h('div', { className: 'eng-shortcut-list' }, SHORTCUTS.map(([keys, label]) => h('div', { key: keys, className: 'eng-shortcut-row' },
            h(Kbd, null, keys), h('span', { className: 'eng-muted' }, label)))),
          h('div', { className: 'eng-modal-actions' }, h(Button, { onClick: props.onClose }, '关闭'))))
    }

    function CommandPalette(props) {
      const [query, setQuery] = useState('')
      const [index, setIndex] = useState(0)
      const inputRef = useRef(null)
      const modalRef = useRef(null)
      useModalFocus(modalRef, props.onClose, true)
      const items = props.items.filter((item) => {
        const needle = query.trim().toLowerCase()
        return needle === '' || item.label.toLowerCase().includes(needle) || item.group.toLowerCase().includes(needle)
      })
      useEffect(() => { if (inputRef.current && typeof inputRef.current.focus === 'function') inputRef.current.focus() }, [])
      useEffect(() => { setIndex(0) }, [query])
      const run = (item) => { props.onClose(); if (item && typeof item.run === 'function') item.run() }
      return h('div', { className: 'eng-modal-mask', role: 'dialog', 'aria-modal': 'true', 'aria-label': '命令面板' },
        h('div', { className: 'eng-modal eng-palette', ref: modalRef },
          h('input', {
            ref: inputRef,
            className: 'eng-input eng-palette-input',
            placeholder: '输入命令，例如「记录」「刷新」「导入」…',
            value: query,
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'ArrowDown') { event.preventDefault(); setIndex(Math.min(items.length - 1, index + 1)) }
              else if (event.key === 'ArrowUp') { event.preventDefault(); setIndex(Math.max(0, index - 1)) }
              else if (event.key === 'Enter') { event.preventDefault(); run(items[index]) }
              else if (event.key === 'Escape') { event.preventDefault(); props.onClose() }
            },
          }),
          items.length === 0
            ? h(Empty, null, '没有匹配的命令')
            : h('div', { className: 'eng-palette-list', role: 'listbox' }, items.map((item, itemIndex) => h('button', {
              key: item.id,
              type: 'button',
              role: 'option',
              'aria-selected': itemIndex === index ? 'true' : 'false',
              className: 'eng-palette-item',
              'data-active': itemIndex === index ? 'true' : 'false',
              onMouseEnter: () => setIndex(itemIndex),
              onClick: () => run(item),
            }, h('span', { className: 'eng-palette-group' }, item.group), h('span', { className: 'eng-palette-label' }, item.label)))),
          h('div', { className: 'eng-palette-foot' }, h(Kbd, null, '↑↓'), '选择', h(Kbd, null, 'Enter'), '执行', h(Kbd, null, 'Esc'), '关闭')))
    }

    /** 7 日调用迷你柱条：只表达趋势，不替代图表库。 */
    function Sparkline(props) {
      const points = Array.isArray(props.points) ? props.points : []
      const max = Math.max(1, ...points.map((point) => Number(point.count) || 0))
      return h('div', { className: 'eng-spark', role: 'img', 'aria-label': props.label || '最近 7 天调用' },
        points.map((point, index) => h('div', { key: index, className: 'eng-spark-col', title: `${point.date} · ${point.count} 次` },
          h('div', { className: 'eng-spark-bar', style: { height: `${Math.round(((Number(point.count) || 0) / max) * 100)}%` } }))))
    }

    /** 数字 KPI：首次进场 400ms 计数；尊重 reduced-motion，非数字原样显示。 */
    function Metric(props) {
      const target = Number(props.value)
      const numeric = props.value !== null && props.value !== '' && props.value !== undefined && Number.isFinite(target)
      const [display, setDisplay] = useState(numeric ? 0 : props.value)
      const fromRef = useRef(numeric ? 0 : 0)
      useEffect(() => {
        if (!numeric) { setDisplay(props.value); return undefined }
        const reduce = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        if (reduce || typeof requestAnimationFrame !== 'function') { setDisplay(props.value); fromRef.current = target; return undefined }
        const from = Number(fromRef.current) || 0
        const started = Date.now()
        let raf = 0
        const tick = () => {
          const progress = Math.min(1, (Date.now() - started) / 400)
          const eased = 1 - Math.pow(1 - progress, 3)
          setDisplay(Math.round(from + (target - from) * eased))
          if (progress < 1) {
            raf = requestAnimationFrame(tick)
          } else {
            fromRef.current = target
          }
        }
        raf = requestAnimationFrame(tick)
        return () => cancelAnimationFrame(raf)
      }, [props.value, numeric, target])
      return h('span', null, display === undefined || display === null ? '—' : String(display))
    }

