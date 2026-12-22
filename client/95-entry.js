/* module: 95-entry */
    /**
     * 会话底部的「存入记忆图谱」按钮。
     * 聊天区可能在 shadow DOM 里，外部样式表进不去，所以全部用内联样式，
     * 尺寸/颜色/悬停都对齐旁边那些图标按钮（只留图标，不带文字和边框）。
     */
    function SaveExperienceAction(props) {
      const [state, setState] = useState('idle')
      const [hover, setHover] = useState(false)
      const [detail, setDetail] = useState('')
      const save = async (event) => {
        if (event && typeof event.stopPropagation === 'function') event.stopPropagation()
        if (state === 'busy') return null
        setState('busy')
        try {
          const receipt = await request('/chat-save', {
            method: 'POST',
            body: { sessionId: props.sessionId || '', messageId: props.messageId || '' },
          })
          setState('ok')
          window.setTimeout(() => setState('idle'), 2500)
          return receipt
        } catch (error) {
          const message = error && error.message ? String(error.message) : String(error)
          setDetail(message)
          console.error('[engram] chat-save failed', message)
          setState('err')
          window.setTimeout(() => setState('idle'), 4000)
          return null
        }
      }
      const title = state === 'ok'
        ? '已记入记忆图谱（控制台「记忆」页可查）'
        : state === 'err'
          ? `存入失败：${detail || '未知原因'}（点一下重试）`
          : '把这条对话记入记忆图谱'
      // 和宿主 MessageIconActions 完全同一套尺寸/配色（28px 盒子、6px 内边距、radius-sm、tertiary 色、hover 变色）
      const style = {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 'calc(28px + var(--dsh-content-font-delta, 0px))',
        height: 'calc(28px + var(--dsh-content-font-delta, 0px))',
        padding: '6px',
        margin: '0',
        border: 'none',
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        background: hover && state !== 'busy' ? 'var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8))' : 'transparent',
        color: state === 'err' ? 'var(--dsw-alias-state-error-primary, #d24b45)' : state === 'busy' ? 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))' : hover ? 'var(--dsw-alias-label-secondary)' : 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))',
        opacity: state === 'busy' ? 0.45 : 1,
        cursor: state === 'busy' ? 'default' : 'pointer',
        font: 'inherit',
        lineHeight: 1,
      }
      const glyph = state === 'ok'
        ? h('svg', { width: 17, height: 17, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          h('path', { d: 'M3.2 8.4 6.4 11.6 12.8 4.8' }))
        : h(EngramGlyph, { size: 17, strokeWidth: 1.5 })
      return h('button', {
        type: 'button',
        className: 'eng-save-exp',
        style,
        title,
        'aria-label': '记入记忆图谱',
        'data-state': state,
        disabled: state === 'busy',
        onClick: save,
        onMouseEnter: () => setHover(true),
        onMouseLeave: () => setHover(false),
        onFocus: () => setHover(true),
        onBlur: () => setHover(false),
      }, glyph)
    }
    return {
      // 暴露给测试：详情面板/设置页/各页面都要能单独渲染，防「点击后空白」「设置页堆成一坨」「整页滚」回归。
      // 到期复核清单：列表+批量动作，单独导出给渲染回归。
      ReviewDuePanel,
      // 标签选择器单独导出：按面分组与缺面提示都要能被渲染测试盯住（0.20.0 P0）。
      TagPicker,
      ImportSkillDialog,
      PushConflictDialog,
      Console,
      Settings,
      Overview,
      Skills,
      Recall,
      Experiences,
      Usage,
      pickAccent,
      layoutGraph,
      graphPercentile,
      GRAPH_SOLIDS,
      GRAPH_SOLID_FOR_KIND,
      GRAPH_SUN,
      GRAPH_SUN_DEFAULT,
      GRAPH_SUN_UNIVERSE,
      GRAPH_SUN_COSMOS,
      GRAPH_SUN_BAR,
      graphSolidForNode,
      drawPolyhedron,
      CommandPalette,
      ShortcutsDialog,
      toast,
      useRefreshEvent,
      Graph,
      SaveExperienceAction,
      // 0.43 新增的两个外壳组件：统一切换控件与页面抬头，都要能被渲染回归单独盯住。
      Segmented,
      PageHeader,
      Tip,
      showTipLayer,
      hideTipLayer,
      parseGradientStops,
      graphStops,
      withAlpha,
      vividColor,
      colorSaturation,
      parseAllGradientStops,
      sliceLinearGradient,
      GRAPH_PALETTES,
      inject: ['slots', 'layout', 'locale'],
      apply(ctx) {
        try {
          ensureStyles()
        } catch (error) {
          reportProbe('apply-throw', { errors: `styles:${error && error.message ? error.message : String(error)}` })
          throw error
        }
        const disposers = []
        const failures = []
        const uiSlotDisposers = { sidebarEntry: null, chatSaveAction: null, bundleCard: null }
        const bindEntry = (name, disposer) => { uiSlotDisposers[name] = typeof disposer === 'function' ? disposer : null; disposers.push(disposer) }
        function PanelGlyph(props) {
          return h(EngramGlyph, { size: props && Number(props.size) > 0 ? Number(props.size) : 16 })
        }
        function BundleCard() {
          return h('div', { className: 'eng-card', style: { padding: 16 } },
            h('div', { className: 'eng-brand-name' }, TITLE),
            h('div', { className: 'eng-muted', style: { margin: '6px 0 12px' } }, 'Engram 记忆图谱控制台：记忆 / 技能，检索、沉淀、校验；记忆由会话自动沉淀。'),
            h(Button, { kind: 'primary', onClick: () => ctx.layout.selectPanel(PANEL_ID) }, '打开记忆图谱'))
        }
        try {
          bindEntry('sidebarEntry', ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 45, label: () => TITLE }, PanelGlyph)))
        } catch (error) { failures.push(`panellist:${error && error.message ? error.message : String(error)}`); console.error('[engram] panellist registration failed', error) }
        try {
          disposers.push(ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, Console)))
        } catch (error) { failures.push(`main:${error && error.message ? error.message : String(error)}`); console.error('[engram] main panel registration failed', error) }
        try {
          bindEntry('bundleCard', ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: PACKAGE_NAME }, BundleCard)))
        } catch (error) { failures.push(`card:${error && error.message ? error.message : String(error)}`); console.error('[engram] bundle card registration failed', error) }
        try {
          bindEntry('chatSaveAction', ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
            name: 'conversation.chat.assistant-actions',
            id: 'save-experience',
            order: 95,
          }, SaveExperienceAction)))
        } catch (error) { failures.push(`chat-save:${error && error.message ? error.message : String(error)}`); console.error('[engram] chat save registration failed', error) }
        // 技能管理线：移植自 @michengai/dsh-skills-manager v1.5.19（Apache-2.0）。
        // 上游客户端 bundle 已由 tools/build-skills-manager-client.mjs 包成同一工厂内的函数，
        // 这里用宿主的同一个 ctx 调用其 apply；它自行注册 settings.section / sidebar.panellist / main 等。
        let skillsManagerApplied = false
        try {
          if (typeof __engramSkillsManagerFactory === 'function' && ctx && ctx.locale && typeof ctx.locale.register === 'function') {
            const sm = __engramSkillsManagerFactory(require)
            if (sm && typeof sm.apply === 'function') {
              const smDispose = sm.apply(ctx)
              if (typeof smDispose === 'function') disposers.push(smDispose)
              skillsManagerApplied = true
            }
          }
        } catch (error) {
          failures.push(`skills-manager:${error && error.message ? error.message : String(error)}`)
          console.error('[engram] skills-manager UI apply failed', error)
        }
        // 界面入口显隐：读 /settings 的 ui 值，关闭时注销对应槽位（保存后刷新页面生效；默认全开）。
        try {
          if (typeof fetch === 'function') {
            fetch('/exp-ui/api/settings').then((res) => res.json()).then((body) => {
              const ui = body && body.ok && body.data && body.data.ui
              if (!ui || typeof ui !== 'object') return
              if (ui.sidebarEntry === false && uiSlotDisposers.sidebarEntry) uiSlotDisposers.sidebarEntry()
              if (ui.chatSaveAction === false && uiSlotDisposers.chatSaveAction) uiSlotDisposers.chatSaveAction()
              if (ui.bundleCard === false && uiSlotDisposers.bundleCard) uiSlotDisposers.bundleCard()
              ENG_UI_FLAGS.sidebarEntry = ui.sidebarEntry !== false
              ENG_UI_FLAGS.chatSaveAction = ui.chatSaveAction !== false
              ENG_UI_FLAGS.bundleCard = ui.bundleCard !== false
              ENG_UI_FLAGS.legacySkillsPage = ui.legacySkillsPage !== false
            }).catch(() => {})
          }
        } catch (error) { console.error('[engram] ui entry settings load failed', error) }
        try {
          ctx.effect(() => () => {
            for (const dispose of disposers.reverse()) {
              try { dispose() } catch (error) { console.error('[engram] dispose failed', error) }
            }
          })
        } catch (error) {
          failures.push(`effect:${error && error.message ? error.message : String(error)}`)
        }
        reportProbe('apply', { panels: disposers.length, skillsManager: skillsManagerApplied, errors: failures.join('|').slice(0, 300) })
      },
    }
  },
})
