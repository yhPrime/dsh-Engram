/* module: 75-settings */
    // 0.25.0 P0：影子判据只读卡片（数据来自 usage.shadow，不写盘、不改召回）。
    function ShadowP0Card() {
      const report = useLoad(useCallback(() => request('/shadow-report'), []))
      if (report.error) return null
      const d = report.data || {}
      const pct = (value) => (typeof value === 'number' ? `${Math.round(value * 100)}%` : '—')
      const coverage = d.coverage && typeof d.coverage === 'object' ? d.coverage : {}
      return h('div', { className: 'eng-card eng-detail' },
        h('h3', { className: 'eng-detail-title' }, '标签进查询 · P0 影子判据'),
        h('div', { className: 'eng-muted', style: { marginBottom: 8 } }, '只读：数据来自现有 usage.shadow，不改召回。判据：样本 ≥20 次且 ≥2 周、重合比例 ≥0.6、覆盖率 ≥80%。'),
        h('dl', { className: 'eng-kv' },
          h('dt', null, '样本'), h('dd', null, String(d.samples === undefined ? 0 : d.samples)),
          h('dt', null, '重合（Top5）'), h('dd', null, `${d.overlapMedian === null || d.overlapMedian === undefined ? '—' : d.overlapMedian} 条 / ${pct(d.overlapRatio)}`),
          h('dt', null, '标签命中率'), h('dd', null, pct(d.tagHitRate)),
          h('dt', null, '标签可用率'), h('dd', null, pct(d.tagReadyRate)),
          h('dt', null, '标签覆盖率'), h('dd', null, `${pct(coverage.ratio)}（${coverage.objectAction || 0}/${coverage.visible || 0}）`)),
        d.storeError ? h('div', { className: 'eng-muted', style: { marginTop: 8 } }, `库读取失败：${d.storeError}`) : null)
    }

    // 0.52 B-16：数据体积与整理。先看只读清单（GET /retention），再点整理；归档文件可逐条还原。
    function RetentionCard() {
      const plan = useLoad(useCallback(() => request('/retention'), []))
      const [busy, setWorking] = useState(false)
      const [notice, setNotice] = useState('')
      const d = plan.data || {}
      const policy = d.policy && typeof d.policy === 'object' ? d.policy : {}
      const usage = d.usage && typeof d.usage === 'object' ? d.usage : {}
      const archive = d.archive && typeof d.archive === 'object' ? d.archive : {}
      const skills = d.skills && typeof d.skills === 'object' ? d.skills : {}
      const total = d.total && typeof d.total === 'object' ? d.total : {}
      const files = Array.isArray(archive.files) ? archive.files : []
      const run = async (body, label) => {
        setWorking(true)
        setNotice(label + '…')
        try {
          const result = (await request('/retention', { method: 'POST', body, timeoutMs: 120000 })) || {}
          if (body.action === 'restore') {
            setNotice('已还原 ' + (result.restored || 0) + ' 条' + (result.skipped ? '，跳过 ' + result.skipped + ' 条（库里已有）' : ''))
          } else {
            setNotice('整理完成：折叠用法 ' + (result.folded || 0) + ' 条、归档 ' + ((result.archive && result.archive.count) || 0) + ' 条、清理技能历史 ' + ((result.skills && result.skills.pruned) || 0) + ' 份，释放 ' + fmtBytes(result.freedBytes || 0) + (result.activeUnchanged === false ? '（警告：活跃条数变了，请检查）' : ''))
          }
          await plan.reload()
        } catch (error) {
          setNotice('没成功：' + (error && error.message ? error.message : String(error)))
        } finally {
          setWorking(false)
        }
      }
      return h('div', { className: 'eng-card eng-detail' },
        h('h3', { className: 'eng-detail-title' }, '数据体积与整理'),
        h('div', { className: 'eng-muted eng-section-note' }, '只动本来就不参与召回的数据：旧用法日志折叠成按天汇总，已取代/已删除的旧行移进 archive/（可还原），技能历史只留最近几份；活跃经验一条不删。有 git 仓库时先自动提交一次再动手。'),
        plan.error
          ? h('div', { className: 'eng-bad-text' }, '清单读取失败：' + plan.error)
          : h('dl', { className: 'eng-kv' },
            h('dt', null, '数据占用'), h('dd', null, fmtBytes(total.bytes || 0) + ' · ' + (total.files || 0) + ' 个文件'),
            h('dt', null, '用法日志'), h('dd', null, '可折叠 ' + (usage.fold || 0) + ' 条 · 保留 ' + (usage.keep || 0) + ' 条（阈值 ' + (policy.usageDays === undefined ? 30 : policy.usageDays) + ' 天）'),
            h('dt', null, '隐藏经验'), h('dd', null, '可归档 ' + (archive.count || 0) + ' 条 · 活跃 ' + (archive.active || 0) + ' 条不动（阈值 ' + (policy.archiveDays === undefined ? 90 : policy.archiveDays) + ' 天）'),
            h('dt', null, '技能历史'), h('dd', null, '可清理 ' + (skills.prunable || 0) + ' 份 · 现有 ' + (skills.historyFiles || 0) + ' 份（每技能留 ' + (policy.skillVersions === undefined ? 3 : policy.skillVersions) + ' 份）'),
            h('dt', null, '整理前备份'), h('dd', null, d.git && d.git.isRepo ? '有 git 仓库，会先提交' : '没有 git 仓库，跳过提交')),
        h('div', { className: 'eng-actions', style: { marginTop: 10 } },
          h(Button, { disabled: busy, onClick: () => plan.reload() }, '重新扫描'),
          h(Button, { kind: 'primary', disabled: busy, onClick: () => run({ action: 'apply' }, '正在整理') }, busy ? '整理中…' : '立即整理')),
        notice !== '' ? h(Banner, { role: 'status' }, notice) : null,
        files.length === 0
          ? h('div', { className: 'eng-muted', style: { marginTop: 10 } }, '还没有归档文件。')
          : h('div', { style: { marginTop: 10 } },
            h('div', { className: 'eng-label', style: { marginBottom: 6 } }, '归档文件（可还原）'),
            files.map((entry) => h('div', { key: entry.file, className: 'eng-actions', style: { marginBottom: 6 } },
              h('span', { className: 'eng-mono', style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }, entry.file + ' · ' + entry.count + ' 条' + (entry.created ? ' · ' + fmtTime(entry.created) : '')),
              entry.restoredAt
                ? h(Badge, { tone: 'muted' }, '已还原')
                : h(Button, { small: true, disabled: busy, onClick: () => run({ action: 'restore', file: entry.file }, '正在还原') }, '还原')))))
    }

    function Settings(props) {
      const settings = useLoad(useCallback(() => request('/settings'), []))
      useRefreshEvent(settings.reload)
      const validation = useLoad(useCallback(() => request('/validate'), []))
      const [rootInput, setRootInput] = useState('')
      const [notice, setNotice] = useState('')
      const [busy, setBusy] = useState(false)
      const [busyLabel, setBusyLabel] = useState('')
      // 反馈三层：按钮上「…中」、导航下方状态行、右下角 toast——只靠页脚横幅等于没反馈。
      const begin = (label) => { setBusy(true); setBusyLabel(label) }
      const endBusy = () => { setBusy(false); setBusyLabel('') }
      const [configDraft, setConfigDraft] = useState({})
      const [uiDraft, setUiDraft] = useState({})
      const [gitDraft, setGitDraft] = useState({})
      const [syncNotice, setSyncNotice] = useState('')
      const sync = useLoad(useCallback(() => request('/sync'), []))
      const [ghUser, setGhUser] = useState(null)
      const [ghRepos, setGhRepos] = useState(null)
      const [ghNotice, setGhNotice] = useState('')
      const [ghBusy, setGhBusy] = useState(false)
      const [newRepoName, setNewRepoName] = useState('')
      const [newRepoPrivate, setNewRepoPrivate] = useState(true)
      const [device, setDevice] = useState(null)
      const [repoSearch, setRepoSearch] = useState('')
      const [pushConflict, setPushConflict] = useState(null)
      const repoInputRef = useRef(null)
      const [section, setSection] = useState(props && props.section ? String(props.section) : 'storage')
      const [density, setDensity] = useState(() => {
        try { return localStorage.getItem('eng:density') === 'compact' ? 'compact' : 'comfortable' } catch { return 'comfortable' }
      })
      // 密度只作用于本机显示：写 localStorage，并直接改根节点，不重载插件。
      const saveDensity = (value) => {
        const next = value === 'compact' ? 'compact' : 'comfortable'
        setDensity(next)
        try { localStorage.setItem('eng:density', next) } catch { /* 隐私模式忽略 */ }
        try {
          if (typeof document !== 'undefined') {
            const root = document.querySelector('.eng-app')
            if (root !== null) root.setAttribute('data-density', next)
          }
        } catch { /* 测试环境没有 document */ }
        setNotice(next === 'compact' ? '界面密度：紧凑（只改本机显示）' : '界面密度：舒适（只改本机显示）')
      }
      const deviceStart = async () => {
        setGhBusy(true); setGhNotice(''); begin('正在向 GitHub 申请设备码…')
        try {
          const data = await request('/github', { method: 'POST', body: { action: 'device-start' } })
          setDevice({ ...data, status: 'waiting' })
          const openHint = data.opened ? '已打开浏览器' : `请手动打开浏览器 ${data.verificationUri || 'https://github.com/login/device'}`
          const copyHint = data.copied ? '验证码已复制到剪贴板' : '验证码请手动复制（也可点上方横幅里的「复制设备码」）'
          setGhNotice(`${openHint}，${copyHint}`)
        } catch (caught) {
          setGhNotice(caught.message || String(caught))
        } finally {
          setGhBusy(false); endBusy()
        }
      }
      const deviceCheckNow = async () => {
        setGhBusy(true); setGhNotice(''); begin('正在检查 GitHub 授权…')
        try {
          const data = await request('/github', { method: 'POST', body: { action: 'device-poll' } })
          if (data.status === 'authorized') {
            setDevice((previous) => (previous === null ? previous : { ...previous, status: 'authorized' }))
            if (data.user) setGhUser(data.user)
            setGhNotice(`已登录：${data.user && data.user.login ? data.user.login : 'GitHub'}`)
            await settings.reload()
          } else if (data.status === 'expired' || data.status === 'denied') {
            setDevice((previous) => (previous === null ? previous : { ...previous, status: data.status }))
            setGhNotice(data.status === 'expired' ? '设备码过期了，重新点一次登录' : '授权被拒绝')
          } else {
            const waitSeconds = Math.ceil((Number(data.waitMs) || 0) / 1000)
            const label = data.status === 'slow-down' ? 'GitHub 要求放慢轮询' : '还没收到授权'
            setGhNotice(waitSeconds > 0 ? `${label}，${waitSeconds} 秒后可再检查` : `${label}，稍等再点，或等自动轮询`)
          }
        } catch (caught) {
          const message = caught.message || String(caught)
          if (/没有正在进行的登录/u.test(message)) {
            setDevice(null)
            setGhNotice('这个登录会话已失效（插件重载或超时），重新点一次「用 GitHub 登录」')
          } else {
            setGhNotice(message)
          }
        } finally {
          setGhBusy(false); endBusy()
        }
      }
      const deviceCancel = async () => {
        try {
          await request('/github', { method: 'POST', body: { action: 'device-cancel' } })
        } catch {
          // 取消失败也没关系：状态机在 host 里
        }
        setDevice(null)
        setGhNotice('已取消这次登录')
      }
      useEffect(() => {
        if (device === null || device.status !== 'waiting') return undefined
        let cancelled = false
        const interval = Math.max(5, Number(device.interval) || 5)
        const tick = async () => {
          try {
            const data = await request('/github', { method: 'POST', body: { action: 'device-poll' } })
            if (cancelled) return
            if (data.status === 'authorized') {
              setDevice((previous) => (previous === null ? previous : { ...previous, status: 'authorized' }))
              if (data.user) setGhUser(data.user)
              setGhNotice(`已登录：${data.user && data.user.login ? data.user.login : 'GitHub'}`)
              await settings.reload()
              return
            }
            if (data.status === 'expired' || data.status === 'denied') {
              setDevice((previous) => (previous === null ? previous : { ...previous, status: data.status }))
              setGhNotice(data.status === 'expired' ? '设备码过期了，重新点一次登录' : '授权被拒绝')
            } else if (data.status === 'slow-down') {
              setDevice((previous) => (previous === null ? previous : { ...previous, interval: data.interval || previous.interval }))
              setGhNotice('GitHub 要求放慢轮询，已自动延长检查间隔')
            } else if (data.waitMs) {
              setGhNotice(`等待授权中：还差 ${Math.ceil((Number(data.waitMs) || 0) / 1000)} 秒才查下一次`)
            }
          } catch (caught) {
            if (cancelled) return
            const message = caught.message || String(caught)
            if (/没有正在进行的登录/u.test(message)) {
              setDevice(null)
              setGhNotice('这个登录会话已失效（插件重载或超时），重新点一次「用 GitHub 登录」')
            } else {
              setGhNotice(message)
            }
          }
        }
        tick()
        const timer = setInterval(tick, interval * 1000)
        return () => {
          cancelled = true
          clearInterval(timer)
        }
      }, [device === null ? null : device.userCode, device === null ? null : device.status])
      const ghRun = async (action, body, label) => {
        setGhBusy(true); setGhNotice(''); begin(`正在${label}…`)
        try {
          const data = await request('/github', { method: 'POST', body: { action, ...body } })
          if (action === 'login') {
            setGhUser(data)
            setGhNotice(`已登录：${data.login}`)
          } else if (action === 'repos') {
            setGhRepos(Array.isArray(data.repos) ? data.repos : [])
            setGhNotice(`读到 ${data.repos ? data.repos.length : 0} 个仓库`)
          } else {
            // 注意别用 sync 当局部变量名——外层 `sync` 是 /sync 的 useLoad 句柄，
            // 之前这里 `const sync = data.sync` 把句柄遮盖成普通对象，sync.reload 直接 TypeError，
            // 用户只看到「sync.reload is not a function」，真正的推送失败原因被吞掉。
            const pushResult = data.sync || null
            const initResult = data.init || null
            try {
              await sync.reload()
            } catch (caught) {
              console.error('[engram] sync.reload failed', caught)
            }
            try {
              await settings.reload()
            } catch (caught) {
              console.error('[engram] settings.reload failed', caught)
            }
            if (initResult !== null && initResult.ok === false) {
              setGhNotice(`${label}：初始化失败 —— ${initResult.reason || '未知原因'}`)
            } else if (pushResult === null) {
              setGhNotice(`${label}：仓库已就绪，但还没推送（没有远端或初始化未完成）`)
            } else if (pushResult.needsDecision) {
              setPushConflict(pushResult)
              setGhNotice(`${label}：远端有本机没有的提交，等你决定`)
            } else if (pushResult.ok) {
              setGhNotice(`${label}：已提交并推送${pushResult.commit ? `（${pushResult.commit}）` : ''}${pushResult.reason ? `；${pushResult.reason}` : ''}`)
            } else {
              setGhNotice(`${label}：推送没成功 —— ${pushResult.reason || '未知原因'}`)
            }
            if (action === 'create') setNewRepoName('')
          }
        } catch (caught) {
          setGhNotice(caught.message || String(caught))
        } finally {
          setGhBusy(false); endBusy()
        }
      }
      useEffect(() => {
        if (!settings.data) return
        setRootInput(settings.data.currentRoot || settings.data.dataDir || '')
        setConfigDraft(settings.data.config || {})
        setUiDraft(settings.data.ui || {})
        setGitDraft(settings.data.git || {})
        if (settings.data.git && settings.data.git.login) setGhUser({ login: settings.data.git.login })
      }, [settings.data])
      const syncAction = async (action, label) => {
        if (action === 'push') {
          await runPush({})
          return
        }
        begin(`${action === 'status' ? '正在检查远端' : `正在${label}`}…`); setSyncNotice('')
        try {
          // git push/fetch 可能几十秒：给足超时，但绝不无限等。
          const result = await request('/sync', { method: 'POST', body: { action }, timeoutMs: 120000 })
          try {
            await sync.reload()
          } catch (caught) {
            console.error('[engram] sync.reload failed', caught)
          }
          if (action === 'status') {
            if (!result || !result.isRepo) {
              setSyncNotice('还没初始化仓库：点「连接并同步」会顺手初始化')
            } else {
              const remoteNote = result.fetched
                ? (result.fetchError ? `远端检查失败（${result.fetchError}）` : '已从远端取回最新引用')
                : '只看本地状态（没有联网）'
              setSyncNotice(`检查完成 · 分支 ${result.branch || '—'} · ${result.dirtyCount} 个未提交 · 领先 ${result.ahead} / 落后 ${result.behind} · ${remoteNote}`)
            }
            return
          }
          if (action === 'disconnect') {
            setSyncNotice('已断开仓库（本地提交历史与 GitHub 登录都保留）')
            return
          }
          const reason = result && typeof result.reason === 'string' ? result.reason : ''
          const overwriteNote = result && result.overwrote
            ? `（用本地覆盖了远端${result.backupRef ? `；旧远端 HEAD 存在 ${result.backupRef}` : ''}）`
            : ''
          setSyncNotice(reason === '' ? `${label}完成${overwriteNote}` : `${label}：${reason}${overwriteNote}`)
        } catch (caught) {
          setSyncNotice(caught.message || String(caught))
        } finally {
          endBusy()
        }
      }
      /**
       * 统一推送入口：碰到「远端有本机没有的提交」时抛给弹窗决定，
       * 覆盖 = force 再推一次；另建分支 = 换个目标分支再推。
       */
      const runPush = async (options = {}) => {
        begin('正在同步…'); setSyncNotice('')
        try {
          const body = { action: 'push' }
          if (options.force === true) body.force = true
          if (options.branch) body.branch = options.branch
          const result = await request('/sync', { method: 'POST', body, timeoutMs: 120000 })
          try {
            await sync.reload()
          } catch (caught) {
            console.error('[engram] sync.reload failed', caught)
          }
          if (result && result.needsDecision) {
            setPushConflict(result)
            setSyncNotice(result.reason || '远端有本机没有的提交')
            return
          }
          const reason = result && typeof result.reason === 'string' ? result.reason : ''
          const overwriteNote = result && result.overwrote
            ? `（用本地覆盖了远端${result.backupRef ? `；旧远端 HEAD 存在 ${result.backupRef}` : ''}）`
            : ''
          setSyncNotice(reason === '' ? `同步完成${overwriteNote}` : `同步：${reason}`)
        } catch (caught) {
          setSyncNotice(caught.message || String(caught))
        } finally {
          endBusy()
        }
      }
      const resolvePushConflict = async (choice) => {
        const conflict = pushConflict
        setPushConflict(null)
        if (choice === 'switch') {
          setSyncNotice('选一个仓库或粘贴地址，再点「连接并同步」')
          if (repoInputRef.current && typeof repoInputRef.current.focus === 'function') repoInputRef.current.focus()
          return
        }
        if (choice === 'overwrite') {
          await runPush({ force: true })
          return
        }
        // 另建分支：推到新分支上，原分支不动；成功后把备份目标改成新分支。
        const stamp = new Date()
        const pad = (value) => String(value).padStart(2, '0')
        const name = `engram-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}`
        try {
          await request('/settings', { method: 'POST', body: { git: { ...gitDraft, branch: name } } })
          setGitDraft({ ...gitDraft, branch: name })
          await settings.reload()
        } catch (caught) {
          setSyncNotice(caught.message || String(caught))
          return
        }
        await runPush({ branch: name })
        if (conflict) setSyncNotice(`已推到新分支 ${name}；原分支保持原样`)
      }
      const post = async (payload) => {
        begin('正在保存设置…'); setNotice('')
        try {
          await request('/settings', { method: 'POST', body: payload })
          // 重新读取失败不该盖掉「已保存」这个结论。
          try {
            await Promise.all([settings.reload(), validation.reload()])
          } catch (caught) {
            console.error('[engram] settings.reload failed', caught)
          }
          if (props.onChanged) props.onChanged()
          setNotice('已保存')
        } catch (caught) {
          setNotice(caught.message || String(caught))
        } finally {
          endBusy()
        }
      }
      // ── Git 同步（模仿记忆插件那块）：状态一行、操作一排、仓库直接连接，不用二次确认 ──
      const syncData = sync.data || null
      const gitUrlNow = String((syncData && syncData.remote) || (gitDraft && gitDraft.repoUrl) || '')
      const connectedNow = Boolean(syncData && syncData.configured)
      const branchNow = String((syncData && (syncData.branch || syncData.targetBranch)) || (gitDraft && gitDraft.branch) || 'main')
      const advancedGitFields = (((settings.data && settings.data.spec) || {}).git || []).filter((field) => ['repoUrl', 'branch', 'autoBackupMinutes'].indexOf(field.key) === -1)
      const filteredRepos = (ghRepos || []).filter((repo) => repoSearch.trim() === '' || String(repo.fullName || '').toLowerCase().includes(repoSearch.trim().toLowerCase()))
      const connectRepo = async () => {
        const url = String((gitDraft && gitDraft.repoUrl) || '').trim()
        if (url === '') {
          setGhNotice('先填仓库地址')
          return
        }
        begin('正在连接仓库并同步…'); setGhNotice('')
        try {
          await request('/settings', { method: 'POST', body: { git: { ...gitDraft, repoUrl: url } } })
          try {
            await settings.reload()
          } catch (caught) {
            console.error('[engram] settings.reload failed', caught)
          }
          const pushed = await request('/sync', { method: 'POST', body: { action: 'push' }, timeoutMs: 120000 })
          try {
            await sync.reload()
          } catch (caught) {
            console.error('[engram] sync.reload failed', caught)
          }
          if (pushed && pushed.ok) setGhNotice(`已连接并同步${pushed.commit ? `（${pushed.commit}）` : ''}${pushed.reason ? `；${pushed.reason}` : ''}`)
          else setGhNotice(`已连接；推送没成功 —— ${(pushed && pushed.reason) || '未知原因'}`)
          if (props.onChanged) props.onChanged()
        } catch (caught) {
          setGhNotice(caught.message || String(caught))
        } finally {
          endBusy()
        }
      }
      const saveAutoBackup = async (minutes) => {
        const next = { ...gitDraft, autoBackupMinutes: minutes }
        setGitDraft(next)
        begin('正在保存自动同步设置…'); setSyncNotice('')
        try {
          await request('/settings', { method: 'POST', body: { git: next } })
          try {
            await Promise.all([settings.reload(), sync.reload()])
          } catch (caught) {
            console.error('[engram] reload failed', caught)
          }
          setSyncNotice(minutes === 0 ? '自动同步已关闭' : `自动同步：每 ${minutes} 分钟`)
        } catch (caught) {
          setSyncNotice(caught.message || String(caught))
        } finally {
          endBusy()
        }
      }
      const saveRoot = async (value, note) => {
        begin('正在切换存储位置…'); setNotice('')
        try {
          await request('/settings', { method: 'POST', body: { currentRoot: value } })
          setNotice(value === '' ? '已恢复默认目录' : `已切换存储位置${note ? `（${note}）` : ''}`)
          try {
            await Promise.all([settings.reload(), validation.reload()])
          } catch (caught) {
            console.error('[engram] reload failed', caught)
          }
          if (props.onChanged) props.onChanged()
        } catch (caught) {
          setNotice(caught.message || String(caught))
        } finally {
          endBusy()
        }
      }
      // 「选择文件夹」：弹宿主自己的系统选目录窗口（跟选工作区同一个），选完直接用。
      // 宿主没有窗口能力（远程浏览器等）时退回手填路径，不假装点过窗口。
      const pickRoot = async () => {
        setNotice(''); begin('正在打开文件夹选择窗口…')
        let picked = null
        try {
          picked = await request('/pick-directory', { method: 'POST' })
        } catch (caught) {
          setNotice(caught.message || String(caught))
          endBusy()
          return
        }
        endBusy()
        if (!picked || picked.canceled === true || String(picked.path || '').trim() === '') {
          setNotice('没选目录，位置没变')
          return
        }
        setRootInput(picked.path)
        await saveRoot(picked.path, picked.note)
      }
      const draftSetter = (setter) => (key, value) => setter((previous) => ({ ...previous, [key]: value }))
      const renderFields = (fields, draft, setDraft) => {
        const output = []
        let group = ''
        for (const field of fields || []) {
          // 分组标题（P1「运行环境」）：同一组字段只出现一次小标题；没有 group 的按原样平铺。
          if (typeof field.group === 'string' && field.group !== '' && field.group !== group) {
            group = field.group
            output.push(h('div', { key: `group-${field.group}`, className: 'eng-label', style: { gridColumn: '1 / -1', marginTop: 8 } }, field.group))
          }
          const value = draft[field.key]
          const update = draftSetter(setDraft)
          let control
          if (field.type === 'boolean') {
            // 未保存过的项按字段声明的默认值显示（如「自动记录回合」0.51 起默认开），而不是一律显示关。
            const checked = value === undefined ? field.default === true : value === true
            control = h('label', { className: 'eng-actions', style: { fontWeight: 400 } },
              h('input', { type: 'checkbox', checked, onChange: (event) => update(field.key, event.target.checked) }),
              h('span', { className: 'eng-muted' }, checked ? (value === undefined ? '开（默认）' : '开') : '关'))
          } else if (field.type === 'enum') {
            control = h('select', { className: 'eng-select', value: value === undefined ? '' : String(value), onChange: (event) => update(field.key, event.target.value) },
              h('option', { value: '' }, '默认'),
              (field.values || []).map((option) => h('option', { key: option, value: option }, (field.labels && field.labels[option]) || option)))
          } else if (field.type === 'number') {
            control = h('input', { className: 'eng-input', type: 'number', step: 'any', placeholder: '默认', value: value === undefined ? '' : String(value), onChange: (event) => update(field.key, event.target.value) })
          } else {
            control = h('input', { className: 'eng-input', placeholder: '默认', value: value === undefined ? '' : String(value), onChange: (event) => update(field.key, event.target.value) })
          }
          output.push(h(Field, { key: field.key, label: field.label, hint: field.hint, tip: field.tip }, control))
        }
        return output
      }
      // 任何一条状态提示都同步往右下角弹一次 toast：提示在页脚时用户根本看不见。
      const spokenRef = useRef({ page: '', sync: '', gh: '' })
      useEffect(() => {
        const slots = [
          ['page', notice, /失败|没成功|错误|超时|过期|拒绝|不能|不合法|不可用|未完成|没选/u],
          ['sync', syncNotice, /失败|超时|错误|没成功|不合法|不可用|未完成|还没/u],
          ['gh', ghNotice, /失败|超时|错误|没成功|拒绝|过期|不能|不合法|未完成|没/u],
        ]
        for (const [key, message, pattern] of slots) {
          if (message === '' || message === spokenRef.current[key]) continue
          spokenRef.current[key] = message
          toast(message, pattern.test(message) ? 'bad' : 'ok')
        }
      }, [notice, syncNotice, ghNotice])
      if (settings.error) return h(Banner, { bad: true }, settings.error)
      const data = settings.data || {}
      const storage = data.storage !== null && typeof data.storage === 'object' ? data.storage : null
      const legacy = storage !== null && storage.legacy !== null && typeof storage.legacy === 'object' ? storage.legacy : null
      // 0.52 B-17 ④：运行中 / 已装 / 缺件都要在页面上，不能只靠顶部版本号一个数字。
      const runtime = data.runtime !== null && typeof data.runtime === 'object' ? data.runtime : null
      const versions = runtime !== null && runtime.versions !== null && typeof runtime.versions === 'object' ? runtime.versions : null
      const spec = data.spec || { config: [], ui: [], git: [] }
      // 存储结构卡的单元格（随 D6 从首页搬来）。
      const storageCell = (label, main, sub) => h('div', { key: label, style: { minWidth: 0 } },
        h('div', { className: 'eng-kpi-label' }, label),
        h('div', { className: 'eng-stat-main' }, main),
        sub ? h('div', { className: 'eng-muted' }, sub) : null)
      // 0.42 D2：「标签分级」不再占一级导航，收进设置 →「分类与标签」。
      const nav = [['storage', '存储位置'], ['backup', '备份与账号'], ['kernel', '内核参数'], ['ui', '界面与记忆图谱'], ['tags', '分类与标签'], ['maintenance', '维护']]
      // 0.43 D3：这是页内二级导航，不是 tablist —— 用 nav 语义（aria-current）而不是 aria-selected。
      const subnav = h(Segmented, {
        items: nav.map(([key, label]) => ({ key, label })),
        value: section,
        onChange: setSection,
        size: 'tab',
        semantic: 'nav',
        ariaLabel: '设置分区',
      })
      return h('div', { className: 'eng-fill eng-stack' },
        subnav,
        // 通用反馈：不论哪个分区的按钮，结果都固定显示在导航正下方。
        notice !== '' ? h(Banner, { role: 'status' }, notice) : null,
        busyLabel !== '' ? h(Banner, { role: 'status' }, busyLabel) : null,
        h('div', { className: 'eng-scroll eng-stack' },
        section === 'storage' ? [
        h('div', { className: 'eng-card eng-detail' },
          h('h3', { className: 'eng-detail-title' }, '存储位置'),
          h('div', { className: 'eng-muted', style: { marginBottom: 10 } }, '选一个父目录，Engram 会自动建在它下面的 .exp 里；也可以直接选已有的 .exp。'),
          h('div', { className: 'eng-actions', style: { marginBottom: 10 } },
            h('input', {
              className: 'eng-input',
              style: { flex: '1 1 320px' },
              value: rootInput,
              onChange: (event) => setRootInput(event.target.value),
              onKeyDown: (event) => {
                if (event.key !== 'Enter' || busy) return
                event.preventDefault()
                if (rootInput.trim() !== '') saveRoot(rootInput.trim())
              },
              placeholder: '例如：C:/Users/yh/WorkDeepSeek（会自动建 .exp）',
            }),
            h(Button, { kind: 'primary', disabled: busy, onClick: pickRoot }, '选择文件夹…'),
            rootInput.trim() !== '' && rootInput.trim() !== String(data.currentRoot || '')
              ? h(Button, { disabled: busy, onClick: () => saveRoot(rootInput.trim()) }, '用这个路径')
              : null,
            h(Button, { disabled: busy, onClick: () => saveRoot('') }, '恢复默认')),
          h('dl', { className: 'eng-kv' },
            h('dt', null, '当前根'), h('dd', { className: 'eng-mono' }, data.currentRoot || '（未设置，用默认）'),
            h('dt', null, '生效目录'), h('dd', { className: 'eng-mono' }, data.dataDir || '—'),
            h('dt', null, '旧经验数据文件（回退）'), h('dd', { className: 'eng-mono' }, data.file || '—'),
            h('dt', null, '该文件大小'), h('dd', null, fmtBytes(data.bytes)),
            h('dt', null, '运行中版本'), h('dd', null, data.version || '—'),
            h('dt', null, '已装版本'), h('dd', null, versions !== null && versions.installed ? versions.installed : '—'))),
        versions !== null && versions.consistent === false
          ? h('div', { className: 'eng-bad-text', style: { marginBottom: 12 } }, `运行中 ${versions.running} ≠ 已装 ${versions.installed}：升级可能没生效（或副本被手改），重启 DSH 后以运行中为准。`)
          : null,
        h('div', { className: 'eng-card eng-detail' },
          h('h3', { className: 'eng-detail-title' }, '存储结构'),
          storage === null
            ? h('div', { className: 'eng-muted' }, '暂无存储信息（还没读到 manifest）')
            : h('div', null,
              h('dl', { className: 'eng-kv' },
                h('dt', null, 'manifest'), h('dd', { className: 'eng-mono' }, fmtBytes(storage.manifestBytes)),
                h('dt', null, '分片'), h('dd', null, `${storage.bucketFiles || 0} 个文件 · ${fmtBytes(storage.bucketBytes)}`),
                h('dt', null, '冷档'), h('dd', null, Number(storage.coldFiles) > 0 ? `${storage.coldFiles} 个文件 · ${fmtBytes(storage.coldBytes)}` : '暂无（安全阀未触发）'),
                h('dt', null, 'legacy'), h('dd', null, legacy && legacy.exists ? `${fmtBytes(legacy.bytes)} · 迁移前快照，可删` : '无'),
                h('dt', null, '总计'), h('dd', null, `${fmtBytes(storage.totalBytes)} · ${storage.fileCount || 0} 个文件`))))
      ] : null,
        section === 'backup' ? [
        h('div', { className: 'eng-card eng-detail' },
          h('h3', { className: 'eng-detail-title' }, 'Git 同步'),
          h('div', { className: 'eng-muted', style: { marginBottom: 12 } }, '把 Engram 数据目录当普通 git 仓库同步到远端：只提交当前数据目录，拉取只做 fast-forward，冲突交回给人。选好仓库就等于连上了，不用再点第二次。'),
          h('div', { className: 'eng-git-status' },
            h(Badge, { tone: connectedNow ? 'ok' : 'muted' }, connectedNow ? '已连接' : '未连接'),
            h('span', { className: 'eng-mono', style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, connectedNow ? gitUrlNow : '选一个仓库，或填地址连接'),
            h('span', { className: 'eng-muted' }, `分支 ${branchNow}`),
            h('span', { className: 'eng-muted' }, String(gitDraft.pushStrategy || 'overwrite') === 'fast-forward' ? '策略：只允许快进' : String(gitDraft.pushStrategy || 'ask') === 'ask' ? '策略：远端有新提交时问我' : '策略：本地覆盖云端'),
            syncData ? h('span', { className: 'eng-muted' }, `${syncData.dirtyCount} 个未提交`) : null,
            syncData && syncData.lastCommitAt ? h('span', { className: 'eng-muted' }, `上次同步 ${fmtTime(syncData.lastCommitAt)}`) : null),
          h('div', { className: 'eng-actions', style: { margin: '10px 0 6px' } },
            h(Button, { kind: 'primary', disabled: busy || !connectedNow, 'aria-busy': busyLabel.startsWith('正在同步'), onClick: () => syncAction('push', '同步') }, busyLabel.startsWith('正在同步') ? '同步中…' : '立即同步'),
            h(Button, { disabled: busy || !connectedNow, 'aria-busy': busyLabel.startsWith('正在拉取'), onClick: () => syncAction('pull', '拉取') }, busyLabel.startsWith('正在拉取') ? '拉取中…' : '拉取'),
            h(Button, { disabled: busy, 'aria-busy': busyLabel.startsWith('正在检查'), onClick: () => syncAction('status', '检查') }, busyLabel.startsWith('正在检查') ? '检查中…' : '检查远端'),
            h(Button, { disabled: busy || !connectedNow, 'aria-busy': busyLabel.startsWith('正在断开'), onClick: () => syncAction('disconnect', '断开') }, busyLabel.startsWith('正在断开') ? '断开中…' : '断开')),
          syncNotice ? h(Banner, { role: 'status' }, syncNotice) : null,
          ghNotice ? h(Banner, { role: 'status' }, ghNotice) : null,
          h('div', { className: 'eng-label', style: { margin: '16px 0 8px' } }, 'GitHub 账号'),
          h('div', { className: 'eng-actions', style: { marginBottom: 8 } },
            device === null || device.status !== 'waiting'
              ? h(Button, { kind: ghUser ? undefined : 'primary', disabled: ghBusy, onClick: deviceStart }, ghUser ? '重新登录 GitHub' : '用 GitHub 登录')
              : h(Button, { disabled: ghBusy, onClick: deviceCancel }, '取消登录'),
            ghUser ? h(Badge, { tone: 'brand' }, `@${ghUser.login}`) : h('span', { className: 'eng-muted' }, '未登录'),
            h(Button, { disabled: ghBusy || ghUser === null, onClick: () => ghRun('repos', {}, '读取仓库') }, '刷新仓库列表')),
          device === null ? null : h('div', { className: 'eng-banner', style: { display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 } },
            device.status === 'waiting'
              ? h('div', null,
                '在浏览器打开 ',
                h('a', { href: device.verificationUri || 'https://github.com/login/device', target: '_blank', rel: 'noreferrer' }, device.verificationUri || 'https://github.com/login/device'),
                '，输入设备码 ',
                h('span', { className: 'eng-mono', style: { fontWeight: 700, letterSpacing: '.08em' } }, device.userCode || ''),
                '；授权后会自动继续。',
                h('div', { className: 'eng-actions', style: { marginTop: 6 } },
                  h(Button, { small: true, onClick: async () => { try { await navigator.clipboard.writeText(device.userCode || ''); setGhNotice('设备码已复制') } catch { setGhNotice('浏览器不让复制，请手动选中设备码') } } }, '复制设备码'),
                  h(Button, { kind: 'primary', small: true, disabled: ghBusy, onClick: deviceCheckNow }, '我已授权，立即检查')))
              : device.status === 'authorized'
                ? '登录成功，令牌已在本机加密保存（见下方「凭据」）'
                : `登录未完成：${device.status === 'expired' ? '设备码过期' : '授权被拒绝'}`),
          (() => {
            const gitAuth = settings.data && settings.data.gitAuth ? settings.data.gitAuth : null
            if (gitAuth === null) return null
            return h('div', { className: 'eng-muted', style: { marginBottom: 8 } },
              '凭据：', h('span', { className: 'eng-mono' }, gitAuth.label),
              gitAuth.masked ? ` · ${gitAuth.masked}` : '',
              gitAuth.storage === 'plaintext'
                ? h('span', { className: 'eng-bad-text' }, ' · 点「保存高级设置」或重新登录即迁移')
                : null,
              gitAuth.hint ? h('div', { style: { marginTop: 2, fontSize: 12 } }, gitAuth.hint) : null)
          })(),
          h('div', { className: 'eng-label', style: { margin: '4px 0 8px' } }, '仓库地址'),
          h('div', { className: 'eng-actions', style: { marginBottom: 8 } },
            h('input', { ref: repoInputRef, className: 'eng-input', style: { flex: '1 1 280px' }, placeholder: 'https://github.com/<你>/<仓库>.git', value: gitDraft.repoUrl || '', onChange: (event) => setGitDraft({ ...gitDraft, repoUrl: event.target.value }) }),
            h('input', { className: 'eng-input', style: { width: 120 }, placeholder: '分支', value: gitDraft.branch || '', onChange: (event) => setGitDraft({ ...gitDraft, branch: event.target.value }) }),
            h(Button, { disabled: busy || String(gitDraft.repoUrl || '').trim() === '', 'aria-busy': busyLabel.startsWith('正在连接'), onClick: connectRepo }, busyLabel.startsWith('正在连接') ? '连接中…' : '连接并同步')),
          h('div', { className: 'eng-label', style: { margin: '16px 0 8px' } }, '我的仓库'),
          h('div', { className: 'eng-actions', style: { marginBottom: 8 } },
            h('input', { className: 'eng-input', style: { flex: '1 1 240px' }, placeholder: '搜索仓库，或输入新仓库名', value: repoSearch, onChange: (event) => setRepoSearch(event.target.value) })),
          ghRepos === null
            ? h('div', { className: 'eng-muted', style: { padding: '4px 0 10px' } }, ghUser === null ? '登录 GitHub 后可以直接选仓库或新建' : '点「刷新仓库列表」读取仓库')
            : h('div', { className: 'eng-git-repos' }, filteredRepos.length === 0
              ? h('div', { className: 'eng-muted', style: { padding: '10px 12px' } }, ghRepos.length === 0 ? '这个账号还没有仓库，用下面的「新建并连接」' : '没有匹配的仓库')
              : filteredRepos.map((repo) => {
                const isCurrent = connectedNow && gitUrlNow === repo.cloneUrl
                return h('div', { key: repo.fullName, className: 'eng-git-repo' },
                  h('div', { className: 'eng-row-main' },
                    h('div', { className: 'eng-row-intent' }, repo.fullName),
                    h('div', { className: 'eng-row-sub' }, `${repo.private ? '私有' : '公开'} · ${repo.defaultBranch || 'main'} · ${fmtTime(repo.updatedAt)}`)),
                  isCurrent
                    ? h(Badge, { tone: 'ok' }, '当前')
                    : h(Button, { small: true, disabled: busy || ghBusy, onClick: () => ghRun('select', { repoUrl: repo.cloneUrl }, `连接 ${repo.fullName}`) }, '连接'))
              })),
          h('div', { className: 'eng-actions', style: { margin: '10px 0 4px' } },
            h('input', { className: 'eng-input', style: { flex: '1 1 200px' }, placeholder: '新仓库名，例如 engram-backup', value: newRepoName, onChange: (event) => setNewRepoName(event.target.value) }),
            h('label', { className: 'eng-actions', style: { fontWeight: 400 } },
              h('input', { type: 'checkbox', checked: newRepoPrivate, onChange: (event) => setNewRepoPrivate(event.target.checked) }),
              h('span', { className: 'eng-muted' }, newRepoPrivate ? '私有' : '公开')),
            h(Button, { kind: 'primary', disabled: busy || ghBusy || newRepoName.trim() === '', onClick: () => ghRun('create', { name: newRepoName.trim(), private: newRepoPrivate }, '新建并连接') }, '新建并连接')),
          h('div', { className: 'eng-label', style: { margin: '16px 0 8px' } }, '自动同步'),
          h('div', { className: 'eng-actions' },
            h('select', { className: 'eng-select', value: String(gitDraft.autoBackupMinutes === undefined ? 0 : gitDraft.autoBackupMinutes), onChange: (event) => saveAutoBackup(Number(event.target.value)) },
              [[0, '关闭（只手动同步）'], [60, '每小时'], [360, '每 6 小时'], [1440, '每天']].map(([value, label]) => h('option', { key: value, value: String(value) }, label))),
            h('span', { className: 'eng-muted' }, '到点自动 commit + push；没有改动就跳过')),
          h('div', { className: 'eng-label', style: { margin: '16px 0 8px' } }, '高级（提交作者 / 自动备份）'),
          h('div', { className: 'eng-form-grid' }, renderFields(advancedGitFields, gitDraft, setGitDraft)),
          h('div', { className: 'eng-actions', style: { marginTop: 10 } }, h(Button, { disabled: busy, onClick: () => post({ git: gitDraft }) }, busyLabel.startsWith('正在保存设置') ? '保存中…' : '保存高级设置')),
          sync.error ? h(Banner, { bad: true, role: 'status' }, sync.error) : null,
          pushConflict
            ? h(PushConflictDialog, {
              conflict: pushConflict,
              busy,
              onClose: () => setPushConflict(null),
              onOverwrite: () => resolvePushConflict('overwrite'),
              onNewBranch: () => resolvePushConflict('branch'),
              onSwitchRepo: () => resolvePushConflict('switch'),
            })
            : null)
        ] : null,

        section === 'ui' ? [
        h('div', { className: 'eng-card eng-detail' },
          h('h3', { className: 'eng-detail-title' }, '界面与记忆图谱'),
          h('div', { className: 'eng-form-grid' }, renderFields(spec.ui, uiDraft, setUiDraft)),
          h('div', { className: 'eng-muted', style: { marginBottom: 8 } }, '外观跟随 DSH 主题：白底 + 蓝强调 + 灰点缀；切换浅色 / 深色或换肤会自动生效。'),
          h('div', { className: 'eng-field' },
            h('label', { className: 'eng-label' }, '界面密度'),
            h('select', { className: 'eng-select', value: density, onChange: (event) => saveDensity(event.target.value) },
              h('option', { value: 'comfortable' }, '舒适（行 36px）'),
              h('option', { value: 'compact' }, '紧凑（行 30px）')),
            h('span', { className: 'eng-muted' }, '只改本机显示，保存后立即生效；字号与圆角不随密度变。')),
          h('div', { className: 'eng-actions' }, h(Button, { kind: 'primary', disabled: busy, onClick: () => post({ ui: uiDraft }) }, busyLabel.startsWith('正在保存设置') ? '保存中…' : '保存数据源')))
        ] : null,
        section === 'kernel' ? [
        h('div', { className: 'eng-card eng-detail' },
          h('h3', { className: 'eng-detail-title' }, '内核参数'),
          h('div', { className: 'eng-muted', style: { marginBottom: 10 } }, '旧经验视图（回退）关系图的主题/配色/旋转/泛光/浮尘在「界面与记忆图谱」里切换，GAM 记忆层跟随 DSH 主题；内核算力参数保存后动态生效。GAM 流水线开关与图谱计数见下方只读状态卡（旧「沉淀候选」开关已移除，避免与流水线共用 consolidation 键）。'),
          h('div', { className: 'eng-form-grid' }, renderFields(spec.config.filter((field) => field.key !== 'consolidation' && field.key !== 'consolidationMinSamples'), configDraft, setConfigDraft)),
          h('div', { className: 'eng-actions' }, h(Button, { kind: 'primary', disabled: busy, onClick: () => post({ config: configDraft }) }, busyLabel.startsWith('正在保存设置') ? '保存中…' : '保存内核参数'))),
        h(GamStatusCard),
        h(ShadowP0Card)
        ] : null,
        section === 'tags' ? [
          // 0.43 D8：这个词从一级导航挪到这里，用户第一次见到它时得有一句人话。
          h('div', { className: 'eng-muted eng-section-note' }, GLOSSARY.tags),
          h(Tags, { onChanged: props.onChanged }),
        ] : null,
        section === 'maintenance' ? [
        h(RetentionCard),
        // 0.44 D6：存储结构从首页搬到这里。首页不该出现 manifest / family-flat / schema
        // 这类内核词，它们只在「排查为什么某条经验没落盘」时才有意义。
        h('div', { className: 'eng-card eng-detail' },
          h('h3', { className: 'eng-detail-title' }, '存储结构'),
          h('div', { className: 'eng-muted eng-section-note' }, '文件的真实分布。平时不用看，排查「某条经验为什么没落盘」时才需要。'),
          storage === null
            ? h('div', { className: 'eng-muted' }, '暂无存储信息')
            : storage.layout === 'family-flat'
              ? h('div', { className: 'eng-storage-grid' },
                storageCell('清单', fmtBytes(storage.manifestBytes), '一张索引表：有哪些族、各在哪个文件'),
                storageCell('族文件', `${storage.familyFiles || 0} 个`, fmtBytes(storage.familyBytes)),
                storageCell('查找索引', `${storage.indexFiles || 0} 个`, fmtBytes(storage.indexBytes)),
                storageCell('冷档', Number(storage.coldFiles) > 0 ? fmtBytes(storage.coldBytes) : '暂无', Number(storage.coldFiles) > 0 ? `${storage.coldFiles} 个文件` : '容量安全阀未触发'))
              : storage.layout === 'family'
                ? h('div', { className: 'eng-storage-grid' },
                  storageCell('清单', fmtBytes(storage.manifestBytes), '分族清单'),
                  storageCell('族文件', `${storage.familyFiles || 0} 个`, fmtBytes(storage.familyBytes)),
                  storageCell('冷档', Number(storage.coldFiles) > 0 ? fmtBytes(storage.coldBytes) : '暂无', Number(storage.coldFiles) > 0 ? `${storage.coldFiles} 个文件` : '容量安全阀未触发'))
                : h('div', { className: 'eng-muted' }, '仍是旧布局（单文件）：请先迁移到分族布局，这里只展示新口径。'),
          storage !== null && (storage.layout === 'family' || storage.layout === 'family-flat')
            ? h('div', { className: 'eng-muted eng-section-note' }, `总计 ${fmtBytes(storage.totalBytes)} · ${storage.fileCount || 0} 个文件 · 族 ${storage.familyFiles || 0}`)
            : null),
        h('div', { className: 'eng-card eng-detail' },
          h('h3', { className: 'eng-detail-title' }, '技能校验'),
          validation.data && validation.data.problems && validation.data.problems.length > 0
            ? validation.data.problems.map((item) => h('div', { key: item.slug, className: 'eng-muted', style: { marginBottom: 6 } }, `${item.slug}：${item.problems.join('；')}`))
            : h('div', { className: 'eng-muted' }, '全部健康')),
        h('div', { className: 'eng-card eng-detail' },
          h('h3', { className: 'eng-detail-title' }, '运行信息'),
          h('dl', { className: 'eng-kv' },
            h('dt', null, '当前根'), h('dd', { className: 'eng-mono' }, data.currentRoot || '（未设置，用默认）'),
            h('dt', null, '生效目录'), h('dd', { className: 'eng-mono' }, data.dataDir || '—'),
            h('dt', null, '旧经验数据文件（回退）'), h('dd', { className: 'eng-mono' }, data.file || '—'),
            h('dt', null, '该文件大小'), h('dd', null, fmtBytes(data.bytes)),
            h('dt', null, '运行中版本'), h('dd', null, data.version || '—'),
            h('dt', null, '已装版本'), h('dd', null, versions !== null && versions.installed ? versions.installed : '—'),
            h('dt', null, '被动召回'), h('dd', null, runtime !== null && runtime.passiveMode ? runtime.passiveMode : '—'),
            h('dt', null, '已注册工具'), h('dd', { className: 'eng-mono' }, runtime !== null && Array.isArray(runtime.toolNames) && runtime.toolNames.length > 0 ? `${runtime.toolNames.length} 个 · ${runtime.toolNames.join(' / ')}` : '—'),
            h('dt', null, '缺件'), h('dd', null, runtime !== null && Array.isArray(runtime.missing) && runtime.missing.length > 0 ? runtime.missing.join(' / ') : '无'),
            h('dt', null, '启动耗时'), h('dd', null, runtime !== null && Number(runtime.bootMs) > 0 ? `${runtime.bootMs} ms` : '—')))
        ] : null))
    }

