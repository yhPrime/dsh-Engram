// plan: K7d local UI document. Pure HTML string from uiShell + view DTO; no server, no host slot, no script injection.
import { escapeHtml, renderWorkbench } from './panels.js';
import { UiShellError } from './errors.js';

export function normalizeLocalRequest(url = '') {
  if (typeof url !== 'string') throw new UiShellError('UI_INVALID', 'local request URL must be a string');
  const noHash = url.indexOf('#') >= 0 ? url.slice(0, url.indexOf('#')) : url;
  const question = noHash.indexOf('?');
  let raw;
  try { raw = new URLSearchParams(question >= 0 ? noHash.slice(question + 1) : '').get('view'); } catch { throw new UiShellError('UI_INVALID', 'invalid local request URL'); }
  return Object.freeze({ view: raw === null || raw.trim() === '' ? 'star-map' : raw.trim() });
}

const STYLE = [
  ':root{color-scheme:dark;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#08111f;color:#dbe7f7}',
  '*{box-sizing:border-box}body{margin:0;padding:24px;line-height:1.5}',
  'a{color:#9ecbff;text-underline-offset:3px}a:focus-visible,button:focus-visible,input:focus-visible,canvas:focus-visible,summary:focus-visible{outline:2px solid #9ecbff;outline-offset:3px}',
  '.engram-app{max-width:1180px;margin:0 auto}',
  'h1{font-size:1.7rem;margin:0 0 4px}h2{font-size:1.35rem}h3{font-size:1.08rem;margin:14px 0 6px}',
  '.engram-tabs{display:flex;flex-wrap:wrap;gap:8px;list-style:none;padding:0;margin:18px 0 10px}',
  '.engram-tabs a,.engram-tab-disabled{display:inline-block;padding:6px 10px;border:1px solid #3b5373;border-radius:7px;text-decoration:none}',
  '.engram-tabs a[aria-current="page"]{background:#26456b;color:#fff;border-color:#8bb8ee}.engram-tab-disabled{opacity:.55}',
  '.engram-summary,.engram-meta,.engram-hint,.engram-revision{color:#a9bdd8;font-size:.9rem}',
  '.engram-panel{background:#0e1a2d;border:1px solid #263b57;border-radius:10px;padding:18px;margin-top:16px}',
  '.engram-card-list,.engram-node-list,.engram-switch-list,.engram-tags,.engram-legend{list-style:none;padding:0}',
  '.engram-card{border:1px solid #2d4668;border-radius:8px;padding:12px;margin:10px 0;background:#0c182a}',
  '.engram-card h3{margin:0 0 4px}.engram-excerpt{white-space:pre-wrap;overflow-wrap:anywhere}',
  '.engram-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px}',
  '.engram-action{padding:5px 10px;border:1px solid #6a9bd4;border-radius:6px;background:#183454;color:#eaf3ff;cursor:pointer}',
  '.engram-reviewer{display:inline-flex;gap:4px;align-items:center}.engram-reviewer input{min-width:110px;padding:4px 6px;border:1px solid #5c7698;border-radius:5px;background:#0a1627;color:#dbe7f7}',
  '.engram-state{display:inline-block;padding:1px 6px;border:1px solid #517092;border-radius:99px;font-size:.8rem}',
  '.engram-table{border-collapse:collapse;width:100%;overflow-wrap:anywhere}.engram-table th,.engram-table td{border-bottom:1px solid #2a4262;padding:6px 8px;text-align:left;vertical-align:top}',
  '.engram-empty{color:#a9bdd8;font-style:italic}.engram-count{color:#a9bdd8;font-weight:400;font-size:.88em}',
  '.engram-theme{margin:8px 0}.engram-theme>summary{cursor:pointer;font-weight:600}.engram-theme-body{padding-left:10px}',
  '.engram-node-list li{padding:3px 0;border-bottom:1px dotted #263b57}.engram-tags{display:flex;gap:6px;flex-wrap:wrap}.engram-tags li{border:1px solid #456187;border-radius:99px;padding:1px 7px;font-size:.82rem}',
  '.engram-switch{border-bottom:1px solid #2a4262;padding:8px 0}.engram-switch label{font-weight:600}.engram-switch input{margin-right:6px}',
  '.engram-star-map{display:block;width:100%;height:auto;max-width:100%;background:#08111f;border:1px solid #3b5373;border-radius:8px}',
  '.engram-legend li,.engram-star-map-details{margin:5px 0}.engram-swatch{display:inline-block;width:11px;height:11px;border-radius:50%;margin-right:6px;vertical-align:middle}',
  '.engram-disabled-view,.engram-disabled-global{background:#291d18;border:1px solid #8d5c43;border-radius:8px;padding:12px;color:#ffd9c7}',
  '.engram-footer{color:#90a6c2;font-size:.82rem;margin-top:18px}',
].join('');

