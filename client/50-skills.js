/* module: 50-skills */
    /**
     * 技能页：按 `/skills.tree` 渲染套件抽屉。
     *
     * 结构以服务端目录树为权威（`tree`）；服务端目录树缺 `tree` 时用平铺 `skills` 兜底成一层。
     * 展开状态只把「开着的」节点写进 localStorage['eng-suite-open']，默认全收起。
     * 详情与管理动作按节点类型分三种：独立技能 / 根技能（含子技能）/ 组节点（只有子技能）。
     */
    function Skills(props) {
      const skills = useLoad(useCallback(() => request('/skills'), []))
      const validation = useLoad(useCallback(() => request('/validate'), []))
      // 0.21.2 P1：技能详情要解释「会不会进会话目录」，读设置里的 skillCatalog / 上限。
      const settings = useLoad(useCallback(() => request('/settings'), []))
      useRefreshEvent(skills.reload)
      const [selected, setSelected] = useState(props && props.initialPath ? props.initialPath : null)
      const [intent, setIntent] = useState('')
      const [context, setContext] = useState('')
      const [notice, setNotice] = useState('')
      // 「忘记技能」两步确认：第一下只换文案，第二下才真的删（删除还带 expect=N）
      const [confirmForget, setConfirmForget] = useState('')
      // 套件树展开状态：默认全收起，只记开着的 path
      const [openMap, setOpenMap] = useState(() => readSuiteOpen())
      const [query, setQuery] = useState('')
      const [status, setStatus] = useState('')
      const [lifecycleFilter, setLifecycleFilter] = useState('')
      const rows = skills.data ? skills.data.skills || [] : (Array.isArray(props.seedSkills) ? props.seedSkills : [])
      // 0.51 B-11：来源三分计数由服务端算好（沉淀 / 导入 / 待固化），这里只负责展示。
      const catalog = skills.data && skills.data.catalog && typeof skills.data.catalog === 'object' ? skills.data.catalog : null
      const tree = useMemo(() => normalizeSkillTree(skills.data || (Array.isArray(props.seedSkills) ? { skills: props.seedSkills } : null)), [skills.data])
      // 设置（或测试注入）里的目录配置：只用于把「目录资格」说清楚，不在这里改设置。
      const engineConfig = (props.seedSettings && props.seedSettings.config && typeof props.seedSettings.config === 'object')
        ? props.seedSettings.config
        : (settings.data && settings.data.config && typeof settings.data.config === 'object' ? settings.data.config : {})
      const catalogEnabled = engineConfig.skillCatalog !== false
      const catalogMax = Number(engineConfig.catalogMaxSkills) || 5
      const catalogChars = Number(engineConfig.catalogDescriptionChars) || 300
      // 0.22.0 P2：技能侧到期复核（技能默认易腐，reviewAfter 一到期就 stale）。
      const [skillDueOpen, setSkillDueOpen] = useState(false)
      const dueSkillRows = rows.filter((row) => row && (row.reviewDue === true || lifecycleStateOf(row) === 'stale'))
      const dueSkillsChanged = () => { skills.reload(); if (typeof props.onChanged === 'function') props.onChanged() }
      const current = selected === null ? null : rowAtPath(rows, selected)
      const node = selected === null ? null : treeNodeAt(tree, selected) || (current === null ? null : {
        path: relativePathOf(current),
        name: current.name || relativePathOf(current),
        kind: current.kind === 'group' ? 'group' : 'skill',
        depth: Number(current.depth) || 0,
        skillCount: Number(current.skillCount) || 1,
        registeredCount: current.globalRegistered ? 1 : 0,
        children: [],
      })
      const pathOfCurrent = node === null ? '' : String(node.path || '')
      const kind = node !== null && node.kind === 'group' ? 'group' : 'skill'
      const skillCount = nodeSkillCountOf(node)
      const registeredCount = node === null ? 0 : Number(node.registeredCount) || 0
      const childCount = node === null ? 0 : nodeChildrenOf(node).length
      const isGroup = kind === 'group'
      const isChild = isGroup === false && node !== null && nodeDepthOf(node) > 0
      const isRootSkill = isGroup === false && node !== null && isChild === false && childCount > 0
      const isSimple = isGroup === false && isChild === false && isRootSkill === false
      const allRegistered = skillCount > 0 && registeredCount >= skillCount
      // 只渲染展开路径上的节点：默认收起时就是顶层节点
      const filtering = query.trim() !== '' || status !== '' || lifecycleFilter !== ''
      const visible = useMemo(() => {
        if (filtering) {
          const needle = query.trim().toLowerCase()
          return rows
            .filter((row) => {
              if (status !== '' && row.status !== status) return false
              if (lifecycleFilter !== '' && lifecycleStateOf(row) !== lifecycleFilter) return false
              if (needle === '') return true
              const haystack = [row.name, row.description, row.path, row.id, ...(Array.isArray(row.notes) ? row.notes : [])].join(' ').toLowerCase()
              return haystack.includes(needle)
            })
            .map((row) => ({ node: { path: row.path || row.id, name: row.name, kind: 'skill', depth: 0, skillCount: 1, registeredCount: row.globalRegistered ? 1 : 0, children: [] }, depth: 0 }))
        }
        const out = []
        const walk = (nodes, depth) => {
          for (const item of nodes) {
            if (item === null || item === undefined) continue
            out.push({ node: item, depth })
            if (openMap[item.path] === true) walk(nodeChildrenOf(item), depth + 1)
          }
        }
        walk(tree, 0)
        return out
      }, [tree, openMap, filtering, rows, query, status, lifecycleFilter])
      const toggleNode = (path) => {
        setOpenMap((previous) => {
          const next = { ...previous }
          if (next[path] === true) delete next[path]
          else next[path] = true
          writeSuiteOpen(next)
          return next
        })
      }
      // 标签 / 面包屑跳转：选中目标节点，并把它的所有祖先展开
      const jumpTo = (path) => {
        if (path === '' || treeNodeAt(tree, path) === null) return
        setSelected(path)
        setConfirmForget('')
        setOpenMap((previous) => {
          const next = { ...previous }
          for (const prefix of prefixPathsOf(path).slice(0, -1)) next[prefix] = true
          writeSuiteOpen(next)
          return next
        })
      }
      const act = async (fn) => {
        try {
          setNotice(await fn())
          await Promise.all([skills.reload(), validation.reload()])
          props.onChanged()
        } catch (caught) {
          setNotice(caught.message || String(caught))
        }
      }
      /** 子树动作：register / unregister / forget（带 expect）/ detach。 */
      const nodeAction = async (action, expect) => {
        const path = pathOfCurrent
        const leaf = lastSegmentOf(path)
        const body = { path, action }
        if (Number.isFinite(expect)) body.expect = Math.trunc(expect)
        try {
          const out = await request('/skill-node', { method: 'POST', body })
          const total = Number(out && out.total) || 0
          const failed = out && Array.isArray(out.failed) ? out.failed : []
          // forget 的成功数在 deleted 上（没有 ok 字段）；detach 用 moved；register/unregister 用 ok
          const done = out !== null && out !== undefined && out.ok !== undefined
            ? Number(out.ok) || 0
            : action === 'forget'
              ? (out && out.deleted === true ? total : Math.max(0, total - failed.length))
              : (out && out.moved === true ? 1 : 0)
          let message = `已执行 ${action}：成功 ${done}/${total}`
          if (action === 'register') message = `已注册 ${done}/${total} 个技能到全局`
          else if (action === 'unregister') message = `已取消注册 ${done}/${total} 个技能`
          else if (action === 'forget') message = `已删除 ${done} 个技能（共 ${total}）`
          else if (action === 'detach') message = `已移出套件：${(out && out.to) || leaf}（现在是顶层技能）`
          if (failed.length > 0) {
            const details = failed.slice(0, 3).map((item) => `${item.path || '?'}：${item.message || item.error || '未知原因'}`).join('；')
            message += `；失败 ${failed.length} 项：${details}${failed.length > 3 ? ' 等' : ''}`
            if (action === 'register') {
              const occupied = failed.some((item) => /occupied|占用|已存在|exists/iu.test(String(item.message || item.error || '')))
              message += occupied
                ? `。$DSH_HOME/skills/${leaf} 已被占用，未覆盖；请先取消注册或改名`
                : `。目标目录被占用时不会覆盖（$DSH_HOME/skills/${leaf}），可先取消注册或改名`
            }
          }
          setNotice(message)
          setConfirmForget('')
          if (action === 'forget' || action === 'detach') setSelected(null)
          await Promise.all([skills.reload(), validation.reload()])
          props.onChanged()
        } catch (caught) {
          setNotice(caught.message || String(caught))
          setConfirmForget('')
        }
      }
      // 管理动作单独一张卡，压在详情卡上面；按钮按节点类型分组（先于详情构造，保持「管理卡在上」的源码顺序）
      const actionsCard = node === null ? null : h('div', { className: 'eng-card eng-skill-actions' },
        isSimple && current !== null ? [
          ...(current.source === 'draft' ? [
            h(Button, {
              key: 'simple-draft-confirm',
              small: true,
              kind: 'primary',
              title: '确认这个自动沉淀候选：清掉待固化标记并提交目录',
              onClick: () => act(async () => {
                const out = await request('/skill-draft', { method: 'POST', body: { slug: current.id || pathOfCurrent, action: 'confirm' } })
                return out.action === 'confirmed' ? '已固化技能：' + out.slug : '候选状态未变（' + out.action + '）'
              }),
            }, '确认固化'),
            h(Button, {
              key: 'simple-draft-discard',
              small: true,
              kind: 'danger',
              title: '删除这个待固化候选目录；来源记忆与已有技能都不受影响',
              onClick: () => act(async () => {
                const out = await request('/skill-draft', { method: 'POST', body: { slug: current.id || pathOfCurrent, action: 'discard' } })
                setSelected(null)
                return '已丢弃候选：' + out.slug
              }),
            }, '丢弃候选'),
          ] : []),
          h(Button, {
            key: 'simple-register',
            small: true,
            kind: current.globalRegistered ? undefined : 'primary',
            title: current.globalRegistered
              ? '把链接从 DSH skills 目录里删掉，技能回到记忆图谱排序'
              : '链接进 DSH 的 skills 目录：之后由 DSH 当普通技能加载，记忆图谱不再排序它',
            onClick: () => act(async () => {
              const out = await request('/skill-global', { method: 'POST', body: { slug: current.id || pathOfCurrent, action: current.globalRegistered ? 'unregister' : 'register' } })
              return out.registered
                ? `已注册到全局：${out.targetDir}`
                : `已取消注册${out.removed ? '' : '（链接本来就不在了，已清理条目）'}`
            }),
          }, current.globalRegistered ? '取消注册' : '注册技能到全局'),
          h(Button, {
            key: 'simple-forget',
            small: true,
            kind: 'danger',
            title: confirmForget === pathOfCurrent ? '再点一次就删掉这个技能目录' : '从记忆图谱删除这个技能',
            onClick: () => {
              if (confirmForget !== pathOfCurrent) {
                setConfirmForget(pathOfCurrent)
                return
              }
              act(async () => {
                const out = await request('/skill-forget', { method: 'POST', body: { slug: current.id || pathOfCurrent } })
                setConfirmForget('')
                setSelected(null)
                return `已忘记技能：${out.slug}`
              })
            },
          }, confirmForget === pathOfCurrent ? '确认忘记' : '忘记技能'),
        ] : null,
        isRootSkill ? [
          h(Button, {
            key: 'root-register',
            small: true,
            kind: allRegistered ? undefined : 'primary',
            title: '对整个套件（根技能 + 全部子技能）注册到 DSH skills 目录',
            onClick: () => nodeAction(allRegistered ? 'unregister' : 'register'),
          }, allRegistered ? '取消注册（含子技能）' : '注册到全局（含子技能）'),
          h(Button, {
            key: 'root-forget',
            small: true,
            kind: 'danger',
            title: confirmForget === pathOfCurrent ? `再点一次会删除整棵子树（${skillCount} 个技能）` : '连同全部子技能从记忆图谱删除',
            onClick: () => {
              if (confirmForget !== pathOfCurrent) {
                setConfirmForget(pathOfCurrent)
                return
              }
              nodeAction('forget', skillCount)
            },
          }, confirmForget === pathOfCurrent ? `确认删除 ${skillCount} 个技能` : `忘记技能（含 ${Math.max(0, skillCount - 1)} 个子技能）`),
        ] : null,
        isChild ? [
          h(Button, {
            key: 'child-register',
            small: true,
            kind: allRegistered ? undefined : 'primary',
            title: '把这个子技能（含它自己的后代）注册到 DSH skills 目录',
            onClick: () => nodeAction(allRegistered ? 'unregister' : 'register'),
          }, allRegistered ? '取消注册' : '注册到全局'),
          h(Button, {
            key: 'child-forget',
            small: true,
            kind: 'danger',
            title: confirmForget === pathOfCurrent ? '再点一次就删掉这个技能（含后代）' : '从记忆图谱删除这个技能（含后代）',
            onClick: () => {
              if (confirmForget !== pathOfCurrent) {
                setConfirmForget(pathOfCurrent)
                return
              }
              nodeAction('forget', skillCount)
            },
          }, confirmForget === pathOfCurrent ? `确认删除 ${skillCount} 个技能` : '忘记技能'),
          h(Button, {
            key: 'child-detach',
            small: true,
            title: '把子技能移到顶层（技能不删，只解除套件关系）',
            onClick: () => nodeAction('detach'),
          }, '移出套件'),
        ] : null,
        isGroup ? [
          h(Button, {
            key: 'group-register',
            small: true,
            kind: allRegistered ? undefined : 'primary',
            title: `注册整套（${skillCount} 个技能）到 DSH skills 目录`,
            onClick: () => nodeAction(allRegistered ? 'unregister' : 'register'),
          }, allRegistered ? '取消整套' : `注册整套（${skillCount} 个技能）`),
          h(Button, {
            key: 'group-forget',
            small: true,
            kind: 'danger',
            title: confirmForget === pathOfCurrent ? `再点一次会删除整棵子树（${skillCount} 个技能）` : '删除整套（子技能一起删）',
            onClick: () => {
              if (confirmForget !== pathOfCurrent) {
                setConfirmForget(pathOfCurrent)
                return
              }
              nodeAction('forget', skillCount)
            },
          }, confirmForget === pathOfCurrent ? `确认删除 ${skillCount} 个技能` : `忘记整套（${skillCount} 个技能）`),
        ] : null)
      const crumb = pathSegmentsOf(pathOfCurrent).length > 1
        ? h('div', { className: 'eng-crumb' }, pathSegmentsOf(pathOfCurrent).map((segment, index, segments) => {
          const target = segments.slice(0, index + 1).join('/')
          const isLast = index === segments.length - 1
          const clickable = isLast === false && treeNodeAt(tree, target) !== null
          return h('span', { key: target, style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
            index > 0 ? h('span', { className: 'eng-crumb-sep' }, '/') : null,
            clickable ? h('button', { type: 'button', onClick: () => jumpTo(target) }, segment) : h('span', { 'data-current': isLast ? 'true' : 'false' }, segment))
        }))
        : null
      const currentReviewState = current === null ? 'active' : lifecycleStateOf(current)
      const detail = node === null
        ? h('div', { className: 'eng-card eng-detail-card' }, h(Empty, null, '选一个技能看正文'))
        : h('div', { className: 'eng-card eng-detail-card' },
          h('div', { className: 'eng-detail' },
            crumb,
            h('h3', { className: 'eng-detail-title' }, node.name || pathOfCurrent),
            isGroup
              ? h('div', null,
                h('div', { className: 'eng-muted', style: { marginBottom: 8 } }, `组节点：${skillCount} 个技能${registeredCount > 0 ? ` · 已注册 ${registeredCount}/${skillCount}` : ''}`),
                h('div', { className: 'eng-muted', style: { marginBottom: 8, fontSize: 12 } }, '这个目录只用于收纳，没有 SKILL.md；注册 / 取消注册 / 忘记都会作用于整棵子树。'))
              : h('div', null,
                h('div', { className: 'eng-muted', style: { marginBottom: 8 } }, current === null ? '（读取中…）' : (current.description || '—')),
                current === null ? null : h('div', { className: 'eng-muted', style: { marginBottom: 8, fontSize: 12 } },
                  h(LifecycleBadge, { state: lifecycleStateOf(current) }),
                  `时效：${VOLATILITY_LABELS[current.volatility] || current.volatility || '易腐'}`,
                  current.freshness === undefined ? '' : ` · 新鲜度 ${fmtNumber(current.freshness)}`,
                  current.lastVerifiedAt ? ` · 最后验证 ${fmtTime(current.lastVerifiedAt)}` : ' · 未登记验证时间',
                  current.reviewAfter ? ` · 建议复核 ${fmtTime(current.reviewAfter)}${current.reviewDue ? '（已到期）' : ''}` : '',
                  current.reviewNote ? ` · 复核结论：${current.reviewNote}` : ''),
                // 0.21.2 P1：运行时（召回即用）与召回资格——让「模型到底拿到了什么」可核对。
                current !== null && current.runtime
                  ? h('div', { className: 'eng-card', style: { padding: 12, marginBottom: 10 } },
                    h('div', { className: 'eng-label', style: { marginBottom: 6 } }, '运行时（召回时随正文交给模型）'),
                    h('div', { className: 'eng-path-row' },
                      h('span', { className: 'eng-mono', style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: current.runtime.skillFile || current.runtime.dir }, current.runtime.dir),
                      h(Button, { small: true, onClick: () => copyToClipboard(current.runtime.dir, '技能目录') }, '复制目录')),
                    (Array.isArray(current.runtime.scripts) ? current.runtime.scripts : []).map((script) => h('div', { key: script.path || script.abs, className: 'eng-path-row', style: { marginTop: 4 } },
                      h('span', { className: 'eng-mono', style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: script.run || script.path }, script.run || script.path),
                      script.run ? h(Button, { small: true, onClick: () => copyToClipboard(script.run, '命令') }, '复制命令') : null)),
                    Array.isArray(current.runtime.references) && current.runtime.references.length > 0
                      ? h('div', { className: 'eng-muted', style: { marginTop: 6, fontSize: 12 } }, `附件：${current.runtime.references.map((item) => item.path).join('、')}`)
                      : null,
                    current.runtime.usage ? h('div', { className: 'eng-muted', style: { marginTop: 6, fontSize: 12 } }, current.runtime.usage) : null)
                  : (current !== null ? h('div', { className: 'eng-muted', style: { marginBottom: 10, fontSize: 12 } }, '运行时：未登记（老 skill.json，或示例数据里没有真实目录）') : null),
                current !== null
                  ? h('div', { className: 'eng-muted', style: { marginBottom: 10, fontSize: 12 } },
                    `召回状态：正文 ${current.bodyHash ? String(current.bodyHash).slice(0, 16) : '未计算'} · 目录资格 ${catalogEnabled ? `有（上限 ${catalogMax} 条、按名称排序、描述截断 ${catalogChars} 字）` : '无（会话技能目录已关）'}`,
                    current.bodyHash ? h(Button, { small: true, onClick: () => copyToClipboard(current.bodyHash, '正文 hash') }, '复制 hash') : null,
                    catalogEnabled ? h(Button, { small: true, onClick: () => copyToClipboard(current.id || pathOfCurrent, '技能名') }, '复制技能名') : null)
                  : null,
                current !== null ? (() => {
                  const progress = skillProgressOf(current)
                  return h('div', { className: 'eng-muted', style: { marginBottom: 10, fontSize: 12 } },
                    `固化进度：uses ${progress.uses} · helped ${progress.helped} · hurt ${progress.hurt} · ${progress.hint}`)
                })() : null,
                isRootSkill
                  ? h('div', { className: 'eng-muted', style: { marginBottom: 8, fontSize: 12 } }, `套件：${Math.max(0, skillCount - 1)} 个子技能 · 已注册 ${registeredCount}/${skillCount}`)
                  : null,
                isChild
                  ? h('div', { className: 'eng-muted', style: { marginBottom: 8, fontSize: 12 } }, `套件：${rootNameOf(pathOfCurrent)} · 路径 ${pathOfCurrent}`)
                  : null,
                current !== null && Number(current.packageFiles) > 0
                  ? h('div', { className: 'eng-muted', style: { marginBottom: 8, fontSize: 12 } },
                    `整包：${current.packageFiles} 个文件 / ${fmtBytes(current.packageBytes)}${Array.isArray(current.packageDirs) && current.packageDirs.length > 0 ? ` · ${current.packageDirs.join('、')}` : ''}（导入时随 SKILL.md 一起复制）`)
                  : null,
                current === null ? null : h(SkillMetaEditor, { key: current.id || pathOfCurrent, row: current, onSaved: async (message) => { await skills.reload(); props.onChanged(); setNotice(message) } }),
                current === null ? null : h('div', { className: 'eng-actions', style: { marginBottom: 10, flexWrap: 'wrap' } },
                  h(Button, { small: true, onClick: () => act(async () => { await request('/skill-feedback', { method: 'POST', body: { slug: current.id || pathOfCurrent, result: 'helped' } }); return '已记「有帮助」' }) }, '有帮助'),
                  h(Button, { small: true, onClick: () => act(async () => { await request('/skill-feedback', { method: 'POST', body: { slug: current.id || pathOfCurrent, result: 'hurt' } }); return '已记「没帮上」' }) }, '没帮上'),
                  h(Button, { small: true, onClick: () => act(async () => { await request('/skill-feedback', { method: 'POST', body: { slug: current.id || pathOfCurrent, result: 'neutral' } }); return '已记「中性」' }) }, '中性'),
                  currentReviewState !== 'retired' ? h(Button, { small: true, title: '刷新最后验证时间与建议复核时间，清掉待复核标记', onClick: () => act(async () => { await request('/review', { method: 'POST', body: { id: `skill:${current.id || pathOfCurrent}`, action: 'verify', note: '控制台确认仍有效' } }); return '已确认技能仍有效' }) }, '确认仍有效') : null,
                  currentReviewState === 'active' ? h(Button, { small: true, onClick: () => act(async () => { await request('/review', { method: 'POST', body: { id: `skill:${current.id || pathOfCurrent}`, action: 'stale', reason: 'manual' } }); return '已标为待复核（不删除）' }) }, '标待复核') : null,
                  currentReviewState !== 'retired' ? h(Button, { small: true, onClick: () => act(async () => { await request('/review', { method: 'POST', body: { id: `skill:${current.id || pathOfCurrent}`, action: 'retire', note: '控制台退休' } }); return '已退休（正文保留，可恢复）' }) }, '退休') : null,
                  currentReviewState !== 'active' ? h(Button, { small: true, onClick: () => act(async () => { await request('/review', { method: 'POST', body: { id: `skill:${current.id || pathOfCurrent}`, action: 'revive', note: '控制台恢复使用' } }); return '已恢复技能' }) }, '恢复') : null),
                h('div', { className: 'eng-muted', style: { marginBottom: 10, fontSize: 12 } }, isRootSkill || isChild
                  ? (allRegistered
                    ? `已全部注册到全局（${registeredCount}/${skillCount}）：DSH 会把它们当普通技能加载，记忆图谱不再排序/召回。`
                    : `套件内已注册 ${registeredCount}/${skillCount} 个技能；注册 / 取消注册在管理卡里按子树执行。`)
                  : (current !== null && current.globalRegistered
                    ? `已注册到全局（${current.globalPath || 'DSH skills 目录'}）：DSH 会把它当真实技能加载，记忆图谱不再排序/召回它；点「取消注册」回到记忆图谱管理。`
                    : '还没注册到全局：它归记忆图谱自己管，召回时按需以技能形态交给模型；要当普通技能用就点「注册技能到全局」。')),
                // 0.21.0 P2：两条路互斥，别让人以为注册后还能享受记忆图谱的复用回执/排序。
                isGroup
                  ? null
                  : h('div', { className: 'eng-muted', style: { marginBottom: 10, fontSize: 12 } },
                    '注册到全局与记忆图谱召回二选一：注册到全局＝交给 DSH 当普通技能加载，记忆图谱就不再排序 / 召回 / 发复用回执；留在记忆图谱＝由 engram_recall 按需把正文交给模型（首给全文、再命中给短回执、压缩后重取）。两边同时要，只会得到两份正文、两套口径。'),
                current !== null && Array.isArray(current.files) && current.files.length > 0
                  ? h('div', { style: { marginBottom: 10 } }, h('div', { className: 'eng-label', style: { marginBottom: 4 } }, '脚本附件'), current.files.map((file) => h('div', { key: file, className: 'eng-mono eng-muted' }, file)))
                  : null,
                h('pre', { className: 'eng-pre' }, current === null ? '（组节点没有正文）' : (current.body || '（空）')))))
      return h('div', { className: 'eng-fill' },
        skills.error ? h(Banner, { bad: true }, skills.error) : null,
        notice ? h(Banner, null, notice) : null,
        h('div', { className: 'eng-toolbar' },
          h('input', { className: 'eng-input', placeholder: '搜技能名 / 描述 / 路径…', value: query, onChange: (event) => setQuery(event.target.value) }),
          h('select', { className: 'eng-select', style: { width: 130 }, value: status, onChange: (event) => setStatus(event.target.value) },
            h('option', { value: '' }, '全部状态'),
            ['solid', 'trial', 'risky', 'blocked', 'new'].map((key) => h('option', { key, value: key }, SKILL_STATES[key] ? SKILL_STATES[key][0] : key))),
          h('select', { className: 'eng-select', style: { width: 128 }, value: lifecycleFilter, onChange: (event) => setLifecycleFilter(event.target.value), title: '按生命周期筛选技能：技能默认易腐，复核到期会变成待复核' },
            h('option', { value: '' }, '全部生命周期'),
            h('option', { value: 'active' }, '有效'),
            h('option', { value: 'stale' }, '待复核'),
            h('option', { value: 'retired' }, '已退休')),
          h('span', { className: 'eng-muted' }, filtering
            ? `${visible.length} 个匹配`
            : catalog !== null
              ? `沉淀 ${catalog.derived} / 导入 ${catalog.imported}${Number(catalog.drafts) > 0 ? ` / 待固化 ${catalog.drafts}` : ''}（共 ${rows.length}）`
              : `共 ${rows.length} 个技能`),
          h(Button, { small: true, onClick: () => setSkillDueOpen((open) => !open) }, `到期复核 ${dueSkillRows.length}`)),
        skillDueOpen ? h('div', { className: 'eng-card', style: { padding: 12, marginBottom: 10 } },
          h('div', { className: 'eng-section-head' },
            h('h3', { className: 'eng-section-title' }, `到期复核（${dueSkillRows.length}）`),
            h('span', { className: 'eng-muted' }, '技能默认易腐：确认或标待复核都不会删正文。')),
          h(ReviewDuePanel, { rows: dueSkillRows, kind: '技能', idOf: (row) => `skill:${row.id || row.path}`, onChanged: dueSkillsChanged })) : null,
        h('div', { className: 'eng-split', 'data-open': node === null ? 'false' : 'true' },
          h('div', { className: 'eng-card' },
            visible.length === 0 ? (skills.loading ? h(Skeleton, { rows: 5 }) : skills.error ? h(ErrorState, { message: skills.error, onRetry: skills.reload }) : h(Empty, null, '还没有固化技能：至少 3 条同源记忆（含正负对照）后沉淀')) : visible.map(({ node: item, depth }) => {
              const row = rowAtPath(rows, item.path)
              const itemKind = item.kind === 'group' ? 'group' : 'skill'
              const itemCount = nodeSkillCountOf(item)
              const itemRegistered = Number(item.registeredCount) || 0
              const children = nodeChildrenOf(item)
              const isOpen = openMap[item.path] === true
              const itemIsChild = itemKind === 'skill' && nodeDepthOf(item) > 0
              const itemIsRoot = itemKind === 'skill' && itemIsChild === false && children.length > 0
              const [label, tone] = row === null ? ['待验证', 'muted'] : skillStateOf(row.status)
              const suiteTarget = itemIsChild ? suitePathOf(tree, item.path) : ''
              return h('div', {
                key: item.path,
                className: 'eng-skill-row eng-tree-row',
                'data-on': selected === item.path ? 'true' : 'false',
                tabIndex: 0,
                style: { paddingLeft: 8 + depth * 18 },
                onClick: () => { setSelected(item.path); setConfirmForget('') },
                onKeyDown: (event) => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setSelected(item.path); setConfirmForget('') } },
              },
                children.length > 0
                  ? h('button', {
                    type: 'button',
                    className: 'eng-tree-toggle',
                    title: isOpen ? '收起子技能' : '展开子技能',
                    'aria-label': isOpen ? '收起子技能' : '展开子技能',
                    'aria-expanded': isOpen ? 'true' : 'false',
                    onClick: (event) => { event.stopPropagation(); toggleNode(item.path) },
                  }, isOpen ? '▾' : '▸')
                  : h('span', { className: 'eng-tree-toggle', 'aria-hidden': 'true' }, ''),
                h('div', { style: { flex: 1, minWidth: 0 } },
                  h('div', { className: 'eng-skill-name', title: row !== null ? (row.description || row.name) : item.path },
                    item.name || lastSegmentOf(item.path),
                    itemKind === 'group'
                      ? h('span', { className: 'eng-suite-tag', 'data-static': 'true' }, `${itemCount} 个技能`)
                      : null,
                    itemIsRoot
                      ? h('button', { type: 'button', className: 'eng-suite-tag', title: isOpen ? '收起子技能' : '展开子技能', onClick: (event) => { event.stopPropagation(); toggleNode(item.path) } }, `套件 · ${Math.max(0, itemCount - 1)} 个子技能`)
                      : null,
                    suiteTarget !== ''
                      ? h('button', { type: 'button', className: 'eng-suite-tag', title: '跳到所属套件', onClick: (event) => { event.stopPropagation(); jumpTo(suiteTarget) } }, `套件：${rootNameOf(item.path)}`)
                      : null),
                  h('div', { className: 'eng-actions', style: { marginTop: 6 } },
                    itemKind === 'skill' && row !== null ? h(Badge, { tone }, label) : null,
                    itemKind === 'skill' && row !== null ? h(LifecycleBadge, { state: lifecycleStateOf(row) }) : null,
                    itemKind === 'skill' && row !== null ? h(VolatilityBadge, { volatility: row.volatility }) : null,
                    itemKind === 'skill'
                      ? h('span', { className: 'eng-muted' }, `uses ${row !== null ? row.uses || 0 : 0} · helped ${row !== null ? row.helped || 0 : 0} · hurt ${row !== null ? row.hurt || 0 : 0}${row !== null && Number(row.inferredUses || 0) > 0 ? ` · 推断 ${row.inferredUses}` : ''}`)
                      : h('span', { className: 'eng-muted' }, `已注册 ${itemRegistered}/${itemCount}`),
                    row !== null && row.globalRegistered ? h(Badge, { tone: 'brand' }, '全局') : null,
                    row !== null && row.source === 'draft'
                      ? h(Badge, { tone: 'warn' }, '待固化')
                      : row !== null && row.pendingCommit ? h(Badge, { tone: 'warn' }, '待补提交') : null,
                    itemKind === 'skill'
                      ? h('span', { className: 'eng-muted' }, `文件 ${row !== null ? row.packageFiles || (Array.isArray(row.files) ? row.files.length : 0) : 0}`)
                      : null)),
                h('span', { className: 'eng-mono', style: { flex: '0 0 auto' } }, item.path))
            })),
          h('div', { className: 'eng-stack' },
            h('div', { className: 'eng-card', style: { padding: 15 } },
              h('h3', { className: 'eng-section-title', style: { marginBottom: 8 } }, '沉淀技能'),
              h(Field, { label: '沉淀意图' }, h('input', { className: 'eng-input', value: intent, onChange: (event) => setIntent(event.target.value), placeholder: '例如：给 PPT 插页' })),
              h(Field, { label: '标签（逗号分隔，可选）' }, h('input', { className: 'eng-input', value: context, onChange: (event) => setContext(event.target.value) })),
              h(Button, { kind: 'primary', disabled: intent.trim() === '', onClick: () => act(async () => { const out = await request('/consolidate', { method: 'POST', body: { intent, context: context.trim() === '' ? [] : context.split(/[,，]/).map((item) => item.trim()).filter(Boolean) } }); return `沉淀完成：${out.action}${out.slug ? `（${out.slug}）` : ''}` }) }, '沉淀')),
            h('div', { className: 'eng-card', style: { padding: 15 } },
              h('h3', { className: 'eng-section-title', style: { marginBottom: 8 } }, '技能校验'),
              validation.data && validation.data.problems && validation.data.problems.length > 0
                ? validation.data.problems.map((item) => h('div', { key: item.slug, className: 'eng-muted', style: { marginBottom: 6 } }, `${item.slug}：${item.problems.join('；')}`))
                : h('div', { className: 'eng-muted' }, '全部健康')),
            actionsCard,
            detail)))
    }

    /**
     * 在拖进来的文件夹里收集所有 SKILL.md（浏览器只有 FileSystemEntry，没有路径）。
     * 每项带 `fullPath`，用来还原 `<根目录>/<子目录>/SKILL.md` 的套件层级。
     * 深度限制 8 层、最多 60 个，避免用户把整个盘拖进来卡死。
     */
    async function collectSkillEntries(entry, depth, out) {
      if (entry === null || entry === undefined || depth > 8 || out.length >= 60) return
      if (entry.isFile) {
        const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)))
        if (file && /^skill\.md$/iu.test(file.name)) out.push({ file, fullPath: String(entry.fullPath || '') })
        return
      }
      if (!entry.isDirectory) return
      const reader = entry.createReader()
      const readBatch = () => new Promise((resolve) => reader.readEntries(resolve, () => resolve([])))
      let batch = await readBatch()
      while (batch.length > 0 && out.length < 60) {
        for (const child of batch) {
          await collectSkillEntries(child, depth + 1, out)
          if (out.length >= 60) break
        }
        batch = await readBatch()
      }
    }

    /**
     * 「添加技能」：把外部技能拖进来 / 选文件夹 / 选 SKILL.md 导入。
     *
     * 安装位置是固定的（记忆图谱 `.exp/skills/<slug>/`），所以不再让用户填路径——
     * 路径框除了制造「填了也没用」的误会没有别的用。浏览器读不到任意路径，
     * 只能读用户亲手选/拖的文件，因此入口做成拖拽区 + 两个选择器。
     *
     * 分类 / 标签 / 排序由宿主开一个**临时模型会话**算，这会真实产生一次模型调用；
     * 宿主没有模型服务时退回本地关键词归类，界面上必须如实说明是哪一种。
     */
    /**
     * 推送时发现远端有本机没有的提交：三种处置交给用户决定。
     * 复用 eng-modal 那套样式，不新造弹窗皮肤。
     */
    function PushConflictDialog(props) {
      const modalRef = useRef(null)
      useModalFocus(modalRef, props.onClose, true)
      const conflict = props.conflict || {}
      const ahead = Number(conflict.remoteAhead) > 0 ? Number(conflict.remoteAhead) : 1
      return h('div', { className: 'eng-modal-mask', role: 'dialog', 'aria-modal': 'true', 'aria-label': '推送前确认' },
        h('div', { className: 'eng-modal', ref: modalRef, style: { width: 'min(520px, 100%)' } },
          h('h3', { className: 'eng-modal-title' }, '远端有本机没有的提交'),
          h('div', { className: 'eng-muted', style: { lineHeight: 1.8, marginTop: 6 } },
            `这个仓库比本机多 ${ahead} 个提交（分支 ${conflict.branch || '—'}）。要继续推送，先选一种处置：`),
          h('ul', { className: 'eng-req', style: { marginTop: 10 } },
            h('li', null, h('b', null, '覆盖远端'), '：用本机内容强推。覆盖前会把远端先前的 HEAD 存进本地的 refs/engram/overwritten/*，需要时能捞回来。'),
            h('li', null, h('b', null, '换远端仓库'), '：不动这个仓库，改成推到另一个仓库。'),
            h('li', null, h('b', null, '另建分支'), '：推到新分支上，原分支保持原样；之后的备份默认走新分支。')),
          h('div', { className: 'eng-modal-actions', style: { flexWrap: 'wrap' } },
            h(Button, { small: true, onClick: props.onClose }, '取消'),
            h(Button, { small: true, disabled: props.busy, onClick: props.onNewBranch }, '另建分支'),
            h(Button, { small: true, disabled: props.busy, onClick: props.onSwitchRepo }, '换远端仓库'),
            h(Button, { small: true, kind: 'primary', disabled: props.busy, onClick: props.onOverwrite }, '覆盖远端'))))
    }

    function ImportSkillDialog(props) {
      const [content, setContent] = useState('')
      const [fileName, setFileName] = useState('')
      const [dragging, setDragging] = useState(false)
      const [showAdvanced, setShowAdvanced] = useState(false)
      const [sourcePath, setSourcePath] = useState('')
      const [categoriesDraft, setCategoriesDraft] = useState('')
      const [notesDraft, setNotesDraft] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [result, setResult] = useState(null)
      const fileInputRef = useRef(null)
      const dirInputRef = useRef(null)
      const modalRef = useRef(null)
      // 浏览器选文件夹时一次可能读到多个 SKILL.md（套件），先攒起来再一次性提交
      const [contentsDraft, setContentsDraft] = useState([])
      // 套件的根目录名（来自 webkitRelativePath / 拖拽目录名）与可改的套件名
      const [suiteRoot, setSuiteRoot] = useState('')
      const [suiteName, setSuiteName] = useState('')
      // 套件批量导入进度：{ total, done, current }；非空时弹窗整体切成进度条视图
      const [progress, setProgress] = useState(null)
      useModalFocus(modalRef, props.onClose, progress === null)
      const canSubmit = busy === false && (sourcePath.trim() !== '' || content.trim() !== '' || contentsDraft.length > 0)
      // 从 SKILL.md frontmatter 取名字，用于进度条显示
      const nameOfSkill = (text) => {
        const matched = /^---[\s\S]*?\nname:\s*(.+)$/mu.exec(String(text || ""))
        return matched === null ? '未命名技能' : matched[1].trim().replace(/^['"]|['"]$/gu, '')
      }
      const readTextOf = async (file) => {
        try {
          const text = await file.text()
          return String(text || '').trim() === '' ? '' : text
        } catch {
          return ''
        }
      }
      /** webkitRelativePath：`套件/子技能/SKILL.md` → { root:'套件', relPath:'子技能' }。 */
      const relPartsOf = (relative) => {
        const segments = String(relative || '').split(/[\\/]/u).filter((segment) => segment !== '')
        if (segments.length <= 1) return { root: '', relPath: '' }
        return { root: segments[0], relPath: segments.slice(1, -1).join('/') }
      }
      /** 套件草稿：根目录名只认首次出现的那个；套件名可被输入框改掉。 */
      const applySuiteDraft = (items) => {
        const roots = Array.from(new Set(items.map((item) => item.root).filter((root) => root !== '')))
        setContentsDraft(items)
        setSuiteRoot(roots.length === 1 ? roots[0] : '')
        setSuiteName(roots.length === 1 ? roots[0] : '')
        setContent('')
        setSourcePath('')
        setFileName(`${items.length} 个技能（套件）`)
        setError('')
      }
      const draftFromFiles = async (skillDocs) => {
        const items = []
        for (const file of skillDocs.slice(0, 30)) {
          const text = await readTextOf(file)
          if (text === '') continue
          const located = relPartsOf(file.webkitRelativePath)
          items.push({ name: nameOfSkill(text), text, root: located.root, relPath: located.relPath })
        }
        return items
      }
      const suiteRootForItem = (item) => {
        if (item === null || item === undefined || item.root === '') return ''
        // 单根时允许用输入框改名；多根（一次拖多个文件夹）时各用各的根名，避免被合并
        if (suiteName.trim() !== '' && suiteRoot !== '') return suiteName.trim()
        return item.root
      }
      const pathForItem = (item) => {
        const root = suiteRootForItem(item)
        if (root === '') return ''
        return item.relPath === '' ? root : `${root}/${item.relPath}`
      }
      const takeFile = async (file) => {
        if (file === null || file === undefined) return
        const name = String(file.name || '')
        if (/\.zip$/iu.test(name)) {
          setError('浏览器里解不开 zip：解压后选「技能文件夹」，或直接选里面的 SKILL.md')
          return
        }
        if (!/\.md$/iu.test(name)) {
          setError(`只认 SKILL.md / .md，收到的是：${name}`)
          return
        }
        try {
          const text = await file.text()
          if (String(text || '').trim() === '') {
            setError('这个文件是空的')
            return
          }
          setContent(text)
          setFileName(name)
          setSourcePath('')
          setContentsDraft([])
          setSuiteRoot('')
          setSuiteName('')
          setError('')
        } catch (caught) {
          setError(`读取失败：${caught && caught.message ? caught.message : String(caught)}`)
        }
      }
      /** 从拖放里尽量抠出本地绝对路径：宿主拦截了 File 对象时，uri-list / text 里往往还留着 file:// 路径。 */
      const droppedPathOf = (event) => {
        const dt = event && event.dataTransfer
        if (!dt || typeof dt.getData !== 'function') return ''
        let raw = ''
        try {
          raw = dt.getData('text/uri-list') || dt.getData('text/plain') || ''
        } catch {
          raw = ''
        }
        const first = String(raw || '').split(/\r?\n/u).map((line) => line.trim()).find((line) => line !== '') || ''
        if (/^file:\/\//iu.test(first)) {
          try {
            return decodeURIComponent(first.replace(/^file:\/\/\/?/iu, ''))
          } catch {
            return ''
          }
        }
        return /^[A-Za-z]:[\\/]/u.test(first) ? first : ''
      }
      const onDrop = async (event) => {
        event.preventDefault()
        setDragging(false)
        // 1) 能拿到路径就先填路径：服务端直读最稳，不依赖宿主是否肯给 File
        const droppedPath = droppedPathOf(event)
        if (droppedPath !== '') {
          setSourcePath(droppedPath)
          setContent('')
          setFileName('')
          setContentsDraft([])
          setSuiteRoot('')
          setSuiteName('')
          setError('')
          return
        }
        const items = (event.dataTransfer && event.dataTransfer.items) || []
        const files = []
        const dirs = []
        for (const item of items) {
          if (item === null || item.kind !== 'file') continue
          const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
          if (entry !== null && entry !== undefined && entry.isDirectory) {
            dirs.push({ entry, name: String(entry.name || '') })
            continue
          }
          const file = item.getAsFile()
          if (file !== null) files.push(file)
        }
        // 拖进来的是文件夹：沿 FileSystemEntry 收集所有 SKILL.md，按目录层级还原套件
        if (dirs.length > 0) {
          const collected = []
          for (const dir of dirs) {
            const found = []
            await collectSkillEntries(dir.entry, 0, found)
            for (const one of found) {
              const text = await readTextOf(one.file)
              if (text === '') continue
              const segments = String(one.fullPath || '').split('/').filter((segment) => segment !== '')
              // fullPath 形如 /套件/子技能/SKILL.md：去掉根目录名与文件名
              const relPath = segments.slice(1, -1).join('/')
              collected.push({ name: nameOfSkill(text), text, root: dir.name, relPath })
            }
          }
          if (collected.length > 1) {
            applySuiteDraft(collected)
            return
          }
          if (collected.length === 1) {
            setContent(collected[0].text)
            setFileName('SKILL.md')
            setSourcePath('')
            setContentsDraft([])
            setSuiteRoot('')
            setSuiteName('')
            setError('')
            return
          }
        }
        // 2) items 为空时退回 dataTransfer.files
        const fallback = Array.from((event.dataTransfer && event.dataTransfer.files) || [])
        const all = files.length > 0 ? files : fallback
        const picked = all.find((file) => /^skill\.md$/iu.test(file.name)) || all.find((file) => /\.md$/iu.test(file.name)) || all[0]
        if (picked === undefined) setError('没读到文件：在下面「来源路径」粘上绝对路径也能导入（服务端直接读）')
        else await takeFile(picked)
      }
      const onPicked = async (event) => {
        const list = Array.from((event.target && event.target.files) || [])
        if (event.target) event.target.value = ''
        if (list.length === 0) return
        // 文件夹里可能是一个技能（1 个 SKILL.md），也可能是套件（多个子目录各带 SKILL.md）
        const skillDocs = list.filter((file) => /^skill\.md$/iu.test(file.name))
        if (skillDocs.length > 1) {
          const items = await draftFromFiles(skillDocs)
          if (items.length > 1) {
            applySuiteDraft(items)
            return
          }
        }
        setContentsDraft([])
        setSuiteRoot('')
        setSuiteName('')
        const picked = skillDocs[0] || list.find((file) => /\.md$/iu.test(file.name)) || list[0]
        if (picked !== undefined) await takeFile(picked)
      }
      const submit = async () => {
        setBusy(true)
        setError('')
        setResult(null)
        const splitList = (text) => String(text || '').split(/[,，\n]/u).map((item) => item.trim()).filter((item) => item !== '')
        const categories = splitList(categoriesDraft)
        const notes = splitList(notesDraft)
        const batch = sourcePath.trim() === '' && contentsDraft.length > 1 ? contentsDraft : null
        try {
          if (batch !== null) {
          const agg = { suite: true, count: 0, items: [] }
          const rows = batch.map((item) => ({ name: item.name, path: pathForItem(item), state: "waiting", category: "", tags: [], error: "", model: "", classifier: "", note: "", skipped: 0 }))
          // 逐个导入：进度条前进一格，同时把该技能的分类结论写进下面的列表
          for (let index = 0; index < batch.length; index += 1) {
            rows[index].state = "running"
            setProgress({ total: batch.length, done: index, current: rows[index].name, rows: rows.map((row) => ({ ...row })) })
            try {
              const rootNameForItem = suiteRootForItem(batch[index])
              // 同时带两种形状：顶层 content+suiteRoot+relPath（接口契约），以及内核当前消费的
              // contents:[{text,suiteRoot,relPath}]——两边谁先落地都能按目录结构写入。
              const one = await request('/skills/import', { method: 'POST', body: { content: batch[index].text, categories, notes, suiteRoot: rootNameForItem === '' ? undefined : rootNameForItem, relPath: rootNameForItem === '' ? undefined : batch[index].relPath, contents: rootNameForItem === '' ? undefined : [{ text: batch[index].text, suiteRoot: rootNameForItem, relPath: batch[index].relPath }] } })
              const item = (one.items || [])[0] || {}
              rows[index].state = "done"
              rows[index].category = String(item.category || "")
              rows[index].tags = Array.isArray(item.tags) ? item.tags.slice(0, 3) : []
              rows[index].model = String(item.model || "")
              rows[index].classifier = String(item.classifier || "")
              rows[index].note = String(item.note || "")
              rows[index].skipped = item.package ? Number(item.package.skipped) || 0 : 0
              agg.count += Number(one.count) || 1
              agg.items.push(...(one.items || []))
            } catch (caught) {
              rows[index].state = "failed"
              rows[index].error = caught.message || String(caught)
              agg.items.push({ action: 'failed', name: rows[index].name, path: rows[index].path, error: rows[index].error })
            }
            setProgress({ total: batch.length, done: index + 1, current: index + 1 < batch.length ? rows[index + 1].name : "", rows: rows.map((row) => ({ ...row })) })
          }            setProgress(null)
            setResult(agg)
            props.onImported(agg)
            return
          }
          const body = sourcePath.trim() !== '' ? { path: sourcePath.trim() } : { content }
          body.categories = categories
          body.notes = notes
          const out = await request('/skills/import', { method: 'POST', body })
          setResult(out)
          props.onImported(out)
        } catch (caught) {
          setError(caught.message || String(caught))
        } finally {
          setBusy(false)
        }
      }

      // 批量导入时：表单换成「进度条 + 逐行状态 + 临时会话」——分类用的那个会话流式显示
      if (progress !== null) {
        const percent = Math.round((progress.done / Math.max(1, progress.total)) * 100)
        const rows = progress.rows || []
        const model = (rows.find((row) => row.model !== '') || {}).model || '分类会话'
        const stateLabel = (state) => state === 'done' ? '已导入' : state === 'failed' ? '失败' : state === 'running' ? '导入中' : '等待'
        const messages = [{ role: 'system', text: `临时会话已启动 · ${model} · 共 ${progress.total} 个技能` }]
        for (const row of rows) {
          if (row.state === 'waiting') continue
          messages.push({ role: 'user', text: `分类：${row.name}${row.path ? `（${row.path}）` : ''}` })
          if (row.state === 'failed') messages.push({ role: 'assistant', text: `失败：${row.error}`, bad: true })
          else if (row.state === 'done') messages.push({ role: 'assistant', text: `${row.category === '' ? '未分类' : row.category}${row.tags.length > 0 ? ' · ' + row.tags.join(' / ') : ''}${row.classifier === 'local' ? '（本地关键词兜底）' : ''}${row.skipped > 0 ? ` · 跳过 ${row.skipped} 个文件` : ''}` })
          else messages.push({ role: 'assistant', text: '处理中…' })
        }
        return h('div', { className: 'eng-modal-mask', role: 'dialog', 'aria-modal': 'true', 'aria-label': '正在导入技能' },
          h('div', { className: 'eng-modal', ref: modalRef },
            h('h3', { className: 'eng-modal-title' }, '正在导入技能'),
            h('div', { className: 'eng-progress-text' }, progress.current === '' ? `已完成 ${progress.done}/${progress.total}` : `正在导入 ${Math.min(progress.done + 1, progress.total)}/${progress.total}：${progress.current}`),
            h('div', { className: 'eng-progress-track' }, h('div', { className: 'eng-progress-bar', style: { width: `${percent}%` } })),
            h('div', { className: 'eng-progress-list' }, rows.map((row, index) => h('div', { className: 'eng-progress-item', 'data-state': row.state, key: index },
              h('span', { className: 'eng-progress-dot' }),
              h('span', { className: 'eng-progress-name', title: row.path || row.name }, row.path || row.name),
              h('span', { className: 'eng-progress-state' }, stateLabel(row.state)),
              row.classifier === '' ? null : h('span', { className: 'eng-progress-tag eng-progress-tag-soft', title: row.note || '' }, row.classifier === 'session' ? '模型会话' : row.classifier === 'local' ? '本地关键词' : row.classifier),
              row.category === '' ? null : h('span', { className: 'eng-progress-tag' }, row.category),
              row.tags.length === 0 ? null : h('span', { className: 'eng-progress-tag eng-progress-tag-soft' }, row.tags.join(' / ')),
              row.skipped > 0 ? h('span', { className: 'eng-progress-error eng-warn-text' }, `跳过 ${row.skipped} 个文件`) : null,
              row.error === '' ? null : h('span', { className: 'eng-progress-error eng-bad-text' }, row.error)))),
            h('div', { className: 'eng-session' }, messages.map((message, index) => h('div', { className: 'eng-session-msg', 'data-role': message.role, 'data-bad': message.bad ? 'true' : 'false', key: index },
              h('span', { className: 'eng-session-role' }, message.role === 'user' ? '分类请求' : message.role === 'system' ? '会话' : '分类会话'),
              h('span', { className: 'eng-session-text' }, message.text))))))
      }
      return h('div', { className: 'eng-modal-mask', role: 'dialog', 'aria-modal': 'true', 'aria-label': '添加技能' },
        h('div', { className: 'eng-modal', ref: modalRef },
          h('h3', { className: 'eng-modal-title' }, '添加技能'),
          h('div', { className: 'eng-dropzone', 'data-dragging': dragging ? 'true' : 'false', role: 'button', tabIndex: 0, 'aria-label': '拖入技能文件夹或 SKILL.md', title: '拖入技能文件夹或 SKILL.md', onClick: () => { if (fileInputRef.current) fileInputRef.current.click() }, onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); if (fileInputRef.current) fileInputRef.current.click() } }, onDragOver: (event) => { event.preventDefault(); setDragging(true) }, onDragLeave: () => setDragging(false), onDrop: onDrop },
            h('div', { className: 'eng-dropzone-title' }, '拖拽技能到此处'),
            h('div', { className: 'eng-dropzone-actions' },
              h('button', { type: 'button', className: 'eng-dropzone-link', onClick: (event) => { event.stopPropagation(); if (dirInputRef.current) dirInputRef.current.click() } }, '选择文件夹'),
              h('span', { className: 'eng-muted' }, '/'),
              h('button', { type: 'button', className: 'eng-dropzone-link', onClick: (event) => { event.stopPropagation(); if (fileInputRef.current) fileInputRef.current.click() } }, '选择文件')),
            fileName === '' ? null : h('div', { className: 'eng-dropzone-file' }, `已选择：${fileName}`)),
          h('input', { ref: fileInputRef, type: 'file', accept: '.md,.markdown,text/markdown', style: { display: 'none' }, onChange: onPicked }),
          h('input', { ref: dirInputRef, type: 'file', webkitdirectory: '', directory: '', multiple: true, style: { display: 'none' }, onChange: onPicked }),
          h('input', { className: 'eng-input', style: { marginTop: 10 }, autoFocus: true, value: sourcePath, onKeyDown: (event) => { if (event.key === 'Enter' && canSubmit && !busy) submit() }, placeholder: '或粘贴来源路径：C:\\Users\\you\\my-skill（最稳，服务端直接读）', onChange: (event) => setSourcePath(event.target.value) }),
          contentsDraft.length > 1 && suiteRoot !== ''
            ? h('div', { className: 'eng-fixed-target', style: { marginTop: 8 } },
              h('span', { className: 'eng-muted' }, '套件名'),
              h('input', { className: 'eng-input', style: { width: 200 }, value: suiteName, placeholder: suiteRoot, onChange: (event) => setSuiteName(event.target.value) }),
              h('span', { className: 'eng-muted' }, `→ skills/${suiteName.trim() === '' ? suiteRoot : suiteName.trim()}/…`))
            : null,
          h('div', { className: 'eng-muted', style: { marginTop: 6, fontSize: 12 } }, '文件夹需含 SKILL.md；套件按目录结构导入（保留子目录，套件名可改）；整包复制（跳过 .git/node_modules 等，超限文件记 skipped）；导入会用一次模型调用做分类，没有模型服务时退回本地关键词并如实标注。'),
          showAdvanced
            ? h('div', null,
              h('input', { className: 'eng-input', style: { marginTop: 8 }, value: categoriesDraft, placeholder: '分类（逗号分隔，可多个）', onChange: (event) => setCategoriesDraft(event.target.value) }),
              h('input', { className: 'eng-input', style: { marginTop: 8 }, value: notesDraft, placeholder: '便签（逗号分隔，可多条）', onChange: (event) => setNotesDraft(event.target.value) }),
              h('textarea', { className: 'eng-textarea', rows: 6, style: { marginTop: 8 }, value: content, onChange: (event) => { setContent(event.target.value); setFileName(''); setSourcePath('') }, placeholder: '或者直接粘贴 SKILL.md 正文' }))
            : null,
          error ? h(Banner, { bad: true }, error) : null,
          h('div', { className: 'eng-modal-actions' },
            h('button', { type: 'button', className: 'eng-dropzone-link', style: { marginRight: 'auto', alignSelf: 'center' }, onClick: () => setShowAdvanced(!showAdvanced) }, showAdvanced ? '收起高级' : '高级：分类 / 便签 / 粘贴正文'),
            h(Button, { small: true, onClick: props.onClose }, '取消'),
            h(Button, { small: true, kind: 'primary', disabled: !canSubmit, onClick: submit }, busy ? '导入中…' : '安装'))))

    }

