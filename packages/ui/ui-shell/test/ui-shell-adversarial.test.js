// plan: K7a ui-shell adversarial tests. Read-only against src. Covers the 15 UI switches and
// their dependency cascade, bootstrap/listContributions shapes and freezing, getView gating
// before every viewApi call (master + each workbench + labels flag), read-once options/definition
// snapshots, registerContribution validation/duplicates/custom views/unknown switches,
// plugin wiring and read-only behaviour against a live kernel.
// [DEFECT] marks a confirmed contract gap; it stays red until src or the contract is fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../../system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { viewApiPlugin } from '../../../system/view-api/src/index.js';
import { VIEW_API_METHODS } from 'engram-contracts';
import {
  UiShell, UiShellError, UI_SWITCHES, UI_WORKBENCHES, registerUiDefinition, uiShellPlugin, UI_SHELL_SERVICE,
} from '../src/index.js';

const uErr = (code) => (error) => error instanceof UiShellError && error.code === code;
const keys = (object) => Object.keys(object).sort();
const VIEWS = ['overview', 'starMap', 'knowledgeTree', 'inbox', 'skillManager', 'runtimeTrace', 'controls'];

const EXPECTED_WORKBENCHES = [
  { id: 'home', title: '概览', view: 'home', switchId: 'ui.home', group: 'main', entryKind: 'tab' },
  { id: 'star-map', title: '知识地图 / 星图', view: 'starMap', switchId: 'ui.star-map', group: 'main', entryKind: 'standalone-entry' },
  { id: 'knowledge-tree', title: '知识树', view: 'knowledgeTree', switchId: 'ui.knowledge-tree', group: 'main', entryKind: 'tab' },
  { id: 'inbox', title: '沉淀台', view: 'inbox', switchId: 'ui.inbox', group: 'main', entryKind: 'tab' },
  { id: 'skill-manager', title: '技能管理', view: 'skillManager', switchId: 'ui.skill-manager', group: 'main', entryKind: 'tab' },
  { id: 'runtime-trace', title: '运行轨迹', view: 'runtimeTrace', switchId: 'ui.runtime-trace', group: 'system', entryKind: 'tab' },
  { id: 'controls', title: '控制台', view: 'controls', switchId: 'ui.controls', group: 'system', entryKind: 'tab' },
];
const EXPECTED_SWITCH_DEFS = [
  ['ui.shell', true, undefined],
  ['ui.nav.mode', true, ['ui.shell']],
  ['ui.home', true, ['ui.shell']],
  ['ui.star-map', true, ['ui.shell']],
  ['ui.knowledge-tree', true, ['ui.shell']],
  ['ui.inbox', true, ['ui.shell']],
  ['ui.skill-manager', true, ['ui.shell']],
  ['ui.runtime-trace', true, ['ui.shell']],
  ['ui.controls', true, ['ui.shell']],
  ['ui.star-map.labels', false, ['ui.star-map']],
  ['ui.star-map.layers', true, ['ui.star-map']],
  ['ui.star-map.relations', true, ['ui.star-map']],
  ['ui.star-map.motion', true, ['ui.star-map']],
  ['ui.star-map.breathing', true, ['ui.star-map']],
  ['ui.star-map.stardust', true, ['ui.star-map']],
  ['ui.star-map.enter-motion', true, ['ui.star-map']],
  ['ui.star-map.lod', true, ['ui.star-map']],
];
const CONTRIBUTION_KEYS = ['description', 'enabled', 'entryKind', 'group', 'id', 'readOnly', 'switchId', 'title', 'view'];

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k7-adv-ui-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(memoryPackPlugin).whenReady();
  await kernel.plugin(viewApiPlugin).whenReady();
  await kernel.plugin(uiShellPlugin).whenReady();
  const env = { kernel, root, switches: kernel.ctx.get('featureSwitches'), views: kernel.ctx.get('viewApi'),
    memory: kernel.ctx.get('memoryPack'), graph: kernel.ctx.get('gamGraph'), governance: kernel.ctx.get('governance'),
    ui: kernel.ctx.get(UI_SHELL_SERVICE) };
  env.memory.capture({ text: 'first pending memory body', title: 'First Pending' });
  env.memory.capture({ text: 'second pending memory body', title: 'Second Pending', theme: 'work' });
  return env;
}
function spyOnViewApi(t, views) {
  const calls = [];
  const original = views.getView;
  views.getView = function (...args) { calls.push(args); return original.apply(this, args); };
  t.after(() => { views.getView = original; });
  return calls;
}

