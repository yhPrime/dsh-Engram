// plan: K7a UI shell foundation. It owns the UI switch manifest and the contribution registry;
// every view request is gated here before the read-only View API is called. Rendering/DOM is K7b.
import { VIEW_API_METHODS } from 'engram-contracts';
import { UiShellError } from './errors.js';
export { UiShellError };

export const UI_WORKBENCHES = Object.freeze([
  Object.freeze({ id: 'home', title: '概览', view: 'home', switchId: 'ui.home', readOnly: true, description: 'Read-only overview of pending work, domains, switches and anomalies.', group: 'main', entryKind: 'tab' }),
  Object.freeze({ id: 'star-map', title: '知识地图 / 星图', view: 'starMap', switchId: 'ui.star-map', readOnly: true, description: 'Read-only theme and relation map.', group: 'main', entryKind: 'standalone-entry' }),
  Object.freeze({ id: 'knowledge-tree', title: '知识树', view: 'knowledgeTree', switchId: 'ui.knowledge-tree', readOnly: true, description: 'Theme/type knowledge tree.', group: 'main', entryKind: 'tab' }),
  Object.freeze({ id: 'inbox', title: '沉淀台', view: 'inbox', switchId: 'ui.inbox', readOnly: true, description: 'Review candidates and pending draft actions.', group: 'main', entryKind: 'tab' }),
  Object.freeze({ id: 'skill-manager', title: '技能管理', view: 'skillManager', switchId: 'ui.skill-manager', readOnly: true, description: 'Self-managed skills and lifecycle actions.', group: 'main', entryKind: 'tab' }),
  Object.freeze({ id: 'runtime-trace', title: '运行轨迹', view: 'runtimeTrace', switchId: 'ui.runtime-trace', readOnly: true, description: 'Governance runs and GAM outbox.', group: 'system', entryKind: 'tab' }),
  Object.freeze({ id: 'controls', title: '控制台', view: 'controls', switchId: 'ui.controls', readOnly: true, description: 'Feature switch manifest and enabled state.', group: 'system', entryKind: 'tab' }),
]);

