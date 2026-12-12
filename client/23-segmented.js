/* module: 23-segmented */
    /**
     * 统一的「同类切换」控件（0.43 D3）。
     *
     * 0.42 之前同一个交互有四种外观：`eng-chip`（记忆页视图条）、`eng-tab`（详情面板）、
     * `eng-subnav-item`（设置二级 / 标签页）、`eng-graph-filters button`（关系图筛选）。
     * 全部收成这一个组件，只保留两种密度 + 一种语义映射表。
     *
     * 语义按「这些按钮在做什么」分三档，而不是按长相：
     *   - `tabs`   同区域的视图 / 面板切换 → `role="tablist"` + `role="tab"` + `aria-selected`
     *   - `nav`    页内二级导航 → `<nav>` + `aria-current="page"`
     *   - `filter` 筛选条件（可与其他筛选叠加） → `role="group"` + `aria-pressed`
     * 不统一成 tablist 是刻意的：tablist 表达「一个面板区在一个时刻只显示一个」，
     * 而设置页二级、关系图筛选都不是这个关系，硬套会让读屏用户听到错误的结构。
     *
     * 键盘：`←/→/Home/End` 只移动焦点，`Enter/Space`（按钮原生行为）才真正切换，
     * 即 selection by activation。这些切换都会改写 hash 或触发请求，
     * 不能让方向键扫一遍就把每个视图都请求一遍。
     *
     * 刻意零 hooks：`ui/tests/pages-smoke.test.mjs` 的 React 桩按 useState 的调用顺序
     * 给 Console 注入预设值（tab / null / ''），组件里多一个 hook 会打乱那套注入。
     */
    function Segmented(props) {
      const items = Array.isArray(props.items) ? props.items.filter((item) => item !== null && item !== undefined && item.key !== undefined) : []
      if (items.length === 0) return null
      const value = props.value
      const size = props.size === 'tab' ? 'tab' : 'chip'
      const semantic = props.semantic === 'nav' ? 'nav' : props.semantic === 'filter' ? 'filter' : 'tabs'
      const label = String(props.ariaLabel || props.label || '')
      const activeIndex = items.findIndex((item) => item.key === value)
      // roving tabindex：只有当前项进 Tab 序列，否则要按 4~6 次 Tab 才能越过这一条。
      const focusIndex = activeIndex >= 0 ? activeIndex : 0
      const hint = props.hint === false ? null : props.hint

      const onKeyDown = (event) => {
        const key = event && event.key
        if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return
        const host = event.currentTarget
        const children = host && host.children ? Array.prototype.slice.call(host.children) : []
        const buttons = children.filter((child) => child && String(child.tagName || '').toUpperCase() === 'BUTTON' && child.disabled !== true)
        if (buttons.length === 0) return
        const current = buttons.indexOf(event.target)
        if (current < 0) return
        let next = current
        if (key === 'ArrowLeft') next = (current - 1 + buttons.length) % buttons.length
        else if (key === 'ArrowRight') next = (current + 1) % buttons.length
        else if (key === 'Home') next = 0
        else next = buttons.length - 1
        if (buttons[next] && typeof buttons[next].focus === 'function') {
          if (typeof event.preventDefault === 'function') event.preventDefault()
          buttons[next].focus()
        }
      }

      const hostProps = { className: 'eng-seg', 'data-size': size, 'data-semantic': semantic, onKeyDown }
      if (label !== '') hostProps['aria-label'] = label
      if (semantic === 'tabs') hostProps.role = 'tablist'
      else if (semantic === 'filter') hostProps.role = 'group'

      const button = (item, index) => {
        const active = activeIndex === index
        const buttonProps = {
          key: item.key,
          type: 'button',
          className: 'eng-seg-btn',
          'data-active': active ? 'true' : 'false',
          tabIndex: index === focusIndex ? 0 : -1,
          disabled: item.disabled === true,
          onClick: () => { if (typeof props.onChange === 'function') props.onChange(item.key) },
        }
        if (item.title || hint) buttonProps.title = item.title || hint
        if (semantic === 'tabs') {
          buttonProps.role = 'tab'
          buttonProps['aria-selected'] = active ? 'true' : 'false'
        } else if (semantic === 'nav') {
          if (active) buttonProps['aria-current'] = 'page'
        } else {
          buttonProps['aria-pressed'] = active ? 'true' : 'false'
        }
        const count = item.count === undefined || item.count === null || item.count === '' ? null : item.count
        return h('button', buttonProps,
          h('span', { className: 'eng-seg-label' }, item.label),
          count === null ? null : h('span', { className: 'eng-seg-count' }, String(count)))
      }

      const content = items.map(button)
      return semantic === 'nav' ? h('nav', hostProps, content) : h('div', hostProps, content)
    }