test('[REGRESSION] 17 UI switches: exact ids/titles/owners/defaults/dependencies/effects, hub registration, cascade and idempotent re-registration', async (t) => {
  const { switches } = await boot(t);
  assert.equal(UI_SWITCHES.length, 17);
  assert.equal(UI_WORKBENCHES.length, 7);
  assert.deepEqual(UI_SWITCHES.map((entry) => entry.id), EXPECTED_SWITCH_DEFS.map(([id]) => id));
  for (let index = 0; index < EXPECTED_SWITCH_DEFS.length; index += 1) {
    const [id, expectedDefault, expectedDepends] = EXPECTED_SWITCH_DEFS[index];
    const entry = UI_SWITCHES[index];
    assert.equal(entry.id, id);
    assert.equal(entry.owner, 'ui-shell');
    assert.equal(entry.default, expectedDefault, id + ' default');
    if (expectedDepends === undefined) assert.equal(entry.dependsOn, undefined, 'master omits dependsOn');
    else assert.deepEqual([...entry.dependsOn], expectedDepends, id + ' dependsOn');
    assert.deepEqual({ ...entry.effect }, { frontend: 'controls.' + id, backend: id + '.enabled' });
    assert.equal(typeof entry.title, 'string');
    assert.ok(entry.title.trim().length > 0);
    assert.ok(Object.isFrozen(entry));
    assert.ok(Object.isFrozen(entry.effect));
    const registered = switches.get(id);
    assert.ok(registered, id + ' must be registered in the hub');
    assert.equal(registered.title, entry.title);
    assert.equal(registered.owner, entry.owner);
    assert.equal(registered.default, entry.default);
    assert.deepEqual({ ...registered.effect }, { ...entry.effect });
    assert.deepEqual([...registered.dependsOn], expectedDepends ?? [], id + ' registered dependsOn');
  }
  assert.ok(Object.isFrozen(UI_SWITCHES));
  assert.ok(Object.isFrozen(UI_WORKBENCHES));
  for (const entry of UI_WORKBENCHES) assert.ok(Object.isFrozen(entry));
  assert.equal(new Set(UI_SWITCHES.map((entry) => entry.id)).size, 17);

  for (const [id, expectedDefault] of EXPECTED_SWITCH_DEFS) assert.equal(switches.isEnabled(id), expectedDefault, 'default effective ' + id);
  for (const id of ['ui.star-map.labels']) assert.equal(switches.isEnabled(id), false, 'labels default off');
  for (const id of ['ui.star-map.layers', 'ui.star-map.relations', 'ui.star-map.motion', 'ui.star-map.breathing', 'ui.star-map.stardust', 'ui.star-map.enter-motion', 'ui.star-map.lod']) assert.equal(switches.isEnabled(id), true, id + ' default on');

  // master off cascades to all 12 descendants
  switches.setEnabled('ui.shell', false);
  for (const [id] of EXPECTED_SWITCH_DEFS) assert.equal(switches.isEnabled(id), false, 'master off -> ' + id + ' off');
  switches.clearOverride('ui.shell');
  assert.equal(switches.isEnabled('ui.shell'), true);

  // each workbench off only disables itself and its own star-map flags
  for (const wb of EXPECTED_WORKBENCHES) {
    switches.setEnabled(wb.switchId, false);
    assert.equal(switches.isEnabled(wb.switchId), false);
    assert.equal(switches.isEnabled('ui.shell'), true);
    for (const other of EXPECTED_WORKBENCHES) {
      if (other.switchId === wb.switchId) continue;
      assert.equal(switches.isEnabled(other.switchId), true, wb.switchId + ' off must not affect ' + other.switchId);
    }
    if (wb.id === 'star-map') {
      for (const flag of ['ui.star-map.labels', 'ui.star-map.layers', 'ui.star-map.relations', 'ui.star-map.motion', 'ui.star-map.breathing', 'ui.star-map.stardust', 'ui.star-map.enter-motion', 'ui.star-map.lod']) {
        assert.equal(switches.isEnabled(flag), false, 'ui.star-map off -> ' + flag + ' off');
      }
    }
    switches.clearOverride(wb.switchId);
    assert.equal(switches.isEnabled(wb.switchId), true);
  }

  // the six front-end star-map flags are independent of the workbench and each other
  for (const flag of ['ui.star-map.layers', 'ui.star-map.relations', 'ui.star-map.motion', 'ui.star-map.breathing', 'ui.star-map.stardust']) {
    switches.setEnabled(flag, false);
    assert.equal(switches.isEnabled(flag), false);
    assert.equal(switches.isEnabled('ui.star-map'), true);
    switches.clearOverride(flag);
    assert.equal(switches.isEnabled(flag), true);
  }
  switches.setEnabled('ui.star-map.labels', true);
  assert.equal(switches.isEnabled('ui.star-map.labels'), true);
  assert.equal(switches.isEnabled('ui.star-map'), true);
  switches.clearOverride('ui.star-map.labels');
  assert.equal(switches.isEnabled('ui.star-map.labels'), false);

  // re-registering the identical definitions is idempotent
  assert.doesNotThrow(() => registerUiDefinition(switches));
  assert.doesNotThrow(() => registerUiDefinition(switches));
  assert.equal(switches.snapshot().filter((entry) => entry.owner === 'ui-shell').length, 17);

  // UI_WORKBENCHES consistency with contracts and switches
  assert.equal(new Set(UI_WORKBENCHES.map((entry) => entry.id)).size, 7);
  assert.equal(new Set(UI_WORKBENCHES.map((entry) => entry.switchId)).size, 7);
  for (const wb of UI_WORKBENCHES) {
    assert.equal(VIEW_API_METHODS.includes(wb.view), true, wb.view + ' must be a View API method');
    assert.notEqual(wb.view, 'getView');
    assert.ok(EXPECTED_SWITCH_DEFS.some(([id]) => id === wb.switchId));
    assert.equal(wb.readOnly, true);
    assert.equal(typeof wb.description, 'string');
    assert.ok(wb.description.trim().length > 0);
  }
  assert.deepEqual(UI_WORKBENCHES.map((entry) => ({ id: entry.id, title: entry.title, view: entry.view, switchId: entry.switchId, group: entry.group, entryKind: entry.entryKind })), EXPECTED_WORKBENCHES);
});