function bootParts(boot) {
  if (!boot || !Array.isArray(boot.contributions) || !Array.isArray(boot.switchManifest)) throw new UiShellError('UI_INVALID', 'uiShell.bootstrap() returned an invalid manifest');
  return { contributions: boot.contributions, switches: boot.switchManifest, enabled: boot.enabled === true };
}

export function renderLocalPage(args = {}) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? { ...args } : {};
  const uiShell = a.uiShell; const active = a.active === undefined ? 'star-map' : a.active; const options = a.options === undefined ? {} : a.options;
  if (!uiShell || typeof uiShell.bootstrap !== 'function' || typeof uiShell.getView !== 'function') throw new UiShellError('UI_INVALID', 'renderLocalPage needs uiShell');
  if (typeof active !== 'string' || active.length === 0) throw new UiShellError('UI_UNKNOWN_VIEW', 'active view must be a non-empty string');
  const boot = uiShell.bootstrap(); const parts = bootParts(boot);
  const entry = parts.contributions.find((c) => c && c.id === active);
  const state = !parts.enabled ? 'shell-disabled' : !entry ? 'unknown' : (entry.enabled ? 'enabled' : 'disabled');
  let data = null;
  if (entry) { const v = uiShell.getView(active, options); if (v && v.enabled === true) data = v.data; }
  const title = entry && typeof entry.title === 'string' ? entry.title : active;
  const enabledSwitches = parts.switches.filter((s) => s.enabled).length;
  let nav = '<nav aria-label="Workbenches"><ul class="engram-tabs">';
  for (const c of parts.contributions) {
    if (!c || typeof c.id !== 'string') continue;
    if (c.enabled) nav += '<li><a href="?view=' + encodeURIComponent(c.id) + '" data-view="' + escapeHtml(c.id) + '"' + (c.id === active ? ' aria-current="page"' : '') + '>' + escapeHtml(c.title) + '</a></li>';
    else nav += '<li><span class="engram-tab-disabled" aria-disabled="true" data-disabled-view="' + escapeHtml(c.id) + '">' + escapeHtml(c.title) + '</span></li>';
  }
  nav += '</ul></nav>';
  let main = '';
  if (state === 'shell-disabled') main = '<p class="engram-disabled-global" role="status" data-view-state="shell-disabled">The UI shell is disabled. Re-enable ui.shell through the host or feature hub.</p>';
  else if (state === 'unknown') main = '<p class="engram-disabled-global" role="status" data-view-state="unknown">Unknown workbench: ' + escapeHtml(active) + '</p>';
  else if (state === 'disabled') main = '<p class="engram-disabled-view" role="status" data-view-state="disabled">This workbench is disabled by its feature switch. ' + escapeHtml(entry.switchId ?? entry.uiSwitch ?? '') + '</p>';
  else main = renderWorkbench(active, data, options);
  return '<!doctype html>\n<html lang="zh-CN" data-engram-local-app="true"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Engram · ' + escapeHtml(title) + '</title><style>' + STYLE + '</style></head>' +
    '<body data-view="' + escapeHtml(active) + '"><div class="engram-app"><header><h1>Engram</h1><p class="engram-summary">' + enabledSwitches + ' / ' + parts.switches.length + ' switches enabled</p></header>' + nav +
    '<main id="engram-main" data-view="' + escapeHtml(active) + '" data-view-state="' + state + '">' + main + '</main>' +
    '<footer class="engram-footer">Local UI preview. Reads come from View API; write buttons are wired by the host adapter (K8).</footer></div></body></html>';
}
