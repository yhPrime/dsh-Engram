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

    const PANEL_CSS = `
.eng-app, .eng-app *, .eng-app *::before, .eng-app *::after { box-sizing: border-box; }
.eng-app {
  /* == 1. tokens（P1/S1）：只声明不引用，必须排在 .eng-app 最前 ==
     间距七档：4/8/12/16/20/24/32；不要再写 5/6/7/9/10/14/15/17/18px 当间距。 */
  --eng-s-1: 4px; --eng-s-2: 8px; --eng-s-3: 12px; --eng-s-4: 16px;
  --eng-s-5: 20px; --eng-s-6: 24px; --eng-s-7: 32px;
  /* 固定尺寸 */
  --eng-rail-w: 208px; --eng-detail-w: 360px; --eng-content-max: 1240px; --eng-top-h: 56px;
  --eng-btn-h: 30px; --eng-btn-h-sm: 26px; --eng-ctrl-h-sm: 26px; --eng-badge-h: 20px;
  --eng-chip-h: 24px; --eng-kbd-h: 18px; --eng-dot: 7px; --eng-icon: 16px; --eng-icon-sm: 14px;
  --eng-hairline: 1px;
  /* 字号/行高/字重 */
  --eng-fs-display: 26px; --eng-lh-display: 1.15;
  --eng-fs-h1: 16px; --eng-lh-h1: 1.35;
  --eng-fs-h2: 14px; --eng-lh-h2: 1.4;
  --eng-fs-body: 13px; --eng-lh-body: 1.5;
  --eng-fs-sm: 12px; --eng-lh-sm: 1.5;
  --eng-fs-micro: 11px; --eng-lh-micro: 1.45;
  --eng-fs-mono: 11px; --eng-lh-mono: 1.6;
  --eng-fw-normal: 400; --eng-fw-medium: 500; --eng-fw-strong: 600; --eng-fw-heavy: 650;
  /* 圆角 */
  --eng-r-1: 6px; --eng-r-2: 8px; --eng-r-3: 10px; --eng-r-4: 12px; --eng-r-5: 14px; --eng-r-6: 18px; --eng-r-full: 999px;
  /* 阴影：只有浮层用，卡片只用 1px 边框 */
  --eng-shadow-1: 0 8px 24px rgba(0, 0, 0, .12);
  --eng-shadow-2: 0 18px 48px rgba(0, 0, 0, .20);
  --eng-shadow-3: 0 6px 18px rgba(0, 0, 0, .10);
  /* 动效 */
  --eng-dur-1: 90ms; --eng-dur-2: 140ms; --eng-dur-3: 180ms; --eng-dur-4: 240ms;
  --eng-ease-standard: cubic-bezier(.2, 0, 0, 1);
  --eng-ease-emphasized: cubic-bezier(.16, 1, .3, 1);
  --eng-stagger: 12ms;
  /* 焦点环 */
  --eng-focus-w: 2px; --eng-focus-offset: 1px;
  /* 语义色：宿主 token 优先，插件色兜底；底色由前景色 color-mix 派生 */
  --eng-ok: #1f9d63; --eng-warn: #c08312; --eng-bad: #d24b45;
  --eng-tone-ok-fg: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--eng-ok)) 50%, var(--dsw-alias-label-primary));
  --eng-tone-ok-bg: color-mix(in srgb, var(--eng-tone-ok-fg) 14%, transparent);
  --eng-tone-warn-fg: color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--eng-warn)) 50%, var(--dsw-alias-label-primary));
  --eng-tone-warn-bg: color-mix(in srgb, var(--eng-tone-warn-fg) 14%, transparent);
  --eng-tone-bad-fg: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--eng-bad)) 50%, var(--dsw-alias-label-primary));
  --eng-tone-bad-bg: color-mix(in srgb, var(--eng-tone-bad-fg) 14%, transparent);
  /* 默认皮肤：白底 + DSH 蓝强调 + 灰点缀；链接 token 自带亮/暗两套值。 */
  --eng-accent: var(--dsw-alias-brand-primary, var(--dsw-alias-link, #4176e6));
  --eng-accent-text: color-mix(in srgb, var(--eng-accent) 75%, var(--dsw-alias-label-primary));
  --eng-accent-soft: color-mix(in srgb, var(--eng-accent) 12%, transparent);
  --eng-accent-fill: var(--dsw-alias-brand-primary, var(--dsw-alias-link, #4176e6));
  --eng-accent-strong: color-mix(in srgb, var(--eng-accent-fill) 80%, #000);
  --eng-tone-brand-fg: var(--eng-accent-text);
  --eng-tone-brand-bg: var(--eng-accent-soft);
  --eng-tone-muted-fg: var(--dsw-alias-label-secondary, currentColor);
  --eng-tone-muted-bg: color-mix(in srgb, var(--eng-tone-muted-fg) 12%, transparent);
  /* 主题自适应叠加色（浅色压暗、深色提亮） */
  --eng-ink-6: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
  --eng-ink-8: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  --eng-ink-14: color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent);
  --eng-hover: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8));
  --eng-zebra: color-mix(in srgb, var(--dsw-alias-label-secondary) 5%, transparent);
  /* 密度（默认舒适档；compact 覆盖块紧跟其后） */
  --eng-row-h: 36px; --eng-row-py: 8px; --eng-card-pad: var(--eng-s-4);
  --eng-ctrl-h: 32px; --eng-gap: var(--eng-s-4); --eng-block-gap: var(--eng-s-5);
  --eng-spark-h: 52px;
  /* 层级阶梯：数值只在这里出现，样式里一律走 token（0.43 D5）。
     低→高：表头吸顶 → 画布详情卡 → 画布角落浮层 → 吸顶页头 → 抽屉/全屏 → 模态 → toast */
  --eng-z-sticky: 1; --eng-z-card: 2; --eng-z-float: 3;
  --eng-z-top: 5; --eng-z-overlay: 6; --eng-z-modal: 60; --eng-z-toast: 2147483000;
  /* 遮罩 */
  --eng-scrim: rgba(0, 0, 0, .34);
  /* 主按钮文字色：JS 按强调色亮度覆写；默认白字（蓝底） */
  --eng-on-brand: #fff;
  /* 骨架屏 */
  --eng-line: color-mix(in srgb, var(--dsw-alias-label-secondary) 28%, transparent);
  --eng-skeleton-base: color-mix(in srgb, var(--dsw-alias-label-secondary) 10%, transparent);
  --eng-skeleton-hi: color-mix(in srgb, var(--dsw-alias-label-secondary) 18%, transparent);
  /* 顶部品牌行与浮动页签共用的水平留白 */
  --eng-gutter: clamp(12px, 2.4vw, 24px);
  /* 布局硬约束与最终属性放最后 */
  display: flex; flex-direction: column; width: 100%; max-width: 100%; box-sizing: border-box;
  height: 100%; max-height: 100%; min-height: 0; overflow: hidden;
  container-type: inline-size; container-name: eng;
  background: radial-gradient(900px 420px at 50% -260px, color-mix(in srgb, var(--eng-accent) 12%, transparent), transparent 72%), linear-gradient(180deg, color-mix(in srgb, var(--eng-accent) 4%, transparent), transparent 240px), var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  font: var(--eng-fs-body)/var(--eng-lh-body) ui-sans-serif, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
}
.eng-app[data-density="comfortable"] { --eng-row-h: 36px; --eng-row-py: 8px; --eng-card-pad: var(--eng-s-4); --eng-ctrl-h: 32px; --eng-gap: var(--eng-s-4); --eng-block-gap: var(--eng-s-5); }
.eng-app[data-density="compact"] { --eng-row-h: 30px; --eng-row-py: 5px; --eng-card-pad: var(--eng-s-3); --eng-ctrl-h: 28px; --eng-gap: var(--eng-s-3); --eng-block-gap: var(--eng-s-4); }
/* 内壳（0.48）：顶部品牌行 + 页签 + 内容三行叠放；不再有左侧竖栏。 */
.eng-body { flex: 1 1 auto; display: flex; flex-direction: column; width: 100%; min-width: 0; min-height: 0; }
.eng-brand { display: flex; align-items: center; gap: var(--eng-s-3); min-width: 0; }
.eng-brand-mark { width: 42px; height: 42px; flex: 0 0 42px; border-radius: var(--eng-r-4); display: grid; place-items: center; color: var(--eng-on-brand); background: linear-gradient(140deg, var(--eng-accent-fill), color-mix(in srgb, var(--eng-accent) 45%, #7c5cff)); box-shadow: 0 6px 18px color-mix(in srgb, var(--eng-accent) 30%, transparent); }
.eng-brand-text { min-width: 0; }
.eng-brand-name { font-size: 22px; line-height: 28px; font-weight: var(--eng-fw-heavy); letter-spacing: .2px; }
.eng-brand-sub { margin-top: 1px; font-size: var(--eng-fs-sm); letter-spacing: .02em; color: var(--dsw-alias-label-secondary); }
.eng-toolbar { display: flex; align-items: center; gap: var(--eng-s-2); flex-wrap: wrap; justify-content: flex-end; }
.eng-search { display: inline-flex; align-items: center; gap: var(--eng-s-2); height: 34px; padding: 0 var(--eng-s-3); border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 70%, var(--dsw-alias-label-secondary) 30%); border-radius: var(--eng-r-3); background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 72%, transparent); color: var(--dsw-alias-label-secondary); font: inherit; font-size: var(--eng-fs-sm); cursor: pointer; transition: border-color var(--eng-dur-2) var(--eng-ease-standard), background var(--eng-dur-2) var(--eng-ease-standard); }
.eng-search:hover { border-color: var(--eng-accent); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.eng-search-text { white-space: nowrap; }
.eng-icon-btn { width: 32px; height: 32px; display: grid; place-items: center; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-full); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font: inherit; font-size: var(--eng-fs-sm); cursor: pointer; }
.eng-icon-btn:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
/* 浮动页签条：玻璃底 + 大圆角，选中的页签是实心白片（0.48） */
.eng-tabbar { flex: 0 0 auto; display: flex; gap: var(--eng-s-1); width: calc(100% - var(--eng-gutter) * 2); max-width: calc(var(--eng-content-max) - var(--eng-gutter) * 2); margin: var(--eng-s-4) auto 0; padding: var(--eng-s-1); border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 70%, var(--dsw-alias-label-secondary) 30%); border-radius: 15px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 72%, transparent); backdrop-filter: blur(10px); overflow-x: auto; }
.eng-nav-item { display: flex; flex: 1 1 0; align-items: center; justify-content: center; gap: var(--eng-s-2); min-height: 36px; padding: 0 var(--eng-s-3); border: 0; border-radius: 11px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; text-align: center; white-space: nowrap; cursor: pointer; transition: background var(--eng-dur-2) var(--eng-ease-standard), color var(--eng-dur-2) var(--eng-ease-standard); }
.eng-nav-item:hover { background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); color: var(--dsw-alias-label-primary); }
.eng-nav-item[data-active="true"] { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-weight: var(--eng-fw-strong); box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1), 0 1px 2px rgba(0,0,0,.06); }
.eng-nav-item:focus-visible { outline: 2px solid var(--eng-accent-text); outline-offset: 1px; }
.eng-nav-count { margin-left: 2px; font-size: var(--eng-fs-micro); opacity: .72; font-variant-numeric: tabular-nums; }
/* 页头进内容区，跟内容一起滚（0.48） */
.eng-page-head-wrap { flex: 0 0 auto; padding-bottom: var(--eng-s-2); }
.eng-app[data-density="compact"] .eng-top { padding-top: var(--eng-s-5); }
.eng-app[data-density="compact"] .eng-brand-mark { width: 38px; height: 38px; flex-basis: 38px; }
.eng-app[data-density="compact"] .eng-brand-name { font-size: 20px; line-height: 26px; }
.eng-app[data-density="compact"] .eng-tabbar { margin-top: var(--eng-s-3); }
.eng-app[data-density="compact"] .eng-nav-item { min-height: 32px; }

.eng-main { flex: 1 1 auto; min-width: 0; width: 100%; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.eng-top { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: var(--eng-s-4); width: 100%; max-width: min(var(--eng-content-max), 100%); margin: 0 auto; padding: var(--eng-s-6) var(--eng-gutter) 0; }
.eng-title { margin: 0; font-size: var(--eng-fs-h1); line-height: var(--eng-lh-h1); font-weight: var(--eng-fw-heavy); letter-spacing: .1px; }
.eng-sub { margin: 2px 0 0; font-size: var(--eng-fs-micro); color: var(--dsw-alias-label-secondary); }
.eng-top-right { margin-left: auto; display: flex; align-items: center; gap: 8px; }
/* 页头（0.43 D2）：标题 + 一句话说明在左，主操作顶右；窄屏整体换行。 */
.eng-page-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s-3); width: 100%; min-width: 0; }
.eng-page-head-text { min-width: 0; flex: 1 1 auto; }
.eng-page-head-actions { margin-left: auto; display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s-2); }
.eng-modal { animation: eng-modal-in var(--eng-dur-4) var(--eng-ease-emphasized); }
@keyframes eng-modal-in { from { opacity: 0; transform: translateY(6px) scale(.98); } to { opacity: 1; transform: translateY(0) scale(1); } }
@keyframes eng-fade-in { from { opacity: 0; } to { opacity: 1; } }
.eng-modal-mask { animation: eng-fade-in var(--eng-dur-2) var(--eng-ease-standard); }
.eng-modal-mask { position: fixed; inset: 0; z-index: var(--eng-z-modal); display: flex; align-items: center; justify-content: center; padding: var(--eng-s-5); background: var(--eng-scrim); }
.eng-modal { width: min(660px, 100%); max-height: min(760px, 88vh); overflow: auto; padding: var(--eng-s-5); border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-5); background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2)); box-shadow: var(--eng-shadow-2); }
.eng-modal-title { margin: 0 0 4px; font-size: var(--eng-fs-h2); font-weight: 650; }
.eng-progress-text { font-size: var(--eng-fs-body); line-height: 1.6; margin: 4px 0 8px; }
.eng-progress-track { height: 8px; border-radius: var(--eng-r-full); background: var(--dsw-alias-bg-module-platform, rgba(128,128,128,0.18)); overflow: hidden; }
.eng-progress-meta { margin: 4px 0 8px; font-size: var(--eng-fs-sm); opacity: 0.72; }
.eng-progress-list { max-height: 240px; overflow: auto; display: flex; flex-direction: column; gap: 4px; padding: 4px 0; }
.eng-progress-item { display: flex; align-items: center; gap: 8px; padding: 4px 8px; border-radius: var(--eng-r-2); font-size: var(--eng-fs-sm); }
.eng-progress-item[data-state="running"] { background: var(--dsw-alias-bg-module-platform, rgba(128,128,128,0.12)); }
.eng-progress-item[data-state="failed"] { outline: 1px solid var(--dsw-alias-state-error-primary, rgba(200,60,60,0.45)); }
.eng-progress-dot { width: 7px; height: 7px; border-radius: var(--eng-r-full); flex-shrink: 0; background: var(--dsw-alias-bg-module-platform, rgba(128,128,128,0.45)); }
.eng-progress-item[data-state="running"] .eng-progress-dot { background: var(--eng-accent); }
.eng-progress-item[data-state="done"] .eng-progress-dot { background: var(--dsw-alias-state-success-primary, rgba(40,160,90,0.9)); }
.eng-progress-item[data-state="failed"] .eng-progress-dot { background: var(--dsw-alias-state-error-primary, rgba(200,60,60,0.9)); }
.eng-progress-name { flex: 0 1 auto; max-width: 46%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.eng-progress-state { flex-shrink: 0; opacity: 0.8; }
.eng-progress-tag { flex-shrink: 0; padding: 1px 4px; border-radius: var(--eng-r-full); font-size: var(--eng-fs-micro); background: var(--dsw-alias-bg-module-platform, rgba(128,128,128,0.14)); }
.eng-progress-tag-soft { opacity: 0.75; }
.eng-progress-error { flex-shrink: 0; font-size: var(--eng-fs-micro); }
.eng-session { margin-top: 8px; max-height: 260px; overflow: auto; display: flex; flex-direction: column; gap: 4px; padding: 8px; border-radius: var(--eng-r-3); background: var(--dsw-alias-bg-module-platform, rgba(128,128,128,0.10)); }
.eng-session-msg { display: flex; gap: 8px; font-size: var(--eng-fs-sm); line-height: 1.5; }
.eng-session-role { flex: 0 0 64px; opacity: 0.7; text-align: right; }
.eng-session-text { flex: 1 1 auto; word-break: break-word; }
.eng-session-msg[data-role="system"] .eng-session-text { opacity: 0.75; }
.eng-session-msg[data-bad="true"] .eng-session-text { text-decoration: line-through; opacity: 0.8; }
.eng-progress-bar { height: 100%; border-radius: var(--eng-r-full); background: var(--eng-accent); transition: width 180ms ease; }
.eng-modal-warn { margin: 12px 0 12px; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-3); background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); font-size: var(--eng-fs-sm); line-height: 1.65; color: var(--dsw-alias-label-secondary); }
.eng-modal-warn b { color: var(--dsw-alias-label-primary); font-weight: 620; }
.eng-modal-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
/* 原生 dialog：焦点/遮罩/Esc 交给平台；只做外观与滚动隔离 */
.eng-dialog { padding: 0; border: 0; background: transparent; max-width: min(660px, calc(100vw - 32px)); }
.eng-dialog:modal { overscroll-behavior: contain; }
.eng-dialog::backdrop { background: rgba(0, 0, 0, .32); overscroll-behavior: contain; }
/* 原生 progress：覆盖率条，accent-color 足够，不覆盖 UA 结构 */
.eng-progress { width: 100%; height: 6px; accent-color: var(--eng-accent); }
/* P3 命令面板 / 快捷键表 / Toast / 页面入场 */
.eng-palette { width: min(560px, 100%); max-height: min(620px, 84vh); display: flex; flex-direction: column; gap: var(--eng-s-2); }
.eng-palette-input { height: 36px; font-size: var(--eng-fs-body); }
.eng-palette-list { display: flex; flex-direction: column; gap: 2px; max-height: 400px; overflow: auto; }
.eng-palette-item { display: flex; align-items: center; gap: var(--eng-s-3); padding: var(--eng-s-2) var(--eng-s-3); border: 0; border-radius: var(--eng-r-2); background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.eng-palette-item[data-active="true"] { background: var(--eng-hover); }
.eng-palette-group { flex: 0 0 64px; font-size: var(--eng-fs-micro); color: var(--dsw-alias-label-secondary); }
.eng-palette-label { flex: 1 1 auto; }
.eng-palette-foot { display: flex; align-items: center; gap: var(--eng-s-2); padding-top: var(--eng-s-2); border-top: 1px solid var(--dsw-alias-border-l1); font-size: var(--eng-fs-micro); color: var(--dsw-alias-label-secondary); }
.eng-shortcut-list { display: flex; flex-direction: column; gap: var(--eng-s-2); max-height: 50vh; overflow: auto; }
.eng-shortcut-row { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: var(--eng-s-3); align-items: center; font-size: var(--eng-fs-sm); }
.eng-toast-host { position: fixed; right: var(--eng-s-4); bottom: var(--eng-s-4); z-index: var(--eng-z-toast); display: flex; flex-direction: column; gap: var(--eng-s-2); pointer-events: none; }
.eng-toast { pointer-events: auto; padding: var(--eng-s-2) var(--eng-s-3); border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-3); background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2)); box-shadow: var(--eng-shadow-1); font-size: var(--eng-fs-sm); animation: eng-toast-in var(--eng-dur-3) var(--eng-ease-emphasized); }
.eng-toast[data-tone="bad"] { border-color: color-mix(in srgb, var(--eng-tone-bad-fg) 45%, var(--dsw-alias-border-l1)); color: var(--eng-tone-bad-fg); }
.eng-toast[data-tone="ok"] { border-color: color-mix(in srgb, var(--eng-tone-ok-fg) 45%, var(--dsw-alias-border-l1)); color: var(--eng-tone-ok-fg); }
@keyframes eng-toast-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
@keyframes eng-page-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
.eng-fill { animation: eng-page-in var(--eng-dur-3) var(--eng-ease-standard); }
.eng-git-status { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-3); background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); font-size: var(--eng-fs-sm); }
/* 「添加技能」的拖拽落区：虚线框 + 中间提示，拖进来时高亮 */
.eng-dropzone { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--eng-s-2); margin: var(--eng-s-3) 0; padding: var(--eng-s-7) var(--eng-s-4); border: 1.5px dashed var(--dsw-alias-border-l2, var(--dsw-alias-border-l1)); border-radius: var(--eng-r-5); background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, transparent); text-align: center; cursor: pointer; transition: border-color .15s ease, background .15s ease; }
.eng-dropzone:hover { border-color: color-mix(in srgb, var(--eng-accent) 55%, var(--dsw-alias-border-l2, var(--dsw-alias-border-l1))); }
.eng-dropzone[data-dragging="true"] { border-color: var(--eng-accent); background: var(--eng-accent-soft); }
.eng-dropzone-title { font-size: var(--eng-fs-h2); font-weight: 650; letter-spacing: .2px; }
.eng-dropzone-sub { font-size: var(--eng-fs-sm); line-height: 1.7; color: var(--dsw-alias-label-secondary); }
.eng-dropzone-actions { display: flex; align-items: center; gap: 8px; font-size: var(--eng-fs-sm); }
.eng-dropzone-link { padding: 0; border: 0; background: none; font: inherit; font-size: var(--eng-fs-sm); color: var(--eng-accent-text); cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
.eng-dropzone-file { margin-top: 4px; padding: 3px 8px; border-radius: var(--eng-r-full); font-size: var(--eng-fs-sm); color: var(--dsw-alias-label-primary); background: var(--eng-accent-soft); }
.eng-fixed-target { display: flex; align-items: center; gap: 8px; margin-top: 4px; font-size: var(--eng-fs-sm); }
.eng-fixed-target code { padding: 3px 8px; border-radius: var(--eng-r-1); background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
.eng-req { margin: 8px 0 0; padding-left: 16px; font-size: var(--eng-fs-sm); line-height: 1.9; color: var(--dsw-alias-label-secondary); }
.eng-content { flex: 1 1 auto; width: 100%; max-width: min(var(--eng-content-max), 100%); min-height: 0; margin: 0 auto; padding: clamp(var(--eng-s-3), 2.4vw, var(--eng-s-6)); overflow-y: auto; overflow-x: auto; }
.eng-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
.eng-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 16px; }
.eng-card { min-width: 0; border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 70%, var(--dsw-alias-label-secondary) 30%); border-radius: var(--eng-r-6); background: var(--dsw-alias-bg-layer-1); box-shadow: 0 1px 2px rgba(0,0,0,.03); }
.eng-kpi { display: flex; flex-direction: column; gap: var(--eng-s-1); padding: var(--eng-card-pad); }
.eng-kpi-label { font-size: var(--eng-fs-micro); letter-spacing: .08em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); }
.eng-kpi-value { font-size: var(--eng-fs-display); line-height: var(--eng-lh-display); font-weight: var(--eng-fw-heavy); letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.eng-kpi-unit { margin-left: 4px; font-size: var(--eng-fs-micro); font-weight: 400; color: var(--dsw-alias-label-secondary); }
.eng-section { margin-top: 16px; }
.eng-section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.eng-section-title { margin: 0; font-size: var(--eng-fs-body); font-weight: 650; }
.eng-muted { color: var(--dsw-alias-label-secondary); font-size: var(--eng-fs-sm); }
.eng-btn { display: inline-flex; align-items: center; justify-content: center; gap: var(--eng-s-1); height: var(--eng-btn-h); padding: 0 var(--eng-s-3); border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; font-size: var(--eng-fs-sm); cursor: pointer; transition: background var(--eng-dur-1) var(--eng-ease-standard), border-color var(--eng-dur-1) var(--eng-ease-standard), transform var(--eng-dur-1) var(--eng-ease-standard); }
.eng-btn:active:not(:disabled) { transform: scale(.98); }
.eng-btn:hover { border-color: color-mix(in srgb, var(--dsw-alias-label-secondary) 45%, var(--dsw-alias-border-l1)); background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
.eng-btn:disabled { opacity: .45; cursor: not-allowed; }
.eng-btn-primary { border-color: transparent; background: var(--eng-accent-strong); color: var(--eng-on-brand); }
.eng-btn-primary:hover { background: color-mix(in srgb, var(--eng-accent-strong) 85%, #000); }
.eng-btn-danger { color: var(--eng-tone-bad-fg); }
.eng-btn-sm { height: var(--eng-btn-h-sm); padding: 0 var(--eng-s-2); font-size: var(--eng-fs-micro); }
.eng-input, .eng-select, .eng-textarea { width: 100%; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; font-size: var(--eng-fs-sm); padding: var(--eng-s-1) var(--eng-s-2); min-height: var(--eng-ctrl-h); }
.eng-input:focus, .eng-select:focus, .eng-textarea:focus { outline: 2px solid var(--eng-accent-text); outline-offset: 0; border-color: var(--eng-accent-text); }
.eng-textarea { min-height: 84px; resize: vertical; line-height: 1.55; }
.eng-field { display: flex; flex-direction: column; gap: var(--eng-s-1); margin-bottom: var(--eng-s-3); }
.eng-label { font-size: var(--eng-fs-micro); font-weight: var(--eng-fw-strong); color: var(--dsw-alias-label-secondary); letter-spacing: .03em; }
.eng-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 12px; }
.eng-record { display: flex; flex-direction: column; gap: var(--eng-s-4); padding: var(--eng-s-5); }
.eng-form-group { padding-top: var(--eng-s-3); border-top: 1px solid var(--dsw-alias-border-l1); }
.eng-record > .eng-form-group:first-of-type { padding-top: 0; border-top: 0; }
.eng-form-group-title { margin-bottom: var(--eng-s-2); font-size: var(--eng-fs-h2); font-weight: var(--eng-fw-strong); cursor: pointer; }
.eng-receipt { padding: var(--eng-s-3); border: 1px solid color-mix(in srgb, var(--eng-tone-ok-fg) 30%, var(--dsw-alias-border-l1)); border-radius: var(--eng-r-3); background: var(--eng-tone-ok-bg); }
.eng-receipt-title { margin-bottom: var(--eng-s-1); color: var(--eng-tone-ok-fg); font-weight: var(--eng-fw-strong); }
.eng-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.eng-badge { display: inline-flex; align-items: center; gap: var(--eng-s-1); height: var(--eng-badge-h); padding: 0 var(--eng-s-2); border-radius: var(--eng-r-full); font-size: var(--eng-fs-micro); font-weight: var(--eng-fw-strong); white-space: nowrap; color: var(--eng-tone-muted-fg); background: var(--eng-tone-muted-bg); }
.eng-badge[data-tone="ok"] { color: var(--eng-tone-ok-fg); background: var(--eng-tone-ok-bg); }
.eng-badge[data-tone="warn"] { color: var(--eng-tone-warn-fg); background: var(--eng-tone-warn-bg); }
.eng-badge[data-tone="bad"] { color: var(--eng-tone-bad-fg); background: var(--eng-tone-bad-bg); }
.eng-badge[data-tone="brand"] { color: var(--eng-tone-brand-fg); background: var(--eng-tone-brand-bg); }
.eng-badge[data-tone="muted"] { color: var(--eng-tone-muted-fg); background: var(--eng-tone-muted-bg); }
.eng-list { display: flex; flex-direction: column; }
.eng-list > * { animation: eng-list-in var(--eng-dur-3) var(--eng-ease-standard) both; }
.eng-list > *:nth-child(1) { animation-delay: 0ms; }
.eng-list > *:nth-child(2) { animation-delay: var(--eng-stagger); }
.eng-list > *:nth-child(3) { animation-delay: calc(var(--eng-stagger) * 2); }
.eng-list > *:nth-child(4) { animation-delay: calc(var(--eng-stagger) * 3); }
.eng-list > *:nth-child(5) { animation-delay: calc(var(--eng-stagger) * 4); }
.eng-list > *:nth-child(6) { animation-delay: calc(var(--eng-stagger) * 5); }
.eng-list > *:nth-child(n+7) { animation-delay: calc(var(--eng-stagger) * 6); }
@keyframes eng-list-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
.eng-row, .eng-table tbody tr { content-visibility: auto; contain-intrinsic-size: auto 36px; }
.eng-row { display: grid; grid-template-columns: 64px minmax(0, 1fr) 92px 96px; gap: var(--eng-s-3); align-items: center; min-height: var(--eng-row-h); padding: var(--eng-row-py) var(--eng-s-3); border-bottom: 1px solid var(--dsw-alias-border-l1); cursor: pointer; }
.eng-row:last-child { border-bottom: 0; }
.eng-row:hover { background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
.eng-row[data-on="true"] { background: var(--eng-accent-soft); }
.eng-row-main { min-width: 0; }
.eng-row-intent { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 560; }
.eng-row-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--eng-fs-micro); color: var(--dsw-alias-label-secondary); }
.eng-mono { font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: var(--eng-fs-mono); font-variant-numeric: tabular-nums; }
.eng-table { width: 100%; border-collapse: collapse; font-size: var(--eng-fs-sm); }
.eng-table th { padding: 8px 8px; text-align: left; font-size: var(--eng-fs-micro); font-weight: 600; letter-spacing: .05em; color: var(--dsw-alias-label-secondary); border-bottom: 1px solid var(--dsw-alias-border-l1); }
.eng-table td { padding: 8px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); vertical-align: top; }
.eng-table tr:last-child td { border-bottom: 0; }
.eng-table tbody tr:nth-child(even) { background: var(--eng-zebra); }
.eng-scroll .eng-table thead th { position: sticky; top: 0; z-index: var(--eng-z-sticky); background: var(--dsw-alias-bg-layer-1); }
.eng-tip { display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 15px; margin-left: 4px; border-radius: 50%; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: var(--eng-fs-micro); font-weight: 600; line-height: 1; cursor: help; vertical-align: middle; }
.eng-tip:hover, .eng-tip:focus-visible { color: var(--eng-accent-text); border-color: var(--eng-accent); outline: none; }
/* 悬浮说明挂在 <body> 上（position: fixed）：宽度按视口上限收，左右上下再夹回视口内，
   不会被面板的 overflow 容器裁掉半截，也不会把长句子排出屏幕。 */
.eng-tip-layer { position: fixed; z-index: var(--eng-z-toast); box-sizing: border-box; width: max-content; max-width: min(340px, calc(100vw - 16px)); max-height: calc(100vh - 16px); overflow-y: auto; padding: 8px 8px; border-radius: var(--eng-r-2); border: 1px solid var(--dsw-alias-border-l1, rgba(0,0,0,.12)); background: var(--dsw-alias-bg-layer-2, #ffffff); color: var(--dsw-alias-label-primary, #1f2329); font: 11px/1.55 ui-sans-serif, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; text-align: left; white-space: normal; word-break: break-word; overflow-wrap: anywhere; box-shadow: 0 8px 24px rgba(0,0,0,.2); pointer-events: none; }
.eng-subnav { display: flex; gap: 4px; flex-wrap: wrap; margin-bottom: 4px; }
.eng-subnav-item { padding: 4px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-full); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: var(--eng-fs-sm); cursor: pointer; }
.eng-subnav-item:hover { background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); color: var(--dsw-alias-label-primary); }
.eng-subnav-item[data-active="true"] { border-color: transparent; background: var(--eng-accent-soft); color: var(--eng-accent-text); font-weight: 600; }.eng-git-repos { max-height: 240px; overflow-y: auto; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-3); margin-bottom: 8px; }
.eng-git-repo { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.eng-git-repo:last-child { border-bottom: 0; }.eng-empty { padding: var(--eng-s-7) var(--eng-s-4); text-align: center; color: var(--dsw-alias-label-secondary); font-size: var(--eng-fs-sm); }
.eng-banner { margin-bottom: 12px; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-3); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 80%, transparent); color: var(--dsw-alias-label-secondary); font-size: var(--eng-fs-sm); }
.eng-banner-bad { border-color: color-mix(in srgb, var(--eng-bad) 40%, var(--dsw-alias-border-l1)); color: var(--eng-bad); }
.eng-detail { padding: var(--eng-s-4); animation: eng-detail-in var(--eng-dur-3) var(--eng-ease-standard); }
@keyframes eng-detail-in { from { opacity: 0; transform: translateX(6px); } to { opacity: 1; transform: translateX(0); } }
.eng-detail-title { font-size: var(--eng-fs-h2); font-weight: 650; margin: 0 0 4px; }
/* 技能详情上面的管理卡：两颗胶囊一行放这，详情卡在它下面 */
.eng-skill-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 12px; }
.eng-kv { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 4px 8px; font-size: var(--eng-fs-sm); }
.eng-kv dt { color: var(--dsw-alias-label-secondary); }
.eng-kv dd { margin: 0; word-break: break-word; }
.eng-pre { margin: 0; padding: var(--eng-s-3); border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-3); background: var(--dsw-alias-bg-layer-2); font-family: ui-monospace, Consolas, monospace; font-size: var(--eng-fs-mono); line-height: var(--eng-lh-mono); white-space: pre-wrap; word-break: break-word; }
.eng-chipbar { display: flex; gap: 4px; flex-wrap: wrap; }
.eng-chip { padding: 3px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-full); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: var(--eng-fs-micro); cursor: pointer; }
.eng-chip[data-on="true"] { border-color: transparent; background: var(--eng-accent-soft); color: var(--eng-accent-text); font-weight: 600; }
.eng-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.eng-toolbar .eng-input { width: min(220px, 100%); }
.eng-toolbar .eng-select { width: min(140px, 100%); }
.eng-pager { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 12px; border-top: 1px solid var(--dsw-alias-border-l1); }
.eng-pager .eng-muted { margin-right: auto; }
.eng-split { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; align-items: start; }
.eng-stack { display: flex; flex-direction: column; gap: 12px; }
.eng-skill-row { padding: 8px 12px; display: flex; gap: 12px; align-items: center; cursor: pointer; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.eng-skill-row:last-child { border-bottom: 0; }
.eng-skill-row:hover { background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
.eng-skill-row[data-on="true"] { background: var(--eng-accent-soft); }
.eng-skill-name { font-weight: 620; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.eng-skill-desc { font-size: var(--eng-fs-sm); color: var(--dsw-alias-label-secondary); margin-top: 2px; }
/* 技能套件树：chevron 只负责展开/收起，行本身负责选中详情 */
.eng-tree-row { padding-top: 8px; padding-bottom: 8px; align-items: flex-start; }
.eng-tree-toggle { flex: 0 0 18px; width: 18px; height: 18px; display: inline-grid; place-items: center; padding: 0; border: 0; border-radius: 5px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: var(--eng-fs-micro); line-height: 1; cursor: pointer; }
.eng-tree-toggle:hover { background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); color: var(--dsw-alias-label-primary); }
.eng-tree-toggle:focus-visible { outline: 2px solid var(--eng-accent-text); outline-offset: 1px; }
.eng-suite-tag { display: inline-flex; align-items: center; height: 18px; margin-left: 8px; padding: 0 4px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-full); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: var(--eng-fs-micro); font-weight: 500; cursor: pointer; vertical-align: middle; }
.eng-suite-tag:hover { border-color: var(--eng-accent); color: var(--eng-accent-text); }
.eng-suite-tag[data-static="true"] { cursor: default; }
.eng-crumb { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-bottom: 4px; font-size: var(--eng-fs-micro); color: var(--dsw-alias-label-secondary); }
.eng-crumb button { padding: 0; border: 0; background: none; color: var(--eng-accent-text); font: inherit; font-size: var(--eng-fs-micro); cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
.eng-crumb button:hover { color: var(--dsw-alias-label-primary); }
.eng-crumb-sep { opacity: .5; }
.eng-nav-sep { height: 1px; margin: 8px 8px; background: var(--dsw-alias-border-l1); }
/* == 断点集中区（0.43 D6）：改断点只改这一块，别在别处新开 ==
   为什么同一个断点写两遍：面板被宿主塞进可缩放的容器里，@container 看的是面板自身宽度，
   @media 看的是窗口宽度 —— 面板被压窄（侧栏展开、分屏）时只有容器查询会触发。
   两段规则内容一致，是有意的双轨兜底，不要「去重」掉其中一条。
    页签形态（横向）不随断点改方向：680 以下页签条横向滚动、搜索框收窄、副标语收起。
   面板宽度：980（两栏收成一栏）/ 680（顶部工具条收紧）；
   窗口宽度：1180 / 860 与之一一对应。下面 314/321 行是同一断点的补充规则（data-fill 高度回退），
   与该断点一起改。最后那条带容器名的 680 规则只服务于存储卡片，断点同名。 */
@container (max-width: 980px) { .eng-cols, .eng-split { grid-template-columns: minmax(0, 1fr); } .eng-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .eng-split[data-open="true"] > .eng-detail-card { order: -1; } }
@container (max-width: 680px) { .eng-top { padding-top: var(--eng-s-4); gap: var(--eng-s-2); } .eng-search { flex: 1 1 160px; } .eng-search-text { display: none; } .eng-nav-item { flex: 0 0 auto; } .eng-brand-sub { display: none; } .eng-content { padding: 12px; } .eng-form-grid { grid-template-columns: minmax(0, 1fr); } .eng-grid { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 1180px) { .eng-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .eng-cols, .eng-split { grid-template-columns: minmax(0, 1fr); } .eng-split[data-open="true"] > .eng-detail-card { order: -1; } }
@media (max-width: 860px) { .eng-top { padding-top: var(--eng-s-4); gap: var(--eng-s-2); } .eng-search { flex: 1 1 160px; } .eng-search-text { display: none; } .eng-nav-item { flex: 0 0 auto; } .eng-brand-sub { display: none; } .eng-content { padding: 12px; } .eng-form-grid { grid-template-columns: minmax(0, 1fr); } .eng-grid { grid-template-columns: minmax(0, 1fr); } }
/* 选中技能时详情卡置顶；管理卡再压它上面（order -2 < -1）。
   注意：这两条是全局的——之前只给详情 -1、没管管理卡，管理卡就掉到详情下面去了。 */
.eng-split[data-open="true"] .eng-stack > .eng-skill-actions { order: -2; }
.eng-split[data-open="true"] .eng-stack > .eng-detail-card { order: -1; }
/* 控制台所有页：抬头 / 表单 / 子导航留在原位，长内容在自己的窗口里滚，不再整页拖走 */
.eng-content[data-fill="true"] { display: flex; flex-direction: column; overflow: hidden; }
.eng-content[data-fill="true"] > .eng-fill { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.eng-content[data-fill="true"] > .eng-fill > .eng-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding-right: 2px; }
.eng-content[data-fill="true"] > .eng-fill > .eng-split { flex: 1 1 auto; min-height: 0; align-items: stretch; grid-auto-rows: minmax(0, 1fr); }
.eng-content[data-fill="true"] > .eng-fill > .eng-split > * { min-height: 0; max-height: 100%; overflow-y: auto; overscroll-behavior: contain; }
@media (max-width: 1180px) {
  .eng-content[data-fill="true"] { overflow-y: auto; }
  .eng-content[data-fill="true"] > .eng-fill { display: block; }
  .eng-content[data-fill="true"] > .eng-fill > .eng-scroll { overflow: visible; }
  .eng-content[data-fill="true"] > .eng-fill > .eng-split { grid-auto-rows: auto; }
  .eng-content[data-fill="true"] > .eng-fill > .eng-split > * { max-height: none; overflow: visible; }
}
@container (max-width: 980px) {
  .eng-content[data-fill="true"] { overflow-y: auto; }
  .eng-content[data-fill="true"] > .eng-fill { display: block; }
  .eng-content[data-fill="true"] > .eng-fill > .eng-scroll { overflow: visible; }
  .eng-content[data-fill="true"] > .eng-fill > .eng-split { grid-auto-rows: auto; }
  .eng-content[data-fill="true"] > .eng-fill > .eng-split > * { max-height: none; overflow: visible; }
}
@keyframes eng-dash { to { stroke-dashoffset: -10; } }
.eng-graph-canvas-wrap { position: relative; width: 100%; aspect-ratio: 16 / 9; min-height: 420px; overflow: hidden; border-radius: var(--eng-r-4); background: transparent; }
.eng-graph-canvas { width: 100%; height: 100%; display: block; cursor: grab; touch-action: none; user-select: none; }
.eng-graph-fullscreen { position: absolute; top: var(--eng-s-3); right: var(--eng-s-3); z-index: var(--eng-z-overlay); width: 30px; height: 30px; display: grid; place-items: center; padding: 0; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-full); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); cursor: pointer; box-shadow: 0 6px 18px rgba(0,0,0,.10); }
.eng-graph-fullscreen:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
.eng-graph-fullscreen:focus-visible { outline: 2px solid var(--eng-accent-text); outline-offset: 2px; }
.eng-graph-canvas-wrap:fullscreen { width: 100vw; height: 100vh; aspect-ratio: auto; border-radius: 0; background: var(--dsw-alias-bg-base); }
.eng-graph-canvas-wrap:fullscreen .eng-graph-fullscreen { top: 18px; right: 18px; }
.eng-content-full { padding: 0; max-width: none; overflow: hidden; display: flex; }
.eng-content-full .eng-graph-canvas-wrap { flex: 1 1 auto; height: 100%; min-height: 0; aspect-ratio: auto; border-radius: 0; }
.eng-graph-detail { position: absolute; right: var(--eng-s-3); bottom: var(--eng-s-3); z-index: var(--eng-z-card); width: min(360px, calc(100% - var(--eng-s-6))); max-height: min(60%, 320px); overflow: auto; padding: var(--eng-s-3); border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-3); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 88%, transparent); backdrop-filter: blur(10px); box-shadow: 0 10px 30px rgba(0,0,0,.14); }
.eng-graph-detail-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; font-size: var(--eng-fs-body); font-weight: 650; margin: 0 0 4px; word-break: break-word; }
.eng-graph-detail-meta { display: flex; gap: 4px; flex-wrap: wrap; margin-bottom: 8px; }
/* 底部单卡（0.44 D7）：.eng-graph-note 原来是右下角独立的绝对定位浮层，
   与详情卡位置完全重合；现在它降级成详情卡底部的一行说明。 */
.eng-graph-detail-note { margin-top: var(--eng-s-2); padding-top: var(--eng-s-2); border-top: 1px solid var(--dsw-alias-border-l1); }
.eng-graph-detail-note .eng-graph-note { position: static; right: auto; bottom: auto; flex-wrap: wrap; padding: 0; border: 0; background: none; backdrop-filter: none; box-shadow: none; }
.eng-graph-detail-open { margin-top: var(--eng-s-2); width: 100%; height: var(--eng-btn-h-sm); border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-2); background: var(--dsw-alias-bg-layer-1); color: var(--eng-accent-text); font: inherit; font-size: var(--eng-fs-sm); cursor: pointer; }
.eng-graph-detail-open:hover { background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
.eng-graph-detail-open:focus-visible { outline: var(--eng-focus-w) solid var(--eng-accent-text); outline-offset: var(--eng-focus-offset); }
/* 读图失败横幅：位置与层级都走 token（原来内联写死 left/top:14 + zIndex:3）。 */
.eng-graph-error { position: absolute; left: var(--eng-s-3); top: var(--eng-s-3); right: var(--eng-s-3); z-index: var(--eng-z-float); }
/* 关系图右上角配色胶囊：跟随主题 / 蓝紫星辰（dsh-codex-effort-slider 的渐变） */
/* 左下角：画布深浅背景切换（与右上角配色胶囊同一套皮肤） */
.eng-graph-note { position: absolute; right: var(--eng-s-3); bottom: var(--eng-s-3); z-index: var(--eng-z-float); display: flex; align-items: center; gap: 6px; padding: 4px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-full); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 86%, transparent); color: var(--dsw-alias-label-secondary); font-size: var(--eng-fs-sm); backdrop-filter: blur(10px); }
.eng-graph-note-btn { padding: 0 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-full); font: inherit; font-size: var(--eng-fs-micro); color: var(--eng-accent-text); background: var(--dsw-alias-bg-layer-1); cursor: pointer; }
.eng-graph-note-btn:hover { background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
.eng-graph-drawer-toggle { position: absolute; top: var(--eng-s-3); left: var(--eng-s-3); z-index: var(--eng-z-overlay); padding: 6px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-full); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: var(--eng-fs-sm); cursor: pointer; box-shadow: 0 6px 18px rgba(0,0,0,.10); }
.eng-graph-drawer-toggle:hover { background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
.eng-graph-drawer { position: absolute; top: var(--eng-top-h); left: var(--eng-s-3); z-index: var(--eng-z-overlay); width: min(330px, calc(100% - 28px)); max-height: calc(100% - 78px); overflow: auto; display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-3); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); box-shadow: 0 16px 40px rgba(0,0,0,.22); }
.eng-graph-drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.eng-graph-drawer-close { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-full); padding: 2px 9px; font: inherit; font-size: var(--eng-fs-micro); color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); cursor: pointer; }
.eng-graph-drawer-label { margin-top: 4px; font-size: var(--eng-fs-micro); font-weight: 600; color: var(--dsw-alias-label-secondary); letter-spacing: .04em; }

.eng-graph-drawer .eng-graph-filters button { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
.eng-graph-drawer .eng-graph-filters button[data-active="true"] { color: var(--eng-accent-text); border-color: var(--eng-accent); background: var(--eng-accent-soft); }
.eng-graph-legend-inline { display: flex; flex-direction: column; gap: var(--eng-s-1); max-height: 180px; overflow: auto; }
.eng-graph-search { display: flex; flex-direction: column; gap: var(--eng-s-1); min-width: 0; }
.eng-graph-search-input { width: 100%; background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 92%, transparent); backdrop-filter: blur(10px); }
.eng-graph-search-hits { display: flex; flex-direction: column; padding: 4px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-3); background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2)); box-shadow: var(--eng-shadow-1); }
.eng-graph-search-hit { border: 0; border-radius: var(--eng-r-2); padding: 5px 8px; font: inherit; font-size: var(--eng-fs-sm); text-align: left; color: var(--dsw-alias-label-primary); background: transparent; cursor: pointer; }
.eng-graph-search-hit:hover { background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
.eng-graph-filters { display: flex; flex-wrap: wrap; gap: 4px; }
.eng-graph-filters button { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-full); padding: 2px 9px; font: inherit; font-size: var(--eng-fs-micro); color: var(--dsw-alias-label-secondary); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 80%, transparent); cursor: pointer; }
.eng-graph-filters button[data-active="true"] { color: var(--eng-accent-text); border-color: var(--eng-accent); background: var(--eng-accent-soft); }
.eng-visually-hidden { position: absolute !important; width: 1px !important; height: 1px !important; padding: 0 !important; margin: -1px !important; overflow: hidden !important; clip: rect(0, 0, 0, 0) !important; white-space: nowrap !important; border: 0 !important; }
.eng-graph-legend-btn { display: grid; grid-template-columns: 10px minmax(0, 1fr) 40px; gap: var(--eng-s-2); align-items: center; width: 100%; padding: 2px 6px; border: 1px solid transparent; border-radius: var(--eng-r-2); font: inherit; font-size: var(--eng-fs-sm); color: inherit; text-align: left; background: transparent; cursor: pointer; }
.eng-graph-legend-btn:hover { background: var(--dsw-alias-interactive-bg-hover, var(--eng-ink-8)); }
.eng-graph-legend-btn[data-active="true"] { color: var(--eng-accent-text); border-color: var(--eng-accent); background: var(--eng-accent-soft); }
.eng-legend-dot { width: 7px; height: 7px; border-radius: var(--eng-r-full); background: var(--eng-accent); }
.eng-warn-text { color: var(--eng-tone-warn-fg); }
.eng-bad-text { color: var(--eng-tone-bad-fg); }
/* P2 概览：7 日柱条 / 类型分布 / 存储格 */
.eng-spark { display: flex; align-items: flex-end; gap: var(--eng-s-1); height: var(--eng-spark-h); padding-top: var(--eng-s-2); }
.eng-spark-col { flex: 1 1 0; display: flex; align-items: flex-end; height: 100%; min-width: 6px; }
.eng-spark-bar { width: 100%; min-height: 2px; border-radius: var(--eng-r-1) var(--eng-r-1) 0 0; background: color-mix(in srgb, var(--eng-accent) 55%, transparent); }
.eng-dist { display: flex; flex-direction: column; gap: var(--eng-s-2); }
.eng-dist-row { display: grid; grid-template-columns: 110px minmax(0, 1fr) 40px; gap: var(--eng-s-2); align-items: center; font-size: var(--eng-fs-sm); }
.eng-dist-track { height: 6px; border-radius: var(--eng-r-full); background: var(--eng-ink-8); overflow: hidden; }
.eng-dist-fill { height: 100%; border-radius: inherit; background: var(--eng-accent); }
.eng-section-card { padding: var(--eng-card-pad); background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 76%, transparent); backdrop-filter: blur(6px); }
.eng-section-head { display: flex; align-items: center; justify-content: space-between; gap: var(--eng-s-2); margin-bottom: var(--eng-s-2); }
.eng-section-head-pad { padding: var(--eng-s-3) var(--eng-s-3) var(--eng-s-1); margin-bottom: 0; }
.eng-section-note { margin-top: var(--eng-s-2); }
.eng-storage-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--eng-s-3); }
@container eng (max-width: 680px) { .eng-storage-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.eng-stat-main { margin-top: var(--eng-s-1); font-size: var(--eng-fs-h2); font-weight: var(--eng-fw-strong); line-height: var(--eng-lh-h2); }
.eng-subsection { margin-top: var(--eng-s-3); padding-top: var(--eng-s-2); border-top: 1px solid var(--dsw-alias-border-l1); }
.eng-subsection-head { display: flex; align-items: center; justify-content: space-between; width: 100%; padding: var(--eng-s-1) 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.eng-subsection-body { margin-top: var(--eng-s-2); display: flex; flex-direction: column; gap: var(--eng-s-1); }
.eng-cold-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--eng-s-2); align-items: center; font-size: var(--eng-fs-sm); }
.eng-strong { font-weight: var(--eng-fw-strong); }
.eng-row-button { width: 100%; border: 0; border-bottom: 1px solid var(--dsw-alias-border-l1); background: transparent; color: inherit; font: inherit; text-align: left; }
.eng-pending-row { display: flex; align-items: center; gap: var(--eng-s-2); }
/* 批量动作行（0.22.0）：勾选批量 + 单条点按；批量二次确认在同一行内完成，不弹系统框。 */
.eng-pending-batch { display: flex; align-items: center; gap: var(--eng-s-2); flex-wrap: wrap; margin-top: var(--eng-s-2); }
.eng-pending-pick { accent-color: var(--dsw-alias-link, #4176e6); flex: 0 0 auto; }
/* 分步回报：一格一步，最低步（决定整条可靠度）标出来。 */
.eng-step-rewards { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.eng-step-cell { min-width: 42px; padding: 1px 8px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); font-variant-numeric: tabular-nums; font-size: var(--eng-fs-micro); text-align: center; }
.eng-step-weak { color: var(--dsw-alias-state-error-primary, #e5484d); outline: 1px solid currentColor; outline-offset: -1px; }
.eng-src-line { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.eng-path-list { display: flex; flex-direction: column; gap: 4px; }
.eng-path-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
/* == 统一切换控件（0.43 D3）==
   0.42 之前同一个交互有四种外观（eng-chip / eng-tab / eng-subnav-item / eng-graph-filters）。
   现在只有 .eng-seg + .eng-seg-btn，靠 data-size 分两档密度：
     chip — 关系图抽屉筛选等场景（24px 胶囊）
     tab  — 详情面板分区、设置二级（一行带下划线）
   选中态不靠颜色单独表达（WCAG 1.4.1）：chip 档同时改边框，tab 档再加 2px 下划线。
   下划线用 border 不用 box-shadow —— forced-colors 下阴影会被抹掉，届时选中项就无从分辨。 */
.eng-seg { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s-1); min-width: 0; }
.eng-seg-btn { display: inline-flex; align-items: center; gap: var(--eng-s-1); margin: 0; border: 1px solid transparent; border-radius: var(--eng-r-full); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; cursor: pointer; transition: background var(--eng-dur-2) var(--eng-ease-standard), border-color var(--eng-dur-2) var(--eng-ease-standard), color var(--eng-dur-2) var(--eng-ease-standard); }
.eng-seg-btn:hover { background: var(--eng-hover); color: var(--dsw-alias-label-primary); }
.eng-seg-btn[data-active="true"] { border-color: var(--eng-accent); background: var(--eng-accent-soft); color: var(--eng-accent-text); font-weight: var(--eng-fw-strong); }
.eng-seg-btn:disabled { opacity: .5; cursor: default; }
.eng-seg-btn:focus-visible { outline: var(--eng-focus-w) solid var(--eng-accent-text); outline-offset: var(--eng-focus-offset); }
.eng-seg-label { white-space: nowrap; }
.eng-seg-count { opacity: .6; font-variant-numeric: tabular-nums; }
.eng-seg[data-size="chip"] .eng-seg-btn { height: var(--eng-chip-h); padding: 0 var(--eng-s-3); border-color: var(--dsw-alias-border-l1); font-size: var(--eng-fs-sm); }
.eng-seg[data-size="tab"] { border-bottom: 1px solid var(--dsw-alias-border-l1); }
.eng-seg[data-size="tab"] .eng-seg-btn { position: relative; height: var(--eng-btn-h); padding: 0 var(--eng-s-2); border: 0; border-radius: 0; background: transparent; font-size: var(--eng-fs-sm); }
.eng-seg[data-size="tab"] .eng-seg-btn[data-active="true"] { background: transparent; color: var(--eng-accent-text); }
.eng-seg[data-size="tab"] .eng-seg-btn[data-active="true"]::after { content: ""; position: absolute; inset: auto 0 -1px; border-block-end: 2px solid var(--eng-accent-text); }
/* forced-colors 下背景与阴影都会消失：把选中项交给系统高亮色，别让它变成「看不出选中」。 */
@media (forced-colors: active) {
  .eng-seg-btn[data-active="true"] { border-color: Highlight; color: Highlight; }
  .eng-seg[data-size="tab"] .eng-seg-btn[data-active="true"]::after { border-block-end-color: Highlight; }
}
.eng-tab-body { min-height: 120px; }
.eng-timeline { display: flex; flex-direction: column; gap: var(--eng-s-2); }
.eng-timeline-item { display: grid; grid-template-columns: 120px 90px minmax(0, 1fr); gap: var(--eng-s-2); align-items: center; font-size: var(--eng-fs-sm); }
.eng-note { margin-top: var(--eng-s-3); display: flex; flex-direction: column; gap: var(--eng-s-1); }
.eng-pre-json { max-height: 320px; overflow: auto; }
.eng-detail-actions { margin-top: var(--eng-s-4); }
/* 骨架 / 错误态 / Kbd（P1：S3 组件 + S7 三态） */
.eng-skeleton { display: flex; flex-direction: column; gap: var(--eng-s-2); padding: var(--eng-s-3); }
.eng-skeleton-row { height: 10px; border-radius: var(--eng-r-1); background: linear-gradient(90deg, var(--eng-skeleton-base) 0%, var(--eng-skeleton-hi) 50%, var(--eng-skeleton-base) 100%); background-size: 200% 100%; animation: eng-shimmer 1.2s linear infinite; }
@keyframes eng-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
.eng-error-state { display: flex; flex-direction: column; align-items: flex-start; gap: var(--eng-s-2); padding: var(--eng-s-4); border: 1px solid color-mix(in srgb, var(--eng-tone-bad-fg) 35%, var(--dsw-alias-border-l1)); border-radius: var(--eng-r-3); background: var(--eng-tone-bad-bg); }
.eng-error-title { font-weight: var(--eng-fw-strong); color: var(--eng-tone-bad-fg); }
.eng-kbd { display: inline-flex; align-items: center; height: var(--eng-kbd-h); padding: 0 var(--eng-s-1); border: 1px solid var(--dsw-alias-border-l1); border-bottom-width: 2px; border-radius: var(--eng-r-1); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: var(--eng-fs-micro); font-family: inherit; }
/* 焦点环：键盘可见，鼠标不打扰 */
.eng-btn:focus-visible, .eng-row:focus-visible, .eng-skill-row:focus-visible, .eng-chip:focus-visible, .eng-input:focus-visible, .eng-select:focus-visible, .eng-textarea:focus-visible { outline: var(--eng-focus-w) solid var(--eng-accent-text); outline-offset: var(--eng-focus-offset); }
/* 标签选择器（0.20.0 P0：按面分组 + 缺面提示） */
.eng-tagpicker { display: flex; flex-direction: column; gap: var(--eng-s-2); min-width: 0; }
.eng-tag-selected { display: flex; flex-wrap: wrap; gap: var(--eng-s-1); align-items: center; min-height: 24px; }
.eng-tag-selected .eng-chip { cursor: pointer; }
.eng-tag-hint { padding: var(--eng-s-1) var(--eng-s-2); border-left: 3px solid var(--eng-tone-warn-fg); border-radius: var(--eng-r-1); background: var(--eng-tone-warn-bg); color: var(--eng-tone-warn-fg); font-size: var(--eng-fs-micro); }
.eng-tag-groups { display: flex; flex-direction: column; gap: var(--eng-s-1); }
.eng-tag-group { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-2); background: var(--dsw-alias-bg-layer-1); }
.eng-tag-group-title { padding: var(--eng-s-1) var(--eng-s-2); font-size: var(--eng-fs-micro); font-weight: var(--eng-fw-strong); color: var(--dsw-alias-label-secondary); cursor: pointer; user-select: none; }
.eng-req-mark { color: var(--eng-tone-bad-fg); font-weight: var(--eng-fw-normal); }
.eng-tag-chips { display: flex; flex-wrap: wrap; gap: var(--eng-s-1); padding: 0 var(--eng-s-2) var(--eng-s-2); }
.eng-tag-chips .eng-chip { cursor: pointer; }
.eng-chip-count { margin-left: 2px; opacity: .6; font-variant-numeric: tabular-nums; }
.eng-tag-new { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s-2); }
.eng-tag-groups-inline { display: flex; flex-direction: column; gap: 2px; }
.eng-tag-inline-group { display: block; }
/* GAM 记忆层（0.56 UI）：只读图谱、状态卡；宽窄屏自适应与长文本折行 */
.eng-graph-memory { display: flex; flex-direction: column; gap: var(--eng-s-3); height: 100%; min-height: 0; padding: var(--eng-s-4); }
.eng-graph-memory-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--eng-s-2); }
.eng-graph-memory-body { flex: 1 1 auto; min-height: 0; overflow: auto; }
.eng-gam-stack { display: flex; flex-direction: column; gap: var(--eng-s-3); min-width: 0; }
.eng-gam-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: var(--eng-s-2); }
.eng-gam-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: var(--eng-s-2); }
.eng-gam-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s-2); margin-bottom: var(--eng-s-2); }
.eng-gam-chips { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s-1); min-width: 0; }
.eng-gam-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--eng-s-2); align-items: start; padding: var(--eng-s-2); border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--eng-r-2); background: var(--dsw-alias-bg-layer-1); min-width: 0; }
.eng-gam-row-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.eng-gam-title { min-width: 0; overflow-wrap: anywhere; word-break: break-word; font-weight: var(--eng-fw-strong); }
.eng-gam-text { max-height: 7.5em; overflow: auto; color: var(--dsw-alias-label-secondary); font-size: var(--eng-fs-sm); white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
.eng-gam-meta { color: var(--dsw-alias-label-tertiary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--eng-fs-micro); overflow-wrap: anywhere; word-break: break-word; }
.eng-gam-node { display: flex; flex-direction: column; gap: var(--eng-s-1); min-width: 0; }
/* 关系图左上角：标明唯一画布口径，并提供同数据的清单视图入口 */
.eng-graph-view-bar { position: absolute; top: var(--eng-s-3); left: var(--eng-s-3); z-index: var(--eng-z-card); display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s-1); }
.eng-graph-view-tag { padding: 2px var(--eng-s-2); border: 1px solid var(--eng-tone-warn-fg); border-radius: var(--eng-r-full); background: var(--eng-tone-warn-bg); color: var(--eng-tone-warn-fg); font-size: var(--eng-fs-micro); }
@media (max-width: 720px) {
  .eng-graph-memory { padding: var(--eng-s-2); }
  .eng-gam-row { grid-template-columns: 1fr; }
}
/* 系统减弱动效：无位移、无 shimmer、无缩放（放在 PANEL_CSS 最后） */
@media (prefers-reduced-motion: reduce) {
  .eng-app *, .eng-app *::before, .eng-app *::after { animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; scroll-behavior: auto !important; }
  .eng-btn:active:not(:disabled) { transform: none; }
}
`
    function ensureStyles() {
      try {
        if (document.getElementById(STYLE_ID)) return
        const node = document.createElement('style')
        node.id = STYLE_ID
        node.textContent = PANEL_CSS
        document.head.appendChild(node)
      } catch {
        // 无 document 的测试环境：跳过样式注入
      }
    }
    const TONES = { ok: true, warn: true, bad: true, muted: true, brand: true }

    /**
     * 标签面（0.20.0 P0）：与 kernel/tag-registry.js 的 TAG_FACET_LABELS 对齐。
     * UI 只负责「按面分组展示 + 缺面提示」，面的真相在服务端词表（GET /tag-registry）。
     */
    // 0.40：action 面已收敛（由记忆分片承担），UI 只展示三面；action 面留作 kernel 内部识别用。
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

    /** 缺哪些必填面：0.38 起动作由记忆分片承担，标签不再强制任何面（required 由服务端词表给，默认空）。 */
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
     * 服务端 `/skills` 的 tree 是权威；响应没带 tree 时用平铺 rows 兜底，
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

    /** 从平铺 rows 兜底出一层树（未带 tree 的响应 / 单技能）。 */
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
      // 没有超时的请求会一直转：git push/fetch 卡住时按钮永远灰着、一句提示都没有。
      const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 30000
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      let timer = null
      if (controller !== null) {
        init.signal = controller.signal
        timer = setTimeout(() => controller.abort(), timeoutMs)
      }
      try {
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
      } catch (caught) {
        if (controller !== null && controller.signal.aborted) {
          const error = new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒没有响应）：${path}`)
          error.code = 'timeout'
          throw error
        }
        throw caught
      } finally {
        if (timer !== null) clearTimeout(timer)
      }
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
     * 记忆来源（0.21.1 P0）：优先 row.origin（store 落 auto/manual/external）；
     * 老数据没有 origin 或当年自动沉淀没落字段时，退 note 的 `[auto]` 前缀。
     * 手动沉淀不写来源字段，所以「manual」是缺省态。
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
    /** 记忆上的分步回报（内核字段是 step_rewards，行里是 stepRewards）。 */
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
     * 到期复核清单（0.22.0 P2）：记忆页与技能页共用。
     * 逐条调 /review（记忆 id 直接用；技能 id 要加 `skill:` 前缀），单条与勾选批量走同一路径。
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
          ? h('div', { className: 'eng-muted' }, `没有到期待复核的${props.kind || '记忆'}`)
          : h('div', { className: 'eng-stack' }, rows.map((row) => {
            const id = idOf(row)
            const sub = [props.kind, row.family || '未分组', row.reviewAfter ? `建议复核 ${fmtTime(row.reviewAfter)}` : '', lifecycleStateOf(row) === 'stale' ? '待复核' : '']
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
    /** 悬浮说明：问号图标，悬停/键盘聚焦时弹气泡（用于有歧义的设置项）。 */
    function Tip(props) {
      const text = String(props.text || '')
      useEffect(() => hideTipLayer, [])
      if (text === '') return null
      return h('span', {
        className: 'eng-tip',
        tabIndex: 0,
        role: 'note',
        'aria-label': text,
        onMouseEnter: (event) => showTipLayer(text, event.currentTarget),
        onFocus: (event) => showTipLayer(text, event.currentTarget),
        onMouseLeave: hideTipLayer,
        onBlur: hideTipLayer,
      }, '?')
    }
    let fieldSeq = 0
    function Field(props) {
      const idRef = useRef(null)
      if (idRef.current === null) {
        fieldSeq += 1
        idRef.current = `eng-field-${fieldSeq}`
      }
      const fieldId = idRef.current
      const child = props.children
      const linked = child !== null && typeof child === 'object' && !Array.isArray(child)
        ? { ...child, props: { ...(child.props || {}), id: (child.props && child.props.id) || fieldId } }
        : child
      return h('div', { className: 'eng-field', style: props.wide ? { gridColumn: '1 / -1' } : undefined },
        props.label ? h('label', { className: 'eng-label', htmlFor: fieldId }, props.label, props.tip ? h(Tip, { text: props.tip }) : null) : null,
        linked,
        props.hint ? h('span', { className: 'eng-muted' }, props.hint) : null)
    }
    function Empty(props) {
      return h('div', { className: 'eng-empty' }, props.children || '暂无数据')
    }
    /** 加载骨架：只在 >250ms 的等待里显示（调用方控制），不挡读屏。 */
    function Skeleton(props) {
      const rows = Math.max(1, Math.min(8, Number(props && props.rows) || 3))
      return h('div', { className: 'eng-skeleton', 'aria-hidden': 'true' },
        Array.from({ length: rows }).map((_, index) => h('div', { key: index, className: 'eng-skeleton-row', style: { width: `${Math.max(40, 100 - index * 8)}%` } })))
    }
    /** 错误态：标题 + 原因 + 重试；比一行 Banner 更适合整块内容读取失败。 */
    function ErrorState(props) {
      return h('div', { className: 'eng-error-state', role: 'alert' },
        h('div', { className: 'eng-error-title' }, (props && props.title) || '读取失败'),
        h('div', { className: 'eng-muted' }, (props && props.message) || '未知错误'),
        props && typeof props.onRetry === 'function' ? h(Button, { small: true, onClick: props.onRetry }, '重试') : null)
    }
    function Kbd(props) {
      return h('kbd', { className: 'eng-kbd' }, props.children)
    }
    /** 记忆图谱自己的标记：双侧记忆弧 + 中心节点（侧栏、品牌位、卡片共用一套）。 */
    /** 记忆图谱标记（B：记忆螺旋）——外圈收进内圈，中心一点；侧栏、面板头、卡片共用。 */
    function EngramGlyph(props) {
      const size = props && Number(props.size) > 0 ? Number(props.size) : 16
      const weight = props && Number(props.strokeWidth) > 0 ? Number(props.strokeWidth) : 1.25
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: weight,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        style: { display: 'block', flex: '0 0 auto' },
      },
        h('path', { d: 'M8 2.6A5.4 5.4 0 1 1 3.07 10.7' }),
        h('path', { d: 'M8 5.2A2.8 2.8 0 1 1 5.44 9.4' }),
        h('circle', { cx: 8, cy: 8, r: 1.05, fill: 'currentColor', stroke: 'none' }))
    }

    function NavIcon(props) {
      const paths = {
        overview: 'M2 7.2 8 2l6 5.2V14H9.8v-4H6.2v4H2V7.2Z',
        book: 'M3 2.8h7.2A2.8 2.8 0 0 1 13 5.6V13H5.4A2.4 2.4 0 0 0 3 15.4V2.8Z',
        search: 'M7.2 12.4a5.2 5.2 0 1 1 0-10.4 5.2 5.2 0 0 1 0 10.4Zm4-1.2L15 15',
        plus: 'M8 3v10M3 8h10',
        spark: 'M8 1.8l1.7 4.1 4.4.4-3.4 2.9 1 4.3L8 11.4l-3.7 2.1 1-4.3L1.9 6.3l4.4-.4L8 1.8Z',
        tag: 'M2 3h5.6l6.4 6.4-4.6 4.6L3 7.6V3Zm2.6 2.4h.01',
        clock: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12Zm0-9v3.4l2.3 1.4',
        archive: 'M2 3.5h12v2.5H2V3.5Zm1 3.5h10v6.5H3V7Zm3.5 2h3',
        graph: 'M3 3h3v3H3V3Zm7 7h3v3h-3v-3ZM3 13h3v3H3v-3Zm4-9h3M6 6l3 3m2 4h3M14 10l-3-3',
        gear: 'M8 10.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Zm5.4-2.2c0-.5-.1-.9-.2-1.3l1.5-1.1-1.4-2.4-1.8.7c-.6-.5-1.3-.9-2-1.2L9.2 1H6.8l-.3 1.7c-.7.3-1.4.7-2 1.2l-1.8-.7L1.3 5.6l1.5 1.1c-.1.4-.2.8-.2 1.3s.1.9.2 1.3L1.3 10.4l1.4 2.4 1.8-.7c.6.5 1.3.9 2 1.2l.3 1.7h2.4l.3-1.7c.7-.3 1.4-.7 2-1.2l1.8.7 1.4-2.4-1.5-1.1c.1-.4.2-.8.2-1.3Z',
        expand: 'M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4',
        collapse: 'M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4',
        folder: 'M2 3.5h4l1.2 1.5H14V13H2V3.5Z',
        chain: 'M6.2 9.8a3 3 0 0 1 0-4.2l1.4-1.4M9.8 6.2a3 3 0 0 1 0 4.2l-1.4 1.4M6.6 9.4l2.8-2.8',
        layers: 'M8 2 2 5l6 3 6-3-6-3ZM2 8l6 3 6-3M2 11l6 3 6-3',
      }
      return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', style: { flex: '0 0 auto', opacity: .9 } },
        h('path', { d: paths[props.name] || paths.overview }))
    }

    function useLoad(loader) {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(false)
      const load = useCallback(async () => {
        setLoading(true)
        setError('')
        try {
          setData(await loader())
        } catch (caught) {
          setError(caught && caught.message ? caught.message : String(caught))
        } finally {
          setLoading(false)
        }
      }, [loader])
      useEffect(() => { load() }, [load])
      return { data, error, loading, reload: load, setData }
    }

    /**
     * 页面抬头（0.43 D2）：标题 + 一句话说明 + 右侧主操作。
     * 0.42 之前这三样分散在三处：rail 里一遍品牌、顶栏里一遍「记忆图谱 / 记忆与技能的本地控制台」、
     * 页面主操作靠 `tab === 'skills' ? …` 临时拼进全局顶栏。现在统一由这一个组件承担，
     * 品牌只在 rail 出现一次，副标题按页给（`NAV_HINTS`），主操作属于页面自己。
     */
    function PageHeader(props) {
      const title = String(props.title || '')
      const desc = String(props.desc || '')
      const actions = props.actions === null || props.actions === undefined ? null : props.actions
      return h('div', { className: 'eng-page-head' },
        h('div', { className: 'eng-page-head-text' },
          h('h1', { className: 'eng-title' }, title),
          desc === '' ? null : h('p', { className: 'eng-sub' }, desc)),
        actions === null ? null : h('div', { className: 'eng-page-head-actions' }, actions))
    }

    function Banner(props) {
      const role = props.role === undefined ? undefined : props.role
      return h('div', {
        className: `eng-banner${props.bad ? ' eng-banner-bad' : ''}`,
        role,
        'aria-live': role === 'status' ? 'polite' : undefined,
      }, props.children)
    }

    /** 轻量提示：组件树外也能调用（复制成功/失败），Console 统一收集成 Toast。 */
    function toast(message, tone = 'ok') {
      try {
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('eng-toast', { detail: { message: String(message), tone } }))
      } catch { /* 无 window 的测试环境忽略 */ }
    }

    /** 顶部刷新：不重挂页面，通知各页自己 reload，保留选中与滚动。 */
    function useRefreshEvent(reload) {
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const handler = () => { try { reload() } catch { /* 页面已卸载 */ } }
        window.addEventListener('eng-refresh', handler)
        return () => window.removeEventListener('eng-refresh', handler)
      }, [reload])
    }

    /** 模态焦点生命周期：初始焦点、Tab 循环、Esc 关闭、关闭后还原。 */
    function useModalFocus(ref, onClose, enabled = true) {
      const closeRef = useRef(onClose)
      closeRef.current = onClose
      useEffect(() => {
        if (!enabled || typeof document === 'undefined') return undefined
        const node = ref.current
        if (node === null) return undefined
        const previous = document.activeElement
        const focusables = () => [...node.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')].filter((item) => !item.disabled)
        const first = focusables()[0]
        if (first && typeof first.focus === 'function') first.focus()
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            if (typeof closeRef.current === 'function') closeRef.current()
            return
          }
          if (event.key !== 'Tab') return
          const items = focusables()
          if (items.length === 0) return
          const firstItem = items[0]
          const lastItem = items[items.length - 1]
          if (event.shiftKey && document.activeElement === firstItem) { event.preventDefault(); lastItem.focus() }
          else if (!event.shiftKey && document.activeElement === lastItem) { event.preventDefault(); firstItem.focus() }
        }
        document.addEventListener('keydown', onKey)
        return () => {
          document.removeEventListener('keydown', onKey)
          if (previous && typeof previous.focus === 'function') previous.focus()
        }
      }, [ref, enabled])
    }

    const SHORTCUTS = [
      ['Ctrl / Cmd + K', '命令面板'],
      ['?', '快捷键表'],
      ['g 然后 o / e / r / s / u / ,', '跳概览 / 记忆 / 检索 / 技能 / 使用统计 / 设置'],
      ['j / k / Enter', '列表下移 / 上移 / 打开'],
      ['Ctrl / Cmd + Enter', '表单提交'],
      ['Shift + R', '刷新当前页'],
      ['Esc', '关闭最上层'],
    ]

    function ShortcutsDialog(props) {
      const modalRef = useRef(null)
      useModalFocus(modalRef, props.onClose, true)
      return h('div', { className: 'eng-modal-mask', role: 'dialog', 'aria-modal': 'true', 'aria-label': '快捷键' },
        h('div', { className: 'eng-modal', ref: modalRef },
          h('h3', { className: 'eng-modal-title' }, '快捷键'),
          h('div', { className: 'eng-shortcut-list' }, SHORTCUTS.map(([keys, label]) => h('div', { key: keys, className: 'eng-shortcut-row' },
            h(Kbd, null, keys), h('span', { className: 'eng-muted' }, label)))),
          h('div', { className: 'eng-modal-actions' }, h(Button, { onClick: props.onClose }, '关闭'))))
    }

    function CommandPalette(props) {
      const [query, setQuery] = useState('')
      const [index, setIndex] = useState(0)
      const inputRef = useRef(null)
      const modalRef = useRef(null)
      useModalFocus(modalRef, props.onClose, true)
      const items = props.items.filter((item) => {
        const needle = query.trim().toLowerCase()
        return needle === '' || item.label.toLowerCase().includes(needle) || item.group.toLowerCase().includes(needle)
      })
      useEffect(() => { if (inputRef.current && typeof inputRef.current.focus === 'function') inputRef.current.focus() }, [])
      useEffect(() => { setIndex(0) }, [query])
      const run = (item) => { props.onClose(); if (item && typeof item.run === 'function') item.run() }
      return h('div', { className: 'eng-modal-mask', role: 'dialog', 'aria-modal': 'true', 'aria-label': '命令面板' },
        h('div', { className: 'eng-modal eng-palette', ref: modalRef },
          h('input', {
            ref: inputRef,
            className: 'eng-input eng-palette-input',
            placeholder: '输入命令，例如「检索」「刷新」「导入」…',
            value: query,
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'ArrowDown') { event.preventDefault(); setIndex(Math.min(items.length - 1, index + 1)) }
              else if (event.key === 'ArrowUp') { event.preventDefault(); setIndex(Math.max(0, index - 1)) }
              else if (event.key === 'Enter') { event.preventDefault(); run(items[index]) }
              else if (event.key === 'Escape') { event.preventDefault(); props.onClose() }
            },
          }),
          items.length === 0
            ? h(Empty, null, '没有匹配的命令')
            : h('div', { className: 'eng-palette-list', role: 'listbox' }, items.map((item, itemIndex) => h('button', {
              key: item.id,
              type: 'button',
              role: 'option',
              'aria-selected': itemIndex === index ? 'true' : 'false',
              className: 'eng-palette-item',
              'data-active': itemIndex === index ? 'true' : 'false',
              onMouseEnter: () => setIndex(itemIndex),
              onClick: () => run(item),
            }, h('span', { className: 'eng-palette-group' }, item.group), h('span', { className: 'eng-palette-label' }, item.label)))),
          h('div', { className: 'eng-palette-foot' }, h(Kbd, null, '↑↓'), '选择', h(Kbd, null, 'Enter'), '执行', h(Kbd, null, 'Esc'), '关闭')))
    }

    /** 7 日调用迷你柱条：只表达趋势，不替代图表库。 */
    function Sparkline(props) {
      const points = Array.isArray(props.points) ? props.points : []
      const max = Math.max(1, ...points.map((point) => Number(point.count) || 0))
      return h('div', { className: 'eng-spark', role: 'img', 'aria-label': props.label || '最近 7 天调用' },
        points.map((point, index) => h('div', { key: index, className: 'eng-spark-col', title: `${point.date} · ${point.count} 次` },
          h('div', { className: 'eng-spark-bar', style: { height: `${Math.round(((Number(point.count) || 0) / max) * 100)}%` } }))))
    }

    /** 数字 KPI：首次进场 400ms 计数；尊重 reduced-motion，非数字原样显示。 */
    function Metric(props) {
      const target = Number(props.value)
      const numeric = props.value !== null && props.value !== '' && props.value !== undefined && Number.isFinite(target)
      const [display, setDisplay] = useState(numeric ? 0 : props.value)
      const fromRef = useRef(numeric ? 0 : 0)
      useEffect(() => {
        if (!numeric) { setDisplay(props.value); return undefined }
        const reduce = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        if (reduce || typeof requestAnimationFrame !== 'function') { setDisplay(props.value); fromRef.current = target; return undefined }
        const from = Number(fromRef.current) || 0
        const started = Date.now()
        let raf = 0
        const tick = () => {
          const progress = Math.min(1, (Date.now() - started) / 400)
          const eased = 1 - Math.pow(1 - progress, 3)
          setDisplay(Math.round(from + (target - from) * eased))
          if (progress < 1) {
            raf = requestAnimationFrame(tick)
          } else {
            fromRef.current = target
          }
        }
        raf = requestAnimationFrame(tick)
        return () => cancelAnimationFrame(raf)
      }, [props.value, numeric, target])
      return h('span', null, display === undefined || display === null ? '—' : String(display))
    }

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
    // GAM（Graph-Augmented Memory）信息架构：主题 / 原子 / 关系边。
    // 全部只读展示 /gam；写入开关与巩固流水线由插件配置控制，界面不写配置。
    const GAM_ROLE_LABELS = { source: '来源', mention: '提及', causal: '因果', theme: '主题', cross: '跨域', supports: '支持', contradicts: '相斥' }
    const GAM_STATUS_LABELS = { ok: '已建图', empty: '空图', missing: '未建图', corrupt: '图损坏', error: '读取失败', loading: '读取中' }
    const GAM_STATUS_TONES = { ok: 'ok', empty: 'muted', missing: 'warn', corrupt: 'bad', error: 'bad', loading: 'muted' }

    function gamRoleLabel(role) { return GAM_ROLE_LABELS[role] || role || '其他' }

    // 配置值可能是 true / 'on' / 'off' / 布尔值：统一成三态，未知就 null。
    function gamConfigState(value) {
      if (value === true) return true
      if (value === false) return false
      if (value === null || value === undefined || String(value).trim() === '') return null
      const text = String(value).trim().toLowerCase()
      if (text === 'on' || text === 'true') return true
      if (text === 'off' || text === 'false') return false
      return null
    }

    function gamStateText(value) {
      const state = gamConfigState(value)
      return state === null ? '未设置' : (state ? '开' : '关')
    }

    function MemoryGraph(props) {
      props = props || {}
      const gam = useLoad(useCallback(() => request('/gam'), []))
      const [query, setQuery] = useState('')
      const [roleFilter, setRoleFilter] = useState('all')
      useRefreshEvent(useCallback(() => gam.reload(), [gam.reload]))
      const data = gam.data || {}
      const counts = data.counts || {}
      const config = data.config || {}
      const themes = Array.isArray(data.themes) ? data.themes : []
      const atomics = Array.isArray(data.atomics) ? data.atomics : []
      const edges = Array.isArray(data.edges) ? data.edges : []
      const pending = gam.loading && !gam.data
      const status = gam.error ? 'error' : pending ? 'loading' : (data.status || 'missing')
      const keyword = query.trim().toLowerCase()
      const matches = (node) => {
        if (keyword === '') return true
        const attrs = node.attributes || {}
        const text = [node.title, node.statement, node.kind, attrs.intent, attrs.action, attrs.family, attrs.typeName, (attrs.tags || []).join(' ')]
          .filter(Boolean).join(' ').toLowerCase()
        return text.indexOf(keyword) >= 0
      }
      const filteredThemes = themes.filter(matches)
      const filteredAtomics = atomics.filter(matches)
      const roleCounts = data.roleCounts && typeof data.roleCounts === 'object' ? data.roleCounts : {}
      const roles = Object.keys(roleCounts)
      const visibleEdges = roleFilter === 'all' ? edges : edges.filter((edge) => edge.role === roleFilter)

      const kpi = (label, value, unit, tip) => h('div', { key: label, className: 'eng-card eng-kpi' },
        h('span', { className: 'eng-kpi-label', title: tip }, label),
        h('span', { className: 'eng-kpi-value' }, String(value === undefined || value === null ? '—' : value), h('span', { className: 'eng-kpi-unit' }, unit)))

      const sectionHead = (title, note, tip) => h('div', { className: 'eng-section-head' },
        h('h3', { className: 'eng-section-title', title: tip }, title),
        note ? h('span', { className: 'eng-muted' }, note) : null)

      const themeCard = (node) => {
        const attrs = node.attributes || {}
        return h('div', { key: node.nodeId, className: 'eng-card eng-gam-node' },
          h('div', { className: 'eng-actions' },
            h('strong', { className: 'eng-gam-title' }, node.title || node.statement || node.nodeId),
            h(Badge, { tone: 'muted' }, '主题'),
            node.pinned ? h(Badge, { tone: 'brand' }, '钉住') : null),
          node.statement ? h('div', { className: 'eng-gam-text' }, node.statement) : null,
          Array.isArray(attrs.tags) && attrs.tags.length > 0
            ? h('div', { className: 'eng-gam-chips' }, attrs.tags.map((tag) => h(Badge, { key: tag, tone: 'muted' }, tag)))
            : null,
          h('div', { className: 'eng-gam-meta' }, '更新 ' + fmtTime(node.updatedAt) + (node.validTo ? ' · 有效期止 ' + fmtTime(node.validTo) : '')),
          attrs.experienceId && props.onOpen
            ? h('div', { className: 'eng-actions' }, h(Button, { small: true, onClick: () => props.onOpen(attrs.experienceId) }, '查看记忆预览'))
            : null)
      }

      const atomicRow = (node) => {
        const attrs = node.attributes || {}
        const meta = [attrs.family, attrs.typeName, attrs.pageId ? '页 ' + attrs.pageId : '', attrs.sessionId ? '会话 ' + attrs.sessionId : '']
          .filter(Boolean).join(' · ')
        return h('div', { key: node.nodeId, className: 'eng-gam-row' },
          h('div', { className: 'eng-gam-row-main' },
            h('div', { className: 'eng-actions' },
              h('span', { className: 'eng-gam-title' }, node.title || node.statement || node.nodeId),
              h(Badge, { tone: 'muted' }, node.kind || '原子')),
            node.title && node.statement ? h('div', { className: 'eng-gam-text' }, node.statement) : null,
            meta ? h('div', { className: 'eng-gam-meta' }, meta) : null),
          attrs.experienceId && props.onOpen
            ? h('div', { className: 'eng-actions' }, h(Button, { small: true, onClick: () => props.onOpen(attrs.experienceId) }, '查看记忆预览'))
            : null)
      }

      const edgeRow = (edge) => h('div', { key: edge.edgeId, className: 'eng-gam-row' },
        h('div', { className: 'eng-gam-row-main' },
          h('div', { className: 'eng-actions' },
            h(Badge, { tone: edge.role === 'contradicts' ? 'bad' : 'muted' }, gamRoleLabel(edge.role)),
            h('span', { className: 'eng-gam-meta' }, edge.from + ' → ' + edge.to.kind + ':' + edge.to.id),
            edge.resolved ? null : h(Badge, { tone: 'warn' }, '未解析')),
          h('div', { className: 'eng-gam-meta' }, [
            edge.confidence === null || edge.confidence === undefined ? '' : '置信 ' + fmtNumber(edge.confidence),
            edge.ts ? fmtTime(edge.ts) : '',
            edge.evidence ? '证据 ' + edge.evidence + ' 条' : '',
          ].filter(Boolean).join(' · '))),
        null)

      const renderBody = () => {
        if (status === 'loading') return h(Skeleton, { rows: 8 })
        if (status === 'error') return h(ErrorState, { title: '记忆图谱读取失败', message: gam.error, onRetry: gam.reload })
        if (status === 'missing') {
          return h('div', { className: 'eng-card eng-detail' },
            h('h3', { className: 'eng-detail-title' }, '还没有构建记忆图谱'),
            h('div', { className: 'eng-muted', style: { marginBottom: 8 } }, '本机还没有 gam/graph/nodes.jsonl。开启巩固流水线后，内核会把会话主题与原子节点写进图；控制台只读展示，不在这里建图。'),
            h('dl', { className: 'eng-kv' },
              h('dt', null, '数据目录'), h('dd', { className: 'eng-mono' }, data.dataDir || '—'),
              h('dt', null, '图目录'), h('dd', { className: 'eng-mono' }, data.root || '—')),
            h('div', { className: 'eng-actions' }, h(Button, { onClick: () => gam.reload() }, '刷新')))
        }
        if (status === 'corrupt') {
          return h('div', { className: 'eng-stack' },
            h(ErrorState, { title: '记忆图谱文件读取失败', message: data.message || '图文件损坏或不完整', onRetry: gam.reload }),
            h('div', { className: 'eng-gam-meta' }, '图目录：' + (data.root || '—')))
        }
        if (status === 'empty') {
          return h('div', { className: 'eng-card eng-detail' },
            h('h3', { className: 'eng-detail-title' }, '图已建，还没有节点'),
            h('div', { className: 'eng-muted' }, 'gam/graph/nodes.jsonl 存在但还没有主题或原子。等下一次巩固后，再点刷新。'),
            h('div', { className: 'eng-actions' }, h(Button, { onClick: () => gam.reload() }, '刷新')))
        }
        return h('div', { className: 'eng-gam-stack' },
          h('div', { className: 'eng-gam-kpis' },
            kpi('主题', counts.themes, '个', GLOSSARY.theme),
            kpi('原子', counts.atomics, '个', GLOSSARY.atomic),
            kpi('关系边', counts.edges, '条', GLOSSARY.pointer),
            kpi('未解析', counts.unresolved, '条'),
            kpi('页', counts.pages, '个', GLOSSARY.page),
            kpi('事件', counts.events, '个')),
          h('div', { className: 'eng-gam-chips' },
            h(Badge, { tone: config.gamStore ? 'ok' : 'warn' }, '记忆写入 ' + gamStateText(config.gamStore)),
            h(Badge, { tone: gamConfigState(config.consolidation) ? 'ok' : 'muted' }, '巩固流水线 ' + gamStateText(config.consolidation)),
            h('span', { className: 'eng-gam-meta' }, '采样 ' + fmtTime(data.generatedAt) + ' · ' + (data.dataDir || ''))),
          h('div', null,
            sectionHead('主题（' + themes.length + '）', attrsNote(themes, '主题'), GLOSSARY.theme),
            filteredThemes.length === 0
              ? h(Empty, null, themes.length === 0 ? '当前图只有原子，还没有主题节点' : '没有匹配的主题')
              : h('div', { className: 'eng-gam-grid' }, filteredThemes.map(themeCard))),
          h('div', null,
            sectionHead('原子（' + atomics.length + '）', '按更新时间排序，最多展示 100 条', GLOSSARY.atomic),
            h('div', { className: 'eng-gam-toolbar' },
              h('input', { className: 'eng-input', style: { flex: '1 1 220px' }, placeholder: '搜索标题 / 陈述 / 标签', value: query, onChange: (event) => setQuery(event.target.value) }),
              h('span', { className: 'eng-muted' }, '匹配 ' + filteredAtomics.length + ' 条')),
            filteredAtomics.length === 0
              ? h(Empty, null, atomics.length === 0 ? '还没有原子节点' : '没有匹配的原子')
              : h('div', { className: 'eng-gam-stack' }, filteredAtomics.slice(0, 100).map(atomicRow)),
            filteredAtomics.length > 100 ? h('div', { className: 'eng-muted' }, '只显示前 100 条，用搜索缩小范围。') : null),
          h('div', null,
            sectionHead('关系边（' + edges.length + '）', '角色分布来自 pointers；最多展示 50 条', GLOSSARY.pointer),
            h('div', { className: 'eng-gam-chips' },
              h('button', { type: 'button', className: 'eng-chip', 'data-on': roleFilter === 'all' ? 'true' : undefined, onClick: () => setRoleFilter('all') }, '全部 ' + edges.length),
              roles.map((role) => h('button', { key: role, type: 'button', className: 'eng-chip', 'data-on': roleFilter === role ? 'true' : undefined, onClick: () => setRoleFilter(role) }, gamRoleLabel(role) + ' ' + (roleCounts[role] || 0)))),
            visibleEdges.length === 0
              ? h(Empty, null, edges.length === 0 ? '还没有关系边' : '这个角色下没有边')
              : h('div', { className: 'eng-gam-stack' }, visibleEdges.slice(0, 50).map(edgeRow)),
            visibleEdges.length > 50 ? h('div', { className: 'eng-muted' }, '只显示前 50 条，用角色筛选缩小范围。') : null))
      }

      return h('div', { className: 'eng-graph-memory' },
        h('div', { className: 'eng-graph-memory-head' },
          h('div', { className: 'eng-gam-stack' },
            h('div', { className: 'eng-actions' },
              h('h2', { className: 'eng-section-title' }, '记忆图谱'),
              h(Badge, { tone: GAM_STATUS_TONES[status] || 'muted' }, GAM_STATUS_LABELS[status] || status)),
            h('div', { className: 'eng-muted' }, 'GAM 记忆图谱：主题 → 原子 → 关系边。')),
          h('div', { className: 'eng-gam-toolbar' },
            props.onGraph ? h(Button, { small: true, onClick: () => props.onGraph() }, '看关系图') : null,
            h(Button, { small: true, disabled: gam.loading, onClick: () => gam.reload() }, gam.loading ? '刷新中…' : '刷新'))),
        h('div', { className: 'eng-graph-memory-body eng-scroll' }, renderBody()))
    }

    function attrsNote(nodes, label) {
      const withTags = nodes.filter((node) => node && node.attributes && Array.isArray(node.attributes.tags) && node.attributes.tags.length > 0).length
      return withTags > 0 ? label + ' ' + nodes.length + ' 个 · 带标签 ' + withTags + ' 个' : label + ' ' + nodes.length + ' 个'
    }

    // 设置 → 内核参数：只读 GAM 状态卡（consolidation 开关只读展示）。
    function GamStatusCard() {
      const gam = useLoad(useCallback(() => request('/gam'), []))
      const data = gam.data || {}
      const counts = data.counts || {}
      const config = data.config || {}
      const pending = gam.loading && !gam.data
      const status = gam.error ? 'error' : pending ? 'loading' : (data.status || 'missing')
      const statusText = GAM_STATUS_LABELS[status] || status
      return h('div', { className: 'eng-card eng-detail' },
        h('h3', { className: 'eng-detail-title' }, '记忆图谱（GAM）状态'),
        h('div', { className: 'eng-muted', style: { marginBottom: 8 } }, '只读：写入开关与巩固流水线由插件配置控制。「沉淀候选」开关与 GAM 流水线共用 consolidation 键，已从可编辑项移除，避免误关生产流水线。'),
        gam.error
          ? h('div', { className: 'eng-bad-text' }, gam.error)
          : h('dl', { className: 'eng-kv' },
            h('dt', null, '图状态'), h('dd', null, statusText + (data.message ? '：' + data.message : '')),
            h('dt', null, '主题 / 原子'), h('dd', null, (counts.themes || 0) + ' / ' + (counts.atomics || 0)),
            h('dt', null, '关系边'), h('dd', null, String(counts.edges || 0)),
            h('dt', null, '记忆写入（gamStore）'), h('dd', null, gamStateText(config.gamStore)),
            h('dt', null, '巩固流水线（consolidation）'), h('dd', null, gamStateText(config.consolidation)),
            h('dt', null, '图目录'), h('dd', { className: 'eng-mono' }, data.root || '—'),
            h('dt', null, '采样时间'), h('dd', null, fmtTime(data.generatedAt))),
        h('div', { className: 'eng-actions' }, h(Button, { small: true, disabled: gam.loading, onClick: () => gam.reload() }, gam.loading ? '刷新中…' : '刷新状态')))
    }

    // 首页：记忆图谱计数块（独立请求 /gam，读不到就显示未建图，不阻塞首页）。
    function GamOverview(props) {
      props = props || {}
      const gam = useLoad(useCallback(() => request('/gam'), []))
      const data = gam.data || {}
      const counts = data.counts || {}
      const pending = gam.loading && !gam.data
      const status = gam.error ? 'error' : pending ? 'loading' : (data.status || 'missing')
      const hint = status === 'error'
        ? '记忆图谱读取失败：' + gam.error
        : status === 'missing'
          ? '记忆图谱还没建：开启巩固后，内核会把主题与原子写进图。'
          : status === 'corrupt'
            ? '图文件损坏：' + (data.message || '请检查 gam/graph/nodes.jsonl')
            : status === 'empty'
              ? '图已建，还没有主题或原子节点。'
              : '主题 → 原子 → 关系边；点「记忆图谱」看结构与边，点「图谱检索」看召回命中的会话记忆。'
      return h('div', { className: 'eng-card eng-section-card' },
        h('div', { className: 'eng-section-head' },
          h('h2', { className: 'eng-section-title' }, '记忆图谱'),
          h('span', { className: 'eng-muted' }, GAM_STATUS_LABELS[status] || status)),
        h('div', { className: 'eng-grid' },
          [['主题', counts.themes, '个'], ['原子', counts.atomics, '个'], ['关系边', counts.edges, '条']].map(([label, value, unit]) =>
            h('div', { key: label, className: 'eng-card eng-kpi' },
              h('span', { className: 'eng-kpi-label' }, label),
              h('span', { className: 'eng-kpi-value' }, String(value === undefined || value === null ? '—' : value), h('span', { className: 'eng-kpi-unit' }, unit))))),
        h('div', { className: 'eng-actions' },
          h(Button, { onClick: () => props.onGo && props.onGo('graph') }, '打开记忆图谱'),
          h(Button, { onClick: () => props.onGo && props.onGo('recall') }, '图谱检索')),
        h('div', { className: 'eng-muted eng-section-note' }, hint))
    }
    /**
     * 首页 = 工作台（GAM 口径）。三块，按「要不要我动手」排序：
     *   1 待我处理：到期复核 —— 不处理就会过期的记忆，排最前
     *   2 库况：记忆原子 / 技能 + 7 日调用曲线
     *   3 快捷动作：检索召回 / 沉淀技能（记忆由会话自动沉淀，首页不再有手工入口）
     */
    function Overview(props) {
      const due = useLoad(useCallback(() => request('/experiences?due=1&limit=200'), []))
      const settings = useLoad(useCallback(() => request('/settings'), []))
      const autoRecordState = (props.seedSettings && props.seedSettings.config && typeof props.seedSettings.config === 'object')
        ? props.seedSettings.config.autoRecord
        : (settings.data && settings.data.config ? settings.data.config.autoRecord : undefined)
      useRefreshEvent(useCallback(() => { due.reload(); settings.reload() }, [due.reload, settings.reload]))
      const state = props.state || {}
      const totals = state.totals || {}
      const usage = state.usage || {}
      const summary = state.skillSummary || {}
      const byDay = Array.isArray(usage.byDay) ? usage.byDay : []
      const dueRows = due.data && Array.isArray(due.data.rows) ? due.data.rows : []
      const kpis = [
        ['记忆原子', totals.visible, '条'],
        ['固化技能', totals.skills, '个'],
      ]
      const dueChanged = () => { due.reload(); if (typeof props.onChanged === 'function') props.onChanged() }
      return h('div', { className: 'eng-fill' },
        h('div', { className: 'eng-scroll eng-stack' },
          autoRecordState === false
            ? h('div', { className: 'eng-muted' }, '自动沉淀已关闭（手动关的）：回合收尾不会自动落记忆；要打开去「设置 → 内核参数」。')
            : null,
          h(GamOverview, { onGo: props.onGo }),

          // ---- 1 待我处理 ----
          h('div', { className: 'eng-section-head' },
            h('h2', { className: 'eng-section-title' }, '待我处理'),
            h('span', { className: 'eng-muted' }, dueRows.length === 0 ? '暂无待办' : `到期复核 ${dueRows.length}`)),
          h('div', { className: 'eng-cols eng-section' },
            h('div', { className: 'eng-card eng-section-card' },
              h('div', { className: 'eng-section-head' },
                h('h3', { className: 'eng-section-title' }, `到期复核（${dueRows.length}）`),
                h('span', { className: 'eng-muted' }, '确认仍有效会刷新复核时间')),
              due.error ? h(Banner, { bad: true }, due.error) : null,
              dueRows.length === 0
                ? h('div', { className: 'eng-muted' }, due.loading ? '读取中…' : '没有到期待复核的记忆')
                : h(ReviewDuePanel, { rows: dueRows, kind: '记忆', loading: due.loading, onChanged: dueChanged }))),

          // ---- 2 库况 ----
          h('div', { className: 'eng-section-head' },
            h('h2', { className: 'eng-section-title' }, '库况'),
            h('span', { className: 'eng-muted' }, `库大小 ${fmtBytes(state.bytes)}`)),
          h('div', { className: 'eng-grid' }, kpis.map(([label, value, unit]) => h('div', { key: label, className: 'eng-card eng-kpi' },
            h('span', { className: 'eng-kpi-label' }, label),
            h('span', { className: 'eng-kpi-value' }, h(Metric, { value }), h('span', { className: 'eng-kpi-unit' }, unit))))),
          h('div', { className: 'eng-cols eng-section' },
            h('div', { className: 'eng-card eng-section-card' },
              h('div', { className: 'eng-section-head' },
                h('h3', { className: 'eng-section-title' }, '最近 7 天调用'),
                h('span', { className: 'eng-muted' }, `合计 ${byDay.reduce((sum, point) => sum + (Number(point.count) || 0), 0)} 次`)),
              byDay.length === 0
                ? h(Empty, null, '暂无调用')
                : h(Sparkline, { points: byDay, label: '最近 7 天调用次数' }))),

          // ---- 3 快捷动作 ----
          h('div', { className: 'eng-card eng-section-card' },
            h('div', { className: 'eng-section-head' },
              h('h2', { className: 'eng-section-title' }, '快捷动作'),
              h('span', { className: 'eng-muted' }, `技能固化 ${summary.solid || 0} 个`)),
            h('div', { className: 'eng-actions' },
              h(Button, { kind: 'primary', onClick: () => props.onGo('recall') }, '检索召回'),
              h(Button, { onClick: () => props.onGo('skills') }, '沉淀技能')),
            h('div', { className: 'eng-muted eng-section-note' }, state.notice || '记忆由会话自动沉淀'))))
    }
    /**
     * 记忆层级预览（GAM 口径）：只读地展示 主题 → 原子 两级树，数据源 /gam。
     * 这里没有任何写入口：记忆由会话自动沉淀，本页只负责看。
     * 容器保持与 Console 的既有调用约定兼容：多余 props 一律忽略。
     */
    function Experiences(props) {
      return h(ExperienceHierarchy, props)
    }

    /** 层级预览主体：主题=卡片分组头（可折叠），原子=列表行。 */
    function ExperienceHierarchy(props) {
      const feed = useLoad(useCallback(() => request('/gam'), []))
      useRefreshEvent(feed.reload)
      const tree = useMemo(() => gamHierarchy(feed.data), [feed.data])
      const [collapsed, setCollapsed] = useState(() => new Set())
      const toggle = (id) => setCollapsed((previous) => {
        const next = new Set(previous)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
      const counts = feed.data && feed.data.counts ? feed.data.counts : null
      const status = feed.data && feed.data.status
      const emptyBody = h(Empty, null, '记忆由会话自动沉淀')
      let content = null
      if (feed.loading && !feed.data) content = h(Skeleton, { rows: 6 })
      else if (feed.error) content = h(ErrorState, { title: '记忆图谱读取失败', message: feed.error, onRetry: feed.reload })
      else if (status === 'corrupt') content = h(ErrorState, { title: '记忆图谱读坏', message: (feed.data && feed.data.message) || '图谱日志读坏，等下一次巩固重建后再看', onRetry: feed.reload })
      else if (status === 'missing') content = h(Empty, null, '记忆图谱还没有构建：', h('div', { className: 'eng-muted', style: { marginTop: 6 } }, '记忆由会话自动沉淀'))
      else if (status === 'empty' || !tree || tree.groups.length === 0) content = emptyBody
      else content = h('div', null, tree.groups.map((group) => h(ThemeSection, {
        key: group.id,
        group,
        collapsed: collapsed.has(group.id),
        onToggle: () => toggle(group.id),
      })))
      return h('div', { className: 'eng-fill' },
        tree && tree.storeError ? h(Banner, { bad: true }, '记忆图谱读取失败：' + (tree.storeError.message || '') + (tree.storeError.file ? '（' + tree.storeError.file + '）' : '')) : null,
        h('div', { className: 'eng-toolbar' },
          h('span', { className: 'eng-muted' }, counts ? `主题 ${counts.themes} · 原子 ${counts.atomics} · 关系边 ${counts.edges}` : '只读预览'),
          h('span', { className: 'eng-muted', style: { marginLeft: 'auto' } }, '只读 · 记忆由会话自动沉淀'),
          h(Button, { small: true, disabled: feed.loading, onClick: feed.reload }, feed.loading ? '刷新中…' : '刷新')),
        h('div', { className: 'eng-scroll' }, content))
    }

    /** 单个主题卡片：分组头（点按折叠/展开）+ 原子行列表。 */
    function ThemeSection(props) {
      const { group, collapsed, onToggle } = props
      const theme = group.theme
      const title = theme ? (theme.title || theme.statement || theme.nodeId) : '未归类'
      return h('div', { className: 'eng-card', style: { marginBottom: 10 } },
        h('button', {
          type: 'button',
          className: 'eng-row eng-row-button',
          'aria-expanded': collapsed ? 'false' : 'true',
          onClick: onToggle,
        },
          h('span', { className: 'eng-mono', style: { width: 16, textAlign: 'center', flexShrink: 0 } }, collapsed ? '▸' : '▾'),
          h('div', { className: 'eng-row-main' },
            h('div', { className: 'eng-row-intent' }, shortText(title, 48)),
            theme && theme.statement && theme.statement !== theme.title ? h('div', { className: 'eng-row-sub' }, shortText(theme.statement, 90)) : null),
          theme && theme.pinned ? h(Badge, { tone: 'warn' }, '置顶') : null,
          theme && ageDays(theme.updatedAt) < 14 ? h(Badge, { tone: 'ok' }, '近期') : null,
          h(Badge, { tone: 'muted' }, String(group.items.length)),
          h('span', { className: 'eng-muted' }, theme ? fmtTime(theme.updatedAt) : '')),
        collapsed ? null : (group.items.length === 0
          ? h('div', { className: 'eng-row', style: { paddingLeft: 24 } }, h('span', { className: 'eng-muted' }, '这个主题下还没有原子'))
          : h('div', { className: 'eng-list' }, group.items.map((atomic) => h(AtomicRow, { key: atomic.nodeId, atomic })))))
    }

    /** 原子行：标题 + 原话节选 + 更新时间 + 置顶/近期徽标。只读，不可选中。 */
    function AtomicRow(props) {
      const atomic = props.atomic
      const attrs = atomic.attributes || {}
      const title = atomic.title || atomic.statement || atomic.nodeId
      const badges = [
        atomic.pinned ? h(Badge, { key: 'pin', tone: 'warn' }, '置顶') : null,
        ageDays(atomic.updatedAt) < 14 ? h(Badge, { key: 'recent', tone: 'ok' }, '近期') : null,
      ].filter((node) => node !== null)
      return h('div', { className: 'eng-row', style: { paddingLeft: 24 } },
        h('div', { className: 'eng-row-main' },
          h('div', { className: 'eng-row-intent' }, shortText(title, 60)),
          atomic.statement && atomic.statement !== title ? h('div', { className: 'eng-row-sub' }, shortText(atomic.statement, 110)) : null,
          attrs.sessionId ? h('div', { className: 'eng-row-sub' }, h('span', { className: 'eng-mono' }, String(attrs.sessionId).slice(0, 8))) : null),
        badges,
        h('span', { className: 'eng-muted' }, fmtTime(atomic.updatedAt)))
    }

    /**
     * /gam 投影成 主题 → 原子 两级树。口径与关系星图（70-graph）一致：
     * 主题归属看 edges 里 role='theme' 且已解析的 node→node 边；
     * 挂不进任何主题的原子落「未归类」。这里内联同口径的小工具，不引星图内部函数。
     */
    function gamHierarchy(raw) {
      if (!raw || raw.status !== 'ok') return null
      const themes = Array.isArray(raw.themes) ? raw.themes : []
      const atomics = Array.isArray(raw.atomics) ? raw.atomics : []
      const edges = Array.isArray(raw.edges) ? raw.edges : []
      const parentOf = new Map()
      for (const edge of edges) {
        if (edge.role !== 'theme' || !edge.resolved) continue
        if (edge.from && edge.to && edge.to.kind === 'node') parentOf.set(edge.to.id, edge.from)
      }
      const children = new Map(themes.map((theme) => [theme.nodeId, []]))
      const unassigned = []
      for (const atomic of atomics) {
        const parent = parentOf.get(atomic.nodeId)
        if (parent && children.has(parent)) children.get(parent).push(atomic)
        else unassigned.push(atomic)
      }
      const groups = themes.map((theme) => ({ id: theme.nodeId, theme, items: children.get(theme.nodeId) || [] }))
      if (unassigned.length > 0) groups.push({ id: '__unassigned__', theme: null, items: unassigned })
      return { groups, storeError: raw.storeError || null }
    }

    // 与关系星图同口径的文本/时间小工具：解析不了的时间记为远古，超长文本截断加省略号。
    function ageDays(stamp) {
      const ms = Date.parse(String(stamp || ''))
      return Number.isFinite(ms) ? Math.max(0, (Date.now() - ms) / 86400000) : 9999
    }

    function shortText(value, max) {
      const text = String(value || '')
      return text.length > max ? text.slice(0, max - 1) + '…' : text
    }

    /**
     * 详情面板随层级预览一并退场：层级预览是纯只读，没有行内写操作面板。
     * 保留空壳只为兼容 95-entry 的对外导出名；真正展示由记忆层级预览承担。
     */
    function DetailPane() {
      return null
    }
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

    /**
     * 本文件只保留标签面板（Tags），供设置页「分类与标签」复用。
     * 原管理台面已随 GAM 口径收编退场：记忆按 主题 → 原子 组织，
     * 管理动作不再走界面（engram_* 工具仍可用）。
     */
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
        h('div', { className: 'eng-muted', style: { marginBottom: 10 } }, '标签分级只用于展示与检索排序；对象面已退出标签体系（另有他用）。共 ' + total + ' 条可见记忆。'),
        data.loading && !hasAny ? h(Skeleton, { rows: 5 }) : null,
        !data.loading && !hasAny ? h(Empty, null, '还没有可统计的标签') : null,
        ['direction', 'topic', 'quality'].map(facetOf))
    }
    function Usage() {
      const usage = useLoad(useCallback(() => request('/usage?limit=200'), []))
      const summary = useLoad(useCallback(() => request('/usage-summary'), []))
      // B-04：被动召回到底注入了什么、为什么跳过，单独一个只读摘要（服务端 /effect）。
      const effect = useLoad(useCallback(() => request('/effect'), []))
      useRefreshEvent(useCallback(() => { usage.reload(); summary.reload(); effect.reload() }, [usage.reload, summary.reload, effect.reload]))
      const [openRow, setOpenRow] = useState(-1)
      const [tool, setTool] = useState('')
      const rows = usage.data ? usage.data.rows || [] : []
      const stat = summary.data || { calls: 0, chars: 0, avgChars: 0, withChars: 0, byTool: {} }
      const byTool = stat.byTool || {}
      const toolRows = Object.entries(byTool).sort((left, right) => (Number(right[1]) || 0) - (Number(left[1]) || 0))
      const toolMax = Math.max(1, ...toolRows.map(([, count]) => Number(count) || 0))
      const byDay = (() => {
        const dayKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
        const map = new Map()
        const now = new Date()
        for (let back = 6; back >= 0; back -= 1) {
          const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back)
          map.set(dayKey(date), { date: dayKey(date), count: 0, chars: 0 })
        }
        for (const row of rows) {
          const at = new Date(String(row.at || ''))
          if (Number.isNaN(at.getTime())) continue
          const bucket = map.get(dayKey(at))
          if (bucket === undefined) continue
          bucket.count += 1
          bucket.chars += Number(row.chars) || 0
        }
        return [...map.values()]
      })()
      const visibleRows = tool === '' ? rows : rows.filter((row) => row.tool === tool)
      // 技能命中三态（0.21.0 P2）：内核在 usage 行写 reused=first/reuse/regive，
      // 这里只负责翻译成人话；未知值原样露出，不静默吞掉（排障时比「—」有用）。
      const reuseLabel = (value) => {
        const key = String(value === undefined || value === null ? '' : value).trim()
        if (key === 'first') return '首给'
        if (key === 'reuse') return '复用'
        if (key === 'regive') return '重给'
        return key === '' ? '—' : key
      }
      const reuseCount = rows.filter((row) => String(row.reused || '') === 'reuse').length
      const regiveCount = rows.filter((row) => String(row.reused || '') === 'regive').length
      const error = usage.error || summary.error
      const passive = effect.data || { total: 0, injected: 0, shadowOnly: 0, injectedItems: 0, injectRate: 0, skipped: {}, avgChars: 0, maxScore: 0, medScore: 0, lastAt: '', top: [] }
      const skipRows = Object.entries(passive.skipped || {}).sort((left, right) => (Number(right[1]) || 0) - (Number(left[1]) || 0))
      const effectCard = h('div', { className: 'eng-card eng-section' },
        h('div', { className: 'eng-section-head' },
          h('h3', { className: 'eng-section-title' }, '被动召回生效'),
          h('span', { className: 'eng-muted' }, passive.lastAt ? `最近注入 ${fmtTime(passive.lastAt)}` : '还没有注入条目')),
        effect.error
          ? h('div', { className: 'eng-muted' }, '读不到生效数据（服务端尚未支持，重启 DSH 后可用）：' + effect.error)
          : passive.total === 0
            ? h(Empty, null, '还没有被动召回判定：确认插件已加载，或到设置页把「被动召回」打开')
            : h('div', null,
              h('div', { className: 'eng-grid' }, [
                ['注入次数', passive.injected, '次', '真正插进上下文的轮次数'],
                ['判定次数', passive.total, '次', '每轮都判定一次；shadow 只记账不注入'],
                ['注入率', `${Math.round(passive.injectRate * 100)}%`, '', '注入次数 ÷ 判定次数；过低说明召回命中不足'],
                ['注入条数', passive.injectedItems, '条', '所有注入轮次的条数之和'],
                ['平均字符', passive.avgChars, '字', '每次注入的正文长度，上限 600'],
                ['最高分', passive.maxScore, '', '候选相似度最高分；门槛默认 0.20'],
              ].map(([label, value, unit, tip]) => h('div', { key: label, className: 'eng-card eng-kpi', title: tip || undefined },
                h('span', { className: 'eng-kpi-label' }, label),
                h('span', { className: 'eng-kpi-value' }, h(Metric, { value }), h('span', { className: 'eng-kpi-unit' }, unit))))),
              skipRows.length === 0 ? null : h('div', { className: 'eng-muted', style: { marginTop: 8 } },
                '跳过原因：' + skipRows.map(([name, count]) => `${name} ${count}`).join(' · ')),
              (passive.top || []).length === 0 ? null : h('div', { style: { marginTop: 10 } },
                h('div', { className: 'eng-muted', style: { marginBottom: 4 } }, '被注入最多的条目'),
                passive.top.slice(0, 5).map((item) => h('div', { key: item.id, className: 'eng-dist-row' },
                  h('span', { className: 'eng-mono', title: item.lastQuery || item.id }, item.id),
                  h('span', { className: 'eng-muted', style: { flex: 1, marginLeft: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.lastQuery || '—'),
                  h('span', { className: 'eng-mono' }, `${item.count} 次`))))))
      const kpis = [
        ['调用次数', stat.calls, '次'],
        ['回执字符', stat.chars, ''],
        ['平均每次', stat.avgChars, '字'],
        ['有字符统计', `${stat.withChars || 0}/${stat.calls || 0}`, ''],
        // 这两格只能按本页拉到的那批行数数（usage 行自带 reused），所以标题里写明口径。
        ['复用命中', reuseCount, '次', '本页最近 200 条里 reused=reuse 的次数：同一技能本会话给过全文且仍在可见上下文，只回短回执'],
        ['重给全文', regiveCount, '次', '本页最近 200 条里 reused=regive 的次数：上次给的正文已被压缩遮掉，本次重发全文'],
      ]
      return h('div', { className: 'eng-fill' },
        error ? h(Banner, { bad: true }, error) : null,
        effectCard,
        h('div', { className: 'eng-grid' }, kpis.map(([label, value, unit, tip]) => h('div', { key: label, className: 'eng-card eng-kpi', title: tip || undefined },
          h('span', { className: 'eng-kpi-label' }, label),
          h('span', { className: 'eng-kpi-value' }, h(Metric, { value }), h('span', { className: 'eng-kpi-unit' }, unit))))),
        h('div', { className: 'eng-cols eng-section' },
          h('div', { className: 'eng-card eng-section-card' },
            h('div', { className: 'eng-section-head' }, h('h3', { className: 'eng-section-title' }, '最近 7 天调用'), h('span', { className: 'eng-muted' }, `最近 ${stat.calls || 0} 次`)),
            h(Sparkline, { points: byDay, label: '最近 7 天调用次数' })),
          h('div', { className: 'eng-card eng-section-card' },
            h('div', { className: 'eng-section-head' }, h('h3', { className: 'eng-section-title' }, '按工具分布')),
            toolRows.length === 0 ? h(Empty, null, '暂无调用') : h('div', { className: 'eng-dist' }, toolRows.map(([name, count]) => h('div', { key: name, className: 'eng-dist-row' },
              h('span', { className: 'eng-row-intent', title: name }, name),
              h('div', { className: 'eng-dist-track' }, h('div', { className: 'eng-dist-fill', style: { width: `${Math.round(((Number(count) || 0) / toolMax) * 100)}%` } })),
              h('span', { className: 'eng-mono', style: { textAlign: 'right' } }, String(count))))))),
        h('div', { className: 'eng-card eng-scroll eng-section' },
          h('div', { className: 'eng-toolbar', style: { padding: 'var(--eng-s-3)' } },
            h('select', { className: 'eng-select', style: { width: 160 }, value: tool, onChange: (event) => { setTool(event.target.value); setOpenRow(-1) } },
              h('option', { value: '' }, '全部工具'),
              toolRows.map(([name]) => h('option', { key: name, value: name }, name))),
            h('span', { className: 'eng-muted' }, `${visibleRows.length} 条`)),
          visibleRows.length === 0
            ? (usage.loading ? h(Skeleton, { rows: 6 }) : usage.error ? h(ErrorState, { message: usage.error, onRetry: usage.reload }) : h(Empty, null, '还没有调用条目'))
            : h('table', { className: 'eng-table' },
              h('thead', null, h('tr', null, h('th', null, '时间'), h('th', null, '工具'), h('th', null, '意图'), h('th', null, '命中'), h('th', null, '字符'), h('th', null, '状态'))),
              h('tbody', null, visibleRows.map((row, index) => [
                  h('tr', { key: `r${index}`, tabIndex: 0, style: { cursor: 'pointer' }, onClick: () => setOpenRow(openRow === index ? -1 : index), onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpenRow(openRow === index ? -1 : index) } } },
                  h('td', { className: 'eng-mono' }, fmtTime(row.at)),
                  h('td', null, row.tool || '—'),
                  h('td', null, row.intent || row.action || '—'),
                  h('td', { className: 'eng-mono' }, reuseLabel(row.reused)),
                  h('td', { className: 'eng-mono' }, row.chars === undefined || row.chars === null ? '—' : String(row.chars)),
                  h('td', null, row.feedback || (row.ok === false ? '失败' : 'ok'))),
                openRow === index ? h('tr', { key: `d${index}` },
                  h('td', { colSpan: 6, className: 'eng-muted', style: { padding: '8px 12px', fontSize: 11 } },
                    `op=${row.op || '—'} · limit=${row.limit === null || row.limit === undefined ? '—' : row.limit}`
                    + ` · routeScore=${row.routeScore === null || row.routeScore === undefined ? '—' : fmtNumber(row.routeScore)}`
                    + ` · ids=${Array.isArray(row.ids) && row.ids.length > 0 ? row.ids.join(', ') : '—'}`
                    + ` · skill=${row.skill || '—'}`
                    + ` · bodyHash=${row.bodyHash || '—'}`
                    + (row.error ? ` · 错误：${row.error}` : ''))) : null])))))
    }
    /**
     * 颜色换算缓存（0.47 性能：每帧几百次 withAlpha/lightenColor，正则解析一遍太浪费）。
     * 纯函数输出按「源色 + 参数」记忆，颜色串来自调色板，键空间很小。
     */
    const colorMemo = new Map()
    const memoColor = (key, build) => {
      const hit = colorMemo.get(key)
      if (hit !== undefined) return hit
      const value = build()
      if (colorMemo.size >= 512) colorMemo.clear()
      colorMemo.set(key, value)
      return value
    }
    function lightenColor(color, amount = 0.55) {
      const text = String(color || '').trim()
      return memoColor('L|' + text + '|' + amount, () => {
        let r = 0
        let g = 0
        let b = 0
        let a = 1
        const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
        const rgb = text.match(/^rgba?\(([^)]+)\)$/i)
        if (hex) {
          const value = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
          r = parseInt(value.slice(0, 2), 16)
          g = parseInt(value.slice(2, 4), 16)
          b = parseInt(value.slice(4, 6), 16)
        } else if (rgb) {
          const parts = rgb[1].split(/[\s,\/]+/).filter(Boolean)
          r = Number(parts[0]) || 0
          g = Number(parts[1]) || 0
          b = Number(parts[2]) || 0
          a = parts[3] === undefined ? 1 : Number(parts[3])
        } else {
          return color
        }
        const mix = (channel) => Math.round(channel + (255 - channel) * amount)
        return `rgba(${mix(r)}, ${mix(g)}, ${mix(b)}, ${a})`
      })
    }

    /** 给任意颜色套一个 alpha（hex / rgb / rgba 都吃），用于「中心亮 → 边缘透明」的发光渐变。 */
    function withAlpha(color, alpha) {
      const text = String(color || '').trim()
      const value = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1))
      return memoColor('A|' + text + '|' + value, () => {
        const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/iu)
        if (hex) {
          const full = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
          return `rgba(${parseInt(full.slice(0, 2), 16)}, ${parseInt(full.slice(2, 4), 16)}, ${parseInt(full.slice(4, 6), 16)}, ${value})`
        }
        const rgb = text.match(/^rgba?\(([^)]+)\)$/iu)
        if (rgb) {
          const parts = rgb[1].split(/[\s,\/]+/u).filter(Boolean)
          return `rgba(${Math.round(Number(parts[0]) || 0)}, ${Math.round(Number(parts[1]) || 0)}, ${Math.round(Number(parts[2]) || 0)}, ${value})`
        }
        return `rgba(128, 128, 128, ${value})`
      })
    }

    /** 颜色 → {r,g,b}（hex / rgb / rgba）；解析不了返回 null。 */
    function parseRgbColor(color) {
      const text = String(color || '').trim()
      const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/iu)
      if (hex) {
        const full = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
        return { r: parseInt(full.slice(0, 2), 16), g: parseInt(full.slice(2, 4), 16), b: parseInt(full.slice(4, 6), 16) }
      }
      const rgb = text.match(/^rgba?\(([^)]+)\)$/iu)
      if (rgb) {
        const parts = rgb[1].split(/[\s,\/]+/u).filter(Boolean)
        return { r: Math.round(Number(parts[0]) || 0), g: Math.round(Number(parts[1]) || 0), b: Math.round(Number(parts[2]) || 0) }
      }
      return null
    }

    function rgbToHsl(rgb) {
      const r = rgb.r / 255
      const g = rgb.g / 255
      const b = rgb.b / 255
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      const l = (max + min) / 2
      if (max === min) return { h: 0, s: 0, l }
      const delta = max - min
      const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min)
      let h
      if (max === r) h = ((g - b) / delta + (g < b ? 6 : 0)) / 6
      else if (max === g) h = ((b - r) / delta + 2) / 6
      else h = ((r - g) / delta + 4) / 6
      return { h, s, l }
    }

    function hslToHex(h, s, l) {
      const hue = ((h % 1) + 1) % 1
      const channel = (p, q, t) => {
        let value = t
        if (value < 0) value += 1
        if (value > 1) value -= 1
        if (value < 1 / 6) return p + (q - p) * 6 * value
        if (value < 1 / 2) return q
        if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6
        return p
      }
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s
      const p = 2 * l - q
      const r = Math.round(channel(p, q, hue + 1 / 3) * 255)
      const g = Math.round(channel(p, q, hue) * 255)
      const b = Math.round(channel(p, q, hue - 1 / 3) * 255)
      return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`
    }

    /** 颜色饱和度（0~1）；读不到颜色按 0 处理。 */
    function colorSaturation(color) {
      const rgb = parseRgbColor(color)
      if (rgb === null) return 0
      return rgbToHsl(rgb).s
    }

    /**
     * 把主题里的颜色变成能画的节点色：保色相，把饱和度提上来、亮度压进可读区间。
     * 主题背景渐变多是接近纯白的粉/薰衣草（#fff8fc 这种），直接压暗就变灰——
     * 之前「切到跟随主题后整张图发灰」就是这一步只做了明暗、没补饱和度。
     */
    function vividColor(color, dark) {
      const rgb = parseRgbColor(color) || { r: 128, g: 128, b: 128 }
      const hsl = rgbToHsl(rgb)
      // 保色相；饱和度抬到能分辨的下限、但不拉到荧光（昔涟这种柔和主题要留点灰调）
      const saturation = dark
        ? Math.min(0.86, Math.max(hsl.s, 0.58))
        : Math.min(0.8, Math.max(hsl.s, 0.55))
      const lightness = dark
        ? Math.min(0.74, Math.max(hsl.l, 0.62))
        : Math.min(0.62, Math.max(hsl.l, 0.5))
      return hslToHex(hsl.h, saturation, lightness)
    }

    // 「蓝紫星辰」= dsh-codex-effort-slider 那条推理能量滑条的渐变：
    // #4d93f8 蓝 → #6d28d9 深紫 → #9333ea 紫 → #c084fc 淡紫（滑条实色为 #3b1178→#c084fc，
    // 两端取更亮的一档，保证图上节点在浅色/深色主题都看得清）。
    const CODEX_STAR_STOPS = [
      { node: '#6d28d9', nodeLight: '#a78bfa', node2: '#4d93f8', edge: '#7c3aed', highlight: '#c084fc', glow: '#9333ea', dust: '#c4b5fd' },
      { node: '#4d93f8', nodeLight: '#93c5fd', node2: '#9333ea', edge: '#6d28d9', highlight: '#c084fc', glow: '#6d28d9', dust: '#bfdbfe' },
    ]

    const GRAPH_NODE_CAP = 1200
    const GRAPH_PALETTES = {
      dsh: {},
      codex: { bg: '#050418', bgInner: '#0d0b26', node: CODEX_STAR_STOPS[0].node, node2: CODEX_STAR_STOPS[0].node2, edge: CODEX_STAR_STOPS[0].edge, highlight: CODEX_STAR_STOPS[0].highlight, warn: '#c084fc', ok: '#7aaaff', bad: '#f472b6', glow: CODEX_STAR_STOPS[0].glow, dust: CODEX_STAR_STOPS[0].dust, bloom: 20, dark: true },
      universe: { bg: '#02070d', bgInner: '#061a26', node: '#7df9ff', node2: '#4da3ff', edge: '#2ec5ff', highlight: '#eaffff', warn: '#ffd166', ok: '#7dffd4', bad: '#ff4f9a', glow: '#00e5ff', dust: '#bff8ff', bloom: 22, dark: true },
      cosmos: { bg: '#000714', bgInner: '#07142f', node: '#88def6', node2: '#cc32b2', edge: '#2f2ce0', highlight: '#e9f3ff', warn: '#ffd166', ok: '#7dffd4', bad: '#ff4f9a', glow: '#7a3cff', dust: '#cfe0ff', bloom: 22, dark: true },
      cyberpunk: { bg: '#020308', bgInner: '#071023', node: '#00f0ff', node2: '#ff2bd6', edge: '#7b2cff', highlight: '#ff2bd6', warn: '#ffd166', ok: '#39ff88', bad: '#ff3b5c', glow: '#ff2bd6', dust: '#8fe9ff', bloom: 22 },
      aurora: { bg: '#010208', bgInner: '#06101a', node: '#7dffd4', node2: '#b892ff', edge: '#7cc7ff', highlight: '#c9b6ff', warn: '#ffe3a3', glow: '#9dffdf', dust: '#bfffe9', bloom: 18 },
      blackgold: { bg: '#060504', bgInner: '#141006', node: '#ffcc66', node2: '#ff9f2e', edge: '#b9852f', highlight: '#ffe3a3', warn: '#ffcf7a', glow: '#ffb84d', dust: '#ffe3a3', bloom: 16 },
      steampunk: { bg: '#0a0604', bgInner: '#1a0f08', node: '#d9a441', node2: '#b85c2a', edge: '#8a4b22', highlight: '#ffb35c', warn: '#e8c07a', glow: '#ffb35c', dust: '#e0b07a', bloom: 14 },
      qingmo: { bg: '#060909', bgInner: '#0c1614', node: '#8fd6c9', node2: '#c85a4a', edge: '#5f9e93', highlight: '#c85a4a', warn: '#d9c7a7', glow: '#a7e8dd', dust: '#cfe8e0', bloom: 12 },
      minimal: { bg: '#020305', bgInner: '#0a1017', node: '#bfe9ff', node2: '#9fb3c8', edge: '#5c7c99', highlight: '#dff4ff', warn: '#d5dee8', glow: '#a8d8ff', dust: '#9fb3c8', bloom: 6 },
      lava: { bg: '#080302', bgInner: '#1c0805', node: '#ff7a18', node2: '#ff2d2d', edge: '#8a2b12', highlight: '#ffc27a', warn: '#ffb347', glow: '#ff9a3c', dust: '#ffc27a', bloom: 24, ringFill: 'rgba(8,3,2,.55)' },
    }

    /**
     * 十字星芒：给大一点的节点加两长两短的细光线，读起来才像「恒星」而不是一团晕。
     * 线宽和透明度都随半径走，缩远了自动看不见，不会糊成一片。
     */
    function drawStarFlare(ctx, length, color, alpha) {
      if (!(length > 2.4)) return
      ctx.save()
      ctx.strokeStyle = withAlpha(color, alpha)
      ctx.lineCap = 'round'
      ctx.lineWidth = Math.max(0.5, Math.min(1.4, length * 0.045))
      ctx.beginPath()
      ctx.moveTo(-length, 0)
      ctx.lineTo(length, 0)
      ctx.moveTo(0, -length)
      ctx.lineTo(0, length)
      ctx.stroke()
      ctx.globalAlpha *= 0.6
      ctx.lineWidth = Math.max(0.4, Math.min(1, length * 0.03))
      const diagonal = length * 0.62
      ctx.beginPath()
      ctx.moveTo(-diagonal * 0.7, -diagonal * 0.7)
      ctx.lineTo(diagonal * 0.7, diagonal * 0.7)
      ctx.moveTo(diagonal * 0.7, -diagonal * 0.7)
      ctx.lineTo(-diagonal * 0.7, diagonal * 0.7)
      ctx.stroke()
      ctx.restore()
    }

    /** 恒星芒：8 条长短交替的射线，慢慢转，给中心主星一点“恒星”感。 */
    function drawStarRays(ctx, length, color, alpha, phase) {
      if (!(length > 3)) return
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      ctx.strokeStyle = withAlpha(color, alpha)
      ctx.lineCap = 'round'
      ctx.lineWidth = Math.max(0.7, Math.min(1.6, length * 0.018))
      for (let index = 0; index < 8; index += 1) {
        const angle = phase + (Math.PI / 4) * index
        const inner = length * 0.16
        const outer = index % 2 === 0 ? length : length * 0.62
        ctx.beginPath()
        ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner)
        ctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer)
        ctx.stroke()
      }
      ctx.restore()
    }

    /** 两根屏幕固定（billboard）的光晕条：有自己的慢旋转 + 呼吸式闪烁/伸缩。 */
    function drawCameraSunBars(ctx, radius, color, time = 0) {
      if (!(radius > 3)) return
      const spin = time * 0.06
      const breathe = 0.86 + 0.14 * Math.sin(time * 0.7)
      const bars = [[-0.16, 5.6, 0.5], [0.92, 4.0, 0.34]]
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      ctx.lineCap = 'round'
      for (let index = 0; index < bars.length; index += 1) {
        const [baseAngle, lengthScale, alpha] = bars[index]
        const angle = baseAngle + spin + index * 0.18
        const ux = Math.cos(angle)
        const uy = Math.sin(angle)
        const flicker = 0.82 + 0.18 * Math.sin(time * 0.9 + index * 1.7)
        const half = radius * lengthScale * (0.92 + 0.08 * Math.sin(time * 0.55 + index * 2.1))
        const xA = -ux * half
        const yA = -uy * half
        const xB = ux * half
        const yB = uy * half
        const gradient = ctx.createLinearGradient(xA, yA, xB, yB)
        gradient.addColorStop(0, withAlpha(color, 0))
        gradient.addColorStop(0.5, withAlpha(color, alpha * flicker * breathe))
        gradient.addColorStop(1, withAlpha(color, 0))
        ctx.strokeStyle = gradient
        ctx.globalAlpha = 0.4
        ctx.lineWidth = Math.max(1.6, radius * 0.72 * breathe)
        ctx.beginPath()
        ctx.moveTo(xA, yA)
        ctx.lineTo(xB, yB)
        ctx.stroke()
        ctx.globalAlpha = 0.85
        ctx.lineWidth = Math.max(0.8, radius * 0.22 * breathe)
        ctx.beginPath()
        ctx.moveTo(xA, yA)
        ctx.lineTo(xB, yB)
        ctx.stroke()
      }
      ctx.restore()
    }

    /** 5 种正多面体：线框 + 半透明面；顶点已归一到单位球。 */
    function buildGraphSolids() {
      const norm = (v) => { const len = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / len, v[1] / len, v[2] / len] }
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
      const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
      const edgesOf = (vertices, faces) => {
        const set = new Set()
        for (const face of faces) {
          for (let i = 0; i < face.length; i += 1) {
            const a = face[i]
            const b = face[(i + 1) % face.length]
            set.add(a < b ? a + ':' + b : b + ':' + a)
          }
        }
        return [...set].map((key) => key.split(':').map(Number))
      }
      const tetra = {
        vertices: [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map(norm),
        faces: [[0, 1, 2], [0, 3, 1], [0, 2, 3], [1, 3, 2]],
      }
      tetra.edges = edgesOf(tetra.vertices, tetra.faces)
      const cube = {
        vertices: [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]].map(norm),
        faces: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
      }
      cube.edges = edgesOf(cube.vertices, cube.faces)
      const octa = {
        vertices: [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(norm),
        faces: [[0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4], [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5]],
      }
      octa.edges = edgesOf(octa.vertices, octa.faces)
      const t = (1 + Math.sqrt(5)) / 2
      const raw = []
      for (const a of [1, -1]) for (const b of [1, -1]) {
        raw.push([0, a, b * t], [a, b * t, 0], [b * t, 0, a])
      }
      const icoVertices = raw.map(norm)
      const icoFaces = []
      const edgeSet = new Set()
      for (let i = 0; i < raw.length; i += 1) for (let j = i + 1; j < raw.length; j += 1) {
        if (Math.abs(Math.hypot(raw[i][0] - raw[j][0], raw[i][1] - raw[j][1], raw[i][2] - raw[j][2]) - 2) < 0.01) edgeSet.add(i + ':' + j)
      }
      for (let i = 0; i < raw.length; i += 1) for (let j = i + 1; j < raw.length; j += 1) for (let k = j + 1; k < raw.length; k += 1) {
        if (edgeSet.has(i + ':' + j) && edgeSet.has(i + ':' + k) && edgeSet.has(j + ':' + k)) icoFaces.push([i, j, k])
      }
      const icosa = { vertices: icoVertices, faces: icoFaces }
      icosa.edges = edgesOf(icoVertices, icoFaces)
      const dual = icoFaces.map((face) => norm(face.reduce((sum, index) => [sum[0] + icoVertices[index][0] / 3, sum[1] + icoVertices[index][1] / 3, sum[2] + icoVertices[index][2] / 3], [0, 0, 0])))
      const around = icoVertices.map((vertex, index) => icoFaces.map((face, fi) => (face.includes(index) ? fi : -1)).filter((fi) => fi >= 0))
      const dodecaFaces = around.map((faceIndexes, vertexIndex) => {
        const n = norm(icoVertices[vertexIndex])
        const ref = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
        const u = norm(cross(n, ref))
        const w = cross(n, u)
        return faceIndexes.slice().sort((a, b) => {
          const pa = dual[a]
          const pb = dual[b]
          return Math.atan2(dot(pa, w), dot(pa, u)) - Math.atan2(dot(pb, w), dot(pb, u))
        })
      })
      const dodeca = { vertices: dual, faces: dodecaFaces }
      dodeca.edges = edgesOf(dual, dodecaFaces)
      return { tetra, cube, octa, dodeca, icosa }
    }
    const GRAPH_SOLIDS = buildGraphSolids()
    const GRAPH_SOLID_FOR_KIND = { root: 'icosa', family: 'dodeca', suite: 'cube', skill: 'tetra' }
    const GRAPH_SUN_DEFAULT = { hot: '#ffffff', glow: '#ffffff', ray: '#ffffff', core: '#ffffff' }
    const GRAPH_SUN_UNIVERSE = { hot: '#dbe7ff', glow: '#7a6bff', ray: '#eaf1ff', core: '#ffffff' }
    const GRAPH_SUN_COSMOS = { hot: '#e6f0ff', glow: '#5d8dff', ray: '#eef6ff', core: '#ffffff' }
    const GRAPH_SUN = GRAPH_SUN_DEFAULT
    const GRAPH_SUN_BAR = '#fff2c6'
    const GRAPH_POLY_BUDGET = 80
    const STAR_CORE_BOOST = 1.5
    /** 主技能=没有父级的顶层技能，用正八面体；子技能仍是正四面体。 */
    const graphSolidForNode = (node) => (node && node.kind === 'skill' && (!node.parent || node.depth === 0) ? GRAPH_SOLIDS.octa : GRAPH_SOLIDS[GRAPH_SOLID_FOR_KIND[node.kind]])

    /**
     * 多面体的面/棱样式只跟「颜色 + 两个 alpha 档」有关，每帧却要拼 8 条 rgba 串（profile 里最贵的一段）。
     * 按颜色记忆化，键空间 = 调色板颜色数 × 3 档，命中时只做一次 Map.get。
     */
    const POLY_STYLE_LIMIT = 512
    const polyStyleCache = new Map()
    const polyStyleFor = (color, faceAlpha, edgeAlpha) => {
      const key = color + '|' + faceAlpha + '|' + edgeAlpha
      const hit = polyStyleCache.get(key)
      if (hit !== undefined) return hit
      const light = lightenColor(color, 0.55)
      const bands = Array.from({ length: 6 }, (_, band) => {
        const depth = (band + 0.5) / 6
        return withAlpha(light, Math.min(1, (0.22 + 0.74 * Math.pow(depth, 1.15)) * edgeAlpha))
      })
      const style = { face: withAlpha(color, faceAlpha), glow: withAlpha(color, 0.10), bands }
      if (polyStyleCache.size >= POLY_STYLE_LIMIT) polyStyleCache.clear()
      polyStyleCache.set(key, style)
      return style
    }

    /** 发光线框正多面体：面半透明、棱线带 shadowBlur，按 spine 自旋。 */
    function drawPolyhedron(ctx, radius, color, solid, spin, options = {}) {
      if (!solid || radius <= 0.4) return
      const style = polyStyleFor(
        color,
        options.faceAlpha === undefined ? 0.36 : options.faceAlpha,
        options.edgeAlpha === undefined ? 0.95 : options.edgeAlpha,
      )
      const cosY = Math.cos(spin)
      const sinY = Math.sin(spin)
      const cosX = Math.cos(spin * 0.63)
      const sinX = Math.sin(spin * 0.63)
      // 每帧 14 个主题 × 数十个顶点/面，逐帧 map/filter 会制造大量短命对象。
      // 投影数组只跟 solid 有关，挂到 solid 上复用；每帧只改写数值、不重新分配。
      const scratch = solid.__scratch || (solid.__scratch = {
        points: solid.vertices.map(() => ({ x: 0, y: 0, z: 0 })),
        edgeInfo: solid.edges.map(([a, b]) => ({ a, b, depth: 0 })),
        faceDepth: solid.faces.map((face) => ({ face, z: 0 })),
        frontFaces: [],
        buckets: Array.from({ length: 6 }, () => []),
      })
      const points = scratch.points
      for (let index = 0; index < solid.vertices.length; index += 1) {
        const vertex = solid.vertices[index]
        const x = vertex[0] * cosY + vertex[2] * sinY
        const z = -vertex[0] * sinY + vertex[2] * cosY
        const y = vertex[1]
        const point = points[index]
        point.x = x * radius
        point.y = (y * cosX - z * sinX) * radius
        point.z = y * sinX + z * cosX
      }
      const edgeInfo = scratch.edgeInfo
      for (let index = 0; index < solid.edges.length; index += 1) {
        const edge = solid.edges[index]
        const info = edgeInfo[index]
        info.a = edge[0]
        info.b = edge[1]
        info.depth = (points[edge[0]].z + points[edge[1]].z) / 2
      }
      const faceDepth = scratch.faceDepth
      for (let index = 0; index < solid.faces.length; index += 1) {
        const face = solid.faces[index]
        let sum = 0
        for (let order = 0; order < face.length; order += 1) sum += points[face[order]].z
        const info = faceDepth[index]
        info.face = face
        info.z = sum / face.length
      }
      const frontFaces = scratch.frontFaces
      frontFaces.length = 0
      for (const face of faceDepth) if (face.z >= 0) frontFaces.push(face)
      const baseWidth = Math.max(0.65, Math.min(2.2, radius * 0.075))
      ctx.save()
      // 正面片合并成一次 fill。
      if (frontFaces.length > 0) {
        ctx.globalCompositeOperation = 'source-over'
        ctx.fillStyle = style.face
        ctx.beginPath()
        for (const { face } of frontFaces) {
          face.forEach((index, order) => {
            const point = points[index]
            if (order === 0) ctx.moveTo(point.x, point.y)
            else ctx.lineTo(point.x, point.y)
          })
          ctx.closePath()
        }
        ctx.fill()
      }
      ctx.globalCompositeOperation = 'lighter'
      // 棱按深度分 6 档：从背后 0.22 渐亮到正面 0.96，不再“转到一半突然变暗”。
      const bands = 6
      const buckets = scratch.buckets
      for (let index = 0; index < bands; index += 1) buckets[index].length = 0
      for (const edge of edgeInfo) {
        const t = Math.max(0, Math.min(1, (edge.depth + 1) / 2))
        buckets[Math.min(bands - 1, Math.floor(t * bands))].push(edge)
      }
      if (options.glow) {
        ctx.strokeStyle = style.glow
        ctx.lineWidth = baseWidth * 3.4
        ctx.beginPath()
        for (const { a, b } of edgeInfo) {
          ctx.moveTo(points[a].x, points[a].y)
          ctx.lineTo(points[b].x, points[b].y)
        }
        ctx.stroke()
      }
      for (let band = 0; band < bands; band += 1) {
        const list = buckets[band]
        if (list.length === 0) continue
        const depth = (band + 0.5) / bands
        ctx.strokeStyle = style.bands[band]
        ctx.lineWidth = baseWidth * (0.9 + depth * 0.18)
        ctx.beginPath()
        for (const { a, b } of list) {
          ctx.moveTo(points[a].x, points[a].y)
          ctx.lineTo(points[b].x, points[b].y)
        }
        ctx.stroke()
      }
      ctx.restore()
    }

    function drawGraphShape(ctx, radius, kind = 'experience') {
      if (radius <= 0.2) return
      ctx.beginPath()
      if (kind === 'family') {
        // 主题是“主星”：六边形，和原子的圆点一眼分得开。
        for (let index = 0; index < 6; index += 1) {
          const angle = (Math.PI / 3) * index - Math.PI / 6
          const x = Math.cos(angle) * radius * 1.04
          const y = Math.sin(angle) * radius * 1.04
          if (index === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.closePath()
      } else if (kind === 'skill') {
        // 技能是四面体：缩小到线框画不动时，用三角形轮廓收尾；
        // 不退回通用菱形，否则同一种节点在缩放时会“变形”。
        ctx.moveTo(0, -radius * 1.18)
        ctx.lineTo(radius * 1.02, radius * 0.72)
        ctx.lineTo(-radius * 1.02, radius * 0.72)
        ctx.closePath()
      } else {
        ctx.arc(0, 0, radius, 0, Math.PI * 2)
      }
      ctx.fill()
      ctx.stroke()
    }

    /**
     * 从 `linear-gradient(...)` / `radial-gradient(...)` 字符串里取颜色停靠点。
     * 丢掉透明与接近透明的停靠点；返回 rgba 字符串数组。
     */
    /**
     * 从 background-image 里抽颜色停靠点。
     * 主题背景常是多层（几层 radial 光斑 + 最后一层 linear 底色），radial 里的光斑色不是主色，
     * 所以能切出 linear-gradient 那一段就只认那一段。
     */
    /** 从一段 background-image 里收颜色（去重、丢掉全透明的）。 */
    function collectGradientColors(text) {
      const colors = []
      const pattern = /(#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|\b(?:transparent|white|black)\b)/giu
      for (const match of String(text || '').matchAll(pattern)) {
        const raw = String(match[0]).trim().toLowerCase()
        if (raw === 'transparent' || raw === '') continue
        if (raw === 'white' || raw === 'black') {
          colors.push(raw)
          continue
        }
        if (raw.startsWith('#') && raw.length > 7) continue
        const rgba = raw.match(/^rgba?\(([^)]+)\)$/u)
        if (rgba) {
          const parts = rgba[1].split(/[\s,\/]+/u).filter(Boolean)
          const alpha = parts[3] === undefined ? 1 : Number(parts[3])
          if (Number.isFinite(alpha) && alpha <= 0.05) continue
        }
        colors.push(raw)
      }
      const unique = []
      for (const color of colors) {
        const key = color.replace(/\s+/gu, '')
        if (!unique.some((item) => item.replace(/\s+/gu, '') === key)) unique.push(color)
      }
      return unique
    }

    function parseGradientStops(value) {
      const full = String(value || '')
      if (!/gradient\(/iu.test(full)) return []
      return collectGradientColors(sliceLinearGradient(full) || full).slice(0, 6)
    }

    /** 整段 background-image 的所有颜色（含 radial 光斑那一层）。 */
    function parseAllGradientStops(value) {
      const full = String(value || '')
      if (!/gradient\(/iu.test(full)) return []
      return collectGradientColors(full).slice(0, 8)
    }

    /** 取 background-image 里 linear-gradient(...) 那一段（含括号配平）；没有就返回空串。 */
    function sliceLinearGradient(value) {
      const text = String(value || '')
      const at = text.indexOf('linear-gradient(')
      if (at === -1) return ''
      let depth = 0
      for (let index = at + 'linear-gradient'.length; index < text.length; index += 1) {
        const ch = text[index]
        if (ch === '(') depth += 1
        else if (ch === ')') {
          depth -= 1
          if (depth === 0) return text.slice(at, index + 1)
        }
      }
      return text.slice(at)
    }

    /** 颜色亮度（0~1）；解析失败按 0.5 处理。 */
    function colorLuminance(color) {
      const text = String(color || '').trim()
      const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/iu)
      if (hex) {
        const value = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
        const r = parseInt(value.slice(0, 2), 16)
        const g = parseInt(value.slice(2, 4), 16)
        const b = parseInt(value.slice(4, 6), 16)
        return (r * 0.299 + g * 0.587 + b * 0.114) / 255
      }
      const rgb = text.match(/^rgba?\(([^)]+)\)$/iu)
      if (rgb) {
        const parts = rgb[1].split(/[\s,\/]+/u).filter(Boolean)
        return ((Number(parts[0]) || 0) * 0.299 + (Number(parts[1]) || 0) * 0.587 + (Number(parts[2]) || 0) * 0.114) / 255
      }
      return 0.5
    }

    /** 往黑色方向压暗；主题渐变的浅色停靠点在浅色背景上会看不见。 */
    function shadeColor(color, amount = 0.35) {
      const text = String(color || '').trim()
      let r = 0
      let g = 0
      let b = 0
      let a = 1
      const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/iu)
      const rgb = text.match(/^rgba?\(([^)]+)\)$/iu)
      if (hex) {
        const value = hex[1].length === 3 ? hex[1].split('').map((ch) => ch + ch).join('') : hex[1]
        r = parseInt(value.slice(0, 2), 16)
        g = parseInt(value.slice(2, 4), 16)
        b = parseInt(value.slice(4, 6), 16)
      } else if (rgb) {
        const parts = rgb[1].split(/[\s,\/]+/u).filter(Boolean)
        r = Number(parts[0]) || 0
        g = Number(parts[1]) || 0
        b = Number(parts[2]) || 0
        a = parts[3] === undefined ? 1 : Number(parts[3])
      } else if (text === 'white') {
        r = 255; g = 255; b = 255
      } else if (text === 'black') {
        r = 0; g = 0; b = 0
      } else {
        return color
      }
      const mix = (channel) => Math.round(channel * (1 - amount))
      return `rgba(${mix(r)}, ${mix(g)}, ${mix(b)}, ${a})`
    }

    /**
     * 把渐变停靠点压进「画在画布上能看见」的亮度区间。
     * 昔涟这种主题的底色停靠点接近纯白（#fff8fc…），直接拿来画就白茫茫一片，
     * 之前看着"没变化"就是这个原因；这里按明暗主题反复往可读区间推。
     */
    function graphStops(stops, dark) {
      // 走 vividColor：保色相 + 提饱和度 + 亮度进可读区间。
      // 只压明暗不补饱和度会把「接近纯白的主题粉」压成灰（分不清是灰还是没生效）。
      return stops.map((color) => vividColor(color, dark))
    }

    /**
     * 读当前主题的背景渐变。
     * 主题常把渐变画在 `body::before` / `html::after` 这类伪元素上（昔涟就是 body::before），
     * getComputedStyle(body).backgroundImage 读不到，所以伪元素也要探。
     */
    function readThemeGradientStops() {
      if (typeof window === 'undefined' || typeof document === 'undefined') return []
      const candidates = []
      const probe = (element, pseudo) => {
        if (element === null || element === undefined) return
        try {
          const style = getComputedStyle(element, pseudo)
          if (style !== null && style !== undefined) candidates.push(style.backgroundImage)
        } catch {
          // 某些环境不支持伪元素查询：跳过
        }
      }
      try {
        probe(document.body, null)
        probe(document.body, '::before')
        probe(document.body, '::after')
        probe(document.documentElement, null)
        probe(document.documentElement, '::before')
        probe(document.querySelector('.dsh-app'), null)
        probe(document.querySelector('.dsh-app'), '::before')
      } catch {
        return []
      }
      for (const value of candidates) {
        // 先看整段背景里「有颜色」的那几个停靠点——radial 光斑才是主题真正的粉/紫/蓝，
        // linear 底色往往接近纯白（压暗之后就成灰了）。
        const vivid = parseAllGradientStops(value).filter((color) => colorSaturation(color) >= 0.2)
        if (vivid.length >= 2) return vivid.slice(0, 4)
        const stops = parseGradientStops(value)
        if (stops.length >= 2) return stops
      }
      return []
    }

    /** 主题强调色采样：品牌色/链接色/状态色 + 背景渐变里所有鲜艳停靠点。 */
    function readThemeAccentColors(themeStops, fallback) {
      if (typeof window === 'undefined' || typeof document === 'undefined') return [fallback]
      const root = getComputedStyle(document.documentElement)
      const read = (name) => (root.getPropertyValue(name) || '').trim()
      const names = [
        '--dsw-alias-brand-primary',
        '--dsw-alias-brand-primary-new-colorprimary-new-color',
        '--dsw-alias-link',
        '--dsw-alias-state-warn-primary',
        '--dsw-alias-state-success-primary',
        '--dsw-alias-state-error-primary',
      ]
      const raw = []
      for (const name of names) {
        const value = read(name)
        if (value) raw.push(value)
      }
      for (const color of themeStops) raw.push(color)
      if (raw.length === 0) raw.push(fallback)
      const seen = new Set()
      const colors = []
      for (const color of raw) {
        const rgb = parseRgbColor(color)
        if (rgb === null) continue
        const hsl = rgbToHsl(rgb)
        if (hsl.s < 0.16 || hsl.l < 0.12 || hsl.l > 0.94) continue
        const hex = hslToHex(hsl.h, hsl.s, hsl.l)
        if (seen.has(hex)) continue
        seen.add(hex)
        colors.push(hex)
      }
      return colors.length > 0 ? colors : [fallback]
    }

    function hueOf(color) {
      const rgb = parseRgbColor(color)
      return rgb === null ? 0 : rgbToHsl(rgb).h
    }

    function hueDistance(left, right) {
      const delta = Math.abs(hueOf(left) - hueOf(right))
      return Math.min(delta, 1 - delta)
    }

    function readResolvedToken(name) {
      if (typeof window === 'undefined' || typeof document === 'undefined') return ''
      try {
        const root = getComputedStyle(document.documentElement)
        return (root.getPropertyValue(name) || '').trim()
      } catch {
        return ''
      }
    }

    function buildThemeAccentPalette(themeStops, dark, fallback) {
      const colors = readThemeAccentColors(themeStops, fallback)
      const brand = readResolvedToken('--dsw-alias-brand-primary')
      const link = readResolvedToken('--dsw-alias-link')
      const primaryRaw = brand || link || colors[0] || fallback
      const accent = vividColor(primaryRaw, dark)
      const candidates = themeStops
        .filter((color) => hueDistance(color, accent) >= 0.08)
        .map((color) => vividColor(color, dark))
      let secondary = candidates[0]
      if (!secondary) {
        const hsl = rgbToHsl(parseRgbColor(accent) || { r: 65, g: 118, b: 230 })
        secondary = hslToHex(hsl.h + 0.12, Math.max(0.55, hsl.s), dark ? 0.68 : 0.56)
      } else {
        secondary = vividColor(secondary, dark)
      }
      return {
        node: accent,
        nodeLight: lightenColor(accent, 0.4),
        node2: secondary,
        edge: accent,
        highlight: lightenColor(secondary, 0.35),
        glow: accent,
        dust: lightenColor(secondary, 0.55),
      }
    }

    function readDshGraphPalette(canvas) {
      const local = getComputedStyle(canvas)
      const root = getComputedStyle(document.documentElement)
      const read = (name, fallback) => (local.getPropertyValue(name) || root.getPropertyValue(name) || '').trim() || fallback
      const bg = read('--dsw-alias-bg-layer-1', '#ffffff')
      const bgInner = read('--dsw-alias-bg-layer-2', bg)
      const rgb = bg.match(/d+(.d+)?/g) || ['255', '255', '255']
      const luminance = (Number(rgb[0]) * 0.299 + Number(rgb[1]) * 0.587 + Number(rgb[2]) * 0.114) / 255
      const dark = luminance < 0.45
      const themeStops = graphStops(readThemeGradientStops(), dark)
      const star = CODEX_STAR_STOPS[dark ? 1 : 0]
      const accent = buildThemeAccentPalette(themeStops, dark, star.node)
      return {
        bg: bgInner,
        bgInner: bg,
        ...accent,
        warn: vividColor(read('--dsw-alias-state-warn-primary', '#d69e2e'), dark),
        ok: vividColor(read('--dsw-alias-state-success-primary', '#38a169'), dark),
        bad: vividColor(read('--dsw-alias-state-error-primary', '#e53e3e'), dark),
        ringFill: dark ? 'rgba(8, 12, 20, .55)' : 'rgba(255, 255, 255, .62)',
        dark,
        bloom: dark ? 12 : 7,
      }
    }

    /**
     * 帧时间分位（最近秩）：输入未排序样本，q∈[0,1]；空样本返回 0。
     * 抽成纯函数，P0 的 `?graphPerf=1` 读数与单测用同一口径。
     */
    function graphPercentile(values, q) {
      if (!Array.isArray(values) || values.length === 0) return 0
      const sorted = values.slice().sort((left, right) => left - right)
      const clamped = Math.max(0, Math.min(1, Number(q) || 0))
      const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(clamped * sorted.length) - 1))
      return sorted[index]
    }

    /**
     * 关系图布局（纯函数，O(N+E)）：主题按同心环带分布，原子在各自主题盘内按向日葵螺旋铺开。
     * 抽出来是为了能单测 1k/3k 夹具；不依赖 React / DOM。
     */
    function layoutGraph(data) {
      const nodes = Array.isArray(data && data.nodes) ? data.nodes : []
      const edges = Array.isArray(data && data.edges) ? data.edges : []
      const hash = (text) => {
        let value = 2166136261
        const raw = String(text)
        for (let index = 0; index < raw.length; index += 1) {
          value ^= raw.charCodeAt(index)
          value = Math.imul(value, 16777619)
        }
        return value >>> 0
      }
      const rand = (text) => (hash(text) % 100000) / 100000
      const nodeById = new Map(nodes.map((node) => [node.id, node]))
      const families = nodes.filter((node) => node.kind === 'family')
      const experiences = nodes.filter((node) => node.kind === 'experience')
      const hierarchy = nodes.filter((node) => node.kind === 'skill' || node.kind === 'suite')
      const parentOf = new Map()
      const childrenByParent = new Map()
      const derivedByTarget = new Map()
      for (const edge of edges) {
        if (edge.kind === 'suite') {
          parentOf.set(edge.target, edge.source)
          const list = childrenByParent.get(edge.source) || []
          list.push(edge.target)
          childrenByParent.set(edge.source, list)
        } else if (edge.kind === 'derived') {
          const list = derivedByTarget.get(edge.target) || []
          list.push(edge.source)
          derivedByTarget.set(edge.target, list)
        }
      }
      const positions = new Map()
      // 原子优先按投影层给的 parentId 归团；旧夹具没有 parentId 时才退回 family 名称。
      const expByFamily = new Map()
      for (const node of experiences) {
        const key = node.parentId || `family:${node.family}`
        const list = expByFamily.get(key) || []
        list.push(node)
        expByFamily.set(key, list)
      }
      const clusters = families.map((node) => {
        const list = expByFamily.get(node.id) || []
        return { node, list, radius: 28 + 10.5 * Math.sqrt(Math.max(1, list.length)) }
      }).sort((left, right) => right.radius - left.radius
        || right.list.length - left.list.length
        || String(left.node.id).localeCompare(String(right.node.id)))
      const centers = new Map()
      const clusterFrames = new Map()
      if (clusters.length > 0) {
        // 主题按外接圆半径从大到小分环：同一环上按弧长占位，环间再留一圈呼吸带。
        const gap = 34
        let ringRadius = clusters[0].radius + 100
        let index = 0
        let ringIndex = 0
        while (index < clusters.length) {
          if (ringIndex > 0) ringRadius += clusters[index].radius * 1.7 + 60
          const start = rand(`layout:ring:${ringIndex}`) * Math.PI * 2
          let cursor = start
          let placed = 0
          while (index < clusters.length) {
            const cluster = clusters[index]
            const arc = (cluster.radius * 2 + gap) / ringRadius
            if (placed > 0 && cursor + arc - start > Math.PI * 2) break
            const angle = cursor + arc / 2
            // 环带不是平的：用低频波浪抬降主题，投影后才不会挤成一条横线。
            const wave = Math.sin(angle * 2 + ringIndex * 0.9) * ringRadius * 0.18
            const yJitter = (rand(`${cluster.node.id}y`) - 0.5) * (ringIndex === 0 ? 60 : 110)
            centers.set(cluster.node.id, {
              x: Math.cos(angle) * ringRadius,
              y: wave + yJitter + (ringIndex % 2 === 0 ? -20 : 30),
              z: Math.sin(angle) * ringRadius,
            })
            clusterFrames.set(cluster.node.id, {
              angle,
              tiltX: (rand(`${cluster.node.id}tx`) - 0.5) * 0.42,
              tiltZ: (rand(`${cluster.node.id}tz`) - 0.5) * 0.42,
            })
            positions.set(cluster.node.id, centers.get(cluster.node.id))
            cursor += arc
            placed += 1
            index += 1
          }
          ringIndex += 1
        }
      }
      for (const cluster of clusters) {
        const center = centers.get(cluster.node.id) || { x: 0, y: 0, z: 0 }
        const frame = clusterFrames.get(cluster.node.id) || { angle: 0, tiltX: 0, tiltZ: 0 }
        const list = cluster.list.slice().sort((left, right) => (Number(right.weight) || 0) - (Number(left.weight) || 0)
          || String(left.id).localeCompare(String(right.id)))
        const cosX = Math.cos(frame.tiltX)
        const sinX = Math.sin(frame.tiltX)
        const cosZ = Math.cos(frame.tiltZ)
        const sinZ = Math.sin(frame.tiltZ)
        for (let index = 0; index < list.length; index += 1) {
          const node = list[index]
          // 向日葵盘：越靠中心权重越高，盘面按主题各自倾角铺开，避免所有云团都糊在一个平面上。
          const spread = list.length === 1 ? 0 : Math.sqrt((index + 0.5) / list.length)
          const rr = 16 + cluster.radius * 0.9 * spread
          const theta = index * 2.399963 + frame.angle + rand(`${node.id}a`) * 0.35
          const lx = Math.cos(theta) * rr
          const lz = Math.sin(theta) * rr
          const ly = (rand(`${node.id}y`) - 0.5) * (8 + cluster.radius * 0.2) * (1 - spread * 0.35)
          const z1 = ly * sinX + lz * cosX
          const y1 = ly * cosX - lz * sinX
          positions.set(node.id, {
            x: center.x + lx * cosZ - y1 * sinZ,
            y: center.y + lx * sinZ + y1 * cosZ,
            z: center.z + z1,
          })
        }
      }
      // 没有主题归属的原子仍给一个确定的外环位置，不能丢在原点。
      for (const node of experiences) {
        if (positions.has(node.id)) continue
        const angle = rand(`${node.id}a`) * Math.PI * 2
        const rr = 120 + rand(`${node.id}r`) * 80
        positions.set(node.id, {
          x: Math.cos(angle) * rr,
          y: (rand(`${node.id}y`) - 0.5) * 60,
          z: Math.sin(angle) * rr,
        })
      }
      const queue = []
      let skillIndex = 0
      for (const node of hierarchy) {
        if (parentOf.has(node.id)) continue
        let base
        if (node.kind === 'suite') {
          const a = rand(`${node.id}a`) * Math.PI * 2
          const b = Math.acos(2 * rand(`${node.id}b`) - 1)
          const rr = 500 + rand(`${node.id}r`) * 60
          base = { x: Math.sin(b) * Math.cos(a) * rr, y: Math.cos(b) * rr * 0.8, z: Math.sin(b) * Math.sin(a) * rr }
        } else {
          const derived = (derivedByTarget.get(node.id) || []).map((id) => positions.get(id)).filter(Boolean)
          if (derived.length > 0) {
            base = derived.reduce((sum, item) => ({ x: sum.x + item.x / derived.length, y: sum.y + item.y / derived.length, z: sum.z + item.z / derived.length }), { x: 0, y: 0, z: 0 })
          } else {
            // 顶层技能沿黄金角排成外环，y 只做小幅散开，整体更均匀。
            const phi = skillIndex * 2.399963 + rand(`${node.id}a`) * 0.2
            const rr = 560 + rand(`${node.id}r`) * 70
            base = { x: Math.cos(phi) * rr, y: (rand(`${node.id}y`) - 0.5) * 180, z: Math.sin(phi) * rr }
            skillIndex += 1
          }
          const a = rand(`${node.id}a`) * Math.PI * 2
          base = { x: base.x + Math.cos(a) * 46, y: base.y + (rand(`${node.id}y`) - 0.5) * 60, z: base.z + Math.sin(a) * 46 }
        }
        positions.set(node.id, base)
        queue.push(node)
      }
      while (queue.length > 0) {
        const parent = queue.shift()
        const base = positions.get(parent.id) || { x: 0, y: 0, z: 0 }
        const children = (childrenByParent.get(parent.id) || []).map((id) => nodeById.get(id)).filter(Boolean)
        if (children.length === 0) continue
        const rr = 42 + Math.sqrt(children.length) * 13
        children.forEach((child, index) => {
          const y = children.length === 1 ? 0 : 1 - (index / (children.length - 1)) * 2
          const ring = Math.sqrt(Math.max(0, 1 - y * y))
          const phi = index * Math.PI * (3 - Math.sqrt(5)) + rand(child.id) * 0.4
          positions.set(child.id, {
            x: base.x + Math.cos(phi) * ring * rr,
            y: base.y + y * rr * 0.72,
            z: base.z + Math.sin(phi) * ring * rr,
          })
          queue.push(child)
        })
      }
      for (const node of hierarchy) {
        if (positions.has(node.id)) continue
        const a = rand(`${node.id}a`) * Math.PI * 2
        const b = Math.acos(2 * rand(`${node.id}b`) - 1)
        const rr = 450 + rand(`${node.id}r`) * 90
        positions.set(node.id, { x: Math.sin(b) * Math.cos(a) * rr, y: Math.cos(b) * rr * 0.8, z: Math.sin(b) * Math.sin(a) * rr })
      }
      // 所有星球都略微离开太阳两极：纬度限制 0.9；正好落在轴上的给一点横向偏移。
      const LAT_LIMIT = 0.9
      for (const [id, point] of positions) {
        const radius = Math.hypot(point.x, point.y, point.z)
        if (!(radius > 0.01)) continue
        const maxY = radius * LAT_LIMIT
        if (Math.abs(point.y) > maxY) {
          point.y = Math.sign(point.y) * maxY
          const horizontal = Math.hypot(point.x, point.z)
          if (horizontal < radius * 0.15) {
            const angle = rand(`${id}lat`) * Math.PI * 2
            const next = Math.sqrt(Math.max(0, Math.pow(radius * 0.96, 2) - point.y * point.y))
            point.x = Math.cos(angle) * next
            point.z = Math.sin(angle) * next
          }
        }
      }
      return positions
    }
    // 主题 id 转义与服务端 graphFamilyId 同口径：过滤「只看此主题」时必须用同一条规则比较，否则带 : / % 的主题 id 会把原子全滤掉。
    const graphFamilyIdOf = (name) => `family:${String(name || '').replace(/%/g, '%25').replace(/:/g, '%3A').replace(/\//g, '%2F')}`
    const graphFamilyNameOf = (id) => String(id || '').replace(/^family:/, '').replace(/%3A/g, ':').replace(/%2F/g, '/').replace(/%25/g, '%')
    // GAM 记忆层只画顶层关系：根 → 主题 → 原子。原子之间的因果/支持/相斥边留在线索层，
    // 不铺进这个视图，避免把 14 个主题的骨架淹成毛线球。
    function gamGraphData(raw) {
      const emptySummary = { families: 0, experiences: 0, skills: 0, suites: 0 }
      if (!raw || raw.status !== 'ok') {
        const status = raw && raw.status ? raw.status : 'error'
        return {
          nodes: [], edges: [], summary: emptySummary, status,
          error: status === 'missing' ? '还没有构建记忆图谱' : status === 'empty' ? '图已建，还没有主题或原子节点' : '记忆图谱读取失败',
        }
      }
      const themes = Array.isArray(raw.themes) ? raw.themes : []
      const atomics = Array.isArray(raw.atomics) ? raw.atomics : []
      const rawEdges = Array.isArray(raw.edges) ? raw.edges : []
      const parentOf = new Map()
      for (const edge of rawEdges) {
        if (edge.role !== 'theme' || !edge.resolved) continue
        if (edge.from && edge.to && edge.to.kind === 'node') parentOf.set(edge.to.id, edge.from)
      }
      const ageDays = (stamp) => {
        const ms = Date.parse(String(stamp || ''))
        return Number.isFinite(ms) ? Math.max(0, (Date.now() - ms) / 86400000) : 9999
      }
      const shortText = (value, max) => {
        const text = String(value || '')
        return text.length > max ? text.slice(0, max - 1) + '…' : text
      }
      const children = new Map(themes.map((theme) => [theme.nodeId, []]))
      const unassigned = []
      for (const atomic of atomics) {
        const parent = parentOf.get(atomic.nodeId)
        if (parent && children.has(parent)) children.get(parent).push(atomic)
        else unassigned.push(atomic)
      }
      const maxCount = Math.max(1, ...Array.from(children.values(), (list) => list.length))
      const nodes = [{ id: 'root', kind: 'root', label: 'Engram 记忆图谱', count: atomics.length, weight: 1 }]
      const edges = []
      const addTheme = (theme, list, title, familyId) => {
        nodes.push({
          id: familyId, kind: 'family', label: title, family: title,
          count: list.length, weight: 0.22 + 0.78 * (list.length / maxCount),
          statement: theme && theme.statement, pinned: theme && theme.pinned,
          updatedAt: theme && theme.updatedAt, themeId: theme && theme.nodeId,
          recent: ageDays(theme && theme.updatedAt) < 14,
        })
        edges.push({ source: 'root', target: familyId, kind: 'root', strength: 1 })
        for (const atomic of list) {
          const attrs = atomic.attributes || {}
          const id = 'atomic:' + atomic.nodeId
          const days = ageDays(atomic.updatedAt)
          const recency = Math.max(0.15, Math.min(1, 1 - days / 180))
          nodes.push({
            id, kind: 'experience', label: shortText(atomic.title || atomic.statement || atomic.nodeId, 42),
            family: title, parentId: familyId, statement: atomic.statement,
            experienceId: attrs.experienceId || null,
            lastSeenAt: atomic.updatedAt || attrs.lastSeenAt || null,
            weight: Math.max(0.18, Math.min(1, 0.45 * 0.6 + recency * 0.4)),
            // 亮度衰减只跟记忆年龄有关，投影时算一次，绘制每帧直接读。
            energy: 0.45 + 0.55 * Math.exp(-days / 120),
            recent: days < 14,
            nodeId: atomic.nodeId,
          })
          edges.push({ source: familyId, target: id, kind: 'family', strength: 1 })
        }
      }
      for (const theme of themes) {
        addTheme(theme, children.get(theme.nodeId) || [], shortText(theme.title || theme.statement || theme.nodeId, 48), 'family:' + theme.nodeId)
      }
      if (unassigned.length > 0) addTheme(null, unassigned, '未归类', 'family:__unassigned__')
      return {
        nodes, edges,
        summary: { families: themes.length + (unassigned.length > 0 ? 1 : 0), experiences: atomics.length, skills: 0, suites: 0 },
        status: 'ok',
      }
    }
    function Graph(props) {
      // 详情卡里的「查看记忆预览」：由 Console 传入，跳到记忆预览页（nodeId 锚点可后续经 hash 参数带上）。
      const onOpen = props && typeof props.onOpen === 'function' ? props.onOpen : null
      // 关系图只有一个数据源：GAM 的顶层投影（根 → 主题 → 原子）。
      const gamFeed = useLoad(useCallback(() => request('/gam'), []))

      const gamView = useMemo(() => gamGraphData(gamFeed.data), [gamFeed.data])
      const graph = {
        data: gamFeed.data ? gamView : null,
        loading: gamFeed.loading,
        error: gamFeed.error || (gamView && gamView.error) || null,
        reload: gamFeed.reload,
      }
      const settings = useLoad(useCallback(() => request('/settings'), []))
      const canvasRef = useRef(null)
      const wrapRef = useRef(null)
      const fitRef = useRef(null)
      const zoomRef = useRef(null)
      const [fullscreen, setFullscreen] = useState(false)
      const [selection, setSelection] = useState(null)
      const [paused, setPaused] = useState(false)
      const [simple, setSimple] = useState(false)
      const [query, setQuery] = useState('')
      const [kindFilter, setKindFilter] = useState('all')
      // 节点名默认不显示：大图里文字层既糊又贵；开关在「关系图设置」里，按本机记忆。
      const [showLabels, setShowLabels] = useState(() => {
        try { return localStorage.getItem('eng:graphLabels') === '1' } catch { return false }
      })
      const showLabelsRef = useRef(showLabels)
      showLabelsRef.current = showLabels
      const toggleLabels = () => {
        const next = !showLabels
        setShowLabels(next)
        try { localStorage.setItem('eng:graphLabels', next ? '1' : '0') } catch {}
      }

      // 「加载全部」：临时跳过 1,200 上限；「图例点击」：只看某一类（不覆盖 kindFilter）。
      const [allowAll, setAllowAll] = useState(false)
      const [focusedFamily, setFocusedFamily] = useState(null)
      const [isolate, setIsolate] = useState(false)
      const isolateRef = useRef(isolate)
      isolateRef.current = isolate
      const [panelOpen, setPanelOpen] = useState(false)
      const searchRef = useRef(null)
      useEffect(() => {
        const onChange = () => setFullscreen(Boolean(document.fullscreenElement && wrapRef.current && document.fullscreenElement === wrapRef.current))
        document.addEventListener('fullscreenchange', onChange)
        return () => document.removeEventListener('fullscreenchange', onChange)
      }, [])
      const toggleFullscreen = async () => {
        const element = wrapRef.current
        if (!element) return
        try {
          if (document.fullscreenElement) await document.exitFullscreen()
          else if (typeof element.requestFullscreen === 'function') await element.requestFullscreen()
        } catch {
          // 浏览器拒绝全屏（权限/手势）时保持原样，不弹窗。
        }
      }
      useEffect(() => {
        if (panelOpen && searchRef.current) searchRef.current.focus()
      }, [panelOpen])
      const viewData = useMemo(() => {
        if (!graph.data) return graph.data
        let data = graph.data
        const allNodes = Array.isArray(data.nodes) ? data.nodes : []
        if (!allowAll && allNodes.length > GRAPH_NODE_CAP) {
          const structural = allNodes.filter((node) => node.kind !== 'experience')
          const experiences = allNodes.filter((node) => node.kind === 'experience')
            .sort((left, right) => (Number(right.weight) || 0) - (Number(left.weight) || 0))
          const nodes = [...structural, ...experiences].slice(0, GRAPH_NODE_CAP)
          const ids = new Set(nodes.map((node) => node.id))
          data = {
            ...data,
            nodes,
            edges: (data.edges || []).filter((edge) => ids.has(edge.source) && ids.has(edge.target)),
            truncated: true,
            total: allNodes.length,
          }
        }
        if (focusedFamily !== null) {
          const nodes = (data.nodes || []).filter((node) => node.id === focusedFamily
            || (node.kind === 'experience' && (node.parentId === focusedFamily || graphFamilyIdOf(node.family) === focusedFamily)))
          const ids = new Set(nodes.map((node) => node.id))
          data = { ...data, nodes, edges: (data.edges || []).filter((edge) => ids.has(edge.source) && ids.has(edge.target)) }
        }

        if (!simple) {
          if (kindFilter === 'all') return data
          const nodes = (data.nodes || []).filter((node) => node.kind === kindFilter)
          const ids = new Set(nodes.map((node) => node.id))
          return { ...data, nodes, edges: (data.edges || []).filter((edge) => ids.has(edge.source) && ids.has(edge.target)) }
        }
        const nodes = (data.nodes || []).filter((node) => node.kind !== 'experience')
        const ids = new Set(nodes.map((node) => node.id))
        const edges = (data.edges || []).filter((edge) => ids.has(edge.source) && ids.has(edge.target))
        return { ...data, nodes, edges }
      }, [graph.data, allowAll, focusedFamily, simple, kindFilter])
      const searchHits = useMemo(() => {
        const term = query.trim().toLowerCase()
        if (term === '') return []
        const nodes = viewData && Array.isArray(viewData.nodes) ? viewData.nodes : []
        return nodes.filter((node) => `${node.label || ''} ${node.id || ''}`.toLowerCase().includes(term)).slice(0, 6)
      }, [query, viewData])
      const stateRef = useRef({
        nodes: new Map(), edges: new Map(), dust: [],
        cam: { yaw: -0.42, pitch: 0.26, dist: 1420, panX: 0, panY: 0, velYaw: 0, velPitch: 0 },
        selected: null, hovered: null, pulse: 0, t: 0, dragging: null, dragMoved: false, userZoom: false, fit: null,
        viewYaw: 0, viewPitch: 0,
      })
      const selectNode = (node) => {
        if (!node) return
        stateRef.current.selected = node.id
        stateRef.current.pulse = 0
        setSelection(node)
      }
      // 图上那个胶囊：手动切「跟随主题 / 蓝紫星辰」，写进 ui.graphPalette。
      const graphUi = (settings.data && settings.data.ui) || {}
      const [paletteOverride, setPaletteOverride] = useState(() => {
        try { return localStorage.getItem('eng:graphPalette') || '' } catch { return '' }
      })
      const paletteNow = GRAPH_PALETTES[paletteOverride] ? paletteOverride : (GRAPH_PALETTES[graphUi.graphPalette] ? graphUi.graphPalette : 'codex')
      const surfaceNow = ['theme', 'light', 'dark'].includes(graphUi.graphSurface) ? graphUi.graphSurface : 'theme'
      const pickPalette = async (key) => {
        if (key === paletteNow) return
        setPaletteOverride(key)
        try { localStorage.setItem('eng:graphPalette', key) } catch {}
        try {
          await request('/settings', { method: 'POST', body: { ui: { graphPalette: key } } })
          await settings.reload()
        } catch (caught) {
          console.error('[engram] graph palette save failed', caught)
        }
      }
      const pickSurface = async (key) => {
        if (key === surfaceNow) return
        try {
          await request('/settings', { method: 'POST', body: { ui: { graphSurface: key } } })
          await settings.reload()
        } catch (caught) {
          console.error('[engram] graph surface save failed', caught)
        }
      }
      useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas || !viewData) return undefined
        const ui = (settings.data && settings.data.ui) || {}
        const paletteKey = GRAPH_PALETTES[ui.graphPalette] ? ui.graphPalette : 'codex'
        let palette = paletteKey === 'dsh'
          ? readDshGraphPalette(canvas)
          : (() => {
              const base = GRAPH_PALETTES[paletteKey]
              // 保留调色板自己的第二色/高亮色，别再压成单色（否则自选配色也没有渐变层次）
              return { ...base, nodeLight: lightenColor(base.node, 0.5) }
            })()
        // 左下角胶囊强制深/浅背景时，画布底色和「暗色主题」判定一起跟着切。
        if (paletteKey !== 'universe' && (ui.graphSurface === 'dark' || ui.graphSurface === 'light')) {
          const forcedDark = ui.graphSurface === 'dark'
          palette = {
            ...palette,
            dark: forcedDark,
            ringFill: forcedDark ? 'rgba(8, 12, 20, .55)' : 'rgba(255, 255, 255, .62)',
          }
        }
        const rotation = paused ? 0 : (Number.isFinite(Number(ui.graphRotation)) ? Number(ui.graphRotation) : 0.025)
        const bloom = ui.graphBloom !== false
        const glitch = ui.graphGlitch !== false
        const dustCount = Math.max(0, Math.min(240, Number(ui.graphDust) || 70))
        // 性能统计：默认只记帧时间（开销可忽略）；`?graphPerf=1` / localStorage 才额外
        // 用 Proxy 数 canvas 调用，避免统计本身把被测对象拖慢。
        const perfOn = (() => {
          try {
            return (typeof location !== 'undefined' && /(?:^|[?&])graphPerf=1(?:&|$)/.test(location.search))
              || (typeof localStorage !== 'undefined' && localStorage.getItem('eng:graphPerf') === '1')
          } catch { return false }
        })()
        const rawCtx = canvas.getContext('2d')
        if (!rawCtx) return undefined
        const opCounts = perfOn ? Object.create(null) : null
        const ctx = opCounts === null ? rawCtx : new Proxy(rawCtx, {
          get(target, prop) {
            const value = Reflect.get(target, prop)
            if (typeof value !== 'function' || prop === 'canvas') return value
            return (...args) => {
              opCounts[prop] = (opCounts[prop] || 0) + 1
              return value.apply(target, args)
            }
          },
          set(target, prop, value) {
            Reflect.set(target, prop, value)
            return true
          },
        })
        // 渐变对象按「颜色 + 半径桶 + 明暗」缓存；坐标都在局部原点，
        // 画之前 translate 到节点位置，复用同一对象不会串位。
        // 0.47：上限 256 < 节点数时每 1–2 帧整表清空一次，缓存等于没有；改为「命中移到队尾 +
        // 满了只淘汰最早一条」，上限按「节点 × 每颗节点用的 key 数」留足。
        const RADIAL_CACHE_LIMIT = 2048
        const radialCache = new Map()
        // 0.47b：stops 改成惰性工厂——命中缓存时不再每帧拼 rgba 串（profile 里 withAlpha+memoColor 占 ~31%）。
        const cachedRadial = (key, r0, r1, makeStops) => {
          const hit = radialCache.get(key)
          // 命中直接返回：LRU 的 delete+set 会让 Map 写放大，半径桶稳定后不需要严苛 LRU。
          if (hit !== undefined) return hit
          const gradient = ctx.createRadialGradient(0, 0, r0, 0, 0, r1)
          for (const [offset, color] of makeStops()) gradient.addColorStop(offset, color)
          if (radialCache.size >= RADIAL_CACHE_LIMIT) {
            const oldest = radialCache.keys().next().value
            if (oldest !== undefined) radialCache.delete(oldest)
          }
          radialCache.set(key, gradient)
          return gradient
        }
        // 原子里绝大多数在屏幕上只有 1–3px。逐颗 save/translate/scale + 两个径向渐变，
        // 画出来的细节肉眼不可见，却占掉节点阶段的大头。这里按 0.25px 半径分桶预渲染
        // 「热核 + 本体色 + 细描边」，绘制时一次 drawImage，叠色顺序仍是逐颗合成，不会糊成一片。
        const atomSpriteCache = new Map()
        const atomSpriteFor = (color, bucket, dark) => {
          const key = `${palette.key}|${dark ? 1 : 0}|${color}|${bucket}`
          const hit = atomSpriteCache.get(key)
          if (hit !== undefined) return hit
          if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
          const pad = 1
          const sizeCss = bucket * 2 + pad * 2
          const surface = document.createElement('canvas')
          surface.width = Math.max(2, Math.ceil(sizeCss * dpr))
          surface.height = Math.max(2, Math.ceil(sizeCss * dpr))
          const sctx = surface.getContext('2d')
          if (sctx === null) return null
          sctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          const center = sizeCss / 2
          const hot = lightenColor(color, dark ? 0.55 : 0.72)
          const core = sctx.createRadialGradient(center, center, 0, center, center, bucket)
          core.addColorStop(0, withAlpha(hot, 0.98))
          core.addColorStop(0.5, withAlpha(color, 0.96))
          core.addColorStop(1, withAlpha(color, 0.72))
          sctx.fillStyle = core
          sctx.beginPath()
          sctx.arc(center, center, bucket, 0, Math.PI * 2)
          sctx.fill()
          sctx.strokeStyle = withAlpha(palette.highlight || color, 0.85)
          sctx.lineWidth = 0.6
          sctx.beginPath()
          sctx.arc(center, center, bucket, 0, Math.PI * 2)
          sctx.stroke()
          if (bucket > 1.6) {
            sctx.fillStyle = withAlpha(hot, 0.95)
            sctx.beginPath()
            sctx.arc(center, center, Math.max(0.7, bucket * 0.34), 0, Math.PI * 2)
            sctx.fill()
          }
          const sprite = { surface, sizeCss, bucket }
          atomSpriteCache.set(key, sprite)
          return sprite
        }
        // 暗角是纯静态的（只跟尺寸与明暗有关）：预渲染到离屏画布，每帧一次 drawImage（0.47）。
        let vignetteCache = { key: '', surface: null }
        const vignetteFor = (w, h, dark) => {
          const key = w + 'x' + h + '|' + (dark ? 1 : 0)
          if (vignetteCache.key === key && vignetteCache.surface !== null) return vignetteCache.surface
          if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null
          const surface = document.createElement('canvas')
          surface.width = Math.max(1, Math.round(w * dpr))
          surface.height = Math.max(1, Math.round(h * dpr))
          const vctx = surface.getContext('2d')
          if (vctx === null) return null
          vctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          const gradient = vctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.18, w / 2, h / 2, Math.max(w, h) * 0.72)
          gradient.addColorStop(0, 'rgba(0, 0, 0, 0)')
          gradient.addColorStop(1, dark ? 'rgba(0, 0, 0, .30)' : 'rgba(15, 23, 42, .045)')
          vctx.fillStyle = gradient
          vctx.fillRect(0, 0, w, h)
          vignetteCache = { key, surface }
          return surface
        }
        const frameTimes = []
        const phaseAvg = { project: 0, edges: 0, pulses: 0, nodes: 0, labels: 0 }
        const labelWidths = new Map()
        // 节点每帧都要 hot/stroke/dot 三个颜色串；颜色只跟「节点色 + 调色板」有关，按节点记一次。
        const nodeStyles = new WeakMap()
        const paintStyleFor = (node, color, palette) => {
          const key = palette.key + (palette.dark ? '|d|' : '|l|') + color
          const hit = nodeStyles.get(node)
          if (hit !== undefined && hit.key === key) return hit
          const hot = lightenColor(color, palette.dark ? 0.55 : 0.72)
          const style = { key, hot, stroke: withAlpha(palette.highlight || color, 0.85), dot: withAlpha(hot, 0.95) }
          nodeStyles.set(node, style)
          return style
        }
        const store = stateRef.current
        const cam = store.cam
        const FOCAL = 1100
        // 原子公转角速度量化后查表：每帧只算 64 组 sin/cos，代替每原子 2 次三角函数。
        const ORBIT_SCALE = 128
        const ORBIT_BUCKETS = 64
        let width = 0
        let height = 0
        let dpr = 1
        let raf = 0
        let last = performance.now()
        let lastInteraction = performance.now()
        let lastDrawAt = 0
        let onScreen = true
        const visibilityObserver = typeof IntersectionObserver === 'function'
          ? new IntersectionObserver((entries) => { onScreen = entries.some((entry) => entry.isIntersecting) })
          : null
        if (visibilityObserver !== null) visibilityObserver.observe(canvas)
        const hash = (text) => {
          let value = 2166136261
          for (let index = 0; index < String(text).length; index += 1) {
            value ^= String(text).charCodeAt(index)
            value = Math.imul(value, 16777619) >>> 0
          }
          return value >>> 0
        }
        const rand = (text) => (hash(text) % 100000) / 100000
        const resize = () => {
          const oldWidth = width
          const oldHeight = height
          const rect = canvas.getBoundingClientRect()
          width = Math.max(320, rect.width)
          height = Math.max(320, rect.height)
          dpr = Math.min(1.5, window.devicePixelRatio || 1)
          canvas.width = Math.round(width * dpr)
          canvas.height = Math.round(height * dpr)
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          const resized = oldWidth > 0 && oldHeight > 0 && (Math.abs(width - oldWidth) > 1 || Math.abs(height - oldHeight) > 1)
          if (resized) {
            // 视口尺寸变化（含进出全屏）时按比例同步相机，画面相对大小保持不变。
            const ratio = Math.min(width / oldWidth, height / oldHeight)
            if (Number.isFinite(ratio) && ratio > 0) {
              cam.dist = Math.min(3200, Math.max(520, cam.dist / ratio))
              cam.panX *= ratio
              cam.panY *= ratio
            }
            store.userZoom = true
            store.fit = null
            radialCache.clear()
          }
        }
        const radiusOf = (node, weight) => {
          const w = Math.max(0.06, Math.min(1, Number(weight) || 0.3))
          if (node.kind === 'root') return 9 + Math.pow(w, 0.85) * 3
          if (node.kind === 'family') return 4 + Math.pow(w, 0.85) * 7
          if (node.kind === 'suite') return 6 + Math.pow(w, 0.85) * 6
          if (node.kind === 'skill') return 4.5 + Math.pow(w, 0.9) * 5.5
          return 1.1 + Math.pow(w, 0.9) * 3.2
        }
        // 相机三角每帧只算一次；节点的相位漂移用和角公式展开，每帧只算一次公共三角，
        // 节点循环里只剩乘加。1200 节点时这一步省掉约 5 次 sin/cos/节点。
        const project = (entry, trig) => {
          const wx = entry.x + (trig.sin1 * entry.phaseCos + trig.cos1 * entry.phaseSin) * 7
          const wy = entry.y + (trig.cos2 * entry.phaseCos - trig.sin2 * entry.phaseSin) * 5
          const wz = entry.z + (trig.sin3 * entry.phase13Cos + trig.cos3 * entry.phase13Sin) * 7
          const { cy, sy, cp, sp } = trig
          const x1 = wx * cy - wz * sy
          const z1 = wx * sy + wz * cy
          const y1 = wy * cp - z1 * sp
          const z2 = wy * sp + z1 * cp
          const depth = cam.dist + z2
          const f = FOCAL / (depth < 180 ? 180 : depth)
          const zAbs = z2 < 0 ? -z2 : z2
          const falloff = zAbs / (cam.dist > 300 ? cam.dist : 300)
          const parallax = (trig.sin55 * entry.phaseCos + trig.cos55 * entry.phaseSin) * 9 * (falloff > 0.55 ? 0.55 : falloff)
          // 原地写回：每帧 1200 个投影对象会让 GC 和属性访问都变贵。
          entry.screenX = width / 2 + x1 * f - cam.panX + parallax
          entry.screenY = height / 2 + y1 * f - cam.panY
          entry.screenF = f
          entry.depth = depth
        }
        const sync = (data) => {
          const positions = layoutGraph(data)
          const parentMap = new Map()
          for (const edge of data.edges || []) {
            if (edge.kind === 'family') parentMap.set(edge.target, edge.source)
            else if (edge.kind === 'suite') parentMap.set(edge.target, edge.source)
          }
          const seen = new Set()
          for (const node of data.nodes) {
            seen.add(node.id)
            const shape = node.kind === 'root' ? { x: 0, y: 0, z: 0 } : (positions.get(node.id) || { x: 0, y: 0, z: 0 })
            const existing = store.nodes.get(node.id)
            if (existing) {
              existing.node = node
              if (!Number.isFinite(existing.baseX)) {
                existing.baseX = existing.x
                existing.baseY = existing.y
                existing.baseZ = existing.z
              }
              existing.targetX = shape.x
              existing.targetY = shape.y
              existing.targetZ = shape.z
              existing.targetWeight = Number(node.weight) || 0.3
              existing.targetRadius = radiusOf(node, existing.targetWeight)
              existing.targetAlpha = 1
              existing.parentId = parentMap.get(node.id) || null
              existing.orbitSpeed = node.kind === 'experience' ? 0.16 + 0.30 * Math.pow(Math.max(0.06, Math.min(1, Number(node.weight) || 0.3)), 1.8) : 0
              existing.orbitIndex = Math.max(0, Math.min(ORBIT_BUCKETS - 1, Math.round(existing.orbitSpeed * ORBIT_SCALE)))
              existing.spinSpeed = node.kind === 'family' ? 0.10 : node.kind === 'root' ? 0.06 : 0.08
              existing.phaseSin = Math.sin(existing.phase)
              existing.phaseCos = Math.cos(existing.phase)
              existing.phase13Sin = Math.sin(existing.phase * 1.3)
              existing.phase13Cos = Math.cos(existing.phase * 1.3)
            } else {
              store.nodes.set(node.id, {
                node, x: shape.x, y: shape.y, z: shape.z,
                baseX: shape.x, baseY: shape.y, baseZ: shape.z,
                targetX: shape.x, targetY: shape.y, targetZ: shape.z,
                parentId: parentMap.get(node.id) || null,
                orbitSpeed: node.kind === 'experience' ? 0.16 + 0.30 * Math.pow(Math.max(0.06, Math.min(1, Number(node.weight) || 0.3)), 1.8) : 0,
                spinSpeed: node.kind === 'family' ? 0.10 : node.kind === 'root' ? 0.06 : 0.08,
                spinAngle: 0,
                r: 0, alpha: 0, targetAlpha: 1,
                currentWeight: 0.08, targetWeight: Number(node.weight) || 0.3,
                targetRadius: radiusOf(node, Number(node.weight) || 0.3),
                phase: rand(`${node.id}p`) * Math.PI * 2, drift: 0.7 + rand(`${node.id}d`) * 0.8,
                phaseSin: 0, phaseCos: 1, phase13Sin: 0, phase13Cos: 1,
                orbitIndex: 0,
                screenX: 0, screenY: 0, screenF: 1, depth: 1,
              })
              const created = store.nodes.get(node.id)
              created.phaseSin = Math.sin(created.phase)
              created.phaseCos = Math.cos(created.phase)
              created.phase13Sin = Math.sin(created.phase * 1.3)
              created.phase13Cos = Math.cos(created.phase * 1.3)
              created.orbitIndex = Math.max(0, Math.min(ORBIT_BUCKETS - 1, Math.round(created.orbitSpeed * ORBIT_SCALE)))
            }
          }
          for (const [id, entry] of store.nodes) if (!seen.has(id)) entry.targetAlpha = 0
          const seenEdges = new Set()
          for (const edge of data.edges) {
            const key = `${edge.source}->${edge.target}`
            seenEdges.add(key)
            const existing = store.edges.get(key)
            if (existing) {
              existing.edge = edge
              existing.targetStrength = Number(edge.strength) || 0.3
            } else {
              store.edges.set(key, {
                edge, currentStrength: 0, targetStrength: Number(edge.strength) || 0.3,
                particles: Array.from({ length: 1 + Math.round((Number(edge.strength) || 0.3) * 3) }, () => Math.random()),
              })
            }
          }
          for (const [key, edge] of store.edges) if (!seenEdges.has(key)) edge.targetStrength = 0
          while (store.dust.length < dustCount) {
            store.dust.push({
              x: Math.random(), y: Math.random(),
              vx: (Math.random() - 0.5) * 0.006, vy: (Math.random() - 0.5) * 0.004,
              size: 0.4 + Math.random() * 1.1, alpha: 0.03 + Math.random() * 0.12,
            })
          }
          store.dust.length = Math.min(store.dust.length, dustCount)
        }
        const pick = (clientX, clientY) => {
          const rect = canvas.getBoundingClientRect()
          const x = clientX - rect.left
          const y = clientY - rect.top
          const cell = 32
          const grid = new Map()
          for (const [, entry] of store.nodes) {
            if (entry.alpha < 0.15) continue
            const key = `${Math.floor(entry.screenX / cell)},${Math.floor(entry.screenY / cell)}`
            const list = grid.get(key) || []
            list.push(entry)
            grid.set(key, list)
          }
          let best = null
          let bestDistance = 26
          const cx = Math.floor(x / cell)
          const cy = Math.floor(y / cell)
          for (let gx = cx - 1; gx <= cx + 1; gx += 1) {
            for (let gy = cy - 1; gy <= cy + 1; gy += 1) {
              for (const entry of (grid.get(`${gx},${gy}`) || [])) {
                const distance = Math.hypot(entry.screenX - x, entry.screenY - y)
                if (distance < Math.max(bestDistance, entry.r + 6) && distance < bestDistance + entry.r) {
                  best = entry
                  bestDistance = distance
                }
              }
            }
          }
          return best
        }
        const onPointerDown = (event) => {
          if (event.button !== 0) return
          lastInteraction = performance.now()
          store.autoPauseUntil = 0
          cam.velYaw = 0
          cam.velPitch = 0
          store.viewYaw = 0
          store.viewPitch = 0
          store.dragging = {
            x: event.clientX, y: event.clientY,
            lastX: event.clientX, lastY: event.clientY, lastAt: performance.now(),
            yaw: cam.yaw, pitch: cam.pitch, velYaw: 0, velPitch: 0,
            pointerId: event.pointerId,
          }
          store.dragMoved = false
          canvas.style.cursor = 'grabbing'
          try { if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId) } catch {}
        }
        const onPointerMove = (event) => {
          lastInteraction = performance.now()
          if (store.dragging) {
            const dx = event.clientX - store.dragging.x
            const dy = event.clientY - store.dragging.y
            if (Math.hypot(dx, dy) > 4) store.dragMoved = true
            const now = performance.now()
            const moveDt = Math.max(8, now - (store.dragging.lastAt || now))
            const stepYaw = (event.clientX - (store.dragging.lastX === undefined ? store.dragging.x : store.dragging.lastX)) * 0.006
            const stepPitch = (event.clientY - (store.dragging.lastY === undefined ? store.dragging.y : store.dragging.lastY)) * 0.006
            cam.yaw = store.dragging.yaw + dx * 0.006
            // 拖拽方向贴手：往下拖，画面跟着往下走。
            cam.pitch = Math.max(-1.35, Math.min(1.35, store.dragging.pitch + dy * 0.006))
            store.dragging.velYaw = Math.max(-2.4, Math.min(2.4, stepYaw / (moveDt / 1000)))
            store.dragging.velPitch = Math.max(-1.6, Math.min(1.6, stepPitch / (moveDt / 1000)))
            store.dragging.lastX = event.clientX
            store.dragging.lastY = event.clientY
            store.dragging.lastAt = now
            return
          }
          if (event.target !== canvas) { store.hovered = null; return }
          const hit = pick(event.clientX, event.clientY)
          store.hovered = hit === null ? null : hit.node.id
          canvas.style.cursor = hit === null ? 'grab' : 'pointer'
        }
        const onPointerLeave = () => {
          store.hovered = null
          canvas.style.cursor = 'grab'
        }
        const onPointerUp = (event) => {
          if (store.dragging && !store.dragMoved) {
            const hit = pick(event.clientX, event.clientY)
            store.selected = hit === null ? null : hit.node.id
            store.pulse = 0
            setSelection(hit === null ? null : hit.node)
          }
          if (store.dragging) {
            const stalled = performance.now() - (store.dragging.lastAt || 0) > 90
            cam.velYaw = stalled ? 0 : (store.dragging.velYaw || 0)
            cam.velPitch = stalled ? 0 : (store.dragging.velPitch || 0)
          }
          store.dragging = null
          // 松手后先停自转 1.2s，给用户看一眼刚拖到的角度；再恢复。
          store.autoPauseUntil = performance.now() + 1200
          canvas.style.cursor = 'grab'
          try { if (canvas.releasePointerCapture && event.pointerId !== undefined) canvas.releasePointerCapture(event.pointerId) } catch {}
        }
        const onWheel = (event) => {
          lastInteraction = performance.now()
          event.preventDefault()
          store.userZoom = true
          const factor = event.deltaY > 0 ? 1.08 : 0.92
          const next = Math.min(3200, Math.max(520, cam.dist * factor))
          const k = next / cam.dist
          // 以鼠标位置为缩放锚点：光标下的点保持不动，而不是永远缩向中心太阳。
          const rect = canvas.getBoundingClientRect()
          const dx = event.clientX - rect.left - width / 2
          const dy = event.clientY - rect.top - height / 2
          cam.panX = cam.panX / k + dx * (1 / k - 1)
          cam.panY = cam.panY / k + dy * (1 / k - 1)
          cam.dist = next
        }
        resize()
        sync(viewData)
        const fitCamera = (immediate = false, scale = 1) => {
          if (store.userZoom && !immediate) return
          let bound = 1
          for (const entry of store.nodes.values()) bound = Math.max(bound, Math.hypot(entry.x, entry.y, entry.z))
          const target = Math.max(900, Math.min(2800, bound * 2.9 * scale))
          if (immediate) {
            cam.dist = target
            cam.panX = 0
            cam.panY = 0
            store.fit = null
          } else {
            store.fit = { from: cam.dist, to: target, at: performance.now() }
          }
        }
        // 进入关系图时按“滚轮再放大两档”的默认大小（0.81 = 两次滚轮缩放）。
        fitCamera(true, 0.81)
        fitRef.current = () => { store.userZoom = false; cam.panX = 0; cam.panY = 0; fitCamera(false) }
        zoomRef.current = (factor) => { store.userZoom = true; cam.dist = Math.min(3200, Math.max(520, cam.dist * factor)) }
        const refreshPalette = () => {
          if (paletteKey !== 'dsh') return
          palette = readDshGraphPalette(canvas)
          radialCache.clear()
        }
        let themeObserver = null
        try {
          themeObserver = new MutationObserver(refreshPalette)
          themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
          if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
        } catch {
          themeObserver = null
        }
        const onResize = () => { resize(); fitCamera() }
        const onFullscreen = () => requestAnimationFrame(() => { resize() })
        window.addEventListener('resize', onResize)
        document.addEventListener('fullscreenchange', onFullscreen)
        window.addEventListener('pointermove', onPointerMove)
        window.addEventListener('pointerup', onPointerUp)
        canvas.addEventListener('pointerdown', onPointerDown)
        canvas.addEventListener('pointerleave', onPointerLeave)
        canvas.addEventListener('wheel', onWheel, { passive: false })
        canvas.style.cursor = 'grab'
        let pinchDistance = 0
        const touchSpan = (event) => Math.hypot(event.touches[0].clientX - event.touches[1].clientX, event.touches[0].clientY - event.touches[1].clientY)
        const onTouchStart = (event) => {
          if (event.touches.length !== 2) return
          pinchDistance = touchSpan(event)
          store.dragging = null
          event.preventDefault()
        }
        const onTouchMove = (event) => {
          if (event.touches.length !== 2 || pinchDistance <= 0) return
          lastInteraction = performance.now()
          const next = touchSpan(event)
          if (next > 0 && zoomRef.current) zoomRef.current(pinchDistance / next)
          pinchDistance = next
          event.preventDefault()
        }
        const onTouchEnd = () => { pinchDistance = 0 }
        canvas.addEventListener('touchstart', onTouchStart, { passive: false })
        canvas.addEventListener('touchmove', onTouchMove, { passive: false })
        canvas.addEventListener('touchend', onTouchEnd)
        canvas.addEventListener('touchcancel', onTouchEnd)
        let frameCount = 0
        const draw = (now) => {
          if ((typeof document !== 'undefined' && document.hidden) || !onScreen) {
            last = now
            raf = requestAnimationFrame(draw)
            return
          }
          const idle = now - lastInteraction > 2000
          if (idle && now - lastDrawAt < 32) {
            last = now
            raf = requestAnimationFrame(draw)
            return
          }
          lastDrawAt = now
          frameCount += 1
          const frameStart = performance.now()
          if (frameCount % 30 === 0 && paletteKey === 'dsh') palette = readDshGraphPalette(canvas)
          const dt = Math.min(0.05, (now - last) / 1000)
          last = now
          store.t += dt
          store.pulse += dt * 1.4
          if (store.fit !== null) {
            const progress = Math.min(1, (now - store.fit.at) / 420)
            const eased = 1 - Math.pow(1 - progress, 3)
            cam.dist = store.fit.from + (store.fit.to - store.fit.from) * eased
            if (progress >= 1) store.fit = null
          }
          // 松手惯性：拖拽的角速度继续滑一小段，再衰减；不覆盖原来的自动旋转。
          if (store.dragging === null) {
            if (Math.abs(cam.velYaw) > 0.0005 || Math.abs(cam.velPitch) > 0.0005) {
              cam.yaw += cam.velYaw * dt
              cam.pitch = Math.max(-1.35, Math.min(1.35, cam.pitch + cam.velPitch * dt))
              const damp = Math.exp(-dt / 0.22)
              cam.velYaw *= damp
              cam.velPitch *= damp
            } else {
              cam.velYaw = 0
              cam.velPitch = 0
            }
          }
          const calm = store.dragging === null ? Math.max(0, Math.min(1, (now - lastInteraction - 1500) / 1800)) : 0
          // 空闲呼吸只加在渲染视角上，不回写 cam.yaw/pitch；鼠标一动很快归零。
          store.viewYaw = Math.sin(store.t * 0.9) * 0.012 * calm
          store.viewPitch = Math.cos(store.t * 0.7) * 0.007 * calm
          if (rotation !== 0 && store.dragging === null && now > (store.autoPauseUntil || 0)) cam.yaw += rotation * dt
          const cx = width / 2
          const cy = height / 2
          const cameraTrig = {
            cy: Math.cos(cam.yaw + (store.viewYaw || 0)),
            sy: Math.sin(cam.yaw + (store.viewYaw || 0)),
            cp: Math.cos(cam.pitch + (store.viewPitch || 0)),
            sp: Math.sin(cam.pitch + (store.viewPitch || 0)),
            sin1: Math.sin(store.t / 3200), cos1: Math.cos(store.t / 3200),
            sin2: Math.sin(store.t / 4100), cos2: Math.cos(store.t / 4100),
            sin3: Math.sin(store.t / 2700), cos3: Math.cos(store.t / 2700),
            sin55: Math.sin(store.t * 0.55), cos55: Math.cos(store.t * 0.55),
          }
          const orbitSin = store.orbitSin || (store.orbitSin = new Float32Array(ORBIT_BUCKETS))
          const orbitCos = store.orbitCos || (store.orbitCos = new Float32Array(ORBIT_BUCKETS))
          for (let index = 0; index < ORBIT_BUCKETS; index += 1) {
            const angle = store.t * index / ORBIT_SCALE
            orbitSin[index] = Math.sin(angle)
            orbitCos[index] = Math.cos(angle)
          }
          ctx.clearRect(0, 0, width, height)
          // 很轻的暗角：让视线落在中间的主星上，浅色主题只加一点墨感。
          // 预渲染版与逐帧重建版是同一条渐变，只是画一次存起来（0.47）。
          const vignetteSurface = vignetteFor(width, height, palette.dark)
          if (vignetteSurface !== null) {
            ctx.drawImage(vignetteSurface, 0, 0, width, height)
          } else {
            const vignette = ctx.createRadialGradient(cx, cy, Math.min(width, height) * 0.18, cx, cy, Math.max(width, height) * 0.72)
            vignette.addColorStop(0, 'rgba(0, 0, 0, 0)')
            vignette.addColorStop(1, palette.dark ? 'rgba(0, 0, 0, .30)' : 'rgba(15, 23, 42, .045)')
            ctx.fillStyle = vignette
            ctx.fillRect(0, 0, width, height)
          }
          for (const particle of store.dust) {
            particle.x += particle.vx * dt
            particle.y += particle.vy * dt
            if (particle.x < 0) particle.x += 1
            if (particle.x > 1) particle.x -= 1
            if (particle.y < 0) particle.y += 1
            if (particle.y > 1) particle.y -= 1
            ctx.globalAlpha = particle.alpha
            ctx.fillStyle = palette.dust
            ctx.beginPath()
            ctx.arc(particle.x * width, particle.y * height, particle.size, 0, Math.PI * 2)
            ctx.fill()
          }
          for (const entry of store.nodes.values()) {
            const move = Math.min(1, dt * 3)
            if (!Number.isFinite(entry.baseX)) {
              entry.baseX = entry.x
              entry.baseY = entry.y
              entry.baseZ = entry.z
            }
            if (Number.isFinite(entry.targetX)) entry.baseX += (entry.targetX - entry.baseX) * move
            if (Number.isFinite(entry.targetY)) entry.baseY += (entry.targetY - entry.baseY) * move
            if (Number.isFinite(entry.targetZ)) entry.baseZ += (entry.targetZ - entry.baseZ) * move
            entry.spinAngle = store.t * (entry.spinSpeed || 0) + entry.phase
            entry.currentWeight += (entry.targetWeight - entry.currentWeight) * Math.min(1, dt * 4)
            entry.alpha += (entry.targetAlpha - entry.alpha) * Math.min(1, dt * 4)
            entry.r += (entry.targetRadius - entry.r) * Math.min(1, dt * 6)
          }
          // 分类主星本身用更慢的角速度绕根漂移；原子云跟着主星当前位置走，
          // 这样主星、原子云、技能带不是同一块板在转。
          for (const entry of store.nodes.values()) {
            if (entry.node.kind !== 'family') continue
            const angle = store.t * 0.018 + (entry.phase || 0)
            entry.x = entry.baseX * Math.cos(angle) - entry.baseZ * Math.sin(angle)
            entry.y = entry.baseY
            entry.z = entry.baseX * Math.sin(angle) + entry.baseZ * Math.cos(angle)
          }
          for (const entry of store.nodes.values()) {
            const parent = entry.parentId ? store.nodes.get(entry.parentId) : null
            if (entry.node.kind === 'family') {
              // 上面第一遍已经算过主星漂移。
            } else if (parent && parent !== entry) {
              // 小原子像小星星一样绕主题节点公转；技能仍随套件的自旋走。
              const orbitIndex = entry.orbitIndex || 0
              const cosA = entry.node.kind === 'experience' ? orbitCos[orbitIndex] : Math.cos(parent.spinAngle || 0)
              const sinA = entry.node.kind === 'experience' ? orbitSin[orbitIndex] : Math.sin(parent.spinAngle || 0)
              const dx = entry.baseX - parent.baseX
              const dz = entry.baseZ - parent.baseZ
              const pivotX = parent.node.kind === 'family' ? parent.x : parent.baseX
              const pivotZ = parent.node.kind === 'family' ? parent.z : parent.baseZ
              entry.x = pivotX + dx * cosA - dz * sinA
              entry.z = pivotZ + dx * sinA + dz * cosA
              entry.y = entry.baseY
            } else {
              entry.x = entry.baseX
              entry.y = entry.baseY
              entry.z = entry.baseZ
            }
            project(entry, cameraTrig)
          }
          const tProject = performance.now()
          const focusId = store.selected !== null ? store.selected : store.hovered
          // 邻居集合只在选中/悬停或边数变化时重算；不每帧扫全量边。
          const neighborKey = `${store.selected}|${store.hovered}|${store.edges.size}`
          if (store.neighborKey !== neighborKey) {
            const nextNeighbors = new Set()
            if (focusId !== null) {
              nextNeighbors.add(focusId)
              for (const edgeState of store.edges.values()) {
                if (edgeState.edge.source === focusId) nextNeighbors.add(edgeState.edge.target)
                if (edgeState.edge.target === focusId) nextNeighbors.add(edgeState.edge.source)
              }
            }
            store.neighborKey = neighborKey
            store.neighborSet = nextNeighbors
          }
          const neighbors = store.neighborSet
          const edgeList = store.edges
          const pulses = []
          let lastDash = ''
          let lastBlur = 0
          let lastStroke = ''
          let lastShadow = ''
          for (const [key, edgeState] of edgeList) {
            edgeState.currentStrength += (edgeState.targetStrength - edgeState.currentStrength) * Math.min(1, dt * 3)
            const from = store.nodes.get(edgeState.edge.source)
            const to = store.nodes.get(edgeState.edge.target)
            if (!from || !to) continue
            const strength = edgeState.currentStrength
            if (strength < 0.02 && edgeState.targetStrength === 0) { store.edges.delete(key); continue }
            if (strength < 0.02 || from.alpha < 0.1 || to.alpha < 0.1) continue
            const near = (from.screenF + to.screenF) * 0.5
            const bright = focusId !== null && (edgeState.edge.source === focusId || edgeState.edge.target === focusId)
            const relatedEdge = focusId === null || bright
            const isSuiteEdge = edgeState.edge.kind === 'suite'
            const isLabelEdge = edgeState.edge.kind === 'label'
            // 同标签关系是“弱连接”，但必须看得见：原先 0.025 + 0.32×strength ≈ 0.08 透明度，
            // 在深色背景上几乎等于没有线。这里单独给 label 边一个可见基线。
            if (isLabelEdge) {
              ctx.globalAlpha = Math.min(0.78, (0.16 + strength * 0.9) * near) * (relatedEdge ? 1 : (isolateRef.current ? 0.03 : 0.18)) * (bright ? 1.3 : 1)
            } else {
              ctx.globalAlpha = Math.min(1, (0.025 + strength * 0.32) * near * (bright ? 1.9 : 1)) * (relatedEdge ? 1 : (isolateRef.current ? 0.02 : 0.1))
            }
            const strokeColor = isLabelEdge ? (palette.node2 || palette.edge) : (isSuiteEdge ? (palette.glow || palette.node) : (palette.edge || palette.node))
            if (strokeColor !== lastStroke) { ctx.strokeStyle = strokeColor; lastStroke = strokeColor }
            ctx.lineWidth = isLabelEdge
              ? (0.7 + strength * 2.4) * near
              : (0.2 + strength * (bright ? 2.4 : (isSuiteEdge ? 2.1 : 1.7))) * near
            const dash = isLabelEdge ? 'label' : (isSuiteEdge ? 'suite' : (edgeState.edge.kind === 'derived' ? 'derived' : ''))
            if (dash !== lastDash) {
              ctx.setLineDash(dash === 'label' ? [3, 5] : dash === 'suite' ? [5, 3] : dash === 'derived' ? [2, 3] : [])
              lastDash = dash
            }
            const blur = !isLabelEdge && bloom && bright ? (4 + strength * 10) * near : 0
            if (blur !== lastBlur) { ctx.shadowBlur = blur; lastBlur = blur }
            const shadow = edgeState.edge.kind === 'derived' ? palette.node2 : palette.glow
            if (shadow !== lastShadow) { ctx.shadowColor = shadow; lastShadow = shadow }
            ctx.beginPath()
            ctx.moveTo(from.screenX, from.screenY)
            ctx.lineTo(to.screenX, to.screenY)
            ctx.stroke()
            if (strength > 0.1) {
              const particles = edgeState.particles
              particles[0] = (particles[0] + dt * (0.05 + strength * 0.45) * (bright ? 1.7 : 1)) % 1
              if (pulses.length < 180 || bright) {
                const progress = particles[0]
                const dx = to.screenX - from.screenX
                const dy = to.screenY - from.screenY
                if (dx * dx + dy * dy > 1) {
                  const px = from.screenX + dx * progress
                  const py = from.screenY + dy * progress
                  pulses.push({
                    x: px,
                    y: py,
                    r: Math.max(0.7, (0.6 + strength * 1.3) * near),
                    alpha: Math.min(0.95, (0.22 + strength * 0.5) * near * (bright ? 1.35 : 1)),
                    color: bright ? palette.highlight : (palette.glow || palette.highlight),
                  })
                }
              }
            }
          }
          ctx.setLineDash([])
          ctx.shadowBlur = 0
          const tEdges = performance.now()
          if (pulses.length > 0) {
            ctx.save()
            ctx.globalCompositeOperation = 'lighter'
            // 能量包：外层柔光 + 中层色晕 + 白热核心，整体只有“点”那么大。
            for (const pulse of pulses) {
              ctx.fillStyle = pulse.color
              ctx.globalAlpha = Math.min(0.42, pulse.alpha * 0.16)
              ctx.beginPath()
              ctx.arc(pulse.x, pulse.y, pulse.r * 3.2, 0, Math.PI * 2)
              ctx.fill()
            }
            for (const pulse of pulses) {
              ctx.fillStyle = pulse.color
              ctx.globalAlpha = Math.min(0.62, pulse.alpha * 0.34)
              ctx.beginPath()
              ctx.arc(pulse.x, pulse.y, pulse.r * 1.85, 0, Math.PI * 2)
              ctx.fill()
            }
            for (const pulse of pulses) {
              ctx.fillStyle = pulse.color
              ctx.globalAlpha = pulse.alpha
              ctx.beginPath()
              ctx.arc(pulse.x, pulse.y, Math.max(0.6, pulse.r), 0, Math.PI * 2)
              ctx.fill()
              ctx.globalAlpha = Math.min(1, pulse.alpha * 0.9)
              ctx.fillStyle = '#ffffff'
              ctx.beginPath()
              ctx.arc(pulse.x, pulse.y, Math.max(0.45, pulse.r * 0.42), 0, Math.PI * 2)
              ctx.fill()
            }
            ctx.restore()
          }
          const tPulses = performance.now()
          const ordered = store.ordered || (store.ordered = [])
          ordered.length = 0
          for (const entry of store.nodes.values()) ordered.push(entry)
          ordered.sort((left, right) => right.depth - left.depth)
          let polyBudget = GRAPH_POLY_BUDGET
          for (const entry of ordered) {
            if (entry.alpha <= 0.01) { if (entry.targetAlpha === 0) store.nodes.delete(entry.node.id); continue }
            if (entry.screenX < -60 || entry.screenX > width + 60 || entry.screenY < -60 || entry.screenY > height + 60) continue
            const node = entry.node
            const isSelected = store.selected !== null && store.selected === node.id
            const glitchNode = glitch && (node.recent || isSelected)
            // 三类节点分开取色：原子=主色、主题=第二停靠点、技能=高亮色。
            // 这样主题渐变（多停靠点）才看得出来，不然图上一片单色。
            const color = node.kind === 'skill' ? (palette.highlight || palette.node) : node.kind === 'family' ? (palette.node2 || palette.node) : palette.node
            const energy = node.kind === 'experience' && Number.isFinite(node.energy) ? node.energy : 1
            const related = focusId === null || neighbors.has(node.id)
            const screenRadius = Math.max(0.4, entry.r * entry.screenF * (0.85 + entry.currentWeight * 0.3))
            const baseAlpha = entry.alpha * Math.min(1, 0.2 + entry.screenF * 0.85) * energy * (related ? 1 : (isolateRef.current && focusId !== null ? 0.06 : 0.3)) * (isSelected ? 1.2 : 1)
            // L3a：1px 左右的星点直接按绝对坐标画实心圆，省掉 save/translate/scale 与渐变。
            if (screenRadius <= 1.1 && !isSelected && !glitchNode) {
              ctx.globalAlpha = Math.max(0, Math.min(1, baseAlpha))
              ctx.fillStyle = color
              ctx.beginPath()
              ctx.arc(entry.screenX, entry.screenY, Math.max(0.5, screenRadius), 0, Math.PI * 2)
              ctx.fill()
              continue
            }
            // L3b：1–2.8px 的原子用预渲染贴图；逐颗 drawImage 仍按深度顺序合成，
            // 密集处的叠色和原来的径向渐变一致。
            if (node.kind === 'experience' && screenRadius > 1.1 && screenRadius <= 2.8 && !isSelected && !glitchNode) {
              const bucket = Math.round(screenRadius * 4) / 4
              let sprite = entry.sprite
              if (sprite === undefined || entry.spriteBucket !== bucket || entry.spriteColor !== color || entry.spriteDark !== palette.dark || entry.spritePalette !== palette.key) {
                sprite = atomSpriteFor(color, bucket, palette.dark)
                entry.sprite = sprite
                entry.spriteBucket = bucket
                entry.spriteColor = color
                entry.spriteDark = palette.dark
                entry.spritePalette = palette.key
              }
              if (sprite !== null) {
                ctx.globalAlpha = Math.max(0, Math.min(1, baseAlpha))
                ctx.drawImage(sprite.surface, entry.screenX - sprite.sizeCss / 2, entry.screenY - sprite.sizeCss / 2, sprite.sizeCss, sprite.sizeCss)
                continue
              }
            }
            const breathing = node.recent ? 1 + Math.sin(store.t * 1.8 + entry.phase) * 0.09 : 1 + Math.sin(store.t * 0.9 + entry.phase) * 0.02
            const alphaBase = baseAlpha * breathing
            const paint = (offsetX, offsetY, alphaMultiplier) => {
              ctx.save()
              ctx.translate(entry.screenX + offsetX, entry.screenY + offsetY)
              ctx.globalAlpha = Math.max(0, Math.min(1, alphaBase * alphaMultiplier))
              ctx.shadowBlur = 0
              ctx.shadowColor = 'transparent'
              ctx.scale(breathing, breathing)
              // 选中/闪烁的小节点仍走完整画法，保留光晕与重影。
              if (screenRadius <= 1.1) {
                ctx.fillStyle = color
                ctx.beginPath()
                ctx.arc(0, 0, Math.max(0.5, screenRadius), 0, Math.PI * 2)
                ctx.fill()
                ctx.restore()
                return
              }
              // 恒星感 = 白热星心 + 本体色 + 十字星芒 + 很淡的外晕。
              // 之前外晕太浓太大、星心用中间调，叠在一起就成一团发霉的污渍。
              const glowColor = palette.glow || color
              let style = entry.paintStyle
              if (style === undefined || entry.styleColor !== color || entry.stylePalette !== palette.key) {
                style = paintStyleFor(node, color, palette)
                entry.paintStyle = style
                entry.styleColor = color
                entry.stylePalette = palette.key
              }
              const hot = style.hot
              const sun = node.kind === 'root' ? (paletteKey === 'universe' ? GRAPH_SUN_UNIVERSE : paletteKey === 'cosmos' ? GRAPH_SUN_COSMOS : GRAPH_SUN_DEFAULT) : null
              const haloColor = sun ? sun.glow : glowColor
              const haloRadius = screenRadius * 2
              if (screenRadius > 2.6) {
                // 光晕和星芒用叠加混合：亮处更亮（星星是发光体），
                // 浅色主题上也不会叠出一片脏兮兮的暗晕。
                ctx.save()
                ctx.globalCompositeOperation = 'lighter'
                const haloBucket = Math.round(screenRadius * 2) / 2
                const haloDark = palette.dark ? 1 : 0
                let halo = entry.halo
                if (halo === undefined || entry.haloColor !== haloColor || entry.haloBucket !== haloBucket || entry.haloDark !== haloDark) {
                  halo = cachedRadial(`halo|${haloColor}|${haloDark}|${haloBucket}`, screenRadius * 0.34, haloRadius, () => [
                    [0, withAlpha(haloColor, 0.3)],
                    [0.42, withAlpha(haloColor, 0.1)],
                    [1, withAlpha(haloColor, 0)],
                  ])
                  entry.halo = halo
                  entry.haloColor = haloColor
                  entry.haloBucket = haloBucket
                  entry.haloDark = haloDark
                }
                ctx.fillStyle = halo
                ctx.beginPath()
                ctx.arc(0, 0, haloRadius, 0, Math.PI * 2)
                ctx.fill()
                // 小星点只给光晕，大一点的才加星芒，免得缩远后一片刺
                if (screenRadius > 3.8) drawStarFlare(ctx, screenRadius * 2.6, haloColor, 0.26)
                ctx.restore()
              }
              // 中心主星：外面一层日冕 + 8 条缓慢旋转的恒星芒，里面保留二十面体晶壳。
              if (node.kind === 'root') {
                const coronaKey = `corona|${sun.hot}|${sun.glow}|${Math.round(screenRadius * 2) / 2}`
                const corona = cachedRadial(coronaKey, screenRadius * 0.2, screenRadius * 4.6, () => [
                  [0, withAlpha(sun.hot, 0.36)],
                  [0.42, withAlpha(sun.glow, 0.16)],
                  [1, withAlpha(sun.glow, 0)],
                ])
                ctx.save()
                ctx.globalCompositeOperation = 'lighter'
                ctx.fillStyle = corona
                ctx.beginPath()
                ctx.arc(0, 0, screenRadius * 4.6, 0, Math.PI * 2)
                ctx.fill()
                if (paletteKey === 'universe') drawStarRays(ctx, screenRadius * 5.2, sun.ray, 0.5, entry.spinAngle * 0.35)
                else drawCameraSunBars(ctx, screenRadius, GRAPH_SUN_BAR, store.t)
                ctx.restore()
              }
              // 正多面体：发光线框 + 半透明面；技能/原子缩小后仍退回 2D 轮廓。
              const solid = graphSolidForNode(node)
              const polyMinRadius = node.kind === 'skill' ? 1.8 : 2.8
              // 主题主星 2D 化：全部主题都画正多面体会把预算顶到 76/80，画面也失去主次。
              // 只有「条数 ≥8 的大主题 / 选中 / 悬停」保留多面体，其余走六边形 + 光晕。
              const familyPoly = isSelected || store.hovered === node.id || (Number(node.count) || 0) >= 8
              const poly = solid && screenRadius > polyMinRadius && (node.kind === 'family' ? familyPoly : (node.kind === 'suite' || node.kind === 'root' || isSelected || node.kind === 'skill')) && (isSelected || polyBudget > 0)
              if (poly) {
                polyBudget -= 1
                drawPolyhedron(ctx, screenRadius * 1.55, color, solid, entry.spinAngle, {
                  faceAlpha: node.kind === 'root' ? 0.20 : node.kind === 'family' ? 0.38 : node.kind === 'skill' ? 0.42 : 0.42,
                  edgeAlpha: 0.95,
                  glow: true,
                })
                if (node.kind === 'root') {
                  const starKey = `star|${sun.hot}|${Math.round(screenRadius * 2) / 2}`
                  const starCore = cachedRadial(starKey, 0, screenRadius * 1.1, () => [
                    [0, 'rgba(255, 255, 255, 1)'],
                    [0.35, withAlpha(sun.hot, Math.min(1, 0.75 * STAR_CORE_BOOST))],
                    [1, withAlpha(sun.hot, 0)],
                  ])
                  ctx.save()
                  ctx.globalCompositeOperation = 'lighter'
                  ctx.fillStyle = starCore
                  ctx.beginPath()
                  ctx.arc(0, 0, screenRadius * 1.1, 0, Math.PI * 2)
                  ctx.fill()
                  // 白热核心再叠一层，中央光点大约亮 0.5 倍。
                  ctx.globalAlpha = 0.95
                  ctx.fillStyle = '#ffffff'
                  ctx.beginPath()
                  ctx.arc(0, 0, Math.max(1, screenRadius * 0.42), 0, Math.PI * 2)
                  ctx.fill()
                  ctx.restore()
                }
                if (screenRadius > 1.4) {
                  ctx.fillStyle = 'rgba(255, 255, 255, .95)'
                  ctx.beginPath()
                  ctx.arc(0, 0, Math.max(0.8, screenRadius * 0.32), 0, Math.PI * 2)
                  ctx.fill()
                }
                ctx.restore()
                return
              }
              const coreBucket = Math.round(screenRadius * 2) / 2
              const coreDark = palette.dark ? 1 : 0
              let core = entry.coreGradient
              if (core === undefined || entry.coreColor !== color || entry.coreHot !== hot || entry.coreBucket !== coreBucket || entry.coreDark !== coreDark) {
                core = cachedRadial(`core|${color}|${hot}|${coreDark}|${coreBucket}`, 0, Math.max(0.6, screenRadius), () => [
                  [0, withAlpha(hot, 0.98)],
                  [0.5, withAlpha(color, 0.96)],
                  // 边缘留一点实色，别糊成一团：星星是「亮点 + 星芒」，不是一团雾
                  [1, withAlpha(color, 0.72)],
                ])
                entry.coreGradient = core
                entry.coreColor = color
                entry.coreHot = hot
                entry.coreBucket = coreBucket
                entry.coreDark = coreDark
              }
              ctx.fillStyle = core
              ctx.strokeStyle = style.stroke
              ctx.lineWidth = isSelected ? 1.6 : 0.6
              drawGraphShape(ctx, screenRadius, node.kind)
              if (screenRadius > 1.6) {
                // 星心那一点高光：整颗星最亮的位置，定出「光源在中心」
                ctx.fillStyle = style.dot
                ctx.beginPath()
                ctx.arc(0, 0, Math.max(0.7, screenRadius * 0.34), 0, Math.PI * 2)
                ctx.fill()
              }
              if (node.kind === 'skill' || node.kind === 'suite') {
                ctx.beginPath()
                ctx.arc(0, 0, screenRadius * (node.kind === 'suite' ? 2.2 : 1.9), 0, Math.PI * 2)
                ctx.strokeStyle = color
                ctx.lineWidth = node.kind === 'suite' ? 1.1 : 0.9
                if (node.kind === 'suite') ctx.setLineDash([3, 2.4])
                ctx.stroke()
                if (node.kind === 'suite') ctx.setLineDash([])
              }
              ctx.restore()
            }
            paint(0, 0, 1)
            if (glitch && (node.recent || isSelected)) {
              ctx.save()
              ctx.globalCompositeOperation = 'lighter'
              paint(1.4, 0, 0.16)
              ctx.restore()
            }
            if (isSelected) {
              const phase = store.pulse % 1
              ctx.save()
              ctx.globalAlpha = (1 - phase) * 0.75
              ctx.strokeStyle = palette.highlight
              ctx.lineWidth = 1.2
              ctx.beginPath()
              ctx.arc(entry.screenX, entry.screenY, screenRadius + 8 + phase * 52, 0, Math.PI * 2)
              ctx.stroke()
              ctx.restore()
            }
          }
          const tNodes = performance.now()
          // 节点名默认关闭；开关打开才走标签布局与 measureText。
          if (showLabelsRef.current) {
          ctx.font = '11px ui-sans-serif, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif'
          const candidates = []
          const seenLabels = new Set()
          const addLabel = (entry, priority) => {
            if (!entry || entry.alpha < 0.1 || seenLabels.has(entry.node.id)) return
            seenLabels.add(entry.node.id)
            candidates.push({ entry, priority })
          }
          addLabel(store.selected === null ? null : store.nodes.get(store.selected), 0)
          addLabel(store.hovered === null ? null : store.nodes.get(store.hovered), 0)
          for (const entry of store.nodes.values()) {
            if (entry.node.kind === 'family') addLabel(entry, 1)
            else if (entry.node.kind === 'suite') addLabel(entry, 2)
            else if (entry.node.kind === 'experience' && entry.screenF > 1.05 && entry.currentWeight >= 0.5) addLabel(entry, 3)
          }
          candidates.sort((left, right) => left.priority - right.priority || right.entry.currentWeight - left.entry.currentWeight)
          const placedLabels = []
          let labelCount = 0
          for (const candidate of candidates) {
            if (labelCount >= 16) break
            const entry = candidate.entry
            const raw = String(entry.node.label || entry.node.id || '')
            if (raw === '') continue
            const label = raw.length > 26 ? `${raw.slice(0, 25)}…` : raw
            let textWidth = labelWidths.get(label)
            if (textWidth === undefined) {
              textWidth = ctx.measureText(label).width
              labelWidths.set(label, textWidth)
            }
            // 右半边的星把标签放到左侧，靠近边缘时不再被迫挤成一列；
            // 上下再给几档错位，主题多的时候也能尽量每个都露出来。
            const side = entry.screenX > width * 0.62 ? -1 : 1
            const rawX = entry.screenX + side * (Math.max(8, entry.r * entry.screenF) + 6) - (side < 0 ? textWidth : 0)
            const x = Math.max(6, Math.min(width - textWidth - 20, rawX))
            const yOffsets = [0, -22, 22, -44, 44]
            let box = null
            for (const offset of yOffsets) {
              const y = Math.max(6, Math.min(height - 30, entry.screenY - 10 + offset))
              const candidateBox = { x: x - 2, y: y - 2, w: textWidth + 18, h: 24 }
              if (placedLabels.some((other) => candidateBox.x < other.x + other.w && candidateBox.x + candidateBox.w > other.x && candidateBox.y < other.y + other.h && candidateBox.y + candidateBox.h > other.y)) continue
              box = candidateBox
              break
            }
            if (box === null) continue
            placedLabels.push(box)
            const y = box.y + 2
            labelCount += 1
            ctx.save()
            ctx.globalAlpha = 0.94
            ctx.fillStyle = palette.dark ? 'rgba(10, 14, 24, .86)' : 'rgba(255, 255, 255, .94)'
            ctx.strokeStyle = palette.dark ? 'rgba(255, 255, 255, .18)' : 'rgba(15, 23, 42, .14)'
            ctx.lineWidth = 1
            ctx.beginPath()
            if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, textWidth + 14, 20, 6)
            else ctx.rect(x, y, textWidth + 14, 20)
            ctx.fill()
            ctx.stroke()
            ctx.fillStyle = palette.dark ? '#f1f5f9' : '#0f172a'
            ctx.fillText(label, x + 7, y + 14)
            ctx.restore()
          }
          }
          ctx.globalAlpha = 1
          ctx.shadowBlur = 0
          const tLabels = performance.now()
          const frameMs = tLabels - frameStart
          frameTimes.push(frameMs)
          if (frameTimes.length > 120) frameTimes.shift()
          phaseAvg.project = phaseAvg.project * 0.9 + (tProject - frameStart) * 0.1
          phaseAvg.edges = phaseAvg.edges * 0.9 + (tEdges - tProject) * 0.1
          phaseAvg.pulses = phaseAvg.pulses * 0.9 + (tPulses - tEdges) * 0.1
          phaseAvg.nodes = phaseAvg.nodes * 0.9 + (tNodes - tPulses) * 0.1
          phaseAvg.labels = phaseAvg.labels * 0.9 + (tLabels - tNodes) * 0.1
          const frameCounts = opCounts ? { ...opCounts } : undefined
          if (frameCount % 30 === 0 && typeof window !== 'undefined') {
            const p50 = graphPercentile(frameTimes, 0.5)
            const p95 = graphPercentile(frameTimes, 0.95)
            const total = frameTimes.reduce((sum, value) => sum + value, 0)
            let tier = 'high'
            try { tier = localStorage.getItem('eng:graph-quality') || 'high' } catch { /* 隐私模式忽略 */ }
            const sample = {
              nodes: store.nodes.size,
              edges: store.edges.size,
              size: { width: Math.round(width), height: Math.round(height), dpr: Math.round(dpr * 100) / 100 },
              fps: Math.round(1000 / Math.max(1, total / Math.max(1, frameTimes.length))),
              p50: Math.round(p50 * 10) / 10,
              p95: Math.round(p95 * 10) / 10,
              frame: Math.round(frameMs * 10) / 10,
              phases: {
                project: Math.round(phaseAvg.project * 100) / 100,
                edges: Math.round(phaseAvg.edges * 100) / 100,
                pulses: Math.round(phaseAvg.pulses * 100) / 100,
                nodes: Math.round(phaseAvg.nodes * 100) / 100,
                labels: Math.round(phaseAvg.labels * 100) / 100,
              },
              counts: frameCounts,
              tier,
              at: Date.now(),
            }
            window.__engGraph = sample
            if (perfOn && Date.now() - (store.perfPostAt || 0) > 5000) {
              store.perfPostAt = Date.now()
              try { request('/graph-perf', { method: 'POST', body: sample }).catch(() => {}) } catch { /* 统计失败不影响画面 */ }
            }
          }
          if (opCounts) for (const key of Object.keys(opCounts)) delete opCounts[key]
          raf = requestAnimationFrame(draw)
        }
        raf = requestAnimationFrame(draw)
        return () => {
          cancelAnimationFrame(raf)
          window.removeEventListener('resize', onResize)
          document.removeEventListener('fullscreenchange', onFullscreen)
          window.removeEventListener('pointermove', onPointerMove)
          window.removeEventListener('pointerup', onPointerUp)
          if (themeObserver !== null) themeObserver.disconnect()
          if (visibilityObserver !== null) visibilityObserver.disconnect()
          canvas.removeEventListener('pointerdown', onPointerDown)
          canvas.removeEventListener('pointerleave', onPointerLeave)
          canvas.removeEventListener('wheel', onWheel)
          canvas.removeEventListener('touchstart', onTouchStart)
          canvas.removeEventListener('touchmove', onTouchMove)
          canvas.removeEventListener('touchend', onTouchEnd)
          canvas.removeEventListener('touchcancel', onTouchEnd)
        }
      }, [viewData, settings.data, paused])
      const surfaceStyle = paletteNow === 'universe'
        ? { background: 'radial-gradient(circle at 50% 45%, #0a2a3d 0%, #04121d 52%, #010307 100%)' }
        : paletteNow === 'cosmos'
        ? { background: 'radial-gradient(circle at 50% 42%, #1b264d 0%, #07142f 52%, #000714 100%)' }
        : paletteNow === 'codex' && surfaceNow === 'theme'
          ? { background: 'radial-gradient(circle at 50% 42%, #1a1438 0%, #0d0b26 55%, #050418 100%)' }
          : surfaceNow === 'dark'
            ? { background: '#0b1020' }
            : surfaceNow === 'light' ? { background: '#f6f8fc' } : undefined
      const familyNodes = graph.data && Array.isArray(graph.data.nodes) ? graph.data.nodes.filter((node) => node.kind === 'family') : []
      const kindLabels = { root: '根', family: '主题', experience: '原子' }
      const focusedFamilyNode = focusedFamily === null ? null : (familyNodes.find((node) => node.id === focusedFamily) || null)
      const graphSummary = graph.data && graph.data.summary ? graph.data.summary : null
      const zoomBy = (factor) => { if (zoomRef.current) zoomRef.current(factor) }
      const cycleNode = (direction) => {
        const nodes = (viewData && Array.isArray(viewData.nodes) ? viewData.nodes : []).filter((node) => node.kind !== 'root')
        if (nodes.length === 0) return
        const index = nodes.findIndex((node) => selection !== null && node.id === selection.id)
        const next = nodes[(index + direction + nodes.length) % nodes.length]
        selectNode(next)
      }
      // 0.44 D7：原本这里有两个各自绝对定位的浮层 —— .eng-graph-note 与 .eng-graph-detail
      // 都钉在 right:14 / bottom:14，选中节点时叠在一起。现在合成一张底部单卡：
      // 有选中就展开详情（note 降级为卡内一行），没选中才单独显示「已显示 N / M」。
      const noteRow = (graph.data && (graph.data.nodes.length > viewData.nodes.length || viewData.truncated || allowAll))
        ? h('div', { className: 'eng-graph-note' },
          h('span', null, `${focusedFamilyNode ? `只看「${focusedFamilyNode.label || focusedFamilyNode.id}」 · ` : ''}${allowAll && !viewData.truncated && viewData.nodes.length === graph.data.nodes.length
            ? `已显示全部 ${viewData.nodes.length} 个节点`
            : `已显示 ${viewData.nodes.length} / ${graph.data.nodes.length}${viewData.truncated ? `（上限 ${GRAPH_NODE_CAP}）` : ''}`}`),
          (viewData.truncated || allowAll)
            ? h('button', {
              type: 'button',
              className: 'eng-graph-note-btn',
              title: allowAll
                ? '恢复 1,200 节点上限'
                : (graph.data.nodes.length > GRAPH_NODE_CAP ? '大图可能掉帧：一次渲染全部节点' : '加载全部节点'),
              onClick: () => setAllowAll((value) => !value),
            }, allowAll ? `恢复 ${GRAPH_NODE_CAP}` : '加载全部')
            : null)
        : null

      return h('div', {
        ref: wrapRef,
        className: 'eng-graph-canvas-wrap',
        style: surfaceStyle,
        tabIndex: 0,
        role: 'group',
        'aria-label': 'GAM 记忆图谱关系图；方向键切换主题与原子，/ 搜索，+/- 缩放，0 适配，空格暂停',
        onKeyDown: (event) => {
          if (event.target && (event.target.tagName === 'INPUT' || event.target.tagName === 'BUTTON')) return
          if (event.key === '+' || event.key === '=') { zoomBy(0.9); event.preventDefault() }
          else if (event.key === '-') { zoomBy(1.1); event.preventDefault() }
          else if (event.key === '0') { if (fitRef.current) fitRef.current(); event.preventDefault() }
          else if (event.key === ' ') { setPaused((value) => !value); event.preventDefault() }
          else if (event.key === 'ArrowRight') { cycleNode(1); event.preventDefault() }
          else if (event.key === 'ArrowLeft') { cycleNode(-1); event.preventDefault() }
          else if (event.key === 'Escape') {
            if (panelOpen) { setPanelOpen(false); return }
            stateRef.current.selected = null
            setSelection(null)
            setIsolate(false)
          }
          else if (event.key === 'i' || event.key === 'I') { if (selection !== null) setIsolate((value) => !value) }
          else if (event.key === '/') { setPanelOpen(true); event.preventDefault() }
        },
      },
        h('canvas', { ref: canvasRef, className: 'eng-graph-canvas', 'aria-label': '3D 记忆海' }),
        h('div', { className: 'eng-graph-view-bar' },
          h('span', { className: 'eng-graph-view-tag' }, '关系图')),
        h('button', {
          className: 'eng-graph-fullscreen',
          type: 'button',
          title: fullscreen ? '退出全屏' : '全屏',
          'aria-label': fullscreen ? '退出全屏' : '全屏',
          'aria-pressed': fullscreen ? 'true' : 'false',
          onClick: toggleFullscreen,
        }, h(NavIcon, { name: fullscreen ? 'collapse' : 'expand' })),
        h('button', {
          className: 'eng-graph-drawer-toggle',
          type: 'button',
          'aria-expanded': panelOpen ? 'true' : 'false',
          'aria-controls': 'eng-graph-settings',
          title: '关系图设置（快捷键 / 搜索）',
          onClick: () => setPanelOpen((value) => !value),
        }, panelOpen ? '收起设置' : '关系图设置'),
        panelOpen ? h('div', {
          id: 'eng-graph-settings',
          className: 'eng-graph-drawer',
          role: 'dialog',
          'aria-label': '关系图设置',
          onKeyDown: (event) => { if (event.key === 'Escape') { setPanelOpen(false); event.stopPropagation() } },
        },
          h('div', { className: 'eng-graph-drawer-head' },
            h('strong', null, '关系图设置'),
            h('button', { type: 'button', className: 'eng-graph-drawer-close', onClick: () => setPanelOpen(false), 'aria-label': '关闭设置' }, '关闭')),
          h('div', { className: 'eng-graph-search' },
            h('input', {
              ref: searchRef,
              className: 'eng-input eng-graph-search-input',
              placeholder: '搜索节点（Enter 跳转）',
              value: query,
              onChange: (event) => setQuery(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter') {
                  if (searchHits[0]) { selectNode(searchHits[0]); setQuery('') }
                  event.preventDefault()
                } else if (event.key === 'Escape') { setQuery(''); setPanelOpen(false); event.stopPropagation() }
              },
            }),
            query.trim() !== '' ? h('div', { className: 'eng-graph-search-hits' },
              searchHits.length === 0
                ? h('div', { className: 'eng-muted', style: { padding: '6px 8px' } }, '没有匹配节点')
                : searchHits.map((node) => h('button', {
                  key: node.id,
                  type: 'button',
                  className: 'eng-graph-search-hit',
                  onClick: () => { selectNode(node); setQuery('') },
                }, `${node.label || node.id} · ${kindLabels[node.kind] || node.kind}`))) : null),
          h('div', { className: 'eng-graph-drawer-label' }, '筛选'),
          // 0.43 D3：单选筛选统一走 Segmented（chip 密度）。容器不再自己画边框，
          // 与设置页二级共用一套选中态。
          h(Segmented, {
            items: [['all', '全部'], ['family', '主题'], ['experience', '原子']].map(([key, label]) => ({ key, label })),
            value: kindFilter,
            onChange: setKindFilter,
            size: 'chip',
            semantic: 'filter',
            ariaLabel: '关系图节点筛选',
          }),

          h('div', { className: 'eng-graph-drawer-label' }, '视图'),
          h('div', { className: 'eng-graph-filters', role: 'group', 'aria-label': '关系图视图' },
            h('button', { type: 'button', onClick: () => { if (fitRef.current) fitRef.current() } }, '适配视图'),
            h('button', { type: 'button', 'data-active': paused ? 'true' : 'false', onClick: () => setPaused((value) => !value) }, paused ? '继续旋转' : '暂停旋转'),
            h('button', { type: 'button', 'data-active': simple ? 'true' : 'false', 'aria-pressed': simple ? 'true' : 'false', onClick: () => setSimple((value) => !value) }, '精简视图'),
            h('button', { type: 'button', title: '显示节点名（默认关闭，按本机记忆）', 'data-active': showLabels ? 'true' : 'false', 'aria-pressed': showLabels ? 'true' : 'false', onClick: toggleLabels }, '显示节点名'),
            selection === null ? null : h('button', { type: 'button', 'data-active': isolate ? 'true' : 'false', 'aria-pressed': isolate ? 'true' : 'false', onClick: () => setIsolate((value) => !value) }, isolate ? '显示全部' : '只看邻居')),
          h('div', { className: 'eng-graph-drawer-label' }, '图例'),
          graphSummary ? h('div', { className: 'eng-muted' },
            graphSummary.families + ' 个主题 · ' + graphSummary.experiences + ' 条原子 · 只画根 → 主题 → 原子') : null,
          h('div', { className: 'eng-graph-legend-inline' }, familyNodes.slice(0, 10).map((node) => h('button', {
            key: node.id,
            type: 'button',
            className: 'eng-graph-legend-btn',
            'data-active': focusedFamily === node.id ? 'true' : 'false',
            'aria-pressed': focusedFamily === node.id ? 'true' : 'false',
            title: '只看「' + (node.label || node.id) + '」：本主题 + 它的原子 + 相关边（再点一次恢复）',
            onClick: () => setFocusedFamily((current) => (current === node.id ? null : node.id)),
          },
          h('span', { className: 'eng-legend-dot' }),
          h('span', { className: 'eng-row-intent', title: node.label }, node.label || node.id),
          h('span', { className: 'eng-mono' }, String(node.count || 0))))),
          h('div', { className: 'eng-graph-drawer-label' }, '外观'),
          h(Segmented, {
            items: [['theme', '跟随主题'], ['light', '浅色'], ['dark', '深色']].map(([key, label]) => ({ key, label })),
            value: surfaceNow,
            onChange: pickSurface,
            size: 'chip',
            semantic: 'filter',
            ariaLabel: '关系图背景深浅',
          }),
          h(Segmented, {
            items: [['codex', '默认主题'], ['universe', '超能量体'], ['cosmos', '宇宙'], ['dsh', '跟随主题']].map(([key, label]) => ({ key, label })),
            value: paletteNow,
            onChange: pickPalette,
            size: 'chip',
            semantic: 'filter',
            ariaLabel: '关系图配色',
          })) : null,
        h('ul', { className: 'eng-visually-hidden', 'aria-label': '关系图节点列表' },
          (viewData && Array.isArray(viewData.nodes) ? viewData.nodes : [])
            .filter((node) => node.kind !== 'root')
            .slice(0, 300)
            .map((node) => h('li', { key: node.id },
              h('button', { type: 'button', onClick: () => selectNode(node) }, `${node.label || node.id}（${kindLabels[node.kind] || node.kind}）`)))),
        graph.error
          ? h('div', { className: 'eng-graph-error' },
            h(Banner, { bad: true }, graph.error))
          : null,
        selection === null ? noteRow : h('div', { className: 'eng-graph-detail' },
          h('div', { className: 'eng-graph-detail-meta' }, h(Badge, { tone: selection.kind === 'skill' ? 'warn' : selection.kind === 'suite' ? 'brand' : selection.kind === 'family' ? 'brand' : 'muted' }, kindLabels[selection.kind] || selection.kind)),
          h('h3', { className: 'eng-graph-detail-title' }, selection.label || selection.id),
          h('dl', { className: 'eng-kv' },


            selection.kind === 'skill' ? h('dt', null, '使用') : null,
            selection.kind === 'skill' ? h('dd', null, `uses ${selection.uses || 0} · helped ${selection.helped || 0} · hurt ${selection.hurt || 0}`) : null,
            selection.kind === 'skill' && (selection.childCount || 0) > 0 ? h('dt', null, '子技能') : null,
            selection.kind === 'skill' && (selection.childCount || 0) > 0 ? h('dd', null, String(selection.childCount)) : null,
            selection.kind === 'suite' ? h('dt', null, '子技能数') : null,
            selection.kind === 'suite' ? h('dd', null, String(selection.count || 0)) : null,
            selection.kind === 'family' ? h('dt', null, '原子数') : null,
            selection.kind === 'family' ? h('dd', null, String(selection.count || 0)) : null,
            h('dt', null, 'id'), h('dd', { className: 'eng-mono' }, selection.kind === 'family' ? graphFamilyNameOf(selection.id) : (selection.experienceId || String(selection.id || '').replace(/^(exp|skill|suite):/, '')))),
          noteRow === null ? null : h('div', { className: 'eng-graph-detail-note' }, noteRow),
          onOpen !== null && selection.kind === 'experience' && selection.experienceId
            ? h('button', {
              type: 'button',
              className: 'eng-graph-detail-open',
              onClick: () => onOpen(selection.experienceId),
            }, '查看记忆预览')
            : null))
    }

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
        h('div', { className: 'eng-muted eng-section-note' }, '只动本来就不参与召回的数据：历史用法日志折叠成按天汇总，已取代/已删除的行移进 archive/（可还原），技能历史只留最近几份；活跃记忆一条不删。有 git 仓库时先自动提交一次再动手。'),
        plan.error
          ? h('div', { className: 'eng-bad-text' }, '清单读取失败：' + plan.error)
          : h('dl', { className: 'eng-kv' },
            h('dt', null, '数据占用'), h('dd', null, fmtBytes(total.bytes || 0) + ' · ' + (total.files || 0) + ' 个文件'),
            h('dt', null, '用法日志'), h('dd', null, '可折叠 ' + (usage.fold || 0) + ' 条 · 保留 ' + (usage.keep || 0) + ' 条（阈值 ' + (policy.usageDays === undefined ? 30 : policy.usageDays) + ' 天）'),
            h('dt', null, '已归档记忆'), h('dd', null, '可归档 ' + (archive.count || 0) + ' 条 · 活跃 ' + (archive.active || 0) + ' 条不动（阈值 ' + (policy.archiveDays === undefined ? 90 : policy.archiveDays) + ' 天）'),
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
            ? `（用本地覆盖了远端${result.backupRef ? `；远端先前的 HEAD 已备份 ${result.backupRef}` : ''}）`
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
            ? `（用本地覆盖了远端${result.backupRef ? `；远端先前的 HEAD 已备份 ${result.backupRef}` : ''}）`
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
            // 未保存过的项按字段声明的默认值显示（如「自动沉淀回合」0.51 起默认开），而不是一律显示关。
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
        // 通用反馈：不论哪个分区的按钮，回执都固定显示在导航正下方。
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
            h('dt', null, '先前数据文件（回退）'), h('dd', { className: 'eng-mono' }, data.file || '—'),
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
                h('dt', null, '冷存储'), h('dd', null, Number(storage.coldFiles) > 0 ? `${storage.coldFiles} 个文件 · ${fmtBytes(storage.coldBytes)}` : '暂无（安全阀未触发）'),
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
          h('div', { className: 'eng-muted', style: { marginBottom: 10 } }, '记忆图谱关系星图的主题/配色/旋转/泛光/浮尘在「界面与记忆图谱」里切换；内核算力参数保存后动态生效。GAM 流水线开关与图谱计数见下方只读状态卡（「沉淀候选」开关已移除，避免与流水线共用 consolidation 键）。'),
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
        // 这类内核词，它们只在「排查为什么某条记忆没落盘」时才有意义。
        h('div', { className: 'eng-card eng-detail' },
          h('h3', { className: 'eng-detail-title' }, '存储结构'),
          h('div', { className: 'eng-muted eng-section-note' }, '文件的真实分布。平时不用看，排查「某条记忆为什么没落盘」时才需要。'),
          storage === null
            ? h('div', { className: 'eng-muted' }, '暂无存储信息')
            : storage.layout === 'family-flat'
              ? h('div', { className: 'eng-storage-grid' },
                storageCell('清单', fmtBytes(storage.manifestBytes), '一张索引表：有哪些记忆分片、各在哪个文件'),
                storageCell('记忆分片', `${storage.familyFiles || 0} 个`, fmtBytes(storage.familyBytes)),
                storageCell('查找索引', `${storage.indexFiles || 0} 个`, fmtBytes(storage.indexBytes)),
                storageCell('冷存储', Number(storage.coldFiles) > 0 ? fmtBytes(storage.coldBytes) : '暂无', Number(storage.coldFiles) > 0 ? `${storage.coldFiles} 个文件` : '容量安全阀未触发'))
              : storage.layout === 'family'
                ? h('div', { className: 'eng-storage-grid' },
                  storageCell('清单', fmtBytes(storage.manifestBytes), '分片清单'),
                  storageCell('记忆分片', `${storage.familyFiles || 0} 个`, fmtBytes(storage.familyBytes)),
                  storageCell('冷存储', Number(storage.coldFiles) > 0 ? fmtBytes(storage.coldBytes) : '暂无', Number(storage.coldFiles) > 0 ? `${storage.coldFiles} 个文件` : '容量安全阀未触发'))
                : h('div', { className: 'eng-muted' }, '仍是单文件布局：请先迁移到分片布局，这里只展示新口径。'),
          storage !== null && (storage.layout === 'family' || storage.layout === 'family-flat')
            ? h('div', { className: 'eng-muted eng-section-note' }, `总计 ${fmtBytes(storage.totalBytes)} · ${storage.fileCount || 0} 个文件 · 分片 ${storage.familyFiles || 0}`)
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
            h('dt', null, '先前数据文件（回退）'), h('dd', { className: 'eng-mono' }, data.file || '—'),
            h('dt', null, '该文件大小'), h('dd', null, fmtBytes(data.bytes)),
            h('dt', null, '运行中版本'), h('dd', null, data.version || '—'),
            h('dt', null, '已装版本'), h('dd', null, versions !== null && versions.installed ? versions.installed : '—'),
            h('dt', null, '被动召回'), h('dd', null, runtime !== null && runtime.passiveMode ? runtime.passiveMode : '—'),
            h('dt', null, '已注册工具'), h('dd', { className: 'eng-mono' }, runtime !== null && Array.isArray(runtime.toolNames) && runtime.toolNames.length > 0 ? `${runtime.toolNames.length} 个 · ${runtime.toolNames.join(' / ')}` : '—'),
            h('dt', null, '缺件'), h('dd', null, runtime !== null && Array.isArray(runtime.missing) && runtime.missing.length > 0 ? runtime.missing.join(' / ') : '无'),
            h('dt', null, '启动耗时'), h('dd', null, runtime !== null && Number(runtime.bootMs) > 0 ? `${runtime.bootMs} ms` : '—')))
        ] : null))
    }

    /**
     * 对象链视图已随 GAM 口径收编退场：控制台不再提供这一页，
     * Console 对本文件的引用由 route-a 同步删除（95-entry 的导出同理）。
     * 这里保留空壳组件，防止合并窗口期出现「挂载对象页组件」未定义的运行时错误。
     */
    function Objects() {
      return null
    }
    /**
     * 一级导航（GAM 口径，七项）。每项四位：`[id, 标签, 图标, 进不进导航]`。
     * 第 4 位写 `false` 表示「路由保留、但不占导航位置」：目前只有标签分级一项。
     * 顺序即显示顺序；分组的先后由 NAV_GROUPS 决定。
     */
    const NAV = [
      ['overview', '首页', 'overview'],
      ['graph', '记忆图谱', 'graph'],
      ['recall', '检索', 'search'],
      ['experiences', '记忆', 'book'],
      ['skills', '技能', 'spark'],
      ['usage', '使用统计', 'clock'],
      ['settings', '设置', 'gear'],
      // 下面这条只保留路由：深链、命令面板仍然能到，只是不进左侧导航。
      ['tags', '分类与标签', 'layers', false],
    ]

    /** 导航两组：日常做的事 + 系统类两项。 */
    const NAV_GROUPS = [
      ['主区', ['overview', 'graph', 'recall', 'experiences', 'skills']],
      ['系统', ['usage', 'settings']],
    ]

    /** 导航项的 hover 解释：让人不必先学内核词（0.42 D8）。 */
    const NAV_HINTS = {
      overview: '今天要处理什么、记忆图谱与复核积压怎么样',
      graph: 'GAM 记忆图谱：主题 / 原子 / 关系边同一张三维星图',
      recall: '按意图检索记忆，同时读取图谱里的会话记忆',
      experiences: '只读 GAM 层级预览（主题 → 原子）',
      skills: '从记忆里沉淀出来、可直接复用的做法',
      usage: '被检索、被用到的使用情况',
      settings: '存储位置、备份、内核参数、分类与标签',
    }

    /**
     * 术语表（0.43 D8）：内核词的一句人话。
     * 只在这些词「第一次出现在用户眼前」的地方挂 title —— 导航项、详情里的可靠度、
     * 设置的分类与标签。不铺满全站，否则每个数字都挂一个说明反而更吵。
     */
    const GLOSSARY = {
      skill: '技能：从记忆里沉淀出来、可以直接复用的做法',
      tags: '分类与标签：给记忆贴的记号，用来分面筛选（方向 / 主题 / 质量）',
      theme: '主题：GAM 里一批原子的上位概括，回答「这段记忆在讲什么」',
      atomic: '原子：GAM 里单条可检索的记忆，通常来自一段会话',
      pointer: '关系边：把原子/主题连到来源事件、页或其他节点的边，带角色与置信度',
      page: '来源页：记忆落在会话的哪一页（page）',
      coverage: '覆盖率：检索打分里意图被候选覆盖的比例（算法词，不在图谱页展示）',
    }

    /**
     * 记忆页的视图（GAM 口径）：只读层级预览，由 `Segmented` 统一渲染，这里只留数据。
     */
    const EXPERIENCE_VIEWS = [
      { key: 'layers', label: '层级', title: '只读 GAM 层级预览（主题 → 原子）' },
    ]

    const PageBoundary = React.Component
      ? class PageBoundary extends React.Component {
          constructor(props) {
            super(props)
            this.state = { error: null }
          }
          static getDerivedStateFromError(error) {
            return { error }
          }
          render() {
            if (this.state.error !== null) {
              return h('div', { className: 'eng-banner eng-banner-bad' }, `页面渲染出错：${this.state.error && this.state.error.message ? this.state.error.message : String(this.state.error)}`)
            }
            return this.props.children
          }
        }
      : (props) => props.children

    function Console() {
      /**
       * 深链 → 路由的唯一映射点（GAM 口径）。
       * 已删路由与手工入口深链统一在这里折回，别处只吃规范化输出。
       */
      const normalizeHash = (name, params) => {
        const typeId = String(params.get('type') || '')
        const family = String(params.get('family') || '')
        // GAM 口径：已删路由的深链统一折回记忆层级页。
        const route = name === 'types' || name === 'families' || name === 'objects' || name === 'cold' ? 'experiences' : name
        // GAM 口径：手工入口深链折回首页（挂载后另有「记忆由会话自动沉淀」提示）。
        if (route === 'record') return { tab: 'overview', typeId: '', family: '' }
        // GAM 口径：标签分级收进设置 → 分类与标签。
        if (route === 'tags') return { tab: 'settings', typeId: '', family: '', section: 'tags' }
        return { tab: route, typeId, family }
      }
      const readHashState = () => {
        try {
          if (typeof location === 'undefined' || typeof location.hash !== 'string') return null
          const raw = location.hash.replace(/^#/, '')
          if (raw === '') return null
          const [name, query = ''] = raw.split('?')
          if (name === '') return null
          return normalizeHash(name, new URLSearchParams(query))
        } catch { return null }
      }
      const initialHash = readHashState()
      const [tab, setTab] = useState(initialHash === null ? 'overview' : initialHash.tab)
      // 记忆页筛选（GAM 口径只读层级预览不再分视图），跟 tab 放进相邻的 state 块
      // （`pages-smoke` 的桩按前三个 useState 的位置注入 tab/筛选）。
      const [expFilters, setExpFilters] = useState({
        typeId: initialHash === null ? '' : initialHash.typeId,
        family: initialHash === null ? '' : initialHash.family,
      })
      // 渲染桩/极端情况下 state 可能是 null：统一兜底，避免整页崩。
      const safeFilters = expFilters === null || typeof expFilters !== 'object' ? { typeId: '', family: '' } : { typeId: '', family: '', ...expFilters }
      // `#tags` 深链进来时一次性定位到设置的「分类与标签」；之后 Settings 自己管 section。
      const deepLinkSection = initialHash !== null && initialHash.section ? initialHash.section : undefined
      const [focusId, setFocusId] = useState(null)
      const [density] = useState(() => {
        try { return localStorage.getItem('eng:density') === 'compact' ? 'compact' : 'comfortable' } catch { return 'comfortable' }
      })
      const [recallSeed, setRecallSeed] = useState('')
      const rootRef = useRef(null)
      const [fitHeight, setFitHeight] = useState(null)
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [refreshing, setRefreshing] = useState(false)
      const [importNotice, setImportNotice] = useState('')
      const [refreshedAt, setRefreshedAt] = useState('')
      const [reloadToken, setReloadToken] = useState(0)
      // 当前页与筛选条件写进 URL hash，刷新/深链接可还原（不占用 Graph 的 location.search）。
      useEffect(() => {
        if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') return
        const params = new URLSearchParams()
        if (safeFilters.family !== '') params.set('family', safeFilters.family)
        if (safeFilters.typeId !== '') params.set('type', safeFilters.typeId)
        const query = params.toString() === '' ? '' : '?' + params.toString()
        const next = '#' + tab + query
        if (window.location.hash !== next) window.history.replaceState(null, '', next)
      }, [tab, safeFilters])
      useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
        const onHash = () => {
          let name = ''
          try { name = String(location.hash || '').replace(/^#/, '').split('?')[0] } catch { name = '' }
          const parsed = readHashState()
          if (parsed === null) return
          // 手工入口深链折回首页：顺带提示记忆由会话自动沉淀。
          if (name === 'record') toast('记忆由会话自动沉淀')
          setTab(parsed.tab)
          setExpFilters({ typeId: parsed.typeId, family: parsed.family })
        }
        window.addEventListener('hashchange', onHash)
        return () => window.removeEventListener('hashchange', onHash)
      }, [])
      // GAM 口径：初次带 #record 深链进来时折回首页并提示一次。
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        try {
          const raw = String(window.location.hash || '').replace(/^#/, '').split('?')[0]
          if (raw !== 'record') return undefined
          const timer = setTimeout(() => toast('记忆由会话自动沉淀'), 120)
          return () => clearTimeout(timer)
        } catch { return undefined }
      }, [])
      // 「添加技能」弹层：只在技能页出现，放在顶部右侧、版本号左边。
      const [importOpen, setImportOpen] = useState(false)
      const [paletteOpen, setPaletteOpen] = useState(false)
      const [shortcutsOpen, setShortcutsOpen] = useState(false)
      const [toasts, setToasts] = useState([])
      const loadState = useCallback(async () => {
        try {
          setState(await request('/state'))
          setError('')
        } catch (caught) {
          setError(caught.message || String(caught))
        }
      }, [])
      useEffect(() => { loadState() }, [loadState])
      // 顶部「刷新」= 重新拉整体状态 + 重挂当前页（页面自己的列表随之重新请求），
      // 并且必须给出可见回执：按钮转「刷新中…」、完成后显示「已刷新 hh:mm:ss」。
      const refreshAll = useCallback(async () => {
        setRefreshing(true)
        try {
          await loadState()
          setRefreshedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
          // 不重挂页面：各页监听 eng-refresh 自己 reload，选中与滚动都保留。
          if (typeof window !== 'undefined') window.dispatchEvent(new Event('eng-refresh'))
        } finally {
          setRefreshing(false)
        }
      }, [loadState])
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const handler = (event) => {
          const detail = event && event.detail ? event.detail : {}
          const id = `${Date.now()}-${Math.random()}`
          const item = { id, message: String(detail.message || ''), tone: detail.tone === 'bad' ? 'bad' : 'ok' }
          setToasts((previous) => [...previous, item].slice(-3))
          setTimeout(() => setToasts((previous) => previous.filter((toastItem) => toastItem.id !== id)), 4000)
        }
        window.addEventListener('eng-toast', handler)
        return () => window.removeEventListener('eng-toast', handler)
      }, [])
      const goRef = useRef(0)
      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const handler = (event) => {
          const tag = event.target && event.target.tagName ? String(event.target.tagName) : ''
          const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(tag)
          if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'k') {
            event.preventDefault()
            setPaletteOpen((open) => !open)
            return
          }
          if (event.key === 'Escape') {
            setPaletteOpen(false)
            setShortcutsOpen(false)
            return
          }
          if (typing) return
          if (event.key === '?') {
            event.preventDefault()
            setShortcutsOpen(true)
            return
          }
          if (event.shiftKey && String(event.key).toLowerCase() === 'r') {
            event.preventDefault()
            refreshAll()
            return
          }
          if (String(event.key).toLowerCase() === 'g') {
            goRef.current = Date.now()
            return
          }
          if (Date.now() - goRef.current < 1200) {
            // GAM 口径的导航快捷键：只覆盖现存页面。
            const map = { o: 'overview', e: 'experiences', r: 'recall', s: 'skills', u: 'usage', ',': 'settings' }
            const target = map[String(event.key).toLowerCase()]
            if (target !== undefined) {
              event.preventDefault()
              goRef.current = 0
              go(target)
            }
          }
        }
        window.addEventListener('keydown', handler)
        return () => window.removeEventListener('keydown', handler)
      }, [refreshAll])
      useEffect(() => {
        const measure = () => {
          const node = rootRef.current
          if (node === null || typeof window === 'undefined') return
          const top = node.getBoundingClientRect().top
          const available = Math.max(320, Math.round(window.innerHeight - top - 6))
          setFitHeight(available)
        }
        measure()
        window.addEventListener('resize', measure)
        let observer = null
        try {
          observer = new ResizeObserver(measure)
          if (rootRef.current !== null && rootRef.current.parentElement !== null) observer.observe(rootRef.current.parentElement)
        } catch {
          observer = null
        }
        return () => {
          window.removeEventListener('resize', measure)
          if (observer !== null) observer.disconnect()
        }
      }, [])
      // 主题强调色：默认皮肤用 DSH 蓝，彩色主题跟随 brand-primary；主题切换时重算。
      useEffect(() => {
        const node = rootRef.current
        if (node === null || typeof document === 'undefined' || typeof getComputedStyle !== 'function') return undefined
        const apply = () => {
          try {
            const probe = document.createElement('span')
            probe.style.display = 'none'
            node.appendChild(probe)
            probe.style.color = 'var(--dsw-alias-brand-primary)'
            const brand = (getComputedStyle(probe).color.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number)
            const body = document.body
            const isDark = Boolean(body && (body.hasAttribute('data-ds-dark-theme') || body.getAttribute('data-theme') === 'dark'))
              || Boolean(document.documentElement && document.documentElement.getAttribute('data-theme') === 'dark')
            const accent = pickAccent(brand, isDark)
            node.style.setProperty('--eng-accent', accent)
            node.style.setProperty('--eng-accent-fill', accent)
            probe.style.color = 'var(--eng-accent-strong)'
            const fill = (getComputedStyle(probe).color.match(/\d+(\.\d+)?/g) || []).slice(0, 3).map(Number)
            probe.remove()
            if (fill.length < 3) return
            const [r, g, b] = fill.map((value) => {
              const channel = value / 255
              return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)
            })
            const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
            node.style.setProperty('--eng-on-brand', lum > 0.19 ? '#0d0f12' : '#ffffff')
          } catch {
            // 拿不到主题色就保留 CSS 默认（DSH 蓝 + 白字）
          }
        }
        apply()
        if (typeof MutationObserver !== 'function') return undefined
        const observers = []
        const observe = (target, options) => {
          if (target === null || target === undefined) return
          const observer = new MutationObserver(apply)
          observer.observe(target, options)
          observers.push(observer)
        }
        // 主题可能改 html/body 的任意属性（如 data-dsh-cyrene / data-cyrene-skin），不能只盯 class/style。
        observe(document.documentElement, { attributes: true })
        observe(document.body, { attributes: true })
        observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'media'] })
        return () => { for (const observer of observers) observer.disconnect() }
      }, [])
      const counts = {
        experiences: state ? state.totals.visible : null,
        skills: state ? state.totals.skills : null,
        usage: state && state.usage ? state.usage.total : null,
      }
      // GAM 口径：导航只排 `entry[3] !== false` 的项；已删路由不再进导航。
      const navItems = NAV_GROUPS
        .flatMap(([, ids]) => ids)
        .map((id) => NAV.find((entry) => entry[0] === id))
        .filter((entry) => entry !== undefined && entry[3] !== false)
        .filter((entry) => entry[0] !== 'skills' || ENG_UI_FLAGS.legacySkillsPage !== false)
      // GAM 口径：导航只切页（只读层级预览是记忆页的唯一视图）。命令面板与 g 快捷键都走这里。
      const go = (next) => {
        setTab(next)
      }
      const content = (() => {
        if (tab === 'overview') return h(Overview, { state, onGo: go, onChanged: loadState, onOpen: (id) => { setFocusId(id); setTab('experiences') } })
        // 关系图详情卡里的「在记忆里打开」：跳记忆页并选中这一条（0.44 D7）。
        if (tab === 'graph') return h(Graph, { onOpen: (id) => { setFocusId(id); setTab('experiences') } })
        if (tab === 'experiences') return h(Experiences, {
          key: 'exp-' + safeFilters.typeId + '|' + safeFilters.family,
          state,
          focusId,
          seedFilters: safeFilters,
          onChanged: loadState,
          // 从图谱详情点进一条具体记忆：带上筛选定位。
          onFamily: (typeId, family) => setExpFilters({ typeId: typeId || '', family: family || '' }),
          onSearch: (value) => { setRecallSeed(value); setTab('recall') },
        })
        if (tab === 'recall') return h(Recall, { seed: recallSeed })
        if (tab === 'skills') return h(Skills, { onChanged: loadState })
        if (tab === 'tags') return h(Settings, { onChanged: loadState, section: 'tags' })
        if (tab === 'usage') return h(Usage)
        return h(Settings, { onChanged: loadState, section: deepLinkSection })
      })()
      const source = state && state.source
      const paletteItems = [
        ...NAV.filter(([id]) => id !== 'skills' || ENG_UI_FLAGS.legacySkillsPage !== false).map(([id, label]) => ({ id: `go-${id}`, group: '前往', label, run: () => go(id) })),
        { id: 'recall', group: '动作', label: '检索召回', run: () => setTab('recall') },
        { id: 'import-skill', group: '动作', label: '添加技能', run: () => { setTab('skills'); setImportOpen(true) } },
        { id: 'refresh-page', group: '动作', label: '刷新当前页', run: () => { loadState(); if (typeof window !== 'undefined') window.dispatchEvent(new Event('eng-refresh')); toast('已刷新') } },
        { id: 'reload-all', group: '工具', label: '重新加载全部页面', run: () => { loadState(); setReloadToken((token) => token + 1); toast('已重新加载') } },
        { id: 'copy-dir', group: '工具', label: '复制数据目录', run: () => { try { if (state && typeof navigator !== 'undefined' && navigator.clipboard) navigator.clipboard.writeText(state.dataDir || ''); toast('已复制数据目录') } catch { toast('复制失败', 'bad') } } },
        { id: 'shortcuts', group: '工具', label: '查看快捷键', run: () => setShortcutsOpen(true) },
      ]
      function navButton([id, label, icon]) {
        return h('button', {
          key: id,
          type: 'button',
          className: 'eng-nav-item',
          'data-active': tab === id ? 'true' : 'false',
          title: NAV_HINTS[id] || label,
          onClick: () => go(id),
        }, h(NavIcon, { name: icon }), label, counts[id] === null || counts[id] === undefined ? null : h('span', { className: 'eng-nav-count' }, String(counts[id])))
      }
      const currentNav = NAV.find((entry) => entry[0] === tab)
      const pageLabel = currentNav ? currentNav[1] : TITLE
      const brandMark = h(EngramGlyph, { size: 20 })
      // 页头（0.43 D2）：标题 + 本页一句话说明 + 本页主操作。
      // 「添加技能」以前靠 `tab === 'skills'` 拼进全局顶栏，现在它是技能页自己的主操作。
      const headerActions = [
        tab === 'skills' ? h(Button, { key: 'add-skill', small: true, kind: 'primary', onClick: () => setImportOpen(true), title: '从外部导入一条技能（会开一个临时模型会话做分类/标签/排序）' }, '添加技能') : null,

      ].filter((node) => node !== null)
      return h('div', { className: 'eng-app', 'data-density': density, ref: rootRef, style: fitHeight === null ? undefined : { height: `${fitHeight}px` } },
        h('div', { className: 'eng-body' },
          h('header', { className: 'eng-top' },
            h('div', { className: 'eng-brand' },
              h('span', { className: 'eng-brand-mark', title: state ? '数据目录：' + state.dataDir : '' }, brandMark),
              h('div', { className: 'eng-brand-text' },
                h('div', { className: 'eng-brand-name' }, TITLE),
                h('div', { className: 'eng-brand-sub' }, 'GAM 记忆图谱 · 记忆与技能'))),
            h('div', { className: 'eng-toolbar' },
              h('button', {
                key: 'search',
                type: 'button',
                className: 'eng-search',
                title: '搜索与命令（Ctrl / ⌘ + K）',
                onClick: () => setPaletteOpen(true),
              }, h(NavIcon, { name: 'search' }), h('span', { className: 'eng-search-text' }, '搜索记忆、技能、页面…'), h(Kbd, null, '⌘K')),
              h('button', { key: 'help', type: 'button', className: 'eng-icon-btn', title: '快捷键与术语（?）', onClick: () => setShortcutsOpen(true) }, '?'),
              source && source.mode === 'mock' ? h(Badge, { key: 'mock', tone: 'warn', title: '当前读的是示例数据，不是真实库' }, '示例数据') : null,
              h(Button, { key: 'refresh', small: true, disabled: refreshing, onClick: refreshAll, title: refreshedAt ? '最近刷新 ' + refreshedAt + '（Shift + R）' : '重新拉取数据（Shift + R）' }, refreshing ? '刷新中…' : '刷新'))),
          h('nav', { className: 'eng-tabbar', 'aria-label': '主导航' }, navItems.map(navButton)),
          h('main', { className: 'eng-main' },
          h('div', {
            className: tab === 'graph' ? 'eng-content eng-content-full' : 'eng-content',
            'data-fill': tab === 'graph' ? 'false' : 'true',
          },
            // 页头进内容区、跟内容一起滚：顶部只留品牌行 + 页签，视觉重心交给区块本身。
            tab === 'graph' ? null : h('div', { className: 'eng-page-head-wrap' },
              h(PageHeader, { title: pageLabel, desc: NAV_HINTS[tab] || '', actions: headerActions })),
            error ? h(Banner, { bad: true }, error) : null,
            state && state.notice ? h(Banner, null, state.notice) : null,
            importNotice ? h(Banner, null, importNotice) : null,
            h(PageBoundary, { key: `${tab}:${reloadToken}` }, content)))),
        importOpen
          ? h(ImportSkillDialog, {
            // 用户要的是「装完弹窗就消失」：导入成功 → 关弹窗 + 刷新列表（refreshAll 顺带重挂页面）。
            onClose: () => setImportOpen(false),
            onImported: (out) => {
              setImportOpen(false)
              const count = out && out.suite ? Number(out.count) || 0 : 1
              const firstPkg = out && Array.isArray(out.items) && out.items[0] ? out.items[0].package : null
              setImportNotice(`已导入${count > 1 ? `技能套件 ${count} 个技能` : '技能'}${firstPkg ? `（含 ${firstPkg.fileCount} 个文件${firstPkg.skipped > 0 ? `，跳过 ${firstPkg.skipped} 个` : ''}）` : ''}，列表已刷新`)
              refreshAll()
            },
          })
          : null,
        paletteOpen ? h(CommandPalette, { items: paletteItems, onClose: () => setPaletteOpen(false) }) : null,
        shortcutsOpen ? h(ShortcutsDialog, { onClose: () => setShortcutsOpen(false) }) : null,
        h('div', { className: 'eng-toast-host', 'aria-live': 'polite' }, toasts.map((item) => h('div', { key: item.id, className: 'eng-toast', 'data-tone': item.tone, role: 'status' }, item.message))))
    }

// 生成文件，勿手改：node tools/build-skills-manager-client.mjs
// 移植自 @michengai/dsh-skills-manager v1.5.19（Apache-2.0，MichengAI，https://github.com/MichengAI/dsh-skills-manager）。
// 修改说明：仅把上游 window.__ModuleLoader__.load 外层包装改为 dsh-engram 工厂内函数，供 Engram 客户端 apply 调用；详见 vendor/dsh-skills-manager/PROVENANCE.md。
function __engramSkillsManagerFactory(require) {
var module = { exports: {} };
var exports = module.exports;
"use strict";var Bs=Object.create;var Jo=Object.defineProperty;var Hs=Object.getOwnPropertyDescriptor;var Ds=Object.getOwnPropertyNames;var Os=Object.getPrototypeOf,Vs=Object.prototype.hasOwnProperty;var Us=(r,e,m,p)=>{if(e&&typeof e=="object"||typeof e=="function")for(let h of Ds(e))!Vs.call(r,h)&&h!==m&&Jo(r,h,{get:()=>e[h],enumerable:!(p=Hs(e,h))||p.enumerable});return r};var Cr=(r,e,m)=>(m=r!=null?Bs(Os(r)):{},Us(e||!r||!r.__esModule?Jo(m,"default",{value:r,enumerable:!0}):m,r));var qa=Cr(require("react"),1);function Yo(r){return!r||!Array.isArray(r.changes)||r.changes.length===0?"unchanged":r.localModified?"local-modified":"updatable"}var Io={zh:{"repo.catalog.unknownLocation":"\u4F4D\u7F6E\u672A\u77E5","repo.catalog.reassociate":"\u9009\u62E9\u4F4D\u7F6E\u5E76\u91CD\u5173\u8054\u5B89\u88C5","repo.catalog.unknownHint":"\u6709\u65E7\u76EE\u5F55\u5B89\u88C5\u8BB0\u5F55\u4F4D\u7F6E\u672A\u77E5\uFF1B\u627E\u5230\u5BF9\u5E94\u6280\u80FD\u540E\u53EF\u9009\u62E9\u4F4D\u7F6E\u91CD\u5173\u8054\u5B89\u88C5\u3002","repo.catalog.loadMore":"\u518D\u52A0\u8F7D 10 \u6761","repo.catalog.installRefreshWarning":"\u6280\u80FD\u5DF2\u5B89\u88C5\u5E76\u542F\u7528\uFF0C\u4F46\u5217\u8868\u5237\u65B0\u5931\u8D25\u3002\u8BF7\u91CD\u65B0\u6253\u5F00\u53D1\u73B0\u9875\uFF1B\u4E0D\u8981\u91CD\u590D\u5B89\u88C5\u3002","repo.catalog.uninstallRefreshWarning":"\u6280\u80FD\u5DF2\u79FB\u5165\u56DE\u6536\u7AD9\uFF0C\u4F46\u5217\u8868\u5237\u65B0\u5931\u8D25\u3002\u8BF7\u5237\u65B0\u6280\u80FD\u5217\u8868\u6216\u91CD\u65B0\u6253\u5F00\u8BBE\u7F6E\u9875\uFF1B\u4E0D\u8981\u91CD\u590D\u5378\u8F7D\u3002","repo.installElsewhere":"\u5B89\u88C5\u5230\u5176\u4ED6\u4F4D\u7F6E","repo.destinationUnavailable":"\u539F\u9879\u76EE\u672A\u767B\u8BB0\u6216\u76EE\u5F55\u4E0D\u53EF\u7528\uFF0C\u65E0\u6CD5\u7BA1\u7406\u6B64\u526F\u672C\u3002\u8BF7\u5728\u4FA7\u680F\u91CD\u65B0\u767B\u8BB0\u539F\u9879\u76EE\u540E\u5237\u65B0\u3002","repo.scope.user":"\u5168\u5C40","repo.scope.project":"\u9879\u76EE","repo.scope.preset":"\u9884\u8BBE","repo.source.dsh":"DSH","repo.source.agents":"Shared Agent","repo.refreshing":"\u6B63\u5728\u68C0\u67E5\u66F4\u65B0\u2026","repo.refreshed":"\u5237\u65B0\u4E0E\u66F4\u65B0\u68C0\u67E5\u5B8C\u6210","repo.partialRefreshFailed":"\u90E8\u5206\u4ED3\u5E93\u68C0\u67E5\u66F4\u65B0\u5931\u8D25\uFF08{names}\uFF09\uFF0C\u5176\u4F59\u5DF2\u5B8C\u6210","repo.detailLoading":"\u6B63\u5728\u8BFB\u53D6\u6280\u80FD\u8BF4\u660E\u2026","repo.local":"\u672C\u673A","repo.source":"\u5B89\u88C5\u6765\u6E90","repo.update":"\u53EF\u66F4\u65B0","repo.review":"\u67E5\u770B\u66F4\u65B0","repo.rollback":"\u6062\u590D\u4E0A\u4E00\u7248","repo.confirmUpdate":"\u5907\u4EFD\u5E76\u66F4\u65B0","repo.confirmRollback":"\u5907\u4EFD\u5E76\u6062\u590D","repo.overwrite":"\u5907\u4EFD\u672C\u5730\u4FEE\u6539\u5E76\u66FF\u6362","repo.modified":"\u68C0\u6D4B\u5230\u672C\u5730\u4FEE\u6539\u3002\u66FF\u6362\u4F1A\u8986\u76D6\u5F53\u524D\u6587\u4EF6\uFF0C\u539F\u6587\u4EF6\u5C06\u5B8C\u6574\u5907\u4EFD\uFF0C\u53EF\u6062\u590D\u3002","repo.noChanges":"\u6587\u4EF6\u5185\u5BB9\u6CA1\u6709\u53D8\u5316\u3002","repo.added":"\u65B0\u589E","repo.removed":"\u5220\u9664","repo.modifiedFile":"\u4FEE\u6539","repo.updating":"\u66F4\u65B0\u4E2D\u2026","repo.updateProgress":"\u6B63\u5728\u6821\u9A8C\u3001\u5907\u4EFD\u5E76\u66FF\u6362\uFF0C\u8BF7\u7A0D\u5019\u2026","repo.updateSuccess":"\u66F4\u65B0\u5B8C\u6210\uFF0C\u5DF2\u4FDD\u7559\u4E0A\u4E00\u7248\u5907\u4EFD\u3002","repo.rollbackSuccess":"\u5DF2\u6062\u590D\u4E0A\u4E00\u7248\u3002","repo.manageUpdate":"\u7BA1\u7406\u66F4\u65B0","error.repo.modified":"\u5B58\u5728\u672C\u5730\u4FEE\u6539\uFF0C\u8BF7\u9884\u89C8\u5E76\u786E\u8BA4\u5907\u4EFD\u540E\u66FF\u6362\u3002","scope.repositories":"\u53D1\u73B0\u6280\u80FD","repo.add":"\u6DFB\u52A0\u4ED3\u5E93","repo.manage":"\u7BA1\u7406\u4ED3\u5E93","repo.refresh":"\u5237\u65B0\u5E76\u68C0\u67E5\u66F4\u65B0","repo.checkUpdates":"\u68C0\u67E5\u66F4\u65B0","repo.updPanel.title":"{count} \u4E2A\u6280\u80FD\u53EF\u66F4\u65B0","repo.updPanel.sub":"{copies} \u4E2A\u5B89\u88C5\u526F\u672C \xB7 {repos} \u4E2A\u4ED3\u5E93","repo.updPanel.bulk":"\u6279\u91CF\u66F4\u65B0 {count} \u4E2A\u526F\u672C","repo.updPanel.hint":"\u66F4\u65B0\u524D\u81EA\u52A8\u5907\u4EFD\u65E7\u7248\u672C\uFF0C\u53EF\u968F\u65F6\u6062\u590D\u4E0A\u4E00\u7248\uFF1B\u672C\u5730\u6709\u6539\u52A8\u7684\u6280\u80FD\u4F1A\u5148\u63D0\u793A\u786E\u8BA4\u3002","repo.openRemote":"\u6253\u5F00\u4ED3\u5E93\u4E3B\u9875 {name}","repo.save":"\u6DFB\u52A0\u5E76\u626B\u63CF","repo.subsource.github":"Git \u4ED3\u5E93","repo.subsource.skillsh":"skills.sh","repo.subsource.clawhub":"ClawHub","repo.subsource.popular":"\u70ED\u95E8\u4E0B\u8F7D Top 100","repo.catalog.states":"\u5168\u90E8\u72B6\u6001","repo.catalog.uninstalled":"\u672A\u5B89\u88C5","repo.catalog.searchClawhub":"\u641C\u7D22 ClawHub \u6280\u80FD","repo.catalog.searchLoading":"\u6B63\u5728\u641C\u7D22 ClawHub\u2026","repo.catalog.searchEmpty":"\u6CA1\u6709\u627E\u5230\u5339\u914D\u7684 ClawHub \u6280\u80FD\u3002","repo.catalog.searchError":"ClawHub \u641C\u7D22\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u3002","repo.catalog.searchSkillsh":"\u641C\u7D22 skills.sh \u6280\u80FD","repo.catalog.skillshLoading":"\u6B63\u5728\u641C\u7D22 skills.sh\u2026","repo.catalog.skillshEmpty":"\u6CA1\u6709\u627E\u5230\u5339\u914D\u7684 skills.sh \u6280\u80FD\u3002","repo.catalog.skillshError":"skills.sh \u641C\u7D22\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\u3002","repo.sort.installs":"\u5B89\u88C5\u91CF\u4ECE\u9AD8\u5230\u4F4E","repo.sort.name":"\u540D\u79F0 A-Z","repo.subsource.catalogNote":"ClawHub \u4E0B\u8F7D\u91CF\u699C \xB7 \u6700\u591A 100 \u6761\uFF0C\u4EC5\u5BF9\u5F53\u524D\u663E\u793A\u6761\u76EE\u6392\u5E8F","repo.catalog.empty":"ClawHub \u5F53\u524D\u6CA1\u6709\u5339\u914D\u7684\u6280\u80FD\u3002","repo.catalog.loading":"\u6B63\u5728\u52A0\u8F7D ClawHub \u699C\u5355\u2026","repo.catalog.loadError":"ClawHub \u699C\u5355\u52A0\u8F7D\u5931\u8D25\u3002\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5\u3002","repo.catalog.retry":"\u91CD\u8BD5","repo.catalog.loadingMore":"\u6B63\u5728\u52A0\u8F7D\u66F4\u591A\u2026","repo.catalog.downloads":"\u4E0B\u8F7D","repo.catalog.installs":"\u5B89\u88C5","repo.catalog.stars":"\u661F\u6807","repo.hint":"\u4ECE\u5DF2\u8BA2\u9605\u7684 Git \u4ED3\u5E93\u6216\u7B2C\u4E09\u65B9\u76EE\u5F55\u53D1\u73B0\u6280\u80FD\uFF0C\u5B89\u88C5\u5230\u7528\u6237\u76EE\u5F55\u7684 DSH skills \u6216 Shared Agent\uFF0C\u6216\u5DF2\u767B\u8BB0\u9879\u76EE\u7684 .dsh/skills\u3002","repo.footer":"\u5237\u65B0\u4F1A\u68C0\u67E5\u4ED3\u5E93\u4E0E\u6280\u80FD\u66F4\u65B0\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u66FF\u6362\u672C\u5730\u6587\u4EF6\u3002\u5386\u53F2\u5907\u4EFD\u4E0D\u4F1A\u81EA\u52A8\u6E05\u7406\uFF0C\u5360\u7528\u7A7A\u95F4\u4F1A\u968F\u66F4\u65B0\u589E\u52A0\u3002","repo.search":"\u641C\u7D22\u4ED3\u5E93\u6280\u80FD","repo.all":"\u5168\u90E8\u4ED3\u5E93","repo.states":"\u5168\u90E8\u72B6\u6001","repo.available":"\u53EF\u5B89\u88C5","repo.installed":"\u5DF2\u5B89\u88C5","repo.conflict":"\u540C\u540D\u51B2\u7A81","repo.invalid":"\u683C\u5F0F\u65E0\u6548","repo.install":"\u5B89\u88C5","repo.detail":"\u8BE6\u60C5","repo.installing":"\u5B89\u88C5\u4E2D\u2026","repo.installProgress":"\u6B63\u5728\u8BFB\u53D6\u5E76\u6821\u9A8C\u6280\u80FD\u6587\u4EF6\uFF0C\u8BF7\u7A0D\u5019\u2026","repo.installSuccess":"\u5B89\u88C5\u6210\u529F\u5E76\u5DF2\u542F\u7528\uFF0C\u53EF\u5728\u5BF9\u8BDD\u4E2D\u7528\u659C\u6760\u8C03\u7528\u3002","repo.installCancelled":"\u5B89\u88C5\u5DF2\u53D6\u6D88\u3002","repo.installDestination":"\u5B89\u88C5\u4F4D\u7F6E","repo.rootDsh":"DSH skills","repo.rootAgents":"Shared Agent","repo.rootDshHint":"\u4EC5\u4F9B DSH \u4F7F\u7528\uFF0C\u8DEF\u5F84\u4EE5\u5F53\u524D DSH_HOME \u4E3A\u51C6\u3002","repo.rootExternalHint":"\u4F7F\u7528\u8BE5\u76EE\u5F55\u7684\u5176\u4ED6 Agent \u4E5F\u80FD\u8BFB\u53D6\u6B64\u6280\u80FD\u3002","repo.installLocationsHint":"\u7528\u6237\u76EE\u5F55\u53EF\u9009 DSH skills \u6216 Shared Agent\uFF1B\u5DF2\u767B\u8BB0\u9879\u76EE\u4EC5\u5199\u5165 .dsh/skills\u3002\u9009\u62E9\u5668\u663E\u793A\u5B9E\u9645\u8DEF\u5F84\u3002\u7F3A\u5C11\u7684\u76EE\u5F55\u4F1A\u5728\u786E\u8BA4\u5B89\u88C5\u540E\u521B\u5EFA\u3002\u4E0D\u5B89\u5168\u7684\u8DEF\u5F84\u4E0D\u53EF\u9009\u3002","repo.uninstall":"\u5378\u8F7D","repo.confirmUninstall":"\u79FB\u81F3\u56DE\u6536\u7AD9","repo.uninstallHint":"\u4EC5\u5C06\u6B64\u4ED3\u5E93\u5DF2\u8DDF\u8E2A\u7684\u5B89\u88C5\u526F\u672C\u79FB\u81F3\u56DE\u6536\u7AD9\uFF0C\u5305\u62EC\u672C\u5730\u4FEE\u6539\u3002\u4E4B\u540E\u53EF\u5728\u56DE\u6536\u7AD9\u6062\u590D\u3002","repo.uninstallExternalWarning":"\u5378\u8F7D\u8BE5\u6280\u80FD\u4E5F\u4F1A\u5F71\u54CD\u4F7F\u7528\u6240\u9009\u76EE\u5F55\u7684\u5176\u4ED6 Agent\u3002","repo.uninstalling":"\u5378\u8F7D\u4E2D\u2026","repo.uninstallProgress":"\u6B63\u5728\u5C06\u5DF2\u5B89\u88C5\u7684\u6280\u80FD\u79FB\u81F3\u56DE\u6536\u7AD9\uFF0C\u8BF7\u7A0D\u5019\u2026","repo.uninstallSuccess":"\u6280\u80FD\u5DF2\u79FB\u81F3\u56DE\u6536\u7AD9\uFF0C\u53EF\u5728\u56DE\u6536\u7AD9\u6062\u590D\u3002","repo.empty":"\u8FD8\u6CA1\u6709\u6280\u80FD\u4ED3\u5E93\uFF0C\u6DFB\u52A0\u4E00\u4E2A Git \u4ED3\u5E93\u5F00\u59CB\u3002","repo.noSkills":"\u6CA1\u6709\u5339\u914D\u7684\u6280\u80FD\u3002\u53EF\u5237\u65B0\u4ED3\u5E93\u6216\u8C03\u6574\u7B5B\u9009\u3002","repo.url":"\u4ED3\u5E93\u5730\u5740","repo.urlPlaceholder":"owner/repo \u6216\u5B8C\u6574 Git \u5730\u5740","repo.ref":"\u5206\u652F\u6216\u6807\u7B7E\uFF08\u53EF\u9009\uFF09","repo.directory":"\u6280\u80FD\u5B50\u76EE\u5F55\uFF08\u53EF\u9009\uFF09","repo.defaultBranch":"\u7559\u7A7A\u4F7F\u7528\u9ED8\u8BA4\u5206\u652F","repo.directoryHint":"\u4F8B\u5982 skills\uFF0C\u7559\u7A7A\u626B\u63CF\u6574\u4E2A\u4ED3\u5E93","repo.skillCount.one":"{count} \u4E2A\u6280\u80FD","repo.skillCount.other":"{count} \u4E2A\u6280\u80FD","repo.remove":"\u79FB\u9664\u4ED3\u5E93","repo.removeHint":"\u4EC5\u79FB\u9664\u4ED3\u5E93\u8BA2\u9605\uFF0C\u5DF2\u5B89\u88C5\u7684\u6280\u80FD\u4F1A\u4FDD\u7559\u3002","repo.removeConfirm":"\u786E\u8BA4\u79FB\u9664","repo.cancel":"\u53D6\u6D88","repo.close":"\u5173\u95ED","repo.loading":"\u5904\u7406\u4E2D\u2026","repo.success":"\u64CD\u4F5C\u5B8C\u6210","repo.installHint":"\u6280\u80FD\u53EF\u80FD\u5305\u542B\u811A\u672C\uFF0C\u8BF7\u5148\u67E5\u770B\u8BF4\u660E\u5E76\u786E\u8BA4\u4FE1\u4EFB\u6765\u6E90\u3002\u5B89\u88C5\u4F1A\u4FDD\u7559\u8D44\u6E90\u6587\u4EF6\uFF0C\u4E0D\u4F1A\u6267\u884C\u811A\u672C\u3002","repo.commit":"\u626B\u63CF\u7248\u672C","repo.notScanned":"\u5C1A\u672A\u626B\u63CF","repo.updated":"\u4E0A\u6B21\u5237\u65B0","repo.copyBody":"\u590D\u5236\u6B63\u6587","repo.copied":"\u5DF2\u590D\u5236","repo.copyFailed":"\u590D\u5236\u5931\u8D25","error.repo.tooLarge":"\u4ED3\u5E93\u8D85\u8FC7\u5927\u5C0F\u9650\u5236\uFF0C\u8BF7\u9009\u62E9\u8F83\u5C0F\u7684\u6280\u80FD\u4ED3\u5E93\u3002","error.repo.transientTooLarge":"\u4ED3\u5E93\u4E34\u65F6\u4E0B\u8F7D\u4F53\u79EF\u8FC7\u5927\uFF08\u5305\u542B Git \u5386\u53F2\u5BF9\u8C61\uFF09\uFF0C\u8BF7\u9009\u62E9\u8F83\u5C0F\u7684\u6280\u80FD\u4ED3\u5E93\u3002","error.repo.disk":"\u78C1\u76D8\u5269\u4F59\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u65E0\u6CD5\u68C0\u51FA\u8BE5\u4ED3\u5E93\u3002\u8BF7\u6E05\u7406\u78C1\u76D8\u7A7A\u95F4\u540E\u91CD\u8BD5\u3002","error.repo.noGit":"\u672A\u68C0\u6D4B\u5230 Git \u547D\u4EE4\u884C\u5DE5\u5177\uFF0C\u8BF7\u5148\u5B89\u88C5 Git \u540E\u91CD\u8BD5\u3002","error.repo.installState":"\u6280\u80FD\u6587\u4EF6\u5DF2\u4FDD\u7559\uFF0C\u4F46\u6765\u6E90\u72B6\u6001\u672A\u786E\u8BA4\u3002\u8BF7\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u65B0\u6253\u5F00\u4ED3\u5E93\u9875\uFF0C\u7CFB\u7EDF\u4F1A\u6821\u9A8C\u6587\u4EF6\u5E76\u6062\u590D\u8BB0\u5F55\u3002","error.repo.capacity":"\u5B89\u88C5\u6765\u6E90\u72B6\u6001\u8D85\u8FC7 16 MiB\u3002\u8BF7\u5148\u6E05\u7406\u4E0D\u9700\u8981\u7684\u56DE\u6536\u8BB0\u5F55\u6216\u65E7\u8EAB\u4EFD\uFF0C\u4ECD\u6709\u6548\u7684\u5B89\u88C5\u526F\u672C\u4F1A\u4FDD\u7559\u3002","error.repo.invalid":"\u4ED3\u5E93\u5730\u5740\u3001\u8DEF\u5F84\u6216\u5185\u5BB9\u65E0\u6548\uFF0C\u8BF7\u68C0\u67E5\u8F93\u5165\u53CA\u4ED3\u5E93\u5927\u5C0F\u3002","error.repo.network":"\u4ED3\u5E93\u8BBF\u95EE\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u7A0D\u540E\u91CD\u8BD5\u3002\u4E0A\u6B21\u5217\u8868\u5DF2\u4FDD\u7559\u3002","error.repo.aborted":"\u63D2\u4EF6\u5DF2\u505C\u7528\uFF0C\u4ED3\u5E93\u62C9\u53D6\u5DF2\u4E2D\u6B62\u3002","error.repo.state":"\u4ED3\u5E93\u72B6\u6001\u6587\u4EF6\u635F\u574F\u6216\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u8BF7\u4FDD\u7559\u6587\u4EF6\u5E76\u4FEE\u590D\u540E\u91CD\u8BD5\u3002","error.repo.conflict":"\u540C\u540D\u6280\u80FD\u5DF2\u5B58\u5728\u6216\u5B89\u88C5\u5931\u8D25\uFF0C\u672C\u5730\u6587\u4EF6\u672A\u88AB\u8986\u76D6\u3002","error.repo.enableState":"\u6280\u80FD\u6587\u4EF6\u5DF2\u64A4\u9500\uFF0C\u4F46\u542F\u7528\u72B6\u6001\u65E0\u6CD5\u5199\u5165\u3002\u8BF7\u6062\u590D\u78C1\u76D8\u5199\u5165\u540E\u91CD\u8BD5\u5B89\u88C5\u3002","error.repo.empty":"\u6279\u91CF\u64CD\u4F5C\u6CA1\u6709\u53EF\u5904\u7406\u7684\u9879\u76EE\u3002","error.repo.tooMany":"\u5355\u6B21\u6279\u91CF\u64CD\u4F5C\u6700\u591A 1000 \u9879\uFF0C\u8BF7\u51CF\u5C11\u9009\u62E9\u3002","error.repo.duplicate":"\u6279\u91CF\u64CD\u4F5C\u5305\u542B\u91CD\u590D\u9879\u76EE\u3002","repo.bulk.limit":"\u5355\u6B21\u64CD\u4F5C\u6700\u591A 1000 \u9879\uFF0C\u8BF7\u51CF\u5C11\u9009\u62E9\u3002","repo.bulk.scope":"\u64CD\u4F5C\u5305\u542B\u6240\u6709\u5DF2\u9009\u9879\u76EE\uFF0C\u5305\u62EC\u7B5B\u9009\u9690\u85CF\u7684\u9879\u76EE\u3002","repo.bulk.toolbar":"\u6279\u91CF\u64CD\u4F5C","repo.bulk.selected":"\u5DF2\u9009 {count} \u9879","repo.bulk.install":"\u5B89\u88C5 {count}","repo.bulk.update":"\u68C0\u67E5\u66F4\u65B0 {count}","repo.bulk.uninstall":"\u5378\u8F7D {count}","repo.bulk.rollback":"\u6062\u590D\u4E0A\u4E00\u7248 {count}","repo.bulk.selectRepo":"\u5168\u9009 {name} \u4E2D\u7684\u6280\u80FD","repo.bulk.selectRepoShort":"\u5168\u9009","repo.bulk.clear":"\u6E05\u9664\u9009\u62E9","repo.bulk.selectSkill":"\u9009\u62E9\u6280\u80FD {name}","repo.bulk.selectCopy":"\u9009\u62E9 {name} \u7684\u4F4D\u7F6E {target}","repo.bulk.checkingAll":"\u6B63\u5728\u9884\u68C0 {total} \u9879\u2026","repo.bulk.replacing":"\u6B63\u5728\u6279\u91CF\u66FF\u6362\u6280\u80FD\u6587\u4EF6\u2026","repo.bulk.preflightTitle":"\u6279\u91CF\u9884\u68C0","repo.bulk.preflightHint":"\u9884\u68C0\u4E0D\u4F1A\u4FEE\u6539\u6587\u4EF6\u3002\u6267\u884C\u65F6\u6309\u987A\u5E8F\u9010\u4E2A\u5904\u7406\uFF0C\u5355\u9879\u5931\u8D25\u4E0D\u4F1A\u5F71\u54CD\u5176\u4F59\u9879\u3002","repo.bulk.blockingHint":"\u6279\u91CF\u64CD\u4F5C\u8FDB\u884C\u4E2D\uFF0C\u8BF7\u52FF\u5173\u95ED\u7A97\u53E3\u6216\u5237\u65B0\u9875\u9762\u3002","repo.bulk.failed":"\u64CD\u4F5C\u5931\u8D25","repo.bulk.noUpdates":"\u6CA1\u6709\u53EF\u66F4\u65B0\u7684\u6280\u80FD\uFF08\u5DF2\u68C0\u67E5 {total} \u9879\uFF09","repo.bulk.installTitle":"\u6279\u91CF\u5B89\u88C5 {count} \u4E2A\u6280\u80FD","repo.bulk.updateTitle":"\u6279\u91CF\u66F4\u65B0 {count} \u4E2A\u526F\u672C","repo.bulk.uninstallTitle":"\u6279\u91CF\u5378\u8F7D {count} \u4E2A\u6280\u80FD","repo.bulk.rollbackTitle":"\u6279\u91CF\u6062\u590D {count} \u4E2A\u6280\u80FD","repo.bulk.bucket.available":"\u53EF\u5B89\u88C5","repo.bulk.bucket.conflict":"\u540C\u540D\u51B2\u7A81","repo.bulk.bucket.updatable":"\u53EF\u66F4\u65B0","repo.bulk.bucket.rollbackable":"\u53EF\u6062\u590D","repo.bulk.bucket.unchanged":"\u65E0\u53D8\u5316","repo.bulk.bucket.localModified":"\u672C\u5730\u5DF2\u4FEE\u6539","repo.bulk.bucket.uninstallable":"\u53EF\u5378\u8F7D","repo.bulk.bucket.unavailable":"\u4F4D\u7F6E\u4E0D\u53EF\u7528","repo.bulk.bucket.error":"\u9884\u68C0\u5931\u8D25","repo.bulk.policyLocalModified":"\u672C\u5730\u5DF2\u4FEE\u6539\u9879\uFF1A\u5907\u4EFD\u540E\u8986\u76D6","repo.bulk.apply":"\u5F00\u59CB\u6267\u884C","repo.bulk.executable":"\u5C06\u6267\u884C {count} \u9879\uFF0C\u8DF3\u8FC7 {skipped} \u9879","repo.bulk.doneTitle":"\u6279\u91CF\u7ED3\u679C","repo.bulk.result":"\u6279\u91CF\u5B8C\u6210\uFF1A\u6210\u529F {ok} \xB7 \u5931\u8D25 {failed} \xB7 \u8DF3\u8FC7 {skipped} \xB7 \u672A\u6267\u884C {notRun}","repo.bulk.retry":"\u91CD\u8BD5\u5931\u8D25\u9879","repo.bulk.refreshWarning":"\u6279\u91CF\u64CD\u4F5C\u5DF2\u5B8C\u6210\uFF0C\u4F46\u5217\u8868\u5237\u65B0\u5931\u8D25\uFF1B\u8BF7\u624B\u52A8\u5237\u65B0\u786E\u8BA4\u3002","repo.bulk.nothingToRetry":"\u5931\u8D25\u9879\u5DF2\u4E0D\u53EF\u91CD\u8BD5\uFF08\u72B6\u6001\u5DF2\u53D8\u5316\uFF09\uFF0C\u8BF7\u5237\u65B0\u5217\u8868\u540E\u91CD\u65B0\u9009\u62E9\u3002","repo.bulk.status.ok":"\u6210\u529F","repo.bulk.status.failed":"\u5931\u8D25","repo.bulk.status.skipped":"\u8DF3\u8FC7","repo.bulk.status.notRun":"\u672A\u6267\u884C","repo.bulk.reason.conflict":"\u540C\u540D\u51B2\u7A81","repo.bulk.reason.unchanged":"\u65E0\u53D8\u5316","repo.bulk.reason.localModified":"\u672C\u5730\u5DF2\u4FEE\u6539","repo.bulk.reason.unavailable":"\u4F4D\u7F6E\u4E0D\u53EF\u7528","repo.bulk.reason.error":"\u9884\u68C0\u5931\u8D25","repo.bulk.reason.cancelled":"\u5DF2\u505C\u6B62","repo.bulk.stop":"\u505C\u6B62","repo.bulk.stopping":"\u6B63\u5728\u505C\u6B62\u2026","repo.stop":"\u505C\u6B62","repo.stopping":"\u6B63\u5728\u505C\u6B62\u2026","repo.bulk.progressRunning":"{op} {current}/{total} \xB7 {name}","token.detailLine":"\u7B80\u4ECB \u2248{description} token \xB7 \u6B63\u6587 \u2248{body} token"},en:{"repo.catalog.unknownLocation":"Location unknown","repo.catalog.reassociate":"Choose destination and reinstall to reassociate","repo.catalog.unknownHint":"Some legacy catalog installs have unknown locations. Find the skill and choose a destination to reinstall and reassociate.","repo.catalog.loadMore":"Load 10 more","repo.catalog.installRefreshWarning":"Installed and enabled, but the list could not refresh. Reopen Discover Skills; do not install again.","repo.catalog.uninstallRefreshWarning":"Moved to trash, but the list could not refresh. Refresh the skill list or reopen Settings; do not uninstall again.","repo.installElsewhere":"Install elsewhere","repo.destinationUnavailable":"The original project is unregistered or unavailable. Re-register it in the sidebar and refresh to manage this copy.","repo.scope.user":"Global","repo.scope.project":"Project","repo.scope.preset":"Preset","repo.source.dsh":"DSH","repo.source.agents":"Shared Agent","repo.refreshing":"Checking updates\u2026","repo.refreshed":"Refresh and update check completed","repo.partialRefreshFailed":"Failed to check updates for some repositories ({names}); others completed.","repo.detailLoading":"Loading skill instructions\u2026","repo.local":"Local","repo.source":"Installed from","repo.update":"Update available","repo.review":"Review update","repo.rollback":"Restore previous version","repo.confirmUpdate":"Back up and update","repo.confirmRollback":"Back up and restore","repo.overwrite":"Back up local edits and replace","repo.modified":"Local edits detected. Replacement overwrites current files and keeps a complete backup for restoration.","repo.noChanges":"No file changes.","repo.added":"Added","repo.removed":"Removed","repo.modifiedFile":"Modified","repo.updating":"Updating\u2026","repo.updateProgress":"Verifying, backing up and replacing files. Please wait\u2026","repo.updateSuccess":"Updated. Previous version backed up.","repo.rollbackSuccess":"Previous version restored.","repo.manageUpdate":"Manage updates","error.repo.modified":"Local edits detected. Review and confirm replacement with a backup.","scope.repositories":"Discover Skills","repo.add":"Add repository","repo.manage":"Manage repositories","repo.refresh":"Refresh & check updates","repo.checkUpdates":"Check updates","repo.updPanel.title":"Skills with updates: {count}","repo.updPanel.sub":"Installed copies: {copies} \xB7 Repositories: {repos}","repo.updPanel.bulk":"Update copies ({count})","repo.updPanel.hint":"Old versions are backed up before updating and can be restored; locally modified skills ask for confirmation first.","repo.openRemote":"Open repository home {name}","repo.save":"Add and scan","repo.subsource.github":"Git Repos","repo.subsource.skillsh":"skills.sh","repo.subsource.clawhub":"ClawHub","repo.subsource.popular":"Top 100 by downloads","repo.catalog.states":"All statuses","repo.catalog.uninstalled":"Not installed","repo.catalog.searchClawhub":"Search ClawHub skills","repo.catalog.searchLoading":"Searching ClawHub\u2026","repo.catalog.searchEmpty":"No matching ClawHub skills were found.","repo.catalog.searchError":"ClawHub search failed. Please retry.","repo.catalog.searchSkillsh":"Search skills.sh","repo.catalog.skillshLoading":"Searching skills.sh\u2026","repo.catalog.skillshEmpty":"No matching skills.sh skills were found.","repo.catalog.skillshError":"skills.sh search failed. Please retry.","repo.sort.installs":"Installs: high to low","repo.sort.name":"Name A\u2013Z","repo.subsource.catalogNote":"ClawHub download ranking \xB7 Up to 100; sort only displayed items","repo.catalog.empty":"No matching skills were returned by ClawHub.","repo.catalog.loading":"Loading ClawHub ranking\u2026","repo.catalog.loadError":"Failed to load the ClawHub ranking. Check your connection and retry.","repo.catalog.retry":"Retry","repo.catalog.loadingMore":"Loading more\u2026","repo.catalog.downloads":"downloads","repo.catalog.installs":"installs","repo.catalog.stars":"stars","repo.hint":"Discover skills from subscribed Git repositories or community registries, and install them to user DSH skills or Shared Agent, or a registered project's .dsh/skills.","repo.footer":"Refresh checks repositories and skill updates without replacing local files. Historical backups are not cleaned automatically and use additional disk space.","repo.search":"Search repository skills","repo.all":"All repositories","repo.states":"All statuses","repo.available":"Available","repo.installed":"Installed","repo.conflict":"Name conflict","repo.invalid":"Invalid format","repo.install":"Install","repo.detail":"Details","repo.installing":"Installing\u2026","repo.installProgress":"Reading and verifying skill files. Please wait\u2026","repo.installSuccess":"Installed and enabled. Invoke it from the slash menu.","repo.installCancelled":"Installation cancelled.","repo.installDestination":"Installation destination","repo.rootDsh":"DSH skills","repo.rootAgents":"Shared Agent","repo.rootDshHint":"For DSH only. The path uses your current DSH_HOME.","repo.rootExternalHint":"Other agents using this directory can read this skill too.","repo.installLocationsHint":"User directories offer DSH skills or Shared Agent; registered projects write only to .dsh/skills. The chooser shows actual paths. Missing directories are created after confirmation. Unsafe paths cannot be selected.","repo.uninstall":"Uninstall","repo.confirmUninstall":"Move to Trash","repo.uninstallHint":"Move only this repository\u2019s tracked installed copy, including local edits, to Trash. You can restore it from Trash later.","repo.uninstallExternalWarning":"Uninstalling this skill also affects other agents that use the selected directory.","repo.uninstalling":"Uninstalling\u2026","repo.uninstallProgress":"Moving the installed skill to Trash. Please wait\u2026","repo.uninstallSuccess":"Skill moved to Trash. You can restore it from Trash.","repo.empty":"No repositories yet. Add a Git repository to get started.","repo.noSkills":"No matching skills. Refresh the repository or adjust your filters.","repo.url":"Repository URL","repo.urlPlaceholder":"owner/repo or full Git repository URL","repo.ref":"Branch or tag (optional)","repo.directory":"Skill subdirectory (optional)","repo.defaultBranch":"Leave empty for the default branch","repo.directoryHint":"For example: skills. Leave empty to scan the repository.","repo.skillCount.one":"{count} skill","repo.skillCount.other":"{count} skills","repo.remove":"Remove repository","repo.removeHint":"This removes the subscription only. Installed skills are kept.","repo.removeConfirm":"Confirm removal","repo.cancel":"Cancel","repo.close":"Close","repo.loading":"Working\u2026","repo.success":"Completed","repo.installHint":"Skills may include scripts. Read the instructions and trust the source before installing. Resources are copied; scripts are not executed.","repo.commit":"Snapshot version","repo.notScanned":"Not scanned yet","repo.updated":"Last refreshed","repo.copyBody":"Copy body","repo.copied":"Copied","repo.copyFailed":"Copy failed","error.repo.tooLarge":"Repository exceeds size limit. Choose a smaller repository.","error.repo.transientTooLarge":"Repository transient download size exceeds limit (including Git objects). Choose a smaller repository.","error.repo.disk":"Not enough free disk space to check out this repository. Free up space and retry.","error.repo.noGit":"Git command-line tool not found. Please install Git and retry.","error.repo.installState":"Skill files were preserved but source tracking could not be saved. Restore disk write access and reopen Repositories to verify files and recover the record.","error.repo.capacity":"Source tracking exceeds 16 MiB. Remove unneeded Trash records or legacy identities first. Active installation copies are kept.","error.repo.invalid":"Invalid repository URL, path or contents. Check the input and repository size.","error.repo.network":"Repository request failed. Check your connection or retry later. The previous catalog was kept.","error.repo.aborted":"Plugin was disabled; repository fetch aborted.","error.repo.state":"Repository state is corrupt or unreadable. Preserve the file and repair it before retrying.","error.repo.conflict":"A skill with this name exists or installation failed. Local files were not overwritten.","error.repo.enableState":"The copied skill was removed because its enabled state could not be saved. Restore disk write access and install again.","error.repo.empty":"No items to process.","error.repo.tooMany":"A batch can contain at most 1000 items. Reduce the selection.","error.repo.duplicate":"The batch contains a duplicate item.","repo.bulk.limit":"A batch can contain at most 1000 items. Reduce the selection.","repo.bulk.scope":"Actions include all selected items, including those hidden by filters.","repo.bulk.toolbar":"Bulk actions","repo.bulk.selected":"{count} selected","repo.bulk.install":"Install {count}","repo.bulk.update":"Check updates {count}","repo.bulk.uninstall":"Uninstall {count}","repo.bulk.rollback":"Restore previous {count}","repo.bulk.selectRepo":"Select all skills in {name}","repo.bulk.selectRepoShort":"Select all","repo.bulk.clear":"Clear selection","repo.bulk.selectSkill":"Select skill {name}","repo.bulk.selectCopy":"Select location {target} for {name}","repo.bulk.checkingAll":"Preflighting {total} items\u2026","repo.bulk.replacing":"Replacing skill files\u2026","repo.bulk.preflightTitle":"Bulk preflight","repo.bulk.preflightHint":"Preflight only reads state and changes nothing. Items run one by one; a failed item does not stop the rest.","repo.bulk.blockingHint":"The batch is running. Keep this window open and do not refresh.","repo.bulk.failed":"Operation failed","repo.bulk.noUpdates":"No updates available (checked {total})","repo.bulk.installTitle":"Install {count} skills","repo.bulk.updateTitle":"Update copies ({count})","repo.bulk.uninstallTitle":"Uninstall {count} skills","repo.bulk.rollbackTitle":"Restore {count} skills","repo.bulk.bucket.available":"Installable","repo.bulk.bucket.conflict":"Name conflict","repo.bulk.bucket.updatable":"Updatable","repo.bulk.bucket.rollbackable":"Restorable","repo.bulk.bucket.unchanged":"No changes","repo.bulk.bucket.localModified":"Locally modified","repo.bulk.bucket.uninstallable":"Uninstallable","repo.bulk.bucket.unavailable":"Location unavailable","repo.bulk.bucket.error":"Preflight failed","repo.bulk.policyLocalModified":"Locally modified items: back up and overwrite","repo.bulk.apply":"Run batch","repo.bulk.executable":"{count} will run, {skipped} will be skipped","repo.bulk.doneTitle":"Bulk results","repo.bulk.result":"Batch finished: {ok} succeeded \xB7 {failed} failed \xB7 {skipped} skipped \xB7 {notRun} not run","repo.bulk.retry":"Retry failed items","repo.bulk.refreshWarning":"The batch finished but the list refresh failed. Refresh manually to confirm.","repo.bulk.nothingToRetry":"These items can no longer be retried (their state changed). Refresh the list and select again.","repo.bulk.status.ok":"Done","repo.bulk.status.failed":"Failed","repo.bulk.status.skipped":"Skipped","repo.bulk.status.notRun":"Not run","repo.bulk.reason.conflict":"Name conflict","repo.bulk.reason.unchanged":"No changes","repo.bulk.reason.localModified":"Locally modified","repo.bulk.reason.unavailable":"Location unavailable","repo.bulk.reason.error":"Preflight failed","repo.bulk.reason.cancelled":"Stopped","repo.bulk.stop":"Stop","repo.bulk.stopping":"Stopping\u2026","repo.stop":"Stop","repo.stopping":"Stopping\u2026","repo.bulk.progressRunning":"{op} {current}/{total} \xB7 {name}","token.detailLine":"Description \u2248{description} tokens \xB7 Body \u2248{body} tokens"}},Fs=`
.dssm-subsources{display:flex;align-items:center;gap:6px;margin:0;border-bottom:0.5px solid var(--dsw-alias-border-l1,#3a3a3a);padding-bottom:6px}
.dssm-subsource-btn{padding:5px 12px;border:0.5px solid var(--dsw-alias-border-l2,#494949);background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-interactive-bg-hover,transparent));color:var(--dsw-alias-label-secondary,#b9b9b9);border-radius:var(--dsw-radius-sm,8px);font-size:12px;cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.dssm-subsource-btn:hover{background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-interactive-bg-hover,transparent));color:var(--dsw-alias-label-primary,#eee)}
.dssm-subsource-btn.on{background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-interactive-bg-hover,transparent));color:var(--dsw-alias-label-primary,#eee);border-color:var(--dsw-alias-border-l3,#555);font-weight:600}
.dssm-subsource-btn:focus-visible{outline:2px solid var(--dsw-alias-border-l3,#555);outline-offset:2px}
.dssm-catalog-list{border:0.5px solid var(--dsw-alias-border-l2,#494949);border-radius:var(--dsw-radius-xl,20px);overflow:hidden;background:transparent;margin-bottom:12px}.dssm-filters.dssm-catalog-filters .dssm-search{flex:1 1 160px;min-width:0;max-width:none}.dssm-catalog-installed{color:var(--dsw-alias-state-success-primary,#51b976);font-size:12px;white-space:nowrap}
.dssm-catalog-list .dssm-repo-row{border-top:0.5px solid var(--dsw-alias-border-l1,#3a3a3a)}
.dssm-catalog-list > div:first-child{border-top:0}
.dssm-catalog-sentinel{height:1px}.dssm-catalog-loading{display:flex;align-items:center;justify-content:center;gap:8px;padding:12px 13px;color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:12px;border-top:0.5px solid var(--dsw-alias-border-l1,#3a3a3a)}.dssm-catalog-loading .dssm-repo-spinner{margin-right:0}
.dssm-meta-origin{color:var(--dsw-alias-label-secondary,#8e8e8e);font-size:11px;margin-top:2px}
.dssm-btn-danger:not(:disabled){color:var(--dsw-alias-state-error-primary,#ef7272)}
.dssm-status-badge{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:var(--dsw-radius-sm,8px)}
.dssm-repo-row .dssm-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:650;color:var(--dsw-alias-label-primary,#eeeeee)}.dssm-repo-row{display:flex;flex-direction:column;gap:6px;padding:11px 13px;border-top:0.5px solid var(--dsw-alias-border-l1,#3a3a3a);background:transparent}.dssm-repo-head{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:nowrap}.dssm-repo-actions{display:flex;align-items:center;gap:8px;flex:none;flex-wrap:nowrap}.dssm-repo-actions button{flex:none}.dssm-repo-actions .dssm-repo-copy-actions{gap:8px;margin-left:0}.dssm-repo-main{flex:1;min-width:0}.dssm-repo-main>.dssm-repo-metadata{margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dssm-repo-description{margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:12px;line-height:18px}.dssm-repo-copies{display:flex;flex-direction:column;gap:2px;min-width:0}.dssm-repo-copy{display:flex;align-items:center;gap:8px;min-width:0;padding:0;border:0;background:transparent}.dssm-repo-copy .dssm-repo-metadata{font-size:12px;line-height:18px}.dssm-repo-copy-actions{display:flex;align-items:center;gap:8px;margin-left:auto;flex:none}.dssm-repo-spinner{display:inline-flex;align-items:center;justify-content:center;animation:dssm-spin .8s linear infinite;transform-origin:center;flex:none}.dssm-icon-action .dssm-repo-spinner{margin:0}button:not(.dssm-icon-action) .dssm-repo-spinner{margin-right:6px}@keyframes dssm-spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.dssm-repo-spinner{animation:none}}.dssm-repo-commit-badge{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono","Courier New",monospace;font-size:11px;line-height:16px;padding:1px 6px;border-radius:var(--dsw-radius-xs,4px);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary,#b9b9b9);border:0.5px solid var(--dsw-alias-border-l1,#3a3a3a);margin-left:12px;white-space:nowrap;user-select:all}.dssm-repo-panel{display:flex;flex-direction:column;gap:12px;min-width:0}.dssm-repo-panel .dssm-desc{margin:0}.dssm-repo-metadata{font-size:11px;color:var(--dsw-alias-label-tertiary,#a0a0a0);overflow-wrap:anywhere}.dssm-repo-panel .dssm-source{flex-shrink:0;overflow:hidden;border:0.5px solid var(--dsw-alias-border-l2,#494949);border-radius:var(--dsw-radius-xl,20px);background:transparent}.dssm-repo-panel .dssm-source-title{font-size:14px;font-weight:650;overflow-wrap:anywhere;display:inline-flex;align-items:center;gap:7px}.dssm-repo-panel .dssm-source-brand{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex-shrink:0;color:var(--dsw-alias-label-secondary,#b9b9b9)}.dssm-repo-panel .dssm-source-brand svg{width:16px;height:16px;display:block}.dssm-repo-panel .dssm-source-path{min-width:0;margin-left:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:11px}.dssm-repo-panel .dssm-count{padding:1px 6px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-bg-layer-2,rgba(255,255,255,0.08));font-size:11px;color:var(--dsw-alias-label-secondary,#b9b9b9)}.dssm-repo-manage-row{flex-direction:row;align-items:center;justify-content:space-between;gap:12px}.dssm-repo-manage-row .dssm-repo-main{flex:1}.dssm-repo-manage-row .dssm-repo-actions{margin-left:auto}.dssm-repo-manage-row .dssm-repo-actions button{width:auto;flex:none}.dssm-repo-head .dssm-repo-actions{gap:8px}.dssm-repo-actions>.dssm-repo-copy-actions{display:contents}.dssm-icon-action{width:22px;min-width:22px;height:22px;padding:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary,#b9b9b9);border-color:var(--dsw-alias-border-l2,#494949)}.dssm-icon-action:not(:disabled):not(.dssm-icon-danger):hover{color:var(--dsw-alias-link,#4176e6)!important;border-color:var(--dsw-alias-link,#4176e6)!important}.dssm-icon-action.dssm-icon-danger{color:var(--dsw-alias-state-error-primary,#ef7272);border-color:var(--dsw-alias-state-error-primary,#ef7272)}.dssm-repo-copies{display:flex;flex-direction:column;gap:4px;width:100%;margin-top:2px}.dssm-repo-copy{display:flex;align-items:center;gap:8px;width:100%;min-width:0;box-sizing:border-box;padding:4px 4px 4px 8px;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,0.04))}.dssm-repo-copy .dssm-repo-metadata{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dssm-repo-copy .dssm-repo-copy-actions{margin-left:0}.dssm-repo-copy .dssm-icon-action.dssm-icon-danger{border-color:var(--dsw-alias-border-l2,#494949)}.dssm-repo-copy .dssm-icon-action.dssm-icon-danger:not(:disabled):hover{color:var(--dsw-alias-state-error-primary,#ef7272)!important;border-color:var(--dsw-alias-state-error-primary,#ef7272)!important}.dssm-repo-copy .dssm-repo-metadata{display:flex;align-items:center;min-width:0;flex:1;overflow:hidden;white-space:nowrap}.dssm-location-lead{flex:0 1 auto;max-width:50%;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dssm-location-path{margin-left:auto;min-width:0;max-width:50%;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right}`,Ws=`
.dssm-bulk-check{flex:none;gap:0!important;font-size:0;line-height:0}
/* \u4EC5\u89C6\u89C9\u9690\u85CF\u5BBF\u4E3B\u672B\u5C3E\u7684\u6587\u5B57\u6807\u7B7E span\uFF0C\u907F\u514D\u8BEF\u4F24\u524D\u7F6E\u590D\u9009\u6846\u63A7\u4EF6 span\uFF08\u5982 CeB8Fa_control\uFF09\uFF1Bfont-size \u5F52\u96F6\u7528\u4E8E\u517C\u5BB9 DOM \u7ED3\u6784\u4E0D\u540C\u7684\u65E7\u5BBF\u4E3B\u3002 */
.dssm-bulk-check>span:last-child,.dssm-bulk-check>span:last-child *{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}

.dssm-bulk-repo{display:inline-flex;align-items:center;gap:5px;flex:none;font-size:12px;color:var(--dsw-alias-label-secondary,#b9b9b9);user-select:none;white-space:nowrap}
.dssm-bulk-repo:hover{color:var(--dsw-alias-label-primary,#eeeeee)}
.dssm-bulk-bar{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l2,#494949);border-radius:var(--dsw-radius-md,10px);background:var(--dsw-alias-bg-layer-1,transparent);margin:0 0 10px}
.dssm-bulk-count{font-size:12px;color:var(--dsw-alias-label-secondary,#b9b9b9);margin-right:4px}
.dssm-bulk-bar button{flex:none}
.dssm-bulk-summary{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.dssm-bulk-summary li{font-size:12px;padding:2px 8px;border-radius:var(--dsw-radius-xs,4px);background:var(--dsw-alias-interactive-bg-hover,transparent);color:var(--dsw-alias-label-secondary,#b9b9b9)}
.dssm-bulk-policy{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary,#b9b9b9);margin:6px 0;cursor:pointer}
.dssm-bulk-results{display:flex;flex-direction:column;gap:4px;max-height:260px;overflow:auto;margin:6px 0;padding:0;list-style:none}
.dssm-bulk-results li{display:flex;align-items:flex-start;flex-wrap:wrap;min-width:0;overflow-wrap:anywhere;gap:8px;font-size:12px;padding:4px 6px;border-radius:var(--dsw-radius-xs,4px);background:var(--dsw-alias-interactive-bg-hover,transparent)}
.dssm-bulk-results .dssm-bulk-status{flex:none;font-weight:600}
.dssm-bulk-results .dssm-bulk-status.ok{color:var(--dsw-alias-state-success-primary,#51b976)}
.dssm-bulk-results .dssm-bulk-status.failed{color:var(--dsw-alias-state-error-primary,#ef7272)}
.dssm-bulk-results .dssm-bulk-detail{margin-left:auto;min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-tertiary,#a0a0a0);max-width:50%}
.dssm-bulk-results .dssm-bulk-name,.dssm-bulk-results .dssm-bulk-reason{min-width:0;overflow-wrap:anywhere}
.dssm-bulk-progress{display:flex;align-items:center;gap:8px;margin:8px 0 2px;min-width:0}
.dssm-bulk-progress-text{font-size:12px;color:var(--dsw-alias-label-secondary,#b9b9b9);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
`,Ks=`
.dssm-filter-actions .dssm-refresh-action{display:inline-flex;align-items:center;gap:4px;width:auto;min-width:0;height:22px;padding:0 8px;flex:none}
.dssm-refresh-action .dssm-repo-spinner{margin:0}
.dssm-repo-source-head{cursor:pointer}
.dssm-repo-source-head .dssm-source-toggle{flex:none}
.dssm-repo-source-head .dssm-source-title,.dssm-upd-group-head .dssm-source-title{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssm-source-link{display:inline-flex;align-items:center;gap:4px;min-width:0;flex:0 1 auto;color:inherit;text-decoration:none;border-radius:var(--dsw-radius-xs,4px);padding:0 2px}
.dssm-source-link:hover{color:var(--dsw-alias-brand-primary,#4d8df9)}
.dssm-source-link:hover .dssm-source-title{text-decoration:underline;text-underline-offset:3px}
.dssm-source-link:focus-visible{outline:2px solid var(--dsw-alias-border-l3,#555);outline-offset:2px}
.dssm-source-ext{opacity:0;font-size:11px;flex:none;transition:opacity .12s}
.dssm-source-link:hover .dssm-source-ext,.dssm-source-link:focus-visible .dssm-source-ext{opacity:1}
.dssm-repo-meta{display:inline-flex;max-width:100%;align-items:center;vertical-align:middle;font-variant-numeric:tabular-nums}
.dssm-repo-version{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssm-version-sep{display:inline-block;flex:none;width:3px;height:3px;margin:0 4px;border-radius:50%;background:currentColor;opacity:.55;vertical-align:middle}
.dssm-repo-stars{display:inline-flex;flex:none;align-items:center;gap:3px}
.dssm-star-icon{display:block;flex:none;color:var(--dsw-alias-state-warn-primary,#f59e0b)}
.dssm-source-head.dssm-repo-source-head{gap:10px}
.dssm-repo-source-head .dssm-count{padding:0}
.dssm-upd-panel{border:0.5px solid var(--dsw-alias-border-l2,#494949);border-radius:var(--dsw-radius-xl,20px);background:transparent;margin:0 0 10px;overflow:hidden}
.dssm-upd-head{display:flex;align-items:center;gap:8px;width:100%;padding:9px 12px;border:0;background:transparent;color:var(--dsw-alias-label-primary,#eee);cursor:pointer;font-size:13px;text-align:left}
.dssm-upd-head:hover{background:var(--dsw-alias-interactive-bg-hover,transparent)}
.dssm-upd-dot{width:8px;height:8px;border-radius:50%;background:var(--dsw-static-deepseek-450,#4D6BFE);flex:none}
.dssm-upd-title{font-weight:650}
.dssm-upd-sub{color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:12px}
.dssm-upd-chev{margin-left:auto;color:var(--dsw-alias-label-tertiary,#a0a0a0);display:inline-flex}
.dssm-upd-body{border-top:0.5px solid var(--dsw-alias-border-l1,#3a3a3a);padding:6px 12px 10px}
.dssm-upd-group-head{display:flex;align-items:center;gap:8px;padding:6px 0 4px;font-size:13px;font-weight:650;min-width:0}
.dssm-upd-item{display:flex;align-items:center;gap:10px;padding:7px 0 7px 24px;border-top:0.5px dashed var(--dsw-alias-border-l1,#3a3a3a);min-width:0}
.dssm-upd-name{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssm-upd-loc{color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.dssm-upd-tag{font-size:11px;font-weight:700;color:color-mix(in srgb, var(--dsw-static-deepseek-450,#4D6BFE) 70%, var(--dsw-alias-label-primary,#1F2023));border:0.5px solid var(--dsw-static-deepseek-450,#4D6BFE);background:color-mix(in srgb, var(--dsw-static-deepseek-450,#4D6BFE) 8%, transparent);border-radius:999px;padding:1px 8px;flex:none}
.dssm-upd-item button{flex:none;margin-left:auto}
.dssm-upd-foot{display:flex;align-items:center;gap:10px;margin-top:8px;padding-top:8px;border-top:0.5px solid var(--dsw-alias-border-l1,#3a3a3a)}
.dssm-upd-hint{color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:12px;flex:1;min-width:0}
.dssm-upd-foot button{flex:none}
@media(prefers-reduced-motion:reduce){.dssm-source-ext{transition:none}}
`;function Go(r){return r.ref||r.defaultBranch||""}function qs(r){let e=r.stars;return typeof e=="number"&&Number.isSafeInteger(e)&&e>=0?e:null}function Qs(r,e){let m=r.commit?r.commit.slice(0,7):e;return[Go(r),m,r.subdirectory||""].filter(Boolean)}function Xo({react:r,Modal:e,Input:m,Button:p,Checkbox:h,SourceSelect:y,destination:N,api:b,headers:z,translateError:H,getLocale:A,IconLoading:J,IconRefresh:B}){let l=r.createElement,fe=J||function(X){let u=X?.size||14;return l("svg",{width:u,height:u,viewBox:"0 0 16 16",fill:"none",className:X?.className,"aria-hidden":"true",strokeWidth:1.3},l("path",{d:"M12.596 12.596C11.687 13.5049 10.5288 14.1239 9.26798 14.3747C8.00716 14.6255 6.70028 14.4968 5.51261 14.0048C4.32494 13.5129 3.30981 12.6798 2.59557 11.611C1.88134 10.5421 1.50008 9.2855 1.5 7.99998C1.50008 6.71446 1.88134 5.45783 2.59557 4.38898C3.30981 3.32013 4.32494 2.48707 5.51261 1.99513C6.70028 1.50319 8.00716 1.37447 9.26798 1.62524C10.5288 1.87602 11.687 2.49502 12.596 3.40398",stroke:"currentColor"}))},xe=B||function(X){let u=X?.size||14;return l("svg",{width:u,height:u,viewBox:"0 0 16 16",fill:"none",className:X?.className,"aria-hidden":"true",strokeWidth:1.3},l("path",{d:"M14.5001 8C14.5 9.28552 14.1188 10.5422 13.4045 11.611C12.6903 12.6799 11.6752 13.5129 10.4875 14.0049C9.29982 14.4968 7.99295 14.6255 6.73212 14.3747C5.4713 14.124 4.31314 13.505 3.4041 12.596C2.49514 11.687 1.87614 10.5288 1.62537 9.26798C1.37459 8.00716 1.50331 6.70028 1.99525 5.51261C2.48719 4.32494 3.32025 3.30981 4.3891 2.59557C5.45795 1.88134 6.71458 1.50008 8.0001 1.5C9.9001 1.5 11.7001 2.3 13.0001 3.6L14.5001 5.1",stroke:"currentColor"}),l("path",{d:"M14.4999 1.5V5.1H10.8999",stroke:"currentColor"}))};function R(j){return l("svg",{className:"dssm-fold-chevron"+(j?" is-open":""),viewBox:"0 0 16 16",width:12,height:12,fill:"none",stroke:"currentColor",strokeWidth:1.5,"aria-hidden":!0},l("path",{d:"M4 6l4 4 4-4",strokeLinecap:"round",strokeLinejoin:"round"}))}let Y=p,{DestinationPicker:Ae,defaultDestination:Lt,destinationPayload:je,destinationReady:K}=N;return function({active:X,t:u,onInstalled:et,presetDestinations:ve=[]}){let[Ee,tt]=r.useState([]),[E,Je]=r.useState([]),[gt,ge]=r.useState([]),[q,at]=r.useState(!1),[Se,Za]=r.useState(null),[ra,$]=r.useState(null),[ke,At]=r.useState(null),[Na,Ja]=r.useState(""),[Ye,La]=r.useState(""),[oa,Ft]=r.useState(""),[sa,Wt]=r.useState({}),[v,G]=r.useState(null),[rt,Me]=r.useState(()=>{try{let t=sessionStorage.getItem("dssm-bulk-selection");return t?JSON.parse(t):{}}catch{return{}}});r.useEffect(()=>{try{sessionStorage.setItem("dssm-bulk-selection",JSON.stringify(rt))}catch{}},[rt]);let[ce,ot]=r.useState(null),[Ar,Er]=r.useState({localModified:"skip"}),st=r.useRef(!1),[Et,Kt]=r.useState(null),[qt,Pt]=r.useState(!1),Tt=r.useRef(null),[Ya,Ce]=r.useState(!1);function It(){Tt.current&&(Ce(!0),Tt.current.abort())}let[te,Mt]=r.useState(Lt()),[Re,Pr]=r.useState([]),[ae,Aa]=r.useState("github"),[Tr,Ga]=r.useState(!1),[re,Ir]=r.useState(""),[na,Ea]=r.useState(""),[Pa,la]=r.useState(""),[zt,Xa]=r.useState([]),[Mr,Ta]=r.useState([]),[zr,_a]=r.useState([]),[nt,jr]=r.useState([]),[Ge,Qt]=r.useState([]),[ia,ht]=r.useState("idle");function Be(t){if(typeof navigator>"u"||!navigator.clipboard){ht("failed");return}navigator.clipboard.writeText(t).then(()=>{ht("copied"),setTimeout(()=>ht("idle"),1500)}).catch(()=>ht("failed"))}let[Ia,Br]=r.useState(!0),[lt,Ma]=r.useState(!1),[ca,$a]=r.useState(!1),[er,za]=r.useState([]),[ja,da]=r.useState(!1),[tr,bt]=r.useState(!1),ua=r.useRef(0),Xe=r.useRef(null),Ne=r.useRef(null),[Zt,Hr]=r.useState(""),[it,ar]=r.useState(""),[Jt,Ba]=r.useState([]),[yt,me]=r.useState(!1),[jt,rr]=r.useState(!1),Fe=r.useRef(0),Bt=r.useRef(null),ct=r.useRef(null),pa=r.useRef({cursor:null,count:0,hasMore:!0}),vt=r.useRef(null),Dr=r.useRef(null),[dt,or]=r.useState({url:"",ref:"",subdirectory:""}),We=r.useRef(!1),V=r.useRef(!0),[He,Ht]=r.useState(0),ma=r.useRef(0);r.useEffect(()=>{if(!X||!He||ae!=="github")return;let t=new AbortController,s=setTimeout(i,1e3);async function i(){try{let c=await b("/repositories/stars",{signal:t.signal});if(t.signal.aborted||He!==ma.current)return;let d=new Map(c.repositories.map(g=>[g.id,g.stars]));tt(g=>g.map(L=>d.has(L.id)?{...L,stars:d.get(L.id)}:L)),c.starsPending?s=setTimeout(i,1e3):Ht(0)}catch{!t.signal.aborted&&He===ma.current&&Ht(0)}}return()=>{t.abort(),clearTimeout(s)}},[X,He,ae]),r.useEffect(()=>(V.current=!0,()=>{V.current=!1}),[]);async function Pe(){let t=await b("/repositories");if(V.current){let s=t.installRoots||[];ma.current++,Ht(t.starsPending?ma.current:0);let i=s.filter(c=>c.key==="dsh"||c.key==="agents");tt(t.repositories||[]),Je(i),ge(s),Ta(t.catalogInstalls||[]),_a(t.catalogCopies||[]),jr(t.catalogUnknownIds||[]),Qt(t.catalogWarnings||[]),kt(t.repositories||[]),te.scope==="user"&&!i.some(c=>c.key===te.location&&c.available)&&Mt({...te,location:i.find(c=>c.available)?.key||"dsh"}),b("/workspaces").then(c=>{V.current&&Pr(c.items||[])}).catch(()=>{})}return t}async function uo(t){for(let s of[0,350,900]){s&&await new Promise(i=>setTimeout(i,s));try{if(((await Pe())?.catalogCopies||[]).some(t))return!0}catch{}}return!1}function fa(t){let s=gt.find(c=>c.key===t),i=(ve||[]).find(c=>c.key===t);if(s)return{...s,...i?{label:i.name||s.label,path:s.path||i.path||""}:{}};if(i)return{key:i.key,path:i.path||"",label:i.name,available:i.available!==!1}}function sr(t){if(t.key==="dsh"||t.key==="agents")return u(t.key==="dsh"?"repo.rootDsh":"repo.rootAgents");let s="root."+(t.localeKey||t.key),i=u(s);return i===s?t.label:i}function Or(t){let s=t.startsWith("preset-")?fa(t):E.find(d=>d.key===t);if(s)return sr(s);if(t.startsWith("preset-"))return u("repo.scope.preset")+" \xB7 "+t.replace(/^preset-/,"");let i="root."+t,c=u(i);return c===i?t:c}function le(t){if(t.installedWorkspace){let s=c=>{let d=c.replace(/\\/g,"/").replace(/\/+$/,"");return/^(?:[a-z]:\/|\/\/)/i.test(d)?d.toLowerCase():d},i=Re.find(c=>c.projectRoot&&s(c.projectRoot)===s(t.installedWorkspace));return i?.available&&i.registeredPaths[0]?{workspace:i.registeredPaths[0]}:null}if(t.installedRoot&&t.installedRoot.startsWith("preset-")){let s=fa(t.installedRoot);return s&&s.available?{root:t.installedRoot}:null}return t.installedRoot==="dsh"||t.installedRoot==="agents"?{root:t.installedRoot}:null}function nr(t){return t.installedWorkspace||t.installedRoot?oe(t):""}function Dt(t){let s=t.replace(/\\/g,"/").replace(/\/+$/,"");return/^(?:[a-z]:\/|\/\/)/i.test(s)?s.toLowerCase():s}function Yt(t){let s=Re.find(d=>d.projectRoot&&Dt(d.projectRoot)===Dt(t));if(s?.name)return s.name;let i=t.replace(/[\\/]+$/,""),c=Math.max(i.lastIndexOf("/"),i.lastIndexOf("\\"));return c>=0?i.slice(c+1):i}function Z(t){let s=!!t.installedWorkspace,i=s?"dsh":t.installedRoot;if(!s&&i&&i.startsWith("preset-")){let k=fa(i),I=(k?sr(k):i.replace(/^preset-/,"")).replace(/^(?:预设:\s*|Preset:\s*)/,""),P=u("repo.scope.preset"),ye=k?.path||"";return{lead:[P,I].filter(Boolean).join(" \xB7 "),path:ye}}let c=u(i==="agents"?"repo.source.agents":"repo.source.dsh"),d=u(s?"repo.scope.project":"repo.scope.user"),g=s?t.installedWorkspace||"":E.find(k=>k.key===i)?.path||"";return{lead:s?[d,Yt(t.installedWorkspace||""),c].filter(Boolean).join(" \xB7 "):[d,c].filter(Boolean).join(" \xB7 "),path:g}}function oe(t){let s=Z(t);return s.path?s.lead+" "+s.path:s.lead}function lr(t){let s=Z(t);return l("div",{className:"dssm-repo-metadata",title:oe(t)},l("span",{className:"dssm-location-lead"},s.lead),s.path?l("span",{className:"dssm-location-path",title:s.path},s.path):null)}function ga(t){return t.slice().sort((s,i)=>+!!s.installedWorkspace-+!!i.installedWorkspace)}function Ot(t){return ga((t.installations??(t.installedRoot?[t]:[])).filter(s=>s.tracked===!0))}function ir(t){return t.valid!==!1&&t.status!=="invalid"&&(t.status==="available"||Ot(t).length>0)}function Te(t,s){return"install"+t.id+""+s.path}function _e(t,s,i){return"copy"+t.id+""+s.path+""+(i.installedRoot||"")+""+(i.installedWorkspace||"")}function cr(t){Me(s=>{let i={...s};return i[t]?delete i[t]:i[t]=!0,i})}function Ie(){Me({})}function kt(t){Me(s=>{let i={};for(let g of t)for(let L of g.skills){L.status==="available"&&(i[Te(g,L)]=!0);for(let k of Ot(L))i[_e(g,L,k)]=!0}let c={},d=!1;for(let g of Object.keys(s))i[g]?c[g]=!0:d=!0;return d?c:s})}function wt(t){let s=t,i=H(u,t)||s.message||String(t),c=s?.params?.path;return typeof c=="string"&&c&&!i.includes(c)?i+" \xB7 "+c:i}function Vr(t){if(t.payload)return wt(t.payload);if(t.key){let s=t.params||(t.name?{name:t.name,names:t.name}:void 0),i=u(t.key,s),c=t.name&&!i.includes(t.name)?" \xB7 "+t.name:"";return i+c}return t.text||""}async function he(t,s=!0,i=!1){if(!We.current){We.current=!0,i||(at(!0),$(null));try{await t(),s&&await Pe()}catch(c){let d=c;V.current&&$({error:!0,payload:d})}finally{We.current=!1,V.current&&at(!1)}}}function we(t,s){return b(`/repositories/${t}`,{method:"POST",headers:z,body:JSON.stringify(s)})}let ha=r.useRef(!1);async function ba(t=!1,s=!1,i=re){if(!X||i.trim()||vt.current||s&&ha.current)return;let c=pa.current;if(!t&&(!c.hasMore||c.count>=100))return;s&&(ha.current=!0);let d=t?0:c.count,g=new AbortController;vt.current=g,Ma(!0),$a(!1),t&&(pa.current={cursor:null,count:0,hasMore:!0},Xa([]));try{let L=new URLSearchParams({sort:"downloads",limit:String(Math.min(10,100-d))}),k=t?null:c.cursor;k&&L.set("cursor",k);let x=await b(`/clawhub/list?${L.toString()}`,{signal:g.signal});if(vt.current!==g||g.signal.aborted||!V.current)return;if(!Array.isArray(x.items))throw new Error("ClawHub response has no items array");let I=x.items.flatMap(C=>{if(typeof C.ownerHandle!="string"||!C.ownerHandle||typeof C.slug!="string"||!C.slug)return[];let ne=Qe=>typeof Qe=="number"&&Number.isFinite(Qe)?Qe:void 0;return[{id:C.ownerHandle+"/"+C.slug,owner:C.ownerHandle,slug:C.slug,name:typeof C.displayName=="string"&&C.displayName?C.displayName:C.slug,source:C.ownerHandle+"/"+C.slug,description:typeof C.summary=="string"?C.summary:"",downloads:ne(C.stats?.downloads),installs:ne(C.stats?.installs),stars:ne(C.stats?.stars)}]}).slice(0,Math.max(0,100-d)),P=typeof x.nextCursor=="string"&&x.nextCursor?x.nextCursor:null,ye=d+I.length;if(pa.current={cursor:P,count:ye,hasMore:!!P&&ye<100},!V.current)return;Xa(C=>[...t?[]:C,...I].slice(0,100)),Br(pa.current.hasMore)}catch{vt.current===g&&!g.signal.aborted&&V.current&&$a(!0)}finally{vt.current===g&&(vt.current=null,ha.current=!1,V.current&&Ma(!1))}}function Ur(){Ne.current&&clearTimeout(Ne.current),Ne.current=null,ua.current++,Xe.current?.abort(),Xe.current=null,V.current&&da(!1)}async function xt(t){let s=++ua.current,i=new AbortController;Xe.current?.abort(),Xe.current=i,za([]),da(!0),bt(!1);try{let c=new URLSearchParams({q:t,limit:"100"}),d=await b(`/clawhub/search?${c.toString()}`,{signal:i.signal});if(!Array.isArray(d.results))throw new Error("ClawHub search response has no results array");let g=k=>typeof k=="number"&&Number.isFinite(k)?k:void 0,L=d.results.flatMap(k=>{if(typeof k.source=="string"&&k.source!=="clawhub")return[];let x=typeof k.ownerHandle=="string"?k.ownerHandle:k.owner?.handle;return typeof x!="string"||!x||typeof k.slug!="string"||!k.slug?[]:[{id:typeof k.id=="string"?k.id:x+"/"+k.slug,owner:x,slug:k.slug,name:typeof k.displayName=="string"&&k.displayName?k.displayName:k.slug,source:x+"/"+k.slug,description:typeof k.summary=="string"?k.summary:"",downloads:g(k.downloads)??g(k.stats?.downloads),installs:g(k.stats?.installs),stars:g(k.stats?.stars)}]});s===ua.current&&V.current&&za(L)}catch(c){let d=c?.name==="AbortError";s===ua.current&&V.current&&!d&&bt(!0)}finally{s===ua.current&&(Xe.current=null,V.current&&da(!1))}}function po(t){Ir(t),Ur(),za([]),bt(!1);let s=t.trim().slice(0,100);if(!s){ae==="clawhub"&&!zt.length&&!lt&&ba(!0,!1,s);return}da(!0),Ne.current=setTimeout(()=>{Ne.current=null,xt(s)},300)}function mo(){ct.current&&clearTimeout(ct.current),ct.current=null,Fe.current++,Bt.current?.abort(),Bt.current=null,V.current&&me(!1)}async function Ha(t){let s=++Fe.current,i=new AbortController;Bt.current?.abort(),Bt.current=i,Ba([]),me(!0),rr(!1);try{let c=await b(`/skills-sh/search?q=${encodeURIComponent(t)}`,{signal:i.signal});s===Fe.current&&V.current&&Ba(c.skills)}catch(c){let d=c?.name==="AbortError";s===Fe.current&&V.current&&!d&&rr(!0)}finally{s===Fe.current&&(Bt.current=null,V.current&&me(!1))}}function fo(t){Hr(t),ct.current&&clearTimeout(ct.current),ct.current=null,Fe.current++,Bt.current?.abort(),Bt.current=null,Ba([]),me(!1),rr(!1);let s=t.trim();s&&(ct.current=setTimeout(()=>{ct.current=null,Ha(s)},300))}function dr(t){G(null),Aa(t),Ie()}function go(t){let s=t.getBoundingClientRect(),i=t.parentElement;for(;i;){let c=getComputedStyle(i);if(/(auto|scroll)/.test(`${c.overflowY} ${c.overflow}`)&&i.scrollHeight>i.clientHeight+1){let d=i.getBoundingClientRect();return s.top<=d.bottom+80&&s.bottom>=d.top}i=i.parentElement}return s.top<=window.innerHeight+80}function ho(t){if(v||t.defaultPrevented||t.deltaY<=0||ae!=="clawhub"||re.trim()||!Ia||ca||!t.target||!t.currentTarget.contains(t.target))return;let s=Dr.current;!s||typeof s.getBoundingClientRect!="function"||!go(s)||ba(!1,!0)}async function Fr(t){let s=await we("refresh",{id:t}),i=s.error||s.data?.error;i&&$({error:!0,payload:i})}function ur(t){return Ga(!1),he(async()=>{let s=[],i;try{for(let c=0;c<t.length;c++){let d=t[c];Za({id:d.id,name:d.owner+"/"+d.name,index:c+1,total:t.length});let g=await we("refresh",{id:d.id}),L=g.error||g.data?.error;L&&(s.push(d.owner+"/"+d.name),i=L)}if(await Pe(),V.current)if(s.length===0)$({key:"repo.refreshed"});else if(s.length===t.length)$({error:!0,payload:i});else{let d=(A?.()||(typeof navigator<"u"?navigator.language:"")||"zh").toLowerCase().startsWith("en")?", ":"\u3001";$({error:!0,key:"repo.partialRefreshFailed",params:{names:s.join(d)}})}}finally{V.current&&Za(null)}},!1,!0)}function bo(t,s){return he(async()=>{ht("idle"),G({type:"detail",repo:t,loading:!0});try{let i=await we("detail",{id:t.id,path:s.path});V.current&&G({type:"detail",detail:i,repo:t})}catch(i){let c=i;throw V.current&&G({type:"detail",repo:t,failed:!0}),c}},!1,!0)}function Wr(t){return he(async()=>{ht("idle"),G({type:"catalog-detail",loading:!0});try{let s=await b("/catalog/detail",{method:"POST",headers:z,body:JSON.stringify(t)});V.current&&G({type:"catalog-detail",detail:s})}catch(s){let i=s;throw V.current&&G({type:"catalog-detail",failed:!0}),i}},!1,!0)}function Da(t){We.current||($(null),G({type:"catalog-install",target:t}))}function ya(){if(!v||v.type!=="catalog-install"||!K(te,Re,E,ve))return;let t=v.target,s=je(te),i=t.catalog==="skillsh"?`skillsh:${t.source}/${t.skillId}`:`clawhub:${t.owner}/${t.slug}`,c=s.root||"dsh";return he(async()=>{let d=new AbortController;Tt.current=d,Ce(!1);try{let g=await b("/catalog/install",{method:"POST",headers:z,body:JSON.stringify({...t,...s}),signal:d.signal});if(!V.current)return;Ta(k=>k.includes(i)?k:[...k,i]),_a(k=>k.some(x=>x.id===i&&x.installedRoot===c&&x.installedWorkspace===s.workspace)?k:[...k,{id:i,name:g.name,installedRoot:c,...s.workspace?{installedWorkspace:s.workspace}:{},canUninstall:!0}]),$({key:"repo.installSuccess",name:t.name}),G(null);let L=await Promise.allSettled([Pe(),Promise.resolve().then(()=>et?.())]);V.current&&L.some(k=>k.status==="rejected")&&$({key:"repo.catalog.installRefreshWarning",name:t.name})}catch(g){if(d.signal.aborted){let L=await uo(k=>k.id===i&&k.installedRoot===c&&k.installedWorkspace===s.workspace);if(!V.current)return;L?($({key:"repo.installSuccess",name:t.name}),G(null)):$({key:"repo.installCancelled",name:t.name});return}throw g}finally{Tt.current=null,V.current&&Ce(!1)}},!1)}r.useEffect(()=>{X&&he(Pe,!1)},[X]),r.useEffect(()=>(X&&(ae==="clawhub"?re.trim()?xt(re.trim()):zt.length||ba(!0):ae==="skillsh"&&Zt.trim()&&Ha(Zt.trim())),()=>{Ur(),mo(),vt.current?.abort(),vt.current=null,ha.current=!1,V.current&&Ma(!1)}),[X,ae]);function ie(t,s,i=!0,c=!1,d=!1){return l(Y,{variant:i?"outline":"primary",className:d?"dssm-btn-danger":void 0,disabled:q||c,onClick:s},u(t))}function va(t,s,i=!1){return l(Y,{variant:"outline",className:"dssm-btn-danger",disabled:i,onClick:s},u(t))}function pr(t){return l("svg",{viewBox:"0 0 16 16",width:16,height:16,"aria-hidden":!0,focusable:"false"},l("path",{d:t,fill:"none",stroke:"currentColor",strokeWidth:1.5,strokeLinecap:"round",strokeLinejoin:"round"}))}function Kr(t){let s=t.toLocaleString(A?.()||void 0),i=u("repo.catalog.stars")+" \xB7 "+s;return l("span",{key:"stars",className:"dssm-repo-stars",role:"img","aria-label":i,title:i},l("svg",{viewBox:"1.6 1.31 12.8 12.8",width:13,height:13,"aria-hidden":!0,focusable:"false",className:"dssm-star-icon"},l("path",{d:"M8 1.7l1.94 3.93 4.34.63-3.14 3.06.74 4.32L8 11.67l-3.88 2.04.74-4.32L1.72 6.26l4.34-.63z",fill:"currentColor"})),l("span",null,s))}function qr(t){return l("span",{key:t,className:"dssm-version-sep","aria-hidden":!0})}function Ke(t,s,i=!1,c){var d=t==="repo.uninstall"||t==="repo.uninstalling"||t==="repo.remove",g=t==="repo.installed"||t==="repo.installedSuccess",L=t==="repo.conflict",k=t==="repo.refresh"||t==="repo.refreshing",x=k?null:t==="repo.detail"?"M4 2.5h5.2L12.5 5.8V13.5H4zM9.2 2.8V6h3.2":t==="repo.installElsewhere"?"M8 3v10M3 8h10":t==="repo.installed"?"M3.5 8.2 6.5 11.2 12.5 4.8":t==="repo.review"?"M2.5 8s2.2-3.5 5.5-3.5S13.5 8 13.5 8s-2.2 3.5-5.5 3.5S2.5 8 2.5 8M8 6.3a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4":t==="repo.rollback"?"M3.5 6.5A4.5 4.5 0 1 1 5 11.5M3.5 3.5v3h3":d?"M3.5 4.5h9M6.2 4.5V3.2h3.6v1.3M4.4 4.5l.6 8h6l.6-8":L?"M8 2.5l5.5 10.5H2.5L8 2.5zm0 3.5v3.5m0 2v.5":"M8 2.5v7M5.2 7.2 8 10l2.8-2.8M3.5 13.5h9",I=k?l(xe,{size:14}):pr(x);return l(Y,Object.assign({variant:"outline",size:"sm",className:"dssm-icon-action"+(d?" dssm-icon-danger":g?" dssm-icon-success":L?" dssm-icon-warn":""),"aria-label":u(t),title:c||u(t),icon:I,disabled:q||i,onClick:s,style:Object.assign({width:22,minWidth:22,height:22,padding:0,display:"inline-flex",alignItems:"center",justifyContent:"center",borderRadius:"var(--dsw-radius-sm, 8px)"},d?{color:"var(--dsw-alias-state-error-primary, #ef7272)"}:{})},d?{danger:!0}:{}))}function mr(t){G({type:"remove",repo:t})}function Qr(t,s){if(typeof t!="number"&&typeof s!="number")return null;var i=A?.()||u("format.locale"),c=typeof t=="number"?t.toLocaleString(i):"0",d=typeof s=="number"?s.toLocaleString(i):"0";return l("div",{className:"dssm-repo-metadata"},u("token.detailLine",{description:c,body:d}))}function fr(t,s=16){let i=t.url||"",c="GitHub",d="0 0 32 32",g="M16 0C7.16 0 0 7.16 0 16C0 23.08 4.58 29.06 10.94 31.18C11.74 31.32 12.04 30.84 12.04 30.42C12.04 30.04 12.02 28.78 12.02 27.44C8 28.18 6.96 26.46 6.64 25.56C6.46 25.1 5.68 23.68 5 23.3C4.44 23 3.64 22.26 4.98 22.24C6.24 22.22 7.14 23.4 7.44 23.88C8.88 26.3 11.18 25.62 12.1 25.2C12.24 24.16 12.66 23.46 13.12 23.06C9.56 22.66 5.84 21.28 5.84 15.16C5.84 13.42 6.46 11.98 7.48 10.86C7.32 10.46 6.76 8.82 7.64 6.62C7.64 6.62 8.98 6.2 12.04 8.26C13.32 7.9 14.68 7.72 16.04 7.72C17.4 7.72 18.76 7.9 20.04 8.26C23.1 6.18 24.44 6.62 24.44 6.62C25.32 8.82 24.76 10.46 24.6 10.86C25.62 11.98 26.24 13.4 26.24 15.16C26.24 21.3 22.5 22.66 18.94 23.06C19.52 23.56 20.02 24.52 20.02 26.02C20.02 28.16 20 29.88 20 30.42C20 30.84 20.3 31.34 21.1 31.18C27.42 29.06 32 23.06 32 16C32 7.16 24.84 0 16 0V0Z";/gitee\.com/i.test(i)?(c="Gitee",d="0 0 24 24",g="M11.984 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12a12 12 0 0 0 12-12A12 12 0 0 0 12 0zm6.09 5.333c.328 0 .593.266.592.593v1.482a.594.594 0 0 1-.593.592H9.777c-.982 0-1.778.796-1.778 1.778v5.63c0 .327.266.592.593.592h5.63c.982 0 1.778-.796 1.778-1.778v-.296a.593.593 0 0 0-.592-.593h-4.15a.59.59 0 0 1-.592-.592v-1.482a.593.593 0 0 1 .593-.592h6.815c.327 0 .593.265.593.592v3.408a4 4 0 0 1-4 4H5.926a.593.593 0 0 1-.593-.593V9.778a4.444 4.444 0 0 1 4.445-4.444h8.296Z"):/gitlab(\.|\/)/i.test(i)?(c="GitLab",d="0 0 24 24",g="m23.6 9.593l-.033-.086L20.3.98a.85.85 0 0 0-.336-.405a.875.875 0 0 0-1 .054a.9.9 0 0 0-.29.44L16.47 7.818H7.537L5.333 1.07a.86.86 0 0 0-.29-.441a.875.875 0 0 0-1-.054a.86.86 0 0 0-.336.405L.433 9.502l-.032.086a6.066 6.066 0 0 0 2.012 7.01l.01.009l.03.021l4.977 3.727l2.462 1.863l1.5 1.132a1.01 1.01 0 0 0 1.22 0l1.499-1.132l2.461-1.863l5.006-3.75l.013-.01a6.07 6.07 0 0 0 2.01-7.002"):i&&!/github\.com/i.test(i)&&(c="Git",d="0 0 24 24",g="M23.546 10.93L13.067.452a1.55 1.55 0 0 0-2.188 0L8.708 2.627l2.76 2.76a1.838 1.838 0 0 1 2.327 2.341l2.658 2.66a1.838 1.838 0 0 1 1.9 3.039a1.837 1.837 0 0 1-2.6 0a1.85 1.85 0 0 1-.404-1.996L12.86 8.955v6.525c.176.086.342.203.488.348a1.85 1.85 0 0 1 0 2.6a1.844 1.844 0 0 1-2.609 0a1.834 1.834 0 0 1 0-2.598c.182-.18.387-.316.605-.406V8.835a1.834 1.834 0 0 1-.996-2.41L7.636 3.7L.45 10.881c-.6.605-.6 1.584 0 2.189l10.48 10.477a1.545 1.545 0 0 0 2.186 0l10.43-10.43a1.544 1.544 0 0 0 0-2.187");let k=(A?.()||(typeof navigator<"u"?navigator.language:"")||"zh").toLowerCase().startsWith("en")?" repository":" \u4ED3\u5E93",[x,I,P,ye]=d.split(" ").map(Number),C=`${x-1} ${I-1} ${P+2} ${ye+2}`;return l("span",{className:"dssm-source-brand",title:c+k},l("svg",{viewBox:C,width:s,height:s,fill:"currentColor","aria-hidden":!0,style:{overflow:"visible"}},l("path",{d:g})))}function yo(t){return Se&&Se.id===t.id?l(Y,{variant:"outline",size:"sm",className:"dssm-icon-action",disabled:!0,"aria-busy":!0,"aria-label":u("repo.refreshing"),title:u("repo.refreshing"),icon:l(fe,{size:14,className:"dssm-repo-spinner"}),style:{width:22,minWidth:22,height:22,padding:0,display:"inline-flex",alignItems:"center",justifyContent:"center",borderRadius:"var(--dsw-radius-sm, 8px)"}}):Ke("repo.refresh",()=>ur([t]))}function gr(t){return Go(t)}function vo(){return Ee.length?Ee.map(t=>l("div",{key:t.id,className:"dssm-repo-row dssm-repo-manage-row"},l("div",{className:"dssm-repo-main"},l("div",{className:"dssm-name",style:{display:"flex",alignItems:"center",gap:"6px"}},fr(t),l("span",null,t.owner+"/"+t.name)),l("div",{className:"dssm-note"},[gr(t),t.subdirectory].filter(Boolean).join(" \xB7 ")),l("div",{className:"dssm-repo-metadata"},t.refreshedAt?u("repo.updated")+" \xB7 "+new Date(t.refreshedAt).toLocaleString(A?.()||u("format.locale")):u("repo.notScanned"))),l("div",{className:"dssm-repo-actions"},yo(t),Ke("repo.remove",()=>mr(t))))):l("div",{className:"dssm-empty"},u("repo.empty"))}function ko(t,s=!1){let i=Se&&(!s||Se.id===t[0]?.id);return l(Y,{variant:"outline",disabled:q||!!Se||!t.length,"aria-busy":!!i,onClick:()=>ur(t)},i?l(fe,{size:14,className:"dssm-repo-spinner"}):null,u(i?"repo.refreshing":"repo.refresh"))}function wo(t){return t?t.type==="bulk-review"?ce?.phase==="running":t.type==="install"||t.type==="uninstall"||t.type==="catalog-install"||t.type==="catalog-uninstall"||t.type==="review"||t.type==="rollback":!1}function qe(){We.current&&wo(v)||(ht("idle"),v&&(v.type==="bulk-review"||v.type==="bulk-done")&&ot(null),G(null))}function Oa(t,s,i,c){We.current||t==="uninstall"&&(!c||!c.canUninstall||!le(c))||($(null),G({type:t,repo:s,skill:i,copy:c}))}function Zr(){if(!v||v.type!=="install"&&v.type!=="uninstall")return;let t=v,s=t.type,i=te;if(s==="install"&&!K(i,Re,E,ve))return;let c=s==="install"?je(i):t.copy&&le(t.copy);if(c)return he(async()=>{let d={id:t.repo.id,path:t.skill.path,...c};At({...d,action:s,pending:!0,key:"repo."+s+"Progress"});try{await b(`/repositories/${s}`,{method:"POST",headers:z,body:JSON.stringify(d)})}catch(k){let x=k;throw V.current&&At({...d,action:s,error:!0,payload:x}),x}if(!V.current)return;let g="repo."+s+"Success";At({...d,action:s,key:g}),$({key:g,name:t.skill.name}),G(null);let L=await Promise.allSettled([Pe(),Promise.resolve().then(()=>et?.())]);for(let k of L)if(k.status==="rejected")throw k.reason},!1)}function hr(t,s,i,c=!1){let d=le(i);if(!(!d||(c?!i.canRollback:!i.tracked)))return he(async()=>{let g=await we("preview",{id:t.id,path:s.path,...d,rollback:c});G({type:c?"rollback":"review",repo:t,skill:s,copy:i,detail:g})})}function xo(){if(!v||v.type!=="review"&&v.type!=="rollback")return;let t=v,s=t.type==="rollback",i=le(t.copy);if(i)return he(async()=>{let c={id:t.repo.id,path:t.skill.path,...i};At({...c,pending:!0,key:"repo.updateProgress"});try{await we(s?"rollback":"update",{...c,token:t.detail.token,overwrite:t.detail.localModified})}catch(g){let L=g;throw V.current&&At({...c,error:!0,payload:L}),L}if(!V.current)return;let d=s?"repo.rollbackSuccess":"repo.updateSuccess";At({...c,key:d}),$({key:d}),G(null),et&&await et()})}function So(){if(te.scope==="user")return Or(te.location);if(te.scope==="preset")return te.presetKey?Or(te.presetKey):"";let t=Re.find(s=>s.registeredPaths.includes(te.workspace)||s.projectRoot===te.workspace);return(t?t.name:u("repo.scope.project"))+" \xB7 .dsh/skills"}function Jr(t){return u("repo.bulk.bucket."+(t==="local-modified"?"localModified":t))}function Co(t){let s={};for(let i of t)s[i.bucket]=(s[i.bucket]||0)+1;return s}function br(t,s,i){return t.bucket==="error"?"error":s==="install"?t.bucket==="available"?null:"conflict":s==="uninstall"?t.bucket==="uninstallable"?null:"unavailable":t.bucket==="updatable"||t.bucket==="rollbackable"?null:t.bucket==="unchanged"?"unchanged":t.bucket==="local-modified"?i.localModified==="overwrite"?null:"localModified":"unavailable"}function Ro(t){return t.items.filter(s=>br(s,t.op,t.policy)===null).length}function No(t,s){let i=Ot(t);if(!i.length)return!1;if(s.workspace){let c=Dt(s.workspace),d=Re.find(L=>L.registeredPaths.some(k=>Dt(k)===c)||!!L.projectRoot&&Dt(L.projectRoot)===c),g=d?.projectRoot?Dt(d.projectRoot):null;return i.some(L=>{if(!L.installedWorkspace)return!1;let k=Dt(L.installedWorkspace);return k===c||!!g&&k===g})}return s.root?i.some(c=>!c.installedWorkspace&&(c.installedRoot||"dsh")===s.root):!1}function Yr(t){let s=je(te);return t.map(i=>{if(i.bucket!=="available"&&i.bucket!=="conflict")return i;let c=No(i.skill,s)?"conflict":"available";return c===i.bucket?i:{...i,bucket:c}})}function yr(t,s){ot({op:t,phase:"preflight",items:s,results:[],policy:Ar}),G({type:"bulk-review"})}function vr(t=Oe.installTargets){let s=[],i=new Set;for(let c of t){if(!ir(c.skill))continue;let d=Te(c.repo,c.skill);i.has(d)||(i.add(d),s.push({key:d,repo:c.repo,skill:c.skill,bucket:"available"}))}s.length&&yr("install",s)}function Va(t,s=Oe.copies){let i=[];for(let c of s){let d=c.copy;le(d)&&(t==="update"&&!d.tracked||t==="uninstall"&&!d.canUninstall||t==="rollback"&&!d.canRollback||i.push({key:_e(c.repo,c.skill,d),repo:c.repo,skill:c.skill,copy:d,bucket:t==="uninstall"?"uninstallable":"available"}))}return Gr(t,i)}function Gr(t,s){if(!s.length)return;let i=t==="uninstall"?s.map(c=>({...c,bucket:"uninstallable"})):s;if(t==="uninstall"){yr(t,i);return}return he(async()=>{let c=new Array(i.length),d=new Array(i.length),g=[];for(let L=0;L<i.length;L++){let k=i[L],x=le(k.copy);if(!x){c[L]={...k,bucket:"unavailable"};continue}d[L]=g.length,g.push({item:k,scope:x,rollback:t==="rollback"})}if(g.length){V.current&&$({key:"repo.bulk.checkingAll",params:{total:g.length}});try{let k=[];for(let x=0;x<g.length;x+=100){let I=g.slice(x,x+100),P=await we("previewMany",{items:I.map(C=>({id:C.item.repo.id,path:C.item.skill.path,...C.scope,rollback:C.rollback}))}),ye=P&&Array.isArray(P.results)?P.results:[];k.push(...ye)}for(let x=0;x<i.length;x++){if(c[x])continue;let I=g[d[x]],P=k[d[x]];if(!P||!P.ok){c[x]={...I.item,bucket:"error",error:Object.assign(new Error(P?.error||u("repo.bulk.failed")),{code:P?.code||"error.repo.invalid",params:P?.params})};continue}let ye=Yo(P);c[x]={...I.item,token:P.token,bucket:I.rollback&&ye==="updatable"?"rollbackable":ye}}}catch(L){for(let k=0;k<i.length;k++)c[k]||(c[k]={...i[k],bucket:"error",error:L})}}if(V.current){if(t==="update"&&c.every(L=>L.bucket==="unchanged")){$({key:"repo.bulk.noUpdates",params:{total:c.length}});return}$(null),yr(t,c)}},!1,!0)}function Xr(){st.current=!0,V.current&&Pt(!0)}async function Lo(){let t=ce;if(!t||t.phase!=="preflight"||We.current)return;let s=t.op==="install"?Yr(t.items):t.items;return st.current=!1,Pt(!1),ot({...t,phase:"running",items:s}),he(async()=>{let c=new Map,d=[];for(let x of s){let I=br(x,t.op,t.policy);if(I==="error"){c.set(x.key,{status:"failed",error:x.error});continue}if(I){c.set(x.key,{status:"skipped",reason:I});continue}d.push(x)}d.length&&V.current&&Kt({current:0,total:d.length,name:d[0]?.skill.name});let g=t.op==="install"?je(te):null;if(t.op==="install"&&d.length&&g)for(let x=0;x<d.length;x++){if(st.current){for(let P=x;P<d.length;P++)c.set(d[P].key,{status:"notRun",reason:"cancelled"});break}let I=d[x];V.current&&Kt({current:x+1,total:d.length,name:I.skill.name});try{let P=await we("installMany",{items:[{id:I.repo.id,path:I.skill.path}],...g}),C=(P&&Array.isArray(P.results)?P.results:[])[0];C?C.ok?c.set(I.key,{status:"ok"}):c.set(I.key,{status:"failed",error:Object.assign(new Error(C.error||u("repo.bulk.failed")),{code:C.code,params:C.params})}):c.set(I.key,{status:"failed",error:Object.assign(new Error(u("repo.bulk.failed")),{code:"error.repo.invalid"})})}catch(P){c.set(I.key,{status:"failed",error:P})}}else if(t.op==="uninstall"&&d.length)for(let x=0;x<d.length;x++){if(st.current){for(let P=x;P<d.length;P++)c.set(d[P].key,{status:"notRun",reason:"cancelled"});break}let I=d[x];V.current&&Kt({current:x+1,total:d.length,name:I.skill.name});try{let P=await we("uninstallMany",{items:[{id:I.repo.id,path:I.skill.path,...I.copy?.installedRoot?{root:I.copy.installedRoot}:{},...I.copy?.installedWorkspace?{workspace:I.copy.installedWorkspace}:{}}]}),C=(P&&Array.isArray(P.results)?P.results:[])[0];C?C.ok?c.set(I.key,{status:"ok"}):c.set(I.key,{status:"failed",error:Object.assign(new Error(C.error||u("repo.bulk.failed")),{code:C.code,params:C.params})}):c.set(I.key,{status:"failed",error:Object.assign(new Error(u("repo.bulk.failed")),{code:"error.repo.invalid"})})}catch(P){c.set(I.key,{status:"failed",error:P})}}else if(d.length)for(let x=0;x<d.length;x++){if(st.current){for(let P=x;P<d.length;P++)c.set(d[P].key,{status:"notRun",reason:"cancelled"});break}let I=d[x];V.current&&Kt({current:x+1,total:d.length,name:I.skill.name});try{let P=await we("updateMany",{items:[{id:I.repo.id,path:I.skill.path,...le(I.copy)||{},rollback:t.op==="rollback",token:I.token,overwrite:I.bucket==="local-modified"&&t.policy.localModified==="overwrite"}]}),C=(P&&Array.isArray(P.results)?P.results:[])[0];C?C.ok?c.set(I.key,{status:"ok"}):c.set(I.key,{status:"failed",error:Object.assign(new Error(C.error||u("repo.bulk.failed")),{code:C.code,params:C.params})}):c.set(I.key,{status:"failed",error:Object.assign(new Error(u("repo.bulk.failed")),{code:"error.repo.invalid"})})}catch(P){c.set(I.key,{status:"failed",error:P})}}V.current&&(Kt(null),Pt(!1));let L=s.map(x=>{let I=c.get(x.key)||{status:"notRun"};return{key:x.key,label:x.skill.name,detail:x.copy?oe(x.copy):So(),status:I.status,error:I.error,reason:I.reason}});if(!V.current)return;let k=await Promise.allSettled([Pe(),Promise.resolve().then(()=>et?.())]);V.current&&(ot({...t,phase:"done",items:s,results:L}),G({type:"bulk-done"}),$(k.some(x=>x.status==="rejected")?{key:"repo.bulk.refreshWarning"}:null))},!1)}function Ao(){let t=ce;if(!t||t.phase!=="done")return;let s=new Set(t.results.filter(d=>d.status==="failed").map(d=>d.key)),i=t.items.filter(d=>s.has(d.key));if(!i.length)return;let c=t.op;if(ot(null),G(null),c==="install"){let d=i.flatMap(g=>{let L=Ee.find(x=>x.id===g.repo.id),k=L?.skills.find(x=>x.path===g.skill.path);return L&&k&&ir(k)?[{repo:L,skill:k}]:[]});if(!d.length){$({key:"repo.bulk.nothingToRetry"});return}vr(d);return}return Gr(c,i.map(d=>({...d,token:void 0,bucket:"available",error:void 0})))}function Eo(t){if(t.url)try{let c=new URL(t.url);return c.protocol!=="https:"&&c.protocol!=="http:"||c.username||c.password?null:c.href}catch{return null}let s="https://github.com/"+t.owner+"/"+t.name,i=(t.subdirectory||"").split("/").map(encodeURIComponent).join("/");return t.ref||i?s+"/tree/"+(t.ref||"HEAD")+(i?"/"+i:""):s}function De(t,s=!1){let i=t.owner+"/"+t.name,c=l("span",{className:"dssm-source-title"},i),d=Eo(t);return d?l("a",{className:"dssm-source-link",href:d,target:"_blank",rel:"noopener noreferrer",title:u("repo.openRemote",{name:i}),onClick:g=>g.stopPropagation()},c,s?l("span",{className:"dssm-source-ext","aria-hidden":!0},"\u2197"):null):c}function $e(){if(Se)return null;let t=0,s=de.flatMap(({repo:d,skills:g})=>{let L=g.flatMap(k=>{let x=Ot(k).filter(I=>I.updateAvailable&&I.status!=="invalid"&&le(I));return x.length&&t++,x.map(I=>({repo:d,skill:k,copy:I}))});return L.length?[{repo:d,entries:L}]:[]});if(!s.length)return null;let i=s.flatMap(d=>d.entries),c=!Tr;return l("div",{className:"dssm-upd-panel"+(c?" open":"")},l("button",{type:"button",className:"dssm-upd-head","aria-expanded":c,onClick:()=>Ga(d=>!d)},l("span",{className:"dssm-upd-dot","aria-hidden":!0}),l("span",{className:"dssm-upd-title"},u("repo.updPanel.title",{count:t})),l("span",{className:"dssm-upd-sub"},u("repo.updPanel.sub",{copies:i.length,repos:s.length})),l("span",{className:"dssm-upd-chev","aria-hidden":!0},R(c))),c?l("div",{className:"dssm-upd-body",role:"region","aria-label":u("repo.updPanel.title",{count:t})},s.map(d=>l("div",{key:d.repo.id,className:"dssm-upd-group"},l("div",{className:"dssm-upd-group-head"},fr(d.repo,18),De(d.repo,!0),l("span",{className:"dssm-repo-commit-badge",title:d.repo.commit||u("repo.notScanned")},d.repo.commit?d.repo.commit.slice(0,7):u("repo.notScanned"))),d.entries.map(g=>l("div",{key:_e(g.repo,g.skill,g.copy),className:"dssm-upd-item"},l("span",{className:"dssm-upd-name"},g.skill.name),l("span",{className:"dssm-upd-loc"},oe(g.copy)),l("span",{className:"dssm-upd-tag"},u("repo.update")),l(Y,{variant:"outline",size:"sm",disabled:q,"aria-label":[u("repo.review"),g.skill.name,oe(g.copy)].join(" \xB7 "),onClick:()=>hr(g.repo,g.skill,g.copy)},u("repo.review")))))),l("div",{className:"dssm-upd-foot"},l("span",{className:"dssm-upd-hint"},u("repo.updPanel.hint")),l(Y,{variant:"primary",size:"sm",disabled:q||!!ce&&ce.phase==="running",onClick:()=>Va("update",i)},u("repo.updPanel.bulk",{count:i.length})))):null)}function St(t,s,i){return l(Y,{className:"dssm-icon-action",variant:"outline",size:"sm",disabled:q,"aria-label":u(t),title:u(t),icon:pr(s),style:{width:22,minWidth:22,height:22,padding:0,display:"inline-flex",alignItems:"center",justifyContent:"center",borderRadius:"var(--dsw-radius-sm, 8px)"},onClick:i})}function Gt(t){let s=!!Se;return l(Y,{className:"dssm-refresh-action",variant:"outline",size:"sm",disabled:q||s||!t.length,"aria-busy":s,"aria-label":u(s?"repo.refreshing":"repo.checkUpdates"),title:u(s?"repo.refreshing":"repo.refresh"),onClick:()=>ur(t)},s?l(fe,{size:14,className:"dssm-repo-spinner"}):l(xe,{size:14}),u(s?"repo.refreshing":"repo.checkUpdates"))}function kr(){return l("div",{className:"dssm-filter-actions"},Gt(Ee),St("repo.add","M8 2.5v11M2.5 8h11",()=>{$(null),or({url:"",ref:"",subdirectory:""}),G({type:"add"})}),St("repo.manage","M2.5 4.5h11M2.5 8h11M2.5 11.5h11",()=>{$(null),G({type:"manage"})}))}let Ct=l("div",{key:"repository-actions",className:"dssm-actions"},ko(Ee),ie("repo.add",()=>{$(null),or({url:"",ref:"",subdirectory:""}),G({type:"add"})},!1),ie("repo.manage",()=>{$(null),G({type:"manage"})})),wr=Na.trim().toLowerCase(),de=Ee.filter(t=>!Ye||t.id===Ye).map(t=>({repo:t,skills:t.skills.filter(s=>(!oa||s.status===oa)&&(!wr||`${s.name} ${s.description} ${t.owner}/${t.name}`.toLowerCase().includes(wr)))})),Oe=(()=>{let t=[],s=[],i=[],c=new Set;for(let d of Ee)for(let g of d.skills){let L=Te(d,g),k=!!rt[L];k&&t.push({repo:d,skill:g});let x=!1;for(let I of Ot(g))rt[_e(d,g,I)]&&(s.push({repo:d,skill:g,copy:I}),x=!0);(k||x)&&!c.has(L)&&(c.add(L),i.push({repo:d,skill:g}))}return{installs:t,copies:s,installTargets:i}})(),ka=Oe.installs.length+Oe.copies.length;function Xt(t,s,i){let c=le(i),d=ke?.id===t.id&&ke.path===s.path&&ke.pending&&c&&ke.root===c.root&&ke.workspace===c.workspace;return l("div",{className:"dssm-repo-copy-actions"},i.tracked&&(i.updateAvailable||i.status==="conflict")?Ke("repo.review",()=>hr(t,s,i),!c):null,i.canRollback?Ke("repo.rollback",()=>hr(t,s,i,!0),!c):null,i.canUninstall?Ke(d&&ke.action==="uninstall"?"repo.uninstalling":"repo.uninstall",()=>Oa("uninstall",t,s,i),!c,oe(i)):null)}function wa(t,s,i){let c=le(i),d=_e(t,s,i);return l("div",{className:"dssm-repo-copy",key:JSON.stringify([i.installedRoot,i.installedWorkspace||""])},l(h,{className:"dssm-bulk-check",checked:!!rt[d],disabled:q||!c,label:u("repo.bulk.selectCopy",{name:s.name,target:oe(i)}),onChange:()=>cr(d)}),lr(i),Xt(t,s,i),c?null:l("div",{className:"dssm-note",role:"status"},u("repo.destinationUnavailable")))}let _r=de.map(({repo:t,skills:s})=>{let i=sa[t.id]===void 0?!!wr||!!oa:sa[t.id],c=gr(t),d=Qs(t,u("repo.notScanned")),g=[];d.forEach((C,ne)=>{ne&&g.push(qr("sep-"+ne)),g.push(C)});let L=[c,t.commit||u("repo.notScanned"),t.subdirectory].filter(Boolean).join(" \xB7 "),k=qs(t),x=[];for(let C of s){let ne=Ot(C),Qe=ne.filter(to=>le(to));if(Qe.length)for(let to of Qe)x.push(_e(t,C,to));else!ne.length&&C.status==="available"&&x.push(Te(t,C))}let I=x.length>0&&x.every(C=>rt[C]),P=()=>Me(C=>{let ne={...C};if(I)for(let Qe of x)delete ne[Qe];else for(let Qe of x)ne[Qe]=!0;return ne}),ye=i?s.length?s.map(C=>{let ne=Ot(C),Qe=ne.length===1?ne[0]:void 0,Sr=ne.filter(Vt=>le(Vt)).map(Vt=>_e(t,C,Vt)),Zo=ne.length?Sr.length>0&&Sr.every(Vt=>rt[Vt]):!!rt[Te(t,C)],zs=ne.length?Sr.length>0:C.status==="available",js=()=>{if(!ne.length){cr(Te(t,C));return}Me(Vt=>{let Po={...Vt};if(Zo)for(let To of Sr)delete Po[To];else for(let To of Sr)Po[To]=!0;return Po})};return l("div",{key:C.path,className:"dssm-repo-row"},l("div",{className:"dssm-repo-head"},l(h,{className:"dssm-bulk-check",checked:Zo,disabled:q||!zs,label:u("repo.bulk.selectSkill",{name:C.name}),onChange:js}),l("div",{className:"dssm-repo-main"},l("div",{className:"dssm-name"},C.name),l("div",{className:"dssm-repo-description",title:C.description},C.description),Qe&&!le(Qe)?l("div",{className:"dssm-note",role:"status"},u("repo.destinationUnavailable")):null,ke?.id===t.id&&ke.path===C.path?l("div",{className:"dssm-note"+(ke.error?" dssm-error":""),role:ke.error?"alert":"status","aria-live":"polite"},Vr(ke)):null),l("div",{className:"dssm-repo-actions"},Ke("repo.detail",()=>bo(t,C)),Ke(ke?.id===t.id&&ke.path===C.path&&ke.pending&&ke.action==="install"?"repo.installing":ne.length?"repo.installElsewhere":"repo."+(C.status==="available"?"install":C.status),()=>Oa("install",t,C),!ne.length&&C.status!=="available"))),ne.length?l("div",{className:"dssm-repo-copies"},ne.map(Vt=>wa(t,C,Vt))):null)}):l("div",{className:"dssm-empty"},u("repo.noSkills")):null;return l("div",{key:t.id},l("section",{className:"dssm-source"},l("div",{className:"dssm-source-head dssm-repo-source-head",onClick:()=>Wt({...sa,[t.id]:!i})},l("button",{type:"button",className:"dssm-source-toggle","aria-label":t.owner+"/"+t.name,"aria-expanded":i,onClick:C=>{C?.stopPropagation(),Wt({...sa,[t.id]:!i})}},R(i),fr(t)),De(t),l("span",{className:"dssm-count"},u(s.length===1?"repo.skillCount.one":"repo.skillCount.other",{count:s.length})),l("span",{className:"dssm-source-path",title:L,onClick:C=>C?.stopPropagation()},l("span",{className:"dssm-repo-meta"},l("span",{className:"dssm-repo-version"},g),k!==null?qr("sep-stars"):null,k!==null?Kr(k):null)),l("div",{className:"dssm-bulk-repo",role:"group","aria-label":u("repo.bulk.selectRepo",{name:t.owner+"/"+t.name}),onClick:C=>C?.stopPropagation()},l(h,{checked:I,disabled:q||!x.length,label:u("repo.bulk.selectRepoShort"),onChange:P}))),i?l("div",{className:"dssm-source-body",role:"region"},ye):null),t.error?l("div",{className:"dssm-feedback dssm-error",role:"alert"},wt(t.error)):null)});function _t(t,s,i,c){return l(y,{label:u(t),value:s,onChange:i,options:[{value:"",label:u(t)},...c.map(([d,g])=>({value:d,label:g}))]})}let ue=ra?l("div",{className:"dssm-feedback"+(ra.error?" dssm-error":""),role:ra.error?"alert":"status"},Vr(ra)):null,xa=Se?l("div",{className:"dssm-note",role:"status","aria-live":"polite"},u("repo.refreshing")+" "+Se.index+"/"+Se.total+" \xB7 "+Se.name):null,xr;if(v){let t,s,i;if(v.type==="install"&&(t=l("div",{className:"dssm-repo-panel","aria-busy":q},l("div",{className:"dssm-name"},v.skill.name),l(Ae,{t:u,value:te,disabled:q,allowAgents:!0,workspaces:Re,userDestinations:E,presetDestinations:ve,onChange:c=>{We.current||Mt({...te,...c})}}),l("p",{className:"dssm-note"},u("repo.installLocationsHint")),l("p",{className:"dssm-note"},u("repo.installHint")),q?l("div",{role:"status","aria-live":"polite"},u("repo.installProgress")):null,ue,l("div",{className:"dssm-modal-actions"},ie("repo.cancel",qe),ie(q?"repo.installing":"repo.install",Zr,!1,q||!K(te,Re,E,ve))))),v.type==="uninstall"&&(s=u("repo.uninstallHint"),t=l("div",{className:"dssm-repo-panel","aria-busy":q},l("div",{className:"dssm-name"},v.skill.name),v.copy?l("div",{className:"dssm-repo-metadata"},nr(v.copy)):null,v.copy?.installedRoot==="agents"&&!v.copy.installedWorkspace?l("p",{className:"dssm-feedback dssm-warning",role:"alert"},u("repo.uninstallExternalWarning")):null,q?l("div",{role:"status","aria-live":"polite"},u("repo.uninstallProgress")):null,ue),i=l(r.Fragment,null,ie("repo.cancel",qe),ie(q?"repo.uninstalling":"repo.confirmUninstall",Zr,!0,q||!v.copy||!le(v.copy),!0))),(v.type==="review"||v.type==="rollback")&&(t=l("div",{className:"dssm-repo-panel"},l("div",{className:"dssm-name"},v.skill.name),l("div",{className:"dssm-repo-metadata"},nr(v.copy)),l("div",{className:"dssm-repo-metadata"},v.repo.owner+"/"+v.repo.name+" \xB7 "+v.detail.commit?.slice(0,7)),v.detail.localModified?l("p",{className:"dssm-feedback dssm-warning",role:"alert"},u("repo.modified")):null,v.detail.changes.length?l("ul",{style:{maxHeight:"240px",overflow:"auto",overflowWrap:"anywhere",paddingLeft:"20px"}},v.detail.changes.map(c=>l("li",{key:c.path},u("repo."+(c.kind==="modified"?"modifiedFile":c.kind))+" \xB7 "+c.path))):l("p",null,u("repo.noChanges")),q?l("div",{role:"status"},u("repo.updateProgress")):null,ue),i=l(r.Fragment,null,ie("repo.cancel",qe),ie(v.detail.localModified?"repo.overwrite":v.type==="rollback"?"repo.confirmRollback":"repo.confirmUpdate",xo,!1,!v.detail.changes.length||!le(v.copy)))),v.type==="bulk-review"&&ce){let c=ce.op==="install"?{...ce,items:Yr(ce.items)}:ce,d=c.phase==="running",g=Co(c.items),L=Ro(c),k=!L||q||c.op==="install"&&!K(te,Re,E,ve),x=c.op==="install"?u("repo.installing"):c.op==="uninstall"?u("repo.uninstalling"):u("repo.bulk.replacing"),I=qt||st.current?u("repo.bulk.stopping"):Et&&Et.total>0?u("repo.bulk.progressRunning",{op:x,current:Et.current,total:Et.total,name:Et.name||""}):x;s=u("repo.bulk.preflightHint"),t=l("div",{className:"dssm-repo-panel","aria-busy":q||d},l("div",{className:"dssm-name"},u("repo.bulk."+c.op+"Title",{count:c.items.length})),d?l("div",{role:"status","aria-live":"polite",className:"dssm-bulk-progress"},l(fe,{size:14,className:"dssm-repo-spinner"}),l("span",{className:"dssm-bulk-progress-text"},I)):null,d?l("p",{className:"dssm-note"},u("repo.bulk.blockingHint")):null,l("ul",{className:"dssm-bulk-summary"},Object.keys(g).map(P=>l("li",{key:P},Jr(P)+" \xB7 "+g[P]))),l("ul",{className:"dssm-bulk-results"},c.items.map(P=>l("li",{key:P.key},l("span",{className:"dssm-bulk-name"},P.skill.name),l("span",{className:"dssm-bulk-detail"},P.repo.owner+"/"+P.repo.name+" \xB7 "+P.skill.path+(P.copy?" \xB7 "+oe(P.copy):"")),l("span",{className:"dssm-bulk-reason"},Jr(P.bucket)),P.error?l("span",{className:"dssm-bulk-reason"},wt(P.error)):null))),c.op==="install"?l(Ae,{t:u,value:te,disabled:q||d,allowAgents:!0,workspaces:Re,userDestinations:E,presetDestinations:ve,onChange:P=>{!We.current&&!d&&Mt({...te,...P})}}):null,c.op==="install"?l("p",{className:"dssm-note"},u("repo.installHint")):null,g["local-modified"]?l(h,{className:"dssm-bulk-policy",checked:c.policy.localModified==="overwrite",disabled:q||d,label:u("repo.bulk.policyLocalModified"),onChange:P=>{let ye={...c.policy,localModified:P?"overwrite":"skip"};Er(ye),ot(C=>C&&{...C,policy:ye})}}):null,d?null:l("p",{className:"dssm-note",role:"status"},u("repo.bulk.executable",{count:L,skipped:c.items.length-L})),ue),i=d?l(r.Fragment,null,va(qt?"repo.bulk.stopping":"repo.bulk.stop",Xr,qt)):l(r.Fragment,null,ie("repo.cancel",qe),ie("repo.bulk.apply",Lo,!1,k))}if(v.type==="bulk-done"&&ce){let c=ce,d={ok:0,failed:0,skipped:0,notRun:0};for(let g of c.results)d[g.status]++;t=l("div",{className:"dssm-repo-panel"},l("div",{className:"dssm-name"},u("repo.bulk.result",{...d})),l("ul",{className:"dssm-bulk-results"},c.results.map(g=>l("li",{key:g.key},l("span",{className:"dssm-bulk-status "+g.status},u("repo.bulk.status."+g.status)),l("span",{className:"dssm-bulk-name"},g.label),l("span",{className:"dssm-bulk-detail",title:g.detail},g.detail),g.reason?l("span",{className:"dssm-bulk-reason"},u("repo.bulk.reason."+g.reason)):null,g.error?l("span",{className:"dssm-bulk-reason",title:wt(g.error)},wt(g.error)):null)))),i=l(r.Fragment,null,ie("repo.close",qe),c.results.some(g=>g.status==="failed")?ie("repo.bulk.retry",Ao,!0):null)}if(v.type==="add"&&(t=l("form",{className:"dssm-form",onSubmit:c=>{c.preventDefault(),dt.url.trim()&&he(async()=>{let d=await we("add",dt);await Fr(d.id),G(null)})}},[["url","repo.url",u("repo.urlPlaceholder")],["ref","repo.ref",u("repo.defaultBranch")],["subdirectory","repo.directory",u("repo.directoryHint")]].map(([c,d,g])=>l("label",{className:"dssm-field",key:c},l("span",{className:"dssm-label"},u(d)),l(m,{"aria-label":u(d),value:dt[c],placeholder:g,maxLength:c==="url"?2048:512,required:c==="url",disabled:q,onChange:L=>or({...dt,[c]:L.target.value})}))),ue,l("div",{className:"dssm-modal-actions"},ie("repo.cancel",qe),ie("repo.save",()=>{dt.url.trim()&&he(async()=>{let c=await we("add",dt);await Fr(c.id),G(null)})},!1,!dt.url.trim())))),v.type==="manage"&&(t=l("div",{className:"dssm-repo-panel"},l("p",{className:"dssm-desc"},u("repo.removeHint")),xa,ue,vo())),v.type==="remove"&&(s=u("repo.removeHint"),t=l("div",null,l("div",{className:"dssm-name"},v.repo.owner+"/"+v.repo.name),ue),i=l(r.Fragment,null,ie("repo.cancel",()=>G({type:"manage"})),ie("repo.removeConfirm",()=>he(async()=>{await we("remove",{id:v.repo.id}),Ye===v.repo.id&&La(""),G({type:"manage"})}),!0,!1,!0))),v.type==="catalog-detail"&&v.detail){let c=v.detail;t=l("div",{className:"dssm-repo-panel"},l("div",{className:"dssm-detail-head"},l("div",{className:"dssm-name",title:c.name},c.name),c.body?l(Y,{variant:"outline",size:"sm","aria-live":"polite",onClick:()=>Be(c.body)},u(ia==="copied"?"repo.copied":ia==="failed"?"repo.copyFailed":"repo.copyBody")):null),l("p",{className:"dssm-desc"},c.description),Qr(c.descriptionTokens,c.bodyTokens),l("div",{className:"dssm-detail-path"},c.origin),l("p",{className:"dssm-note"},u("repo.installHint")),l(m.TextArea,{className:"dssm-detail-body",readOnly:!0,value:c.body||"",rows:16}))}if(v.type==="catalog-detail"&&!v.detail&&(t=l("div",{role:"status",className:"dssm-repo-panel"},v.loading?u("repo.detailLoading"):null,v.failed?ue:null)),v.type==="catalog-install"&&(t=l("div",{className:"dssm-repo-panel","aria-busy":q},l("div",{className:"dssm-name"},v.target.name),l(Ae,{t:u,value:te,disabled:q,allowAgents:!0,workspaces:Re,userDestinations:E,presetDestinations:ve,onChange:c=>{We.current||Mt({...te,...c})}}),l("p",{className:"dssm-note"},u("repo.installLocationsHint")),l("p",{className:"dssm-note"},u("repo.installHint")),q?l("div",{role:"status","aria-live":"polite"},u("repo.installProgress")):null,ue,l("div",{className:"dssm-modal-actions"},q?va(Ya?"repo.stopping":"repo.stop",It,Ya):ie("repo.cancel",qe),ie(q?"repo.installing":"repo.install",ya,!1,q||!K(te,Re,E,ve))))),v.type==="catalog-uninstall"&&(s=u("repo.uninstallHint"),t=l("div",{className:"dssm-repo-panel","aria-busy":q},l("div",{className:"dssm-name"},v.copy.name),l("div",{className:"dssm-repo-metadata"},ut(v.copy)),v.copy.installedRoot==="agents"&&!v.copy.installedWorkspace?l("p",{className:"dssm-feedback dssm-warning",role:"alert"},u("repo.uninstallExternalWarning")):null,q?l("div",{role:"status","aria-live":"polite"},u("repo.uninstallProgress")):null,ue),i=l(r.Fragment,null,ie("repo.cancel",qe),ie(q?"repo.uninstalling":"repo.confirmUninstall",$r,!0,q,!0))),v.type==="detail"&&v.detail){let c=v.detail;t=l("div",{className:"dssm-repo-panel"},l("div",{className:"dssm-detail-head"},l("div",{className:"dssm-name",title:c.name},c.name),c.body?l(Y,{variant:"outline",size:"sm","aria-live":"polite",onClick:()=>Be(c.body)},u(ia==="copied"?"repo.copied":ia==="failed"?"repo.copyFailed":"repo.copyBody")):null),l("p",{className:"dssm-desc"},c.description),Qr(c.descriptionTokens,c.bodyTokens),l("div",{className:"dssm-detail-path"},v.repo.owner+"/"+v.repo.name+" \xB7 "+c.path),l("div",{className:"dssm-repo-metadata"},u("repo.commit")+" \xB7 "+c.commit),l("p",{className:"dssm-note"},u("repo.installHint")),l(m.TextArea,{className:"dssm-detail-body",readOnly:!0,value:c.body||"",rows:16}))}v.type==="detail"&&!v.detail&&(t=l("div",{role:"status",className:"dssm-repo-panel"},v.loading?u("repo.detailLoading"):null,v.failed?ue:null)),xr=l(e,{className:v.type==="detail"||v.type==="catalog-detail"||v.type==="bulk-review"||v.type==="bulk-done"?"dssm-modal-wide":void 0,title:v.type==="bulk-review"?u("repo.bulk.preflightTitle"):v.type==="bulk-done"?u("repo.bulk.doneTitle"):u("repo."+(v.type==="catalog-detail"?"detail":v.type==="catalog-install"?"install":v.type==="catalog-uninstall"?"uninstall":v.type==="remove"?"remove":v.type)),description:s,footer:i,closeLabel:u("repo.close"),onClose:qe},t)}function Ua(t){return Mr.includes(t)||Sa(t).length>0}function Sa(t){return ga(zr.filter(s=>s.id===t))}function ut(t){return oe(t)}function Fa(t){!We.current&&t.canUninstall&&($(null),G({type:"catalog-uninstall",copy:t}))}function $r(){if(!v||v.type!=="catalog-uninstall")return;let t=v.copy;return he(async()=>{if(await b("/delete",{method:"POST",headers:z,body:JSON.stringify({name:t.name,root:t.installedRoot,...t.installedWorkspace?{workspace:t.installedWorkspace}:{}})}),!V.current)return;_a(i=>i.filter(c=>c!==t&&!(c.id===t.id&&c.installedRoot===t.installedRoot&&c.installedWorkspace===t.installedWorkspace))),$({key:"repo.uninstallSuccess",name:t.name}),G(null);let s=await Promise.allSettled([Pe(),Promise.resolve().then(()=>et?.())]);V.current&&s.some(i=>i.status==="rejected")&&$({key:"repo.catalog.uninstallRefreshWarning",name:t.name})},!1)}function eo(t,s,i,c){let d=Sa(t);return l("div",{className:"dssm-repo-actions"},Ke("repo.detail",i),s&&!d.length?l("span",{className:"dssm-note",role:"status"},u("repo.catalog.unknownLocation")):null,d.length?Ke("repo.installElsewhere",c):Ua(t)?l("span",{className:"dssm-catalog-installed",role:"status"},u("repo.installed")):Ke(s?"repo.catalog.reassociate":"repo.install",c))}function a(t){let s=Sa(t);return s.length?l("div",{className:"dssm-repo-copies"},s.map(i=>l("div",{className:"dssm-repo-copy",key:JSON.stringify([i.id,i.installedRoot,i.installedWorkspace||""])},lr(i),i.canUninstall?Ke("repo.uninstall",()=>Fa(i),!1,oe(i)):null))):null}let n=zt.filter(t=>{let s=Ua(`clawhub:${t.owner}/${t.slug}`);return!Pa||(Pa==="installed"?s:!s)}),f=na==="installs"?n.slice().sort((t,s)=>(s.installs||0)-(t.installs||0)):na==="name"?n.slice().sort((t,s)=>t.name.localeCompare(s.name)):n,S=t=>{let s=nt.includes(`clawhub:${t.owner}/${t.slug}`),i=[t.source,t.downloads===void 0?null:t.downloads.toLocaleString()+" "+u("repo.catalog.downloads"),t.installs===void 0?null:t.installs.toLocaleString()+" "+u("repo.catalog.installs"),t.stars===void 0?null:t.stars.toLocaleString()+" "+u("repo.catalog.stars")].filter(Boolean).join(" \xB7 ");return l("div",{key:t.id,className:"dssm-repo-row"},l("div",{className:"dssm-repo-head"},l("div",{className:"dssm-repo-main"},l("div",{className:"dssm-name"},t.name),t.description?l("div",{className:"dssm-repo-description",title:t.description},t.description):null,l("div",{className:"dssm-meta-origin"},i)),eo(`clawhub:${t.owner}/${t.slug}`,s,()=>Wr({catalog:"clawhub",owner:t.owner,slug:t.slug,name:t.name}),()=>Da({catalog:"clawhub",owner:t.owner,slug:t.slug,name:t.name}))),a(`clawhub:${t.owner}/${t.slug}`))},w=l("div",{className:"dssm-catalog-list",onWheel:ho},f.map(S),!f.length&&!lt&&!ca?l("div",{className:"dssm-empty"},u("repo.catalog.empty")):null,lt?l("div",{className:"dssm-catalog-loading",role:"status","aria-live":"polite"},l("span",{className:"dssm-repo-spinner","aria-hidden":!0}),zt.length?u("repo.catalog.loadingMore"):u("repo.catalog.loading")):null,ca?l("div",{className:"dssm-feedback dssm-error",role:"alert"},u("repo.catalog.loadError"),l(Y,{variant:"ghost",size:"sm",onClick:()=>{ba()}},u("repo.catalog.retry"))):null,ae==="clawhub"&&!re.trim()&&Ia&&!ca?l("div",{className:"dssm-catalog-sentinel",ref:Dr,"aria-hidden":!0}):null,ae==="clawhub"&&!re.trim()&&Ia&&!ca&&!lt?l("div",{className:"dssm-catalog-loading"},l(Y,{variant:"ghost",size:"sm",onClick:()=>{ba(!1,!0)}},u("repo.catalog.loadMore"))):null),T=l("div",{className:"dssm-catalog-list"},er.map(S),re.trim()&&!er.length&&!ja&&!tr?l("div",{className:"dssm-empty"},u("repo.catalog.searchEmpty")):null,ja?l("div",{className:"dssm-note",role:"status","aria-live":"polite"},u("repo.catalog.searchLoading")):null,tr?l("div",{className:"dssm-feedback dssm-error",role:"alert"},u("repo.catalog.searchError"),l(Y,{variant:"ghost",size:"sm",onClick:()=>{xt(re.trim())}},u("repo.catalog.retry"))):null),M=Jt.filter(t=>{if(!it)return!0;let s=Ua(`skillsh:${t.source}/${t.skillId}`);return it==="installed"?s:!s}),U=l("div",{className:"dssm-catalog-list"},M.map(t=>{let s=`skillsh:${t.source}/${t.skillId}`,i=nt.includes(s),c=[t.source,t.installs===void 0?null:t.installs.toLocaleString()+" "+u("repo.catalog.installs")].filter(Boolean).join(" \xB7 ");return l("div",{key:t.id,className:"dssm-repo-row"},l("div",{className:"dssm-repo-head"},l("div",{className:"dssm-repo-main"},l("div",{className:"dssm-name"},t.name),l("div",{className:"dssm-meta-origin"},c)),eo(s,i,()=>Wr({catalog:"skillsh",source:t.source,skillId:t.skillId,name:t.name}),()=>Da({catalog:"skillsh",source:t.source,skillId:t.skillId,name:t.name}))),a(s))}),Zt.trim()&&!M.length&&!yt&&!jt?l("div",{className:"dssm-empty"},u("repo.catalog.skillshEmpty")):null,yt?l("div",{className:"dssm-note",role:"status","aria-live":"polite"},u("repo.catalog.skillshLoading")):null,jt?l("div",{className:"dssm-feedback dssm-error",role:"alert"},u("repo.catalog.skillshError"),l(Y,{variant:"ghost",size:"sm",onClick:()=>{Ha(Zt.trim())}},u("repo.catalog.retry"))):null),F=l("div",{className:"dssm-subsources"},l("button",{type:"button",className:"dssm-subsource-btn"+(ae==="github"?" on":""),"aria-pressed":ae==="github",onClick:()=>dr("github")},u("repo.subsource.github")+" ("+Ee.length+")"),l("button",{type:"button",className:"dssm-subsource-btn"+(ae==="clawhub"?" on":""),"aria-pressed":ae==="clawhub",onClick:()=>dr("clawhub")},u("repo.subsource.clawhub")),l("button",{type:"button",className:"dssm-subsource-btn"+(ae==="skillsh"?" on":""),"aria-pressed":ae==="skillsh",onClick:()=>dr("skillsh")},u("repo.subsource.skillsh"))),O=ae==="github"?l("div",{className:"dssm-filters"},l("div",{className:"dssm-source-filter"},_t("repo.all",Ye,t=>{La(t)},Ee.map(t=>[t.id,t.owner+"/"+t.name]))),l("div",{className:"dssm-status-filter"},_t("repo.states",oa,t=>{Ft(t),Wt({})},["available","installed","update","conflict","invalid"].map(t=>[t,u("repo."+t)]))),l(m,{className:"dssm-search",allowClear:!0,"aria-label":u("repo.search"),placeholder:u("repo.search"),value:Na,onChange:t=>{Ja(t.target.value),Wt({})}}),kr()):ae==="clawhub"?l("div",{className:"dssm-filters dssm-catalog-filters"},re.trim()?null:l("div",{className:"dssm-catalog-sort-filter"},_t("repo.subsource.popular",na,Ea,[["installs",u("repo.sort.installs")],["name",u("repo.sort.name")]])),re.trim()?null:l("div",{className:"dssm-catalog-status-filter"},_t("repo.catalog.states",Pa,la,[["available",u("repo.available")],["installed",u("repo.installed")]])),l(m,{className:"dssm-search",allowClear:!0,maxLength:100,"aria-label":u("repo.catalog.searchClawhub"),placeholder:u("repo.catalog.searchClawhub"),value:re,onChange:t=>po(t.target.value)})):ae==="skillsh"?l("div",{className:"dssm-filters dssm-catalog-filters dssm-skillsh-filters"},l("div",{className:"dssm-catalog-status-filter"},_t("repo.catalog.states",it,ar,[["available",u("repo.catalog.uninstalled")],["installed",u("repo.installed")]])),l(m,{className:"dssm-search",allowClear:!0,maxLength:100,"aria-label":u("repo.catalog.searchSkillsh"),placeholder:u("repo.catalog.searchSkillsh"),value:Zt,onChange:t=>fo(t.target.value)})):null,W=ce&&ce.phase==="running"?l("div",{className:"dssm-note",role:"status","aria-live":"polite"},ce.op==="install"?u("repo.installing"):ce.op==="uninstall"?u("repo.uninstalling"):u("repo.bulk.replacing")):null,Q={install:Oe.installTargets.filter(t=>ir(t.skill)).length,update:Oe.copies.filter(t=>t.copy.tracked&&le(t.copy)).length,uninstall:Oe.copies.filter(t=>t.copy.canUninstall&&le(t.copy)).length,rollback:Oe.copies.filter(t=>t.copy.canRollback&&le(t.copy)).length},Le=q||!!ce&&ce.phase==="running",_=ae==="github"&&ka>0?l("div",{className:"dssm-bulk-bar",role:"toolbar","aria-label":u("repo.bulk.toolbar")},l("span",{className:"dssm-bulk-count"},u("repo.bulk.selected",{count:ka})),l("span",{className:"dssm-bulk-count"},u("repo.bulk.scope")),Q.install>0?l(Y,{variant:"outline",size:"sm",disabled:Le,onClick:()=>vr()},u("repo.bulk.install",{count:Q.install})):null,Oe.copies.length?l(Y,{variant:"outline",size:"sm",disabled:Le||!Q.update,onClick:()=>Va("update")},u("repo.bulk.update",{count:Q.update})):null,Oe.copies.length?l(Y,{variant:"outline",size:"sm",disabled:Le||!Q.uninstall,onClick:()=>Va("uninstall")},u("repo.bulk.uninstall",{count:Q.uninstall})):null,Oe.copies.length?l(Y,{variant:"outline",size:"sm",disabled:Le||!Q.rollback,onClick:()=>Va("rollback")},u("repo.bulk.rollback",{count:Q.rollback})):null,l(Y,{variant:"ghost",size:"sm",disabled:q,onClick:Ie},u("repo.bulk.clear"))):null,be=l("div",{key:"repositories",id:"dssm-scope-panel",role:"tabpanel","aria-labelledby":"dssm-tab-repositories",className:"dssm-repo-panel","aria-busy":q||!!Se},l("style",null,Fs+Ws+Ks),F,ae==="github"?l("p",{className:"dssm-desc"},u("repo.hint")):ae==="clawhub"&&!re.trim()?l("p",{className:"dssm-desc"},u("repo.subsource.catalogNote")):null,O,ae==="github"?$e():null,_,nt.length?l("div",{className:"dssm-note",role:"status"},u("repo.catalog.unknownHint")):null,Ge.map(t=>l("div",{key:t.id,className:"dssm-feedback dssm-error",role:"alert"},t.id+" \xB7 "+wt(t))),ue,W,v?null:xa,q&&!Se?l("div",{className:"dssm-note",role:"status"},u("repo.loading")):null,ae==="github"?Ee.length?_r:l("div",{className:"dssm-empty"},u("repo.empty")):ae==="skillsh"?U:re.trim()?T:w,l("p",{className:"dssm-note"},u("repo.footer")),xr);return{actions:Ct,content:be,focusSource:(t,s)=>{La(t.id),Ja(s),Ft(""),Wt({[t.id]:!0})}}}}var Wa=()=>({scope:"user",location:"dsh",workspace:"",presetKey:""});function ao(r){return r.scope==="workspace"?{workspace:r.workspace}:r.scope==="preset"?{root:r.presetKey}:{root:r.location==="agents"?"agents":"dsh"}}function Ca(r,e,m,p){return r.scope==="preset"?!!p&&p.length>0&&p.some(h=>h.key===r.presetKey&&h.available!==!1):r.scope==="user"?!m||m.some(h=>h.key===r.location&&h.available===!0):e.some(h=>h.available&&!!h.registeredPaths[0]&&h.registeredPaths[0]===r.workspace)}function Zs(r){let e=r.includes("\\")?"\\":"/";return r.replace(/[\\/]+$/,"")+e+".dsh"+e+"skills"}var Mo={zh:{"dest.scope":"\u8303\u56F4","dest.scope.user":"\u7528\u6237\u76EE\u5F55","dest.scope.workspace":"\u6307\u5B9A\u5DE5\u4F5C\u533A","dest.scope.preset":"\u9884\u8BBE\u6A21\u5F0F","dest.workspace":"\u5DE5\u4F5C\u533A","dest.workspace.placeholder":"\u8BF7\u9009\u62E9\u5DE5\u4F5C\u533A","dest.workspace.unavailable":"{name}\uFF08\u76EE\u5F55\u4E0D\u53EF\u7528\uFF09","dest.preset":"\u9884\u8BBE\u6A21\u5F0F","dest.preset.placeholder":"\u8BF7\u9009\u62E9\u9884\u8BBE\u6A21\u5F0F","dest.pickFirst":"\u5148\u9009\u62E9\u4E00\u4E2A\u5DF2\u767B\u8BB0\u5DE5\u4F5C\u533A\u3002\u786E\u8BA4\u524D\u4E0D\u4F1A\u521B\u5EFA\u76EE\u5F55\u3002","dest.empty":"\u8FD8\u6CA1\u6709\u5DF2\u767B\u8BB0\u7684\u5DE5\u4F5C\u533A\u3002\u8BF7\u5148\u5728\u4FA7\u680F\u6DFB\u52A0\uFF0C\u518D\u56DE\u5230\u8FD9\u91CC\u9009\u62E9\u3002","dest.location":"\u4F4D\u7F6E","dest.location.dsh":"DSH skills","dest.location.agents":"Shared Agent","dest.location.agentsOff":"\u5DE5\u4F5C\u533A\u53EA\u652F\u6301 DSH skills\u3002","dest.projectNote":"\u4F1A\u5199\u8FDB\u8FD9\u4E2A\u9879\u76EE\uFF0C\u53EF\u80FD\u88AB\u63D0\u4EA4\u5230\u4ED3\u5E93\u3002","dest.presetNote":"\u4F1A\u5B89\u88C5\u5230\u8BE5\u9884\u8BBE\u6A21\u5F0F\u4E13\u5C5E\u7684\u6280\u80FD\u76EE\u5F55\uFF0C\u4EC5\u5728\u8BE5\u6A21\u5F0F\u4E0B\u53EF\u7528\u3002","dest.createdInWorkspace":"\u5DF2\u521B\u5EFA\u5728\u6240\u9009\u5DE5\u4F5C\u533A\u3002\u8981\u5728\u8BE5\u5DE5\u4F5C\u533A\u7684\u4F1A\u8BDD\u91CC\u624D\u4F1A\u770B\u5230\u3002"},en:{"dest.scope":"Scope","dest.scope.user":"User directory","dest.scope.workspace":"Specific workspace","dest.scope.preset":"Agent Preset","dest.workspace":"Workspace","dest.workspace.placeholder":"Select a workspace","dest.workspace.unavailable":"{name} (directory unavailable)","dest.preset":"Agent Preset","dest.preset.placeholder":"Select a preset","dest.pickFirst":"Select a registered workspace first. No directory is created before you confirm.","dest.empty":"No registered workspaces yet. Add one in the sidebar, then come back.","dest.location":"Location","dest.location.dsh":"DSH skills","dest.location.agents":"Shared Agent","dest.location.agentsOff":"Workspaces support DSH skills only.","dest.projectNote":"This is written into the project and may be committed to its repository.","dest.presetNote":"Installed into this preset's dedicated directory and available only in this preset.","dest.createdInWorkspace":"Created in the selected workspace. It appears in sessions of that workspace."}},_o=[".dssm-destination{display:flex;flex-direction:column;gap:12px}",".dssm-destination .dssm-field{display:flex;flex-direction:column;gap:6px;min-width:0}",".dssm-destination-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}",".dssm-destination-pair .dssm-menu-select-wrap{width:100%;min-width:0}",'.dssm-destination-pair .dssm-menu-select-wrap,.dssm-destination-pair span[class*="_root"],.dssm-destination-pair .dssm-source-select-menu{display:flex!important;width:100%!important;min-width:0!important;max-width:100%!important;height:auto!important;padding:0!important;margin:0!important;border:0!important;background:transparent!important}',".dssm-destination-pair .dssm-menu-select-trigger{display:flex!important;width:100%!important;min-width:0!important;max-width:100%!important;height:36px!important;border-radius:var(--dsw-radius-md,10px)!important;padding:0 12px!important;box-sizing:border-box!important}","@media (max-width:420px){.dssm-destination-pair{grid-template-columns:minmax(0,1fr)}}",".dssm-destination-path{display:block;box-sizing:border-box;width:100%;padding:8px 10px;border:0.5px solid var(--dsw-alias-border-l2,rgba(127,127,127,.2));border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.06));overflow-wrap:anywhere;font-size:12px;line-height:18px}",".dssm-destination-unavailable{display:flex;flex-direction:column;gap:2px}"].join("");function Js({react:r,SourceSelect:e,translateError:m}){let p=r.createElement;return function({t:y,value:N,onChange:b,workspaces:z,userDestinations:H,presetDestinations:A=[],allowAgents:J,disabled:B}){let l=N.scope==="workspace",fe=N.scope==="preset",xe=z.find(E=>!!E.registeredPaths[0]&&E.registeredPaths[0]===N.workspace),R=(A||[]).find(E=>E.key===N.presetKey),Y=[{value:"user",label:y("dest.scope.user")},{value:"workspace",label:y("dest.scope.workspace")},...A&&A.length>0?[{value:"preset",label:y("dest.scope.preset")}]:[]],Ae=new Map;for(let E of z)Ae.set(E.name,(Ae.get(E.name)??0)+1);let Lt=[{value:"",label:y("dest.workspace.placeholder")}].concat(z.map(E=>({value:E.registeredPaths[0]||"",label:E.available?(Ae.get(E.name)??0)>1?E.name+" \xB7 "+E.path:E.name:y("dest.workspace.unavailable",{name:E.name}),disabled:!E.available||!E.registeredPaths[0]}))),je=[{value:"",label:y("dest.preset.placeholder")}].concat((A||[]).map(E=>({value:E.key,label:E.name,disabled:E.available===!1}))),j=(J?["dsh","agents"]:["dsh"]).filter(E=>H.some(Je=>Je.key===E)),X=E=>H.find(Je=>Je.key===E),u=E=>j.some(Je=>Je===E)&&X(E)?.available!==!1,et=j.map(E=>({value:E,label:y("dest.location."+E),disabled:X(E)?.available===!1})),ve=l?p("div",{className:"dssm-field",key:"workspace"},p("span",{className:"dssm-label"},y("dest.workspace")),p(e,{label:y("dest.workspace"),value:N.workspace,disabled:B||z.length===0,options:Lt,onChange:E=>{!B&&z.length>0&&(E===""||Ca({...N,scope:"workspace",workspace:E},z))&&b({workspace:E})}})):fe?p("div",{className:"dssm-field",key:"preset"},p("span",{className:"dssm-label"},y("dest.preset")),p(e,{label:y("dest.preset"),value:N.presetKey||"",disabled:B||(A||[]).length===0,options:je,onChange:E=>{B||b({presetKey:E})}})):p("div",{className:"dssm-field",key:"location"},p("span",{className:"dssm-label"},y("dest.location")),p(e,{label:y("dest.location"),value:N.location,disabled:B||j.length===0,options:et,onChange:E=>{!B&&u(E)&&b({location:E})}})),Ee=l?xe&&xe.available?Zs(xe.projectRoot||xe.path):"":fe?R?.path??"":X(N.location)?.path??"",tt=l||fe?[]:j.filter(E=>X(E)?.available===!1);return p("div",{className:"dssm-destination"},p("div",{className:"dssm-destination-pair"},p("div",{className:"dssm-field",key:"scope"},p("span",{className:"dssm-label"},y("dest.scope")),p(e,{label:y("dest.scope"),value:N.scope,disabled:B,options:Y,onChange:E=>{!B&&(E==="workspace"||E==="user"||E==="preset")&&b(E==="workspace"?{scope:"workspace",location:"dsh",presetKey:""}:E==="preset"?{scope:"preset",presetKey:A?.[0]?.key||""}:{scope:"user",workspace:"",presetKey:""})}})),ve),l&&z.length===0?p("p",{className:"dssm-feedback dssm-warning",role:"status"},y("dest.empty")):null,l&&z.length>0&&!xe?p("p",{className:"dssm-note"},y("dest.pickFirst")):null,Ee?p("code",{className:"dssm-destination-path"},Ee):null,tt.map(E=>p("div",{key:E,className:"dssm-note dssm-destination-unavailable"},p("span",null,y("dest.location."+E)),p("code",{className:"dssm-destination-path"},X(E)?.path??""),p("span",null,X(E)?.error?m(y,X(E).error):""))),l&&xe?p("p",{className:"dssm-note"},y("dest.projectNote")+" "+y("dest.location.agentsOff")):null,fe&&R?p("p",{className:"dssm-note"},y("dest.presetNote")):null)}}function $o(r){return{DestinationPicker:Js(r),defaultDestination:Wa,destinationPayload:ao,destinationReady:Ca}}function Ys(){if(typeof document>"u")return;let r=document.baseURI;if(!(typeof r!="string"||r===""))try{let e=new URL(r);return e.pathname.endsWith("/")||(e.pathname+="/"),e.href}catch{return}}function zo(r){if(typeof r!="string"||r.charAt(0)!=="/"||r.charAt(1)==="/")return r;let e=Ys();if(e===void 0)return r;try{return new URL(r.slice(1),e).href}catch{return r}}var Ka=require("@deepseek-ai/dsh-client-ui-primitives");function es(r,e){return r.key!=="Escape"?!1:(r.preventDefault(),r.stopPropagation(),r.stopImmediatePropagation(),e(),!0)}function ts(r){let e=r.createElement;return function(p){let h=r.useState(!1),y=h[0],N=h[1];r.useEffect(function(){if(!y||typeof window>"u")return;function A(J){es(J,function(){N(!1)})}return window.addEventListener("keydown",A,!0),function(){window.removeEventListener("keydown",A,!0)}},[y]);let b=r.useMemo(function(){return p.options.map(function(A,J){return A.type==="separator"?{type:"separator",id:A.value||"sep-"+J}:A.type==="label"?{type:"label",id:A.value||"lbl-"+J,text:typeof A.label=="string"?A.label:""}:{id:A.value||"",label:A.label,disabled:A.disabled,danger:A.danger}})},[p.options]);if(p.action)return e("div",{className:"dssm-action-menu-wrap",style:{display:"inline-block"}},e(Ka.Menu,{open:y,onClose:function(){N(!1)},onSelect:function(A){p.onChange(A),N(!1)},align:"end",portal:!0,anchor:e(Ka.Button,{variant:"outline",size:"sm",disabled:p.disabled,className:p.icon?"dssm-icon-action":void 0,style:p.icon?{width:22,minWidth:22,height:22,padding:0,display:"inline-flex",alignItems:"center",justifyContent:"center",borderRadius:"var(--dsw-radius-sm, 8px)"}:void 0,"aria-label":p.ariaLabel||p.label,"aria-haspopup":"menu","aria-expanded":y,title:p.label,onClick:function(){p.disabled||N(function(A){return!A})},icon:p.icon},p.icon?null:p.label),items:b}));let z=p.options.find(function(A){return!A.type&&A.value===p.value}),H=p.text!==void 0?p.text:z?z.label:p.label;return e("div",{className:"dssm-menu-select-wrap"},e(Ka.Menu,{open:y,onClose:function(){N(!1)},onSelect:function(A){p.onChange(A),N(!1)},selectedId:p.value,selectedIds:p.values,align:"start",portal:!0,dense:!0,listClassName:"dssm-source-select-menu",anchor:e(Ka.Button,{variant:"outline",size:"sm",role:"combobox","aria-label":p.label,"aria-expanded":y,disabled:p.disabled,className:"dssm-menu-select-trigger"+(y?" is-open":""),onClick:function(){p.disabled||N(function(A){return!A})}},e("span",{className:"dssm-menu-select-label"},H),e("svg",{className:"dssm-menu-select-arrow",viewBox:"0 0 16 16",width:12,height:12,fill:"none",stroke:"currentColor",strokeWidth:1.8,strokeLinecap:"round",strokeLinejoin:"round",style:{marginLeft:4,transition:"transform 150ms ease",transform:y?"rotate(180deg)":"none"}},e("path",{d:"m4 6 4 4 4-4"}))),items:b}))}}var pe=Cr(require("@deepseek-ai/dsh-client-ui-primitives"),1),Ue=require("@deepseek-ai/dsh-client-ui-primitives");var $t=Cr(require("react"),1),jo=require("@deepseek-ai/dsh-client-ui-primitives");function Gs(r){let{autoSize:e,className:m,rows:p,...h}=r;return $t.default.createElement("textarea",{...h,className:["dssm-textarea",m].filter(Boolean).join(" "),rows:e?.minRows||p||4})}var as=".dssm-input-clearable{position:relative;display:inline-flex;align-items:center;min-width:0}.dssm-input-clearable>.dssm-input-clearable-field{flex:1 1 auto;min-width:0}.dssm-input-clearable.has-value>.dssm-input-clearable-field{padding-right:30px}.dssm-input-clear{position:absolute;top:50%;right:6px;display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;padding:0;border:0;border-radius:var(--dsw-radius-xs,4px);background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;transform:translateY(-50%)}.dssm-input-clear:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}.dssm-input-clear:focus-visible{outline:var(--dsw-focus-ring-width,1px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:1px}";function rs(r){function e(m){let{allowClear:p,...h}=m;if(!p)return $t.default.createElement(jo.Input,h);let{className:y,onKeyDown:N}=h,b=h.value!=null&&String(h.value)!==""&&!h.disabled&&!h.readOnly;function z(A){if(!A)return;Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")?.set?.call(A,""),A.dispatchEvent(new Event("input",{bubbles:!0})),A.focus()}let H=r();return $t.default.createElement("span",{className:["dssm-input-clearable",b?"has-value":"",y].filter(Boolean).join(" ")},$t.default.createElement(jo.Input,{...h,className:"dssm-input-clearable-field",onKeyDown:A=>{N?.(A),!(A.defaultPrevented||A.key!=="Escape"||!b||A.nativeEvent.isComposing)&&(A.preventDefault(),A.stopPropagation(),z(A.currentTarget))}}),b?$t.default.createElement("button",{type:"button",className:"dssm-input-clear","aria-label":H,title:H,onMouseDown:A=>A.preventDefault(),onClick:A=>z(A.currentTarget.parentElement?.querySelector("input"))},$t.default.createElement("svg",{viewBox:"0 0 16 16",width:12,height:12,fill:"none",stroke:"currentColor",strokeWidth:1.5,"aria-hidden":!0},$t.default.createElement("path",{d:"M4 4l8 8M12 4l-8 8",strokeLinecap:"round"}))):null)}return Object.assign(e,{TextArea:Gs})}function Rr(r,e){return r("svg",{className:"dssm-fold-chevron"+(e?" is-open":""),viewBox:"0 0 16 16",width:12,height:12,fill:"none",stroke:"currentColor",strokeWidth:1.5,"aria-hidden":!0},r("path",{d:"M4 6l4 4 4-4",strokeLinecap:"round",strokeLinejoin:"round"}))}var ro=Cr(require("react"),1),Ve="data-dssm-nav-icon",Xs='[role="dialog"] nav button, .dcu-settings-page .dcu-settings-link',Bo='<path fill="currentColor" d="M12.5113 15.4067C12.4395 15.6249 12.1308 15.6249 12.059 15.4067L11.643 14.1416C11.454 13.567 11.0033 13.1164 10.4288 12.9274L9.16369 12.5113C8.94544 12.4395 8.94544 12.1308 9.16369 12.059L10.4288 11.643C11.0033 11.454 11.454 11.0033 11.643 10.4288L12.059 9.16369C12.1308 8.94544 12.4395 8.94544 12.5113 9.16369L12.9274 10.4288C13.1164 11.0033 13.567 11.454 14.1416 11.643L15.4067 12.059C15.6249 12.1308 15.6249 12.4395 15.4067 12.5113L14.1416 12.9274C13.567 13.1164 13.1164 13.567 12.9274 14.1416L12.5113 15.4067Z"/><path fill="currentColor" d="M9.02246 0.546878C9.9822 0.546878 10.7564 0.545403 11.374 0.612307C12.0042 0.680586 12.5515 0.826244 13.0273 1.17188C13.3052 1.37376 13.5501 1.61868 13.752 1.89649C14.0975 2.37225 14.2432 2.91984 14.3115 3.54981C14.3784 4.16727 14.377 4.94206 14.377 5.90137V8.51367C13.9611 8.29533 13.5071 8.13985 13.0273 8.06055V5.90137C13.0273 4.9121 13.0259 4.22322 12.9688 3.69532C12.9129 3.18044 12.8098 2.89782 12.6592 2.69043C12.5406 2.52724 12.3966 2.38326 12.2334 2.26465C12.026 2.11404 11.7437 2.0109 11.2285 1.95508C10.7005 1.89789 10.0122 1.89649 9.02246 1.89649H6.55371C5.56395 1.89649 4.87569 1.89787 4.34766 1.95508C3.83242 2.01092 3.55022 2.11398 3.34278 2.26465C3.17953 2.38329 3.03564 2.52719 2.91699 2.69043C2.76642 2.89782 2.66325 3.18042 2.60742 3.69532C2.55027 4.22322 2.54883 4.9121 2.54883 5.90137V10.0986C2.54883 11.0878 2.55031 11.7768 2.60742 12.3047C2.66326 12.8196 2.76642 13.1032 2.91699 13.3105C3.03558 13.4736 3.17966 13.6178 3.34278 13.7363C3.5502 13.8869 3.83265 13.9901 4.34766 14.0459C4.87568 14.1031 5.56398 14.1035 6.55371 14.1035H8.08399C8.27443 14.6025 8.55077 15.0585 8.89551 15.4541H6.55371C5.59402 15.4541 4.81976 15.4546 4.20215 15.3877C3.57204 15.3194 3.02468 15.1738 2.54883 14.8281C2.27111 14.6263 2.02606 14.3813 1.82422 14.1035C1.47883 13.6278 1.33293 13.08 1.26465 12.4502C1.19783 11.8327 1.19922 11.0579 1.19922 10.0986V5.90137C1.19922 4.94206 1.1978 4.16727 1.26465 3.54981C1.33293 2.91984 1.47883 2.37225 1.82422 1.89649C2.02606 1.61868 2.27111 1.37376 2.54883 1.17188C3.02468 0.826244 3.57204 0.680586 4.20215 0.612307C4.81976 0.545403 5.59402 0.546878 6.55371 0.546878H9.02246Z"/>';function ns({size:r=16}){return ro.default.createElement("svg",{xmlns:"http://www.w3.org/2000/svg",viewBox:"0 0 16 16",width:r,height:r,fill:"currentColor"},ro.default.createElement("path",{d:"M12.5113 15.4067C12.4395 15.6249 12.1308 15.6249 12.059 15.4067L11.643 14.1416C11.454 13.567 11.0033 13.1164 10.4288 12.9274L9.16369 12.5113C8.94544 12.4395 8.94544 12.1308 9.16369 12.059L10.4288 11.643C11.0033 11.454 11.454 11.0033 11.643 10.4288L12.059 9.16369C12.1308 8.94544 12.4395 8.94544 12.5113 9.16369L12.9274 10.4288C13.1164 11.0033 13.567 11.454 14.1416 11.643L15.4067 12.059C15.6249 12.1308 15.6249 12.4395 15.4067 12.5113L14.1416 12.9274C13.567 13.1164 13.1164 13.567 12.9274 14.1416L12.5113 15.4067Z"}),ro.default.createElement("path",{d:"M9.02246 0.546878C9.9822 0.546878 10.7564 0.545403 11.374 0.612307C12.0042 0.680586 12.5515 0.826244 13.0273 1.17188C13.3052 1.37376 13.5501 1.61868 13.752 1.89649C14.0975 2.37225 14.2432 2.91984 14.3115 3.54981C14.3784 4.16727 14.377 4.94206 14.377 5.90137V8.51367C13.9611 8.29533 13.5071 8.13985 13.0273 8.06055V5.90137C13.0273 4.9121 13.0259 4.22322 12.9688 3.69532C12.9129 3.18044 12.8098 2.89782 12.6592 2.69043C12.5406 2.52724 12.3966 2.38326 12.2334 2.26465C12.026 2.11404 11.7437 2.0109 11.2285 1.95508C10.7005 1.89789 10.0122 1.89649 9.02246 1.89649H6.55371C5.56395 1.89649 4.87569 1.89787 4.34766 1.95508C3.83242 2.01092 3.55022 2.11398 3.34278 2.26465C3.17953 2.38329 3.03564 2.52719 2.91699 2.69043C2.76642 2.89782 2.66325 3.18042 2.60742 3.69532C2.55027 4.22322 2.54883 4.9121 2.54883 5.90137V10.0986C2.54883 11.0878 2.55031 11.7768 2.60742 12.3047C2.66326 12.8196 2.76642 13.1032 2.91699 13.3105C3.03558 13.4736 3.17966 13.6178 3.34278 13.7363C3.5502 13.8869 3.83265 13.9901 4.34766 14.0459C4.87568 14.1031 5.56398 14.1035 6.55371 14.1035H8.08399C8.27443 14.6025 8.55077 15.0585 8.89551 15.4541H6.55371C5.59402 15.4541 4.81976 15.4546 4.20215 15.3877C3.57204 15.3194 3.02468 15.1738 2.54883 14.8281C2.27111 14.6263 2.02606 14.3813 1.82422 14.1035C1.47883 13.6278 1.33293 13.08 1.26465 12.4502C1.19783 11.8327 1.19922 11.0579 1.19922 10.0986V5.90137C1.19922 4.94206 1.1978 4.16727 1.26465 3.54981C1.33293 2.91984 1.47883 2.37225 1.82422 1.89649C2.02606 1.61868 2.27111 1.37376 2.54883 1.17188C3.02468 0.826244 3.57204 0.680586 4.20215 0.612307C4.81976 0.545403 5.59402 0.546878 6.55371 0.546878H9.02246Z"}))}var os=`url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${Bo.replace(/fill=\"currentColor\"/g,'fill="black"')}</svg>`)}")`,ss="dssm-settings-nav-icon-style",_s=[`[${Ve}] > svg { display: none !important; }`,`[${Ve}]::before {`,"  content: '';","  flex: none;","  width: 16px;","  height: 16px;","  color: var(--dcu-sidebar-icon, currentColor);","  background-color: currentColor;",`  -webkit-mask: ${os} center / contain no-repeat;`,`  mask: ${os} center / contain no-repeat;`,"  -webkit-mask-repeat: no-repeat;","  mask-repeat: no-repeat;","  -webkit-mask-position: center;","  mask-position: center;","  -webkit-mask-size: 16px 16px;","  mask-size: 16px 16px;","}",`.dcu-sb-row[${Ve}]::before, .dcu-sb-row::before { content: none !important; }`].join(`
`);function $s(r,e){let m=String(e??"").trim();return m.length===0?!1:String(r??"").trim()===m}function en(r){if(!r)return!1;let e=r;if(typeof e.matches=="function"&&e.matches('.dcu-sb-row, [data-dcu-panel-id], nav[class*="panelList"] button')||typeof e.closest=="function"&&e.closest('.dcu-sidebar-nav-root, .dcu-sb-root, nav[class*="panelList"], [data-dcu-managed], [data-dcu-sidebar-active]'))return!0;let m=String(e.className||"");return!!(m.includes("dcu-sb-row")||m.includes("panelRow")||typeof e.hasAttribute=="function"&&e.hasAttribute("data-dcu-panel-id")||typeof e.querySelector=="function"&&e.querySelector('span[class*="dcu-sb-glyph"], span[class*="glyph"]'))}function tn(){if(typeof document>"u"||document.getElementById(ss)!==null)return;let r=document.createElement("style");r.id=ss,r.textContent=_s,(document.head??document.documentElement).appendChild(r)}function an(r,e,m){return en(r)?r.hasAttribute(Ve)?(r.removeAttribute(Ve),!0):!1:$s(r.textContent,e())?Array.from(r.children).some(y=>{if(!y||y.tagName!=="SPAN")return!1;let N=String(y.className||""),b=N.toLowerCase();return N.includes("navIcon")||N.includes("bt-settings-icon")||N.includes("dcu-sb-glyph")||b.includes("navicon")||b.includes("nav-icon")||b.includes("settings-icon")||b.includes("settingsicon")||b.includes("settings_icon")||b.includes("bt-settings")||!!m?.()&&!!y.querySelector?.("svg")})||!!r.querySelector?.('span[class*="navIcon"], span[class*="bt-settings-icon"], span[class*="settings-icon"], span[class*="settingsIcon"], span[class*="nav-icon"], span[class*="dcu-sb-glyph"]')?r.hasAttribute(Ve)?(r.removeAttribute(Ve),!0):!1:r.getAttribute(Ve)===""?!1:(r.setAttribute(Ve,""),!0):r.hasAttribute(Ve)?(r.removeAttribute(Ve),!0):!1}function rn(r){return r.hasAttribute(Ve)?(r.removeAttribute(Ve),!0):!1}function ls(r,e,m){typeof document>"u"||(tn(),r.effect(()=>{let p=!1,h=!1,y=()=>{if(h=!1,!p)for(let z of document.querySelectorAll(Xs))an(z,e,m)},N=()=>{h||p||(h=!0,queueMicrotask(y))};y();let b=new MutationObserver(N);return b.observe(document.body,{childList:!0,subtree:!0,characterData:!0}),()=>{p=!0,b.disconnect();for(let z of document.querySelectorAll(`[${Ve}]`))rn(z)}},"skills-manager: settings nav icon"))}var Ut=Cr(require("react"),1),cs=require("@deepseek-ai/dsh-client-ui-primitives");var pt=Ut.createElement,on="@michengai/dsh-skills-manager",Ho="skills-manager",sn=2,Do={zh:{"entry.location.title":"\u5165\u53E3\u5C55\u793A\u4F4D\u7F6E","entry.location.desc":"\u9009\u62E9\u6280\u80FD\u7BA1\u7406\u5165\u53E3\u7684\u5C55\u793A\u4F4D\u7F6E\uFF08\u81F3\u5C11\u4FDD\u7559\u4E00\u5904\uFF0C\u9632\u6B62\u65E0\u6CD5\u6253\u5F00\u9762\u677F\uFF09\u3002","entry.location.both":"\u4E24\u8FB9\u663E\u793A","entry.location.sidebar":"\u4EC5\u4FA7\u8FB9\u680F","entry.location.settings":"\u4EC5\u8BBE\u7F6E","sidebar.entry.title":"\u4FA7\u8FB9\u680F\u5165\u53E3","sidebar.entry.desc":"\u5728\u4FA7\u680F\u300C\u63D2\u4EF6\u300D\u4E0B\u65B9\u663E\u793A\u6280\u80FD\u3002\u8BBE\u7F6E\u91CC\u7684\u5165\u53E3\u4E0D\u53D8\u3002","sidebar.entry.toggle":"\u5207\u6362\u4FA7\u8FB9\u680F\u5165\u53E3"},en:{"entry.location.title":"Entry placement","entry.location.desc":"Choose where to show the entry (at least one is retained to avoid losing access).","entry.location.both":"Both","entry.location.sidebar":"Sidebar only","entry.location.settings":"Settings only","sidebar.entry.title":"Sidebar entry","sidebar.entry.desc":"Show Skills below Plugins in the sidebar. The Settings entry stays either way.","sidebar.entry.toggle":"Toggle sidebar entry"}},is="dssm-sidebar-entry-style",Oo=`
.dssm-main-panel{box-sizing:border-box;height:100%;min-height:0;overflow-y:auto;display:flex;flex-direction:column;align-items:center;padding:28px clamp(24px,4vw,48px) 48px}
.dssm-main-panel>*{width:100%;max-width:960px}
.dssm-bundle-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:0.5px solid var(--dsw-alias-border-l2)}
.dssm-bundle-label-box{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1;text-align:left}
.dssm-bundle-title{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.dssm-bundle-desc{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
`;function ds(){if(typeof document>"u"||document.getElementById(is)!==null)return;let r=document.createElement("style");r.id=is,r.textContent=Oo,(document.head??document.documentElement).appendChild(r)}function nn(r){let e=r&&typeof r.size=="number"?r.size:16;return pt("svg",{viewBox:"0 0 16 16",width:e,height:e,fill:"currentColor","aria-hidden":"true",focusable:"false",dangerouslySetInnerHTML:{__html:Bo}})}function ln(r){ds();let{t:e,location:m,onLocationChange:p,enabled:h=!1,onToggle:y,disabled:N}=r,b=m??(h?"both":"settings"),z=A=>{(A==="both"||A==="sidebar"||A==="settings")&&(typeof p=="function"?p(A):typeof y=="function"&&y(A!=="settings"))},H=[pt("div",{key:"entry-location",className:"dssm-bundle-row"},pt("div",{className:"dssm-bundle-label-box"},pt("span",{className:"dssm-bundle-title"},e("entry.location.title")||e("sidebar.entry.title")),pt("span",{className:"dssm-bundle-desc"},e("entry.location.desc")||e("sidebar.entry.desc"))),pt(cs.SegmentedControl,{id:"dssm-bundle-entry-location",value:b,onChange:z,label:e("entry.location.title")||e("sidebar.entry.title"),disabled:N,options:[{value:"both",label:e("entry.location.both")||"\u4E24\u8FB9\u663E\u793A"},{value:"sidebar",label:e("entry.location.sidebar")||"\u4EC5\u4FA7\u8FB9\u680F"},{value:"settings",label:e("entry.location.settings")||"\u4EC5\u8BBE\u7F6E"}]}))];return pt(Ut.Fragment,null,H)}function cn(r){let[e,m]=Ut.useState(r.getLocation),[p,h]=Ut.useState(!1);Ut.useEffect(()=>{let N=()=>{m(r.getLocation())};return N(),r.subscribe(N)},[r]);let y=N=>{h(!0),m(N),r.setLocation(N).catch(()=>{m(r.getLocation())}).finally(()=>{h(!1)})};return pt(ln,{t:r.t,location:e,disabled:p,onLocationChange:y})}function Vo(r,e){if(ds(),!r.locale)return{getLocation:()=>"settings",setLocation:async()=>"settings",isSettingsSectionEnabled:()=>!0,isEnabled:()=>!1,isSupported:()=>!1,setEnabled:async()=>!1,destroy:()=>{}};let{callApi:m,headers:p,renderPanel:h,ns:y}=e,N="settings",b=!1,z=null,H=null,A=0,J=!1,B,l=new Set,fe=()=>N==="both"||N==="sidebar",xe=()=>N==="both"||N==="settings",R=()=>{if(!J)for(let K of l)try{K()}catch{}},Y=()=>{if(!J)if(b&&fe()){if(!z){let K=r.slots.register({name:"main",key:Ho,locale:y,inject:()=>({t:r.locale?.bind?r.locale.bind(y):void 0})},j=>pt("div",{className:"dssm-main-panel"},h(j)));z=typeof K=="function"?K:()=>{}}if(!H){let K=r.slots.register({name:"sidebar.panellist",id:Ho,order:sn,label:()=>r.locale.bind(y)("title"),locale:y},j=>pt(nn,j));H=typeof K=="function"?K:()=>{}}}else{if(B?.panelInfo&&typeof B.selectPanel=="function")try{B.panelInfo.getSnapshot().activePanelId===Ho&&B.selectPanel(null)}catch{}if(H){try{H()}catch{}H=null}if(z){try{z()}catch{}z=null}}},Ae=async K=>{if(J)return N;let j=++A,X=N;if(N=K,Y(),R(),typeof e.onLocationChange=="function")try{e.onLocationChange(K)}catch{}try{return await m("/sidebar-entry",{method:"POST",headers:p,body:JSON.stringify({location:K})}),K}catch(u){if(j===A&&(N=X,Y(),R(),typeof e.onLocationChange=="function"))try{e.onLocationChange(X)}catch{}throw u}},Lt=async K=>(await Ae(K?"both":"settings"),fe()),je=A;return m("/sidebar-entry").then(K=>{if(!J&&A===je&&K&&(K.location==="both"||K.location==="sidebar"||K.location==="settings"?N=K.location:typeof K.enabled=="boolean"&&(N=K.enabled?"both":"settings"),Y(),R(),typeof e.onLocationChange=="function"))try{e.onLocationChange(N)}catch{}}).catch(()=>{}),typeof r.inject=="function"&&r.inject(["layout"],K=>{J||(B=K.layout)}),r.slots.inject("sidebar.panellist",()=>{J||(b=!0,Y())}),r.slots.inject("plugins.bundle.config",()=>{if(!J)return r.slots.register({name:"plugins.bundle.config",key:on,locale:y},K=>K&&K.view==="summary"?null:pt(cn,{t:r.locale.bind(y),getLocation:()=>N,setLocation:Ae,getEnabled:()=>fe(),setSidebar:Lt,subscribe:j=>(l.add(j),()=>{l.delete(j)})}))}),{getLocation:()=>N,setLocation:Ae,isSettingsSectionEnabled:xe,isEnabled:()=>fe(),isSupported:()=>b,setEnabled:Lt,destroy:()=>{if(!J){if(J=!0,A++,B=void 0,l.clear(),H){try{H()}catch{}H=null}if(z){try{z()}catch{}z=null}}}}}var D=qa,o=D.createElement,dn=function(e){return o("label",{className:e.className},o("input",{type:"checkbox",checked:e.checked,disabled:e.disabled,onChange:function(m){e.onChange(m.target.checked)}}),o("span",null,e.label))},bs=pe.Checkbox||dn,un=pe.Tag||function(e){return o("span",{className:e.className,title:e.title},e.children)},pn=pe.IconListPenOutlineMedium||pe.IconListPenOutlineRegular||pe.IconEditOutlineRegular;function mn(){return o(pn,{size:14})}var ta={"content-type":"application/json","x-dsh-skills-manager":"1"},Nt="skills-manager",Ra={zh:{"summary.group.one":"{count} \u4E2A\u6280\u80FD","summary.group.other":"{count} \u4E2A\u6280\u80FD","format.locale":"zh-CN","format.warningSeparator":"\uFF1B",title:"\u6280\u80FD",desc:"\u7EDF\u4E00\u52A0\u8F7D\u548C\u7BA1\u7406\u672C\u673A Agent Skills\u3002","link.project":"GitHub","link.feedback":"\u95EE\u9898\u53CD\u9988","btn.create":"\u521B\u5EFA\u6280\u80FD","btn.import":"\u5BFC\u5165","btn.refresh":"\u5237\u65B0","btn.cancel":"\u53D6\u6D88","btn.close":"\u5173\u95ED","btn.detail":"\u67E5\u770B\u8BE6\u60C5","btn.more":"\u66F4\u591A","btn.trash":"\u79FB\u5230\u56DE\u6536\u7AD9","btn.restore":"\u6062\u590D","btn.delete.forever":"\u6C38\u4E45\u5220\u9664","btn.file.pick":"\u9009\u62E9\u6587\u4EF6","btn.folder.pick":"\u9009\u62E9\u6587\u4EF6\u5939","btn.import.now":"\u5B89\u88C5","btn.create.now":"\u521B\u5EFA\u6280\u80FD","btn.disable":"\u505C\u7528","btn.enable":"\u542F\u7528","btn.confirm":"\u786E\u5B9A","status.enabled":"\u5DF2\u542F\u7528","status.disabled":"\u5DF2\u505C\u7528","status.invalid":"\u8BCA\u65AD\u5F02\u5E38","status.shadowed":"\u88AB\u8986\u76D6","summary.total.one":"{count} \u4E2A\u6280\u80FD","summary.total.other":"{count} \u4E2A\u6280\u80FD","summary.enabled.one":"{count} \u4E2A\u5DF2\u542F\u7528","summary.enabled.other":"{count} \u4E2A\u5DF2\u542F\u7528","summary.disabled.one":"{count} \u4E2A\u5DF2\u505C\u7528","summary.disabled.other":"{count} \u4E2A\u5DF2\u505C\u7528","summary.shadowed.one":"{count} \u4E2A\u88AB\u8986\u76D6","summary.shadowed.other":"{count} \u4E2A\u88AB\u8986\u76D6","summary.invalid.one":"{count} \u4E2A\u8BCA\u65AD\u5F02\u5E38","summary.invalid.other":"{count} \u4E2A\u8BCA\u65AD\u5F02\u5E38","table.skill":"\u6280\u80FD\u540D\u79F0\u4E0E\u63CF\u8FF0","table.status":"\u8C03\u7528\u72B6\u6001","filter.workspace":"\u5DE5\u4F5C\u533A","filter.source":"\u6765\u6E90","filter.all":"\u5168\u90E8\u6765\u6E90","filter.option":"{name}\uFF08{count}\uFF09",search:"\u641C\u7D22","search.placeholder":"\u641C\u7D22\u6280\u80FD\u540D\u79F0\u3001\u63CF\u8FF0\u6216\u5907\u6CE8","search.clear":"\u6E05\u9664\u641C\u7D22","empty.search":"\u6CA1\u6709\u5339\u914D\u7684\u6280\u80FD\u3002","empty.source":"\u8BE5\u6765\u6E90\u76EE\u5F55\u4E0D\u5B58\u5728\u6216\u6682\u65F6\u6CA1\u6709\u6280\u80FD\u3002",loading:"\u6B63\u5728\u52A0\u8F7D\u6280\u80FD\u2026","note.missing":"\u672A\u63D0\u4F9B\u7B80\u4ECB","skill.linked":"\u5916\u90E8\u76EE\u5F55\u94FE\u63A5\uFF0C\u53EA\u8BFB","source.toggle":"\u542F\u505C\u6765\u6E90","skill.toggle":"\u542F\u505C\u6280\u80FD","category.toggle":"\u542F\u505C\u5206\u7C7B","category.create":"\u65B0\u5EFA\u5206\u7C7B","category.uncategorized":"\u672A\u5206\u7C7B","category.assign":"\u5F52\u5165{name}","category.rename":"\u91CD\u547D\u540D","category.delete":"\u5220\u9664\u5206\u7C7B","category.note":"\u5206\u7C7B\u53EA\u8BB0\u5728\u8FD9\u4E2A\u6765\u6E90\u91CC\uFF0C\u4E0D\u79FB\u52A8\u6587\u4EF6\u3002","category.name":"\u5206\u7C7B\u540D\u79F0","category.empty":"\u8FD8\u6CA1\u6709\u6280\u80FD\u3002\u4ECE\u6761\u76EE\u7684\u300C\u66F4\u591A\u300D\u5F52\u5165\u3002","category.progress":"{count} \u9879 \xB7 {enabled}/{usable} \u542F\u7528","category.actions":"\u5206\u7C7B\u64CD\u4F5C","category.created":"\u5DF2\u6DFB\u52A0\u5206\u7C7B\u300C{name}\u300D\u3002\u6587\u4EF6\u6CA1\u6709\u65B0\u5EFA\u76EE\u5F55\u3002","category.renamed":"\u5DF2\u91CD\u547D\u540D\u3002\u6280\u80FD\u6587\u4EF6\u540D\u6CA1\u6709\u53D8\u5316\u3002","category.deleted":"\u5DF2\u5220\u9664\u5206\u7C7B\u300C{name}\u300D\u3002\u6280\u80FD\u56DE\u5230\u672A\u5206\u7C7B\uFF0C\u6CA1\u6709\u8FDB\u56DE\u6536\u7AD9\u3002","category.assigned":"\u5DF2\u5C06 {name} \u5F52\u5165\u300C{category}\u300D\u3002\u6587\u4EF6\u6CA1\u6709\u79FB\u52A8\u3002","category.dragTip":"\u62D6\u62FD\u8C03\u6574\u987A\u5E8F\u6216\u79FB\u52A8\u5230\u5176\u4ED6\u5206\u7C7B","category.moved":"\u5DF2\u8C03\u6574\u6280\u80FD {name} \u7684\u5206\u7C7B\u6216\u987A\u5E8F\u3002","category.moveUp":"\u4E0A\u79FB\u5206\u7C7B","category.moveDown":"\u4E0B\u79FB\u5206\u7C7B","category.sortByName":"\u6309\u540D\u79F0\u6392\u5E8F\u5206\u7C7B","category.reordered":"\u5DF2\u8C03\u6574\u5206\u7C7B\u300C{name}\u300D\u7684\u987A\u5E8F\u3002","category.sorted":"\u5DF2\u6309\u540D\u79F0\u4E3A\u5206\u7C7B\u6392\u5E8F\u3002","confirm.category.title":"\u5220\u9664\u5206\u7C7B\uFF1F","confirm.category.desc":"\u300C{name}\u300D\u4F1A\u6D88\u5931\uFF0C\u91CC\u9762\u7684\u6280\u80FD\u56DE\u5230\u672A\u5206\u7C7B\u3002\u6587\u4EF6\u4E0D\u4F1A\u79FB\u52A8\u3002","error.category.duplicate":"\u5DF2\u6709\u540C\u540D\u5206\u7C7B: {name}","error.category.name":"\u5206\u7C7B\u540D\u79F0\u4E0D\u80FD\u4E3A\u7A7A\uFF0C\u4E14\u4E0D\u80FD\u8D85\u8FC7 64 \u4E2A\u5B57\u7B26","error.category.notFound":"\u5206\u7C7B\u4E0D\u5B58\u5728","error.category.root":"\u6280\u80FD\u6765\u6E90\u4E0D\u5B58\u5728: {root}","error.category.position":"\u6280\u80FD\u6392\u5E8F\u4F4D\u7F6E\u65E0\u6548","error.category.target":"\u6392\u5E8F\u76EE\u6807\u4E0D\u5C5E\u4E8E\u76EE\u6807\u5206\u7C7B","detail.title":"\u6280\u80FD\u8BE6\u60C5","detail.description":"\u7B80\u4ECB","detail.customNote":"\u81EA\u5B9A\u4E49\u7B80\u4ECB","detail.document":"SKILL.md","detail.body":"\u6B63\u6587","detail.frontmatter":"Frontmatter","detail.diagnostics":"\u8BCA\u65AD","detail.path":"\u6E90\u6587\u4EF6","detail.noIssues":"\u672A\u53D1\u73B0\u8BCA\u65AD\u95EE\u9898\u3002","detail.copyBody":"\u590D\u5236\u6B63\u6587","detail.copied":"\u5DF2\u590D\u5236","detail.copyFailed":"\u590D\u5236\u5931\u8D25","token.badgeTip":"\u7B80\u4ECB \u2248{description} token\uFF08\u5E38\u9A7B\u7CFB\u7EDF\u63D0\u793A\u8BCD\uFF09\uFF1B\u6B63\u6587 \u2248{body} token\uFF08\u8C03\u7528\u65F6\u52A0\u8F7D\uFF09\u3002\u6570\u5B57\u4E3A\u4F30\u7B97\u503C\u3002","token.badgeTip.manualOnly":"\u7B80\u4ECB \u2248{description} token\uFF1B\u6B63\u6587 \u2248{body} token\uFF08\u4EC5\u624B\u52A8\u8C03\u7528\uFF0C\u4E0D\u5E38\u9A7B\u7CFB\u7EDF\u63D0\u793A\u8BCD\uFF09\u3002\u6570\u5B57\u4E3A\u4F30\u7B97\u503C\u3002","token.badgeTip.blocked":"\u7B80\u4ECB \u2248{description} token\uFF1B\u6B63\u6587 \u2248{body} token\uFF08\u4E0D\u53EF\u8C03\u7528\uFF09\u3002\u6570\u5B57\u4E3A\u4F30\u7B97\u503C\u3002","token.badgeTip.disabled":"\u7B80\u4ECB \u2248{description} token\uFF1B\u6B63\u6587 \u2248{body} token\uFF08\u672A\u542F\u7528\uFF0C\u4E0D\u5E38\u9A7B\u7CFB\u7EDF\u63D0\u793A\u8BCD\uFF09\u3002\u6570\u5B57\u4E3A\u4F30\u7B97\u503C\u3002","token.badgeTip.shadowed":"\u7B80\u4ECB \u2248{description} token\uFF1B\u6B63\u6587 \u2248{body} token\uFF08\u88AB\u540C\u540D\u6280\u80FD\u8986\u76D6\uFF0C\u4E0D\u5E38\u9A7B\u7CFB\u7EDF\u63D0\u793A\u8BCD\uFF09\u3002\u6570\u5B57\u4E3A\u4F30\u7B97\u503C\u3002","token.detailLine":"\u7B80\u4ECB \u2248{description} token \xB7 \u6B63\u6587 \u2248{body} token","token.note":"token \u6570\u6309\u63D2\u4EF6\u89C4\u5219\u4F30\u7B97\uFF08CJK \u6BCF\u5B57\u7EA6 1 \u4E2A\uFF0C\u5176\u4F59\u6309\u8BCD\u5757\u6298\u7B97\uFF09\u3002\u7B80\u4ECB\u968F\u6280\u80FD\u76EE\u5F55\u5E38\u9A7B\u7CFB\u7EDF\u63D0\u793A\u8BCD\uFF08\u4EC5\u6A21\u578B\u53EF\u89C1\u6280\u80FD\u8BA1\u5165\uFF0C\u8D85\u8FC7 500 \u5B57\u7B26\u6309\u5BBF\u4E3B\u622A\u65AD\u4F30\u7B97\uFF09\uFF0C\u6B63\u6587\u4EC5\u5728\u8C03\u7528\u65F6\u52A0\u8F7D\u3002","token.note.manualOnly":"token \u6570\u6309\u63D2\u4EF6\u89C4\u5219\u4F30\u7B97\uFF08CJK \u6BCF\u5B57\u7EA6 1 \u4E2A\uFF0C\u5176\u4F59\u6309\u8BCD\u5757\u6298\u7B97\uFF09\u3002\u5F53\u524D\u6280\u80FD\u4EC5\u624B\u52A8\u8C03\u7528\uFF0C\u4E0D\u968F\u6280\u80FD\u76EE\u5F55\u5E38\u9A7B\u7CFB\u7EDF\u63D0\u793A\u8BCD\uFF0C\u6B63\u6587\u4EC5\u5728\u8C03\u7528\u65F6\u52A0\u8F7D\u3002","token.note.blocked":"token \u6570\u6309\u63D2\u4EF6\u89C4\u5219\u4F30\u7B97\uFF08CJK \u6BCF\u5B57\u7EA6 1 \u4E2A\uFF0C\u5176\u4F59\u6309\u8BCD\u5757\u6298\u7B97\uFF09\u3002\u5F53\u524D\u6280\u80FD\u4E0D\u53EF\u8C03\u7528\u6216\u8C03\u7528\u7B56\u7565\u65E0\u6548\uFF0C\u4E0D\u968F\u6280\u80FD\u76EE\u5F55\u5E38\u9A7B\u7CFB\u7EDF\u63D0\u793A\u8BCD\uFF0C\u6B63\u6587\u4EC5\u5728\u8C03\u7528\u65F6\u52A0\u8F7D\u3002","token.note.disabled":"token \u6570\u6309\u63D2\u4EF6\u89C4\u5219\u4F30\u7B97\uFF08CJK \u6BCF\u5B57\u7EA6 1 \u4E2A\uFF0C\u5176\u4F59\u6309\u8BCD\u5757\u6298\u7B97\uFF09\u3002\u5F53\u524D\u6280\u80FD\u672A\u542F\u7528\uFF0C\u4E0D\u968F\u6280\u80FD\u76EE\u5F55\u5E38\u9A7B\u7CFB\u7EDF\u63D0\u793A\u8BCD\uFF0C\u6B63\u6587\u4EC5\u5728\u8C03\u7528\u65F6\u52A0\u8F7D\u3002","token.note.shadowed":"token \u6570\u6309\u63D2\u4EF6\u89C4\u5219\u4F30\u7B97\uFF08CJK \u6BCF\u5B57\u7EA6 1 \u4E2A\uFF0C\u5176\u4F59\u6309\u8BCD\u5757\u6298\u7B97\uFF09\u3002\u5F53\u524D\u6280\u80FD\u5DF2\u88AB\u66F4\u9AD8\u4F18\u5148\u7EA7\u7684\u540C\u540D\u6280\u80FD\u8986\u76D6\uFF0C\u4E0D\u968F\u6280\u80FD\u76EE\u5F55\u5E38\u9A7B\u7CFB\u7EDF\u63D0\u793A\u8BCD\uFF0C\u6B63\u6587\u4EC5\u5728\u8C03\u7528\u65F6\u52A0\u8F7D\u3002","token.summaryLabel":"\u6A21\u578B\u53EF\u89C1\u6280\u80FD\u7684\u7B80\u4ECB token \u5408\u8BA1 \xB7 \u968F\u6280\u80FD\u76EE\u5F55\u5E38\u9A7B\u7CFB\u7EDF\u63D0\u793A\u8BCD \xB7 \u4F30\u7B97\u503C","invocation.manualOnly":"\u4EC5\u624B\u52A8","invocation.manualOnlyTip":"\u6A21\u578B\u4E0D\u53EF\u81EA\u52A8\u611F\u77E5\uFF1B\u804A\u5929\u6846\u8F93\u5165 / \u53EF\u624B\u52A8\u8C03\u7528","detail.invocation":"\u8C03\u7528\u65B9\u5F0F","detail.policy.all":"\u6A21\u578B + \u624B\u52A8","detail.policy.manualOnly":"\u4EC5\u624B\u52A8\u8C03\u7528\uFF08disable-model-invocation: true\uFF09","detail.policy.blocked":"\u4E0D\u53EF\u8C03\u7528","skill.editNote":"\u7F16\u8F91\u5907\u6CE8","note.title":"\u81EA\u5B9A\u4E49\u7B80\u4ECB / \u5907\u6CE8","note.label":"\u5907\u6CE8\u5185\u5BB9","note.placeholder":"\u8BB0\u5F55\u8FD9\u4E2A\u6280\u80FD\u662F\u5E72\u561B\u7684\u3001\u4EC0\u4E48\u65F6\u5019\u7528\u2026","note.help":"\u4FDD\u5B58\u5728\u63D2\u4EF6\u5185\u90E8\u663E\u793A\u5C42\uFF0C\u4E0D\u4FEE\u6539\u539F SKILL.md\u3002\u6E05\u7A7A\u53EF\u8FD8\u539F\u4E3A\u539F\u7B80\u4ECB\u3002","note.clear":"\u6E05\u7A7A","note.updated":"\u5DF2\u66F4\u65B0\u300C{name}\u300D\u7684\u81EA\u5B9A\u4E49\u7B80\u4ECB\u3002","note.cleared":"\u5DF2\u6E05\u9664\u300C{name}\u300D\u7684\u81EA\u5B9A\u4E49\u7B80\u4ECB\u3002","error.note.root":"\u6280\u80FD\u6765\u6E90\u4E0D\u5B58\u5728: {root}","error.note.tooLarge":"\u81EA\u5B9A\u4E49\u7B80\u4ECB\u8FC7\u957F\uFF08\u6700\u591A {max} \u4E2A\u5B57\u7B26\uFF09","create.title":"\u521B\u5EFA\u6280\u80FD","create.name":"\u540D\u79F0","create.name.placeholder":"\u4F8B\u5982 code-review-helper","create.description":"\u7B80\u4ECB","create.description.placeholder":"\u4E00\u53E5\u8BDD\u8BF4\u660E\u4EC0\u4E48\u65F6\u5019\u4F7F\u7528","create.body":"\u6B63\u6587\uFF08Markdown\uFF09","create.body.placeholder":"\u5199\u4E0B\u6280\u80FD\u8981\u9075\u5FAA\u7684\u6307\u4EE4\u3001\u6B65\u9AA4\u548C\u8FB9\u754C\u2026","create.chat.note":"\u521B\u5EFA\u7684\u6280\u80FD\u4E0D\u4F1A\u6302\u4ED3\u5E93\u66F4\u65B0\uFF0C\u4E5F\u4E0D\u4F1A\u4FEE\u6539\u539F\u6587\u4EF6\u3002","import.title":"\u5BFC\u5165\u6280\u80FD","upload.drop.title":"\u62D6\u62FD\u6280\u80FD\u5230\u6B64\u5904","upload.drop.copy":"\u652F\u6301 .zip\u3001\u6280\u80FD\u6587\u4EF6\u5939\u6216\u5355\u4E2A SKILL.md","upload.selected.one":"{count} \u4E2A\u6587\u4EF6 \xB7 {size}","upload.selected.other":"{count} \u4E2A\u6587\u4EF6 \xB7 {size}","upload.remove":"\u79FB\u9664\u6240\u9009\u5185\u5BB9","upload.requirements":"\u6587\u4EF6\u8981\u6C42","upload.requirement.skill":"\u538B\u7F29\u5305\u6216\u6587\u4EF6\u5939\u9700\u5305\u542B SKILL.md","upload.requirement.frontmatter":"SKILL.md \u9700\u5305\u542B YAML \u683C\u5F0F\u7684\u6280\u80FD\u540D\u79F0\u548C\u63CF\u8FF0","upload.requirement.copy":"\u5BFC\u5165\u65F6\u590D\u5236\u5B8C\u6574\u5185\u5BB9\uFF0C\u4E0D\u4FEE\u6539\u539F\u59CB\u6765\u6E90","upload.importing":"\u6B63\u5728\u5B89\u88C5\u2026","status.selected":"\u5DF2\u9009\u62E9","select.file.invalid":"\u8BF7\u9009\u62E9 .zip \u6216\u5355\u4E2A SKILL.md\u3002","select.folder.invalid":"\u6240\u9009\u6587\u4EF6\u5939\u4E2D\u6CA1\u6709\u627E\u5230 SKILL.md\u3002","error.browse.absolute":"\u76EE\u5F55\u8DEF\u5F84\u5FC5\u987B\u662F\u7EDD\u5BF9\u8DEF\u5F84\uFF1A{path}","error.browse.unreadable":"\u65E0\u6CD5\u8BFB\u53D6\u76EE\u5F55\uFF1A{path}","error.browse.notDirectory":"\u4E0D\u662F\u76EE\u5F55\uFF1A{path}","trash.title":"\u56DE\u6536\u7AD9","trash.empty":"\u56DE\u6536\u7AD9\u4E3A\u7A7A\u3002","trash.deletedAt":"\u5220\u9664\u4E8E {time}","trash.source":"\u6765\u6E90\uFF1A{source}","confirm.trash.title":"\u79FB\u5230\u56DE\u6536\u7AD9\uFF1F","confirm.trash.desc":"\u201C{name}\u201D\u5C06\u4ECE\u5F53\u524D\u6280\u80FD\u6765\u6E90\u79FB\u5165\u56DE\u6536\u7AD9\uFF0C\u4E4B\u540E\u53EF\u4EE5\u6062\u590D\u5230\u539F\u4F4D\u7F6E\u3002","confirm.delete.title":"\u6C38\u4E45\u5220\u9664\uFF1F","confirm.delete.desc":"\u201C{name}\u201D\u5C06\u4ECE\u56DE\u6536\u7AD9\u6C38\u4E45\u5220\u9664\uFF0C\u65E0\u6CD5\u6062\u590D\u3002","result.created":"\u5DF2\u521B\u5EFA\u6280\u80FD\uFF1A{name}","result.imported":"\u5BFC\u5165\u5B8C\u6210\uFF1A{names}","result.importPartial":"\u5DF2\u5BFC\u5165\uFF1A{imported}\uFF1B\u5DF2\u8DF3\u8FC7\u540C\u540D\u6280\u80FD\uFF1A{skipped}","result.importSkipped":"\u672A\u5BFC\u5165\u4EFB\u4F55\u6280\u80FD\uFF1B\u5DF2\u8DF3\u8FC7\u540C\u540D\u6280\u80FD\uFF1A{names}","result.importEmpty":"\u672A\u5BFC\u5165\u4EFB\u4F55\u6280\u80FD\u3002","result.importWarnings":"{result}\uFF1B\u8B66\u544A\uFF1A{warnings}","result.restored":"\u5DF2\u6062\u590D\u6280\u80FD\uFF1A{name}","result.trashed":"\u5DF2\u79FB\u5230\u56DE\u6536\u7AD9\uFF1A{name}","result.deleted":"\u5DF2\u6C38\u4E45\u5220\u9664\uFF1A{name}","result.updated":"\u72B6\u6001\u5DF2\u66F4\u65B0\u3002","error.action":"\u64CD\u4F5C\u5931\u8D25\uFF1A{error}","warning.scan.truncated":"\u6280\u80FD\u76EE\u5F55\u8F83\u5927\u6216\u5D4C\u5957\u8FC7\u6DF1\uFF0C\u90E8\u5206\u6280\u80FD\u672A\u663E\u793A\uFF1A{path}","warning.state.invalid":"\u6280\u80FD\u7BA1\u7406\u5668\u72B6\u6001\u6587\u4EF6\u4E0D\u53EF\u8BFB\uFF1B\u6240\u6709\u6280\u80FD\u5DF2\u5B89\u5168\u505C\u7528\uFF0C\u4FEE\u590D\u6587\u4EF6\u524D\u4E0D\u4F1A\u8986\u76D6\u72B6\u6001\uFF1A{path}","warning.backupUncleaned":"\u65E7\u7248\u672C\u5907\u4EFD\u672A\u6E05\u7406\uFF1A{path}\uFF08{error}\uFF09","warning.project.missing":"\u5DE5\u4F5C\u533A\u76EE\u5F55\u4E0D\u5B58\u5728\uFF0C\u53EF\u80FD\u5DF2\u88AB\u79FB\u52A8\u6216\u5220\u9664\uFF1A{path}","warning.project.unreadable":"\u65E0\u6743\u9650\u8BFB\u53D6\u5DE5\u4F5C\u533A\u76EE\u5F55\uFF1A{path}\uFF08{code}\uFF09","warning.project.unavailable":"\u65E0\u6CD5\u4ECE\u5BBF\u4E3B\u8BFB\u53D6\u6D3B\u52A8\u5DE5\u4F5C\u533A\uFF0C\u9879\u76EE\u6280\u80FD\u672A\u663E\u793A\uFF1A{path}","error.root.readonly":"\u8BE5\u6765\u6E90\u4E0D\u5141\u8BB8{action}","error.root.unknown":"\u672A\u77E5\u6280\u80FD\u6765\u6E90\uFF1A{root}","error.workspace.unregistered":"\u8BF7\u9009\u62E9\u5DF2\u767B\u8BB0\u7684\u5DE5\u4F5C\u533A\u3002","error.workspace.unavailable":"\u5DE5\u4F5C\u533A\u76EE\u5F55\u4E0D\u53EF\u7528\uFF1A{path}","error.root.unsafe":"\u6280\u80FD\u76EE\u5F55\u4E0D\u5B89\u5168\uFF0C\u62D2\u7EDD\u5199\u5165\uFF1A{path}","error.skill.notFound":"\u6280\u80FD\u4E0D\u5B58\u5728: {name}","error.skill.linked":"\u76EE\u5F55\u94FE\u63A5\u4E0D\u80FD\u5220\u9664\u6216\u8986\u76D6\uFF1A{path}","error.skill.noFrontmatter":"\u6280\u80FD\u7F3A\u5C11\u5B8C\u6574 frontmatter\uFF0C\u65E0\u6CD5{action}: {name}","error.skill.notLoadable":"\u6280\u80FD\u7ED3\u6784\u4E0D\u5B8C\u6574\uFF0C\u65E0\u6CD5{action}: {name}","error.source.notFound":"\u8DEF\u5F84\u4E0D\u5B58\u5728: {path}","error.source.symlink":"\u6280\u80FD\u6765\u6E90\u5305\u542B\u65E0\u6548\u6216\u5FAA\u73AF\u7B26\u53F7\u94FE\u63A5: {path}","error.source.unrecognized":"\u65E0\u6CD5\u8BC6\u522B\u7684 skill \u6765\u6E90: {path}","error.source.tooDeep":"skill \u6765\u6E90\u76EE\u5F55\u5C42\u7EA7\u8D85\u8FC7 {depth} \u5C42: {path}","error.import.overlap":"\u5BFC\u5165\u6765\u6E90\u4E0D\u80FD\u4E0E DSH \u6280\u80FD\u76EE\u5F55\u76F8\u540C\u3001\u5305\u542B\u6216\u4F4D\u4E8E\u5176\u4E2D","error.import.emptySource":"\u76EE\u5F55\u4E0B\u672A\u627E\u5230\u4EFB\u4F55 skill \u6761\u76EE: {path}","error.import.invalidName":"\u65E0\u6CD5\u751F\u6210\u5408\u6CD5 kebab-case \u540D\u79F0\uFF08\u539F\u59CB\u540D: {name}\uFF09","error.import.duplicateName":"\u6279\u91CF\u6765\u6E90\u4E2D\u5B58\u5728\u591A\u4E2A\u540C\u540D\u6280\u80FD: {name}","error.import.failed":"\u5BFC\u5165\u5931\u8D25","error.import.rollbackFailed":"\u8986\u76D6\u5BFC\u5165\u56DE\u6EDA\u5931\u8D25\uFF0C\u5907\u4EFD\u4FDD\u7559\u5728: {path}\uFF08{error}\uFF09","error.upload.path":"\u4E0A\u4F20\u5185\u5BB9\u5305\u542B\u975E\u6CD5\u8DEF\u5F84\uFF1A{path}","error.upload.encoding":"\u4E0A\u4F20\u5185\u5BB9\u7F16\u7801\u65E0\u6548","error.upload.empty":"\u4E0A\u4F20\u5185\u5BB9\u4E3A\u7A7A","error.upload.tooMany":"\u4E0A\u4F20\u6587\u4EF6\u8FC7\u591A\uFF0C\u6700\u591A {limit} \u4E2A","error.upload.tooLarge":"\u4E0A\u4F20\u5185\u5BB9\u8FC7\u5927\uFF0C\u9650\u5236\u4E3A {limit} \u5B57\u8282","error.upload.archiveTooLarge":"ZIP \u538B\u7F29\u5305\u8FC7\u5927\uFF0C\u9650\u5236\u4E3A {limit} \u5B57\u8282","error.upload.duplicate":"\u4E0A\u4F20\u5185\u5BB9\u5305\u542B\u91CD\u590D\u8DEF\u5F84\uFF1A{path}","error.upload.zipInvalid":"ZIP \u538B\u7F29\u5305\u65E0\u6CD5\u89E3\u538B","error.trash.notFound":"\u56DE\u6536\u7AD9\u6761\u76EE\u4E0D\u5B58\u5728: {id}","error.trash.conflict":"\u65E0\u6CD5\u6062\u590D\uFF0C\u540C\u540D\u6280\u80FD\u5DF2\u5B58\u5728: {name}","error.trash.invalid":"\u56DE\u6536\u7AD9\u6761\u76EE\u8DEF\u5F84\u975E\u6CD5: {id}","error.trash.projectUnavailable":"\u539F\u9879\u76EE\u5F53\u524D\u4E0D\u5728\u6D3B\u52A8\u5DE5\u4F5C\u533A\u4E2D\uFF0C\u65E0\u6CD5\u6062\u590D\uFF1A{path}","error.trash.rollbackFailed":"\u79FB\u5165\u56DE\u6536\u7AD9\u56DE\u6EDA\u5931\u8D25\uFF0C\u672A\u6062\u590D\u5185\u5BB9\u4FDD\u7559\u5728: {path}\uFF08{error}\uFF09","error.state.invalid":"\u6280\u80FD\u7BA1\u7406\u5668\u72B6\u6001\u6587\u4EF6\u4E0D\u53EF\u8BFB\uFF0C\u5DF2\u62D2\u7EDD\u8986\u76D6\uFF1A{path}","error.create.descriptionRequired":"\u6280\u80FD\u7B80\u4ECB\u4E0D\u80FD\u4E3A\u7A7A","error.create.bodyRequired":"\u6280\u80FD\u6B63\u6587\u4E0D\u80FD\u4E3A\u7A7A","error.create.tooLarge":"\u6280\u80FD\u5185\u5BB9\u8FC7\u957F","error.create.conflict":"\u540C\u540D\u6280\u80FD\u5DF2\u5B58\u5728: {name}","error.proto.forbidden":"\u7981\u6B62\u7684\u4FEE\u6539\u8BF7\u6C42\uFF08\u7F3A\u5C11\u5BA2\u6237\u7AEF\u6807\u8BB0\uFF09","error.proto.contentType":"\u8BF7\u6C42\u4F53\u5FC5\u987B\u662F application/json","error.proto.invalidParams":"\u8BF7\u6C42\u53C2\u6570\u65E0\u6548","error.proto.bodyTooLarge":"\u8BF7\u6C42\u4F53\u8FC7\u5927","error.proto.invalidJson":"\u8BF7\u6C42\u4F53\u4E0D\u662F\u5408\u6CD5 JSON","error.proto.nonJson":"\u670D\u52A1\u7AEF\u8FD4\u56DE\u975E JSON \u54CD\u5E94\uFF08HTTP {status}\uFF09","error.proto.notFound":"\u672A\u627E\u5230\u8BF7\u6C42\u7684\u63A5\u53E3","error.proto.methodNotAllowed":"\u4E0D\u652F\u6301\u7684 HTTP \u65B9\u6CD5","error.proto.serviceUnavailable":"\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF08\u6B63\u5728\u5207\u6362\u81F3\u5B89\u5168\u8FDE\u63A5\u901A\u9053\uFF0C\u8BF7\u91CD\u8BD5\uFF09","error.proto.aborted":"\u8BF7\u6C42\u5DF2\u88AB\u5BA2\u6237\u7AEF\u4E2D\u65AD","error.catalog.query":"\u641C\u7D22\u5173\u952E\u8BCD\u65E0\u6548\u3002","error.catalog.upstream":"\u76EE\u5F55\u670D\u52A1\u6682\u65F6\u4E0D\u53EF\u7528\u3002","error.catalog.response":"\u76EE\u5F55\u8FD4\u56DE\u7684\u6570\u636E\u65E0\u6548\u6216\u8FC7\u5927\u3002","error.catalog.identity":"\u76EE\u5F55\u6280\u80FD\u6807\u8BC6\u65E0\u6548\u3002","error.catalog.cancelled":"\u76EE\u5F55\u6280\u80FD\u8BF7\u6C42\u5DF2\u53D6\u6D88\u3002","error.repo.dirUnavailable":"\u6280\u80FD\u6216\u5907\u4EFD\u76EE\u5F55\u4E0D\u53EF\u7528","error.repo.dirLink":"\u6280\u80FD\u6216\u5907\u4EFD\u76EE\u5F55\u5305\u542B\u94FE\u63A5","error.repo.dirBrokenLink":"\u6280\u80FD\u6216\u5907\u4EFD\u76EE\u5F55\u5305\u542B\u65E0\u6548\u6216\u5FAA\u73AF\u94FE\u63A5","diagnostic.frontmatter.missing":"\u7F3A\u5C11\u5B8C\u6574 YAML frontmatter","diagnostic.name.missing":"frontmatter \u7F3A\u5C11 name","diagnostic.name.invalid":"\u5BBF\u4E3B\u4E0D\u652F\u6301\u6B64\u6280\u80FD\u540D\u79F0\u683C\u5F0F\uFF08\u4EC5\u652F\u6301\u82F1\u6587\u5C0F\u5199\u5B57\u6BCD\u3001\u6570\u5B57\u4E0E\u8FDE\u5B57\u7B26\uFF09\uFF0C\u65E0\u6CD5\u542F\u7528\u3002\u5982\u9700\u8C03\u7528\uFF0C\u8BF7\u5728 SKILL.md frontmatter \u4E2D\u6307\u5B9A\u82F1\u6587 name\uFF08\u76EE\u5F55\u540D\u53EF\u4FDD\u7559\u4E2D\u6587\uFF09\uFF1A{name}","diagnostic.description.missing":"frontmatter \u7F3A\u5C11 description","diagnostic.invocation.invalid":"\u8C03\u7528\u7B56\u7565\u5B57\u6BB5\u503C\u65E0\u6548","diagnostic.shadowed":"\u88AB\u66F4\u9AD8\u4F18\u5148\u7EA7\u6765\u6E90 {root} \u8986\u76D6","action.enable":"\u542F\u7528","action.disable":"\u505C\u7528","action.create":"\u521B\u5EFA","action.delete":"\u5220\u9664","action.restore":"\u6062\u590D","action.toggle":"\u542F\u7528\u6216\u505C\u7528","btn.add":"\u6DFB\u52A0","scope.user":"\u5168\u5C40\u6280\u80FD","scope.project":"\u9879\u76EE\u6280\u80FD","scope.trash":"\u56DE\u6536\u7AD9","scope.label":"\u6280\u80FD\u7BA1\u7406\u89C6\u56FE","scope.userHint":"\u8DE8\u9879\u76EE\u53EF\u7528\u3002\u542F\u505C\u4EC5\u5F71\u54CD DSH \u4E2D\u7684\u8C03\u7528\u3002","scope.projectHint":"\u6309\u5DE5\u4F5C\u533A\u67E5\u770B\u9879\u76EE\u6280\u80FD\u3002\u542F\u505C\u4E0D\u4FEE\u6539\u5176\u4ED6 Agent \u7684\u6E90\u6587\u4EF6\u3002","project.empty":"\u8FD8\u6CA1\u6709\u5DF2\u767B\u8BB0\u7684\u5DE5\u4F5C\u533A\u3002\u8BF7\u5148\u5728\u4FA7\u680F\u6DFB\u52A0\u5DE5\u4F5C\u533A\u3002","project.noSkills":"\u5DF2\u767B\u8BB0\u7684\u5DE5\u4F5C\u533A\u91CC\u8FD8\u6CA1\u6709\u6280\u80FD\u3002","workspace.unavailable":"\u76EE\u5F55\u4E0D\u53EF\u7528","workspace.noSkills":"\u8FD9\u4E2A\u5DE5\u4F5C\u533A\u8FD8\u6CA1\u6709\u6280\u80FD\u3002","workspace.loading":"\u6B63\u5728\u8BFB\u53D6\u2026","workspace.loadFailed":"\u8BFB\u53D6\u5931\u8D25\uFF1A{error}","workspace.listFailed":"\u65E0\u6CD5\u8BFB\u53D6\u5DE5\u4F5C\u533A\u5217\u8868\uFF1A{error}","filter.status":"\u8C03\u7528\u72B6\u6001","filter.statusAll":"\u5168\u90E8\u72B6\u6001","status.shadowedBy":"\u88AB {source} \u4E2D\u7684\u540C\u540D\u6280\u80FD\u8986\u76D6","status.fallback.user":"\u5F53\u524D\u4F7F\u7528\u5168\u5C40 {source} \u526F\u672C\u3002","status.fallback.project":"\u5F53\u524D\u4F7F\u7528\u9879\u76EE {source} \u526F\u672C\u3002","root.copilot":"GitHub Copilot","source.selectHint":"\u5148\u9009\u62E9\u4E00\u4E2A\u6765\u6E90\uFF0C\u624D\u80FD\u67E5\u770B\u76EE\u5F55\u6216\u5173\u95ED\u6574\u4E2A\u6765\u6E90\u3002\u5173\u95ED\u6765\u6E90\u53EA\u5F71\u54CD DSH \u8C03\u7528\uFF0C\u4E0D\u6539\u6587\u4EF6\u3002","import.global":"\u5BFC\u5165\u6280\u80FD","category.batchAssigned":"\u5DF2\u5C06 {count} \u4E2A\u6280\u80FD\u6DFB\u52A0\u5230\u201C{category}\u201D\u3002\u6587\u4EF6\u672A\u79FB\u52A8\u3002","category.selectSkills":"\u6DFB\u52A0\u6280\u80FD\u5230\u201C{name}\u201D","category.noAvailableSkills":"\u6CA1\u6709\u53EF\u6DFB\u52A0\u7684\u6280\u80FD","category.addSkills":"\u6DFB\u52A0\u6280\u80FD","root.dsh":"DSH","root.dshOffice":"\u5B98\u65B9 Office","root.agents":"\u516C\u5171 Agent","root.ccswitch":"CC Switch","root.projectDsh":"DSH","root.projectAgents":"\u9879\u76EE Agent","root.codex":"Codex","root.claude":"Claude Code","root.gemini":"Gemini","root.opencode":"OpenCode","root.cursor":"Cursor","root.windsurf":"Windsurf","root.windsurfUser":"Windsurf (\u7528\u6237\u76EE\u5F55)","root.trae":"Trae","root.traeCn":"Trae (\u56FD\u5185\u7248)","root.openclaw":"OpenClaw","root.clawdbot":"OpenClaw (\u65E7\u76EE\u5F55)","root.roo":"Roo","root.codebuddy":"CodeBuddy","root.workbuddy":"WorkBuddy","root.qoder":"Qoder","root.qoderCn":"Qoder CN CLI","root.lingma":"Qoder CN","root.antigravity":"Google Antigravity","preset.prefix":"\u9884\u8BBE: {name}","root.preset":"\u9884\u8BBE\u6A21\u5F0F","preset.cordis":"\u521B\u9020\u6A21\u5F0F","preset.standard":"\u6807\u51C6\u6A21\u5F0F","preset.ptc":"PTC \u6A21\u5F0F","preset.minimal":"\u6781\u7B80\u6A21\u5F0F","preset.readonlyRelative":"\u53EA\u8BFB\uFF08\u76F8\u5BF9\u8DEF\u5F84\uFF09","preset.readonlyRelativeTitle":"\u9884\u8BBE\u76EE\u5F55\u914D\u7F6E\u4E3A\u76F8\u5BF9\u8DEF\u5F84\uFF0C\u4E3A\u9632\u5199\u504F\u6682\u4EC5\u63D0\u4F9B\u53EA\u8BFB\u6D4F\u89C8\uFF1B\u6539\u4E3A\u7EDD\u5BF9\u8DEF\u5F84\u540E\u53EF\u5F00\u653E\u5B8C\u6574\u7BA1\u7406","group.label":"\u5206\u7EC4\u65B9\u5F0F","group.bySource":"\u6309\u6765\u6E90\u76EE\u5F55","group.byRepo":"\u6309\u6765\u6E90\u4ED3\u5E93","group.hint":"\u5728\u6765\u6E90\u76EE\u5F55\u4E0B\u6309\u53EF\u6838\u67E5\u7684\u8BB0\u5F55\u518D\u5206\u300C\u4ED3\u5E93 \u2192 \u4ED3\u5E93\u5185\u76EE\u5F55\u300D\uFF1A\u5B89\u88C5\u8BB0\u5F55 \u2192 \u76EE\u5F55\u9501\u6587\u4EF6 \u2192 \u6280\u80FD\u5143\u6570\u636E\uFF1B\u6CA1\u6709\u8BB0\u5F55\u7684\u6807\u4E3A\u300C\u6765\u6E90\u672A\u77E5\u300D\uFF0C\u4E0D\u6309\u76EE\u5F55\u540D\u79F0\u731C\u6D4B\u3002","group.provenanceCount":"{repos} \u4E2A\u6765\u6E90\u4ED3\u5E93 \xB7 {unknown} \u4E2A\u6280\u80FD\u6765\u6E90\u672A\u77E5","group.unknownSource":"\u6765\u6E90\u672A\u77E5","group.repoRoot":"\u4ED3\u5E93\u6839\u76EE\u5F55\uFF08\u672A\u5206\u76EE\u5F55\uFF09","group.evidence.install":"\u5B89\u88C5\u8BB0\u5F55","group.evidence.lock":"\u76EE\u5F55\u9501\u6587\u4EF6","group.evidence.meta":"\u6280\u80FD\u5143\u6570\u636E","group.evidence.root":"\u76EE\u5F55\u843D\u70B9","group.openRepo":"\u6253\u5F00 {repo}","group.noRepo":"\u6CA1\u6709\u53EF\u6838\u67E5\u7684\u4ED3\u5E93\u8BB0\u5F55\uFF0C\u6309\u6765\u6E90\u76EE\u5F55\u5F52\u7C7B\u3002"},en:{"summary.group.one":"{count} skill","summary.group.other":"{count} skills","format.locale":"en-US","format.warningSeparator":"; ",title:"Skills",desc:"Load and manage Agent Skills on this computer in one place.","link.project":"GitHub","link.feedback":"Issues","btn.create":"Create skill","btn.add":"Add","btn.import":"Import","btn.refresh":"Refresh","btn.cancel":"Cancel","btn.close":"Close","btn.detail":"View details","btn.more":"More","btn.trash":"Move to trash","btn.restore":"Restore","btn.delete.forever":"Delete forever","btn.file.pick":"Choose file","btn.folder.pick":"Choose folder","btn.import.now":"Install","btn.create.now":"Create skill","btn.disable":"Disable","btn.enable":"Enable","btn.confirm":"Confirm","status.enabled":"Enabled","status.disabled":"Disabled","status.invalid":"Needs attention","status.shadowed":"Shadowed","summary.total.one":"{count} skill","summary.total.other":"{count} skills","summary.enabled.one":"{count} enabled","summary.enabled.other":"{count} enabled","summary.disabled.one":"{count} disabled","summary.disabled.other":"{count} disabled","summary.shadowed.one":"{count} shadowed","summary.shadowed.other":"{count} shadowed","summary.invalid.one":"{count} diagnostic","summary.invalid.other":"{count} diagnostics","table.skill":"Skill name and description","table.status":"Invocation status","filter.workspace":"Workspace","filter.source":"Source","filter.all":"All sources","filter.option":"{name} ({count})",search:"Search","search.placeholder":"Search skill names, descriptions or notes","search.clear":"Clear search","empty.search":"No matching skills.","empty.source":"This source does not exist or has no skills yet.",loading:"Loading skills\u2026","note.missing":"No description provided","skill.linked":"External directory link, read-only","source.toggle":"Toggle source","skill.toggle":"Toggle skill","category.toggle":"Toggle category","category.create":"New category","category.uncategorized":"Uncategorized","category.assign":"Move to {name}","category.rename":"Rename","category.delete":"Delete category","category.note":"Categories stay in this source and do not move files.","category.name":"Category name","category.empty":"No skills yet. Use More on a skill to place it here.","category.progress":"{count} \xB7 {enabled}/{usable} enabled","category.actions":"Category actions","category.created":"Added category \u201C{name}\u201D. No directory was created.","category.renamed":"Renamed. Skill file names are unchanged.","category.deleted":"Deleted category \u201C{name}\u201D. Skills returned to Uncategorized and were not trashed.","category.assigned":"Moved {name} to \u201C{category}\u201D. The file was not moved.","category.dragTip":"Drag to reorder or move to another category","category.moved":"Updated the category or order for {name}.","category.moveUp":"Move category up","category.moveDown":"Move category down","category.sortByName":"Sort categories by name","category.reordered":"Updated category order for \u201C{name}\u201D.","category.sorted":"Categories sorted by name.","confirm.category.title":"Delete category?","confirm.category.desc":"\u201C{name}\u201D will be removed. Its skills return to Uncategorized. Files are not moved.","error.category.duplicate":"A category with this name already exists: {name}","error.category.name":"Category name is required and must be at most 64 characters","error.category.notFound":"Category not found","error.category.root":"Skill source not found: {root}","error.category.position":"Invalid skill ordering position","error.category.target":"The target skill is not in the destination category","detail.title":"Skill details","detail.description":"Description","detail.customNote":"Custom note","detail.document":"SKILL.md","detail.body":"Body","detail.frontmatter":"Frontmatter","detail.diagnostics":"Diagnostics","detail.path":"Source file","detail.noIssues":"No diagnostic issues found.","detail.copyBody":"Copy body","detail.copied":"Copied","detail.copyFailed":"Copy failed","token.badgeTip":"Description \u2248{description} tokens (always in the system prompt); body \u2248{body} tokens (loaded on invocation). Counts are estimates.","token.badgeTip.manualOnly":"Description \u2248{description} tokens; body \u2248{body} tokens (manual only, not in system prompt). Counts are estimates.","token.badgeTip.blocked":"Description \u2248{description} tokens; body \u2248{body} tokens (blocked). Counts are estimates.","token.badgeTip.disabled":"Description \u2248{description} tokens; body \u2248{body} tokens (disabled, not in system prompt). Counts are estimates.","token.badgeTip.shadowed":"Description \u2248{description} tokens; body \u2248{body} tokens (overridden by another copy, not in system prompt). Counts are estimates.","token.detailLine":"Description \u2248{description} tokens \xB7 Body \u2248{body} tokens","token.note":"Token counts are plugin estimates (about one per CJK character, word chunks elsewhere). The description stays in the system prompt catalog (only for model-invocable skills, capped at 500 characters per host limit); the body loads only when the skill is invoked.","token.note.manualOnly":"Token counts are plugin estimates (about one per CJK character, word chunks elsewhere). This skill is manual only and is not loaded into the system prompt catalog; the body loads only when invoked.","token.note.blocked":"Token counts are plugin estimates (about one per CJK character, word chunks elsewhere). This skill is blocked or has invalid invocation policy and does not stay in the system prompt catalog; the body loads only when invoked.","token.note.disabled":"Token counts are plugin estimates (about one per CJK character, word chunks elsewhere). This skill is disabled and is not loaded into the system prompt catalog; the body loads only when invoked.","token.note.shadowed":"Token counts are plugin estimates (about one per CJK character, word chunks elsewhere). This skill is overridden by a higher-priority copy and does not stay in the system prompt catalog; the body loads only when invoked.","token.summaryLabel":"description tokens across model-invocable skills \xB7 always in the system prompt \xB7 estimate","invocation.manualOnly":"Manual only","invocation.manualOnlyTip":"Model cannot invoke automatically; manual invocation via / remains available","detail.invocation":"Invocation","detail.policy.all":"Model + Manual","detail.policy.manualOnly":"Manual only (disable-model-invocation: true)","detail.policy.blocked":"Blocked","skill.editNote":"Edit note","note.title":"Custom description / Note","note.label":"Note","note.placeholder":"Record what this skill does and when to use it\u2026","note.help":"Saved in the plugin display layer without modifying SKILL.md. Clear to revert to original description.","note.clear":"Clear","note.updated":"Updated custom note for \u201C{name}\u201D.","note.cleared":"Cleared custom note for \u201C{name}\u201D.","error.note.root":"Skill source not found: {root}","error.note.tooLarge":"Custom note is too long (maximum {max} characters)","create.title":"Create skill","create.name":"Name","create.name.placeholder":"e.g. code-review-helper","create.description":"Description","create.description.placeholder":"One sentence describing when to use it","create.body":"Body (Markdown)","create.body.placeholder":"Write the instructions, steps, and boundaries\u2026","create.chat.note":"Created skills are not linked to repository updates, and no source file is modified.","import.title":"Import skill","upload.drop.title":"Drop a skill here","upload.drop.copy":"Supports .zip, a skill folder, or one SKILL.md","upload.selected.one":"{count} file \xB7 {size}","upload.selected.other":"{count} files \xB7 {size}","upload.remove":"Remove selection","upload.requirements":"File requirements","upload.requirement.skill":"Archives and folders must contain SKILL.md","upload.requirement.frontmatter":"SKILL.md must include a YAML name and description","upload.requirement.copy":"Import copies all content and never modifies the source","upload.importing":"Installing\u2026","status.selected":"Selected","select.file.invalid":"Choose a .zip archive or one SKILL.md.","select.folder.invalid":"No SKILL.md was found in the selected folder.","error.browse.absolute":"Folder path must be absolute: {path}","error.browse.unreadable":"Could not read folder: {path}","error.browse.notDirectory":"Not a folder: {path}","trash.title":"Trash","trash.empty":"Trash is empty.","trash.deletedAt":"Deleted {time}","trash.source":"Source: {source}","confirm.trash.title":"Move to trash?","confirm.trash.desc":"\u201C{name}\u201D will move out of its current skill source and can be restored to the same location later.","confirm.delete.title":"Delete forever?","confirm.delete.desc":"\u201C{name}\u201D will be permanently deleted from trash and cannot be recovered.","result.created":"Created skill: {name}","result.imported":"Import complete: {names}","result.importPartial":"Imported: {imported}; skipped existing skills: {skipped}","result.importSkipped":"No skills were imported; existing skills were skipped: {names}","result.importEmpty":"No skills were imported.","result.importWarnings":"{result}; warnings: {warnings}","result.restored":"Restored skill: {name}","result.trashed":"Moved to trash: {name}","result.deleted":"Permanently deleted: {name}","result.updated":"Status updated.","error.action":"Action failed: {error}","warning.scan.truncated":"Some skills were not shown because the directory is too large or deeply nested: {path}","warning.state.invalid":"The manager state file could not be read; all skills are disabled and state writes are blocked until it is repaired: {path}","warning.backupUncleaned":"Old version backup was not cleaned up: {path} ({error})","warning.project.missing":"The workspace directory does not exist and may have been moved or deleted: {path}","warning.project.unreadable":"No permission to read the workspace directory: {path} ({code})","warning.project.unavailable":"The active workspace could not be read from the host, so its project skills are hidden: {path}","error.root.readonly":"This source does not allow {action}","error.root.unknown":"Unknown skill source: {root}","error.workspace.unregistered":"Select a registered workspace.","error.workspace.unavailable":"Workspace directory is unavailable: {path}","error.root.unsafe":"The skill directory is unsafe, so the write was refused: {path}","error.skill.notFound":"Skill not found: {name}","error.skill.linked":"This directory link cannot be deleted or overwritten: {path}","error.skill.noFrontmatter":"Skill lacks complete frontmatter, cannot {action}: {name}","error.skill.notLoadable":"Skill structure is incomplete, cannot {action}: {name}","error.source.notFound":"Path does not exist: {path}","error.source.symlink":"Skill source contains a broken or cyclic symbolic link: {path}","error.source.unrecognized":"Unrecognized skill source: {path}","error.source.tooDeep":"Skill source directory depth exceeds {depth} levels: {path}","error.import.overlap":"Import source cannot be the same as, contain, or be inside the DSH skills directory","error.import.emptySource":"No skill entries found in the directory: {path}","error.import.invalidName":"Cannot generate a valid kebab-case name (original: {name})","error.import.duplicateName":"Batch source contains duplicate skill names: {name}","error.import.failed":"Import failed","error.import.rollbackFailed":"Overwrite import rollback failed; backups kept at: {path} ({error})","error.upload.path":"Upload contains an invalid path: {path}","error.upload.encoding":"Upload encoding is invalid","error.upload.empty":"Upload is empty","error.upload.tooMany":"Too many uploaded files; maximum {limit}","error.upload.tooLarge":"Upload is too large; limit {limit} bytes","error.upload.archiveTooLarge":"ZIP archive is too large; limit {limit} bytes","error.upload.duplicate":"Upload contains a duplicate path: {path}","error.upload.zipInvalid":"ZIP archive could not be extracted","error.trash.notFound":"Trash item not found: {id}","error.trash.conflict":"Cannot restore because a skill with the same name exists: {name}","error.trash.invalid":"Invalid trash item path: {id}","error.trash.projectUnavailable":"The original project is not an active workspace, so this skill cannot be restored: {path}","error.trash.rollbackFailed":"Move-to-trash rollback failed; unrecovered content was kept at: {path} ({error})","error.state.invalid":"The manager state file could not be read, so overwriting it was refused: {path}","error.create.descriptionRequired":"Skill description is required","error.create.bodyRequired":"Skill body is required","error.create.tooLarge":"Skill content is too large","error.create.conflict":"A skill with the same name already exists: {name}","error.proto.forbidden":"Forbidden mutation request (missing client marker)","error.proto.contentType":"Content type must be application/json","error.proto.invalidParams":"Invalid request parameters","error.proto.bodyTooLarge":"Request body too large","error.proto.invalidJson":"Invalid JSON request body","error.proto.nonJson":"Server returned a non-JSON response (HTTP {status})","error.proto.notFound":"API endpoint not found","error.proto.methodNotAllowed":"HTTP method not allowed","error.proto.serviceUnavailable":"Service temporarily unavailable (transitioning to secure connection, please retry)","error.proto.aborted":"Request was aborted by the client","error.catalog.query":"The search query is invalid.","error.catalog.upstream":"The catalog service is temporarily unavailable.","error.catalog.response":"The catalog response is invalid or too large.","error.catalog.identity":"The catalog skill identifier is invalid.","error.catalog.cancelled":"The catalog skill request was cancelled.","error.repo.dirUnavailable":"The skill or backup directory is unavailable","error.repo.dirLink":"The skill or backup directory contains a link","error.repo.dirBrokenLink":"The skill or backup directory contains a broken or cyclic link","diagnostic.frontmatter.missing":"Missing complete YAML frontmatter","diagnostic.name.missing":"Frontmatter is missing name","diagnostic.name.invalid":"Skill name format is not supported by host (lowercase letters, numbers and hyphens only), cannot be enabled. To invoke it, specify an English name in the SKILL.md frontmatter (directory name can remain unchanged): {name}","diagnostic.description.missing":"Frontmatter is missing description","diagnostic.invocation.invalid":"Invocation policy value is invalid","diagnostic.shadowed":"Shadowed by higher-priority source {root}","action.enable":"enable","action.disable":"disable","action.create":"create","action.delete":"delete","action.restore":"restore","action.toggle":"enabling or disabling","scope.user":"Global skills","scope.project":"Project skills","scope.trash":"Trash","scope.label":"Skill manager views","scope.userHint":"Available across projects. Toggles only affect invocation in DSH.","scope.projectHint":"View project skills by workspace. Toggles do not modify other agents\u2019 source files.","project.empty":"No registered workspaces yet. Add one in the sidebar first.","project.noSkills":"Registered workspaces do not have skills yet.","workspace.unavailable":"Directory unavailable","workspace.noSkills":"No skills in this workspace yet.","workspace.loading":"Loading\u2026","workspace.loadFailed":"Failed to load: {error}","workspace.listFailed":"Cannot read the workspace list: {error}","filter.status":"Invocation status","filter.statusAll":"All statuses","status.shadowedBy":"Overridden by the same skill in {source}","status.fallback.user":"Currently using the global {source} copy.","status.fallback.project":"Currently using the project {source} copy.","source.selectHint":"Select a source to view its directory or turn the whole source off. Turning a source off only affects invocation in DSH and does not change files.","import.global":"Import skill","category.batchAssigned":"Added {count} skills to \u201C{category}\u201D. Files were not moved.","category.selectSkills":"Add skills to \u201C{name}\u201D","category.noAvailableSkills":"No skills available to add","category.addSkills":"Add skills","root.dsh":"DSH skills","root.dshOffice":"Official Office","root.agents":"Shared Agent","root.ccswitch":"CC Switch","root.projectDsh":"DSH skills","root.projectAgents":"Project Agent","root.codex":"Codex","root.claude":"Claude Code","root.gemini":"Gemini","root.opencode":"OpenCode","root.cursor":"Cursor","root.copilot":"GitHub Copilot","root.windsurf":"Windsurf","root.windsurfUser":"Windsurf (User Home)","root.trae":"Trae","root.traeCn":"Trae CN","root.openclaw":"OpenClaw","root.clawdbot":"OpenClaw (Legacy)","root.roo":"Roo","root.codebuddy":"CodeBuddy","root.workbuddy":"WorkBuddy","root.qoder":"Qoder","root.qoderCn":"Qoder CN CLI","root.lingma":"Qoder CN","root.antigravity":"Google Antigravity","preset.prefix":"Preset: {name}","root.preset":"Preset","preset.cordis":"Creator Mode","preset.standard":"Standard Mode","preset.ptc":"PTC Mode","preset.minimal":"Minimal Mode","preset.readonlyRelative":"Read-only (relative path)","preset.readonlyRelativeTitle":"Preset folder uses a relative path and stays read-only to prevent writing to the wrong directory; configure an absolute path to enable full management","group.label":"Group by","group.bySource":"Source directory","group.byRepo":"Source repository","group.hint":"Inside each source directory, verifiable records add a repository \u2192 directory hierarchy: install record \u2192 directory lock file \u2192 skill metadata; other sources are marked Unknown source. Directory names are not guessed.","group.provenanceCount":"{repos} repositories \xB7 {unknown} skills with unknown source","group.unknownSource":"Unknown source","group.repoRoot":"Repository root (no category)","group.evidence.install":"Install record","group.evidence.lock":"Directory lock file","group.evidence.meta":"Skill metadata","group.evidence.root":"Directory fallback","group.openRepo":"Open {repo}","group.noRepo":"No verifiable repository record; grouped by source directory."}},ys={zh:{"rootPath.edit":"\u4FEE\u6539\u6280\u80FD\u76EE\u5F55","rootPath.title":"\u4FEE\u6539\u300C{name}\u300D\u7684\u6280\u80FD\u76EE\u5F55","rootPath.manage":"\u6765\u6E90\u76EE\u5F55","rootPath.source":"\u6280\u80FD\u6765\u6E90","rootPath.desc":"\u53EA\u6539\u672C\u63D2\u4EF6\u8BFB\u53D6\u7684\u4F4D\u7F6E\uFF0C\u4E0D\u79FB\u52A8\u4EFB\u4F55\u6587\u4EF6\u3002\u5916\u90E8\u6765\u6E90\u4ECD\u7136\u53EA\u8BFB\uFF1B\u8981\u8BA9\u8BE5 Agent \u81EA\u5DF1\u6362\u76EE\u5F55\uFF0C\u8BF7\u6539\u5B83\u81EA\u5DF1\u7684\u914D\u7F6E\u3002","rootPath.label":"\u6280\u80FD\u76EE\u5F55\uFF08\u542B SKILL.md \u7684\u4E0A\u4E00\u7EA7\uFF09","rootPath.placeholder":"\u4F8B\u5982 D:\\skills\\codex","rootPath.browse":"\u6D4F\u89C8\u2026","rootPath.pickUnavailable":"\u5F53\u524D\u73AF\u5883\u6CA1\u6709\u53EF\u7528\u7684\u76EE\u5F55\u9009\u62E9\u5668\uFF0C\u8BF7\u76F4\u63A5\u8F93\u5165\u8DEF\u5F84\u3002","rootPath.reset":"\u6062\u590D\u9ED8\u8BA4","rootPath.save":"\u4FDD\u5B58","rootPath.custom":"\u81EA\u5B9A\u4E49","rootPath.overrideTitle":"\u81EA\u5B9A\u4E49\u76EE\u5F55\uFF0C\u9ED8\u8BA4\uFF1A{path}","rootPath.defaultHint":"\u9ED8\u8BA4\u76EE\u5F55\uFF1A{path}","rootPath.saved":"\u5DF2\u66F4\u65B0\u300C{name}\u300D\u7684\u6280\u80FD\u76EE\u5F55\u3002","rootPath.resetDone":"\u5DF2\u6062\u590D\u300C{name}\u300D\u7684\u9ED8\u8BA4\u76EE\u5F55\u3002","error.rootPath.unsupported":"\u8BE5\u6280\u80FD\u6765\u6E90\u4E0D\u652F\u6301\u4FEE\u6539\u76EE\u5F55\uFF1A{root}","error.rootPath.invalid":"\u6280\u80FD\u76EE\u5F55\u65E0\u6548\uFF1A{path}","error.rootPath.absolute":"\u6280\u80FD\u76EE\u5F55\u5FC5\u987B\u662F\u7EDD\u5BF9\u8DEF\u5F84\uFF1A{path}","error.rootPath.tooLong":"\u6280\u80FD\u76EE\u5F55\u8DEF\u5F84\u8FC7\u957F\uFF1A{path}","error.rootPath.notFound":"\u6280\u80FD\u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A{path}","error.rootPath.notDirectory":"\u6280\u80FD\u76EE\u5F55\u4E0D\u662F\u6587\u4EF6\u5939\uFF1A{path}","error.rootPath.overlap":"\u6280\u80FD\u76EE\u5F55\u4E0D\u80FD\u4E0E\u5176\u5B83\u6280\u80FD\u6765\u6E90\u91CD\u53E0\uFF1A{path}","error.rootPath.reserved":"\u6280\u80FD\u76EE\u5F55\u4E0D\u80FD\u4E0E\u6280\u80FD\u7BA1\u7406\u5668\u7684\u72B6\u6001\u76EE\u5F55\u91CD\u53E0\uFF1A{path}","warning.rootPath.invalid":"\u6280\u80FD\u76EE\u5F55\u914D\u7F6E\u9879\u65E0\u6548\uFF0C\u5DF2\u5FFD\u7565\uFF1A{path}","warning.rootPath.corrupt":"\u6280\u80FD\u76EE\u5F55\u914D\u7F6E\u4E0D\u53EF\u8BFB\uFF0C\u5DF2\u4F7F\u7528\u9ED8\u8BA4\u76EE\u5F55\uFF1A{path}","warning.rootPath.missing":"\u81EA\u5B9A\u4E49\u6280\u80FD\u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A{path}","warning.customSource.orphan":"\u68C0\u6D4B\u5230 {count} \u4E2A\u5DF2\u5931\u6548\u6216\u5DF2\u79FB\u9664\u5DE5\u4F5C\u533A\u7684\u81EA\u5B9A\u4E49\u6765\u6E90\uFF0C\u53EF\u5728\u300C\u6765\u6E90\u76EE\u5F55\u2026\u300D\u4E2D\u6E05\u7406\u3002","customSource.title":"\u81EA\u5B9A\u4E49\u6765\u6E90","customSource.add":"\u6DFB\u52A0\u6765\u6E90","customSource.orphanTitle":"\u5DF2\u5931\u6548\u5DE5\u4F5C\u533A\u7684\u81EA\u5B9A\u4E49\u6765\u6E90","customSource.orphanDesc":"\u8FD9\u4E9B\u5DE5\u4F5C\u533A\u5F53\u524D\u672A\u767B\u8BB0\u6216\u5DF2\u5931\u6548\uFF0C\u53EF\u5728\u6B64\u6E05\u7406\u5176\u81EA\u5B9A\u4E49\u6765\u6E90\u8BB0\u5F55\uFF08\u4E0D\u4F1A\u5220\u9664\u78C1\u76D8\u6587\u4EF6\uFF09\u3002","customSource.orphanMeta":"{projectRoot} \xB7 {path}","customSource.desc":"\u767B\u8BB0\u6E05\u5355\u5916\u7684 Agent \u6280\u80FD\u76EE\u5F55\uFF1A\u53EA\u8BFB\u53D6\uFF0C\u4E0D\u79FB\u52A8\u4E5F\u4E0D\u6539\u52A8\u7B2C\u4E09\u65B9\u6587\u4EF6\u3002\u4E5F\u53EF\u4EE5\u586B\u4EA7\u54C1\u603B\u76EE\u5F55\u70B9\u300C\u626B\u63CF\u5B50\u76EE\u5F55\u300D\uFF0C\u81EA\u52A8\u627E\u51FA\u5404\u5B50\u76EE\u5F55\u4E0B\u7684 skills\u3002","customSource.workspaceDesc":"\u4E3A\u5F53\u524D\u5DE5\u4F5C\u533A\u767B\u8BB0\u53EA\u8BFB\u6280\u80FD\u76EE\u5F55\uFF08\u652F\u6301\u76F8\u5BF9\u8DEF\u5F84\u5982 .my-agent/skills \u6216\u5B8C\u6574\u8DEF\u5F84\uFF09\uFF0C\u4E5F\u53EF\u586B . \u70B9\u300C\u626B\u63CF\u5B50\u76EE\u5F55\u300D\u81EA\u52A8\u53D1\u73B0\u3002","customSource.path":"\u6280\u80FD\u76EE\u5F55\uFF08\u542B SKILL.md \u7684\u4E0A\u4E00\u7EA7\uFF09","customSource.path.placeholder":"\u4F8B\u5982 D:\\tools\\my-agent\\skills","customSource.workspacePath.placeholder":"\u4F8B\u5982 .my-agent/skills \u6216\u5B8C\u6574\u76EE\u5F55\u8DEF\u5F84","customSource.label":"\u663E\u793A\u540D\uFF08\u7559\u7A7A\u5219\u7528\u76EE\u5F55\u540D\uFF09","customSource.label.placeholder":"\u4F8B\u5982 My Agent","customSource.scan":"\u626B\u63CF\u5B50\u76EE\u5F55","customSource.scanning":"\u626B\u63CF\u4E2D\u2026","customSource.scanResult":"\u5728 {path} \u4E0B\u627E\u5230 {count} \u4E2A\u6280\u80FD\u76EE\u5F55","customSource.skillCount.one":"{count} \u4E2A\u6280\u80FD","customSource.skillCount.other":"{count} \u4E2A\u6280\u80FD","customSource.addOne":"\u6DFB\u52A0","customSource.addAll":"\u5168\u90E8\u6DFB\u52A0","customSource.added":"\u5DF2\u6DFB\u52A0 {count} \u4E2A\u81EA\u5B9A\u4E49\u6765\u6E90\u3002","customSource.removed":"\u5DF2\u79FB\u9664\u8BE5\u81EA\u5B9A\u4E49\u6765\u6E90\u7684\u767B\u8BB0\u3002","customSource.remove":"\u79FB\u9664\u767B\u8BB0","customSource.registered":"\u5DF2\u767B\u8BB0","customSource.conflict":"\u4E0E\u5DF2\u6709\u6765\u6E90\u91CD\u53E0","error.customSource.unknown":"\u672A\u767B\u8BB0\u7684\u81EA\u5B9A\u4E49\u6765\u6E90\uFF1A{root}","error.customSource.limit":"\u81EA\u5B9A\u4E49\u6765\u6E90\u6570\u91CF\u5DF2\u8FBE\u4E0A\u9650\uFF1A{limit}","error.customSource.label":"\u81EA\u5B9A\u4E49\u6765\u6E90\u5FC5\u987B\u6709\u663E\u793A\u540D\uFF1A{path}","error.customSource.empty":"\u6CA1\u6709\u8981\u6DFB\u52A0\u7684\u6280\u80FD\u6765\u6E90"},en:{"rootPath.edit":"Change skills folder","rootPath.title":"Change the skills folder for {name}","rootPath.manage":"Source folders","rootPath.source":"Skill source","rootPath.desc":"Only changes where this plugin reads skills. No files are moved. External sources stay read-only; to change the agent's own folder, update that agent's configuration.","rootPath.label":"Skills folder (the parent of SKILL.md files)","rootPath.placeholder":"e.g. D:\\skills\\codex","rootPath.browse":"Browse\u2026","rootPath.pickUnavailable":"No directory picker is available here; type the path instead.","rootPath.reset":"Restore default","rootPath.save":"Save","rootPath.custom":"Custom","rootPath.overrideTitle":"Custom folder; default: {path}","rootPath.defaultHint":"Default folder: {path}","rootPath.saved":"Updated the skills folder for {name}.","rootPath.resetDone":"Restored the default folder for {name}.","error.rootPath.unsupported":"This skill source does not support changing its folder: {root}","error.rootPath.invalid":"Invalid skills folder: {path}","error.rootPath.absolute":"The skills folder must be an absolute path: {path}","error.rootPath.tooLong":"The skills folder path is too long: {path}","error.rootPath.notFound":"The skills folder does not exist: {path}","error.rootPath.notDirectory":"The skills folder is not a directory: {path}","error.rootPath.overlap":"The skills folder must not overlap another skill source: {path}","error.rootPath.reserved":"The skills folder must not overlap the manager's state folder: {path}","warning.rootPath.invalid":"Ignored an invalid skills folder setting: {path}","warning.rootPath.corrupt":"The skills folder settings could not be read; defaults are in use: {path}","warning.rootPath.missing":"The custom skills folder does not exist: {path}","warning.customSource.orphan":"Found {count} custom sources for missing or removed workspaces; clean them up in Source folders\u2026.","customSource.title":"Custom sources","customSource.add":"Add source","customSource.orphanTitle":"Custom sources from unavailable workspaces","customSource.orphanDesc":"These workspaces are no longer registered or available. You can remove their stale registrations here without deleting files on disk.","customSource.orphanMeta":"{projectRoot} \xB7 {path}","customSource.desc":"Register skill folders for agents that are not in the built-in list. Read-only: nothing is moved or modified. You can also point at a product folder and scan for the skills folders inside it.","customSource.workspaceDesc":"Register read-only skill folders for this workspace (supports relative paths like .my-agent/skills or a full path). You can also enter . and click Scan subfolders.","customSource.path":"Skills folder (the parent of SKILL.md files)","customSource.path.placeholder":"e.g. D:\\tools\\my-agent\\skills","customSource.workspacePath.placeholder":"e.g. .my-agent/skills or a full folder path","customSource.label":"Display name (empty uses the folder name)","customSource.label.placeholder":"e.g. My Agent","customSource.scan":"Scan subfolders","customSource.scanning":"Scanning\u2026","customSource.scanResult":"Found {count} skills folders under {path}","customSource.skillCount.one":"{count} skill","customSource.skillCount.other":"{count} skills","customSource.addOne":"Add","customSource.addAll":"Add all","customSource.added":"Added {count} custom sources.","customSource.removed":"Removed the custom source registration.","customSource.remove":"Remove","customSource.registered":"Registered","customSource.conflict":"Overlaps an existing source","error.customSource.unknown":"Unknown custom source: {root}","error.customSource.limit":"Custom sources reached the limit: {limit}","error.customSource.label":"A custom source needs a display name: {path}","error.customSource.empty":"No skill sources to add"}};Object.assign(Ra.zh,ys.zh,Io.zh,Mo.zh,Do.zh);Object.assign(Ra.en,ys.en,Io.en,Mo.en,Do.en);var mt=rs(function(){return Qo()("search.clear")}),aa=ts(D),vs=$o({react:D,SourceSelect:aa,translateError:se}),us=vs.DestinationPicker,fn=pe.IconLoadingOutlineMedium||pe.IconLoadingOutlineRegular||pe.IconLoadingOutline16,gn=pe.IconRefreshOutlineMedium||pe.IconRefreshOutlineRegular||pe.IconRefreshOutline16,hn=bs,bn=Xo({react:D,Modal:ft,Input:mt,Button:Ue.Button,Checkbox:hn,SourceSelect:aa,destination:vs,api:Nr,headers:ta,translateError:se,getLocale:io,IconLoading:fn,IconRefresh:gn}),yn=_o+Oo+as+`.dssm-section-card{box-sizing:border-box;display:flex;flex-direction:column;gap:12px;padding:18px 20px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg,16px);margin-bottom:16px}.dssm-sources{display:flex;flex-direction:column;gap:9px}.dssm-scope-tabs{display:grid!important;box-sizing:border-box!important;width:100%;height:32px!important;min-height:32px!important;max-height:32px!important;padding:2px!important;border-radius:var(--dsw-radius-sm,8px)!important;border:0.5px solid var(--dsw-alias-border-l2)!important;background:var(--dsw-alias-bg-layer-1)!important}.dssm-scope-tabs>span[aria-hidden="true"],.dssm-scope-tabs>[class*="indicator"]{width:calc((100% - 4px)/4)!important;inset:2px auto 2px 2px!important;border-radius:6px!important;border:0.5px solid var(--dsw-alias-border-l3,rgba(255,255,255,.12))!important;background:var(--dsw-alias-bg-layer-3,rgba(255,255,255,.08))!important;box-shadow:none!important}.dssm-scope-tabs [role=tab]{display:inline-flex!important;align-items:center!important;justify-content:center!important;gap:4px!important;height:28px!important;padding:0 6px!important;border-radius:6px!important;font-size:13px!important;line-height:20px!important;white-space:nowrap!important;color:var(--dsw-alias-label-secondary)!important;text-align:center!important;box-sizing:border-box!important;transition:color 150ms ease!important}.dssm-scope-tabs [role=tab]:hover{color:var(--dsw-alias-label-primary)!important}.dssm-scope-tabs [role=tab][aria-selected="true"]{color:var(--dsw-alias-label-primary)!important;font-weight:600!important}.dssm-scope-tabs [role=tab] svg{flex:none;display:block}.dssm-source-head{display:flex;align-items:center;gap:8px;min-width:0;padding:8px 12px}.dssm-source-toggle{display:flex;align-items:center;gap:8px;flex:1;min-width:0;overflow:hidden;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}.dssm-source-toggle:focus-visible{outline:var(--dsw-focus-ring-width,1px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:2px}.dssm-fold-chevron{flex:none;color:var(--dsw-alias-label-tertiary);transform:rotate(-90deg);transition:transform 160ms ease}.dssm-fold-chevron.is-open{transform:rotate(0deg)}@media (prefers-reduced-motion:reduce){.dssm-fold-chevron{transition:none}}.dssm-source-label{display:flex;align-items:center;gap:10px;min-width:0;flex:1}.dssm-drag-handle{cursor:grab;color:var(--dsw-alias-label-tertiary,#888);font-size:13px;line-height:1;display:inline-flex;align-items:center;justify-content:center;width:16px;height:22px;border-radius:var(--dsw-radius-sm,8px);flex-shrink:0;user-select:none;transition:color 0.15s}.dssm-skill-row:hover .dssm-drag-handle{color:var(--dsw-alias-label-secondary,#b9b9b9)}.dssm-drag-handle:active{cursor:grabbing}.dssm-cat.drag-over{border-color:var(--dsw-alias-brand-primary,#3b82f6);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary,#3b82f6)}.dssm-skill-row.dragging{opacity:0.4;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-interactive-bg-hover,transparent))}.dssm-skill-row.drop-before{box-shadow:inset 0 2px 0 var(--dsw-alias-brand-primary,#3b82f6)}.dssm-skill-row.drop-after{box-shadow:inset 0 -2px 0 var(--dsw-alias-brand-primary,#3b82f6)}.dssm-skill-row{display:flex;align-items:center;gap:8px;margin:0;padding:11px 13px;border:0;border-top:0.5px solid var(--dsw-alias-border-l1,#3a3a3a);border-radius:0;background:transparent}.dssm-skill-copy{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}.dssm-skill-actions{display:flex;align-items:center;gap:8px;flex:none;flex-wrap:nowrap}.dssm-skill-desc{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:12px;line-height:18px}.dssm-icon-danger{color:var(--dsw-alias-state-error-primary,#ef7272)}.dssm-skill-row .dssm-name{font-size:14px;font-weight:650;color:var(--dsw-alias-label-primary,#eeeeee)}.dssm-skill-actions{display:flex;align-items:center;gap:8px;flex:none}.dssm-source{overflow:hidden;border:0.5px solid var(--dsw-alias-border-l2,#494949);border-radius:var(--dsw-radius-xl,20px);background:transparent}.dssm-textarea{box-sizing:border-box;display:block;width:100%;min-height:160px;margin:0;padding:8px 12px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;resize:vertical}.dssm-textarea:focus,.dssm-textarea:focus-visible{outline:none;border-color:var(--dsw-alias-state-business-primary)}.dssm-textarea[readonly]{resize:none}.dssm-source-title{font-size:14px;font-weight:650;white-space:nowrap;flex:none}.dssm-source-path{min-width:0;max-width:50%;margin-left:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:11px}.dssm-source-actions{display:flex;flex:none;align-items:center;gap:8px;margin-left:12px}.dssm-cat{margin:0 10px 8px;border:0.5px solid var(--dsw-alias-border-l1,#3a3a3a);border-radius:var(--dsw-radius-lg,16px)}.dssm-cat-head{display:flex;align-items:center;gap:8px;min-height:40px;padding:0 8px 0 6px}.dssm-cat-main{display:flex;align-items:center;gap:8px;flex:1;min-width:0;min-height:36px;padding:4px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}.dssm-cat-title{font-size:14px;font-weight:700;display:inline-flex;align-items:center;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dssm-cat-title-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dssm-cat-note{margin:2px 16px 8px}.dssm-fallback{margin-top:4px;color:var(--dsw-alias-label-secondary,#b9b9b9)}.dssm-section{box-sizing:border-box;display:flex;width:100%;min-width:0;padding:2px 0 36px;container-type:inline-size;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary,#eeeeee);font-family:inherit}.dssm-head{display:flex;flex-direction:column;align-items:stretch;gap:16px}.dssm-title-block{min-width:0}.dssm-title-row{display:flex;align-items:center;gap:8px 12px;min-width:0;flex-wrap:wrap}.dssm-feedback-links{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.dssm-title{margin:0;font-size:24px;line-height:32px;font-weight:600;letter-spacing:-.4px;white-space:nowrap}.dssm-desc{margin:12px 0 0;color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:14px;line-height:22px}.dssm-actions{display:flex;flex-wrap:wrap;gap:8px;margin-left:0;flex:none}.dssm-upload-link:focus-visible,.dssm-file-remove:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary,#f2f2f2));outline-offset:2px}.dssm-summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));overflow:hidden;border:0.5px solid var(--dsw-alias-border-l2,#494949);border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-layer-1)}.dssm-stat{padding:4px 10px;border-right:0.5px solid var(--dsw-alias-border-l1,#3a3a3a);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#b9b9b9)}.dssm-stat:last-child{border-right:0}.dssm-stat strong{margin-right:4px;color:var(--dsw-alias-label-primary,#eeeeee);font-size:14px;font-weight:650}.dssm-filters{display:flex;align-items:center;gap:8px;flex-wrap:nowrap;width:100%!important;min-width:0;box-sizing:border-box}.dssm-filter-actions{display:flex;align-items:center;gap:8px;flex:none;margin-left:auto}.dssm-filters .dssm-search{flex:1 1 0;min-width:160px;max-width:none}.dssm-filters .dssm-source-filter,.dssm-filters .dssm-project-filter,.dssm-filters .dssm-catalog-sort-filter,.dssm-filters .dssm-catalog-status-filter{width:auto!important;min-width:0!important;max-width:100%!important;display:inline-flex!important;flex:0 1 auto!important}.dssm-filters .dssm-status-filter{width:auto!important;min-width:0!important;max-width:100%!important;display:inline-flex!important;flex:0 0 auto!important}.dssm-filters .dssm-menu-select-wrap,.dssm-filters span[class*="_root"],.dssm-filters .dssm-menu-select-trigger{width:auto!important;min-width:0!important;max-width:100%!important;display:inline-flex!important;flex:0 1 auto!important}.dssm-field .dssm-menu-select-wrap,.dssm-field span[class*="_root"],.dssm-destination-pair .dssm-menu-select-wrap,.dssm-destination-pair span[class*="_root"]{display:flex!important;width:100%!important;min-width:0!important;max-width:100%!important;height:auto!important;padding:0!important;margin:0!important;border:0!important;background:transparent!important}.dssm-destination-pair .dssm-menu-select-trigger,.dssm-form .dssm-menu-select-trigger{display:flex!important;width:100%!important;min-width:0!important;max-width:100%!important;height:36px!important;border-radius:var(--dsw-radius-md,10px)!important;padding:0 12px!important;box-sizing:border-box!important}.dssm-source-select-menu{min-width:130px;max-width:280px}.dssm-menu-select-trigger{display:inline-flex;align-items:center;justify-content:space-between;gap:6px;height:32px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;user-select:none;width:max-content;min-width:8em;transition:border-color 120ms ease,background 120ms ease}.dssm-menu-select-trigger:hover:not(:disabled){border-color:var(--dsw-alias-border-l3,#555)}.dssm-menu-select-trigger.is-open,.dssm-menu-select-trigger:focus-visible{border-color:var(--dsw-alias-brand-primary)!important;outline:var(--dsw-focus-ring-width,1px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary))!important;outline-offset:0!important}.dssm-menu-select-trigger:disabled{opacity:.5;cursor:default}.dssm-menu-select-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;min-width:0;text-align:left}.dssm-menu-select-arrow{color:var(--dsw-alias-label-secondary);flex-shrink:0}.dssm-count{color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:12px;white-space:nowrap;flex:none}.dssm-name{overflow-wrap:anywhere;font-size:13px;font-weight:570}.dssm-note{overflow-wrap:anywhere;margin-top:2px;color:var(--dsw-alias-label-secondary,#b9b9b9);font-size:11px;line-height:17px}.dssm-enabled{color:var(--dsw-alias-state-success-primary,#51b976);font-size:12px;white-space:nowrap}.dssm-disabled{color:var(--dsw-alias-state-warn-primary,#d49245);font-size:12px;white-space:nowrap}.dssm-shadowed{color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:12px;white-space:nowrap}.dssm-trash-count{padding:2px 7px;border-radius:999px;corner-shape:round;background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-secondary,#b9b9b9);font-size:11px}.dssm-empty{padding:25px 14px;color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:12px;text-align:center}.dssm-feedback{padding:9px 11px;border:0.5px solid var(--dsw-alias-border-l2,#494949);border-radius:var(--dsw-radius-lg,16px);color:var(--dsw-alias-label-secondary,#b9b9b9);font-size:12px}.dssm-warning{border-color:var(--dsw-alias-state-warn-primary,#d49245);color:var(--dsw-alias-state-warn-primary,#d49245)}.dssm-error{border-color:var(--dsw-alias-state-error-primary,#ef7272);color:var(--dsw-alias-state-error-primary,#ef7272)}.dssm-form,.dssm-field,.dssm-detail-section{display:flex;flex-direction:column;min-width:0}.dssm-form{gap:12px}.dssm-detail{display:flex;flex-direction:column;gap:12px;min-width:0}.dssm-detail .dssm-desc{margin:0}.dssm-field{gap:6px}.dssm-label{font-size:12px;color:var(--dsw-alias-label-secondary,#b9b9b9)}.dssm-detail-title{font-size:14px;line-height:22px;font-weight:650}.dssm-help{margin:0;color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:11px;line-height:18px}.dssm-batch-list{display:flex;flex-direction:column;gap:6px;max-height:360px;overflow-y:auto;margin:12px 0;padding:2px}.dssm-batch-item{display:flex;align-items:center;gap:10px;padding:8px 12px;border:0.5px solid var(--dsw-alias-border-l1,#3a3a3a);border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-interactive-bg-hover,transparent));cursor:pointer;user-select:none;transition:background 0.15s,border-color 0.15s}.dssm-batch-item:hover{background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-interactive-bg-hover,transparent));border-color:var(--dsw-alias-border-l2,#494949)}.dssm-batch-item.selected{border-color:var(--dsw-alias-brand-primary,#3b82f6);background:var(--dsw-alias-state-business-tertiary)}.dssm-batch-check{flex:none;gap:0!important;font-size:0;line-height:0}.dssm-batch-check>span:last-child,.dssm-batch-check>span:last-child *{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}.dssm-batch-info{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}.dssm-batch-name-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}.dssm-batch-name{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#eee);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dssm-batch-cat-tag{font-size:10px;padding:1px 6px;border-radius:var(--dsw-radius-xs,4px);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary,#b9b9b9);white-space:nowrap;flex-shrink:0}.dssm-batch-desc{font-size:12px;line-height:16px;color:var(--dsw-alias-label-tertiary,#a0a0a0);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px}.dssm-modal-actions{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px}.dssm-form+.dssm-modal-actions{margin-top:18px;padding-top:14px;border-top:1px solid var(--dsw-alias-border-l2)}.dssm-hidden-input{display:none}.dssm-dropzone{box-sizing:border-box;display:flex;width:100%;min-height:170px;flex-direction:column;align-items:center;justify-content:center;gap:7px;padding:22px;border:1px dashed var(--dsw-alias-border-l3,#555555);border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-interactive-bg-hover,transparent));color:var(--dsw-alias-label-secondary,#b9b9b9);transition:border-color 180ms ease,background 180ms ease}.dssm-dropzone:hover,.dssm-dropzone-active{border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-label-primary,#f2f2f2));background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12))}.dssm-dropzone-title{color:var(--dsw-alias-label-primary,#eeeeee);font-size:14px;font-weight:620}.dssm-dropzone-copy{font-size:12px;line-height:18px;text-align:center}.dssm-upload-choices{display:flex;align-items:center;gap:7px}.dssm-upload-link,.dssm-file-remove{padding:0;border:0;background:transparent;font:inherit;font-size:12px;cursor:pointer}.dssm-upload-link{color:var(--dsw-alias-label-secondary,#b9b9b9)}.dssm-upload-link:hover{color:var(--dsw-alias-label-primary,#eeeeee);text-decoration:underline}.dssm-upload-link:disabled{opacity:.45;cursor:default}.dssm-upload-divider{color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:11px}.dssm-file{display:flex;align-items:center;gap:9px;padding:10px 11px;border:0.5px solid var(--dsw-alias-border-l2,#494949);border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-interactive-bg-hover,transparent));color:var(--dsw-alias-label-primary,#eeeeee);font-size:12px}.dssm-file-kind{display:inline-flex;min-width:30px;height:24px;align-items:center;justify-content:center;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-secondary,#b9b9b9);font-size:9px;font-weight:700}.dssm-file-name{min-width:0;overflow:hidden;flex:1;text-overflow:ellipsis;white-space:nowrap}.dssm-file-meta{color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:11px;white-space:nowrap}.dssm-file-remove{width:24px;height:24px;color:var(--dsw-alias-label-secondary,#b9b9b9);font-size:18px}.dssm-upload-requirements{padding:1px 1px 0}.dssm-upload-requirements ul{display:flex;margin:7px 0 0;padding-left:18px;flex-direction:column;gap:5px;color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:11px;line-height:17px}.dssm-detail-section{gap:7px}.dssm-detail-path{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:14px;line-height:22px}.dssm-detail-section .dssm-note,.dssm-diag{font-size:14px;line-height:22px}.dssm-detail-path{padding:8px 10px;border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-interactive-bg-hover,transparent));color:var(--dsw-alias-label-secondary,#b9b9b9);word-break:break-all}.dssm-diag{padding:8px 10px;border-left:2px solid var(--dsw-alias-state-warn-primary,#d49245);background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-interactive-bg-hover,transparent));color:var(--dsw-alias-label-secondary,#b9b9b9)}.dssm-trash-panel{display:flex;flex-direction:column;gap:10px}.dssm-trash-item{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px;padding:11px 13px;border:0.5px solid var(--dsw-alias-border-l2,rgba(128,128,128,.2));border-radius:var(--dsw-radius-xl,20px);background:transparent}.dssm-trash-main{min-width:0;display:flex;flex-direction:column;gap:6px}.dssm-trash-item .dssm-name{font-size:14px;line-height:20px;color:var(--dsw-alias-label-primary,inherit)}.dssm-trash-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary,#909090);overflow-wrap:anywhere}.dssm-trash-source{min-width:0;background:transparent;color:var(--dsw-alias-label-tertiary,#a0a0a0)}.dssm-trash-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
@container(max-width:400px){.dssm-source-path{display:none}}@media(max-width:760px){.dssm-summary{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(max-width:720px){.dssm-title-row{flex-wrap:wrap}}@container(max-width:520px){.dssm-trash-item{grid-template-columns:minmax(0,1fr)}.dssm-skill-row{flex-wrap:wrap}.dssm-skill-actions{width:100%;margin-inline-start:0;justify-content:flex-end}.dssm-trash-actions{justify-content:flex-end}.dssm-head{flex-direction:column}.dssm-actions{width:100%;margin-left:0}.dssm-actions button{flex:1}.dssm-summary{grid-template-columns:repeat(2,minmax(0,1fr))}.dssm-stat:nth-child(2){border-right:0}.dssm-stat:nth-child(n+3){border-top:0.5px solid var(--dsw-alias-border-l1,#3a3a3a)}.dssm-filters{flex-wrap:wrap}.dssm-filters .dssm-search{flex:1 1 100%;min-width:0;order:2}.dssm-filters .dssm-filter-actions{order:3;margin-left:auto}.dssm-filters .dssm-source-filter,.dssm-filters .dssm-status-filter,.dssm-filters .dssm-project-filter,.dssm-filters .dssm-catalog-sort-filter,.dssm-filters .dssm-catalog-status-filter{flex:1 1 calc(50% - 4px)!important;min-width:0!important;max-width:100%!important;order:1}.dssm-filters .dssm-source-filter .dssm-menu-select-wrap,.dssm-filters .dssm-status-filter .dssm-menu-select-wrap,.dssm-filters .dssm-project-filter .dssm-menu-select-wrap,.dssm-filters .dssm-catalog-sort-filter .dssm-menu-select-wrap,.dssm-filters .dssm-catalog-status-filter .dssm-menu-select-wrap,.dssm-filters .dssm-source-filter span[class*="_root"],.dssm-filters .dssm-status-filter span[class*="_root"],.dssm-filters .dssm-project-filter span[class*="_root"],.dssm-filters .dssm-catalog-sort-filter span[class*="_root"],.dssm-filters .dssm-catalog-status-filter span[class*="_root"]{width:100%!important;min-width:0!important;max-width:100%!important;display:flex!important;flex:1 1 auto!important}.dssm-filters .dssm-source-filter .dssm-menu-select-trigger,.dssm-filters .dssm-status-filter .dssm-menu-select-trigger,.dssm-filters .dssm-project-filter .dssm-menu-select-trigger,.dssm-filters .dssm-catalog-sort-filter .dssm-menu-select-trigger,.dssm-filters .dssm-catalog-status-filter .dssm-menu-select-trigger{width:100%!important;min-width:0!important;max-width:100%!important;flex:1 1 auto!important}}.dssm-row-state{display:flex;align-items:center;justify-content:flex-end;gap:8px}
.dssm-icon-action{box-sizing:border-box;width:22px;min-width:22px;height:22px;padding:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary,#b9b9b9);border-color:var(--dsw-alias-border-l2,#494949);border-style:solid;border-width:0.5px}.dssm-icon-action:not(:disabled):not(.dssm-icon-danger):hover{color:var(--dsw-alias-link,#4176e6)!important;border-color:var(--dsw-alias-link,#4176e6)!important}.dssm-icon-action.dssm-icon-danger{color:var(--dsw-alias-state-error-primary,#ef7272);border-color:var(--dsw-alias-state-error-primary,#ef7272)}.dssm-btn-danger:not(:disabled){color:var(--dsw-alias-state-error-primary,#ef7272)}
.dssm-root-path-actions{display:flex;flex-wrap:wrap;gap:8px}
.dssm-repo-spinner{display:inline-flex;align-items:center;justify-content:center;animation:dssm-spin .8s linear infinite;transform-origin:center;flex:none}.dssm-icon-action .dssm-repo-spinner{margin:0}button:not(.dssm-icon-action) .dssm-repo-spinner{margin-right:6px}@keyframes dssm-spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.dssm-repo-spinner{animation:none}}
.dssm-custom-sources{display:flex;flex-direction:column;gap:8px;margin-top:12px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2)}
.dssm-custom-source-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dssm-custom-scan{display:flex;flex-direction:column;gap:6px}
.dssm-custom-candidate{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 8px;border-radius:6px;background:var(--dsw-alias-bg-layer-1)}
.dssm-custom-candidate-text{display:flex;flex-direction:column;min-width:0;flex:1}
.dssm-custom-candidate-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssm-custom-candidate-meta{font-size:12px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssm-custom-candidate-state{font-size:12px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;flex:none}
.dssm-custom-candidate button{flex:none;white-space:nowrap}
.dssm-source-custom{color:var(--dsw-alias-label-tertiary);font-size:11px;white-space:nowrap}
.dssm-modal{max-height:100%}
.dssm-modal .dssm-feedback{overflow-wrap:anywhere}
.dssm-modal .dssm-form + .dssm-feedback{margin-top:12px}
.dssm-modal.dssm-modal-wide{width:min(760px,100%)!important;max-height:100%!important}
.dssm-modal-content{flex:1;min-height:0;overflow:hidden}
.dssm-modal-content>div:last-child{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable}
.dssm-detail-head{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0}
.dssm-detail-head .dssm-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssm-detail-head button{flex:none}
.dssm-detail-body{box-sizing:border-box;width:100%;font-family:ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",Menlo,monospace!important;font-size:13px!important;line-height:20px!important;resize:vertical!important}
.dssm-skill-desc.dssm-custom-note{color:var(--dsw-alias-label-primary,#fff);font-style:normal}
.dssm-desc.dssm-desc-secondary{color:var(--dsw-alias-label-tertiary);font-size:12px;margin-top:2px}
.dssm-prov-note{display:block;margin:0 0 6px 0}
.dssm-prov-badge{flex:none;border:1px solid var(--dsw-alias-border-secondary,#e2e2e2);border-radius:999px;padding:0 6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary,#666);white-space:nowrap}
.dssm-prov-repo-link{border:0.5px solid var(--dsw-alias-border-l2,#494949);text-decoration:none}
.dssm-invocation-badge{display:inline-flex;margin-left:6px;vertical-align:middle;flex:none}
.dssm-token-badge{display:inline-flex;align-items:center;margin-left:6px;vertical-align:middle;flex:none;padding:0 6px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.12));color:var(--dsw-alias-label-tertiary,#a0a0a0);font-family:ui-monospace,SFMono-Regular,Consolas,Menlo,monospace;font-size:11px;line-height:16px;white-space:nowrap}.dssm-token-badge:focus-visible{outline:var(--dsw-focus-ring-width,1px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:2px}
.dssm-detail-tokens{display:flex;flex-direction:column;gap:4px}
.dssm-token-line{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#b9b9b9);white-space:nowrap}
.dssm-token-note{font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary,#a0a0a0)}
.dssm-token-summary{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.dssm-token-summary-badge{margin-left:0}
.dssm-token-summary-text{color:var(--dsw-alias-label-tertiary,#a0a0a0);font-size:11px;line-height:17px}
.dssm-detail-policy{display:flex;align-items:center;padding:6px 10px;border-radius:6px;background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.03));border:0.5px solid var(--dsw-alias-border-l2,rgba(255,255,255,.08));font-size:12px;line-height:18px}
.dssm-detail-policy-item{display:flex;align-items:center;gap:6px}
.dssm-detail-policy-label{color:var(--dsw-alias-label-tertiary,#8c8c8c);flex:none}
.dssm-detail-policy-val{color:var(--dsw-alias-label-secondary,#ccc)}

`;function no(r,e,m,p){var h=r(e,p);return typeof h=="string"&&h!==e?h:m}function se(r,e){if(e instanceof Error&&!e.code)return e.message;if(e&&typeof e=="object"){let y=e;if(y.code){var m=Object.assign({},y.params||{});m.action&&(m.action=no(r,"action."+m.action,String(m.action)));var p=r(y.code,m);if(typeof p=="string"&&p!==y.code){if(m.code&&y.code==="error.workspace.unavailable"){var h=io()==="zh"||!io()&&p.includes("\uFF1A");return p+(h?"\uFF08"+m.code+"\uFF09":" ("+m.code+")")}return p}if(p===y.code)return y.error!==void 0?se(r,y.error):y.code}if(y.error!==void 0)return se(r,y.error);if(y.message!==void 0)return String(y.message)}return String(e??"")}function ks(r){return r.json().catch(function(){var e=new Error("non-json response");throw e.code="error.proto.nonJson",e.params={status:r.status},e}).then(function(e){let m=e;if(!r.ok||m.ok===!1)throw m;return m.data})}function Nr(r,e){return fetch(zo("/api/michengai/dsh-skills-manager"+r),e).then(ks)}function Qa(r){return r?r.invocationPolicyValid===!1?"none":r.modelInvocable===!1&&r.userInvocable!==!1?"manual":r.modelInvocable===!1&&r.userInvocable===!1?"none":"all":"all"}function lo(r){return r.enabled!==void 0?r.enabled===!0:!!(r.invocationPolicyValid&&r.modelInvocable&&r.userInvocable&&r.managerEnabled!==!1)}function ea(r,e){return r+(Number(e)===1?".one":".other")}var Lr;function io(){var r=Lr;return(r?.getLocale?.()||r?.getSnapshot?.()||r?.snapshot)?.active}function ws(r,e){return new Date(e).toLocaleString(io()||r("format.locale"))}function ze(r,e){if(e.kind==="preset"||e.scope==="preset"){var m=e.group||(e.label||"").replace(/^预设:\s*/,""),p=m.match(/(\s+\(\d+\))$/),h=p?p[1]:"",y=h?m.slice(0,-h.length):m,N=e.presetId||(e.key?e.key.replace(/^preset-/,"").replace(/-\d+$/,""):""),b=no(r,"preset."+N,y)+h,z=r("preset.prefix",{name:b});return typeof z=="string"&&z!=="preset.prefix"?z:"\u9884\u8BBE: "+b}var H=no(r,"root."+(e.localeKey||e.kind||e.key),e.label);return e.projectName?H+" \xB7 "+e.projectName:H}function xs(r,e){var m=e&&e.imported||[],p=m.map(function(b){return b.name}),h=(e&&e.skipped||[]).map(function(b){return b.name}),y=[];m.forEach(function(b){(b.warnings||[]).forEach(function(z){y.push(se(r,z))})});var N;return p.length&&h.length?N={ok:!0,warning:!0,imported:!0,text:r("result.importPartial",{imported:p.join(", "),skipped:h.join(", ")})}:p.length?N={ok:!0,warning:!1,imported:!0,text:r("result.imported",{names:p.join(", ")})}:h.length?N={ok:!1,warning:!0,imported:!1,text:r("result.importSkipped",{names:h.join(", ")})}:N={ok:!1,warning:!1,imported:!1,text:r("result.importEmpty")},y.length&&(N.warning=!0,N.text=r("result.importWarnings",{result:N.text,warnings:y.join(r("format.warningSeparator"))})),N}function Ss(r){return String(r??"").trim().toLowerCase()}function Ko(r,e){var m=Ss(e);if(!m)return!0;var p=r.provenance,h=Qa(r),y=h==="manual"?[Ra.zh["invocation.manualOnly"],Ra.en["invocation.manualOnly"],"manual only","manual","\u624B\u52A8","\u4EC5\u624B\u52A8"]:[];return[r.name,r.declaredName,r.description,r.customNote,r.kind,r.kindLabel,r.statusLabel,r.rootKey,r.rootLabel,p?p.repo:null,p?p.category:null,p?p.path:null].concat(y).some(function(N){return String(N??"").toLowerCase().includes(m)})}function vn(r,e){var m=e&&e.rootKey!=null?e.rootKey:"";return r.filter(function(p){return(!m||p.rootKey===m)&&Ko(p,e&&e.query)})}function qo(r){return(r||[]).filter(function(e){return e.mutable||e.overridden===!0||e.custom===!0||e.exists!==!1})}function co(r){return r.shadowedBy?"shadowed":r.loadable===!1?"invalid":lo(r)?"enabled":"disabled"}function Cs(r){var e={total:r.length,enabled:0,disabled:0,shadowed:0,invalid:0};return r.forEach(function(m){e[co(m.skill)]++}),e}function Rs(r){return r.reduce(function(e,m){return co(m.skill)==="enabled"&&m.skill.invocationPolicyValid!==!1&&m.skill.effectiveModelInvocable!==!1&&m.skill.modelInvocable!==!1&&typeof m.skill.descriptionTokens=="number"?e+m.skill.descriptionTokens:e},0)}function Ns(r){return!!(r&&r.toggleable!==!1&&r.kind!=="project-dsh")}function Ls(r){return qo(r).filter(function(e){return e.scope==="project"?!1:e.mutable||e.overridden===!0||(e.skills||[]).length>0})}var ps=32<<20,oo=32<<20,ms=64<<20,fs=1e3;function so(r){return String(r&&(r._dssmPath||r.webkitRelativePath||r.name)||"").replace(/\\/g,"/")}function As(r){var e=Array.from(r||[]);if(!e.length)return null;if(e.length>fs)return{error:{code:"error.upload.tooMany",params:{limit:fs}}};var m=e.some(function(z){return so(z).includes("/")});if(m){if(!e.some(function(z){return/(^|\/)skill\.md$/i.test(so(z))}))return{error:{code:"select.folder.invalid"}};var p=e.find(function(z){return Number(z.size||0)>oo});if(p)return{error:{code:"error.upload.tooLarge",params:{limit:oo}}};var h=e.reduce(function(z,H){return z+Number(H.size||0)},0);return h>ms?{error:{code:"error.upload.tooLarge",params:{limit:ms}}}:{kind:"folder",name:so(e[0]).split("/")[0],files:e,count:e.length,size:h}}if(e.length!==1)return{error:{code:"select.file.invalid"}};var y=String(e[0].name||""),N=y.toLowerCase(),b=Number(e[0].size||0);return N==="skill.md"?b>oo?{error:{code:"error.upload.tooLarge",params:{limit:oo}}}:{kind:"skill",name:y,files:e,count:1,size:b}:N.endsWith(".zip")?b>ps?{error:{code:"error.upload.archiveTooLarge",params:{limit:ps}}}:{kind:"zip",name:y,files:e,count:1,size:b}:{error:{code:"select.file.invalid"}}}function kn(r){for(var e=new Uint8Array(r),m="",p=32768,h=0;h<e.length;h+=p)m+=String.fromCharCode(...e.subarray(h,Math.min(h+p,e.length)));return btoa(m)}function wn(r){return Promise.all(r.files.map(function(e){return e.arrayBuffer().then(function(m){return{path:so(e),data:kn(m)}})})).then(function(e){return r.kind==="zip"?{name:r.name,zip:e[0].data}:{name:r.name,entries:e}})}function Es(r,e,m){return r.isFile?new Promise(function(p,h){r.file(function(y){y._dssmPath=e+y.name,m.push(y),p()},h)}):r.isDirectory?new Promise(function(p,h){var y=r.createReader(),N=[];function b(){y.readEntries(function(z){if(!z.length){Promise.all(N.map(function(H){return Es(H,e+r.name+"/",m)})).then(function(){p()},h);return}N=N.concat(z),b()},h)}b()}):Promise.resolve()}function xn(r){var e=Array.from(r&&r.items||[]),m=e.map(function(h){return h.webkitGetAsEntry&&h.webkitGetAsEntry()}).filter(h=>!!h);if(!m.length)return Promise.resolve(Array.from(r&&r.files||[]));var p=[];return Promise.all(m.map(function(h){return Es(h,"",p)})).then(function(){return p})}function Sn(r){return Array.prototype.slice.call(r.querySelectorAll('button:not(:disabled), [href], input:not([type=hidden]):not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')||[])}function Cn(r,e){if(e.key==="Tab"){var m=Sn(r);if(m.length){var p=document.activeElement;(p===r||!r.contains(p)||(e.shiftKey?p===m[0]:p===m[m.length-1]))&&(e.preventDefault(),(e.shiftKey?m[m.length-1]:m[0]).focus())}}}function Uo(r){return o(Ue.Switch,{checked:r.on,label:r.label,disabled:r.disabled,onChange:function(){r.onClick()}})}function ee(r,e,m="primary",p){return o(Ue.Button,{variant:m==="primary"?"primary":"outline",className:m==="danger"?"dssm-btn-danger":void 0,disabled:p,onClick:e},r)}function Ze(r){return o("svg",{viewBox:"0 0 16 16",width:16,height:16,"aria-hidden":!0,focusable:"false"},o("path",{d:r,fill:"none",stroke:"currentColor",strokeWidth:1.5,strokeLinecap:"round",strokeLinejoin:"round"}))}function Rn(){return o("svg",{viewBox:"0 0 16 16",width:16,height:16,"aria-hidden":!0,focusable:"false"},[3.5,8,12.5].map(function(r){return o("circle",{key:r,cx:r,cy:8,r:1.15,fill:"none",stroke:"currentColor",strokeWidth:1.5})}))}function Rt(r,e,m,p,h){return o(Ue.Button,{variant:"outline",size:"sm",className:"dssm-icon-action"+(p?" dssm-icon-danger":""),disabled:h,"aria-label":r,title:r,icon:e,style:{width:22,minWidth:22,height:22,padding:0,display:"inline-flex",alignItems:"center",justifyContent:"center",borderRadius:"var(--dsw-radius-sm, 8px)"},onClick:m})}function Nn(r,e,m,p){return o(Ue.Button,{className:"dssm-icon-action",variant:"outline",size:"sm",disabled:p,"aria-label":r,title:r,icon:e,style:{width:22,minWidth:22,height:22,padding:0,display:"inline-flex",alignItems:"center",justifyContent:"center",borderRadius:"var(--dsw-radius-sm, 8px)"},onClick:m})}var Ln="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAhKSURBVFhHrZd5bBTXHcdR/6iav5r2zx4q2NjG9q69u/b6Wts4xkaEcCotzQUhhZJSEM1BAkmEqrQEQRCKUm4IRCRgikOgCbRFSlSaQBraSEVKQ8CAMYcMe87xZmfmzZvZ+Va/t15jw+K2Un/SVzN7zPt93vsd8964cUMG4Bsj7r/Z39//7bNnz97//xCNRWMW8zXqC03TSjnnW4QQF4UQuuMIxh3BHC4Y3RfEHee2+GjZxaXbtnPR4nxLQtNKR0EUbmzb7nJdN4O8+UNXeeP7xeQjV1ButLwiyg2N6TgiYxh21ygIXdfLPM9L0B9E3vxickjOnXJ8PlJ8tOzREtKH6yaSyWTZcAgcx9lccO66LsaSIIliEnAKckaL/BZk23kIzp3N0vnJkye/JYQ4PwSQu9PhvXQ3wNgQBRCbOzkZCuF+Tb7HUZYKIbQhAP9OR/eScAXNArbN5eAFCHLOHacoyBCATznBHaFSdRQA9HsBCOGA87yT298J5HJyItJyXm4YwHU9KYLgYgikAMAdWDaXAFQZ5LsAwIoBOI4js71gnucNO9Z0Hac/O4MDBw/jUv+ArAyyS5cH8M7+Xnmfn7UDm3NYtg3PyxGcT1cq2TEBaJZk16/fwFt79mHlqjVYsvRXWL7iBax+5TeYOfdRVNY04YmFv0AqlZYzJTt85BjqW6bio48/kQ5JhUn0X7mGC32X5Qfb5vcGKDg/1Ps+mtu6MaGsBiXlIUysimBiZQQlFWFUh5pRWduMp5c9B8uyJTTZwUNHUFkbQyDSjnUb3kQ6reCDYyewb/8hzJn3FHp6j0oA07SKA9Cyk/Uc7EVJeQ0qg1HU1sVGqBWh+jZ5DUcnS5DHFizB5f4B+dzfznyBSNMUhBs7UdfchYfmPI7qcJsEauucha/OXZAAlm3fDUBNha7nL/Qh2tSOYLgRkWgrQnUxBCPNCISbEQy35BUhxRCKtmNSoAEPzpyHC32XJMQzK19BeaBRAtTUTUZj6zREmrqwfuPvKCQ+dUvOi4SAcy4B1q57HeNLKxGqb0F1TRTlVREEahuHQFoQCBEIKYYaWomGdlTVNmH6rDwEhWPp8udRHYphctcszP7xfGzZvgeMGTIJCYDeKcMADncYJYrneb5pmnhwxlws+vkvcfxPJ9Bz8D2sfe11zJr7UwkTCDXKUARCTaiJtCAcbcfkKQ+hIdYlV6KjayY+PH4CL770a5RURPDiy69C0zRZPfnyFDInRwFYNmeuJ8vLv3UrjmAoih0735LLSaVHDyiKgoOHDqN72mxMCtQhVB+ToaDrzl1v46+fnsaMOY+gIhCVIKEGyo8Y3nhzmxyH27zQKWVNjAIwLc6E68HL5fyr166jJtyA1S+vke9C27ZlPyAQsqtXr+PJp55GRXWdXIlItB2PzV+E0599jr6+S2hspbi3oq7xAYQbOvD+0Q/zAJwXyjv/VhQjAAzTZpzaqOP6yVQaLa0PYPqMudB1hpznSXISDUKmKCqeeHIxKqoiiDS0oaomivUb35C/vbp2A0oqQqhv7kRH90z0XcwnJj0/EoDybhiAGRazuYusafumxbFg4WKUTKzERx//RT5MnazQoAoQ/VcG0DFlunROeUGhWLhoKbqmzZaJSmW64tlVcuVGdteiABozmWkLqHpW/rh9x2587wcTsPBnS6hnyxDQi4R6fT6Z8k3n6B+OYVJ1BLWRFlTXNqC0olb2jfqmDjS0dOKTT0/L/9HzYwKoepZlrTyAZQtcGbiGjs5uTCitwNZtu+Qg5lC36++/goGr1+R3ZKtWr0FpeVCWbDDcJENCML9dt1G24MLSjwmQUQ3GTAeKnvUVLQvXA/Yf+D3KyqsQCIaxZ+8+WUJk7x0+imhTG955t0euhqKqeHje4xhfWoVIfQyVwXosXf7s8IvsvwJIKozpBkdGzfqKbhIIKCTrN2xCaVklyiqqsfKFl/Dlv77Gmb9/Icv0RyWTsGzFc0gmU0in01i8ZBkqqyOoCtZh3qMLsL/nEOLxhIQcCXEXwMmzZ++PpxlTmI2UwvyMlgVJ1U0YJsfW7btRF23C9384HsHaCOoamlETjiIUacTEigA6u6dL0LWvbcCSpSvwk0fmo61jKmLt3Tj+xz//5xyQACmmZzQLyQzz04qBtJoXhcNyPJz+/B9Y8czzaI61oyoQQvmkACoqg6gNR1EXbUb3tJnY+/a79IaDpumgZkahGem4CEB+Q0IAt5K6llRNxFO6n8wwJDMGCiAphcG0XbAsx5dfXcDhIx9g5+692LFrDw709MoGpKpyQ5WvFJc6py91p/ORAK7r5rdktDGMZ4zzac3CzaSWu5XSkUgTRF4pxZBXgjFMAccFPB+0z5dX4fmwbAdG1qLtltwjkmgnJEZs40YAyJ7vukObUrJ4hm22BDAYV8XNpEYgiKfZbRCFViK/GqS0wpBRGRTVgMpMMMOCkbWRtWxYFm2/aLNKvYN6iIAr94rDAHK3Q0eB4XPBucs3ylKqmVANB4MJVQwmtdzNhObfTGp+PKn78bTuJ9KMwuOnFMNPq4afUQ0qWZ96h6abvm6YPjMs38haPnXUrGX7lsV92+byUMIdJ+fQkuRnn6DDkHReOB5dvDI4NZ7SM7YLZHTbTyhZkJJSJtKqCUpURbeg6jY0wwaVrp7lMLIODMsBNTMqX4u7oNbOhQdHeBBuDrlc/mgmhMhomjZ1pO/hm3+eO1d2bTC9dTCuXByMq2y0NHYzSdJZPK2zRFpn1D/SCmPUyBSNlGWanmXU2nWSYTKWtZghZV7Sjey2G5dvyJnf84RMtmnTpvt6T5z47vFTp74zlk79D9rU23tfMV//Btfumph3iobTAAAAAElFTkSuQmCC",An="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAf9SURBVFhHrVdrUJTXGd7RVNgb4BUvqKg1qTUx1WobTczFmmj8007bmU4nPzrtjG3TSWc6bWf6h/udZW9cNYpREYGxYpJJrWljEzKt2XO+2wJyUURAEASBXdjL9+0uuzyd8wErC5lJL7wzz+zZc973fd73Oec7365GM8+SbtVuTXDU2xJIQ2cCqZcTSAOWBmqujgRHg3WlcGXLfM6oGWjdr42kLmAk9VgKbBEasUv6cNG8kdQrBlL/yxhyI6n7hZHUYamwVWjEJ+4hSL5x/OhO06J1BgO5/CuVPNFRn2oktQEjuYylgnWwHW1+NzrkCbTLbpzouLnIx0guK2zLNQZHrc1AarFU2N/ykUraKU/grjyJe8okWvwuPOv8YJGvgdRaNHpS02kgl7BUsA21RYnvKx70Brx4EPDiumsAiZSRPvHVO2raNXpyUdaTGiwFUsUravfdigc9s+T9QR8eBv0YCsp4p8cRG+Oo8bMCsFT4Ux8fJX4Q8GEg6MNg0I9HIRkjIUWd2+W8GhOj0ZMLWAok0osQfKPoC3gXEMsYDSkYnwrAPRXE1bFerKRMgZk4jY6cx/+DVLEBv+t1oGlyaFZuH4aCfgyHZDwOKRibUuCaCmAiHIQnHII3HEK77MKbHR+r8RodeQ//C55vvoqzI53oVibVQ8a6/ipif2QKSiSM4HQEoekIPnYPQKMl1fhvsEG4BPNgSwzxjNz+BXLPkHfIbvQGPJBniaemI4hgGnOm0ZKz+E9xouM6eO9j9AU86A96o3IvJHb6RvFW102s4y9EY9n4tz3/UgufbxotOQOGBFqNdfx5dbwQOnIGv++7pXYyn3g45MfjkByV+64ygZPdTTBSptbiPAzJ/AX83d3/pICd0mX8xdWHFv8YbvvH1QPyT88Qrox1wzbUgj/2fYFTw22zcnsxGPRF5Z4jZuP8hwLW8uegJae/Egn0DFr9YzMFHLrdqH5pk8fRIbtwR3bjnjKB+8qk2vGDgGcR8Yzciip3w1gXdjlroSOno9CTU9DTLwE5FfU5fLsR4elpaJK4sxB9j1XiLmUC3coEegKTC/bZFyM3I6beYRxr/wBaNWkVdLQKelIFPa2CgVTCwD4XglSqPsyXxVQ+aoUmjlSh/FGL2nUssXcRMTtkzOc3PZ/BSFknldDRSugpI6yEkVYggVYgkZYjRXgXb3X9FdvFaiSpczPzbJ35spiNYjU0K0gljnd+iN4Ae6wWyj2v63AA1SNt2MhXI55UQksroKMV0NMKGNXE5UiiZVhJy7GKK4PDM6ju8X3FjRS+EqtpqTrPfJgvi9GTClZAhZrw5kT/lxKzQ9Yf8OBYx/uIdzDfCmjVYJakDAlq0lKspnaspXYkc3as5+wYDHqiJ900cAvr+Zk15rOKK0USKVXjNStIORi+f+ejqNyjqtwzXbMCjnVcQxwpRzwph46UQU/LYFSTsGQsqQ3rORs2cVakcFZs4SzIevBptAAlMoWDLWewmbNgI2dFMmfDGmpDErVD8zVSCoYVpBSfTz6MEk+Gg+r1WTXcrK7FkVJoiR06YoeBsyORWrGKs2ItZ8EGzoLNXAm28iXYwRdjp1CM3WIJuuXRaBEXRwTsEIpVn028GcnUgtXUygqwYw5HO65iIhyAJxyM3tv7Wi8hjtgRT23QERsM1IpEasFPu97HuREnDt8+hy28CTv4IjwjFGE3X4g9QgH2CgV4u6sueunWjFDsFgrxNF+EVN6EFM6EdZwZmqeIDfPBDqEcmUIgElaLWUGsiCNWxFMrdNQKI7Vgu1SpvkyY9QZc2CWU4BtCAZ4T87FPzMcBKQ8HxVwcknLwh+46lPTfwGFnobq2WyzATr4QW/libOBMrAAr5qM/6FGTs0uiW3FjhcOKOGqBllig5yxIJGZs5u2qSnNmfvgp9gh52C/m4qCUg8NSNl6VsnCEwZmljtncC2IO9oq52CUUYAdfiBSumBVglp8iFsyBPTZzbyumhJZaEU/M0BEzjLQESZwJazkT8gY+ixbgCwfxRosVB6VsvKySZuINKQPHnBk41pyhjtncYWcWDkjZeE7Iw04uH1kPPglplpOSzuXEDIbN0mn4IqFoYmb7W2sQR83Q0hIYONNsAUXYxpvQF3BF/WwDf8OLEus2E69L6TjuTMcJZxrebJ4ZH3Vm4BUpE9+RsrBXzId9sAn3lfGAZrnDZF1OSsBgGqIx5MwaxjoRR0ugo8UwUhNW0iKs45h8+fhZVx3Cs+/4k13v4SUpA685M/C6Mw3HnWk40TwDNj7qTMcrUgbe7jqPu/KwmvuG646k0Xxh2bSMFMvLiAnXxu8u5Fe3Y9/t84inxdDTIiTSIqzhCrCBL8BWPg8vt9pxpNWOvWI2vitmqkW8KqXhNWcaviel4YgzXR3/pM2Cf7jbonnZ3WAe+fyQ+u9omaPo58tIMaqGpRjyObvh7kY8KYKOK0ICLcQqmo9kPh8pfB62CTl4RsjGswKTNgsHxEy8IGXgRTEdL0npONqci/OPmhCYt7XsgF98LFyK+X+4zFF08gdd154c7QX2w7t/hpYrhIEWIokWYA2Xh/V8LjbzudjO5+BpIRvfFLOwh8/Et8QMfFvMRHpvI0ZCsb+ARkPeadPDpvIY8jlLdNpSr453cvcUV4A9AfNtKORFqlQGLS2AgeYjieZhNZeLZC4Hm/gcbOFzsE3IxteFTPy48wyc3ie/epRICL3KWPC6q118p6fx+fmc/wYNNEiugm3b7wAAAABJRU5ErkJggg==",En="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAflSURBVFhH7Vd7UFNXGicPwiMSWsiCiCwiLM+UQkEeIYhS5JkQEoJJQCCIdKW7uLCjYot1akFueAZ5BJUBpLxBQKpjrUWrLq517bYznXG1aylV3gjyUJRX8u2cG0IRYXHc7R87s7/JnXPPd07O7zu/833nnKuh8X/8L4FAIBBVBV4usaOfBgG9Epe1/WpAXuClinhZ28u2/wrc4iR5ESfk3Ua2Nh6oTiQSSaikkInkpvdY5259EHjHzcLQDW8jEIhEogaRTCKQl4/zSsB1JpHIhAUSPWNj87jWZth76SIEHD3SgWxkEomCSh9rI58ZeRRAeSwUCF3kyKalSdR+YbgVlFoVL60xkYjPIjjzWOfuthaIrq+d1d9oaq1uPxhgnzZVLIYnRSIQuv5WrLY7bta12xNkFLs4zqssjZpcW1+fbhMYEK+po0NVt9mFBL8f/9lZQI+zcOfHantL4taLz0oioT+HP21nomeDbO62696ePOs+Cbd94FTKZlwVIkFjjQBdCCwShaLFyZbeTuy4BLzCgnuGlpZOyK5Lp2+IrKl6EtfWAvxC2T+RqvraZL27n4QOIgX+9qH/PdTPyZLKmGr3nJq74AnwlRd8Xci4oRp+DQXUs6fS6aaSM00Q29wIqJQ0N4E9OyQJtbH2JVXjKrQ2g749g+myXpcxdlwIs3IxHOM65pkbUTY8afKanj/HBLjkBV1Vzl10GvkN9F8S8RVSVO3Eegd7prC8bGj32TbYVVszl3DhPDAT95Zt8maFRzc1wJ72Vngr4ffFiZ5mcdPySBjJCwcp3yHrnoz58/yZ7aD4zBsG61yHzI0pG9F4miSCJirXXAakEYlExDvr0PTe9P8o7WLC+XbYVfPpXHx7G0ScOtEjOl0xGdNYB+zSE32tB9m3JvP48BDjzg7L2IqxUwEwU+cHj6u9nlqZaFssHVubokrJVZditVRh8PmpkpYmiGmsh9iGWoipq4ao6ipFdHUl3JFFwzAWquzLCoM+aahypDAE7udv7bcw0sJn7s2geX4gMj14Jdu+Y7jZdTDY7Y0AZCcRCXh6L0JNrkMhUdw3G7jYmdBszQyoZgZULQPUc6MjgxUmL/5J0NAI/No6RVB9MySVFykHsVBFnxSRc5W9GFc5ks+BUglDXiCxLuouc++FCyyAqyyADibANz7wl3yHays6oN7DT+5yr5qRo5QKn3mA8Z78kB766PuPOb1Xk1idVw5z/9FR8kdoL/qT8lN5qvK6bI9yGOMAcqBfysWfvizO/OTJYICWQJht2Qaz7SyAyyyAL5kw0rxlJIVvsg/nI74cC7gC3x4Ovg+nYmCyUIRvLKicOC6EySIxTMgEMJ7FgXEpGyawEBhZTi7lKvH3HLaivyBgZrzcD7pLPR5kRJsdcbLStl8kWikG1ArssFvvXxfvdbb9fZ+Oa/v9vvvucFD3/fTQ0YFs/twDLOx5TxZvri87HHqz+dCXxYN+3IFfnj5pmLJfyoOezLD5Hixs/sdPOGMXk3xvlojdKlP8bFOZloaeuBMrxdtKnlEpJB06lWJI0yZT4zzNYx5mcib7ETlOpJq9KgZwB5T9WVzoxbiKcZkApkuEMF6wE1dyqkQMU8WR8LRYBCwrujca+6U4UBvRgxQhL6QjQtJ2q5TuDM5TRP4IYyuHFuRHsqP3ASxU2YuFKQZyONAv8392fKdjcV64c+k3H/rf78vmTU8UCuFpcSSg+HLbZICfmCs6gLBUHocNNLvLKb5fPy8SwlCuACalbLieF6esKDqgHMQ4OHn18WTFD3liGJaG4tI/LgmCewWeP7/rqI/P1IKuuynkLRPOETbjWBzTYs9yjhewtCH5XZv9w7nhisf5EfC4QAi9RwPHTmKJPezaBigqSVOMZwbBQCZHkVhZDAcyku+OZgRO9+eEI2Xmp2t3AHy5DbLizbEXGdaAWpb8iHeKlCd3wUB2uPK5PBK+SPS6uo3lFMmtqBzn1dTCBdlexURmENzFBHNJ9WWwNTX5/H5fqwMzJSLowXizg3mhiqlW5jzc8IZOGeO6qSHFGI1LIRPxO8SqIBFV22VFrEctVEpgMFcwf9DfLg0lrl8mdnt3cwNEVlfB3/NiYCIzSHkzXwL7agogvSJtSmudNvV0jFvDtFwMDzPDZ0dLQ+DZebdZuOoFg02uA5tNtMzR2P/2PFBngpGe1m8OBdp/9I65gSuqeyTEyxPaW0BUXweSrCPfd6Wzx8ayuHA5N2okp/rQzFfn/gBMV9Mg1Pfbw0FdKOh6McHcWOWOebjmCdDJAnfbdS6ofc1TcXk6WrGYEeg6hs6BoMKinwJdLQWjOTwYzxfAMZFTblN5xIORKwLA3rOWof4MU5rDYC5/7lF+BIzmR8CZQ/YNHE993LmVdsAVgachQYNE1iRr7iw7MSRpaYb4tjNAtbHfEuNsIn5eGgXjBQLY+js6qzHD+XPo3A43ZOjiofKd52zKmy4Rwc3UHXdIC5yrpt2qWLghOYuF6eg0dBFFZKB6cZR75bQ8CoZy+XM0CoWaEWd6FP7qBVPntjyzWK9lpv67gwnNXl9Hk4be1feB14auwZvGau2SfK2ToTwGLv/Z9xaqsxz0POC6J3SdfvtHw19uP4uz/Y8/VtS3JPXHCIK7hcEWY5qWkbruZKnLoNPIBqp+qnVAxMvj6bWxlHwplnyWLdZf7PErAUm8lAyl1uuQ/wtXmaOWiiPiDAAAAABJRU5ErkJggg==",Pn="M23.376 14.458v-4.056c0-2.304-1.003-4.154-2.748-5.075L11.612.574l-.046.086-.045.086c1.68.886 2.644 2.673 2.644 4.902v4.056a7.928 7.928 0 01-.014.454l-.005.061c-.005.081-.01.164-.018.245a4.897 4.897 0 01-.011.1l-.01.076c-.008.068-.015.135-.025.203l-.018.113-.01.058a9.99 9.99 0 01-.098.513l-.007.03a7.209 7.209 0 01-.074.294l-.024.086c-.027.099-.056.197-.087.296l-.027.085a9.592 9.592 0 01-.111.323l-.033.085-.018.046c-.032.082-.064.166-.098.248-.019.048-.04.096-.061.145l-.007.017a6 6 0 01-.084.187c-.024.056-.05.11-.077.165-.03.061-.058.122-.089.182a9.423 9.423 0 01-.176.332c-.03.056-.062.111-.094.167-.031.053-.062.108-.095.16-.033.055-.066.11-.101.164-.033.053-.065.104-.1.155-.034.055-.07.107-.111.169l-.099.144a15.193 15.193 0 01-.34.457c-.04.05-.08.102-.121.151l-.107.128-.007.008a6.987 6.987 0 01-.262.298l-.149.16-.116.12a9.562 9.562 0 01-.204.198l-.03.03-.072.069a9.05 9.05 0 01-.263.235l-.025.022-.029.026-.042.035a11.7 11.7 0 01-.22.18l-.07.055-.018.013a8.904 8.904 0 01-.194.146c-.029.02-.057.042-.086.063a7.7 7.7 0 01-.22.152l-.057.04a8.865 8.865 0 01-.293.185l-.062.037a10.424 10.424 0 01-.307.173l-.037.02-.196.103-.108.052-.012.006a6.196 6.196 0 01-.315.143c-.065.028-.13.054-.196.08l-.035.014-.086.034c-.07.026-.143.05-.215.075l-.039.014-.064.023a8.056 8.056 0 01-.323.097l-.63.173a7.285 7.285 0 01-.33.08l-.07.015c-.053.012-.104.023-.157.032l-.065.011-.085.015a2.332 2.332 0 01-.194.027l-.085.01a4.715 4.715 0 01-.16.018l-.034.003a4.861 4.861 0 01-.246.016h-.033a2.714 2.714 0 01-.155.005h-.106a3.384 3.384 0 01-.225-.007H4.86l-.15-.012-.066-.006a5.586 5.586 0 01-.187-.02l-.04-.005a5.14 5.14 0 01-.219-.035l-.054-.01a6.943 6.943 0 01-.347-.082l-.03-.008-.038-.01a5.034 5.034 0 01-.269-.086l-.063-.023a4.216 4.216 0 01-.188-.073l-.071-.031-.016-.007a4.959 4.959 0 01-.16-.074l-.026-.013a.164.164 0 00-.014-.007l-.671-.351.486.486h.016l8.995 4.742.093.048.03.014.02.01c.056.026.111.052.169.076l.016.008.073.032.195.076.022.008a.718.718 0 01.03.012l.014.004a4.693 4.693 0 00.323.1l.027.007c.073.02.147.038.22.055l.018.004.027.006.066.013.088.016c.075.014.15.026.226.038l.042.004c.064.009.128.016.193.022l.126.012.06.003.05.002.098.005c.046.002.094.002.14.003h.12c.05 0 .1-.002.161-.005h.033l.07-.004a6.17 6.17 0 00.184-.014l.033-.003a.753.753 0 00.058-.005l.108-.012.081-.01.08-.01.129-.021.082-.014.071-.012c.054-.01.107-.021.16-.033l.066-.013.059-.013c.096-.022.192-.046.287-.073l.63-.172a7.354 7.354 0 00.397-.122l.04-.015c.075-.025.149-.051.222-.078.032-.011.062-.024.093-.037l.03-.012c.067-.027.135-.054.2-.082l.128-.056.195-.09.021-.01.102-.05c.068-.034.135-.069.202-.105l.037-.02.073-.038c.08-.044.16-.092.24-.139l.026-.015a8.086 8.086 0 00.322-.2l.065-.045 1.98.902a1.748 1.748 0 002.472-1.59v-7.33l.004.004z",Tn="M11.617.576a3.904 3.904 0 00-.093-.047c-.016-.009-.033-.016-.05-.024a5.854 5.854 0 00-.166-.077l-.09-.04a4.094 4.094 0 00-.194-.074c-.017-.006-.035-.015-.053-.02l-.013-.005a5.18 5.18 0 00-.277-.088l-.07-.019a4.034 4.034 0 00-.219-.053c-.015-.003-.03-.008-.044-.012L10.253.1l-.057-.011a5.177 5.177 0 00-.225-.036L9.928.047a5.972 5.972 0 00-.191-.022L9.669.02a1.33 1.33 0 00-.058-.005L9.515.009a4.058 4.058 0 00-.111-.005C9.354 0 9.304 0 9.254 0h-.109c-.052 0-.106.004-.16.004L8.884.01A5.32 5.32 0 008.7.022l-.083.006h-.008c-.05.005-.1.013-.15.019l-.12.014c-.056.008-.112.018-.169.028-.037.006-.074.011-.11.018a7.054 7.054 0 00-.572.133l-.63.172c-.111.031-.22.064-.33.1-.037.011-.072.025-.108.037a12.91 12.91 0 00-.345.126c-.067.027-.133.054-.2.083l-.128.055a11.916 11.916 0 00-.318.15 7.376 7.376 0 00-.311.163c-.082.045-.16.092-.24.14a9.424 9.424 0 00-.35.218l-.016.01-.06.04a9.242 9.242 0 00-.51.37 12.54 12.54 0 00-.315.254l-.043.034-.01.007-.045.041c-.09.078-.18.158-.268.24l-.106.101c-.07.067-.139.135-.207.204l-.056.054-.063.067-.153.164-.12.133-.148.17c-.024.03-.049.057-.073.086l-.043.053a5.96 5.96 0 00-.123.155l-.118.151c-.04.053-.08.106-.118.16l-.075.101-.038.056-.107.155-.11.164a9.91 9.91 0 00-.168.265c-.012.02-.023.043-.037.063a12.43 12.43 0 00-.192.335l-.09.168c-.019.034-.04.07-.057.105-.011.022-.02.043-.032.065l-.092.188-.08.167a19.15 19.15 0 00-.083.192c-.017.038-.035.076-.05.115-.008.016-.014.034-.021.051-.035.083-.067.167-.1.253l-.051.134c-.04.11-.077.22-.113.33l-.02.057c0 .002 0 .005-.002.007l-.008.026c-.032.1-.06.2-.09.301l-.023.089c-.027.1-.052.2-.075.301l-.007.03a7.63 7.63 0 00-.057.267l-.008.048c-.015.074-.026.148-.038.223L.082 8.4c-.011.078-.02.156-.029.234-.006.051-.013.103-.017.154a6.57 6.57 0 00-.02.26c-.003.044-.007.086-.009.13-.004.128-.007.257-.007.386v4.056c0 1.478.42 2.741 1.138 3.692A4.75 4.75 0 002.73 18.67l9.015 4.753c-1.656-.874-2.728-2.685-2.73-5.051v-4.056c0-.13.004-.26.01-.39.002-.043.006-.085.01-.128.005-.088.01-.174.019-.261l.017-.155c.01-.077.018-.155.029-.234l.026-.164c.013-.074.025-.15.039-.223.02-.105.04-.21.064-.313l.008-.031c.023-.1.048-.201.075-.301l.023-.088c.028-.1.058-.202.09-.302l.008-.025.021-.063c.036-.11.073-.22.113-.33l.052-.134c.031-.085.065-.169.1-.253.022-.056.047-.111.07-.166a13.856 13.856 0 01.164-.358c.03-.063.06-.126.092-.188l.088-.172a9.22 9.22 0 01.187-.338l.096-.164c.034-.057.069-.112.104-.168l.1-.159a10.49 10.49 0 01.567-.786l.123-.155.116-.139c.05-.057.098-.115.148-.171a14.092 14.092 0 01.272-.297 9.706 9.706 0 01.432-.425c.088-.083.177-.163.268-.241l.054-.048a10.08 10.08 0 01.553-.435l.092-.068c.075-.053.15-.105.226-.156.019-.013.038-.028.06-.04a9.18 9.18 0 01.362-.227c.08-.047.16-.094.241-.139l.11-.058a7.643 7.643 0 01.521-.256l.126-.056a7.509 7.509 0 01.546-.208l.107-.037c.11-.036.22-.069.33-.1l.63-.172c.095-.026.191-.05.287-.072l.097-.02c.062-.014.125-.029.187-.04l.114-.018c.055-.01.11-.02.166-.028.04-.006.08-.01.12-.014.053-.007.105-.014.157-.019l.083-.006c.061-.005.123-.01.184-.013.034-.003.067-.003.101-.004l.16-.006h.11a3.187 3.187 0 01.261.008l.153.01.067.007c.064.006.128.013.192.022l.043.005a5.232 5.232 0 01.281.047l.141.03c.073.016.146.035.218.053l.07.019c.094.026.187.055.278.087l.067.025a4.326 4.326 0 01.449.19l.143.072L11.617.576z",In="M6.13671 5.82399V4.30398C6.13671 4.17596 6.18431 4.07991 6.29527 4.01598L9.32406 2.256C9.73637 2.01602 10.228 1.90406 10.7353 1.90406C12.6382 1.90406 13.8434 3.3921 13.8434 4.97604C13.8434 5.088 13.8434 5.21602 13.8274 5.34404L10.6877 3.488C10.4975 3.37605 10.3071 3.37605 10.1168 3.488L6.13671 5.82399ZM13.209 11.7441V8.11195C13.209 7.88789 13.1138 7.72791 12.9236 7.61594L8.94344 5.27995L10.2437 4.5279C10.3547 4.46397 10.4499 4.46397 10.5609 4.5279L13.5896 6.28789C14.4619 6.79996 15.0484 7.88789 15.0484 8.94385C15.0484 10.1598 14.335 11.28 13.209 11.7441ZM5.20114 8.54404L3.90086 7.77608C3.78989 7.71215 3.7423 7.6161 3.7423 7.48808V3.96811C3.7423 2.25615 5.04259 0.960061 6.80278 0.960061C7.46883 0.960061 8.08714 1.18413 8.61056 1.58409L5.48672 3.40816C5.29649 3.52012 5.20129 3.68011 5.20129 3.90418L5.20114 8.54404ZM7.99999 10.176L6.13671 9.12005V6.8801L7.99999 5.82414L9.8631 6.8801V9.12005L7.99999 10.176ZM9.19719 15.0401C8.53113 15.0401 7.91282 14.816 7.3894 14.4161L10.5132 12.5919C10.7034 12.48 10.7987 12.3201 10.7987 12.096V7.45596L12.1149 8.22392C12.2258 8.28785 12.2734 8.3839 12.2734 8.51192V12.0319C12.2734 13.7438 10.9572 15.0401 9.19719 15.0401ZM5.43898 11.4721L2.41018 9.71211C1.53796 9.20003 0.95134 8.11211 0.95134 7.05615C0.95134 5.82414 1.68077 4.72016 2.80657 4.25611V7.9041C2.80657 8.12817 2.90177 8.28815 3.092 8.40012L7.05637 10.72L5.75609 11.4721C5.64513 11.5361 5.54993 11.5361 5.43898 11.4721ZM5.26465 14.0961C3.47278 14.0961 2.15658 12.736 2.15658 11.056C2.15658 10.928 2.17249 10.8 2.18826 10.672L5.3121 12.4961C5.50234 12.608 5.69273 12.608 5.88297 12.4961L9.8631 10.1762V11.6962C9.8631 11.8242 9.8155 11.9202 9.70454 11.9841L6.67574 13.7441C6.26344 13.9841 5.77199 14.0961 5.26465 14.0961ZM9.19719 16C11.1159 16 12.7174 14.624 13.0823 12.8C14.8582 12.3359 16 10.6559 16 8.944C16 7.82396 15.5243 6.73603 14.668 5.95201C14.7473 5.61598 14.7949 5.27995 14.7949 4.94407C14.7949 2.65612 12.9554 0.944002 10.8305 0.944002C10.4025 0.944002 9.99013 1.00794 9.57782 1.15201C8.86416 0.447988 7.88099 0 6.80278 0C4.88403 0 3.28254 1.37593 2.91768 3.19999C1.14173 3.66404 0 5.34404 0 7.056C0 8.17604 0.475669 9.26397 1.33197 10.048C1.25269 10.384 1.20509 10.72 1.20509 11.0559C1.20509 13.3438 3.04456 15.0559 5.16946 15.0559C5.59753 15.0559 6.00984 14.9921 6.42215 14.848C7.13565 15.552 8.11882 16 9.19719 16Z",Mn="M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z",zn="M23.78 5.004h-.228a2.187 2.187 0 00-2.18 2.196v4.912c0 .98-.804 1.775-1.76 1.775a1.818 1.818 0 01-1.472-.773L13.168 5.95a2.197 2.197 0 00-1.81-.95c-1.134 0-2.154.972-2.154 2.173v4.94c0 .98-.797 1.775-1.76 1.775-.57 0-1.136-.289-1.472-.773L.408 5.098C.282 4.918 0 5.007 0 5.228v4.284c0 .216.066.426.188.604l5.475 7.889c.324.466.8.812 1.351.938 1.377.316 2.645-.754 2.645-2.117V11.89c0-.98.787-1.775 1.76-1.775h.002c.586 0 1.135.288 1.472.773l4.972 7.163a2.15 2.15 0 001.81.95c1.158 0 2.151-.973 2.151-2.173v-4.939c0-.98.787-1.775 1.76-1.775h.194c.122 0 .22-.1.22-.222V5.225a.221.221 0 00-.22-.222z",jn="M24 20.541H3.428v-3.426H0V3.4h24V20.54zM3.428 17.115h17.144V6.827H3.428v10.288zm8.573-5.196l-2.425 2.424-2.424-2.424 2.424-2.424 2.425 2.424zm6.857-.001l-2.424 2.423-2.425-2.423 2.425-2.425 2.424 2.425z",Bn="M20.113 5.5l-.442 1.557a.157.157 0 01-.196.106l-7.414-2.157a.16.16 0 00-.143.028l-7.342 5.74a.159.159 0 01-.074.032l-4.37.656a.154.154 0 00-.132.162l.02.245c.005.078.071.14.152.141l5.074.128.058.002 3.75-1.953a.16.16 0 01.164.01l2.657 1.847a.152.152 0 01.066.125l-.023 2.45c0 .032.01.063.028.089l3.737 5.227c.03.04.077.065.129.065h1.182a.153.153 0 00.14-.224l-2.664-4.919a.15.15 0 01.005-.152l1.389-2.169a.156.156 0 01.062-.055l4.965-2.456a.16.16 0 01.158.01l1.418.921a.16.16 0 00.087.026h1.289c.125 0 .2-.136.13-.237l-3.578-5.29c-.074-.109-.246-.082-.282.044z",Hn="M18.777 1.647c.28-.02.536.114.972.51 1.018.926 2.437 2.828 3.318 4.452l.34.631.482.24.11.06v3.638a5.206 5.206 0 00-5.32-1.23c-.491.166-1.021.471-2.08 1.082l-6.09 3.516c-1.057.61-1.586.916-1.975 1.259a5.208 5.208 0 00-1.493 5.572c.165.49.471 1.02 1.082 2.08l.315.543h-3.26c-.685 0-1.34-.135-1.939-.377-.169-.956-.009-1.789.469-2.335.158-.18.164-.189.13-.493a11.846 11.846 0 01-.057-1.711l.02-.444-.667-1.18C2.1 15.622 1.445 14.078 1.192 12.9c-.133-.647-.125-.934.04-1.146.1-.128.427-.261.822-.334.994-.175 3.162-.017 5.575.41l.25.043.551-.487c.915-.81 1.522-1.264 2.641-1.962 1.167-.73 2.484-1.331 3.967-1.807l.476-.152.261-.688c.937-2.471 1.896-4.293 2.58-4.9.235-.21.25-.22.422-.23z",Dn="M12.139 18.2a1.203 1.203 0 011.642.44l1.296 2.243a1.204 1.204 0 01-2.083 1.203l-1.296-2.243a1.203 1.203 0 01.44-1.644zM18.629 14.452a1.203 1.203 0 011.642.44l1.295 2.244a1.203 1.203 0 11-2.083 1.203l-1.295-2.243a1.203 1.203 0 01.44-1.644z",On="M16.877 1.912c.58-.27 1.14-.323 1.616-.037a.317.317 0 01-.326.542c-.227-.136-.547-.153-1.022.068-.352.165-.765.45-1.234.866 2.683 1.17 4.4 3.5 5.148 5.921a6.421 6.421 0 00-.704.184c-.578.016-1.174.204-1.502.735-.338.55-.268 1.276.072 2.069l.005.012.007.014c.523 1.045 1.318 1.91 2.2 2.284-.912 3.274-3.44 6.144-5.972 6.988v2.109h-2.11v-2.11c-1.043.417-2.086.01-2.11 0v2.11h-2.11v-2.11c-2.531-.843-5.061-3.713-5.973-6.987.882-.373 1.678-1.238 2.2-2.284l.007-.014.006-.012c.34-.793.41-1.518.071-2.069-.327-.531-.923-.719-1.503-.735a6.409 6.409 0 00-.704-.183c.749-2.421 2.466-4.751 5.149-5.922-.47-.416-.88-.701-1.234-.866-.474-.221-.794-.204-1.021-.068a.318.318 0 01-.435-.109.317.317 0 01.109-.433c.476-.286 1.036-.233 1.615.037.49.229 1.031.628 1.621 1.182A9.924 9.924 0 0112 2.568c1.199 0 2.284.19 3.256.526.59-.554 1.13-.953 1.62-1.182zM8.835 6.577a1.266 1.266 0 100 2.532 1.266 1.266 0 000-2.532zm6.33 0a1.267 1.267 0 100 2.533 1.267 1.267 0 000-2.533z",Vn="M.395 13.118c-.966-1.932-.163-3.863 2.41-3.365v-.001l.05.01c.084.018.17.038.26.06.033.009.067.017.1.027.084.022.168.048.255.076l.09.027c.528 0 .95.158 1.16.501.212.343.212.87-.105 1.61-.085.17-.178.333-.276.489l-.01.017a4.967 4.967 0 01-.62.791l-.019.02c-1.092 1.117-2.496 1.336-3.295-.262z",Un="M21.193 9.753c2.574-.5 3.378 1.433 2.411 3.365-.58 1.159-1.476 1.361-2.342.96l-.011-.005a2.419 2.419 0 01-.114-.056l-.019-.01a2.751 2.751 0 01-.115-.067l-.023-.014c-.035-.022-.071-.044-.106-.068l-.05-.035c-.55-.388-1.062-1.007-1.44-1.76-.276-.647-.311-1.132-.174-1.472.176-.439.636-.639 1.23-.639.032-.011.066-.02.099-.03.08-.026.16-.05.238-.072l.117-.03a5.502 5.502 0 01.3-.067z";function Fn(r){var e=String(r||"").toLowerCase();return e.startsWith("custom:")||e.startsWith("project-custom:")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"#10b981",d:"M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h2a5 5 0 0 1 5 5v1a3 3 0 0 1 1 2.23V17a3 3 0 0 1-3 3h-1.1A6 6 0 0 1 12 22a6 6 0 0 1-4.9-2H6a3 3 0 0 1-3-3v-1.77A3 3 0 0 1 4 13v-1a5 5 0 0 1 5-5h2V5.73A2 2 0 0 1 10 4a2 2 0 0 1 2-2zm-3 10a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm6 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm-6 5a4 4 0 0 0 6 0H9z"})):e==="preset"||e.startsWith("preset-")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"currentColor",d:"M12 2a2 2 0 0 1 2 2v1.05A7.002 7.002 0 0 1 20 12v1a3 3 0 0 1-3 3h-1v2a3 3 0 0 1-3 3h-2a3 3 0 0 1-3-3v-2H7a3 3 0 0 1-3-3v-1a7.002 7.002 0 0 1 6-6.95V4a2 2 0 0 1 2-2zm-3 8a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm6 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z"})):e.includes("dsh")?o("img",{src:Ln,width:16,height:16,alt:"DSH",style:{width:16,height:16,objectFit:"contain",borderRadius:3,display:"block"}}):e.includes("workbuddy")?o("img",{src:An,width:16,height:16,alt:"WorkBuddy",style:{width:16,height:16,objectFit:"contain",borderRadius:3,display:"block"}}):e.includes("ccswitch")||e.includes("cc-switch")?o("img",{src:En,width:16,height:16,alt:"CC Switch",style:{width:16,height:16,objectFit:"contain",borderRadius:3,display:"block"}}):e.includes("qoder")||e.includes("lingma")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"#2ADB5C",d:Pn}),o("path",{fill:"#ffffff",d:Tn})):e.includes("codex")?o("svg",{viewBox:"0 0 16 16",width:16,height:16,style:{display:"block"}},o("path",{fill:"currentColor",d:In})):e.includes("cursor")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"currentColor",fillRule:"evenodd",d:Mn})):e.includes("claude")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"#D97757",fillRule:"evenodd",clipRule:"evenodd",d:"M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z"})):e.includes("gemini")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"#3b82f6",d:"M12 2C12 7.5 7.5 12 2 12c5.5 0 10 4.5 10 10 0-5.5 4.5-10 10-10-5.5 0-10-4.5-10-10z"})):e.includes("opencode")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"currentColor",d:"M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z"})):e.includes("copilot")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"currentColor",d:"M12 2a8 8 0 0 0-8 8v4a4 4 0 0 0 4 4h1v2a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-2h1a4 4 0 0 0 4-4v-4a8 8 0 0 0-8-8zm-3 8a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm6 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z"})):e.includes("windsurf")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"#00d084",fillRule:"evenodd",clipRule:"evenodd",d:zn})):e.includes("trae")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"#32F08C",d:jn})):e.includes("openclaw")||e.includes("clawdbot")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"#FF4D4D",fillRule:"evenodd",d:On}),o("path",{fill:"#FF4D4D",d:Vn}),o("path",{fill:"#FF4D4D",d:Un})):e.includes("roo")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"#eab308",fillRule:"evenodd",d:Bn})):e.includes("codebuddy")?o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("rect",{width:24,height:24,rx:5,fill:"#2EA99D"}),o("path",{fill:"#ffffff",d:Hn}),o("path",{fill:"#ffffff",d:Dn})):o("svg",{viewBox:"0 0 24 24",width:16,height:16,style:{display:"block"}},o("path",{fill:"#10b981",d:"M12 2a2 2 0 0 1 2 2c0 .74-.4 1.39-1 1.73V7h2a5 5 0 0 1 5 5v1a3 3 0 0 1 1 2.23V17a3 3 0 0 1-3 3h-1.1A6 6 0 0 1 12 22a6 6 0 0 1-4.9-2H6a3 3 0 0 1-3-3v-1.77A3 3 0 0 1 4 13v-1a5 5 0 0 1 5-5h2V5.73A2 2 0 0 1 10 4a2 2 0 0 1 2-2zm-3 10a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm6 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm-6 5a4 4 0 0 0 6 0H9z"}))}function Ps(r,e){var m=(r||e||"").trim();if(!m)return"GitHub";var p="";try{/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(m)?p=new URL(m).hostname.toLowerCase():/^git@[^:]+:/.test(m)&&(p=m.slice(4).split(":")[0].toLowerCase())}catch{p=""}if(p)return p==="github.com"||p.endsWith(".github.com")?"GitHub":p==="gitee.com"||p.endsWith(".gitee.com")?"Gitee":p==="gitlab.com"||p.endsWith(".gitlab.com")||p.includes("gitlab")?"GitLab":"Git";var h=m.toLowerCase();return h.startsWith("gitee.com/")||h.startsWith("gitee:")?"Gitee":h.startsWith("gitlab.com/")||h.startsWith("gitlab:")?"GitLab":h.startsWith("github.com/")||h.startsWith("github:")||/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(m)?"GitHub":"Git"}function Wn(r,e){var m=Ps(r,e),p="0 0 32 32",h="M16 0C7.16 0 0 7.16 0 16C0 23.08 4.58 29.06 10.94 31.18C11.74 31.32 12.04 30.84 12.04 30.42C12.04 30.04 12.02 28.78 12.02 27.44C8 28.18 6.96 26.46 6.64 25.56C6.46 25.1 5.68 23.68 5 23.3C4.44 23 3.64 22.26 4.98 22.24C6.24 22.22 7.14 23.4 7.44 23.88C8.88 26.3 11.18 25.62 12.1 25.2C12.24 24.16 12.66 23.46 13.12 23.06C9.56 22.66 5.84 21.28 5.84 15.16C5.84 13.42 6.46 11.98 7.48 10.86C7.32 10.46 6.76 8.82 7.64 6.62C7.64 6.62 8.98 6.2 12.04 8.26C13.32 7.9 14.68 7.72 16.04 7.72C17.4 7.72 18.76 7.9 20.04 8.26C23.1 6.18 24.44 6.62 24.44 6.62C25.32 8.82 24.76 10.46 24.6 10.86C25.62 11.98 26.24 13.4 26.24 15.16C26.24 21.3 22.5 22.66 18.94 23.06C19.52 23.56 20.02 24.52 20.02 26.02C20.02 28.16 20 29.88 20 30.42C20 30.84 20.3 31.34 21.1 31.18C27.42 29.06 32 23.06 32 16C32 7.16 24.84 0 16 0V0Z";return m==="Gitee"?(p="0 0 24 24",h="M11.984 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12a12 12 0 0 0 12-12A12 12 0 0 0 12 0zm6.09 5.333c.328 0 .593.266.592.593v1.482a.594.594 0 0 1-.593.592H9.777c-.982 0-1.778.796-1.778 1.778v5.63c0 .327.266.592.593.592h5.63c.982 0 1.778-.796 1.778-1.778v-.296a.593.593 0 0 0-.592-.593h-4.15a.59.59 0 0 1-.592-.592v-1.482a.593.593 0 0 1 .593-.592h6.815c.327 0 .593.265.593.592v3.408a4 4 0 0 1-4 4H5.926a.593.593 0 0 1-.593-.593V9.778a4.444 4.444 0 0 1 4.445-4.444h8.296Z"):m==="GitLab"?(p="0 0 24 24",h="m23.6 9.593l-.033-.086L20.3.98a.85.85 0 0 0-.336-.405a.875.875 0 0 0-1 .054a.9.9 0 0 0-.29.44L16.47 7.818H7.537L5.333 1.07a.86.86 0 0 0-.29-.441a.875.875 0 0 0-1-.054a.86.86 0 0 0-.336.405L.433 9.502l-.032.086a6.066 6.066 0 0 0 2.012 7.01l.01.009l.03.021l4.977 3.727l2.462 1.863l1.5 1.132a1.01 1.01 0 0 0 1.22 0l1.499-1.132l2.461-1.863l5.006-3.75l.013-.01a6.07 6.07 0 0 0 2.01-7.002"):m==="Git"&&(p="0 0 24 24",h="M23.546 10.93L13.067.452a1.55 1.55 0 0 0-2.188 0L8.708 2.627l2.76 2.76a1.838 1.838 0 0 1 2.327 2.341l2.658 2.66a1.838 1.838 0 0 1 1.9 3.039a1.837 1.837 0 0 1-2.6 0a1.85 1.85 0 0 1-.404-1.996L12.86 8.955v6.525c.176.086.342.203.488.348a1.85 1.85 0 0 1 0 2.6a1.844 1.844 0 0 1-2.609 0a1.834 1.834 0 0 1 0-2.598c.182-.18.387-.316.605-.406V8.835a1.834 1.834 0 0 1-.996-2.41L7.636 3.7L.45 10.881c-.6.605-.6 1.584 0 2.189l10.48 10.477a1.545 1.545 0 0 0 2.186 0l10.43-10.43a1.544 1.544 0 0 0 0-2.187"),o("span",{className:"dssm-brand-icon","aria-hidden":!0,title:m},o("svg",{viewBox:p,width:16,height:16,fill:"currentColor",focusable:"false"},o("path",{d:h})))}function Kn(){return o("svg",{viewBox:"0 0 32 32",width:16,height:16,"aria-hidden":!0,focusable:"false"},o("path",{fill:"currentColor",d:"M16 0C7.16 0 0 7.16 0 16C0 23.08 4.58 29.06 10.94 31.18C11.74 31.32 12.04 30.84 12.04 30.42C12.04 30.04 12.02 28.78 12.02 27.44C8 28.18 6.96 26.46 6.64 25.56C6.46 25.1 5.68 23.68 5 23.3C4.44 23 3.64 22.26 4.98 22.24C6.24 22.22 7.14 23.4 7.44 23.88C8.88 26.3 11.18 25.62 12.1 25.2C12.24 24.16 12.66 23.46 13.12 23.06C9.56 22.66 5.84 21.28 5.84 15.16C5.84 13.42 6.46 11.98 7.48 10.86C7.32 10.46 6.76 8.82 7.64 6.62C7.64 6.62 8.98 6.2 12.04 8.26C13.32 7.9 14.68 7.72 16.04 7.72C17.4 7.72 18.76 7.9 20.04 8.26C23.1 6.18 24.44 6.62 24.44 6.62C25.32 8.82 24.76 10.46 24.6 10.86C25.62 11.98 26.24 13.4 26.24 15.16C26.24 21.3 22.5 22.66 18.94 23.06C19.52 23.56 20.02 24.52 20.02 26.02C20.02 28.16 20 29.88 20 30.42C20 30.84 20.3 31.34 21.1 31.18C27.42 29.06 32 23.06 32 16C32 7.16 24.84 0 16 0V0Z"}))}function Ts(r,e,m){r&&e===m&&r.focus()}function ft(r){var e=D.useRef(null),m=D.useRef(r.onClose);return m.current=r.onClose,D.useLayoutEffect(function(){if(!(typeof document>"u")){var p=e.current;p&&Ts(p,document.activeElement,document.body)}}),D.useEffect(function(){if(typeof document>"u")return;function p(h){h.key==="Escape"&&(h.preventDefault(),h.stopImmediatePropagation(),m.current())}return document.addEventListener("keydown",p,!0),function(){document.removeEventListener("keydown",p,!0)}},[]),o(Ue.Modal,{open:!0,title:r.title,description:r.description,footer:r.footer,onClose:r.onClose,closeLabel:r.closeLabel||"Close",className:["dssm-modal",r.className].filter(Boolean).join(" "),contentClassName:["dssm-modal-content",r.contentClassName].filter(Boolean).join(" ")},r.children?o("div",{ref:e},r.children):void 0)}function Is(r){if(r){for(var e=r.byId||{},m=Array.isArray(r.ids)&&r.ids.length?r.ids:Object.keys(e),p=0;p<m.length;p++){var h=e[m[p]];if(h&&h.retainedBy&&h.retainedBy.mainView)return m[p]}for(var y in e)if(m.indexOf(y)===-1&&e[y]&&e[y].retainedBy&&e[y].retainedBy.mainView)return y}}function Qo(r){return typeof r=="function"?r:Lr&&typeof Lr.bind=="function"?Lr.bind(Nt):function(e,m){var p=Ra.zh||{},h=p[e]||e;if(!m)return h;var y=m;return h.replace(/\{(\w+)\}/g,function(N,b){return String(y[b]??"{"+b+"}")})}}function Fo(r){var e=Qo(r&&r.t),m=r&&r.useSessions?r.useSessions(Is):void 0,p=D.useState("user"),h=D.useState({}),y=D.useState({});return o(qn,Object.assign({},r,{t:e,key:m||"no-session",sessionId:m,scope:p[0],setScope:p[1],savedFilters:h[0],setSavedFilters:h[1],expanded:y[0],setExpanded:y[1]}))}function qn(r){var e=Qo(r&&r.t);function m(a,n){var f=Object.fromEntries(new Headers(n?.headers).entries());return r.sessionId&&(f["x-dsh-skills-session"]=r.sessionId),Nr(a,Object.assign({},n,{headers:f}))}var p=D.useState({loading:!0,error:null,data:null}),h=p[0],y=p[1],N=D.useState(!1),b=N[0],z=N[1],H=r.scope,A=r.setScope,J=r.expanded,B=r.setExpanded,l=r.savedFilters,fe=r.setSavedFilters,xe=D.useState(null),R=xe[0],Y=xe[1],Ae=D.useState(null),Lt=Ae[0],je=Ae[1],K=D.useRef(0);function j(a){K.current++,je(null),Y(a)}function X(){return Lt?o("div",{className:"dssm-feedback dssm-error",role:"alert"},Lt):null}var u=D.useState(""),et=u[0],ve=u[1],Ee=D.useState({}),tt=Ee[0],E=Ee[1],Je=D.useState(null),gt=Je[0]&&Je[0].scope===H?Je[0]:null;function ge(a){Je[1](a?Object.assign({},a,{scope:H}):null)}var q=D.useState({root:"dsh",name:"",description:"",body:""}),at=q[0],Se=q[1],Za=D.useState(""),ra=Za[0],$=Za[1],ke=D.useState(""),At=ke[0],Na=ke[1],Ja=D.useState(Wa()),Ye=Ja[0],La=Ja[1],oa=D.useState(Wa()),Ft=oa[0],sa=oa[1],Wt=D.useState([]),v=Wt[0],G=Wt[1],rt=D.useState(""),Me=rt[0],ce=rt[1],ot=D.useRef(""),Ar=D.useRef(0),Er=D.useState({loading:!1,error:null}),st=Er[0],Et=Er[1],Kt=D.useState({}),qt=Kt[0],Pt=Kt[1],Tt=D.useRef({}),Ya=D.useState(null),Ce=Ya[0],It=Ya[1],te=D.useState(""),Mt=te[0],Re=te[1],Pr=D.useState(!1),ae=Pr[0],Aa=Pr[1],Tr=D.useState(null),Ga=Tr[0],re=Tr[1],Ir=D.useState(!1),na=Ir[0],Ea=Ir[1],Pa=D.useState(""),la=Pa[0],zt=Pa[1],Xa=D.useState(""),Mr=Xa[0],Ta=Xa[1],zr=D.useState(null),_a=zr[0],nt=zr[1],jr=D.useState(!1),Ge=jr[0],Qt=jr[1],ia=D.useState(null),ht=ia[0],Be=ia[1],Ia=D.useState(null),Br=Ia[0],lt=Ia[1],Ma=D.useState(null),ca=Ma[0],$a=Ma[1],er=D.useState(null),za=er[0],ja=er[1],da=D.useState("idle"),tr=da[0],bt=da[1];function ua(a){if(typeof navigator>"u"||!navigator.clipboard){bt("failed");return}navigator.clipboard.writeText(a).then(function(){bt("copied"),setTimeout(function(){bt("idle")},1500)}).catch(function(){bt("failed")})}var Xe=D.useRef(!1),Ne=D.useRef(null),Zt=D.useRef(null),Hr=D.useRef(null),it=D.useRef(!1),ar=D.useRef({}),Jt=D.useRef(0);D.useEffect(function(){return function(){Jt.current++}},[]);var Ba=D.useRef({scope:H,modal:R,loadWorkspaces:function(){return Promise.resolve([])}});D.useEffect(function(){function a(){var n=Ba.current;(n.scope==="project"||n.scope==="trash"||n.modal==="create"||n.modal==="import")&&n.loadWorkspaces(n.scope==="project")}return Wo.add(a),function(){Wo.delete(a)}},[]);function yt(a){return a||y({loading:!0,error:null,data:h.data}),m("/state").then(function(n){return y({loading:!1,error:null,data:n}),n}).catch(function(n){y({loading:!1,error:se(e,n),data:h.data})})}D.useEffect(function(){yt(!1)},[]);function me(a,n,f,S,w){return Xe.current?Promise.reject({error:"operation already in progress"}):(Xe.current=!0,z(!0),ge(null),m(a,{method:"POST",headers:ta,body:JSON.stringify(n||{})}).then(function(T){ge({ok:!0,text:f?e(f,S||T||{}):e("result.updated")});var M=n&&typeof n.workspace=="string"?n.workspace:"";return Promise.all([yt(!0),M?we(M):null]).then(function(){return T})}).catch(function(T){throw w||ge({ok:!1,text:e("error.action",{error:se(e,T)})}),T}).finally(function(){Xe.current=!1,z(!1)}))}function jt(a,n,f,S){var w=K.current;return je(null),me(a,n,f,S,!0).then(function(T){return K.current===w&&j(null),T}).catch(function(T){var M=e("error.action",{error:se(e,T)});K.current===w?je(M):ge({ok:!1,text:M})})}function rr(a,n,f){z(!0),$a(null),ja(n),bt("idle"),j("detail"),m("/detail",{method:"POST",headers:ta,body:JSON.stringify(f?{root:a.key,name:n.name,workspace:f}:{root:a.key,name:n.name})}).then($a).catch(function(S){ge({ok:!1,text:e("error.action",{error:se(e,S)})}),ja(null),j(null)}).finally(function(){z(!1)})}function Fe(a,n){var f=n?ze(e,Object.assign({},a,{projectName:void 0})):ze(e,a);Re(a.path||""),Aa(!1),re(null),Ea(!1),nt(null),Be(null),lt(null),j({type:"root-path",root:a.key,label:f,path:a.path||"",defaultPath:a.defaultPath,...n?{workspace:n}:{}})}function Bt(){var a=gs();if(!a){re(e("rootPath.pickUnavailable"));return}re(null),Aa(!0),Promise.resolve().then(a).then(function(n){typeof n=="string"&&n.trim()&&Re(n.trim())}).catch(function(n){re(se(e,n))}).finally(function(){Aa(!1)})}function ct(a){var n=R&&typeof R=="object"&&R.type==="root-path"?R:null;!n||!n.root||(re(null),me("/root-path",n.workspace?{key:n.root,path:a,workspace:n.workspace}:{key:n.root,path:a},a===null?"rootPath.resetDone":"rootPath.saved",{name:n.label}).then(function(){j(null)}).catch(function(f){re(se(e,f))}))}function pa(){Ea(!0),Be(null),nt(null)}function vt(){var a=gs();if(!a){Be(e("rootPath.pickUnavailable"));return}Be(null),Qt(!0),Promise.resolve().then(a).then(function(n){typeof n=="string"&&n.trim()&&zt(n.trim())}).catch(function(n){Be(se(e,n))}).finally(function(){Qt(!1)})}function Dr(){var a=(la||"").trim();if(a){var n=R&&typeof R=="object"&&R.type==="root-path"?R.workspace:void 0;Qt(!0),Be(null),m("/custom-source-scan",{method:"POST",headers:ta,body:JSON.stringify(n?{path:a,workspace:n}:{path:a})}).then(function(f){nt(f)}).catch(function(f){nt(null),Be(se(e,f))}).finally(function(){Qt(!1)})}}function dt(a){var n=a.filter(function(w){return w&&w.path});if(!(!n.length||Ge)){var f=R&&typeof R=="object"&&R.type==="root-path"?R:null,S=f?f.workspace:void 0;Qt(!0),Be(null),ge(null),m("/custom-source-add",{method:"POST",headers:ta,body:JSON.stringify(S?{sources:n,workspace:S}:{sources:n})}).then(function(w){var T=w&&Array.isArray(w.added)?w.added.length:n.length;return Promise.all([yt(!0),S?we(S):null]).then(function(){ge({ok:!0,text:e("customSource.added",{count:T})}),nt(null),zt(""),Ta(""),Ea(!1),S&&(!f||!f.root)&&j(null)})}).catch(function(w){Be(se(e,w))}).finally(function(){Qt(!1)})}}function or(a){if(!b){var n=Mt,f=R&&typeof R=="object"&&R.type==="root-path"?R:null,S=f?f.workspace:void 0;me("/custom-source-remove",S?{id:a,workspace:S}:{id:a},"customSource.removed").then(function(){if(S){var w=Tt.current[S],T=(w&&Array.isArray(w.roots)?w.roots:[]).filter(function(M){return M.custom===!0&&M.key!==a});T[0]?Fe(T[0],S):j(null);return}return m("/state").then(function(M){y({loading:!1,error:null,data:M});var U=(M&&Array.isArray(M.roots)?M.roots:[]).filter(function(O){return!O.mutable&&O.scope!=="project"&&O.kind!=="preset"&&O.scope!=="preset"&&O.key!==a}),F=U.find(function(O){return O.custom})||U[0];F?Fe(F):j(null),n&&nt(function(O){return O?Object.assign({},O,{candidates:O.candidates.map(function(W){return W.path===n?Object.assign({},W,{registered:!1}):W})}):null})})}).catch(function(w){re(se(e,w))})}}function We(a){b||(lt(null),me("/custom-source-remove",{id:a},"customSource.removed").catch(function(n){lt(se(e,n))}))}function V(a,n){Se(Object.assign({},at,{[a]:n}))}var He=h.data||{roots:[],writeDestinations:[],projects:[],orphanedProjectCustomSources:[],trash:[],warnings:[]},Ht=He.roots||[],ma=Array.isArray(He.orphanedProjectCustomSources)?He.orphanedProjectCustomSources:[],Pe=Ht.filter(function(a){return a.kind==="preset"&&a.mutable===!0}).map(function(a){return{key:a.key,name:ze(e,a),path:a.path,available:a.exists!==!1}});function uo(){if(Ca(Ye,v,xt,Pe)){var a=K.current;je(null),me("/create",Object.assign({},at,{root:void 0},ao(Ye)),null,void 0,!0).then(function(n){K.current===a&&j(null),Se({root:"dsh",name:"",description:"",body:""}),ge({ok:!0,text:e("result.created",{name:n.name})+(Ye.scope==="workspace"?" \xB7 "+e("dest.createdInWorkspace"):Ye.scope==="preset"?" \xB7 "+e("dest.presetNote"):"")})}).catch(function(n){var f=e("error.action",{error:se(e,n)});K.current===a?je(f):ge({ok:!1,text:f})})}}function fa(a){it.current=!1;var n=As(a);if(n){if(n.error){It(null),ge({ok:!1,text:se(e,n.error)});return}It(n),ge(null)}}function sr(a){if(b||it.current||!a.current)return;it.current=!0,a.current.value="";function n(){setTimeout(function(){it.current=!1},0)}window.addEventListener("focus",n,{once:!0}),a.current.click(),setTimeout(function(){it.current=!1},3e4)}function Or(){!Ce||!Ca(Ft,v,xt,Pe)||wn(Ce).then(function(a){return me("/upload",Object.assign({},a,ao(Ft)),null)}).then(function(a){var n=xs(e,a);ge({ok:n.ok,warning:n.warning,text:n.text}),n.imported&&(j(null),It(null))}).catch(function(){})}var le=Ht.filter(function(a){return!a.mutable&&a.scope!=="project"&&a.kind!=="preset"&&a.scope!=="preset"});function nr(a){Re(""),Aa(!1),re(null),lt(null),zt(""),Ta(""),j({type:"root-path",root:"",label:"",path:"",...a?{workspace:a}:{}}),pa()}function Dt(){if(H==="project"){if(!Me)return;var a=(Te?.roots||[]).filter(function(f){return f.custom===!0});a.length?Fe(a[0],Me):nr(Me);return}if(!le.length){nr();return}var n=Ie&&le.find(function(f){return f.key===Ie})||le[0];Fe(n)}var Yt=H==="project"?"project":"user",Z=l[Yt]||{query:"",source:"",status:""},oe=Z.query,lr=Z.source;function ga(a,n){fe(function(f){return Object.assign({},f,{[Yt]:Object.assign({},Z,{[a]:n})})})}function Ot(a){ga("query",a)}function ir(a){ga("source",a)}var Te=qt[Me],_e=H==="trash"?[]:H==="project"?qo(Te?.roots||[]):Ls(Ht),cr=_e.filter(function(a){return(a.skills||[]).length>0}),Ie=H!=="project"&&cr.some(function(a){return a.key===lr})?lr:"";function kt(a){return a.registeredPaths[0]||""}var wt=v.filter(function(a){return a.available&&!!kt(a)});function Vr(a){v.some(function(n){return n.available&&kt(n)===a})&&(ot.current=a,ce(a),qt[a]||we(a))}function he(a=H==="project",n=!1){var f=Jt.current,S=++Ar.current,w=function(){return f===Jt.current&&S===Ar.current};return Et({loading:!0,error:null}),Nr("/workspaces").then(function(T){if(!w())return[];var M=T.items||[];G(M),Et({loading:!1,error:null});var U={};M.forEach(function(W){var Q=kt(W);Q&&(U[Q]=!0)}),Pt(function(W){var Q={},Le=!1;return Object.keys(W).forEach(function(_){U[_]?Q[_]=W[_]:Le=!0}),Le?Q:W});var F=M.find(function(W){return W.available&&kt(W)===ot.current})||M.find(function(W){return W.available&&kt(W)}),O=F?kt(F):"";return ot.current=O,ce(O),a&&O&&(n||!qt[O])&&we(O),M}).catch(function(T){return w()?(G([]),ot.current="",ce(""),Et({loading:!1,error:se(e,T)}),[]):[]})}Ba.current={scope:H,modal:R,loadWorkspaces:he};function we(a){var n=Jt.current,f=(ar.current[a]||0)+1;ar.current[a]=f;var S=function(){return n===Jt.current&&f===ar.current[a]};return Pt(function(w){return Object.assign({},w,{[a]:{loading:!0,error:null,roots:w[a]?w[a].roots:[],warnings:w[a]?w[a].warnings:[]}})}),Nr("/workspace-skills",{method:"POST",headers:ta,body:JSON.stringify({workspace:a})}).then(function(w){return S()&&(Tt.current[a]=w,Pt(function(T){return Object.assign({},T,{[a]:{loading:!1,error:null,roots:w.roots||[],warnings:w.warnings||[]}})})),w}).catch(function(w){return S()&&(Tt.current[a]=null,Pt(function(T){return Object.assign({},T,{[a]:{loading:!1,error:se(e,w),roots:[],warnings:[]}})})),null})}function ha(){return Jt.current++,Tt.current={},Pt({}),he(!0,!0)}function ba(){Se(Object.assign({},at,{root:"dsh"})),La(Wa()),j("create"),he()}function Ur(){ge(null),It(null),sa(Wa()),j("import"),he()}var xt=(He.writeDestinations||[]).filter(function(a){return a.key==="dsh"||a.key==="agents"});function po(a){var n=a.root&&a.root.scope==="project"?a.root.projectRoot:"",f=n?v.find(function(S){return S.projectRoot===n&&S.available}):void 0;return f?{id:a.id,workspace:f.registeredPaths[0]||f.path}:{id:a.id}}function mo(a){return a.root&&a.root.scope==="project"?e("root.projectDsh")+" \xB7 "+(a.root.projectName||a.root.projectRoot):a.root&&(a.root.scope==="preset"||a.root.kind==="preset")?ze(e,a.root):no(e,"root."+(a.root?.localeKey||a.root?.key||"dsh"),a.root?.label||e("root.dsh"))}function Ha(a){return o("span",{className:"dssm-brand-icon","aria-hidden":!0,style:{display:"inline-flex",alignItems:"center",justifyContent:"center",width:16,height:16,flexShrink:0}},Fn(a))}var fo=[{value:"",label:e("filter.all")}].concat(cr.map(function(a){return{value:a.key,label:e("filter.option",{name:ze(e,a),count:a.skills.length})}}));function dr(a){return a.linked!==!0?null:o("div",{className:"dssm-note"},e("skill.linked"))}function go(a){if(!a.fallbackTo)return null;var n=Ht.find(function(f){return f.key===a.fallbackTo.root});return n?o("div",{className:"dssm-note dssm-fallback"},e("status.fallback."+a.fallbackTo.scope,{source:ze(e,n)})):null}function ho(a){var n=Qa(a);return n!=="manual"?null:o("span",{className:"dssm-invocation-badge",title:e("invocation.manualOnlyTip")},o(un,{tone:"neutral"},e("invocation.manualOnly")))}function Fr(a,n,f){if(typeof a!="number")return null;var S=a.toLocaleString(e("format.locale")),w=typeof n=="number"?n.toLocaleString(e("format.locale")):"0",T=f&&!!f.shadowedBy,M=f&&(f.enabled===!1||f.managerOverride===!1),U=f?Qa(f):"all",F=T?"token.badgeTip.shadowed":M?"token.badgeTip.disabled":U==="manual"?"token.badgeTip.manualOnly":U==="none"?"token.badgeTip.blocked":"token.badgeTip";return o("span",{className:"dssm-token-badge",tabIndex:0,role:"note",title:e(F,{description:S,body:w}),"aria-label":e(F,{description:S,body:w})},"\u2248"+S)}function ur(a,n,f){if(typeof a!="number"&&typeof n!="number")return null;var S=typeof a=="number"?a.toLocaleString(e("format.locale")):"0",w=typeof n=="number"?n.toLocaleString(e("format.locale")):"0",T=f&&!!f.shadowedBy,M=f&&(f.enabled===!1||f.managerOverride===!1),U=f?Qa(f):"all",F=T?"token.note.shadowed":M?"token.note.disabled":U==="manual"?"token.note.manualOnly":U==="none"?"token.note.blocked":"token.note";return o("div",{className:"dssm-detail-tokens"},o("span",{className:"dssm-token-line"},e("token.detailLine",{description:S,body:w})),o("span",{className:"dssm-token-note"},e(F)))}function bo(a){if(!a)return null;var n=Qa(a),f=e("format.locale")==="zh-CN"?"\uFF1A":":",S=e(n==="manual"?"detail.policy.manualOnly":n==="none"?"detail.policy.blocked":"detail.policy.all");return o("div",{className:"dssm-detail-policy"},o("div",{className:"dssm-detail-policy-item"},o("span",{className:"dssm-detail-policy-label"},e("detail.invocation")+f),o("span",{className:"dssm-detail-policy-val"},S)))}function Wr(a,n,f){var S=a==="status.enabled",w=a==="status.disabled",T=a==="status.invalid",M=S?"var(--dsw-alias-state-success-primary, #51b976)":w?"var(--dsw-alias-state-warn-primary, #d49245)":T?"var(--dsw-alias-state-error-primary, #ef7272)":"var(--dsw-alias-label-tertiary, #a0a0a0)",U=S?"M8 0a8 8 0 100 16A8 8 0 008 0zm3.28 6.72l-4 4a.75.75 0 01-1.06 0l-2-2a.75.75 0 111.06-1.06L7 9.44l3.47-3.47a.75.75 0 011.06 1.06z":w?"M8 0a8 8 0 100 16A8 8 0 008 0zm3 8.75H5a.75.75 0 010-1.5h6a.75.75 0 010 1.5z":T?"M8.982 1.566a1.13 1.13 0 00-1.96 0L.165 13.233c-.457.778.091 1.767.98 1.767h13.713c.889 0 1.438-.99.98-1.767L8.982 1.566zM8 5c.535 0 .954.462.9.995l-.35 3.507a.552.552 0 01-1.1 0L7.1 5.995A.905.905 0 018 5zm.002 6a1 1 0 110 2 1 1 0 010-2z":"M8.28 1.34a.75.75 0 00-.56 0l-6.5 2.5a.75.75 0 000 1.41l6.5 2.5a.75.75 0 00.56 0l6.5-2.5a.75.75 0 000-1.41l-6.5-2.5zm5.97 6.41L8 10.15 1.75 7.75l-.5.19a.75.75 0 000 1.41l6.5 2.5a.75.75 0 00.56 0l6.5-2.5a.75.75 0 000-1.41l-.56-.2zM14.25 11.5L8 13.9 1.75 11.5l-.5.19a.75.75 0 000 1.41l6.5 2.5a.75.75 0 00.56 0l6.5-2.5a.75.75 0 000-1.41l-.56-.19z",F=n||e(a);return o("span",{className:"dssm-status "+(f||""),title:F,"aria-label":F,style:{display:"inline-flex",alignItems:"center",justifyContent:"center",color:M,width:20,height:20,verticalAlign:"middle"}},o("svg",{viewBox:"0 0 16 16",width:14,height:14,fill:"currentColor","aria-hidden":!0},o("path",{d:U})))}function Da(a,n,f){var S=function(d){return f?Object.assign({},d,{workspace:f}):d},w=lo(n),T=a.toggleable!==!1,M=n.shadowedBy?"status.shadowed":n.loadable===!1?"status.invalid":w?"status.enabled":"status.disabled",U=n.shadowedBy?"dssm-shadowed":w?"dssm-enabled":"dssm-disabled",F=!T||!!n.shadowedBy||n.loadable===!1,O=[{value:"detail",label:e("btn.detail")}],W=Z.group==="repo"?[]:a.categories||[],Q=n.categoryId||"";W.forEach(function(d){d.id!==Q&&O.push({value:"category:"+d.id,label:e("category.assign",{name:d.name})})}),W.length&&Q!==""&&O.push({value:"category:",label:e("category.assign",{name:e("category.uncategorized")})}),n.installSource&&n.linked!==!0&&O.push({value:"update",label:e("repo.manageUpdate")}),O.push({value:"note",label:e("skill.editNote")}),a.mutable&&n.linked!==!0&&O.push({value:"trash",label:e("btn.trash"),danger:!0});var Le=n.shadowedBy?e("status.shadowedBy",{source:function(){var d=Ht.find(function(g){return g.key===n.shadowedBy.root});return d?ze(e,d):n.shadowedBy.root}()}):void 0,_=[o(aa,{action:!0,icon:Rn(),label:e("btn.more"),disabled:b,options:O,onChange:function(d){if(d==="detail"&&rr(a,n,f),d.indexOf("category:")===0){var g=d.slice(9),L=W.find(function(k){return k.id===g});me("/category-assign",S({root:a.key,name:n.name,category:g}),"category.assigned",{name:n.name,category:L?L.name:e("category.uncategorized")})}d==="update"&&(br.focusSource(n.installSource,n.name),A("repositories")),d==="note"&&(Na(n.customNote||""),j({type:"skill-note",root:a.key,name:n.name,note:n.customNote||"",workspace:f})),d==="trash"&&j({type:"trash-confirm",root:a.key,name:n.name,workspace:f})}})];_.push(o("div",{className:"dssm-row-state"},F?Wr(M,Le,U):null,T?o(Uo,{on:w,label:e("skill.toggle")+" "+n.name,disabled:b||a.enabled===!1||!w&&n.loadable===!1,onClick:function(){me(w?"/disable":"/enable",S({root:a.key,name:n.name}))}}):null));var be=n.declaredName||n.name,t=typeof n.customNote=="string"&&n.customNote.trim().length>0,s=t?n.customNote:n.description||e("note.missing"),i=Z.group!=="repo"&&(a.mutable===!0||!!(a.categories&&a.categories.length)),c=t?n.description?`${n.customNote}
(${e("detail.description")}: ${n.description})`:n.customNote:n.description||void 0;return o("div",{key:a.key+":"+n.name,className:"dssm-skill-row",draggable:i,onDragStart:Z.group==="repo"?void 0:function(d){if(i){var g={root:a.key,name:n.name,currentCategoryId:n.categoryId||""};Ne.current=g,d.dataTransfer.setData("text/plain",JSON.stringify(g)),d.dataTransfer.effectAllowed="move",d.currentTarget.classList.add("dragging")}},onDragEnd:Z.group==="repo"?void 0:function(d){Ne.current=null,d.currentTarget.classList.remove("dragging"),mr(d.currentTarget)},onDragOver:Z.group==="repo"?void 0:function(d){if(!(!Ne.current||Ne.current.root!==a.key||Ne.current.name===n.name)){d.preventDefault(),d.stopPropagation();var g=d.currentTarget.getBoundingClientRect();d.currentTarget.classList.toggle("drop-before",d.clientY<g.top+g.height/2),d.currentTarget.classList.toggle("drop-after",d.clientY>=g.top+g.height/2)}},onDragLeave:Z.group==="repo"?void 0:function(d){d.currentTarget.classList.remove("drop-before","drop-after")},onDrop:Z.group==="repo"?void 0:function(d){d.preventDefault(),d.stopPropagation(),d.currentTarget.classList.remove("drop-before","drop-after");var g=Ne.current;if(Ne.current=null,mr(d.currentTarget),!(!g||g.root!==a.key||g.name===n.name)){var L=d.currentTarget.getBoundingClientRect();me("/category-move",S({root:a.key,name:g.name,category:n.categoryId||"",targetName:n.name,position:d.clientY<L.top+L.height/2?"before":"after"}),"category.moved",{name:g.name})}}},i?o("div",{className:"dssm-drag-handle",title:e("category.dragTip")},"\u22EE\u22EE"):null,o("div",{className:"dssm-skill-copy"},o("div",{className:"dssm-name"},be,ho(n),Fr(n.descriptionTokens,n.bodyTokens,n)),o("div",{className:"dssm-skill-desc"+(t?" dssm-custom-note":""),title:c},s),dr(n),go(n)),o("div",{className:"dssm-skill-actions"},_))}var ya=_e.flatMap(function(a){return(a.skills||[]).map(function(n){return{root:a,skill:n}})}),ie=ya.filter(function(a){return(!Ie||a.root.key===Ie)&&(!Z.status||co(a.skill)===Z.status)&&Ko(Object.assign({},a.skill,{rootLabel:ze(e,a.root)}),oe)}),va=Cs(ya),pr=Rs(ya);function Kr(a,n,f){var S=n?{root:a.key,workspace:n}:{root:a.key},w=[];return Z.group!=="repo"&&(w.push(Rt(e("category.create"),Ze("M8 2.5v11M2.5 8h11"),function(){$(""),j({type:"category-create",root:a.key,workspace:n})},!1,b)),a.categories&&a.categories.length>=2&&w.push(Rt(e("category.sortByName"),Ze("M2.5 4.5h6M2.5 8h4.5M2.5 11.5h3M11.5 4v8m0 0l-2-2m2 2l2-2"),function(){me("/category-reorder",Object.assign({},S,{direction:"asc"}),"category.sorted")},!1,b))),(!n&&a.mutable!==!0&&a.native!==!0&&a.kind!=="preset"&&a.scope!=="preset"||n&&a.custom===!0)&&w.push(Rt(e("rootPath.edit"),Ze("M2.5 4.5h3l1.3 1.5h6.7v6h-11z"),function(){Fe(a,n)},!1,b)),Ns(a)&&w.push(o(Uo,{on:a.enabled,disabled:b,label:e("source.toggle")+" "+f,onClick:function(){me(a.enabled?"/source-disable":"/source-enable",S)}})),o("span",{className:"dssm-source-actions",onClick:function(T){T.stopPropagation()}},w)}function qr(){return o("svg",{viewBox:"0 0 1024 1024",width:16,height:16,"aria-hidden":!0,focusable:"false",style:{display:"inline-block",verticalAlign:"-2px",flexShrink:0,marginRight:6}},o("path",{fill:"#f59e0b",d:"M880 298.4H521L403.7 186.2a8.15 8.15 0 0 0-5.5-2.2H144c-17.7 0-32 14.3-32 32v592c0 17.7 14.3 32 32 32h736c17.7 0 32-14.3 32-32V330.4c0-17.7-14.3-32-32-32z"}))}function Ke(){return o("svg",{viewBox:"0 0 1024 1024",width:16,height:16,"aria-hidden":!0,focusable:"false",style:{display:"inline-block",verticalAlign:"-2px",flexShrink:0,marginRight:6}},o("path",{fill:"#fde68a",opacity:.85,d:"M159 768h612.3l103.4-256H262.3z"}),o("path",{fill:"#f59e0b",d:"M928 444H820V330.4c0-17.7-14.3-32-32-32H473L355.7 186.2a8.15 8.15 0 0 0-5.5-2.2H96c-17.7 0-32 14.3-32 32v592c0 17.7 14.3 32 32 32h698c13 0 24.8-7.9 29.7-20l134-332c1.5-3.8 2.3-7.9 2.3-12 0-17.7-14.3-32-32-32zM136 256h188.5l119.6 114.4H748V444H238c-13 0-24.8 7.9-29.7 20L136 643.2V256zm635.3 512H159l103.3-256h612.4L771.3 768z"}))}function mr(a){var n=a.closest(".dssm-section");n&&Array.prototype.forEach.call(n.querySelectorAll(".dssm-cat.drag-over, .dssm-skill-row.drop-before, .dssm-skill-row.drop-after"),function(f){f.classList.remove("drag-over","drop-before","drop-after")})}function Qr(a,n,f,S,w,T,M,U,F){var O=JSON.stringify(["category",S||"",a.key,n.id||"none"]),W=J[O]===void 0?!!(oe||Z.status):J[O],Q=n.scope||n.skills,Le=Q.filter(function(s){return s.skill.loadable!==!1}),_=Le.filter(function(s){return lo(s.skill)}).length,be=Le.length>0&&_===Le.length,t=function(s){return f?Object.assign({},s,{workspace:f}):s};return o("section",{key:a.key+":"+(n.id||"none"),className:"dssm-cat","aria-label":n.name,onDragOver:function(s){s.preventDefault(),Ne.current&&Ne.current.root===a.key&&Ne.current.currentCategoryId!==n.id?s.currentTarget.classList.add("drag-over"):s.currentTarget.classList.remove("drag-over")},onDragLeave:function(s){var i=s.relatedTarget;i&&s.currentTarget.contains(i)||s.currentTarget.classList.remove("drag-over")},onDrop:function(s){s.preventDefault(),Ne.current=null,s.currentTarget.classList.remove("drag-over"),mr(s.currentTarget);try{var i=JSON.parse(s.dataTransfer.getData("text/plain")||"{}");i&&i.name&&i.root===a.key&&i.currentCategoryId!==n.id&&me("/category-assign",t({root:a.key,name:i.name,category:n.id}),"category.assigned",{name:i.name,category:n.name})}catch{}}},o("div",{className:"dssm-cat-head"},o("button",{type:"button",className:"dssm-cat-main","aria-expanded":W,onClick:function(){B(function(s){var i={};return i[O]=!W,Object.assign({},s,i)})}},o("span",{className:"dssm-cat-title",title:n.name},o(W?Ke:qr),o("span",{className:"dssm-cat-title-text"},n.name)),o("span",{className:"dssm-count"},e("category.progress",{count:Q.length,enabled:_,usable:Le.length}))),o("span",{className:"dssm-source-actions",onClick:function(s){s.stopPropagation()}},n.locked?null:Rt(e("category.addSkills"),Ze("M8 2.5v11M2.5 8h11"),function(){var s={};(a.categories||[]).forEach(function(d){s[d.id]=d.name});var i=w||n.scope||n.skills,c=i.filter(function(d){return d.skill.categoryId!==n.id}).map(function(d){return{name:d.skill.name,declaredName:d.skill.declaredName,description:d.skill.description,currentCatName:d.skill.categoryId&&s[d.skill.categoryId]||e("category.uncategorized")}});E({}),ve(""),j({type:"category-add",root:a.key,id:n.id,name:n.name,workspace:f,skills:c})},!1,b),n.locked?null:Rt(e("category.rename"),Ze("M9.2 2.8l4 4L6.2 13.8H2.2v-4z"),function(){$(n.name),j({type:"category-rename",root:a.key,id:n.id,name:n.name,workspace:f})},!1,b),n.locked||!M||M<=1?null:Rt(e("category.moveUp")+" "+n.name,Ze("M4.5 9.5l3.5-3.5 3.5 3.5"),U?function(){me("/category-reorder",t({root:a.key,id:n.id,targetId:U,position:"before"}),"category.reordered",{name:n.name})}:function(){},!1,b||!U),n.locked||!M||M<=1?null:Rt(e("category.moveDown")+" "+n.name,Ze("M4.5 6.5l3.5 3.5 3.5-3.5"),F?function(){me("/category-reorder",t({root:a.key,id:n.id,targetId:F,position:"after"}),"category.reordered",{name:n.name})}:function(){},!1,b||!F),n.locked?null:Rt(e("category.delete"),Ze("M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.7 8.5h4.6L11 4.5"),function(){j({type:"category-delete",root:a.key,id:n.id,name:n.name,workspace:f})},!0,b),o(Uo,{on:be,label:e("category.toggle")+" "+n.name,disabled:b||a.enabled===!1||Le.length===0,onClick:function(){me(be?"/category-disable":"/category-enable",t({root:a.key,category:n.id}))}}))),W?n.skills.length?o("div",{className:"dssm-skill-list"},n.skills.map(function(s){return Da(a,s.skill,f)})):o("div",{className:"dssm-empty"},e("category.empty")):null)}function fr(a,n,f,S,w){var T=a.categories||[],M=function(_,be){var t=a.categoryOrder&&a.categoryOrder[be]||[],s=Object.create(null);return t.forEach(function(i,c){s[i]=c}),_.map(function(i,c){return{row:i,index:c,rank:s[i.skill.name]}}).sort(function(i,c){return i.rank!==void 0&&c.rank!==void 0?i.rank-c.rank:i.rank!==void 0?-1:c.rank!==void 0?1:i.index-c.index}).map(function(i){return i.row})};if(!T.length)return n.length?o("div",{className:"dssm-skill-list"},M(n,"").map(function(_){return Da(a,_.skill,f)})):o("div",{className:"dssm-empty"},e("empty.source"));var U={},F=w||n;T.forEach(function(_){U[_.id]=!0});var O=function(_,be){return M(_.filter(function(t){return be?t.skill.categoryId===be:!t.skill.categoryId||!U[t.skill.categoryId]}),be)},W=T.map(function(_){return{id:_.id,name:_.name,locked:!1,skills:O(n,_.id),scope:O(F,_.id)}});W.push({id:"",name:e("category.uncategorized"),locked:!0,skills:O(n,""),scope:O(F,"")});var Q=W.filter(function(_){return!_.locked}),Le=!!(oe||Z.status);return o("div",null,o("p",{className:"dssm-note dssm-cat-note"},e("category.note")),W.filter(function(_){return!Le||_.skills.length}).map(function(_){var be=Q.findIndex(function(i){return i.id===_.id}),t=be>0?Q[be-1].id:void 0,s=be>=0&&be<Q.length-1?Q[be+1].id:void 0;return Qr(a,_,f,S,F,be,Q.length,t,s)}))}function yo(a,n,f,S){var w=(f||ya).filter(function(W){return W.root.key===a.key}),T=(f||ie).filter(function(W){return W.root.key===a.key});if(Ie&&a.key!==Ie||(oe||Z.status)&&!T.length)return null;var M=JSON.stringify([Yt,S||"",a.key,oe,Ie,Z.status]),U=J[M]===void 0?n?!0:!!(oe||Ie||Z.status):J[M],F=n?ze(e,Object.assign({},a,{projectName:void 0})):ze(e,a),O=(a.kind==="preset"||a.scope==="preset")&&a.native===!1&&a.mutable===!1;return o("section",{key:(S||"")+a.key,className:"dssm-source","data-source-key":a.key},o("div",{className:"dssm-source-head"},o("button",{type:"button",className:"dssm-source-toggle","aria-expanded":U,onClick:function(){B(function(W){var Q={};return Q[M]=!U,Object.assign({},W,Q)})}},Rr(o,U),o("div",{className:"dssm-source-label"},Ha(a.key),o("span",{className:"dssm-source-title"},F),o("span",{className:"dssm-count"},e(ea("summary.group",T.length),{count:T.length})),a.overridden||a.custom?o("span",{className:"dssm-source-custom"},e("rootPath.custom")):O?o("span",{className:"dssm-source-custom",title:e("preset.readonlyRelativeTitle")},e("preset.readonlyRelative")):null,o("span",{className:"dssm-source-path",title:a.overridden?e("rootPath.overrideTitle",{path:a.defaultPath||""}):O?e("preset.readonlyRelativeTitle"):a.path},a.path))),Kr(a,n,F)),U?o("div",{className:"dssm-source-body",role:"region"},fr(a,T,n,S,w)):null)}function gr(a){return a.skill.provenance||null}function vo(a){if(!a)return null;try{var n=new URL(a);return(n.protocol==="https:"||n.protocol==="http:")&&n.hostname?n.href:null}catch{return null}}function ko(){var a=Object.create(null),n=[];return ie.forEach(function(f){var S=a[f.root.key];S||(S={key:f.root.key,root:f.root,rows:[],repos:[],hasEvidence:!1},a[f.root.key]=S,n.push(f.root.key)),S.rows.push(f);for(var w=gr(f),T=w&&w.repo?w.repo:null,M=w&&w.identity,U=M||T,F=U?"repo:"+U:"none",O=null,W=0;W<S.repos.length;W++)if(S.repos[W].key===F){O=S.repos[W];break}if(O||(O={key:F,kind:U&&w?w.kind:"root",repo:T||M||null,url:vo(w&&w.url),fallback:!U,rows:[],categories:[]},S.repos.push(O)),O.rows.push(f),U&&w){var Q=w.category||"";O.categories.indexOf(Q)<0&&O.categories.push(Q),S.hasEvidence=!0}}),n.map(function(f){var S=a[f];return S.repos.sort(function(w,T){return w.fallback!==T.fallback?w.fallback?1:-1:String(w.repo||"").localeCompare(String(T.repo||""))}),S})}function wo(a){return a||e("group.repoRoot")}function qe(a,n){return o("div",{className:"dssm-skill-list"},a.map(function(f){return Da(f.root,f.skill,n)}))}function Oa(){return!!(oe||Ie||Z.status)}function Zr(a,n,f,S,w){var T=JSON.stringify(["provcat",Yt,w||"",a.key,n.key,f,oe,Ie,Z.status]),M=J[T]===void 0?Oa():J[T];return o("section",{className:"dssm-cat dssm-prov-cat",key:T},o("div",{className:"dssm-cat-head"},o("button",{type:"button",className:"dssm-cat-main","aria-expanded":M,onClick:function(){B(function(U){var F={};return F[T]=!M,Object.assign({},U,F)})}},Rr(o,M),o("span",{className:"dssm-cat-title"},wo(f)),o("span",{className:"dssm-count"},e(ea("summary.group",S.length),{count:S.length})))),M?qe(S,w):null)}function hr(a,n,f){var S=JSON.stringify(["provrepo",Yt,f||"",a.key,n.key,oe,Ie,Z.status]),w=J[S]===void 0?Oa():J[S],T=n.repo||e("group.unknownSource"),M=n.categories.slice().sort(function(F,O){return F?O?F.localeCompare(O):-1:1}),U=null;return w&&(!M.length||M.length===1&&!M[0]?U=qe(n.rows,f):U=M.map(function(F){var O=n.rows.filter(function(W){var Q=gr(W);return(Q&&Q.category||"")===F});return O.length?Zr(a,n,F,O,f):null})),o("section",{className:"dssm-cat dssm-prov-repo",key:n.key},o("div",{className:"dssm-cat-head"},o("button",{type:"button",className:"dssm-cat-main","aria-expanded":w,onClick:function(){B(function(F){var O={};return O[S]=!w,Object.assign({},F,O)})}},Rr(o,w),n.repo?Wn(n.url,n.repo):null,o("span",{className:"dssm-cat-title"},T),o("span",{className:"dssm-count"},e(ea("summary.group",n.rows.length),{count:n.rows.length})),o("span",{className:"dssm-prov-badge",title:e("group.hint")},e("group.evidence."+n.kind))),n.url?o("span",{className:"dssm-source-actions"},o("a",{className:"dssm-icon-action dssm-prov-repo-link",href:n.url,target:"_blank",rel:"noopener noreferrer","aria-label":e("group.openRepo",{repo:n.repo||""}),title:e("group.openRepo",{repo:n.repo||""}),style:{width:22,minWidth:22,height:22,padding:0,display:"inline-flex",alignItems:"center",justifyContent:"center",borderRadius:"var(--dsw-radius-sm, 8px)"}},Ze("M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5m4-1h3.5m0 0v3.5m0-3.5L7 10"))):null),U)}function xo(a,n){var f=JSON.stringify(["provroot",Yt,n||"",a.key,oe,Ie,Z.status]),S=J[f]===void 0?!!(n||Oa()):J[f],w=n?ze(e,Object.assign({},a.root,{projectName:void 0})):ze(e,a.root),T=(a.root.kind==="preset"||a.root.scope==="preset")&&a.root.native===!1&&a.root.mutable===!1,M=null;return S&&(M=o("div",{className:"dssm-source-body",role:"region"},a.hasEvidence?a.repos.map(function(U){return hr(a,U,n)}):qe(a.rows,n))),o("section",{key:a.key,className:"dssm-source","data-source-key":a.key},o("div",{className:"dssm-source-head"},o("button",{type:"button",className:"dssm-source-toggle","aria-expanded":S,onClick:function(){B(function(U){var F={};return F[f]=!S,Object.assign({},U,F)})}},Rr(o,S),o("div",{className:"dssm-source-label"},Ha(a.root.key),o("span",{className:"dssm-source-title"},w),o("span",{className:"dssm-count"},e(ea("summary.group",a.rows.length),{count:a.rows.length})),T?o("span",{className:"dssm-source-custom",title:e("preset.readonlyRelativeTitle")},e("preset.readonlyRelative")):null,a.hasEvidence?null:o("span",{className:"dssm-prov-badge",title:e("group.noRepo")},e("group.unknownSource")),o("span",{className:"dssm-source-path",title:T?e("preset.readonlyRelativeTitle"):a.root.path},a.root.path))),Kr(a.root,n,w)),M)}function So(a){var n=ko();if(!n.length)return o("div",{className:"dssm-empty"},oe||Z.status?e("empty.search"):e("empty.source"));var f=Object.create(null);n.forEach(function(T){T.repos.forEach(function(M){M.fallback||(f[M.key]=!0)})});var S=Object.keys(f).length,w=0;return n.forEach(function(T){T.repos.forEach(function(M){M.fallback&&(w+=M.rows.length)})}),o("div",{className:"dssm-sources dssm-provenance"},o("p",{className:"dssm-note dssm-prov-note"},o("strong",null,e("group.provenanceCount",{repos:S,unknown:w}))," ",e("group.hint")),n.map(function(T){return xo(T,a)}))}function Jr(){var a=H==="project",n=a?Me:void 0,f;if(Z.group==="repo")f=So(n);else{var S=_e.map(function(w){return yo(w,n,void 0,n?n+"|":void 0)}).filter(Boolean);f=S.length?S:o("div",{className:"dssm-empty"},oe||Z.status?e("empty.search"):e("empty.source"))}return a&&(st.error?f=o("div",{className:"dssm-feedback dssm-error",role:"alert"},e("workspace.listFailed",{error:st.error})):st.loading||Me&&(!Te||Te.loading)?f=o("div",{className:"dssm-empty"},e("workspace.loading")):Me?Te?.error?f=o("div",{className:"dssm-feedback dssm-error",role:"alert"},e("workspace.loadFailed",{error:Te.error})):!ya.length&&!oe&&!Z.status&&!_e.some(function(w){return w.custom===!0})&&(f=o("div",{className:"dssm-empty"},e("workspace.noSkills"))):f=o("div",{className:"dssm-empty"},e(v.length?"workspace.unavailable":"project.empty"))),o("div",{key:"sources",id:"dssm-scope-panel",role:"tabpanel","aria-labelledby":"dssm-tab-"+H,className:"dssm-sources"},f)}function Co(){return o("div",{key:"trash",id:"dssm-scope-panel",role:"tabpanel","aria-labelledby":"dssm-tab-trash",className:"dssm-trash-panel"},He.trash.length?He.trash.map(function(a){return o("div",{key:a.id,className:"dssm-trash-item",role:"group","aria-label":a.name},o("div",{className:"dssm-trash-main"},o("div",{className:"dssm-name"},a.name),o("div",{className:"dssm-trash-meta"},o("time",{dateTime:a.deletedAt},e("trash.deletedAt",{time:ws(e,a.deletedAt)})),o("span",{className:"dssm-trash-source"},e("trash.source",{source:mo(a)})))),o("div",{className:"dssm-trash-actions"},Rt(e("btn.restore"),Ze("M3.5 6.5A4.5 4.5 0 1 1 5 11.5M3.5 3.5v3h3"),function(){me("/trash-restore",po(a),"result.restored",{name:a.name}).catch(function(){})},!1,b),Rt(e("btn.delete.forever"),Ze("M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.7 8.5h4.6L11 4.5"),function(){j({type:"delete-confirm",id:a.id,name:a.name})},!0,b)))}):o("div",{className:"dssm-empty"},e("trash.empty")))}var br=bn({active:H==="repositories",t:e,onInstalled:function(){return Promise.all([yt(!1),ha()])},presetDestinations:Pe});function Ro(a){var n=a==="user"?"M8 0a8 8 0 100 16A8 8 0 008 0zm6.5 8a6.5 6.5 0 01-.65 2.82L10.3 8.35a.75.75 0 00-1.06 0L8.2 9.4V6.5a.75.75 0 00-.75-.75h-1V4.25a.75.75 0 00-.75-.75h-1a6.47 6.47 0 013.3-1.95v1.2a.75.75 0 00.75.75h1.5a.75.75 0 00.75-.75V2.3A6.52 6.52 0 0114.5 8z":a==="project"?"M1.75 2.5h3.44l1.5 1.5h7.56c.966 0 1.75.784 1.75 1.75v7.5a1.75 1.75 0 01-1.75 1.75H1.75A1.75 1.75 0 010 13.25V4.25C0 3.284.784 2.5 1.75 2.5z":a==="repositories"?"M8 0a8 8 0 100 16A8 8 0 008 0zm2.93 5.07l-1.5 4.5a.75.75 0 01-.43.43l-4.5 1.5a.375.375 0 01-.47-.47l1.5-4.5a.75.75 0 01.43-.43l4.5-1.5a.375.375 0 01.47.47z":"M5.5 1.25h5c.4 0 .75.35.75.7V3h2.5c.5 0 .9.4.9.9s-.4.9-.9.9h-.35l-.65 8.1a1.6 1.6 0 0 1-1.6 1.5H4.85a1.6 1.6 0 0 1-1.6-1.5L2.6 4.8H2.25c-.5 0-.9-.4-.9-.9s.4-.9.9-.9H4.75V1.95c0-.4.35-.7.75-.7z";return o("svg",{viewBox:"0 0 16 16",width:14,height:14,fill:"currentColor","aria-hidden":!0},o("path",{d:n}))}var No=["user","project","repositories","trash"].map(function(a){var n=e("scope."+a),f=a==="trash"?(He.trash||[]).length:0,S=Ro(a);return{value:a,id:"dssm-tab-"+a,panelId:"dssm-scope-panel",label:f>0?[S,n,o("span",{className:"dssm-trash-count"},f)]:[S,n]}}),Yr=o(Ue.SegmentedTabs,{key:"tabs",className:"dssm-scope-tabs",label:e("scope.label"),value:H,onChange:function(a){A(a),(a==="project"||a==="trash")&&he(a==="project"),a==="trash"&&yt(!0)},items:No}),yr=[{type:"label",label:e("group.label")},{value:"group:",label:e("group.bySource")},{value:"group:repo",label:e("group.byRepo")},{type:"separator"},{type:"label",label:e("filter.status")},{value:"status:",label:e("filter.statusAll")},{value:"status:enabled",label:e("status.enabled")},{value:"status:disabled",label:e("status.disabled")},{value:"status:shadowed",label:e("status.shadowed")},{value:"status:invalid",label:e("status.invalid")}],vr=Z.status?e("status."+Z.status):e("filter.statusAll"),Va=Z.group==="repo"?vr+" \xB7 "+e("group.byRepo"):vr;function Gr(a){a.startsWith("group:")?ga("group",a.slice(6)):a.startsWith("status:")&&ga("status",a.slice(7))}var Xr=[{value:"create",label:e("btn.create")+"\u2026"},{value:"import",label:e("import.global")+"\u2026"}];(H==="user"||H==="project"&&Me)&&Xr.push({value:"root-path",label:e("rootPath.manage")+"\u2026"});function Lo(a){a==="create"?ba():a==="import"?Ur():a==="root-path"&&Dt()}var Ao=[H==="project"?null:o("div",{key:"summary",className:"dssm-summary"},[["total","summary.total"],["enabled","summary.enabled"],["disabled","summary.disabled"],["invalid","summary.invalid"]].map(function(a){return o("div",{key:a[1],className:"dssm-stat"},o("strong",null,va[a[0]]),e(ea(a[1],va[a[0]]),{count:va[a[0]]}).replace(String(va[a[0]]),""))})),H==="project"||pr<1?null:o("div",{key:"token-summary",className:"dssm-token-summary",title:e("token.note")},o("span",{className:"dssm-token-badge dssm-token-summary-badge"},"\u2248"+pr.toLocaleString(e("format.locale"))),o("span",{className:"dssm-token-summary-text"},e("token.summaryLabel"))),o("div",{key:"filters",className:"dssm-filters"},H==="project"?null:o("div",{className:"dssm-source-filter"},o(aa,{value:Ie,label:e("filter.source"),options:fo,onChange:ir})),o("div",{className:"dssm-status-filter"},o(aa,{values:["group:"+(Z.group||""),"status:"+(Z.status||"")],label:e("filter.status"),text:Va,options:yr,onChange:Gr})),H==="project"?o("div",{className:"dssm-project-filter"},o(aa,{value:Me,label:e("filter.workspace"),disabled:st.loading||!wt.length,options:wt.map(function(a){return{value:kt(a),label:a.name+(wt.filter(function(n){return n.name===a.name}).length>1?" \xB7 "+kt(a):"")}}),onChange:Vr})):null,o(mt,{className:"dssm-search",allowClear:!0,value:oe,"aria-label":e("search"),placeholder:e("search.placeholder"),onChange:function(a){Ot(a.target.value)}}),H!=="trash"?o("div",{className:"dssm-filter-actions"},Nn(e("btn.refresh"),Ze("M13.5 8A5.5 5.5 0 118 2.5c2.3 0 4.3 1.4 5.1 3.5m.4-3.5v3.5H10"),function(){yt(!1),H==="project"&&ha()},b||h.loading),o(aa,{action:!0,icon:Ze("M8 2.5v11M2.5 8h11"),label:e("btn.add"),disabled:b,options:Xr,onChange:Lo})):null)],Eo=H==="project"&&Te&&Array.isArray(Te.warnings)?Te.warnings.filter(function(a){var n=(a.code||"")+"|"+(a.error||"");return!(He.warnings||[]).some(function(f){return(f.code||"")+"|"+(f.error||"")===n})}):[],De=[o("style",{key:"css"},yn),o("div",{key:"head-card",className:"dssm-section-card"},o("div",{key:"head",className:"dssm-head"},o("div",{className:"dssm-title-block"},o("div",{className:"dssm-title-row"},o("h2",{className:"dssm-title"},e("title")),o("div",{className:"dssm-feedback-links"},o(Ue.Button,{variant:"outline",size:"sm","aria-label":e("link.project"),icon:o(Kn),onClick:function(){window.open("https://github.com/MichengAI/dsh-skills-manager","_blank","noreferrer")}},e("link.project")),o(Ue.Button,{variant:"outline",size:"sm","aria-label":e("link.feedback"),icon:o(mn),onClick:function(){window.open("https://github.com/MichengAI/dsh-skills-manager/issues","_blank","noreferrer")}},e("link.feedback")))),o("p",{className:"dssm-desc"},e("desc"))))),Yr].concat(H==="trash"||H==="repositories"?[]:Ao,[gt&&R!=="import"&&!R?o("div",{key:"result",className:"dssm-feedback"+(gt.warning?" dssm-warning":gt.ok?"":" dssm-error")},gt.text):null],(He.warnings||[]).map(function(a,n){return o("div",{key:"warning-"+n,className:"dssm-feedback dssm-warning",role:"alert"},se(e,a))}),Eo.map(function(a,n){return o("div",{key:"project-warning-"+n,className:"dssm-feedback dssm-warning",role:"alert"},se(e,a))}),[h.error?o("div",{key:"error",className:"dssm-feedback dssm-error"},h.error):null,H==="repositories"?br.content:h.loading&&!h.data?o("div",{key:"loading",className:"dssm-empty"},e("loading")):H==="trash"?Co():Jr()]);if(R==="create"&&De.push(o(ft,{key:"create",title:e("create.title"),closeLabel:e("btn.close"),onClose:function(){j(null)}},o("div",{className:"dssm-form"},o(us,{t:e,value:Ye,disabled:b,allowAgents:!0,workspaces:v,userDestinations:xt,presetDestinations:Pe,onChange:function(a){La(Object.assign({},Ye,a))}}),[["name","create.name","create.name.placeholder"],["description","create.description","create.description.placeholder"]].map(function(a){return o("label",{key:a[0],className:"dssm-field"},o("span",{className:"dssm-label"},e(a[1])),o(mt,{value:at[a[0]],placeholder:e(a[2]),onChange:function(n){V(a[0],n.target.value)}}))}),o("label",{className:"dssm-field"},o("span",{className:"dssm-label"},e("create.body")),o(mt.TextArea,{rows:8,value:at.body,placeholder:e("create.body.placeholder"),onChange:function(a){V("body",a.target.value)}})),o("p",{className:"dssm-help"},e("create.chat.note"))),X(),o("div",{className:"dssm-modal-actions"},ee(e("btn.cancel"),function(){j(null)},"outline"),ee(e("btn.create.now"),uo,"primary",b||!at.name.trim()||!at.description.trim()||!at.body.trim()||!Ca(Ye,v,xt,Pe))))),R==="import"&&De.push(o(ft,{key:"import",className:"dssm-modal-import",title:e("import.title"),closeLabel:e("btn.close"),onClose:function(){it.current=!1,It(null),ge(null),j(null)}},o("input",{ref:Zt,className:"dssm-hidden-input",type:"file",accept:".zip,.md",onChange:function(a){fa(a.target.files),a.target.value=""}}),o("input",{ref:Hr,className:"dssm-hidden-input",type:"file",multiple:!0,webkitdirectory:"",directory:"",onChange:function(a){fa(a.target.files),a.target.value=""}}),o("div",{className:"dssm-dropzone",onDragOver:function(a){a.preventDefault(),a.currentTarget.classList.add("dssm-dropzone-active")},onDragLeave:function(a){a.currentTarget.classList.remove("dssm-dropzone-active")},onDrop:function(a){a.preventDefault(),a.currentTarget.classList.remove("dssm-dropzone-active"),xn(a.dataTransfer).then(fa).catch(function(n){ge({ok:!1,text:se(e,n)})})}},o("span",{className:"dssm-dropzone-title"},e("upload.drop.title")),o("span",{className:"dssm-dropzone-copy"},e("upload.drop.copy")),o("div",{className:"dssm-upload-choices"},o("button",{type:"button",className:"dssm-upload-link",disabled:b,onClick:function(a){a.stopPropagation(),sr(Hr)}},e("btn.folder.pick")),o("span",{className:"dssm-upload-divider"},"/"),o("button",{type:"button",className:"dssm-upload-link",disabled:b,onClick:function(a){a.stopPropagation(),sr(Zt)}},e("btn.file.pick")))),Ce?o("div",{className:"dssm-file",title:Ce.name},o("span",{className:"dssm-file-kind","aria-hidden":"true"},Ce.kind==="zip"?"ZIP":Ce.kind==="folder"?"DIR":"MD"),o("span",{className:"dssm-file-name"},Ce.name),o("span",{className:"dssm-file-meta"},e(ea("upload.selected",Ce.count),{count:Ce.count,size:Ce.size<1024?Ce.size+" B":Math.ceil(Ce.size/1024)+" KB"})),o("button",{type:"button",className:"dssm-file-remove","aria-label":e("upload.remove"),onClick:function(){It(null)}},"\xD7")):null,o(us,{t:e,value:Ft,disabled:b,allowAgents:!0,workspaces:v,userDestinations:xt,presetDestinations:Pe,onChange:function(a){sa(Object.assign({},Ft,a))}}),gt?o("div",{className:"dssm-feedback"+(gt.warning?" dssm-warning":gt.ok?"":" dssm-error"),role:"alert"},gt.text):null,o("div",{className:"dssm-upload-requirements"},o("div",{className:"dssm-label"},e("upload.requirements")),o("ul",null,o("li",null,e("upload.requirement.skill")),o("li",null,e("upload.requirement.frontmatter")),o("li",null,e("upload.requirement.copy")))),o("div",{className:"dssm-modal-actions"},ee(e("btn.cancel"),function(){it.current=!1,It(null),ge(null),j(null)},"outline"),ee(e(b?"upload.importing":"btn.import.now"),Or,"primary",b||!Ce||!Ca(Ft,v,xt,Pe))))),R&&typeof R=="object"&&R.type==="root-path"){var $e=R,St=_a,Gt=$e.workspace,kr=Gt?(qt[Gt]?.roots||[]).filter(function(a){return a.custom===!0}):le,Ct=!!$e.root,wr=$e.root.indexOf("custom:")===0||$e.root.indexOf("project-custom:")===0;De.push(o(ft,{key:"root-path",title:Ct?e("rootPath.title",{name:$e.label}):e("customSource.title"),closeLabel:e("btn.close"),onClose:function(){j(null),re(null),lt(null)}},o("div",{className:"dssm-form"},Ct?o(qa.Fragment,null,o("p",{className:"dssm-note"},e("rootPath.desc")),kr.length>0?o("label",{className:"dssm-field"},o("span",{className:"dssm-label"},e("rootPath.source")),o(aa,{value:$e.root,label:e("rootPath.source"),disabled:b,options:kr.map(function(a){return{value:a.key,label:Gt?ze(e,Object.assign({},a,{projectName:void 0})):ze(e,a)}}),onChange:function(a){var n=kr.find(function(f){return f.key===a});n&&Fe(n,Gt)}})):null,o("label",{className:"dssm-field"},o("span",{className:"dssm-label"},e("rootPath.label")),o(mt,{value:Mt,placeholder:e("rootPath.placeholder"),disabled:b,onChange:function(a){Re(a.target.value),re(null)}})),o("div",{className:"dssm-root-path-actions"},ee(e("rootPath.browse"),Bt,"outline",b||ae),$e.defaultPath?ee(e("rootPath.reset"),function(){ct(null)},"outline",b):null,wr?ee(e("customSource.remove"),function(){or($e.root)},"outline",b):null),o("p",{className:"dssm-help"},e("rootPath.defaultHint",{path:$e.defaultPath||$e.path})),Ga?o("div",{className:"dssm-feedback dssm-error",role:"alert"},Ga):null):null,o("div",{className:Ct?"dssm-custom-sources":"dssm-form",...Ct?{}:{style:{marginTop:0,paddingTop:0}}},Ct?o("div",{className:"dssm-custom-source-head"},o("span",{className:"dssm-label"},e("customSource.title")),ee(e(na?"btn.cancel":"customSource.add"),function(){na?(Ea(!1),nt(null),Be(null)):pa()},"outline",b||Ge)):null,o("p",{className:"dssm-help"},e(Gt?"customSource.workspaceDesc":"customSource.desc")),na||!Ct?o("div",{className:"dssm-form"},o("label",{className:"dssm-field"},o("span",{className:"dssm-label"},e("customSource.label")),o(mt,{value:Mr,maxLength:48,placeholder:e("customSource.label.placeholder"),disabled:b||Ge,onChange:function(a){Ta(a.target.value)}})),o("label",{className:"dssm-field"},o("span",{className:"dssm-label"},e("customSource.path")),o(mt,{value:la,placeholder:e(Gt?"customSource.workspacePath.placeholder":"customSource.path.placeholder"),disabled:b||Ge,onChange:function(a){zt(a.target.value),Be(null)}})),o("div",{className:"dssm-root-path-actions"},ee(e("rootPath.browse"),vt,"outline",b||Ge),ee(e(Ge?"customSource.scanning":"customSource.scan"),Dr,"outline",b||Ge||!(la||"").trim()),ee(e("customSource.addOne"),function(){dt([{label:(Mr||"").trim(),path:(la||"").trim()}])},"primary",b||Ge||!(la||"").trim())),ht?o("div",{className:"dssm-feedback dssm-error",role:"alert"},ht):null,St?o("div",{className:"dssm-custom-scan"},o("p",{className:"dssm-help"},e("customSource.scanResult",{count:St.candidates.length,path:St.root})),St.candidates.length?o("div",{className:"dssm-root-path-actions"},ee(e("customSource.addAll"),function(){dt(St.candidates.filter(function(a){return!a.registered&&!a.conflict}).map(function(a){return{label:a.label,path:a.path,group:a.group}}))},"primary",b||Ge||!St.candidates.some(function(a){return!a.registered&&!a.conflict}))):null,St.candidates.map(function(a,n){return o("div",{key:"candidate-"+n,className:"dssm-custom-candidate"},o("div",{className:"dssm-custom-candidate-text"},o("span",{className:"dssm-custom-candidate-name"},a.label),o("span",{className:"dssm-custom-candidate-meta"},a.path+" \xB7 "+e(ea("customSource.skillCount",a.skillCount),{count:a.skillCount}))),a.registered?o("span",{className:"dssm-custom-candidate-state"},e("customSource.registered")):a.conflict?o("span",{className:"dssm-custom-candidate-state"},e("customSource.conflict")):ee(e("customSource.addOne"),function(){dt([{label:a.label,path:a.path,group:a.group}])},"outline",b||Ge))})):null):null),ma.length?o("div",{className:"dssm-custom-sources"},o("div",{className:"dssm-custom-source-head"},o("span",{className:"dssm-label"},e("customSource.orphanTitle"))),o("p",{className:"dssm-help"},e("customSource.orphanDesc")),ma.map(function(a){return o("div",{key:a.id,className:"dssm-custom-candidate"},o("div",{className:"dssm-custom-candidate-text"},o("span",{className:"dssm-custom-candidate-name"},a.label),o("span",{className:"dssm-custom-candidate-meta"},e("customSource.orphanMeta",{projectRoot:a.projectRoot,path:a.path}))),ee(e("customSource.remove"),function(){We(a.id)},"outline",b))}),Br?o("div",{className:"dssm-feedback dssm-error",role:"alert"},Br):null):null),o("div",{className:"dssm-modal-actions"},ee(e(Ct?"btn.cancel":"btn.close"),function(){j(null),re(null),lt(null)},"outline"),Ct?ee(e("rootPath.save"),function(){ct((Mt||"").trim())},"primary",b||!(Mt||"").trim()):null)))}if(R==="detail"){var de=ca,Oe=de?de.declaredName||de.name:"";De.push(o(ft,{key:"detail",className:"dssm-modal-wide",title:e("detail.title"),closeLabel:e("btn.close"),onClose:function(){bt("idle"),ja(null),j(null)}},de?o("div",{className:"dssm-detail"},o("div",{className:"dssm-detail-head"},o("div",{className:"dssm-name",title:Oe},Oe),de.body?o(Ue.Button,{variant:"outline",size:"sm","aria-live":"polite",onClick:function(){de&&de.body&&ua(de.body)}},e(tr==="copied"?"detail.copied":tr==="failed"?"detail.copyFailed":"detail.copyBody")):null),de.customNote?o("p",{className:"dssm-desc dssm-custom-note",title:e("detail.customNote")},de.customNote):null,de.description?o("p",{className:"dssm-desc"+(de.customNote?" dssm-desc-secondary":"")},de.description):null,o("div",{className:"dssm-detail-path"},de.path),ur(de.descriptionTokens,de.bodyTokens,za),bo(za),de.diagnostics.length?de.diagnostics.map(function(a,n){return o("div",{key:n,className:"dssm-diag"},e(a.code,a.params||{}))}):null,o(mt.TextArea,{className:"dssm-detail-body",readOnly:!0,value:de.body||"",rows:16})):o("div",{className:"dssm-empty"},e("loading"))))}if(R&&typeof R=="object"&&R.type==="trash-confirm"&&De.push(o(ft,{key:"trash-confirm",title:e("confirm.trash.title"),description:e("confirm.trash.desc",{name:R.name}),closeLabel:e("btn.close"),onClose:function(){j(null)},footer:o(qa.Fragment,null,ee(e("btn.cancel"),function(){j(null)},"outline"),ee(e("btn.trash"),function(){jt("/delete",Object.assign({root:R.root,name:R.name},R.workspace?{workspace:R.workspace}:{}),"result.trashed",{name:R.name})},"danger",b))},X())),R&&typeof R=="object"&&R.type==="delete-confirm"&&De.push(o(ft,{key:"delete-confirm",title:e("confirm.delete.title"),description:e("confirm.delete.desc",{name:R.name}),closeLabel:e("btn.close"),onClose:function(){j(null)},footer:o(qa.Fragment,null,ee(e("btn.cancel"),function(){j(null)},"outline"),ee(e("btn.delete.forever"),function(){jt("/trash-delete",{id:R.id},"result.deleted",{name:R.name})},"danger",b))},X())),R&&typeof R=="object"&&(R.type==="category-create"||R.type==="category-rename")){var ka=R.type==="category-rename",Xt=R,wa=ra.trim(),_r=!!wa&&(!ka||wa!==Xt.name),_t=function(){b||!_r||(ka?jt("/category-rename",{root:Xt.root,id:Xt.id,name:wa,workspace:Xt.workspace},"category.renamed"):jt("/category-create",{root:Xt.root,name:wa,workspace:Xt.workspace},"category.created",{name:wa}))};De.push(o(ft,{key:R.type,title:e(ka?"category.rename":"category.create"),closeLabel:e("btn.close"),onClose:function(){j(null)}},o("div",{className:"dssm-form"},o("label",{className:"dssm-field"},o("span",{className:"dssm-label"},e("category.name")),o(mt,{value:ra,maxLength:64,"aria-label":e("category.name"),onChange:function(a){$(a.target.value)},onKeyDown:function(a){a.key==="Enter"&&!a.nativeEvent.isComposing&&(a.preventDefault(),_t())}})),o("p",{className:"dssm-help"},e("category.note"))),X(),o("div",{className:"dssm-modal-actions"},ee(e("btn.cancel"),function(){j(null)},"outline"),ee(e(ka?"btn.confirm":"category.create"),_t,"primary",b||!_r))))}if(R&&typeof R=="object"&&R.type==="category-add"){var ue=R,xa=et.trim().toLowerCase(),xr=ue.skills.filter(function(a){return!xa||a.name.toLowerCase().includes(xa)||a.declaredName&&a.declaredName.toLowerCase().includes(xa)||a.description&&a.description.toLowerCase().includes(xa)}),Ua=new Set(ue.skills.map(function(a){return a.name})),Sa=Object.keys(tt).filter(function(a){return tt[a]&&Ua.has(a)}).length;De.push(o(ft,{key:"category-add",title:e("category.selectSkills",{name:ue.name}),closeLabel:e("btn.close"),onClose:function(){E({}),ve(""),j(null)}},o(mt,{placeholder:e("search.placeholder"),value:et,allowClear:!0,onChange:function(a){ve(a.target.value)}}),o("div",{className:"dssm-batch-list"},xr.length?xr.map(function(a){var n=!!tt[a.name];return o("div",{key:a.name,className:"dssm-batch-item"+(n?" selected":""),onClick:function(){var f=Object.assign({},tt);n?delete f[a.name]:f[a.name]=!0,E(f)}},o(bs,{className:"dssm-batch-check",checked:n,label:a.declaredName||a.name,onChange:function(){}}),o("div",{className:"dssm-batch-info"},o("div",{className:"dssm-batch-name-row"},o("span",{className:"dssm-batch-name"},a.declaredName||a.name),a.currentCatName?o("span",{className:"dssm-batch-cat-tag"},a.currentCatName):null),a.description?o("div",{className:"dssm-batch-desc",title:a.description},a.description):null))}):o("div",{className:"dssm-empty"},e("category.noAvailableSkills"))),o("div",{className:"dssm-modal-actions"},ee(e("btn.cancel"),function(){E({}),ve(""),j(null)},"outline"),ee(e("category.addSkills")+(Sa?" ("+Sa+")":""),function(){var a=Object.keys(tt).filter(function(f){return tt[f]&&Ua.has(f)});if(!a.length){E({}),ve(""),j(null);return}if(!Xe.current){var n=function(f){return ue.workspace?Object.assign({},f,{workspace:ue.workspace}):f};Xe.current=!0,z(!0),E({}),ve(""),j(null),a.reduce(function(f,S){return f.then(function(){return m("/category-assign",{method:"POST",headers:ta,body:JSON.stringify(n({root:ue.root,name:S,category:ue.id}))})})},Promise.resolve()).then(function(){ge({ok:!0,text:e("category.batchAssigned",{count:a.length,category:ue.name})})}).catch(function(f){ge({ok:!1,text:se(e,f)})}).finally(function(){Xe.current=!1,z(!1);var f=ue.workspace;Promise.all([yt(!0),f?we(f):null]).catch(function(){})})}},"primary",b||!Sa))))}if(R&&typeof R=="object"&&R.type==="skill-note"){var ut=R,Fa=At.trim(),$r=Fa!==(ut.note||""),eo=function(){if(!(b||!$r)){var a=ut.workspace?{root:ut.root,name:ut.name,note:Fa,workspace:ut.workspace}:{root:ut.root,name:ut.name,note:Fa};jt("/skill-note",a,Fa?"note.updated":"note.cleared",{name:ut.name})}};De.push(o(ft,{key:"skill-note",title:e("note.title"),closeLabel:e("btn.close"),onClose:function(){j(null)}},o("div",{className:"dssm-form"},o("label",{className:"dssm-field"},o("span",{className:"dssm-label"},e("note.label")),o(mt.TextArea,{value:At,maxLength:500,rows:4,placeholder:e("note.placeholder"),"aria-label":e("note.label"),onChange:function(a){Na(a.target.value)}})),o("p",{className:"dssm-help"},e("note.help"))),X(),o("div",{className:"dssm-modal-actions"},ee(e("btn.cancel"),function(){j(null)},"outline"),ut.note?ee(e("note.clear"),function(){Na("")},"outline",b):null,ee(e("btn.confirm"),eo,"primary",b||!$r))))}return R&&typeof R=="object"&&R.type==="category-delete"&&De.push(o(ft,{key:"category-delete",title:e("confirm.category.title"),description:e("confirm.category.desc",{name:R.name}),closeLabel:e("btn.close"),onClose:function(){j(null)},footer:o(qa.Fragment,null,ee(e("btn.cancel"),function(){j(null)},"outline"),ee(e("category.delete"),function(){jt("/category-delete",{root:R.root,id:R.id,workspace:R.workspace},"category.deleted",{name:R.name})},"danger",b))},X())),o("section",{className:"dssm-section"},De)}var Ms=null;function gs(){var r=globalThis.__DSH_DIRECTORY_PICKER__;if(r&&typeof r.pick=="function"){var e=r.pick.bind(r);return function(){return e()}}return Ms}var Wo=new Set;function hs(r){if(!r||typeof r.getSnapshot!="function")return"";var e=r.getSnapshot(),m=e&&Array.isArray(e.items)?e.items:[];return m.map(function(p){return[p.workspaceId||"",p.path||"",p.title||""].join("\0")}).join(`
`)}var Qn=["slots","locale"];function Zn(r){if(Lr=r.locale,typeof r.inject=="function"){try{r.inject(["uiWorkspace"],function(B){var l=B.uiWorkspace;if(l&&typeof l.pickDirectory=="function"){var fe=l.pickDirectory.bind(l);Ms=function(){return fe()}}})}catch{}try{r.inject(["workspaces"],function(B){var l=B?.workspaces?.list;if(!(!l||typeof l.subscribe!="function")){var fe=typeof l.getSnapshot=="function",xe=hs(l),R=l.subscribe(function(){if(fe){var Y=hs(l);if(Y===xe)return;xe=Y}Wo.forEach(function(Ae){try{Ae()}catch{}})});typeof R=="function"&&(typeof B.effect=="function"?B.effect(function(){return R},"skills-manager: workspace list sync"):typeof r.effect=="function"&&r.effect(function(){return R},"skills-manager: workspace list sync"))}})}catch{}}r.effect(function(){return r.locale.register(Nt,Ra)});var e;let m=null,p=null,h=!1,y=!1;ls(r,function(){return r.locale.bind(Nt)("title")},function(){return y});let N=()=>{if(!(!h||m)&&!(e&&!e.isSettingsSectionEnabled()))try{let B=r.slots.register({name:"settings.section",id:"skills-manager",order:25,label:function(){return r.locale.bind(Nt)("title")},icon:"skill",locale:Nt},Fo);m=typeof B=="function"?B:()=>{}}catch(B){console.warn("skills-manager: register settings.section failed:",B),m=null}},b=()=>{if(m){try{m()}catch{}m=null}},z=()=>{if(p)return!0;try{let B=r.slots.register({name:"settings.section.icon",id:"skills-manager",locale:Nt},ns);return p=typeof B=="function"?B:()=>{},!0}catch(B){return console.warn("skills-manager: register settings.section.icon failed:",B),p=null,!1}},H=()=>{y&&(e&&!e.isSettingsSectionEnabled()||z())},A=()=>{let B=p;if(p=null,!!B)try{B()}catch{}},J=()=>{e?.isSettingsSectionEnabled?.()??!0?(N(),H()):(b(),A())};if(typeof r.slots?.inject=="function")try{r.slots.inject("settings.section.icon",function(){y=!0;let B=function(){y=!1,A()};return e&&!e.isSettingsSectionEnabled()||!z(),B})}catch(B){console.warn("skills-manager: inject settings.section.icon failed:",B)}r.slots.inject("settings.section",function(){h=!0;try{if(e&&!e.isSettingsSectionEnabled())return function(){h=!1,b()};let B=r.slots.register({name:"settings.section",id:"skills-manager",order:25,label:function(){return r.locale.bind(Nt)("title")},icon:"skill",locale:Nt},Fo);return m=typeof B=="function"?B:()=>{},B}catch(B){return console.warn("skills-manager: register settings.section failed:",B),function(){h=!1}}}),e=Vo(r,{callApi:Nr,headers:ta,renderPanel:function(B){return o(Fo,Object.assign({t:r.locale.bind(Nt)},B))},ns:Nt,onLocationChange:function(){J()}}),r.effect(function(){return function(){e&&typeof e.destroy=="function"&&(e.destroy(),e=void 0),A(),b()}},"skills-manager: sidebar entry cleanup")}module.exports.formatTrashTime=ws;module.exports.DICT=Ra;module.exports.translateError=se;module.exports.parseApiResponse=ks;module.exports.resolveApiUrl=zo;module.exports.resolveRepoBrand=Ps;module.exports.skillDeclaredInvocationKind=Qa;module.exports.isSkillEnabled=lo;module.exports.countKey=ea;module.exports.rootDisplayName=ze;module.exports.summarizeImportResult=xs;module.exports.normalizeSkillQuery=Ss;module.exports.matchSkillQuery=Ko;module.exports.filterSkills=vn;module.exports.visibleSkillRoots=qo;module.exports.scopeSkillRoots=Ls;module.exports.skillStatus=co;module.exports.countSkillStatuses=Cs;module.exports.sumEnabledDescriptionTokens=Rs;module.exports.currentSessionId=Is;module.exports.canToggleSource=Ns;module.exports.recoverModalFocus=Ts;module.exports.trapModalFocus=Cn;module.exports.inspectUploadSelection=As;module.exports.setupSidebarEntry=Vo;module.exports.apply=Zn;module.exports.inject=Qn;
return module.exports;
}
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
