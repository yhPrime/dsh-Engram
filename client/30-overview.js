/* module: 30-overview */
    function Overview(props) {
      const recent = useLoad(useCallback(() => request('/experiences?limit=6'), []))
      const pending = useLoad(useCallback(() => request('/pending'), []))
      // 0.22.0 P2：自动记录被关掉时要在概览看得见，否则会以为钩子坏了。
      const settings = useLoad(useCallback(() => request('/settings'), []))
      const families = useLoad(useCallback(() => request('/families'), []))
      const objects = useLoad(useCallback(() => request('/objects'), []))
      const autoRecordState = (props.seedSettings && props.seedSettings.config && typeof props.seedSettings.config === 'object')
        ? props.seedSettings.config.autoRecord
        : (settings.data && settings.data.config ? settings.data.config.autoRecord : undefined)
      useRefreshEvent(useCallback(() => { recent.reload(); pending.reload(); settings.reload(); families.reload(); objects.reload() }, [recent.reload, pending.reload, settings.reload, families.reload, objects.reload]))
      const [coldOpen, setColdOpen] = useState(Boolean(props.state && props.state.cold && Number(props.state.cold.total) > 0))
      const [notice, setNotice] = useState('')
      const state = props.state || {}
      const totals = state.totals || {}
      const usage = state.usage || {}
      const summary = state.skillSummary || {}
      const storage = state.storage !== null && typeof state.storage === 'object' ? state.storage : null
      const cold = state.cold !== null && typeof state.cold === 'object' ? state.cold : { years: [], total: 0, samples: [] }
      const legacy = storage !== null && storage.legacy !== null && typeof storage.legacy === 'object' ? storage.legacy : { exists: false, bytes: 0 }
      const byDay = Array.isArray(usage.byDay) ? usage.byDay : []
      const familyList = families.data && Array.isArray(families.data.families) ? families.data.families : []
      const familyRows = familyList.slice(0, 6).map((item) => [item.family, Number(item.count) || 0])
      const familyMax = Math.max(1, ...familyRows.map(([, value]) => value))
      const pendingRows = Array.isArray(pending.data) ? pending.data : []
      const objectTotal = objects.data && objects.data.available !== false ? Number(objects.data.total) || 0 : null
      const kpis = [
        ['可见经验', totals.visible, '条'],
        ['固化技能', totals.skills, '个'],
        ['对象', objectTotal, '个'],
        ['今日调用', usage.today, '次'],
        ['库大小', fmtBytes(state.bytes), ''],
      ]
      const backfill = async (row, outcome) => {
        setNotice('')
        try {
          await request('/verdicts', { method: 'POST', body: { verdicts: [{ id: row.id, outcome }] } })
          await pending.reload()
          if (typeof props.onChanged === 'function') props.onChanged()
        } catch (error) {
          setNotice(error && error.message ? error.message : String(error))
        }
      }
      // 0.21.1 P0：批量回填交给共用组件；单条仍走 backfill（概览保持最短路径）。
      const pendingChanged = () => { pending.reload(); if (typeof props.onChanged === 'function') props.onChanged() }
      const storageCell = (label, main, sub) => h('div', { key: label, style: { minWidth: 0 } },
        h('div', { className: 'eng-kpi-label' }, label),
        h('div', { className: 'eng-stat-main' }, main),
        sub ? h('div', { className: 'eng-muted' }, sub) : null)
      return h('div', { className: 'eng-fill' },
        h('div', { className: 'eng-scroll' },
          h('div', { className: 'eng-grid' }, kpis.map(([label, value, unit]) => h('div', { key: label, className: 'eng-card eng-kpi' },
            h('span', { className: 'eng-kpi-label' }, label),
            h('span', { className: 'eng-kpi-value' }, h(Metric, { value }), h('span', { className: 'eng-kpi-unit' }, unit))))),
          h('div', { className: 'eng-cols eng-section' },
            h('div', { className: 'eng-card eng-section-card' },
              h('div', { className: 'eng-section-head' },
                h('h3', { className: 'eng-section-title' }, '最近 7 天调用'),
                h('span', { className: 'eng-muted' }, `合计 ${byDay.reduce((sum, point) => sum + (Number(point.count) || 0), 0)} 次`)),
              byDay.length === 0
                ? h(Empty, null, '暂无调用记录')
                : h(Sparkline, { points: byDay, label: '最近 7 天调用次数' })),
            h('div', { className: 'eng-card eng-section-card' },
              h('div', { className: 'eng-section-head' }, h('h3', { className: 'eng-section-title' }, '族分布'), h('span', { className: 'eng-muted' }, `共 ${familyList.length} 族`)),
              familyRows.length === 0 ? h(Empty, null, '还没有族数据') : h('div', { className: 'eng-dist' },
                familyRows.map(([name, value]) => h('div', { key: name, className: 'eng-dist-row' },
                  h('span', { className: 'eng-row-intent', title: name }, name),
                  h('div', { className: 'eng-dist-track' }, h('div', { className: 'eng-dist-fill', style: { width: `${Math.round((value / familyMax) * 100)}%` } })),
                  h('span', { className: 'eng-mono', style: { textAlign: 'right' } }, String(value))))))),
          notice ? h(Banner, { bad: true }, notice) : null,
          autoRecordState === false
            ? h('div', { className: 'eng-muted', style: { marginBottom: 10 } }, '自动记录已关闭（默认关）：回合收尾不会自动落待判定经验；要记去「设置 → 内核参数 → 自动记录回合」打开。')
            : null,          h('div', { className: 'eng-card eng-section eng-section-card' },
            h('div', { className: 'eng-section-head' }, h('h3', { className: 'eng-section-title' }, '存储结构')),
            storage === null
              ? h('div', { className: 'eng-muted' }, '暂无存储信息')
              : storage.layout === 'family-flat'
                ? h('div', { className: 'eng-storage-grid' },
                  storageCell('manifest', fmtBytes(storage.manifestBytes), '单层族清单'),
                  storageCell('族文件', `${storage.familyFiles || 0} 个`, fmtBytes(storage.familyBytes)),
                  storageCell('索引', `${storage.indexFiles || 0} 个`, fmtBytes(storage.indexBytes)),
                  storageCell('冷档', Number(storage.coldFiles) > 0 ? fmtBytes(storage.coldBytes) : '暂无', Number(storage.coldFiles) > 0 ? `${storage.coldFiles} 个文件` : '安全阀未触发'))
                : storage.layout === 'family'
                  ? h('div', { className: 'eng-storage-grid' },
                    storageCell('manifest', fmtBytes(storage.manifestBytes), '分族清单'),
                    storageCell('分类', `${storage.typeDirs || 0} 个`, `索引 ${storage.indexFiles || 0} 个`),
                    storageCell('族文件', `${storage.familyFiles || 0} 个`, fmtBytes(storage.familyBytes)),
                    storageCell('冷档', Number(storage.coldFiles) > 0 ? fmtBytes(storage.coldBytes) : '暂无', Number(storage.coldFiles) > 0 ? `${storage.coldFiles} 个文件` : '安全阀未触发'))
                  : h('div', { className: 'eng-muted' }, '仍是旧布局（schema 2）：请先迁移到分族布局，概览只展示新口径。'),
            storage !== null && (storage.layout === 'family' || storage.layout === 'family-flat') ? h('div', { className: 'eng-muted eng-section-note' },
              `总计 ${fmtBytes(storage.totalBytes)} · ${storage.fileCount || 0} 个文件 · 分类 ${storage.typeDirs || 0} · 族 ${storage.familyFiles || 0}`) : null,
            h('div', { className: 'eng-subsection' },
              h('button', { type: 'button', className: 'eng-subsection-head', 'aria-expanded': coldOpen ? 'true' : 'false', onClick: () => setColdOpen((open) => !open) },
                h('span', { className: 'eng-strong' }, '冷档'),
                h('span', { className: 'eng-muted' }, cold.error ? '读取失败' : (Number(cold.total) > 0 ? `${cold.total} 条 · ${coldOpen ? '收起' : '展开'}` : '暂无冷档'))),
              cold.error
                ? h(Banner, { bad: true }, `冷档读取失败：${cold.error}`)
                : (Number(cold.total) || 0) === 0
                  ? h('div', { className: 'eng-muted eng-subsection-body' }, '暂无冷档（容量安全阀未触发）')
                  : coldOpen
                    ? h('div', { className: 'eng-subsection-body' },
                      (cold.years || []).map((year) => h('div', { key: String(year.year), className: 'eng-muted' },
                        `${year.year} 年 · ${year.count} 条 · ${fmtBytes(year.bytes)}`)),
                      (cold.samples || []).slice(0, 50).map((row) => h('div', { key: row.id, className: 'eng-cold-row' },
                        h('span', { className: 'eng-mono' }, row.id),
                        h('span', { className: 'eng-row-main' }, row.intent || '（无意图）'),
                        h('span', { className: 'eng-muted' }, `${row.family || '未分族'} · ${fmtTime(row.lastSeenAt)}`))))
                    : null)),
          h('div', { className: 'eng-cols eng-section' },
            h('div', { className: 'eng-card' },
              h('div', { className: 'eng-section-head eng-section-head-pad' },
                h('h3', { className: 'eng-section-title' }, '最近经验'),
                h(Button, { small: true, onClick: () => props.onGo('experiences') }, '全部')),
              recent.error ? h(Banner, { bad: true }, recent.error) : null,
              recent.data && recent.data.rows && recent.data.rows.length > 0
                ? h('div', { className: 'eng-list' }, recent.data.rows.slice(0, 6).map((row) => {
                  const [label, tone] = outcomeOf(row.outcome)
                  return h('button', { key: row.id, type: 'button', className: 'eng-row eng-row-button', style: { gridTemplateColumns: '60px minmax(0,1fr) 70px' }, onClick: () => props.onOpen(row.id) },
                    h(Badge, { tone }, label),
                    h('div', { className: 'eng-row-main' }, h('div', { className: 'eng-row-intent' }, row.intent || '（无意图）'), h('div', { className: 'eng-row-sub' }, `${sourceOf(row).label} · ${row.family || '未分族'} · ${row.action || '—'}`)),
                    h('span', { className: 'eng-mono', style: { textAlign: 'right' } }, `G ${fmtNumber(row.G)}`))
                }))
                : (recent.loading ? h(Skeleton, { rows: 4 }) : h(Empty, null, '还没有经验：去「记录」写第一条。'))),
            h('div', { className: 'eng-stack' },
              h('div', { className: 'eng-card eng-section-card' },
                h('div', { className: 'eng-section-head' },
                  h('h3', { className: 'eng-section-title' }, `待判定（${pendingRows.length}）`),
                  h(Button, { small: true, onClick: () => props.onGo('usage') }, '全部')),
                pending.error ? h(Banner, { bad: true }, pending.error) : null,
                pendingRows.length === 0
                  ? h('div', { className: 'eng-muted' }, pending.loading ? '读取中…' : '没有待判定的记录')
                  : h(PendingBackfill, { rows: pendingRows.slice(0, 3), loading: pending.loading, onChanged: pendingChanged }))),
              h('div', { className: 'eng-card eng-section-card' },
                h('div', { className: 'eng-section-head' }, h('h3', { className: 'eng-section-title' }, '快捷操作')),
                h('div', { className: 'eng-actions' },
                  h(Button, { kind: 'primary', onClick: () => props.onGo('record') }, '记录经验'),
                  h(Button, { onClick: () => props.onGo('recall') }, '检索召回'),
                  h(Button, { onClick: () => props.onGo('skills') }, '沉淀技能'))),
              h('div', { className: 'eng-card eng-section-card' },
                h('div', { className: 'eng-section-head' }, h('h3', { className: 'eng-section-title' }, '技能状态')),
                h('div', { className: 'eng-chipbar' }, ['solid', 'trial', 'risky', 'blocked', 'new'].map((key) => {
                  const [label, tone] = skillStateOf(key)
                  return h(Badge, { key, tone }, `${label} ${summary[key] || 0}`)
                })),
                h('div', { className: 'eng-muted eng-section-note' }, state.notice || `共 ${familyList.length} 个族`)))))
    }

