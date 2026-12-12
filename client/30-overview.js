/* module: 30-overview */
    /**
     * 首页 = 工作台（GAM 口径）。三块，按「要不要我动手」排序：
     *   1 待我处理：到期复核 —— 不处理就会过期的记忆，排最前
     *   2 库况：记忆原子 / 技能 + 7 日调用曲线
     *   3 快捷动作：检索召回 / 沉淀技能（记忆由会话自动沉淀，首页不再有手工入口）
     */
    function Overview(props) {
      const due = useLoad(useCallback(() => request('/experiences?due=1&limit=200'), []))
      const settings = useLoad(useCallback(() => request('/settings'), []))
      const autoRecordState = (props.seedSettings && props.seedSettings.config && typeof props.seedSettings.config === 'object')
        ? props.seedSettings.config.autoRecord
        : (settings.data && settings.data.config ? settings.data.config.autoRecord : undefined)
      useRefreshEvent(useCallback(() => { due.reload(); settings.reload() }, [due.reload, settings.reload]))
      const state = props.state || {}
      const totals = state.totals || {}
      const usage = state.usage || {}
      const summary = state.skillSummary || {}
      const byDay = Array.isArray(usage.byDay) ? usage.byDay : []
      const dueRows = due.data && Array.isArray(due.data.rows) ? due.data.rows : []
      const kpis = [
        ['记忆原子', totals.visible, '条'],
        ['固化技能', totals.skills, '个'],
      ]
      const dueChanged = () => { due.reload(); if (typeof props.onChanged === 'function') props.onChanged() }
      return h('div', { className: 'eng-fill' },
        h('div', { className: 'eng-scroll eng-stack' },
          autoRecordState === false
            ? h('div', { className: 'eng-muted' }, '自动沉淀已关闭（手动关的）：回合收尾不会自动落记忆；要打开去「设置 → 内核参数」。')
            : null,
          h(GamOverview, { onGo: props.onGo }),

          // ---- 1 待我处理 ----
          h('div', { className: 'eng-section-head' },
            h('h2', { className: 'eng-section-title' }, '待我处理'),
            h('span', { className: 'eng-muted' }, dueRows.length === 0 ? '暂无待办' : `到期复核 ${dueRows.length}`)),
          h('div', { className: 'eng-cols eng-section' },
            h('div', { className: 'eng-card eng-section-card' },
              h('div', { className: 'eng-section-head' },
                h('h3', { className: 'eng-section-title' }, `到期复核（${dueRows.length}）`),
                h('span', { className: 'eng-muted' }, '确认仍有效会刷新复核时间')),
              due.error ? h(Banner, { bad: true }, due.error) : null,
              dueRows.length === 0
                ? h('div', { className: 'eng-muted' }, due.loading ? '读取中…' : '没有到期待复核的记忆')
                : h(ReviewDuePanel, { rows: dueRows, kind: '记忆', loading: due.loading, onChanged: dueChanged }))),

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
                ? h(Empty, null, '暂无调用')
                : h(Sparkline, { points: byDay, label: '最近 7 天调用次数' }))),

          // ---- 3 快捷动作 ----
          h('div', { className: 'eng-card eng-section-card' },
            h('div', { className: 'eng-section-head' },
              h('h2', { className: 'eng-section-title' }, '快捷动作'),
              h('span', { className: 'eng-muted' }, `技能固化 ${summary.solid || 0} 个`)),
            h('div', { className: 'eng-actions' },
              h(Button, { kind: 'primary', onClick: () => props.onGo('recall') }, '检索召回'),
              h(Button, { onClick: () => props.onGo('skills') }, '沉淀技能')),
            h('div', { className: 'eng-muted eng-section-note' }, state.notice || '记忆由会话自动沉淀'))))
    }
