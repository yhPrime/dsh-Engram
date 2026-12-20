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
        // 93-composer-assist 的样式只在 conversation.composer.dock 的根类名下；拼在同一主题样式表里，不触碰宿主 DOM 结构。
        node.textContent = PANEL_CSS + (typeof COMPOSER_CSS === 'string' ? '\n' + COMPOSER_CSS : '')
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
        ...NAV.map(([id, label]) => ({ id: `go-${id}`, group: '前往', label, run: () => go(id) })),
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
