/* module: 60-usage */
    function Usage() {
      const usage = useLoad(useCallback(() => request('/usage?limit=200'), []))
      const summary = useLoad(useCallback(() => request('/usage-summary'), []))
      // B-04：被动召回到底注入了什么、为什么跳过，单独一个只读摘要（服务端 /effect）。
      const effect = useLoad(useCallback(() => request('/effect'), []))
      useRefreshEvent(useCallback(() => { usage.reload(); summary.reload(); effect.reload() }, [usage.reload, summary.reload, effect.reload]))
      const [openRow, setOpenRow] = useState(-1)
      const [tool, setTool] = useState('')
      const rows = usage.data ? usage.data.rows || [] : []
      const stat = summary.data || { calls: 0, chars: 0, avgChars: 0, withChars: 0, byTool: {} }
      const byTool = stat.byTool || {}
      const toolRows = Object.entries(byTool).sort((left, right) => (Number(right[1]) || 0) - (Number(left[1]) || 0))
      const toolMax = Math.max(1, ...toolRows.map(([, count]) => Number(count) || 0))
      const byDay = (() => {
        const dayKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
        const map = new Map()
        const now = new Date()
        for (let back = 6; back >= 0; back -= 1) {
          const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back)
          map.set(dayKey(date), { date: dayKey(date), count: 0, chars: 0 })
        }
        for (const row of rows) {
          const at = new Date(String(row.at || ''))
          if (Number.isNaN(at.getTime())) continue
          const bucket = map.get(dayKey(at))
          if (bucket === undefined) continue
          bucket.count += 1
          bucket.chars += Number(row.chars) || 0
        }
        return [...map.values()]
      })()
      const visibleRows = tool === '' ? rows : rows.filter((row) => row.tool === tool)
      // 技能命中三态（0.21.0 P2）：内核在 usage 行写 reused=first/reuse/regive，
      // 这里只负责翻译成人话；未知值原样露出，不静默吞掉（排障时比「—」有用）。
      const reuseLabel = (value) => {
        const key = String(value === undefined || value === null ? '' : value).trim()
        if (key === 'first') return '首给'
        if (key === 'reuse') return '复用'
        if (key === 'regive') return '重给'
        return key === '' ? '—' : key
      }
      const reuseCount = rows.filter((row) => String(row.reused || '') === 'reuse').length
      const regiveCount = rows.filter((row) => String(row.reused || '') === 'regive').length
      const error = usage.error || summary.error
      const passive = effect.data || { total: 0, injected: 0, shadowOnly: 0, injectedItems: 0, injectRate: 0, skipped: {}, avgChars: 0, maxScore: 0, medScore: 0, lastAt: '', top: [] }
      const skipRows = Object.entries(passive.skipped || {}).sort((left, right) => (Number(right[1]) || 0) - (Number(left[1]) || 0))
      const effectCard = h('div', { className: 'eng-card eng-section' },
        h('div', { className: 'eng-section-head' },
          h('h3', { className: 'eng-section-title' }, '被动召回生效'),
          h('span', { className: 'eng-muted' }, passive.lastAt ? `最近注入 ${fmtTime(passive.lastAt)}` : '还没有注入条目')),
        effect.error
          ? h('div', { className: 'eng-muted' }, '读不到生效数据（服务端尚未支持，重启 DSH 后可用）：' + effect.error)
          : passive.total === 0
            ? h(Empty, null, '还没有被动召回判定：确认插件已加载，或到设置页把「被动召回」打开')
            : h('div', null,
              h('div', { className: 'eng-grid' }, [
                ['注入次数', passive.injected, '次', '真正插进上下文的轮次数'],
                ['判定次数', passive.total, '次', '每轮都判定一次；shadow 只记账不注入'],
                ['注入率', `${Math.round(passive.injectRate * 100)}%`, '', '注入次数 ÷ 判定次数；过低说明召回命中不足'],
                ['注入条数', passive.injectedItems, '条', '所有注入轮次的条数之和'],
                ['平均字符', passive.avgChars, '字', '每次注入的正文长度，上限 600'],
                ['最高分', passive.maxScore, '', '候选相似度最高分；门槛默认 0.20'],
              ].map(([label, value, unit, tip]) => h('div', { key: label, className: 'eng-card eng-kpi', title: tip || undefined },
                h('span', { className: 'eng-kpi-label' }, label),
                h('span', { className: 'eng-kpi-value' }, h(Metric, { value }), h('span', { className: 'eng-kpi-unit' }, unit))))),
              skipRows.length === 0 ? null : h('div', { className: 'eng-muted', style: { marginTop: 8 } },
                '跳过原因：' + skipRows.map(([name, count]) => `${name} ${count}`).join(' · ')),
              (passive.top || []).length === 0 ? null : h('div', { style: { marginTop: 10 } },
                h('div', { className: 'eng-muted', style: { marginBottom: 4 } }, '被注入最多的条目'),
                passive.top.slice(0, 5).map((item) => h('div', { key: item.id, className: 'eng-dist-row' },
                  h('span', { className: 'eng-mono', title: item.lastQuery || item.id }, item.id),
                  h('span', { className: 'eng-muted', style: { flex: 1, marginLeft: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.lastQuery || '—'),
                  h('span', { className: 'eng-mono' }, `${item.count} 次`))))))
      const kpis = [
        ['调用次数', stat.calls, '次'],
        ['回执字符', stat.chars, ''],
        ['平均每次', stat.avgChars, '字'],
        ['有字符统计', `${stat.withChars || 0}/${stat.calls || 0}`, ''],
        // 这两格只能按本页拉到的那批行数数（usage 行自带 reused），所以标题里写明口径。
        ['复用命中', reuseCount, '次', '本页最近 200 条里 reused=reuse 的次数：同一技能本会话给过全文且仍在可见上下文，只回短回执'],
        ['重给全文', regiveCount, '次', '本页最近 200 条里 reused=regive 的次数：上次给的正文已被压缩遮掉，本次重发全文'],
      ]
      return h('div', { className: 'eng-fill' },
        error ? h(Banner, { bad: true }, error) : null,
        effectCard,
        h('div', { className: 'eng-grid' }, kpis.map(([label, value, unit, tip]) => h('div', { key: label, className: 'eng-card eng-kpi', title: tip || undefined },
          h('span', { className: 'eng-kpi-label' }, label),
          h('span', { className: 'eng-kpi-value' }, h(Metric, { value }), h('span', { className: 'eng-kpi-unit' }, unit))))),
        h('div', { className: 'eng-cols eng-section' },
          h('div', { className: 'eng-card eng-section-card' },
            h('div', { className: 'eng-section-head' }, h('h3', { className: 'eng-section-title' }, '最近 7 天调用'), h('span', { className: 'eng-muted' }, `最近 ${stat.calls || 0} 次`)),
            h(Sparkline, { points: byDay, label: '最近 7 天调用次数' })),
          h('div', { className: 'eng-card eng-section-card' },
            h('div', { className: 'eng-section-head' }, h('h3', { className: 'eng-section-title' }, '按工具分布')),
            toolRows.length === 0 ? h(Empty, null, '暂无调用') : h('div', { className: 'eng-dist' }, toolRows.map(([name, count]) => h('div', { key: name, className: 'eng-dist-row' },
              h('span', { className: 'eng-row-intent', title: name }, name),
              h('div', { className: 'eng-dist-track' }, h('div', { className: 'eng-dist-fill', style: { width: `${Math.round(((Number(count) || 0) / toolMax) * 100)}%` } })),
              h('span', { className: 'eng-mono', style: { textAlign: 'right' } }, String(count))))))),
        h('div', { className: 'eng-card eng-scroll eng-section' },
          h('div', { className: 'eng-toolbar', style: { padding: 'var(--eng-s-3)' } },
            h('select', { className: 'eng-select', style: { width: 160 }, value: tool, onChange: (event) => { setTool(event.target.value); setOpenRow(-1) } },
              h('option', { value: '' }, '全部工具'),
              toolRows.map(([name]) => h('option', { key: name, value: name }, name))),
            h('span', { className: 'eng-muted' }, `${visibleRows.length} 条`)),
          visibleRows.length === 0
            ? (usage.loading ? h(Skeleton, { rows: 6 }) : usage.error ? h(ErrorState, { message: usage.error, onRetry: usage.reload }) : h(Empty, null, '还没有调用条目'))
            : h('table', { className: 'eng-table' },
              h('thead', null, h('tr', null, h('th', null, '时间'), h('th', null, '工具'), h('th', null, '意图'), h('th', null, '命中'), h('th', null, '字符'), h('th', null, '状态'))),
              h('tbody', null, visibleRows.map((row, index) => [
                  h('tr', { key: `r${index}`, tabIndex: 0, style: { cursor: 'pointer' }, onClick: () => setOpenRow(openRow === index ? -1 : index), onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpenRow(openRow === index ? -1 : index) } } },
                  h('td', { className: 'eng-mono' }, fmtTime(row.at)),
                  h('td', null, row.tool || '—'),
                  h('td', null, row.intent || row.action || '—'),
                  h('td', { className: 'eng-mono' }, reuseLabel(row.reused)),
                  h('td', { className: 'eng-mono' }, row.chars === undefined || row.chars === null ? '—' : String(row.chars)),
                  h('td', null, row.feedback || (row.ok === false ? '失败' : 'ok'))),
                openRow === index ? h('tr', { key: `d${index}` },
                  h('td', { colSpan: 6, className: 'eng-muted', style: { padding: '8px 12px', fontSize: 11 } },
                    `op=${row.op || '—'} · limit=${row.limit === null || row.limit === undefined ? '—' : row.limit}`
                    + ` · routeScore=${row.routeScore === null || row.routeScore === undefined ? '—' : fmtNumber(row.routeScore)}`
                    + ` · ids=${Array.isArray(row.ids) && row.ids.length > 0 ? row.ids.join(', ') : '—'}`
                    + ` · skill=${row.skill || '—'}`
                    + ` · bodyHash=${row.bodyHash || '—'}`
                    + (row.error ? ` · 错误：${row.error}` : ''))) : null])))))
    }
