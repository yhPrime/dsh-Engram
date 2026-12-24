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
    Object.assign(messages.en, {"ui.badge":"v5 · local knowledge runtime","ui.refresh":"Refresh","ui.retry":"Try again","ui.updated":"Updated {time}","ui.type.memory":"Memory","ui.type.experience":"Experience","ui.type.skill":"Skill","ui.type.other":"Knowledge","stat.nodes":"nodes","stat.themes":"themes","stat.relations":"relations","stat.pending":"pending","stat.runs":"runs","star.description":"A deep-space star sea: Engram’s sun sits at the centre, themes are the main stars, and memories, experiences and skills orbit them; switch to Layered 3D to separate the three bands. Drag to orbit and scroll to zoom.","star.layout":"Layout","star.orbit":"Star sea","star.layered":"Layered 3D","star.flags":"Display","star.flag.labels":"Labels","star.flag.layers":"Layers","star.flag.relations":"Relations","star.flag.motion":"Motion","star.flag.breathing":"Breathing","star.flag.stardust":"Stardust","star.legend":"Theme legend","star.selected":"Selected node","star.selectHint":"Select a node on the canvas to inspect its metadata.","star.empty":"No nodes have been captured yet.","star.canvas":"Knowledge star map with {nodes} nodes in {themes} themes. The legend and selected-node details provide text alternatives.","tree.description":"Themes group memories, experiences and skills by topic. This map is read-only.","tree.empty":"No themes yet.","tree.nodeCount":"{count} nodes","inbox.description":"Review pending memories, experiences and skills. Each action follows the feature switches and domain rules.","inbox.empty":"Your review queue is clear.","skills.description":"Manage self-held skills. Drafts become usable only after review. External skills remain read-only until forked.","skills.empty":"No skills yet. Create a draft below.","trace.description":"Governance runs and recent GAM outbox events. This trace is read-only.","trace.runs":"Governance runs","trace.outbox":"Recent outbox","trace.empty":"No governance runs recorded yet.","trace.outboxEmpty":"No outbox events yet.","trace.started":"Started","trace.ended":"Finished","trace.status":"Status","trace.kind":"Kind","trace.error":"Error","trace.duration":"Duration","trace.actor":"Actor","trace.revision":"revision {revision}","controls.description":"Live feature switches. Changes are applied by the host and logged by the control plane.","controls.on":"On","controls.off":"Off","controls.clear":"Clear override","controls.override":"Override: {value}","common.unknown":"unknown","common.notAvailable":"—"});
    Object.assign(messages.en, { 'star.zoom': 'Zoom', 'star.zoomIn': 'Zoom in', 'star.zoomOut': 'Zoom out', 'star.resetZoom': 'Reset zoom', 'star.types': 'Node types', 'star.resetView': 'Reset view', 'star.interactionHint': 'Drag to orbit the star sea, scroll to zoom, hover or select a star to light its neighbors, and use the arrow keys to step through nodes.' });
    Object.assign(messages.zh, { 'star.zoom': '缩放', 'star.zoomIn': '放大', 'star.zoomOut': '缩小', 'star.resetZoom': '重置缩放', 'star.resetView': '重置视角', 'star.types': '节点类型', 'star.interactionHint': '拖拽旋转星海视角，滚轮缩放；悬停或点击恒星点亮相邻节点，聚焦画布后可用方向键逐个浏览。' });
    messages.en['view.disabled'] = 'This workbench is disabled by a feature switch.'; messages.zh['view.disabled'] = '该工作台已被功能开关停用。';
    Object.assign(messages.zh, {"ui.badge":"v5 · 本地知识运行时","ui.refresh":"刷新","ui.retry":"重试","ui.updated":"更新于 {time}","ui.type.memory":"记忆","ui.type.experience":"经验","ui.type.skill":"技能","ui.type.other":"知识","stat.nodes":"节点","stat.themes":"主题","stat.relations":"关系","stat.pending":"待处理","stat.runs":"运行","star.description":"深空星海：Engram 根恒星居中，主题是主星，记忆、经验与技能像恒星环绕其运行；可切上下分层，拖拽旋转、滚轮缩放，点击查看元数据。","star.layout":"布局","star.orbit":"星海","star.layered":"上下分层","star.flags":"显示","star.flag.labels":"文字","star.flag.layers":"层环","star.flag.relations":"关系","star.flag.motion":"运动","star.flag.breathing":"呼吸","star.flag.stardust":"星尘","star.legend":"主题图例","star.selected":"选中节点","star.selectHint":"点击画布上的节点，在这里查看它的元数据。","star.empty":"还没有沉淀任何节点。","star.canvas":"知识星图，共 {nodes} 个节点、{themes} 个主题。图例与选中节点详情提供文字替代。","tree.description":"主题把记忆、经验与技能按话题聚合。这张地图是只读的。","tree.empty":"还没有主题。","tree.nodeCount":"{count} 个节点","inbox.description":"复核待处理的记忆、经验与技能。写操作遵循功能开关与领域规则。","inbox.empty":"待复核队列已清空。","skills.description":"管理自管技能。草案经过复核后才能使用；外部技能保持只读，可显式复制为草案。","skills.empty":"还没有技能，可在下方新建草案。","trace.description":"治理运行与最近 GAM outbox 事件。这张轨迹是只读的。","trace.runs":"治理运行","trace.outbox":"最近 outbox","trace.empty":"还没有治理运行记录。","trace.outboxEmpty":"还没有 outbox 事件。","trace.started":"开始","trace.ended":"结束","trace.status":"状态","trace.kind":"类型","trace.error":"错误","trace.duration":"耗时","trace.actor":"操作者","trace.revision":"修订 {revision}","controls.description":"实时功能开关。修改由宿主应用并记录到控制面。","controls.on":"开","controls.off":"关","controls.clear":"清除覆盖","controls.override":"覆盖值：{value}","common.unknown":"未知","common.notAvailable":"—"});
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
    function StarMapPanel({ data, switchMap, onToggle, busy }) {
      const useState = React.useState || ((v) => [v, () => {}]); const useEffect = React.useEffect || function () {}; const useRef = React.useRef || ((v) => ({ current: v }));
      const layoutState = useState('orbit'); const layout = layoutState[0]; const setLayout = layoutState[1];
      const selectedState = useState(null); const selectedId = selectedState[0]; const setSelectedId = selectedState[1];
      const hoverState = useState(null); const hoverId = hoverState[0]; const setHoverId = hoverState[1];
      const zoomState = useState(1); const zoom = zoomState[0]; const setZoom = zoomState[1];
      const viewState = useState({ yaw: -0.46, pitch: 0.34 }); const view = viewState[0]; const setView = viewState[1];
      const canvasRef = useRef(null); const sceneRef = useRef([]); const dragRef = useRef(null); const suppressClickRef = useRef(false);
      const nodes = Array.isArray(data.nodes) ? data.nodes : []; const themes = Array.isArray(data.themes) ? data.themes : []; const edges = Array.isArray(data.edges) ? data.edges : [];
      const flags = { labels: switchMap['ui.star-map.labels'] === true, layers: switchMap['ui.star-map.layers'] !== false, relations: switchMap['ui.star-map.relations'] !== false, motion: switchMap['ui.star-map.motion'] !== false, breathing: switchMap['ui.star-map.breathing'] !== false, stardust: switchMap['ui.star-map.stardust'] !== false };
      const themeColors = themes.map((theme, i) => engramThemeColor(theme.id !== undefined ? theme.id : theme.theme !== undefined ? theme.theme : 'theme-' + i));
      useEffect(() => {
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
      const hitTest = (event) => { const canvas = canvasRef.current; if (!canvas || typeof canvas.getBoundingClientRect !== 'function') return null; const rect = canvas.getBoundingClientRect(); const sx = (event.clientX - rect.left) * (canvas.width || 960) / (rect.width || 960); const sy = (event.clientY - rect.top) * (canvas.height || 560) / (rect.height || 560); const x = 480 + (sx - 480) / zoom; const y = 280 + (sy - 280) / zoom; let best = null; let bestDistance = Infinity; for (const point of sceneRef.current) { const d = Math.hypot(point.x - x, point.y - y); if (d <= Math.max(12, point.r) && d < bestDistance) { best = point.node; bestDistance = d; } } return best; };
      const onCanvasDown = (event) => { if (event.button !== undefined && event.button !== 0) return; dragRef.current = { x: event.clientX, y: event.clientY, yaw: view.yaw, pitch: view.pitch, moved: false }; suppressClickRef.current = false; };
      const onCanvasMove = (event) => { const drag = dragRef.current; if (drag) { const dx = event.clientX - drag.x; const dy = event.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; setView({ yaw: Math.max(-1.05, Math.min(0.10, drag.yaw + dx * 0.005)), pitch: Math.max(0.08, Math.min(0.95, drag.pitch + dy * 0.004)) }); return; } const best = hitTest(event); setHoverId(best ? best.id : null); };
      const onCanvasUp = () => { const drag = dragRef.current; dragRef.current = null; suppressClickRef.current = Boolean(drag && drag.moved); };
      const onCanvasLeave = () => { dragRef.current = null; setHoverId(null); };
      const onCanvasClick = (event) => { if (suppressClickRef.current) { suppressClickRef.current = false; return; } const best = hitTest(event); setSelectedId(best ? best.id : null); };
      const onCanvasKey = (event) => { if (!nodes.length) return; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedId(nodes[0].id); return; } if (event.key === 'Escape') { setSelectedId(null); return; } if (event.key === '+' || event.key === '=') { event.preventDefault(); setZoomSafe(zoom + 0.15); return; } if (event.key === '-') { event.preventDefault(); setZoomSafe(zoom - 0.15); return; } if (event.key === 'ArrowRight' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); const at = nodes.findIndex((node) => node.id === selectedId); const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1; setSelectedId(nodes[(at + step + nodes.length) % nodes.length].id); } };
      const selected = nodes.find((node) => node.id === selectedId) || null;
      const flagDefs = [['labels', 'ui.star-map.labels'], ['layers', 'ui.star-map.layers'], ['relations', 'ui.star-map.relations'], ['motion', 'ui.star-map.motion'], ['breathing', 'ui.star-map.breathing'], ['stardust', 'ui.star-map.stardust']];
      const layoutButtons = h('div', { className: 'engram-segmented', role: 'group', 'aria-label': tr('star.layout') }, h('button', { type: 'button', 'data-engram-star-layout': 'orbit', 'aria-pressed': layout === 'orbit' ? 'true' : 'false', onClick: () => setLayout('orbit') }, tr('star.orbit')), h('button', { type: 'button', 'data-engram-star-layout': 'layers', 'aria-pressed': layout === 'layers' ? 'true' : 'false', onClick: () => setLayout('layers') }, tr('star.layered')));
      const setZoomSafe = (value) => setZoom(Math.max(0.75, Math.min(1.7, Math.round(value * 100) / 100)));
      const resetView = () => { setZoom(1); setView({ yaw: -0.46, pitch: 0.34 }); };
      useEffect(() => { const c = canvasRef.current; if (!c || typeof c.addEventListener !== 'function') return undefined; const onWheel = (event) => { if (typeof event.preventDefault === 'function') event.preventDefault(); const factor = (Number(event.deltaY) || 0) < 0 ? 1.08 : 0.93; setZoom(Math.max(0.75, Math.min(1.7, Math.round(zoom * factor * 100) / 100))); }; c.addEventListener('wheel', onWheel, { passive: false }); return () => { if (typeof c.removeEventListener === 'function') c.removeEventListener('wheel', onWheel); }; }, [zoom, layout]);
      const zoomButtons = h('div', { className: 'engram-segmented', role: 'group', 'aria-label': tr('star.zoom') }, h('button', { type: 'button', 'data-engram-star-zoom': 'out', 'aria-label': tr('star.zoomOut'), disabled: zoom <= 0.75, onClick: () => setZoomSafe(zoom - 0.15) }, '−'), h('button', { type: 'button', 'data-engram-star-zoom': 'reset', 'aria-label': tr('star.resetView'), onClick: resetView }, Math.round(zoom * 100) + '%'), h('button', { type: 'button', 'data-engram-star-zoom': 'in', 'aria-label': tr('star.zoomIn'), disabled: zoom >= 1.7, onClick: () => setZoomSafe(zoom + 0.15) }, '+'));
      const flagButtons = h('div', { className: 'engram-toolbar', role: 'group', 'aria-label': tr('star.flags') }, h('span', { className: 'engram-caption' }, tr('star.flags')), ...flagDefs.map(([key, id]) => h('button', { key: id, type: 'button', 'aria-pressed': flags[key] ? 'true' : 'false', 'data-engram-star-switch': id, disabled: Boolean(busy), onClick: () => onToggle(id, !flags[key]) }, tr('star.flag.' + key))));
      const detail = selected ? h('div', { className: 'engram-detail engram-detail-overlay', 'data-engram-star-detail': selected.id }, h('div', { className: 'engram-overline' }, tr('star.selected')), h('div', { style: { fontSize: '16px', fontWeight: 620, marginBottom: '6px' } }, selected.title || selected.id), h('div', { className: 'engram-chip-row', style: { marginTop: 0 } }, badge(typeGlyph(selected.typeId) + ' ' + typeText(selected.typeId), true), badge(selected.state), badge(selected.theme || tr('common.unknown'))), h('div', { className: 'engram-muted', style: { marginTop: '9px' } }, tr('trace.revision', { revision: selected.revision }) + ' · ' + tr('ui.updated', { time: formatTime(selected.updatedAt) })), h('div', { className: 'engram-code', style: { marginTop: '5px' } }, selected.id)) : h('div', { className: 'engram-detail engram-detail-overlay', 'data-engram-star-detail': '' }, h('p', { className: 'engram-detail-empty', style: { margin: 0 } }, tr('star.selectHint')));
      const canvas = h('div', { className: 'engram-canvas-wrap' }, h('canvas', { ref: canvasRef, width: 960, height: 560, role: 'img', tabIndex: 0, 'data-engram-star-map': 'true', 'data-engram-star-layout-selected': layout, 'data-engram-star-projection': 'perspective-3d', 'data-engram-star-render-style': 'legacy-star-sea', style: { background: 'radial-gradient(circle at 50% 42%, #1a1438 0%, #0d0b26 55%, #050418 100%)', cursor: hoverId ? 'pointer' : 'grab', touchAction: 'none', userSelect: 'none' }, 'aria-label': tr('star.canvas', { nodes: nodes.length, themes: themes.length }), onClick: onCanvasClick, onMouseDown: onCanvasDown, onMouseMove: onCanvasMove, onMouseUp: onCanvasUp, onMouseLeave: onCanvasLeave, onKeyDown: onCanvasKey }), detail);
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