function switchEntry(id, title, dependsOn, extra = {}) {
  return Object.freeze({ id, title, owner: 'ui-shell', ...(extra.group !== undefined ? { group: extra.group } : {}), default: extra.default ?? true, ...(dependsOn.length ? { dependsOn } : {}), effect: Object.freeze({ frontend: 'controls.' + id, backend: id + '.enabled' }) });
}
export const UI_SWITCHES = Object.freeze([
  switchEntry('ui.shell', '界面外壳', [], { group: '界面与星图/界面外壳' }),
  switchEntry('ui.nav.mode', '导航形态与位置', ['ui.shell'], { group: '界面与星图/导航' }),
  switchEntry('ui.home', '概览', ['ui.shell'], { group: '界面与星图/工作台' }),
  switchEntry('ui.star-map', '星图', ['ui.shell'], { group: '界面与星图/工作台' }),
  switchEntry('ui.knowledge-tree', '知识树', ['ui.shell'], { group: '界面与星图/工作台' }),
  switchEntry('ui.inbox', '沉淀台', ['ui.shell'], { group: '界面与星图/工作台' }),
  switchEntry('ui.skill-manager', '技能管理', ['ui.shell'], { group: '界面与星图/工作台' }),
  switchEntry('ui.runtime-trace', '运行轨迹', ['ui.shell'], { group: '界面与星图/工作台' }),
  switchEntry('ui.controls', '控制台', ['ui.shell'], { group: '界面与星图/工作台' }),
  switchEntry('ui.star-map.labels', '星图标签', ['ui.star-map'], { default: false, group: '界面与星图/星图显示' }),
  switchEntry('ui.star-map.layers', '星图分层', ['ui.star-map'], { group: '界面与星图/星图显示' }),
  switchEntry('ui.star-map.relations', '星图关系线', ['ui.star-map'], { group: '界面与星图/星图显示' }),
  switchEntry('ui.star-map.motion', '星图动态效果', ['ui.star-map'], { group: '界面与星图/星图显示' }),
  switchEntry('ui.star-map.breathing', '星图呼吸', ['ui.star-map'], { group: '界面与星图/星图显示' }),
  switchEntry('ui.star-map.stardust', '星图星尘', ['ui.star-map'], { group: '界面与星图/星图显示' }),
  // m8-P5: star-map overlay animation and aggregation LOD switches (focus-view is intentionally not registered yet).
  switchEntry('ui.star-map.enter-motion', '星图铺开动效', ['ui.star-map'], { group: '界面与星图/星图动效' }),
  switchEntry('ui.star-map.lod', '星图聚合层级', ['ui.star-map'], { group: '界面与星图/星图显示' }),
]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
// m8-P6: group (main|system, default main) and entryKind (tab|standalone-entry, default tab) are presentation
// metadata consumed by the client navigation registry; both stay optional for existing callers.
const CONTRIBUTION_FIELDS = ['id', 'title', 'view', 'switchId', 'description', 'readOnly', 'group', 'entryKind'];
const VIEW_NAMES = new Set(VIEW_API_METHODS.filter((name) => name !== 'getView'));

export function registerUiDefinition(switches) {
  for (const entry of UI_SWITCHES) switches.register(entry);
}

export class UiShell {
  #viewApi; #switches; #contributions = new Map();

  constructor({ viewApi, switches }) {
    if (!viewApi || typeof viewApi.getView !== 'function') throw new UiShellError('UI_INVALID', 'UiShell needs viewApi');
    if (!switches || typeof switches.isEnabled !== 'function' || typeof switches.snapshot !== 'function') throw new UiShellError('UI_INVALID', 'UiShell needs featureSwitches');
    this.#viewApi = viewApi; this.#switches = switches;
    for (const contribution of UI_WORKBENCHES) this.#contributions.set(contribution.id, contribution);
  }

  #describe(entry) {
    return Object.freeze({ ...entry, enabled: this.#switches.isEnabled('ui.shell') && this.#switches.isEnabled(entry.switchId) });
  }

  listContributions() { return [...this.#contributions.values()].map((entry) => this.#describe(entry)); }

  bootstrap() {
    return Object.freeze({ enabled: this.#switches.isEnabled('ui.shell'), version: 1, contributions: Object.freeze(this.listContributions()), switchManifest: Object.freeze(this.#switches.snapshot() ) });
  }

  getView(name, options = {}) {
    if (!text(name)) throw new UiShellError('UI_UNKNOWN_VIEW', 'unknown view: ' + String(name));
    const entry = this.#contributions.get(name);
    if (!entry) throw new UiShellError('UI_UNKNOWN_VIEW', 'unknown view: ' + name);
    if (!this.#switches.isEnabled('ui.shell') || !this.#switches.isEnabled(entry.switchId)) return Object.freeze({ enabled: false, view: name, data: null, reason: 'disabled by feature switch' });
    if (!isPlainObject(options)) throw new UiShellError('UI_INVALID', 'view options must be an object');
    let data;
    try { data = this.#viewApi.getView(entry.view, { ...options }); }
    catch (error) { if (error && error.code === 'VIEW_INVALID') throw new UiShellError('UI_INVALID', error.message, { cause: error }); throw error; }
    return Object.freeze({ enabled: true, view: name, data });
  }

  registerContribution(definition) {
    if (!isPlainObject(definition)) throw new UiShellError('UI_INVALID', 'contribution must be an object');
    const c = { ...definition };
    for (const key of Object.keys(c)) if (!CONTRIBUTION_FIELDS.includes(key)) throw new UiShellError('UI_INVALID', 'unknown contribution field: ' + key);
    if (typeof c.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(c.id)) throw new UiShellError('UI_INVALID', 'contribution id must be kebab-case');
    if (!text(c.title)) throw new UiShellError('UI_INVALID', 'contribution title must be a non-empty string');
    if (!VIEW_NAMES.has(c.view)) throw new UiShellError('UI_INVALID', 'unknown contribution view: ' + String(c.view));
    if (!text(c.switchId)) throw new UiShellError('UI_INVALID', 'contribution needs a switchId');
    let registeredSwitch;
    try { registeredSwitch = this.#switches.get(c.switchId); } catch { throw new UiShellError('UI_INVALID', 'contribution switch is not registered: ' + c.switchId); }
    if (!registeredSwitch) throw new UiShellError('UI_INVALID', 'contribution switch is not registered: ' + c.switchId);
    if (this.#contributions.has(c.id)) throw new UiShellError('UI_CONTRIBUTION_CONFLICT', 'contribution already exists: ' + c.id);
    if (c.description !== undefined && typeof c.description !== 'string') throw new UiShellError('UI_INVALID', 'description must be a string');
    if (c.readOnly !== undefined && typeof c.readOnly !== 'boolean') throw new UiShellError('UI_INVALID', 'readOnly must be boolean');
    if (c.group !== undefined && c.group !== 'main' && c.group !== 'system') throw new UiShellError('UI_INVALID', 'contribution group must be main or system');
    if (c.entryKind !== undefined && c.entryKind !== 'tab' && c.entryKind !== 'standalone-entry') throw new UiShellError('UI_INVALID', 'contribution entryKind must be tab or standalone-entry');
    const entry = Object.freeze({ id: c.id, title: c.title, view: c.view, switchId: c.switchId, description: c.description ?? '', readOnly: c.readOnly ?? false, group: c.group ?? 'main', entryKind: c.entryKind ?? 'tab' });
    this.#contributions.set(entry.id, entry);
    return this.#describe(entry);
  }
}
