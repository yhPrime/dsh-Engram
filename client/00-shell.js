/* module: 00-shell */
/**
 * Engram 记忆图谱控制台（dsh-engram client 半）
 *
 * 七个导航覆盖内核全部能力：首页 / 记忆图谱 / 检索 / 记忆 / 技能 / 使用统计 / 设置；标签分级收进设置页。
 * 只通过 `/exp-ui/api/*` 访问数据；mock 与 live 返回形状一致。
 */

window.__ModuleLoader__.load({
  id: 'dsh-engram',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const PANEL_ID = 'exp-ui'
    const PACKAGE_NAME = 'dsh-engram'
    const TITLE = 'Engram 记忆图谱'
    // 界面入口显隐（settings.ui.*；由 95-entry apply 异步读取后调整，默认全开）
    const ENG_UI_FLAGS = { sidebarEntry: true, chatSaveAction: true, bundleCard: true, legacySkillsPage: true }
    const API = '/exp-ui/api'

    const STYLE_ID = 'dsh-engram/styles'

    /** 诊断回打：不同阶段各打一次，host 的 /health 会按顺序记下来。 */
    function reportProbe(phase, extra = {}) {
      try {
        const query = new URLSearchParams({ client: '1', phase, id: PACKAGE_NAME })
        for (const [key, value] of Object.entries(extra)) query.set(key, String(value))
        fetch(`${API}/health?${query.toString()}`).catch(() => {})
      } catch {
        // 测试环境没有 fetch
      }
    }

