/* module: 20-helpers */
    const TONES = { ok: true, warn: true, bad: true, muted: true, brand: true }

    /**
     * 标签面（0.20.0 P0）：与 kernel/tag-registry.js 的 TAG_FACET_LABELS 对齐。
     * UI 只负责「按面分组展示 + 缺面提示」，面的真相在服务端词表（GET /tag-registry）。
     */
    // 0.40：action 面已收敛（族即动作），UI 只展示三面；action 面留作 kernel 内部识别用。
    const TAG_FACET_ORDER = ['direction', 'topic', 'quality', 'other']
    // 0.37：object 面已在 kernel 物理删除，UI 常量同步去掉，否则详情页会提示「缺对象」。
    const TAG_FACET_LABELS = { action: '动作/任务', direction: '方向/场景', topic: '主题/场景', quality: '质量/异常', other: '其他已用标签' }
    const TAG_FACET_HINTS = {
      action: '再补一个动作标签，例如 提交/推送/校验/验收',
    }
    const TAG_LIMIT = 8

    /** 标签在词表里的面；没登记返回 null（UI 当「其他」）。 */
    function tagFacetOf(name, groups) {
      const key = String(name || '').trim()
      if (key === '') return null
      for (const facet of TAG_FACET_ORDER) {
        const list = groups && Array.isArray(groups[facet]) ? groups[facet] : []
        if (list.some((item) => item.name === key)) return facet
      }
      return null
    }

    /** 缺哪些必填面：0.38 起动作由族承担，标签不再强制任何面（required 由服务端词表给，默认空）。 */
    function missingTagFacets(tags, groups, required) {
      const list = Array.isArray(tags) ? tags : []
      const req = Array.isArray(required) ? required : []
      return req.filter((facet) => !list.some((name) => tagFacetOf(name, groups) === facet))
    }

    /** 组的并集：词表里所有标签（已选/未选都要能点）。 */
    function tagEntriesOf(groups, facet) {
      return groups && Array.isArray(groups[facet]) ? groups[facet] : []
    }

    /**
     * 标签选择器：按面分组（计划书 §10.1）。
     * - 已选标签在顶部，可单个移除；
     * - 每组可折叠，core 标签 0 次使用也在；
     * - 缺对象/缺动作黄字提示，但不阻止保存（计划书 §3.4）。
     */
    function TagPicker(props) {
      const view = props.view || null
      const groups = view && view.groups ? view.groups : {}
      const hints = view && view.hints ? view.hints : TAG_FACET_HINTS
      const value = Array.isArray(props.value) ? props.value : []
      const [draft, setDraft] = useState('')
      const [draftFacet, setDraftFacet] = useState('topic')
      const toggle = (name) => {
        const next = value.includes(name) ? value.filter((item) => item !== name) : (value.length >= TAG_LIMIT ? value : [...value, name])
        if (typeof props.onChange === 'function') props.onChange(next)
      }
      const addDraft = () => {
        const name = draft.trim()
        if (name === '') return
        if (!value.includes(name) && value.length < TAG_LIMIT) {
          if (typeof props.onChange === 'function') props.onChange([...value, name])
        }
        setDraft('')
      }
      const missing = missingTagFacets(value, groups, view && Array.isArray(view.required) ? view.required : [])
      const known = new Set(TAG_FACET_ORDER.flatMap((facet) => tagEntriesOf(groups, facet).map((item) => item.name)))
      return h('div', { className: 'eng-tagpicker' },
        h('div', { className: 'eng-tag-selected' },
          value.length === 0
            ? h('span', { className: 'eng-muted' }, `还没选标签（最多 ${TAG_LIMIT} 个，推荐 2–6 个）`)
            : value.map((name) => {
              const facet = tagFacetOf(name, groups)
              return h('button', {
                key: name, type: 'button', className: 'eng-chip', 'data-on': 'true',
                'data-facet': facet === null ? 'other' : facet,
                title: '点一下移除',
                onClick: () => toggle(name),
              }, `${name} ×`)
            })),
        missing.length > 0
          ? h('div', { className: 'eng-tag-hint' }, missing.map((facet) => hints[facet] || TAG_FACET_HINTS[facet]).join('；'))
          : null,
        h('div', { className: 'eng-tag-groups' }, TAG_FACET_ORDER.filter((facet) => facet !== 'other' ? true : tagEntriesOf(groups, 'other').length > 0).map((facet) => {
          const entries = tagEntriesOf(groups, facet)
          if (entries.length === 0 && facet !== 'action') return null
          const requiredFacets = view && Array.isArray(view.required) ? view.required : []
          const required = requiredFacets.includes(facet)
          return h('details', { key: facet, className: 'eng-tag-group', open: required || facet === 'topic' || facet === 'direction' },
            h('summary', { className: 'eng-tag-group-title' }, TAG_FACET_LABELS[facet], required ? h('span', { className: 'eng-req-mark' }, ' 必填至少 1 个') : null, h('span', { className: 'eng-muted' }, ` · ${entries.length}`)),
            h('div', { className: 'eng-tag-chips' }, entries.length === 0
              ? h('span', { className: 'eng-muted' }, '还没有可用标签')
              : entries.map((item) => h('button', {
                key: item.name, type: 'button', className: 'eng-chip',
                'data-on': value.includes(item.name) ? 'true' : 'false',
                title: [item.description, item.core ? '种子词' : '', item.count > 0 ? `已用 ${item.count} 次` : ''].filter(Boolean).join(' · '),
                onClick: () => toggle(item.name),
              }, item.name, item.count > 0 ? h('span', { className: 'eng-chip-count' }, String(item.count)) : null))))
        })),
        h('div', { className: 'eng-tag-new' },
          h('input', {
            className: 'eng-input', style: { width: 160 }, value: draft,
            placeholder: '新建标签（1–12 字短名词）…',
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); addDraft() } },
          }),
          h('select', { className: 'eng-select', style: { width: 132 }, value: draftFacet, onChange: (event) => setDraftFacet(event.target.value), title: '新标签属于哪个面' },
            TAG_FACET_ORDER.filter((facet) => facet !== 'other').map((facet) => h('option', { key: facet, value: facet }, TAG_FACET_LABELS[facet]))),
          h(Button, { small: true, disabled: draft.trim() === '' || value.length >= TAG_LIMIT, onClick: addDraft }, '加上'),
          draft.trim() !== '' && !known.has(draft.trim())
            ? h('span', { className: 'eng-muted' }, `「${draft.trim()}」是词表外的新标签，按 ${TAG_FACET_LABELS[draftFacet]} 归类`)
            : null))
    }

    const OUTCOMES = {
      success: ['成功', 'ok'], accepted: ['通过', 'ok'], partial: ['部分', 'warn'],
      failed: ['失败', 'bad'], corrected: ['被纠正', 'bad'], rejected: ['被拒', 'bad'],
      aborted: ['中止', 'muted'], unknown: ['未标', 'muted'],
    }
    const SKILL_STATES = {
      solid: ['已固化', 'ok'], trial: ['试用中', 'warn'], risky: ['不稳定', 'bad'],
      blocked: ['有未解障碍', 'bad'], new: ['待验证', 'muted'],
    }

    function outcomeOf(value) {
      return OUTCOMES[String(value || 'unknown')] || [String(value || '未标'), 'muted']
    }
    function skillStateOf(value) {
      return SKILL_STATES[String(value || 'new')] || [String(value || '待验证'), 'muted']
    }
    /** 主题强调色：默认皮肤的品牌色是黑白（中性），此时退回 DSH 蓝；有彩色主题则跟随主题。 */
    function pickAccent(rgb, dark = false) {
      const fallback = dark ? '#5686fe' : '#4176e6'
      if (!Array.isArray(rgb) || rgb.length < 3) return fallback
      const [r, g, b] = rgb.map((value) => Number(value))
      if (![r, g, b].every((value) => Number.isFinite(value))) return fallback
      const chroma = Math.max(r, g, b) - Math.min(r, g, b)
      // 默认主题 brand-primary 是 #0f1115 / #f9fafb，chroma 只有个位数；彩色主题远高于 16。
      if (chroma < 16) return fallback
      return `#${[r, g, b].map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('')}`
    }

    function fmtNumber(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '—'
      return (Math.round(number * 100) / 100).toString()
    }
    function fmtBytes(value) {
      const bytes = Number(value) || 0
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      return `${(bytes / 1024 / 1024).toFixed(1)} MB`
    }
    function fmtTime(value) {
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return '—'
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    }

    /* ------------------------------------------------------------------
     * 技能套件树：路径 id、展开状态、面包屑/互链的纯函数。
     * 服务端 `/skills` 的 tree 是权威；旧响应没有 tree 时用平铺 rows 兜底，
     * 保证单技能 / 老内核下页面照常可用。
     * ------------------------------------------------------------------ */
    const SUITE_OPEN_KEY = 'eng-suite-open'

    function suiteStore() {
      try {
        if (typeof localStorage !== 'undefined' && localStorage !== null) return localStorage
      } catch {
        // 隐私模式 / 测试环境：忽略
      }
      try {
        if (typeof window !== 'undefined' && window !== null && window.localStorage) return window.localStorage
      } catch {
        // 同上
      }
      return null
    }

    /** 展开状态：只记「开着的 path」，默认全收起。 */
    function readSuiteOpen() {
      try {
        const store = suiteStore()
        const raw = store === null ? '' : store.getItem(SUITE_OPEN_KEY)
        if (raw === null || raw === '') return {}
        const parsed = JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' && Array.isArray(parsed) === false ? parsed : {}
      } catch {
        return {}
      }
    }

    function writeSuiteOpen(map) {
      try {
        const store = suiteStore()
        if (store !== null) store.setItem(SUITE_OPEN_KEY, JSON.stringify(map || {}))
      } catch {
        // 存不了就只影响刷新后的展开状态，不影响本次操作
      }
    }

    function pathSegmentsOf(value) {
      return String(value === undefined || value === null ? '' : value).split('/').filter((segment) => segment !== '')
    }

    function lastSegmentOf(value) {
      const segments = pathSegmentsOf(value)
      return segments.length === 0 ? String(value || '') : segments[segments.length - 1]
    }

    function rootNameOf(value) {
      const segments = pathSegmentsOf(value)
      return segments.length === 0 ? '' : segments[0]
    }

    /** 技能行的相对路径 id：优先 `path`，但老 live 行的 path 是绝对目录，退回 `id`。 */
    function relativePathOf(row) {
      if (row === null || row === undefined) return ''
      const raw = typeof row.path === 'string' ? row.path.trim() : ''
      const looksRelative = raw !== '' && raw.includes('\\') === false && raw.startsWith('/') === false && /^[A-Za-z]:/u.test(raw) === false
      if (looksRelative) return raw
      return String(row.id || '')
    }

    function treeNodeAt(nodes, path) {
      if (Array.isArray(nodes) === false || typeof path !== 'string' || path === '') return null
      for (const node of nodes) {
        if (node === null || node === undefined) continue
        if (node.path === path) return node
        const found = treeNodeAt(nodeChildrenOf(node), path)
        if (found !== null) return found
      }
      return null
    }

    function nodeChildrenOf(node) {
      return node !== null && node !== undefined && Array.isArray(node.children) ? node.children.filter((child) => child !== null && child !== undefined) : []
    }

    function nodeSkillCountOf(node) {
      if (node === null || node === undefined) return 0
      const declared = Number(node.skillCount)
      if (Number.isFinite(declared) && declared > 0) return Math.trunc(declared)
      let total = node.kind === 'group' ? 0 : 1
      for (const child of nodeChildrenOf(node)) total += nodeSkillCountOf(child)
      return total
    }

    function nodeDepthOf(node) {
      const depth = Number(node && node.depth)
      return Number.isFinite(depth) && depth > 0 ? Math.trunc(depth) : 0
    }

    function prefixPathsOf(path) {
      const segments = pathSegmentsOf(path)
      return segments.map((segment, index) => segments.slice(0, index + 1).join('/'))
    }

    /** 从平铺 rows 兜底出一层树（旧响应 / 单技能）。 */
    function normalizeSkillTree(data) {
      const rows = data !== null && data !== undefined && Array.isArray(data.skills) ? data.skills : []
      const given = data !== null && data !== undefined && Array.isArray(data.tree) ? data.tree.filter((node) => node !== null && node !== undefined && typeof node.path === 'string' && node.path !== '') : []
      if (given.length > 0) return given
      const tree = []
      for (const row of rows) {
        const path = relativePathOf(row)
        if (path === '') continue
        tree.push({
          path,
          name: row.name || lastSegmentOf(path),
          kind: row.kind === 'group' ? 'group' : 'skill',
          depth: Number(row.depth) || 0,
          skillCount: Number(row.skillCount) || 1,
          registeredCount: row.globalRegistered ? 1 : 0,
          children: [],
        })
      }
      return tree
    }

    /** 子技能标签/面包屑要跳回的套件节点：优先顶层根，找不到就退到最近的已存在祖先。 */
    function suitePathOf(tree, path) {
      const prefixes = prefixPathsOf(path)
      if (prefixes.length <= 1) return ''
      const top = prefixes[0]
      if (treeNodeAt(tree, top) !== null) return top
      for (let index = prefixes.length - 2; index >= 0; index -= 1) {
        if (treeNodeAt(tree, prefixes[index]) !== null) return prefixes[index]
      }
      return ''
    }

    function rowAtPath(rows, path) {
      if (Array.isArray(rows) === false) return null
      return rows.find((row) => relativePathOf(row) === path) || null
    }

    async function request(path, options = {}) {
      const init = { method: options.method || 'GET', headers: {} }
      if (options.body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(options.body)
      }
      const response = await fetch(`${API}${path}`, init)
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!payload || payload.ok !== true) {
        const error = new Error((payload && payload.error && payload.error.message) || `请求失败（HTTP ${response.status}）`)
        error.code = payload && payload.error ? payload.error.code : 'http'
        throw error
      }
      return payload.data
    }

    function Badge(props) {
      const tone = Object.prototype.hasOwnProperty.call(TONES, props.tone) ? props.tone : 'muted'
      return h('span', { className: 'eng-badge', 'data-tone': tone }, props.children)
    }
    function Button(props) {
      const kind = props.kind === 'primary' ? 'eng-btn eng-btn-primary' : props.kind === 'danger' ? 'eng-btn eng-btn-danger' : 'eng-btn'
      return h('button', { type: 'button', className: `${kind}${props.small ? ' eng-btn-sm' : ''}`, disabled: props.disabled, onClick: props.onClick, title: props.title }, props.children)
    }
    /** 生命周期状态（0.20 P0）：与内核 retrieval.lifecycleOf 同一套取值。 */
    const LIFECYCLE_LABELS = {
      active: '有效',
      stale: '待复核',
      retired: '已退休',
      superseded: '已被取代',
      deleted: '已删除',
    }
    const VOLATILITY_LABELS = { stable: '稳定', semi: '半稳定', perishable: '易腐' }
    function lifecycleStateOf(row) {
      if (row === null || row === undefined) return 'active'
      if (row.lifecycle !== null && typeof row.lifecycle === 'object' && typeof row.lifecycle.state === 'string') return row.lifecycle.state
      if (typeof row.lifecycle === 'string' && row.lifecycle !== '') return row.lifecycle
      if (typeof row.lifecycleState === 'string' && row.lifecycleState !== '') return row.lifecycleState
      return 'active'
    }
    /** 行内轻量徽标：只有非 active 才显示，避免每行都挂一个「有效」噪声。 */
    function LifecycleBadge(props) {
      const state = props.state
      if (state === 'active' || state === undefined || LIFECYCLE_LABELS[state] === undefined) return null
      const tone = state === 'stale' ? 'warn' : state === 'deleted' ? 'bad' : 'muted'
      return h(Badge, { tone }, LIFECYCLE_LABELS[state])
    }
    function VolatilityBadge(props) {
      if (props.volatility !== 'perishable') return null
      return h(Badge, { tone: 'muted' }, '易腐')
    }
    /**
     * 经验来源（0.21.1 P0）：优先 row.origin（store 落 auto/manual/external）；
     * 老数据没有 origin 或当年自动记录没落字段时，退 note 的 `[auto]` 前缀。
     * 手动记录不写来源字段，所以「manual」是缺省态。
     */
    function sourceOf(row) {
      const origin = String((row && row.origin) || '').trim()
      if (origin === 'auto') return { key: 'auto', label: '自动', tone: 'warn' }
      if (origin === 'external') return { key: 'external', label: '外部', tone: 'muted' }
      const note = String((row && row.note) || '')
      if (note.startsWith('[auto]')) return { key: 'auto', label: '自动', tone: 'warn' }
      return { key: 'manual', label: '手动', tone: 'muted' }
    }
    function SourceBadge(props) {
      const src = sourceOf(props.row)
      return h(Badge, { tone: src.tone }, src.label)
    }
    /** 经验上的分步回报（内核字段是 step_rewards，行里是 stepRewards）。 */
    function stepRewardsOf(row) {
      if (row === null || row === undefined) return []
      const list = Array.isArray(row.stepRewards) ? row.stepRewards : (Array.isArray(row.step_rewards) ? row.step_rewards : [])
      return list.map(Number).filter((value) => Number.isFinite(value))
    }
    /** 分步摘要：几步、最低多少（最低步决定整条 G）。 */
    function stepSummaryOf(row) {
      const rewards = stepRewardsOf(row)
      if (rewards.length === 0) return ''
      return `${rewards.length} 步 · 最低 ${fmtNumber(Math.min(...rewards))}`
    }
    /** 复制文本并给 Toast（组件树外也能调用）。 */
    function copyToClipboard(text, label) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard) navigator.clipboard.writeText(String(text))
        toast(`已复制${label || ''}`)
      } catch { /* 剪贴板不可用就算了 */ }
    }
    /**
     * 技能固化进度（0.21.2 P1）：阈值与 kernel 的 highConfidence 同口径
     * （≥3 次结案、helped 比例 ≥0.8、无未解障碍）。
     */
    function skillProgressOf(row) {
      const uses = Number(row && row.uses) || 0
      const helped = Number(row && row.helped) || 0
      const hurt = Number(row && row.hurt) || 0
      const ratio = uses === 0 ? 0 : helped / uses
      const open = Number(row && row.openObstacles) || 0
      const need = Math.max(0, 3 - uses)
      const solid = uses >= 3 && ratio >= 0.8 && open === 0
      const hint = solid
        ? '已固化（≥3 次结案且 helped 比例 ≥0.8）'
        : open > 0
          ? `有 ${open} 个未解障碍：先解决障碍，再攒结案次数`
          : `距固化：还差 ${need} 次 helped（当前比例 ${Math.round(ratio * 100)}%，需 ≥80%）`
      return { uses, helped, hurt, ratio, open, need, solid, hint }
    }
    /**
     * 待判定回填（0.21.1 P0）：三处 pending 列表共用。
     * - 单条点按照旧；勾选后可批量，批量要再点一次确认（不用 confirm 弹窗）。
     * - 后端逐条返回 ok/失败，失败原因直接显示，不整批回滚。
     */
    function PendingBackfill(props) {
      const rows = Array.isArray(props.rows) ? props.rows : []
      const labelOf = (key) => outcomeOf(key)[0]
      const [picked, setPicked] = useState([])
      const [pendingConfirm, setPendingConfirm] = useState('')
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState('')
      // 列表变了（回填后重拉）就把不存在的勾选清掉，避免下一次批量带上幽灵 id。
      useEffect(() => {
        const ids = new Set(rows.map((row) => row.id))
        setPicked((prev) => prev.filter((id) => ids.has(id)))
      }, [rows.map((row) => row.id).join('|')])
      const toggle = (id) => setPicked((prev) => prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id])
      const submit = async (ids, outcome) => {
        if (busy || ids.length === 0) return
        setBusy(true)
        setNotice('')
        try {
          const data = await request('/verdicts', { method: 'POST', body: { verdicts: ids.map((id) => ({ id, outcome })) } })
          const results = Array.isArray(data) ? data : (data && Array.isArray(data.results) ? data.results : [])
          const failed = results.filter((item) => item && item.ok === false)
          setNotice(failed.length === 0
            ? `已回填 ${ids.length} 条`
            : `回填 ${Math.max(0, results.length - failed.length)}/${results.length} 条；失败：${failed.map((item) => `${item.id}（${item.error || '未知原因'}）`).join('；')}`)
          setPicked([])
          setPendingConfirm('')
          if (typeof props.onChanged === 'function') props.onChanged()
        } catch (error) {
          setNotice(error && error.message ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }
      const batchButton = (key) => {
        const confirm = pendingConfirm === key
        return h(Button, {
          key,
          small: true,
          disabled: busy || picked.length === 0,
          onClick: () => {
            if (!confirm) { setPendingConfirm(key); return }
            submit(picked, key)
          },
        }, confirm ? `确认${labelOf(key)} ${picked.length} 条` : labelOf(key))
      }
      return h('div', null,
        rows.length === 0
          ? h('div', { className: 'eng-muted' }, props.loading ? '读取中…' : '没有待判定的记录')
          : h('div', { className: 'eng-stack' }, rows.map((row) => {
            const step = stepSummaryOf(row)
            const sub = [props.showId ? row.id : '', row.brief || '', step].filter((part) => part !== '').join(' · ')
            return h('div', { key: row.id, className: 'eng-pending-row' },
              h('input', { type: 'checkbox', className: 'eng-pending-pick', checked: picked.includes(row.id), onChange: () => toggle(row.id), 'aria-label': `选择待判定 ${row.id}` }),
              h(SourceBadge, { row }),
              h('div', { className: 'eng-row-main' },
                h('div', { className: 'eng-row-intent' }, row.intent || row.action || '—'),
                sub !== '' ? h('div', { className: 'eng-row-sub' }, sub) : null),
              h('div', { className: 'eng-actions' },
                h(Button, { small: true, disabled: busy, onClick: () => submit([row.id], 'success') }, '成功'),
                h(Button, { small: true, disabled: busy, onClick: () => submit([row.id], 'corrected') }, '纠正'),
                h(Button, { small: true, disabled: busy, onClick: () => submit([row.id], 'failed') }, '失败')))
          })),
        rows.length > 0
          ? h('div', { className: 'eng-pending-batch' },
            h('span', { className: 'eng-muted' }, `已选 ${picked.length} 条`),
            batchButton('success'),
            batchButton('corrected'),
            batchButton('failed'),
            notice !== '' ? h('span', { className: 'eng-muted' }, notice) : null)
          : (notice !== '' ? h('div', { className: 'eng-muted' }, notice) : null))
    }
    /**
     * 到期复核清单（0.22.0 P2）：经验页与技能页共用。
     * 逐条调 /review（经验 id 直接用；技能 id 要加 `skill:` 前缀），单条与勾选批量走同一路径。
     */
    function ReviewDuePanel(props) {
      const rows = Array.isArray(props.rows) ? props.rows : []
      const idOf = typeof props.idOf === 'function' ? props.idOf : (row) => row.id
      const [picked, setPicked] = useState([])
      const [confirming, setConfirming] = useState('')
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState('')
      useEffect(() => {
        const ids = new Set(rows.map((row) => idOf(row)))
        setPicked((prev) => prev.filter((id) => ids.has(id)))
      }, [rows.map((row) => idOf(row)).join('|')])
      const toggle = (id) => setPicked((prev) => prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id])
      const submit = async (ids, action) => {
        if (busy || ids.length === 0) return
        setBusy(true)
        setNotice('')
        const failed = []
        for (const id of ids) {
          try {
            await request('/review', { method: 'POST', body: { id, action, ...(action === 'stale' ? { reason: 'manual' } : { note: '控制台确认仍有效' }) } })
          } catch (error) {
            failed.push(`${id}（${error && error.message ? error.message : '失败'}）`)
          }
        }
        setNotice(failed.length === 0 ? `已处理 ${ids.length} 条` : `已处理 ${ids.length - failed.length}/${ids.length} 条；失败：${failed.join('；')}`)
        setPicked([])
        setConfirming('')
        setBusy(false)
        if (typeof props.onChanged === 'function') props.onChanged()
      }
      const batchButton = (action) => {
        const label = action === 'stale' ? '标待复核' : '确认仍有效'
        const confirm = confirming === action
        return h(Button, {
          key: action,
          small: true,
          disabled: busy || picked.length === 0,
          onClick: () => {
            if (!confirm) { setConfirming(action); return }
            submit(picked, action)
          },
        }, confirm ? `确认${label} ${picked.length} 条` : label)
      }
      return h('div', null,
        rows.length === 0
          ? h('div', { className: 'eng-muted' }, `没有到期待复核的${props.kind || '记录'}`)
          : h('div', { className: 'eng-stack' }, rows.map((row) => {
            const id = idOf(row)
            const sub = [props.kind, row.family || '未分族', row.reviewAfter ? `建议复核 ${fmtTime(row.reviewAfter)}` : '', lifecycleStateOf(row) === 'stale' ? '待复核' : '']
              .filter((part) => part !== '' && part !== undefined).join(' · ')
            return h('div', { key: id, className: 'eng-pending-row' },
              h('input', { type: 'checkbox', className: 'eng-pending-pick', checked: picked.includes(id), onChange: () => toggle(id), 'aria-label': `选择 ${id}` }),
              h('div', { className: 'eng-row-main' },
                h('div', { className: 'eng-row-intent' }, row.intent || row.name || row.id || '—'),
                sub !== '' ? h('div', { className: 'eng-row-sub' }, sub) : null),
              h('div', { className: 'eng-actions' },
                h(Button, { small: true, disabled: busy, onClick: () => submit([id], 'verify') }, '确认仍有效'),
                h(Button, { small: true, disabled: busy, onClick: () => submit([id], 'stale') }, '标待复核')))
          })),
        rows.length > 0
          ? h('div', { className: 'eng-pending-batch' },
            h('span', { className: 'eng-muted' }, `已选 ${picked.length} 条`),
            batchButton('verify'),
            batchButton('stale'),
            notice !== '' ? h('span', { className: 'eng-muted' }, notice) : null)
          : (notice !== '' ? h('div', { className: 'eng-muted' }, notice) : null))
    }
    /**
     * 悬浮说明层：挂在 <body> 下、`position: fixed` 定位。
     * 以前气泡是 `.eng-tip` 里的绝对定位子元素，面板一窄 / 一滚动就被 overflow 容器裁掉半截
     * （提示只露中间几行）。现在宽度按视口收（max-width 见 .eng-tip-layer），
     * 位置算完再左右、上下夹回视口，长句子也一定读得全。
     */
    const TIP_LAYER_CLASS = 'eng-tip-layer'
    let tipLayerBound = false
    function hideTipLayer() {
      if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return
      const nodes = document.querySelectorAll(`.${TIP_LAYER_CLASS}`)
      for (const node of Array.from(nodes)) {
        if (!node) continue
        if (typeof node.remove === 'function') node.remove()
        else if (node.parentNode && typeof node.parentNode.removeChild === 'function') node.parentNode.removeChild(node)
      }
    }
    function showTipLayer(text, anchor) {
      hideTipLayer()
      if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') return
      if (!anchor || typeof anchor.getBoundingClientRect !== 'function') return
      const rect = anchor.getBoundingClientRect()
      const win = typeof window === 'undefined' ? {} : window
      const layer = document.createElement('div')
      layer.className = TIP_LAYER_CLASS
      layer.setAttribute('role', 'tooltip')
      layer.textContent = text
      document.body.appendChild(layer)
      // 说明层在 <body> 下，拿不到面板里那层宿主 alias 变量；从锚点算出来的值抄过来，
      // 浅色/深色主题气泡都跟着面板走（抄不到就用 CSS 里的兜底色）。
      const readStyle = win.getComputedStyle || (document.defaultView && document.defaultView.getComputedStyle)
      if (typeof readStyle === 'function') {
        let styles = null
        try {
          styles = readStyle.call(win, anchor)
        } catch {
          styles = null
        }
        if (styles && typeof styles.getPropertyValue === 'function') {
          const background = String(styles.getPropertyValue('--dsw-alias-bg-layer-2') || '').trim()
          const foreground = String(styles.getPropertyValue('--dsw-alias-label-primary') || '').trim()
          const borderColor = String(styles.getPropertyValue('--dsw-alias-border-l1') || '').trim()
          if (background !== '') layer.style.background = background
          if (foreground !== '') layer.style.color = foreground
          if (borderColor !== '') layer.style.borderColor = borderColor
        }
      }
      const width = Number(layer.offsetWidth) || 0
      const height = Number(layer.offsetHeight) || 0
      const root = document.documentElement || {}
      const viewportWidth = Number(root.clientWidth) || Number(win.innerWidth) || 1024
      const viewportHeight = Number(root.clientHeight) || Number(win.innerHeight) || 768
      const margin = 8
      const left = Math.max(margin, Math.min(rect.left + rect.width / 2 - width / 2, viewportWidth - width - margin))
      let top = rect.top - height - margin
      if (top < margin) top = Math.min(rect.bottom + margin, viewportHeight - height - margin)
      top = Math.max(margin, top)
      layer.style.left = `${Math.round(left)}px`
      layer.style.top = `${Math.round(top)}px`
      if (!tipLayerBound && typeof win.addEventListener === 'function') {
        tipLayerBound = true
        // 面板一滚/一缩放，固定坐标就失效了：直接收起来，别留一个漂着的说明。
        win.addEventListener('scroll', hideTipLayer, true)
        win.addEventListener('resize', hideTipLayer)
      }
    }
