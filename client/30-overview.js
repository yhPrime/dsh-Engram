/* module: 30-overview */
    /**
     * 首页 = 工作台（0.44 D6）。三块，按「要不要我动手」排序：
     *   1 待我处理：待判定 / 到期复核 —— 不处理就会烂在库里的东西，排最前
     *   2 库况：可见经验 / 技能 / 对象 + 7 日调用曲线 + 族分布前 6
     *   3 快捷动作：记录经验 / 检索召回 / 沉淀技能
     *
     * 0.43 之前这里其实是运维面板：8 个区块，「存储结构」卡（manifest 字节、family-flat、
     * schema 2）占着屏幕正中的主视觉，真正要处理的「待判定」被挤到右栏第三屏。
     * 存储结构整卡已搬到 设置 → 维护；冷档折叠块去掉了（冷档本身是经验页的一个视图）；
     * 「最近经验」与「技能状态」也不再占首页 —— 它们分别是经验页列表与技能页的首屏内容。
     */
    function Overview(props) {
      const pending = useLoad(useCallback(() => request('/pending'), []))
      const due = useLoad(useCallback(() => request('/experiences?due=1&limit=200'), []))
      const settings = useLoad(useCallback(() => request('/settings'), []))
      const families = useLoad(useCallback(() => request('/families'), []))
      const objects = useLoad(useCallback(() => request('/objects'), []))
      const autoRecordState = (props.seedSettings && props.seedSettings.config && typeof props.seedSettings.config === 'object')
        ? props.seedSettings.config.autoRecord
        : (settings.data && settings.data.config ? settings.data.config.autoRecord : undefined)
      useRefreshEvent(useCallback(() => { pending.reload(); due.reload(); settings.reload(); families.reload(); objects.reload() }, [pending.reload, due.reload, settings.reload, families.reload, objects.reload]))
      const state = props.state || {}
      const totals = state.totals || {}
      const usage = state.usage || {}
      const summary = state.skillSummary || {}
      const byDay = Array.isArray(usage.byDay) ? usage.byDay : []
      const familyList = families.data && Array.isArray(families.data.families) ? families.data.families : []
      const familyRows = familyList.slice(0, 6).map((item) => [item.family, Number(item.count) || 0])
      const familyMax = Math.max(1, ...familyRows.map(([, value]) => value))
      const pendingRows = Array.isArray(pending.data) ? pending.data : []
      const dueRows = due.data && Array.isArray(due.data.rows) ? due.data.rows : []
      const objectTotal = objects.data && objects.data.available !== false ? Number(objects.data.total) || 0 : null
      const kpis = [
        ['可见经验', totals.visible, '条'],
        ['固化技能', totals.skills, '个'],
        ['对象', objectTotal, '个'],
      ]
      // 0.21.1 P0：批量回填交给共用组件；单条与批量都走 PendingBackfill，首页保持最短路径。
      const pendingChanged = () => { pending.reload(); if (typeof props.onChanged === 'function') props.onChanged() }
      const dueChanged = () => { due.reload(); if (typeof props.onChanged === 'function') props.onChanged() }
      const todoCount = pendingRows.length + dueRows.length
      return h('div', { className: 'eng-fill' },
        h('div', { className: 'eng-scroll eng-stack' },
          autoRecordState === false
            ? h('div', { className: 'eng-muted' }, '自动记录已关闭（默认关）：回合收尾不会自动落待判定经验；要记去「设置 → 内核参数 → 自动记录回合」打开。')
            : null,

          // ---- 1 待我处理 ----
          h('div', { className: 'eng-section-head' },
            h('h2', { className: 'eng-section-title' }, '待我处理'),
            h('span', { className: 'eng-muted' }, todoCount === 0 ? '暂无待办' : `待判定 ${pendingRows.length} · 到期复核 ${dueRows.length}`)),
          h('div', { className: 'eng-cols eng-section' },
            h('div', { className: 'eng-card eng-section-card' },
              h('div', { className: 'eng-section-head' },
                h('h3', { className: 'eng-section-title' }, `待判定（${pendingRows.length}）`),
                h(Button, { small: true, onClick: () => props.onGo('usage') }, '全部')),
              h('div', { className: 'eng-muted eng-section-note' }, GLOSSARY.pending),
              pending.error ? h(Banner, { bad: true }, pending.error) : null,
              pendingRows.length === 0
                ? h('div', { className: 'eng-muted' }, pending.loading ? '读取中…' : '没有待判定的记录')
                : h(PendingBackfill, { rows: pendingRows.slice(0, 3), loading: pending.loading, onChanged: pendingChanged })),
            h('div', { className: 'eng-card eng-section-card' },
              h('div', { className: 'eng-section-head' },
                h('h3', { className: 'eng-section-title' }, `到期复核（${dueRows.length}）`),
                h('span', { className: 'eng-muted' }, '确认仍有效会刷新复核时间')),
              due.error ? h(Banner, { bad: true }, due.error) : null,
              dueRows.length === 0
                ? h('div', { className: 'eng-muted' }, due.loading ? '读取中…' : '没有到期待复核的经验')
                : h(ReviewDuePanel, { rows: dueRows, kind: '经验', loading: due.loading, onChanged: dueChanged }))),

          // ---- 2 库况 ----
          h('div', { className: 'eng-section-head' },
            h('h2', { className: 'eng-section-title' }, '库况'),
            h('span', { className: 'eng-muted' }, `库大小 ${fmtBytes(state.bytes)}`)),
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

          // ---- 3 快捷动作 ----
          h('div', { className: 'eng-card eng-section-card' },
            h('div', { className: 'eng-section-head' },
              h('h2', { className: 'eng-section-title' }, '快捷动作'),
              h('span', { className: 'eng-muted' }, `技能固化 ${summary.solid || 0} 个`)),
            h('div', { className: 'eng-actions' },
              h(Button, { kind: 'primary', onClick: () => props.onGo('record') }, '记录经验'),
              h(Button, { onClick: () => props.onGo('recall') }, '检索召回'),
              h(Button, { onClick: () => props.onGo('skills') }, '沉淀技能')),
            h('div', { className: 'eng-muted eng-section-note' }, state.notice || `共 ${familyList.length} 个族`))))
    }
