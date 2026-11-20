/* module: 55-families */
    function Families(props) {
      const data = useLoad(useCallback(() => request('/families'), []))
      const objects = useLoad(useCallback(() => request('/objects'), []))
      useRefreshEvent(useCallback(() => { data.reload(); objects.reload() }, [data.reload, objects.reload]))
      const [preview, setPreview] = useState(null)
      const [confirming, setConfirming] = useState(false)
      const [notice, setNotice] = useState('')
      const [busy, setBusy] = useState(false)
      const [showUnfiled, setShowUnfiled] = useState(false)
      const [refsOpen, setRefsOpen] = useState('')
      const dialogRef = useRef(null)
      const manageRef = useRef(null)
      const [managing, setManaging] = useState(false)
      const [manageAction, setManageAction] = useState('create')
      const [manageFamily, setManageFamily] = useState('')
      const [manageNewName, setManageNewName] = useState('')
      const [manageNames, setManageNames] = useState('')
      const [manageIds, setManageIds] = useState('')
      useEffect(() => {
        const dialog = manageRef.current
        if (!dialog) return
        if (managing && !dialog.open) { try { dialog.showModal() } catch { dialog.setAttribute('open', '') } }
        else if (!managing && dialog.open) dialog.close()
      }, [managing])
      const runManage = async () => {
        setBusy(true); setNotice('')
        try {
          const body = { action: manageAction, family: manageFamily.trim(), newName: manageNewName.trim() }
          if (manageAction === 'merge') body.names = manageNames.split(',').map((x) => x.trim()).filter(Boolean)
          if (manageAction === 'assign') body.ids = manageIds.split(',').map((x) => x.trim()).filter(Boolean)
          const out = await request('/families/manage', { method: 'POST', body })
          setManaging(false)
          setNotice('族操作完成：' + manageAction + (out.changed ? '（' + out.changed + ' 条）' : ''))
          await data.reload()
          if (props.onChanged) props.onChanged()
        } catch (caught) { setNotice(caught && caught.message ? caught.message : String(caught)) }
        finally { setBusy(false) }
      }
      useEffect(() => {
        const dialog = dialogRef.current
        if (!dialog) return
        if (confirming && !dialog.open) {
          try { dialog.showModal() } catch { dialog.setAttribute('open', '') }
        } else if (!confirming && dialog.open) {
          dialog.close()
        }
      }, [confirming])
      const families = data.data ? data.data.families || [] : []
      const unfiled = data.data ? Number(data.data.unfiled) || 0 : 0
      const unfiledRows = data.data ? data.data.unfiledRows || [] : []
      // 对象链引用：只读 /objects，按 steps[].family（已解析别名）聚合，供每族展开看「被哪些链引用」。
      const refsByFamily = (() => {
        const map = new Map()
        const list = objects.data && Array.isArray(objects.data.objects) ? objects.data.objects : []
        const walk = (steps, object, chainIndex, base) => {
          (Array.isArray(steps) ? steps : []).forEach((step, index) => {
            const name = String((step && step.family) || '').trim()
            const here = [...base, index + 1]
            if (name !== '' && name !== '(族已删除)') {
              const hit = map.get(name) || []
              hit.push({ object, chainIndex, stepPath: here })
              map.set(name, hit)
            }
            (Array.isArray(step && step.branches) ? step.branches : []).forEach((branch, branchIndex) => walk(branch.steps, object, chainIndex, [...here, branchIndex + 1]))
          })
        }
        list.forEach((obj) => (Array.isArray(obj.chains) ? obj.chains : []).forEach((chain, index) => walk(chain.steps, obj.object, index + 1, [])))
        return map
      })()
      const refsPanel = refsOpen === '' ? null : (() => {
        const refs = refsByFamily.get(refsOpen) || []
        return h('div', { className: 'eng-card', style: { padding: 15, marginTop: 14 } },
          h('div', { className: 'eng-section-head' },
            h('h3', { className: 'eng-section-title' }, '「' + refsOpen + '」被这些对象链引用'),
            h('span', { className: 'eng-muted' }, refs.length + ' 处')),
          h('div', { className: 'eng-mono', style: { fontSize: 12, lineHeight: 1.8 } },
            refs.map((ref, index) => h('div', { key: index }, ref.object + ' · 链 ' + ref.chainIndex + ' · 步骤 ' + ref.stepPath.join('.')))))
      })()
      const runBackfill = async (dryRun) => {
        setBusy(true)
        setNotice('')
        try {
          const out = await request('/families/backfill', { method: 'POST', body: { dryRun } })
          setPreview(out)
          if (!dryRun) {
            setConfirming(false)
            await data.reload()
            if (props.onChanged) props.onChanged()
          }
          setNotice(dryRun ? '补族预览完成' : '已补 ' + (out.filled || 0) + ' 条')
        } catch (caught) {
          setNotice(caught && caught.message ? caught.message : String(caught))
        } finally {
          setBusy(false)
        }
      }
      const previewRows = preview && Array.isArray(preview.changes) ? preview.changes.slice(0, 50) : []
      const familyRows = families.map((item) => h('tr', {
        key: item.family,
        style: { cursor: 'pointer' },
        onClick: () => { if (props.onOpenFamily) props.onOpenFamily('', item.family) },
      },
        h('td', null, item.family),
        h('td', { className: 'eng-mono' }, String(item.count || 0)),
        h('td', { className: 'eng-row-intent', title: item.representative ? item.representative.intent : '' }, item.representative ? item.representative.intent + '（G ' + Number(item.representative.G || 0).toFixed(2) + '）' : '—'),
        h('td', { className: 'eng-muted' }, item.representative && item.representative.lastSeenAt ? String(item.representative.lastSeenAt).slice(0, 10) : '—'),
        h('td', null, (() => {
          const refs = refsByFamily.get(item.family) || []
          if (refs.length === 0) return h('span', { className: 'eng-muted' }, '—')
          return h('button', {
            type: 'button',
            className: 'eng-subnav-item',
            'aria-expanded': refsOpen === item.family ? 'true' : 'false',
            onClick: (event) => { event.stopPropagation(); setRefsOpen(refsOpen === item.family ? '' : item.family) },
          }, refs.length + ' 条链')
        })())))
      const previewPanel = preview === null ? null : h('div', { className: 'eng-card', style: { padding: 15, marginTop: 14 } },
        h('div', { className: 'eng-section-head' },
          h('h3', { className: 'eng-section-title' }, (preview.dryRun ? '补族预览' : '已补族') + '（' + (preview.filled || 0) + ' 条）'),
          h('span', { className: 'eng-muted' }, '扫描 ' + (preview.scanned || 0) + ' 条，跳过 ' + (preview.skipped || 0) + ' 条')),
        previewRows.length === 0
          ? h('div', { className: 'eng-muted' }, '没有可补的未分族行。')
          : h('div', { className: 'eng-mono', style: { fontSize: 12, lineHeight: 1.8 } }, previewRows.map((change) => h('div', { key: change.id }, change.id + ' → ' + change.to))))
      const unfiledPanel = showUnfiled ? h('div', { className: 'eng-card', style: { padding: 15, marginTop: 14 } },
        h('div', { className: 'eng-section-head' },
          h('h3', { className: 'eng-section-title' }, '未分族行（前 50 条）'),
          h('span', { className: 'eng-muted' }, '共 ' + unfiled + ' 条')),
        unfiledRows.length === 0
          ? h('div', { className: 'eng-muted' }, '没有未分族行')
          : h('div', { className: 'eng-mono', style: { fontSize: 12, lineHeight: 1.8 } }, unfiledRows.map((row) => h('div', { key: row.id }, (row.intent || row.id))))) : null
      const manageModal = h('dialog', {
        ref: manageRef,
        className: 'eng-dialog',
        'aria-labelledby': 'eng-manage-title',
        onClose: () => setManaging(false),
      },
        h('div', { className: 'eng-modal' },
          h('h3', { id: 'eng-manage-title', className: 'eng-modal-title' }, '管理族'),
          h('div', { className: 'eng-form-grid' },
            h(Field, { label: '动作' }, h('select', { className: 'eng-input', value: manageAction, onChange: (event) => setManageAction(event.target.value) },
              h('option', { value: 'create' }, '新建族'), h('option', { value: 'rename' }, '改名'), h('option', { value: 'merge' }, '合并'), h('option', { value: 'assign' }, '指派'), h('option', { value: 'delete' }, '删除（仅空族）'))),
            h(Field, { label: manageAction === 'assign' ? '目标族' : '族名' }, h('input', { className: 'eng-input', value: manageFamily, onChange: (event) => setManageFamily(event.target.value) })),
            manageAction === 'rename' || manageAction === 'merge' ? h(Field, { label: '新族名' }, h('input', { className: 'eng-input', value: manageNewName, onChange: (event) => setManageNewName(event.target.value) })) : null,
            manageAction === 'merge' ? h(Field, { label: '来源族（逗号分隔）' }, h('input', { className: 'eng-input', value: manageNames, onChange: (event) => setManageNames(event.target.value) })) : null,
            manageAction === 'assign' ? h(Field, { label: '经验 id（逗号分隔）' }, h('input', { className: 'eng-input', value: manageIds, onChange: (event) => setManageIds(event.target.value) })) : null),
          manageAction === 'delete' ? h('div', { className: 'eng-muted', style: { marginTop: 8 } }, '只允许删除空族；族里还有经验时先「指派」到别的族。') : null,
          h('div', { className: 'eng-modal-actions' },
            h(Button, { small: true, onClick: () => setManaging(false) }, '取消'),
            h(Button, { small: true, kind: 'primary', disabled: busy, onClick: runManage }, busy ? '处理中…' : '提交'))))
      const confirmModal = h('dialog', {
        ref: dialogRef,
        className: 'eng-dialog',
        'aria-labelledby': 'eng-backfill-title',
        onClose: () => setConfirming(false),
      },
        h('div', { className: 'eng-modal' },
          h('h3', { id: 'eng-backfill-title', className: 'eng-modal-title' }, '确认执行补族？'),
          h('div', { className: 'eng-muted', style: { marginBottom: 12 } }, '将把 ' + (preview ? preview.filled : 0) + ' 条未分族行写入 family 字段（只改族归属，不改内容/评分）。'),
          h('div', { className: 'eng-modal-actions' },
            h(Button, { small: true, onClick: () => { setConfirming(false); if (dialogRef.current && dialogRef.current.open) dialogRef.current.close() } }, '取消'),
            h(Button, { small: true, kind: 'primary', disabled: busy, onClick: () => runBackfill(false) }, busy ? '执行中…' : '确认执行'))))
      return h('div', { className: 'eng-fill' },
        data.error ? h(Banner, { bad: true }, data.error) : null,
        notice ? h(Banner, null, notice) : null,
        h('div', { className: 'eng-muted', style: { marginBottom: 10 } }, '族由模型显式创建：exp_record 带 family，首次写入即落盘；不预置族，未给族落「未分族」。'),
        h('div', { className: 'eng-card', style: { padding: 15, marginBottom: 14, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' } },
          h('span', { className: 'eng-strong' }, '族 ' + families.length + ' · 未分族 ' + unfiled),
          h('span', { style: { flex: 1 } }),
          h(Button, { small: true, onClick: () => setManaging(true) }, '管理族'),
          h(Button, { small: true, disabled: busy, onClick: () => runBackfill(true) }, busy ? '处理中…' : '预览补族'),
          h(Button, { small: true, kind: 'primary', disabled: busy || preview === null || (preview.filled || 0) === 0, onClick: () => setConfirming(true) }, '执行补族')),
        h('div', { className: 'eng-card eng-scroll', style: { padding: 0 } },
          h('table', { className: 'eng-table' },
            h('thead', null, h('tr', null, h('th', null, '族'), h('th', null, '条数'), h('th', null, '族代表'), h('th', null, '最近使用'), h('th', null, '对象链'))),
            h('tbody', null, familyRows.length === 0
              ? h('tr', null, h('td', { colSpan: 5 }, h(Empty, null, '还没有族：记录经验时填「族」（记录页），不填会落「未分族」。')))
              : familyRows))),
        h('div', { style: { marginTop: 14 } },
          h('button', {
            type: 'button',
            className: 'eng-nav-item',
            'aria-expanded': showUnfiled ? 'true' : 'false',
            onClick: () => setShowUnfiled((open) => !open),
          }, h('span', null, '未分族 ' + unfiled + ' 条'), h('span', { className: 'eng-nav-count' }, showUnfiled ? '收起' : '展开'))),
        unfiledPanel,
        refsPanel,
        previewPanel,
        manageModal,
        confirmModal)
    }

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
        h('div', { className: 'eng-muted', style: { marginBottom: 10 } }, '标签分级只用于展示与补族规则；对象面已退出标签体系（另有他用）。共 ' + total + ' 条可见经验。'),
        data.loading && !hasAny ? h(Skeleton, { rows: 5 }) : null,
        !data.loading && !hasAny ? h(Empty, null, '还没有可统计的标签') : null,
        ['direction', 'topic', 'quality'].map(facetOf))
    }