test('bootstrap/listContributions: complete switch manifest (other domains included), exact contribution mapping, enabled flags and frozen outer objects', async (t) => {
  const { ui, switches } = await boot(t);
  const bootstrap = ui.bootstrap();
  assert.deepEqual(keys(bootstrap), ['contributions', 'enabled', 'switchManifest', 'version']);
  assert.equal(bootstrap.enabled, true);
  assert.equal(bootstrap.version, 1);
  assert.equal(bootstrap.contributions.length, 7);
  assert.deepEqual(bootstrap.contributions.map((c) => c.id), EXPECTED_WORKBENCHES.map((wb) => wb.id));
  assert.deepEqual(bootstrap.contributions.map((c) => c.title), EXPECTED_WORKBENCHES.map((wb) => wb.title));
  assert.deepEqual(bootstrap.contributions.map((c) => c.view), EXPECTED_WORKBENCHES.map((wb) => wb.view));
  assert.deepEqual(bootstrap.contributions.map((c) => c.switchId), EXPECTED_WORKBENCHES.map((wb) => wb.switchId));
  for (const contribution of bootstrap.contributions) {
    assert.deepEqual(keys(contribution), CONTRIBUTION_KEYS);
    assert.equal(contribution.enabled, true);
    assert.equal(contribution.readOnly, true);
    assert.equal(typeof contribution.description, 'string');
    assert.ok(contribution.description.length > 0);
    assert.ok(Object.isFrozen(contribution));
  }
  assert.ok(Object.isFrozen(bootstrap));
  assert.ok(Object.isFrozen(bootstrap.contributions));
  assert.ok(Object.isFrozen(bootstrap.switchManifest));

  const snapshot = switches.snapshot();
  assert.deepEqual(bootstrap.switchManifest, snapshot, 'switchManifest is the full hub snapshot');
  assert.ok(bootstrap.switchManifest.length >= 17);
  assert.equal(bootstrap.switchManifest.filter((entry) => entry.owner === 'ui-shell').length, 17);
  assert.ok(bootstrap.switchManifest.some((entry) => entry.id === 'memory.pack' && entry.owner === 'memory-pack'), 'other domains stay visible');
  const labels = bootstrap.switchManifest.find((entry) => entry.id === 'ui.star-map.labels');
  assert.equal(labels.default, false);
  assert.equal(labels.enabled, false);
  assert.equal(labels.override, null);

  // mutating a returned manifest entry must not leak back into the hub
  labels.enabled = true;
  labels.override = true;
  assert.deepEqual(switches.snapshot(), snapshot, 'manifest entries are snapshot copies');
  assert.equal(switches.isEnabled('ui.star-map.labels'), false);
  assert.deepEqual(ui.bootstrap().switchManifest, snapshot);

  // fresh arrays / fresh described entries per call, listContributions order stays builtin order
  const listed = ui.listContributions();
  assert.deepEqual(listed, bootstrap.contributions);
  assert.notEqual(listed, ui.listContributions());
  assert.notEqual(listed[0], ui.listContributions()[0]);
  listed.length = 0;
  assert.equal(ui.listContributions().length, 7, 'caller mutating the returned list cannot shrink the registry');

  // one workbench off: only its contribution loses enabled
  switches.setEnabled('ui.inbox', false);
  const inboxOff = ui.bootstrap();
  assert.equal(inboxOff.enabled, true);
  assert.deepEqual(inboxOff.contributions.map((c) => [c.id, c.enabled]), [
    ['home', true], ['star-map', true], ['knowledge-tree', true], ['inbox', false], ['skill-manager', true], ['runtime-trace', true], ['controls', true],
  ]);
  assert.equal(inboxOff.switchManifest.find((entry) => entry.id === 'ui.inbox').enabled, false);
  assert.equal(inboxOff.switchManifest.find((entry) => entry.id === 'ui.inbox').override, false);
  assert.equal(ui.listContributions().find((c) => c.id === 'inbox').enabled, false);
  switches.clearOverride('ui.inbox');
  assert.equal(ui.listContributions().find((c) => c.id === 'inbox').enabled, true);

  // master off: bootstrap enabled false, every contribution false, manifest still complete
  switches.setEnabled('ui.shell', false);
  const masterOff = ui.bootstrap();
  assert.equal(masterOff.enabled, false);
  assert.equal(masterOff.contributions.length, 7);
  assert.ok(masterOff.contributions.every((c) => c.enabled === false));
  assert.ok(ui.listContributions().every((c) => c.enabled === false));
  assert.equal(masterOff.switchManifest.length, snapshot.length);
  assert.equal(masterOff.switchManifest.find((entry) => entry.id === 'ui.shell').enabled, false);
  const labelsStillOff = masterOff.switchManifest.find((entry) => entry.id === 'ui.star-map.labels');
  assert.equal(labelsStillOff.enabled, false);
  assert.equal(labelsStillOff.default, false);
  switches.clearOverride('ui.shell');
  assert.equal(ui.bootstrap().enabled, true);
  assert.ok(ui.listContributions().every((c) => c.enabled === true));
});

