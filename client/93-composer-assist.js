/* module: 93-composer-assist */
    // M4 官方输入区扩展：只经 conversation.composer.dock 的 props 工作，
    // 不碰宿主 DOM、不操作键盘、不自动发送。所有数据都在组件内 state。
    const COMPOSER_EMPTY_INPUT = Object.freeze({ draft: '', attachmentIds: [], occurrences: [], draftRev: 0, phase: 'plain' })
    const COMPOSER_POLL_DELAYS = [1000, 2000, 3000, 5000, 8000, 10000]
    const COMPOSER_POLL_MAX_NETWORK_ATTEMPTS = 24
    const COMPOSER_SCOPE_LABELS = { user: '所有会话与工作区', workspace: '当前工作区', project: '当前项目' }
    const COMPOSER_POLISH_ERRORS = {
      'polish-too-long': '提示词过长，请精简后再试。',
      'polish-timeout': '优化请求超时，模型暂时没有回应，请重试。',
      'polish-empty': '没有可用的优化候选，请稍后重试。',
      'polish-unavailable': '优化服务暂时不可用，请检查是否已配置可用模型后重试。',
      'polish-cancelled': '已取消优化，原稿未改动。',
      network: '无法连接忆痕服务，请稍后重试。',
      timeout: '请求超时，请稍后重试。',
    }
    const COMPOSER_RULE_ERRORS = {
      M4_DISABLED: '忆痕保护记忆功能当前未启用，规则暂不能提交。',
      M4_NOT_MIGRATED: '记忆库尚未迁移到受保护记忆版本，规则暂不能提交。',
      M4_CONFIRMATION_REQUIRED: '此操作需要你明确确认后再执行。',
      M4_HASH_MISMATCH: '规则文本已变化，请刷新后重新确认。',
      M4_VERSION_CONFLICT: '规则版本已变化，请刷新后重试。',
      M4_RULE_NOT_PENDING: '规则当前不在待审或待确认状态，请刷新状态后再操作。',
      M4_REVIEW_NOT_PASS: '这条规则尚未处于已通过审查的状态，暂时不能按原文确认；请刷新状态。',
      M4_REVIEW_NOT_RETRYABLE: '当前存在需要你处理的歧义或冲突，不能直接重试审查；请先修改文本并确认，或对冲突作出明确选择。',
      M4_REVIEW_STALE: '规则或当前生效规则已变化，这次审查结果已过期；请重试审查。',
      M4_REVIEW_SCHEMA: '独立审查返回的结果无法校验，规则暂未生效；可以重试审查。',
      M4_REVIEW_FAILED: '独立审查未完成，规则暂未生效；可以重试审查。',
      M4_REVIEWER_UNAVAILABLE: '独立审查服务暂时不可用，规则暂未生效；请稍后重试审查。',
      M4_CONFLICT_UNRESOLVED: '这条规则仍有未处理的冲突，暂未生效；请先逐项作出明确选择。',
      M4_TARGET_REQUIRED: '需要先确定被取代或冲突的旧规则标识，请刷新状态后重试。',
      M4_TARGET_NOT_FOUND: '没有找到被取代的旧规则；请刷新状态后再决定如何处理冲突。',
      M4_TARGET_NOT_ACTIVE: '被取代的旧规则当前不是已生效状态，请刷新状态后重新选择。',
      M4_INVALID_CHOICE: '当前版本不支持这种冲突处理方式，请改用其他可选操作。',
      M4_ACTIVATION_BLOCKED: '规则尚不满足生效条件，暂未生效；请刷新状态查看还需要完成什么。',
      M4_ATOMIC_BATCH_UNAVAILABLE: '规则服务暂时无法安全地完成生效切换，规则暂未生效；请稍后重试。',
      M4_ACTOR_FORBIDDEN: '当前操作来源不能执行规则写入；请由你在输入区明确点击确认。',
      M4_INVALID_INPUT: '提交的规则内容不符合要求，请检查文本后再试。',
      M4_NOT_FOUND: '没有找到这条规则，可能已不存在或不在当前记忆库中。',
      M4_STORAGE_ERROR: '规则服务暂时无法读写规则，规则暂未生效；请稍后重试。',
      M4_RULE_SCOPE_UNSUPPORTED_FOR_RULE: '当前版本只支持记住到所有会话与工作区（用户作用域）。',
      RULE_REVIEW_PROVIDER_ERROR: '独立审查调用没有完成，规则暂未生效；可以重试审查。',
      RULE_REVIEW_TIMEOUT: '独立审查等待超时，规则暂未生效；可以重试审查。',
      RULE_REVIEW_SCHEMA: '独立审查返回的结果无法校验，规则暂未生效；可以重试审查。',
      M4_UNAVAILABLE: '规则服务暂时不可用，请稍后重试。',
      network: '无法连接忆痕服务，请稍后重试。',
      timeout: '请求超时，请稍后重试。',
    }
    const COMPOSER_CSS = `
/* M4 输入区扩展（官方 conversation.composer.dock）：全部在 .eng-composer-assist 根内，不依赖 .eng-app 的作用域变量 */
.eng-composer-assist { display: flex; flex: 1 1 100%; flex-direction: column; align-items: stretch; gap: 6px; min-width: 0; width: 100%; max-width: 100%; margin: 0; padding: 0; box-sizing: border-box; font: inherit; line-height: 1.55; color: var(--dsw-alias-label-primary, #1f2328); text-align: left; }
.eng-composer-assist *, .eng-composer-assist *::before, .eng-composer-assist *::after { box-sizing: border-box; }
.eng-ca-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-start; gap: 4px 8px; min-width: 0; width: 100%; }
.eng-ca-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-height: 26px; max-width: 100%; margin: 0; padding: 2px 9px; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, .38)); border-radius: var(--dsw-radius-sm, 6px); background: var(--dsw-alias-bg-layer-2, transparent); color: var(--dsw-alias-label-primary, #1f2328); font: inherit; font-size: inherit; line-height: 1.5; text-align: left; white-space: normal; overflow-wrap: anywhere; cursor: pointer; transition: background-color .12s ease, border-color .12s ease; }
.eng-ca-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, .12)); }
.eng-ca-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f6fed); outline-offset: 2px; }
.eng-ca-btn:disabled { opacity: .58; cursor: not-allowed; }
.eng-ca-btn[data-kind="primary"] { border-color: var(--dsw-alias-brand-primary, #2f6fed); font-weight: 600; }
.eng-ca-btn[data-kind="quiet"] { background: transparent; border-color: transparent; color: var(--dsw-alias-label-secondary, #57606a); }
.eng-ca-btn[data-kind="danger"] { border-color: var(--dsw-alias-state-error-primary, #b42318); color: var(--dsw-alias-state-error-primary, #b42318); font-weight: 600; }
.eng-ca-panel { display: block; min-width: 0; width: 100%; max-width: 100%; margin: 0; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, .38)); border-radius: 8px; background: var(--dsw-alias-bg-layer-1, transparent); color: var(--dsw-alias-label-primary, #1f2328); white-space: normal; overflow-wrap: anywhere; }
.eng-ca-panel[data-tone="attention"] { border-color: var(--dsw-alias-state-warn-primary, #9a6700); }
.eng-ca-title { display: block; margin: 0 0 3px; font-weight: 600; }
.eng-ca-text { margin: 2px 0; overflow-wrap: anywhere; }
.eng-ca-pre { margin: 3px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; font: inherit; }
.eng-ca-note { margin: 4px 0 0; color: var(--dsw-alias-label-secondary, #57606a); font-size: .92em; overflow-wrap: anywhere; }
.eng-ca-error { margin: 4px 0 0; color: var(--dsw-alias-state-error-primary, #b42318); overflow-wrap: anywhere; }
.eng-ca-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: 7px; min-width: 0; }
.eng-ca-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 8px; margin: 6px 0 0; min-width: 0; }
.eng-ca-card { min-width: 0; margin: 0; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, .38)); border-radius: 6px; background: var(--dsw-alias-bg-layer-2, transparent); }
.eng-ca-card > strong { display: block; margin-bottom: 2px; }
.eng-ca-quote { margin: 4px 0; padding: 4px 8px; border-left: 3px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, .55)); border-radius: 4px; background: var(--dsw-alias-bg-layer-2, transparent); white-space: pre-wrap; overflow-wrap: anywhere; }
.eng-ca-fieldset { margin: 8px 0 0; padding: 0; border: 0; min-width: 0; }
.eng-ca-fieldset:first-child { margin-top: 0; }
.eng-ca-legend { margin: 0 0 3px; padding: 0; font-weight: 600; }
.eng-ca-list { margin: 4px 0 0; padding-left: 18px; }
.eng-ca-list > li { margin: 2px 0; overflow-wrap: anywhere; }
.eng-ca-textarea { display: block; width: 100%; min-height: 72px; margin: 5px 0 0; padding: 6px 8px; resize: vertical; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, .38)); border-radius: 6px; background: var(--dsw-alias-bg-base, transparent); color: var(--dsw-alias-label-primary, inherit); font: inherit; font-size: inherit; line-height: 1.5; }
.eng-ca-textarea:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f6fed); outline-offset: 1px; }
.eng-ca-textarea:disabled { opacity: .58; }
.eng-ca-input, .eng-ca-select { display: block; width: 100%; min-height: 28px; margin: 3px 0 0; padding: 4px 6px; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, .38)); border-radius: 6px; background: var(--dsw-alias-bg-base, transparent); color: var(--dsw-alias-label-primary, inherit); font: inherit; font-size: inherit; line-height: 1.45; }
.eng-ca-input:focus-visible, .eng-ca-select:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f6fed); outline-offset: 1px; }
.eng-ca-input:disabled, .eng-ca-select:disabled { opacity: .58; }
.eng-ca-memory-panel { display: block; }
.eng-ca-memory-card { margin: 6px 0 0; padding: 7px 9px; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, .38)); border-radius: 6px; background: var(--dsw-alias-bg-layer-2, transparent); overflow-wrap: anywhere; }
.eng-ca-memory-card[data-hidden="true"] { border-color: var(--dsw-alias-state-warn-primary, #9a6700); }
.eng-ca-meta { display: flex; flex-wrap: wrap; gap: 2px 8px; margin: 2px 0; font-size: .92em; color: var(--dsw-alias-label-secondary, #57606a); }
.eng-ca-badge { display: inline-block; padding: 0 5px; border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, .38)); border-radius: 4px; font-size: .9em; }
.eng-ca-warn { margin: 4px 0 0; padding: 5px 7px; border-left: 3px solid var(--dsw-alias-state-warn-primary, #9a6700); color: var(--dsw-alias-label-primary, inherit); overflow-wrap: anywhere; }
.eng-ca-danger { margin: 4px 0 0; padding: 5px 7px; border-left: 3px solid var(--dsw-alias-state-error-primary, #b42318); overflow-wrap: anywhere; }
.eng-ca-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 6px 8px; min-width: 0; }
.eng-ca-label { display: block; font-size: .92em; color: var(--dsw-alias-label-secondary, #57606a); }
@media (prefers-reduced-motion: reduce) {
  .eng-composer-assist, .eng-composer-assist * { animation: none !important; transition: none !important; scroll-behavior: auto !important; }
}
`
    function composerAsArray(value) {
      if (Array.isArray(value)) return value
      if (typeof value === 'string' && value.trim() !== '') {
        try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : [] } catch { return [] }
      }
      return []
    }
    function composerInputSnapshot(input) {
      const src = input && typeof input === 'object' ? input : {}
      return {
        text: typeof src.draft === 'string' ? src.draft : '',
        draftRev: src.draftRev === undefined ? null : src.draftRev,
        phase: typeof src.phase === 'string' && src.phase !== '' ? src.phase : 'plain',
      }
    }
    function composerSnapshotMatches(snapshot, input) {
      if (!snapshot) return false
      const current = composerInputSnapshot(input)
      return current.text === snapshot.text && current.draftRev === snapshot.draftRev
    }
    function composerHasInline(input) {
      const src = input && typeof input === 'object' ? input : {}
      return composerAsArray(src.occurrences).length > 0 || composerAsArray(src.attachmentIds).length > 0
    }
    function composerErrorText(error, fallback) {
      const safeFallback = fallback || '操作失败，请稍后重试。'
      if (error === null || error === undefined) return safeFallback
      const code = error && typeof error.code === 'string' ? error.code : ''
      if (COMPOSER_POLISH_ERRORS[code]) return COMPOSER_POLISH_ERRORS[code]
      if (COMPOSER_RULE_ERRORS[code]) return COMPOSER_RULE_ERRORS[code]
      const message = typeof error === 'string' ? error : String((error && error.message) || '')
      const clean = message.trim()
      if (clean === '' || clean.length > 240 || /\n\s+at\s|\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/.test(clean)) return safeFallback
      return clean
    }
    function composerScopeText(scope, fallback) {
      const raw = typeof scope === 'string' ? scope : (scope && typeof scope === 'object' ? (scope.kind || scope.type || scope.name || '') : '')
      const kind = String(raw || fallback || 'user').toLowerCase()
      const label = COMPOSER_SCOPE_LABELS[kind]
      if (label) return label
      return String(raw || fallback || 'user')
    }
    function composerReviewOf(data) {
      const src = data && typeof data === 'object' ? data : {}
      const holder = src.latestReview && typeof src.latestReview === 'object' ? src.latestReview : (src.review && typeof src.review === 'object' ? src.review : {})
      const source = holder === src ? src : holder
      let ambiguities = composerAsArray(source.ambiguities !== undefined ? source.ambiguities : src.ambiguities)
      let conflicts = composerAsArray(source.conflicts !== undefined ? source.conflicts : src.conflicts)
      const findings = composerAsArray(source.findings !== undefined ? source.findings : src.findings)
      if (ambiguities.length === 0) ambiguities = findings.filter((item) => item && (item.kind === 'ambiguity' || item.kind === 'clarify'))
      if (conflicts.length === 0) conflicts = findings.filter((item) => item && item.kind === 'conflict')
      const errorValue = source.error !== undefined ? source.error : (src.error !== undefined ? src.error : null)
      const errorCode = source.errorCode || (errorValue && typeof errorValue === 'object' ? errorValue.code : '') || src.errorCode || ''
      const errorMessage = typeof errorValue === 'string' ? errorValue : (errorValue && typeof errorValue === 'object' ? String(errorValue.message || '') : '')
      return {
        reviewId: String(source.reviewId || src.reviewId || ''),
        status: String(source.verdict || source.status || src.reviewStatus || ''),
        summary: String(source.summary || ''),
        ambiguities,
        conflicts,
        errorCode: String(errorCode),
        errorMessage,
      }
    }
    function composerRulePhaseOf(data) {
      const src = data && typeof data === 'object' ? data : {}
      const activation = String(src.activationState || src.activation_state || '').trim().toLowerCase()
      const review = composerReviewOf(src)
      const status = String(review.status || '').trim().toLowerCase()
      if (activation === 'active') return 'active'
      if (activation === 'clarify') return 'clarify'
      if (activation === 'conflict') return 'conflict'
      if (activation === 'passed_staged') return 'passed_staged'
      if (activation === 'withdrawn' || activation === 'superseded' || activation === 'abandoned' || activation === 'released') return 'withdrawn'
      if (activation === 'failed' || activation === 'review_failed' || activation === 'error') return 'failed'
      if (activation === 'pending_review' || activation === 'pending' || activation === 'pending_submit' || activation === 'submitting') return 'pending_review'
      // 服务端把一次失败的审查尝试记为 latestReview.status='error'，规则本身的 activationState 仍是权威；不能把可重试的 pending_review 或 passed_staged 改称 failed。
      if (status === 'error' || status === 'failed' || review.errorCode !== '') return 'failed'
      // 从未知/缺省的 activation 推导时，pass 最多显示为 passed_staged，绝不冒充 active。
      if (activation === '') {
        if (status === 'pass' || status === 'passed' || status === 'passed_staged') return 'passed_staged'
        if (status === 'clarify') return 'clarify'
        if (status === 'conflict') return 'conflict'
        if (status === 'withdrawn' || status === 'cancelled' || status === 'canceled') return 'withdrawn'
      }
      return 'pending_review'
    }
    function composerRulePatch(data, previous) {
      const src = data && typeof data === 'object' ? data : {}
      const prev = previous && typeof previous === 'object' ? previous : {}
      const review = composerReviewOf(src)
      const version = src.version && typeof src.version === 'object' ? src.version : {}
      const ruleId = String(src.ruleId || src.id || prev.ruleId || '')
      const versionId = String(src.versionId || version.versionId || version.id || prev.versionId || '')
      const reviewId = String(review.reviewId || src.reviewId || prev.reviewId || '')
      const activationState = String(src.activationState || src.activation_state || prev.activationState || '')
      const activationBlockers = Array.isArray(src.activationBlockers) ? src.activationBlockers : (Array.isArray(src.blockers) ? src.blockers : [])
      const receipt = src.activationReceipt && typeof src.activationReceipt === 'object' ? src.activationReceipt : null
      const patch = {
        ruleId, versionId, reviewId, activationState,
        activationBlockers,
        blockers: activationBlockers,
        nextAction: typeof src.nextAction === 'string' ? src.nextAction : '',
        permanence: src.permanence && typeof src.permanence === 'object' ? src.permanence : null,
        activationReceipt: receipt,
        presence: src.presence !== undefined ? String(src.presence) : (prev.presence || ''),
        scope: src.scope !== undefined ? src.scope : (prev.scope !== undefined ? prev.scope : 'user'),
        text: typeof src.text === 'string' ? src.text : (typeof src.confirmedText === 'string' ? src.confirmedText : (typeof src.originalText === 'string' ? src.originalText : (prev.text || ''))),
        textHash: String(src.textHash || src.reviewedTextHash || version.textHash || version.reviewedTextHash || src.versionHash || review.textHash || prev.textHash || ''),
        summary: review.summary,
        ambiguities: review.ambiguities,
        conflicts: review.conflicts,
        reviewStatus: review.status,
        errorCode: review.errorCode,
        errorMessage: review.errorMessage,
        latestError: review.status === 'error' || review.status === 'failed' || review.errorCode !== '',
        phase: composerRulePhaseOf(src),
      }
      return Object.assign({}, prev, patch)
    }
    function composerShortHash(value) {
      const raw = String(value || '')
      return raw.length > 12 ? raw.slice(0, 12) + '…' : raw
    }
    function composerConflictAny(conflict) {
      const c = conflict && typeof conflict === 'object' ? conflict : {}
      const target = c.targetRule && typeof c.targetRule === 'object' ? c.targetRule : {}
      return {
        withRuleId: String(c.withRuleId || c.targetRuleId || c.ruleId || target.ruleId || target.id || ''),
        aspect: String(c.aspect || c.dimension || ''),
        explanation: String(c.explanation || c.consequence || c.description || ''),
        snippet: String(c.snippet || c.quote || c.existingSnippet || ''),
        targetRuleId: String(c.targetRuleId || c.withRuleId || target.ruleId || target.id || ''),
        targetText: String(c.targetRuleText || c.oldRuleText || c.existingText || c.quote || target.text || target.confirmedText || target.originalText || ''),
        targetVersionHash: String(c.targetVersionHash || c.oldVersionHash || target.versionHash || target.textHash || target.confirmedTextHash || ''),
        targetScope: c.targetScope !== undefined ? c.targetScope : (target.scope !== undefined ? target.scope : ''),
      }
    }
    async function composerWriteClipboard(text) {
      if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') throw new Error('当前环境不支持自动复制，请手动选择文本复制。')
      await navigator.clipboard.writeText(String(text))
    }
    async function composerRequest(path, options) {
      const opts = options && typeof options === 'object' ? options : {}
      const init = { method: opts.method || 'GET', headers: {} }
      if (opts.body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(opts.body)
      }
      const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 30000
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      const external = opts.signal && typeof opts.signal.addEventListener === 'function' ? opts.signal : null
      let timedOut = false
      let timer = null
      const onAbort = () => { if (controller) { try { controller.abort() } catch { /* noop */ } } }
      if (controller) {
        if (external) {
          if (external.aborted) controller.abort()
          else external.addEventListener('abort', onAbort, { once: true })
        }
        init.signal = controller.signal
        timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs)
      }
      try {
        let response
        try {
          response = await fetch(`${API}${path}`, init)
        } catch (caught) {
          if ((external && external.aborted) || (controller && controller.signal.aborted)) {
            const error = new Error(timedOut ? '请求超时' : '已取消请求')
            error.code = timedOut && !(external && external.aborted) ? 'timeout' : 'aborted'
            throw error
          }
          const error = new Error('无法连接忆痕服务')
          error.code = 'network'
          error.cause = caught
          throw error
        }
        let payload = null
        try { payload = await response.json() } catch { payload = null }
        if (!payload || payload.ok !== true) {
          const server = payload && payload.error && typeof payload.error === 'object' ? payload.error : {}
          const error = new Error(String(server.message || `请求失败（HTTP ${response.status}）`))
          error.code = server.code || 'http'
          error.status = response.status
          throw error
        }
        return payload.data
      } finally {
        if (timer !== null) clearTimeout(timer)
        if (external) external.removeEventListener('abort', onAbort)
      }
    }
    // Official slot useInput is a snapshot-selector hook (InputBar calls useInput(s => s)); keep the selector stable.
    const selectComposerInput = (state) => state || COMPOSER_EMPTY_INPUT
    function composerFallbackUseInput(_selector) {
      const ref = useRef(COMPOSER_EMPTY_INPUT)
      return ref.current
    }
    function ComposerAssistButton(props) {
      const p = props && typeof props === 'object' ? props : {}
      return h('button', {
        type: 'button', className: 'eng-ca-btn', 'data-kind': p.kind || undefined,
        disabled: p.disabled === true, onClick: p.onClick, title: p.title, 'aria-label': p.ariaLabel,
        'aria-expanded': p.expanded, 'aria-controls': p.controls,
      }, p.children)
    }
    function ComposerAssistFallback(props) {
      return h('div', { className: 'eng-composer-assist', 'data-engram': 'composer-assist' }, props && props.message ? props.message : '忆痕记忆助手暂时不可用；发送消息不受影响，可在记忆图谱面板继续使用。')
    }
    function composerTextExcerpt(text, max) {
      const raw = String(text === undefined || text === null ? '' : text)
      const limit = Number(max) > 0 ? Number(max) : 140
      return raw.length > limit ? raw.slice(0, limit) + '…' : raw
    }
    function composerOptionText(option) {
      if (typeof option === 'string') return option
      if (!option || typeof option !== 'object') return ''
      return String(option.text || option.value || option.label || '')
    }
    function composerOptionLabel(option) {
      if (typeof option === 'string') return option
      if (!option || typeof option !== 'object') return ''
      return String(option.label || option.title || option.text || option.value || '')
    }

    // 输入区助手：只读官方 useInput/inputActions，只在本组件 state 保留界面数据。
    // 服务写操作全部由用户点击触发；接受润色仅调用受支持的 setDraft。
    function ComposerAssist(props) {
      const p = props && typeof props === 'object' ? props : {}
      const useInputHook = typeof p.useInput === 'function' ? p.useInput : composerFallbackUseInput
      const input = useInputHook(selectComposerInput) || COMPOSER_EMPTY_INPUT
      const actions = p.inputActions && typeof p.inputActions === 'object' ? p.inputActions : null
      const sessionId = p.sessionId === undefined || p.sessionId === null ? '' : String(p.sessionId)
      const draft = typeof input.draft === 'string' ? input.draft : ''
      const draftRev = input.draftRev === undefined ? null : input.draftRev
      const phase = typeof input.phase === 'string' && input.phase !== '' ? input.phase : 'plain'
      const canWriteDraft = !!(actions && typeof actions.setDraft === 'function')

      const currentRef = useRef(null)
      currentRef.current = { input, actions, sessionId, draft, draftRev, phase }
      const mountedRef = useRef(true)
      const sessionRef = useRef(sessionId)
      const polishSeqRef = useRef(0)
      const polishAbortRef = useRef(null)
      const ruleSeqRef = useRef(0)
      const ruleBusyRef = useRef('')
      const ruleRequestRef = useRef(null)
      const pollRef = useRef({ token: 0, timer: null, wake: null, controller: null })
      const ruleRef = useRef(null)
      const focusTimerRef = useRef(null)
      const confirmRef = useRef(null)

      const [polish, setPolish] = useState(null)
      const [inlineConfirm, setInlineConfirm] = useState(false)
      const [showStaleCompare, setShowStaleCompare] = useState(false)
      const [copyNotice, setCopyNotice] = useState('')
      const [restore, setRestore] = useState(null)
      const [rule, setRule] = useState(null)
      ruleRef.current = rule
      const [ruleBusy, setRuleBusy] = useState('')
      const [ruleActionError, setRuleActionError] = useState('')
      const [ruleCopyNotice, setRuleCopyNotice] = useState('')
      const [decisionChoice, setDecisionChoice] = useState('')
      const [detailCollapsed, setDetailCollapsed] = useState(false)
      const [showOldFull, setShowOldFull] = useState(false)
      const [editingFinal, setEditingFinal] = useState(false)
      const [showMemoryManager, setShowMemoryManager] = useState(false)
      const [showSoftMemoryManager, setShowSoftMemoryManager] = useState(false)
      const [showTaskContinuityManager, setShowTaskContinuityManager] = useState(false)

      // ---- 生命周期：卸载/切会话时中止请求与计时器；所有临时状态仅在本组件内 ----
      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
          polishSeqRef.current += 1
          if (polishAbortRef.current) { try { polishAbortRef.current.abort() } catch { /* noop */ } polishAbortRef.current = null }
          ruleSeqRef.current += 1
          if (ruleRequestRef.current) { try { ruleRequestRef.current.abort() } catch { /* noop */ } ruleRequestRef.current = null }
          ruleBusyRef.current = ''
          if (focusTimerRef.current !== null) { clearTimeout(focusTimerRef.current); focusTimerRef.current = null }
          // 停止轮询（waitForPoll 的 timer/wake 都由 pollRef 持有）
          pollRef.current.token += 1
          if (pollRef.current.timer !== null) { clearTimeout(pollRef.current.timer); pollRef.current.timer = null }
          if (pollRef.current.controller) { try { pollRef.current.controller.abort() } catch { /* noop */ } pollRef.current.controller = null }
          if (pollRef.current.wake) { const wake = pollRef.current.wake; pollRef.current.wake = null; wake(false) }
        }
      }, [])
      useEffect(() => {
        if (sessionRef.current === sessionId) return
        sessionRef.current = sessionId
        polishSeqRef.current += 1
        if (polishAbortRef.current) { try { polishAbortRef.current.abort() } catch { /* noop */ } polishAbortRef.current = null }
        ruleSeqRef.current += 1
        if (ruleRequestRef.current) { try { ruleRequestRef.current.abort() } catch { /* noop */ } ruleRequestRef.current = null }
        ruleBusyRef.current = ''
        if (focusTimerRef.current !== null) { clearTimeout(focusTimerRef.current); focusTimerRef.current = null }
        pollRef.current.token += 1
        if (pollRef.current.timer !== null) { clearTimeout(pollRef.current.timer); pollRef.current.timer = null }
        if (pollRef.current.controller) { try { pollRef.current.controller.abort() } catch { /* noop */ } pollRef.current.controller = null }
        if (pollRef.current.wake) { const wake = pollRef.current.wake; pollRef.current.wake = null; wake(false) }
        setPolish(null); setInlineConfirm(false); setShowStaleCompare(false); setCopyNotice(''); setRestore(null)
        setRule(null); setRuleBusy(''); setRuleActionError(''); setRuleCopyNotice('')
        setDecisionChoice(''); setDetailCollapsed(false); setShowOldFull(false); setEditingFinal(false)
        setShowMemoryManager(false)
        setShowSoftMemoryManager(false)
        setShowTaskContinuityManager(false)
      }, [sessionId])

      function focusRuleConfirm() {
        if (focusTimerRef.current !== null) { clearTimeout(focusTimerRef.current); focusTimerRef.current = null }
        const focusNow = () => {
          focusTimerRef.current = null
          const node = confirmRef.current
          if (node && typeof node.focus === 'function') {
            try {
              node.focus({ preventScroll: false })
              if (typeof node.select === 'function') node.select()
            } catch { /* noop */ }
          }
        }
        if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') focusTimerRef.current = window.setTimeout(focusNow, 0)
        else focusNow()
      }

      // ---- AI 优化提示词：仅点击触发；不发送消息、不写入记忆 ----
      function dismissPolish() {
        polishSeqRef.current += 1
        if (polishAbortRef.current) { try { polishAbortRef.current.abort() } catch { /* noop */ } polishAbortRef.current = null }
        setPolish(null); setInlineConfirm(false); setShowStaleCompare(false); setCopyNotice('')
      }
      async function startPolish() {
        const cur = currentRef.current
        if (cur.phase !== 'plain' || cur.draft.trim() === '') return
        const seq = polishSeqRef.current + 1
        polishSeqRef.current = seq
        if (polishAbortRef.current) { try { polishAbortRef.current.abort() } catch { /* noop */ } polishAbortRef.current = null }
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        polishAbortRef.current = controller
        const snapshot = { text: cur.draft, draftRev: cur.draftRev }
        setInlineConfirm(false); setShowStaleCompare(false); setCopyNotice('')
        setPolish({ status: 'busy', snapshot })
        try {
          const body = { draft: snapshot.text }
          if (cur.sessionId) body.sessionId = cur.sessionId
          const data = await composerRequest('/m4/polish', { method: 'POST', body, signal: controller ? controller.signal : undefined, timeoutMs: 45000 })
          if (seq !== polishSeqRef.current || !mountedRef.current) return
          if (polishAbortRef.current === controller) polishAbortRef.current = null
          const candidate = data && typeof data.candidateText === 'string' ? data.candidateText : ''
          if (candidate.trim() === '') {
            const error = new Error('没有可用的优化候选')
            error.code = 'polish-empty'
            throw error
          }
          setPolish({ status: 'ready', snapshot, candidateText: candidate })
        } catch (caught) {
          if (seq !== polishSeqRef.current || !mountedRef.current) return
          if (polishAbortRef.current === controller) polishAbortRef.current = null
          if (caught && caught.code === 'aborted') return
          setPolish({ status: 'error', snapshot, message: composerErrorText(caught, '优化失败，请稍后重试。') })
        }
      }
      function acceptPolishCandidate(forceInline) {
        const cur = currentRef.current
        const current = polish
        if (!current || current.status !== 'ready' || !current.snapshot) return
        if (!composerSnapshotMatches(current.snapshot, cur.input) || cur.phase !== 'plain') { setInlineConfirm(false); return }
        if (!cur.actions || typeof cur.actions.setDraft !== 'function') return
        if (composerHasInline(cur.input) && forceInline !== true) { setInlineConfirm(true); return }
        try {
          cur.actions.setDraft(current.candidateText)
        } catch (caught) {
          setInlineConfirm(false)
          setPolish(Object.assign({}, current, { status: 'error', message: '替换草稿失败：' + composerErrorText(caught, '宿主未接受本次替换。') }))
          return
        }
        setRestore((prev) => {
          const originalText = prev && typeof prev.originalText === 'string' ? prev.originalText : current.snapshot.text
          const originalDraftRev = prev && prev.originalText !== undefined ? prev.originalDraftRev : current.snapshot.draftRev
          return { originalText, originalDraftRev, candidateText: current.candidateText, restored: false }
        })
        setInlineConfirm(false); setShowStaleCompare(false); setCopyNotice('')
        setPolish(Object.assign({}, current, { status: 'accepted' }))
      }
      function restoreOriginal() {
        const cur = currentRef.current
        const backup = restore
        if (!backup || cur.phase !== 'plain' || cur.draft !== backup.candidateText || !cur.actions || typeof cur.actions.setDraft !== 'function') return
        try {
          cur.actions.setDraft(backup.originalText)
          setRestore(Object.assign({}, backup, { restored: true }))
          setCopyNotice('')
        } catch (caught) {
          setCopyNotice('恢复原稿失败：' + composerErrorText(caught, '宿主未接受本次替换。'))
        }
      }
      async function copyPolishText(kind) {
        let value = ''
        if (kind === 'original' && restore) value = restore.originalText
        else if (kind === 'candidate' && polish && polish.status === 'ready' && polish.candidateText) value = polish.candidateText
        if (value === '') return
        try {
          await composerWriteClipboard(value)
          if (!mountedRef.current) return
          setCopyNotice(kind === 'original' ? '已复制原稿备份。' : '已复制优化候选。')
        } catch (caught) {
          if (!mountedRef.current) return
          setCopyNotice('复制失败：' + composerErrorText(caught, '请手动选择文本复制。'))
        }
      }

      // ---- 规则入口：提交待审、轮询、二次确认；所有写操作必须由用户点击 ----
      function commitRule(next) {
        ruleRef.current = next || null
        if (mountedRef.current) setRule(next || null)
      }
      function beginRuleAction(name) {
        if (ruleBusyRef.current) return false
        ruleBusyRef.current = name
        setRuleBusy(name)
        return true
      }
      function endRuleAction(name) {
        if (ruleBusyRef.current === name) {
          ruleBusyRef.current = ''
          if (mountedRef.current) setRuleBusy('')
        }
      }
      function stopRulePolling() {
        const state = pollRef.current
        state.token += 1
        if (state.timer !== null) { clearTimeout(state.timer); state.timer = null }
        if (state.controller) { try { state.controller.abort() } catch { /* noop */ } state.controller = null }
        if (state.wake) { const wake = state.wake; state.wake = null; wake(false) }
      }
      function waitForPoll(ms, token) {
        return new Promise((resolve) => {
          if (token !== pollRef.current.token || !mountedRef.current) { resolve(false); return }
          const state = pollRef.current
          state.wake = resolve
          state.timer = setTimeout(() => {
            state.timer = null
            if (state.wake === resolve) state.wake = null
            resolve(token === pollRef.current.token)
          }, ms)
        })
      }
      function startRulePolling(ruleId, reviewId, startRound) {
        stopRulePolling()
        if (!ruleId) return
        const token = pollRef.current.token
        const maxRounds = 18
        const run = async () => {
          let round = Math.max(0, Number(startRound) || 0)
          let failures = 0
          while (token === pollRef.current.token && mountedRef.current) {
            if (round > 0) {
              const delay = COMPOSER_POLL_DELAYS[Math.min(round - 1, COMPOSER_POLL_DELAYS.length - 1)]
              const waited = await waitForPoll(delay, token)
              if (!waited || token !== pollRef.current.token) return
            }
            // 页面不可见时只等待，不发请求；恢复可见后再取一次状态。
            while (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
              const waited = await waitForPoll(3000, token)
              if (!waited || token !== pollRef.current.token) return
            }
            if (token !== pollRef.current.token || !mountedRef.current) return
            const controller = typeof AbortController === 'function' ? new AbortController() : null
            pollRef.current.controller = controller
            try {
              const query = reviewId ? '?reviewId=' + encodeURIComponent(reviewId) : ''
              const data = await composerRequest('/m4/rules/' + encodeURIComponent(ruleId) + '/review' + query, { signal: controller ? controller.signal : undefined, timeoutMs: 15000 })
              if (pollRef.current.controller === controller) pollRef.current.controller = null
              if (token !== pollRef.current.token || !mountedRef.current) return
              const prev = ruleRef.current
              if (!prev || prev.ruleId !== ruleId) return
              const next = Object.assign({}, prev, composerRulePatch(data, prev), { pollStopped: false, pollError: '' })
              commitRule(next)
              failures = 0
              if (next.phase !== 'pending_review' || next.latestError) return
              round += 1
              if (round >= maxRounds) {
                commitRule(Object.assign({}, next, { pollStopped: true, pollError: '审查仍在进行，已停止自动刷新；规则暂未生效。可点「刷新状态」继续查看。' }))
                return
              }
            } catch (caught) {
              if (pollRef.current.controller === controller) pollRef.current.controller = null
              if (token !== pollRef.current.token || !mountedRef.current) return
              if (caught && caught.code === 'aborted') return
              failures += 1
              const code = caught && typeof caught.code === 'string' ? caught.code : ''
              const status = caught && typeof caught.status === 'number' ? caught.status : 0
              const terminal = (status >= 400 && status < 500) || ['M4_DISABLED', 'M4_NOT_MIGRATED', 'M4_UNAVAILABLE', 'M4_NOT_FOUND', 'M4_CONFIRMATION_REQUIRED', 'M4_ACTOR_FORBIDDEN'].indexOf(code) >= 0
              const prev = ruleRef.current
              if (!prev || prev.ruleId !== ruleId) return
              const detail = composerErrorText(caught, '暂时无法获取规则审查状态。')
              if (terminal || failures >= 5) {
                commitRule(Object.assign({}, prev, { pollStopped: true, pollError: terminal ? detail : '审查状态暂时无法刷新（' + detail + '）。可点「刷新状态」重试。' }))
                return
              }
              round += 1
              if (round >= maxRounds) {
                commitRule(Object.assign({}, prev, { pollStopped: true, pollError: '审查仍在进行，已停止自动刷新；规则暂未生效。可点「刷新状态」继续查看。' }))
                return
              }
            }
          }
        }
        run().catch(() => { /* 轮询只更新可见状态，不吞掉用户的显式错误提示 */ })
      }
      function pauseRulePolling() {
        if (ruleBusyRef.current) return
        stopRulePolling()
        const prev = ruleRef.current
        if (prev && prev.phase === 'pending_review') commitRule(Object.assign({}, prev, { pollStopped: true, pollError: '已停止本地刷新；服务端仍会独立完成审查，待审规则不会因此撤回，暂未生效。' }))
      }
      async function refreshRuleReview() {
        const current = ruleRef.current
        if (!current || !current.ruleId || !beginRuleAction('refresh')) return
        stopRulePolling()
        const seq = ruleSeqRef.current
        const ruleId = current.ruleId
        const reviewId = current.reviewId
        setRuleActionError('')
        try {
          const query = reviewId ? '?reviewId=' + encodeURIComponent(reviewId) : ''
          const data = await composerRequest('/m4/rules/' + encodeURIComponent(ruleId) + '/review' + query, { timeoutMs: 15000 })
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          const prev = ruleRef.current
          if (!prev || prev.ruleId !== ruleId) return
          const next = Object.assign({}, prev, composerRulePatch(data, prev), { pollStopped: false, pollError: '' })
          commitRule(next)
          if (next.phase === 'pending_review' && !next.latestError) startRulePolling(next.ruleId, next.reviewId, 1)
        } catch (caught) {
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          if (caught && caught.code === 'aborted') return
          setRuleActionError(composerErrorText(caught, '刷新审查状态失败，请稍后重试。'))
        } finally {
          if (seq === ruleSeqRef.current) endRuleAction('refresh')
        }
      }
      function dismissRule() {
        if (ruleBusyRef.current) return
        stopRulePolling()
        if (ruleRequestRef.current) { try { ruleRequestRef.current.abort() } catch { /* noop */ } ruleRequestRef.current = null }
        ruleSeqRef.current += 1
        commitRule(null)
        setRuleActionError(''); setRuleCopyNotice(''); setDecisionChoice(''); setDetailCollapsed(false); setShowOldFull(false); setEditingFinal(false)
      }
      async function startRule(text, isRetryOfSnapshot) {
        const cur = currentRef.current
        const source = typeof text === 'string' ? text : cur.draft
        if (cur.phase !== 'plain' || source.trim() === '' || !beginRuleAction('create')) return
        stopRulePolling()
        if (ruleRequestRef.current) { try { ruleRequestRef.current.abort() } catch { /* noop */ } ruleRequestRef.current = null }
        const seq = ruleSeqRef.current + 1
        ruleSeqRef.current = seq
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        ruleRequestRef.current = controller
        setDecisionChoice(''); setDetailCollapsed(false); setShowOldFull(false); setEditingFinal(false)
        setRuleActionError(''); setRuleCopyNotice('')
        commitRule({
          phase: 'creating', ruleId: '', versionId: '', reviewId: '', activationState: 'pending_review', presence: '', scope: 'user',
          text: source, textHash: '', summary: '', ambiguities: [], conflicts: [], reviewStatus: '', errorCode: '', errorMessage: '',
          snapshotText: source, snapshotDraftRev: cur.draftRev, confirmText: source, pollStopped: false, pollError: '',
        })
        try {
          const data = await composerRequest('/m4/rules', { method: 'POST', body: { text: source, scope: { kind: 'user', key: 'user' }, submit: true }, signal: controller ? controller.signal : undefined, timeoutMs: 60000 })
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          const prev = ruleRef.current || {}
          const patch = composerRulePatch(data, prev)
          const next = Object.assign({}, prev, patch, {
            snapshotText: source, snapshotDraftRev: cur.draftRev, confirmText: source, pollStopped: false, pollError: '', phase: patch.phase === 'creating' ? 'pending_review' : patch.phase,
          })
          if (!next.ruleId) {
            const error = new Error('规则服务没有返回规则标识，请稍后重试。')
            error.code = 'M4_UNAVAILABLE'
            throw error
          }
          commitRule(next)
          if (next.phase === 'pending_review' && !next.latestError) startRulePolling(next.ruleId, next.reviewId, 0)
        } catch (caught) {
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          if (caught && caught.code === 'aborted') return
          const prev = ruleRef.current || {}
          if (caught && (caught.code === 'timeout' || caught.code === 'network')) {
            // 请求超时或连接中断时没有拿到回执：服务端可能已经创建该规则，绝不能声称“暂未生效”。
            commitRule(Object.assign({}, prev, { phase: 'submit_unknown', pollStopped: true, latestError: false }))
            setRuleActionError(caught.code === 'timeout' ? '提交请求超时，审查结果未知：规则可能已创建或仍在审查；提交本身不会使其生效，仍需独立审查通过并由你在结果中另行确认。请不要立即重复提交；请先确认服务端是否已有这条规则。' : '提交时与服务端的连接中断，审查结果未知：规则可能已创建或仍在审查；提交本身不会使其生效，仍需独立审查通过并由你在结果中另行确认。请不要立即重复提交；请先确认服务端是否已有这条规则。')
          } else {
            commitRule(Object.assign({}, prev, { phase: 'submit_failed', pollStopped: true }))
            setRuleActionError(composerErrorText(caught, isRetryOfSnapshot ? '规则重新提交失败，请稍后重试。' : '规则提交失败，请稍后重试。'))
          }
        } finally {
          if (ruleRequestRef.current === controller) ruleRequestRef.current = null
          if (seq === ruleSeqRef.current) endRuleAction('create')
        }
      }
      async function retryRuleReview() {
        const current = ruleRef.current
        if (!current || !current.ruleId || !current.versionId || !beginRuleAction('retry')) return
        stopRulePolling()
        const seq = ruleSeqRef.current
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        ruleRequestRef.current = controller
        setRuleActionError('')
        try {
          const data = await composerRequest('/m4/rules/' + encodeURIComponent(current.ruleId) + '/review/retry', { method: 'POST', body: { versionId: current.versionId }, signal: controller ? controller.signal : undefined, timeoutMs: 60000 })
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          const prev = ruleRef.current
          if (!prev || prev.ruleId !== current.ruleId) return
          const next = Object.assign({}, prev, composerRulePatch(data, prev), { pollStopped: false, pollError: '' })
          commitRule(next)
          if (next.phase === 'pending_review' && !next.latestError) startRulePolling(next.ruleId, next.reviewId, 0)
        } catch (caught) {
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          if (caught && caught.code === 'aborted') return
          setRuleActionError(composerErrorText(caught, '重试审查失败，请稍后重试。'))
        } finally {
          if (ruleRequestRef.current === controller) ruleRequestRef.current = null
          if (seq === ruleSeqRef.current) endRuleAction('retry')
        }
      }
      function composerActivationRequestId(current) {
        // One idempotency key per exact binding (rule/version/review/text hash).
        // A timeout keeps the key so an explicit retry cannot activate twice or
        // mint a second pin; a refreshed/new binding gets a new key.
        const key = [current.ruleId, current.versionId, current.reviewId, current.textHash].join('\u0000')
        if (current.activationIntent && current.activationIntent.key === key) return current.activationIntent.requestId
        let random = ''
        try { random = typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : String(Date.now()) + '-' + String(Math.random()).slice(2) } catch { random = String(Date.now()) + '-' + String(Math.random()).slice(2) }
        return 'm4-act-' + random
      }
      async function confirmActivationRule() {
        const current = ruleRef.current
        if (!current || !current.ruleId) return
        // beginRuleAction is synchronous and single-flight: double clicks or other
        // rule actions cannot start a second request. This handler never calls a
        // model, never edits the draft, and never sends a chat message.
        if (!beginRuleAction('activate')) return
        const failBeforeRequest = (message) => { setRuleActionError(message); endRuleAction('activate') }
        if (current.phase !== 'passed_staged' || current.activationState !== 'passed_staged') return failBeforeRequest('规则当前不在“已通过审查、尚未生效”的状态，请刷新状态后再确认。')
        if (typeof current.snapshotText !== 'string' || draft !== current.snapshotText) return failBeforeRequest('当前草稿已变化；这次确认只适用于原规则文本，请重新提交审查。')
        const blockers = composerAsArray(current.activationBlockers || current.blockers)
        if (blockers.length > 0) return failBeforeRequest('当前仍有阻止规则生效的问题，请先按下方说明处理后再确认。')
        if (!current.versionId || !current.reviewId || !current.textHash) return failBeforeRequest('缺少版本、独立审查或文本哈希回执，请刷新状态后重试。')
        stopRulePolling()
        const seq = ruleSeqRef.current
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        ruleRequestRef.current = controller
        const requestId = composerActivationRequestId(current)
        commitRule(Object.assign({}, current, { activationIntent: { key: [current.ruleId, current.versionId, current.reviewId, current.textHash].join('\u0000'), requestId } }))
        setRuleActionError('')
        try {
          const data = await composerRequest('/m4/rules/' + encodeURIComponent(current.ruleId) + '/activation/confirm', { method: 'POST', body: { versionId: current.versionId, textHash: current.textHash, reviewId: current.reviewId, confirm: true, requestId }, signal: controller ? controller.signal : undefined, timeoutMs: 60000 })
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          const prev = ruleRef.current
          if (!prev || prev.ruleId !== current.ruleId) return
          const receipt = data && typeof data === 'object' ? data.activationReceipt : null
          const confirmed = Boolean(data && data.activated === true && data.activationState === 'active' && data.versionId === current.versionId && data.reviewId === current.reviewId && data.textHash === current.textHash && receipt && typeof receipt === 'object')
          if (!confirmed) {
            // Never show success optimistically from a partial/mismatched reply.
            setRuleActionError('生效回执不完整或与当前规则版本不一致；规则未显示为已生效，请刷新状态核对。')
            return
          }
          const next = Object.assign({}, prev, composerRulePatch(data, prev), { pollStopped: false, pollError: '', activationNotice: receipt.alreadyActive === true ? '规则服务已确认：这条规则此前已生效（同一版本与审查），本次未重复添加保护。' : '规则服务已确认生效；现在才会进入受保护规则。' })
          commitRule(next)
        } catch (caught) {
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          if (caught && caught.code === 'aborted') return
          const code = caught && caught.code
          if (code === 'timeout' || code === 'network') setRuleActionError('确认请求结果未知：规则尚未在本页显示为已生效。请点“刷新状态”读取服务端权威状态；如仍待确认，可再次点击确认（会复用同一请求标识，不会重复添加保护）。')
          else setRuleActionError(composerErrorText(caught, '确认生效失败，规则尚未在本页显示为已生效；请刷新状态后重试。'))
        } finally {
          if (ruleRequestRef.current === controller) ruleRequestRef.current = null
          if (seq === ruleSeqRef.current) endRuleAction('activate')
        }
      }
      function ruleConfirmBlockedReason(current) {
        if (!current || !current.ruleId) return '规则服务尚未返回规则标识。'
        if (ruleBusyRef.current) return '正在处理上一步操作，请稍候。'
        const text = String(current.confirmText || '')
        if (text.trim() === '') return '最终文本不能为空。'
        if (text.trim() === String(current.text || current.snapshotText || '').trim()) return '最终文本与已提交版本相同；请先修改措辞或点选候选，再确认复审。'
        return ''
      }
      async function confirmFinalRule() {
        const current = ruleRef.current
        if (!current || ruleConfirmBlockedReason(current) !== '' || !beginRuleAction('confirm')) return
        const confirmedText = String(current.confirmText || '')
        stopRulePolling()
        const seq = ruleSeqRef.current
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        ruleRequestRef.current = controller
        setRuleActionError('')
        try {
          const data = await composerRequest('/m4/rules/' + encodeURIComponent(current.ruleId) + '/confirm', { method: 'POST', body: { baseVersionId: current.versionId, confirmedText, confirm: true }, signal: controller ? controller.signal : undefined, timeoutMs: 60000 })
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          const prev = ruleRef.current
          if (!prev || prev.ruleId !== current.ruleId) return
          const next = Object.assign({}, prev, composerRulePatch(data, prev), { text: typeof data.text === 'string' ? data.text : confirmedText, confirmText: confirmedText, decisionGuidance: '', decisionChoice: '', pollStopped: false, pollError: '' })
          commitRule(next)
          setDecisionChoice(''); setEditingFinal(false)
          if (next.phase === 'pending_review' && !next.latestError) startRulePolling(next.ruleId, next.reviewId, 0)
        } catch (caught) {
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          if (caught && caught.code === 'aborted') return
          setRuleActionError(composerErrorText(caught, '确认并复审失败，请稍后重试。'))
        } finally {
          if (ruleRequestRef.current === controller) ruleRequestRef.current = null
          if (seq === ruleSeqRef.current) endRuleAction('confirm')
        }
      }
      async function arbitrateRule(findingId, choice) {
        const current = ruleRef.current
        if (!current || !current.ruleId || !current.versionId || !current.reviewId || !findingId || !beginRuleAction('arbitrate')) return
        stopRulePolling()
        const seq = ruleSeqRef.current
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        ruleRequestRef.current = controller
        setRuleActionError('')
        let targetRuleId
        if (choice === 'supersede_old' || choice === 'exception_to_old') {
          const conflict = composerAsArray(current.conflicts).find((item) => item && String(item.findingId || '') === String(findingId))
          const info = composerConflictAny(conflict)
          targetRuleId = info.withRuleId || info.targetRuleId
        }
        const body = { versionId: current.versionId, reviewId: current.reviewId, findingId, choice, confirm: true }
        if (targetRuleId) body.targetRuleId = targetRuleId
        try {
          const data = await composerRequest('/m4/rules/' + encodeURIComponent(current.ruleId) + '/arbitrate', { method: 'POST', body, signal: controller ? controller.signal : undefined, timeoutMs: 60000 })
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          const prev = ruleRef.current
          if (!prev || prev.ruleId !== current.ruleId) return
          const next = Object.assign({}, prev, composerRulePatch(data, prev), { pollStopped: false, pollError: '' })
          next.blockers = Array.isArray(data && data.blockers) ? data.blockers : []
          let guidance = ''
          if (data && data.requiresCoordinatedEdit) {
            guidance = '已记录你的选择。旧规则仍然生效；请修改下方最终文本并确认复审，按服务端协调确认流程完成后才会改变旧规则。'
            next.requiresCoordinatedEdit = true
          } else if (data && data.requiresFinalConfirmation) {
            guidance = '已记录你的选择。当前规则仍未生效；请修改下方最终文本，再确认并复审。'
          } else if (data && data.requiresMoreDecisions) {
            guidance = '已记录这次选择，但仍有冲突需要逐项确认；新规则尚未生效，旧规则仍然生效。'
          } else if (data && data.activated === false && next.blockers.length > 0) {
            // 服务端明确报告“未激活 + 阻止项”，即使投影里的激活状态看似已到 active，也绝不能显示成功。
            next.phase = 'activation_blocked'
            guidance = '你的选择已记录，但规则尚未生效：服务端报告生效条件未全部满足。请先处理下列阻止项；旧规则是否改变以服务端状态为准。'
          } else if (data && data.activated === false && next.phase === 'passed_staged') {
            guidance = '你的选择已记录；独立审查通过后规则也只是“已通过审查、尚未生效”，还需你在上方明确点击“确认启用此规则”。'
          } else if (data && data.activated === true && next.phase === 'active') {
            guidance = '已按你的明确选择完成确认，规则服务报告为已生效。'
          } else if (next.phase === 'pending_review') {
            guidance = '已记录这次选择，正在重新独立审查；新规则尚未生效，旧规则仍保持原状态。'
          }
          next.decisionGuidance = guidance
          commitRule(next)
          setDecisionChoice('')
          if (next.requiresCoordinatedEdit) setEditingFinal(true)
          if (next.phase === 'pending_review' && !next.latestError && !next.requiresCoordinatedEdit) startRulePolling(next.ruleId, next.reviewId, 0)
        } catch (caught) {
          if (seq !== ruleSeqRef.current || !mountedRef.current) return
          if (caught && caught.code === 'aborted') return
          setRuleActionError(composerErrorText(caught, '确认选择失败，请稍后重试。'))
        } finally {
          if (ruleRequestRef.current === controller) ruleRequestRef.current = null
          if (seq === ruleSeqRef.current) endRuleAction('arbitrate')
        }
      }
      async function copyRuleText(kind, value) {
        if (typeof value !== 'string' || value === '') return
        try {
          await composerWriteClipboard(value)
          if (!mountedRef.current) return
          setRuleCopyNotice(kind === 'original' ? '已复制原稿备份。' : '已复制规则文本。')
        } catch (caught) {
          if (!mountedRef.current) return
          setRuleCopyNotice('复制失败：' + composerErrorText(caught, '请手动选择文本复制。'))
        }
      }

      // ---- 渲染：AI 优化提示词（候选仅为文本节点；接受前复核快照与宿主状态） ----
      function renderPolish() {
        const nodes = []
        if (restore) {
          const atOriginal = draft === restore.originalText && phase === 'plain'
          const canRestore = draft === restore.candidateText && phase === 'plain' && canWriteDraft
          let note = '已采用优化候选；只有当前草稿仍等于该候选时才能恢复首次原稿（仅文字，不会恢复内联引用或附件）。'
          if (restore.restored && atOriginal) note = '已恢复原稿（仅文字；内联引用与附件不会随之恢复）。'
          else if (!canRestore) note = '当前草稿已继续编辑，恢复入口已隐藏；首次原稿备份仍可复制（仅文字）。'
          const children = [
            h('div', { key: 'title', className: 'eng-ca-title' }, '草稿原稿备份'),
            h('div', { key: 'note', className: 'eng-ca-note' }, note),
          ]
          if (restore.restored && atOriginal) children.push(h('div', { key: 'restored', className: 'eng-ca-note', role: 'status', 'aria-live': 'polite' }, '原稿已恢复。'))
          const buttons = []
          if (canRestore && !(restore.restored && atOriginal)) buttons.push(h(ComposerAssistButton, { key: 'restore', kind: 'primary', onClick: restoreOriginal, disabled: !canWriteDraft, title: canWriteDraft ? '仅恢复原稿文字，不恢复内联引用或附件；不会自动发送。' : '当前宿主未提供写回草稿能力。' }, '恢复原稿'))
          if (draft !== restore.originalText) buttons.push(h(ComposerAssistButton, { key: 'copy-orig', kind: 'quiet', onClick: () => { copyPolishText('original') } }, '复制原稿'))
          children.push(h('div', { key: 'actions', className: 'eng-ca-actions' }, buttons))
          nodes.push(h('div', { key: 'restore', className: 'eng-ca-panel', role: 'group', 'aria-label': '草稿原稿备份' }, children))
        }
        if (copyNotice) nodes.push(h('div', { key: 'copy-notice', className: 'eng-ca-note', role: 'status', 'aria-live': 'polite' }, copyNotice))
        if (!polish) return nodes.length > 0 ? nodes : null
        const item = polish
        if (item.status === 'busy') {
          nodes.push(h('div', { key: 'polish', className: 'eng-ca-panel', role: 'status', 'aria-live': 'polite' },
            h('div', { className: 'eng-ca-title' }, '正在优化当前草稿…'),
            h('div', { className: 'eng-ca-note' }, '只把点击时的草稿交给已配置的模型；不会发送消息，也不会写入记忆。你可以取消，原稿不会改动。')))
          return nodes
        }
        if (item.status === 'error') {
          nodes.push(h('div', { key: 'polish', className: 'eng-ca-panel', 'data-tone': 'attention', role: 'alert' },
            h('div', { className: 'eng-ca-title' }, '优化未完成'),
            h('div', { className: 'eng-ca-error' }, item.message || '优化失败，请稍后重试。'),
            h('div', { className: 'eng-ca-note' }, '原稿未改动；可重试或关闭提示。'),
            h('div', { className: 'eng-ca-actions' },
              h(ComposerAssistButton, { kind: 'primary', onClick: startPolish, disabled: phase !== 'plain' || draft.trim() === '' || polishing, title: phase !== 'plain' ? '当前宿主处于提交/裁决/发送中，暂不能替换草稿。' : (draft.trim() === '' ? '先写点内容' : '优化当前最新草稿') }, polishing ? '正在优化…' : '重新优化'),
              h(ComposerAssistButton, { kind: 'quiet', onClick: dismissPolish }, '关闭提示'))))
          return nodes
        }
        if (item.status === 'accepted') {
          nodes.push(h('div', { key: 'polish', className: 'eng-ca-panel', role: 'status', 'aria-live': 'polite' },
            h('div', { className: 'eng-ca-title' }, '已替换当前草稿'),
            h('div', { className: 'eng-ca-note' }, '没有发送消息，也没有写入记忆；只有你手动发送消息后，对话才会变化。恢复入口只在草稿仍等于已采用候选时提供。')))
          return nodes
        }
        if (item.status === 'ready' && item.snapshot) {
          const stale = !composerSnapshotMatches(item.snapshot, input)
          const nonPlain = phase !== 'plain'
          const inline = composerHasInline(input)
          if (stale) {
            const children = [
              h('div', { key: 'title', className: 'eng-ca-title' }, '这份优化候选属于旧稿'),
              h('div', { key: 'text', className: 'eng-ca-text' }, '你已在优化期间修改草稿，候选与当前草稿不一致；它不能替换当前草稿。'),
            ]
            if (showStaleCompare) {
              children.push(h('div', { key: 'cols', className: 'eng-ca-columns' },
                h('div', { className: 'eng-ca-card' }, h('strong', null, '点击时快照'), h('pre', { className: 'eng-ca-pre' }, item.snapshot.text)),
                h('div', { className: 'eng-ca-card' }, h('strong', null, '旧候选'), h('pre', { className: 'eng-ca-pre' }, item.candidateText))))
            }
            children.push(h('div', { key: 'actions', className: 'eng-ca-actions' },
              h(ComposerAssistButton, { key: 'toggle', onClick: () => setShowStaleCompare(!showStaleCompare), expanded: showStaleCompare }, showStaleCompare ? '收起对照' : '查看对照'),
              h(ComposerAssistButton, { key: 'copy', kind: 'quiet', onClick: () => { copyPolishText('candidate') } }, '复制旧候选'),
              h(ComposerAssistButton, { key: 'retry', kind: 'primary', onClick: startPolish, disabled: nonPlain, title: nonPlain ? '当前宿主处于提交/裁决/发送中，暂不能重新优化。' : '对当前最新稿重新优化' }, '对当前最新稿重新优化'),
              h(ComposerAssistButton, { key: 'drop', kind: 'quiet', onClick: dismissPolish }, '丢弃')))
            nodes.push(h('div', { key: 'polish', className: 'eng-ca-panel', 'data-tone': 'attention', role: 'alert' }, children))
            return nodes
          }
          const children = [
            h('div', { key: 'title', className: 'eng-ca-title' }, 'AI 优化候选（尚未采用）'),
            h('div', { key: 'note', className: 'eng-ca-note' }, '对照点击时的原稿与候选；不会发送消息，也不会写入记忆。'),
            h('div', { key: 'cols', className: 'eng-ca-columns' },
              h('div', { className: 'eng-ca-card' }, h('strong', null, '原稿'), h('pre', { className: 'eng-ca-pre' }, item.snapshot.text)),
              h('div', { className: 'eng-ca-card' }, h('strong', null, '优化候选'), h('pre', { className: 'eng-ca-pre' }, item.candidateText))),
          ]
          if (!canWriteDraft) children.push(h('div', { key: 'no-write', className: 'eng-ca-error', role: 'alert' }, '当前宿主输入区未提供写回草稿的能力；候选只能复制，不能替换。'))
          if (nonPlain) children.push(h('div', { key: 'phase', className: 'eng-ca-error', role: 'status' }, '当前宿主处于提交/裁决/发送中，暂不能替换草稿。'))
          if (inline) children.push(h('div', { key: 'inline', className: 'eng-ca-note' }, '当前草稿含内联引用或附件：整稿写回可能移除它们，替换前需要你再次确认。'))
          const actionButtons = []
          if (canWriteDraft) {
            actionButtons.push(h(ComposerAssistButton, {
              key: 'accept', kind: 'primary', onClick: () => acceptPolishCandidate(false),
              disabled: nonPlain,
              title: nonPlain ? '当前宿主处于提交/裁决/发送中，暂不能替换草稿。' : (inline ? '需要再次确认后才会替换' : '仅替换当前草稿，不发送消息'),
            }, inline ? '替换草稿…' : '替换草稿'))
          }
          actionButtons.push(h(ComposerAssistButton, { key: 'copy', onClick: () => { copyPolishText('candidate') } }, '复制候选'))
          actionButtons.push(h(ComposerAssistButton, { key: 'retry', kind: 'quiet', onClick: startPolish, disabled: nonPlain, title: nonPlain ? '当前宿主处于提交/裁决/发送中，暂不能重新优化。' : '基于当前草稿重新请求一次优化' }, '重新优化'))
          actionButtons.push(h(ComposerAssistButton, { key: 'cancel', kind: 'quiet', onClick: dismissPolish }, '取消'))
          children.push(h('div', { key: 'actions', className: 'eng-ca-actions' }, actionButtons))
          if (inlineConfirm && !nonPlain && canWriteDraft) {
            const count = composerAsArray(input.occurrences).length + composerAsArray(input.attachmentIds).length
            children.push(h('div', { key: 'confirm', className: 'eng-ca-card', 'data-tone': 'attention', role: 'alert' },
              h('strong', null, '再次确认替换含内联内容的草稿'),
              h('div', { className: 'eng-ca-text' }, '当前草稿含有 ' + String(count) + ' 处内联引用或附件。整稿写回可能清除这些内联内容，且草稿写回不会自动保存；替换后不会自动发送消息。'),
              h('div', { className: 'eng-ca-actions' },
                h(ComposerAssistButton, { kind: 'primary', onClick: () => acceptPolishCandidate(true) }, '仍然替换草稿'),
                h(ComposerAssistButton, { kind: 'quiet', onClick: () => setInlineConfirm(false) }, '取消替换'))))
          }
          nodes.push(h('div', { key: 'polish', className: 'eng-ca-panel', role: 'region', 'aria-label': 'AI 优化候选对照' }, children))
          return nodes
        }
        return nodes.length > 0 ? nodes : null
      }
      // ---- 渲染：保护记忆规则审查（入口只在工具栏；只有明确点击确认才写回规则服务） ----
      function renderRule() {
        const r = rule
        if (!r) return null
        const cur = currentRef.current
        const rulePhase = typeof r.phase === 'string' && r.phase !== '' ? r.phase : 'pending_review'
        const busy = ruleBusy || ruleBusyRef.current || ''
        const plainNow = cur.phase === 'plain'
        const draftEmpty = cur.draft.trim() === ''
        const canResubmitNow = plainNow && !draftEmpty && busy === ''
        const resubmitTitle = !plainNow ? '当前宿主处于提交/裁决/发送中，暂不能提交规则审查。' : (draftEmpty ? '先写点内容' : '按当前草稿新建一条待审规则；旧规则结论不会改变。')
        const ruleBound = typeof r.snapshotText === 'string' && draft === r.snapshotText
        const oldDraft = ['pending_review', 'clarify', 'conflict', 'passed_staged', 'failed', 'submit_failed'].indexOf(rulePhase) >= 0 && !ruleBound
        const parts = []
        const titleOf = (phase, latestError) => {
          if (phase === 'creating') return '正在提交规则审查…'
          if (phase === 'submit_failed') return '规则提交失败，暂未生效'
          if (phase === 'submit_unknown') return '提交结果未知，请先核对'
          if (phase === 'pending_review') return latestError ? '规则审查暂未完成，暂未生效' : '规则审查进行中，暂未生效'
          if (phase === 'clarify') return '这条规则有歧义，暂未生效'
          if (phase === 'conflict') return '与已生效规则冲突，暂未生效'
          if (phase === 'passed_staged') return '已通过审查，尚未生效'
          if (phase === 'active') return '已生效'
          if (phase === 'activation_blocked') return '尚未生效：生效条件未全部满足'
          if (phase === 'withdrawn') return '此规则已撤回，不会生效'
          if (phase === 'failed') return '规则审查未完成，暂未生效'
          return '规则状态待确认，暂未生效'
        }
        parts.push(h('div', { key: 'rule-title', className: 'eng-ca-title' }, titleOf(rulePhase, r.latestError === true)))
        if (r.ruleId) {
          parts.push(h('div', { key: 'rule-id', className: 'eng-ca-note' }, '规则标识：' + composerShortHash(r.ruleId) + ' · 作用域：' + composerScopeText(r.scope)))
        }
        if (ruleActionError) parts.push(h('div', { key: 'rule-error', className: 'eng-ca-error', role: 'alert' }, ruleActionError))

        // 文本相等为主、draftRev 仅辅助：草稿被改后旧结论只保留展示，不提供针对旧文本的确认/生效动作。
        if (oldDraft) {
          const oldSummary = r.summary ? '旧结论摘要：' + r.summary : '旧结论仅针对提交时的文本。'
          if (rulePhase === 'failed' || rulePhase === 'submit_failed') {
            const oldReason = ruleActionError || COMPOSER_RULE_ERRORS[r.errorCode] || ''
            if (oldReason) parts.push(h('div', { key: 'old-reason', className: 'eng-ca-note' }, '旧稿审查问题：' + oldReason))
          }
          if (typeof r.snapshotText === 'string' && r.snapshotText !== '') {
            parts.push(h('div', { key: 'old-text', className: 'eng-ca-card' }, h('strong', null, '提交时的旧稿'), h('pre', { className: 'eng-ca-pre' }, r.snapshotText)))
          }
          parts.push(h('div', { key: 'old-draft', className: 'eng-ca-card', 'data-tone': 'attention', role: 'alert' },
            h('strong', null, '以下结论属于旧稿，不适用于当前草稿'),
            h('div', { className: 'eng-ca-text' }, '当前草稿已在提交后变化。' + oldSummary + ' 如需审查当前草稿，请由你点击下方按钮重新提交；不会自动重提，也不会改动旧规则。')))
          parts.push(h('div', { key: 'old-actions', className: 'eng-ca-actions' },
            h(ComposerAssistButton, { key: 'resubmit-current', kind: 'primary', onClick: () => { startRule(undefined, false) }, disabled: !canResubmitNow, title: resubmitTitle }, busy === 'create' ? '正在提交当前草稿…' : '按当前草稿重新提交审查'),
            h(ComposerAssistButton, { key: 'close-old', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
          if (ruleCopyNotice) parts.push(h('div', { key: 'rule-copy', className: 'eng-ca-note', role: 'status', 'aria-live': 'polite' }, ruleCopyNotice))
          return h('div', { key: 'rule-panel', className: 'eng-ca-panel', 'data-tone': 'attention', role: 'region', 'aria-label': '保护记忆规则审查' }, parts)
        }

        if (rulePhase === 'creating') {
          const pendingText = typeof r.snapshotText === 'string' ? r.snapshotText : (r.text || '')
          if (pendingText) parts.push(h('pre', { key: 'creating-text', className: 'eng-ca-pre' }, pendingText))
          parts.push(h('div', { key: 'creating-status', className: 'eng-ca-note', role: 'status', 'aria-live': 'polite' }, '正在提交为待审规则，尚未生效；只有审查通过并经你明确确认后才会生效。'))
        } else if (rulePhase === 'submit_failed') {
          const pendingText = typeof r.snapshotText === 'string' ? r.snapshotText : (r.text || '')
          parts.push(h('div', { key: 'submit-failed-text', className: 'eng-ca-error', role: 'alert' }, ruleActionError || '规则提交失败，请稍后重试；暂未生效。'))
          if (pendingText) parts.push(h('div', { key: 'submit-failed-src', className: 'eng-ca-card' }, h('strong', null, '尝试提交的文本'), h('pre', { className: 'eng-ca-pre' }, pendingText)))
          parts.push(h('div', { key: 'submit-failed-actions', className: 'eng-ca-actions' },
            h(ComposerAssistButton, { key: 'retry-submit', kind: 'primary', onClick: () => { startRule(r.snapshotText, true) }, disabled: busy !== '' || !plainNow, title: plainNow ? '重新提交这段文本审查，不会自动发送消息。' : '当前宿主处于提交/裁决/发送中，暂不能提交规则审查。' }, '重新提交审查'),
            h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
        } else if (rulePhase === 'submit_unknown') {
          parts.push(h('div', { key: 'unknown-submit-status', className: 'eng-ca-error', role: 'alert' }, ruleActionError || '提交结果未知：服务端可能已经创建这条规则。'))
          if (r.snapshotText || r.text) parts.push(h('div', { key: 'unknown-submit-src', className: 'eng-ca-card' }, h('strong', null, '本次提交的文本'), h('pre', { className: 'eng-ca-pre' }, r.snapshotText || r.text)))
          parts.push(h('div', { key: 'unknown-submit-note', className: 'eng-ca-note' }, '当前页面没有收到提交回执，无法确认规则是否已创建或仍在审查；提交本身不会使规则生效，之后仍需独立审查通过并由你在结果中另行确认。页面不会自动重试。请先关闭提示并核对服务端是否已有这条规则，再决定是否重新提交，以免创建重复规则。'))
          parts.push(h('div', { key: 'unknown-submit-actions', className: 'eng-ca-actions' },
            h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
        } else if (rulePhase === 'pending_review') {
          // latestError 表示最近一次独立审查已返回失败回执：此时没有自动轮询，不能继续显示“进行中”或无效的“停止刷新”。
          if (r.latestError) {
            parts.push(h('div', { key: 'pending-status', className: 'eng-ca-text', role: 'status', 'aria-live': 'polite' }, busy === 'refresh' ? '正在读取最新审查状态，规则暂未生效…' : '上次独立审查未完成，规则暂未生效。'))
            parts.push(h('div', { key: 'pending-latest-error', className: 'eng-ca-error', role: 'alert' }, COMPOSER_RULE_ERRORS[r.errorCode] || '最近一次独立审查没有完成，规则暂未生效；可以重试审查。'))
          } else if (r.pollStopped && r.pollError) {
            parts.push(h('div', { key: 'pending-status', className: 'eng-ca-text', role: 'status', 'aria-live': 'polite' }, r.pollError))
          } else {
            parts.push(h('div', { key: 'pending-status', className: 'eng-ca-text', role: 'status', 'aria-live': 'polite' }, busy === 'refresh' ? '正在刷新审查状态，规则暂未生效…' : '正在独立审查这条规则，暂未生效…'))
          }
          if (r.snapshotText) parts.push(h('pre', { key: 'pending-text', className: 'eng-ca-pre' }, r.snapshotText))
          const pendingNote = r.latestError
            ? '这次审查没有产生生效结论，当前没有自动轮询，也不会自动重试；服务端仍保留这条待审规则，尚未生效。点击「重试审查」才会发起新一轮审查，「刷新状态」只读取最新结果。'
            : (r.pollStopped ? '本页已停止自动刷新；这不会撤回服务端待审规则，也不代表审查已经结束。规则暂未生效，可点「刷新状态」查看最新结果。' : '审查在服务端独立进行；关闭提示或停止刷新只停止本页更新，不会撤回待审规则。')
          parts.push(h('div', { key: 'pending-note', className: 'eng-ca-note' }, pendingNote))
          const pendingButtons = []
          if (r.latestError) pendingButtons.push(h(ComposerAssistButton, { key: 'retry', kind: 'primary', onClick: retryRuleReview, disabled: busy !== '' || !r.ruleId || !r.versionId || ruleBusyRef.current === 'create' }, busy === 'retry' ? '正在重试审查…' : '重试审查'))
          if (!r.latestError && !r.pollStopped) pendingButtons.push(h(ComposerAssistButton, { key: 'pause', onClick: pauseRulePolling, disabled: busy !== '' }, '停止刷新'))
          if (r.latestError || r.pollStopped) pendingButtons.push(h(ComposerAssistButton, { key: 'refresh', kind: r.latestError ? 'quiet' : 'primary', onClick: refreshRuleReview, disabled: busy !== '' || !r.ruleId }, busy === 'refresh' ? '正在刷新…' : '刷新状态'))
          pendingButtons.push(h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示'))
          parts.push(h('div', { key: 'pending-actions', className: 'eng-ca-actions' }, pendingButtons))
        } else if (rulePhase === 'failed') {
          const reason = COMPOSER_RULE_ERRORS[r.errorCode] || ''
          parts.push(h('div', { key: 'failed-msg', className: 'eng-ca-error', role: 'alert' }, ruleActionError || '独立审查没有完成，规则仍不会生效。'))
          if (reason) parts.push(h('div', { key: 'failed-detail', className: 'eng-ca-note' }, reason))
          if (r.text || r.snapshotText) parts.push(h('pre', { key: 'failed-text', className: 'eng-ca-pre' }, r.snapshotText || r.text))
          parts.push(h('div', { key: 'failed-actions', className: 'eng-ca-actions' },
            h(ComposerAssistButton, { key: 'retry', kind: 'primary', onClick: retryRuleReview, disabled: busy !== '' || !r.ruleId || !r.versionId }, busy === 'retry' ? '正在重试审查…' : '重试审查'),
            h(ComposerAssistButton, { key: 'refresh', kind: 'quiet', onClick: refreshRuleReview, disabled: busy !== '' || !r.ruleId }, busy === 'refresh' ? '正在刷新…' : '刷新状态'),
            h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
        } else if (rulePhase === 'passed_staged') {
          const stagedBlockers = composerAsArray(r.activationBlockers || r.blockers)
          parts.push(h('div', { key: 'staged-status', className: 'eng-ca-text', role: 'status', 'aria-live': 'polite' }, stagedBlockers.length > 0 ? '已通过独立审查，但尚未生效：仍有阻止生效的问题，当前不能确认启用。' : '已通过独立审查，尚未生效。审查通过不等于已启用；只有你在下方明确点击“确认启用此规则”后，规则服务才会尝试生效。'))
          if (r.latestError) parts.push(h('div', { key: 'staged-latest-error', className: 'eng-ca-note', role: 'status' }, '最近一次独立审查没有完成；此前通过的审查结论仍然有效，规则仍需你明确确认后才生效。'))
          if (r.summary) parts.push(h('div', { key: 'staged-summary', className: 'eng-ca-note' }, '审查摘要：' + r.summary))
          if (stagedBlockers.length > 0) {
            parts.push(h('div', { key: 'staged-blockers', className: 'eng-ca-error', role: 'alert' }, '阻止生效的问题（规则仍不会进入受保护规则）：'))
            parts.push(h('ul', { key: 'staged-blocker-list', className: 'eng-ca-list' }, stagedBlockers.map((item, index) => {
              const code = item && typeof item === 'object' ? String(item.code || '') : ''
              const reason = item && item.details && typeof item.details === 'object' ? String(item.details.reason || '') : ''
              const text = code === 'M4_ACTIVATION_BLOCKED' && reason === 'EPHEMERAL_TASK_REQUEST_NOT_PERMANENT'
                ? '这段文字只适用于本次或临时任务，不是可长期保留的规则。请改为长期规则表述，编辑当前草稿后重新提交审查；即使审查通过也不会自动生效。'
                : ((code && COMPOSER_RULE_ERRORS[code]) || (code ? '生效条件未满足（' + code.slice(0, 80) + '）。' : '生效条件未满足。'))
              return h('li', { key: 'staged-blocker-' + String(index) }, text)
            })))
            parts.push(h('div', { key: 'staged-blocked-note', className: 'eng-ca-note' }, '当前没有可用的启用按钮。请按上面的说明处理后再重新提交审查；旧规则不会被这条未生效规则取代。'))
          } else {
            if (r.snapshotText || r.text) parts.push(h('div', { key: 'staged-text', className: 'eng-ca-card' }, h('strong', null, '待你确认的规则文本'), h('pre', { className: 'eng-ca-pre' }, r.text || r.snapshotText)))
            parts.push(h('div', { key: 'staged-note', className: 'eng-ca-note' }, '“确认启用”是独立的一步：不会再次调用模型、不会修改规则文本，也不会发送消息或写回草稿。若版本、审查结论或生效规则集合已变化，服务端会拒绝；失败时这里仍不会显示为已生效。'))
          }
          const stagedButtons = []
          if (stagedBlockers.length === 0) stagedButtons.push(h(ComposerAssistButton, { key: 'activate', kind: 'primary', onClick: confirmActivationRule, disabled: busy !== '' || !r.ruleId || !r.versionId || !r.reviewId || !r.textHash, title: !r.textHash || !r.reviewId ? '缺少审查或文本哈希回执，请刷新状态后重试。' : '仅确认当前规则生效；不会调用模型改写文本，不会发送消息或改动草稿。' }, busy === 'activate' ? '正在确认启用…' : '确认启用此规则'))
          stagedButtons.push(h(ComposerAssistButton, { key: 'refresh', onClick: refreshRuleReview, disabled: busy !== '' || !r.ruleId }, busy === 'refresh' ? '正在刷新…' : '刷新状态'))
          stagedButtons.push(h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示'))
          parts.push(h('div', { key: 'staged-actions', className: 'eng-ca-actions' }, stagedButtons))
        } else if (rulePhase === 'active') {
          parts.push(h('div', { key: 'active-status', className: 'eng-ca-text', role: 'status', 'aria-live': 'polite' }, '已生效：每轮自动出现在受保护规则中（作用域：' + composerScopeText(r.scope) + '）。'))
          if (r.activationNotice) parts.push(h('div', { key: 'active-notice', className: 'eng-ca-note', role: 'status' }, r.activationNotice))
          if (r.activationReceipt) parts.push(h('div', { key: 'active-receipt', className: 'eng-ca-note' }, '服务回执：' + (r.activationReceipt.alreadyActive === true ? '此前已生效（幂等返回，未新增保护）' : '本次已确认生效') + ' · 保护状态：' + String(r.activationReceipt.presence || r.presence || 'always') + (r.activationReceipt.pinId ? ' · 保护标识：' + composerShortHash(r.activationReceipt.pinId) : '')))
          if (r.summary) parts.push(h('div', { key: 'active-summary', className: 'eng-ca-note' }, '审查摘要：' + r.summary))
          if (r.text || r.snapshotText) parts.push(h('div', { key: 'active-text', className: 'eng-ca-card' }, h('strong', null, '生效中的规则'), h('pre', { className: 'eng-ca-pre' }, r.text || r.snapshotText)))
          parts.push(h('div', { key: 'active-actions', className: 'eng-ca-actions' },
            h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
        } else if (rulePhase === 'activation_blocked') {
          parts.push(h('div', { key: 'blocked-status', className: 'eng-ca-error', role: 'alert' }, '尚未生效：生效条件未全部满足。'))
          if (r.decisionGuidance) parts.push(h('div', { key: 'blocked-guidance', className: 'eng-ca-text' }, r.decisionGuidance))
          parts.push(h('div', { key: 'blocked-title', className: 'eng-ca-note' }, '服务端返回的阻止项：'))
          parts.push(h('ul', { key: 'blocked-list', className: 'eng-ca-list' }, composerAsArray(r.blockers).map((item, index) => {
            const code = item && typeof item === 'object' ? String(item.code || '') : ''
            return h('li', { key: 'blocker-' + String(index) }, (code && COMPOSER_RULE_ERRORS[code]) || (code ? '生效条件未满足（' + code.slice(0, 80) + '）。' : '生效条件未满足。'))
          })))
          if (r.text || r.snapshotText) parts.push(h('div', { key: 'blocked-text', className: 'eng-ca-card' }, h('strong', null, '待生效的规则文本'), h('pre', { className: 'eng-ca-pre' }, r.text || r.snapshotText)))
          parts.push(h('div', { key: 'blocked-note', className: 'eng-ca-note' }, '此规则尚未生效，不要将其视为已生效规则。可以刷新状态查看最新结果；若刷新后状态仍为待审查，可稍后处理阻止项。'))
          parts.push(h('div', { key: 'blocked-actions', className: 'eng-ca-actions' },
            h(ComposerAssistButton, { key: 'refresh', onClick: refreshRuleReview, disabled: busy !== '' || !r.ruleId }, busy === 'refresh' ? '正在刷新…' : '刷新状态'),
            h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
        } else if (rulePhase === 'withdrawn') {
          parts.push(h('div', { key: 'withdrawn-status', className: 'eng-ca-text', role: 'status', 'aria-live': 'polite' }, '此规则已撤回或被取代，不会生效；原文与版本仍按规则服务留档。'))
          if (r.snapshotText || r.text) parts.push(h('pre', { key: 'withdrawn-text', className: 'eng-ca-pre' }, r.text || r.snapshotText))
          parts.push(h('div', { key: 'withdrawn-actions', className: 'eng-ca-actions' },
            h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
        } else if (rulePhase === 'clarify') {
          parts.push(h('div', { key: 'clarify-summary', className: 'eng-ca-text', role: 'status', 'aria-live': 'polite' }, '这条规则有歧义，暂未生效。'))
          if (r.summary) parts.push(h('div', { key: 'clarify-review-summary', className: 'eng-ca-note' }, '审查摘要：' + r.summary))
          if (r.decisionGuidance) parts.push(h('div', { key: 'clarify-guidance', className: 'eng-ca-note', role: 'status' }, r.decisionGuidance))
          parts.push(h('div', { key: 'clarify-toggle', className: 'eng-ca-actions' },
            h(ComposerAssistButton, { key: 'toggle', onClick: () => setDetailCollapsed(!detailCollapsed), expanded: !detailCollapsed, controls: 'eng-ca-clarify-detail' }, detailCollapsed ? '展开详情' : '收起详情')))
          if (detailCollapsed) {
            parts.push(h('div', { key: 'clarify-collapsed-note', className: 'eng-ca-note' }, '详情已收起，规则仍未生效；收起不等于同意，也不会替你提交。'))
          } else {
            const detailNodes = []
            const ambiguities = composerAsArray(r.ambiguities)
            if (ambiguities.length === 0) detailNodes.push(h('div', { key: 'clarify-generic', className: 'eng-ca-note' }, '规则服务标记了歧义，但没有返回具体条目。你可以直接在下方澄清最终文本，再明确确认提交。'))
            ambiguities.forEach((item, index) => {
              const f = item && typeof item === 'object' ? item : {}
              const fid = String(f.findingId || f.id || ('ambiguity-' + String(index)))
              const interpretations = composerAsArray(f.interpretations)
              const options = composerAsArray(f.options)
              const card = []
              card.push(h('strong', { key: 'h' }, '歧义 ' + String(index + 1)))
              if (f.snippet) card.push(h('div', { key: 'snippet', className: 'eng-ca-quote' }, '规则片段：' + f.snippet))
              if (f.issue) card.push(h('div', { key: 'issue', className: 'eng-ca-text' }, '问题：' + f.issue))
              if (interpretations.length > 0) {
                card.push(h('div', { key: 'interp-title', className: 'eng-ca-note' }, '可能的理解与后果：'))
                card.push(h('ul', { key: 'interps', className: 'eng-ca-list' }, interpretations.map((entry, j) => {
                  let textValue = ''
                  if (typeof entry === 'string') textValue = entry
                  else if (entry && typeof entry === 'object') {
                    const understanding = String(entry.understanding || entry.meaning || entry.text || '')
                    const consequence = String(entry.consequence || entry.impact || '')
                    textValue = understanding + (consequence ? '；后果：' + consequence : '')
                  }
                  return h('li', { key: 'interp-' + String(j) }, textValue)
                })))
              }
              if (f.question) card.push(h('div', { key: 'question', className: 'eng-ca-text' }, '需要你回答：' + f.question))
              if (options.length > 0) {
                card.push(h('div', { key: 'opt-title', className: 'eng-ca-note' }, '可将候选措辞填入下方最终文本（只填入，不提交）：'))
                card.push(h('div', { key: 'opts', className: 'eng-ca-actions' }, options.map((option, j) => {
                  const optionText = composerOptionText(option)
                  const optionLabel = composerOptionLabel(option) || optionText
                  return h(ComposerAssistButton, {
                    key: 'opt-' + String(j), kind: 'quiet', disabled: busy !== '' || optionText === '',
                    onClick: () => {
                      const currentRule = ruleRef.current
                      if (!currentRule) return
                      commitRule(Object.assign({}, currentRule, { confirmText: optionText }))
                    },
                  }, '使用候选：' + optionLabel)
                })))
              }
              detailNodes.push(h('div', { key: fid, className: 'eng-ca-card' }, card))
            })
            const reason = ruleConfirmBlockedReason(r)
            detailNodes.push(h('label', { key: 'final-label', className: 'eng-ca-text', htmlFor: 'eng-ca-final-text' }, '最终规则文本（可继续编辑）'))
            detailNodes.push(h('textarea', {
              key: 'final-textarea', ref: confirmRef, id: 'eng-ca-final-text', className: 'eng-ca-textarea',
              value: typeof r.confirmText === 'string' ? r.confirmText : (r.text || ''),
              disabled: busy !== '',
              'aria-label': '最终规则文本',
              onChange: (event) => {
                const currentRule = ruleRef.current
                if (!currentRule) return
                commitRule(Object.assign({}, currentRule, { confirmText: event && event.target ? String(event.target.value) : '' }))
              },
            }))
            detailNodes.push(h('div', { key: 'final-note', className: 'eng-ca-note' }, '点击确认后，才会把这段最终文本作为新版本提交独立审查；是否生效及旧规则何时停用，以规则服务返回的权威状态为准，不会仅因点击本按钮假定生效。'))
            if (reason) detailNodes.push(h('div', { key: 'final-reason', className: 'eng-ca-note' }, reason))
            detailNodes.push(h('div', { key: 'final-actions', className: 'eng-ca-actions' },
              h(ComposerAssistButton, { key: 'edit-original', kind: 'quiet', onClick: focusRuleConfirm, disabled: busy !== '' }, '继续修改原文/我自己改'),
              h(ComposerAssistButton, { key: 'confirm', kind: 'primary', onClick: confirmFinalRule, disabled: reason !== '' }, busy === 'confirm' ? '正在提交复审…' : '确认并作为最终文本提交审查'),
              h(ComposerAssistButton, { key: 'confirm-retry', kind: 'quiet', onClick: confirmFinalRule, disabled: reason !== '' }, '确认并复审'),
              h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
            parts.push(h('div', { key: 'clarify-detail', id: 'eng-ca-clarify-detail' }, detailNodes))
          }
        } else if (rulePhase === 'conflict') {
          parts.push(h('div', { key: 'conflict-summary', className: 'eng-ca-text', role: 'status', 'aria-live': 'polite' }, '与已生效规则冲突，暂未生效。'))
          if (r.summary) parts.push(h('div', { key: 'conflict-review-summary', className: 'eng-ca-note' }, '审查摘要：' + r.summary))
          if (r.decisionGuidance) parts.push(h('div', { key: 'conflict-guidance', className: 'eng-ca-note', role: 'status' }, r.decisionGuidance))
          parts.push(h('div', { key: 'conflict-toggle', className: 'eng-ca-actions' },
            h(ComposerAssistButton, { key: 'toggle', onClick: () => setDetailCollapsed(!detailCollapsed), expanded: !detailCollapsed, controls: 'eng-ca-conflict-detail' }, detailCollapsed ? '展开详情' : '收起详情')))
          if (detailCollapsed) {
            parts.push(h('div', { key: 'conflict-collapsed-note', className: 'eng-ca-note' }, '详情已收起，规则仍未生效；收起不等于同意任何一方。'))
          } else {
            const detailNodes = []
            const conflicts = composerAsArray(r.conflicts)
            if (conflicts.length === 0) detailNodes.push(h('div', { key: 'conflict-generic', className: 'eng-ca-note' }, '规则服务标记了冲突，但没有返回具体条目。规则暂未生效，旧规则仍生效；请通过下方最终文本入口澄清并重新审查。'))
            conflicts.forEach((item, index) => {
              const c = item && typeof item === 'object' ? item : {}
              const info = composerConflictAny(c)
              const fid = String(c.findingId || c.id || ('conflict-' + String(index)))
              const targetRule = c.targetRule && typeof c.targetRule === 'object' ? c.targetRule : {}
              const targetId = info.withRuleId || info.targetRuleId || ''
              const targetScopeRaw = info.targetScope || targetRule.scope || ''
              const targetScopeTextValue = targetScopeRaw ? composerScopeText(targetScopeRaw) : '服务未提供'
              const choiceKey = 'pending:' + fid + ':'
              const activeChoice = decisionChoice.indexOf(choiceKey) === 0 ? decisionChoice.slice(choiceKey.length) : ''
              const locked = busy !== '' || decisionChoice !== ''
              const card = []
              card.push(h('strong', { key: 'h' }, '冲突 ' + String(index + 1)))
              if (c.snippet) card.push(h('div', { key: 'new-snippet', className: 'eng-ca-quote' }, '新规则片段：' + c.snippet))
              if (info.aspect) card.push(h('div', { key: 'aspect', className: 'eng-ca-text' }, '冲突方面：' + info.aspect))
              if (info.explanation) card.push(h('div', { key: 'explanation', className: 'eng-ca-text' }, '后果：' + info.explanation))
              card.push(h('div', { key: 'old-id', className: 'eng-ca-note' }, '旧规则标识：' + (targetId ? composerShortHash(targetId) : '服务未提供') + ' · 作用域：' + targetScopeTextValue))
              if (info.targetText) {
                card.push(h('div', { key: 'old-title', className: 'eng-ca-note' }, '旧规则短引文：'))
                card.push(h('div', { key: 'old-quote', className: 'eng-ca-quote' }, composerTextExcerpt(info.targetText, 140)))
                card.push(h('div', { key: 'old-toggle', className: 'eng-ca-actions' },
                  h(ComposerAssistButton, { key: 'toggle-old', kind: 'quiet', onClick: () => setShowOldFull(!showOldFull), expanded: showOldFull }, showOldFull ? '收起旧规则全文' : '展开旧规则全文')))
                if (showOldFull) {
                  card.push(h('div', { key: 'old-full-title', className: 'eng-ca-note' }, '旧规则全文：'))
                  card.push(h('pre', { key: 'old-full', className: 'eng-ca-pre' }, info.targetText))
                  card.push(h('div', { key: 'old-full-id', className: 'eng-ca-note' }, '旧规则标识：' + (targetId || '服务未提供') + ' · 作用域：' + targetScopeTextValue))
                }
              } else {
                card.push(h('div', { key: 'old-missing', className: 'eng-ca-note' }, '规则服务未提供旧规则全文，暂只显示标识；旧规则继续生效。'))
              }
              card.push(h('div', { key: 'choice-note', className: 'eng-ca-note' }, '以下选择不会直接生效：必须先明确确认；即使选择用新规则取代旧规则，旧规则也仍然生效，直到新规则重新通过独立审查并由你确认后才停用留档。'))
              const noTarget = !targetId
              card.push(h('div', { key: 'choices', className: 'eng-ca-actions' },
                h(ComposerAssistButton, { key: 'keep-old', kind: 'quiet', disabled: locked, onClick: () => setDecisionChoice(choiceKey + 'keep_old') }, '保留旧规则，放弃新规则…'),
                h(ComposerAssistButton, { key: 'supersede', disabled: locked || noTarget, title: noTarget ? '规则服务未提供被冲突规则的标识，暂不能确认取代。' : '先确认选择；新规则仍需重新独立审查并由你确认。', onClick: () => setDecisionChoice(choiceKey + 'supersede_old') }, '用新规则取代旧规则…'),
                h(ComposerAssistButton, { key: 'exception', disabled: true, title: '当前 M4 v1 暂不支持协调改写旧规则（例外/缩窄作用域）。可改用取代旧规则、修改最终文本重新审查或保留旧规则。', onClick: () => {} }, '为旧规则设例外（当前版本暂不支持）')))
              card.push(h('div', { key: 'exception-note', className: 'eng-ca-note' }, '当前 M4 v1 暂不支持为旧规则设例外或缩窄作用域（需要协调改写旧规则）；可改用「用新规则取代旧规则」「修改最终文本并重新审查」或「保留旧规则」。'))
              if (activeChoice === 'keep_old' || activeChoice === 'supersede_old' || activeChoice === 'exception_to_old') {
                let confirmCopy = ''
                let confirmLabel = '确认选择'
                if (activeChoice === 'keep_old') {
                  confirmCopy = '确认保留旧规则？新规则将被撤回并留档，不会生效；旧规则继续生效。'
                  confirmLabel = '确认保留旧规则并撤回新规则'
                } else if (activeChoice === 'supersede_old') {
                  confirmCopy = '确认选择用新规则取代旧规则？旧规则现在仍生效；选择后会重新独立审查新规则，只有新规则通过审查并由你确认后才停用旧规则并留档。'
                  confirmLabel = '确认取代旧规则并重新审查'
                } else {
                  confirmCopy = '确认选择为旧规则设例外？旧规则仍然生效，直到新规则按协调流程重新审查通过并确认；现在不会立刻停用旧规则。'
                  confirmLabel = '确认设例外并继续协调确认'
                }
                card.push(h('div', { key: 'choice-confirm', className: 'eng-ca-card', 'data-tone': 'attention', role: 'alert' },
                  h('strong', null, '请再次确认你的选择'),
                  h('div', { className: 'eng-ca-text' }, confirmCopy),
                  h('div', { className: 'eng-ca-actions' },
                    h(ComposerAssistButton, { kind: 'primary', disabled: busy !== '', onClick: () => { arbitrateRule(fid, activeChoice) } }, busy === 'arbitrate' ? '正在确认…' : confirmLabel),
                    h(ComposerAssistButton, { kind: 'quiet', disabled: busy !== '', onClick: () => setDecisionChoice('') }, '取消选择'))))
              }
              detailNodes.push(h('div', { key: fid, className: 'eng-ca-card' }, card))
            })
            const showFinalEditor = editingFinal === true || r.requiresFinalConfirmation === true || r.requiresCoordinatedEdit === true
            detailNodes.push(h('div', { key: 'conflict-edit-toggle', className: 'eng-ca-actions' },
              h(ComposerAssistButton, {
                key: 'edit-final', kind: 'quiet', disabled: busy !== '' || decisionChoice !== '', expanded: showFinalEditor,
                onClick: () => {
                  const currentRule = ruleRef.current || r
                  if (typeof currentRule.confirmText !== 'string' || currentRule.confirmText === '') {
                    commitRule(Object.assign({}, currentRule, { confirmText: currentRule.text || currentRule.snapshotText || '' }))
                  }
                  setEditingFinal(true)
                  focusRuleConfirm()
                },
              }, '修改最终文本并重新审查…')))
            if (showFinalEditor) {
              const reason = ruleConfirmBlockedReason(r)
              detailNodes.push(h('label', { key: 'final-label', className: 'eng-ca-text', htmlFor: 'eng-ca-final-text' }, '最终规则文本（可继续编辑）'))
              detailNodes.push(h('textarea', {
                key: 'final-textarea', ref: confirmRef, id: 'eng-ca-final-text', className: 'eng-ca-textarea',
                value: typeof r.confirmText === 'string' ? r.confirmText : (r.text || ''),
                disabled: busy !== '',
                'aria-label': '最终规则文本',
                onChange: (event) => {
                  const currentRule = ruleRef.current
                  if (!currentRule) return
                  commitRule(Object.assign({}, currentRule, { confirmText: event && event.target ? String(event.target.value) : '' }))
                },
              }))
              detailNodes.push(h('div', { key: 'final-note', className: 'eng-ca-note' }, '只有你点击下方确认按钮，才会把修改后的最终文本提交新一轮独立审查；是否生效及旧规则何时停用，以规则服务返回的权威状态为准，不会仅因点击本按钮假定生效。'))
              if (reason) detailNodes.push(h('div', { key: 'final-reason', className: 'eng-ca-note' }, reason))
              detailNodes.push(h('div', { key: 'final-actions', className: 'eng-ca-actions' },
                h(ComposerAssistButton, { key: 'confirm', kind: 'primary', onClick: confirmFinalRule, disabled: reason !== '' }, busy === 'confirm' ? '正在提交复审…' : '确认并提交最终文本复审'),
                h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
            } else {
              detailNodes.push(h('div', { key: 'conflict-close', className: 'eng-ca-actions' },
                h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
            }
            parts.push(h('div', { key: 'conflict-detail', id: 'eng-ca-conflict-detail' }, detailNodes))
          }
        } else {
          parts.push(h('div', { key: 'unknown-status', className: 'eng-ca-text', role: 'status' }, '规则状态待确认，暂未生效。'))
          parts.push(h('div', { key: 'unknown-actions', className: 'eng-ca-actions' },
            h(ComposerAssistButton, { key: 'refresh', onClick: refreshRuleReview, disabled: busy !== '' || !r.ruleId }, busy === 'refresh' ? '正在刷新…' : '刷新状态'),
            h(ComposerAssistButton, { key: 'close', kind: 'quiet', onClick: dismissRule, disabled: busy !== '' }, '关闭提示')))
        }
        if (ruleCopyNotice) parts.push(h('div', { key: 'rule-copy', className: 'eng-ca-note', role: 'status', 'aria-live': 'polite' }, ruleCopyNotice))
        const attention = rulePhase === 'failed' || rulePhase === 'submit_failed' || rulePhase === 'submit_unknown'
        return h('div', { key: 'rule-panel', className: 'eng-ca-panel', 'data-tone': attention ? 'attention' : undefined, role: 'region', 'aria-label': '保护记忆规则审查' }, parts)
      }

      // ---- 工具栏与渲染根：不发送、不抢焦点、状态都在组件内 ----
      const polishing = !!(polish && polish.status === 'busy')
      const inputUnavailableTitle = !actions ? '当前宿主未提供输入区操作。' : (!canWriteDraft ? '当前宿主输入区未提供写回草稿的能力；优化候选只能复制。' : '')
      let polishDisabled = polishing || !draft.trim() || phase !== 'plain'
      let polishTitle = !draft.trim() ? '先写点内容' : (phase !== 'plain' ? '当前宿主处于提交/裁决/发送中，暂不能优化草稿。' : (polishing ? '正在优化当前草稿…' : '用已配置的模型优化当前草稿；不会发送消息或写入记忆'))
      if (polishing) polishTitle = '正在优化当前草稿…'
      // 规则只读取草稿快照，不调用 setDraft；即使宿主未提供写回能力也允许提交。仍需 plain 且非空，避免发送/裁决中提交。
      const unresolvedSubmit = !!(rule && rule.phase === 'submit_unknown')
      let ruleDisabled = !plainNowInput(phase, draft) || busyForCreate(ruleBusy) || unresolvedSubmit
      let ruleTitle = unresolvedSubmit ? '上次提交结果未知；请先关闭提示并核对服务端是否已有这条规则，再决定是否重新提交。' : (phase !== 'plain' ? '当前宿主处于提交/裁决/发送中，暂不能提交规则审查。' : (draft.trim() === '' ? '先写点内容' : '把当前草稿提交为规则审查；不改动草稿、不发送消息；审查通过并确认后方可生效'))
      return h('div', { className: 'eng-composer-assist', 'data-engram': 'composer-assist' },
        h('div', { className: 'eng-ca-toolbar', role: 'toolbar', 'aria-label': '忆痕输入区助手' },
          h(ComposerAssistButton, { key: 'polish', kind: 'quiet', onClick: startPolish, disabled: polishDisabled, title: polishTitle }, polishing ? '正在优化…' : 'AI 优化提示词'),
          polish ? h(ComposerAssistButton, { key: 'polish-dismiss', kind: 'quiet', onClick: dismissPolish }, polishing ? '取消优化' : '关闭提示') : null,
          h(ComposerAssistButton, { key: 'rule', kind: 'quiet', onClick: () => { startRule(undefined, false) }, disabled: ruleDisabled, title: ruleTitle }, ruleBusy === 'create' ? '提交中…' : '永久记住（规则）'),
          h(ComposerAssistButton, { key: 'memories', kind: 'quiet', onClick: () => setShowMemoryManager((value) => !value), expanded: showMemoryManager, controls: 'eng-ca-memory-manager', title: '查看、添加、编辑、解除保护或彻底删除普通永久记忆；规则仍在上方规则审查面板管理' }, showMemoryManager ? '收起保护记忆' : '保护记忆（普通）'),
          h(ComposerAssistButton, { key: 'soft-memories', kind: 'quiet', onClick: () => setShowSoftMemoryManager((value) => !value), expanded: showSoftMemoryManager, controls: 'eng-ca-soft-memory-manager', disabled: !sessionId, title: '查看、改写或忘记模型自动提取的普通软记忆。它们是普通检索记忆，不是永久保护，也不是规则；默认收起，点击后才加载当前会话的软记忆。' }, showSoftMemoryManager ? '收起自动软记忆' : '自动软记忆（普通）'),
          h(ComposerAssistButton, { key: 'task-continuity', kind: 'quiet', onClick: () => setShowTaskContinuityManager((value) => !value), expanded: showTaskContinuityManager, controls: 'eng-ca-task-continuity-manager', disabled: !sessionId, title: '查看服务端权威任务续接状态，并由你显式填写结构化指令；不从聊天文字猜任务或进度。默认收起，点击后才加载。' }, showTaskContinuityManager ? '收起任务续接' : '任务续接')),
        renderPolish(),
        renderRule(),
        showMemoryManager ? h(MemoryManager, { key: 'memory-' + sessionId }) : null,
        showSoftMemoryManager && sessionId ? h(SoftMemoryManager, { key: 'soft-memory-' + sessionId, sessionId: sessionId }) : null,
        showTaskContinuityManager && sessionId ? h(TaskContinuityManager, { key: 'task-continuity-' + sessionId, sessionId: sessionId }) : null)
    }
    function plainNowInput(phase, draft) { return (typeof phase !== 'string' || phase === 'plain') && typeof draft === 'string' && draft.trim() !== '' }
    function busyForCreate(busy) { return typeof busy === 'string' && busy !== '' }

    // ---- 普通永久记忆：真实服务回执、两次确认、无本地存储 ----
    const COMPOSER_MEMORY_TYPES = ['preference', 'commitment', 'fact', 'event', 'experience']
    const COMPOSER_MEMORY_TYPE_LABELS = { preference: '偏好', commitment: '承诺', fact: '事实', event: '事件', experience: '经验', rule: '规则' }
    const COMPOSER_MEMORY_ERRORS = {
      M4_DISABLED: '保护记忆功能当前未启用，记忆没有被改动。',
      M4_NOT_MIGRATED: '记忆库尚未迁移到受保护记忆版本；请由维护者先完成显式迁移，当前不会改动任何记忆。',
      M4_UNAVAILABLE: '保护记忆服务暂不可用，本次操作结果未确认；请刷新列表核对后再决定是否重试。',
      M4_CONFIRMATION_REQUIRED: '此操作需要你的明确确认（confirm:true）。',
      M4_VERSION_CONFLICT: '记忆版本已变化，请刷新列表后重新查看，再决定是否操作。',
      M4_HASH_MISMATCH: '记忆内容已变化，请刷新列表后重新核对。',
      M4_NOT_FOUND: '没有找到这条记忆，可能已被删除或不在当前可管理范围；请刷新列表。',
      M4_ACTOR_FORBIDDEN: '当前本地操作者无权执行此操作。',
      M4_INVALID_INPUT: '请求内容不符合要求，请检查类型、作用域、版本或文本后重试。',
      M4_STORAGE_ERROR: '记忆服务暂时无法完成操作；本次结果未确认，请刷新列表核对。',
      M4_BAD_RECEIPT: '服务回执不完整，本次操作结果未确认；请刷新列表核对，不要重复提交。',
      M4_VERSION_NOT_ADVANCED: '服务未返回新的记忆版本，本次编辑未被确认；请刷新核对原记录。',
      M4_RELEASE_NOT_EFFECTIVE: '服务未确认解除保护，保护状态没有改变；请刷新后重试。',
      M4_ERASE_NOT_CONFIRMED: '擦除服务未确认已擦除；不要假定记忆已删除，请刷新核对后重试。',
      M4_RULE_SCOPE_UNSUPPORTED_FOR_RULE: '规则请使用规则审查面板；普通记忆不支持规则类型。',
      M4_MEMORY_INVALID_INPUT: '请求内容不符合要求，请检查类型、作用域、版本或文本后重试。',
      M4_MEMORY_KIND_UNSUPPORTED: '该记忆类型不支持在此管理；规则型记忆请使用规则审查面板。',
      M4_MEMORY_SCOPE_UNSUPPORTED: '该记忆作用域不支持在此管理。',
      M4_MEMORY_SCOPE_FORBIDDEN: '当前本地操作者无权使用这个作用域；没有改动任何记忆。',
      M4_MEMORY_FORBIDDEN: '当前本地操作者无权执行此操作；没有改动任何记忆。',
      M4_MEMORY_NOT_FOUND: '没有找到这条记忆，可能已被删除或不在当前可管理范围；请刷新列表。',
      M4_MEMORY_CONFIRMATION_REQUIRED: '此操作需要你的明确确认；没有改动任何记忆。',
      M4_MEMORY_VERSION_CONFLICT: '记忆版本已变化，请刷新列表后重新查看，再决定是否操作。',
      M4_MEMORY_NOT_EDITABLE: '这条记忆当前不可在此修改；规则型记忆请走规则审查面板，或刷新状态后重试。',
      M4_MEMORY_BACKEND_UNAVAILABLE: '保护记忆服务暂不可用；当前不会改动任何记忆。',
      M4_MEMORY_BACKEND_ERROR: '记忆服务暂时不可用，本次操作结果未确认；请刷新列表核对。',
      M4_MEMORY_UNTRUSTED_ADAPTER: '保护记忆服务尚未正确配置；当前不会改动任何记忆。',
    }
    function composerMemoryErrorText(error, fallback) {
      const code = error && typeof error.code === 'string' ? error.code : ''
      if (code && Object.prototype.hasOwnProperty.call(COMPOSER_MEMORY_ERRORS, code)) return COMPOSER_MEMORY_ERRORS[code]
      return fallback || '记忆操作未完成，请稍后重试或刷新列表核对。'
    }
    function composerIsUnknownOutcome(error) { const code = error && error.code; return code === 'timeout' || code === 'network' }
    function composerMemoryScopeText(scope) {
      if (typeof scope === 'string') return scope === 'user' ? '用户（所有会话与工作区）' : scope
      const s = scope && typeof scope === 'object' ? scope : {}
      const kind = String(s.kind || ''), key = String(s.key || '')
      if (kind === 'user') return '用户（所有会话与工作区' + (key && key !== 'user' ? '；标识：' + key : '') + '）'
      if (kind === 'workspace') return '工作区：' + (key || '服务未提供标识')
      if (kind === 'project') return '项目：' + (key || '服务未提供标识')
      if (kind === 'thread' || kind === 'session') return '线程（当前版本不支持直接管理）：' + key
      return kind ? kind + '：' + key : '服务未提供'
    }
    function composerMemorySourceText(source) {
      const s = String(source || '')
      const labels = { user_manual: '用户手动添加', model_auto: '模型自动保护', legacy_projected: '旧数据投影', unknown: '服务未说明' }
      if (Object.prototype.hasOwnProperty.call(labels, s)) return labels[s] + '（' + s + '）'
      return s ? s : '服务未说明'
    }
    function composerMemoryHidden(view) {
      if (!view || typeof view !== 'object') return false
      const lc = view.lifecycle && typeof view.lifecycle === 'object' ? view.lifecycle : {}
      const visibility = String(lc.visibility || ''), state = String(lc.state || '')
      return visibility === 'hidden' || state === 'hidden' || state === 'withdrawn' || state === 'superseded' || state === 'archived'
    }
    function composerMemoryFormProblem(form) {
      const f = form && typeof form === 'object' ? form : {}
      if (!COMPOSER_MEMORY_TYPES.includes(f.type)) return '请选择允许的普通记忆类型（偏好、承诺、事实、事件、经验）；规则请使用规则审查面板。'
      if (!['user', 'workspace', 'project'].includes(f.scopeKind)) return '作用域只支持用户、工作区或项目；当前版本不支持线程作用域。'
      if (f.scopeKind !== 'user' && String(f.scopeKey || '').trim() === '') return (f.scopeKind === 'workspace' ? '工作区' : '项目') + '作用域需要填写标识。'
      if (String(f.scopeKey || '').trim().length > 512) return '作用域标识过长。'
      if (typeof f.text !== 'string' || f.text.trim() === '') return '请先填写要记住的文本。'
      if (f.text.trim().length > 8000) return '记忆文本不能超过 8000 个字符。'
      return ''
    }
    function composerMemoryFormPayload(form) {
      const f = form && typeof form === 'object' ? form : {}
      const kind = String(f.scopeKind || '')
      const key = kind === 'user' ? 'user' : String(f.scopeKey || '').trim()
      return { type: String(f.type || ''), scope: { kind, key }, text: String(f.text || '').trim() }
    }
    function composerMemoryEditProblem(edit, original) {
      if (!edit || !original || typeof original !== 'object') return '没有可编辑的记忆。'
      if (typeof edit.baseVersion !== 'string' || edit.baseVersion === '') return '服务未提供当前版本；为保护历史版本，当前不能编辑。'
      if (original.version !== undefined && String(original.version) !== edit.baseVersion) return '记忆版本已变化，请取消编辑并刷新列表后重新修改，当前未提交。'
      const problem = composerMemoryFormProblem(edit)
      if (problem) return problem
      const payload = composerMemoryFormPayload(edit)
      const sameText = payload.text === String(original.text || '').trim()
      const sameType = payload.type === String(original.type || '')
      const originalKind = original.scope && typeof original.scope === 'object' ? original.scope.kind : ''
      const originalKey = original.scope && typeof original.scope === 'object' ? original.scope.key : ''
      const sameScope = payload.scope.kind === originalKind && payload.scope.key === originalKey
      if (sameText && sameType && sameScope) return '没有修改任何内容；保存编辑会生成新版本，未修改时不会提交。'
      return ''
    }

    function MemoryManager() {
      const mountedRef = useRef(true)
      const seqRef = useRef(0)
      const abortRef = useRef(null)
      const busyRef = useRef('')
      const itemsRef = useRef([])
      const nextCursorRef = useRef(null)
      const eraseRef = useRef(null)
      const [items, setItems] = useState([])
      const [busy, setBusy] = useState('')
      const [listState, setListState] = useState('loading')
      const [listError, setListError] = useState('')
      const [nextCursor, setNextCursor] = useState(null)
      const [notice, setNotice] = useState('')
      const [unknown, setUnknown] = useState('')
      const [createOpen, setCreateOpen] = useState(false)
      const [createForm, setCreateForm] = useState({ type: 'preference', scopeKind: 'user', scopeKey: '', text: '' })
      const [createError, setCreateError] = useState('')
      const [edit, setEdit] = useState(null)
      const [editError, setEditError] = useState('')
      const [releaseTarget, setReleaseTarget] = useState(null)
      const [releaseError, setReleaseError] = useState('')
      const [erase, setErase] = useState(null)
      eraseRef.current = erase

      useEffect(() => {
        mountedRef.current = true
        loadList('initial')
        return () => {
          mountedRef.current = false
          seqRef.current += 1
          if (abortRef.current) { try { abortRef.current.abort() } catch { /* noop */ } abortRef.current = null }
          busyRef.current = ''
        }
      }, [])

      async function requestMemory(path, options) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        abortRef.current = controller
        const opts = Object.assign({}, options || {}, { signal: controller ? controller.signal : undefined, timeoutMs: options && options.timeoutMs ? options.timeoutMs : 45000 })
        try { return await composerRequest(path, opts) }
        finally { if (abortRef.current === controller) abortRef.current = null }
      }
      function beginBusy(name) {
        if (busyRef.current !== '') return false
        busyRef.current = name
        setBusy(name)
        return true
      }
      function finishBusy(seq) {
        if (seq !== seqRef.current) return
        busyRef.current = ''
        if (mountedRef.current) setBusy('')
      }
      function replaceItems(next) { itemsRef.current = next; setItems(next) }
      function upsertMemory(view, prepend) {
        const current = itemsRef.current
        const exists = current.some((item) => item.id === view.id)
        const next = prepend && !exists ? [view].concat(current) : current.map((item) => item.id === view.id ? view : item)
        replaceItems(next)
      }
      async function loadList(mode) {
        if (!beginBusy('list')) return
        const seq = ++seqRef.current
        setListError('')
        if (mode === 'initial') setListState('loading')
        try {
          const cursor = mode === 'more' ? nextCursorRef.current : null
          const path = mode === 'more' ? '/m4/memories?limit=50&cursor=' + encodeURIComponent(cursor) : '/m4/memories?limit=50'
          const data = await requestMemory(path, { method: 'GET', timeoutMs: 45000 })
          if (seq !== seqRef.current || !mountedRef.current) return
          if (!data || !Array.isArray(data.items)) { const error = new Error('bad receipt'); error.code = 'M4_BAD_RECEIPT'; throw error }
          const next = data.nextCursor === undefined || data.nextCursor === null || data.nextCursor === '' ? null : String(data.nextCursor)
          nextCursorRef.current = next
          setNextCursor(next)
          const current = itemsRef.current
          if (mode === 'more') {
            const known = new Set(current.map((item) => item.id))
            replaceItems(current.concat(data.items.filter((item) => item && typeof item === 'object' && item.id && !known.has(item.id))))
          } else replaceItems(data.items.filter((item) => item && typeof item === 'object' && item.id))
          setListState('ready')
          if (mode === 'refresh') {
            setUnknown('')
            setCreateError(''); setEdit(null); setEditError(''); setReleaseTarget(null); setReleaseError('')
            const currentErase = eraseRef.current
            if (!currentErase || currentErase.phase !== 'unknown') setErase(null)
            if (unknown) setNotice('列表已刷新。此前的写入结果提示已清除，请以当前服务端列表为准。')
          }
        } catch (caught) {
          if (seq !== seqRef.current || !mountedRef.current) return
          if (caught && caught.code === 'aborted') return
          setListError(composerMemoryErrorText(caught, '无法读取保护记忆列表，请稍后重试。'))
          if (mode === 'initial' || itemsRef.current.length === 0) setListState('error')
        } finally { finishBusy(seq) }
      }

      async function createMemory() {
        const problem = composerMemoryFormProblem(createForm)
        if (problem) { setCreateError(problem); return }
        if (!beginBusy('create')) return
        const seq = ++seqRef.current
        setCreateError(''); setNotice('')
        const payload = composerMemoryFormPayload(createForm)
        try {
          const view = await requestMemory('/m4/memories', { method: 'POST', body: payload })
          if (seq !== seqRef.current || !mountedRef.current) return
          if (!view || !view.id) { const error = new Error('bad receipt'); error.code = 'M4_BAD_RECEIPT'; throw error }
          upsertMemory(view, true)
          setCreateForm({ type: 'preference', scopeKind: 'user', scopeKey: '', text: '' })
          setCreateOpen(false)
          setNotice(view.pinned === true
            ? '已添加并置于永久保护（服务端回执：pinned=true；来源：' + view.source + '）。仅保存在本地记忆库，没有发送任何消息。'
            : '服务端已返回新记录，但保护状态为未保护（pinned=false）；请以列表实际状态为准。没有发送任何消息。')
        } catch (caught) {
          if (seq !== seqRef.current || !mountedRef.current || (caught && caught.code === 'aborted')) return
          if (composerIsUnknownOutcome(caught)) setUnknown('添加请求超时或连接中断：服务端可能已经创建了这条记忆。请先刷新列表核对，再决定是否重新添加；不要重复提交。')
          else setCreateError(composerMemoryErrorText(caught, '添加记忆未完成，请稍后重试。'))
        } finally { finishBusy(seq) }
      }

      function openEdit(item) {
        if (!item || !item.version || !COMPOSER_MEMORY_TYPES.includes(item.type)) return
        setReleaseTarget(null); setErase(null); setEditError(''); setUnknown('')
        setCreateOpen(false)
        setEdit({ id: item.id, baseVersion: item.version, type: item.type, scopeKind: item.scope && item.scope.kind || 'user', scopeKey: item.scope && item.scope.kind !== 'user' ? item.scope.key || '' : '', text: item.text || '' })
      }
      async function saveEdit() {
        if (!edit) return
        const current = itemsRef.current.find((item) => item.id === edit.id)
        if (!current) { setEditError('目标记忆已不在列表中；请刷新核对，未提交编辑。'); return }
        if (!current.version || current.version !== edit.baseVersion) { setEditError('记忆版本已变化；请取消编辑并刷新列表后重新修改，当前未提交。'); return }
        const problem = composerMemoryEditProblem(edit, current)
        if (problem) { setEditError(problem); return }
        if (!beginBusy('edit')) return
        const seq = ++seqRef.current
        setEditError(''); setNotice('')
        const payload = composerMemoryFormPayload(edit)
        try {
          const view = await requestMemory('/m4/memories/' + encodeURIComponent(edit.id), { method: 'PATCH', body: { baseVersion: edit.baseVersion, text: payload.text, type: payload.type, scope: payload.scope } })
          if (seq !== seqRef.current || !mountedRef.current) return
          if (!view || view.id !== edit.id) { const error = new Error('bad receipt'); error.code = 'M4_BAD_RECEIPT'; throw error }
          if (!view.version || view.version === edit.baseVersion) { const error = new Error('version not advanced'); error.code = 'M4_VERSION_NOT_ADVANCED'; throw error }
          upsertMemory(view, false)
          setEdit(null)
          setNotice('已保存为新版本 ' + view.version + '（旧版本 ' + edit.baseVersion + ' 保留在历史中）。保护状态以服务端回执为准：' + (view.pinned === true ? '仍受保护' : '当前未受保护') + '；没有发送任何消息。')
        } catch (caught) {
          if (seq !== seqRef.current || !mountedRef.current || (caught && caught.code === 'aborted')) return
          if (composerIsUnknownOutcome(caught)) setUnknown('编辑请求超时或连接中断：服务端可能已生成新版本。请先刷新列表核对当前文本、版本和保护状态，不要直接重复提交。')
          else setEditError(composerMemoryErrorText(caught, '保存新版本未完成，请稍后重试。'))
        } finally { finishBusy(seq) }
      }

      function openRelease(item) {
        if (!item || !item.version) return
        setEdit(null); setErase(null); setReleaseError(''); setUnknown('')
        setCreateOpen(false)
        setReleaseTarget({ id: item.id, version: item.version, type: item.type, scope: item.scope, source: item.source, text: item.text, pinned: item.pinned, pinReason: item.pinReason })
      }
      async function confirmRelease() {
        const target = releaseTarget
        if (!target) return
        const current = itemsRef.current.find((item) => item.id === target.id)
        if (!current) { setReleaseError('目标记忆已不在列表中；请取消并刷新核对，未提交解除保护。'); return }
        if (!current.version || current.version !== target.version) { setReleaseError('记忆版本已变化；请取消并刷新后重新确认，当前未提交解除保护。'); return }
        if (current.pinned !== true) { setReleaseError('列表中这条记忆已不受保护，无需重复解除；请取消并刷新核对。'); return }
        if (!beginBusy('release')) return
        const seq = ++seqRef.current
        setReleaseError(''); setNotice('')
        try {
          const view = await requestMemory('/m4/memories/' + encodeURIComponent(target.id) + '/release-pin', { method: 'POST', body: { baseVersion: target.version, confirm: true } })
          if (seq !== seqRef.current || !mountedRef.current) return
          if (!view || view.id !== target.id) { const error = new Error('bad receipt'); error.code = 'M4_BAD_RECEIPT'; throw error }
          upsertMemory(view, false)
          setReleaseTarget(null)
          if (view.pinned !== false) { setNotice('服务回执未确认解除保护，请以列表显示为准。'); return }
          if (composerMemoryHidden(view)) {
            const lc = view.lifecycle || {}
            setNotice('已解除保护。治理状态为已隐藏（visibility=' + (lc.visibility || '未提供') + (lc.state ? '；状态=' + lc.state : '') + '）：这条记忆不再作为常规可见记忆展示，并未因此硬擦除。')
          } else if ((view.lifecycle && view.lifecycle.visibility) === 'visible') {
            setNotice('已解除保护。服务回执显示当前可见（visibility=visible）；之后是否自动隐藏或遗忘由治理决定，不再享有 pinned 免疫。')
          } else {
            setNotice('已解除保护。服务未返回可见性，不能假定它仍然可见；请刷新列表并查看治理状态，它未被硬擦除。')
          }
        } catch (caught) {
          if (seq !== seqRef.current || !mountedRef.current || (caught && caught.code === 'aborted')) return
          if (composerIsUnknownOutcome(caught)) setUnknown('解除保护请求超时或连接中断：服务端可能已经解除保护。请先刷新列表核对保护状态和可见性，不要直接重复确认。')
          else setReleaseError(composerMemoryErrorText(caught, '解除保护未完成，请稍后重试。'))
        } finally { finishBusy(seq) }
      }

      async function startErasePreview(item) {
        if (!item || !beginBusy('preview')) return
        const seq = ++seqRef.current
        setEdit(null); setReleaseTarget(null); setUnknown(''); setNotice('')
        const snapshot = { id: item.id, version: item.version, type: item.type, scope: item.scope, source: item.source, text: item.text, pinned: item.pinned, pinReason: item.pinReason }
        setErase({ phase: 'loading', targetId: item.id, snapshot, preview: null, error: '' })
        try {
          const preview = await requestMemory('/m4/memories/' + encodeURIComponent(item.id) + '/erase/preview', { method: 'POST', body: {} })
          if (seq !== seqRef.current || !mountedRef.current) return
          if (!preview || preview.memoryId !== item.id || typeof preview.eraseToken !== 'string' || preview.eraseToken === '') { const error = new Error('bad receipt'); error.code = 'M4_BAD_RECEIPT'; throw error }
          if (item.version && preview.baseVersion && item.version !== preview.baseVersion) {
            setErase({ phase: 'error', targetId: item.id, snapshot, preview: null, error: '服务端擦除预览针对的版本与当前列表不一致；尚未擦除，请刷新列表后重新预览。' })
            return
          }
          const live = itemsRef.current.find((entry) => entry.id === item.id)
          if (!live || (live.version && item.version && live.version !== item.version)) {
            setErase({ phase: 'error', targetId: item.id, snapshot, preview: null, error: '预览期间目标版本已变化；尚未擦除，请刷新列表后重新预览。' })
            return
          }
          setErase({ phase: 'ready', targetId: item.id, snapshot, preview, error: '' })
        } catch (caught) {
          if (seq !== seqRef.current || !mountedRef.current || (caught && caught.code === 'aborted')) return
          const message = composerIsUnknownOutcome(caught) ? '读取擦除影响预览超时或连接中断；尚未执行任何擦除，可以关闭后重试。' : composerMemoryErrorText(caught, '无法读取擦除影响预览；尚未擦除，请稍后重试。')
          setErase({ phase: 'error', targetId: item.id, snapshot, preview: null, error: message })
        } finally { finishBusy(seq) }
      }
      async function confirmErase() {
        const currentErase = eraseRef.current
        if (!currentErase || currentErase.phase !== 'ready' || !currentErase.preview) return
        const preview = currentErase.preview, snapshot = currentErase.snapshot
        const current = itemsRef.current.find((item) => item.id === snapshot.id)
        if (!current) { setErase(Object.assign({}, currentErase, { phase: 'error', preview: null, error: '目标记忆已不在列表中；未发送擦除确认，请刷新核对。' })); return }
        if ((current.version && snapshot.version && current.version !== snapshot.version) || (current.version && preview.baseVersion && current.version !== preview.baseVersion)) {
          setErase(Object.assign({}, currentErase, { phase: 'error', preview: null, error: '确认前发现记忆版本已变化；未发送擦除确认，请关闭并刷新后重新预览。' })); return
        }
        if (!beginBusy('erase')) return
        const seq = ++seqRef.current
        setErase(Object.assign({}, currentErase, { error: '' }))
        setNotice('')
        try {
          const receipt = await requestMemory('/m4/memories/' + encodeURIComponent(snapshot.id) + '/erase/confirm', { method: 'POST', body: { eraseToken: preview.eraseToken, confirm: true }, timeoutMs: 60000 })
          if (seq !== seqRef.current || !mountedRef.current) return
          if (!receipt || receipt.erased !== true || receipt.memoryId !== snapshot.id) { const error = new Error('erase not confirmed'); error.code = 'M4_ERASE_NOT_CONFIRMED'; throw error }
          replaceItems(itemsRef.current.filter((item) => item.id !== snapshot.id))
          setErase(null)
          setNotice(receipt.alreadyErased === true ? '服务确认：该记忆此前已完成擦除（幂等回执）。当前列表已移除目标；不可恢复。' : '服务已确认完成硬擦除（erased=true）。目标记忆已从当前列表移除；不可恢复。')
        } catch (caught) {
          if (seq !== seqRef.current || !mountedRef.current || (caught && caught.code === 'aborted')) return
          if (composerIsUnknownOutcome(caught)) setErase(Object.assign({}, eraseRef.current || currentErase, { phase: 'unknown', error: '硬擦除确认请求超时或连接中断：擦除结果未知。服务端可能已经执行擦除，也可能尚未执行；不要假定结果。请先刷新列表核对，或关闭预览后向服务端确认，不要直接重复提交。' }))
          else setErase(Object.assign({}, eraseRef.current || currentErase, { error: composerMemoryErrorText(caught, '擦除确认未完成；不要假定记忆已删除，请刷新核对。服务未确认成功。') }))
        } finally { finishBusy(seq) }
      }

      const parts = []
      parts.push(h('div', { key: 'mem-title', className: 'eng-ca-title' }, '普通永久记忆（保护记忆管理）'))
      parts.push(h('div', { key: 'mem-intro', className: 'eng-ca-note' }, '只管理非规则型永久记忆：添加即由你手动直接保护（user_manual，仅用户来源）；编辑生成新版本；解除保护后不再享有 pinned 免疫，治理可能自动隐藏；硬擦除不可恢复。规则型记忆仍在上方规则审查面板管理。列表只来自服务端，不在浏览器本地存储。'))
      if (notice) parts.push(h('div', { key: 'mem-notice', className: 'eng-ca-warn', role: 'status', 'aria-live': 'polite' }, notice))
      if (unknown) parts.push(h('div', { key: 'mem-unknown', className: 'eng-ca-danger', role: 'alert' }, unknown))
      parts.push(h('div', { key: 'mem-controls', className: 'eng-ca-actions' },
        h(ComposerAssistButton, { key: 'refresh', kind: 'quiet', onClick: () => loadList('refresh'), disabled: busy !== '', title: '重新从服务端读取普通与规则型记忆的当前状态；不会改动任何数据' }, busy === 'list' ? '正在读取…' : '刷新列表'),
        h(ComposerAssistButton, { key: 'add', kind: 'primary', onClick: () => { setCreateOpen((value) => !value); setCreateError(''); setEdit(null); setReleaseTarget(null); setErase(null) }, disabled: busy !== '', expanded: createOpen, controls: 'eng-ca-memory-new' }, createOpen ? '收起添加表单' : '添加永久保护记忆')))
      if (listError) parts.push(h('div', { key: 'mem-list-error', className: 'eng-ca-error', role: 'alert' }, listError))

      if (createOpen) {
        const problem = composerMemoryFormProblem(createForm)
        const formParts = [h('legend', { key: 'legend', className: 'eng-ca-legend' }, '添加永久保护记忆'), h('div', { key: 'identity', className: 'eng-ca-note' }, '来源固定为 user_manual，操作者由服务端授权注入。添加后它会进入永久保护；不涉及 AI 优化或对话发送。')]
        formParts.push(h('div', { key: 'grid', className: 'eng-ca-form-grid' },
          h('label', { key: 'type-label', className: 'eng-ca-label' }, '记忆类型（非规则）', h('select', { className: 'eng-ca-select', value: createForm.type, disabled: busy !== '', onChange: (event) => setCreateForm(Object.assign({}, createForm, { type: event && event.target ? String(event.target.value) : '' })) }, COMPOSER_MEMORY_TYPES.map((type) => h('option', { key: type, value: type }, COMPOSER_MEMORY_TYPE_LABELS[type] + '（' + type + '）')))),
          h('label', { key: 'scope-label', className: 'eng-ca-label' }, '作用域（不支持线程）', h('select', { className: 'eng-ca-select', value: createForm.scopeKind, disabled: busy !== '', onChange: (event) => { const kind = event && event.target ? String(event.target.value) : 'user'; setCreateForm(Object.assign({}, createForm, { scopeKind: kind })) } }, h('option', { value: 'user' }, '用户（所有会话与工作区）'), h('option', { value: 'workspace' }, '当前工作区（填写标识）'), h('option', { value: 'project' }, '当前项目（填写标识）')))))
        if (createForm.scopeKind !== 'user') formParts.push(h('label', { key: 'key-label', className: 'eng-ca-label' }, (createForm.scopeKind === 'workspace' ? '工作区标识（scope.key，必填）' : '项目标识（scope.key，必填）'), h('input', { type: 'text', className: 'eng-ca-input', value: createForm.scopeKey, maxLength: 512, disabled: busy !== '', onChange: (event) => setCreateForm(Object.assign({}, createForm, { scopeKey: event && event.target ? String(event.target.value) : '' })) })))
        formParts.push(h('label', { key: 'text-label', className: 'eng-ca-label', htmlFor: 'eng-ca-memory-new-text' }, '当前记忆文本（将被直接保护，不再由模型改写）'))
        formParts.push(h('textarea', { key: 'text', id: 'eng-ca-memory-new-text', className: 'eng-ca-textarea', value: createForm.text, maxLength: 8000, disabled: busy !== '', placeholder: '写下你希望永久记住的内容…', onChange: (event) => setCreateForm(Object.assign({}, createForm, { text: event && event.target ? String(event.target.value) : '' })) }))
        if (problem) formParts.push(h('div', { key: 'problem', className: 'eng-ca-note' }, problem))
        if (createError) formParts.push(h('div', { key: 'error', className: 'eng-ca-error', role: 'alert' }, createError))
        formParts.push(h('div', { key: 'actions', className: 'eng-ca-actions' },
          h(ComposerAssistButton, { key: 'submit', kind: 'primary', onClick: createMemory, disabled: busy !== '' || !!unknown || problem !== '' }, busy === 'create' ? '正在添加并保护…' : '添加并永久保护'),
          h(ComposerAssistButton, { key: 'cancel', kind: 'quiet', onClick: () => { setCreateOpen(false); setCreateError('') }, disabled: busy === 'create' }, '取消')))
        parts.push(h('fieldset', { key: 'mem-create', id: 'eng-ca-memory-new', className: 'eng-ca-fieldset' }, formParts))
      }

      if (edit) {
        const original = itemsRef.current.find((item) => item.id === edit.id)
        const problem = composerMemoryEditProblem(edit, original)
        const editParts = [h('div', { key: 'title', className: 'eng-ca-title' }, '编辑记忆（保存为新版本）'), h('div', { key: 'meta', className: 'eng-ca-meta' }, '目标：' + edit.id + ' · 基于版本：' + edit.baseVersion), h('div', { key: 'identity', className: 'eng-ca-note' }, '不会静默覆盖旧版本：服务端必须基于当前版本生成新版本并保留历史；保护 pin 是否保留以服务端回执为准。')]
        if (original) editParts.push(h('pre', { key: 'old', className: 'eng-ca-quote' }, original.text || '（服务未返回正文）'))
        editParts.push(h('div', { key: 'grid', className: 'eng-ca-form-grid' },
          h('label', { key: 'type-label', className: 'eng-ca-label' }, '记忆类型（非规则）', h('select', { className: 'eng-ca-select', value: edit.type, disabled: busy !== '', onChange: (event) => setEdit(Object.assign({}, edit, { type: event && event.target ? String(event.target.value) : '' })) }, COMPOSER_MEMORY_TYPES.map((type) => h('option', { key: type, value: type }, COMPOSER_MEMORY_TYPE_LABELS[type] + '（' + type + '）')))),
          h('label', { key: 'scope-label', className: 'eng-ca-label' }, '作用域（不支持线程）', h('select', { className: 'eng-ca-select', value: edit.scopeKind, disabled: busy !== '', onChange: (event) => setEdit(Object.assign({}, edit, { scopeKind: event && event.target ? String(event.target.value) : 'user' })) }, h('option', { value: 'user' }, '用户（所有会话与工作区）'), h('option', { value: 'workspace' }, '工作区（填写标识）'), h('option', { value: 'project' }, '项目（填写标识）')))))
        if (edit.scopeKind !== 'user') editParts.push(h('label', { key: 'key-label', className: 'eng-ca-label' }, '作用域标识（scope.key，必填）', h('input', { type: 'text', className: 'eng-ca-input', value: edit.scopeKey, maxLength: 512, disabled: busy !== '', onChange: (event) => setEdit(Object.assign({}, edit, { scopeKey: event && event.target ? String(event.target.value) : '' })) })))
        editParts.push(h('label', { key: 'text-label', className: 'eng-ca-label', htmlFor: 'eng-ca-memory-edit-text' }, '新版本文本'))
        editParts.push(h('textarea', { key: 'text', id: 'eng-ca-memory-edit-text', className: 'eng-ca-textarea', value: edit.text, maxLength: 8000, disabled: busy !== '', onChange: (event) => setEdit(Object.assign({}, edit, { text: event && event.target ? String(event.target.value) : '' })) }))
        if (problem) editParts.push(h('div', { key: 'problem', className: 'eng-ca-note' }, problem))
        if (editError) editParts.push(h('div', { key: 'error', className: 'eng-ca-error', role: 'alert' }, editError))
        editParts.push(h('div', { key: 'actions', className: 'eng-ca-actions' },
          h(ComposerAssistButton, { key: 'save', kind: 'primary', onClick: saveEdit, disabled: busy !== '' || !!unknown || problem !== '' }, busy === 'edit' ? '正在保存新版本…' : '保存为新版本'),
          h(ComposerAssistButton, { key: 'cancel', kind: 'quiet', onClick: () => { setEdit(null); setEditError('') }, disabled: busy === 'edit' }, '取消编辑')))
        parts.push(h('div', { key: 'mem-edit', className: 'eng-ca-panel', role: 'group', 'aria-label': '编辑保护记忆' }, editParts))
      }

      if (releaseTarget) {
        const relParts = [h('div', { key: 'title', className: 'eng-ca-title' }, '确认解除这条记忆的永久保护？'), h('pre', { key: 'text', className: 'eng-ca-quote' }, releaseTarget.text || '（服务未返回正文）'), h('div', { key: 'meta', className: 'eng-ca-meta' }, '类型：' + (COMPOSER_MEMORY_TYPE_LABELS[releaseTarget.type] || releaseTarget.type) + '（' + releaseTarget.type + '） · 作用域：' + composerMemoryScopeText(releaseTarget.scope) + ' · 来源：' + composerMemorySourceText(releaseTarget.source) + ' · 当前保护：' + (releaseTarget.pinned ? '永久保护中（pinned）' : '未受保护') + ' · 当前版本：' + (releaseTarget.version || '服务未提供') + (releaseTarget.pinReason ? ' · 保护原因：' + releaseTarget.pinReason : ''))]
        relParts.push(h('div', { key: 'warning', className: 'eng-ca-warn' }, '解除后它不再享有 pinned 免疫，治理可能按热度自动隐藏或遗忘；不会硬擦除历史版本。模型自动添加的保护也可在你明确确认后解除。此操作只在你点击下方确认按钮时提交，由服务端复核版本与权限。'))
        if (releaseError) relParts.push(h('div', { key: 'error', className: 'eng-ca-error', role: 'alert' }, releaseError))
        relParts.push(h('div', { key: 'actions', className: 'eng-ca-actions' },
          h(ComposerAssistButton, { key: 'confirm', kind: 'danger', onClick: confirmRelease, disabled: busy !== '' || !!unknown }, busy === 'release' ? '正在解除保护…' : '确认解除保护'),
          h(ComposerAssistButton, { key: 'cancel', kind: 'quiet', onClick: () => { setReleaseTarget(null); setReleaseError('') }, disabled: busy === 'release' }, '取消，保留保护')))
        parts.push(h('div', { key: 'mem-release', className: 'eng-ca-panel', 'data-tone': 'attention', role: 'group', 'aria-label': '确认解除保护' }, relParts))
      }

      if (erase) {
        const snap = erase.snapshot || {}
        const pv = erase.preview || null
        const erParts = [h('div', { key: 'title', className: 'eng-ca-title' }, erase.phase === 'unknown' ? '硬擦除结果未知，请先核对' : '彻底删除（硬擦除）确认')]
        erParts.push(h('div', { key: 'target', className: 'eng-ca-danger' }, '不可恢复：硬擦除针对下方目标记忆，成功后无法从历史版本或界面恢复。目前' + (erase.phase === 'ready' ? '尚未擦除；下方只是服务端影响预览。' : erase.phase === 'loading' ? '仅请求了影响预览，尚未擦除。' : erase.phase === 'unknown' ? '结果未知，不代表已擦除或未擦除。' : '未执行擦除。')))
        erParts.push(h('pre', { key: 'text', className: 'eng-ca-quote' }, snap.text || '（服务未返回正文）'))
        erParts.push(h('div', { key: 'meta', className: 'eng-ca-meta' }, '目标标识：' + (erase.targetId || '') + ' · 类型：' + (COMPOSER_MEMORY_TYPE_LABELS[snap.type] || snap.type || '服务未提供') + '（' + (snap.type || '未知') + '） · 作用域：' + composerMemoryScopeText(snap.scope) + ' · 来源：' + composerMemorySourceText(snap.source) + ' · 当前保护：' + (snap.pinned ? '永久保护中（服务端可能拒绝，需先解除）' : '未受保护') + ' · 列表版本：' + (snap.version || '服务未提供')))
        if (erase.phase === 'loading') erParts.push(h('div', { key: 'loading', className: 'eng-ca-text', role: 'status' }, '正在读取擦除影响预览，尚未执行擦除…'))
        if (pv) {
          if (pv.baseVersion) erParts.push(h('div', { key: 'pv-version', className: 'eng-ca-meta' }, '预览绑定版本：' + pv.baseVersion))
          erParts.push(h('div', { key: 'impact-title', className: 'eng-ca-text' }, '服务端影响预览（尚未执行）：'))
          erParts.push(h('ul', { key: 'impact', className: 'eng-ca-list' }, (Array.isArray(pv.impact) ? pv.impact : []).map((line, index) => h('li', { key: 'impact-' + index }, String(line)))))
          if (pv.expiresAt) erParts.push(h('div', { key: 'expires', className: 'eng-ca-note' }, '预览令牌有效期至：' + pv.expiresAt))
          erParts.push(h('div', { key: 'note', className: 'eng-ca-note' }, '影响清单由服务端提供，可能不包含全部内部细节；停止条件、pin 释放与物理擦除均由服务端复核并执行，前端不直接删库。'))
        }
        if (erase.error) erParts.push(h('div', { key: 'error', className: 'eng-ca-error', role: erase.phase === 'unknown' ? 'alert' : 'alert' }, erase.error))
        const eraseDisabled = busy !== '' || erase.phase !== 'ready' || !pv || typeof pv.eraseToken !== 'string' || pv.eraseToken === '' || !!unknown
        erParts.push(h('div', { key: 'actions', className: 'eng-ca-actions' },
          h(ComposerAssistButton, { key: 'confirm', kind: 'danger', onClick: confirmErase, disabled: eraseDisabled }, busy === 'erase' ? '正在请求服务端擦除…' : erase.phase === 'unknown' ? '结果未知，请先核对' : '确认硬擦除（不可恢复）'),
          h(ComposerAssistButton, { key: 'cancel', kind: 'quiet', onClick: () => setErase(null), disabled: busy === 'erase' || busy === 'preview' }, erase.phase === 'unknown' ? '关闭提示（不代表已擦除）' : '取消，尚未擦除')))
        parts.push(h('div', { key: 'mem-erase', className: 'eng-ca-panel', 'data-tone': 'attention', role: 'group', 'aria-label': '确认硬擦除记忆' }, erParts))
      }

      const ordinary = items.filter((item) => item.ruleManaged !== true && item.ruleActive !== true)
      const managedRules = items.filter((item) => item.ruleManaged === true || item.ruleActive === true)
      if (listState === 'loading') parts.push(h('div', { key: 'mem-loading', className: 'eng-ca-text', role: 'status' }, '正在从服务端读取记忆列表…'))
      else if (listState === 'ready') {
        if (ordinary.length === 0) parts.push(h('div', { key: 'mem-empty', className: 'eng-ca-text' }, '服务端当前没有返回普通永久记忆。'))
        ordinary.forEach((item) => {
          const hidden = composerMemoryHidden(item)
          const lc = item.lifecycle || {}
          const ruleManaged = item.ruleManaged === true || item.ruleActive === true
          const editable = !!item.version && COMPOSER_MEMORY_TYPES.includes(item.type)
          const cardParts = []
          cardParts.push(h('div', { key: 'title', className: 'eng-ca-title' }, (COMPOSER_MEMORY_TYPE_LABELS[item.type] || item.type || '未知类型') + ' · ' + composerMemoryScopeText(item.scope)))
          cardParts.push(h('div', { key: 'meta', className: 'eng-ca-meta' }, h('span', { className: 'eng-ca-badge' }, item.pinned === true ? '永久保护中（pinned）' : '未受保护'), h('span', { className: 'eng-ca-badge' }, hidden ? '治理已隐藏' : (lc.visibility === 'visible' ? '可见（服务回执）' : '可见性以服务端为准')), item.ruleActive ? h('span', { className: 'eng-ca-badge' }, '规则已生效') : null, hidden ? null : null))
          cardParts.push(h('pre', { key: 'text', className: 'eng-ca-pre' }, item.text || '（服务未返回正文）'))
          cardParts.push(h('div', { key: 'facts', className: 'eng-ca-meta' }, '类型：' + (COMPOSER_MEMORY_TYPE_LABELS[item.type] || '未知') + '（' + (item.type || '未知') + '）', '来源：' + composerMemorySourceText(item.source), '版本：' + (item.version || '服务未提供'), '保护：' + (item.pinned ? '永久保护中（pinned=true）' : '未受保护（pinned=false）')))
          if (item.pinReason) cardParts.push(h('div', { key: 'reason', className: 'eng-ca-note' }, '保护原因：' + item.pinReason + (item.pinClass ? ' · 保护类别：' + item.pinClass : '')))
          cardParts.push(h('div', { key: 'lifecycle', className: 'eng-ca-meta' }, '治理可见性：' + (lc.visibility || '服务未提供') + ' · 治理状态：' + (lc.state || '服务未提供') + (lc.temperature ? ' · 温度：' + lc.temperature : '')))
          if (hidden) cardParts.push(h('div', { key: 'hidden', className: 'eng-ca-warn' }, '治理已自动隐藏：这条记忆不再作为可见记忆展示（并非硬擦除）。是否可恢复以服务端治理状态为准' + (typeof lc.restorable === 'boolean' ? '；可恢复：' + (lc.restorable ? '是' : '否') : '') + '。'))
          if (ruleManaged) {
            cardParts.push(h('div', { key: 'rule-note', className: 'eng-ca-note' }, item.ruleActive ? '这是一条已生效的规则型记忆；规则仍走规则审查面板，不在这里直接编辑、解除 pin 或硬擦除。' : '这是一条规则型记忆（审查状态：' + (item.activationState || '服务未提供') + '）；请在规则审查面板管理，不混同普通保护的直接 pin。'))
          } else {
            const controls = []
            controls.push(h(ComposerAssistButton, { key: 'edit', kind: 'quiet', onClick: () => openEdit(item), disabled: busy !== '' || !!unknown || !editable, title: !editable ? '服务需提供当前版本及受支持的普通记忆类型后才能编辑。' : '基于当前版本编辑，保存时生成新版本并保留旧版本' }, edit && edit.id === item.id ? '正在编辑…' : '编辑（生成新版本）'))
            if (item.pinned === true) controls.push(h(ComposerAssistButton, { key: 'release', kind: 'quiet', onClick: () => openRelease(item), disabled: busy !== '' || !!unknown || !item.version, title: !item.version ? '服务未提供当前版本，暂不能解除保护。' : '先查看确认面板，再明确确认解除永久保护' }, releaseTarget && releaseTarget.id === item.id ? '确认解除保护…' : '解除保护…'))
            controls.push(h(ComposerAssistButton, { key: 'erase', kind: 'danger', onClick: () => startErasePreview(item), disabled: busy !== '' || !!unknown, title: '先读取影响预览并确认目标，再点击第二次确认才会请求硬擦除；不可恢复' }, busy === 'preview' && erase && erase.targetId === item.id ? '正在读取擦除预览…' : '彻底删除…（不可恢复）'))
            cardParts.push(h('div', { key: 'actions', className: 'eng-ca-actions' }, controls))
          }
          parts.push(h('div', { key: 'memory-' + item.id, className: 'eng-ca-memory-card', 'data-hidden': hidden ? 'true' : undefined, 'data-rule-managed': ruleManaged ? 'true' : undefined }, cardParts))
        })
        if (managedRules.length > 0) {
          parts.push(h('div', { key: 'rules-heading', className: 'eng-ca-title', role: 'heading', 'aria-level': 4 }, '规则型记忆（仅供识别，仍由规则审查面板管理）'))
          managedRules.forEach((item) => {
            parts.push(h('div', { key: 'rule-memory-' + item.id, className: 'eng-ca-memory-card', 'data-rule-managed': 'true' },
              h('div', { key: 'title', className: 'eng-ca-title' }, '规则记忆 · ' + composerMemoryScopeText(item.scope) + ' · ' + (item.ruleActive ? '已生效' : '审查状态：' + (item.activationState || '服务未提供'))),
              h('pre', { key: 'text', className: 'eng-ca-pre' }, item.text || '（服务未返回正文）'),
              h('div', { key: 'facts', className: 'eng-ca-meta' }, '类型：规则（rule）', '来源：' + composerMemorySourceText(item.source), '版本：' + (item.version || '服务未提供')),
              h('div', { key: 'rule-note', className: 'eng-ca-note' }, '不在此处直接 pin、编辑、解除保护或硬擦除；请使用上方「永久记住（规则）」及规则审查流程。')))
          })
        }
        if (nextCursor) parts.push(h('div', { key: 'more-actions', className: 'eng-ca-actions' }, h(ComposerAssistButton, { key: 'more', onClick: () => loadList('more'), disabled: busy !== '' }, busy === 'list' ? '正在加载…' : '加载更多记忆')))
      }
      return h('div', { id: 'eng-ca-memory-manager', className: 'eng-ca-panel eng-ca-memory-panel', role: 'region', 'aria-label': '普通永久保护记忆管理' }, parts)
    }



    // ---- v1.4 轻量管理面：自动软记忆（普通检索）与结构化任务续接。只调用自有 REST，不读写宿主草稿。 ----
    const COMPOSER_V14_ERRORS = Object.freeze({
      M4_UNAVAILABLE: '忆痕服务暂不可用，本次操作结果未确认；请刷新后核对，不要重复提交。',
      M4_BAD_RECEIPT: '服务回执不完整或无法核对，本次操作结果未确认；请刷新后核对，不要重复提交。',
      M4_VERSION_CONFLICT: '这条记忆的版本已经变化，旧稿未提交；请刷新后重新修改。',
      M4_MEMORY_VERSION_CONFLICT: '这条记忆的版本已经变化，旧稿未提交；请刷新后重新修改。',
      M4_VERSION_NOT_ADVANCED: '服务未确认生成新的记忆版本，改写结果未确认；请刷新后核对原记录，不要直接重复提交。',
      M4_ERASE_NOT_CONFIRMED: '服务未确认已彻底擦除；不要假定记忆已删除，请刷新核对后重试。',
      M4_SOFT_MEMORY_PROTECTED: '这条自动软记忆当前处于保护状态，不能在这里当作普通软记忆改写或忘记；请在「保护记忆（普通）」中核对并走相应流程。',
      M4_SOFT_MEMORY_NOT_EDITABLE: '这条自动软记忆当前不可改写；请刷新列表查看其保护或生命周期状态。',
      M4_SOFT_MEMORY_NOT_FORGETTABLE: '这条自动软记忆当前不可忘记；请刷新列表查看其保护或生命周期状态。',
      TASK_CONTINUITY_BAD_REQUEST: '任务指令不合法或当前会话不受支持；任务没有改变。',
      TASK_CONTINUITY_IDEMPOTENCY_CONFLICT: '同一请求标识已用于不同的任务指令；本次未应用，请刷新状态后核对，不要直接重复提交。',
      TASK_CONTINUITY_STALE_TURN: '任务状态已经推进，这次指令基于旧状态；本次未应用，请刷新后重试。',
      TASK_CONTINUITY_UNTRUSTED_EVIDENCE: '进度证据没有通过服务端验证；不能据此把步骤标为已完成。',
      TASK_CONTINUITY_INVALID_TIME: '时间参数无效；任务没有改变。',
      TASK_CONTINUITY_INVALID_TTL: '任务续接的有效期参数无效；任务没有改变。',
      TASK_CONTINUITY_CORRUPT_STATE: '服务端任务状态受损，无法安全继续；当前不会改动任务。',
      TASK_CONTINUITY_CLOCK_SKEW: '本机与服务端时间不一致；当前无法可靠显示或修改任务续接状态。',
    })
    const COMPOSER_TASK_DIRECTIVE_TYPES = Object.freeze(['start', 'correct', 'continue', 'cancel', 'complete'])
    const COMPOSER_TASK_DIRECTIVE_LABELS = Object.freeze({ start: '开始新任务', correct: '更正当前任务', continue: '继续当前任务', cancel: '取消当前任务', complete: '标记完成' })
    const COMPOSER_TASK_IGNORED_REASONS = Object.freeze({
      'no-active-task': '当前没有可继续的活动任务',
      'correction-no-change': '更正没有带来实际变化',
      'task-cancelled': '任务已取消',
      'task-completed': '任务已完成',
      'task-expired': '任务已过期',
      'no-structured-user-directive-or-verified-evidence': '没有结构化用户指令或已验证证据',
    })
    function composerV14ErrorText(error, fallback) {
      const code = error && typeof error.code === 'string' ? error.code : ''
      if (code && Object.prototype.hasOwnProperty.call(COMPOSER_V14_ERRORS, code)) return COMPOSER_V14_ERRORS[code]
      return composerMemoryErrorText(error, fallback || '操作未完成，本次结果未确认；请刷新后核对。')
    }
    function composerV14Ambiguous(error) {
      if (composerIsUnknownOutcome(error)) return true
      return !!(error && ['M4_BAD_RECEIPT', 'M4_VERSION_NOT_ADVANCED', 'M4_ERASE_NOT_CONFIRMED'].includes(error.code))
    }
    function composerV14ReceiptError(message) {
      const error = new Error(message)
      error.code = 'M4_BAD_RECEIPT'
      return error
    }
    function composerSoftMemoryConfidenceText(soft) {
      const s = soft && typeof soft === 'object' ? soft : {}
      if (typeof s.confidence !== 'number' || !Number.isFinite(s.confidence)) return ''
      const meaning = typeof s.confidenceMeaning === 'string' ? s.confidenceMeaning.trim().slice(0, 240) : ''
      return String(s.confidence) + (meaning ? '（' + meaning + '）' : '')
    }
    function composerSoftMemoryEditProblem(edit, items) {
      if (!edit || typeof edit !== 'object') return '没有正在编辑的自动软记忆。'
      const item = (Array.isArray(items) ? items : []).find((entry) => entry && entry.id === edit.id)
      if (!item) return '这条自动软记忆已不在当前列表；请取消编辑并刷新。'
      const soft = item.soft && typeof item.soft === 'object' ? item.soft : {}
      if (item.pinned === true || soft.canCorrect !== true) return '这条自动软记忆当前不可改写；请刷新列表查看其状态。'
      if (typeof item.version !== 'string' || item.version === '') return '服务未提供当前版本；为保留历史，现在不能改写。'
      if (edit.baseVersion !== item.version) return '编辑所基于的版本与当前列表不一致；请取消编辑并刷新后重试。'
      const text = typeof edit.text === 'string' ? edit.text.trim() : ''
      if (text === '') return '请填写想保留的文本；空文本不能保存。'
      if (text.length > 8000) return '改写后的文本不能超过 8000 个字符。'
      if (text.includes(String.fromCharCode(0))) return '文本不能包含空字符。'
      if (text === String(item.text || '').trim()) return '请先实际改写内容再保存；文本与当前版本相同，不会提交。'
      return ''
    }
    function composerSoftMemoryEditReceipt(raw, expectedId, baseVersion, text) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw composerV14ReceiptError('改写回执不是可核对的记忆记录。')
      const soft = raw.soft && typeof raw.soft === 'object' && !Array.isArray(raw.soft) ? raw.soft : null
      if (raw.id !== expectedId || !soft || soft.soft !== true || soft.automatic !== true || soft.isRule !== false || raw.pinned === true) throw composerV14ReceiptError('改写回执未返回同一条普通自动软记忆。')
      if (typeof raw.version !== 'string' || raw.version === '' || raw.version === baseVersion) throw composerV14ReceiptError('改写回执没有给出高于旧稿的新版本。')
      if (raw.text !== text.trim()) throw composerV14ReceiptError('改写回执的文本与刚提交的文本不一致。')
      if (soft.correctedByUser !== true) throw composerV14ReceiptError('改写回执没有确认已由用户改写。')
      return raw
    }
    function composerSoftMemoryPreviewFrom(raw, expectedId) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw composerV14ReceiptError('忘记影响预览不是可核对的回执。')
      if (raw.memoryId !== expectedId) throw composerV14ReceiptError('忘记影响预览的目标与所选自动软记忆不一致。')
      if (typeof raw.eraseToken !== 'string' || raw.eraseToken === '') throw composerV14ReceiptError('忘记影响预览缺少可确认的一次性凭据。')
      if (raw.irreversible !== true || raw.pinned === true) throw composerV14ReceiptError('忘记影响预览没有确认这是未受保护的不可逆操作。')
      if (!Array.isArray(raw.impact) || raw.impact.some((line) => typeof line !== 'string')) throw composerV14ReceiptError('忘记影响预览的后果清单不完整。')
      return raw
    }
    function composerTaskReceiptFrom(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw composerV14ReceiptError('服务没有返回可核对的任务回执。')
      if (!['applied', 'idempotent', 'ignored'].includes(raw.status)) throw composerV14ReceiptError('服务返回了无法识别是否已应用的任务回执。')
      if (raw.idempotent !== undefined && typeof raw.idempotent !== 'boolean') throw composerV14ReceiptError('任务回执的幂等字段不合法。')
      if (raw.persisted !== undefined && typeof raw.persisted !== 'boolean') throw composerV14ReceiptError('任务回执的持久化字段不合法。')
      if (raw.reason !== undefined && (typeof raw.reason !== 'string' || !/^[a-z0-9-]{1,120}$/.test(raw.reason))) throw composerV14ReceiptError('任务回执的未应用原因不合法。')
      if (raw.taskId !== undefined && (typeof raw.taskId !== 'string' || raw.taskId.length === 0 || raw.taskId.length > 256)) throw composerV14ReceiptError('任务回执的任务标识不合法。')
      if (raw.logSeq !== undefined && (!Number.isSafeInteger(raw.logSeq) || raw.logSeq < 0)) throw composerV14ReceiptError('任务回执的日志序号不合法。')
      const out = { status: raw.status }
      for (const key of ['idempotent', 'persisted', 'reason', 'taskId', 'logSeq']) if (raw[key] !== undefined) out[key] = raw[key]
      return out
    }
    function composerTaskReceiptText(receipt) {
      const r = receipt && typeof receipt === 'object' ? receipt : {}
      if (r.status === 'applied') return '服务端回执：已应用（applied）。以下任务状态以重新读取的服务端权威投影为准。'
      if (r.status === 'idempotent') return '服务端回执：幂等重放（idempotent=true），没有再次修改任务。' + (r.reason ? ' 原处理原因：' + (COMPOSER_TASK_IGNORED_REASONS[r.reason] || r.reason) + '。' : '')
      if (r.status === 'ignored') return '服务端回执：未应用（ignored）。原因：' + (COMPOSER_TASK_IGNORED_REASONS[r.reason] || r.reason || '服务端未说明') + '。服务端没有因这次指令改变任务，不要当作成功。'
      return '任务回执状态无法识别；不要假定指令已应用，请刷新权威投影核对。'
    }
    async function composerV14Request(path, options) {
      return composerRequest(path, Object.assign({ timeoutMs: 45000 }, options || {}))
    }
    function composerTaskRequestId() {
      if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') return 'v14task-' + crypto.randomUUID()
      return 'v14task-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12)
    }
    function composerTaskLines(value) {
      return String(value || '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')
    }
    function composerTaskDirectiveFrom(form) {
      const f = form && typeof form === 'object' ? form : {}
      const type = String(f.type || '')
      if (!COMPOSER_TASK_DIRECTIVE_TYPES.includes(type)) return { problem: '请选择一种受支持的结构化任务指令。', directive: null }
      const fail = (problem) => ({ problem, directive: null })
      if (type === 'continue' || type === 'cancel' || type === 'complete') return { problem: '', directive: { type } }
      const goal = typeof f.goal === 'string' ? f.goal.trim() : ''
      if (goal.length > 8000) return fail('任务目标不能超过 8000 个字符。')
      if (goal.includes(String.fromCharCode(0))) return fail('任务目标不能包含空字符。')
      const steps = composerTaskLines(f.steps)
      if (steps.length > 64) return fail('步骤最多 64 条，请精简后重试。')
      if (steps.some((line) => line.length > 8000 || line.includes(String.fromCharCode(0)))) return fail('每条步骤都必须是非空文本且不超过 8000 个字符，不能含空字符。')
      const blockers = composerTaskLines(f.blockers)
      if (blockers.length > 64) return fail('阻塞项最多 64 条，请精简后重试。')
      if (blockers.some((line) => line.length > 8000 || line.includes(String.fromCharCode(0)))) return fail('每条阻塞项都必须是非空文本且不超过 8000 个字符，不能含空字符。')
      if (type === 'start' && goal === '') return fail('开始任务需要填写明确的目标。')
      if (type === 'correct' && goal === '' && steps.length === 0 && blockers.length === 0) return fail('更正至少需要填写目标、步骤或阻塞项之一；否则服务端不会应用。')
      const directive = { type }
      if (goal !== '') directive.goal = goal
      if (steps.length > 0) directive.steps = steps
      if (blockers.length > 0) directive.blockers = blockers
      return { problem: '', directive }
    }
    function composerTaskRequirementText(requires) {
      if (!requires || typeof requires !== 'object' || Array.isArray(requires)) return ''
      const parts = []
      for (const key of ['kind', 'path', 'sha256', 'name', 'sha']) if (typeof requires[key] === 'string' && requires[key] !== '') parts.push(key + '=' + requires[key].slice(0, 260))
      return parts.join('；')
    }
    function composerTaskDeliverableText(entry) {
      if (!entry || typeof entry !== 'object') return ''
      if (entry.kind === 'file') return '文件：' + String(entry.path || '服务未提供路径') + (entry.sha256 ? ' · sha256=' + String(entry.sha256) : ' · 未提供内容哈希')
      if (entry.kind === 'commit') return '提交：' + String(entry.sha || '服务未提供提交标识')
      return '已验证交付物：' + String(entry.kind || '未说明类型')
    }
    function composerTaskCheckText(entry) {
      if (!entry || typeof entry !== 'object') return ''
      return String(entry.name || '未命名检查') + ' · passed=' + String(entry.passed === true) + ' · exitCode=' + String(entry.exitCode) + ' · verifiedAt=' + String(entry.verifiedAt || '服务未提供') + (Array.isArray(entry.evidenceIds) && entry.evidenceIds.length ? ' · evidence=' + entry.evidenceIds.join(', ') : '')
    }
    function SoftMemoryManager(props) {
      const sessionId = String((props && props.sessionId) || '')
      const [items, setItems] = useState([])
      const [nextCursor, setNextCursor] = useState(null)
      const [loaded, setLoaded] = useState(false)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [unknown, setUnknown] = useState('')
      const [edit, setEdit] = useState(null)
      const [forget, setForget] = useState(null)
      const mountedRef = useRef(false)
      const busyRef = useRef('')
      const abortRef = useRef(null)
      const seqRef = useRef(0)
      useEffect(() => {
        mountedRef.current = true
        loadList('initial')
        return () => { mountedRef.current = false; seqRef.current += 1; if (abortRef.current) { try { abortRef.current.abort() } catch { /* noop */ } abortRef.current = null } }
      }, [sessionId])
      function beginBusy(token) {
        if (busyRef.current !== '') return false
        busyRef.current = token
        setBusy(token)
        return true
      }
      function finishBusy(token) {
        if (busyRef.current !== token) return
        busyRef.current = ''
        if (mountedRef.current) setBusy('')
      }
      async function loadList(mode) {
        if (sessionId === '') return
        const token = mode === 'more' ? 'more' : 'list'
        if (!beginBusy(token)) return
        const seq = ++seqRef.current
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        abortRef.current = controller
        setError('')
        if (mode !== 'more') setUnknown('')
        try {
          const query = '/m4/soft-memories?sessionId=' + encodeURIComponent(sessionId) + '&limit=50' + (mode === 'more' && nextCursor ? '&cursor=' + encodeURIComponent(nextCursor) : '')
          const raw = await composerV14Request(query, { method: 'GET', signal: controller ? controller.signal : undefined })
          if (!mountedRef.current || seq !== seqRef.current) return
          if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.items)) throw composerV14ReceiptError('服务没有返回可核对的自动软记忆列表。')
          const next = raw.nextCursor
          if (next !== null && next !== undefined && (typeof next !== 'string' || next.length > 512)) throw composerV14ReceiptError('自动软记忆列表的分页信息不合法。')
          const listed = raw.items.filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && item.soft && item.soft.automatic === true && item.soft.soft === true && item.soft.isRule === false)
          if (listed.length !== raw.items.length) throw composerV14ReceiptError('自动软记忆列表含无法核对或非普通软记忆的条目。')
          if (mode === 'more') {
            setItems((previous) => { const seen = new Set(previous.map((entry) => entry.id)); return previous.concat(listed.filter((entry) => !seen.has(entry.id))) })
          } else {
            setItems(listed)
            setEdit(null)
            setForget(null)
            if (mode === 'refresh') { setNotice('列表已重新从服务端读取；此前未确认提示与编辑草稿已清除，请以当前列表为准。'); setUnknown('') }
          }
          setNextCursor(typeof next === 'string' && next !== '' ? next : null)
          setLoaded(true)
        } catch (caught) {
          if (!mountedRef.current || seq !== seqRef.current) return
          if (caught && caught.code === 'aborted') return
          setError(composerV14ErrorText(caught, '无法读取自动软记忆列表；请稍后刷新重试。'))
        } finally {
          if (abortRef.current === controller) abortRef.current = null
          finishBusy(token)
        }
      }
      function openEdit(item) {
        if (busyRef.current !== '' || unknown !== '') return
        setError(''); setNotice(''); setForget(null)
        setEdit({ id: item.id, baseVersion: typeof item.version === 'string' ? item.version : '', text: String(item.text || '') })
      }
      async function saveEdit() {
        if (busyRef.current !== '' || unknown !== '') return
        const current = edit
        const problem = composerSoftMemoryEditProblem(current, items)
        if (problem !== '') { setError(problem); return }
        const token = 'edit'
        if (!beginBusy(token)) return
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        abortRef.current = controller
        const text = current.text.trim()
        setError(''); setNotice('')
        try {
          const raw = await composerV14Request('/m4/soft-memories/' + encodeURIComponent(current.id), { method: 'PATCH', body: { sessionId: sessionId, baseVersion: current.baseVersion, text: text }, signal: controller ? controller.signal : undefined })
          if (!mountedRef.current) return
          const updated = composerSoftMemoryEditReceipt(raw, current.id, current.baseVersion, text)
          setItems((previous) => previous.map((entry) => entry.id === updated.id ? updated : entry))
          setEdit(null)
          setNotice('服务端确认这条自动软记忆已由你改写（correctedByUser=true，版本 ' + String(updated.version) + '）。它仍是普通检索软记忆，不会变成规则或永久保护；旧版本保留在服务端，详见下方。')
        } catch (caught) {
          if (!mountedRef.current || (caught && caught.code === 'aborted')) return
          if (caught && (caught.code === 'M4_VERSION_CONFLICT' || caught.code === 'M4_MEMORY_VERSION_CONFLICT')) { setEdit(null); setError(composerV14ErrorText(caught)); return }
          if (composerV14Ambiguous(caught)) setUnknown(composerV14ErrorText(caught, '改写请求结果未确认：服务端可能已生成新版本。请先刷新列表核对文本和版本，不要直接重复提交。'))
          else setError(composerV14ErrorText(caught, '改写未完成；请稍后重试或刷新列表核对。'))
        } finally {
          if (abortRef.current === controller) abortRef.current = null
          finishBusy(token)
        }
      }
      async function previewForget(item) {
        if (busyRef.current !== '' || unknown !== '' || item.pinned === true || !item.soft || item.soft.canForget !== true) return
        const token = 'preview'
        if (!beginBusy(token)) return
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        abortRef.current = controller
        setError(''); setNotice('')
        try {
          const raw = await composerV14Request('/m4/soft-memories/' + encodeURIComponent(item.id) + '/forget/preview', { method: 'POST', body: { sessionId: sessionId }, signal: controller ? controller.signal : undefined })
          if (!mountedRef.current) return
          const preview = composerSoftMemoryPreviewFrom(raw, item.id)
          setEdit(null)
          setForget({ id: item.id, preview: preview, snapshot: item })
        } catch (caught) {
          if (!mountedRef.current || (caught && caught.code === 'aborted')) return
          if (composerIsUnknownOutcome(caught)) setError('读取彻底忘记的影响预览超时或连接中断；尚未执行任何擦除，可以稍后重试。')
          else setError(composerV14ErrorText(caught, '无法读取彻底忘记的影响预览；尚未擦除，请稍后重试。'))
        } finally {
          if (abortRef.current === controller) abortRef.current = null
          finishBusy(token)
        }
      }
      async function confirmForget() {
        if (busyRef.current !== '' || unknown !== '' || !forget || !forget.preview) return
        const targetId = forget.id
        const token = 'erase'
        if (!beginBusy(token)) return
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        abortRef.current = controller
        setError(''); setNotice('')
        try {
          const raw = await composerV14Request('/m4/memories/' + encodeURIComponent(targetId) + '/erase/confirm', { method: 'POST', body: { eraseToken: forget.preview.eraseToken, confirm: true }, signal: controller ? controller.signal : undefined })
          if (!mountedRef.current) return
          if (!raw || typeof raw !== 'object' || raw.memoryId !== targetId || raw.erased !== true) throw Object.assign(new Error('擦除回执未确认同一条记忆已擦除'), { code: 'M4_ERASE_NOT_CONFIRMED' })
          setItems((previous) => previous.filter((entry) => entry.id !== targetId))
          if (edit && edit.id === targetId) setEdit(null)
          setForget(null)
          setNotice('服务端回执确认已彻底忘记这条自动软记忆（erased=true' + (raw.alreadyErased === true ? '；服务端表示此前已擦除' : '') + '）。这是永久擦除，不可恢复。')
        } catch (caught) {
          if (!mountedRef.current || (caught && caught.code === 'aborted')) return
          if (composerV14Ambiguous(caught)) setUnknown(composerV14ErrorText(caught, '彻底忘记请求结果未确认：服务端可能已执行或尚未执行擦除。不要假定已删除，请点击刷新列表核对。'))
          else setError(composerV14ErrorText(caught, '没有收到彻底忘记的确认回执；不要假定已删除，请刷新核对后再决定是否重试。'))
        } finally {
          if (abortRef.current === controller) abortRef.current = null
          finishBusy(token)
        }
      }
      const parts = []
      parts.push(h('div', { key: 'title', className: 'eng-ca-title' }, '自动软记忆（普通检索）'))
      parts.push(h('div', { key: 'identity', className: 'eng-ca-warn' }, '这里是模型从对话自动提取的普通软记忆：不是规则，不是永久保护，也不是 pin。模型推断未经你的验证，可能不准确或过时；你可以逐条改写或彻底忘记。'))
      parts.push(h('div', { key: 'notice', className: 'eng-ca-note' }, '列表只读取服务端根据当前会话批准的可见范围；你看不到其它工作区的自动软记忆。编辑不会改规则，忘记是不可恢复的硬擦除。'))
      if (error) parts.push(h('div', { key: 'error', className: 'eng-ca-error', role: 'alert' }, error))
      if (unknown) parts.push(h('div', { key: 'unknown', className: 'eng-ca-danger', role: 'alert' }, unknown))
      if (notice) parts.push(h('div', { key: 'status', className: 'eng-ca-text', role: 'status' }, notice))
      const controls = [h(ComposerAssistButton, { key: 'refresh', kind: 'quiet', onClick: () => { if (busyRef.current === '') loadList('refresh') }, disabled: busy !== '', title: '重新从服务端读取自动软记忆；清除未确认提示和编辑草稿，不自动重试写入。' }, busy === 'list' ? '正在读取…' : '刷新自动软记忆')]
      parts.push(h('div', { key: 'actions', className: 'eng-ca-actions' }, controls))
      if (!loaded && busy === 'list') parts.push(h('div', { key: 'loading', className: 'eng-ca-text', role: 'status' }, '正在从服务端读取自动软记忆…'))
      else if (loaded && items.length === 0) parts.push(h('div', { key: 'empty', className: 'eng-ca-text' }, '服务端当前没有返回可管理的自动软记忆。'))
      if (loaded) items.forEach((item, index) => {
        const soft = item.soft && typeof item.soft === 'object' ? item.soft : {}
        const editable = soft.canCorrect === true && item.pinned !== true && typeof item.version === 'string' && item.version !== ''
        const forgettable = soft.canForget === true && item.pinned !== true
        const card = []
        const badges = [h('span', { key: 'auto', className: 'eng-ca-badge' }, '自动提取'), h('span', { key: 'search', className: 'eng-ca-badge' }, '普通检索 · 非规则 · 非 pin'), h('span', { key: 'verify', className: 'eng-ca-badge' }, soft.correctedByUser === true ? '已由你改写（correctedByUser=true）' : '模型推断，尚未由你验证')]
        card.push(h('div', { key: 'badges', className: 'eng-ca-meta' }, badges))
        card.push(h('pre', { key: 'text', className: 'eng-ca-pre' }, String(item.text || '（服务未返回正文）')))
        card.push(h('div', { key: 'facts', className: 'eng-ca-meta' }, '类型：' + (COMPOSER_MEMORY_TYPE_LABELS[item.type] || '偏好/事实等普通检索记忆') + '（' + String(item.type || '未说明') + '）', '当前版本：' + String(item.version || '服务未提供'), '修改方式：' + (soft.correctedByUser === true ? '已由用户改写' : '模型自动记录'), '可信度提示：可能过时或错误，不是已核实的用户事实'))
        if (typeof soft.source === 'string' && soft.source !== '') card.push(h('div', { key: 'source', className: 'eng-ca-note' }, '自动记录来源：' + soft.source.slice(0, 240)))
        if (typeof soft.why === 'string' && soft.why.trim() !== '') card.push(h('div', { key: 'why', className: 'eng-ca-text' }, '模型给出的提取理由（未经验证）：' + soft.why.slice(0, 1200)))
        const conf = composerSoftMemoryConfidenceText(soft)
        if (conf !== '') card.push(h('div', { key: 'confidence', className: 'eng-ca-note' }, '模型自评置信度（不是事实核验）：' + conf))
        if (soft.mayBeOutdated === true) card.push(h('div', { key: 'outdated', className: 'eng-ca-note' }, '服务端提示：这条自动软记忆可能已过时，请核对后改写或忘记。'))
        const guidance = soft.guidance && typeof soft.guidance === 'object' ? soft.guidance : {}
        if (!editable && typeof guidance.correct === 'string' && guidance.correct.trim() !== '') card.push(h('div', { key: 'g-correct', className: 'eng-ca-note' }, '暂不可改写：' + guidance.correct.slice(0, 400)))
        if (!forgettable && typeof guidance.forget === 'string' && guidance.forget.trim() !== '') card.push(h('div', { key: 'g-forget', className: 'eng-ca-note' }, '暂不可忘记：' + guidance.forget.slice(0, 400)))
        const actionParts = []
        if (editable) actionParts.push(h(ComposerAssistButton, { key: 'edit', kind: 'quiet', onClick: () => openEdit(item), disabled: busy !== '' || !!unknown || !!edit || !!forget, title: '由你改写文本并保存为新版本；不会修改草稿、规则或 pin' }, edit && edit.id === item.id ? '正在改写…' : '由我改写这条…'))
        if (forgettable) actionParts.push(h(ComposerAssistButton, { key: 'forget', kind: 'danger', onClick: () => previewForget(item), disabled: busy !== '' || !!unknown || !!edit || !!forget, title: '先读取服务端不可逆影响预览，再单独确认才会彻底忘记' }, busy === 'preview' && forget && forget.id === item.id ? '正在读取影响预览…' : '忘记这条…（不可恢复）'))
        if (actionParts.length > 0) card.push(h('div', { key: 'actions', className: 'eng-ca-actions' }, actionParts))
        if (edit && edit.id === item.id) {
          const problem = composerSoftMemoryEditProblem(edit, items)
          card.push(h('div', { key: 'edit-box', className: 'eng-ca-fieldset' },
            h('label', { className: 'eng-ca-label', htmlFor: 'eng-ca-soft-edit-' + index }, '改写后的文本（保存时服务端会生成新版本，并标注由你改写）'),
            h('textarea', { id: 'eng-ca-soft-edit-' + index, className: 'eng-ca-textarea', value: edit.text, disabled: busy !== '' || !!unknown, placeholder: '只改写这条普通软记忆；不会变成规则或永久保护', onChange: (event) => { const value = event.target.value; setEdit((previous) => previous ? Object.assign({}, previous, { text: value }) : previous) } }),
            h('div', { key: 'edit-meta', className: 'eng-ca-note' }, '编辑基于版本 ' + edit.baseVersion + '。若期间版本变化，服务端会拒绝旧稿；保存成功只表示文本已由你改写，不表示它变成永久规则。'),
            problem ? h('div', { key: 'edit-problem', className: 'eng-ca-note', role: 'status' }, problem) : null,
            h('div', { key: 'edit-actions', className: 'eng-ca-actions' },
              h(ComposerAssistButton, { key: 'save', kind: 'primary', onClick: saveEdit, disabled: busy !== '' || !!unknown || problem !== '' }, busy === 'edit' ? '正在保存新版本…' : '保存我的改写'),
              h(ComposerAssistButton, { key: 'cancel', kind: 'quiet', onClick: () => setEdit(null), disabled: busy !== '' }, '取消改写'))))
        }
        if (forget && forget.id === item.id) {
          const pv = forget.preview || {}
          const canConfirm = busy === '' && !unknown && typeof pv.eraseToken === 'string' && pv.eraseToken !== '' && Array.isArray(pv.impact)
          card.push(h('div', { key: 'forget-box', className: 'eng-ca-danger', role: 'group', 'aria-label': '确认彻底忘记自动软记忆' },
            h('strong', null, '彻底忘记确认：不可恢复'),
            h('div', null, '当前仅显示服务端影响预览，尚未擦除。只有你再次明确确认，才会请求硬擦除；成功后不能从界面或历史版本恢复。'),
            h('pre', { className: 'eng-ca-quote' }, String((forget.snapshot && forget.snapshot.text) || pv.text || '（服务未返回正文）')),
            h('div', { className: 'eng-ca-meta' }, '预览绑定版本：' + String(pv.baseVersion || '服务未提供') + (pv.expiresAt ? ' · 预览有效期至：' + pv.expiresAt : '')),
            h('div', { className: 'eng-ca-text' }, '服务端后果清单（尚未执行）：'),
            h('ul', { className: 'eng-ca-list' }, (Array.isArray(pv.impact) ? pv.impact : []).map((line, lineIndex) => h('li', { key: 'impact-' + lineIndex }, String(line)))),
            h('div', { className: 'eng-ca-note' }, '影响清单可能不包含全部内部细节；是否可擦除及物理擦除由服务端复核并执行，前端不直接删库。'),
            h('div', { className: 'eng-ca-actions' },
              h(ComposerAssistButton, { key: 'confirm-forget', kind: 'danger', onClick: confirmForget, disabled: !canConfirm }, busy === 'erase' ? '正在请求彻底忘记…' : '确认彻底忘记（不可恢复）'),
              h(ComposerAssistButton, { key: 'cancel-forget', kind: 'quiet', onClick: () => setForget(null), disabled: busy !== '' }, '取消，尚未擦除'))))
        }
        parts.push(h('div', { key: 'soft-memory-' + item.id, className: 'eng-ca-memory-card', 'data-automatic': 'true', 'data-soft-memory': 'true' }, card))
      })
      if (loaded && nextCursor) parts.push(h('div', { key: 'more', className: 'eng-ca-actions' }, h(ComposerAssistButton, { key: 'load-more', kind: 'quiet', onClick: () => loadList('more'), disabled: busy !== '' || !!unknown }, busy === 'more' ? '正在加载更多…' : '加载更多自动软记忆')))
      return h('div', { id: 'eng-ca-soft-memory-manager', className: 'eng-ca-panel eng-ca-memory-panel', role: 'region', 'aria-label': '自动软记忆（普通检索）管理' }, parts)
    }


    function TaskContinuityManager(props) {
      const sessionId = String((props && props.sessionId) || '')
      const [projection, setProjection] = useState(null)
      const [loaded, setLoaded] = useState(false)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [unknown, setUnknown] = useState('')
      const [receipt, setReceipt] = useState(null)
      const [formOpen, setFormOpen] = useState(false)
      const [form, setForm] = useState({ type: 'start', goal: '', steps: '', blockers: '' })
      const mountedRef = useRef(false)
      const busyRef = useRef('')
      const abortRef = useRef(null)
      const seqRef = useRef(0)
      useEffect(() => {
        mountedRef.current = true
        loadProjection('initial')
        return () => { mountedRef.current = false; seqRef.current += 1; if (abortRef.current) { try { abortRef.current.abort() } catch { /* noop */ } abortRef.current = null } }
      }, [sessionId])
      function beginBusy(token) {
        if (busyRef.current !== '') return false
        busyRef.current = token
        setBusy(token)
        return true
      }
      function finishBusy(token) {
        if (busyRef.current !== token) return
        busyRef.current = ''
        if (mountedRef.current) setBusy('')
      }
      async function loadProjection(mode) {
        if (sessionId === '') return
        const token = 'projection'
        if (!beginBusy(token)) return
        const seq = ++seqRef.current
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        abortRef.current = controller
        if (mode === 'refresh') { setUnknown(''); setReceipt(null); setNotice(''); setError('') }
        if (mode === 'initial') setError('')
        try {
          const raw = await composerV14Request('/m4/task-continuity?sessionId=' + encodeURIComponent(sessionId), { method: 'GET', signal: controller ? controller.signal : undefined })
          if (!mountedRef.current || seq !== seqRef.current) return
          if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !['none', 'active'].includes(raw.status)) throw composerV14ReceiptError('任务续接投影不是可核对的服务端状态。')
          if (raw.status === 'active' && (!raw.task || typeof raw.task !== 'object' || Array.isArray(raw.task) || typeof raw.task.goal !== 'string')) throw composerV14ReceiptError('活动任务的权威投影缺少任务目标。')
          if (raw.status === 'none' && raw.task !== null && raw.task !== undefined) throw composerV14ReceiptError('没有活动任务时却返回了任务详情。')
          setProjection(raw)
          setLoaded(true)
          setError('')
          if (mode === 'refresh') setNotice('已重新读取服务端权威任务状态，并清除此前未确认提示。')
        } catch (caught) {
          if (!mountedRef.current || seq !== seqRef.current) return
          if (caught && caught.code === 'aborted') return
          setError(composerV14ErrorText(caught, '无法读取服务端权威任务状态；请稍后刷新重试。'))
        } finally {
          if (abortRef.current === controller) abortRef.current = null
          finishBusy(token)
        }
      }
      async function submitDirective() {
        if (busyRef.current !== '' || unknown !== '') return
        const built = composerTaskDirectiveFrom(form)
        if (built.problem !== '' || !built.directive) { setError(built.problem || '任务指令不完整。'); return }
        const token = 'submit'
        if (!beginBusy(token)) return
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        abortRef.current = controller
        setError(''); setNotice(''); setReceipt(null)
        let shouldReload = false
        try {
          // One host-generated key per user submission. Reusing this same key for a transport retry is idempotent; editing the directive requires a new submission/key.
          const raw = await composerV14Request('/m4/task-continuity/directives', { method: 'POST', body: { sessionId: sessionId, directive: built.directive, requestId: composerTaskRequestId() }, signal: controller ? controller.signal : undefined })
          if (!mountedRef.current) return
          const accepted = composerTaskReceiptFrom(raw)
          setReceipt(accepted)
          shouldReload = true
          if (accepted.status === 'applied' || accepted.status === 'idempotent') {
            setForm((previous) => ({ type: previous.type, goal: '', steps: '', blockers: '' }))
            setFormOpen(false)
          }
        } catch (caught) {
          if (!mountedRef.current || (caught && caught.code === 'aborted')) return
          if (composerV14Ambiguous(caught)) setUnknown('提交任务指令超时、连接中断或回执无法核对：服务端可能已应用，也可能尚未应用。请先刷新并读取权威任务状态，再决定是否重新提交；不要直接重复提交。')
          else setError(composerV14ErrorText(caught, '提交任务指令没有成功确认；不要假定已应用，请刷新权威投影核对。'))
        } finally {
          if (abortRef.current === controller) abortRef.current = null
          finishBusy(token)
        }
        if (shouldReload && mountedRef.current) await loadProjection('after')
      }
      function updateForm(key, value) { setForm((previous) => Object.assign({}, previous, { [key]: value })) }
      const parts = []
      parts.push(h('div', { key: 'title', className: 'eng-ca-title' }, '任务续接（服务端权威投影）'))
      parts.push(h('div', { key: 'intro', className: 'eng-ca-note' }, '这里只显示服务端 reducer 返回的当前任务状态。聊天文字与模型自述不会被解析为任务或进度；新建、更正、继续、取消、完成都必须由你在下方填写并明确提交结构化指令。'))
      if (error) parts.push(h('div', { key: 'error', className: 'eng-ca-error', role: 'alert' }, error))
      if (unknown) parts.push(h('div', { key: 'unknown', className: 'eng-ca-danger', role: 'alert' }, unknown))
      if (notice) parts.push(h('div', { key: 'notice', className: 'eng-ca-text', role: 'status' }, notice))
      parts.push(h('div', { key: 'refresh-row', className: 'eng-ca-actions' }, h(ComposerAssistButton, { key: 'refresh', kind: 'quiet', onClick: () => { if (busyRef.current === '') loadProjection('refresh') }, disabled: busy !== '', title: '重新读取服务端权威任务投影；清除未确认提示，不自动重试写入' }, busy === 'projection' ? '正在刷新状态…' : '刷新任务状态')))
      if (!loaded && busy === 'projection') parts.push(h('div', { key: 'loading', className: 'eng-ca-text', role: 'status' }, '正在读取服务端权威任务状态…'))
      if (loaded && projection) {
        const proj = projection
        const coreMeta = '投影版本：' + String(proj.version || '服务未提供') + ' · 服务端评估时间：' + String(proj.evaluatedAt || '服务未提供') + ' · 有效期（毫秒）：' + String(proj.ttlMs !== undefined ? proj.ttlMs : '服务未提供')
        if (proj.status === 'none') {
          const reasonLabels = Object.assign({ 'no-task': '当前作用域尚未登记活动任务', expired: '任务已过期，不再作为活动任务' }, COMPOSER_TASK_IGNORED_REASONS)
          parts.push(h('div', { key: 'projection-none', className: 'eng-ca-card', 'data-task-status': 'none' }, h('div', { className: 'eng-ca-title' }, '服务端权威投影：当前没有活动任务'), h('div', { className: 'eng-ca-text' }, '原因：' + (reasonLabels[proj.reason] || String(proj.reason || '服务端未说明')) + (proj.reason ? '（' + String(proj.reason) + '）' : '')), h('div', { className: 'eng-ca-meta' }, coreMeta)))
        } else {
          const task = proj.task
          const progress = task.progress && typeof task.progress === 'object' && !Array.isArray(task.progress) ? task.progress : {}
          const verifiedSteps = (Array.isArray(progress.verifiedSteps) ? progress.verifiedSteps : []).filter((step) => step && typeof step === 'object' && !Array.isArray(step))
          const nextSteps = (Array.isArray(task.nextSteps) ? task.nextSteps : []).filter((step) => step && typeof step === 'object' && !Array.isArray(step))
          const blockers = (Array.isArray(task.blockers) ? task.blockers : []).filter((line) => typeof line === 'string')
          const deliverables = (Array.isArray(task.deliverables) ? task.deliverables : []).filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
          const verifiedChecks = (Array.isArray(task.verifiedChecks) ? task.verifiedChecks : []).filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
          const card = []
          card.push(h('div', { key: 'task-title', className: 'eng-ca-title' }, '服务端权威投影：活动任务'))
          card.push(h('div', { key: 'goal', className: 'eng-ca-quote' }, task.goal))
          card.push(h('div', { key: 'meta', className: 'eng-ca-meta' }, '任务标识：' + String(task.taskId || '服务未提供') + ' · 目标版本：' + String(task.goalVersion) + ' · 代次：' + String(task.generation), coreMeta))
          card.push(h('div', { key: 'progress', className: 'eng-ca-text' }, '验证进度（仅服务端证据）：已验证 ' + String(Number.isSafeInteger(progress.verifiedStepCount) ? progress.verifiedStepCount : verifiedSteps.length) + ' / 共 ' + String(Number.isSafeInteger(progress.totalSteps) ? progress.totalSteps : '服务未提供') + ' 条；待验证 ' + String(Number.isSafeInteger(progress.pendingStepCount) ? progress.pendingStepCount : nextSteps.length) + ' 条。'))
          if (verifiedSteps.length === 0) card.push(h('div', { key: 'verified-empty', className: 'eng-ca-note' }, '目前没有经服务端 reducer 证据验证通过的步骤。'))
          else card.push(h('div', { key: 'verified', className: 'eng-ca-card' }, h('strong', null, '已验证步骤（服务端证据）'), h('ul', { className: 'eng-ca-list' }, verifiedSteps.map((step, stepIndex) => h('li', { key: 'verified-' + stepIndex }, String(step.text || '未命名步骤') + ' · verifiedAt=' + String(step.verifiedAt || '服务未提供') + ' · evidenceIds=' + (Array.isArray(step.evidenceIds) ? step.evidenceIds.join(', ') : '服务未提供'))))))
          if (nextSteps.length > 0) card.push(h('div', { key: 'next', className: 'eng-ca-card' }, h('strong', null, '下一步（待完成，并非已验证）'), h('ol', { className: 'eng-ca-list' }, nextSteps.map((step, stepIndex) => { const req = composerTaskRequirementText(step.requires); return h('li', { key: 'next-' + stepIndex }, String(step.text || '未命名步骤') + (req ? ' · 服务端验证要求：' + req : '')) }))))
          if (blockers.length > 0) card.push(h('div', { key: 'blockers', className: 'eng-ca-warn' }, h('strong', null, '阻塞项（服务端权威状态）'), h('ul', { className: 'eng-ca-list' }, blockers.map((line, lineIndex) => h('li', { key: 'blocker-' + lineIndex }, line)))))
          else card.push(h('div', { key: 'blockers-none', className: 'eng-ca-note' }, '阻塞项：服务端当前未列出。'))
          if (deliverables.length > 0) card.push(h('div', { key: 'deliverables', className: 'eng-ca-card' }, h('strong', null, '已验证交付物（服务端证据）'), h('ul', { className: 'eng-ca-list' }, deliverables.map((entry, entryIndex) => h('li', { key: 'deliverable-' + entryIndex }, composerTaskDeliverableText(entry))))))
          if (verifiedChecks.length > 0) card.push(h('div', { key: 'checks', className: 'eng-ca-card' }, h('strong', null, '已验证检查（服务端证据）'), h('ul', { className: 'eng-ca-list' }, verifiedChecks.map((entry, entryIndex) => h('li', { key: 'check-' + entryIndex }, composerTaskCheckText(entry))))))
          card.push(h('div', { key: 'times', className: 'eng-ca-note' }, '最近服务端活动：' + String(task.lastActivityAt || '服务未提供') + ' · 过期时间：' + String(task.expiresAt || '服务未提供')))
          parts.push(h('div', { key: 'projection-active', className: 'eng-ca-card', 'data-task-status': 'active' }, card))
        }
      }
      if (receipt) {
        const status = receipt.status
        parts.push(h('div', { key: 'receipt', className: status === 'ignored' ? 'eng-ca-warn' : 'eng-ca-card', role: 'status', 'data-receipt-status': status },
          h('strong', null, '结构化任务指令回执'),
          h('div', { className: 'eng-ca-text' }, composerTaskReceiptText(receipt)),
          receipt.taskId ? h('div', { className: 'eng-ca-meta' }, '任务标识：' + receipt.taskId) : null,
          receipt.logSeq !== undefined ? h('div', { className: 'eng-ca-meta' }, '服务端日志序号：' + String(receipt.logSeq)) : null))
      }
      const built = composerTaskDirectiveFrom(form)
      const formDisabled = busy !== '' || !!unknown
      if (!formOpen) parts.push(h('div', { key: 'form-toggle', className: 'eng-ca-actions' }, h(ComposerAssistButton, { key: 'open-form', kind: 'quiet', onClick: () => setFormOpen(true), disabled: formDisabled, title: '由你手动填写结构化任务指令；不会解析聊天文字或自动推断任务状态' }, '填写结构化任务指令…')))
      else {
        const labels = COMPOSER_TASK_DIRECTIVE_TYPES
        const fields = [h('label', { key: 'type-label', className: 'eng-ca-label', htmlFor: 'eng-ca-task-type' }, '指令类型（由你显式选择）'), h('select', { key: 'type', id: 'eng-ca-task-type', className: 'eng-ca-select', value: form.type, disabled: formDisabled, onChange: (event) => updateForm('type', event.target.value) }, labels.map((type) => h('option', { key: type, value: type }, COMPOSER_TASK_DIRECTIVE_LABELS[type] + '（' + type + '）')))]
        if (form.type === 'start' || form.type === 'correct') {
          fields.push(h('label', { key: 'goal-label', className: 'eng-ca-label', htmlFor: 'eng-ca-task-goal' }, form.type === 'start' ? '任务目标（必填）' : '更正后的任务目标（只改目标时填写；留空表示不改目标）'))
          fields.push(h('input', { key: 'goal', id: 'eng-ca-task-goal', type: 'text', className: 'eng-ca-input', value: form.goal, maxLength: 8000, disabled: formDisabled, placeholder: '只写你明确设定的任务目标；由服务端登记为结构化用户指令', onChange: (event) => updateForm('goal', event.target.value) }))
          fields.push(h('label', { key: 'steps-label', className: 'eng-ca-label', htmlFor: 'eng-ca-task-steps' }, '步骤（每行一条；更正时至少填写目标、步骤、阻塞项之一）'))
          fields.push(h('textarea', { key: 'steps', id: 'eng-ca-task-steps', className: 'eng-ca-textarea', value: form.steps, disabled: formDisabled, placeholder: '每行一条待完成步骤；最多 64 条，每行不超过 8000 字符。这里的步骤只是待办，不会自动标为已验证。', onChange: (event) => updateForm('steps', event.target.value) }))
          fields.push(h('label', { key: 'blockers-label', className: 'eng-ca-label', htmlFor: 'eng-ca-task-blockers' }, '阻塞项（每行一条；没有可留空）'))
          fields.push(h('textarea', { key: 'blockers', id: 'eng-ca-task-blockers', className: 'eng-ca-textarea', value: form.blockers, disabled: formDisabled, placeholder: '每行一个你明确登记的阻塞项；最多 64 条，每行不超过 8000 字符。', onChange: (event) => updateForm('blockers', event.target.value) }))
          fields.push(h('div', { key: 'field-note', className: 'eng-ca-note' }, form.type === 'correct' ? '更正只提交你填写的非空字段；若与服务端当前任务没有实际差别，服务端会返回 ignored，不代表已修改。' : '开始任务后，只有服务端 reducer 依据受信任证据才能推进已验证进度；模型回复里的自述不会被当作证据。'))
        } else {
          const hints = { continue: '仅提交 { type: "continue" }；不会携带目标、步骤或伪造进度。', cancel: '仅提交 { type: "cancel" }；这是你显式取消当前任务。', complete: '仅提交 { type: "complete" }；是否应用以及最终状态由服务端权威回执和投影决定。' }
          fields.push(h('div', { key: 'type-note', className: 'eng-ca-note' }, hints[form.type] || '只提交明确的类型，不携带其它字段。'))
        }
        if (built.problem !== '') fields.push(h('div', { key: 'problem', className: 'eng-ca-note', role: 'status' }, built.problem))
        fields.push(h('div', { key: 'form-actions', className: 'eng-ca-actions' },
          h(ComposerAssistButton, { key: 'submit', kind: 'primary', onClick: submitDirective, disabled: formDisabled || built.problem !== '' }, busy === 'submit' ? '正在提交任务指令…' : '提交结构化任务指令'),
          h(ComposerAssistButton, { key: 'cancel-form', kind: 'quiet', onClick: () => setFormOpen(false), disabled: busy !== '' }, '收起指令表单（尚未提交）')))
        parts.push(h('div', { key: 'task-form', className: 'eng-ca-card', 'data-tone': 'attention', role: 'group', 'aria-label': '填写结构化任务续接指令' }, h('strong', null, '显式结构化指令（仅在点击提交后发送）'), fields))
      }
      return h('div', { id: 'eng-ca-task-continuity-manager', className: 'eng-ca-panel eng-ca-memory-panel', role: 'region', 'aria-label': '任务续接（结构化权威投影）管理' }, parts)
    }

    MemoryManager.__v14 = Object.freeze({
      SoftMemoryManager,
      TaskContinuityManager,
      COMPOSER_V14_ERRORS,
      COMPOSER_TASK_DIRECTIVE_TYPES,
      COMPOSER_TASK_IGNORED_REASONS,
      composerV14ErrorText,
      composerV14Ambiguous,
      composerSoftMemoryConfidenceText,
      composerSoftMemoryEditProblem,
      composerSoftMemoryEditReceipt,
      composerSoftMemoryPreviewFrom,
      composerTaskReceiptFrom,
      composerTaskReceiptText,
      composerTaskDirectiveFrom,
      composerTaskRequirementText,
      composerTaskDeliverableText,
      composerTaskCheckText,
    })


    // 外部宿主始终提供 React.Component；保留轻量回退只为不修改旧 UI 测试的 React mock。
    const ComposerBoundaryBase = React.Component || class ComposerBoundaryPolyfill {
      constructor(props) { this.props = props; this.state = {} }
      setState(next) { this.state = Object.assign({}, this.state, typeof next === 'function' ? next(this.state, this.props) : next) }
    }
    class ComposerAssistBoundary extends ComposerBoundaryBase {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }
      static getDerivedStateFromError() { return { failed: true } }
      componentDidCatch() { /* 不打印、不上报草稿、错误堆栈或用户输入 */ }
      render() {
        if (this.state.failed) return h(ComposerAssistFallback, { message: '忆痕记忆助手暂时不可用；发送消息不受影响，可在记忆图谱面板继续使用。' })
        // Slot renderers instantiate the registered component directly with slot props; they do not supply children.
        return h(ComposerAssist, this.props || {})
      }
    }
