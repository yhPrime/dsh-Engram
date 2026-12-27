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
import { UiShellError, UI_SWITCHES, UI_WORKBENCHES, UI_SHELL_SERVICE, uiShellPlugin, registerUiDefinition } from '../src/index.js';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k7-ui-'));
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
  return { kernel, root, switches: kernel.ctx.get('featureSwitches'), views: kernel.ctx.get('viewApi'), memory: kernel.ctx.get('memoryPack'), ui: kernel.ctx.get(UI_SHELL_SERVICE) };
}
function uErr(code) { return (error) => error instanceof UiShellError && error.code === code; }

test('ui-shell registers 17 UI switches with dependencies/defaults and is idempotent', async (t) => {
  const { switches } = await boot(t);
  assert.equal(UI_SWITCHES.length, 17);
  assert.equal(UI_WORKBENCHES.length, 7);
  for (const sw of UI_SWITCHES) assert.ok(switches.get(sw.id), sw.id);
  assert.equal(switches.isEnabled('ui.shell'), true);
  assert.equal(switches.isEnabled('ui.star-map.labels'), false, 'labels default off');
  for (const id of ['ui.star-map.layers', 'ui.star-map.relations', 'ui.star-map.motion', 'ui.star-map.breathing', 'ui.star-map.stardust', 'ui.star-map.enter-motion', 'ui.star-map.lod']) assert.equal(switches.isEnabled(id), true);
  switches.setEnabled('ui.shell', false);
  assert.equal(switches.isEnabled('ui.inbox'), false, 'master cascade');
  assert.equal(switches.isEnabled('ui.star-map.labels'), false);
  switches.setEnabled('ui.shell', true);
  assert.doesNotThrow(() => registerUiDefinition(switches));
  assert.equal(UI_SWITCHES.length, 17);
});

test('bootstrap exposes seven workbenches and the full switch manifest; contributions are switch-gated and frozen', async (t) => {
  const { ui, switches, views } = await boot(t);
  const initial = ui.bootstrap();
  assert.equal(initial.enabled, true); assert.equal(initial.version, 1); assert.equal(initial.contributions.length, 7);
  assert.deepEqual(initial.contributions.map((c) => c.id), ['home', 'star-map', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls']);
  assert.ok(initial.contributions.every((c) => c.enabled === true));
  assert.ok(initial.switchManifest.some((sw) => sw.id === 'ui.star-map.labels'));
  assert.ok(initial.switchManifest.some((sw) => sw.id === 'memory.pack'));
  assert.equal(Object.isFrozen(initial), true);
  let calls = 0; const original = views.getView.bind(views); views.getView = (...args) => { calls += 1; return original(...args); };
  switches.setEnabled('ui.inbox', false);
  const blocked = ui.getView('inbox');
  assert.equal(blocked.enabled, false); assert.equal(blocked.data, null); assert.equal(calls, 0);
  switches.setEnabled('ui.inbox', true);
  const allowed = ui.getView('inbox');
  assert.equal(allowed.enabled, true); assert.equal(calls, 1); assert.ok(Array.isArray(allowed.data.items));
  switches.setEnabled('ui.shell', false);
  assert.equal(ui.bootstrap().enabled, false);
  assert.ok(ui.listContributions().every((c) => c.enabled === false));
  assert.equal(ui.getView('inbox').enabled, false);
  switches.setEnabled('ui.shell', true);
});

test('ui.home gates the home workbench: off returns the disabled DTO without calling viewApi, ui.shell cascades, other switches unchanged', async (t) => {
  const { ui, switches, views } = await boot(t);
  const homeSwitch = switches.get('ui.home');
  assert.equal(homeSwitch.owner, 'ui-shell'); assert.equal(homeSwitch.title, '概览');
  assert.equal(homeSwitch.group, '界面与星图/工作台'); assert.equal(homeSwitch.default, true);
  assert.deepEqual(homeSwitch.dependsOn, ['ui.shell']);
  assert.equal(UI_SWITCHES.length, 17);
  assert.equal(UI_SWITCHES.filter((sw) => sw.group.startsWith('界面与星图')).length, 17);
  const before = switches.snapshot().filter((sw) => sw.id !== 'ui.home').map((sw) => JSON.stringify({ ...sw }));
  let calls = 0; const original = views.getView.bind(views); views.getView = (...args) => { calls += 1; return original(...args); };
  switches.setEnabled('ui.home', false);
  assert.deepEqual(ui.getView('home'), { enabled: false, view: 'home', data: null, reason: 'disabled by feature switch' });
  assert.equal(calls, 0, 'disabled home never calls viewApi');
  switches.setEnabled('ui.home', true);
  const allowed = ui.getView('home');
  assert.equal(allowed.enabled, true); assert.equal(allowed.view, 'home'); assert.ok(Array.isArray(allowed.data.todos.items)); assert.equal(calls, 1);
  const after = switches.snapshot().filter((sw) => sw.id !== 'ui.home').map((sw) => JSON.stringify({ ...sw }));
  assert.deepEqual(after, before, 'the other 16 switches stay field-for-field unchanged');
  switches.setEnabled('ui.shell', false);
  assert.equal(switches.isEnabled('ui.home'), false, 'ui.shell=false cascades to ui.home');
  assert.equal(ui.getView('home').enabled, false);
  assert.equal(calls, 1, 'cascade does not call viewApi');
  switches.setEnabled('ui.shell', true);
});

test('registerContribution validates and adds a switch-gated workbench; unknown views and conflicts fail', async (t) => {
  const { ui, switches } = await boot(t);
  const added = ui.registerContribution({ id: 'custom-map', title: 'Custom Map', view: 'starMap', switchId: 'ui.star-map', description: 'custom view' });
  assert.equal(added.id, 'custom-map'); assert.equal(added.enabled, true);
  assert.equal(ui.listContributions().length, 8);
  assert.equal(ui.getView('custom-map').enabled, true);
  assert.throws(() => ui.registerContribution({ id: 'custom-map', title: 'Again', view: 'starMap', switchId: 'ui.star-map' }), uErr('UI_CONTRIBUTION_CONFLICT'));
  assert.throws(() => ui.registerContribution({ id: 'star-map', title: 'Collision', view: 'starMap', switchId: 'ui.star-map' }), uErr('UI_CONTRIBUTION_CONFLICT'));
  assert.throws(() => ui.registerContribution({ id: 'x-view', title: 'X', view: 'doesNotExist', switchId: 'ui.star-map' }), uErr('UI_INVALID'));
  assert.throws(() => ui.registerContribution({ id: 'x-switch', title: 'X', view: 'starMap', switchId: 'no.such.switch' }), uErr('UI_INVALID'));
  assert.throws(() => ui.registerContribution({ id: 'Bad ID', title: 'X', view: 'starMap', switchId: 'ui.star-map' }), uErr('UI_INVALID'));
  assert.throws(() => ui.getView('unknown-view'), uErr('UI_UNKNOWN_VIEW'));
  switches.setEnabled('ui.star-map', false);
  assert.equal(ui.listContributions().find((c) => c.id === 'custom-map').enabled, false);
  assert.equal(ui.getView('custom-map').enabled, false);
});
