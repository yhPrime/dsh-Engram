// plan: K8c-2 Client bundle: real sidebar/main slots, Host View JSON binding and minimal Controls commands.
window.__ModuleLoader__.load({
  id: 'dsh-engram',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const THEME = { text: 'var(--dsw-alias-label-primary)', muted: 'var(--dsw-alias-label-secondary)', caption: 'var(--dsw-alias-label-caption)', background: 'var(--dsw-alias-bg-base)', panel: 'var(--dsw-alias-bg-layer-1)', raised: 'var(--dsw-alias-bg-layer-2)', card: 'var(--dsw-alias-card-fill)', border: 'var(--dsw-alias-border-l2)', borderStrong: 'var(--dsw-alias-border-l3)', accent: 'var(--dsw-alias-label-primary-bluish)' };
    const THEME_CSS = [
      '[data-engram-client] { color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 1.5; }',
      '[data-engram-client] *, [data-engram-client] *::before, [data-engram-client] *::after { box-sizing: border-box; }',
      '.engram-shell { box-sizing: border-box; width: 100%; max-width: 1120px; margin: 0 auto; padding: 28px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l2); border-radius: 16px; }',
      '.engram-hero { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 18px; }',
      '.engram-title { margin: 0; font-size: 26px; line-height: 1.2; font-weight: 650; letter-spacing: -0.02em; }',
      '.engram-subtitle { margin: 6px 0 0; color: var(--dsw-alias-label-secondary); }',
      '.engram-overline { display: inline-flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-caption); font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 6px; }',
      '.engram-overview { display: flex; flex-wrap: wrap; gap: 18px; padding: 12px 0; margin-bottom: 8px; }',
      '.engram-stat { display: flex; flex-direction: column; min-width: 74px; }',
      '.engram-stat strong { font-size: 20px; font-weight: 600; line-height: 1.2; }',
      '.engram-stat span { color: var(--dsw-alias-label-secondary); font-size: 11px; margin-top: 2px; }',
      '.engram-tabs { display: flex; flex-wrap: wrap; gap: 2px; margin-bottom: 18px; border-bottom: 1px solid var(--dsw-alias-border-l2); }',
      '.engram-workbench { padding-top: 2px; }',
      '[data-engram-client] .engram-tab { border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent; color: var(--dsw-alias-label-secondary); padding: 10px 14px; font-weight: 500; white-space: nowrap; }',
      '[data-engram-client] .engram-tab:hover { background: transparent; color: var(--dsw-alias-label-primary); }',
      '[data-engram-client] .engram-tab[aria-selected="true"] { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-label-primary-bluish); font-weight: 600; }',
      '.engram-panel-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }',
      '.engram-section-title { margin: 0; font-size: 18px; line-height: 1.3; font-weight: 600; }',
      '.engram-muted { color: var(--dsw-alias-label-secondary); font-size: 12px; }',
      '.engram-caption { color: var(--dsw-alias-label-caption); font-size: 11px; }',
      '.engram-stack { display: grid; gap: 14px; }',
      '.engram-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); }',
      '.engram-card { padding: 14px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-card-fill); }',
      '.engram-card-title { font-weight: 600; font-size: 14px; margin: 0 0 4px; line-height: 1.4; }',
      '.engram-row { display: flex; align-items: flex-start; gap: 10px; }',
      '.engram-row-main { min-width: 0; flex: 1; }',
      '.engram-badge { display: inline-flex; align-items: center; border: 1px solid var(--dsw-alias-border-l3); border-radius: 999px; padding: 1px 8px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.6; white-space: nowrap; }',
      '.engram-badge-accent { color: var(--dsw-alias-label-primary-bluish); border-color: var(--dsw-alias-label-primary-bluish); }',
      '.engram-dot { width: 8px; height: 8px; border-radius: 999px; display: inline-block; flex: none; margin-top: 6px; background: var(--dsw-alias-label-caption); }',
      '.engram-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 12px; }',
      '.engram-segmented { display: inline-flex; gap: 2px; padding: 3px; border-radius: 10px; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l2); }',
      '[data-engram-client] .engram-segmented button { border-color: transparent; background: transparent; padding: 5px 10px; }',
      '[data-engram-client] .engram-segmented button[aria-pressed="true"] { background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l3); font-weight: 600; }',
      '.engram-chip-row { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0 0; padding: 0; list-style: none; }',
      '.engram-canvas-wrap { overflow: hidden; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-2); }',
      '.engram-canvas-wrap canvas { display: block; width: 100%; height: auto; touch-action: manipulation; }',
      '.engram-legend { display: flex; flex-wrap: wrap; gap: 8px 14px; margin: 12px 0 0; padding: 0; list-style: none; font-size: 12px; }',
      '.engram-swatch { width: 9px; height: 9px; border-radius: 999px; display: inline-block; margin-right: 5px; vertical-align: -1px; }',
      '.engram-detail { margin-top: 12px; padding: 14px; border: 1px solid var(--dsw-alias-border-l3); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }',
      '.engram-timeline { position: relative; margin: 0; padding: 0; list-style: none; }',
      '.engram-timeline-item { position: relative; padding: 0 0 14px 20px; border-left: 1px solid var(--dsw-alias-border-l3); margin-left: 6px; }',
      '.engram-timeline-item:last-child { padding-bottom: 0; }',
      '.engram-timeline-item .engram-dot { position: absolute; left: -4.5px; top: 6px; }',
      '.engram-time { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); font-size: 12px; }',
      '.engram-code { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 11px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }',
      '.engram-form { display: grid; gap: 8px; margin: 10px 0; padding: 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); }',
      '.engram-divider { height: 1px; background: var(--dsw-alias-border-l2); margin: 16px 0; border: 0; }',
      '.engram-empty { padding: 28px 16px; text-align: center; color: var(--dsw-alias-label-secondary); border: 1px dashed var(--dsw-alias-border-l3); border-radius: 12px; }',
      '[data-engram-client] button { font: inherit; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-card-fill); border: 1px solid var(--dsw-alias-border-l3); border-radius: 7px; padding: 5px 10px; cursor: pointer; }',
      '[data-engram-client] button:hover:not(:disabled) { background: var(--dsw-alias-card-fill-hover); }',
      '[data-engram-client] button:disabled { opacity: 0.5; cursor: not-allowed; }',
      '[data-engram-client] button[aria-pressed="true"] { border-color: var(--dsw-alias-label-primary-bluish); color: var(--dsw-alias-label-primary-bluish); }',
      '[data-engram-client] input, [data-engram-client] textarea, [data-engram-client] select { font: inherit; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l3); border-radius: 6px; }',
      '[data-engram-client] input::placeholder, [data-engram-client] textarea::placeholder { color: var(--dsw-alias-label-caption); }',
      '[data-engram-client] select option { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }',
      '[data-engram-client] :focus-visible { outline: 2px solid var(--dsw-alias-label-primary-bluish); outline-offset: 2px; }',
      '@media (max-width: 640px) { .engram-shell { padding: 16px; border-radius: 12px; } .engram-tabs { overflow-x: auto; flex-wrap: nowrap; } .engram-title { font-size: 22px; } }',
      /* Visual system refresh: matured legacy shell cues, implemented with host tokens only. */
      '.engram-shell { max-width: 1240px; padding: 32px; border-radius: 20px; background: linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-bg-layer-1) 94%, var(--dsw-alias-label-primary-bluish)), var(--dsw-alias-bg-base) 260px); box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent), 0 24px 56px -40px color-mix(in srgb, var(--dsw-alias-label-primary) 30%, transparent); }',
      '.engram-hero { align-items: center; margin-bottom: 22px; }',
      '.engram-overline { gap: 9px; margin-bottom: 8px; letter-spacing: 0.1em; }',
      '.engram-overline > span:first-child { width: 28px !important; height: 28px !important; border: 0 !important; border-radius: 9px !important; color: var(--dsw-alias-label-on-color); background: linear-gradient(140deg, var(--dsw-alias-label-primary-bluish), color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 55%, var(--dsw-alias-bg-base))); box-shadow: 0 6px 16px color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 28%, transparent); font-size: 13px !important; letter-spacing: 0; }',
      '.engram-title { font-size: 30px; line-height: 1.15; font-weight: 680; letter-spacing: -0.035em; }',
      '.engram-subtitle { margin-top: 7px; font-size: 13px; line-height: 1.6; }',
      '.engram-hero > button { display: inline-flex; align-items: center; gap: 6px; min-height: 34px; padding: 6px 13px; border-radius: 10px; background: var(--dsw-alias-bg-layer-1); box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent); }',
      '.engram-hero > button::before { content: "↻"; font-size: 15px; line-height: 1; color: var(--dsw-alias-label-secondary); }',
      '.engram-tabs { flex-wrap: nowrap; gap: 4px; margin-bottom: 22px; padding: 4px; overflow-x: auto; border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 72%, var(--dsw-alias-label-caption)); border-radius: 15px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 76%, transparent); backdrop-filter: blur(12px) saturate(1.12); scrollbar-width: thin; }',
      '[data-engram-client] .engram-tab { flex: 1 1 0; min-height: 36px; padding: 8px 12px; border: 0; border-radius: 11px; font-size: 13px; transition: background 140ms ease, color 140ms ease, box-shadow 140ms ease; }',
      '[data-engram-client] .engram-tab:hover { background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent); }',
      '[data-engram-client] .engram-tab[aria-selected="true"] { background: var(--dsw-alias-bg-layer-1); border-bottom-color: transparent; box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2), 0 2px 5px color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent); font-weight: 620; }',
      '.engram-panel-head { align-items: center; gap: 16px; margin-bottom: 18px; }',
      '.engram-section-title { font-size: 18px; line-height: 1.35; font-weight: 660; letter-spacing: -0.012em; }',
      '.engram-muted { font-size: 12.5px; line-height: 1.65; }',
      '.engram-card { padding: 18px; border-color: color-mix(in srgb, var(--dsw-alias-border-l2) 82%, var(--dsw-alias-label-caption)); border-radius: 14px; background: color-mix(in srgb, var(--dsw-alias-card-fill) 82%, var(--dsw-alias-bg-layer-1)); box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent); }',
      '.engram-card-title { font-size: 14px; line-height: 1.45; font-weight: 630; }',
      '.engram-badge { padding: 2px 9px; border-color: color-mix(in srgb, var(--dsw-alias-border-l3) 82%, transparent); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 70%, transparent); font-size: 11px; font-weight: 550; letter-spacing: 0.01em; }',
      '.engram-badge-accent { color: var(--dsw-alias-label-primary-bluish); border-color: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 42%, var(--dsw-alias-border-l2)); background: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 10%, transparent); }',
      '.engram-toolbar { gap: 9px; margin-bottom: 14px; }',
      '.engram-segmented { gap: 3px; padding: 3px; border-radius: 11px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 88%, var(--dsw-alias-bg-base)); }',
      '[data-engram-client] .engram-segmented button { min-height: 28px; padding: 4px 12px; border-radius: 8px; font-size: 12px; color: var(--dsw-alias-label-secondary); }',
      '[data-engram-client] .engram-segmented button[aria-pressed="true"] { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); box-shadow: 0 1px 3px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent); font-weight: 620; }',
      '.engram-canvas-wrap { border-radius: 16px; border-color: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 22%, var(--dsw-alias-border-l2)); background: radial-gradient(circle at 50% 45%, color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 7%, transparent), transparent 62%), var(--dsw-alias-bg-layer-2); box-shadow: inset 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent); }',
      '.engram-legend { gap: 8px 16px; padding-top: 2px; color: var(--dsw-alias-label-secondary); font-size: 12px; }',
      '.engram-detail { margin-top: 14px; padding: 16px 18px; border-radius: 14px; border-color: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 26%, var(--dsw-alias-border-l2)); background: linear-gradient(135deg, color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 5%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1)); }',
      '.engram-form { gap: 10px; margin: 12px 0; padding: 16px; border-radius: 12px; background: var(--dsw-alias-bg-layer-1); box-shadow: inset 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent); }',
      '.engram-code { padding: 1px 5px; border-radius: 5px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 82%, transparent); }',
      '.engram-empty { padding: 36px 18px; border-radius: 14px; border-color: var(--dsw-alias-border-l3); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent); line-height: 1.65; }',
      '[data-engram-client] button { min-height: 30px; padding: 5px 12px; border-radius: 9px; font-size: 12px; font-weight: 550; background: color-mix(in srgb, var(--dsw-alias-card-fill) 90%, var(--dsw-alias-bg-layer-1)); box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent); transition: background 120ms ease, border-color 120ms ease, color 120ms ease, box-shadow 120ms ease; }',
      '[data-engram-client] button:hover:not(:disabled) { border-color: var(--dsw-alias-border-l4, var(--dsw-alias-border-l3)); }',
      '[data-engram-client] button[aria-pressed="true"] { color: var(--dsw-alias-label-primary-bluish); border-color: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 58%, var(--dsw-alias-border-l3)); background: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 9%, var(--dsw-alias-bg-layer-1)); }',
      '[data-engram-client] input, [data-engram-client] textarea, [data-engram-client] select { min-height: 32px; padding: 5px 9px; border-radius: 8px; transition: border-color 120ms ease, box-shadow 120ms ease; }',
      '[data-engram-client] input:focus-visible, [data-engram-client] textarea:focus-visible, [data-engram-client] select:focus-visible { outline: none; border-color: var(--dsw-alias-label-primary-bluish); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 18%, transparent); }',
      '.engram-row { gap: 12px; }',
      '.engram-stack { gap: 16px; }',
      '.engram-hero > div:first-child { min-width: 0; }',
      '@media (max-width: 760px) { .engram-shell { padding: 20px; border-radius: 16px; } .engram-title { font-size: 26px; } [data-engram-client] .engram-tab { flex: 0 0 auto; min-width: 88px; } .engram-hero { align-items: flex-start; } }',
      /* Layout containment: header and tabs stay fixed; workbench content scrolls inside the host pane. */
      '.engram-shell { height: 100%; max-height: 100%; min-height: 0; overflow: hidden; display: flex; flex-direction: column; }',
      '.engram-hero, .engram-tabs { flex: 0 0 auto; }',
      '.engram-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scrollbar-gutter: stable; padding: 2px 8px 32px 2px; margin-right: -8px; }',
      '.engram-scroll::-webkit-scrollbar { width: 10px; }',
      '.engram-scroll::-webkit-scrollbar-thumb { border: 3px solid transparent; border-radius: 999px; background: color-mix(in srgb, var(--dsw-alias-label-caption) 48%, transparent); background-clip: padding-box; }',
      '.engram-scroll::-webkit-scrollbar-track { background: transparent; }',
      '.engram-star-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }',
      '.engram-star-types { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; color: var(--dsw-alias-label-secondary); font-size: 12px; }',
      '.engram-type-legend { display: inline-flex; align-items: center; gap: 5px; }',
      '.engram-canvas-wrap { position: relative; }',
      '.engram-detail.engram-detail-overlay { position: absolute; right: 16px; bottom: 16px; z-index: 2; width: min(350px, calc(100% - 32px)); max-height: 54%; overflow: auto; margin: 0; background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent); backdrop-filter: blur(14px) saturate(1.1); box-shadow: 0 14px 38px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent); }',
      '.engram-detail-empty { color: var(--dsw-alias-label-secondary); font-size: 12px; }',
      '.engram-star-hint { margin: 8px 0 0; color: var(--dsw-alias-label-caption); font-size: 11px; }',
      '@media (max-width: 640px) { .engram-detail.engram-detail-overlay { position: static; width: auto; max-height: none; margin-top: 12px; } .engram-shell { padding: 18px 14px; } .engram-scroll { padding-right: 4px; margin-right: -4px; } }',
      '@media (prefers-reduced-motion: reduce) { [data-engram-client] button, [data-engram-client] input, [data-engram-client] textarea, [data-engram-client] select, [data-engram-client] .engram-tab { transition: none; } }',
    ].join('\n');
    const WORKBENCH_CSS = [
      '[data-engram-client] .ew-studio { display: flex; flex-direction: column; gap: 18px; padding-bottom: 8px; }',
      '[data-engram-client] .ew-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: 16px; }',
      '[data-engram-client] .ew-eyebrow { margin: 0 0 8px; color: var(--dsw-alias-label-caption); font-size: 12px; font-weight: 650; letter-spacing: .15em; text-transform: uppercase; }',
      '[data-engram-client] .ew-title { margin: 0; font-size: 25px; line-height: 1.22; font-weight: 660; letter-spacing: -.025em; }',
      '[data-engram-client] .ew-lead { margin: 7px 0 0; max-width: 650px; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.65; }',
      '[data-engram-client] .ew-segments { display: inline-flex; flex-wrap: wrap; gap: 2px; align-self: flex-start; padding: 3px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 76%, transparent); }',
      '[data-engram-client] .ew-segment { min-height: 32px; padding: 5px 13px; border: 0; border-radius: 9px; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 580; }',
      '[data-engram-client] .ew-segment:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 58%, transparent); border-color: transparent; }',
      '[data-engram-client] .ew-segment[aria-selected="true"] { background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l3); color: var(--dsw-alias-label-primary); box-shadow: 0 1px 3px color-mix(in srgb, var(--dsw-alias-label-primary) 9%, transparent); }',
      '[data-engram-client] .ew-count { margin-left: 5px; font-size: 12px; font-variant-numeric: tabular-nums; opacity: .62; }',
      '[data-engram-client] .ew-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }',
      '[data-engram-client] .ew-search { flex: 1 1 220px; max-width: 340px; min-width: 160px; padding-left: 11px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent); }',
      '[data-engram-client] .ew-btn { min-height: 34px; padding: 6px 14px; border-radius: 10px; font-weight: 600; }',
      '[data-engram-client] .ew-btn-primary { border-color: transparent; color: var(--dsw-alias-label-on-color); background: var(--dsw-alias-label-primary-bluish); }',
      '[data-engram-client] .ew-btn-primary:hover:not(:disabled) { border-color: transparent; filter: brightness(1.06); }',
      '[data-engram-client] .ew-btn-quiet { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary); padding-inline: 8px; }',
      '[data-engram-client] .ew-btn-danger { color: var(--dsw-alias-label-primary); background: transparent; border-color: var(--dsw-alias-border-l3); }',
      '[data-engram-client] .ew-split { display: grid; grid-template-columns: minmax(255px, 330px) minmax(0, 1fr); align-items: start; gap: 18px; }',
      '[data-engram-client] .ew-list { overflow: hidden; border: 1px solid var(--dsw-alias-border-l2); border-radius: 16px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 72%, transparent); }',
      '[data-engram-client] .ew-list-head { display: flex; justify-content: space-between; align-items: center; padding: 12px 15px 8px; color: var(--dsw-alias-label-caption); font-size: 12px; font-weight: 650; letter-spacing: .12em; text-transform: uppercase; }',
      '[data-engram-client] .ew-list-head span:last-child { letter-spacing: 0; font-weight: 500; }',
      '[data-engram-client] .ew-list-empty { padding: 24px 16px 28px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.7; }',
      '[data-engram-client] .ew-row { position: relative; display: block; width: 100%; min-height: 0; padding: 13px 15px 13px 18px; text-align: left; border: 0; border-top: 1px solid var(--dsw-alias-border-l2); border-radius: 0; background: transparent; color: var(--dsw-alias-label-primary); transition: background-color .15s ease, color .15s ease; }',
      '[data-engram-client] .ew-row:hover:not(:disabled) { border-color: var(--dsw-alias-border-l2); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 62%, transparent); }',
      '[data-engram-client] .ew-row[aria-pressed="true"] { background: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 7%, transparent); }',
      '[data-engram-client] .ew-row[aria-pressed="true"]::before { content: ""; position: absolute; left: 0; top: 12px; bottom: 12px; width: 3px; border-radius: 0 3px 3px 0; background: var(--dsw-alias-label-primary-bluish); }',
      '[data-engram-client] .ew-row-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 620; letter-spacing: -.01em; line-height: 1.45; }',
      '[data-engram-client] .ew-row-desc { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }',
      '[data-engram-client] .ew-row-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-top: 8px; color: var(--dsw-alias-label-caption); font-size: 12px; }',
      '[data-engram-client] .ew-pill { display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 999px; color: var(--dsw-alias-label-secondary); background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 70%, transparent); font-size: 12px; line-height: 1.55; white-space: nowrap; }',
      '[data-engram-client] .ew-pill::before { content: ""; width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: .65; }',
      '[data-engram-client] .ew-pill-accent { color: var(--dsw-alias-label-primary-bluish); border-color: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 30%, transparent); background: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 7%, transparent); }',
      '[data-engram-client] .ew-pill-strong { color: var(--dsw-alias-label-primary); background: color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent); }',
      '[data-engram-client] .ew-pill-quiet { color: var(--dsw-alias-label-caption); }',
      '[data-engram-client] .ew-pill-quiet::before { display: none; }',
      '[data-engram-client] .ew-review { min-width: 0; overflow: visible; border: 1px solid var(--dsw-alias-border-l2); border-radius: 16px; background: linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent), color-mix(in srgb, var(--dsw-alias-bg-layer-2) 34%, var(--dsw-alias-bg-base))); box-shadow: 0 10px 32px color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent); }',
      '[data-engram-client] .ew-review-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 22px 24px 16px; }',
      '[data-engram-client] .ew-review-title { margin: 8px 0 0; font-size: 22px; line-height: 1.3; font-weight: 660; letter-spacing: -.02em; overflow-wrap: anywhere; }',
      '[data-engram-client] .ew-review-sub { margin: 6px 0 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.6; }',
      '[data-engram-client] .ew-review-body { padding: 0 24px 22px; }',
      '[data-engram-client] .ew-when { margin: 2px 0 18px; padding: 11px 14px 11px 15px; border-left: 2px solid var(--dsw-alias-label-primary-bluish); border-radius: 0 10px 10px 0; background: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 6%, transparent); }',
      '[data-engram-client] .ew-micro { display: block; margin-bottom: 4px; color: var(--dsw-alias-label-caption); font-size: 12px; font-weight: 650; letter-spacing: .12em; text-transform: uppercase; }',
      '[data-engram-client] .ew-when p { margin: 0; font-size: 13px; line-height: 1.6; }',
      '[data-engram-client] .ew-doc { color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.72; overflow-wrap: anywhere; }',
      '[data-engram-client] .ew-doc h3 { margin: 19px 0 5px; font-size: 16px; line-height: 1.4; font-weight: 650; letter-spacing: -.01em; }',
      '[data-engram-client] .ew-doc h4 { margin: 15px 0 4px; font-size: 14px; line-height: 1.4; font-weight: 620; }',
      '[data-engram-client] .ew-doc p { margin: 8px 0; white-space: pre-wrap; }',
      '[data-engram-client] .ew-doc ul { margin: 7px 0 10px; padding-left: 18px; }',
      '[data-engram-client] .ew-doc ol { margin: 7px 0 10px; padding-left: 20px; }',
      '[data-engram-client] .ew-doc li { margin: 3px 0; padding-left: 2px; }',
      '[data-engram-client] .ew-doc pre { margin: 12px 0; padding: 12px 14px; overflow: auto; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px; background: color-mix(in srgb, var(--dsw-alias-bg-base) 72%, var(--dsw-alias-bg-layer-2)); font: 12px/1.62 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; }',
      '[data-engram-client] .ew-meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 14px 24px; margin: 22px 24px 0; padding-top: 16px; border-top: 1px solid var(--dsw-alias-border-l2); }',
      '[data-engram-client] .ew-meta-value { color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }',
      '[data-engram-client] .ew-actionbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 15px 24px; border-top: 1px solid var(--dsw-alias-border-l2); border-radius: 0 0 16px 16px; background: var(--dsw-alias-bg-layer-1); }',
      '[data-engram-client] .ew-doc code { padding: 1px 5px; border-radius: 5px; background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent); font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }',
      '[data-engram-client] .ew-confirmer { margin: 0 24px 14px; border-color: color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 30%, var(--dsw-alias-border-l2)); background: var(--dsw-alias-bg-layer-1); }',
      '[data-engram-client] .ew-actionbar .ew-reviewer { display: inline-flex; align-items: center; gap: 7px; margin-right: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; }',
      '[data-engram-client] .ew-reviewer input { width: 128px; min-height: 30px; }',
      '[data-engram-client] .ew-action-note { color: var(--dsw-alias-label-caption); font-size: 12px; margin-right: auto; }',
      '[data-engram-client] .ew-block { margin: 0 24px 20px; padding-top: 15px; border-top: 1px solid var(--dsw-alias-border-l2); }',
      '[data-engram-client] .ew-timeline { display: grid; gap: 10px; margin: 10px 0 0; padding: 0; list-style: none; }',
      '[data-engram-client] .ew-timeline li { display: grid; grid-template-columns: 92px minmax(0,1fr); gap: 12px; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }',
      '[data-engram-client] .ew-timeline time { color: var(--dsw-alias-label-caption); font-variant-numeric: tabular-nums; font-size: 12px; }',
      '[data-engram-client] .ew-strong { color: var(--dsw-alias-label-primary); font-weight: 600; }',
      '[data-engram-client] .ew-editor { padding: 18px 20px 16px; border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary-bluish) 28%, var(--dsw-alias-border-l2)); border-radius: 16px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent); }',
      '[data-engram-client] .ew-editor-title { margin: 0 0 4px; font-size: 15px; font-weight: 650; }',
      '[data-engram-client] .ew-editor-hint { margin: 0 0 14px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.6; }',
      '[data-engram-client] .ew-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 12px 14px; }',
      '[data-engram-client] .ew-field { display: grid; gap: 5px; min-width: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 560; }',
      '[data-engram-client] .ew-field-wide { grid-column: 1 / -1; }',
      '[data-engram-client] .ew-field input, [data-engram-client] .ew-field textarea { width: 100%; min-width: 0; }',
      '[data-engram-client] .ew-field textarea { min-height: 150px; line-height: 1.6; resize: vertical; }',
      '[data-engram-client] .ew-form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 14px; }',
      '[data-engram-client] .ew-notice { padding: 13px 15px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.65; background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 46%, transparent); }',
      '[data-engram-client] .ew-notice strong { display: block; margin-bottom: 4px; color: var(--dsw-alias-label-primary); }',
      '[data-engram-client] .ew-skel { height: 11px; margin: 10px 0; border-radius: 5px; background: linear-gradient(90deg, color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent), color-mix(in srgb, var(--dsw-alias-label-primary) 13%, transparent), color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent)); }',
      '[data-engram-client] .ew-row:focus-visible, [data-engram-client] .ew-segment:focus-visible, [data-engram-client] .ew-btn:focus-visible { outline: 2px solid var(--dsw-alias-label-primary-bluish); outline-offset: 2px; }',
      '@media (max-width: 980px) { [data-engram-client] .ew-split { grid-template-columns: minmax(0, 1fr); } [data-engram-client] .ew-list { max-height: 300px; overflow-y: auto; } }',
      '@media (max-width: 640px) { [data-engram-client] .ew-form-grid { grid-template-columns: minmax(0, 1fr); } [data-engram-client] .ew-review-head, [data-engram-client] .ew-review-body { padding-left: 18px; padding-right: 18px; } [data-engram-client] .ew-actionbar { padding-left: 18px; padding-right: 18px; } [data-engram-client] .ew-meta-grid, [data-engram-client] .ew-block { margin-left: 18px; margin-right: 18px; } }',
      '@media (prefers-reduced-motion: reduce) { [data-engram-client] .ew-row, [data-engram-client] .ew-segment, [data-engram-client] .ew-btn { transition: none; } }',
      '[data-engram-client] .ew-origin-summary { margin: 7px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.6; }',
    ].join('\n');
    const WORKBENCHES = [
      ['star-map', 'workbench.star-map'], ['knowledge-tree', 'workbench.knowledge-tree'], ['inbox', 'workbench.inbox'],
      ['skill-manager', 'workbench.skill-manager'], ['runtime-trace', 'workbench.runtime-trace'], ['controls', 'workbench.controls'],
    ];
    const messages = {
      en: {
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
    Object.assign(messages.en, {"ui.badge":"v5 · local knowledge runtime","ui.refresh":"Refresh","ui.retry":"Try again","ui.updated":"Updated {time}","ui.type.memory":"Memory","ui.type.experience":"Experience","ui.type.skill":"Skill","ui.type.other":"Knowledge","stat.nodes":"nodes","stat.themes":"themes","stat.relations":"relations","stat.pending":"pending","stat.runs":"runs","star.description":"A deep-space star sea: Engram’s sun sits at the centre, themes are the main stars, and memories, experiences and skills orbit them; switch to Layered 3D to separate the three bands. Drag to orbit and scroll to zoom.","star.layout":"Layout","star.orbit":"Star sea","star.layered":"Layered 3D","star.flags":"Display","star.flag.labels":"Labels","star.flag.layers":"Layers","star.flag.relations":"Relations","star.flag.motion":"Motion","star.flag.breathing":"Breathing","star.flag.stardust":"Stardust","star.legend":"Theme legend","star.selected":"Selected node","star.selectHint":"Select a node on the canvas to inspect its metadata.","star.empty":"No nodes have been captured yet.","star.canvas":"Knowledge star map with {nodes} nodes in {themes} themes. The legend and selected-node details provide text alternatives.","tree.description":"Themes group memories, experiences and skills by topic. This map is read-only.","tree.empty":"No themes yet.","tree.nodeCount":"{count} nodes","inbox.description":"Review pending memories, experiences and skills. Each action follows the feature switches and domain rules.","inbox.empty":"Your review queue is clear.","skills.description":"Agent-drafted skills wait for your review. Read the full skill and its provenance, then approve, revise or pause it. External skills stay read-only.","skills.empty":"No skills yet. Create a draft below.","trace.description":"Governance runs and recent GAM outbox events. This trace is read-only.","trace.runs":"Governance runs","trace.outbox":"Recent outbox","trace.empty":"No governance runs recorded yet.","trace.outboxEmpty":"No outbox events yet.","trace.started":"Started","trace.ended":"Finished","trace.status":"Status","trace.kind":"Kind","trace.error":"Error","trace.duration":"Duration","trace.actor":"Actor","trace.revision":"revision {revision}","controls.description":"Live feature switches. Changes are applied by the host and logged by the control plane.","controls.on":"On","controls.off":"Off","controls.clear":"Clear override","controls.override":"Override: {value}","common.unknown":"unknown","common.notAvailable":"—"});
    Object.assign(messages.en, { 'star.zoom': 'Zoom', 'star.zoomIn': 'Zoom in', 'star.zoomOut': 'Zoom out', 'star.resetZoom': 'Reset zoom', 'star.types': 'Node types', 'star.resetView': 'Reset view', 'star.interactionHint': 'Drag to orbit the star sea, scroll to zoom, hover or select a star to light its neighbors, and use the arrow keys to step through nodes.' });
    Object.assign(messages.zh, { 'star.zoom': '缩放', 'star.zoomIn': '放大', 'star.zoomOut': '缩小', 'star.resetZoom': '重置缩放', 'star.resetView': '重置视角', 'star.types': '节点类型', 'star.interactionHint': '拖拽旋转星海视角，滚轮缩放；悬停或点击恒星点亮相邻节点，聚焦画布后可用方向键逐个浏览。' });
    messages.en['view.disabled'] = 'This workbench is disabled by a feature switch.'; messages.zh['view.disabled'] = '该工作台已被功能开关停用。';
    Object.assign(messages.zh, {"ui.badge":"v5 · 本地知识运行时","ui.refresh":"刷新","ui.retry":"重试","ui.updated":"更新于 {time}","ui.type.memory":"记忆","ui.type.experience":"经验","ui.type.skill":"技能","ui.type.other":"知识","stat.nodes":"节点","stat.themes":"主题","stat.relations":"关系","stat.pending":"待处理","stat.runs":"运行","star.description":"深空星海：Engram 根恒星居中，主题是主星，记忆、经验与技能像恒星环绕其运行；可切上下分层，拖拽旋转、滚轮缩放，点击查看元数据。","star.layout":"布局","star.orbit":"星海","star.layered":"上下分层","star.flags":"显示","star.flag.labels":"文字","star.flag.layers":"层环","star.flag.relations":"关系","star.flag.motion":"运动","star.flag.breathing":"呼吸","star.flag.stardust":"星尘","star.legend":"主题图例","star.selected":"选中节点","star.selectHint":"点击画布上的节点，在这里查看它的元数据。","star.empty":"还没有沉淀任何节点。","star.canvas":"知识星图，共 {nodes} 个节点、{themes} 个主题。图例与选中节点详情提供文字替代。","tree.description":"主题把记忆、经验与技能按话题聚合。这张地图是只读的。","tree.empty":"还没有主题。","tree.nodeCount":"{count} 个节点","inbox.description":"复核待处理的记忆、经验与技能。写操作遵循功能开关与领域规则。","inbox.empty":"待复核队列已清空。","skills.description":"智能体起草的技能先在这里等待审阅。读完整正文与来源，再决定批准、修订或停用；外部技能保持只读。","skills.empty":"还没有技能，可在下方新建草案。","trace.description":"治理运行与最近 GAM outbox 事件。这张轨迹是只读的。","trace.runs":"治理运行","trace.outbox":"最近 outbox","trace.empty":"还没有治理运行记录。","trace.outboxEmpty":"还没有 outbox 事件。","trace.started":"开始","trace.ended":"结束","trace.status":"状态","trace.kind":"类型","trace.error":"错误","trace.duration":"耗时","trace.actor":"操作者","trace.revision":"修订 {revision}","controls.description":"实时功能开关。修改由宿主应用并记录到控制面。","controls.on":"开","controls.off":"关","controls.clear":"清除覆盖","controls.override":"覆盖值：{value}","common.unknown":"未知","common.notAvailable":"—"});
    function interpolate(template, params) { return params ? String(template).replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match) : String(template); }
    Object.assign(messages.en, {"skills.eyebrow":"Skill studio","studio.new":"＋ New draft","studio.search":"Search skills","studio.search.placeholder":"Search name, summary or tag","studio.search.empty":"No skills match this search.","studio.filter.drafts":"Pending drafts","studio.filter.active":"Active","studio.filter.inactive":"Paused & retired","studio.filter.external":"External","studio.empty.drafts":"No drafts waiting for review. New skills proposed by the agent during sleep review arrive here first.","studio.empty.active":"No active skills yet. Approve a draft or create one by hand.","studio.empty.inactive":"No paused or retired skills.","studio.empty.external":"No external skills were found.","studio.source.sleep":"Auto-captured","studio.source.local":"Manual / local","studio.state.draft":"Draft","studio.state.active":"Active","studio.state.deprecated":"Paused","studio.state.retired":"Retired","studio.detail.loading":"Reading the skill document…","studio.detail.error":"Could not load the skill details: {error}","studio.detail.choose":"Select a skill on the left to read its full document.","studio.detail.document":"Document","studio.detail.when":"When to use","studio.detail.body":"Skill document","studio.detail.metadata":"Details","studio.detail.history":"Revisions","studio.detail.reviews":"Reviews","studio.detail.source":"Provenance","studio.detail.files":"Files","studio.detail.updated":"Updated {time}","studio.detail.revision":"Revision {revision}","studio.detail.revHash":"rev {hash}","studio.origin.sleep":"Slept on source {source} · batch {batch} · {time}","studio.origin.local":"Created locally (manual, import or fork).","studio.flag.model":"Model-invocable","studio.flag.user":"User-invocable","studio.flag.yes":"Yes","studio.flag.no":"No","studio.flag.unset":"Default","studio.timeline.empty":"No history yet.","studio.reviews.empty":"No reviews recorded yet.","studio.files.empty":"No files listed.","studio.action.activate":"Approve & activate","studio.action.revise":"Revise","studio.action.deprecate":"Pause","studio.action.retire":"Retire","studio.action.restore":"Restore","studio.confirm.deprecate":"This skill will leave active use. You can still revise or retire it. Pause it?","studio.confirm.retire":"This skill moves to the recycle bin and can be restored later. Retire it?","studio.confirm":"Confirm","studio.cancel":"Cancel","studio.retry":"Try again","studio.reviewer.hint":"Reviewer required to approve","studio.draft.note":"A draft only becomes active after a named person approves it.","studio.editor.new":"Create a draft by hand","studio.editor.revise":"Revise as a new draft revision","studio.editor.hint.new":"Name, summary and document are required. The new skill starts as a draft.","studio.editor.hint.revise":"Saving creates a new revision and returns the skill to pending review. Existing history is kept.","studio.field.name":"Name","studio.field.description":"Summary","studio.field.whenToUse":"When to use","studio.field.tags":"Tags","studio.field.body":"Skill document (Markdown)","studio.field.model":"Available to the model","studio.field.user":"Invocable by the user","studio.placeholder.tags":"Separate with commas","studio.save.revision":"Save revision","studio.create":"Create draft","studio.template":"Use template","studio.external.lead":"External skills stay read-only. You can disable, ignore or fork one into your own draft, and accept upstream changes explicitly.","studio.external.configured":"External skill states come from the configured sources. Source files are never modified here.","studio.external.noActions":"No actions are available for this state.","studio.error.emptyBody":"The skill document is empty or unavailable.","studio.reviewedBy":"{decision} · {reviewer}","studio.noReason":"No note"});
    Object.assign(messages.zh, {"skills.eyebrow":"技能工作室","studio.new":"＋ 手工新建","studio.search":"搜索技能","studio.search.placeholder":"搜索名称、简介或标签","studio.search.empty":"没有匹配这次搜索的技能。","studio.filter.drafts":"待审草案","studio.filter.active":"生效中","studio.filter.inactive":"停用与回收","studio.filter.external":"外部技能","studio.empty.drafts":"没有等待审阅的草案。智能体在睡后整理里提出的新技能会先出现在这里。","studio.empty.active":"还没有生效的技能。可批准一个草案，或手工新建。","studio.empty.inactive":"没有停用或回收的技能。","studio.empty.external":"没有发现外部技能。","studio.source.sleep":"自动沉淀","studio.source.local":"手工 / 本地","studio.state.draft":"待审","studio.state.active":"生效中","studio.state.deprecated":"已停用","studio.state.retired":"已回收","studio.detail.loading":"正在读取技能文档…","studio.detail.error":"读取技能详情失败：{error}","studio.detail.choose":"在左侧选择一个技能，查看完整文档。","studio.detail.document":"技能文档","studio.detail.when":"何时使用","studio.detail.body":"技能正文","studio.detail.metadata":"属性","studio.detail.history":"修订记录","studio.detail.reviews":"审阅记录","studio.detail.source":"来源","studio.detail.files":"文件","studio.detail.updated":"更新于 {time}","studio.detail.revision":"修订 {revision}","studio.detail.revHash":"摘要 {hash}","studio.origin.sleep":"来自 {source} 的睡后整理 · 批次 {batch} · {time}","studio.origin.local":"本地创建（手工、导入或 fork）。","studio.flag.model":"模型可调用","studio.flag.user":"用户可调用","studio.flag.yes":"是","studio.flag.no":"否","studio.flag.unset":"默认","studio.timeline.empty":"还没有历史记录。","studio.reviews.empty":"还没有审阅记录。","studio.files.empty":"没有文件。","studio.action.activate":"批准启用","studio.action.revise":"修订","studio.action.deprecate":"弃用","studio.action.retire":"退役","studio.action.restore":"恢复","studio.confirm.deprecate":"弃用后将从生效技能中退出，仍可修订或退役。确认弃用？","studio.confirm.retire":"退役会移到回收区，之后可以恢复。确认退役？","studio.confirm":"确认","studio.cancel":"取消","studio.retry":"重试","studio.reviewer.hint":"批准启用必须填写复核人","studio.draft.note":"草案只有经具名的人批准后才会生效。","studio.editor.new":"手工新建草案","studio.editor.revise":"修订为新草案版本","studio.editor.hint.new":"名称、简介和正文为必填。新建后先进入待审草案。","studio.editor.hint.revise":"保存会生成新的 revision，并回到待审草案；历史版本保留。","studio.field.name":"名称","studio.field.description":"简介","studio.field.whenToUse":"何时使用","studio.field.tags":"标签","studio.field.body":"技能正文（Markdown）","studio.field.model":"模型可自动调用","studio.field.user":"用户可直接调用","studio.placeholder.tags":"用逗号分隔","studio.save.revision":"保存修订","studio.create":"创建草案","studio.template":"填入模板","studio.external.lead":"外部技能保持只读。可禁用、忽略，或复制为自管草案；上游变化后由你确认接受。","studio.external.configured":"外部技能状态来自已配置的来源，这里永不改源文件。","studio.external.noActions":"这个状态没有可用操作。","studio.error.emptyBody":"技能正文为空或不可读取。","studio.reviewedBy":"{decision} · {reviewer}","studio.noReason":"无备注"});
    Object.assign(messages.en, {"studio.source.unknown":"Unknown source","studio.origin.unknown":"Origin could not be determined.","studio.origin.summary.sleep":"First captured by sleep review · {source} · batch {batch}","studio.origin.summary.local":"First created by hand","studio.origin.summary.unknown":"First origin unknown","studio.origin.latest":"Latest manual revision #{revision} · {time}","studio.origin.latest.none":"No later revisions","studio.body.blocked":"The document is unavailable, so approval and revision are disabled.","reviewer.scope":"Reviewer (kept for this session)","inbox.skill.reviewHint":"Skill drafts are reviewed in Skills against the full document. The inbox never issues skill commands.","inbox.skill.reviewAction":"Open skill review","studio.external.alias":"Alias","studio.external.status":"Status","studio.external.status.disabled":"Disabled","studio.external.status.active":"Active","studio.external.status.ignored":"Ignored","studio.external.status.shadowed":"Shadowed","studio.external.status.changed":"Changed","studio.external.status.invalid":"Invalid","studio.discard.prompt":"This draft has unsaved edits. Discard them?","studio.discard.confirm":"Discard edits","studio.discard.cancel":"Keep editing"});
    Object.assign(messages.zh, {"studio.source.unknown":"来源未知","studio.origin.unknown":"无法确定来源。","studio.origin.summary.sleep":"首次沉淀：睡后整理 · {source} · 批次 {batch}","studio.origin.summary.local":"首次来源：手工新建","studio.origin.summary.unknown":"首次来源未知","studio.origin.latest":"最近修订（手工）#{revision} · {time}","studio.origin.latest.none":"尚无后续修订","studio.body.blocked":"技能正文不可用，已禁用批准与修订。","reviewer.scope":"复核人（本会话沿用）","inbox.skill.reviewHint":"技能草案请在「技能管理」中对照完整正文审阅，沉淀台不直接下发技能命令。","inbox.skill.reviewAction":"去技能管理审阅","studio.external.alias":"别名","studio.external.status":"状态","studio.external.status.disabled":"已禁用","studio.external.status.active":"生效中","studio.external.status.ignored":"已忽略","studio.external.status.shadowed":"被遮蔽","studio.external.status.changed":"上游已变更","studio.external.status.invalid":"无效","studio.discard.prompt":"这份编辑尚未保存，确定放弃吗？","studio.discard.confirm":"放弃编辑","studio.discard.cancel":"继续编辑"});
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
    const TYPE_LABEL = { 'memory.fact': 'ui.type.memory', 'experience.lesson': 'ui.type.experience', 'skill.entry': 'ui.type.skill' };
    function typeText(typeId) { return tr(TYPE_LABEL[typeId] || 'ui.type.other'); }
    function typeGlyph(typeId) { return typeId === 'memory.fact' ? '◆' : typeId === 'experience.lesson' ? '▣' : typeId === 'skill.entry' ? '⬢' : '✦'; }
    function badge(text, accent) { return h('span', { className: 'engram-badge' + (accent ? ' engram-badge-accent' : '') }, text); }
    function formatTime(value) { if (!value) return '—'; const d = new Date(value); return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    function PanelHeader({ title, description, children }) { return h('header', { className: 'engram-panel-head' }, h('div', null, h('h2', { className: 'engram-section-title' }, title), description ? h('p', { className: 'engram-muted', style: { margin: '4px 0 0', maxWidth: '660px' } }, description) : null), children || null); }
    function EmptyState({ children }) { return h('div', { className: 'engram-empty' }, children); }
    function engramThemeColor(id) { let v = 2166136261; const s = String(id || 'root'); for (let i = 0; i < s.length; i += 1) { v ^= s.charCodeAt(i); v = Math.imul(v, 16777619); } v >>>= 0; return 'hsl(' + (v % 360) + ', ' + (62 + ((v >>> 9) % 18)) + '%, ' + (58 + ((v >>> 17) % 10)) + '%)'; }
    function drawPoly(ctx, x, y, r, sides, rot, fill, stroke, alpha) { ctx.beginPath(); for (let i = 0; i < sides; i += 1) { const a = rot + (Math.PI * 2 * i) / sides; const px = x + Math.cos(a) * r; const py = y + Math.sin(a) * r; if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); } ctx.closePath(); ctx.globalAlpha = alpha; ctx.fillStyle = fill; ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = stroke; ctx.stroke(); }
    const ENGRAM_STAR_GEOMETRY = (() => {
      const PHI = (1 + Math.sqrt(5)) / 2;
      const octa = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
      const cube = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) cube.push([x, y, z]);
      const ico = []; for (const a of [-1, 1]) for (const b of [-1, 1]) { ico.push([0, a, b * PHI], [a, b * PHI, 0], [b * PHI, 0, a]); }
      const dodec = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) dodec.push([x, y, z]);
      for (const a of [-1, 1]) for (const b of [-1, 1]) { dodec.push([0, a / PHI, b * PHI], [a / PHI, b * PHI, 0], [b * PHI, 0, a / PHI]); }
      const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
      const edgeFor = (verts, test) => { const edges = []; for (let i = 0; i < verts.length; i += 1) for (let j = i + 1; j < verts.length; j += 1) if (test(verts[i], verts[j])) edges.push([i, j]); return { vertices: verts, edges }; };
      return new Map([
        ['octahedron', edgeFor(octa, (a, b) => Math.abs(a[0]*b[0] + a[1]*b[1] + a[2]*b[2]) < 0.01)],
        ['cube', edgeFor(cube, (a, b) => Math.abs(dist2(a, b) - 4) < 0.01)],
        ['icosahedron', edgeFor(ico, (a, b) => Math.abs(dist2(a, b) - 4) < 0.01)],
        ['dodecahedron', edgeFor(dodec, (a, b) => dist2(a, b) < 1.6)],
      ]);
    })();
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
      const nodes = [{ id: 'root', kind: 'root', label: roots.title || 'Engram', count: raws.length, weight: 1 }];
      const edges = []; const atomIds = new Set();
      const addFamily = (index, list, label, themeId) => {
        const id = 'family:' + index; const color = hexFor(themeId, label);
        nodes.push({ id, kind: 'family', label, family: label, count: list.length, weight: 0.22 + 0.78 * (list.length / maxCount), color, themeId, updatedAt: (themes[index] && themes[index].updatedAt) || null });
        edges.push({ source: 'root', target: id, kind: 'root', strength: 1 });
        for (const node of list) {
          const days = ageDays(node.updatedAt); const recency = Math.max(0.15, Math.min(1, 1 - days / 180)); const atomId = 'atom:' + node.id; atomIds.add(atomId);
          nodes.push({ id: atomId, kind: 'experience', label: String(node.title || node.id).slice(0, 42), family: label, parentId: id, weight: Math.max(0.18, Math.min(1, 0.45 * 0.6 + recency * 0.4)), energy: 0.45 + 0.55 * Math.exp(-days / 120), recent: days < 14, nodeId: node.id, typeId: node.typeId, state: node.state, color });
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
    function StarMapPanel({ data, switchMap, onToggle, busy }) {
      const useState = React.useState || ((v) => [v, () => {}]); const useEffect = React.useEffect || function () {}; const useRef = React.useRef || ((v) => ({ current: v }));
      const layoutState = useState('orbit'); const layout = layoutState[0]; const setLayout = layoutState[1];
      const selectedState = useState(null); const selectedId = selectedState[0]; const setSelectedId = selectedState[1];
      const hoverState = useState(null); const hoverId = hoverState[0]; const setHoverId = hoverState[1];
      const zoomState = useState(1); const zoom = zoomState[0]; const setZoom = zoomState[1];
      const viewState = useState({ yaw: -0.46, pitch: 0.34 }); const view = viewState[0]; const setView = viewState[1];
      const legacyZoomState = useState(100); const legacyZoomPercent = legacyZoomState[0]; const setLegacyZoomPercent = legacyZoomState[1];
      const stateRef = useRef({ nodes: new Map(), edges: new Map(), dust: [], cam: { yaw: -0.42, pitch: 0.26, dist: 1420, panX: 0, panY: 0, velYaw: 0, velPitch: 0 }, selected: null, hovered: null, pulse: 0, t: 0, dragging: null, dragMoved: false, userZoom: false, fit: null, viewYaw: 0, viewPitch: 0 });
      const legacyApiRef = useRef(null);
      const canvasRef = useRef(null); const sceneRef = useRef([]); const dragRef = useRef(null); const suppressClickRef = useRef(false);
      const nodes = Array.isArray(data.nodes) ? data.nodes : []; const themes = Array.isArray(data.themes) ? data.themes : []; const edges = Array.isArray(data.edges) ? data.edges : [];
      const flags = { labels: switchMap['ui.star-map.labels'] === true, layers: switchMap['ui.star-map.layers'] !== false, relations: switchMap['ui.star-map.relations'] !== false, motion: switchMap['ui.star-map.motion'] !== false, breathing: switchMap['ui.star-map.breathing'] !== false, stardust: switchMap['ui.star-map.stardust'] !== false };
      const themeColors = themes.map((theme, i) => engramThemeColor(theme.id !== undefined ? theme.id : theme.theme !== undefined ? theme.theme : 'theme-' + i));
      useEffect(() => {
        if (layout !== 'layers') return undefined;
        const canvas = canvasRef.current; if (!canvas || typeof canvas.getContext !== 'function') return undefined; const ctx = canvas.getContext('2d'); if (!ctx) return undefined;
        let cancelled = false; let raf = null; const W = 960; const H = 560; const min = Math.min(W, H); const TAU = Math.PI * 2;
        const focal = Math.max(480, min * 1.535);
        const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
        const readText = () => '#ece9ff';
        const hash32 = (text) => { let v = 2166136261; const s = String(text); for (let i = 0; i < s.length; i += 1) { v ^= s.charCodeAt(i); v = Math.imul(v, 16777619); } return v >>> 0; };
        const layerOf = (node) => node.typeId === 'experience.lesson' ? 1 : node.typeId === 'skill.entry' ? 2 : 0;
        const layerKeys = ['ui.type.memory', 'ui.type.experience', 'ui.type.skill'];
        const layerYs = [-H * 0.157, 0, H * 0.157];
        const shapeOf = (node) => { const raw = String(node && node.shape || ''); return ENGRAM_STAR_GEOMETRY.has(raw) ? raw : node.typeId === 'experience.lesson' ? 'cube' : node.typeId === 'skill.entry' ? 'icosahedron' : 'octahedron'; };
        const radiusOf = (shape) => shape === 'icosahedron' ? 14.5 : shape === 'cube' ? 12 : shape === 'dodecahedron' ? 18 : shape === 'sphere' ? 9.5 : 11.5;
        const themeIndexByKey = new Map(); themes.forEach((theme, i) => { if (theme.id !== undefined) themeIndexByKey.set(theme.id, i); if (theme.theme !== undefined) themeIndexByKey.set(theme.theme, i); });
        const indexForNode = (node) => { if (themeIndexByKey.has(node.themeId)) return themeIndexByKey.get(node.themeId); if (themeIndexByKey.has(node.theme)) return themeIndexByKey.get(node.theme); return -1; };
        const colorForNode = (node) => { const i = indexForNode(node); return i >= 0 ? themeColors[i] : engramThemeColor(node.themeId || node.theme || 'root'); };
        const groupKey = (node, layer) => { const i = indexForNode(node); return (i >= 0 ? String(i) : String(node.themeId || node.theme || 'root')) + '|' + layer; };
        const groups = new Map(); nodes.forEach((node) => { const l = layerOf(node); const k = groupKey(node, l); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(node); });
        const themeObjs = []; const worldNodes = []; const orbitRings = []; const themeCenters = new Map(); let rootObj = null;
        const ringPoints = (cx, cy, cz, rx, rz) => { const pts = []; for (let k = 0; k < 48; k += 1) { const a = (TAU * k) / 48; pts.push([cx + Math.cos(a) * rx, cy, cz + Math.sin(a) * rz]); } return pts; };
        const orbitLocal = (angle, radius, layer, themeIndex) => {
          const tilt = (layer - 1) * 0.52 + (themeIndex % 2 === 0 ? -0.10 : 0.14); const sy = Math.sin(tilt), cy = Math.cos(tilt);
          const z0 = Math.sin(angle) * radius; const y0 = (layer - 1) * 18;
          return [Math.cos(angle) * radius, y0 - z0 * sy, z0 * cy];
        };
        if (layout === 'orbit') {
          const baseScale = themes.length > 1 ? 0.72 : 1; const radii = themes.length === 1 ? [min * 0.16, min * 0.25, min * 0.34] : [min * 0.095 * baseScale, min * 0.145 * baseScale, min * 0.20 * baseScale];
          themes.forEach((theme, i) => {
            let tx = 0; let tz = 0; if (themes.length > 0) { const a = -Math.PI / 2 + (TAU * i) / themes.length; tx = Math.cos(a) * W * 0.26; tz = Math.sin(a) * min * 0.30; }
            themeCenters.set(i, { x: tx, z: tz });
            themeObjs.push({ id: theme.id, label: theme.label || theme.theme || tr('common.unknown'), shape: theme.shape || 'dodecahedron', count: theme.count, x: tx, y: -4, z: tz, color: themeColors[i] });
            for (let l = 0; l < 3; l += 1) {
              const ring = []; for (let k = 0; k < 48; k += 1) { const a = (TAU * k) / 48; const q = orbitLocal(a, radii[l], l, i); ring.push([tx + q[0], q[1], tz + q[2]]); } orbitRings.push({ color: themeColors[i], points: ring });
              const group = groups.get(String(i) + '|' + l) || [];
              group.forEach((node, j) => { const a = -Math.PI / 2 + l * 0.61 + (TAU * j) / Math.max(1, group.length); const q = orbitLocal(a, radii[l], l, i); worldNodes.push({ node, x: tx + q[0], y: q[1], z: tz + q[2], color: colorForNode(node), layer: l, shape: shapeOf(node) }); });
            }
          });
          rootObj = { title: (data.root && data.root.title) || 'Engram', shape: (data.root && data.root.shape) || 'icosahedron', x: 0, y: -H * 0.04, z: 0 };
        } else {
          const span = themes.length > 1 ? Math.min(W * 0.62, Math.max(88, Math.min(106, W * 0.62 / Math.max(1, themes.length - 1))) * (themes.length - 1)) : 0; const step = themes.length > 1 ? span / (themes.length - 1) : 0;
          themes.forEach((theme, i) => {
            const tx = (i - (themes.length - 1) / 2) * step; themeCenters.set(i, { x: tx, z: 0 });
            themeObjs.push({ id: theme.id, label: theme.label || theme.theme || tr('common.unknown'), shape: theme.shape || 'dodecahedron', count: theme.count, x: tx, y: layerYs[0] - H * 0.11, z: 0, color: themeColors[i] });
            for (let l = 0; l < 3; l += 1) {
              const group = groups.get(String(i) + '|' + l) || []; const singleTheme = themes.length === 1; const zScale = singleTheme ? 0.56 : 0.72; const maxR = singleTheme ? 212 : Math.min(50, Math.max(26, step * 0.34)); const rr = group.length > 1 ? maxR * Math.min(1, 0.42 + Math.sqrt(group.length) * 0.16) : maxR * 0.34;
              orbitRings.push({ color: themeColors[i], points: ringPoints(tx, layerYs[l], 0, rr, rr * zScale) });
              group.forEach((node, j) => { const a = j * 2.399963 + i * 0.87 + l * 0.66; const rad = group.length === 1 ? 0 : maxR * Math.sqrt((j + 0.55) / group.length); worldNodes.push({ node, x: tx + Math.cos(a) * rad, y: layerYs[l], z: Math.sin(a) * rad * zScale, color: colorForNode(node), layer: l, shape: shapeOf(node) }); });
            }
          });
          rootObj = { title: (data.root && data.root.title) || 'Engram', shape: (data.root && data.root.shape) || 'icosahedron', x: 0, y: layerYs[0] - H * 0.195, z: 0 };
        }
                let fitScale = 1, fitDx = 0, fitDy = 0;
        const rawProject = (x, y, z, cam) => { const r = engramStarRotate(x, y, z, cam.yaw, cam.pitch); const depth = clamp(r[2], -focal * 0.72, focal * 2.6); const s = focal / Math.max(focal * 0.55, focal + depth); return { x: W / 2 + r[0] * s, y: H / 2 + r[1] * s, z: r[2], s }; };
        const project = (x, y, z, cam) => { const p = rawProject(x, y, z, cam); return { x: W / 2 + fitDx + (p.x - W / 2) * fitScale, y: H / 2 + fitDy + (p.y - H / 2) * fitScale, z: p.z, s: p.s * fitScale }; };
        const STAR_INK = '#ece9ff';
        const STAR_DUST = '#c4b5fd';
        const STAR_SUN = '#d8cbff';
        const crowd = Math.min(1, 12 / Math.max(1, nodes.length));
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
          const edges = geo.edges.map((e) => ({ a: e[0], b: e[1], z: (pts[e[0]].z + pts[e[1]].z) / 2 })).sort((a, b) => b.z - a.z);
          for (const e of edges) { ctx.strokeStyle = color; ctx.globalAlpha = alpha * (e.z > 0.24 ? 0.32 : 0.95); ctx.lineWidth = e.z > 0.24 ? 0.8 : (shape === 'dodecahedron' ? 1.25 : 1.05); ctx.beginPath(); ctx.moveTo(pts[e.a].x, pts[e.a].y); ctx.lineTo(pts[e.b].x, pts[e.b].y); ctx.stroke(); }
          ctx.globalAlpha = 1;
        };
        const paintSky = () => {
          try {
            let bg = null;
            if (typeof ctx.createRadialGradient === 'function') { bg = ctx.createRadialGradient(W / 2, H * 0.44, 0, W / 2, H * 0.44, W * 0.72); bg.addColorStop(0, '#1a1438'); bg.addColorStop(0.52, '#0d0b26'); bg.addColorStop(1, '#050418'); }
            if (typeof ctx.fillRect === 'function') { ctx.save(); ctx.globalAlpha = 1; ctx.fillStyle = bg || '#050418'; ctx.fillRect(0, 0, W, H); ctx.restore(); }
          } catch (e) {}
          ctx.save(); ctx.globalCompositeOperation = 'lighter'; drawGlow(W * 0.26, H * 0.34, W * 0.42, '#5836d8', 0.105); drawGlow(W * 0.74, H * 0.62, W * 0.36, '#2f62d0', 0.075); drawGlow(W * 0.56, H * 0.12, W * 0.28, '#8e3fc6', 0.055); ctx.restore();
        };
        const paintDust = (time, breath) => {
          let seed = 0x9e3779b9; const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
          ctx.save();
          for (let i = 0; i < 184; i += 1) { const bx = rand() * W; const by = rand() * H; const size = 0.52 + rand() * rand() * 1.9; const tw = flags.breathing ? 0.72 + 0.28 * Math.sin(breath * (0.55 + (i % 5) * 0.14) + i * 1.7) : 0.82; const driftX = flags.motion ? Math.sin(time * 0.06 + i * 0.7) * 1.6 : 0; const driftY = flags.motion ? Math.cos(time * 0.05 + i * 1.1) * 1.1 : 0; ctx.globalAlpha = (0.12 + rand() * 0.5) * tw; ctx.fillStyle = i % 13 === 0 && themes.length ? themeColors[i % themeColors.length] : STAR_DUST; ctx.beginPath(); ctx.arc(((bx + driftX) % W + W) % W, ((by + driftY) % H + H) % H, size, 0, TAU); ctx.fill(); if (i % 29 === 0) drawStarFlare(((bx + driftX) % W + W) % W, ((by + driftY) % H + H) % H, 3.2 + size * 2.8, i % 13 === 0 ? themeColors[i % themeColors.length] : STAR_DUST, 0.36, 4, 0.46); }
          ctx.restore();
        };
        const paintVignette = () => {
          if (typeof ctx.fillRect !== 'function' || typeof ctx.createRadialGradient !== 'function') return;
          try { const vg = ctx.createRadialGradient(W / 2, H / 2, min * 0.24, W / 2, H / 2, W * 0.7); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.42)'); ctx.save(); ctx.globalAlpha = 1; ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H); ctx.restore(); } catch (e) {}
        };
        const render = (nowSeconds) => {
          const time = flags.motion ? nowSeconds : 0; const breath = flags.breathing ? nowSeconds : 0; const ink = readText();
          const cam = { yaw: view.yaw + (flags.motion ? Math.sin(time * 0.20) * 0.065 : 0), pitch: view.pitch + (flags.motion ? Math.sin(time * 0.15) * 0.018 : 0) };
          { let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity; const note = (p, pad) => { minX = Math.min(minX, p.x - pad); maxX = Math.max(maxX, p.x + pad); minY = Math.min(minY, p.y - pad); maxY = Math.max(maxY, p.y + pad); }; if (layout === 'layers' && flags.layers) { for (let l = 0; l < 3; l += 1) for (const x of [-W * 0.38, W * 0.38]) for (const z of [min * 0.25, -min * 0.25]) note(rawProject(x, layerYs[l], z, cam), 4); } if (flags.layers) for (const ring of orbitRings) for (let k = 0; k < ring.points.length; k += 4) note(rawProject(ring.points[k][0], ring.points[k][1], ring.points[k][2], cam), 3); for (const theme of themeObjs) note(rawProject(theme.x, theme.y, theme.z, cam), (themeObjs.length > 5 ? 30 : 38)); if (rootObj) note(rawProject(rootObj.x, rootObj.y, rootObj.z, cam), 28); for (const w of worldNodes) note(rawProject(w.x, w.y, w.z, cam), 30); if (Number.isFinite(minX) && maxX > minX && maxY > minY) { fitScale = Math.min(1, (W - 20) / (maxX - minX), (H - 20) / (maxY - minY)); fitDx = (W / 2 - (minX + maxX) / 2) * fitScale; fitDy = (H / 2 - (minY + maxY) / 2) * fitScale; } else { fitScale = 1; fitDx = 0; fitDy = 0; } }
          ctx.clearRect(0, 0, W, H); ctx.save(); ctx.globalAlpha = 1;
          paintSky();
          if (flags.stardust) paintDust(time, breath);
          ctx.translate(W / 2, H / 2); ctx.scale(zoom, zoom); ctx.translate(-W / 2, -H / 2);
          ctx.save(); ctx.globalCompositeOperation = 'lighter'; for (const theme of themeObjs) { const p = project(theme.x, theme.y, theme.z, cam); drawGlow(p.x, p.y, clamp(190 * p.s, 120, 220), theme.color, 0.07); } ctx.restore();
          if (flags.layers) {
            ctx.save(); ctx.globalCompositeOperation = 'lighter';
            for (const ring of orbitRings) { const pts = ring.points.map((p) => project(p[0], p[1], p[2], cam)); drawPath(pts, ring.color, 0.064, layout === 'layers' ? 6.5 : 5.5); drawPath(pts, ring.color, 0.27, 1.05); if (flags.stardust) for (let k = 0; k < pts.length; k += 8) drawHalo(pts[k].x, pts[k].y, 1.15, ring.color, 0.44); }
            ctx.restore();
          }
          if (flags.layers && layout === 'layers') for (const theme of themeObjs) { const top = project(theme.x, layerYs[0], 0, cam); const bottom = project(theme.x, layerYs[2], 0, cam); ctx.save(); ctx.globalCompositeOperation = 'lighter'; drawLine(top, bottom, theme.color, 0.045, 12); drawLine(top, bottom, theme.color, 0.10, 4.5); drawLine(top, bottom, theme.color, 0.44, 0.95); for (let s = 1; s < 14; s += 1) { const t = s / 14; drawHalo(top.x + (bottom.x - top.x) * t, top.y + (bottom.y - top.y) * t, 1.15 + (s % 3) * 0.35, theme.color, 0.42); } ctx.restore(); }
          if (flags.layers && flags.labels && layout === 'layers') for (let l = 0; l < 3; l += 1) { const lp = project(-W * 0.38, layerYs[l], 0, cam); ctx.globalAlpha = 0.68; ctx.fillStyle = ink; ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillText(tr(layerKeys[l]), lp.x + 10, lp.y + 4); }
          const focus = selectedId || hoverId || null; const near = new Set(); if (focus) { near.add(focus); for (const edge of edges) { if (edge.fromId === focus) near.add(edge.toId); if (edge.toId === focus) near.add(edge.fromId); } }
          if (flags.relations) {
            const byId = new Map(worldNodes.map((w) => [w.node.id, w]));
            edges.forEach((edge, edgeIndex) => {
              const a = byId.get(edge.fromId), b = byId.get(edge.toId); if (!a || !b) return;
              const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z; const dist = Math.sqrt(dx * dx + dy * dy + dz * dz); const bend = Math.min(52, Math.max(9, dist * 0.13)) * (edgeIndex % 2 ? -1 : 1);
              const ctrl = { x: (a.x + b.x) / 2 - dz * 0.20 + bend * 0.15, y: (a.y + b.y) / 2 - 10 - Math.abs(bend) * 0.10, z: (a.z + b.z) / 2 + dx * 0.20 };
              const pts = []; for (let k = 0; k <= 14; k += 1) { const t = k / 14, u = 1 - t; const x = u * u * a.x + 2 * u * t * ctrl.x + t * t * b.x; const y = u * u * a.y + 2 * u * t * ctrl.y + t * t * b.y; const z = u * u * a.z + 2 * u * t * ctrl.z + t * t * b.z; pts.push(project(x, y, z, cam)); }
              const edgeActive = Boolean(focus && (edge.fromId === focus || edge.toId === focus)); const edgeRelated = !focus || edgeActive;
              ctx.save(); ctx.globalCompositeOperation = 'lighter';
              drawPath(pts, a.color, (edgeRelated ? 0.08 : 0.014), 5.2); drawPath(pts, a.color, (edgeActive ? 0.92 : edgeRelated ? 0.5 : 0.1), edgeActive ? 1.5 : 0.95);
              if (edgeRelated) { const progress = flags.motion ? ((time * 0.16 + edgeIndex * 0.27) % 1 + 1) % 1 : 0.64; const pi = Math.min(pts.length - 1, Math.round(progress * (pts.length - 1))); const bp = pts[pi]; drawGlow(bp.x, bp.y, edgeActive ? 11 : 7, a.color, edgeActive ? 0.8 : 0.48); drawHalo(bp.x, bp.y, edgeActive ? 1.9 : 1.35, '#ffffff', 0.95); }
              ctx.restore();
            });
          }
          themeObjs.forEach((theme, i) => {
            const p = project(theme.x, theme.y, theme.z, cam); const pulse = flags.breathing ? 1 + 0.06 * Math.sin(breath * 2 + i * 1.3) : 1; const cr = radiusOf(theme.shape) * p.s * (themeObjs.length > 5 ? 0.82 : 1) * pulse;
            ctx.save(); ctx.globalCompositeOperation = 'lighter'; drawGlow(p.x, p.y, cr * 6.2, theme.color, 0.24); drawGlow(p.x, p.y, cr * 3.0, theme.color, 0.42); drawHalo(p.x, p.y, cr * 1.55, theme.color, 0.62); ctx.restore();
            drawStarFlare(p.x, p.y, cr * 4.5 * pulse, theme.color, 0.66, 4, 0.45);
            drawShape(theme.shape, p.x, p.y, cr, theme.color, flags.motion ? time * 0.14 + i * 0.45 : i * 0.45, 1);
            drawHalo(p.x, p.y, Math.max(2.2, cr * 0.37), '#ffffff', 0.98);
            if (flags.labels) { ctx.globalAlpha = 0.94; ctx.fillStyle = ink; ctx.font = '650 12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(String(theme.label).slice(0, 24), p.x, p.y - cr - 12); }
          });
          if (rootObj) { const p = project(rootObj.x, rootObj.y, rootObj.z, cam); const rr = radiusOf(rootObj.shape) * p.s; ctx.save(); ctx.globalCompositeOperation = 'lighter'; drawGlow(p.x, p.y, rr * 8.5, STAR_SUN, 0.28); drawGlow(p.x, p.y, rr * 4.1, STAR_SUN, 0.45); drawStarFlare(p.x, p.y, rr * 7.2, STAR_SUN, 0.58, 12, 0.44); ctx.restore(); drawStarFlare(p.x, p.y, rr * 10.5, STAR_SUN, 0.28, 4, 0.58); drawShape(rootObj.shape, p.x, p.y, rr, STAR_SUN, flags.motion ? time * 0.1 : 0, 0.95); drawHalo(p.x, p.y, Math.max(2.8, rr * 0.44), '#ffffff', 0.99); if (flags.labels) { ctx.globalAlpha = 0.9; ctx.fillStyle = ink; ctx.font = '650 11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(rootObj.title, p.x, p.y - rr - 12); } }
          const projected = worldNodes.map((w, i) => { const p = project(w.x, w.y, w.z, cam); const r = radiusOf(w.shape) * p.s; return { ...w, x: p.x, y: p.y, z: p.z, s: p.s, r, index: i }; }); projected.sort((a, b) => b.z - a.z);
          for (const p of projected) {
            const active = hoverId === p.node.id || selectedId === p.node.id; const selected = selectedId === p.node.id; const related = !focus || near.has(p.node.id); const dim = related ? 1 : 0.2; const pulse = flags.breathing ? 1 + 0.075 * Math.sin(breath * 1.9 + p.index * 1.1) : 1;
            const depthFade = Math.max(0.55, Math.min(1.08, 1 - p.z / (focal * 2.6))); const lit = depthFade * dim;
            const glowScale = active ? 1 : (0.5 + 0.5 * crowd); const glowAlpha = active ? 1 : (0.35 + 0.65 * crowd);
            ctx.save(); ctx.globalCompositeOperation = 'lighter';
            drawGlow(p.x, p.y, p.r * (active ? 6.4 : 4.9) * pulse * glowScale, p.color, (active ? 0.32 : 0.18) * lit * glowAlpha); drawGlow(p.x, p.y, p.r * (active ? 3.0 : 2.3) * pulse * glowScale, p.color, (active ? 0.46 : 0.28) * lit * glowAlpha); drawStarFlare(p.x, p.y, p.r * (active ? 4.3 : 2.9) * pulse * glowScale, active ? ink : p.color, (active ? 0.7 : 0.34) * lit * glowAlpha, 4, 0.45); ctx.restore();
            drawHalo(p.x, p.y, p.r * 0.96 * pulse, p.color, 0.9 * lit * (active ? 1 : (0.78 + 0.22 * crowd)));
            drawShape(p.shape, p.x, p.y, p.r * pulse, p.color, flags.motion ? time * 0.38 + p.index * 0.6 : p.index * 0.6, (active ? 1 : 0.86) * dim);
            drawHalo(p.x, p.y, Math.max(1.4, p.r * 0.35) * pulse, '#ffffff', 0.98 * lit);
            if (active) { drawRing(p.x, p.y, p.r + (selected ? 10 : 8), selected ? '#ffffff' : p.color, selected ? 0.92 : 0.78, selected ? 1.45 : 1.15); }
            if (flags.labels) { ctx.globalAlpha = active ? 1 : 0.8; ctx.fillStyle = ink; ctx.font = (active ? '600 ' : '') + '11px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillText(String(p.node.title || p.node.id).slice(0, 26), p.x + p.r + 7, p.y + 4); }
          }
          ctx.globalAlpha = 1; ctx.restore(); sceneRef.current = projected.map((p) => ({ node: p.node, x: p.x, y: p.y, r: Math.max(14, p.r * 2.2) }));
          paintVignette();
        };
        render(0); if ((flags.motion || flags.breathing) && typeof requestAnimationFrame === 'function') { const loop = (ts) => { if (cancelled) return; render(ts / 1000); raf = requestAnimationFrame(loop); }; raf = requestAnimationFrame(loop); } return () => { cancelled = true; if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf); };
      }, [data, layout, flags.labels, flags.layers, flags.relations, flags.motion, flags.breathing, flags.stardust, hoverId, selectedId, zoom, view.yaw, view.pitch]);

      // 旧版 v0.61.1 星图渲染器直接移植：星海布局（默认），仅 v5 DTO、flags 与状态桥接已适配。
      useEffect(() => {
        if (layout !== 'orbit') return undefined
        const viewData = engramLegacyStarData(data)
        const canvas = canvasRef.current
        if (!canvas || !viewData) return undefined
        const paletteKey = 'codex'
        let palette = { ...GRAPH_PALETTES.codex, nodeLight: lightenColor(GRAPH_PALETTES.codex.node, 0.5), key: 'codex' }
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
            setSelectedId(hit === null ? null : (hit.node.nodeId || null))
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
          if (typeof setLegacyZoomPercent === 'function') setLegacyZoomPercent(Math.round(100 * legacyInitialDist / next))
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
        const legacyInitialDist = cam.dist
        legacyApiRef.current = {
          select(id) { store.selected = id === null || id === undefined ? null : ('atom:' + id); store.pulse = 0; setSelectedId(id === undefined ? null : id) },
          zoom(factor) { const next = Math.min(3200, Math.max(520, cam.dist * factor)); cam.dist = next; store.userZoom = true; if (typeof setLegacyZoomPercent === 'function') setLegacyZoomPercent(Math.round(100 * legacyInitialDist / next)) },
          reset() { store.userZoom = false; cam.yaw = -0.42; cam.pitch = 0.26; cam.velYaw = 0; cam.velPitch = 0; cam.panX = 0; cam.panY = 0; fitCamera(true, 0.81); if (typeof setLegacyZoomPercent === 'function') setLegacyZoomPercent(100) },
        }
        const refreshPalette = () => { /* v5 port: fixed codex palette */ }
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
          if (next > 0 && legacyApiRef.current) legacyApiRef.current.zoom(pinchDistance / next)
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
          for (const [key, edgeState] of (flags.relations ? edgeList : [])) {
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
          let polyBudget = GRAPH_POLY_BUDGET
          for (const entry of ordered) {
            if (entry.alpha <= 0.01) { if (entry.targetAlpha === 0) store.nodes.delete(entry.node.id); continue }
            if (entry.screenX < -60 || entry.screenX > width + 60 || entry.screenY < -60 || entry.screenY > height + 60) continue
            const node = entry.node
            const isSelected = store.selected !== null && store.selected === node.id
            const glitchNode = glitch && (node.recent || isSelected)
            // 三类节点分开取色：原子=主色、主题=第二停靠点、技能=高亮色。
            // 这样主题渐变（多停靠点）才看得出来，不然图上一片单色。
            const color = node.color || (node.kind === 'skill' ? (palette.highlight || palette.node) : node.kind === 'family' ? (palette.node2 || palette.node) : palette.node)
            const energy = node.kind === 'experience' && Number.isFinite(node.energy) ? node.energy : 1
            const related = focusId === null || neighbors.has(node.id)
            const screenRadius = Math.max(0.4, entry.r * entry.screenF * (0.85 + entry.currentWeight * 0.3))
            const baseAlpha = entry.alpha * Math.min(1, 0.2 + entry.screenF * 0.85) * energy * (related ? 1 : (false && focusId !== null ? 0.06 : 0.3)) * (isSelected ? 1.2 : 1)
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
          if (flags.labels) {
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
          legacyApiRef.current = null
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
      }, [data, layout, flags.labels, flags.relations, flags.motion, flags.breathing, flags.stardust])
      const hitTest = (event) => { const canvas = canvasRef.current; if (!canvas || typeof canvas.getBoundingClientRect !== 'function') return null; const rect = canvas.getBoundingClientRect(); const sx = (event.clientX - rect.left) * (canvas.width || 960) / (rect.width || 960); const sy = (event.clientY - rect.top) * (canvas.height || 560) / (rect.height || 560); const x = 480 + (sx - 480) / zoom; const y = 280 + (sy - 280) / zoom; let best = null; let bestDistance = Infinity; for (const point of sceneRef.current) { const d = Math.hypot(point.x - x, point.y - y); if (d <= Math.max(12, point.r) && d < bestDistance) { best = point.node; bestDistance = d; } } return best; };
      const onCanvasDown = (event) => { if (event.button !== undefined && event.button !== 0) return; dragRef.current = { x: event.clientX, y: event.clientY, yaw: view.yaw, pitch: view.pitch, moved: false }; suppressClickRef.current = false; };
      const onCanvasMove = (event) => { const drag = dragRef.current; if (drag) { const dx = event.clientX - drag.x; const dy = event.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; setView({ yaw: Math.max(-1.05, Math.min(0.10, drag.yaw + dx * 0.005)), pitch: Math.max(0.08, Math.min(0.95, drag.pitch + dy * 0.004)) }); return; } const best = hitTest(event); setHoverId(best ? best.id : null); };
      const onCanvasUp = () => { const drag = dragRef.current; dragRef.current = null; suppressClickRef.current = Boolean(drag && drag.moved); };
      const onCanvasLeave = () => { dragRef.current = null; setHoverId(null); };
      const onCanvasClick = (event) => { if (suppressClickRef.current) { suppressClickRef.current = false; return; } const best = hitTest(event); setSelectedId(best ? best.id : null); };
      const selectAt = (id) => { if (layout === 'orbit' && legacyApiRef.current) legacyApiRef.current.select(id); else setSelectedId(id); };
      const onCanvasKey = (event) => { if (!nodes.length) return; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectAt(nodes[0].id); return; } if (event.key === 'Escape') { selectAt(null); return; } if (event.key === '0') { event.preventDefault(); resetView(); return; } if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomByStep('in'); return; } if (event.key === '-') { event.preventDefault(); zoomByStep('out'); return; } if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); const at = nodes.findIndex((node) => node.id === selectedId); const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1; selectAt(nodes[(at + step + nodes.length) % nodes.length].id); } };
      const selected = nodes.find((node) => node.id === selectedId) || null;
      const flagDefs = [['labels', 'ui.star-map.labels'], ['layers', 'ui.star-map.layers'], ['relations', 'ui.star-map.relations'], ['motion', 'ui.star-map.motion'], ['breathing', 'ui.star-map.breathing'], ['stardust', 'ui.star-map.stardust']];
      const layoutButtons = h('div', { className: 'engram-segmented', role: 'group', 'aria-label': tr('star.layout') }, h('button', { type: 'button', 'data-engram-star-layout': 'orbit', 'aria-pressed': layout === 'orbit' ? 'true' : 'false', onClick: () => setLayout('orbit') }, tr('star.orbit')), h('button', { type: 'button', 'data-engram-star-layout': 'layers', 'aria-pressed': layout === 'layers' ? 'true' : 'false', onClick: () => setLayout('layers') }, tr('star.layered')));
      const setZoomSafe = (value) => setZoom(Math.max(0.75, Math.min(1.7, Math.round(value * 100) / 100)));
      const zoomByStep = (direction) => { if (layout === 'orbit') { const api = legacyApiRef.current; if (api) api.zoom(direction === 'in' ? 0.92 : 1.08); return; } setZoomSafe(zoom + (direction === 'in' ? 0.15 : -0.15)); };
      const resetView = () => { if (layout === 'orbit') { const api = legacyApiRef.current; if (api) api.reset(); else setLegacyZoomPercent(100); return; } setZoom(1); setView({ yaw: -0.46, pitch: 0.34 }); };
      useEffect(() => { if (layout === 'layers') stateRef.current.selected = selectedId; }, [selectedId, layout]);
      useEffect(() => { if (layout !== 'layers') return undefined; const c = canvasRef.current; if (!c || typeof c.addEventListener !== 'function') return undefined; const onWheel = (event) => { if (typeof event.preventDefault === 'function') event.preventDefault(); const factor = (Number(event.deltaY) || 0) < 0 ? 1.08 : 0.93; setZoom(Math.max(0.75, Math.min(1.7, Math.round(zoom * factor * 100) / 100))); }; c.addEventListener('wheel', onWheel, { passive: false }); return () => { if (typeof c.removeEventListener === 'function') c.removeEventListener('wheel', onWheel); }; }, [zoom, layout]);
      const zoomButtons = h('div', { className: 'engram-segmented', role: 'group', 'aria-label': tr('star.zoom') }, h('button', { type: 'button', 'data-engram-star-zoom': 'out', 'aria-label': tr('star.zoomOut'), disabled: layout === 'layers' && zoom <= 0.75, onClick: () => zoomByStep('out') }, '−'), h('button', { type: 'button', 'data-engram-star-zoom': 'reset', 'aria-label': tr('star.resetView'), onClick: resetView }, (layout === 'orbit' ? legacyZoomPercent : Math.round(zoom * 100)) + '%'), h('button', { type: 'button', 'data-engram-star-zoom': 'in', 'aria-label': tr('star.zoomIn'), disabled: layout === 'layers' && zoom >= 1.7, onClick: () => zoomByStep('in') }, '+'));
      const flagButtons = h('div', { className: 'engram-toolbar', role: 'group', 'aria-label': tr('star.flags') }, h('span', { className: 'engram-caption' }, tr('star.flags')), ...flagDefs.map(([key, id]) => h('button', { key: id, type: 'button', 'aria-pressed': flags[key] ? 'true' : 'false', 'data-engram-star-switch': id, disabled: Boolean(busy), onClick: () => onToggle(id, !flags[key]) }, tr('star.flag.' + key))));
      const detail = selected ? h('div', { className: 'engram-detail engram-detail-overlay', 'data-engram-star-detail': selected.id }, h('div', { className: 'engram-overline' }, tr('star.selected')), h('div', { style: { fontSize: '16px', fontWeight: 620, marginBottom: '6px' } }, selected.title || selected.id), h('div', { className: 'engram-chip-row', style: { marginTop: 0 } }, badge(typeGlyph(selected.typeId) + ' ' + typeText(selected.typeId), true), badge(selected.state), badge(selected.theme || tr('common.unknown'))), h('div', { className: 'engram-muted', style: { marginTop: '9px' } }, tr('trace.revision', { revision: selected.revision }) + ' · ' + tr('ui.updated', { time: formatTime(selected.updatedAt) })), h('div', { className: 'engram-code', style: { marginTop: '5px' } }, selected.id)) : h('div', { className: 'engram-detail engram-detail-overlay', 'data-engram-star-detail': '' }, h('p', { className: 'engram-detail-empty', style: { margin: 0 } }, tr('star.selectHint')));
      const layerPointer = layout === 'layers' ? { onClick: onCanvasClick, onMouseDown: onCanvasDown, onMouseMove: onCanvasMove, onMouseUp: onCanvasUp, onMouseLeave: onCanvasLeave } : {};
      const canvasStyle = { background: 'radial-gradient(circle at 50% 42%, #1a1438 0%, #0d0b26 55%, #050418 100%)', touchAction: 'none', userSelect: 'none' }; if (layout === 'layers') canvasStyle.cursor = hoverId ? 'pointer' : 'grab';
      const canvas = h('div', { className: 'engram-canvas-wrap' }, h('canvas', { ref: canvasRef, width: 960, height: 560, role: 'img', tabIndex: 0, 'data-engram-star-map': 'true', 'data-engram-star-layout-selected': layout, 'data-engram-star-projection': 'perspective-3d', 'data-engram-star-render-style': 'legacy-star-sea', 'data-engram-star-renderer': layout === 'orbit' ? 'legacy-v0.61.1-port' : 'star-sea-layers', style: canvasStyle, 'aria-label': tr('star.canvas', { nodes: nodes.length, themes: themes.length }), ...layerPointer, onKeyDown: onCanvasKey }), detail);
      const legend = h('div', { className: 'engram-star-controls' }, h('div', { className: 'engram-legend', style: { marginTop: 0 } }, themes.map((theme, i) => h('span', { key: theme.id !== undefined ? theme.id : i }, h('span', { className: 'engram-swatch', style: { background: themeColors[i] } }), String(theme.label || theme.theme || tr('common.unknown')) + ' · ' + theme.count))), h('span', { className: 'engram-muted' }, tr('stat.nodes') + ' ' + nodes.length + ' · ' + tr('stat.themes') + ' ' + themes.length + ' · ' + tr('stat.relations') + ' ' + edges.length));
      const presentTypes = ['memory.fact', 'experience.lesson', 'skill.entry'].filter((typeId) => nodes.some((node) => node.typeId === typeId));
      const typeLegend = presentTypes.length ? h('div', { className: 'engram-star-types', 'data-engram-star-types': '' }, h('span', { className: 'engram-caption' }, tr('star.types')), ...presentTypes.map((typeId) => h('span', { key: typeId, className: 'engram-type-legend' }, typeGlyph(typeId) + ' ' + typeText(typeId)))) : null;
      return h('div', { 'data-engram-star-view': '' }, h(PanelHeader, { title: tr('workbench.star-map'), description: tr('star.description') }, h('div', { className: 'engram-toolbar', style: { marginBottom: 0 } }, layoutButtons, zoomButtons)), flagButtons, nodes.length === 0 ? h(EmptyState, null, tr('star.empty')) : h('div', { className: 'engram-stack' }, canvas, legend, typeLegend, h('p', { className: 'engram-star-hint' }, tr('star.interactionHint'))));
    }

    function KnowledgeTreePanel({ data }) { const themes = Array.isArray(data.themes) ? data.themes : []; if (!themes.length) return h(EmptyState, null, tr('tree.empty')); return h('div', { 'data-engram-tree': '' }, h(PanelHeader, { title: tr('workbench.knowledge-tree'), description: tr('tree.description') }), h('div', { className: 'engram-stack' }, themes.map((theme) => h('section', { key: theme.themeId || String(theme.theme), className: 'engram-card', 'data-engram-theme-card': theme.themeId || '' }, h('div', { className: 'engram-row', style: { justifyContent: 'space-between', marginBottom: '10px' } }, h('h3', { style: { margin: 0, fontSize: '15px', fontWeight: 600 } }, theme.label || theme.theme || tr('common.unknown')), badge(theme.count + ' ' + tr('stat.nodes'))), ...(Array.isArray(theme.children) ? theme.children : []).map((child) => h('div', { key: child.typeId, style: { marginTop: '10px' } }, h('div', { className: 'engram-muted', style: { marginBottom: '4px' } }, typeGlyph(child.typeId) + ' ' + typeText(child.typeId) + ' · ' + tr('tree.nodeCount', { count: child.count })), h('div', { className: 'engram-stack', style: { gap: '4px' } }, ...(Array.isArray(child.nodes) ? child.nodes : []).map((node) => h('div', { key: node.id, className: 'engram-row', style: { padding: '4px 0' } }, h('span', { className: 'engram-row-main' }, node.title || node.id), badge(node.state)))))))))); }
    function InboxSummary({ data }) { const items = Array.isArray(data.items) ? data.items : []; const counts = {}; for (const item of items) counts[item.typeId] = (counts[item.typeId] || 0) + 1; return h('div', { className: 'engram-grid', style: { marginBottom: '12px' } }, Object.keys(counts).map((typeId) => h('div', { key: typeId, className: 'engram-card engram-row' }, h('span', { style: { fontSize: '20px' } }, typeGlyph(typeId)), h('div', null, h('div', { style: { fontSize: '18px', fontWeight: 600 } }, counts[typeId]), h('div', { className: 'engram-muted' }, typeText(typeId)))))); }
    function TracePanel({ data }) { const runs = Array.isArray(data.runs) ? data.runs : []; const outbox = Array.isArray(data.outbox) ? data.outbox : []; return h('div', { 'data-engram-trace': '' }, h(PanelHeader, { title: tr('workbench.runtime-trace'), description: tr('trace.description') }), h('div', { className: 'engram-stack' }, h('section', null, h('div', { className: 'engram-overline' }, tr('trace.runs')), runs.length === 0 ? h(EmptyState, null, tr('trace.empty')) : h('ol', { className: 'engram-timeline' }, ...runs.map((run) => { const duration = run.startedAt && run.endedAt ? Math.max(0, new Date(run.endedAt).getTime() - new Date(run.startedAt).getTime()) : null; return h('li', { key: run.id, className: 'engram-timeline-item', 'data-engram-run': run.id }, h('span', { className: 'engram-dot' }), h('div', { className: 'engram-row', style: { justifyContent: 'space-between', gap: '8px' } }, h('strong', { style: { fontSize: '13px' } }, String(run.kind || 'run')), badge(String(run.status || tr('common.unknown')), run.status === 'succeeded')), h('div', { className: 'engram-time', style: { marginTop: '2px' } }, formatTime(run.startedAt) + ' → ' + formatTime(run.endedAt) + (duration !== null ? ' · ' + duration + ' ms' : '')), run.error ? h('div', { className: 'engram-muted', style: { marginTop: '4px' } }, tr('trace.error') + ': ' + String(run.error)) : null, h('div', { className: 'engram-chip-row' }, ...Object.entries(run.stats && typeof run.stats === 'object' ? run.stats : {}).filter(([, value]) => typeof value === 'number' || typeof value === 'string').slice(0, 8).map(([key, value]) => badge(key + ': ' + value))), h('div', { className: 'engram-code', style: { marginTop: '4px' } }, run.id)); }))), h('hr', { className: 'engram-divider' }), h('section', null, h('div', { className: 'engram-overline' }, tr('trace.outbox')), outbox.length === 0 ? h('div', { className: 'engram-muted' }, tr('trace.outboxEmpty')) : h('div', { className: 'engram-stack', style: { gap: '4px' } }, ...outbox.slice(0, 12).map((event, index) => h('div', { key: event.id || index, className: 'engram-row', style: { justifyContent: 'space-between', gap: '12px', padding: '5px 0' } }, h('div', null, h('span', { style: { fontSize: '12px' } }, String(event.eventType || 'event')), h('span', { className: 'engram-code', style: { marginLeft: '8px' } }, String(event.subjectId || ''))), h('span', { className: 'engram-time' }, tr('trace.revision', { revision: event.revision }) + ' · ' + formatTime(event.createdAt)))))))); }
    function ControlsPanel({ data, busy, onCommand }) {
      const all = Array.isArray(data.switches) ? data.switches : []; const groups = new Map();
      for (const sw of all) { const owner = sw.owner || 'engram'; if (!groups.has(owner)) groups.set(owner, []); groups.get(owner).push(sw); }
      const count = h('div', { className: 'engram-chip-row', style: { marginTop: 0 } }, badge(tr('controls.on') + ' ' + data.enabled, true), badge(tr('controls.off') + ' ' + data.disabled));
      const sections = [...groups.entries()].map(([owner, list]) => {
        const rows = list.map((sw) => h('div', { key: sw.id, 'data-engram-switch': sw.id, className: 'engram-row', style: { alignItems: 'center', gap: '8px', padding: '6px 0', borderTop: '1px solid ' + THEME.border } },
          h('span', { 'aria-hidden': true, style: { width: '8px', height: '8px', borderRadius: '999px', background: sw.enabled ? THEME.accent : THEME.borderStrong, flex: 'none' } }),
          h('div', { className: 'engram-row-main' }, h('div', { style: { fontSize: '13px', fontWeight: 500 } }, sw.title || sw.id), h('div', { className: 'engram-code' }, sw.id + ' · ' + tr('controls.override', { value: sw.override === null || sw.override === undefined ? tr('common.notAvailable') : String(sw.override) }))),
          badge(sw.enabled ? tr('controls.on') : tr('controls.off'), sw.enabled),
          h('button', { type: 'button', disabled: busy, 'data-engram-command': 'controls.setEnabled:' + sw.id, onClick: () => onCommand('controls.setEnabled', { id: sw.id, enabled: !sw.enabled }) }, sw.enabled ? tr('action.disable') : tr('action.enable')),
          sw.override !== null && sw.override !== undefined ? h('button', { type: 'button', disabled: busy, 'data-engram-command': 'controls.clearOverride:' + sw.id, onClick: () => onCommand('controls.clearOverride', { id: sw.id }) }, tr('controls.clear')) : null));
        return h('section', { key: owner, className: 'engram-card' }, h('div', { className: 'engram-overline' }, owner), h('div', { style: { display: 'grid', gap: '2px' } }, ...rows));
      });
      return h('div', { 'data-engram-controls-view': '' }, h(PanelHeader, { title: tr('workbench.controls'), description: tr('controls.description') }, count), h('div', { className: 'engram-stack' }, ...sections));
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

    function SkillStudioPanel({ data, external, busy, onCommand, reviewer = '', onReviewerChange = () => {}, focusId = null }) {
      const useState = React.useState || ((v) => [v, function () {}]); const useEffect = React.useEffect || function () {};
      const items = Array.isArray(data.items) ? data.items : [];
      const extEntries = external && Array.isArray(external.entries) ? external.entries : [];
      const focusItem = focusId ? items.find((entry) => entry.id === focusId) : null;
      const modeForState = (state) => state === 'draft' ? 'drafts' : state === 'active' ? 'active' : (state === 'deprecated' || state === 'retired') ? 'inactive' : null;
      const initialMode = focusItem && modeForState(focusItem.state) ? modeForState(focusItem.state) : (items.some((item) => item.state === 'draft') ? 'drafts' : 'active');
      const modeState = useState(initialMode); const mode = modeState[0]; const setMode = modeState[1];
      const queryState = useState(''); const query = queryState[0]; const setQuery = queryState[1];
      const chosenState = useState(focusItem ? focusItem.id : null); const chosenId = chosenState[0]; const setChosenId = chosenState[1];
      const detailState = useState({ status: 'idle', id: null, detail: null, error: null, stamp: null }); const detail = detailState[0]; const setDetail = detailState[1];
      const reloadState = useState(0); const reloadTick = reloadState[0]; const setReloadTick = reloadState[1];
      const editorState = useState(null); const editor = editorState[0]; const setEditor = editorState[1];
      const confirmState = useState(null); const confirm = confirmState[0]; const setConfirm = confirmState[1];
      const guardState = useState(null); const pendingGuard = guardState[0]; const setPendingGuard = guardState[1];
      const stamp = data.generatedAt || '';
      const counts = { drafts: items.filter((i) => i.state === 'draft').length, active: items.filter((i) => i.state === 'active').length, inactive: items.filter((i) => i.state === 'deprecated' || i.state === 'retired').length, external: extEntries.length };
      const order = (a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || String(a.id).localeCompare(String(b.id));
      const wanted = (mode === 'external' ? [] : items.filter((i) => mode === 'drafts' ? i.state === 'draft' : mode === 'active' ? i.state === 'active' : (i.state === 'deprecated' || i.state === 'retired'))).slice().sort(mode === 'drafts' ? (a, b) => (Number(b.origin === 'sleep') - Number(a.origin === 'sleep')) || order(a, b) : order);
      const needle = query.trim().toLowerCase();
      const matches = (item) => needle.length === 0 || [item.name, item.description, ...(Array.isArray(item.tags) ? item.tags : [])].some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
      const visible = wanted.filter(matches); const visibleExt = mode === 'external' ? extEntries.filter((entry) => needle.length === 0 || [entry.name, entry.id, entry.alias, entry.displayPath].some((value) => typeof value === 'string' && value.toLowerCase().includes(needle))) : [];
      const selected = mode === 'external' ? null : (visible.find((item) => item.id === chosenId) || visible[0] || null);
      const selectedExt = mode === 'external' ? (visibleExt.find((entry) => entry.id === chosenId) || visibleExt[0] || null) : null;
      const selectedId = selected ? selected.id : null;
      const current = detail.status === 'ready' && detail.id === selectedId && detail.stamp === stamp ? detail.detail : null;
      const bodyError = current && typeof current.bodyError === 'string' && current.bodyError.length > 0 ? current.bodyError : null;
      const bodyText = current && typeof current.body === 'string' ? current.body : null;
      const bodyReady = !!current && !bodyError && bodyText !== null && bodyText.trim().length > 0;
      const trimmedReviewer = String(reviewer || '').trim();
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
      const editorSnapshot = (value) => JSON.stringify([value.name, value.description, value.whenToUse, value.tags, value.body, !!value.disableModelInvocation, !!value.userInvocable]);
      const editorDirty = !!editor && editorSnapshot(editor) !== editor.baseline;
      const clearTransient = () => { setEditor(null); setConfirm(null); setPendingGuard(null); };
      const applyMode = (next) => { setMode(next); setChosenId(null); clearTransient(); };
      const applyRow = (id) => { setChosenId(id); clearTransient(); };
      const guard = (proposal, proceed) => { if (editorDirty) { setPendingGuard(proposal); return; } setPendingGuard(null); proceed(); };
      const chooseMode = (next) => { if (busy || next === mode) return; guard({ kind: 'mode', mode: next }, () => applyMode(next)); };
      const currentRowId = mode === 'external' ? (selectedExt && selectedExt.id) : selectedId;
      const chooseRow = (id) => { if (busy || id === currentRowId) return; guard({ kind: 'row', id }, () => applyRow(id)); };
      const blankEditor = { mode: 'create', name: '', description: '', whenToUse: '', tags: '', body: '', disableModelInvocation: false, userInvocable: true };
      const openCreateNow = () => { setConfirm(null); setPendingGuard(null); setEditor({ ...blankEditor, baseline: editorSnapshot(blankEditor) }); };
      const openReviseNow = () => { if (!current || !selected) return; setConfirm(null); setPendingGuard(null); const fields = { mode: 'revise', nodeId: selected.id, expectedRevision: current.revision, name: current.name || '', description: current.description || '', whenToUse: current.whenToUse || '', tags: (current.tags || []).join(', '), body: current.body || '', disableModelInvocation: current.disableModelInvocation === true, userInvocable: current.userInvocable !== false }; setEditor({ ...fields, baseline: editorSnapshot(fields) }); };
      const openEditor = () => { if (busy) return; guard({ kind: 'new' }, openCreateNow); };
      const openRevise = () => { if (busy || !current || !selected) return; guard({ kind: 'revise' }, openReviseNow); };
      const applyPending = () => { const target = pendingGuard; setPendingGuard(null); if (!target) return; if (target.kind === 'mode') applyMode(target.mode); else if (target.kind === 'row') applyRow(target.id); else if (target.kind === 'new') openCreateNow(); else if (target.kind === 'revise') openReviseNow(); else if (target.kind === 'cancel') setEditor(null); };
      const originLabel = (origin) => tr(origin === 'sleep' ? 'studio.source.sleep' : origin === 'local' ? 'studio.source.local' : 'studio.source.unknown');
      const externalStatusLabel = (status) => ['disabled', 'active', 'ignored', 'shadowed', 'changed', 'invalid'].includes(status) ? tr('studio.external.status.' + status) : String(status || tr('common.unknown'));
      const stateLabel = (state) => tr('studio.state.' + state);
      const statePill = (state) => h('span', { className: 'ew-pill ' + (state === 'draft' ? 'ew-pill-accent' : state === 'active' ? 'ew-pill-strong' : 'ew-pill-quiet') }, stateLabel(state));
      const afterCommand = (ok) => { if (ok) { setConfirm(null); } return ok; };
      const followNode = (nodeId, result, fallbackState) => { const nextState = result && typeof result === 'object' && typeof result.state === 'string' ? result.state : fallbackState; const nextMode = modeForState(nextState); if (nextMode) setMode(nextMode); if (nodeId) setChosenId(nodeId); };
      const runVerb = async (verb) => {
        if (!selected || !current || busy || !bodyReady) return false;
        if (verb === 'revise') { openRevise(); return false; }
        if (verb === 'deprecate' || verb === 'retire') { setConfirm(verb); return false; }
        if (verb === 'activate') { const result = await onCommand('skill.activate', { nodeId: selected.id, expectedRevision: current.revision, reviewer: trimmedReviewer }); if (result) followNode(selected.id, result, 'active'); return afterCommand(result); }
        if (verb === 'restore') { const result = await onCommand('skill.restore', { nodeId: selected.id, expectedRevision: current.revision }); if (result) followNode(selected.id, result, 'draft'); return afterCommand(result); }
        return false;
      };
      const externalActions = (entry) => { const status = entry.status; const list = []; if (status === 'ignored') list.push(['external.restore']); else if (status !== 'invalid') { list.push(['external.ignore']); list.push(status === 'disabled' ? ['external.enable', 'action.enable'] : ['external.disable', 'action.disable']); if (status === 'active') list.push(['external.fork']); if (status === 'shadowed') list.push(['external.prefer']); if (status === 'changed') list.push(['external.acceptChanges', 'external.accept']); } return list; };
      const runExternal = async (action, id) => { if (busy) return; await onCommand(action, action === 'external.acceptChanges' ? {} : { id }); };
      const pendingGuardUI = pendingGuard ? h('div', { className: 'ew-notice ew-guard', 'data-engram-skill-discard-confirm': pendingGuard.kind, style: { margin: '0 0 12px' } },
        tr('studio.discard.prompt'), ' ',
        h('button', { type: 'button', className: 'ew-btn', 'data-engram-skill-discard-yes': '', disabled: busy, onClick: applyPending }, tr('studio.discard.confirm')), ' ',
        h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-skill-discard-no': '', onClick: () => setPendingGuard(null) }, tr('studio.discard.cancel'))) : null;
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
          }
        };
        return h('section', { className: 'ew-editor', 'data-engram-skill-editor': editor.mode, 'data-engram-skill-editor-dirty': editorDirty ? 'true' : 'false' },
          pendingGuardUI,
          h('h3', { className: 'ew-editor-title' }, tr(creating ? 'studio.editor.new' : 'studio.editor.revise')),
          h('p', { className: 'ew-editor-hint' }, tr(creating ? 'studio.editor.hint.new' : 'studio.editor.hint.revise')),
          h('div', { className: 'ew-form-grid' },
            editorField('name', false, false), editorField('description', false, false), editorField('whenToUse', false, true), editorField('tags', false, false),
            h('label', { className: 'ew-field', key: 'flags' }, h('span', null, tr('studio.detail.metadata')), h('span', { style: { display: 'flex', gap: '14px', flexWrap: 'wrap', fontSize: '12px', color: 'var(--dsw-alias-label-primary)' } }, h('span', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } }, h('input', { type: 'checkbox', checked: !!editor.disableModelInvocation, 'data-engram-skill-editor-field': 'disableModelInvocation', onChange: (event) => setEditor({ ...editor, disableModelInvocation: !!(event && event.target && event.target.checked) }) }), tr('studio.field.model')), h('span', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } }, h('input', { type: 'checkbox', checked: !!editor.userInvocable, 'data-engram-skill-editor-field': 'userInvocable', onChange: (event) => setEditor({ ...editor, userInvocable: !!(event && event.target && event.target.checked) }) }), tr('studio.field.user')))),
            editorField('body', true, true)),
          h('div', { className: 'ew-form-actions' },
            h('button', { type: 'button', className: 'ew-btn ew-btn-primary', disabled: busy || !valid, 'data-engram-skill-editor-submit': editor.mode, onClick: submit }, tr(creating ? 'studio.create' : 'studio.save.revision')),
            creating ? h('button', { type: 'button', className: 'ew-btn', disabled: busy, 'data-engram-skill-template': '', onClick: () => setEditor({ ...editor, name: 'My workflow', description: 'A reusable workflow captured as an Engram skill.', whenToUse: 'When this workflow applies.', tags: 'engram, workflow', body: '## Purpose\nDescribe the outcome.\n\n## Steps\n1. First step.\n2. Second step.' }) }, tr('studio.template')) : null,
            h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, 'data-engram-skill-editor-cancel': '', onClick: () => { if (busy) return; if (editorDirty) { setPendingGuard({ kind: 'cancel' }); return; } setEditor(null); } }, tr('studio.cancel'))));
      })() : null;
      const documentUI = (() => {
        if (mode === 'external') {
          if (!selectedExt) return h('div', { className: 'ew-review' }, h('div', { className: 'ew-review-head' }, h('div', null, h('span', { className: 'ew-micro' }, tr('skills.eyebrow')), h('h3', { className: 'ew-review-title' }, tr('studio.filter.external')))), h('div', { className: 'ew-review-body' }, h('div', { className: 'ew-notice' }, tr('studio.empty.external'))));
          const acts = externalActions(selectedExt); return h('article', { className: 'ew-review', 'data-engram-external-detail': selectedExt.id, 'data-engram-external-status': selectedExt.status },
            h('header', { className: 'ew-review-head' }, h('div', { style: { minWidth: 0 } }, h('span', { className: 'ew-micro' }, tr('studio.filter.external')), h('h3', { className: 'ew-review-title' }, selectedExt.name || selectedExt.displayPath || selectedExt.id), h('p', { className: 'ew-review-sub' }, selectedExt.displayPath || selectedExt.alias || selectedExt.id)), h('span', { className: 'ew-pill ew-pill-quiet' }, externalStatusLabel(selectedExt.status))),
            h('div', { className: 'ew-review-body' }, h('div', { className: 'ew-notice' }, tr('studio.external.lead')), h('div', { className: 'ew-meta-grid' }, h('div', null, h('span', { className: 'ew-micro' }, tr('studio.field.name')), h('div', { className: 'ew-meta-value' }, selectedExt.name || '—')), h('div', null, h('span', { className: 'ew-micro' }, tr('studio.external.alias')), h('div', { className: 'ew-meta-value' }, selectedExt.alias || '—')), h('div', null, h('span', { className: 'ew-micro' }, tr('studio.external.status')), h('div', { className: 'ew-meta-value' }, externalStatusLabel(selectedExt.status))))),
            h('div', { className: 'ew-actionbar' }, ...acts.map(([action, labelKey]) => h('button', { key: action, type: 'button', className: 'ew-btn', disabled: busy, 'data-engram-command': action, 'data-engram-external-id': selectedExt.id, onClick: () => runExternal(action, selectedExt.id) }, tr(labelKey || action))), acts.length === 0 ? h('span', { className: 'ew-action-note' }, tr('studio.external.noActions')) : null));
        }
        if (!selected) return h('div', { className: 'ew-review' }, h('div', { className: 'ew-review-body' }, h('div', { className: 'ew-notice' }, tr('studio.detail.choose'))));
        if (detail.status === 'loading' || (detail.status === 'ready' && !current)) return h('div', { className: 'ew-review', 'data-engram-skill-detail-status': 'loading' }, h('div', { className: 'ew-review-head' }, h('div', { style: { flex: 1 } }, h('span', { className: 'ew-micro' }, tr('studio.detail.loading')), h('div', { className: 'ew-skel', style: { width: '42%' } }), h('div', { className: 'ew-skel', style: { width: '78%' } }))));
        if (detail.status === 'error') return h('div', { className: 'ew-review' }, h('div', { className: 'ew-review-body' }, h('div', { className: 'ew-notice' }, tr('studio.detail.error', { error: String(detail.error || '') }), ' ', h('button', { type: 'button', className: 'ew-btn', onClick: () => setReloadTick(reloadTick + 1) }, tr('studio.retry')))));
        if (!current) return h('div', { className: 'ew-review' }, h('div', { className: 'ew-review-body' }, h('div', { className: 'ew-notice' }, tr('studio.detail.choose'))));
        const origin = current.provenance || {}; const originKind = origin.origin === 'sleep' ? 'sleep' : origin.origin === 'local' ? 'local' : 'unknown'; const originIsSleep = originKind === 'sleep'; const originIsUnknown = originKind === 'unknown'; const flags = (v) => v === true ? tr('studio.flag.yes') : v === false ? tr('studio.flag.no') : tr('studio.flag.unset'); const rev = current.revision; const tags = Array.isArray(current.tags) ? current.tags : []; const fileList = Array.isArray(current.files) ? current.files : []; const historyAsc = Array.isArray(current.history) ? current.history : [];
        const actions = Array.isArray(current.actions) ? current.actions : [];
        const buttonLabel = { activate: 'studio.action.activate', revise: 'studio.action.revise', deprecate: 'studio.action.deprecate', retire: 'studio.action.retire', restore: 'studio.action.restore' };
        const originFirstSummary = originIsSleep ? tr('studio.origin.summary.sleep', { source: origin.sourceId || '—', batch: origin.batchId || '—' }) : originIsUnknown ? tr('studio.origin.summary.unknown') : tr('studio.origin.summary.local');
        let baseHash = null; for (const entry of historyAsc) if (entry && entry.revHash) { baseHash = entry.revHash; break; }
        let latestEdit = null; if (baseHash) for (let hi = historyAsc.length - 1; hi >= 0; hi -= 1) if (historyAsc[hi] && historyAsc[hi].revHash && historyAsc[hi].revHash !== baseHash) { latestEdit = historyAsc[hi]; break; }
        const latestSummary = latestEdit ? tr('studio.origin.latest', { revision: latestEdit.revision, time: formatTime(latestEdit.createdAt) }) : tr('studio.origin.latest.none');
        const bodyNotice = bodyReady ? h('div', { className: 'ew-doc', 'data-engram-skill-doc': '' }, renderSkillDocument(bodyText)) : h('div', { className: 'ew-notice ew-doc-error', style: { margin: '4px 0 16px' }, 'data-engram-skill-body-error': bodyError || 'SKILL_BODY_EMPTY' }, tr('studio.error.emptyBody') + (bodyError ? ' (' + bodyError + ')' : ''), ' ', h('button', { type: 'button', className: 'ew-btn', 'data-engram-skill-body-retry': '', onClick: () => { setDetail({ status: 'loading', id: selectedId, detail: null, error: null, stamp }); setReloadTick(reloadTick + 1); } }, tr('studio.retry')));
        return h('article', { className: 'ew-review', 'data-engram-skill-detail': selected.id, 'data-engram-skill-detail-status': 'ready' },
          h('header', { className: 'ew-review-head' }, h('div', { style: { minWidth: 0 } }, h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' } }, h('span', { className: 'ew-pill ' + (originIsSleep ? 'ew-pill-accent' : 'ew-pill-quiet') }, originLabel(origin.origin)), statePill(current.state), h('span', { className: 'ew-pill ew-pill-quiet' }, '# ' + rev)), h('h3', { className: 'ew-review-title' }, current.name || selected.id), h('p', { className: 'ew-review-sub' }, current.description || '—'), h('p', { className: 'ew-origin-summary', 'data-engram-skill-origin-summary': '' }, originFirstSummary + ' · ' + latestSummary)), h('span', { style: { color: 'var(--dsw-alias-label-caption)', fontSize: '12px', whiteSpace: 'nowrap', paddingTop: '3px' } }, tr('studio.detail.updated', { time: formatTime(current.updatedAt) }))),
          h('div', { className: 'ew-review-body' },
            current.whenToUse ? h('div', { className: 'ew-when' }, h('span', { className: 'ew-micro' }, tr('studio.detail.when')), h('p', null, current.whenToUse)) : null,
            bodyNotice,
            h('div', { className: 'ew-meta-grid' },
              h('div', null, h('span', { className: 'ew-micro' }, tr('studio.detail.metadata')), h('div', { className: 'ew-meta-value' }, tr('studio.detail.revision', { revision: rev }) + (current.revHash ? ' · ' + String(current.revHash).slice(0, 8) : ''))),
              h('div', null, h('span', { className: 'ew-micro' }, tr('studio.flag.model')), h('div', { className: 'ew-meta-value' }, flags(current.disableModelInvocation))),
              h('div', null, h('span', { className: 'ew-micro' }, tr('studio.flag.user')), h('div', { className: 'ew-meta-value' }, flags(current.userInvocable))),
              h('div', null, h('span', { className: 'ew-micro' }, tr('studio.detail.files')), h('div', { className: 'ew-meta-value' }, fileList.length ? fileList.map((f) => f.path).join(' · ') : tr('studio.files.empty')))),
            tags.length ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', margin: '14px 24px 0' } }, ...tags.map((tag) => h('span', { key: 't:' + tag, className: 'ew-pill ew-pill-quiet' }, '#' + tag))) : null)
          , h('section', { className: 'ew-block', 'data-engram-skill-source': '' }, h('span', { className: 'ew-micro' }, tr('studio.detail.source')), h('div', { className: 'ew-meta-value' }, originIsSleep ? tr('studio.origin.sleep', { source: origin.sourceId || '—', batch: origin.batchId || '—', time: formatTime(origin.createdAt) }) : originIsUnknown ? tr('studio.origin.unknown') : tr('studio.origin.local'))),
          h('section', { className: 'ew-block', 'data-engram-skill-history': '' }, h('span', { className: 'ew-micro' }, tr('studio.detail.history')), !current.history || current.history.length === 0 ? h('div', { className: 'ew-meta-value' }, tr('studio.timeline.empty')) : h('ul', { className: 'ew-timeline' }, ...current.history.slice().reverse().map((entry) => h('li', { key: 'rev:' + entry.revision }, h('time', null, formatTime(entry.createdAt)), h('div', null, h('span', { className: 'ew-strong' }, '#' + entry.revision + ' · ' + stateLabel(entry.state)), (entry.actor ? ' · ' + entry.actor : '') + (entry.reason ? ' · ' + entry.reason : '')))))),
          h('section', { className: 'ew-block', 'data-engram-skill-reviews': '' }, h('span', { className: 'ew-micro' }, tr('studio.detail.reviews')), !current.reviews || current.reviews.length === 0 ? h('div', { className: 'ew-meta-value' }, tr('studio.reviews.empty')) : h('ul', { className: 'ew-timeline' }, ...current.reviews.slice().reverse().map((review) => h('li', { key: 'review:' + review.id }, h('time', null, formatTime(review.createdAt)), h('div', null, h('span', { className: 'ew-strong' }, tr('studio.reviewedBy', { decision: review.decision, reviewer: review.reviewer || '—' })), review.note ? ' · ' + review.note : ''))))),
          confirm ? h('div', { className: 'ew-notice ew-confirmer', 'data-engram-skill-confirm': confirm }, tr(confirm === 'retire' ? 'studio.confirm.retire' : 'studio.confirm.deprecate'), ' ', h('button', { type: 'button', className: 'ew-btn', disabled: busy || !bodyReady, 'data-engram-skill-confirm-yes': confirm, onClick: async () => { const result = await onCommand('skill.' + confirm, { nodeId: selected.id, expectedRevision: rev }); if (result) followNode(selected.id, result, confirm === 'deprecate' ? 'deprecated' : 'retired'); afterCommand(result); } }, tr('studio.confirm')), ' ', h('button', { type: 'button', className: 'ew-btn ew-btn-quiet', disabled: busy, onClick: () => setConfirm(null) }, tr('studio.cancel'))) : null,
          h('div', { className: 'ew-actionbar' },
            actions.includes('activate') ? h('label', { className: 'ew-reviewer' }, tr('reviewer.scope'), h('input', { type: 'text', value: reviewer, 'data-engram-reviewer': '', placeholder: tr('reviewer.placeholder'), 'aria-label': tr('reviewer.scope'), onChange: (event) => onReviewerChange(event && event.target ? event.target.value : '') })) : null,
            h('span', { className: 'ew-action-note' }, !bodyReady ? tr('studio.body.blocked') : actions.includes('activate') ? tr(trimmedReviewer.length === 0 ? 'studio.reviewer.hint' : 'studio.draft.note') : tr('studio.detail.updated', { time: formatTime(current.updatedAt) })),
            ...actions.map((verb) => h('button', { key: verb, type: 'button', className: 'ew-btn ' + (verb === 'activate' ? 'ew-btn-primary' : verb === 'retire' || verb === 'deprecate' ? 'ew-btn-danger' : ''), disabled: busy || !bodyReady || (verb === 'activate' && trimmedReviewer.length === 0), 'data-engram-command': 'skill.' + verb, 'data-engram-node': selected.id, 'data-engram-skill-action': verb, onClick: () => runVerb(verb) }, tr(buttonLabel[verb] || verb)))));
      })();
      const listUI = mode === 'external' ? (visibleExt.length ? visibleExt.map((entry) => h('button', { key: entry.id, type: 'button', className: 'ew-row', disabled: busy, 'data-engram-external-item': entry.id, 'data-engram-external-status': entry.status, 'aria-pressed': selectedExt && selectedExt.id === entry.id ? 'true' : 'false', onClick: () => chooseRow(entry.id) }, h('span', { className: 'ew-row-title' }, entry.name || entry.displayPath || entry.id), h('span', { className: 'ew-row-desc' }, entry.displayPath || entry.alias || entry.id), h('span', { className: 'ew-row-meta' }, h('span', { className: 'ew-pill ew-pill-quiet' }, externalStatusLabel(entry.status)), entry.alias ? h('span', null, entry.alias) : null))) : h('div', { className: 'ew-list-empty' }, tr('studio.empty.external'))) : visible.length ? visible.map((item) => h('button', { key: item.id, type: 'button', className: 'ew-row', disabled: busy, 'data-engram-skill-row': item.id, 'aria-pressed': selected && selected.id === item.id ? 'true' : 'false', onClick: () => chooseRow(item.id) }, h('span', { className: 'ew-row-title' }, item.name || item.id), h('span', { className: 'ew-row-desc' }, item.description || '—'), h('span', { className: 'ew-row-meta' }, h('span', { className: 'ew-pill ' + (item.origin === 'sleep' ? 'ew-pill-accent' : 'ew-pill-quiet') }, originLabel(item.origin)), statePill(item.state), h('span', null, formatTime(item.updatedAt))))) : h('div', { className: 'ew-list-empty' }, tr('studio.empty.' + mode));
      const tabDefs = ['drafts', 'active', 'inactive', 'external'];
      return h('div', { className: 'ew-studio', 'data-engram-skill-studio': '1' },
        h('header', { className: 'ew-head' }, h('div', null, h('p', { className: 'ew-eyebrow' }, tr('skills.eyebrow')), h('h2', { className: 'ew-title' }, tr('workbench.skill-manager')), h('p', { className: 'ew-lead' }, tr('skills.description'))), h('button', { type: 'button', className: 'ew-btn ew-btn-primary', 'data-engram-skill-new': '', disabled: busy, onClick: openEditor }, tr('studio.new'))),
        editorUI,
        h('div', { className: 'ew-segments', role: 'tablist', 'aria-label': tr('workbench.skill-manager') }, ...tabDefs.map((key) => h('button', { key: key, type: 'button', role: 'tab', className: 'ew-segment', disabled: busy, 'aria-selected': mode === key ? 'true' : 'false', 'data-engram-skill-filter': key, onClick: () => chooseMode(key) }, tr('studio.filter.' + key), h('span', { className: 'ew-count' }, String(counts[key]))))),
        h('div', { className: 'ew-tools' }, h('input', { type: 'search', className: 'ew-search', 'data-engram-skill-search': '', value: query, placeholder: tr('studio.search.placeholder'), 'aria-label': tr('studio.search'), onChange: (event) => setQuery(event && event.target ? event.target.value : '') }), h('span', { style: { color: 'var(--dsw-alias-label-caption)', fontSize: '12px' } }, needle.length > 0 && (mode === 'external' ? visibleExt.length : visible.length) === 0 ? tr('studio.search.empty') : '')),
        h('div', { className: 'ew-split' }, h('div', { className: 'ew-list', 'data-engram-skill-list': mode }, h('div', { className: 'ew-list-head' }, h('span', null, tr('studio.filter.' + mode))), listUI), documentUI));
    }

    function EngramPage() {
      if (localeRuntime && typeof React.useSyncExternalStore === 'function') React.useSyncExternalStore((notify) => localeRuntime.subscribe(notify), () => localeRuntime.getSnapshot().revision);
      const useState = React.useState || ((v) => [v, function () {}]);
      const useEffect = React.useEffect || function () {};
      const state = useState('inbox');
      const active = state[0]; const setActive = state[1];
      const viewState = useState({ status: 'loading', view: null, error: null });
      const payload = viewState[0]; const setPayload = viewState[1];
      const command = useState({ status: 'idle', message: '' });
      const commandState = command[0]; const setCommand = command[1];
      const reviewerState = useState('');
      const reviewer = reviewerState[0]; const setReviewer = reviewerState[1];
      const expEditState = useState(null);
      const expEdit = expEditState[0]; const setExpEdit = expEditState[1];
      const sourceDraftState = useState({ kind: 'conversation', uri: '', title: '' });
      const sourceDraft = sourceDraftState[0]; const setSourceDraft = sourceDraftState[1];
      const refreshState = useState(0); const refreshKey = refreshState[0]; const setRefreshKey = refreshState[1];
      const skillFocusState = useState(null); const skillFocus = skillFocusState[0]; const setSkillFocus = skillFocusState[1];
      const selectWorkbench = (id) => { setSkillFocus(null); setActive(id); };
      useEffect(() => {
        let cancelled = false;
        setPayload({ status: 'loading', view: null, error: null });
        fetch('engram-api/view?name=' + encodeURIComponent(active), { credentials: 'same-origin', headers: { accept: 'application/json' } })
          .then(async (response) => {
            const body = await response.json().catch(() => null);
            if (!response.ok || !body || body.ok !== true) throw new Error((body && body.error) || ('HTTP ' + response.status));
            return body.view;
          })
          .then((view) => { if (!cancelled) setPayload({ status: 'ready', view, error: null }); })
          .catch((error) => { if (!cancelled) setPayload({ status: 'error', view: null, error: String(error && error.message || error) }); });
        return () => { cancelled = true; };
      }, [active, refreshKey]);
      async function runCommand(action, input) {
        setCommand({ status: 'running', message: tr('command.running', { action }) });
        try {
          const response = await fetch('engram-api/command', { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ action, input }) });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result || result.ok !== true) throw new Error((result && result.error) || ('HTTP ' + response.status));
          const fresh = await fetch('engram-api/view?name=' + encodeURIComponent(active), { credentials: 'same-origin', headers: { accept: 'application/json' } });
          const freshBody = await fresh.json().catch(() => null);
          if (fresh.ok && freshBody && freshBody.ok === true) setPayload({ status: 'ready', view: freshBody.view, error: null });
          setCommand({ status: 'ok', message: tr('command.accepted', { action }) });
          return result.result === undefined || result.result === null ? true : result.result;
        } catch (error) { setCommand({ status: 'error', message: tr('command.failed', { error: String(error && error.message || error) }) }); return false; }
      }
      const body = payload.status === 'loading' ? tr('view.loading')
        : payload.status === 'error' ? tr('view.loadFailed', { error: payload.error })
          : JSON.stringify(payload.view, null, 2);
      const switches = active === 'controls' && payload.status === 'ready' && payload.view && payload.view.data && Array.isArray(payload.view.data.switches) ? payload.view.data.switches : null;
      const controls = switches ? h('div', { 'data-engram-controls': '', style: { marginBottom: '12px', maxHeight: '220px', overflow: 'auto' } },
        ...switches.map((sw) => h('div', { key: sw.id, 'data-engram-switch': sw.id, style: { display: 'flex', alignItems: 'center', gap: '8px', padding: '2px 0' } },
          h('span', { style: { minWidth: '240px', fontSize: '12px' } }, sw.id + ' = ' + String(sw.enabled)),
          h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'controls.setEnabled:' + sw.id, onClick: () => runCommand('controls.setEnabled', { id: sw.id, enabled: !sw.enabled }) }, sw.enabled ? tr('action.disable') : tr('action.enable')),
          sw.override !== null && sw.override !== undefined ? h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'controls.clearOverride:' + sw.id, onClick: () => runCommand('controls.clearOverride', { id: sw.id }) }, tr('action.clearOverride')) : null))) : null;
      const itemData = active === 'inbox' && payload.status === 'ready' && payload.view && payload.view.data && Array.isArray(payload.view.data.items) ? payload.view.data.items : null;
      const actionUI = itemData ? h('div', { 'data-engram-action-items': '', style: { marginBottom: '12px' } },
        h('label', { style: { display: 'block', fontSize: '12px', marginBottom: '6px' } }, tr('reviewer.scope') + ' ', h('input', { type: 'text', value: reviewer, 'data-engram-reviewer': '', placeholder: tr('reviewer.placeholder'), onChange: (event) => setReviewer(event && event.target ? event.target.value : ''), style: { color: THEME.text, background: THEME.raised, border: '1px solid ' + THEME.border, borderRadius: '4px', padding: '2px 6px' } })),
        ...itemData.map((item) => {
          if (item.typeId === 'skill.entry') {
            return h('div', { key: item.id, 'data-engram-item': item.id, 'data-engram-skill-review-hint': item.id, style: { padding: '6px 0', borderTop: '1px solid ' + THEME.border } },
              h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, (item.title || item.name || item.id) + ' · ' + item.state),
              h('div', { style: { fontSize: '12px', color: THEME.muted, marginBottom: '4px' } }, tr('inbox.skill.reviewHint')),
              h('button', { type: 'button', 'data-engram-goto-skill-review': item.id, onClick: () => { setSkillFocus(item.id); setActive('skill-manager'); } }, tr('inbox.skill.reviewAction')));
          }
          const prefix = item.typeId === 'memory.fact' ? 'memory' : item.typeId === 'experience.lesson' ? 'experience' : null;
          if (!prefix) return null;
          return h('div', { key: item.id, 'data-engram-item': item.id, style: { padding: '4px 0', borderTop: '1px solid ' + THEME.border } },
            h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, (item.title || item.name || item.id) + ' · ' + item.state),
            ...(Array.isArray(item.actions) ? item.actions : []).map((verb) => {
              const action = prefix + '.' + verb; const needsReviewer = action === 'memory.promote' || action === 'memory.reject';
              return h('button', { key: verb, type: 'button', disabled: commandState.status === 'running' || (needsReviewer && reviewer.trim().length === 0), 'data-engram-command': action, 'data-engram-node': item.id, title: needsReviewer && reviewer.trim().length === 0 ? tr('reviewer.required') : undefined, onClick: () => runCommand(action, { nodeId: item.id, expectedRevision: item.revision, ...(needsReviewer ? { reviewer: reviewer.trim() } : {}) }), style: { marginRight: '6px' } }, tr('verb.' + verb));
            }));
        })) : null;

      const expFieldStyle = { display: 'block', width: '100%', boxSizing: 'border-box', color: THEME.text, background: THEME.raised, border: '1px solid ' + THEME.border, borderRadius: '4px', padding: '4px 6px', marginBottom: '4px' };
      const expButtonStyle = { marginRight: '6px', marginTop: '4px' };
      const expDirectory = active === 'inbox' && payload.status === 'ready' && payload.view && payload.view.data && payload.view.data.experience && Array.isArray(payload.view.data.experience.items) ? payload.view.data.experience : null;
      const expSources = expDirectory && Array.isArray(expDirectory.sources) ? expDirectory.sources : [];
      const optionsFor = (values, prefix) => values.map((value) => h('option', { key: value, value }, tr(prefix + value)));
      const experienceUI = expDirectory ? h('section', { 'data-engram-experience-manager': '', style: { marginBottom: '12px', padding: '8px', border: '1px solid ' + THEME.border, borderRadius: '6px' } },
        h('div', { style: { fontSize: '12px', fontWeight: 600, marginBottom: '4px' } }, tr('experience.title')),
        expDirectory.items.length ? h('div', { 'data-engram-experience-items': '' },
          ...expDirectory.items.map((item) => {
            const targetId = item.id; const targetTitle = item.title || targetId; const mode = expEdit && expEdit.nodeId === targetId ? expEdit.mode : null;
            const editor = mode ? (() => {
              if (mode === 'evidence') return h('div', { key: 'experience-editor:' + targetId, 'data-engram-experience-form': 'evidence', style: { marginTop: '4px', padding: '6px', border: '1px dashed ' + THEME.border, borderRadius: '4px' } },
                h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, tr('experience.evidence.title', { title: targetTitle })),
                h('label', { style: { display: 'block', fontSize: '12px' } }, tr('experience.evidence.source') + ' ',
                  h('select', { value: expEdit.sourceId, 'data-engram-experience-field': 'sourceId', disabled: expSources.length === 0, onChange: (event) => setExpEdit({ ...expEdit, sourceId: event && event.target ? event.target.value : '' }), style: expFieldStyle },
                    ...expSources.map((source) => h('option', { key: source.id, value: source.id }, source.title || source.uri || source.id)))),
                expSources.length === 0 ? h('div', { 'data-engram-experience-no-sources': '', style: { fontSize: '12px', marginBottom: '4px' } }, tr('experience.evidence.noSources')) : null,
                h('label', { style: { display: 'block', fontSize: '12px' } }, tr('experience.evidence.stance') + ' ',
                  h('select', { value: expEdit.stance, 'data-engram-experience-field': 'stance', onChange: (event) => setExpEdit({ ...expEdit, stance: event && event.target ? event.target.value : 'supports' }), style: expFieldStyle }, ...optionsFor(['supports', 'contradicts', 'context'], 'stance.'))),
                ...['excerpt', 'independenceKey', 'actor'].map((key) => h(key === 'excerpt' ? 'textarea' : 'input', { key, type: key === 'excerpt' ? undefined : 'text', value: expEdit[key], 'data-engram-experience-field': key, placeholder: tr('experience.evidence.' + (key === 'independenceKey' ? 'independence' : key)), 'aria-label': tr('experience.evidence.' + (key === 'independenceKey' ? 'independence' : key)), onChange: (event) => setExpEdit({ ...expEdit, [key]: event && event.target ? event.target.value : '' }), style: expFieldStyle })),
                h('button', { type: 'button', disabled: commandState.status === 'running' || !expEdit.sourceId, 'data-engram-command': 'experience.attachEvidence', 'data-engram-node': targetId, onClick: async () => { const input = { nodeId: targetId, sourceId: expEdit.sourceId, stance: expEdit.stance }; if (expEdit.excerpt.trim()) input.excerpt = expEdit.excerpt.trim(); if (expEdit.independenceKey.trim()) input.independenceKey = expEdit.independenceKey.trim(); if (expEdit.actor.trim()) input.actor = expEdit.actor.trim(); const ok = await runCommand('experience.attachEvidence', input); if (ok) setExpEdit(null); }, style: expButtonStyle }, tr('experience.evidence.save')),
                h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'experience.attachEvidence.cancel', onClick: () => setExpEdit(null), style: expButtonStyle }, tr('experience.cancel')));
              return h('div', { key: 'experience-editor:' + targetId, 'data-engram-experience-form': 'outcome', style: { marginTop: '4px', padding: '6px', border: '1px dashed ' + THEME.border, borderRadius: '4px' } },
                h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, tr('experience.outcome.title', { title: targetTitle })),
                h('label', { style: { display: 'block', fontSize: '12px' } }, tr('experience.outcome.label') + ' ',
                  h('select', { value: expEdit.outcome, 'data-engram-experience-field': 'outcome', onChange: (event) => setExpEdit({ ...expEdit, outcome: event && event.target ? event.target.value : 'helped' }), style: expFieldStyle }, ...optionsFor(['helped', 'hurt', 'neutral'], 'outcome.'))),
                ...['note', 'actor'].map((key) => h(key === 'note' ? 'textarea' : 'input', { key, type: key === 'note' ? undefined : 'text', value: expEdit[key], 'data-engram-experience-field': key, placeholder: tr('experience.outcome.' + key), 'aria-label': tr('experience.outcome.' + key), onChange: (event) => setExpEdit({ ...expEdit, [key]: event && event.target ? event.target.value : '' }), style: expFieldStyle })),
                h('button', { type: 'button', disabled: commandState.status === 'running' || !expEdit.outcome, 'data-engram-command': 'experience.recordOutcome', 'data-engram-node': targetId, onClick: async () => { const input = { nodeId: targetId, outcome: expEdit.outcome }; if (expEdit.note.trim()) input.note = expEdit.note.trim(); if (expEdit.actor.trim()) input.actor = expEdit.actor.trim(); const ok = await runCommand('experience.recordOutcome', input); if (ok) setExpEdit(null); }, style: expButtonStyle }, tr('experience.outcome.save')),
                h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'experience.recordOutcome.cancel', onClick: () => setExpEdit(null), style: expButtonStyle }, tr('experience.cancel')));
            })() : null;
            return h('div', { key: 'experience:' + targetId, 'data-engram-experience-item': targetId, style: { padding: '4px 0', borderTop: '1px solid ' + THEME.border } },
              h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, targetTitle + ' · ' + item.state + (item.lastOutcome ? ' · ' + tr('outcome.' + item.lastOutcome) : '')),
              h('div', { 'data-engram-experience-counts': targetId, style: { fontSize: '12px', marginBottom: '4px' } }, tr('experience.counts', { evidence: item.evidenceCount, feedback: item.feedbackCount })),
              h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-experience-action': 'evidence', 'data-engram-node': targetId, onClick: () => setExpEdit({ mode: 'evidence', nodeId: targetId, sourceId: expSources[0] ? expSources[0].id : '', stance: 'supports', excerpt: '', independenceKey: '', actor: '' }), style: expButtonStyle }, tr('experience.addEvidence')),
              h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-experience-action': 'outcome', 'data-engram-node': targetId, onClick: () => setExpEdit({ mode: 'outcome', nodeId: targetId, outcome: 'helped', note: '', actor: '' }), style: expButtonStyle }, tr('experience.addOutcome')),
              editor);
          })) : h('div', { 'data-engram-experience-empty': '', style: { fontSize: '12px', marginBottom: '4px' } }, tr('experience.empty')),
        h('div', { 'data-engram-experience-source-form': '', style: { marginTop: '8px', padding: '6px', border: '1px solid ' + THEME.border, borderRadius: '4px' } },
          h('div', { style: { fontSize: '12px', fontWeight: 600, marginBottom: '4px' } }, tr('experience.source.title')),
          ...['kind', 'uri', 'title'].map((key) => h('input', { key, type: 'text', value: sourceDraft[key], 'data-engram-experience-source-field': key, placeholder: tr(key === 'title' ? 'experience.source.label' : 'experience.source.' + key), 'aria-label': tr(key === 'title' ? 'experience.source.label' : 'experience.source.' + key), onChange: (event) => setSourceDraft({ ...sourceDraft, [key]: event && event.target ? event.target.value : '' }), style: expFieldStyle })),
          h('button', { type: 'button', disabled: commandState.status === 'running' || !sourceDraft.kind.trim(), 'data-engram-command': 'experience.addSource', onClick: async () => { const input = { kind: sourceDraft.kind.trim() }; if (sourceDraft.uri.trim()) input.uri = sourceDraft.uri.trim(); if (sourceDraft.title.trim()) input.title = sourceDraft.title.trim(); const ok = await runCommand('experience.addSource', input); if (ok) setSourceDraft({ kind: 'conversation', uri: '', title: '' }); }, style: expButtonStyle }, tr('experience.source.save')))) : null;
      const view = payload.status === 'ready' && payload.view ? payload.view : null;
      const workbenchData = view && view.enabled !== false && view.data ? view.data : null;
      const starSwitchMap = {}; if (view && Array.isArray(view.starSwitches)) for (const sw of view.starSwitches) starSwitchMap[sw.id] = sw.enabled;
      const busy = commandState.status === 'running'; let workbench = null;
      if (payload.status === 'loading') workbench = h(EmptyState, null, tr('view.loading'));
      else if (payload.status === 'error') workbench = h(EmptyState, null, h('div', null, tr('view.loadFailed', { error: String(payload.error) })), h('button', { type: 'button', style: { marginTop: '10px' }, onClick: () => setRefreshKey(refreshKey + 1) }, tr('ui.retry')));
      else if (view && view.enabled === false) workbench = h(EmptyState, null, tr('view.disabled'));
      else if (active === 'star-map') workbench = h(StarMapPanel, { data: workbenchData || {}, switchMap: starSwitchMap, busy, onToggle: (id, enabled) => runCommand('controls.setEnabled', { id, enabled }) });
      else if (active === 'knowledge-tree') workbench = h(KnowledgeTreePanel, { data: workbenchData || {} });
      else if (active === 'inbox') workbench = h('div', null, h(PanelHeader, { title: tr('workbench.inbox'), description: tr('inbox.description') }), h(InboxSummary, { data: workbenchData || {} }), (workbenchData && Array.isArray(workbenchData.items) && workbenchData.items.length > 0) ? actionUI : h('div', { className: 'engram-muted', style: { marginBottom: '12px' } }, tr('inbox.empty')), experienceUI);
      else if (active === 'skill-manager') workbench = h(SkillStudioPanel, { data: workbenchData || {}, external: view && view.external ? view.external : null, busy, onCommand: runCommand, reviewer, onReviewerChange: setReviewer, focusId: skillFocus });
      else if (active === 'runtime-trace') workbench = h(TracePanel, { data: workbenchData || {} });
      else if (active === 'controls') workbench = h(ControlsPanel, { data: workbenchData || {}, busy, onCommand: runCommand });
      return h('section', { 'data-engram-client': 'bound', 'data-engram-theme': 'dsh-alias-tokens', className: 'engram-shell' },
        h('style', { key: 'engram-theme-tokens' }, THEME_CSS + '\n' + WORKBENCH_CSS),
        h('div', { className: 'engram-hero' }, h('div', null, h('div', { className: 'engram-overline' }, h('span', { style: { display: 'inline-flex', width: '18px', height: '18px', alignItems: 'center', justifyContent: 'center', borderRadius: '5px', fontSize: '11px', fontWeight: 700, border: '1px solid ' + THEME.borderStrong } }, 'E'), tr('ui.badge')), h('h1', { className: 'engram-title' }, 'Engram'), h('p', { className: 'engram-subtitle' }, tr('shell.subtitle'))), h('button', { type: 'button', disabled: payload.status === 'loading', onClick: () => setRefreshKey(refreshKey + 1) }, tr('ui.refresh'))),
        h('div', { role: 'tablist', className: 'engram-tabs', 'aria-label': 'Engram' }, ...WORKBENCHES.map(([id, title]) => h('button', { key: id, type: 'button', role: 'tab', className: 'engram-tab', 'aria-selected': active === id ? 'true' : 'false', onClick: () => selectWorkbench(id) }, tr(title)))),
        h('div', { className: 'engram-scroll', 'data-engram-scroll': '' }, h('div', { role: 'tabpanel', className: 'engram-workbench', 'data-engram-view-status': payload.status, 'aria-label': tr(WORKBENCHES.find(([id]) => id === active)[1]) }, h('div', { role: 'status', 'aria-live': 'polite', 'data-engram-command-status': commandState.status, style: { display: commandState.message ? 'block' : 'none', fontSize: '12px', marginBottom: '10px', color: commandState.status === 'error' ? THEME.accent : THEME.muted } }, commandState.message), workbench)));
    }
    return {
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
  },
});