test('getView gates master and every workbench before viewApi: disabled -> frozen {enabled:false,view,data:null,reason} with zero calls; labels flag never gates star-map', async (t) => {
  const { ui, switches, views, graph, governance } = await boot(t);
  const calls = spyOnViewApi(t, views);
  calls.length = 0;

  for (const wb of EXPECTED_WORKBENCHES) {
    switches.clearOverride(wb.switchId);
    calls.length = 0;
    const options = wb.view === 'inbox' ? { limit: 1 } : undefined;
    const allowed = options === undefined ? ui.getView(wb.id) : ui.getView(wb.id, options);
    assert.deepEqual(keys(allowed), ['data', 'enabled', 'view'], wb.id + ' allowed keys');
    assert.equal(allowed.enabled, true);
    assert.equal(allowed.view, wb.id, 'view field is the contribution id');
    assert.ok(allowed.data && typeof allowed.data === 'object');
    assert.ok(typeof allowed.data.generatedAt === 'string');
    assert.equal(Object.isFrozen(allowed), true);
    assert.equal(calls.length, 1, wb.id + ' enabled must call viewApi once');
    assert.equal(calls[0][0], wb.view, wb.id + ' maps to viewApi view ' + wb.view);
    if (wb.view === 'inbox') {
      assert.equal(calls[0][1].limit, 1);
      assert.equal(allowed.data.items.length, 1);
      assert.equal(allowed.data.total, 2);
    }
    checks: {
      if (wb.view === 'inbox') assert.ok(Array.isArray(allowed.data.items));
      if (wb.view === 'starMap') assert.ok(Array.isArray(allowed.data.nodes));
      if (wb.view === 'knowledgeTree') assert.ok(Array.isArray(allowed.data.themes));
      if (wb.view === 'skillManager') assert.ok(Array.isArray(allowed.data.items));
      if (wb.view === 'runtimeTrace') assert.ok(Array.isArray(allowed.data.runs));
      if (wb.view === 'controls') assert.ok(Array.isArray(allowed.data.switches));
      if (wb.view === 'home') assert.ok(Array.isArray(allowed.data.todos.items));
    }

    switches.setEnabled(wb.switchId, false);
    calls.length = 0;
    const blocked = ui.getView(wb.id);
    assert.deepEqual(keys(blocked), ['data', 'enabled', 'reason', 'view'], wb.id + ' disabled keys');
    assert.equal(blocked.enabled, false);
    assert.equal(blocked.view, wb.id);
    assert.equal(blocked.data, null);
    assert.equal(typeof blocked.reason, 'string');
    assert.ok(blocked.reason.length > 0);
    assert.equal(Object.isFrozen(blocked), true);
    assert.equal(calls.length, 0, wb.id + ' disabled must not call viewApi');
    let reads = 0;
    const getterOptions = { get limit() { reads += 1; return 1; } };
    const blockedWithOptions = ui.getView(wb.id, getterOptions);
    assert.equal(blockedWithOptions.enabled, false);
    assert.equal(reads, 0, 'disabled getView must not even read options');
    assert.equal(calls.length, 0);

    switches.clearOverride(wb.switchId);
    calls.length = 0;
    assert.equal(ui.getView(wb.id).enabled, true);
    assert.equal(calls.length, 1);
  }

  // only the disabled workbench is blocked while siblings are still served
  switches.setEnabled('ui.knowledge-tree', false);
  calls.length = 0;
  assert.equal(ui.getView('knowledge-tree').enabled, false);
  assert.equal(ui.getView('inbox').enabled, true);
  assert.equal(ui.getView('star-map').enabled, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((args) => args[0]), ['inbox', 'starMap']);
  switches.clearOverride('ui.knowledge-tree');

  // star-map labels default false, yet star-map itself must stay served
  assert.equal(switches.isEnabled('ui.star-map.labels'), false);
  calls.length = 0;
  const starMap = ui.getView('star-map');
  assert.equal(starMap.enabled, true);
  assert.ok(Array.isArray(starMap.data.nodes));
  assert.equal(calls.length, 1);
  switches.setEnabled('ui.star-map.labels', true);
  calls.length = 0;
  assert.equal(ui.getView('star-map').enabled, true);
  assert.equal(calls.length, 1);
  switches.clearOverride('ui.star-map.labels');

  // master off blocks all seven with zero viewApi calls
  switches.setEnabled('ui.shell', false);
  calls.length = 0;
  for (const wb of EXPECTED_WORKBENCHES) {
    const blocked = ui.getView(wb.id);
    assert.equal(blocked.enabled, false, wb.id + ' blocked by master');
    assert.equal(blocked.data, null);
    assert.equal(blocked.view, wb.id);
  }
  assert.equal(calls.length, 0, 'master off must not call viewApi for any workbench');
  assert.ok(ui.listContributions().every((c) => c.enabled === false));
  switches.clearOverride('ui.shell');

  // enabled reads leave switches, graph and governance untouched
  const before = JSON.stringify([switches.snapshot(), graph.listNodes({}), graph.listEdges({}), graph.listOutbox({}), governance.listRuns({})]);
  for (const wb of EXPECTED_WORKBENCHES) ui.getView(wb.id);
  ui.getView('inbox', { limit: 1 });
  assert.equal(JSON.stringify([switches.snapshot(), graph.listNodes({}), graph.listEdges({}), graph.listOutbox({}), governance.listRuns({})]), before);
});

