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
      ComposerAssist,
      ComposerAssistBoundary,
      // M4 纯函数只读暴露给回归测试；不是宿主公共 API。
      __m4ComposerTest: {
        composerInputSnapshot, composerSnapshotMatches, composerHasInline, composerRulePhaseOf,
        composerRulePatch, composerErrorText, composerConflictAny, composerScopeText,
      },
      // M4 普通保护记忆纯函数与子组件，同样仅供回归测试观察，不是宿主公共 API。
      __m4MemoryTest: {
        MemoryManager, composerMemoryErrorText, composerIsUnknownOutcome, composerMemoryScopeText,
        composerMemorySourceText, composerMemoryHidden, composerMemoryFormProblem, composerMemoryFormPayload,
        composerMemoryEditProblem,
      },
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
      inject: ['slots', 'layout'],
      apply(ctx) {
        try {
          ensureStyles()
        } catch (error) {
          reportProbe('apply-throw', { errors: `styles:${error && error.message ? error.message : String(error)}` })
          throw error
        }
        const disposers = []
        const failures = []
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
          disposers.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 45, label: () => TITLE }, PanelGlyph)))
        } catch (error) { failures.push(`panellist:${error && error.message ? error.message : String(error)}`); console.error('[engram] panellist registration failed', error) }
        try {
          disposers.push(ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, Console)))
        } catch (error) { failures.push(`main:${error && error.message ? error.message : String(error)}`); console.error('[engram] main panel registration failed', error) }
        try {
          disposers.push(ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: PACKAGE_NAME }, BundleCard)))
        } catch (error) { failures.push(`card:${error && error.message ? error.message : String(error)}`); console.error('[engram] bundle card registration failed', error) }
        try {
          disposers.push(ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
            name: 'conversation.chat.assistant-actions',
            id: 'save-experience',
            order: 95,
          }, SaveExperienceAction)))
        } catch (error) { failures.push(`chat-save:${error && error.message ? error.message : String(error)}`); console.error('[engram] chat save registration failed', error) }
        // M4：只走官方输入框下方的同布局流槽；槽缺失或注册失败只记入诊断，绝不影响旧面板或发送。
        try {
          disposers.push(ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
            name: 'conversation.composer.dock',
            id: 'engram-composer-assist',
            order: 80,
          }, ComposerAssistBoundary)))
        } catch (error) { failures.push(`composer-assist:${error && error.message ? error.message : String(error)}`); console.error('[engram] composer assist registration failed', error) }
        try {
          ctx.effect(() => () => {
            for (const dispose of disposers.reverse()) {
              try { dispose() } catch (error) { console.error('[engram] dispose failed', error) }
            }
          })
        } catch (error) {
          failures.push(`effect:${error && error.message ? error.message : String(error)}`)
        }
        reportProbe('apply', { panels: disposers.length, errors: failures.join('|').slice(0, 300) })
      },
    }
  },
})
