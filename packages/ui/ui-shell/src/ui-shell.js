// plan: K7a UI shell foundation. It owns the UI switch manifest and the contribution registry;
// every view request is gated here before the read-only View API is called. Rendering/DOM is K7b.
import { VIEW_API_METHODS } from 'engram-contracts';

export class UiShellError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'UiShellError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const UI_WORKBENCHES = Object.freeze([
  Object.freeze({ id: 'star-map', title: '知识地图 / 星图', view: 'starMap', switchId: 'ui.star-map', readOnly: true, description: 'Read-only theme and relation map.' }),
  Object.freeze({ id: 'knowledge-tree', title: '知识树', view: 'knowledgeTree', switchId: 'ui.knowledge-tree', readOnly: true, description: 'Theme/type knowledge tree.' }),
  Object.freeze({ id: 'inbox', title: '沉淀台', view: 'inbox', switchId: 'ui.inbox', readOnly: true, description: 'Review candidates and pending draft actions.' }),
  Object.freeze({ id: 'skill-manager', title: '技能管理', view: 'skillManager', switchId: 'ui.skill-manager', readOnly: true, description: 'Self-managed skills and lifecycle actions.' }),
  Object.freeze({ id: 'runtime-trace', title: '运行轨迹', view: 'runtimeTrace', switchId: 'ui.runtime-trace', readOnly: true, description: 'Governance runs and GAM outbox.' }),
  Object.freeze({ id: 'controls', title: '控制台', view: 'controls', switchId: 'ui.controls', readOnly: true, description: 'Feature switch manifest and enabled state.' }),
]);

function switchEntry(id, title, dependsOn, extra = {}) {
  return Object.freeze({ id, title, owner: 'ui-shell', default: extra.default ?? true, ...(dependsOn.length ? { dependsOn } : {}), effect: Object.freeze({ frontend: 'controls.' + id, backend: id + '.enabled' }) });
}
export const UI_SWITCHES = Object.freeze([
  switchEntry('ui.shell', 'UI shell', []),
  switchEntry('ui.star-map', 'Star map', ['ui.shell']),
  switchEntry('ui.knowledge-tree', 'Knowledge tree', ['ui.shell']),
  switchEntry('ui.inbox', 'Review inbox', ['ui.shell']),
  switchEntry('ui.skill-manager', 'Skill manager', ['ui.shell']),
  switchEntry('ui.runtime-trace', 'Runtime trace', ['ui.shell']),
  switchEntry('ui.controls', 'UI controls', ['ui.shell']),
  switchEntry('ui.star-map.labels', 'Star map labels', ['ui.star-map'], { default: false }),
  switchEntry('ui.star-map.layers', 'Star map layers', ['ui.star-map']),
  switchEntry('ui.star-map.relations', 'Star map relations', ['ui.star-map']),
  switchEntry('ui.star-map.motion', 'Star map motion', ['ui.star-map']),
  switchEntry('ui.star-map.breathing', 'Star map breathing', ['ui.star-map']),
  switchEntry('ui.star-map.stardust', 'Star map stardust', ['ui.star-map']),
]);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
const CONTRIBUTION_FIELDS = ['id', 'title', 'view', 'switchId', 'description', 'readOnly'];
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
    const entry = Object.freeze({ id: c.id, title: c.title, view: c.view, switchId: c.switchId, description: c.description ?? '', readOnly: c.readOnly ?? false });
    this.#contributions.set(entry.id, entry);
    return this.#describe(entry);
  }
}