test('getView rejects unknown names and non-plain options before calling viewApi and snapshots options/arguments exactly once', async (t) => {
  const { ui, views } = await boot(t);
  const calls = spyOnViewApi(t, views);
  calls.length = 0;

  for (const unknown of ['', ' ', 'starMap', 'getView', 'STAR-MAP', 'star-map ', 'nope', 'toString', 'constructor', '__proto__', 'hasOwnProperty',
    'valueOf', null, undefined, 0, 42, true, {}, [], new String('inbox'), () => 'inbox']) {
    assert.throws(() => ui.getView(unknown), uErr('UI_UNKNOWN_VIEW'), 'unknown name ' + String(unknown));
  }
  assert.equal(calls.length, 0, 'unknown names must not reach viewApi');

  for (const bad of [null, [], 'x', 5, true, new Date(), () => {}]) {
    assert.throws(() => ui.getView('inbox', bad), uErr('UI_INVALID'), 'non-plain options ' + Object.prototype.toString.call(bad));
  }
  assert.equal(calls.length, 0, 'invalid option shape is rejected by ui-shell before viewApi');

  let reads = 0;
  const options = { get limit() { reads += 1; return 1; } };
  const result = ui.getView('inbox', options);
  assert.equal(reads, 1, 'ui-shell must snapshot options exactly once');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'inbox');
  assert.notEqual(calls[0][1], options, 'viewApi receives a copied options object');
  assert.deepEqual(calls[0][1], { limit: 1 });
  assert.equal(result.enabled, true);
  assert.equal(result.data.items.length, 1);
  assert.equal(result.data.total, 2);
  assert.equal(reads, 1, 'no later read of the caller getter');

  // null-prototype options are plain per isPlainObject and pass through as a copy
  const nullProto = Object.assign(Object.create(null), { limit: 1 });
  const viaNullProto = ui.getView('inbox', nullProto);
  assert.equal(viaNullProto.enabled, true);
  assert.equal(viaNullProto.data.items.length, 1);

  // options with only unknown keys reach viewApi and are rejected there (error identity is the [DEFECT] below)
  calls.length = 0;
  assert.throws(() => ui.getView('inbox', { bogus: true }));
  assert.equal(calls.length, 1);
});

test('[REGRESSION] invalid option content surfaces as the README-promised UiShellError UI_INVALID (was [DEFECT]: ViewApiError VIEW_INVALID escaped)', async (t) => {
  // README ("getView"): "Unknown name -> UI_UNKNOWN_VIEW; invalid options -> UI_INVALID."
  // Options like {limit: 0}, {limit: '1'} or {bogus: true} are invalid options; ui-shell maps
  // ViewApiError(VIEW_INVALID) to UiShellError(UI_INVALID).
  const { ui } = await boot(t);
  for (const [name, options] of [['inbox', { limit: 0 }], ['inbox', { limit: '1' }], ['inbox', { bogus: true }], ['star-map', { limit: 1 }]]) {
    let thrown;
    try { ui.getView(name, options); } catch (error) { thrown = error; }
    assert.ok(thrown instanceof UiShellError && thrown.code === 'UI_INVALID',
      'getView(' + name + ', ' + JSON.stringify(options) + ') must throw UiShellError UI_INVALID; got ' + (thrown && thrown.name) + ' ' + (thrown && thrown.code));
  }
});

