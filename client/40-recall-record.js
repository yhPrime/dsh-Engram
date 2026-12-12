/* module: 40-recall-record */
    function Recall(props) {
      const [intent, setIntent] = useState((props && props.seed) || '')
      const [context, setContext] = useState('')
      const [cluster, setCluster] = useState('')
      const [flags, setFlags] = useState({ all: false, cold: false, detail: false, mark: false, shadow: false })
      // seedResult 只给渲染测试用：召回候选由 useState 持有，不给入口就测不到影子/生命周期回执。
      const [result, setResult] = useState(props && props.seedResult ? props.seedResult : null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const types = Array.isArray(props && props.types) ? props.types : []
      const toggle = (key) => setFlags((previous) => ({ ...previous, [key]: !previous[key] }))
      const run = async () => {
        setBusy(true); setError('')
        try {
          const body = { intent, context: context.trim() === '' ? [] : context.split(/[,，]/).map((item) => item.trim()).filter(Boolean), limit: 8 }
          if (flags.all) body.all = true
          if (flags.cold) body.cold = true
          if (flags.detail) body.detail = true
          if (flags.mark) body.mark = true
          if (flags.shadow) body.tagShadow = true
          if (cluster !== '') body.cluster = cluster
          setResult(await request('/recall', { method: 'POST', body }))
        } catch (caught) {
          setError(caught.message || String(caught))
        } finally {
          setBusy(false)
        }
      }

      const candidates = result ? (result.candidates || result.rows || []) : []
      const memories = result && Array.isArray(result.memories) ? result.memories : []
      const graphCandidates = candidates.filter((item) => item && item.graph)
      const recent = result && Array.isArray(result.recent) ? result.recent : []
      const route = result && result.route !== null && typeof result.route === 'object' ? result.route : null
      const engineShape = candidates.some((item) => Array.isArray(item.evidence))
      const copyResult = () => {
        try {
          const lines = []
          if (result.brief) lines.push(`> ${result.brief}`)
          if (result.skill) lines.push(`## 技能：${result.skill.name}\n${result.skill.body}`)
          for (const candidate of candidates) {
            lines.push(`## ${candidate.action || '（无做法）'}（Â ${fmtNumber(candidate.advantage)}，support ${candidate.support || 0}）`)
            for (const evidence of candidate.evidence || []) lines.push(`- ${evidence.intent || ''}${evidence.note ? ` — ${evidence.note}` : ''}`)
          }
          if (typeof navigator !== 'undefined' && navigator.clipboard) navigator.clipboard.writeText(lines.join('\n'))
          toast('已复制检索内容')
        } catch { /* 剪贴板不可用就算了 */ }
      }
      const policy = useLoad(useCallback(() => request('/retrieval-policy'), []))
      return h('div', { className: 'eng-fill' },
        policy.data ? h('div', { className: 'eng-muted', style: { marginBottom: 10 } }, '当前策略：tagRank=' + policy.data.tagRank + ' · routing=' + policy.data.routing + '（routing 默认 off 由 0.30 A/B 决定；tagRank 仍 shadow）') : null,
        policy.data && policy.data.ab ? h('div', { className: 'eng-card', style: { padding: 12, marginBottom: 10 } },
          h('div', { className: 'eng-section-head' },
            h('h3', { className: 'eng-section-title' }, '最近 A/B'),
            h('span', { className: 'eng-muted' }, String(policy.data.ab.generatedAt || '').slice(0, 19).replace('T', ' '))),
          h('div', { className: 'eng-mono', style: { fontSize: 12, lineHeight: 1.9 } },
            'tagRank off / on Recall@5：' + (Number(policy.data.ab.tagRankOff && policy.data.ab.tagRankOff.recallAtK) || 0).toFixed(4) + ' / ' + (Number(policy.data.ab.tagRankOn && policy.data.ab.tagRankOn.recallAtK) || 0).toFixed(4),
            h('br'),
            'routing on / off Recall@5：' + (Number(policy.data.ab.routingOn && policy.data.ab.routingOn.recallAtK) || 0).toFixed(4) + ' / ' + (Number(policy.data.ab.routingOff && policy.data.ab.routingOff.recallAtK) || 0).toFixed(4),
            h('br'),
            '样本：' + String(policy.data.ab.queries || 0) + ' 条同词意图')) : null,
        error ? h(Banner, { bad: true }, error) : null,
        h('div', { className: 'eng-card', style: { padding: 16, marginBottom: 14 } },
          h('div', { className: 'eng-form-grid' },
            h(Field, { label: '意图', wide: true, hint: '走内核 JitRL 召回（技能模式优先返回技能正文）' },
              h('textarea', { className: 'eng-textarea', placeholder: '例如：把课件导出成 PDF，字体要嵌进去', value: intent, onChange: (event) => setIntent(event.target.value), onKeyDown: (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) run() } })),
            h(Field, { label: '标签（逗号分隔，可选）' }, h('input', { className: 'eng-input', placeholder: '插件, 主题, 性能', value: context, onChange: (event) => setContext(event.target.value) }))),
          h('details', { style: { marginTop: 8 } },
            h('summary', { className: 'eng-label', style: { cursor: 'pointer' } }, '高级（全库 / 簇 / 明细 / 标记）'),
            h('div', { className: 'eng-actions', style: { marginTop: 8 } },
              [['all', '全库检索（忽略路由）'], ['detail', '返回明细（不瘦身）'], ['mark', '记为主动提取'], ['shadow', '标签影子对照（只算不改）']].map(([key, label]) =>
                h('label', { key, className: 'eng-actions', style: { fontWeight: 400 } },
                  h('input', { type: 'checkbox', checked: flags[key] === true, onChange: () => toggle(key) }),
                  h('span', { className: 'eng-muted' }, label))),
              h('select', { className: 'eng-select', style: { width: 160 }, value: cluster, onChange: (event) => setCluster(event.target.value) },
                h('option', { value: '' }, '自动选簇'),
                types.filter((item) => item && item.system !== true).map((item) => h('option', { key: item.id, value: item.name }, item.name))))),
          h('div', { className: 'eng-actions' }, h(Button, { kind: 'primary', disabled: busy || intent.trim() === '', onClick: run }, busy ? '检索中…' : '检索'))),
        h('div', { className: 'eng-scroll' },
          result === null ? h(Empty, null, '输入意图后点「检索」，候选会出现在这里') : h('div', null,
          h('div', { className: 'eng-actions', style: { marginBottom: 12 } },
            h(Badge, { tone: result.mode === 'skill' || result.mode === 'skill-trial' ? 'brand' : result.mode === 'graph' || result.mode === 'graph-memory' ? 'ok' : result.mode === 'advantage' ? 'ok' : 'muted' }, `mode=${result.mode === 'graph-memory' ? '记忆图谱 · 会话' : result.mode === 'graph' ? '记忆图谱 · 原子' : result.mode}`),
            result.rankMode ? h(Badge, { tone: 'muted' }, `rank=${result.rankMode}`) : null,
            h('span', { className: 'eng-muted' }, `候选 ${candidates.length} 组`),

            result.weak ? h(Badge, { tone: 'warn' }, `相关度低${result.topSimilarity === undefined ? '' : ` ${fmtNumber(result.topSimilarity)}`}`) : null,
            route ? h(Badge, { tone: route.fallback ? 'muted' : 'ok' }, route.fallback ? '回退全库' : `簇 ${route.name} · ${fmtNumber(route.score)}`) : null,
            result.pendingSkills ? h(Badge, { tone: 'warn' }, `待补提交 ${result.pendingSkills}`) : null,
            h(Button, { small: true, onClick: copyResult }, '复制检索')),
          result.brief ? h(Banner, null, result.brief) : null,
          memories.length > 0 ? h('details', { className: 'eng-card', style: { padding: 16, marginBottom: 12 }, open: true },
            h('summary', { className: 'eng-label', style: { cursor: 'pointer' } }, `会话记忆（${memories.length}）· 来自记忆图谱节点`),
            h('div', { className: 'eng-stack', style: { marginTop: 10 } }, memories.slice(0, 8).map((memory, index) => h('div', { key: memory.nodeId || index, className: 'eng-card', style: { padding: 12 } },
              h('div', { className: 'eng-actions' },
                h(Badge, { tone: 'brand' }, memory.granularity === 'theme' ? '主题' : '原子'),
                memory.kind ? h(Badge, { tone: 'muted' }, memory.kind) : null,
                h('span', { className: 'eng-mono' }, `score ${fmtNumber(memory.score)}`),
                memory.raw_unavailable ? h(Badge, { tone: 'warn' }, '原文不可用') : null),
              h('div', { className: 'eng-gam-text' }, memory.summary || memory.excerpt || '—'),
              memory.excerpt && memory.summary && memory.excerpt !== memory.summary
                ? h('details', null, h('summary', { className: 'eng-muted', style: { cursor: 'pointer' } }, '原文节选'), h('div', { className: 'eng-gam-text' }, memory.excerpt))
                : null,
              h('div', { className: 'eng-gam-meta' }, [memory.sessionId ? `会话 ${memory.sessionId}` : '', memory.pageId ? `页 ${memory.pageId}` : '', memory.createdAt ? fmtTime(memory.createdAt) : ''].filter(Boolean).join(' · ') || memory.nodeId || ''))))) : null,
          graphCandidates.length > 0 ? h('div', { className: 'eng-gam-chips', style: { marginBottom: 10 } },
            h('span', { className: 'eng-muted' }, '图谱候选：'),
            graphCandidates.slice(0, 8).map((item, index) => h(Badge, { key: item.id || index, tone: 'ok' }, `${item.graph.granularity || 'node'} · ${fmtNumber(item.graph.score)}`))) : null,
          // 0.21.2 P1：生命周期回执与适用性说明（后端早已透传，界面以前全丢掉）。
          typeof result.lifecycleNote === 'string' && result.lifecycleNote !== '' ? h(Banner, null, result.lifecycleNote) : null,
          typeof result.applicabilityNote === 'string' && result.applicabilityNote !== '' ? h(Banner, null, result.applicabilityNote) : null,
          // 标签影子对照：只读元数据，不改候选顺序；没请求就没有这块。
          result.tagShadow ? h('details', { className: 'eng-card', style: { padding: 16, marginBottom: 12 } },
            h('summary', { className: 'eng-label', style: { cursor: 'pointer' } },
              `标签影子对照 · overlap@5 ${Number(result.tagShadow.overlapAt5) || 0}/${Math.min(5, Array.isArray(result.tagShadow.typeRoutingTop) ? result.tagShadow.typeRoutingTop.length : 0)} · 标签 top ${Array.isArray(result.tagShadow.tagTop) ? result.tagShadow.tagTop.length : 0}`),
            h('div', { style: { marginTop: 10 } },
              h('div', { className: 'eng-muted', style: { marginBottom: 6, fontSize: 12 } },
                '查询标签：',
                TAG_FACET_ORDER
                  .filter((facet) => Array.isArray(result.tagShadow.queryTags && result.tagShadow.queryTags[facet]) && result.tagShadow.queryTags[facet].length > 0)
                  .map((facet) => `${TAG_FACET_LABELS[facet]} ${result.tagShadow.queryTags[facet].join('、')}`)
                  .join('；') || '无'),
              (Array.isArray(result.tagShadow.tagTop) ? result.tagShadow.tagTop : []).slice(0, 5).map((item, index) => h('div', { key: item.id || index, className: 'eng-row', style: { gridTemplateColumns: '28px minmax(0,1fr) 64px', cursor: 'default' } },
                h('span', { className: 'eng-mono' }, `#${index + 1}`),
                h('div', { className: 'eng-row-main' },
                  h('div', { className: 'eng-row-intent' }, item.intent || item.action || '—'),
                  h('div', { className: 'eng-row-sub' }, `${Array.isArray(item.matchedTags) && item.matchedTags.length > 0 ? `命中 ${item.matchedTags.join('、')}` : '—'}${item.stale ? ' · 待复核' : ''}`)),
                h('span', { className: 'eng-mono', style: { textAlign: 'right' } }, fmtNumber(item.score)))),
              result.tagShadow.note ? h('div', { className: 'eng-muted', style: { marginTop: 8, fontSize: 12 } }, result.tagShadow.note) : null,
              h('div', { className: 'eng-muted', style: { marginTop: 8, fontSize: 12 } }, '影子只计算、不改变上面的候选顺序；只用于看标签排序与类型路由的差异。'))) : null,
          result.skill ? h('div', { className: 'eng-card', style: { padding: 16, marginBottom: 12 } },
            h('div', { className: 'eng-actions', style: { marginBottom: 8 } }, h(Badge, { tone: 'brand' }, result.mode === 'skill-trial' ? '试用技能' : '高确定技能'), h('span', { className: 'eng-mono' }, result.skill.id)),
            h('h3', { className: 'eng-detail-title' }, result.skill.name),
            h('div', { className: 'eng-muted', style: { marginBottom: 8 } }, result.skill.description),
            result.skill.runtime && result.skill.runtime.dir
              ? h('div', { className: 'eng-muted', style: { marginBottom: 8, fontSize: 12 } }, `运行时：${result.skill.runtime.dir}${Array.isArray(result.skill.runtime.scripts) && result.skill.runtime.scripts.length > 0 ? ` · ${result.skill.runtime.scripts.length} 个可执行脚本` : ''}`)
              : null,
            // 命中自查（0.20.9 起模型侧就有，控制台以前看不到）：命中词 + 什么时候该判为错配。
            result.skill.match && Array.isArray(result.skill.match.matchedTerms) && result.skill.match.matchedTerms.length > 0
              ? h('div', { className: 'eng-actions', style: { marginBottom: 8, flexWrap: 'wrap' } }, h('span', { className: 'eng-label' }, '命中词'), result.skill.match.matchedTerms.slice(0, 12).map((term) => h(Badge, { key: term, tone: 'muted' }, term)))
              : null,
            result.skill.match && result.skill.match.selfCheck
              ? h('details', { style: { marginBottom: 8 } },
                h('summary', { className: 'eng-label', style: { cursor: 'pointer' } }, '命中自查'),
                h('div', { className: 'eng-muted', style: { marginTop: 6, fontSize: 12 } }, result.skill.match.selfCheck))
              : null,
            h('pre', { className: 'eng-pre' }, result.skill.body)) : null,
          recent.length > 0 ? h('div', { className: 'eng-card', style: { padding: 16, marginBottom: 12 } },
            h('div', { className: 'eng-actions', style: { marginBottom: 8 } }, h('strong', null, '最近做过'), h('span', { className: 'eng-muted' }, '同一会话的最近两条')),
            h('div', { className: 'eng-stack' }, recent.map((row) => {
              return h('div', { key: row.id, className: 'eng-row', style: { gridTemplateColumns: 'minmax(0,1fr)', cursor: 'default' } },
                h('div', { className: 'eng-row-main' }, h('div', { className: 'eng-row-intent' }, row.intent || '（无意图）'), h('div', { className: 'eng-row-sub' }, `${row.action || '—'} · sim ${fmtNumber(row.similarity)}`)))
            }))) : null,

          candidates.length === 0 ? h(Empty, null, result.note || '没有相近候选') : h('div', { className: 'eng-stack' }, candidates.map((item, index) => engineShape
            ? h('div', { key: item.action || index, className: 'eng-card', style: { padding: 14 } },
                h('div', { className: 'eng-actions', style: { marginBottom: 8 } },
                  h('strong', null, item.action || '（无做法）'),
                  h('span', { className: 'eng-mono' }, `Â ${fmtNumber(item.advantage)}`),
                  h('span', { className: 'eng-muted' }, `support ${item.support || 0} · sim ${fmtNumber(item.mean_similarity !== undefined ? item.mean_similarity : item.meanSimilarity)}`),
                  item.family ? h('span', { className: 'eng-muted' }, item.family) : null,
                  item.applicability === 'mismatch' ? h(Badge, { tone: 'bad' }, '环境不匹配') : item.applicability === 'partial' ? h(Badge, { tone: 'warn' }, '部分匹配') : null),
                h('div', { className: 'eng-stack' }, (item.evidence || []).map((evidence) => {
                  return h('div', { key: evidence.id, className: 'eng-row', style: { gridTemplateColumns: 'minmax(0,1fr)', cursor: 'default' } },
                    h('div', { className: 'eng-row-main' },
                      h('div', { className: 'eng-row-sub' }, `${evidence.id} · sim ${fmtNumber(evidence.similarity)}`),
                      evidence.intent ? h('div', { className: 'eng-row-sub' }, evidence.intent) : null,
                      evidence.note ? h('div', { className: 'eng-row-sub' }, evidence.note) : null,
                      Array.isArray(evidence.context) && evidence.context.length > 0 ? h('div', { className: 'eng-row-sub' }, `标签：${evidence.context.join('、')}`) : null,
                      Array.isArray(evidence.dimensions) && evidence.dimensions.length > 0 ? h('div', { className: 'eng-row-sub' }, `维度：${evidence.dimensions.join('、')}`) : null,
                      evidence.lifecycle ? h('div', { className: 'eng-row-sub' }, `生命周期：${evidence.lifecycle.type || ''} ${fmtTime(evidence.lifecycle.at)}`) : null))
                })))
            : h('div', { key: item.id, className: 'eng-card', style: { padding: 14 } },
                h('div', { className: 'eng-actions', style: { marginBottom: 6 } }, 
                  item.applicability === 'mismatch' ? h(Badge, { tone: 'bad' }, '环境不匹配') : item.applicability === 'partial' ? h(Badge, { tone: 'warn' }, '部分匹配') : null),
                h('div', { className: 'eng-row-intent' }, item.intent || '（无意图）'),
                h('div', { className: 'eng-muted', style: { marginTop: 4 } }, item.action || '—')))))))
    }


    /**
     * 技能的分类 + 便签编辑器：一个技能可以挂多个分类、多条便签（技能套件常用）。
     * key 用技能 id，切技能时自然重置草稿。
     */
    function SkillMetaEditor(props) {
      const row = props.row
      const [categories, setCategories] = useState(Array.isArray(row.typeNames) ? row.typeNames.join('、') : '')
      const [notes, setNotes] = useState(Array.isArray(row.notes) ? row.notes.join('\n') : '')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const save = async () => {
        setBusy(true)
        setError('')
        try {
          const splitCategories = categories.split(/[,，、\n]/u).map((item) => item.trim()).filter((item) => item !== '')
          const splitNotes = notes.split(/\n/u).map((item) => item.trim()).filter((item) => item !== '')
          const out = await request('/skill-meta', { method: 'POST', body: { slug: row.id, typeNames: splitCategories, notes: splitNotes } })
          await props.onSaved(`已保存：${(out.typeNames || []).length} 个分类、${(out.notes || []).length} 条便签`)
        } catch (caught) {
          setError(caught.message || String(caught))
        } finally {
          setBusy(false)
        }
      }
      return h('div', { className: 'eng-actions', style: { alignItems: 'flex-start', gap: 8, marginBottom: 10 } },
        h('div', { style: { flex: '1 1 220px', minWidth: 0 } },
          h('div', { className: 'eng-label', style: { marginBottom: 4 } }, '分类（逗号分隔，可多个）'),
          h('input', { className: 'eng-input', value: categories, placeholder: '例如：PPT / 课件、文档 / 教案', onChange: (event) => setCategories(event.target.value) })),
        h('div', { style: { flex: '1 1 220px', minWidth: 0 } },
          h('div', { className: 'eng-label', style: { marginBottom: 4 } }, '便签（每行一条）'),
          h('textarea', { className: 'eng-textarea', rows: 2, value: notes, placeholder: '例如：需要 python-pptx 环境', onChange: (event) => setNotes(event.target.value) })),
        h('div', { style: { flex: '0 0 auto', paddingTop: 20 } },
          h(Button, { small: true, disabled: busy, onClick: save }, busy ? '保存中…' : '保存分类与便签')),
        error ? h('div', { className: 'eng-muted eng-bad-text', style: { flexBasis: '100%' } }, error) : null)
    }

