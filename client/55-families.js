/* module: 55-families */
    /**
     * 本文件只保留标签面板（Tags），供设置页「分类与标签」复用。
     * 原管理台面已随 GAM 口径收编退场：记忆按 主题 → 原子 组织，
     * 管理动作不再走界面（engram_* 工具仍可用）。
     */
    function Tags() {
      const data = useLoad(useCallback(() => request('/tag-tree'), []))
      useRefreshEvent(data.reload)
      const facets = data.data ? data.data.facets || {} : {}
      const total = data.data ? Number(data.data.total) || 0 : 0
      const labels = { direction: '方向', topic: '主题', quality: '质量' }
      const hasAny = ['direction', 'topic', 'quality'].some((facet) => (facets[facet] || []).some((group) => (group.children || []).length > 0))
      const childOf = (child) => {
        const percent = Math.round((child.coverage || 0) * 100)
        return h('div', { key: child.name, style: { display: 'grid', gridTemplateColumns: 'minmax(80px, 160px) minmax(0, 1fr) 56px', gap: 8, alignItems: 'center', marginBottom: 2 } },
          h('span', { className: 'eng-row-intent', title: child.name }, child.name, child.core ? h('span', { className: 'eng-muted' }, ' · core') : null),
          h('progress', { className: 'eng-progress', max: 100, value: percent, 'aria-label': child.name + ' 覆盖率' }),
          h('span', { className: 'eng-mono', style: { textAlign: 'right' } }, percent + '%'))
      }
      const groupOf = (group) => h('div', { key: group.parent, style: { marginBottom: 10 } },
        h('div', { className: 'eng-strong', style: { fontSize: 12, marginBottom: 4 } }, group.parent),
        (group.children || []).map(childOf))
      const facetOf = (facet) => {
        const groups = facets[facet] || []
        const count = groups.reduce((sum, group) => sum + (group.children || []).length, 0)
        return h('div', { key: facet, className: 'eng-card eng-section-card', style: { marginBottom: 14 } },
          h('div', { className: 'eng-section-head' },
            h('h3', { className: 'eng-section-title' }, labels[facet]),
            h('span', { className: 'eng-muted' }, count + ' 词')),
          groups.length === 0 ? h('div', { className: 'eng-muted' }, '暂无') : groups.map(groupOf))
      }
      return h('div', { className: 'eng-fill' },
        data.error ? h(Banner, { bad: true }, data.error) : null,
        h('div', { className: 'eng-muted', style: { marginBottom: 10 } }, '标签分级只用于展示与检索排序；对象面已退出标签体系（另有他用）。共 ' + total + ' 条可见记忆。'),
        data.loading && !hasAny ? h(Skeleton, { rows: 5 }) : null,
        !data.loading && !hasAny ? h(Empty, null, '还没有可统计的标签') : null,
        ['direction', 'topic', 'quality'].map(facetOf))
    }