test('registerContribution validates every field, rejects unknown fields/switches/views and duplicates, and leaves the registry untouched on failure', async (t) => {
  const { ui, switches } = await boot(t);
  const base = { id: 'custom-map', title: 'Custom Map', view: 'starMap', switchId: 'ui.star-map' };
  const count = () => ui.listContributions().length;
  assert.equal(count(), 7);
  assert.deepEqual(Object.keys(base).sort(), ['id', 'switchId', 'title', 'view']);

  const invalidDefinitions = [
    null, undefined, [], 'x', 5, true, new Date(),
    { ...base, extra: 1 },
    { ...base, id: undefined }, { ...base, id: null }, { ...base, id: 7 }, { ...base, id: '' }, { ...base, id: 'a' }, { ...base, id: 'Bad ID' },
    { ...base, id: 'custom_map' }, { ...base, id: 'Custom-map' }, { ...base, id: '-custom' }, { ...base, id: 'custom map' }, { ...base, id: 'a'.repeat(65) },
    { ...base, title: undefined }, { ...base, title: '' }, { ...base, title: '   ' }, { ...base, title: 5 },
    { ...base, view: undefined }, { ...base, view: '' }, { ...base, view: 'getView' }, { ...base, view: 'doesNotExist' }, { ...base, view: 5 },
    { ...base, switchId: undefined }, { ...base, switchId: '' }, { ...base, switchId: 'no.such.switch' }, { ...base, switchId: 5 },
    { ...base, description: 5 }, { ...base, description: null },
    { ...base, readOnly: 'yes' }, { ...base, readOnly: 1 },
    { ...base, group: 'x' }, { ...base, group: '' }, { ...base, group: 5 }, { ...base, group: null },
    { ...base, entryKind: 'x' }, { ...base, entryKind: '' }, { ...base, entryKind: 5 }, { ...base, entryKind: null },
  ];
  for (const definition of invalidDefinitions) {
    assert.throws(() => ui.registerContribution(definition), uErr('UI_INVALID'), 'invalid definition ' + JSON.stringify(definition));
    assert.equal(count(), 7, 'failed registration must not change the registry');
  }
  assert.deepEqual(ui.listContributions().map((c) => c.id), EXPECTED_WORKBENCHES.map((wb) => wb.id));

  // collisions with the seven built-ins
  for (const builtin of EXPECTED_WORKBENCHES) {
    assert.throws(() => ui.registerContribution({ ...base, id: builtin.id }), uErr('UI_CONTRIBUTION_CONFLICT'), 'builtin collision ' + builtin.id);
  }
  assert.equal(count(), 7);

  const definition = { ...base, description: 'custom view', readOnly: true };
  const added = ui.registerContribution(definition);
  assert.deepEqual(keys(added), CONTRIBUTION_KEYS);
  assert.deepEqual(added, { id: 'custom-map', title: 'Custom Map', view: 'starMap', switchId: 'ui.star-map', description: 'custom view', readOnly: true, group: 'main', entryKind: 'tab', enabled: true });
  assert.equal(Object.isFrozen(added), true);
  assert.equal(count(), 8);
  assert.deepEqual(ui.listContributions().map((c) => c.id), [...EXPECTED_WORKBENCHES.map((wb) => wb.id), 'custom-map']);

  // duplicate custom ids conflict, even with different fields
  assert.throws(() => ui.registerContribution({ ...base, id: 'custom-map' }), uErr('UI_CONTRIBUTION_CONFLICT'));
  assert.throws(() => ui.registerContribution({ ...base, id: 'custom-map', title: 'Other', view: 'overview', switchId: 'ui.controls' }), uErr('UI_CONTRIBUTION_CONFLICT'));
  assert.equal(count(), 8);
  assert.equal(ui.listContributions()[7].title, 'Custom Map');

  // the definition was copied: later mutation does not leak into the registry
  definition.title = 'Mutated Title';
  definition.switchId = 'ui.inbox';
  definition.readOnly = false;
  definition.view = 'controls';
  const stored = ui.listContributions().find((c) => c.id === 'custom-map');
  assert.equal(stored.title, 'Custom Map');
  assert.equal(stored.switchId, 'ui.star-map');
  assert.equal(stored.readOnly, true);
  assert.equal(stored.view, 'starMap');

  // optional description/readOnly default to '' and false; explicit false is kept
  const minimal = ui.registerContribution({ id: 'minimal-view', title: 'Minimal', view: 'controls', switchId: 'ui.controls', readOnly: false });
  assert.equal(minimal.description, '');
  assert.equal(minimal.readOnly, false);
  assert.equal(minimal.enabled, true);
  assert.equal(minimal.group, 'main');
  assert.equal(minimal.entryKind, 'tab');
  const explicitMeta = ui.registerContribution({ id: 'meta-view', title: 'Meta View', view: 'home', switchId: 'ui.home', group: 'system', entryKind: 'standalone-entry' });
  assert.equal(explicitMeta.group, 'system');
  assert.equal(explicitMeta.entryKind, 'standalone-entry');
  assert.equal(ui.listContributions().find((c) => c.id === 'meta-view').group, 'system');

  // definition getters are read exactly once while snapshotting
  let reads = 0;
  const getterDefinition = {
    get id() { reads += 1; return 'getter-view'; },
    get title() { reads += 1; return 'Getter View'; },
    get view() { reads += 1; return 'knowledgeTree'; },
    get switchId() { reads += 1; return 'ui.knowledge-tree'; },
  };
  const getterAdded = ui.registerContribution(getterDefinition);
  assert.equal(reads, 4, 'each definition getter read once');
  assert.equal(getterAdded.id, 'getter-view');
  assert.equal(getterAdded.title, 'Getter View');
  assert.equal(ui.listContributions().find((c) => c.id === 'getter-view').view, 'knowledgeTree');
});

