/* module: 35-experiences */
    /**
     * 经验页的容器（0.42 D1）：族 / 对象 / 冷档从一级导航降级成这里的视图。
     *
     * 容器自身不持有状态，直接把对应页面的根节点返回（三者根节点都是 `.eng-fill`），
     * 这样 `.eng-content > .eng-fill > .eng-split` 这套高度/滚动契约一字不用改；
     * 视图切换条由 Console 渲染在 `.eng-content` 里，理由同上。
     */
    function Experiences(props) {
      const view = props.view === 'families' || props.view === 'objects' || props.view === 'cold' ? props.view : 'list'
      if (view === 'families') return h(Families, {
        onChanged: props.onChanged,
        // 点族里的一条 → 回列表视图并套上族筛选（原来这里是切 tab，现在只是换视图）。
        onOpenFamily: (typeId, family) => { if (typeof props.onFamily === 'function') props.onFamily(typeId || '', family || '') },
      })
      if (view === 'objects') return h(Objects, {
        onOpenFamily: (family) => { if (typeof props.onFamily === 'function') props.onFamily('', family || '') },
      })
      if (view === 'cold') return h(Cold)
      return h(ExperienceList, props)
    }

    /** 列表视图：原经验页主体，逻辑未动。 */
    function ExperienceList(props) {
      const seed = props.seedFilters || {}
      const [searchDraft, setSearchDraft] = useState('')
      const [family, setFamily] = useState(seed.family || '')
      const [outcome, setOutcome] = useState('')
      const [lifecycle, setLifecycle] = useState('')
      const [source, setSource] = useState('')
      const [verdict, setVerdict] = useState('')
      const [sort, setSort] = useState('recent')
      const [pageSize, setPageSize] = useState(50)
      const [page, setPage] = useState(0)
      const [selected, setSelected] = useState(props.focusId || null)
      const [sending, setSending] = useState(false)
      const [notice, setNotice] = useState('')
      const detailRef = useRef(null)
      useEffect(() => { if (props.focusId) setSelected(props.focusId) }, [props.focusId])
      const list = useLoad(useCallback(() => {
        const params = new URLSearchParams({ limit: String(pageSize), offset: String(page * pageSize), sort })
      if (family !== '') params.set('family', family)
        if (outcome !== '') params.set('outcome', outcome)
        if (lifecycle !== '') params.set('lifecycle', lifecycle)
        if (source !== '') params.set('source', source)
        if (verdict !== '') params.set('verdict', verdict)
        return request(`/experiences?${params.toString()}`)
      }, [outcome, lifecycle, source, verdict, sort, page, pageSize, family]))
      // 换筛选/排序/页大小时回到第一页，避免停在越界页码。
      useEffect(() => { setPage(0) }, [outcome, lifecycle, source, verdict, sort, pageSize])
      useRefreshEvent(list.reload)
      const detail = useLoad(useCallback(() => selected === null ? Promise.resolve(null) : request(`/experience?id=${encodeURIComponent(selected)}`), [selected]))
      // 窄面板下列表与详情会被压成一列：选中后把详情卡片滚进视野，否则看起来「点了没反应」。
      useEffect(() => {
        const node = detailRef.current
        if (selected === null || node === null || typeof node.scrollIntoView !== 'function') return
        node.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      }, [selected, detail.data])
      const rows = (list.data && (list.data.rows || list.data.candidates)) || []
      // j/k 在列表里移动选中；输入框/文本域里不拦截。
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const handler = (event) => {
          const tag = event.target && event.target.tagName ? String(event.target.tagName) : ''
          if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return
          if (event.key !== 'j' && event.key !== 'k') return
          if (rows.length === 0) return
          const currentIndex = rows.findIndex((row) => row.id === selected)
          const nextIndex = Math.max(0, Math.min(rows.length - 1, (currentIndex < 0 ? 0 : currentIndex + (event.key === 'j' ? 1 : -1))))
          event.preventDefault()
          setSelected(rows[nextIndex].id)
        }
        window.addEventListener('keydown', handler)
        return () => window.removeEventListener('keydown', handler)
      }, [rows, selected])
      const total = list.data ? Number(list.data.total) || 0 : 0
      const pages = Math.max(1, Math.ceil(total / pageSize))
      const storeError = list.data && list.data.storeError
      const send = async (result) => {
        if (selected === null || sending) return
        setSending(true)
        setNotice('')
        const detailSnapshot = detail.data
        const listSnapshot = list.data
        const target = result === 'helped' ? 1 : result === 'hurt' ? -1 : null
        const optimisticG = (value) => target === null ? value : Math.round((Number(value) + 0.35 * (target - Number(value))) * 1e4) / 1e4
        // 乐观更新：先改当前行与列表里的 G/计数，请求回来再用服务端结果覆盖。
        if (detailSnapshot && detailSnapshot.row) {
          const row = detailSnapshot.row
          const feedback = { helped: 0, hurt: 0, neutral: 0, ...(row.feedback || {}) }
          if (target !== null) feedback[result] = (Number(feedback[result]) || 0) + 1
          detail.setData({ ...detailSnapshot, row: { ...row, G: optimisticG(row.G), feedback } })
        }
        if (listSnapshot && Array.isArray(listSnapshot.rows)) {
          list.setData({ ...listSnapshot, rows: listSnapshot.rows.map((row) => row.id === selected ? { ...row, G: optimisticG(row.G) } : row) })
        }
        try {
          await request('/feedback', { method: 'POST', body: { id: selected, result } })
          await Promise.all([list.reload(), detail.reload()])
          if (typeof props.onChanged === 'function') props.onChanged()
        } catch (error) {
          if (detailSnapshot !== undefined) detail.setData(detailSnapshot)
          if (listSnapshot !== undefined) list.setData(listSnapshot)
          setNotice(error && error.message ? error.message : String(error))
        } finally {
          setSending(false)
        }
      }
      /** 时效复核（0.20 P0）：确认有效 / 标待复核 / 退休 / 恢复；只改时效字段，不动 G。 */
      const review = async (action, note) => {
        if (selected === null || sending) return
        setSending(true)
        setNotice('')
        try {
          const body = { id: selected, action }
          if (typeof note === 'string' && note !== '') body.note = note
          await request('/review', { method: 'POST', body })
          await Promise.all([list.reload(), detail.reload()])
          if (typeof props.onChanged === 'function') props.onChanged()
          setNotice(action === 'verify' ? '已确认仍有效（刷新了复核时间）'
            : action === 'stale' ? '已标为待复核（不会删除，也不会退休）'
              : action === 'retire' ? '已退休（正文与历史都保留，可恢复）'
                : '已恢复为有效')
        } catch (error) {
          setNotice(error && error.message ? error.message : String(error))
        } finally {
          setSending(false)
        }
      }
      const labelCatalog = useLoad(useCallback(() => request('/type', { method: 'POST', body: { action: 'labels' } }), []))
      // 0.22.0 P2：到期复核清单（`/?due=1` 由 listOf 按 reviewDue / stale 过滤）。
      const due = useLoad(useCallback(() => request('/experiences?due=1&limit=200'), []))
      const [dueOpen, setDueOpen] = useState(false)
      const dueRows = due.data && Array.isArray(due.data.rows) ? due.data.rows : []
      const dueChanged = () => {
        due.reload()
        list.reload()
        if (selected !== null) detail.reload()
        if (typeof props.onChanged === 'function') props.onChanged()
      }
      const addLabels = async (id, tags, facet) => {
        const out = await request('/type', { method: 'POST', body: { action: 'label', id, labels: tags, ...(facet === undefined ? {} : { facet }) } })
        await Promise.all([list.reload(), detail.reload(), labelCatalog.reload()])
        props.onChanged()
        return out
      }
      return h('div', { className: 'eng-fill' },
        list.error ? h(Banner, { bad: true }, list.error) : null,
        family !== '' ? h('div', { className: 'eng-muted', style: { marginBottom: 10 } }, '当前只看族「' + family + '」', h('button', { type: 'button', className: 'eng-subnav-item', style: { marginLeft: 8 }, onClick: () => setFamily('') }, '清除')) : null,
        storeError ? h(Banner, { bad: true }, `经验数据读取失败：${storeError.message}${storeError.file ? `（${storeError.file}）` : ''}`) : null,
        notice ? h(Banner, { bad: true }, notice) : null,
        h('div', { className: 'eng-toolbar' },
          h('input', { className: 'eng-input', placeholder: '按意图检索（回车跳到检索页）…', value: searchDraft, onChange: (event) => setSearchDraft(event.target.value), onKeyDown: (event) => { if (event.key === 'Enter' && searchDraft.trim() !== '') props.onSearch(searchDraft.trim()) } }),
          h('select', { className: 'eng-select', value: outcome, onChange: (event) => setOutcome(event.target.value) },
            h('option', { value: '' }, '全部结果'), Object.keys(OUTCOMES).map((key) => h('option', { key, value: key }, OUTCOMES[key][0]))),
          h('select', { className: 'eng-select', style: { width: 128 }, value: lifecycle, onChange: (event) => setLifecycle(event.target.value), title: '按生命周期筛选：stale 是待复核，retired/superseded 默认不在列表里' },
            h('option', { value: '' }, '全部生命周期'),
            h('option', { value: 'active' }, '有效'),
            h('option', { value: 'stale' }, '待复核'),
            h('option', { value: 'retired' }, '已退休'),
            h('option', { value: 'superseded' }, '已被取代'),
            h('option', { value: 'all' }, '全部（含历史）')),
          h('select', { className: 'eng-select', style: { width: 106 }, value: source, onChange: (event) => setSource(event.target.value), title: '按来源筛选：自动＝回合收尾钩子记的；手动＝exp_record / 控制台记的' },
            h('option', { value: '' }, '全部来源'),
            h('option', { value: 'auto' }, '自动记录'),
            h('option', { value: 'manual' }, '手动记录')),
          h('select', { className: 'eng-select', style: { width: 104 }, value: verdict, onChange: (event) => setVerdict(event.target.value), title: '按判定筛选：待判定是 outcome 留空、等回填的记录' },
            h('option', { value: '' }, '全部判定'),
            h('option', { value: 'pending' }, '待判定'),
            h('option', { value: 'decided' }, '已判定')),
          h('select', { className: 'eng-select', style: { width: 120 }, value: sort, onChange: (event) => setSort(event.target.value) },
            h('option', { value: 'recent' }, '最近'),
            h('option', { value: 'g' }, 'G'),
            h('option', { value: 'hits' }, '用过次数')),
          h('span', { className: 'eng-muted' }, `${total} 条`),
          h(Button, { small: true, disabled: searchDraft.trim() === '', onClick: () => props.onSearch(searchDraft.trim()) }, '检索'),
          h(Button, { small: true, disabled: list.loading, onClick: list.reload }, list.loading ? '刷新中…' : '刷新'),
          h(Button, { small: true, onClick: () => setDueOpen((open) => !open) }, `到期复核 ${dueRows.length}`)),
        dueOpen ? h('div', { className: 'eng-card', style: { padding: 12, marginBottom: 10 } },
          h('div', { className: 'eng-section-head' },
            h('h3', { className: 'eng-section-title' }, `到期复核（${dueRows.length}）`),
            h('span', { className: 'eng-muted' }, '确认仍有效会刷新复核时间；标待复核不删除、不退休。')),
          due.error ? h(Banner, { bad: true }, due.error) : null,
          h(ReviewDuePanel, { rows: dueRows, kind: '经验', loading: due.loading, onChanged: dueChanged })) : null,
        h('div', { className: 'eng-split', 'data-open': selected === null ? 'false' : 'true' },
          h('div', { className: 'eng-card' },
            rows.length === 0
              ? (list.loading ? h(Skeleton, { rows: 6 }) : list.error ? h(ErrorState, { message: list.error, onRetry: list.reload }) : h(Empty, null, '没有符合条件的经验'))
              : h('div', { className: 'eng-list' }, rows.map((row) => {
              const [label, tone] = outcomeOf(row.outcome)
              return h('button', { key: row.id, type: 'button', className: 'eng-row eng-row-button', 'data-on': selected === row.id ? 'true' : 'false', onClick: () => setSelected(row.id) },
                h(Badge, { tone }, label),
                h(LifecycleBadge, { state: lifecycleStateOf(row) }),
                h(VolatilityBadge, { volatility: row.volatility }),
                h('div', { className: 'eng-row-main' }, h('div', { className: 'eng-row-intent' }, row.intent || '（无意图）'), h('div', { className: 'eng-row-sub' }, `${sourceOf(row).label} · ${row.family || '未分族'} · ${row.action || '—'}`)),
                h('span', { className: 'eng-mono' }, `G ${fmtNumber(row.G)}`),
                h('span', { className: 'eng-muted' }, fmtTime(row.lastSeenAt || row.ts)))
            })),
            h('div', { className: 'eng-pager' },
              h('span', { className: 'eng-muted' }, `共 ${total} 条 · 第 ${page + 1}/${pages} 页`),
              h('select', { className: 'eng-select', style: { width: 96 }, value: String(pageSize), onChange: (event) => setPageSize(Number(event.target.value)) },
                [50, 100, 200].map((size) => h('option', { key: size, value: String(size) }, `${size} 条/页`))),
              h(Button, { small: true, disabled: page <= 0, onClick: () => setPage(page - 1) }, '上一页'),
              h(Button, { small: true, disabled: page + 1 >= pages, onClick: () => setPage(page + 1) }, '下一页'))),
          h('div', { className: 'eng-card eng-detail-card', ref: detailRef },
            h(DetailPane, { key: selected === null ? 'empty' : selected, selected, detail, send, busy: sending, labelOptions: (labelCatalog.data && labelCatalog.data.labels) || [], onAddLabels: addLabels, onReview: review, onClose: () => setSelected(null) }))))
    }

    /**
     * 右侧详情面板。单独抽成组件：既让「选中 → 详情」有可渲染的单元测试，
     * 也避免再出现「内联立即执行函数漏了调用、React 收到函数子节点渲染空白」那类事故。
     */
    function DetailPane(props) {
      const { selected, detail, send, onClose, busy } = props
      const [labelPick, setLabelPick] = useState('')
      const [newLabel, setNewLabel] = useState('')
      const [newLabelFacet, setNewLabelFacet] = useState('topic')
      const [labelBusy, setLabelBusy] = useState(false)
      const [labelMessage, setLabelMessage] = useState('')
      const [pane, setPane] = useState('overview')
      useEffect(() => { setLabelPick(''); setNewLabel(''); setLabelBusy(false); setLabelMessage(''); setPane('overview') }, [selected])
      if (selected === null) return h(Empty, null, '选一条经验看详情')
      if (detail && detail.error) return h(ErrorState, { title: '读取详情失败', message: detail.error, onRetry: detail.reload })
      const data = detail ? detail.data : null
      if (data === null || data === undefined || !data.row) return h(Empty, null, '读取中…')
      const row = data.row
      const [label, tone] = outcomeOf(row.outcome)
      const life = row.lifecycle || {}
      const lifeBits = [
        life.supersededBy ? `被取代（${life.supersededBy}）` : '',
        life.retiredAt ? `退休 ${fmtTime(life.retiredAt)}` : '',
        life.deletedAt ? `删除 ${fmtTime(life.deletedAt)}` : '',
      ].filter((item) => item !== '')
      const reviewState = lifecycleStateOf(row)
      const events = Array.isArray(data.history) ? data.history : []
      const feedbackLog = Array.isArray(data.feedbackLog) ? data.feedbackLog : []
      // 标签按面分组（计划书 §10.2）：面的真相来自 /type labels（tagCatalog 带 facet），未登记的落「其他」。
      const labelCatalogOf = Array.isArray(props.labelOptions) ? props.labelOptions : []
      const facetOfRowTag = (name) => {
        const hit = labelCatalogOf.find((item) => item.name === name)
        return hit && TAG_FACET_ORDER.includes(hit.facet) ? hit.facet : 'other'
      }
      const rowTags = Array.isArray(row.context) ? row.context : []
      const rowTagGroups = TAG_FACET_ORDER
        .map((facet) => [facet, rowTags.filter((name) => facetOfRowTag(name) === facet)])
        .filter(([, names]) => names.length > 0)
      // 0.38：动作由族承担——有族就不再报「缺动作」；无族时才按老口径查动作面。
      const rowFamily = String(row.family || '').trim()
      const hasFamily = rowFamily !== '' && rowFamily !== '未分族'
      const rowMissing = hasFamily || rowTags.length === 0 ? [] : ['action'].filter((facet) => !rowTags.some((name) => facetOfRowTag(name) === facet))
      const copyJson = () => {
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard) navigator.clipboard.writeText(JSON.stringify(data, null, 2))
          toast('已复制 JSON')
        } catch { /* 剪贴板不可用就算了 */ }
      }
      const copyText = (text, label) => {
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard) navigator.clipboard.writeText(String(text))
          toast(`已复制${label || ''}`)
        } catch { /* 剪贴板不可用就算了 */ }
      }
      const stepRewards = stepRewardsOf(row)
      const stepWeakest = stepRewards.length > 0 ? Math.min(...stepRewards) : null
      const artifacts = Array.isArray(row.artifacts) ? row.artifacts : []
      // 0.43 D3：原来这套 .eng-tabs 是手写的 tablist，现在与经验页视图条、
      // 设置二级、关系图筛选共用同一个 Segmented（size='tab' 保留下划线密度）。
      const tabs = [['overview', '概览'], ['history', `历史 ${events.length}`], ['feedback', `反馈 ${feedbackLog.length}`], ['raw', '原始']]
      const tabItems = tabs.map(([key, label]) => ({ key, label }))
      const body = pane === 'history'
        ? (events.length === 0 ? h(Empty, null, '没有历史事件') : h('div', { className: 'eng-timeline' }, events.slice(-20).reverse().map((event, index) => h('div', { key: index, className: 'eng-timeline-item' },
          h('span', { className: 'eng-mono' }, fmtTime(event && event.at)),
          h('span', { className: 'eng-strong' }, (event && event.type) || '事件'),
          h('span', { className: 'eng-muted' }, [event && event.result, event && event.reason, event && event.by].filter(Boolean).join(' · ') || '—')))))
        : pane === 'feedback'
          ? (feedbackLog.length === 0 ? h(Empty, null, '没有反馈记录') : h('div', { className: 'eng-timeline' }, feedbackLog.slice(-20).reverse().map((event, index) => h('div', { key: index, className: 'eng-timeline-item' },
            h('span', { className: 'eng-mono' }, fmtTime(event && event.at)),
            h(Badge, { tone: event && event.result === 'helped' ? 'ok' : event && event.result === 'hurt' ? 'bad' : 'muted' }, (event && event.result) || '反馈'),
            h('span', { className: 'eng-muted' }, row.feedback ? `累计 有帮助 ${row.feedback.helped || 0} / 没帮上 ${row.feedback.hurt || 0}` : '—')))))
          : pane === 'raw'
            ? h('div', null,
              h('div', { className: 'eng-actions', style: { marginBottom: 8 } }, h(Button, { small: true, onClick: copyJson }, '复制 JSON')),
              h('pre', { className: 'eng-pre eng-pre-json' }, JSON.stringify(data, null, 2)))
            : h('div', null,
              typeof props.onAddLabels === 'function' ? h('div', { className: 'eng-actions', style: { marginBottom: 12, flexWrap: 'wrap' } },
                h('span', { className: 'eng-label' }, '标签'),
                h('select', { className: 'eng-select', style: { width: 170 }, value: labelPick, onChange: (event) => setLabelPick(event.target.value) },
                  h('option', { value: '' }, '选择已有标签…'),
                  TAG_FACET_ORDER.map((facet) => {
                    const options = (Array.isArray(props.labelOptions) ? props.labelOptions : []).filter((item) => (item.facet === null || item.facet === undefined ? 'other' : item.facet) === facet && !(Array.isArray(row.context) && row.context.includes(item.name)))
                    if (options.length === 0) return null
                    return h('optgroup', { key: facet, label: TAG_FACET_LABELS[facet] }, options.map((item) => h('option', { key: item.name, value: item.name }, `${item.name}${item.count > 0 ? ` (${item.count})` : ' · 种子'}`)))
                  })),
                h('input', { className: 'eng-input', style: { width: 140 }, placeholder: '新建标签…', value: newLabel, onChange: (event) => setNewLabel(event.target.value) }),
                h('select', { className: 'eng-select', style: { width: 132 }, value: newLabelFacet, onChange: (event) => setNewLabelFacet(event.target.value), title: '新标签必须指定面（计划书 §5.2）' },
                  TAG_FACET_ORDER.filter((facet) => facet !== 'other').map((facet) => h('option', { key: facet, value: facet }, TAG_FACET_LABELS[facet]))),
                h(Button, { small: true, disabled: labelBusy || (labelPick === '' && newLabel.trim() === ''), onClick: async () => {
                  const created = newLabel.split(/[,，]/).map((item) => item.trim()).filter(Boolean)
                  const tags = [...(labelPick === '' ? [] : [labelPick]), ...created]
                  setLabelBusy(true)
                  setLabelMessage('')
                  try {
                    const out = await props.onAddLabels(row.id, tags, created.length > 0 ? newLabelFacet : undefined)
                    setLabelMessage(out && out.tagWarning ? `标签已添加；${out.tagWarning}` : '标签已添加')
                    setLabelPick('')
                    setNewLabel('')
                  } catch (error) { setLabelMessage(error && error.message ? error.message : '添加失败') } finally { setLabelBusy(false) }
                } }, labelBusy ? '添加中…' : '添加标签'),
                labelMessage ? h('span', { className: 'eng-muted' }, labelMessage) : null) : null,
              h('dl', { className: 'eng-kv' },
                h('dt', null, '做法'), h('dd', null, row.action || '—'),
                h('dt', null, '来源'), h('dd', null, h('span', { className: 'eng-src-line' }, h(SourceBadge, { row }),
                  row.sessionId ? h('span', { className: 'eng-mono' }, `${String(row.sessionId).slice(0, 8)}${row.turn === null || row.turn === undefined ? '' : ` · 第 ${row.turn} 轮`}`) : h('span', { className: 'eng-muted' }, '未绑定会话'),
                  row.sessionId ? h(Button, { small: true, onClick: () => copyText(row.sessionId, '会话 id') }, '复制会话') : null)),
                h('dt', null, 'G 来源'), h('dd', null, row.GSource === 'feedback' ? '含反馈修正（helped/hurt 改过 G）' : '由结果判定'),
                artifacts.length > 0 ? h('dt', null, '产物') : null,
                artifacts.length > 0 ? h('dd', { className: 'eng-path-list' }, artifacts.map((file) => h('div', { key: file, className: 'eng-path-row' },
                  h('span', { className: 'eng-mono', style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: String(file) }, String(file)),
                  h(Button, { small: true, onClick: () => copyText(file, '路径') }, '复制')))) : null,
                stepRewards.length > 0 ? h('dt', null, '分步回报') : null,
                stepRewards.length > 0 ? h('dd', null,
                  h('div', { className: 'eng-step-rewards' }, stepRewards.map((value, index) => h('span', {
                    key: index,
                    className: `eng-step-cell${value === stepWeakest ? ' eng-step-weak' : ''}`,
                    title: value === stepWeakest ? '最弱一步：整条 G 取 min(reward, …stepRewards)' : `第 ${index + 1} 步`,
                  }, fmtNumber(value))))) : null,
                h('dt', null, '任务'), h('dd', null, row.kind === 'step' ? `步骤 ${row.stepIndex || '?'} / ${row.stepTotal || '?'}` : (row.kind || '整条')),
                Array.isArray(row.dimensions) && row.dimensions.length > 0 ? h('dt', null, '维度') : null,
                Array.isArray(row.dimensions) && row.dimensions.length > 0 ? h('dd', null, row.dimensions.join('、')) : null,
                row.expectedG === null || row.expectedG === undefined ? null : h('dt', null, '预期 G'),
                row.expectedG === null || row.expectedG === undefined ? null : h('dd', null, `${fmtNumber(row.expectedG)}（误差 ${fmtNumber((Number(row.G) || 0) - Number(row.expectedG))}）`),
                h('dt', null, '反馈'), h('dd', null, row.feedback ? `有帮助 ${row.feedback.helped || 0} / 没帮上 ${row.feedback.hurt || 0}` : '无'),
                row.retrievals > 0 ? h('dt', null, '主动提取') : null,
                row.retrievals > 0 ? h('dd', null, `${row.retrievals} 次`) : null,
                h('dt', null, '判定'), h('dd', null, row.verdict === 'pending' ? '待判定' : (row.verdict || '—')),
                h('dt', null, '时效'), h('dd', null, [
                  h(LifecycleBadge, { key: 'lifecycle', state: lifecycleStateOf(row) }),
                  h('span', { key: 'volatility' }, `${VOLATILITY_LABELS[row.volatility] || row.volatility || '半稳定'}${row.freshness === undefined ? '' : ` · 新鲜度 ${fmtNumber(row.freshness)}`}`),
                ]),
                row.lastVerifiedAt ? h('dt', null, '最后验证') : null,
                row.lastVerifiedAt ? h('dd', { className: 'eng-mono' }, fmtTime(row.lastVerifiedAt)) : null,
                row.reviewAfter ? h('dt', null, '建议复核') : null,
                row.reviewAfter ? h('dd', { className: 'eng-mono' }, `${fmtTime(row.reviewAfter)}${row.reviewDue ? '（已到期）' : ''}`) : null,
                row.appliesTo ? h('dt', null, '适用范围') : null,
                row.appliesTo ? h('dd', null, [].concat(
                  Array.isArray(row.appliesTo.models) && row.appliesTo.models.length > 0 ? [`模型：${row.appliesTo.models.join('、')}`] : [],
                  Array.isArray(row.appliesTo.tools) && row.appliesTo.tools.length > 0 ? [`工具：${row.appliesTo.tools.join('、')}`] : [],
                  row.appliesTo.environment ? [`环境：${row.appliesTo.environment}`] : [],
                ).join(' · ')) : null,
                row.reviewNote ? h('dt', null, '复核记录') : null,
                row.reviewNote ? h('dd', null, row.reviewNote) : null,
                h('dt', null, 'id'), h('dd', { className: 'eng-mono' }, row.id)),
              row.note ? h('div', { className: 'eng-note' }, h('div', { className: 'eng-label' }, '备注'), h('div', { className: 'eng-pre' }, row.note)) : null)
      return h('div', { className: 'eng-detail' },
        h('div', { className: 'eng-actions' }, h(Badge, { tone }, label), h(SourceBadge, { row }), h('span', { className: 'eng-mono', title: GLOSSARY.G }, `G ${fmtNumber(row.G)}`)),
        h('h3', { className: 'eng-detail-title' }, row.intent || '（无意图）'),
        // 分类与标签置顶（2026-11-17 反馈：详情里翻不到当前经验的标签和分类）。
        h('div', { className: 'eng-card', style: { padding: 10, marginBottom: 10 } },
          h('div', { className: 'eng-actions', style: { marginBottom: 6, flexWrap: 'wrap' } },
            h('span', { className: 'eng-label' }, '族'),
            h(Badge, { tone: 'muted' }, row.family || '未分族')),
          h('div', { className: 'eng-actions', style: { flexWrap: 'wrap' } },
            h('span', { className: 'eng-label' }, '标签'),
            rowTagGroups.length === 0
              ? h('span', { className: 'eng-muted' }, '无')
              : rowTagGroups.map(([facet, names]) => h('span', { key: facet, className: 'eng-tag-inline-group' },
                h('span', { className: 'eng-muted' }, `${TAG_FACET_LABELS[facet]}：`), names.join('、')))),
          rowMissing.length > 0
            ? h('div', { className: 'eng-tag-hint' }, `缺${rowMissing.map((facet) => TAG_FACET_LABELS[facet]).join('、')}：${rowMissing.map((facet) => TAG_FACET_HINTS[facet]).join('；')}`)
            : null),
        lifeBits.length > 0 ? h('div', { className: 'eng-muted eng-warn-text' }, lifeBits.join(' · ')) : null,
        h(Segmented, { items: tabItems, value: pane, onChange: setPane, size: 'tab', semantic: 'tabs', ariaLabel: '详情分区' }),
        h('div', { className: 'eng-tab-body' }, body),
        h('div', { className: 'eng-actions eng-detail-actions' },
          h(Button, { small: true, disabled: busy, onClick: () => send('helped') }, '有帮助'),
          h(Button, { small: true, disabled: busy, onClick: () => send('hurt') }, '没帮上'),
          h(Button, { small: true, disabled: busy, onClick: () => send('neutral') }, '中性'),
          typeof props.onReview === 'function' && (reviewState === 'active' || reviewState === 'stale' || reviewState === 'retired') ? (
            h('span', { style: { display: 'inline-flex', gap: 6, marginLeft: 'auto', flexWrap: 'wrap' } },
              reviewState !== 'retired' ? h(Button, { small: true, disabled: busy, onClick: () => props.onReview('verify') }, '确认仍有效') : null,
              reviewState === 'active' ? h(Button, { small: true, disabled: busy, onClick: () => props.onReview('stale') }, '标待复核') : null,
              reviewState !== 'retired' ? h(Button, { small: true, disabled: busy, onClick: () => props.onReview('retire') }, '退休') : null,
              reviewState !== 'active' ? h(Button, { small: true, disabled: busy, onClick: () => props.onReview('revive', '控制台恢复使用') }, '恢复') : null)
          ) : null,
          h(Button, { small: true, onClick: onClose }, '收起')))
    }

