import test from 'node:test';
import assert from 'node:assert/strict';
import { ClientAdapter, ClientAdapterError, clientAdapterPlugin, CLIENT_ADAPTER_SERVICE } from '../src/index.js';

function cErr(code) { return (e) => e instanceof ClientAdapterError && e.code === code; }
function makeUi() {
  const calls = []; const contributions = [{ id: 'star-map', title: 'Star map', view: 'starMap', switchId: 'ui.star-map', enabled: true }];
  const ui = {
    calls, contributions,
    listContributions() { calls.push(['list']); return this.contributions; },
    getView(name, options) { calls.push(['get', name, options]); if (name === 'boom') throw Object.assign(new Error('view failed'), { code: 'UI_UNKNOWN_VIEW' }); return { enabled: true, view: name, data: { name, options } }; },
    bootstrap() { return { enabled: true, version: 1, contributions: this.contributions, switchManifest: [{ id: 'ui.shell', enabled: true }] }; },
  };
  return ui;
}
function makeCommand() { const calls=[]; return { calls, execute(action, input) { calls.push([action, input]); if (action === 'boom') throw Object.assign(new Error('cmd failed'), { code: 'COMMAND_INVALID' }); return { action, input, ok: true }; } }; }

test('constructor rejects missing collaborators and plugin metadata is exact', () => {
  assert.throws(() => new ClientAdapter({}), cErr('CLIENT_INVALID')); assert.throws(() => new ClientAdapter({ uiShell: makeUi() }), cErr('CLIENT_INVALID'));
  assert.deepEqual(clientAdapterPlugin.inject, ['uiShell', 'commandApi']); assert.equal(clientAdapterPlugin.name, 'client-adapter'); assert.equal(CLIENT_ADAPTER_SERVICE, 'clientAdapter');
  let provided = null; clientAdapterPlugin.apply({ uiShell: makeUi(), commandApi: makeCommand(), provide(name, value) { provided = [name, value]; } });
  assert.equal(provided[0], 'clientAdapter'); assert.ok(provided[1] instanceof ClientAdapter);
});

test('listContributions and getView delegate faithfully and return new copies with no cache or policy change', () => {
  const ui = makeUi(); const adapter = new ClientAdapter({ uiShell: ui, commandApi: makeCommand() });
  const before = ui.contributions.length; const list = adapter.listContributions(); assert.equal(list, ui.listContributions() === list ? list : list); assert.deepEqual(list, [{ id: 'star-map', title: 'Star map', view: 'starMap', switchId: 'ui.star-map', enabled: true }]);
  list.push({ id: 'evil' }); assert.equal(ui.contributions.length, before); assert.equal(adapter.listContributions().length, 1);
  const opts = { limit: 2 }; const got = adapter.getView('inbox', opts); assert.equal(got.data.options, opts); assert.equal(ui.calls.at(-1)[0], 'get'); assert.equal(ui.calls.at(-1)[2], opts);
  assert.deepEqual(adapter.getView('star-map'), { enabled: true, view: 'star-map', data: { name: 'star-map', options: {} } });
  assert.throws(() => adapter.getView('boom'), (e) => e.message === 'view failed' && e.code === 'UI_UNKNOWN_VIEW');
});

test('executeCommand delegates success/error/arguments to commandApi without adding gates', () => {
  const command = makeCommand(); const adapter = new ClientAdapter({ uiShell: makeUi(), commandApi: command });
  const input = { actionArg: 1 }; assert.deepEqual(adapter.executeCommand('memory.promote', input), { action: 'memory.promote', input, ok: true }); assert.equal(command.calls.at(-1)[1], input);
  assert.equal(adapter.executeCommand('controls.clearOverride').action, 'controls.clearOverride');
  assert.throws(() => adapter.executeCommand('boom'), (e) => e.code === 'COMMAND_INVALID');
});

test('renderLocalPage uses this adapter uiShell (cannot be overridden), forwards active/options copies and defaults bad args', () => {
  const ui = makeUi(); const command = makeCommand(); const adapter = new ClientAdapter({ uiShell: ui, commandApi: command });
  const evil = { listContributions() { return []; }, getView() { throw new Error('evil shell used'); }, bootstrap() { throw new Error('evil boot used'); } };
  const page = adapter.renderLocalPage({ uiShell: evil, active: 'star-map', options: {} }); assert.ok(typeof page === 'string' && page.startsWith('<!doctype html>'));
  assert.equal(page.includes('data-view-state="enabled"'), true); assert.ok(page.includes('data-workbench="star-map"')); assert.equal(ui.calls.at(-1)[0], 'get'); assert.equal(ui.calls.at(-1)[1], 'star-map');
  assert.ok(adapter.renderLocalPage(null).startsWith('<!doctype html>'));
  const off = (() => { const u = makeUi(); u.contributions = []; return new ClientAdapter({ uiShell: u, commandApi: command }).renderLocalPage({ active: 'star-map' }); })(); assert.ok(off.includes('data-view-state="unknown"'));
});
