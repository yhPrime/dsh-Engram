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
        'skill.new.title': 'New skill draft', 'skill.new.name': 'name', 'skill.new.description': 'description', 'skill.new.whenToUse': 'whenToUse', 'skill.new.tags': 'tags', 'skill.new.body': 'body', 'skill.new.aria': 'New skill {field}', 'skill.new.template': 'Fill template', 'skill.new.create': 'Create draft',
        'skill.revise.title': 'Revise skill (complete replacement content)', 'skill.revise.field': 'New skill {field}', 'skill.revise.save': 'Save revision', 'skill.revise.cancel': 'Cancel',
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
        'skill.new.title': '新建技能草案', 'skill.new.name': '名称', 'skill.new.description': '描述', 'skill.new.whenToUse': '适用时机', 'skill.new.tags': '标签（逗号分隔）', 'skill.new.body': '正文', 'skill.new.aria': '新技能{field}', 'skill.new.template': '填充模板', 'skill.new.create': '创建草案',
        'skill.revise.title': '修订技能（需重新输入完整内容）', 'skill.revise.field': '新技能{field}', 'skill.revise.save': '保存修订', 'skill.revise.cancel': '取消',
        'external.title': '外部技能', 'external.ignore': '忽略', 'external.restore': '恢复', 'external.fork': '复制为我的草稿', 'external.prefer': '优先此项', 'external.accept': '接受变更',
        'experience.title': '经验记录', 'experience.empty': '暂无经验记录。', 'experience.counts': '{evidence} 条证据 · {feedback} 条结果', 'experience.addEvidence': '添加证据', 'experience.addOutcome': '记录结果', 'experience.cancel': '取消',
        'experience.evidence.title': '为「{title}」添加证据', 'experience.evidence.source': '证据来源', 'experience.evidence.noSources': '请先在下方添加一个来源。', 'experience.evidence.stance': '立场', 'experience.evidence.excerpt': '摘录（可选）', 'experience.evidence.independence': '独立性键（可选）', 'experience.evidence.actor': '记录人（可选）', 'experience.evidence.save': '附加证据',
        'experience.outcome.title': '记录「{title}」的结果', 'experience.outcome.label': '结果', 'experience.outcome.note': '备注（可选）', 'experience.outcome.save': '记录结果',
        'experience.source.title': '添加证据来源', 'experience.source.kind': '来源类型', 'experience.source.uri': '来源 URI（可选）', 'experience.source.label': '来源标题（可选）', 'experience.source.save': '添加来源',
        'stance.supports': '支持', 'stance.contradicts': '反驳', 'stance.context': '背景', 'outcome.helped': '有帮助', 'outcome.hurt': '有害', 'outcome.neutral': '中性',
      },
    };
    Object.assign(messages.en, {"ui.badge":"v5 · local knowledge runtime","ui.refresh":"Refresh","ui.retry":"Try again","ui.updated":"Updated {time}","ui.type.memory":"Memory","ui.type.experience":"Experience","ui.type.skill":"Skill","ui.type.other":"Knowledge","stat.nodes":"nodes","stat.themes":"themes","stat.relations":"relations","stat.pending":"pending","stat.runs":"runs","star.description":"A read-only constellation of themes and the memories, experiences and skills gathered around them.","star.layout":"Layout","star.orbit":"Orbit","star.layered":"Layered","star.flags":"Display","star.flag.labels":"Labels","star.flag.layers":"Layers","star.flag.relations":"Relations","star.flag.motion":"Motion","star.flag.breathing":"Breathing","star.flag.stardust":"Stardust","star.legend":"Theme legend","star.selected":"Selected node","star.selectHint":"Select a node on the canvas to inspect its metadata.","star.empty":"No nodes have been captured yet.","star.canvas":"Knowledge star map with {nodes} nodes in {themes} themes. The legend and selected-node details provide text alternatives.","tree.description":"Themes group memories, experiences and skills by topic. This map is read-only.","tree.empty":"No themes yet.","tree.nodeCount":"{count} nodes","inbox.description":"Review pending memories, experiences and skills. Each action follows the feature switches and domain rules.","inbox.empty":"Your review queue is clear.","skills.description":"Manage self-held skills. Drafts become usable only after review. External skills remain read-only until forked.","skills.empty":"No skills yet. Create a draft below.","trace.description":"Governance runs and recent GAM outbox events. This trace is read-only.","trace.runs":"Governance runs","trace.outbox":"Recent outbox","trace.empty":"No governance runs recorded yet.","trace.outboxEmpty":"No outbox events yet.","trace.started":"Started","trace.ended":"Finished","trace.status":"Status","trace.kind":"Kind","trace.error":"Error","trace.duration":"Duration","trace.actor":"Actor","trace.revision":"revision {revision}","controls.description":"Live feature switches. Changes are applied by the host and logged by the control plane.","controls.on":"On","controls.off":"Off","controls.clear":"Clear override","controls.override":"Override: {value}","common.unknown":"unknown","common.notAvailable":"—"});
    Object.assign(messages.en, { 'star.zoom': 'Zoom', 'star.zoomIn': 'Zoom in', 'star.zoomOut': 'Zoom out', 'star.resetZoom': 'Reset zoom', 'star.types': 'Node types', 'star.interactionHint': 'Hover to trace a node, click to pin its details, and use the arrow keys to step through nodes.' });
    Object.assign(messages.zh, { 'star.zoom': '缩放', 'star.zoomIn': '放大', 'star.zoomOut': '缩小', 'star.resetZoom': '重置缩放', 'star.types': '节点类型', 'star.interactionHint': '悬停可追踪节点，点击固定在详情浮层；聚焦画布后可用方向键逐个浏览。' });
    messages.en['view.disabled'] = 'This workbench is disabled by a feature switch.'; messages.zh['view.disabled'] = '该工作台已被功能开关停用。';
    Object.assign(messages.zh, {"ui.badge":"v5 · 本地知识运行时","ui.refresh":"刷新","ui.retry":"重试","ui.updated":"更新于 {time}","ui.type.memory":"记忆","ui.type.experience":"经验","ui.type.skill":"技能","ui.type.other":"知识","stat.nodes":"节点","stat.themes":"主题","stat.relations":"关系","stat.pending":"待处理","stat.runs":"运行","star.description":"只读的主题星图：记忆、经验与技能围绕各自主题汇聚，点击节点可查看元数据。","star.layout":"布局","star.orbit":"星轨","star.layered":"分层","star.flags":"显示","star.flag.labels":"文字","star.flag.layers":"层环","star.flag.relations":"关系","star.flag.motion":"运动","star.flag.breathing":"呼吸","star.flag.stardust":"星尘","star.legend":"主题图例","star.selected":"选中节点","star.selectHint":"点击画布上的节点，在这里查看它的元数据。","star.empty":"还没有沉淀任何节点。","star.canvas":"知识星图，共 {nodes} 个节点、{themes} 个主题。图例与选中节点详情提供文字替代。","tree.description":"主题把记忆、经验与技能按话题聚合。这张地图是只读的。","tree.empty":"还没有主题。","tree.nodeCount":"{count} 个节点","inbox.description":"复核待处理的记忆、经验与技能。写操作遵循功能开关与领域规则。","inbox.empty":"待复核队列已清空。","skills.description":"管理自管技能。草案经过复核后才能使用；外部技能保持只读，可显式复制为草案。","skills.empty":"还没有技能，可在下方新建草案。","trace.description":"治理运行与最近 GAM outbox 事件。这张轨迹是只读的。","trace.runs":"治理运行","trace.outbox":"最近 outbox","trace.empty":"还没有治理运行记录。","trace.outboxEmpty":"还没有 outbox 事件。","trace.started":"开始","trace.ended":"结束","trace.status":"状态","trace.kind":"类型","trace.error":"错误","trace.duration":"耗时","trace.actor":"操作者","trace.revision":"修订 {revision}","controls.description":"实时功能开关。修改由宿主应用并记录到控制面。","controls.on":"开","controls.off":"关","controls.clear":"清除覆盖","controls.override":"覆盖值：{value}","common.unknown":"未知","common.notAvailable":"—"});
    function interpolate(template, params) { return params ? String(template).replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match) : String(template); }
    let localeRuntime = null;
    const fallback = (key, params) => interpolate(Object.prototype.hasOwnProperty.call(messages.en, key) ? messages.en[key] : key, params);
    let tr = fallback;
    function EngramIcon() {
      return h('span', { 'aria-hidden': true, style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '1em', height: '1em', fontWeight: 700, color: 'currentColor' } }, 'E');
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
    function StarMapPanel({ data, switchMap, onToggle, busy }) {
      const useState = React.useState || ((v) => [v, () => {}]); const useEffect = React.useEffect || function () {}; const useRef = React.useRef || ((v) => ({ current: v }));
      const layoutState = useState('orbit'); const layout = layoutState[0]; const setLayout = layoutState[1];
      const selectedState = useState(null); const selectedId = selectedState[0]; const setSelectedId = selectedState[1];
      const hoverState = useState(null); const hoverId = hoverState[0]; const setHoverId = hoverState[1];
      const zoomState = useState(1); const zoom = zoomState[0]; const setZoom = zoomState[1];
      const canvasRef = useRef(null); const sceneRef = useRef([]);
      const nodes = Array.isArray(data.nodes) ? data.nodes : []; const themes = Array.isArray(data.themes) ? data.themes : []; const edges = Array.isArray(data.edges) ? data.edges : [];
      const flags = { labels: switchMap['ui.star-map.labels'] === true, layers: switchMap['ui.star-map.layers'] !== false, relations: switchMap['ui.star-map.relations'] !== false, motion: switchMap['ui.star-map.motion'] !== false, breathing: switchMap['ui.star-map.breathing'] !== false, stardust: switchMap['ui.star-map.stardust'] !== false };
      useEffect(() => {
        const canvas = canvasRef.current; if (!canvas || typeof canvas.getContext !== 'function') return undefined; const ctx = canvas.getContext('2d'); if (!ctx) return undefined;
        let cancelled = false; let raf = null; const W = 960; const H = 560; const min = Math.min(W, H);
        const readText = () => { try { return typeof getComputedStyle === 'function' ? getComputedStyle(canvas).color : 'CanvasText'; } catch (e) { return 'CanvasText'; } };
        const layerOf = (node) => node.typeId === 'experience.lesson' ? 1 : node.typeId === 'skill.entry' ? 2 : 0;
        const render = (now) => {
          const phase = flags.motion ? now * 0.08 : 0; const seconds = now / 1000;
          ctx.clearRect(0, 0, W, H); ctx.save(); const ink = readText();
          if (flags.stardust) { let seed = 0x9e3779b9; const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }; for (let i = 0; i < 116; i += 1) { const x = rand() * W; const y = rand() * H; const pulse = flags.breathing ? 0.5 + 0.5 * Math.sin(seconds * (0.6 + (i % 5) * 0.16) + i * 1.7) : 0.55; ctx.globalAlpha = 0.07 + 0.24 * pulse * (0.45 + rand() * 0.55); ctx.fillStyle = i % 9 === 0 && themes.length ? engramThemeColor(themes[i % themes.length].id) : ink; ctx.beginPath(); ctx.arc(x, y, 0.45 + rand() * rand() * 2.1, 0, Math.PI * 2); ctx.fill(); } ctx.globalAlpha = 1; }
          ctx.translate(W / 2, H / 2); ctx.scale(zoom, zoom); ctx.translate(-W / 2, -H / 2);
          const centers = new Map(); const positions = []; const scale = Math.max(0.42, 1 - Math.max(0, themes.length - 1) * 0.08);
          themes.forEach((theme, index) => { let cx = W / 2; let cy = H / 2; if (themes.length > 1) { const angle = -Math.PI / 2 + (Math.PI * 2 * index) / themes.length; cx = W / 2 + Math.cos(angle) * W * 0.25; cy = H / 2 + Math.sin(angle) * H * 0.245; } centers.set(theme.id, { x: cx, y: cy, index, scale, color: engramThemeColor(theme.id) }); });
          const colorOf = (node) => { const c = centers.get(node.themeId); return c ? c.color : engramThemeColor(node.themeId || node.theme || 'root'); };
          if (layout === 'orbit') {
            themes.forEach((theme) => { const c = centers.get(theme.id); const color = c.color; for (let layer = 0; layer < 3; layer += 1) { const rx = min * (0.2 + layer * 0.1) * scale * 1.35; const ry = min * (0.2 + layer * 0.1) * scale * 0.78; if (flags.layers) { ctx.lineWidth = layer === 0 ? 1.35 : 1; ctx.strokeStyle = color; ctx.globalAlpha = 0.14 + layer * 0.035; ctx.beginPath(); ctx.ellipse(c.x, c.y, rx, ry, 0, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 0.075; ctx.beginPath(); ctx.ellipse(c.x, c.y, rx - 12, ry - 8, 0, 0, Math.PI * 2); ctx.stroke(); if (flags.stardust) { ctx.fillStyle = color; for (let k = 0; k < 18; k += 1) { const a = (Math.PI * 2 * k) / 18 + phase * (layer % 2 ? -0.12 : 0.12); ctx.globalAlpha = 0.15 + 0.16 * (1 + Math.sin(seconds + k + layer)) / 2; ctx.beginPath(); ctx.arc(c.x + Math.cos(a) * rx, c.y + Math.sin(a) * ry, 1.05 + layer * 0.25, 0, Math.PI * 2); ctx.fill(); } } } } });
            const totals = new Map(); const seen = new Map(); nodes.forEach((node, index) => { const key = String(node.themeId || 'root') + '|' + layerOf(node); totals.set(key, (totals.get(key) || 0) + 1); });
            nodes.forEach((node, index) => { const layer = layerOf(node); const c = centers.get(node.themeId) || { x: W / 2, y: H / 2, scale, color: engramThemeColor(node.themeId || 'root') }; const key = String(node.themeId || 'root') + '|' + layer; const k = seen.get(key) || 0; seen.set(key, k + 1); const total = totals.get(key) || 1; const radius = min * (0.2 + layer * 0.1) * scale; const angle = -Math.PI / 2 + layer * 0.62 + (Math.PI * 2 * k) / Math.max(1, total) + phase * (1 + layer * 0.08); const r = node.shape === 'icosahedron' ? 10 : node.shape === 'octahedron' ? 8.5 : 9.5; positions.push({ node, x: c.x + Math.cos(angle) * radius * 1.35, y: c.y + Math.sin(angle) * radius * 0.78, r, layer, color: c.color }); });
          } else {
            for (let layer = 0; layer < 3; layer += 1) { const cy = H * (0.22 + layer * 0.28); const items = nodes.filter((node) => layerOf(node) === layer); const layerColor = items.length ? colorOf(items[0]) : ink; if (flags.layers) { ctx.fillStyle = layerColor; ctx.globalAlpha = 0.055; ctx.beginPath(); ctx.ellipse(W / 2, cy, W * 0.4, H * 0.105, 0, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = layerColor; ctx.lineWidth = 1.1; ctx.globalAlpha = 0.34; ctx.beginPath(); ctx.ellipse(W / 2, cy, W * 0.37, H * 0.092, 0, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 0.18; ctx.beginPath(); ctx.ellipse(W / 2, cy, W * 0.37, H * 0.026, 0, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 0.12; ctx.lineWidth = 1; for (let k = 0; k < 12; k += 1) { const a = (Math.PI * 2 * k) / 12; ctx.beginPath(); ctx.moveTo(W / 2 + Math.cos(a) * W * 0.09, cy + Math.sin(a) * H * 0.022); ctx.lineTo(W / 2 + Math.cos(a) * W * 0.37, cy + Math.sin(a) * H * 0.092); ctx.stroke(); } } items.forEach((node, index) => { const dir = layer % 2 === 0 ? 1 : -1; const angle = -Math.PI / 2 + (Math.PI * 2 * index) / Math.max(1, items.length) + (flags.motion ? phase * dir : 0); const r = node.shape === 'icosahedron' ? 10.5 : node.shape === 'octahedron' ? 9 : 10; positions.push({ node, x: W / 2 + Math.cos(angle) * W * 0.37, y: cy + Math.sin(angle) * H * 0.092, r, layer, color: colorOf(node) }); }); if (flags.labels) { ctx.globalAlpha = 0.76; ctx.fillStyle = ink; ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillText(tr(layer === 0 ? 'ui.type.memory' : layer === 1 ? 'ui.type.experience' : 'ui.type.skill'), 26, cy - H * 0.115); } }
          }
          const byId = new Map(positions.map((p) => [p.node.id, p]));
          if (flags.relations && edges.length) { edges.forEach((edge, edgeIndex) => { const from = byId.get(edge.fromId); const to = byId.get(edge.toId); if (!from || !to) return; const dx = to.x - from.x; const dy = to.y - from.y; const len = Math.max(1, Math.sqrt(dx * dx + dy * dy)); const bend = Math.min(36, len * 0.11) * (edgeIndex % 2 ? -1 : 1); const mx = (from.x + to.x) / 2 - (dy / len) * bend; const my = (from.y + to.y) / 2 + (dx / len) * bend; const color = colorOf(from.node); ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.globalAlpha = 0.12; ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(mx, my); ctx.lineTo(to.x, to.y); ctx.stroke(); ctx.lineWidth = 1.25; ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(mx, my); ctx.lineTo(to.x, to.y); ctx.stroke(); ctx.fillStyle = color; ctx.globalAlpha = 0.78; ctx.beginPath(); ctx.arc(from.x + (to.x - from.x) * 0.82, from.y + (to.y - from.y) * 0.82, 2.2, 0, Math.PI * 2); ctx.fill(); }); }
          if (layout === 'orbit') { themes.forEach((theme) => { const c = centers.get(theme.id); const color = c.color; const pulse = flags.breathing ? 2.4 * Math.sin(now * 1.4 + c.index) : 0; ctx.fillStyle = color; ctx.globalAlpha = 0.055; ctx.beginPath(); ctx.arc(c.x, c.y, 51 + pulse, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.globalAlpha = 0.32; ctx.beginPath(); ctx.arc(c.x, c.y, 38 + pulse, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 0.26; ctx.beginPath(); ctx.arc(c.x, c.y, 44 + pulse * 0.5, 0, Math.PI * 2); ctx.stroke(); drawPoly(ctx, c.x, c.y, 27 + pulse, 12, phase * 0.25, color, color, 0.21); ctx.fillStyle = ink; ctx.globalAlpha = 0.62; ctx.beginPath(); ctx.arc(c.x, c.y, 4.2 + pulse * 0.3, 0, Math.PI * 2); ctx.fill(); if (flags.labels) { ctx.globalAlpha = 1; ctx.fillStyle = ink; ctx.font = '650 12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(String(theme.label || theme.theme || tr('common.unknown')).slice(0, 24), c.x, c.y + 72); } }); if (themes.length !== 1) { ctx.fillStyle = ink; ctx.strokeStyle = ink; const corePulse = flags.breathing ? Math.sin(now) * 1.4 : 0; ctx.globalAlpha = 0.085; ctx.beginPath(); ctx.arc(W / 2, H / 2, 32 + corePulse, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = 0.27; ctx.beginPath(); ctx.arc(W / 2, H / 2, 23 + corePulse, 0, Math.PI * 2); ctx.stroke(); drawPoly(ctx, W / 2, H / 2, 14 + corePulse * 0.3, 6, phase, ink, ink, 0.17); if (flags.labels) { ctx.globalAlpha = 0.9; ctx.fillStyle = ink; ctx.font = '650 11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText('Engram', W / 2, H / 2 + 35); } } }
          positions.forEach((p) => { const color = p.color; const active = hoverId === p.node.id || selectedId === p.node.id; const pulse = flags.breathing ? 1.5 * Math.sin(now * 1.7 + (p.x + p.y) * 0.02) : 0; ctx.fillStyle = color; ctx.globalAlpha = active ? 0.13 : 0.045; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 3.1 + pulse, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = active ? 0.24 : 0.12; ctx.beginPath(); ctx.arc(p.x, p.y, p.r + (active ? 8 : 7) + pulse, 0, Math.PI * 2); ctx.fill(); ctx.strokeStyle = active ? ink : color; ctx.lineWidth = active ? 1.5 : 1; ctx.globalAlpha = active ? 0.86 : 0.33; ctx.beginPath(); ctx.arc(p.x, p.y, p.r + (active ? 11 : 5) + pulse, 0, Math.PI * 2); ctx.stroke(); const sides = p.node.shape === 'octahedron' || p.node.shape === 'cube' ? 4 : p.node.shape === 'icosahedron' ? 6 : p.node.shape === 'dodecahedron' ? 12 : 8; const rotation = flags.motion ? now * 0.34 + p.x : (p.node.shape === 'cube' ? Math.PI / 4 : 0); drawPoly(ctx, p.x, p.y, p.r, sides, rotation, color, color, 0.95); ctx.fillStyle = ink; ctx.globalAlpha = 0.62; ctx.beginPath(); ctx.arc(p.x - p.r * 0.23, p.y - p.r * 0.23, Math.max(1.4, p.r * 0.15), 0, Math.PI * 2); ctx.fill(); if (flags.labels) { ctx.globalAlpha = active ? 1 : 0.88; ctx.fillStyle = ink; ctx.font = (active ? '600 ' : '')+'11px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.fillText(String(p.node.title || p.node.id).slice(0, 26), p.x + p.r + 7, p.y + 4); } });
          ctx.restore(); sceneRef.current = positions;
        };
        render(0); if (flags.motion && typeof requestAnimationFrame === 'function') { const loop = (ts) => { if (cancelled) return; render(ts / 1000); raf = requestAnimationFrame(loop); }; raf = requestAnimationFrame(loop); } return () => { cancelled = true; if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf); };
      }, [data, layout, flags.labels, flags.layers, flags.relations, flags.motion, flags.breathing, flags.stardust, hoverId, selectedId, zoom]);
      const hitTest = (event) => { const canvas = canvasRef.current; if (!canvas || typeof canvas.getBoundingClientRect !== 'function') return null; const rect = canvas.getBoundingClientRect(); const sx = (event.clientX - rect.left) * (canvas.width || 960) / (rect.width || 960); const sy = (event.clientY - rect.top) * (canvas.height || 560) / (rect.height || 560); const x = 960 / 2 + (sx - 960 / 2) / zoom; const y = 560 / 2 + (sy - 560 / 2) / zoom; let best = null; let bestDistance = Math.max(20, 24 / zoom); for (const point of sceneRef.current) { const d = Math.hypot(point.x - x, point.y - y); if (d < bestDistance) { best = point.node; bestDistance = d; } } return best; };
      const onCanvasClick = (event) => { const best = hitTest(event); if (best) setSelectedId(best.id); };
      const onCanvasMove = (event) => { const best = hitTest(event); setHoverId(best ? best.id : null); };
      const onCanvasKey = (event) => { if (!nodes.length) return; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(nodes[0].id); return; } if (event.key === 'Escape') { setSelectedId(null); return; } if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); const at = nodes.findIndex((node) => node.id === selectedId); const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1; setSelectedId(nodes[(at + step + nodes.length) % nodes.length].id); } };
      const selected = nodes.find((node) => node.id === selectedId) || null;
      const flagDefs = [['labels', 'ui.star-map.labels'], ['layers', 'ui.star-map.layers'], ['relations', 'ui.star-map.relations'], ['motion', 'ui.star-map.motion'], ['breathing', 'ui.star-map.breathing'], ['stardust', 'ui.star-map.stardust']];
      const layoutButtons = h('div', { className: 'engram-segmented', role: 'group', 'aria-label': tr('star.layout') }, h('button', { type: 'button', 'data-engram-star-layout': 'orbit', 'aria-pressed': layout === 'orbit' ? 'true' : 'false', onClick: () => setLayout('orbit') }, tr('star.orbit')), h('button', { type: 'button', 'data-engram-star-layout': 'layers', 'aria-pressed': layout === 'layers' ? 'true' : 'false', onClick: () => setLayout('layers') }, tr('star.layered')));
      const setZoomSafe = (value) => setZoom(Math.max(0.75, Math.min(1.7, Math.round(value * 100) / 100)));
      const zoomButtons = h('div', { className: 'engram-segmented', role: 'group', 'aria-label': tr('star.zoom') }, h('button', { type: 'button', 'data-engram-star-zoom': 'out', 'aria-label': tr('star.zoomOut'), disabled: zoom <= 0.75, onClick: () => setZoomSafe(zoom - 0.15) }, '−'), h('button', { type: 'button', 'data-engram-star-zoom': 'reset', 'aria-label': tr('star.resetZoom'), onClick: () => setZoomSafe(1) }, Math.round(zoom * 100) + '%'), h('button', { type: 'button', 'data-engram-star-zoom': 'in', 'aria-label': tr('star.zoomIn'), disabled: zoom >= 1.7, onClick: () => setZoomSafe(zoom + 0.15) }, '+'));
      const flagButtons = h('div', { className: 'engram-toolbar', role: 'group', 'aria-label': tr('star.flags') }, h('span', { className: 'engram-caption' }, tr('star.flags')), ...flagDefs.map(([key, id]) => h('button', { key: id, type: 'button', 'aria-pressed': flags[key] ? 'true' : 'false', 'data-engram-star-switch': id, disabled: Boolean(busy), onClick: () => onToggle(id, !flags[key]) }, tr('star.flag.' + key))));
      const detail = selected ? h('div', { className: 'engram-detail engram-detail-overlay', 'data-engram-star-detail': selected.id }, h('div', { className: 'engram-overline' }, tr('star.selected')), h('div', { style: { fontSize: '16px', fontWeight: 620, marginBottom: '6px' } }, selected.title || selected.id), h('div', { className: 'engram-chip-row', style: { marginTop: 0 } }, badge(typeGlyph(selected.typeId) + ' ' + typeText(selected.typeId), true), badge(selected.state), badge(selected.theme || tr('common.unknown'))), h('div', { className: 'engram-muted', style: { marginTop: '9px' } }, tr('trace.revision', { revision: selected.revision }) + ' · ' + tr('ui.updated', { time: formatTime(selected.updatedAt) })), h('div', { className: 'engram-code', style: { marginTop: '5px' } }, selected.id)) : h('div', { className: 'engram-detail engram-detail-overlay', 'data-engram-star-detail': '' }, h('p', { className: 'engram-detail-empty', style: { margin: 0 } }, tr('star.selectHint')));
      const canvas = h('div', { className: 'engram-canvas-wrap' }, h('canvas', { ref: canvasRef, width: 960, height: 560, role: 'img', tabIndex: 0, 'data-engram-star-map': 'true', 'data-engram-star-layout-selected': layout, style: { cursor: hoverId ? 'pointer' : 'crosshair' }, 'aria-label': tr('star.canvas', { nodes: nodes.length, themes: themes.length }), onClick: onCanvasClick, onMouseMove: onCanvasMove, onMouseLeave: () => setHoverId(null), onKeyDown: onCanvasKey }), detail);
      const legend = h('div', { className: 'engram-star-controls' }, h('div', { className: 'engram-legend', style: { marginTop: 0 } }, themes.map((theme) => h('span', { key: theme.id }, h('span', { className: 'engram-swatch', style: { background: engramThemeColor(theme.id) } }), String(theme.label || theme.theme || tr('common.unknown')) + ' · ' + theme.count))), h('span', { className: 'engram-muted' }, tr('stat.nodes') + ' ' + nodes.length + ' · ' + tr('stat.themes') + ' ' + themes.length + ' · ' + tr('stat.relations') + ' ' + edges.length));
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
      const editState = useState(null);
      const edit = editState[0]; const setEdit = editState[1];
      const draftState = useState({ name: '', description: '', whenToUse: '', tags: '', body: '' });
      const draft = draftState[0]; const setDraft = draftState[1];
      const expEditState = useState(null);
      const expEdit = expEditState[0]; const setExpEdit = expEditState[1];
      const sourceDraftState = useState({ kind: 'conversation', uri: '', title: '' });
      const sourceDraft = sourceDraftState[0]; const setSourceDraft = sourceDraftState[1];
      const refreshState = useState(0); const refreshKey = refreshState[0]; const setRefreshKey = refreshState[1];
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
          return true;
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
      const itemData = (active === 'inbox' || active === 'skill-manager') && payload.status === 'ready' && payload.view && payload.view.data && Array.isArray(payload.view.data.items) ? payload.view.data.items : null;
      const actionPrefix = active === 'inbox' ? null : 'skill';
      const actionUI = itemData ? h('div', { 'data-engram-action-items': '', style: { marginBottom: '12px' } },
        active === 'inbox' || active === 'skill-manager' ? h('label', { style: { display: 'block', fontSize: '12px', marginBottom: '6px' } }, tr('reviewer.label') + ' ', h('input', { type: 'text', value: reviewer, 'data-engram-reviewer': '', placeholder: tr('reviewer.placeholder'), onChange: (event) => setReviewer(event && event.target ? event.target.value : ''), style: { color: THEME.text, background: THEME.raised, border: '1px solid ' + THEME.border, borderRadius: '4px', padding: '2px 6px' } })) : null,
        ...itemData.map((item) => {
          const prefix = item.typeId === 'memory.fact' ? 'memory' : item.typeId === 'experience.lesson' ? 'experience' : 'skill';
          const row = h('div', { key: item.id, 'data-engram-item': item.id, style: { padding: '4px 0', borderTop: '1px solid ' + THEME.border } },
            h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, (item.title || item.name || item.id) + ' · ' + item.state),
            ...(Array.isArray(item.actions) ? item.actions : []).map((verb) => {
              const action = prefix + '.' + verb; const needsReviewer = action === 'memory.promote' || action === 'memory.reject' || action === 'skill.activate';
              if (action === 'skill.revise') return h('button', { key: verb, type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'skill.revise.open', 'data-engram-node': item.id, onClick: () => setEdit({ nodeId: item.id, name: item.name || '', description: item.description || '', tags: Array.isArray(item.tags) ? item.tags.join(', ') : '', body: '' }), style: { marginRight: '6px' } }, tr('verb.' + verb));
              return h('button', { key: verb, type: 'button', disabled: commandState.status === 'running' || (needsReviewer && reviewer.trim().length === 0), 'data-engram-command': action, 'data-engram-node': item.id, title: needsReviewer && reviewer.trim().length === 0 ? tr('reviewer.required') : undefined, onClick: () => runCommand(action, { nodeId: item.id, expectedRevision: item.revision, ...(needsReviewer ? { reviewer: reviewer.trim() } : {}) }), style: { marginRight: '6px' } }, tr('verb.' + verb));
            }));
          const editor = prefix === 'skill' && edit && edit.nodeId === item.id ? (() => {
            const field = (key, multiline) => h(multiline ? 'textarea' : 'input', { type: multiline ? undefined : 'text', value: edit[key], 'data-engram-revise-field': key, 'aria-label': tr('skill.revise.field', { field: key }), onChange: (event) => setEdit({ ...edit, [key]: event && event.target ? event.target.value : '' }), style: { display: 'block', width: '100%', boxSizing: 'border-box', color: THEME.text, background: THEME.raised, border: '1px solid ' + THEME.border, borderRadius: '4px', padding: '4px 6px', marginBottom: '4px' } });
            const tags = edit.tags.split(',').map((s) => s.trim()).filter(Boolean);
            const ready = edit.name.trim().length > 0 && edit.description.trim().length > 0 && edit.body.trim().length > 0;
            return h('div', { key: 'revise:' + item.id, 'data-engram-revise-form': item.id, style: { marginTop: '4px', padding: '6px', border: '1px dashed ' + THEME.border, borderRadius: '4px' } },
              h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, tr('skill.revise.title')),
              field('name', false), field('description', false), field('tags', false), field('body', true),
              h('button', { type: 'button', disabled: commandState.status === 'running' || !ready, 'data-engram-command': 'skill.revise', 'data-engram-node': item.id, onClick: async () => { const ok = await runCommand('skill.revise', { nodeId: item.id, expectedRevision: item.revision, name: edit.name.trim(), description: edit.description.trim(), body: edit.body, ...(tags.length ? { tags } : {}) }); if (ok) setEdit(null); } }, tr('skill.revise.save')),
              h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'skill.revise.cancel', onClick: () => setEdit(null), style: { marginLeft: '6px' } }, tr('skill.revise.cancel')));
          })() : null;
          return editor ? [row, editor] : row;
        })) : null;
      const externalData = active === 'skill-manager' && payload.status === 'ready' && payload.view && payload.view.external && Array.isArray(payload.view.external.entries) ? payload.view.external : null;
      const externalUI = externalData ? h('div', { 'data-engram-external-items': '', style: { marginBottom: '12px' } },
        h('div', { style: { fontSize: '12px', fontWeight: 600, marginBottom: '4px' } }, tr('external.title')),
        ...externalData.entries.map((entry) => {
          const status = entry.status; const id = entry.id; const buttons = [];
          if (status === 'ignored') buttons.push([tr('external.restore'), 'external.restore']);
          else if (status !== 'invalid') {
            buttons.push([tr('external.ignore'), 'external.ignore']);
            if (status === 'disabled') buttons.push([tr('action.enable'), 'external.enable']); else buttons.push([tr('action.disable'), 'external.disable']);
            if (status === 'active') buttons.push([tr('external.fork'), 'external.fork']);
            if (status === 'shadowed') buttons.push([tr('external.prefer'), 'external.prefer']);
            if (status === 'changed') buttons.push([tr('external.accept'), 'external.acceptChanges']);
          }
          return h('div', { key: 'external:' + id, 'data-engram-external-item': id, style: { padding: '4px 0', borderTop: '1px solid ' + THEME.border } },
            h('div', { style: { fontSize: '12px', marginBottom: '4px' } }, (entry.name || entry.displayPath || id) + ' · ' + status + ' · ' + (entry.alias || '')),
            ...buttons.map(([label, action]) => h('button', { key: action, type: 'button', disabled: commandState.status === 'running', 'data-engram-command': action, 'data-engram-external-id': id, onClick: () => runCommand(action, action === 'external.acceptChanges' ? {} : { id }), style: { marginRight: '6px' } }, label)));
        })) : null;
      const newSkillUI = active === 'skill-manager' && payload.status === 'ready' ? h('div', { 'data-engram-skill-draft-form': '', style: { marginBottom: '12px', padding: '8px', border: '1px solid ' + THEME.border, borderRadius: '6px' } },
        h('div', { style: { fontSize: '12px', fontWeight: 600, marginBottom: '4px' } }, tr('skill.new.title')),
        ...['name', 'description', 'whenToUse', 'tags', 'body'].map((key) => h(key === 'body' ? 'textarea' : 'input', { key, type: key === 'body' ? undefined : 'text', value: draft[key], 'data-engram-draft-field': key, 'aria-label': tr('skill.new.aria', { field: key }), placeholder: tr('skill.new.' + key), onChange: (event) => setDraft({ ...draft, [key]: event && event.target ? event.target.value : '' }), style: { display: 'block', width: '100%', boxSizing: 'border-box', color: THEME.text, background: THEME.raised, border: '1px solid ' + THEME.border, borderRadius: '4px', padding: '4px 6px', marginBottom: '4px' } })),
        h('button', { type: 'button', disabled: commandState.status === 'running', 'data-engram-command': 'skill.template', onClick: () => setDraft({ name: 'My workflow', description: 'A reusable workflow captured as an Engram skill.', whenToUse: 'When this workflow applies.', tags: 'engram, workflow', body: '## Purpose\nDescribe the outcome.\n\n## Steps\n1. First step.\n2. Second step.' }) }, tr('skill.new.template')),
        h('button', { type: 'button', disabled: commandState.status === 'running' || !draft.name.trim() || !draft.description.trim() || !draft.body.trim(), 'data-engram-command': 'skill.draft', onClick: async () => { const tags = draft.tags.split(',').map((s) => s.trim()).filter(Boolean); const input = { name: draft.name.trim(), description: draft.description.trim(), body: draft.body, ...(draft.whenToUse.trim() ? { whenToUse: draft.whenToUse.trim() } : {}), ...(tags.length ? { tags } : {}) }; const ok = await runCommand('skill.draft', input); if (ok) setDraft({ name: '', description: '', whenToUse: '', tags: '', body: '' }); }, style: { marginLeft: '6px' } }, tr('skill.new.create'))) : null;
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
      else if (active === 'skill-manager') workbench = h('div', null, h(PanelHeader, { title: tr('workbench.skill-manager'), description: tr('skills.description') }), (workbenchData && Array.isArray(workbenchData.items) && workbenchData.items.length === 0 ? h('div', { className: 'engram-muted', style: { marginBottom: '8px' } }, tr('skills.empty')) : null), actionUI, externalUI, newSkillUI);
      else if (active === 'runtime-trace') workbench = h(TracePanel, { data: workbenchData || {} });
      else if (active === 'controls') workbench = h(ControlsPanel, { data: workbenchData || {}, busy, onCommand: runCommand });
      return h('section', { 'data-engram-client': 'bound', 'data-engram-theme': 'dsh-alias-tokens', className: 'engram-shell' },
        h('style', { key: 'engram-theme-tokens' }, THEME_CSS),
        h('div', { className: 'engram-hero' }, h('div', null, h('div', { className: 'engram-overline' }, h('span', { style: { display: 'inline-flex', width: '18px', height: '18px', alignItems: 'center', justifyContent: 'center', borderRadius: '5px', fontSize: '11px', fontWeight: 700, border: '1px solid ' + THEME.borderStrong } }, 'E'), tr('ui.badge')), h('h1', { className: 'engram-title' }, 'Engram'), h('p', { className: 'engram-subtitle' }, tr('shell.subtitle'))), h('button', { type: 'button', disabled: payload.status === 'loading', onClick: () => setRefreshKey(refreshKey + 1) }, tr('ui.refresh'))),
        h('div', { role: 'tablist', className: 'engram-tabs', 'aria-label': 'Engram' }, ...WORKBENCHES.map(([id, title]) => h('button', { key: id, type: 'button', role: 'tab', className: 'engram-tab', 'aria-selected': active === id ? 'true' : 'false', onClick: () => setActive(id) }, tr(title)))),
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
