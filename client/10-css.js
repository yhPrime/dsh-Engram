/* module: 10-css */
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
/* 0.42：经验页的视图切换条（列表/族/对象/冷档）。它是 .eng-content 内与页面片并列的兄弟节点，
   只吃一行高度，不参与 .eng-content > .eng-fill 那条高度契约。 */
.eng-view-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s-1); padding-bottom: var(--eng-s-2); flex: 0 0 auto; }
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
/* 分步回报：一格一步，最低步（决定整条 G）标出来。 */
.eng-step-rewards { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.eng-step-cell { min-width: 42px; padding: 1px 8px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); font-variant-numeric: tabular-nums; font-size: var(--eng-fs-micro); text-align: center; }
.eng-step-weak { color: var(--dsw-alias-state-error-primary, #e5484d); outline: 1px solid currentColor; outline-offset: -1px; }
.eng-src-line { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.eng-path-list { display: flex; flex-direction: column; gap: 4px; }
.eng-path-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
/* == 统一切换控件（0.43 D3）==
   0.42 之前同一个交互有四种外观（eng-chip / eng-tab / eng-subnav-item / eng-graph-filters）。
   现在只有 .eng-seg + .eng-seg-btn，靠 data-size 分两档密度：
     chip — 经验页视图条、关系图抽屉筛选（24px 胶囊）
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
/* 旧经验视图（回退）层：左上角标明当前口径，并提供回到记忆层 */
.eng-graph-layer-bar { position: absolute; top: var(--eng-s-3); left: var(--eng-s-3); z-index: var(--eng-z-card); display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s-1); }
.eng-graph-layer-tag { padding: 2px var(--eng-s-2); border: 1px solid var(--eng-tone-warn-fg); border-radius: var(--eng-r-full); background: var(--eng-tone-warn-bg); color: var(--eng-tone-warn-fg); font-size: var(--eng-fs-micro); }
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