test('registerContribution custom views: every View API method works through getView, switch gating applies, default-false and non-UI switches gate, registering while master off', async (t) => {
  const { ui, switches, views } = await boot(t);
  const calls = spyOnViewApi(t, views);
  const custom = [
    { id: 'custom-home', title: 'Custom Home', view: 'home', switchId: 'ui.home' },
    { id: 'custom-overview', title: 'Custom Overview', view: 'overview', switchId: 'ui.controls' },
    { id: 'custom-starmap', title: 'Custom Star Map', view: 'starMap', switchId: 'ui.star-map' },
    { id: 'custom-tree', title: 'Custom Tree', view: 'knowledgeTree', switchId: 'ui.knowledge-tree' },
    { id: 'custom-inbox', title: 'Custom Inbox', view: 'inbox', switchId: 'ui.inbox' },
    { id: 'custom-skills', title: 'Custom Skills', view: 'skillManager', switchId: 'ui.skill-manager' },
    { id: 'custom-trace', title: 'Custom Trace', view: 'runtimeTrace', switchId: 'ui.runtime-trace' },
    { id: 'custom-controls', title: 'Custom Controls', view: 'controls', switchId: 'ui.controls' },
  ];
  for (const definition of custom) {
    const added = ui.registerContribution(definition);
    assert.equal(added.enabled, true, definition.id + ' enabled by default');
    assert.equal(added.view, definition.view);
    assert.equal(added.switchId, definition.switchId);
  }
  const expectedIds = [...EXPECTED_WORKBENCHES.map((wb) => wb.id), ...custom.map((c) => c.id)];
  assert.deepEqual(ui.listContributions().map((c) => c.id), expectedIds, 'custom entries appended in registration order');
  assert.deepEqual(ui.bootstrap().contributions.map((c) => c.id), expectedIds);
  assert.deepEqual(ui.listContributions().slice(7).map((c) => c.enabled), custom.map(() => true));

  const expectedDataKey = { home: 'todos', overview: 'totalNodes', starMap: 'nodes', knowledgeTree: 'themes', inbox: 'items',
    skillManager: 'items', runtimeTrace: 'runs', controls: 'switches' };
  for (const definition of custom) {
    calls.length = 0;
    const options = definition.view === 'inbox' ? { limit: 1 } : undefined;
    const result = options === undefined ? ui.getView(definition.id) : ui.getView(definition.id, options);
    assert.deepEqual(keys(result), ['data', 'enabled', 'view']);
    assert.equal(result.enabled, true);
    assert.equal(result.view, definition.id, 'response view is the contribution id');
    assert.equal(Object.hasOwn(result.data, expectedDataKey[definition.view]), true, definition.id + ' data from ' + definition.view);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], definition.view, definition.id + ' dispatches to ' + definition.view);
    if (definition.view === 'overview') assert.equal(result.data.totalNodes, 2);
    if (definition.view === 'inbox') {
      assert.equal(calls[0][1].limit, 1);
      assert.equal(result.data.total, 2);
      assert.equal(result.data.items.length, 1);
    }
  }

  // a custom contribution gated by a default-false front-end flag is disabled until the flag is on
  assert.equal(switches.isEnabled('ui.star-map.labels'), false);
  const labelsAdded = ui.registerContribution({ id: 'custom-labels', title: 'Labels View', view: 'starMap', switchId: 'ui.star-map.labels' });
  assert.equal(labelsAdded.enabled, false);
  assert.equal(ui.listContributions().find((c) => c.id === 'custom-labels').enabled, false);
  assert.equal(ui.bootstrap().contributions.find((c) => c.id === 'custom-labels').enabled, false);
  calls.length = 0;
  const labelsBlocked = ui.getView('custom-labels');
  assert.equal(labelsBlocked.enabled, false);
  assert.equal(labelsBlocked.view, 'custom-labels');
  assert.equal(labelsBlocked.data, null);
  assert.equal(calls.length, 0);
  switches.setEnabled('ui.star-map.labels', true);
  calls.length = 0;
  const labelsAllowed = ui.getView('custom-labels');
  assert.equal(labelsAllowed.enabled, true);
  assert.equal(labelsAllowed.view, 'custom-labels');
  assert.ok(Array.isArray(labelsAllowed.data.nodes));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'starMap');
  assert.equal(ui.listContributions().find((c) => c.id === 'custom-labels').enabled, true);
  switches.clearOverride('ui.star-map.labels');

  // a custom contribution may gate on a registered switch from another domain
  const memoryAdded = ui.registerContribution({ id: 'custom-memory', title: 'Memory Inbox', view: 'inbox', switchId: 'memory.pack' });
  assert.equal(memoryAdded.enabled, true);
  assert.equal(ui.getView('custom-memory').enabled, true);
  switches.setEnabled('memory.pack', false);
  calls.length = 0;
  const memoryBlocked = ui.getView('custom-memory');
  assert.equal(memoryBlocked.enabled, false);
  assert.equal(memoryBlocked.data, null);
  assert.equal(calls.length, 0);
  assert.equal(ui.listContributions().find((c) => c.id === 'custom-memory').enabled, false);
  switches.clearOverride('memory.pack');
  assert.equal(ui.listContributions().find((c) => c.id === 'custom-memory').enabled, true);

  // registering while the master switch is off yields a currently-disabled entry that lights up later
  switches.setEnabled('ui.shell', false);
  const offAdded = ui.registerContribution({ id: 'custom-off', title: 'Off Custom', view: 'controls', switchId: 'ui.controls' });
  assert.equal(offAdded.enabled, false);
  calls.length = 0;
  assert.equal(ui.getView('custom-off').enabled, false);
  assert.equal(calls.length, 0);
  assert.equal(ui.bootstrap().enabled, false);
  assert.equal(ui.bootstrap().contributions.find((c) => c.id === 'custom-off').enabled, false);
  switches.clearOverride('ui.shell');
  calls.length = 0;
  const onAgain = ui.getView('custom-off');
  assert.equal(onAgain.enabled, true);
  assert.ok(Array.isArray(onAgain.data.switches));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'controls');
});

