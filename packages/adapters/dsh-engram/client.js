// plan: K8c-2 Client bundle: real sidebar/main slots, Host View JSON binding and minimal Controls commands.
window.__ModuleLoader__.load({
  id: 'dsh-engram',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const THEME = { text: 'var(--dsw-alias-label-primary)', muted: 'var(--dsw-alias-label-secondary)', caption: 'var(--dsw-alias-label-caption)', background: 'var(--dsw-alias-bg-base)', panel: 'var(--dsw-alias-bg-layer-1)', raised: 'var(--dsw-alias-bg-layer-2)', card: 'var(--dsw-alias-card-fill)', border: 'var(--dsw-alias-border-l2)', borderStrong: 'var(--dsw-alias-border-l3)', accent: 'var(--dsw-alias-label-primary-bluish)' };
    const THEME_CSS = [
      '[data-engram-client] { --eng-bg: var(--dsw-alias-bg-base); --eng-surface-1: var(--dsw-alias-bg-layer-1); --eng-surface-2: var(--dsw-alias-bg-layer-2); --eng-card: var(--dsw-alias-card-fill); --eng-hover: var(--dsw-alias-card-fill-hover); --eng-ink: var(--dsw-alias-label-primary); --eng-ink-2: var(--dsw-alias-label-secondary); --eng-ink-3: var(--dsw-alias-label-caption); --eng-accent: var(--dsw-alias-label-primary-bluish); --eng-on-accent: var(--dsw-alias-label-primary-foreground); --eng-line: color-mix(in srgb, var(--eng-ink) 8%, transparent); --eng-host-border-2: var(--dsw-alias-border-l2); --eng-host-border-3: var(--dsw-alias-border-l3); --eng-accent-soft: color-mix(in srgb, var(--eng-accent) 8%, transparent); --eng-s1: 4px; --eng-s2: 8px; --eng-s3: 16px; --eng-s4: 20px; --eng-s5: 24px; --eng-s6: 32px; --eng-r-xs: 6px; --eng-r-sm: 8px; --eng-r-md: 10px; --eng-r-lg: 12px; --eng-r-xl: 14px; --eng-r-2xl: 16px; --eng-r-full: 999px; --eng-fs-caption: 11px; --eng-fs-meta: 12px; --eng-fs-body: 13px; --eng-fs-base: 14px; --eng-fs-title-sm: 16px; --eng-fs-title: 18px; --eng-fs-page: 22px; --eng-fs-display: 26px; --eng-fw-regular: 400; --eng-fw-medium: 500; --eng-fw-semibold: 600; --eng-fw-bold: 700; --eng-dur-fast: 120ms; --eng-dur-base: 140ms; --eng-font-sans: Inter, "Segoe UI", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Noto Sans SC", sans-serif; color: var(--eng-ink); font-size: 14px; line-height: 1.5; font-family: var(--eng-font-sans); font-variant-numeric: tabular-nums; }',
      '[data-engram-client] *, [data-engram-client] *::before, [data-engram-client] *::after { box-sizing: border-box; }',
      '.engram-shell { box-sizing: border-box; width: 100%; max-width: 1120px; margin: 0 auto; padding: var(--eng-s6); color: var(--eng-ink); background: var(--eng-bg); border: 0; border-radius: var(--eng-r-2xl); }',
      '.engram-hero { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: var(--eng-s3); margin-bottom: var(--eng-s4); }',
      '.engram-title { margin: 0; font-size: var(--eng-fs-display); line-height: 1.2; font-weight: var(--eng-fw-bold); letter-spacing: -0.02em; }',
      '.engram-subtitle { margin: var(--eng-s1) 0 0; color: var(--eng-ink-2); }',
      '.engram-overline { display: inline-flex; align-items: center; gap: var(--eng-s2); color: var(--eng-ink-3); font-size: var(--eng-fs-caption); font-weight: var(--eng-fw-semibold); letter-spacing: 0;  margin-bottom: var(--eng-s1); }',
      '.engram-overview { display: flex; flex-wrap: wrap; gap: var(--eng-s4); padding: var(--eng-s2) 0; margin-bottom: var(--eng-s2); }',
      '.engram-stat { display: flex; flex-direction: column; min-width: 74px; }',
      '.engram-stat strong { font-size: var(--eng-fs-page); font-weight: var(--eng-fw-semibold); line-height: 1.2; }',
      '.engram-stat span { color: var(--eng-ink-2); font-size: var(--eng-fs-caption); margin-top: var(--eng-s1); }',
      '.engram-tabs { display: flex; flex-wrap: wrap; gap: var(--eng-s1); margin-bottom: var(--eng-s4); border-bottom: 1px solid var(--eng-line); }',
      '.engram-workbench { padding-top: var(--eng-s1); }',
      '[data-engram-client] .engram-tab { border: 0; border-bottom: 0; border-radius: 0; background: transparent; color: var(--eng-ink-2); padding: var(--eng-s2) var(--eng-s3); font-weight: var(--eng-fw-medium); white-space: nowrap; }',
      '[data-engram-client] .engram-tab:hover { background: transparent; color: var(--eng-ink); }',
      '[data-engram-client] .engram-tab[aria-selected="true"] { color: var(--eng-ink);  font-weight: var(--eng-fw-semibold); }',
      '.engram-panel-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--eng-s2); margin-bottom: var(--eng-s3); }',
      '.engram-section-title { margin: 0; font-size: var(--eng-fs-title); line-height: 1.3; font-weight: var(--eng-fw-semibold); }',
      '.engram-muted { color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }',
      '.engram-caption { color: var(--eng-ink-3); font-size: var(--eng-fs-caption); }',
      '.engram-stack { display: grid; gap: var(--eng-s3); }',
      '.engram-grid { display: grid; gap: var(--eng-s2); grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); }',
      '.engram-card { padding: var(--eng-s3); border: 0; border-radius: var(--eng-r-lg); background: var(--eng-card); }',
      '.engram-card-title { font-weight: var(--eng-fw-semibold); font-size: var(--eng-fs-base); margin: 0 0 var(--eng-s1); line-height: 1.4; }',
      '.engram-row { display: flex; align-items: flex-start; gap: var(--eng-s2); }',
      '.engram-row-main { min-width: 0; flex: 1; }',
      '.engram-badge { display: inline-flex; align-items: center; border: 0; border-radius: var(--eng-r-full); padding: var(--eng-s1) var(--eng-s2); color: var(--eng-ink-2); font-size: var(--eng-fs-caption); line-height: 1.6; white-space: nowrap; }',
      '.engram-badge-accent { color: var(--eng-ink);  }',
      '.engram-dot { width: 8px; height: 8px; border-radius: var(--eng-r-full); display: inline-block; flex: none; margin-top: var(--eng-s1); background: var(--eng-ink-3); }',
      '.engram-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s2); margin-bottom: var(--eng-s2); }',
      '.engram-segmented { display: inline-flex; gap: var(--eng-s1); padding: var(--eng-s1); border-radius: var(--eng-r-md); background: var(--eng-surface-2); border: 0; }',
      '[data-engram-client] .engram-segmented button {  background: transparent; padding: var(--eng-s1) var(--eng-s2); }',
      '[data-engram-client] .engram-segmented button[aria-pressed="true"] { background: var(--eng-surface-1);  font-weight: var(--eng-fw-semibold); }',
      '.engram-chip-row { display: flex; flex-wrap: wrap; gap: var(--eng-s2); margin: var(--eng-s2) 0 0; padding: 0; list-style: none; }',
      '.engram-canvas-wrap { overflow: hidden; border: 0; border-radius: var(--eng-r-lg); background: var(--eng-surface-2); }',
      '.engram-canvas-wrap canvas { display: block; width: 100%; height: auto; touch-action: manipulation; }',
      '.engram-legend { display: flex; flex-wrap: wrap; gap: var(--eng-s2) var(--eng-s3); margin: var(--eng-s2) 0 0; padding: 0; list-style: none; font-size: var(--eng-fs-meta); }',
      '.engram-swatch { width: 9px; height: 9px; border-radius: var(--eng-r-full); display: inline-block; margin-right: var(--eng-s1); vertical-align: -1px; }',
      '.engram-detail { margin-top: var(--eng-s2); padding: var(--eng-s3); border: 0; border-radius: var(--eng-r-lg); background: var(--eng-surface-1); }',
      '.engram-timeline { position: relative; margin: 0; padding: 0; list-style: none; }',
      '.engram-timeline-item { position: relative; padding: 0 0 var(--eng-s3) var(--eng-s4); border-left: 1px solid var(--eng-line); margin-left: var(--eng-s1); }',
      '.engram-timeline-item:last-child { padding-bottom: 0; }',
      '.engram-timeline-item .engram-dot { position: absolute; left: -4.5px; top: 6px; }',
      '.engram-time { font-variant-numeric: tabular-nums; color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }',
      '.engram-code { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: var(--eng-fs-caption); color: var(--eng-ink-2); overflow-wrap: anywhere; }',
      '.engram-form { display: grid; gap: var(--eng-s2); margin: var(--eng-s2) 0; padding: var(--eng-s2); border: 0; border-radius: var(--eng-r-md); background: var(--eng-surface-2); }',
      '.engram-divider { height: 1px; background: var(--eng-line); margin: var(--eng-s3) 0; border: 0; }',
      '.engram-empty { padding: var(--eng-s6) var(--eng-s3); text-align: center; color: var(--eng-ink-2); border: 0; border-radius: var(--eng-r-lg); }',
      '[data-engram-client] button { font: inherit; color: var(--eng-ink); background: var(--eng-card); border: 0; border-radius: var(--eng-r-sm); padding: var(--eng-s1) var(--eng-s2); cursor: pointer; }',
      '[data-engram-client] button:hover:not(:disabled) { background: var(--eng-hover); }',
      '[data-engram-client] button:disabled { opacity: 0.5; cursor: not-allowed; }',
      '[data-engram-client] button[aria-pressed="true"] {  color: var(--eng-ink); }',
      '[data-engram-client] input, [data-engram-client] textarea, [data-engram-client] select { font: inherit; color: var(--eng-ink); background: var(--eng-surface-2); border: 0; border-radius: var(--eng-r-xs); }',
      '[data-engram-client] input::placeholder, [data-engram-client] textarea::placeholder { color: var(--eng-ink-3); }',
      '[data-engram-client] select option { color: var(--eng-ink); background: var(--eng-surface-2); }',
      '[data-engram-client] :focus-visible { outline: 2px solid var(--eng-accent); outline-offset: 2px; }',
      '@media (max-width: 640px) { .engram-shell { padding: var(--eng-s3); border-radius: var(--eng-r-lg); } .engram-tabs { overflow-x: auto; flex-wrap: nowrap; } .engram-title { font-size: var(--eng-fs-page); } }',
      /* Visual system refresh: matured legacy shell cues, implemented with host tokens only. */
      '.engram-shell { max-width: 1240px; padding: var(--eng-s6); border-radius: var(--eng-r-2xl); background: var(--eng-bg); }',
      '.engram-hero { align-items: center; margin-bottom: var(--eng-s5); }',
      '.engram-overline { gap: var(--eng-s2); margin-bottom: var(--eng-s2); letter-spacing: 0; }',
      '.engram-overline > span:first-child { width: 28px !important; height: 28px !important; border: 0 !important; border-radius: var(--eng-r-md) !important; color: var(--eng-ink); background: var(--eng-surface-2); font-size: var(--eng-fs-caption) !important; letter-spacing: 0; }',
      '.engram-title { font-size: var(--eng-fs-display); line-height: 1.15; font-weight: var(--eng-fw-bold); letter-spacing: -0.035em; }',
      '.engram-subtitle { margin-top: var(--eng-s2); font-size: var(--eng-fs-body); line-height: 1.6; }',
      '.engram-hero > button, .engram-hero-actions > button { display: inline-flex; align-items: center; gap: var(--eng-s1); min-height: 34px; padding: var(--eng-s1) var(--eng-s3); border-radius: var(--eng-r-md); background: var(--eng-surface-1);  }',
      '.engram-tabs { flex-wrap: nowrap; gap: var(--eng-s1); margin-bottom: var(--eng-s4); padding: var(--eng-s1); overflow-x: auto; border: 0; border-bottom: 1px solid var(--eng-line); border-radius: 0; background: color-mix(in srgb, var(--eng-surface-1) 86%, transparent); scrollbar-width: thin; }',
      '[data-engram-client] .engram-tab { flex: 1 1 0; min-height: 36px; padding: var(--eng-s2) var(--eng-s2); border: 0; border-radius: var(--eng-r-lg); font-size: var(--eng-fs-body); transition: background var(--eng-dur-base) ease, color var(--eng-dur-base) ease; }',
      '[data-engram-client] .engram-tab:hover { background: color-mix(in srgb, var(--eng-ink) 6%, transparent); }',
      '[data-engram-client] .engram-tab[aria-selected="true"] { background: var(--eng-surface-1); border-bottom: 2px solid var(--eng-accent); color: var(--eng-ink); font-weight: var(--eng-fw-semibold); }',
      '.engram-panel-head { align-items: center; gap: var(--eng-s3); margin-bottom: var(--eng-s4); }',
      '.engram-section-title { font-size: var(--eng-fs-title); line-height: 1.35; font-weight: var(--eng-fw-bold); letter-spacing: -0.012em; }',
      '.engram-muted { font-size: var(--eng-fs-meta); line-height: 1.65; }',
      '.engram-card { padding: var(--eng-s4);  border-radius: var(--eng-r-xl); background: color-mix(in srgb, var(--eng-card) 82%, var(--eng-surface-1));  }',
      '.engram-card-title { font-size: var(--eng-fs-base); line-height: 1.45; font-weight: var(--eng-fw-semibold); }',
      '.engram-badge { padding: var(--eng-s1) var(--eng-s2);  background: color-mix(in srgb, var(--eng-surface-2) 70%, transparent); font-size: var(--eng-fs-caption); font-weight: var(--eng-fw-medium); letter-spacing: 0; }',
      '.engram-badge-accent { color: var(--eng-ink);  background: color-mix(in srgb, var(--eng-ink) 10%, transparent); }',
      '.engram-toolbar { gap: var(--eng-s2); margin-bottom: var(--eng-s3); }',
      '.engram-segmented { gap: var(--eng-s1); padding: var(--eng-s1); border-radius: var(--eng-r-lg); background: color-mix(in srgb, var(--eng-surface-2) 88%, var(--eng-bg)); }',
      '[data-engram-client] .engram-segmented button { min-height: 28px; padding: var(--eng-s1) var(--eng-s2); border-radius: var(--eng-r-sm); font-size: var(--eng-fs-meta); color: var(--eng-ink-2); }',
      '[data-engram-client] .engram-segmented button[aria-pressed="true"] { color: var(--eng-accent); background: var(--eng-surface-1); font-weight: var(--eng-fw-semibold); }',
      '.engram-canvas-wrap { border-radius: var(--eng-r-2xl);  background: var(--eng-surface-2);  }',
      '.engram-legend { gap: var(--eng-s2) var(--eng-s3); padding-top: var(--eng-s1); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }',
      '.engram-detail { margin-top: var(--eng-s3); padding: var(--eng-s3) var(--eng-s4); border-radius: var(--eng-r-xl);  background: var(--eng-surface-1); }',
      '.engram-form { gap: var(--eng-s2); margin: var(--eng-s2) 0; padding: var(--eng-s3); border-radius: var(--eng-r-lg); background: var(--eng-surface-1);  }',
      '.engram-code { padding: var(--eng-s1) var(--eng-s1); border-radius: var(--eng-r-xs); background: color-mix(in srgb, var(--eng-surface-2) 82%, transparent); }',
      '.engram-empty { padding: var(--eng-s6) var(--eng-s4); border-radius: var(--eng-r-xl);  background: color-mix(in srgb, var(--eng-surface-2) 55%, transparent); line-height: 1.65; }',
      '[data-engram-client] button { min-height: 30px; padding: var(--eng-s1) var(--eng-s2); border-radius: var(--eng-r-md); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-medium); background: color-mix(in srgb, var(--eng-card) 90%, var(--eng-surface-1));  transition: background var(--eng-dur-fast) ease, border-color var(--eng-dur-fast) ease, color var(--eng-dur-fast) ease; }',
      '[data-engram-client] button:hover:not(:disabled) {  }',
      '[data-engram-client] button[aria-pressed="true"] { color: var(--eng-ink);  background: color-mix(in srgb, var(--eng-ink) 9%, var(--eng-surface-1)); }',
      '[data-engram-client] input, [data-engram-client] textarea, [data-engram-client] select { min-height: 32px; padding: var(--eng-s1) var(--eng-s2); border-radius: var(--eng-r-sm); transition: border-color var(--eng-dur-fast) ease; }',
      '[data-engram-client] input:focus-visible, [data-engram-client] textarea:focus-visible, [data-engram-client] select:focus-visible { outline-offset: 2px; }',
      '.engram-row { gap: var(--eng-s2); }',
      '.engram-stack { gap: var(--eng-s3); }',
      '.engram-hero > div:first-child { min-width: 0; }',
      '@media (max-width: 760px) { .engram-shell { padding: var(--eng-s4); border-radius: var(--eng-r-2xl); } .engram-title { font-size: var(--eng-fs-display); } [data-engram-client] .engram-tab { flex: 0 0 auto; min-width: 88px; } .engram-hero { align-items: flex-start; } }',
      /* Layout containment: header and tabs stay fixed; workbench content scrolls inside the host pane. */
      '.engram-shell { height: 100%; max-height: 100%; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }',
      '.engram-hero, .engram-tabs { flex: 0 0 auto; }',
      '.engram-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scrollbar-gutter: stable; padding: var(--eng-s1) var(--eng-s2) var(--eng-s6) var(--eng-s1); margin-right: calc(var(--eng-s2) * -1); }',
      '.engram-scroll::-webkit-scrollbar { width: 10px; }',
      '.engram-scroll::-webkit-scrollbar-thumb { border: 0; border-radius: var(--eng-r-full); background: color-mix(in srgb, var(--eng-ink-3) 48%, transparent); background-clip: padding-box; }',
      '.engram-scroll::-webkit-scrollbar-track { background: transparent; }',
      '.engram-star-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--eng-s2); }',
      '.engram-star-types { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1) var(--eng-s2); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }',
      '.engram-type-legend { display: inline-flex; align-items: center; gap: var(--eng-s1); }',
      '.engram-canvas-wrap { position: relative; }',
      '.engram-detail.engram-detail-overlay { position: absolute; right: 16px; bottom: 16px; z-index: 2; width: min(350px, calc(100% - 32px)); max-height: 54%; overflow: auto; margin: 0; background: color-mix(in srgb, var(--eng-surface-1) 88%, transparent);  }',
      '.engram-detail-empty { color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }',
      '.engram-star-hint { margin: var(--eng-s2) 0 0; color: var(--eng-ink-3); font-size: var(--eng-fs-caption); }',
      '.engram-detail.engram-detail-overlay { position: absolute; right: var(--eng-s3); bottom: var(--eng-s3); z-index: 2; width: min(350px, calc(100% - 32px)); max-height: 54%; overflow: auto; margin: 0; background: var(--eng-surface-1); }',
      '@media (prefers-reduced-motion: reduce) { [data-engram-client] button, [data-engram-client] input, [data-engram-client] textarea, [data-engram-client] select, [data-engram-client] .engram-tab { transition: none; } }',
      /* m8-P4 dual-form navigation: top bar or side rail, position preference and the reserved star slot. */
      '.engram-shell { container-type: inline-size; container-name: engram; }',
      '.engram-topline { display: flex; align-items: flex-start; gap: var(--eng-s3); flex: 0 0 auto; min-width: 0; }',
      '.engram-star-slot { flex: 0 0 auto; width: 36px; height: 36px; border-radius: var(--eng-r-md); }',
      '.engram-hero { flex: 1 1 auto; min-width: 0; }',
      '.engram-hero-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--eng-s2); min-width: 0; }',
      '.engram-nav-notice { flex: 0 0 auto; margin-bottom: var(--eng-s2); padding: var(--eng-s2) var(--eng-s3); border-radius: var(--eng-r-md); background: var(--eng-surface-1); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }',
      '.engram-body { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; min-width: 0; }',
      '.engram-nav { display: flex; flex-direction: column; flex: 0 0 auto; min-width: 0; }',
      '.engram-tabs[aria-orientation="horizontal"] { backdrop-filter: blur(12px); }',
      '.engram-tabs[aria-orientation="vertical"] { flex-direction: column; flex-wrap: nowrap; width: 56px; margin-bottom: 0; padding: var(--eng-s1); gap: var(--eng-s1); overflow-x: hidden; overflow-y: auto; border: 0; border-radius: var(--eng-r-xl); background: var(--eng-surface-1); flex: 0 0 auto; align-self: stretch; min-height: 0; }',
      '.engram-tab { position: relative; display: inline-flex; align-items: center; justify-content: center; gap: var(--eng-s1); }',
      '[data-engram-client] .engram-tabs[aria-orientation="vertical"] .engram-tab { flex: 0 0 auto; width: 100%; min-width: 0; justify-content: center; border-bottom: 0; padding: var(--eng-s2) var(--eng-s1); }',
      '.engram-tab-label { display: inline-block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }',
      '[data-engram-client] .engram-tabs[aria-orientation="vertical"] .engram-tab-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }',
      '[data-engram-client] .engram-tabs[aria-orientation="vertical"] .engram-tab[aria-selected="true"]::before { content: ""; position: absolute; inset-inline-start: 0; top: var(--eng-s2); bottom: var(--eng-s2); width: 3px; border-radius: var(--eng-r-full); background: var(--eng-accent); }',
      '[data-engram-nav-expanded="true"] .engram-tabs[aria-orientation="vertical"] { width: 184px; }',
      '[data-engram-nav-expanded="true"] .engram-tabs[aria-orientation="vertical"] .engram-tab { justify-content: flex-start; }',
      '[data-engram-nav-expanded="true"] .engram-tabs[aria-orientation="vertical"] .engram-tab-label { position: static; width: auto; height: auto; overflow: visible; clip-path: none; white-space: nowrap; }',
      '[data-engram-nav-position="left"] .engram-body { flex-direction: row; gap: var(--eng-s3); align-items: stretch; }',
      '.engram-nav-expand { display: inline-flex; align-items: center; justify-content: center; align-self: flex-start; flex: 0 0 auto; width: 100%; min-height: 30px; padding: var(--eng-s1); border-radius: var(--eng-r-md); }',
      '[data-engram-nav-position="top"] .engram-nav-expand { display: none; }',
      '.engram-scroll { min-width: 0; }',
      '@container engram (max-width: 760px) { [data-engram-nav-expanded="true"] .engram-tabs[aria-orientation="vertical"] { width: 48px; } .engram-tabs[aria-orientation="vertical"] { width: 48px; } [data-engram-client] .engram-tabs[aria-orientation="vertical"] .engram-tab-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } [data-engram-nav-expanded="true"] .engram-tabs[aria-orientation="vertical"] .engram-tab-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } [data-engram-client] .engram-tabs[aria-orientation="vertical"] .engram-tab { flex: 0 0 auto; min-width: 0; } [data-engram-client] .engram-tabs[aria-orientation="horizontal"] .engram-tab { flex: 0 0 auto; min-width: 88px; } }',
      /* m8-P6 registry navigation groups: wrappers are layout-transparent; group labels are visual section headers, not tabs. */
      '.engram-nav-group { display: contents; }',
      '.engram-nav-group-label { align-self: center; padding: var(--eng-s1) var(--eng-s2); color: var(--eng-ink-3); font-size: var(--eng-fs-caption); font-weight: var(--eng-fw-semibold); white-space: nowrap; }',
      '[data-engram-client] .engram-tabs[aria-orientation="vertical"] .engram-nav-group-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }',
      '[data-engram-nav-expanded="true"] .engram-tabs[aria-orientation="vertical"] .engram-nav-group-label { position: static; width: auto; height: auto; overflow: visible; clip-path: none; white-space: nowrap; }',
      '@container engram (max-width: 760px) { [data-engram-nav-expanded="true"] .engram-tabs[aria-orientation="vertical"] .engram-nav-group-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } }',
      /* m8.1 shell unification: compact single-row header, two navigation positions, entry/layout follow the menu. */
      '.engram-shell { position: relative; padding: var(--eng-s4) var(--eng-s6) var(--eng-s3); }',
      '.engram-topline { align-items: center; }',
      '.engram-hero { flex-wrap: nowrap; align-items: center; gap: var(--eng-s2); margin-bottom: var(--eng-s3); }',
      '.engram-hero-copy { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--eng-s1) var(--eng-s2); min-width: 0; }',
      '.engram-hero-copy .engram-overline { margin-bottom: 0; }',
      '.engram-hero-copy .engram-subtitle { margin-top: 0; }',
      '.engram-hero-actions { flex: 0 0 auto; }',
      '@container engram (max-width: 760px) { .engram-shell { padding: var(--eng-s3); } .engram-hero { flex-wrap: wrap; align-items: center; } .engram-hero-copy { flex: 1 1 auto; } .engram-title { font-size: var(--eng-fs-page); } }',
      '.engram-nav-star { display: flex; align-items: center; justify-content: center; flex: 0 0 36px; width: 36px; }',
      '[data-engram-nav-position="left"] .engram-nav-star { flex: 0 0 auto; width: 100%; }',
      '.engram-nav-option-label { display: inline; }',
      '[data-engram-nav-position="top"] .engram-nav { flex-direction: row; align-items: center; gap: var(--eng-s2); min-width: 0; margin-bottom: var(--eng-s4); }',
      '[data-engram-nav-position="top"] .engram-nav .engram-tabs { flex: 1 1 auto; min-width: 0; margin-bottom: 0; }',
      '[data-engram-nav-position="left"] .engram-nav { align-self: stretch; }',
      '.engram-nav-layout { flex: 0 0 auto; align-self: flex-end; }',
      '[data-engram-nav-position="top"] .engram-nav-layout { align-self: center; }',
      '[data-engram-nav-position="left"][data-engram-nav-expanded="false"] .engram-nav-layout { flex-direction: column; align-self: center; }',
      '[data-engram-nav-position="left"][data-engram-nav-expanded="false"] .engram-nav-option-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }',
      '[data-engram-nav-position="left"] .engram-nav-layout { margin-top: auto; }',
      '@container engram (max-width: 760px) { [data-engram-nav-position="left"] .engram-nav-option-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; } [data-engram-nav-position="left"] .engram-nav-layout { flex-direction: column; align-self: center; } }',
    ].join('\n');
    const WORKBENCH_CSS = [
      '[data-engram-client] .ew-studio { display: flex; flex-direction: column; gap: var(--eng-s4); padding-bottom: var(--eng-s2); }',
      '[data-engram-client] .ew-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: var(--eng-s3); }',
      '[data-engram-client] .ew-eyebrow { margin: 0 0 var(--eng-s2); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-bold); letter-spacing: 0;  }',
      '[data-engram-client] .ew-title { margin: 0; font-size: var(--eng-fs-display); line-height: 1.22; font-weight: var(--eng-fw-bold); letter-spacing: -.025em; }',
      '[data-engram-client] .ew-lead { margin: var(--eng-s2) 0 0; max-width: 650px; color: var(--eng-ink-2); font-size: var(--eng-fs-body); line-height: 1.65; }',
      '[data-engram-client] .ew-segments { display: inline-flex; flex-wrap: wrap; gap: var(--eng-s1); align-self: flex-start; padding: var(--eng-s1); border: 0; border-radius: var(--eng-r-lg); background: color-mix(in srgb, var(--eng-surface-2) 76%, transparent); }',
      '[data-engram-client] .ew-segment { min-height: 32px; padding: var(--eng-s1) var(--eng-s3); border: 0; border-radius: var(--eng-r-md); background: transparent; color: var(--eng-ink-2); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-semibold); }',
      '[data-engram-client] .ew-segment:hover:not(:disabled) { background: color-mix(in srgb, var(--eng-surface-1) 58%, transparent);  }',
      '[data-engram-client] .ew-segment[aria-selected="true"] { background: var(--eng-surface-1);  color: var(--eng-ink);  }',
      '[data-engram-client] .ew-count { margin-left: var(--eng-s1); font-size: var(--eng-fs-meta); font-variant-numeric: tabular-nums; opacity: .62; }',
      '[data-engram-client] .ew-tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s2); }',
      '[data-engram-client] .ew-search { flex: 1 1 220px; max-width: 340px; min-width: 160px; padding-left: var(--eng-s2); background: color-mix(in srgb, var(--eng-surface-2) 55%, transparent); }',
      '[data-engram-client] .ew-btn { min-height: 34px; padding: var(--eng-s1) var(--eng-s3); border-radius: var(--eng-r-md); font-weight: var(--eng-fw-semibold); }',
      '[data-engram-client] .ew-btn-primary { border: 0; color: var(--dsw-alias-label-primary-foreground); background: var(--eng-accent); }',
      '[data-engram-client] .ew-btn-primary:hover:not(:disabled) { filter: brightness(1.06); }',
      '[data-engram-client] .ew-btn-quiet {  background: transparent; color: var(--eng-ink-2); padding-inline: 8px; }',
      '[data-engram-client] .ew-btn-danger { color: var(--eng-ink); background: transparent;  }',
      '[data-engram-client] .ew-split { display: grid; grid-template-columns: minmax(255px, 330px) minmax(0, 1fr); align-items: start; gap: var(--eng-s4); }',
      '[data-engram-client] .ew-list { overflow: hidden; border: 0; border-radius: var(--eng-r-2xl); background: color-mix(in srgb, var(--eng-surface-1) 72%, transparent); }',
      '[data-engram-client] .ew-list-head { display: flex; justify-content: space-between; align-items: center; padding: var(--eng-s2) var(--eng-s3) var(--eng-s2); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-bold); letter-spacing: 0;  }',
      '[data-engram-client] .ew-list-head span:last-child { letter-spacing: 0; font-weight: var(--eng-fw-medium); }',
      '[data-engram-client] .ew-list-empty { padding: var(--eng-s5) var(--eng-s3) var(--eng-s6); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.7; }',
      '[data-engram-client] .ew-row { position: relative; display: block; width: 100%; min-height: 0; padding: var(--eng-s3) var(--eng-s3) var(--eng-s3) var(--eng-s4); text-align: left; border: 0; border-top: 1px solid var(--eng-line); border-radius: 0; background: transparent; color: var(--eng-ink); transition: background-color .15s ease, color .15s ease; }',
      '[data-engram-client] .ew-row:hover:not(:disabled) {  background: color-mix(in srgb, var(--eng-surface-2) 62%, transparent); }',
      '[data-engram-client] .ew-row[aria-pressed="true"] { background: color-mix(in srgb, var(--eng-ink) 7%, transparent); }',
      '[data-engram-client] .ew-row[aria-pressed="true"]::before { content: ""; position: absolute; left: 0; top: 12px; bottom: 12px; width: 3px; border-radius: 0 var(--eng-r-xs) var(--eng-r-xs) 0; background: var(--eng-accent); }',
      '[data-engram-client] .ew-row-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--eng-fs-body); font-weight: var(--eng-fw-semibold); letter-spacing: -.01em; line-height: 1.45; }',
      '[data-engram-client] .ew-row-desc { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; margin-top: var(--eng-s1); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.55; }',
      '[data-engram-client] .ew-row-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1) var(--eng-s2); margin-top: var(--eng-s2); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); }',
      '[data-engram-client] .ew-pill { display: inline-flex; align-items: center; gap: var(--eng-s1); padding: var(--eng-s1) var(--eng-s2); border: 0; border-radius: var(--eng-r-full); color: var(--eng-ink-2); background: color-mix(in srgb, var(--eng-surface-2) 70%, transparent); font-size: var(--eng-fs-meta); line-height: 1.55; white-space: nowrap; }',
      '[data-engram-client] .ew-pill::before { content: ""; width: 5px; height: 5px; border-radius: var(--eng-r-full); background: currentColor; opacity: .65; }',
      '[data-engram-client] .ew-pill-accent { color: var(--eng-ink);  background: color-mix(in srgb, var(--eng-ink) 7%, transparent); }',
      '[data-engram-client] .ew-pill-strong { color: var(--eng-ink); background: color-mix(in srgb, var(--eng-ink) 6%, transparent); }',
      '[data-engram-client] .ew-pill-quiet { color: var(--eng-ink-3); }',
      '[data-engram-client] .ew-pill-quiet::before { display: none; }',
      '[data-engram-client] .ew-review { min-width: 0; overflow: visible; border: 0; border-radius: var(--eng-r-2xl); background: var(--eng-surface-1);  }',
      '[data-engram-client] .ew-review-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--eng-s3); padding: var(--eng-s5) var(--eng-s5) var(--eng-s3); }',
      '[data-engram-client] .ew-review-title { margin: var(--eng-s2) 0 0; font-size: var(--eng-fs-page); line-height: 1.3; font-weight: var(--eng-fw-bold); letter-spacing: -.02em; overflow-wrap: anywhere; }',
      '[data-engram-client] .ew-review-sub { margin: var(--eng-s1) 0 0; color: var(--eng-ink-2); font-size: var(--eng-fs-body); line-height: 1.6; }',
      '[data-engram-client] .ew-review-body { padding: 0 var(--eng-s5) var(--eng-s5); }',
      '[data-engram-client] .ew-when { margin: var(--eng-s1) 0 var(--eng-s4); padding: var(--eng-s2) var(--eng-s3) var(--eng-s2) var(--eng-s3); border-left: 0; border-radius: 0 var(--eng-r-md) var(--eng-r-md) 0; background: color-mix(in srgb, var(--eng-ink) 6%, transparent); }',
      '[data-engram-client] .ew-micro { display: block; margin-bottom: var(--eng-s1); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-bold); letter-spacing: 0;  }',
      '[data-engram-client] .ew-when p { margin: 0; font-size: var(--eng-fs-body); line-height: 1.6; }',
      '[data-engram-client] .ew-doc { color: var(--eng-ink); font-size: var(--eng-fs-body); line-height: 1.72; overflow-wrap: anywhere; }',
      '[data-engram-client] .ew-doc h3 { margin: var(--eng-s4) 0 var(--eng-s1); font-size: var(--eng-fs-title-sm); line-height: 1.4; font-weight: var(--eng-fw-bold); letter-spacing: -.01em; }',
      '[data-engram-client] .ew-doc h4 { margin: var(--eng-s3) 0 var(--eng-s1); font-size: var(--eng-fs-base); line-height: 1.4; font-weight: var(--eng-fw-semibold); }',
      '[data-engram-client] .ew-doc p { margin: var(--eng-s2) 0; white-space: pre-wrap; }',
      '[data-engram-client] .ew-doc ul { margin: var(--eng-s2) 0 var(--eng-s2); padding-left: var(--eng-s4); }',
      '[data-engram-client] .ew-doc ol { margin: var(--eng-s2) 0 var(--eng-s2); padding-left: var(--eng-s4); }',
      '[data-engram-client] .ew-doc li { margin: var(--eng-s1) 0; padding-left: var(--eng-s1); }',
      '[data-engram-client] .ew-doc pre { margin: var(--eng-s2) 0; padding: var(--eng-s2) var(--eng-s3); overflow: auto; border: 0; border-radius: var(--eng-r-md); background: color-mix(in srgb, var(--eng-bg) 72%, var(--eng-surface-2)); font: var(--eng-fs-meta)/1.62 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; }',
      '[data-engram-client] .ew-meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--eng-s3) var(--eng-s5); margin: var(--eng-s5) var(--eng-s5) 0; padding-top: var(--eng-s3); border-top: 1px solid var(--eng-line); }',
      '[data-engram-client] .ew-meta-value { color: var(--eng-ink); font-size: var(--eng-fs-meta); line-height: 1.55; overflow-wrap: anywhere; }',
      '[data-engram-client] .ew-actionbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s2); padding: var(--eng-s3) var(--eng-s5); border-top: 1px solid var(--eng-line); border-radius: 0 0 var(--eng-r-2xl) var(--eng-r-2xl); background: var(--eng-surface-1); }',
      '[data-engram-client] .ew-doc code { padding: var(--eng-s1) var(--eng-s1); border-radius: var(--eng-r-xs); background: color-mix(in srgb, var(--eng-ink) 7%, transparent); font: var(--eng-fs-meta)/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }',
      '[data-engram-client] .ew-confirmer { margin: 0 var(--eng-s5) var(--eng-s3);  background: var(--eng-surface-1); }',
      '[data-engram-client] .ew-actionbar .ew-reviewer { display: inline-flex; align-items: center; gap: var(--eng-s2); margin-right: var(--eng-s1); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }',
      '[data-engram-client] .ew-reviewer input { width: 128px; min-height: 30px; }',
      '[data-engram-client] .ew-action-note { color: var(--eng-ink-3); font-size: var(--eng-fs-meta); margin-right: auto; }',
      '[data-engram-client] .ew-block { margin: 0 var(--eng-s5) var(--eng-s4); padding-top: var(--eng-s3); border-top: 1px solid var(--eng-line); }',
      '[data-engram-client] .ew-timeline { display: grid; gap: var(--eng-s2); margin: var(--eng-s2) 0 0; padding: 0; list-style: none; }',
      '[data-engram-client] .ew-timeline li { display: grid; grid-template-columns: 92px minmax(0,1fr); gap: var(--eng-s2); font-size: var(--eng-fs-meta); line-height: 1.6; color: var(--eng-ink-2); }',
      '[data-engram-client] .ew-timeline time { color: var(--eng-ink-3); font-variant-numeric: tabular-nums; font-size: var(--eng-fs-meta); }',
      '[data-engram-client] .ew-strong { color: var(--eng-ink); font-weight: var(--eng-fw-semibold); }',
      '[data-engram-client] .ew-editor { padding: var(--eng-s4) var(--eng-s4) var(--eng-s3); border: 0; border-radius: var(--eng-r-2xl); background: color-mix(in srgb, var(--eng-surface-1) 88%, transparent); }',
      '[data-engram-client] .ew-editor-title { margin: 0 0 var(--eng-s1); font-size: var(--eng-fs-base); font-weight: var(--eng-fw-bold); }',
      '[data-engram-client] .ew-editor-hint { margin: 0 0 var(--eng-s3); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.6; }',
      '[data-engram-client] .ew-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: var(--eng-s2) var(--eng-s3); }',
      '[data-engram-client] .ew-field { display: grid; gap: var(--eng-s1); min-width: 0; color: var(--eng-ink-2); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-medium); }',
      '[data-engram-client] .ew-field-wide { grid-column: 1 / -1; }',
      '[data-engram-client] .ew-field input, [data-engram-client] .ew-field textarea { width: 100%; min-width: 0; }',
      '[data-engram-client] .ew-field textarea { min-height: 150px; line-height: 1.6; resize: vertical; }',
      '[data-engram-client] .ew-form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s2); margin-top: var(--eng-s3); }',
      '[data-engram-client] .ew-notice { padding: var(--eng-s3) var(--eng-s3); border: 0; border-radius: var(--eng-r-lg); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.65; background: color-mix(in srgb, var(--eng-surface-2) 46%, transparent); }',
      '[data-engram-client] .ew-notice strong { display: block; margin-bottom: var(--eng-s1); color: var(--eng-ink); }',
      '[data-engram-client] .ew-skel { height: 11px; margin: var(--eng-s2) 0; border-radius: var(--eng-r-xs); background: var(--eng-surface-1); }',
      '[data-engram-client] .ew-row:focus-visible, [data-engram-client] .ew-segment:focus-visible, [data-engram-client] .ew-btn:focus-visible { outline-offset: 2px; }',
      '@media (max-width: 980px) { [data-engram-client] .ew-split { grid-template-columns: minmax(0, 1fr); } [data-engram-client] .ew-list { max-height: 300px; overflow-y: auto; } }',
      '[data-engram-client] .ew-actionbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s2); padding: var(--eng-s3) var(--eng-s5); border-top: 1px solid var(--eng-line); border-radius: 0 0 var(--eng-r-2xl) var(--eng-r-2xl); background: var(--eng-surface-1); }',
      '@media (prefers-reduced-motion: reduce) { [data-engram-client] .ew-row, [data-engram-client] .ew-segment, [data-engram-client] .ew-btn { transition: none; } }',
      '[data-engram-client] .ew-origin-summary { margin: var(--eng-s2) 0 0; color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.6; }',
      "[data-engram-client] .wb-page { display: flex; flex-direction: column; gap: var(--eng-s4); padding-bottom: var(--eng-s2); min-width: 0; }",
      "[data-engram-client] .wb-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: var(--eng-s3); }",
      "[data-engram-client] .wb-eyebrow { margin: 0 0 var(--eng-s2); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-bold); letter-spacing: 0;  }",
      "[data-engram-client] .wb-title { margin: 0; font-size: var(--eng-fs-display); line-height: 1.22; font-weight: var(--eng-fw-bold); letter-spacing: -.025em; }",
      "[data-engram-client] .wb-lead { margin: var(--eng-s2) 0 0; max-width: 680px; color: var(--eng-ink-2); font-size: var(--eng-fs-body); line-height: 1.65; }",
      "[data-engram-client] .wb-headmeta { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: var(--eng-s2); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-pill { display: inline-flex; align-items: center; gap: var(--eng-s1); padding: var(--eng-s1) var(--eng-s2); border: 0; border-radius: var(--eng-r-full); color: var(--eng-ink-2); background: color-mix(in srgb, var(--eng-surface-2) 68%, transparent); font-size: var(--eng-fs-meta); line-height: 1.55; white-space: nowrap; max-width: 100%; overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-pill-accent { color: var(--eng-ink);  background: color-mix(in srgb, var(--eng-ink) 8%, transparent); }",
      "[data-engram-client] .wb-pill-danger { color: var(--eng-ink);  background: color-mix(in srgb, var(--eng-ink) 8%, transparent); }",
      "[data-engram-client] .wb-pill-quiet { color: var(--eng-ink-3); }",
      "[data-engram-client] .wb-meta { color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.6; overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-meta-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1) var(--eng-s2); margin-top: var(--eng-s2); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-mono { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: var(--eng-fs-meta); color: var(--eng-ink-2); overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s2) var(--eng-s2); }",
      "[data-engram-client] .wb-chips { display: flex; flex-wrap: wrap; gap: var(--eng-s1); align-items: center; }",
      "[data-engram-client] .wb-chip { min-height: 28px; padding: var(--eng-s1) var(--eng-s2); border-radius: var(--eng-r-full); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-medium); color: var(--eng-ink-2); background: transparent;  }",
      "[data-engram-client] .wb-chip[aria-pressed=\"true\"] { color: var(--eng-ink);  background: color-mix(in srgb, var(--eng-ink) 10%, transparent); }",
      "[data-engram-client] .wb-search { flex: 1 1 240px; max-width: 360px; min-width: 160px; background: color-mix(in srgb, var(--eng-surface-2) 55%, transparent); }",
      "[data-engram-client] .wb-select { min-height: 32px; padding: var(--eng-s1) var(--eng-s2); border-radius: var(--eng-r-sm); border: 0; background: var(--eng-surface-2); color: var(--eng-ink); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-split { display: grid; grid-template-columns: minmax(250px, 320px) minmax(0, 1fr); gap: var(--eng-s4); align-items: start; min-width: 0; }",
      "[data-engram-client] .wb-list { overflow: hidden; min-width: 0; border: 0; border-radius: var(--eng-r-2xl); background: color-mix(in srgb, var(--eng-surface-1) 72%, transparent); }",
      "[data-engram-client] .wb-list-head { display: flex; justify-content: space-between; align-items: center; gap: var(--eng-s2); padding: var(--eng-s2) var(--eng-s3) var(--eng-s2); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-bold); letter-spacing: 0;  }",
      "[data-engram-client] .wb-list-empty { padding: var(--eng-s5) var(--eng-s3) var(--eng-s6); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.7; }",
      "[data-engram-client] .wb-row { position: relative; display: block; width: 100%; min-height: 0; padding: var(--eng-s2) var(--eng-s3) var(--eng-s2) var(--eng-s4); text-align: left; border: 0; border-top: 1px solid var(--eng-line); border-radius: 0; background: transparent; color: var(--eng-ink); }",
      "[data-engram-client] .wb-row:hover:not(:disabled) {  background: color-mix(in srgb, var(--eng-surface-2) 62%, transparent); }",
      "[data-engram-client] .wb-row[aria-pressed=\"true\"], [data-engram-client] .wb-row[aria-current=\"true\"] { background: color-mix(in srgb, var(--eng-ink) 7%, transparent); }",
      "[data-engram-client] .wb-row[aria-pressed=\"true\"]::before, [data-engram-client] .wb-row[aria-current=\"true\"]::before { content: \"\"; position: absolute; left: 0; top: 11px; bottom: 11px; width: 3px; border-radius: 0 var(--eng-r-xs) var(--eng-r-xs) 0; background: var(--eng-accent); }",
      "[data-engram-client] .wb-row-title { display: block; overflow-wrap: anywhere; font-size: var(--eng-fs-body); font-weight: var(--eng-fw-semibold); line-height: 1.45; }",
      "[data-engram-client] .wb-row-desc { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; margin-top: var(--eng-s1); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.55; overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-row-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1) var(--eng-s2); margin-top: var(--eng-s2); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-detail { min-width: 0; padding: var(--eng-s5) var(--eng-s5); border: 0; border-radius: var(--eng-r-2xl); background: var(--eng-surface-1);  }",
      "[data-engram-client] .wb-detail-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: var(--eng-s2); }",
      "[data-engram-client] .wb-detail-title { margin: var(--eng-s1) 0 0; font-size: var(--eng-fs-page); line-height: 1.32; font-weight: var(--eng-fw-bold); letter-spacing: -.015em; overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-detail-body { margin-top: var(--eng-s3); }",
      "[data-engram-client] .wb-block { margin-top: var(--eng-s4); padding-top: var(--eng-s3); border-top: 1px solid var(--eng-line); min-width: 0; }",
      "[data-engram-client] .wb-block-title { margin: 0 0 var(--eng-s2); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-bold); letter-spacing: 0;  }",
      "[data-engram-client] .wb-quote { margin: var(--eng-s3) 0 0; padding: var(--eng-s2) var(--eng-s3); border-left: 0; border-radius: 0 var(--eng-r-md) var(--eng-r-md) 0; background: color-mix(in srgb, var(--eng-ink) 6%, transparent); color: var(--eng-ink); font-size: var(--eng-fs-body); line-height: 1.72; white-space: pre-wrap; overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-empty { padding: var(--eng-s6) var(--eng-s4); border: 0; border-radius: var(--eng-r-xl); color: var(--eng-ink-2); background: color-mix(in srgb, var(--eng-surface-2) 46%, transparent); font-size: var(--eng-fs-body); line-height: 1.7; text-align: center; }",
      "[data-engram-client] .wb-empty strong { display: block; color: var(--eng-ink); font-size: var(--eng-fs-base); margin-bottom: var(--eng-s1); }",
      "[data-engram-client] .wb-notice { padding: var(--eng-s2) var(--eng-s3); border: 0; border-radius: var(--eng-r-lg); color: var(--eng-ink-2); background: color-mix(in srgb, var(--eng-surface-2) 46%, transparent); font-size: var(--eng-fs-meta); line-height: 1.65; overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-error {  color: var(--eng-ink); }",
      "[data-engram-client] .wb-error-title { margin: 0 0 var(--eng-s1); font-size: var(--eng-fs-base); font-weight: var(--eng-fw-bold); }",
      "[data-engram-client] .wb-inline { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s2); }",
      "[data-engram-client] .wb-skel { height: 11px; margin: var(--eng-s2) 0; border-radius: var(--eng-r-xs); background: var(--eng-surface-1); }",
      "[data-engram-client] .wb-skel-card { padding: var(--eng-s4); border: 0; border-radius: var(--eng-r-xl); background: color-mix(in srgb, var(--eng-surface-1) 60%, transparent); }",
      "[data-engram-client] .wb-shape { display: inline-block; vertical-align: -2px; flex: 0 0 auto; }",
      "[data-engram-client] .wb-theme-dot { display: inline-block; width: 9px; height: 9px; border-radius: var(--eng-r-full); flex: 0 0 auto;  }",
      "[data-engram-client] .wb-two-col { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--eng-s2) var(--eng-s4); }",
      "[data-engram-client] .wb-meta-item { min-width: 0; }",
      "[data-engram-client] .wb-meta-label { display: block; margin-bottom: var(--eng-s1); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-semibold); }",
      "[data-engram-client] .wb-tag { display: inline-block; margin: 0 var(--eng-s1) var(--eng-s1) 0; padding: var(--eng-s1) var(--eng-s2); border: 0; border-radius: var(--eng-r-full); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-tree-theme { border-top: 1px solid var(--eng-line); }",
      "[data-engram-client] .wb-tree-theme:first-of-type { border-top: 0; }",
      "[data-engram-client] .wb-tree-theme-btn { display: flex; align-items: center; gap: var(--eng-s2); width: 100%; min-height: 40px; padding: var(--eng-s2) var(--eng-s3); border: 0; border-radius: 0; background: transparent; color: var(--eng-ink); text-align: left;  font-size: var(--eng-fs-body); font-weight: var(--eng-fw-semibold); }",
      "[data-engram-client] .wb-tree-theme-btn:hover:not(:disabled) {  background: color-mix(in srgb, var(--eng-surface-2) 58%, transparent); }",
      "[data-engram-client] .wb-tree-theme-count { margin-left: auto; color: var(--eng-ink-3); font-size: var(--eng-fs-meta); font-variant-numeric: tabular-nums; font-weight: var(--eng-fw-medium); }",
      "[data-engram-client] .wb-tree-chev { color: var(--eng-ink-3); font-size: var(--eng-fs-meta); width: 12px; }",
      "[data-engram-client] .wb-tree-groups { padding: 0 var(--eng-s2) var(--eng-s2) var(--eng-s3); }",
      "[data-engram-client] .wb-tree-type { margin-top: var(--eng-s1); }",
      "[data-engram-client] .wb-tree-type-head { display: flex; align-items: center; gap: var(--eng-s1); margin: var(--eng-s2) var(--eng-s1) var(--eng-s1); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-tree-type-count { margin-left: auto; color: var(--eng-ink-3); font-variant-numeric: tabular-nums; }",
      "[data-engram-client] .wb-tree-node { display: flex; align-items: baseline; gap: var(--eng-s2); width: 100%; padding: var(--eng-s2) var(--eng-s2); border: 0; border-radius: var(--eng-r-sm); background: transparent; color: var(--eng-ink); text-align: left;  font-size: var(--eng-fs-meta); line-height: 1.5; }",
      "[data-engram-client] .wb-tree-node:hover:not(:disabled) {  background: color-mix(in srgb, var(--eng-surface-2) 68%, transparent); }",
      "[data-engram-client] .wb-tree-node[aria-pressed=\"true\"] { background: color-mix(in srgb, var(--eng-ink) 10%, transparent); font-weight: var(--eng-fw-semibold); }",
      "[data-engram-client] .wb-tree-node .wb-pill { margin-left: auto; flex: 0 0 auto; }",
      "[data-engram-client] .wb-relation { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s2); padding: var(--eng-s2) 0; border-top: 1px solid var(--eng-line); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-relation:first-of-type { border-top: 0; }",
      "[data-engram-client] .wb-hidden { display: none; }",
      "[data-engram-client] .wb-json-object { display: grid; gap: var(--eng-s1); margin: 0; padding: 0; font-size: var(--eng-fs-meta); line-height: 1.6; }",
      "[data-engram-client] .wb-json-row { display: grid; grid-template-columns: minmax(86px, 24%) minmax(0, 1fr); gap: var(--eng-s2); padding: var(--eng-s1) 0; border-top: 1px solid var(--eng-line); }",
      "[data-engram-client] .wb-json-row:first-child { border-top: 0; }",
      "[data-engram-client] .wb-json-row dt { margin: 0; color: var(--eng-ink-3); overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-json-row dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-json-array { margin: 0; padding: 0 0 0 var(--eng-s4); display: grid; gap: var(--eng-s1); }",
      "[data-engram-client] .wb-json-array li { min-width: 0; }",
      "[data-engram-client] .wb-json-null, [data-engram-client] .wb-json-empty { color: var(--eng-ink-3); font-style: italic; }",
      "[data-engram-client] .wb-json-string { white-space: pre-wrap; overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-json-number { font-variant-numeric: tabular-nums; }",
      "[data-engram-client] .wb-json-code { margin: var(--eng-s2) 0 0; padding: var(--eng-s2) var(--eng-s3); overflow: auto; border: 0; border-radius: var(--eng-r-md); background: color-mix(in srgb, var(--eng-bg) 72%, var(--eng-surface-2)); font: var(--eng-fs-meta)/1.62 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; }",
      "[data-engram-client] .wb-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(100px, 1fr)); gap: var(--eng-s2); margin-bottom: var(--eng-s2); }",
      "[data-engram-client] .wb-metric { padding: var(--eng-s2) var(--eng-s2); border: 0; border-radius: var(--eng-r-md); background: color-mix(in srgb, var(--eng-surface-2) 45%, transparent); font-size: var(--eng-fs-meta); color: var(--eng-ink-2); }",
      "[data-engram-client] .wb-metric strong { display: block; color: var(--eng-ink); font-size: var(--eng-fs-title); font-weight: var(--eng-fw-semibold); font-variant-numeric: tabular-nums; }",
      "[data-engram-client] .wb-details { margin-top: var(--eng-s2); font-size: var(--eng-fs-meta); color: var(--eng-ink-2); }",
      "[data-engram-client] .wb-details > summary { cursor: pointer; color: var(--eng-ink-2); }",
      "[data-engram-client] .wb-cursor-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: var(--eng-s2); }",
      "[data-engram-client] .wb-cursor-box { min-width: 0; padding: var(--eng-s2) var(--eng-s2); border: 0; border-radius: var(--eng-r-md); background: color-mix(in srgb, var(--eng-surface-2) 34%, transparent); }",
      "[data-engram-client] .wb-cursor-box h5 { margin: 0 0 var(--eng-s1); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-bold); }",
      "[data-engram-client] .wb-control-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: var(--eng-s3); padding: var(--eng-s3) var(--eng-s4); border-top: 1px solid var(--eng-line); }",
      "[data-engram-client] .wb-control-row:first-of-type { border-top: 0; }",
      "[data-engram-client] .wb-control-title { font-size: var(--eng-fs-base); font-weight: var(--eng-fw-semibold); line-height: 1.45; overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-control-meta { display: flex; flex-wrap: wrap; gap: var(--eng-s1) var(--eng-s3); margin-top: var(--eng-s2); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.55; }",
      "[data-engram-client] .wb-control-meta .wb-key { color: var(--eng-ink-3); }",
      "[data-engram-client] .wb-group { margin: 0; }",
      "[data-engram-client] .wb-group > summary { cursor: pointer; padding: var(--eng-s2) var(--eng-s4); color: var(--eng-ink); font-size: var(--eng-fs-body); font-weight: var(--eng-fw-semibold); user-select: none; }",
      "[data-engram-client] .wb-group-count { margin-left: var(--eng-s2); color: var(--eng-ink-3); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-medium); font-variant-numeric: tabular-nums; }",
      "[data-engram-client] .wb-group-depth-2, [data-engram-client] .wb-group-depth-3 { margin: 0 var(--eng-s4) var(--eng-s2) var(--eng-s4); border: 0; border-radius: var(--eng-r-lg); }",
      "[data-engram-client] .wb-group-depth-3 { margin-left: var(--eng-s6); }",
      "[data-engram-client] .wb-control-side { display: flex; flex-direction: column; align-items: flex-end; gap: var(--eng-s2); min-width: 110px; }",
      "[data-engram-client] .wb-switch { display: inline-flex; align-items: center; gap: var(--eng-s2); min-height: 32px; padding: var(--eng-s1) var(--eng-s2); border-radius: var(--eng-r-full); font-size: var(--eng-fs-meta); white-space: nowrap; }",
      "[data-engram-client] .wb-switch-knob { position: relative; display: inline-block; width: 26px; height: 15px; border-radius: var(--eng-r-full); background: var(--eng-line); flex: 0 0 auto; }",
      "[data-engram-client] .wb-switch-knob::after { content: \"\"; position: absolute; top: 2px; left: 2px; width: 11px; height: 11px; border-radius: var(--eng-r-full); background: var(--eng-surface-1); transition: transform var(--eng-dur-base) ease; }",
      "[data-engram-client] .wb-switch[aria-checked=\"true\"] .wb-switch-knob { background: var(--eng-ink); }",
      "[data-engram-client] .wb-switch[aria-checked=\"true\"] .wb-switch-knob::after { transform: translateX(11px); }",
      "[data-engram-client] .wb-deps { display: flex; flex-wrap: wrap; gap: var(--eng-s1) var(--eng-s2); margin-top: var(--eng-s2); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-dep { display: inline-flex; align-items: center; gap: var(--eng-s1); padding: var(--eng-s1) var(--eng-s2); border-radius: var(--eng-r-full); border: 0; color: var(--eng-ink-2); }",
      "[data-engram-client] .wb-dep-warn { color: var(--eng-ink);  background: color-mix(in srgb, var(--eng-ink) 8%, transparent); }",
      "[data-engram-client] .wb-evidence { display: grid; gap: 0; }",
      "[data-engram-client] .wb-ev-row { padding: var(--eng-s2) var(--eng-s1) var(--eng-s2); border-top: 1px solid var(--eng-line); background: transparent; border-radius: 0; min-width: 0; }",
      "[data-engram-client] .wb-ev-row:first-child { border-top: 0; padding-top: var(--eng-s1); }",
      "[data-engram-client] .wb-ev-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1) var(--eng-s2); margin-bottom: var(--eng-s1); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-ev-quote { margin: var(--eng-s1) 0; color: var(--eng-ink); font-size: var(--eng-fs-body); line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }",
      "[data-engram-client] .wb-form { display: grid; gap: var(--eng-s2); margin-top: var(--eng-s3); padding: var(--eng-s3) var(--eng-s3); border: 0; border-radius: var(--eng-r-lg); background: color-mix(in srgb, var(--eng-surface-2) 42%, transparent); }",
      "[data-engram-client] .wb-form h4 { margin: 0; font-size: var(--eng-fs-base); font-weight: var(--eng-fw-semibold); }",
      "[data-engram-client] .wb-field { display: grid; gap: var(--eng-s1); min-width: 0; color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-field input, [data-engram-client] .wb-field textarea, [data-engram-client] .wb-field select { width: 100%; min-width: 0; }",
      "[data-engram-client] .wb-field textarea { min-height: 64px; resize: vertical; line-height: 1.55; }",
      "[data-engram-client] .wb-form-actions { display: flex; flex-wrap: wrap; gap: var(--eng-s2); align-items: center; margin-top: var(--eng-s1); }",
      "[data-engram-client] .wb-sources { margin-top: var(--eng-s3); }",
      "[data-engram-client] .wb-source-item { display: grid; gap: var(--eng-s1); padding: var(--eng-s2) 0; border-top: 1px solid var(--eng-line); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-sources > summary { cursor: pointer; color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }",
      "[data-engram-client] .wb-span-all { grid-column: 1 / -1; }",
      "@media (max-width: 980px) { [data-engram-client] .wb-split { grid-template-columns: minmax(0, 1fr); } [data-engram-client] .wb-split .wb-list { max-height: 260px; overflow-y: auto; } [data-engram-client] .wb-head { align-items: flex-start; } }",
      "@media (max-width: 640px) { [data-engram-client] .wb-title { font-size: var(--eng-fs-page); } [data-engram-client] .wb-toolbar { align-items: stretch; } [data-engram-client] .wb-search { max-width: none; flex-basis: 100%; } [data-engram-client] .wb-detail { padding: var(--eng-s4); } [data-engram-client] .wb-control-row { grid-template-columns: minmax(0, 1fr); } [data-engram-client] .wb-control-side { flex-direction: row; flex-wrap: wrap; align-items: center; justify-content: flex-start; } [data-engram-client] .wb-cursor-grid { grid-template-columns: minmax(0, 1fr); } [data-engram-client] .wb-json-row { grid-template-columns: minmax(0, 1fr); gap: 0; } [data-engram-client] .wb-headmeta { justify-content: flex-start; } }",
      "@media (prefers-reduced-motion: reduce) { [data-engram-client] .wb-switch-knob::after { transition: none; } }",
      '[data-engram-client] .ew-head-actions { display: flex; flex-wrap: wrap; gap: var(--eng-s2); align-items: center; justify-content: flex-end; }',
      '[data-engram-client] .ew-tabs { display: flex; flex-wrap: wrap; gap: var(--eng-s1); margin: var(--eng-s1) var(--eng-s5) var(--eng-s3); padding-bottom: var(--eng-s2); border-bottom: 1px solid var(--eng-line); }',
      '[data-engram-client] .ew-tab { min-height: 32px; padding: var(--eng-s1) var(--eng-s2); border: 0; border-radius: var(--eng-r-md); background: transparent; color: var(--eng-ink-2); font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-semibold); }',
      '[data-engram-client] .ew-tab[aria-selected="true"] { background: var(--eng-surface-1);  color: var(--eng-ink); }',
      '[data-engram-client] .ew-tab:hover:not(:disabled) { background: color-mix(in srgb, var(--eng-surface-2) 62%, transparent); }',
      '[data-engram-client] .ew-dialog-backdrop { position: fixed; inset: 0; z-index: 40; display: flex; align-items: flex-start; justify-content: center; padding: var(--eng-s6) var(--eng-s3); overflow: auto; background: color-mix(in srgb, var(--eng-ink) 30%, transparent); }',
      '[data-engram-client] .ew-dialog { width: min(660px, 100%); max-height: calc(100vh - 96px); overflow: auto; padding: var(--eng-s4) var(--eng-s5); border: 0; border-radius: var(--eng-r-2xl); background: var(--eng-surface-1);  color: var(--eng-ink); }',
      '[data-engram-client] .ew-dialog-title { margin: 0; font-size: var(--eng-fs-title); font-weight: var(--eng-fw-bold); letter-spacing: -.01em; }',
      '[data-engram-client] .ew-dialog-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--eng-s2); margin-bottom: var(--eng-s2); }',
      '[data-engram-client] .ew-dialog-lead { margin: 0 0 var(--eng-s2); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.65; }',
      '[data-engram-client] .ew-dialog-tabs { display: inline-flex; flex-wrap: wrap; gap: var(--eng-s1); padding: var(--eng-s1); margin-bottom: var(--eng-s2); border: 0; border-radius: var(--eng-r-lg); background: color-mix(in srgb, var(--eng-surface-2) 76%, transparent); }',
      '[data-engram-client] .ew-dialog-panel { display: grid; gap: var(--eng-s2); margin-bottom: var(--eng-s2); }',
      '[data-engram-client] .ew-dialog textarea { width: 100%; min-height: 170px; resize: vertical; line-height: 1.6; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }',
      '[data-engram-client] .ew-dialog input[type="text"] { width: 100%; }',
      '[data-engram-client] .ew-dialog-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--eng-s2); margin-top: var(--eng-s3); }',
      '[data-engram-client] .ew-alert { padding: var(--eng-s2) var(--eng-s3); border: 0; border-radius: var(--eng-r-lg); background: color-mix(in srgb, var(--eng-surface-2) 62%, transparent); color: var(--eng-ink); font-size: var(--eng-fs-meta); line-height: 1.65; }',
      '[data-engram-client] .ew-alert strong { display: block; margin-bottom: var(--eng-s1); }',
      '[data-engram-client] .ew-diag-list { margin: var(--eng-s1) 0 0; padding-left: var(--eng-s4); display: grid; gap: var(--eng-s1); }',
      '[data-engram-client] .ew-diag-list li { overflow-wrap: anywhere; }',
      '[data-engram-client] .ew-file-split { display: grid; grid-template-columns: minmax(150px, 220px) minmax(0, 1fr); gap: var(--eng-s2); align-items: start; }',
      '[data-engram-client] .ew-file-list { display: grid; gap: var(--eng-s1); min-width: 0; }',
      '[data-engram-client] .ew-file-row { display: block; width: 100%; min-height: 0; padding: var(--eng-s2) var(--eng-s2); text-align: left; border: 0; border-radius: var(--eng-r-sm); background: transparent; color: var(--eng-ink-2); font-size: var(--eng-fs-meta); line-height: 1.5; overflow-wrap: anywhere; }',
      '[data-engram-client] .ew-file-row[aria-selected="true"] {  background: color-mix(in srgb, var(--eng-ink) 7%, transparent); color: var(--eng-ink); }',
      '[data-engram-client] .ew-file-main { min-width: 0; }',
      '[data-engram-client] .ew-file-head { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1) var(--eng-s2); margin-bottom: var(--eng-s2); color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }',
      '[data-engram-client] .ew-file-pre { margin: 0; padding: var(--eng-s3); max-height: 440px; overflow: auto; border: 0; border-radius: var(--eng-r-md); background: color-mix(in srgb, var(--eng-bg) 72%, var(--eng-surface-2)); color: var(--eng-ink); font: var(--eng-fs-meta)/1.65 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; overflow-wrap: normal; }',
      '[data-engram-client] .ew-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }',
      '[data-engram-client] .ew-subtle { color: var(--eng-ink-3); font-size: var(--eng-fs-meta); line-height: 1.6; }',
      '[data-engram-client] .ew-stack-gap { display: grid; gap: var(--eng-s2); }',
      '[data-engram-client] .wb-home { display: flex; flex-direction: column; gap: var(--eng-s3); min-width: 0; }',
      '[data-engram-client] .wb-home-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--eng-s3); align-items: start; min-width: 0; }',
      '[data-engram-client] .wb-home-card { display: flex; flex-direction: column; gap: var(--eng-s2); min-width: 0; padding: var(--eng-s3); border: 0; border-radius: var(--eng-r-xl); background: color-mix(in srgb, var(--eng-surface-1) 78%, transparent); }',
      '[data-engram-client] .wb-home-card-title { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--eng-s1) var(--eng-s2); min-width: 0; font-size: var(--eng-fs-body); font-weight: var(--eng-fw-bold); letter-spacing: 0; color: var(--eng-ink); }',
      '[data-engram-client] .wb-home-count { font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-medium); color: var(--eng-ink-3); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }',
      '[data-engram-client] .wb-home-number { font-size: var(--eng-fs-page); line-height: 1.15; font-weight: var(--eng-fw-bold); color: var(--eng-accent); font-variant-numeric: tabular-nums; }',
      '[data-engram-client] .wb-home-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1) var(--eng-s2); min-width: 0; width: 100%; padding: var(--eng-s2) var(--eng-s2); border: 0; border-radius: var(--eng-r-md); background: color-mix(in srgb, var(--eng-surface-2) 60%, transparent); color: var(--eng-ink); font-size: var(--eng-fs-meta); line-height: 1.55; text-align: left; overflow-wrap: anywhere; }',
      '[data-engram-client] button.wb-home-row { cursor: pointer; }',
      '[data-engram-client] button.wb-home-row:hover:not(:disabled) {  background: color-mix(in srgb, var(--eng-surface-2) 82%, transparent); }',
      '[data-engram-client] button.wb-home-row:disabled { opacity: .6; cursor: default; }',
      '[data-engram-client] .wb-home-row-title { flex: 1 1 auto; min-width: 0; font-weight: var(--eng-fw-semibold); overflow-wrap: anywhere; }',
      '[data-engram-client] .wb-home-row-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1); min-width: 0; color: var(--eng-ink-2); font-size: var(--eng-fs-meta); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }',
      '[data-engram-client] .wb-home-empty { margin: 0; font-size: var(--eng-fs-meta); line-height: 1.6; color: var(--eng-ink-3); }',
      '[data-engram-client] .wb-home-note { margin: 0; font-size: var(--eng-fs-meta); line-height: 1.6; color: var(--eng-ink-2); overflow-wrap: anywhere; }',
      '[data-engram-client] .wb-home-domain { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--eng-s1) var(--eng-s2); min-width: 0; }',
      '[data-engram-client] .wb-home-domain-name { min-width: 0; font-size: var(--eng-fs-meta); font-weight: var(--eng-fw-semibold); color: var(--eng-ink); }',
      '[data-engram-client] .wb-home-domain-meta { display: flex; flex-wrap: wrap; gap: var(--eng-s1) var(--eng-s2); min-width: 0; color: var(--eng-ink-2); font-size: var(--eng-fs-meta); font-variant-numeric: tabular-nums; }',
      '[data-engram-client] .wb-home-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1); min-width: 0; }',
      '[data-engram-client] .wb-home-stats { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1) var(--eng-s2); min-width: 0; font-size: var(--eng-fs-meta); color: var(--eng-ink-2); font-variant-numeric: tabular-nums; }',
      '[data-engram-client] .wb-home-stat { white-space: nowrap; font-variant-numeric: tabular-nums; }',
      '[data-engram-client] .wb-home-detail { display: block; }',
      '[data-engram-client] .wb-home-detail > summary { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s1) var(--eng-s2); min-width: 0; cursor: pointer; list-style: none; }',
      '[data-engram-client] .wb-home-detail > summary::-webkit-details-marker { display: none; }',
      '[data-engram-client] .wb-home-detail > summary::before { content: "+"; flex: none; width: 12px; font-size: var(--eng-fs-meta); color: var(--eng-ink-3); }',
      '[data-engram-client] .wb-home-detail[open] > summary::before { content: "-"; }',
      '[data-engram-client] .wb-home-detail-body { display: flex; flex-direction: column; align-items: flex-start; gap: var(--eng-s2); min-width: 0; margin-top: var(--eng-s2); }',
      '@media (max-width: 980px) { [data-engram-client] .wb-home-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }',
      '@media (max-width: 640px) { [data-engram-client] .ew-file-split { grid-template-columns: minmax(0, 1fr); } [data-engram-client] .ew-dialog-backdrop { padding: var(--eng-s3); } [data-engram-client] .ew-dialog { max-height: calc(100vh - 28px); padding: var(--eng-s3); } [data-engram-client] .ew-tabs { margin-left: var(--eng-s4); margin-right: var(--eng-s4); } }',
      '@media (prefers-reduced-motion: reduce) { [data-engram-client] *, [data-engram-client] *::before, [data-engram-client] *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; } }',
].join('\n');
    // m8-P5 star overlay styles: tokens only, no literal colours / gradients / shadows / uppercase / extra blur; accent untouched.
    const STAR_CSS = [
      '.engram-star-slot { display: flex; align-items: center; justify-content: center; }',
      '.engram-star-entry { display: inline-flex; align-items: center; justify-content: center; width: 100%; height: 100%; min-height: 0; padding: 0; border: 0; border-radius: var(--eng-r-md); background: transparent; color: var(--eng-ink-2); cursor: pointer; }',
      '.engram-star-entry:hover:not(:disabled) { color: var(--eng-ink); background: var(--eng-surface-2); }',
      '.engram-star-entry[data-engram-star-entry-state="open"] { color: var(--eng-ink); background: var(--eng-surface-2); }',
      '.engram-star-entry[aria-disabled="true"] { opacity: 0.5; cursor: not-allowed; }',
      '.engram-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }',
      '.engram-star-overlay { position: absolute; inset: 0; overflow: hidden; z-index: 5; color: var(--eng-ink); background: var(--eng-bg); }',
      '.engram-star-overlay:focus-visible { outline: none; }',
      '.engram-star-stage { position: absolute; inset: 0; overflow: hidden; }',
      '.engram-star-stage-inner { position: absolute; inset: 0; }',
      '.engram-star-canvas-wrap { position: absolute; inset: 0; overflow: hidden; }',
      '.engram-star-overlay .engram-star-canvas-wrap canvas { display: block; width: 100%; height: 100%; touch-action: none; user-select: none; }',
      '.engram-star-hud { position: absolute; inset: 0; z-index: 2; display: flex; flex-direction: column; justify-content: space-between; gap: var(--eng-s2); padding: var(--eng-s3); pointer-events: none; min-width: 0; }',
      '.engram-star-hud-row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: var(--eng-s2); min-width: 0; pointer-events: none; }',
      '.engram-star-hud-bottom { align-items: flex-end; }',
      '.engram-star-hud > * { pointer-events: none; }',
      '.engram-star-hud-panel { pointer-events: auto; max-width: min(100%, 560px); min-width: 0; display: flex; flex-direction: column; gap: var(--eng-s2); padding: var(--eng-s2) var(--eng-s3); border: 0; border-radius: var(--eng-r-lg); background: color-mix(in srgb, var(--eng-bg) 72%, transparent); }',
      '.engram-star-legend-panel { max-width: min(100%, 460px); }',
      '.engram-star-detail-panel { max-width: min(100%, 360px); max-height: 46vh; overflow: auto; overscroll-behavior: contain; }',
      '.engram-star-hud-center { pointer-events: none; display: flex; justify-content: center; align-items: center; flex: 1 1 auto; min-height: 0; }',
      '.engram-star-hud-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--eng-s1) var(--eng-s2); min-width: 0; }',
      '.engram-star-hud-title { font-size: var(--eng-fs-base); font-weight: var(--eng-fw-semibold); }',
      '.engram-star-hud-controls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s2); min-width: 0; }',
      '.engram-star-hud .engram-toolbar { margin: 0; }',
      '.engram-star-legend-panel .engram-legend { flex-wrap: wrap; max-height: 22vh; overflow: auto; overscroll-behavior: contain; }',
      '.engram-star-notice { pointer-events: auto; display: flex; flex-wrap: wrap; align-items: center; gap: var(--eng-s2); max-width: min(100%, 460px); padding: var(--eng-s2) var(--eng-s3); border: 0; border-radius: var(--eng-r-lg); background: color-mix(in srgb, var(--eng-bg) 82%, transparent); color: var(--eng-ink); font-size: var(--eng-fs-meta); }',
      '.engram-star-switch-error { color: var(--eng-ink); font-size: var(--eng-fs-meta); }',
      '.engram-star-switch-reason { color: var(--eng-ink-2); font-size: var(--eng-fs-meta); }',
      '.engram-star-dismiss { display: inline-flex; align-items: center; gap: var(--eng-s1); font-weight: var(--eng-fw-semibold); }',
      '.engram-star-detail { width: 100%; max-height: none; }',
      '.engram-star-detail-title { display: flex; align-items: center; gap: var(--eng-s2); font-size: var(--eng-fs-title-sm); font-weight: var(--eng-fw-semibold); margin-bottom: var(--eng-s1); overflow-wrap: anywhere; }',
      '.engram-star-detail-actions { display: flex; flex-wrap: wrap; gap: var(--eng-s2); margin-top: var(--eng-s2); }',
      '.engram-star-tooltip { position: absolute; z-index: 4; max-width: 240px; padding: var(--eng-s2); border: 0; border-radius: var(--eng-r-md); background: var(--eng-surface-1); color: var(--eng-ink); font-size: var(--eng-fs-meta); pointer-events: none; }',
      '.engram-star-tooltip-title { display: flex; align-items: center; gap: var(--eng-s1); font-weight: var(--eng-fw-semibold); overflow-wrap: anywhere; }',
      '.engram-star-hint { margin: 0; color: var(--eng-ink-3); font-size: var(--eng-fs-caption); line-height: 1.5; }',
      '@media (max-width: 760px) { .engram-star-hud { padding: var(--eng-s2); } .engram-star-hud-panel { max-width: 100%; padding: var(--eng-s2); } .engram-star-hud-controls { gap: var(--eng-s1); } .engram-star-legend-panel .engram-legend { max-height: 18vh; } }',
      '@media (prefers-reduced-motion: reduce) { .engram-star-overlay *, .engram-star-overlay *::before, .engram-star-overlay *::after { transition: none !important; animation: none !important; } }',
    ].join('\n');
    // m8-P6 registry-driven navigation: tabs come from the host view response's contribution catalog. These pure
    // helpers parse/clamp untrusted entries, resolve labels (client i18n -> contribution.title -> id), skip standalone
    // entries, and order groups main -> system -> other while keeping registration order inside each group.
    const NAV_GROUP_ORDER = Object.freeze(['main', 'system', 'other']);
    const TAB_ICONS = Object.freeze({ home: 'overview', 'knowledge-tree': 'tree', inbox: 'inbox', 'skill-manager': 'skills', 'runtime-trace': 'trace', controls: 'controls' });
    const DEFAULT_TAB_ICON = 'workbench';
    const BUILTIN_RENDERER_IDS = Object.freeze(['home', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls']);
    // transitional fallback: read only when a view response omits the contribution catalog (old host/proxy or legacy fixtures).
    const LEGACY_BASELINE_TABS = Object.freeze([
      Object.freeze({ id: 'home', title: '概览', group: 'main', icon: 'overview', switchId: 'ui.home', description: 'Read-only overview of pending work, domains, switches and anomalies.' }),
      Object.freeze({ id: 'knowledge-tree', title: '知识树', group: 'main', icon: 'tree', switchId: 'ui.knowledge-tree', description: 'Theme/type knowledge tree.' }),
      Object.freeze({ id: 'inbox', title: '沉淀台', group: 'main', icon: 'inbox', switchId: 'ui.inbox', description: 'Review candidates and pending draft actions.' }),
      Object.freeze({ id: 'skill-manager', title: '技能管理', group: 'main', icon: 'skills', switchId: 'ui.skill-manager', description: 'Self-managed skills and lifecycle actions.' }),
      Object.freeze({ id: 'runtime-trace', title: '运行轨迹', group: 'system', icon: 'trace', switchId: 'ui.runtime-trace', description: 'Governance runs and GAM outbox.' }),
      Object.freeze({ id: 'controls', title: '控制台', group: 'system', icon: 'controls', switchId: 'ui.controls', description: 'Feature switch manifest and enabled state.' }),
    ]);
    const CONTRIBUTION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,63}$/;
    function contributionText(value, limit) { return typeof value === 'string' ? value.slice(0, limit) : ''; }
    function parseContributions(raw) {
      if (!Array.isArray(raw)) return { list: null, errors: [] };
      const list = []; const errors = []; const seen = new Set();
      for (let index = 0; index < raw.length; index += 1) {
        const entry = raw[index];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { errors.push({ index, id: null, reason: 'invalid-entry' }); continue; }
        const id = entry.id;
        if (typeof id !== 'string' || !CONTRIBUTION_ID_PATTERN.test(id)) { errors.push({ index, id: null, reason: 'invalid-id' }); continue; }
        if (seen.has(id)) { errors.push({ index, id, reason: 'duplicate-id' }); continue; }
        seen.add(id);
        const group = entry.group === 'main' || entry.group === 'system' || entry.group === 'other' ? entry.group : 'other';
        list.push({ id, title: contributionText(entry.title, 120).trim(), description: contributionText(entry.description, 300).trim(), group, entryKind: entry.entryKind === 'standalone-entry' ? 'standalone-entry' : 'tab', switchId: contributionText(entry.switchId, 120) });
      }
      return { list, errors };
    }
    function resolveTitle(contribution) {
      const id = contribution && typeof contribution.id === 'string' ? contribution.id : '';
      const key = 'workbench.' + id;
      const localized = tr(key);
      if (localized !== key) return localized;
      const title = contribution && typeof contribution.title === 'string' ? contribution.title.trim() : '';
      return title.length > 0 ? title : id;
    }
    function resolveNavTabs(parsed) {
      const source = parsed && Array.isArray(parsed.list) ? parsed.list : LEGACY_BASELINE_TABS;
      const candidates = [];
      for (const item of source) {
        if (!item || typeof item !== 'object') continue;
        if (item.entryKind === 'standalone-entry' || item.id === 'star-map') continue;
        const group = NAV_GROUP_ORDER.includes(item.group) ? item.group : 'other';
        candidates.push({ ...item, group });
      }
      const ordered = [];
      for (const group of NAV_GROUP_ORDER) for (const item of candidates) if (item.group === group) ordered.push(item);
      return ordered.map((item) => ({
        id: item.id, label: resolveTitle(item), icon: TAB_ICONS[item.id] || DEFAULT_TAB_ICON, group: item.group,
        switchId: typeof item.switchId === 'string' ? item.switchId : '',
        description: typeof item.description === 'string' ? item.description : '',
        rawTitle: typeof item.title === 'string' ? item.title : '',
      }));
    }
    function groupNavTabs(tabs) {
      const list = Array.isArray(tabs) ? tabs : []; const groups = [];
      for (const group of NAV_GROUP_ORDER) {
        const items = list.filter((tab) => tab && tab.group === group);
        if (items.length > 0) groups.push({ group, labelKey: 'nav.group.' + group, tabs: items });
      }
      return groups;
    }
    const messages = {
      en: {
        'workbench.home': 'Overview',
        'workbench.star-map': 'Star map', 'workbench.knowledge-tree': 'Knowledge map', 'workbench.inbox': 'Inbox', 'workbench.skill-manager': 'Skills', 'workbench.runtime-trace': 'Runtime trace', 'workbench.controls': 'Controls',
        'shell.subtitle': 'Host-connected workbench shell.', 'view.loading': 'Loading View data…', 'view.loadFailed': 'View load failed: {error}', 'command.running': 'Command: {action}', 'command.accepted': 'Command accepted: {action}', 'command.failed': 'Command failed: {error}',
        'reviewer.label': 'Reviewer', 'reviewer.placeholder': 'reviewer', 'reviewer.required': 'Enter reviewer first',
        'verb.promote': 'promote', 'verb.reject': 'reject', 'verb.retire': 'retire', 'verb.verify': 'verify', 'verb.activate': 'activate', 'verb.deprecate': 'deprecate', 'verb.restore': 'restore', 'verb.revise': 'revise',
        'action.enable': 'Enable', 'action.disable': 'Disable', 'action.clearOverride': 'Clear override',
        'external.title': 'External skills', 'external.ignore': 'Ignore', 'external.restore': 'Restore', 'external.fork': 'Fork draft', 'external.prefer': 'Prefer this', 'external.accept': 'Accept changes',
        'experience.title': 'Experience records', 'experience.empty': 'No experience records yet.', 'experience.counts': '{evidence} evidence · {feedback} outcomes', 'experience.addEvidence': 'Add evidence', 'experience.addOutcome': 'Record outcome', 'experience.cancel': 'Cancel',
        'experience.evidence.title': 'Evidence for {title}', 'experience.evidence.source': 'Evidence source', 'experience.evidence.noSources': 'Add a source below first.', 'experience.evidence.stance': 'Stance', 'experience.evidence.excerpt': 'Excerpt (optional)', 'experience.evidence.independence': 'Independence key (optional)', 'experience.evidence.actor': 'Actor (optional)', 'experience.evidence.save': 'Attach evidence',
        'experience.outcome.title': 'Outcome for {title}', 'experience.outcome.label': 'Outcome', 'experience.outcome.note': 'Note (optional)', 'experience.outcome.save': 'Record outcome',
        'experience.source.title': 'Add evidence source', 'experience.source.kind': 'Source kind', 'experience.source.uri': 'Source URI (optional)', 'experience.source.label': 'Source title (optional)', 'experience.source.save': 'Add source',
        'stance.supports': 'Supports', 'stance.contradicts': 'Contradicts', 'stance.context': 'Context', 'outcome.helped': 'Helped', 'outcome.hurt': 'Hurt', 'outcome.neutral': 'Neutral',
      },
      zh: {
        'workbench.home': '概览',
        'workbench.star-map': '星图', 'workbench.knowledge-tree': '知识地图', 'workbench.inbox': '沉淀台', 'workbench.skill-manager': '技能管理', 'workbench.runtime-trace': '运行轨迹', 'workbench.controls': '控制台',
        'shell.subtitle': '已连接宿主的 Engram 工作台。', 'view.loading': '正在加载 View 数据…', 'view.loadFailed': 'View 加载失败：{error}', 'command.running': '命令：{action}', 'command.accepted': '命令已接受：{action}', 'command.failed': '命令失败：{error}',
        'reviewer.label': '复核人', 'reviewer.placeholder': '复核人', 'reviewer.required': '请先输入复核人',
        'verb.promote': '转正', 'verb.reject': '拒绝', 'verb.retire': '退役', 'verb.verify': '验证', 'verb.activate': '启用', 'verb.deprecate': '弃用', 'verb.restore': '恢复', 'verb.revise': '修订',
        'action.enable': '启用', 'action.disable': '禁用', 'action.clearOverride': '清除覆盖',
        'external.title': '外部技能', 'external.ignore': '忽略', 'external.restore': '恢复', 'external.fork': '复制为我的草稿', 'external.prefer': '优先此项', 'external.accept': '接受变更',
        'experience.title': '经验记录', 'experience.empty': '暂无经验记录。', 'experience.counts': '{evidence} 条证据 · {feedback} 条结果', 'experience.addEvidence': '添加证据', 'experience.addOutcome': '记录结果', 'experience.cancel': '取消',
        'experience.evidence.title': '为「{title}」添加证据', 'experience.evidence.source': '证据来源', 'experience.evidence.noSources': '请先在下方添加一个来源。', 'experience.evidence.stance': '立场', 'experience.evidence.excerpt': '摘录（可选）', 'experience.evidence.independence': '独立性键（可选）', 'experience.evidence.actor': '记录人（可选）', 'experience.evidence.save': '附加证据',
        'experience.outcome.title': '记录「{title}」的结果', 'experience.outcome.label': '结果', 'experience.outcome.note': '备注（可选）', 'experience.outcome.save': '记录结果',
        'experience.source.title': '添加证据来源', 'experience.source.kind': '来源类型', 'experience.source.uri': '来源 URI（可选）', 'experience.source.label': '来源标题（可选）', 'experience.source.save': '添加来源',
        'stance.supports': '支持', 'stance.contradicts': '反驳', 'stance.context': '背景', 'outcome.helped': '有帮助', 'outcome.hurt': '有害', 'outcome.neutral': '中性',
      },
    };
    Object.assign(messages.en, {"home.eyebrow":"Home","home.lead":"What needs your attention now, how each knowledge domain is doing, which critical capabilities are off, and what failed recently.","home.todo.title":"Needs attention","home.todo.empty":"Nothing needs attention right now.","home.todo.jump":"Open","home.todo.openInbox":"Open inbox","home.todo.openSkills":"Open skills","home.todo.jobs":"Jobs","home.todo.reason.pending-review":"Waiting for review","home.todo.reason.draft":"Skill draft awaiting approval","home.todo.reason.stale-draft":"Skill draft is aging","home.todo.reason.missing-evidence":"Missing evidence","home.todo.reason.missing-outcome":"Missing outcome","home.todo.reason.dead-letter":"Job failed permanently","home.todo.reason.retrying-job":"Job failing and retrying","home.todo.jobsUnavailable":"Background job status is unavailable; failed jobs cannot be listed.","home.domains.title":"Knowledge domains","home.domains.active":"Active","home.domains.pending":"Pending","home.domains.empty":"No knowledge has been captured yet.","home.switches.title":"Capability switches","home.switches.total":"{enabled} on · {disabled} off · {overridden} overridden (total {total})","home.switches.criticalOff":"Critical capabilities off: {count}","home.switches.noneOff":"Every critical capability is on.","home.switches.openAll":"Open controls","home.switches.empty":"No switches are registered.","home.anomalies.title":"Anomalies and failures","home.anomalies.none":"No anomalies.","home.anomalies.jobsUnavailable":"Background job status is unavailable.","home.anomalies.jobsPaused":"Background jobs are paused by a switch.","home.anomalies.job":"Job {id} · {status}","home.anomalies.run":"Run {id} · {kind} · {status}","home.anomalies.nextStep":"Open Runtime trace to inspect the failed run; failed jobs retry on their own schedule or from their owner page.","home.anomalies.openTrace":"Open runtime trace","home.anomalies.dismiss":"Dismiss","home.anomalies.clientRefresh":"The last data read failed: {message}","home.anomalies.clientCommand":"The last command failed ({action}): {message}","home.anomalies.stale":"Recorded while you were on another tab ({tab})."});
    Object.assign(messages.zh, {"home.eyebrow":"首页","home.lead":"现在需要你处理什么、四类知识各自的状态、哪些关键能力被关闭、最近出了什么失败，一屏看清。","home.todo.title":"待处理","home.todo.empty":"当前没有需要处理的事项。","home.todo.jump":"前往处理","home.todo.openInbox":"打开沉淀台","home.todo.openSkills":"打开技能管理","home.todo.jobs":"后台任务","home.todo.reason.pending-review":"等待复核","home.todo.reason.draft":"技能草案待批准","home.todo.reason.stale-draft":"技能草案已超龄","home.todo.reason.missing-evidence":"缺少证据","home.todo.reason.missing-outcome":"缺少结果记录","home.todo.reason.dead-letter":"后台任务已失败终止","home.todo.reason.retrying-job":"后台任务失败重试中","home.todo.jobsUnavailable":"后台任务状态不可用，无法列出失败任务。","home.domains.title":"知识域","home.domains.active":"生效中","home.domains.pending":"待处理","home.domains.empty":"还没有沉淀任何知识。","home.switches.title":"能力开关","home.switches.total":"已启用 {enabled} · 已停用 {disabled} · 已覆盖 {overridden}（共 {total}）","home.switches.criticalOff":"关键能力已关闭：{count}","home.switches.noneOff":"所有关键能力均已开启。","home.switches.openAll":"打开控制台","home.switches.empty":"还没有登记任何功能开关。","home.anomalies.title":"异常与失败","home.anomalies.none":"无异常。","home.anomalies.jobsUnavailable":"后台任务状态不可用。","home.anomalies.jobsPaused":"后台任务已被开关停用。","home.anomalies.job":"任务 {id} · {status}","home.anomalies.run":"运行 {id} · {kind} · {status}","home.anomalies.nextStep":"可打开运行轨迹查看失败运行的详情；失败的后台任务会按计划重试，或到其所属页面处理。","home.anomalies.openTrace":"打开运行轨迹","home.anomalies.dismiss":"知道了","home.anomalies.clientRefresh":"最近一次读取数据失败：{message}","home.anomalies.clientCommand":"最近一次命令失败（{action}）：{message}","home.anomalies.stale":"这条失败记录发生在其他页签（{tab}）。"});
    Object.assign(messages.en, {"ui.badge":"v5 · local knowledge runtime","ui.refresh":"Refresh","ui.retry":"Try again","ui.updated":"Updated {time}","ui.type.memory":"Memory","ui.type.experience":"Experience","ui.type.skill":"Skill","ui.type.rule":"Rule","ui.type.other":"Knowledge","stat.nodes":"nodes","stat.themes":"themes","stat.relations":"relations","stat.pending":"pending","stat.runs":"runs","star.description":"A deep-space star sea: Engram’s sun sits at the centre, themes are the main stars, and memories, experiences and skills orbit them; switch to Layered 3D to separate the three bands. Drag to orbit and scroll to zoom.","star.layout":"Layout","star.orbit":"Star sea","star.layered":"Layered 3D","star.flags":"Display","star.flag.labels":"Labels","star.flag.layers":"Layers","star.flag.relations":"Relations","star.flag.motion":"Motion","star.flag.breathing":"Breathing","star.flag.stardust":"Stardust","star.legend":"Theme legend","star.selected":"Selected node","star.selectHint":"Select a node on the canvas to inspect its metadata.","star.empty":"No nodes have been captured yet.","star.canvas":"Knowledge star map with {nodes} nodes in {themes} themes. The legend and selected-node details provide text alternatives.","tree.description":"Themes group memories, experiences and skills by topic. This map is read-only.","tree.empty":"No themes yet.","tree.nodeCount":"{count} nodes","inbox.description":"Review pending memories, experiences and skills. Each action follows the feature switches and domain rules.","inbox.empty":"Your review queue is clear.","skills.description":"Agent-drafted skills wait for your review. Read the full skill and its provenance, then approve, revise or pause it. External skills stay read-only.","skills.empty":"No skills yet. Create a draft below.","trace.description":"Governance runs and recent GAM outbox events. This trace is read-only.","trace.runs":"Governance runs","trace.outbox":"Recent outbox","trace.empty":"No governance runs recorded yet.","trace.outboxEmpty":"No outbox events yet.","trace.started":"Started","trace.ended":"Finished","trace.status":"Status","trace.kind":"Kind","trace.error":"Error","trace.duration":"Duration","trace.actor":"Actor","trace.revision":"revision {revision}","controls.description":"Live feature switches. Changes are applied by the host and logged by the control plane.","controls.on":"On","controls.off":"Off","controls.clear":"Clear override","controls.override":"Override: {value}","controls.group.other":"Other","common.unknown":"unknown","common.notAvailable":"—"});
    Object.assign(messages.en, { 'star.zoom': 'Zoom', 'star.zoomIn': 'Zoom in', 'star.zoomOut': 'Zoom out', 'star.resetZoom': 'Reset zoom', 'star.types': 'Node types', 'star.resetView': 'Reset view', 'star.interactionHint': 'Left-drag to pan, right-drag to rotate, scroll to zoom, hover or select a star to light its neighbors, and use the arrow keys to step through nodes.' });
    Object.assign(messages.zh, { 'star.zoom': '缩放', 'star.zoomIn': '放大', 'star.zoomOut': '缩小', 'star.resetZoom': '重置缩放', 'star.resetView': '重置视角', 'star.types': '节点类型', 'star.interactionHint': '左键拖动平移，右键拖动旋转，滚轮缩放；悬停或点击恒星点亮相邻节点，聚焦画布后可用方向键逐个浏览。' });
    messages.en['view.disabled'] = 'This workbench is disabled by a feature switch.'; messages.zh['view.disabled'] = '该工作台已被功能开关停用。';
    Object.assign(messages.zh, {"ui.badge":"v5 · 本地知识运行时","ui.refresh":"刷新","ui.retry":"重试","ui.updated":"更新于 {time}","ui.type.memory":"记忆","ui.type.experience":"经验","ui.type.skill":"技能","ui.type.rule":"规则","ui.type.other":"知识","stat.nodes":"节点","stat.themes":"主题","stat.relations":"关系","stat.pending":"待处理","stat.runs":"运行","star.description":"深空星海：Engram 根恒星居中，主题是主星，记忆、经验与技能像恒星环绕其运行；可切上下分层，拖拽旋转、滚轮缩放，点击查看元数据。","star.layout":"布局","star.orbit":"星海","star.layered":"上下分层","star.flags":"显示","star.flag.labels":"文字","star.flag.layers":"层环","star.flag.relations":"关系","star.flag.motion":"运动","star.flag.breathing":"呼吸","star.flag.stardust":"星尘","star.legend":"主题图例","star.selected":"选中节点","star.selectHint":"点击画布上的节点，在这里查看它的元数据。","star.empty":"还没有沉淀任何节点。","star.canvas":"知识星图，共 {nodes} 个节点、{themes} 个主题。图例与选中节点详情提供文字替代。","tree.description":"主题把记忆、经验与技能按话题聚合。这张地图是只读的。","tree.empty":"还没有主题。","tree.nodeCount":"{count} 个节点","inbox.description":"复核待处理的记忆、经验与技能。写操作遵循功能开关与领域规则。","inbox.empty":"待复核队列已清空。","skills.description":"智能体起草的技能先在这里等待审阅。读完整正文与来源，再决定批准、修订或停用；外部技能保持只读。","skills.empty":"还没有技能，可在下方新建草案。","trace.description":"治理运行与最近 GAM outbox 事件。这张轨迹是只读的。","trace.runs":"治理运行","trace.outbox":"最近 outbox","trace.empty":"还没有治理运行记录。","trace.outboxEmpty":"还没有 outbox 事件。","trace.started":"开始","trace.ended":"结束","trace.status":"状态","trace.kind":"类型","trace.error":"错误","trace.duration":"耗时","trace.actor":"操作者","trace.revision":"修订 {revision}","controls.description":"实时功能开关。修改由宿主应用并记录到控制面。","controls.on":"开","controls.off":"关","controls.clear":"清除覆盖","controls.override":"覆盖值：{value}","controls.group.other":"其他","common.unknown":"未知","common.notAvailable":"—"});
    Object.assign(messages.en, { 'ui.type.root': 'Root', 'ui.type.theme': 'Theme' });
    Object.assign(messages.zh, { 'ui.type.root': '主星', 'ui.type.theme': '主题' });
    function interpolate(template, params) { return params ? String(template).replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match) : String(template); }
    Object.assign(messages.en, {"skills.eyebrow":"Skill studio","studio.new":"New draft","studio.search":"Search skills","studio.search.placeholder":"Search name, summary or tag","studio.search.empty":"No skills match this search.","studio.filter.drafts":"Pending drafts","studio.filter.active":"Active","studio.filter.inactive":"Paused & retired","studio.filter.external":"External","studio.empty.drafts":"No drafts waiting for review. New skills proposed by the agent during sleep review arrive here first.","studio.empty.active":"No active skills yet. Approve a draft or create one by hand.","studio.empty.inactive":"No paused or retired skills.","studio.empty.external":"No external skills were found.","studio.source.sleep":"Auto-captured","studio.source.local":"Local record","studio.state.draft":"Draft","studio.state.active":"Active","studio.state.deprecated":"Paused","studio.state.retired":"Retired","studio.detail.loading":"Reading the skill document…","studio.detail.error":"Could not load the skill details: {error}","studio.detail.choose":"Select a skill on the left to read its full document.","studio.detail.document":"Document","studio.detail.when":"When to use","studio.detail.body":"Skill document","studio.detail.metadata":"Details","studio.detail.history":"Revisions","studio.detail.reviews":"Reviews","studio.detail.source":"Provenance","studio.detail.files":"Files","studio.detail.updated":"Updated {time}","studio.detail.revision":"Revision {revision}","studio.detail.revHash":"rev {hash}","studio.origin.sleep":"Slept on source {source} · batch {batch} · {time}","studio.origin.local":"Recorded outside sleep review (manual, import or fork).","studio.flag.model":"Model-invocable","studio.flag.user":"User-invocable","studio.flag.yes":"Yes","studio.flag.no":"No","studio.flag.unset":"Default","studio.timeline.empty":"No history yet.","studio.reviews.empty":"No reviews recorded yet.","studio.files.empty":"No files listed.","studio.action.activate":"Approve & activate","studio.action.revise":"Revise","studio.action.deprecate":"Pause","studio.action.retire":"Retire","studio.action.restore":"Restore","studio.confirm.deprecate":"This skill will leave active use. You can still revise or retire it. Pause it?","studio.confirm.retire":"This skill moves to the recycle bin and can be restored later. Retire it?","studio.confirm":"Confirm","studio.cancel":"Cancel","studio.retry":"Try again","studio.reviewer.hint":"Reviewer required to approve","studio.draft.note":"A draft only becomes active after a named person approves it.","studio.editor.new":"Create a draft by hand","studio.editor.revise":"Revise as a new draft revision","studio.editor.hint.new":"Name, summary and document are required. The new skill starts as a draft.","studio.editor.hint.revise":"Saving creates a new revision and returns the skill to pending review. Existing history is kept.","studio.field.name":"Name","studio.field.description":"Summary","studio.field.whenToUse":"When to use","studio.field.tags":"Tags","studio.field.body":"Skill document (Markdown)","studio.field.model":"Available to the model","studio.field.user":"Invocable by the user","studio.placeholder.tags":"Separate with commas","studio.save.revision":"Save revision","studio.create":"Create draft","studio.template":"Use template","studio.external.lead":"External skills stay read-only. You can disable, ignore or fork one into your own draft, and accept upstream changes explicitly.","studio.external.configured":"External skill states come from the configured sources. Source files are never modified here.","studio.external.noActions":"No actions are available for this state.","studio.error.emptyBody":"The skill document is empty or unavailable.","studio.reviewedBy":"{decision} · {reviewer}","studio.noReason":"No note"});
    Object.assign(messages.zh, {"skills.eyebrow":"技能工作室","studio.new":"手工新建","studio.search":"搜索技能","studio.search.placeholder":"搜索名称、简介或标签","studio.search.empty":"没有匹配这次搜索的技能。","studio.filter.drafts":"待审草案","studio.filter.active":"生效中","studio.filter.inactive":"停用与回收","studio.filter.external":"外部技能","studio.empty.drafts":"没有等待审阅的草案。智能体在睡后整理里提出的新技能会先出现在这里。","studio.empty.active":"还没有生效的技能。可批准一个草案，或手工新建。","studio.empty.inactive":"没有停用或回收的技能。","studio.empty.external":"没有发现外部技能。","studio.source.sleep":"自动沉淀","studio.source.local":"本地记录","studio.state.draft":"待审","studio.state.active":"生效中","studio.state.deprecated":"已停用","studio.state.retired":"已回收","studio.detail.loading":"正在读取技能文档…","studio.detail.error":"读取技能详情失败：{error}","studio.detail.choose":"在左侧选择一个技能，查看完整文档。","studio.detail.document":"技能文档","studio.detail.when":"何时使用","studio.detail.body":"技能正文","studio.detail.metadata":"属性","studio.detail.history":"修订记录","studio.detail.reviews":"审阅记录","studio.detail.source":"来源","studio.detail.files":"文件","studio.detail.updated":"更新于 {time}","studio.detail.revision":"修订 {revision}","studio.detail.revHash":"摘要 {hash}","studio.origin.sleep":"来自 {source} 的睡后整理 · 批次 {batch} · {time}","studio.origin.local":"记录于非睡后整理（手工、导入或 fork）。","studio.flag.model":"模型可调用","studio.flag.user":"用户可调用","studio.flag.yes":"是","studio.flag.no":"否","studio.flag.unset":"默认","studio.timeline.empty":"还没有历史记录。","studio.reviews.empty":"还没有审阅记录。","studio.files.empty":"没有文件。","studio.action.activate":"批准启用","studio.action.revise":"修订","studio.action.deprecate":"弃用","studio.action.retire":"退役","studio.action.restore":"恢复","studio.confirm.deprecate":"弃用后将从生效技能中退出，仍可修订或退役。确认弃用？","studio.confirm.retire":"退役会移到回收区，之后可以恢复。确认退役？","studio.confirm":"确认","studio.cancel":"取消","studio.retry":"重试","studio.reviewer.hint":"批准启用必须填写复核人","studio.draft.note":"草案只有经具名的人批准后才会生效。","studio.editor.new":"手工新建草案","studio.editor.revise":"修订为新草案版本","studio.editor.hint.new":"名称、简介和正文为必填。新建后先进入待审草案。","studio.editor.hint.revise":"保存会生成新的 revision，并回到待审草案；历史版本保留。","studio.field.name":"名称","studio.field.description":"简介","studio.field.whenToUse":"何时使用","studio.field.tags":"标签","studio.field.body":"技能正文（Markdown）","studio.field.model":"模型可自动调用","studio.field.user":"用户可直接调用","studio.placeholder.tags":"用逗号分隔","studio.save.revision":"保存修订","studio.create":"创建草案","studio.template":"填入模板","studio.external.lead":"外部技能保持只读。可禁用、忽略，或复制为自管草案；上游变化后由你确认接受。","studio.external.configured":"外部技能状态来自已配置的来源，这里永不改源文件。","studio.external.noActions":"这个状态没有可用操作。","studio.error.emptyBody":"技能正文为空或不可读取。","studio.reviewedBy":"{decision} · {reviewer}","studio.noReason":"无备注"});
    Object.assign(messages.en, {"studio.source.unknown":"Unknown source","studio.origin.unknown":"Origin could not be determined.","studio.origin.summary.sleep":"First captured by sleep review · {source} · batch {batch}","studio.origin.summary.local":"First recorded outside sleep review","studio.origin.summary.unknown":"First origin unknown","studio.origin.latest":"Latest revision #{revision} · {time}","studio.origin.latest.none":"No later revisions","studio.body.blocked":"The document is unavailable, so approval and revision are disabled.","reviewer.scope":"Reviewer (kept for this session)","inbox.skill.reviewHint":"Skill drafts are reviewed in Skills against the full document. The inbox never issues skill commands.","inbox.skill.reviewAction":"Open skill review","studio.external.alias":"Alias","studio.external.status":"Status","studio.external.status.disabled":"Disabled","studio.external.status.active":"Active","studio.external.status.ignored":"Ignored","studio.external.status.shadowed":"Shadowed","studio.external.status.changed":"Changed","studio.external.status.invalid":"Invalid","studio.discard.prompt":"This draft has unsaved edits. Discard them?","studio.discard.confirm":"Discard edits","studio.discard.cancel":"Keep editing"});
    Object.assign(messages.zh, {"studio.source.unknown":"来源未知","studio.origin.unknown":"无法确定来源。","studio.origin.summary.sleep":"首次沉淀：睡后整理 · {source} · 批次 {batch}","studio.origin.summary.local":"首次来源：非睡后整理记录","studio.origin.summary.unknown":"首次来源未知","studio.origin.latest":"最近修订 #{revision} · {time}","studio.origin.latest.none":"尚无后续修订","studio.body.blocked":"技能正文不可用，已禁用批准与修订。","reviewer.scope":"复核人（本会话沿用）","inbox.skill.reviewHint":"技能草案请在「技能管理」中对照完整正文审阅，沉淀台不直接下发技能命令。","inbox.skill.reviewAction":"去技能管理审阅","studio.external.alias":"别名","studio.external.status":"状态","studio.external.status.disabled":"已禁用","studio.external.status.active":"生效中","studio.external.status.ignored":"已忽略","studio.external.status.shadowed":"被遮蔽","studio.external.status.changed":"上游已变更","studio.external.status.invalid":"无效","studio.discard.prompt":"这份编辑尚未保存，确定放弃吗？","studio.discard.confirm":"放弃编辑","studio.discard.cancel":"继续编辑"});
    Object.assign(messages.en, {"wb.common.all":"All","wb.common.clearFilters":"Clear filters","wb.common.readonly":"Read-only","wb.common.uncategorized":"Uncategorized","wb.common.noExcerpt":"No excerpt provided.","wb.common.noData":"No details recorded.","wb.common.loading":"Loading…","wb.state.candidate":"Candidate","wb.state.verified":"Verified","wb.state.active":"Active","wb.state.weakened":"Weakened","wb.state.stale":"Stale","wb.state.superseded":"Superseded","wb.state.retired":"Retired","wb.state.rejected":"Rejected","wb.state.contested":"Contested","wb.state.expired":"Expired","wb.state.draft":"Draft","wb.state.deprecated":"Paused","wb.state.unknown":"Unknown","wb.loading":"Loading…","wb.error.title":"Could not load this workbench","wb.disabled.gotoControls":"Open Controls","wb.disabled.self":"Controls itself is disabled. Restore it from host settings or a saved switch override.","wb.disabled.reason":"Reason: {reason}","view.refreshFailed":"Refresh failed: {error}. Showing the previously loaded data.","view.refreshing":"Refreshing…","wb.guard.prompt":"This skill draft has unsaved edits. Discard them and continue?","wb.guard.discard":"Discard and continue","wb.guard.cancel":"Keep editing","command.refreshFailed":"The command ran, but the view could not be refreshed: {error}. This is not marked complete; refresh to verify the result.","inbox.eyebrow":"Review desk","inbox.lead":"Review pending candidates against their source and evidence, and keep experience evidence and outcomes current.","inbox.tab.pending":"To review {count}","inbox.tab.library":"Experience library {count}","inbox.queueTitle":"Review queue","inbox.truncated":"Showing {shown} of {total}","inbox.reviewActions":"Decision","inbox.noActions":"No actions are available in this state.","inbox.openLibrary":"Open in experience library","inbox.empty.pendingBody":"New candidates appear here after sleep review.","inbox.empty.filter":"No pending items of this type.","inbox.empty.libraryAvailable":"{count} experiences are already available in the library.","inbox.goLibrary":"Go to the experience library","inbox.empty.libraryBody":"New experience records arrive from sleep review. Evidence and outcomes can be added once a record exists.","inbox.sourceMissing":"Source record not found: {id}","inbox.evidence.heading":"Evidence ({count})","inbox.evidence.none":"No evidence attached yet.","inbox.feedback.heading":"Outcomes ({count})","inbox.feedback.none":"No outcomes recorded yet.","inbox.evidence.independence":"Independence key","inbox.evidence.actor":"Recorded by","inbox.verifyHint":"Verification needs {needKeys} independent supporting keys and at least one helped/hurt outcome. Currently: {keys} independent supports, {outcomes} helped/hurt outcomes.","inbox.sources.heading":"Evidence sources ({count})","inbox.sources.none":"No sources registered yet.","inbox.addSource":"Add source","inbox.evidence.chooseStance":"Stance","inbox.evidence.sourceLabel":"Evidence source","inbox.source.kindLabel":"Source type","inbox.source.uriLabel":"Source URI (optional)","inbox.source.titleLabel":"Source title (optional)","inbox.form.cancel":"Cancel","inbox.sourceMissingInline":"No sources yet — add one below, then attach evidence.","inbox.evidenceCountLabel":"{evidence} evidence · {feedback} outcomes","inbox.outcome.noteEmpty":"No note provided.","inbox.libraryTitle":"Experience library","tree.eyebrow":"Knowledge map","tree.lead":"Browse captured memories, experiences and skills by theme and type. Read a node and its relationships; this map is read-only.","tree.summary":"{themes} themes · {nodes} nodes · {edges} relations","tree.search":"Search nodes","tree.search.placeholder":"Search title, theme or type","tree.directory":"Directory","tree.matching":"Matching nodes","tree.empty":"No themes yet.","tree.empty.body":"Captured memories, experiences and skills will appear here.","tree.noMatch":"No nodes match this search and filter.","tree.selectPrompt":"Select a node to read its details.","tree.detail":"Node details","tree.loadingDetail":"Loading node details…","tree.detailError":"Could not load node details: {error}","tree.when":"When to use","tree.tags":"Tags","tree.scope":"Scope","tree.kind":"Kind","tree.confidence":"Confidence","tree.conditions":"Conditions","tree.environment":"Environment","tree.validFrom":"Valid from","tree.validUntil":"Valid until","tree.conditional":"Conditional rule","tree.conditionalReview":"Manual review required","tree.model":"Model invocation","tree.model.enabled":"Allowed","tree.model.disabled":"Disabled","tree.relations":"Relationships ({count})","tree.noRelations":"No relationships recorded.","tree.supersededBy":"Superseded by","tree.supersedes":"Supersedes","tree.noData":"No details are recorded for this node.","tree.updatedAt":"Updated {time}","tree.nodeMissing":"This node is no longer in the map. Select another node.","tree.loading":"Loading knowledge map…","trace.eyebrow":"Runtime trace","trace.lead":"Trace a run from its cursor and stats to the error and final outcome; inspect each outbox event and whether it was processed.","trace.tab.runs":"Runs {count}","trace.tab.outbox":"Events {count}","trace.summary":"{runs} runs · {outbox} events · {pending} pending","trace.window":"Filters apply to the last {shown} loaded records.","trace.filter.all":"All","trace.status.succeeded":"Succeeded","trace.status.failed":"Failed","trace.status.running":"Running","trace.kind.all":"All kinds","trace.range.all":"All time","trace.range.24h":"Last 24 h","trace.range.7d":"Last 7 days","trace.searchRuns":"Search run id","trace.searchOutbox":"Search subject id","trace.eventType.all":"All event types","trace.processing.all":"All","trace.processing.pending":"Pending","trace.processing.processed":"Processed","trace.list.runs":"Run list","trace.list.outbox":"Event list","trace.empty.runs":"No governance runs recorded yet.","trace.empty.runsBody":"Runs appear here after a committed run is recorded.","trace.empty.outbox":"No outbox events yet.","trace.empty.outboxBody":"State changes append an event here.","trace.empty.filter":"No records match these filters.","trace.selectRun":"Select a run from the list to inspect its cursor, stats and error.","trace.selectEvent":"Select an event from the list to inspect its payload.","trace.detail.run":"Run details","trace.detail.event":"Event details","trace.started":"Started","trace.ended":"Finished","trace.duration":"Duration","trace.runningNow":"Running","trace.errorBlock":"Error","trace.cursor":"Cursor","trace.cursor.before":"Before","trace.cursor.after":"After","trace.cursor.null":"null (no value)","trace.cursor.same":"Cursor did not advance","trace.cursor.moved":"Cursor advanced","trace.stats":"Stats","trace.stats.empty":"No stats recorded.","trace.rawStats":"Raw stats JSON","trace.rawPayload":"Raw payload JSON","trace.subject":"Subject","trace.revision":"Revision {revision}","trace.created":"Created","trace.processed":"Processed","trace.notProcessed":"Not processed yet","trace.payload":"Payload","trace.payload.empty":"No payload recorded.","trace.metric.total":"Total items","trace.metric.created":"Created","trace.metric.duplicates":"Duplicates","trace.metric.failed":"Failed","controls.eyebrow":"Feature switches","controls.lead":"See what each switch controls. Changes apply immediately; clearing an override returns to the default.","controls.summary":"{enabled} active · {disabled} inactive · {overridden} overridden","controls.search":"Search switches","controls.search.placeholder":"Search name, id, owner or effect path","controls.filter.all":"All","controls.filter.active":"Active","controls.filter.off":"Inactive","controls.filter.blocked":"Blocked by dependency","controls.filter.overridden":"Overridden","controls.defaultOn":"Default: on","controls.defaultOff":"Default: off","controls.overrideOn":"Override: on","controls.overrideOff":"Override: off","controls.overrideNone":"Not overridden","controls.effect":"Effect","controls.effectValue":"Frontend {frontend} · Backend {backend}","controls.effectUnavailable":"Effect path not reported","controls.depends":"Depends on","controls.dependsNone":"No dependencies","controls.dependsActive":"{id} · active","controls.dependsOff":"{id} · not active","controls.dependsMissing":"{id} · not registered","controls.state.active":"Active","controls.state.offDefault":"Inactive (default)","controls.state.offManual":"Inactive (turned off)","controls.state.blocked":"Blocked by dependency","controls.blocked":"Requested on, blocked by dependency: {deps}","controls.switchOn":"Requested on","controls.switchOff":"Requested off","controls.toggle":"Toggle switch {title}","controls.restoreDefault":"Restore default","controls.empty":"No feature switches are registered.","controls.noMatch":"No switches match this filter.","controls.busy":"Applying switch change…","controls.clear":"Restore default","trace.asOf":"Data as of {time}","trace.eventType.node.created":"Node created","trace.eventType.node.revised":"Node revised","trace.eventType.node.transitioned":"Node state changed","trace.eventType.edge.created":"Relation created"});
    Object.assign(messages.zh, {"wb.common.all":"全部","wb.common.clearFilters":"清除筛选","wb.common.readonly":"只读","wb.common.uncategorized":"未分类","wb.common.noExcerpt":"未提供摘录。","wb.common.noData":"未记录详情。","wb.common.loading":"正在加载…","wb.state.candidate":"候选","wb.state.verified":"已验证","wb.state.active":"生效中","wb.state.weakened":"已减弱","wb.state.stale":"已过期","wb.state.superseded":"已被取代","wb.state.retired":"已退役","wb.state.rejected":"已拒绝","wb.state.contested":"有争议","wb.state.expired":"已过期","wb.state.draft":"草案","wb.state.deprecated":"已停用","wb.state.unknown":"未知","wb.loading":"正在加载…","wb.error.title":"无法读取这个工作面","wb.disabled.gotoControls":"打开控制台","wb.disabled.self":"控制台自身已被停用，请在宿主设置或已保存的功能开关覆盖中恢复。","wb.disabled.reason":"原因：{reason}","view.refreshFailed":"刷新失败：{error}。当前仍显示上次加载的数据。","view.refreshing":"正在刷新…","wb.guard.prompt":"这份技能编辑尚未保存。放弃修改并继续？","wb.guard.discard":"放弃并继续","wb.guard.cancel":"继续编辑","command.refreshFailed":"命令已执行，但重新读取 View 失败：{error}。界面不标记成功，请刷新核对结果。","inbox.eyebrow":"复核台","inbox.lead":"对照来源与证据复核待处理候选，并持续补全经验的证据与结果。","inbox.tab.pending":"待复核 {count}","inbox.tab.library":"经验库 {count}","inbox.queueTitle":"待复核队列","inbox.truncated":"显示 {shown} / 共 {total}","inbox.reviewActions":"复核动作","inbox.noActions":"当前状态没有可执行动作。","inbox.openLibrary":"在经验库中查看证据","inbox.empty.pendingBody":"新的候选会在睡后整理后出现在这里。","inbox.empty.filter":"此类型没有待复核条目。","inbox.empty.libraryAvailable":"经验库已有 {count} 条记录。","inbox.goLibrary":"去经验库","inbox.empty.libraryBody":"新的经验记录来自睡后整理。有记录后才能补证据与结果。","inbox.sourceMissing":"来源记录缺失：{id}","inbox.evidence.heading":"证据（{count}）","inbox.evidence.none":"还没有附加证据。","inbox.feedback.heading":"结果（{count}）","inbox.feedback.none":"还没有记录结果。","inbox.evidence.independence":"独立性键","inbox.evidence.actor":"记录人","inbox.verifyHint":"验证需要 {needKeys} 个独立支持键和至少 1 条 helped/hurt 结果。当前：{keys} 个独立支持、{outcomes} 条有效结果。","inbox.sources.heading":"证据来源（{count}）","inbox.sources.none":"还没有登记来源。","inbox.addSource":"添加来源","inbox.evidence.chooseStance":"立场","inbox.evidence.sourceLabel":"证据来源","inbox.source.kindLabel":"来源类型","inbox.source.uriLabel":"来源 URI（可选）","inbox.source.titleLabel":"来源标题（可选）","inbox.form.cancel":"取消","inbox.sourceMissingInline":"还没有来源，请先添加来源再附加证据。","inbox.evidenceCountLabel":"{evidence} 条证据 · {feedback} 条结果","inbox.outcome.noteEmpty":"未提供备注。","inbox.libraryTitle":"经验库","tree.eyebrow":"知识地图","tree.lead":"按主题与类型浏览沉淀的记忆、经验和技能。查看节点及其关系；这张地图是只读的。","tree.summary":"{themes} 主题 · {nodes} 节点 · {edges} 关系","tree.search":"搜索节点","tree.search.placeholder":"搜索标题、主题或类型","tree.directory":"目录","tree.matching":"匹配节点","tree.empty":"还没有主题。","tree.empty.body":"沉淀的记忆、经验与技能会出现在这里。","tree.noMatch":"没有匹配这次搜索与筛选的节点。","tree.selectPrompt":"从左侧选择一个节点查看详情。","tree.detail":"节点详情","tree.loadingDetail":"正在读取节点详情…","tree.detailError":"读取节点详情失败：{error}","tree.when":"何时使用","tree.tags":"标签","tree.scope":"适用范围","tree.kind":"种类","tree.confidence":"置信度","tree.conditions":"适用条件","tree.environment":"适用环境","tree.validFrom":"生效时间","tree.validUntil":"失效时间","tree.conditional":"条件规则","tree.conditionalReview":"需人工复核","tree.model":"模型调用","tree.model.enabled":"允许","tree.model.disabled":"禁用","tree.relations":"关系（{count}）","tree.noRelations":"未记录与其他节点的关系。","tree.supersededBy":"已被取代","tree.supersedes":"取代了","tree.noData":"这个节点没有可显示的详情。","tree.updatedAt":"更新于 {time}","tree.nodeMissing":"这个节点已不在当前地图中，请选择另一个节点。","tree.loading":"正在读取知识地图…","trace.eyebrow":"运行诊断","trace.lead":"从游标和统计追查一次运行，查看错误与结果；检查每条 outbox 事件及其处理状态。","trace.tab.runs":"运行 {count}","trace.tab.outbox":"事件 {count}","trace.summary":"{runs} 次运行 · {outbox} 条事件 · {pending} 条待处理","trace.window":"筛选仅针对当前载入的最近 {shown} 条记录。","trace.filter.all":"全部","trace.status.succeeded":"成功","trace.status.failed":"失败","trace.status.running":"进行中","trace.kind.all":"全部类型","trace.range.all":"全部时间","trace.range.24h":"近 24 小时","trace.range.7d":"近 7 天","trace.searchRuns":"搜索 run id","trace.searchOutbox":"搜索 subject id","trace.eventType.all":"全部事件类型","trace.processing.all":"全部","trace.processing.pending":"待处理","trace.processing.processed":"已处理","trace.list.runs":"运行列表","trace.list.outbox":"事件列表","trace.empty.runs":"还没有治理运行记录。","trace.empty.runsBody":"提交的运行记录会出现在这里。","trace.empty.outbox":"还没有 outbox 事件。","trace.empty.outboxBody":"状态变更后会在这里追加事件。","trace.empty.filter":"没有符合这些条件的记录。","trace.selectRun":"从左侧选择一次运行，查看游标、统计和错误。","trace.selectEvent":"从左侧选择一条事件，查看它的载荷。","trace.detail.run":"运行详情","trace.detail.event":"事件详情","trace.started":"开始","trace.ended":"结束","trace.duration":"耗时","trace.runningNow":"进行中","trace.errorBlock":"错误","trace.cursor":"游标","trace.cursor.before":"之前","trace.cursor.after":"之后","trace.cursor.null":"null（无值）","trace.cursor.same":"游标未推进","trace.cursor.moved":"游标已推进","trace.stats":"统计","trace.stats.empty":"未记录统计。","trace.rawStats":"原始 stats JSON","trace.rawPayload":"原始 payload JSON","trace.subject":"对象","trace.revision":"修订 {revision}","trace.created":"创建于","trace.processed":"处理时间","trace.notProcessed":"尚未处理","trace.payload":"载荷","trace.payload.empty":"无 payload。","trace.metric.total":"总条目","trace.metric.created":"新建","trace.metric.duplicates":"重复","trace.metric.failed":"失败","controls.eyebrow":"功能开关","controls.lead":"看清每个开关控制什么。修改立即生效，清除覆盖回到默认值。","controls.summary":"{enabled} 个生效中 · {disabled} 个已停用 · {overridden} 个已覆盖","controls.search":"搜索开关","controls.search.placeholder":"搜索名称、id、owner 或生效点","controls.filter.all":"全部","controls.filter.active":"生效中","controls.filter.off":"已停用","controls.filter.blocked":"被依赖阻塞","controls.filter.overridden":"已覆盖","controls.defaultOn":"默认：开","controls.defaultOff":"默认：关","controls.overrideOn":"覆盖：开","controls.overrideOff":"覆盖：关","controls.overrideNone":"未覆盖","controls.effect":"生效点","controls.effectValue":"前端 {frontend} · 后端 {backend}","controls.effectUnavailable":"未提供生效点","controls.depends":"依赖","controls.dependsNone":"无依赖","controls.dependsActive":"{id} · 生效中","controls.dependsOff":"{id} · 未启用","controls.dependsMissing":"{id} · 未登记","controls.state.active":"生效中","controls.state.offDefault":"已停用（默认）","controls.state.offManual":"已手动停用","controls.state.blocked":"被依赖阻塞","controls.blocked":"已请求开启，被依赖阻塞：{deps}","controls.switchOn":"已请求开启","controls.switchOff":"已请求关闭","controls.toggle":"切换开关 {title}","controls.restoreDefault":"恢复默认","controls.empty":"没有登记任何功能开关。","controls.noMatch":"没有符合条件的开关。","controls.busy":"正在应用开关修改…","controls.clear":"恢复默认","trace.asOf":"数据截至 {time}","trace.eventType.node.created":"节点创建","trace.eventType.node.revised":"节点修订","trace.eventType.node.transitioned":"节点状态变更","trace.eventType.edge.created":"关系创建"});
    Object.assign(messages.en, {"studio.template":"Fill local example template","studio.template.hint":"Fills an example template only in this editor. It is not an import and never accesses the network.","studio.filter.deprecated":"Deprecated","studio.filter.retired":"Recycle bin","studio.empty.deprecated":"No deprecated skills. Deprecated skills leave search/injection and can be revised or retired.","studio.empty.retired":"The recycle bin is empty. Retired skills keep their content and history and can be restored to draft.","studio.notice.deprecated":"Deprecated skills are not retrieved or injected. Revise to send them back to draft, or retire them to the recycle bin.","studio.notice.retired":"Retired items keep their content and history. Restore returns to draft and still needs a fresh reviewer approval.","studio.source.sleep":"Sleep review","studio.source.local":"Manual or legacy local draft","studio.source.fork":"Copied from external skill","studio.source.import":"Imported from file","studio.origin.summary.local":"First created by hand or legacy local draft","studio.origin.summary.fork":"First copied from external skill {source}","studio.origin.summary.import":"First imported from {filename}","studio.origin.latest":"Later revision #{revision} · {time} · {actor}{reason}","studio.origin.local":"Created locally by hand or a legacy local draft.","studio.origin.fork":"Copied from external skill {id}","studio.origin.import":"Imported from {filename} · source sha256 {hash}","studio.origin.sleepMeta":"source {source} · batch {batch} · item #{item} · {time}","studio.sleep.statusLine":"Item status: {status}","studio.sleep.status.created":"Created by this item","studio.sleep.status.duplicate":"Duplicate hit pointing to an existing draft","studio.sleep.status.failed":"Extraction failed","studio.sleep.status.unknown":"Unknown","studio.evidence.none":"No source excerpt was recorded.","reviewer.scope":"Reviewer signature (not authenticated identity) · kept for this session","studio.reviewer.disclaimer":"Reviewer names are user signatures, not verified login identities.","studio.detail.tab.body":"Document","studio.detail.tab.files":"Files ({count})","studio.detail.tab.records":"Records","studio.files.count":"{count} files","studio.files.readonly":"Read-only · never executed","studio.files.loading":"Reading file…","studio.files.select":"Select a file to preview it.","studio.files.retry":"Try again","studio.files.role.document":"Skill document","studio.files.role.script":"Script","studio.files.role.reference":"Reference","studio.files.role.other":"File","studio.files.error.notFound":"This file is not in the current revision manifest.","studio.files.error.notText":"This file is binary or not valid UTF-8 text; only size and hash are shown.","studio.files.error.tooLarge":"This file exceeds the 256 KiB text preview limit; its content was not loaded.","studio.files.error.corrupt":"This file no longer matches the manifest hash/size; its content was not shown.","studio.files.error.unknown":"The file could not be previewed: {code}","studio.import.open":"Import SKILL.md","studio.import.title":"Import SKILL.md as draft","studio.import.tab.file":"Choose file","studio.import.tab.paste":"Paste content","studio.import.lead":"Imports one Markdown file as a draft. It never runs commands or follows links.","studio.import.fileHint":"Reads only the chosen file bytes. The local path is not sent, and its commands are not executed.","studio.import.fileOnly":"Single SKILL.md only. Folders, multi-file selections, archives, images and binaries are out of scope.","studio.import.choose":"Choose a single .md file","studio.import.pasteLabel":"SKILL.md content","studio.import.pastePlaceholder":"Paste a SKILL.md document with frontmatter.","studio.import.filename":"Filename (display / diagnostics only)","studio.import.filenamePlaceholder":"SKILL.md","studio.import.boundary":"Only this Markdown is imported; links, directories and scripts are not fetched. The server validates strictly and normalizes frontmatter. The result is a draft.","studio.import.submit":"Import as draft","studio.import.close":"Close","studio.import.success":"Imported as a new draft.","studio.import.disabled":"Import is disabled by the skill.import switch in Controls.","studio.import.diagnostics":"Diagnostics","studio.import.duplicate":"This skill already exists as {name} ({state}, revision {revision}).","studio.import.openExisting":"Open existing skill","studio.import.warnings":"Import warnings","studio.import.dismiss":"Dismiss","studio.import.tooLargeLocal":"Decoded file is {size} bytes, above the 40960 byte import limit. Nothing was sent.","studio.import.requestTooLarge":"The request is too large for the 64 KiB route limit. Nothing was sent.","studio.import.fileRead":"Could not read the selected file bytes.","studio.import.empty":"Choose a file or paste a SKILL.md document first.","studio.import.discardPrompt":"This import has unsaved input. Discard it?","studio.import.discard":"Discard","studio.import.keep":"Keep editing","studio.import.bytes":"{size} bytes","studio.import.tooManyFiles":"Choose exactly one .md file.","studio.import.notMarkdown":"Only .md files are accepted.","studio.import.failed":"Import failed: {code}","studio.external.status.missing":"Missing","studio.external.needAttention":"Needs attention","studio.external.diagnostics":"Root diagnostics","studio.external.invalidEntries":"Invalid skills","studio.external.missingEntries":"Missing skills","studio.external.missingNote":"Previously indexed but not found in this scan. Read-only; not selectable or actionable.","studio.external.roots":"Source roots (earlier is higher priority)","studio.external.rootChip":"Root #{index} · {priority}","studio.external.priority.highest":"highest priority","studio.external.priority.lower":"lower priority","studio.external.kind":"Kind","studio.external.displayPath":"Display path","studio.external.root":"Source root","studio.external.digest":"Digest","studio.external.effective":"Effective","studio.external.flags":"Flags","studio.external.flagsValue":"model {model} · user {user}","studio.external.shadowedBy":"Shadowed by {name} ({id}); earlier root wins. Pick “Prefer this” to move priority.","studio.external.shadowedUnknown":"Shadowed by an unknown entry ({id}).","studio.external.changedNote":"Content differs from the last index baseline; it is not active until you accept the changes.","studio.external.disabledConfig":"Disabled by configuration.","studio.external.disabledOverlay":"Disabled in the overlay.","studio.external.switchOff":"External skills are disabled by skill.external in Controls. Read-only diagnostics remain visible; actions are unavailable.","studio.external.overlayOff":"Overlay actions are disabled by skill.external.overlay.","studio.external.forkOff":"Fork is disabled by skill.external.fork.","studio.external.showFullDigest":"Show full digest","studio.external.diagnosticLine":"{code} · root #{rootIndex} · {path}","studio.external.error":"Error"});
    Object.assign(messages.zh, {"studio.template":"填入本地示例模板","studio.template.hint":"只在当前编辑器内填入示例模板，不是导入，不访问网络。","studio.filter.deprecated":"已弃用","studio.filter.retired":"回收站","studio.empty.deprecated":"没有已弃用的技能。已弃用技能不参与检索与注入，可修订重审或移入回收站。","studio.empty.retired":"回收站为空。回收站不删除内容与历史，恢复后回到待审草案。","studio.notice.deprecated":"已弃用技能不参与检索与注入；修订可回到待审草案，退役后进入回收站。","studio.notice.retired":"回收站不删除内容与历史；恢复后回到待审草案，仍需复核人重新批准启用。","studio.source.sleep":"睡后整理","studio.source.local":"手工新建或历史本地草案","studio.source.fork":"从外部技能复制","studio.source.import":"从文件导入","studio.origin.summary.local":"首次来源：手工新建或历史本地草案","studio.origin.summary.fork":"首次来源：从外部技能复制 · {source}","studio.origin.summary.import":"首次来源：从文件导入 · {filename}","studio.origin.latest":"后续修订 #{revision} · {time} · {actor}{reason}","studio.origin.local":"手工新建或历史本地草案。","studio.origin.fork":"从外部技能 {id} 复制","studio.origin.import":"从文件 {filename} 导入 · 源 sha256 {hash}","studio.origin.sleepMeta":"来源 {source} · 批次 {batch} · 条目 #{item} · {time}","studio.sleep.statusLine":"条目状态：{status}","studio.sleep.status.created":"本条创建","studio.sleep.status.duplicate":"重复命中指向已有草案","studio.sleep.status.failed":"提取失败","studio.sleep.status.unknown":"未知","studio.evidence.none":"未记录原文引用。","reviewer.scope":"复核人（署名，非登录身份验证）· 本会话沿用","studio.reviewer.disclaimer":"复核人为用户署名，并非已验证的登录身份。","studio.detail.tab.body":"正文","studio.detail.tab.files":"文件（{count}）","studio.detail.tab.records":"记录","studio.files.count":"{count} 个文件","studio.files.readonly":"只读 · 不会执行","studio.files.loading":"正在读取文件…","studio.files.select":"选择一个文件查看只读预览。","studio.files.retry":"重试","studio.files.role.document":"技能文档","studio.files.role.script":"脚本","studio.files.role.reference":"参考文件","studio.files.role.other":"文件","studio.files.error.notFound":"当前版本的清单中没有这个文件。","studio.files.error.notText":"该文件是二进制或非 UTF-8 文本，只显示大小与摘要。","studio.files.error.tooLarge":"该文件超过 256 KiB 文本预览上限，未加载正文。","studio.files.error.corrupt":"该文件与清单中的摘要/大小不一致，未显示内容。","studio.files.error.unknown":"无法预览该文件：{code}","studio.import.open":"导入 SKILL.md","studio.import.title":"导入 SKILL.md 为草案","studio.import.tab.file":"选择文件","studio.import.tab.paste":"粘贴内容","studio.import.lead":"只导入这一个 Markdown 文件为草案；不执行其中命令，不抓取正文链接。","studio.import.fileHint":"只读取所选文件的字节，本机路径不发送，不执行其中命令。","studio.import.fileOnly":"仅支持单个 SKILL.md；目录、多文件、压缩包、图片和二进制资源不在 P0 范围。","studio.import.choose":"选择单个 .md 文件","studio.import.pasteLabel":"SKILL.md 内容","studio.import.pastePlaceholder":"粘贴带 frontmatter 的 SKILL.md 文档","studio.import.filename":"文件名（仅显示与诊断，不用于读写路径）","studio.import.filenamePlaceholder":"SKILL.md","studio.import.boundary":"只导入这一个 Markdown，不抓正文链接/目录/脚本；服务端严格校验并规范化 frontmatter；导入后是待审草案。","studio.import.submit":"导入为草案","studio.import.close":"关闭","studio.import.success":"已导入为新的待审草案。","studio.import.disabled":"导入已被控制台中的 skill.import 开关停用。","studio.import.diagnostics":"诊断","studio.import.duplicate":"相同内容已存在：{name}（{state}，修订 {revision}）。","studio.import.openExisting":"打开已有技能","studio.import.warnings":"导入提示","studio.import.dismiss":"关闭提示","studio.import.tooLargeLocal":"解码后 {size} 字节，超过 40960 字节导入上限；未发送任何数据。","studio.import.requestTooLarge":"请求超过 64 KiB 路由上限，未发送任何数据。","studio.import.fileRead":"无法读取所选文件字节。","studio.import.empty":"请先选择文件或粘贴 SKILL.md 内容。","studio.import.discardPrompt":"导入内容尚未提交，确定放弃吗？","studio.import.discard":"放弃","studio.import.keep":"继续编辑","studio.import.bytes":"{size} 字节","studio.import.tooManyFiles":"只能选择一个 .md 文件。","studio.import.notMarkdown":"仅接受 .md 文件。","studio.import.failed":"导入失败：{code}","studio.external.status.missing":"缺失","studio.external.needAttention":"需要处理","studio.external.diagnostics":"来源根诊断","studio.external.invalidEntries":"无效技能","studio.external.missingEntries":"缺失技能","studio.external.missingNote":"先前索引过、本次扫描未找到；仅只读展示，不可操作。","studio.external.roots":"来源根（越靠前优先级越高）","studio.external.rootChip":"来源根 #{index} · {priority}","studio.external.priority.highest":"最高优先级","studio.external.priority.lower":"较低优先级","studio.external.kind":"类型","studio.external.displayPath":"显示路径","studio.external.root":"来源根","studio.external.digest":"摘要","studio.external.effective":"生效","studio.external.flags":"能力标记","studio.external.flagsValue":"模型 {model} · 用户 {user}","studio.external.shadowedBy":"被 {name}（{id}）遮蔽；同名时来源根靠前者优先。可选择“优先此项”调整优先级。","studio.external.shadowedUnknown":"被未知条目（{id}）遮蔽。","studio.external.changedNote":"内容较上次索引已变，当前不可生效；接受变更后更新基线。","studio.external.disabledConfig":"已被配置禁用。","studio.external.disabledOverlay":"已在覆盖层禁用。","studio.external.switchOff":"外部技能已被控制台 skill.external 开关停用；仍可查看只读诊断，动作不可用。","studio.external.overlayOff":"覆盖层动作已被 skill.external.overlay 停用。","studio.external.forkOff":"复制为草稿已被 skill.external.fork 停用。","studio.external.showFullDigest":"展开完整摘要","studio.external.diagnosticLine":"{code} · 来源根 #{rootIndex} · {path}","studio.external.error":"错误"});
    Object.assign(messages.en, {"inbox.tab.rules":"Rules ({count})","inbox.rules.heading":"Rules","inbox.rules.empty":"No rules yet.","inbox.rules.detailUnavailable":"Rule details are unavailable for this draft. Refresh the inbox before confirming; no activation is offered from a summary.","inbox.rules.pendingHint":"Open this exact rule version in the Rules tab to review its full text and confirmation digest.","inbox.rules.openReview":"Open rules review","inbox.rules.digestLabel":"Confirmation digest","inbox.rules.conditional":"Conditional rule","inbox.rules.unconditional":"Unconditional rule","inbox.rules.scope":"Scope: {scope}","inbox.rules.environment":"Environment: {environment}","inbox.rules.valid":"Valid: {from} → {until}","inbox.rules.confirmedBy":"Confirmed by {reviewer} at {time} (draft rev {revision})","inbox.rules.confirmationNone":"No verified user confirmation is recorded for this active rule.","inbox.rules.openConfirm":"Review and confirm this version","inbox.rules.activationDisabled":"Activation is unavailable because rule.review is off.","inbox.rules.retirementDisabled":"Retirement is unavailable because rule.lifecycle is off.","inbox.rules.retire":"Retire rule","inbox.rules.cancel":"Cancel","inbox.rules.truncated":"Showing {shown} of {total} rules.","inbox.rules.confirm.title":"Confirm this version","inbox.rules.confirm.summary":"“{title}” · revision {revision} · digest {digest}…","inbox.rules.confirm.consequence":"Confirming makes this exact version active. Later edits or retirement remain in your hands.","inbox.rules.confirm.accept":"Confirm this version","inbox.rules.retire.title":"Retire this rule?","inbox.rules.retire.consequence":"Retiring removes this rule from active use. It stays in history with this state change.","inbox.rules.retire.accept":"Confirm retirement","inbox.rules.error.stale":"This rule content or revision has changed. Nothing was activated; refresh and review again.","inbox.rules.error.conflict":"This version was already handled by another confirmation. Nothing changed.","inbox.rules.error.required":"The confirmation details are missing or invalid. Nothing changed.","inbox.rules.error.featureOff":"A required rule feature is disabled. Nothing changed.","inbox.rules.error.state":"This rule state changed. Refresh and review again.","inbox.rules.error.generic":"The rule action did not complete ({code}). The rule state is unchanged."});
    Object.assign(messages.zh, {"inbox.tab.rules":"规则（{count}）","inbox.rules.heading":"规则","inbox.rules.empty":"暂无规则。","inbox.rules.detailUnavailable":"此草案的规则详情不可用。请刷新复核台后重新核对；摘要里的内容不能用于确认生效。","inbox.rules.pendingHint":"请在「规则」标签打开这个确切版本，对照完整正文与确认摘要。","inbox.rules.openReview":"打开规则复核","inbox.rules.digestLabel":"确认摘要","inbox.rules.conditional":"有条件规则","inbox.rules.unconditional":"无条件规则","inbox.rules.scope":"范围：{scope}","inbox.rules.environment":"环境：{environment}","inbox.rules.valid":"有效期：{from} → {until}","inbox.rules.confirmedBy":"已由 {reviewer} 于 {time} 确认（草案修订 {revision}）","inbox.rules.confirmationNone":"这条 active 规则没有可核实的用户确认记录。","inbox.rules.openConfirm":"复核并确认此版","inbox.rules.activationDisabled":"rule.review 开关关闭，不能确认生效。","inbox.rules.retirementDisabled":"rule.lifecycle 开关关闭，不能退役。","inbox.rules.retire":"退役规则","inbox.rules.cancel":"取消","inbox.rules.truncated":"仅显示 {shown} / {total} 条规则。","inbox.rules.confirm.title":"确认此版生效","inbox.rules.confirm.summary":"“{title}” · 修订 {revision} · 摘要 {digest}…","inbox.rules.confirm.consequence":"确认后，这一确切版本进入 active。此后的修改或退役仍由你操作。","inbox.rules.confirm.accept":"确认此版生效","inbox.rules.retire.title":"确认退役这条规则？","inbox.rules.retire.consequence":"退役后此规则不再生效，历史中保留这次状态变化。","inbox.rules.retire.accept":"确认退役","inbox.rules.error.stale":"此规则内容或修订已变化，本次未生效；请刷新后重新核对。","inbox.rules.error.conflict":"此版本已由另一份确认处理，本次未生效。","inbox.rules.error.required":"确认信息缺失或无效，本次未生效。","inbox.rules.error.featureOff":"所需规则功能开关已关闭，本次未生效。","inbox.rules.error.state":"此规则状态已变化，请刷新后重新核对。","inbox.rules.error.generic":"规则操作未完成（{code}）；规则状态未改变。"});
    Object.assign(messages.en, {"inbox.capture.new":"Add rule","inbox.capture.editTitle":"Edit rule draft","inbox.capture.title":"Add rule","inbox.capture.save":"Save draft","inbox.capture.saveEdit":"Save draft changes","inbox.capture.edit":"Edit recall and text","inbox.capture.proposed":"Suggestion (not a condition; not applied)","inbox.capture.noRecall":"No effective recall condition yet. Saving a rule draft does not activate it.","inbox.capture.conflicts":"Conflicts with: {ids}","inbox.capture.blocked":"Activation is blocked until the recorded conflict is resolved.","inbox.capture.ineligible":"Activation is unavailable until this draft has a valid recall condition and no unresolved conflict.","inbox.capture.duplicate":"A draft for this topic already exists ({title}). Add to it or create a separate marked draft.","inbox.capture.duplicateExisting":"Supplement the existing draft","inbox.capture.duplicateCreate":"Create separately and mark","inbox.rules.error.recall":"A valid semantic recall condition is required before activation. Nothing was activated.","inbox.rules.error.conflictUnresolved":"Resolve the conflict family before activating this rule.","inbox.rules.error.duplicate":"An open draft already exists for this topic. Choose to edit it or explicitly create another."});
    Object.assign(messages.zh, {"inbox.capture.new":"新增规则","inbox.capture.editTitle":"编辑规则草稿","inbox.capture.title":"新增规则","inbox.capture.save":"保存草稿","inbox.capture.saveEdit":"保存草稿修改","inbox.capture.edit":"编辑正文和召回条件","inbox.capture.proposed":"建议（不是条件，未生效）","inbox.capture.noRecall":"还没有有效召回条件。保存规则草稿不会使它生效。","inbox.capture.conflicts":"冲突族：{ids}","inbox.capture.blocked":"存在未裁冲突，解决前不能确认生效。","inbox.capture.ineligible":"需先填写有效召回条件并解决未裁冲突，才能确认生效。","inbox.capture.duplicate":"此主题已有草稿（{title}）。请选择补充已有，或明确另建并标记。","inbox.capture.duplicateExisting":"补充已有提案","inbox.capture.duplicateCreate":"仍另建并标记","inbox.rules.error.recall":"激活前必须填写有效的语义召回条件；本次未生效。","inbox.rules.error.conflictUnresolved":"此规则存在未裁冲突，解决前不能确认生效。","inbox.rules.error.duplicate":"此主题已有未关闭草稿，请选择补充已有或明确另建。"});
    Object.assign(messages.en, {"studio.batch.title":"Pending review queue (batch)","studio.batch.stats":"Pending {pending} · Stale {stale}","studio.batch.selectAll":"Select all drafts","studio.batch.selectOne":"Select {name}","studio.batch.view":"View","studio.batch.age":"Draft age {days} days","studio.batch.staleHint":"Retire suggested (advice only) · {days} days ≥ {threshold} days","studio.batch.reason":"Retirement reason (required)","studio.batch.tags":"Tags (comma separated, max 16)","studio.batch.action.activate":"Approve selected","studio.batch.action.retire":"Retire selected","studio.batch.action.label":"Rewrite tags","studio.batch.confirmTitle":"Confirm batch {decision}","studio.batch.confirmLine":"{title} · rev {revision} · {revHash}","studio.batch.confirmNote":"Activation moves each draft to active. Retirement keeps content for restore. Tag rewriting only changes draft tags. Nothing is applied before you confirm.","studio.batch.confirm":"Confirm","studio.batch.cancel":"Cancel","studio.batch.running":"Batch review is running…","studio.batch.resultTitle":"{decision}: {succeeded} succeeded · {failed} failed","studio.batch.resultItemOk":"{title} · succeeded","studio.batch.resultItemFailed":"{title} · failed · {code}","studio.batch.error":"Batch review did not run: {code}","studio.batch.empty":"No drafts to review.","studio.batch.disabledHint":"Select drafts, enter a reviewer and provide the required reason or tags.","studio.batch.allOk":"All requested items succeeded.","studio.batch.partial":"Partial result: some items failed and stay selected.","studio.batch.failed":"No item succeeded.","studio.batch.staleOnly":"Retire suggested is advice only; nothing is retired automatically."});
    Object.assign(messages.zh, {"studio.batch.title":"待审队列（批量审）","studio.batch.stats":"待审 {pending} 条 · 超龄 {stale} 条","studio.batch.selectAll":"全选草案","studio.batch.selectOne":"选择 {name}","studio.batch.view":"查看","studio.batch.age":"草案已停留 {days} 天","studio.batch.staleHint":"建议退役（仅建议）· {days} 天 ≥ {threshold} 天","studio.batch.reason":"退役原因（必填）","studio.batch.tags":"标签（逗号分隔，最多 16 项）","studio.batch.action.activate":"批准所选","studio.batch.action.retire":"退役所选","studio.batch.action.label":"改写标签","studio.batch.confirmTitle":"确认批量{action}","studio.batch.confirmLine":"{title} · 版本 {revision} · {revHash}","studio.batch.confirmNote":"批准后进入生效中；退役后内容保留可恢复；改写标签只改待审草案标签。确认前不会应用任何变更。","studio.batch.confirm":"确认执行","studio.batch.cancel":"取消","studio.batch.running":"批量审批执行中…","studio.batch.resultTitle":"{decision}：成功 {succeeded} 条 · 失败 {failed} 条","studio.batch.resultItemOk":"{title} · 成功","studio.batch.resultItemFailed":"{title} · 失败 · {code}","studio.batch.error":"批量审批未执行：{code}","studio.batch.empty":"没有待审草案。","studio.batch.disabledHint":"请勾选草案、填写审批人并补齐必填原因或合法标签。","studio.batch.allOk":"全部请求条目已成功。","studio.batch.partial":"部分成功：失败条目保留勾选，可重试。","studio.batch.failed":"没有任何条目成功。","studio.batch.staleOnly":"“建议退役”只是提示，不会自动退役。"});
    // m8-P4 navigation copy: dual-form navigation, position preference and preference error notices (en/zh stay paired).
    Object.assign(messages.en, { 'nav.label': 'Engram navigation', 'nav.position': 'Navigation position', 'nav.position.top': 'Top', 'nav.position.left': 'Left', 'nav.expand': 'Expand navigation', 'nav.collapse': 'Collapse navigation', 'nav.expanded': 'expanded', 'nav.collapsed': 'collapsed', 'nav.pref.readFailed': 'Could not read the saved navigation preference. Using the default top bar.', 'nav.pref.invalid': 'The saved navigation preference is invalid. Using the default top bar.', 'nav.pref.rightRemoved': 'The saved right navigation position is no longer supported. Using the top bar and keeping the expanded state; the stored value was not overwritten.', 'nav.pref.writeFailed': 'Could not save the navigation preference: requested {requested}, still {current}. Nothing was saved.' });
    Object.assign(messages.zh, { 'nav.label': 'Engram 导航', 'nav.position': '导航位置', 'nav.position.top': '顶部', 'nav.position.left': '左侧', 'nav.expand': '展开导航', 'nav.collapse': '收起导航', 'nav.expanded': '已展开', 'nav.collapsed': '已收起', 'nav.pref.readFailed': '无法读取已保存的导航偏好，已回退为顶部横栏。', 'nav.pref.invalid': '已保存的导航偏好无效，已回退为顶部横栏。', 'nav.pref.rightRemoved': '已保存的右侧导航位置不再支持，已回退为顶部横栏并保留展开状态；不会覆写原存储值。', 'nav.pref.writeFailed': '导航偏好未能保存：请求 {requested}，当前仍为 {current}。本次未保存。' });
    // m8-P5 star map overlay copy (en/zh paired).
    Object.assign(messages.en, { 'star.entry': 'Star map', 'star.entry.disabled': 'The star map is turned off by the ui.star-map feature switch. Enable it in Controls to open the star map.', 'star.overlay.label': 'Knowledge star map', 'star.loading': 'Loading the star map…', 'star.error': 'The star map could not be loaded: {error}', 'star.disabled': 'The star map view is disabled: {reason}', 'star.close': 'Close star map', 'star.focus': 'Focus', 'star.deselect': 'Clear selection', 'star.aggregate': 'Group of {count} nodes', 'star.themeSummary': 'Theme {label} · {count} nodes', 'star.switchBusy': 'Saving display option “{name}”… other display switches are temporarily unavailable.' });
    Object.assign(messages.zh, { 'star.entry': '星图', 'star.entry.disabled': '星图已被 ui.star-map 功能开关关闭，请在控制台启用后再打开。', 'star.overlay.label': '知识星图', 'star.loading': '正在加载星图…', 'star.error': '星图加载失败：{error}', 'star.disabled': '星图视图已被停用：{reason}', 'star.close': '关闭星图', 'star.focus': '聚焦', 'star.deselect': '取消选中', 'star.aggregate': '{count} 个节点的聚合', 'star.themeSummary': '主题 {label} · {count} 个节点', 'star.switchBusy': '正在保存显示选项「{name}」，其他开关暂不可用。' });
    messages.en['star.description'] = 'Console-contained deep-space star map: Engram’s sun sits at the centre, themes are the main stars, and the selected theme’s memories, experiences, skills and rules orbit it. Left-drag to pan, right-drag to rotate, scroll to zoom, and double-click a node to focus it.';
    messages.zh['star.description'] = '控制台内的深空星图：Engram 根恒星居中，主题是主星，当前展开主题下的记忆、经验、技能与规则环绕其运行。左键拖动平移，右键拖动旋转，滚轮缩放，双击节点聚焦。';
    messages.en['star.interactionHint'] = 'Left-drag to pan, right-drag to rotate, scroll to zoom, double-click a node to focus, double-click empty space to reset, F focuses the selection and 0 resets the view. Arrow keys step through the visible units.';
    messages.zh['star.interactionHint'] = '左键拖动平移，右键拖动旋转，滚轮缩放，双击节点聚焦，双击空白处复位，F 聚焦当前选中，0 重置视角；方向键逐个浏览可见单元。';
    // m8-P6 registry copy: group labels, malformed-catalog notice and the generic unrendered-workbench fallback (en/zh paired).
    Object.assign(messages.en, { 'nav.group.main': 'Main', 'nav.group.system': 'System', 'nav.group.other': 'Other', 'nav.contrib.invalid': '{count} invalid contribution entries were ignored: {ids}', 'wb.unrendered.title': 'This workbench has no built-in renderer yet', 'wb.unrendered.body': 'Registered {title} ({id}), but this client has no renderer for it. Open Controls to manage its feature switches.' });
    Object.assign(messages.zh, { 'nav.group.main': '主区', 'nav.group.system': '系统', 'nav.group.other': '其他', 'nav.contrib.invalid': '已忽略 {count} 条无效贡献：{ids}', 'wb.unrendered.title': '这个工作台还没有内置渲染器', 'wb.unrendered.body': '已注册 {title}（{id}），但当前客户端没有它的渲染器。可打开控制台管理它的功能开关。' });
    let localeRuntime = null;
    const fallback = (key, params) => interpolate(Object.prototype.hasOwnProperty.call(messages.en, key) ? messages.en[key] : key, params);
    let tr = fallback;
    /** 旧版 v0.61.1 记忆螺旋标记（EngramGlyph）：侧栏与品牌共用同一套几何。 */
    function EngramIcon() {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', style: { display: 'block', flex: '0 0 auto' } },
        h('path', { d: 'M8 2.6A5.4 5.4 0 1 1 3.07 10.7' }),
        h('path', { d: 'M8 5.2A2.8 2.8 0 1 1 5.44 9.4' }),
        h('circle', { cx: 8, cy: 8, r: 1.05, fill: 'currentColor', stroke: 'none' }));
    }
    const TYPE_LABEL = { 'memory.fact': 'ui.type.memory', 'experience.lesson': 'ui.type.experience', 'skill.entry': 'ui.type.skill', 'rule.directive': 'ui.type.rule' };
    function typeText(typeId) { return tr(TYPE_LABEL[typeId] || 'ui.type.other'); }
    const UI_ICON_PATHS = {
      refresh: ['M20 12a8 8 0 1 1-2.34-5.66', 'M20 4v4h-4'], plus: ['M12 5v14', 'M5 12h14'], minus: ['M5 12h14'],
      overview: ['M4 4h7v7H4z', 'M13 4h7v7h-7z', 'M4 13h7v7H4z', 'M13 13h7v7h-7z'],
      'star-map': ['M12 3l2.2 6.6L21 12l-6.8 2.4L12 21l-2.2-6.6L3 12l6.8-2.4z'],
      tree: ['M12 4v16', 'M12 8H6v4', 'M12 13h6v4', 'M4 8h4', 'M16 13h4'],
      inbox: ['M4 5h16v14H4z', 'M4 13h5l1 2h4l1-2h5'],
      skills: ['M5 4h10l4 4v12H5z', 'M8 12h8', 'M8 16h5'],
      trace: ['M3 12h4l2-6 4 12 2-6h6'],
      controls: ['M5 7h14', 'M5 12h14', 'M5 17h14', 'M9 5v4', 'M15 10v4', 'M11 15v4'],
      workbench: ['M4 4h16v16H4z', 'M4 9h16', 'M9 9v11'],
      'position-top': ['M4 4h16v5H4z', 'M4 12h16v8H4z'],
      'position-left': ['M4 4h5v16H4z', 'M12 4h8v16h-8z'],
      'chevron-left': ['M14 6l-6 6 6 6'], 'chevron-right': ['M10 6l6 6-6 6'],
    };
    function uiIcon(name, size = 14) {
      const paths = UI_ICON_PATHS[name] || [];
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false', className: 'engram-icon' }, ...paths.map((d, index) => h('path', { key: 'i' + index, d })));
    }
    // m8-P4 navigation preferences: position/expanded live in one localStorage key; the hub only stores booleans.
    const NAV_POSITIONS = Object.freeze(['top', 'left']);
    const NAV_PREF_KEY = 'engram:ui.nav';
    const NAV_DEFAULT = Object.freeze({ position: 'top', expanded: false });
    function navStorage(storage) {
      if (storage) return storage;
      try { return typeof localStorage !== 'undefined' && localStorage ? localStorage : null; } catch { return null; }
    }
    function normalizeNavPrefs(value) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, prefs: { position: NAV_DEFAULT.position, expanded: NAV_DEFAULT.expanded } };
      if (value.v === 1 && value.position === 'right' && typeof value.expanded === 'boolean') return { ok: false, notice: 'rightRemoved', prefs: { position: NAV_DEFAULT.position, expanded: value.expanded } };
      if (value.v !== 1 || !NAV_POSITIONS.includes(value.position) || typeof value.expanded !== 'boolean') return { ok: false, prefs: { position: NAV_DEFAULT.position, expanded: NAV_DEFAULT.expanded } };
      return { ok: true, prefs: { position: value.position, expanded: value.expanded } };
    }
    function readNavPrefs(storage) {
      const store = navStorage(storage);
      const fallback = { position: NAV_DEFAULT.position, expanded: NAV_DEFAULT.expanded };
      if (!store || typeof store.getItem !== 'function') return { prefs: fallback, notice: 'readFailed', raw: null, stored: false };
      let raw;
      try { raw = store.getItem(NAV_PREF_KEY); } catch { return { prefs: fallback, notice: 'readFailed', raw: null, stored: false }; }
      if (raw === null || raw === undefined) return { prefs: fallback, notice: null, raw: null, stored: false };
      let parsed;
      try { parsed = JSON.parse(String(raw)); } catch { return { prefs: fallback, notice: 'invalid', raw, stored: true }; }
      const normalized = normalizeNavPrefs(parsed);
      if (!normalized.ok) return { prefs: normalized.prefs || fallback, notice: normalized.notice || 'invalid', raw, stored: true };
      return { prefs: normalized.prefs, notice: null, raw, stored: true };
    }
    function writeNavPrefs(storage, prefs) {
      const store = navStorage(storage);
      const value = { v: 1, position: prefs && prefs.position, expanded: !!(prefs && prefs.expanded) };
      if (!normalizeNavPrefs(value).ok || !store || typeof store.setItem !== 'function') return { ok: false, prefs: null };
      try { store.setItem(NAV_PREF_KEY, JSON.stringify(value)); } catch { return { ok: false, prefs: null }; }
      return { ok: true, prefs: value };
    }
    function navPositionLabel(position) { return tr('nav.position.' + position); }
    function badge(text, accent) { return h('span', { className: 'engram-badge' + (accent ? ' engram-badge-accent' : '') }, text); }
    function formatTime(value) { if (!value) return '—'; const d = new Date(value); return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    function PanelHeader({ title, description, children }) { return h('header', { className: 'engram-panel-head' }, h('div', null, h('h2', { className: 'engram-section-title' }, title), description ? h('p', { className: 'engram-muted', style: { margin: '4px 0 0', maxWidth: '660px' } }, description) : null), children || null); }
    function EmptyState({ children }) { return h('div', { className: 'engram-empty' }, children); }
    function engramThemeColor(id) { let v = 2166136261; const s = String(id || 'root'); for (let i = 0; i < s.length; i += 1) { v ^= s.charCodeAt(i); v = Math.imul(v, 16777619); } v >>>= 0; return 'hsl(' + (v % 360) + ', ' + (62 + ((v >>> 9) % 18)) + '%, ' + (58 + ((v >>> 17) % 10)) + '%)'; }
    function drawPoly(ctx, x, y, r, sides, rot, fill, stroke, alpha) { ctx.beginPath(); for (let i = 0; i < sides; i += 1) { const a = rot + (Math.PI * 2 * i) / sides; const px = x + Math.cos(a) * r; const py = y + Math.sin(a) * r; if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); } ctx.closePath(); ctx.globalAlpha = alpha; ctx.fillStyle = fill; ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = stroke; ctx.stroke(); }
    // @engram-generated type-visual begin
const ENGRAM_TYPE_VISUAL_DATA = {"version":1,"geometries":{"icosahedron":{"id":"icosahedron","vertices":12,"edges":30,"faces":20,"radius":18},"dodecahedron":{"id":"dodecahedron","vertices":20,"edges":30,"faces":12,"radius":22},"octahedron":{"id":"octahedron","vertices":6,"edges":12,"faces":8,"radius":15},"cube":{"id":"cube","vertices":8,"edges":12,"faces":6,"radius":15},"tetrahedron":{"id":"tetrahedron","vertices":4,"edges":6,"faces":4,"radius":13},"sphere":{"id":"sphere","vertices":0,"edges":0,"faces":0,"radius":12,"container":true}},"visual":{"root":{"levelId":"root","role":"root","order":0,"geometry":"icosahedron","faces":20,"flatFallback":{"icon":"sun","labelKey":"ui.type.root"},"icon":"sun","labelKey":"ui.type.root"},"fact":{"levelId":"fact","role":"level","order":1,"geometry":"dodecahedron","faces":12,"flatFallback":{"icon":"note","labelKey":"ui.type.memory"},"icon":"note","labelKey":"ui.type.memory"},"lesson":{"levelId":"lesson","role":"level","order":2,"geometry":"octahedron","faces":8,"flatFallback":{"icon":"compass","labelKey":"ui.type.experience"},"icon":"compass","labelKey":"ui.type.experience"},"skill":{"levelId":"skill","role":"level","order":3,"geometry":"cube","faces":6,"flatFallback":{"icon":"wrench","labelKey":"ui.type.skill"},"icon":"wrench","labelKey":"ui.type.skill"},"rule":{"levelId":"rule","role":"level","order":4,"geometry":"tetrahedron","faces":4,"flatFallback":{"icon":"balance-scale","labelKey":"ui.type.rule"},"icon":"balance-scale","labelKey":"ui.type.rule"},"theme":{"levelId":"theme","role":"container","order":5,"geometry":"sphere","faces":0,"flatFallback":{"icon":"orbit","labelKey":"ui.type.theme"},"icon":"orbit","labelKey":"ui.type.theme"}},"levels":{"memory.fact":"fact","experience.lesson":"lesson","skill.entry":"skill","rule.directive":"rule"},"icons":{"note":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M6 3.5h8.5L18.5 7.5V20.5H6Z","M14.5 3.5V7.5H18.5","M9 11.5h6","M9 15h6","M9 18.5h3.5"]},"compass":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M12 3.2a8.8 8.8 0 1 0 0 17.6a8.8 8.8 0 1 0 0-17.6Z","M15.6 8.4l-2 5.2-5.2 2 2-5.2Z"]},"wrench":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M14.5 6.5a3.9 3.9 0 0 0-5.1 4.7l-5 5a1.8 1.8 0 0 0 2.5 2.5l5-5a3.9 3.9 0 0 0 4.7-5.1l-2.3 2.3-1.9-.4-.4-1.9Z"]},"balance-scale":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M12 4v16","M8 20h8","M5 7h14","M5 7l-2.4 4.6a2.6 2.6 0 0 0 4.8 0Z","M19 7l-2.4 4.6a2.6 2.6 0 0 0 4.8 0Z"]},"dot":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5Z"]},"sun":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M12 7.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9Z","M12 2.5v2.2","M12 19.3v2.2","M2.5 12h2.2","M19.3 12h2.2","M5.3 5.3l1.6 1.6","M17.1 17.1l1.6 1.6","M18.7 5.3l-1.6 1.6","M6.9 17.1l-1.6 1.6"]},"orbit":{"viewBox":"0 0 24 24","strokeWidth":1.5,"paths":["M12 4.5a7.5 7.5 0 1 0 0 15a7.5 7.5 0 1 0 0-15Z","M3.8 12c0-1.6 3.7-2.9 8.2-2.9s8.2 1.3 8.2 2.9-3.7 2.9-8.2 2.9-8.2-1.3-8.2-2.9Z","M12 10.8a1.2 1.2 0 1 0 0 2.4a1.2 1.2 0 1 0 0-2.4Z"]}}};
// @engram-generated type-visual end
    const ENGRAM_TYPE_VISUAL = ENGRAM_TYPE_VISUAL_DATA;
    const engramHasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
    const ENGRAM_FLAT_VISUAL = Object.freeze({ levelId: null, role: 'unknown', order: 0, geometry: 'flat', shape: 'flat', faces: 0, icon: 'dot', labelKey: 'ui.type.other', flat: true, fallback: Object.freeze({ icon: 'dot', labelKey: 'ui.type.other' }), flatFallback: Object.freeze({ icon: 'dot', labelKey: 'ui.type.other' }) });
    const engramVisualCache = new Map();
    function engramTypeVisual(typeId) {
      if (typeof typeId !== 'string') return ENGRAM_FLAT_VISUAL;
      let levelId = null;
      if (engramHasOwn(ENGRAM_TYPE_VISUAL.levels, typeId)) levelId = ENGRAM_TYPE_VISUAL.levels[typeId];
      else if (typeId === 'root' || typeId === 'theme') levelId = typeId;
      if (levelId === null || !engramHasOwn(ENGRAM_TYPE_VISUAL.visual, levelId)) return ENGRAM_FLAT_VISUAL;
      let cached = engramVisualCache.get(typeId);
      if (!cached) { const entry = ENGRAM_TYPE_VISUAL.visual[levelId]; cached = Object.freeze({ typeId, levelId, role: entry.role, order: entry.order, geometry: entry.geometry, shape: entry.geometry, faces: entry.faces, icon: entry.icon, labelKey: entry.labelKey, flat: false, fallback: entry.flatFallback, flatFallback: entry.flatFallback }); engramVisualCache.set(typeId, cached); }
      return cached;
    }
    function engramIconGlyph(iconId, size = 16, props = {}) {
      const icon = ENGRAM_TYPE_VISUAL.icons[iconId] || ENGRAM_TYPE_VISUAL.icons.dot;
      const paths = Array.isArray(icon.paths) ? icon.paths : [];
      return h('svg', { width: size, height: size, viewBox: icon.viewBox || '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: icon.strokeWidth || 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false', ...props }, ...paths.map((d, index) => h('path', { key: 'p' + index, d })));
    }
    function typeBadge(typeId, accent) {
      return h('span', { className: 'engram-badge' + (accent ? ' engram-badge-accent' : '') }, h(ShapeGlyph, { typeId, size: 14 }), h('span', null, typeText(typeId)));
    }
    const ENGRAM_STAR_GEOMETRY = (() => {
      const PHI = (1 + Math.sqrt(5)) / 2;
      const tetra = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
      const octa = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
      const cube = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) cube.push([x, y, z]);
      const ico = []; for (const a of [-1, 1]) for (const b of [-1, 1]) { ico.push([0, a, b * PHI], [a, b * PHI, 0], [b * PHI, 0, a]); }
      const dodec = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) dodec.push([x, y, z]);
      for (const a of [-1, 1]) for (const b of [-1, 1]) { dodec.push([0, a / PHI, b * PHI], [a / PHI, b * PHI, 0], [b * PHI, 0, a / PHI]); }
      const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
      const edgeFor = (verts, test) => { const edges = []; for (let i = 0; i < verts.length; i += 1) for (let j = i + 1; j < verts.length; j += 1) if (test(verts[i], verts[j])) edges.push([i, j]); return { vertices: verts, edges }; };
      const builders = new Map([
        ['tetrahedron', edgeFor(tetra, () => true)],
        ['octahedron', edgeFor(octa, (a, b) => Math.abs(a[0]*b[0] + a[1]*b[1] + a[2]*b[2]) < 0.01)],
        ['cube', edgeFor(cube, (a, b) => Math.abs(dist2(a, b) - 4) < 0.01)],
        ['icosahedron', edgeFor(ico, (a, b) => Math.abs(dist2(a, b) - 4) < 0.01)],
        ['dodecahedron', edgeFor(dodec, (a, b) => dist2(a, b) < 1.6)],
        ['sphere', edgeFor(octa, () => false)],
      ]);
      const out = new Map();
      for (const id of Object.keys(ENGRAM_TYPE_VISUAL.geometries)) if (builders.has(id)) out.set(id, builders.get(id));
      return out;
    })();
    const ENGRAM_SHAPE_RADIUS = new Map([...Object.values(ENGRAM_TYPE_VISUAL.geometries).map((geometry) => [geometry.id, geometry.radius]), ['flat', ENGRAM_TYPE_VISUAL.geometries.sphere.radius]]);
    function engramStarRotate(x, y, z, yaw, pitch) {
      const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
      const x1 = x * cy + z * sy; const z1 = -x * sy + z * cy;
      return [x1, y * cp - z1 * sp, y * sp + z1 * cp];
    }
    // ENGRAM_LEGACY_STAR_PORT: 直接移植自旧版 v0.61.1 main:client.js
    // (color utils/palettes/glow & solid drawing 3188-3659, graphPercentile 3939-3945, layoutGraph 3951-4145)
    // 仅作 v5 DTO 适配与 React 挂载；保留旧版算法、常量与注释。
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
    const GRAPH_SOLID_FOR_SHAPE = { icosahedron: 'icosa', dodecahedron: 'dodeca', octahedron: 'octa', cube: 'cube', tetrahedron: 'tetra' }
    const GRAPH_SUN_DEFAULT = { hot: '#ffffff', glow: '#ffffff', ray: '#ffffff', core: '#ffffff' }
    const GRAPH_SUN_UNIVERSE = { hot: '#dbe7ff', glow: '#7a6bff', ray: '#eaf1ff', core: '#ffffff' }
    const GRAPH_SUN_COSMOS = { hot: '#e6f0ff', glow: '#5d8dff', ray: '#eef6ff', core: '#ffffff' }
    const GRAPH_SUN = GRAPH_SUN_DEFAULT
    const GRAPH_SUN_BAR = '#fff2c6'
    const GRAPH_POLY_BUDGET = 80
    const STAR_CORE_BOOST = 1.5
    /** plan: m8-P3 StarSkin 接口（只预留解析器；P5 才做浅色星图/自定义调色/持久化）。 */
    const STAR_SKIN_TRACKS = Object.freeze(['host-theme', 'user-colors', 'legacy-glow']);
    const STAR_SKIN_BASE = Object.freeze({
      hostPolarity: 'dark',
      glow: 'default',
      sun: Object.freeze({ hot: '#ffffff', glow: '#ffffff', ray: '#ffffff', core: '#ffffff' }),
      sky: Object.freeze({ top: '#1a1438', mid: '#0d0b26', bottom: '#050418' }),
    });
    const STAR_SKIN_COLOR_KEYS = Object.freeze({ sun: Object.freeze(['hot', 'glow', 'ray', 'core']), sky: Object.freeze(['top', 'mid', 'bottom']) });
    const STAR_SKIN_MIN_CONTRAST = 3;
    function starSkinWarning(code, key) { return Object.freeze({ code, key }); }
    function starSkinRgb(value) {
      if (typeof value !== 'string') return null;
      const text = value.trim();
      let match = /^#([0-9a-f]{3})$/i.exec(text);
      if (match) return [0, 1, 2].map((index) => parseInt(match[1][index] + match[1][index], 16));
      match = /^#([0-9a-f]{6})$/i.exec(text);
      if (match) return [0, 2, 4].map((index) => parseInt(match[1].slice(index, index + 2), 16));
      match = /^#([0-9a-f]{8})$/i.exec(text);
      if (match) return [0, 2, 4].map((index) => parseInt(match[1].slice(index, index + 2), 16));
      match = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(text);
      if (match) { const rgb = [Number(match[1]), Number(match[2]), Number(match[3])]; return rgb.every((channel) => channel <= 255) ? rgb : null; }
      return null;
    }
    function starSkinLuminance(rgb) {
      const channel = (value) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
      return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
    }
    function starSkinContrast(left, right) {
      const a = starSkinLuminance(left), b = starSkinLuminance(right);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    }
    function starSkinMinContrast(sun, sky) {
      const sunRgb = starSkinRgb(sun.hot);
      if (!sunRgb) return 0;
      const rgbList = [sky.top, sky.mid, sky.bottom].map(starSkinRgb).filter(Boolean);
      if (rgbList.length === 0) return 0;
      return Math.min(...rgbList.map((rgb) => starSkinContrast(sunRgb, rgb)));
    }
    /**
     * 纯常量解析器：基础(dark codex) → legacyGlow 外观开关 → user 只覆盖 sun/sky 颜色键。
     * 颜色校验失败或对比度不足时回退默认并产生 warning（绝不静默）；P3 的 applied 恒为 false，渲染输出不变。
     */
    function resolveStarSkin(input) {
      const warnings = [];
      const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
      if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input))) warnings.push(starSkinWarning('invalid-options', 'options'));
      let hostPolarity = raw.hostPolarity === undefined ? STAR_SKIN_BASE.hostPolarity : raw.hostPolarity;
      if (hostPolarity !== 'dark' && hostPolarity !== 'light') { warnings.push(starSkinWarning('invalid-polarity', 'hostPolarity')); hostPolarity = STAR_SKIN_BASE.hostPolarity; }
      else if (hostPolarity === 'light') { warnings.push(starSkinWarning('light-polarity-deferred', 'hostPolarity')); hostPolarity = STAR_SKIN_BASE.hostPolarity; }
      let legacyGlow = false;
      if (raw.legacyGlow !== undefined && typeof raw.legacyGlow !== 'boolean') warnings.push(starSkinWarning('invalid-legacy-glow', 'legacyGlow'));
      else legacyGlow = raw.legacyGlow === true;
      const sun = { ...STAR_SKIN_BASE.sun };
      const sky = { ...STAR_SKIN_BASE.sky };
      let userOverrides = false;
      const overrides = raw.overrides;
      if (overrides !== undefined && overrides !== null) {
        if (typeof overrides !== 'object' || Array.isArray(overrides)) warnings.push(starSkinWarning('invalid-overrides', 'overrides'));
        else {
          for (const group of Object.keys(overrides)) {
            if (group !== 'sun' && group !== 'sky') { warnings.push(starSkinWarning('unsupported-override', group)); continue; }
            const values = overrides[group];
            if (!values || typeof values !== 'object' || Array.isArray(values)) { warnings.push(starSkinWarning('invalid-overrides', group)); continue; }
            for (const key of Object.keys(values)) {
              if (!STAR_SKIN_COLOR_KEYS[group].includes(key)) { warnings.push(starSkinWarning('unsupported-override', group + '.' + key)); continue; }
              if (starSkinRgb(values[key]) === null) { warnings.push(starSkinWarning('invalid-color', group + '.' + key)); continue; }
              if (group === 'sun') sun[key] = values[key]; else sky[key] = values[key];
              userOverrides = true;
            }
          }
        }
      }
      if (userOverrides && starSkinMinContrast(sun, sky) < STAR_SKIN_MIN_CONTRAST) {
        if (starSkinMinContrast(STAR_SKIN_BASE.sun, sky) >= STAR_SKIN_MIN_CONTRAST) {
          Object.assign(sun, STAR_SKIN_BASE.sun);
          warnings.push(starSkinWarning('low-contrast', 'sun'));
        } else {
          Object.assign(sun, STAR_SKIN_BASE.sun);
          Object.assign(sky, STAR_SKIN_BASE.sky);
          warnings.push(starSkinWarning('low-contrast', 'sun+sky'));
        }
      }
      return Object.freeze({
        tracks: STAR_SKIN_TRACKS,
        hostPolarity,
        glow: legacyGlow ? 'legacy' : STAR_SKIN_BASE.glow,
        legacyGlow,
        sun: Object.freeze(sun),
        sky: Object.freeze(sky),
        warnings: Object.freeze(warnings),
        applied: false,
      });
    }
    /** 节点形状来自 engram-contracts type-visual；主题容器不画正多面体（球 + 光晕），未知类型退化为 flat。 */
    const legacyNodeShape = (node) => {
      if (!node) return 'flat'
      if (node.kind === 'root') return ENGRAM_TYPE_VISUAL.visual.root.geometry
      if (node.kind === 'family') return ENGRAM_TYPE_VISUAL.visual.theme.geometry
      if (node.kind === 'suite') return 'cube'
      if (node.kind === 'skill') return 'tetrahedron'
      const raw = typeof node.shape === 'string' ? node.shape : ''
      if (engramHasOwn(ENGRAM_TYPE_VISUAL.geometries, raw)) return raw
      const visual = engramTypeVisual(node.typeId)
      return visual.levelId ? visual.geometry : 'flat'
    }
    const graphSolidForNode = (node) => {
      if (!node) return undefined
      if (node.kind === 'family') return undefined
      const key = GRAPH_SOLID_FOR_SHAPE[legacyNodeShape(node)]
      return key ? GRAPH_SOLIDS[key] : undefined
    }
    const GRAPH_POLY_STATES = new Set(['active', 'verified', 'candidate', 'draft'])
    const legacyPolyThreshold = (node) => (node && node.kind === 'root' ? 2.2 : 2.8)
    /** 预算分配：选中 > 悬停 > 根 > active/待办 > 大屏半径；selected/hovered/root 强制几何，长寿命 entry 复用避免每帧建对象。 */
    function allocateLegacyPolyBudget(candidates, budget) {
      let forced = 0
      for (const entry of candidates) { const isForced = entry.polyPriority >= 3; entry.framePoly = isForced; if (isForced) forced += 1 }
      candidates.sort((left, right) => (right.polyPriority - left.polyPriority) || (right.polyRadius - left.polyRadius))
      let remaining = Math.max(0, (Number.isInteger(budget) ? budget : 0) - forced)
      for (const entry of candidates) {
        if (entry.framePoly) continue
        if (remaining <= 0) { entry.framePoly = false; continue }
        entry.framePoly = true
        remaining -= 1
      }
      return candidates
    }
    /** 2D 平面级别标记（几何预算/半径阈值不足时退化）：形状预计算一次，绘制时不新建点对象。 */
    const GRAPH_FLAT_MARKERS = (() => {
      const ring = (sides, offset) => { const pts = []; for (let i = 0; i < sides; i += 1) { const a = offset + (Math.PI * 2 * i) / sides; pts.push([Math.cos(a), Math.sin(a)]); } return pts; }
      return { tetrahedron: [[0, -1.12], [1.05, 0.72], [-1.05, 0.72]], cube: [[-0.95, -0.95], [0.95, -0.95], [0.95, 0.95], [-0.95, 0.95]], octahedron: [[0, -1.12], [1.05, 0], [0, 1.12], [-1.05, 0]], dodecahedron: ring(5, -Math.PI / 2), icosahedron: ring(6, -Math.PI / 2), sphere: null, flat: null }
    })()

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

    function drawGraphShape(ctx, radius, node = null) {
      if (radius <= 0.2) return
      const shape = typeof node === 'string' ? (engramHasOwn(ENGRAM_TYPE_VISUAL.geometries, node) ? node : 'flat') : legacyNodeShape(node)
      const points = GRAPH_FLAT_MARKERS[shape]
      ctx.beginPath()
      if (points) {
        for (let index = 0; index < points.length; index += 1) {
          const x = points[index][0] * radius * 1.04
          const y = points[index][1] * radius * 1.04
          if (index === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.closePath()
      } else {
        ctx.arc(0, 0, radius, 0, Math.PI * 2)
      }
      ctx.fill()
      ctx.stroke()
    }
    function graphPercentile(values, q) {
      if (!Array.isArray(values) || values.length === 0) return 0
      const sorted = values.slice().sort((left, right) => left - right)
      const clamped = Math.max(0, Math.min(1, Number(q) || 0))
      const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(clamped * sorted.length) - 1))
      return sorted[index]
    }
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
      const density = planStarDensity(experiences.length, families.length)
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
        const baseRadius = 28 + 10.5 * Math.sqrt(Math.max(1, list.length))
        // A sunflower disc of n atoms needs radius proportional to sqrt(n) for a stable
        // world-space minimum gap. Dense graphs expand the theme disc before ring packing.
        const spacedRadius = list.length > 1 ? density.minSpacing * Math.sqrt(list.length) / 1.55 : 0
        return { node, list, radius: Math.max(baseRadius, spacedRadius) }
      }).sort((left, right) => right.radius - left.radius
        || right.list.length - left.list.length
        || String(left.node.id).localeCompare(String(right.node.id)))
      const centers = new Map()
      const clusterFrames = new Map()
      if (clusters.length > 0) {
        // 主题按外接圆半径从大到小分环：同一环上按弧长占位，环间再留一圈呼吸带。
        const gap = density.clusterGap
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
      // 最小间距保证：按簇围绕中心整体缩放（等比，不改变形状/顺序），若某簇的最近邻
      // 小于密度档要求。这样主题分环、向日葵盘和屏幕 fit 一起工作，而不是把点硬挤在中心。
      for (const cluster of clusters) {
        if (cluster.list.length < 2) continue
        const center = centers.get(cluster.node.id) || { x: 0, y: 0, z: 0 }
        const points = cluster.list.map((node) => positions.get(node.id)).filter(Boolean)
        let nearest = Infinity
        for (let left = 0; left < points.length; left += 1) {
          for (let right = left + 1; right < points.length; right += 1) {
            const a = points[left]; const b = points[right]
            const distance = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
            if (distance > 0 && distance < nearest) nearest = distance
          }
        }
        if (Number.isFinite(nearest) && nearest < density.minSpacing) {
          const factor = density.minSpacing / nearest
          for (const point of points) {
            point.x = center.x + (point.x - center.x) * factor
            point.y = center.y + (point.y - center.y) * factor
            point.z = center.z + (point.z - center.z) * factor
          }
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
      // Cross-theme minimum spacing: after intra-cluster relaxation, a uniform world-scale
      // expansion removes residual near-overlaps between atoms of adjacent rings without
      // changing ordering, relative shape or theme membership. Theme stars scale with them.
      const atomPoints = experiences.map((node) => positions.get(node.id)).filter(Boolean)
      let nearestAtoms = Infinity
      for (let left = 0; left < atomPoints.length; left += 1) {
        for (let right = left + 1; right < atomPoints.length; right += 1) {
          const a = atomPoints[left]; const b = atomPoints[right]
          const distance = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
          if (distance > 0 && distance < nearestAtoms) nearestAtoms = distance
        }
      }
      if (Number.isFinite(nearestAtoms) && nearestAtoms < density.minSpacing) {
        const expand = (density.minSpacing / nearestAtoms) * 1.000000001
        for (const point of positions.values()) { point.x *= expand; point.y *= expand; point.z *= expand }
      }
      return positions
    }

    /** v5 starMap DTO → 旧版 GAM 图 DTO（只做字段/关系映射，布局与渲染仍走旧版实现）。 */
    function engramLegacyStarData(data) {
      const roots = data && data.root ? data.root : {}; const raws = Array.isArray(data && data.nodes) ? data.nodes : [];
      const themes = Array.isArray(data && data.themes) ? data.themes : []; const relations = Array.isArray(data && data.edges) ? data.edges : [];
      const byTheme = new Map(); themes.forEach((theme, i) => { for (const k of [theme.id, theme.theme]) if (k !== undefined && k !== null && !byTheme.has(k)) byTheme.set(k, i); });
      const groups = themes.map(() => []); const loose = [];
      for (const node of raws) { const i = byTheme.has(node.themeId) ? byTheme.get(node.themeId) : (byTheme.has(node.theme) ? byTheme.get(node.theme) : -1); if (i >= 0) groups[i].push(node); else loose.push(node); }
      const maxCount = Math.max(1, ...groups.map((list) => list.length), loose.length);
      const ageDays = (stamp) => { const ms = Date.parse(String(stamp || '')); return Number.isFinite(ms) ? Math.max(0, (Date.now() - ms) / 86400000) : 9999; };
      const hexFor = (themeId, fallback) => { const id = themeId !== undefined && themeId !== null ? themeId : fallback; return engramThemeColorHex(id === undefined ? 'root' : id); };
      const rootVisual = engramTypeVisual('root');
      const themeVisual = engramTypeVisual('theme');
      const nodes = [{ id: 'root', kind: 'root', label: roots.title || 'Engram', count: raws.length, weight: 1, typeId: 'root', levelId: 'root', shape: rootVisual.geometry }];
      const edges = []; const atomIds = new Set();
      const addFamily = (index, list, label, themeId) => {
        const id = 'family:' + index; const color = hexFor(themeId, label);
        nodes.push({ id, kind: 'family', label, family: label, count: list.length, weight: 0.22 + 0.78 * (list.length / maxCount), color, themeId, shape: themeVisual.geometry, levelId: 'theme', typeId: 'theme', updatedAt: (themes[index] && themes[index].updatedAt) || null });
        edges.push({ source: 'root', target: id, kind: 'root', strength: 1 });
        for (const node of list) {
          const days = ageDays(node.updatedAt); const recency = Math.max(0.15, Math.min(1, 1 - days / 180)); const atomId = 'atom:' + node.id; atomIds.add(atomId);
          const visual = engramTypeVisual(node.typeId);
          nodes.push({ id: atomId, kind: 'experience', label: String(node.title || node.id).slice(0, 42), family: label, parentId: id, weight: Math.max(0.18, Math.min(1, 0.45 * 0.6 + recency * 0.4)), energy: 0.45 + 0.55 * Math.exp(-days / 120), recent: days < 14, nodeId: node.id, typeId: node.typeId, state: node.state, levelId: visual.levelId, shape: visual.geometry, color });
          edges.push({ source: id, target: atomId, kind: 'family', strength: 1 });
        }
      };
      themes.forEach((theme, i) => addFamily(i, groups[i], String(theme.label || theme.theme || 'Uncategorized'), theme.id));
      if (loose.length) addFamily(themes.length, loose, 'Uncategorized', undefined);
      for (const edge of relations) { const source = 'atom:' + edge.fromId, target = 'atom:' + edge.toId; if (!atomIds.has(source) || !atomIds.has(target)) continue; edges.push({ source, target, kind: /derived/i.test(String(edge.relation || '')) ? 'derived' : 'label', strength: 0.55, relation: edge.relation }); }
      return { nodes, edges };
    }

    /** 与 engramThemeColor 同一哈希取色，但输出旧版发光代码可解析的 hex。 */
    function engramThemeColorHex(id) { let v = 2166136261; const s = String(id || 'root'); for (let i = 0; i < s.length; i += 1) { v ^= s.charCodeAt(i); v = Math.imul(v, 16777619); } v >>>= 0; return hslToHex((v % 360) / 360, (62 + ((v >>> 9) % 18)) / 100, (58 + ((v >>> 17) % 10)) / 100); }
    // m8-P5 star map: full-screen deep-space overlay state, pure planners and reveal/LOD helpers.
    const STAR_OPEN_MS = 240;
    const STAR_CLOSE_MS = 180;
    const STAR_REVEAL_MAX_MS = 600;
    const STAR_REVEAL_RAMP_MS = 140;
    const STAR_REVEAL_INITIAL_BATCH = 96;
    const STAR_REVEAL_MIN_BATCH = 24;
    const STAR_REVEAL_MAX_BATCH = 240;
    const STAR_ZOOM_MIN = 520;
    const STAR_ZOOM_MAX = 3200;
    const STAR_DRAG_THRESHOLD = 4;
    const STAR_DOUBLE_CLICK_MS = 300;
    const STAR_LOD_RATIO_FAR = 1.35;
    const STAR_LOD_RATIO_MID = 0.95;
    const STAR_LOD_GRID = 48;
    const STAR_DENSITY_SPARSE_MAX = 96;
    const STAR_DENSITY_DENSE_MAX = 600;
    const STAR_DENSITY_MIN_SPACING = Object.freeze({ sparse: 44, dense: 52, 'very-dense': 60 });
    function planStarDensity(unitCount, themeCount, viewport) {
      const count = Math.max(0, Math.floor(Number(unitCount) || 0));
      const themes = Math.max(0, Math.floor(Number(themeCount) || 0));
      const width = Math.max(1, Number(viewport && viewport.width) || 1280);
      const height = Math.max(1, Number(viewport && viewport.height) || 800);
      const level = count <= STAR_DENSITY_SPARSE_MAX ? 'sparse' : count <= STAR_DENSITY_DENSE_MAX ? 'dense' : 'very-dense';
      return {
        level, nodeCount: count, themeCount: themes, width, height,
        minSpacing: STAR_DENSITY_MIN_SPACING[level],
        clusterGap: level === 'sparse' ? 34 : level === 'dense' ? 40 : 48,
        // Density metadata only: the tiers drive spacing and camera padding. The density boost
        // never changes the LOD level — the default/mid posture keeps active/pending nodes as
        // individuals and only aggregates dormant ones; far aggregation (which also folds
        // non-dormant nodes) requires zooming out past STAR_LOD_RATIO_FAR. Selecting, hovering
        // or expanding a group also keeps individuals visible.
        aggregationAtFit: level === 'sparse' ? 'near' : 'far',
        densityBoost: level !== 'sparse',
      };
    }
    const STAR_SWITCH_IDS = Object.freeze(['ui.star-map.labels', 'ui.star-map.layers', 'ui.star-map.relations', 'ui.star-map.motion', 'ui.star-map.breathing', 'ui.star-map.stardust']);
    const STAR_ENTRY_MOTION_SWITCH = 'ui.star-map.enter-motion';
    const STAR_LOD_SWITCH = 'ui.star-map.lod';
    const STAR_PENDING_STATES = Object.freeze({ 'memory.fact': ['candidate'], 'experience.lesson': ['candidate', 'verified'], 'skill.entry': ['draft'], 'rule.directive': ['draft'] });
    function starPhaseReduce(phase, event) {
      const p = ['closed', 'opening', 'open', 'closing'].includes(phase) ? phase : 'closed';
      switch (event) {
        case 'OPEN': return p === 'open' || p === 'opening' ? p : 'opening';
        case 'OPEN_INSTANT': return 'open';
        case 'OPENED': return p === 'opening' ? 'open' : p;
        case 'CLOSE': return p === 'open' ? 'closing' : 'closed';
        case 'CLOSED': return p === 'closing' ? 'closed' : p;
        case 'SETTLE': return p === 'opening' ? 'open' : p === 'closing' ? 'closed' : p;
        default: return p;
      }
    }
    function starSpreadStart(entryRect, overlayRect) {
      const e = entryRect || {}; const o = overlayRect || {};
      const W = Math.max(1, Number(o.width) || 1280); const H = Math.max(1, Number(o.height) || 800);
      const left = (Number(e.left) || 0) - (Number(o.left) || 0);
      const top = (Number(e.top) || 0) - (Number(o.top) || 0);
      const w = Math.max(1, Number(e.width) || 36); const h = Math.max(1, Number(e.height) || 36);
      // Both rects share the console viewport coordinate space. Never derive a bitmap scale:
      // the transition only slides the already full-resolution canvas and fades its opacity.
      return { tx: Math.max(0, Math.min(Math.max(0, W - w), left)), ty: Math.max(0, Math.min(Math.max(0, H - h), top)), width: W, height: H };
    }
    function starSpreadTransform(start, amount) {
      const raw = Number(amount); const t = !Number.isFinite(raw) ? 0 : Math.max(0, Math.min(1, raw));
      const s = start || { tx: 0, ty: 0 };
      if (t >= 1) return { tx: 0, ty: 0, opacity: 1 };
      if (t <= 0) return { tx: s.tx, ty: s.ty, opacity: 0 };
      const round = (value) => Math.round(value * 100000) / 100000;
      return { tx: round(s.tx * (1 - t)), ty: round(s.ty * (1 - t)), opacity: round(t) };
    }
    function starSpreadProgress(elapsed, duration) {
      const d = Number(duration) > 0 ? Number(duration) : STAR_OPEN_MS;
      const p = Math.max(0, Math.min(1, (Number(elapsed) || 0) / d));
      return 1 - Math.pow(1 - p, 3);
    }
    function normalizeStarWheelDelta(event) {
      const raw = Number(event && event.deltaY) || 0;
      const mode = event && event.deltaMode;
      const scaled = mode === 1 ? raw * 16 : mode === 2 ? raw * 400 : raw;
      return Math.max(-480, Math.min(480, scaled));
    }
    function starWheelFactor(deltaY) {
      return Math.exp(Math.max(-480, Math.min(480, Number(deltaY) || 0)) * 0.00085);
    }
    // S3: rotation is right-drag only; macOS Control+click arrives as a primary-button press with ctrlKey, so it is the same gesture.
    function isStarRotatePointer(event) {
      if (!event) return false;
      if (event.button === 2) return true;
      return event.ctrlKey === true && (event.button === 0 || event.button === undefined);
    }
    function applyStarZoomAnchor(panX, panY, dx, dy, ratio) {
      const k = Number(ratio) > 0 && Number.isFinite(Number(ratio)) ? Number(ratio) : 1;
      if (Math.abs(k - 1) < 1e-9) return { panX, panY };
      const x = Number(panX) || 0; const y = Number(panY) || 0;
      return { panX: x / k + (Number(dx) || 0) * (1 / k - 1), panY: y / k + (Number(dy) || 0) * (1 / k - 1) };
    }
    function starZoomPercent(defaultDist, dist) {
      const d = Number(dist) > 0 ? Number(dist) : 1;
      return Math.max(1, Math.min(999, Math.round(100 * (Number(defaultDist) || d) / d)));
    }
    function classifyStarNode(node) {
      if (!node || typeof node !== 'object') return 'dormant';
      if (node.state === 'active') return 'active';
      const pending = STAR_PENDING_STATES[node.typeId];
      if (Array.isArray(pending) && pending.includes(node.state)) return 'pending';
      return 'dormant';
    }
    function starLayerOf(node) {
      const typeId = node && node.typeId;
      return typeId === 'experience.lesson' ? 1 : typeId === 'skill.entry' ? 2 : 0;
    }
    function starThemeKey(theme, index) {
      if (theme && theme.id !== undefined && theme.id !== null) return String(theme.id);
      if (theme && theme.theme !== undefined && theme.theme !== null) return 'name:' + String(theme.theme);
      return 'index:' + String(index);
    }
    function starNodeThemeKey(view, node) {
      const themes = Array.isArray(view && view.themes) ? view.themes : [];
      for (let i = 0; i < themes.length; i += 1) {
        const theme = themes[i];
        if (theme && ((node.themeId !== undefined && theme.id === node.themeId) || (node.themeId === undefined && node.theme !== undefined && (theme.theme === node.theme || theme.id === node.theme)))) return starThemeKey(theme, i);
      }
      const fallback = node.themeId !== undefined && node.themeId !== null ? node.themeId : (node.theme !== undefined && node.theme !== null ? node.theme : 'uncategorized');
      return 'other:' + String(fallback);
    }
    function defaultExpandedThemeId(view) {
      const themes = Array.isArray(view && view.themes) ? view.themes : [];
      const nodes = Array.isArray(view && view.nodes) ? view.nodes : [];
      if (!themes.length) return null;
      const counts = new Map(themes.map((theme, i) => [starThemeKey(theme, i), 0]));
      for (const node of nodes) {
        const cls = classifyStarNode(node);
        if (cls !== 'active' && cls !== 'pending') continue;
        const key = starNodeThemeKey(view, node);
        if (counts.has(key)) counts.set(key, counts.get(key) + 1);
      }
      let best = null;
      themes.forEach((theme, i) => {
        const key = starThemeKey(theme, i); const count = counts.get(key) || 0; const label = String(theme.label || theme.theme || key);
        if (best === null || count > best.count || (count === best.count && (label < best.label || (label === best.label && key < best.key)))) best = { key, label, count };
      });
      return best ? best.key : null;
    }
    function planStarReveal(view) {
      const themes = Array.isArray(view && view.themes) ? view.themes : [];
      const nodes = Array.isArray(view && view.nodes) ? view.nodes : [];
      const hash = (text) => { let v = 2166136261; const s = String(text); for (let i = 0; i < s.length; i += 1) { v ^= s.charCodeAt(i); v = Math.imul(v, 16777619); } return ((v >>> 0) % 100000) / 100000; };
      const items = [{ id: 'root', kind: 'root', layer: -1, order: 0, batchIndex: 0, themeIndex: -1 }];
      const themeKeys = themes.map((theme, i) => starThemeKey(theme, i));
      themes.forEach((theme, i) => items.push({ id: 'theme:' + themeKeys[i], kind: 'theme', layer: -1, order: 0, batchIndex: 0, themeIndex: i }));
      const themeIndexByKey = new Map(themeKeys.map((key, i) => [key, i]));
      const atomItems = nodes.map((node, index) => { const key = starNodeThemeKey(view, node); return { id: String(node.id), kind: 'node', layer: starLayerOf(node), order: 0, batchIndex: 0, themeIndex: themeIndexByKey.has(key) ? themeIndexByKey.get(key) : themes.length, rank: hash(node.id), index }; });
      atomItems.sort((a, b) => (a.layer - b.layer) || (a.themeIndex - b.themeIndex) || (a.rank - b.rank) || (a.index - b.index));
      for (const item of atomItems) items.push(item);
      items.forEach((item, index) => { item.order = index; item.batchIndex = Math.floor(index / STAR_REVEAL_INITIAL_BATCH); });
      return items;
    }
    function nextRevealBatch(prevMs, prevBatch) {
      const batch = Number.isFinite(Number(prevBatch)) && Number(prevBatch) > 0 ? Math.round(Number(prevBatch)) : STAR_REVEAL_INITIAL_BATCH;
      const ms = Number(prevMs);
      if (!Number.isFinite(ms)) return batch;
      if (ms > 32) return Math.max(STAR_REVEAL_MIN_BATCH, Math.floor(batch / 2));
      if (ms > 16) return Math.max(STAR_REVEAL_MIN_BATCH, Math.floor(batch / 2));
      if (ms < 8) return Math.min(STAR_REVEAL_MAX_BATCH, Math.ceil(batch * 1.5));
      return batch;
    }
    function shouldDegradeStarReveal(state) {
      const s = state || {};
      return (Number(s.slowFrames) || 0) >= 2 || (Number(s.elapsedMs) || 0) > STAR_REVEAL_MAX_MS;
    }
    function planStarLod(view, units, camera, viewport, opts = {}) {
      const themes = Array.isArray(view && view.themes) ? view.themes : [];
      const viewNodes = Array.isArray(view && view.nodes) ? view.nodes : [];
      const rawUnits = Array.isArray(units) && units.length ? units : viewNodes.map((node) => ({ id: node.id, node, themeId: node.themeId, layer: starLayerOf(node), state: node.state }));
      const options = opts && typeof opts === 'object' ? opts : {};
      const enabled = options.enabled !== false;
      const cam = camera && typeof camera === 'object' ? camera : {};
      let ratio = 1;
      if (Number.isFinite(Number(cam.ratio))) ratio = Number(cam.ratio);
      else if (Number(cam.fitDist) > 0 && Number.isFinite(Number(cam.dist))) ratio = Number(cam.dist) / Number(cam.fitDist);
      const density = planStarDensity(viewNodes.length, themes.length, viewport);
      const baseLevel = !enabled ? 'near' : ratio > STAR_LOD_RATIO_FAR ? 'far' : ratio > STAR_LOD_RATIO_MID ? 'mid' : 'near';
      // Density never lifts the default/mid posture to far. At the fit posture (ratio 1, baseLevel 'mid')
      // only dormant nodes aggregate; every active/pending node stays an individual so the default view is
      // the real star field. Folding non-dormant nodes happens only after the user zooms out into the far
      // band (ratio > STAR_LOD_RATIO_FAR). density is still reported as metadata for callers that read it.
      const level = baseLevel;
      const forced = new Set((Array.isArray(options.forcedIds) ? options.forcedIds : []).map((id) => String(id)));
      const expanded = new Set((Array.isArray(options.expandedAggregates) ? options.expandedAggregates : []).map((id) => String(id)));
      const grid = Number.isFinite(Number(options.gridSize)) && Number(options.gridSize) > 0 ? Number(options.gridSize) : STAR_LOD_GRID;
      const descriptors = rawUnits.map((unit, index) => {
        const node = unit && unit.node ? unit.node : {};
        const id = unit && unit.id !== undefined ? String(unit.id) : String(node.id);
        const themeId = unit && unit.themeId !== undefined ? unit.themeId : (node.themeId !== undefined ? node.themeId : node.theme);
        const state = unit && unit.state !== undefined ? unit.state : node.state;
        const typeId = node.typeId !== undefined ? node.typeId : (unit ? unit.typeId : undefined);
        const layer = unit && unit.layer !== undefined ? unit.layer : starLayerOf({ typeId });
        return { id, themeId: themeId === undefined || themeId === null ? 'uncategorized' : String(themeId), layer, state, typeId, classification: classifyStarNode({ state, typeId }), forced: !!(unit && unit.forced === true) || forced.has(id), x: unit ? unit.x : undefined, y: unit ? unit.y : undefined, index };
      });
      const individuals = []; const aggregateGroups = new Map();
      if (level === 'near' || !enabled) {
        for (const d of descriptors) individuals.push({ kind: 'node', id: d.id, count: 1, memberIds: [d.id], themeId: d.themeId, layer: d.layer, state: d.state });
      } else {
        for (const d of descriptors) {
          const aggregate = level === 'far' ? !d.forced : (!d.forced && d.classification === 'dormant');
          if (!aggregate) { individuals.push({ kind: 'node', id: d.id, count: 1, memberIds: [d.id], themeId: d.themeId, layer: d.layer, state: d.state }); continue; }
          let key = 'agg:' + level + ':' + d.themeId + ':' + d.layer;
          if (level === 'mid' && Number.isFinite(d.x) && Number.isFinite(d.y)) key += ':' + Math.floor(d.x / grid) + ':' + Math.floor(d.y / grid);
          if (!aggregateGroups.has(key)) aggregateGroups.set(key, []);
          aggregateGroups.get(key).push(d);
        }
      }
      const aggregates = [];
      for (const [key, members] of aggregateGroups) {
        if (expanded.has(key)) { for (const d of members) individuals.push({ kind: 'node', id: d.id, count: 1, memberIds: [d.id], themeId: d.themeId, layer: d.layer, state: d.state }); continue; }
        aggregates.push({ kind: 'aggregate', id: key, count: members.length, memberIds: members.map((d) => d.id), themeId: members[0].themeId, layer: members[0].layer, state: 'aggregate' });
      }
      individuals.sort((a, b) => descriptors.find((d) => d.id === a.id).index - descriptors.find((d) => d.id === b.id).index);
      aggregates.sort((a, b) => (a.themeId < b.themeId ? -1 : a.themeId > b.themeId ? 1 : 0) || (a.layer - b.layer) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const themeUnits = themes.map((theme, i) => ({ kind: 'theme', id: 'theme:' + starThemeKey(theme, i), themeId: theme && theme.id !== undefined ? theme.id : (theme ? theme.theme : undefined), label: String((theme && (theme.label || theme.theme)) || ''), count: Number(theme && theme.count) || 0 }));
      return { lodLevel: level, enabled, ratio, density, forcedByDensity: level !== baseLevel, units: individuals.concat(aggregates), aggregates, themes: themeUnits };
    }
    function planStarFocusView(view) {
      const nodes = Array.isArray(view && view.nodes) ? view.nodes : [];
      const groups = { active: [], pending: [], dormant: [] };
      for (const node of nodes) groups[classifyStarNode(node)].push(node.id);
      return { groups, counts: { active: groups.active.length, pending: groups.pending.length, dormant: groups.dormant.length }, total: nodes.length, registered: false };
    }
    function starSwitchListToMap(list) {
      const map = {};
      if (Array.isArray(list)) for (const sw of list) { if (sw && typeof sw.id === 'string') map[sw.id] = sw.enabled === true; }
      return map;
    }
    function starFlagsFrom(switchMap) {
      const map = switchMap || {};
      return { labels: map['ui.star-map.labels'] === true, layers: map['ui.star-map.layers'] !== false, relations: map['ui.star-map.relations'] !== false, motion: map['ui.star-map.motion'] !== false, breathing: map['ui.star-map.breathing'] !== false, stardust: map['ui.star-map.stardust'] !== false, lod: map[STAR_LOD_SWITCH] !== false };
    }
    function starMotionQuery() {
      try { if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') return window.matchMedia('(prefers-reduced-motion: reduce)'); } catch {}
      try { if (typeof matchMedia === 'function') return matchMedia('(prefers-reduced-motion: reduce)'); } catch {}
      return null;
    }
    function starPrefersReducedMotion() {
      const query = starMotionQuery();
      return !!(query && query.matches === true);
    }
    function starMotionFrom(reduced, switchMap) {
      if (reduced) return 'reduced';
      const map = switchMap || {};
      if (map[STAR_ENTRY_MOTION_SWITCH] === false) return 'off';
      return 'animated';
    }
    function starReadHostPolarity() {
      try {
        if (typeof document === 'undefined') return 'dark';
        const root = document.documentElement;
        const theme = root && typeof root.getAttribute === 'function' ? String(root.getAttribute('data-theme') || '') : '';
        if (/light/i.test(theme)) return 'light';
        if (/dark/i.test(theme)) return 'dark';
        const body = document.body;
        if (body && body.classList && typeof body.classList.contains === 'function' && (body.classList.contains('theme-light') || body.classList.contains('light') || body.classList.contains('dsh-theme-light'))) return 'light';
        return 'dark';
      } catch { return 'dark'; }
    }
    function starRectOf(element, fallback) {
      try { if (element && typeof element.getBoundingClientRect === 'function') { const rect = element.getBoundingClientRect(); if (rect && Number.isFinite(Number(rect.width)) && Number(rect.width) > 0) return { left: Number(rect.left) || 0, top: Number(rect.top) || 0, width: Number(rect.width) || 0, height: Number(rect.height) || 0 }; } } catch {}
      return fallback || { left: 0, top: 0, width: 1280, height: 800 };
    }
    let starConsoleSurface = null;
    function starViewportRect(element) {
      // The overlay is a child of the console shell. Measure that surface first; the window
      // viewport is only a safe fallback for first paint / detached test environments.
      const target = element || starConsoleSurface;
      try {
        const rect = target && typeof target.getBoundingClientRect === 'function' ? target.getBoundingClientRect() : null;
        if (rect && Number(rect.width) > 0 && Number(rect.height) > 0) return { left: Number(rect.left) || 0, top: Number(rect.top) || 0, width: Number(rect.width), height: Number(rect.height) };
        const scope = starStore && starStore.state && starStore.state.viewport;
        if (scope && Number(scope.width) > 0 && Number(scope.height) > 0) return { left: 0, top: 0, width: Number(scope.width), height: Number(scope.height) };
      } catch { /* safe fallback below */ }
      const w = typeof window !== 'undefined' && Number(window.innerWidth) > 0 ? Number(window.innerWidth) : 1280;
      const h = typeof window !== 'undefined' && Number(window.innerHeight) > 0 ? Number(window.innerHeight) : 800;
      return { left: 0, top: 0, width: w, height: h };
    }
    function starDeepSkyPalette(skin) {
      const resolved = skin || resolveStarSkin({ hostPolarity: 'dark', overrides: null, legacyGlow: false });
      return { ...GRAPH_PALETTES.codex, bg: resolved.sky.bottom, bgInner: resolved.sky.mid, dark: true, side: resolved.sky.top, sun: resolved.sun };
    }
    function createStarStore() {
      const listeners = new Set();
      let fetchSeq = 0; let pageToken = 0; let motionQuery = null; let motionListener = null;
      const state = {
        open: false, phase: 'closed', originTab: null, entryRect: null, entryEl: null, scrollEl: null, scrollTop: 0,
        payload: { status: 'idle', view: null, error: null, reason: null },
        layout: 'orbit', selectedId: null, selectedThemeId: null, selectedAggregateId: null,
        expandedThemeId: null, expandedAggregates: [], hover: null,
        starSwitches: {}, uiSwitches: [], flags: starFlagsFrom({}),
        motion: 'animated', reveal: 'idle', revealStats: { mode: 'idle', revealed: 0, total: 0 },
        skin: null, switchBusy: null, switchError: null, zoomPercent: 100, userZoom: false, viewport: { width: 1280, height: 800 },
        resetSeq: 0, focusSeq: 0, focusId: null,
      };
      const store = {
        state, version: 0, keyboardOrder: [], lodSnapshot: null, stage: null,
        camera: { yaw: -0.42, pitch: 0.26, dist: 1420, targetDist: 1420, panX: 0, panY: 0, panTargetX: null, panTargetY: null, zoomAnchor: null, defaultDist: 1420, velYaw: 0, velPitch: 0 },
      render: { hoveredId: null, dragging: false, aggregates: [], aggregateHits: [], nodes: null },
        app: { openControlSwitch: null },
        get fetchSeq() { return fetchSeq; }, get pageToken() { return pageToken; },
        nextPageToken() { pageToken += 1; return pageToken; },
        subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
        emit() { store.version += 1; for (const fn of [...listeners]) { try { fn(); } catch (error) { /* subscriber errors must not break the store */ } } },
        patch(next) { Object.assign(state, next); store.emit(); },
        openStar(options) {
          const opts = options || {};
          if (state.open) return false;
          const uiSwitches = Array.isArray(opts.uiSwitches) ? opts.uiSwitches.slice() : [];
          const uiMap = starSwitchListToMap(uiSwitches);
          if (uiMap['ui.star-map'] === false) return false;
          const reduced = starPrefersReducedMotion();
          const motion = starMotionFrom(reduced, uiMap);
          const rect = opts.entryRect || {};
          state.originTab = opts.originTab || null;
          state.entryRect = { left: Number(rect.left) || 0, top: Number(rect.top) || 0, width: Number(rect.width) || 36, height: Number(rect.height) || 36 };
          state.entryEl = opts.entryEl || null;
          state.uiSwitches = uiSwitches;
          state.starSwitches = {};
          state.scrollEl = opts.scrollEl || null;
          if (state.scrollEl) { state.scrollTop = Number(state.scrollEl.scrollTop) || 0; state.scrollEl.scrollTop = 0; } else state.scrollTop = 0;
          state.open = true;
          state.phase = motion === 'animated' ? 'opening' : 'open';
          state.motion = motion;
          state.payload = { status: 'loading', view: null, error: null, reason: null };
          state.layout = 'orbit'; state.selectedId = null; state.selectedThemeId = null; state.selectedAggregateId = null;
          state.expandedThemeId = null; state.expandedAggregates = []; state.hover = null;
          state.flags = starFlagsFrom(uiMap);
          state.reveal = motion === 'animated' ? 'running' : 'skipped'; state.revealStats = { mode: state.reveal, revealed: 0, total: 0 };
          state.switchBusy = null; state.switchError = null; state.zoomPercent = 100; state.userZoom = false;
          state.resetSeq = 0; state.focusSeq = 0; state.focusId = null;
          const cam = store.camera;
          cam.yaw = -0.42; cam.pitch = 0.26; cam.dist = 1420; cam.targetDist = 1420; cam.panX = 0; cam.panY = 0; cam.panTargetX = null; cam.panTargetY = null; cam.zoomAnchor = null; cam.defaultDist = 1420; cam.velYaw = 0; cam.velPitch = 0;
          store.keyboardOrder = []; store.lodSnapshot = null;
          store.render = { hoveredId: null, dragging: false, aggregates: [], aggregateHits: [], nodes: null };
          store.emit();
          store.loadStarView();
          store.watchMotion();
          return true;
        },
        loadStarView(mode) {
          const seq = ++fetchSeq;
          const refresh = mode === 'refresh';
          if (!refresh) { state.payload = { status: 'loading', view: null, error: null, reason: null }; state.reveal = state.motion === 'animated' ? 'running' : 'skipped'; state.revealStats = { mode: state.reveal, revealed: 0, total: 0 }; store.emit(); }
          return Promise.resolve().then(() => fetch('engram-api/view?name=star-map', { credentials: 'same-origin', headers: { accept: 'application/json' } }))
            .then(async (response) => { const body = await response.json().catch(() => null); if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status)); return body.view; })
            .then((view) => {
              if (seq !== fetchSeq || !state.open) return;
              const starSwitches = {}; if (view && Array.isArray(view.starSwitches)) for (const sw of view.starSwitches) if (sw && typeof sw.id === 'string') starSwitches[sw.id] = sw.enabled === true;
              const uiSwitches = view && Array.isArray(view.uiSwitches) ? view.uiSwitches.slice() : state.uiSwitches;
              const merged = { ...starSwitchListToMap(uiSwitches), ...starSwitches };
              const reduced = starPrefersReducedMotion();
              state.starSwitches = starSwitches; state.uiSwitches = uiSwitches; state.flags = starFlagsFrom(merged);
              let motion = state.motion;
              if (reduced) motion = 'reduced'; else if (merged[STAR_ENTRY_MOTION_SWITCH] === false) motion = 'off'; else if (state.phase === 'opening' && state.motion === 'animated') motion = 'animated';
              if (view && view.enabled === false) {
                state.payload = { status: 'disabled', view, error: null, reason: (view && view.reason) ? String(view.reason) : 'disabled by feature switch' };
              } else {
                state.payload = { status: 'ready', view, error: null, reason: null };
                const data = view && view.data ? view.data : null;
                if (data) {
                  const themes = Array.isArray(data.themes) ? data.themes : [];
                  const valid = state.expandedThemeId && themes.some((theme, i) => starThemeKey(theme, i) === state.expandedThemeId);
                  if (!valid) state.expandedThemeId = defaultExpandedThemeId(data);
                  const nodes = Array.isArray(data.nodes) ? data.nodes : [];
                  if (state.selectedId && !nodes.some((node) => node.id === state.selectedId)) state.selectedId = null;
                }
              }
              if (motion !== state.motion) {
                state.motion = motion;
                if (motion !== 'animated') {
                  if (state.phase === 'opening') state.phase = 'open';
                  else if (state.phase === 'closing') { state.open = false; state.phase = 'closed'; state.scrollEl = null; }
                  if (state.reveal === 'running') { state.reveal = 'skipped'; state.revealStats = { mode: 'skipped', revealed: 0, total: 0 }; }
                }
              }
              store.emit();
            })
            .catch((error) => {
              if (seq !== fetchSeq || !state.open) return;
              const message = String((error && error.message) || error);
              if (refresh && state.payload.status === 'ready' && state.payload.view) { state.switchError = message; store.emit(); return; }
              state.payload = { status: 'error', view: null, error: message, reason: null };
              store.emit();
            });
        },
        watchMotion() {
          store.unwatchMotion();
          try {
            const query = starMotionQuery();
            if (query && typeof query.addEventListener === 'function') {
              motionQuery = query; motionListener = () => { if (starPrefersReducedMotion()) store.settleMotion('reduced'); };
              query.addEventListener('change', motionListener);
            }
          } catch { motionQuery = null; motionListener = null; }
        },
        unwatchMotion() {
          try { if (motionQuery && motionListener && typeof motionQuery.removeEventListener === 'function') motionQuery.removeEventListener('change', motionListener); } catch {}
          motionQuery = null; motionListener = null;
        },
        settleMotion(reason) {
          if (!state.open) return;
          if (reason === 'reduced') state.motion = 'reduced';
          else if (reason === 'off') state.motion = 'off';
          if (state.phase === 'opening') state.phase = 'open';
          if (state.phase === 'closing') { store.finishClose(); return; }
          if (state.reveal === 'running') { state.reveal = 'skipped'; state.revealStats = { mode: 'skipped', revealed: 0, total: 0 }; }
          store.emit();
        },
        finishOpen() { if (!state.open || state.phase === 'open') return; state.phase = 'open'; store.emit(); },
        requestClose() {
          if (!state.open) return;
          const next = starPhaseReduce(state.phase, 'CLOSE');
          if (next === 'closed') { store.finishClose(); return; }
          if (state.phase !== next) { state.phase = next; store.emit(); }
        },
        finishClose() {
          if (!state.open) return;
          store.unwatchMotion();
          fetchSeq += 1;
          const scrollEl = state.scrollEl; if (scrollEl) { try { scrollEl.scrollTop = state.scrollTop; } catch {} }
          state.open = false; state.phase = 'closed'; state.payload = { status: 'idle', view: null, error: null, reason: null };
          state.hover = null; state.selectedId = null; state.selectedThemeId = null; state.selectedAggregateId = null; state.selectedAggregate = null;
          state.expandedAggregates = []; state.switchBusy = null; state.switchError = null; state.scrollEl = null; state.userZoom = false;
          state.reveal = 'idle'; state.revealStats = { mode: 'idle', revealed: 0, total: 0 };
          store.keyboardOrder = []; store.lodSnapshot = null; store.emit();
          // P1-1: focus is restored by EngramPage only after the re-render that removes inert from the page root.
          // Calling entryEl.focus() here would target an element inside an inert subtree, so browsers would ignore it.
        },
        forceClose() {
          if (state.open) { store.unwatchMotion(); fetchSeq += 1; state.open = false; state.phase = 'closed'; state.payload = { status: 'idle', view: null, error: null, reason: null }; state.scrollEl = null; store.emit(); }
          state.entryEl = null;
        },
        entryToggle() {
          if (!state.open) return;
          if (state.phase === 'opening') { store.finishOpen(); return; }
          if (state.phase === 'closing') { const next = starPhaseReduce(state.phase, 'OPEN'); state.phase = next; store.emit(); return; }
          if (state.phase === 'open') store.requestClose();
        },
        selectStar(id) {
          const next = id === undefined || id === null ? null : String(id);
          let changed = state.selectedId !== next || state.selectedThemeId !== null || state.selectedAggregateId !== null;
          state.selectedId = next; state.selectedThemeId = null; state.selectedAggregateId = null; state.selectedAggregate = null;
          if (next) {
            const view = state.payload.view; const data = view && view.data ? view.data : null;
            const nodes = data && Array.isArray(data.nodes) ? data.nodes : [];
            const node = nodes.find((item) => item.id === next);
            if (node) { const key = starNodeThemeKey(data, node); if (key && state.expandedThemeId !== key) { state.expandedThemeId = key; changed = true; } }
          }
          if (changed) store.emit();
        },
        selectTheme(key) { const next = key === undefined || key === null ? null : String(key); if (state.selectedThemeId !== next || state.selectedId !== null) { state.selectedThemeId = next; state.selectedId = null; state.selectedAggregateId = null; state.selectedAggregate = null; if (next) state.expandedThemeId = next; store.emit(); } },
        selectAggregate(id) { const next = id === undefined || id === null ? null : String(id); if (state.selectedAggregateId !== next || state.selectedId !== null || state.selectedThemeId !== null) { state.selectedAggregateId = next; state.selectedId = null; state.selectedThemeId = null; state.selectedAggregate = next && store.lodSnapshot ? (store.lodSnapshot.units || []).find((unit) => unit.id === next) || null : null; store.emit(); } },
        setExpandedTheme(key) { const next = key === undefined || key === null ? null : String(key); if (state.expandedThemeId !== next) { state.expandedThemeId = next; store.emit(); } },
        setLayout(layout) { if (layout !== 'orbit' && layout !== 'layers') return; if (state.layout === layout) return; state.layout = layout; state.expandedAggregates = []; state.selectedAggregateId = null; state.selectedAggregate = null; store.emit(); },
        setHover(hover) {
          if (!hover || hover.id === undefined || hover.id === null) { if (state.hover !== null) { state.hover = null; store.emit(); } return; }
          const prev = state.hover;
          if (prev && prev.id === hover.id && Math.abs((prev.x || 0) - hover.x) < 8 && Math.abs((prev.y || 0) - hover.y) < 8 && Math.abs((prev.r || 0) - (hover.r || 0)) < 4) return;
          state.hover = { id: hover.id, x: Number(hover.x) || 0, y: Number(hover.y) || 0, r: Number(hover.r) || 0 };
          store.emit();
        },
        setReveal(mode) { if (state.reveal === mode) return; state.reveal = mode; store.emit(); },
        publishRevealStats(stats) { state.revealStats = { mode: stats && stats.mode ? stats.mode : 'idle', revealed: Number(stats && stats.revealed) || 0, total: Number(stats && stats.total) || 0 }; },
        setSkin(skin) { if (!skin) return; const prev = state.skin; if (prev && prev.hostPolarity === skin.hostPolarity && JSON.stringify(prev.sun) === JSON.stringify(skin.sun) && JSON.stringify(prev.sky) === JSON.stringify(skin.sky) && JSON.stringify(prev.warnings) === JSON.stringify(skin.warnings)) return; state.skin = skin; store.emit(); },
        setZoomPercent(value) { const next = Math.max(1, Math.min(999, Math.round(Number(value) || 100))); if (state.zoomPercent === next) return; state.zoomPercent = next; store.emit(); },
        setViewport(width, height) { const w = Math.max(1, Math.round(Number(width) || 0)); const h = Math.max(1, Math.round(Number(height) || 0)); if (state.viewport.width === w && state.viewport.height === h) return; state.viewport = { width: w, height: h }; store.emit(); },
        zoomBy(factor) { const cam = store.camera; const f = Number(factor) > 0 ? Number(factor) : 1; cam.zoomAnchor = { dx: 0, dy: 0 }; cam.panTargetX = null; cam.panTargetY = null; cam.targetDist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, cam.targetDist * f)); state.userZoom = true; },
        resetView() {
          const cam = store.camera;
          cam.yaw = -0.42; cam.pitch = 0.26; cam.velYaw = 0; cam.velPitch = 0; cam.panX = 0; cam.panY = 0; cam.panTargetX = null; cam.panTargetY = null; cam.zoomAnchor = null;
          cam.dist = cam.defaultDist; cam.targetDist = cam.defaultDist;
          state.resetSeq += 1; state.userZoom = false; state.zoomPercent = 100; store.emit();
        },
        requestFocus(id) { if (id === undefined || id === null) return; state.focusSeq += 1; state.focusId = String(id); },
        expandAggregate(id) { const key = String(id); if (!key) return; const index = state.expandedAggregates.indexOf(key); if (index >= 0) state.expandedAggregates.splice(index, 1); else state.expandedAggregates = [...state.expandedAggregates, key]; if (state.selectedAggregateId === key) { state.selectedAggregateId = null; state.selectedAggregate = null; } store.emit(); },
        toggleStarSwitch(id, enabled) {
          if (state.switchBusy) return Promise.resolve(false);
          if (typeof id !== 'string' || !id.startsWith('ui.star-map.')) return Promise.resolve(false);
          state.switchBusy = id; state.switchError = null; store.emit();
          return Promise.resolve().then(() => fetch('engram-api/command', { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'controls.setEnabled', input: { id, enabled: !!enabled } }) }))
            .then(async (response) => { const body = await response.json().catch(() => null); if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status)); })
            .then(() => store.loadStarView('refresh'))
            .then(() => { state.switchBusy = null; store.emit(); return true; })
            .catch((error) => { state.switchBusy = null; state.switchError = String((error && error.message) || error); store.emit(); return false; });
        },
      };
      return store;
    }
    const starStore = createStarStore();
    function useStarStoreTick() {
      if (typeof React.useSyncExternalStore === 'function') return React.useSyncExternalStore((notify) => starStore.subscribe(notify), () => starStore.version);
      const useState = React.useState || ((value) => [value, () => {}]);
      const useEffect = React.useEffect || function () {};
      const [, setTick] = useState(0);
      useEffect(() => starStore.subscribe(() => setTick((value) => value + 1)), []);
      return 0;
    }
    function starStepCamera(dt) {
      const cam = starStore.camera;
      const target = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, cam.targetDist));
      const prev = cam.dist;
      cam.dist += (target - cam.dist) * (1 - Math.exp(-dt * 12));
      if (Math.abs(target - cam.dist) < 0.5) cam.dist = target;
      const ratio = cam.dist / Math.max(1, prev);
      if (Math.abs(ratio - 1) > 1e-6) {
        if (cam.zoomAnchor) { const p = applyStarZoomAnchor(cam.panX, cam.panY, cam.zoomAnchor.dx, cam.zoomAnchor.dy, ratio); cam.panX = p.panX; cam.panY = p.panY; }
        else { cam.panX /= ratio; cam.panY /= ratio; }
      }
      if (cam.zoomAnchor && Math.abs(target - cam.dist) < 0.5) cam.zoomAnchor = null;
      if (cam.panTargetX !== null && cam.panTargetX !== undefined) {
        const k = 1 - Math.exp(-dt * 10);
        cam.panX += (cam.panTargetX - cam.panX) * k; cam.panY += (cam.panTargetY - cam.panY) * k;
        if (Math.hypot(cam.panTargetX - cam.panX, cam.panTargetY - cam.panY) < 0.5 && Math.abs(target - cam.dist) < 1) { cam.panX = cam.panTargetX; cam.panY = cam.panTargetY; cam.panTargetX = null; cam.panTargetY = null; }
      }
      starStore.setZoomPercent(starZoomPercent(cam.defaultDist, cam.dist));
    }
    function StarMapPanel() {
      const useState = React.useState || ((v) => [v, function () {}]);
      const useEffect = React.useEffect || function () {};
      const useRef = React.useRef || ((value) => ({ current: value }));
      const canvasRef = useRef(null);
      const stateRef = useRef({ nodes: new Map(), edges: new Map(), dust: [], hovered: null, selected: null, dragging: null, dragMoved: false, ordered: null, polyCandidates: null, aggregateHits: [], layersDrag: null, layersScene: [], layersAggregateHits: [], layersLastClick: null, lastFocusSeq: 0, lastResetSeq: 0, t: 0, pulse: 0, autoPauseUntil: 0, lastClick: null, neighborKey: null, neighborSet: null });
      const st = starStore.state;
      const payload = st.payload; const view = payload.view;
      const data = view && payload.status === 'ready' && view.enabled !== false && view.data ? view.data : { root: {}, themes: [], nodes: [], edges: [] };
      const nodes = Array.isArray(data.nodes) ? data.nodes : [];
      const themes = Array.isArray(data.themes) ? data.themes : [];
      const edges = Array.isArray(data.edges) ? data.edges : [];
      const flags = st.flags;
      const layout = st.layout;
      const motion = st.motion;
      const skin = st.skin || resolveStarSkin({ hostPolarity: 'dark', overrides: null, legacyGlow: false });
      const themeColors = themes.map((theme, i) => engramThemeColor(theme.id !== undefined ? theme.id : theme.theme !== undefined ? theme.theme : 'theme-' + i));
      // m8-P5 skin wiring: resolve host polarity and observe host theme changes (dark deep-space only; light stays deferred).
      useEffect(() => {
        const refresh = () => { starStore.setSkin(resolveStarSkin({ hostPolarity: starReadHostPolarity(), overrides: null, legacyGlow: false })); };
        refresh();
        let observer = null;
        try {
          if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
            observer = new MutationObserver(refresh);
            if (document.documentElement) observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
            if (document.body) observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
          }
        } catch (error) { observer = null; }
        return () => { if (observer !== null) { try { observer.disconnect(); } catch (error) { /* observer already gone */ } } };
      }, []);
      // m8-P5 layered 3D renderer: full-viewport canvas, shared camera (left-drag pan / right-drag rotate / zoom anchor), reveal, LOD and skin.
      useEffect(() => {
        if (layout !== 'layers') return undefined;
        const currentData = data;
        const canvas = canvasRef.current; if (!canvas || typeof canvas.getContext !== 'function') return undefined;
        const ctx = canvas.getContext('2d'); if (!ctx) return undefined;
        let cancelled = false; let raf = null;
        let W = 960; let H = 560; let dpr = 1;
        let fitScale = 1; let fitDx = 0; let fitDy = 0;
        const TAU = Math.PI * 2;
        const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
        const cam = starStore.camera;
        cam.defaultDist = 1400; cam.dist = 1400; cam.targetDist = 1400; cam.panX = 0; cam.panY = 0; cam.panTargetX = null; cam.panTargetY = null; cam.zoomAnchor = null;
        cam.yaw = -0.42; cam.pitch = 0.26; cam.velYaw = 0; cam.velPitch = 0;
        starStore.state.userZoom = false;
        const scratch = stateRef.current;
        const readText = () => '#ece9ff';
        const layerOf = (node) => node.typeId === 'experience.lesson' ? 1 : node.typeId === 'skill.entry' ? 2 : 0;
        const layerKeys = ['ui.type.memory', 'ui.type.experience', 'ui.type.skill'];
        let layerYs = [-H * 0.157, 0, H * 0.157];
        const shapeOf = (node) => { const shape = legacyNodeShape(node); return ENGRAM_STAR_GEOMETRY.has(shape) ? shape : 'flat'; };
        const radiusOf = (shape) => ENGRAM_SHAPE_RADIUS.get(shape) ?? ENGRAM_SHAPE_RADIUS.get('flat');
        const themeIndexByKey = new Map(); themes.forEach((theme, i) => { if (theme.id !== undefined) themeIndexByKey.set(theme.id, i); if (theme.theme !== undefined) themeIndexByKey.set(theme.theme, i); });
        const indexForNode = (node) => { if (themeIndexByKey.has(node.themeId)) return themeIndexByKey.get(node.themeId); if (themeIndexByKey.has(node.theme)) return themeIndexByKey.get(node.theme); return -1; };
        const colorForNode = (node) => { const i = indexForNode(node); return i >= 0 ? themeColors[i] : engramThemeColor(node.themeId || node.theme || 'root'); };
        const groupKey = (node, layer) => { const i = indexForNode(node); return (i >= 0 ? String(i) : String(node.themeId || node.theme || 'root')) + '|' + layer; };
        const rawProject = (x, y, z, c) => { const r = engramStarRotate(x, y, z, c.yaw, c.pitch); const focal = Math.max(480, Math.min(W, H) * 1.535); const depth = clamp(r[2], -focal * 0.72, focal * 2.6); const s = focal / Math.max(focal * 0.55, focal + depth); return { x: W / 2 + r[0] * s, y: H / 2 + r[1] * s, z: r[2], s }; };
        let worldNodes = []; let themeObjs = []; let orbitRings = []; let rootObj = null;
        const ringPoints = (cx, cy, cz, rx, rz) => { const pts = []; for (let k = 0; k < 48; k += 1) { const a = (TAU * k) / 48; pts.push([cx + Math.cos(a) * rx, cy, cz + Math.sin(a) * rz]); } return pts; };
        const buildLayout = () => {
          layerYs = [-H * 0.157, 0, H * 0.157];
          const groups = new Map(); nodes.forEach((node) => { const l = layerOf(node); const k = groupKey(node, l); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(node); });
          worldNodes = []; themeObjs = []; orbitRings = []; rootObj = null;
          const span = themes.length > 1 ? Math.min(W * 0.62, Math.max(88, Math.min(106, W * 0.62 / Math.max(1, themes.length - 1))) * (themes.length - 1)) : 0;
          const step = themes.length > 1 ? span / (themes.length - 1) : 0;
          themes.forEach((theme, i) => {
            const tx = (i - (themes.length - 1) / 2) * step;
            themeObjs.push({ id: theme.id, key: starThemeKey(theme, i), label: theme.label || theme.theme || tr('common.unknown'), shape: ENGRAM_TYPE_VISUAL.visual.theme.geometry, count: theme.count, x: tx, y: layerYs[0] - H * 0.11, z: 0, color: themeColors[i] });
            for (let l = 0; l < 3; l += 1) {
              const group = groups.get(String(i) + '|' + l) || []; const singleTheme = themes.length === 1; const zScale = singleTheme ? 0.56 : 0.72; const maxR = singleTheme ? Math.min(212, Math.max(80, Math.min(W, H) * 0.38)) : Math.min(50, Math.max(26, step * 0.34));
              const rr = group.length > 1 ? maxR * Math.min(1, 0.42 + Math.sqrt(group.length) * 0.16) : maxR * 0.34;
              orbitRings.push({ color: themeColors[i], points: ringPoints(tx, layerYs[l], 0, rr, rr * zScale) });
              group.forEach((node, j) => { const a = j * 2.399963 + i * 0.87 + l * 0.66; const rad = group.length === 1 ? 0 : maxR * Math.sqrt((j + 0.55) / group.length); worldNodes.push({ node, x: tx + Math.cos(a) * rad, y: layerYs[l], z: Math.sin(a) * rad * zScale, color: colorForNode(node), layer: l, shape: shapeOf(node) }); });
            }
          });
          rootObj = { title: (currentData.root && currentData.root.title) || 'Engram', shape: ENGRAM_TYPE_VISUAL.visual.root.geometry, x: 0, y: layerYs[0] - H * 0.195, z: 0 };
          const loose = nodes.filter((node) => indexForNode(node) < 0);
          loose.forEach((node, j) => { const l = layerOf(node); const a = j * 2.399963 + l * 0.66; const rad = loose.length === 1 ? 0 : Math.min(W, H) * 0.1 * Math.sqrt((j + 0.55) / loose.length); worldNodes.push({ node, x: Math.cos(a) * rad, y: layerYs[l], z: Math.sin(a) * rad * 0.72, color: colorForNode(node), layer: l, shape: shapeOf(node) }); });
        };
        const resize = () => {
          const rect = canvas.getBoundingClientRect();
          W = Math.max(1, Number(rect.width) || 0); H = Math.max(1, Number(rect.height) || 0);
          dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
          canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
          if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          starStore.setViewport(W, H);
          buildLayout();
        };
        resize();
        fitScale = 1; fitDx = 0; fitDy = 0;
        const drawPath = (pts, color, alpha, width) => { if (!pts.length) return; ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y); ctx.strokeStyle = color; ctx.globalAlpha = alpha; ctx.lineWidth = width; ctx.stroke(); };
        const drawLine = (a, b, color, alpha, width) => { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.strokeStyle = color; ctx.globalAlpha = alpha; ctx.lineWidth = width; ctx.stroke(); };
        const drawHalo = (x, y, radius, color, alpha) => { ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, radius, 0, TAU); ctx.fill(); };
        const drawGlow = (x, y, radius, color, alpha) => { if (typeof ctx.createRadialGradient !== 'function') { drawHalo(x, y, radius * 0.72, color, alpha); return; } try { const g = ctx.createRadialGradient(x, y, 0, x, y, radius); g.addColorStop(0, color); g.addColorStop(0.32, color); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.globalAlpha = alpha; ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, radius, 0, TAU); ctx.fill(); ctx.globalAlpha = 1; } catch (e) { drawHalo(x, y, radius * 0.72, color, alpha); } };
        const drawRing = (x, y, radius, color, alpha, width) => { ctx.globalAlpha = alpha; ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath(); ctx.arc(x, y, radius, 0, TAU); ctx.stroke(); };
        const drawStarFlare = (x, y, length, color, alpha, points = 4, shortRatio = 0.48) => {
          if (!(length > 2.4) || !(alpha > 0.01)) return;
          ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.strokeStyle = color; ctx.lineCap = 'round';
          for (let i = 0; i < points; i += 1) { const angle = -Math.PI / 2 + (TAU * i) / points; const len = length * (i % 2 === 1 ? shortRatio : 1); ctx.globalAlpha = alpha * (i % 2 === 1 ? 0.56 : 0.9); ctx.lineWidth = i % 2 === 1 ? 0.85 : 1.15; ctx.beginPath(); ctx.moveTo(x + Math.cos(angle) * length * 0.08, y + Math.sin(angle) * length * 0.08); ctx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len); ctx.stroke(); }
          ctx.restore();
        };
        const drawShape = (shape, x, y, radius, color, spin, alpha) => {
          const geo = ENGRAM_STAR_GEOMETRY.get(shape);
          if (!geo) { drawHalo(x, y, radius, color, 0.15 * alpha); drawRing(x, y, radius, color, 0.85 * alpha, 1.2); return; }
          const pts = geo.vertices.map((v) => { const r = engramStarRotate(v[0], v[1], v[2], spin, 0.38); const s = 1 / (1 + r[2] * 0.25); return { x: x + r[0] * radius * s, y: y - r[1] * radius * s, z: r[2] }; });
          const geoEdges = geo.edges.map((e) => ({ a: e[0], b: e[1], z: (pts[e[0]].z + pts[e[1]].z) / 2 })).sort((a, b) => b.z - a.z);
          for (const e of geoEdges) { ctx.strokeStyle = color; ctx.globalAlpha = alpha * (e.z > 0.24 ? 0.32 : 0.95); ctx.lineWidth = e.z > 0.24 ? 0.8 : (shape === 'dodecahedron' ? 1.25 : 1.05); ctx.beginPath(); ctx.moveTo(pts[e.a].x, pts[e.a].y); ctx.lineTo(pts[e.b].x, pts[e.b].y); ctx.stroke(); }
          ctx.globalAlpha = 1;
        };
        const revealPlan = planStarReveal(currentData);
        const revealState = { mode: starStore.state.reveal === 'skipped' ? 'skipped' : 'running', revealed: new Map(), cursor: 0, batch: STAR_REVEAL_INITIAL_BATCH, lastMs: null, slowFrames: 0, startedAt: null, allRevealedAt: null, reported: null };
        if (revealState.mode === 'skipped') for (const item of revealPlan) revealState.revealed.set(item.id, -Infinity);
        const revealAlphaOf = (id, nowMs) => {
          if (revealState.mode === 'skipped' || revealState.mode === 'degraded' || revealState.mode === 'done') return 1;
          const at = revealState.revealed.get(id); if (at === undefined) return 0;
          if (at === -Infinity) return 1;
          return Math.max(0, Math.min(1, (nowMs - at) / STAR_REVEAL_RAMP_MS));
        };
        const advanceReveal = (nowMs) => {
          if (revealState.startedAt === null) revealState.startedAt = nowMs;
          if (revealState.mode === 'running') {
            if (revealState.lastMs !== null) revealState.batch = nextRevealBatch(revealState.lastMs, revealState.batch);
            let added = 0;
            while (revealState.cursor < revealPlan.length && added < revealState.batch) { const item = revealPlan[revealState.cursor]; revealState.revealed.set(item.id, nowMs); revealState.cursor += 1; added += 1; }
            if (revealState.lastMs !== null && revealState.lastMs > 32) revealState.slowFrames += 1; else revealState.slowFrames = 0;
            if (revealState.cursor >= revealPlan.length) { if (revealState.allRevealedAt === null) revealState.allRevealedAt = nowMs; if (nowMs - revealState.allRevealedAt >= STAR_REVEAL_RAMP_MS) { revealState.mode = 'done'; starStore.setReveal('done'); } }
            else if (shouldDegradeStarReveal({ slowFrames: revealState.slowFrames, elapsedMs: nowMs - revealState.startedAt })) { revealState.mode = 'degraded'; starStore.setReveal('degraded'); }
            starStore.publishRevealStats({ mode: revealState.mode, revealed: revealState.cursor, total: revealPlan.length });
          } else if (revealState.reported !== revealState.mode) { revealState.reported = revealState.mode; if (revealState.mode === 'skipped') starStore.publishRevealStats({ mode: 'skipped', revealed: revealPlan.length, total: revealPlan.length }); }
        };
        const nowFn = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
        const pickAt = (clientX, clientY) => {
          const rect = canvas.getBoundingClientRect();
          const x = clientX - rect.left; const y = clientY - rect.top;
          const aggregateHits = scratch.layersAggregateHits || [];
          for (const hit of aggregateHits) { if (Math.hypot(hit.x - x, hit.y - y) <= hit.r + 6) return { kind: 'aggregate', hit }; }
          let best = null; let bestDistance = 24;
          for (const hit of (scratch.layersScene || [])) { const d = Math.hypot(hit.x - x, hit.y - y); if (d <= Math.max(12, hit.r) && d < bestDistance) { best = hit; bestDistance = d; } }
          if (!best) return null;
          if (best.kind === 'theme') return { kind: 'theme', key: best.key };
          if (best.kind === 'node') return { kind: 'node', id: best.id, x: best.x, y: best.y, r: best.r };
          return null;
        };
        const focusNodeById = (dtoId) => {
          const target = (scratch.layersScene || []).find((hit) => hit.kind === 'node' && hit.id === String(dtoId));
          if (!target) return;
          const targetDist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, cam.defaultDist * 0.55));
          const zoomNow = Math.max(0.02, cam.defaultDist / Math.max(1, targetDist));
          const baseX = W / 2 + fitDx + (rawProject(target.wx, target.wy, target.wz, { yaw: cam.yaw, pitch: cam.pitch }).x - W / 2) * fitScale;
          const baseY = H / 2 + fitDy + (rawProject(target.wx, target.wy, target.wz, { yaw: cam.yaw, pitch: cam.pitch }).y - H / 2) * fitScale;
          cam.panTargetX = (baseX - W / 2) * zoomNow; cam.panTargetY = (baseY - H / 2) * zoomNow;
          cam.zoomAnchor = null; cam.targetDist = targetDist; starStore.state.userZoom = true;
        };
        const focusAggregateHit = (hit) => {
          if (!hit) return;
          const targetDist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, cam.defaultDist * 0.6));
          const zoomFactor = cam.dist / targetDist;
          cam.panTargetX = (hit.x - W / 2 + cam.panX) * zoomFactor; cam.panTargetY = (hit.y - H / 2 + cam.panY) * zoomFactor;
          cam.zoomAnchor = null; cam.targetDist = targetDist; starStore.state.userZoom = true;
        };
        const handleDoubleClick = (hit) => {
          if (!hit) { starStore.resetView(); return; }
          if (hit.kind === 'node') { starStore.selectStar(hit.id); starStore.requestFocus(hit.id); return; }
          if (hit.kind === 'theme') { starStore.selectTheme(hit.key); return; }
          if (hit.kind === 'aggregate') { starStore.expandAggregate(hit.hit.unit.id); focusAggregateHit(hit.hit); return; }
        };
        const onPointerDown = (event) => {
          const rotate = isStarRotatePointer(event);
          if (event.button !== undefined && event.button !== 0 && !rotate) return;
          scratch.layersDrag = { x: event.clientX, y: event.clientY, panX: cam.panX, panY: cam.panY, yaw: cam.yaw, pitch: cam.pitch, mode: rotate ? 'rotate' : 'pan', moved: false, pointerId: event.pointerId };
          cam.zoomAnchor = null; cam.panTargetX = null; cam.panTargetY = null;
          starStore.state.userZoom = true;
          starStore.setHover(null);
          if (canvas.style) canvas.style.cursor = 'grabbing';
          try { if (canvas.setPointerCapture && event.pointerId !== undefined) canvas.setPointerCapture(event.pointerId); } catch (e) {}
        };
        const onPointerMove = (event) => {
          const drag = scratch.layersDrag;
          if (drag) {
            const dx = event.clientX - drag.x; const dy = event.clientY - drag.y;
            if (Math.hypot(dx, dy) > STAR_DRAG_THRESHOLD) drag.moved = true;
            if (drag.moved) {
              // S3: left-drag pans both axes; right-drag (or macOS Control+click) rotates the star map itself (yaw/pitch, sensitivity 0.006, pitch clamped).
              if (drag.mode === 'rotate') { cam.yaw = drag.yaw + dx * 0.006; cam.pitch = clamp(drag.pitch + dy * 0.006, -1.35, 1.35); }
              else { cam.panX = drag.panX - dx; cam.panY = drag.panY - dy; }
              starStore.setHover(null);
            }
            return;
          }
          if (event.target !== canvas) return;
          const hit = pickAt(event.clientX, event.clientY);
          if (hit && hit.kind === 'node') { starStore.setHover({ id: hit.id, x: hit.x, y: hit.y, r: hit.r }); if (canvas.style) canvas.style.cursor = 'pointer'; }
          else { starStore.setHover(null); if (canvas.style) canvas.style.cursor = hit ? 'pointer' : 'grab'; }
        };
        const onPointerUp = (event) => {
          const drag = scratch.layersDrag; scratch.layersDrag = null;
          if (canvas.style) canvas.style.cursor = 'grab';
          try { if (canvas.releasePointerCapture && event.pointerId !== undefined) canvas.releasePointerCapture(event.pointerId); } catch (e) {}
          if (!drag) return;
          if (drag.moved || drag.mode === 'rotate') { scratch.layersLastClick = null; return; }
          const hit = pickAt(event.clientX, event.clientY);
          const clickId = hit === null ? 'empty' : hit.kind === 'node' ? 'node:' + hit.id : hit.kind === 'theme' ? 'theme:' + hit.key : 'agg:' + hit.hit.unit.id;
          const at = nowFn(); const prev = scratch.layersLastClick;
          const isDouble = !!(prev && prev.id === clickId && at - prev.at <= STAR_DOUBLE_CLICK_MS && at >= prev.at);
          scratch.layersLastClick = { id: clickId, at };
          if (isDouble) { scratch.layersLastClick = null; handleDoubleClick(hit); return; }
          if (hit === null) starStore.selectStar(null);
          else if (hit.kind === 'node') starStore.selectStar(hit.id);
          else if (hit.kind === 'theme') starStore.selectTheme(hit.key);
          else if (hit.kind === 'aggregate') starStore.selectAggregate(hit.hit.unit.id);
        };
        const onPointerLeave = () => { scratch.layersDrag = null; starStore.setHover(null); if (canvas.style) canvas.style.cursor = 'grab'; };
        const onContextMenu = (event) => { if (typeof event.preventDefault === 'function') event.preventDefault(); };
        const onWheel = (event) => {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          const delta = normalizeStarWheelDelta(event);
          cam.panTargetX = null; cam.panTargetY = null;
          const rect = canvas.getBoundingClientRect();
          const px = Number.isFinite(Number(event.clientX)) ? Number(event.clientX) : rect.left + W / 2;
          const py = Number.isFinite(Number(event.clientY)) ? Number(event.clientY) : rect.top + H / 2;
          cam.zoomAnchor = { dx: px - rect.left - W / 2, dy: py - rect.top - H / 2 };
          cam.targetDist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, cam.targetDist * starWheelFactor(delta)));
          starStore.state.userZoom = true;
        };
        const onResize = () => { resize(); };
        let resizeObserver = null;
        try { if (typeof ResizeObserver === 'function') { resizeObserver = new ResizeObserver(() => { resize(); }); resizeObserver.observe(canvas.parentElement || canvas); } } catch (e) { resizeObserver = null; }
        window.addEventListener('resize', onResize);
        window.addEventListener('orientationchange', onResize);
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
        canvas.addEventListener('pointerdown', onPointerDown);
        canvas.addEventListener('pointerleave', onPointerLeave);
        canvas.addEventListener('contextmenu', onContextMenu);
        canvas.addEventListener('wheel', onWheel, { passive: false });
        if (canvas.style) canvas.style.cursor = 'grab';
        let pinchDistance = 0;
        const touchSpan = (event) => Math.hypot(event.touches[0].clientX - event.touches[1].clientX, event.touches[0].clientY - event.touches[1].clientY);
        const onTouchStart = (event) => { if (event.touches.length !== 2) return; pinchDistance = touchSpan(event); scratch.layersDrag = null; if (typeof event.preventDefault === 'function') event.preventDefault(); };
        const onTouchMove = (event) => { if (event.touches.length !== 2 || pinchDistance <= 0) return; const next = touchSpan(event); if (next > 0) { cam.zoomAnchor = { dx: 0, dy: 0 }; cam.targetDist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, cam.targetDist * (pinchDistance / next))); starStore.state.userZoom = true; } pinchDistance = next; if (typeof event.preventDefault === 'function') event.preventDefault(); };
        const onTouchEnd = () => { pinchDistance = 0; };
        canvas.addEventListener('touchstart', onTouchStart, { passive: false });
        canvas.addEventListener('touchmove', onTouchMove, { passive: false });
        canvas.addEventListener('touchend', onTouchEnd);
        canvas.addEventListener('touchcancel', onTouchEnd);
        let rafId = 0; let last = nowFn(); let lastInteraction = last; let lastDrawAt = 0;
        const draw = (now) => {
          if (cancelled) return;
          const nowMs = Number.isFinite(Number(now)) ? Number(now) : nowFn();
          if ((typeof document !== 'undefined' && document.hidden)) { last = nowMs; rafId = requestAnimationFrame(draw); return; }
          const idle = nowMs - lastInteraction > 2000; if (idle && nowMs - lastDrawAt < 32) { last = nowMs; rafId = requestAnimationFrame(draw); return; }
          lastDrawAt = nowMs;
          const frameStart = nowFn();
          const dt = Math.min(0.05, Math.max(0, (nowMs - last) / 1000)); last = nowMs;
          starStepCamera(dt);
          advanceReveal(nowMs);
          const camState = starStore.camera;
          const skinNow = starStore.state.skin || resolveStarSkin({ hostPolarity: 'dark', overrides: null, legacyGlow: false });
          const palette = starDeepSkyPalette(skinNow);
          const zoom = clamp(camState.defaultDist / Math.max(1, camState.dist), 0.02, 30);
          const panX = camState.panX; const panY = camState.panY;
          const time = flags.motion ? nowMs / 1000 : 0; const breath = flags.breathing ? nowMs / 1000 : 0;
          const c = { yaw: camState.yaw + (flags.motion ? Math.sin(time * 0.20) * 0.065 : 0), pitch: camState.pitch + (flags.motion ? Math.sin(time * 0.15) * 0.018 : 0) };
          { let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity; const note = (p, pad) => { minX = Math.min(minX, p.x - pad); maxX = Math.max(maxX, p.x + pad); minY = Math.min(minY, p.y - pad); maxY = Math.max(maxY, p.y + pad); }; const pad = Math.max(16, Math.min(W, H) * 0.04);
            for (let l = 0; l < 3; l += 1) for (const x of [-W * 0.38, W * 0.38]) for (const z of [Math.min(W, H) * 0.25, -Math.min(W, H) * 0.25]) note(rawProject(x, layerYs[l], z, c), pad);
            if (flags.layers) for (const ring of orbitRings) for (let k = 0; k < ring.points.length; k += 4) note(rawProject(ring.points[k][0], ring.points[k][1], ring.points[k][2], c), pad * 0.6);
            for (const theme of themeObjs) note(rawProject(theme.x, theme.y, theme.z, c), pad * 1.5);
            if (rootObj) note(rawProject(rootObj.x, rootObj.y, rootObj.z, c), pad * 1.5);
            for (const w of worldNodes) note(rawProject(w.x, w.y, w.z, c), pad * 1.5);
            if (Number.isFinite(minX) && maxX > minX && maxY > minY) { fitScale = Math.min(1, Math.max(24, W - pad * 2) / (maxX - minX), Math.max(24, H - pad * 2) / (maxY - minY)); if (!Number.isFinite(fitScale) || fitScale <= 0) fitScale = 1; fitDx = (W / 2 - (minX + maxX) / 2) * fitScale; fitDy = (H / 2 - (minY + maxY) / 2) * fitScale; } else { fitScale = 1; fitDx = 0; fitDy = 0; }
          }
          const projectPt = (x, y, z) => { const p = rawProject(x, y, z, c); const fx = W / 2 + fitDx + (p.x - W / 2) * fitScale; const fy = H / 2 + fitDy + (p.y - H / 2) * fitScale; return { x: W / 2 + (fx - W / 2) * zoom - panX, y: H / 2 + (fy - H / 2) * zoom - panY, z: p.z, s: p.s * fitScale * zoom }; };
          ctx.clearRect(0, 0, W, H); ctx.save(); ctx.globalAlpha = 1;
          // sky palette comes from the resolved star skin (dark deep-space); no literal colour is duplicated in page CSS.
          try { let bg = null; if (typeof ctx.createRadialGradient === 'function') { bg = ctx.createRadialGradient(W / 2, H * 0.44, 0, W / 2, H * 0.44, W * 0.72); bg.addColorStop(0, skinNow.sky.top); bg.addColorStop(0.52, skinNow.sky.mid); bg.addColorStop(1, skinNow.sky.bottom); } if (typeof ctx.fillRect === 'function') { ctx.save(); ctx.globalAlpha = 1; ctx.fillStyle = bg || skinNow.sky.bottom; ctx.fillRect(0, 0, W, H); ctx.restore(); } } catch (e) {}
          ctx.save(); ctx.globalCompositeOperation = 'lighter'; drawGlow(W * 0.26, H * 0.34, W * 0.42, palette.node2 || palette.node, 0.105); drawGlow(W * 0.74, H * 0.62, W * 0.36, palette.glow, 0.075); drawGlow(W * 0.56, H * 0.12, W * 0.28, palette.node, 0.055); ctx.restore();
          if (flags.stardust) { let seed = 0x9e3779b9; const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }; ctx.save(); for (let i = 0; i < 184; i += 1) { const bx = rand() * W; const by = rand() * H; const size = 0.52 + rand() * rand() * 1.9; const tw = flags.breathing ? 0.72 + 0.28 * Math.sin(breath * (0.55 + (i % 5) * 0.14) + i * 1.7) : 0.82; const driftX = flags.motion ? Math.sin(time * 0.06 + i * 0.7) * 1.6 : 0; const driftY = flags.motion ? Math.cos(time * 0.05 + i * 1.1) * 1.1 : 0; ctx.globalAlpha = (0.12 + rand() * 0.5) * tw; ctx.fillStyle = i % 13 === 0 && themes.length ? themeColors[i % themeColors.length] : palette.dust; ctx.beginPath(); ctx.arc(((bx + driftX) % W + W) % W, ((by + driftY) % H + H) % H, size, 0, TAU); ctx.fill(); } ctx.restore(); }
          ctx.save(); ctx.globalCompositeOperation = 'lighter'; for (const theme of themeObjs) { const p = projectPt(theme.x, theme.y, theme.z); drawGlow(p.x, p.y, clamp(190 * p.s, 120, 220), theme.color, 0.07); } ctx.restore();
          if (flags.layers) {
            ctx.save(); ctx.globalCompositeOperation = 'lighter';
            for (const ring of orbitRings) { const pts = ring.points.map((p) => projectPt(p[0], p[1], p[2])); drawPath(pts, ring.color, 0.064, 6.5); drawPath(pts, ring.color, 0.27, 1.05); if (flags.stardust) for (let k = 0; k < pts.length; k += 8) drawHalo(pts[k].x, pts[k].y, 1.15, ring.color, 0.44); }
            ctx.restore();
          }
          if (flags.layers) for (const theme of themeObjs) { const top = projectPt(theme.x, layerYs[0], 0); const bottom = projectPt(theme.x, layerYs[2], 0); ctx.save(); ctx.globalCompositeOperation = 'lighter'; drawLine(top, bottom, theme.color, 0.045, 12); drawLine(top, bottom, theme.color, 0.10, 4.5); drawLine(top, bottom, theme.color, 0.44, 0.95); for (let s = 1; s < 14; s += 1) { const t = s / 14; drawHalo(top.x + (bottom.x - top.x) * t, top.y + (bottom.y - top.y) * t, 1.15 + (s % 3) * 0.35, theme.color, 0.42); } ctx.restore(); }
          if (flags.layers && flags.labels) for (let l = 0; l < 3; l += 1) { const lp = projectPt(-W * 0.38, layerYs[l], 0); ctx.globalAlpha = 0.68; ctx.fillStyle = readText(); ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillText(tr(layerKeys[l]), lp.x + 10, lp.y + 4); }
          const selectedId = starStore.state.selectedId; const hoveredId = starStore.state.hover && starStore.state.hover.id ? starStore.state.hover.id : null;
          const focus = (hoveredId || (selectedId !== null && selectedId !== undefined ? selectedId : null)); const near = new Set(); if (focus) { near.add(focus); for (const edge of edges) { if (edge.fromId === focus) near.add(edge.toId); if (edge.toId === focus) near.add(edge.fromId); } }
          const projectedNodes = worldNodes.map((w, i) => { const p = projectPt(w.x, w.y, w.z); const r = radiusOf(w.shape) * p.s; return { ...w, sx: p.x, sy: p.y, z: p.z, s: p.s, r, index: i, alphaMul: revealAlphaOf(String(w.node.id), nowMs) }; });
          const lodUnits = projectedNodes.map((p) => ({ id: String(p.node.id), themeId: p.node.themeId !== undefined ? p.node.themeId : p.node.theme, layer: p.layer, state: p.node.state, typeId: p.node.typeId, x: p.sx, y: p.sy }));
          const lodOn = flags.lod && revealState.mode !== 'running';
          const lodPlan = planStarLod(currentData, lodUnits, { dist: camState.dist, fitDist: camState.defaultDist || 1 }, { width: W, height: H }, { enabled: lodOn, forcedIds: [selectedId, hoveredId].filter((id) => id !== null && id !== undefined), expandedAggregates: starStore.state.expandedAggregates, gridSize: STAR_LOD_GRID });
          starStore.lodSnapshot = lodPlan;
          const byNodeId = new Map(projectedNodes.map((p) => [String(p.node.id), p]));
          const aggregatedIds = new Set(); for (const unit of lodPlan.aggregates) for (const memberId of unit.memberIds) aggregatedIds.add(memberId);
          const aggregateHits = lodPlan.aggregates.map((unit) => { const members = unit.memberIds.map((id) => byNodeId.get(id)).filter(Boolean); if (!members.length) return null; const cx = members.reduce((sum, m) => sum + m.sx, 0) / members.length; const cy = members.reduce((sum, m) => sum + m.sy, 0) / members.length; return { unit, x: cx, y: cy, r: clamp(8 + Math.sqrt(unit.count) * 1.9, 9, 28), alpha: Math.min(...members.map((m) => m.alphaMul)) }; }).filter(Boolean);
          scratch.layersAggregateHits = aggregateHits; starStore.render.aggregateHits = aggregateHits;
          if (flags.relations) {
            const byId = new Map(projectedNodes.map((w) => [String(w.node.id), w]));
            edges.forEach((edge, edgeIndex) => {
              const a = byId.get(String(edge.fromId)); const b = byId.get(String(edge.toId)); if (!a || !b) return; if (a.alphaMul < 0.02 || b.alphaMul < 0.02 || aggregatedIds.has(String(a.node.id)) || aggregatedIds.has(String(b.node.id))) return;
              const dx = b.x - a.x; const dy = b.y - a.y; const dz = b.z - a.z; const dist = Math.sqrt(dx * dx + dy * dy + dz * dz); const bend = Math.min(52, Math.max(9, dist * 0.13)) * (edgeIndex % 2 ? -1 : 1);
              const ctrl = { x: (a.x + b.x) / 2 - dz * 0.20 + bend * 0.15, y: (a.y + b.y) / 2 - 10 - Math.abs(bend) * 0.10, z: (a.z + b.z) / 2 + dx * 0.20 };
              const pts = []; for (let k = 0; k <= 14; k += 1) { const t = k / 14; const u = 1 - t; pts.push(projectPt(u * u * a.x + 2 * u * t * ctrl.x + t * t * b.x, u * u * a.y + 2 * u * t * ctrl.y + t * t * b.y, u * u * a.z + 2 * u * t * ctrl.z + t * t * b.z)); }
              const edgeActive = Boolean(focus && (edge.fromId === focus || edge.toId === focus)); const edgeRelated = !focus || edgeActive;
              ctx.save(); ctx.globalCompositeOperation = 'lighter';
              drawPath(pts, a.color, (edgeRelated ? 0.08 : 0.014), 5.2); drawPath(pts, a.color, (edgeActive ? 0.92 : edgeRelated ? 0.5 : 0.1), edgeActive ? 1.5 : 0.95);
              if (edgeRelated) { const progress = flags.motion ? ((time * 0.16 + edgeIndex * 0.27) % 1 + 1) % 1 : 0.64; const pi = Math.min(pts.length - 1, Math.round(progress * (pts.length - 1))); const bp = pts[pi]; drawGlow(bp.x, bp.y, edgeActive ? 11 : 7, a.color, edgeActive ? 0.8 : 0.48); drawHalo(bp.x, bp.y, edgeActive ? 1.9 : 1.35, '#ffffff', 0.95); }
              ctx.restore();
            });
          }
          themeObjs.forEach((theme, i) => {
            const ta = revealAlphaOf('theme:' + theme.key, nowMs); if (ta <= 0.001) return;
            const p = projectPt(theme.x, theme.y, theme.z); const pulse = flags.breathing ? 1 + 0.06 * Math.sin(breath * 2 + i * 1.3) : 1; const cr = radiusOf(theme.shape) * p.s * (themeObjs.length > 5 ? 0.82 : 1) * pulse;
            ctx.save(); ctx.globalAlpha = ta; ctx.globalCompositeOperation = 'lighter'; drawGlow(p.x, p.y, cr * 6.2, theme.color, 0.24); drawGlow(p.x, p.y, cr * 3.0, theme.color, 0.42); drawHalo(p.x, p.y, cr * 1.55, theme.color, 0.62); ctx.restore();
            drawStarFlare(p.x, p.y, cr * 4.5 * pulse, theme.color, 0.66 * ta, 4, 0.45);
            drawShape(theme.shape, p.x, p.y, cr, theme.color, flags.motion ? time * 0.14 + i * 0.45 : i * 0.45, ta);
            drawHalo(p.x, p.y, Math.max(2.2, cr * 0.37), '#ffffff', 0.98 * ta);
            if (flags.labels) { ctx.globalAlpha = 0.94 * ta; ctx.fillStyle = readText(); ctx.font = '650 12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(String(theme.label).slice(0, 24), p.x, p.y - cr - 12); }
          });
          if (rootObj) { const ra = revealAlphaOf('root', nowMs); if (ra > 0.001) { const p = projectPt(rootObj.x, rootObj.y, rootObj.z); const rr = radiusOf(rootObj.shape) * p.s; const rootColor = skinNow.sun.glow; const rootHot = skinNow.sun.hot; ctx.save(); ctx.globalAlpha = ra; ctx.globalCompositeOperation = 'lighter'; drawGlow(p.x, p.y, rr * 8.5, rootColor, 0.28); drawGlow(p.x, p.y, rr * 4.1, rootColor, 0.45); drawStarFlare(p.x, p.y, rr * 7.2, rootColor, 0.58, 12, 0.44); ctx.restore(); drawStarFlare(p.x, p.y, rr * 10.5, rootColor, 0.28 * ra, 4, 0.58); drawShape(rootObj.shape, p.x, p.y, rr, rootColor, flags.motion ? time * 0.1 : 0, 0.95 * ra); drawHalo(p.x, p.y, Math.max(2.8, rr * 0.44), rootHot, 0.99 * ra); if (flags.labels) { ctx.globalAlpha = 0.9 * ra; ctx.fillStyle = readText(); ctx.font = '650 11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(rootObj.title, p.x, p.y - rr - 12); } } }
          projectedNodes.sort((a, b) => b.z - a.z);
          for (const p of projectedNodes) {
            const nodeId = String(p.node.id);
            if (aggregatedIds.has(nodeId)) continue;
            if (p.alphaMul <= 0.001) continue;
            const active = hoveredId === nodeId || (selectedId !== null && selectedId !== undefined && selectedId === nodeId); const selected = selectedId !== null && selectedId !== undefined && selectedId === nodeId; const related = !focus || near.has(nodeId); const dim = related ? 1 : 0.2; const pulse = flags.breathing ? 1 + 0.075 * Math.sin(breath * 1.9 + p.index * 1.1) : 1;
            const depthFade = Math.max(0.55, Math.min(1.08, 1 - p.z / (Math.max(480, Math.min(W, H) * 1.535) * 2.6))); const lit = depthFade * dim * p.alphaMul;
            const crowd = Math.min(1, 12 / Math.max(1, nodes.length)); const glowScale = active ? 1 : (0.5 + 0.5 * crowd); const glowAlpha = active ? 1 : (0.35 + 0.65 * crowd);
            ctx.save(); ctx.globalCompositeOperation = 'lighter';
            drawGlow(p.x, p.y, p.r * (active ? 6.4 : 4.9) * pulse * glowScale, p.color, (active ? 0.32 : 0.18) * lit * glowAlpha); drawGlow(p.x, p.y, p.r * (active ? 3.0 : 2.3) * pulse * glowScale, p.color, (active ? 0.46 : 0.28) * lit * glowAlpha); drawStarFlare(p.x, p.y, p.r * (active ? 4.3 : 2.9) * pulse * glowScale, active ? readText() : p.color, (active ? 0.7 : 0.34) * lit * glowAlpha, 4, 0.45); ctx.restore();
            drawHalo(p.x, p.y, p.r * 0.96 * pulse, p.color, 0.9 * lit * (active ? 1 : (0.78 + 0.22 * crowd)));
            drawShape(p.shape, p.x, p.y, p.r * pulse, p.color, flags.motion ? time * 0.38 + p.index * 0.6 : p.index * 0.6, (active ? 1 : 0.86) * dim * p.alphaMul);
            drawHalo(p.x, p.y, Math.max(1.4, p.r * 0.35) * pulse, '#ffffff', 0.98 * lit);
            if (active) { drawRing(p.x, p.y, p.r + (selected ? 10 : 8), selected ? '#ffffff' : p.color, selected ? 0.92 : 0.78, selected ? 1.45 : 1.15); }
            if (flags.labels) { ctx.globalAlpha = (active ? 1 : 0.8) * p.alphaMul; ctx.fillStyle = readText(); ctx.font = (active ? '600 ' : '') + '11px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillText(String(p.node.title || p.node.id).slice(0, 26), p.x + p.r + 7, p.y + 4); }
          }
          if (lodOn && aggregateHits.length) {
            for (const hit of aggregateHits) {
              const alpha = hit.alpha === undefined ? 1 : hit.alpha; if (alpha <= 0.01) continue;
              ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, alpha)); ctx.globalCompositeOperation = 'lighter'; drawHalo(hit.x, hit.y, hit.r * 2.4, palette.glow || palette.node, 0.22); ctx.restore();
              drawRing(hit.x, hit.y, hit.r, palette.highlight || palette.node, 0.82 * alpha, 1.3);
              drawHalo(hit.x, hit.y, Math.max(2, hit.r * 0.36), palette.highlight || palette.node, 0.9 * alpha);
              const labelText = String(hit.unit.count);
              const tw = typeof ctx.measureText === 'function' ? ctx.measureText(labelText).width : labelText.length * 6.5;
              ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, alpha * 0.96));
              ctx.fillStyle = palette.dark ? 'rgba(10, 14, 24, .86)' : 'rgba(255, 255, 255, .94)';
              ctx.beginPath(); if (typeof ctx.roundRect === 'function') ctx.roundRect(hit.x - tw / 2 - 5, hit.y - hit.r - 22, tw + 10, 16, 5); else ctx.rect(hit.x - tw / 2 - 5, hit.y - hit.r - 22, tw + 10, 16); ctx.fill();
              ctx.fillStyle = palette.dark ? '#f1f5f9' : '#0f172a'; ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(labelText, hit.x, hit.y - hit.r - 10); ctx.restore();
            }
          }
          ctx.globalAlpha = 1; ctx.restore();
          // publish pick scene, keyboard order and the hover tooltip target for the overlay HUD.
          const scene = [];
          for (const p of projectedNodes) { if (p.alphaMul < 0.15 || aggregatedIds.has(String(p.node.id))) continue; scene.push({ kind: 'node', id: String(p.node.id), x: p.sx, y: p.sy, r: Math.max(12, p.r * 1.6), wx: p.x, wy: p.y, wz: p.z }); }
          for (const theme of themeObjs) { const p = projectPt(theme.x, theme.y, theme.z); const ta = revealAlphaOf('theme:' + theme.key, nowMs); if (ta < 0.15) continue; scene.push({ kind: 'theme', key: theme.key, x: p.x, y: p.y, r: Math.max(14, 16 * p.s) }); }
          scratch.layersScene = scene;
          const nextOrder = [];
          for (const unit of lodPlan.units) { if (unit.kind === 'aggregate') nextOrder.push({ kind: 'aggregate', id: unit.id }); else if (byNodeId.has(unit.id)) nextOrder.push({ kind: 'node', id: unit.id }); }
          for (const theme of themeObjs) nextOrder.push({ kind: 'theme', id: 'theme:' + theme.key });
          starStore.keyboardOrder = nextOrder;
          const hov = hoveredId ? byNodeId.get(String(hoveredId)) : null;
          if (hov && hov.alphaMul >= 0.15 && !aggregatedIds.has(String(hov.node.id)) && scratch.layersDrag === null) starStore.setHover({ id: String(hov.node.id), x: hov.sx, y: hov.sy, r: Math.max(8, hov.r * 1.8) });
          else starStore.setHover(null);
          if (typeof ctx.fillRect === 'function' && typeof ctx.createRadialGradient === 'function') { try { const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.24, W / 2, H / 2, Math.max(W, H) * 0.72); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.42)'); ctx.save(); ctx.globalAlpha = 1; ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H); ctx.restore(); } catch (e) {} }
          if (starStore.state.focusSeq !== (scratch.lastFocusSeq || 0)) { scratch.lastFocusSeq = starStore.state.focusSeq; if (starStore.state.focusId) focusNodeById(starStore.state.focusId); }
          revealState.lastMs = nowFn() - frameStart;
          rafId = requestAnimationFrame(draw);
        };
        rafId = requestAnimationFrame(draw);
        return () => {
          cancelled = true; if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
          window.removeEventListener('resize', onResize);
          window.removeEventListener('orientationchange', onResize);
          window.removeEventListener('pointermove', onPointerMove);
          window.removeEventListener('pointerup', onPointerUp);
          if (resizeObserver !== null) { try { resizeObserver.disconnect(); } catch (e) {} }
          canvas.removeEventListener('pointerdown', onPointerDown);
          canvas.removeEventListener('pointerleave', onPointerLeave);
          canvas.removeEventListener('contextmenu', onContextMenu);
          canvas.removeEventListener('wheel', onWheel);
          canvas.removeEventListener('touchstart', onTouchStart);
          canvas.removeEventListener('touchmove', onTouchMove);
          canvas.removeEventListener('touchend', onTouchEnd);
          canvas.removeEventListener('touchcancel', onTouchEnd);
        };
      }, [data, layout, flags.labels, flags.layers, flags.relations, flags.motion, flags.breathing, flags.stardust, flags.lod, motion]);

      // 旧版 v0.61.1 星图渲染器直接移植：星海布局（默认），仅 v5 DTO、flags 与状态桥接已适配。
      useEffect(() => {
        if (layout !== 'orbit') return undefined
        const currentData = data
        const viewData = engramLegacyStarData(currentData)
        const canvas = canvasRef.current
        if (!canvas || !viewData) return undefined
        const paletteKey = 'codex'
        let palette = starDeepSkyPalette(starStore.state.skin)
        palette.key = 'codex'; palette.nodeLight = lightenColor(palette.node, 0.48)
        const rotation = flags.motion ? 0.025 : 0
        const bloom = flags.breathing
        const glitch = flags.breathing
        const dustCount = flags.stardust ? 70 : 0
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
          const key = `${palette.key}|${dark ? 1 : 0}|${color}|${bucket}|dpr:${dpr}`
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
          const key = w + 'x' + h + '|dpr:' + dpr + '|' + (dark ? 1 : 0)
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
        // Read-only observability hook: the orbit renderer's live entry map (each entry carries its last
        // projected screenX/screenY), mirroring render.aggregateHits for the HUD and tests.
        starStore.render.nodes = store.nodes
        const cam = starStore.camera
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
        let resizeObserver = null
        const hash = (text) => {
          let value = 2166136261
          for (let index = 0; index < String(text).length; index += 1) {
            value ^= String(text).charCodeAt(index)
            value = Math.imul(value, 16777619) >>> 0
          }
          return value >>> 0
        }
        const rand = (text) => (hash(text) % 100000) / 100000
        const themeKeys = themes.map((theme, i) => starThemeKey(theme, i))
        const themeKeyByFamily = new Map(themeKeys.map((key, i) => ['family:' + i, key]))
        themeKeyByFamily.set('family:' + themes.length, 'other:loose')
        const familyKeyOf = (familyId) => themeKeyByFamily.has(familyId) ? themeKeyByFamily.get(familyId) : 'other:loose'
        const themeKeyForFamily = (familyId) => familyKeyOf(familyId)
        const familyIdVisible = (familyId) => {
          const key = starStore.state.expandedThemeId
          if (!key) return true
          if (familyId === 'family:' + themes.length) return true
          return familyKeyOf(familyId) === key
        }
        const refreshVisibility = () => {
          for (const entry of store.nodes.values()) {
            if (entry.node.kind === 'experience') entry.visible = familyIdVisible(entry.parentId)
            else entry.visible = true
          }
        }
        // S2 (decision ③): fit to the live painted positions. Auto-spin and right-drag change cam.yaw/cam.pitch
        // after mount, so the framing is re-fitted whenever the current angle or the orbiting nodes ask for more
        // distance than the current fit provides — a node can no longer rotate behind the camera and stay culled.
        const fitCameraDistance = () => {
          const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch)
          const fitDensity = planStarDensity(nodes.length, themes.length, { width, height })
          const padX = fitDensity.level === 'sparse' ? 0.12 : fitDensity.level === 'dense' ? 0.16 : 0.18
          const padY = fitDensity.level === 'sparse' ? 0.14 : fitDensity.level === 'dense' ? 0.18 : 0.20
          const limitX = Math.max(60, width / 2 - Math.max(24, width * padX))
          const limitY = Math.max(60, height / 2 - Math.max(24, height * padY))
          let need = STAR_ZOOM_MIN
          // Fit against where nodes are actually painted this frame (orbit/entrance positions included), not the
          // static layout targets: family drift and atom orbits move them around the target, and the stale fit
          // let orbiting nodes poke out of the viewport even at the angle it was computed for.
          const consider = (entry) => {
            const wx = entry.x
            const wy = entry.y
            const wz = entry.z
            const x1 = wx * cy - wz * sy; const z1 = wx * sy + wz * cy; const y1 = wy * cp - z1 * sp; const z2 = wy * sp + z1 * cp
            need = Math.max(need, (Math.abs(x1) * FOCAL) / limitX - z2, (Math.abs(y1) * FOCAL) / limitY - z2, 180 - z2)
          }
          for (const entry of store.nodes.values()) { if (entry.node.kind === 'experience' && entry.visible === false) continue; consider(entry) }
          return Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, need * 1.06))
        }
        const fitCamera = (immediate = false) => {
          const target = fitCameraDistance()
          cam.defaultDist = target
          if (immediate || !starStore.state.userZoom) {
            cam.dist = target; cam.targetDist = target; cam.panX = 0; cam.panY = 0; cam.panTargetX = null; cam.panTargetY = null; cam.zoomAnchor = null
            starStore.setZoomPercent(100)
          }
        }
        // Re-fit every frame against the live painted positions (auto-spin, right-drag, orbit drift and entrance
        // moves all change what needs framing), but only grow the distance so the view never pumps. The user's
        // zoom is scaled by the same factor, keeping the HUD ratio intact.
        const refitCameraIfNeeded = () => {
          const target = fitCameraDistance()
          const prev = cam.defaultDist > 0 ? cam.defaultDist : target
          if (!(target > prev + 0.5)) return false
          const k = target / prev
          cam.defaultDist = target
          cam.dist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, cam.dist * k))
          cam.targetDist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, cam.targetDist * k))
          starStore.setZoomPercent(starZoomPercent(cam.defaultDist, cam.dist))
          return true
        }
        const resize = () => {
          const oldWidth = width
          const oldHeight = height
          const rect = canvas.getBoundingClientRect()
          // m8-P5: full-viewport canvas. Width/height follow the real viewport; dpr is capped at 2.
          width = Math.max(1, Number(rect.width) || 0)
          height = Math.max(1, Number(rect.height) || 0)
          dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1)
          canvas.width = Math.round(width * dpr)
          canvas.height = Math.round(height * dpr)
          if (typeof ctx.setTransform === 'function') ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
          starStore.setViewport(width, height)
          const resized = oldWidth > 0 && oldHeight > 0 && (Math.abs(width - oldWidth) > 1 || Math.abs(height - oldHeight) > 1)
          if (resized) {
            // 用户未手动缩放时按新视口重新 fit；否则按比例保持视线。
            if (!starStore.state.userZoom) fitCamera(true)
            else {
              const ratio = Math.min(width / oldWidth, height / oldHeight)
              if (Number.isFinite(ratio) && ratio > 0) {
                cam.dist = Math.min(STAR_ZOOM_MAX, Math.max(STAR_ZOOM_MIN, cam.dist / ratio))
                cam.targetDist = Math.min(STAR_ZOOM_MAX, Math.max(STAR_ZOOM_MIN, cam.targetDist / ratio))
                cam.defaultDist = Math.min(STAR_ZOOM_MAX, Math.max(STAR_ZOOM_MIN, cam.defaultDist / ratio))
                cam.panX *= ratio
                cam.panY *= ratio
              }
            }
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
        const nowFn = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())
        const pickAt = (clientX, clientY) => {
          const rect = canvas.getBoundingClientRect()
          const x = clientX - rect.left
          const y = clientY - rect.top
          const aggregateHits = store.aggregateHits || []
          for (const hit of aggregateHits) { if (Math.hypot(hit.x - x, hit.y - y) <= hit.r + 6) return { kind: 'aggregate', hit } }
          const cell = 32
          const grid = new Map()
          for (const [, entry] of store.nodes) {
            if (!entry.visible || entry.aggregated || entry.alpha < 0.15 || (entry.revealAlpha === undefined ? 1 : entry.revealAlpha) < 0.15) continue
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
                if (distance < Math.max(bestDistance, entry.r + 6) && distance < bestDistance + entry.r) { best = entry; bestDistance = distance }
              }
            }
          }
          if (best === null) return null
          if (best.node.kind === 'family') return { kind: 'theme', key: themeKeyForFamily(best.node.id), entry: best }
          if (best.node.kind === 'root') return { kind: 'root', entry: best }
          return { kind: 'node', id: best.node.nodeId, entry: best }
        }
        const focusNodeById = (dtoId) => {
          const entry = store.nodes.get('atom:' + dtoId)
          if (!entry) return
          const targetDist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, (cam.defaultDist || 1420) * 0.55))
          const wx = entry.x; const wy = entry.y; const wz = entry.z
          const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch)
          const x1 = wx * cy - wz * sy; const z1 = wx * sy + wz * cy; const y1 = wy * cp - z1 * sp; const z2 = wy * sp + z1 * cp
          const f = FOCAL / Math.max(180, targetDist + z2)
          cam.panTargetX = x1 * f; cam.panTargetY = y1 * f
          cam.zoomAnchor = null; cam.targetDist = targetDist; starStore.state.userZoom = true
        }
        const focusAggregateHit = (hit) => {
          if (!hit) return
          const targetDist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, (cam.defaultDist || 1420) * 0.6))
          const k = cam.dist / targetDist
          cam.panTargetX = (hit.x - width / 2 + cam.panX) * k
          cam.panTargetY = (hit.y - height / 2 + cam.panY) * k
          cam.zoomAnchor = null; cam.targetDist = targetDist; starStore.state.userZoom = true
        }
        const handleDoubleClick = (hit) => {
          if (hit === null) { starStore.resetView(); return }
          if (hit.kind === 'node') { starStore.selectStar(hit.id); starStore.requestFocus(hit.id); return }
          if (hit.kind === 'theme') { starStore.selectTheme(hit.key); return }
          if (hit.kind === 'aggregate') { starStore.expandAggregate(hit.hit.unit.id); focusAggregateHit(hit.hit); return }
        }
        const onPointerDown = (event) => {
          const rotate = isStarRotatePointer(event)
          if (event.button !== undefined && event.button !== 0 && !rotate) return
          lastInteraction = nowFn()
          store.autoPauseUntil = 0
          cam.velYaw = 0
          cam.velPitch = 0
          cam.zoomAnchor = null; cam.panTargetX = null; cam.panTargetY = null
          store.dragging = {
            x: event.clientX, y: event.clientY,
            panX: cam.panX, panY: cam.panY,
            yaw: cam.yaw, pitch: cam.pitch,
            mode: rotate ? 'rotate' : 'pan',
            moved: false,
            pointerId: event.pointerId,
          }
          store.dragMoved = false
          if (canvas.style) canvas.style.cursor = 'grabbing'
          try { if (canvas.setPointerCapture && event.pointerId !== undefined) canvas.setPointerCapture(event.pointerId) } catch (error) {}
        }
        const onPointerMove = (event) => {
          lastInteraction = nowFn()
          if (store.dragging) {
            const dx = event.clientX - store.dragging.x
            const dy = event.clientY - store.dragging.y
            if (Math.hypot(dx, dy) > STAR_DRAG_THRESHOLD) { store.dragMoved = true; store.dragging.moved = true }
            if (store.dragMoved) {
              // S3: left-drag pans the camera on both axes; right-drag (or macOS Control+click) is the only rotation gesture.
              if (store.dragging.mode === 'rotate') {
                cam.yaw = store.dragging.yaw + dx * 0.006
                cam.pitch = Math.max(-1.35, Math.min(1.35, store.dragging.pitch + dy * 0.006))
              } else {
                cam.panX = store.dragging.panX - dx
                cam.panY = store.dragging.panY - dy
              }
              store.hovered = null
              starStore.setHover(null)
              return
            }
            return
          }
          if (event.target !== canvas) { store.hovered = null; return }
          const hit = pickAt(event.clientX, event.clientY)
          store.hovered = hit === null ? null : hit.kind === 'node' ? ('atom:' + hit.id) : hit.kind === 'root' ? 'root' : hit.entry.node.id
          if (canvas.style) canvas.style.cursor = hit === null ? 'grab' : 'pointer'
        }
        const onPointerLeave = () => {
          store.hovered = null
          starStore.setHover(null)
          if (canvas.style) canvas.style.cursor = 'grab'
        }
        const onContextMenu = (event) => { if (typeof event.preventDefault === 'function') event.preventDefault() }
        const onPointerUp = (event) => {
          if (canvas.style) canvas.style.cursor = 'grab'
          try { if (canvas.releasePointerCapture && event.pointerId !== undefined) canvas.releasePointerCapture(event.pointerId) } catch (error) {}
          const drag = store.dragging
          store.dragging = null
          if (drag && (drag.moved || drag.mode === 'rotate')) {
            if (drag.moved) store.autoPauseUntil = nowFn() + 1200
            store.lastClick = null
            return
          }
          const hit = pickAt(event.clientX, event.clientY)
          const clickId = hit === null ? 'empty' : hit.kind === 'node' ? 'node:' + hit.id : hit.kind === 'theme' ? 'theme:' + hit.key : hit.kind === 'aggregate' ? 'agg:' + hit.hit.unit.id : 'root'
          const at = nowFn()
          const prev = store.lastClick
          const isDouble = !!(prev && prev.id === clickId && at - prev.at <= STAR_DOUBLE_CLICK_MS && at >= prev.at)
          store.lastClick = { id: clickId, at }
          if (isDouble) { store.lastClick = null; handleDoubleClick(hit); return }
          if (hit === null) starStore.selectStar(null)
          else if (hit.kind === 'node') starStore.selectStar(hit.id)
          else if (hit.kind === 'theme') starStore.selectTheme(hit.key)
          else if (hit.kind === 'aggregate') starStore.selectAggregate(hit.hit.unit.id)
          store.autoPauseUntil = nowFn() + 1200
        }
        const onWheel = (event) => {
          lastInteraction = nowFn()
          if (typeof event.preventDefault === 'function') event.preventDefault()
          const delta = normalizeStarWheelDelta(event)
          cam.panTargetX = null; cam.panTargetY = null
          const rect = canvas.getBoundingClientRect()
          const px = Number.isFinite(Number(event.clientX)) ? Number(event.clientX) : rect.left + width / 2
          const py = Number.isFinite(Number(event.clientY)) ? Number(event.clientY) : rect.top + height / 2
          // 以指针位置为缩放锚点（阻尼过程中每帧按当前 dist 变化逐步解算 pan），目标距离累乘并夹在上下限。
          cam.zoomAnchor = { dx: px - rect.left - width / 2, dy: py - rect.top - height / 2 }
          cam.targetDist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, cam.targetDist * starWheelFactor(delta)))
          starStore.state.userZoom = true
        }
        const readSkin = () => starStore.state.skin || resolveStarSkin({ hostPolarity: 'dark', overrides: null, legacyGlow: false })
        let lastSkin = null
        const refreshPalette = () => { palette = starDeepSkyPalette(readSkin()); palette.key = 'codex'; palette.nodeLight = lightenColor(palette.node, 0.48) }
        resize()
        sync(viewData)
        cam.yaw = -0.42; cam.pitch = 0.26; cam.panX = 0; cam.panY = 0; cam.velYaw = 0; cam.velPitch = 0; cam.panTargetX = null; cam.panTargetY = null; cam.zoomAnchor = null
        refreshVisibility()
        fitCamera(true)
        refreshPalette()
        lastSkin = readSkin()
        const onResize = () => { resize(); if (!starStore.state.userZoom) fitCamera(true) }
        const onFullscreen = () => { if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { resize() }) }
        try { if (typeof ResizeObserver === 'function') { resizeObserver = new ResizeObserver(() => { resize(); if (!starStore.state.userZoom) fitCamera(true) }); resizeObserver.observe(canvas.parentElement || canvas) } } catch (error) { resizeObserver = null }
        window.addEventListener('resize', onResize)
        window.addEventListener('orientationchange', onResize)
        document.addEventListener('fullscreenchange', onFullscreen)
        window.addEventListener('pointermove', onPointerMove)
        window.addEventListener('pointerup', onPointerUp)
        canvas.addEventListener('pointerdown', onPointerDown)
        canvas.addEventListener('pointerleave', onPointerLeave)
        canvas.addEventListener('contextmenu', onContextMenu)
        canvas.addEventListener('wheel', onWheel, { passive: false })
        if (canvas.style) canvas.style.cursor = 'grab'
        let pinchDistance = 0
        const touchSpan = (event) => Math.hypot(event.touches[0].clientX - event.touches[1].clientX, event.touches[0].clientY - event.touches[1].clientY)
        const onTouchStart = (event) => {
          if (event.touches.length !== 2) return
          pinchDistance = touchSpan(event)
          store.dragging = null
          if (typeof event.preventDefault === 'function') event.preventDefault()
        }
        const onTouchMove = (event) => {
          if (event.touches.length !== 2 || pinchDistance <= 0) return
          lastInteraction = nowFn()
          const next = touchSpan(event)
          if (next > 0) { cam.zoomAnchor = { dx: 0, dy: 0 }; cam.targetDist = Math.max(STAR_ZOOM_MIN, Math.min(STAR_ZOOM_MAX, cam.targetDist * (pinchDistance / next))); starStore.state.userZoom = true }
          pinchDistance = next
          if (typeof event.preventDefault === 'function') event.preventDefault()
        }
        const onTouchEnd = () => { pinchDistance = 0 }
        canvas.addEventListener('touchstart', onTouchStart, { passive: false })
        canvas.addEventListener('touchmove', onTouchMove, { passive: false })
        canvas.addEventListener('touchend', onTouchEnd)
        canvas.addEventListener('touchcancel', onTouchEnd)
        const revealPlan = planStarReveal(currentData)
        const revealState = { mode: starStore.state.reveal === 'skipped' ? 'skipped' : 'running', revealed: new Map(), cursor: 0, batch: STAR_REVEAL_INITIAL_BATCH, lastMs: null, slowFrames: 0, startedAt: null, allRevealedAt: null, reported: null }
        if (revealState.mode === 'skipped') for (const item of revealPlan) revealState.revealed.set(item.id, -Infinity)
        const revealAlphaOf = (id, nowMs) => {
          if (revealState.mode === 'skipped' || revealState.mode === 'degraded' || revealState.mode === 'done') return 1
          const at = revealState.revealed.get(id)
          if (at === undefined) return 0
          if (at === -Infinity) return 1
          return Math.max(0, Math.min(1, (nowMs - at) / STAR_REVEAL_RAMP_MS))
        }
        const advanceReveal = (nowMs) => {
          if (revealState.startedAt === null) revealState.startedAt = nowMs
          if (revealState.mode === 'running') {
            if (revealState.lastMs !== null) revealState.batch = nextRevealBatch(revealState.lastMs, revealState.batch)
            let added = 0
            while (revealState.cursor < revealPlan.length && added < revealState.batch) { const item = revealPlan[revealState.cursor]; revealState.revealed.set(item.id, nowMs); revealState.cursor += 1; added += 1 }
            if (revealState.lastMs !== null && revealState.lastMs > 32) revealState.slowFrames += 1; else revealState.slowFrames = 0
            if (revealState.cursor >= revealPlan.length) { if (revealState.allRevealedAt === null) revealState.allRevealedAt = nowMs; if (nowMs - revealState.allRevealedAt >= STAR_REVEAL_RAMP_MS) { revealState.mode = 'done'; starStore.setReveal('done') } }
            else if (shouldDegradeStarReveal({ slowFrames: revealState.slowFrames, elapsedMs: nowMs - revealState.startedAt })) { revealState.mode = 'degraded'; starStore.setReveal('degraded') }
            starStore.publishRevealStats({ mode: revealState.mode, revealed: revealState.cursor, total: revealPlan.length })
          } else if (revealState.reported !== revealState.mode) { revealState.reported = revealState.mode; if (revealState.mode === 'skipped') starStore.publishRevealStats({ mode: 'skipped', revealed: revealPlan.length, total: revealPlan.length }) }
        }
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
          const dt = Math.min(0.05, (now - last) / 1000)
          last = now
          store.t += dt
          store.pulse += dt * 1.4
          const skinNow = readSkin()
          if (skinNow !== lastSkin) { lastSkin = skinNow; refreshPalette() }
          starStepCamera(dt)
          advanceReveal(now)
          refreshVisibility()
          store.selected = starStore.state.selectedId !== null && starStore.state.selectedId !== undefined ? ('atom:' + starStore.state.selectedId) : null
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
          // S2 (decision ③): auto-spin and right-drag change the camera angle — keep the framing fitted to it.
          refitCameraIfNeeded()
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
          // m8-P5: deep-space sky stops come from the resolved star skin (dark only; light stays deferred).
          try {
            const sky = skinNow.sky
            let skyFill = sky.bottom
            if (typeof ctx.createRadialGradient === 'function') {
              const skyGradient = ctx.createRadialGradient(width / 2, height * 0.44, 0, width / 2, height * 0.44, width * 0.72)
              skyGradient.addColorStop(0, sky.top); skyGradient.addColorStop(0.52, sky.mid); skyGradient.addColorStop(1, sky.bottom)
              skyFill = skyGradient
            }
            if (typeof ctx.fillRect === 'function') { ctx.save(); ctx.globalAlpha = 1; ctx.fillStyle = skyFill; ctx.fillRect(0, 0, width, height); ctx.restore() }
          } catch (error) { /* sky paint must never break the frame */ }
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
          // m8-P5: reveal alpha, orbit single-theme expansion and LOD plan computed after projection (before drawing).
          const hoveredEntry = store.hovered ? store.nodes.get(store.hovered) : null
          const hoveredDtoId = hoveredEntry && hoveredEntry.node && hoveredEntry.node.nodeId ? hoveredEntry.node.nodeId : null
          for (const entry of store.nodes.values()) {
            const node = entry.node
            const rid = node.kind === 'root' ? 'root' : node.kind === 'family' ? 'theme:' + familyKeyOf(node.id) : String(node.nodeId)
            entry.revealAlpha = revealAlphaOf(rid, now)
            entry.aggregated = false
          }
          const visibleUnits = []
          for (const [, entry] of store.nodes) {
            const node = entry.node
            if (node.kind !== 'experience' || !entry.visible) continue
            visibleUnits.push({ id: String(node.nodeId), themeId: node.themeId !== undefined ? node.themeId : node.theme, layer: starLayerOf({ typeId: node.typeId }), state: node.state, typeId: node.typeId, x: entry.screenX, y: entry.screenY })
          }
          const lodEnabled = flags.lod && revealState.mode !== 'running'
          const lodPlan = planStarLod(currentData, visibleUnits, { dist: cam.dist, fitDist: cam.defaultDist || 1 }, { width, height }, { enabled: lodEnabled, forcedIds: [starStore.state.selectedId, hoveredDtoId].filter(Boolean), expandedAggregates: starStore.state.expandedAggregates, gridSize: STAR_LOD_GRID })
          starStore.lodSnapshot = lodPlan
          const entryById = new Map()
          for (const [, entry] of store.nodes) if (entry.node.kind === 'experience') entryById.set(String(entry.node.nodeId), entry)
          const aggregatedIds = new Set()
          for (const unit of lodPlan.aggregates) for (const memberId of unit.memberIds) aggregatedIds.add(memberId)
          for (const memberId of aggregatedIds) { const entry = entryById.get(memberId); if (entry) entry.aggregated = true }
          const aggregateHits = lodPlan.aggregates.map((unit) => {
            const members = unit.memberIds.map((memberId) => entryById.get(memberId)).filter(Boolean)
            if (!members.length) return null
            const x = members.reduce((sum, entry) => sum + entry.screenX, 0) / members.length
            const y = members.reduce((sum, entry) => sum + entry.screenY, 0) / members.length
            const r = Math.max(9, Math.min(28, 8 + Math.sqrt(unit.count) * 1.9))
            const alpha = Math.min(...members.map((entry) => entry.revealAlpha === undefined ? 1 : entry.revealAlpha))
            return { unit, x, y, r, alpha, themeId: unit.themeId, layer: unit.layer }
          }).filter(Boolean)
          store.aggregateHits = aggregateHits
          starStore.render.aggregateHits = aggregateHits
          if (starStore.state.focusSeq !== (store.lastFocusSeq || 0)) { store.lastFocusSeq = starStore.state.focusSeq; if (starStore.state.focusId) focusNodeById(starStore.state.focusId) }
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
          for (const [key, edgeState] of (flags.relations ? edgeList : [])) {
            edgeState.currentStrength += (edgeState.targetStrength - edgeState.currentStrength) * Math.min(1, dt * 3)
            const from = store.nodes.get(edgeState.edge.source)
            const to = store.nodes.get(edgeState.edge.target)
            if (!from || !to) continue
            const strength = edgeState.currentStrength
            if (strength < 0.02 && edgeState.targetStrength === 0) { store.edges.delete(key); continue }
            // m8-P5: edges only connect revealed, visible, non-aggregated endpoints.
            if (strength < 0.02 || from.alpha < 0.1 || to.alpha < 0.1 || (from.revealAlpha === undefined ? 1 : from.revealAlpha) < 0.02 || (to.revealAlpha === undefined ? 1 : to.revealAlpha) < 0.02 || from.aggregated || to.aggregated) continue
            const near = (from.screenF + to.screenF) * 0.5
            const bright = focusId !== null && (edgeState.edge.source === focusId || edgeState.edge.target === focusId)
            const relatedEdge = focusId === null || bright
            const isSuiteEdge = edgeState.edge.kind === 'suite'
            const isLabelEdge = edgeState.edge.kind === 'label'
            // 同标签关系是“弱连接”，但必须看得见：原先 0.025 + 0.32×strength ≈ 0.08 透明度，
            // 在深色背景上几乎等于没有线。这里单独给 label 边一个可见基线。
            if (isLabelEdge) {
              ctx.globalAlpha = Math.min(0.78, (0.16 + strength * 0.9) * near) * (relatedEdge ? 1 : (false ? 0.03 : 0.18)) * (bright ? 1.3 : 1)
            } else {
              ctx.globalAlpha = Math.min(1, (0.025 + strength * 0.32) * near * (bright ? 1.9 : 1)) * (relatedEdge ? 1 : (false ? 0.02 : 0.1))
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
          // 几何预算预计算：复用 store/entry 上的字段，不每帧新建对象；选中/悬停/根强制几何。
          const polyCandidates = store.polyCandidates || (store.polyCandidates = [])
          polyCandidates.length = 0
          for (const entry of store.nodes.values()) {
            const node = entry.node
            entry.framePoly = false
            if (entry.alpha <= 0.01) continue
            if (!entry.visible || entry.aggregated || (entry.revealAlpha === undefined ? 1 : entry.revealAlpha) <= 0.01) continue
            if (entry.screenX < -60 || entry.screenX > width + 60 || entry.screenY < -60 || entry.screenY > height + 60) continue
            if (!graphSolidForNode(node)) continue
            const screenRadius = Math.max(0.4, entry.r * entry.screenF * (0.85 + entry.currentWeight * 0.3))
            const selected = store.selected !== null && store.selected === node.id
            const hovered = store.hovered !== null && store.hovered === node.id
            const forced = selected || hovered || node.kind === 'root'
            if (!forced && screenRadius <= legacyPolyThreshold(node)) continue
            entry.polyPriority = selected ? 5 : hovered ? 4 : node.kind === 'root' ? 3 : (GRAPH_POLY_STATES.has(node.state) ? 2 : 1)
            entry.polyRadius = screenRadius
            polyCandidates.push(entry)
          }
          allocateLegacyPolyBudget(polyCandidates, GRAPH_POLY_BUDGET)
          for (const entry of ordered) {
            if (entry.alpha <= 0.01) { if (entry.targetAlpha === 0) store.nodes.delete(entry.node.id); continue }
            if (!entry.visible || entry.aggregated || (entry.revealAlpha === undefined ? 1 : entry.revealAlpha) <= 0.001) continue
            if (entry.screenX < -60 || entry.screenX > width + 60 || entry.screenY < -60 || entry.screenY > height + 60) continue
            const node = entry.node
            const isSelected = store.selected !== null && store.selected === node.id
            const glitchNode = glitch && (node.recent || isSelected)
            // 三类节点分开取色：原子=主色、主题=第二停靠点、技能=高亮色。
            // 这样主题渐变（多停靠点）才看得出来，不然图上一片单色。
            const color = node.kind === 'root' ? skinNow.sun.glow : (node.color || (node.kind === 'skill' ? (palette.highlight || palette.node) : node.kind === 'family' ? (palette.node2 || palette.node) : palette.node))
            const energy = node.kind === 'experience' && Number.isFinite(node.energy) ? node.energy : 1
            const related = focusId === null || neighbors.has(node.id)
            const screenRadius = Math.max(0.4, entry.r * entry.screenF * (0.85 + entry.currentWeight * 0.3))
            const baseAlpha = entry.alpha * (entry.revealAlpha === undefined ? 1 : entry.revealAlpha) * Math.min(1, 0.2 + entry.screenF * 0.85) * energy * (related ? 1 : (false && focusId !== null ? 0.06 : 0.3)) * (isSelected ? 1.2 : 1)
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
              const sun = node.kind === 'root' ? skinNow.sun : null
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
              // 正多面体：发光线框 + 半透明面；预算内按优先级分配，预算/半径不足退化平面级别标记。
              const solid = graphSolidForNode(node)
              const poly = entry.framePoly === true && Boolean(solid)
              if (poly) {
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
              drawGraphShape(ctx, screenRadius, node)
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
          // m8-P5 LOD aggregates: ring + real member count (counts are information and do not depend on the labels switch).
          if (lodEnabled && aggregateHits.length) {
            for (const hit of aggregateHits) {
              const alpha = hit.alpha === undefined ? 1 : hit.alpha
              if (alpha <= 0.01) continue
              ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, alpha)); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = palette.glow || palette.node; ctx.beginPath(); ctx.arc(hit.x, hit.y, hit.r * 2.4, 0, Math.PI * 2); ctx.fill(); ctx.restore()
              ctx.save(); ctx.globalAlpha = Math.min(1, 0.82 * alpha); ctx.strokeStyle = palette.highlight || palette.node; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.arc(hit.x, hit.y, hit.r, 0, Math.PI * 2); ctx.stroke(); ctx.restore()
              ctx.save(); ctx.globalAlpha = Math.min(1, 0.9 * alpha); ctx.fillStyle = palette.highlight || palette.node; ctx.beginPath(); ctx.arc(hit.x, hit.y, Math.max(2, hit.r * 0.36), 0, Math.PI * 2); ctx.fill(); ctx.restore()
              const labelText = String(hit.unit.count)
              const tw = typeof ctx.measureText === 'function' ? ctx.measureText(labelText).width : labelText.length * 6.5
              ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, alpha * 0.96))
              ctx.beginPath(); if (typeof ctx.roundRect === 'function') ctx.roundRect(hit.x - tw / 2 - 5, hit.y - hit.r - 22, tw + 10, 16, 5); else ctx.rect(hit.x - tw / 2 - 5, hit.y - hit.r - 22, tw + 10, 16)
              ctx.fillStyle = palette.dark ? 'rgba(10, 14, 24, .86)' : 'rgba(255, 255, 255, .94)'; ctx.fill()
              ctx.fillStyle = palette.dark ? '#f1f5f9' : '#0f172a'; ctx.font = '600 11px ui-sans-serif, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif'; ctx.textAlign = 'center'; ctx.fillText(labelText, hit.x, hit.y - hit.r - 10)
              ctx.restore()
            }
          }
          const tNodes = performance.now()
          // 节点名默认关闭；开关打开才走标签布局与 measureText。
          if (flags.labels) {
          ctx.font = '11px ui-sans-serif, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif'
          const candidates = []
          const seenLabels = new Set()
          const addLabel = (entry, priority) => {
            if (!entry || entry.alpha < 0.1 || seenLabels.has(entry.node.id) || !entry.visible || entry.aggregated || (entry.revealAlpha === undefined ? 1 : entry.revealAlpha) < 0.1) return
            seenLabels.add(entry.node.id)
            candidates.push({ entry, priority })
          }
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
          ctx.globalAlpha = 1; ctx.restore();
          const hov = store.hovered ? store.nodes.get(store.hovered) : null
          if (hov && hov.visible && !hov.aggregated && hov.node.kind === 'experience' && (hov.revealAlpha || 0) >= 0.15 && store.dragging === null) starStore.setHover({ id: hov.node.nodeId, x: hov.screenX, y: hov.screenY, r: Math.max(8, hov.r * hov.screenF * 2.2) })
          else starStore.setHover(null)
          const nextKeyboardOrder = []
          for (const unit of lodPlan.units) {
            if (unit.kind === 'aggregate') nextKeyboardOrder.push({ kind: 'aggregate', id: unit.id })
            else { const entry = entryById.get(unit.id); if (entry && entry.visible) nextKeyboardOrder.push({ kind: 'node', id: unit.id }) }
          }
          for (const entry of store.nodes.values()) if (entry.node.kind === 'family') nextKeyboardOrder.push({ kind: 'theme', id: 'theme:' + familyKeyOf(entry.node.id) })
          starStore.keyboardOrder = nextKeyboardOrder
          ctx.globalAlpha = 1
          ctx.shadowBlur = 0
          const tLabels = performance.now()
          const frameMs = tLabels - frameStart
          if (revealState.mode === 'running') revealState.lastMs = frameMs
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
          window.removeEventListener('orientationchange', onResize)
          document.removeEventListener('fullscreenchange', onFullscreen)
          window.removeEventListener('pointermove', onPointerMove)
          window.removeEventListener('pointerup', onPointerUp)
          if (resizeObserver !== null) { try { resizeObserver.disconnect() } catch (error) {} }
          if (visibilityObserver !== null) visibilityObserver.disconnect()
          canvas.removeEventListener('pointerdown', onPointerDown)
          canvas.removeEventListener('pointerleave', onPointerLeave)
          canvas.removeEventListener('contextmenu', onContextMenu)
          canvas.removeEventListener('wheel', onWheel)
          canvas.removeEventListener('touchstart', onTouchStart)
          canvas.removeEventListener('touchmove', onTouchMove)
          canvas.removeEventListener('touchend', onTouchEnd)
          canvas.removeEventListener('touchcancel', onTouchEnd)
          if (starStore.render) { starStore.render.aggregateHits = []; if (starStore.render.nodes === store.nodes) starStore.render.nodes = null }
        }
      }, [data, layout, flags.labels, flags.relations, flags.motion, flags.breathing, flags.stardust, flags.lod])
      const onCanvasKey = (event) => {
        if (!event || typeof event.key !== 'string') return;
        if (event.key === 'Escape') { if (event.preventDefault) event.preventDefault(); if (event.stopPropagation) event.stopPropagation(); starStore.requestClose(); return; }
        if (!starStore.state.open) return;
        const units = Array.isArray(starStore.keyboardOrder) ? starStore.keyboardOrder : [];
        if (event.key === '0') { if (event.preventDefault) event.preventDefault(); starStore.resetView(); return; }
        if (event.key === '+' || event.key === '=') { if (event.preventDefault) event.preventDefault(); starStore.zoomBy(0.92); return; }
        if (event.key === '-') { if (event.preventDefault) event.preventDefault(); starStore.zoomBy(1.08); return; }
        if (event.key === 'f' || event.key === 'F') { const selected = starStore.state.selectedId; if (selected) { if (event.preventDefault) event.preventDefault(); starStore.requestFocus(selected); } return; }
        if (event.key === 'Enter' || event.key === ' ') {
          if (event.preventDefault) event.preventDefault();
          const aggId = starStore.state.selectedAggregateId || (starStore.state.selectedAggregate ? starStore.state.selectedAggregate.id : null);
          if (aggId) { starStore.expandAggregate(aggId); return; }
          if (starStore.state.selectedId) { starStore.requestFocus(starStore.state.selectedId); return; }
          if (units.length) { const first = units[0]; if (first.kind === 'node') starStore.selectStar(first.id); else if (first.kind === 'aggregate') starStore.selectAggregate(first.id); else if (first.kind === 'theme') starStore.selectTheme(first.id.slice(6)); return; }
          const firstNode = nodes[0]; if (firstNode) starStore.selectStar(firstNode.id);
          return;
        }
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          if (event.preventDefault) event.preventDefault();
          if (!units.length) {
            if (!nodes.length) return;
            const at = nodes.findIndex((node) => node.id === starStore.state.selectedId);
            const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
            starStore.selectStar(nodes[(at + step + nodes.length) % nodes.length].id);
            return;
          }
          const selId = starStore.state.selectedId; const themeKey = starStore.state.selectedThemeId; const aggId = starStore.state.selectedAggregateId;
          const index = units.findIndex((unit) => (unit.kind === 'node' && selId && unit.id === selId) || (unit.kind === 'theme' && themeKey && unit.id === 'theme:' + themeKey) || (unit.kind === 'aggregate' && aggId && unit.id === aggId));
          const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
          const next = units[(index + step + units.length) % units.length];
          if (!next) return;
          if (next.kind === 'node') starStore.selectStar(next.id);
          else if (next.kind === 'aggregate') starStore.selectAggregate(next.id);
          else if (next.kind === 'theme') starStore.selectTheme(next.id.slice(6));
        }
      };
      const skinNow = st.skin || resolveStarSkin({ hostPolarity: 'dark', overrides: null, legacyGlow: false });
      const empty = payload.status === 'ready' && nodes.length === 0;
      const canvasStyle = { background: skinNow.sky.bottom, touchAction: 'none', userSelect: 'none', cursor: st.hover ? 'pointer' : 'grab' };
      return h('div', { 'data-engram-star-stage-inner': '' },
        h('div', { className: 'engram-star-canvas-wrap' },
          h('canvas', { ref: canvasRef, width: 960, height: 560, role: 'img', tabIndex: 0, 'data-engram-star-map': 'true', 'data-engram-star-layout-selected': layout, 'data-engram-star-projection': 'perspective-3d', 'data-engram-star-render-style': 'legacy-star-sea', 'data-engram-star-renderer': layout === 'orbit' ? 'legacy-v0.61.1-port' : 'star-sea-layers', style: canvasStyle, 'aria-label': tr('star.canvas', { nodes: nodes.length, themes: themes.length }), onKeyDown: onCanvasKey })),
        empty ? h(EmptyState, null, tr('star.empty')) : null);
    }

    function starHoverUi(st) {
      const hover = st.hover; if (!hover || !hover.id) return null;
      const view = st.payload.view; const data = view && view.data ? view.data : null;
      const hoverNodes = data && Array.isArray(data.nodes) ? data.nodes : [];
      const node = hoverNodes.find((item) => item.id === hover.id); if (!node) return null;
      const viewport = starViewportRect();
      const left = Math.max(8, Math.min(Math.max(8, viewport.width - 252), (Number(hover.x) || 0) + (Number(hover.r) || 0) + 12));
      const top = Math.max(8, Math.min(Math.max(8, viewport.height - 132), (Number(hover.y) || 0) - 14));
      return h('div', { className: 'engram-star-tooltip', 'data-engram-star-hover': node.id, 'aria-hidden': 'true', style: { left: left + 'px', top: top + 'px' } },
        h('div', { className: 'engram-star-tooltip-title' }, h(ShapeGlyph, { typeId: node.typeId, size: 16 }), h('span', null, node.title || node.id)),
        h('div', { className: 'engram-chip-row', style: { marginTop: '6px' } }, typeBadge(node.typeId, false), badge(node.state), badge(node.theme || tr('common.unknown'))));
    }

    function StarOverlayHud(st) {
      const payload = st.payload; const view = payload.view; const data = view && view.data ? view.data : null;
      const hudNodes = data && Array.isArray(data.nodes) ? data.nodes : [];
      const hudThemes = data && Array.isArray(data.themes) ? data.themes : [];
      const hudEdges = data && Array.isArray(data.edges) ? data.edges : [];
      const layout = st.layout; const flags = st.flags;
      const layoutButtons = h('div', { className: 'engram-segmented engram-star-hud-group', role: 'group', 'aria-label': tr('star.layout') }, ...['orbit', 'layers'].map((value) => h('button', { key: value, type: 'button', 'data-engram-star-layout': value, 'aria-pressed': layout === value ? 'true' : 'false', onClick: () => starStore.setLayout(value) }, tr(value === 'orbit' ? 'star.orbit' : 'star.layered'))));
      const zoomButtons = h('div', { className: 'engram-segmented engram-star-hud-group', role: 'group', 'aria-label': tr('star.zoom') },
        h('button', { type: 'button', 'data-engram-star-zoom': 'out', 'aria-label': tr('star.zoomOut'), title: tr('star.zoomOut'), onClick: () => starStore.zoomBy(1.08) }, uiIcon('minus', 14)),
        h('button', { type: 'button', 'data-engram-star-zoom': 'reset', 'aria-label': tr('star.resetView'), title: tr('star.resetView'), onClick: () => starStore.resetView() }, String(st.zoomPercent) + '%'),
        h('button', { type: 'button', 'data-engram-star-zoom': 'in', 'aria-label': tr('star.zoomIn'), title: tr('star.zoomIn'), onClick: () => starStore.zoomBy(0.92) }, uiIcon('plus', 14)));
      const flagDefs = [['labels', 'ui.star-map.labels'], ['layers', 'ui.star-map.layers'], ['relations', 'ui.star-map.relations'], ['motion', 'ui.star-map.motion'], ['breathing', 'ui.star-map.breathing'], ['stardust', 'ui.star-map.stardust']];
      const busyFlag = st.switchBusy ? flagDefs.find(([, id]) => id === st.switchBusy) : null;
      const switchReasonKind = st.switchError ? 'commandFailed' : st.switchBusy ? 'busy' : null;
      const flagButtons = h('div', { className: 'engram-toolbar engram-star-hud-group', role: 'group', 'aria-label': tr('star.flags'), 'aria-describedby': switchReasonKind ? 'engram-star-switch-reason' : undefined }, ...flagDefs.map(([key, id]) => h('button', { key: id, type: 'button', 'aria-pressed': flags[key] ? 'true' : 'false', 'aria-describedby': switchReasonKind ? 'engram-star-switch-reason' : undefined, 'data-engram-star-switch': id, disabled: Boolean(st.switchBusy), onClick: () => { if (st.switchBusy) return; starStore.toggleStarSwitch(id, !flags[key]); } }, tr('star.flag.' + key))));
      const switchReason = switchReasonKind ? h('div', { className: switchReasonKind === 'commandFailed' ? 'engram-star-switch-error' : 'engram-star-switch-reason', id: 'engram-star-switch-reason', role: switchReasonKind === 'commandFailed' ? 'alert' : 'status', 'aria-live': switchReasonKind === 'commandFailed' ? undefined : 'polite', 'data-engram-star-reason': switchReasonKind, ...(switchReasonKind === 'commandFailed' ? { 'data-engram-star-switch-error': '' } : {}) }, switchReasonKind === 'commandFailed' ? tr('command.failed', { error: String(st.switchError) }) : tr('star.switchBusy', { name: tr('star.flag.' + (busyFlag ? busyFlag[0] : 'labels')) })) : null;
      const themeColors = hudThemes.map((theme, i) => engramThemeColor(theme.id !== undefined ? theme.id : theme.theme !== undefined ? theme.theme : 'theme-' + i));
      const themeLegend = h('div', { className: 'engram-legend', 'data-engram-star-themes': '', style: { marginTop: 0 } }, hudThemes.map((theme, i) => h('span', { key: theme.id !== undefined ? theme.id : i }, h('span', { className: 'engram-swatch', style: { background: themeColors[i] } }), String(theme.label || theme.theme || tr('common.unknown')) + ' · ' + theme.count)));
      const presentTypes = ['memory.fact', 'experience.lesson', 'skill.entry', 'rule.directive'].filter((typeId) => hudNodes.some((node) => node.typeId === typeId));
      const typeLegend = presentTypes.length ? h('div', { className: 'engram-star-types', 'data-engram-star-types': '' }, h('span', { className: 'engram-caption' }, tr('star.types')), ...presentTypes.map((typeId) => h('span', { key: typeId, className: 'engram-type-legend' }, h(ShapeGlyph, { typeId, size: 16 }), h('span', null, typeText(typeId))))) : null;
      let notice = null;
      if (payload.status === 'loading') notice = h('div', { className: 'engram-star-notice', role: 'status', 'data-engram-star-loading': '' }, tr('star.loading'));
      else if (payload.status === 'error') notice = h('div', { className: 'engram-star-notice', role: 'alert', 'data-engram-star-error': '' }, h('span', null, tr('star.error', { error: String(payload.error || '') })), h('button', { type: 'button', 'data-engram-star-retry': '', onClick: () => starStore.loadStarView() }, tr('ui.retry')));
      else if (payload.status === 'disabled') notice = h('div', { className: 'engram-star-notice', role: 'status', 'data-engram-star-disabled': '' }, h('span', null, tr('star.disabled', { reason: String(payload.reason || '') })), h('button', { type: 'button', 'data-engram-star-open-controls': '', onClick: () => { const action = starStore.app ? starStore.app.openControlSwitch : null; starStore.finishClose(); if (typeof action === 'function') action('ui.star-map'); } }, tr('wb.disabled.gotoControls')));
      const selected = st.selectedId ? hudNodes.find((node) => node.id === st.selectedId) || null : null;
      let detail = null;
      if (selected) {
        detail = h('div', { className: 'engram-detail engram-star-detail', 'data-engram-star-detail': selected.id, style: { margin: 0 } },
          h('div', { className: 'engram-overline' }, tr('star.selected')),
          h('div', { className: 'engram-star-detail-title' }, h(ShapeGlyph, { typeId: selected.typeId, size: 16 }), h('span', null, selected.title || selected.id)),
          h('div', { className: 'engram-chip-row', style: { marginTop: 0 } }, typeBadge(selected.typeId, true), badge(selected.state), badge(selected.theme || tr('common.unknown'))),
          h('div', { className: 'engram-muted', style: { marginTop: '9px' } }, tr('trace.revision', { revision: selected.revision }) + ' · ' + tr('ui.updated', { time: formatTime(selected.updatedAt) })),
          h('div', { className: 'engram-code', style: { marginTop: '5px' } }, selected.id),
          h('div', { className: 'engram-star-detail-actions' },
            h('button', { type: 'button', 'data-engram-star-detail-focus': selected.id, onClick: () => starStore.requestFocus(selected.id) }, tr('star.focus')),
            h('button', { type: 'button', 'data-engram-star-detail-close': '', onClick: () => starStore.selectStar(null) }, tr('star.deselect'))));
      } else {
        const themeKey = st.selectedThemeId;
        const themeIdx = themeKey ? hudThemes.findIndex((theme, i) => starThemeKey(theme, i) === themeKey) : -1;
        const theme = themeIdx >= 0 ? hudThemes[themeIdx] : null;
        const agg = st.selectedAggregate || (st.selectedAggregateId && starStore.lodSnapshot ? (starStore.lodSnapshot.units || []).find((unit) => unit.id === st.selectedAggregateId) || null : null);
        if (theme) detail = h('div', { className: 'engram-detail engram-star-detail', 'data-engram-star-detail': 'theme:' + themeKey, style: { margin: 0 } }, h('div', { className: 'engram-overline' }, tr('star.legend')), h('div', { className: 'engram-star-detail-title' }, h('span', null, String(theme.label || theme.theme || tr('common.unknown')))), h('div', { className: 'engram-chip-row', style: { marginTop: 0 } }, badge(String(theme.count) + ' ' + tr('stat.nodes'))), h('div', { className: 'engram-muted' }, tr('star.themeSummary', { label: String(theme.label || theme.theme || ''), count: theme.count })));
        else if (agg) detail = h('div', { className: 'engram-detail engram-star-detail', 'data-engram-star-detail': agg.id, style: { margin: 0 } }, h('div', { className: 'engram-overline' }, tr('star.selected')), h('div', { className: 'engram-star-detail-title' }, h('span', null, tr('star.aggregate', { count: agg.count }))), h('div', { className: 'engram-muted' }, String(agg.themeId || '') + ' · ' + String(agg.layer)));
        else detail = h('div', { className: 'engram-detail engram-star-detail', 'data-engram-star-detail': '', style: { margin: 0 } }, h('p', { className: 'engram-detail-empty', style: { margin: 0 } }, tr('star.selectHint')));
      }
      return h('div', { className: 'engram-star-hud', 'data-engram-star-hud': '' },
        h('div', { className: 'engram-star-hud-row engram-star-hud-top' },
          h('div', { className: 'engram-star-hud-panel' },
            h('div', { className: 'engram-star-hud-head' }, h('strong', { className: 'engram-star-hud-title' }, tr('workbench.star-map')), h('span', { className: 'engram-caption', 'data-engram-star-counts': '' }, tr('stat.nodes') + ' ' + hudNodes.length + ' · ' + tr('stat.themes') + ' ' + hudThemes.length + ' · ' + tr('stat.relations') + ' ' + hudEdges.length)),
            h('div', { className: 'engram-star-hud-controls' }, layoutButtons, zoomButtons, h('button', { type: 'button', className: 'engram-star-dismiss', 'data-engram-star-dismiss': '', 'aria-label': tr('star.close'), title: tr('star.close'), onClick: () => starStore.requestClose() }, uiIcon('chevron-left', 14), h('span', null, tr('star.close')))),
            flagButtons,
            switchReason),
          null),
        h('div', { className: 'engram-star-hud-center' }, notice),
        h('div', { className: 'engram-star-hud-row engram-star-hud-bottom' },
          h('div', { className: 'engram-star-hud-panel engram-star-legend-panel' }, themeLegend, typeLegend, h('p', { className: 'engram-star-hint' }, tr('star.interactionHint'))),
          h('div', { className: 'engram-star-hud-panel engram-star-detail-panel' }, detail)));
    }

    function EngramStarOverlay() {
      useStarStoreTick();
      const useRef = React.useRef || ((value) => ({ current: value }));
      const useEffect = React.useEffect || function () {};
      const overlayRef = useRef(null);
      const stageRef = useRef(null);
      const animRef = useRef({ progress: 0, opening: true });
      const st = starStore.state;
      // m8-P5 spread/closing animation: entry geometry -> full frame (240ms) and back (180ms); rAF is cancelled on cleanup or phase change.
      useEffect(() => {
        if (!st.open) return undefined;
        const phase = st.phase;
        if ((phase === 'opening' || phase === 'closing') && st.motion !== 'animated') { if (phase === 'opening') starStore.finishOpen(); else starStore.finishClose(); return undefined; }
        if (phase !== 'opening' && phase !== 'closing') return undefined;
        if (typeof requestAnimationFrame !== 'function') { if (phase === 'opening') starStore.finishOpen(); else starStore.finishClose(); return undefined; }
        const overlayRect = starRectOf(overlayRef.current, starViewportRect());
        const start = starSpreadStart(st.entryRect, overlayRect);
        const opening = phase === 'opening';
        animRef.current = { progress: opening ? 0 : 1, opening };
        const duration = opening ? STAR_OPEN_MS : STAR_CLOSE_MS;
        const begin = (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
        let rafId = null; let cancelled = false;
        const apply = (progress) => {
          const amount = opening ? progress : 1 - progress;
          animRef.current.progress = amount;
          const drawn = starSpreadTransform(start, amount);
          const stage = stageRef.current;
          if (stage && stage.style) { stage.style.transform = 'translate(' + drawn.tx + 'px, ' + drawn.ty + 'px)'; stage.style.opacity = String(drawn.opacity); }
        };
        const step = (now) => {
          if (cancelled) return;
          const stamp = Number.isFinite(Number(now)) ? Number(now) : begin;
          const elapsed = Math.max(0, stamp - begin);
          const t = Math.min(1, elapsed / duration);
          const eased = opening ? (1 - Math.pow(1 - t, 3)) : (t * t);
          apply(eased);
          if (t >= 1) { if (opening) starStore.finishOpen(); else starStore.finishClose(); return; }
          rafId = requestAnimationFrame(step);
        };
        apply(opening ? 0 : 1);
        rafId = requestAnimationFrame(step);
        return () => { cancelled = true; if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId); };
      }, [st.phase, st.open, st.motion]);
      useEffect(() => {
        if (!st.open) return undefined;
        const node = overlayRef.current;
        if (node && typeof node.focus === 'function') { try { node.focus(); } catch (error) { /* focus is best-effort */ } }
        return undefined;
      }, [st.open]);
      useEffect(() => {
        if (!st.open) return undefined;
        const surface = overlayRef.current;
        starConsoleSurface = surface;
        const sync = () => { if (overlayRef.current) starConsoleSurface = overlayRef.current; };
        let observer = null;
        try { if (typeof ResizeObserver === 'function' && surface) { observer = new ResizeObserver(sync); observer.observe(surface); } } catch { observer = null; }
        return () => { if (observer) { try { observer.disconnect(); } catch { /* already disconnected */ } } if (starConsoleSurface === surface) starConsoleSurface = null; };
      }, [st.open]);
      if (!st.open) return null;
      const skin = st.skin || resolveStarSkin({ hostPolarity: 'dark', overrides: null, legacyGlow: false });
      const overlayRect = starRectOf(overlayRef.current, starViewportRect());
      const entryRect = st.entryRect || { left: 0, top: 0, width: 36, height: 36 };
      const spreadStart = starSpreadStart(entryRect, overlayRect);
      const amount = st.phase === 'open' ? 1 : (animRef.current ? Number(animRef.current.progress) : (st.phase === 'opening' ? 0 : 1));
      const spread = starSpreadTransform(spreadStart, Number.isFinite(amount) ? amount : 1);
      const stageStyle = { transform: 'translate(' + spread.tx + 'px, ' + spread.ty + 'px)', opacity: String(spread.opacity) };
      const onOverlayKeyDown = (event) => {
        if (!event || typeof event.key !== 'string') return;
        if (event.key === 'Escape') { if (event.preventDefault) event.preventDefault(); if (event.stopPropagation) event.stopPropagation(); starStore.requestClose(); return; }
        if (event.key !== 'Tab') return;
        const root = overlayRef.current;
        const list = root && typeof root.querySelectorAll === 'function' ? Array.from(root.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter((el) => el && !el.getAttribute('aria-hidden')) : [];
        if (!list.length) { if (event.preventDefault) event.preventDefault(); return; }
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        const index = list.indexOf(active);
        if (event.shiftKey) { if (index <= 0) { if (event.preventDefault) event.preventDefault(); if (typeof list[list.length - 1].focus === 'function') list[list.length - 1].focus(); } }
        else if (index === -1 || index === list.length - 1) { if (event.preventDefault) event.preventDefault(); if (typeof list[0].focus === 'function') list[0].focus(); }
      };
      return h('div', { className: 'engram-star-overlay', id: 'engram-star-overlay', 'data-engram-star-overlay': '', 'data-engram-client': 'star', role: 'dialog', 'aria-modal': 'true', 'aria-label': tr('star.overlay.label'), 'data-engram-star-phase': st.phase, 'data-engram-star-motion': st.motion, 'data-engram-star-reveal': st.reveal, tabIndex: -1, ref: overlayRef, onKeyDown: onOverlayKeyDown, style: { position: 'absolute', inset: 0, overflow: 'hidden', background: skin.sky.bottom } },
        h('style', { key: 'engram-star-tokens' }, THEME_CSS + '\n' + WORKBENCH_CSS + '\n' + STAR_CSS),
        h('div', { className: 'engram-star-stage', ref: stageRef, 'data-engram-star-stage': '', style: stageStyle }, h(StarMapPanel, {})),
        StarOverlayHud(st),
        starHoverUi(st));
    }

    function KnowledgeTreePanel({ data }) {
      const useState = React.useState || ((v) => [v, function () {}]);
      const useEffect = React.useEffect || function () {};
      const queryState = useState(''); const query = queryState[0]; const setQuery = queryState[1];
      const typeState = useState('all'); const typeFilter = typeState[0]; const setTypeFilter = typeState[1];
      const themeState = useState(null); const openTheme = themeState[0]; const setOpenTheme = themeState[1];
      const chosenState = useState(null); const chosenId = chosenState[0]; const setChosenId = chosenState[1];
      const detailState = useState({ status: 'idle', id: null, detail: null, error: null, stamp: null }); const detail = detailState[0]; const setDetail = detailState[1];
      const reloadState = useState(0); const reloadTick = reloadState[0]; const setReloadTick = reloadState[1];
      const themes = Array.isArray(data.themes) ? data.themes : [];
      const edges = Array.isArray(data.edges) ? data.edges : [];
      const stamp = data.generatedAt || '';
      const totalThemes = typeof data.totalThemes === 'number' ? data.totalThemes : themes.length;
      const totalNodes = typeof data.totalNodes === 'number' ? data.totalNodes : themes.reduce((sum, theme) => sum + (Number(theme.count) || 0), 0);
      const totalEdges = typeof data.totalEdges === 'number' ? data.totalEdges : edges.length;
      const themeKeyOf = (theme) => theme.themeId || ('name:' + String(theme.theme || theme.label || ''));
      const nodeIndex = new Map();
      for (const theme of themes) for (const child of (Array.isArray(theme.children) ? theme.children : [])) for (const node of (Array.isArray(child.nodes) ? child.nodes : [])) nodeIndex.set(node.id, { node, theme, themeId: themeKeyOf(theme), typeId: child.typeId, shape: child.shape });
      const typeIds = ['memory.fact', 'experience.lesson', 'skill.entry', 'rule.directive'];
      const typeCounts = {}; for (const node of nodeIndex.values()) typeCounts[node.typeId] = (typeCounts[node.typeId] || 0) + 1;
      const needle = query.trim().toLowerCase();
      const searching = needle.length > 0 || typeFilter !== 'all';
      const nodeMatches = (node, theme, child) => {
        if (typeFilter !== 'all' && child.typeId !== typeFilter) return false;
        if (!needle) return true;
        return [node.title, node.id, theme.label, theme.theme, child.label, typeText(child.typeId), child.typeId].some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
      };
      const visibleThemes = themes.map((theme) => {
        let children = (Array.isArray(theme.children) ? theme.children : []).map((child) => {
          const list = Array.isArray(child.nodes) ? child.nodes : [];
          return { ...child, count: list.length, nodes: needle.length > 0 || typeFilter !== 'all' ? list.filter((node) => nodeMatches(node, theme, child)) : list };
        }).filter((child) => child.nodes.length > 0);
        children.sort((a, b) => { const ai = typeIds.indexOf(a.typeId); const bi = typeIds.indexOf(b.typeId); return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || String(a.typeId).localeCompare(String(b.typeId)); });
        return { ...theme, children, count: children.reduce((sum, child) => sum + child.nodes.length, 0) };
      }).filter((theme) => theme.children.length > 0);
      const visibleNodes = []; for (const theme of visibleThemes) for (const child of theme.children) for (const node of child.nodes) visibleNodes.push(node.id);
      const firstVisibleId = visibleNodes.length ? visibleNodes[0] : null;
      const selectedId = chosenId && nodeIndex.has(chosenId) && (!searching || visibleNodes.includes(chosenId)) ? chosenId : firstVisibleId;
      const missingId = chosenId && !nodeIndex.has(chosenId) ? chosenId : null;
      const defaultThemeKey = themeKeyOf((themes.find((theme) => (Array.isArray(theme.children) ? theme.children : []).some((child) => (Array.isArray(child.nodes) ? child.nodes : []).length > 0)) || themes[0]) || {});
      const activeThemeKey = openTheme === '' ? null : (openTheme || defaultThemeKey);
      const toggleTheme = (key) => { if (searching) return; setOpenTheme(activeThemeKey === key ? '' : key); };
      const chooseNode = (id) => { const hit = nodeIndex.get(id); if (hit) setOpenTheme(hit.themeId); setChosenId(id); if (searching && !visibleNodes.includes(id)) { setQuery(''); setTypeFilter('all'); } };
      const clearFilters = () => { setQuery(''); setTypeFilter('all'); };
      useEffect(function () {
        let cancelled = false;
        if (!selectedId) { setDetail({ status: 'idle', id: null, detail: null, error: null, stamp }); return undefined; }
        setDetail({ status: 'loading', id: selectedId, detail: null, error: null, stamp });
        fetch('engram-api/view?name=knowledge-tree&nodeId=' + encodeURIComponent(selectedId), { credentials: 'same-origin', headers: { accept: 'application/json' } })
          .then(async (response) => { const body = await response.json().catch(() => null); if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status)); return body.view; })
          .then((view) => { if (cancelled) return; if (!view || view.enabled === false || !view.data || !view.data.detail) throw new Error('KNOWLEDGE_DETAIL_UNAVAILABLE'); setDetail({ status: 'ready', id: selectedId, detail: view.data.detail, error: null, stamp }); })
          .catch((error) => { if (!cancelled) setDetail({ status: 'error', id: selectedId, detail: null, error: String(error && error.message || error), stamp }); });
        return function () { cancelled = true; };
      }, [selectedId, stamp, reloadTick]);
      useEffect(function () { if (chosenId === null && firstVisibleId) setChosenId(firstVisibleId); }, [firstVisibleId]);
      const current = detail.status === 'ready' && detail.id === selectedId && detail.stamp === stamp ? detail.detail : null;
      const shownThemes = searching ? visibleThemes : themes;
      const renderDetail = () => {
        if (!selectedId) return h('div', { className: 'wb-empty', 'data-engram-tree-detail-empty': 'choose' }, tr('tree.selectPrompt'));
        if (detail.status === 'error' && detail.id === selectedId) return h('div', { className: 'wb-detail', 'data-engram-tree-detail-status': 'error' }, h('div', { className: 'wb-notice wb-error', role: 'alert' }, tr('tree.detailError', { error: String(detail.error || '') }), ' ', WbRetry({ onRetry: () => setReloadTick(reloadTick + 1), attrs: { 'data-engram-tree-detail-retry': '' } })));
        if (!current) return h('div', { className: 'wb-detail', 'data-engram-tree-detail-status': 'loading', 'aria-busy': 'true' }, h('span', { className: 'wb-meta' }, tr('tree.loadingDetail')), h('div', { className: 'wb-skel', style: { width: '48%', height: '20px' } }), h('div', { className: 'wb-skel' }), h('div', { className: 'wb-skel', style: { width: '72%' } }));
        const d = current; const fields = d.data && typeof d.data === 'object' ? d.data : {};
        const color = engramThemeColor(d.themeId || d.theme || 'root');
        const story = typeof fields.text === 'string' ? fields.text : typeof fields.description === 'string' ? fields.description : null;
        const meta = [];
        const pushMeta = (key, labelKey, value) => { if (value === undefined || value === null || value === '') return; const shown = Array.isArray(value) ? value.join(' · ') : String(value); meta.push(h('div', { key, className: 'wb-meta-item' }, h('span', { className: 'wb-meta-label' }, tr(labelKey)), h('div', { className: 'wb-meta-value', style: { overflowWrap: 'anywhere' } }, shown))); };
        if (Array.isArray(fields.tags) && fields.tags.length) pushMeta('tags', 'tree.tags', fields.tags);
        if (typeof fields.scope === 'string') pushMeta('scope', 'tree.scope', fields.scope);
        if (typeof fields.environment === 'string') pushMeta('environment', 'tree.environment', fields.environment);
        if (typeof fields.validFrom === 'string') pushMeta('validFrom', 'tree.validFrom', fields.validFrom);
        if (typeof fields.validUntil === 'string') pushMeta('validUntil', 'tree.validUntil', fields.validUntil);
        if (fields.conditional === true) pushMeta('conditional', 'tree.conditional', tr('tree.conditionalReview'));
        if (typeof fields.kind === 'string') pushMeta('kind', 'tree.kind', fields.kind);
        if (typeof fields.confidence === 'number') pushMeta('confidence', 'tree.confidence', fields.confidence);
        if (Array.isArray(fields.conditions) && fields.conditions.length) pushMeta('conditions', 'tree.conditions', fields.conditions);
        if (typeof fields.whenToUse === 'string') pushMeta('whenToUse', 'tree.when', fields.whenToUse);
        if (typeof fields.disableModelInvocation === 'boolean') pushMeta('model', 'tree.model', tr(fields.disableModelInvocation ? 'tree.model.disabled' : 'tree.model.enabled'));
        if (d.typeId === 'skill.entry' && typeof fields.revHash === 'string') pushMeta('revHash', 'studio.detail.revHash', fields.revHash.slice(0, 12));
        const relations = Array.isArray(d.relations) ? d.relations : [];
        const labelFor = (rel) => rel.relation === 'superseded-by' ? (rel.direction === 'outgoing' ? tr('tree.supersededBy') : tr('tree.supersedes')) : String(rel.relation || '');
        return h('article', { className: 'wb-detail', 'data-engram-tree-detail': d.id, 'data-engram-tree-detail-status': 'ready' },
          h('div', { className: 'wb-detail-head' },
            h('div', { style: { minWidth: 0 } },
              h('div', { className: 'wb-eyebrow' }, ShapeGlyph({ typeId: d.typeId, themeId: d.themeId, color, size: 16 }), h('span', { 'aria-hidden': 'true' }, ' · '), typeText(d.typeId)),
              h('h3', { className: 'wb-detail-title' }, d.title || d.id),
              h('div', { className: 'wb-meta-row' },
                h('span', { className: 'wb-inline', style: { gap: '6px' } }, h('span', { className: 'wb-theme-dot', style: { background: color } }), d.theme || tr('wb.common.uncategorized')),
                wbStatePill(d.state),
                h('span', { className: 'wb-mono' }, '#' + String(d.revision)),
                h('span', { 'data-engram-tree-updated': '' }, tr('tree.updatedAt', { time: formatTime(d.updatedAt) })))),
            h('span', { className: 'wb-pill wb-pill-quiet' }, tr('wb.common.readonly'))),
          h('div', { className: 'wb-detail-body' },
            story !== null ? h('div', { className: 'wb-quote', 'data-engram-tree-body': '' }, story) : h('div', { className: 'wb-meta', 'data-engram-tree-body': '' }, tr('tree.noData')),
            meta.length ? h('div', { className: 'wb-two-col', style: { marginTop: '16px' } }, ...meta) : null,
            h('section', { className: 'wb-block', 'data-engram-tree-relations': d.id },
              h('h4', { className: 'wb-block-title' }, tr('tree.relations', { count: relations.length })),
              relations.length === 0 ? h('div', { className: 'wb-meta' }, tr('tree.noRelations')) : h('div', null, ...relations.map((rel) => h('div', { key: rel.id + ':' + rel.direction, className: 'wb-relation', 'data-engram-tree-relation': rel.peer.id },
                h('span', { className: 'wb-pill wb-pill-quiet' }, labelFor(rel)),
                h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', 'data-engram-tree-related-node': rel.peer.id, onClick: () => chooseNode(rel.peer.id) }, (rel.direction === 'outgoing' ? '→ ' : '← ') + String(rel.peer.title || rel.peer.id)),
                h('span', { className: 'wb-mono' }, String(rel.relation || ''))))))));
      };
      const typeChip = (key, label, count) => h('button', { key, type: 'button', className: 'wb-chip', 'aria-pressed': typeFilter === key ? 'true' : 'false', 'data-engram-tree-type': key, onClick: () => setTypeFilter(key) }, label + ' ' + count);
      const hasFilter = needle.length > 0 || typeFilter !== 'all';
      return h('div', { className: 'wb-page', 'data-engram-tree': '' },
        WbPageHeader({ eyebrow: tr('tree.eyebrow'), title: tr('workbench.knowledge-tree'), lead: tr('tree.lead'), children: [h('span', { key: 'summary', className: 'wb-pill' }, tr('tree.summary', { themes: totalThemes, nodes: totalNodes, edges: totalEdges })), h('span', { key: 'ro', className: 'wb-pill wb-pill-quiet' }, tr('wb.common.readonly'))] }),
        missingId ? h('div', { className: 'wb-notice', role: 'status', 'data-engram-tree-missing': missingId }, tr('tree.nodeMissing')) : null,
        themes.length === 0 ? h('div', { className: 'wb-empty', 'data-engram-tree-empty': 'all' }, h('strong', null, tr('tree.empty')), tr('tree.empty.body')) : h('div', { style: { display: 'grid', gap: '14px', minWidth: 0 } },
          h('div', { className: 'wb-toolbar' },
            h('input', { type: 'search', className: 'wb-search', value: query, 'data-engram-tree-search': '', placeholder: tr('tree.search.placeholder'), 'aria-label': tr('tree.search'), onChange: (event) => setQuery(event && event.target ? event.target.value : '') }),
            h('div', { className: 'wb-chips' }, typeChip('all', tr('wb.common.all'), nodeIndex.size), ...typeIds.map((id) => typeChip(id, typeText(id), typeCounts[id] || 0)))),
          h('div', { className: 'wb-split' },
            h('nav', { className: 'wb-list', 'data-engram-tree-nav': '', 'aria-label': tr('tree.directory') },
              h('div', { className: 'wb-list-head' }, h('span', null, searching ? tr('tree.matching') : tr('tree.directory')), h('span', null, searching ? visibleNodes.length + ' / ' + nodeIndex.size : String(nodeIndex.size))),
              visibleThemes.length === 0 ? h('div', { className: 'wb-list-empty', 'data-engram-tree-empty': 'filter' }, h('div', null, tr('tree.noMatch')), h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', style: { marginTop: '8px' }, 'data-engram-tree-clear': '', onClick: clearFilters }, tr('wb.common.clearFilters'))) : null,
              ...shownThemes.map((theme) => {
                const key = themeKeyOf(theme); const open = searching || key === activeThemeKey; const color = engramThemeColor(theme.themeId || theme.theme || key);
                const children = searching ? theme.children : (Array.isArray(theme.children) ? theme.children : []);
                return h('section', { key, className: 'wb-tree-theme', 'data-engram-theme-card': theme.themeId || '', 'data-engram-theme-open': open ? 'true' : 'false' },
                  h('button', { type: 'button', className: 'wb-tree-theme-btn', 'aria-expanded': open ? 'true' : 'false', 'data-engram-tree-theme': key, onClick: () => toggleTheme(key) },
                    ShapeGlyph({ typeId: 'theme', themeId: theme.themeId, color, size: 15 }), h('span', null, theme.theme ? (theme.label || theme.theme) : tr('wb.common.uncategorized')), h('span', { className: 'wb-tree-theme-count' }, String(theme.count ?? 0)), h('span', { className: 'wb-tree-chev', 'aria-hidden': 'true' }, open ? '▾' : '▸')),
                  open ? h('div', { className: 'wb-tree-groups' }, ...children.map((child) => h('div', { key: child.typeId, className: 'wb-tree-type' },
                    h('div', { className: 'wb-tree-type-head' }, ShapeGlyph({ typeId: child.typeId, color }), h('span', null, typeText(child.typeId)), h('span', { className: 'wb-tree-type-count' }, String(child.count ?? (child.nodes ? child.nodes.length : 0)))),
                    ...(Array.isArray(child.nodes) ? child.nodes : []).map((node) => h('button', { key: node.id, type: 'button', className: 'wb-tree-node', 'data-engram-tree-node': node.id, 'aria-pressed': selectedId === node.id ? 'true' : 'false', onClick: () => chooseNode(node.id) }, h('span', null, node.title || node.id), wbStatePill(node.state)))))) : null);
              })),
            renderDetail())));
    }

    function InboxEvidence({ item, sources }) {
      const evidence = Array.isArray(item.evidence) ? item.evidence : [];
      const feedback = Array.isArray(item.feedback) ? item.feedback : [];
      const sourceMap = new Map(sources.map((source) => [source.id, source]));
      const keys = new Set(); for (const entry of evidence) if (entry.stance === 'supports') keys.add(entry.independenceKey || entry.sourceId);
      const outcomes = feedback.filter((entry) => entry.outcome === 'helped' || entry.outcome === 'hurt').length;
      const sections = [];
      if (item.state === 'candidate') sections.push(h('div', { key: 'hint', className: 'wb-notice', style: { marginBottom: '10px' }, 'data-engram-verify-hint': item.id }, tr('inbox.verifyHint', { needKeys: 2, keys: keys.size, outcomes })));
      const evidenceRows = [];
      for (const e of evidence) {
        const source = sourceMap.get(e.sourceId); const sourceName = source ? (source.title || source.uri || source.id) : tr('inbox.sourceMissing', { id: e.sourceId });
        const sub = source ? [source.kind, source.uri].filter(Boolean).join(' · ') : '';
        evidenceRows.push(h('div', { key: e.id, className: 'wb-ev-row', 'data-engram-evidence': e.id },
          h('div', { className: 'wb-ev-head' },
            h('span', { className: 'wb-pill ' + (e.stance === 'supports' ? 'wb-pill-accent' : e.stance === 'contradicts' ? 'wb-pill-danger' : 'wb-pill-quiet'), 'data-engram-evidence-stance': e.stance }, tr('stance.' + e.stance)),
            h('span', { 'data-engram-evidence-source': e.sourceId, style: { fontWeight: 600, overflowWrap: 'anywhere' } }, sourceName),
            sub ? h('span', { className: 'wb-meta' }, sub) : null),
          h('div', { className: 'wb-ev-quote', 'data-engram-evidence-excerpt': '' }, e.excerpt ? e.excerpt : tr('wb.common.noExcerpt')),
          h('div', { className: 'wb-meta' }, tr('inbox.evidence.independence') + ': ' + String(e.independenceKey || '—') + ' · ' + tr('inbox.evidence.actor') + ': ' + (e.actor || '—') + ' · ' + formatTime(e.createdAt))));
      }
      sections.push(h('section', { key: 'evidence', className: 'wb-block', 'data-engram-evidence-list': item.id },
        h('h4', { className: 'wb-block-title' }, tr('inbox.evidence.heading', { count: evidence.length })),
        evidence.length === 0 ? h('div', { className: 'wb-meta' }, tr('inbox.evidence.none')) : h('div', { className: 'wb-evidence' }, ...evidenceRows)));
      const feedbackRows = feedback.map((f) => h('div', { key: f.id, className: 'wb-ev-row', 'data-engram-feedback': f.id },
        h('div', { className: 'wb-ev-head' },
          h('span', { className: 'wb-pill ' + (f.outcome === 'hurt' ? 'wb-pill-danger' : f.outcome === 'helped' ? 'wb-pill-accent' : 'wb-pill-quiet'), 'data-engram-feedback-outcome': f.outcome }, tr('outcome.' + f.outcome)),
          h('span', { className: 'wb-meta' }, tr('inbox.evidence.actor') + ': ' + (f.actor || '—') + ' · ' + formatTime(f.createdAt))),
        h('div', { className: 'wb-ev-quote', 'data-engram-feedback-note': '' }, f.note ? f.note : tr('inbox.outcome.noteEmpty'))));
      sections.push(h('section', { key: 'feedback', className: 'wb-block', 'data-engram-feedback-list': item.id },
        h('h4', { className: 'wb-block-title' }, tr('inbox.feedback.heading', { count: feedback.length })),
        feedback.length === 0 ? h('div', { className: 'wb-meta' }, tr('inbox.feedback.none')) : h('div', { className: 'wb-evidence' }, ...feedbackRows)));
      return h('div', null, ...sections);
    }

    function ruleCommandErrorText(code) {
      const value = String(code || '');
      if (value === 'RULE_CONFIRMATION_STALE' || value === 'WRITE_REVISION_CONFLICT') return tr('inbox.rules.error.stale');
      if (value === 'RULE_CONFIRMATION_CONFLICT') return tr('inbox.rules.error.conflict');
      if (value === 'RULE_CONFIRMATION_REQUIRED' || value === 'RULE_CONFIRMATION_INVALID' || value === 'RULE_REVIEW_REQUIRED' || value === 'RULE_INVALID' || value === 'COMMAND_INVALID') return tr('inbox.rules.error.required');
      if (value === 'RULE_FEATURE_DISABLED' || value === 'COMMAND_FEATURE_DISABLED') return tr('inbox.rules.error.featureOff');
      if (value === 'RULE_STATE_INVALID' || value === 'WRITE_TRANSITION_DENIED') return tr('inbox.rules.error.state');
      if (value === 'RULE_RECALL_REQUIRED' || value === 'RULE_RECALL_INVALID') return tr('inbox.rules.error.recall');
      if (value === 'RULE_CONFLICT_UNRESOLVED') return tr('inbox.rules.error.conflictUnresolved');
      if (value === 'RULE_DUPLICATE_TOPIC') return tr('inbox.rules.error.duplicate');
      return tr('inbox.rules.error.generic', { code: value || 'UNKNOWN' });
    }

    const RULE_FORM_POSITIONS = ['session-assembly', 'task-before', 'topic-hit', 'this-session'];
    const RULE_TIER_LABELS = { constitution: '宪法级', large: '大规则', small: '小规则', session: '单会话' };
    function ruleTierForPositions(positions) {
      if (!Array.isArray(positions) || positions.length === 0) return null;
      if (positions.includes('this-session')) return 'session';
      if (positions.includes('session-assembly')) return 'constitution';
      if (positions.includes('task-before')) return 'large';
      if (positions.includes('topic-hit')) return 'small';
      return null;
    }
    function emptyRuleForm() { return { title: '', text: '', positions: [], recallText: '', scope: '', environment: '', conditional: false, validFrom: '', validUntil: '', nodeId: null, expectedRevision: null }; }
    function ruleRecallComplete(rule) { return Boolean(rule && rule.recall && Array.isArray(rule.recall.positions) && rule.recall.positions.length > 0 && typeof rule.recall.text === 'string' && rule.recall.text.trim().length > 0); }
    function InboxPanel({ data, busy, onCommand, reviewer, onReviewerChange, onOpenSkill, commandError = '', onClearCommand = () => {}, focus = null }) {
      const useState = React.useState || ((v) => [v, function () {}]);
      const focusMode = focus && (focus.mode === 'pending' || focus.mode === 'library' || focus.mode === 'rules') ? focus.mode : null;
      const focusId = focusMode && typeof focus.id === 'string' && focus.id.length > 0 ? focus.id : null;
      const modeState = useState(focusMode || 'pending'); const mode = modeState[0]; const setMode = modeState[1];
      const filterState = useState('all'); const filter = filterState[0]; const setFilter = filterState[1];
      const pendingChosenState = useState(focusMode === 'pending' ? focusId : null); const pendingChosen = pendingChosenState[0]; const setPendingChosen = pendingChosenState[1];
      const expChosenState = useState(focusMode === 'library' ? focusId : null); const expChosen = expChosenState[0]; const setExpChosen = expChosenState[1];
      const expFormState = useState(null); const expForm = expFormState[0]; const setExpForm = expFormState[1];
      const ruleFilterState = useState('all'); const ruleFilter = ruleFilterState[0]; const setRuleFilter = ruleFilterState[1];
      const ruleChosenState = useState(focusMode === 'rules' ? focusId : null); const ruleChosen = ruleChosenState[0]; const setRuleChosen = ruleChosenState[1];
      const ruleDialogState = useState(null); const ruleDialog = ruleDialogState[0]; const setRuleDialog = ruleDialogState[1];
      const ruleNoticeState = useState(''); const ruleNotice = ruleNoticeState[0]; const setRuleNotice = ruleNoticeState[1];
      const ruleInFlightRef = React.useRef ? React.useRef(false) : { current: false };
      const ruleFormState = useState(null); const ruleForm = ruleFormState[0]; const setRuleForm = ruleFormState[1];
      const ruleDuplicateState = useState(null); const ruleDuplicate = ruleDuplicateState[0]; const setRuleDuplicate = ruleDuplicateState[1];
      const items = Array.isArray(data.items) ? data.items : [];
      const totalPending = typeof data.total === 'number' ? data.total : items.length;
      const exp = data.experience && typeof data.experience === 'object' ? data.experience : {};
      const expItems = Array.isArray(exp.items) ? exp.items : [];
      const totalExp = typeof exp.total === 'number' ? exp.total : expItems.length;
      const sources = Array.isArray(exp.sources) ? exp.sources : [];
      const expById = new Map(expItems.map((item) => [item.id, item]));
      const rulesDir = data.rules && typeof data.rules === 'object' && !Array.isArray(data.rules) ? data.rules : null;
      const ruleItems = rulesDir && Array.isArray(rulesDir.items) ? rulesDir.items : [];
      const ruleCounts = rulesDir && rulesDir.counts && typeof rulesDir.counts === 'object' ? rulesDir.counts : {};
      const ruleTotal = rulesDir && typeof rulesDir.total === 'number' ? rulesDir.total : ruleItems.length;
      const ruleCapabilities = rulesDir && rulesDir.capabilities && typeof rulesDir.capabilities === 'object' ? rulesDir.capabilities : {};
      const canRuleActivate = ruleCapabilities.canActivate === true;
      const canRuleRetire = ruleCapabilities.canRetire === true;
      const canRuleCapture = ruleCapabilities.canCapture === true;
      const ruleById = new Map(ruleItems.map((item) => [item.id, item]));
      const visibleRules = ruleFilter === 'all' ? ruleItems : ruleItems.filter((item) => item.state === ruleFilter);
      const selRule = visibleRules.find((item) => item.id === ruleChosen) || visibleRules[0] || null;
      const counts = { 'memory.fact': 0, 'experience.lesson': 0, 'skill.entry': 0, 'rule.directive': 0 }; for (const item of items) if (Object.prototype.hasOwnProperty.call(counts, item.typeId)) counts[item.typeId] += 1;
      const visiblePending = filter === 'all' ? items : items.filter((item) => item.typeId === filter);
      const selPending = visiblePending.find((item) => item.id === pendingChosen) || visiblePending[0] || null;
      const selExp = expItems.find((item) => item.id === expChosen) || expItems[0] || null;
      const trimmedReviewer = String(reviewer || '').trim();
      const typeFilters = [['all', tr('wb.common.all'), items.length], ['memory.fact', typeText('memory.fact'), counts['memory.fact']], ['experience.lesson', typeText('experience.lesson'), counts['experience.lesson']], ['skill.entry', typeText('skill.entry'), counts['skill.entry']], ['rule.directive', typeText('rule.directive'), counts['rule.directive']]];
      const switchMode = (next) => { if (busy) return; onClearCommand(); setMode(next); setExpForm(null); setRuleDialog(null); setRuleNotice(''); };
      const choosePending = (id) => { if (busy) return; onClearCommand(); setPendingChosen(id); };
      const chooseFilter = (key) => { if (busy) return; onClearCommand(); setFilter(key); };
      const chooseRule = (id) => { if (busy) return; onClearCommand(); setRuleChosen(id); setRuleDialog(null); setRuleNotice(''); };
      const chooseRuleFilter = (key) => { if (busy) return; onClearCommand(); setRuleFilter(key); setRuleDialog(null); setRuleNotice(''); };
      const chooseExp = (id) => { if (busy) return; onClearCommand(); setExpChosen(id); setExpForm(null); };
      const openLibraryFor = (id) => { if (busy) return; onClearCommand(); setExpChosen(id); setExpForm(null); setMode('library'); };
      const openForm = (type, item) => {
        if (busy || !item) return; onClearCommand();
        if (type === 'evidence') setExpForm({ type: 'evidence', nodeId: item.id, sourceId: sources[0] ? sources[0].id : '', stance: 'supports', excerpt: '', independenceKey: '', actor: '' });
        else if (type === 'outcome') setExpForm({ type: 'outcome', nodeId: item.id, outcome: 'helped', note: '', actor: '' });
        else setExpForm({ type: 'source', nodeId: item.id, kind: 'conversation', uri: '', title: '' });
      };
      const pendingAction = async (action, verb) => {
        if (!selPending || busy) return;
        const input = { nodeId: selPending.id, expectedRevision: selPending.revision };
        if (action === 'memory.promote' || action === 'memory.reject' || action === 'rule.activate') input.reviewer = trimmedReviewer;
        await onCommand(action, input);
      };
      const textField = (form, key, label, multiline, dataName, placeholder) => h('label', { key, className: 'wb-field' }, h('span', null, label), h(multiline ? 'textarea' : 'input', { type: multiline ? undefined : 'text', value: form[key] || '', [dataName]: key, placeholder: placeholder || label, 'aria-label': label, onChange: (event) => setExpForm({ ...form, [key]: event && event.target ? event.target.value : '' }) }));
      const acceptRuleActivation = async () => {
        if (!ruleDialog || ruleDialog.kind !== 'activate' || busy || ruleInFlightRef.current) return;
        const snapshot = ruleDialog;
        const current = ruleById.get(snapshot.id);
        if (!current || current.state !== 'draft' || current.revision !== snapshot.revision || current.confirmationDigest !== snapshot.confirmationDigest || !Array.isArray(current.actions) || !current.actions.includes('activate') || !canRuleActivate || trimmedReviewer.length === 0 || !ruleRecallComplete(current) || (Array.isArray(current.approvalBlockedReasons) && current.approvalBlockedReasons.length > 0)) {
          setRuleDialog(null);
          setRuleNotice(ruleCommandErrorText('RULE_CONFIRMATION_STALE'));
          return;
        }
        ruleInFlightRef.current = true;
        try {
          setRuleNotice('');
          const outcome = await onCommand('rule.activate', { nodeId: current.id, expectedRevision: snapshot.revision, confirmationDigest: snapshot.confirmationDigest, reviewer: trimmedReviewer }, { detailed: true });
          if (outcome && outcome.ok) { setRuleDialog(null); setRuleNotice(''); }
          else {
            const code = outcome && outcome.error && outcome.error.code ? outcome.error.code : null;
            setRuleDialog(null);
            setRuleNotice(code ? ruleCommandErrorText(code) : tr('inbox.rules.error.generic', { code: 'UNKNOWN' }));
          }
        } finally { ruleInFlightRef.current = false; }
      };
      const acceptRuleRetire = async () => {
        if (!ruleDialog || ruleDialog.kind !== 'retire' || busy || ruleInFlightRef.current) return;
        const snapshot = ruleDialog;
        const current = ruleById.get(snapshot.id);
        if (!current || (current.state !== 'active' && current.state !== 'draft') || current.revision !== snapshot.revision || !Array.isArray(current.actions) || !current.actions.includes('retire') || !canRuleRetire) {
          setRuleDialog(null);
          setRuleNotice(ruleCommandErrorText('RULE_STATE_INVALID'));
          return;
        }
        ruleInFlightRef.current = true;
        try {
          setRuleNotice('');
          const outcome = await onCommand('rule.retire', { nodeId: current.id, expectedRevision: snapshot.revision }, { detailed: true });
          if (outcome && outcome.ok) { setRuleDialog(null); setRuleNotice(''); }
          else {
            const code = outcome && outcome.error && outcome.error.code ? outcome.error.code : null;
            setRuleDialog(null);
            setRuleNotice(code ? ruleCommandErrorText(code) : tr('inbox.rules.error.generic', { code: 'UNKNOWN' }));
          }
        } finally { ruleInFlightRef.current = false; }
      };
      const ruleFormValue = ruleForm || emptyRuleForm();
      const fillRuleForm = (rule) => {
        setRuleForm({ title: typeof rule.title === 'string' ? rule.title : '', text: typeof rule.text === 'string' ? rule.text : '', positions: Array.isArray(rule.recall?.positions) ? [...rule.recall.positions] : [], recallText: typeof rule.recall?.text === 'string' ? rule.recall.text : '', scope: typeof rule.scope === 'string' ? rule.scope : '', environment: typeof rule.environment === 'string' ? rule.environment : '', conditional: rule.conditional === true, validFrom: typeof rule.validFrom === 'string' ? rule.validFrom : '', validUntil: typeof rule.validUntil === 'string' ? rule.validUntil : '', nodeId: rule.id, expectedRevision: rule.revision });
        setRuleDuplicate(null); setRuleNotice('');
      };
      const buildRuleCaptureInput = (form) => {
        const input = { title: form.title, text: form.text, recall: { positions: [...form.positions], text: form.recallText } };
        for (const key of ['scope', 'environment', 'validFrom', 'validUntil']) if (typeof form[key] === 'string' && form[key].length > 0) input[key] = form[key];
        if (form.conditional === true) input.conditional = true;
        if (form.nodeId) { input.nodeId = form.nodeId; input.expectedRevision = form.expectedRevision; }
        return input;
      };
      const submitRuleCapture = async (payload, allowDuplicate) => {
        if (busy || ruleInFlightRef.current || !canRuleCapture) return;
        ruleInFlightRef.current = true;
        try {
          setRuleNotice('');
          const input = { ...payload, ...(allowDuplicate ? { allowDuplicateDraft: true } : {}) };
          const outcome = await onCommand('rule.capture', input, { detailed: true });
          if (outcome && outcome.ok) { setRuleDuplicate(null); setRuleForm(null); return; }
          const code = outcome && outcome.error && outcome.error.code ? outcome.error.code : null;
          const details = outcome && outcome.error && outcome.error.details ? outcome.error.details : {};
          if (code === 'RULE_DUPLICATE_TOPIC') { setRuleDuplicate({ existingId: details.existingId || null, title: details.title || '', input: payload }); return; }
          setRuleNotice(code ? ruleCommandErrorText(code) : tr('inbox.rules.error.generic', { code: 'UNKNOWN' }));
        } finally { ruleInFlightRef.current = false; }
      };
      const renderRuleCaptureForm = () => {
        if (!canRuleCapture) return null;
        const form = ruleFormValue; const isEdit = Boolean(form.nodeId);
        const tier = ruleTierForPositions(form.positions);
        const patch = (change) => setRuleForm({ ...form, ...change });
        const lines = [
          h('h4', { key: 'title', className: 'wb-block-title' }, isEdit ? tr('inbox.capture.editTitle') : tr('inbox.capture.title')),
          h('label', { key: 'titlef', className: 'wb-field' }, 'Title ', h('input', { type: 'text', value: form.title || '', 'data-engram-rule-input': 'title', 'aria-label': 'Rule title', onChange: (event) => patch({ title: event && event.target ? event.target.value : '' }) })),
          h('label', { key: 'textf', className: 'wb-field' }, 'Rule text ', h('textarea', { value: form.text || '', 'data-engram-rule-input': 'text', 'aria-label': 'Rule text', onChange: (event) => patch({ text: event && event.target ? event.target.value : '' }) })),
          h('fieldset', { key: 'positions', 'data-engram-rule-position-group': 'true' }, h('legend', null, 'Semantic recall positions'), ...RULE_FORM_POSITIONS.map((position) => h('label', { key: position }, h('input', { type: 'checkbox', checked: form.positions.includes(position), 'data-engram-rule-position': position, onChange: (event) => { const checked = Boolean(event && event.target && event.target.checked); const next = checked ? [...new Set([...form.positions, position])] : form.positions.filter((item) => item !== position); patch({ positions: next }); } }), ' ', position))),
          h('label', { key: 'recallf', className: 'wb-field' }, 'Recall condition ', h('textarea', { value: form.recallText || '', 'data-engram-rule-recall-text': 'true', 'aria-label': 'Recall condition', onChange: (event) => patch({ recallText: event && event.target ? event.target.value : '' }) })),
          h('div', { key: 'tier', className: 'wb-meta', 'data-engram-rule-tier': tier || '' }, 'Derived tier (read-only): ' + (tier ? (RULE_TIER_LABELS[tier] || tier) : 'none')),
          ...['scope', 'environment', 'validFrom', 'validUntil'].map((key) => h('label', { key, className: 'wb-field' }, key + ' ', h('input', { type: 'text', value: form[key] || '', 'data-engram-rule-bound': key, onChange: (event) => patch({ [key]: event && event.target ? event.target.value : '' }) }))),
          h('label', { key: 'conditional', className: 'wb-field' }, h('input', { type: 'checkbox', checked: form.conditional === true, 'data-engram-rule-conditional-input': 'true', onChange: (event) => patch({ conditional: Boolean(event && event.target && event.target.checked) }) }), ' Conditional'),
          h('button', { key: 'save', type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy, 'data-engram-rule-save': isEdit ? 'edit' : 'create', onClick: () => submitRuleCapture(buildRuleCaptureInput(form), false) }, isEdit ? tr('inbox.capture.saveEdit') : tr('inbox.capture.save')),
          isEdit ? h('button', { key: 'cancel', type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-rule-form-cancel': 'true', onClick: () => { if (busy) return; setRuleForm(null); setRuleDuplicate(null); } }, tr('inbox.rules.cancel')) : null,
        ];
        if (ruleDuplicate) lines.push(h('section', { key: 'dup', className: 'wb-notice', 'data-engram-rule-duplicate': ruleDuplicate.existingId || 'true' }, h('div', null, tr('inbox.capture.duplicate', { title: ruleDuplicate.title || ruleDuplicate.existingId || '' })), h('div', { className: 'wb-inline' }, h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy, 'data-engram-rule-duplicate-existing': ruleDuplicate.existingId || '', onClick: () => { if (busy) return; const existing = ruleById.get(ruleDuplicate.existingId); if (existing) { setRuleFilter('all'); setRuleChosen(existing.id); fillRuleForm(existing); } else setRuleNotice(ruleCommandErrorText('RULE_DUPLICATE_TOPIC')); } }, tr('inbox.capture.duplicateExisting')), h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-rule-duplicate-force': 'true', onClick: () => { if (busy) return; const payload = ruleDuplicate.input; setRuleDuplicate(null); submitRuleCapture(payload, true); } }, tr('inbox.capture.duplicateCreate')))));
        return h('section', { key: 'rule-capture', className: 'wb-block', 'data-engram-rule-capture-form': 'true', 'data-editing': isEdit ? 'true' : 'false' }, ...lines);
      };
      const renderRules = () => {
        if (!rulesDir) return h('div', { className: 'wb-empty', 'data-engram-rules-unavailable': '' }, tr('inbox.rules.detailUnavailable'));
        const allRuleCount = ['draft', 'active', 'superseded', 'retired'].reduce((sum, state) => sum + (Number.isFinite(ruleCounts[state]) ? ruleCounts[state] : 0), 0);
        const filterDefs = [['all', tr('wb.common.all'), allRuleCount], ['draft', tr('wb.state.draft'), ruleCounts.draft ?? 0], ['active', tr('wb.state.active'), ruleCounts.active ?? 0], ['superseded', tr('wb.state.superseded'), ruleCounts.superseded ?? 0], ['retired', tr('wb.state.retired'), ruleCounts.retired ?? 0]];
        const toolbar = h('div', { className: 'wb-toolbar', 'data-engram-rule-filter-bar': '' }, h('div', { className: 'wb-chips' },
          ...filterDefs.map(([key, label, count]) => h('button', { key, type: 'button', className: 'wb-chip', 'aria-pressed': ruleFilter === key ? 'true' : 'false', 'data-engram-rule-filter': key, onClick: () => chooseRuleFilter(key) }, label + ' ' + count))),
          canRuleCapture ? h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy, 'data-engram-rule-new': 'true', onClick: () => { if (busy) return; onClearCommand(); setRuleForm(emptyRuleForm()); setRuleDuplicate(null); setRuleNotice(''); } }, tr('inbox.capture.new')) : null);
        const list = h('div', { className: 'wb-list', 'data-engram-rules-list': '' },
          h('div', { className: 'wb-list-head' }, h('span', null, tr('inbox.rules.heading')), h('span', { 'data-engram-rules-total': String(ruleTotal) }, ruleItems.length === ruleTotal ? String(ruleTotal) : ruleItems.length + ' / ' + ruleTotal)),
          visibleRules.length === 0 ? h('div', { className: 'wb-list-empty', 'data-engram-rules-empty': '' }, h('div', null, tr('inbox.rules.empty'))) :
            visibleRules.map((item) => h('button', { key: item.id, type: 'button', className: 'wb-row', disabled: busy, 'data-engram-rule-row': item.id, 'aria-pressed': selRule && selRule.id === item.id ? 'true' : 'false', onClick: () => chooseRule(item.id) },
              h('span', { className: 'wb-row-title' }, item.title || item.id),
              h('span', { className: 'wb-row-desc' }, item.excerpt || tr('wb.common.noExcerpt')),
              h('span', { className: 'wb-row-meta' }, wbStatePill(item.state), h('span', null, formatTime(item.updatedAt))))));
        const shown = ruleItems.length < ruleTotal ? h('div', { className: 'wb-meta', 'data-engram-rules-truncated': '' }, tr('inbox.rules.truncated', { shown: ruleItems.length, total: ruleTotal })) : null;
        const captureForm = renderRuleCaptureForm();
        if (!selRule) return h('div', { style: { display: 'grid', gap: '14px', minWidth: 0 }, 'data-engram-rules-view': '' }, toolbar, shown, captureForm, list);
        const rule = selRule;
        const ruleActions = Array.isArray(rule.actions) ? rule.actions : [];
        const hasActivate = rule.state === 'draft' && ruleActions.includes('activate');
        const hasRecall = ruleRecallComplete(rule);
        const ruleBlocked = Array.isArray(rule.approvalBlockedReasons) && rule.approvalBlockedReasons.length > 0;
        const hasRetire = (rule.state === 'draft' || rule.state === 'active') && ruleActions.includes('retire');
        const detailNodes = [];
        detailNodes.push(h('div', { key: 'head', className: 'wb-detail-head' },
          h('div', { style: { minWidth: 0 } },
            h('p', { className: 'wb-eyebrow' }, ShapeGlyph({ typeId: 'rule.directive', size: 15 }), ' ', typeText('rule.directive')),
            h('h3', { className: 'wb-detail-title' }, rule.title || rule.id),
            h('div', { className: 'wb-meta-row' }, wbStatePill(rule.state), h('span', { className: 'wb-mono', 'data-engram-rule-revision': String(rule.revision) }, '#' + String(rule.revision)), h('span', null, formatTime(rule.updatedAt))))));
        const factNodes = [
          h('div', { key: 'text', className: 'wb-quote', 'data-engram-rule-text': rule.id, style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, typeof rule.text === 'string' ? rule.text : tr('wb.common.noData')),
          h('div', { key: 'kind', className: 'wb-meta', 'data-engram-rule-conditional': rule.conditional === true ? 'true' : 'false' }, rule.conditional === true ? tr('inbox.rules.conditional') : tr('inbox.rules.unconditional')),
          rule.scope ? h('div', { key: 'scope', className: 'wb-meta', 'data-engram-rule-scope': rule.scope }, tr('inbox.rules.scope', { scope: rule.scope })) : null,
          rule.environment ? h('div', { key: 'environment', className: 'wb-meta', 'data-engram-rule-environment': rule.environment }, tr('inbox.rules.environment', { environment: rule.environment })) : null,
          h('div', { key: 'validity', className: 'wb-meta', 'data-engram-rule-validity': 'true' }, tr('inbox.rules.valid', { from: rule.validFrom || '—', until: rule.validUntil || '—' })),
          h('div', { key: 'digest', className: 'wb-mono', 'data-engram-rule-digest': rule.confirmationDigest || '' }, tr('inbox.rules.digestLabel') + ': ' + String(rule.confirmationDigest || '')),
        ];
        if (rule.state === 'active') {
          const confirmation = rule.confirmation && typeof rule.confirmation === 'object' ? rule.confirmation : null;
          if (confirmation) factNodes.push(h('div', { key: 'confirmed', className: 'wb-meta', 'data-engram-rule-confirmation': 'confirmed', 'data-engram-rule-reviewer': confirmation.reviewer || '', 'data-engram-rule-confirmed-at': confirmation.confirmedAt || '' }, tr('inbox.rules.confirmedBy', { reviewer: confirmation.reviewer || '—', time: formatTime(confirmation.confirmedAt), revision: confirmation.draftRevision ?? '—' })));
          else factNodes.push(h('div', { key: 'confirmed-none', className: 'wb-meta', 'data-engram-rule-confirmation': 'none' }, tr('inbox.rules.confirmationNone')));
        }
        factNodes.push(h('div', { key: 'recall', className: 'wb-meta', 'data-engram-rule-recall': rule.recall ? JSON.stringify(rule.recall) : '', 'data-engram-rule-recall-tier': rule.recallTier || '' }, rule.recall ? ('Recall: ' + rule.recall.positions.join(', ') + ' — ' + rule.recall.text + ' · ' + (rule.recallTier || '')) : tr('inbox.capture.noRecall')));
        if (rule.proposedRecall) factNodes.push(h('aside', { key: 'proposed', 'data-engram-rule-proposed-recall': 'suggestion-only', 'data-engram-proposed-not-effective': 'true' }, h('strong', null, tr('inbox.capture.proposed')), ' ' + rule.proposedRecall.positions.join(', ') + ' — ' + rule.proposedRecall.text));
        if (Array.isArray(rule.evidence) && rule.evidence.length > 0) factNodes.push(h('ul', { key: 'evidence', 'data-engram-rule-evidence': String(rule.supportCount ?? 0) }, ...rule.evidence.map((ev, index) => h('li', { key: index, 'data-engram-rule-evidence-stance': ev.stance || '' }, (ev.stance || '') + ': ' + (ev.excerpt || '')))));
        if (Array.isArray(rule.conflictsWith) && rule.conflictsWith.length > 0) factNodes.push(h('div', { key: 'conflicts', className: 'wb-notice wb-error', 'data-engram-rule-conflicts-with': rule.conflictsWith.join(',') }, tr('inbox.capture.conflicts', { ids: rule.conflictsWith.join(', ') })));
        if (ruleBlocked) factNodes.push(h('div', { key: 'blocked', className: 'wb-notice wb-error', 'data-engram-rule-approval-blocked': rule.approvalBlockedReasons.join(',') }, tr('inbox.capture.blocked')));
        detailNodes.push(h('div', { key: 'body', className: 'wb-detail-body' }, ...factNodes));
        const actionNodes = [];
        if (hasActivate) {
          if (canRuleActivate) {
            actionNodes.push(h('label', { key: 'reviewer', className: 'wb-field', style: { display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '7px' } }, h('span', { style: { whiteSpace: 'nowrap' } }, tr('reviewer.scope')), h('input', { type: 'text', value: reviewer || '', 'data-engram-reviewer': '', 'data-engram-rule-reviewer': '', placeholder: tr('reviewer.placeholder'), 'aria-label': tr('reviewer.scope'), onChange: (event) => onReviewerChange(event && event.target ? event.target.value : '') })));
            const confirmBlocked = !hasRecall || ruleBlocked;
            actionNodes.push(h('button', { key: 'confirm-open', type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy || trimmedReviewer.length === 0 || confirmBlocked, 'data-engram-rule-confirm-open': rule.id, title: confirmBlocked ? tr('inbox.capture.ineligible') : (trimmedReviewer.length === 0 ? tr('reviewer.required') : undefined), onClick: () => { if (busy || confirmBlocked) return; setRuleNotice(''); setRuleDialog({ kind: 'activate', id: rule.id, revision: rule.revision, confirmationDigest: rule.confirmationDigest }); } }, tr('inbox.rules.openConfirm')));
            if (trimmedReviewer.length === 0) actionNodes.push(h('div', { key: 'reviewer-needed', className: 'wb-meta', 'data-engram-rule-reviewer-required': '' }, tr('reviewer.required')));
            if (confirmBlocked) actionNodes.push(h('div', { key: 'ineligible', className: 'wb-notice wb-error', 'data-engram-rule-activate-ineligible': ruleBlocked ? 'unresolved-conflict' : 'recall-required' }, tr('inbox.capture.ineligible')));
            if (canRuleCapture) actionNodes.push(h('button', { key: 'edit-rule', type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-rule-edit': rule.id, onClick: () => { if (busy) return; fillRuleForm(rule); } }, tr('inbox.capture.edit')));
          } else actionNodes.push(h('div', { key: 'activation-off', className: 'wb-notice', 'data-engram-rule-activation-disabled': 'true' }, tr('inbox.rules.activationDisabled')));
        }
        if (hasRetire) {
          if (canRuleRetire) actionNodes.push(h('button', { key: 'retire', type: 'button', className: 'ew-btn ew-btn-danger', disabled: busy, 'data-engram-rule-retire': rule.id, onClick: () => { if (busy) return; setRuleNotice(''); setRuleDialog({ kind: 'retire', id: rule.id, revision: rule.revision }); } }, tr('inbox.rules.retire')));
          else actionNodes.push(h('div', { key: 'retirement-off', className: 'wb-notice', 'data-engram-rule-retirement-disabled': 'true' }, tr('inbox.rules.retirementDisabled')));
        }
        if (actionNodes.length) detailNodes.push(h('section', { key: 'actions', className: 'wb-block', 'data-engram-rule-actions': rule.id }, h('h4', { className: 'wb-block-title' }, tr('inbox.reviewActions')), h('div', { className: 'wb-inline' }, ...actionNodes)));
        if (ruleNotice) detailNodes.push(h('div', { key: 'notice', className: 'wb-notice wb-error', role: 'alert', 'data-engram-rule-error': '', style: { marginTop: '10px' } }, ruleNotice));
        if (commandError) detailNodes.push(h('div', { key: 'command-error', className: 'wb-notice wb-error', role: 'alert', 'data-engram-rule-command-error': '', style: { marginTop: '10px' } }, commandError));
        if (ruleDialog && ruleDialog.id === rule.id && ruleDialog.kind === 'activate') {
          detailNodes.push(h('section', { key: 'confirm', className: 'wb-notice', 'data-engram-rule-confirm': 'true', 'data-engram-rule-confirm-revision': String(ruleDialog.revision), 'data-engram-rule-confirm-digest': ruleDialog.confirmationDigest, style: { marginTop: '12px' } },
            h('strong', null, tr('inbox.rules.confirm.title')),
            h('div', { className: 'wb-meta', style: { marginTop: '6px' } }, tr('inbox.rules.confirm.summary', { title: rule.title || rule.id, revision: ruleDialog.revision, digest: String(ruleDialog.confirmationDigest || '').slice(0, 16) })),
            h('div', { className: 'wb-meta', style: { marginTop: '6px' } }, tr('inbox.rules.confirm.consequence')),
            h('div', { className: 'wb-inline', style: { marginTop: '10px' } },
              h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy || trimmedReviewer.length === 0, 'data-engram-rule-confirm-accept': rule.id, onClick: acceptRuleActivation }, tr('inbox.rules.confirm.accept')),
              h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-rule-confirm-cancel': rule.id, onClick: () => { if (busy) return; setRuleDialog(null); setRuleNotice(''); } }, tr('inbox.rules.cancel')))));
        }
        if (ruleDialog && ruleDialog.id === rule.id && ruleDialog.kind === 'retire') {
          detailNodes.push(h('section', { key: 'retire-confirm', className: 'wb-notice wb-error', 'data-engram-rule-retire-confirm': 'true', 'data-engram-rule-retire-revision': String(ruleDialog.revision), style: { marginTop: '12px' } },
            h('strong', null, tr('inbox.rules.retire.title')),
            h('div', { className: 'wb-meta', style: { marginTop: '6px' } }, tr('inbox.rules.retire.consequence')),
            h('div', { className: 'wb-inline', style: { marginTop: '10px' } },
              h('button', { type: 'button', className: 'ew-btn ew-btn-danger', disabled: busy, 'data-engram-rule-retire-accept': rule.id, onClick: acceptRuleRetire }, tr('inbox.rules.retire.accept')),
              h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-rule-retire-cancel': rule.id, onClick: () => { if (busy) return; setRuleDialog(null); setRuleNotice(''); } }, tr('inbox.rules.cancel')))));
        }
        return h('div', { style: { display: 'grid', gap: '14px', minWidth: 0 }, 'data-engram-rules-view': '' }, toolbar, shown, captureForm,
          h('div', { className: 'wb-split wb-review-split' }, list, h('article', { className: 'wb-detail', 'data-engram-rule-detail': rule.id, 'data-engram-rule-state': rule.state, 'data-engram-rule-detail-digest': rule.confirmationDigest || '' }, ...detailNodes)));
      };
      const renderPending = () => {
        if (items.length === 0) return h('div', { className: 'wb-empty', 'data-engram-inbox-empty': 'all' }, h('strong', null, tr('inbox.empty')), h('div', null, expItems.length > 0 ? tr('inbox.empty.libraryAvailable', { count: totalExp }) : tr('inbox.empty.pendingBody')), expItems.length > 0 ? h('div', { style: { marginTop: '10px' } }, h('button', { type: 'button', className: 'ew-btn ew-btn-primary', 'data-engram-inbox-goto-library': '', onClick: () => switchMode('library') }, tr('inbox.goLibrary'))) : null);
        const list = h('div', { className: 'wb-list', 'data-engram-inbox-list': '' },
          h('div', { className: 'wb-list-head' }, h('span', null, tr('inbox.queueTitle')), h('span', null, visiblePending.length === totalPending ? String(totalPending) : visiblePending.length + ' / ' + totalPending)),
          visiblePending.length === 0 ? h('div', { className: 'wb-list-empty', 'data-engram-inbox-empty': 'filter' }, h('div', null, tr('inbox.empty.filter')), h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', style: { marginTop: '8px' }, 'data-engram-inbox-clear': '', onClick: () => setFilter('all') }, tr('wb.common.clearFilters'))) :
            visiblePending.map((item) => h('button', { key: item.id, type: 'button', className: 'wb-row', disabled: busy, 'data-engram-inbox-item': item.id, 'data-engram-item': item.id, 'aria-pressed': selPending && selPending.id === item.id ? 'true' : 'false', onClick: () => choosePending(item.id) },
              h('span', { className: 'wb-row-title' }, ShapeGlyph({ typeId: item.typeId, size: 14 }), ' ', item.title || item.id),
              h('span', { className: 'wb-row-desc' }, item.excerpt || tr('wb.common.noExcerpt')),
              h('span', { className: 'wb-row-meta' }, h('span', { className: 'wb-pill wb-pill-quiet' }, typeText(item.typeId)), wbStatePill(item.state), h('span', null, formatTime(item.updatedAt))))));
        if (!selPending) return h('div', { className: 'wb-split wb-review-split' }, list, h('div', { className: 'wb-empty' }, tr('inbox.empty.filter')));
        const p = selPending; const isSkill = p.typeId === 'skill.entry'; const isRule = p.typeId === 'rule.directive'; const ruleDetail = isRule ? ruleById.get(p.id) || null : null; const expEntry = expById.get(p.id) || null; const prefix = p.typeId === 'memory.fact' ? 'memory' : p.typeId === 'experience.lesson' ? 'experience' : p.typeId === 'rule.directive' ? 'rule' : null;
        const actions = Array.isArray(p.actions) ? p.actions : []; const needsReviewer = actions.some((verb) => { const action = prefix + '.' + verb; return action === 'memory.promote' || action === 'memory.reject'; });
        const detailNodes = [];
        detailNodes.push(h('div', { key: 'head', className: 'wb-detail-head' },
          h('div', { style: { minWidth: 0 } },
            h('p', { className: 'wb-eyebrow' }, ShapeGlyph({ typeId: p.typeId, size: 15 }), ' ', typeText(p.typeId)),
            h('h3', { className: 'wb-detail-title' }, p.title || p.id),
            h('div', { className: 'wb-meta-row' },
              h('span', { className: 'wb-pill wb-pill-quiet', 'data-engram-inbox-theme': p.id }, wbThemeDot(p.themeId, p.theme), p.theme || tr('wb.common.uncategorized')),
              wbStatePill(p.state),
              h('span', { className: 'wb-mono' }, '#' + String(p.revision)),
              h('span', { 'data-engram-inbox-updated': p.id }, formatTime(p.updatedAt)))),
          isSkill ? h('span', { className: 'wb-pill wb-pill-quiet' }, tr('wb.common.readonly')) : null));
        if (isRule) {
          detailNodes.push(ruleDetail ? h('div', { key: 'body', className: 'wb-detail-body' },
            h('div', { className: 'wb-quote', 'data-engram-rule-text': ruleDetail.id, style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, typeof ruleDetail.text === 'string' ? ruleDetail.text : tr('wb.common.noData')),
            h('div', { className: 'wb-meta', 'data-engram-rule-conditional': ruleDetail.conditional === true ? 'true' : 'false' }, ruleDetail.conditional === true ? tr('inbox.rules.conditional') : tr('inbox.rules.unconditional')),
            ruleDetail.scope ? h('div', { className: 'wb-meta', 'data-engram-rule-scope': ruleDetail.scope }, tr('inbox.rules.scope', { scope: ruleDetail.scope })) : null,
            h('div', { className: 'wb-meta', 'data-engram-rule-validity': 'true' }, tr('inbox.rules.valid', { from: ruleDetail.validFrom || '—', until: ruleDetail.validUntil || '—' })),
            h('div', { className: 'wb-mono', 'data-engram-rule-digest': ruleDetail.confirmationDigest || '' }, tr('inbox.rules.digestLabel') + ': ' + String(ruleDetail.confirmationDigest || ''))) :
            h('div', { key: 'body', className: 'wb-notice wb-error', 'data-engram-rule-detail-missing': p.id }, tr('inbox.rules.detailUnavailable')));
        } else {
          detailNodes.push(h('div', { key: 'body', className: 'wb-detail-body' },
            h('div', { className: 'wb-quote', 'data-engram-inbox-excerpt': p.id }, p.excerpt || tr('wb.common.noExcerpt')),
            expEntry ? h('div', { style: { marginTop: '4px' } }, InboxEvidence({ item: expEntry, sources })) : null));
        }
        if (isSkill) {
          detailNodes.push(h('div', { key: 'skill', className: 'wb-notice', style: { marginTop: '16px' }, 'data-engram-skill-review-hint': p.id }, tr('inbox.skill.reviewHint'), ' ', h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy, 'data-engram-goto-skill-review': p.id, onClick: () => onOpenSkill(p.id) }, tr('inbox.skill.reviewAction'))));
        } else if (isRule) {
          detailNodes.push(h('section', { key: 'actions', className: 'wb-block', 'data-engram-inbox-actions': p.id },
            h('h4', { className: 'wb-block-title' }, tr('inbox.reviewActions')),
            ruleDetail ? h('div', null,
              h('div', { className: 'wb-meta' }, tr('inbox.rules.pendingHint')),
              h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy, 'data-engram-open-rule-review': p.id, onClick: () => { if (busy) return; onClearCommand(); setRuleChosen(p.id); setRuleFilter('all'); setRuleDialog(null); setRuleNotice(''); setMode('rules'); } }, tr('inbox.rules.openReview')))
              : h('div', { className: 'wb-meta', 'data-engram-rule-detail-missing': p.id }, tr('inbox.rules.detailUnavailable')),
            commandError ? h('div', { className: 'wb-notice wb-error', role: 'alert', 'data-engram-inbox-error': p.id, style: { marginTop: '10px' } }, commandError) : null));
        } else {
          const actionButtons = actions.map((verb) => { const action = prefix + '.' + verb; const needs = action === 'memory.promote' || action === 'memory.reject'; return h('button', { key: verb, type: 'button', className: 'ew-btn ' + (verb === 'promote' || verb === 'verify' || verb === 'activate' ? 'ew-btn-primary' : verb === 'reject' || verb === 'retire' ? 'ew-btn-danger' : ''), disabled: busy || (needs && trimmedReviewer.length === 0), 'data-engram-command': action, 'data-engram-node': p.id, title: needs && trimmedReviewer.length === 0 ? tr('reviewer.required') : undefined, onClick: () => pendingAction(action, verb) }, tr('verb.' + verb)); });
          detailNodes.push(h('section', { key: 'actions', className: 'wb-block', 'data-engram-inbox-actions': p.id },
            h('h4', { className: 'wb-block-title' }, tr('inbox.reviewActions')),
            actions.length === 0 ? h('div', { className: 'wb-meta' }, tr('inbox.noActions')) : h('div', { className: 'wb-inline' },
              needsReviewer ? h('label', { className: 'wb-field', style: { display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: '7px' } }, h('span', { style: { whiteSpace: 'nowrap' } }, tr('reviewer.scope')), h('input', { type: 'text', value: reviewer || '', 'data-engram-reviewer': '', placeholder: tr('reviewer.placeholder'), 'aria-label': tr('reviewer.scope'), onChange: (event) => onReviewerChange(event && event.target ? event.target.value : '') })) : null,
              ...actionButtons),
            needsReviewer && trimmedReviewer.length === 0 ? h('div', { className: 'wb-meta', style: { marginTop: '6px' } }, tr('reviewer.required')) : null,
            commandError ? h('div', { className: 'wb-notice wb-error', role: 'alert', 'data-engram-inbox-error': p.id, style: { marginTop: '10px' } }, commandError) : null,
            expEntry ? h('div', { style: { marginTop: '10px' } }, h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-open-experience': p.id, onClick: () => openLibraryFor(p.id) }, tr('inbox.openLibrary'))) : null));
        }
        return h('div', { className: 'wb-split wb-review-split' }, list, h('article', { className: 'wb-detail', 'data-engram-inbox-detail': p.id, 'data-engram-item': p.id }, ...detailNodes));
      };
      const renderExpForm = (item) => {
        if (!expForm || (expForm.type !== 'source' && expForm.nodeId !== item.id)) return null;
        if (expForm.type === 'source') return h('div', { key: 'source-form', className: 'wb-form', 'data-engram-experience-source-form': '' },
          h('h4', null, tr('experience.source.title')),
          textField(expForm, 'kind', tr('inbox.source.kindLabel'), false, 'data-engram-experience-source-field', tr('experience.source.kind')),
          textField(expForm, 'uri', tr('inbox.source.uriLabel'), false, 'data-engram-experience-source-field', tr('experience.source.uri')),
          textField(expForm, 'title', tr('inbox.source.titleLabel'), false, 'data-engram-experience-source-field', tr('experience.source.label')),
          h('div', { className: 'wb-form-actions' },
            h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy || !String(expForm.kind || '').trim(), 'data-engram-command': 'experience.addSource', onClick: async () => { const input = { kind: String(expForm.kind || '').trim() }; if (String(expForm.uri || '').trim()) input.uri = String(expForm.uri).trim(); if (String(expForm.title || '').trim()) input.title = String(expForm.title).trim(); const ok = await onCommand('experience.addSource', input); if (ok) setExpForm(null); } }, tr('experience.source.save')),
            h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-command': 'experience.addSource.cancel', onClick: () => setExpForm(null) }, tr('inbox.form.cancel'))));
        if (expForm.type === 'evidence') {
          const select = (key, options, label) => h('label', { className: 'wb-field' }, h('span', null, label), h('select', { value: expForm[key] || '', 'data-engram-experience-field': key, disabled: key === 'sourceId' && sources.length === 0, onChange: (event) => setExpForm({ ...expForm, [key]: event && event.target ? event.target.value : '' }) }, ...options));
          const fieldLabel = (key) => tr(key === 'excerpt' ? 'experience.evidence.excerpt' : key === 'independenceKey' ? 'experience.evidence.independence' : 'experience.evidence.actor');
          const fieldTree = ['excerpt', 'independenceKey', 'actor'].map((key) => textField(expForm, key, fieldLabel(key), key === 'excerpt', 'data-engram-experience-field', fieldLabel(key)));
          return h('div', { key: 'evidence-form', className: 'wb-form', 'data-engram-experience-form': 'evidence', 'data-engram-node': item.id },
            h('h4', null, tr('experience.evidence.title', { title: item.title || item.id })),
            sources.length === 0 ? h('div', { className: 'wb-meta', 'data-engram-experience-no-sources': '' }, tr('inbox.sourceMissingInline')) : null,
            ...(sources.length === 0 ? [] : [select('sourceId', sources.map((source) => h('option', { key: source.id, value: source.id }, source.title || source.uri || source.id)), tr('inbox.evidence.sourceLabel'))]),
            select('stance', ['supports', 'contradicts', 'context'].map((value) => h('option', { key: value, value }, tr('stance.' + value))), tr('inbox.evidence.chooseStance')),
            ...fieldTree,
            h('div', { className: 'wb-form-actions' },
              h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy || !expForm.sourceId, 'data-engram-command': 'experience.attachEvidence', 'data-engram-node': item.id, onClick: async () => { const input = { nodeId: item.id, sourceId: expForm.sourceId, stance: expForm.stance }; if (String(expForm.excerpt || '').trim()) input.excerpt = String(expForm.excerpt).trim(); if (String(expForm.independenceKey || '').trim()) input.independenceKey = String(expForm.independenceKey).trim(); if (String(expForm.actor || '').trim()) input.actor = String(expForm.actor).trim(); const ok = await onCommand('experience.attachEvidence', input); if (ok) setExpForm(null); } }, tr('experience.evidence.save')),
              h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-command': 'experience.attachEvidence.cancel', onClick: () => setExpForm(null) }, tr('inbox.form.cancel')),
              sources.length === 0 ? h('button', { type: 'button', className: 'ew-btn', disabled: busy, 'data-engram-experience-action': 'source', 'data-engram-node': item.id, onClick: () => openForm('source', item) }, tr('inbox.addSource')) : null));
        }
        const fieldLabel = (key) => tr(key === 'note' ? 'experience.outcome.note' : 'experience.evidence.actor');
        return h('div', { key: 'outcome-form', className: 'wb-form', 'data-engram-experience-form': 'outcome', 'data-engram-node': item.id },
          h('h4', null, tr('experience.outcome.title', { title: item.title || item.id })),
          h('label', { className: 'wb-field' }, h('span', null, tr('experience.outcome.label')), h('select', { value: expForm.outcome || 'helped', 'data-engram-experience-field': 'outcome', onChange: (event) => setExpForm({ ...expForm, outcome: event && event.target ? event.target.value : 'helped' }) }, ...['helped', 'hurt', 'neutral'].map((value) => h('option', { key: value, value }, tr('outcome.' + value))))),
          textField(expForm, 'note', fieldLabel('note'), true, 'data-engram-experience-field', tr('experience.outcome.note')),
          textField(expForm, 'actor', fieldLabel('actor'), false, 'data-engram-experience-field', tr('experience.evidence.actor')),
          h('div', { className: 'wb-form-actions' },
            h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy || !expForm.outcome, 'data-engram-command': 'experience.recordOutcome', 'data-engram-node': item.id, onClick: async () => { const input = { nodeId: item.id, outcome: expForm.outcome }; if (String(expForm.note || '').trim()) input.note = String(expForm.note).trim(); if (String(expForm.actor || '').trim()) input.actor = String(expForm.actor).trim(); const ok = await onCommand('experience.recordOutcome', input); if (ok) setExpForm(null); } }, tr('experience.outcome.save')),
            h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-command': 'experience.recordOutcome.cancel', onClick: () => setExpForm(null) }, tr('inbox.form.cancel'))));
      };
      const renderLibrary = () => {
        if (expItems.length === 0) return h('div', { className: 'wb-empty', 'data-engram-experience-empty': '' }, h('strong', null, tr('experience.empty')), tr('inbox.empty.libraryBody'));
        const list = h('div', { className: 'wb-list', 'data-engram-experience-manager': '' },
          h('div', { className: 'wb-list-head' }, h('span', null, tr('inbox.libraryTitle')), h('span', null, String(totalExp))),
          h('div', { 'data-engram-experience-items': '' }, ...expItems.map((item) => h('button', { key: item.id, type: 'button', className: 'wb-row', disabled: busy, 'data-engram-experience-item': item.id, 'aria-pressed': selExp && selExp.id === item.id ? 'true' : 'false', onClick: () => chooseExp(item.id) },
            h('span', { className: 'wb-row-title' }, item.title || item.id),
            h('span', { className: 'wb-row-meta' }, wbStatePill(item.state), h('span', { 'data-engram-experience-counts': item.id }, tr('inbox.evidenceCountLabel', { evidence: item.evidenceCount ?? 0, feedback: item.feedbackCount ?? 0 })), h('span', null, formatTime(item.updatedAt)))))));
        if (!selExp) return list;
        const item = selExp; const isEditing = !!expForm && (expForm.type === 'source' || expForm.nodeId === item.id);
        const formVisible = isEditing;
         const sourceNodes = sources.map((source) => h('div', { key: source.id, className: 'wb-source-item', 'data-engram-source': source.id }, h('span', { style: { fontWeight: 600 } }, source.title || source.uri || source.id), h('span', { className: 'wb-mono' }, [source.kind, source.uri].filter(Boolean).join(' · ')), h('span', { className: 'wb-meta' }, formatTime(source.createdAt))));
         const sourceBlock = h('details', { className: 'wb-sources', 'data-engram-experience-sources': '' }, h('summary', null, tr('inbox.sources.heading', { count: sources.length })), sources.length === 0 ? h('div', { className: 'wb-meta' }, tr('inbox.sources.none')) : h('div', null, ...sourceNodes));
         const actionRow = h('div', { className: 'wb-inline', style: { marginTop: '14px' } },
           h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy, 'data-engram-experience-action': 'evidence', 'data-engram-node': item.id, onClick: () => openForm('evidence', item) }, tr('experience.addEvidence')),
           h('button', { type: 'button', className: 'ew-btn', disabled: busy, 'data-engram-experience-action': 'outcome', 'data-engram-node': item.id, onClick: () => openForm('outcome', item) }, tr('experience.addOutcome')),
           h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-experience-action': 'source', 'data-engram-node': item.id, onClick: () => openForm('source', item) }, tr('inbox.addSource')));
         const detailBody = h('div', { className: 'wb-detail-body' },
           h('div', { className: 'wb-quote', 'data-engram-experience-excerpt': '' }, item.excerpt || tr('wb.common.noExcerpt')),
           InboxEvidence({ item, sources }), actionRow, formVisible ? renderExpForm(item) : null, commandError ? h('div', { className: 'wb-notice wb-error', role: 'alert', 'data-engram-experience-error': item.id, style: { marginTop: '10px' } }, commandError) : null, sourceBlock);
         const detailHead = h('div', { className: 'wb-detail-head' },
           h('div', { style: { minWidth: 0 } }, h('p', { className: 'wb-eyebrow' }, ShapeGlyph({ typeId: 'experience.lesson', size: 15 }), ' ', typeText('experience.lesson')), h('h3', { className: 'wb-detail-title' }, item.title || item.id),
             h('div', { className: 'wb-meta-row' }, h('span', { className: 'wb-pill wb-pill-quiet', 'data-engram-experience-theme': item.id }, wbThemeDot(item.themeId, item.theme), item.theme || tr('wb.common.uncategorized')), wbStatePill(item.state), h('span', { className: 'wb-mono' }, '#' + String(item.revision)), h('span', null, formatTime(item.updatedAt)))),
           null);
         const detail = h('article', { className: 'wb-detail', 'data-engram-experience-detail': item.id }, detailHead, detailBody);
         return h('div', { className: 'wb-split wb-review-split' }, list, detail);
      };
      return h('div', { className: 'wb-page', 'data-engram-inbox': '', 'data-engram-inbox-mode': mode, 'aria-busy': busy ? 'true' : 'false' },
        WbPageHeader({ eyebrow: tr('inbox.eyebrow'), title: tr('workbench.inbox'), lead: tr('inbox.lead'), children: null }),
        h('div', { className: 'wb-inline', style: { alignItems: 'flex-start', gap: '12px' } },
          h('div', { className: 'ew-segments', role: 'tablist', 'aria-label': tr('workbench.inbox') },
            h('button', { type: 'button', role: 'tab', className: 'ew-segment', disabled: busy, 'aria-selected': mode === 'pending' ? 'true' : 'false', 'data-engram-inbox-tab': 'pending', onClick: () => switchMode('pending') }, tr('inbox.tab.pending', { count: totalPending })),
            h('button', { type: 'button', role: 'tab', className: 'ew-segment', disabled: busy, 'aria-selected': mode === 'library' ? 'true' : 'false', 'data-engram-inbox-tab': 'library', onClick: () => switchMode('library') }, tr('inbox.tab.library', { count: totalExp })),
            rulesDir ? h('button', { type: 'button', role: 'tab', className: 'ew-segment', disabled: busy, 'aria-selected': mode === 'rules' ? 'true' : 'false', 'data-engram-inbox-tab': 'rules', onClick: () => switchMode('rules') }, tr('inbox.tab.rules', { count: ruleTotal })) : null),
          items.length !== totalPending && mode === 'pending' ? h('span', { className: 'wb-meta' }, tr('inbox.truncated', { shown: items.length, total: totalPending })) : null),
        mode === 'pending' ? h('div', { style: { display: 'grid', gap: '14px', minWidth: 0 } },
          h('div', { className: 'wb-toolbar' }, h('div', { className: 'wb-chips' }, ...typeFilters.map(([key, label, count]) => h('button', { key, type: 'button', className: 'wb-chip', 'aria-pressed': filter === key ? 'true' : 'false', 'data-engram-inbox-filter': key, onClick: () => chooseFilter(key) }, label + ' ' + count)))),
          renderPending()) : mode === 'library' ? renderLibrary() : renderRules());
    }

    function TracePanel({ data }) {
      const useState = React.useState || ((v) => [v, function () {}]);
      const tabState = useState('runs'); const tab = tabState[0]; const setTab = tabState[1];
      const runStatusState = useState('all'); const runStatus = runStatusState[0]; const setRunStatus = runStatusState[1];
      const runKindState = useState('all'); const runKind = runKindState[0]; const setRunKind = runKindState[1];
      const runRangeState = useState('all'); const runRange = runRangeState[0]; const setRunRange = runRangeState[1];
      const runQueryState = useState(''); const runQuery = runQueryState[0]; const setRunQuery = runQueryState[1];
      const runChosenState = useState(null); const runChosen = runChosenState[0]; const setRunChosen = runChosenState[1];
      const eventTypeState = useState('all'); const eventType = eventTypeState[0]; const setEventType = eventTypeState[1];
      const eventProcState = useState('all'); const eventProc = eventProcState[0]; const setEventProc = eventProcState[1];
      const eventQueryState = useState(''); const eventQuery = eventQueryState[0]; const setEventQuery = eventQueryState[1];
      const eventRangeState = useState('all'); const eventRange = eventRangeState[0]; const setEventRange = eventRangeState[1];
      const eventChosenState = useState(null); const eventChosen = eventChosenState[0]; const setEventChosen = eventChosenState[1];
      const runs = Array.isArray(data.runs) ? data.runs : [];
      const outbox = Array.isArray(data.outbox) ? data.outbox : [];
      const totals = data.totals && typeof data.totals === 'object' ? data.totals : null;
      const totalRuns = totals && Number.isFinite(totals.runs) ? totals.runs : runs.length;
      const totalOutbox = totals && Number.isFinite(totals.outbox) ? totals.outbox : outbox.length;
      const pendingOutbox = totals && Number.isFinite(totals.pendingOutbox) ? totals.pendingOutbox : outbox.filter((row) => row.processedAt === null || row.processedAt === undefined).length;
      const now = Date.now();
      const inRange = (iso, range) => { if (range === 'all') return true; const ts = Date.parse(iso || ''); if (!Number.isFinite(ts)) return false; return now - ts <= (range === '24h' ? 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000); };
      const statusLabel = (status) => ['succeeded', 'failed', 'running'].includes(status) ? tr('trace.status.' + status) : String(status || tr('common.unknown'));
      const runStatusTone = (status) => status === 'failed' ? ' wb-pill-danger' : status === 'succeeded' ? ' wb-pill-accent' : ' wb-pill-quiet';
      const durationOf = (run) => { const start = Date.parse(run.startedAt || ''); if (!Number.isFinite(start)) return null; const end = run.endedAt ? Date.parse(run.endedAt) : NaN; return Number.isFinite(end) && end >= start ? end - start : null; };
      const eventTypeLabel = (type) => { const key = 'trace.eventType.' + type; const label = tr(key); return label === key ? String(type || tr('common.unknown')).replace(/[._]/g, ' ') : label; };
      const kindOptions = [...new Set(runs.map((run) => String(run.kind || '')).filter(Boolean))].sort();
      const runStatuses = ['all', 'succeeded', 'failed', 'running'];
      const runNeedle = runQuery.trim().toLowerCase();
      const runsVisible = runs.filter((run) => (runStatus === 'all' || run.status === runStatus) && (runKind === 'all' || run.kind === runKind) && inRange(run.startedAt, runRange) && (!runNeedle || String(run.id || '').toLowerCase().includes(runNeedle)));
      const selectedRun = runsVisible.find((run) => run.id === runChosen) || runsVisible[0] || null;
      const eventTypes = [...new Set(outbox.map((row) => String(row.eventType || '')).filter(Boolean))].sort();
      const eventNeedle = eventQuery.trim().toLowerCase();
      const eventProcOf = (row) => row.processedAt === null || row.processedAt === undefined ? 'pending' : 'processed';
      const outboxVisible = outbox.filter((row) => (eventType === 'all' || row.eventType === eventType) && (eventProc === 'all' || eventProcOf(row) === eventProc) && inRange(row.createdAt, eventRange) && (!eventNeedle || String(row.subjectId || '').toLowerCase().includes(eventNeedle)));
      const selectedEvent = outboxVisible.find((row) => row.id === eventChosen) || outboxVisible[0] || null;
      const clearRunFilters = () => { setRunStatus('all'); setRunKind('all'); setRunRange('all'); setRunQuery(''); };
      const clearEventFilters = () => { setEventType('all'); setEventProc('all'); setEventRange('all'); setEventQuery(''); };
      const renderRunRow = (run) => { const ms = durationOf(run); return h('button', { key: run.id, type: 'button', className: 'wb-row', 'data-engram-run': run.id, 'aria-pressed': selectedRun && selectedRun.id === run.id ? 'true' : 'false', onClick: () => setRunChosen(run.id) },
        h('span', { className: 'wb-row-title' }, String(run.kind || tr('common.unknown'))),
        h('span', { className: 'wb-row-desc', style: { WebkitLineClamp: '1' } }, formatTime(run.startedAt) + ' → ' + (run.endedAt ? formatTime(run.endedAt) : tr('trace.runningNow'))),
        h('span', { className: 'wb-row-meta' }, h('span', { className: 'wb-pill ' + runStatusTone(run.status) }, statusLabel(run.status)), h('span', { 'data-engram-run-row-duration': ms === null ? (run.endedAt ? 'none' : 'running') : String(ms) }, ms === null ? (run.endedAt ? tr('common.notAvailable') : tr('trace.runningNow')) : String(ms) + ' ms'), run.error ? h('span', { className: 'wb-pill wb-pill-danger' }, tr('trace.errorBlock')) : null)); };
      const renderEventRow = (row) => { const proc = eventProcOf(row); return h('button', { key: row.id, type: 'button', className: 'wb-row', 'data-engram-outbox-event': String(row.id), 'aria-pressed': selectedEvent && String(selectedEvent.id) === String(row.id) ? 'true' : 'false', onClick: () => setEventChosen(row.id) },
        h('span', { className: 'wb-row-title' }, eventTypeLabel(row.eventType), h('span', { className: 'wb-mono', style: { marginLeft: '6px', fontWeight: 400 } }, String(row.eventType || ''))),
        h('span', { className: 'wb-row-desc', style: { WebkitLineClamp: '1' } }, String(row.subjectId || '') + ' · ' + tr('trace.revision', { revision: row.revision === null || row.revision === undefined ? '—' : row.revision })),
        h('span', { className: 'wb-row-meta' }, h('span', { className: 'wb-pill ' + (proc === 'pending' ? 'wb-pill-accent' : 'wb-pill-quiet') }, tr('trace.processing.' + proc)), h('span', { 'data-engram-outbox-row-processed': proc }, proc === 'pending' ? tr('trace.notProcessed') : tr('trace.processed') + ' ' + formatTime(row.processedAt)), h('span', { className: 'wb-meta', 'data-engram-outbox-row-created': '' }, tr('trace.created') + ' ' + formatTime(row.createdAt)))); };
      const renderRunDetail = () => {
        if (!selectedRun) return h('div', { className: 'wb-empty', 'data-engram-run-detail-empty': 'choose' }, tr('trace.selectRun'));
        const r = selectedRun; const ms = durationOf(r);
        const cursorsExposed = Object.prototype.hasOwnProperty.call(r, 'cursorBefore') || Object.prototype.hasOwnProperty.call(r, 'cursorAfter');
        const sameCursor = JSON.stringify(r.cursorBefore) === JSON.stringify(r.cursorAfter);
        const statsVal = r.stats; const hasStats = statsVal !== null && statsVal !== undefined;
        const itemMetrics = hasStats && typeof statsVal === 'object' && !Array.isArray(statsVal) && statsVal.items && typeof statsVal.items === 'object' ? Object.entries(statsVal.items).filter((pair) => typeof pair[1] === 'number') : [];
        return h('article', { className: 'wb-detail', 'data-engram-run-detail': r.id },
          h('div', { className: 'wb-detail-head' },
            h('div', { style: { minWidth: 0 } }, h('p', { className: 'wb-eyebrow' }, tr('trace.detail.run')), h('h3', { className: 'wb-detail-title' }, String(r.kind || tr('common.unknown'))), h('div', { className: 'wb-mono' }, String(r.id || ''))),
            h('span', { className: 'wb-pill ' + runStatusTone(r.status) }, statusLabel(r.status))),
          h('div', { className: 'wb-two-col', style: { marginTop: '16px' } },
            h('div', { className: 'wb-meta-item' }, h('span', { className: 'wb-meta-label' }, tr('trace.started')), h('div', { className: 'wb-meta' }, formatTime(r.startedAt))),
            h('div', { className: 'wb-meta-item' }, h('span', { className: 'wb-meta-label' }, tr('trace.ended')), h('div', { className: 'wb-meta' }, r.endedAt ? formatTime(r.endedAt) : tr('trace.runningNow'))),
            h('div', { className: 'wb-meta-item' }, h('span', { className: 'wb-meta-label' }, tr('trace.duration')), h('div', { className: 'wb-meta', 'data-engram-run-duration': ms === null ? '' : String(ms) }, ms === null ? tr('common.notAvailable') : String(ms) + ' ms'))),
          r.error ? h('section', { className: 'wb-block', 'data-engram-run-error': '' }, h('h4', { className: 'wb-block-title' }, tr('trace.errorBlock')), h('div', { className: 'wb-notice wb-error', role: 'alert', style: { whiteSpace: 'pre-wrap' } }, String(r.error))) : null,
          cursorsExposed ? h('section', { className: 'wb-block', 'data-engram-run-cursors': '' },
            h('div', { className: 'wb-inline', style: { marginBottom: '8px', gap: '8px' } }, h('h4', { className: 'wb-block-title', style: { margin: 0 } }, tr('trace.cursor')), h('span', { className: 'wb-pill wb-pill-quiet', 'data-engram-run-cursor': sameCursor ? 'same' : 'moved' }, tr(sameCursor ? 'trace.cursor.same' : 'trace.cursor.moved'))),
            h('div', { className: 'wb-cursor-grid' },
              h('div', { className: 'wb-cursor-box' }, h('h5', null, tr('trace.cursor.before')), wbJsonTree(r.cursorBefore, 'before')),
              h('div', { className: 'wb-cursor-box' }, h('h5', null, tr('trace.cursor.after')), wbJsonTree(r.cursorAfter, 'after')))) : null,
          h('section', { className: 'wb-block', 'data-engram-run-stats': '' },
            h('h4', { className: 'wb-block-title' }, tr('trace.stats')),
            !hasStats ? h('div', { className: 'wb-meta' }, tr('trace.stats.empty')) : h('div', null,
              itemMetrics.length ? h('div', { className: 'wb-metrics' }, ...itemMetrics.map((pair) => { const key = 'trace.metric.' + pair[0]; const label = tr(key) === key ? pair[0] : tr(key); return h('div', { key: pair[0], className: 'wb-metric' }, h('strong', null, String(pair[1])), label); })) : null,
              wbJsonTree(statsVal, 'stats'),
              h('details', { className: 'wb-details', 'data-engram-run-raw': '' }, h('summary', null, tr('trace.rawStats')), h('pre', { className: 'wb-json-code' }, JSON.stringify(statsVal, null, 2))))));
      };
      const renderEventDetail = () => {
        if (!selectedEvent) return h('div', { className: 'wb-empty', 'data-engram-outbox-detail-empty': 'choose' }, tr('trace.selectEvent'));
        const e = selectedEvent; const proc = eventProcOf(e); const hasPayload = e.payload !== undefined && e.payload !== null;
        return h('article', { className: 'wb-detail', 'data-engram-outbox-detail': String(e.id) },
          h('div', { className: 'wb-detail-head' },
            h('div', { style: { minWidth: 0 } }, h('p', { className: 'wb-eyebrow' }, tr('trace.detail.event')), h('h3', { className: 'wb-detail-title' }, eventTypeLabel(e.eventType) + ' · ' + String(e.eventType || tr('common.unknown'))), h('div', { className: 'wb-mono' }, String(e.id))),
            h('span', { className: 'wb-pill ' + (proc === 'pending' ? 'wb-pill-accent' : 'wb-pill-quiet') }, tr('trace.processing.' + proc))),
          h('div', { className: 'wb-two-col', style: { marginTop: '16px' } },
            h('div', { className: 'wb-meta-item' }, h('span', { className: 'wb-meta-label' }, tr('trace.subject')), h('div', { className: 'wb-mono' }, String(e.subjectId || ''))),
            h('div', { className: 'wb-meta-item' }, h('span', { className: 'wb-meta-label' }, tr('trace.revision', { revision: '' }).trim()), h('div', { className: 'wb-meta', 'data-engram-outbox-revision': e.revision === null || e.revision === undefined ? 'none' : String(e.revision) }, e.revision === null || e.revision === undefined ? '—' : '#' + String(e.revision))),
            h('div', { className: 'wb-meta-item' }, h('span', { className: 'wb-meta-label' }, tr('trace.created')), h('div', { className: 'wb-meta' }, formatTime(e.createdAt))),
            h('div', { className: 'wb-meta-item' }, h('span', { className: 'wb-meta-label' }, tr('trace.processed')), h('div', { className: 'wb-meta', 'data-engram-outbox-processed': proc }, proc === 'pending' ? tr('trace.notProcessed') : formatTime(e.processedAt)))),
          h('section', { className: 'wb-block', 'data-engram-outbox-payload': String(e.id) },
            h('h4', { className: 'wb-block-title' }, tr('trace.payload')),
            !hasPayload ? h('div', { className: 'wb-meta' }, tr('trace.payload.empty')) : h('div', null,
              e.payload && typeof e.payload === 'object' ? wbJsonTree(e.payload, 'payload') : h('div', { className: 'wb-json-string' }, String(e.payload)),
              h('details', { className: 'wb-details', 'data-engram-outbox-raw': '' }, h('summary', null, tr('trace.rawPayload')), h('pre', { className: 'wb-json-code' }, JSON.stringify(e.payload, null, 2))))));
      };
      const statusChips = runStatuses.map((key) => h('button', { key, type: 'button', className: 'wb-chip', 'aria-pressed': runStatus === key ? 'true' : 'false', 'data-engram-run-status': key, onClick: () => setRunStatus(key) }, key === 'all' ? tr('trace.filter.all') : tr('trace.status.' + key)));
      const procChips = ['all', 'pending', 'processed'].map((key) => h('button', { key, type: 'button', className: 'wb-chip', 'aria-pressed': eventProc === key ? 'true' : 'false', 'data-engram-outbox-status': key, onClick: () => setEventProc(key) }, tr('trace.processing.' + key)));
      return h('div', { className: 'wb-page', 'data-engram-trace': '' },
        WbPageHeader({ eyebrow: tr('trace.eyebrow'), title: tr('workbench.runtime-trace'), lead: tr('trace.lead'), children: [h('span', { key: 'asof', className: 'wb-meta', 'data-engram-trace-generated': '' }, tr('trace.asOf', { time: formatTime(data.generatedAt) })), h('span', { key: 'sum', className: 'wb-pill' }, tr('trace.summary', { runs: totalRuns, outbox: totalOutbox, pending: pendingOutbox })), h('span', { key: 'ro', className: 'wb-pill wb-pill-quiet' }, tr('wb.common.readonly'))] }),
        h('div', { className: 'wb-inline', style: { alignItems: 'flex-start', gap: '12px' } },
          h('div', { className: 'ew-segments', role: 'tablist', 'aria-label': tr('workbench.runtime-trace') },
            h('button', { type: 'button', role: 'tab', className: 'ew-segment', 'aria-selected': tab === 'runs' ? 'true' : 'false', 'data-engram-trace-tab': 'runs', onClick: () => setTab('runs') }, tr('trace.tab.runs', { count: totalRuns })),
            h('button', { type: 'button', role: 'tab', className: 'ew-segment', 'aria-selected': tab === 'outbox' ? 'true' : 'false', 'data-engram-trace-tab': 'outbox', onClick: () => setTab('outbox') }, tr('trace.tab.outbox', { count: totalOutbox }))),
          h('span', { className: 'wb-meta' }, tr('trace.window', { shown: tab === 'runs' ? runs.length : outbox.length }))),
        tab === 'runs' ? h('div', { style: { display: 'grid', gap: '14px', minWidth: 0 } },
          h('div', { className: 'wb-toolbar' },
            h('div', { className: 'wb-chips' }, ...statusChips),
            h('select', { className: 'wb-select', 'aria-label': tr('trace.kind'), 'data-engram-run-kind': '', value: runKind, onChange: (event) => setRunKind(event && event.target ? event.target.value : 'all') }, h('option', { value: 'all' }, tr('trace.kind.all')), ...kindOptions.map((kind) => h('option', { key: kind, value: kind }, kind))),
            h('select', { className: 'wb-select', 'aria-label': tr('trace.range.all'), 'data-engram-run-range': '', value: runRange, onChange: (event) => setRunRange(event && event.target ? event.target.value : 'all') }, ...['all', '24h', '7d'].map((key) => h('option', { key, value: key }, tr('trace.range.' + key)))),
            h('input', { type: 'search', className: 'wb-search', value: runQuery, 'data-engram-run-query': '', placeholder: tr('trace.searchRuns'), 'aria-label': tr('trace.searchRuns'), onChange: (event) => setRunQuery(event && event.target ? event.target.value : '') })),
          runs.length === 0 ? h('div', { className: 'wb-empty', 'data-engram-run-empty': 'all' }, h('strong', null, tr('trace.empty.runs')), tr('trace.empty.runsBody')) : h('div', { className: 'wb-split wb-trace-split' },
            h('div', { className: 'wb-list', 'data-engram-run-list': '' }, h('div', { className: 'wb-list-head' }, h('span', null, tr('trace.list.runs')), h('span', null, String(runsVisible.length))), runsVisible.length === 0 ? h('div', { className: 'wb-list-empty', 'data-engram-run-empty': 'filter' }, tr('trace.empty.filter'), ' ', h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', 'data-engram-run-clear': '', onClick: clearRunFilters }, tr('wb.common.clearFilters'))) : runsVisible.map(renderRunRow)),
            renderRunDetail())) : h('div', { style: { display: 'grid', gap: '14px', minWidth: 0 } },
          h('div', { className: 'wb-toolbar' },
            h('div', { className: 'wb-chips' }, ...procChips),
            h('select', { className: 'wb-select', 'aria-label': tr('trace.eventType.all'), 'data-engram-outbox-type': '', value: eventType, onChange: (event) => setEventType(event && event.target ? event.target.value : 'all') }, h('option', { value: 'all' }, tr('trace.eventType.all')), ...eventTypes.map((type) => h('option', { key: type, value: type }, type))),
            h('select', { className: 'wb-select', 'aria-label': tr('trace.range.all'), 'data-engram-outbox-range': '', value: eventRange, onChange: (event) => setEventRange(event && event.target ? event.target.value : 'all') }, ...['all', '24h', '7d'].map((key) => h('option', { key, value: key }, tr('trace.range.' + key)))),
            h('input', { type: 'search', className: 'wb-search', value: eventQuery, 'data-engram-outbox-query': '', placeholder: tr('trace.searchOutbox'), 'aria-label': tr('trace.searchOutbox'), onChange: (event) => setEventQuery(event && event.target ? event.target.value : '') })),
          outbox.length === 0 ? h('div', { className: 'wb-empty', 'data-engram-outbox-empty': 'all' }, h('strong', null, tr('trace.empty.outbox')), tr('trace.empty.outboxBody')) : h('div', { className: 'wb-split wb-trace-split' },
            h('div', { className: 'wb-list', 'data-engram-outbox-list': '' }, h('div', { className: 'wb-list-head' }, h('span', null, tr('trace.list.outbox')), h('span', null, String(outboxVisible.length))), outboxVisible.length === 0 ? h('div', { className: 'wb-list-empty', 'data-engram-outbox-empty': 'filter' }, tr('trace.empty.filter'), ' ', h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', 'data-engram-outbox-clear': '', onClick: clearEventFilters }, tr('wb.common.clearFilters'))) : outboxVisible.map(renderEventRow)),
            renderEventDetail())));
    }

    function wbStateText(state) { const key = 'wb.state.' + state; const translated = tr(key); return translated === key ? String(state || tr('common.unknown')) : translated; }
    function wbStatePill(state) { const tone = state === 'active' || state === 'verified' ? 'wb-pill-accent' : (state === 'draft' ? 'wb-pill' : 'wb-pill-quiet'); return h('span', { className: 'wb-pill ' + tone }, wbStateText(state)); }
    function wbThemeDot(themeId, theme) { const color = engramThemeColor(themeId || ('theme:' + String(theme || ''))); return h('span', { 'aria-hidden': 'true', className: 'wb-theme-dot', 'data-engram-theme-dot': '', style: { background: color } }); }
    function wbJsonTree(value, key) {
      if (value === null) return h('span', { key, className: 'wb-json-null' }, tr('trace.cursor.null'));
      if (value === undefined) return h('span', { key, className: 'wb-json-null' }, tr('common.notAvailable'));
      if (Array.isArray(value)) {
        if (value.length === 0) return h('span', { key, className: 'wb-json-empty' }, '[]');
        return h('ol', { key, className: 'wb-json-array' }, ...value.map((item, i) => h('li', { key: 'i' + i }, wbJsonTree(item, 'v' + i))));
      }
      if (typeof value === 'object') {
        const entries = Object.entries(value);
        if (entries.length === 0) return h('span', { key, className: 'wb-json-empty' }, '{}');
        return h('dl', { key, className: 'wb-json-object' }, ...entries.map((pair) => h('div', { key: pair[0], className: 'wb-json-row' }, h('dt', null, pair[0]), h('dd', null, wbJsonTree(pair[1], pair[0])))));
      }
      if (typeof value === 'number') return h('span', { key, className: 'wb-json-number' }, String(value));
      if (typeof value === 'boolean') return h('span', { key, className: 'wb-json-boolean' }, String(value));
      return h('span', { key, className: 'wb-json-string' }, String(value));
    }
    function ShapeGlyph({ typeId, shape, size = 16, mode = 'auto', compact = false, tone, color, themeId }) {
      const visual = engramTypeVisual(typeId);
      const resolvedShape = typeof shape === 'string' && engramHasOwn(ENGRAM_TYPE_VISUAL.geometries, shape) ? shape : visual.geometry;
      const effectiveMode = resolvedShape === 'flat' || mode === 'flat' ? 'flat' : mode === 'geometry' ? 'geometry' : ((size >= 20 && !compact) ? 'geometry' : 'flat');
      const stroke = tone || color || 'currentColor';
      const common = { fill: 'none', stroke, strokeWidth: 1.6, strokeLinejoin: 'round', strokeLinecap: 'round' };
      const iconPaths = (ENGRAM_TYPE_VISUAL.icons[visual.icon] || ENGRAM_TYPE_VISUAL.icons.dot).paths;
      let inner;
      if (effectiveMode === 'geometry') {
        if (resolvedShape === 'dodecahedron') inner = [h('polygon', { key: 'o', points: '12,2.2 21,8.3 17.8,19.8 6.2,19.8 3,8.3', ...common }), h('polygon', { key: 'p', points: '12,6.4 16.8,10.1 15,15.8 9,15.8 7.2,10.1', ...common })];
        else if (resolvedShape === 'octahedron') inner = [h('polygon', { key: 'o', points: '12,2.5 20.5,12 12,21.5 3.5,12', ...common }), h('path', { key: 'p', d: 'M12 2.5V21.5M3.5 12H20.5', ...common })];
        else if (resolvedShape === 'cube') inner = [h('path', { key: 'o', d: 'M12 2.4L20.2 6.8V17.2L12 21.6L3.8 17.2V6.8Z', ...common }), h('path', { key: 'p', d: 'M3.8 6.8L12 11.2L20.2 6.8M12 11.2V21.6', ...common })];
        else if (resolvedShape === 'icosahedron') inner = [h('polygon', { key: 'o', points: '12,2.2 20.5,7 20.5,17 12,21.8 3.5,17 3.5,7', ...common }), h('path', { key: 'p', d: 'M3.5 7L12 11.2L20.5 7M3.5 17L12 11.2L20.5 17M12 11.2V21.8', ...common })];
        else if (resolvedShape === 'tetrahedron') inner = [h('polygon', { key: 'o', points: '12,2.3 21.2,20 2.8,20', ...common }), h('path', { key: 'p', d: 'M12 2.3V13.4M2.8 20L12 13.4M21.2 20L12 13.4', ...common })];
        else inner = [h('circle', { key: 'o', cx: 12, cy: 12, r: 8.8, ...common }), h('circle', { key: 'h', cx: 12, cy: 12, r: 6.2, ...common })];
        inner = [...inner, engramIconGlyph(visual.icon, 9, { key: 'badge', x: 13.4, y: 13.4, width: 9, height: 9, className: 'wb-shape-badge', style: { color: stroke } })];
      } else {
        inner = iconPaths.map((d, index) => h('path', { key: 'i' + index, d, ...common, strokeWidth: 1.5 }));
      }
      return h('svg', { className: 'wb-shape', width: size, height: size, viewBox: '0 0 24 24', 'data-engram-shape': resolvedShape, 'data-engram-level': visual.levelId || 'flat', 'data-engram-visual-mode': effectiveMode, 'aria-hidden': 'true', style: { color: stroke }, focusable: 'false' }, ...inner);
    }
    function WbPageHeader({ eyebrow, title, lead, children }) {
      return h('header', { className: 'wb-head' },
        h('div', { style: { minWidth: 0 } }, eyebrow ? h('p', { className: 'wb-eyebrow' }, eyebrow) : null, h('h2', { className: 'wb-title' }, title), lead ? h('p', { className: 'wb-lead' }, lead) : null),
        children ? h('div', { className: 'wb-headmeta' }, children) : null);
    }
    function WbRetry({ label, onRetry, attrs }) { return h('button', { type: 'button', className: 'ew-btn', ...(attrs || {}), onClick: onRetry }, label || tr('ui.retry')); }
    function WbPageError({ error, onRetry }) {
      return h('div', { className: 'wb-error wb-notice', role: 'alert', 'data-engram-view-error': '' },
        h('p', { className: 'wb-error-title' }, tr('wb.error.title')),
        h('div', null, String(error || '')),
        h('div', { className: 'wb-inline', style: { marginTop: '10px' } }, WbRetry({ onRetry })));
    }
    function WbSkeleton({ active, title }) {
      return h('div', { className: 'wb-page', 'data-engram-loading': active || 'true', 'aria-busy': 'true' },
        WbPageHeader({ title: title || '' }),
        h('div', { className: 'wb-skel-card' }, h('div', { className: 'wb-skel', style: { width: '24%', height: '14px' } }), h('div', { className: 'wb-skel', style: { width: '45%', height: '22px' } }), h('div', { className: 'wb-skel', style: { width: '72%' } })),
        h('div', { className: 'wb-split' }, h('div', { className: 'wb-skel-card' }, h('div', { className: 'wb-skel' }), h('div', { className: 'wb-skel', style: { width: '74%' } }), h('div', { className: 'wb-skel', style: { width: '86%' } })), h('div', { className: 'wb-skel-card' }, h('div', { className: 'wb-skel', style: { width: '52%' } }), h('div', { className: 'wb-skel' }), h('div', { className: 'wb-skel', style: { width: '82%' } }))),
        h('span', { className: 'wb-meta' }, tr('wb.loading')));
    }

    function ControlsPanel({ data, busy, onCommand, focusId = null, onFocusConsumed = () => {} }) {
      const useState = React.useState || ((v) => [v, function () {}]);
      const useEffect = React.useEffect || function () {};
      const queryState = useState(''); const query = queryState[0]; const setQuery = queryState[1];
      const filterState = useState('all'); const filter = filterState[0]; const setFilter = filterState[1];
      const collapsedState = useState({}); const collapsed = collapsedState[0] && typeof collapsedState[0] === 'object' ? collapsedState[0] : {}; const setCollapsed = collapsedState[1];
      const switches = Array.isArray(data.switches) ? data.switches : [];
      const byId = new Map(switches.map((sw) => [sw.id, sw]));
      const requestedOf = (sw) => sw.override === true || sw.override === false ? sw.override === true : (typeof sw.default === 'boolean' ? sw.default : sw.enabled === true);
      const depsOf = (sw) => Array.isArray(sw.dependsOn) ? sw.dependsOn : [];
      const blockedOf = (sw) => depsOf(sw).filter((dep) => { const target = byId.get(dep); return !target || target.enabled !== true; });
      const stateOf = (sw) => { const requested = requestedOf(sw); if (sw.enabled === true) return 'active'; if (requested) return 'blocked'; return sw.override === false ? 'offManual' : 'offDefault'; };
      const stateText = (sw) => tr('controls.state.' + stateOf(sw));
      const overridden = switches.filter((sw) => sw.override !== null && sw.override !== undefined).length;
      const counts = { all: switches.length, active: 0, off: 0, blocked: 0, overridden };
      for (const sw of switches) { const state = stateOf(sw); if (state === 'active') counts.active += 1; else if (state === 'blocked') counts.blocked += 1; else counts.off += 1; }
      const defs = [['all', 'controls.filter.all'], ['active', 'controls.filter.active'], ['off', 'controls.filter.off'], ['blocked', 'controls.filter.blocked'], ['overridden', 'controls.filter.overridden']];
      const needle = query.trim().toLowerCase();
      const matchesQuery = (sw) => { if (!needle) return true; const effect = sw.effect && typeof sw.effect === 'object' ? sw.effect : {}; return [sw.id, sw.title, sw.owner, effect.frontend, effect.backend, ...depsOf(sw)].some((v) => typeof v === 'string' && v.toLowerCase().includes(needle)); };
      const matchesFilter = (sw) => filter === 'all' ? true : filter === 'overridden' ? (sw.override !== null && sw.override !== undefined) : filter === 'off' ? stateOf(sw).startsWith('off') : stateOf(sw) === filter;
      const visible = switches.filter((sw) => matchesQuery(sw) && matchesFilter(sw));
      const otherGroup = tr('controls.group.other');
      const groupPathOf = (sw) => { const raw = typeof sw.group === 'string' ? sw.group : ''; const parts = raw.split('/').map((part) => part.trim()).filter((part) => part.length > 0); return parts.length > 0 ? parts : [otherGroup]; };
      const focusSwitch = focusId ? switches.find((sw) => sw.id === focusId) : null;
      const focusPath = focusSwitch ? groupPathOf(focusSwitch).join('/') : '';
      const groupTree = { name: '', path: '', depth: 0, children: new Map(), rows: [] };
      for (const sw of visible) { let node = groupTree; let path = ''; for (const part of groupPathOf(sw)) { path = path ? path + '/' + part : part; if (!node.children.has(part)) node.children.set(part, { name: part, path, depth: node.depth + 1, children: new Map(), rows: [] }); node = node.children.get(part); } node.rows.push(sw); }
      const groupCount = (node) => node.rows.length + [...node.children.values()].reduce((total, child) => total + groupCount(child), 0);
      const toggleGroup = (path, open) => { const next = { ...collapsed }; if (open) delete next[path]; else next[path] = true; setCollapsed(next); };
      const clearFilters = () => { setQuery(''); setFilter('all'); };
      const row = (sw) => {
        const requested = requestedOf(sw); const stateKey = stateOf(sw); const blocked = blockedOf(sw); const deps = depsOf(sw);
        const effect = sw.effect && typeof sw.effect === 'object' ? sw.effect : null;
        const effectText = effect && (effect.frontend || effect.backend) ? tr('controls.effectValue', { frontend: effect.frontend || '—', backend: effect.backend || '—' }) : tr('controls.effectUnavailable');
        const depNodes = deps.length ? deps.map((dep) => { const target = byId.get(dep); const ok = !!target && target.enabled === true; const text = !target ? tr('controls.dependsMissing', { id: dep }) : ok ? tr('controls.dependsActive', { id: dep }) : tr('controls.dependsOff', { id: dep }); return h('span', { key: dep, className: 'wb-dep' + (ok ? '' : ' wb-dep-warn'), 'data-engram-switch-dep': dep, 'data-engram-dep-satisfied': ok ? 'true' : 'false' }, text); }) : [h('span', { key: 'none', className: 'wb-meta' }, tr('controls.dependsNone'))];
        return h('div', { key: sw.id, 'data-engram-switch': sw.id, 'data-engram-switch-state': stateKey, ...(sw.id === focusId ? { 'data-engram-switch-focus': 'true' } : {}), className: 'wb-control-row' },
          h('div', { style: { minWidth: 0 } },
            h('div', { className: 'wb-control-title' }, sw.title || sw.id),
            h('div', { className: 'wb-mono' }, sw.id),
            h('div', { className: 'wb-control-meta' },
              h('span', { 'data-engram-switch-default': sw.id }, tr(sw.default === true ? 'controls.defaultOn' : 'controls.defaultOff')),
              h('span', { 'data-engram-switch-override': sw.id }, sw.override === true ? tr('controls.overrideOn') : sw.override === false ? tr('controls.overrideOff') : tr('controls.overrideNone'))),
            h('div', { className: 'wb-deps', 'data-engram-switch-deps': sw.id }, h('span', { className: 'wb-key wb-meta' }, tr('controls.depends')), ...depNodes),
            stateKey === 'blocked' ? h('div', { className: 'wb-notice', style: { marginTop: '8px' }, 'data-engram-switch-blocked': sw.id }, tr('controls.blocked', { deps: blocked.join(', ') })) : null,
            h('div', { className: 'wb-meta', 'data-engram-switch-effect': sw.id, style: { marginTop: '6px' } }, tr('controls.effect') + ': ' + effectText)),
          h('div', { className: 'wb-control-side' },
            h('span', { className: 'wb-pill ' + (stateKey === 'active' ? 'wb-pill-accent' : stateKey === 'blocked' ? 'wb-pill-danger' : 'wb-pill-quiet'), 'data-engram-switch-status': sw.id }, stateText(sw)),
            h('button', { type: 'button', className: 'wb-switch', role: 'switch', 'aria-checked': requested ? 'true' : 'false', 'aria-label': tr('controls.toggle', { title: sw.title || sw.id }), disabled: busy, autoFocus: sw.id === focusId, 'data-engram-command': 'controls.setEnabled:' + sw.id, 'data-engram-switch-requested': requested ? 'true' : 'false', onClick: () => onCommand('controls.setEnabled', { id: sw.id, enabled: !requested }) }, h('span', { 'aria-hidden': 'true', className: 'wb-switch-knob' }), requested ? tr('controls.switchOn') : tr('controls.switchOff')),
            sw.override !== null && sw.override !== undefined ? h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-command': 'controls.clearOverride:' + sw.id, onClick: () => onCommand('controls.clearOverride', { id: sw.id }) }, tr('controls.restoreDefault')) : null));
      };
      const renderGroup = (node, top) => {
        const forceOpen = (needle.length > 0 || filter !== 'all') && groupCount(node) > 0;
        const focusPathMatches = focusPath.length > 0 && (node.path === focusPath || focusPath.startsWith(node.path + '/'));
        const open = forceOpen || focusPathMatches ? true : collapsed[node.path] !== true;
        return h('details', { key: node.path, className: (top ? 'wb-list ' : '') + 'wb-group wb-group-depth-' + node.depth, open, 'aria-expanded': open ? 'true' : 'false', 'data-engram-switch-group': node.path, 'data-engram-switch-group-depth': String(node.depth), ...(top ? { style: { borderRadius: '16px' } } : {}), onToggle: (event) => { const target = event && event.currentTarget ? event.currentTarget : event && event.target; if (!target || typeof target.open !== 'boolean' || target.open === open) return; if (target.open === false && focusPathMatches) onFocusConsumed(); toggleGroup(node.path, target.open); } },
          h('summary', { className: 'wb-group-summary' }, h('span', { className: 'wb-group-name' }, node.name), h('span', { className: 'wb-group-count' }, String(groupCount(node)))),
          open ? h('div', { className: 'wb-group-body' }, ...node.rows.map(row), ...[...node.children.values()].map((child) => renderGroup(child, false))) : null);
      };
      return h('div', { className: 'wb-page', 'data-engram-controls-view': '', 'data-engram-controls': '', 'aria-busy': busy ? 'true' : 'false' },
        WbPageHeader({ eyebrow: tr('controls.eyebrow'), title: tr('workbench.controls'), lead: tr('controls.lead'), children: h('span', { className: 'wb-pill' }, tr('controls.summary', { enabled: data.enabled || 0, disabled: data.disabled || 0, overridden })) }),
        h('div', { className: 'wb-toolbar' },
          h('input', { type: 'search', className: 'wb-search', value: query, 'data-engram-controls-search': '', placeholder: tr('controls.search.placeholder'), 'aria-label': tr('controls.search'), onChange: (event) => setQuery(event && event.target ? event.target.value : '') }),
          h('div', { className: 'wb-chips' }, ...defs.map(([key, label]) => h('button', { key, type: 'button', className: 'wb-chip', 'aria-pressed': filter === key ? 'true' : 'false', 'data-engram-controls-filter': key, onClick: () => setFilter(key) }, tr(label) + ' ' + counts[key])))),
        busy ? h('div', { className: 'wb-notice', 'data-engram-controls-busy': '' }, tr('controls.busy')) : null,
        switches.length === 0 ? h('div', { className: 'wb-empty', 'data-engram-controls-empty': 'all' }, h('strong', null, tr('controls.empty'))) : null,
        switches.length > 0 && visible.length === 0 ? h('div', { className: 'wb-empty', 'data-engram-controls-empty': 'filter' }, h('div', null, tr('controls.noMatch')), h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', style: { marginTop: '8px' }, 'data-engram-controls-clear': '', onClick: clearFilters }, tr('wb.common.clearFilters'))) : null,
        ...(visible.length > 0 ? [...groupTree.children.values()].map((node) => renderGroup(node, true)) : []));
    }

    function HomePanel({ data, busy, lastFailure = null, refreshError = '', onJump = () => {}, onOpenSwitch = () => {}, onDismissFailure = () => {} }) {
      const home = data && typeof data === 'object' ? data : {};
      const todos = home.todos && typeof home.todos === 'object' ? home.todos : {};
      const todoItems = Array.isArray(todos.items) ? todos.items : [];
      const counts = todos.counts && typeof todos.counts === 'object' ? todos.counts : {};
      const todoTotal = Number.isFinite(todos.total) ? todos.total : todoItems.length;
      const domains = home.domains && typeof home.domains === 'object' ? home.domains : {};
      const switches = home.switches && typeof home.switches === 'object' ? home.switches : {};
      const criticalOff = Array.isArray(switches.criticalOff) ? switches.criticalOff : [];
      const anomalies = home.anomalies && typeof home.anomalies === 'object' ? home.anomalies : {};
      const jobs = anomalies.jobs && typeof anomalies.jobs === 'object' ? anomalies.jobs : {};
      const failedJobs = Array.isArray(jobs.failed) ? jobs.failed : [];
      const failedRuns = Array.isArray(anomalies.items) ? anomalies.items : [];
      const anomalyTotal = Number.isFinite(anomalies.total) ? anomalies.total : failedJobs.length + failedRuns.length;
      const jobsStatus = jobs.status === 'ready' || jobs.status === 'paused' || jobs.status === 'unavailable' ? jobs.status : 'unavailable';
      const anomalyEmpty = anomalyTotal === 0 && failedJobs.length === 0 && failedRuns.length === 0 && jobsStatus === 'ready';
      const domainDefs = [['memory', 'ui.type.memory'], ['experience', 'ui.type.experience'], ['skill', 'ui.type.skill'], ['rule', 'ui.type.rule']];
      const domainValue = (key) => domains[key] && typeof domains[key] === 'object' ? domains[key] : {};
      const domainsEmpty = domainDefs.every(([key]) => { const value = domainValue(key); return !Number.isFinite(value.total) || value.total === 0; });
      const switchTotal = Number.isFinite(switches.total) ? switches.total : 0;
      const reasonText = (reason) => { const key = 'home.todo.reason.' + String(reason || ''); const label = tr(key); return label === key ? String(reason || '') : label; };
      const num = (value) => Number.isFinite(value) ? value : 0;
      const todoTarget = (item) => item.kind === 'skill' ? { tab: 'skill-manager', skillId: item.id } : item.kind === 'job' ? { tab: 'runtime-trace' } : item.kind === 'rule' ? { tab: 'inbox', mode: 'rules', id: item.id } : item.kind === 'experience' ? { tab: 'inbox', mode: 'library', id: item.id } : { tab: 'inbox', mode: 'pending', id: item.id };
      const todoRows = todoItems.map((item) => h('button', { key: String(item.kind || '') + ':' + String(item.id || ''), type: 'button', className: 'wb-home-row', disabled: busy, 'data-engram-home-todo-row': item.id, 'data-engram-home-todo-kind': item.kind || '', 'data-engram-home-todo-reason': item.reason || '', 'aria-label': tr('home.todo.jump') + ': ' + String(item.title || item.id || ''), onClick: () => onJump(todoTarget(item)) },
        h('span', { className: 'wb-home-row-title' }, item.title || item.id || ''),
        item.message ? h('span', { className: 'wb-home-row-meta', 'data-engram-home-todo-message': '' }, String(item.message)) : null,
        h('span', { className: 'wb-home-row-meta' }, h('span', { className: 'wb-pill wb-pill-quiet' }, reasonText(item.reason)), h('span', null, tr('home.todo.jump')))));
      const todoCountRows = [['memory', 'ui.type.memory'], ['experience', 'ui.type.experience'], ['skill', 'ui.type.skill'], ['rule', 'ui.type.rule'], ['jobs', 'home.todo.jobs']].map(([key, labelKey]) => { const value = counts[key]; const display = value === null || value === undefined || !Number.isFinite(value) ? '—' : String(value); return h('span', { key, className: 'wb-home-stat', 'data-engram-home-todo-count': key, 'data-engram-home-todo-count-value': display }, tr(labelKey) + ' ' + display); });
      const todosBlock = h('section', { className: 'wb-home-card', 'data-engram-home-block': 'todos', 'aria-label': tr('home.todo.title') },
        h('h3', { className: 'wb-home-card-title' }, h('span', null, tr('home.todo.title')), h('span', { className: 'wb-home-count', 'data-engram-home-todo-total': String(todoTotal) }, String(todoTotal))),
        h('div', { className: 'wb-home-stats' }, ...todoCountRows),
        todoItems.length === 0 ? h('p', { className: 'wb-home-empty', 'data-engram-home-todo-empty': '' }, tr('home.todo.empty')) : null,
        ...todoRows,
        counts.jobs === null ? h('p', { className: 'wb-home-note', 'data-engram-home-jobs-unavailable': '' }, tr('home.todo.jobsUnavailable')) : null,
        h('div', { className: 'wb-home-actions' },
          h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-home-open-inbox': '', onClick: () => onJump({ tab: 'inbox', mode: 'pending' }) }, tr('home.todo.openInbox')),
          h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-home-open-skills': '', onClick: () => onJump({ tab: 'skill-manager' }) }, tr('home.todo.openSkills'))));
      const domainRows = domainDefs.map(([key, labelKey]) => { const value = domainValue(key); const total = num(value.total); const active = num(value.active); const pending = num(value.pending); return h('div', { key, className: 'wb-home-domain', 'data-engram-home-domain': key, 'data-engram-home-domain-total': String(total), 'data-engram-home-domain-active': String(active), 'data-engram-home-domain-pending': String(pending) }, h('span', { className: 'wb-home-domain-name' }, tr(labelKey)), h('span', { className: 'wb-home-number' }, String(total)), h('span', { className: 'wb-home-domain-meta' }, tr('home.domains.active') + ' ' + active + ' · ' + tr('home.domains.pending') + ' ' + pending)); });
      const domainsBlock = h('section', { className: 'wb-home-card', 'data-engram-home-block': 'domains', 'aria-label': tr('home.domains.title') },
        h('h3', { className: 'wb-home-card-title' }, h('span', null, tr('home.domains.title'))),
        domainsEmpty ? h('p', { className: 'wb-home-empty', 'data-engram-home-domains-empty': '' }, tr('home.domains.empty')) : null,
        ...domainRows);
      const switchCountRows = [['total', 'controls.filter.all', switches.total], ['enabled', 'controls.filter.active', switches.enabled], ['disabled', 'controls.filter.off', switches.disabled], ['overridden', 'controls.filter.overridden', switches.overridden]].map(([key, labelKey, value]) => { const n = num(value); return h('span', { key, className: 'wb-home-stat', 'data-engram-home-switch-count': key, 'data-engram-home-switch-count-value': String(n) }, tr(labelKey) + ' ' + String(n)); });
      const criticalRows = criticalOff.map((entry) => { const stateKey = 'controls.state.' + String(entry.state || ''); const stateRaw = tr(stateKey); const stateLabel = stateRaw === stateKey ? String(entry.state || '') : stateRaw; return h('button', { key: String(entry.id || ''), type: 'button', className: 'wb-home-row', disabled: busy, 'data-engram-home-switch': entry.id, 'data-engram-home-switch-state': entry.state || '', onClick: () => onOpenSwitch(entry.id) }, h('span', { className: 'wb-home-row-title' }, entry.title || entry.id), h('span', { className: 'wb-home-row-meta' }, entry.group ? h('span', null, String(entry.group)) : null, h('span', { className: 'wb-pill wb-pill-danger' }, stateLabel))); });
      const switchesBlock = h('section', { className: 'wb-home-card', 'data-engram-home-block': 'switches', 'aria-label': tr('home.switches.title') },
        h('h3', { className: 'wb-home-card-title' }, h('span', null, tr('home.switches.title')), h('span', { className: 'wb-home-count', 'data-engram-home-switch-total': String(switchTotal) }, String(switchTotal))),
        h('div', { className: 'wb-home-stats' }, ...switchCountRows),
        switchTotal === 0 ? h('p', { className: 'wb-home-empty', 'data-engram-home-switches-empty': '' }, tr('home.switches.empty')) : null,
        criticalOff.length === 0 ? h('p', { className: 'wb-home-empty', 'data-engram-home-critical-none': '' }, tr('home.switches.noneOff')) : h('span', { className: 'wb-home-note', 'data-engram-home-critical-off': String(criticalOff.length) }, tr('home.switches.criticalOff', { count: criticalOff.length })),
        ...criticalRows,
        switchTotal > 0 ? h('div', { className: 'wb-home-actions' }, h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-home-open-controls': '', onClick: () => onJump({ tab: 'controls' }) }, tr('home.switches.openAll'))) : null);
      const anomalyDetail = (kind, entry, label, message, idLine) => h('details', { key: kind + ':' + String(entry.id || ''), className: 'wb-home-detail wb-home-row', 'data-engram-home-anomaly': kind + ':' + String(entry.id || ''), ['data-engram-home-' + kind]: entry.id },
        h('summary', null, h('span', { className: 'wb-home-row-title' }, label), message ? h('span', { className: 'wb-home-row-meta', 'data-engram-home-anomaly-message': '' }, message) : null),
        h('div', { className: 'wb-home-detail-body' },
          h('span', { className: 'wb-home-row-meta', 'data-engram-home-anomaly-id': '' }, idLine),
          message ? h('span', { className: 'wb-home-row-meta', 'data-engram-home-anomaly-detail': '' }, message) : null,
          h('span', { className: 'wb-home-note' }, tr('home.anomalies.nextStep')),
          h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-home-anomaly-jump': kind, 'data-engram-home-anomaly-jump-id': entry.id, onClick: () => onJump({ tab: 'runtime-trace' }) }, tr('home.anomalies.openTrace'))));
      const failedJobRows = failedJobs.map((job) => anomalyDetail('job', job, tr('home.anomalies.job', { id: job.id || '', status: job.status || '' }), job.lastError ? String(job.lastError) : '', 'jobId: ' + String(job.id || '')));
      const failedRunRows = failedRuns.map((run) => anomalyDetail('run', run, tr('home.anomalies.run', { id: run.id || '', kind: run.kind || tr('common.unknown'), status: run.status || 'failed' }), run.error ? String(run.error) : '', 'runId: ' + String(run.id || '')));
      const anomaliesBlock = h('section', { className: 'wb-home-card', 'data-engram-home-block': 'anomalies', 'aria-label': tr('home.anomalies.title'), 'data-engram-home-anomalies': String(anomalyTotal), 'data-engram-home-jobs-status': jobsStatus },
        h('h3', { className: 'wb-home-card-title' }, h('span', null, tr('home.anomalies.title')), h('span', { className: 'wb-home-count', 'data-engram-home-anomaly-total': String(anomalyTotal) }, String(anomalyTotal))),
        jobsStatus === 'unavailable' ? h('p', { className: 'wb-home-note', 'data-engram-home-jobs-status': 'unavailable', 'data-engram-home-jobs': 'unavailable' }, tr('home.anomalies.jobsUnavailable')) : jobsStatus === 'paused' ? h('p', { className: 'wb-home-note', 'data-engram-home-jobs': 'paused' }, tr('home.anomalies.jobsPaused')) : null,
        ...failedJobRows, ...failedRunRows,
        anomalyEmpty ? h('p', { className: 'wb-home-empty', 'data-engram-home-anomaly-empty': '' }, tr('home.anomalies.none')) : null,
        anomalyTotal > 0 ? h('p', { className: 'wb-home-note', 'data-engram-home-next-step': '' }, tr('home.anomalies.nextStep')) : null,
        anomalyTotal > 0 ? h('div', { className: 'wb-home-actions' }, h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-home-open-trace': '', onClick: () => onJump({ tab: 'runtime-trace' }) }, tr('home.anomalies.openTrace'))) : null,
        lastFailure ? h('div', { className: 'wb-home-row', 'data-engram-home-anomaly': 'client', 'data-engram-home-client-error': lastFailure.kind || '', 'data-engram-home-failure': lastFailure.kind || '', role: 'status' },
          h('span', { className: 'wb-home-row-title', 'data-engram-home-failure-text': '' }, lastFailure.kind === 'command' ? tr('home.anomalies.clientCommand', { action: lastFailure.action || '', message: lastFailure.message || '' }) : tr('home.anomalies.clientRefresh', { message: lastFailure.message || '' })),
          lastFailure.tab && lastFailure.tab !== 'home' ? h('span', { className: 'wb-home-row-meta', 'data-engram-home-failure-stale': lastFailure.tab }, tr('home.anomalies.stale', { tab: tr('workbench.' + lastFailure.tab) })) : null,
          h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-home-dismiss-failure': '', onClick: () => onDismissFailure() }, tr('home.anomalies.dismiss'))) : null);
      return h('div', { className: 'wb-page wb-home', 'data-engram-home': '', 'data-engram-home-status': busy ? 'busy' : 'ready', 'aria-busy': busy ? 'true' : 'false' },
        WbPageHeader({ eyebrow: tr('home.eyebrow'), title: tr('workbench.home'), lead: tr('home.lead'), children: null }),
        refreshError ? h('div', { className: 'wb-home-note', role: 'status', 'data-engram-home-stale': 'true' }, tr('view.refreshFailed', { error: String(refreshError) })) : null,
        h('div', { className: 'wb-home-grid' }, todosBlock, domainsBlock, switchesBlock, anomaliesBlock));
    }

    function renderSkillDocument(text) {
      const raw = String(text || '').replace(/\r\n/g, '\n').split('\n'); const out = []; let i = 0;
      const inline = (value, prefix) => String(value).split(/(`[^`]+`)/g).filter((part) => part.length > 0).map((part, index) => part.length > 1 && part.startsWith('`') && part.endsWith('`') ? h('code', { key: prefix + '-c' + index }, part.slice(1, -1)) : part);
      while (i < raw.length) {
        const line = raw[i];
        if (/^```/.test(line)) { const code = []; i += 1; while (i < raw.length && !/^```/.test(raw[i])) { code.push(raw[i]); i += 1; } i += 1; out.push(h('pre', { key: 'code-' + i }, code.join('\n'))); continue; }
        if (/^#{1,6}\s+/.test(line)) { const m = line.match(/^(#{1,6})\s+(.*)$/); out.push(h(m[1].length >= 3 ? 'h4' : 'h3', { key: 'head-' + i }, ...inline(m[2], 'h' + i))); i += 1; continue; }
        if (/^\s*[-*]\s+/.test(line)) { const items = []; while (i < raw.length && /^\s*[-*]\s+/.test(raw[i])) { items.push(h('li', { key: 'li-' + i }, ...inline(raw[i].replace(/^\s*[-*]\s+/, ''), 'ul' + i))); i += 1; } out.push(h('ul', { key: 'ul-' + i }, ...items)); continue; }
        if (/^\s*\d+[.)]\s+/.test(line)) { const started = Number(line.match(/^\s*(\d+)/)[1]) || 1; const items = []; while (i < raw.length && /^\s*\d+[.)]\s+/.test(raw[i])) { items.push(h('li', { key: 'li-' + i }, ...inline(raw[i].replace(/^\s*\d+[.)]\s+/, ''), 'ol' + i))); i += 1; } out.push(h('ol', { key: 'ol-' + i, start: started }, ...items)); continue; }
        if (!line.trim()) { i += 1; continue; }
        const para = []; while (i < raw.length && raw[i].trim() && !/^#{1,6}\s+/.test(raw[i]) && !/^```/.test(raw[i]) && !/^\s*[-*]\s+/.test(raw[i]) && !/^\s*\d+[.)]\s+/.test(raw[i])) { para.push(inline(raw[i], 'p' + i)); i += 1; }
        out.push(h('p', { key: 'para-' + i }, ...para.flatMap((parts, index) => index === 0 ? parts : ['\n', ...parts])));
      }
      return out.length ? out : h('p', { className: 'engram-muted' }, '—');
    }

    const SKILL_IMPORT_BYTE_LIMIT = 40 * 1024;
    const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    function utf8BytesOf(text) {
      const s = String(text); const out = [];
      for (let i = 0; i < s.length; i += 1) {
        let code = s.charCodeAt(i);
        if (code >= 0xD800 && code <= 0xDBFF) { const next = s.charCodeAt(i + 1); if (!(next >= 0xDC00 && next <= 0xDFFF)) throw new URIError('unpaired high surrogate'); code = 0x10000 + ((code - 0xD800) << 10) + (next - 0xDC00); i += 1; }
        else if (code >= 0xDC00 && code <= 0xDFFF) throw new URIError('unpaired low surrogate');
        if (code < 0x80) out.push(code);
        else if (code < 0x800) { out.push(0xC0 | (code >> 6), 0x80 | (code & 63)); }
        else if (code < 0x10000) { out.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63)); }
        else { out.push(0xF0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63)); }
      }
      return new Uint8Array(out);
    }
    function base64OfBytes(bytes) {
      let out = '';
      for (let i = 0; i < bytes.length; i += 3) {
        const a = bytes[i] & 255; const b = i + 1 < bytes.length ? bytes[i + 1] & 255 : 0; const c = i + 2 < bytes.length ? bytes[i + 2] & 255 : 0;
        out += BASE64_ALPHABET[a >> 2] + BASE64_ALPHABET[((a & 3) << 4) | (b >> 4)] + (i + 1 < bytes.length ? BASE64_ALPHABET[((b & 15) << 2) | (c >> 6)] : '=') + (i + 2 < bytes.length ? BASE64_ALPHABET[c & 63] : '=');
      }
      return out;
    }
    function skillFileRoleOf(filePath) {
      if (filePath === 'SKILL.md') return 'document';
      if (typeof filePath === 'string' && filePath.startsWith('scripts/')) return 'script';
      if (typeof filePath === 'string' && filePath.startsWith('references/')) return 'reference';
      return 'other';
    }
    function skillFileRoleKey(role) { return 'studio.files.role.' + (['document', 'script', 'reference', 'other'].includes(role) ? role : 'other'); }
    function ImportSkillDialog({ tab, onTab, filename, onFilename, paste, onPaste, fileInfo, onFileChange, onFileDrop, error, busy, disabled, canSubmit, discard, onSubmit, onRequestClose, onOpenExisting, onDiscard, onKeep, guardNotice, dialogRef, onKeyDown }) {
      const diagnostics = error && Array.isArray(error.diagnostics) ? error.diagnostics : [];
      const existing = error && error.existing ? error.existing : null;
      return h('div', { className: 'ew-dialog-backdrop' },
        h('div', { className: 'ew-dialog', ref: dialogRef, tabIndex: -1, role: 'dialog', 'aria-modal': 'true', 'aria-label': tr('studio.import.title'), 'data-engram-import-dialog': '', 'data-engram-import-busy': busy ? 'true' : 'false',
          onKeyDown },
          h('div', { className: 'ew-dialog-head' }, h('div', null, h('p', { className: 'ew-eyebrow' }, tr('skills.eyebrow')), h('h3', { className: 'ew-dialog-title' }, tr('studio.import.title'))), h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', 'data-engram-import-close': '', disabled: busy, onClick: onRequestClose }, tr('studio.import.close'))),
          h('p', { className: 'ew-dialog-lead' }, tr('studio.import.lead')),
          guardNotice || null,
          h('div', { className: 'ew-dialog-tabs', role: 'tablist', 'aria-label': tr('studio.import.title') },
            h('button', { type: 'button', role: 'tab', className: 'ew-tab', 'data-engram-import-tab': 'file', 'aria-selected': tab === 'file' ? 'true' : 'false', disabled: busy, onClick: () => onTab('file') }, tr('studio.import.tab.file')),
            h('button', { type: 'button', role: 'tab', className: 'ew-tab', 'data-engram-import-tab': 'paste', 'aria-selected': tab === 'paste' ? 'true' : 'false', disabled: busy, onClick: () => onTab('paste') }, tr('studio.import.tab.paste'))),
          h('label', { className: 'ew-field' }, h('span', null, tr('studio.import.filename')), h('input', { type: 'text', value: filename, 'data-engram-import-filename': '', placeholder: tr('studio.import.filenamePlaceholder'), disabled: busy, onChange: (event) => onFilename(event && event.target ? event.target.value : '') })),
          tab === 'file'
            ? h('div', { className: 'ew-dialog-panel', 'data-engram-import-panel': 'file', onDragOver: (event) => { if (event && event.preventDefault) event.preventDefault(); }, onDrop: onFileDrop },
                h('p', { className: 'ew-dialog-lead' }, tr('studio.import.fileHint')),
                h('input', { type: 'file', accept: '.md,text/markdown', multiple: false, 'aria-label': tr('studio.import.choose'), 'data-engram-import-file': '', disabled: busy, onChange: onFileChange }),
                fileInfo ? h('div', { className: 'ew-subtle', 'data-engram-import-file-info': '' }, fileInfo.name + ' · ' + tr('studio.import.bytes', { size: fileInfo.size })) : h('div', { className: 'ew-subtle' }, tr('studio.import.choose')),
                h('div', { className: 'ew-subtle' }, tr('studio.import.fileOnly')))
            : h('div', { className: 'ew-dialog-panel', 'data-engram-import-panel': 'paste' },
                h('label', { className: 'ew-field' }, h('span', null, tr('studio.import.pasteLabel')), h('textarea', { value: paste, 'data-engram-import-paste': '', placeholder: tr('studio.import.pastePlaceholder'), disabled: busy, spellCheck: false, onChange: (event) => onPaste(event && event.target ? event.target.value : '') }))),
          h('p', { className: 'ew-subtle', 'data-engram-import-boundary': '' }, tr('studio.import.boundary')),
          diagnostics.length > 0 ? h('div', { className: 'ew-alert', role: 'alert', 'data-engram-import-diagnostics': '' },
            h('strong', null, tr('studio.import.diagnostics')),
            h('ul', { className: 'ew-diag-list' }, ...diagnostics.map((item, index) => h('li', { key: 'diag:' + index, 'data-engram-import-diagnostic': item.code }, String(item.severity || 'error') + ' · ' + String(item.code || 'SKILL_IMPORT_ERROR') + (item.field ? ' · ' + item.field : '') + (item.line ? ' · #' + item.line : '') + ' — ' + String(item.message || ''))))) : null,
          error && error.message && diagnostics.length === 0 && !existing ? h('div', { className: 'ew-alert', role: 'alert', 'data-engram-import-generic-error': '' }, String(error.message)) : null,
          existing ? h('div', { className: 'ew-alert', role: 'alert', 'data-engram-import-duplicate': existing.id },
            h('strong', null, tr('studio.import.failed', { code: 'SKILL_IMPORT_DUPLICATE' })),
            h('div', null, tr('studio.import.duplicate', { name: existing.name || existing.id, state: existing.state || tr('common.unknown'), revision: existing.revision ?? tr('common.unknown') })),
            h('button', { type: 'button', className: 'ew-btn', 'data-engram-import-open-existing': existing.id, disabled: busy, onClick: onOpenExisting }, tr('studio.import.openExisting'))) : null,
          discard ? h('div', { className: 'ew-alert', role: 'alert', 'data-engram-import-discard': '' },
            h('div', null, tr('studio.import.discardPrompt')), h('div', { className: 'ew-dialog-actions' },
              h('button', { type: 'button', className: 'ew-btn ew-btn-danger', 'data-engram-import-discard-yes': '', disabled: busy, onClick: onDiscard }, tr('studio.import.discard')),
              h('button', { type: 'button', className: 'ew-btn', 'data-engram-import-discard-no': '', disabled: busy, onClick: onKeep }, tr('studio.import.keep')))) : null,
          h('div', { className: 'ew-dialog-actions' },
            h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, onClick: onRequestClose }, tr('studio.import.close')),
            h('button', { type: 'button', className: 'ew-btn ew-btn-primary', 'data-engram-import-submit': '', disabled: busy || disabled || !canSubmit, onClick: onSubmit }, tr('studio.import.submit')))));
    }

    function SkillStudioPanel({ data, external, busy, onCommand, reviewer = '', onReviewerChange = () => {}, focusId = null, onFocusConsumed = () => {}, guardRef = null }) {
      const useState = React.useState || ((v) => [v, function () {}]); const useEffect = React.useEffect || function () {}; const useRef = React.useRef || ((value) => ({ current: value }));
      const guardOwnerRef = useRef(null); if (guardOwnerRef.current === null) guardOwnerRef.current = {};
      const items = Array.isArray(data.items) ? data.items : [];
      const capabilities = { import: true, external: true, externalOverlay: true, externalFork: true, ...(data.capabilities && typeof data.capabilities === 'object' ? data.capabilities : {}) };
      const extEntries = external && Array.isArray(external.entries) ? external.entries : [];
      const extRoots = external && Array.isArray(external.roots) ? external.roots : [];
      const extMissing = external && Array.isArray(external.missing) ? external.missing : [];
      const extDiagnostics = external && Array.isArray(external.diagnostics) ? external.diagnostics : [];
      const extBackendActions = external && Array.isArray(external.actions) ? new Set(external.actions.map((entry) => typeof entry === 'string' ? entry : (entry && entry.action)).filter((value) => typeof value === 'string')) : null;
      const focusItem = focusId ? items.find((entry) => entry.id === focusId) : null;
      const modeForState = (state) => state === 'draft' ? 'drafts' : state === 'active' ? 'active' : state === 'deprecated' ? 'deprecated' : state === 'retired' ? 'retired' : null;
      const initialMode = focusItem && modeForState(focusItem.state) ? modeForState(focusItem.state) : (items.some((item) => item.state === 'draft') ? 'drafts' : 'active');
      const modeState = useState(initialMode); const mode = modeState[0]; const setMode = modeState[1];
      const queryState = useState(''); const query = queryState[0]; const setQuery = queryState[1];
      const chosenState = useState(focusItem ? focusItem.id : null); const chosenId = chosenState[0]; const setChosenId = chosenState[1];
      const detailState = useState({ status: 'idle', id: null, detail: null, error: null, stamp: null }); const detail = detailState[0]; const setDetail = detailState[1];
      const reloadState = useState(0); const reloadTick = reloadState[0]; const setReloadTick = reloadState[1];
      const editorState = useState(null); const editor = editorState[0]; const setEditor = editorState[1];
      const confirmState = useState(null); const confirm = confirmState[0]; const setConfirm = confirmState[1];
      const guardState = useState(null); const pendingGuard = guardState[0]; const setPendingGuard = guardState[1];
      const subTabState = useState('body'); const subTab = subTabState[0]; const setSubTab = subTabState[1];
      const selectedFileState = useState('SKILL.md'); const selectedFile = selectedFileState[0]; const setSelectedFile = selectedFileState[1];
      const fileReloadState = useState(0); const fileReloadTick = fileReloadState[0]; const setFileReloadTick = fileReloadState[1];
      const fileState = useState({ status: 'idle', id: null, path: null, file: null, error: null }); const fileView = fileState[0]; const setFileView = fileState[1];
      const importOpenState = useState(false); const importOpen = importOpenState[0]; const setImportOpen = importOpenState[1];
      const importTabState = useState('file'); const importTab = importTabState[0]; const setImportTab = importTabState[1];
      const importFilenameState = useState('SKILL.md'); const importFilename = importFilenameState[0]; const setImportFilename = importFilenameState[1];
      const importPasteState = useState(''); const importPaste = importPasteState[0]; const setImportPaste = importPasteState[1];
      const importFileState = useState(null); const importFile = importFileState[0]; const setImportFile = importFileState[1];
      const importErrorState = useState(null); const importError = importErrorState[0]; const setImportError = importErrorState[1];
      const importWarningsState = useState([]); const importWarnings = importWarningsState[0]; const setImportWarnings = importWarningsState[1];
      const importNoticeState = useState(''); const importNotice = importNoticeState[0]; const setImportNotice = importNoticeState[1];
      const importDiscardState = useState(false); const importDiscard = importDiscardState[0]; const setImportDiscard = importDiscardState[1];
      const importDialogRef = useRef(null); const importTriggerRef = useRef(null); const importKeyHandlerRef = useRef(null); const importFileLoadRef = useRef(0);
      const batchSelectedState = useState([]); const batchSelected = batchSelectedState[0]; const setBatchSelected = batchSelectedState[1];
      const batchReasonState = useState(''); const batchReason = batchReasonState[0]; const setBatchReason = batchReasonState[1];
      const batchTagsState = useState(''); const batchTags = batchTagsState[0]; const setBatchTags = batchTagsState[1];
      const batchConfirmState = useState(null); const batchConfirm = batchConfirmState[0]; const setBatchConfirm = batchConfirmState[1];
      const batchResultState = useState(null); const batchResult = batchResultState[0]; const setBatchResult = batchResultState[1];
      const batchBusyState = useState(false); const batchBusy = batchBusyState[0]; const setBatchBusy = batchBusyState[1];
      const batchLockRef = useRef(false);
      const stamp = data.generatedAt || '';
      const counts = { drafts: items.filter((i) => i.state === 'draft').length, active: items.filter((i) => i.state === 'active').length, deprecated: items.filter((i) => i.state === 'deprecated').length, retired: items.filter((i) => i.state === 'retired').length, external: extEntries.length };
      const order = (a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || String(a.id).localeCompare(String(b.id));
      const wanted = (mode === 'external' ? [] : items.filter((i) => mode === 'drafts' ? i.state === 'draft' : mode === 'active' ? i.state === 'active' : mode === 'deprecated' ? i.state === 'deprecated' : i.state === 'retired')).slice().sort(mode === 'drafts' ? (a, b) => (Number(b.origin === 'sleep') - Number(a.origin === 'sleep')) || order(a, b) : order);
      const needle = query.trim().toLowerCase();
      const matches = (item) => needle.length === 0 || [item.name, item.description, ...(Array.isArray(item.tags) ? item.tags : [])].some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
      const visible = wanted.filter(matches);
      const visibleExt = mode === 'external' ? extEntries.filter((entry) => needle.length === 0 || [entry.name, entry.id, entry.alias, entry.displayPath].some((value) => typeof value === 'string' && value.toLowerCase().includes(needle))) : [];
      const visibleMissing = mode === 'external' ? extMissing.filter((entry) => needle.length === 0 || [entry.id, entry.displayPath].some((value) => typeof value === 'string' && value.toLowerCase().includes(needle))) : [];
      const selected = mode === 'external' ? null : (visible.find((item) => item.id === chosenId) || visible[0] || null);
      const selectedExt = mode === 'external' ? (visibleExt.find((entry) => entry.id === chosenId) || visibleExt[0] || null) : null;
      const selectedId = selected ? selected.id : null;
      const current = detail.status === 'ready' && detail.id === selectedId && detail.stamp === stamp ? detail.detail : null;
      const bodyError = current && typeof current.bodyError === 'string' && current.bodyError.length > 0 ? current.bodyError : null;
      const bodyText = current && typeof current.body === 'string' ? current.body : null;
      const bodyReady = !!current && !bodyError && bodyText !== null && bodyText.trim().length > 0;
      const trimmedReviewer = String(reviewer || '').trim();
      const draftRows = items.filter((item) => item.state === 'draft');
      const staleDraftCount = draftRows.filter((item) => item.staleAdvice && typeof item.staleAdvice === 'object').length;
      const batchSelectedIds = batchSelected.filter((id) => draftRows.some((item) => item.id === id));
      const batchTagsList = batchTags.split(',').map((value) => value.trim()).filter(Boolean);
      const batchTagsValid = batchTags.trim().length > 0 && batchTagsList.length <= 16 && batchTagsList.every((tag) => [...tag].length <= 40);
      const batchReasonValid = batchReason.trim().length > 0;
      const batchReadonly = data.readonly === true || !!(data.capabilities && data.capabilities.readOnly === true);
      const batchLocked = !!busy || batchBusy || batchReadonly;
      const batchCan = (decision) => batchSelectedIds.length > 0 && trimmedReviewer.length > 0 && !batchLocked && (decision !== 'retire' || batchReasonValid) && (decision !== 'label' || batchTagsValid);
      const currentFiles = current && Array.isArray(current.files) ? current.files : [];
      const fileEntries = currentFiles.map((entry) => ({ ...entry, role: entry.role || skillFileRoleOf(entry.path) }));
      const activeFilePath = selectedFile && fileEntries.some((entry) => entry.path === selectedFile) ? selectedFile : (fileEntries[0] ? fileEntries[0].path : 'SKILL.md');
      const activeFileEntry = fileEntries.find((entry) => entry.path === activeFilePath) || null;
      useEffect(function () {
        let cancelled = false;
        if (mode === 'external' || !selectedId) { setDetail({ status: 'idle', id: null, detail: null, error: null, stamp }); return undefined; }
        if (!(detail.status === 'ready' && detail.id === selectedId && detail.stamp === stamp)) setDetail({ status: 'loading', id: selectedId, detail: null, error: null, stamp });
        fetch('engram-api/view?name=skill-manager&nodeId=' + encodeURIComponent(selectedId), { credentials: 'same-origin', headers: { accept: 'application/json' } })
          .then(async (response) => { const body = await response.json().catch(() => null); if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status)); return body.view; })
          .then((view) => { if (cancelled) return; if (!view || view.enabled === false || !view.data || !view.data.detail) throw new Error('SKILL_DETAIL_UNAVAILABLE'); setDetail({ status: 'ready', id: selectedId, detail: view.data.detail, error: null, stamp }); })
          .catch((error) => { if (!cancelled) setDetail({ status: 'error', id: selectedId, detail: null, error: String(error && error.message || error), stamp }); });
        return function () { cancelled = true; };
      }, [mode, selectedId, stamp, reloadTick]);
      useEffect(function () { if (focusId) onFocusConsumed(); }, [focusId]);
      useEffect(function () { const owner = guardOwnerRef.current; return function () { if (guardRef && guardRef.current && guardRef.current.owner === owner) guardRef.current = null; }; }, []);
      useEffect(function () {
        let cancelled = false;
        if (mode === 'external' || subTab !== 'files' || !selectedId || !current) { setFileView({ status: 'idle', id: selectedId, path: activeFilePath, file: null, error: null }); return undefined; }
        setFileView({ status: 'loading', id: selectedId, path: activeFilePath, file: null, error: null });
        fetch('engram-api/view?name=skill-manager&nodeId=' + encodeURIComponent(selectedId) + '&file=' + encodeURIComponent(activeFilePath), { credentials: 'same-origin', headers: { accept: 'application/json' } })
          .then(async (response) => { const body = await response.json().catch(() => null); if (!response.ok || !body || body.ok !== true) { const error = new Error((body && body.error) || ('HTTP ' + response.status)); error.code = body && body.error; error.details = body && body.details; throw error; } return body.file; })
          .then((file) => { if (cancelled) return; if (!file || typeof file.content !== 'string') throw new Error('SKILL_FILE_UNAVAILABLE'); setFileView({ status: 'ready', id: selectedId, path: activeFilePath, file, error: null }); })
          .catch((error) => { if (!cancelled) setFileView({ status: 'error', id: selectedId, path: activeFilePath, file: null, error: { code: String(error && error.code || 'SKILL_FILE_UNAVAILABLE'), message: String(error && error.message || error), details: error && error.details ? error.details : null } }); });
        return function () { cancelled = true; };
      }, [subTab, selectedId, activeFilePath, fileReloadTick, detail.status]);
      const editorSnapshot = (value) => JSON.stringify([value.name, value.description, value.whenToUse, value.tags, value.body, !!value.disableModelInvocation, !!value.userInvocable]);
      const editorDirty = !!editor && editorSnapshot(editor) !== editor.baseline;
      const clearTransient = () => { setEditor(null); setConfirm(null); setPendingGuard(null); };
      const resetDetailView = () => { setSubTab('body'); setSelectedFile('SKILL.md'); setFileView({ status: 'idle', id: null, path: null, file: null, error: null }); };
      const applyMode = (next) => { setMode(next); setChosenId(null); clearTransient(); resetDetailView(); };
      const applyRow = (id) => { setChosenId(id); clearTransient(); resetDetailView(); };
      const guard = (proposal, proceed) => { if (editorDirty) { setPendingGuard(proposal); return; } setPendingGuard(null); proceed(); };
      const chooseMode = (next) => { if (busy || next === mode) return; guard({ kind: 'mode', mode: next }, () => applyMode(next)); };
      const currentRowId = mode === 'external' ? (selectedExt && selectedExt.id) : selectedId;
      const chooseRow = (id) => { if (busy || id === currentRowId) return; guard({ kind: 'row', id }, () => applyRow(id)); };
      const chooseShadowWinner = (id) => { if (busy) return; guard({ kind: 'row', id, clearQuery: true }, () => { setQuery(''); applyRow(id); }); };
      const blankEditor = { mode: 'create', name: '', description: '', whenToUse: '', tags: '', body: '', disableModelInvocation: false, userInvocable: true };
      const openCreateNow = () => { setConfirm(null); setPendingGuard(null); setEditor({ ...blankEditor, baseline: editorSnapshot(blankEditor) }); };
      const openReviseNow = () => { if (!current || !selected) return; setConfirm(null); setPendingGuard(null); const fields = { mode: 'revise', nodeId: selected.id, expectedRevision: current.revision, name: current.name || '', description: current.description || '', whenToUse: current.whenToUse || '', tags: (current.tags || []).join(', '), body: current.body || '', disableModelInvocation: current.disableModelInvocation === true, userInvocable: current.userInvocable !== false }; setEditor({ ...fields, baseline: editorSnapshot(fields) }); };
      const openEditor = () => { if (busy) return; guard({ kind: 'new' }, openCreateNow); };
      const openRevise = () => { if (busy || !current || !selected) return; guard({ kind: 'revise' }, openReviseNow); };
      const applyPending = () => { const target = pendingGuard; setPendingGuard(null); if (!target) return; if (target.kind === 'mode') applyMode(target.mode); else if (target.kind === 'row') { if (target.clearQuery) setQuery(''); applyRow(target.id); } else if (target.kind === 'new') openCreateNow(); else if (target.kind === 'revise') openReviseNow(); else if (target.kind === 'cancel') setEditor(null); else if (target.kind === 'import-open') openImportNow(); else if (target.kind === 'import-success') finishImportSuccess(target.createdId, target.warnings); else if (target.kind === 'import-existing') applyImportExistingNow(target.existing); };
      const originLabel = (origin) => tr('studio.source.' + (['sleep', 'fork', 'import', 'local'].includes(origin) ? origin : 'unknown'));
      const externalStatusLabel = (status) => ['disabled', 'active', 'ignored', 'shadowed', 'changed', 'invalid', 'missing'].includes(status) ? tr('studio.external.status.' + status) : String(status || tr('common.unknown'));
      const stateLabel = (state) => tr('studio.state.' + state);
      const statePill = (state) => h('span', { className: 'ew-pill ' + (state === 'draft' ? 'ew-pill-accent' : state === 'active' ? 'ew-pill-strong' : 'ew-pill-quiet') }, stateLabel(state));
      const afterCommand = (ok) => { if (ok) { setConfirm(null); } return ok; };
      const followNode = (nodeId, result, fallbackState) => { const nextState = result && typeof result === 'object' && typeof result.state === 'string' ? result.state : fallbackState; const nextMode = modeForState(nextState); if (nextMode) setMode(nextMode); if (nodeId) setChosenId(nodeId); clearTransient(); resetDetailView(); };
      const runVerb = async (verb) => {
        if (!selected || !current || busy || !bodyReady) return false;
        if (verb === 'revise') { openRevise(); return false; }
        if (verb === 'deprecate' || verb === 'retire') { setConfirm(verb); return false; }
        if (verb === 'activate') { const result = await onCommand('skill.activate', { nodeId: selected.id, expectedRevision: current.revision, reviewer: trimmedReviewer }); if (result) followNode(selected.id, result, 'active'); return afterCommand(result); }
        if (verb === 'restore') { const result = await onCommand('skill.restore', { nodeId: selected.id, expectedRevision: current.revision }); if (result) followNode(selected.id, result, 'draft'); return afterCommand(result); }
        return false;
      };
      const toggleBatch = (id, checked) => { if (batchLocked) return; setBatchSelected(checked ? Array.from(new Set([...batchSelectedIds, id])) : batchSelectedIds.filter((value) => value !== id)); setBatchConfirm(null); setBatchResult(null); };
      const toggleBatchAll = (checked) => { if (batchLocked) return; setBatchSelected(checked ? draftRows.map((item) => item.id) : []); setBatchConfirm(null); setBatchResult(null); };
      const buildBatchInput = (decision) => {
        const wantedIds = new Set(batchSelectedIds);
        const chosen = draftRows.filter((item) => wantedIds.has(item.id)).map((item) => ({ nodeId: item.id, expectedRevision: item.revision, revHash: item.revHash }));
        const input = { decision, reviewer: trimmedReviewer, items: chosen };
        if (decision === 'retire') input.reason = batchReason.trim();
        else if (decision === 'label') { input.tags = batchTagsList; if (batchReason.trim().length > 0) input.reason = batchReason.trim(); }
        return input;
      };
      const openBatchConfirm = (decision) => {
        if (!batchCan(decision)) return;
        const input = buildBatchInput(decision);
        const titleFor = (id) => { const row = draftRows.find((item) => item.id === id); return row && typeof row.name === 'string' && row.name.length > 0 ? row.name : id; };
        setBatchResult(null);
        setBatchConfirm({ decision, input, items: input.items.map((entry) => ({ nodeId: entry.nodeId, title: titleFor(entry.nodeId), expectedRevision: entry.expectedRevision, revHash: entry.revHash })), reviewer: input.reviewer, reason: input.reason, tags: input.tags });
      };
      const cancelBatchConfirm = () => { if (batchLockRef.current) return; setBatchConfirm(null); };
      const confirmBatch = async () => {
        if (!batchConfirm || batchLockRef.current) return;
        batchLockRef.current = true; setBatchBusy(true); setBatchResult(null);
        const pending = batchConfirm; const decision = pending.decision;
        try {
          const outcome = await onCommand('skill.reviewBatch', pending.input, { detailed: true });
          if (outcome && outcome.ok === true && outcome.result && typeof outcome.result === 'object' && Array.isArray(outcome.result.results)) {
            const result = outcome.result;
            const okIds = result.results.filter((entry) => entry && entry.ok === true).map((entry) => entry.nodeId);
            setBatchSelected((currentSelection) => (Array.isArray(currentSelection) ? currentSelection : []).filter((id) => !okIds.includes(id)));
            setBatchResult({ decision, ok: result.ok === true, partial: result.partial === true, summary: result.summary && typeof result.summary === 'object' ? result.summary : null, results: result.results, error: null });
          } else {
            const failure = outcome && outcome.error ? outcome.error : {};
            setBatchResult({ decision, ok: false, partial: false, summary: null, results: [], error: { code: failure.code || null, message: failure.message || '' } });
          }
        } catch (error) {
          setBatchResult({ decision, ok: false, partial: false, summary: null, results: [], error: { code: error && error.code ? String(error.code) : null, message: String(error && error.message || error) } });
        } finally {
          setBatchConfirm(null); batchLockRef.current = false; setBatchBusy(false);
        }
      };
      const extRootIndexOf = (entry) => Number.isInteger(entry.rootIndex) ? entry.rootIndex : (Number(String(entry.id).split(':')[0]) || 0);
      const extRootChip = (entry) => { const index = extRootIndexOf(entry); return tr('studio.external.rootChip', { index, priority: tr('studio.external.priority.' + (index === 0 ? 'highest' : 'lower')) }); };
      const externalActions = (entry) => {
        const status = entry.status; const list = [];
        if (status === 'ignored') list.push(['external.restore']);
        else if (status !== 'invalid' && status !== 'missing') { list.push(['external.ignore']); list.push(status === 'disabled' ? ['external.enable', 'action.enable'] : ['external.disable', 'action.disable']); if (status === 'active') list.push(['external.fork']); if (status === 'shadowed') list.push(['external.prefer']); if (status === 'changed') list.push(['external.acceptChanges', 'external.accept']); }
        return list.filter(([action]) => capabilities.external && (action === 'external.fork' ? capabilities.externalFork : capabilities.externalOverlay) && (!extBackendActions || extBackendActions.size === 0 || extBackendActions.has(action)));
      };
      const runExternal = async (action, id) => { if (busy) return; await onCommand(action, action === 'external.acceptChanges' ? {} : { id }); };
      const importDirty = importOpen && (importTab === 'file' ? (!!importFile || importFilename !== 'SKILL.md') : (importPaste.trim().length > 0 || importFilename !== 'SKILL.md'));
      const resetImportFields = () => { setImportTab('file'); setImportFilename('SKILL.md'); setImportPaste(''); setImportFile(null); setImportError(null); setImportDiscard(false); };
      const closeImport = () => { setImportOpen(false); setImportDiscard(false); setImportError(null); };
      const closeImportDiscard = () => { closeImport(); resetImportFields(); };
      const finishImportSuccess = (createdId, warnings) => {
        setImportWarnings(Array.isArray(warnings) ? warnings : []); setImportNotice(tr('studio.import.success')); closeImportDiscard(); setPendingGuard(null);
        if (createdId) { setMode('drafts'); setChosenId(createdId); clearTransient(); resetDetailView(); }
      };
      const openImportNow = () => { clearTransient(); resetImportFields(); setImportNotice(''); setImportOpen(true); };
      const openImport = () => { if (busy || !capabilities.import) return; guard({ kind: 'import-open' }, openImportNow); };
      const importCanSubmit = importTab === 'file' ? !!importFile : importPaste.trim().length > 0;
      const loadImportFile = async (file, token) => {
        if (!file) return;
        const isCurrent = () => importFileLoadRef.current === token;
        const name = String(file.name || '');
        if (!/\.md$/i.test(name)) { if (isCurrent()) setImportError({ message: tr('studio.import.notMarkdown') }); return; }
        let bytes;
        try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { if (isCurrent()) setImportError({ message: tr('studio.import.fileRead') }); return; }
        if (!isCurrent()) return;
        if (bytes.length > SKILL_IMPORT_BYTE_LIMIT) { setImportError({ code: 'SKILL_IMPORT_TOO_LARGE', diagnostics: [{ severity: 'error', code: 'SKILL_IMPORT_TOO_LARGE', field: 'contentBase64', message: tr('studio.import.tooLargeLocal', { size: bytes.length }) }] }); return; }
        if (typeof TextDecoder === 'function') { try { new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { setImportError({ code: 'SKILL_IMPORT_NOT_TEXT', diagnostics: [{ severity: 'error', code: 'SKILL_IMPORT_NOT_TEXT', field: 'contentBase64', message: tr('studio.files.error.notText') }] }); return; } }
        setImportFile({ name, size: bytes.length, bytes }); setImportFilename(name); setImportError(null); setImportDiscard(false);
      };
      const beginImportFileSelection = (files) => {
        importFileLoadRef.current += 1; const token = importFileLoadRef.current;
        // A new selection always invalidates the previous bytes, even when the new file is rejected or read fails.
        setImportFile(null); setImportFilename('SKILL.md'); setImportError(null); setImportDiscard(false);
        if (files.length === 0) return undefined;
        if (files.length !== 1) { setImportError({ message: tr('studio.import.tooManyFiles') }); return undefined; }
        return loadImportFile(files[0], token);
      };
      const handleImportFileChange = (event) => {
        const files = event && event.target && event.target.files ? Array.from(event.target.files) : [];
        return beginImportFileSelection(files);
      };
      const handleImportFileDrop = (event) => {
        if (event && event.preventDefault) event.preventDefault();
        const files = event && event.dataTransfer && event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
        return beginImportFileSelection(files);
      };
      const submitImport = async () => {
        if (busy || !capabilities.import) return;
        if (importTab === 'file' && !importFile) { setImportError({ message: tr('studio.import.empty') }); return; }
        if (importTab === 'paste' && importPaste.trim().length === 0) { setImportError({ message: tr('studio.import.empty') }); return; }
        let bytes;
        if (importTab === 'file') bytes = importFile.bytes;
        else { try { bytes = utf8BytesOf(importPaste); } catch { setImportError({ code: 'SKILL_IMPORT_NOT_TEXT', diagnostics: [{ severity: 'error', code: 'SKILL_IMPORT_NOT_TEXT', field: 'contentBase64', message: tr('studio.files.error.notText') }] }); return; } }
        if (bytes.length > SKILL_IMPORT_BYTE_LIMIT) { setImportError({ code: 'SKILL_IMPORT_TOO_LARGE', diagnostics: [{ severity: 'error', code: 'SKILL_IMPORT_TOO_LARGE', field: 'contentBase64', message: tr('studio.import.tooLargeLocal', { size: bytes.length }) }] }); return; }
        const contentBase64 = base64OfBytes(bytes);
        const filename = importFilename;
        const requestSize = utf8BytesOf(JSON.stringify({ action: 'skill.import', input: { filename, contentBase64 } })).length;
        if (requestSize > 64 * 1024) { setImportError({ code: 'ENGRAM_COMMAND_BODY_TOO_LARGE', message: tr('studio.import.requestTooLarge') }); return; }
        const outcome = await onCommand('skill.import', { filename, contentBase64 }, { detailed: true });
        if (!outcome || outcome.ok !== true) {
          const failure = outcome && outcome.error ? outcome.error : {}; const details = failure.details && typeof failure.details === 'object' ? failure.details : {};
          setImportError({ code: failure.code || 'SKILL_IMPORT_FAILED', message: failure.message || '', diagnostics: Array.isArray(details.diagnostics) ? details.diagnostics : [], existing: details.existing || null });
          return;
        }
        const result = outcome.result;
        const createdId = result && result.node ? result.node.id : (result && result.id ? result.id : null);
        const warnings = result && Array.isArray(result.warnings) ? result.warnings : [];
        if (editorDirty) { setPendingGuard({ kind: 'import-success', createdId, warnings }); return; }
        finishImportSuccess(createdId, warnings);
      };
      const applyImportExistingNow = (existing) => { const nextMode = modeForState(existing.state) || 'drafts'; setMode(nextMode); setChosenId(existing.id); clearTransient(); resetDetailView(); closeImportDiscard(); };
      const openImportExisting = () => { const existing = importError && importError.existing ? importError.existing : null; if (!existing || busy) return; guard({ kind: 'import-existing', existing }, () => applyImportExistingNow(existing)); };
      const requestCloseImport = () => { if (busy) return; if (importDirty) { setImportDiscard(true); return; } closeImportDiscard(); };
      const importErrorView = importError;
      const handleImportDialogKeyDown = (event) => {
        if (!importOpen || !event) return;
        if (event.key === 'Escape') { if (event.preventDefault) event.preventDefault(); requestCloseImport(); return; }
        if (event.key !== 'Tab') return;
        const dialog = importDialogRef.current;
        const focusables = dialog && typeof dialog.querySelectorAll === 'function' ? Array.from(dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter((el) => el && !el.disabled && !el.hidden && !(el.getAttribute && el.getAttribute('aria-hidden') === 'true')) : [];
        if (event.preventDefault) event.preventDefault();
        if (focusables.length === 0) return;
        const active = typeof document !== 'undefined' ? document.activeElement : null;
        const index = focusables.indexOf(active);
        const next = event.shiftKey ? (index <= 0 ? focusables.length - 1 : index - 1) : (index < 0 || index >= focusables.length - 1 ? 0 : index + 1);
        try { focusables[next].focus(); } catch {}
      };
      importKeyHandlerRef.current = handleImportDialogKeyDown;
      const pendingGuardUI = pendingGuard ? h('div', { className: 'ew-notice ew-guard', 'data-engram-skill-discard-confirm': pendingGuard.kind, style: { margin: '0 0 12px' } },
        tr('studio.discard.prompt'), ' ',
        h('button', { type: 'button', className: 'ew-btn', 'data-engram-skill-discard-yes': '', disabled: busy, onClick: applyPending }, tr('studio.discard.confirm')), ' ',
        h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-skill-discard-no': '', onClick: () => setPendingGuard(null) }, tr('studio.discard.cancel'))) : null;
      const importDialogUI = importOpen ? ImportSkillDialog({
        tab: importTab, onTab: (next) => { if (!busy) { setImportTab(next); setImportError(null); setImportDiscard(false); } }, filename: importFilename, onFilename: (value) => setImportFilename(value), paste: importPaste, onPaste: (value) => { setImportPaste(value); setImportDiscard(false); },
        fileInfo: importFile ? { name: importFile.name, size: importFile.size } : null, onFileChange: handleImportFileChange, onFileDrop: handleImportFileDrop, error: importErrorView, busy: !!busy, disabled: !capabilities.import, canSubmit: importCanSubmit, discard: importDiscard,
        onSubmit: submitImport, onRequestClose: requestCloseImport, onOpenExisting: openImportExisting, onDiscard: closeImportDiscard, onKeep: () => setImportDiscard(false), guardNotice: pendingGuardUI, dialogRef: importDialogRef, onKeyDown: handleImportDialogKeyDown
      }) : null;
      if (guardRef) guardRef.current = { dirty: editorDirty || importDirty, busy: !!busy, discard: () => { clearTransient(); if (importOpen) closeImportDiscard(); }, owner: guardOwnerRef.current };
      useEffect(function () {
        if (!importOpen) return undefined;
        if (typeof document === 'undefined' || !document || typeof document.addEventListener !== 'function') return undefined;
        const onKeyDown = (event) => {
          const dialog = importDialogRef.current;
          if (dialog && event && event.target && typeof dialog.contains === 'function' && dialog.contains(event.target)) return;
          const handler = importKeyHandlerRef.current; if (handler) handler(event);
        };
        document.addEventListener('keydown', onKeyDown);
        const dialog = importDialogRef.current;
        if (dialog && typeof dialog.focus === 'function') { try { dialog.focus(); } catch {} }
        return function () {
          try { document.removeEventListener('keydown', onKeyDown); } catch {}
          const trigger = importTriggerRef.current;
          if (trigger && typeof trigger.focus === 'function') { try { trigger.focus(); } catch {} }
        };
      }, [importOpen]);
      const editorField = (key, multiline, wide) => h('label', { key: key, className: 'ew-field' + (wide ? ' ew-field-wide' : '') }, h('span', null, tr('studio.field.' + key)), h(multiline ? 'textarea' : 'input', { type: multiline ? undefined : 'text', value: editor[key], 'data-engram-skill-editor-field': key, 'aria-label': tr('studio.field.' + key), onChange: (event) => setEditor({ ...editor, [key]: event && event.target ? event.target.value : '' }) }));
      const editorUI = editor ? (() => {
        const creating = editor.mode === 'create'; const tags = editor.tags.split(',').map((s) => s.trim()).filter(Boolean);
        const valid = editor.name.trim().length > 0 && editor.description.trim().length > 0 && editor.body.trim().length > 0;
        const submit = async () => {
          const input = { name: editor.name.trim(), description: editor.description.trim(), body: editor.body, disableModelInvocation: !!editor.disableModelInvocation, userInvocable: !!editor.userInvocable };
          if (editor.whenToUse.trim().length > 0) input.whenToUse = editor.whenToUse.trim(); if (tags.length > 0) input.tags = tags;
          const result = creating ? await onCommand('skill.draft', input) : await onCommand('skill.revise', { ...input, nodeId: editor.nodeId, expectedRevision: editor.expectedRevision });
          if (result) {
            setEditor(null); setConfirm(null); setPendingGuard(null);
            if (creating) { setMode('drafts'); const createdId = result && typeof result === 'object' ? (result.id || result.nodeId || (result.node && result.node.id) || null) : null; setChosenId(createdId); }
            else { setMode('drafts'); setChosenId(editor.nodeId); }
            resetDetailView();
          }
        };
        return h('section', { className: 'ew-editor', 'data-engram-skill-editor': editor.mode, 'data-engram-skill-editor-dirty': editorDirty ? 'true' : 'false' },
          importOpen ? null : pendingGuardUI,
          h('h3', { className: 'ew-editor-title' }, tr(creating ? 'studio.editor.new' : 'studio.editor.revise')),
          h('p', { className: 'ew-editor-hint' }, tr(creating ? 'studio.editor.hint.new' : 'studio.editor.hint.revise')),
          h('div', { className: 'ew-form-grid' },
            editorField('name', false, false), editorField('description', false, false), editorField('whenToUse', false, true), editorField('tags', false, false),
            h('label', { className: 'ew-field ew-field-wide', key: 'flags' }, h('span', null, tr('studio.detail.metadata')), h('span', { style: { display: 'flex', gap: '14px', flexWrap: 'wrap', fontSize: '12px', color: 'var(--dsw-alias-label-primary)' } }, h('span', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center', whiteSpace: 'nowrap' } }, h('input', { type: 'checkbox', checked: !!editor.disableModelInvocation, 'data-engram-skill-editor-field': 'disableModelInvocation', onChange: (event) => setEditor({ ...editor, disableModelInvocation: !!(event && event.target && event.target.checked) }) }), tr('studio.field.model')), h('span', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center', whiteSpace: 'nowrap' } }, h('input', { type: 'checkbox', checked: !!editor.userInvocable, 'data-engram-skill-editor-field': 'userInvocable', onChange: (event) => setEditor({ ...editor, userInvocable: !!(event && event.target && event.target.checked) }) }), tr('studio.field.user')))),
            editorField('body', true, true)),
          h('div', { className: 'ew-form-actions' },
            h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy || !valid, 'data-engram-skill-editor-submit': editor.mode, onClick: submit }, tr(creating ? 'studio.create' : 'studio.save.revision')),
            creating ? h('button', { type: 'button', className: 'ew-btn', disabled: busy, 'data-engram-skill-template': '', onClick: () => setEditor({ ...editor, name: 'My workflow', description: 'A reusable workflow captured as an Engram skill.', whenToUse: 'When this workflow applies.', tags: 'engram, workflow', body: '## Purpose\nDescribe the outcome.\n\n## Steps\n1. First step.\n2. Second step.' }) }, tr('studio.template')) : null,
            creating ? h('span', { className: 'ew-subtle', 'data-engram-skill-template-hint': '' }, tr('studio.template.hint')) : null,
            h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-skill-editor-cancel': '', onClick: () => { if (busy) return; if (editorDirty) { setPendingGuard({ kind: 'cancel' }); return; } setEditor(null); } }, tr('studio.cancel'))));
      })() : null;
      const fileErrorKey = (code) => code === 'SKILL_FILE_NOT_FOUND' ? 'studio.files.error.notFound' : code === 'SKILL_FILE_NOT_TEXT' ? 'studio.files.error.notText' : code === 'SKILL_FILE_TOO_LARGE' ? 'studio.files.error.tooLarge' : code === 'SKILL_CONTENT_CORRUPT' ? 'studio.files.error.corrupt' : null;
      const documentUI = (() => {
        if (mode === 'external') {
          if (!selectedExt) return h('div', { className: 'ew-review' }, h('div', { className: 'ew-review-head' }, h('div', null, h('span', { className: 'ew-micro' }, tr('skills.eyebrow')), h('h3', { className: 'ew-review-title' }, tr('studio.filter.external')))), h('div', { className: 'ew-review-body' }, h('div', { className: 'ew-notice' }, tr('studio.empty.external'))));
          const acts = externalActions(selectedExt);
          const rootIndex = extRootIndexOf(selectedExt); const rootInfo = extRoots.find((root) => root.index === rootIndex) || null;
          const winner = selectedExt.shadowedBy ? extEntries.find((entry) => entry.id === selectedExt.shadowedBy) || null : null;
          const flagsText = tr('studio.external.flagsValue', { model: selectedExt.disableModelInvocation === true ? tr('studio.flag.no') : tr('studio.flag.yes'), user: selectedExt.userInvocable === false ? tr('studio.flag.no') : tr('studio.flag.yes') });
          const digest = typeof selectedExt.digest === 'string' && selectedExt.digest.length > 0 ? selectedExt.digest : null;
          const disabledBy = Array.isArray(selectedExt.disabledBy) ? selectedExt.disabledBy : [];
          const shadowNote = selectedExt.status === 'shadowed' ? h('div', { className: 'ew-notice', 'data-engram-external-shadow-note': selectedExt.shadowedBy || '' }, winner ? tr('studio.external.shadowedBy', { name: winner.name || winner.displayPath || winner.id, id: selectedExt.shadowedBy }) : tr('studio.external.shadowedUnknown', { id: selectedExt.shadowedBy || tr('common.unknown') }), winner ? h('button', { type: 'button', className: 'ew-btn', 'data-engram-external-shadow-winner': winner.id, disabled: busy, onClick: () => chooseShadowWinner(winner.id) }, winner.name || winner.displayPath || winner.id) : null) : null;
          const changedNote = selectedExt.status === 'changed' ? h('div', { className: 'ew-notice', 'data-engram-external-changed-note': '' }, tr('studio.external.changedNote')) : null;
          const disabledNote = selectedExt.status === 'disabled' && disabledBy.length > 0 ? h('div', { className: 'ew-subtle', 'data-engram-external-disabled-by': disabledBy.join(',') }, disabledBy.map((kind) => kind === 'config' ? tr('studio.external.disabledConfig') : kind === 'overlay' ? tr('studio.external.disabledOverlay') : String(kind)).join(' ')) : null;
          const invalidNote = selectedExt.status === 'invalid' && selectedExt.error ? h('div', { className: 'ew-alert', role: 'alert', 'data-engram-external-error': selectedExt.error.code || '' }, h('strong', null, tr('studio.external.error')), h('div', null, String(selectedExt.error.code || tr('common.unknown')) + ' — ' + String(selectedExt.error.message || ''))) : null;
          return h('article', { className: 'ew-review', 'data-engram-external-detail': selectedExt.id, 'data-engram-external-status': selectedExt.status },
            h('header', { className: 'ew-review-head' }, h('div', { style: { minWidth: 0 } }, h('span', { className: 'ew-micro' }, tr('studio.filter.external')), h('h3', { className: 'ew-review-title' }, selectedExt.name || selectedExt.displayPath || selectedExt.id), h('p', { className: 'ew-review-sub' }, selectedExt.alias || selectedExt.displayPath || selectedExt.id)), h('span', { className: 'ew-pill ew-pill-quiet' }, externalStatusLabel(selectedExt.status))),
            h('div', { className: 'ew-review-body' },
              h('div', { className: 'ew-notice' }, tr('studio.external.lead')),
              selectedExt.description ? h('p', { className: 'ew-meta-value' }, selectedExt.description) : null,
              selectedExt.whenToUse ? h('div', { className: 'ew-when' }, h('span', { className: 'ew-micro' }, tr('studio.detail.when')), h('p', null, selectedExt.whenToUse)) : null,
              h('div', { className: 'ew-meta-grid' },
                h('div', null, h('span', { className: 'ew-micro' }, tr('studio.field.name')), h('div', { className: 'ew-meta-value' }, selectedExt.name || '—')),
                h('div', null, h('span', { className: 'ew-micro' }, tr('studio.external.alias')), h('div', { className: 'ew-meta-value ew-mono' }, selectedExt.alias || '—')),
                h('div', null, h('span', { className: 'ew-micro' }, tr('studio.external.status')), h('div', { className: 'ew-meta-value' }, externalStatusLabel(selectedExt.status))),
                h('div', { 'data-engram-external-root': String(rootIndex) }, h('span', { className: 'ew-micro' }, tr('studio.external.root')), h('div', { className: 'ew-meta-value', title: rootInfo ? rootInfo.path : undefined }, tr('studio.external.rootChip', { index: rootIndex, priority: tr('studio.external.priority.' + (rootIndex === 0 ? 'highest' : 'lower')) }) + (rootInfo ? ' · ' + rootInfo.path : ''))),
                h('div', null, h('span', { className: 'ew-micro' }, tr('studio.external.kind')), h('div', { className: 'ew-meta-value' }, String(selectedExt.kind || tr('common.unknown')))),
                h('div', null, h('span', { className: 'ew-micro' }, tr('studio.external.displayPath')), h('div', { className: 'ew-meta-value ew-mono' }, selectedExt.displayPath || '—')),
                h('div', { 'data-engram-external-digest': digest || '' }, h('span', { className: 'ew-micro' }, tr('studio.external.digest')), digest ? h('details', null, h('summary', { className: 'ew-mono' }, digest.slice(0, 12) + '…'), h('div', { className: 'ew-mono ew-subtle' }, tr('studio.external.showFullDigest') + ': ' + digest)) : h('div', { className: 'ew-meta-value' }, tr('common.unknown'))),
                h('div', { 'data-engram-external-effective': selectedExt.effective === true ? 'true' : 'false' }, h('span', { className: 'ew-micro' }, tr('studio.external.effective')), h('div', { className: 'ew-meta-value' }, selectedExt.effective === true ? tr('studio.flag.yes') : tr('studio.flag.no'))),
                h('div', { 'data-engram-external-flags': '' }, h('span', { className: 'ew-micro' }, tr('studio.external.flags')), h('div', { className: 'ew-meta-value' }, flagsText))),
              shadowNote, changedNote, disabledNote, invalidNote),
            h('div', { className: 'ew-actionbar' }, ...acts.map(([action, labelKey]) => h('button', { key: action, type: 'button', className: 'ew-btn', disabled: busy, 'data-engram-command': action, 'data-engram-external-id': selectedExt.id, onClick: () => runExternal(action, selectedExt.id) }, tr(labelKey || action))), acts.length === 0 ? h('span', { className: 'ew-action-note' }, tr('studio.external.noActions')) : null));
        }
        if (!selected) return h('div', { className: 'ew-review' }, h('div', { className: 'ew-review-body' }, h('div', { className: 'ew-notice' }, tr('studio.detail.choose'))));
        if (detail.status === 'loading' || (detail.status === 'ready' && !current)) return h('div', { className: 'ew-review', 'data-engram-skill-detail-status': 'loading' }, h('div', { className: 'ew-review-head' }, h('div', { style: { flex: 1 } }, h('span', { className: 'ew-micro' }, tr('studio.detail.loading')), h('div', { className: 'ew-skel', style: { width: '42%' } }), h('div', { className: 'ew-skel', style: { width: '78%' } }))));
        if (detail.status === 'error') return h('div', { className: 'ew-review' }, h('div', { className: 'ew-review-body' }, h('div', { className: 'ew-notice' }, tr('studio.detail.error', { error: String(detail.error || '') }), ' ', h('button', { type: 'button', className: 'ew-btn', onClick: () => setReloadTick(reloadTick + 1) }, tr('studio.retry')))));
        if (!current) return h('div', { className: 'ew-review' }, h('div', { className: 'ew-review-body' }, h('div', { className: 'ew-notice' }, tr('studio.detail.choose'))));
        const origin = current.provenance || {}; const originKind = ['sleep', 'fork', 'import', 'local'].includes(origin.origin) ? origin.origin : 'unknown'; const originIsSleep = originKind === 'sleep'; const originIsUnknown = originKind === 'unknown'; const flags = (v) => v === true ? tr('studio.flag.yes') : v === false ? tr('studio.flag.no') : tr('studio.flag.unset'); const rev = current.revision; const tags = Array.isArray(current.tags) ? current.tags : []; const historyAsc = Array.isArray(current.history) ? current.history : [];
        const actions = Array.isArray(current.actions) ? current.actions : [];
        const buttonLabel = { activate: 'studio.action.activate', revise: 'studio.action.revise', deprecate: 'studio.action.deprecate', retire: 'studio.action.retire', restore: 'studio.action.restore' };
        const sleepSource = origin.sourceId ?? (origin.refs ? origin.refs.sourceId : undefined) ?? null; const sleepBatch = origin.batchId ?? (origin.refs ? origin.refs.batchId : undefined) ?? null; const sleepItem = origin.itemIndex ?? (origin.refs ? origin.refs.itemIndex : undefined) ?? null; const sleepStatus = origin.status ?? (origin.refs ? origin.refs.status : undefined) ?? null; const sleepTime = origin.createdAt ?? (origin.refs ? origin.refs.time : undefined) ?? null;
        const originFirstSummary = originKind === 'sleep' ? tr('studio.origin.summary.sleep', { source: sleepSource || tr('common.unknown'), batch: sleepBatch || tr('common.unknown') }) : originKind === 'fork' ? tr('studio.origin.summary.fork', { source: origin.refs && origin.refs.externalId ? origin.refs.externalId : tr('common.unknown') }) : originKind === 'import' ? tr('studio.origin.summary.import', { filename: origin.refs && origin.refs.filename ? origin.refs.filename : tr('common.unknown') }) : originIsUnknown ? tr('studio.origin.summary.unknown') : tr('studio.origin.summary.local');
        const firstRevision = historyAsc.length > 0 ? historyAsc[0] : null;
        let latestEdit = null; if (firstRevision && Number.isFinite(Number(firstRevision.revision))) { for (const entry of historyAsc) { if (Number(entry.revision) > Number(firstRevision.revision) && (!latestEdit || Number(entry.revision) >= Number(latestEdit.revision))) latestEdit = entry; } }
        const latestSummary = latestEdit ? tr('studio.origin.latest', { revision: latestEdit.revision, time: formatTime(latestEdit.createdAt), actor: latestEdit.actor || tr('common.unknown'), reason: latestEdit.reason ? ' · ' + latestEdit.reason : '' }) : tr('studio.origin.latest.none');
        const bodyNotice = bodyReady ? h('div', { className: 'ew-doc', 'data-engram-skill-doc': '' }, renderSkillDocument(bodyText)) : h('div', { className: 'ew-notice ew-doc-error', style: { margin: '4px 0 16px' }, 'data-engram-skill-body-error': bodyError || 'SKILL_BODY_EMPTY' }, tr('studio.error.emptyBody') + (bodyError ? ' (' + bodyError + ')' : ''), ' ', h('button', { type: 'button', className: 'ew-btn', 'data-engram-skill-body-retry': '', onClick: () => { setDetail({ status: 'loading', id: selectedId, detail: null, error: null, stamp }); setReloadTick(reloadTick + 1); } }, tr('studio.retry')));
        const sleepStatusKey = ['created', 'duplicate', 'failed'].includes(sleepStatus) ? sleepStatus : 'unknown';
        const sourceBody = originKind === 'sleep'
          ? h('div', { className: 'ew-stack-gap' },
              h('div', { className: 'ew-meta-value', 'data-engram-sleep-source': '' }, tr('studio.origin.sleepMeta', { source: sleepSource || tr('common.unknown'), batch: sleepBatch || tr('common.unknown'), item: sleepItem === null || sleepItem === undefined ? tr('common.unknown') : sleepItem, time: sleepTime ? formatTime(sleepTime) : tr('common.unknown') })),
              h('div', { className: 'ew-meta-value', 'data-engram-sleep-status': sleepStatus || 'unknown' }, tr('studio.sleep.statusLine', { status: tr('studio.sleep.status.' + sleepStatusKey) })),
              h('div', { className: 'ew-subtle', 'data-engram-sleep-evidence-none': '' }, tr('studio.evidence.none')))
          : originKind === 'fork' ? h('div', { className: 'ew-meta-value' }, tr('studio.origin.fork', { id: origin.refs && origin.refs.externalId ? origin.refs.externalId : tr('common.unknown') }))
          : originKind === 'import' ? h('div', { className: 'ew-meta-value' }, tr('studio.origin.import', { filename: origin.refs && origin.refs.filename ? origin.refs.filename : tr('common.unknown'), hash: origin.refs && origin.refs.sourceHash ? String(origin.refs.sourceHash).slice(0, 16) : tr('common.unknown') }))
          : originIsUnknown ? h('div', { className: 'ew-meta-value' }, tr('studio.origin.unknown')) : h('div', { className: 'ew-meta-value' }, tr('studio.origin.local'));
        const sourceSection = h('section', { className: 'ew-block', 'data-engram-skill-source': '' }, h('span', { className: 'ew-micro' }, tr('studio.detail.source')), sourceBody);
        const historySection = h('section', { className: 'ew-block', 'data-engram-skill-history': '' }, h('span', { className: 'ew-micro' }, tr('studio.detail.history')), historyAsc.length === 0 ? h('div', { className: 'ew-meta-value' }, tr('studio.timeline.empty')) : h('ul', { className: 'ew-timeline' }, ...historyAsc.slice().reverse().map((entry) => h('li', { key: 'rev:' + entry.revision }, h('time', null, formatTime(entry.createdAt)), h('div', null, h('span', { className: 'ew-strong' }, '#' + entry.revision + ' · ' + stateLabel(entry.state)), (entry.actor ? ' · ' + entry.actor : '') + (entry.reason ? ' · ' + entry.reason : ''))))));
        const reviewsSection = h('section', { className: 'ew-block', 'data-engram-skill-reviews': '' }, h('span', { className: 'ew-micro' }, tr('studio.detail.reviews')), h('div', { className: 'ew-subtle', 'data-engram-reviewer-disclaimer': '' }, tr('studio.reviewer.disclaimer')), !current.reviews || current.reviews.length === 0 ? h('div', { className: 'ew-meta-value' }, tr('studio.reviews.empty')) : h('ul', { className: 'ew-timeline' }, ...current.reviews.slice().reverse().map((review) => h('li', { key: 'review:' + review.id }, h('time', null, formatTime(review.createdAt)), h('div', null, h('span', { className: 'ew-strong' }, tr('studio.reviewedBy', { decision: review.decision, reviewer: review.reviewer || '—' })), review.note ? ' · ' + review.note : '')))));
        const currentFile = fileView && fileView.id === selectedId && fileView.path === activeFilePath ? fileView : { status: 'idle', id: selectedId, path: activeFilePath, file: null, error: null };
        const fileHead = h('div', { className: 'ew-file-head' }, h('span', { className: 'ew-mono' }, activeFilePath), activeFileEntry ? h('span', null, tr('studio.import.bytes', { size: activeFileEntry.size })) : null, activeFileEntry && activeFileEntry.sha256 ? h('span', { className: 'ew-mono' }, String(activeFileEntry.sha256).slice(0, 12)) : null, activeFileEntry ? h('span', null, tr(skillFileRoleKey(activeFileEntry.role))) : null, h('span', { className: 'ew-pill ew-pill-quiet' }, tr('studio.files.readonly')));
        const fileErrorNode = currentFile.status === 'error' ? (() => { const err = currentFile.error || {}; const key = fileErrorKey(err.code); const details = err.details && typeof err.details === 'object' ? err.details : null; return h('div', { className: 'ew-alert', role: 'alert', 'data-engram-skill-file-error': err.code || 'SKILL_FILE_UNAVAILABLE' }, h('div', null, key ? tr(key) : tr('studio.files.error.unknown', { code: err.code || tr('common.unknown') })), details ? h('div', { className: 'ew-subtle' }, [details.path, details.size !== undefined ? tr('studio.import.bytes', { size: details.size }) : null, details.sha256 ? String(details.sha256).slice(0, 12) : null, details.role ? tr(skillFileRoleKey(details.role)) : null].filter((value) => value !== null && value !== undefined).join(' · ')) : null, h('button', { type: 'button', className: 'ew-btn', 'data-engram-skill-file-retry': '', onClick: () => { setFileView({ status: 'loading', id: selectedId, path: activeFilePath, file: null, error: null }); setFileReloadTick(fileReloadTick + 1); } }, tr('studio.files.retry'))); })() : null;
        const filesUI = h('div', { className: 'ew-review-body', 'data-engram-skill-files': '' },
          h('div', { className: 'ew-file-split' },
            h('div', { className: 'ew-file-list', role: 'listbox', 'aria-label': tr('studio.detail.files') }, ...fileEntries.map((entry) => h('button', { key: entry.path, type: 'button', className: 'ew-file-row', role: 'option', 'aria-selected': activeFilePath === entry.path ? 'true' : 'false', 'data-engram-skill-file': entry.path, onClick: () => setSelectedFile(entry.path) }, h('span', { className: 'ew-mono' }, entry.path), h('span', { className: 'ew-subtle' }, ' · ' + tr(skillFileRoleKey(entry.role)) + ' · ' + tr('studio.import.bytes', { size: entry.size }))))),
            h('div', { className: 'ew-file-main', 'data-engram-skill-file-view': activeFilePath }, fileHead,
              currentFile.status === 'loading' ? h('div', { className: 'ew-notice', 'data-engram-skill-file-loading': '' }, tr('studio.files.loading'))
                : currentFile.status === 'error' ? fileErrorNode
                  : currentFile.status === 'ready' && currentFile.file ? h('pre', { className: 'ew-file-pre', 'data-engram-skill-file-content': activeFilePath }, currentFile.file.content)
                    : h('div', { className: 'ew-notice' }, tr('studio.files.select')))));
        const recordsUI = h('div', { 'data-engram-skill-records': '' }, sourceSection, historySection, reviewsSection);
        const defaultBodyUI = h('div', { className: 'ew-review-body' },
          current.whenToUse ? h('div', { className: 'ew-when' }, h('span', { className: 'ew-micro' }, tr('studio.detail.when')), h('p', null, current.whenToUse)) : null,
          bodyNotice,
          h('div', { className: 'ew-meta-grid' },
            h('div', null, h('span', { className: 'ew-micro' }, tr('studio.detail.metadata')), h('div', { className: 'ew-meta-value' }, tr('studio.detail.revision', { revision: rev }) + (current.revHash ? ' · ' + String(current.revHash).slice(0, 8) : ''))),
            h('div', null, h('span', { className: 'ew-micro' }, tr('studio.flag.model')), h('div', { className: 'ew-meta-value' }, flags(current.disableModelInvocation))),
            h('div', null, h('span', { className: 'ew-micro' }, tr('studio.flag.user')), h('div', { className: 'ew-meta-value' }, flags(current.userInvocable))),
            h('div', null, h('span', { className: 'ew-micro' }, tr('studio.detail.files')), h('div', { className: 'ew-meta-value' }, fileEntries.length ? tr('studio.files.count', { count: fileEntries.length }) : tr('studio.files.empty')))),
          tags.length ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', margin: '14px 24px 0' } }, ...tags.map((tag) => h('span', { key: 't:' + tag, className: 'ew-pill ew-pill-quiet' }, '#' + tag))) : null);
        const subTabDefs = [['body', tr('studio.detail.tab.body')], ['files', tr('studio.detail.tab.files', { count: fileEntries.length })], ['records', tr('studio.detail.tab.records')]];
        return h('article', { className: 'ew-review', 'data-engram-skill-detail': selected.id, 'data-engram-skill-detail-status': 'ready' },
          h('header', { className: 'ew-review-head' }, h('div', { style: { minWidth: 0 } }, h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' } }, h('span', { className: 'ew-pill ' + (originIsSleep ? 'ew-pill-accent' : 'ew-pill-quiet') }, originLabel(origin.origin)), statePill(current.state), h('span', { className: 'ew-pill ew-pill-quiet' }, '# ' + rev)), h('h3', { className: 'ew-review-title' }, current.name || selected.id), h('p', { className: 'ew-review-sub' }, current.description || '—'), h('p', { className: 'ew-origin-summary', 'data-engram-skill-origin-summary': '' }, originFirstSummary + ' · ' + latestSummary)), h('span', { style: { color: 'var(--dsw-alias-label-caption)', fontSize: '12px', whiteSpace: 'nowrap', paddingTop: '3px' } }, tr('studio.detail.updated', { time: formatTime(current.updatedAt) }))),
          h('div', { className: 'ew-tabs', role: 'tablist', 'aria-label': tr('studio.detail.document') }, ...subTabDefs.map(([key, label]) => h('button', { key: key, type: 'button', role: 'tab', className: 'ew-tab', 'aria-selected': subTab === key ? 'true' : 'false', 'data-engram-skill-subtab': key, onClick: () => setSubTab(key) }, label))),
          subTab === 'files' ? filesUI : subTab === 'records' ? recordsUI : defaultBodyUI,
          confirm ? h('div', { className: 'ew-notice ew-confirmer', 'data-engram-skill-confirm': confirm }, tr(confirm === 'retire' ? 'studio.confirm.retire' : 'studio.confirm.deprecate'), ' ', h('button', { type: 'button', className: 'ew-btn', disabled: busy || !bodyReady, 'data-engram-skill-confirm-yes': confirm, onClick: async () => { const result = await onCommand('skill.' + confirm, { nodeId: selected.id, expectedRevision: rev }); if (result) followNode(selected.id, result, confirm === 'deprecate' ? 'deprecated' : 'retired'); afterCommand(result); } }, tr('studio.confirm')), ' ', h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, onClick: () => setConfirm(null) }, tr('studio.cancel'))) : null,
          h('div', { className: 'ew-actionbar' },
            actions.includes('activate') ? h('label', { className: 'ew-reviewer' }, tr('reviewer.scope'), h('input', { type: 'text', value: reviewer, 'data-engram-reviewer': '', placeholder: tr('reviewer.placeholder'), 'aria-label': tr('reviewer.scope'), onChange: (event) => onReviewerChange(event && event.target ? event.target.value : '') })) : null,
            h('span', { className: 'ew-action-note' }, !bodyReady ? tr('studio.body.blocked') : actions.includes('activate') ? tr(trimmedReviewer.length === 0 ? 'studio.reviewer.hint' : 'studio.draft.note') : tr('studio.detail.updated', { time: formatTime(current.updatedAt) })),
            ...actions.map((verb) => h('button', { key: verb, type: 'button', className: 'ew-btn ' + (verb === 'activate' ? 'ew-btn-primary' : verb === 'retire' || verb === 'deprecate' ? 'ew-btn-danger' : ''), disabled: busy || !bodyReady || (verb === 'activate' && trimmedReviewer.length === 0), 'data-engram-command': 'skill.' + verb, 'data-engram-node': selected.id, 'data-engram-skill-action': verb, onClick: () => runVerb(verb) }, tr(buttonLabel[verb] || verb)))));
      })();
      const extListRows = visibleExt.map((entry) => h('button', { key: entry.id, type: 'button', className: 'ew-row', disabled: busy, 'data-engram-external-item': entry.id, 'data-engram-external-status': entry.status, 'aria-pressed': selectedExt && selectedExt.id === entry.id ? 'true' : 'false', onClick: () => chooseRow(entry.id) }, h('span', { className: 'ew-row-title' }, entry.name || entry.displayPath || entry.id), h('span', { className: 'ew-row-desc' }, entry.description || entry.displayPath || entry.alias || entry.id), h('span', { className: 'ew-row-meta' }, h('span', { className: 'ew-pill ew-pill-quiet' }, externalStatusLabel(entry.status)), h('span', { className: 'ew-pill ew-pill-quiet' }, extRootChip(entry)), entry.alias ? h('span', { className: 'ew-mono' }, entry.alias) : null)));
      const extMissingRows = visibleMissing.map((entry) => h('div', { key: 'missing:' + entry.id, className: 'ew-row', 'data-engram-external-missing': entry.id, 'aria-disabled': 'true' }, h('span', { className: 'ew-row-title' }, entry.displayPath || entry.id), h('span', { className: 'ew-row-desc' }, tr('studio.external.missingNote')), h('span', { className: 'ew-row-meta' }, h('span', { className: 'ew-pill ew-pill-quiet' }, externalStatusLabel('missing')), entry.rootIndex !== undefined ? h('span', null, extRootChip(entry)) : null)));
      const listUI = mode === 'external'
        ? h('div', { 'data-engram-external-list': '' }, ...(extListRows.length || extMissingRows.length ? [...extListRows, ...extMissingRows] : [h('div', { key: 'ext-empty', className: 'ew-list-empty' }, tr('studio.empty.external'))]))
        : visible.length ? visible.map((item) => h('button', { key: item.id, type: 'button', className: 'ew-row', disabled: busy, 'data-engram-skill-row': item.id, 'aria-pressed': selected && selected.id === item.id ? 'true' : 'false', onClick: () => chooseRow(item.id) }, h('span', { className: 'ew-row-title' }, item.name || item.id), h('span', { className: 'ew-row-desc' }, item.description || '—'), h('span', { className: 'ew-row-meta' }, h('span', { className: 'ew-pill ' + (item.origin === 'sleep' || item.origin === 'import' || item.origin === 'fork' ? 'ew-pill-accent' : 'ew-pill-quiet') }, originLabel(item.origin)), statePill(item.state), h('span', null, formatTime(item.updatedAt))))) : h('div', { className: 'ew-list-empty' }, tr('studio.empty.' + mode));
      const tabDefs = ['drafts', 'active', 'deprecated', 'retired', 'external'];
      const invalidEntries = extEntries.filter((entry) => entry.status === 'invalid');
      const attentionParts = [];
      if (extDiagnostics.length) attentionParts.push(h('div', { key: 'diag', 'data-engram-external-diagnostic-list': '' }, h('strong', null, tr('studio.external.diagnostics')), h('ul', { className: 'ew-diag-list' }, ...extDiagnostics.map((item, index) => h('li', { key: 'ed:' + index, 'data-engram-external-diagnostic': item.code || '' }, tr('studio.external.diagnosticLine', { code: item.code || tr('common.unknown'), rootIndex: item.rootIndex ?? tr('common.unknown'), path: item.path || tr('common.unknown') }))))));
      if (invalidEntries.length) attentionParts.push(h('div', { key: 'invalid', 'data-engram-external-invalid-list': '' }, h('strong', null, tr('studio.external.invalidEntries')), h('ul', { className: 'ew-diag-list' }, ...invalidEntries.map((entry) => h('li', { key: 'inv:' + entry.id, 'data-engram-external-invalid': entry.id }, (entry.displayPath || entry.id) + ' — ' + String(entry.error && entry.error.code || tr('common.unknown')) + (entry.error && entry.error.message ? ' · ' + entry.error.message : ''))))));
      if (extMissing.length) attentionParts.push(h('div', { key: 'missing', 'data-engram-external-missing-list': '' }, h('strong', null, tr('studio.external.missingEntries')), h('div', { className: 'ew-subtle' }, tr('studio.external.missingNote')), h('ul', { className: 'ew-diag-list' }, ...extMissing.map((entry) => h('li', { key: 'ms:' + entry.id, 'data-engram-external-missing-ref': entry.id }, (entry.displayPath || entry.id) + ' · ' + externalStatusLabel('missing'))))));
      const attentionUI = mode === 'external' && attentionParts.length > 0 ? h('section', { className: 'ew-notice', 'data-engram-external-attention': '', style: { marginBottom: '12px' } }, h('strong', null, tr('studio.external.needAttention')), ...attentionParts) : null;
      const rootsUI = mode === 'external' && extRoots.length > 0 ? h('div', { className: 'ew-subtle', 'data-engram-external-roots': '' }, tr('studio.external.roots') + ': ' + extRoots.map((root) => '#' + root.index + ' ' + root.path + ' (' + tr('studio.external.priority.' + (root.priority === 'highest' ? 'highest' : 'lower')) + ')').join(' · ')) : null;
      const extSwitchNote = mode === 'external' && (!capabilities.external || !capabilities.externalOverlay || !capabilities.externalFork) ? h('div', { className: 'ew-notice', 'data-engram-external-switch-note': '' }, !capabilities.external ? tr('studio.external.switchOff') : [!capabilities.externalOverlay ? tr('studio.external.overlayOff') : '', !capabilities.externalFork ? tr('studio.external.forkOff') : ''].filter(Boolean).join(' ')) : null;
      const warningsUI = importWarnings.length > 0 ? h('div', { className: 'ew-notice', role: 'status', 'data-engram-import-warnings': '' }, h('strong', null, tr('studio.import.warnings')), h('ul', { className: 'ew-diag-list' }, ...importWarnings.map((warning, index) => h('li', { key: 'iw:' + index, 'data-engram-import-warning': warning.code || '' }, String(warning.code || '') + (warning.field ? ' · ' + warning.field : '') + (Array.isArray(warning.sameNameIds) && warning.sameNameIds.length ? ' · ' + warning.sameNameIds.join(', ') : '') + ' — ' + String(warning.message || '')))), h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', 'data-engram-import-warnings-dismiss': '', onClick: () => setImportWarnings([]) }, tr('studio.import.dismiss'))) : null;
      const noticeUI = importNotice ? h('div', { className: 'ew-notice', role: 'status', 'aria-live': 'polite', 'data-engram-import-notice': '' }, importNotice) : null;
      const batchConfirmUI = batchConfirm ? h('div', { className: 'ew-alert', role: 'alert', 'data-engram-skill-batch-confirm': batchConfirm.decision, 'data-engram-skill-batch-confirm-count': String(batchConfirm.items.length), style: { marginTop: '8px', display: 'block' } },
        h('strong', null, tr('studio.batch.confirmTitle', { action: tr('studio.batch.action.' + batchConfirm.decision) })),
        h('ul', { className: 'ew-diag-list' }, ...batchConfirm.items.map((entry) => h('li', { key: 'bc:' + entry.nodeId, 'data-engram-skill-batch-confirm-item': entry.nodeId, 'data-revision': String(entry.expectedRevision), 'data-revhash': entry.revHash }, tr('studio.batch.confirmLine', { title: entry.title, revision: entry.expectedRevision, revHash: entry.revHash })))),
        h('div', { className: 'ew-subtle' }, tr('studio.batch.confirmNote')),
        h('div', { className: 'ew-form-actions' },
          h('button', { type: 'button', className: 'ew-btn ew-btn-primary', 'data-engram-skill-batch-confirm-yes': batchConfirm.decision, disabled: batchLocked, onClick: confirmBatch }, tr('studio.batch.confirm')),
          h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', 'data-engram-skill-batch-confirm-cancel': '', disabled: batchBusy, onClick: cancelBatchConfirm }, tr('studio.batch.cancel')))) : null;
      const batchResultUI = batchResult ? (() => {
        const titleFor = (id) => { const row = items.find((entry) => entry.id === id); return row && typeof row.name === 'string' && row.name.length > 0 ? row.name : id; };
        if (batchResult.error) return h('div', { className: 'ew-alert', role: 'alert', 'data-engram-skill-batch-result': batchResult.decision, 'data-engram-skill-batch-result-ok': 'false', 'data-engram-skill-batch-error': batchResult.error.code || 'SKILL_REVIEW_BATCH_FAILED' }, tr('studio.batch.error', { code: batchResult.error.code || tr('common.unknown') }) + (batchResult.error.message ? ' — ' + batchResult.error.message : ''));
        const summary = batchResult.summary || { requested: batchResult.results.length, succeeded: batchResult.results.filter((entry) => entry.ok === true).length, failed: batchResult.results.filter((entry) => entry.ok !== true).length };
        const failedCount = Number(summary.failed) || 0;
        const statusKey = batchResult.ok === true ? 'studio.batch.allOk' : (batchResult.partial === true ? 'studio.batch.partial' : 'studio.batch.failed');
        return h('div', { className: 'ew-alert', role: 'status', 'data-engram-skill-batch-result': batchResult.decision, 'data-engram-skill-batch-result-ok': batchResult.ok === true ? 'true' : 'false', 'data-engram-skill-batch-result-partial': batchResult.partial === true ? 'true' : 'false', 'data-engram-skill-batch-succeeded': String(summary.succeeded ?? 0), 'data-engram-skill-batch-failed': String(failedCount) },
          h('strong', { 'data-engram-skill-batch-result-summary': '' }, tr('studio.batch.resultTitle', { decision: batchResult.decision, succeeded: summary.succeeded ?? 0, failed: failedCount }) + ' · ' + tr(statusKey)),
          h('ul', { className: 'ew-diag-list' }, ...batchResult.results.map((entry) => h('li', { key: 'br:' + entry.index + ':' + entry.nodeId, 'data-engram-skill-batch-result-item': entry.nodeId, 'data-ok': entry.ok === true ? 'true' : 'false', 'data-code': entry.ok === true ? '' : String(entry.code || '') }, entry.ok === true ? tr('studio.batch.resultItemOk', { title: titleFor(entry.nodeId) }) : tr('studio.batch.resultItemFailed', { title: titleFor(entry.nodeId), code: String(entry.code || 'SKILL_BATCH_FAILED') + (entry.message ? ' — ' + entry.message : '') })))));
      })() : null;
      const batchUI = h('section', { className: 'ew-notice', 'data-engram-skill-batch': '1', 'data-engram-skill-batch-pending': String(draftRows.length), 'data-engram-skill-batch-stale': String(staleDraftCount), 'data-engram-skill-batch-busy': batchLocked ? 'true' : 'false', 'data-engram-skill-batch-readonly': batchReadonly ? 'true' : 'false', style: { marginBottom: '12px', display: 'block' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
          h('strong', null, tr('studio.batch.title')),
          h('span', { 'data-engram-skill-batch-stats': '' }, tr('studio.batch.stats', { pending: draftRows.length, stale: staleDraftCount })),
          h('label', { className: 'ew-reviewer' }, h('input', { type: 'checkbox', checked: draftRows.length > 0 && batchSelectedIds.length === draftRows.length, disabled: batchLocked || draftRows.length === 0, 'data-engram-skill-batch-select-all': '', 'aria-label': tr('studio.batch.selectAll'), onChange: (event) => toggleBatchAll(!!(event && event.target && event.target.checked)) }), tr('studio.batch.selectAll'))),
        h('div', { 'data-engram-skill-batch-queue': '' }, ...(draftRows.length === 0 ? [h('div', { key: 'batch-empty', className: 'ew-subtle' }, tr('studio.batch.empty'))] : draftRows.map((item) => {
          const checked = batchSelectedIds.includes(item.id); const stale = item.staleAdvice && typeof item.staleAdvice === 'object' ? item.staleAdvice : null;
          return h('div', { key: 'batch:' + item.id, 'data-engram-skill-batch-row': item.id, 'data-engram-skill-batch-row-age': item.ageDays === null || item.ageDays === undefined ? '' : String(item.ageDays), style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', padding: '2px 0' } },
            h('input', { type: 'checkbox', checked, disabled: batchLocked, 'data-engram-skill-batch-check': item.id, 'aria-label': tr('studio.batch.selectOne', { name: item.name || item.id }), onChange: (event) => toggleBatch(item.id, !!(event && event.target && event.target.checked)) }),
            h('span', null, (item.name || item.id) + ' · #' + String(item.revision ?? '')),
            h('span', { className: 'ew-mono' }, String(item.revHash || '').slice(0, 12)),
            item.ageDays !== null && item.ageDays !== undefined ? h('span', { className: 'ew-subtle', 'data-engram-skill-batch-row-age-label': String(item.ageDays) }, tr('studio.batch.age', { days: item.ageDays })) : null,
            stale ? h('span', { className: 'ew-subtle', 'data-engram-skill-batch-row-stale': stale.reason || 'draft-stale' }, tr('studio.batch.staleHint', { days: stale.ageDays ?? item.ageDays ?? 0, threshold: stale.thresholdDays ?? 0 })) : null,
            h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', 'data-engram-skill-batch-open': item.id, disabled: !!busy, onClick: () => chooseRow(item.id) }, tr('studio.batch.view')));
        }))),
        staleDraftCount > 0 ? h('div', { className: 'ew-subtle', 'data-engram-skill-batch-stale-note': '' }, tr('studio.batch.staleOnly')) : null,
        h('div', { className: 'ew-form-actions', style: { display: 'flex', alignItems: 'flex-end', gap: '10px', flexWrap: 'wrap' } },
          h('label', { className: 'ew-reviewer' }, tr('reviewer.scope'), h('input', { type: 'text', value: reviewer, 'data-engram-reviewer': '', 'data-engram-skill-batch-reviewer': '', placeholder: tr('reviewer.placeholder'), 'aria-label': tr('reviewer.scope'), disabled: batchLocked, onChange: (event) => onReviewerChange(event && event.target ? event.target.value : '') })),
          h('label', { className: 'ew-field' }, h('span', null, tr('studio.batch.reason')), h('input', { type: 'text', value: batchReason, 'data-engram-skill-batch-reason': '', disabled: batchLocked, onChange: (event) => setBatchReason(event && event.target ? event.target.value : '') })),
          h('label', { className: 'ew-field' }, h('span', null, tr('studio.batch.tags')), h('input', { type: 'text', value: batchTags, 'data-engram-skill-batch-tags': '', disabled: batchLocked, onChange: (event) => setBatchTags(event && event.target ? event.target.value : '') }))),
        h('div', { className: 'ew-form-actions' },
          ...['activate', 'retire', 'label'].map((decision) => h('button', { key: 'batch-action:' + decision, type: 'button', className: 'ew-btn ' + (decision === 'activate' ? 'ew-btn-primary' : decision === 'retire' ? 'ew-btn-danger' : ''), 'data-engram-skill-batch-action': decision, disabled: !batchCan(decision), onClick: () => openBatchConfirm(decision) }, tr('studio.batch.action.' + decision))),
          batchBusy ? h('span', { className: 'ew-subtle', 'data-engram-skill-batch-running': 'true' }, tr('studio.batch.running')) : null,
          h('span', { className: 'ew-subtle', 'data-engram-skill-batch-hint': '' }, batchCan('activate') && batchCan('retire') && batchCan('label') ? '' : tr('studio.batch.disabledHint'))),
        batchConfirmUI, batchResultUI);
      return h('div', { className: 'ew-studio', 'data-engram-skill-studio': '1' },
        h('header', { className: 'ew-head' }, h('div', null, h('p', { className: 'ew-eyebrow' }, tr('skills.eyebrow')), h('h2', { className: 'ew-title' }, tr('workbench.skill-manager')), h('p', { className: 'ew-lead' }, tr('skills.description'))), h('div', { className: 'ew-head-actions' },
          h('button', { type: 'button', className: 'ew-btn ew-btn-primary', 'data-engram-skill-new': '', disabled: busy, onClick: openEditor }, uiIcon('plus', 13), h('span', null, tr('studio.new'))),
          h('button', { type: 'button', ref: importTriggerRef, className: 'ew-btn', 'data-engram-skill-import-open': '', disabled: busy || !capabilities.import, title: !capabilities.import ? tr('studio.import.disabled') : undefined, onClick: openImport }, tr('studio.import.open')))),
        !capabilities.import ? h('div', { className: 'ew-notice', 'data-engram-skill-import-disabled': '' }, tr('studio.import.disabled')) : null,
        noticeUI, warningsUI, importDialogUI, editorUI,
        attentionUI, rootsUI, extSwitchNote,
        h('div', { className: 'ew-segments', role: 'tablist', 'aria-label': tr('workbench.skill-manager') }, ...tabDefs.map((key) => h('button', { key: key, type: 'button', role: 'tab', className: 'ew-segment', disabled: busy, 'aria-selected': mode === key ? 'true' : 'false', 'data-engram-skill-filter': key, onClick: () => chooseMode(key) }, tr('studio.filter.' + key), h('span', { className: 'ew-count' }, String(counts[key]))))),
        (mode === 'deprecated' || mode === 'retired') ? h('div', { className: 'ew-notice', 'data-engram-skill-mode-notice': mode }, tr(mode === 'deprecated' ? 'studio.notice.deprecated' : 'studio.notice.retired')) : null,
        h('div', { className: 'ew-tools' }, h('input', { type: 'search', className: 'ew-search', 'data-engram-skill-search': '', value: query, placeholder: tr('studio.search.placeholder'), 'aria-label': tr('studio.search'), onChange: (event) => setQuery(event && event.target ? event.target.value : '') }), h('span', { style: { color: 'var(--dsw-alias-label-caption)', fontSize: '12px' } }, needle.length > 0 && (mode === 'external' ? visibleExt.length + visibleMissing.length : visible.length) === 0 ? tr('studio.search.empty') : '')),
        mode === 'drafts' ? batchUI : null,
        h('div', { className: 'ew-split' }, h('div', { className: 'ew-list', 'data-engram-skill-list': mode }, h('div', { className: 'ew-list-head' }, h('span', null, tr('studio.filter.' + mode))), listUI), documentUI));
    }


    function EngramPage() {
      if (localeRuntime && typeof React.useSyncExternalStore === 'function') React.useSyncExternalStore((notify) => localeRuntime.subscribe(notify), () => localeRuntime.getSnapshot().revision);
      const useState = React.useState || ((v) => [v, function () {}]);
      const useEffect = React.useEffect || function () {};
      const useRef = React.useRef || ((value) => ({ current: value }));
      const state = useState('home'); const active = state[0]; const setActive = state[1];
      const viewState = useState({ status: 'loading', view: null, error: null, tab: 'home', refreshing: false, refreshError: null }); const payload = viewState[0]; const setPayload = viewState[1];
      const command = useState({ status: 'idle', message: '' }); const commandState = command[0]; const setCommand = command[1];
      const reviewerState = useState(''); const reviewer = reviewerState[0]; const setReviewer = reviewerState[1];
      const refreshState = useState(0); const refreshKey = refreshState[0]; const setRefreshKey = refreshState[1];
      const skillFocusState = useState(null); const skillFocus = skillFocusState[0]; const setSkillFocus = skillFocusState[1];
      const pendingNavState = useState(null); const pendingNav = pendingNavState[0]; const setPendingNav = pendingNavState[1];
      const tabFocusState = useState(null); const tabFocus = tabFocusState[0]; const setTabFocus = tabFocusState[1];
      const lastFailureState = useState(null); const lastFailure = lastFailureState[0]; const setLastFailure = lastFailureState[1];
      const activeRef = useRef(active); activeRef.current = active;
      const payloadRef = useRef(payload); payloadRef.current = payload;
      const viewSeq = useRef(0);
      const guardRef = useRef(null);
      // m8-P4 navigation state/refs are appended after the existing guarded hooks so all earlier hook indexes stay stable.
      const navStateTuple = useState({ loaded: false, position: 'top', expanded: false, notice: null }); const navState = navStateTuple[0]; const setNavState = navStateTuple[1];
      const navSwitchesRef = useRef(null);
      const navTabRefs = useRef({});
      // m8-P5 star overlay hooks are appended after the P4 nav refs so all earlier hook indexes stay stable.
      useStarStoreTick();
      const scrollRef = useRef(null);
      const entryRef = useRef(null);
      const starWasOpenRef = useRef(false);
      // m8-P6 contribution catalog ref is appended after the P5 refs so every earlier hook index stays stable.
      const contributionsRef = useRef({ list: null, errors: [] });
      const tabsNow = () => resolveNavTabs(contributionsRef.current);
      const busy = commandState.status === 'running' || payload.refreshing === true;
      const doRefresh = () => setRefreshKey(refreshKey + 1);
      const selectWorkbench = (id) => { guardRef.current = null; setSkillFocus(null); setPendingNav(null); setTabFocus(null); setCommand({ status: 'idle', message: '' }); setActive(id); };
      const requestTab = (id) => {
        if (busy || pendingNav || id === active) return;
        if (active === 'skill-manager' && guardRef.current && guardRef.current.dirty) { setPendingNav({ kind: 'tab', id }); return; }
        selectWorkbench(id);
      };
      const requestRefresh = () => {
        if (busy || payload.status === 'loading' || pendingNav) return;
        if (active === 'skill-manager' && guardRef.current && guardRef.current.dirty) { setPendingNav({ kind: 'refresh' }); return; }
        doRefresh();
      };
      const confirmDiscard = () => {
        if (busy) return;
        const target = pendingNav; setPendingNav(null);
        if (guardRef.current && typeof guardRef.current.discard === 'function') guardRef.current.discard();
        if (!target) return;
        if (target.kind === 'tab') selectWorkbench(target.id);
        else if (target.kind === 'refresh') doRefresh();
      };
      const openSkill = (id) => { if (busy) return; guardRef.current = null; setTabFocus(null); setCommand({ status: 'idle', message: '' }); setSkillFocus(id); setActive('skill-manager'); };
      const openInbox = (mode, id) => {
        if (busy) return;
        const nextMode = mode === 'library' || mode === 'rules' ? mode : 'pending';
        guardRef.current = null; setSkillFocus(null); setPendingNav(null); setCommand({ status: 'idle', message: '' });
        setTabFocus({ tab: 'inbox', mode: nextMode, id: typeof id === 'string' && id.length > 0 ? id : null });
        setActive('inbox');
      };
      const openControlSwitch = (id) => {
        if (busy) return;
        guardRef.current = null; setSkillFocus(null); setPendingNav(null); setCommand({ status: 'idle', message: '' });
        setTabFocus({ tab: 'controls', switchId: typeof id === 'string' && id.length > 0 ? id : null });
        setActive('controls');
      };
      const openHomeTarget = (target) => {
        if (!target || typeof target !== 'object' || busy) return;
        const tab = target.tab || target.kind;
        if (tab === 'inbox') { openInbox(target.mode, target.id); return; }
        if (tab === 'skill-manager') { if (typeof target.skillId === 'string' && target.skillId.length > 0) openSkill(target.skillId); else selectWorkbench('skill-manager'); return; }
        if (tab === 'controls') { if (typeof target.switchId === 'string' && target.switchId.length > 0) openControlSwitch(target.switchId); else selectWorkbench('controls'); return; }
        if (typeof tab === 'string' && tabsNow().some((entry) => entry.id === tab)) selectWorkbench(tab);
      };
      useEffect(() => {
        let cancelled = false;
        const requestTab = active; const token = ++viewSeq.current; const previous = payloadRef.current;
        const keep = !!previous && previous.status === 'ready' && previous.view && previous.tab === requestTab;
        if (keep) setPayload({ ...previous, refreshing: true, refreshError: null });
        else setPayload({ status: 'loading', view: null, error: null, tab: requestTab, refreshing: false, refreshError: null });
        fetch('engram-api/view?name=' + encodeURIComponent(requestTab), { credentials: 'same-origin', headers: { accept: 'application/json' } })
          .then(async (response) => {
            const body = await response.json().catch(() => null);
            if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status));
            return body.view;
          })
          .then((view) => {
            if (cancelled || viewSeq.current !== token || activeRef.current !== requestTab) return;
            if (requestTab === 'home' && view && view.enabled === false) { setPayload({ status: 'loading', view: null, error: null, tab: 'controls', refreshing: false, refreshError: null }); setActive('controls'); return; }
            setPayload({ status: 'ready', view, error: null, tab: requestTab, refreshing: false, refreshError: null });
          })
          .catch((error) => {
            if (cancelled || viewSeq.current !== token || activeRef.current !== requestTab) return;
            const last = payloadRef.current; const message = String(error && error.message || error);
            setLastFailure({ kind: keep ? 'refresh' : 'load', tab: requestTab, message, at: Date.now() });
            if (last && last.status === 'ready' && last.view && last.tab === requestTab) setPayload({ ...last, refreshing: false, refreshError: message });
            else setPayload({ status: 'error', view: null, error: message, tab: requestTab, refreshing: false, refreshError: null });
          });
        return () => { cancelled = true; };
      }, [active, refreshKey]);
      async function runCommand(action, input, options = {}) {
        const detailed = !!(options && options.detailed);
        const fail = (error) => detailed ? { ok: false, error: { code: error && error.code ? String(error.code) : null, message: String(error && error.message || error), details: error && error.details ? error.details : null } } : false;
        if (commandState.status === 'running' || payload.refreshing === true) return fail(new Error('command busy'));
        const originActive = active; const originSeq = viewSeq.current;
        setCommand({ status: 'running', message: tr('command.running', { action }) });
        let posted = false;
        try {
          const response = await fetch('engram-api/command', { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ action, input }) });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result || result.ok !== true) { const error = new Error((result && result.error) || ('HTTP ' + response.status)); error.code = result && result.error ? result.error : null; error.details = result && result.details ? result.details : null; throw error; }
          posted = true;
          if (viewSeq.current !== originSeq || activeRef.current !== originActive) { setCommand({ status: 'idle', message: '' }); return fail(new Error('command stale')); }
          const fresh = await fetch('engram-api/view?name=' + encodeURIComponent(originActive), { credentials: 'same-origin', headers: { accept: 'application/json' } });
          const freshBody = await fresh.json().catch(() => null);
          if (!fresh.ok || !freshBody || freshBody.ok !== true) throw new Error((freshBody && freshBody.error) || ('HTTP ' + fresh.status));
          if (viewSeq.current !== originSeq || activeRef.current !== originActive) { setCommand({ status: 'idle', message: '' }); return fail(new Error('command stale')); }
          setPayload({ status: 'ready', view: freshBody.view, error: null, tab: originActive, refreshing: false, refreshError: null });
          setCommand({ status: 'ok', message: tr('command.accepted', { action }) });
          const value = result.result === undefined || result.result === null ? true : result.result;
          return detailed ? { ok: true, result: value } : value;
        } catch (error) {
          const message = String(error && error.message || error);
          const readable = (action === 'rule.activate' || action === 'rule.retire') ? ruleCommandErrorText(error && error.code) : message;
          setLastFailure({ kind: 'command', action, tab: originActive, message: readable, at: Date.now() });
          if (viewSeq.current !== originSeq || activeRef.current !== originActive) { setCommand({ status: 'idle', message: '' }); return fail(error); }
          if (posted) {
            setCommand({ status: 'error', message: tr('command.refreshFailed', { error: readable }) });
            const last = payloadRef.current;
            if (last && last.status === 'ready' && last.view && last.tab === originActive) setPayload({ ...last, refreshing: false, refreshError: readable });
          } else setCommand({ status: 'error', message: tr('command.failed', { error: readable }) });
          return fail(error);
        }
      }
      const view = payload.status === 'ready' && payload.view ? payload.view : null;
      const workbenchData = view && view.enabled !== false && view.data ? view.data : null;
      const starSwitchMap = {}; if (view && Array.isArray(view.starSwitches)) for (const sw of view.starSwitches) starSwitchMap[sw.id] = sw.enabled;
      // m8-P4: the latest uiSwitches list is kept in a ref (survives tab-loading renders). A ready view that omits
      // uiSwitches clears it so missing data always means off -> baseline top bar; loading/error renders (no view) keep it.
      if (view) navSwitchesRef.current = Array.isArray(view.uiSwitches) ? view.uiSwitches : null;
      const navSwitches = Array.isArray(navSwitchesRef.current) ? navSwitchesRef.current : [];
      // m8-P6: the latest contribution catalog rides every view response. A ready view without contributions resets to
      // the transitional baseline; loading/error renders (no view) keep the last parsed catalog.
      if (view) contributionsRef.current = parseContributions(view.contributions);
      const contributions = contributionsRef.current;
      const navTabs = resolveNavTabs(contributions);
      const tabGroups = groupNavTabs(navTabs);
      const contributionErrors = Array.isArray(contributions.errors) ? contributions.errors : [];
      const contributionErrorSummary = contributionErrors.slice(0, 8).map((entry) => entry.id || ('#' + (entry.index + 1))).join(', ');
      const starUiSwitch = navSwitches.find((sw) => sw && sw.id === 'ui.star-map');
      const starEntryDisabled = Boolean(starUiSwitch && starUiSwitch.enabled === false);
      const starOpen = starStore.state.open === true;
      const openStarOverlay = () => {
        if (starEntryDisabled) return;
        if (starStore.state.open) { starStore.entryToggle(); return; }
        const entryEl = entryRef.current;
        let rect = { left: 0, top: 0, width: 36, height: 36 };
        try { if (entryEl && typeof entryEl.getBoundingClientRect === 'function') { const r = entryEl.getBoundingClientRect(); if (r) rect = { left: Number(r.left) || 0, top: Number(r.top) || 0, width: Number(r.width) || 36, height: Number(r.height) || 36 }; } } catch (error) { /* fall back to the default entry box */ }
        starStore.openStar({ originTab: active, entryRect: rect, entryEl, scrollEl: scrollRef.current, uiSwitches: navSwitches });
      };
      starStore.app.openControlSwitch = openControlSwitch;
      const navModeOn = navSwitches.some((sw) => sw && sw.id === 'ui.nav.mode' && sw.enabled === true);
      const navLoaded = navState && navState.loaded === true;
      const navPosition = navModeOn && navLoaded && NAV_POSITIONS.includes(navState.position) ? navState.position : 'top';
      const navExpanded = navModeOn && navLoaded && navState.expanded === true;
      const navNotice = navModeOn && navLoaded && navState.notice ? navState.notice : null;
      // Read the stored preference once, only after ui.nav.mode has been observed on. The raw bad value is never overwritten here.
      useEffect(() => {
        if (!navModeOn || navState.loaded) return;
        const loaded = readNavPrefs();
        setNavState({ loaded: true, position: loaded.prefs.position, expanded: loaded.prefs.expanded, notice: loaded.notice ? { kind: loaded.notice, params: null } : null });
      }, [navModeOn, navState.loaded]);
      const applyNavPrefs = (next) => {
        const written = writeNavPrefs(null, { v: 1, position: next.position, expanded: next.expanded });
        if (!written.ok) {
          setNavState({ loaded: true, position: navPosition, expanded: navExpanded, notice: { kind: 'writeFailed', params: next.params } });
          return false;
        }
        setNavState({ loaded: true, position: next.position, expanded: next.expanded, notice: null });
        return true;
      };
      const setNavPosition = (position) => {
        if (!navModeOn || !NAV_POSITIONS.includes(position) || position === navPosition) return;
        applyNavPrefs({ position, expanded: navExpanded, params: { requested: navPositionLabel(position), current: navPositionLabel(navPosition) } });
      };
      const toggleNavExpand = () => {
        if (!navModeOn) return;
        const target = !navExpanded;
        applyNavPrefs({ position: navPosition, expanded: target, params: { requested: tr(target ? 'nav.expanded' : 'nav.collapsed'), current: tr(navExpanded ? 'nav.expanded' : 'nav.collapsed') } });
      };
      // Roving keyboard navigation: Left/Right on the top bar, Up/Down on a rail; Home/End on both. Activation always goes through requestTab (guard intact).
      const onNavKeyDown = (event) => {
        if (!event || typeof event.key !== 'string') return;
        const vertical = navPosition !== 'top';
        const prevKey = vertical ? 'ArrowUp' : 'ArrowLeft';
        const nextKey = vertical ? 'ArrowDown' : 'ArrowRight';
        let index = navTabs.findIndex((tab) => tab.id === active);
        if (index < 0) index = 0;
        let next = -1;
        if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = navTabs.length - 1;
        else if (event.key === prevKey) next = (index - 1 + navTabs.length) % navTabs.length;
        else if (event.key === nextKey) next = (index + 1) % navTabs.length;
        else return;
        if (next < 0 || !navTabs[next]) return;
        if (event.preventDefault) event.preventDefault();
        if (busy || pendingNav) return;
        const targetId = navTabs[next].id;
        if (targetId === active) return;
        const guarded = active === 'skill-manager' && guardRef.current && guardRef.current.dirty;
        requestTab(targetId);
        if (guarded) return;
        const node = navTabRefs.current ? navTabRefs.current[targetId] : null;
        if (node && typeof node.focus === 'function') node.focus();
      };
      // m8-P5: ESC (document capture) closes the star overlay; unmount cleanup force-closes it so no orphan layer can stay mounted.
      useEffect(() => {
        const token = starStore.nextPageToken();
        const onStarKeyDown = (event) => {
          if (!event || event.key !== 'Escape') return;
          if (!starStore.state.open) return;
          if (event.preventDefault) event.preventDefault();
          if (event.stopPropagation) event.stopPropagation();
          starStore.requestClose();
        };
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('keydown', onStarKeyDown, true);
        return () => {
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') document.removeEventListener('keydown', onStarKeyDown, true);
          Promise.resolve().then(() => { if (starStore.pageToken === token) starStore.forceClose(); });
        };
      }, []);
      // m8-P5 P1-1: restore focus to the entry only after the commit that removes inert from the page root (starOpen true -> false).
      useEffect(() => {
        const wasOpen = starWasOpenRef.current === true;
        starWasOpenRef.current = starOpen;
        if (wasOpen && !starOpen) {
          const entryEl = entryRef.current;
          if (entryEl && typeof entryEl.focus === 'function') { try { entryEl.focus(); } catch (error) { /* focus is best-effort */ } }
        }
      }, [starOpen]);
      const activeTab = navTabs.find((tab) => tab.id === active);
      const activeTitle = activeTab ? activeTab.label : tr('workbench.home');
      let workbench = null;
      if (payload.status === 'loading') workbench = WbSkeleton({ active, title: activeTab ? activeTab.label : '' });
      else if (payload.status === 'error') workbench = h('div', { className: 'wb-page' }, WbPageHeader({ title: activeTitle }), WbPageError({ error: payload.error, onRetry: () => setRefreshKey(refreshKey + 1) }));
      else if (view && view.enabled === false) workbench = h('div', { className: 'wb-page', 'data-engram-view-disabled': active }, WbPageHeader({ title: activeTitle }),
        h('div', { className: 'wb-empty' }, h('strong', null, tr('view.disabled')), view.reason ? h('div', null, tr('wb.disabled.reason', { reason: String(view.reason) })) : null,
          active === 'controls' ? h('p', { className: 'wb-meta' }, tr('wb.disabled.self')) : h('div', { style: { marginTop: '10px' } }, h('button', { type: 'button', className: 'ew-btn', 'data-engram-open-controls': '', onClick: () => requestTab('controls') }, tr('wb.disabled.gotoControls')))));
      else if (active === 'home') workbench = h(HomePanel, { data: workbenchData || {}, busy, lastFailure, refreshError: payload.refreshError || '', onJump: openHomeTarget, onOpenSwitch: openControlSwitch, onDismissFailure: () => setLastFailure(null) });
      else if (active === 'knowledge-tree') workbench = h(KnowledgeTreePanel, { data: workbenchData || {} });
      else if (active === 'inbox') workbench = h(InboxPanel, { data: workbenchData || {}, busy, onCommand: runCommand, reviewer, onReviewerChange: setReviewer, onOpenSkill: openSkill, commandError: commandState.status === 'error' ? commandState.message : '', onClearCommand: () => setCommand({ status: 'idle', message: '' }), focus: tabFocus && tabFocus.tab === 'inbox' ? tabFocus : null });
      else if (active === 'skill-manager') workbench = h(SkillStudioPanel, { data: workbenchData || {}, external: view && view.external ? view.external : null, busy, onCommand: runCommand, reviewer, onReviewerChange: setReviewer, focusId: skillFocus, onFocusConsumed: () => setSkillFocus(null), guardRef });
      else if (active === 'runtime-trace') workbench = h(TracePanel, { data: workbenchData || {} });
      else if (active === 'controls') workbench = h(ControlsPanel, { data: workbenchData || {}, busy, onCommand: runCommand, focusId: tabFocus && tabFocus.tab === 'controls' ? tabFocus.switchId || null : null, onFocusConsumed: () => setTabFocus(null) });
      else if (activeTab) {
        // m8-P6 generic fallback for registry contributions without a built-in renderer: metadata only, no raw View data, no commands.
        const controlsVisible = navTabs.some((tab) => tab.id === 'controls');
        workbench = h('div', { className: 'wb-page', 'data-engram-unrendered-workbench': active }, WbPageHeader({ title: activeTitle }),
          h('div', { className: 'wb-empty' }, h('strong', null, tr('wb.unrendered.title')),
            h('p', null, tr('wb.unrendered.body', { title: activeTitle, id: active })),
            activeTab.description ? h('p', { className: 'wb-meta', 'data-engram-unrendered-description': '' }, activeTab.description) : null,
            controlsVisible ? h('div', { style: { marginTop: '10px' } }, h('button', { type: 'button', className: 'ew-btn', 'data-engram-open-controls': '', onClick: () => requestTab('controls') }, tr('wb.disabled.gotoControls'))) : null));
      }
      else if (!activeTab) workbench = h('div', { className: 'wb-page', 'data-engram-unknown-view': String(active) }, WbPageHeader({ title: activeTitle }), h('div', { className: 'wb-empty' }, h('strong', null, tr('wb.error.title'))));
      const guardUI = pendingNav ? h('div', { className: 'wb-notice wb-error', role: 'alert', 'data-engram-nav-guard': pendingNav.kind, style: { marginBottom: '12px' } },
        h('div', null, tr('wb.guard.prompt')),
        h('div', { className: 'wb-inline', style: { marginTop: '9px' } },
          h('button', { type: 'button', className: 'ew-btn ew-btn-danger', 'data-engram-nav-discard-yes': '', onClick: confirmDiscard }, tr('wb.guard.discard')),
          h('button', { type: 'button', className: 'ew-btn ew-btn-primary', autoFocus: true, 'data-engram-nav-discard-no': '', onClick: () => setPendingNav(null) }, tr('wb.guard.cancel')))) : null;
      const refreshBanner = payload.status === 'ready' && payload.refreshError ? h('div', { className: 'wb-notice wb-error', role: 'alert', 'data-engram-refresh-error': '', style: { marginBottom: '10px' } }, tr('view.refreshFailed', { error: String(payload.refreshError) }), ' ', h('button', { type: 'button', className: 'ew-btn', 'data-engram-refresh-retry': '', onClick: requestRefresh }, tr('ui.retry'))) : null;
      const backgroundHidden = starOpen ? { inert: 'inert', 'aria-hidden': 'true' } : {};
      const starEntry = h('div', { className: 'engram-star-slot', 'data-engram-star-slot': 'entry' },
        h('button', { type: 'button', className: 'engram-star-entry', ref: entryRef, 'data-engram-star-entry': '', 'data-engram-star-entry-state': starOpen ? 'open' : (starEntryDisabled ? 'disabled' : 'closed'), 'aria-label': tr('star.entry'), title: starEntryDisabled ? tr('star.entry.disabled') : tr('star.entry'), 'aria-haspopup': 'dialog', 'aria-controls': 'engram-star-overlay', 'aria-expanded': starOpen ? 'true' : 'false', 'aria-pressed': starOpen ? 'true' : 'false', 'aria-disabled': starEntryDisabled ? 'true' : undefined, 'aria-describedby': starEntryDisabled ? 'engram-star-entry-reason' : undefined, onClick: openStarOverlay }, uiIcon('star-map', 18)));
      const starEntryReason = starEntryDisabled ? h('span', { className: 'engram-sr-only', id: 'engram-star-entry-reason' }, tr('star.entry.disabled')) : null;
      const navLayout = navModeOn ? h('div', { className: 'engram-segmented engram-nav-layout', role: 'group', 'aria-label': tr('nav.position') }, ...NAV_POSITIONS.map((position) => h('button', { key: position, type: 'button', 'data-engram-nav-option': position, 'aria-pressed': navPosition === position ? 'true' : 'false', 'aria-label': navPositionLabel(position), title: navPositionLabel(position), onClick: () => setNavPosition(position) }, uiIcon('position-' + position, 14), h('span', { className: 'engram-nav-option-label' }, navPositionLabel(position))))) : null;
      const navRefresh = h('button', { type: 'button', disabled: payload.status === 'loading' || busy || !!pendingNav, 'data-engram-refresh': '', onClick: requestRefresh }, uiIcon('refresh', 15), h('span', null, tr('ui.refresh')));
      const navTablist = h('div', { role: 'tablist', id: 'engram-nav-tablist', className: 'engram-tabs', 'aria-label': tr('nav.label'), 'aria-orientation': navPosition === 'top' ? 'horizontal' : 'vertical', onKeyDown: onNavKeyDown }, ...tabGroups.map((group) => h('div', { key: 'group:' + group.group, role: 'presentation', className: 'engram-nav-group', 'data-engram-nav-group': group.group },
        h('span', { className: 'engram-nav-group-label', 'aria-hidden': 'true' }, tr(group.labelKey)),
        ...group.tabs.map((tab) => h('button', { key: tab.id, ref: (node) => { navTabRefs.current[tab.id] = node; }, type: 'button', role: 'tab', id: 'engram-tab-' + tab.id, className: 'engram-tab', 'data-engram-tab': tab.id, 'data-engram-nav-group': tab.group, 'aria-controls': 'engram-tabpanel', 'aria-selected': active === tab.id ? 'true' : 'false', tabIndex: active === tab.id ? 0 : -1, disabled: busy || (!!pendingNav && active !== tab.id), title: tab.label, onClick: () => requestTab(tab.id) }, uiIcon(tab.icon, 16), h('span', { className: 'engram-tab-label' }, tab.label))))));
      const navExpand = navModeOn ? h('button', { type: 'button', className: 'engram-nav-expand', 'data-engram-nav-expand': '', 'aria-expanded': navExpanded ? 'true' : 'false', 'aria-controls': 'engram-nav-tablist', 'aria-label': tr(navExpanded ? 'nav.collapse' : 'nav.expand'), title: tr(navExpanded ? 'nav.collapse' : 'nav.expand'), onClick: toggleNavExpand }, uiIcon(navExpanded ? 'chevron-left' : 'chevron-right', 16)) : null;
      return h('section', { 'data-engram-client': 'bound', 'data-engram-theme': 'dsh-alias-tokens', 'data-engram-nav-mode': navModeOn ? 'on' : 'off', 'data-engram-nav-position': navPosition, 'data-engram-nav-expanded': navExpanded ? 'true' : 'false', className: 'engram-shell', 'aria-busy': busy ? 'true' : 'false' },
        h('style', { key: 'engram-theme-tokens' }, THEME_CSS + '\n' + WORKBENCH_CSS + '\n' + STAR_CSS),
        h('div', { className: 'engram-topline', ...backgroundHidden },
          ...(!navModeOn ? [starEntry, starEntryReason] : []),
          h('div', { className: 'engram-hero' }, h('div', { className: 'engram-hero-copy' }, h('div', { className: 'engram-overline' }, h('span', { style: { display: 'inline-flex', width: '18px', height: '18px', alignItems: 'center', justifyContent: 'center', borderRadius: '5px', fontSize: '11px', fontWeight: 700, border: '1px solid ' + THEME.borderStrong } }, EngramIcon()), tr('ui.badge')), h('h1', { className: 'engram-title' }, 'Engram'), h('p', { className: 'engram-subtitle' }, tr('shell.subtitle'))),
            h('div', { className: 'engram-hero-actions' }, navRefresh))),
        navModeOn && navNotice ? h('div', { className: 'engram-nav-notice', role: 'status', 'aria-live': 'polite', 'data-engram-nav-notice': navNotice.kind, ...backgroundHidden }, tr('nav.pref.' + navNotice.kind, navNotice.params || undefined)) : null,
        h('div', { className: 'engram-body', ...backgroundHidden },
          h('div', { className: 'engram-nav' },
            navModeOn ? h('div', { className: 'engram-nav-star' }, starEntry, starEntryReason) : null,
            contributionErrors.length > 0 ? h('div', { className: 'engram-nav-notice', role: 'status', 'data-engram-contribution-error': String(contributionErrors.length) }, tr('nav.contrib.invalid', { count: contributionErrors.length, ids: contributionErrorSummary })) : null,
            navTablist,
            navExpand,
            navLayout),
          h('div', { className: 'engram-scroll', ref: scrollRef, 'data-engram-scroll': '' }, h('div', { role: 'tabpanel', id: 'engram-tabpanel', className: 'engram-workbench', 'data-engram-view-status': payload.status, 'aria-busy': busy || payload.refreshing ? 'true' : 'false', 'aria-labelledby': 'engram-tab-' + active },
            h('div', { role: 'status', 'aria-live': 'polite', 'data-engram-command-status': commandState.status, style: { display: commandState.message ? 'block' : 'none', fontSize: '12px', marginBottom: '10px', color: commandState.status === 'error' ? THEME.accent : THEME.muted } }, commandState.message),
            payload.refreshing ? h('div', { className: 'wb-meta', 'data-engram-refreshing': '', style: { marginBottom: '8px' } }, tr('view.refreshing')) : null,
            refreshBanner, guardUI, workbench))),
        h(EngramStarOverlay, { key: 'engram-star-overlay' }));
    }

    const engramPlugin = {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'engram' }, EngramPage));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'engram', order: 90, label: 'Engram' }, EngramIcon));
        ctx.effect(() => {
          const dispose = ctx.locale.register('engram', messages);
          const bound = ctx.locale.bind('engram');
          localeRuntime = ctx.locale; tr = bound;
          return () => { dispose(); if (localeRuntime === ctx.locale) localeRuntime = null; if (tr === bound) tr = fallback; };
        }, 'dsh-engram: locale');
      },
    };
    // m8-P3 visual test seam: read-only pure helpers; non-enumerable so host wiring keeps its shape.
    Object.defineProperty(engramPlugin, '__visual', {
      value: Object.freeze({
        ShapeGlyph, engramIconGlyph, uiIcon, resolveStarSkin, STAR_SKIN_TRACKS, STAR_SKIN_BASE, STAR_SKIN_MIN_CONTRAST,
        engramLegacyStarData, graphSolidForNode, GRAPH_SOLIDS, allocateLegacyPolyBudget, legacyPolyThreshold, GRAPH_POLY_BUDGET,
        resolveTypeVisual: engramTypeVisual, TYPE_VISUAL_DATA: ENGRAM_TYPE_VISUAL, ENGRAM_STAR_GEOMETRY, ENGRAM_SHAPE_RADIUS,
      }),
      enumerable: false, writable: false, configurable: false,
    });
    // m8-P4 navigation test seam: read-only pure preference helpers; non-enumerable so host wiring keeps its shape.
    Object.defineProperty(engramPlugin, '__nav', {
      value: Object.freeze({ NAV_POSITIONS, NAV_PREF_KEY, NAV_DEFAULT, normalizeNavPrefs, readNavPrefs, writeNavPrefs }),
      enumerable: false, writable: false, configurable: false,
    });
    // m8-P5 star map test seam: pure planners/constants plus read-only accessors; non-enumerable so host wiring keeps its shape.
    Object.defineProperty(engramPlugin, '__star', {
      value: Object.freeze({
        STAR_OPEN_MS, STAR_CLOSE_MS, STAR_REVEAL_MAX_MS, STAR_REVEAL_RAMP_MS, STAR_REVEAL_INITIAL_BATCH, STAR_REVEAL_MIN_BATCH, STAR_REVEAL_MAX_BATCH,
        STAR_ZOOM_MIN, STAR_ZOOM_MAX, STAR_DRAG_THRESHOLD, STAR_DOUBLE_CLICK_MS, STAR_LOD_RATIO_FAR, STAR_LOD_RATIO_MID, STAR_LOD_GRID,
        STAR_SWITCH_IDS, STAR_ENTRY_MOTION_SWITCH, STAR_LOD_SWITCH,
        STAR_DENSITY_SPARSE_MAX, STAR_DENSITY_DENSE_MAX, STAR_DENSITY_MIN_SPACING,
        planStarDensity, layoutGraph, starViewportRect,
        starPhaseReduce, starSpreadStart, starSpreadTransform, starSpreadProgress, normalizeStarWheelDelta, starWheelFactor, isStarRotatePointer, applyStarZoomAnchor, starZoomPercent,
        classifyStarNode, starLayerOf, starThemeKey, starNodeThemeKey, defaultExpandedThemeId, planStarReveal, nextRevealBatch, shouldDegradeStarReveal, planStarLod, planStarFocusView,
        getStarState: () => starStore.state,
        getStarCamera: () => starStore.camera,
        getStarStore: () => starStore,
        getStarConsoleSurface: () => starConsoleSurface,
      }),
      enumerable: false, writable: false, configurable: false,
    });
    // m8-P6 shell registry test seam: pure catalog/navigation helpers and transitional constants; non-enumerable.
    Object.defineProperty(engramPlugin, '__shell', {
      value: Object.freeze({ parseContributions, resolveNavTabs, groupNavTabs, resolveTitle, LEGACY_BASELINE_TABS, NAV_GROUP_ORDER, BUILTIN_RENDERER_IDS }),
      enumerable: false, writable: false, configurable: false,
    });
    return engramPlugin;
  },
});
