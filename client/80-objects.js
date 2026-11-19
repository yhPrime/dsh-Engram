/* module: 80-objects */
    /** 对象页（0.35 对象链的 UI 适配）：只读；写入口仍是 exp_object 工具。 */
    function Objects() {
      const load = useLoad(useCallback(() => request('/objects'), []))
      useRefreshEvent(useCallback(() => load.reload(), [load.reload]))
      const [selectedId, setSelectedId] = useState(null)
      if (load.loading && !load.data) return h(Skeleton, { rows: 6 })
      if (load.error) return h(ErrorState, { message: load.error, onRetry: load.reload })
      const data = load.data || { available: false, total: 0, objects: [] }
      const objects = Array.isArray(data.objects) ? data.objects : []
      if (data.available === false) {
        return h('div', { className: 'eng-fill' }, h('div', { className: 'eng-card eng-scroll', style: { margin: 12 } },
          h('div', { className: 'eng-section-head' }, h('h3', { className: 'eng-section-title' }, '对象链')),
          h(Empty, null, data.error
            ? `对象数据读不到：${data.error}`
            : '还没有对象链。对象链由 exp_object 工具写入，记录一件事按什么顺序做完；控制台只读。')))
      }
      if (objects.length === 0) {
        return h('div', { className: 'eng-fill' }, h('div', { className: 'eng-card eng-scroll', style: { margin: 12 } },
          h('div', { className: 'eng-section-head' }, h('h3', { className: 'eng-section-title' }, '对象链')),
          h(Empty, null, '还没有对象链。对象链由 exp_object 工具写入，记录一件事按什么顺序做完；控制台只读。')))
      }
      const current = objects.find((item) => item.id === selectedId) || objects[0]
      const stepNode = (step, depth, key) => {
        const failed = step.outcome === 'failed'
        const branches = Array.isArray(step.branches) ? step.branches : []
        return h('div', { key, style: { marginLeft: depth * 18 } },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', padding: '3px 0' } },
            h('span', { className: 'eng-mono eng-muted', style: { flex: '0 0 auto' } }, depth === 0 ? `${key.split('-').pop()}` : '·'),
            h('span', { className: 'eng-row-intent' }, step.family || '未命名族'),
            failed ? h(Badge, { tone: 'bad' }, '失败') : null,
            step.aliasOf ? h('span', { className: 'eng-muted' }, `原族 ${step.aliasOf}，已并入`) : null,
            step.note ? h('span', { className: 'eng-muted' }, step.note) : null),
          branches.map((branch, branchIndex) => h('div', {
            key: `${key}-b${branchIndex}`,
            style: { marginLeft: 22, paddingLeft: 10, borderLeft: '1px solid var(--eng-line)' },
          },
            h('div', { className: 'eng-muted', style: { padding: '2px 0' } },
              `分支 · ${branch.when || '（未写原因）'}${branch.result === 'aborted' ? ' · 放弃收工' : ''}`),
            (Array.isArray(branch.steps) ? branch.steps : []).map((child, childIndex) => stepNode(child, depth + 1, `${key}-b${branchIndex}-${childIndex + 1}`)))))
      }
      const chainBlocks = (Array.isArray(current.chains) ? current.chains : []).map((chain, chainIndex) => h('div', { key: `c${chainIndex}`, className: 'eng-card', style: { marginBottom: 10 } },
        h('div', { className: 'eng-section-head' },
          h('h3', { className: 'eng-section-title' }, `链 ${chainIndex + 1}`),
          h('span', { className: 'eng-muted' }, fmtTime(chain.at))),
        chain.note ? h('div', { className: 'eng-muted', style: { marginBottom: 6 } }, chain.note) : null,
        (Array.isArray(chain.steps) ? chain.steps : []).map((step, stepIndex) => stepNode(step, 0, `c${chainIndex}-s${stepIndex + 1}`))))
      return h('div', { className: 'eng-fill' }, h('div', { className: 'eng-split', style: { padding: 12 } },
        h('div', { className: 'eng-card eng-scroll' },
          h('div', { className: 'eng-section-head' },
            h('h3', { className: 'eng-section-title' }, '对象'),
            h('span', { className: 'eng-muted' }, `${objects.length} 个`)),
          objects.map((item) => h('button', {
            key: item.id,
            type: 'button',
            className: 'eng-row',
            'data-active': current.id === item.id ? 'true' : 'false',
            onClick: () => setSelectedId(item.id),
            style: { display: 'flex', gap: 8, alignItems: 'center', width: '100%', textAlign: 'left' },
          },
            h('span', { className: 'eng-row-intent' }, item.object),
            h('span', { className: 'eng-muted' }, `${Array.isArray(item.chains) ? item.chains.length : 0} 条链`),
            Array.isArray(item.hints) && item.hints.length > 0 ? h(Badge, { tone: 'warn' }, `常用分支 ${item.hints.length}`) : null))),
        h('div', { className: 'eng-scroll' },
          h('div', { className: 'eng-card', style: { marginBottom: 10 } },
            h('div', { className: 'eng-section-head' },
              h('h3', { className: 'eng-section-title' }, current.object),
              h('span', { className: 'eng-muted' }, `${Array.isArray(current.chains) ? current.chains.length : 0} 条链 · ${fmtTime(current.at)}`)),
            (Array.isArray(current.hints) ? current.hints : []).map((hint, index) => h('div', { key: `h${index}`, className: 'eng-warn-text' },
              `常用分支：「${hint.when || '（未写原因）'}」在最近 ${hint.window} 条链里出现 ${hint.count} 次，建议并进主干`))),
          chainBlocks)))
    }