test('plugin wiring, constructor validation and read-only behaviour: uiShellPlugin injects viewApi+featureSwitches, exposes uiShell and leaves switches/GAM untouched', async (t) => {
  const { ui, views, switches, graph, governance, kernel } = await boot(t);
  assert.equal(uiShellPlugin.name, 'ui-shell');
  assert.deepEqual([...uiShellPlugin.inject], ['viewApi', 'featureSwitches']);
  assert.equal(typeof uiShellPlugin.apply, 'function');
  assert.equal(UI_SHELL_SERVICE, 'uiShell');
  assert.ok(ui instanceof UiShell);
  assert.equal(kernel.ctx.get('uiShell'), ui);
  assert.equal(kernel.ctx.get('viewApi'), views);
  assert.equal(typeof views.getView, 'function');
  // view-api is reachable only through its read surface (no DB handle on the UiShell instance)
  assert.deepEqual(Object.keys(ui).sort(), []);

  const before = JSON.stringify([switches.snapshot(), graph.listNodes({}), graph.listEdges({}), graph.listOutbox({}), governance.listRuns({})]);
  ui.bootstrap();
  ui.listContributions();
  for (const wb of ui.listContributions()) ui.getView(wb.id);
  ui.getView('inbox', { limit: 1 });
  assert.throws(() => ui.registerContribution({ id: 'bad-view', title: 'Bad', view: 'nope', switchId: 'ui.inbox' }), uErr('UI_INVALID'));
  assert.throws(() => ui.registerContribution({ id: 'inbox', title: 'Dup', view: 'inbox', switchId: 'ui.inbox' }), uErr('UI_CONTRIBUTION_CONFLICT'));
  assert.equal(JSON.stringify([switches.snapshot(), graph.listNodes({}), graph.listEdges({}), graph.listOutbox({}), governance.listRuns({})]), before,
    'bootstrap/list/getView/failed registrations must not mutate hub, graph, outbox or governance');

  // successful registration only changes the in-memory registry, never the hub or GAM
  const switchesBefore = JSON.stringify(switches.snapshot());
  ui.registerContribution({ id: 'custom-readonly', title: 'Custom Readonly', view: 'controls', switchId: 'ui.controls' });
  assert.equal(JSON.stringify(switches.snapshot()), switchesBefore);
  assert.equal(JSON.stringify([graph.listNodes({}), graph.listEdges({}), graph.listOutbox({}), governance.listRuns({})]),
    JSON.stringify(JSON.parse(before).slice(1)));

  // constructor validation uses UI_INVALID
  const viewApiStub = { getView: () => ({}) };
  const switchesStub = { isEnabled: () => true, snapshot: () => [] };
  assert.throws(() => new UiShell({}), uErr('UI_INVALID'));
  assert.throws(() => new UiShell({ viewApi: viewApiStub }), uErr('UI_INVALID'));
  assert.throws(() => new UiShell({ switches: switchesStub }), uErr('UI_INVALID'));
  assert.throws(() => new UiShell({ viewApi: { getView: 1 }, switches: switchesStub }), uErr('UI_INVALID'));
  assert.throws(() => new UiShell({ viewApi: viewApiStub, switches: { isEnabled: () => true } }), uErr('UI_INVALID'));
  assert.doesNotThrow(() => new UiShell({ viewApi: viewApiStub, switches: switchesStub }));
});
